#!/bin/bash
# Installs the extension for the current user by linking this folder into
# GNOME Shell's extension directory, so edits here take effect on the next
# shell restart. Run with "pack" to build a zip for extensions.gnome.org instead.
set -euo pipefail
cd "$(dirname "$(realpath "$0")")"

UUID=$(sed -n 's/.*"uuid": *"\([^"]*\)".*/\1/p' metadata.json)
glib-compile-schemas schemas

if [ "${1:-}" = "pack" ]; then
    gnome-extensions pack --force --extra-source=clock.js --extra-source=glass.js \
        --extra-source=color.js --extra-source=overview.js --extra-source=visibility.js --extra-source=lockscreen.js --extra-source=LICENSE --schema="schemas/org.gnome.shell.extensions.liquid-glass-clock.gschema.xml" .
    echo "Built $UUID.shell-extension.zip"
    exit 0
fi

TARGET="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/$UUID"
mkdir -p "$(dirname "$TARGET")"
if [ -e "$TARGET" ] && [ ! -L "$TARGET" ]; then
    echo "$TARGET exists and is not a link; remove it first." >&2
    exit 1
fi
ln -sfn "$PWD" "$TARGET"
echo "Linked $TARGET -> $PWD"
echo "Log out and back in (Wayland), then run: gnome-extensions enable $UUID"
