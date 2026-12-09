#!/usr/bin/env node
// ─── Gişe Kıbrıs events: add the ONE small thumbnail next to every mirrored poster that has none ──────────
//
//   node scripts/backfill-gisekibris-thumbs.mjs --selftest        # offline: no network, no env
//   gh workflow run gisekibris-thumbs                             # dry: counts, nothing written
//   gh workflow run gisekibris-thumbs -f apply=true               # add the missing thumbnails
//
// Reads the approved-or-not gisekibris rows that carry a poster (images[0]), derives each thumbnail path with
// utils/eventThumb.js (the same function the app and the importer use), lists events/gisekibris, and for each poster with
// no thumbnail downloads OUR copy of the poster (never the partner URL) and makes the 256 px JPEG with
// scripts/lib/event-thumb.mjs. ADD-ONLY: upsert false (an existing object is never overwritten), no delete, no database row.
// The thumbnail is keyed only by the stored poster path, never by an event id (repeated shows borrow another event's banner).
// Public log: counts, external_ids and byte sizes only.
import { prodWriteGuard, serviceRoleKey } from './lib/prod-write-guard.mjs'

const args = process.argv.slice(2)
const known = ['--apply', '--selftest']
const unknown = args.filter(a => !known.includes(a))
if (unknown.length) {
  console.error(`Unknown argument(s): ${unknown.join(' ')} — this script takes only --apply and --selftest. Nothing was run.`)
  process.exit(1)
}
const apply = args.includes('--apply')
const selftest = args.includes('--selftest')
if (apply && selftest) { console.error('--apply and --selftest do not combine. Nothing was run.'); process.exit(1) }
prodWriteGuard({ wouldWrite: apply, workflow: 'gisekibris-thumbs', dryHint: 'gh workflow run gisekibris-thumbs' })

const { makeEventThumb, EVENT_THUMB_CACHE, EVENT_THUMB_WIDTH } = await import('./lib/event-thumb.mjs')
const { eventThumbPath } = await import('../utils/eventThumb.js')

const BUCKET = 'event-images'
const FOLDER = 'events/gisekibris'
const PAGE = 1000
const DRY_SAMPLES = 5
const POOL = 4

