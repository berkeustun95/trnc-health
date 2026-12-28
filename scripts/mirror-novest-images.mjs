#!/usr/bin/env node
// ─── Novest images — mirror to our storage ───────────────────────────────────
//
//   node scripts/mirror-novest-images.mjs --dry     # plan only
//   node scripts/mirror-novest-images.mjs
//   node scripts/mirror-novest-images.mjs --limit 20
//   node scripts/mirror-novest-images.mjs --only novest-1,novest-2   # just these (by hand only; max 10)
//
// NOVEST REFUSALS (5xx / 429 / relay busy): one call at a time, each refused request retried after 60, 240 and 600 s;
// when that fails, or after 30 min, the run makes no more calls and ends red (scripts/lib/novest-fetch-policy.mjs).
// A photo download stuck on a 5xx other than 503 fails only that photo. Main photos go in first, and a listing gets no
// other photo until its main is in. A main whose file is gone (404/410) gives way to the listing's next photo.
//
// PRUNE (removes images Novest dropped from a listing's gallery) is opt-in and OFF in the
// schedule — the scheduled run only ever mirrors:
//   gh workflow run novest-images -f prune=true                # dry prune: prints the plan, deletes nothing
//   gh workflow run novest-images -f apply=true -f prune=true  # applying prune (Berke's go first)
// --prune runs AFTER the mirror step of the same invocation; with --dry it only prints. Rules and
// floors: scripts/lib/novest-prune-plan.mjs, proven offline by scripts/check-novest-prune.mjs.
// Per row it deletes the property_images ROW first, then the storage object (a failed object delete
// leaves an invisible orphan, never a broken image).
//
// RESUMABLE BY CONSTRUCTION. Run it, kill it, run it again — it picks up where it
// stopped and never duplicates. ~712 images across 88 listings is a long first run and
// it WILL be interrupted, so resumption is the primary design constraint, not a nicety.
//
// HOW RESUMPTION WORKS, and why it is keyed on the DB and not on storage:
//   A mirrored image is "done" when its listing has a property_images row whose storage
//   path carries that media id (parseImageUrl), so its media record is not even read.
//   TRADE-OFF: a file Novest replaces under the same media id is not noticed by a normal
//   run. A --prune run still reads every record. It, and rows whose url does not parse,
//   compare source_url (the partner's original URL, 20260904). A replaced file that an
//   applying --prune run finds that way is added as a second row; the old row is not removed.
//
//   The order is UPLOAD THEN INSERT. If the process dies between the two, the object is
//   in storage with no row — and the next run re-uploads it (upsert: true, same
//   deterministic path, so it overwrites itself) and then inserts. The failure window
//   costs one redundant upload and can never produce a duplicate row.
//
//   Keying on storage instead would be wrong: a listObjects call cannot tell a
//   half-written object from a finished one.
//
// PATHS are deterministic and keyed on the MEDIA ID, not a sequence number:
//     partner/novest/{external_id}/{media_id}.{ext}
//   A sequence number would shift the moment Novest reorders a gallery, and every
//   subsequent run would re-upload every image after the insertion point. The media id
//   never moves. This follows the prefix convention set in 20260904 §13; only the
//   filename differs from the `{n}.{ext}` sketched there, for the reason above.
//
// Only service_role can write under partner/ — storage policy property_images_upload
// pins (storage.foldername(name))[1] <> 'partner' for authenticated users.

import { readFileSync, existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient } from '@supabase/supabase-js'
import sharp from 'sharp'
import { SOURCE, get, getAll, metaArray, setNovestFetch } from '../supabase/functions/_shared/novest-feed.mjs'
import { prodWriteGuard, serviceRoleKey } from './lib/prod-write-guard.mjs'
import { planPrune, pruneRefusal, parseImageUrl, deletablePaths } from './lib/novest-prune-plan.mjs'
import { readAllRows, readAllResult } from './lib/read-all-rows.mjs'
import { resolveNovestRoute, pruneRouteRefusal, relayFetch, largestResponseBytes, RELAY_RESPONSE_CAP } from './lib/novest-relay-client.mjs'
import { createRetryingFetch, resolveRateLimit } from './lib/novest-fetch-policy.mjs'
import { parseOnly, safeText, isImageType, orderWork, planRepairs, stopLine } from './lib/novest-mirror-plan.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const BUCKET = 'property-images'
const PREFIX = 'partner/novest'

