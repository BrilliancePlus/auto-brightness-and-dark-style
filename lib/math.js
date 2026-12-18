// SPDX-License-Identifier: GPL-2.0-or-later

export function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
}
