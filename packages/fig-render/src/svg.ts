/**
 * Node → SVG. Uses Figma's own precomputed geometry (fillGeometry / strokeGeometry blobs) for
 * shapes, and glyph outlines (derivedTextData) for text, so unedited content looks the way Figma
 * laid it out. See docs/fig-format.md.
 */
import {
  type Matrix,
  type NodeChange,
  type VectorNetwork,
  decodePathCommands,
  decodeVectorNetwork,
  guidToString,
  pathCommandsToSvg,
} from '@figtional/fig-format';
import {
  type FigDocument,
  type Rect,
  type SceneNode,
  invert,
  isGroupData,
  implicitFillRegions,
  networkToPathData,
  resolveVariableAt,
  measureText,
  multiply,
  styleWeight,
  layoutTextNode,
  textStyles,
  type TextLayout,
  type TextRunStyle,
  textRunPath,
  outlineOf,
  subpathsToPathData,
  transformSubpaths,
  IDENTITY,
} from '@figtional/fig-model';

export interface RenderOptions {
  /** Draw a background behind the node (CSS colour; 'none' for none). Default: none, or a page's background colour. */
  background?: string;
  /** Embed images (default true). Disable for faster structural renders. */
  images?: boolean;
  /** Extra space around the content, in px. */
  padding?: number;
  /** For a page: the area to draw, in page coordinates (default: all of its content). */
  region?: Rect;
}

export interface SvgResult {
  svg: string;
  /** Bounds of the rendered area in page coordinates. */
  bounds: Rect;
  /** Problems worth reporting (missing images, unsupported effects …). */
  warnings: string[];
}

const fmt = (v: number) => {
  const r = Math.round(v * 1000) / 1000;
  return Object.is(r, -0) ? '0' : String(r);
};
const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const matrixAttr = (m: Matrix) =>
  m.m00 === 1 && m.m01 === 0 && m.m10 === 0 && m.m11 === 1
    ? m.m02 === 0 && m.m12 === 0
      ? ''
      : ` transform="translate(${fmt(m.m02)} ${fmt(m.m12)})"`
    : ` transform="matrix(${fmt(m.m00)} ${fmt(m.m10)} ${fmt(m.m01)} ${fmt(m.m11)} ${fmt(m.m02)} ${fmt(m.m12)})"`;

const BLEND: Record<string, string> = {
  MULTIPLY: 'multiply',
  SCREEN: 'screen',
  OVERLAY: 'overlay',
  DARKEN: 'darken',
  LIGHTEN: 'lighten',
  COLOR_DODGE: 'color-dodge',
  COLOR_BURN: 'color-burn',
  HARD_LIGHT: 'hard-light',
  SOFT_LIGHT: 'soft-light',
  DIFFERENCE: 'difference',
  EXCLUSION: 'exclusion',
  HUE: 'hue',
  SATURATION: 'saturation',
  COLOR: 'color',
  LUMINOSITY: 'luminosity',
};

