# Liquid Glass Clock

A GNOME Shell extension (GNOME 51) that puts a large iOS lock-screen-style
digital clock on the desktop, drawn in frosted "liquid glass": the wallpaper
behind the digits is blurred, tinted and bent by a rounded, light-catching edge.

![The clock on the desktop over a purple glass sculpture wallpaper](screenshots/desktop.png)

The glass takes its color from whatever is behind it:

| | |
| --- | --- |
| ![Clock over a pink and red gradient](screenshots/clock-amber.png) | ![Clock over golden gears](screenshots/clock-glasscurtains.png) |
| ![Clock over an orange and yellow wallpaper](screenshots/clock-f45.png) | ![Clock over pale folded glass](screenshots/clock-fold.png) |

Screenshots use the GNOME and Fedora default wallpapers and the extension's
default settings.

## Install

```sh
./install.sh                # links this folder into ~/.local/share/gnome-shell/extensions
# log out and back in (Wayland can't reload the shell), then:
gnome-extensions enable liquid-glass-clock@ediruhiat
```

Settings live in the Extensions app (or `gnome-extensions prefs liquid-glass-clock@ediruhiat`):
time format, seconds, equal width digits, fonts, size and stretch, date format,
blur, tint, colors that adapt to bright wallpapers, edge roundness, refraction,
color fringing, highlight, shadow, monitor (primary, all, or a specific one) and
position, what to do when windows are open (always show, hide when covered,
dim, or show only on an empty desktop), and whether to show the clock on the
lock screen in place of GNOME's own clock. The clock also shows on the
workspaces of the overview.

<img src="screenshots/prefs.png" alt="The Clock page of the preferences window" width="420">

`./install.sh pack` builds a zip for extensions.gnome.org.

## How it works

| File | Role |
| --- | --- |
| `extension.js` | Creates a clock per chosen monitor, rebuilds them when monitors or monitor settings change. |
| `clock.js` | The clock actor, placed in `Main.layoutManager._backgroundGroup` (above the wallpaper, below windows). Lays out the text with Pango and draws it with Cairo. |
| `glass.js` | `CaptureEffect` draws an actor into an offscreen texture only when it changed; `GlassActor` combines the captures with a GLSL shader. |
| `overview.js` | Adds scaled clones of the clocks to the workspace backgrounds of the overview. |
| `lockscreen.js` | Puts clocks into the unlock dialog, fading them out as the password prompt appears. |
| `visibility.js` | Fades, hides or dims the desktop clocks depending on the windows in front of them. |
| `color.js` | Parses the CSS-style color strings stored in the settings. |
| `prefs.js` | Adwaita preferences window. |

The clock stacks five layers: a blurred shadow; a copy of the wallpaper blurred
with `Shell.BlurEffect` (captured, not shown); the digit shapes (captured); the
same shapes blurred by the edge width, used as a height map (captured); and the
glass actor, whose shader takes the edge normal from the height map's slope to
refract the blurred wallpaper, split colors at the rim and add highlights.
The capture technique follows the static blur of
[Blur my Shell](https://github.com/aunetx/blur-my-shell).

## Development

Watch the logs with `journalctl -f -o cat /usr/bin/gnome-shell`. To test without
logging out, run a nested shell: `dbus-run-session gnome-shell --devkit`
(needs the `mutter-devkit` package).

## License

GPL-2.0-or-later. See [LICENSE](LICENSE).
