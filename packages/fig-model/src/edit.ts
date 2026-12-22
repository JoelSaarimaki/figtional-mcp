/**
 * Structural editing of a FigDocument: creating, moving, cloning and removing nodes, instance
 * overrides, and the follow-up work Figma expects (re-layout, dropping stale derived data).
 *
 * Rules (docs/fig-format.md, docs/compat-log.md):
 * - New nodes get guids in a fresh sessionID, so they never collide with existing ones.
 * - Sibling order uses fractional `parentIndex.position` keys; siblings are renumbered when no key fits.
 * - Existing node objects are edited in place (keeps key order, so untouched fields re-encode identically).
 * - Derived data that edits make stale is removed; Figma recomputes it on import (verified for text).
 */
import {
  type GUID,
  type NodeChange,
  type PathCommand,
  decodePathCommands,
  encodePathCommands,
  guidToString,
  isNullGuid,
} from '@figtional/fig-format';
import {
  type FigDocument,
  type SceneNode,
  INTERNAL_PAGE_NAME,
  isGroupData,
  isInternalPage,
  overrideId,
} from './document.js';
import { IDENTITY, multiply, transformedBounds } from './matrix.js';
import { keyBetween, spreadKeys } from './fractional-index.js';
import { type TextLayout, layoutHeight, layoutTextNode } from './text-layout.js';
import { computeLayout, placeInBox, stackProps } from './layout.js';
import { placeText } from './text-glyphs.js';
import { constrainChild, sizeChanged } from './constraints.js';
import { isComponentSet, syncVariantData } from './components.js';

export class EditSession {
  sessionID: number;
  private nextLocal = 1;
  /** Ids of nodes whose content or size changed (for re-layout; emptied by each commit). */
  readonly dirty = new Set<string>();
  /** Ids of every node changed in this session (never emptied, unlike `dirty`). */
  readonly touched = new Set<string>();
  /** Text nodes whose text or typography changed (re-measured on commit). */
  readonly dirtyText = new Set<string>();
  /**
   * Fonts that text was measured with a replacement for, because they aren't installed:
   * "Family Style" → the installed family used (undefined: no fonts installed at all).
   */
  readonly fontFallbacks = new Map<string, string | undefined>();
  changed = false;

  constructor(readonly doc: FigDocument) {
    let max = 0;
    for (const n of doc.message.nodeChanges) max = Math.max(max, n.guid.sessionID);
    this.sessionID = max + 1;
  }

  /**
   * Moves this session's guids above `sessionID`, so they can't equal any id that uses it. Only
   * before the first guid is handed out.
   */
  avoidSession(sessionID: number): void {
    if (sessionID < this.sessionID) return;
    if (this.nextLocal !== 1) throw new Error('avoidSession() after guids were handed out');
    this.sessionID = sessionID + 1;
  }

  newGuid(): GUID {
    return { sessionID: this.sessionID, localID: this.nextLocal++ };
  }

  raw(id: string): NodeChange {
    const n = this.doc.nodes.get(id);
    if (!n) throw new Error(`The node with id ${id} does not exist`);
    return n;
  }

  /** Position key for inserting at `index` among the children of `parentId` (excluding `moving`). */
  positionAt(parentId: string, index: number | undefined, moving?: string): string {
    const siblings = this.doc.rawChildren(parentId).filter((c) => guidToString(c.guid) !== moving);
    const i = index === undefined ? siblings.length : Math.max(0, Math.min(index, siblings.length));
    const before = siblings[i - 1]?.parentIndex?.position;
    const after = siblings[i]?.parentIndex?.position;
    const key = keyBetween(before, after);
    if (key !== undefined) return key;
    // No room: renumber all siblings, leaving a gap at i.
    const keys = spreadKeys(siblings.length + 1);
    siblings.forEach((s, j) => {
      s.parentIndex!.position = keys[j < i ? j : j + 1]!;
    });
    return keys[i]!;
  }

  /** A key after all keys in `existing` (for sortPosition-style lists). */
  positionAtList(existing: (string | undefined)[]): string {
    const last = existing
      .filter((k): k is string => !!k)
      .sort()
      .pop();
    return keyBetween(last, undefined) ?? `${last ?? ''}P`;
  }

