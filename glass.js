// SPDX-License-Identifier: GPL-2.0-or-later
// The liquid glass rendering: two captured textures (the blurred wallpaper and
// the shape of the digits) are combined by a GLSL shader into frosted glass
// with a refracting, light catching rounded edge.
//
// The capture technique follows Blur my Shell's static blur
// (https://github.com/aunetx/blur-my-shell, src/render/static_blur): actors are
// drawn into offscreen Cogl framebuffers from a Clutter.Effect, only when they
// changed, and the textures are then sampled by a custom Cogl pipeline.

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';

/// Keeps what its actor draws in a texture for other actors to use, without
/// drawing anything on the stage itself. The actor is drawn again only once it
/// (or one of its children) changed.
export const CaptureEffect = GObject.registerClass({
    GTypeName: 'LgcCaptureEffect',
}, class CaptureEffect extends Clutter.Effect {
    _init() {
        super._init();
        this.target = null;
        this._valid = false;
        /// Called during paint each time the actor is drawn again.
        this.onCapture = null;
    }

    /// Draws the actor again on the next paint, even if it looks unchanged:
    /// changes made while it was hidden do not mark it dirty.
    invalidate() {
        this._valid = false;
        this.get_actor()?.queue_redraw();
    }

    vfunc_paint_node(node, paintContext, flags) {
        const actor = this.get_actor();
        const framebuffer = paintContext.get_framebuffer();
        if (!actor || !framebuffer || actor.width < 1 || actor.height < 1)
            return;

        const scale = actor.get_resource_scale();
        const width = Math.max(1, Math.ceil(actor.width * scale));
        const height = Math.max(1, Math.ceil(actor.height * scale));
        const context = framebuffer.get_context();
        if (this.target?.context !== context ||
            this.target.width !== width || this.target.height !== height)
            this._createTarget(context, width, height);

        if (this._valid && !(flags & Clutter.EffectPaintFlags.ACTOR_DIRTY))
            return;

        this.target.framebuffer.orthographic(0, 0, actor.width, actor.height, -1, 1);
        const layer = Clutter.LayerNode.new_to_framebuffer(
            this.target.framebuffer, this.target.pipeline);
        layer.set_name('LgcCapture');
        layer.add_child(new Clutter.ActorNode(actor, 255));
        node.add_child(layer);
        this._valid = true;
        this.onCapture?.();
    }

    _createTarget(context, width, height) {
        const texture = Cogl.Texture2D.new_with_size(context, width, height);
        texture.set_components(Cogl.TextureComponents.RGBA);
        texture.allocate();
        const framebuffer = Cogl.Offscreen.new_with_texture(texture);
        framebuffer.allocate();
        framebuffer.set_modelview_matrix(new Graphene.Matrix().init_identity());

        const pipeline = Cogl.Pipeline.new(context);
        pipeline.set_layer_texture(0, texture);
        this.target = {context, texture, framebuffer, pipeline, width, height};
        this._valid = false;
    }

    // No vfunc_set_actor override: Clutter calls it while tearing down the
    // stage at shell exit, after GJS is gone, which crashes gnome-shell. Each
    // effect stays on one actor, and paint recreates the target when needed.
});

const DECLARATIONS = `
uniform float lgc_width;
uniform float lgc_height;
uniform float lgc_bevel;
uniform float lgc_refraction;
uniform float lgc_dispersion;
uniform float lgc_highlight;
uniform float lgc_saturation;
uniform float lgc_tint;
uniform float lgc_tint_r;
uniform float lgc_tint_g;
uniform float lgc_tint_b;
`;

