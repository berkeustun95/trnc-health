// Events organiser slice 2: pick a poster / photo and upload it to the private event-submissions bucket with progress.
// Pure JS (XMLHttpRequest + expo-image-picker, both already in the binary). The picture goes up UNCHANGED (no system crop, 3.8): the crop is stored as
// numbers by a later screen. The path is <uid>/<submission>/<n>.<ext> (utils/eventDraft.js photoPath); the bucket's RLS (event_submission_path_ok)
// decides who may write there.
import { supabase, supabaseUrl, supabaseAnonKey } from '../lib/supabase'
import { PHOTO_MAX_BYTES, classifyUploadFailure } from './eventDraft'

const BUCKET = 'event-submissions'
const MIME_BY_EXT = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }

// → { ok: true, asset: { uri, width, height, mime, fileSize } } | { ok: false, reason: 'denied' | 'canceled' }
// Images only, allowsEditing FALSE, quality 0.85 so a phone photo fits in 5 MB. width / height are kept for the crop screen.
export async function pickEventPhoto() {
  const ImagePicker = require('expo-image-picker')
  const perm = await ImagePicker.requestMediaLibraryPermissionsAsync()
  if (!perm.granted) return { ok: false, reason: 'denied' }
  const res = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ImagePicker.MediaTypeOptions.Images, allowsEditing: false, allowsMultipleSelection: false, quality: 0.85, exif: false, base64: false,
  })
  if (res.canceled || !res.assets?.length) return { ok: false, reason: 'canceled' }
  const a = res.assets[0]
  const ext = (String(a.uri).split('?')[0].split('.').pop() || '').toLowerCase()
  const mime = (typeof a.mimeType === 'string' && a.mimeType.startsWith('image/') ? a.mimeType : MIME_BY_EXT[ext]) || 'image/jpeg'
  return { ok: true, asset: { uri: a.uri, width: a.width ?? null, height: a.height ?? null, mime, fileSize: a.fileSize ?? null } }
}

const fail = kind => ({ ok: false, kind })

// POST /storage/v1/object/event-submissions/<path> with the session token, apikey, the content type and x-upsert false (an existing file is never
// overwritten). The Storage API takes the raw body when the request is not multipart; the header carries the type. onProgress(0..1).
// → { promise, abort }; the promise resolves { ok: true } or { ok: false, kind: 'refused' | 'too_big' | 'net' | 'other' | 'aborted' }.
export function uploadEventPhoto({ path, uri, mime, fileSize = null, onProgress }) {
  let xhr = null
  let aborted = false
  const promise = (async () => {
    if (fileSize != null && fileSize > PHOTO_MAX_BYTES) return fail('too_big')
    let token = null
    try { token = (await supabase.auth.getSession())?.data?.session?.access_token ?? null } catch { token = null }
    if (!token || !supabaseUrl || !supabaseAnonKey) return fail('other')
    let blob
    try {
      const res = await fetch(uri)
      if (!res.ok) return fail('other')
      blob = await res.blob()
    } catch { return fail('other') }
    if (blob.size > PHOTO_MAX_BYTES) return fail('too_big')
    if (aborted) return fail('aborted')
    return new Promise(resolve => {
      xhr = new XMLHttpRequest()
      xhr.open('POST', `${supabaseUrl.replace(/\/+$/, '')}/storage/v1/object/${BUCKET}/${path.split('/').map(encodeURIComponent).join('/')}`)
      xhr.setRequestHeader('Authorization', `Bearer ${token}`)
      xhr.setRequestHeader('apikey', supabaseAnonKey)
      xhr.setRequestHeader('Content-Type', mime)
      xhr.setRequestHeader('x-upsert', 'false')
      xhr.setRequestHeader('cache-control', 'max-age=3600')
      xhr.timeout = 120000
      if (xhr.upload) xhr.upload.onprogress = e => { if (e?.lengthComputable && e.total > 0) onProgress?.(Math.min(1, e.loaded / e.total)) }
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) { onProgress?.(1); resolve({ ok: true }); return }
        resolve(fail(classifyUploadFailure(xhr.status, xhr.responseText)))
      }
      xhr.onerror = () => resolve(fail('net'))
      xhr.ontimeout = () => resolve(fail('net'))
      xhr.onabort = () => resolve(fail('aborted'))
      xhr.send(blob)
    })
  })()
  return { promise, abort: () => { aborted = true; try { xhr?.abort() } catch { /* already done */ } } }
}

// Deletes one private object (allowed by the bucket only while the submission is a draft). Best effort: false when it could not.
export async function removeEventPhoto(path) {
  try {
    const { error } = await supabase.storage.from(BUCKET).remove([path])
    return !error
  } catch { return false }
}

// One batch of signed links for private paths (saved photos have no local file). A failure leaves the map without them.
export async function signEventPhotos(paths, seconds = 3600) {
  const list = (paths ?? []).filter(p => typeof p === 'string' && p && !/^https?:/i.test(p))
  if (!list.length) return {}
  try {
    const { data, error } = await supabase.storage.from(BUCKET).createSignedUrls(list, seconds)
    if (error || !Array.isArray(data)) return {}
    const map = {}
    data.forEach(d => { if (d?.signedUrl && !d.error) map[d.path] = d.signedUrl })
    return map
  } catch { return {} }
}