  /** Adds a new node. `fields` should not contain guid/parentIndex. */
  /**
   * Adds a node. `opts.copy`: the node is an exact copy of an existing layer placed in a copied
   * parent (as in detach), so, as with clone(), nothing is marked changed: its stored size and
   * outlines still hold (a boolean operation refitted from its operands would lose its outline).
   */
  create(
    type: string,
    parentId: string,
    index: number | undefined,
    fields: Partial<NodeChange>,
    opts: { copy?: boolean } = {},
  ): NodeChange {
    this.raw(parentId);
    const guid = this.newGuid();
    const node: NodeChange = {
      guid,
      phase: 'CREATED',
      parentIndex: { guid: this.raw(parentId).guid, position: this.positionAt(parentId, index) },
      type,
      ...fields,
    } as NodeChange;
    this.doc.message.nodeChanges.push(node);
    if (opts.copy) {
      // Its parent is a copy too: marking it changed would refit a boolean operation or group.
      this.doc.reindex();
      return node;
    }
    this.touchStructure(parentId);
    this.markDirty(guidToString(guid));
    return node;
  }

  move(id: string, parentId: string, index?: number): void {
    const n = this.raw(id);
    const newParent = this.raw(parentId);
    for (
      let p: NodeChange | undefined = newParent;
      p;
      p = p.parentIndex ? this.doc.nodes.get(guidToString(p.parentIndex.guid)) : undefined
    ) {
      if (p === n) throw new Error('Cannot move a node inside itself');
      if (!p.parentIndex) break;
    }
    const oldParent = n.parentIndex ? guidToString(n.parentIndex.guid) : undefined;
    n.parentIndex = { guid: newParent.guid, position: this.positionAt(parentId, index, id) };
    if (oldParent) this.touchStructure(oldParent);
    this.touchStructure(parentId);
  }

  /**
   * Stored outlines (fillGeometry / strokeGeometry entries) scaled by `sx`, `sy`, written as new
   * blobs. Exact for a uniform scale; for a stretched stroke only approximate.
   */
  scaledGeometry(paths: any[] | undefined, sx: number, sy: number): any[] | undefined {
    if (!Array.isArray(paths)) return paths;
    return paths.map((g) => {
      const blob = g.commandsBlob !== undefined ? this.doc.blobs[g.commandsBlob] : undefined;
      if (!blob) return g;
      const cmds = decodePathCommands(blob.bytes).map((c): PathCommand => {
        switch (c.type) {
          case 'Z':
            return c;
          case 'M':
          case 'L':
            return { type: c.type, x: c.x * sx, y: c.y * sy };
          case 'Q':
            return { type: 'Q', x1: c.x1 * sx, y1: c.y1 * sy, x: c.x * sx, y: c.y * sy };
          case 'C':
            return {
              type: 'C',
              x1: c.x1 * sx,
              y1: c.y1 * sy,
              x2: c.x2 * sx,
              y2: c.y2 * sy,
              x: c.x * sx,
              y: c.y * sy,
            };
        }
      });
      return { ...g, commandsBlob: this.addBlob(encodePathCommands(cmds)) };
    });
  }

  /** Appends a blob (e.g. a vector network) to the message and returns its index. */
  addBlob(bytes: Uint8Array): number {
    const blobs = (this.doc.message.blobs ??= []);
    blobs.push({ bytes });
    this.changed = true;
    return blobs.length - 1;
  }

  /** Deep copy of a node and its subtree, inserted right after it (or into `parentId`). */
  clone(id: string, parentId?: string, index?: number): NodeChange {
    const src = this.raw(id);
    const parent = parentId ?? guidToString(src.parentIndex!.guid);
    const siblings = this.doc.rawChildren(parent);
    const at = index ?? (parentId ? undefined : siblings.indexOf(src) + 1);
    // Text edited earlier in the same call isn't measured until commit(); its copies must be too,
    // or they keep the unmeasured size (e.g. 0×0 for new text) and auto layout around them is wrong.
    const pendingText: string[] = [];
    // Slot content is stored on the internal page and referenced from slot property assignments.
    // Each instance owns its slot content, so a copy gets its own copy of that content too.
    const slotCopies = new Map<string, GUID>();
    const copySlotContent = (ref: GUID): GUID => {
      const key = guidToString(ref);
      const done = slotCopies.get(key);
      if (done) return done;
      const content = this.doc.nodes.get(key);
      const home = content?.parentIndex
        ? this.doc.nodes.get(guidToString(content.parentIndex.guid))
        : undefined;
      if (!content || !home || !isInternalPage(home)) return ref;
      const homeId = guidToString(home.guid);
      const c = copy(content, home.guid, this.positionAt(homeId, undefined));
      slotCopies.set(key, c.guid);
      return c.guid;
    };
    const remapSlots = (v: any): void => {
      if (!v || typeof v !== 'object' || ArrayBuffer.isView(v)) return;
      if (Array.isArray(v)) {
        for (const x of v) remapSlots(x);
        return;
      }
      for (const [k, x] of Object.entries(v)) {
        if (k === 'slotContentId' && x && !isNullGuid(x as GUID)) v[k] = copySlotContent(x as GUID);
        else if (k === 'slotContentIdValue' && (x as any)?.guid && !isNullGuid((x as any).guid))
          (x as any).guid = copySlotContent((x as any).guid);
        else remapSlots(x);
      }
    };
    const copy = (n: NodeChange, newParent: GUID, position: string): NodeChange => {
      const c = structuredClone(n);
      c.guid = this.newGuid();
      c.parentIndex = { guid: newParent, position };
      delete c.overrideKey;
      remapSlots(c.componentPropAssignments);
      remapSlots(c.symbolData?.symbolOverrides);
      this.doc.message.nodeChanges.push(c);
      if (n.type === 'TEXT' && this.dirtyText.has(guidToString(n.guid)))
        pendingText.push(guidToString(c.guid));
      for (const child of this.doc.rawChildren(guidToString(n.guid)))
        copy(child, c.guid, child.parentIndex!.position);
      return c;
    };
    const root = copy(src, this.raw(parent).guid, this.positionAt(parent, at));
    this.touchStructure(parent);
    for (const id of pendingText) this.markText(id);
    return root;
  }

