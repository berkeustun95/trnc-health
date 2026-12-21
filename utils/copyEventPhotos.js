// Events organiser slice 3 (Kopyala): copy_event cannot copy files, so it returns where the source photos are and the phone copies them into the
// new draft's own folder. Best effort per photo: one that cannot be read is skipped and the organiser adds a poster again. → the paths that landed.
import { supabase } from '../lib/supabase'
import { uploadEventPhoto } from './eventPhotoUpload'
import { photoPath, MAX_PHOTOS } from './eventDraft'

const MIME_BY_EXT = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }

const signedPrivate = async path => {
  const { data, error } = await supabase.storage.from('event-submissions').createSignedUrl(path, 300)
  return error ? null : data?.signedUrl ?? null
}

// A removed or cancelled event's photos are private again, but copy_event names their public path: organiser/<submission>/<file> → <author>/<submission>/<file>.
// Works for the caller's own uploads only: a place's new member copying a previous member's hidden event gets no photos (needs copy_event to name the path).
async function sourceUri(src, uid) {
  const path = String(src?.path ?? '')
  if (!path) return null
  if (src.bucket === 'event-images') {
    const own = path.match(/^organiser\/([0-9a-f-]{36}\/[^/]+)$/i)
    const hidden = own ? await signedPrivate(`${uid}/${own[1]}`) : null
    return hidden ?? supabase.storage.from('event-images').getPublicUrl(path)?.data?.publicUrl ?? null
  }
  return src.bucket === 'event-submissions' ? signedPrivate(path) : null
}

export async function copyPhotosToDraft({ uid, submissionId, sources }) {
  const landed = []
  const list = (Array.isArray(sources) ? sources : []).slice(0, MAX_PHOTOS)
  for (const src of list) {
    try {
      const ext = String(src?.path ?? '').split('?')[0].split('.').pop().toLowerCase()
      const mime = MIME_BY_EXT[ext]
      const uri = mime ? await sourceUri(src, uid) : null
      const to = mime ? photoPath(uid, submissionId, landed.length + 1, mime) : null
      if (!uri || !to) continue
      const res = await uploadEventPhoto({ path: to, uri, mime, fileSize: null }).promise
      if (res.ok) landed.push(to)
    } catch { /* this photo is left out */ }
  }
  if (landed.length) {
    try { await supabase.rpc('save_event_draft', { p_id: submissionId, p_fields: { photos: landed } }) } catch { /* the draft opens without them */ }
  }
  return landed
}