function rgb(c: { r: number; g: number; b: number }): string {
  const h = (v: number) =>
    Math.round(Math.max(0, Math.min(1, v)) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${h(c.r)}${h(c.g)}${h(c.b)}`;
}

function sniffMime(b: Uint8Array): string {
  if (b[0] === 0x89 && b[1] === 0x50) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b[0] === 0x47 && b[1] === 0x49) return 'image/gif';
  if (b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57) return 'image/webp';
  return 'application/octet-stream';
}

/** True if a frame-like node clips its children. Groups never clip. */
export function clipsContent(n: NodeChange): boolean {
  if (isGroupData(n)) return false;
  const t = n.type;
  // Sections are exported at their own bounds (verified against Futurice.com UI exports).
  if (t === 'SECTION') return true;
  if (t !== 'FRAME' && t !== 'SYMBOL' && t !== 'INSTANCE' && t !== 'SECTION') return false;
  return n.frameMaskDisabled !== true;
}

class SvgBuilder {
  private defs: string[] = [];
  private nextId = 0;
  readonly warnings = new Set<string>();
  private imageCache = new Map<string, string | null>();
  /** The node being drawn (for variable modes in effect there). */
  current: SceneNode | undefined;

  constructor(
    readonly doc: FigDocument,
    readonly opts: RenderOptions,
  ) {}

  id(prefix: string): string {
    return `${prefix}${this.nextId++}`;
  }

  def(xml: string): void {
    this.defs.push(xml);
  }

  defsXml(): string {
    return this.defs.length ? `<defs>${this.defs.join('')}</defs>` : '';
  }

  blobPath(index: number | undefined): string | undefined {
    if (index === undefined) return undefined;
    const blob = this.doc.blobs[index];
    if (!blob) return undefined;
    try {
      return pathCommandsToSvg(decodePathCommands(blob.bytes));
    } catch {
      this.warnings.add('undecodable geometry blob');
      return undefined;
    }
  }

  imageDataUri(hash: Uint8Array): string | null {
    const key = Buffer.from(hash).toString('hex');
    let uri = this.imageCache.get(key);
    if (uri === undefined) {
      const bytes = this.doc.archive?.image(hash);
      uri = bytes ? `data:${sniffMime(bytes)};base64,${Buffer.from(bytes).toString('base64')}` : null;
      if (!bytes) this.warnings.add(`missing image ${key}`);
      this.imageCache.set(key, uri);
    }
    return uri;
  }

  /**
   * A paint's bound colour variable, resolved in the mode in effect at the node being drawn. Figma
   * draws bound colours this way; the paint's inline colour is often the default mode's value
   * (verified against Figma's exports, docs/fig-format.md §13). Falls back to the inline colour.
   */
  boundColor(p: any): any {
    const alias = p.colorVar?.value?.alias;
    if (!alias || !this.current) return undefined;
    const v = this.doc.resolveVariableRef(alias);
    const val = v ? resolveVariableAt(this.doc, this.current, v) : undefined;
    return val && typeof val === 'object' && 'r' in val ? val : undefined;
  }

  /** SVG fill value for a paint, defining gradients/patterns as needed. */
  paintFill(p: any, w: number, h: number): { fill: string; opacity: number } | undefined {
    const opacity = p.opacity ?? 1;
    switch (p.type) {
      case 'SOLID': {
        const c = this.boundColor(p) ?? p.color;
        return { fill: rgb(c), opacity: (c?.a ?? 1) * opacity };
      }
      case 'GRADIENT_LINEAR':
      case 'GRADIENT_RADIAL':
      case 'GRADIENT_ANGULAR':
      case 'GRADIENT_DIAMOND': {
        const id = this.id('g');
        // Paint transform maps node-normalised space to gradient space; invert to place the unit gradient.
        let m: Matrix;
        try {
          m = multiply({ m00: w, m01: 0, m02: 0, m10: 0, m11: h, m12: 0 }, invert(p.transform ?? IDENTITY_M));
        } catch {
          return undefined;
        }
        const tr = `matrix(${fmt(m.m00)} ${fmt(m.m10)} ${fmt(m.m01)} ${fmt(m.m11)} ${fmt(m.m02)} ${fmt(m.m12)})`;
        const stops = (p.stops ?? [])
          .map(
            (s: any) =>
              `<stop offset="${fmt(s.position)}" stop-color="${rgb(s.color)}"${(s.color?.a ?? 1) < 1 ? ` stop-opacity="${fmt(s.color.a)}"` : ''}/>`,
          )
          .join('');
        if (p.type === 'GRADIENT_LINEAR') {
          this.def(
            `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="0" y1="0.5" x2="1" y2="0.5" gradientTransform="${tr}">${stops}</linearGradient>`,
          );
        } else {
          if (p.type !== 'GRADIENT_RADIAL') this.warnings.add(`${p.type} approximated as radial gradient`);
          this.def(
            `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="0.5" cy="0.5" r="0.5" gradientTransform="${tr}">${stops}</radialGradient>`,
          );
        }
        return { fill: `url(#${id})`, opacity };
      }
      case 'IMAGE': {
        if (this.opts.images === false || !p.image?.hash) return { fill: '#d9d9d9', opacity };
        const uri = this.imageDataUri(p.image.hash);
        if (!uri) return { fill: '#d9d9d9', opacity };
        const id = this.id('p');
        this.def(
          `<pattern id="${id}" patternUnits="userSpaceOnUse" width="${fmt(w)}" height="${fmt(h)}">${this.imageElement(p, uri, w, h)}</pattern>`,
        );
        return { fill: `url(#${id})`, opacity };
      }
      default:
        this.warnings.add(`paint type ${p.type} not rendered`);
        return undefined;
    }
  }

  private imageElement(p: any, uri: string, w: number, h: number): string {
    const iw = p.originalImageWidth || w;
    const ih = p.originalImageHeight || h;
    const mode = p.imageScaleMode ?? 'FILL';
    if (mode === 'STRETCH') {
      // Plugin API "CROP": transform maps node-normalised space to image-normalised space.
      try {
        const m = multiply(
          { m00: w, m01: 0, m02: 0, m10: 0, m11: h, m12: 0 },
          invert(p.transform ?? IDENTITY_M),
        );
        return `<image href="${uri}" width="1" height="1" preserveAspectRatio="none" transform="matrix(${fmt(m.m00)} ${fmt(m.m10)} ${fmt(m.m01)} ${fmt(m.m11)} ${fmt(m.m02)} ${fmt(m.m12)})"/>`;
      } catch {
        return `<image href="${uri}" width="${fmt(w)}" height="${fmt(h)}" preserveAspectRatio="none"/>`;
      }
    }
    if (mode === 'TILE') {
      const s = p.scale ?? 1;
      const tw = iw * s;
      const th = ih * s;
      const parts: string[] = [];
      for (let y = 0; y < h && parts.length < 400; y += th)
        for (let x = 0; x < w && parts.length < 400; x += tw)
          parts.push(
            `<image href="${uri}" x="${fmt(x)}" y="${fmt(y)}" width="${fmt(tw)}" height="${fmt(th)}"/>`,
          );
      return parts.join('');
    }
    const fit = mode === 'FIT' ? 'xMidYMid meet' : 'xMidYMid slice';
    const rot = p.rotation ? ` transform="rotate(${fmt(p.rotation)} ${fmt(w / 2)} ${fmt(h / 2)})"` : '';
    return `<image href="${uri}" width="${fmt(w)}" height="${fmt(h)}" preserveAspectRatio="${fit}"${rot}/>`;
  }
}

const IDENTITY_M: Matrix = { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 };

/** Rectangle path with optional (independent) corner radii, for nodes without stored geometry. */
function rectPath(n: NodeChange, w: number, h: number): string {
  const r = n.cornerRadius ?? 0;
  const ind = n.rectangleCornerRadiiIndependent;
  const tl = Math.min(ind ? (n.rectangleTopLeftCornerRadius ?? r) : r, w / 2, h / 2);
  const tr = Math.min(ind ? (n.rectangleTopRightCornerRadius ?? r) : r, w / 2, h / 2);
  const br = Math.min(ind ? (n.rectangleBottomRightCornerRadius ?? r) : r, w / 2, h / 2);
  const bl = Math.min(ind ? (n.rectangleBottomLeftCornerRadius ?? r) : r, w / 2, h / 2);
  if (!tl && !tr && !br && !bl) return `M0 0H${fmt(w)}V${fmt(h)}H0Z`;
  return (
    `M${fmt(tl)} 0H${fmt(w - tr)}A${fmt(tr)} ${fmt(tr)} 0 0 1 ${fmt(w)} ${fmt(tr)}` +
    `V${fmt(h - br)}A${fmt(br)} ${fmt(br)} 0 0 1 ${fmt(w - br)} ${fmt(h)}` +
    `H${fmt(bl)}A${fmt(bl)} ${fmt(bl)} 0 0 1 0 ${fmt(h - bl)}V${fmt(tl)}A${fmt(tl)} ${fmt(tl)} 0 0 1 ${fmt(tl)} 0Z`
  );
}

function ellipsePath(w: number, h: number): string {
  const rx = w / 2;
  const ry = h / 2;
  return `M0 ${fmt(ry)}A${fmt(rx)} ${fmt(ry)} 0 1 0 ${fmt(w)} ${fmt(ry)}A${fmt(rx)} ${fmt(ry)} 0 1 0 0 ${fmt(ry)}Z`;
}

