import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Workspace } from '@figtional/mcp-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { syntheticFig, syntheticMessage } from '../../../test/synthetic.js';
import { createViewerServer } from './index.js';

let dir: string;
let port: number;
let server: ReturnType<typeof createViewerServer>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'figtional-viewer-'));
  writeFileSync(join(dir, 'a.fig'), syntheticFig({ fileName: 'Viewer Test' }));
  writeFileSync(join(dir, 'secret.fig'), syntheticFig());
  writeFileSync(
    join(dir, 'sections.fig'),
    syntheticFig({ fileName: 'Sections', message: sectionsMessage() }),
  );
  server = createViewerServer(
    new Workspace({ sources: [{ file: join(dir, 'a.fig') }, { file: join(dir, 'sections.fig') }] }),
  );
  await new Promise<void>((resolve) => server.listen(0, resolve));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Page 1 of the synthetic file with a section holding a frame, an instance and a nested section. */
function sectionsMessage() {
  const msg = syntheticMessage();
  const g = (localID: number) => ({ sessionID: 2, localID });
  const node = (
    localID: number,
    type: string,
    name: string,
    parent: number,
    position: string,
    x: number,
  ) => ({
    guid: g(localID),
    phase: 'CREATED',
    type,
    name,
    parentIndex: { guid: parent ? g(parent) : { sessionID: 0, localID: 1 }, position },
    visible: true,
    size: { x: 100, y: 100 },
    transform: { m00: 1, m01: 0, m02: x, m10: 0, m11: 1, m12: 0 },
  });
  msg.nodeChanges.push(
    node(1, 'SECTION', 'Section', 0, '$', 1000),
    node(2, 'FRAME', 'In section', 1, '!', 10),
    node(3, 'FRAME', 'In frame', 2, '!', 10),
    node(4, 'SECTION', 'Inner section', 1, '"', 20),
    node(5, 'FRAME', 'In inner section', 4, '!', 10),
    node(6, 'ROUNDED_RECTANGLE', 'Shape', 1, '#', 30),
  );
  return msg;
}

function get(path: string, host = '127.0.0.1') {
  return new Promise<{ status: number; type: string; body: Buffer }>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, headers: { host: `${host}:${port}` } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () =>
        resolve({
          status: res.statusCode!,
          type: String(res.headers['content-type']),
          body: Buffer.concat(chunks),
        }),
      );
    });
    req.on('error', reject);
    req.end();
  });
}
const json = async (path: string) => JSON.parse((await get(path)).body.toString());

describe('viewer server', () => {
  it('binds to loopback only and rejects foreign Host headers', async () => {
    expect((server.address() as AddressInfo).address).toBe('127.0.0.1');
    expect((await get('/api/files', 'evil.example')).status).toBe(403);
  });

  it('serves the client and only configured files', async () => {
    const index = await get('/');
    expect(index.type).toContain('text/html');
    expect(await json('/api/files')).toEqual([
      { key: 'a', file: 'a.fig', name: 'Viewer Test', writable: false },
      { key: 'sections', file: 'sections.fig', name: 'Sections', writable: false },
    ]);
    expect((await get('/api/file?file=secret')).status).toBe(404);
    expect((await get('/../secret.fig')).status).toBe(404);
  });

  it('describes pages, children and nodes', async () => {
    const info = await json('/api/file?file=a');
    expect(info.pages).toEqual([{ id: '0:1', name: 'Page 1', divider: false }]);
    const page = await json('/api/page?file=a&page=0:1');
    expect(page.items.map((i: any) => i.name)).toEqual(['Screen']); // hidden frame skipped
    expect(page.labels).toEqual([
      { id: '1:2', name: 'Screen', type: 'FRAME', frame: { x: 0, y: 0, w: 390, h: 800 } },
    ]);
    const kids = await json('/api/children?file=a&node=1:2');
    expect(kids.map((k: any) => k.name)).toEqual(['Photo', 'Title']);
    const node = await json('/api/node?file=a&node=1-4');
    expect(node).toMatchObject({
      id: '1:4',
      type: 'TEXT',
      path: ['0:1', '1:2'],
      text: { characters: 'Hello' },
    });
  });

  it('names frames on the canvas at the top level and inside sections, not inside frames', async () => {
    const page = await json('/api/page?file=sections&page=0:1');
    expect(page.labels.map((l: any) => l.name)).toEqual([
      'Screen',
      'Section',
      'In section',
      'Inner section',
      'In inner section',
    ]);
    expect(page.labels.find((l: any) => l.name === 'In inner section').frame).toMatchObject({ x: 1030 });
  });

  it('hit-tests: top level by default, deepest with deep=1', async () => {
    expect(await json('/api/hit?file=a&page=0:1&x=30&y=110')).toEqual({ id: '1:4' });
    expect(await json('/api/hit?file=a&page=0:1&x=300&y=700')).toEqual({ id: '1:2' });
    expect(await json('/api/hit?file=a&page=0:1&x=-50&y=-50')).toEqual({ id: null });
  });

  it('renders PNGs and refuses writes', async () => {
    const png = await get('/api/render?file=a&node=1:2&scale=0.5');
    expect(png.type).toBe('image/png');
    expect(png.body.readUInt32BE(16)).toBe(195);
    const post = await new Promise<number>((resolve) => {
      const req = request({ host: '127.0.0.1', port, path: '/api/files', method: 'POST' }, (res) =>
        resolve(res.statusCode!),
      );
      req.end();
    });
    expect(post).toBe(405);
  });
});

describe('file list', () => {
  it('lists files by their path in the folder, apart from the name stored in them', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'figtional-viewer-list-'));
    const root = join(tmp, 'designs');
    // The folder is given through a link, as macOS's temp folder (/var → /private/var) is.
    const link = join(tmp, 'link');
    try {
      mkdirSync(join(root, 'Backups'), { recursive: true });
      symlinkSync(root, link, 'junction');
      writeFileSync(join(root, 'Plan.fig'), syntheticFig({ fileName: 'Plan' }));
      writeFileSync(join(root, 'Backups', 'Plan (old).fig'), syntheticFig({ fileName: 'Plan' }));
      const s = createViewerServer(new Workspace({ sources: [{ dir: link, recursive: true }] }));
      await new Promise<void>((resolve) => s.listen(0, resolve));
      try {
        const res = await fetch(`http://127.0.0.1:${(s.address() as AddressInfo).port}/api/files`);
        const files = (await res.json()) as { file: string; name: string }[];
        expect(files.map((f) => [f.file, f.name]).sort()).toEqual([
          ['Backups/Plan (old).fig', 'Plan'],
          ['Plan.fig', 'Plan'],
        ]);
      } finally {
        s.close();
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
