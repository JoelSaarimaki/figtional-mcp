import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FigArchive } from '@figtional/fig-format';
import { FigDocument } from '@figtional/fig-model';
import { renderSvg } from '@figtional/fig-render';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { syntheticFig } from '../../../test/synthetic.js';
import { Workspace, runUseFigma } from './index.js';

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'figtional-resize-'));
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

/** A 100×100 frame (or component) with one 20×20 rectangle per constraint pair. */
const CHILDREN = `
  const kids = {};
  for (const [name, h, v] of [['min', 'MIN', 'MIN'], ['max', 'MAX', 'MAX'], ['center', 'CENTER', 'CENTER'], ['stretch', 'STRETCH', 'STRETCH'], ['scale', 'SCALE', 'SCALE']]) {
    const r = figma.createRectangle(); r.name = name; r.resize(20, 20); r.x = 40; r.y = 40;
    r.constraints = { horizontal: h, vertical: v };
    box.appendChild(r); kids[name] = r;
  }
`;

describe('resize() and constraints', () => {
  it('moves and resizes children by their constraints; resizeWithoutConstraints() does not', async () => {
    const r = await run(`
      const box = figma.createFrame(); box.resize(100, 100);
      ${CHILDREN}
      box.resize(200, 150);
      const out = {};
      for (const [k, n] of Object.entries(kids)) out[k] = [n.x, n.y, n.width, n.height];
      const other = figma.createFrame(); other.resize(100, 100);
      const c = figma.createRectangle(); c.constraints = { horizontal: 'MAX', vertical: 'MAX' }; c.x = 50; other.appendChild(c);
      other.resizeWithoutConstraints(300, 300);
      return { out, still: [c.x, c.y] };
    `);
    expect(r.ok, r.text).toBe(true);
    const { out, still } = r.json();
    expect(out.min).toEqual([40, 40, 20, 20]);
    expect(out.max).toEqual([140, 90, 20, 20]);
    expect(out.center).toEqual([90, 65, 20, 20]);
    expect(out.stretch).toEqual([40, 40, 120, 70]);
    expect(out.scale).toEqual([80, 60, 40, 30]);
    expect(still).toEqual([50, 0]);
  });

  it("an instance's content follows its constraints when the instance is resized", async () => {
    const r = await run(`
      const box = figma.createComponent(); box.resize(100, 100);
      ${CHILDREN}
      const inst = box.createInstance(); inst.x = 300;
      inst.resize(200, 150);
      const out = {};
      for (const c of inst.children) out[c.name] = [c.x, c.y, c.width, c.height];
      return { out, inst: inst.id };
    `);
    expect(r.ok, r.text).toBe(true);
    const { out, inst } = r.json();
    expect(out.max).toEqual([140, 90, 20, 20]);
    expect(out.stretch).toEqual([40, 40, 120, 70]);
    expect(out.scale).toEqual([80, 60, 40, 30]);
    // Saved: the same layout after reloading.
    const doc = reload();
    const kids = doc.getNodeById(inst)!.children;
    const k = kidsBox(kids, 'scale');
    expect([k.x, k.y, k.width, k.height]).toEqual([80, 60, 40, 30]);
  });

  it('resizes a layer inside an instance as a size override; its content follows', async () => {
    const r = await run(`
      const inner = figma.createComponent(); inner.name = 'Icon'; inner.resize(10, 10);
      const dot = figma.createEllipse(); dot.resize(10, 10); dot.constraints = { horizontal: 'SCALE', vertical: 'SCALE' }; inner.appendChild(dot);
      const outer = figma.createComponent(); outer.resize(100, 40); outer.y = 100;
      const icon = inner.createInstance(); outer.appendChild(icon);
      const inst = outer.createInstance(); inst.y = 200;
      const sub = inst.children[0];
      sub.resize(30, 30);
      return { inst: inst.id, size: [sub.width, sub.height], dot: [sub.children[0].width, sub.children[0].height] };
    `);
    expect(r.ok, r.text).toBe(true);
    const o = r.json();
    expect(o.size).toEqual([30, 30]);
    expect(o.dot).toEqual([30, 30]);
    const doc = reload();
    const instNode = doc.getNodeById(o.inst)!;
    expect(instNode.data.symbolData.symbolOverrides.some((x: any) => x.size?.x === 30)).toBe(true);
    const icon = instNode.children[0]!;
    expect([icon.width, icon.height]).toEqual([30, 30]);
    expect([icon.children[0]!.width, icon.children[0]!.height]).toEqual([30, 30]);
  });

  it('keeps a size override when the instance around it is resized', async () => {
    const r = await run(`
      const inner = figma.createComponent(); inner.name = 'Icon'; inner.resize(10, 10);
      const dot = figma.createEllipse(); dot.resize(10, 10); dot.constraints = { horizontal: 'SCALE', vertical: 'SCALE' }; inner.appendChild(dot);
      const outer = figma.createComponent(); outer.resize(100, 40); outer.y = 100;
      const icon = inner.createInstance(); icon.x = 60; icon.constraints = { horizontal: 'MAX', vertical: 'MIN' }; outer.appendChild(icon);
      const inst = outer.createInstance(); inst.y = 200;
      inst.children[0].resize(30, 30);
      inst.resize(200, 40);
      const sub = inst.children[0];
      return [sub.x, sub.width, sub.children[0].width];
    `);
    expect(r.ok, r.text).toBe(true);
    // The icon moves with its MAX constraint; its overridden size and its content stay.
    expect(r.json()).toEqual([160, 30, 30]);
  });

  it("resizes a group by its children's constraints, in a frame and in an instance", async () => {
    const r = await run(`
      const make = (frame) => {
        frame.resize(24, 100);
        const a = figma.createRectangle(); a.resize(24, 50); a.y = 50; frame.appendChild(a);
        const b = figma.createRectangle(); b.resize(12, 50); b.y = 50; frame.appendChild(b);
        const g = figma.group([a, b], frame);
        a.constraints = { horizontal: 'SCALE', vertical: 'SCALE' };
        b.constraints = { horizontal: 'SCALE', vertical: 'SCALE' };
        return g;
      };
      const frame = figma.createFrame(); const g = make(frame);
      frame.resize(113, 100);
      const comp = figma.createComponent(); make(comp);
      const inst = comp.createInstance(); inst.resize(113, 100);
      const ig = inst.findOne(n => n.type === 'GROUP');
      const box = n => [n.x, n.y, n.width, n.height].map(v => Math.round(v * 100) / 100);
      return { frame: [box(g), ...g.children.map(box)], inst: [box(ig), ...ig.children.map(box)] };
    `);
    expect(r.ok, r.text).toBe(true);
    const want = [
      [0, 50, 113, 50],
      [0, 50, 113, 50],
      [0, 50, 56.5, 50],
    ];
    expect(r.json().frame).toEqual(want);
    expect(r.json().inst).toEqual(want);
  });

  it('applies constraints to the bounding box of a rotated child', async () => {
    const r = await run(`
      const box = figma.createFrame(); box.resize(100, 100);
      const a = figma.createRectangle(); a.resize(20, 20); a.rotation = 180; a.x = 60; a.y = 60;
      a.constraints = { horizontal: 'MAX', vertical: 'MAX' }; box.appendChild(a);
      const b = figma.createRectangle(); b.resize(20, 20); b.rotation = 180; b.x = 60; b.y = 60;
      b.constraints = { horizontal: 'STRETCH', vertical: 'MIN' }; box.appendChild(b);
      box.resize(200, 150);
      return { a: [a.x, a.y, a.width, a.rotation], b: [b.x, b.y, b.width] };
    `);
    expect(r.ok, r.text).toBe(true);
    const o = r.json();
    expect(o.a).toEqual([160, 110, 20, 180]);
    // Its box (40–60) stretches to 40–160; a 180° turned node's origin is the box's far corner.
    expect(o.b.map((n: number) => Math.round(n * 1e6) / 1e6)).toEqual([160, 60, 120]);
  });
});

