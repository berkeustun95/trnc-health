// One-off (Berke, 2026-12-25): the KTFF poster as the picture of the Süper Kupa final event that 20261328 added.
//
// Writes, only with --apply, from the event-poster-ada workflow:
//   1. data/events/super-kupa-final-2026.jpg → event-images/events/ada/super-kupa-final-2026.jpg (public bucket, like the Gişe
//      posters; upsert false: an existing object is never overwritten). events/ada/ is outside the Gişe prefix and outside the
//      orphan-photo quarantine's scope (it only walks events/<uuid>/).
//   2. images = [that public URL] on exactly ONE row: source 'ada', this title, this start. Refused unless exactly one row matches
//      and its images is empty (or already this URL). Nothing else on the row or any other row changes.
// Dry (default): reads only, prints what it would do. Logs are public: no ids, no keys, fixed text and byte sizes only.
import { readFileSync } from 'node:fs'
import { prodWriteGuard, serviceRoleKey } from './lib/prod-write-guard.mjs'

const apply = process.argv.includes('--apply')
prodWriteGuard({ wouldWrite: apply, workflow: 'event-poster-ada', dryHint: 'gh workflow run event-poster-ada' })

const FILE = 'data/events/super-kupa-final-2026.jpg'
const BUCKET = 'event-images'
const OBJECT = 'events/ada/super-kupa-final-2026.jpg'
const TITLE = 'Süper Kupa Finali: China Bazaar Gençlik Gücü – Cihangir GSK'
const START = '2026-12-25T16:00:00+00:00'

const fail = (m) => { console.error(`✗ ${m}`); process.exit(1) }
const base = (process.env.EXPO_PUBLIC_SUPABASE_URL || '').replace(/\/+$/, '')
if (!base) fail('EXPO_PUBLIC_SUPABASE_URL is empty')
const { createClient } = await import('@supabase/supabase-js')
const sb = createClient(base, serviceRoleKey(), { auth: { persistSession: false, autoRefreshToken: false } })
const publicUrl = `${base}/storage/v1/object/public/${BUCKET}/${OBJECT}`

const bytes = readFileSync(FILE)
if (bytes[0] !== 0xff || bytes[1] !== 0xd8) fail(`${FILE} is not a JPEG`)
console.log(`poster: ${FILE}, ${bytes.length} bytes`)

// unpaged-ok: one title + start + source matches at most a handful of rows; count is exact and must be 1
const { data: rows, error, count } = await sb.from('events').select('id, images', { count: 'exact' })
  .eq('source', 'ada').eq('title', TITLE).eq('start_date', START)
if (error) fail(`event read failed (${error.code ?? 'error'})`)
if (count !== 1 || rows?.length !== 1) fail(`expected exactly 1 matching event, found ${count}`)
const row = rows[0]
const imgs = Array.isArray(row.images) ? row.images : []
const already = imgs.length === 1 && imgs[0] === publicUrl
if (imgs.length && !already) fail('the event already has a different picture: refusing to replace it')
console.log(`event: found exactly 1; picture now: ${already ? 'this poster already' : 'none'}`)

const head = await fetch(publicUrl, { method: 'HEAD' })
const objectThere = head.ok
console.log(`object ${OBJECT}: ${objectThere ? 'exists' : 'not there yet'}`)

if (!apply) {
  console.log(`DRY RUN: would ${objectThere ? 'keep the existing object' : 'upload the poster'} and ${already ? 'leave the row as it is' : 'set images = [poster URL] on that one event'}. Nothing written.`)
  process.exit(0)
}

if (!objectThere) {
  const { error: upErr } = await sb.storage.from(BUCKET).upload(OBJECT, bytes, { contentType: 'image/jpeg', cacheControl: '86400', upsert: false })
  if (upErr) fail(`upload failed (${upErr.statusCode ?? upErr.message ?? 'error'})`)
  console.log('✓ poster uploaded')
}
const check = await fetch(publicUrl)
const got = Buffer.from(await check.arrayBuffer())
if (!check.ok || !got.equals(bytes)) fail(`public URL does not serve this poster (HTTP ${check.status}, ${got.length} bytes)`)
console.log(`✓ public URL serves the poster (${got.length} bytes, ${check.headers.get('content-type')})`)

if (!already) {
  const { data: upd, error: uErr } = await sb.from('events').update({ images: [publicUrl] })
    .eq('id', row.id).eq('source', 'ada').eq('title', TITLE).eq('start_date', START).select('images')
  if (uErr) fail(`row update failed (${uErr.code ?? 'error'})`)
  if (upd?.length !== 1) fail(`row update touched ${upd?.length ?? 0} rows, expected 1`)
}
const { data: back } = await sb.from('events').select('images').eq('id', row.id).maybeSingle()
if (!(back?.images?.length === 1 && back.images[0] === publicUrl)) fail('read-back: images is not [poster URL]')
console.log('✓ the event now shows the poster (images read back as [poster URL]); no other row was written')
