// SPDX-License-Identifier: GPL-2.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {loadInterfaceXML} from 'resource:///org/gnome/shell/misc/dbusUtils.js';

import {ENVIRONMENTS} from './environments.js';

const IDLE_TIMEOUT_MS = 10000;

/** Turns on the keyboard backlight in dark environments while the user is active. */
export class KeyboardBacklight {
    /**
     * @param {Gio.Settings} settings - the extension settings
     * @param {Function} onAvailable - called when the backlight can be used
     */
    constructor(settings, onAvailable) {
        this._settings = settings;
        this._onAvailable = onAvailable;
        this._enabled = settings.get_boolean('keyboard-backlight-enabled');
        this._proxy = null;
        this._proxySignalIds = [];
        this._available = false;
        this._destroyed = false;
        this._paused = false;
        // Null until an environment turns the backlight on or off.
        this._level = null;

        this._idleMonitor = global.backend.get_core_idle_monitor();
        this._idleWatchId = 0;
        this._activeWatchId = 0;
        this._wakeId = 0;

        this._originalBrightness = null;
        this._lastLevel = null;
        this._writtenLevels = new Set();
    }

    async start() {
        const KeyboardProxy = Gio.DBusProxy.makeProxyWrapper(
            loadInterfaceXML('org.gnome.SettingsDaemon.Power.Keyboard'));
        const proxy = await KeyboardProxy.newAsync(Gio.DBus.session,
            'org.gnome.SettingsDaemon.Power', '/org/gnome/SettingsDaemon/Power');
        if (this._destroyed)
            return;

        // The service can start after GNOME Shell, and keyboards can be attached
        // or removed at any time.
        this._proxy = proxy;
        this._proxySignalIds = [
            proxy.connect('g-properties-changed', () => this._syncAvailable()),
            proxy.connect('notify::g-name-owner', () => this._syncAvailable()),
        ];
        this._syncAvailable();
    }

    /** Apply a change of the "keyboard-backlight-enabled" setting. */
    syncEnabled() {
        this._enabled = this._settings.get_boolean('keyboard-backlight-enabled');
        if (!this._enabled)
            this._restore();
    }

    update(environment) {
        if (!this._available || !this._enabled)
            return;

        this._paused = false;
        const {keyboard} = ENVIRONMENTS[environment];
        if (keyboard !== null)
            this._level = Math.ceil((this._proxy.Steps - 1) * keyboard);
        if (this._level === null)
            return;

        if (this._level === 0) {
            this.turnOff();
        } else if (!this._activeWatchId) {
            // An active watch only exists while the user is idle.
            this._setLevel(this._level);
            this._watchIdle();
        }
    }

    turnOff() {
        if (!this._available || !this._enabled || this._paused || this._level === null)
            return;

        this._removeWatches();
        this._setLevel(0);
    }

    /** Leave the backlight as it is until the next update. */
    pause() {
        this._paused = true;
        this._removeWatches();
    }

    destroy() {
        this._destroyed = true;
        this._restore();
        this._idleMonitor = null;
        this._proxySignalIds.forEach(id => this._proxy.disconnect(id));
        this._proxy = null;
        this._onAvailable = null;
        this._settings = null;
    }

    _syncAvailable() {
        // Keyboards without a backlight have fewer than two steps.
        const available = Boolean(this._proxy.g_name_owner) && this._proxy.Steps >= 2;
        if (available === this._available)
            return;

        this._available = available;
        this._forget();
        if (available)
            this._onAvailable();
    }

    _restore() {
        if (this._available && this._lastLevel !== null && this._ownsBrightness())
            this._proxy.Brightness = this._originalBrightness;
        this._forget();
    }

    _forget() {
        this._removeWatches();
        this._level = null;
        this._originalBrightness = null;
        this._lastLevel = null;
        this._writtenLevels.clear();
    }

    _watchIdle() {
        if (this._idleWatchId)
            return;

        this._idleWatchId = this._idleMonitor.add_idle_watch(IDLE_TIMEOUT_MS, () => {
            if (this._activeWatchId)
                return;

            this._setLevel(0);
            // Active watches are removed automatically after they fire.
            this._activeWatchId = this._idleMonitor.add_user_active_watch(() => {
                this._activeWatchId = 0;
                // GNOME also restores its own backlight level when the user
                // returns. Write after that, or it could turn this one off.
                this._wakeId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                    this._wakeId = 0;
                    this._setLevel(this._level);
                    return GLib.SOURCE_REMOVE;
                });
            });
        });
    }

    _removeWatches() {
        if (this._idleWatchId)
            this._idleMonitor.remove_watch(this._idleWatchId);
        this._idleWatchId = 0;

        if (this._activeWatchId)
            this._idleMonitor.remove_watch(this._activeWatchId);
        this._activeWatchId = 0;

        if (this._wakeId)
            GLib.source_remove(this._wakeId);
        this._wakeId = 0;
    }

    _setLevel(level) {
        if (level === this._lastLevel)
            return;

        // Remember the latest value set by the user, which is the one to restore.
        if (this._lastLevel === null || !this._ownsBrightness())
            this._originalBrightness = this._proxy.Brightness;

        this._lastLevel = level;
        this._writtenLevels.add(level);
        this._proxy.Brightness = Math.round(100 * level / (this._proxy.Steps - 1));
    }

    // The service rounds percentages to what the hardware supports, so only
    // levels can be compared.
    _toLevel(brightness) {
        return Math.round(brightness * (this._proxy.Steps - 1) / 100);
    }

    // Writes are asynchronous, so the current level can be any earlier one.
    // GNOME itself turns the backlight off along with the screen.
    _ownsBrightness() {
        const level = this._toLevel(this._proxy.Brightness);
        return level === 0 || level === this._toLevel(this._originalBrightness) ||
            this._writtenLevels.has(level);
    }
}