function kidsBox(kids: any[], name: string) {
  const k = kids.find((c) => c.name === name)!;
  return { x: k.relativeTransform.m02, y: k.relativeTransform.m12, width: k.width, height: k.height };
}

describe('overrides inside nested instances', () => {
  it('sets strokes and stroke weight on a layer inside an instance', async () => {
    const r = await run(`
      const comp = figma.createComponent(); comp.resize(40, 40);
      const v = figma.createVector(); comp.appendChild(v);
      v.vectorPaths = [{ windingRule: 'NONE', data: 'M 0 0 L 40 40' }];
      v.strokes = [{ type: 'SOLID', color: { r: 0, g: 0, b: 1 } }];
      const inst = comp.createInstance();
      const line = inst.findOne(n => n.type === 'VECTOR');
      line.strokes = [{ type: 'SOLID', color: { r: 0, g: 1, b: 0 } }];
      line.strokeWeight = 3;
      return { g: line.strokes[0].color.g, w: line.strokeWeight, main: v.strokes[0].color.b };
    `);
    expect(r.ok, r.text).toBe(true);
    expect(r.json()).toEqual({ g: 1, w: 3, main: 1 });
  });

  it('stores them at the full path from the outermost instance', async () => {
    const r = await run(`
      await figma.loadFontAsync({ family: 'Inter', style: 'Regular' });
      const leaf = figma.createComponent(); leaf.name = 'Leaf';
      const t = figma.createText(); t.characters = 'leaf'; leaf.appendChild(t);
      const mid = figma.createComponent(); mid.name = 'Mid'; mid.y = 100; mid.appendChild(leaf.createInstance());
      const top = figma.createComponent(); top.name = 'Top'; top.y = 200; top.appendChild(mid.createInstance());
      const inst = top.createInstance(); inst.y = 300;
      const text = inst.findOne((n) => n.type === 'TEXT');
      text.characters = 'changed';
      return { inst: inst.id };
    `);
    expect(r.ok, r.text).toBe(true);
    const doc = reload();
    const inst = doc.getNodeById(r.json().inst)!;
    const text = inst.findOne((n) => n.figType === 'TEXT')!;
    expect(text.data.textData.characters).toBe('changed');
    const paths = inst.data.symbolData.symbolOverrides.map((o: any) => o.guidPath.guids.length);
    expect(paths).toContain(3);
  });
});