  /** Removes a node and its subtree from the file. */
  remove(id: string): void {
    const n = this.raw(id);
    if (n.type === 'DOCUMENT') throw new Error('Cannot remove the document');
    const doomed = new Set<NodeChange>();
    const collect = (x: NodeChange) => {
      doomed.add(x);
      for (const c of this.doc.rawChildren(guidToString(x.guid))) collect(c);
    };
    collect(n);
    const parent = n.parentIndex ? guidToString(n.parentIndex.guid) : undefined;
    const list = this.doc.message.nodeChanges;
    let w = 0;
    for (const x of list) if (!doomed.has(x)) list[w++] = x;
    list.length = w;
    if (parent) this.touchStructure(parent);
  }

  /** Records that a node's content/size changed. */
  markDirty(id: string): void {
    this.dirty.add(id);
    this.touched.add(id);
    this.changed = true;
    // Expanded instance content and cached children may depend on what changed.
    this.doc.invalidateScenes();
  }

  markText(id: string): void {
    this.dirtyText.add(id);
    this.markDirty(id);
  }

  private touchStructure(parentId: string): void {
    this.doc.reindex();
    this.markDirty(parentId);
  }

  /** Sets a field on an instance sublayer via the outermost instance's symbolOverrides. */
  setOverride(node: SceneNode, fields: Record<string, unknown>): void {
    const ctx = node.instanceContext;
    if (!ctx) throw new Error('not an instance sublayer');
    const root = ctx.root;
    const rootRaw = this.raw(root.id);
    const path = [...ctx.rootPath, overrideId(node.data)];
    const key = path.map(guidToString).join('/');
    rootRaw.symbolData ??= { symbolID: rootRaw.symbolData?.symbolID, symbolOverrides: [] };
    const list: any[] = (rootRaw.symbolData.symbolOverrides ??= []);
    let o = list.find((x) => (x.guidPath?.guids ?? []).map(guidToString).join('/') === key);
    if (!o) {
      o = { guidPath: { guids: path.map((g) => ({ ...g })) } };
      list.push(o);
    }
    Object.assign(o, fields);
    // Figma's derived layout for this sublayer is now stale, and after a resize so is the layout
    // of everything inside it (its children then follow their constraints).
    const stale = new Set([key]);
    if ('size' in fields) for (const k of this.derivedKeysBelow(node)) stale.add(k);
    if (rootRaw.derivedSymbolData) {
      rootRaw.derivedSymbolData = rootRaw.derivedSymbolData.filter(
        (d: any) => !stale.has((d.guidPath?.guids ?? []).map(guidToString).join('/')),
      );
    }
    this.doc.reindex();
    this.markDirty(root.id);
  }

  /** Keys of the derived entries (on the outermost instance) of every layer inside `node`. */
  private derivedKeysBelow(node: SceneNode): string[] {
    const keys: string[] = [];
    const walk = (s: SceneNode) => {
      for (const c of s.children) {
        const ctx = c.instanceContext;
        if (ctx) keys.push([...ctx.rootPath, overrideId(c.data)].map(guidToString).join('/'));
        walk(c);
      }
    };
    walk(node);
    return keys;
  }

  /**
   * Drops what the outermost instance's derivedSymbolData stores for the content of a nested
   * instance (and the outlines of the nested instance itself), as when it swaps to another
   * component: stored layout of the old content would be applied to, or kept beside, the new one.
   */
  dropDerivedContent(node: SceneNode): void {
    const ctx = node.instanceContext;
    if (!ctx) return;
    const rootRaw = this.raw(ctx.root.id);
    if (!rootRaw.derivedSymbolData) return;
    const key = [...ctx.rootPath, overrideId(node.data)].map(guidToString).join('/');
    const kept: any[] = [];
    for (const d of rootRaw.derivedSymbolData) {
      const k = (d.guidPath?.guids ?? []).map(guidToString).join('/');
      if (k.startsWith(key + '/')) continue;
      if (k === key) {
        const { fillGeometry: _f, strokeGeometry: _s, ...rest } = d;
        kept.push(rest);
      } else kept.push(d);
    }
    rootRaw.derivedSymbolData = kept;
    this.doc.invalidateScenes();
  }

