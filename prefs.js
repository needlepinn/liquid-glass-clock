// SPDX-License-Identifier: GPL-2.0-or-later
import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import Pango from 'gi://Pango';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

function scaleRow(settings, key, title, {min, max, step, subtitle = null, format = null}) {
    // Gtk.Scale also rounds its value to the digits it shows.
    const digits = Math.max(0, Math.ceil(-Math.log10(step) - 1e-9));
    const adjustment = new Gtk.Adjustment({
        lower: min, upper: max, step_increment: step, page_increment: step * 10,
    });
    const scale = new Gtk.Scale({
        adjustment,
        digits,
        draw_value: true,
        value_pos: Gtk.PositionType.LEFT,
        hexpand: true,
        width_request: 240,
        valign: Gtk.Align.CENTER,
    });
    if (format)
        scale.set_format_value_func((_scale, value) => format(value));
    settings.bind(key, adjustment, 'value', Gio.SettingsBindFlags.DEFAULT);

    const row = new Adw.ActionRow({title, subtitle});
    row.add_suffix(scale);
    return row;
}

function spinRow(settings, key, title, {min, max, step, digits = 0, subtitle = null}) {
    const row = Adw.SpinRow.new_with_range(min, max, step);
    row.set({title, subtitle, digits});
    settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
    return row;
}

function switchRow(settings, key, title, subtitle = null) {
    const row = new Adw.SwitchRow({title, subtitle});
    settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
    return row;
}

/// Keeps a widget in sync with a key, also when the key is reset elsewhere.
function syncWithKey(widget, settings, key, sync) {
    sync();
    const id = settings.connect(`changed::${key}`, sync);
    widget.connect('destroy', () => settings.disconnect(id));
}

function fontRow(settings, key, title) {
    const button = new Gtk.FontDialogButton({
        dialog: new Gtk.FontDialog({title}),
        level: Gtk.FontLevel.FACE,
        use_font: true,
        valign: Gtk.Align.CENTER,
    });
    syncWithKey(button, settings, key, () => {
        button.font_desc = Pango.FontDescription.from_string(settings.get_string(key));
    });
    button.connect('notify::font-desc', () => {
        const desc = button.font_desc.copy();
        desc.unset_fields(Pango.FontMask.SIZE);
        const value = desc.to_string();
        if (value !== settings.get_string(key))
            settings.set_string(key, value);
    });

    const row = new Adw.ActionRow({title, activatable_widget: button});
    row.add_suffix(button);
    return row;
}

function colorRow(settings, key, title, withAlpha) {
    const button = new Gtk.ColorDialogButton({
        dialog: new Gtk.ColorDialog({title, with_alpha: withAlpha}),
        valign: Gtk.Align.CENTER,
    });
    syncWithKey(button, settings, key, () => {
        const rgba = new Gdk.RGBA();
        if (rgba.parse(settings.get_string(key)))
            button.rgba = rgba;
    });
    button.connect('notify::rgba', () => {
        const value = button.rgba.to_string();
        if (value !== settings.get_string(key))
            settings.set_string(key, value);
    });

    const row = new Adw.ActionRow({title, activatable_widget: button});
    row.add_suffix(button);
    return row;
}

function comboRow(settings, key, title, labels, toIndex, fromIndex, subtitle = null) {
    const row = new Adw.ComboRow({title, subtitle, model: Gtk.StringList.new(labels)});
    syncWithKey(row, settings, key, () => {
        const index = toIndex(settings);
        if (row.selected !== index)
            row.selected = index;
    });
    row.connect('notify::selected', () => fromIndex(settings, row.selected));
    return row;
}

function group(title, rows, description = null) {
    const g = new Adw.PreferencesGroup({title, description});
    rows.forEach(row => g.add(row));
    return g;
}

const percent = value => `${Math.round(value * 100)}%`;
const pixels = value => `${Math.round(value)} px`;

