/** Plugin API node members: Fills, strokes, effects and corner radii. Mixed into the node class by createFigmaApi. */
import {
  MIXED,
  deepFreeze,
  effectFromPlugin,
  effectToPlugin,
  paintFromPlugin,
  paintToPlugin,
} from './plugin-values.js';
import { NodeMembers, type PluginRuntime } from './plugin-runtime.js';

/** A side's stroke weight: with weights per side, a side Figma stores no weight for is 0. */
function sideWeight(d: any, field: string): number {
  return d.borderStrokeWeightsIndependent ? (d[field] ?? 0) : (d.strokeWeight ?? 1);
}

export function paintMembers(rt: PluginRuntime) {
  const { FRAMELIKE, detachStyle, doc, editRaw, requireFonts, session, typeError } = rt;
  return class PaintMembers extends NodeMembers {
    // ------------------------------------------------ fills, strokes, effects
    get fills() {
      return deepFreeze((this._d.fillPaints ?? []).map((p: any) => paintToPlugin(doc, p)));
    }
    set fills(v: any[]) {
      if (!Array.isArray(v)) throw new Error('fills must be an array of paints');
      if (this.type === 'TEXT') requireFonts(this._d);
      editRaw(this.id, { fillPaints: v.map((p, i) => paintFromPlugin(doc, p, `[${i}]`)) });
      detachStyle(this.id, 'styleIdForFill');
    }
    get strokes() {
      return deepFreeze((this._d.strokePaints ?? []).map((p: any) => paintToPlugin(doc, p)));
    }
    set strokes(v: any[]) {
      if (!Array.isArray(v)) throw new Error('strokes must be an array of paints');
      editRaw(this.id, { strokePaints: v.map((p, i) => paintFromPlugin(doc, p, `[${i}]`)) });
      detachStyle(this.id, 'styleIdForStrokeFill');
      if (this._d.strokeWeight === undefined) editRaw(this.id, { strokeWeight: 1 });
      // A layer inside an instance: setOverride already dropped its stored layout.
      if (!this._s.isInstanceSublayer) session.invalidateGeometry(session.raw(this.id));
    }
    get strokeWeight(): any {
      return this._d.borderStrokeWeightsIndependent ? MIXED : (this._d.strokeWeight ?? 1);
    }
    set strokeWeight(v: number) {
      editRaw(this.id, { strokeWeight: Number(v), borderStrokeWeightsIndependent: false });
      // A layer inside an instance: setOverride already dropped its stored layout.
      if (!this._s.isInstanceSublayer) session.invalidateGeometry(session.raw(this.id));
    }
    get strokeAlign() {
      return this._d.strokeAlign ?? 'CENTER';
    }
    set strokeAlign(v: string) {
      editRaw(this.id, { strokeAlign: v });
      // A layer inside an instance: setOverride already dropped its stored layout.
      if (!this._s.isInstanceSublayer) session.invalidateGeometry(session.raw(this.id));
    }
    get dashPattern() {
      return deepFreeze([...(this._d.dashPattern ?? [])]);
    }
    set dashPattern(v: number[]) {
      editRaw(this.id, { dashPattern: [...v] });
    }
    get strokeTopWeight() {
      return sideWeight(this._d, 'borderTopWeight');
    }
    set strokeTopWeight(v: number) {
      this.setBorder('borderTopWeight', v);
    }
    get strokeRightWeight() {
      return sideWeight(this._d, 'borderRightWeight');
    }
    set strokeRightWeight(v: number) {
      this.setBorder('borderRightWeight', v);
    }
    get strokeBottomWeight() {
      return sideWeight(this._d, 'borderBottomWeight');
    }
    set strokeBottomWeight(v: number) {
      this.setBorder('borderBottomWeight', v);
    }
    get strokeLeftWeight() {
      return sideWeight(this._d, 'borderLeftWeight');
    }
    set strokeLeftWeight(v: number) {
      this.setBorder('borderLeftWeight', v);
    }
    setBorder(field: string, v: number) {
      editRaw(this.id, {
        borderStrokeWeightsIndependent: true,
        borderTopWeight: sideWeight(this._d, 'borderTopWeight'),
        borderRightWeight: sideWeight(this._d, 'borderRightWeight'),
        borderBottomWeight: sideWeight(this._d, 'borderBottomWeight'),
        borderLeftWeight: sideWeight(this._d, 'borderLeftWeight'),
        [field]: Number(v),
      });
      // A layer inside an instance: setOverride already dropped its stored layout.
      if (!this._s.isInstanceSublayer) session.invalidateGeometry(session.raw(this.id));
    }
    get effects() {
      return deepFreeze((this._d.effects ?? []).map(effectToPlugin));
    }
    set effects(v: any[]) {
      editRaw(this.id, { effects: v.map((e, i) => effectFromPlugin(e, `[${i}]`)) });
      detachStyle(this.id, 'styleIdForEffect');
    }
    get cornerRadius(): any {
      return this._d.rectangleCornerRadiiIndependent ? MIXED : (this._d.cornerRadius ?? 0);
    }
    get strokeCap(): string {
      return this._d.strokeCap ?? 'NONE';
    }
    set strokeCap(v: string) {
      const caps = [
        'NONE',
        'ROUND',
        'SQUARE',
        'ARROW_LINES',
        'ARROW_EQUILATERAL',
        'DIAMOND_FILLED',
        'TRIANGLE_FILLED',
        'CIRCLE_FILLED',
      ];
      if (!caps.includes(v)) throw new Error(`Invalid strokeCap "${v}"`);
      editRaw(this.id, { strokeCap: v });
      // A layer inside an instance: setOverride already dropped its stored layout.
      if (!this._s.isInstanceSublayer) session.invalidateGeometry(session.raw(this.id));
    }
    get strokeJoin(): string {
      return this._d.strokeJoin ?? 'MITER';
    }
    set strokeJoin(v: string) {
      if (!['MITER', 'BEVEL', 'ROUND'].includes(v)) throw new Error(`Invalid strokeJoin "${v}"`);
      editRaw(this.id, { strokeJoin: v });
      // A layer inside an instance: setOverride already dropped its stored layout.
      if (!this._s.isInstanceSublayer) session.invalidateGeometry(session.raw(this.id));
    }
    get cornerSmoothing(): number {
      return this._d.cornerSmoothing ?? 0;
    }
    set cornerSmoothing(v: number) {
      if (typeof v !== 'number' || v < 0 || v > 1) throw new Error('cornerSmoothing must be between 0 and 1');
      editRaw(this.id, { cornerSmoothing: v });
      // A layer inside an instance: setOverride already dropped its stored layout.
      if (!this._s.isInstanceSublayer) session.invalidateGeometry(session.raw(this.id));
    }
    set cornerRadius(v: number) {
      editRaw(this.id, {
        cornerRadius: Number(v),
        rectangleCornerRadiiIndependent: false,
        rectangleTopLeftCornerRadius: Number(v),
        rectangleTopRightCornerRadius: Number(v),
        rectangleBottomLeftCornerRadius: Number(v),
        rectangleBottomRightCornerRadius: Number(v),
      });
      // A layer inside an instance: setOverride already dropped its stored layout.
      if (!this._s.isInstanceSublayer) session.invalidateGeometry(session.raw(this.id));
    }
    setCorner(field: string, v: number) {
      const r = this._d.cornerRadius ?? 0;
      const d = this._d;
      editRaw(this.id, {
        rectangleCornerRadiiIndependent: true,
        rectangleTopLeftCornerRadius: d.rectangleTopLeftCornerRadius ?? r,
        rectangleTopRightCornerRadius: d.rectangleTopRightCornerRadius ?? r,
        rectangleBottomLeftCornerRadius: d.rectangleBottomLeftCornerRadius ?? r,
        rectangleBottomRightCornerRadius: d.rectangleBottomRightCornerRadius ?? r,
        [field]: Number(v),
      });
      // A layer inside an instance: setOverride already dropped its stored layout.
      if (!this._s.isInstanceSublayer) session.invalidateGeometry(session.raw(this.id));
    }
    get topLeftRadius() {
      return this._d.rectangleTopLeftCornerRadius ?? this._d.cornerRadius ?? 0;
    }
    set topLeftRadius(v: number) {
      this.setCorner('rectangleTopLeftCornerRadius', v);
    }
    get topRightRadius() {
      return this._d.rectangleTopRightCornerRadius ?? this._d.cornerRadius ?? 0;
    }
    set topRightRadius(v: number) {
      this.setCorner('rectangleTopRightCornerRadius', v);
    }
    get bottomLeftRadius() {
      return this._d.rectangleBottomLeftCornerRadius ?? this._d.cornerRadius ?? 0;
    }
    set bottomLeftRadius(v: number) {
      this.setCorner('rectangleBottomLeftCornerRadius', v);
    }
    get bottomRightRadius() {
      return this._d.rectangleBottomRightCornerRadius ?? this._d.cornerRadius ?? 0;
    }
    set bottomRightRadius(v: number) {
      this.setCorner('rectangleBottomRightCornerRadius', v);
    }
    get clipsContent() {
      if (!FRAMELIKE.includes(this.type)) throw typeError('clipsContent', this.type);
      return this._d.frameMaskDisabled !== true;
    }
    set clipsContent(v: boolean) {
      if (!FRAMELIKE.includes(this.type)) throw typeError('clipsContent', this.type);
      editRaw(this.id, { frameMaskDisabled: !v });
    }
  };
}
