// SPDX-License-Identifier: GPL-2.0-or-later

import Gio from 'gi://Gio';

const KEYBOARD_INTERFACE = `
<node>
  <interface name="org.gnome.SettingsDaemon.Power.Keyboard">
    <property name="Steps" type="i" access="read"/>
  </interface>
</node>`;

/** Whether GNOME can adjust a keyboard backlight on this device. */
export async function hasKeyboardBacklight() {
    const KeyboardProxy = Gio.DBusProxy.makeProxyWrapper(KEYBOARD_INTERFACE);
    const proxy = await KeyboardProxy.newAsync(Gio.DBus.session,
        'org.gnome.SettingsDaemon.Power', '/org/gnome/SettingsDaemon/Power');

    // Keyboards without a backlight have fewer than two steps.
    return proxy.Steps >= 2;
}
