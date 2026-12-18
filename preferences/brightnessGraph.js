// SPDX-License-Identifier: GPL-2.0-or-later

import Adw from 'gi://Adw';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import {gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {BrightnessCurve} from '../lib/brightnessCurve.js';
import {ENVIRONMENTS} from '../lib/environments.js';
import {clamp} from '../lib/math.js';

const MAX_LUX = 10000;
// Equal side margins keep the plot centred.
const MARGIN = {left: 56, right: 56, top: 26, bottom: 24};
const HANDLE_RADIUS = 6;
const HANDLE_GRAB_RADIUS = 12;

const RAW_COLOR = '#45a8a0';
const AVERAGE_COLOR = '#138a80';
const MANUAL_COLOR = '#d6336c';
// In the order of ENVIRONMENTS: dark blue, light blue, gray, orange and yellow.
const ENVIRONMENT_COLORS = ['#2f62c4', '#62a8ea', '#8a8f98', '#f08a24', '#dcae00'];

function parseColor(hex) {
    return [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
}

/** Graph of the brightness curve with live readings and draggable handles. */
export class BrightnessGraph {
    constructor(settings) {
        this._settings = settings;
        this._curve = BrightnessCurve.fromSettings(settings);
        this._drag = null;
        this._rawLux = null;
        this._averageLux = null;
        this._environment = -1;
        this._manualBrightness = null;

        this._area = new Gtk.DrawingArea({content_height: 260, hexpand: true});
        this._area.set_draw_func((_area, cr) => this._draw(cr));
        this._addControllers();

        this._rawLabel = new Gtk.Label({css_classes: ['caption', 'numeric']});
        this._averageLabel = new Gtk.Label({css_classes: ['caption', 'numeric']});
        this._updateLegend();

        this.widget = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 6});
        this.widget.append(this._createLegend());
        this.widget.append(this._area);
        this.widget.append(this._createFooter());

        this._settingsSignalId = settings.connect('changed::sigmoid-parameters',
            () => this._reload());
    }

    setReadings(rawLux, averageLux, environment) {
        this._rawLux = rawLux;
        this._averageLux = averageLux;
        this._environment = environment;
        this._updateLegend();
        this._area.queue_draw();
    }

    /** Set the manual brightness from 0 to 1, or null while it is automatic. */
    setManualBrightness(brightness) {
        this._manualBrightness = brightness;
        this._area.queue_draw();
    }

    destroy() {
        this._settings.disconnect(this._settingsSignalId);
    }

    _createLegend() {
        const legend = new Adw.WrapBox({
            child_spacing: 24,
            line_spacing: 6,
            align: 0.5,
            margin_start: MARGIN.left,
            margin_end: MARGIN.right,
        });
        legend.append(this._rawLabel);
        legend.append(this._averageLabel);
        return legend;
    }

    _updateLegend() {
        this._setLegendLabel(this._rawLabel, '╍╍', RAW_COLOR,
            _('Current light'), this._rawLux);
        this._setLegendLabel(this._averageLabel, '━━', AVERAGE_COLOR,
            _('Average light'), this._averageLux);
    }

    _setLegendLabel(label, symbol, color, name, lux) {
        const value = lux === null ? _('Unavailable') : `${lux.toFixed(1)} lux`;
        const text = GLib.markup_escape_text(`${name}: ${value}`, -1);
        label.set_markup(`<span foreground="${color}">${symbol}</span>  ${text}`);
    }

    // The label of the horizontal axis, followed by a hint.
    _createFooter() {
        const footer = new Gtk.Box({
            spacing: 24,
            margin_start: MARGIN.left,
            margin_end: MARGIN.right,
        });
        footer.append(new Gtk.Label({
            label: _('Ambient light (lux)'),
            css_classes: ['caption'],
            valign: Gtk.Align.START,
        }));
        footer.append(new Gtk.Label({
            label: _('Drag the points to adjust the curve'),
            css_classes: ['caption', 'dim-label'],
            hexpand: true,
            halign: Gtk.Align.END,
            justify: Gtk.Justification.RIGHT,
            wrap: true,
        }));
        return footer;
    }

    _addControllers() {
        const drag = new Gtk.GestureDrag();
        drag.connect('drag-begin', (_gesture, x, y) => {
            const handle = this._findHandle(x, y);
            this._drag = handle ? {...handle, curve: this._curve} : null;
        });
        drag.connect('drag-update', (_gesture, dx, dy) => this._updateDrag(dx, dy));
        drag.connect('drag-end', () => this._finishDrag());
        drag.connect('cancel', () => this._reload());
        this._area.add_controller(drag);

        const motion = new Gtk.EventControllerMotion();
        motion.connect('motion', (_controller, x, y) => {
            this._area.set_cursor_from_name(this._findHandle(x, y)?.cursor ?? 'default');
        });
        this._area.add_controller(motion);
    }

    _reload() {
        this._drag = null;
        this._curve = BrightnessCurve.fromSettings(this._settings);
        this._area.queue_draw();
    }

    // Plot geometry

    get _plot() {
        const right = Math.max(MARGIN.left + 1, this._area.get_width() - MARGIN.right);
        const bottom = Math.max(MARGIN.top + 1, this._area.get_height() - MARGIN.bottom);
        return {
            left: MARGIN.left,
            right,
            top: MARGIN.top,
            bottom,
            width: right - MARGIN.left,
            height: bottom - MARGIN.top,
        };
    }

    _luxToX(lux) {
        const {left, width} = this._plot;
        return left + Math.log1p(lux) / Math.log1p(MAX_LUX) * width;
    }

    _xToLux(x) {
        const {left, width} = this._plot;
        return Math.expm1(clamp((x - left) / width, 0, 1) * Math.log1p(MAX_LUX));
    }

    _brightnessToY(brightness) {
        const {bottom, height} = this._plot;
        return bottom - brightness * height;
    }

    _yToBrightness(y) {
        const {bottom, height} = this._plot;
        return clamp((bottom - y) / height, 0.001, 0.999);
    }

    // Handles

    _getHandles() {
        const {midpoint} = this._curve;
        // One unit to the right of the midpoint on the logarithmic axis, where
        // the height of the curve depends on the slope alone.
        const shoulder = Math.expm1(Math.log1p(midpoint) + 1);

        return [
            {parameter: 'minimum', lux: 0, cursor: 'ns-resize'},
            {parameter: 'midpoint', lux: midpoint, cursor: 'ew-resize'},
            {parameter: 'slope', lux: shoulder, cursor: 'ns-resize'},
        ].map(handle => ({
            ...handle,
            x: this._luxToX(handle.lux),
            y: this._brightnessToY(this._curve.map(handle.lux)),
        }));
    }

    _findHandle(x, y) {
        return this._getHandles().find(
            handle => Math.hypot(x - handle.x, y - handle.y) <= HANDLE_GRAB_RADIUS);
    }

    _updateDrag(dx, dy) {
        if (!this._drag)
            return;

        const {parameter, curve, x, y} = this._drag;
        this._curve = this._adjustCurve(curve, parameter, x + dx, y + dy);
        this._area.queue_draw();
    }

    // Solve the curve equation for the dragged parameter.
    _adjustCurve(curve, parameter, x, y) {
        let [minimum, midpoint, slope] = curve.parameters;

        if (parameter === 'midpoint') {
            midpoint = this._xToLux(x);
        } else if (parameter === 'minimum') {
            const base = 1 / (1 + Math.exp(slope * Math.log1p(midpoint)));
            minimum = (this._yToBrightness(y) - base) / (1 - base);
        } else {
            const fraction = clamp(
                (this._yToBrightness(y) - minimum) / (1 - minimum), 0.001, 0.999);
            slope = Math.log(fraction / (1 - fraction));
        }

        return new BrightnessCurve(minimum, midpoint, slope);
    }

    _finishDrag() {
        if (!this._drag)
            return;

        const changed = this._curve !== this._drag.curve;
        this._drag = null;
        if (changed) {
            this._settings.set_value('sigmoid-parameters',
                new GLib.Variant('(ddd)', this._curve.parameters));
        }
    }

    // Drawing

    _draw(cr) {
        const color = this._area.get_color();
        const foreground = [color.red, color.green, color.blue];
        const readings = [
            {lux: this._rawLux, color: RAW_COLOR, dash: [5, 4], radius: 7},
            {lux: this._averageLux, color: AVERAGE_COLOR, dash: [], radius: 4},
        ];

        cr.selectFontFace('Sans', 0, 0);
        this._drawAxes(cr, foreground);
        this._drawEnvironmentNames(cr);

        const {left, top, width, height} = this._plot;
        cr.save();
        cr.rectangle(left, top, width, height);
        cr.clip();
        this._drawEnvironments(cr);
        this._drawCurve(cr, foreground);
        this._drawReadings(cr, readings);
        cr.restore();

        this._drawScreenBrightness(cr);
        this._drawHandles(cr, foreground);
        cr.$dispose();
    }

    _drawLine(cr, x1, y1, x2, y2) {
        cr.moveTo(x1, y1);
        cr.lineTo(x2, y2);
        cr.stroke();
    }

    _drawText(cr, text, x, y) {
        cr.moveTo(x, y);
        cr.showText(text);
        // Otherwise the next shape would be connected to the end of the text.
        cr.newPath();
    }

    _drawAxes(cr, foreground) {
        const {left, right, top, bottom} = this._plot;
        cr.setFontSize(10);
        cr.setLineWidth(1);

        for (const brightness of [0, 0.25, 0.5, 0.75, 1]) {
            const y = this._brightnessToY(brightness);
            cr.setSourceRGBA(...foreground, 0.12);
            this._drawLine(cr, left, y, right, y);
            cr.setSourceRGBA(...foreground, 0.8);
            const label = `${brightness * 100}%`;
            this._drawText(cr, label, left - 8 - cr.textExtents(label).width, y + 4);
        }

        for (const lux of [0, 10, 100, 1000, 10000]) {
            const x = this._luxToX(lux);
            const label = lux >= 1000 ? `${lux / 1000}k` : `${lux}`;
            cr.setSourceRGBA(...foreground, 0.12);
            this._drawLine(cr, x, top, x, bottom);
            cr.setSourceRGBA(...foreground, 0.8);
            this._drawText(cr, label, x - cr.textExtents(label).width / 2, bottom + 18);
        }

        // The label of the vertical axis, centred and read from bottom to top.
        const title = _('Screen brightness');
        cr.save();
        cr.translate(14, (top + bottom + cr.textExtents(title).width) / 2);
        cr.rotate(-Math.PI / 2);
        this._drawText(cr, title, 0, 0);
        cr.restore();
    }

    // The triangles of the light ranges, in the order of the environments.
    _getTriangles() {
        const names = [_('Dark'), _('Dim'), _('Transition'), _('Bright'), _('Daylight')];
        return names.map((name, i) => {
            const {min, max} = ENVIRONMENTS[i];
            return {
                name,
                color: ENVIRONMENT_COLORS[i],
                start: this._luxToX(min),
                end: this._luxToX(max),
            };
        });
    }

    // Names above the peaks of the triangles, in matching colours.
    _drawEnvironmentNames(cr) {
        const {top, width} = this._plot;
        // Smaller text keeps the names apart in a narrow window.
        cr.setFontSize(width < 320 ? 9 : 11);

        for (const {name, color, start, end} of this._getTriangles()) {
            const x = (start + end - cr.textExtents(name).width) / 2;
            cr.setSourceRGBA(...parseColor(color), 1);
            this._drawText(cr, name, x, top - 8);
        }
    }

    _drawEnvironments(cr) {
        const {top, bottom} = this._plot;

        this._getTriangles().forEach(({color, start, end}, i) => {
            const current = i === this._environment;
            cr.moveTo(start, bottom);
            cr.lineTo((start + end) / 2, top);
            cr.lineTo(end, bottom);
            cr.closePath();
            cr.setSourceRGBA(...parseColor(color), current ? 0.35 : 0.12);
            cr.fillPreserve();
            cr.setSourceRGBA(...parseColor(color), current ? 1 : 0.6);
            cr.setLineWidth(current ? 2 : 1);
            cr.stroke();
        });
    }

    _drawCurve(cr, foreground) {
        const {left, right} = this._plot;
        cr.setSourceRGBA(...foreground, 0.95);
        cr.setLineWidth(3);
        for (let x = left; x <= right; x++)
            cr.lineTo(x, this._brightnessToY(this._curve.map(this._xToLux(x))));
        cr.stroke();
    }

    _drawReadings(cr, readings) {
        const {top, bottom} = this._plot;
        cr.setLineWidth(2);

        for (const {lux, color, dash, radius} of readings) {
            if (lux === null)
                continue;

            const x = this._luxToX(Math.min(lux, MAX_LUX));
            cr.setSourceRGBA(...parseColor(color), 0.9);
            cr.setDash(dash, 0);
            this._drawLine(cr, x, top, x, bottom);
            cr.setDash([], 0);
            cr.arc(x, this._brightnessToY(this._curve.map(lux)), radius, 0, 2 * Math.PI);
            if (dash.length > 0)
                cr.stroke();
            else
                cr.fill();
        }
    }

    // The average light projected onto the brightness axis through the curve,
    // or the brightness set manually.
    _drawScreenBrightness(cr) {
        const manual = this._manualBrightness !== null;
        if (!manual && this._averageLux === null)
            return;

        const {left, right, top} = this._plot;
        const brightness = manual ? this._manualBrightness : this._curve.map(this._averageLux);
        const y = this._brightnessToY(brightness);
        cr.setSourceRGBA(...parseColor(manual ? MANUAL_COLOR : AVERAGE_COLOR), 1);
        cr.setLineWidth(2);
        this._drawLine(cr, left, y, right, y);

        const percent = `${Math.round(brightness * 100)}%`;
        const label = manual ? `${percent} · ${_('Set manually')}` : percent;
        // Keep the label inside the plot when the line is at the top.
        const labelY = y - top < 20 ? y + 15 : y - 6;
        cr.setFontSize(11);
        this._drawText(cr, label, left + 12, labelY);
    }

    _drawHandles(cr, foreground) {
        cr.setSourceRGBA(...foreground, 1);
        cr.setLineWidth(2);
        for (const {x, y} of this._getHandles()) {
            cr.arc(x, y, HANDLE_RADIUS, 0, 2 * Math.PI);
            cr.stroke();
            cr.arc(x, y, 2, 0, 2 * Math.PI);
            cr.fill();
        }
    }
}