  /**
   * Stores laid-out geometry for an instance sublayer in the outermost instance's
   * derivedSymbolData (Figma keeps per-instance layout results there).
   */
  setDerived(node: SceneNode, fields: Record<string, unknown>): void {
    const ctx = node.instanceContext;
    if (!ctx) throw new Error('not an instance sublayer');
    const rootRaw = this.raw(ctx.root.id);
    const path = [...ctx.rootPath, overrideId(node.data)];
    const key = path.map(guidToString).join('/');
    const list: any[] = (rootRaw.derivedSymbolData ??= []);
    let entry = list.find((x) => (x.guidPath?.guids ?? []).map(guidToString).join('/') === key);
    if (!entry) {
      entry = { guidPath: { guids: path.map((g) => ({ ...g })) } };
      list.push(entry);
    }
    // An undefined value removes the field (the component's value then shows through).
    for (const [f, v] of Object.entries(fields)) {
      if (v === undefined) delete entry[f];
      else entry[f] = v;
    }
    this.doc.invalidateScenes();
    this.markDirty(ctx.root.id);
  }

  /**
   * Moves and resizes the children of `parent` (raw nodes) for its change of size by their
   * constraints, and so on down the tree, as Figma's resize() does. An instance's content follows
   * its constraints when the instance is expanded.
   */
  constrainChildren(parent: NodeChange, from: { x: number; y: number }, to: { x: number; y: number }): void {
    if (parent.type === 'INSTANCE' || !sizeChanged(from, to)) return;
    for (const c of this.doc.rawChildren(guidToString(parent.guid))) {
      const kids = isGroupData(c) ? this.doc.rawChildren(guidToString(c.guid)) : undefined;
      const g = constrainChild(parent, c, from, to, undefined, kids);
      if (!g) continue;
      c.transform = { ...(c.transform ?? IDENTITY), m02: g.x, m12: g.y };
      const old = { x: c.size?.x ?? 0, y: c.size?.y ?? 0 };
      const next = { x: g.w, y: g.h };
      const id = guidToString(c.guid);
      if (!sizeChanged(old, next)) {
        this.markDirty(id);
        continue;
      }
      c.size = next;
      if (c.type === 'INSTANCE') this.resizedInstances.add(c);
      if (c.type === 'VECTOR' && c.vectorData?.vectorNetworkBlob === undefined) {
        // Nothing to draw it from but its outlines: stretch them.
        const sx = old.x ? next.x / old.x : 1;
        const sy = old.y ? next.y / old.y : 1;
        c.fillGeometry = this.scaledGeometry(c.fillGeometry, sx, sy);
        c.strokeGeometry = this.scaledGeometry(c.strokeGeometry, sx, sy);
      } else this.invalidateResized(c);
      if (c.type === 'TEXT') this.markText(id);
      else this.markDirty(id);
      this.constrainChildren(c, old, next);
    }
  }

