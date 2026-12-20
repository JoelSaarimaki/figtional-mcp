import { describe, expect, it } from 'vitest';
import { measureText } from './fonts.js';
import { layoutHeight, layoutTextNode } from './text-layout.js';

const base = { family: 'Inter', style: 'Regular', size: 16 };
const text = (characters: string, extra: Record<string, any> = {}): any => ({
  type: 'TEXT',
  fontName: { family: base.family, style: base.style, postscript: '' },
  fontSize: base.size,
  textAutoResize: 'HEIGHT',
  size: { x: 120, y: 0 },
  textData: { characters },
  ...extra,
});
/** Gives characters [a, b) a style entry with `fields`. */
const styled = (characters: string, a: number, b: number, fields: Record<string, any>) => ({
  characters,
  characterStyleIDs: [...characters].map((_, i) => (i >= a && i < b ? 1 : 0)),
  styleOverrideTable: [{ styleID: 1, ...fields }],
});

describe('text layout', () => {
  it('matches measureText for text in one style', () => {
    const s = 'The quick brown fox jumps over the lazy dog\nand again';
    const m = measureText(s, base, 120);
    const t = layoutTextNode(text(s));
    expect(t.lines.map((l) => l.text)).toEqual(m.lines.map((l) => l.text));
    expect(t.lines.map((l) => l.width)).toEqual(m.lines.map((l) => l.width));
    expect(t.height).toBe(m.height);
    expect(t.lines[0]!.ascent).toBeCloseTo(m.ascent, 6);
    const auto = layoutTextNode(text('Hello  ', { textAutoResize: 'WIDTH_AND_HEIGHT' }));
    expect(auto.width).toBeCloseTo(measureText('Hello  ', base).width, 6);
  });

  it('gives a line the height and baseline of its largest characters', () => {
    const wide = { size: { x: 400, y: 0 } };
    const plain = layoutTextNode(text('Small and big', wide));
    const mixed = layoutTextNode(
      text('', { ...wide, textData: styled('Small and big', 10, 13, { fontSize: 40 }) }),
    );
    expect(mixed.lines).toHaveLength(plain.lines.length);
    expect(mixed.height).toBeGreaterThan(plain.height * 2);
    expect(mixed.lines[0]!.ascent).toBeGreaterThan(plain.lines[0]!.ascent * 2);
    // The big characters are wider too.
    expect(mixed.lines[0]!.width).toBeGreaterThan(plain.lines[0]!.width);
  });

  it('adds paragraph spacing, list spacing and indents', () => {
    const two = 'One\nTwo';
    const plain = layoutTextNode(text(two));
    expect(layoutTextNode(text(two, { paragraphSpacing: 10 })).height).toBe(plain.height + 10);
    const indented = layoutTextNode(text(two, { paragraphIndent: 12 }));
    expect(indented.lines.map((l) => l.indent)).toEqual([12, 12]);
    const lines = [
      { lineType: 'UNORDERED_LIST', indentationLevel: 1 },
      { lineType: 'UNORDERED_LIST', indentationLevel: 1 },
    ];
    const list = layoutTextNode(
      text(two, { listSpacing: 6, paragraphSpacing: 20, textData: { characters: two, lines } }),
    );
    expect(list.height).toBe(plain.height + 6);
    expect(list.lines[0]!.marker).toBe('•');
    expect(list.lines[0]!.indent).toBeGreaterThan(0);
    const ordered = layoutTextNode(
      text('a\nb\nc', {
        textData: {
          characters: 'a\nb\nc',
          lines: [0, 1, 2].map(() => ({ lineType: 'ORDERED_LIST', indentationLevel: 1 })),
        },
      }),
    );
    expect(ordered.lines.map((l) => l.marker)).toEqual(['1.', '2.', '3.']);
  });

  it('trims leading to the cap height and the last baseline', () => {
    const plain = layoutTextNode(text('Hx'));
    const trimmed = layoutTextNode(text('Hx', { leadingTrim: 'CAP_HEIGHT' }));
    expect(trimmed.height).toBeLessThan(plain.height);
    expect(trimmed.lines[0]!.top).toBeLessThan(0);
  });

  it('balances wrapped lines without adding lines', () => {
    const s = 'Balanced lines are about the same length here';
    const auto = layoutTextNode(text(s, { size: { x: 200, y: 0 } }));
    const balanced = layoutTextNode(text(s, { size: { x: 200, y: 0 }, textWrapStyle: 'BALANCE' }));
    expect(balanced.lines).toHaveLength(auto.lines.length);
    const spread = (t: typeof auto) =>
      Math.max(...t.lines.map((l) => l.width)) - Math.min(...t.lines.map((l) => l.width));
    expect(spread(balanced)).toBeLessThanOrEqual(spread(auto));
  });

  it('applies text case per range and counts lines for maxLines', () => {
    const t = layoutTextNode(text('', { textData: styled('abc def', 0, 3, { textCase: 'UPPER' }) }));
    expect(t.chars).toBe('ABC def');
    const three = layoutTextNode(text('a\nb\nc'));
    expect(layoutHeight(three, 2)).toBe(three.lines[1]!.top + three.lines[1]!.height);
    expect(layoutHeight(three, 5)).toBe(three.height);
  });
});
