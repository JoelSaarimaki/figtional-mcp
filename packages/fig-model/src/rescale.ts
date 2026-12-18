/**
 * Scaling a node's own measures by a factor, as Figma's Scale tool (Plugin API rescale()) does:
 * text sizes, stroke weights, corner radii, effects, auto-layout spacing and padding, and min/max
 * sizes. Size and position are the caller's business. Only fields the node has are returned, so
 * nothing is added that wasn't there.
 */
import type { NodeChange } from '@figtional/fig-format';

const scaleNumber = (v: unknown, k: number) => (typeof v === 'number' ? v * k : v);

/** Line height / letter spacing: only absolute (pixel) values scale. */
function scaleMeasure(m: any, k: number): any {
  if (!m || m.units !== 'PIXELS') return m;
  return { ...m, value: (m.value ?? 0) * k };
}

function scaleTextStyle(o: Record<string, any>, k: number): Record<string, any> {
  const out = { ...o };
  if (typeof o.fontSize === 'number') out.fontSize = o.fontSize * k;
  if (o.lineHeight) out.lineHeight = scaleMeasure(o.lineHeight, k);
  if (o.letterSpacing) out.letterSpacing = scaleMeasure(o.letterSpacing, k);
  for (const f of ['paragraphSpacing', 'paragraphIndent']) if (typeof o[f] === 'number') out[f] = o[f] * k;
  return out;
}

const NUMBER_FIELDS = [
  'strokeWeight',
  'borderTopWeight',
  'borderRightWeight',
  'borderBottomWeight',
  'borderLeftWeight',
  'cornerRadius',
  'rectangleTopLeftCornerRadius',
  'rectangleTopRightCornerRadius',
  'rectangleBottomLeftCornerRadius',
  'rectangleBottomRightCornerRadius',
  'stackSpacing',
  'stackCounterSpacing',
  'stackHorizontalPadding',
  'stackVerticalPadding',
  'stackPaddingRight',
  'stackPaddingBottom',
];

/** The node's scalable fields multiplied by `k` (size and transform excluded). */
export function scaledFields(d: NodeChange, k: number): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of NUMBER_FIELDS) if (typeof d[f] === 'number') out[f] = d[f] * k;
  // A node with strokes but no stored weight draws them 1 px wide.
  if (d.strokeWeight === undefined && (d.strokePaints ?? []).length) out.strokeWeight = k;
  if (Array.isArray(d.dashPattern) && d.dashPattern.length)
    out.dashPattern = d.dashPattern.map((v: unknown) => scaleNumber(v, k));
  if (Array.isArray(d.effects) && d.effects.length) {
    out.effects = d.effects.map((e: any) => {
      const s = { ...e };
      if (typeof e.radius === 'number') s.radius = e.radius * k;
      if (typeof e.spread === 'number') s.spread = e.spread * k;
      if (e.offset) s.offset = { x: (e.offset.x ?? 0) * k, y: (e.offset.y ?? 0) * k };
      return s;
    });
  }
  for (const f of ['minSize', 'maxSize']) {
    const v = d[f]?.value;
    if (v) {
      out[f] = {
        ...d[f],
        value: { ...v, ...(v.x != null ? { x: v.x * k } : {}), ...(v.y != null ? { y: v.y * k } : {}) },
      };
    }
  }
  if (d.type === 'TEXT') {
    Object.assign(
      out,
      scaleTextStyle(
        { fontSize: d.fontSize ?? 12, lineHeight: d.lineHeight, letterSpacing: d.letterSpacing },
        k,
      ),
    );
    if (out.lineHeight === undefined) delete out.lineHeight;
    if (out.letterSpacing === undefined) delete out.letterSpacing;
    for (const f of ['paragraphSpacing', 'paragraphIndent']) if (typeof d[f] === 'number') out[f] = d[f] * k;
    const table = d.textData?.styleOverrideTable;
    if (Array.isArray(table) && table.length) {
      out.textData = { ...d.textData, styleOverrideTable: table.map((o: any) => scaleTextStyle(o, k)) };
    }
  }
  return out;
}
