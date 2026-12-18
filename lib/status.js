// SPDX-License-Identifier: GPL-2.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

// The preferences run in a separate process, so the extension tells them over
// D-Bus whether the brightness was set manually.
const OBJECT_PATH = '/org/gnome/Shell/Extensions/AutoBrightnessAndDarkStyle';
const STATUS_INTERFACE = `
<node>
  <interface name="org.gnome.Shell.Extensions.AutoBrightnessAndDarkStyle">
    <property name="ManualBrightness" type="d" access="read"/>
  </interface>
</node>`;

const AUTOMATIC = -1;

/** Publishes the manual brightness. Used by the extension. */
export class StatusPublisher {
    constructor() {
        this._manualBrightness = AUTOMATIC;
        this._object = Gio.DBusExportedObject.wrapJSObject(STATUS_INTERFACE, this);
        this._object.export(Gio.DBus.session, OBJECT_PATH);
    }

    // Read through D-Bus.
    get ManualBrightness() {
        return this._manualBrightness;
    }

    /** @param {number|null} brightness - from 0 to 1, or null while automatic */
    setManualBrightness(brightness) {
        const value = brightness ?? AUTOMATIC;
        if (value === this._manualBrightness)
            return;

        this._manualBrightness = value;
        this._object.emit_property_changed('ManualBrightness', new GLib.Variant('d', value));
    }

    destroy() {
        this.setManualBrightness(null);
        this._object.flush();
        this._object.unexport();
        this._object = null;
    }
}

/** Receives the manual brightness. Used by the preferences. */
export class StatusReceiver {
    /**
     * @param {Function} onChanged - called with the manual brightness from 0 to
     *   1, or null while it is automatic
     */
    constructor(onChanged) {
        this._onChanged = onChanged;
        this._proxy = null;
        this._signalId = 0;
        this._destroyed = false;
    }

    async start() {
        const StatusProxy = Gio.DBusProxy.makeProxyWrapper(STATUS_INTERFACE);
        const proxy = await StatusProxy.newAsync(
            Gio.DBus.session, 'org.gnome.Shell', OBJECT_PATH);
        if (this._destroyed)
            return;

        this._proxy = proxy;
        this._signalId = proxy.connect('g-properties-changed', () => this._update());
        this._update();
    }

    destroy() {
        this._destroyed = true;
        if (this._signalId)
            this._proxy.disconnect(this._signalId);
        this._signalId = 0;
        this._proxy = null;
        this._onChanged = null;
    }

    _update() {
        // The property is missing while the extension is disabled.
        const value = this._proxy.ManualBrightness ?? AUTOMATIC;
        this._onChanged(value === AUTOMATIC ? null : value);
    }
}
