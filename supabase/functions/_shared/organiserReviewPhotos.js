// GENERATED from utils/organiserReviewPhotos.js by scripts/sync-organiser-photos-shared.mjs. Do not edit.
// Events organiser slice 4 (admin review): the photos the admin SEES are the photos the admin APPROVES (C2b), and the storage moves around
// approve / remove / restore / delete (C2c). Pure JS (fetch + Blob + FileReader), no native module. Every function takes the supabase client as an
// argument so a fake client can drive it. English admin lines only.
import { isEventOver } from './eventVisibility.js'

export const PRIVATE_BUCKET = 'event-submissions'
export const PUBLIC_BUCKET = 'event-images'
export const COULDNT_CHECK = 'Couldn’t check this photo. Look again.'
export const STUCK_TEXT = 'Photos may still be public. Try again.'
export const NOT_PENDING_TEXT = 'This one is no longer waiting for review.'

// ─── the time limit ──────────────────────────────────────────────────────────────────────────────────────
// A decision gets 45 s, a background job 60 s (tests pass `limitMs`). Every attempt works through a guarded client with its own token: once the token is dead
// the writes (rpc, storage move / remove / copy) are refused locally with a timeout-like error; reads stay harmless. A late answer of a dead attempt therefore
// changes nothing (and `client.tok.dead` keeps it from sending a push).
export const LIMITS = { decision: 45000, background: 60000 }
const HIT = Symbol('limit')
export const TIMEOUT_ERROR = { message: 'timed out' }

export function guardClient(client, tok) {
  const refused = () => Promise.resolve({ data: null, error: TIMEOUT_ERROR })
  const write = fn => (...a) => (tok.dead ? refused() : fn(...a))
  return {
    tok,
    auth: client.auth,
    from: t => client.from(t),
    rpc: write((n, a) => client.rpc(n, a)),
    storage: {
      from: b => {
        const st = client.storage.from(b)
        return {
          list: (...a) => st.list(...a),
          createSignedUrl: (...a) => st.createSignedUrl(...a),
          move: write((...a) => st.move(...a)),
          remove: write((...a) => st.remove(...a)),
          copy: write((...a) => st.copy(...a)),
        }
      },
    },
  }
}

// body(guardedClient, tok) runs under the limit. At the limit the token dies and onLimit() answers instead; the body keeps running but can change nothing.
export function runLimited(ms, client, body, onLimit) {
  const tok = { dead: false }
  let timer
  const limit = new Promise(resolve => { timer = setTimeout(() => { tok.dead = true; resolve(HIT) }, ms) })
  const work = Promise.resolve().then(() => body(guardClient(client, tok), tok))
  work.catch(() => {})
  return Promise.race([work, limit]).then(r => { clearTimeout(timer); return r === HIT ? onLimit() : r }, e => { clearTimeout(timer); throw e })
}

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

// ─── storage moves and recovery ──────────────────────────────────────────────────────────────────────────
// Principle: a move that errors is UNKNOWN. The answer is looked up, never remembered: SAFE means a SUCCESSFUL listing shows the file is not in the public
// bucket; a listing that errors is unknown and counts as stuck. Private path = <author_id>/<submission_id>/<file>, public path = organiser/<submission_id>/<file>.
export async function moveOne(client, fromBucket, toBucket, from, to) {
  try {
    const { error } = await client.storage.from(fromBucket).move(from, to, { destinationBucket: toBucket })
    return !error
  } catch { return false }
}

// The names of the files in one folder. Throws when the listing fails (unknown). Folder entries (id null) are ignored.
export async function listNames(client, bucket, dir) {
  const { data, error } = await client.storage.from(bucket).list(dir, { limit: 1000 })
  if (error) throw new Error('list')
  return new Set((data ?? []).filter(o => o && o.id !== null && o.name).map(o => o.name))
}

async function tryNames(client, bucket, dir) {
  try { return await listNames(client, bucket, dir) } catch { return null }
}

// One row by id; undefined when it cannot be read (two tries), null when there is none.
export async function readRow(client, table, id, cols) {
  for (let i = 0; i < 2; i++) {
    try {
      const { data, error } = await client.from(table).select(cols).eq('id', id).maybeSingle()
      if (!error) return data ?? null
    } catch { /* second try */ }
  }
  return undefined
}
export const SUB_COLS = 'id, author_id, owner_place_id, event_id, kind, state, version, photos'

