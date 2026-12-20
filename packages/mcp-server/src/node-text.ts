/**
 * Plugin API node members: text content, typography, paragraphs, lists and styled ranges. Mixed
 * into the node class by createFigmaApi.
 *
 * Character styles live in textData: characterStyleIDs gives each character a style id, and
 * styleOverrideTable holds the fields each id sets over the node's own. Paragraph types and
 * indentation live in textData.lines (one entry per paragraph). Text inside an instance is
 * changed through overrides of the same fields (or of the text's component property).
 */
import { guidToString, parseGuid } from '@figtional/fig-format';
import { TEXT_LAYOUT_VERSIONS, styleWeight } from '@figtional/fig-model';
import { MIXED, paintFromPlugin, paintToPlugin } from './plugin-values.js';
import { FigtionalUnsupported } from './unsupported.js';
import { NodeMembers, type PluginRuntime } from './plugin-runtime.js';

/** Text style fields: setting one directly detaches the text style (as in Figma). */
const TEXT_STYLE_FIELDS = [
  'fontName',
  'fontSize',
  'lineHeight',
  'letterSpacing',
  'textCase',
  'textDecoration',
  'paragraphSpacing',
  'paragraphIndent',
];
const LINE_TYPE: Record<string, string> = {
  ORDERED: 'ORDERED_LIST',
  UNORDERED: 'UNORDERED_LIST',
  NONE: 'PLAIN',
};
const LIST_TYPE: Record<string, string> = { ORDERED_LIST: 'ORDERED', UNORDERED_LIST: 'UNORDERED' };

const plainLine = () => ({
  lineType: 'PLAIN',
  styleId: 0,
  indentationLevel: 0,
  sourceDirectionality: 'AUTO',
  listStartOffset: 0,
  isFirstLineOfList: false,
});

// ---------------------------------------------------------------- value conversions

const lineHeightToPlugin = (lh: any) => {
  if (!lh || (lh.units === 'PERCENT' && lh.value === 100)) return { unit: 'AUTO' };
  if (lh.units === 'RAW') return { unit: 'PERCENT', value: lh.value * 100 };
  if (lh.units === 'PIXELS') return { unit: 'PIXELS', value: lh.value };
  return { unit: 'PERCENT', value: lh.value };
};
const lineHeightFromPlugin = (v: any) => {
  if (!v || typeof v !== 'object')
    throw new Error('lineHeight must be an object like { unit: "PIXELS", value: 24 }');
  if (v.unit === 'AUTO') return { value: 100, units: 'PERCENT' };
  if (v.unit === 'PERCENT') return { value: Number(v.value ?? 100) / 100, units: 'RAW' };
  if (v.unit === 'PIXELS') return { value: Number(v.value ?? 0), units: 'PIXELS' };
  throw new Error(`Invalid lineHeight unit "${v.unit}"`);
};
const letterSpacingToPlugin = (ls: any) => {
  const v = ls ?? { value: 0, units: 'PERCENT' };
  return { unit: v.units === 'PIXELS' ? 'PIXELS' : 'PERCENT', value: v.value };
};
const letterSpacingFromPlugin = (v: any) => {
  if (!v || typeof v !== 'object')
    throw new Error('letterSpacing must be an object like { unit: "PERCENT", value: 0 }');
  return { value: Number(v.value), units: v.unit === 'PIXELS' ? 'PIXELS' : 'PERCENT' };
};
/** Decoration thickness and underline offset: { unit: 'AUTO' } or a length in px or % of the size. */
const lengthToPlugin = (v: any) =>
  v?.units === 'PIXELS' || v?.units === 'PERCENT' ? { unit: v.units, value: v.value } : { unit: 'AUTO' };
const lengthFromPlugin = (v: any, prop: string) => {
  if (!v || typeof v !== 'object')
    throw new Error(`${prop} must be an object like { unit: "PIXELS", value: 2 }`);
  if (v.unit === 'AUTO') return undefined;
  if (v.unit !== 'PIXELS' && v.unit !== 'PERCENT') throw new Error(`Invalid ${prop} unit "${v.unit}"`);
  return { value: Number(v.value), units: v.unit };
};
const hyperlinkToPlugin = (h: any) =>
  h?.url ? { type: 'URL', value: h.url } : h?.guid ? { type: 'NODE', value: guidToString(h.guid) } : null;

const enumCheck = (prop: string, v: unknown, allowed: string[]) => {
  if (!allowed.includes(v as string)) throw new Error(`Invalid ${prop} "${String(v)}"`);
};