// Egress, not aesthetics — identical to the Gişe Kıbrıs pipeline so both modules serve
// images at the same cost. The Supabase free tier shares 5 GB/month across everything.
const MAX_WIDTH = 1200
const JPEG_QUALITY = 80
const OPTIMISE_FLOOR = 300 * 1024

// ─── WHICH VARIANT WE PULL ───────────────────────────────────────────────────
//
// Not `full`. WordPress pre-renders size variants and `1536x1536` is 1536x864 against
// full's 2560x1440 — SAME ASPECT RATIO, ~4x less bandwidth off their single LiteSpeed
// host, and still comfortably above our 1200px target so the downscale loses nothing.
//
// ⚠ `houzez-gallery` (1170x785) was considered and REJECTED. It is close to 1200 and
//   looks like the obvious choice, but its aspect is 1.49 against full's 1.78 — it is a
//   CROP, not a resize. Using it would silently crop every image in the module.
//
// Fall back downward through larger variants, then `full`. Never upward: a variant
// smaller than MAX_WIDTH would be upscaled, and withoutEnlargement would leave it small.
const VARIANTS = ['1536x1536', '2048x2048']

const args = process.argv.slice(2)
const dry = args.includes('--dry')
const limitArg = args.indexOf('--limit')
const prune = args.includes('--prune')
const LIMIT = limitArg !== -1 ? Number(args[limitArg + 1]) : Infinity
const refusal = pruneRefusal({ prune, env: process.env })
if (refusal) {
  console.error(`REFUSED: ${refusal}`)
  process.exit(1)
}
const { only, refusal: onlyRefusal } = parseOnly(args, process.env)
if (onlyRefusal) {
  console.error(`REFUSED: ${onlyRefusal}`)
  process.exit(1)
}
let route
try { route = resolveNovestRoute(process.env) } catch (e) { console.error(`::error::${e.message}`); process.exit(1) }
let rate
try { rate = resolveRateLimit(process.env, route) } catch (e) { console.error(`::error::${e.message}`); process.exit(1) }
const routeRefusal = pruneRouteRefusal({ prune, route })
if (routeRefusal) {
  console.error(`REFUSED: ${routeRefusal}`)
  process.exit(1)
}
prodWriteGuard({ wouldWrite: !dry, workflow: 'novest-images', dryHint: 'node scripts/mirror-novest-images.mjs --dry' })

// Polite to a partner's shared host. Sequential-ish: 4 in flight, each spaced.
const CONCURRENCY = 4
const SPACING_MS = 150
const DIRECT_TIMEOUT_MS = 90_000
// No new media batch after this much of the run, so photo downloads still get time before the fetch deadline.
const MEDIA_READ_MS = 20 * 60_000

const MIME_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/avif': 'avif' }
const fail = (...l) => { for (const x of l) console.error(x); process.exit(1) }

console.log(`route: ${route}`)
console.log(rate ? `rate limit: ${rate.calls} calls per ${rate.windowMs / 1000} s, downloads ${rate.countDownloads ? 'counted' : 'not counted'} (${rate.source})` : 'rate limit: off (direct route)')
const baseFetch = route === 'relay' ? relayFetch : (u, i) => fetch(u, { ...i, signal: AbortSignal.timeout(DIRECT_TIMEOUT_MS) })
const novestFetch = createRetryingFetch({ fetch: baseFetch, route, rate })
setNovestFetch(novestFetch)
process.on('exit', () => console.log(novestFetch.summary()))
if (route === 'relay') {
  process.on('exit', () => console.log(`largest relay response: ${largestResponseBytes()} bytes (cap ${RELAY_RESPONSE_CAP})`))
}
// Registered after the two above, so it is the last line of the run.
let listingsLeft = () => null
process.on('exit', () => {
  const line = stopLine(novestFetch.stopped(), listingsLeft())
  if (line) console.log(line)
})
const MIRROR_UA = 'ADA-TRNC-Health/1.0 (+partner image mirror)'

