// Events organiser slice 4 (admin review): the photos the admin SEES are the photos the admin APPROVES (C2b), and the storage moves around
// approve / remove / restore / delete (C2c). Pure JS (fetch + Blob + FileReader), no native module. Every function takes the supabase client as an
// argument so a fake client can drive it. English admin lines only.
export const PRIVATE_BUCKET = 'event-submissions'
export const PUBLIC_BUCKET = 'event-images'
export const COULDNT_CHECK = 'Couldn’t check this photo. Look again.'

export const fileName = path => String(path ?? '').replace(/^.*\//, '')
export const publicPathOf = (submissionId, file) => `organiser/${submissionId}/${fileName(file)}`
// A kept photo of an edit is a public URL; anything else is a private path of the submission.
export const isKeptPhoto = item => /^https?:\/\//i.test(String(item ?? ''))
export const privatePhotos = item => (Array.isArray(item?.photos) ? item.photos : []).filter(p => !isKeptPhoto(p))

// "W/\"abc\"" and "\"abc\"" and "abc" are the same content tag.
export function normEtag(v) {
  if (v == null) return ''
  return String(v).trim().replace(/^W\//i, '').replace(/^"+|"+$/g, '').trim()
}

export function blobToDataUri(blob) {
  return new Promise((resolve, reject) => {
    try {
      const r = new FileReader()
      r.onloadend = () => (typeof r.result === 'string' ? resolve(r.result) : reject(new Error('unreadable')))
      r.onerror = () => reject(new Error('unreadable'))
      r.readAsDataURL(blob)
    } catch (e) { reject(e) }
  })
}

// One private photo: signed URL (60 s) -> fetch -> the response's ETag header and its bytes. The bytes become the data: URI on screen, so the tag
// held is the tag of what is shown. Anything missing, unreadable or different from the recorded tag fails CLOSED (status 'unchecked').
export async function loadReviewPhoto(client, path, expectedEtag, deps = {}) {
  const doFetch = deps.fetch ?? fetch
  const toUri = deps.toDataUri ?? blobToDataUri
  const bad = { path, status: 'unchecked', uri: null, etag: '' }
  try {
    const { data, error } = await client.storage.from(PRIVATE_BUCKET).createSignedUrl(path, 60)
    if (error || !data?.signedUrl) return bad
    const res = await doFetch(data.signedUrl)
    if (!res || res.ok === false) return bad
    const etag = normEtag(res.headers?.get?.('etag'))
    const uri = await toUri(await res.blob())
    if (!etag || !uri) return { ...bad, uri: uri || null }
    const want = normEtag(expectedEtag)
    if (!want || etag !== want) return { ...bad, uri, etag }
    return { path, status: 'ok', uri, etag }
  } catch { return bad }
}

// All photos of a queue item in the organiser's order: kept public photos as they are, private ones loaded and checked against private_object_etags
// (same order as the private photos).
export async function loadReviewPhotos(client, item, deps = {}) {
  const etags = Array.isArray(item?.private_object_etags) ? item.private_object_etags : []
  let k = 0
  return Promise.all((Array.isArray(item?.photos) ? item.photos : []).map(async p => {
    if (isKeptPhoto(p)) return { path: null, status: 'kept', uri: p, etag: '' }
    const expected = etags[k++]
    return loadReviewPhoto(client, p, expected, deps)
  }))
}

// ─── storage moves ───────────────────────────────────────────────────────────────────────────────────────
// A move is { from, to } inside (fromBucket -> toBucket). moveAll moves one by one and, when one fails, moves the ones already moved back.
// Result: { ok: true, moved } or { ok: false, moved: [...still moved because the move back failed], failed: true|false }.
export async function moveOne(client, fromBucket, toBucket, from, to) {
  try {
    const { error } = await client.storage.from(fromBucket).move(from, to, { destinationBucket: toBucket })
    return !error
  } catch { return false }
}

// Back out: every pair in `done` ({from, to} as it was moved) goes from toBucket back to fromBucket. Returns the pairs that could NOT go back.
export async function moveBack(client, fromBucket, toBucket, done) {
  const stuck = []
  for (const m of [...done].reverse()) {
    if (!(await moveOne(client, toBucket, fromBucket, m.to, m.from))) stuck.push(m)
  }
  return stuck
}

export async function moveAll(client, fromBucket, toBucket, pairs) {
  const done = []
  for (const m of pairs) {
    if (await moveOne(client, fromBucket, toBucket, m.from, m.to)) { done.push(m); continue }
    const stuck = await moveBack(client, fromBucket, toBucket, done)
    return { ok: false, moved: stuck, stuck: stuck.length > 0 }
  }
  return { ok: true, moved: done, stuck: false }
}

// A stuck state with a retry: keeps going until every pair is back. `fromBucket` / `toBucket` as given to moveAll.
export function makeRetry(client, fromBucket, toBucket, stuck) {
  let left = stuck
  return async function retry() {
    left = await moveBack(client, fromBucket, toBucket, left)
    return left.length === 0
  }
}

// The organiser photos of a live event: events.images entries that are public organiser/<submission>/<file> URLs, each with the private path found from
// the submission named in the path (its photos entry that ends with /<file>). A photo with no private twin (e.g. an old public URL) has private: null.
export async function livePhotoPlan(client, eventId) {
  const { data: ev, error } = await client.from('events').select('images').eq('id', eventId).maybeSingle()
  if (error) throw new Error('read')
  const out = []
  for (const url of Array.isArray(ev?.images) ? ev.images : []) {
    const m = String(url).match(/\/event-images\/(organiser\/([0-9a-f-]{36})\/([^/?#]+))$/i)
    if (!m) continue
    out.push({ url, publicPath: m[1], submissionId: m[2], file: m[3], private: null })
  }
  const subs = [...new Set(out.map(o => o.submissionId))]
  if (subs.length) {
    const { data: rows, error: e2 } = await client.from('event_submissions').select('id, photos').in('id', subs)
    if (e2) throw new Error('read')
    for (const o of out) {
      const row = (rows ?? []).find(r => r.id === o.submissionId)
      o.private = (row?.photos ?? []).find(p => !isKeptPhoto(p) && fileName(p) === o.file) ?? null
    }
  }
  return out
}
