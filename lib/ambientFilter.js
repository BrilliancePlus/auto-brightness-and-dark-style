// SPDX-License-Identifier: GPL-2.0-or-later

/**
 * Averages the light level over a time window. Each reading is weighted by how
 * long it lasted, so the number of sensor events does not affect the result.
 */
export class AmbientFilter {
    constructor(seconds) {
        this._windowMs = seconds * 1000;
        this.reset();
    }

    reset() {
        this.raw = null;
        this._samples = [];
    }

    /** Whether the average still changes without new readings. */
    get pending() {
        return this._samples.length > 1;
    }

    addSample(lux, time) {
        if (lux === this.raw)
            return;

        this._samples.push({lux, time});
        this.raw = lux;
    }

    getAverage(time) {
        if (this.raw === null)
            return null;

        const cutoff = time - this._windowMs;
        while (this._samples.length > 1 && this._samples[1].time <= cutoff)
            this._samples.shift();

        const start = Math.max(cutoff, this._samples[0].time);
        if (time <= start)
            return this.raw;

        let sum = 0;
        this._samples.forEach((sample, i) => {
            const end = this._samples[i + 1]?.time ?? time;
            sum += sample.lux * (end - Math.max(start, sample.time));
        });
        return sum / (time - start);
    }
}
