// SPDX-License-Identifier: GPL-2.0-or-later

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {EnvironmentTracker} from './lib/environments.js';
import {LightSensor} from './lib/lightSensor.js';
import {StatusReceiver} from './lib/status.js';
import {BrightnessGraph} from './preferences/brightnessGraph.js';
import {hasKeyboardBacklight} from './preferences/keyboardSupport.js';

// The settings shown in the preferences.
const PREFERENCE_KEYS = [
    'sigmoid-parameters',
    'averaging-seconds',
    'theme-switch-enabled',
    'keyboard-backlight-enabled',
];

export default class AutoBrightnessAndDarkStylePreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const environments = new EnvironmentTracker();
        const graph = new BrightnessGraph(settings);

        const page = new Adw.PreferencesPage();
        const groups = [
            this._createGraphGroup(graph),
            this._createSettingsGroup(settings),
            this._createResetGroup(settings),
        ];
        const warning = this._createSensorWarning();
        [...groups, warning].forEach(group => page.add(group));
        window.add(page);

        const sensor = new LightSensor(settings, () => {
            const {available, lux, rawLux} = sensor;
            // Without a sensor, the warning replaces all settings.
            if (available !== null) {
                groups.forEach(group => (group.visible = available));
                warning.visible = !available;
            }
            graph.setReadings(rawLux, lux, lux === null ? -1 : environments.update(lux));
        });
        sensor.start().catch(e => console.error(e));

        const status = new StatusReceiver(
            brightness => graph.setManualBrightness(brightness));
        status.start().catch(e => console.error(e));

        window.connect('close-request', () => {
            sensor.destroy();
            status.destroy();
            graph.destroy();
            return false;
        });
    }

    _createSensorWarning() {
        const group = new Adw.PreferencesGroup({visible: false});
        group.add(new Adw.StatusPage({
            icon_name: 'dialog-warning-symbolic',
            title: _('No Ambient Light Sensor'),
            description: _('This extension needs an ambient light sensor, but no supported sensor was found on this device.'),
        }));
        return group;
    }

    _createGraphGroup(graph) {
        const group = new Adw.PreferencesGroup();
        group.add(graph.widget);
        return group;
    }

    _createSettingsGroup(settings) {
        const group = new Adw.PreferencesGroup();

        const averagingRow = new Adw.SpinRow({
            title: _('Averaging Duration (Seconds)'),
            subtitle: _('Higher values ignore brief light changes; lower values respond faster'),
            adjustment: new Gtk.Adjustment({
                lower: 5,
                upper: 120,
                step_increment: 1,
                page_increment: 5,
            }),
        });
        settings.bind('averaging-seconds', averagingRow, 'value',
            Gio.SettingsBindFlags.DEFAULT);
        group.add(averagingRow);

        const themeRow = new Adw.SwitchRow({
            title: _('Automatic Dark Style'),
            subtitle: _('Dark theme in Dark and Dim, light theme in Bright and Daylight'),
        });
        settings.bind('theme-switch-enabled', themeRow, 'active',
            Gio.SettingsBindFlags.DEFAULT);
        group.add(themeRow);

        const keyboardRow = new Adw.SwitchRow({
            title: _('Automatic Keyboard Backlight'),
            sensitive: false,
        });
        group.add(keyboardRow);
        this._setUpKeyboardRow(keyboardRow, settings).catch(e => console.error(e));

        return group;
    }

    // Without a keyboard backlight, the switch stays off and cannot be changed.
    async _setUpKeyboardRow(row, settings) {
        if (!await hasKeyboardBacklight()) {
            row.subtitle = _('Not available: this device has no adjustable keyboard backlight');
            return;
        }

        row.subtitle = _('On in Dark and Dim while in use, off in Bright and Daylight');
        row.sensitive = true;
        settings.bind('keyboard-backlight-enabled', row, 'active',
            Gio.SettingsBindFlags.DEFAULT);
    }

    _createResetGroup(settings) {
        const group = new Adw.PreferencesGroup();
        const resetRow = new Adw.ButtonRow({title: _('Reset to Defaults')});
        resetRow.connect('activated', () => {
            PREFERENCE_KEYS.forEach(key => settings.reset(key));
        });
        group.add(resetRow);
        return group;
    }
}