// ─── Credentials ─────────────────────────────────────────────────────────────
if (existsSync(resolve(ROOT, '.env'))) {
  for (const line of readFileSync(resolve(ROOT, '.env'), 'utf8').split('\n')) {
    const m = line.match(/^\s*([\w.-]+)\s*=\s*(.*)$/)
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '')
  }
}
const KEY = serviceRoleKey()
if (!process.env.EXPO_PUBLIC_SUPABASE_URL) fail('EXPO_PUBLIC_SUPABASE_URL missing — expected in .env')

const supabase = createClient(process.env.EXPO_PUBLIC_SUPABASE_URL, KEY,
  { auth: { persistSession: false, autoRefreshToken: false } })

// ─── Image pipeline ──────────────────────────────────────────────────────────

async function optimise(body, sourceExt) {
  if (body.length < OPTIMISE_FLOOR) return { buffer: body, ext: sourceExt, contentType: null, skipped: true }
  const img = sharp(body, { failOn: 'none' })
  const [m, stats] = await Promise.all([img.metadata(), img.stats()])
  // hasAlpha alone is not enough — plenty of PNGs carry a fully opaque alpha channel.
  const keepAlpha = m.hasAlpha === true && stats.isOpaque === false
  const pipeline = sharp(body, { failOn: 'none' })
    .rotate()
    .resize({ width: MAX_WIDTH, withoutEnlargement: true })
  const buffer = keepAlpha
    ? await pipeline.png({ compressionLevel: 9, palette: true }).toBuffer()
    : await pipeline.jpeg({ quality: JPEG_QUALITY, mozjpeg: true }).toBuffer()
  if (buffer.length >= body.length) return { buffer: body, ext: sourceExt, contentType: null, skipped: true }
  return { buffer, ext: keepAlpha ? 'png' : 'jpg', contentType: keepAlpha ? 'image/png' : 'image/jpeg', skipped: false }
}

function pickVariant(media) {
  const sizes = media.media_details?.sizes ?? {}
  for (const v of VARIANTS) {
    const s = sizes[v]
    if (s?.source_url && s.width >= MAX_WIDTH) return { url: s.source_url, variant: v, width: s.width }
  }
  return { url: media.source_url, variant: 'full', width: media.media_details?.width ?? null }
}

let lastFetchAt = 0
async function politeFetch(url) {
  const wait = SPACING_MS - (Date.now() - lastFetchAt)
  if (wait > 0) await new Promise(r => setTimeout(r, wait))
  lastFetchAt = Date.now()
  const res = await novestFetch(url, { headers: { 'User-Agent': MIRROR_UA } })
    .catch(e => { throw Object.assign(new Error(safeText(`GET ${url}: ${e.message}${e.cause ? ` (${e.cause.code ?? e.cause.name}: ${e.cause.message})` : ''}`)), { notAttempted: e.notAttempted }) })
  if (!res.ok) throw Object.assign(new Error(safeText(`GET ${url} -> ${res.status}`)), { gone: res.status === 404 || res.status === 410 })
  return { body: Buffer.from(await res.arrayBuffer()), contentType: res.headers.get('content-type') || '' }
}

// ─── Gather ──────────────────────────────────────────────────────────────────

const { data: allProps, error: pErr } = await readAllResult((a, b) => supabase
  .from('properties').select('id,external_id,status', { count: 'exact' }).eq('source', SOURCE).order('id').range(a, b))
if (pErr) fail(`Reading properties failed: ${pErr.message}`)
if (!allProps.length) fail(`No ${SOURCE} listings in the database. Run import-novest-properties.mjs first.`)
// Every later read and write (the primary repair too) goes through `props`.
let props = allProps
if (only) {
  const unknown = only.filter(id => !allProps.some(p => p.external_id === id))
  if (unknown.length) fail(`::error::--only: not in the database: ${unknown.join(', ')}`)
  props = allProps.filter(p => only.includes(p.external_id))
}

let haveImages
try {
  haveImages = (await readAllRows((a, b) => supabase.from('property_images')
    .select('id,property_id,url,source_url,sort_order,is_primary', { count: 'exact' })
    .in('property_id', props.map(p => p.id)).order('id').range(a, b))).rows
} catch (e) { fail(`Reading property_images failed: ${e.message}`) }

