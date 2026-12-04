#!/usr/bin/env node
// ─── Araç Kiralama: move a rental firm's staged photos into vehicle-images ───────────────────────────────────
//
//   gh workflow run araclar-rental-photos -f partner=7                 # dry: what is staged, nothing written
//   gh workflow run araclar-rental-photos -f partner=7 -f apply=true   # write
//
// Staged from the Mac by `node scripts/upload-dealer-photos.mjs --partner 7 <folder>` into the private bucket
// dealer-intake as rental-<dealer uuid>/<external_id>/<n>.<ext> (+ rental-<uuid>/logo/1.<ext>); 1 = the cover.
// The partner NUMBER is the only handle: it is resolved with rental_partner_dealer() (service_role only, 20261255).
// This script never prints a firm name, slug, phone or id: "partner #7, car c1: 3 photos" is the whole vocabulary
// (the repo is public, so its Actions logs are public; scripts/lib/rental-photos.mjs holds the only log lines).
//
// A run, per car folder:  read every staged file → server metadata stripper (the same one sellers' uploads use) → proved
// clean → stored under partner/rental/<dealer uuid>/<vehicle uuid>/<n>-<hash>.<ext> (the hash keeps a replaced photo
// from hiding behind a year-long cache) → read back byte for byte → ONLY THEN the vehicle_images rows (old rows go before
// the new ones are linked) → the staged copies are deleted, unless the set changed while the run worked. A logo is
// stored at partner/rental/<dealer uuid>/logo-<hash>.<ext>, dealers.logo_path is set, the previous logo file is deleted.
// A car folder that is not one of this firm's rental cars REFUSES the run (nothing written). The nightly sweep never
// lists partner/ (scripts/cleanup-vehicle-photos.mjs; proved in scripts/test-rental-photos.mjs).
// Every car photo also gets ONE small copy (720 px JPEG, scripts/lib/rental-small-photo.mjs) at smallPhotoPath(live path),
// made from the stripped original, stored and read back BEFORE the rows are linked, for photos already stored too (a legacy
// set gets its copy). Old originals are removed together with their small copies. No vehicle_images row for a small copy.
// The logo gets NO small copy: it is shown only on the firm page, at original size.
// The firm's active state is never touched.
import { createHash } from 'node:crypto'
import { prodWriteGuard, serviceRoleKey } from './lib/prod-write-guard.mjs'
import { orderPhotos, incompleteSet } from './lib/dealer-csv.mjs'
import { parsePartnerNo, CAR_REF_RE, stagingPrefix, livePhotoPath, liveLogoPath, ownsLivePath, partnerTag, carLine, logoLine, VEHICLE_IMAGE_PATH_RE } from './lib/rental-photos.mjs'
import { makeSmallCopy, smallTarget, SMALL_CACHE } from './lib/rental-small-photo.mjs'
import { smallPhotoPath } from '../constants/cars.js'
import { stripImageMetadata, metadataFound, FORMAT_EXT, FORMAT_MIME } from '../supabase/functions/_shared/image-metadata.mjs'

const args = process.argv.slice(2)
const arg = name => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined }
const apply = args.includes('--apply')
prodWriteGuard({ wouldWrite: apply, workflow: 'araclar-rental-photos', dryHint: 'gh workflow run araclar-rental-photos -f partner=<number>' })

const fail = (...l) => { for (const x of l) console.error(x); process.exit(1) }
const N = parsePartnerNo(arg('partner') ?? '')
if (N === null) fail('usage: --partner <number> [--apply]  (1 to 4 digits, no leading zero)')
const tag = partnerTag(N)

const BUCKET = 'vehicle-images'
const INTAKE = 'dealer-intake'
const MAX_BYTES = 5 * 1024 * 1024
const MAX_PHOTOS = 30
const hash = (b, n) => createHash('sha256').update(b).digest('hex').slice(0, n)

const { createClient } = await import('@supabase/supabase-js')
const URL_ = process.env.EXPO_PUBLIC_SUPABASE_URL
const ANON = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY
if (!URL_ || !ANON) fail('EXPO_PUBLIC_SUPABASE_URL / EXPO_PUBLIC_SUPABASE_ANON_KEY missing')
const db = createClient(URL_, serviceRoleKey(), { auth: { persistSession: false, autoRefreshToken: false } })
const anon = createClient(URL_, ANON, { auth: { persistSession: false, autoRefreshToken: false } })
const bucket = db.storage.from(BUCKET)
const intake = db.storage.from(INTAKE)