/** Outline of the node's own shape (for fills, clipping and masks). */
function shapePaths(b: SvgBuilder, n: NodeChange): { d: string; rule: string }[] {
  const w = n.size?.x ?? 0;
  const h = n.size?.y ?? 0;
  const geo = (n.fillGeometry ?? [])
    .map((g: any) => ({
      d: b.blobPath(g.commandsBlob),
      rule: g.windingRule === 'ODD' ? 'evenodd' : 'nonzero',
    }))
    .filter((g: { d?: string }) => g.d) as { d: string; rule: string }[];
  if (geo.length) return geo;
  // Figma's stored outline wins even when it is empty (an open path has nothing to fill).
  if (n.fillGeometry?.length) return [];
  const net = vectorNetworkOf(b, n);
  if (net) {
    const { sx, sy } = networkScale(n);
    // A network without regions is still filled by Figma along its closed paths (verified: Figma
    // stored a fill outline for a closed loop without regions, and an empty one for an open path).
    if (!net.regions.length && net.segments.length) {
      const filled = implicitFillRegions(net);
      if (!filled.regions.length) return [];
      return [
        {
          d: networkToPathData(filled, sx, sy, true, n.cornerRadius ?? 0),
          rule: 'nonzero',
        },
      ];
    }
    return net.regions.map((r) => ({
      d: networkToPathData({ ...net, regions: [r] }, sx, sy, true, n.cornerRadius ?? 0),
      rule: r.windingRule === 'ODD' ? 'evenodd' : 'nonzero',
    }));
  }
  // Shapes Figtional created without geometry: arcs, polygons and stars from their parameters.
  if ((n.type === 'ELLIPSE' && n.arcData) || n.type === 'REGULAR_POLYGON' || n.type === 'STAR') {
    return outlineOf(b.doc, n).map((o) => ({
      d: subpathsToPathData(o.paths),
      rule: o.rule === 'ODD' ? 'evenodd' : 'nonzero',
    }));
  }
  if (n.type === 'ELLIPSE') return [{ d: ellipsePath(w, h), rule: 'nonzero' }];
  if (['FRAME', 'SYMBOL', 'INSTANCE', 'ROUNDED_RECTANGLE', 'RECTANGLE', 'SECTION'].includes(n.type ?? '')) {
    return w > 0 && h > 0 ? [{ d: rectPath(n, w, h), rule: 'nonzero' }] : [];
  }
  return [];
}

/** A vector's network, when it has no precomputed geometry (e.g. created by use_figma). */
function vectorNetworkOf(b: SvgBuilder, n: NodeChange): VectorNetwork | undefined {
  if (n.type !== 'VECTOR' || n.vectorData?.vectorNetworkBlob === undefined) return undefined;
  const blob = b.doc.blobs[n.vectorData.vectorNetworkBlob];
  if (!blob) return undefined;
  try {
    return decodeVectorNetwork(blob.bytes);
  } catch {
    b.warnings.add('undecodable vector network');
    return undefined;
  }
}

/** Network coordinates are in vectorData.normalizedSize; the node is drawn at its size. */
function networkScale(n: NodeChange): { sx: number; sy: number } {
  const ns = n.vectorData?.normalizedSize;
  return {
    sx: ns?.x ? (n.size?.x ?? ns.x) / ns.x : 1,
    sy: ns?.y ? (n.size?.y ?? ns.y) / ns.y : 1,
  };
}

/**
 * The sides of a frame or rectangle stroked with its own weight per side
 * (borderStrokeWeightsIndependent), as rectangles: a side without a stored weight is 0, as in Figma
 * (a bottom-only border stores only borderBottomWeight). Undefined when the node's sides share one weight.
 */
function sideBorders(
  n: NodeChange,
  w: number,
  h: number,
): { x: number; y: number; w: number; h: number }[] | undefined {
  if (
    !n.borderStrokeWeightsIndependent ||
    !['FRAME', 'RECTANGLE', 'ROUNDED_RECTANGLE', 'INSTANCE', 'SYMBOL'].includes(n.type ?? '')
  )
    return undefined;
  const t = n.borderTopWeight ?? 0;
  const r = n.borderRightWeight ?? 0;
  const btm = n.borderBottomWeight ?? 0;
  const l = n.borderLeftWeight ?? 0;
  // How far a stroke reaches outside the edge: none inside, half centred, all outside.
  const k = { INSIDE: 0, CENTER: 0.5, OUTSIDE: 1 }[(n.strokeAlign as string) ?? 'CENTER'] ?? 0.5;
  const x0 = -l * k;
  const y0 = -t * k;
  const fullW = w + (l + r) * k;
  const fullH = h + (t + btm) * k;
  return [
    { x: x0, y: y0, w: fullW, h: t },
    { x: x0, y: h - btm * (1 - k), w: fullW, h: btm },
    { x: x0, y: y0, w: l, h: fullH },
    { x: w - r * (1 - k), y: y0, w: r, h: fullH },
  ].filter((b) => b.w > 0 && b.h > 0);
}

/** Outlines to stroke when a node has no strokeGeometry: a vector's segments, else its shape. */
function strokeOutlines(b: SvgBuilder, n: NodeChange): string[] {
  const net = vectorNetworkOf(b, n);
  if (net) {
    const { sx, sy } = networkScale(n);
    const d = networkToPathData(net, sx, sy, false, n.cornerRadius ?? 0);
    return d ? [d] : [];
  }
  return shapePaths(b, n).map((s) => s.d);
}

function filterFor(b: SvgBuilder, n: NodeChange): string | undefined {
  const effects = (n.effects ?? []).filter((e: any) => e.visible !== false);
  if (!effects.length) return undefined;
  const parts: string[] = [];
  const merge: string[] = [];
  let i = 0;
  for (const e of effects) {
    const sd = fmt((e.radius ?? 0) / 2);
    const c = e.color ?? { r: 0, g: 0, b: 0, a: 0.25 };
    if (e.type === 'DROP_SHADOW') {
      const r = `ds${i++}`;
      const spread = e.spread ?? 0;
      parts.push(
        `<feMorphology in="SourceAlpha" operator="${spread >= 0 ? 'dilate' : 'erode'}" radius="${fmt(Math.abs(spread))}" result="${r}m"/>` +
          `<feOffset in="${r}m" dx="${fmt(e.offset?.x ?? 0)}" dy="${fmt(e.offset?.y ?? 0)}" result="${r}o"/>` +
          `<feGaussianBlur in="${r}o" stdDeviation="${sd}" result="${r}b"/>` +
          `<feFlood flood-color="${rgb(c)}" flood-opacity="${fmt(c.a ?? 1)}"/>` +
          `<feComposite in2="${r}b" operator="in" result="${r}"/>`,
      );
      merge.push(r);
    } else if (e.type === 'INNER_SHADOW') {
      const r = `is${i++}`;
      parts.push(
        `<feOffset in="SourceAlpha" dx="${fmt(e.offset?.x ?? 0)}" dy="${fmt(e.offset?.y ?? 0)}" result="${r}o"/>` +
          `<feGaussianBlur in="${r}o" stdDeviation="${sd}" result="${r}b"/>` +
          `<feComposite in="SourceAlpha" in2="${r}b" operator="out" result="${r}c"/>` +
          `<feFlood flood-color="${rgb(c)}" flood-opacity="${fmt(c.a ?? 1)}"/>` +
          `<feComposite in2="${r}c" operator="in" result="${r}"/>`,
      );
      merge.push('__SRC__', r);
    } else if (e.type === 'FOREGROUND_BLUR' || e.type === 'LAYER_BLUR') {
      parts.push(`<feGaussianBlur in="SourceGraphic" stdDeviation="${sd}" result="lb${i}"/>`);
      merge.push(`lb${i++}`);
    } else {
      b.warnings.add(`${e.type} effect not rendered`);
    }
  }
  if (!parts.length) return undefined;
  const id = b.id('f');
  // Drop shadows go underneath the source; inner shadows and layer blur on top.
  const shadows = merge.filter((m) => m.startsWith('ds'));
  const rest = merge.filter((m) => !m.startsWith('ds') && m !== '__SRC__');
  const hasBlur = rest.some((m) => m.startsWith('lb'));
  const nodes = [...shadows, ...(hasBlur ? [] : ['SourceGraphic']), ...rest]
    .map((m) => `<feMergeNode in="${m}"/>`)
    .join('');
  b.def(
    `<filter id="${id}" x="-50%" y="-50%" width="200%" height="200%" color-interpolation-filters="sRGB">${parts.join('')}<feMerge>${nodes}</feMerge></filter>`,
  );
  return id;
}