// THE RESUME KEY — (property_id, source_url), NOT source_url alone.
//
// 21 of the 712 references are the SAME media id used by two different listings. Keyed
// on source_url alone, the first listing's insert would mark the media "done" globally
// and every OTHER listing sharing it would be skipped on the next run — silently, and
// permanently, leaving those listings short an image with no error anywhere.
//
// Caught by counting: 712 references resolve to 691 distinct media ids.
const done = new Set((haveImages ?? []).map(r => `${r.property_id}|${r.source_url}`))
const externalId = new Map(props.map(p => [p.id, p.external_id]))
// The media id a row holds, only when its path names the row's own listing.
const rowMediaId = r => {
  const u = parseImageUrl(r.url)
  return u && u.externalId === externalId.get(r.property_id) ? u.mediaId : null
}
const mirrored = new Set((haveImages ?? []).filter(rowMediaId).map(r => `${r.property_id}|${rowMediaId(r)}`))
// Pairs whose media record is not read. A --prune run holds none: it compares source_url for every id.
const held = prune ? new Set() : mirrored
const isHeld = j => held.has(`${j.prop.id}|${j.mediaId}`)
const hasPrimary = new Set((haveImages ?? []).filter(r => r.is_primary).map(r => r.property_id))

console.log(`\n${props.length} listing(s) · ${done.size} image(s) already mirrored`)

console.log('fetching the feed for media ids…')
const feedParams = { orderby: 'modified', order: 'desc', ...(only && { include: only.map(id => id.slice(SOURCE.length + 1)).join(',') }) }
const feedFailed = e => fail(`::error::Reading the Novest listing feed failed, nothing was processed: ${safeText(e.message)}`)
const feed = await getAll('/properties', feedParams).catch(feedFailed)
if (feed.length === 0) fail(only ? `::error::--only: not in Novest's feed: ${only.join(', ')}` : 'feed returned 0 listings: refusing to report clean')
const byExternalId = new Map(props.map(p => [p.external_id, p]))
if (prune) {
  // A partial read would make every missing listing look "dropped". getAll throws on a failed page;
  // this also compares what we got with what the feed says it holds.
  const { total } = await get('/properties', { per_page: 1 }).catch(feedFailed)
  if (!total || total !== feed.length) fail(`PRUNE ABORTED: feed read is partial or unverifiable (received ${feed.length}, feed reports ${total}). Nothing deleted.`)
}

// featured_media FIRST and deduped: it is the primary, and for 71 of 91 listings it is
// NOT in fave_property_images — but for the other 20 it is, and uploading it twice would
// violate property_images_primary_unique on the second insert.
const jobs = []
const perListing = new Map()
const feedRefs = new Map()               // external_id -> media ids, for --prune
for (const p of feed) {
  const prop = byExternalId.get(`${SOURCE}-${p.id}`)
  if (!prop) continue                       // skipped at import (21853, 21924, 17947)
  const ids = []
  if (p.featured_media) ids.push(String(p.featured_media))
  for (const m of metaArray(p, 'fave_property_images')) if (!ids.includes(String(m))) ids.push(String(m))
  perListing.set(prop.external_id, ids.length)
  feedRefs.set(prop.external_id, ids)
  ids.forEach((mediaId, i) => jobs.push({ prop, mediaId, sortOrder: i, isPrimary: false }))
}

if (only) {
  const gone = only.filter(id => !perListing.has(id))
  if (gone.length) fail(`::error::--only: not in Novest's feed: ${gone.join(', ')}`)
}

console.log(`  ${jobs.length} image reference(s) across ${perListing.size} listing(s)`)