// Error text can carry names or paths: log a class, not the message.
const must = (what, error) => { if (error) fail(`${tag}: ${what} failed (${String(error.code ?? error.statusCode ?? 'error').slice(0, 20)})`) }

const { data: dealerId, error: rpcErr } = await db.rpc('rental_partner_dealer', { p_partner_no: N })
must('resolve the partner', rpcErr)
if (!dealerId) fail(`${tag}: no such rental partner`)
const { data: firm, error: fErr } = await db.from('dealers').select('id, is_active, is_rental_company, is_demo, logo_path').eq('id', dealerId).single()
must('read the firm', fErr)
if (!firm.is_rental_company) fail(`${tag}: REFUSED, not a rental firm`)
if (firm.is_demo) fail(`${tag}: REFUSED, a demo firm takes no photo import`)
const dealerLive = firm.is_active === true
const PREFIX = stagingPrefix(dealerId)

const { data: cars, error: cErr } = await db.from('vehicles')
  .select('id, external_id, vehicle_images(id, storage_path)').eq('dealer_id', dealerId).eq('source', 'dealer').eq('intent', 'rent').not('external_id', 'is', null)
must('read the cars', cErr)
const carOf = new Map(cars.map(c => [c.external_id, c]))

// ─── Staged: read, strip, prove clean: before any write, so a bad file stops the run ─
const problems = []
const sets = new Map()      // ref → { car, files: [{ n, file, bytes, mime, ext }], staged: [{ path, stamp }] }
let logo = null             // { file, bytes, mime, staged }
const stampOf = e => `${e.name}|${e.id}|${e.updated_at}`
const clean = async (path) => {
  const { data, error } = await intake.download(path)
  if (error) throw new Error('download failed')
  const c = stripImageMetadata(new Uint8Array(await data.arrayBuffer()))
  const left = metadataFound(c.bytes)
  if (left.found.length || left.gps) throw new Error('metadata left after stripping')
  if (c.bytes.length > MAX_BYTES) throw new Error('over 5 MB')
  return { bytes: Buffer.from(c.bytes), mime: FORMAT_MIME[c.format], ext: FORMAT_EXT[c.format] }
}
{
  const { data: folders, error } = await intake.list(PREFIX, { limit: 1000, sortBy: { column: 'name', order: 'asc' } })
  if (error && !/^Bucket not found$/i.test(error.message)) must('list staging', error)
  if (error) console.log(`${tag}: staging bucket does not exist yet (20261188)`)
  for (const f of folders ?? []) {
    const ref = f.name
    if (f.id) { problems.push('(unexpected folder): a file outside a car folder in staging'); continue }
    if (ref === 'logo') {
      const { data: entries, error: lErr } = await intake.list(`${PREFIX}/logo`, { limit: 10 })
      must('list the staged logo', lErr)
      const files = entries.filter(e => e.id)
      if (files.length !== 1 || !/^1\.(jpg|png|webp)$/.test(files[0].name)) { problems.push('logo: staging must hold exactly one file, 1.jpg / 1.png / 1.webp'); continue }
      try {
        const c = await clean(`${PREFIX}/logo/${files[0].name}`)
        logo = { file: liveLogoPath(dealerId, hash(c.bytes, 16), c.ext), ...c, staged: files.map(e => ({ path: `${PREFIX}/logo/${e.name}`, stamp: stampOf(e) })) }
      } catch (e) { problems.push(`logo: ${e.message}`) }
      continue
    }
    if (!CAR_REF_RE.test(ref)) { problems.push('(unexpected folder): not a car folder (c<number>)'); continue }
    const car = carOf.get(ref)
    if (!car) { problems.push(`${ref}: not one of this firm's rental cars`); continue }
    const { data: entries, error: lErr } = await intake.list(`${PREFIX}/${ref}`, { limit: 200 })
    must(`list staging of ${ref}`, lErr)
    const { files: names, problems: oP } = orderPhotos(entries.filter(e => e.id).map(e => e.name))
    for (const p of oP) problems.push(`${ref}: ${p}`)
    const partial = incompleteSet(names)
    if (partial) { problems.push(`${ref}: ${partial}`); continue }
    if (names.length > MAX_PHOTOS) problems.push(`${ref}: ${names.length} photos (at most ${MAX_PHOTOS})`)
    const files = []
    for (const [i, name] of names.entries()) {
      try { files.push({ n: i + 1, ...(await clean(`${PREFIX}/${ref}/${name}`)) }) } catch (e) { problems.push(`${ref}/${name}: ${e.message}`) }
    }
    for (const f of files) f.file = livePhotoPath(dealerId, car.id, f.n, hash(f.bytes, 32), f.ext)
    if (new Set(files.map(f => hash(f.bytes, 32))).size !== files.length) problems.push(`${ref}: the same photo is there twice`)
    for (const f of files) if (!VEHICLE_IMAGE_PATH_RE.test(f.file)) problems.push(`${ref}: stored path refused by vehicle_images_path_check`)
    for (const [i, f] of files.entries()) {
      try { f.small = await makeSmallCopy(f.bytes); f.smallFile = smallTarget(f.file) } catch (e) { problems.push(`${ref}/${i + 1}: small copy: ${e.message}`) }
    }
    sets.set(ref, { car, files, staged: entries.filter(e => e.id).map(e => ({ path: `${PREFIX}/${ref}/${e.name}`, stamp: stampOf(e) })) })
  }
}

