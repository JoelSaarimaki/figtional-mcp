import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { PNG } from 'pngjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Workspace, createServer } from './index.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'figtional-copy-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function connect(ws: Workspace, extraTools: boolean | string[] = ['figtional_copy_nodes']) {
  const server = createServer(ws, { extraTools });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(b);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r: any = await client.callTool({ name, arguments: args });
    const t = r.content?.[0]?.text as string;
    return { isError: r.isError === true, text: t, json: () => JSON.parse(t) };
  };
  return { call, client };
}

const create = { planKey: 'figtional::local', editorType: 'design' };

function bluePng(): string {
  const png = new PNG({ width: 2, height: 2 });
  for (let i = 0; i < 4; i++) png.data.set([0, 0, 255, 255], i * 4);
  return PNG.sync.write(png).toString('base64');
}

/** A source file with a local component, an instance with an override, a style, a variable and an image. */
async function setup() {
  const { call, client } = await connect(new Workspace({ sources: [{ dir, writable: true }] }));
  const from = (await call('create_new_file', { ...create, fileName: 'From' })).json().file_key;
  const to = (await call('create_new_file', { ...create, fileName: 'To' })).json().file_key;
  const built = await call('use_figma', {
    fileKey: from,
    code: `
      const comp = figma.createComponent();
      comp.name = 'Badge';
      comp.resize(40, 20);
      const dot = figma.createRectangle();
      dot.name = 'Dot';
      dot.resize(10, 10);
      dot.fills = [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 } }];
      comp.appendChild(dot);
      comp.x = 0; comp.y = 0;

      const style = figma.createPaintStyle();
      style.name = 'Brand / Accent';
      style.paints = [{ type: 'SOLID', color: { r: 1, g: 0.5, b: 0 } }];
      const coll = figma.variables.createVariableCollection('Colours');
      const v = figma.variables.createVariable('surface', coll, 'COLOR');
      v.setValueForMode(coll.modes[0].modeId, { r: 0.2, g: 0.4, b: 0.6, a: 1 });
      const img = await figma.createImageAsync('data:image/png;base64,${bluePng()}');

      const card = figma.createFrame();
      card.name = 'Card';
      card.x = 300; card.y = 200;
      card.resize(200, 100);
      card.fills = [figma.variables.setBoundVariableForPaint({ type: 'SOLID', color: { r: 0, g: 0, b: 0 } }, 'color', v)];
      const inst = comp.createInstance();
      card.appendChild(inst);
      inst.x = 10; inst.y = 10;
      inst.children[0].fills = [{ type: 'SOLID', color: { r: 0, g: 1, b: 0 } }];
      const label = figma.createRectangle();
      label.name = 'Styled';
      card.appendChild(label);
      label.x = 60; label.y = 10;
      await label.setFillStyleIdAsync(style.id);
      const photo = figma.createRectangle();
      photo.name = 'Photo';
      card.appendChild(photo);
      photo.x = 120; photo.y = 10;
      photo.fills = [{ type: 'IMAGE', imageHash: img.hash, scaleMode: 'FILL' }];
      return { card: card.id, hash: img.hash };`,
  });
  expect(built.isError, built.text).toBe(false);
  const target = await call('use_figma', {
    fileKey: to,
    code: `
      const other = figma.createRectangle(); other.name = 'Existing'; other.x = 0; other.y = 0;
      const box = figma.createAutoLayout('VERTICAL'); box.name = 'Box'; box.x = 0; box.y = 300;
      const first = figma.createRectangle(); first.name = 'First'; box.appendChild(first);
      const sec = figma.createSection(); sec.name = 'Area'; sec.x = 600; sec.y = 0; sec.resizeWithoutConstraints(800, 600);
      const inst = figma.createComponent(); inst.name = 'C'; const i = inst.createInstance();
      return { box: box.id, section: sec.id, instance: i.id, page: figma.currentPage.id };`,
  });
  expect(target.isError, target.text).toBe(false);
  return { call, client, from, to, src: built.json(), dst: target.json() };
}

