// SPDX-License-Identifier: GPL-2.0-or-later

import {clamp} from './math.js';

/** Maps lux to a brightness from 0 to 1 with a sigmoid on a log(1 + lux) axis. */
export class BrightnessCurve {
    constructor(minimum, midpoint, slope) {
        this.minimum = clamp(minimum, 0.01, 0.5);
        this.midpoint = clamp(midpoint, 5, 3000);
        this.slope = clamp(slope, 0.4, 3);
    }

    static fromSettings(settings) {
        return new BrightnessCurve(...settings.get_value('sigmoid-parameters').deepUnpack());
    }

    get parameters() {
        return [this.minimum, this.midpoint, this.slope];
    }

    map(lux) {
        const offset = Math.log1p(lux) - Math.log1p(this.midpoint);
        return this.minimum + (1 - this.minimum) / (1 + Math.exp(-this.slope * offset));
    }
}