// Resolve media -> URLs for the ids not held, in batches of 100 (the endpoint's per_page ceiling). A failed batch ends
// the reading and keeps what was read. `readIds` tells "asked and not served" apart from "never asked".
const needIds = [...new Set(jobs.filter(j => !isHeld(j)).map(j => j.mediaId))]
const media = new Map()
const readIds = new Set()
let mediaGap = null
for (let i = 0; i < needIds.length; i += 100) {
  if (novestFetch.elapsedMs() >= MEDIA_READ_MS) { mediaGap = `no new batch after ${MEDIA_READ_MS / 60_000} minutes`; break }
  const batch = needIds.slice(i, i + 100)
  let list
  try {
    list = await getAll('/media', { include: batch.join(','), _fields: 'id,source_url,mime_type,media_details' })
  } catch (e) { mediaGap = safeText(e.message); break }
  for (const m of list) media.set(String(m.id), m)
  for (const id of batch) readIds.add(id)
  process.stdout.write(`\r  resolving media… ${media.size}/${needIds.length}`)
}
console.log('')
if (mediaGap) console.log(`::error::the media read is incomplete (${readIds.size}/${needIds.length} ids): ${mediaGap}`)

// A listing is processed only when every id it needed was read: a partial gallery could pick the wrong main.
const unread = new Set(jobs.filter(j => !isHeld(j) && !readIds.has(j.mediaId)).map(j => j.prop.id))
const readable = jobs.filter(j => !unread.has(j.prop.id))
const missingMedia = needIds.filter(id => readIds.has(id) && !media.has(id))

// ─── PRIMARY GOES TO THE FIRST *AVAILABLE* IMAGE ─────────────────────────────
//
// Decided HERE and not when the jobs were built, because at that point we do not yet
// know which media ids actually exist. featured_media is the intended primary, but on
// listing novest-20799 the featured id (20796) is absent from their media library — so
// blindly marking job 0 primary left that listing with SEVEN images and NO primary,
// which falls back to sort_order and can put a bathroom on the card.
//
// Skipped entirely for a listing that already has a primary: property_images_primary_unique
// is a UNIQUE index, so a second one is an error, not an overwrite. When the first available
// image is already mirrored, nothing is inserted as primary: the repair below promotes its row.
const sourceOf = j => (media.has(j.mediaId) ? pickVariant(media.get(j.mediaId)).url : null)
const isDone = j => isHeld(j) || done.has(`${j.prop.id}|${sourceOf(j)}`)
for (const group of Object.values(readable.reduce((a, j) => ((a[j.prop.id] ??= []).push(j), a), {}))) {
  if (hasPrimary.has(group[0].prop.id)) continue
  const first = group.find(j => isHeld(j) || media.has(j.mediaId))
  if (first && !isDone(first)) first.isPrimary = true
}
const pending = readable.filter(j => media.has(j.mediaId) && !isDone(j))

// Feed position of the row each feed image already has, so the repair promotes the earliest one.
const feedRank = new Map()
for (const j of readable) {
  for (const v of [j.mediaId, sourceOf(j)]) if (v && !feedRank.has(`${j.prop.id}|${v}`)) feedRank.set(`${j.prop.id}|${v}`, j.sortOrder)
}
const rowRank = r => Math.min(feedRank.get(`${r.property_id}|${rowMediaId(r)}`) ?? Infinity, feedRank.get(`${r.property_id}|${r.source_url}`) ?? Infinity)

console.log(`\n── plan ──`)
console.log(`  total references   ${String(jobs.length).padStart(4)}`)
console.log(`  already mirrored   ${String(readable.filter(j => isHeld(j) || media.has(j.mediaId)).length - pending.length).padStart(4)}   (skipped — resumable)`)
console.log(`  to mirror          ${String(pending.length).padStart(4)}`)
// Not returned by /media: deleted, or private on their side (401 rest_forbidden, e.g. novest-20111).
if (missingMedia.length) console.log(`  media not served   ${String(missingMedia.length).padStart(4)}   ${missingMedia.slice(0, 10).join(', ')}`)
if (unread.size) console.log(`  never read         ${String(jobs.length - readable.length).padStart(4)}   reference(s) of ${unread.size} listing(s), left for the next run`)

const mainPending = new Set(pending.filter(j => j.isPrimary).map(j => j.prop.id))
const noRepair = new Set([...mainPending, ...unread])
const work = orderWork(pending, LIMIT)
const mirroredKeys = new Set()
const jobKey = j => `${j.prop.external_id}|${j.mediaId}`
listingsLeft = () => new Set([...unread, ...(dry ? [] : pending.filter(j => !mirroredKeys.has(jobKey(j))).map(j => j.prop.id))]).size

