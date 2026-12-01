// SPDX-License-Identifier: GPL-2.0-or-later
// Shows the clock on the workspace backgrounds of the overview. The overview
// hides the window group, which holds the desktop clock, and draws each
// workspace over its own scaled copy of the wallpaper; a scaled clone of the
// clock is added on top of each of those copies.

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';

import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Workspace from 'resource:///org/gnome/shell/ui/workspace.js';

/// Sits over a workspace background, which is laid out as the whole monitor
/// scaled down, and places a clone of the clock where the clock is on the
/// monitor, scaled the same way.
const OverviewClock = GObject.registerClass({
    GTypeName: 'LgcOverviewClock',
}, class OverviewClock extends Clutter.Actor {
    _init(clock, monitorIndex, settings) {
        super._init({
            name: 'lgc-overview-clock',
            reactive: false,
            x_expand: true,
            y_expand: true,
        });
        this._monitorIndex = monitorIndex;
        this._clone = new Clutter.Clone({source: clock});
        this.add_child(this._clone);
        // The clock is placed with set_position() and set_size(), outside of
        // any layout pass, so following those is enough.
        clock.connectObject(
            'notify::fixed-x', () => this.queue_relayout(),
            'notify::fixed-y', () => this.queue_relayout(),
            'notify::natural-width', () => this.queue_relayout(),
            'notify::natural-height', () => this.queue_relayout(),
            this);

        // A clone draws its source at the clone's own opacity, so the clock
        // shows here even while it is faded out on the desktop.
        const updateOpacity = () =>
            (this._clone.opacity = Math.round(settings.get_double('opacity') * 255));
        settings.connectObject('changed::opacity', updateOpacity, this);
        updateOpacity();
    }

    vfunc_allocate(box) {
        this.set_allocation(box);

        const clock = this._clone.source;
        const monitor = Main.layoutManager.monitors[this._monitorIndex];
        if (!clock || !monitor)
            return;

        const [width, height] = box.get_size();
        const sx = width / monitor.width;
        const sy = height / monitor.height;

        // Outside the work area there is no wallpaper in the overview.
        const workArea = Main.layoutManager.getWorkAreaForMonitor(this._monitorIndex);
        this.set_clip(
            (workArea.x - monitor.x) * sx, (workArea.y - monitor.y) * sy,
            workArea.width * sx, workArea.height * sy);

        // A clone scales its source to fit its allocation.
        const childBox = new Clutter.ActorBox();
        childBox.set_origin((clock.fixed_x - monitor.x) * sx, (clock.fixed_y - monitor.y) * sy);
        childBox.set_size(clock.natural_width * sx, clock.natural_height * sy);
        this._clone.allocate(childBox);
    }
});

export class OverviewClocks {
    constructor(settings) {
        this._settings = settings;
        this._clocks = new Map();
        this._backgrounds = new Set();
        this._overlays = new Map();

        const self = this;
        this._injections = new InjectionManager();
        this._injections.overrideMethod(Workspace.WorkspaceBackground.prototype, '_init',
            original => function (...args) {
                original.call(this, ...args);
                self._track(this);
            });

        // The workspace backgrounds that existed before the extension was enabled.
        const visit = actor => {
            if (actor instanceof Workspace.WorkspaceBackground)
                this._track(actor);
            else
                actor.get_children().forEach(visit);
        };
        visit(Main.layoutManager.overviewGroup);

        // A clone draws nothing for a hidden source, so clocks hidden behind
        // windows are made drawable while the overview shows.
        Main.overview.connectObject(
            'showing', () => this._forceVisible(true),
            'hidden', () => this._forceVisible(false),
            this);
    }

    /// Clones the given clocks into the overview.
    setClocks(clocks) {
        for (const overlays of this._overlays.values())
            overlays.forEach(overlay => overlay.destroy());
        this._overlays.clear();

        this._clocks = new Map(clocks.map(clock => [clock.monitorIndex, clock]));
        this._forceVisible(Main.overview.visible);
        for (const background of this._backgrounds)
            this._attach(background);
    }

    destroy() {
        Main.overview.disconnectObject(this);
        this._injections.clear();
        this._injections = null;
        this._forceVisible(false);
        this.setClocks([]);
        for (const background of this._backgrounds)
            background.disconnectObject(this);
        this._backgrounds.clear();
    }

    _forceVisible(force) {
        for (const clock of this._clocks.values())
            clock.setForceVisible(force);
    }

    _track(background) {
        if (this._backgrounds.has(background))
            return;
        this._backgrounds.add(background);
        background.connectObject('destroy', () => {
            this._backgrounds.delete(background);
            this._overlays.delete(background);
        }, this);
        this._attach(background);
    }

    _attach(background) {
        const clock = this._clocks.get(background._monitorIndex);
        // The bin holds the wallpaper and is clipped to the workspace.
        const bin = background._bin;
        if (!clock || !bin)
            return;
        const overlay = new OverviewClock(clock, background._monitorIndex, this._settings);
        bin.add_child(overlay);
        this._overlays.set(background, [overlay]);
    }
}
