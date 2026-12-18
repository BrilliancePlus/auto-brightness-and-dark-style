// SPDX-License-Identifier: GPL-2.0-or-later

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as LoginManager from 'resource:///org/gnome/shell/misc/loginManager.js';

import {BrightnessCurve} from './lib/brightnessCurve.js';
import {ConflictNotifier} from './lib/conflictNotifier.js';
import {DisplayBrightness} from './lib/displayBrightness.js';
import {EnvironmentTracker} from './lib/environments.js';
import {KeyboardBacklight} from './lib/keyboardBacklight.js';
import {LightSensor} from './lib/lightSensor.js';
import {StatusPublisher} from './lib/status.js';
import {ThemeSwitcher} from './lib/themeSwitcher.js';

// Smaller changes of the target brightness are not visible.
const TARGET_DEADBAND = 0.02;

export default class AutoBrightnessAndDarkStyleExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._curve = BrightnessCurve.fromSettings(this._settings);
        this._environments = new EnvironmentTracker();
        this._suspended = false;
        this._target = null;
        this._keyboardEnvironment = null;

        // Environment in which the user changed the brightness, or null while
        // the brightness is automatic. It is -1 until the first sensor reading.
        this._heldEnvironment = null;

        this._status = new StatusPublisher();
        this._notifier = new ConflictNotifier();
        this._keyboard = new KeyboardBacklight(this._settings, () => {
            this._keyboardEnvironment = null;
            this._update();
        });
        this._theme = new ThemeSwitcher(this._settings);
        this._sensor = new LightSensor(this._settings, () => this._update());
        this._display = new DisplayBrightness(this._settings, {
            onStateChanged: () => this._refresh(),
            onManualChange: () => this._holdManualBrightness(),
            onAmbientEnabled: () => this._notifier.show(),
        });

        this._settings.connectObject(
            'changed::sigmoid-parameters', () => {
                this._curve = BrightnessCurve.fromSettings(this._settings);
                this._target = null;
                this._update();
            },
            'changed::theme-switch-enabled', () => {
                this._theme.syncEnabled();
                this._update();
            },
            'changed::keyboard-backlight-enabled', () => {
                this._keyboard.syncEnabled();
                this._keyboardEnvironment = null;
                this._update();
            }, this);

        this._loginManager = LoginManager.getLoginManager();
        this._loginManager.connectObject('prepare-for-sleep',
            (_manager, aboutToSuspend) => this._onPrepareForSleep(aboutToSuspend), this);

        this._display.start();
        // It stays on if the setting is locked by the administrator.
        if (this._display.ambientEnabled)
            this._notifier.show();
        this._keyboard.start().catch(e => console.error(e));
        this._sensor.start().catch(e => console.error(e));
    }

    disable() {
        // The extension uses the unlock-dialog session mode because the ambient
        // light keeps changing while the screen is locked. Without it, the
        // brightness would jump back on locking and be wrong on the lock screen.
        this._loginManager.disconnectObject(this);
        this._loginManager = null;
        this._settings.disconnectObject(this);

        this._sensor.destroy();
        this._sensor = null;
        this._theme.destroy();
        this._theme = null;
        this._display.destroy();
        this._display = null;
        this._keyboard.destroy();
        this._keyboard = null;
        this._notifier.destroy();
        this._notifier = null;
        this._status.destroy();
        this._status = null;

        this._environments = null;
        this._curve = null;
        this._settings = null;
    }

    _onPrepareForSleep(aboutToSuspend) {
        this._suspended = aboutToSuspend;
        this._target = null;
        this._keyboardEnvironment = null;
        this._display.stopAnimation();

        if (aboutToSuspend) {
            this._sensor.suspend();
            this._keyboard.pause();
        } else {
            this._sensor.resume().catch(e => console.error(e));
        }
    }

    _holdManualBrightness() {
        if (this._suspended || !this._display.active)
            return;

        // Repeated changes keep the environment in which the hold started.
        this._heldEnvironment ??= this._environments.current;
        this._status.setManualBrightness(this._display.brightness);
        this._update();
    }

    _refresh() {
        this._target = null;
        this._keyboardEnvironment = null;
        this._update();
    }

    _update() {
        if (this._suspended)
            return;

        const {lux} = this._sensor;
        if (lux === null) {
            this._target = null;
            this._keyboardEnvironment = null;
            this._display.stopAnimation();
            this._keyboard.pause();
            return;
        }

        const environment = this._environments.update(lux);
        if (this._heldEnvironment === -1)
            this._heldEnvironment = environment;
        if (this._heldEnvironment !== environment) {
            this._heldEnvironment = null;
            this._status.setManualBrightness(null);
        }

        if (this._display.offOrDimmed) {
            this._target = null;
            this._keyboardEnvironment = null;
            this._display.stopAnimation();
            this._keyboard.turnOff();
            return;
        }

        this._theme.update(environment);
        this._updateDisplay(lux);

        if (this._keyboardEnvironment !== environment) {
            this._keyboardEnvironment = environment;
            this._keyboard.update(environment);
        }
    }

    _updateDisplay(lux) {
        if (!this._display.active || this._heldEnvironment !== null) {
            this._target = null;
            this._display.stopAnimation();
            return;
        }

        const target = this._curve.map(lux);
        if (this._target === null || Math.abs(target - this._target) >= TARGET_DEADBAND) {
            this._target = target;
            this._display.animateTo(target);
        }
    }
}
