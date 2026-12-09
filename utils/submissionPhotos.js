// Photos of a place that is still pending/rejected live in the PRIVATE `place-submissions` bucket,
// at the same path as the place-photos public URL stored on the row (20261264). Owner and admins
// view them through short-lived signed URLs; anything not found there (published, legacy) keeps
// its original URL.
import { supabase } from '../lib/supabase'

const MARK = '/storage/v1/object/public/place-photos/'

export function placePhotoPath(url) {
  if (typeof url !== 'string') return null
  const i = url.indexOf(MARK)
  if (i === -1) return null
  try { return decodeURIComponent(url.slice(i + MARK.length).split('?')[0]) } catch { return null }
}

// { [originalUrl]: signedUrl } for the urls that exist in place-submissions; others are absent.
export async function signedSubmissionUrls(urls) {
  const byPath = {}
  for (const u of urls || []) {
    const p = placePhotoPath(u)
    if (p) byPath[p] = u
  }
  const paths = Object.keys(byPath)
  if (!paths.length) return {}
  try {
    const { data, error } = await supabase.storage.from('place-submissions').createSignedUrls(paths, 3600)
    if (error || !data) return {}
    const out = {}
    for (const r of data) if (r.signedUrl && !r.error && byPath[r.path]) out[byPath[r.path]] = r.signedUrl
    return out
  } catch {
    return {}
  }
}

// Display-only copy of place rows: non-active rows get signed photo/cover URLs. Active rows (and rows
// without a status) are returned untouched with no network call.
export async function withSignedPhotos(rows) {
  const pending = (rows || []).filter(r => r.status === 'pending' || r.status === 'rejected')
  if (!pending.length) return rows
  const urls = pending.flatMap(r => [r.cover_image_url, ...(r.photos || [])])
  const map = await signedSubmissionUrls(urls)
  if (!Object.keys(map).length) return rows
  return rows.map(r => (r.status === 'pending' || r.status === 'rejected')
    ? { ...r, cover_image_url: map[r.cover_image_url] || r.cover_image_url, photos: (r.photos || []).map(u => map[u] || u) }
    : r)
}