console.log(`${tag}: ${sets.size} car folder(s) staged${logo ? ' + logo' : ''}; firm ${dealerLive ? 'ACTIVE' : 'inactive'}; ${cars.length} rental car(s) in ADA`)
for (const [ref, s] of sets) console.log(`  ${carLine(N, ref, s.files.length)}`)
if (logo) console.log(`  ${logoLine(N)}`)
{
  const all = [...sets.values()].flatMap(s => s.files).filter(f => f.small)
  const o = all.reduce((a, f) => a + f.bytes.length, 0), sm = all.reduce((a, f) => a + f.small.bytes.length, 0)
  if (all.length) console.log(`  ${tag}: small copies: ${all.length} to store, ${(o / 1024).toFixed(0)} KB originals -> ${(sm / 1024).toFixed(0)} KB small (${(100 - 100 * sm / o).toFixed(0)}% less)`)
}
const noPhoto = cars.filter(c => !sets.has(c.external_id) && !c.vehicle_images.length).map(c => c.external_id)
if (noPhoto.length) console.log(`  ${tag}: no photo yet (hidden until one arrives): ${noPhoto.sort().join(', ')}`)
if (problems.length) { console.log('\nproblems (nothing written):'); for (const p of problems) console.log(`  ${tag}: ${p}`) }
if (problems.length) fail('\nREFUSED: fix the staged files, stage again.')
if (!sets.size && !logo) fail(`${tag}: nothing staged, nothing to do`)
if (!apply) { console.log('\nDRY RUN: nothing written.'); process.exit(0) }

// ─── Write ───────────────────────────────────────────────────────────────────
const errors = []
for (const [ref, s] of sets) {
  const have = s.car.vehicle_images
  const paths = s.files.map(f => f.file)
  for (const [i, f] of s.files.entries()) {
    const { error: sErr } = await bucket.upload(f.smallFile, f.small.bytes, { contentType: 'image/jpeg', upsert: true, cacheControl: SMALL_CACHE })
    must(`upload ${ref} small copy ${i + 1}`, sErr)
    const { data: sBack, error: sRErr } = await bucket.download(f.smallFile)
    if (sRErr || !Buffer.from(await sBack.arrayBuffer()).equals(f.small.bytes)) fail(`${tag}, car ${ref}: verify small copy ${i + 1} failed, the stored file differs`)
    if (have.some(h => h.storage_path === paths[i])) continue
    const { error } = await bucket.upload(paths[i], f.bytes, { contentType: f.mime, upsert: true, cacheControl: '31536000' })
    must(`upload ${ref} photo ${i + 1}`, error)
    const { data: back, error: rErr } = await bucket.download(paths[i])
    if (rErr || !Buffer.from(await back.arrayBuffer()).equals(f.bytes)) fail(`${tag}, car ${ref}: verify photo ${i + 1} failed, the stored file differs`)
  }
  // Old rows go BEFORE the new ones are linked: a run that dies in between leaves the car photo-less (hidden by RLS) with its
  // set still staged, which the next run repairs; the other order could leave a mixed set nobody repairs.
  const old = have.filter(h => !paths.includes(h.storage_path))
  if (old.length) {
    const { error } = await db.from('vehicle_images').delete().in('id', old.map(o => o.id))
    if (error) { errors.push(`${ref}: old photo rows not removed; its staged set is kept for the next run`); continue }
    const owned = old.map(o => o.storage_path).filter(p => ownsLivePath(dealerId, p))
    const { error: rmErr } = await bucket.remove([...owned, ...owned.map(smallPhotoPath).filter(Boolean)])
    if (rmErr) errors.push(`${ref}: old photo files not removed`)
  }
  const { error } = await db.from('vehicle_images')
    .upsert(paths.map((p, i) => ({ vehicle_id: s.car.id, storage_path: p, sort_order: i, is_primary: i === 0 })), { onConflict: 'vehicle_id,storage_path' })
  must(`photo rows ${ref}`, error)
  const { data: now, error: nErr } = await intake.list(`${PREFIX}/${ref}`, { limit: 200 })
  const same = !nErr && now.filter(e => e.id).map(stampOf).sort().join() === s.staged.map(r => r.stamp).sort().join()
  if (!same) { errors.push(`${ref}: its staged set changed during the run; left in staging, run again`); continue }
  const { error: sErr } = await intake.remove(s.staged.map(r => r.path))
  if (sErr) errors.push(`${ref}: staging not emptied`)
  console.log(`  ${carLine(N, ref, s.files.length)}: stored, linked, unstaged`)
}

