/**
 * Figma's stored text layout (`derivedTextData`) for text Figtional laid out: glyph outlines at
 * their positions, line baselines, decorations and font data, in the format Figma writes. Figma
 * lays text out again when a file is opened in the editor, but other places (such as the file
 * browser thumbnail drawn after an import) use the stored glyphs, so text without them is missing
 * there.
 *
 * The layout is the one fig-model sizes text with (layoutTextNode); outlines come from the
 * installed fonts (or their fallbacks), as in Figtional's screenshots.
 */
import type { NodeChange, PathCommand } from '@figtional/fig-format';
import { fontFileDigest, measureText, openFont, styleWeight } from './fonts.js';
import { type TextRunStyle, layoutTextNode } from './text-layout.js';

export interface PlacedGlyph {
  /** Outline in em units, y up (as Figma stores glyphs); empty for blank glyphs (spaces). */
  path: PathCommand[];
  /** Identifies the outline (font file, face and glyph id), to share blobs between glyphs. */
  key: string;
  x: number;
  y: number;
  fontSize: number;
  /** Index of the glyph's first character; undefined for list markers. */
  firstCharacter?: number;
  /** Style id of a list marker (Figma writes it instead of firstCharacter). */
  styleID?: number;
  /** Advance width in em. */
  advance: number;
}

export interface PlacedText {
  layoutSize: { x: number; y: number };
  baselines: {
    position: { x: number; y: number };
    width: number;
    lineY: number;
    lineHeight: number;
    lineAscent: number;
    firstCharacter: number;
    endCharacter: number;
  }[];
  glyphs: PlacedGlyph[];
  decorations: { rects: { x: number; y: number; w: number; h: number }[]; styleID: number }[];
  fontMetaData: {
    key: { family: string; style: string; postscript: string };
    fontLineHeight: number;
    fontDigest: Uint8Array;
    fontStyle: string;
    fontWeight: number;
  }[];
  /** x of each character's start. */
  logicalIndexToCharacterOffsetMap: number[];
  truncationStartIndex: number;
  truncatedHeight: number;
  derivedLines: { directionality: string }[];
}

const utf16Length = (codePoints: number[]) => codePoints.reduce((n, c) => n + (c > 0xffff ? 2 : 1), 0);

function emPath(glyph: any, upm: number): PathCommand[] {
  const out: PathCommand[] = [];
  const k = 1 / upm;
  for (const c of glyph.path?.commands ?? []) {
    const a = c.args as number[];
    switch (c.command) {
      case 'moveTo':
        out.push({ type: 'M', x: a[0]! * k, y: a[1]! * k });
        break;
      case 'lineTo':
        out.push({ type: 'L', x: a[0]! * k, y: a[1]! * k });
        break;
      case 'quadraticCurveTo':
        out.push({ type: 'Q', x1: a[0]! * k, y1: a[1]! * k, x: a[2]! * k, y: a[3]! * k });
        break;
      case 'bezierCurveTo':
        out.push({
          type: 'C',
          x1: a[0]! * k,
          y1: a[1]! * k,
          x2: a[2]! * k,
          y2: a[3]! * k,
          x: a[4]! * k,
          y: a[5]! * k,
        });
        break;
      case 'closePath':
        out.push({ type: 'Z' });
        break;
    }
  }
  return out;
}

/**
 * Lays out a text node at its stored size and places every glyph. Undefined when no font is
 * installed at all, or the text is empty.
 */