describe('rescale()', () => {
  it('scales the subtree: sizes, positions, text, strokes, radii, effects and spacing', async () => {
    const r = await run(`
      await figma.loadFontAsync({ family: 'Inter', style: 'Regular' });
      const f = figma.createAutoLayout('VERTICAL', { itemSpacing: 10 });
      f.x = 7; f.paddingLeft = 20; f.cornerRadius = 4; f.strokes = [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 } }]; f.strokeWeight = 2;
      f.effects = [{ type: 'DROP_SHADOW', color: { r: 0, g: 0, b: 0, a: 0.2 }, offset: { x: 0, y: 2 }, radius: 4, spread: 0, visible: true, blendMode: 'NORMAL' }];
      const t = figma.createText(); t.fontSize = 12; t.characters = 'Hello'; f.appendChild(t);
      const before = [f.width, f.height];
      f.rescale(1.5);
      return { before, after: [f.width, f.height], x: f.x, pad: f.paddingLeft, gap: f.itemSpacing, radius: f.cornerRadius,
        stroke: f.strokeWeight, shadow: [f.effects[0].radius, f.effects[0].offset.y], font: t.fontSize, tx: t.x };
    `);
    expect(r.ok, r.text).toBe(true);
    const o = r.json();
    expect(o.x).toBe(7);
    expect(o.pad).toBe(30);
    expect(o.gap).toBe(15);
    expect(o.radius).toBe(6);
    expect(o.stroke).toBe(3);
    expect(o.shadow).toEqual([6, 3]);
    expect(o.font).toBe(18);
    expect(o.tx).toBe(30);
    // The frame hugs its text, which is measured again at the new size (whole pixels).
    expect(Math.abs(o.after[0] - o.before[0] * 1.5)).toBeLessThanOrEqual(1);
  });

  it('scales an instance through overrides and derived layout', async () => {
    const r = await run(`
      await figma.loadFontAsync({ family: 'Inter', style: 'Regular' });
      const c = figma.createComponent(); c.resize(100, 50);
      const t = figma.createText(); t.fontSize = 10; t.characters = 'Hi'; t.x = 10; t.y = 10; c.appendChild(t);
      const r = figma.createRectangle(); r.resize(20, 20); r.x = 60; r.y = 10; r.cornerRadius = 2; c.appendChild(r);
      const inst = c.createInstance(); inst.y = 100;
      inst.rescale(2);
      const [it, ir] = inst.children;
      return { inst: inst.id, size: [inst.width, inst.height], font: it.fontSize, tpos: [it.x, it.y], rect: [ir.x, ir.y, ir.width, ir.height, ir.cornerRadius] };
    `);
    expect(r.ok, r.text).toBe(true);
    const o = r.json();
    expect(o.size).toEqual([200, 100]);
    expect(o.font).toBe(20);
    expect(o.tpos).toEqual([20, 20]);
    expect(o.rect).toEqual([120, 20, 40, 40, 4]);
    const doc = reload();
    const inst = doc.getNodeById(o.inst)!;
    const rect = inst.children[1]!;
    expect([rect.relativeTransform.m02, rect.width, rect.data.cornerRadius]).toEqual([120, 40, 4]);
    expect(inst.children[0]!.data.fontSize).toBe(20);
  });

  it('keeps the scaled layout of an auto-layout instance that its parent then resizes', async () => {
    const r = await run(`
      await figma.loadFontAsync({ family: 'Inter', style: 'Regular' });
      const c = figma.createAutoLayout('VERTICAL', { itemSpacing: -3 });
      const top = figma.createRectangle(); top.resize(40, 30); c.appendChild(top);
      const edge = figma.createRectangle(); edge.resize(40, 10); edge.rotation = 180; c.appendChild(edge);
      const comp = figma.createComponentFromNode(c);
      const holder = figma.createAutoLayout('VERTICAL'); holder.y = 200;
      const inst = comp.createInstance(); holder.appendChild(inst);
      inst.layoutPositioning = 'ABSOLUTE'; inst.constraints = { horizontal: 'MIN', vertical: 'STRETCH' };
      const t = figma.createText(); t.characters = 'Label'; holder.appendChild(t);
      holder.rescale(1.5);
      const [a, b] = inst.children;
      return { inst: inst.id, top: [a.y, a.height], edge: [b.x, b.y, b.width] };
    `);
    expect(r.ok, r.text).toBe(true);
    const o = r.json();
    expect(o.top).toEqual([0, 45]);
    // Rotated 180°, so its origin is the far corner of its box (y 40.5–55.5).
    expect(o.edge[0]).toBeCloseTo(60, 5);
    expect(o.edge[2]).toBeCloseTo(60, 5);
    // Saved the same way.
    const edge = reload().getNodeById(o.inst)!.children[1]!;
    expect(edge.relativeTransform.m02).toBeCloseTo(60, 5);
    expect(edge.width).toBeCloseTo(60, 5);
    expect(edge.relativeTransform.m12).toBeCloseTo(o.edge[1], 5);
  });
});