/** Text from glyph outlines when available; otherwise SVG <text> with installed fonts. */
function textXml(b: SvgBuilder, n: NodeChange): string {
  const fills = (n.fillPaints ?? []).filter((p: any) => p.visible !== false);
  const w = n.size?.x ?? 0;
  const h = n.size?.y ?? 0;
  const styleTable = new Map<number, any>(
    (n.textData?.styleOverrideTable ?? []).map((s: any) => [s.styleID, s]),
  );
  const charStyles: number[] = n.textData?.characterStyleIDs ?? [];
  const fillFor = (styleId: number) => {
    const o = styleTable.get(styleId);
    const paints = (o?.fillPaints ?? fills).filter((p: any) => p.visible !== false);
    const p = paints[paints.length - 1];
    return p ? b.paintFill(p, w, h) : undefined;
  };
  const glyphs = n.derivedTextData?.glyphs;
  const parts: string[] = [];
  if (glyphs?.length) {
    // Truncated text keeps all its glyphs; those from truncationStartIndex on are hidden, and an
    // ellipsis is drawn where the visible text ends.
    const dtd = n.derivedTextData;
    const cut: number | undefined = dtd.truncationStartIndex >= 0 ? dtd.truncationStartIndex : undefined;
    const cutBottom = cut !== undefined && dtd.truncatedHeight >= 0 ? dtd.truncatedHeight : Infinity;
    let ellipsis: { x: number; y: number; char: number } | undefined;
    // Group glyphs by style so each run is one <path>.
    const runs = new Map<number, string[]>();
    for (const g of glyphs) {
      if (cut !== undefined) {
        const hidden =
          g.firstCharacter !== undefined ? g.firstCharacter >= cut : (g.position?.y ?? 0) > cutBottom;
        if (hidden) continue;
        if (g.firstCharacter !== undefined && (!ellipsis || g.firstCharacter > ellipsis.char))
          ellipsis = {
            x: (g.position?.x ?? 0) + (g.advance ?? 0) * (g.fontSize ?? n.fontSize ?? 12),
            y: g.position?.y ?? 0,
            char: g.firstCharacter,
          };
      }
      if (g.commandsBlob === undefined) continue; // spaces, emoji images
      const blob = b.doc.blobs[g.commandsBlob];
      if (!blob) continue;
      const cmds = decodePathCommands(blob.bytes);
      const s = g.fontSize ?? n.fontSize ?? 12;
      // Glyph outlines are in em units with y pointing up.
      const d = pathCommandsToSvg(
        cmds.map((c) => flipY(c)),
        s,
        g.position?.x ?? 0,
        g.position?.y ?? 0,
      );
      // List markers have no character; Figma stores their style instead.
      const style = g.firstCharacter !== undefined ? (charStyles[g.firstCharacter] ?? 0) : (g.styleID ?? 0);
      let list = runs.get(style);
      if (!list) runs.set(style, (list = []));
      list.push(d);
    }
    for (const [style, ds] of runs) {
      const f = fillFor(style);
      if (!f) continue;
      parts.push(
        `<path d="${ds.join('')}" fill="${f.fill}"${f.opacity < 1 ? ` fill-opacity="${fmt(f.opacity)}"` : ''}/>`,
      );
    }
    if (ellipsis) {
      const st = textStyles(n).styleAt(ellipsis.char);
      const d = textRunPath('…', st, ellipsis.x, ellipsis.y);
      const f = fillFor(charStyles[ellipsis.char] ?? 0);
      if (d && f)
        parts.push(
          `<path d="${d}" fill="${f.fill}"${f.opacity < 1 ? ` fill-opacity="${fmt(f.opacity)}"` : ''}/>`,
        );
    }
    for (const deco of n.derivedTextData?.decorations ?? []) {
      const o = styleTable.get(deco.styleID ?? 0);
      // A decoration colour of its own, or the text's.
      const own = (o?.textDecorationFillPaints ?? n.textDecorationFillPaints ?? []).filter(
        (p: any) => p.visible !== false,
      );
      const f = own.length
        ? (b.paintFill(own[own.length - 1], w, h) ?? fillFor(deco.styleID ?? 0))
        : fillFor(deco.styleID ?? 0);
      if (!f) continue;
      const style = o?.textDecorationStyle ?? n.textDecorationStyle ?? 'SOLID';
      for (const r of deco.rects ?? []) {
        if (r.y > cutBottom) continue;
        parts.push(...decorationShapes(style, r.x, r.y, r.w, r.h, f));
      }
    }
    return parts.join('');
  }
  // Fallback: edited/new text without Figma's layout. Laid out with the same layout as fig-model
  // sizes text with (styles per range, paragraphs, lists), and drawn as outlines of the same
  // installed fonts (so variable fonts get the right weight), one run per style.
  if (!n.textData?.characters) return '';
  const t = layoutTextNode(n);
  b.warnings.add('text without stored layout drawn with installed fonts');
  if (t.substituted) b.warnings.add(fontWarning(t.substituted.requested, t.substituted.used));
  let lines = t.lines;
  // Truncation (textTruncation ENDING): stop at maxLines, or at the box's height, and end the
  // last visible line with an ellipsis.
  let ellipsisLine = -1;
  if (n.textTruncation === 'ENDING') {
    const fit = Math.max(1, lines.filter((l) => l.top + l.height <= h + 0.01).length);
    const keep = Math.min(lines.length, n.maxLines ?? fit, n.textAutoResize === 'NONE' ? fit : Infinity);
    if (keep < lines.length) {
      lines = lines.slice(0, keep);
      ellipsisLine = keep - 1;
    }
  }
  const last = lines[lines.length - 1];
  const total = last ? last.top + last.height : 0;
  const vAlign = n.textAlignVertical ?? 'TOP';
  const top = vAlign === 'CENTER' ? (h - total) / 2 : vAlign === 'BOTTOM' ? h - total : 0;
  const align = n.textAlignHorizontal ?? 'LEFT';
  const width = (text: string, st: TextRunStyle) => measureText(text, st).width;
  const attrs = (f: { fill: string; opacity: number } | undefined) =>
    `fill="${f?.fill ?? '#000'}"${f && f.opacity < 1 ? ` fill-opacity="${fmt(f.opacity)}"` : ''}`;
  const out: string[] = [];
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li]!;
    // Runs of characters with the same style.
    const segs: { text: string; st: TextRunStyle }[] = [];
    for (let i = 0; i < line.text.length; i++) {
      const st = t.styleAt(line.start + i);
      const prev = segs[segs.length - 1];
      if (prev && prev.st === st) prev.text += line.text[i];
      else segs.push({ text: line.text[i]!, st });
    }
    const avail = w - line.indent;
    if (li === ellipsisLine) {
      const st = t.styleAt(line.start + Math.max(0, line.text.length - 1));
      const sum = () => segs.reduce((a, sg) => a + width(sg.text, sg.st), 0);
      const dots = width('…', st);
      while (segs.length) {
        const lastSeg = segs[segs.length - 1]!;
        lastSeg.text = lastSeg.text.trimEnd();
        if (!lastSeg.text) segs.pop();
        else if (sum() + dots <= avail) break;
        else lastSeg.text = lastSeg.text.slice(0, -1);
      }
      segs.push({ text: '…', st });
    }
    const widths = segs.map((sg) => width(sg.text, sg.st));
    const lineWidth = widths.reduce((a, c) => a + c, 0);
    // Justified lines stretch their spaces, except a paragraph's last line.
    let stretch = 0;
    if (align === 'JUSTIFIED' && !line.lastOfParagraph && li !== ellipsisLine) {
      const spaces = (line.text.trimEnd().match(/ /g) ?? []).length;
      if (spaces) stretch = Math.max(0, avail - lineWidth) / spaces;
    }
    let x =
      line.indent +
      (align === 'CENTER' ? (avail - lineWidth) / 2 : align === 'RIGHT' ? avail - lineWidth : 0);
    const baseline = top + line.top + line.ascent;
    if (line.marker) {
      const st = t.styleAt(line.start);
      const mw = width(line.marker, st);
      const d = textRunPath(line.marker, st, line.indent - mw - st.size * 0.4, baseline);
      if (d) out.push(`<path d="${d}" ${attrs(fillFor(st.styleID))}/>`);
    }
    for (let k = 0; k < segs.length; k++) {
      const sg = segs[k]!;
      const f = fillFor(sg.st.styleID);
      // Pieces split at spaces, so justified text can widen them.
      const pieces = stretch ? sg.text.split(/( +)/).filter(Boolean) : [sg.text];
      const segX = x;
      for (const piece of pieces) {
        const d = textRunPath(piece, sg.st, x, baseline);
        if (d === undefined) return legacyTextXml(n, t, fillFor(0), top, w);
        if (d) out.push(`<path d="${d}" ${attrs(f)}/>`);
        x += width(piece, sg.st) + (piece.startsWith(' ') ? stretch * piece.length : 0);
      }
      out.push(...decorationXml(b, n, sg.st, segX, x - segX, baseline, f, w, h, attrs));
    }
  }
  return out.join('');
}

