// SPDX-License-Identifier: GPL-2.0-or-later

import Gio from 'gi://Gio';

import {ENVIRONMENTS} from './environments.js';

const COLOR_SCHEME_KEY = 'color-scheme';
// The user's style while the extension has replaced it, otherwise empty. This is
// stored, because the extension is not disabled on logout and still has to
// restore it in a later session.
const RESTORE_KEY = 'restore-color-scheme';

/** Switches between light and dark style, unless the user chose one manually. */
export class ThemeSwitcher {
    constructor(settings) {
        this._settings = settings;
        this._interfaceSettings = new Gio.Settings({
            schema_id: 'org.gnome.desktop.interface',
        });
        this._environment = null;
        this._manual = false;
        // The value set by the extension, possibly in an earlier session.
        this._ownValue = settings.get_string(RESTORE_KEY) ? this._colorScheme : null;

        this._interfaceSettings.connectObject(`changed::${COLOR_SCHEME_KEY}`,
            () => this._onColorSchemeChanged(), this);
        this.syncEnabled();
    }

    /** Apply a change of the "theme-switch-enabled" setting. */
    syncEnabled() {
        this._enabled = this._settings.get_boolean('theme-switch-enabled');
        if (!this._enabled)
            this._restore();
        this._environment = null;
        this._manual = false;
    }

    update(environment) {
        if (!this._enabled)
            return;

        const changed = environment !== this._environment;
        this._environment = environment;

        const {theme} = ENVIRONMENTS[environment];
        if (theme === null || (this._manual && !changed))
            return;

        this._manual = false;
        this._apply(theme);
    }

    destroy() {
        this._interfaceSettings.disconnectObject(this);
        this._restore();
        this._interfaceSettings = null;
        this._settings = null;
    }

    get _colorScheme() {
        return this._interfaceSettings.get_string(COLOR_SCHEME_KEY);
    }

    _onColorSchemeChanged() {
        if (this._colorScheme === this._ownValue)
            return;

        // The user or another application changed the style, so keep it.
        if (this._ownValue !== null)
            this._settings.reset(RESTORE_KEY);
        this._ownValue = null;
        this._manual = true;
    }

    _apply(theme) {
        const value = theme === 'dark' ? 'prefer-dark' : 'default';
        const current = this._colorScheme;
        if (current === value || (theme === 'light' && current === 'prefer-light'))
            return;

        if (this._ownValue === null)
            this._settings.set_string(RESTORE_KEY, current);
        this._ownValue = value;
        this._interfaceSettings.set_string(COLOR_SCHEME_KEY, value);
    }

    _restore() {
        if (this._ownValue === null)
            return;

        const original = this._settings.get_string(RESTORE_KEY);
        const changed = this._colorScheme !== this._ownValue;
        this._ownValue = null;
        this._settings.reset(RESTORE_KEY);
        if (changed)
            return;

        const defaultValue = this._interfaceSettings.get_default_value(COLOR_SCHEME_KEY);
        if (original === defaultValue.unpack())
            this._interfaceSettings.reset(COLOR_SCHEME_KEY);
        else
            this._interfaceSettings.set_string(COLOR_SCHEME_KEY, original);
    }
}
