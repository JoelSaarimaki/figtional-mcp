import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FigArchive, encodeCanvas, guidToString, saveFigArchive } from '@figtional/fig-format';
import { FigDocument } from '@figtional/fig-model';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { syntheticFig } from '../../../test/synthetic.js';
import { REF, hasRef } from '../../../test/references.js';
import { Workspace, runUseFigma } from './index.js';

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'figtional-comp-'));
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

/** A button component with a text property and a boolean property, as Figma's skills build them. */
const BUTTON = `
  const button = figma.createComponent();
  button.name = 'Button';
  button.layoutMode = 'HORIZONTAL';
  button.primaryAxisSizingMode = 'AUTO';
  button.counterAxisSizingMode = 'AUTO';
  button.itemSpacing = 8;
  const icon = figma.createRectangle();
  icon.name = 'Icon';
  icon.resize(16, 16);
  button.appendChild(icon);
  const label = figma.createText();
  label.name = 'Label';
  label.characters = 'Button';
  button.appendChild(label);
  const labelKey = button.addComponentProperty('Label', 'TEXT', 'Button');
  const iconKey = button.addComponentProperty('Show icon', 'BOOLEAN', true);
  label.componentPropertyReferences = { characters: labelKey };
  icon.componentPropertyReferences = { visible: iconKey };
`;

