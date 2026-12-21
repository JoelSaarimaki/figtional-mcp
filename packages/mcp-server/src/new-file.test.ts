import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FigArchive, blankFigFile } from '@figtional/fig-format';
import { FigDocument } from '@figtional/fig-model';
import { Workspace, createServer } from './index.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'figtional-new-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function connect(ws: Workspace) {
  const server = createServer(ws);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(b);
  return async (name: string, args: Record<string, unknown> = {}) => {
    const r: any = await client.callTool({ name, arguments: args });
    const t = r.content?.[0]?.text as string;
    return { isError: r.isError === true, text: t, json: () => JSON.parse(t) };
  };
}

const create = { planKey: 'figtional::local', editorType: 'design' };
const open = (path: string) => FigArchive.open(path);

describe('blankFigFile', () => {
  it('is an empty design file with one page', () => {
    const a = FigArchive.fromBytes(blankFigFile('Fresh'));
    const doc = FigDocument.fromArchive(a);
    expect(doc.pages.map((p) => p.name)).toEqual(['Page 1']);
    expect(doc.pages[0]!.children).toEqual([]);
    expect(a.meta().file_name).toBe('Fresh');
    expect(doc.canvas.schema.definitions.length).toBeGreaterThan(600);
  });
});

describe('create_new_file', () => {
  it('creates a design file that the other tools can use at once', async () => {
    const call = await connect(new Workspace({ sources: [{ dir, writable: true }] }));
    const r = await call('create_new_file', { ...create, fileName: 'Test cases' });
    expect(r.isError).toBe(false);
    const { file_key, file_url } = r.json();
    expect(file_key).toBe('test-cases');
    expect(file_url).toContain('/design/test-cases/');
    expect(readdirSync(dir)).toEqual(['Test cases.fig']);
    const edit = await call('use_figma', {
      fileKey: file_key,
      code: `const r = figma.createRectangle(); r.resize(100, 50); r.x = 10; r.y = 20; return r.id;`,
    });
    expect(edit.isError).toBe(false);
    expect((await call('get_metadata', { fileKey: file_key, nodeId: edit.json() })).text).toContain(
      'rectangle',
    );
    // A taken name gets a number, and nothing is replaced.
    expect((await call('create_new_file', { ...create, fileName: 'Test cases' })).json().file_key).toBe(
      'test-cases-2',
    );
    expect(
      readdirSync(dir)
        .filter((f) => f.endsWith('.fig'))
        .sort(),
    ).toEqual(['Test cases (2).fig', 'Test cases.fig']);
  });

  it('refuses what Figtional or the session cannot do', async () => {
    const readOnly = await connect(new Workspace({ sources: [{ dir }] }));
    expect((await readOnly('create_new_file', { ...create, fileName: 'X' })).text).toMatch(
      /No writable folder/,
    );
    const call = await connect(new Workspace({ sources: [{ dir, writable: true }] }));
    expect((await call('create_new_file', { ...create, planKey: 'team::1', fileName: 'X' })).text).toMatch(
      /Unknown planKey/,
    );
    expect((await call('create_new_file', { ...create, editorType: 'figjam', fileName: 'X' })).text).toMatch(
      /^NotSupportedInFigtional: creating FigJam files/,
    );
    expect(readdirSync(dir)).toEqual([]);
  });

  it('needs projectId to choose between writable folders', async () => {
    const a = join(dir, 'a');
    const b = join(dir, 'b');
    mkdirSync(a);
    mkdirSync(b);
    const call = await connect(
      new Workspace({
        sources: [
          { dir: a, writable: true },
          { dir: b, writable: true },
        ],
      }),
    );
    expect((await call('create_new_file', { ...create, fileName: 'X' })).text).toMatch(
      /several writable folders/,
    );
    expect((await call('create_new_file', { ...create, fileName: 'X', projectId: 'b' })).isError).toBe(false);
    expect(readdirSync(b)).toEqual(['X.fig']);
  });
});