  /**
   * Finishes a batch of edits: measures edited text, re-runs auto layout around everything that
   * changed, and drops derived data that is no longer valid.
   */
  commit(): void {
    if (!this.changed) return;
    this.doc.reindex();
    // 0. Variant data follows variant names (renamed variants and copies added to a set).
    this.syncVariants();
    // 1. Text sizes from installed fonts.
    for (const id of this.dirtyText) {
      const n = this.doc.nodes.get(id);
      if (n?.type === 'TEXT') this.measure(n);
    }
    // 2. Auto layout for each top-level tree with changes (twice: text height can depend on width).
    for (let pass = 0; pass < 2; pass++) {
      const tops = new Map<string, SceneNode>();
      const dirtyScene = new Set<SceneNode>();
      for (const id of this.dirty) {
        const s = this.doc.getNodeById(id);
        if (!s) continue;
        dirtyScene.add(s);
        // An edit through an instance's overrides can change any layer inside it, also inside
        // nested instances: lay them all out again, or hugging layers keep their stored sizes.
        if (s.figType === 'INSTANCE' || s.isInstanceSublayer) {
          const stack = [...s.children];
          for (let c = stack.pop(); c; c = stack.pop()) {
            dirtyScene.add(c);
            stack.push(...c.children);
          }
        }
        let top = s;
        while (top.parent && top.parent.figType !== 'CANVAS' && top.parent.figType !== 'DOCUMENT')
          top = top.parent;
        if (top.figType !== 'CANVAS' && top.figType !== 'DOCUMENT') tops.set(top.id, top);
      }
      let widthChanged = false;
      // Frames resized by auto layout move their own children by constraints afterwards, so the
      // boxes computed for those children don't undo it.
      const resized: { raw: NodeChange; from: { x: number; y: number }; to: { x: number; y: number } }[] = [];
      for (const top of tops.values()) {
        const { boxes } = computeLayout(top, {
          dirty: dirtyScene,
          measure: (n) => this.measureSublayer(n, dirtyScene),
        });
        for (const [s, b] of boxes) {
          if (s.isInstanceSublayer) {
            if (this.writeDerived(s, b, dirtyScene)) widthChanged = true;
            continue;
          }
          const raw = this.doc.nodes.get(s.id);
          if (!raw) continue;
          const t = raw.transform;
          const size = raw.size;
          // Boxes are bounding boxes: a rotated node's position is its transform's origin.
          const g = placeInBox(t ?? IDENTITY, size?.x ?? 0, size?.y ?? 0, b);
          const inFlow = s.parent && stackProps(s.parent.data) && raw.stackPositioning !== 'ABSOLUTE';
          if (
            inFlow &&
            t &&
            (Math.abs(t.m02 - g.transform.m02) > 1e-3 || Math.abs(t.m12 - g.transform.m12) > 1e-3)
          ) {
            t.m02 = g.transform.m02;
            t.m12 = g.transform.m12;
          }
          if (size && (Math.abs(size.x - g.size.x) > 1e-3 || Math.abs(size.y - g.size.y) > 1e-3)) {
            if (raw.type === 'TEXT' && Math.abs(size.x - g.size.x) > 1e-3) widthChanged = true;
            resized.push({ raw, from: { x: size.x, y: size.y }, to: { ...g.size } });
            size.x = g.size.x;
            size.y = g.size.y;
            if (raw.type === 'INSTANCE') this.resizedInstances.add(raw);
            this.invalidateResized(raw);
            // An auto-layout instance resized by layout lays out its content in the next pass.
            if (raw.type === 'INSTANCE' && stackProps(raw)) widthChanged = true;
            if (raw.type === 'TEXT') this.dirtyText.add(s.id);
          }
        }
      }
      this.relayout = false;
      for (const r of resized) this.constrainChildren(r.raw, r.from, r.to);
      // Another pass when text changed width or constraints resized an auto-layout instance.
      if (!widthChanged && !this.relayout) break;
      for (const id of this.dirtyText) {
        const n = this.doc.nodes.get(id);
        if (n?.type === 'TEXT' && n.textAutoResize === 'HEIGHT') this.measure(n);
      }
    }
    // 3. Groups fit their children (innermost first), keeping the children where they are.
    this.fitGroups();
    // 4. Component sets fit their variants (when they have no auto layout of their own).
    const sets = new Set<NodeChange>();
    for (const id of this.dirty) {
      for (
        let n = this.doc.nodes.get(id);
        n;
        n = n.parentIndex ? this.doc.nodes.get(guidToString(n.parentIndex.guid)) : undefined
      ) {
        if (n.type === 'FRAME' && n.isStateGroup && !stackProps(n)) sets.add(n);
        if (!n.parentIndex) break;
      }
    }
    for (const set of sets) {
      const kids = this.doc.rawChildren(guidToString(set.guid)).filter((c) => c.visible !== false);
      if (!kids.length || !set.size) continue;
      const w = Math.max(...kids.map((c) => (c.transform?.m02 ?? 0) + (c.size?.x ?? 0)));
      const h = Math.max(...kids.map((c) => (c.transform?.m12 ?? 0) + (c.size?.y ?? 0)));
      if (Math.abs(w - set.size.x) > 1e-3 || Math.abs(h - set.size.y) > 1e-3) {
        set.size = { x: w, y: h };
        this.invalidateGeometry(set);
      }
    }
    this.syncRootSizes();
    this.writeTextLayouts();
    this.doc.reindex();
    this.dirty.clear();
    this.dirtyText.clear();
    this.sublayerTextWidths.clear();
  }

  /** Component sets with a changed variant (or changed themselves) re-derive their variant data. */
  private syncVariants(): void {
    const sets = new Set<NodeChange>();
    for (const id of this.dirty) {
      const n = this.doc.nodes.get(id);
      if (!n) continue;
      if (isComponentSet(n)) sets.add(n);
      const p = n.parentIndex ? this.doc.nodes.get(guidToString(n.parentIndex.guid)) : undefined;
      if (n.type === 'SYMBOL' && isComponentSet(p)) sets.add(p!);
    }
    for (const set of sets) syncVariantData(this.doc, () => this.newGuid(), set);
  }

