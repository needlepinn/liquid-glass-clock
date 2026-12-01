// SPDX-License-Identifier: GPL-2.0-or-later
import Gio from 'gi://Gio';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {GlassClock} from './clock.js';
import {LockScreenClocks} from './lockscreen.js';
import {OverviewClocks} from './overview.js';
import {VisibilityController} from './visibility.js';

// Settings that change which clocks exist; anything else only restyles them.
const REBUILD_KEYS = new Set(['monitor-mode', 'monitor-connector', 'lock-screen']);
// Settings handled elsewhere, that need no restyle.
const IGNORED_KEYS = new Set(['window-behavior', 'dim-opacity', 'hide-lock-screen-clock']);

export default class LiquidGlassClockExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._interfaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._clocks = [];

        this._overviewClocks = new OverviewClocks(this._settings);
        this._lockScreenClocks = new LockScreenClocks(this._settings, this._interfaceSettings,
            () => this._monitorIndices());
        this._visibility = new VisibilityController(this._settings, () => this._clocks);

        this._settings.connectObject('changed', (_settings, key) => {
            if (REBUILD_KEYS.has(key))
                this._rebuild();
            else if (!IGNORED_KEYS.has(key))
                this._allClocks().forEach(clock => clock.updateStyle());
            // A new size or position may move the clock behind a window.
            this._visibility.update();
        }, this);
        this._interfaceSettings.connectObject('changed::clock-format',
            () => this._allClocks().forEach(clock => clock.refresh(true)), this);
        Main.layoutManager.connectObject('monitors-changed', () => this._rebuild(), this);

        this._rebuild();
    }

    disable() {
        this._settings.disconnectObject(this);
        this._interfaceSettings.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this._visibility.destroy();
        this._visibility = null;
        this._lockScreenClocks.destroy();
        this._lockScreenClocks = null;
        this._overviewClocks.destroy();
        this._overviewClocks = null;
        this._clocks.forEach(clock => clock.destroy());
        this._clocks = [];
        this._settings = null;
        this._interfaceSettings = null;
    }

    _allClocks() {
        return [...this._clocks, ...this._lockScreenClocks.clocks];
    }

    /// The monitors (in the shell's numbering) that show a clock.
    _monitorIndices() {
        const count = Main.layoutManager.monitors.length;
        if (count === 0)
            return [];
        const mode = this._settings.get_string('monitor-mode');
        if (mode === 'all')
            return [...Array(count).keys()];
        if (mode === 'specific') {
            // Monitors are chosen by connector: the preferences and the shell
            // number them differently, and a connector survives replugging.
            const connector = this._settings.get_string('monitor-connector');
            const index = global.backend.get_monitor_manager().get_monitor_for_connector(connector);
            if (index >= 0 && index < count)
                return [index];
        }
        return [Main.layoutManager.primaryIndex];
    }

    _rebuild() {
        this._overviewClocks.setClocks([]);
        this._clocks.forEach(clock => clock.destroy());

        // Above the wallpaper, below every window.
        this._clocks = this._monitorIndices().map(index => {
            const clock = new GlassClock(this._settings, this._interfaceSettings, index);
            Main.layoutManager._backgroundGroup.add_child(clock);
            return clock;
        });
        this._overviewClocks.setClocks(this._clocks);
        this._lockScreenClocks.rebuild();
        this._visibility.update();
    }
}