// cogl_sampler0: blurred wallpaper
// cogl_sampler1: shape of the digits (alpha)
// cogl_sampler2: the same shape, blurred by the bevel width: a smooth height map
const CODE = `
vec2 uv = cogl_tex_coord_in[0].xy;
vec2 texel = vec2(1.0 / lgc_width, 1.0 / lgc_height);
float coverage = texture2D(cogl_sampler1, uv).a;

if (coverage < 0.002) {
    cogl_color_out = vec4(0.0);
} else {
    // The blurred shape is 0.5 on the outline and reaches 1 a bevel width
    // inside it; its slope points inward.
    float inside = texture2D(cogl_sampler2, uv).a;
    vec2 d = texel * 1.5;
    vec2 slope = vec2(
        texture2D(cogl_sampler2, uv + vec2(d.x, 0.0)).a - texture2D(cogl_sampler2, uv - vec2(d.x, 0.0)).a,
        texture2D(cogl_sampler2, uv + vec2(0.0, d.y)).a - texture2D(cogl_sampler2, uv - vec2(0.0, d.y)).a);
    float len = length(slope);
    vec2 normal = len > 0.00001 ? -slope / len : vec2(0.0);

    // 1 on the outline, 0 once the whole bevel lies inside the shape.
    float edge = 1.0 - smoothstep(0.45, 0.98, inside);

    // Refraction: the rounded edge bends the wallpaper, more so near the rim,
    // and splits the colors slightly apart.
    float bend = edge * edge;
    vec2 offset = normal * bend * lgc_refraction * texel;
    vec2 split = offset * lgc_dispersion * 0.4;
    vec4 sr = texture2D(cogl_sampler0, uv + offset + split);
    vec4 sg = texture2D(cogl_sampler0, uv + offset);
    vec4 sb = texture2D(cogl_sampler0, uv + offset - split);
    vec3 color = vec3(sr.r / max(sr.a, 0.001),
                      sg.g / max(sg.a, 0.001),
                      sb.b / max(sb.a, 0.001));

    float luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
    color = mix(vec3(luma), color, lgc_saturation);
    color = mix(color, vec3(lgc_tint_r, lgc_tint_g, lgc_tint_b), lgc_tint);

    // Light from the top left: a bright thin rim on the lit side, a fainter
    // one on the opposite side, and a soft sheen across the bevel.
    vec2 light = normalize(vec2(-0.55, -0.85));
    float facing = dot(normal, light);
    float rim = smoothstep(0.55, 1.0, edge);
    float glare = rim * (max(facing, 0.0) * 0.85 + max(-facing, 0.0) * 0.4 + 0.1)
                + bend * (max(facing, 0.0) * 0.25 + 0.06);
    color += vec3(glare) * lgc_highlight;

    cogl_color_out = vec4(clamp(color, 0.0, 1.0), 1.0) * coverage * cogl_color_in.a;
}
`;

let snippet = null;
function getSnippet() {
    if (!snippet) {
        snippet = Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, DECLARATIONS, null);
        snippet.set_replace(CODE);
    }
    return snippet;
}

/// Draws the glass from the textures of the wallpaper and shape captures.
/// It must be painted after the actors holding those captures.
export const GlassActor = GObject.registerClass({
    GTypeName: 'LgcGlassActor',
}, class GlassActor extends Clutter.Actor {
    _init(backdropCapture, shapeCapture, heightCapture) {
        super._init({name: 'lgc-glass'});
        this._captures = [backdropCapture, shapeCapture, heightCapture];
        this._context = null;
        this._pipeline = null;
        this._textures = [null, null, null];
        this._uniforms = {};
        this._appliedUniforms = null;
        this._box = new Clutter.ActorBox();
        this._color = new Cogl.Color();
    }

    /// Takes shader parameters, see DECLARATIONS (without the lgc_ prefix).
    setUniforms(uniforms) {
        this._uniforms = {...this._uniforms, ...uniforms};
        this._appliedUniforms = null;
        this.queue_redraw();
    }

    vfunc_paint_node(node, _paintContext) {
        const targets = this._captures.map(capture => capture.target);
        if (targets.some(target => !target))
            return;
        const [backdrop, shape] = targets;

        if (this._context !== backdrop.context) {
            this._context = backdrop.context;
            this._pipeline = Cogl.Pipeline.new(this._context);
            for (const layer of [0, 1, 2]) {
                this._pipeline.set_layer_filters(layer,
                    Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
                this._pipeline.set_layer_wrap_mode(layer, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
            }
            this._pipeline.add_snippet(getSnippet());
            this._textures = [null, null, null];
            this._appliedUniforms = null;
        }

        targets.forEach(({texture}, layer) => {
            if (this._textures[layer] !== texture) {
                this._pipeline.set_layer_texture(layer, texture);
                this._textures[layer] = texture;
            }
        });

        const uniforms = {...this._uniforms, width: shape.width, height: shape.height};
        if (!this._appliedUniforms ||
            Object.keys(uniforms).some(k => this._appliedUniforms[k] !== uniforms[k])) {
            for (const [name, value] of Object.entries(uniforms)) {
                const location = this._pipeline.get_uniform_location(`lgc_${name}`);
                if (location >= 0)
                    this._pipeline.set_uniform_1f(location, value);
            }
            this._appliedUniforms = uniforms;
        }

        const opacity = this.get_paint_opacity() / 255;
        this._color.init_from_4f(opacity, opacity, opacity, opacity);
        this._pipeline.set_color(this._color);

        const output = new Clutter.PipelineNode(this._pipeline);
        output.set_name('LgcGlass');
        this._box.init(0, 0, this.width, this.height);
        output.add_texture_rectangle(this._box, 0, 0, 1, 1);
        node.add_child(output);
    }
});