  /**
   * An instance's own size can also be stored as an override at guidPath [component id]; Figma lays
   * the instance out with that value, not with `size` (verified: an instance resized only through
   * its parent's constraints kept its old height in Figma, compat log). When layout or constraints
   * resize an instance that has such an override, the override follows.
   */
  private syncRootSizes(): void {
    for (const inst of this.resizedInstances) {
      const symId = inst.symbolData?.symbolID;
      if (!symId || !inst.size) continue;
      const symbol = this.doc.nodes.get(guidToString(symId));
      const key = guidToString(symbol ? overrideId(symbol) : symId);
      const entry = (inst.symbolData.symbolOverrides ?? []).find(
        (o: any) => o.guidPath?.guids?.length === 1 && guidToString(o.guidPath.guids[0]) === key,
      );
      if (entry?.size) entry.size = { x: inst.size.x, y: inst.size.y };
    }
    this.resizedInstances.clear();
  }

  /** Blob index of each glyph outline written in this session (see writeTextLayouts). */
  private readonly glyphBlobs = new Map<string, number>();

  /** Figma's stored layout (derivedTextData) for a text node, from placeText. */
  private derivedText(n: NodeChange): Record<string, unknown> | undefined {
    const p = placeText(n);
    if (!p) return undefined;
    const glyphs = p.glyphs.map((g) => {
      let blob = this.glyphBlobs.get(g.key);
      if (blob === undefined) {
        blob = this.addBlob(encodePathCommands(g.path));
        this.glyphBlobs.set(g.key, blob);
      }
      return {
        commandsBlob: blob,
        position: { x: g.x, y: g.y },
        ...(g.firstCharacter === undefined ? { styleID: g.styleID ?? 0 } : {}),
        fontSize: g.fontSize,
        ...(g.firstCharacter !== undefined ? { firstCharacter: g.firstCharacter } : {}),
        advance: g.advance,
        rotation: 0,
      };
    });
    return {
      layoutSize: p.layoutSize,
      baselines: p.baselines,
      glyphs,
      fontMetaData: p.fontMetaData,
      truncationStartIndex: p.truncationStartIndex,
      truncatedHeight: p.truncatedHeight,
      derivedLines: p.derivedLines,
      ...(p.decorations.length ? { decorations: p.decorations } : {}),
      logicalIndexToCharacterOffsetMap: p.logicalIndexToCharacterOffsetMap,
    };
  }

  /**
   * Writes Figma's stored text layout for text that has none because it was created or changed
   * here: glyph outlines at their positions, as Figma stores them. Figma lays text out again in
   * the editor, but its file browser thumbnails are drawn from these glyphs. Text inside edited
   * instances gets it in the instance's derived data, as in Figma.
   */
  private writeTextLayouts(): void {
    // Files whose schema has no such field (Figtional's small test files) get none.
    const nodeChange = this.doc.canvas.schema.definitions.find((d) => d.name === 'NodeChange');
    if (!nodeChange?.fields.some((f) => f.name === 'derivedTextData')) return;
    for (const n of this.doc.message.nodeChanges) {
      if (n.type !== 'TEXT' || n.derivedTextData || !n.textData?.characters) continue;
      const d = this.derivedText(n);
      if (d) n.derivedTextData = d;
    }
    // Text inside instances is read from the scene, which must show this commit's layout (sizes in
    // derivedSymbolData): with the sizes from before it, the glyphs land in the old box.
    this.doc.reindex();
    const roots = new Set<SceneNode>();
    for (const id of this.dirty) {
      const s = this.doc.getNodeById(id);
      if (s?.instanceContext) roots.add(s.instanceContext.root);
      else if (s?.figType === 'INSTANCE') roots.add(s);
    }
    const pending: [SceneNode, Record<string, unknown>][] = [];
    for (const root of roots) {
      root.walk((s) => {
        if (s.figType !== 'TEXT' || !s.isInstanceSublayer || s.data.derivedTextData) return;
        if (!s.data.textData?.characters) return;
        const d = this.derivedText(s.data);
        if (d) pending.push([s, d]);
      });
    }
    for (const [s, d] of pending) this.setDerived(s, { derivedTextData: d });
  }

