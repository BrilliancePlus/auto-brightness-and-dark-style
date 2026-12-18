// SPDX-License-Identifier: GPL-2.0-or-later

import Shell from 'gi://Shell';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

/** Tells the user that GNOME's own automatic brightness has to be turned off. */
export class ConflictNotifier {
    constructor() {
        this._source = null;
    }

    show() {
        // The notification opens Settings, which must not happen while locked.
        if (Main.sessionMode.isLocked)
            return;

        this._source?.destroy();
        this._source = new MessageTray.Source({
            title: _('Auto Brightness and Dark Style'),
            iconName: 'display-brightness-symbolic',
        });
        this._source.connect('destroy', () => (this._source = null));
        Main.messageTray.add(this._source);

        const notification = new MessageTray.Notification({
            source: this._source,
            title: _('Automatic Screen Brightness Is On'),
            body: _('Turn it off in Power settings to use Auto Brightness and Dark Style.'),
            isTransient: true,
        });
        notification.connect('activated', () => {
            Shell.AppSystem.get_default().lookup_app('gnome-power-panel.desktop')?.activate();
        });
        this._source.addNotification(notification);
    }

    destroy() {
        this._source?.destroy();
    }
}