// Dry shows what the APPLYING run would do: it mirrors first, so count the pending photos as present.
// An applying run still skips any listing whose mirror fails (dry is a superset, never a subset).
const pendingCount = pending.reduce((m, j) => m.set(j.prop.external_id, (m.get(j.prop.external_id) ?? 0) + 1), new Map())

// ─── PRUNE (opt-in) ──────────────────────────────────────────────────────────
// Returns true when it finished cleanly. Dry: prints the plan, deletes nothing.
async function runPrune(incomplete, incoming = new Map()) {
  console.log('\n── prune ──')
  if (mediaGap) { console.log('  prune skipped: the media read is incomplete. Nothing deleted.'); return false }
  let rows, exact
  try {
    ;({ rows, exact } = await readAllRows((a, b) => supabase.from('property_images')
      .select('id,property_id,url,source_url,sort_order,is_primary', { count: 'exact' })
      .in('property_id', props.map(p => p.id)).order('id').range(a, b)))
  } catch { console.log('  PRUNE ABORTED: reading property_images failed. Nothing deleted.'); return false }

  const served = new Map()
  for (const [ext, ids] of feedRefs) {
    served.set(ext, new Set(ids.filter(id => media.has(id)).map(id => pickVariant(media.get(id)).url)))
  }
  const offPattern = rows.filter(r => !parseImageUrl(r.url)).length
  const plan = planPrune({ listings: props, images: rows, feed: feedRefs, incomplete, incoming, served })
  const sk = plan.skipped
  console.log(`  image rows read     ${String(rows.length).padStart(4)}  (count exact ${exact})`)
  console.log(`  rows off the /partner/novest/<ext>/<4+ digits>.<ext> pattern  ${offPattern}  (never removed)`)
  console.log(`  listings checked    ${String(plan.checked).padStart(4)}`)
  console.log(`  rows would-remove   ${String(plan.removals.length).padStart(4)}`)
  console.log(`  skipped: last-photo ${sk.lastPhoto.length} · mirror-incomplete ${sk.mirrorIncomplete.length} · not in feed ${sk.notInFeed.length} · not active ${sk.notActive.length} · unrecognised rows ${sk.unrecognised.length}`)
  for (const r of plan.removals) console.log(`  remove  ${r.external_id}  media=${r.media_id}  sort=${r.sort_order}  primary=${r.is_primary}  ${r.path}`)
  for (const e of sk.lastPhoto) console.log(`  skip (last photo)        ${e}`)
  for (const e of sk.mirrorIncomplete) console.log(`  skip (mirror incomplete) ${e}`)
  for (const e of sk.notInFeed) console.log(`  skip (not in feed)       ${e}`)
  for (const u of sk.unrecognised) console.log(`  unrecognised row         ${u.external_id}  sort=${u.sort_order}`)
  for (const r of plan.reassign) console.log(`  primary -> ${r.image_id === null ? 'a newly mirrored photo' : `sort=${r.sort_order}`}  ${r.external_id}`)
  if (plan.abort.length) {
    for (const a of plan.abort) console.log(`  PRUNE ABORTED: ${a}. Nothing deleted.`)
    return false
  }
  if (dry) {
    if (incoming.size) console.log(`  note: ${incoming.size} listing(s) have photos still to mirror; the applying run mirrors them first and skips pruning any listing whose mirror fails`)
    console.log('\n(dry) prune: nothing deleted.')
    return true
  }

  let bad = 0
  const deleted = []
  for (const r of plan.removals) {
    const { data, error } = await supabase.from('property_images').delete()
      .eq('id', r.image_id).eq('property_id', r.property_id).select('id')
    if (error || data?.length !== 1) { bad++; console.log(`  row delete FAILED  ${r.external_id}  media=${r.media_id}`); continue }
    deleted.push(r)
  }
  for (const a of plan.reassign) {
    const primaryGone = deleted.some(d => d.property_id === a.property_id && d.is_primary)
    if (!primaryGone) continue
    const { error } = await supabase.from('property_images').update({ is_primary: true }).eq('id', a.image_id)
    if (error) { bad++; console.log(`  primary reassign FAILED  ${a.external_id}`) }
  }
  const paths = deletablePaths(rows, deleted)
  for (let i = 0; i < paths.length; i += 50) {
    const batch = paths.slice(i, i + 50)
    const { error } = await supabase.storage.from(BUCKET).remove(batch)
    if (error) { bad += batch.length; for (const b of batch) console.log(`  object delete FAILED (orphan, invisible)  ${b}`) }
  }
  console.log(`\n  pruned ${deleted.length}/${plan.removals.length} row(s); ${bad} failure(s)`)
  return bad === 0
}