  /**
   * Resizes and moves every group (and boolean operation) above a dirty node to the bounds of its
   * visible children, as
   * Figma does: the group's transform moves to the new corner and the children shift back, so
   * nothing moves on the canvas. Deeper groups go first, as their size feeds their parents.
   */
  private fitGroups(): void {
    const groups = new Map<string, { n: NodeChange; depth: number }>();
    for (const id of this.dirty) {
      let depth = 0;
      for (
        let n = this.doc.nodes.get(id);
        n;
        n = n.parentIndex ? this.doc.nodes.get(guidToString(n.parentIndex.guid)) : undefined, depth++
      ) {
        if (isGroupData(n) || n.type === 'BOOLEAN_OPERATION') {
          const key = guidToString(n.guid);
          const prev = groups.get(key);
          if (!prev || prev.depth < depth) groups.set(key, { n, depth });
        }
        if (!n.parentIndex) break;
      }
    }
    // A larger depth from a dirty node means a higher group, so fit the smallest depths first.
    for (const { n: g } of [...groups.values()].sort((a, b) => a.depth - b.depth)) {
      const kids = this.doc.rawChildren(guidToString(g.guid)).filter((c) => c.visible !== false);
      if (!kids.length) continue;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      const boxes = kids.map((c) =>
        transformedBounds(c.transform ?? IDENTITY, c.size?.x ?? 0, c.size?.y ?? 0),
      );
      // Boolean results (assumed, Figma recomputes them on import): SUBTRACT keeps the first
      // operand's bounds and INTERSECT the overlap of all operands; groups and the other operations
      // span all children.
      const op = g.type === 'BOOLEAN_OPERATION' ? (g.booleanOperation ?? 'UNION') : 'UNION';
      const used = op === 'SUBTRACT' ? boxes.slice(0, 1) : boxes;
      for (const b of used) {
        if (op === 'INTERSECT' && minX !== Infinity) {
          minX = Math.max(minX, b.x);
          minY = Math.max(minY, b.y);
          maxX = Math.min(maxX, b.x + b.width);
          maxY = Math.min(maxY, b.y + b.height);
          continue;
        }
        minX = Math.min(minX, b.x);
        minY = Math.min(minY, b.y);
        maxX = Math.max(maxX, b.x + b.width);
        maxY = Math.max(maxY, b.y + b.height);
      }
      if (maxX < minX) maxX = minX;
      if (maxY < minY) maxY = minY;
      const w = maxX - minX;
      const h = maxY - minY;
      const moved = Math.abs(minX) > 1e-6 || Math.abs(minY) > 1e-6;
      const resized = Math.abs(w - (g.size?.x ?? 0)) > 1e-6 || Math.abs(h - (g.size?.y ?? 0)) > 1e-6;
      if (!moved && !resized) continue;
      if (moved) {
        for (const c of kids) {
          const t = c.transform ?? { ...IDENTITY };
          c.transform = { ...t, m02: t.m02 - minX, m12: t.m12 - minY };
        }
        g.transform = multiply(g.transform ?? IDENTITY, { ...IDENTITY, m02: minX, m12: minY });
      }
      g.size = { x: w, y: h };
      this.invalidateGeometry(g);
    }
  }

  /** True if `s` sits inside an instance that was edited in this session. */
  private inDirtyInstance(s: SceneNode, dirty: Set<SceneNode>): boolean {
    const root = s.instanceContext?.root;
    if (!root) return false;
    for (const d of dirty) if (d.id === root.id) return true;
    return false;
  }

  /**
   * Size of a text layer inside an edited instance whose text no longer matches Figma's stored
   * layout (no derivedTextData): measured with installed fonts.
   */
  private measureSublayer(n: SceneNode, dirty: Set<SceneNode>): { w: number; h: number } | undefined {
    if (n.figType !== 'TEXT' || !n.isInstanceSublayer || n.data.derivedTextData) return undefined;
    if (!this.inDirtyInstance(n, dirty)) return undefined;
    const copy = { ...n.data, size: { ...(n.data.size ?? { x: 0, y: 0 }) } };
    // Auto-height text wraps at the width the last layout pass gave it.
    const laidOut = this.sublayerTextWidths.get(n.id);
    if (laidOut !== undefined) copy.size.x = laidOut;
    this.measure(copy);
    return { w: copy.size.x, h: copy.size.y };
  }

  /** Widths that layout gave auto-height text inside edited instances, by node id (see commit). */
  private sublayerTextWidths = new Map<string, number>();
  /** Instances that layout or constraints resized in this commit (their root size override follows). */
  private readonly resizedInstances = new Set<NodeChange>();

