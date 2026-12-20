import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FigArchive, blankFigFile, encodeCanvas, guidToString, saveFigArchive } from '@figtional/fig-format';
import { FigDocument } from '@figtional/fig-model';
import { renderPng, renderThumbnail } from '@figtional/fig-render';
import { Workspace, runUseFigma } from './index.js';

let dir: string;
let path: string;
let ws: Workspace;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'figtional-render-'));
  path = join(dir, 'R.fig');
  writeFileSync(path, blankFigFile('R'));
  ws = new Workspace({ sources: [{ dir, writable: true }] });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const edit = async (code: string) => {
  const r = await runUseFigma(ws, ws.resolve('r'), code);
  expect(r.ok, r.text).toBe(true);
  return JSON.parse(r.text);
};

describe('rendering edge cases', () => {
  // resvg aborts the whole process (so this test file would crash) on one layer that holds content
  // far outside the canvas together with a nested layer far away from that content.
  it('a clipping frame with a child reaching far outside it and a nested clipping frame', async () => {
    const id = await edit(`
      const f = figma.createFrame(); f.resize(960, 742); f.clipsContent = true;
      const tall = figma.createRectangle(); f.appendChild(tall); tall.resize(50, 1906); tall.x = 340; tall.y = -1806;
      const inner = figma.createFrame(); f.appendChild(inner); inner.resize(24, 24); inner.x = 876; inner.y = 36;
      inner.clipsContent = true;
      const dot = figma.createRectangle(); inner.appendChild(dot); dot.resize(10, 10);
      return f.id;`);
    const doc = FigDocument.fromArchive(FigArchive.open(path));
    const r = renderPng(doc, doc.getNodeById(id)!, { scale: 1 });
    expect([r.width, r.height]).toEqual([960, 742]);
    doc.archive?.close();
  });

  it('a group stored with a NaN size takes its size from its children', async () => {
    const id = await edit(`
      const a = figma.createRectangle(); a.resize(40, 30); a.x = 100; a.y = 50;
      const b = figma.createRectangle(); b.resize(20, 20); b.x = 160; b.y = 90;
      return figma.group([a, b], figma.currentPage).id;`);
    // Figma's exports have groups like this.
    let a = FigArchive.open(path);
    let doc = FigDocument.fromArchive(a);
    const raw = doc.message.nodeChanges.find((n) => guidToString(n.guid) === id)!;
    raw.size = { x: NaN, y: NaN };
    saveFigArchive(a, path, { canvas: encodeCanvas(doc.canvas), backup: false });
    a = FigArchive.open(path);
    doc = FigDocument.fromArchive(a);
    expect(doc.getNodeById(id)!.absoluteBoundingBox).toEqual({ x: 100, y: 50, width: 80, height: 60 });
    expect(renderThumbnail(doc).clientMeta.render_coordinates).toEqual({
      x: 100,
      y: 50,
      width: 80,
      height: 60,
    });
    a.close();
  });
});