const repairLine = (verb, r) => `  ${verb}  ${externalId.get(r.property_id)}  sort=${r.sort_order} -> primary`

if (dry) {
  console.log('\n── writes the applying run would make ──')
  for (const r of planRepairs(haveImages, noRepair, rowRank)) console.log(repairLine('repair', r))
  for (const [ext, list] of Map.groupBy(work, j => j.prop.external_id)) {
    console.log(`  mirror  ${ext}  ${list.length} photo(s)  main=${list.find(j => j.isPrimary)?.mediaId ?? '-'}  media=${list.map(j => j.mediaId).join(',')}`)
  }
  if (pending.length > work.length) console.log(`  left out by --limit: ${pending.length - work.length} photo(s)`)
  console.log('\n(dry) nothing written.')
  const pruned = prune ? await runPrune(new Set(), pendingCount) : true
  process.exit(pruned && !mediaGap ? 0 : 1)
}

// ─── REPAIR: a listing with images but no primary ────────────────────────────
//
// Runs on EVERY invocation, before and independently of any mirroring, because the
// condition it fixes is a state of the DATABASE and not of the queue — a run with
// nothing left to mirror is exactly when it would otherwise never execute.
//
// It exists because the bug it repairs already shipped: primary used to be assigned to
// job index 0 before media resolution, so listing novest-20799 — whose featured_media
// (20796) is absent from their library — got seven images and no primary. The mapper is
// fixed, but a fixed mapper does not go back and repair rows it already wrote.
//
// The row of the earliest feed image wins; else lowest sort_order, the fallback Slice 3 applies at render.
{
  let cur
  try {
    cur = (await readAllRows((a, b) => supabase.from('property_images')
      .select('id,property_id,url,source_url,sort_order,is_primary', { count: 'exact' })
      .in('property_id', props.map(p => p.id)).order('id').range(a, b))).rows
  } catch (e) { fail(`primary repair read failed: ${e.message}`) }
  const repairs = planRepairs(cur, noRepair, rowRank)
  for (const r of repairs) {
    const { error: uErr } = await supabase.from('property_images')
      .update({ is_primary: true }).eq('id', r.id)
    if (uErr) fail(`primary repair failed for ${r.property_id}: ${uErr.message}`)
    console.log(repairLine('repaired', r))
  }
  console.log(repairs.length
    ? `\n  repaired ${repairs.length} listing(s) that had images but no primary`
    : '\n  primaries: nothing to repair')
}

if (!pending.length) {
  console.log(mediaGap ? '\nnothing to mirror among the listings that were read.\n' : '\nnothing to mirror — every image is already mirrored.\n')
  const pruned = prune ? await runPrune(new Set()) : true
  process.exit(pruned && !mediaGap ? 0 : 1)
}

// ─── Mirror ──────────────────────────────────────────────────────────────────

let uploaded = 0, failedJobs = []
const goneKeys = new Set()

