import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FigArchive, encodeCanvas, saveFigArchive } from '@figtional/fig-format';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { syntheticFig } from '../../../test/synthetic.js';
import { Workspace, runUseFigma } from './index.js';

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'figtional-libvars-'));
  file = join(dir, 'a.fig');
  writeFileSync(file, syntheticFig());
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const run = async (code: string) => {
  const w = new Workspace({ sources: [{ file, writable: true }] });
  const r = await runUseFigma(w, w.resolve('a'), code);
  return { ...r, json: () => JSON.parse(r.text) };
};

/** Turns the file's variables into library copies, as Figma embeds variables used from a library. */
function makeLibrary(): void {
  const a = FigArchive.open(file);
  const c = a.decodeCanvas();
  for (const n of c.message.nodeChanges as any[]) {
    if (n.type !== 'VARIABLE') continue;
    n.key = 'k' + n.guid.localID;
    n.version = '24:' + n.guid.localID;
    n.sourceLibraryKey = 'lib';
  }
  saveFigArchive(a, file, { canvas: encodeCanvas(c) });
}

describe('library variables', () => {
  it('are referenced by key and version, as Figma writes them', async () => {
    let r = await run(`
      const c = figma.variables.createVariableCollection('Lib');
      const color = figma.variables.createVariable('grey', c, 'COLOR');
      color.setValueForMode(c.modes[0].modeId, { r: 0.5, g: 0.5, b: 0.5 });
      const gap = figma.variables.createVariable('gap', c, 'FLOAT');
      gap.setValueForMode(c.modes[0].modeId, 8);
      return { color: color.id, gap: gap.id };
    `);
    expect(r.ok, r.text).toBe(true);
    const ids = r.json();
    makeLibrary();
    r = await run(`
      const color = await figma.variables.getVariableByIdAsync('${ids.color}');
      const gap = await figma.variables.getVariableByIdAsync('${ids.gap}');
      const f = figma.createAutoLayout();
      f.fills = [figma.variables.setBoundVariableForPaint({ type: 'SOLID', color: { r: 0, g: 0, b: 0 } }, 'color', color)];
      f.setBoundVariable('itemSpacing', gap);
      return f.id;
    `);
    expect(r.ok, r.text).toBe(true);
    const nodes = FigArchive.open(file).decodeCanvas().message.nodeChanges as any[];
    const frame = nodes.find((n) => `${n.guid.sessionID}:${n.guid.localID}` === r.json());
    const colorVar = nodes.find((n) => n.type === 'VARIABLE' && n.name === 'grey');
    const gapVar = nodes.find((n) => n.type === 'VARIABLE' && n.name === 'gap');
    expect(frame.fillPaints[0].colorVar.value.alias).toEqual({
      assetRef: { key: colorVar.key, version: colorVar.version },
    });
    expect(frame.variableConsumptionMap.entries[0].variableData.value.alias).toEqual({
      assetRef: { key: gapVar.key, version: gapVar.version },
    });
  });
});