/** Underline or strikethrough of a run: style, thickness, offset and colour as set on the text. */
function decorationXml(
  b: SvgBuilder,
  n: NodeChange,
  st: TextRunStyle,
  x: number,
  width: number,
  baseline: number,
  textFill: { fill: string; opacity: number } | undefined,
  w: number,
  h: number,
  attrs: (f: { fill: string; opacity: number } | undefined) => string,
): string[] {
  const o = (n.textData?.styleOverrideTable ?? []).find((s: any) => s.styleID === st.styleID) ?? {};
  const pick = (f: string) => (o[f] !== undefined ? o[f] : n[f]);
  const deco = pick('textDecoration');
  if ((deco !== 'UNDERLINE' && deco !== 'STRIKETHROUGH') || width <= 0) return [];
  const measure = (v: any, auto: number) =>
    v?.units === 'PIXELS' ? v.value : v?.units === 'PERCENT' ? (v.value / 100) * st.size : auto;
  const t = Math.max(0.5, measure(pick('textDecorationThickness'), Math.max(1, st.size / 16)));
  const y =
    deco === 'UNDERLINE'
      ? baseline + measure(pick('textUnderlineOffset'), st.size * 0.12)
      : baseline - st.size * 0.3;
  const paints = (pick('textDecorationFillPaints') ?? []).filter((p: any) => p.visible !== false);
  const f = paints.length ? (b.paintFill(paints[paints.length - 1], w, h) ?? textFill) : textFill;
  return decorationShapes(pick('textDecorationStyle') ?? 'SOLID', x, y, width, t, f, attrs);
}

