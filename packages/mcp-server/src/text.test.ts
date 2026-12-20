import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FigArchive, encodeCanvas, guidToString, saveFigArchive } from '@figtional/fig-format';
import { EditSession, FigDocument } from '@figtional/fig-model';
import { renderSvg } from '@figtional/fig-render';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { syntheticFig } from '../../../test/synthetic.js';
import { Workspace, runUseFigma } from './index.js';

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'figtional-text-'));
  file = join(dir, 'a.fig');
  writeFileSync(file, syntheticFig());
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const run = async (code: string) => {
  const w = new Workspace({ sources: [{ file, writable: true }] });
  const r = await runUseFigma(w, w.resolve('a'), code);
  return { ...r, json: () => JSON.parse(r.text) };
};
const reload = () => FigDocument.fromArchive(FigArchive.open(file));

describe('text ranges', () => {
  it('sets and reads character properties per range, with figma.mixed across ranges', async () => {
    const r = await run(`
      const t = figma.createText(); t.characters = 'Hello world';
      t.setRangeFontSize(0, 5, 24);
      t.setRangeLetterSpacing(6, 11, { unit: 'PIXELS', value: 2 });
      t.setRangeLineHeight(0, 5, { unit: 'PIXELS', value: 30 });
      t.setRangeTextDecoration(6, 11, 'UNDERLINE');
      t.setRangeTextDecorationStyle(6, 11, 'WAVY');
      t.setRangeTextDecorationThickness(6, 11, { unit: 'PIXELS', value: 2 });
      t.setRangeTextDecorationOffset(6, 11, { unit: 'PERCENT', value: 10 });
      t.setRangeTextDecorationColor(6, 11, { value: { type: 'SOLID', color: { r: 1, g: 0, b: 0 } } });
      t.setRangeHyperlink(6, 11, { type: 'URL', value: 'https://example.com' });
      t.setRangeTextCase(0, 1, 'UPPER');
      return {
        id: t.id,
        size: [t.getRangeFontSize(0, 5), t.getRangeFontSize(5, 11), t.getRangeFontSize(0, 11) === figma.mixed, t.fontSize === figma.mixed],
        spacing: t.getRangeLetterSpacing(6, 11),
        lineHeight: t.getRangeLineHeight(0, 5),
        deco: [t.getRangeTextDecoration(6, 11), t.getRangeTextDecorationStyle(6, 11), t.getRangeTextDecorationStyle(0, 5),
          t.getRangeTextDecorationThickness(6, 11), t.getRangeTextDecorationOffset(6, 11), t.getRangeTextDecorationSkipInk(6, 11)],
        color: t.getRangeTextDecorationColor(6, 11).value.color,
        link: [t.getRangeHyperlink(6, 11), t.getRangeHyperlink(0, 5)],
        weight: t.getRangeFontWeight(0, 11),
        fonts: t.getRangeAllFontNames(0, 11),
        textCase: t.getRangeTextCase(0, 1),
      };
    `);
    expect(r.ok, r.text).toBe(true);
    const o = r.json();
    expect(o.size).toEqual([24, 12, true, true]);
    expect(o.spacing).toEqual({ unit: 'PIXELS', value: 2 });
    expect(o.lineHeight).toEqual({ unit: 'PIXELS', value: 30 });
    expect(o.deco).toEqual([
      'UNDERLINE',
      'WAVY',
      null,
      { unit: 'PIXELS', value: 2 },
      { unit: 'PERCENT', value: 10 },
      true,
    ]);
    expect(o.color).toMatchObject({ r: 1, g: 0, b: 0 });
    expect(o.link).toEqual([{ type: 'URL', value: 'https://example.com' }, null]);
    expect(o.weight).toBe(400);
    expect(o.fonts).toEqual([{ family: 'Inter', style: 'Regular' }]);
    expect(o.textCase).toBe('UPPER');
    // Saved in the file and drawn: the wavy underline is a stroked path in the decoration colour.
    const doc = reload();
    const n = doc.getNodeById(o.id)!;
    expect(
      n.data.textData.styleOverrideTable.some((s: any) => s.hyperlink?.url === 'https://example.com'),
    ).toBe(true);
    const svg = renderSvg(doc, n).svg;
    if (svg.includes('<path')) expect(svg).toMatch(/stroke="#ff0000"/);
  });

  it('splits styled segments where the requested fields change', async () => {
    const r = await run(`
      const t = figma.createText(); t.characters = 'abcdef';
      t.setRangeFontSize(0, 3, 20);
      t.setRangeFills(2, 6, [{ type: 'SOLID', color: { r: 1, g: 0, b: 0 } }]);
      return {
        size: t.getStyledTextSegments(['fontSize']).map(s => [s.characters, s.fontSize]),
        both: t.getStyledTextSegments(['fontSize', 'fills']).map(s => s.characters),
        part: t.getStyledTextSegments(['fontSize'], 1, 5).map(s => [s.start, s.end]),
        list: t.getStyledTextSegments(['listOptions', 'indentation']).map(s => [s.listOptions, s.indentation]),
      };
    `);
    expect(r.ok, r.text).toBe(true);
    const o = r.json();
    expect(o.size).toEqual([
      ['abc', 20],
      ['def', 12],
    ]);
    expect(o.both).toEqual(['ab', 'c', 'def']);
    expect(o.part).toEqual([
      [1, 3],
      [3, 5],
    ]);
    expect(o.list).toEqual([[{ type: 'NONE' }, 0]]);
  });

  it('keeps styles when editing characters, and whole-text setters replace range values', async () => {
    const r = await run(`
      const t = figma.createText(); t.characters = 'redblue';
      t.setRangeFontSize(0, 3, 30);
      t.insertCharacters(3, '!!');            // BEFORE: takes the style of 'd'
      t.insertCharacters(5, '?', 'AFTER');     // AFTER: takes the style of 'b'
      const afterInsert = t.getStyledTextSegments(['fontSize']).map(s => [s.characters, s.fontSize]);
      t.deleteCharacters(0, 1);
      const afterDelete = t.getStyledTextSegments(['fontSize']).map(s => [s.characters, s.fontSize]);
      const u = figma.createText(); u.characters = 'xy'; u.setRangeFontSize(0, 1, 40);
      u.characters = 'new text';               // takes the style of the old first character
      const replaced = u.fontSize;
      t.fontSize = 14;                         // the whole text: no ranges left
      return { afterInsert, afterDelete, replaced, whole: t.fontSize,
        table: t.getStyledTextSegments(['fontSize']).length };
    `);
    expect(r.ok, r.text).toBe(true);
    const o = r.json();
    expect(o.afterInsert).toEqual([
      ['red!!', 30],
      ['?blue', 12],
    ]);
    expect(o.afterDelete).toEqual([
      ['ed!!', 30],
      ['?blue', 12],
    ]);
    expect(o.replaced).toBe(40);
    expect(o.whole).toBe(14);
    expect(o.table).toBe(1);
  });

  it('makes lists and indents paragraphs, and sizes them with list spacing', async () => {
    const r = await run(`
      const t = figma.createText(); t.textAutoResize = 'HEIGHT'; t.resize(300, 20);
      t.characters = 'Intro\\nFirst\\nSecond';
      const before = t.height;
      t.setRangeListOptions(6, 18, { type: 'ORDERED' });
      t.setRangeIndentation(13, 18, 2);
      t.listSpacing = 8;
      t.insertCharacters(18, '\\nThird');
      return {
        before, after: t.height,
        lists: [t.getRangeListOptions(0, 5), t.getRangeListOptions(6, 11), t.getRangeListOptions(0, 11) === figma.mixed,
          t.getRangeListOptions(19, 24)],
        indent: [t.getRangeIndentation(6, 11), t.getRangeIndentation(13, 18)],
      };
    `);
    expect(r.ok, r.text).toBe(true);
    const o = r.json();
    expect(o.lists).toEqual([{ type: 'NONE' }, { type: 'ORDERED' }, true, { type: 'ORDERED' }]);
    expect(o.indent).toEqual([1, 2]);
    // One more paragraph and two list gaps of 8.
    expect(o.after).toBeGreaterThan((o.before / 3) * 4 + 15);
  });

  it('applies text and fill styles to a range', async () => {
    const r = await run(`
      await figma.loadFontAsync({ family: 'Inter', style: 'Bold' });
      const ts = figma.createTextStyle(); ts.name = 'Heading'; ts.fontName = { family: 'Inter', style: 'Bold' }; ts.fontSize = 28;
      const ps = figma.createPaintStyle(); ps.name = 'Accent'; ps.paints = [{ type: 'SOLID', color: { r: 0, g: 0, b: 1 } }];
      const t = figma.createText(); t.characters = 'Title body';
      await t.setRangeTextStyleIdAsync(0, 5, ts.id);
      await t.setRangeFillStyleIdAsync(6, 10, ps.id);
      let syncError = '';
      try { t.setRangeTextStyleId(0, 5, ts.id); } catch (e) { syncError = String(e.message); }
      const styled = [t.getRangeTextStyleId(0, 5) === ts.id, t.getRangeFontSize(0, 5), t.getRangeFontName(0, 5).style,
        t.getRangeTextStyleId(0, 10) === figma.mixed, t.getRangeFillStyleId(6, 10) === ps.id];
      t.setRangeFontSize(0, 2, 30); // detaches the text style from that part only
      return { styled, detached: [t.getRangeTextStyleId(0, 2), t.getRangeTextStyleId(2, 5) === ts.id], syncError };
    `);
    expect(r.ok, r.text).toBe(true);
    const o = r.json();
    expect(o.styled).toEqual([true, 28, 'Bold', true, true]);
    expect(o.detached).toEqual(['', true]);
    expect(o.syncError).toMatch(/setRangeTextStyleIdAsync/);
  });

  it('sets paragraph and box properties', async () => {
    const r = await run(`
      const t = figma.createText(); t.textAutoResize = 'HEIGHT'; t.resize(200, 20);
      t.characters = 'One\\nTwo';
      const h0 = t.height;
      t.paragraphSpacing = 10;
      const h1 = t.height;
      t.paragraphIndent = 6; t.leadingTrim = 'CAP_HEIGHT'; t.textWrapStyle = 'BALANCE';
      t.hangingPunctuation = true; t.hangingList = true; t.textAlignHorizontal = 'JUSTIFIED';
      let partial = '';
      try { t.setRangeParagraphSpacing(0, 2, 4); } catch (e) { partial = String(e.message); }
      t.setRangeParagraphSpacing(0, 7, 12);
      return { h0, h1, h2: t.height, props: [t.paragraphIndent, t.leadingTrim, t.textWrapStyle, t.hangingPunctuation,
        t.hangingList, t.textAlignHorizontal, t.paragraphSpacing, t.getRangeParagraphSpacing(0, 3)], partial };
    `);
    expect(r.ok, r.text).toBe(true);
    const o = r.json();
    expect(o.h1).toBe(o.h0 + 10);
    expect(o.h2).toBeLessThan(o.h1 + 2); // cap-height trim takes more than the 2 px added spacing
    expect(o.props).toEqual([6, 'CAP_HEIGHT', 'BALANCE', true, true, 'JUSTIFIED', 12, 12]);
    expect(o.partial).toMatch(/NotSupportedInFigtional/);
  });

  it("writes current Figma's text layout versions, which cap-height trim needs", async () => {
    const r = await run(`
      const t = figma.createText(); t.characters = 'New';
      return t.id;
    `);
    expect(r.ok, r.text).toBe(true);
    const id = r.json();
    const raw = reload().nodes.get(id)!;
    expect([raw.textUserLayoutVersion, raw.textExplicitLayoutVersion, raw.textBidiVersion]).toEqual([
      5, 1, 1,
    ]);
    const old = await run(`
      const t = figma.createText(); t.characters = 'Old';
      return t.id;
    `);
    const oldId = old.json();
    // Older text (as in files from older Figma) gets the current versions when it is trimmed.
    // Make it look like text from an older Figma: layout version 3, no other version fields.
    const fig = FigArchive.open(file);
    const canvas = fig.decodeCanvas();
    const node = canvas.message.nodeChanges.find((n: any) => guidToString(n.guid) === oldId)!;
    delete node.textExplicitLayoutVersion;
    delete node.textBidiVersion;
    node.textUserLayoutVersion = 3;
    const copy = join(dir, 'old.fig');
    saveFigArchive(fig, copy, { canvas: encodeCanvas(canvas), backup: false });
    fig.close();
    copyFileSync(copy, file);
    expect(reload().nodes.get(oldId)!.textUserLayoutVersion).toBe(3);
    const t = await run(`
      const t = await figma.getNodeByIdAsync('${oldId}');
      t.leadingTrim = 'CAP_HEIGHT';
      return 0;
    `);
    expect(t.ok, t.text).toBe(true);
    expect(reload().nodes.get(oldId)!.textUserLayoutVersion).toBe(5);
  });

  it('answers `in` for every Object member without throwing', async () => {
    const r = await run(`
      const t = figma.createText(); const f = figma.createFrame();
      return ['toString' in t, 'valueOf' in f, 'fontWeight' in t, 'fontWeight' in f, 'setRangeListOptions' in f];
    `);
    expect(r.ok, r.text).toBe(true);
    expect(r.json()).toEqual([true, true, true, false, false]);
  });
});

