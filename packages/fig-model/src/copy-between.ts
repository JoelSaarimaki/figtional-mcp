/**
 * Copying layers from one file into another, with what they depend on: the components their
 * instances use (with the whole component set), styles, variables and their collections, images
 * and stored outlines (blobs).
 *
 * - Copied layers get new guids in the target's edit session.
 * - A dependency the target already has (same `key`, which library assets carry) is reused instead
 *   of copied.
 * - Dependencies that live on the source's internal page (library components, styles, variables)
 *   go to the target's internal page, as Figma stores them. Main components that are local to the
 *   source file (on one of its pages) are placed on the target page, right of its content, since
 *   instances of them need a main component in the file.
 * - Inside copied components, every layer keeps its old override id (`overrideKey`), so instance
 *   overrides (stored by guid path) still point at the right layers. Library components already
 *   carry these keys.
 * - References to layers that weren't copied (for example a prototype connection to another frame)
 *   are cleared.
 */
import { type GUID, type NodeChange, guidToString, isNullGuid } from '@figtional/fig-format';
import { type FigDocument, type SceneNode, isInternalPage } from './document.js';
import type { EditSession } from './edit.js';
import { multiply } from './matrix.js';

export interface CopyBetweenOptions {
  /** Where to put the copies: a page, frame, group, section or component of the target. */
  parentId: string;
  /**
   * Top-left of the copied layers (taken together), relative to the parent. Ignored where the
   * parent's auto layout places them. Default: on a page, where they are on the source page; in a
   * frame or section, where they are in their source parent (or its top-left corner for layers
   * that were directly on a page).
   */
  x?: number;
  y?: number;
  /** Position among the parent's children (0 = bottom of the layer list; in auto layout, first). Default: on top / last. */
  index?: number;
}

export interface CopyBetweenResult {
  /** Ids (in the target) of the copied layers, in the order given. */
  ids: string[];
  /** Dependencies copied into the target, by kind. */
  copied: { components: number; styles: number; variables: number; images: number };
  /** Dependencies the target already had (same key) and that the copies now use. */
  reused: number;
  /** Ids of local main components (or component sets) placed on the target page. */
  placedComponents: string[];
  /** References to layers that weren't copied (cleared). */
  clearedReferences: number;
}

const NULL_GUID: GUID = { sessionID: 0xffffffff, localID: 0xffffffff };

type RefKind = 'symbol' | 'style' | 'variable' | 'variableSet' | 'slot' | 'node';

/**
 * What a field refers to, by its name (and its parent's): `direct` fields hold a GUID, the others an
 * object with `guid` or `assetRef: { key }`. Unknown fields are left alone, as many GUIDs in the
 * format aren't node ids (property definitions, modes, interactions).
 */
function refField(
  key: string,
  parentKey: string | undefined,
): { kind: RefKind; direct: boolean } | undefined {
  if (key === 'symbolID' && parentKey === 'symbolData') return { kind: 'symbol', direct: true };
  if (key === 'overriddenSymbolID' || key === 'guidValue') return { kind: 'symbol', direct: true };
  if (key === 'symbolIdValue') return { kind: 'symbol', direct: false };
  if (/^inherit\w*StyleID(ForStroke)?$/.test(key)) return { kind: 'style', direct: true };
  if (key.startsWith('styleIdFor')) return { kind: 'style', direct: false };
  if (key === 'alias') return { kind: 'variable', direct: false };
  if (key === 'variableSetID' || key === 'parentVariableSetId') return { kind: 'variableSet', direct: false };
  // Content of a component slot, owned by the instance and stored on the internal page.
  if (key === 'slotContentId') return { kind: 'slot', direct: true };
  if (key === 'slotContentIdValue') return { kind: 'slot', direct: false };
  if (key === 'transitionNodeID') return { kind: 'node', direct: true };
  return undefined;
}

const BLOB_FIELDS = new Set(['commandsBlob', 'vectorNetworkBlob', 'dataBlob']);
const IMAGE_FIELDS = new Set(['image', 'imageThumbnail', 'animatedImage', 'video']);

const isGuid = (v: any): v is GUID =>
  !!v && typeof v === 'object' && typeof v.sessionID === 'number' && typeof v.localID === 'number';

/** Calls `visit` for every reference field in a node's data (not its own guid or parent). */
function eachRef(
  data: any,
  visit: (holder: any, key: string, kind: RefKind, direct: boolean) => void,
  parentKey?: string,
): void {
  if (!data || typeof data !== 'object' || ArrayBuffer.isView(data)) return;
  if (Array.isArray(data)) {
    for (const x of data) eachRef(x, visit, parentKey);
    return;
  }
  for (const [k, v] of Object.entries(data)) {
    if (parentKey === undefined && (k === 'guid' || k === 'parentIndex')) continue;
    const f = refField(k, parentKey);
    if (f) visit(data, k, f.kind, f.direct);
    else eachRef(v, visit, k);
  }
}

