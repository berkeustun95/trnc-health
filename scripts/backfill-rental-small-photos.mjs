#!/usr/bin/env node
// ─── Araç Kiralama: add the ONE small copy next to every rental car photo that has none (no Storage image transformations) ──
//
//   gh workflow run araclar-rental-small-photos                 # dry: what would be added, nothing written
//   gh workflow run araclar-rental-small-photos -f apply=true   # add them
//
// Reads every vehicle_images path of every car whose dealer is_rental_company (demo firms included), keeps the paths under
// partner/ that are not already a .sm.jpg, lists each folder (paged until an empty page) and, for each original without a
// copy, downloads it and makes the copy with scripts/lib/rental-small-photo.mjs (720 px JPEG, the same function the importer
// and the seed use). ADD-ONLY: upsert false (an existing object is skipped, never overwritten), read back byte for byte and
// proved metadata-clean, no delete of any kind, no database row. Targets outside partner/ are refused.
// Public log: counts and sizes, target folders with every id masked (<firm>, <car>, <dealer>); never a path, uuid, slug or name;
// errors print a class or code, never the message.
import { prodWriteGuard, serviceRoleKey } from './lib/prod-write-guard.mjs'
import { makeSmallCopy, smallTarget, SMALL_CACHE } from './lib/rental-small-photo.mjs'
import { smallPhotoPath } from '../constants/cars.js'
import { metadataFound } from '../supabase/functions/_shared/image-metadata.mjs'

const args = process.argv.slice(2)
const apply = args.includes('--apply')
prodWriteGuard({ wouldWrite: apply, workflow: 'araclar-rental-small-photos', dryHint: 'gh workflow run araclar-rental-small-photos' })

const BUCKET = 'vehicle-images'
const PAGE = 1000
const fail = (...l) => { for (const x of l) console.error(x); process.exit(1) }
const url = process.env.EXPO_PUBLIC_SUPABASE_URL
if (!url) fail('EXPO_PUBLIC_SUPABASE_URL missing')
const { createClient } = await import('@supabase/supabase-js')
const db = createClient(url, serviceRoleKey(), { auth: { persistSession: false, autoRefreshToken: false } })
const bucket = db.storage.from(BUCKET)

const code = e => String(e?.code ?? e?.statusCode ?? e?.status ?? 'error').slice(0, 20)
const must = (what, error) => { if (error) fail(`${what} failed (${code(error)})`) }
const kb = n => `${(n / 1024).toFixed(0)} KB`

// A log line may name a folder, never an id: partner/rental/<firm>/<car>, partner/ada-test-oto, anything else <dealer>.
export function maskedFolder(path) {
  const segs = path.split('/').slice(0, -1)
  if (segs[0] !== 'partner') return '<outside partner/>'
  const known = new Set(['rental', 'ada-test-oto', 'dealer'])
  const rest = segs.slice(1).map((s, i) => (i === 0 ? (known.has(s) ? s : '<dealer>') : segs[1] === 'rental' ? (i === 1 ? '<firm>' : i === 2 ? '<car>' : '<x>') : '<x>'))
  return [BUCKET, 'partner', ...rest].join('/')
}

const { data: firms, error: fErr } = await db.from('dealers').select('id').eq('is_rental_company', true)
must('read the rental firms', fErr)
const originals = new Set()
let carsSeen = 0
if (firms.length) {
  for (let from = 0; ;) {
    const { data, error } = await db.from('vehicles').select('id, vehicle_images(storage_path)').in('dealer_id', firms.map(f => f.id)).order('id').range(from, from + PAGE - 1)
    must('read the cars', error)
    if (!data.length) break
    carsSeen += data.length
    from += data.length
    for (const v of data) for (const i of v.vehicle_images ?? []) {
      if (typeof i.storage_path === 'string' && i.storage_path.startsWith('partner/') && !/\.sm\.jpg$/i.test(i.storage_path) && smallPhotoPath(i.storage_path)) originals.add(i.storage_path)
    }
  }
}

const folders = new Map()
for (const p of originals) { const f = p.slice(0, p.lastIndexOf('/')); folders.set(f, [...(folders.get(f) ?? []), p]) }
const existing = new Set()
for (const folder of folders.keys()) {
  for (let offset = 0; ; ) {
    const { data, error } = await bucket.list(folder, { limit: PAGE, offset, sortBy: { column: 'name', order: 'asc' } })
    must('list a folder', error)
    if (!data.length) break
    offset += data.length
    for (const e of data) if (e.id) existing.add(`${folder}/${e.name}`)
  }
}

const todo = []
let have = 0
for (const p of [...originals].sort()) {
  const target = smallTarget(p)
  if (existing.has(target)) have++
  else todo.push({ original: p, target })
}

const errors = []
let origBytes = 0, smallBytes = 0, skipped = 0, added = 0
for (const t of todo) {
  let small
  try {
    const { data, error } = await bucket.download(t.original)
    if (error) throw Object.assign(new Error('download'), { code: `download ${code(error)}` })
    const o = Buffer.from(await data.arrayBuffer())
    small = await makeSmallCopy(o)
    t.o = o.length
  } catch (e) { errors.push(e.code ?? 'small copy: not made'); continue }
  t.s = small.bytes.length
  origBytes += t.o; smallBytes += t.s
  if (!apply) continue
  const { error: upErr } = await bucket.upload(t.target, small.bytes, { contentType: 'image/jpeg', upsert: false, cacheControl: SMALL_CACHE })
  if (upErr) {
    if (/already exists|duplicate/i.test(String(upErr.message)) || String(upErr.statusCode) === '409') { skipped++; continue }
    errors.push(`upload ${code(upErr)}`); continue
  }
  const { data: back, error: rErr } = await bucket.download(t.target)
  const got = rErr ? null : Buffer.from(await back.arrayBuffer())
  const meta = got ? metadataFound(got) : null
  if (!got || !got.equals(small.bytes) || meta.found.length || meta.gps) { errors.push('read back: the small copy differs or is not clean'); continue }
  added++
}

console.log(`${carsSeen} car(s) of rental firms, ${originals.size} partner original(s): ${have} already with a small copy, ${todo.length} to add`)
const byFolder = new Map()
for (const t of todo) { const k = maskedFolder(t.target); byFolder.set(k, (byFolder.get(k) ?? 0) + 1) }
for (const [k, n] of [...byFolder].sort()) console.log(`  ${k}/*.sm.jpg: ${n} to add`)
if (origBytes) console.log(`size: ${kb(origBytes)} originals -> ${kb(smallBytes)} small (${(100 - (100 * smallBytes) / origBytes).toFixed(0)}% less)`)
if (!apply) {
  console.log('DRY RUN: nothing written.')
  if (errors.length) console.error([...new Set(errors)].join('\n'))
  process.exit(errors.length ? 1 : 0)
}
console.log(`applied: ${added} added, ${skipped} already there (skipped, never overwritten)`)
if (errors.length) { console.error([...new Set(errors)].join('\n')); process.exit(1) }
process.exit(0)
