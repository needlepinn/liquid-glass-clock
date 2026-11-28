// SPDX-License-Identifier: GPL-2.0-or-later
import Gio from 'gi://Gio';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {GlassClock} from './clock.js';

// Settings that only need the clock to restyle; anything else rebuilds it.
const REBUILD_KEYS = new Set(['monitor']);

export default class LiquidGlassClockExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._interfaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._clock = null;

        this._settingsId = this._settings.connect('changed', (_settings, key) => {
            if (REBUILD_KEYS.has(key))
                this._rebuild();
            else
                this._clock?.updateStyle();
        });
        this._clockFormatId = this._interfaceSettings.connect('changed::clock-format',
            () => this._clock?.refresh(true));
        this._monitorsId = Main.layoutManager.connect('monitors-changed', () => this._rebuild());

        this._rebuild();
    }

    disable() {
        this._settings.disconnect(this._settingsId);
        this._interfaceSettings.disconnect(this._clockFormatId);
        Main.layoutManager.disconnect(this._monitorsId);
        this._clock?.destroy();
        this._clock = null;
        this._settings = null;
        this._interfaceSettings = null;
    }

    _rebuild() {
        this._clock?.destroy();
        this._clock = null;

        const monitors = Main.layoutManager.monitors;
        if (monitors.length === 0)
            return;
        let index = this._settings.get_int('monitor');
        if (index < 0 || index >= monitors.length)
            index = Main.layoutManager.primaryIndex;

        // Above the wallpaper, below every window.
        this._clock = new GlassClock(this._settings, this._interfaceSettings, index);
        Main.layoutManager._backgroundGroup.add_child(this._clock);
    }
}
