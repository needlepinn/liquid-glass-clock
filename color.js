// SPDX-License-Identifier: GPL-2.0-or-later
/// Parses '#rgb', '#rrggbb', '#rrggbbaa', 'rgb(r,g,b)' and 'rgba(r,g,b,a)'
/// into components between 0 and 1. Unknown strings give opaque white.
export function parseColor(string) {
    const s = string.trim().toLowerCase();
    let m = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/);
    if (m) {
        let hex = m[1];
        if (hex.length === 3)
            hex = [...hex].map(c => c + c).join('');
        const v = i => parseInt(hex.slice(i, i + 2), 16) / 255;
        return {red: v(0), green: v(2), blue: v(4), alpha: hex.length === 8 ? v(6) : 1};
    }
    m = s.match(/^rgba?\(([^)]*)\)$/);
    if (m) {
        const parts = m[1].split(',').map(p => parseFloat(p));
        if (parts.length >= 3 && parts.slice(0, 3).every(p => !isNaN(p))) {
            const alpha = parts.length > 3 && !isNaN(parts[3]) ? parts[3] : 1;
            return {
                red: parts[0] / 255, green: parts[1] / 255, blue: parts[2] / 255,
                alpha: Math.min(Math.max(alpha, 0), 1),
            };
        }
    }
    return {red: 1, green: 1, blue: 1, alpha: 1};
}