/** Fields holding component property ids, which are hash-like and not numbered by session. */
const PROP_ID_FIELDS = new Set(['defID', 'defId', 'propDefId', 'parentPropDefId']);

/** The highest session id in any GUID of a message (not only node ids; not property ids). */
function maxSessionId(message: { nodeChanges: NodeChange[] }): number {
  let max = 0;
  const walk = (v: any, key: string, parentKey: string): void => {
    if (!v || typeof v !== 'object' || ArrayBuffer.isView(v)) return;
    if (Array.isArray(v)) {
      for (const x of v) walk(x, key, parentKey);
      return;
    }
    if (isGuid(v)) {
      const propId = PROP_ID_FIELDS.has(key) || (key === 'id' && parentKey === 'componentPropDefs');
      if (!propId && v.sessionID !== 0xffffffff && v.sessionID > max) max = v.sessionID;
      return;
    }
    for (const [k, x] of Object.entries(v)) walk(x, k, key);
  };
  for (const n of message.nodeChanges) walk(n, '', '');
  return max;
}

function isDependency(n: NodeChange): boolean {
  return (
    n.type === 'SYMBOL' ||
    n.type === 'VARIABLE' ||
    n.type === 'VARIABLE_SET' ||
    (!!n.styleType && n.styleType !== 'NONE') ||
    (n as any).isStateGroup === true
  );
}

