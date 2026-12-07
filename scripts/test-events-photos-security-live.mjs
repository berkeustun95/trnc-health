#!/usr/bin/env node
// ─── LIVE check of 20261264 + 20261266 (and, with --phase2, 20261265) — run AFTER the apply ──────────────────────────
//
//   node scripts/test-events-photos-security-live.mjs            # after 20261264
//   node scripts/test-events-photos-security-live.mjs --phase2   # after 20261265 (place-photos uploads refused)
//
// Reads QA_TEST_EMAIL / QA_TEST_PASSWORD (account 1) and QA_TEST2_EMAIL / QA_TEST2_PASSWORD (account 2) from .env or the
// environment and the anon key; NEVER prints a password, token, uid, signed URL or response body. It is read-mostly: the only
// writes are ONE own-folder upload into place-submissions per run (and the uploads the denials try); every object it creates
// is deleted by its owner at the end and the cleanup is itself checked. NOT run against prod from CI: it needs the two test
// logins, which live only in the Mac's .env (the QA accounts are ordinary customers, never admins).
//
// The photo-change cases (20261266) create NOTHING: a customer cannot delete a place_photo_changes row (no DELETE grant, no
// cancel function), so a live request could not be cleaned up by the test. They are refusals and controls only; the full request /
// approve / reject flow is proven by the PGlite script, and the first real request is made on ADA Preview by the account that owns
// a live place. If a QA account owns an active place, the direct-photo-update lock is also tried on it (refused = nothing changes;
// if it ever succeeded the original photos are written straight back and the case fails).
//
// What this CANNOT show: an admin's side (admin_event_organizers answering, an admin moving a pending photo): no admin login
// exists in this repo. Those are proved by the PGlite script and, for the real Storage API move, by the first approve of a
// real pending place after the OTA (named in the report).
//
// Every denial has a positive control beside it: a refusal on a path nobody can use proves nothing.
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
try {
  for (const line of readFileSync(resolve(ROOT, '.env'), 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim()
  }
} catch { /* process.env only */ }
const URL_ = process.env.EXPO_PUBLIC_SUPABASE_URL, KEY = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY
const PHASE2 = process.argv.includes('--phase2')
if (!URL_ || !KEY) { console.error('missing EXPO_PUBLIC_SUPABASE_URL / _ANON_KEY'); process.exit(1) }
const CREDS = [['QA_TEST_EMAIL', 'QA_TEST_PASSWORD'], ['QA_TEST2_EMAIL', 'QA_TEST2_PASSWORD']]
if (CREDS.some(([e, p]) => !process.env[e] || !process.env[p])) { console.error('set QA_TEST_* and QA_TEST2_* in .env'); process.exit(1) }

// A real 1x1 JPEG, so a refusal cannot be blamed on the file.
const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64')

let failed = 0
const row = (name, want, got, pass) => {
  if (!pass) failed++
  console.log(`  ${pass ? 'ok  ' : 'FAIL'} ${name}\n        expected: ${want}\n        actual:   ${got}`)
}
const short = async r => {
  let code = ''
  try { const j = await r.clone().json(); code = [j.code, j.error, j.statusCode, j.message && String(j.message).slice(0, 60)].filter(Boolean).join('/') } catch { /* no body */ }
  return `HTTP ${r.status}${code ? ` (${code.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>')})` : ''}`
}
const denied = async (name, r, want = 'a 4xx refusal') => { row(name, want, await short(r), r.status >= 400 && r.status < 500) }

const hdr = (token, extra = {}) => ({ apikey: KEY, Authorization: `Bearer ${token || KEY}`, ...extra })
const rest = (path, token, opts = {}) => fetch(`${URL_}/rest/v1/${path}`, { ...opts, headers: hdr(token, { 'Content-Type': 'application/json', ...(opts.headers || {}) }) })
const upload = (bucket, path, token, body = JPEG, type = 'image/jpeg') =>
  fetch(`${URL_}/storage/v1/object/${bucket}/${path}`, { method: 'POST', headers: hdr(token, { 'Content-Type': type, 'x-upsert': 'false' }), body })
const sign = (bucket, path, token) => fetch(`${URL_}/storage/v1/object/sign/${bucket}/${path}`, { method: 'POST', headers: hdr(token, { 'Content-Type': 'application/json' }), body: JSON.stringify({ expiresIn: 60 }) })
const del = (bucket, path, token) => fetch(`${URL_}/storage/v1/object/${bucket}/${path}`, { method: 'DELETE', headers: hdr(token) })

async function login(emailVar, pwVar) {
  const r = await fetch(`${URL_}/auth/v1/token?grant_type=password`, {
    method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: process.env[emailVar], password: process.env[pwVar] }),
  })
  if (!r.ok) { console.error(`sign-in as ${emailVar} failed: HTTP ${r.status}`); process.exit(1) }
  const j = await r.json()
  return { token: j.access_token, uid: j.user?.id }
}

const rpcPostEv = (fn, token, body) => rest(`rpc/${fn}`, token, { method: 'POST', body: JSON.stringify(body) })
const created = []   // [bucket, path, ownerToken]
const main = async () => {
  const A = await login(...CREDS[0]), B = await login(...CREDS[1])
  if (!A.uid || !B.uid || A.uid === B.uid) { console.error('the two QA accounts must be two different people'); process.exit(1) }
  console.log(`20261264 + 20261266${PHASE2 ? ' + 20261265' : ''} live check against ${new URL(URL_).host.split('.')[0].slice(0, 4)}…  (two QA customers, no admin)\n`)

  console.log('── events ─────────────────────────────────────────────')
  const approved = await rest('events?select=id,title,start_date&status=eq.approved&limit=1', A.token)
  const aj = approved.ok ? await approved.json() : []
  row('CONTROL a customer reads the public columns of approved events', '200 with at least one row', `${await short(approved)}, rows ${aj.length}`, approved.ok && aj.length >= 1)
  const evId = aj[0]?.id
  const ins = await rest('events', A.token, { method: 'POST', body: JSON.stringify({ organizer_id: A.uid, organizer_name: 'qa', title: 'qa-live-test', start_date: new Date(Date.now() + 864e5).toISOString(), status: 'draft' }) })
  await denied('REFUSED a customer inserts an event (draft)', ins, '403, RLS / 42501')
  if (ins.ok) { const j = await ins.json().catch(() => []); const id = j?.[0]?.id; if (id) await rest(`events?id=eq.${id}`, A.token, { method: 'DELETE' }) }
  const org = await rest('events?select=organizer_id&limit=1', A.token)
  await denied('REFUSED a customer selects events.organizer_id', org, '403 / 42501 permission denied')
  const orgF = await rest(`events?select=id&organizer_id=eq.${A.uid}`, A.token)
  await denied('REFUSED a customer filters events on organizer_id', orgF, '403 / 42501 permission denied')
  const star = await rest('events?select=*&limit=1', A.token)
  await denied('REFUSED select=* on events (documented: it names organizer_id)', star, '403 / 42501')
  const myEv = await rpcPostEv('my_organizer_events', A.token, {})
  const myJ = myEv.ok ? await myEv.json() : null
  row('CONTROL my_organizer_events answers a customer with their own list (200, an array, no organizer_id key; empty is fine for a QA account)', '200, array, no organizer_id key', `${await short(myEv)}, rows ${Array.isArray(myJ) ? myJ.length : '?'}, organizer_id key ${Array.isArray(myJ) && myJ.some(x => 'organizer_id' in x)}`, myEv.ok && Array.isArray(myJ) && !myJ.some(x => 'organizer_id' in x))
  await denied('REFUSED anon calls my_organizer_events', await rpcPostEv('my_organizer_events', null, {}), '401/403 permission denied')
  const orgAnon = await rest('events?select=organizer_id&limit=1', null)
  await denied('REFUSED anon selects events.organizer_id', orgAnon, '403 / 42501')
  const anonTitle = await rest('events?select=title&limit=1', null)
  row('CONTROL anon can still read a public column (no rows is fine, an error is not)', '200', await short(anonTitle), anonTitle.ok)
  if (evId) {
    const rpc = await rest('rpc/admin_event_organizers', A.token, { method: 'POST', body: JSON.stringify({ p_ids: [evId] }) })
    await denied('REFUSED a customer calls admin_event_organizers', rpc, '4xx ADMIN_ONLY')
    const rpcAnon = await rest('rpc/admin_event_organizers', null, { method: 'POST', body: JSON.stringify({ p_ids: [evId] }) })
    await denied('REFUSED anon calls admin_event_organizers', rpcAnon, '401/403 permission denied')
    const card = await rest('rpc/event_public_card', null, { method: 'POST', body: JSON.stringify({ p_id: evId }) })
    const cj = card.ok ? await card.json() : []
    row('CONTROL event_public_card (the share page) still answers anon, without organizer_id', '200, 1 row, no organizer_id key', `${await short(card)}, rows ${cj.length}, organizer_id key ${cj[0] && 'organizer_id' in cj[0]}`, card.ok && cj.length === 1 && !('organizer_id' in cj[0]))
  } else console.log('  SKIP RPC cases: no approved event to point at')

  console.log('\n── storage: event-images ─────────────────────────────')
  const ev = await upload('event-images', `events/${A.uid}/qa-live-test.jpg`, A.token)
  if (ev.ok) created.push(['event-images', `events/${A.uid}/qa-live-test.jpg`, A.token])
  await denied('REFUSED a customer uploads to event-images (own folder, valid jpeg)', ev, '403 / row-level security')

  console.log('\n── storage: place-submissions (private) ──────────────')
  const stamp = Date.now()
  const mine = `${A.uid}/${stamp}/0.jpg`
  const up = await upload('place-submissions', mine, A.token)
  if (up.ok) created.push(['place-submissions', mine, A.token])
  row('CONTROL upload into the customer\'s own folder works', '200', await short(up), up.ok)
  const other = await upload('place-submissions', `${B.uid}/${stamp}/0.jpg`, A.token)
  if (other.ok) created.push(['place-submissions', `${B.uid}/${stamp}/0.jpg`, A.token])
  await denied('REFUSED upload into someone else\'s folder', other, '403 / row-level security')
  const badMime = await upload('place-submissions', `${A.uid}/${stamp}/1.txt`, A.token, Buffer.from('not an image'), 'text/plain')
  if (badMime.ok) created.push(['place-submissions', `${A.uid}/${stamp}/1.txt`, A.token])
  await denied('REFUSED a non-image content type (bucket mime limit)', badMime, '400/415')
  const big = await upload('place-submissions', `${A.uid}/${stamp}/2.jpg`, A.token, Buffer.alloc(5 * 1024 * 1024 + 1, 1))
  if (big.ok) created.push(['place-submissions', `${A.uid}/${stamp}/2.jpg`, A.token])
  await denied('REFUSED a file over 5 MB (bucket size limit)', big, '413')

  if (up.ok) {
    const sg = await sign('place-submissions', mine, A.token)
    const sj = sg.ok ? await sg.json() : {}
    let bytes = -1, fstatus = 'no url'
    if (sj.signedURL) { const f = await fetch(`${URL_}/storage/v1${sj.signedURL}`); fstatus = `HTTP ${f.status}`; bytes = f.ok ? (await f.arrayBuffer()).byteLength : -1 }
    row('CONTROL the owner creates a signed URL and it returns the bytes', `200 and ${JPEG.length} bytes`, `sign ${await short(sg)}, fetch ${fstatus}, ${bytes} bytes`, sg.ok && bytes === JPEG.length)
    const asB = await sign('place-submissions', mine, B.token)
    await denied('REFUSED another customer creates a signed URL for that object', asB, '4xx not found / denied')
    const asAnon = await sign('place-submissions', mine, null)
    await denied('REFUSED a signed-out caller creates a signed URL for it', asAnon, '4xx')
    const pubPhotos = await fetch(`${URL_}/storage/v1/object/public/place-photos/${mine}`)
    row('REFUSED the deterministic place-photos public URL of a pending photo', '400/404', await short(pubPhotos), pubPhotos.status === 400 || pubPhotos.status === 404)
    const pubSub = await fetch(`${URL_}/storage/v1/object/public/place-submissions/${mine}`)
    row('REFUSED the public URL on the private bucket itself', '400/404', await short(pubSub), pubSub.status === 400 || pubSub.status === 404)
    const moveAsOwner = await fetch(`${URL_}/storage/v1/object/move`, { method: 'POST', headers: hdr(A.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ bucketId: 'place-submissions', sourceKey: mine, destinationBucket: 'place-photos', destinationKey: mine }) })
    await denied('REFUSED the owner moves their own pending photo into the public bucket (only an admin may)', moveAsOwner, '4xx')
    const stillPrivate = await fetch(`${URL_}/storage/v1/object/public/place-photos/${mine}`)
    row('CONTROL the failed move left nothing public', '400/404', await short(stillPrivate), stillPrivate.status === 400 || stillPrivate.status === 404)
  }

  console.log('\n── photo change on a live place (20261266) ───────────')
  const rpcPost = (fn, token, body) => rest(`rpc/${fn}`, token, { method: 'POST', body: JSON.stringify(body) })
  const says = async (r, part) => { try { return String((await r.clone().json()).message || '').includes(part) } catch { return false } }
  const mineR = await rest('place_photo_changes?select=id,place_id,submitted_by', A.token)
  const mineJ = mineR.ok ? await mineR.json() : []
  row('CONTROL a customer reads place_photo_changes (200; only their own rows can appear)', '200, every row is theirs', `${await short(mineR)}, rows ${mineJ.length}, foreign rows ${mineJ.filter(x => x.submitted_by !== A.uid).length}`, mineR.ok && mineJ.every(x => x.submitted_by === A.uid))
  const anonR = await rest('place_photo_changes?select=id', null)
  await denied('REFUSED anon reads place_photo_changes', anonR, '401/403 permission denied')
  const wIns = await rest('place_photo_changes', A.token, { method: 'POST', body: JSON.stringify({ place_id: '00000000-0000-4000-8000-000000000000', submitted_by: A.uid, photos: [] }) })
  await denied('REFUSED a customer inserts into place_photo_changes directly', wIns, '403 permission denied')
  const wUpd = await rest(`place_photo_changes?submitted_by=eq.${A.uid}`, A.token, { method: 'PATCH', body: JSON.stringify({ photos: [] }) })
  await denied('REFUSED a customer updates place_photo_changes directly', wUpd, '403 permission denied')
  const wDel = await rest(`place_photo_changes?submitted_by=eq.${A.uid}`, A.token, { method: 'DELETE' })
  await denied('REFUSED a customer deletes from place_photo_changes directly', wDel, '403 permission denied')
  const fake = '00000000-0000-4000-8000-0000000000aa'
  const apA = await rpcPost('approve_place_photo_change', A.token, { p_change_id: fake })
  row('REFUSED a customer calls approve_place_photo_change (the function ran and said ADMIN_ONLY)', '4xx ADMIN_ONLY', await short(apA), apA.status >= 400 && apA.status < 500 && await says(apA, 'ADMIN_ONLY'))
  const rjA = await rpcPost('reject_place_photo_change', A.token, { p_change_id: fake })
  row('REFUSED a customer calls reject_place_photo_change (ADMIN_ONLY)', '4xx ADMIN_ONLY', await short(rjA), rjA.status >= 400 && rjA.status < 500 && await says(rjA, 'ADMIN_ONLY'))
  await denied('REFUSED anon calls approve_place_photo_change', await rpcPost('approve_place_photo_change', null, { p_change_id: fake }), '401/403 permission denied')
  await denied('REFUSED anon calls reject_place_photo_change', await rpcPost('reject_place_photo_change', null, { p_change_id: fake }), '401/403 permission denied')
  await denied('REFUSED anon calls request_place_photo_change', await rpcPost('request_place_photo_change', null, { p_place_id: fake, p_keep: [], p_new_paths: [] }), '401/403 permission denied')
  const pl = await rest('places?select=id,submitted_by,provider_id,photos,cover_image_url&status=eq.active&limit=200', A.token)
  const plJ = pl.ok ? await pl.json() : []
  const foreign = plJ.find(x => ![A.uid, B.uid].includes(x.submitted_by) && ![A.uid, B.uid].includes(x.provider_id))
  if (foreign) {
    const nonOwner = await rpcPost('request_place_photo_change', A.token, { p_place_id: foreign.id, p_keep: [], p_new_paths: [] })
    row('REFUSED a customer requests a photo change on a live place that is not theirs (the function ran: "not found or not yours")', '4xx not found or not yours', await short(nonOwner), nonOwner.status >= 400 && nonOwner.status < 500 && await says(nonOwner, 'not found or not yours'))
    const direct = await rest(`places?id=eq.${foreign.id}`, A.token, { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ photos: [] }) })
    const dj = direct.ok ? await direct.json() : []
    row('REFUSED a customer\'s direct photo update of someone else\'s live place changes nothing', '4xx, or 200 with 0 rows', `${await short(direct)}, rows ${Array.isArray(dj) ? dj.length : '?'}`, (direct.status >= 400 && direct.status < 500) || (direct.ok && Array.isArray(dj) && dj.length === 0))
  } else console.log('  SKIP not-your-place cases: no live place that neither QA account owns was readable')
  const nowhere = await rpcPost('request_place_photo_change', A.token, { p_place_id: fake, p_keep: [], p_new_paths: [] })
  row('REFUSED a request for a place that does not exist gives the same answer as a foreign one', '4xx not found or not yours', await short(nowhere), nowhere.status >= 400 && nowhere.status < 500 && await says(nowhere, 'not found or not yours'))
  const owned = plJ.find(x => [A.uid, B.uid].includes(x.submitted_by) || [A.uid, B.uid].includes(x.provider_id))
  if (owned) {
    const tok = (owned.submitted_by === A.uid || owned.provider_id === A.uid) ? A.token : B.token
    const cur = owned.photos || []
    const attempt = await rest(`places?id=eq.${owned.id}`, tok, { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ photos: [...cur, 'https://invalid.example/qa-lock-test.jpg'] }) })
    const aj = attempt.ok ? await attempt.json() : []
    if (attempt.ok && Array.isArray(aj) && aj.length) await rest(`places?id=eq.${owned.id}`, tok, { method: 'PATCH', body: JSON.stringify({ photos: cur, cover_image_url: owned.cover_image_url }) })
    row('REFUSED the owner changes the photos of their own LIVE place directly ("through review"); restored if it ever worked', '403 / "photos of a live place change through review"', `${await short(attempt)}${await says(attempt, 'through review') ? ' [lock message]' : ''}`, attempt.status === 403 || (attempt.status >= 400 && attempt.status < 500 && await says(attempt, 'through review')))
    const same = await rest(`places?id=eq.${owned.id}`, tok, { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ photos: cur, cover_image_url: owned.cover_image_url }) })
    row('CONTROL the same owner re-sending the SAME photos is not refused (the lock is about a change)', '200', await short(same), same.ok)
  } else console.log('  SKIP owner-lock case: neither QA account owns a live place (a customer cannot create one without an admin)')

  console.log('\n── storage: place-photos ─────────────────────────────')
  if (PHASE2) {
    const pp = await upload('place-photos', `${A.uid}/${stamp}/p2.jpg`, A.token)
    if (pp.ok) created.push(['place-photos', `${A.uid}/${stamp}/p2.jpg`, A.token])
    await denied('REFUSED (phase 2) a customer uploads to place-photos', pp, '403 / row-level security')
  } else console.log('  SKIP phase 2 case (place-photos upload refused): run with --phase2 after 20261265 is applied')
}

try { await main() } finally {
  console.log('\n── cleanup (owner DELETE of everything this run created) ──')
  let left = 0
  for (const [bucket, path, token] of created) {
    const r = await del(bucket, path, token)
    if (!r.ok) { left++; console.log(`  could not delete one object in ${bucket}: HTTP ${r.status}`) }
  }
  row('every object this run created was deleted', 'none left behind', `${created.length} created, ${left} left`, left === 0)
}
console.log(failed ? `\n${failed} FAILED` : '\nall cases as expected')
process.exit(failed ? 1 : 0)
