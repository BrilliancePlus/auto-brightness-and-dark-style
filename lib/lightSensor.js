// SPDX-License-Identifier: GPL-2.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {AmbientFilter} from './ambientFilter.js';

const SENSOR_INTERFACE = `
<node>
  <interface name="net.hadess.SensorProxy">
    <method name="ClaimLight"/>
    <method name="ReleaseLight"/>
    <property name="HasAmbientLight" type="b" access="read"/>
    <property name="LightLevel" type="d" access="read"/>
    <property name="LightLevelUnit" type="s" access="read"/>
  </interface>
</node>`;

const CALL_TIMEOUT_MS = 5000;
const RETRY_DELAY_MS = 5000;
const SETTLE_TIME_MS = 1000;
const UPDATE_INTERVAL_MS = 1000;

function now() {
    return GLib.get_monotonic_time() / 1000;
}

/**
 * Averaged ambient light level from iio-sensor-proxy.
 * Used by both the extension and its preferences.
 */
export class LightSensor {
    /**
     * @param {Gio.Settings} settings - the extension settings
     * @param {Function} onChanged - called when a reading changes
     */
    constructor(settings, onChanged) {
        this._settings = settings;
        this._onChanged = onChanged;
        this._filter = this._createFilter();
        this._lux = null;
        this._settleUntil = 0;

        this._proxy = null;
        this._proxySignalIds = [];
        this._claimId = 0;
        this._claiming = false;
        this._failureLogged = false;
        this._suspended = false;
        this._destroyed = false;
        this._updateTimeoutId = 0;
        this._retryTimeoutId = 0;

        this._settingsSignalId = settings.connect('changed::averaging-seconds', () => {
            this._filter = this._createFilter();
            this._reset();
            this._read();
        });
    }

    /** Averaged light level, or null while it is unavailable. */
    get lux() {
        return this._lux;
    }

    /** Latest reading, or null while it is unavailable. */
    get rawLux() {
        return this._filter.raw;
    }

    /** Whether there is a usable light sensor, or null until this is known. */
    get available() {
        if (!this._proxy || this._claiming)
            return null;

        // Some sensors report a percentage instead of lux, with the unit "vendor".
        const {g_name_owner: owner, HasAmbientLight, LightLevelUnit} = this._proxy;
        return Boolean(owner && HasAmbientLight) && LightLevelUnit !== 'vendor';
    }

    async start() {
        const SensorProxy = Gio.DBusProxy.makeProxyWrapper(SENSOR_INTERFACE);
        const proxy = await SensorProxy.newAsync(Gio.DBus.system,
            'net.hadess.SensorProxy', '/net/hadess/SensorProxy');
        if (this._destroyed)
            return;

        proxy.set_default_timeout(CALL_TIMEOUT_MS);
        this._proxy = proxy;
        this._proxySignalIds = [
            proxy.connect('g-properties-changed', () => this._read()),
            proxy.connect('notify::g-name-owner', () => this._onNameOwnerChanged()),
        ];

        if (!this._suspended)
            await this._claim();
    }

    suspend() {
        this._suspended = true;
        this._cancelClaim();
        this._reset();
        this._release();
    }

    async resume() {
        this._suspended = false;
        if (this._proxy)
            await this._claim();
    }

    destroy() {
        this._destroyed = true;
        this._cancelClaim();
        this._cancelUpdate();
        this._settings.disconnect(this._settingsSignalId);
        this._settings = null;

        this._proxySignalIds.forEach(id => this._proxy.disconnect(id));
        this._release();
        this._proxy = null;
        this._onChanged = null;
    }

    _createFilter() {
        return new AmbientFilter(this._settings.get_uint('averaging-seconds'));
    }

    _onNameOwnerChanged() {
        this._cancelClaim();
        this._reset();
        if (this._proxy.g_name_owner && !this._suspended)
            this._claim().catch(e => console.error(e));
    }

    async _claim() {
        this._cancelClaim();
        this._reset();

        const proxy = this._proxy;
        const claimId = this._claimId;
        this._claiming = true;

        try {
            await proxy.ClaimLightAsync();
        } catch (e) {
            if (claimId === this._claimId)
                this._onClaimFailed(e);
            return;
        }

        // The reply can arrive after the sensor was suspended or destroyed.
        if (this._suspended || this._destroyed) {
            this._release(proxy);
            return;
        }
        if (claimId !== this._claimId)
            return;

        this._claiming = false;
        this._failureLogged = false;
        // Leave out cached readings from before the claim.
        this._reset();
        this._read();
    }

    _onClaimFailed(error) {
        this._claiming = false;
        if (!this._failureLogged) {
            this._failureLogged = true;
            console.warn(`Failed to claim the light sensor: ${error.message}`);
        }
        this._onChanged();

        // Without a running service there is nothing to retry. The sensor is
        // claimed as soon as the service appears on the bus.
        if (!this._proxy.g_name_owner)
            return;

        // The service remembers a claim that timed out, and would answer the
        // next one with an outdated reading unless it is released first.
        this._release();
        this._retryTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, RETRY_DELAY_MS, () => {
            this._retryTimeoutId = 0;
            this._claim().catch(e => console.error(e));
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelClaim() {
        this._claimId++;
        this._claiming = false;
        if (this._retryTimeoutId)
            GLib.source_remove(this._retryTimeoutId);
        this._retryTimeoutId = 0;
    }

    _release(proxy = this._proxy) {
        // Calling a service that is not running would start it.
        if (proxy?.g_name_owner) {
            // A failure only means that there was no claim to release.
            proxy.ReleaseLightAsync().catch(() => {});
        }
    }

    _reset() {
        this._cancelUpdate();
        this._filter.reset();
        this._lux = null;
        this._settleUntil = now() + SETTLE_TIME_MS;
        this._onChanged();
    }

    _read() {
        if (!this._proxy?.g_name_owner || this._suspended ||
            this._claiming || this._retryTimeoutId)
            return;

        const {HasAmbientLight, LightLevel, LightLevelUnit} = this._proxy;
        if (!HasAmbientLight || LightLevelUnit !== 'lux' || !(LightLevel >= 0)) {
            this._reset();
            return;
        }

        this._filter.addSample(LightLevel, now());
        // A scheduled update includes this reading. Sensors can send many.
        if (!this._updateTimeoutId)
            this._publish();
    }

    _publish() {
        const time = now();
        const settling = time < this._settleUntil;
        if (!settling)
            this._lux = this._filter.getAverage(time);

        // The average keeps changing for a while after the last reading.
        if (settling || this._filter.pending) {
            this._updateTimeoutId = GLib.timeout_add(
                GLib.PRIORITY_DEFAULT, UPDATE_INTERVAL_MS, () => {
                    this._updateTimeoutId = 0;
                    this._publish();
                    return GLib.SOURCE_REMOVE;
                });
        }

        this._onChanged();
    }

    _cancelUpdate() {
        if (this._updateTimeoutId)
            GLib.source_remove(this._updateTimeoutId);
        this._updateTimeoutId = 0;
    }
}