describe('thumbnails', () => {
  const setup = async () => {
    const call = await connect(new Workspace({ sources: [{ dir, writable: true }] }));
    const key = (await call('create_new_file', { ...create, fileName: 'Thumbs' })).json().file_key;
    return { call, key, path: join(dir, 'Thumbs.fig') };
  };

  it('a new file has an (empty) thumbnail', async () => {
    const { path } = await setup();
    const a = open(path);
    expect(a.thumbnail()?.length).toBeGreaterThan(0);
    expect(a.meta().client_meta?.thumbnail_size).toBeDefined();
    a.close();
  });

  it('follows edits of the first page only', async () => {
    const { call, key, path } = await setup();
    await call('use_figma', {
      fileKey: key,
      code: `const r = figma.createRectangle(); r.resize(300, 100); r.x = 10; r.y = 20;
             const p = figma.createPage(); p.name = 'Second';
             // Switching pages lays out the edits so far; the first page must still count as changed.
             await figma.setCurrentPageAsync(p);
             const q = figma.createRectangle(); q.resize(200, 200);
             q.fills = [{ type: 'SOLID', color: { r: 0.9, g: 0.2, b: 0.2 } }]; return r.id;`,
    });
    let a = open(path);
    expect(a.meta().client_meta?.render_coordinates).toEqual({ x: 10, y: 20, width: 300, height: 100 });
    expect(a.meta().client_meta?.thumbnail_size).toEqual({ width: 400, height: 133 });
    const before = a.thumbnail();
    a.close();
    await call('use_figma', {
      fileKey: key,
      code: `const p = figma.root.children.find((p) => p.name === 'Second');
             await figma.setCurrentPageAsync(p);
             const r = figma.createRectangle(); r.x = 5000; return r.id;`,
    });
    a = open(path);
    expect(a.meta().client_meta?.render_coordinates).toEqual({ x: 10, y: 20, width: 300, height: 100 });
    expect(a.thumbnail()).toEqual(before);
    a.close();
  });
});

describe('stored text layout', () => {
  it('new text and text overrides in instances get glyphs, as Figma stores them', async () => {
    const call = await connect(new Workspace({ sources: [{ dir, writable: true }] }));
    const key = (await call('create_new_file', { ...create, fileName: 'Text' })).json().file_key;
    const r = await call('use_figma', {
      fileKey: key,
      code: `await figma.loadFontAsync({ family: 'Inter', style: 'Regular' });
        const t = figma.createText(); t.characters = 'Hello world'; t.fontSize = 20;
        const c = figma.createComponent(); c.layoutMode = 'HORIZONTAL';
        const label = figma.createText(); label.characters = 'ab'; c.appendChild(label);
        const i = c.createInstance(); i.x = 300;
        i.findOne((n) => n.type === 'TEXT').characters = 'A longer label';
        return { t: t.id, i: i.id };`,
    });
    expect(r.isError, r.text).toBe(false);
    const ids = r.json();
    const a = open(join(dir, 'Text.fig'));
    const doc = FigDocument.fromArchive(a);
    const t = doc.getNodeById(ids.t)!.data;
    const d = t.derivedTextData;
    // "Hello world": 10 glyphs (the space has no outline), on one baseline.
    expect(d.glyphs.map((g: any) => g.firstCharacter)).toEqual([0, 1, 2, 3, 4, 6, 7, 8, 9, 10]);
    expect(d.glyphs.every((g: any) => doc.message.blobs![g.commandsBlob]?.bytes.length > 0)).toBe(true);
    expect(d.baselines).toHaveLength(1);
    expect(d.layoutSize).toEqual({ x: t.size.x, y: t.size.y });
    expect(d.fontMetaData[0].key).toEqual({ family: 'Inter', style: 'Regular', postscript: '' });
    expect(d.fontMetaData[0].fontDigest).toHaveLength(20);
    // The two "l"s share one outline.
    expect(d.glyphs[2].commandsBlob).toBe(d.glyphs[3].commandsBlob);
    const inst = doc.getNodeById(ids.i)!;
    const derived = (inst.data.derivedSymbolData ?? []).filter((e: any) => e.derivedTextData);
    expect(derived).toHaveLength(1);
    expect(derived[0].derivedTextData.glyphs).toHaveLength(12);
    a.close();
  });

  it('lays text in instances out at the size layout gave it in the same call', async () => {
    const call = await connect(new Workspace({ sources: [{ dir, writable: true }] }));
    const key = (await call('create_new_file', { ...create, fileName: 'Centred' })).json().file_key;
    const r = await call('use_figma', {
      fileKey: key,
      code: `await figma.loadFontAsync({ family: 'Inter', style: 'Regular' });
        const c = figma.createComponent(); c.layoutMode = 'HORIZONTAL';
        const label = figma.createText(); label.characters = 'A rather long default label';
        label.textAlignHorizontal = 'CENTER'; c.appendChild(label);
        const i = c.createInstance(); i.x = 400;
        i.findOne((n) => n.type === 'TEXT').characters = 'Short';
        return i.id;`,
    });
    expect(r.isError, r.text).toBe(false);
    const a = open(join(dir, 'Centred.fig'));
    const inst = FigDocument.fromArchive(a).getNodeById(r.json())!;
    const entry = (inst.data.derivedSymbolData ?? []).find((e: any) => e.derivedTextData);
    a.close();
    const d = entry.derivedTextData;
    // Laid out in the hugging 'Short' box, not centred in the default label's wider box.
    expect(d.layoutSize.x).toBeCloseTo(entry.size.x, 3);
    expect(d.glyphs[0].position.x).toBeLessThan(2);
  });
});