export default class LiquidGlassClockPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window._settings = settings;
        window.set_default_size(680, 820);
        window.search_enabled = true;

        window.add(this._clockPage(settings));
        window.add(this._glassPage(settings));
        window.add(this._positionPage(settings));
    }

    _clockPage(settings) {
        const page = new Adw.PreferencesPage({
            title: 'Clock',
            icon_name: 'preferences-system-time-symbolic',
        });

        const formats = ['system', '12h', '24h'];
        page.add(group('Time', [
            comboRow(settings, 'time-format', 'Time Format',
                ['Follow System', '12-Hour', '24-Hour'],
                s => Math.max(formats.indexOf(s.get_string('time-format')), 0),
                (s, i) => s.set_string('time-format', formats[i])),
            switchRow(settings, 'show-seconds', 'Show Seconds'),
            fontRow(settings, 'font', 'Font'),
            spinRow(settings, 'size', 'Height', {
                min: 40, max: 1200, step: 10,
                subtitle: 'Height of the digits in pixels',
            }),
            scaleRow(settings, 'stretch', 'Vertical Stretch', {
                min: 0.6, max: 3, step: 0.05,
                subtitle: 'Makes the digits taller and narrower, like the iOS clock',
                format: v => `${v.toFixed(2)}×`,
            }),
            spinRow(settings, 'letter-spacing', 'Letter Spacing', {
                min: -100, max: 200, step: 1,
                subtitle: 'Extra space between the digits in pixels',
            }),
        ]));

        const dateFormat = new Adw.EntryRow({title: 'Date Format', show_apply_button: true});
        syncWithKey(dateFormat, settings, 'date-format', () => {
            if (dateFormat.text !== settings.get_string('date-format'))
                dateFormat.text = settings.get_string('date-format');
        });
        dateFormat.connect('apply', () => settings.set_string('date-format', dateFormat.text));

        page.add(group('Date', [
            switchRow(settings, 'show-date', 'Show Date'),
            dateFormat,
            fontRow(settings, 'date-font', 'Font'),
            spinRow(settings, 'date-size', 'Size', {min: 8, max: 200, step: 1, subtitle: 'Font size in pixels'}),
            colorRow(settings, 'date-color', 'Color', true),
        ], 'The format uses strftime codes: %a weekday, %A full weekday, %b month, ' +
           '%B full month, %-d day, %Y year. For example "%A, %B %-d".'));

        return page;
    }

    _glassPage(settings) {
        const page = new Adw.PreferencesPage({
            title: 'Glass',
            icon_name: 'weather-overcast-symbolic',
        });

        page.add(group('Frosting', [
            scaleRow(settings, 'blur-radius', 'Blur', {
                min: 0, max: 200, step: 1, format: pixels,
                subtitle: 'How blurred the wallpaper looks through the glass',
            }),
            scaleRow(settings, 'blur-brightness', 'Brightness', {min: 0, max: 1, step: 0.01, format: percent}),
            scaleRow(settings, 'saturation', 'Saturation', {min: 0, max: 3, step: 0.05, format: percent}),
            colorRow(settings, 'tint-color', 'Tint Color', false),
            scaleRow(settings, 'tint-strength', 'Tint Strength', {
                min: 0, max: 1, step: 0.01, format: percent,
                subtitle: 'Higher values make the glass more milky',
            }),
        ]));

        page.add(group('Edge', [
            scaleRow(settings, 'bevel', 'Edge Roundness', {
                min: 0.005, max: 0.25, step: 0.005, format: v => `${(v * 100).toFixed(1)}%`,
                subtitle: 'Width of the curved glass edge, relative to the digit height',
            }),
            scaleRow(settings, 'refraction', 'Refraction', {
                min: -0.25, max: 0.25, step: 0.005, format: v => `${(v * 100).toFixed(1)}%`,
                subtitle: 'How far the edge bends the wallpaper; negative values magnify',
            }),
            scaleRow(settings, 'dispersion', 'Color Fringing', {min: 0, max: 1, step: 0.01, format: percent}),
            scaleRow(settings, 'highlight', 'Edge Highlight', {
                min: 0, max: 2, step: 0.01, format: percent,
                subtitle: 'Light reflected by the edge of the glass',
            }),
        ]));

        page.add(group('Appearance', [
            scaleRow(settings, 'shadow-opacity', 'Shadow', {min: 0, max: 1, step: 0.01, format: percent}),
            scaleRow(settings, 'opacity', 'Opacity', {min: 0, max: 1, step: 0.01, format: percent}),
        ]));

        return page;
    }

    _positionPage(settings) {
        const page = new Adw.PreferencesPage({
            title: 'Position',
            icon_name: 'video-display-symbolic',
        });

        const monitors = Gdk.Display.get_default().get_monitors();
        const labels = ['Primary Monitor'];
        for (let i = 0; i < monitors.get_n_items(); i++) {
            const monitor = monitors.get_item(i);
            const name = [monitor.manufacturer, monitor.model].filter(Boolean).join(' ') ||
                monitor.connector || '';
            labels.push(`Monitor ${i + 1}${name ? ` (${name})` : ''}`);
        }
        const monitorIndex = settings.get_int('monitor');
        if (monitorIndex >= monitors.get_n_items())
            labels.push(`Monitor ${monitorIndex + 1} (disconnected)`);

        page.add(group('Placement', [
            comboRow(settings, 'monitor', 'Monitor', labels,
                s => Math.min(s.get_int('monitor') + 1, labels.length - 1),
                (s, i) => s.set_int('monitor', i - 1)),
            scaleRow(settings, 'position-x', 'Horizontal Position', {
                min: 0, max: 1, step: 0.005, format: percent,
                subtitle: 'From the left edge to the right edge',
            }),
            scaleRow(settings, 'position-y', 'Vertical Position', {
                min: 0, max: 1, step: 0.005, format: percent,
                subtitle: 'From the top edge to the bottom edge',
            }),
        ]));

        const reset = new Adw.ButtonRow({title: 'Reset All Settings'});
        reset.add_css_class('destructive-action');
        reset.connect('activated', () => {
            for (const key of settings.settings_schema.list_keys())
                settings.reset(key);
        });
        page.add(group('', [reset]));

        return page;
    }
}