async function worker(queue) {
  while (!novestFetch.stopped()) {
    const j = queue.shift()
    if (!j) return
    const m = media.get(j.mediaId)
    const { url, variant } = pickVariant(m)
    try {
      const { body, contentType } = await politeFetch(url)
      // Novest can answer 200 with an HTML browser-check page; that must never be stored as a photo.
      if (!isImageType(contentType)) throw new Error(`GET ${safeText(url)}: the answer is not an image`)
      const srcExt = MIME_EXT[(contentType.split(';')[0] || '').trim()] ?? 'jpg'
      const opt = await optimise(body, srcExt)
      const path = `${PREFIX}/${j.prop.external_id}/${j.mediaId}.${opt.ext}`

      // upsert: true so a re-run after a partial failure overwrites cleanly. The path is
      // deterministic, so this can never accumulate orphans.
      const { error: upErr } = await supabase.storage.from(BUCKET)
        .upload(path, opt.buffer, { contentType: opt.contentType ?? contentType, upsert: true })
      if (upErr) throw new Error(`upload: ${upErr.message}`)

      const { data: { publicUrl } } = supabase.storage.from(BUCKET).getPublicUrl(path)

      // INSERT AFTER UPLOAD — see the header. This is the row that makes the job "done".
      const { error: rowErr } = await supabase.from('property_images').insert({
        property_id: j.prop.id, url: publicUrl, source_url: url,
        sort_order: j.sortOrder, is_primary: j.isPrimary,
      })
      if (rowErr) throw new Error(`row: ${rowErr.message}`)

      uploaded++
      mirroredKeys.add(jobKey(j))
      process.stdout.write(`\r  mirrored ${uploaded}/${work.length}  (${variant})            `)
    } catch (e) {
      if (e.gone) goneKeys.add(jobKey(j))
      if (!e.notAttempted) failedJobs.push(`${j.prop.external_id}/${j.mediaId}: ${e.message}`)
    }
  }
}

const runAll = list => { const queue = [...list]; return Promise.all(Array.from({ length: CONCURRENCY }, () => worker(queue))) }

console.log('')
// A main whose file is gone (404/410) would hide its listing for good, so its next available photo takes over: a new
// one is mirrored as the main, one already mirrored is promoted. Any other failure keeps the main for the next run.
async function nextMain(gone) {
  const next = readable.find(j => j.prop.id === gone.prop.id && j.sortOrder > gone.sortOrder && (isHeld(j) || media.has(j.mediaId)))
  if (!next) return null
  if (!isDone(next)) {
    if (!work.includes(next)) return null
    gone.isPrimary = false
    next.isPrimary = true
    return next
  }
  const [row] = planRepairs(haveImages.filter(r => r.property_id === gone.prop.id), new Set(), rowRank)
  const { error } = await supabase.from('property_images').update({ is_primary: true }).eq('id', row.id)
  if (error) { failedJobs.push(`${gone.prop.external_id}/${next.mediaId}: primary: ${error.message}`); return null }
  gone.isPrimary = false
  console.log(`\n${repairLine('repaired', row)}`)
  return null
}
for (let mains = work.filter(j => j.isPrimary); mains.length;) {
  await runAll(mains)
  const next = []
  for (const j of mains.filter(m => goneKeys.has(jobKey(m)))) next.push(await nextMain(j))
  mains = next.filter(Boolean)
}
// A listing whose main was planned and did not go in gets nothing else: the next run starts again with that main.
const mainMissing = new Set(pending.filter(j => j.isPrimary && !mirroredKeys.has(jobKey(j))).map(j => j.prop.id))
const rest = work.filter(j => !j.isPrimary && !goneKeys.has(jobKey(j)))
const free = rest.filter(j => !mainMissing.has(j.prop.id))
await runAll(free)
console.log('')

if (failedJobs.length) {
  console.log(`\n  ${failedJobs.length} failure(s) — re-run to retry, they are simply not marked done:`)
  for (const f of failedJobs.slice(0, 15)) console.log(`    ${f}`)
}
if (novestFetch.stopped()) console.log(`\n  not attempted, the run stopped calling Novest: ${work.length - uploaded - failedJobs.length} photo(s)`)
else if (rest.length > free.length) console.log(`\n  held back until their main photo is in: ${rest.length - free.length} photo(s)`)
console.log(`\n── done ──\n  ${uploaded} image(s) mirrored this run\n`)
// Anything pending that is not mirrored now (failed, or past --limit) blocks pruning of its listing.
const incomplete = new Set(pending.filter(j => !mirroredKeys.has(jobKey(j))).map(j => j.prop.external_id))
const pruneOk = prune ? await runPrune(incomplete) : true
// Non-zero so a scheduled run with failures goes red and emails; the rest are already written.
const stoppedShort = novestFetch.stopped() !== null && uploaded < work.length
if (failedJobs.length || mediaGap || stoppedShort || !pruneOk) process.exit(1)