const dirOf = path => String(path).slice(0, String(path).lastIndexOf('/'))
const publicDir = id => `organiser/${id}`
// the private twin of a public file of a submission: its photos entry with that file name, else <author_id>/<submission_id>/<file>
export function privateOf(sub, file) {
  const hit = (Array.isArray(sub?.photos) ? sub.photos : []).find(p => !isKeptPhoto(p) && fileName(p) === file)
  if (hit) return hit
  return sub?.author_id && sub?.id ? `${sub.author_id}/${sub.id}/${file}` : null
}
// A duplicate that has to leave public is never deleted: it is parked in the private bucket under superseded/<submission>/<time>-<file>. The move is allowed
// by event_images_admin_unpublish (20261290): USING = event-images organiser/%, WITH CHECK = any path of event-submissions, for an admin.
let parkStamp = 0
let parkCount = 0
function parkPath(subId, file) {
  const now = Date.now()
  parkCount = now === parkStamp ? parkCount + 1 : 0
  parkStamp = now
  return `superseded/${subId}/${now}${parkCount ? `-${parkCount}` : ''}-${file}`
}

// A file that is in BOTH buckets: the public copy is parked, then the private folder is listed again. If the normal private file is gone (another admin moved it
// meanwhile, so the copy we moved was the only one) the parked copy goes back to the normal path (private -> private is allowed by the two UPDATE policies:
// event_submissions_admin_move USING bucket_id = 'event-submissions' and event_images_admin_unpublish WITH CHECK bucket_id = 'event-submissions'; both are OR'd).
// Returns false when it cannot be settled.
async function parkDuplicate(client, sub, file, to) {
  const park = parkPath(sub.id, file)
  if (!(await moveOne(client, PUBLIC_BUCKET, PRIVATE_BUCKET, `${publicDir(sub.id)}/${file}`, park))) return true   // the listing that follows decides
  const priv = await tryNames(client, PRIVATE_BUCKET, dirOf(to))
  if (priv?.has(fileName(to))) return true
  return moveOne(client, PRIVATE_BUCKET, PRIVATE_BUCKET, park, to)
}

// Every public file of the submission goes back to private (also leftovers no longer in photos and posters of earlier versions: the listing decides,
// not the photos array). Nothing is ever deleted. Returns { ok, left } ; ok only when a successful listing at the end shows nothing of it in public.
export async function hideSubmission(client, sub) {
  const dir = publicDir(sub.id)
  const names = await tryNames(client, PUBLIC_BUCKET, dir)
  if (!names) return { ok: false, left: [], unknown: true }
  for (const n of names) {
    const to = privateOf(sub, n)
    if (to) await moveOne(client, PUBLIC_BUCKET, PRIVATE_BUCKET, `${dir}/${n}`, to)
  }
  let left = await tryNames(client, PUBLIC_BUCKET, dir)
  if (!left) return { ok: false, left: [], unknown: true }
  let bad = false
  if (left.size) {
    for (const n of [...left]) {
      const to = privateOf(sub, n)
      if (!to) continue
      const priv = await tryNames(client, PRIVATE_BUCKET, dirOf(to))
      if (priv?.has(fileName(to))) { if (!(await parkDuplicate(client, sub, n, to))) bad = true }   // in BOTH: the private copy is the organiser's current one
      else if (priv) await moveOne(client, PUBLIC_BUCKET, PRIVATE_BUCKET, `${dir}/${n}`, to)
    }
    left = await tryNames(client, PUBLIC_BUCKET, dir)
    if (!left) return { ok: false, left: [], unknown: true }
  }
  return { ok: left.size === 0 && !bad, left: [...left] }
}

