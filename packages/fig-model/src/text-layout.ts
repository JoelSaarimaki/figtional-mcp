/**
 * Layout of a whole text node with installed fonts: mixed character styles (font, size, line
 * height, letter spacing and case per range), paragraphs (spacing, first-line indent), list items
 * (spacing, indentation level, markers), cap-height leading trim and balanced wrapping. Used both
 * to size text (EditSession.measure) and to draw text that has no layout stored by Figma.
 *
 * For text in one style this gives the same lines, widths and heights as measureText.
 */
import type { NodeChange } from '@figtional/fig-format';
import { type TextStyleInput, fontMetrics } from './fonts.js';

/**
 * Text layout versions current Figma writes on new text. Without them Figma lays text out as an
 * older version, which ignores cap-height leading trim until the text is edited in Figma.
 */
export const TEXT_LAYOUT_VERSIONS = {
  textUserLayoutVersion: 5,
  textExplicitLayoutVersion: 1,
  textBidiVersion: 1,
} as const;

export interface TextRunStyle extends TextStyleInput {
  /** Style id in the node's styleOverrideTable (0 = the node's own style). */
  styleID: number;
}

export interface LaidOutLine {
  /** Displayed characters of the line (after textCase), without the break's whitespace. */
  text: string;
  /** Index of the line's first character in the node's characters. */
  start: number;
  width: number;
  /** Top of the line box, from the top of the text box. */
  top: number;
  height: number;
  /** Distance from the line's top to its baseline. */
  ascent: number;
  /** Horizontal offset of the line: list indentation plus the paragraph's first-line indent. */
  indent: number;
  paragraph: number;
  firstOfParagraph: boolean;
  lastOfParagraph: boolean;
  /** List marker drawn before the paragraph's first line ("•", "1."). */
  marker?: string;
}

export interface TextLayout {
  /** Width of the widest line, indents included. */
  width: number;
  height: number;
  lines: LaidOutLine[];
  /** Displayed characters (textCase applied character by character, so indexes match). */
  chars: string;
  styleAt: (i: number) => TextRunStyle;
  /** A requested font was replaced by an installed one (the first such font). */
  substituted?: { requested: string; used?: string };
}

/** Paragraph data from the node's textData.lines. */
interface Paragraph {
  start: number;
  end: number;
  lineType: string;
  level: number;
}

/** Indentation per list or indent level, in font sizes (an approximation of Figma's). */
const INDENT_EM = 1.5;

/** One character as displayed with a text case; TITLE looks at the previous character. */
function casedChar(c: string, prev: string | undefined, textCase: string | undefined): string {
  let out = c;
  switch (textCase) {
    case 'UPPER':
    case 'SMALL_CAPS_FORCED':
      out = c.toUpperCase();
      break;
    case 'LOWER':
      out = c.toLowerCase();
      break;
    case 'TITLE':
      if (prev === undefined || /[\s\-‐-―/]/.test(prev)) out = c.toUpperCase();
      break;
  }
  // Keep indexes aligned with the stored characters (e.g. "ß" would become "SS").
  return out.length === c.length ? out : c;
}

/** The node's style for each character: its own fields, overridden per range by styleOverrideTable. */
export function textStyles(n: NodeChange): {
  chars: string;
  styleAt: (i: number) => TextRunStyle;
  caseAt: (i: number) => string | undefined;
} {
  const raw: string = n.textData?.characters ?? '';
  const ids: number[] = n.textData?.characterStyleIDs ?? [];
  const table = new Map<number, any>((n.textData?.styleOverrideTable ?? []).map((o: any) => [o.styleID, o]));
  const cache = new Map<number, TextRunStyle>();
  const styleOf = (id: number): TextRunStyle => {
    let s = cache.get(id);
    if (!s) {
      const o = table.get(id) ?? {};
      s = {
        styleID: id,
        family: o.fontName?.family ?? n.fontName?.family ?? 'Inter',
        style: o.fontName?.style ?? n.fontName?.style ?? 'Regular',
        size: o.fontSize ?? n.fontSize ?? 12,
        lineHeight: o.lineHeight ?? n.lineHeight,
        letterSpacing: o.letterSpacing ?? n.letterSpacing,
      };
      cache.set(id, s);
    }
    return s;
  };
  const idAt = (i: number) => (table.has(ids[i] ?? 0) ? (ids[i] ?? 0) : 0);
  const caseAt = (i: number) => table.get(idAt(i))?.textCase ?? n.textCase;
  let chars = '';
  for (let i = 0; i < raw.length; i++) chars += casedChar(raw[i]!, raw[i - 1], caseAt(i));
  return { chars, styleAt: (i) => styleOf(idAt(Math.min(i, Math.max(raw.length - 1, 0)))), caseAt };
}