export function copyNodesBetween(
  src: FigDocument,
  ids: string[],
  session: EditSession,
  opts: CopyBetweenOptions,
): CopyBetweenResult {
  const target = session.doc;
  // Ids of other kinds (variable modes, property definitions, publish ids) share the numbering with
  // nodes, and copies bring the source's along: new guids go above every session either file uses.
  session.avoidSession(Math.max(maxSessionId(src.message), maxSessionId(target.message)));
  const parentScene = target.getNodeById(opts.parentId);
  if (!parentScene) throw new Error(`The node with id ${opts.parentId} does not exist in the target file`);
  if (parentScene.isInstanceSublayer || parentScene.figType === 'INSTANCE')
    throw new Error("Copies can't go into an instance; choose a page, frame, section, group or component");
  if (parentScene.figType === 'DOCUMENT')
    throw new Error('Copies go into a page or a layer, not the document');
  if (!['CANVAS', 'FRAME', 'SECTION', 'SYMBOL', 'GROUP', 'BOOLEAN_OPERATION'].includes(parentScene.figType))
    throw new Error(`${opts.parentId} is a ${parentScene.type}, which can't hold layers`);
  const parent = parentScene.data;
  const roots: SceneNode[] = [];
  for (const id of ids) {
    const n = src.getNodeById(id);
    if (!n) throw new Error(`The node with id ${id} does not exist in the source file`);
    if (n.isInstanceSublayer)
      throw new Error(`${id} is a layer inside an instance; copy the instance or detach it first`);
    if (n.figType === 'CANVAS' || n.figType === 'DOCUMENT') throw new Error(`${id} is a page, not a layer`);
    roots.push(n);
  }
  // A layer inside another copied layer comes along with it.
  const selected = new Set(roots.map((r) => r.id));
  const topRoots = roots.filter((r) => {
    for (let p = r.parent; p; p = p.parent) if (selected.has(p.id)) return false;
    return true;
  });

  /** Source node id → guid in the target (copied or reused). */
  const mapped = new Map<string, GUID>();
  /** Source ids of the nodes to copy, in order (subtrees whole). */
  const toCopy: NodeChange[] = [];
  const copiedInComponent = new Set<string>();
  /** Dependency subtrees to copy, and the target node to put each one in (default: by its home). */
  const dependencyRoots: NodeChange[] = [];
  const intoTarget = new Map<NodeChange, NodeChange>();
  // Library components and component sets are identified by `componentKey` and the library version
  // they were taken from (a file can hold several versions of one component); styles and variables
  // by `key` and `version`.
  const identity = (n: NodeChange): string | undefined => {
    const x = n as any;
    if (x.componentKey) return `c:${x.componentKey}@${x.sharedSymbolVersion ?? ''}`;
    return n.key ? `k:${n.key}@${x.version ?? ''}` : undefined;
  };
  const targetByIdentity = new Map<string, NodeChange>();
  for (const n of target.nodes.values()) {
    const k = isDependency(n) ? identity(n) : undefined;
    if (k && !targetByIdentity.has(k)) targetByIdentity.set(k, n);
  }
  let reused = 0;

  const subtree = (n: NodeChange, inComponent: boolean, out: NodeChange[]) => {
    const id = guidToString(n.guid);
    const comp = inComponent || n.type === 'SYMBOL';
    out.push(n);
    if (inComponent) copiedInComponent.add(id);
    for (const c of src.rawChildren(id)) subtree(c, comp, out);
  };
  const scan: NodeChange[] = [];
  const take = (n: NodeChange) => {
    const nodes: NodeChange[] = [];
    subtree(n, false, nodes);
    for (const x of nodes) {
      mapped.set(guidToString(x.guid), session.newGuid());
      toCopy.push(x);
      scan.push(x);
    }
  };

  /** Brings a referenced dependency in: reused by key when the target has it, else copied. */
  const need = (n: NodeChange, kind: RefKind) => {
    const id = guidToString(n.guid);
    if (mapped.has(id)) return;
    if (kind === 'slot') {
      // Never shared: each copied instance gets its own copy, like clone() does within a file.
      dependencyRoots.push(n);
      take(n);
      return;
    }
    if (!isDependency(n)) return;
    const key = identity(n);
    const same = key ? targetByIdentity.get(key) : undefined;
    if (same && same.type === n.type) {
      mapped.set(id, same.guid);
      reused++;
      return;
    }
    const home = n.parentIndex ? src.nodes.get(guidToString(n.parentIndex.guid)) : undefined;
    if (n.type === 'SYMBOL' && home && (home as any).isStateGroup) {
      // A variant: into the target's copy of its set if it has one, else with the whole set.
      const homeKey = identity(home);
      const set = homeKey ? targetByIdentity.get(homeKey) : undefined;
      if (set && (set as any).isStateGroup) {
        mapped.set(guidToString(home.guid), set.guid);
        dependencyRoots.push(n);
        intoTarget.set(n, set);
        take(n);
        return;
      }
      if (mapped.has(guidToString(home.guid))) return;
      dependencyRoots.push(home);
      take(home);
      return;
    }
    dependencyRoots.push(n);
    take(n);
  };

  for (const r of topRoots) take(r.data);
  const firstDependency = toCopy.length;
  while (scan.length) {
    const n = scan.shift()!;
    eachRef(n, (holder, key, kind, direct) => {
      if (kind === 'node') return;
      const v = holder[key];
      if (direct) {
        if (isGuid(v) && !isNullGuid(v)) {
          const d = src.nodes.get(guidToString(v));
          if (d) need(d, kind);
        }
      } else if (v?.guid && !isNullGuid(v.guid)) {
        const d = src.nodes.get(guidToString(v.guid));
        if (d) need(d, kind);
      } else if (v?.assetRef?.key && !target.getByKey(v.assetRef.key)) {
        const d = src.getByKey(v.assetRef.key);
        if (d) need(d, kind);
      }
    });
  }

  // ---- copy the data, rewriting references, blobs and images
  const blobMap = new Map<number, number>();
  const images = new Set<string>();
  let clearedReferences = 0;
  const remap = (g: GUID): GUID => {
    if (isNullGuid(g)) return g;
    const m = mapped.get(guidToString(g));
    if (m) return { ...m };
    if (src.nodes.has(guidToString(g))) {
      clearedReferences++;
      return { ...NULL_GUID };
    }
    return g;
  };
  const fixData = (v: any, key?: string): void => {
    if (!v || typeof v !== 'object' || ArrayBuffer.isView(v)) return;
    if (Array.isArray(v)) {
      for (const x of v) fixData(x, key);
      return;
    }
    if (key && IMAGE_FIELDS.has(key) && v.hash instanceof Uint8Array && v.hash.length === 20) {
      const bytes = src.archive?.image(v.hash);
      if (bytes && target.archive) {
        images.add(target.archive.addImage(bytes));
        session.changed = true;
      }
    }
    for (const [k, x] of Object.entries(v)) {
      if (BLOB_FIELDS.has(k) && typeof x === 'number') {
        let to = blobMap.get(x);
        const blob = src.blobs[x];
        if (to === undefined && blob) blobMap.set(x, (to = session.addBlob(blob.bytes)));
        if (to !== undefined) v[k] = to;
      } else fixData(x, k);
    }
  };

  const copies = new Map<string, NodeChange>();
  for (const n of toCopy) {
    const id = guidToString(n.guid);
    const c = structuredClone(n);
    c.guid = mapped.get(id)!;
    eachRef(c, (holder, key, _kind, direct) => {
      const v = holder[key];
      if (direct) {
        if (isGuid(v)) holder[key] = remap(v);
      } else if (v?.guid && isGuid(v.guid)) v.guid = remap(v.guid);
    });
    fixData(c);
    // Instance overrides inside copied components point at layers by their old override id.
    if (copiedInComponent.has(id) && !c.overrideKey) c.overrideKey = { ...n.guid };
    copies.set(id, c);
  }

  // ---- place the copies
  const message = target.message.nodeChanges;
  const children = (n: NodeChange) => src.rawChildren(guidToString(n.guid));
  const addTree = (n: NodeChange, newParent: GUID, position: string) => {
    const c = copies.get(guidToString(n.guid))!;
    c.parentIndex = { guid: newParent, position };
    message.push(c);
    for (const child of children(n)) addTree(child, c.guid, child.parentIndex!.position);
  };
  const insert = (n: NodeChange, parentId: string, newParent: GUID, index?: number) => {
    addTree(n, newParent, session.positionAt(parentId, index));
    target.reindex();
  };

  // Selected layers: where the parent is a page, they keep their place on the source page.
  const parentId = guidToString(parent.guid);
  const onPage = parent.type === 'CANVAS';
  const fromPage = topRoots.some((r) => r.parent?.figType === 'CANVAS');
  const boxes = topRoots.map((r) => {
    const c = copies.get(r.id)!;
    const m = onPage && r.parent?.figType !== 'CANVAS' ? r.absoluteTransform : r.relativeTransform;
    c.transform = { ...m };
    return { x: m.m02, y: m.m12, c };
  });
  if (boxes.length) {
    const minX = Math.min(...boxes.map((b) => b.x));
    const minY = Math.min(...boxes.map((b) => b.y));
    // Page coordinates mean nothing inside a frame: such layers go to its top-left corner.
    const x = opts.x ?? (!onPage && fromPage ? 0 : minX);
    const y = opts.y ?? (!onPage && fromPage ? 0 : minY);
    for (const b of boxes) b.c.transform = { ...b.c.transform!, m02: b.x + x - minX, m12: b.y + y - minY };
  }
  topRoots.forEach((r, i) =>
    insert(r.data, parentId, parent.guid, opts.index === undefined ? undefined : opts.index + i),
  );

  // Dependencies: library assets on the internal page, local main components on the page.
  const page = target.getNodeById(parentId)?.page;
  let column: { x: number; y: number } | undefined;
  const placedComponents: string[] = [];
  const copied = { components: 0, styles: 0, variables: 0, images: 0 };
  for (const d of toCopy.slice(firstDependency)) {
    if (d.type === 'SYMBOL') copied.components++;
    else if (d.type === 'VARIABLE' || d.type === 'VARIABLE_SET') copied.variables++;
    else if (d.styleType && d.styleType !== 'NONE') copied.styles++;
  }
  for (const d of dependencyRoots) {
    const into = intoTarget.get(d);
    if (into) {
      insert(d, guidToString(into.guid), into.guid);
      continue;
    }
    const home = src.getNodeById(guidToString(d.guid))?.page;
    if (!home || isInternalPage(home.data) || !page) {
      const internal = session.internalPage();
      insert(d, guidToString(internal.guid), internal.guid);
      continue;
    }
    if (!column) {
      let right = -Infinity;
      let top = Infinity;
      for (const c of page.children) {
        const b = c.absoluteBoundingBox;
        right = Math.max(right, b.x + b.width);
        top = Math.min(top, b.y);
      }
      column = { x: Number.isFinite(right) ? right + 200 : 0, y: Number.isFinite(top) ? top : 0 };
    }
    const c = copies.get(guidToString(d.guid))!;
    const m = c.transform ?? { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 };
    c.transform = multiply(
      { m00: 1, m01: 0, m02: column.x, m10: 0, m11: 1, m12: column.y },
      {
        ...m,
        m02: 0,
        m12: 0,
      },
    );
    column.y += (c.size?.y ?? 0) + 80;
    insert(d, page.id, page.data.guid);
    placedComponents.push(guidToString(c.guid));
  }
  copied.images = images.size;

  for (const id of new Set([parentId, ...placedComponents])) session.markDirty(id);
  for (const r of topRoots) session.markDirty(guidToString(copies.get(r.id)!.guid));
  session.changed = true;

  const byId = new Map(topRoots.map((r) => [r.id, guidToString(copies.get(r.id)!.guid)]));
  return {
    ids: roots.map((r) => byId.get(r.id)).filter((x): x is string => !!x),
    copied,
    reused,
    placedComponents,
    clearedReferences,
  };
}