if (logo) {
  const { error: upErr } = await bucket.upload(logo.file, logo.bytes, { contentType: logo.mime, upsert: true, cacheControl: '31536000' })
  must('upload the logo', upErr)
  const { data: back, error: rErr } = await bucket.download(logo.file)
  if (rErr || !Buffer.from(await back.arrayBuffer()).equals(logo.bytes)) fail(`${tag}: verify the logo failed, the stored file differs`)
  const { error: setErr } = await db.from('dealers').update({ logo_path: logo.file }).eq('id', dealerId)
  must('set the logo', setErr)
  if (firm.logo_path && firm.logo_path !== logo.file && ownsLivePath(dealerId, firm.logo_path)) {
    const { error } = await bucket.remove([firm.logo_path])
    if (error) errors.push('old logo file not removed')
  }
  const { data: now, error: nErr } = await intake.list(`${PREFIX}/logo`, { limit: 10 })
  const same = !nErr && now.filter(e => e.id).map(stampOf).sort().join() === logo.staged.map(r => r.stamp).sort().join()
  if (!same) errors.push('the staged logo changed during the run; left in staging, run again')
  else { const { error } = await intake.remove(logo.staged.map(r => r.path)); if (error) errors.push('logo staging not emptied') }
  console.log(`  ${logoLine(N)}: set`)
}

// ─── Read back ───────────────────────────────────────────────────────────────
const { data: after, error: aErr } = await db.from('vehicles').select('id, external_id, vehicle_images(storage_path)').eq('dealer_id', dealerId).eq('intent', 'rent')
must('read back', aErr)
for (const [ref, s] of sets) {
  const got = after.find(a => a.id === s.car.id)?.vehicle_images.map(i => i.storage_path).sort().join()
  if (got !== s.files.map(f => f.file).sort().join()) fail(`${tag}, car ${ref}: read back differs from what was written`)
}
const { data: d2, error: d2Err } = await db.from('dealers').select('is_active').eq('id', dealerId).single()
must('read back the firm', d2Err)
if (d2.is_active !== dealerLive) fail(`${tag}: the firm changed its active state during the run`)
if (!d2.is_active) {
  const { data: seen, error } = await anon.from('vehicles').select('id').eq('dealer_id', dealerId)
  must('anon read', error)
  const { data: seenImg, error: iErr } = await anon.from('vehicle_images').select('id').in('vehicle_id', cars.map(c => c.id))
  must('anon photo-row read', iErr)
  if (seen.length || seenImg.length) fail(`LEAK: ${tag} is inactive but anon sees ${seen.length} car(s), ${seenImg.length} photo row(s)`)
  console.log(`\n${tag}: production check: anon sees none of it (firm inactive)`)
}
console.log(`${tag}: applied, ${sets.size} car set(s)${logo ? ' + logo' : ''}${errors.length ? ` · errors: ${[...new Set(errors)].join('; ')}` : ''}`)
process.exit(errors.length ? 1 : 0)
