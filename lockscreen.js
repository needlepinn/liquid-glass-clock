// SPDX-License-Identifier: GPL-2.0-or-later
// Shows the clock on the lock screen, between its blurred wallpaper and the
// rest of the unlock dialog. The clock fades out as the password prompt
// slides in, like GNOME's own lock screen clock.

import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as UnlockDialog from 'resource:///org/gnome/shell/ui/unlockDialog.js';

import {GlassClock} from './clock.js';

export class LockScreenClocks {
    /// `getMonitors` returns the indices of the monitors to show clocks on.
    constructor(settings, interfaceSettings, getMonitors) {
        this._settings = settings;
        this._interfaceSettings = interfaceSettings;
        this._getMonitors = getMonitors;
        this._dialog = null;
        this._clocks = [];

        const self = this;
        this._injections = new InjectionManager();
        this._injections.overrideMethod(UnlockDialog.UnlockDialog.prototype, '_init',
            original => function (...args) {
                original.call(this, ...args);
                self._attach(this);
            });

        // The dialog of a screen that was locked before the extension was enabled.
        if (Main.screenShield?._dialog instanceof UnlockDialog.UnlockDialog)
            this._attach(Main.screenShield._dialog);
    }

    get clocks() {
        return this._clocks;
    }

    /// Creates the clocks again, after settings or monitors changed.
    rebuild() {
        const dialog = this._dialog;
        this._detach();
        if (dialog)
            this._attach(dialog);
    }

    destroy() {
        this._injections.clear();
        this._injections = null;
        this._detach();
    }

    _attach(dialog) {
        this._detach();
        this._dialog = dialog;
        dialog.connectObject('destroy', () => {
            this._settings.disconnectObject(this);
            this._clocks = [];
            this._dialog = null;
        }, this);
        this._settings.connectObject('changed::hide-lock-screen-clock',
            () => this._updateGnomeClock(), this);

        if (this._settings.get_boolean('lock-screen')) {
            for (const index of this._getMonitors()) {
                const clock = new GlassClock(this._settings, this._interfaceSettings, index,
                    {lockScreen: true});
                dialog.insert_child_above(clock, dialog._backgroundGroup);
                this._clocks.push(clock);
            }

            // 0 shows the clock page, 1 the password prompt.
            dialog._adjustment?.connectObject('notify::value', () => this._updateFade(), this);
            this._updateFade();
        }
        this._updateGnomeClock();
    }

    _detach() {
        if (!this._dialog)
            return;
        this._dialog.disconnectObject(this);
        this._dialog._adjustment?.disconnectObject(this);
        this._settings.disconnectObject(this);
        this._clocks.forEach(clock => clock.destroy());
        this._clocks = [];
        this._showGnomeClock(true);
        this._dialog = null;
    }

    _updateFade() {
        const progress = Math.min(Math.max(this._dialog?._adjustment?.value ?? 0, 0), 1);
        for (const clock of this._clocks)
            clock.setFade(1 - progress, false);
    }

    _updateGnomeClock() {
        const hide = this._clocks.length > 0 &&
            this._settings.get_boolean('hide-lock-screen-clock');
        this._showGnomeClock(!hide);
    }

    /// Shows or hides the time and date of GNOME's clock; its hint stays.
    _showGnomeClock(show) {
        const gnomeClock = this._dialog?._clock;
        for (const label of [gnomeClock?._time, gnomeClock?._date])
            label?.set({visible: show});
    }
}