describe('figtional_copy_nodes', () => {
  it('copies layers into a section with their component, style, variable and image', async () => {
    const { call, from, to, src, dst } = await setup();
    const r = await call('figtional_copy_nodes', {
      fromFileKey: from,
      nodeIds: [src.card],
      toFileKey: to,
      parentId: dst.section,
      x: 20,
      y: 30,
    });
    expect(r.isError, r.text).toBe(false);
    const res = r.json();
    expect(res.ids).toHaveLength(1);
    expect(res.copied).toMatchObject({ components: 1, styles: 1, variables: 2, images: 1 });
    expect(res.placedComponents).toHaveLength(1);

    const check = await call('use_figma', {
      fileKey: to,
      code: `
        const card = await figma.getNodeByIdAsync(${JSON.stringify(res.ids[0])});
        const inst = card.children.find((c) => c.type === 'INSTANCE');
        const main = await inst.getMainComponentAsync();
        const styled = card.children.find((c) => c.name === 'Styled');
        const style = await figma.getStyleByIdAsync(styled.fillStyleId);
        const varId = card.fills[0].boundVariables.color.id;
        const variable = await figma.variables.getVariableByIdAsync(varId);
        const photo = card.children.find((c) => c.name === 'Photo');
        const placed = await figma.getNodeByIdAsync(${JSON.stringify(res.placedComponents[0])});
        return {
          parent: card.parent.name, x: card.x, y: card.y,
          main: main.name, mainParent: main.parent.type, placed: placed.id === main.id,
          dot: inst.children[0].fills[0].color,
          style: style && style.name, variable: variable && variable.name,
          image: !!figma.getImageByHash(photo.fills[0].imageHash),
        };`,
    });
    expect(check.isError, check.text).toBe(false);
    expect(check.json()).toEqual({
      parent: 'Area',
      x: 20,
      y: 30,
      main: 'Badge',
      mainParent: 'PAGE',
      placed: true,
      dot: { r: 0, g: 1, b: 0 },
      style: 'Brand / Accent',
      variable: 'surface',
      image: true,
    });
  });

  it('puts copies at a given position among the children of an auto layout frame', async () => {
    const { call, from, to, src, dst } = await setup();
    const r = await call('figtional_copy_nodes', {
      fromFileKey: from,
      nodeIds: [src.card],
      toFileKey: to,
      parentId: dst.box,
      index: 0,
    });
    expect(r.isError, r.text).toBe(false);
    const check = await call('use_figma', {
      fileKey: to,
      code: `const box = await figma.getNodeByIdAsync(${JSON.stringify(dst.box)});
        return box.children.map((c) => c.name + ' ' + c.y);`,
    });
    expect(check.json()).toEqual(['Card 0', `First 100`]);
  });

  it('keeps the source position on a page, and a second copy gets its own dependencies', async () => {
    const { call, from, to, src, dst } = await setup();
    const args = { fromFileKey: from, nodeIds: [src.card], toFileKey: to, parentId: dst.page };
    const first = (await call('figtional_copy_nodes', args)).json();
    // These source assets have no library key (they aren't from a library), so nothing identifies
    // them as the ones the first copy brought.
    const second = (await call('figtional_copy_nodes', args)).json();
    expect(second.copied).toEqual(first.copied);
    const check = await call('use_figma', {
      fileKey: to,
      code: `const a = await figma.getNodeByIdAsync(${JSON.stringify(first.ids[0])});
        const b = await figma.getNodeByIdAsync(${JSON.stringify(second.ids[0])});
        const main = async (n) => (await n.children.find((c) => c.type === 'INSTANCE').getMainComponentAsync()).id;
        return [a.x, a.y, (await main(a)) !== (await main(b))];`,
    });
    expect(check.json()).toEqual([300, 200, true]);
  });

  it('refuses an instance as the parent, the same file, and leaves the file unchanged', async () => {
    const { call, from, to, src, dst } = await setup();
    const intoInstance = await call('figtional_copy_nodes', {
      fromFileKey: from,
      nodeIds: [src.card],
      toFileKey: to,
      parentId: dst.instance,
    });
    expect(intoInstance.isError).toBe(true);
    expect(intoInstance.text).toContain("can't go into an instance");
    const same = await call('figtional_copy_nodes', {
      fromFileKey: from,
      nodeIds: [src.card],
      toFileKey: from,
      parentId: '0:1',
    });
    expect(same.isError).toBe(true);
    expect(same.text).toContain('same file');
    const check = await call('use_figma', {
      fileKey: to,
      code: `return figma.currentPage.findAll((n) => n.name === 'Card').length;`,
    });
    expect(check.json()).toBe(0);
  });

  it('is only offered when enabled', async () => {
    const { client } = await connect(new Workspace({ sources: [{ dir }] }), []);
    const tools = (await client.listTools()).tools.map((t) => t.name);
    expect(tools).not.toContain('figtional_copy_nodes');
  });
});
