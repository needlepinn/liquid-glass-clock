// SPDX-License-Identifier: GPL-2.0-or-later
// Decides how visible each desktop clock is from the windows in front of it.
// A clock hidden behind a window is not drawn at all, which also saves the GPU
// work of the glass while, for example, a video plays over it.

import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

// Windows that count as covering or occupying the desktop.
const WINDOW_TYPES = new Set([
    Meta.WindowType.NORMAL,
    Meta.WindowType.DIALOG,
    Meta.WindowType.MODAL_DIALOG,
    Meta.WindowType.UTILITY,
]);

const WINDOW_SIGNALS = [
    'notify::minimized',
    'notify::fullscreen',
    'notify::maximized-horizontally',
    'notify::maximized-vertically',
    'position-changed',
    'size-changed',
    'workspace-changed',
];

const contains = (outer, inner) =>
    outer.x <= inner.x && outer.y <= inner.y &&
    outer.x + outer.width >= inner.x + inner.width &&
    outer.y + outer.height >= inner.y + inner.height;

export class VisibilityController {
    /// `getClocks` returns the desktop clocks to update.
    constructor(settings, getClocks) {
        this._settings = settings;
        this._getClocks = getClocks;
        this._updateId = 0;
        this._windows = new Set();
        this._watching = false;

        this._settings.connectObject(
            'changed::window-behavior', () => this._sync(),
            'changed::dim-opacity', () => this.update(),
            this);
        this._sync();
    }

    destroy() {
        this._unwatch();
        this._settings.disconnectObject(this);
        if (this._updateId)
            GLib.source_remove(this._updateId);
        this._updateId = 0;
    }

    /// Recomputes every clock's fade now, e.g. after the clocks were rebuilt.
    update(animate = false) {
        const behavior = this._settings.get_string('window-behavior');
        const dim = this._settings.get_double('dim-opacity');
        const workspace = global.workspace_manager.get_active_workspace();
        const windows = behavior === 'always' ? [] : [...this._windows].filter(w =>
            !w.minimized && !w.skip_taskbar &&
            WINDOW_TYPES.has(w.get_window_type()) &&
            w.located_on_workspace(workspace));

        for (const clock of this._getClocks()) {
            const index = clock.monitorIndex;
            const onMonitor = windows.filter(w => w.get_monitor() === index);
            const rect = clock.getVisibleRect();
            const covered = onMonitor.some(w => w.is_fullscreen() || w.is_maximized()) ||
                (rect !== null && windows.some(w => contains(w.get_frame_rect(), rect)));
            const occupied = onMonitor.length > 0;

            let fade = 1;
            if (behavior === 'hide-covered')
                fade = covered ? 0 : 1;
            else if (behavior === 'dim')
                fade = covered ? 0 : occupied ? dim : 1;
            else if (behavior === 'desktop-only')
                fade = occupied ? 0 : 1;
            clock.setFade(fade, animate);
        }
    }

    _sync() {
        if (this._settings.get_string('window-behavior') === 'always')
            this._unwatch();
        else
            this._watch();
        this.update(true);
    }

    _queueUpdate() {
        if (this._updateId)
            return;
        this._updateId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._updateId = 0;
            this.update(true);
            return GLib.SOURCE_REMOVE;
        });
    }

    _watch() {
        if (this._watching)
            return;
        this._watching = true;
        const queue = () => this._queueUpdate();
        global.display.connectObject(
            'window-created', (_display, window) => {
                this._track(window);
                queue();
            },
            'in-fullscreen-changed', queue,
            'restacked', queue,
            'workareas-changed', queue,
            this);
        global.workspace_manager.connectObject('active-workspace-changed', queue, this);
        for (const actor of global.get_window_actors())
            this._track(actor.meta_window);
    }

    _unwatch() {
        if (!this._watching)
            return;
        this._watching = false;
        global.display.disconnectObject(this);
        global.workspace_manager.disconnectObject(this);
        for (const window of this._windows)
            window.disconnectObject(this);
        this._windows.clear();
    }

    _track(window) {
        if (this._windows.has(window))
            return;
        this._windows.add(window);
        const queue = () => this._queueUpdate();
        const args = WINDOW_SIGNALS.flatMap(signal => [signal, queue]);
        window.connectObject(...args,
            'unmanaged', () => {
                window.disconnectObject(this);
                this._windows.delete(window);
                queue();
            },
            this);
    }
}
