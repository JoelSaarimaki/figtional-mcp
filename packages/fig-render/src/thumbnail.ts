import type { FigDocument, Rect } from '@figtional/fig-model';
import { svgToPng } from './png.js';
import { renderSvg } from './svg.js';

/** Longest side of a file thumbnail, in px (as in Figma's exports). */
export const THUMBNAIL_SIZE = 400;

/** Page background of a new Figma file (#1E1E1E). */
export const DEFAULT_PAGE_BACKGROUND = {
  r: 0.11764705926179886,
  g: 0.11764705926179886,
  b: 0.11764705926179886,
  a: 1,
};

export interface Thumbnail {
  png: Uint8Array;
  /** The meta.json `client_meta` fields that describe the thumbnail. */
  clientMeta: {
    background_color: { r: number; g: number; b: number; a: number };
    thumbnail_size: { width: number; height: number };
    render_coordinates: Rect;
  };
}

/**
 * The file thumbnail Figma writes into exports (thumbnail.png): the first page's visible top-level
 * layers, scaled so the longer side is 400 px, on a transparent background; the page colour is
 * recorded in meta.json. Figma records the drawn area as `render_coordinates` (checked against
 * Figma exports: it equals the union of the top-level layers' bounding boxes). A page without
 * layers gives an empty (transparent) image.
 */
export function renderThumbnail(doc: FigDocument): Thumbnail {
  const page = doc.pages[0];
  const c = page?.data.backgroundColor ?? DEFAULT_PAGE_BACKGROUND;
  const background_color = { r: c.r, g: c.g, b: c.b, a: 1 };
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const n of page?.children ?? []) {
    if (!n.visible) continue;
    const r = n.absoluteBoundingBox;
    if (![r.x, r.y, r.width, r.height].every(Number.isFinite)) continue;
    x0 = Math.min(x0, r.x);
    y0 = Math.min(y0, r.y);
    x1 = Math.max(x1, r.x + r.width);
    y1 = Math.max(y1, r.y + r.height);
  }
  if (!page || !(x1 > x0 && y1 > y0)) {
    const width = THUMBNAIL_SIZE;
    const height = Math.round(THUMBNAIL_SIZE * 0.6);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"></svg>`;
    return {
      png: svgToPng(svg, width, height).png,
      clientMeta: {
        background_color,
        thumbnail_size: { width, height },
        render_coordinates: { x: 0, y: 0, width, height },
      },
    };
  }
  const region = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  const scale = THUMBNAIL_SIZE / Math.max(region.width, region.height);
  const draw = (images: boolean) => {
    const { svg } = renderSvg(doc, page, { region, images, background: 'none' });
    return svgToPng(svg, region.width, region.height, scale, THUMBNAIL_SIZE);
  };
  let r: ReturnType<typeof svgToPng>;
  try {
    r = draw(true);
  } catch (e) {
    // A page with many large images can exceed the longest string JavaScript allows; draw it
    // without images then.
    if (!(e instanceof RangeError)) throw e;
    r = draw(false);
  }
  return {
    png: r.png,
    clientMeta: {
      background_color,
      thumbnail_size: { width: r.width, height: r.height },
      render_coordinates: region,
    },
  };
}