// The organiser photos named in events.images: public .../event-images/organiser/<submission>/<file> URLs.
export function organiserImages(images) {
  const out = []
  for (const url of Array.isArray(images) ? images : []) {
    const m = String(url).match(/\/event-images\/organiser\/([0-9a-f-]{36})\/([^/?#]+)$/i)
    if (m) out.push({ url, sub: m[1], file: m[2], publicPath: `organiser/${m[1]}/${m[2]}` })
  }
  return out
}

export async function readFlags(client, eventId) {
  try {
    const { data, error } = await client.rpc('admin_event_flags', { p_ids: [eventId] })
    if (error || !Array.isArray(data)) return undefined
    return data.find(r => r?.event_id === eventId) ?? null
  } catch { return undefined }
}

// Publishes the photos of a LIVE event: only files named in events.images, only when events.status is exactly 'approved' and the event is neither hidden
// nor removed. A file that is not in public but is in private moves to public. Afterwards the status is read again: if another admin removed the event
// meanwhile, the files go back. Returns { ok, ... }; ok:false = some photos are not where they should be (unknown counts).
export async function publishLive(client, eventId) {
  const ev = await readRow(client, 'events', eventId, 'status, images')
  if (ev === undefined) return { ok: false, unknown: true }
  if (!ev || ev.status !== 'approved') return { ok: true, skipped: ev?.status ?? 'gone' }
  const flags = await readFlags(client, eventId)
  if (flags === undefined) return { ok: false, unknown: true }
  if (!flags || flags.hidden_at || flags.removed_by_admin) return { ok: true, skipped: 'hidden' }
  const imgs = organiserImages(ev.images)
  if (!imgs.length) return { ok: true, moved: 0 }
  const ids = [...new Set(imgs.map(i => i.sub))]
  let rows
  try {
    const { data, error } = await client.from('event_submissions').select('id, author_id, photos').in('id', ids)
    if (error) throw error
    rows = data ?? []
  } catch { return { ok: false, unknown: true } }
  let moved = 0
  let missing = 0   // files that were in private, were moved and are still not in public (a file that is in neither bucket is not ours to fix)
  const subs = ids.map(id => rows.find(r => r.id === id) ?? { id })
  const goBack = async () => {
    const again = await readRow(client, 'events', eventId, 'status')
    if (again === undefined) return { ok: false, unknown: true }
    if (again?.status === 'approved') return null
    let all = true
    for (const sub of subs) if (!(await hideSubmission(client, sub)).ok) all = false
    return { ok: all, skipped: again?.status ?? 'gone', hiddenAgain: true }
  }
  for (const sub of subs) {
    const mine = imgs.filter(i => i.sub === sub.id)
    const inPub = await tryNames(client, PUBLIC_BUCKET, publicDir(sub.id))
    if (!inPub) return { ok: false, unknown: true }
    const privDirs = {}
    const todo = []
    for (const i of mine) {
      if (inPub.has(i.file)) continue
      const from = privateOf(sub, i.file)
      if (!from) continue
      const dir = dirOf(from)
      privDirs[dir] = privDirs[dir] ?? await tryNames(client, PRIVATE_BUCKET, dir)
      if (!privDirs[dir]) return { ok: false, unknown: true }
      if (!privDirs[dir].has(fileName(from))) continue
      todo.push({ i, from })
    }
    if (!todo.length) continue
    // right before the moves of this submission: an event removed since the first read is not published
    const st = await readRow(client, 'events', eventId, 'status')
    if (st === undefined) return { ok: false, unknown: true }
    if (st?.status !== 'approved') {
      if (!moved) return { ok: true, skipped: st?.status ?? 'gone' }
      return (await goBack()) ?? { ok: true, moved, missing }
    }
    for (const { i, from } of todo) { await moveOne(client, PRIVATE_BUCKET, PUBLIC_BUCKET, from, i.publicPath); moved++ }
    const after = await tryNames(client, PUBLIC_BUCKET, publicDir(sub.id))
    if (!after) return { ok: false, unknown: true }
    missing += todo.filter(t => !after.has(t.i.file)).length
  }
  if (moved) {
    const back = await goBack()
    if (back) return back
  }
  return { ok: missing === 0, moved, missing }
}

// What to do with a submission folder in public, read from the server state: nothing listed -> clean; approved -> its files are meant to be public; any other
// state (pending, needs_fix, removed, draft) -> hide them; and if it became approved while we moved, publish the live event's files.
// Returns { status: 'clean' } | { status: 'notPending', state } (state null = no row) | { status: 'stuck' }.
export async function recoverSubmission(client, subId) {
  const names = await tryNames(client, PUBLIC_BUCKET, publicDir(subId))
  if (!names) return { status: 'stuck' }
  if (!names.size) return { status: 'clean' }
  const row = await readRow(client, 'event_submissions', subId, SUB_COLS)
  if (row === undefined) return { status: 'stuck' }
  if (!row) return { status: 'notPending', state: null }
  if (row.state === 'approved') return { status: 'notPending', state: 'approved' }
  const h = await hideSubmission(client, row)
  if (!h.ok) return { status: 'stuck' }
  const again = await readRow(client, 'event_submissions', subId, 'state, event_id')
  if (again === undefined) return { status: 'stuck' }
  if (again?.state === 'approved') {
    const p = await publishLive(client, again.event_id)
    return p.ok ? { status: 'notPending', state: 'approved' } : { status: 'stuck' }
  }
  return again?.state === 'pending' ? { status: 'clean' } : { status: 'notPending', state: again?.state ?? null }
}

// Closes the case "app killed mid-move, then the organiser withdrew, so the item is never opened again": one listing of the public 'organiser' folder (the
// folder names are submission ids), one read of those rows, then recoverSubmission each. Also an APPROVED submission whose event is cancelled (a removal
// that another admin's approval raced): hidden again, the status read once more right before. Normally it does nothing.
// A folder with no row at all is left alone: without a row there is no author id to build the private path from. Rows that cannot be read are left alone.
// Runs under the background limit; at the limit it answers 'stuck' (the caller's in-progress flag is released with it).
export function sweepLeftovers(client, opts = {}) {
  return runLimited(opts.limitMs ?? LIMITS.background, client, c => sweepBody(c), () => ({ status: 'stuck' }))
}
async function sweepBody(client) {
  const ids = []
  try {
    for (let offset = 0; offset < 20000; offset += 1000) {
      const { data, error } = await client.storage.from(PUBLIC_BUCKET).list('organiser', { limit: 1000, offset })
      if (error) return { status: 'stuck' }
      for (const o of data ?? []) if (o && o.id === null && /^[0-9a-f-]{36}$/i.test(String(o.name))) ids.push(o.name)
      if ((data ?? []).length < 1000) break
    }
  } catch { return { status: 'stuck' } }
  if (!ids.length) return { status: 'clean' }
  const open = []
  const approved = []
  try {
    for (let i = 0; i < ids.length; i += 100) {
      const { data, error } = await client.from('event_submissions').select('id, event_id, state').in('id', ids.slice(i, i + 100))
      if (error) return { status: 'stuck' }
      for (const r of data ?? []) {
        if (['draft', 'pending', 'needs_fix', 'removed'].includes(r.state)) open.push(r)
        else if (r.state === 'approved' && r.event_id) approved.push(r)
      }
    }
  } catch { return { status: 'stuck' } }
  let stuck = false
  for (const r of open) if ((await recoverSubmission(client, r.id)).status === 'stuck') stuck = true
  let cancelled = new Set()
  try {
    const evIds = [...new Set(approved.map(r => r.event_id))]
    for (let i = 0; i < evIds.length; i += 100) {
      // unpaged-ok: .in() of at most 100 ids
      const { data, error } = await client.from('events').select('id, status').in('id', evIds.slice(i, i + 100))
      if (error) return { status: 'stuck' }
      for (const e of data ?? []) if (e.status === 'cancelled') cancelled.add(e.id)
    }
  } catch { return { status: 'stuck' } }
  for (const r of approved) {
    if (!cancelled.has(r.event_id)) continue
    const ev = await readRow(client, 'events', r.event_id, 'status')
    if (ev === undefined) { stuck = true; continue }
    if (ev?.status !== 'cancelled') continue
    const row = await readRow(client, 'event_submissions', r.id, SUB_COLS)
    if (row === undefined) { stuck = true; continue }
    if (!row || row.state !== 'approved') continue
    if (!(await hideSubmission(client, row)).ok) stuck = true
  }
  return { status: stuck ? 'stuck' : 'clean' }
}

// What opening an item does before anything is shown (A2): files an interrupted approve left in public go back to private, and an item that is no longer
// waiting says so. A stuck recovery comes back as a result with `resume`, like every decision. Under the background limit.
export function openCheck(client, item, opts = {}) {
  const again = () => openCheck(client, item, opts)
  return runLimited(opts.limitMs ?? LIMITS.background, client, async c => {
    const rec = await recoverSubmission(c, item.id)
    if (rec.status === 'stuck') return { status: 'stuck', message: STUCK_TEXT, resume: again }
    if (rec.status === 'notPending') return { status: 'error', message: NOT_PENDING_TEXT }
    const row = await readRow(c, 'event_submissions', item.id, 'state')
    if (row === null || (row && row.state !== 'pending')) return { status: 'error', message: NOT_PENDING_TEXT }
    return { status: 'done' }
  }, () => ({ status: 'stuck', message: STUCK_TEXT, resume: again }))
}

// ─── live events whose photos are hidden (C) ─────────────────────────────────────────────────────────────
const LIVE_COLS = 'id, title, status, images, start_date, end_date'
// One live event: true when a named photo is not in public but is in private. undefined = a read failed (the caller shows nothing for it).
async function photosHidden(client, ev) {
  const imgs = organiserImages(ev.images)
  if (!imgs.length) return false
  const ids = [...new Set(imgs.map(i => i.sub))]
  let rows
  try {
    const { data, error } = await client.from('event_submissions').select('id, author_id, photos').in('id', ids)
    if (error) return undefined
    rows = data ?? []
  } catch { return undefined }
  for (const id of ids) {
    const sub = rows.find(r => r.id === id) ?? { id }
    const inPub = await tryNames(client, PUBLIC_BUCKET, publicDir(id))
    if (!inPub) return undefined
    for (const i of imgs.filter(x => x.sub === id)) {
      if (inPub.has(i.file)) continue
      const from = privateOf(sub, i.file)
      if (!from) continue
      const priv = await tryNames(client, PRIVATE_BUCKET, dirOf(from))
      if (!priv) return undefined
      if (priv.has(fileName(from))) return true
    }
  }
  return false
}

// Organiser events that are approved, not over, not hidden by reports and not removed, with a named photo that sits in private only. [{ id, title }].
// Any unreadable piece = that event is skipped; unreadable flags = nothing is shown. Never changes anything.
export function findHiddenLive(client, now = new Date(), opts = {}) {
  return runLimited(opts.limitMs ?? LIMITS.background, client, c => findBody(c, now), () => [])
}
async function findBody(client, now) {
  let events
  try {
    const { data, error } = await client.from('events').select(LIVE_COLS).eq('source', 'organizer').eq('status', 'approved').limit(1000)
    if (error) return []
    events = (data ?? []).filter(e => !isEventOver(e, now) && organiserImages(e.images).length > 0)
  } catch { return [] }
  if (!events.length) return []
  const bad = new Set()
  try {
    for (let i = 0; i < events.length; i += 200) {
      const chunk = events.slice(i, i + 200)
      const { data, error } = await client.rpc('admin_event_flags', { p_ids: chunk.map(e => e.id) })
      if (error || !Array.isArray(data)) return []
      for (const f of data) if (f?.hidden_at || f?.removed_by_admin) bad.add(f.event_id)
      for (const e of chunk) if (!data.some(f => f?.event_id === e.id)) bad.add(e.id)   // no flags row = not readable as live
    }
  } catch { return [] }
  const todo = events.filter(e => !bad.has(e.id))
  const out = new Array(todo.length).fill(null)
  let next = 0
  const worker = async () => {
    while (next < todo.length) {
      const k = next++
      try { if ((await photosHidden(client, todo[k])) === true) out[k] = { id: todo[k].id, title: todo[k].title } } catch { /* skip this event */ }
    }
  }
  await Promise.all(Array.from({ length: Math.min(5, todo.length) }, worker))
  return out.filter(Boolean)
}

// The state of one event: true = approved, not hidden, not removed (and, with `notOver`, not over); false = not; undefined = unreadable.
export async function isLiveNow(client, eventId, { notOver = false, now = new Date() } = {}) {
  const ev = await readRow(client, 'events', eventId, LIVE_COLS)
  if (ev === undefined) return undefined
  if (!ev || ev.status !== 'approved' || (notOver && isEventOver(ev, now))) return false
  const flags = await readFlags(client, eventId)
  if (flags === undefined) return undefined
  return !!flags && !flags.hidden_at && !flags.removed_by_admin
}

// Every submission of a live event: the rows with event_id = the event plus the ones named in events.images. Throws when a read fails.
export async function eventSubmissions(client, eventId) {
  const { data: ev, error } = await client.from('events').select('status, images').eq('id', eventId).maybeSingle()
  if (error) throw new Error('read')
  const imgs = organiserImages(ev?.images)
  const { data: rows, error: e2 } = await client.from('event_submissions').select(SUB_COLS).eq('event_id', eventId)
  if (e2) throw new Error('read')
  const have = new Set((rows ?? []).map(r => r.id))
  const extra = [...new Set(imgs.map(i => i.sub))].filter(id => !have.has(id))
  let more = []
  if (extra.length) {
    const { data, error: e3 } = await client.from('event_submissions').select(SUB_COLS).in('id', extra)
    if (e3) throw new Error('read')
    more = data ?? []
  }
  const subs = [...(rows ?? []), ...more]
  const noRow = imgs.filter(i => !subs.some(r => r.id === i.sub))
  return { event: ev ?? null, images: imgs, subs, noRow }
}
