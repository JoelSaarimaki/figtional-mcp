import { FigArchive } from '@figtional/fig-format';
import { describe, expect, it } from 'vitest';
import { syntheticFig } from '../../../test/synthetic.js';
import { FigDocument } from './index.js';

const g = (sessionID: number, localID: number) => ({ sessionID, localID });
const parent = (s: number, l: number, position: string) => ({ guid: g(s, l), position });
const at = (x: number, y: number) => ({ m00: 1, m01: 0, m02: x, m10: 0, m11: 1, m12: y });

/**
 * An icon component drawn at 1000×1000, used at 12×12 inside a "Row" component (whose instance
 * carries Figma's derived size for the icon's vector), and an instance of Row on the page whose
 * own derived entry for that vector holds only fillGeometry, as Figma writes it.
 */
function nestedDoc() {
  const doc = FigDocument.fromArchive(FigArchive.fromBytes(syntheticFig()));
  doc.message.nodeChanges.push(
    {
      guid: g(2, 1),
      phase: 'CREATED',
      type: 'SYMBOL',
      name: 'icon',
      parentIndex: parent(0, 2, '!'),
      size: { x: 1000, y: 1000 },
      transform: at(0, 0),
    },
    {
      guid: g(2, 2),
      phase: 'CREATED',
      type: 'VECTOR',
      name: 'Vector',
      parentIndex: parent(2, 1, '!'),
      size: { x: 1000, y: 886 },
      transform: at(0, 57),
    },
    {
      guid: g(5, 1),
      phase: 'CREATED',
      type: 'SYMBOL',
      name: 'Row',
      parentIndex: parent(0, 1, '$'),
      size: { x: 140, y: 24 },
      transform: at(600, 0),
    },
    {
      guid: g(5, 2),
      phase: 'CREATED',
      type: 'INSTANCE',
      name: 'icon',
      parentIndex: parent(5, 1, '!'),
      size: { x: 12, y: 12 },
      transform: at(13, 6),
      symbolData: { symbolID: g(2, 1), symbolOverrides: [] },
      derivedSymbolData: [
        { guidPath: { guids: [g(2, 2)] }, size: { x: 12, y: 10.6 }, transform: at(0, 0.7), fillGeometry: [] },
      ],
    },
    {
      guid: g(6, 1),
      phase: 'CREATED',
      type: 'INSTANCE',
      name: 'Row',
      parentIndex: parent(0, 1, '%'),
      size: { x: 140, y: 24 },
      transform: at(800, 0),
      symbolData: { symbolID: g(5, 1), symbolOverrides: [] },
      derivedSymbolData: [{ guidPath: { guids: [g(5, 2), g(2, 2)] }, fillGeometry: [] }],
    },
  );
  doc.reindex();
  return doc;
}

describe('derived data of nested instances', () => {
  it('keeps the nested instance size when the outer entry holds only some fields', () => {
    const vec = nestedDoc().getNodeById('I6:1;5:2;2:2')!;
    expect(vec.width).toBe(12);
    expect(vec.height).toBeCloseTo(10.6);
    expect(vec.relativeTransform.m12).toBeCloseTo(0.7);
  });
});
