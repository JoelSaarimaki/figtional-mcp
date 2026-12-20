/**
 * Keeps a file's thumbnail (thumbnail.png and its meta.json fields) in step with its first page,
 * so a file Figtional edited shows the right preview when it is imported into Figma.
 */
import type { FigArchive, FigMeta } from '@figtional/fig-format';
import type { FigDocument } from '@figtional/fig-model';
import { renderThumbnail } from '@figtional/fig-render';

/** True when an edit of these nodes can change what the thumbnail shows (the first page). */
export function touchesThumbnail(doc: FigDocument, changedIds: Iterable<string>): boolean {
  const first = doc.pages[0];
  if (!first) return false;
  for (const id of changedIds) {
    const node = doc.getNodeById(id);
    // Pages, removed layers and nodes outside pages (variables, styles) may change it too.
    if (!node || node.figType === 'CANVAS' || node.figType === 'DOCUMENT') return true;
    const page = node.page;
    if (!page || page.id === first.id) return true;
  }
  return false;
}

/**
 * The thumbnail and meta.json for saving `doc`, or nothing to keep the stored ones (when drawing
 * fails: a thumbnail must never stop a save).
 *
 * A custom thumbnail ("Set as thumbnail" on a frame) isn't stored in .fig files: Figma's exports
 * still carry the whole-page thumbnail drawn here (checked with an export that has one).
 */
export function thumbnailUpdate(
  doc: FigDocument,
  archive: FigArchive,
): { thumbnail: Uint8Array; meta: FigMeta } | undefined {
  try {
    const t = renderThumbnail(doc);
    const meta = archive.meta();
    return {
      thumbnail: t.png,
      meta: { ...meta, client_meta: { ...meta.client_meta, ...t.clientMeta } },
    };
  } catch {
    return undefined;
  }
}
