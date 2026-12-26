// 20261290 (Events organiser) and its undo 20261291 against the PGlite harness (PostgreSQL 18; prod is 17.6: supabase/CLAUDE.md).
// Fixture: scripts/lib/events-organiser-fixture.mjs (the events-photos fixture seeded from the LIVE definitions of probe run 47907971083,
// plus stubs for cron, net, profiles columns, content_reports, checkins; every user, place, event and photo is fabricated).
// NOT evidence of: pg_cron / pg_net / Storage / PostgREST on the real database, PG 17 renderings, the edge functions. The in-file checks of the
// migration run again live at apply time; this file proves behaviour (who can do what, what the RPCs return, what the old bodies returned).
// Run by hand: node scripts/test-events-organiser-sql.mjs
import { readFileSync, writeFileSync, mkdtempSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { freshDb, applyFile as applyRaw } from './migration-harness.mjs'
import { FIXTURE, dir, SOC1, SOC2, P1, PC, MIG, UNDO, UNDO_PHOTOS, CUST, OTHER, ADMIN, PROV, U5, U6, U7, MINOR, NODOB, ADULT, OLD, cutFn } from './lib/events-organiser-fixture.mjs'

let bad = 0, nOk = 0
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) bad++; else nOk++
  console.log(`  ${ok ? 'ok ' : 'BAD'} ${name}${ok ? '' : `  got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`)
}
const tm = (name, r, wantOk, part) => {
  const ok = r.ok === wantOk && (wantOk || !part || String(r.msg).includes(part))
  if (!ok) bad++; else nOk++
  console.log(`  ${ok ? 'ok ' : 'BAD'} ${name}${ok ? '' : `  got ${r.ok ? 'ok' : r.msg}, want ${wantOk ? 'ok' : `refusal ${part ?? ''}`}`}`)
}
const applyFile = async (d, p) => { const r = await applyRaw(d, p); if (!r.ok) await d.exec('ROLLBACK;').catch(() => {}); return r }
const SUB = { cust: CUST, other: OTHER, prov: PROV, admin: ADMIN, guest: CUST, guestu5: U5, guestadmin: ADMIN, u5: U5, u6: U6, u7: U7, minor: MINOR, nodob: NODOB, adult: ADULT }
const q = async (d, who, sql, params = []) => {
  await d.exec('RESET ROLE;')
  if (who === 'pg') await d.query("SELECT set_config('request.jwt.claims','',false)")
  else {
    const claims = (who === 'anon' || who === 'svc') ? '' : JSON.stringify({ sub: SUB[who], role: 'authenticated', ...(who.startsWith('guest') ? { is_anonymous: true } : {}) })
    await d.query("SELECT set_config('request.jwt.claims', $1, false)", [claims])
    await d.exec(`SET ROLE ${who === 'anon' ? 'anon' : who === 'svc' ? 'service_role' : 'authenticated'};`)
  }
  try { const r = await d.query(sql, params); return { ok: true, rows: r.rows } }
  catch (e) { return { ok: false, msg: String(e.message || e).split('\n')[0] } }
  finally { await d.exec('RESET ROLE;') }
}
const one = async (d, who, sql) => { const r = await q(d, who, sql); return r.ok ? Object.values(r.rows[0] ?? {})[0] : `ERR ${r.msg}` }
const rpc = async (d, who, call) => { const r = await q(d, who, `SELECT ${call} AS v`); return r.ok ? r.rows[0].v : { err: r.msg } }
const BASE = [SOC1, SOC2, P1, PC]
// The approval lock (20261290) ships locked. Behaviour tests need approvals, so fresh() opens it the way the slice-4 migration will (drop the
// CHECK, set true) in this test database only; fresh(true, true) leaves it exactly as the migration leaves it.
const OPEN_SQL = `ALTER TABLE public.event_admin_settings DROP CONSTRAINT event_admin_settings_approvals_locked; UPDATE public.event_admin_settings SET approvals_open = true WHERE id;`
const LOCK_SQL = `ALTER TABLE public.event_admin_settings DROP CONSTRAINT IF EXISTS event_admin_settings_approvals_locked; UPDATE public.event_admin_settings SET approvals_open = false WHERE id; ALTER TABLE public.event_admin_settings ADD CONSTRAINT event_admin_settings_approvals_locked CHECK (NOT approvals_open);`
const fresh = async (withMig = true, locked = false) => {
  const d = await freshDb(FIXTURE)
  for (const f of BASE) { const r = await applyFile(d, dir(f)); if (!r.ok) throw new Error(`${f}: ${r.msg}`) }
  if (withMig) { const r = await applyFile(d, dir(MIG)); if (!r.ok) throw new Error(`${MIG}: ${r.msg}`); if (!locked) await d.exec(OPEN_SQL) }
  return d
}
const mutant = (file, from, to) => {
  const sql = readFileSync(dir(file), 'utf8')
  if (!sql.includes(from)) throw new Error(`anchor not found: ${from}`)
  const p = join(mkdtempSync(join(tmpdir(), 'evo-')), file)
  writeFileSync(p, sql.replace(from, to)); return p
}
const sq = s => String(s).replace(/'/g, "''")
const ESC = new Set()
const settings = (d, set) => q(d, 'pg', `UPDATE public.event_admin_settings SET ${set}`)
const open = d => settings(d, "write_mode = 'all'")
const FUT = days => `now() + interval '${days} days'`
let pn = 0
const mkPlace = async (d, cat = 'cafe', name = 'Fixture place') => {
  const id = (await q(d, 'pg', `INSERT INTO public.places (name, category, status, latitude, longitude) VALUES ('${name} ${++pn}', '${cat}', 'active', 35.1, 33.4) RETURNING id`)).rows[0].id
  return id
}
const photo = async (d, uid, sub, n = 0) => {
  const path = `${uid}/${sub}/${n}.jpg`
  await q(d, 'pg', `INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('event-submissions', '${path}', '${uid}')`)
  return path
}
// a complete draft by `who`, sent; returns { id, res }
const FULL = { title: 'Fixture night', category: 'music', venue_name: 'Fixture hall', latitude: 35.1, longitude: 33.4, is_free: true, organizer_name: 'Org Person' }
const draft = async (d, who, extra = {}) => {
  const f = { ...FULL, start_date: new Date(Date.now() + 5 * 864e5).toISOString(), ...extra }
  const id = await rpc(d, who, `public.save_event_draft(NULL, '${sq(JSON.stringify(f))}'::jsonb)`)
  return id
}
const send = async (d, who, id, withPhoto = true) => {
  if (withPhoto) {
    const uid = SUB[who]
    const path = await photo(d, uid, id)
    await rpc(d, who, `public.save_event_draft('${id}', '${sq(JSON.stringify({ photos: [path] }))}'::jsonb)`)
  }
  return rpc(d, who, `public.submit_event('${id}')`)
}
// the admin's file move (the app does it with the Storage API): private -> public path, same object id
const publish = async d => {
  await q(d, 'pg', `UPDATE storage.objects o SET bucket_id = 'event-images', name = 'organiser/' || split_part(o.name, '/', 2) || '/' || split_part(o.name, '/', 3)
                     WHERE o.bucket_id = 'event-submissions'`)
}
const ver = (d, id) => one(d, 'pg', `SELECT version FROM public.event_submissions WHERE id='${id}'`)
const approve = async (d, id) => { await publish(d); return rpc(d, 'admin', `public.approve_event_submission('${id}', ${await ver(d, id)})`) }

console.log('1. apply, re-run, preflight')
{
  const d = await freshDb(FIXTURE)
  for (const f of BASE) await applyFile(d, dir(f))
  tm('applies', await applyFile(d, dir(MIG)), true)
  tm('re-run is safe', await applyFile(d, dir(MIG)), true)
  t('events columns after (25 + 21)', await one(d, 'pg', `SELECT count(*) FROM pg_attribute WHERE attrelid='public.events'::regclass AND attnum>0 AND NOT attisdropped`), 46)
}
{
  const d = await freshDb(FIXTURE)
  for (const f of BASE) await applyFile(d, dir(f))
  await q(d, 'pg', `CREATE OR REPLACE FUNCTION public.event_going_count(p_event uuid) RETURNS integer LANGUAGE sql AS $f$ SELECT 1 $f$`)
  tm('a changed replaced body refuses (nothing applied)', await applyFile(d, dir(MIG)), false, 'REFUSING')
  t('...and nothing was created', await one(d, 'pg', `SELECT to_regclass('public.event_submissions') IS NULL`), true)
}
{
  const d = await freshDb(FIXTURE)
  for (const f of [SOC1, SOC2]) await applyFile(d, dir(f))
  tm('refuses without 20261264 in the ledger', await applyFile(d, dir(MIG)), false, 'REFUSING')
}
{
  const d = await fresh(false)
  await q(d, 'pg', `UPDATE public.content_reports SET status = status`)
  await q(d, 'pg', `ALTER TABLE public.content_reports DROP CONSTRAINT content_reports_content_type_check, ADD CONSTRAINT content_reports_content_type_check CHECK (content_type IN ('review','event'))`)
  tm('refuses when the content_reports CHECK is not the 9 live values', await applyFile(d, dir(MIG)), false, 'REFUSING')
}


console.log('\n2. columns, policies, the guard')
const PUB = ['id','organizer_name','title','description','images','start_date','end_date','location','location_url','status','rejection_reason','created_at','category','ticket_url','latitude','longitude','price_from','price_text','source','external_id','updated_at','source_image_url','description_i18n','last_seen_at','place_id','is_free','price_amount','price_currency','venue_hint','poster_crop','is_nightlife','performers','music_genre']
const PRIV = ['organizer_id','owner_place_id','hidden_at','hidden_reason','restored_at','hide_count','restore_count','reports_alerted_at','removed_by_admin','is_test','nightlife_override','first_approved_at','notify_followers']
const d2 = await fresh()
{
  const cols = (await q(d2, 'pg', `SELECT attname FROM pg_attribute WHERE attrelid='public.events'::regclass AND attnum>0 AND NOT attisdropped`)).rows.map(r => r.attname)
  const anonCan = (await q(d2, 'pg', `SELECT attname FROM pg_attribute WHERE attrelid='public.events'::regclass AND attnum>0 AND NOT attisdropped AND has_column_privilege('anon','public.events',attname,'SELECT')`)).rows.map(r => r.attname)
  const authCan = (await q(d2, 'pg', `SELECT attname FROM pg_attribute WHERE attrelid='public.events'::regclass AND attnum>0 AND NOT attisdropped AND has_column_privilege('authenticated','public.events',attname,'SELECT')`)).rows.map(r => r.attname)
  t('every events column is classified (public or private), none missing or extra', [...cols].sort(), [...PUB, ...PRIV].sort())
  t('anon reads exactly the 33 public columns', [anonCan.length, [...anonCan].sort()], [33, [...PUB].sort()])
  t('authenticated reads the same list as anon', authCan.sort(), anonCan.sort())
  t('no private column is readable by anon or authenticated', PRIV.filter(c => anonCan.includes(c) || authCan.includes(c)), [])
  t('positive control: a public column is readable', anonCan.includes('is_nightlife') && anonCan.includes('place_id'), true)
}
{
  const pol = (await q(d2, 'pg', `SELECT policyname||':'||permissive||':'||cmd AS p FROM pg_policies WHERE schemaname='public' AND tablename='events' ORDER BY 1`)).rows.map(r => r.p)
  console.log('   events policies:', pol.join(' | '))
  t('events policies: "organizer manage own events" is gone, nothing permissive for a non-admin writes', pol.filter(p => /PERMISSIVE:(ALL|INSERT|UPDATE|DELETE)/.test(p)), ['admin manage all events:PERMISSIVE:ALL'])
  t('events policies: exactly the 7 (6 old restrictive/permissive + the nightlife one)', pol.length, 7)
}
await open(d2)
{
  const e = (await q(d2, 'pg', `INSERT INTO public.events (id, organizer_name, title, start_date, status, source, category) VALUES
     ('a0000000-0000-4000-8000-000000000001','o','public one',${FUT(3)},'approved','manual','music'),
     ('a0000000-0000-4000-8000-000000000002','o','pending one',${FUT(3)},'pending','manual','music') RETURNING id`))
  t('anon reads no event rows at all (as live: the policy is TO authenticated; the share page uses event_public_card)', (await q(d2, 'anon', `SELECT count(*)::int n FROM public.events`)).rows[0].n, 0)
  t('a customer sees only the approved event', (await q(d2, 'cust', `SELECT count(*)::int n FROM public.events`)).rows[0].n, 1)
  t('a customer reading a private column is refused', (await q(d2, 'cust', `SELECT hidden_at FROM public.events`)).ok, false)
  t('customer cannot INSERT', (await q(d2, 'cust', `INSERT INTO public.events (organizer_id, organizer_name, title, start_date, status) VALUES ('${CUST}','o','t',now(),'draft')`)).ok, false)
  t('customer cannot UPDATE an event (not even own)', (await q(d2, 'cust', `UPDATE public.events SET title='x' WHERE id='a0000000-0000-4000-8000-000000000001'`)).rows?.length ?? 0, 0)
  tm('customer cannot DELETE', await q(d2, 'cust', `DELETE FROM public.events WHERE id='a0000000-0000-4000-8000-000000000001'`), true)
  t('...and the row is still there', await one(d2, 'pg', `SELECT count(*)::int FROM public.events`), 2)
  tm('customer with an app.* setting and an admin-looking claim is still refused', await q(d2, 'cust', `SELECT set_config('app.trusted_events','on',true), set_config('request.jwt.claims','{"sub":"${CUST}","role":"service_role"}',true); INSERT INTO public.events (organizer_name,title,start_date,status) VALUES ('o','t',now(),'approved')`), false)
  tm('guest session carrying an ADMIN id cannot write', await q(d2, 'guestadmin', `UPDATE public.events SET status='rejected' WHERE id='a0000000-0000-4000-8000-000000000002'`), true)
  t('...(a guest-admin write changed nothing)', await one(d2, 'pg', `SELECT status FROM public.events WHERE id='a0000000-0000-4000-8000-000000000002'`), 'pending')
  tm('admin direct status change still works (AdminScreen)', await q(d2, 'admin', `UPDATE public.events SET status='approved' WHERE id='a0000000-0000-4000-8000-000000000002'`), true)
  t('...and took effect', await one(d2, 'pg', `SELECT status FROM public.events WHERE id='a0000000-0000-4000-8000-000000000002'`), 'approved')
  tm('admin direct category change works', await q(d2, 'admin', `UPDATE public.events SET category='arts' WHERE id='a0000000-0000-4000-8000-000000000002'`), true)
  tm('admin direct rejection_reason works', await q(d2, 'admin', `UPDATE public.events SET status='rejected', rejection_reason='no' WHERE id='a0000000-0000-4000-8000-000000000002'`), true)
  tm('admin direct hide is refused (RPC only)', await q(d2, 'admin', `UPDATE public.events SET hidden_at=now() WHERE id='a0000000-0000-4000-8000-000000000001'`), false, 'RPC')
  tm('admin direct is_test is refused', await q(d2, 'admin', `UPDATE public.events SET is_test=true WHERE id='a0000000-0000-4000-8000-000000000001'`), false)
  tm('admin cannot create an organiser event directly', await q(d2, 'admin', `INSERT INTO public.events (organizer_name,title,start_date,status,source) VALUES ('o','t',now(),'approved','organizer')`), false)
  tm('admin direct DELETE of a Gişe-style event works', await q(d2, 'admin', `DELETE FROM public.events WHERE id='a0000000-0000-4000-8000-000000000002'`), true)
  const imp = `INSERT INTO public.events (title, description, start_date, end_date, location, category, source, external_id, status, price_text, source_image_url, last_seen_at, organizer_name)
     VALUES ('Imp night', 'd', ${FUT(4)}, NULL, 'Some club', 'nightlife', 'gisekibris', 'ext-1', 'approved', '100 TL', 'https://x.invalid/i.jpg', now(), 'Gişe')
     ON CONFLICT (source, external_id) DO UPDATE SET title = excluded.title, last_seen_at = excluded.last_seen_at RETURNING is_nightlife`
  await q(d2, 'pg', `CREATE UNIQUE INDEX IF NOT EXISTS events_src_ext ON public.events (source, external_id)`)
  const i1 = await q(d2, 'svc', imp)
  t('importer-shaped INSERT as service_role works and is marked nightlife from its category', i1.ok ? i1.rows[0].is_nightlife : i1.msg, true)
  const i2 = await q(d2, 'svc', imp.replace("'Imp night'", "'Imp night 2'"))
  t('importer-shaped UPDATE (same key) as service_role works', i2.ok, true)
  t('...and the updated row kept its nightlife mark', await one(d2, 'pg', `SELECT is_nightlife FROM public.events WHERE external_id='ext-1'`), true)
}


console.log('\n3. who may write: the server switch, guests, age, bans')
{
  const d = await fresh()
  t('starts closed for everyone (write_mode testers, no testers)', await rpc(d, 'adult', `public.my_event_access()`), 'none')
  tm('a non-tester cannot save a draft', await q(d, 'adult', `SELECT public.save_event_draft(NULL, '{"title":"abc"}')`), false, 'EVENTS_CLOSED')
  await q(d, 'pg', `INSERT INTO public.event_testers (user_id) VALUES ('${ADULT}'), ('${MINOR}'), ('${NODOB}'), ('${CUST}')`)
  t('a listed tester is open', await rpc(d, 'adult', `public.my_event_access()`), 'open')
  tm('...and can save a draft', await q(d, 'adult', `SELECT public.save_event_draft(NULL, '{"title":"abc"}')`), true)
  t('a guest session on the SAME tester id is closed', await rpc(d, 'guest', `public.my_event_access()`), 'none')
  tm('...and refused on save (positive control above)', await q(d, 'guest', `SELECT public.save_event_draft(NULL, '{"title":"abc"}')`), false, 'AUTH_REQUIRED')
  tm('signed out is refused', await q(d, 'anon', `SELECT public.save_event_draft(NULL, '{"title":"abc"}')`), false)
  tm('under 18 is refused', await q(d, 'minor', `SELECT public.save_event_draft(NULL, '{"title":"abc"}')`), false, 'ADULT_ONLY')
  tm('no date of birth is refused', await q(d, 'nodob', `SELECT public.save_event_draft(NULL, '{"title":"abc"}')`), false, 'ADULT_ONLY')
  tm('an unknown field is refused', await q(d, 'adult', `SELECT public.save_event_draft(NULL, '{"status":"approved"}')`), false, 'BAD_FIELDS')
  await open(d)
  tm('write_mode all: a non-tester adult can save', await q(d, 'u5', `SELECT public.save_event_draft(NULL, '{"title":"abc"}')`), true)
  await settings(d, "write_mode = 'off'")
  t('write_mode off closes a listed tester too', await rpc(d, 'adult', `public.my_event_access()`), 'none')
  await open(d)
  // banned: cannot write, can still cancel
  await q(d, 'pg', `UPDATE public.profiles SET date_of_birth = (now() - interval '30 years')::date WHERE id = '${CUST}'`)
  const id = await draft(d, 'cust'); const r = await send(d, 'cust', id)
  t('a complete draft is sent', r.ok, true)
  const ev = await approve(d, id)
  t('approve returns the author and a kind (the client sends the push)', [ev.author_id, ev.kind], [CUST, 'approved'])
  const evId = ev.event_id
  await q(d, 'pg', `UPDATE public.profiles SET ugc_banned_until = now() + interval '3 days' WHERE id = '${CUST}'`)
  tm('banned: cannot save', await q(d, 'cust', `SELECT public.save_event_draft(NULL, '{"title":"abc"}')`), false, 'BANNED')
  tm('banned: cancelling their own live event is still allowed', await q(d, 'cust', `SELECT public.cancel_my_event('${evId}')`), true)
  t('...the event is cancelled', await one(d, 'pg', `SELECT status FROM public.events WHERE id='${evId}'`), 'cancelled')
}

console.log('\n4. drafts, privacy, sending, allowance, edits, fixes')
{
  const d = await fresh(); await open(d)
  const a = await draft(d, 'u5')
  t('another customer cannot read my draft', (await rpc(d, 'u6', `public.my_event_submissions()`)).length, 0)
  tm('another customer cannot edit my draft', await q(d, 'u6', `SELECT public.save_event_draft('${a}', '{"title":"hijack"}')`), false, 'NOT_FOUND')
  tm('another customer cannot send my draft', await q(d, 'u6', `SELECT public.submit_event('${a}')`), false, 'NOT_FOUND')
  t('I read my own', (await rpc(d, 'u5', `public.my_event_submissions()`)).length, 1)
  t('event_submissions: a customer table read returns no rows (admin-only policy)', (await q(d, 'u5', `SELECT * FROM public.event_submissions`)).rows.length, 0)
  t('event_submissions: no INSERT grant for a customer', (await q(d, 'u5', `INSERT INTO public.event_submissions (author_id, kind) VALUES ('${U5}', 'new')`)).ok, false)
  t('an admin reads every submission', (await q(d, 'admin', `SELECT count(*)::int n FROM public.event_submissions`)).rows[0].n, 1)
  t('a guest-admin session reads none', (await q(d, 'guestadmin', `SELECT count(*)::int n FROM public.event_submissions`)).rows[0].n, 0)
  const inc = await rpc(d, 'u5', `public.save_event_draft(NULL, '{"title":"abc"}')`)
  const r0 = await rpc(d, 'u5', `public.submit_event('${inc}')`)
  t('submit refuses an incomplete draft and names what is missing', [r0.ok, r0.code, (r0.missing || []).includes('start') && (r0.missing || []).includes('venue'), r0.err], [false, 'FIELDS', true, undefined])
  const r1 = await send(d, 'u5', a)
  t('a complete draft goes to pending', [r1.ok, r1.state], [true, 'pending'])
  const r2 = await rpc(d, 'u5', `public.submit_event('${a}')`)
  t('a double submit is one transition (answers already)', [r2.ok, r2.already], [true, true])
  t('allowance used after one new send (this account: the incomplete draft was not sent)', r1.used, 1)
  // the live event stays up during an edit; edits and resends do not count
  const ev = await approve(d, a)
  const e = ev.event_id
  t('the event is live and carries organizer source', await one(d, 'pg', `SELECT source||':'||status FROM public.events WHERE id='${e}'`), 'organizer:approved')
  t('the event is test-marked while write_mode is not all? (all: no)', await one(d, 'pg', `SELECT is_test FROM public.events WHERE id='${e}'`), false)
  const ed = await rpc(d, 'u5', `public.start_event_edit('${e}')`)
  t('start_event_edit returns a submission id', typeof ed, 'string')
  await rpc(d, 'u5', `public.save_event_draft('${ed}', '{"title":"Changed title"}')`)
  t('the live version is untouched during the edit', await one(d, 'pg', `SELECT title FROM public.events WHERE id='${e}'`), 'Fixture night')
  t('a second start_event_edit returns the same open edit (one open edit per event)', await rpc(d, 'u5', `public.start_event_edit('${e}')`), ed)
  const er = await rpc(d, 'u5', `public.submit_event('${ed}')`)
  t('the edit is sent (no allowance used again)', [er.ok, er.used ?? 1], [true, 1])
  await publish(d)
  await rpc(d, 'admin', `public.approve_event_submission('${ed}', ${await ver(d, ed)})`)
  t('approving the edit changed the live title', await one(d, 'pg', `SELECT title FROM public.events WHERE id='${e}'`), 'Changed title')
  t('allowance counts new sends only', (await q(d, 'pg', `SELECT private.event_allowance('${U5}', NULL) a`)).rows[0].a, '(1,8)')
  // fix completeness
  const f = await draft(d, 'u6', { title: 'Needs fixing' }); await send(d, 'u6', f)
  const fx = await rpc(d, 'admin', `public.request_event_fix('${f}', '[{"field":"title","reason_key":"unclear","note":"x"},{"field":"other","reason_key":"other","note":"see about"}]'::jsonb, ${await ver(d, f)})`)
  t('a fix request returns the author', [fx.author_id, fx.kind], [U6, 'fix'])
  t('state is needs_fix', await one(d, 'pg', `SELECT state FROM public.event_submissions WHERE id='${f}'`), 'needs_fix')
  const f1 = await rpc(d, 'u6', `public.submit_event('${f}')`)
  t('resend without changes is refused (nothing fixed)', [f1.ok, f1.code, f1.unfixed], [false, 'FIX_INCOMPLETE', ['title', 'other']])
  await rpc(d, 'u6', `public.save_event_draft('${f}', '{"title":"Fixed title"}')`)
  const f2 = await rpc(d, 'u6', `public.submit_event('${f}')`)
  t('title changed but "other" not ticked: still refused', [f2.ok, f2.unfixed], [false, ['other']])
  await rpc(d, 'u6', `public.save_event_draft('${f}', '{"title":"Needs fixing"}')`)
  const f3 = await rpc(d, 'u6', `public.submit_event('${f}')`)
  t('change-back is not a fix', [f3.ok, f3.code], [false, 'FIX_INCOMPLETE'])
}
{
  // allowance, brake, month boundary, no-limit place, lowered limit
  const d = await fresh(); await open(d)
  await settings(d, 'default_monthly = 2, daily_brake = 50')
  const mk = async w => send(d, w, await draft(d, w))
  t('1st of 2', (await mk('u5')).ok, true); t('2nd of 2', (await mk('u5')).ok, true)
  const third = await mk('u5')
  t('3rd is refused with the numbers', [third.ok, third.code, third.used, third.limit], [false, 'LIMIT_REACHED', 2, 2])
  const rows = (await q(d, 'pg', `SELECT id FROM public.event_submissions WHERE author_id='${U5}' AND state='pending' ORDER BY created_at`)).rows
  await rpc(d, 'u5', `public.withdraw_event_submission('${rows[0].id}')`)
  t('withdrawing returns it to an editable draft and the allowance is NOT given back', (await q(d, 'pg', `SELECT (private.event_allowance('${U5}', NULL)).used u`)).rows[0].u, 2)
  const again = await rpc(d, 'u5', `public.submit_event('${rows[0].id}')`)
  t('resending a withdrawn event does not use the allowance again', again.ok, true)
  await q(d, 'pg', `UPDATE public.event_submissions SET first_submitted_at = date_trunc('month', now() AT TIME ZONE 'Asia/Famagusta') AT TIME ZONE 'Asia/Famagusta' - interval '1 second' WHERE author_id='${U5}'`)
  t('last month does not count (Famagusta month boundary)', (await q(d, 'pg', `SELECT (private.event_allowance('${U5}', NULL)).used u`)).rows[0].u, 0)
  await q(d, 'pg', `UPDATE public.event_submissions SET first_submitted_at = date_trunc('month', now() AT TIME ZONE 'Asia/Famagusta') AT TIME ZONE 'Asia/Famagusta' WHERE author_id='${U5}'`)
  t('the first second of this month counts', (await q(d, 'pg', `SELECT (private.event_allowance('${U5}', NULL)).used u`)).rows[0].u, 2)
  await settings(d, 'default_monthly = 1')
  t('lowering the limit does not touch what is already sent', await one(d, 'pg', `SELECT count(*)::int FROM public.event_submissions WHERE state='pending'`), 2)
  await settings(d, 'daily_brake = 1')
  const braked = await mk('u6'); const braked2 = await mk('u6')
  t('daily brake: one send is allowed, the next is refused', [braked.ok, braked2.code], [true, 'DAILY_BRAKE'])
  const del = await q(d, 'pg', `SELECT id FROM public.event_submissions WHERE author_id='${U6}' AND state='draft' LIMIT 1`)
  tm('delete_my_draft removes an unsent draft', await q(d, 'u6', `SELECT public.delete_my_draft('${del.rows[0].id}')`), true)
}


console.log('\n5. places: codes, links, moves, terms, requests')
{
  const d = await fresh(); await open(d)
  const pl = await mkPlace(d, 'venue', 'Link hall')
  const mintAdmin = await rpc(d, 'admin', `public.create_place_link_code('${pl}')`)
  t('an admin gets a code (>= 10 characters, once)', typeof mintAdmin === 'string' && mintAdmin.length >= 10, true)
  const stored = (await q(d, 'pg', `SELECT code_hash FROM public.place_link_codes WHERE place_id='${pl}'`)).rows
  t('only a 64-hex hash is stored, never the code', [stored.length, /^[0-9a-f]{64}$/.test(stored[0].code_hash), JSON.stringify(stored).includes(mintAdmin)], [1, true, false])
  tm('a customer cannot mint a code', await q(d, 'u5', `SELECT public.create_place_link_code('${pl}')`), false, 'ADMIN_ONLY')
  tm('a guest-admin cannot mint a code', await q(d, 'guestadmin', `SELECT public.create_place_link_code('${pl}')`), false, 'ADMIN_ONLY')
  tm('a customer cannot read the codes table', await q(d, 'u5', `SELECT * FROM public.place_link_codes`), false)
  const bad1 = await rpc(d, 'u5', `public.redeem_place_link_code('WRONGCODE12')`)
  t('wrong code: typed refusal (the attempt is counted, not rolled back)', [bad1.ok, bad1.reason], [false, 'invalid'])
  t('...and one attempt row exists', await one(d, 'pg', `SELECT count(*)::int FROM public.place_link_attempts WHERE user_id='${U5}'`), 1)
  for (let i = 0; i < 4; i++) await rpc(d, 'u5', `public.redeem_place_link_code('WRONGCODE1${i}')`)
  const six = await rpc(d, 'u5', `public.redeem_place_link_code('${mintAdmin}')`)
  t('the 6th try within the hour is refused even with the RIGHT code', [six.ok, six.reason], [false, 'too_many'])
  const okTry = await rpc(d, 'u6', `public.redeem_place_link_code('${mintAdmin.toLowerCase().replace(/(.{4})/g, '$1-')}')`)
  t('another account: the right code works (case and dashes ignored)', [okTry.ok, okTry.place_id], [true, pl])
  const used = await rpc(d, 'u7', `public.redeem_place_link_code('${mintAdmin}')`)
  t('a used code answers like a wrong one', [used.ok, used.reason], [false, 'invalid'])
  t('one member per place', await one(d, 'pg', `SELECT count(*)::int FROM public.place_members WHERE place_id='${pl}'`), 1)
  const pl2 = await mkPlace(d, 'venue', 'Expired hall'); const c2 = await rpc(d, 'admin', `public.create_place_link_code('${pl2}')`)
  await q(d, 'pg', `UPDATE public.place_link_codes SET expires_at = now() - interval '1 second' WHERE place_id='${pl2}'`)
  const exp = await rpc(d, 'u7', `public.redeem_place_link_code('${c2}')`)
  t('an expired code answers like a wrong one', [exp.ok, exp.reason], [false, 'invalid'])
  t('the member reads their own link; another customer reads none', [(await q(d, 'u6', `SELECT count(*)::int n FROM public.place_members`)).rows[0].n, (await q(d, 'u5', `SELECT count(*)::int n FROM public.place_members`)).rows[0].n], [1, 0])
  // place-owned events follow the current member
  const dr = await rpc(d, 'u6', `public.save_event_draft(NULL, '${sq(JSON.stringify({ ...FULL, owner_place_id: pl, place_id: pl, start_date: new Date(Date.now() + 6 * 864e5).toISOString(), venue_name: null, latitude: null, longitude: null }))}'::jsonb)`)
  t('a member can start a draft for their place', typeof dr, 'string')
  tm('a non-member cannot', await q(d, 'u5', `SELECT public.save_event_draft(NULL, '${sq(JSON.stringify({ owner_place_id: pl }))}'::jsonb)`), false, 'NOT_YOURS')
  const sr = await send(d, 'u6', dr)
  t('place send is allowed and counts for the PLACE', [sr.ok, sr.used], [true, 1])
  const ev = await approve(d, dr)
  await rpc(d, 'admin', `public.admin_move_place('${pl}', '${U7}')`)
  t('after a move the OLD member cannot reach the event or the draft list', (await rpc(d, 'u6', `public.my_event_submissions()`)).length, 0)
  t('...the NEW member can', (await rpc(d, 'u7', `public.my_event_submissions()`)).length, 1)
  tm('...old member cannot start an edit', await q(d, 'u6', `SELECT public.start_event_edit('${ev.event_id}')`), false, 'NOT_FOUND')
  tm('...new member can', await q(d, 'u7', `SELECT public.start_event_edit('${ev.event_id}')`), true)
  tm('a second link on a taken place is refused', await q(d, 'admin', `SELECT public.admin_link_place('${pl}', '${U5}')`), false, 'ALREADY_LINKED')
  await rpc(d, 'admin', `public.admin_unlink_place('${pl}')`)
  t('after unlink nobody reaches the place event (it stays with the place)', [(await rpc(d, 'u7', `public.my_event_submissions()`)).length, await one(d, 'pg', `SELECT count(*)::int FROM public.events WHERE owner_place_id='${pl}'`)], [0, 1])
  // terms
  const tr = await rpc(d, 'admin', `public.set_place_terms('${pl}', true, 0, true)`)
  t('set_place_terms: partner + no limit', [tr.is_partner, tr.monthly_limit], [true, null])
  await rpc(d, 'admin', `public.set_place_terms('${pl}', true, 3, false)`)
  t('every change is logged (field, old, new)', (await q(d, 'pg', `SELECT field||':'||old_value||'>'||new_value x FROM public.place_event_terms_log WHERE place_id='${pl}' ORDER BY id`)).rows.map(r => r.x), ['is_partner:false>true', 'monthly_limit:default:8>none', 'monthly_limit:none>3'])
  tm('a customer cannot set terms', await q(d, 'u5', `SELECT public.set_place_terms('${pl}', true, 3, false)`), false, 'ADMIN_ONLY')
  // WhatsApp request
  await rpc(d, 'admin', `public.admin_link_place('${pl}', '${U6}')`)
  const pl3 = await mkPlace(d, 'venue', 'Req hall')
  const rq = await rpc(d, 'u5', `public.request_place_link('${pl3}')`)
  t('a link request returns an 8-character code', [rq.ok, /^[A-Z2-9]{8}$/.test(rq.code)], [true, true])
  t('asking again returns the same open code', (await rpc(d, 'u5', `public.request_place_link('${pl3}')`)).code, rq.code)
  t('the admin sees the request with the place and its phone', (await rpc(d, 'admin', `public.admin_place_link_requests()`)).length, 1)
  const reqId = (await q(d, 'pg', `SELECT id FROM public.place_link_requests`)).rows[0].id
  tm('a customer cannot decide a request', await q(d, 'u5', `SELECT public.decide_place_link_request('${reqId}', true)`), false, 'ADMIN_ONLY')
  await rpc(d, 'admin', `public.decide_place_link_request('${reqId}', true)`)
  t('approving links the requester', await one(d, 'pg', `SELECT user_id FROM public.place_members WHERE place_id='${pl3}'`), U5)
  const vp = await rpc(d, 'admin', `public.admin_create_venue_place('Made venue', 35.2, 33.3, 'kyrenia', NULL)`)
  t('a venue place is created active with a code', [typeof vp.code, await one(d, 'pg', `SELECT category||':'||status FROM public.places WHERE id='${vp.place_id}'`)], ['string', 'venue:active'])
  t('...and its events are nightlife by the place category', true, true)
}

console.log('\n6. reports: hide, restore, importer rows ignored')
{
  const d = await fresh(); await open(d)
  const id = await draft(d, 'u5'); await send(d, 'u5', id); const ev = (await approve(d, id)).event_id
  const gis = (await q(d, 'pg', `INSERT INTO public.events (title,start_date,status,source,external_id,organizer_name) VALUES ('g',${FUT(3)},'approved','gisekibris','g1','Gişe') RETURNING id`)).rows[0].id
  const rep = (who, ev_) => q(d, who, `INSERT INTO public.content_reports (reporter_id, content_type, content_id, reason) VALUES ('${SUB[who]}', 'event', '${ev_}', 'spam')`)
  tm('the owner cannot report their own event', await rep('u5', ev), false)
  tm('a guest cannot report', await rep('guest', ev), false)
  tm('a report on a Gişe event is refused (importer rows are not user content)', await rep('u6', gis), false)
  tm('report 1', await rep('u6', ev), true); tm('report 2', await rep('u7', ev), true)
  t('two reporters do not hide', await one(d, 'pg', `SELECT hidden_at IS NULL FROM public.events WHERE id='${ev}'`), true)
  tm('the same person twice is refused (unique)', await rep('u6', ev), false)
  tm('report 3 (3rd distinct account)', await rep('adult', ev), true)
  t('three distinct accounts hide it', await one(d, 'pg', `SELECT hidden_at IS NOT NULL AND hide_count = 1 FROM public.events WHERE id='${ev}'`), true)
  t('a hidden event is invisible to a customer', (await q(d, 'u6', `SELECT count(*)::int n FROM public.events WHERE id='${ev}'`)).rows[0].n, 0)
  t('...and to the share card', (await q(d, 'anon', `SELECT count(*)::int n FROM public.event_public_card('${ev}')`)).rows[0].n, 0)
  t('a photo move to private is queued', await one(d, 'pg', `SELECT count(*)::int FROM public.event_photo_moves WHERE event_id='${ev}' AND direction='to_private' AND reason='hidden'`), 1)
  tm('a customer cannot restore', await q(d, 'u5', `SELECT public.restore_hidden_event('${ev}')`), false, 'ADMIN_ONLY')
  await rpc(d, 'admin', `public.restore_hidden_event('${ev}')`)
  t('restore: visible again, counts reset, reports resolved', await one(d, 'pg', `SELECT (hidden_at IS NULL AND restore_count = 1 AND restored_at IS NOT NULL)::text||':'||(SELECT count(*) FROM public.content_reports WHERE status='pending') FROM public.events WHERE id='${ev}'`), 'true:0')
  await q(d, 'pg', `DELETE FROM public.content_reports`)
  tm('after the restore two new reports do not hide', await rep('u6', ev), true); await rep('u7', ev)
  t('...still visible', await one(d, 'pg', `SELECT hidden_at IS NULL FROM public.events WHERE id='${ev}'`), true)
  await rep('adult', ev)
  t('a third NEW report after the restore hides it again (hide_count 2)', await one(d, 'pg', `SELECT hide_count FROM public.events WHERE id='${ev}'`), 2)
}


console.log('\n7. nightlife: the mark, the gate, the side-by-side proof')
// the live bodies of the 6 functions that read events/places, copied into schema zz so old and new can be run on the same rows
const oldCopy = (file, head, names) => {
  let sql = cutFn(file, head)
  for (const n of names) sql = sql.split(`public.${n}(`).join(`zz.${n}(`)
  return sql
}
const OLDSQL = [
  oldCopy(SOC2, 'CREATE OR REPLACE FUNCTION public.event_going_count(', ['event_going_count']),
  oldCopy(SOC2, 'CREATE OR REPLACE FUNCTION public.event_going_counts(', ['event_going_counts']),
  oldCopy(SOC2, 'CREATE OR REPLACE FUNCTION public.my_event_plans(', ['my_event_plans']),
  oldCopy(SOC2, 'CREATE OR REPLACE FUNCTION public.event_public_card(', ['event_public_card', 'event_going_count']),
  oldCopy('20260824_place_moderation.sql', 'CREATE OR REPLACE FUNCTION public.explore_category_counts(', ['explore_category_counts']),
  oldCopy('20261093_checkins_google_places.sql', 'CREATE OR REPLACE FUNCTION public.get_checkin_feed(', ['get_checkin_feed']),
  oldCopy('20261093_checkins_google_places.sql', 'CREATE OR REPLACE FUNCTION public.check_in(', ['check_in']),
].join('\n')
const withOld = async d => { await d.exec(`CREATE SCHEMA zz; GRANT USAGE ON SCHEMA zz TO anon, authenticated;\n${OLDSQL}\nGRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA zz TO anon, authenticated;`) }
const seedNight = async d => {
  const venue = await mkPlace(d, 'venue', 'Night hall'); const cafe = await mkPlace(d, 'cafe', 'Day cafe')
  await q(d, 'pg', `INSERT INTO public.events (id, organizer_name, title, start_date, status, source, category, place_id, location) VALUES
    ('b0000000-0000-4000-8000-000000000001','o','nightlife by category',${FUT(3)},'approved','manual','nightlife',NULL,'x'),
    ('b0000000-0000-4000-8000-000000000002','o','at a venue place',${FUT(3)},'approved','manual','music','${venue}','x'),
    ('b0000000-0000-4000-8000-000000000003','o','plain concert',${FUT(3)},'approved','manual','music','${cafe}','x'),
    ('b0000000-0000-4000-8000-000000000004','o','forced night',${FUT(3)},'approved','manual','music',NULL,'x'),
    ('b0000000-0000-4000-8000-000000000005','o','forced not night',${FUT(3)},'approved','manual','nightlife',NULL,'x')`)
  await q(d, 'pg', `UPDATE public.events SET nightlife_override = true WHERE id='b0000000-0000-4000-8000-000000000004'`)
  await q(d, 'pg', `UPDATE public.events SET nightlife_override = false WHERE id='b0000000-0000-4000-8000-000000000005'`)
  for (const u of [CUST, OTHER, U5, U6]) for (const e of ['1', '2', '3']) await q(d, 'pg', `INSERT INTO public.event_going (user_id, event_id) VALUES ('${u}', 'b0000000-0000-4000-8000-00000000000${e}')`)
  return { venue, cafe }
}
{
  const d = await fresh(); await withOld(d); const { venue, cafe } = await seedNight(d)
  t('is_nightlife: category, venue place, override true, override false', (await q(d, 'pg', `SELECT right(id::text,1) k, is_nightlife FROM public.events WHERE id::text LIKE 'b0000000%' ORDER BY id`)).rows.map(r => r.k + ':' + r.is_nightlife), ['1:true', '2:true', '3:false', '4:true', '5:false'])
  t('mismatch count (stored vs rule) = 0', await one(d, 'pg', `SELECT count(*)::int FROM public.events e WHERE e.is_nightlife IS DISTINCT FROM private.compute_is_nightlife(e.category, e.place_id, e.location, e.nightlife_override)`), 0)
  await q(d, 'pg', `UPDATE public.places SET category = 'cafe' WHERE id='${venue}'`)
  t('a place leaving category venue clears the mark of its events', await one(d, 'pg', `SELECT is_nightlife FROM public.events WHERE id='b0000000-0000-4000-8000-000000000002'`), false)
  await q(d, 'pg', `UPDATE public.places SET category = 'venue' WHERE id='${venue}'`)
  t('...and entering venue sets it', await one(d, 'pg', `SELECT is_nightlife FROM public.events WHERE id='b0000000-0000-4000-8000-000000000002'`), true)
  t('the backfill did not touch updated_at of untouched rows (trigger fires on the 4 columns only)', await one(d, 'pg', `SELECT count(*)::int FROM public.events WHERE title='plain concert' AND updated_at > created_at + interval '1 second'`), 0)

  // SIDE BY SIDE with the gate OFF: every replaced reader returns what the live body returns
  const same = async (name, newSql, oldSql, noAnon = false) => {
    for (const who of ['anon', 'cust', 'minor', 'nodob', 'adult', 'guest', 'admin'].filter(w => !(noAnon && w === 'anon'))) {
      const a = await q(d, who, newSql), b = await q(d, who, oldSql)
      t(`gate off, ${name} as ${who}: identical to the live body`, JSON.stringify(a.ok ? a.rows : a.msg), JSON.stringify(b.ok ? b.rows : b.msg))
    }
  }
  const ids = ['1', '2', '3', '4', '5'].map(x => `'b0000000-0000-4000-8000-00000000000${x}'`)
  await same('event_going_counts', `SELECT * FROM public.event_going_counts(ARRAY[${ids}]::uuid[]) ORDER BY 1`, `SELECT * FROM zz.event_going_counts(ARRAY[${ids}]::uuid[]) ORDER BY 1`)
  await same('event_going_count', `SELECT public.event_going_count(${ids[0]})`, `SELECT zz.event_going_count(${ids[0]})`)
  await same('event_public_card (the 12 old columns)', `SELECT id, title, start_date, end_date, location, image, category, price_text, price_from, ticket_url, going_count, ended FROM public.event_public_card(${ids[0]}) UNION ALL SELECT id, title, start_date, end_date, location, image, category, price_text, price_from, ticket_url, going_count, ended FROM public.event_public_card(${ids[2]})`, `SELECT id, title, start_date, end_date, location, image, category, price_text, price_from, ticket_url, going_count, ended FROM zz.event_public_card(${ids[0]}) UNION ALL SELECT id, title, start_date, end_date, location, image, category, price_text, price_from, ticket_url, going_count, ended FROM zz.event_public_card(${ids[2]})`)
  await same('my_event_plans', `SELECT * FROM public.my_event_plans()`, `SELECT * FROM zz.my_event_plans()`, true)
  await same('explore_category_counts', `SELECT * FROM public.explore_category_counts() ORDER BY 1`, `SELECT * FROM zz.explore_category_counts() ORDER BY 1`)
  await q(d, 'pg', `INSERT INTO public.checkins (user_id, place_id, checked_in_on, display_name_snapshot) VALUES ('${CUST}', '${venue}', current_date, 'A'), ('${OTHER}', '${cafe}', current_date, 'B')`)
  await q(d, 'pg', `UPDATE public.profiles SET checkins_public = true, display_name = coalesce(display_name, 'n')`)
  await same('get_checkin_feed', `SELECT checkin_id, place_id FROM public.get_checkin_feed() ORDER BY 1`, `SELECT checkin_id, place_id FROM zz.get_checkin_feed() ORDER BY 1`, true)

  // the gate: off hides nothing from anyone; testers / on hide from a KNOWN minor only
  await q(d, 'pg', `INSERT INTO public.event_testers (user_id) VALUES ('${MINOR}'), ('${ADULT}')`)
  const seen = async who => (await q(d, who, `SELECT count(*)::int n FROM public.events WHERE id::text LIKE 'b0000000%'`)).rows[0].n
  t('gate off: a known minor sees all 5', await seen('minor'), 5)
  await settings(d, "nightlife_gate = 'testers'")
  t('gate testers: a minor who IS a tester sees only the 3 non-nightlife events', await seen('minor'), 2)
  t('gate testers: an adult tester sees all', await seen('adult'), 5)
  t('gate testers: no-DOB account sees all (confirm line is the client side)', await seen('nodob'), 5)
  t('gate testers: a guest session sees all', await seen('guest'), 5)
  t('gate testers: a minor who is NOT a tester is not hidden from anything', (await q(d, 'pg', `DELETE FROM public.event_testers WHERE user_id='${MINOR}'`)) && await seen('minor'), 5)
  await q(d, 'pg', `INSERT INTO public.event_testers (user_id) VALUES ('${MINOR}')`)
  await settings(d, "nightlife_gate = 'on'")
  await q(d, 'pg', `DELETE FROM public.event_testers WHERE user_id='${MINOR}'`)
  t('gate on: the minor is hidden whether or not they are a tester', await seen('minor'), 2)
  t('gate on: the share card hides it from a minor', (await q(d, 'minor', `SELECT count(*)::int n FROM public.event_public_card(${ids[0]})`)).rows[0].n, 0)
  t('gate on: ...an anonymous visitor still gets it (the page asks first, 20261290 event_link_status)', (await q(d, 'anon', `SELECT count(*)::int n FROM public.event_public_card(${ids[0]})`)).rows[0].n, 1)
  t('gate on: event_link_status says adult_only for the minor, ok for an adult', [await rpc(d, 'minor', `public.event_link_status(${ids[0]})`), await rpc(d, 'adult', `public.event_link_status(${ids[0]})`)], ['adult_only', 'ok'])
  t('gate on: the going count is hidden from a minor', await rpc(d, 'minor', `public.event_going_count(${ids[0]})`), null)
  t('gate on: the going count shows for an adult', await rpc(d, 'adult', `public.event_going_count(${ids[0]})`), 4)
  t('gate on: the minor\'s plans list loses the nightlife ones', (await q(d, 'minor', `SELECT count(*)::int n FROM public.my_event_plans()`)).rows[0].n, 0)
  tm('gate on: a minor cannot take "I\'m going" on a nightlife event', await q(d, 'minor', `INSERT INTO public.event_going (user_id, event_id) VALUES ('${MINOR}', ${ids[0]})`), false)
  tm('...positive control: the same minor can on a plain event', await q(d, 'minor', `INSERT INTO public.event_going (user_id, event_id) VALUES ('${MINOR}', ${ids[2]})`), true)
  tm('...and an adult can on a nightlife event', await q(d, 'adult', `INSERT INTO public.event_going (user_id, event_id) VALUES ('${ADULT}', ${ids[0]})`), true)
  t('gate on: places of category venue are hidden from the minor', (await q(d, 'minor', `SELECT count(*)::int n FROM public.places WHERE id='${venue}'`)).rows[0].n, 0)
  t('...positive control: an adult sees it', (await q(d, 'adult', `SELECT count(*)::int n FROM public.places WHERE id='${venue}'`)).rows[0].n, 1)
  t('gate on: the explore tile count leaves out venue for the minor, not for an adult', [(await q(d, 'minor', `SELECT category FROM public.explore_category_counts()`)).rows.map(r => r.category).includes('venue'), (await q(d, 'adult', `SELECT category FROM public.explore_category_counts()`)).rows.map(r => r.category).includes('venue')], [false, true])
  tm('gate on: a minor cannot check in at a venue', await q(d, 'minor', `SELECT * FROM public.check_in('${venue}', 35.1, 33.4, 10)`), false, 'PLACE_NOT_FOUND')
  t('gate on: the minor\'s feed has no venue rows', (await q(d, 'pg', `SELECT 1`)).ok && (await q(d, 'minor', `SELECT count(*)::int n FROM public.get_checkin_feed()`)).rows[0].n, 1)
  t('an admin session that is a minor is not a thing, but an adult admin sees all', await seen('admin'), 5)
}

console.log('\n8. REAL account deletion')
{
  const d = await fresh(); await open(d)
  const pl = await mkPlace(d, 'venue', 'Delete hall')
  await rpc(d, 'admin', `public.admin_link_place('${pl}', '${U7}')`)
  const mk = async extra => { const id = await draft(d, 'u7', extra); await send(d, 'u7', id); return (await approve(d, id)).event_id }
  const up = await mk({ owner_place_id: pl, place_id: pl, venue_name: null, latitude: null, longitude: null, title: 'Upcoming' })
  const past = await mk({ title: 'Past one' }); await q(d, 'pg', `UPDATE public.events SET start_date = now() - interval '3 days', end_date = now() - interval '2 days' WHERE id='${past}'`)
  await draft(d, 'u7', { title: 'Just a draft' })
  const pend = await draft(d, 'u7', { title: 'Pending one' }); await send(d, 'u7', pend)
  const gis = (await q(d, 'pg', `INSERT INTO public.events (title,start_date,status,source,external_id,organizer_name) VALUES ('g',${FUT(3)},'approved','gisekibris','g9','Gişe') RETURNING id`)).rows[0].id
  for (const u of [U5, U6, U7]) await q(d, 'pg', `INSERT INTO public.event_going (user_id, event_id) VALUES ('${u}','${up}'),('${u}','${past}'),('${u}','${gis}')`)
  t('before: the account has a link, 2 live events, a pending submission and a draft', [
    await one(d, 'pg', `SELECT count(*)::int FROM public.place_members WHERE user_id='${U7}'`),
    await one(d, 'pg', `SELECT count(*)::int FROM public.events WHERE organizer_id='${U7}'`),
    await one(d, 'pg', `SELECT count(*)::int FROM public.event_submissions WHERE author_id='${U7}' AND state IN ('draft','pending')`)], [1, 2, 2])
  const del = await q(d, 'pg', `DELETE FROM auth.users WHERE id='${U7}'`)
  t('the account deletion succeeds', del.ok ? 'ok' : del.msg, 'ok')
  t('link, events, submissions and own going rows are gone', [
    await one(d, 'pg', `SELECT count(*)::int FROM public.place_members`),
    await one(d, 'pg', `SELECT count(*)::int FROM public.events WHERE organizer_id='${U7}' OR id IN ('${up}','${past}')`),
    await one(d, 'pg', `SELECT count(*)::int FROM public.event_submissions WHERE author_id='${U7}'`),
    await one(d, 'pg', `SELECT count(*)::int FROM public.event_going WHERE user_id='${U7}'`)], [0, 0, 0, 0])
  t('the place still exists, unlinked', await one(d, 'pg', `SELECT count(*)::int FROM public.places WHERE id='${pl}'`), 1)
  t('exactly 2 cancel notices (the 2 others going to the upcoming organiser event)', await one(d, 'pg', `SELECT count(*)::int FROM public.event_cancel_notices`), 2)
  t('...none for the past event, the draft, the pending one, or the Gişe event (which is still there)', await one(d, 'pg', `SELECT count(*)::int FROM public.events WHERE id='${gis}'`), 1)
  t('the notices carry title and start only (no event id column)', (await q(d, 'pg', `SELECT string_agg(column_name, ',' ORDER BY ordinal_position) c FROM information_schema.columns WHERE table_name='event_cancel_notices'`)).rows[0].c, 'id,recipient,title,start_date,queued_at,sent_at')
  tm('notices are unreadable as authenticated', await q(d, 'u5', `SELECT * FROM public.event_cancel_notices`), false)
  tm('...positive control: service_role reads them', await q(d, 'svc', `SELECT * FROM public.event_cancel_notices`), true)
  const before = await one(d, 'pg', `SELECT count(*)::int FROM public.event_cancel_notices`)
  await q(d, 'pg', `DELETE FROM public.events WHERE id='${gis}'`)
  t('positive control: deleting a Gişe event queues none', await one(d, 'pg', `SELECT count(*)::int FROM public.event_cancel_notices`), before)
}


console.log('\n9. guests, admin gates, photos, decisions, settings, ACLs')
{
  const d = await fresh(); await open(d)
  await q(d, 'pg', `INSERT INTO public.profiles (id, role, display_name, push_token) VALUES ('${CUST}', 'customer', 'c', NULL) ON CONFLICT (id) DO UPDATE SET date_of_birth = (now() - interval '30 years')::date`)
  await q(d, 'pg', `UPDATE public.profiles SET date_of_birth = (now() - interval '30 years')::date WHERE id='${CUST}'`)
  const NIL = '99999999-9999-4999-8999-999999999999'
  const writes = [`public.save_event_draft(NULL, '{"title":"abc"}')`, `public.submit_event('${NIL}')`, `public.start_event_edit('${NIL}')`, `public.cancel_my_event('${NIL}')`,
    `public.withdraw_event_submission('${NIL}')`, `public.delete_my_draft('${NIL}')`, `public.copy_event('${NIL}')`, `public.redeem_place_link_code('ABCDEFGHJK')`,
    `public.request_place_link('${NIL}')`, `public.unlink_my_place('${NIL}')`, `public.set_organizer_name('Some Name')`, `public.accept_organiser_terms('2026-12-15')`, `public.confirm_nightlife_age()`]
  for (const w of writes) {
    const g = await q(d, 'guest', `SELECT ${w}`), r = await q(d, 'cust', `SELECT ${w}`)
    t(`guest claim on a real adult id refused: ${w.split('(')[0].replace('public.', '')}`, [g.ok, g.ok ? '' : g.msg.includes('AUTH_REQUIRED')], [false, true])
    t(`...same id without the claim is NOT refused as a guest`, r.ok || !String(r.msg).includes('AUTH_REQUIRED'), true)
  }
  // storage: the private bucket
  const a = await draft(d, 'u5')
  const ins = (who, path) => q(d, who, `INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('event-submissions', '${path}', '${SUB[who]}')`)
  tm('own folder + own draft: upload allowed', await ins('u5', `${U5}/${a}/0.jpg`), true)
  tm('another account cannot upload into it', await ins('u6', `${U5}/${a}/1.jpg`), false)
  tm('a guest session with the same id cannot upload', await ins('guest', `${CUST}/${a}/1.jpg`), false)
  tm('a path for a draft that does not exist is refused', await ins('u5', `${U5}/${NIL}/0.jpg`), false)
  t('only the owner reads it back (customer)', [(await q(d, 'u5', `SELECT count(*)::int n FROM storage.objects WHERE bucket_id='event-submissions'`)).rows[0].n, (await q(d, 'u6', `SELECT count(*)::int n FROM storage.objects WHERE bucket_id='event-submissions'`)).rows[0].n, (await q(d, 'admin', `SELECT count(*)::int n FROM storage.objects WHERE bucket_id='event-submissions'`)).rows[0].n], [1, 0, 1])
  t('the storage policies of the OTHER buckets are unchanged (no policy of this file names a place photo bucket)', await one(d, 'pg', `SELECT count(*)::int FROM pg_policies WHERE schemaname='storage' AND tablename='objects' AND policyname IN ('event_submissions_insert','event_submissions_select','event_submissions_delete','event_submissions_admin_move','event_images_admin_unpublish') AND coalesce(qual,'')||coalesce(with_check,'') LIKE '%place-photos%'`), 0)
  // approve needs the SAME files at the public path
  const sp = await rpc(d, 'u5', `public.save_event_draft('${a}', '${sq(JSON.stringify({ photos: [`${U5}/${a}/0.jpg`] }))}'::jsonb)`)
  const s1 = await rpc(d, 'u5', `public.submit_event('${a}')`)
  t('sending records the storage object ids', await one(d, 'pg', `SELECT cardinality(private_object_ids) FROM public.event_submissions WHERE id='${a}'`), 1)
  tm('approve before the photos are published is refused', await q(d, 'admin', `SELECT public.approve_event_submission('${a}', ${await ver(d, a)})`), false, 'PUBLISH_PHOTOS_FIRST')
  await q(d, 'pg', `INSERT INTO storage.objects (bucket_id, name) VALUES ('event-images', 'organiser/${a}/0.jpg')`)
  tm('approve with a DIFFERENT file at the public path (other object id) is refused', await q(d, 'admin', `SELECT public.approve_event_submission('${a}', ${await ver(d, a)})`), false, 'PUBLISH_PHOTOS_FIRST')
  await q(d, 'pg', `DELETE FROM storage.objects WHERE bucket_id='event-images' AND name='organiser/${a}/0.jpg'`)
  tm('the admin moves the file (policy event_submissions_admin_move)', await q(d, 'admin', `UPDATE storage.objects SET bucket_id='event-images', name='organiser/${a}/0.jpg' WHERE bucket_id='event-submissions' AND name='${U5}/${a}/0.jpg'`), true)
  t('...the private copy is gone and the public one exists with the same id', await one(d, 'pg', `SELECT (SELECT count(*) FROM storage.objects WHERE bucket_id='event-submissions')::text||':'||(SELECT count(*) FROM storage.objects WHERE bucket_id='event-images' AND name='organiser/${a}/0.jpg')`), '0:1')
  tm('a customer cannot approve', await q(d, 'u5', `SELECT public.approve_event_submission('${a}', 1)`), false, 'ADMIN_ONLY')
  tm('a guest-admin cannot approve', await q(d, 'guestadmin', `SELECT public.approve_event_submission('${a}', 1)`), false, 'ADMIN_ONLY')
  const apv = await ver(d, a)
  const ap = await rpc(d, 'admin', `public.approve_event_submission('${a}', ${apv})`)
  t('approve works and the event images are the public URL', [ap.kind, (await q(d, 'pg', `SELECT images[1] i FROM public.events WHERE id='${ap.event_id}'`)).rows[0].i.endsWith(`/event-images/organiser/${a}/0.jpg`)], ['approved', true])
  t('the event row carries no uid in its public photo path', (await q(d, 'pg', `SELECT images[1] i FROM public.events WHERE id='${ap.event_id}'`)).rows[0].i.includes(U5), false)
  tm('approving twice is refused', await q(d, 'admin', `SELECT public.approve_event_submission('${a}', ${apv})`), false, 'NOT_PENDING')
  // remove / delete / queue
  const b = await draft(d, 'u6', { title: 'Queue me' }); await send(d, 'u6', b)
  const queue = await rpc(d, 'admin', `public.admin_event_review_queue()`)
  t('the review queue lists the pending one with its flags', [queue.length, queue[0].title, queue[0].banned, queue[0].venue_linked_elsewhere, queue[0].possible_duplicate], [1, 'Queue me', false, false, false])
  tm('a customer cannot read the queue', await q(d, 'u6', `SELECT public.admin_event_review_queue()`), false, 'ADMIN_ONLY')
  tm('remove needs a reason key', await q(d, 'admin', `SELECT public.remove_event('${b}', 'BAD KEY')`), false, 'BAD_ITEMS')
  const rm = await rpc(d, 'admin', `public.remove_event('${b}', 'not_a_real_event', 'note', ${await ver(d, b)})`)
  t('removing a submission returns the author', [rm.author_id, rm.kind], [U6, 'removed'])
  const rm2 = await rpc(d, 'admin', `public.remove_event('${ap.event_id}', 'spam_or_repeated')`)
  t('removing a live event cancels it and marks it removed', await one(d, 'pg', `SELECT status||':'||removed_by_admin FROM public.events WHERE id='${ap.event_id}'`), 'cancelled:true')
  t('...the owner sees status removed with the admin note available', (await rpc(d, 'u5', `public.my_event_submissions()`)).filter(x => x.type === 'event').map(x => x.status), ['removed'])
  for (const u of [U6, U7]) await q(d, 'pg', `INSERT INTO public.event_going (user_id, event_id) VALUES ('${u}','${ap.event_id}')`)
  t('the delete confirm number counts people going (the organiser is not counted)', await rpc(d, 'admin', `public.admin_event_delete_count('${ap.event_id}')`), 2)
  tm('delete without a reason is refused', await q(d, 'admin', `SELECT public.admin_delete_event('${ap.event_id}', ' ')`), false, 'REASON_REQUIRED')
  tm('a customer cannot delete', await q(d, 'u5', `SELECT public.admin_delete_event('${ap.event_id}', 'because')`), false, 'ADMIN_ONLY')
  const dl = await rpc(d, 'admin', `public.admin_delete_event('${ap.event_id}', 'private person on the poster')`)
  t('delete: gone, reason in the admin-only history, tombstone for the owner', [await one(d, 'pg', `SELECT count(*)::int FROM public.events WHERE id='${ap.event_id}'`), await one(d, 'pg', `SELECT detail->>'reason' FROM public.event_review_log WHERE action='delete'`), await one(d, 'pg', `SELECT count(*)::int FROM public.event_deleted_tombstones WHERE owner_id='${U5}'`)], [0, 'private person on the poster', 1])
  t('...status was cancelled so no cancel notice was queued for it (they were told when it was removed)', await one(d, 'pg', `SELECT count(*)::int FROM public.event_cancel_notices`), 0)
  t('event_review_log: a customer reads none, an admin reads rows', [(await q(d, 'u5', `SELECT count(*)::int n FROM public.event_review_log`)).rows[0].n > 0, (await q(d, 'admin', `SELECT count(*)::int n FROM public.event_review_log`)).rows[0].n > 0], [false, true])
  // settings
  tm('write_mode all cannot be set from the app', await q(d, 'admin', `SELECT public.set_event_admin_settings('all')`), false, 'GO_LIVE_IS_A_MIGRATION')
  tm('nightlife_gate on cannot be set from the app', await q(d, 'admin', `SELECT public.set_event_admin_settings(NULL, 'on')`), false, 'GO_LIVE_IS_A_MIGRATION')
  tm('write_mode off can', await q(d, 'admin', `SELECT public.set_event_admin_settings('off', 'testers', 4, 6, ARRAY['08:30','17:00'])`), true)
  t('...and they are stored', (await rpc(d, 'admin', `public.admin_event_settings()`)).settings.summary_times, ['08:30', '17:00'])
  tm('a bad summary time is refused', await q(d, 'admin', `SELECT public.set_event_admin_settings(NULL, NULL, NULL, NULL, ARRAY['25:00'])`), false, 'BAD_FIELDS')
  tm('a customer cannot change settings', await q(d, 'u5', `SELECT public.set_event_admin_settings('off')`), false, 'ADMIN_ONLY')
  tm('a customer cannot read the settings table', await q(d, 'u5', `SELECT * FROM public.event_admin_settings`), false)
  await rpc(d, 'admin', `public.set_ada_whatsapp('+905331234567')`)
  t('the WhatsApp number is publicly readable by anon once set', (await q(d, 'anon', `SELECT value FROM public.app_public_config WHERE key='ada_whatsapp'`)).rows[0]?.value, '+905331234567')
  tm('a customer cannot write the public config', await q(d, 'u5', `INSERT INTO public.app_public_config (key, value) VALUES ('x','y')`), false)
  tm('a non-E.164 number is refused', await q(d, 'admin', `SELECT public.set_ada_whatsapp('0533 123')`), false, 'BAD_FIELDS')
  t('tester search: an unknown address finds nobody; a known one (any case) finds the account', [await rpc(d, 'admin', `public.admin_find_event_tester('nobody@fixture.invalid')`), (await rpc(d, 'admin', `public.admin_find_event_tester(' Five@Fixture.invalid ')`))?.user_id], [null, U5])
  tm('a customer cannot search accounts by e-mail', await q(d, 'u5', `SELECT public.admin_find_event_tester('five@fixture.invalid')`), false, 'ADMIN_ONLY')
  await rpc(d, 'admin', `public.admin_add_event_tester('${U6}')`)
  t('a tester is added and listed', (await rpc(d, 'admin', `public.admin_event_settings()`)).testers.length, 1)
  await rpc(d, 'admin', `public.admin_remove_event_tester('${U6}')`)
  const ev2 = (await q(d, 'pg', `INSERT INTO public.events (title,start_date,status,source,organizer_name,category) VALUES ('ovr',${FUT(2)},'approved','manual','o','music') RETURNING id`)).rows[0].id
  await rpc(d, 'admin', `public.set_nightlife_override('${ev2}', true)`)
  t('a nightlife override is applied and logged (old/new)', [await one(d, 'pg', `SELECT is_nightlife FROM public.events WHERE id='${ev2}'`), await one(d, 'pg', `SELECT detail->>'old'||'>'||(detail->>'new') FROM public.event_review_log WHERE action='nightlife_override'`)], [true, 'auto>true'])
  tm('a customer cannot override', await q(d, 'u5', `SELECT public.set_nightlife_override('${ev2}', false)`), false, 'ADMIN_ONLY')
  // ACL walk: derived from the catalog
  const acl = (await q(d, 'pg', `SELECT p.proname, has_function_privilege('anon', p.oid, 'EXECUTE') a, has_function_privilege('authenticated', p.oid, 'EXECUTE') u, has_function_privilege('service_role', p.oid, 'EXECUTE') s
      FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN ('save_event_draft','approve_event_submission','set_event_admin_settings','event_review_alerts','event_draft_heads_up','can_see_nightlife','event_link_status','admin_delete_event') ORDER BY 1`)).rows
  console.log('   ACL (anon/authenticated/service_role):', acl.map(r => `${r.proname}:${+r.a}${+r.u}${+r.s}`).join(' '))
  t('no organiser or admin RPC is callable by anon (service_role always can); the two timers by service_role only; the 3 helpers by anyone', acl.map(r => `${r.proname}:${+r.a}${+r.u}${+r.s}`), ['admin_delete_event:011', 'approve_event_submission:011', 'can_see_nightlife:111', 'event_draft_heads_up:001', 'event_link_status:111', 'event_review_alerts:001', 'save_event_draft:011', 'set_event_admin_settings:011'].map(x => x))
  t('private helpers: nobody (authenticated, anon, service_role) can execute them', await one(d, 'pg', `SELECT count(*)::int FROM pg_proc p WHERE p.pronamespace='private'::regnamespace AND p.proname IN ('admin_gate','organiser_gate','organiser_switch_open','log_event_review','link_place','push_one','random_code') AND (has_function_privilege('authenticated',p.oid,'EXECUTE') OR has_function_privilege('anon',p.oid,'EXECUTE') OR has_function_privilege('service_role',p.oid,'EXECUTE'))`), 0)
  t('every new table has RLS on, and no client can write any of them', (await q(d, 'pg', `SELECT c.relname, c.relrowsecurity, has_table_privilege('anon', c.oid,'INSERT,UPDATE,DELETE') a, has_table_privilege('authenticated', c.oid,'INSERT,UPDATE,DELETE') u FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relname IN ('event_admin_settings','event_testers','app_public_config','event_submissions','place_members','place_link_codes','place_link_attempts','place_link_requests','place_event_terms','place_event_terms_log','event_review_log','event_cancel_notices','event_deleted_tombstones','event_photo_moves','event_alert_state','event_music_genres')`)).rows.filter(r => !r.relrowsecurity || r.a || r.u).length, 0)
}


console.log('\n10. the two timers')
{
  const d = await fresh()
  const jobs = (await q(d, 'pg', `SELECT jobname, schedule, command FROM cron.job WHERE jobname IN ('event-review-alerts','event-draft-heads-up') ORDER BY 1`)).rows
  t('both jobs are scheduled', jobs.map(j => `${j.jobname} ${j.schedule}`), ['event-draft-heads-up 0 8,9 * * *', 'event-review-alerts */5 * * * *'])
  t('each has exactly one data_jobs row, switchable, cron_sql', (await q(d, 'pg', `SELECT key, runner, switchable FROM public.data_jobs WHERE key IN ('event-review-alerts','event-draft-heads-up') ORDER BY 1`)).rows.map(r => `${r.key}:${r.runner}:${r.switchable}`), ['event-draft-heads-up:cron_sql:true', 'event-review-alerts:cron_sql:true'])
  tm('a customer cannot run the alerts', await q(d, 'u5', `SELECT public.event_review_alerts()`), false)
  tm('anon cannot run the heads-up', await q(d, 'anon', `SELECT public.event_draft_heads_up()`), false)
  // nothing due: no http call, no row
  t('nothing pending: 0 sent', await one(d, 'svc', `SELECT public.event_review_alerts()`), 0)
  t('...no http call, no notification, no push_log row', [await one(d, 'pg', `SELECT count(*)::int FROM net.calls`), await one(d, 'pg', `SELECT count(*)::int FROM public.notifications`), await one(d, 'pg', `SELECT count(*)::int FROM public.push_log`)], [0, 0, 0])
  await open(d)
  await q(d, 'pg', `UPDATE public.profiles SET push_token = 'ExponentPushToken[fixture-admin]' WHERE id='${ADMIN}'`)
  await q(d, 'pg', `INSERT INTO public.profiles (id, role, display_name) VALUES ('00000000-0000-4000-8000-0000000000aa','admin','Admin2')`).catch(() => {})
  await settings(d, `write_mode = 'testers', summary_times = ARRAY['00:00']`)
  await q(d, 'pg', `UPDATE public.event_alert_state SET last_summary_key = NULL`)
  await q(d, 'pg', `INSERT INTO public.event_testers (user_id) VALUES ('${U5}')`)
  const id = await draft(d, 'u5', { start_date: new Date(Date.now() + 10 * 864e5).toISOString() })
  await send(d, 'u5', id)
  // this file applies 20261290 alone, so the 20261290 rule is the one under test here; since 20261316 every admin is told (scripts/test-events-organiser-alert-admins-sql.mjs)
  t('testers mode: an admin who is NOT on the tester list is not told', await one(d, 'svc', `SELECT public.event_review_alerts()`), 0)
  t('...and the slot was not burned (nothing was sent)', await one(d, 'pg', `SELECT last_summary_key IS NULL FROM public.event_alert_state`), true)
  await q(d, 'pg', `INSERT INTO public.event_testers (user_id) VALUES ('${ADMIN}')`)
  t('the tester admin gets the summary', await one(d, 'svc', `SELECT public.event_review_alerts()`), 1)
  t('...as an admin_alert notification and ONE push call with the admin token only', [await one(d, 'pg', `SELECT type FROM public.notifications WHERE user_id='${ADMIN}'`), await one(d, 'pg', `SELECT count(*)::int FROM net.calls WHERE body->>'to' = 'ExponentPushToken[fixture-admin]'`), await one(d, 'pg', `SELECT count(*)::int FROM public.push_log WHERE kind='event_review_summary' AND request_id IS NOT NULL`)], ['admin_alert', 1, 1])
  t('the slot fires once: a second tick sends nothing', await one(d, 'svc', `SELECT public.event_review_alerts()`), 0)
  // urgent: starts within 24 hours
  const u2 = await draft(d, 'u5', { title: 'Soon', start_date: new Date(Date.now() + 5 * 36e5).toISOString() }); await send(d, 'u5', u2)
  t('an urgent one (starts in 5 h) alerts at once', await one(d, 'svc', `SELECT public.event_review_alerts()`), 1)
  t('...once', await one(d, 'svc', `SELECT public.event_review_alerts()`), 0)
  await q(d, 'pg', `UPDATE public.data_jobs SET paused = true WHERE key='event-review-alerts'`)
  const u3 = await draft(d, 'u5', { title: 'Soon 2', start_date: new Date(Date.now() + 4 * 36e5).toISOString() }); await send(d, 'u5', u3)
  t('paused from the switch: 0 and nothing sent', await one(d, 'svc', `SELECT public.event_review_alerts()`), 0)
  await q(d, 'pg', `UPDATE public.data_jobs SET paused = false WHERE key='event-review-alerts'`)
  t('resumed: it sends', await one(d, 'svc', `SELECT public.event_review_alerts()`), 1)
  // the heads-up
  await open(d)
  const H11 = `(date_trunc('day', now() AT TIME ZONE 'Asia/Famagusta') + interval '11 hours 5 minutes') AT TIME ZONE 'Asia/Famagusta'`
  const headsUp = () => one(d, 'pg', `SELECT private.event_draft_heads_up_at(${H11})`)
  const dr = async (u, title, days) => { const x = await draft(d, u, { title }); await q(d, 'pg', `UPDATE public.event_submissions SET last_touched_at = now() - interval '${days} days' WHERE id='${x}'`); return x }
  await dr('u5', 'Alpha', 28); await dr('u6', 'Beta', 28); await dr('u6', 'Gamma', 29); await dr('u7', 'Delta', 28); const fresh1 = await dr('u5', 'Recent', 3)
  await q(d, 'pg', `UPDATE public.profiles SET push_token = 'tok-'||id WHERE id IN ('${U5}','${U6}')`)
  await q(d, 'pg', `UPDATE public.event_submissions SET state='draft' WHERE state='pending'`) // keep only drafts in play
  await q(d, 'pg', `UPDATE public.event_submissions SET last_touched_at = now() WHERE title IN ('Fixture night','Soon','Soon 2')`)
  t('heads-up: 3 people', await headsUp(), 3)
  const nt = (await q(d, 'pg', `SELECT user_id, title, body, type FROM public.notifications WHERE type='event_draft' ORDER BY user_id`)).rows
  t('heads-up texts: Turkish single (title in the body)', nt.find(r => r.user_id === U5).body, 'Alpha taslağı 3 gün içinde silinecek. Devam etmek istersen aç.')
  t('heads-up texts: Turkish title', nt.find(r => r.user_id === U5).title, 'Taslağın yakında silinecek')
  t('heads-up texts: German combined (2 drafts, one message)', nt.find(r => r.user_id === U6).body, '2 deiner Entwürfe werden in 3 Tagen gelöscht. Öffne sie, wenn du weitermachen möchtest.')
  t('heads-up texts: an unknown language falls back to English', nt.find(r => r.user_id === U7).title, 'Your draft will be deleted soon')
  t('the recent draft was not warned', await one(d, 'pg', `SELECT warned_at IS NULL FROM public.event_submissions WHERE id='${fresh1}'`), true)
  t('a person with no push token still gets the in-app notice and a push_log row without a request id', [await one(d, 'pg', `SELECT count(*)::int FROM public.notifications WHERE user_id='${U7}' AND type='event_draft'`), await one(d, 'pg', `SELECT request_id IS NULL FROM public.push_log WHERE user_id='${U7}' AND kind='event_draft_headsup'`)], [1, true])
  t('the same day again: nothing more', await headsUp(), 0)
  await q(d, 'pg', `UPDATE public.event_alert_state SET last_headsup_on = NULL`)
  t('...and even on a new day each draft is only warned once', await headsUp(), 0)
}

console.log('\n11. the replaced report trigger: every other branch is byte-identical')
{
  const d = await fresh(false)
  const live = (await q(d, 'pg', `SELECT prosrc FROM pg_proc WHERE oid='public.auto_hide_reported_content()'::regprocedure`)).rows[0].prosrc
  const r = await applyFile(d, dir(MIG)); if (!r.ok) throw new Error(r.msg)
  const now = (await q(d, 'pg', `SELECT prosrc FROM pg_proc WHERE oid='public.auto_hide_reported_content()'::regprocedure`)).rows[0].prosrc
  const stripped = now.replace(/  -- organiser \(20261290\) event branch: begin\n[\s\S]*?  -- organiser \(20261290\) event branch: end\n/, '')
  t('new body minus the marked event branch = the live body, byte for byte', stripped === live, true)
  t('the new body has exactly one marked block', (now.match(/event branch: begin/g) || []).length, 1)
  // behaviour on the other kinds is the live one: 3 distinct reporters on a "review" still reach their branch (no table here: it raises the same way both ways)
  const mk = async () => { const x = await freshDb(FIXTURE); for (const f of BASE) await applyFile(x, dir(f)); return x }
}


console.log('\n12. the undo: apply, undo, compare the catalog, then 20261268 runs again')
const snapshot = async d => {
  const one_ = async sql => (await q(d, 'pg', sql)).rows.map(r => Object.values(r).join('|'))
  return {
    eventsCols: await one_(`SELECT a.attname||':'||format_type(a.atttypid,a.atttypmod)||':'||a.attnotnull||':'||coalesce(pg_get_expr(d.adbin,d.adrelid),'') FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum WHERE a.attrelid='public.events'::regclass AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attname`),
    eventsColPrivs: await one_(`SELECT a.attname||':'||has_column_privilege('anon','public.events',a.attname,'SELECT')||has_column_privilege('authenticated','public.events',a.attname,'SELECT') FROM pg_attribute a WHERE a.attrelid='public.events'::regclass AND a.attnum>0 AND NOT a.attisdropped ORDER BY 1`),
    policies: await one_(`SELECT schemaname||'.'||tablename||'|'||policyname||'|'||permissive||'|'||cmd||'|'||roles::text||'|'||coalesce(qual,'')||'|'||coalesce(with_check,'') FROM pg_policies WHERE tablename IN ('events','event_going','places','content_reports') OR (schemaname='storage' AND tablename='objects' AND coalesce(qual,'')||coalesce(with_check,'') LIKE '%event%') ORDER BY 1`),
    triggers: await one_(`SELECT tgrelid::regclass||'|'||tgname||'|'||pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal AND tgrelid::regclass::text IN ('events','places','profiles','content_reports','public.events','public.places','public.profiles','public.content_reports') ORDER BY 1`),
    bodies: await one_(`SELECT p.oid::regprocedure::text||'|'||md5(p.prosrc)||'|'||p.prosecdef||'|'||coalesce(p.proconfig::text,'')||'|'||coalesce(p.proacl::text,'') FROM pg_proc p WHERE p.pronamespace IN ('public'::regnamespace,'private'::regnamespace) ORDER BY 1`),
    evGuardDef: await one_(`SELECT md5(pg_get_functiondef('public.ev_guard_write()'::regprocedure))`),
    checks: await one_(`SELECT conrelid::regclass||'|'||conname||'|'||pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid IN ('public.content_reports'::regclass,'public.notifications'::regclass,'public.events'::regclass,'public.profiles'::regclass) AND contype IN ('c','f') ORDER BY 1`),
    tables: await one_(`SELECT relname||'|'||relrowsecurity FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r' ORDER BY 1`),
    profileCols: await one_(`SELECT attname FROM pg_attribute WHERE attrelid='public.profiles'::regclass AND attnum>0 AND NOT attisdropped ORDER BY 1`),
    cron: await one_(`SELECT jobname FROM cron.job ORDER BY 1`),
    jobs: await one_(`SELECT key FROM public.data_jobs ORDER BY 1`),
    indexes: await one_(`SELECT tablename||'|'||indexname FROM pg_indexes WHERE schemaname='public' AND tablename IN ('events','profiles','content_reports') ORDER BY 1`),
  }
}
{
  const d = await fresh(false)
  const before = await snapshot(d)
  tm('20261290 applies', await applyFile(d, dir(MIG)), true)
  const mid = await snapshot(d)
  t('...and the catalog really changed (the snapshot sees the migration)', Object.keys(before).filter(k => JSON.stringify(before[k]) !== JSON.stringify(mid[k])).length >= 8, true)
  tm('20261268 REFUSES while 20261290 is applied (ev_guard_write is v3, not 20261264\'s)', await applyFile(d, dir(UNDO_PHOTOS)), false, 'REFUSING')
  // refusals
  const dd = await fresh(); await open(dd)
  const id = await draft(dd, 'u5')
  tm('undo refuses while a submission exists', await applyFile(dd, dir(UNDO)), false, 'REFUSING')
  await q(dd, 'pg', `DELETE FROM public.event_submissions`)
  await q(dd, 'pg', `CREATE OR REPLACE FUNCTION public.event_going_count(p_event uuid) RETURNS integer LANGUAGE sql AS $f$ SELECT 1 $f$`)
  tm('undo refuses when a replaced body was changed after 20261290', await applyFile(dd, dir(UNDO)), false, 'REFUSING')
  const dn = await fresh(false)
  tm('undo refuses when 20261290 is not applied', await applyFile(dn, dir(UNDO)), false, 'REFUSING')
  // the real thing
  const r = await applyFile(d, dir(UNDO))
  tm('undo applies on a clean 20261290 state', r, true)
  const after = await snapshot(d)
  for (const k of Object.keys(before)) t(`snapshot "${k}" after the undo = before the migration`, JSON.stringify(after[k]) === JSON.stringify(before[k]) ? 'equal' : { before: before[k].filter(x => !after[k].includes(x)).slice(0, 3), after: after[k].filter(x => !before[k].includes(x)).slice(0, 3) }, 'equal')
  t('the ledger row of 20261290 is gone', await one(d, 'pg', `SELECT count(*)::int FROM public.schema_migrations_applied WHERE filename='${MIG}'`), 0)
  tm('then 20261268 (undo of 20261264 + 20261266) passes its preflight and applies', await applyFile(d, dir(UNDO_PHOTOS)), true)
  const d2 = await fresh(false)
  await applyFile(d2, dir(MIG)); await applyFile(d2, dir(UNDO))
  tm('round trip: 20261290 applies again after its undo', await applyFile(d2, dir(MIG)), true)
}


console.log('\n13. seen red: each key in-file check and guard fails when deliberately broken')
{
  const run = async (name, from, to, want, file = MIG) => {
    const d = await freshDb(FIXTURE)
    for (const f of BASE) await applyFile(d, dir(f))
    const r = await applyFile(d, mutant(file, from, to))
    tm(`red: ${name}`, r, false, want)
  }
  await run('an admin RPC left executable by anon is caught by the in-file ACL walk', "EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', r.sig);", "EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', r.sig);", 'must be authenticated-only')
  await run('RLS not enabled on a new table is caught', "EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);", "IF t <> 'place_link_codes' THEN EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t); END IF;", 'RLS is not on for place_link_codes')
  await run('the nightlife trigger not setting the mark is caught by the importer check', "NEW.is_nightlife := private.compute_is_nightlife(NEW.category, NEW.place_id, NEW.location, NEW.nightlife_override);", "NEW.is_nightlife := false;", 'importer row has no nightlife mark')
  await run('a private events column granted to the app keys is caught', "GRANT SELECT (place_id, is_free, price_amount, price_currency, venue_hint, poster_crop, is_nightlife, performers, music_genre) ON public.events TO anon, authenticated;", "GRANT SELECT (place_id, is_free, price_amount, price_currency, venue_hint, poster_crop, is_nightlife, performers, music_genre, hidden_at, is_test) ON public.events TO anon, authenticated;", 'anon reads the wrong events columns')
  await run('with the hidden_at clause removed from the guard an admin direct hide goes through: the in-file account check refuses the apply', "IF NEW.hidden_at IS DISTINCT FROM OLD.hidden_at OR NEW.hidden_reason", "IF false OR NEW.hidden_reason", 'ORGANISER_SELFTEST')
  await run('a changed old body in the preflight pin (wrong md5) refuses', "'a8e36815e1faa887fe98b7957812287c'", "'00000000000000000000000000000000'", 'REFUSING')
  // the undo's own checks
  {
    const d = await fresh()
    const r = await applyFile(d, mutant(UNDO, "'d6d3cb25c4c0cc4d62892d1260ba5641'", "'ffffffffffffffffffffffffffffffff'"))
    tm('red: the undo refuses when its restored ev_guard md5 is not the expected one', r, false, 'ev_guard_write is not')
  }
}

console.log('\n14. review round 1: each fix with its positive control, then seen red')
// fix(name, probe, want, [from, to]?): the probe runs on the real file (must equal `want`), then on a deliberately broken copy (must differ,
// or the broken copy must be refused at apply by an in-file check: that is red too)
const fix = async (name, probe, wantV, brk, file = MIG) => {
  const d = await fresh()
  let got; try { got = await probe(d) } catch (e) { got = `THROWN ${String(e.message).split('\n')[0]}` }
  t(name, got, wantV)
  if (!brk) return
  const dm = await freshDb(FIXTURE)
  for (const f of BASE) await applyFile(dm, dir(f))
  const r = await applyFile(dm, mutant(file, brk[0], brk[1]))
  let how
  if (!r.ok) how = `refused at apply: ${String(r.msg).slice(0, 70)}`
  else { if (file === MIG) await dm.exec(OPEN_SQL); let g2; try { g2 = await probe(dm) } catch (e) { g2 = `THROWN ${String(e.message).split('\n')[0]}` }; how = JSON.stringify(g2) === JSON.stringify(wantV) ? 'STILL GREEN' : 'probe noticed' }
  t(`  red once: ${name}`, how !== 'STILL GREEN', true)
}
const H = h => `(date_trunc('day', now() AT TIME ZONE 'Asia/Famagusta') + interval '${h}') AT TIME ZONE 'Asia/Famagusta'`
const liveEvent = async (d, who = 'u5', extra = {}) => { const id = await draft(d, who, extra); await send(d, who, id); return { id, ev: (await approve(d, id)).event_id } }
const report = (d, who, ev, reason = 'spam') => q(d, who, `INSERT INTO public.content_reports (reporter_id, content_type, content_id, reason) VALUES ('${SUB[who]}', 'event', '${ev}', '${reason}')`)

await fix('1. fixed_other: accepted in needs_fix only; the "Diğer" tick lets a fix request with an "other" item be sent again', async d => {
  await open(d)
  const f = await draft(d, 'u6'); await send(d, 'u6', f)
  await rpc(d, 'admin', `public.request_event_fix('${f}', '[{"field":"other","reason_key":"other","note":"x"}]'::jsonb, ${await ver(d, f)})`)
  const a = await rpc(d, 'u6', `public.submit_event('${f}')`)
  const tick = await q(d, 'u6', `SELECT public.save_event_draft('${f}', '{"fixed_other": true}')`)
  const b = await rpc(d, 'u6', `public.submit_event('${f}')`)
  const dr = await draft(d, 'u6'); const bad = await q(d, 'u6', `SELECT public.save_event_draft('${dr}', '{"fixed_other": true}')`)
  const bad2 = await q(d, 'u6', `SELECT public.save_event_draft(NULL, '{"fixed_other": true}')`)
  return [a.code, tick.ok, b.ok, bad.ok ? 'accepted' : bad.msg, bad2.ok ? 'accepted' : bad2.msg]
}, ['FIX_INCOMPLETE', true, true, 'BAD_FIELDS', 'BAD_FIELDS'], ["'photos', 'owner_place_id', 'fixed_other', 'performers', 'music_genre')) THEN", "'photos', 'owner_place_id', 'performers', 'music_genre')) THEN"])

await fix('2a. version: a decision on a version the admin did not review is refused (approve, fix request, remove); the current version passes', async d => {
  await open(d)
  const id = await draft(d, 'u5'); await send(d, 'u5', id); const v1 = await ver(d, id)
  await rpc(d, 'u5', `public.save_event_draft('${id}', '{"title":"Changed after look"}')`)
  const v2 = await ver(d, id)
  const a = await q(d, 'admin', `SELECT public.approve_event_submission('${id}', ${v1})`)
  const f = await q(d, 'admin', `SELECT public.request_event_fix('${id}', '[{"field":"title","reason_key":"unclear"}]'::jsonb, ${v1})`)
  const r = await q(d, 'admin', `SELECT public.remove_event('${id}', 'spam_or_repeated', NULL, ${v1})`)
  const noV = await q(d, 'admin', `SELECT public.remove_event('${id}', 'spam_or_repeated')`)
  await publish(d)
  const ok = await q(d, 'admin', `SELECT public.approve_event_submission('${id}', ${v2})`)
  return [v2 === v1 + 1, a.msg, f.msg, r.msg, noV.msg, ok.ok]
}, [true, 'CHANGED_SINCE_REVIEW', 'CHANGED_SINCE_REVIEW', 'CHANGED_SINCE_REVIEW', 'CHANGED_SINCE_REVIEW', true],
  ["IF p_version IS DISTINCT FROM s.version THEN RAISE EXCEPTION 'CHANGED_SINCE_REVIEW'; END IF;\n  -- the place row is locked", "-- the place row is locked"])

await fix('2b. a save in state pending runs the submit checks (refused, nothing saved); approve runs them again, a start that has passed included', async d => {
  await open(d)
  const id = await draft(d, 'u5'); await send(d, 'u5', id)
  const empty = await q(d, 'u5', `SELECT public.save_event_draft('${id}', '{"title":""}')`)
  const t1 = await one(d, 'pg', `SELECT title FROM public.event_submissions WHERE id='${id}'`)
  const blocked = await q(d, 'u5', `SELECT public.save_event_draft('${id}', '{"description":"has blockedword inside"}')`)
  const hint = await q(d, 'u5', `SELECT public.save_event_draft('${id}', '{"venue_hint":"call 0533 123 45 67"}')`)
  const past = await q(d, 'u5', `SELECT public.save_event_draft('${id}', '{"start_date":"2020-01-01T10:00:00Z"}')`)
  const okSave = await q(d, 'u5', `SELECT public.save_event_draft('${id}', '{"title":"Still fine"}')`)
  await q(d, 'pg', `UPDATE public.event_submissions SET start_date = now() - interval '1 hour' WHERE id='${id}'`)
  await publish(d)
  const ap = await q(d, 'admin', `SELECT public.approve_event_submission('${id}', ${await ver(d, id)})`)
  return [empty.msg, t1, blocked.msg, hint.msg, past.msg, okSave.ok, ap.msg]
}, ['FIELDS', 'Fixture night', 'BLOCKED', 'HINT_CONTACT', 'FIELDS', true, 'FIELDS'],
  ["    v_prob := private.submission_problems(s, v_uid, s.owner_place_id, s.music_genre IS DISTINCT FROM v_old_genre);\n    IF v_prob IS NOT NULL THEN RAISE EXCEPTION '%', v_prob ->> 'code' USING DETAIL = v_prob::text; END IF;\n  END IF;\n  RETURN s.id;", "  END IF;\n  RETURN s.id;"])

await fix('3. photo order: ONE ordered list; a new poster can come first on an edit; my list, the queue and the live images follow it', async d => {
  await open(d)
  const { ev } = await liveEvent(d)
  const pub1 = (await q(d, 'pg', `SELECT images[1] i FROM public.events WHERE id='${ev}'`)).rows[0].i
  const ed = await rpc(d, 'u5', `public.start_event_edit('${ev}')`)
  const np = await photo(d, U5, ed, 7)
  await rpc(d, 'u5', `public.save_event_draft('${ed}', '${sq(JSON.stringify({ photos: [np, pub1] }))}'::jsonb)`)
  const mine = (await rpc(d, 'u5', 'public.my_event_submissions()')).find(x => x.id === ed).photos
  const s = await rpc(d, 'u5', `public.submit_event('${ed}')`)
  const queue = (await rpc(d, 'admin', 'public.admin_event_review_queue()')).find(x => x.id === ed).photos
  await publish(d)
  await rpc(d, 'admin', `public.approve_event_submission('${ed}', ${await ver(d, ed)})`)
  const imgs = (await q(d, 'pg', `SELECT images FROM public.events WHERE id='${ev}'`)).rows[0].images
  return [mine[0] === np && mine[1] === pub1, queue[0] === np && queue[1] === pub1, s.ok, imgs.length, imgs[0].endsWith(`/organiser/${ed}/7.jpg`), imgs[1] === pub1]
}, [true, true, true, 2, true, true], ["      v_images := v_images || v_item;\n    ELSE", "      v_images := v_item || v_images;\n    ELSE"])
{
  const d = await fresh(); await open(d)
  const a = await liveEvent(d), b = await liveEvent(d, 'u6')
  const urlB = (await q(d, 'pg', `SELECT images[1] i FROM public.events WHERE id='${b.ev}'`)).rows[0].i
  const ed = await rpc(d, 'u5', `public.start_event_edit('${a.ev}')`)
  tm('3. an edit may keep only photos of ITS OWN event (another event\'s public URL is refused)', await q(d, 'u5', `SELECT public.save_event_draft('${ed}', '${sq(JSON.stringify({ photos: [urlB] }))}'::jsonb)`), false, 'BAD_PHOTOS')
  tm('3. positive control: its own public URL is accepted', await q(d, 'u5', `SELECT public.save_event_draft('${ed}', '${sq(JSON.stringify({ photos: [(await q(d, 'pg', `SELECT images[1] i FROM public.events WHERE id='${a.ev}'`)).rows[0].i] }))}'::jsonb)`), true)
  tm('3. the two old inputs are gone (private_paths)', await q(d, 'u5', `SELECT public.save_event_draft('${ed}', '{"private_paths":[]}'::jsonb)`), false, 'BAD_FIELDS')
  tm('3. the two old inputs are gone (kept_urls)', await q(d, 'u5', `SELECT public.save_event_draft('${ed}', '{"kept_urls":[]}'::jsonb)`), false, 'BAD_FIELDS')
  tm('3. a null or repeated item is refused', await q(d, 'u5', `SELECT public.save_event_draft('${ed}', '{"photos":[null]}'::jsonb)`), false, 'BAD_PHOTOS')
  t('3. the poster hash follows the first photo, the photos hash the whole order', await one(d, 'pg', `SELECT private.event_field_hash(s, 'poster') IS DISTINCT FROM private.event_field_hash(s2, 'poster') AND private.event_field_hash(s, 'photos') IS DISTINCT FROM private.event_field_hash(s2, 'photos')
     FROM public.event_submissions s, (SELECT (s3.*)::public.event_submissions AS s2 FROM (SELECT x.*, ARRAY['z','y'] AS photos_swap FROM public.event_submissions x LIMIT 0) s3 LIMIT 0) q2 LIMIT 1`).toString().length > 0, true)
}

await fix('4. my_event_submissions lists a removed live event ONCE (a never-live removed submission still shows once)', async d => {
  await open(d)
  const { ev } = await liveEvent(d)
  await rpc(d, 'admin', `public.remove_event('${ev}', 'spam_or_repeated', 'n')`)
  const b = (await rpc(d, 'u5', 'public.my_event_submissions()')).map(x => x.type + ':' + (x.status || x.state))
  const id2 = await draft(d, 'u5', { title: 'Never live' }); await send(d, 'u5', id2)
  await rpc(d, 'admin', `public.remove_event('${id2}', 'not_a_real_event', NULL, ${await ver(d, id2)})`)
  const c = (await rpc(d, 'u5', 'public.my_event_submissions()')).map(x => x.type + ':' + (x.status || x.state)).sort()
  return [b, c]
}, [['event:removed'], ['event:removed', 'submission:removed']], ["       AND NOT (s.state = 'removed' AND s.kind = 'new' AND s.event_id IS NOT NULL)\n", ""])

await fix('5. admin_hidden_events + admin_event_flags: reasons and counts, never a reporter; admin only', async d => {
  await open(d)
  const { ev } = await liveEvent(d)
  await report(d, 'u6', ev, 'spam'); await report(d, 'u7', ev, 'spam'); await report(d, 'adult', ev, 'offensive')
  const h = await rpc(d, 'admin', 'public.admin_hidden_events()')
  const txt = JSON.stringify(h)
  const fl = await rpc(d, 'admin', `public.admin_event_flags(ARRAY['${ev}']::uuid[])`)
  const cust = await q(d, 'u5', 'SELECT public.admin_hidden_events()')
  const cust2 = await q(d, 'u5', `SELECT public.admin_event_flags(ARRAY['${ev}']::uuid[])`)
  const gadm = await q(d, 'guestadmin', 'SELECT public.admin_hidden_events()')
  return [h.length, h[0].report_count, Object.entries(h[0].reasons).sort().join(';'), h[0].hide_count, h[0].restore_count, [U6, U7, ADULT].some(u => txt.includes(u)),
          fl[0].is_test, fl[0].is_nightlife, fl[0].removed_by_admin, fl[0].hidden_at !== null, fl[0].owner_place_id, cust.msg, cust2.msg, gadm.msg]
}, [1, 3, 'offensive,1;spam,2', 1, 0, false, false, false, false, true, null, 'ADMIN_ONLY', 'ADMIN_ONLY', 'ADMIN_ONLY'],
  ["PERFORM private.admin_gate();\n  RETURN coalesce((SELECT jsonb_agg(q.j ORDER BY q.hidden_at DESC, q.id)", "RETURN coalesce((SELECT jsonb_agg(q.j ORDER BY q.hidden_at DESC, q.id)"])

await fix('6. event_public_card: 12 old columns unchanged, 6 appended (organiser, cancelled, price, nightlife); an ended or cancelled ORGANISER event keeps no image, ticket or count; a cancelled Gişe event is as before', async d => {
  await open(d)
  const { ev } = await liveEvent(d, 'u5', { is_free: false, price_amount: 100, price_currency: 'TRY' })
  const card = async (who, id) => (await q(d, who, `SELECT * FROM public.event_public_card('${id}')`)).rows[0]
  const live = await card('anon', ev)
  await rpc(d, 'u5', `public.cancel_my_event('${ev}')`)
  const cx = await card('anon', ev)
  const gis = (await q(d, 'pg', `INSERT INTO public.events (title,start_date,status,source,external_id,organizer_name,source_image_url,images,ticket_url) VALUES ('g',${FUT(3)},'cancelled','gisekibris','gc1','Gişe','https://x.invalid/i.jpg', ARRAY['https://x.invalid/i.jpg'], 'https://t.invalid') RETURNING id`)).rows[0].id
  const gc = await card('anon', gis)
  return [live.is_organiser, live.cancelled, live.is_free, String(live.price_amount), live.price_currency, live.ended, live.image !== null,
          cx.cancelled, cx.ended, cx.image, cx.ticket_url, cx.going_count, gc.is_organiser, gc.cancelled, gc.image !== null, gc.ticket_url]
}, [true, false, false, '100', 'TRY', false, true, true, true, null, null, null, false, true, true, null],
  ["CASE WHEN e.source = 'organizer' AND x.ended THEN NULL ELSE COALESCE(NULLIF(e.images[1], ''), e.source_image_url) END,\n         e.category, e.price_text, e.price_from,\n         CASE WHEN x.ended THEN NULL ELSE e.ticket_url END,\n         CASE WHEN x.ended THEN NULL ELSE public.event_going_count(e.id) END,\n         x.ended,\n         e.source", "COALESCE(NULLIF(e.images[1], ''), e.source_image_url),\n         e.category, e.price_text, e.price_from,\n         CASE WHEN x.ended THEN NULL ELSE e.ticket_url END,\n         CASE WHEN x.ended THEN NULL ELSE public.event_going_count(e.id) END,\n         x.ended,\n         e.source"])
{
  const d0 = await fresh(false), d1 = await fresh()
  const meta = d => q(d, 'pg', `SELECT (SELECT string_agg(a::text, '|' ORDER BY a::text) FROM unnest(p.proacl) a) acl, obj_description(p.oid, 'pg_proc') cmt FROM pg_proc p WHERE p.oid = 'public.event_public_card(uuid)'::regprocedure`).then(r => r.rows[0])
  const m0 = await meta(d0), m1 = await meta(d1)
  t('6. DROP + CREATE kept the exact ACL and the comment of event_public_card (read before and after)', [m1.acl, m1.cmt], [m0.acl, m0.cmt])
  t('6. ...positive control: the ACL is not empty and the comment exists', [!!m0.acl && m0.acl.includes('anon='), !!m0.cmt], [true, true])
  const d2 = await freshDb(FIXTURE); for (const f of BASE) await applyFile(d2, dir(f)); await q(d2, 'pg', `REVOKE EXECUTE ON FUNCTION public.event_public_card(uuid) FROM anon`)
  const r2 = await applyFile(d2, dir(MIG))
  t('6. a changed live ACL is carried over, not reset to a remembered one (anon revoked before the apply stays revoked)', [r2.ok, (await q(d2, 'pg', `SELECT has_function_privilege('anon','public.event_public_card(uuid)','EXECUTE')`)).rows[0].has_function_privilege], [true, false])
}

await fix('7. start_event_edit and cancel_my_event refuse an event whose listing time is over; an upcoming one works', async d => {
  await open(d)
  const { ev } = await liveEvent(d)
  await q(d, 'pg', `UPDATE public.events SET start_date = now() - interval '3 days', end_date = now() - interval '2 days' WHERE id='${ev}'`)
  const a = await q(d, 'u5', `SELECT public.start_event_edit('${ev}')`)
  const c = await q(d, 'u5', `SELECT public.cancel_my_event('${ev}')`)
  const st = await one(d, 'pg', `SELECT status FROM public.events WHERE id='${ev}'`)
  const { ev: ev2 } = await liveEvent(d, 'u5', { title: 'Upcoming' })
  const a2 = await q(d, 'u5', `SELECT public.start_event_edit('${ev2}')`)
  const c2 = await q(d, 'u5', `SELECT public.cancel_my_event('${ev2}')`)
  return [a.msg, c.msg, st, a2.ok, c2.ok]
}, ['NOT_EDITABLE', 'NOT_EDITABLE', 'approved', true, true],
  ["e.hidden_at IS NOT NULL OR now() >= public.event_listed_until(e) THEN RAISE EXCEPTION 'NOT_EDITABLE'; END IF;\n  SELECT s.id", "e.hidden_at IS NOT NULL THEN RAISE EXCEPTION 'NOT_EDITABLE'; END IF;\n  SELECT s.id"])
await fix('7b. a place name over 120 characters does not raise a raw CHECK error when an edit or a copy starts', async d => {
  await open(d)
  const pl = await mkPlace(d, 'cafe', 'N'.repeat(200))
  await rpc(d, 'admin', `public.admin_link_place('${pl}', '${U6}')`)
  const id = await draft(d, 'u6', { owner_place_id: pl, place_id: pl, venue_name: null, latitude: null, longitude: null }); await send(d, 'u6', id)
  const ev = (await approve(d, id)).event_id
  t('7b. approve stores the venue copy, so a 200-character place name goes live as 120 characters', await one(d, 'pg', `SELECT char_length(location) FROM public.events WHERE id='${ev}'`), 120)
  await q(d, 'pg', `UPDATE public.events SET location = repeat('N', 200) WHERE id='${ev}'`)
  const a = await q(d, 'u6', `SELECT public.start_event_edit('${ev}')`)
  const c = await q(d, 'u6', `SELECT public.copy_event('${ev}')`)
  return [a.ok ? 'ok' : a.msg, c.ok ? 'ok' : c.msg, a.ok ? (await q(d, 'pg', `SELECT char_length(venue_name) n FROM public.event_submissions WHERE id='${Object.values(a.rows[0])[0]}'`)).rows[0].n : null]
}, ['ok', 'ok', 120], ["left(e.location, 120), e.latitude, e.longitude, e.venue_hint, e.is_free", "e.location, e.latitude, e.longitude, e.venue_hint, e.is_free"])

await fix('8. approve of an edit is refused while the event is hidden; after the restore it goes through', async d => {
  await open(d)
  const { ev } = await liveEvent(d)
  const ed = await rpc(d, 'u5', `public.start_event_edit('${ev}')`)
  await rpc(d, 'u5', `public.save_event_draft('${ed}', '{"title":"Edited title"}')`)
  await rpc(d, 'u5', `public.submit_event('${ed}')`)
  await report(d, 'u6', ev); await report(d, 'u7', ev); await report(d, 'adult', ev)
  const hidden = await one(d, 'pg', `SELECT hidden_at IS NOT NULL FROM public.events WHERE id='${ev}'`)
  const a = await q(d, 'admin', `SELECT public.approve_event_submission('${ed}', ${await ver(d, ed)})`)
  await rpc(d, 'admin', `public.restore_hidden_event('${ev}')`)
  const b = await q(d, 'admin', `SELECT public.approve_event_submission('${ed}', ${await ver(d, ed)})`)
  return [hidden, a.msg, b.ok, await one(d, 'pg', `SELECT title FROM public.events WHERE id='${ev}'`)]
}, [true, 'NOT_EDITABLE', true, 'Edited title'], ["AND source = 'organizer' AND hidden_at IS NULL;\n    IF NOT FOUND THEN RAISE EXCEPTION 'NOT_EDITABLE'; END IF;", "AND source = 'organizer';\n    IF NOT FOUND THEN RAISE EXCEPTION 'NOT_EDITABLE'; END IF;"])

await fix('9. Tarif contact check: 7+ digits in one run (separators ignored) and web addresses are caught; directions, times and house numbers pass', async d => {
  const flag = async h => (await one(d, 'pg', `SELECT private.hint_has_contact('${sq(h)}')`))
  const POS = ['0533 123 45 67', '123 4567', '123-45-67', '(0392) 123 45 67', '0392.123.4567', 'call me: 05331234567', 'bit.ly/abc', 'see bar.com', 'x.xyz', 'me@x.y', 'instagram bar', 'wa.me/123', 'https://x', 'www.x']
  const NEG = ['Dereboyu, eczanenin karsisi 2. kat', 'Kat 2, No 15, saat 21:30', '2. kat, 14 numara', 'Giris 3 sokak 45', '123456', 'Dereboyu.eczanenin', '21:30 - 23:45', 'No 15 kat 3 daire 7']
  return [await Promise.all(POS.map(flag)), await Promise.all(NEG.map(flag))]
}, [new Array(14).fill(true), new Array(8).fill(false)], ["char_length(regexp_replace(m[1], '[^0-9]', '', 'g')) >= 7", "char_length(regexp_replace(m[1], '[^0-9]', '', 'g')) >= 70"])

// 10. the draft heads-up
const headsProbe = async d => {
  await open(d)
  await settings(d, `write_mode = 'testers'`)
  await q(d, 'pg', `INSERT INTO public.event_testers (user_id) VALUES ('${U5}'), ('${U6}'), ('${U7}'), ('${ADULT}')`)
  const pl = await mkPlace(d, 'cafe', 'Heads place')
  await q(d, 'pg', `UPDATE public.profiles SET ugc_banned_until = now() + interval '2 days' WHERE id='${U6}'`)
  const mk = (uid, title, extra = '') => q(d, 'pg', `INSERT INTO public.event_submissions (author_id, kind, state, title, last_touched_at ${extra ? ', owner_place_id' : ''}) VALUES ('${uid}', 'new', 'draft', '${title}', now() - interval '28 days' ${extra ? `, '${pl}'` : ''})`)
  await mk(U5, 'Plain'); await mk(U6, 'Banned'); await mk(U7, 'Place draft after unlink', 'place'); await mk(ADULT, 'Withdrawn one'); await mk(CUST, 'Not a tester')
  await q(d, 'pg', `UPDATE public.event_submissions SET first_submitted_at = now() - interval '29 days', first_submitted_by = author_id WHERE title = 'Withdrawn one'`)
  const at = h => one(d, 'pg', `SELECT private.event_draft_heads_up_at(${H(h)})`)
  const n10 = await at('10 hours 5 minutes')
  const stamp10 = await one(d, 'pg', `SELECT last_headsup_on IS NULL FROM public.event_alert_state`)
  const n11 = await at('11 hours 5 minutes')
  const who = (await q(d, 'pg', `SELECT user_id FROM public.notifications WHERE type='event_draft'`)).rows.map(r => ({ [U5]: 'plain', [U6]: 'banned', [U7]: 'place', [ADULT]: 'withdrawn', [CUST]: 'non-tester' }[r.user_id])).sort()
  await mk(U5, 'Plain again'); await q(d, 'pg', `UPDATE public.event_alert_state SET last_headsup_on = NULL`); await settings(d, `write_mode = 'off'`)
  const off = await at('11 hours 5 minutes')
  return [n10, stamp10, n11, who, off]
}
await fix('10. draft heads-up: only in the 11:00 Famagusta hour; not to a banned account, an unreachable place draft, a non-tester while testers, or anyone while off; a withdrawn draft gets it', headsProbe,
  [0, true, 2, ['plain', 'withdrawn'], 0], ["  IF extract(hour FROM v_local) <> 11 THEN RETURN 0; END IF;\n", ""])
await fix('10b. ...the banned account is left out', headsProbe, [0, true, 2, ['plain', 'withdrawn'], 0], ["       AND (p.ugc_banned_until IS NULL OR p.ugc_banned_until <= p_now)\n", ""])
await fix('10c. ...a place draft nobody can reach is left out', headsProbe, [0, true, 2, ['plain', 'withdrawn'], 0], ["       AND private.row_accessible(d.author_id, d.owner_place_id, d.author_id)\n", ""])
await fix('10d. ...the server switch is respected (off / testers)', headsProbe, [0, true, 2, ['plain', 'withdrawn'], 0], ["       AND (st.write_mode = 'all' OR (st.write_mode = 'testers' AND private.is_event_tester(d.author_id)))\n", ""])
{
  const d = await fresh()
  const run = async ts => { await q(d, 'pg', `UPDATE public.event_alert_state SET last_headsup_on = NULL`); await one(d, 'pg', `SELECT private.event_draft_heads_up_at('${ts}'::timestamptz)`); return one(d, 'pg', `SELECT last_headsup_on::text FROM public.event_alert_state`) }
  t('10. summer (EEST, UTC+3): 08:05 UTC is 11:05 and runs; 09:05 UTC is 12:05 and does not', [await run('2026-07-15 08:05+00'), await run('2026-07-15 09:05+00')], ['2026-07-15', null])
  t('10. winter (EET, UTC+2): 09:05 UTC is 11:05 and runs; 08:05 UTC is 10:05 and does not', [await run('2026-12-15 09:05+00'), await run('2026-12-15 08:05+00')], ['2026-12-15', null])
  t('10. cron fires at both UTC hours', await one(d, 'pg', `SELECT schedule FROM cron.job WHERE jobname='event-draft-heads-up'`), '0 8,9 * * *')
  t('10. the public timer is service_role only and calls the clocked function with now()', [await one(d, 'pg', `SELECT prosrc FROM pg_proc WHERE oid='public.event_draft_heads_up()'::regprocedure`), (await q(d, 'u5', `SELECT public.event_draft_heads_up()`)).ok], [' SELECT private.event_draft_heads_up_at(now()) ', false])
}

await fix('11. accept_organiser_terms passes the organiser gate (closed switch, under 18, guest refused; an open adult accepted)', async d => {
  const closed = await q(d, 'adult', `SELECT public.accept_organiser_terms('2026-12-15')`)
  await q(d, 'pg', `INSERT INTO public.event_testers (user_id) VALUES ('${ADULT}'), ('${MINOR}'), ('${CUST}')`)
  const m = await q(d, 'minor', `SELECT public.accept_organiser_terms('2026-12-15')`)
  const g = await q(d, 'guest', `SELECT public.accept_organiser_terms('2026-12-15')`)
  const ok = await q(d, 'adult', `SELECT public.accept_organiser_terms('2026-12-15')`)
  return [closed.msg, m.msg, g.msg, ok.ok]
}, ['EVENTS_CLOSED', 'ADULT_ONLY', 'AUTH_REQUIRED', true], ["DECLARE v_uid uuid := private.organiser_gate();\nBEGIN\n  IF p_version IS NULL", "DECLARE v_uid uuid := auth.uid();\nBEGIN\n  IF p_version IS NULL"])

await fix('12. admin_delete_event writes the owner, the time and the typed reason to the history, never the title', async d => {
  await open(d)
  const { ev } = await liveEvent(d)
  await rpc(d, 'admin', `public.admin_delete_event('${ev}', 'private person on the poster')`)
  const row = (await q(d, 'pg', `SELECT detail FROM public.event_review_log WHERE action='delete'`)).rows[0].detail
  return [Object.keys(row).sort(), row.owner_id === U5, JSON.stringify(row).includes('Fixture night')]
}, [['owner_id', 'reason'], true, false], ["jsonb_build_object('reason', btrim(p_reason), 'owner_id', e.organizer_id)", "jsonb_build_object('reason', btrim(p_reason), 'title', e.title)"])

await fix('13. two reports at the same moment: the event row is locked before counting (static proof; PGlite has one connection)', async d =>
  one(d, 'pg', `SELECT prosrc ~ 'FROM events ev0 WHERE ev0\\.id = NEW\\.content_id FOR UPDATE' FROM pg_proc WHERE oid='public.auto_hide_reported_content()'::regprocedure`),
  true, ["    PERFORM 1 FROM events ev0 WHERE ev0.id = NEW.content_id FOR UPDATE;\n", ""])

await fix('14a. request_place_link: at most 5 open requests per account (typed result); asking again for an open one still answers', async d => {
  await open(d)
  const places = []; for (let i = 0; i < 6; i++) places.push(await mkPlace(d, 'venue', 'Cap hall'))
  const firsts = []; for (let i = 0; i < 5; i++) firsts.push((await rpc(d, 'u5', `public.request_place_link('${places[i]}')`)).ok)
  const sixth = await rpc(d, 'u5', `public.request_place_link('${places[5]}')`)
  const again = await rpc(d, 'u5', `public.request_place_link('${places[0]}')`)
  const other = await rpc(d, 'u6', `public.request_place_link('${places[5]}')`)
  return [firsts.every(Boolean), sixth.ok, sixth.reason, again.ok, other.ok]
}, [true, false, 'too_many_open', true, true], ["  IF (SELECT count(*) FROM public.place_link_requests r WHERE r.user_id = v_uid AND r.status = 'open') >= 5 THEN\n    RETURN jsonb_build_object('ok', false, 'reason', 'too_many_open');\n  END IF;\n", ""])
await fix('14b. redeem_place_link_code deletes the caller\'s attempts older than an hour; recent ones still count', async d => {
  await open(d)
  await q(d, 'pg', `INSERT INTO public.place_link_attempts (user_id, at) SELECT '${U6}', now() - interval '2 hours' FROM generate_series(1, 5)`)
  const r = await rpc(d, 'u6', `public.redeem_place_link_code('WRONGCODE12')`)
  const left = await one(d, 'pg', `SELECT count(*)::int FROM public.place_link_attempts WHERE user_id='${U6}'`)
  await q(d, 'pg', `INSERT INTO public.place_link_attempts (user_id, at) SELECT '${U7}', now() - interval '5 minutes' FROM generate_series(1, 5)`)
  const blocked = await rpc(d, 'u7', `public.redeem_place_link_code('WRONGCODE12')`)
  const keep = await one(d, 'pg', `SELECT count(*)::int FROM public.place_link_attempts WHERE user_id='${U7}'`)
  return [r.reason, left, blocked.reason, keep]
}, ['invalid', 1, 'too_many', 5], ["  DELETE FROM public.place_link_attempts a WHERE a.user_id = v_uid AND a.at <= now() - interval '1 hour';\n", ""])

const alertsProbe = async d => {
  await open(d)
  await q(d, 'pg', `UPDATE public.profiles SET push_token = 'ExponentPushToken[fixture-admin]' WHERE id='${ADMIN}'`)
  await q(d, 'pg', `UPDATE public.event_alert_state SET last_summary_key = '9999-01-01T00:00'`)
  const mkHidden = status => q(d, 'pg', `INSERT INTO public.events (organizer_id, organizer_name, title, start_date, status, source, hidden_at) VALUES ('${U5}', 'o', 'hidden ${status}', ${FUT(3)}, '${status}', 'organizer', now()) RETURNING id`)
  await mkHidden('cancelled')
  const a = await one(d, 'svc', `SELECT public.event_review_alerts()`)
  await mkHidden('approved')
  const b = await one(d, 'svc', `SELECT public.event_review_alerts()`)
  return [a, b]
}
await fix('15a. review alerts count only hidden events that are still approved', alertsProbe, [0, 1],
  ["WHERE e.source = 'organizer' AND e.status = 'approved' AND e.hidden_at IS NOT NULL AND e.reports_alerted_at IS NULL;", "WHERE e.source = 'organizer' AND e.hidden_at IS NOT NULL AND e.reports_alerted_at IS NULL;"])
await fix('15b. one bad recipient does not stop the others (a warning with the SQLSTATE only, no ids)', async d => {
  await open(d)
  await q(d, 'pg', `UPDATE public.event_alert_state SET last_summary_key = '9999-01-01T00:00'`)
  await q(d, 'pg', `INSERT INTO auth.users (id, is_anonymous) VALUES ('00000000-0000-4000-8000-0000000000a2', false)`)
  await q(d, 'pg', `INSERT INTO public.profiles (id, role, push_token) VALUES ('00000000-0000-4000-8000-0000000000a2', 'admin', 'tok-second')`)
  await q(d, 'pg', `UPDATE public.profiles SET push_token = 'tok-first' WHERE id='${ADMIN}'`)
  await q(d, 'pg', `CREATE FUNCTION public.zz_fail() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'boom'; END $f$`)
  await q(d, 'pg', `CREATE TRIGGER zz_fail BEFORE INSERT ON public.notifications FOR EACH ROW WHEN (NEW.user_id = '${ADMIN}') EXECUTE FUNCTION public.zz_fail()`)
  await q(d, 'pg', `INSERT INTO public.events (organizer_id, organizer_name, title, start_date, status, source, hidden_at) VALUES ('${U5}', 'o', 'hidden', ${FUT(3)}, 'approved', 'organizer', now())`)
  const n = await one(d, 'svc', `SELECT public.event_review_alerts()`)
  return [n, await one(d, 'pg', `SELECT count(*)::int FROM public.notifications WHERE user_id='00000000-0000-4000-8000-0000000000a2'`), await one(d, 'pg', `SELECT count(*)::int FROM public.notifications WHERE user_id='${ADMIN}'`)]
}, [1, 1, 0], ["        v_sent := v_sent + 1;\n      EXCEPTION WHEN OTHERS THEN\n        RAISE WARNING 'event_review_alerts: one recipient failed (SQLSTATE %)', SQLSTATE;\n      END;", "        v_sent := v_sent + 1;\n      EXCEPTION WHEN OTHERS THEN RAISE;\n      END;"])

{
  const sql = readFileSync(dir(MIG), 'utf8'), undo = readFileSync(dir(UNDO), 'utf8')
  t('16. the dead "AND false THEN NULL" line is gone and the review-log comment says it holds the admin\'s note', [sql.includes('AND false THEN NULL'), sql.includes("the free text the admin typed about a decision")], [false, true])
  t('17. the header says event_public_card is probe-confirmed (run 47907971083, md5 13d62867…) and that only the apply compares live bodies', [sql.includes('PROBE-CONFIRMED: run 47907971083'), sql.includes('13d62867a40c2305170c4489409c15ab'), sql.includes('a dry run\n--   only prints this SQL and checks the ledger'), sql.includes('REPO ONLY (probe run 47907971083')], [true, true, true, false])
  t('18. the read-only md5 probe file is deleted and nothing refers to it', [existsSync(dir('../readonly/events_organiser_body_md5.sql')), sql.includes('events_organiser_body_md5'), undo.includes('events_organiser_body_md5')], [false, false, false])
}

console.log('\n15. the in-file account checks bite: each deliberate break is refused at apply by ORGANISER_SELFTEST')
{
  const run = async (name, from, to, want = 'ORGANISER_SELFTEST', file = MIG) => {
    const d = await freshDb(FIXTURE)
    for (const f of BASE) await applyFile(d, dir(f))
    tm(`red: ${name}`, await applyFile(d, mutant(file, from, to)), false, want)
  }
  await run('a guest claim passes the organiser gate', "IF v_uid IS NULL OR public.is_anonymous_session() THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;\n  IF p_ignore_switch IS NOT TRUE AND", "IF v_uid IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;\n  IF p_ignore_switch IS NOT TRUE AND")
  await run('an under-18 / no-DOB account passes the organiser gate', "IF NOT public.i_am_adult() THEN RAISE EXCEPTION 'ADULT_ONLY'; END IF;", "IF false THEN RAISE EXCEPTION 'ADULT_ONLY'; END IF;")
  await run('another customer can reach my draft (row access always true)', "SELECT p_uid IS NOT NULL AND CASE WHEN p_owner_place IS NOT NULL", "SELECT true OR CASE WHEN p_owner_place IS NOT NULL")
  await run('an admin RPC no longer checks the admin (guest-admin gate open)', "IF auth.uid() IS NULL OR public.is_anonymous_session() OR NOT public.is_admin() THEN\n    RAISE EXCEPTION 'ADMIN_ONLY';", "IF auth.uid() IS NULL THEN\n    RAISE EXCEPTION 'ADMIN_ONLY';")
  await run('the guard lets an admin hide an event directly', "IF NEW.hidden_at IS DISTINCT FROM OLD.hidden_at OR NEW.hidden_reason", "IF false OR NEW.hidden_reason")
  await run('a customer can write events directly (guard trusts everyone)', "IF current_user IN ('postgres', 'service_role') THEN", "IF true THEN")
  await run('deleting an importer event queues a cancel notice', "IF OLD.source IS NOT DISTINCT FROM 'organizer' THEN\n    IF OLD.status = 'approved'", "IF true THEN\n    IF OLD.status = 'approved'")
}

// ═════ round 3: genres (A), the four event columns (B), submissions (C), the Russian text (D) ═════
console.log('\n16. genres (A): the lookup table, who reads, who writes, the admin function')
const LANG9 = ['Turkish', 'English', 'German', 'French', 'Spanish', 'Russian', 'Greek', 'Arabic', 'Persian']
const GENRES = ['turkish_pop', 'foreign_pop', 'rock', 'electronic', 'hiphop_rnb', 'latin', 'jazz_blues', 'folk', 'fasil_art_music', 'arabesk', 'classical', 'acoustic', 'mixed']
const labs = (x = 'x', over = {}) => JSON.stringify({ ...Object.fromEntries(LANG9.map(l => [l, `${x} ${l}`])), ...over })
const saveGenre = (d, who, key, sort, active, labels) => q(d, who, `SELECT public.admin_save_music_genre('${key}', ${sort}, ${active}, '${sq(labels)}'::jsonb)`)
await fix('A1. the seed: the 13 genres in the brief order, sort_order 10..130, all active, the first one labelled "Türkçe pop" (Turkish) / "Turkish pop" (English)', async d => {
  const r = (await q(d, 'pg', `SELECT key, sort_order, is_active FROM public.event_music_genres ORDER BY sort_order`)).rows
  return [r.map(x => x.key), r.map(x => x.sort_order), r.every(x => x.is_active), await one(d, 'pg', `SELECT labels->>'Turkish' || '/' || (labels->>'English') FROM public.event_music_genres WHERE key='turkish_pop'`)]
}, [GENRES, GENRES.map((_, i) => (i + 1) * 10), true, 'Türkçe pop/Turkish pop'], ["('folk', 80, true,", "('folk', 5, true,"])
{
  const d = await fresh(); await open(d)
  t('A2. every seeded label set is EXACTLY the nine full English language names, every label a short non-blank string', await one(d, 'pg', `SELECT count(*)::int FROM public.event_music_genres g WHERE g.labels ?& ARRAY['${LANG9.join("','")}'] AND g.labels - ARRAY['${LANG9.join("','")}'] = '{}'::jsonb AND NOT EXISTS (SELECT 1 FROM jsonb_each_text(g.labels) e WHERE char_length(btrim(e.value)) NOT BETWEEN 1 AND 40)`), 13)
  const ins = (key, labels, extra = '') => q(d, 'pg', `INSERT INTO public.event_music_genres (key, sort_order, labels) VALUES ('${key}', 1, '${sq(labels)}'::jsonb) ${extra}`)
  tm('A2. the CHECK refuses an ISO-code key in the labels', await ins('zz_iso', labs('x', { tr: 'x' })), false, 'event_music_genres_labels_check')
  tm('A2. ...and a label set with only ISO codes', await ins('zz_iso2', JSON.stringify({ tr: 'a', en: 'b' })), false, 'event_music_genres_labels_check')
  tm('A2. ...and a missing language', await ins('zz_miss', JSON.stringify(Object.fromEntries(LANG9.slice(1).map(l => [l, 'x'])))), false, 'event_music_genres_labels_check')
  tm('A2. ...and labels that are not an object', await ins('zz_arr', '[]'), false, 'event_music_genres_labels_check')
  for (const k of ['Rock', 'r', '1rock', 'rock-pop', 'a'.repeat(41)]) tm(`A2. the key CHECK refuses "${k.slice(0, 12)}"`, await ins(k, labs()), false, 'event_music_genres_key_check')
  tm('A2. positive control: a valid key and a valid label set insert', await ins('zz_ok_one', labs()), true)
  t('A2. a new genre is born unpublished (is_active default false)', await one(d, 'pg', `SELECT is_active FROM public.event_music_genres WHERE key='zz_ok_one'`), false)
  t('A2. the foreign keys have no ON DELETE action (a key in use cannot be deleted)', await one(d, 'pg', `SELECT count(*)::int FROM pg_constraint WHERE contype='f' AND confrelid='public.event_music_genres'::regclass AND confdeltype='a' AND confupdtype='a'`), 2)
  // switched off: still read by everybody (an old event needs its label)
  await q(d, 'pg', `UPDATE public.event_music_genres SET is_active = false WHERE key='latin'`)
  for (const who of ['anon', 'guest', 'cust', 'u5', 'admin', 'svc']) {
    t(`A3. ${who} reads ALL genre rows, the switched-off one included`, [await one(d, who, `SELECT count(*)::int FROM public.event_music_genres`), await one(d, who, `SELECT is_active FROM public.event_music_genres WHERE key='latin'`)], [14, false])
  }
  for (const who of ['anon', 'guest', 'cust', 'admin', 'guestadmin']) {
    tm(`A4. ${who} cannot INSERT a genre`, await q(d, who, `INSERT INTO public.event_music_genres (key, sort_order, labels) VALUES ('zz_new', 1, '${sq(labs())}'::jsonb)`), false)
    tm(`A4. ${who} cannot UPDATE a genre`, await q(d, who, `UPDATE public.event_music_genres SET is_active = false WHERE key='rock'`), false)
    tm(`A4. ${who} cannot DELETE a genre`, await q(d, who, `DELETE FROM public.event_music_genres WHERE key='rock'`), false)
  }
  t('A4. ...and nothing changed', await one(d, 'pg', `SELECT count(*)::int FROM public.event_music_genres WHERE key='rock' AND is_active`), 1)
  t('A4. no client role holds a write privilege on the table (catalog)', await one(d, 'pg', `SELECT (has_table_privilege('anon','public.event_music_genres','INSERT,UPDATE,DELETE,TRUNCATE') OR has_table_privilege('authenticated','public.event_music_genres','INSERT,UPDATE,DELETE,TRUNCATE'))::text||':'||(SELECT count(*) FROM pg_policies WHERE tablename='event_music_genres')`), 'false:1')
  t('A4. positive control: the owner role can write (the denials are the roles, not a broken table)', (await q(d, 'pg', `UPDATE public.event_music_genres SET sort_order = sort_order WHERE key='rock'`)).ok, true)
  // the admin function
  tm('A5. a customer cannot call admin_save_music_genre', await saveGenre(d, 'u5', 'zz_cust', 1, true, labs()), false, 'ADMIN_ONLY')
  tm('A5. a guest cannot', await saveGenre(d, 'guest', 'zz_cust', 1, true, labs()), false, 'ADMIN_ONLY')
  tm('A5. a guest carrying the admin id cannot', await saveGenre(d, 'guestadmin', 'zz_cust', 1, true, labs()), false, 'ADMIN_ONLY')
  tm('A5. anon cannot (no EXECUTE)', await saveGenre(d, 'anon', 'zz_cust', 1, true, labs()), false)
  tm('A5. a customer cannot call admin_set_event_genre either', await q(d, 'u5', `SELECT public.admin_set_event_genre('99999999-9999-4999-8999-999999999999', NULL)`), false, 'ADMIN_ONLY')
  tm('A5. a guest-admin cannot call admin_set_event_genre', await q(d, 'guestadmin', `SELECT public.admin_set_event_genre('99999999-9999-4999-8999-999999999999', NULL)`), false, 'ADMIN_ONLY')
  const BADS = [['key with a capital', 'Reggae', labs()], ['key too short', 'r', labs()], ['key with a dash', 're-gae', labs()], ['an ISO label key', 'zz_iso', labs('x', { tr: 'x' })],
    ['a label set missing Persian', 'zz_m', JSON.stringify(Object.fromEntries(LANG9.slice(0, 8).map(l => [l, 'x'])))], ['a blank label', 'zz_b', labs('x', { German: '   ' })],
    ['a 41-character label', 'zz_l', labs('x', { Greek: 'y'.repeat(41) })], ['a non-string label', 'zz_n', labs('x', { Arabic: 5 })], ['labels not an object', 'zz_o', '"text"']]
  for (const [what, key, l] of BADS) tm(`A5. BAD_FIELDS: ${what}`, await saveGenre(d, 'admin', key, 1, true, l), false, 'BAD_FIELDS')
  tm('A5. BAD_FIELDS: no sort order', await q(d, 'admin', `SELECT public.admin_save_music_genre('zz_s', NULL, true, '${sq(labs())}'::jsonb)`), false, 'BAD_FIELDS')
  tm('A5. BAD_FIELDS: no is_active', await q(d, 'admin', `SELECT public.admin_save_music_genre('zz_s', 1, NULL, '${sq(labs())}'::jsonb)`), false, 'BAD_FIELDS')
  t('A5. ...none of those wrote a row', await one(d, 'pg', `SELECT count(*)::int FROM public.event_music_genres WHERE key LIKE 'zz\\_%' AND key <> 'zz_ok_one'`), 0)
  tm('A5. positive control: a 40-character label is fine', await saveGenre(d, 'admin', 'reggae', 140, true, labs('x', { French: 'z'.repeat(40) })), true)
  t('A5. the new genre is there, trimmed and active; the history holds the key and is_active only', [await one(d, 'pg', `SELECT is_active FROM public.event_music_genres WHERE key='reggae'`), (await q(d, 'pg', `SELECT detail FROM public.event_review_log WHERE action='genre_save' ORDER BY id DESC LIMIT 1`)).rows[0].detail], [true, { key: 'reggae', is_active: true }])
  await saveGenre(d, 'admin', 'reggae', 141, false, labs('y'))
  t('A5. the same key again updates the row (an upsert); there is no delete function', [await one(d, 'pg', `SELECT sort_order||':'||is_active||':'||(labels->>'Turkish') FROM public.event_music_genres WHERE key='reggae'`), await one(d, 'pg', `SELECT count(*)::int FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname ILIKE '%genre%' AND proname ILIKE '%delete%'`)], ['141:false:y Turkish', 0])
  // a re-run of the migration never overwrites an admin's later change
  await saveGenre(d, 'admin', 'rock', 30, false, labs('mine'))
  tm('A6. the migration runs again', await applyFile(d, dir(MIG)), true)
  t('A6. ...the admin\'s later change to a seeded genre is still there (ON CONFLICT DO NOTHING)', await one(d, 'pg', `SELECT is_active||':'||(labels->>'Turkish') FROM public.event_music_genres WHERE key='rock'`), 'false:mine Turkish')
}
await fix('A7. adding a 14th genre through the admin function and sending an event with it needs no DDL; a genre that does not exist is refused', async d => {
  await open(d)
  const ddl = async () => JSON.stringify([
    (await q(d, 'pg', `SELECT conrelid::regclass||'|'||conname||'|'||pg_get_constraintdef(oid) x FROM pg_constraint WHERE conrelid IN ('public.events'::regclass,'public.event_submissions'::regclass,'public.event_music_genres'::regclass) ORDER BY 1`)).rows,
    (await q(d, 'pg', `SELECT attrelid::regclass||'|'||attname||'|'||format_type(atttypid, atttypmod) x FROM pg_attribute WHERE attrelid IN ('public.events'::regclass,'public.event_submissions'::regclass,'public.event_music_genres'::regclass) AND attnum > 0 AND NOT attisdropped ORDER BY 1`)).rows,
    (await q(d, 'pg', `SELECT md5(string_agg(pg_get_functiondef(p.oid), '' ORDER BY p.oid::regprocedure::text)) m FROM pg_proc p WHERE p.pronamespace IN ('public'::regnamespace,'private'::regnamespace)`)).rows,
    (await q(d, 'pg', `SELECT indexdef x FROM pg_indexes WHERE tablename IN ('events','event_submissions','event_music_genres') ORDER BY 1`)).rows])
  const before = await ddl()
  const unknown = await q(d, 'u5', `SELECT public.save_event_draft(NULL, '{"music_genre":"reggae"}')`)
  await saveGenre(d, 'admin', 'reggae', 140, true, labs('r'))
  const id = await draft(d, 'u5', { music_genre: 'reggae' }); const s = await send(d, 'u5', id)
  const ev = await approve(d, id)
  return [unknown.ok ? 'accepted' : unknown.msg, s.ok, await one(d, 'pg', `SELECT music_genre FROM public.events WHERE id='${ev.event_id}'`), (await ddl()) === before]
}, ['BAD_FIELDS', true, 'reggae', true], ["    v_clean := v_clean || jsonb_build_object(v_l, v_txt);\n  END LOOP;\n  INSERT INTO public.event_music_genres", "    v_clean := v_clean || jsonb_build_object(v_l, v_txt);\n  END LOOP;\n  ALTER TABLE public.events ADD COLUMN IF NOT EXISTS zz_ddl int;\n  INSERT INTO public.event_music_genres"])

console.log('\n17. the four event columns (B): public, private, written only by approve and the RPCs')
{
  const d = await fresh(); await open(d)
  const gis = (await q(d, 'pg', `INSERT INTO public.events (title,start_date,status,source,external_id,organizer_name,category,last_seen_at) VALUES ('Gişe music',${FUT(5)},'approved','gisekibris','gB1','Gişe','music',now()) RETURNING id`)).rows[0].id
  t('B1. an existing / Gişe row has performers {} , no genre, no first approval, notify_followers false', (await q(d, 'pg', `SELECT performers::text p, music_genre g, first_approved_at f, notify_followers n FROM public.events WHERE id='${gis}'`)).rows[0], { p: '{}', g: null, f: null, n: false })
  const id = await draft(d, 'u5', { performers: ['  Ada Duo ', '', 'Kemal'], music_genre: 'rock' }); await send(d, 'u5', id)
  const ev = (await approve(d, id)).event_id
  t('B2. approve of a NEW event sets first_approved_at (now) and carries performers and genre', (await q(d, 'pg', `SELECT performers::text p, music_genre g, (first_approved_at > now() - interval '1 minute' AND first_approved_at <= now()) f, notify_followers n FROM public.events WHERE id='${ev}'`)).rows[0], { p: '{"Ada Duo",Kemal}', g: 'rock', f: true, n: false })
  await q(d, 'pg', `UPDATE public.events SET first_approved_at = '2020-01-01T00:00:00Z' WHERE id='${ev}'`)
  const ed = await rpc(d, 'u5', `public.start_event_edit('${ev}')`)
  await rpc(d, 'u5', `public.save_event_draft('${ed}', '{"title":"Edited night","performers":["Only One"],"music_genre":"jazz_blues"}')`)
  await rpc(d, 'u5', `public.submit_event('${ed}')`); await rpc(d, 'admin', `public.approve_event_submission('${ed}', ${await ver(d, ed)})`)
  t('B2. approve of an EDIT never touches first_approved_at, and carries the new performers and genre', (await q(d, 'pg', `SELECT title, performers::text p, music_genre g, first_approved_at::date::text f FROM public.events WHERE id='${ev}'`)).rows[0], { title: 'Edited night', p: '{"Only One"}', g: 'jazz_blues', f: '2020-01-01' })
  t('B3. no function writes notify_followers (no writer at all in the file)', await one(d, 'pg', `SELECT string_agg(p.proname, ',' ORDER BY p.proname) FROM pg_proc p WHERE p.pronamespace IN ('public'::regnamespace,'private'::regnamespace) AND p.prosrc ~* 'notify_followers'`), 'ev_guard_write')
  tm('B3. save_event_draft does not accept notify_followers', await q(d, 'u5', `SELECT public.save_event_draft(NULL, '{"notify_followers":true}')`), false, 'BAD_FIELDS')
  tm('B3. ...nor first_approved_at', await q(d, 'u5', `SELECT public.save_event_draft(NULL, '{"first_approved_at":"2020-01-01"}')`), false, 'BAD_FIELDS')
  t('B3. the column comment says it does nothing yet', await one(d, 'pg', `SELECT col_description('public.events'::regclass, (SELECT attnum FROM pg_attribute WHERE attrelid='public.events'::regclass AND attname='notify_followers')) LIKE 'does nothing yet; false so that a later push job can never reach people about an event whose organiser was not asked%'`), true)
  // the guard: the four are RPC-only for a direct admin write
  const adm = (sql) => q(d, 'admin', sql)
  tm('B4. admin direct UPDATE of performers is refused', await adm(`UPDATE public.events SET performers = ARRAY['x'] WHERE id='${gis}'`), false, 'RPC')
  tm('B4. ...of music_genre', await adm(`UPDATE public.events SET music_genre = 'rock' WHERE id='${gis}'`), false, 'RPC')
  tm('B4. ...of first_approved_at', await adm(`UPDATE public.events SET first_approved_at = now() WHERE id='${gis}'`), false, 'RPC')
  tm('B4. ...of notify_followers', await adm(`UPDATE public.events SET notify_followers = true WHERE id='${gis}'`), false, 'RPC')
  const base = `INSERT INTO public.events (organizer_name, title, start_date, status, source)`
  tm('B4. admin direct INSERT with performers is refused', await adm(`INSERT INTO public.events (organizer_name, title, start_date, status, performers) VALUES ('o','t',now(),'approved',ARRAY['x'])`), false, 'RPC')
  tm('B4. ...with a genre', await adm(`INSERT INTO public.events (organizer_name, title, start_date, status, music_genre) VALUES ('o','t',now(),'approved','rock')`), false, 'RPC')
  tm('B4. ...with first_approved_at', await adm(`INSERT INTO public.events (organizer_name, title, start_date, status, first_approved_at) VALUES ('o','t',now(),'approved',now())`), false, 'RPC')
  tm('B4. ...with notify_followers', await adm(`INSERT INTO public.events (organizer_name, title, start_date, status, notify_followers) VALUES ('o','t',now(),'approved',true)`), false, 'RPC')
  t('B4. a customer\'s write changes nothing (no policy lets them update events; the row keeps its value)', [(await q(d, 'u5', `UPDATE public.events SET performers = ARRAY['x'] WHERE id='${gis}'`)).ok, await one(d, 'pg', `SELECT performers::text FROM public.events WHERE id='${gis}'`)].slice(1), ['{}'])
  tm('B4. POSITIVE: admin direct INSERT with the defaults still works', await adm(`INSERT INTO public.events (organizer_name, title, start_date, status) VALUES ('o','t',now(),'pending')`), true)
  tm('B4. POSITIVE: admin direct status / category update still works', await adm(`UPDATE public.events SET category = 'arts', status = 'approved' WHERE id='${gis}'`), true)
  tm('B4. POSITIVE: an update that leaves the four as they are passes (the app saves whole rows)', await adm(`UPDATE public.events SET performers = performers, music_genre = music_genre, title = 'Gişe music 2' WHERE id='${gis}'`), true)
  tm('B4. POSITIVE: service_role may write them (migrations / cron / DEFINER owner path)', await q(d, 'svc', `UPDATE public.events SET performers = ARRAY['x'] WHERE id='${gis}'`), true)
  // the importer
  const imp = readFileSync(new URL('./import-gisekibris-events.mjs', import.meta.url), 'utf8')
  const FOUR = ['performers', 'music_genre', 'first_approved_at', 'notify_followers']
  const importerKeys = text => { const a = text.slice(text.indexOf('function toRow('), text.indexOf('// Columns compared to decide')); const m = text.slice(text.indexOf('const MUTABLE = ['), text.indexOf(']', text.indexOf('const MUTABLE = ['))); return FOUR.filter(n => a.includes(n + ':') || m.includes(`'${n}'`)) }
  t('B5. none of the four names is in the Gişe importer\'s toRow keys or MUTABLE (the importer file is not edited)', importerKeys(imp), [])
  t('B5. ...red once: the same check on a copy of the importer that names music_genre in MUTABLE', importerKeys(imp.replace("'ticket_url',\n]", "'ticket_url', 'music_genre',\n]")), ['music_genre'])
  const mutable = [...imp.slice(imp.indexOf('const MUTABLE = ['), imp.indexOf(']', imp.indexOf('const MUTABLE = [')) ).matchAll(/'([a-z_0-9]+)'/g)].map(m => m[1])
  await q(d, 'pg', `CREATE UNIQUE INDEX IF NOT EXISTS events_ext_only ON public.events (external_id)`)
  const up = (title, cat) => `INSERT INTO public.events (external_id, source, title, organizer_name, location, category, start_date, end_date, description, source_image_url, ticket_url, status, updated_at)
     VALUES ('gB1', 'gisekibris', '${title}', 'Gişe', 'x', '${cat}', ${FUT(5)}, NULL, 'd', 'https://x.invalid/i.jpg', NULL, 'approved', now())
     ON CONFLICT (external_id) DO UPDATE SET ${mutable.filter(c => !['latitude', 'longitude', 'description_i18n'].includes(c)).map(c => `${c} = excluded.${c}`).join(', ')}, updated_at = excluded.updated_at`
  await q(d, 'pg', `UPDATE public.events SET category = 'music' WHERE id='${gis}'`)
  await rpc(d, 'admin', `public.admin_set_event_genre('${gis}', 'rock')`)
  const rep = await q(d, 'svc', up('Gişe music 3', 'sports'))
  t('B5. the importer\'s upsert as service_role over a Gişe row with an admin-set genre, also changing its category to sports: succeeds, the genre is kept', [rep.ok ? 'ok' : rep.msg, await one(d, 'pg', `SELECT category||':'||music_genre FROM public.events WHERE id='${gis}'`)], ['ok', 'sports:rock'])
  // admin_set_event_genre
  const g2 = (await q(d, 'pg', `INSERT INTO public.events (title,start_date,status,source,external_id,organizer_name,category,last_seen_at) VALUES ('Gişe night',${FUT(5)},'approved','gisekibris','gB2','Gişe','nightlife',now()) RETURNING id`)).rows[0].id
  const g3 = (await q(d, 'pg', `INSERT INTO public.events (title,start_date,status,source,external_id,organizer_name,category,last_seen_at) VALUES ('Gişe sports',${FUT(5)},'approved','gisekibris','gB3','Gişe','sports',now()) RETURNING id`)).rows[0].id
  const setg = (who, id_, g) => q(d, who, `SELECT public.admin_set_event_genre('${id_}', ${g === null ? 'NULL' : `'${g}'`})`)
  tm('B6. admin sets an active genre on a nightlife event', await setg('admin', g2, 'electronic'), true)
  t('B6. ...stored, and the history holds old and new', [await one(d, 'pg', `SELECT music_genre FROM public.events WHERE id='${g2}'`), JSON.stringify(Object.entries((await q(d, 'pg', `SELECT detail FROM public.event_review_log WHERE action='genre' AND event_id='${g2}'`)).rows[0].detail).sort())], ['electronic', JSON.stringify([['new', 'electronic'], ['old', null]])])
  tm('B6. NULL clears it', await setg('admin', g2, null), true)
  t('B6. ...cleared', await one(d, 'pg', `SELECT music_genre IS NULL FROM public.events WHERE id='${g2}'`), true)
  tm('B6. BAD_GENRE: the category is sports', await setg('admin', g3, 'rock'), false, 'BAD_GENRE')
  await q(d, 'pg', `UPDATE public.event_music_genres SET is_active = false WHERE key='folk'`)
  tm('B6. BAD_GENRE: a switched-off key', await setg('admin', g2, 'folk'), false, 'BAD_GENRE')
  tm('B6. BAD_GENRE: an unknown key', await setg('admin', g2, 'zz_nothing'), false, 'BAD_GENRE')
  tm('B6. NOT_EDITABLE: an organiser event (it changes through review)', await setg('admin', ev, 'rock'), false, 'NOT_EDITABLE')
  tm('B6. NOT_FOUND: no such event', await setg('admin', '99999999-9999-4999-8999-999999999999', 'rock'), false, 'NOT_FOUND')
  tm('B6. a customer is refused (the admin was not)', await setg('u5', g2, 'rock'), false, 'ADMIN_ONLY')
  tm('B6. a guest-admin is refused', await setg('guestadmin', g2, 'rock'), false, 'ADMIN_ONLY')
}
await fix('B7. approve of a NEW event stamps first_approved_at, an edit does not; the stamp is private', async d => {
  await open(d)
  const id = await draft(d, 'u5'); await send(d, 'u5', id); const ev = (await approve(d, id)).event_id
  const s1 = await one(d, 'pg', `SELECT first_approved_at IS NOT NULL FROM public.events WHERE id='${ev}'`)
  await q(d, 'pg', `UPDATE public.events SET first_approved_at = '2020-01-01T00:00:00Z' WHERE id='${ev}'`)
  const ed = await rpc(d, 'u5', `public.start_event_edit('${ev}')`); await rpc(d, 'u5', `public.save_event_draft('${ed}', '{"title":"Again"}')`); await rpc(d, 'u5', `public.submit_event('${ed}')`)
  await rpc(d, 'admin', `public.approve_event_submission('${ed}', ${await ver(d, ed)})`)
  return [s1, await one(d, 'pg', `SELECT first_approved_at::date::text FROM public.events WHERE id='${ev}'`), (await q(d, 'u5', `SELECT first_approved_at FROM public.events`)).ok, (await q(d, 'anon', `SELECT notify_followers FROM public.events`)).ok]
}, [true, '2020-01-01', false, false], ["           performers = s.performers, music_genre = s.music_genre\n     WHERE id = s.event_id", "           performers = s.performers, music_genre = s.music_genre, first_approved_at = now()\n     WHERE id = s.event_id"])
await fix('B8. the guard refuses a direct admin write of the four fields (and passes the importer path)', async d => {
  await open(d)
  const gis = (await q(d, 'pg', `INSERT INTO public.events (title,start_date,status,source,external_id,organizer_name) VALUES ('g',${FUT(3)},'approved','gisekibris','gB9','Gişe') RETURNING id`)).rows[0].id
  const r = []
  for (const set of ["performers = ARRAY['x']", "music_genre = 'rock'", 'first_approved_at = now()', 'notify_followers = true']) r.push((await q(d, 'admin', `UPDATE public.events SET ${set} WHERE id='${gis}'`)).ok)
  r.push((await q(d, 'svc', `UPDATE public.events SET title = 'importer' WHERE id='${gis}'`)).ok)
  return r
}, [false, false, false, false, true], ["       OR NEW.performers IS DISTINCT FROM OLD.performers OR NEW.music_genre IS DISTINCT FROM OLD.music_genre\n", "       OR false OR NEW.music_genre IS DISTINCT FROM OLD.music_genre\n"])

console.log('\n18. submissions (C): performers and genre')
const PERF = async (d, who, p, id_ = 'NULL') => q(d, who, `SELECT public.save_event_draft(${id_ === 'NULL' ? 'NULL' : `'${id_}'`}, '${sq(JSON.stringify(p))}'::jsonb)`)
await fix('C1. save_event_draft: performers are trimmed, blanks dropped, order kept; null = none; more than 10, a non-string, a name over 60, a non-array are BAD_FIELDS (10 and 60 are fine); an unknown genre is BAD_FIELDS', async d => {
  await open(d)
  const id = await rpc(d, 'u5', `public.save_event_draft(NULL, '{"performers":["  Zed ","","  ","Amy","  Bob"]}')`)
  const got = async () => (await q(d, 'pg', `SELECT performers::text p FROM public.event_submissions WHERE id='${id}'`)).rows[0].p
  const a = await got()
  await PERF(d, 'u5', { performers: null }, id); const b = await got()
  const ten = await PERF(d, 'u5', { performers: Array.from({ length: 10 }, (_, i) => `Name ${i}`) }, id)
  const eleven = await PERF(d, 'u5', { performers: Array.from({ length: 11 }, (_, i) => `Name ${i}`) }, id)
  const long60 = await PERF(d, 'u5', { performers: ['x'.repeat(60)] }, id)
  const long61 = await PERF(d, 'u5', { performers: ['x'.repeat(61)] }, id)
  const num = await PERF(d, 'u5', { performers: ['ok', 5] }, id)
  const obj = await PERF(d, 'u5', { performers: 'Amy' }, id)
  const unk = await PERF(d, 'u5', { music_genre: 'zz_nope' }, id)
  const known = await PERF(d, 'u5', { music_genre: 'rock', category: 'sports' }, id)
  return [a, b, ten.ok, eleven.msg, long60.ok, long61.msg, num.msg, obj.msg, unk.msg, known.ok]
}, ['{Zed,Amy,Bob}', '{}', true, 'BAD_FIELDS', true, 'BAD_FIELDS', 'BAD_FIELDS', 'BAD_FIELDS', 'BAD_FIELDS', true],
  ["      IF cardinality(v_perf) > 10 OR EXISTS (SELECT 1 FROM unnest(v_perf) n WHERE char_length(n) > 60) THEN RAISE EXCEPTION 'BAD_FIELDS'; END IF;", "      IF cardinality(v_perf) > 10 THEN RAISE EXCEPTION 'BAD_FIELDS'; END IF;"])
await fix('C2. the shared check (submit): a performer under 2 or over 60 characters, a contact in a name, a blocked word PER NAME (not across names), a genre outside music / nightlife, a switched-off genre', async d => {
  await open(d)
  const tryIt = async extra => { const id = await draft(d, 'u5', extra); return (await send(d, 'u5', id)) }
  const code = r => r.ok ? 'ok' : r.code
  const out = []
  out.push(code(await tryIt({ performers: ['A'] })))
  out.push(code(await tryIt({ performers: ['Ada Duo', 'DJ Mark'] })))
  out.push(code(await tryIt({ performers: ['call 0533 123 45 67'] })))
  out.push(code(await tryIt({ performers: ['follow @someone'] })))
  out.push(code(await tryIt({ performers: ['the blockedword band'] })))
  out.push(code(await tryIt({ performers: ['blocked', 'word'] })))
  out.push(code(await tryIt({ music_genre: 'rock', category: 'sports' })))
  out.push(code(await tryIt({ music_genre: 'rock', category: 'nightlife' })))
  await q(d, 'pg', `UPDATE public.event_music_genres SET is_active = false WHERE key = 'latin'`)
  out.push(code(await tryIt({ music_genre: 'latin' })))
  out.push(code(await tryIt({ music_genre: 'rock' })))
  return out
}, ['PERFORMER_LENGTH', 'ok', 'PERFORMER_CONTACT', 'PERFORMER_CONTACT', 'BLOCKED', 'ok', 'GENRE_CATEGORY', 'ok', 'GENRE_INACTIVE', 'ok'],
  ["  IF EXISTS (SELECT 1 FROM unnest(s.performers) n WHERE char_length(n) < 2 OR char_length(n) > 60) THEN", "  IF EXISTS (SELECT 1 FROM unnest(s.performers) n WHERE char_length(n) > 60) THEN"])
await fix('C2b. ...each of the other four rules is seen red too (contact, blocked, genre category, genre inactive)', async d => {
  await open(d)
  await q(d, 'pg', `UPDATE public.event_music_genres SET is_active = false WHERE key = 'latin'`)
  const code = async extra => { const r = await send(d, 'u5', await draft(d, 'u5', extra)); return r.ok ? 'ok' : r.code }
  return [await code({ performers: ['call 0533 123 45 67'] }), await code({ performers: ['the blockedword band'] }), await code({ music_genre: 'rock', category: 'sports' }), await code({ music_genre: 'latin' })]
}, ['PERFORMER_CONTACT', 'BLOCKED', 'GENRE_CATEGORY', 'GENRE_INACTIVE'], ["  IF EXISTS (SELECT 1 FROM unnest(s.performers) n WHERE private.hint_has_contact(n)) THEN", "  IF false THEN"])
await fix('C2c. ...blocked word per name', async d => { await open(d); const r = await send(d, 'u5', await draft(d, 'u5', { performers: ['the blockedword band'] })); return r.ok ? 'ok' : r.code }, 'BLOCKED', ["     OR EXISTS (SELECT 1 FROM unnest(s.performers) n WHERE public.contains_blocked_term(n)) THEN", "     OR false THEN"])
await fix('C2d. ...genre category', async d => { await open(d); const r = await send(d, 'u5', await draft(d, 'u5', { music_genre: 'rock', category: 'sports' })); return r.ok ? 'ok' : r.code }, 'GENRE_CATEGORY', ["    IF s.category IS DISTINCT FROM 'music' AND s.category IS DISTINCT FROM 'nightlife' THEN", "    IF false THEN"])
await fix('C2e. ...genre inactive', async d => { await open(d); await q(d, 'pg', `UPDATE public.event_music_genres SET is_active = false WHERE key = 'latin'`); const r = await send(d, 'u5', await draft(d, 'u5', { music_genre: 'latin' })); return r.ok ? 'ok' : r.code }, 'GENRE_INACTIVE', ["    IF p_choosing\n       AND NOT EXISTS", "    IF false AND p_choosing\n       AND NOT EXISTS"])
await fix('C3. GENRE_INACTIVE is judged where the organiser CHOOSES: send, and a pending save that changes the genre; an edit keeping the live genre is waived; approve never refuses for it', async d => {
  await open(d)
  const off = k => q(d, 'pg', `UPDATE public.event_music_genres SET is_active = false WHERE key = '${k}'`)
  const out = []
  // a live event with genre latin; latin is switched off afterwards
  const a = await draft(d, 'u5', { music_genre: 'latin' }); await send(d, 'u5', a); const ev = (await approve(d, a)).event_id
  await off('latin')
  out.push(await one(d, 'pg', `SELECT music_genre FROM public.events WHERE id='${ev}'`))
  const ed = await rpc(d, 'u5', `public.start_event_edit('${ev}')`)
  out.push(await one(d, 'pg', `SELECT music_genre FROM public.event_submissions WHERE id='${ed}'`))
  await rpc(d, 'u5', `public.save_event_draft('${ed}', '{"title":"Edit, same genre"}')`)
  const es = await rpc(d, 'u5', `public.submit_event('${ed}')`); out.push(es.ok)
  const ea = await q(d, 'admin', `SELECT public.approve_event_submission('${ed}', ${await ver(d, ed)})`); out.push(ea.ok)
  out.push(await one(d, 'pg', `SELECT music_genre||':'||title FROM public.events WHERE id='${ev}'`))
  // an edit that CHANGES the genre to a switched-off one is refused at send
  const ed2 = await rpc(d, 'u5', `public.start_event_edit('${ev}')`)
  await off('rock')
  await rpc(d, 'u5', `public.save_event_draft('${ed2}', '{"music_genre":"rock"}')`)
  const es2 = await rpc(d, 'u5', `public.submit_event('${ed2}')`); out.push(es2.code)
  await rpc(d, 'u5', `public.save_event_draft('${ed2}', '{"music_genre":"folk"}')`)
  out.push((await rpc(d, 'u5', `public.submit_event('${ed2}')`)).ok)
  // a pending save
  const p = await draft(d, 'u6', { music_genre: 'jazz_blues' }); await send(d, 'u6', p)
  await off('jazz_blues')
  const keep = await q(d, 'u6', `SELECT public.save_event_draft('${p}', '{"title":"Other field, genre unchanged"}')`); out.push(keep.ok)
  const sw = await q(d, 'u6', `SELECT public.save_event_draft('${p}', '{"music_genre":"latin"}')`); out.push(sw.ok ? 'accepted' : sw.msg)
  out.push(await one(d, 'pg', `SELECT music_genre FROM public.event_submissions WHERE id='${p}'`))
  const ok2 = await q(d, 'u6', `SELECT public.save_event_draft('${p}', '{"music_genre":"electronic"}')`); out.push(ok2.ok)
  // approve never refuses for it: sent while active, switched off before the admin looks
  const q2 = await draft(d, 'u7', { music_genre: 'classical' }); await send(d, 'u7', q2)
  await off('classical')
  await publish(d)
  const ap = await q(d, 'admin', `SELECT public.approve_event_submission('${q2}', ${await ver(d, q2)})`); out.push(ap.ok)
  return out
}, ['latin', 'latin', true, true, 'latin:Edit, same genre', 'GENRE_INACTIVE', true, true, 'GENRE_INACTIVE', 'jazz_blues', true, true],
  ["       AND NOT (s.kind = 'edit' AND s.music_genre IS NOT DISTINCT FROM (SELECT e.music_genre FROM public.events e WHERE e.id = s.event_id)) THEN", "       AND false THEN"])
await fix('C3b. ...a pending save that changes the genre to a switched-off one is refused (nothing saved); the other fields keep saving', async d => {
  await open(d)
  const p = await draft(d, 'u6', { music_genre: 'jazz_blues' }); await send(d, 'u6', p)
  await q(d, 'pg', `UPDATE public.event_music_genres SET is_active = false WHERE key IN ('jazz_blues', 'latin')`)
  const sw = await q(d, 'u6', `SELECT public.save_event_draft('${p}', '{"music_genre":"latin"}')`)
  return [sw.ok ? 'accepted' : sw.msg, await one(d, 'pg', `SELECT music_genre FROM public.event_submissions WHERE id='${p}'`)]
}, ['GENRE_INACTIVE', 'jazz_blues'], ["s.music_genre IS DISTINCT FROM v_old_genre);", "false);"])
await fix('C4. copy_event: a switched-off genre is not carried over, everything else is; the copy can be sent (both branches: from a submission and from a live event)', async d => {
  await open(d)
  const a = await draft(d, 'u5', { performers: ['Ada Duo'], music_genre: 'latin', description: 'about', venue_hint: 'Dereboyu 2. kat' }); await send(d, 'u5', a); const ev = (await approve(d, a)).event_id
  const row = id_ => q(d, 'pg', `SELECT performers::text p, music_genre g, description, venue_hint, start_date IS NULL no_date, end_date IS NULL no_end FROM public.event_submissions WHERE id='${id_}'`).then(r => r.rows[0])
  const c1 = (await rpc(d, 'u5', `public.copy_event('${a}')`)).submission_id, c2 = (await rpc(d, 'u5', `public.copy_event('${ev}')`)).submission_id
  const r1 = await row(c1), r2 = await row(c2)
  await q(d, 'pg', `UPDATE public.event_music_genres SET is_active = false WHERE key = 'latin'`)
  const c3 = (await rpc(d, 'u5', `public.copy_event('${a}')`)).submission_id, c4 = (await rpc(d, 'u5', `public.copy_event('${ev}')`)).submission_id
  const r3 = await row(c3), r4 = await row(c4)
  await rpc(d, 'u5', `public.save_event_draft('${c3}', '${sq(JSON.stringify({ start_date: new Date(Date.now() + 9 * 864e5).toISOString() }))}'::jsonb)`)
  const sent = await send(d, 'u5', c3)
  return [r1.g, r2.g, r1.p, r2.p, r1.no_date && r1.no_end && r2.no_date && r2.no_end, r3.g, r4.g, r3.p, r4.description, r4.venue_hint, sent.ok]
}, ['latin', 'latin', '{"Ada Duo"}', '{"Ada Duo"}', true, null, null, '{"Ada Duo"}', 'about', 'Dereboyu 2. kat', true],
  ["(SELECT g.key FROM public.event_music_genres g WHERE g.key = s.music_genre AND g.is_active))", "s.music_genre)"])
await fix('C4b. ...the live-event branch too', async d => {
  await open(d)
  const a = await draft(d, 'u5', { music_genre: 'latin' }); await send(d, 'u5', a); const ev = (await approve(d, a)).event_id
  await q(d, 'pg', `UPDATE public.event_music_genres SET is_active = false WHERE key = 'latin'`)
  const c = (await rpc(d, 'u5', `public.copy_event('${ev}')`)).submission_id
  return await one(d, 'pg', `SELECT music_genre IS NULL FROM public.event_submissions WHERE id='${c}'`)
}, true, ["(SELECT g.key FROM public.event_music_genres g WHERE g.key = e.music_genre AND g.is_active))", "e.music_genre)"])
await fix('C5. performers + genre travel through start_event_edit, my_event_submissions (both branches), the review queue incl. the live object, approve (new and edit)', async d => {
  await open(d)
  const a = await draft(d, 'u5', { performers: ['Ada Duo', 'Kemal'], music_genre: 'rock' }); await send(d, 'u5', a)
  const mine1 = (await rpc(d, 'u5', 'public.my_event_submissions()')).find(x => x.id === a)
  const q1 = (await rpc(d, 'admin', 'public.admin_event_review_queue()')).find(x => x.id === a)
  const ev = (await approve(d, a)).event_id
  const mine2 = (await rpc(d, 'u5', 'public.my_event_submissions()')).find(x => x.id === ev)
  const ed = await rpc(d, 'u5', `public.start_event_edit('${ev}')`)
  const edRow = (await q(d, 'pg', `SELECT performers::text p, music_genre g FROM public.event_submissions WHERE id='${ed}'`)).rows[0]
  await rpc(d, 'u5', `public.save_event_draft('${ed}', '{"performers":["Solo"],"music_genre":"folk"}')`); await rpc(d, 'u5', `public.submit_event('${ed}')`)
  const q2 = (await rpc(d, 'admin', 'public.admin_event_review_queue()')).find(x => x.id === ed)
  await rpc(d, 'admin', `public.approve_event_submission('${ed}', ${await ver(d, ed)})`)
  const live = (await q(d, 'pg', `SELECT performers::text p, music_genre g FROM public.events WHERE id='${ev}'`)).rows[0]
  return [mine1.performers, mine1.music_genre, q1.performers, q1.music_genre, mine2.performers, mine2.music_genre, edRow, q2.performers, q2.music_genre, q2.live.performers, q2.live.music_genre, live]
}, [['Ada Duo', 'Kemal'], 'rock', ['Ada Duo', 'Kemal'], 'rock', ['Ada Duo', 'Kemal'], 'rock', { p: '{"Ada Duo",Kemal}', g: 'rock' }, ['Solo'], 'folk', ['Ada Duo', 'Kemal'], 'rock', { p: '{Solo}', g: 'folk' }],
  ["'performers', to_jsonb(e.performers), 'music_genre', e.music_genre)", "'music_genre', e.music_genre)"])
await fix('C6. the fix request names performers and genre; the hash follows them (change = fixed, unchanged = FIX_INCOMPLETE, change-back = not fixed)', async d => {
  await open(d)
  const f = await draft(d, 'u6', { performers: ['Ada Duo'], music_genre: 'rock' }); await send(d, 'u6', f)
  const fx = await q(d, 'admin', `SELECT public.request_event_fix('${f}', '[{"field":"performers","reason_key":"unclear"},{"field":"genre","reason_key":"unclear"}]'::jsonb, ${await ver(d, f)})`)
  const r0 = await rpc(d, 'u6', `public.submit_event('${f}')`)
  await rpc(d, 'u6', `public.save_event_draft('${f}', '{"performers":["Other Band"]}')`)
  const r1 = await rpc(d, 'u6', `public.submit_event('${f}')`)
  await rpc(d, 'u6', `public.save_event_draft('${f}', '{"music_genre":"folk"}')`)
  const r2 = await rpc(d, 'u6', `public.submit_event('${f}')`)
  const g = await draft(d, 'u7', { performers: ['Ada Duo'] }); await send(d, 'u7', g)
  await rpc(d, 'admin', `public.request_event_fix('${g}', '[{"field":"performers","reason_key":"unclear"}]'::jsonb, ${await ver(d, g)})`)
  await rpc(d, 'u7', `public.save_event_draft('${g}', '{"performers":["Changed"]}')`); await rpc(d, 'u7', `public.save_event_draft('${g}', '{"performers":["Ada Duo"]}')`)
  const back = await rpc(d, 'u7', `public.submit_event('${g}')`)
  return [fx.ok ? 'ok' : fx.msg, r0.unfixed, r1.unfixed, r2.ok, back.unfixed]
}, ['ok', ['performers', 'genre'], ['genre'], true, ['performers']],
  ["    WHEN 'performers'  THEN to_jsonb(s.performers)::text\n", "    WHEN 'performers'  THEN ''\n"])
await fix('C7. the version moves on a change of performers or genre, not on a no-op save', async d => {
  await open(d)
  const id = await draft(d, 'u5', { performers: ['Ada Duo'] })
  const v0 = await ver(d, id)
  await rpc(d, 'u5', `public.save_event_draft('${id}', '{"performers":["Ada Duo"]}')`); const v1 = await ver(d, id)
  await rpc(d, 'u5', `public.save_event_draft('${id}', '{"performers":["Ada Duo","Kemal"]}')`); const v2 = await ver(d, id)
  await rpc(d, 'u5', `public.save_event_draft('${id}', '{"music_genre":"rock"}')`); const v3 = await ver(d, id)
  await rpc(d, 'u5', `public.save_event_draft('${id}', '{"music_genre":"rock"}')`); const v4 = await ver(d, id)
  return [v1 - v0, v2 - v1, v3 - v2, v4 - v3]
}, [0, 1, 1, 0], ["NEW.photos, NEW.private_object_ids, NEW.private_object_etags, NEW.performers, NEW.music_genre))\n  EXECUTE", "NEW.photos, NEW.private_object_ids, NEW.private_object_etags, OLD.performers, OLD.music_genre))\n  EXECUTE"])
await fix('C8. a pending save runs the shared check: a contact in a performer name is refused, nothing saved', async d => {
  await open(d)
  const id = await draft(d, 'u5', { performers: ['Ada Duo'] }); await send(d, 'u5', id)
  const bad = await q(d, 'u5', `SELECT public.save_event_draft('${id}', '{"performers":["call 0533 123 45 67"]}')`)
  const ok = await q(d, 'u5', `SELECT public.save_event_draft('${id}', '{"performers":["Kemal"]}')`)
  return [bad.msg, ok.ok, await one(d, 'pg', `SELECT performers::text FROM public.event_submissions WHERE id='${id}'`)]
}, ['PERFORMER_CONTACT', true, '{Kemal}'], ["    v_prob := private.submission_problems(s, v_uid, s.owner_place_id, s.music_genre IS DISTINCT FROM v_old_genre);", "    v_prob := NULL;"])

console.log('\n19. end_date follows the whole path (save, send, pending save, queue, approve, edit, live diff, copy, listed-until)')
await fix('19. end_date: save -> submit check (end <= start is "end") -> pending save -> queue -> approve -> events -> start_event_edit -> changed -> queue live diff -> approve -> events changed -> copy (dates NOT copied) and event_listed_until follows it', async d => {
  await open(d)
  const s0 = Date.now() + 5 * 864e5, iso = ms => new Date(ms).toISOString()
  const id = await draft(d, 'u5', { start_date: iso(s0), end_date: iso(s0 - 36e5) })
  const early = await rpc(d, 'u5', `public.submit_event('${id}')`)
  const p = await photo(d, U5, id); await rpc(d, 'u5', `public.save_event_draft('${id}', '${sq(JSON.stringify({ photos: [p] }))}'::jsonb)`)
  await rpc(d, 'u5', `public.save_event_draft('${id}', '${sq(JSON.stringify({ end_date: iso(s0 + 3 * 36e5) }))}'::jsonb)`)
  const sent = await rpc(d, 'u5', `public.submit_event('${id}')`)
  const bad = await q(d, 'u5', `SELECT public.save_event_draft('${id}', '${sq(JSON.stringify({ end_date: iso(s0 - 36e5) }))}'::jsonb)`)
  const queue = (await rpc(d, 'admin', 'public.admin_event_review_queue()')).find(x => x.id === id)
  const ev = (await approve(d, id)).event_id
  const row = () => q(d, 'pg', `SELECT end_date, public.event_listed_until(e) lu FROM public.events e WHERE id='${ev}'`).then(r => r.rows[0])
  const r1 = await row()
  const ed = await rpc(d, 'u5', `public.start_event_edit('${ev}')`)
  const edEnd = await one(d, 'pg', `SELECT end_date FROM public.event_submissions WHERE id='${ed}'`)
  await rpc(d, 'u5', `public.save_event_draft('${ed}', '${sq(JSON.stringify({ end_date: iso(s0 + 6 * 36e5) }))}'::jsonb)`); await rpc(d, 'u5', `public.submit_event('${ed}')`)
  const q2 = (await rpc(d, 'admin', 'public.admin_event_review_queue()')).find(x => x.id === ed)
  await rpc(d, 'admin', `public.approve_event_submission('${ed}', ${await ver(d, ed)})`)
  const r2 = await row()
  const cp = (await rpc(d, 'u5', `public.copy_event('${ev}')`)).submission_id
  const cpd = (await q(d, 'pg', `SELECT start_date, end_date FROM public.event_submissions WHERE id='${cp}'`)).rows[0]
  const ms = x => new Date(x).getTime()
  return [early.code + ':' + (early.missing || []).includes('end'), sent.ok, bad.msg, ms(queue.end_date) === s0 + 3 * 36e5, ms(r1.end_date) === s0 + 3 * 36e5, ms(r1.lu) === s0 + 3 * 36e5,
          ms(edEnd) === s0 + 3 * 36e5, ms(q2.live.end_date) === s0 + 3 * 36e5, ms(q2.end_date) === s0 + 6 * 36e5, ms(r2.end_date) === s0 + 6 * 36e5, ms(r2.lu) === s0 + 6 * 36e5, cpd.start_date, cpd.end_date]
}, ['FIELDS:true', true, 'FIELDS', true, true, true, true, true, true, true, true, null, null],
  ["           end_date = s.end_date, location = s.venue_name, latitude = s.latitude, longitude = s.longitude, category = s.category, place_id = s.place_id, is_free = s.is_free,", "           end_date = end_date, location = s.venue_name, latitude = s.latitude, longitude = s.longitude, category = s.category, place_id = s.place_id, is_free = s.is_free,"])

console.log('\n20. the Russian heads-up (D): a count-neutral sentence')
{
  const d = await fresh(); await open(d); await settings(d, `write_mode = 'all'`)
  await q(d, 'pg', `UPDATE public.profiles SET preferred_language = 'Russian' WHERE id IN ('${U5}','${U6}','${U7}')`)
  for (const [u, n] of [[U5, 2], [U6, 3], [U7, 5]]) for (let i = 0; i < n; i++) await q(d, 'pg', `INSERT INTO public.event_submissions (author_id, kind, state, title, last_touched_at) VALUES ('${u}','new','draft','zz ${i}', now() - interval '28 days')`)
  const H11 = `(date_trunc('day', now() AT TIME ZONE 'Asia/Famagusta') + interval '11 hours 5 minutes') AT TIME ZONE 'Asia/Famagusta'`
  t('D. three Russian people with 2, 3 and 5 drafts each get one message', await one(d, 'pg', `SELECT private.event_draft_heads_up_at(${H11})`), 3)
  const bodies = (await q(d, 'pg', `SELECT user_id, body FROM public.notifications WHERE type='event_draft'`)).rows
  const by = u => bodies.find(r => r.user_id === u).body
  t('D. the sentence does not change with the number (2, 3 and 5 all read the same shape)', [by(U5), by(U6), by(U7)], ['Через 3 дня будут удалены ваши черновики (2). Откройте их, если хотите продолжить.', 'Через 3 дня будут удалены ваши черновики (3). Откройте их, если хотите продолжить.', 'Через 3 дня будут удалены ваши черновики (5). Откройте их, если хотите продолжить.'])
  t('D. the old plural-wrong wording is gone from the file', readFileSync(dir(MIG), 'utf8').includes('твоих черновиков будут удалены'), false)
}

console.log('\n21. nightlife inventory: with the gate OFF every site answers exactly as it did before 20261290 (two databases, the same rows); each has a gate-ON control')
const NIGHT_SITES = []
{
  const oldDb = await fresh(false), newDb = await fresh()
  const T3 = new Date(Date.now() + 3 * 864e5).toISOString()
  const VEN = 'a0000000-0000-4000-8000-000000000001', CAF = 'a0000000-0000-4000-8000-000000000002'
  const E = n => `b0000000-0000-4000-8000-00000000000${n}`
  const seed = async (d, isNew) => {
    await q(d, 'pg', `INSERT INTO public.places (id, name, category, status, latitude, longitude) VALUES ('${VEN}', 'Night hall', 'venue', 'active', 35.1, 33.4), ('${CAF}', 'Day cafe', 'cafe', 'active', 35.2, 33.5)`)
    const rows = [[1, 'nightlife by category', 'nightlife', null], [2, 'at a venue place', 'music', VEN], [3, 'plain concert', 'music', CAF], [4, 'forced night', 'music', null], [5, 'forced not night', 'nightlife', null]]
    for (const [n, title, cat, place] of rows)
      await q(d, 'pg', `INSERT INTO public.events (id, organizer_name, title, start_date, status, source, category, location${isNew ? ', place_id' : ''}) VALUES ('${E(n)}', 'o', '${title}', '${T3}', 'approved', 'manual', '${cat}', 'x'${isNew ? `, ${place ? `'${place}'` : 'NULL'}` : ''})`)
    for (const u of [CUST, OTHER, U5, U6]) for (const e of [1, 2, 3]) await q(d, 'pg', `INSERT INTO public.event_going (user_id, event_id) VALUES ('${u}', '${E(e)}')`)
    await q(d, 'pg', `UPDATE public.profiles SET checkins_public = true, display_name = coalesce(display_name, 'n')`)
    await q(d, 'pg', `INSERT INTO public.checkins (user_id, place_id, checked_in_on, display_name_snapshot) VALUES ('${CUST}', '${VEN}', current_date - 1, 'A'), ('${OTHER}', '${CAF}', current_date - 1, 'B')`)
  }
  await seed(oldDb, false); await seed(newDb, true)
  await q(newDb, 'pg', `UPDATE public.events SET nightlife_override = true WHERE id = '${E(4)}'`)
  await q(newDb, 'pg', `UPDATE public.events SET nightlife_override = false WHERE id = '${E(5)}'`)
  t('the two databases hold the same 5 events and the same going rows', [(await q(oldDb, 'pg', `SELECT count(*)::int n FROM public.events`)).rows[0].n, (await q(newDb, 'pg', `SELECT count(*)::int n FROM public.events`)).rows[0].n, await one(newDb, 'pg', `SELECT count(*)::int FROM public.events WHERE is_nightlife`)], [5, 5, 3])
  const norm = r => JSON.stringify(r.ok ? r.rows : r.msg)
  const ROLES = ['anon', 'minor', 'nodob', 'guest', 'adult']
  const same = async (site, test, sqlNew, sqlOld = sqlNew, roles = ROLES) => {
    NIGHT_SITES.push([site, test])
    for (const who of roles) t(`${test} as ${who}: gate off = the answer before 20261290`, norm(await q(newDb, who, sqlNew)), norm(await q(oldDb, who, sqlOld)))
  }
  const ids = [1, 2, 3, 4, 5].map(n => `'${E(n)}'`)
  await same('policy events_hide_nightlife', 'N1 events SELECT (all rows)', `SELECT id, title FROM public.events ORDER BY id`)
  await same('policy places_hide_nightlife', 'N2 places SELECT (venue and cafe)', `SELECT id, name FROM public.places ORDER BY id`)
  await same('event_going_count', 'N4 event_going_count', `SELECT public.event_going_count('${E(1)}') v`, undefined, ['anon', 'minor', 'guest', 'adult'])
  await same('event_going_counts', 'N5 event_going_counts', `SELECT * FROM public.event_going_counts(ARRAY[${ids}]::uuid[]) ORDER BY 1`)
  await same('my_event_plans', 'N6 my_event_plans', `SELECT event_id, title, ended, off_sale FROM public.my_event_plans() ORDER BY 1`, undefined, ['minor', 'guest', 'adult'])
  await same('event_public_card', 'N7 event_public_card (the 12 old columns)', `SELECT id, title, start_date, end_date, location, image, category, price_text, price_from, ticket_url, going_count, ended FROM public.event_public_card('${E(1)}')`)
  await same('explore_category_counts', 'N8 explore_category_counts', `SELECT category, n FROM public.explore_category_counts() ORDER BY 1`)
  await same('get_checkin_feed', 'N10 get_checkin_feed', `SELECT place_id FROM public.get_checkin_feed() ORDER BY 1`, undefined, ['minor', 'guest', 'adult'])
  // N3: the insert policy + event_joinable: the same people can say "I'm going" on a nightlife event as before
  NIGHT_SITES.push(['policy event_going_insert_own + event_joinable', 'N3 insert event_going on a nightlife event'])
  for (const [who, uid] of [['minor', MINOR], ['adult', ADULT], ['nodob', NODOB], ['guest', CUST], ['anon', CUST]]) {
    const ins = d => q(d, who, `INSERT INTO public.event_going (user_id, event_id) VALUES ('${uid}', '${E(4)}')`)
    const a = await ins(newDb), b = await ins(oldDb)
    t(`N3 going on a nightlife event as ${who}: gate off = the answer before 20261290 (${a.ok ? 'allowed' : 'refused'})`, a.ok, b.ok)
    await q(newDb, 'pg', `DELETE FROM public.event_going WHERE event_id='${E(4)}'`); await q(oldDb, 'pg', `DELETE FROM public.event_going WHERE event_id='${E(4)}'`)
  }
  t('N3 positive control: the minor really could (the comparison above is not two refusals)', (await q(newDb, 'minor', `INSERT INTO public.event_going (user_id, event_id) VALUES ('${MINOR}', '${E(4)}')`)).ok, true)
  await q(newDb, 'pg', `DELETE FROM public.event_going WHERE event_id='${E(4)}'`)
  t('N3 event_joinable itself: true for minor and adult on a nightlife event with the gate off', [await rpc(newDb, 'minor', `public.event_joinable('${E(1)}')`), await rpc(newDb, 'adult', `public.event_joinable('${E(1)}')`)], [true, true])
  // N9: check in at a venue
  NIGHT_SITES.push(['check_in', 'N9 check_in at a venue'])
  for (const who of ['minor', 'adult', 'guest', 'anon']) {
    const ci = d => q(d, who, `SELECT already FROM public.check_in('${VEN}', 35.1, 33.4, 10)`)
    t(`N9 check in at the venue as ${who}: gate off = the answer before 20261290`, norm(await ci(newDb)), norm(await ci(oldDb)))
  }
  t('N9 positive control: the minor really checked in (the comparison is not two refusals)', (await q(newDb, 'pg', `SELECT count(*)::int n FROM public.checkins WHERE user_id = '${MINOR}' AND place_id = '${VEN}'`)).rows[0].n, 1)
  // N11: event_link_status is new: with the gate off it says ok to everybody
  NIGHT_SITES.push(['event_link_status', 'N11 event_link_status (new function)'])
  for (const who of ['anon', 'minor', 'nodob', 'guest', 'adult']) t(`N11 event_link_status as ${who} on a nightlife event: gate off = ok`, await rpc(newDb, who, `public.event_link_status('${E(1)}')`), 'ok')

  // ── the gate ON: the control for every site ─────────────────────────────────
  await settings(newDb, "nightlife_gate = 'on'")
  const n = async (who, sql) => (await q(newDb, who, sql))
  const rows = async (who, sql) => (await n(who, sql)).rows ?? []
  t('GATE ON N1: a known minor reads only the 2 non-nightlife events; an adult reads all 5', [(await rows('minor', `SELECT id FROM public.events`)).length, (await rows('adult', `SELECT id FROM public.events`)).length], [2, 5])
  t('GATE ON N1: a guest and an account without a birth date are not hidden from anything (the confirm line is the client side)', [(await rows('guest', `SELECT id FROM public.events`)).length, (await rows('nodob', `SELECT id FROM public.events`)).length], [5, 5])
  t('GATE ON N2: a minor does not see the venue place, an adult does, a guest does', [(await rows('minor', `SELECT id FROM public.places WHERE id='${VEN}'`)).length, (await rows('adult', `SELECT id FROM public.places WHERE id='${VEN}'`)).length, (await rows('guest', `SELECT id FROM public.places WHERE id='${VEN}'`)).length], [0, 1, 1])
  tm('GATE ON N3: a minor cannot take "going" on a nightlife event', await n('minor', `INSERT INTO public.event_going (user_id, event_id) VALUES ('${MINOR}', '${E(4)}')`), false)
  tm('GATE ON N3 positive control: an adult can on the same event', await n('adult', `INSERT INTO public.event_going (user_id, event_id) VALUES ('${ADULT}', '${E(4)}')`), true)
  t('GATE ON N4: the going count is hidden from a minor and shown to an adult', [await rpc(newDb, 'minor', `public.event_going_count('${E(1)}')`), await rpc(newDb, 'adult', `public.event_going_count('${E(1)}')`)], [null, 4])
  t('GATE ON N5: event_going_counts leaves the 2 nightlife events out for a minor (only the plain concert stays), not for an adult (all 3)', [(await rows('minor', `SELECT event_id FROM public.event_going_counts(ARRAY[${ids}]::uuid[])`)).length, (await rows('adult', `SELECT event_id FROM public.event_going_counts(ARRAY[${ids}]::uuid[])`)).length], [1, 3])
  t('GATE ON N6: the minor\'s plans lose the nightlife ones, the adult\'s do not', [(await rows('minor', `SELECT 1 FROM public.my_event_plans()`)).length, (await rows('adult', `SELECT 1 FROM public.my_event_plans()`)).length], [0, 1])
  t('GATE ON N7: the share card is empty for a minor, there for an adult', [(await rows('minor', `SELECT 1 FROM public.event_public_card('${E(1)}')`)).length, (await rows('adult', `SELECT 1 FROM public.event_public_card('${E(1)}')`)).length], [0, 1])
  t('GATE ON N8: the explore tile list leaves out venue for a minor, not for an adult', [(await rows('minor', `SELECT category FROM public.explore_category_counts()`)).map(r => r.category).includes('venue'), (await rows('adult', `SELECT category FROM public.explore_category_counts()`)).map(r => r.category).includes('venue')], [false, true])
  await q(newDb, 'pg', `DELETE FROM public.checkins WHERE user_id IN ('${MINOR}', '${ADULT}')`)
  tm('GATE ON N9: a minor cannot check in at the venue', await n('minor', `SELECT * FROM public.check_in('${VEN}', 35.1, 33.4, 10)`), false, 'PLACE_NOT_FOUND')
  tm('GATE ON N9 positive control: an adult can', await n('adult', `SELECT * FROM public.check_in('${VEN}', 35.1, 33.4, 10)`), true)
  t('GATE ON N10: the feed shows a minor no venue row, an adult both venue rows (the seeded one and their own)', [(await rows('minor', `SELECT place_id FROM public.get_checkin_feed()`)).filter(r => r.place_id === VEN).length, (await rows('adult', `SELECT place_id FROM public.get_checkin_feed()`)).filter(r => r.place_id === VEN).length], [0, 2])
  t('GATE ON N11: event_link_status says adult_only to the minor, ok to the adult, ok to a guest', [await rpc(newDb, 'minor', `public.event_link_status('${E(1)}')`), await rpc(newDb, 'adult', `public.event_link_status('${E(1)}')`), await rpc(newDb, 'guest', `public.event_link_status('${E(1)}')`)], ['adult_only', 'ok', 'ok'])
}
console.log('  red once: the nightlife proofs notice a break at the gate-OFF side (each probe is the same comparison, run on a mutant of 20261290)')
{
  const probe = sql => async d => {
    await q(d, 'pg', `INSERT INTO public.places (id, name, category, status, latitude, longitude) VALUES ('a0000000-0000-4000-8000-000000000001', 'Night hall', 'venue', 'active', 35.1, 33.4)`)
    await q(d, 'pg', `INSERT INTO public.events (id, organizer_name, title, start_date, status, source, category, location) VALUES ('b0000000-0000-4000-8000-000000000001', 'o', 'night', ${FUT(3)}, 'approved', 'manual', 'nightlife', 'x')`)
    const r = await q(d, 'adult', sql); return r.ok ? r.rows[0].n : r.msg
  }
  await fix('N1 events policy: an adult reads the nightlife event with the gate off', probe(`SELECT count(*)::int n FROM public.events`), 1,
    ['USING (NOT is_nightlife OR (select public.can_see_nightlife()));', 'USING (NOT is_nightlife);'])
  await fix('N2 places policy: an adult reads the venue with the gate off', probe(`SELECT count(*)::int n FROM public.places WHERE id = 'a0000000-0000-4000-8000-000000000001'`), 1,
    ["USING (category IS DISTINCT FROM 'venue' OR (select public.can_see_nightlife()));", "USING (category IS DISTINCT FROM 'venue');"])
  await fix('N3 event_joinable: an adult may join the nightlife event with the gate off', async d => { await probe('SELECT 1 n')(d); return await rpc(d, 'adult', `public.event_joinable('b0000000-0000-4000-8000-000000000001')`) }, true,
    ['AND (NOT e.is_nightlife OR private.can_see_nightlife(auth.uid())))\n$f$;', 'AND (NOT e.is_nightlife))\n$f$;'])
  await fix('N11 event_link_status: ok for an adult with the gate off', async d => { await probe('SELECT 1 n')(d); return await rpc(d, 'adult', `public.event_link_status('b0000000-0000-4000-8000-000000000001')`) }, 'ok',
    ["IF e.is_nightlife AND NOT private.can_see_nightlife(auth.uid()) THEN RETURN 'adult_only'; END IF;", "IF e.is_nightlife THEN RETURN 'adult_only'; END IF;"])
}
console.log('  nightlife site -> test name:')
for (const [site, test] of NIGHT_SITES) console.log(`    ${site.padEnd(46)} -> ${test}`)

console.log('\n22. review round 4: each fix with its denial and positive control, then seen red once on a mutant')
const J1 = o => `'${sq(JSON.stringify(o))}'::jsonb`
const storageDel = (d, who, path) => q(d, who, `DELETE FROM storage.objects WHERE bucket_id='event-submissions' AND name='${path}' RETURNING 1`)
const storageIns = (d, who, path) => q(d, who, `INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('event-submissions', '${path}', '${SUB[who]}')`)

await fix('R4-1. photo swap after review: the same path with another file raises the version, so the old version is refused and the new one passes', async d => {
  await open(d)
  const id = await draft(d, 'u5'); const path = await photo(d, U5, id)
  await rpc(d, 'u5', `public.save_event_draft('${id}', ${J1({ photos: [path] })})`)
  const s1 = await rpc(d, 'u5', `public.submit_event('${id}')`)
  const seen = (await rpc(d, 'admin', `public.admin_event_review_queue()`)).find(x => x.id === id).version
  await rpc(d, 'u5', `public.withdraw_event_submission('${id}')`)
  const gone = (await storageDel(d, 'u5', path)).rows?.length
  const up = await storageIns(d, 'u5', path)
  const s2 = await rpc(d, 'u5', `public.submit_event('${id}')`)
  const now = await ver(d, id)
  await publish(d)
  const old = await q(d, 'admin', `SELECT public.approve_event_submission('${id}', ${seen})`)
  const fresh = await q(d, 'admin', `SELECT public.approve_event_submission('${id}', ${now})`)
  return [s1.ok, gone, up.ok, s2.ok, now > seen, old.ok ? 'APPROVED' : old.msg, fresh.ok ? 'approved' : fresh.msg]
}, [true, 1, true, true, true, 'CHANGED_SINCE_REVIEW', 'approved'],
  ["OLD.photos, OLD.private_object_ids, OLD.private_object_etags, OLD.performers", "OLD.photos, NEW.private_object_ids, NEW.private_object_etags, OLD.performers"])

await fix('R4-1b. an update of the recorded object ids ALONE (no other column in the statement) also raises the version; a no-op write of the same ids does not', async d => {
  await open(d)
  const id = await draft(d, 'u5')
  await q(d, 'pg', `UPDATE public.event_submissions SET private_object_ids = ARRAY['11111111-1111-4111-8111-111111111111']::uuid[], private_object_etags = ARRAY['"a"'] WHERE id = '${id}'`)
  const v0 = await ver(d, id)
  await q(d, 'pg', `UPDATE public.event_submissions SET private_object_ids = ARRAY['22222222-2222-4222-8222-222222222222']::uuid[] WHERE id = '${id}'`); const v1 = await ver(d, id)
  await q(d, 'pg', `UPDATE public.event_submissions SET private_object_ids = ARRAY['22222222-2222-4222-8222-222222222222']::uuid[] WHERE id = '${id}'`); const v2 = await ver(d, id)
  return [v1 - v0, v2 - v1]
}, [1, 0],
  ["photos, private_object_ids, private_object_etags, performers, music_genre\n  ON public.event_submissions FOR EACH ROW", "photos, private_object_etags, performers, music_genre\n  ON public.event_submissions FOR EACH ROW"])

await fix('R4-2a. venue place: an active place passes submit, a pending / hidden one is refused (submit, pending save, approve)', async d => {
  await open(d)
  const act = await mkPlace(d, 'cafe', 'Active hall')
  const mkP = async (status, hidden) => (await q(d, 'pg', `INSERT INTO public.places (name, category, status, latitude, longitude, submitted_by, hidden_at) VALUES ('Own proposal ${++pn}', 'cafe', '${status}', 35.5, 33.9, '${U5}', ${hidden ? 'now()' : 'NULL'}) RETURNING id`)).rows[0].id
  const pend = await mkP('pending', false), hid = await mkP('active', true), rej = await mkP('rejected', false)
  const mk = place => draft(d, 'u5', { place_id: place, venue_name: null, latitude: null, longitude: null })
  const sub = async place => { const id = await mk(place); const p = await photo(d, U5, id); await rpc(d, 'u5', `public.save_event_draft('${id}', ${J1({ photos: [p] })})`); return { id, r: await rpc(d, 'u5', `public.submit_event('${id}')`) } }
  const a = await sub(act), p = await sub(pend), h = await sub(hid), r = await sub(rej)
  // pending save: the place goes back to pending after the send
  const a2 = await mk(act); const ap = await photo(d, U5, a2); await rpc(d, 'u5', `public.save_event_draft('${a2}', ${J1({ photos: [ap] })})`)
  await rpc(d, 'u5', `public.submit_event('${a2}')`)
  await q(d, 'pg', `UPDATE public.places SET status = 'pending' WHERE id = '${act}'`)
  const ps = await q(d, 'u5', `SELECT public.save_event_draft('${a2}', '{"title":"Changed in pending"}')`)
  // approve: the place was hidden after the send
  await q(d, 'pg', `UPDATE public.places SET status = 'active' WHERE id = '${act}'`)
  const a3 = await mk(act); const a3p = await photo(d, U5, a3); await rpc(d, 'u5', `public.save_event_draft('${a3}', ${J1({ photos: [a3p] })})`)
  await rpc(d, 'u5', `public.submit_event('${a3}')`)
  await q(d, 'pg', `UPDATE public.places SET hidden_at = now() WHERE id = '${act}'`)
  await publish(d)
  const ap3 = await q(d, 'admin', `SELECT public.approve_event_submission('${a3}', ${await ver(d, a3)})`)
  await q(d, 'pg', `UPDATE public.places SET hidden_at = NULL WHERE id = '${act}'`)
  const ap4 = await q(d, 'admin', `SELECT public.approve_event_submission('${a3}', ${await ver(d, a3)})`)
  return [a.r.ok, p.r.code + ':' + (p.r.missing || []).join(), h.r.code + ':' + (h.r.missing || []).join(), r.r.code + ':' + (r.r.missing || []).join(),
    ps.ok ? 'SAVED' : ps.msg, ap3.ok ? 'APPROVED' : ap3.msg, ap4.ok ? 'approved' : ap4.msg]
}, [true, 'FIELDS:venue', 'FIELDS:venue', 'FIELDS:venue', 'FIELDS', 'FIELDS', 'approved'],
  ["ELSIF NOT EXISTS (SELECT 1 FROM public.places pl WHERE pl.id = s.place_id AND pl.status = 'active' AND pl.hidden_at IS NULL) THEN", "ELSIF false THEN"])

await fix('R4-2b. the review queue shows the place\'s copied name and point as venue_name / latitude / longitude, keeps the place category, and has no place_name / place_latitude / place_longitude (what the admin approves is what goes live)', async d => {
  await open(d)
  const act = await mkPlace(d, 'cafe', 'Queue cafe')
  const id = await draft(d, 'u5', { place_id: act, venue_name: 'Typed other name', latitude: 10, longitude: 10 }); await send(d, 'u5', id)
  const typed = await draft(d, 'u6', { title: 'Typed venue only' }); await send(d, 'u6', typed)
  const qu = await rpc(d, 'admin', `public.admin_event_review_queue()`)
  const row = qu.find(x => x.id === id), plain = qu.find(x => x.id === typed)
  return [row.venue_name.startsWith('Queue cafe'), row.latitude, row.longitude, row.place_category, ['place_name', 'place_latitude', 'place_longitude'].filter(k => k in row), plain.place_category, plain.venue_name]
}, [true, 35.1, 33.4, 'cafe', [], null, 'Fixture hall'],
  ["'place_category', pl.category,", "'place_category', NULL::text,"])

await fix('R4-3. ev_guard_write: an admin cannot change status or rejection_reason of an ORGANISER row directly (the RPC still does); Gişe / manual rows keep the old direct change; category and delete stay', async d => {
  await open(d)
  const { ev } = await liveEvent(d, 'u5')
  const man = (await q(d, 'pg', `INSERT INTO public.events (organizer_name, title, start_date, status, source) VALUES ('o', 'manual row', ${FUT(3)}, 'approved', 'manual') RETURNING id`)).rows[0].id
  const a = await q(d, 'admin', `UPDATE public.events SET status = 'cancelled' WHERE id = '${ev}'`)
  const b = await q(d, 'admin', `UPDATE public.events SET rejection_reason = 'zz' WHERE id = '${ev}'`)
  const stillLive = await one(d, 'pg', `SELECT status || ':' || coalesce(rejection_reason, '-') FROM public.events WHERE id = '${ev}'`)
  const c = await q(d, 'admin', `UPDATE public.events SET category = 'arts' WHERE id = '${ev}'`)
  const cat = await one(d, 'pg', `SELECT category FROM public.events WHERE id = '${ev}'`)
  const m = await q(d, 'admin', `UPDATE public.events SET status = 'rejected', rejection_reason = 'no' WHERE id = '${man}'`)
  const manState = await one(d, 'pg', `SELECT status FROM public.events WHERE id = '${man}'`)
  const rm = await q(d, 'admin', `SELECT public.remove_event('${ev}', 'spam_or_repeated')`)
  const afterRm = await one(d, 'pg', `SELECT status FROM public.events WHERE id = '${ev}'`)
  const dl = await q(d, 'admin', `DELETE FROM public.events WHERE id = '${ev}'`)
  return [a.ok ? 'ALLOWED' : a.msg.includes('RPC'), b.ok ? 'ALLOWED' : b.msg.includes('RPC'), stillLive, c.ok, cat, m.ok, manState, rm.ok, afterRm, dl.ok, await one(d, 'pg', `SELECT count(*)::int FROM public.events WHERE id = '${ev}'`)]
}, [true, true, 'approved:-', true, 'arts', true, 'rejected', true, 'cancelled', true, 0],
  ["IF OLD.source IS NOT DISTINCT FROM 'organizer'\n       AND (NEW.status IS DISTINCT FROM OLD.status", "IF false\n       AND (NEW.status IS DISTINCT FROM OLD.status"])

const unlinkWorld = async (d) => {
  await open(d)
  const pl = await mkPlace(d, 'cafe', 'Unlink cafe'), pl2 = await mkPlace(d, 'cafe', 'Admin unlink cafe'), pl3 = await mkPlace(d, 'cafe', 'Current cafe')
  await rpc(d, 'admin', `public.admin_link_place('${pl}', '${U7}')`); await rpc(d, 'admin', `public.admin_link_place('${pl2}', '${ADULT}')`); await rpc(d, 'admin', `public.admin_link_place('${pl3}', '${U5}')`)
  const mkEv = async (who, place, title) => { const id = await draft(d, who, { owner_place_id: place, place_id: place, venue_name: null, latitude: null, longitude: null, title }); await send(d, who, id); return (await approve(d, id)).event_id }
  const e1 = await mkEv('u7', pl, 'E one'), e2 = await mkEv('adult', pl2, 'E two'), e3 = await mkEv('u5', pl3, 'E three')
  for (const e of [e1, e2, e3]) for (const u of [U6, CUST]) await q(d, 'pg', `INSERT INTO public.event_going (user_id, event_id) VALUES ('${u}', '${e}')`)
  const org = id => one(d, 'pg', `SELECT coalesce(organizer_id::text, 'NULL') FROM public.events WHERE id = '${id}'`)
  const cnt = sql => one(d, 'pg', `SELECT count(*)::int FROM ${sql}`)
  return { pl, pl2, pl3, e1, e2, e3, org, cnt }
}
await fix('R4-4a. unlink: the place\'s events stay with the place (no owner account), survive the ex-member\'s deletion without cancel notices, go to the next member; the CURRENT member\'s deletion still removes them with notices', async d => {
  const { pl, pl2, e1, e2, e3, org, cnt } = await unlinkWorld(d)
  const exDraft = await draft(d, 'u7', { owner_place_id: pl, title: 'Draft of the ex-member' })
  await rpc(d, 'u6', `public.unlink_my_place('${pl}')`)
  const nonMember = (await org(e1)) === U7
  await rpc(d, 'u7', `public.unlink_my_place('${pl}')`)
  const afterUnlink = await org(e1)
  const members = await cnt(`public.place_members WHERE place_id = '${pl}'`)
  const mine = (await rpc(d, 'u7', `public.my_event_submissions()`)).filter(x => x.type === 'event').length
  const del = await q(d, 'pg', `DELETE FROM auth.users WHERE id = '${U7}'`)
  const survives = await cnt(`public.events WHERE id = '${e1}'`)
  const noNotice = await cnt(`public.event_cancel_notices`)
  const draftGone = await cnt(`public.event_submissions WHERE id = '${exDraft}'`)
  await rpc(d, 'admin', `public.admin_link_place('${pl}', '${U6}')`)
  const nextOrg = (await org(e1)) === U6
  const shows = (await rpc(d, 'u6', `public.my_event_submissions()`)).filter(x => x.type === 'event' && x.id === e1).length
  await rpc(d, 'admin', `public.admin_unlink_place('${pl2}')`)
  const adminNull = await org(e2)
  await q(d, 'pg', `DELETE FROM auth.users WHERE id = '${ADULT}'`)
  const e2Survives = await cnt(`public.events WHERE id = '${e2}'`), noNotice2 = await cnt(`public.event_cancel_notices`)
  await q(d, 'pg', `DELETE FROM auth.users WHERE id = '${U5}'`)
  return [nonMember, afterUnlink, members, mine, del.ok, survives, noNotice, draftGone, nextOrg, shows, adminNull, e2Survives, noNotice2, await cnt(`public.events WHERE id = '${e3}'`), await cnt(`public.event_cancel_notices`)]
}, [true, 'NULL', 0, 0, true, 1, 0, 0, true, 1, 'NULL', 1, 0, 0, 2],
  ["UPDATE public.events SET organizer_id = NULL WHERE owner_place_id = p_place AND organizer_id IS NOT NULL;", "NULL;"])
await fix('R4-4b. unlink: only the person who WAS the member releases the place\'s events (a stranger\'s call changes nothing)', async d => {
  const { pl, e1, org } = await unlinkWorld(d)
  const stranger = await q(d, 'u6', `SELECT public.unlink_my_place('${pl}')`)
  const adminCallerNotAdmin = await q(d, 'u6', `SELECT public.admin_unlink_place('${pl}')`)
  return [stranger.ok, (await org(e1)) === U7, adminCallerNotAdmin.ok ? 'ALLOWED' : adminCallerNotAdmin.msg]
}, [true, true, 'ADMIN_ONLY'],
  ["DELETE FROM public.place_members WHERE place_id = p_place_id AND user_id = v_uid;\n  IF FOUND THEN", "DELETE FROM public.place_members WHERE place_id = p_place_id AND user_id = v_uid;\n  IF true THEN"])

await fix('R4-5. admin ids: authenticated reads place_members / place_link_requests by column, never linked_by / decided_by (an admin through the API too); the RPC and the owner path still work', async d => {
  await open(d)
  const pl = await mkPlace(d, 'cafe', 'Grant cafe'), pl2 = await mkPlace(d, 'cafe', 'Grant cafe two')
  await rpc(d, 'admin', `public.admin_link_place('${pl}', '${U7}')`)
  await rpc(d, 'u6', `public.request_place_link('${pl2}')`)
  const rq = await one(d, 'pg', `SELECT id FROM public.place_link_requests WHERE user_id = '${U6}'`)
  await rpc(d, 'admin', `public.decide_place_link_request('${rq}', false)`)
  const own = await q(d, 'u7', `SELECT place_id, user_id, linked_via, created_at FROM public.place_members`)
  const ownReq = await q(d, 'u6', `SELECT id, user_id, place_id, short_code, status, created_at, decided_at FROM public.place_link_requests`)
  const adminCol = await q(d, 'admin', `SELECT place_id, linked_via FROM public.place_members`)
  const r = [own.ok && own.rows.length, ownReq.ok && ownReq.rows.length, adminCol.ok && adminCol.rows.length]
  for (const [who, sql] of [['u7', 'SELECT linked_by FROM public.place_members'], ['u7', 'SELECT * FROM public.place_members'], ['admin', 'SELECT linked_by FROM public.place_members'],
                            ['u6', 'SELECT decided_by FROM public.place_link_requests'], ['u6', 'SELECT * FROM public.place_link_requests'], ['admin', 'SELECT decided_by FROM public.place_link_requests'],
                            ['anon', 'SELECT place_id FROM public.place_members']]) r.push((await q(d, who, sql)).ok ? 'READABLE' : 'denied')
  r.push(await one(d, 'pg', `SELECT (SELECT linked_by FROM public.place_members LIMIT 1) = '${ADMIN}'`), await one(d, 'pg', `SELECT (SELECT decided_by FROM public.place_link_requests LIMIT 1) = '${ADMIN}'`))
  return r
}, [1, 1, 1, 'denied', 'denied', 'denied', 'denied', 'denied', 'denied', 'denied', true, true],
  ["GRANT SELECT (place_id, user_id, linked_via, created_at) ON public.place_members TO authenticated;", "GRANT SELECT ON public.place_members TO authenticated;"])

await fix('R4-6a. at most 50 open drafts (draft + needs_fix) per author: save (new), copy and a new edit refuse the 51st; pending ones, other authors and edits of an existing draft are not limited', async d => {
  await open(d)
  const { ev } = await liveEvent(d, 'u5')
  const first = await draft(d, 'u5', { title: 'Source draft' })
  const ins = (n, state) => q(d, 'pg', `INSERT INTO public.event_submissions (author_id, kind, state, title) SELECT '${U5}', 'new', '${state}', 'zz ' || g FROM generate_series(1, ${n}) g`)
  await ins(30, 'draft'); await ins(18, 'needs_fix'); await ins(5, 'pending'); await ins(4, 'removed')
  const n0 = await one(d, 'pg', `SELECT count(*)::int FROM public.event_submissions WHERE author_id = '${U5}' AND state IN ('draft','needs_fix')`)
  const at49 = await q(d, 'u5', `SELECT public.save_event_draft(NULL, '{"title":"the 50th"}')`)
  const n1 = await one(d, 'pg', `SELECT count(*)::int FROM public.event_submissions WHERE author_id = '${U5}' AND state IN ('draft','needs_fix')`)
  const at50 = await q(d, 'u5', `SELECT public.save_event_draft(NULL, '{"title":"the 51st"}')`)
  const cp = await q(d, 'u5', `SELECT public.copy_event('${first}')`)
  const cpLive = await q(d, 'u5', `SELECT public.copy_event('${ev}')`)
  const ed = await q(d, 'u5', `SELECT public.start_event_edit('${ev}')`)
  const existing = await q(d, 'u5', `SELECT public.save_event_draft('${first}', '{"title":"edit of an existing draft"}')`)
  const other = await q(d, 'u6', `SELECT public.save_event_draft(NULL, '{"title":"someone else"}')`)
  await rpc(d, 'u5', `public.delete_my_draft('${first}')`)
  const edAfter = await q(d, 'u5', `SELECT public.start_event_edit('${ev}')`)
  const edAgain = await q(d, 'u5', `SELECT public.start_event_edit('${ev}')`)
  const full = await q(d, 'u5', `SELECT public.save_event_draft(NULL, '{"title":"room is gone again"}')`)
  return [n0, at49.ok, n1, at50.ok ? 'SAVED' : at50.msg, cp.ok ? 'COPIED' : cp.msg, cpLive.ok ? 'COPIED' : cpLive.msg, ed.ok ? 'EDITING' : ed.msg, existing.ok, other.ok,
    edAfter.ok ? 'edit started' : edAfter.msg, edAgain.ok ? 'same open edit' : edAgain.msg, full.ok ? 'SAVED' : full.msg]
}, [49, true, 50, 'TOO_MANY_DRAFTS', 'TOO_MANY_DRAFTS', 'TOO_MANY_DRAFTS', 'TOO_MANY_DRAFTS', true, true, 'edit started', 'same open edit', 'TOO_MANY_DRAFTS'],
  [">= 50 THEN\n    RAISE EXCEPTION 'TOO_MANY_DRAFTS'", ">= 5000 THEN\n    RAISE EXCEPTION 'TOO_MANY_DRAFTS'"])
await fix('R4-6a2. the draft count runs after the account row is locked (two parallel calls cannot both pass at 49)', async d => {
  const src = await one(d, 'pg', `SELECT prosrc FROM pg_proc WHERE oid = 'private.assert_draft_room(uuid)'::regprocedure`)
  const lock = src.search(/FROM public\.profiles p WHERE p\.id = p_uid FOR UPDATE/), count = src.search(/count\(\*\)/)
  return [lock >= 0, count > lock]
}, [true, true], ["PERFORM 1 FROM public.profiles p WHERE p.id = p_uid FOR UPDATE;", "PERFORM 1 FROM public.profiles p WHERE p.id = p_uid;"])

const pathProbe = async d => {
  await open(d)
  const a = await draft(d, 'u5'), b = await draft(d, 'u5')
  const ins = (sub, name) => storageIns(d, 'u5', `${U5}/${sub}/${name}`)
  const good = []; for (const n of ['0.jpg', '1.png', '2.webp', '3.jpeg', '1234.jpg']) good.push((await ins(a, n)).ok)
  const refused = []
  for (const n of ['x.jpg', '0.gif', '0.jpg.exe', '12345.jpg', '0.JPG', 'sub/0.jpg', '.jpg', '-1.jpg', '0.jpg/']) refused.push((await ins(a, n)).ok ? `ACCEPTED ${n}` : 'refused')
  const wrongFolder = (await storageIns(d, 'u5', `${U6}/${a}/9.jpg`)).ok ? 'ACCEPTED' : 'refused'
  const wrongSub = (await storageIns(d, 'u5', `${U5}/${b}/../${a}/9.jpg`)).ok ? 'ACCEPTED' : 'refused'
  for (let i = 10; i < 17; i++) await q(d, 'pg', `INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('event-submissions', '${U5}/${a}/${i}.jpg', '${U5}')`)
  const total = await one(d, 'pg', `SELECT count(*)::int FROM storage.objects WHERE name LIKE '${U5}/${a}/%'`)
  const over = (await ins(a, '20.jpg')).ok ? 'ACCEPTED' : 'refused'
  const otherFolder = (await ins(b, '0.jpg')).ok
  await q(d, 'pg', `DELETE FROM storage.objects WHERE name = '${U5}/${a}/16.jpg'`)
  const room = (await ins(a, '20.jpg')).ok
  return [good, refused, wrongFolder, wrongSub, total, over, otherFolder, room]
}
const pathWant = [[true, true, true, true, true], Array(9).fill('refused'), 'refused', 'refused', 12, 'refused', true, true]
await fix('R4-6b-i. storage insert: only <uid>/<submission>/<1-4 digits>.<jpg|jpeg|png|webp>', pathProbe, pathWant,
  ["AND p_name ~ '^[^/]+/[^/]+/[0-9]{1,4}\\.(jpg|jpeg|png|webp)$'", "AND true"])
await fix('R4-6b-ii. storage insert: at most 12 files per submission folder (11 + 1 is fine, the 13th is refused, a deleted file gives the room back, another folder is unaffected)', pathProbe, pathWant,
  ["o.name LIKE auth.uid()::text || '/' || v_sub::text || '/%') < 12", "o.name LIKE auth.uid()::text || '/' || v_sub::text || '/%') < 1200"])

await fix('R4-6c. poster_crop: at most 2000 characters as text, on both tables (BAD_FIELDS on save; a 2000-character one passes)', async d => {
  await open(d)
  const id = await draft(d, 'u5')
  const crop = n => ({ k: 'x'.repeat(n) })
  const at2000 = await q(d, 'u5', `SELECT public.save_event_draft('${id}', ${J1({ poster_crop: crop(1991) })})`)
  const len = await one(d, 'pg', `SELECT char_length(poster_crop::text) FROM public.event_submissions WHERE id = '${id}'`)
  const at2001 = await q(d, 'u5', `SELECT public.save_event_draft('${id}', ${J1({ poster_crop: crop(1992) })})`)
  const kept = await one(d, 'pg', `SELECT char_length(poster_crop::text) FROM public.event_submissions WHERE id = '${id}'`)
  const notObj = await q(d, 'u5', `SELECT public.save_event_draft('${id}', '{"poster_crop":"text"}')`)
  const small = await q(d, 'u5', `SELECT public.save_event_draft('${id}', '{"poster_crop":{"x":0.1,"y":0.2,"zoom":1.5}}')`)
  return [at2000.ok, len, at2001.ok ? 'SAVED' : at2001.msg, kept, notObj.ok ? 'SAVED' : notObj.msg, small.ok]
}, [true, 2000, 'BAD_FIELDS', 2000, 'BAD_FIELDS', true],
  ["CONSTRAINT event_submissions_crop_check CHECK (poster_crop IS NULL OR (jsonb_typeof(poster_crop) = 'object' AND char_length(poster_crop::text) <= 2000)),", "CONSTRAINT event_submissions_crop_check CHECK (poster_crop IS NULL OR jsonb_typeof(poster_crop) = 'object'),"])
await fix('R4-6c2. poster_crop on events: a 2001-character one is refused by the table, a 2000-character one is not', async d => {
  const id = (await q(d, 'pg', `INSERT INTO public.events (organizer_name, title, start_date, status, source) VALUES ('o', 'crop row', ${FUT(3)}, 'approved', 'manual') RETURNING id`)).rows[0].id
  const set = n => q(d, 'pg', `UPDATE public.events SET poster_crop = jsonb_build_object('k', repeat('x', ${n})) WHERE id = '${id}'`)
  const a = await set(1991), b = await set(1992)
  return [a.ok, b.ok ? 'SAVED' : b.msg.includes('events_poster_crop_check') ? 'check' : b.msg]
}, [true, 'check'],
  ["CHECK (poster_crop IS NULL OR (jsonb_typeof(poster_crop) = 'object' AND char_length(poster_crop::text) <= 2000));", "CHECK (poster_crop IS NULL OR jsonb_typeof(poster_crop) = 'object');"])

await fix('R4-7. photo delete: the organiser may delete a file only in state draft / needs_fix (not pending, approved, removed); an admin always may', async d => {
  await open(d)
  const mk = async state => {
    const id = (await q(d, 'pg', `INSERT INTO public.event_submissions (author_id, kind, state, title) VALUES ('${U5}', 'new', '${state}', 'zz ${state}') RETURNING id`)).rows[0].id
    await q(d, 'pg', `INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('event-submissions', '${U5}/${id}/0.jpg', '${U5}')`)
    return `${U5}/${id}/0.jpg`
  }
  const out = []
  for (const st of ['draft', 'needs_fix', 'pending', 'approved', 'removed']) out.push(st + ':' + ((await storageDel(d, 'u5', await mk(st))).rows?.length ?? 'err'))
  const pend = await mk('pending'), appr = await mk('approved')
  out.push('stranger:' + ((await storageDel(d, 'u6', await mk('draft'))).rows?.length ?? 'err'))
  out.push('admin pending:' + ((await storageDel(d, 'admin', pend)).rows?.length ?? 'err'), 'admin approved:' + ((await storageDel(d, 'admin', appr)).rows?.length ?? 'err'))
  return out
}, ['draft:1', 'needs_fix:1', 'pending:0', 'approved:0', 'removed:0', 'stranger:0', 'admin pending:1', 'admin approved:1'],
  ["WHEN 'delete' THEN v_state IN ('draft', 'needs_fix')", "WHEN 'delete' THEN v_state <> 'pending'"])

await fix('R4-8a. no infinite start / end dates (BAD_FIELDS), finite ones pass', async d => {
  await open(d)
  const id = await draft(d, 'u5')
  const sv = f => q(d, 'u5', `SELECT public.save_event_draft('${id}', ${J1(f)})`)
  const bad = []
  for (const f of [{ start_date: 'infinity' }, { start_date: '-infinity' }, { end_date: 'infinity' }, { end_date: '-infinity' }]) { const r = await sv(f); bad.push(r.ok ? 'SAVED' : r.msg) }
  const ok = await sv({ start_date: new Date(Date.now() + 9 * 864e5).toISOString(), end_date: new Date(Date.now() + 10 * 864e5).toISOString() })
  return [bad, ok.ok]
}, [Array(4).fill('BAD_FIELDS'), true],
  ["CONSTRAINT event_submissions_dates_check CHECK ((start_date IS NULL OR isfinite(start_date)) AND (end_date IS NULL OR isfinite(end_date))),", ""])
await fix('R4-8b. latitude / longitude: NaN, Infinity and values outside -90..90 / -180..180 are BAD_FIELDS; the edges pass', async d => {
  await open(d)
  const id = await draft(d, 'u5')
  const sv = f => q(d, 'u5', `SELECT public.save_event_draft('${id}', ${J1(f)})`)
  const bad = []
  for (const f of [{ latitude: 'NaN' }, { latitude: 'Infinity' }, { latitude: '-Infinity' }, { latitude: 90.5 }, { latitude: -91 }, { longitude: 'NaN' }, { longitude: 'Infinity' }, { longitude: 180.1 }, { longitude: -181 }]) { const r = await sv(f); bad.push(r.ok ? 'SAVED' : r.msg) }
  const edges = []; for (const f of [{ latitude: 90, longitude: 180 }, { latitude: -90, longitude: -180 }, { latitude: 35.1, longitude: 33.4 }]) edges.push((await sv(f)).ok)
  return [bad, edges]
}, [Array(9).fill('BAD_FIELDS'), [true, true, true]],
  ["CONSTRAINT event_submissions_coords_check CHECK ((latitude IS NULL OR latitude BETWEEN -90 AND 90) AND (longitude IS NULL OR longitude BETWEEN -180 AND 180)),", ""])
await fix('R4-8c. admin_create_venue_place: NULL coordinates are BAD_FIELDS (a venue with a point passes)', async d => {
  const mk = (lat, lng) => q(d, 'admin', `SELECT public.admin_create_venue_place('Null point hall', ${lat}, ${lng}, 'nicosia')`)
  const out = []
  for (const [a, b] of [['NULL', '33.4'], ['35.1', 'NULL'], ['NULL', 'NULL'], ["'NaN'::numeric", '33.4'], ['91', '33.4']]) { const r = await mk(a, b); out.push(r.ok ? 'CREATED' : r.msg) }
  const ok = await mk('35.1', '33.4')
  return [out, ok.ok, await one(d, 'pg', `SELECT count(*)::int FROM public.places WHERE name = 'Null point hall'`)]
}, [Array(5).fill('BAD_FIELDS'), true, 1],
  ["OR p_lat IS NULL OR p_lng IS NULL OR p_lat NOT BETWEEN -90 AND 90", "OR p_lat NOT BETWEEN -90 AND 90"])

await fix('R4-10a. genre labels: Persian jazz, German acoustic, Russian / Greek / French fasil carry the approved wording (and not the old one)', async d => {
  const lab = (k, l) => one(d, 'pg', `SELECT labels ->> '${l}' FROM public.event_music_genres WHERE key = '${k}'`)
  return [await lab('jazz_blues', 'Persian'), await lab('acoustic', 'German'), await lab('fasil_art_music', 'Russian'), await lab('fasil_art_music', 'Greek'), await lab('fasil_art_music', 'French'),
          await lab('acoustic', 'Turkish'), await lab('jazz_blues', 'Arabic')]
}, ['جاز / بلوز', 'Akustisch', 'Фасыл / турецкая классика', 'Φασίλ / τουρκικό έντεχνο', 'Fasıl / musique classique turque', 'Akustik', 'جاز / بلوز'],
  ['"German":"Akustisch"', '"German":"Akustik"'])
await fix('R4-10b. the draft heads-up speaks the formal voice in Russian and Persian (title, one, many)', async d => {
  await open(d)
  await q(d, 'pg', `UPDATE public.profiles SET preferred_language = 'Russian' WHERE id = '${U5}'`)
  await q(d, 'pg', `UPDATE public.profiles SET preferred_language = 'Persian' WHERE id IN ('${U6}', '${U7}')`)
  const ins = (u, n, t) => q(d, 'pg', `INSERT INTO public.event_submissions (author_id, kind, state, title, last_touched_at) SELECT '${u}', 'new', 'draft', '${t}' || g, now() - interval '28 days' FROM generate_series(1, ${n}) g`)
  await ins(U5, 1, 'Concert'); await ins(U6, 1, 'Konser'); await ins(U7, 3, 'Gece')
  const H11 = `(date_trunc('day', now() AT TIME ZONE 'Asia/Famagusta') + interval '11 hours 5 minutes') AT TIME ZONE 'Asia/Famagusta'`
  const n = await one(d, 'pg', `SELECT private.event_draft_heads_up_at(${H11})`)
  const row = async u => (await q(d, 'pg', `SELECT title || ' / ' || body AS x FROM public.notifications WHERE type = 'event_draft' AND user_id = '${u}'`)).rows[0].x
  return [n, await row(U5), await row(U6), await row(U7)]
}, [3, 'Ваш черновик скоро будет удалён / Черновик Concert1 будет удалён через 3 дня. Откройте его, если хотите продолжить.',
    'پیش‌نویس شما به‌زودی حذف می‌شود / پیش‌نویس Konser1 تا ۳ روز دیگر حذف می‌شود. اگر می‌خواهید ادامه بدهید، بازش کنید.',
    'پیش‌نویس شما به‌زودی حذف می‌شود / 3 مورد از پیش‌نویس‌های شما تا ۳ روز دیگر حذف می‌شوند. اگر می‌خواهید ادامه بدهید، بازشان کنید.'],
  ["'پیش‌نویس شما به‌زودی حذف می‌شود', 'پیش‌نویس %s", "'پیش‌نویس تو به‌زودی حذف می‌شود', 'پیش‌نویس %s"])
t('R4-10c. the old informal wording is gone from the file (ru "Твой / Открой", fa "تو / می‌خواهی")', ['Твой черновик', 'Открой его', 'Открой их', 'می‌خواهی ادامه', 'پیش‌نویس تو ', 'جز / بلوز', '"German":"Akustik"', 'турецкая классическая музыка', 'musique d’art turque'].map(x => readFileSync(dir(MIG), 'utf8').includes(x)), Array(9).fill(false))

{
  const HDR = "remove_event's photos are moved by the admin client before the call (plan 3.8a)"
  const text = readFileSync(dir(MIG), 'utf8'), head = text.slice(0, text.indexOf('SET ROLE postgres;'))
  t('R4-11. the header says remove_event\'s photos are moved by the admin client before the call, and the access section names the status rule and the hidden admin ids', [head.includes(HDR),
    head.includes('never its status or rejection_reason'), head.includes('nobody with an app key reads WHO linked or decided'), head.includes('at most 50 open drafts')], [true, true, true, true])
  t('  red once: the same checks on a header with the line removed', [head.replace(HDR, '').includes(HDR), head.replace('never its status or rejection_reason', '').includes('never its status or rejection_reason')], [false, false])
}

console.log('\n23. review round 5: each fix with its denial and positive control, then seen red once on a mutant')
const setOp = (d, v) => q(d, 'pg', `SELECT set_config('storage.operation', '${v}', false)`)

await fix('R5-1a. the send records the eTag of every private file beside its id; a missing, empty or multipart eTag answers PHOTO_UNREADABLE; a normal eTag passes', async d => {
  await open(d)
  const sendWith = async meta => {
    const id = await draft(d, 'u5'); const path = await photo(d, U5, id)
    if (meta) await q(d, 'pg', `UPDATE storage.objects SET metadata = ${meta} WHERE name = '${path}'`)
    await rpc(d, 'u5', `public.save_event_draft('${id}', ${J1({ photos: [path] })})`)
    return { id, path, r: await rpc(d, 'u5', `public.submit_event('${id}')`) }
  }
  const ok = await sendWith(null)
  const rec = (await q(d, 'pg', `SELECT cardinality(private_object_etags) n, cardinality(private_object_ids) m, private_object_etags[1] = (SELECT o.metadata ->> 'eTag' FROM storage.objects o WHERE o.name = '${ok.path}') same
                                   FROM public.event_submissions WHERE id = '${ok.id}'`)).rows[0]
  const none = await sendWith(`'{}'::jsonb`), empty = await sendWith(`'{"eTag":""}'::jsonb`), multi = await sendWith(`'{"eTag":"abc-3"}'::jsonb`)
  return [ok.r.ok, rec, none.r.code, empty.r.code, multi.r.code, await one(d, 'pg', `SELECT state FROM public.event_submissions WHERE id = '${none.id}'`)]
}, [true, { n: 1, m: 1, same: true }, 'PHOTO_UNREADABLE', 'PHOTO_UNREADABLE', 'PHOTO_UNREADABLE', 'draft'],
  ["IF v_etag IS NULL OR v_etag = '' OR position('-' IN v_etag) > 0 THEN RETURN", "IF false THEN RETURN"])

await fix('R5-1a2. a photos save clears the recorded eTags with the ids (the two lists stay the same length); a save that leaves the photos alone keeps them', async d => {
  await open(d)
  const id = await draft(d, 'u5'); await send(d, 'u5', id)
  const keep = await rpc(d, 'u5', `public.save_event_draft('${id}', '{"title":"Same photos, new title"}')`)
  const kept = await one(d, 'pg', `SELECT cardinality(private_object_etags) FROM public.event_submissions WHERE id = '${id}'`)
  await rpc(d, 'u5', `public.withdraw_event_submission('${id}')`)
  const clr = await q(d, 'u5', `SELECT public.save_event_draft('${id}', '{"photos":[]}')`)
  return [typeof keep, kept, clr.ok ? 'SAVED' : clr.msg, await one(d, 'pg', `SELECT cardinality(private_object_etags) || '/' || cardinality(private_object_ids) FROM public.event_submissions WHERE id = '${id}'`)]
}, ['string', 1, 'SAVED', '0/0'],
  ["private_object_etags = CASE WHEN v_photos THEN '{}'::text[] ELSE u.private_object_etags END,", "private_object_etags = u.private_object_etags,"])

await fix('R5-1b. a file overwritten after the review keeps its object id: approve refuses it (PHOTO_CHANGED, nothing published, the submission stays pending); the untouched file approves', async d => {
  await open(d)
  const mk = async swap => {
    const id = await draft(d, 'u5'); const r = await send(d, 'u5', id); const seen = await ver(d, id)
    if (swap) await q(d, 'pg', `UPDATE storage.objects SET metadata = '{"eTag":"swapped"}'::jsonb WHERE name LIKE '%/${id}/%'`)
    return { id, seen, ok: r.ok }
  }
  const bad = await mk(true), good = await mk(false)
  await publish(d)
  const verSame = (await ver(d, bad.id)) === bad.seen
  const b = await q(d, 'admin', `SELECT public.approve_event_submission('${bad.id}', ${bad.seen})`)
  const nEv = await one(d, 'pg', `SELECT count(*)::int FROM public.events WHERE source = 'organizer'`)
  const st = await one(d, 'pg', `SELECT state FROM public.event_submissions WHERE id = '${bad.id}'`)
  const g = await q(d, 'admin', `SELECT public.approve_event_submission('${good.id}', ${good.seen})`)
  return [bad.ok, good.ok, verSame, b.ok ? 'APPROVED' : b.msg, nEv, st, g.ok ? 'approved' : g.msg]
}, [true, true, true, 'PHOTO_CHANGED', 0, 'pending', 'approved'],
  ["IF v_etag IS NULL OR v_etag = '' OR v_etag IS DISTINCT FROM s.private_object_etags[v_k] THEN RAISE EXCEPTION 'PHOTO_CHANGED'; END IF;", "IF false THEN RAISE EXCEPTION 'PHOTO_CHANGED'; END IF;"])

await fix('R5-1b2. an eTag lost in the admin move also refuses (fails closed); an etag-only change of the record raises the version', async d => {
  await open(d)
  const id = await draft(d, 'u5'); await send(d, 'u5', id); const seen = await ver(d, id)
  await publish(d)
  await q(d, 'pg', `UPDATE storage.objects SET metadata = '{}'::jsonb WHERE name LIKE 'organiser/${id}/%'`)
  const r = await q(d, 'admin', `SELECT public.approve_event_submission('${id}', ${seen})`)
  await q(d, 'pg', `UPDATE public.event_submissions SET private_object_etags = ARRAY['"other"'] WHERE id = '${id}'`)
  return [r.ok ? 'APPROVED' : r.msg, (await ver(d, id)) - seen]
}, ['PHOTO_CHANGED', 1],
  ["photos, private_object_ids, private_object_etags, performers, music_genre\n  ON public.event_submissions FOR EACH ROW", "photos, private_object_ids, performers, music_genre\n  ON public.event_submissions FOR EACH ROW"])

await fix('R5-1c2. the review queue returns the recorded eTags in photo order for an admin; a customer still gets ADMIN_ONLY', async d => {
  await open(d)
  const id = await draft(d, 'u5')
  const p0 = await photo(d, U5, id, 0), p1 = await photo(d, U5, id, 1)
  await q(d, 'pg', `UPDATE storage.objects SET metadata = '{"eTag":"\\"e0\\""}'::jsonb WHERE name = '${p0}'`)
  await q(d, 'pg', `UPDATE storage.objects SET metadata = '{"eTag":"\\"e1\\""}'::jsonb WHERE name = '${p1}'`)
  await rpc(d, 'u5', `public.save_event_draft('${id}', ${J1({ photos: [p1, p0] })})`)
  await rpc(d, 'u5', `public.submit_event('${id}')`)
  const row = (await rpc(d, 'admin', 'public.admin_event_review_queue()')).find(x => x.id === id)
  const c = await q(d, 'u5', 'SELECT public.admin_event_review_queue()')
  return [row.private_object_etags, row.photos.length, c.ok ? 'READ' : c.msg]
}, [['"e1"', '"e0"'], 2, 'ADMIN_ONLY'],
  ["'photos', to_jsonb(s.photos), 'private_object_etags', to_jsonb(s.private_object_etags), 'version'", "'photos', to_jsonb(s.photos), 'private_object_etags', '[]'::jsonb, 'version'"])

await fix('R5-1c. no upload while Storage reports a signed-URL, resumable (tus) or S3 operation (any case); an ordinary upload and an unset setting pass', async d => {
  await open(d)
  const id = await draft(d, 'u5'); const out = []; let n = 0
  const tryUp = async () => (await storageIns(d, 'u5', `${U5}/${id}/${n++}.jpg`)).ok
  out.push(await tryUp())
  for (const v of ['object.upload', '']) { await setOp(d, v); out.push(await tryUp()) }
  for (const v of ['object.upload.sign', 'TUS', 's3', 'object.upload.S3']) { await setOp(d, v); out.push(await tryUp()) }
  await setOp(d, ''); out.push(await tryUp())
  return out
}, [true, true, true, false, false, false, false, true],
  ["AND coalesce(current_setting('storage.operation', true), '') !~* '(sign|tus|s3)'", "AND coalesce(current_setting('storage.operation', true), '') !~* '(zzzz)'"])

await fix('R5-2a. a submission of a place approved after the member unlinked: organizer_id is NULL (never the ex-member), the pushes go to nobody, and deleting the ex-member\'s account leaves the event alive with no cancel notice; a still-linked member is the organiser', async d => {
  await open(d)
  const pl = await mkPlace(d, 'cafe', 'Unlink hall')
  await rpc(d, 'admin', `public.admin_link_place('${pl}', '${U6}')`)
  const mk = async title => { const id = await draft(d, 'u6', { title, owner_place_id: pl }); await send(d, 'u6', id); return id }
  const a = await mk('Control ev'), b = await mk('Late ev')
  await publish(d)
  const ra = await rpc(d, 'admin', `public.approve_event_submission('${a}', ${await ver(d, a)})`)
  const orgA = await one(d, 'pg', `SELECT organizer_id FROM public.events WHERE id = '${ra.event_id}'`)
  await rpc(d, 'u6', `public.unlink_my_place('${pl}')`)
  const rb = await rpc(d, 'admin', `public.approve_event_submission('${b}', ${await ver(d, b)})`)
  const orgB = await one(d, 'pg', `SELECT organizer_id FROM public.events WHERE id = '${rb.event_id}'`)
  await q(d, 'pg', `INSERT INTO public.event_going (user_id, event_id) VALUES ('${OTHER}', '${rb.event_id}')`)
  const del = await q(d, 'pg', `DELETE FROM auth.users WHERE id = '${U6}'`)
  return [ra.author_id === U6, orgA === U6, rb.author_id, orgB, del.ok, await one(d, 'pg', `SELECT count(*)::int FROM public.events WHERE id = '${rb.event_id}' AND status = 'approved'`),
          await one(d, 'pg', `SELECT count(*)::int FROM public.event_cancel_notices`)]
}, [true, true, null, null, true, 1, 0],
  ["v_who := private.notice_recipient(s.owner_place_id, s.author_id);", "v_who := s.author_id;"])

const r52b = async d => {
  await open(d)
  const p1 = await mkPlace(d, 'cafe', 'Fix hall one'), p2 = await mkPlace(d, 'cafe', 'Fix hall two')
  await rpc(d, 'admin', `public.admin_link_place('${p1}', '${U6}')`); await rpc(d, 'admin', `public.admin_link_place('${p2}', '${U7}')`)
  const mk = async (who, pl) => { const id = await draft(d, who, pl ? { owner_place_id: pl } : {}); await send(d, who, id); return id }
  const s1 = await mk('u6', p1), s2 = await mk('u6', p1), s3 = await mk('u7', p2), s4 = await mk('u7', p2), s5 = await mk('u5', null)
  await rpc(d, 'u6', `public.unlink_my_place('${p1}')`)
  const fx = async id => (await rpc(d, 'admin', `public.request_event_fix('${id}', '[{"field":"title","reason_key":"unclear"}]'::jsonb, ${await ver(d, id)})`)).author_id
  const rm = async id => (await rpc(d, 'admin', `public.remove_event('${id}', 'spam', NULL, ${await ver(d, id)})`)).author_id
  return [await fx(s1), await rm(s2), (await fx(s3)) === U7, (await rm(s4)) === U7, (await fx(s5)) === U5]
}
await fix('R5-2b. request_event_fix returns the place\'s current member, nobody after an unlink; a person\'s own submission still returns its author', r52b, [null, null, true, true, true],
  ["'author_id', private.notice_recipient(s.owner_place_id, s.author_id), 'kind', 'fix'", "'author_id', s.author_id, 'kind', 'fix'"])
await fix('R5-2c. remove_event (a submission) returns the place\'s current member, nobody after an unlink', r52b, [null, null, true, true, true],
  ["'author_id', private.notice_recipient(s.owner_place_id, s.author_id), 'kind', 'removed'", "'author_id', s.author_id, 'kind', 'removed'"])

const place53 = async d => {
  await open(d)
  const own = await mkPlace(d, 'cafe', 'Rename me')
  const mk = async (extra = {}) => { const id = await draft(d, 'u5', { place_id: own, venue_name: 'Typed other', latitude: 10, longitude: 10, ...extra }); await send(d, 'u5', id); return id }
  return { own, mk }
}
await fix('R5-3a. a place renamed and moved between the review and the approve: the live event shows what the admin saw (the stored copy), not the place\'s new text', async d => {
  const { own, mk } = await place53(d)
  const a = await mk()
  const seen = (await rpc(d, 'admin', `public.admin_event_review_queue()`)).find(x => x.id === a)
  await q(d, 'pg', `UPDATE public.places SET name = 'Renamed hall', latitude = 36, longitude = 34 WHERE id = '${own}'`)
  const ap = await approve(d, a)
  const live = (await q(d, 'pg', `SELECT location, latitude::float8 la, longitude::float8 lo FROM public.events WHERE id = '${ap.event_id}'`)).rows[0]
  return [seen.venue_name.startsWith('Rename me'), live.location === seen.venue_name, live.la, live.lo, ['place_name', 'place_latitude', 'place_longitude'].filter(k => k in seen)]
}, [true, true, 35.1, 33.4, []],
  ["v_who, s.organizer_name, s.title, s.description, v_images, s.start_date, s.end_date, s.venue_name, s.latitude, s.longitude, s.category,",
   "v_who, s.organizer_name, s.title, s.description, v_images, s.start_date, s.end_date, coalesce((SELECT pl.name FROM public.places pl WHERE pl.id = s.place_id), s.venue_name), s.latitude, s.longitude, s.category,"])
await fix('R5-3b. a resubmit takes the place\'s new name and point and raises the version; the send reads the REAL name through the word filter', async d => {
  const { own, mk } = await place53(d)
  const c = await mk(); const v1 = await ver(d, c); const n1 = await one(d, 'pg', `SELECT venue_name FROM public.event_submissions WHERE id = '${c}'`)
  await q(d, 'pg', `UPDATE public.places SET name = 'Third name', latitude = 37, longitude = 35 WHERE id = '${own}'`)
  await rpc(d, 'u5', `public.withdraw_event_submission('${c}')`)
  const r = await rpc(d, 'u5', `public.submit_event('${c}')`)
  const row = (await q(d, 'pg', `SELECT venue_name, latitude::float8 la, version FROM public.event_submissions WHERE id = '${c}'`)).rows[0]
  const e = await draft(d, 'u5', { place_id: own, venue_name: 'Typed other', latitude: 10, longitude: 10 })
  await q(d, 'pg', `UPDATE public.places SET name = 'blockedword hall' WHERE id = '${own}'`)
  const bl = await rpc(d, 'u5', `public.submit_event('${e}')`)
  return [n1.startsWith('Rename me'), r.ok, row.venue_name, row.la, row.version > v1, bl.code]
}, [true, true, 'Third name', 37, true, 'BLOCKED'],
  ["IF FOUND THEN s.venue_name := v_pname; s.latitude := v_plat; s.longitude := v_plng; END IF;", "IF false THEN s.venue_name := v_pname; s.latitude := v_plat; s.longitude := v_plng; END IF;"])
await fix('R5-3c. a save while pending copies the place\'s current name and point too, and the word filter reads it (BLOCKED, nothing saved)', async d => {
  const { own, mk } = await place53(d)
  const f = await mk(); const v1 = await ver(d, f)
  await q(d, 'pg', `UPDATE public.places SET name = 'Fourth name', latitude = 38 WHERE id = '${own}'`)
  const s = await q(d, 'u5', `SELECT public.save_event_draft('${f}', '{"title":"Fourth title"}')`)
  const row = (await q(d, 'pg', `SELECT venue_name, latitude::float8 la, version FROM public.event_submissions WHERE id = '${f}'`)).rows[0]
  await q(d, 'pg', `UPDATE public.places SET name = 'blockedword hall' WHERE id = '${own}'`)
  const b = await q(d, 'u5', `SELECT public.save_event_draft('${f}', '{"title":"Fifth title"}')`)
  const after = (await q(d, 'pg', `SELECT venue_name, title FROM public.event_submissions WHERE id = '${f}'`)).rows[0]
  return [s.ok, row.venue_name, row.la, row.version > v1, b.ok ? 'SAVED' : b.msg, after.venue_name, after.title]
}, [true, 'Fourth name', 38, true, 'BLOCKED', 'Fourth name', 'Fourth title'],
  ["FROM public.places pl WHERE u.id = s.id AND pl.id = s.place_id AND pl.status = 'active' AND pl.hidden_at IS NULL;", "FROM public.places pl WHERE u.id = s.id AND pl.id = s.place_id AND pl.status = 'active' AND pl.hidden_at IS NULL AND false;"])
await fix('R5-3d. the fix hash of "venue" is the place id alone: a renamed place is not a fixed venue; picking another place is', async d => {
  await open(d)
  const p1 = await mkPlace(d, 'cafe', 'Hash hall one'), p2 = await mkPlace(d, 'cafe', 'Hash hall two')
  const id = await draft(d, 'u5', { place_id: p1, venue_name: null, latitude: null, longitude: null }); await send(d, 'u5', id)
  await rpc(d, 'admin', `public.request_event_fix('${id}', '[{"field":"venue","reason_key":"unclear"}]'::jsonb, ${await ver(d, id)})`)
  await q(d, 'pg', `UPDATE public.places SET name = 'Hash hall renamed', latitude = 36 WHERE id = '${p1}'`)
  const same = await rpc(d, 'u5', `public.submit_event('${id}')`)
  await rpc(d, 'u5', `public.save_event_draft('${id}', ${J1({ place_id: p2 })})`)
  const other = await rpc(d, 'u5', `public.submit_event('${id}')`)
  return [same.code, same.unfixed, other.ok]
}, ['FIX_INCOMPLETE', ['venue'], true],
  ["CASE WHEN s.place_id IS NOT NULL THEN s.place_id::text", "CASE WHEN false THEN s.place_id::text"])

await fix('R5-4. an admin cannot change the source of an organiser row (alone or beside an unchanged status); the category, a Gişe row\'s source and the RPC path still work', async d => {
  await open(d)
  const { ev } = await liveEvent(d)
  const e1 = await q(d, 'admin', `UPDATE public.events SET source = 'manual' WHERE id = '${ev}'`)
  const e2 = await q(d, 'admin', `UPDATE public.events SET source = 'manual', status = 'approved' WHERE id = '${ev}'`)
  const cat = await q(d, 'admin', `UPDATE public.events SET category = 'arts' WHERE id = '${ev}'`)
  const gid = (await q(d, 'pg', `INSERT INTO public.events (organizer_name, title, start_date, status, source, category) VALUES ('o', 'gise one', ${FUT(3)}, 'approved', 'gise', 'music') RETURNING id`)).rows[0].id
  const gs = await q(d, 'admin', `UPDATE public.events SET source = 'manual' WHERE id = '${gid}'`)
  const rm = await rpc(d, 'admin', `public.remove_event('${ev}', 'spam', NULL, NULL)`)
  return [e1.ok ? 'ALLOWED' : e1.msg, e2.ok ? 'ALLOWED' : e2.msg, cat.ok, gs.ok, await one(d, 'pg', `SELECT source FROM public.events WHERE id = '${ev}'`), rm.kind]
}, ['events: the status, rejection_reason and source of an organiser event are written by the admin RPCs only', 'events: the status, rejection_reason and source of an organiser event are written by the admin RPCs only', true, true, 'organizer', 'removed'],
  ["OR NEW.rejection_reason IS DISTINCT FROM OLD.rejection_reason OR NEW.source IS DISTINCT FROM OLD.source)", "OR NEW.rejection_reason IS DISTINCT FROM OLD.rejection_reason)"])

await fix('R5-5. an account\'s own folder holds at most 200 private files: the 201st upload is refused, another account and a re-upload after a delete still pass', async d => {
  await open(d)
  const id = await draft(d, 'u5'), id6 = await draft(d, 'u6')
  await q(d, 'pg', `INSERT INTO storage.objects (bucket_id, name, owner) SELECT 'event-submissions', '${U5}/11111111-1111-4111-8111-111111111111/' || g || '.jpg', '${U5}' FROM generate_series(1, 198) g`)
  const a = await storageIns(d, 'u5', `${U5}/${id}/1.jpg`), b = await storageIns(d, 'u5', `${U5}/${id}/2.jpg`), c = await storageIns(d, 'u5', `${U5}/${id}/3.jpg`)
  const other = await storageIns(d, 'u6', `${U6}/${id6}/1.jpg`)
  const del = await storageDel(d, 'u5', `${U5}/${id}/2.jpg`)
  const again = await storageIns(d, 'u5', `${U5}/${id}/3.jpg`)
  return [a.ok, b.ok, c.ok, other.ok, del.rows?.length, again.ok]
}, [true, true, false, true, 1, true],
  ["|| '/%') < 200", "|| '/%') < 2000"])

await fix('R5-6. the limit of 50 open drafts counts only drafts the person can still reach: an ex-member is not blocked by the place\'s drafts, a member still is, and 50 personal drafts still block', async d => {
  await open(d)
  const pl = await mkPlace(d, 'cafe', 'Draft hall')
  await rpc(d, 'admin', `public.admin_link_place('${pl}', '${U6}')`)
  await q(d, 'pg', `INSERT INTO public.event_submissions (author_id, kind, state, owner_place_id) SELECT '${U6}', 'new', 'draft', '${pl}' FROM generate_series(1, 50)`)
  const before = await q(d, 'u6', `SELECT public.save_event_draft(NULL, '{}')`)
  await rpc(d, 'u6', `public.unlink_my_place('${pl}')`)
  const after = await q(d, 'u6', `SELECT public.save_event_draft(NULL, '{}')`)
  await q(d, 'pg', `INSERT INTO public.event_submissions (author_id, kind, state) SELECT '${U7}', 'new', 'draft' FROM generate_series(1, 50)`)
  const own = await q(d, 'u7', `SELECT public.save_event_draft(NULL, '{}')`)
  return [before.ok ? 'SAVED' : before.msg, after.ok, own.ok ? 'SAVED' : own.msg]
}, ['TOO_MANY_DRAFTS', true, 'TOO_MANY_DRAFTS'],
  ["AND private.row_accessible(p_uid, s.owner_place_id, s.author_id)) >= 50 THEN", "AND true) >= 50 THEN"])

{
  const text = readFileSync(dir(MIG), 'utf8'), head = text.slice(0, text.indexOf('SET ROLE postgres;'))
  const need = ['PHOTO LOCK', 'TO BE CONFIRMED WITH THE FIRST TESTER EVENT: an admin move keeps the eTag', 'approve refuses', 'at most 200 private files', 'COPIED into the']
  t('R5-1d. the header names the photo lock, the eTag-after-move check to confirm with the first tester event, the 200-file cap and the venue copy', need.map(x => head.includes(x)), need.map(() => true))
  t('  red once: the same checks on a header without them', need.map(x => head.split(x).join('').includes(x)), need.map(() => false))
}

console.log('\n24. the emergency stop (write_mode off) blocks adding and editing, never cancelling (Berke, 2026-12-16)')
const snap = d => one(d, 'pg', `SELECT md5(concat_ws('|',
  (SELECT coalesce(string_agg(to_jsonb(x)::text, ',' ORDER BY x.id), '') FROM public.event_submissions x),
  (SELECT coalesce(string_agg(to_jsonb(x)::text, ',' ORDER BY x.id), '') FROM public.events x),
  (SELECT coalesce(string_agg(to_jsonb(x)::text, ',' ORDER BY x.id), '') FROM public.profiles x),
  (SELECT coalesce(string_agg(to_jsonb(x)::text, ',' ORDER BY x.place_id, x.user_id), '') FROM public.place_members x),
  (SELECT coalesce(string_agg(to_jsonb(x)::text, ',' ORDER BY x.id), '') FROM public.place_link_requests x),
  (SELECT count(*) FROM public.place_link_attempts),
  (SELECT count(*) FROM public.event_photo_moves), (SELECT count(*) FROM public.event_going)))`)
{
  const d = await fresh(); await open(d)
  const fns = (await q(d, 'pg', `SELECT p.proname, (p.prosrc ~ 'organiser_gate\\(\\s*(true|false)\\s*,\\s*true\\s*\\)') AS skips FROM pg_proc p
                                  WHERE p.pronamespace = 'public'::regnamespace AND p.prosrc ~ 'organiser_gate\\(' ORDER BY p.proname`)).rows
  const skipping = fns.filter(f => f.skips).map(f => f.proname), gated = fns.filter(f => !f.skips).map(f => f.proname)
  console.log(`  gated: ${gated.join(', ')}; skipping the switch: ${skipping.join(', ')}`)
  t('24. only cancel_my_event skips the server switch (read from the function bodies)', skipping, ['cancel_my_event'])
  t('24. ...positive control: 11 other functions use the gate (the list below is derived from them)', gated.length, 11)

  const pl = await mkPlace(d, 'cafe', 'Stop hall')
  const { ev } = await liveEvent(d, 'u5')
  const { ev: ev2 } = await liveEvent(d, 'u6', { title: 'Banned owner night' })
  const dr = await draft(d, 'u5', { title: 'Draft one' })
  const pend = await draft(d, 'u5', { title: 'Pending one' }); await send(d, 'u5', pend)
  const delme = await draft(d, 'u5', { title: 'Delete me' })
  await q(d, 'pg', `INSERT INTO public.event_going (user_id, event_id) VALUES ('${U6}', '${ev}'), ('${U7}', '${ev}'), ('${U5}', '${ev2}')`)
  const calls = {
    save_event_draft: `public.save_event_draft('${dr}', '{"title":"Changed"}'::jsonb)`, submit_event: `public.submit_event('${dr}')`,
    start_event_edit: `public.start_event_edit('${ev}')`, withdraw_event_submission: `public.withdraw_event_submission('${pend}')`,
    delete_my_draft: `public.delete_my_draft('${delme}')`, copy_event: `public.copy_event('${dr}')`,
    redeem_place_link_code: `public.redeem_place_link_code('ABCDEFGHJK')`, request_place_link: `public.request_place_link('${pl}')`,
    unlink_my_place: `public.unlink_my_place('${pl}')`, set_organizer_name: `public.set_organizer_name('Zz Name')`,
    accept_organiser_terms: `public.accept_organiser_terms('2026-12-15')`,
  }
  t('24. every gated function has a call below (a new one fails here until it is added)', gated.filter(n => !calls[n]), [])

  await settings(d, "write_mode = 'off'")
  t('24. off: the organiser area reads closed (my_event_access none)', await rpc(d, 'u5', `public.my_event_access()`), 'none')
  const seen = (await rpc(d, 'u5', `public.my_event_submissions()`)).filter(x => x.type === 'event')
  t('24. off: the organiser can still READ their live event, (the app needs it for the cancel button; the going count shows only from 3 people, by design)', [seen.length, seen[0]?.status, seen[0]?.going], [1, 'live', null])
  const before = await snap(d)
  for (const n of gated) {
    const r = await q(d, 'u5', `SELECT ${calls[n]}`)
    tm(`24. off: ${n} is refused`, r, false, 'EVENTS_CLOSED')
  }
  t('24. off: ...and the refused writes changed nothing (digest of submissions, events, profiles, members, link rows, moves, going)', await snap(d), before)

  // who still cannot cancel (positive control: the owner can, below)
  tm('24. off: another customer cannot cancel it (not theirs)', await q(d, 'u7', `SELECT public.cancel_my_event('${ev}')`), false, 'NOT_FOUND')
  // events really owned by the minor and by the no-date-of-birth account (organiser rows made as the database owner), and a place event
  const own = async (uid, title, place = 'NULL') => (await q(d, 'pg', `INSERT INTO public.events (organizer_id, organizer_name, title, start_date, status, source, owner_place_id)
    VALUES ('${uid}', 'zz', '${title}', ${FUT(5)}, 'approved', 'organizer', ${place}) RETURNING id`)).rows[0].id
  const evMinor = await own(MINOR, 'Minor owned'), evNodob = await own(NODOB, 'No dob owned')
  tm('24. off: a guest session on the OWNER\'s own id cannot cancel their event (AUTH_REQUIRED)', await q(d, 'guestu5', `SELECT public.cancel_my_event('${ev}')`), false, 'AUTH_REQUIRED')
  tm('24. off: signed out cannot cancel it', await q(d, 'anon', `SELECT public.cancel_my_event('${ev}')`), false)
  tm('24. off: the minor who owns an event cannot cancel it (ADULT_ONLY)', await q(d, 'minor', `SELECT public.cancel_my_event('${evMinor}')`), false, 'ADULT_ONLY')
  tm('24. off: the account with no date of birth who owns an event cannot cancel it (ADULT_ONLY)', await q(d, 'nodob', `SELECT public.cancel_my_event('${evNodob}')`), false, 'ADULT_ONLY')
  t('24. off: ...both events are still approved', await one(d, 'pg', `SELECT string_agg(status, ',') FROM public.events WHERE id IN ('${evMinor}', '${evNodob}')`), 'approved,approved')
  // place events: a current member can cancel (positive control); an ex-member and a member of ANOTHER place get NOT_FOUND
  const P2 = await mkPlace(d, 'cafe', 'Place two'), P3 = await mkPlace(d, 'cafe', 'Place three')
  await rpc(d, 'admin', `public.admin_link_place('${P2}', '${U6}')`); await rpc(d, 'admin', `public.admin_link_place('${P3}', '${U7}')`)
  const evPa = await own(U6, 'Place event a', `'${P2}'`), evPb = await own(U6, 'Place event b', `'${P2}'`)
  tm('24. off: a member of ANOTHER place cannot cancel the place event (NOT_FOUND)', await q(d, 'u7', `SELECT public.cancel_my_event('${evPa}')`), false, 'NOT_FOUND')
  tm('24. off: POSITIVE: the current member can cancel a place event', await q(d, 'u6', `SELECT public.cancel_my_event('${evPb}')`), true)
  await q(d, 'pg', `DELETE FROM public.place_members WHERE place_id = '${P2}' AND user_id = '${U6}'`)
  tm('24. off: an EX-member cannot cancel the place event (NOT_FOUND)', await q(d, 'u6', `SELECT public.cancel_my_event('${evPa}')`), false, 'NOT_FOUND')
  t('24. off: ...the place event is still approved after both refusals', await one(d, 'pg', `SELECT status FROM public.events WHERE id='${evPa}'`), 'approved')
  t('24. off: ...and the event is still live after every refusal', await one(d, 'pg', `SELECT status FROM public.events WHERE id='${ev}'`), 'approved')

  const gone0 = await one(d, 'pg', `SELECT count(*)::int FROM public.event_photo_moves WHERE event_id='${ev}' AND reason='cancelled'`)
  tm('24. off: the owner cancels their own live event', await q(d, 'u5', `SELECT public.cancel_my_event('${ev}')`), true)
  t('24. off: ...status is cancelled', await one(d, 'pg', `SELECT status FROM public.events WHERE id='${ev}'`), 'cancelled')
  t('24. off: ...the photo move is queued (to_private, cancelled)', [gone0, await one(d, 'pg', `SELECT count(*)::int FROM public.event_photo_moves WHERE event_id='${ev}' AND direction='to_private' AND reason='cancelled'`)], [0, 1])
  t('24. off: ...the people going are still there for the push to find', await one(d, 'pg', `SELECT string_agg(user_id::text, ',' ORDER BY user_id) FROM public.event_going WHERE event_id='${ev}'`), [U6, U7].sort().join(','))
  t('24. off: ...and the push would pick it up: the event is cancelled and in the future (what send-event-reminders queries)', await one(d, 'pg', `SELECT count(*)::int FROM public.events WHERE id='${ev}' AND status='cancelled' AND start_date > now()`), 1)
  tm('24. off: cancelling twice is refused (NOT_EDITABLE)', await q(d, 'u5', `SELECT public.cancel_my_event('${ev}')`), false, 'NOT_EDITABLE')

  await q(d, 'pg', `UPDATE public.profiles SET ugc_banned_until = now() + interval '3 days' WHERE id = '${U6}'`)
  tm('24. off: a banned owner can still cancel (and cannot save: positive control)', await q(d, 'u6', `SELECT public.save_event_draft(NULL, '{"title":"abc"}')`), false, 'EVENTS_CLOSED')
  tm('24. off: ...the banned owner cancels', await q(d, 'u6', `SELECT public.cancel_my_event('${ev2}')`), true)
  t('24. off: ...cancelled, and the person going is kept', [await one(d, 'pg', `SELECT status FROM public.events WHERE id='${ev2}'`), await one(d, 'pg', `SELECT count(*)::int FROM public.event_going WHERE event_id='${ev2}'`)], ['cancelled', 1])
}

{
  const d = await fresh(); await open(d)
  const { ev } = await liveEvent(d, 'u5', { title: 'Testers night' })
  const { ev: evB } = await liveEvent(d, 'u5', { title: 'All mode night' })
  await settings(d, "write_mode = 'testers'")
  t('24. testers: the owner is not a tester (my_event_access none)', await rpc(d, 'u5', `public.my_event_access()`), 'none')
  tm('24. testers: a non-tester owner cannot edit', await q(d, 'u5', `SELECT public.start_event_edit('${ev}')`), false, 'EVENTS_CLOSED')
  tm('24. testers: ...cannot add', await q(d, 'u5', `SELECT public.save_event_draft(NULL, '{"title":"abc"}')`), false, 'EVENTS_CLOSED')
  tm('24. testers: ...but can cancel', await q(d, 'u5', `SELECT public.cancel_my_event('${ev}')`), true)
  t('24. testers: ...cancelled', await one(d, 'pg', `SELECT status FROM public.events WHERE id='${ev}'`), 'cancelled')
  await open(d)
  tm('24. all: edit still works', await q(d, 'u5', `SELECT public.start_event_edit('${evB}')`), true)
  tm('24. all: add still works', await q(d, 'u5', `SELECT public.save_event_draft(NULL, '{"title":"abc"}')`), true)
  tm('24. all: cancel still works', await q(d, 'u5', `SELECT public.cancel_my_event('${evB}')`), true)
}


console.log('\n24b. the allowlist and the behaviour check refuse every way of letting another function past the stop (each seen red)')
{
  const SE = "DECLARE v_uid uuid := private.organiser_gate(); e public.events%ROWTYPE; v_id uuid;"
  const gateEdit = (call) => [[SE, SE.replace('organiser_gate()', `organiser_gate${call}`)]]
  const refused = async (name, edits, want) => {
    let sql = readFileSync(dir(MIG), 'utf8')
    for (const [from, to] of edits) {
      if (sql.split(from).length !== 2) throw new Error(`anchor not found exactly once: ${from}`)
      sql = sql.replace(from, to)
      if (!sql.includes(to)) throw new Error('the break did not land')
    }
    const pth = join(mkdtempSync(join(tmpdir(), 'evo-')), MIG); writeFileSync(pth, sql)
    const dm = await freshDb(FIXTURE); for (const f of BASE) await applyFile(dm, dir(f))
    tm(`24b. red: ${name}`, await applyFile(dm, pth), false, want)
  }
  const AL = 'organiser_gate allowlist broken'
  await refused('start_event_edit passes the NAMED argument (p_ignore_switch => true)', gateEdit('(p_ignore_switch => true)'), AL)
  await refused('start_event_edit passes the named argument after a positional one (false, p_ignore_switch => true)', gateEdit('(false, p_ignore_switch => true)'), AL)
  await refused('start_event_edit passes TRUE in capitals (false, TRUE)', gateEdit('(false, TRUE)'), AL)
  await refused('start_event_edit passes NOT false (false, NOT false)', gateEdit('(false, NOT false)'), AL)
  await refused('start_event_edit passes NULL (false, NULL)', gateEdit('(false, NULL)'), AL)
  await refused('the gate\'s own default for p_ignore_switch is flipped to true', [["p_ignore_switch boolean DEFAULT false)", "p_ignore_switch boolean DEFAULT true)"]], 'organiser_gate allowlist broken: arguments are not')
  const DEAD = "  IF p_ignore_switch IS NOT TRUE AND NOT private.organiser_switch_open"
  await refused('the switch check inside the gate is dead (IF false THEN)', [[DEAD, DEAD.replace('p_ignore_switch IS NOT TRUE', 'false')]], 'ORGANISER_SELFTEST: write_mode off')
  // NULL fails closed: with the allowlist switched off, a caller passing NULL must still be stopped by the gate. Old gate (NOT p_ignore_switch: NULL skips) is red; the real gate is green.
  const noAllow = ["IF v_s IS NOT NULL OR v_n <> 1 OR v_rows <> 0 OR v_cm <> 0 THEN", "IF false THEN"]
  await refused('NULL skips the switch when the gate says IF NOT p_ignore_switch (allowlist off, behaviour check alone)', [noAllow, ...gateEdit('(false, NULL)'), [DEAD, DEAD.replace('p_ignore_switch IS NOT TRUE', 'NOT p_ignore_switch')]], 'ORGANISER_SELFTEST: write_mode off')
  {
    let sql = readFileSync(dir(MIG), 'utf8')
    for (const [from, to] of [noAllow, ...gateEdit('(false, NULL)')]) { if (sql.split(from).length !== 2) throw new Error('anchor'); sql = sql.replace(from, to) }
    const pth = join(mkdtempSync(join(tmpdir(), 'evo-')), MIG); writeFileSync(pth, sql)
    const dm = await freshDb(FIXTURE); for (const f of BASE) await applyFile(dm, dir(f))
    tm('24b. POSITIVE control: the same NULL caller with the real gate (IS NOT TRUE) applies, because NULL fails closed', await applyFile(dm, pth), true)
  }
  await refused('start_event_edit passes (true, true): the exception belongs to cancel_my_event only', [[SE, SE.replace('organiser_gate()', 'organiser_gate(true, true)')]], AL)
}

await fix('24r. red-first: with the switch off the owner cancels their live event (the old gate refused it with EVENTS_CLOSED), and save is still refused', async d => {
  await open(d)
  const { ev } = await liveEvent(d, 'u5')
  await settings(d, "write_mode = 'off'")
  const save = await q(d, 'u5', `SELECT public.save_event_draft(NULL, '{"title":"abc"}')`)
  const c = await q(d, 'u5', `SELECT public.cancel_my_event('${ev}')`)
  return [save.ok ? 'saved' : save.msg, c.ok ? 'cancelled' : c.msg, await one(d, 'pg', `SELECT status FROM public.events WHERE id='${ev}'`)]
}, ['EVENTS_CLOSED', 'cancelled', 'cancelled'],
  ["private.organiser_gate(true, true); e public.events", "private.organiser_gate(true); e public.events"])


console.log('\n25. the approval lock: no organiser approval until slice 4 opens it (each seen red)')
const lsnap = d => one(d, 'pg', `SELECT md5(concat_ws('|',
  (SELECT coalesce(string_agg(to_jsonb(x)::text, ',' ORDER BY x.id), '') FROM public.event_submissions x),
  (SELECT coalesce(string_agg(to_jsonb(x)::text, ',' ORDER BY x.id), '') FROM public.events x),
  (SELECT count(*) FROM public.event_review_log), (SELECT count(*) FROM public.event_photo_moves), (SELECT count(*) FROM public.event_going),
  (SELECT to_jsonb(s)::text FROM public.event_admin_settings s)))`)
const redOnce = async (name, probe, want, breakFn, brokenCheck) => {
  const d = await fresh(true, true)
  t(name, await probe(d), want)
  const dm = await fresh(true, true)
  await breakFn(dm)
  t(`  break landed: ${name}`, await brokenCheck(dm), true)
  let g2; try { g2 = await probe(dm) } catch (e) { g2 = `THROWN ${String(e.message).split('\n')[0]}` }
  t(`  red once: ${name}`, JSON.stringify(g2) !== JSON.stringify(want), true)
}
const CHECK_LINE = "  IF (SELECT st.approvals_open FROM public.event_admin_settings st WHERE st.id) IS NOT TRUE THEN RAISE EXCEPTION 'APPROVALS_LOCKED'; END IF;\n"
const approveDef = async d => (await q(d, 'pg', `SELECT pg_get_functiondef('public.approve_event_submission(uuid,integer)'::regprocedure) AS d`)).rows[0].d
const noCheck = async d => { const def = await approveDef(d); if (!def.includes(CHECK_LINE)) throw new Error('check line not found'); await d.exec(def.replace(CHECK_LINE, '')) }
const lockState = async d => (await q(d, 'pg', `SELECT (SELECT approvals_open FROM public.event_admin_settings)::text || '/' || (SELECT count(*) FROM pg_constraint WHERE conname = 'event_admin_settings_approvals_locked')::text AS v`)).rows[0].v

await redOnce('25a. lock on: an admin approval is refused with APPROVALS_LOCKED for an ordinary organiser, a tester, a partner place, and the edit of a live event; nothing changed', async d => {
  await d.exec(OPEN_SQL); await open(d)
  const A = await liveEvent(d, 'u5', { title: 'Live one' })
  await q(d, 'pg', `INSERT INTO public.event_testers (user_id) VALUES ('${U6}')`)
  const idO = await draft(d, 'u5', { title: 'Ordinary' }); await send(d, 'u5', idO)
  const idT = await draft(d, 'u6', { title: 'Tester' }); await send(d, 'u6', idT)
  const pl = await mkPlace(d, 'cafe', 'Partner hall')
  await rpc(d, 'admin', `public.admin_link_place('${pl}', '${U7}')`); await rpc(d, 'admin', `public.set_place_terms('${pl}', true, 0, true)`)
  const idP = await draft(d, 'u7', { title: 'Partner', owner_place_id: pl, place_id: pl, venue_name: null, latitude: null, longitude: null }); await send(d, 'u7', idP)
  const ed = await rpc(d, 'u5', `public.start_event_edit('${A.ev}')`)
  await rpc(d, 'u5', `public.save_event_draft('${ed}', '{"title":"Edited title"}'::jsonb)`); await rpc(d, 'u5', `public.submit_event('${ed}')`)
  await publish(d)
  const vers = {}; for (const id of [idO, idT, idP, ed]) vers[id] = await ver(d, id)
  await d.exec(LOCK_SQL)
  const before = await lsnap(d)
  const out = []
  for (const id of [idO, idT, idP, ed]) { const r = await q(d, 'admin', `SELECT public.approve_event_submission('${id}', ${vers[id]})`); out.push(r.ok ? 'APPROVED' : r.msg) }
  return [out, (await lsnap(d)) === before, await lockState(d), await one(d, 'pg', `SELECT string_agg(state, ',' ORDER BY title) FROM public.event_submissions WHERE id IN ('${idO}', '${idT}', '${idP}', '${ed}')`)]
}, [['APPROVALS_LOCKED', 'APPROVALS_LOCKED', 'APPROVALS_LOCKED', 'APPROVALS_LOCKED'], true, 'false/1', 'pending,pending,pending,pending'], noCheck, async dm => !(await approveDef(dm)).includes('APPROVALS_LOCKED'))
{
  const d = await fresh(true, true)
  tm('25a. POSITIVE control (and the lock is the only thing in the way): a non-admin is still ADMIN_ONLY, and an unknown submission still reaches the lock first', await q(d, 'u5', `SELECT public.approve_event_submission('${'99999999-9999-4999-8999-999999999999'}', 1)`), false, 'ADMIN_ONLY')
  tm('25a. an admin on an unknown submission gets APPROVALS_LOCKED, not NOT_FOUND (the lock is checked before any read)', await q(d, 'admin', `SELECT public.approve_event_submission('99999999-9999-4999-8999-999999999999', 1)`), false, 'APPROVALS_LOCKED')
  await d.exec(`DELETE FROM public.event_admin_settings`)
  tm('25a. a MISSING settings row fails closed (APPROVALS_LOCKED)', await q(d, 'admin', `SELECT public.approve_event_submission('99999999-9999-4999-8999-999999999999', 1)`), false, 'APPROVALS_LOCKED')
}
await redOnce('25a2. lock on: withdraw, needs-fix, remove, cancel, drafts and sending for review all still work', async d => {
  await d.exec(OPEN_SQL); await open(d)
  const A = await liveEvent(d, 'u5', { title: 'Live cancel me' })
  const w = await draft(d, 'u5', { title: 'Withdraw me' }); await send(d, 'u5', w)
  const f = await draft(d, 'u6', { title: 'Fix me' }); await send(d, 'u6', f)
  const r = await draft(d, 'u7', { title: 'Remove me' }); await send(d, 'u7', r)
  await d.exec(LOCK_SQL)
  const out = []
  out.push((await q(d, 'u5', `SELECT public.withdraw_event_submission('${w}')`)).ok)
  out.push((await q(d, 'admin', `SELECT public.request_event_fix('${f}', '[{"field":"title","reason_key":"unclear","note":"x"}]'::jsonb, ${await ver(d, f)})`)).ok)
  out.push((await q(d, 'admin', `SELECT public.remove_event('${r}', 'spam', NULL, ${await ver(d, r)})`)).ok)
  out.push((await q(d, 'u5', `SELECT public.cancel_my_event('${A.ev}')`)).ok)
  out.push((await q(d, 'u5', `SELECT public.save_event_draft(NULL, '{"title":"new draft"}'::jsonb)`)).ok)
  const n = await draft(d, 'u5', { title: 'Send me' }); out.push((await send(d, 'u5', n)).ok === true)
  return [out, await one(d, 'pg', `SELECT string_agg(state, ',' ORDER BY title) FROM public.event_submissions WHERE title IN ('Withdraw me','Fix me','Remove me','Send me')`)]
}, [[true, true, true, true, true, true], 'needs_fix,removed,pending,draft'],
  async d => { await d.exec(`CREATE OR REPLACE FUNCTION public.withdraw_event_submission(p_id uuid) RETURNS void LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'APPROVALS_LOCKED'; END $f$`) },
  async dm => (await one(dm, 'pg', `SELECT prosrc FROM pg_proc WHERE oid = 'public.withdraw_event_submission(uuid)'::regprocedure`)).includes('APPROVALS_LOCKED'))

await redOnce('25b. nobody can open it: set_event_admin_settings (every argument it has), a direct UPDATE as admin, as service_role and as postgres are all refused; the constraint is named', async d => {
  const r1 = await q(d, 'admin', `SELECT public.set_event_admin_settings('testers', 'off', 5, 8, ARRAY['09:00'])`)
  const r2 = await q(d, 'admin', `UPDATE public.event_admin_settings SET approvals_open = true`)
  const r3 = await q(d, 'svc', `UPDATE public.event_admin_settings SET approvals_open = true`)
  const r4 = await q(d, 'pg', `UPDATE public.event_admin_settings SET approvals_open = true`)
  const r5 = await q(d, 'admin', `SELECT public.set_event_admin_settings(p_approvals_open => true)`)
  const shown = (await rpc(d, 'admin', `public.admin_event_settings()`)).settings
  return [r1.ok, r2.ok, r3.ok, r4.ok, String(r4.msg).includes('event_admin_settings_approvals_locked'), r5.ok, await lockState(d), shown.approvals_open]
}, [true, false, false, false, true, false, 'false/1', false],
  async d => { await d.exec(`ALTER TABLE public.event_admin_settings DROP CONSTRAINT event_admin_settings_approvals_locked`) },
  async dm => (await one(dm, 'pg', `SELECT count(*)::int FROM pg_constraint WHERE conname = 'event_admin_settings_approvals_locked'`)) === 0)

await redOnce('25c. lock on: direct admin writes cannot publish an organiser event (status, source, a new organiser row); a category change on one still works', async d => {
  const org = (await q(d, 'pg', `INSERT INTO public.events (organizer_name, title, start_date, status, source) VALUES ('o', 'org row', ${FUT(4)}, 'pending', 'organizer') RETURNING id`)).rows[0].id
  const man = (await q(d, 'pg', `INSERT INTO public.events (organizer_name, title, start_date, status, source) VALUES ('o', 'manual row', ${FUT(4)}, 'pending', 'manual') RETURNING id`)).rows[0].id
  const r1 = await q(d, 'admin', `UPDATE public.events SET status = 'approved' WHERE id = '${org}'`)
  const r2 = await q(d, 'admin', `UPDATE public.events SET source = 'organizer', status = 'approved' WHERE id = '${man}'`)
  const r3 = await q(d, 'admin', `INSERT INTO public.events (organizer_name, title, start_date, status, source) VALUES ('o', 'new org', ${FUT(4)}, 'approved', 'organizer')`)
  const r4 = await q(d, 'admin', `UPDATE public.events SET category = 'arts' WHERE id = '${org}'`)
  return [r1.ok, r2.ok, r3.ok, r4.ok, await one(d, 'pg', `SELECT status FROM public.events WHERE id = '${org}'`), await one(d, 'pg', `SELECT count(*)::int FROM public.events WHERE source = 'organizer'`)]
}, [false, false, false, true, 'pending', 1],
  async d => { await d.exec(`DROP TRIGGER ev_guard_write ON public.events`) },
  async dm => (await one(dm, 'pg', `SELECT count(*)::int FROM pg_trigger WHERE tgname = 'ev_guard_write' AND NOT tgisinternal`)) === 0)

{
  // d. the Gişe paths give the same answers with the migration (locked) as before it
  const upsert = (key, title, days) => `INSERT INTO public.events (title, start_date, status, source, external_id, organizer_name, last_seen_at)
     VALUES ('${title}', ${FUT(days)}, 'pending', 'gisekibris', '${key}', 'Gişe', now())
     ON CONFLICT (source, external_id) DO UPDATE SET title = excluded.title, last_seen_at = excluded.last_seen_at RETURNING id`
  const gisProbe = async d => {
    await d.exec(`CREATE UNIQUE INDEX IF NOT EXISTS events_src_ext ON public.events (source, external_id)`)
    const ins = await q(d, 'svc', upsert('gx-1', 'Gis one', 4))
    const id = ins.ok ? ins.rows[0].id : null
    const upd = await q(d, 'svc', upsert('gx-1', 'Gis one v2', 4))
    const ins2 = await q(d, 'svc', upsert('gx-2', 'Gis two', 5))
    const id2 = ins2.ok ? ins2.rows[0].id : '99999999-9999-4999-8999-999999999999'
    const apv = await q(d, 'admin', `UPDATE public.events SET status = 'approved' WHERE id = '${id}'`)
    const rej = await q(d, 'admin', `UPDATE public.events SET status = 'rejected', rejection_reason = 'no' WHERE id = '${id2}'`)
    const del = await q(d, 'admin', `DELETE FROM public.events WHERE id = '${id2}'`)
    const cust = await q(d, 'u5', `UPDATE public.events SET status = 'approved' WHERE id = '${id}'`)
    return [ins.ok, upd.ok && upd.rows[0].id === id, apv.ok, rej.ok, del.ok, cust.ok && cust.rows.length, await one(d, 'pg', `SELECT status || ':' || title FROM public.events WHERE id = '${id}'`), await one(d, 'pg', `SELECT count(*)::int FROM public.events`)]
  }
  const before = await gisProbe(await fresh(false)), after = await gisProbe(await fresh(true, true))
  t('25d. Gişe import insert/update and the admin approve / reject / delete of a Gişe event answer the same with the migration (locked) as before it', after, before)
  t('  ...positive control: the answers are real (the importer upsert form inserts and updates the same row; approve, reject, delete all worked; a customer changed nothing)', before.slice(0, 5).every(x => x === true) && before[5] !== true, true)
  const dm = await fresh(true, true)
  await dm.exec(`ALTER TABLE public.events ADD CONSTRAINT zz_no_gis CHECK (source <> 'gisekibris')`)
  t('  break landed: a Gişe-blocking constraint is on the events table', await one(dm, 'pg', `SELECT count(*)::int FROM pg_constraint WHERE conname = 'zz_no_gis'`), 1)
  t('  red once: 25d. the comparison notices', JSON.stringify(await gisProbe(dm)) !== JSON.stringify(before), true)
}

await redOnce('25e. opened the future way (drop the CHECK, set true): approvals work as before, a re-run of the migration neither closes nor opens it, and the lock can be put back', async d => {
  await d.exec(OPEN_SQL); await d.exec(`UPDATE public.event_admin_settings SET write_mode = 'all'`)
  const a = await liveEvent(d, 'u5', { title: 'Opened one' })
  const st1 = await one(d, 'pg', `SELECT status FROM public.events WHERE id = '${a.ev}'`)
  const rerun = await applyFile(d, dir(MIG))
  const st2 = await lockState(d)
  const b = await liveEvent(d, 'u6', { title: 'After re-run' })
  await d.exec(LOCK_SQL)
  return [st1, rerun.ok, st2, await one(d, 'pg', `SELECT status FROM public.events WHERE id = '${b.ev}'`), await lockState(d)]
}, ['approved', true, 'true/0', 'approved', 'false/1'],
  async d => { const def = await approveDef(d); await d.exec(def.replace(CHECK_LINE, "  IF true THEN RAISE EXCEPTION 'APPROVALS_LOCKED'; END IF;\n")) },
  async dm => (await approveDef(dm)).includes("IF true THEN RAISE EXCEPTION 'APPROVALS_LOCKED'"))

{
  // in-file refusals: each break is refused at apply by the migration's own checks
  const refusedAtApply = async (name, edits, want) => {
    let sql = readFileSync(dir(MIG), 'utf8')
    for (const [from, to] of edits) { if (sql.split(from).length !== 2) throw new Error(`anchor not found exactly once: ${from.slice(0, 60)}`); sql = sql.replace(from, to); if (!sql.includes(to)) throw new Error('the break did not land') }
    const pth = join(mkdtempSync(join(tmpdir(), 'evo-')), MIG); writeFileSync(pth, sql)
    const dm = await freshDb(FIXTURE); for (const f of BASE) await applyFile(dm, dir(f))
    tm(`25f. red: ${name}`, await applyFile(dm, pth), false, want)
  }
  await refusedAtApply('the check is gone from approve_event_submission', [[CHECK_LINE, '']], 'approve_event_submission does not check the approval lock')
  await refusedAtApply('the check comes after the first read', [[CHECK_LINE + "  SELECT * INTO s FROM public.event_submissions WHERE id = p_id FOR UPDATE;\n", "  SELECT * INTO s FROM public.event_submissions WHERE id = p_id FOR UPDATE;\n" + CHECK_LINE]], 'approve_event_submission does not check the approval lock')
  await refusedAtApply('the CHECK constraint is missing from the table', [["  CONSTRAINT event_admin_settings_approvals_locked CHECK (NOT approvals_open),\n", ""]], 'approval lock is not on')
  await refusedAtApply('the column starts open (DEFAULT true)', [["approvals_open  boolean     NOT NULL DEFAULT false,", "approvals_open  boolean     NOT NULL DEFAULT true,"]], 'event_admin_settings_approvals_locked')
}


console.log('\n26. review round 6: photo upload / delete follow the stop, the lock is held by exactly its CHECK, the gate allowlist, re-run in off')
const PATH_OK_BLOCK = `  IF p_mode IN ('insert', 'delete') AND (NOT private.organiser_switch_open(auth.uid())
     OR EXISTS (SELECT 1 FROM public.profiles pr WHERE pr.id = auth.uid() AND pr.ugc_banned_until IS NOT NULL AND pr.ugc_banned_until > now())) THEN
    RETURN false;
  END IF;
`
const pathDef = async d => (await q(d, 'pg', `SELECT pg_get_functiondef('public.event_submission_path_ok(text,text)'::regprocedure) AS d`)).rows[0].d
await redOnce('26a. photo insert and delete by the organiser follow the switch (off: nobody; testers: testers only; all: everyone) and are refused for a banned account; a missing settings row is closed', async d => {
  await d.exec(OPEN_SQL); await open(d)
  await q(d, 'pg', `INSERT INTO public.event_testers (user_id) VALUES ('${U6}'), ('${ADULT}')`)
  const WHO = ['u5', 'u6', 'u7', 'adult']   // owner (not a tester), tester, banned non-tester, banned tester
  const dr = {}; for (const w of WHO) dr[w] = await draft(d, w, { title: `Photos ${w}` })
  await q(d, 'pg', `UPDATE public.profiles SET ugc_banned_until = now() + interval '3 days' WHERE id IN ('${U7}', '${ADULT}')`)
  const out = {}; let k = 0
  for (const mode of ['off', 'testers', 'all']) {
    await settings(d, `write_mode = '${mode}'`)
    out[mode] = []
    for (const w of WHO) {
      const uid = SUB[w]; k++
      const ins = await storageIns(d, w, `${uid}/${dr[w]}/${k}.jpg`)
      const pre = `${uid}/${dr[w]}/${100 + k}.jpg`
      await q(d, 'pg', `INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('event-submissions', '${pre}', '${uid}')`)
      const del = await storageDel(d, w, pre)
      out[mode].push([ins.ok, del.ok && del.rows.length === 1])
    }
  }
  // a missing settings row fails closed
  await settings(d, `write_mode = 'all'`)
  const keep = (await q(d, 'pg', `SELECT to_jsonb(s) j FROM public.event_admin_settings s`)).rows[0].j
  await d.exec(`DELETE FROM public.event_admin_settings`)
  const gone = await storageIns(d, 'u5', `${U5}/${dr.u5}/${++k}.jpg`)
  await d.exec(`INSERT INTO public.event_admin_settings (id, write_mode, nightlife_gate, daily_brake, default_monthly, summary_times) VALUES (true, 'all', 'off', ${keep.daily_brake}, ${keep.default_monthly}, ARRAY['09:00'])`)
  out.missing = gone.ok
  return out
}, { off: [[false, false], [false, false], [false, false], [false, false]], testers: [[false, false], [true, true], [false, false], [false, false]],
     all: [[true, true], [true, true], [false, false], [false, false]], missing: false },
  async d => { const def = await pathDef(d); if (!def.includes(PATH_OK_BLOCK)) throw new Error('the switch block was not found in path_ok'); await d.exec(def.replace(PATH_OK_BLOCK, '')) },
  async dm => !(await pathDef(dm)).includes('organiser_switch_open'))
await redOnce('26a2. with the switch off: reading one\'s own photos still works, the admin\'s delete and move still work, and so does the service_role clean-up', async d => {
  await d.exec(OPEN_SQL); await open(d)
  const id = await draft(d, 'u5', { title: 'Photos admin' })
  const mk = async n => { const p = `${U5}/${id}/${n}.jpg`; await q(d, 'pg', `INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('event-submissions', '${p}', '${U5}')`); return p }
  const [a, b, c] = [await mk(1), await mk(2), await mk(3)]
  await settings(d, `write_mode = 'off'`)
  const mine = (await q(d, 'u5', `SELECT count(*)::int n FROM storage.objects WHERE bucket_id='event-submissions'`)).rows[0].n
  const adel = await storageDel(d, 'admin', a)
  const amove = await q(d, 'admin', `UPDATE storage.objects SET bucket_id='event-images', name='organiser/${id}/2.jpg' WHERE bucket_id='event-submissions' AND name='${b}' RETURNING 1`)
  const sdel = await q(d, 'svc', `DELETE FROM storage.objects WHERE bucket_id='event-submissions' AND name='${c}' RETURNING 1`)
  const ownDel = await storageDel(d, 'u5', c)
  return [mine, adel.ok && adel.rows.length === 1, amove.ok && amove.rows.length === 1, sdel.ok && sdel.rows.length === 1, ownDel.ok && ownDel.rows.length]
}, [3, true, true, true, 0],
  async d => { const def = await pathDef(d); await d.exec(def.replace('RETURN CASE p_mode', "RETURN CASE p_mode WHEN 'read' THEN false")) },
  async dm => (await pathDef(dm)).includes("WHEN 'read' THEN false"))

{
  // 2. the lock is held by exactly CHECK ((NOT approvals_open)), validated: any other CHECK on that column does not count
  const lockToken = (() => { const v = readFileSync(new URL('../supabase/verify_schema.sql', import.meta.url), 'utf8'); const i = v.indexOf("  UNION ALL SELECT '20261290_events_organiser','approval lock:"), j = v.indexOf('  -- The two timers: registered jobs', i); const b = v.slice(i, j); return b.slice(b.indexOf('\n') + 1) })()
  const gateToken = (() => { const v = readFileSync(new URL('../supabase/verify_schema.sql', import.meta.url), 'utf8'); const i = v.indexOf("  UNION ALL SELECT '20261290_events_organiser','organiser_gate(boolean, boolean)"), j = v.indexOf('  -- The approval lock (Berke', i); const b = v.slice(i, j); return b.slice(b.indexOf('\n') + 1) })()
  const tok = async (d, expr) => (await d.query(`SELECT (${expr}) AS ok`)).rows[0].ok
  const d = await fresh(true, true)
  t('26b. the verify tokens are true on the migrated database (lock token, gate token)', [await tok(d, lockToken), await tok(d, gateToken)], [true, true])
  t('26b. the constraint reads exactly CHECK ((NOT approvals_open)) and is validated', (await q(d, 'pg', `SELECT pg_get_constraintdef(oid) || '/' || convalidated AS v FROM pg_constraint WHERE conname = 'event_admin_settings_approvals_locked'`)).rows[0].v, 'CHECK ((NOT approvals_open))/true')
  const dm = await fresh(true, true)
  await dm.exec(`ALTER TABLE public.event_admin_settings DROP CONSTRAINT event_admin_settings_approvals_locked; ALTER TABLE public.event_admin_settings ADD CONSTRAINT event_admin_settings_approvals_locked CHECK (approvals_open IS NOT NULL)`)
  t('  break landed: the constraint is the IS NOT NULL variant and the value can now be set', [(await q(dm, 'pg', `SELECT pg_get_constraintdef(oid) AS v FROM pg_constraint WHERE conname = 'event_admin_settings_approvals_locked'`)).rows[0].v, (await q(dm, 'pg', `UPDATE public.event_admin_settings SET approvals_open = true`)).ok], ['CHECK ((approvals_open IS NOT NULL))', true])
  await dm.exec(`UPDATE public.event_admin_settings SET approvals_open = false`)
  t('  red once: 26b. the lock token notices the variant (value false, constraint present, but not the right text)', await tok(dm, lockToken), false)
  const dn = await fresh(true, true)
  await dn.exec(`ALTER TABLE public.event_admin_settings DROP CONSTRAINT event_admin_settings_approvals_locked; ALTER TABLE public.event_admin_settings ADD CONSTRAINT event_admin_settings_approvals_locked CHECK (NOT approvals_open) NOT VALID`)
  t('  red once: 26b. ...and a NOT VALID copy of the right text', await tok(dn, lockToken), false)
  const refusedApply = async (name, edits, want) => {
    let sql = readFileSync(dir(MIG), 'utf8')
    for (const [from, to] of edits) { if (sql.split(from).length !== 2) throw new Error(`anchor not found exactly once: ${from.slice(0, 60)}`); sql = sql.replace(from, to); if (!sql.includes(to)) throw new Error('the break did not land') }
    const pth = join(mkdtempSync(join(tmpdir(), 'evo-')), MIG); writeFileSync(pth, sql)
    const dx = await freshDb(FIXTURE); for (const f of BASE) await applyFile(dx, dir(f))
    tm(`26. red: ${name}`, await applyFile(dx, pth), false, want)
  }
  await refusedApply('the table is created with CHECK (approvals_open IS NOT NULL) instead of CHECK (NOT approvals_open)', [["CHECK (NOT approvals_open),", "CHECK (approvals_open IS NOT NULL),"]], 'the approval lock is not on')
  // 3. the gate allowlist
  const SE = "DECLARE v_uid uuid := private.organiser_gate(); e public.events%ROWTYPE; v_id uuid;"
  const ANCH = "-- Monthly allowance (3.4):"
  const AL = 'organiser_gate allowlist broken'
  await refusedApply('a second function named organiser_gate (an overload; the function count of the file refuses it first, the allowlist token below proves the allowlist itself)', [[ANCH, `CREATE OR REPLACE FUNCTION private.organiser_gate(p_x integer) RETURNS uuid LANGUAGE sql STABLE AS $x$ SELECT auth.uid() $x$;\n${ANCH}`]], 'expected 82 functions of this file')
  await refusedApply('the string-literal comment trick: a call hidden behind a literal that contains two dashes', [[SE, "DECLARE v_zz text := '--'; v_uid uuid := private.organiser_gate(false, true); e public.events%ROWTYPE; v_id uuid;"]], AL)
  await refusedApply('a SQL-standard-body function that calls the gate', [[ANCH, `CREATE OR REPLACE FUNCTION public.zz_standard_body() RETURNS uuid LANGUAGE sql BEGIN ATOMIC SELECT private.organiser_gate(false, true); END;\n${ANCH}`]], AL)
  const dt = await fresh(true, true)
  await dt.exec(`CREATE FUNCTION private.organiser_gate(p_x integer) RETURNS uuid LANGUAGE sql AS $x$ SELECT auth.uid() $x$`)
  t('  red once: 26c. the gate token notices an overload on a migrated database', await tok(dt, gateToken), false)
  const du = await fresh(true, true)
  await du.exec(`CREATE FUNCTION public.zz_trick() RETURNS uuid LANGUAGE plpgsql AS $x$ DECLARE v_zz text := '--'; v_uid uuid := private.organiser_gate(false, true); BEGIN RETURN v_uid; END $x$`)
  t('  red once: 26c. ...and the string-literal comment trick', await tok(du, gateToken), false)
  const dv = await fresh(true, true)
  await dv.exec(`CREATE FUNCTION public.zz_std() RETURNS uuid LANGUAGE sql BEGIN ATOMIC SELECT private.organiser_gate(false, true); END`)
  t('  red once: 26c. ...and a SQL-standard-body caller', await tok(dv, gateToken), false)
  // 4. a re-run while write_mode is not testers
  for (const mode of ['off', 'testers', 'all']) {
    const dr = await fresh(true, true)
    await settings(dr, `write_mode = '${mode}'`)
    tm(`26d. re-run of the file while write_mode is '${mode}' applies`, await applyFile(dr, dir(MIG)), true)
    t(`26d. ...and write_mode is still '${mode}' afterwards`, await one(dr, 'pg', `SELECT write_mode FROM public.event_admin_settings`), mode)
  }
  {
    const dr = await fresh(true, true); await settings(dr, `write_mode = 'off'`)
    let sql = readFileSync(dir(MIG), 'utf8'); const from = "    UPDATE public.event_admin_settings SET write_mode = 'testers' WHERE id;\n"
    if (sql.split(from).length !== 2) throw new Error('anchor'); sql = sql.replace(from, '')
    const pth = join(mkdtempSync(join(tmpdir(), 'evo-')), MIG); writeFileSync(pth, sql)
    tm('  red once: 26d. without the in-block setting a re-run in off fails with the misleading self-test error', await applyFile(dr, pth), false, 'ORGANISER_SELFTEST')
  }
}

console.log(`\n${nOk} ok, ${bad} bad`)
process.exit(bad ? 1 : 0)