export function placeText(n: NodeChange): PlacedText | undefined {
  const chars: string = n.textData?.characters ?? '';
  if (!chars) return undefined;
  const t = layoutTextNode(n);
  const w = n.size?.x ?? t.width;
  const h = n.size?.y ?? t.height;
  const glyphs: PlacedGlyph[] = [];
  const offsets = new Array<number>(chars.length).fill(0);
  const fonts = new Map<string, PlacedText['fontMetaData'][number]>();
  const decorations = new Map<number, PlacedText['decorations'][number]>();
  const styleTable = new Map<number, any>(
    (n.textData?.styleOverrideTable ?? []).map((s: any) => [s.styleID, s]),
  );
  const pick = (st: TextRunStyle, f: string) => {
    const o = styleTable.get(st.styleID);
    return o?.[f] !== undefined ? o[f] : n[f];
  };

  /** Places `text` (one style) at `x`; returns the pen position after it. */
  const run = (
    text: string,
    st: TextRunStyle,
    x: number,
    baseline: number,
    first: number | undefined,
    stretch = 0,
  ): number | undefined => {
    const opened = openFont(st.family, st.style);
    if (!opened) return undefined;
    const { font, face } = opened;
    const fontKey = `${st.family}\u0000${st.style}`;
    if (!fonts.has(fontKey)) {
      const upm0 = font.unitsPerEm || 1000;
      const hhea = font.hhea ?? {};
      const natural =
        ((hhea.ascent ?? font.ascent ?? 0) +
          Math.abs(hhea.descent ?? font.descent ?? 0) +
          (hhea.lineGap ?? 0)) /
        upm0;
      fonts.set(fontKey, {
        key: { family: st.family, style: st.style, postscript: '' },
        fontLineHeight: natural,
        fontDigest: fontFileDigest(face.path),
        fontStyle: /italic|oblique/i.test(st.style) ? 'ITALIC' : 'NORMAL',
        fontWeight: styleWeight(st.style),
      });
    }
    const upm = font.unitsPerEm || 1000;
    const scale = st.size / upm;
    const spacing =
      st.letterSpacing?.units === 'PIXELS'
        ? st.letterSpacing.value
        : ((st.letterSpacing?.value ?? 0) / 100) * st.size;
    const laid = font.layout(text);
    let pen = x;
    let ci = first;
    laid.glyphs.forEach((g: any, i: number) => {
      const pos = laid.positions[i] ?? { xAdvance: g.advanceWidth, xOffset: 0, yOffset: 0 };
      const span = utf16Length(g.codePoints ?? []) || 1;
      if (ci !== undefined) for (let k = 0; k < span; k++) if (ci + k < offsets.length) offsets[ci + k] = pen;
      const path = emPath(g, upm);
      if (path.length) {
        glyphs.push({
          path,
          key: `${face.path}|${face.postscript ?? ''}|${JSON.stringify(face.variation ?? {})}|${g.id}`,
          x: pen + (pos.xOffset ?? 0) * scale,
          y: baseline - (pos.yOffset ?? 0) * scale,
          fontSize: st.size,
          ...(ci !== undefined ? { firstCharacter: ci } : { styleID: st.styleID }),
          advance: pos.xAdvance / upm,
        });
      }
      const blank = (g.codePoints ?? []).every((c: number) => c === 32);
      pen += pos.xAdvance * scale + spacing + (blank ? stretch * span : 0);
      if (ci !== undefined) ci += span;
    });
    return pen;
  };

  // Truncation (textTruncation ENDING): lines past maxLines or the box are hidden, and the last
  // visible line ends with an ellipsis where the text is cut (Figma keeps all glyphs and records
  // the cut as truncationStartIndex).
  let truncationStartIndex = -1;
  let truncatedHeight = -1;
  let visible = t.lines.length;
  if (n.textTruncation === 'ENDING') {
    const fit = Math.max(1, t.lines.filter((l) => l.top + l.height <= h + 0.01).length);
    visible = Math.min(t.lines.length, n.maxLines ?? fit, n.textAutoResize === 'NONE' ? fit : Infinity);
  }
  const last = t.lines[t.lines.length - 1];
  const total = last ? last.top + last.height : 0;
  const vAlign = n.textAlignVertical ?? 'TOP';
  const top = vAlign === 'CENTER' ? (h - total) / 2 : vAlign === 'BOTTOM' ? h - total : 0;
  const align = n.textAlignHorizontal ?? 'LEFT';
  const width = (text: string, st: TextRunStyle) => measureText(text, st).width;
  const baselines: PlacedText['baselines'] = [];
  for (let li = 0; li < t.lines.length; li++) {
    const line = t.lines[li]!;
    const segs: { text: string; st: TextRunStyle; start: number }[] = [];
    for (let i = 0; i < line.text.length; i++) {
      const st = t.styleAt(line.start + i);
      const prev = segs[segs.length - 1];
      if (prev && prev.st === st) prev.text += line.text[i];
      else segs.push({ text: line.text[i]!, st, start: line.start + i });
    }
    const avail = w - line.indent;
    const lineWidth = segs.reduce((a, sg) => a + width(sg.text, sg.st), 0);
    let stretch = 0;
    if (align === 'JUSTIFIED' && !line.lastOfParagraph) {
      const spaces = (line.text.trimEnd().match(/ /g) ?? []).length;
      if (spaces) stretch = Math.max(0, avail - lineWidth) / spaces;
    }
    const x0 =
      line.indent +
      (align === 'CENTER' ? (avail - lineWidth) / 2 : align === 'RIGHT' ? avail - lineWidth : 0);
    const baseline = top + line.top + line.ascent;
    const next = t.lines[li + 1];
    baselines.push({
      position: { x: x0, y: baseline },
      width: lineWidth + stretch * (line.text.trimEnd().match(/ /g) ?? []).length,
      lineY: top + line.top,
      lineHeight: line.height,
      lineAscent: line.ascent,
      firstCharacter: line.start,
      endCharacter: next ? next.start : chars.length,
    });
    if (line.marker) {
      const st = t.styleAt(line.start);
      if (
        run(line.marker, st, line.indent - width(line.marker, st) - st.size * 0.4, baseline, undefined) ===
        undefined
      )
        return undefined;
    }
    if (li === visible - 1 && visible < t.lines.length) {
      // Where the ellipsis starts: the longest start of the line that leaves room for it.
      const st = t.styleAt(line.start + Math.max(0, line.text.length - 1));
      const dots = width('…', st);
      let keep = line.text.trimEnd().length;
      while (keep > 0 && width(line.text.slice(0, keep).trimEnd(), st) + dots > avail) keep--;
      truncationStartIndex = line.start + line.text.slice(0, keep).trimEnd().length;
      truncatedHeight = top + line.top + line.height;
    }
    let x = x0;
    for (const sg of segs) {
      const end = run(sg.text, sg.st, x, baseline, sg.start, stretch);
      if (end === undefined) return undefined;
      const deco = pick(sg.st, 'textDecoration');
      if ((deco === 'UNDERLINE' || deco === 'STRIKETHROUGH') && end > x) {
        const measure = (v: any, auto: number) =>
          v?.units === 'PIXELS' ? v.value : v?.units === 'PERCENT' ? (v.value / 100) * sg.st.size : auto;
        const th = Math.max(
          0.5,
          measure(pick(sg.st, 'textDecorationThickness'), Math.max(1, sg.st.size / 16)),
        );
        const y =
          deco === 'UNDERLINE'
            ? baseline + measure(pick(sg.st, 'textUnderlineOffset'), sg.st.size * 0.12)
            : baseline - sg.st.size * 0.3;
        let d = decorations.get(sg.st.styleID);
        if (!d) decorations.set(sg.st.styleID, (d = { rects: [], styleID: sg.st.styleID }));
        d.rects.push({ x, y, w: end - x, h: th });
      }
      x = end;
    }
  }
  return {
    layoutSize: { x: w, y: h },
    baselines,
    glyphs,
    decorations: [...decorations.values()],
    fontMetaData: [...fonts.values()],
    logicalIndexToCharacterOffsetMap: offsets,
    truncationStartIndex,
    truncatedHeight,
    derivedLines: baselines.map(() => ({ directionality: 'LTR' })),
  };
}