/** An underline or strikethrough at x, y (its top), `width` long and `t` thick, in its style. */
function decorationShapes(
  style: string,
  x: number,
  y: number,
  width: number,
  t: number,
  f: { fill: string; opacity: number } | undefined,
  attrs: (f: { fill: string; opacity: number } | undefined) => string = (p) =>
    `fill="${p?.fill ?? '#000'}"${p && p.opacity < 1 ? ` fill-opacity="${fmt(p.opacity)}"` : ''}`,
): string[] {
  if (style === 'DOTTED') {
    const out: string[] = [];
    for (let dx = 0; dx < width; dx += 2 * t)
      out.push(
        `<rect x="${fmt(x + dx)}" y="${fmt(y)}" width="${fmt(Math.min(t, width - dx))}" height="${fmt(t)}" ${attrs(f)}/>`,
      );
    return out;
  }
  if (style === 'WAVY') {
    const half = 2 * t;
    let d = `M${fmt(x)} ${fmt(y + t / 2)}`;
    for (let dx = 0, up = true; dx < width; dx += half, up = !up)
      d += ` q${fmt(half / 2)} ${fmt(up ? -t * 1.5 : t * 1.5)} ${fmt(Math.min(half, width - dx))} 0`;
    return [
      `<path d="${d}" fill="none" stroke="${f?.fill ?? '#000'}" stroke-width="${fmt(t)}"${f && f.opacity < 1 ? ` stroke-opacity="${fmt(f.opacity)}"` : ''}/>`,
    ];
  }
  return [`<rect x="${fmt(x)}" y="${fmt(y)}" width="${fmt(width)}" height="${fmt(t)}" ${attrs(f)}/>`];
}

/** Last resort when no font is installed at all: SVG text in one style. */
function legacyTextXml(
  n: NodeChange,
  t: TextLayout,
  f: { fill: string; opacity: number } | undefined,
  top: number,
  w: number,
): string {
  const size = n.fontSize ?? 12;
  const family = n.fontName?.family ?? 'Inter';
  const style = n.fontName?.style ?? 'Regular';
  const align = n.textAlignHorizontal ?? 'LEFT';
  const anchor = align === 'CENTER' ? 'middle' : align === 'RIGHT' ? 'end' : 'start';
  const x = anchor === 'middle' ? w / 2 : anchor === 'end' ? w : 0;
  const tspans = t.lines
    .map((line) => `<tspan x="${fmt(x)}" y="${fmt(top + line.top + line.ascent)}">${esc(line.text)}</tspan>`)
    .join('');
  return (
    `<text font-family="${esc(family)}, sans-serif" font-size="${fmt(size)}" font-weight="${styleWeight(style)}"` +
    `${/italic/i.test(style) ? ' font-style="italic"' : ''} text-anchor="${anchor}" xml:space="preserve" fill="${f?.fill ?? '#000'}"` +
    `${f && f.opacity < 1 ? ` fill-opacity="${fmt(f.opacity)}"` : ''}>${tspans}</text>`
  );
}

function flipY<T extends { type: string }>(c: T): T {
  const o: any = { ...c };
  for (const k of ['y', 'y1', 'y2']) if (k in o) o[k] = -o[k];
  return o;
}

/** Paths for fills + strokes of a node's own shape (not its children). */
function ownPaint(b: SvgBuilder, n: NodeChange): string {
  const w = n.size?.x ?? 0;
  const h = n.size?.y ?? 0;
  const out: string[] = [];
  if (n.type === 'TEXT') return textXml(b, n);
  const fills = (n.fillPaints ?? []).filter((p: any) => p.visible !== false);
  if (fills.length) {
    const shapes = shapePaths(b, n);
    for (const p of fills) {
      const f = b.paintFill(p, w, h);
      if (!f) continue;
      const blend = p.blendMode && BLEND[p.blendMode] ? ` style="mix-blend-mode:${BLEND[p.blendMode]}"` : '';
      for (const s of shapes) {
        out.push(
          `<path d="${s.d}" fill="${f.fill}"${f.opacity < 1 ? ` fill-opacity="${fmt(f.opacity)}"` : ''}${s.rule === 'evenodd' ? ' fill-rule="evenodd"' : ''}${blend}/>`,
        );
      }
    }
  }
  const strokes = (n.strokePaints ?? []).filter((p: any) => p.visible !== false);
  if (strokes.length && (n.strokeWeight ?? 1) > 0) {
    const geo = (n.strokeGeometry ?? [])
      .map((g: any) => b.blobPath(g.commandsBlob))
      .filter(Boolean) as string[];
    // For INSIDE/OUTSIDE strokes, strokeGeometry is a centred outline of twice the weight
    // (verified: extends ±weight around the edge); clip it to inside / outside the shape.
    let clip = '';
    const align = n.strokeAlign ?? 'CENTER';
    if (geo.length && align !== 'CENTER') {
      const shapes = shapePaths(b, n);
      if (shapes.length) {
        const id = b.id(align === 'INSIDE' ? 'si' : 'so');
        if (align === 'INSIDE') {
          b.def(
            `<clipPath id="${id}">${shapes.map((s) => `<path d="${s.d}" clip-rule="${s.rule}"/>`).join('')}</clipPath>`,
          );
          clip = ` clip-path="url(#${id})"`;
        } else {
          b.def(
            `<mask id="${id}" maskUnits="userSpaceOnUse" x="-100000" y="-100000" width="200000" height="200000"><rect x="-100000" y="-100000" width="200000" height="200000" fill="#fff"/>${shapes.map((s) => `<path d="${s.d}" fill="#000"/>`).join('')}</mask>`,
          );
          clip = ` mask="url(#${id})"`;
        }
      }
    }
    for (const p of strokes) {
      const f = b.paintFill(p, w, h);
      if (!f) continue;
      const op = f.opacity < 1 ? ` fill-opacity="${fmt(f.opacity)}"` : '';
      if (geo.length) {
        const paths = geo.map((d) => `<path d="${d}" fill="${f.fill}"${op}/>`).join('');
        out.push(clip ? `<g${clip}>${paths}</g>` : paths);
      } else if (sideBorders(n, w, h)) {
        out.push(
          sideBorders(n, w, h)!
            .map(
              (r) =>
                `<rect x="${fmt(r.x)}" y="${fmt(r.y)}" width="${fmt(r.w)}" height="${fmt(r.h)}" fill="${f.fill}"${op}/>`,
            )
            .join(''),
        );
      } else {
        const cap = { ROUND: 'round', SQUARE: 'square' }[n.strokeCap as string];
        const join = { ROUND: 'round', BEVEL: 'bevel' }[n.strokeJoin as string];
        const dash = (n.dashPattern ?? []).length
          ? ` stroke-dasharray="${n.dashPattern.map(fmt).join(' ')}"`
          : '';
        for (const d of strokeOutlines(b, n)) {
          out.push(
            `<path d="${d}" fill="none" stroke="${f.fill}" stroke-width="${fmt(n.strokeWeight ?? 1)}"${f.opacity < 1 ? ` stroke-opacity="${fmt(f.opacity)}"` : ''}${cap ? ` stroke-linecap="${cap}"` : ''}${join ? ` stroke-linejoin="${join}"` : ''}${dash}/>`,
          );
        }
      }
    }
  }
  return out.join('');
}

