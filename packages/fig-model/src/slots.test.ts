import { FigArchive } from '@figtional/fig-format';
import { describe, expect, it } from 'vitest';
import { syntheticFig } from '../../../test/synthetic.js';
import { EditSession, FigDocument, assignmentValue } from './index.js';

const g = (sessionID: number, localID: number) => ({ sessionID, localID });
const parent = (s: number, l: number, position: string) => ({ guid: g(s, l), position });
const at = (x: number, y: number) => ({ m00: 1, m01: 0, m02: x, m10: 0, m11: 1, m12: y });
const SLOT_DEF = g(9, 1);
const VISIBLE_DEF = g(9, 2);

/**
 * A component with a slot frame (default content: "Default") and a layer whose visibility is a
 * boolean property, plus an instance that fills the slot and hides the layer. The instance's
 * assignments use the newer form seen in 2026 exports: `value: {}` with the value in `varValue`.
 */
function slotDoc() {
  const doc = FigDocument.fromArchive(FigArchive.fromBytes(syntheticFig()));
  doc.message.nodeChanges.push(
    {
      guid: g(2, 1),
      phase: 'CREATED',
      type: 'SYMBOL',
      name: 'Card',
      parentIndex: parent(0, 1, '$'),
      size: { x: 100, y: 100 },
      transform: at(600, 0),
    },
    {
      guid: g(2, 2),
      phase: 'CREATED',
      type: 'FRAME',
      name: 'Slot',
      parentIndex: parent(2, 1, '!'),
      size: { x: 100, y: 50 },
      transform: at(0, 0),
      componentPropRefs: [{ defID: SLOT_DEF, componentPropNodeField: 'SLOT_CONTENT_ID' }],
      parameterConsumptionMap: {
        entries: [
          {
            variableData: {
              value: { propRefValue: { defId: SLOT_DEF } },
              dataType: 'PROP_REF',
              resolvedDataType: 'SLOT_CONTENT_ID',
            },
            variableField: 'SLOT_CONTENT_ID',
          },
        ],
      },
    },
    {
      guid: g(2, 3),
      phase: 'CREATED',
      type: 'ROUNDED_RECTANGLE',
      name: 'Default',
      parentIndex: parent(2, 2, '!'),
      size: { x: 10, y: 10 },
      transform: at(0, 0),
    },
    {
      guid: g(2, 4),
      phase: 'CREATED',
      type: 'ROUNDED_RECTANGLE',
      name: 'Marker',
      parentIndex: parent(2, 1, '"'),
      size: { x: 10, y: 10 },
      transform: at(0, 60),
      componentPropRefs: [{ defID: VISIBLE_DEF, componentPropNodeField: 'VISIBLE' }],
    },
    // Slot content lives on the internal page.
    {
      guid: g(3, 1),
      phase: 'CREATED',
      type: 'FRAME',
      name: 'Slot',
      isSlotContent: true,
      parentIndex: parent(0, 2, '!'),
      size: { x: 100, y: 50 },
      transform: at(0, 0),
    },
    {
      guid: g(3, 2),
      phase: 'CREATED',
      type: 'ROUNDED_RECTANGLE',
      name: 'Filled',
      parentIndex: parent(3, 1, '!'),
      size: { x: 40, y: 20 },
      transform: at(5, 7),
    },
    {
      guid: g(4, 1),
      phase: 'CREATED',
      type: 'INSTANCE',
      name: 'Card',
      parentIndex: parent(0, 1, '%'),
      size: { x: 100, y: 100 },
      transform: at(800, 0),
      symbolData: { symbolID: g(2, 1), symbolOverrides: [] },
      componentPropAssignments: [
        {
          defID: SLOT_DEF,
          value: {},
          varValue: {
            value: { slotContentIdValue: { guid: g(3, 1) } },
            dataType: 'SLOT_CONTENT_ID',
            resolvedDataType: 'SLOT_CONTENT_ID',
          },
        },
        {
          defID: VISIBLE_DEF,
          value: {},
          varValue: { value: { boolValue: false }, dataType: 'BOOLEAN', resolvedDataType: 'BOOLEAN' },
        },
      ],
    },
  );
  doc.reindex();
  return doc;
}

describe('component property assignments', () => {
  it('reads the value from varValue when value is empty', () => {
    expect(assignmentValue({ value: { boolValue: true } })).toEqual({ boolValue: true });
    expect(assignmentValue({ value: {}, varValue: { value: { boolValue: false } } })).toEqual({
      boolValue: false,
    });
    expect(
      assignmentValue({ value: {}, varValue: { value: { slotContentIdValue: { guid: g(3, 1) } } } }),
    ).toEqual({
      slotContentId: g(3, 1),
    });
  });

  it('applies a boolean given only in varValue', () => {
    const marker = slotDoc().getNodeById('I4:1;2:4')!;
    expect(marker.visible).toBe(false);
  });
});

describe('slots', () => {
  it('shows the assigned slot content inside the instance', () => {
    const doc = slotDoc();
    const slot = doc.getNodeById('I4:1;2:2')!;
    expect(slot.children.map((c) => c.name)).toEqual(['Filled']);
    const filled = slot.children[0]!;
    expect(filled.parent).toBe(slot);
    expect(filled.absoluteBoundingBox).toMatchObject({ x: 805, y: 7, width: 40, height: 20 });
  });

  it('keeps the default content in the component itself', () => {
    const doc = slotDoc();
    expect(doc.getNodeById('2:2')!.children.map((c) => c.name)).toEqual(['Default']);
    expect(doc.getNodeById('2:4')!.visible).toBe(true);
  });

  it('keeps the stored slot content where it is', () => {
    const doc = slotDoc();
    expect(doc.getNodeById('I4:1;2:2')!.children).toHaveLength(1); // expand the instance first
    expect(doc.getNodeById('3:2')!.parent!.id).toBe('3:1');
  });
});

describe('cloning an instance with slot content', () => {
  it('gives the copy its own slot content', () => {
    const doc = slotDoc();
    const session = new EditSession(doc);
    const copy = session.clone('4:1');
    const ref = copy.componentPropAssignments![0]!.varValue.value.slotContentIdValue.guid;
    expect(ref).not.toEqual(g(3, 1));
    const content = doc.getNodeById(`${ref.sessionID}:${ref.localID}`)!;
    expect(content.parent!.id).toBe('0:2');
    expect(content.children.map((c) => c.name)).toEqual(['Filled']);
    expect(content.children[0]!.id).not.toBe('3:2');
    // The original keeps its content.
    expect(
      doc.getNodeById('4:1')!.data.componentPropAssignments[0].varValue.value.slotContentIdValue.guid,
    ).toEqual(g(3, 1));
    const id = `${copy.guid.sessionID}:${copy.guid.localID}`;
    expect(doc.getNodeById(`I${id};2:2`)!.children[0]!.id).toBe(content.children[0]!.id);
  });
});
