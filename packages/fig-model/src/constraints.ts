/**
 * Constraints: where a child of a resized (non-auto-layout) frame ends up, the way Figma's
 * resize() and its layout engine place it. The field values are those of the .fig file
 * (`horizontalConstraint` / `verticalConstraint`, enum ConstraintType: MIN, CENTER, MAX, STRETCH,
 * SCALE, FIXED_MIN, FIXED_MAX; a missing field is MIN). FIXED_MIN / FIXED_MAX are assumed to act
 * as MIN / MAX (not seen in the reference files).
 */
import type { NodeChange } from '@figtional/fig-format';
import { isGroupData } from './document.js';
import { placeInBox, stackProps } from './layout.js';
import { IDENTITY, transformedBounds } from './matrix.js';

export type Constraint = 'MIN' | 'MAX' | 'CENTER' | 'STRETCH' | 'SCALE';

/** New position and length of a child along one axis when its parent goes from `from` to `to`. */
export function constrainAxis(
  constraint: string | undefined,
  pos: number,
  len: number,
  from: number,
  to: number,
): { pos: number; len: number } {
  const delta = to - from;
  switch (constraint) {
    case 'MAX':
    case 'FIXED_MAX':
      return { pos: pos + delta, len };
    case 'CENTER':
      return { pos: pos + delta / 2, len };
    case 'STRETCH':
      return { pos, len: Math.max(0, len + delta) };
    case 'SCALE': {
      const k = from > 0 ? to / from : 1;
      return { pos: pos * k, len: len * k };
    }
    default:
      return { pos, len };
  }
}

/** A child's new translation (m02, m12) and size. */
export interface ChildGeometry {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Geometry of `child` (stored position and size) after its parent is resized from `from` to `to`.
 * Constraints act on the child's bounding box, so a rotated child keeps its rotation. Children of
 * groups and boolean operations scale with them (Figma treats them as SCALE). Flow children of an
 * auto-layout parent return undefined: auto layout places them. With `keepSize` (a size set by an
 * override) only the position follows. A group has no constraints of its own in Figma: given its
 * children (`groupChildren`), it takes the bounds of its children placed by their constraints.
 */
export function constrainChild(
  parent: NodeChange,
  child: NodeChange,
  from: { x: number; y: number },
  to: { x: number; y: number },
  keepSize?: { x: number; y: number },
  groupChildren?: NodeChange[],
): ChildGeometry | undefined {
  if (stackProps(parent) && child.stackPositioning !== 'ABSOLUTE') return undefined;
  const scales = parent.type === 'BOOLEAN_OPERATION' || isGroupData(parent);
  if (!scales && !keepSize && groupChildren?.length && isGroupData(child)) {
    const g = groupBounds(child, groupChildren, from, to);
    if (g) return g;
  }
  const t = child.transform ?? IDENTITY;
  const w = child.size?.x ?? 0;
  const h = child.size?.y ?? 0;
  const b = transformedBounds(t, w, h);
  const hx = constrainAxis(scales ? 'SCALE' : child.horizontalConstraint, b.x, b.width, from.x, to.x);
  const vy = constrainAxis(scales ? 'SCALE' : child.verticalConstraint, b.y, b.height, from.y, to.y);
  if (keepSize) {
    // The constraint places the box's top-left corner; the size stays the override's.
    const kb = transformedBounds({ ...t, m02: 0, m12: 0 }, keepSize.x, keepSize.y);
    return { x: hx.pos - kb.x, y: vy.pos - kb.y, w: keepSize.x, h: keepSize.y };
  }
  const g = placeInBox(t, w, h, { x: hx.pos, y: vy.pos, w: hx.len, h: vy.len });
  // Lines have no height.
  return { x: g.transform.m02, y: g.transform.m12, w: g.size.x, h: child.type === 'LINE' ? 0 : g.size.y };
}

/**
 * Bounds (in the parent's coordinates) of an unrotated group's visible children, each placed by
 * its own constraints for the parent's resize. Undefined for a rotated or flipped group.
 */
function groupBounds(
  group: NodeChange,
  children: NodeChange[],
  from: { x: number; y: number },
  to: { x: number; y: number },
): ChildGeometry | undefined {
  const t = group.transform ?? IDENTITY;
  if (Math.abs(t.m01) > 1e-9 || Math.abs(t.m10) > 1e-9 || t.m00 <= 0 || t.m11 <= 0) return undefined;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const c of children) {
    if (c.visible === false) continue;
    const b = transformedBounds(c.transform ?? IDENTITY, c.size?.x ?? 0, c.size?.y ?? 0);
    const bx = t.m02 + b.x * t.m00;
    const by = t.m12 + b.y * t.m11;
    const hx = constrainAxis(c.horizontalConstraint, bx, b.width * t.m00, from.x, to.x);
    const vy = constrainAxis(c.verticalConstraint, by, b.height * t.m11, from.y, to.y);
    x0 = Math.min(x0, hx.pos);
    y0 = Math.min(y0, vy.pos);
    x1 = Math.max(x1, hx.pos + hx.len);
    y1 = Math.max(y1, vy.pos + vy.len);
  }
  if (x0 === Infinity) return undefined;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** True when the sizes differ by more than rounding noise. */
export function sizeChanged(a: { x: number; y: number }, b: { x: number; y: number }): boolean {
  return Math.abs(a.x - b.x) > 1e-6 || Math.abs(a.y - b.y) > 1e-6;
}