function renderNode(b: SvgBuilder, node: SceneNode, transform: Matrix): string {
  const prev = b.current;
  b.current = node;
  try {
    return renderNodeInner(b, node, transform);
  } finally {
    b.current = prev;
  }
}

/**
 * Fill of a boolean operation that has no stored geometry, built from its operands' outlines:
 * UNION draws them all, EXCLUDE uses the even-odd rule, SUBTRACT masks the first operand with the
 * others and INTERSECT nests one mask per operand. Strokes of such a result are not drawn.
 */
function booleanPaint(b: SvgBuilder, n: NodeChange): string {
  const op = n.booleanOperation ?? 'UNION';
  const operands = b.doc
    .rawChildren(guidToString(n.guid))
    .filter((c) => c.visible !== false)
    .map((c) =>
      outlineOf(b.doc, c).map((o) => ({
        d: subpathsToPathData(transformSubpaths(o.paths, c.transform ?? IDENTITY)),
        rule: o.rule,
      })),
    )
    .filter((o) => o.length);
  if (!operands.length) return '';
  const w = n.size?.x ?? 0;
  const h = n.size?.y ?? 0;
  const els = (os: { d: string; rule: string }[], fill: string) =>
    os
      .map((o) => `<path d="${o.d}" fill="${fill}"${o.rule === 'ODD' ? ' fill-rule="evenodd"' : ''}/>`)
      .join('');
  const mask = (content: string) => {
    const id = b.id('bm');
    // The node's bounds contain the result (resvg drops masks over huge areas).
    b.def(
      `<mask id="${id}" maskUnits="userSpaceOnUse" x="-1" y="-1" width="${fmt(w + 2)}" height="${fmt(h + 2)}">${content}</mask>`,
    );
    return id;
  };
  const out: string[] = [];
  for (const p of (n.fillPaints ?? []).filter((x: any) => x.visible !== false)) {
    const f = b.paintFill(p, w, h);
    if (!f) continue;
    const op1 = f.opacity < 1 ? ` opacity="${fmt(f.opacity)}"` : '';
    const area = `<rect x="-1" y="-1" width="${fmt(w + 2)}" height="${fmt(h + 2)}" fill="${f.fill}"/>`;
    if (op === 'UNION') out.push(`<g${op1}>${operands.map((o) => els(o, f.fill)).join('')}</g>`);
    else if (op === 'XOR' || op === 'EXCLUDE')
      out.push(
        `<path d="${operands
          .flat()
          .map((o) => o.d)
          .join('')}" fill="${f.fill}" fill-rule="evenodd"${op1}/>`,
      );
    else if (op === 'SUBTRACT') {
      const id = mask(
        els(operands[0]!, '#fff') +
          operands
            .slice(1)
            .map((o) => els(o, '#000'))
            .join(''),
      );
      out.push(`<g mask="url(#${id})"${op1}>${area}</g>`);
    } else {
      let g = area;
      for (const o of operands) g = `<g mask="url(#${mask(els(o, '#fff'))})">${g}</g>`;
      out.push(op1 ? `<g${op1}>${g}</g>` : g);
    }
  }
  return out.join('');
}

function renderNodeInner(b: SvgBuilder, node: SceneNode, transform: Matrix): string {
  const n = node.data;
  if (!node.visible) return '';
  if ((n.opacity ?? 1) <= 0) return '';
  const inner: string[] = [];

  if (node.isMissingComponent) {
    // Placeholder for a component that isn't in the file (no approximation).
    const w = node.width;
    const h = node.height;
    b.warnings.add('missing component drawn as placeholder');
    inner.push(
      `<rect width="${fmt(w)}" height="${fmt(h)}" fill="#f5f5f5" stroke="#b3b3b3" stroke-dasharray="4 3"/>` +
        `<text x="${fmt(w / 2)}" y="${fmt(h / 2)}" font-family="sans-serif" font-size="11" text-anchor="middle" fill="#8c8c8c">${esc(node.name)} (missing component)</text>`,
    );
  } else {
    inner.push(ownPaint(b, n));
    // A boolean operation without stored geometry (created by Figtional) is drawn from its operands.
    if (n.type === 'BOOLEAN_OPERATION' && !(n.fillGeometry ?? []).length) inner.push(booleanPaint(b, n));
    // Boolean operation children are operands, already merged into its geometry.
    if (n.type !== 'BOOLEAN_OPERATION') {
      const clip = clipsContent(n) ? node.absoluteBoundingBox : undefined;
      const parts = renderChildParts(b, node, clip);
      const shapes = clip && parts.length ? shapePaths(b, { ...n, fillGeometry: n.fillGeometry }) : [];
      if (shapes.length) {
        const id = b.id('c');
        b.def(`<clipPath id="${id}">${shapes.map((s) => `<path d="${s.d}"/>`).join('')}</clipPath>`);
        // Children that reach outside the frame each get a clip group of their own (drawn the same):
        // resvg panics, aborting the process, when one layer holds content far outside the canvas
        // together with a nested layer (clip, mask, opacity) far from that content.
        let run: string[] = [];
        const flush = () => {
          if (run.length) inner.push(`<g clip-path="url(#${id})">${run.join('')}</g>`);
          run = [];
        };
        for (const p of parts) {
          if (!p.overflows) {
            run.push(p.xml);
            continue;
          }
          flush();
          inner.push(`<g clip-path="url(#${id})">${p.xml}</g>`);
        }
        flush();
      } else inner.push(parts.map((p) => p.xml).join(''));
    }
  }

  const attrs: string[] = [];
  const t = matrixAttr(transform);
  if (t) attrs.push(t.trim());
  if ((n.opacity ?? 1) < 1) attrs.push(`opacity="${fmt(n.opacity!)}"`);
  const blend = n.blendMode && BLEND[n.blendMode];
  if (blend) attrs.push(`style="mix-blend-mode:${blend}"`);
  const filter = filterFor(b, n);
  if (filter) attrs.push(`filter="url(#${filter})"`);
  const body = inner.join('');
  if (!body) return '';
  return `<g${attrs.length ? ' ' + attrs.join(' ') : ''}>${body}</g>`;
}

/** A node's children drawn in order, applying masks (see renderChildParts). */
function renderChildren(b: SvgBuilder, node: SceneNode): string {
  return renderChildParts(b, node)
    .map((p) => p.xml)
    .join('');
}

