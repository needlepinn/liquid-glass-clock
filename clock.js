// SPDX-License-Identifier: GPL-2.0-or-later
import Clutter from 'gi://Clutter';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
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

Gio._promisify(Shell.Screenshot, 'composite_to_stream');

const FADE_TIME = 250;

// The lock screen blurs and darkens its wallpaper (see unlockDialog.js); the
// glass there starts from the same look.
const LOCK_BLUR_RADIUS = 90;
const LOCK_BLUR_BRIGHTNESS = 0.65;

// What adaptive colors move the tint and the date toward on bright wallpapers.
const ADAPT_DARK = {red: 0.08, green: 0.08, blue: 0.1};
const ADAPT_DATE = {red: 0.1, green: 0.1, blue: 0.12};

const smoothstep = (a, b, x) => {
    const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
    return t * t * (3 - 2 * t);
};

/// Average luminance (0 to 1) of the opaque pixels of a pixbuf, or null.
function averageLuminance(pixbuf) {
    const small = pixbuf.scale_simple(32, 32, GdkPixbuf.InterpType.BILINEAR);
    const data = small.read_pixel_bytes().get_data();
    const channels = small.get_n_channels();
    const stride = small.get_rowstride();
    const hasAlpha = small.get_has_alpha();
    let sum = 0, weight = 0;
    for (let y = 0; y < 32; y++) {
        for (let x = 0; x < 32; x++) {
            const i = y * stride + x * channels;
            const a = hasAlpha ? data[i + 3] / 255 : 1;
            if (a < 0.5)
                continue;
            sum += a * (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
            weight += a;
        }
    }
    return weight > 0 ? sum / weight : null;
}

/// The clock on the desktop. Its children, bottom to top:
///   shadow   - soft blurred silhouette of the clock
///   backdrop - blurred copy of the wallpaper behind the clock (captured, not shown)
///   shape    - the digits as an alpha mask (captured, not shown)
///   glass    - the shader combining the two captures into liquid glass
///   overlay  - the date
export const GlassClock = GObject.registerClass({
    GTypeName: 'LgcGlassClock',
}, class GlassClock extends Clutter.Actor {
    _init(settings, interfaceSettings, monitorIndex, {lockScreen = false} = {}) {
        super._init({name: 'liquid-glass-clock', reactive: false});
        this._settings = settings;
        this._interfaceSettings = interfaceSettings;
        this._monitorIndex = monitorIndex;
        this._lockScreen = lockScreen;
        this._geometry = null;
        this._metrics = null;
        this._timeText = '';
        this._dateText = '';
        this._secondsId = 0;
        this._sampleId = 0;
        this._luminance = null;
        this._fade = 1;
        this._forceVisible = false;
        this._destroyed = false;
        this._pangoContext = PangoCairo.FontMap.get_default().create_context();

        this._shadow = new St.DrawingArea();
        this._shadowBlur = new Shell.BlurEffect({mode: Shell.BlurMode.ACTOR, brightness: 1});
        this._shadow.add_effect(this._shadowBlur);
        this._shadow.connect('repaint', area => this._repaint(area, cr => this._drawShadow(cr)));

        // The wallpaper is drawn through a clone of a hidden copy, so that it is
        // always drawn whole instead of only where the screen was damaged.
        this._backdrop = new Clutter.Actor({name: 'lgc-backdrop', clip_to_allocation: true});
        this._backdropCapture = new CaptureEffect();
        this._backdropCapture.onCapture = () => this._scheduleSample();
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

    get monitorIndex() {
        return this._monitorIndex;
    }

    /// Re-reads every setting.
    updateStyle() {
        const s = this._settings;
        let radius = s.get_double('blur-radius');
        let brightness = s.get_double('blur-brightness');
        if (this._lockScreen) {
            const {scaleFactor} = St.ThemeContext.get_for_stage(global.stage);
            radius = Math.max(radius, LOCK_BLUR_RADIUS * scaleFactor);
            brightness *= LOCK_BLUR_BRIGHTNESS;
        }
        this._blurRadius = Math.round(radius);
        this._backdropBlur.radius = this._blurRadius;
        this._backdropBlur.brightness = brightness;

        this._updateColors();
        this._updateOpacity(false);
        this._updateSecondsTimer();
        this.refresh(true);

        // Turning adaptive colors on needs a sample even if nothing is redrawn.
        if (s.get_boolean('adaptive-colors') && this._luminance === null)
            this._scheduleSample();
    }

    /// How visible the clock is: 1 shown, 0 hidden, in between dimmed.
    setFade(fade, animate = true) {
        if (fade === this._fade)
            return;
        this._fade = fade;
        this._updateOpacity(animate);
    }

    /// Keeps the clock drawable while the overview shows clones of it: a clone
    /// draws nothing for a hidden source.
    setForceVisible(force) {
        if (force === this._forceVisible)
            return;
        this._forceVisible = force;
        this._updateOpacity(false);
    }

    /// The area of the digits and date in stage coordinates, without padding.
    getVisibleRect() {
        const g = this._geometry;
        if (!g)
            return null;
        return {
            x: this.fixed_x + g.padding,
            y: this.fixed_y + g.padding,
            width: g.width - 2 * g.padding,
            height: g.height - 2 * g.padding,
        };
    }

    _updateOpacity(animate) {
        const target = Math.round(this._settings.get_double('opacity') * this._fade * 255);
        const shown = target > 0 || this._forceVisible;
        this.remove_transition('opacity');

        if (shown && !this.visible) {
            this.show();
            // Whatever changed while hidden did not mark the captures dirty.
            for (const capture of [this._backdropCapture, this._shapeCapture, this._heightCapture])
                capture.invalidate();
            this._updateSecondsTimer();
            this.refresh(true);
        }

        const finish = () => {
            if (!shown) {
                this.hide();
                this._updateSecondsTimer();
            }
        };
        if (!animate || !this.mapped) {
            this.opacity = target;
            finish();
            return;
        }
        this.ease({
            opacity: target,
            duration: FADE_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: finish,
        });
    }

    /// Updates the text, and the layout when the text or settings changed.
    refresh(force = false) {
        // Hidden clocks catch up when shown again.
        if (!this.visible)
            return;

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

    /// Ticks once per second, at the start of each second, while seconds show.
    _updateSecondsTimer() {
        const wanted = this.visible && this._settings.get_boolean('show-seconds');
        if (wanted && !this._secondsId) {
            const ms = 1000 - Math.floor(GLib.DateTime.new_now_local().get_microsecond() / 1000);
            this._secondsId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms + 2, () => {
                this._secondsId = 0;
                this.refresh();
                this._updateSecondsTimer();
                return GLib.SOURCE_REMOVE;
            });
        } else if (!wanted && this._secondsId) {
            GLib.source_remove(this._secondsId);
            this._secondsId = 0;
        }
    }

    _layout(text, fontName, pixelSize, {letterSpacing = 0, tabular = false} = {}) {
        const layout = Pango.Layout.new(this._pangoContext);
        const desc = Pango.FontDescription.from_string(fontName);
        desc.set_absolute_size(pixelSize * Pango.SCALE);
        layout.set_font_description(desc);
        const attrs = new Pango.AttrList();
        if (letterSpacing)
            attrs.insert(Pango.attr_letter_spacing_new(Math.round(letterSpacing * Pango.SCALE)));
        if (tabular)
            attrs.insert(Pango.attr_font_features_new('tnum'));
        layout.set_attributes(attrs);
        layout.set_text(text, -1);
        return layout;
    }

    /// The font size giving digits of the wanted height, and the ink extents of
    /// all digits at that size. Only changes with the settings, so it is cached.
    _digitMetrics(font, size, stretch) {
        const key = `${font}\n${size}\n${stretch}`;
        if (this._metrics?.key !== key) {
            const [probeInk] = this._layout('0123456789', font, 100).get_pixel_extents();
            const fontSize = 100 * size / (Math.max(probeInk.height, 1) * stretch);
            const [refInk] = this._layout('0123456789', font, fontSize).get_pixel_extents();
            this._metrics = {key, fontSize, refInk};
        }
        return this._metrics;
    }

    _computeGeometry() {
        const s = this._settings;
        const font = s.get_string('font');
        const size = s.get_double('size');
        const stretch = s.get_double('stretch');
        const spacing = s.get_double('letter-spacing');
        const tabular = s.get_boolean('tabular-digits');

        const {fontSize, refInk} = this._digitMetrics(font, size, stretch);
        const timeLayout = this._layout(this._timeText, font, fontSize, {letterSpacing: spacing, tabular});
        // With equal width digits the logical width stays the same as the time
        // changes, so the clock neither moves nor resizes every second.
        const [timeInk, timeLogical] = timeLayout.get_pixel_extents();
        const timeBox = tabular ? timeLogical : timeInk;
        const timeWidth = timeBox.width;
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
            this._blurRadius * 1.2,
            (Math.abs(s.get_double('refraction')) + s.get_double('bevel')) * size,
            size * 0.08) + 12);

        const width = Math.ceil(Math.max(timeWidth, dateWidth) + 2 * padding);
        const height = Math.ceil(dateHeight + gap + timeHeight + 2 * padding);
        return {
            width, height, stretch, padding,
            timeLayout,
            timeX: (width - timeWidth) / 2 - timeBox.x,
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

    /// Glass tint and date color, moved toward dark on bright wallpapers when
    /// adaptive colors are on, so the clock stays readable.
    _updateColors() {
        const s = this._settings;
        const tint = parseColor(s.get_string('tint-color'));
        const date = parseColor(s.get_string('date-color'));
        let k = 0;
        if (s.get_boolean('adaptive-colors') && this._luminance !== null)
            k = s.get_double('adaptive-strength') * smoothstep(0.45, 0.8, this._luminance);
        const mix = (a, b) => a + (b - a) * k;

        const tintAmount = s.get_double('tint-strength') * tint.alpha;
        this._glassUniforms = {
            dispersion: s.get_double('dispersion'),
            highlight: s.get_double('highlight'),
            saturation: s.get_double('saturation'),
            tint: mix(tintAmount, Math.max(tintAmount, 0.5)),
            tint_r: mix(tint.red, ADAPT_DARK.red),
            tint_g: mix(tint.green, ADAPT_DARK.green),
            tint_b: mix(tint.blue, ADAPT_DARK.blue),
        };
        this._dateColor = {
            red: mix(date.red, ADAPT_DATE.red),
            green: mix(date.green, ADAPT_DATE.green),
            blue: mix(date.blue, ADAPT_DATE.blue),
            alpha: date.alpha,
        };
    }

    /// Measures the wallpaper behind the clock once it has settled, e.g. after
    /// a wallpaper fade, by reading back the captured backdrop texture.
    _scheduleSample() {
        if (!this._settings.get_boolean('adaptive-colors'))
            return;
        if (this._sampleId)
            GLib.source_remove(this._sampleId);
        this._sampleId = GLib.timeout_add(GLib.PRIORITY_LOW, 500, () => {
            this._sampleId = 0;
            this._sample().catch(e => console.error('Liquid Glass Clock: sampling failed:', e));
            return GLib.SOURCE_REMOVE;
        });
    }

    async _sample() {
        const target = this._backdropCapture.target;
        if (!target)
            return;
        const stream = Gio.MemoryOutputStream.new_resizable();
        const pixbuf = await Shell.Screenshot.composite_to_stream(
            target.texture, 0, 0, -1, -1, 1, null, 0, 0, 1, stream);
        stream.close(null);
        if (this._destroyed)
            return;

        const luminance = averageLuminance(pixbuf);
        if (luminance === null ||
            (this._luminance !== null && Math.abs(luminance - this._luminance) < 0.01))
            return;
        this._luminance = luminance;
        this._updateColors();
        this._glass.setUniforms(this._glassUniforms);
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
        const c = this._dateColor;
        cr.setSourceRGBA(c.red, c.green, c.blue, c.alpha);
        this._datePath(cr);
        cr.fill();
    }

    _onDestroy() {
        this._destroyed = true;
        if (this._secondsId)
            GLib.source_remove(this._secondsId);
        this._secondsId = 0;
        if (this._sampleId)
            GLib.source_remove(this._sampleId);
        this._sampleId = 0;
        this._wallClock?.disconnect(this._wallClockId);
        this._wallClock = null;
        this._bgManager?.destroy();
        this._bgManager = null;
    }
});
