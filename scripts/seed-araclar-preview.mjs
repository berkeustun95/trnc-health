#!/usr/bin/env node
// ─── Araç Kiralama Preview seed: TWO fictional DEMO rental firms, six rental cars, eight CC0 photos ─────────
//
//   node scripts/seed-araclar-preview.mjs --dry          # plan only (the default in CI too)
//   gh workflow run araclar-preview-seed                 # dry, in CI
//   gh workflow run araclar-preview-seed -f apply=true   # write
//
// Data: scripts/lib/araclar-demo-rental.mjs. Firm 1 has every firm-page field filled (profile text in all nine languages),
// firm 2 is sparse (to show empty = hidden); one car has no price ("Fiyat için arayın"), one has season_rates.
// is_demo = true: dealers_demo_never_active (20261255) keeps both firms inactive for good, so production never shows them and
// only ADA Preview (is_previewer(), the preview-key header) reads them (20261165). No partner number and no
// private.rental_firm_ops row are ever written. The first seed's dealer ("ADA Test Oto", same id) is CONVERTED into firm 1 and
// its six cars (same ids and photos) are rewritten as rental cars, so no seeded sale car is left anywhere.
// Needs 20261254 + 20261255 applied: without them it refuses with a message. Fixed ids and paths, so a re-run upserts.
// Photos are uploaded and verified BEFORE their vehicle_images rows are written (a row pointing at no file would still
// count as "has a photo"). After the write it reads back as anon and REFUSES to finish green if anon can see a single
// seeded row. Output: counts and fixed keys only (public logs).
import { readFileSync, existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { prodWriteGuard, serviceRoleKey } from './lib/prod-write-guard.mjs'
import { FIRMS, CARS, photoPath as path } from './lib/araclar-demo-rental.mjs'
import { makeSmallCopy, smallTarget, SMALL_CACHE } from './lib/rental-small-photo.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const apply = args.includes('--apply')
prodWriteGuard({ wouldWrite: apply, workflow: 'araclar-preview-seed', dryHint: 'node scripts/seed-araclar-preview.mjs --dry' })

const fail = (...l) => { for (const x of l) console.error(x); process.exit(1) }
const BUCKET = 'vehicle-images'
const DIR = resolve(ROOT, 'data/araclar-preview')
const FIRM_IDS = FIRMS.map(f => f.id)

// ─── Offline checks: every photo is committed, CC0, and byte-identical to its recorded hash ─
const manifest = JSON.parse(readFileSync(resolve(DIR, 'photos.json'), 'utf8'))
const byFile = new Map(manifest.map(m => [m.file, m]))
const photoIds = CARS.flatMap(c => c.photos)
if (new Set(photoIds).size !== photoIds.length) fail('a photo is used twice')
if (photoIds.length !== manifest.length) fail(`photos.json lists ${manifest.length} files, the seed uses ${photoIds.length}`)
const bytes = new Map()
for (const id of photoIds) {
  const m = byFile.get(`${id}.jpg`)
  if (!m) fail(`${id}.jpg is not in photos.json`)
  if (m.license !== 'CC0') fail(`${id}.jpg is ${m.license}, not CC0`)
  const p = resolve(DIR, `${id}.jpg`)
  if (!existsSync(p)) fail(`${id}.jpg is missing from data/araclar-preview/`)
  const b = readFileSync(p)
  if (createHash('sha256').update(b).digest('hex') !== m.sha256) fail(`${id}.jpg does not match its recorded sha256`)
  bytes.set(id, b)
}
console.log(`plan: ${FIRMS.length} demo rental firms (inactive, is_demo), ${CARS.length} rental cars, ${photoIds.length} photos, all CC0 and hash-checked`)
for (const f of FIRMS) console.log(`  firm ${f.slug}: profile text in ${Object.keys(f.profile_i18n).length} language(s), ${CARS.filter(c => c.row.dealer_id === f.id).length} car(s)`)
for (const c of CARS) console.log(`  ${c.row.id.slice(0, 8)} ${c.row.dealer_id.slice(-3)}/${c.row.external_id} rent ${c.row.make} ${c.row.model} ${c.row.year} · ${c.row.price_per_day == null ? 'no price' : 'priced'}${c.row.season_rates ? ' + season rates' : ''} · ${c.photos.length} photo(s)`)
if (!apply) { console.log('dry run: nothing written. Apply: gh workflow run araclar-preview-seed -f apply=true'); process.exit(0) }

// ─── Write ───────────────────────────────────────────────────────────────────
const URL = process.env.EXPO_PUBLIC_SUPABASE_URL
const ANON = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY
if (!URL || !ANON) fail('EXPO_PUBLIC_SUPABASE_URL / EXPO_PUBLIC_SUPABASE_ANON_KEY missing')
const db = createClient(URL, serviceRoleKey(), { auth: { persistSession: false, autoRefreshToken: false } })
const anon = createClient(URL, ANON, { auth: { persistSession: false, autoRefreshToken: false } })

// 20261254 + 20261255 must be applied: probe the new columns first and say so instead of failing mid-write.
{
  const probes = [['dealers', 'is_demo, profile_i18n, desk_languages, airport_delivery, airport_fee, min_days, min_age, min_licence_years, deposit_amount, excess_amount, currency, payment_methods, sort_rank, is_founding'],
                  ['vehicles', 'seats, season_rates']]
  for (const [table, cols] of probes) {
    const { error } = await db.from(table).select(cols).limit(1)
    if (error) fail(`REFUSED: ${table} does not have the rental columns yet (${error.code ?? 'error'}). Apply 20261254_rental_only.sql + 20261255_rental_firms.sql first. Nothing written.`)
  }
}
// A demo firm that is ACTIVE means somebody published it (the table CHECK forbids it, so this is belt and braces); a seeded
// id that is ACTIVE or no longer a rental firm is refused too, rather than quietly re-hidden or reused.
{
  const { data: active, error } = await db.from('dealers').select('id').eq('is_demo', true).eq('is_active', true)
  if (error) fail(`read demo firms: ${error.message}`)
  if (active.length) fail(`REFUSED: ${active.length} demo firm(s) are ACTIVE. Nothing written.`)
  const { data: mine, error: mErr } = await db.from('dealers').select('id, is_active, is_rental_company').in('id', FIRM_IDS)
  if (mErr) fail(`read dealers: ${mErr.message}`)
  if (mine.some(d => d.is_active || !d.is_rental_company)) fail('REFUSED: a seeded firm id is active or not a rental firm. Nothing written.')
}
{
  const { error } = await db.from('dealers').upsert(FIRMS, { onConflict: 'id' })
  if (error) fail(`upsert firms: ${error.message}`)
}

// Each photo also gets its one small copy next to it (same as scripts/backfill-rental-small-photos.mjs), so a fresh seed matches the backfill.
// Photos first, each verified by fetching its public URL back and comparing the bytes.
for (const id of photoIds) {
  const { error } = await db.storage.from(BUCKET).upload(path(id), bytes.get(id), { contentType: 'image/jpeg', upsert: true })
  if (error) fail(`upload ${id}: ${error.message}`)
  const url = db.storage.from(BUCKET).getPublicUrl(path(id)).data.publicUrl
  const res = await fetch(`${url}?v=${Date.now()}`)
  const got = Buffer.from(await res.arrayBuffer())
  if (!res.ok || !got.equals(bytes.get(id))) fail(`verify ${id}: HTTP ${res.status}, ${got.length} bytes back`)
  const small = await makeSmallCopy(bytes.get(id))
  const smallPath = smallTarget(path(id))
  const { error: sErr } = await db.storage.from(BUCKET).upload(smallPath, small.bytes, { contentType: 'image/jpeg', upsert: true, cacheControl: SMALL_CACHE })
  if (sErr) fail(`upload small copy of ${id}: ${sErr.message}`)
  const sRes = await fetch(`${db.storage.from(BUCKET).getPublicUrl(smallPath).data.publicUrl}?v=${Date.now()}`)
  const sGot = Buffer.from(await sRes.arrayBuffer())
  if (!sRes.ok || !sGot.equals(small.bytes)) fail(`verify small copy of ${id}: HTTP ${sRes.status}, ${sGot.length} bytes back`)
}
console.log(`photos: ${photoIds.length}/${photoIds.length} uploaded and read back byte-identical, each with its small copy`)

{
  const { error } = await db.from('vehicles').upsert(CARS.map(c => c.row), { onConflict: 'id' })
  if (error) fail(`upsert vehicles: ${error.message}`)
}
{
  const rows = CARS.flatMap(c => c.photos.map((id, i) => ({ vehicle_id: c.row.id, storage_path: path(id), sort_order: i, is_primary: i === 0 })))
  const { error } = await db.from('vehicle_images').upsert(rows, { onConflict: 'vehicle_id,storage_path' })
  if (error) fail(`upsert vehicle_images: ${error.message}`)
}

// ─── Read back ───────────────────────────────────────────────────────────────
const ids = CARS.map(c => c.row.id)
const { data: back, error: backErr } = await db.from('vehicles').select('id, status, intent, dealer_id, vehicle_images(storage_path)').in('id', ids)
if (backErr) fail(`read back: ${backErr.message}`)
const short = back.filter(v => v.status !== 'active' || v.intent !== 'rent' || v.vehicle_images.length !== CARS.find(c => c.row.id === v.id).photos.length)
if (back.length !== CARS.length || short.length) fail(`read back: ${back.length} cars, ${short.length} with the wrong status, intent or photo count`)
{
  // No sale car may be left on a seeded firm (the converted first-seed dealer included), and no ops row / partner number exists.
  const { count: sale, error } = await db.from('vehicles').select('id', { count: 'exact', head: true }).in('dealer_id', FIRM_IDS).neq('intent', 'rent')
  if (error) fail(`read sale cars: ${error.message}`)
  if (sale) fail(`read back: ${sale} sale car(s) are left on a seeded firm`)
  const { data: d2, error: d2Err } = await db.from('dealers').select('id, is_active, is_demo, is_rental_company').in('id', FIRM_IDS)
  if (d2Err) fail(`read back firms: ${d2Err.message}`)
  if (d2.length !== FIRMS.length || d2.some(d => d.is_active !== false || d.is_demo !== true || d.is_rental_company !== true)) fail('read back: a seeded firm is not an inactive demo rental firm')
}

// Production must not see any of it.
const { data: seen, error: anonErr } = await anon.from('vehicles').select('id').in('id', ids)
if (anonErr) fail(`anon read: ${anonErr.message}`)
const { data: seenDealer, error: anonDealerErr } = await anon.from('dealers').select('id').in('id', FIRM_IDS)
if (anonDealerErr) fail(`anon dealer read: ${anonDealerErr.message}`)
const { data: seenImages, error: anonImgErr } = await anon.from('vehicle_images').select('id').in('vehicle_id', ids)
if (anonImgErr) fail(`anon photo-row read: ${anonImgErr.message}`)
if (seen.length || seenDealer.length || seenImages.length) {
  fail(`LEAK: anon sees ${seen.length} seeded car(s), ${seenDealer.length} firm row(s), ${seenImages.length} photo row(s)`)
}
console.log(`read back: ${FIRMS.length} demo firms inactive, ${back.length}/${CARS.length} rental cars active with all their photos, 0 sale cars; anon sees 0 cars, 0 firm rows, 0 photo rows`)
