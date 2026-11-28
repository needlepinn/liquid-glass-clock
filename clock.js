// SPDX-License-Identifier: GPL-2.0-or-later
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GnomeDesktop from 'gi://GnomeDesktop';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import PangoCairo from 'gi://PangoCairo';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Background from 'resource:///org/gnome/shell/ui/background.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {CaptureEffect, GlassActor} from './glass.js';
import {parseColor} from './color.js';

/// The clock on the desktop. Its children, bottom to top:
///   shadow   - soft blurred silhouette of the clock
///   backdrop - blurred copy of the wallpaper behind the clock (captured, not shown)
///   shape    - the digits as an alpha mask (captured, not shown)
///   glass    - the shader combining the two captures into liquid glass
///   overlay  - the date
export const GlassClock = GObject.registerClass({
    GTypeName: 'LgcGlassClock',
}, class GlassClock extends Clutter.Actor {
    _init(settings, interfaceSettings, monitorIndex) {
        super._init({name: 'liquid-glass-clock', reactive: false});
        this._settings = settings;
        this._interfaceSettings = interfaceSettings;
        this._monitorIndex = monitorIndex;
        this._geometry = null;
        this._timeText = '';
        this._dateText = '';
        this._secondsId = 0;
        this._pangoContext = PangoCairo.FontMap.get_default().create_context();

        this._shadow = new St.DrawingArea();
        this._shadowBlur = new Shell.BlurEffect({mode: Shell.BlurMode.ACTOR, brightness: 1});
        this._shadow.add_effect(this._shadowBlur);
        this._shadow.connect('repaint', area => this._repaint(area, cr => this._drawShadow(cr)));

        // The wallpaper is drawn through a clone of a hidden copy, so that it is
        // always drawn whole instead of only where the screen was damaged.
        this._backdrop = new Clutter.Actor({name: 'lgc-backdrop', clip_to_allocation: true});
        this._backdropCapture = new CaptureEffect();
        this._backdrop.add_effect(this._backdropCapture); // first effect = outermost
        this._backdropBlur = new Shell.BlurEffect({mode: Shell.BlurMode.ACTOR});
        this._backdrop.add_effect(this._backdropBlur);
        this._wallpaper = new Clutter.Actor({opacity: 0});
        this._wallpaperClone = new Clutter.Clone({source: this._wallpaper});
        this._backdrop.add_child(this._wallpaper);
        this._backdrop.add_child(this._wallpaperClone);
        this._bgManager = new Background.BackgroundManager({
            container: this._wallpaper,
            monitorIndex,
            controlPosition: false,
        });

        this._shape = new St.DrawingArea();
        this._shapeCapture = new CaptureEffect();
        this._shape.add_effect(this._shapeCapture);
        this._shape.connect('repaint', area => this._repaint(area, cr => this._drawShape(cr)));

        // The shape blurred by the bevel width, a height map for the glass edge.
        this._height = new St.DrawingArea();
        this._heightCapture = new CaptureEffect();
        this._height.add_effect(this._heightCapture);
        this._heightBlur = new Shell.BlurEffect({mode: Shell.BlurMode.ACTOR, brightness: 1});
        this._height.add_effect(this._heightBlur);
        this._height.connect('repaint', area => this._repaint(area, cr => this._drawShape(cr)));

        this._glass = new GlassActor(this._backdropCapture, this._shapeCapture, this._heightCapture);

        this._overlay = new St.DrawingArea();
        this._overlay.connect('repaint', area => this._repaint(area, cr => this._drawOverlay(cr)));

        this._layers = [this._shadow, this._backdrop, this._shape, this._height, this._glass, this._overlay];
        for (const child of this._layers)
            this.add_child(child);

        this._wallClock = new GnomeDesktop.WallClock({time_only: true});
        this._wallClockId = this._wallClock.connect('notify::clock', () => this.refresh());

        this.connect('destroy', () => this._onDestroy());
        this.connect('resource-scale-changed', () => this._relayout());

        this.updateStyle();
    }

    /// Re-reads every setting.
    updateStyle() {
        const s = this._settings;
        this.opacity = Math.round(s.get_double('opacity') * 255);
        this._backdropBlur.radius = Math.round(s.get_double('blur-radius'));
        this._backdropBlur.brightness = s.get_double('blur-brightness');

        const tint = parseColor(s.get_string('tint-color'));
        this._glassUniforms = {
            dispersion: s.get_double('dispersion'),
            highlight: s.get_double('highlight'),
            saturation: s.get_double('saturation'),
            tint: s.get_double('tint-strength') * tint.alpha,
            tint_r: tint.red,
            tint_g: tint.green,
            tint_b: tint.blue,
        };

        this._updateSecondsTimer();
        this.refresh(true);
    }

    /// Updates the text, and the layout when the text or settings changed.
    refresh(force = false) {
        const now = GLib.DateTime.new_now_local();
        const timeText = this._formatTime(now);
        const dateText = this._settings.get_boolean('show-date')
            ? now.format(this._settings.get_string('date-format')) ?? '' : '';
        if (!force && timeText === this._timeText && dateText === this._dateText)
            return;

        this._timeText = timeText;
        this._dateText = dateText;
        this._relayout();
    }

    _formatTime(now) {
        let format = this._settings.get_string('time-format');
        if (format === 'system')
            format = this._interfaceSettings.get_string('clock-format');
        const seconds = this._settings.get_boolean('show-seconds');
        if (format === '12h')
            return now.format(seconds ? '%-l:%M:%S' : '%-l:%M');
        return now.format(seconds ? '%H:%M:%S' : '%H:%M');
    }

    _updateSecondsTimer() {
        const wanted = this._settings.get_boolean('show-seconds');
        if (wanted && !this._secondsId) {
            this._secondsId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
                this.refresh();
                return GLib.SOURCE_CONTINUE;
            });
        } else if (!wanted && this._secondsId) {
            GLib.source_remove(this._secondsId);
            this._secondsId = 0;
        }
    }

    _layout(text, fontName, pixelSize, letterSpacing = 0) {
        const layout = Pango.Layout.new(this._pangoContext);
        const desc = Pango.FontDescription.from_string(fontName);
        desc.set_absolute_size(pixelSize * Pango.SCALE);
        layout.set_font_description(desc);
        if (letterSpacing) {
            const attrs = new Pango.AttrList();
            attrs.insert(Pango.attr_letter_spacing_new(Math.round(letterSpacing * Pango.SCALE)));
            layout.set_attributes(attrs);
        }
        layout.set_text(text, -1);
        return layout;
    }

    _computeGeometry() {
        const s = this._settings;
        const font = s.get_string('font');
        const size = s.get_double('size');
        const stretch = s.get_double('stretch');
        const spacing = s.get_double('letter-spacing');

        // Size the font so that the digits are `size` pixels tall once stretched.
        const [probeInk] = this._layout('0123456789', font, 100).get_pixel_extents();
        const fontSize = 100 * size / (Math.max(probeInk.height, 1) * stretch);
        const [refInk] = this._layout('0123456789', font, fontSize).get_pixel_extents();
        const timeLayout = this._layout(this._timeText, font, fontSize, spacing);
        const [timeInk] = timeLayout.get_pixel_extents();
        const timeWidth = timeInk.width;
        const timeHeight = refInk.height * stretch;

        let dateLayout = null, dateWidth = 0, dateHeight = 0, gap = 0;
        if (this._dateText) {
            const dateSize = s.get_double('date-size');
            dateLayout = this._layout(this._dateText, s.get_string('date-font'), dateSize);
            const [, dateLogical] = dateLayout.get_pixel_extents();
            dateWidth = dateLogical.width;
            dateHeight = dateLogical.height;
            gap = dateSize * 0.35;
        }

        // Room around the text for the shadow, the blur fading out at the edge
        // of the captured wallpaper, and the refraction reaching outside.
        const padding = Math.ceil(Math.max(
            s.get_double('blur-radius') * 1.2,
            (Math.abs(s.get_double('refraction')) + s.get_double('bevel')) * size,
            size * 0.08) + 12);

        const width = Math.ceil(Math.max(timeWidth, dateWidth) + 2 * padding);
        const height = Math.ceil(dateHeight + gap + timeHeight + 2 * padding);
        return {
            width, height, stretch, padding,
            timeLayout,
            timeX: (width - timeWidth) / 2 - timeInk.x,
            timeY: padding + dateHeight + gap - refInk.y * stretch,
            dateLayout,
            dateX: (width - dateWidth) / 2,
            dateY: padding,
            shadowOffset: Math.max(2, size * 0.015),
            shadowRadius: Math.round(Math.min(Math.max(size * 0.06, 6), 60)),
        };
    }

    _relayout() {
        const monitor = Main.layoutManager.monitors[this._monitorIndex];
        if (!monitor || !this._timeText)
            return;

        const g = this._geometry = this._computeGeometry();
        const fx = this._settings.get_double('position-x');
        const fy = this._settings.get_double('position-y');
        // Position the visible clock; its padding may reach past the monitor edge.
        const p = g.padding;
        const x = Math.round(monitor.x - p + fx * Math.max(monitor.width - g.width + 2 * p, 0));
        const y = Math.round(monitor.y - p + fy * Math.max(monitor.height - g.height + 2 * p, 0));
        this.set_position(x, y);
        this.set_size(g.width, g.height);
        for (const child of this._layers) {
            child.set_position(0, 0);
            child.set_size(g.width, g.height);
        }
        this._wallpaperClone.set_position(monitor.x - x, monitor.y - y);
        this._shadowBlur.radius = g.shadowRadius;

        // The edge is sized relative to the digits, so it looks the same at any size.
        const size = this._settings.get_double('size');
        const bevel = Math.max(1, this._settings.get_double('bevel') * size);
        const scale = this.get_resource_scale() || 1;
        this._heightBlur.radius = Math.round(bevel);
        this._glass.setUniforms({
            ...this._glassUniforms,
            bevel: bevel * scale,
            refraction: this._settings.get_double('refraction') * size * scale,
        });

        this._shadow.queue_repaint();
        this._shape.queue_repaint();
        this._height.queue_repaint();
        this._overlay.queue_repaint();
    }

    _repaint(area, draw) {
        const cr = area.get_context();
        try {
            if (this._geometry)
                draw(cr);
        } finally {
            cr.$dispose();
        }
    }

    _timePath(cr, dy = 0) {
        const g = this._geometry;
        cr.save();
        cr.translate(g.timeX, g.timeY + dy);
        cr.scale(1, g.stretch);
        cr.moveTo(0, 0);
        PangoCairo.layout_path(cr, g.timeLayout);
        cr.restore();
    }

    _datePath(cr, dy = 0) {
        const g = this._geometry;
        if (!g.dateLayout)
            return;
        cr.moveTo(g.dateX, g.dateY + dy);
        PangoCairo.layout_path(cr, g.dateLayout);
    }

    _drawShadow(cr) {
        const g = this._geometry;
        const alpha = this._settings.get_double('shadow-opacity');
        if (alpha <= 0)
            return;
        cr.setSourceRGBA(0, 0, 0, alpha);
        this._timePath(cr, g.shadowOffset);
        cr.fill();
        cr.setSourceRGBA(0, 0, 0, alpha * 0.8);
        this._datePath(cr, g.shadowOffset * 0.5);
        cr.fill();
    }

    _drawShape(cr) {
        cr.setSourceRGBA(1, 1, 1, 1);
        this._timePath(cr);
        cr.fill();
    }

    _drawOverlay(cr) {
        if (!this._geometry.dateLayout)
            return;
        const c = parseColor(this._settings.get_string('date-color'));
        cr.setSourceRGBA(c.red, c.green, c.blue, c.alpha);
        this._datePath(cr);
        cr.fill();
    }

    _onDestroy() {
        if (this._secondsId)
            GLib.source_remove(this._secondsId);
        this._secondsId = 0;
        this._wallClock?.disconnect(this._wallClockId);
        this._wallClock?.run_dispose();
        this._wallClock = null;
        this._bgManager?.destroy();
        this._bgManager = null;
    }
});
