// Gişe Kıbrıs events: our own small JPEG next to the mirrored poster (scripts/lib/event-thumb.mjs makes it, in CI).
// Pure and import-free so the app and node scripts load the same file. No DB column: the URL is derived from the poster's.
export const EVENT_THUMB_WIDTH = 384

const POSTER_PATH = /^events\/gisekibris\/([A-Za-z0-9_-]+)\.(jpg|jpeg|png|webp|gif|avif)$/i

// The thumb's object path for a mirrored poster path, or null (other prefix, organiser upload, odd name, already a thumb).
export function eventThumbPath(posterPath) {
  if (typeof posterPath !== 'string') return null
  const m = posterPath.match(POSTER_PATH)
  return m ? `events/gisekibris/${m[1]}.sm.jpg` : null
}

// The thumb's public URL for a poster URL in OUR event-images bucket, or null = use the poster as it is.
export function eventThumbUrl(posterUrl, supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL) {
  if (typeof posterUrl !== 'string' || typeof supabaseUrl !== 'string' || !supabaseUrl) return null
  const prefix = `${supabaseUrl.replace(/\/+$/, '')}/storage/v1/object/public/event-images/`
  if (!posterUrl.startsWith(prefix) || /[?#]/.test(posterUrl)) return null
  const thumb = eventThumbPath(posterUrl.slice(prefix.length))
  return thumb ? prefix + thumb : null
}
