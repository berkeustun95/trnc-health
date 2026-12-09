// ─── Gişe Kıbrıs events: the ONE small thumbnail of a mirrored poster (no Supabase image transformations: free-plan quota) ───
// Used by scripts/import-gisekibris-events.mjs (new posters) and scripts/backfill-gisekibris-thumbs.mjs (existing ones).
// Stored at utils/eventThumb.js eventThumbPath(poster) next to the poster; no events row ever points at it.
// JPEG, not WebP: the one format every image path renders on both platforms (expo-image and the plain RN Image on older binaries).
// The Exif orientation is applied first; transparency is flattened on white (a transparent poster must not render black).
import { stripImageMetadata, metadataFound } from '../../supabase/functions/_shared/image-metadata.mjs'
import { EVENT_THUMB_WIDTH } from '../../utils/eventThumb.js'

export { EVENT_THUMB_WIDTH }
export const EVENT_THUMB_QUALITY = 72
// Deliberately NOT a year: --remirror overwrites poster and thumb at the same path, so the thumb must not outlive the poster's own 3600 s.
export const EVENT_THUMB_CACHE = '3600'

export async function makeEventThumb(bytes, width = EVENT_THUMB_WIDTH) {
  const { default: sharp } = await import('sharp')
  const out = await sharp(bytes, { failOn: 'none' }).rotate().resize({ width, withoutEnlargement: true })
    .flatten({ background: '#ffffff' }).jpeg({ quality: EVENT_THUMB_QUALITY, mozjpeg: true }).toBuffer()
  const left = metadataFound(out)
  if (left.found.length || left.gps) throw new Error('metadata left in the thumbnail')
  if (stripImageMetadata(out).bytes.length !== out.length) throw new Error('the thumbnail is not byte-clean')
  const m = await sharp(out).metadata()
  return { bytes: out, width: m.width, height: m.height }
}
