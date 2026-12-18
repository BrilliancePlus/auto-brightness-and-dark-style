// SPDX-License-Identifier: GPL-2.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {ScaleController} from './scaleController.js';

const FRAME_INTERVAL_MS = 100;
const DIMMING_CHECK_INTERVAL_SECONDS = 1;
const MAX_FRAME_SECONDS = 0.25;
const EPSILON = 0.00001;

// GNOME's own automatic brightness, in its power settings.
const AMBIENT_KEY = 'ambient-enabled';
// Whether the extension turned it off. This is stored, because the extension is
// not disabled on logout and still has to restore it in a later session.
const RESTORE_KEY = 'restore-gnome-automatic-brightness';

// Brightness change per second. Dimming is slower, as it is more noticeable.
const BRIGHTEN_SPEED = 0.1;
const DIM_SPEED = 0.05;

/** Animates the display brightness and tracks whether it may be changed. */
export class DisplayBrightness {
    /**
     * @param {Gio.Settings} settings - the extension settings
     * @param {object} callbacks - the event handlers
     * @param {Function} callbacks.onStateChanged - active, offOrDimmed or the
     *   monitors changed
     * @param {Function} callbacks.onManualChange - the user set the brightness
     * @param {Function} callbacks.onAmbientEnabled - GNOME's automatic
     *   brightness was turned on
     */
    constructor(settings, callbacks) {
        this._settings = settings;
        this._callbacks = callbacks;
        this._controller = null;
        this._powerSettings = null;
        this._offOrDimmed = false;
        this._active = false;
        this._target = null;
        this._position = null;
        this._lastFrameTime = 0;
        this._animationId = 0;
        this._dimmingCheckId = 0;
    }

    /** Whether the display is off or dimmed because of inactivity. */
    get offOrDimmed() {
        return this._offOrDimmed;
    }

    /** Whether the extension may change the brightness. */
    get active() {
        return this._active;
    }

    /** Current brightness from 0 to 1, or null without an active monitor. */
    get brightness() {
        return this._controller.brightness;
    }

    /** Whether GNOME's own automatic brightness is turned on. */
    get ambientEnabled() {
        return this._powerSettings.get_boolean(AMBIENT_KEY);
    }

    start() {
        this._powerSettings = new Gio.Settings({
            schema_id: 'org.gnome.settings-daemon.plugins.power',
        });
        this._turnOffAmbient();
        this._powerSettings.connectObject(`changed::${AMBIENT_KEY}`,
            () => this._onAmbientEnabledChanged(), this);

        this._controller = new ScaleController({
            onBrightnessChanged: () => this._updateState(),
            onMonitorsChanged: () => {
                this.stopAnimation();
                this._updateState();
                this._callbacks.onStateChanged();
            },
            onManualChange: () => this._callbacks.onManualChange(),
        });
        this._updateState();
    }

    animateTo(target) {
        this._target = target;
        if (this._animationId)
            return;

        this._position = this._controller.brightness;
        if (Math.abs(target - this._position) < EPSILON)
            return;

        this._lastFrameTime = GLib.get_monotonic_time();
        this._animationId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, FRAME_INTERVAL_MS, () => {
            const animationId = this._animationId;
            this._advance();

            // Setting the brightness can stop this animation.
            if (this._animationId !== animationId)
                return GLib.SOURCE_REMOVE;
            if (Math.abs(this._target - this._position) >= EPSILON)
                return GLib.SOURCE_CONTINUE;

            this._animationId = 0;
            return GLib.SOURCE_REMOVE;
        });
    }

    stopAnimation() {
        if (this._animationId)
            GLib.source_remove(this._animationId);
        this._animationId = 0;
    }

    destroy() {
        this.stopAnimation();
        if (this._dimmingCheckId)
            GLib.source_remove(this._dimmingCheckId);
        this._dimmingCheckId = 0;
        this._powerSettings.disconnectObject(this);
        this._controller.destroy();
        this._controller = null;
        this._restoreAmbient();
        this._powerSettings = null;
        this._settings = null;
        this._callbacks = null;
    }

    // Both would change the brightness at the same time.
    _turnOffAmbient() {
        if (this.ambientEnabled && this._powerSettings.set_boolean(AMBIENT_KEY, false))
            this._settings.set_boolean(RESTORE_KEY, true);
    }

    _restoreAmbient() {
        if (this._settings.get_boolean(RESTORE_KEY))
            this._powerSettings.set_boolean(AMBIENT_KEY, true);
        this._settings.reset(RESTORE_KEY);
    }

    _advance() {
        const time = GLib.get_monotonic_time();
        const elapsed = Math.min(MAX_FRAME_SECONDS,
            (time - this._lastFrameTime) / GLib.USEC_PER_SEC);
        this._lastFrameTime = time;

        const difference = this._target - this._position;
        const speed = difference > 0 ? BRIGHTEN_SPEED : DIM_SPEED;
        this._position += Math.sign(difference) *
            Math.min(Math.abs(difference), elapsed * speed);
        this._controller.setBrightness(this._position);
    }

    _onAmbientEnabledChanged() {
        if (this.ambientEnabled) {
            // The user turned it back on, so leave it to them from now on.
            this._settings.reset(RESTORE_KEY);
            this.stopAnimation();
            this._controller.release();
            this._callbacks.onAmbientEnabled();
        }
        this._updateState();
    }

    // GNOME Shell does not signal the end of dimming, and the backlight does not
    // change either if it was already darker than the dimmed level.
    _watchDimming() {
        if (this._dimmingCheckId || !this._controller.dimming)
            return;

        this._dimmingCheckId = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT, DIMMING_CHECK_INTERVAL_SECONDS, () => {
                if (this._controller.dimming)
                    return GLib.SOURCE_CONTINUE;

                this._dimmingCheckId = 0;
                this._updateState();
                return GLib.SOURCE_REMOVE;
            });
    }

    _updateState() {
        this._watchDimming();

        const offOrDimmed = this._controller.brightness === null || this._controller.dimming;
        const active = !offOrDimmed && !this.ambientEnabled;
        if (offOrDimmed === this._offOrDimmed && active === this._active)
            return;

        this._offOrDimmed = offOrDimmed;
        this._active = active;
        if (!active)
            this.stopAnimation();
        this._callbacks.onStateChanged();
    }
}
