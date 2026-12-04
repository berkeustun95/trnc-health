// ─── Araç Kiralama: the ONE small copy of a partner photo (no Supabase image transformations: free-plan quota) ───
// Used by scripts/import-rental-photos.mjs, scripts/backfill-rental-small-photos.mjs and scripts/seed-araclar-preview.mjs.
// 720 px wide (the width the module asked the transform for), never enlarged, JPEG q70 mozjpeg. It serves the list cover,
// the request-sheet banner and its thumb (one URL). The Exif orientation is applied to the pixels FIRST: the resized copy
// carries no orientation tag. sharp writes no metadata unless asked; the shared stripper proves the output clean anyway.
// Stored only under partner/ (the nightly sweep never lists it): assertPartnerTarget refuses anything else.
import { stripImageMetadata, metadataFound } from '../../supabase/functions/_shared/image-metadata.mjs'
import { smallPhotoPath } from '../../constants/cars.js'

export const SMALL_WIDTH = 720
export const SMALL_QUALITY = 70
export const SMALL_CACHE = '31536000'

export async function makeSmallCopy(cleanBytes) {
  const { default: sharp } = await import('sharp')
  const bytes = await sharp(cleanBytes).rotate().resize({ width: SMALL_WIDTH, withoutEnlargement: true })
    .jpeg({ quality: SMALL_QUALITY, mozjpeg: true }).toBuffer()
  const left = metadataFound(bytes)
  if (left.found.length || left.gps) throw new Error('metadata left in the small copy')
  if (stripImageMetadata(bytes).bytes.length !== bytes.length) throw new Error('the small copy is not byte-clean')
  const m = await sharp(bytes).metadata()
  return { bytes, width: m.width, height: m.height }
}

// The small copy's path for an original, or a throw: no path, no extension, or outside partner/.
export function smallTarget(originalPath) {
  const t = smallPhotoPath(originalPath)
  if (!t) throw new Error('no small-copy path for this photo')
  if (!t.startsWith('partner/') || t.includes('..')) throw new Error('small copies live under partner/ only')
  return t
}