  /**
   * Stores the laid-out size/position of a layer inside an edited instance in the instance's
   * derivedSymbolData, which is where Figma keeps per-instance layout results. Returns true when
   * auto-height text got a new width, so its height must be measured again.
   */
  private writeDerived(
    s: SceneNode,
    b: { x: number; y: number; w: number; h: number },
    dirty: Set<SceneNode>,
  ): boolean {
    if (!this.inDirtyInstance(s, dirty)) return false;
    const ctx = s.instanceContext!;
    const rootRaw = this.doc.nodes.get(ctx.root.id);
    if (!rootRaw || ctx.root.isInstanceSublayer) return false;
    const t = s.relativeTransform;
    const g = placeInBox(t, s.width, s.height, b);
    let rewrap = false;
    if (s.figType === 'TEXT' && s.data.textAutoResize === 'HEIGHT' && !s.data.derivedTextData) {
      const before = this.sublayerTextWidths.get(s.id) ?? s.width;
      if (Math.abs(before - g.size.x) > 1e-3) {
        this.sublayerTextWidths.set(s.id, g.size.x);
        rewrap = true;
      }
    }
    const sizeChanged = Math.abs(s.width - g.size.x) > 1e-3 || Math.abs(s.height - g.size.y) > 1e-3;
    const posChanged = Math.abs(t.m02 - g.transform.m02) > 1e-3 || Math.abs(t.m12 - g.transform.m12) > 1e-3;
    if (!sizeChanged && !posChanged) return rewrap;
    const path = [...ctx.rootPath, overrideId(s.data)];
    const key = path.map(guidToString).join('/');
    const list: any[] = (rootRaw.derivedSymbolData ??= []);
    let entry = list.find((x) => (x.guidPath?.guids ?? []).map(guidToString).join('/') === key);
    if (!entry) {
      entry = { guidPath: { guids: path.map((g) => ({ ...g })) } };
      list.push(entry);
    }
    entry.size = g.size;
    entry.transform = g.transform;
    if (sizeChanged && s.figType !== 'TEXT') {
      if (s.figType === 'VECTOR' && s.data.vectorData?.vectorNetworkBlob === undefined) {
        // Nothing to draw it from but its outlines: stretch them.
        const sx = s.width ? g.size.x / s.width : 1;
        const sy = s.height ? g.size.y / s.height : 1;
        entry.fillGeometry = this.scaledGeometry(s.data.fillGeometry, sx, sy) ?? [];
        entry.strokeGeometry = this.scaledGeometry(s.data.strokeGeometry, sx, sy) ?? [];
      } else {
        // Stored outlines are for the old size; an empty list makes renderers use the shape itself.
        entry.fillGeometry = [];
        entry.strokeGeometry = [];
      }
    }
    return rewrap;
  }

  /** Measures a text node with installed fonts and updates its size per textAutoResize. */
  measure(n: NodeChange): void {
    const mode = n.textAutoResize ?? 'NONE';
    n.size ??= { x: 0, y: 0 };
    let t: TextLayout | undefined;
    // With truncation, the box stops at maxLines lines.
    const maxLines = n.textTruncation === 'ENDING' && n.maxLines ? n.maxLines : Infinity;
    if (mode === 'WIDTH_AND_HEIGHT') {
      t = layoutTextNode(n, null);
      n.size.x = Math.ceil(t.width);
      n.size.y = layoutHeight(t, maxLines);
    } else if (mode === 'HEIGHT') {
      t = layoutTextNode(n, n.size.x);
      n.size.y = layoutHeight(t, maxLines);
    }
    if (t?.substituted && t.chars) this.fontFallbacks.set(t.substituted.requested, t.substituted.used);
    delete n.derivedTextData;
  }

  /** Stored outlines no longer match the node's size. */
  /** Set when an auto-layout instance was resized outside the layout pass (see commit). */
  private relayout = false;

  /**
   * invalidateGeometry for a node resized by layout or constraints. An auto-layout instance keeps
   * its derived data: layout places its content again (writeDerived), and what it doesn't place,
   * such as text layout, still holds.
   */
  private invalidateResized(n: NodeChange): void {
    if (n.type === 'INSTANCE' && stackProps(n)) {
      this.relayout = true;
      // The next pass lays out its content for the new size (a FILL child of the instance follows
      // it), as only changed nodes and their trees are laid out.
      this.dirty.add(guidToString(n.guid));
      delete n.fillGeometry;
      delete n.strokeGeometry;
    } else this.invalidateGeometry(n);
  }

  invalidateGeometry(n: NodeChange): void {
    delete n.fillGeometry;
    delete n.strokeGeometry;
    if (n.type === 'TEXT') delete n.derivedTextData;
    if (n.type === 'INSTANCE') delete n.derivedSymbolData;
  }

  /** The internal page, created if the file has none (holds variables). */
  internalPage(): NodeChange {
    const existing = this.doc.allPages.find((p) => isInternalPage(p.data));
    if (existing) return existing.data;
    return this.create('CANVAS', guidToString(this.doc.root.guid), undefined, {
      name: INTERNAL_PAGE_NAME,
      visible: false,
      opacity: 1,
      internalOnly: true,
    });
  }
}