function paragraphsOf(n: NodeChange, chars: string): Paragraph[] {
  const lines: any[] = n.textData?.lines ?? [];
  const out: Paragraph[] = [];
  let start = 0;
  chars.split('\n').forEach((p, i) => {
    const l = lines[i];
    out.push({
      start,
      end: start + p.length,
      lineType: l?.lineType ?? 'PLAIN',
      level: l?.indentationLevel ?? 0,
    });
    start += p.length + 1;
  });
  return out;
}

const isList = (p: Paragraph | undefined) =>
  !!p && (p.lineType === 'ORDERED_LIST' || p.lineType === 'UNORDERED_LIST');

/**
 * Lays out a text node. `maxWidth` overrides the wrapping width (default: the node's width, or
 * none for auto-width text).
 */
export function layoutTextNode(n: NodeChange, maxWidth?: number | null): TextLayout {
  const { chars, styleAt } = textStyles(n);
  const wrap =
    maxWidth === null
      ? undefined
      : (maxWidth ?? (n.textAutoResize === 'WIDTH_AND_HEIGHT' ? undefined : n.size?.x));
  const metricsCache = new Map<string, ReturnType<typeof fontMetrics>>();
  let substituted: TextLayout['substituted'];
  const metrics = (s: TextRunStyle) => {
    const key = `${s.family}\u0000${s.style}\u0000${s.size}\u0000${JSON.stringify(s.letterSpacing ?? null)}`;
    let m = metricsCache.get(key);
    if (!m) {
      m = fontMetrics(s);
      metricsCache.set(key, m);
      if (m.substituted && !substituted)
        substituted = { requested: `${s.family} ${s.style}`, used: m.fontFamily };
    }
    return m;
  };
  const lineHeightOf = (s: TextRunStyle) => {
    const m = metrics(s);
    const lh = s.lineHeight;
    return lh?.units === 'PIXELS'
      ? lh.value
      : lh?.units === 'RAW'
        ? lh.value * s.size
        : lh?.units === 'PERCENT'
          ? (lh.value / 100) * m.natural * s.size
          : m.natural * s.size;
  };
  /** Width of chars[a, b), one font run per style. */
  const advance = (a: number, b: number) => {
    let w = 0;
    let i = a;
    while (i < b) {
      const s = styleAt(i);
      let j = i + 1;
      while (j < b && styleAt(j) === s) j++;
      w += metrics(s).advance(chars.slice(i, j));
      i = j;
    }
    return w;
  };
  const trimEnd = (a: number, b: number) => {
    while (b > a && /\s/.test(chars[b - 1]!)) b--;
    return b;
  };

  /** Breaks chars[p.start, p.end) into [start, end) ranges no wider than `width` (word wrapping). */
  const breakLines = (p: Paragraph, width: number | undefined, firstIndent: number): [number, number][] => {
    if (width === undefined) return [[p.start, p.end]];
    const out: [number, number][] = [];
    const tokens: [number, number][] = [];
    const re = /\s+|\S+/g;
    const text = chars.slice(p.start, p.end);
    for (let m = re.exec(text); m; m = re.exec(text))
      tokens.push([p.start + m.index, p.start + m.index + m[0].length]);
    let lineStart = p.start;
    let cur = p.start;
    for (const [a, b] of tokens) {
      const isSpace = /\s/.test(chars[a]!);
      const avail = width - (out.length === 0 ? firstIndent : 0);
      if (cur > lineStart && !isSpace && advance(lineStart, trimEnd(lineStart, b)) > avail + 0.01) {
        out.push([lineStart, trimEnd(lineStart, cur)]);
        lineStart = a;
      }
      cur = b;
    }
    out.push([lineStart, p.end]);
    return out;
  };

  const paragraphs = paragraphsOf(n, chars);
  const paragraphSpacing = n.paragraphSpacing ?? 0;
  const paragraphIndent = n.paragraphIndent ?? 0;
  const listSpacing = n.listSpacing ?? 0;
  const lines: LaidOutLine[] = [];
  let top = 0;
  const counters: number[] = [];
  paragraphs.forEach((p, pi) => {
    if (pi > 0) top += isList(p) && isList(paragraphs[pi - 1]) ? listSpacing : paragraphSpacing;
    const base = styleAt(p.start);
    const level = isList(p) ? Math.max(1, p.level) : p.level;
    const listIndent = level * INDENT_EM * base.size;
    let marker: string | undefined;
    if (isList(p)) {
      counters.length = Math.max(counters.length, level + 1);
      for (let k = level + 1; k < counters.length; k++) counters[k] = 0;
      const prev = paragraphs[pi - 1];
      if (!isList(prev) || n.textData?.lines?.[pi]?.isFirstLineOfList) counters.fill(0);
      counters[level] = (counters[level] ?? 0) + 1;
      marker = p.lineType === 'ORDERED_LIST' ? `${counters[level]}.` : '•';
    } else counters.fill(0);
    const width = wrap === undefined ? undefined : Math.max(0, wrap - listIndent);
    let ranges = breakLines(p, width, paragraphIndent);
    // Balanced wrapping: the narrowest width that keeps the same number of lines.
    if (n.textWrapStyle === 'BALANCE' && width !== undefined && ranges.length > 1) {
      let lo = 0;
      let hi = width;
      for (let k = 0; k < 14; k++) {
        const mid = (lo + hi) / 2;
        if (breakLines(p, mid, paragraphIndent).length > ranges.length) lo = mid;
        else hi = mid;
      }
      ranges = breakLines(p, hi, paragraphIndent);
    }
    ranges.forEach(([a, b], li) => {
      // A line's height and baseline follow its tallest style.
      let height = 0;
      let ascent = 0;
      const seen = new Set<TextRunStyle>();
      for (let i = a; i < Math.max(b, a + 1); i++) seen.add(styleAt(i));
      const lhs = [...seen].map((s) => [s, lineHeightOf(s)] as const);
      const lineH = Math.max(...lhs.map(([, h]) => h));
      for (const [s] of lhs) {
        const m = metrics(s);
        ascent = Math.max(ascent, (lineH - m.natural * s.size) / 2 + m.ascent * s.size);
      }
      height = Math.round(lineH);
      lines.push({
        text: chars.slice(a, b),
        start: a,
        // Wrapped lines end at their last visible character; auto-width text keeps its spaces.
        width: advance(a, wrap === undefined ? b : trimEnd(a, b)),
        top,
        height,
        ascent,
        indent: listIndent + (li === 0 ? paragraphIndent : 0),
        paragraph: pi,
        firstOfParagraph: li === 0,
        lastOfParagraph: li === ranges.length - 1,
        ...(li === 0 && marker ? { marker } : {}),
      });
      top += height;
    });
  });
  let height = top;
  // Leading trim: the box starts at the first line's cap height and ends at the last baseline.
  if (n.leadingTrim === 'CAP_HEIGHT' && lines.length) {
    const first = lines[0]!;
    const last = lines[lines.length - 1]!;
    const s = styleAt(first.start);
    const trimTop = first.ascent - metrics(s).capHeight * s.size;
    const trimBottom = last.height - last.ascent;
    for (const l of lines) l.top -= trimTop;
    height -= trimTop + trimBottom;
  }
  const width = Math.max(0, ...lines.map((l) => l.width + l.indent));
  return { width, height: Math.max(0, height), lines, chars, styleAt, substituted };
}

/** Height of the first `count` lines (for maxLines). */
export function layoutHeight(t: TextLayout, count: number): number {
  if (count >= t.lines.length) return t.height;
  const l = t.lines[Math.max(0, count - 1)];
  return l ? l.top + l.height : 0;
}