describe('component properties', () => {
  it('adds properties, binds layers and sets values on instances', async () => {
    const r = await run(`${BUTTON}
      const inst = button.createInstance();
      inst.x = 200;
      inst.setProperties({ [labelKey]: 'Buy now', [iconKey]: false });
      return {
        labelKey, iconKey,
        defs: button.componentPropertyDefinitions,
        refs: label.componentPropertyReferences,
        props: inst.componentProperties,
        texts: inst.findAll(n => n.type === 'TEXT').map(n => n.characters),
        iconVisible: inst.findOne(n => n.name === 'Icon').visible,
        inst: inst.id,
      };
    `);
    expect(r.ok, r.text).toBe(true);
    const out = r.json();
    expect(out.labelKey).toMatch(/^Label#\d+:\d+$/);
    expect(out.defs[out.labelKey]).toEqual({ type: 'TEXT', defaultValue: 'Button' });
    expect(out.defs[out.iconKey]).toEqual({ type: 'BOOLEAN', defaultValue: true });
    expect(out.refs).toEqual({ characters: out.labelKey });
    expect(out.props[out.labelKey]).toEqual({ type: 'TEXT', value: 'Buy now' });
    expect(out.props[out.iconKey]).toEqual({ type: 'BOOLEAN', value: false });
    expect(out.texts).toEqual(['Buy now']);
    expect(out.iconVisible).toBe(false);
    // Persisted in Figma's format.
    const doc = reload();
    const inst = doc.getNodeById(out.inst)!;
    expect(inst.findOne((n) => n.figType === 'TEXT')!.data.textData.characters).toBe('Buy now');
    const comp = inst.mainComponent!;
    expect(comp.data.componentPropDefs.map((d: any) => d.type)).toEqual(['TEXT', 'BOOL']);
    const label = comp.findOne((n) => n.figType === 'TEXT')!;
    expect(label.data.componentPropRefs[0].componentPropNodeField).toBe('TEXT_DATA');
    expect(label.data.parameterConsumptionMap.entries[0].variableData.dataType).toBe('PROP_REF');
  });

  it('edits and deletes properties', async () => {
    const r = await run(`${BUTTON}
      const renamed = button.editComponentProperty(labelKey, { name: 'Text', defaultValue: 'OK' });
      button.deleteComponentProperty(iconKey);
      return { defs: button.componentPropertyDefinitions, renamed, iconRefs: icon.componentPropertyReferences };
    `);
    expect(r.ok, r.text).toBe(true);
    const out = r.json();
    expect(Object.keys(out.defs)).toEqual([out.renamed]);
    expect(out.renamed).toMatch(/^Text#/);
    expect(out.defs[out.renamed].defaultValue).toBe('OK');
    expect(out.iconRefs).toEqual({});
  });
});

describe('component keys', () => {
  it('gives components and sets a key that imports them and survives in preferredValues', async () => {
    const r = await run(`${BUTTON}
      const star = figma.createComponent(); star.name = 'Icon/Star';
      const key = star.key;
      const imported = await figma.importComponentByKeyAsync(key);
      const swapKey = button.addComponentProperty('Icon', 'INSTANCE_SWAP', star.id,
        { preferredValues: [{ type: 'COMPONENT', key }] });
      return { key, same: imported.id === star.id, preferred: button.componentPropertyDefinitions[swapKey].preferredValues };
    `);
    expect(r.ok, r.text).toBe(true);
    const o = r.json();
    expect(o.key).toMatch(/^[0-9a-f]{40}$/);
    expect(o.same).toBe(true);
    expect(o.preferred).toEqual([{ type: 'COMPONENT', key: o.key }]);
  });
});

describe('instance roots', () => {
  const TWO = `
    const mk = (name, color) => { const c = figma.createComponent(); c.name = name; c.layoutMode = 'HORIZONTAL';
      c.primaryAxisSizingMode = 'AUTO'; c.counterAxisSizingMode = 'AUTO'; c.paddingLeft = 8;
      c.fills = [{ type: 'SOLID', color }]; const r = figma.createRectangle(); r.resize(10, 10); c.appendChild(r); return c; };
    const on = mk('On', { r: 0, g: 1, b: 0 });
    const off = mk('Off', { r: 0.5, g: 0.5, b: 0.5 });
  `;

  it('follow their main component except where they override it, as Figma stores it', async () => {
    const r = await run(`${TWO}
      const plain = on.createInstance();
      const custom = on.createInstance();
      custom.paddingLeft = 2;
      on.paddingLeft = 40;
      on.fills = [{ type: 'SOLID', color: { r: 1, g: 0, b: 0 } }];
      return { plain: [plain.paddingLeft, plain.width, plain.fills[0].color.r], custom: [custom.paddingLeft, custom.fills[0].color.r], id: custom.id };
    `);
    expect(r.ok, r.text).toBe(true);
    const o = r.json();
    expect(o.plain).toEqual([40, 50, 1]);
    expect(o.custom).toEqual([2, 1]); // own padding kept, fill still inherited
    // The override is recorded at guidPath [component id].
    const custom = reload().getNodeById(o.id)!;
    const [entry] = custom.data.symbolData.symbolOverrides;
    expect(guidToString(entry.guidPath.guids[0])).toBe(guidToString(custom.data.symbolData.symbolID));
    expect(entry.stackHorizontalPadding).toBe(2);
  });

  it('key the override by the library id of a component copied from a library', async () => {
    const made = await run(`${TWO} return on.id;`);
    expect(made.ok, made.text).toBe(true);
    const id = made.json();
    // Mark the component as copied from a library: its id in override paths is the library one.
    const message = reload().message;
    message.nodeChanges.find((n: any) => guidToString(n.guid) === id).overrideKey = {
      sessionID: 7000,
      localID: 1,
    };
    writeFileSync(file, syntheticFig({ message }));
    const r = await run(`
      const c = await figma.getNodeByIdAsync('${id}');
      const i = c.createInstance();
      i.resize(80, 30);
      return i.id;
    `);
    expect(r.ok, r.text).toBe(true);
    const inst = reload().getNodeById(r.json())!;
    const [entry] = inst.data.symbolData.symbolOverrides;
    expect(entry.guidPath.guids.map(guidToString)).toEqual(['7000:1']);
    expect(entry.size).toEqual({ x: 80, y: 30 });
  });

  it('keep their size override in step when constraints or auto layout resize them', async () => {
    // Figma lays the instance out with the override's size, so a stale one shows the old size.
    const r = await run(`${TWO}
      const box = figma.createFrame(); box.resize(200, 100);
      const scaled = on.createInstance(); box.appendChild(scaled);
      scaled.resize(100, 50);
      scaled.constraints = { horizontal: 'SCALE', vertical: 'SCALE' };
      box.resize(400, 160);
      const row = figma.createAutoLayout('VERTICAL'); row.resize(300, 100);
      row.primaryAxisSizingMode = 'FIXED'; row.counterAxisSizingMode = 'FIXED';
      const filled = on.createInstance(); row.appendChild(filled);
      filled.resize(60, 20);
      filled.layoutSizingHorizontal = 'FILL';
      row.resize(500, 100);
      return { scaled: [scaled.id, scaled.width, scaled.height], filled: [filled.id, filled.width] };
    `);
    expect(r.ok, r.text).toBe(true);
    const o = r.json();
    expect(o.scaled.slice(1)).toEqual([200, 80]);
    expect(o.filled[1]).toBe(500);
    const doc = reload();
    const rootSize = (id: string) => {
      const n = doc.getNodeById(id)!.data;
      const key = guidToString(n.symbolData.symbolID);
      return n.symbolData.symbolOverrides.find(
        (e: any) => e.guidPath.guids.length === 1 && guidToString(e.guidPath.guids[0]) === key,
      ).size;
    };
    expect(rootSize(o.scaled[0])).toEqual({ x: 200, y: 80 });
    expect(rootSize(o.filled[0])).toEqual({ x: 500, y: 20 });
  });

  it('record every change of their sizing as an override, with the value Figma stores', async () => {
    // Figma lays an instance out from its component and its overrides: a sizing change kept only
    // on the instance falls back to the component's (e.g. a fixed width back to hug).
    const r = await run(`${TWO}
      const fixed = figma.createComponent(); fixed.layoutMode = 'HORIZONTAL'; fixed.resize(50, 30);
      const a = on.createInstance(); a.layoutSizingHorizontal = 'FIXED'; a.resize(80, 30);
      const b = on.createInstance(); b.counterAxisSizingMode = 'FIXED';
      const c = fixed.createInstance(); c.primaryAxisSizingMode = 'AUTO';
      const d = fixed.createInstance(); d.layoutSizingHorizontal = 'HUG';
      return [a.id, b.id, c.id, d.id];
    `);
    expect(r.ok, r.text).toBe(true);
    const doc = reload();
    const self = (id: string) => {
      const n = doc.getNodeById(id)!.data;
      return n.symbolData.symbolOverrides.find(
        (o: any) => guidToString(o.guidPath.guids[0]) === guidToString(n.symbolData.symbolID),
      );
    };
    const [a, b, c, d] = r.json();
    expect(self(a)).toMatchObject({
      stackPrimarySizing: 'FIXED',
      stackCounterSizing: 'FIXED',
      size: { x: 80, y: 30 },
    });
    expect(self(b)).toMatchObject({ stackCounterSizing: 'FIXED' });
    expect(self(c)).toMatchObject({ stackPrimarySizing: 'RESIZE_TO_FIT_WITH_IMPLICIT_SIZE' });
    expect(self(d)).toMatchObject({ stackPrimarySizing: 'RESIZE_TO_FIT_WITH_IMPLICIT_SIZE' });
  });

  it("take the new component's root on swapComponent and instance swap", async () => {
    const r = await run(`${TWO}
      const i = on.createInstance();
      i.swapComponent(off);
      const holder = figma.createComponent();
      const nested = on.createInstance(); holder.appendChild(nested);
      const key = holder.addComponentProperty('Toggle', 'INSTANCE_SWAP', on.id);
      nested.componentPropertyReferences = { mainComponent: key };
      const h = holder.createInstance();
      h.setProperties({ [key]: off.id });
      return { swapped: i.fills[0].color.g, nested: h.children[0].fills[0].color.g };
    `);
    expect(r.ok, r.text).toBe(true);
    expect(r.json()).toEqual({ swapped: 0.5, nested: 0.5 });
  });

  it('keep the size of a resized layer when swapped, and take the new size otherwise', async () => {
    const r = await run(`
      const big = figma.createComponent(); big.name = 'Big'; big.resize(100, 100);
      const other = figma.createComponent(); other.name = 'Other'; other.resize(60, 60); other.x = 200;
      const holder = figma.createComponent(); holder.y = 200; holder.resize(100, 100);
      const resized = big.createInstance(); holder.appendChild(resized); resized.resize(24, 24);
      const plain = big.createInstance(); holder.appendChild(plain); plain.x = 30;
      const k1 = holder.addComponentProperty('A', 'INSTANCE_SWAP', big.id);
      const k2 = holder.addComponentProperty('B', 'INSTANCE_SWAP', big.id);
      resized.componentPropertyReferences = { mainComponent: k1 };
      plain.componentPropertyReferences = { mainComponent: k2 };
      const h = holder.createInstance(); h.y = 400;
      h.setProperties({ [k1]: other.id, [k2]: other.id });
      const i = big.createInstance(); i.resize(30, 30); i.y = 600; i.swapComponent(other);
      return { resized: [h.children[0].width, h.children[0].height], plain: [h.children[1].width, h.children[1].height], swapped: [i.width, i.height] };
    `);
    expect(r.ok, r.text).toBe(true);
    // Figma's rule (fig-format.md §8.1): a resized layer keeps its size, an unresized one takes the new.
    expect(r.json()).toEqual({ resized: [24, 24], plain: [60, 60], swapped: [30, 30] });
  });

  it('keeps an instance as it is when setProperties sets the variant it already has', async () => {
    const r = await run(`
      const a = figma.createComponent(); a.name = 'State=On';
      const b = figma.createComponent(); b.name = 'State=Off'; b.x = 200;
      const set = figma.combineAsVariants([a, b], figma.currentPage);
      const i = a.createInstance(); i.y = 300; i.resize(40, 40);
      i.setProperties({ State: 'On' });
      return [i.mainComponent.id === a.id, i.width, i.height];
    `);
    expect(r.ok, r.text).toBe(true);
    expect(r.json()).toEqual([true, 40, 40]);
  });
});

describe('variants', () => {
  const SET = `${BUTTON}
    button.name = 'Size=Small';
    const large = button.clone();
    large.name = 'Size=Large';
    large.x = 200;
    large.paddingLeft = 24; large.paddingRight = 24;
    const set = figma.combineAsVariants([button, large], figma.currentPage);
    set.name = 'Button';
  `;

  it('combines components into a set with variant properties', async () => {
    const r = await run(`${SET}
      return {
        type: set.type,
        children: set.children.map(c => [c.type, c.name]),
        defs: set.componentPropertyDefinitions,
        variantProps: large.variantProperties,
        defaultVariant: set.defaultVariant.name,
      };
    `);
    expect(r.ok, r.text).toBe(true);
    const out = r.json();
    expect(out.type).toBe('COMPONENT_SET');
    expect(out.children).toEqual([
      ['COMPONENT', 'Size=Small'],
      ['COMPONENT', 'Size=Large'],
    ]);
    expect(out.defs.Size).toEqual({
      type: 'VARIANT',
      defaultValue: 'Small',
      variantOptions: ['Small', 'Large'],
    });
    // The variants' own TEXT/BOOLEAN properties moved to the set, merged by name and type.
    expect(
      Object.values(out.defs)
        .map((d: any) => d.type)
        .sort(),
    ).toEqual(['BOOLEAN', 'TEXT', 'VARIANT']);
    expect(out.variantProps).toEqual({ Size: 'Large' });
    const doc = reload();
    const set = [...doc.nodes.values()].find((n) => n.isStateGroup)!;
    expect(set.stateGroupPropertyValueOrders).toEqual([{ property: 'Size', values: ['Small', 'Large'] }]);
    const variant = doc.rawChildren(guidToString(set.guid))[0]!;
    expect(variant.variantPropSpecs[0].value).toBe('Small');
  });

  it('keeps stored variant values in step with variant names (renamed variants and copies)', async () => {
    const r = await run(`${SET}
      set.addComponentProperty('Tone', 'VARIANT', 'Light');
      const copy = set.children[0].clone();
      set.appendChild(copy);
      copy.name = 'Size=Small, Tone=Dark';
      set.children[1].name = 'Size=Medium, Tone=Light';
      return set.componentPropertyDefinitions;
    `);
    expect(r.ok, r.text).toBe(true);
    const doc = reload();
    const set = [...doc.nodes.values()].find((n) => n.isStateGroup)!;
    expect(set.stateGroupPropertyValueOrders).toEqual([
      { property: 'Size', values: ['Small', 'Medium'] },
      { property: 'Tone', values: ['Light', 'Dark'] },
    ]);
    const defs = new Map<string, string>(
      set.componentPropDefs
        .filter((d: any) => d.type === 'VARIANT')
        .map((d: any) => [guidToString(d.id), d.name]),
    );
    const stored = doc
      .rawChildren(guidToString(set.guid))
      .map((v) =>
        v.variantPropSpecs.map((s: any) => `${defs.get(guidToString(s.propDefId))}=${s.value}`).join(', '),
      );
    expect(stored).toEqual(['Size=Small, Tone=Light', 'Size=Medium, Tone=Light', 'Size=Small, Tone=Dark']);
  });

  it('treats library components as read-only (remote), as Figma does', async () => {
    const r = await run(`${SET} return { set: set.id, small: set.children[0].id };`);
    expect(r.ok, r.text).toBe(true);
    const ids = r.json();
    // Make the set a library copy: on the internal page, with a library key.
    const a = FigArchive.open(file);
    const c = a.decodeCanvas();
    const set = (c.message.nodeChanges as any[]).find((n) => guidToString(n.guid) === ids.set);
    set.parentIndex = { guid: { sessionID: 0, localID: 2 }, position: '!' };
    set.sourceLibraryKey = 'lk-test';
    saveFigArchive(a, file, { canvas: encodeCanvas(c) });
    const read = await run(`
      const set = await figma.getNodeByIdAsync('${ids.set}');
      return [set.remote, set.children[0].remote, figma.createComponent().remote];
    `);
    expect(read.json()).toEqual([true, true, false]);
    for (const edit of [
      `(await figma.getNodeByIdAsync('${ids.small}')).name = 'Size=Tiny';`,
      `const s = await figma.getNodeByIdAsync('${ids.set}'); s.appendChild(s.children[0].clone());`,
      `(await figma.getNodeByIdAsync('${ids.small}')).findOne(n => n.type === 'RECTANGLE').resize(20, 20);`,
    ]) {
      const e = await run(edit);
      expect(e.ok).toBe(false);
      expect(e.text).toContain('library component');
    }
    // Instances of it can still be made and changed.
    const inst = await run(`
      const i = (await figma.getNodeByIdAsync('${ids.small}')).createInstance();
      i.x = 500;
      return i.mainComponent.id;
    `);
    expect(inst.ok, inst.text).toBe(true);
    expect(inst.json()).toBe(ids.small);
  });

  it('lays out the content of an auto-layout instance resized by the layout of its parent', async () => {
    const r = await run(`
      const bar = figma.createComponent();
      bar.layoutMode = 'HORIZONTAL';
      bar.resize(200, 20);
      const line = figma.createRectangle();
      line.name = 'Line';
      bar.appendChild(line);
      line.layoutSizingHorizontal = 'FILL';
      const box = figma.createAutoLayout('VERTICAL');
      box.resize(300, 100);
      box.layoutSizingHorizontal = 'FIXED';
      const inst = bar.createInstance();
      box.appendChild(inst);
      inst.layoutSizingHorizontal = 'FILL';
      return { box: box.id, inst: inst.id };
    `);
    expect(r.ok, r.text).toBe(true);
    const ids = r.json();
    // A later call widens only the parent: the instance and its FILL line follow.
    const w = await run(`
      (await figma.getNodeByIdAsync('${ids.box}')).resize(500, 100);
      return 0;
    `);
    expect(w.ok, w.text).toBe(true);
    const read = await run(`
      const inst = await figma.getNodeByIdAsync('${ids.inst}');
      return [inst.width, inst.children[0].width];
    `);
    expect(read.json()).toEqual([500, 500]);
  });

  it('reads a side without a stored stroke weight as 0 when the sides have their own weights', async () => {
    const r = await run(
      `const f = figma.createFrame(); f.strokes = [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 } }]; return f.id;`,
    );
    const id = r.json();
    // As Figma stores a bottom-only border: only borderBottomWeight.
    const a = FigArchive.open(file);
    const c = a.decodeCanvas();
    const f = (c.message.nodeChanges as any[]).find((n) => guidToString(n.guid) === id);
    Object.assign(f, { borderStrokeWeightsIndependent: true, borderBottomWeight: 1 });
    saveFigArchive(a, file, { canvas: encodeCanvas(c) });
    const read = await run(`
      const f = await figma.getNodeByIdAsync('${id}');
      const before = [f.strokeTopWeight, f.strokeRightWeight, f.strokeBottomWeight, f.strokeLeftWeight];
      f.strokeLeftWeight = 3;
      return [before, [f.strokeTopWeight, f.strokeRightWeight, f.strokeBottomWeight, f.strokeLeftWeight]];
    `);
    expect(read.json()).toEqual([
      [0, 0, 1, 0],
      [0, 0, 1, 3],
    ]);
  });

  it('keeps the min width of a hugging text in auto layout when its text gets shorter', async () => {
    const r = await run(`
      await figma.loadFontAsync({ family: 'Inter', style: 'Regular' });
      const c = figma.createComponent();
      c.layoutMode = 'HORIZONTAL';
      c.primaryAxisSizingMode = 'AUTO';
      const label = figma.createText();
      label.characters = '11';
      c.appendChild(label);
      label.minWidth = 20;
      const fill = figma.createRectangle();
      c.appendChild(fill);
      const inst = c.createInstance();
      inst.findOne(n => n.type === 'TEXT').characters = '0';
      label.characters = '1';
      return [label.width, inst.findOne(n => n.type === 'TEXT').width];
    `);
    expect(r.ok, r.text).toBe(true);
    expect(r.json()).toEqual([20, 20]);
  });

  it('stores the value Figma reads when bound text is set through the layer', async () => {
    const r = await run(`${BUTTON}
      const inst = button.createInstance();
      inst.findOne(n => n.type === 'TEXT').characters = 'Buy now';
      return inst.id;
    `);
    expect(r.ok, r.text).toBe(true);
    const a = reload()
      .getNodeById(r.json())!
      .data.componentPropAssignments.find((x: any) => x.value?.textValue);
    expect(a.value.textValue.characters).toBe('Buy now');
    expect(a.varValue.value.textDataValue.characters).toBe('Buy now');
    expect(a.varValue.dataType).toBe('TEXT_DATA');
  });

  it('switches variants with setProperties and keeps other property values', async () => {
    const r = await run(`${SET}
      const inst = button.createInstance();
      const keys = Object.keys(set.componentPropertyDefinitions);
      const labelKey2 = keys.find(k => k.startsWith('Label#'));
      inst.setProperties({ Size: 'Large', [labelKey2]: 'Big' });
      let error = null;
      try { inst.setProperties({ Size: 'Huge' }); } catch (e) { error = e.message; }
      return { main: inst.mainComponent.name, text: inst.findOne(n => n.type === 'TEXT').characters, error };
    `);
    expect(r.ok, r.text).toBe(true);
    expect(r.json()).toEqual({
      main: 'Size=Large',
      text: 'Big',
      error: 'Unable to find a variant with those property values: Size=Huge',
    });
  });

  it("keys an instance's values to its variant's definition stubs, as Figma does", async () => {
    const r = await run(`${SET}
      const keys = Object.keys(set.componentPropertyDefinitions);
      const labelKey2 = keys.find(k => k.startsWith('Label#'));
      const iconKey2 = keys.find(k => k.startsWith('Show icon#'));
      const a = button.createInstance();
      a.setProperties({ [labelKey2]: 'Buy now' });
      const b = button.createInstance();
      b.setProperties({ [labelKey2]: 'No icon', [iconKey2]: false });
      b.setProperties({ Size: 'Large' });
      return { a: a.id, b: b.id, labelKey2, iconKey2,
        bProps: b.componentProperties, bText: b.findOne(n => n.type === 'TEXT').characters,
        bIcon: b.findOne(n => n.name === 'Icon').visible };
    `);
    expect(r.ok, r.text).toBe(true);
    const out = r.json();
    expect(out.bProps[out.labelKey2].value).toBe('No icon');
    expect(out.bProps[out.iconKey2].value).toBe(false);
    expect(out.bText).toBe('No icon');
    expect(out.bIcon).toBe(false);
    const doc = reload();
    for (const id of [out.a, out.b]) {
      const inst = doc.getNodeById(id)!;
      const variant = inst.mainComponent!.data;
      const stubs = new Set(variant.componentPropDefs.map((d: any) => guidToString(d.id)));
      const ids = inst.data.componentPropAssignments.map((x: any) => guidToString(x.defID));
      expect(ids.length).toBeGreaterThan(0);
      for (const d of ids) expect(stubs.has(d), `${d} is a stub of ${variant.name}`).toBe(true);
    }
    // After the switch to Large, b's two values point at Large's stubs (no leftovers from Small).
    const b = doc.getNodeById(out.b)!;
    expect(b.mainComponent!.name).toBe('Size=Large');
    expect(b.data.componentPropAssignments).toHaveLength(2);
  });

  it("mirrors Figma's rules for property definitions on variants", async () => {
    const r = await run(`${SET}
      let error = null;
      try { button.addComponentProperty('X', 'TEXT', 'x'); } catch (e) { error = e.message; }
      const key = set.addComponentProperty('Caption', 'TEXT', 'Hi');
      const opt = set.addComponentProperty('State', 'VARIANT', 'Default');
      return { error, key, names: set.children.map(c => c.name), defs: Object.keys(set.componentPropertyDefinitions) };
    `);
    expect(r.ok, r.text).toBe(true);
    const out = r.json();
    expect(out.error).toBe(
      'Can only get/set component property definitions of a component set or non-variant component',
    );
    expect(out.names).toEqual(['Size=Small, State=Default', 'Size=Large, State=Default']);
    expect(out.defs).toContain('State');
    expect(out.defs).toContain(out.key);
  });
});

describe('instance layout after property changes', () => {
  it("drops the stored layout of a nested instance's old content when it swaps variant", async () => {
    const made = await run(`
      const mk = (name, w) => { const c = figma.createComponent(); c.name = name; c.resize(w, 20);
        const r = figma.createRectangle(); r.resize(w, 20); c.appendChild(r); return c; };
      const set = figma.combineAsVariants([mk('Size=A', 10), mk('Size=B', 10)], figma.currentPage);
      const outer = figma.createComponent(); outer.resize(50, 20);
      const nested = set.children[0].createInstance(); outer.appendChild(nested);
      const inst = outer.createInstance();
      return { inst: inst.id, nested: inst.children[0].id };
    `);
    expect(made.ok, made.text).toBe(true);
    const { inst, nested } = made.json();
    const message = reload().message;
    const raw = message.nodeChanges.find((n: any) => guidToString(n.guid) === inst);
    const keys = (nested as string).slice(1).split(';').slice(1);
    const path = (ids: string[]) => ({
      guids: ids.map((k) => ({ sessionID: +k.split(':')[0]!, localID: +k.split(':')[1]! })),
    });
    const scene = reload().getNodeById(nested)!;
    const child = guidToString(scene.children[0]!.data.overrideKey ?? scene.children[0]!.data.guid);
    raw.derivedSymbolData = [
      { guidPath: path(keys), size: { x: 10, y: 20 }, fillGeometry: [{ windingRule: 'NONZERO' }] },
      { guidPath: path([...keys, child]), size: { x: 10, y: 20 } },
    ];
    writeFileSync(file, syntheticFig({ message }));
    const r = await run(`
      const n = await figma.getNodeByIdAsync('${nested}');
      n.setProperties({ Size: 'B' });
      return n.mainComponent.name;
    `);
    expect(r.ok, r.text).toBe(true);
    expect(r.json()).toBe('Size=B');
    const derived = reload().getNodeById(inst)!.data.derivedSymbolData ?? [];
    expect(derived.map((d: any) => d.guidPath.guids.length)).toEqual([]);
  });

  it('re-lays out instance content and stores it in derivedSymbolData', async () => {
    const r = await run(`${BUTTON}
      const inst = button.createInstance();
      const before = inst.width;
      inst.setProperties({ [labelKey]: 'A considerably longer label' });
      return { id: inst.id, before, after: inst.width, textWidth: inst.findOne(n => n.type === 'TEXT').width };
    `);
    expect(r.ok, r.text).toBe(true);
    const out = r.json();
    expect(out.after).toBeGreaterThan(out.before + 50);
    const doc = reload();
    const inst = doc.getNodeById(out.id)!;
    expect(inst.width).toBeCloseTo(out.after, 3);
    const derived = inst.data.derivedSymbolData as any[];
    expect(derived.some((d) => d.size && d.transform)).toBe(true);
    const text = inst.findOne((n) => n.figType === 'TEXT')!;
    expect(text.width).toBeGreaterThan(100); // measured, not the component's "Button" width
    expect(text.data.derivedTextData).toBeUndefined(); // stale glyphs dropped
  });

  it('measures text copied before the end of the call (clone of a fresh component)', async () => {
    const r = await run(`${BUTTON}
      const copy = button.clone(); copy.x = 300; copy.paddingLeft = 24; copy.paddingRight = 24;
      const t1 = button.findOne(n => n.type === 'TEXT'), t2 = copy.findOne(n => n.type === 'TEXT');
      return { t1: [t1.width, t1.height], t2: [t2.width, t2.height], w1: button.width, w2: copy.width, pad: button.paddingLeft + button.paddingRight };
    `);
    expect(r.ok, r.text).toBe(true);
    const out = r.json();
    expect(out.t1[0]).toBeGreaterThan(10);
    expect(out.t2).toEqual(out.t1);
    // Same content; only the horizontal padding changed (to 24 + 24).
    expect(out.w2).toBeCloseTo(out.w1 - out.pad + 48, 3);
    // And in the saved file.
    const doc = reload();
    const texts = [...doc.nodes.values()].filter(
      (n) => n.type === 'TEXT' && n.textData?.characters === 'Button',
    );
    expect(texts.length).toBeGreaterThanOrEqual(2);
    for (const t of texts) expect(t.size.x).toBeGreaterThan(10);
  });

  it('wraps fill-width text inside an instance at the width it gets, not its old width', async () => {
    const r = await run(`
      await figma.loadFontAsync({ family: 'Inter', style: 'Regular' });
      const row = figma.createComponent();
      row.layoutMode = 'HORIZONTAL';
      row.resize(240, 40);
      row.primaryAxisSizingMode = 'FIXED';
      row.counterAxisSizingMode = 'FIXED';
      const value = figma.createText();
      value.characters = '1';
      row.appendChild(value);
      value.textAutoResize = 'HEIGHT';
      value.layoutSizingHorizontal = 'FILL';
      const box = figma.createRectangle();
      box.resize(200, 20);
      row.appendChild(box);
      const showBox = row.addComponentProperty('Show box', 'BOOLEAN', true);
      const text = row.addComponentProperty('Value', 'TEXT', '1');
      box.componentPropertyReferences = { visible: showBox };
      value.componentPropertyReferences = { characters: text };
      const inst = row.createInstance();
      // Too wide for the 40 px left beside the box, narrow enough for the whole row.
      inst.setProperties({ [showBox]: false, [text]: '12 480 units' });
      const t = inst.findOne(n => n.type === 'TEXT');
      return { w: t.width, h: t.height, line: value.height };
    `);
    expect(r.ok, r.text).toBe(true);
    const out = r.json();
    expect(out.w).toBeCloseTo(240, 3);
    expect(out.h).toBeCloseTo(out.line, 3); // one line
  });

  it('fits component sets to their variants and names instances after the set', async () => {
    const r = await run(`${BUTTON}
      button.name = 'Size=Small';
      const big = button.clone(); big.name = 'Size=Large'; big.x = 300; big.paddingLeft = 40; big.paddingRight = 40;
      const set = figma.combineAsVariants([button, big], figma.currentPage);
      set.name = 'Button';
      const inst = big.createInstance();
      return { w: set.width, h: set.height, right: big.x + big.width, bottom: Math.max(button.height, big.height), name: inst.name };
    `);
    expect(r.ok, r.text).toBe(true);
    const out = r.json();
    expect(out.w).toBeCloseTo(out.right, 3);
    expect(out.h).toBeCloseTo(out.bottom, 3);
    expect(out.name).toBe('Button');
  });
});

describe('detachInstance', () => {
  it('replaces an instance with a frame that keeps the overridden content', async () => {
    const r = await run(`${BUTTON}
      const inst = button.createInstance();
      inst.setProperties({ [labelKey]: 'Detached' });
      const frame = inst.detachInstance();
      return { type: frame.type, text: frame.findOne(n => n.type === 'TEXT').characters, refs: frame.findOne(n => n.type === 'TEXT').componentPropertyReferences, removed: inst.removed };
    `);
    expect(r.ok, r.text).toBe(true);
    expect(r.json()).toEqual({ type: 'FRAME', text: 'Detached', refs: {}, removed: true });
  });

  it("keeps a boolean operation's stored size and outline in the detached copy", async () => {
    const made = await run(`
      const comp = figma.createComponent();
      comp.resize(100, 100);
      const disc = figma.createEllipse();
      disc.resize(100, 100);
      comp.appendChild(disc);
      const cut = figma.createRectangle();
      cut.resize(100, 50);
      cut.y = 50;
      comp.appendChild(cut);
      const ring = figma.subtract([disc, cut], comp);
      ring.name = 'Half disc';
      return { comp: comp.id, ring: ring.id };
    `);
    expect(made.ok, made.text).toBe(true);
    const ids = made.json();
    // Figma stores a boolean result's own bounds and outline (Figtional can't compute them).
    const doc = reload();
    const ring = doc.nodes.get(ids.ring)!;
    ring.size = { x: 100, y: 50 };
    ring.fillGeometry = [{ windingRule: 'NONZERO', commandsBlob: 0 }];
    const archive = FigArchive.open(file);
    saveFigArchive(archive, file, { canvas: encodeCanvas(doc.canvas, doc.message), backup: false });
    const r = await run(`
      const comp = await figma.getNodeByIdAsync('${ids.comp}');
      const frame = comp.createInstance().detachInstance();
      const ring = frame.findOne(n => n.type === 'BOOLEAN_OPERATION');
      return { id: ring.id, w: ring.width, h: ring.height };
    `);
    expect(r.ok, r.text).toBe(true);
    const out = r.json();
    expect([out.w, out.h]).toEqual([100, 50]);
    expect(reload().nodes.get(out.id)!.fillGeometry).toHaveLength(1);
  });
});

describe.skipIf(!hasRef('ttrpg'))('components in a real file', () => {
  it('reads and sets properties of existing library-style instances', async () => {
    const copy = join(dir, 'ttrpg.fig');
    copyFileSync(REF.ttrpg, copy);
    const w = new Workspace({ sources: [{ file: copy, writable: true }] });
    const r = await runUseFigma(
      w,
      w.resolve('ttrpg'),
      `
      const inst = figma.currentPage.findAll(n => n.type === 'INSTANCE').find(i => Object.values(i.componentProperties).some(p => p.type === 'TEXT'));
      const [key, prop] = Object.entries(inst.componentProperties).find(([, p]) => p.type === 'TEXT');
      for (const t of inst.findAll(n => n.type === 'TEXT')) for (const s of t.getStyledTextSegments(['fontName'])) await figma.loadFontAsync(s.fontName);
      inst.setProperties({ [key]: 'Changed via setProperties' });
      return { id: inst.id, key, before: prop.value, after: inst.componentProperties[key].value, texts: inst.findAll(n => n.type === 'TEXT').map(t => t.characters) };
    `,
    );
    expect(r.ok, r.text).toBe(true);
    const out = JSON.parse(r.text);
    expect(out.after).toBe('Changed via setProperties');
    expect(out.texts).toContain('Changed via setProperties');
    const doc = FigDocument.fromArchive(FigArchive.open(copy));
    const c = doc.canvas;
    expect(
      Buffer.compare(Buffer.from(c.compiled.encodeMessage(c.message)), Buffer.from(c.messageBytes)),
    ).toBe(0);
  });
});
