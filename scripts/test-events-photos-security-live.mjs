#!/usr/bin/env node
// ─── LIVE check of 20261264 (and, with --phase2, 20261265) — run AFTER the apply ──────────────────────────────────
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

const created = []   // [bucket, path, ownerToken]
const main = async () => {
  const A = await login(...CREDS[0]), B = await login(...CREDS[1])
  if (!A.uid || !B.uid || A.uid === B.uid) { console.error('the two QA accounts must be two different people'); process.exit(1) }
  console.log(`20261264${PHASE2 ? ' + 20261265' : ''} live check against ${new URL(URL_).host.split('.')[0].slice(0, 4)}…  (two QA customers, no admin)\n`)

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