if (selftest) {
  const { default: sharp } = await import('sharp')
  let bad = 0
  const t = (label, ok, extra = '') => { if (!ok) bad++; console.log(`  ${ok ? '✓' : '✗'} ${label} ${extra}`) }
  const noise = (w, h, channels) => {
    const raw = Buffer.alloc(w * h * channels)
    for (let i = 0; i < raw.length; i++) raw[i] = (i * 31 + ((i / w) | 0) * 7) & 255
    return raw
  }
  const jpegSrc = await sharp(noise(1080, 1350, 3), { raw: { width: 1080, height: 1350, channels: 3 } }).jpeg({ quality: 85 }).toBuffer()
  const pngSrc = await sharp(noise(1080, 1350, 4), { raw: { width: 1080, height: 1350, channels: 4 } }).png().toBuffer()
  const clearPng = await sharp({ create: { width: 600, height: 400, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer()
  const smallJpeg = await sharp(noise(100, 80, 3), { raw: { width: 100, height: 80, channels: 3 } }).jpeg().toBuffer()
  for (const [name, src, wantWidth] of [['1080x1350 jpeg', jpegSrc, EVENT_THUMB_WIDTH], ['1080x1350 png with alpha', pngSrc, EVENT_THUMB_WIDTH], ['transparent png', clearPng, EVENT_THUMB_WIDTH], ['100 px jpeg (never enlarged)', smallJpeg, 100]]) {
    const r = await makeEventThumb(src)
    const m = await sharp(r.bytes).metadata()
    const st = await sharp(r.bytes).stats()
    t(`${name}: ${r.width}x${r.height}, ${r.bytes.length} bytes`, r.width === wantWidth && m.format === 'jpeg' && !m.hasAlpha && st.isOpaque && r.bytes.length < 40 * 1024)
  }
  const white = await sharp((await makeEventThumb(clearPng)).bytes).stats()
  t('a transparent poster renders white, not black', white.channels.every(c => c.mean > 250), `(means ${white.channels.map(c => c.mean.toFixed(0)).join('/')})`)
  t('cache is 3600, not a year', EVENT_THUMB_CACHE === '3600')
  t('path derivation', eventThumbPath('events/gisekibris/gk-1.png') === 'events/gisekibris/gk-1.sm.jpg' && eventThumbPath('events/gisekibris/gk-1.sm.jpg') === null)
  console.log(bad ? `\n${bad} check(s) failed` : '\nselftest ok')
  process.exit(bad ? 1 : 0)
}

const fail = (...l) => { for (const x of l) console.error(x); process.exit(1) }
const url = process.env.EXPO_PUBLIC_SUPABASE_URL
if (!url) fail('EXPO_PUBLIC_SUPABASE_URL missing')
const { createClient } = await import('@supabase/supabase-js')
const { readAllResult } = await import('./lib/read-all-rows.mjs')
const db = createClient(url, serviceRoleKey(), { auth: { persistSession: false, autoRefreshToken: false } })
const bucket = db.storage.from(BUCKET)
const kb = n => `${(n / 1024).toFixed(0)} KB`
const marker = `/${BUCKET}/`

const { data: rows, error: rowsErr } = await readAllResult((a, b) => db
  .from('events').select('id, external_id, images', { count: 'exact' })
  .eq('source', 'gisekibris').not('images', 'is', null).order('id').range(a, b))
if (rowsErr) fail(`read the events failed (${rowsErr.code ?? 'error'})`)

const posters = []   // { external_id, objectPath, thumbPath }
let withoutPoster = 0, notDerivable = 0
for (const r of rows ?? []) {
  const u = r.images?.[0]
  if (typeof u !== 'string' || !u) { withoutPoster++; continue }
  const i = u.indexOf(marker)
  const objectPath = i === -1 ? null : u.slice(i + marker.length)
  const thumbPath = objectPath && !/[?#]/.test(objectPath) ? eventThumbPath(objectPath) : null
  if (!thumbPath) { notDerivable++; continue }
  posters.push({ external_id: r.external_id, objectPath, thumbPath })
}

const existing = new Set()
for (let offset = 0; ;) {
  const { data, error } = await bucket.list(FOLDER, { limit: PAGE, offset, sortBy: { column: 'name', order: 'asc' } })
  if (error) fail(`list ${BUCKET}/${FOLDER} failed (${error.statusCode ?? error.code ?? 'error'})`)
  if (!data.length) break
  offset += data.length
  for (const e of data) if (e.id) existing.add(`${FOLDER}/${e.name}`)
}
if (!existing.size && posters.length) fail('the listing of the poster folder came back empty while rows point into it: refusing (a listing that cannot be empty is an error)')

const have = posters.filter(p => existing.has(p.thumbPath)).length
const missing = []
const seen = new Set()
for (const p of posters) if (!existing.has(p.thumbPath) && !seen.has(p.thumbPath)) { seen.add(p.thumbPath); missing.push(p) }
console.log(`${rows?.length ?? 0} gisekibris row(s) with images, ${withoutPoster} empty, ${notDerivable} not derivable (skipped)`)
console.log(`${posters.length} poster(s) in ${FOLDER}/: ${have} already with a thumbnail, ${missing.length} distinct thumbnail(s) to add (${existing.size} objects listed)`)

const errors = []
const download = async p => {
  const { data, error } = await bucket.download(p.objectPath)
  if (error) throw new Error(`download ${error.statusCode ?? error.code ?? 'error'}`)
  return Buffer.from(await data.arrayBuffer())
}

if (!apply) {
  for (const p of missing.slice(0, DRY_SAMPLES)) {
    try {
      const o = await download(p)
      const th = await makeEventThumb(o)
      console.log(`  ${p.external_id}: ${kb(o.length)} poster -> ${kb(th.bytes.length)} thumbnail (${th.width}x${th.height})`)
    } catch (e) { errors.push({ external_id: p.external_id, error: e.message }) }
  }
  console.log('DRY RUN: nothing written.')
  for (const f of errors) console.error(`  ${f.external_id} ${f.error}`)
  process.exit(errors.length ? 1 : 0)
}

let added = 0, skipped = 0, inBytes = 0, outBytes = 0, cursor = 0
await Promise.all(Array.from({ length: Math.min(POOL, missing.length) }, async () => {
  while (cursor < missing.length) {
    const p = missing[cursor++]
    try {
      const o = await download(p)
      const th = await makeEventThumb(o)
      const { error } = await bucket.upload(p.thumbPath, th.bytes, { contentType: 'image/jpeg', upsert: false, cacheControl: EVENT_THUMB_CACHE })
      if (error) {
        if (/already exists|duplicate/i.test(String(error.message)) || String(error.statusCode) === '409') { skipped++; continue }
        throw new Error(`upload ${error.statusCode ?? error.code ?? 'error'}`)
      }
      added++; inBytes += o.length; outBytes += th.bytes.length
    } catch (e) { errors.push({ external_id: p.external_id, error: e.message }) }
  }
}))
console.log(`applied: ${added} added (${kb(inBytes)} posters -> ${kb(outBytes)} thumbnails), ${skipped} already there (skipped, never overwritten), ${errors.length} failed`)
for (const f of errors) console.error(`  ${f.external_id} ${f.error}`)
process.exit(errors.length ? 1 : 0)
