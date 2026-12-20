import { CANVAS_ENTRY, IMAGES_DIR, META_ENTRY, type FigMeta } from './fig-file.js';
import { compressChunk, decompressChunk, serializeFigKiwi } from './fig-kiwi.js';
import { FIGMA_SCHEMA } from './figma-schema.js';
import { compileSchema, decodeSchema } from './kiwi.js';
import type { Message, NodeChange } from './types.js';
import { METHOD_DEFLATE, METHOD_STORED, writeZip } from './zip.js';

const IDENTITY = { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 };

/** Page background of a new Figma file (#1E1E1E). */
const PAGE_BACKGROUND = { r: 0.11764705926179886, g: 0.11764705926179886, b: 0.11764705926179886, a: 1 };

/**
 * The bytes of a new, empty .fig file named `name`: the document, one page ("Page 1") and the
 * hidden internal page, as in a new Figma design file. It is written with the Figma schema in
 * figma-schema.ts, and has no thumbnail (callers can add one, see renderThumbnail in fig-render).
 */
export function blankFigFile(name: string): Uint8Array {
  const schemaChunk = Uint8Array.from(Buffer.from(FIGMA_SCHEMA.chunk, 'base64'));
  const compiled = compileSchema(decodeSchema(decompressChunk(schemaChunk).data));
  const common = {
    phase: 'CREATED',
    visible: true,
    opacity: 1,
    transform: IDENTITY,
    strokeWeight: 0,
    strokeAlign: 'CENTER',
    strokeJoin: 'BEVEL',
  };
  const documentGuid = { sessionID: 0, localID: 0 };
  const nodeChanges: NodeChange[] = [
    { guid: documentGuid, ...common, type: 'DOCUMENT', name: 'Document', documentColorProfile: 'SRGB' },
    {
      guid: { sessionID: 0, localID: 1 },
      ...common,
      parentIndex: { guid: documentGuid, position: '!' },
      type: 'CANVAS',
      name: 'Page 1',
      backgroundOpacity: 1,
      backgroundColor: PAGE_BACKGROUND,
      backgroundEnabled: true,
    },
    {
      guid: { sessionID: 0, localID: 2 },
      ...common,
      parentIndex: { guid: documentGuid, position: '~' },
      type: 'CANVAS',
      name: 'Internal Only Canvas',
      visible: false,
      internalOnly: true,
    },
  ] as NodeChange[];
  const message: Message = {
    type: 'NODE_CHANGES',
    sessionID: 0,
    ackID: 0,
    nodeChanges,
    blobs: [],
  };
  const canvas = serializeFigKiwi({
    magic: FIGMA_SCHEMA.magic,
    version: FIGMA_SCHEMA.version,
    chunks: [schemaChunk, compressChunk(compiled.encodeMessage(message), 'zstd')],
  });
  const meta: FigMeta = {
    client_meta: { background_color: PAGE_BACKGROUND },
    file_name: name,
    developer_related_links: [],
    exported_at: new Date().toISOString(),
  };
  const parts: Uint8Array[] = [];
  writeZip(
    [
      { name: CANVAS_ENTRY, data: canvas, method: METHOD_STORED },
      { name: META_ENTRY, data: new TextEncoder().encode(JSON.stringify(meta)), method: METHOD_DEFLATE },
      { name: IMAGES_DIR, data: new Uint8Array(0), method: METHOD_STORED },
    ],
    { write: (b) => parts.push(b) },
  );
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