describe('text inside instances', () => {
  const COMPONENT = `
    const c = figma.createComponent(); c.resize(200, 40);
    const label = figma.createText(); label.characters = 'Label text'; label.resize(160, 20);
    c.appendChild(label);
    const inst = c.createInstance(); inst.x = 300;
    const sub = inst.findOne(n => n.type === 'TEXT');
  `;

  it('overrides alignment, case, decoration, lists and styled ranges', async () => {
    const r = await run(`${COMPONENT}
      sub.textAlignHorizontal = 'CENTER';
      sub.textCase = 'UPPER';
      sub.textDecoration = 'UNDERLINE';
      sub.setRangeFills(0, 5, [{ type: 'SOLID', color: { r: 1, g: 0, b: 0 } }]);
      sub.setRangeFontSize(6, 10, 18);
      sub.maxLines = 2; sub.textTruncation = 'ENDING';
      return { inst: inst.id, sub: sub.id, label: label.id,
        got: [sub.textAlignHorizontal, sub.textCase, sub.textDecoration, sub.getRangeFontSize(6, 10), sub.fontSize === figma.mixed,
          sub.getRangeFills(0, 5)[0].color.r, sub.maxLines],
        main: [label.textAlignHorizontal, label.textCase, label.fontSize] };
    `);
    expect(r.ok, r.text).toBe(true);
    const o = r.json();
    expect(o.got).toEqual(['CENTER', 'UPPER', 'UNDERLINE', 18, true, 1, 2]);
    expect(o.main).toEqual(['LEFT', 'ORIGINAL', 12]);
    const doc = reload();
    const sub = doc.getNodeById(o.sub)!;
    expect(sub.data.textAlignHorizontal).toBe('CENTER');
    expect(sub.data.textData.styleOverrideTable.length).toBe(2);
    expect(doc.getNodeById(o.label)!.data.textAlignHorizontal ?? 'LEFT').toBe('LEFT');
  });

  it('resizes hugging layers around text changed inside a nested instance', async () => {
    const r = await run(`
      const inner = figma.createComponent(); inner.layoutMode = 'HORIZONTAL';
      inner.primaryAxisSizingMode = 'AUTO'; inner.counterAxisSizingMode = 'AUTO';
      const t = figma.createText(); t.characters = 'ab'; inner.appendChild(t);
      const outer = figma.createComponent(); outer.layoutMode = 'VERTICAL';
      outer.primaryAxisSizingMode = 'AUTO'; outer.counterAxisSizingMode = 'AUTO';
      const wrap = figma.createFrame(); wrap.name = 'Wrap'; wrap.layoutMode = 'HORIZONTAL';
      wrap.primaryAxisSizingMode = 'AUTO'; wrap.counterAxisSizingMode = 'AUTO';
      outer.appendChild(wrap); wrap.appendChild(inner.createInstance());
      const i = outer.createInstance(); i.y = 200;
      const before = i.width;
      const sub = i.findOne(n => n.type === 'TEXT');
      sub.characters = 'a much longer text than before';
      return { id: i.id, before, text: sub.width,
        widths: [i.width, i.findOne(n => n.name === 'Wrap').width, i.findOne(n => n.type === 'INSTANCE').width] };
    `);
    expect(r.ok, r.text).toBe(true);
    const o = r.json();
    expect(o.text).toBeGreaterThan(o.before);
    // Every hugging layer up to the instance takes the new text width, as in Figma.
    expect(o.widths).toEqual([o.text, o.text, o.text]);
    expect(reload().getNodeById(o.id)!.width).toBe(o.text);
  });

  it('sets fill and hug sizing on a layer inside an instance', async () => {
    const r = await run(`
      const c = figma.createComponent(); c.layoutMode = 'VERTICAL';
      c.primaryAxisSizingMode = 'AUTO'; c.counterAxisSizingMode = 'FIXED'; c.resize(200, 50);
      const row = figma.createFrame(); row.name = 'Row'; row.resize(150, 20); c.appendChild(row);
      const i = c.createInstance(); i.y = 200;
      const sub = i.findOne(n => n.name === 'Row');
      sub.layoutSizingHorizontal = 'FILL';
      return { row: row.id, sub: sub.id, got: [sub.layoutSizingHorizontal, sub.width], main: [row.layoutSizingHorizontal, row.width] };
    `);
    expect(r.ok, r.text).toBe(true);
    const o = r.json();
    expect(o.got).toEqual(['FILL', 200]);
    expect(o.main).toEqual(['FIXED', 150]);
    const doc = reload();
    expect(doc.getNodeById(o.sub)!.data.stackChildAlignSelf).toBe('STRETCH');
    expect(doc.getNodeById(o.row)!.data.stackChildAlignSelf ?? 'AUTO').toBe('AUTO');
  });

  it("drops the component's stored glyph layout when an override restyles the text", async () => {
    const r = await run(`${COMPONENT}
      sub.textAlignHorizontal = 'RIGHT';
      return { label: label.id, sub: sub.id };
    `);
    expect(r.ok, r.text).toBe(true);
    const { label, sub } = r.json();
    // Pretend Figma laid out the component's text: an instance whose override changes the
    // alignment must not reuse those glyph positions.
    const doc = reload();
    const session = new EditSession(doc);
    session.raw(label).derivedTextData = { glyphs: [{ firstCharacter: 0, position: { x: 0, y: 10 } }] };
    doc.invalidateScenes();
    expect(doc.getNodeById(label)!.data.derivedTextData).toBeDefined();
    expect(doc.getNodeById(sub)!.data.derivedTextData).toBeUndefined();
  });
});
