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

describe('nested instances changed by an enclosing instance', () => {
  it('places the content of a resized nested instance again', () => {
    const doc = nestedDoc();
    doc.nodes.get('2:2')!.horizontalConstraint = 'SCALE';
    doc.nodes.get('2:2')!.verticalConstraint = 'SCALE';
    // The Row instance makes the icon 24×24; Figma stored no layout for the icon's content.
    doc.nodes.get('6:1')!.derivedSymbolData = [{ guidPath: { guids: [g(5, 2)] }, size: { x: 24, y: 24 } }];
    doc.reindex();
    const vec = doc.getNodeById('I6:1;5:2;2:2')!;
    expect(vec.width).toBeCloseTo(24);
    expect(vec.height).toBeCloseTo(886 * 0.024);
  });

  it('lays out the content of a resized auto-layout nested instance where Figma stored only sizes', () => {
    // "Link": an auto-layout row of an icon and a text. "Legend" uses it with the icon hidden (its
    // own derived layout puts the text at 0). An instance of Legend makes the text longer; Figma
    // stores the Link's new size and the text's size, but no position for the text.
    const doc = FigDocument.fromArchive(FigArchive.fromBytes(syntheticFig()));
    doc.message.nodeChanges.push(
      {
        guid: g(2, 1),
        phase: 'CREATED',
        type: 'SYMBOL',
        name: 'Link',
        parentIndex: parent(0, 2, '!'),
        size: { x: 61, y: 16 },
        transform: at(0, 0),
        stackMode: 'HORIZONTAL',
        stackSpacing: 5,
        stackCounterSizing: 'RESIZE_TO_FIT',
      },
      {
        guid: g(2, 2),
        phase: 'CREATED',
        type: 'ROUNDED_RECTANGLE',
        name: 'icon',
        parentIndex: parent(2, 1, '!'),
        size: { x: 16, y: 16 },
        transform: at(0, 0),
      },
      {
        guid: g(2, 3),
        phase: 'CREATED',
        type: 'TEXT',
        name: 'label',
        parentIndex: parent(2, 1, '"'),
        size: { x: 40, y: 15 },
        transform: at(21, 0),
        textData: { characters: 'Link' },
      },
      {
        guid: g(5, 1),
        phase: 'CREATED',
        type: 'SYMBOL',
        name: 'Legend',
        parentIndex: parent(0, 1, '$'),
        size: { x: 200, y: 16 },
        transform: at(600, 0),
      },
      {
        guid: g(5, 2),
        phase: 'CREATED',
        type: 'INSTANCE',
        name: 'Link',
        parentIndex: parent(5, 1, '!'),
        size: { x: 40, y: 15 },
        transform: at(0, 0),
        stackMode: 'HORIZONTAL',
        stackSpacing: 5,
        stackCounterSizing: 'RESIZE_TO_FIT',
        symbolData: {
          symbolID: g(2, 1),
          symbolOverrides: [{ guidPath: { guids: [g(2, 2)] }, visible: false }],
        },
        derivedSymbolData: [{ guidPath: { guids: [g(2, 3)] }, size: { x: 40, y: 15 }, transform: at(0, 0) }],
      },
      {
        guid: g(6, 1),
        phase: 'CREATED',
        type: 'INSTANCE',
        name: 'Legend',
        parentIndex: parent(0, 1, '%'),
        size: { x: 200, y: 16 },
        transform: at(800, 0),
        symbolData: {
          symbolID: g(5, 1),
          symbolOverrides: [
            { guidPath: { guids: [g(5, 2), g(2, 3)] }, textData: { characters: 'A longer link' } },
          ],
        },
        derivedSymbolData: [
          { guidPath: { guids: [g(5, 2)] }, size: { x: 87, y: 15 }, transform: at(0, 0) },
          { guidPath: { guids: [g(5, 2), g(2, 3)] }, size: { x: 87, y: 15 } },
        ],
      },
    );
    doc.reindex();
    const text = doc.getNodeById('I6:1;5:2;2:3')!;
    expect(text.width).toBe(87);
    expect(text.relativeTransform.m02).toBe(0); // not 21: the hidden icon takes no space
    // A visible icon pushes the text along as before.
    doc.nodes.get('5:2')!.symbolData.symbolOverrides = [];
    doc.reindex();
    expect(doc.getNodeById('I6:1;5:2;2:3')!.relativeTransform.m02).toBe(21);
  });

  it("drops a nested instance's text layout when the enclosing instance changes the text", () => {
    const doc = FigDocument.fromArchive(FigArchive.fromBytes(syntheticFig()));
    const layout = { glyphs: [], baselines: [] };
    doc.message.nodeChanges.push(
      {
        guid: g(2, 1),
        phase: 'CREATED',
        type: 'SYMBOL',
        name: 'Label',
        parentIndex: parent(0, 2, '!'),
        size: { x: 40, y: 20 },
        transform: at(0, 0),
      },
      {
        guid: g(2, 2),
        phase: 'CREATED',
        type: 'TEXT',
        name: 'value',
        parentIndex: parent(2, 1, '!'),
        size: { x: 40, y: 20 },
        transform: at(0, 0),
        textData: { characters: '50.0' },
      },
      {
        guid: g(5, 1),
        phase: 'CREATED',
        type: 'SYMBOL',
        name: 'Bar',
        parentIndex: parent(0, 1, '$'),
        size: { x: 40, y: 20 },
        transform: at(600, 0),
      },
      {
        guid: g(5, 2),
        phase: 'CREATED',
        type: 'INSTANCE',
        name: 'Label',
        parentIndex: parent(5, 1, '!'),
        size: { x: 40, y: 20 },
        transform: at(0, 0),
        symbolData: { symbolID: g(2, 1), symbolOverrides: [] },
        derivedSymbolData: [{ guidPath: { guids: [g(2, 2)] }, derivedTextData: layout }],
      },
      {
        guid: g(6, 1),
        phase: 'CREATED',
        type: 'INSTANCE',
        name: 'Bar',
        parentIndex: parent(0, 1, '%'),
        size: { x: 40, y: 20 },
        transform: at(800, 0),
        symbolData: {
          symbolID: g(5, 1),
          symbolOverrides: [{ guidPath: { guids: [g(5, 2), g(2, 2)] }, textData: { characters: '62' } }],
        },
      },
    );
    doc.reindex();
    const text = doc.getNodeById('I6:1;5:2;2:2')!;
    expect(text.data.textData.characters).toBe('62');
    expect(text.data.derivedTextData).toBeUndefined();
    // Without the override the nested instance's own layout still holds.
    expect(doc.getNodeById('I5:2;2:2')!.data.derivedTextData).toBe(layout);
  });

  it("drops the component's outlines of a layer resized by an override without new ones", () => {
    const doc = nestedDoc();
    const row = doc.message.nodeChanges.find((n) => n.name === 'Row' && n.type === 'INSTANCE')!;
    const icon = doc.message.nodeChanges.find((n) => n.guid.sessionID === 5 && n.guid.localID === 2)!;
    icon.fillGeometry = [{ windingRule: 'NONZERO', commandsBlob: 0 }];
    row.symbolData.symbolOverrides = [{ guidPath: { guids: [g(5, 2)] }, size: { x: 32, y: 32 } }];
    doc.reindex();
    const resized = doc.getNodeById('I6:1;5:2')!;
    expect(resized.width).toBe(32);
    expect(resized.data.fillGeometry).toBeUndefined(); // the 12×12 outline would clip its content
    // With Figma's outlines for the new size, those are used.
    row.derivedSymbolData = [
      { guidPath: { guids: [g(5, 2)] }, fillGeometry: [{ windingRule: 'NONZERO', commandsBlob: 1 }] },
    ];
    doc.reindex();
    expect(doc.getNodeById('I6:1;5:2')!.data.fillGeometry[0].commandsBlob).toBe(1);
  });
});
