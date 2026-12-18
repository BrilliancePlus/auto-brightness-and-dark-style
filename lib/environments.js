// SPDX-License-Identifier: GPL-2.0-or-later

// Dark, dim, transition, bright and daylight, as overlapping ranges in lux.
// "keyboard" is the fraction of the maximum backlight. Null leaves the current
// style or backlight unchanged.
export const ENVIRONMENTS = Object.freeze([
    {min: 0, max: 15, theme: 'dark', keyboard: 1},
    {min: 8, max: 70, theme: 'dark', keyboard: 0.5},
    {min: 40, max: 300, theme: null, keyboard: null},
    {min: 180, max: 2000, theme: 'light', keyboard: 0},
    {min: 1200, max: 10000, theme: 'light', keyboard: 0},
]);

/**
 * Tracks the current environment. It only changes once the light level leaves
 * the range of the current one, which prevents flicker near the borders.
 */
export class EnvironmentTracker {
    constructor() {
        this.current = -1;
    }

    update(lux) {
        const current = ENVIRONMENTS[this.current];
        if (!current || lux < current.min || lux > current.max) {
            const distances = ENVIRONMENTS.map(range => this._getDistance(lux, range));
            this.current = distances.indexOf(Math.min(...distances));
        }
        return this.current;
    }

    // Distance from the centre of a range relative to its width, on a log scale.
    _getDistance(lux, {min, max}) {
        const low = Math.log1p(min);
        const high = Math.log1p(max);
        return Math.abs(2 * (Math.log1p(lux) - low) / (high - low) - 1);
    }
}