/**
 * Draws a node's children in order, applying masks (a `mask: true` layer masks the siblings above
 * it). With `clip` (a clipping frame's absolute bounds), children whose drawn area misses it are
 * left out: they would be invisible anyway, and resvg panics (aborting the process) on a clip group
 * whose content lies entirely outside the clip. The others are marked when they reach outside it.
 */
function renderChildParts(
  b: SvgBuilder,
  node: SceneNode,
  clip?: Rect,
): { xml: string; overflows: boolean }[] {
  const out: { xml: string; overflows: boolean }[] = [];
  let maskId: string | undefined;
  let masked: string[] = [];
  let maskedOverflows = false;
  const flush = () => {
    if (maskId && masked.length)
      out.push({ xml: `<g mask="url(#${maskId})">${masked.join('')}</g>`, overflows: maskedOverflows });
    masked = [];
    maskedOverflows = false;
  };
  for (const c of node.children) {
    if (c.data.mask && c.visible) {
      flush();
      maskId = b.id('m');
      const shape = shapePaths(b, c.data)
        .map((s) => `<path d="${s.d}" fill="#fff"/>`)
        .join('');
      const alpha = c.data.maskType === 'LUMINANCE' ? '' : ' style="mask-type:alpha"';
      b.def(
        `<mask id="${maskId}" maskUnits="userSpaceOnUse" x="-100000" y="-100000" width="200000" height="200000"${alpha}><g${matrixAttr(c.relativeTransform)}>${c.data.maskType === 'ALPHA' || c.data.maskType === 'LUMINANCE' ? renderNode(b, c, IDENTITY_M) : shape}</g></mask>`,
      );
      continue;
    }
    let overflows = false;
    if (clip && c.visible) {
      const r = renderBounds(c);
      const m = 1 + (c.data.strokeWeight ?? 0);
      if (
        r.x - m >= clip.x + clip.width ||
        r.y - m >= clip.y + clip.height ||
        r.x + r.width + m <= clip.x ||
        r.y + r.height + m <= clip.y
      )
        continue;
      overflows =
        r.x - m < clip.x ||
        r.y - m < clip.y ||
        r.x + r.width + m > clip.x + clip.width ||
        r.y + r.height + m > clip.y + clip.height;
    }
    const xml = renderNode(b, c, c.relativeTransform);
    if (!xml) continue;
    if (maskId) {
      masked.push(xml);
      maskedOverflows ||= overflows;
    } else out.push({ xml, overflows });
  }
  flush();
  return out;
}

/** Approximate extent of what gets drawn, in page coordinates (like Figma's export bounds). */
export function renderBounds(node: SceneNode): Rect {
  const own = node.absoluteBoundingBox;
  let { x: x0, y: y0 } = own;
  let x1 = own.x + own.width;
  let y1 = own.y + own.height;
  const grow = (r: Rect) => {
    x0 = Math.min(x0, r.x);
    y0 = Math.min(y0, r.y);
    x1 = Math.max(x1, r.x + r.width);
    y1 = Math.max(y1, r.y + r.height);
  };
  if (!clipsContent(node.data) && node.figType !== 'BOOLEAN_OPERATION') {
    for (const c of node.children) if (c.visible && !c.data.mask) grow(renderBounds(c));
  }
  for (const e of node.data.effects ?? []) {
    if (e.visible === false || e.type !== 'DROP_SHADOW') continue;
    const r = (e.radius ?? 0) + Math.max(0, e.spread ?? 0);
    grow({
      x: own.x + (e.offset?.x ?? 0) - r,
      y: own.y + (e.offset?.y ?? 0) - r,
      width: own.width + 2 * r,
      height: own.height + 2 * r,
    });
  }
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/** Renders a node (and its subtree) to a standalone SVG document. */
export function renderSvg(doc: FigDocument, node: SceneNode, opts: RenderOptions = {}): SvgResult {
  const b = new SvgBuilder(doc, opts);
  const pad = opts.padding ?? 0;
  let content: string;
  let bounds: Rect;
  if (node.figType === 'CANVAS' || node.figType === 'DOCUMENT') {
    const kids = node.children.filter((c) => c.visible);
    const rects = kids.map(renderBounds).filter((r) => [r.x, r.y, r.width, r.height].every(Number.isFinite));
    const x0 = Math.min(...rects.map((r) => r.x), 0);
    const y0 = Math.min(...rects.map((r) => r.y), 0);
    const x1 = Math.max(...rects.map((r) => r.x + r.width), x0 + 1);
    const y1 = Math.max(...rects.map((r) => r.y + r.height), y0 + 1);
    bounds =
      opts.region ??
      (rects.length
        ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
        : { x: 0, y: 0, width: 1, height: 1 });
    content = renderChildren(b, node);
    if (!opts.background && node.figType === 'CANVAS' && node.data.backgroundColor) {
      opts = { ...opts, background: rgb(node.data.backgroundColor) };
    }
  } else {
    bounds = renderBounds(node);
    content = renderNode(b, node, node.absoluteTransform);
  }
  bounds = {
    x: bounds.x - pad,
    y: bounds.y - pad,
    width: bounds.width + 2 * pad,
    height: bounds.height + 2 * pad,
  };
  const bg = opts.background
    ? `<rect x="${fmt(bounds.x)}" y="${fmt(bounds.y)}" width="${fmt(bounds.width)}" height="${fmt(bounds.height)}" fill="${esc(opts.background)}"/>`
    : '';
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${fmt(bounds.width)}" height="${fmt(bounds.height)}" ` +
    `viewBox="${fmt(bounds.x)} ${fmt(bounds.y)} ${fmt(bounds.width)} ${fmt(bounds.height)}">` +
    `${b.defsXml()}${bg}${content}</svg>`;
  return { svg, bounds, warnings: [...b.warnings] };
}

/** Prefix of the render warning for text drawn with a replacement font (see fontWarning). */
export const FONT_WARNING_PREFIX = 'font not installed: ';

/** `font not installed: "Inter Regular" → Arial` (replacement family, or none installed). */
export function fontWarning(font: string, replacement: string | undefined): string {
  return `${FONT_WARNING_PREFIX}"${font}" → ${replacement ?? 'no installed font'}`;
}

/** The fonts in render warnings: [requested "Family Style", replacement family or undefined]. */
export function fontFallbacksIn(warnings: Iterable<string>): Map<string, string | undefined> {
  const out = new Map<string, string | undefined>();
  for (const w of warnings) {
    const m = /^font not installed: "(.+)" → (.+)$/.exec(w);
    if (m) out.set(m[1]!, m[2] === 'no installed font' ? undefined : m[2]);
  }
  return out;
}