export function textMembers(rt: PluginRuntime) {
  const {
    detachStyle,
    doc,
    dynamicPage,
    editRaw,
    flushLayout,
    isFontLoaded,
    requireFonts,
    scene,
    session,
    setTextProperty,
    styles,
    typeError,
  } = rt;

  const hyperlinkFromPlugin = (v: any) => {
    if (v === null) return undefined;
    if (v?.type === 'URL') return { url: String(v.value) };
    if (v?.type === 'NODE') {
      const guid = parseGuid(String(v.value));
      if (!guid || !doc.getNodeById(String(v.value)))
        throw new Error(`The node with id ${v.value} does not exist`);
      return { guid };
    }
    throw new Error('hyperlink must be null or { type: "URL" | "NODE", value: string }');
  };
  const fontRequired = (v: { family: string; style: string }) => {
    if (!v || typeof v.family !== 'string' || typeof v.style !== 'string')
      throw new Error('fontName must be an object like { family: "Inter", style: "Regular" }');
    if (!isFontLoaded(v))
      throw new Error(
        `Cannot use unloaded font "${v.family} ${v.style}". Please call figma.loadFontAsync({ family: "${v.family}", style: "${v.style}" }) and await the returned promise first.`,
      );
  };

  /** Plugin API name of a character property → how it is read from a node or style entry. */
  const CHAR_READERS: Record<string, (o: any) => unknown> = {
    fontName: (o) => ({ family: o.fontName?.family ?? 'Inter', style: o.fontName?.style ?? 'Regular' }),
    fontSize: (o) => o.fontSize ?? 12,
    fontWeight: (o) => styleWeight(o.fontName?.style ?? 'Regular'),
    fontStyle: (o) => o.fontName?.style ?? 'Regular',
    lineHeight: (o) => lineHeightToPlugin(o.lineHeight),
    letterSpacing: (o) => letterSpacingToPlugin(o.letterSpacing),
    textCase: (o) => o.textCase ?? 'ORIGINAL',
    textDecoration: (o) => o.textDecoration ?? 'NONE',
    textDecorationStyle: (o) => (deco(o) ? (o.textDecorationStyle ?? 'SOLID') : null),
    textDecorationOffset: (o) => (deco(o) ? lengthToPlugin(o.textUnderlineOffset) : null),
    textDecorationThickness: (o) => (deco(o) ? lengthToPlugin(o.textDecorationThickness) : null),
    textDecorationColor: (o) => {
      if (!deco(o)) return null;
      const p = (o.textDecorationFillPaints ?? []).find((x: any) => x.visible !== false);
      return p ? { value: paintToPlugin(doc, p) } : { value: 'AUTO' };
    },
    textDecorationSkipInk: (o) =>
      o.textDecoration === 'UNDERLINE' ? o.textDecorationSkipInk !== false : null,
    fills: (o) => (o.fillPaints ?? []).map((p: any) => paintToPlugin(doc, p)),
    hyperlink: (o) => hyperlinkToPlugin(o.hyperlink),
    textStyleId: (o) => styles.idFor(o, 'styleIdForText'),
    fillStyleId: (o) => styles.idFor(o, 'styleIdForFill'),
    openTypeFeatures: (o) => {
      const out: Record<string, boolean> = {};
      for (const f of o.toggledOnOTFeatures ?? []) out[f] = true;
      for (const f of o.toggledOffOTFeatures ?? []) out[f] = false;
      return out;
    },
    boundVariables: () => ({}),
  };
  const deco = (o: any) => o.textDecoration === 'UNDERLINE' || o.textDecoration === 'STRIKETHROUGH';
  const PARAGRAPH_FIELDS = [
    'listOptions',
    'indentation',
    'listSpacing',
    'paragraphIndent',
    'paragraphSpacing',
  ];

  return class TextMembers extends NodeMembers {
    // ------------------------------------------------ helpers
    requireText(prop: string) {
      if (this.type !== 'TEXT') throw typeError(prop, this.type);
    }
    /** The text's characters, style ids (one per character) and style table. */
    textState() {
      const td = this._d.textData ?? {};
      const chars: string = td.characters ?? '';
      const ids: number[] = [...(td.characterStyleIDs ?? [])];
      while (ids.length < chars.length) ids.push(0);
      ids.length = chars.length;
      const table: any[] = structuredClone(td.styleOverrideTable ?? []);
      const lines: any[] = structuredClone(td.lines ?? []);
      const paragraphs = chars.split('\n').length;
      while (lines.length < paragraphs) lines.push(plainLine());
      lines.length = paragraphs;
      return { chars, ids, table, lines };
    }
    /** The node's fields with a character's style entry applied. */
    styleAtChar(i: number, state = this.textState()) {
      const entry = state.table.find((o: any) => o.styleID === state.ids[i]);
      return entry ? { ...this._d, ...entry } : this._d;
    }
    checkRange(start: number, end: number, len: number) {
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > len || start >= end)
        throw new Error(
          `Expected a range with 0 <= start < end <= ${len}, got start ${start} and end ${end}`,
        );
    }
    /** Stores new text data: the characters' styles and paragraphs, and optionally new characters. */
    commitText(state: { chars: string; ids: number[]; table: any[]; lines: any[] }) {
      // Unused style entries go away; ids that are all 0 are stored as an empty list (as Figma does).
      const used = new Set(state.ids);
      const table = state.table.filter((o: any) => used.has(o.styleID) && o.styleID !== 0);
      const textData: any = {
        characters: state.chars,
        lines: state.lines,
        ...(table.length ? { characterStyleIDs: state.ids, styleOverrideTable: table } : {}),
      };
      const s = this._s;
      const d = this._d;
      if (s.isInstanceSublayer) {
        if (!setTextProperty(s, textData)) session.setOverride(s, { textData });
        return;
      }
      const fields: Record<string, unknown> = { textData };
      // Figma renames auto-named text layers to follow their content.
      if (
        state.chars !== (d.textData?.characters ?? '') &&
        d.autoRename !== false &&
        (d.name === (d.textData?.characters ?? '') || d.name === '' || d.autoRename === true)
      ) {
        fields.name = state.chars.slice(0, 100);
      }
      editRaw(this.id, fields, { text: true });
      delete session.raw(this.id).derivedTextData;
    }
    /**
     * Sets character fields on [start, end). Over the whole text they become the node's own and
     * leave the style entries; otherwise each touched style gets a copy with the fields. A field
     * set to undefined is removed (back to the node's value or Figma's default).
     */
    setRange(start: number, end: number, fields: Record<string, unknown>) {
      this.requireText('setRange');
      requireFonts(this._d);
      const state = this.textState();
      this.checkRange(start, end, state.chars.length);
      const keys = Object.keys(fields);
      const detachText = keys.some((k) => TEXT_STYLE_FIELDS.includes(k)) && !keys.includes('styleIdForText');
      const detachFill = keys.includes('fillPaints') && !keys.includes('styleIdForFill');
      if (detachText) fields = { ...fields, styleIdForText: undefined };
      if (detachFill) fields = { ...fields, styleIdForFill: undefined };
      const set = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
      const unset = Object.keys(fields).filter((k) => fields[k] === undefined);
      if (start === 0 && end === state.chars.length) {
        const s = this._s;
        if (s.isInstanceSublayer) {
          const stuck = unset.filter(
            (k) => k !== 'styleIdForText' && k !== 'styleIdForFill' && this._d[k] !== undefined,
          );
          if (stuck.length)
            throw new FigtionalUnsupported(`resetting ${stuck.join(', ')} to its default inside an instance`);
          if (Object.keys(set).length) editRaw(this.id, set, { text: true });
        } else {
          const raw = session.raw(this.id);
          if (Object.keys(set).length) editRaw(this.id, set, { text: true });
          for (const k of unset) {
            if (k === 'styleIdForText' || k === 'styleIdForFill') detachStyle(this.id, k);
            else delete raw[k];
          }
          session.markText(this.id);
        }
        // The whole text has the value now: style entries no longer set these fields.
        const after = this.textState();
        if (after.table.some((o: any) => keys.some((k) => k in o))) {
          for (const o of after.table) for (const k of keys) delete o[k];
          this.commitText(after);
        }
        return;
      }
      const remap = new Map<number, number>();
      let next = Math.max(0, ...state.table.map((o: any) => o.styleID)) + 1;
      for (let i = start; i < end; i++) {
        const old = state.ids[i]!;
        let nid = remap.get(old);
        if (nid === undefined) {
          nid = next++;
          const entry: any = { ...structuredClone(state.table.find((o: any) => o.styleID === old) ?? {}) };
          Object.assign(entry, structuredClone(set), { styleID: nid });
          for (const k of unset) delete entry[k];
          state.table.push(entry);
          remap.set(old, nid);
        }
        state.ids[i] = nid;
      }
      this.commitText(state);
    }
    /** A character property over [start, end): its value, or figma.mixed if it varies. */
    getRange(prop: string, start: number, end: number): any {
      this.requireText(`getRange${prop[0]!.toUpperCase()}${prop.slice(1)}`);
      const state = this.textState();
      this.checkRange(start, end, state.chars.length);
      const read = CHAR_READERS[prop]!;
      let value: unknown;
      let key: string | undefined;
      for (let i = start; i < end; i++) {
        const v = read(this.styleAtChar(i, state));
        const k = JSON.stringify(v);
        if (key === undefined) {
          key = k;
          value = v;
        } else if (k !== key) return MIXED;
      }
      return value;
    }
    /** A character property of the whole text (figma.mixed if it varies). */
    whole(prop: string): any {
      this.requireText(prop);
      const len = (this._d.textData?.characters ?? '').length;
      return len ? this.getRange(prop, 0, len) : CHAR_READERS[prop]!(this._d);
    }
    /** Sets a character property on the whole text (an empty text takes it as its own). */
    setWhole(prop: string, fields: Record<string, unknown>) {
      this.requireText(prop);
      requireFonts(this._d);
      const len = (this._d.textData?.characters ?? '').length;
      if (len) {
        this.setRange(0, len, fields);
        return;
      }
      const set = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
      if (Object.keys(set).length) editRaw(this.id, set, { text: true });
      if (Object.keys(set).some((k) => TEXT_STYLE_FIELDS.includes(k))) detachStyle(this.id, 'styleIdForText');
    }
    /** Indexes of the paragraphs that [start, end) touches. */
    paragraphsIn(start: number, end: number, chars: string): number[] {
      const out: number[] = [];
      let p = 0;
      let pStart = 0;
      for (const para of chars.split('\n')) {
        const pEnd = pStart + para.length;
        if (pStart < end && pEnd + 1 > start) out.push(p);
        pStart = pEnd + 1;
        p++;
      }
      return out;
    }
    /** A node-wide paragraph field set through a range: only over every paragraph of the text. */
    setParagraphField(method: string, start: number, end: number, field: string, value: number) {
      this.requireText(method);
      const { chars } = this.textState();
      this.checkRange(start, end, chars.length);
      if (this.paragraphsIn(start, end, chars).length !== chars.split('\n').length)
        throw new FigtionalUnsupported(
          `${method} on some paragraphs of a text`,
          'Set it on a range that covers every paragraph (or on the node itself).',
        );
      requireFonts(this._d);
      editRaw(this.id, { [field]: Number(value) }, { text: true });
      if (TEXT_STYLE_FIELDS.includes(field)) detachStyle(this.id, 'styleIdForText');
    }

    // ------------------------------------------------ content
    get autoRename(): boolean {
      this.requireText('autoRename');
      return this._d.autoRename !== false;
    }
    set autoRename(v: boolean) {
      this.requireText('autoRename');
      editRaw(this.id, { autoRename: !!v });
    }
    get characters() {
      this.requireText('characters');
      return this._d.textData?.characters ?? '';
    }
    /** New characters take the style of the old first character (as in Figma). */
    set characters(v: string) {
      this.requireText('characters');
      requireFonts(this._d);
      const text = String(v);
      const state = this.textState();
      const first = state.ids[0] ?? 0;
      this.commitText({
        chars: text,
        ids: new Array(text.length).fill(first),
        table: state.table.filter((o: any) => o.styleID === first),
        lines: text.split('\n').map(plainLine),
      });
    }
    /** Inserts characters with the style of the character before (or after) the insertion point. */
    insertCharacters(start: number, chars: string, useStyle: 'BEFORE' | 'AFTER' = 'BEFORE') {
      this.requireText('insertCharacters');
      requireFonts(this._d);
      const state = this.textState();
      const len = state.chars.length;
      if (!Number.isInteger(start) || start < 0 || start > len)
        throw new Error(`Expected 0 <= start <= ${len}, got ${start}`);
      enumCheck('useStyle', useStyle, ['BEFORE', 'AFTER']);
      const text = String(chars);
      const from = useStyle === 'AFTER' ? (start < len ? start : len - 1) : start > 0 ? start - 1 : 0;
      const id = state.ids[from] ?? 0;
      // A line break splits its paragraph: the new paragraphs keep its type and indentation.
      const p = state.chars.slice(0, start).split('\n').length - 1;
      const breaks = text.split('\n').length - 1;
      const copies = Array.from({ length: breaks }, () => ({ ...state.lines[p], isFirstLineOfList: false }));
      state.lines.splice(p + 1, 0, ...copies);
      state.ids.splice(start, 0, ...new Array(text.length).fill(id));
      state.chars = state.chars.slice(0, start) + text + state.chars.slice(start);
      this.commitText(state);
    }
    deleteCharacters(start: number, end: number) {
      this.requireText('deleteCharacters');
      requireFonts(this._d);
      const state = this.textState();
      this.checkRange(start, end, state.chars.length);
      // Deleting a line break joins two paragraphs; the first one's type stays.
      const p = state.chars.slice(0, start).split('\n').length - 1;
      const breaks = state.chars.slice(start, end).split('\n').length - 1;
      state.lines.splice(p + 1, breaks);
      state.ids.splice(start, end - start);
      state.chars = state.chars.slice(0, start) + state.chars.slice(end);
      this.commitText(state);
    }
    get hasMissingFont() {
      return false;
    }

    // ------------------------------------------------ character properties (whole text)
    get fontName(): any {
      return this.whole('fontName');
    }
    set fontName(v: { family: string; style: string }) {
      this.requireText('fontName');
      fontRequired(v);
      this.setWhole('fontName', { fontName: { family: v.family, style: v.style, postscript: '' } });
    }
    get fontSize() {
      return this.whole('fontSize');
    }
    set fontSize(v: number) {
      if (!(Number(v) >= 1)) throw new Error('fontSize must be at least 1');
      this.setWhole('fontSize', { fontSize: Number(v) });
    }
    get fontWeight() {
      return this.whole('fontWeight');
    }
    get lineHeight() {
      return this.whole('lineHeight');
    }
    set lineHeight(v: { unit: string; value?: number }) {
      this.setWhole('lineHeight', { lineHeight: lineHeightFromPlugin(v) });
    }
    get letterSpacing() {
      return this.whole('letterSpacing');
    }
    set letterSpacing(v: { unit: string; value: number }) {
      this.setWhole('letterSpacing', { letterSpacing: letterSpacingFromPlugin(v) });
    }
    get textCase() {
      return this.whole('textCase');
    }
    set textCase(v: string) {
      enumCheck('textCase', v, ['ORIGINAL', 'UPPER', 'LOWER', 'TITLE', 'SMALL_CAPS', 'SMALL_CAPS_FORCED']);
      this.setWhole('textCase', { textCase: v });
    }
    get textDecoration() {
      return this.whole('textDecoration');
    }
    set textDecoration(v: string) {
      enumCheck('textDecoration', v, ['NONE', 'UNDERLINE', 'STRIKETHROUGH']);
      this.setWhole('textDecoration', { textDecoration: v });
    }
    get textDecorationStyle() {
      return this.whole('textDecorationStyle');
    }
    set textDecorationStyle(v: string) {
      enumCheck('textDecorationStyle', v, ['SOLID', 'WAVY', 'DOTTED']);
      this.setWhole('textDecorationStyle', { textDecorationStyle: v });
    }
    get textDecorationOffset() {
      return this.whole('textDecorationOffset');
    }
    set textDecorationOffset(v: any) {
      this.setWhole('textDecorationOffset', {
        textUnderlineOffset: lengthFromPlugin(v, 'textDecorationOffset'),
      });
    }
    get textDecorationThickness() {
      return this.whole('textDecorationThickness');
    }
    set textDecorationThickness(v: any) {
      this.setWhole('textDecorationThickness', {
        textDecorationThickness: lengthFromPlugin(v, 'textDecorationThickness'),
      });
    }
    get textDecorationColor() {
      return this.whole('textDecorationColor');
    }
    set textDecorationColor(v: any) {
      this.setWhole('textDecorationColor', { textDecorationFillPaints: this.decorationPaints(v) });
    }
    decorationPaints(v: any) {
      if (!v || typeof v !== 'object' || !('value' in v))
        throw new Error('textDecorationColor must be { value: "AUTO" } or { value: SolidPaint }');
      return v.value === 'AUTO' ? undefined : [paintFromPlugin(doc, v.value, '.value')];
    }
    get textDecorationSkipInk() {
      return this.whole('textDecorationSkipInk');
    }
    set textDecorationSkipInk(v: boolean) {
      this.setWhole('textDecorationSkipInk', { textDecorationSkipInk: !!v });
    }
    get hyperlink() {
      return this.whole('hyperlink');
    }
    set hyperlink(v: any) {
      this.setWhole('hyperlink', { hyperlink: hyperlinkFromPlugin(v) });
    }
    get openTypeFeatures() {
      return this.whole('openTypeFeatures');
    }

    // ------------------------------------------------ paragraph and box properties
    get textAlignHorizontal() {
      this.requireText('textAlignHorizontal');
      return this._d.textAlignHorizontal ?? 'LEFT';
    }
    set textAlignHorizontal(v: string) {
      this.requireText('textAlignHorizontal');
      enumCheck('textAlignHorizontal', v, ['LEFT', 'CENTER', 'RIGHT', 'JUSTIFIED']);
      requireFonts(this._d);
      editRaw(this.id, { textAlignHorizontal: v }, { text: true });
    }
    get textAlignVertical() {
      this.requireText('textAlignVertical');
      return this._d.textAlignVertical ?? 'TOP';
    }
    set textAlignVertical(v: string) {
      this.requireText('textAlignVertical');
      enumCheck('textAlignVertical', v, ['TOP', 'CENTER', 'BOTTOM']);
      requireFonts(this._d);
      editRaw(this.id, { textAlignVertical: v }, { text: true });
    }
    get textAutoResize() {
      this.requireText('textAutoResize');
      return this._d.textAutoResize ?? 'NONE';
    }
    set textAutoResize(v: string) {
      this.requireText('textAutoResize');
      requireFonts(this._d);
      enumCheck('textAutoResize', v, ['NONE', 'WIDTH_AND_HEIGHT', 'HEIGHT', 'TRUNCATE']);
      // Figma sizes text as soon as it changes: the new mode starts from that size (e.g. HEIGHT keeps
      // the width the text had), not from a size measured later.
      flushLayout();
      editRaw(this.id, { textAutoResize: v === 'TRUNCATE' ? 'NONE' : v }, { text: true });
    }
    get textTruncation(): string {
      this.requireText('textTruncation');
      return this._d.textTruncation ?? 'DISABLED';
    }
    set textTruncation(v: string) {
      this.requireText('textTruncation');
      enumCheck('textTruncation', v, ['DISABLED', 'ENDING']);
      requireFonts(this._d);
      editRaw(this.id, { textTruncation: v }, { text: true });
    }
    get maxLines(): number | null {
      this.requireText('maxLines');
      return this._d.maxLines ?? null;
    }
    set maxLines(v: number | null) {
      this.requireText('maxLines');
      requireFonts(this._d);
      if (v === null) {
        if (scene(this.id).isInstanceSublayer)
          throw new FigtionalUnsupported('clearing maxLines inside an instance');
        delete session.raw(this.id).maxLines;
        session.markText(this.id);
        return;
      }
      if (!Number.isInteger(v) || v < 1) throw new Error('maxLines must be a positive integer or null');
      editRaw(this.id, { maxLines: v }, { text: true });
    }
    get paragraphSpacing(): number {
      this.requireText('paragraphSpacing');
      return this._d.paragraphSpacing ?? 0;
    }
    set paragraphSpacing(v: number) {
      this.requireText('paragraphSpacing');
      requireFonts(this._d);
      editRaw(this.id, { paragraphSpacing: Number(v) }, { text: true });
      detachStyle(this.id, 'styleIdForText');
    }
    get paragraphIndent(): number {
      this.requireText('paragraphIndent');
      return this._d.paragraphIndent ?? 0;
    }
    set paragraphIndent(v: number) {
      this.requireText('paragraphIndent');
      requireFonts(this._d);
      editRaw(this.id, { paragraphIndent: Number(v) }, { text: true });
      detachStyle(this.id, 'styleIdForText');
    }
    get listSpacing(): number {
      this.requireText('listSpacing');
      return this._d.listSpacing ?? 0;
    }
    set listSpacing(v: number) {
      this.requireText('listSpacing');
      requireFonts(this._d);
      editRaw(this.id, { listSpacing: Number(v) }, { text: true });
    }
    get leadingTrim(): string {
      this.requireText('leadingTrim');
      return this._d.leadingTrim ?? 'NONE';
    }
    set leadingTrim(v: string) {
      this.requireText('leadingTrim');
      enumCheck('leadingTrim', v, ['NONE', 'CAP_HEIGHT']);
      requireFonts(this._d);
      editRaw(this.id, { leadingTrim: v }, { text: true });
      // Figma applies the trim only to text of layout version 5 and up; it raises the version
      // when the trim is set, as here.
      if (
        !this._s.isInstanceSublayer &&
        (this._d.textUserLayoutVersion ?? 0) < TEXT_LAYOUT_VERSIONS.textUserLayoutVersion
      )
        Object.assign(session.raw(this.id), TEXT_LAYOUT_VERSIONS);
    }
    get hangingPunctuation(): boolean {
      this.requireText('hangingPunctuation');
      return this._d.hangingPunctuation === true;
    }
    set hangingPunctuation(v: boolean) {
      this.requireText('hangingPunctuation');
      requireFonts(this._d);
      editRaw(this.id, { hangingPunctuation: !!v }, { text: true });
    }
    get hangingList(): boolean {
      this.requireText('hangingList');
      return this._d.hangingList === true;
    }
    set hangingList(v: boolean) {
      this.requireText('hangingList');
      requireFonts(this._d);
      editRaw(this.id, { hangingList: !!v }, { text: true });
    }
    get textWrapStyle(): string {
      this.requireText('textWrapStyle');
      return this._d.textWrapStyle ?? 'AUTO';
    }
    set textWrapStyle(v: string) {
      this.requireText('textWrapStyle');
      enumCheck('textWrapStyle', v, ['AUTO', 'BALANCE', 'PRETTY']);
      requireFonts(this._d);
      editRaw(this.id, { textWrapStyle: v }, { text: true });
    }

    // ------------------------------------------------ styled segments
    getStyledTextSegments(fields: string[], start?: number, end?: number) {
      this.requireText('getStyledTextSegments');
      if (!Array.isArray(fields)) throw new Error('getStyledTextSegments expects an array of field names');
      for (const f of fields)
        if (!(f in CHAR_READERS) && !PARAGRAPH_FIELDS.includes(f) && f !== 'textStyleOverrides')
          throw new Error(`Invalid field for getStyledTextSegments: "${f}"`);
      const state = this.textState();
      const len = state.chars.length;
      const from = start ?? 0;
      const to = end ?? len;
      if (!len) {
        const seg: any = { characters: '', start: 0, end: 0 };
        for (const f of fields) if (f in CHAR_READERS) seg[f] = CHAR_READERS[f]!(this._d);
        return [seg];
      }
      this.checkRange(from, to, len);
      const paragraphOf: number[] = [];
      state.chars.split('\n').forEach((p, i) => {
        for (let k = 0; k <= p.length; k++) paragraphOf.push(i);
      });
      const valueAt = (i: number, f: string): unknown => {
        if (f in CHAR_READERS) return CHAR_READERS[f]!(this.styleAtChar(i, state));
        const line = state.lines[paragraphOf[i]!] ?? plainLine();
        if (f === 'listOptions') return { type: LIST_TYPE[line.lineType] ?? 'NONE' };
        if (f === 'indentation') return line.indentationLevel ?? 0;
        if (f === 'textStyleOverrides') return [];
        return this[f];
      };
      // Segments are runs where every requested field has the same value (as in Figma).
      const segs: any[] = [];
      let segStart = from;
      let key = '';
      for (let i = from; i <= to; i++) {
        const k = i < to ? JSON.stringify(fields.map((f) => valueAt(i, f))) : '\u0000end';
        if (i === from) key = k;
        else if (k !== key) {
          const seg: any = { characters: state.chars.slice(segStart, i), start: segStart, end: i };
          for (const f of fields) seg[f] = valueAt(segStart, f);
          segs.push(seg);
          segStart = i;
          key = k;
        }
      }
      return segs;
    }

    // ------------------------------------------------ ranges: character properties
    getRangeFontName(start: number, end: number) {
      return this.getRange('fontName', start, end);
    }
    setRangeFontName(start: number, end: number, v: { family: string; style: string }) {
      this.requireText('setRangeFontName');
      fontRequired(v);
      this.setRange(start, end, { fontName: { family: v.family, style: v.style, postscript: '' } });
    }
    getRangeAllFontNames(start: number, end: number) {
      this.requireText('getRangeAllFontNames');
      const seen = new Map<string, { family: string; style: string }>();
      for (const s of this.getStyledTextSegments(['fontName'], start, end))
        seen.set(`${s.fontName.family}\u0000${s.fontName.style}`, s.fontName);
      return [...seen.values()];
    }
    getRangeFontSize(start: number, end: number) {
      return this.getRange('fontSize', start, end);
    }
    setRangeFontSize(start: number, end: number, v: number) {
      this.requireText('setRangeFontSize');
      if (!(Number(v) >= 1)) throw new Error('fontSize must be at least 1');
      this.setRange(start, end, { fontSize: Number(v) });
    }
    getRangeFontWeight(start: number, end: number) {
      return this.getRange('fontWeight', start, end);
    }
    getRangeLineHeight(start: number, end: number) {
      return this.getRange('lineHeight', start, end);
    }
    setRangeLineHeight(start: number, end: number, v: any) {
      this.requireText('setRangeLineHeight');
      this.setRange(start, end, { lineHeight: lineHeightFromPlugin(v) });
    }
    getRangeLetterSpacing(start: number, end: number) {
      return this.getRange('letterSpacing', start, end);
    }
    setRangeLetterSpacing(start: number, end: number, v: any) {
      this.requireText('setRangeLetterSpacing');
      this.setRange(start, end, { letterSpacing: letterSpacingFromPlugin(v) });
    }
    getRangeTextCase(start: number, end: number) {
      return this.getRange('textCase', start, end);
    }
    setRangeTextCase(start: number, end: number, v: string) {
      this.requireText('setRangeTextCase');
      enumCheck('textCase', v, ['ORIGINAL', 'UPPER', 'LOWER', 'TITLE', 'SMALL_CAPS', 'SMALL_CAPS_FORCED']);
      this.setRange(start, end, { textCase: v });
    }
    getRangeTextDecoration(start: number, end: number) {
      return this.getRange('textDecoration', start, end);
    }
    setRangeTextDecoration(start: number, end: number, v: string) {
      this.requireText('setRangeTextDecoration');
      enumCheck('textDecoration', v, ['NONE', 'UNDERLINE', 'STRIKETHROUGH']);
      this.setRange(start, end, { textDecoration: v });
    }
    getRangeTextDecorationStyle(start: number, end: number) {
      return this.getRange('textDecorationStyle', start, end);
    }
    setRangeTextDecorationStyle(start: number, end: number, v: string) {
      this.requireText('setRangeTextDecorationStyle');
      enumCheck('textDecorationStyle', v, ['SOLID', 'WAVY', 'DOTTED']);
      this.setRange(start, end, { textDecorationStyle: v });
    }
    getRangeTextDecorationOffset(start: number, end: number) {
      return this.getRange('textDecorationOffset', start, end);
    }
    setRangeTextDecorationOffset(start: number, end: number, v: any) {
      this.requireText('setRangeTextDecorationOffset');
      this.setRange(start, end, { textUnderlineOffset: lengthFromPlugin(v, 'textDecorationOffset') });
    }
    getRangeTextDecorationThickness(start: number, end: number) {
      return this.getRange('textDecorationThickness', start, end);
    }
    setRangeTextDecorationThickness(start: number, end: number, v: any) {
      this.requireText('setRangeTextDecorationThickness');
      this.setRange(start, end, { textDecorationThickness: lengthFromPlugin(v, 'textDecorationThickness') });
    }
    getRangeTextDecorationColor(start: number, end: number) {
      return this.getRange('textDecorationColor', start, end);
    }
    setRangeTextDecorationColor(start: number, end: number, v: any) {
      this.requireText('setRangeTextDecorationColor');
      this.setRange(start, end, { textDecorationFillPaints: this.decorationPaints(v) });
    }
    getRangeTextDecorationSkipInk(start: number, end: number) {
      return this.getRange('textDecorationSkipInk', start, end);
    }
    setRangeTextDecorationSkipInk(start: number, end: number, v: boolean) {
      this.requireText('setRangeTextDecorationSkipInk');
      this.setRange(start, end, { textDecorationSkipInk: !!v });
    }
    getRangeHyperlink(start: number, end: number) {
      return this.getRange('hyperlink', start, end);
    }
    setRangeHyperlink(start: number, end: number, v: any) {
      this.requireText('setRangeHyperlink');
      this.setRange(start, end, { hyperlink: hyperlinkFromPlugin(v) });
    }
    getRangeOpenTypeFeatures(start: number, end: number) {
      return this.getRange('openTypeFeatures', start, end);
    }
    getRangeFills(start: number, end: number) {
      return this.getRange('fills', start, end);
    }
    setRangeFills(start: number, end: number, v: any[]) {
      this.requireText('setRangeFills');
      if (!Array.isArray(v)) throw new Error('fills must be an array of paints');
      this.setRange(start, end, { fillPaints: v.map((p, i) => paintFromPlugin(doc, p, `[${i}]`)) });
    }
    getRangeTextStyleId(start: number, end: number) {
      return this.getRange('textStyleId', start, end);
    }
    setRangeTextStyleId(_start: number, _end: number, _id: string) {
      throw dynamicPage('setRangeTextStyleId', 'setRangeTextStyleIdAsync');
    }
    async setRangeTextStyleIdAsync(start: number, end: number, id: string) {
      this.requireText('setRangeTextStyleIdAsync');
      this.setRange(
        start,
        end,
        id ? styles.valuesFor('styleIdForText', String(id)) : { styleIdForText: undefined },
      );
    }
    getRangeFillStyleId(start: number, end: number) {
      return this.getRange('fillStyleId', start, end);
    }
    setRangeFillStyleId(_start: number, _end: number, _id: string) {
      throw dynamicPage('setRangeFillStyleId', 'setRangeFillStyleIdAsync');
    }
    async setRangeFillStyleIdAsync(start: number, end: number, id: string) {
      this.requireText('setRangeFillStyleIdAsync');
      this.setRange(
        start,
        end,
        id ? styles.valuesFor('styleIdForFill', String(id)) : { styleIdForFill: undefined },
      );
    }
    getRangeBoundVariable(_start: number, _end: number, _field: string) {
      throw new FigtionalUnsupported('getRangeBoundVariable (variables bound to part of a text)');
    }
    setRangeBoundVariable(_start: number, _end: number, _field: string, _variable: unknown) {
      throw new FigtionalUnsupported('setRangeBoundVariable (variables bound to part of a text)');
    }

    // ------------------------------------------------ ranges: paragraphs and lists
    getRangeListOptions(start: number, end: number) {
      this.requireText('getRangeListOptions');
      const state = this.textState();
      this.checkRange(start, end, state.chars.length);
      const types = new Set(
        this.paragraphsIn(start, end, state.chars).map((p) => LIST_TYPE[state.lines[p]?.lineType] ?? 'NONE'),
      );
      return types.size === 1 ? { type: [...types][0] } : MIXED;
    }
    setRangeListOptions(start: number, end: number, v: { type: string }) {
      this.requireText('setRangeListOptions');
      enumCheck('listOptions.type', v?.type, ['ORDERED', 'UNORDERED', 'NONE']);
      requireFonts(this._d);
      const state = this.textState();
      this.checkRange(start, end, state.chars.length);
      const type = LINE_TYPE[v.type]!;
      const ps = this.paragraphsIn(start, end, state.chars);
      for (const p of ps) {
        const line = state.lines[p];
        const prev = state.lines[p - 1];
        line.lineType = type;
        if (type === 'PLAIN') {
          line.indentationLevel = 0;
          line.isFirstLineOfList = false;
        } else {
          line.indentationLevel = Math.max(1, line.indentationLevel ?? 0);
          line.isFirstLineOfList = !prev || prev.lineType !== type;
        }
      }
      // The paragraph after the range starts a new list if its type differs now.
      const after = state.lines[ps[ps.length - 1]! + 1];
      if (after && after.lineType !== 'PLAIN') after.isFirstLineOfList = after.lineType !== type;
      this.commitText(state);
    }
    getRangeIndentation(start: number, end: number) {
      this.requireText('getRangeIndentation');
      const state = this.textState();
      this.checkRange(start, end, state.chars.length);
      const levels = new Set(
        this.paragraphsIn(start, end, state.chars).map((p) => state.lines[p]?.indentationLevel ?? 0),
      );
      return levels.size === 1 ? [...levels][0] : MIXED;
    }
    setRangeIndentation(start: number, end: number, level: number) {
      this.requireText('setRangeIndentation');
      if (!Number.isInteger(level) || level < 0)
        throw new Error('indentation must be a non-negative integer');
      requireFonts(this._d);
      const state = this.textState();
      this.checkRange(start, end, state.chars.length);
      for (const p of this.paragraphsIn(start, end, state.chars)) state.lines[p].indentationLevel = level;
      this.commitText(state);
    }
    getRangeListSpacing(start: number, end: number) {
      this.requireText('getRangeListSpacing');
      this.checkRange(start, end, this.characters.length);
      return this.listSpacing;
    }
    setRangeListSpacing(start: number, end: number, v: number) {
      this.setParagraphField('setRangeListSpacing', start, end, 'listSpacing', v);
    }
    getRangeParagraphIndent(start: number, end: number) {
      this.requireText('getRangeParagraphIndent');
      this.checkRange(start, end, this.characters.length);
      return this.paragraphIndent;
    }
    setRangeParagraphIndent(start: number, end: number, v: number) {
      this.setParagraphField('setRangeParagraphIndent', start, end, 'paragraphIndent', v);
    }
    getRangeParagraphSpacing(start: number, end: number) {
      this.requireText('getRangeParagraphSpacing');
      this.checkRange(start, end, this.characters.length);
      return this.paragraphSpacing;
    }
    setRangeParagraphSpacing(start: number, end: number, v: number) {
      this.setParagraphField('setRangeParagraphSpacing', start, end, 'paragraphSpacing', v);
    }
    getRangeTextWrapStyle(start: number, end: number) {
      this.requireText('getRangeTextWrapStyle');
      this.checkRange(start, end, this.characters.length);
      return this.textWrapStyle;
    }
    setRangeTextWrapStyle(start: number, end: number, v: string) {
      this.requireText('setRangeTextWrapStyle');
      const { chars } = this.textState();
      this.checkRange(start, end, chars.length);
      if (this.paragraphsIn(start, end, chars).length !== chars.split('\n').length)
        throw new FigtionalUnsupported('setRangeTextWrapStyle on some paragraphs of a text');
      this.textWrapStyle = v;
    }
  };
}
