// SPDX-License-Identifier: GPL-2.0-or-later

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// GNOME Shell computes the brightness as "target + scale - 0.5" while an
// automatic target is set. With this target, a scale is the actual brightness.
const NEUTRAL_TARGET = 0.5;
const NO_TARGET = -1;
const MIN_BRIGHTNESS = 0.01;

/** Sets the monitor brightness through GNOME Shell's brightness manager. */
export class ScaleController {
    /**
     * @param {object} callbacks - the event handlers
     * @param {Function} callbacks.onBrightnessChanged - a backlight changed
     * @param {Function} callbacks.onMonitorsChanged - the monitors changed
     * @param {Function} callbacks.onManualChange - the user set the brightness
     */
    constructor(callbacks) {
        this._callbacks = callbacks;
        this._manager = Main.brightnessManager;
        this._controlling = false;
        this._originalValues = new Map();

        this._manager.connectObject(
            'changed', () => this._onMonitorsChanged(),
            'user-update', () => this._callbacks.onManualChange(), this);
        this._watchScales();
    }

    /** Current brightness from 0 to 1, or null without an active monitor. */
    get brightness() {
        const {autoBrightnessTarget: target, globalScale} = this._manager;
        if (!globalScale)
            return null;
        if (target < 0)
            return globalScale.value;
        return Math.clamp(target + globalScale.value - NEUTRAL_TARGET, 0, 1);
    }

    get dimming() {
        return this._manager.dimming;
    }

    setBrightness(value) {
        if (!this._controlling) {
            this._controlling = true;
            this._saveOriginalValues();
        } else if (this._isTakenOver()) {
            return;
        }

        const brightness = Math.clamp(value, MIN_BRIGHTNESS, 1);
        this._writeScales(() => brightness, NEUTRAL_TARGET);
    }

    /** Restore the brightness from before the first setBrightness() call. */
    release() {
        if (this._controlling && !this._isTakenOver()) {
            this._writeScales(
                scale => this._originalValues.get(this._getKey(scale)) ?? scale.value,
                NO_TARGET);
        }

        this._controlling = false;
        this._originalValues.clear();
    }

    destroy() {
        this._manager.disconnectObject(this);
        this._manager.scales.forEach(scale => scale.disconnectObject(this));
        this.release();
        this._manager = null;
        this._callbacks = null;
    }

    // Whether something else set an automatic target. A missing target does not
    // count, as GNOME removes its own when its automatic brightness turns off.
    _isTakenOver() {
        const target = this._manager.autoBrightnessTarget;
        return target >= 0 && target !== NEUTRAL_TARGET;
    }

    _saveOriginalValues() {
        for (const scale of this._manager.scales) {
            const key = this._getKey(scale);
            if (!this._originalValues.has(key))
                this._originalValues.set(key, scale.value);
        }
    }

    // Scales are recreated when monitors change, so identify them by connector.
    _getKey(scale) {
        return scale.monitor.get_monitors().map(m => m.get_connector()).sort().join('|');
    }

    _watchScales() {
        for (const scale of this._manager.scales) {
            scale.connectObject('backlights-changed',
                () => this._callbacks.onBrightnessChanged(), this);
        }
    }

    _onMonitorsChanged() {
        // The previous scales were destroyed along with their signal handlers.
        this._watchScales();
        if (this._controlling)
            this._saveOriginalValues();
        this._callbacks.onMonitorsChanged();
    }

    _writeScales(getValue, target) {
        const manager = this._manager;
        const {globalScale, scales} = manager;

        if (globalScale) {
            // Without this flag, GNOME Shell would treat each write as a manual
            // change, show its on-screen display and apply incomplete values.
            const inhibited = manager._inhibitUpdates;
            manager._inhibitUpdates = true;
            try {
                scales.forEach(scale => (scale.value = getValue(scale)));
                const max = Math.max(...scales.map(scale => scale.value));
                if (max > MIN_BRIGHTNESS)
                    scales.forEach(scale => scale.updateScaleFactor(max));
                globalScale.value = max;
            } finally {
                manager._inhibitUpdates = inhibited;
            }
        }

        // Setting the target also applies the new scales to the backlights.
        manager.autoBrightnessTarget = target;

        // GNOME Shell restores the saved brightness when monitors change, but
        // does not save inhibited writes on its own.
        if (globalScale)
            manager._saveBrightnesses?.();
    }
}