describe('strokes', () => {
  it('reads and writes strokeJoin', async () => {
    const r = await run(`
      const v = figma.createVector();
      const before = v.strokeJoin;
      v.strokeJoin = 'ROUND';
      let bad = null;
      try { v.strokeJoin = 'POINTY'; } catch (e) { bad = e.message; }
      return { before, after: v.strokeJoin, bad };
    `);
    expect(r.ok, r.text).toBe(true);
    expect(r.json()).toEqual({ before: 'MITER', after: 'ROUND', bad: 'Invalid strokeJoin "POINTY"' });
  });

  it('draws rounded corners on vectors with cornerRadius', async () => {
    const r = await run(`
      const v = figma.createVector();
      v.vectorPaths = [{ windingRule: 'NONE', data: 'M 0 0 L 100 0 L 100 100' }];
      v.strokes = [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 } }]; v.strokeWeight = 4;
      v.cornerRadius = 10;
      return v.id;
    `);
    expect(r.ok, r.text).toBe(true);
    const doc = reload();
    const svg = renderSvg(doc, doc.getNodeById(r.json())!).svg;
    expect(svg).toMatch(/L90 0A10 10 0 0 1 100 10L100 100/);
  });
});

describe("'prop' in node", () => {
  it('is false for members the node type does not have, as in Figma', async () => {
    const r = await run(`
      await figma.loadFontAsync({ family: 'Inter', style: 'Regular' });
      const v = figma.createVector(); const t = figma.createText(); const f = figma.createFrame();
      const c = figma.createComponent();
      return {
        vector: ['children' in v, 'layoutMode' in v, 'appendChild' in v, 'fills' in v, 'vectorPaths' in v],
        text: ['characters' in t, 'layoutMode' in t, 'setRangeFontSize' in t, 'createInstance' in t],
        frame: ['children' in f, 'layoutMode' in f, 'characters' in f, 'findAll' in f, 'setProperties' in f],
        component: ['createInstance' in c, 'mainComponent' in c],
      };
    `);
    expect(r.ok, r.text).toBe(true);
    expect(r.json()).toEqual({
      vector: [false, false, false, true, true],
      text: [true, false, true, false],
      frame: [true, true, false, true, false],
      component: [true, false],
    });
  });
});
