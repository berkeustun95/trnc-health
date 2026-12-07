// 20261264 (events + photos security, phase 1), 20261266 (photo change on a live place) and 20261265 (phase 2) against the PGlite harness
// (PostgreSQL 18; prod is 17.6: supabase/CLAUDE.md). The fixture is seeded from the LIVE definitions read by probe run
// 47907971083 (scripts/fixtures/events-photos-live-defs.json): the 25 events columns, the 6 events policies, the live
// ev_guard_write body, the places policies, the storage policies of event-images and place-photos. It does NOT model
// the real Storage API (move/upload endpoints, mime and size limits), PostgREST, the other places triggers, or
// PG 17's catalog renderings: those are proven live by scripts/test-events-photos-security-live.mjs after apply.
// Run by hand: node scripts/test-events-photos-security-sql.mjs
import { fileURLToPath } from 'node:url'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { freshDb, applyFile as applyRaw } from './migration-harness.mjs'

const dir = f => fileURLToPath(new URL(`../supabase/migrations/${f}`, import.meta.url))
const LIVE = JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/events-photos-live-defs.json', import.meta.url)), 'utf8'))
const SOC1 = '20261260_event_share_daily.sql', SOC2 = '20261261_event_going.sql'
const P1 = '20261264_events_photos_security.sql', PC = '20261266_place_photo_changes.sql', P2 = '20261265_place_photos_admin_insert.sql'
const CUST = '00000000-0000-4000-8000-000000000001', OTHER = '00000000-0000-4000-8000-000000000002',
      ADMIN = '00000000-0000-4000-8000-000000000004', PROV = '00000000-0000-4000-8000-000000000005'
const E_APP = '11111111-1111-4111-8111-111111111111', E_CX = '22222222-2222-4222-8222-222222222222',
      E_PEND = '33333333-3333-4333-8333-333333333333', E_ADM = '44444444-4444-4444-8444-444444444444',
      E_ARCHIVED = '55555555-5555-4555-8555-555555555555', E_REJ = '66666666-0000-4666-8666-000000000001'
const PLACE = '66666666-6666-4666-8666-666666666666'
const PATH = `${CUST}/1700000000000/0.jpg`
const URL_OF = p => `https://x.invalid/storage/v1/object/public/place-photos/${p}`

const pol = (table, p) => {
  const roles = p.roles.replace(/[{}]/g, '')
  return `CREATE POLICY "${p.name}" ON ${table} AS ${p.permissive} FOR ${p.cmd} TO ${roles}` +
    (p.qual ? ` USING (${p.qual})` : '') + (p.with_check ? ` WITH CHECK (${p.with_check})` : '') + ';'
}
const colDef = c => {
  const type = c.type === 'ARRAY' ? 'text[]' : c.type
  return `${c.col} ${type}${c.nullable === 'NO' ? ' NOT NULL' : ''}${c.default ? ` DEFAULT ${c.default}` : ''}${c.col === 'id' ? ' PRIMARY KEY' : ''}`
}
const FIXTURE = `
ALTER TABLE auth.users ADD COLUMN is_anonymous boolean NOT NULL DEFAULT false;
CREATE TABLE public.profiles (id uuid PRIMARY KEY REFERENCES auth.users(id), role text NOT NULL DEFAULT 'customer', full_name text, phone text);
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY profiles_self ON public.profiles FOR SELECT TO authenticated USING (id = auth.uid());
CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $f$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin');
$f$;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $f$ select nullif(current_setting('request.jwt.claims', true), '')::jsonb $f$;
GRANT EXECUTE ON FUNCTION auth.jwt() TO anon, authenticated, service_role;
CREATE FUNCTION public.is_anonymous_session() RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $f$
  SELECT coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) $f$;
REVOKE ALL ON FUNCTION public.is_anonymous_session() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_anonymous_session() TO authenticated;
INSERT INTO auth.users (id, is_anonymous) VALUES ('${CUST}',false),('${OTHER}',false),('${ADMIN}',false),('${PROV}',false);
INSERT INTO public.profiles (id, role, full_name, phone) VALUES ('${CUST}','customer','Cust Person','+90 500 000 0001'),('${OTHER}','customer','Other',NULL),('${ADMIN}','admin','Admin',NULL),('${PROV}','customer','Prov',NULL);

CREATE TABLE public.events (${LIVE.e_columns.map(colDef).join(', ')});
ALTER TABLE public.events ENABLE ROW LEVEL SECURITY;
${LIVE.e_policies.map(p => pol('public.events', p)).join('\n')}
${LIVE.ev_guard_write_body.trim()};
CREATE TRIGGER ev_guard_write BEFORE INSERT OR UPDATE ON public.events FOR EACH ROW EXECUTE FUNCTION ev_guard_write();

CREATE TABLE public.places (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, cover_image_url text, photos text[],
  submitted_by uuid, provider_id uuid, status text NOT NULL DEFAULT 'pending', rejection_reason text, hidden_at timestamptz);
ALTER TABLE public.places ENABLE ROW LEVEL SECURITY;
CREATE FUNCTION public.is_previewer() RETURNS boolean LANGUAGE sql AS $f$ select false $f$;
${LIVE.p_policies.map(p => pol('public.places', p)).join('\n')}
-- stand-in for the live places_guard_update (20260825/20260829; its own behaviour is not under test here): the file under test asserts it still exists
CREATE FUNCTION public.places_guard_update() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RETURN NEW; END $f$;
CREATE TRIGGER places_guard_update BEFORE UPDATE ON public.places FOR EACH ROW EXECUTE FUNCTION public.places_guard_update();

CREATE SCHEMA storage;
CREATE TABLE storage.buckets (id text PRIMARY KEY, name text NOT NULL, public boolean DEFAULT false, file_size_limit bigint, allowed_mime_types text[]);
CREATE TABLE storage.objects (id uuid DEFAULT gen_random_uuid() PRIMARY KEY, bucket_id text REFERENCES storage.buckets(id), name text,
  owner uuid, created_at timestamptz DEFAULT now(), UNIQUE (bucket_id, name));
CREATE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE plpgsql AS $f$
DECLARE _parts text[]; BEGIN _parts := string_to_array(name, '/'); RETURN _parts[1:array_length(_parts, 1) - 1]; END $f$;
GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role;
GRANT ALL ON ALL TABLES IN SCHEMA storage TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION storage.foldername(text) TO anon, authenticated, service_role;
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
INSERT INTO storage.buckets (id, name, public) VALUES ('event-images','event-images',true),('place-photos','place-photos',true);
${LIVE.s_policies.map(p => pol('storage.objects', p)).join('\n')}
-- one more policy on another bucket, so "every permissive policy is bucket-scoped" is a real scan
CREATE POLICY "other bucket read" ON storage.objects FOR SELECT TO public USING (bucket_id = 'ad-images');
INSERT INTO public.places (id, name, status, submitted_by) VALUES ('${PLACE}', 'fixture place', 'active', '${CUST}');
`

let bad = 0, nOk = 0, quiet = false
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) bad++; else if (!quiet) nOk++
  if (!quiet) console.log(`  ${ok ? 'ok ' : 'BAD'} ${name}  got ${JSON.stringify(got)}${ok ? '' : `, want ${JSON.stringify(want)}`}`)
}
const tm = (name, r, wantOk, msgPart) => {
  const got = r.ok ? 'ok' : r.msg
  const ok = r.ok === wantOk && (wantOk || !msgPart || String(r.msg).includes(msgPart))
  if (!ok) bad++; else if (!quiet) nOk++
  if (!quiet) console.log(`  ${ok ? 'ok ' : 'BAD'} ${name}  got ${JSON.stringify(got)}, want ${wantOk ? 'ok' : `refusal${msgPart ? ` containing "${msgPart}"` : ''}`}`)
}
const applyFile = async (d, p) => { const r = await applyRaw(d, p); if (!r.ok) await d.exec('ROLLBACK;').catch(() => {}); return r }
const mutant = (file, from, to) => {
  const sql = readFileSync(dir(file), 'utf8')
  if (!sql.includes(from)) throw new Error(`anchor not found: ${from}`)
  const p = join(mkdtempSync(join(tmpdir(), 'evp-')), file)
  writeFileSync(p, sql.replace(from, to)); return p
}
// who: 'anon' | 'cust' | 'other' | 'prov' | 'admin' | 'guest' (customer id carrying the guest claim) | 'guestadmin' | 'pg' (postgres, no session) | 'svc' (service_role, no session)
const q = async (d, who, sql) => {
  await d.exec('RESET ROLE;')
  if (who === 'pg') { await d.query("SELECT set_config('request.jwt.claims','',false)"); }
  else {
    const claims = (who === 'anon' || who === 'svc') ? '' : JSON.stringify({
      sub: { cust: CUST, other: OTHER, prov: PROV, admin: ADMIN, guest: CUST, guestadmin: ADMIN }[who], role: 'authenticated',
      ...(who.startsWith('guest') ? { is_anonymous: true } : {}) })
    await d.query("SELECT set_config('request.jwt.claims', $1, false)", [claims])
    await d.exec(`SET ROLE ${who === 'anon' ? 'anon' : who === 'svc' ? 'service_role' : 'authenticated'};`)
  }
  try { const r = await d.query(sql); return { ok: true, rows: r.rows, n: r.affectedRows ?? r.rows.length } }
  catch (e) { return { ok: false, msg: String(e.message || e).split('\n')[0] } }
  finally { await d.exec('RESET ROLE;') }
}
const status = async (d, id) => (await q(d, 'pg', `SELECT status FROM public.events WHERE id='${id}'`)).rows[0]?.status
const seedEvents = d => d.exec(`
  DELETE FROM public.events;
  INSERT INTO public.events (id, organizer_id, organizer_name, title, start_date, status, source) VALUES
   ('${E_APP}','${CUST}','o','approved one',now()+interval '2 days','approved','manual'),
   ('${E_CX}','${CUST}','o','cancelled one',now()+interval '2 days','cancelled','manual'),
   ('${E_PEND}','${CUST}','o','pending one',now()+interval '2 days','pending','manual'),
   ('${E_ADM}','${ADMIN}','o','admin one',now()+interval '2 days','approved','manual');`)

// The verify_schema.sql H tokens of this release, run for real against the PGlite state (the block is cut out of the file).
const VERIFY = readFileSync(fileURLToPath(new URL('../supabase/verify_schema.sql', import.meta.url)), 'utf8')
const tokenBlock = VERIFY.slice(VERIFY.indexOf('-- 20261264 (a): events.'), VERIFY.indexOf('  ) z\n\n  UNION ALL\n  -- ── I. RLS'))
const tokens = async d => (await q(d, 'pg', `SELECT object, status FROM (SELECT ''::text AS migration, ''::text AS object, false AS status WHERE false ${tokenBlock}) z`))
const tokenSummary = r => r.ok ? r.rows.map(x => `${x.status ? 'T' : 'F'}`).join('') : r.msg
const fresh = async () => { const d = await freshDb(FIXTURE); return d }

// ── BEFORE: the same cases against the live shapes with NOTHING applied (red first) ───────────────────────
console.log('RED FIRST: live shapes, migration NOT applied (each of these is the hole being closed)')
{
  const d = await fresh(); await seedEvents(d)
  t('md5 of the fixture ev_guard_write = the probed live body (pin matches)',
    (await q(d, 'pg', `SELECT md5(pg_get_functiondef('public.ev_guard_write()'::regprocedure)) m`)).rows[0].m, '7174f9e43571794634ff3553f336d18b')
  tm('customer can INSERT a draft event', await q(d, 'cust', `INSERT INTO public.events (organizer_id, organizer_name, title, start_date, status) VALUES ('${CUST}','o','t',now(),'draft')`), true)
  await q(d, 'cust', `UPDATE public.events SET title='edited' WHERE id='${E_APP}'`)
  t('owner edit of an approved event leaves it approved', await status(d, E_APP), 'approved')
  tm('owner can edit a cancelled event', await q(d, 'cust', `UPDATE public.events SET title='edited' WHERE id='${E_CX}'`), true)
  tm('owner can set source', await q(d, 'cust', `UPDATE public.events SET source='gisekibris' WHERE id='${E_PEND}'`), true)
  tm('authenticated can read organizer_id', await q(d, 'cust', `SELECT organizer_id FROM public.events`), true)
  tm('RED the OrganizerScreen own-events read (.eq organizer_id) works today', await q(d, 'cust', `SELECT id FROM public.events WHERE organizer_id='${CUST}'`), true)
  t('RED my_organizer_events does not exist yet', (await q(d, 'pg', `SELECT to_regprocedure('public.my_organizer_events()') IS NULL AS none`)).rows[0].none, true)
  tm('anon has the column privilege (table-level)', await q(d, 'pg', `SELECT has_column_privilege('anon','public.events','organizer_id','SELECT') AS x`), true)
  tm('customer can INSERT into event-images (own folder, no admin)', await q(d, 'cust', `INSERT INTO storage.objects (bucket_id,name) VALUES ('event-images','events/${CUST}/a.jpg')`), true)
  tm('customer can INSERT into place-photos (any path)', await q(d, 'cust', `INSERT INTO storage.objects (bucket_id,name) VALUES ('place-photos','${PATH}')`), true)
  t('verify_schema H tokens of this release (a b c d, the two of 20261266, the phase-2 old state) on the unmigrated fixture: all red except the phase-2 old-state one', tokenSummary(await tokens(d)), 'FFFFFFT')
  tm('a place can go active with whatever photos (no trigger)', await q(d, 'pg', `UPDATE public.places SET photos=ARRAY['${URL_OF(PATH)}'] WHERE id='${PLACE}'`), true)
}

// ── Phase 1 ──────────────────────────────────────────────────────────────────────────────────────────────
console.log('\nPHASE 1 (20261264), applied after 20261260 + 20261261 on the live-shaped fixture')
const d1 = await fresh()
t('20261260 applies', await applyFile(d1, dir(SOC1)), { ok: true, msg: null })
t('20261261 applies', await applyFile(d1, dir(SOC2)), { ok: true, msg: null })
const r1 = await applyFile(d1, dir(P1))
t('20261264 applies, incl. its own assertions', r1, { ok: true, msg: null })
if (!r1.ok) { console.log(`\n${bad} FAILED (phase 1 did not apply)`); process.exit(1) }
t('re-run is safe', await applyFile(d1, dir(P1)), { ok: true, msg: null })
t('verify_schema H tokens after phase 1: the four of 20261264 green, the two of 20261266 red (not applied), the phase-2 token in its not-applied state', tokenSummary(await tokens(d1)), 'TTTTFFT')
await seedEvents(d1)

console.log(' Gap 1: only admins create events')
tm('customer INSERT draft refused', await q(d1, 'cust', `INSERT INTO public.events (organizer_id, organizer_name, title, start_date, status) VALUES ('${CUST}','o','t',now(),'draft')`), false, 'row-level security')
tm('customer INSERT pending refused', await q(d1, 'cust', `INSERT INTO public.events (organizer_id, organizer_name, title, start_date, status) VALUES ('${CUST}','o','t',now(),'pending')`), false)
tm('guest claim INSERT refused', await q(d1, 'guest', `INSERT INTO public.events (organizer_id, organizer_name, title, start_date, status) VALUES ('${CUST}','o','t',now(),'draft')`), false)
tm('CONTROL admin INSERT works', await q(d1, 'admin', `INSERT INTO public.events (organizer_name, title, start_date, status) VALUES ('o','t',now(),'approved')`), true)
tm('CONTROL service-side (no JWT) INSERT works', await q(d1, 'pg', `INSERT INTO public.events (organizer_name, title, start_date, source, external_id) VALUES ('o','t',now(),'gisekibris','x1')`), true)

console.log(' Gap 2: owner edits')
tm('owner edit of approved event works', await q(d1, 'cust', `UPDATE public.events SET title='edited' WHERE id='${E_APP}'`), true)
t('  ... and the event is now pending', await status(d1, E_APP), 'pending')
tm('admin edit of an approved event works', await q(d1, 'admin', `UPDATE public.events SET title='admin edited' WHERE id='${E_ADM}'`), true)
t('  ... and it stays approved', await status(d1, E_ADM), 'approved')
await seedEvents(d1)
tm('owner no-op update of approved (nothing changes)', await q(d1, 'cust', `UPDATE public.events SET title=title WHERE id='${E_APP}'`), true)
t('  ... stays approved', await status(d1, E_APP), 'approved')
tm('owner updated_at-only update', await q(d1, 'cust', `UPDATE public.events SET updated_at=now()+interval '1 second' WHERE id='${E_APP}'`), true)
t('  ... stays approved', await status(d1, E_APP), 'approved')
tm('owner edit of a CANCELLED event refused', await q(d1, 'cust', `UPDATE public.events SET title='x' WHERE id='${E_CX}'`), false, 'cancelled event cannot be edited')
tm('admin edit of a cancelled event works (control)', await q(d1, 'admin', `UPDATE public.events SET title='x' WHERE id='${E_CX}'`), true)
tm('owner edit of a pending event works (control)', await q(d1, 'cust', `UPDATE public.events SET title='x' WHERE id='${E_PEND}'`), true)
t('  ... stays pending', await status(d1, E_PEND), 'pending')
tm('owner cannot approve its own event', await q(d1, 'cust', `UPDATE public.events SET status='approved' WHERE id='${E_PEND}'`), false, 'status is admin-only')
tm('owner cannot move organizer_id', await q(d1, 'cust', `UPDATE public.events SET organizer_id='${OTHER}' WHERE id='${E_PEND}'`), false, 'immutable')
tm('another customer cannot edit it (RLS: 0 rows)', await q(d1, 'other', `UPDATE public.events SET title='hijack' WHERE id='${E_PEND}' RETURNING id`).then(r => ({ ok: r.ok && r.rows.length > 0, msg: 'updated 0 rows' })), false)

console.log(' Gap 3: feed columns')
for (const [c, v] of [['source', `'gisekibris'`], ['external_id', `'x'`], ['last_seen_at', 'now()']]) {
  tm(`owner cannot change ${c}`, await q(d1, 'cust', `UPDATE public.events SET ${c}=${v} WHERE id='${E_PEND}'`), false, 'admin-only')
}
tm('admin can change source (control)', await q(d1, 'admin', `UPDATE public.events SET source='gisekibris' WHERE id='${E_PEND}'`), true)

console.log(' Gap 4: organizer ids')
for (const who of ['cust', 'guest', 'anon']) {
  tm(`${who} SELECT organizer_id refused`, await q(d1, who, `SELECT organizer_id FROM public.events`), false, 'permission denied')
  tm(`${who} filter on organizer_id refused`, await q(d1, who, `SELECT id FROM public.events WHERE organizer_id='${CUST}'`), false, 'permission denied')
}
tm('authenticated SELECT * refused (documented consequence)', await q(d1, 'cust', `SELECT * FROM public.events`), false, 'permission denied')
t('catalog: both roles lack organizer_id, have the other 24', (await q(d1, 'pg', `SELECT
  (SELECT count(*) FROM pg_attribute a WHERE attrelid='public.events'::regclass AND attnum>0 AND NOT attisdropped
     AND has_column_privilege('anon','public.events',attname,'SELECT') AND has_column_privilege('authenticated','public.events',attname,'SELECT'))::int AS readable,
  has_column_privilege('anon','public.events','organizer_id','SELECT') AS a, has_column_privilege('authenticated','public.events','organizer_id','SELECT') AS b`)).rows[0], { readable: 24, a: false, b: false })
const pub = (await q(d1, 'cust', `SELECT title, source, external_id, description_i18n, last_seen_at FROM public.events WHERE status='approved'`))
tm('CONTROL authenticated reads the public columns of approved events', pub, true)
tm('CONTROL anon reads public columns (no rows, no error)', await q(d1, 'anon', `SELECT title FROM public.events`), true)
tm('CONTROL the owner policy (organizer_id = auth.uid()) still works: owner updates own row', await q(d1, 'cust', `UPDATE public.events SET title='again' WHERE id='${E_PEND}'`), true)
tm('admin_event_organizers: customer refused', await q(d1, 'cust', `SELECT * FROM public.admin_event_organizers(ARRAY['${E_PEND}']::uuid[])`), false, 'ADMIN_ONLY')
tm('admin_event_organizers: guest claim refused', await q(d1, 'guest', `SELECT * FROM public.admin_event_organizers(ARRAY['${E_PEND}']::uuid[])`), false, 'ADMIN_ONLY')
tm('admin_event_organizers: anon refused (no EXECUTE)', await q(d1, 'anon', `SELECT * FROM public.admin_event_organizers(ARRAY['${E_PEND}']::uuid[])`), false, 'permission denied')
const ao = await q(d1, 'admin', `SELECT event_id, organizer_id, full_name, phone FROM public.admin_event_organizers(ARRAY['${E_PEND}','${E_ADM}']::uuid[]) ORDER BY full_name`)
t('CONTROL admin_event_organizers answers the admin (both events, name, phone)', ao.rows?.map(r => [r.organizer_id, r.full_name, r.phone]),
  [[ADMIN, 'Admin', null], [CUST, 'Cust Person', '+90 500 000 0001']])
t('catalog: function ACL has no anon / PUBLIC grantee', (await q(d1, 'pg', `SELECT count(*)::int n FROM pg_proc p, aclexplode(p.proacl) a LEFT JOIN pg_roles r ON r.oid=a.grantee
  WHERE p.proname='admin_event_organizers' AND (a.grantee=0 OR r.rolname='anon')`)).rows[0].n, 0)
console.log(' Gap 4: my_organizer_events (the organiser\'s own list, replaces .eq organizer_id)')
await d1.exec(`INSERT INTO public.events (id, organizer_id, organizer_name, title, start_date, status, rejection_reason, source) VALUES ('${E_REJ}','${CUST}','o','rejected one',now()+interval '2 days','rejected','no','manual');
  UPDATE public.events SET created_at = now() - interval '3 days' WHERE id='${E_APP}';
  UPDATE public.events SET created_at = now() - interval '2 days' WHERE id='${E_CX}';
  UPDATE public.events SET created_at = now() - interval '1 day' WHERE id='${E_PEND}';
  UPDATE public.events SET created_at = now() WHERE id='${E_REJ}'`)
const mine = await q(d1, 'cust', `SELECT * FROM public.my_organizer_events()`)
t('CONTROL owner sees own events, newest first, incl. pending / cancelled / rejected', mine.rows?.map(r => r.id), [E_REJ, E_PEND, E_CX, E_APP])
t('  ... statuses include pending and rejected (the public policy hides those), and the column list has no organizer_id', [mine.rows?.map(r => r.status), Object.keys(mine.rows?.[0] || {})],
  [['rejected', 'pending', 'cancelled', 'approved'], ['id', 'title', 'description', 'images', 'start_date', 'end_date', 'location', 'location_url', 'organizer_name', 'category', 'status', 'rejection_reason', 'created_at']])
t('  ... the rejected row carries its reason', mine.rows?.[0]?.rejection_reason, 'no')
t('another customer sees none of them (positive control: the owner saw 4 above)', (await q(d1, 'other', `SELECT count(*)::int c FROM public.my_organizer_events()`)).rows?.[0]?.c, 0)
t('the admin sees only their own event, none of the customer\'s', (await q(d1, 'admin', `SELECT id FROM public.my_organizer_events()`)).rows?.map(r => r.id), [E_ADM])
tm('anon: no EXECUTE', await q(d1, 'anon', `SELECT * FROM public.my_organizer_events()`), false, 'permission denied')
tm('no session (the table owner, no claims) refused by the function itself', await q(d1, 'pg', `SELECT * FROM public.my_organizer_events()`), false, 'authentication required')
tm('the old .eq(organizer_id) read is refused for the same customer (RED: it worked before the migration)', await q(d1, 'cust', `SELECT id FROM public.events WHERE organizer_id='${CUST}'`), false, 'permission denied')
t('catalog: my_organizer_events ACL has no anon / PUBLIC grantee, authenticated can EXECUTE; search_path pinned', (await q(d1, 'pg', `SELECT
  (SELECT count(*)::int FROM pg_proc p, aclexplode(p.proacl) a LEFT JOIN pg_roles r ON r.oid=a.grantee WHERE p.proname='my_organizer_events' AND (a.grantee=0 OR r.rolname='anon')) AS bad,
  has_function_privilege('authenticated','public.my_organizer_events()','EXECUTE') AS auth,
  (SELECT proconfig::text FROM pg_proc WHERE proname='my_organizer_events') AS cfg,
  (SELECT proconfig::text FROM pg_proc WHERE proname='admin_event_organizers') AS cfg2`)).rows[0], { bad: 0, auth: true, cfg: '{"search_path=public, pg_temp"}', cfg2: '{"search_path=public, pg_temp"}' })
await d1.exec(`DELETE FROM public.events WHERE id='${E_REJ}'`)
await d1.exec(`UPDATE public.events SET status='approved' WHERE id='${E_APP}'`)
t('CONTROL event_public_card (DEFINER, 20261261) still answers anon', (await q(d1, 'anon', `SELECT title FROM public.event_public_card('${E_APP}')`)).rows, [{ title: 'approved one' }])
t('CONTROL event_going_count (DEFINER) still answers anon', (await q(d1, 'anon', `SELECT public.event_going_count('${E_APP}') c`)).ok, true)

console.log(' Gap 5: storage, event-images')
tm('admin INSERT works', await q(d1, 'admin', `INSERT INTO storage.objects (bucket_id,name) VALUES ('event-images','events/${ADMIN}/a.jpg')`), true)
tm('customer INSERT in own folder refused', await q(d1, 'cust', `INSERT INTO storage.objects (bucket_id,name) VALUES ('event-images','events/${CUST}/a.jpg')`), false, 'row-level security')
tm('guest claim on the admin id refused', await q(d1, 'guestadmin', `INSERT INTO storage.objects (bucket_id,name) VALUES ('event-images','events/${ADMIN}/b.jpg')`), false, 'row-level security')
tm('anon INSERT refused', await q(d1, 'anon', `INSERT INTO storage.objects (bucket_id,name) VALUES ('event-images','events/x/a.jpg')`), false)
tm('customer DELETE refused (0 rows)', await q(d1, 'cust', `DELETE FROM storage.objects WHERE bucket_id='event-images' RETURNING id`).then(r => ({ ok: r.ok && r.rows.length > 0, msg: 'deleted 0 rows' })), false)
tm('guest-claim admin DELETE removes 0 rows', await q(d1, 'guestadmin', `DELETE FROM storage.objects WHERE bucket_id='event-images' RETURNING id`).then(r => ({ ok: r.ok && r.rows.length > 0, msg: 'deleted 0 rows' })), false)
t('CONTROL anon SELECT of event-images objects (public read policy)', (await q(d1, 'anon', `SELECT count(*)::int c FROM storage.objects WHERE bucket_id='event-images'`)).rows[0].c, 1)
tm('CONTROL admin DELETE works', await q(d1, 'admin', `DELETE FROM storage.objects WHERE bucket_id='event-images' RETURNING id`).then(r => ({ ok: r.ok && r.rows.length === 1 })), true)

console.log(' Gap 5: storage, place-submissions (private)')
const SUB = p => `INSERT INTO storage.objects (bucket_id,name) VALUES ('place-submissions','${p}')`
tm('owner INSERT into own folder works', await q(d1, 'cust', SUB(PATH)), true)
tm('owner INSERT into someone else\'s folder refused', await q(d1, 'cust', SUB(`${OTHER}/1700000000000/0.jpg`)), false, 'row-level security')
tm('guest claim INSERT into its own folder refused', await q(d1, 'guest', SUB(`${CUST}/1700000000000/1.jpg`)), false, 'row-level security')
tm('anon INSERT refused', await q(d1, 'anon', SUB(`${CUST}/1700000000000/2.jpg`)), false)
tm('admin INSERT into another person\'s folder refused (admins write nothing here)', await q(d1, 'admin', SUB(`${CUST}/1700000000000/3.jpg`)), false)
const cnt = who => q(d1, who, `SELECT count(*)::int c FROM storage.objects WHERE bucket_id='place-submissions'`).then(r => r.rows?.[0]?.c)
t('owner reads its own object', await cnt('cust'), 1)
t('another customer reads 0', await cnt('other'), 0)
t('anon reads 0', await cnt('anon'), 0)
t('guest claim on the owner id reads 0', await cnt('guest'), 0)
t('admin reads it (signed URL / move)', await cnt('admin'), 1)
t('place-photos public URL of the object: object not in place-photos', (await q(d1, 'anon', `SELECT count(*)::int c FROM storage.objects WHERE bucket_id='place-photos' AND name='${PATH}'`)).rows[0].c, 0)
tm('other customer DELETE removes 0', await q(d1, 'other', `DELETE FROM storage.objects WHERE bucket_id='place-submissions' RETURNING id`).then(r => ({ ok: r.ok && r.rows.length > 0, msg: 'deleted 0 rows' })), false)
tm('owner cannot UPDATE (no owner update policy: 0 rows)', await q(d1, 'cust', `UPDATE storage.objects SET name='${CUST}/1700000000000/9.jpg' WHERE bucket_id='place-submissions' RETURNING id`).then(r => ({ ok: r.ok && r.rows.length > 0, msg: 'updated 0 rows' })), false)
tm('owner cannot move it into place-photos itself', await q(d1, 'cust', `UPDATE storage.objects SET bucket_id='place-photos' WHERE bucket_id='place-submissions' RETURNING id`).then(r => ({ ok: r.ok && r.rows.length > 0, msg: 'updated 0 rows' })), false)

console.log(' Gap 5: the places trigger (private photos never go live)')
const setPhotos = (who, status, extra = '') => q(d1, who, `UPDATE public.places SET ${status ? `status='${status}',` : ''} photos=ARRAY['${URL_OF(PATH)}']${extra} WHERE id='${PLACE}'`)
tm('active place + a photo still in place-submissions: refused (admin)', await setPhotos('admin', 'active'), false, 'still private')
tm('  ... refused for the service side too (no JWT)', await setPhotos('pg', 'active'), false, 'still private')
tm('  ... cover_image_url alone is checked', await q(d1, 'admin', `UPDATE public.places SET cover_image_url='${URL_OF(PATH)}' WHERE id='${PLACE}'`), false, 'still private')
tm('  ... and a ?query on the URL does not dodge it', await q(d1, 'pg', `UPDATE public.places SET photos=ARRAY['${URL_OF(PATH)}?v=2'] WHERE id='${PLACE}'`), false, 'still private')
tm('  ... INSERT as active is checked too', await q(d1, 'admin', `INSERT INTO public.places (name,status,photos,submitted_by) VALUES ('n','active',ARRAY['${URL_OF(PATH)}'],'${CUST}')`), false, 'still private')
await d1.exec(`UPDATE public.places SET status='pending' WHERE id='${PLACE}'`)
tm('CONTROL a PENDING place may carry the private photo (owner INSERT, as the app does)', await q(d1, 'cust', `INSERT INTO public.places (name,status,photos,submitted_by) VALUES ('n','pending',ARRAY['${URL_OF(PATH)}'],'${CUST}')`), true)
tm('CONTROL pending -> rejected keeps working', await q(d1, 'admin', `UPDATE public.places SET status='rejected' WHERE id='${PLACE}'`), true)
tm('CONTROL active with a path NOT in place-submissions', await q(d1, 'admin', `UPDATE public.places SET status='active', photos=ARRAY['${URL_OF(`${CUST}/9/other.jpg`)}'] WHERE id='${PLACE}'`), true)
tm('CONTROL an active place, other column edited, nothing re-checked', await q(d1, 'pg', `UPDATE public.places SET name='renamed' WHERE id='${PLACE}'`), true)
tm('CONTROL an active place with no photos at all', await q(d1, 'admin', `UPDATE public.places SET photos=NULL, cover_image_url=NULL WHERE id='${PLACE}'`), true)

console.log(' Gap 5: the admin move, then the same update goes through')
tm('admin MOVE place-submissions -> place-photos (same path) works', await q(d1, 'admin', `UPDATE storage.objects SET bucket_id='place-photos' WHERE bucket_id='place-submissions' AND name='${PATH}' RETURNING id`).then(r => ({ ok: r.ok && r.rows.length === 1 })), true)
t('  ... object now public-readable by anon at the same path', (await q(d1, 'anon', `SELECT count(*)::int c FROM storage.objects WHERE bucket_id='place-photos' AND name='${PATH}'`)).rows[0].c, 1)
tm('CONTROL the same photos update now goes through', await setPhotos('admin', 'active'), true)
await q(d1, 'cust', SUB(`${CUST}/1700000000000/5.jpg`))
tm('admin cannot move into ANOTHER bucket (event-images)', await q(d1, 'admin', `UPDATE storage.objects SET bucket_id='event-images' WHERE bucket_id='place-submissions' RETURNING id`), false, 'row-level security')
tm('admin cannot rename inside place-submissions', await q(d1, 'admin', `UPDATE storage.objects SET name='${CUST}/1700000000000/6.jpg' WHERE bucket_id='place-submissions' RETURNING id`), false, 'row-level security')
tm('guest claim on the admin id cannot move', await q(d1, 'guestadmin', `UPDATE storage.objects SET bucket_id='place-photos' WHERE bucket_id='place-submissions' RETURNING id`).then(r => ({ ok: r.ok && r.rows.length > 0, msg: 'updated 0 rows' })), false)
tm('owner DELETE of own pending photo works', await q(d1, 'cust', `DELETE FROM storage.objects WHERE bucket_id='place-submissions' RETURNING id`).then(r => ({ ok: r.ok && r.rows.length === 1 })), true)

console.log(' phase 1 leaves place-photos as it was (old app builds keep uploading)')
tm('customer INSERT into place-photos still works in phase 1', await q(d1, 'cust', `INSERT INTO storage.objects (bucket_id,name) VALUES ('place-photos','${CUST}/1700000000000/7.jpg')`), true)
t('photo-quarantine has no storage policy: nobody but service_role', (await q(d1, 'pg', `SELECT count(*)::int c FROM pg_policies WHERE schemaname='storage' AND (coalesce(qual,'')||coalesce(with_check,'')) LIKE '%photo-quarantine%'`)).rows[0].c, 0)
t('buckets: event-images public with NO limits (unchanged), place-submissions private, quarantine private', (await q(d1, 'pg', `SELECT id, public, file_size_limit FROM storage.buckets WHERE id IN ('event-images','place-submissions','photo-quarantine') ORDER BY id`)).rows,
  [{ id: 'event-images', public: true, file_size_limit: null }, { id: 'photo-quarantine', public: false, file_size_limit: null }, { id: 'place-submissions', public: false, file_size_limit: 5242880 }])

// ── Photo change on a live place (20261266): red first, then the full battery, then mutants ──────────────
const BASE = 'https://jeihxnwqytnxtytgkzgf.supabase.co/storage/v1/object/public/place-photos/'
const PL_A = 'a0000000-0000-4000-8000-0000000000a1', PL_C = 'a0000000-0000-4000-8000-0000000000c1', PL_P = 'a0000000-0000-4000-8000-0000000000b1',
      PL_E = 'a0000000-0000-4000-8000-0000000000e1', PL_X = 'a0000000-0000-4000-8000-0000000000f1', PL_R = 'a0000000-0000-4000-8000-0000000000d1',
      PL_J = 'a0000000-0000-4000-8000-0000000000d2', PL_NONE = 'a0000000-0000-4000-8000-0000000000ff',
      PL_S = 'a0000000-0000-4000-8000-0000000000a2', PL_D = 'a0000000-0000-4000-8000-0000000000a3', PL_DUP = 'a0000000-0000-4000-8000-0000000000a4'
const S = { s0: `${CUST}/1700000000001/0.jpg`, s1: `${CUST}/1700000000001/1.jpg`, s2: `${CUST}/1700000000001/2.jpg`, s3: `${CUST}/1700000000001/3.jpg`,
  s4: `${CUST}/1700000000001/4.jpg`, s5: `${CUST}/1700000000001/5.jpg`, gif: `${CUST}/1700000000001/9.gif`, nonnum: `${CUST}/abc/0.jpg`,
  other: `${OTHER}/1700000000002/0.jpg`, prov: `${PROV}/1700000000003/0.jpg`, pubonly: `${CUST}/1700000000008/0.jpg`,
  sw: `${CUST}/1700000000001/20.jpg`, dl: `${CUST}/1700000000001/21.jpg`, dup: `${CUST}/1700000000001/22.jpg` }
const arr = a => a.length ? `ARRAY[${a.map(x => `'${x}'`).join(',')}]::text[]` : `'{}'::text[]`
const pu = p => `${BASE}${p}`
const SEEDP = { a: [pu('seed/a.jpg'), pu('seed/b.jpg')], c: [pu('claim/a.jpg')], e: [pu('seed/e.jpg')], r: [pu('seed/r.jpg')], j: [pu('seed/j1.jpg'), pu('seed/j2.jpg')], x: [pu('seed/x.jpg')], s: [pu('seed/s.jpg')], d: [pu('seed/d.jpg')] }
const seedPhotos = d => d.exec(`
  DELETE FROM public.places;
  DELETE FROM storage.objects WHERE bucket_id IN ('place-submissions','place-photos');
  INSERT INTO public.places (id, name, status, submitted_by, provider_id, photos, cover_image_url) VALUES
   ('${PL_A}','active owned','active','${CUST}',NULL,${arr(SEEDP.a)},'${SEEDP.a[0]}'),
   ('${PL_C}','active claimed','active','${OTHER}','${PROV}',${arr(SEEDP.c)},'${SEEDP.c[0]}'),
   ('${PL_P}','pending owned','pending','${CUST}',NULL,NULL,NULL),
   ('${PL_E}','active one photo','active','${CUST}',NULL,${arr(SEEDP.e)},'${SEEDP.e[0]}'),
   ('${PL_X}','active by other','active','${OTHER}',NULL,${arr(SEEDP.x)},'${SEEDP.x[0]}'),
   ('${PL_R}','active status flip','active','${CUST}',NULL,${arr(SEEDP.r)},'${SEEDP.r[0]}'),
   ('${PL_J}','active reject','active','${CUST}',NULL,${arr(SEEDP.j)},'${SEEDP.j[0]}'),
   ('${PL_S}','active swap','active','${CUST}',NULL,${arr(SEEDP.s)},'${SEEDP.s[0]}'),
   ('${PL_D}','active deleted file','active','${CUST}',NULL,${arr(SEEDP.d)},'${SEEDP.d[0]}'),
   ('${PL_DUP}','active duplicate','active','${CUST}',NULL,${arr([pu(S.dup)])},'${pu(S.dup)}');
  INSERT INTO storage.objects (bucket_id, name) VALUES
   ${['s0', 's1', 's2', 's3', 's4', 's5', 'gif', 'nonnum', 'other', 'prov', 'sw', 'dl', 'dup'].map(k => `('place-submissions','${S[k]}')`).join(',\n   ')},
   ('place-photos','${S.pubonly}');`)
const placeRow = async (d, id) => (await q(d, 'pg', `SELECT photos, cover_image_url, status FROM public.places WHERE id='${id}'`)).rows[0]
const changeRow = async (d, id) => (await q(d, 'pg', `SELECT id, photos, submitted_by FROM public.place_photo_changes WHERE place_id='${id}'`)).rows
const req = (d, who, place, keep, news) => q(d, who, `SELECT public.request_place_photo_change('${place}'::uuid, ${arr(keep)}, ${arr(news)}) AS id`)
const appr = (d, who, id) => q(d, who, `SELECT public.approve_place_photo_change('${id}'::uuid)`)
const rejt = (d, who, id) => q(d, who, `SELECT public.reject_place_photo_change('${id}'::uuid) AS paths`)
const zero = r => ({ ok: r.ok && r.rows.length > 0, msg: r.ok ? 'affected 0 rows' : r.msg })
const move = (d, p) => q(d, 'admin', `UPDATE storage.objects SET bucket_id='place-photos' WHERE bucket_id='place-submissions' AND name='${p}' RETURNING id`).then(r => ({ ok: r.ok && r.rows.length === 1 }))
const chgCnt = (d, who, where = 'true') => q(d, who, `SELECT count(*)::int c FROM public.place_photo_changes WHERE ${where}`).then(r => r.ok ? r.rows[0].c : r.msg)

// the 20261266 battery: every case a role could try, a positive control beside every refusal
async function battery(d) {
  console.log(' direct-update lock on places.photos / cover_image_url')
  await seedPhotos(d)
  tm('owner UPDATE photos of an ACTIVE place refused', await q(d, 'cust', `UPDATE public.places SET photos=${arr([pu('x/new.jpg')])} WHERE id='${PL_A}'`), false, 'through review')
  tm('owner UPDATE cover alone refused', await q(d, 'cust', `UPDATE public.places SET cover_image_url='${pu('x/new.jpg')}' WHERE id='${PL_A}'`), false, 'through review')
  tm('owner UPDATE photos to NULL refused', await q(d, 'cust', `UPDATE public.places SET photos=NULL, cover_image_url=NULL WHERE id='${PL_A}'`), false, 'through review')
  tm('claimed-place provider_id owner UPDATE photos refused', await q(d, 'prov', `UPDATE public.places SET photos=${arr([pu('x/new.jpg')])} WHERE id='${PL_C}'`), false, 'through review')
  tm('CONTROL owner renames the active place (the lock is about photos only)', await q(d, 'cust', `UPDATE public.places SET name='renamed' WHERE id='${PL_A}' RETURNING id`).then(r => ({ ok: r.ok && r.rows.length === 1 })), true)
  tm('CONTROL owner re-sends the SAME photos (nothing distinct)', await q(d, 'cust', `UPDATE public.places SET photos=${arr(SEEDP.a)}, cover_image_url='${SEEDP.a[0]}' WHERE id='${PL_A}' RETURNING id`).then(r => ({ ok: r.ok && r.rows.length === 1 })), true)
  tm('CONTROL owner still edits photos of a PENDING place (submit / edit flow unchanged)', await q(d, 'cust', `UPDATE public.places SET photos=${arr([pu('x/p.jpg')])} WHERE id='${PL_P}' RETURNING id`).then(r => ({ ok: r.ok && r.rows.length === 1 })), true)
  tm('other customer UPDATE of the place: 0 rows (RLS)', await q(d, 'other', `UPDATE public.places SET photos=${arr([pu('x/h.jpg')])} WHERE id='${PL_A}' RETURNING id`).then(zero), false)
  tm('guest claim on the owner id: 0 rows / refused', await q(d, 'guest', `UPDATE public.places SET photos=${arr([pu('x/h.jpg')])} WHERE id='${PL_A}' RETURNING id`).then(zero), false)
  tm('anon: 0 rows / refused', await q(d, 'anon', `UPDATE public.places SET photos=${arr([pu('x/h.jpg')])} WHERE id='${PL_A}' RETURNING id`).then(zero), false)
  t('  ... and the place still has its old photos after all of those', (await placeRow(d, PL_A)).photos, SEEDP.a)
  tm('CONTROL admin UPDATE photos of an active place works', await q(d, 'admin', `UPDATE public.places SET photos=${arr([pu('x/adm.jpg')])}, cover_image_url='${pu('x/adm.jpg')}' WHERE id='${PL_A}' RETURNING id`).then(r => ({ ok: r.ok && r.rows.length === 1 })), true)
  tm('CONTROL service role (no session) UPDATE works', await q(d, 'svc', `UPDATE public.places SET photos=${arr(SEEDP.a)}, cover_image_url='${SEEDP.a[0]}' WHERE id='${PL_A}' RETURNING id`).then(r => ({ ok: r.ok && r.rows.length === 1 })), true)
  tm('CONTROL postgres (no session, a migration) UPDATE works', await q(d, 'pg', `UPDATE public.places SET photos=${arr(SEEDP.a)}, cover_image_url='${SEEDP.a[0]}' WHERE id='${PL_A}' RETURNING id`).then(r => ({ ok: r.ok && r.rows.length === 1 })), true)
  tm('places_guard_private_photos still holds: admin sets a photo still in place-submissions on an active place', await q(d, 'admin', `UPDATE public.places SET photos=${arr([pu(S.s5)])} WHERE id='${PL_A}'`), false, 'still private')
  tm('CONTROL ... and a photo that is not private goes through for the admin', await q(d, 'admin', `UPDATE public.places SET photos=${arr(SEEDP.a)} WHERE id='${PL_A}' RETURNING id`).then(r => ({ ok: r.ok && r.rows.length === 1 })), true)

  console.log(' request_place_photo_change: refusals, each with the owner working')
  await seedPhotos(d)
  tm('anon: no EXECUTE', await req(d, 'anon', PL_A, [SEEDP.a[0]], [S.s0]), false, 'permission denied')
  tm('guest claim (owner id with the guest flag) refused', await req(d, 'guest', PL_A, [SEEDP.a[0]], [S.s0]), false, 'authentication required')
  tm('service role (no session) refused', await req(d, 'svc', PL_A, [SEEDP.a[0]], [S.s0]), false)
  tm('non-owner refused (one message, no probing)', await req(d, 'other', PL_A, [SEEDP.a[0]], [S.s0]), false, 'not found or not yours')
  tm('unknown place: the same message', await req(d, 'cust', PL_NONE, [], []), false, 'not found or not yours')
  tm('place that is not active (pending) refused', await req(d, 'cust', PL_P, [], [S.s0]), false, 'only a live place')
  tm('a kept URL that is not a current photo refused', await req(d, 'cust', PL_A, [pu('seed/zzz.jpg')], []), false, 'not a current photo')
  tm('a kept URL on a foreign host refused', await req(d, 'cust', PL_A, ['https://evil.invalid/place-photos/seed/a.jpg'], []), false, 'not a current photo')
  tm('duplicate kept URLs refused', await req(d, 'cust', PL_A, [SEEDP.a[0], SEEDP.a[0]], []), false, 'distinct')
  tm('a NULL in the kept list refused', await q(d, 'cust', `SELECT public.request_place_photo_change('${PL_A}'::uuid, ARRAY[NULL]::text[], '{}'::text[])`), false, 'distinct and not empty')
  tm('a new path in ANOTHER user\'s folder refused (the object exists)', await req(d, 'cust', PL_A, [], [S.other]), false, 'upload folder')
  tm('a new path that was never uploaded refused', await req(d, 'cust', PL_A, [], [`${CUST}/1700000000001/77.jpg`]), false, 'was not uploaded')
  tm('a new path that exists only in place-photos (not in place-submissions) refused', await req(d, 'cust', PL_A, [], [S.pubonly]), false, 'was not uploaded')
  tm('a non-numeric folder segment refused', await req(d, 'cust', PL_A, [], [S.nonnum]), false, 'upload folder')
  tm('a .gif path refused (the object exists)', await req(d, 'cust', PL_A, [], [S.gif]), false, 'upload folder')
  tm('a path with a traversal refused', await req(d, 'cust', PL_A, [], [`${CUST}/1700000000001/../../${OTHER}/1700000000002/0.jpg`]), false, 'upload folder')
  tm('duplicate new paths refused', await req(d, 'cust', PL_A, [], [S.s0, S.s0]), false, 'distinct')
  tm('more than 5 photos in total refused (2 kept + 4 new)', await req(d, 'cust', PL_A, SEEDP.a, [S.s0, S.s1, S.s2, S.s3]), false, 'at most 5')
  tm('no change refused (everything kept, nothing new)', await req(d, 'cust', PL_A, SEEDP.a, []), false, 'nothing changes')
  tm('a new path equal to a kept photo\'s path refused (duplicate in the final list)', await req(d, 'cust', PL_DUP, [pu(S.dup)], [S.dup]), false, 'duplicate photo')
  tm('an empty final list refused (remove every photo)', await req(d, 'cust', PL_E, [], []), false, 'at least one photo')
  tm('CONTROL ... and with one photo left the same place can ask (positive control for the two refusals above)', await req(d, 'cust', PL_DUP, [pu(S.dup)], []).then(r => ({ ok: !r.ok && r.msg.includes('nothing changes') })), true)
  t('  ... none of those left a row behind', await chgCnt(d, 'admin'), 0)
  const ok1 = await req(d, 'cust', PL_A, [SEEDP.a[0]], [S.s0])
  tm('CONTROL the owner requests: keep one, add one', ok1, true)
  const rowA = (await changeRow(d, PL_A))[0]
  t('  ... the row carries the kept URL then the server-built URL of the new path, submitted_by = the owner', [rowA?.photos, rowA?.submitted_by, rowA?.id === ok1.rows?.[0]?.id], [[SEEDP.a[0], pu(S.s0)], CUST, true])
  const s0id = (await q(d, 'pg', `SELECT id FROM storage.objects WHERE bucket_id='place-submissions' AND name='${S.s0}'`)).rows[0]?.id
  t('  ... new_paths = the new path and new_object_ids = the storage id of that file at request time', (await q(d, 'pg', `SELECT new_paths, new_object_ids FROM public.place_photo_changes WHERE place_id='${PL_A}'`)).rows[0], { new_paths: [S.s0], new_object_ids: [s0id] })
  t('  ... the place keeps its OLD photos and cover until an admin approves', await placeRow(d, PL_A), { photos: SEEDP.a, cover_image_url: SEEDP.a[0], status: 'active' })
  tm('a second pending change for the same place refused', await req(d, 'cust', PL_A, [], [S.s1]), false, 'already waiting')
  tm('CONTROL a claimed place: the provider_id owner requests', await req(d, 'prov', PL_C, [], [S.prov]), true)
  tm('CONTROL the submitter of a place (no provider) requests', await req(d, 'other', PL_X, [], [S.other]), true)
  tm('a customer cannot request on someone else\'s place (PL_X)', await req(d, 'cust', PL_X, [], [S.s1]), false, 'not found or not yours')
  // the RPC refuses an empty list now; a row of that shape can only be written by the table owner / a migration. It is seeded
  // here so approve's empty-list branch (cover = NULL) and the row counts below stay covered.
  tm('CONTROL (table owner) a row with an empty list and no new files', await q(d, 'pg', `INSERT INTO public.place_photo_changes (place_id, submitted_by, photos, new_paths, new_object_ids) VALUES ('${PL_E}','${CUST}','{}','{}','{}')`), true)

  console.log(' place_photo_changes: who reads, who writes')
  t('owner reads its own row', await chgCnt(d, 'cust', `place_id='${PL_A}'`), 1)
  t('  ... and only its own (2 rows exist for it: PL_A and PL_E)', await chgCnt(d, 'cust'), 2)
  t('the provider reads its own row', await chgCnt(d, 'prov'), 1)
  t('CONTROL admin reads all 4', await chgCnt(d, 'admin'), 4)
  t('another customer with no change reads 0', await q(d, 'other', `SELECT count(*)::int c FROM public.place_photo_changes WHERE place_id='${PL_A}'`).then(r => r.rows?.[0]?.c), 0)
  t('guest claim on the owner id reads 0', await chgCnt(d, 'guest'), 0)
  t('guest claim on the admin id reads 0', await chgCnt(d, 'guestadmin'), 0)
  tm('anon SELECT refused', await q(d, 'anon', `SELECT count(*) FROM public.place_photo_changes`), false, 'permission denied')
  t('CONTROL service role reads all 4', await chgCnt(d, 'svc'), 4)
  t('CONTROL postgres reads all 4', await chgCnt(d, 'pg'), 4)
  tm('owner INSERT directly refused', await q(d, 'cust', `INSERT INTO public.place_photo_changes (place_id, submitted_by, photos, new_paths, new_object_ids) VALUES ('${PL_R}','${CUST}','{}','{}','{}')`), false, 'permission denied')
  tm('owner UPDATE its row directly refused', await q(d, 'cust', `UPDATE public.place_photo_changes SET photos='{}' WHERE place_id='${PL_A}'`), false, 'permission denied')
  tm('owner DELETE its row directly refused', await q(d, 'cust', `DELETE FROM public.place_photo_changes WHERE place_id='${PL_A}'`), false, 'permission denied')
  tm('admin INSERT directly refused (only the RPCs write)', await q(d, 'admin', `INSERT INTO public.place_photo_changes (place_id, submitted_by, photos, new_paths, new_object_ids) VALUES ('${PL_R}','${CUST}','{}','{}','{}')`), false, 'permission denied')
  tm('anon INSERT refused', await q(d, 'anon', `INSERT INTO public.place_photo_changes (place_id, submitted_by, photos, new_paths, new_object_ids) VALUES ('${PL_R}','${CUST}','{}','{}','{}')`), false, 'permission denied')
  t('  ... the table is unchanged by all of those', await chgCnt(d, 'pg'), 4)
  tm('table CHECK: more than 5 photos refused even for the table owner', await q(d, 'pg', `INSERT INTO public.place_photo_changes (place_id, submitted_by, photos, new_paths, new_object_ids) VALUES ('${PL_R}','${CUST}',${arr(['a', 'b', 'c', 'd', 'e', 'f'])},'{}','{}')`), false, 'check')
  tm('table CHECK: new_paths and new_object_ids of different length refused even for the table owner', await q(d, 'pg', `INSERT INTO public.place_photo_changes (place_id, submitted_by, photos, new_paths, new_object_ids) VALUES ('${PL_R}','${CUST}','{}',ARRAY['x'],'{}')`), false, 'new_lengths_check')
  tm('table UNIQUE: a second row for a place refused even for the table owner', await q(d, 'pg', `INSERT INTO public.place_photo_changes (place_id, submitted_by, photos, new_paths, new_object_ids) VALUES ('${PL_A}','${CUST}','{}','{}','{}')`), false, 'unique')

  console.log(' approve_place_photo_change')
  const idA = rowA?.id, idE = (await changeRow(d, PL_E))[0]?.id
  tm('anon: no EXECUTE', await appr(d, 'anon', idA), false, 'permission denied')
  tm('the owner refused', await appr(d, 'cust', idA), false, 'ADMIN_ONLY')
  tm('guest claim on the admin id refused', await appr(d, 'guestadmin', idA), false, 'ADMIN_ONLY')
  tm('service role (no session, not an admin) refused', await appr(d, 'svc', idA), false)
  t('  ... the place is unchanged by all of those', await placeRow(d, PL_A), { photos: SEEDP.a, cover_image_url: SEEDP.a[0], status: 'active' })
  tm('admin: unknown change id', await appr(d, 'admin', '99999999-9999-4999-8999-999999999999'), false, 'no such change')
  tm('admin refused while the new photo is still in place-submissions', await appr(d, 'admin', idA), false, 'publish photos first')
  t('  ... the place is still unchanged and the change is still pending', [(await placeRow(d, PL_A)).photos, (await changeRow(d, PL_A)).length], [SEEDP.a, 1])
  tm('CONTROL admin moves the photo to place-photos (the app admin client does this first)', await move(d, S.s0), true)
  tm('CONTROL admin approves (the moved file kept its storage id, so the id check passes)', await appr(d, 'admin', idA), true)
  t('  ... the place now has the proposed list, cover = first photo, still active', await placeRow(d, PL_A), { photos: [SEEDP.a[0], pu(S.s0)], cover_image_url: SEEDP.a[0], status: 'active' })
  t('  ... and the request row is gone', (await changeRow(d, PL_A)).length, 0)
  tm('CONTROL approving the empty list clears photos and cover', await appr(d, 'admin', idE), true)
  t('  ... photos {} and cover NULL', await placeRow(d, PL_E), { photos: [], cover_image_url: null, status: 'active' })
  tm('CONTROL the owner can ask again after an approval', await req(d, 'cust', PL_A, [SEEDP.a[0]], [S.s1]), true)
  // approve of a change whose place stopped being live
  await req(d, 'cust', PL_R, [], [S.s2])
  const idR = (await changeRow(d, PL_R))[0]?.id
  await q(d, 'pg', `UPDATE public.places SET status='rejected' WHERE id='${PL_R}'`)
  await move(d, S.s2)
  tm('approve refused when the place is no longer active', await appr(d, 'admin', idR), false, 'not live any more')
  await q(d, 'pg', `UPDATE public.places SET status='active' WHERE id='${PL_R}'`)
  tm('CONTROL ... and goes through once it is active again', await appr(d, 'admin', idR), true)

  console.log(' approve: the deleted-file and swap-after-review holes')
  await req(d, 'cust', PL_D, [], [S.dl])
  const idD = (await changeRow(d, PL_D))[0]?.id
  tm('owner deletes the private file after asking (nothing was moved)', await q(d, 'cust', `DELETE FROM storage.objects WHERE bucket_id='place-submissions' AND name='${S.dl}' RETURNING id`).then(r => ({ ok: r.ok && r.rows.length === 1 })), true)
  tm('approve refused: the new file is nowhere (a "not found" on the admin client is not a pass)', await appr(d, 'admin', idD), false, 'publish photos first')
  tm('owner uploads a file at the same path straight into place-photos (open until 20261265)', await q(d, 'cust', `INSERT INTO storage.objects (bucket_id,name) VALUES ('place-photos','${S.dl}')`), true)
  tm('approve refused again: it is a different file (other storage id)', await appr(d, 'admin', idD), false, 'publish photos first')
  t('  ... the place still has its old photos and the change is still pending', [(await placeRow(d, PL_D)).photos, (await changeRow(d, PL_D)).length], [SEEDP.d, 1])
  await req(d, 'cust', PL_S, [], [S.sw])
  const idS = (await changeRow(d, PL_S))[0]?.id
  await q(d, 'cust', `DELETE FROM storage.objects WHERE bucket_id='place-submissions' AND name='${S.sw}'`)
  tm('owner re-uploads a DIFFERENT file at the same private path after asking', await q(d, 'cust', SUB(S.sw)), true)
  tm('the admin moves what is there at that path (a legitimate-looking move)', await move(d, S.sw), true)
  tm('approve refused: the published file is not the one that was reviewed (swap after review)', await appr(d, 'admin', idS), false, 'publish photos first')
  t('  ... the place still has its old photos', (await placeRow(d, PL_S)).photos, SEEDP.s)

  console.log(' reject_place_photo_change')
  const idP = (await changeRow(d, PL_C))[0]?.id
  tm('anon: no EXECUTE', await rejt(d, 'anon', idP), false, 'permission denied')
  tm('the requester refused', await rejt(d, 'prov', idP), false, 'ADMIN_ONLY')
  tm('guest claim on the admin id refused', await rejt(d, 'guestadmin', idP), false, 'ADMIN_ONLY')
  tm('service role (no session, not an admin) refused', await rejt(d, 'svc', idP), false)
  t('  ... the change is still pending after those', (await changeRow(d, PL_C)).length, 1)
  tm('admin: unknown change id', await rejt(d, 'admin', '99999999-9999-4999-8999-999999999999'), false, 'no such change')
  await req(d, 'cust', PL_J, [SEEDP.j[0]], [S.s3, S.s4])
  const idJ = (await changeRow(d, PL_J))[0]?.id
  const rj = await rejt(d, 'admin', idJ)
  tm('CONTROL admin rejects', rj, true)
  t('  ... it returns exactly the two private paths, in order, and not the kept URL', rj.rows?.[0]?.paths, [S.s3, S.s4])
  t('  ... the place keeps its old photos and cover', await placeRow(d, PL_J), { photos: SEEDP.j, cover_image_url: SEEDP.j[0], status: 'active' })
  t('  ... the row is gone', (await changeRow(d, PL_J)).length, 0)
  t('  ... the private files are still there for the admin client to delete (the function does not touch storage)', (await q(d, 'pg', `SELECT count(*)::int c FROM storage.objects WHERE bucket_id='place-submissions' AND name IN ('${S.s3}','${S.s4}')`)).rows[0].c, 2)
  await req(d, 'cust', PL_J, [], [S.s3, S.s4])
  await move(d, S.s3)
  const idJ2 = (await changeRow(d, PL_J))[0]?.id
  t('a file already moved to place-photos is not returned for deletion', (await rejt(d, 'admin', idJ2)).rows?.[0]?.paths, [S.s4])
  t('reject of the swap case returns nothing (the private path is empty after the move) and removes the row', [(await rejt(d, 'admin', idS)).rows?.[0]?.paths, (await changeRow(d, PL_S)).length], [[], 0])
  tm('CONTROL the owner can ask again after a rejection', await req(d, 'cust', PL_J, [SEEDP.j[0]], [S.s5]), true)
  const idJ3 = (await changeRow(d, PL_J))[0]?.id
  await move(d, S.s5)
  tm('the owner puts another file at the same private path after the move', await q(d, 'cust', SUB(S.s5)), true)
  tm('approve refused while a file is left in place-submissions at a new path, even though the moved one has the right id', await appr(d, 'admin', idJ3), false, 'publish photos first')

  console.log(' catalogs (as read from pg_*, not from the file)')
  t('policies of place_photo_changes: exactly one, SELECT, authenticated', (await q(d, 'pg', `SELECT policyname, cmd, roles::text r FROM pg_policies WHERE schemaname='public' AND tablename='place_photo_changes'`)).rows, [{ policyname: 'place_photo_changes_select', cmd: 'SELECT', r: '{authenticated}' }])
  t('place_photo_changes columns, read from pg_attribute', (await q(d, 'pg', `SELECT string_agg(attname || ':' || format_type(atttypid, atttypmod), ', ' ORDER BY attnum) c FROM pg_attribute WHERE attrelid='public.place_photo_changes'::regclass AND attnum>0 AND NOT attisdropped`)).rows[0].c,
    'id:uuid, place_id:uuid, submitted_by:uuid, photos:text[], new_paths:text[], new_object_ids:uuid[], created_at:timestamp with time zone')
  t('RLS enabled on place_photo_changes', (await q(d, 'pg', `SELECT relrowsecurity FROM pg_class WHERE oid='public.place_photo_changes'::regclass`)).rows[0].relrowsecurity, true)
  t('anon holds no privilege on the table or a column; authenticated only SELECT', (await q(d, 'pg', `SELECT has_table_privilege('anon','public.place_photo_changes','SELECT,INSERT,UPDATE,DELETE') AS a, has_any_column_privilege('anon','public.place_photo_changes','SELECT,INSERT,UPDATE') AS ac,
    has_table_privilege('authenticated','public.place_photo_changes','INSERT,UPDATE,DELETE') AS w, has_any_column_privilege('authenticated','public.place_photo_changes','INSERT,UPDATE') AS wc, has_table_privilege('authenticated','public.place_photo_changes','SELECT') AS r`)).rows[0],
    { a: false, ac: false, w: false, wc: false, r: true })
  t('EXECUTE: the 3 RPCs reach authenticated and nobody via PUBLIC / anon; the trigger function reaches no app role', (await q(d, 'pg', `SELECT
    (SELECT count(*)::int FROM pg_proc p WHERE p.proname IN ('request_place_photo_change','approve_place_photo_change','reject_place_photo_change') AND has_function_privilege('authenticated', p.oid, 'EXECUTE')) AS auth_rpcs,
    (SELECT count(*)::int FROM pg_proc p, aclexplode(p.proacl) a LEFT JOIN pg_roles r ON r.oid=a.grantee WHERE p.proname IN ('request_place_photo_change','approve_place_photo_change','reject_place_photo_change','places_guard_photo_lock') AND (a.grantee=0 OR r.rolname='anon')) AS public_or_anon,
    has_function_privilege('authenticated','public.places_guard_photo_lock()','EXECUTE') AS trig_auth`)).rows[0], { auth_rpcs: 3, public_or_anon: 0, trig_auth: false })
  const trg = (await q(d, 'pg', `SELECT tgname, (tgtype & 4) <> 0 AS ins, (tgtype & 16) <> 0 AS upd, (tgtype & 2) <> 0 AS bef FROM pg_trigger WHERE tgrelid='public.places'::regclass AND NOT tgisinternal ORDER BY tgname`)).rows
  console.log(`       places triggers now: ${trg.map(r => `${r.tgname}(${r.bef ? 'BEFORE' : 'AFTER'}${r.ins ? ' INSERT' : ''}${r.upd ? ' UPDATE' : ''})`).join(', ')}`)
  t('the lock trigger fires on UPDATE only, BEFORE; the other two triggers are still there', trg.map(r => [r.tgname, r.ins, r.upd, r.bef]),
    [['places_guard_photo_lock', false, true, true], ['places_guard_private_photos', true, true, true], ['places_guard_update', false, true, true]])
}

console.log('\nPHOTO CHANGE ON A LIVE PLACE (20261266): RED FIRST, with only 20261264 applied')
{
  const d = await fresh(); for (const f of [SOC1, SOC2, P1]) await applyFile(d, dir(f))
  await seedPhotos(d)
  tm('RED owner UPDATEs photos of an ACTIVE place directly: it works (the hole)', await q(d, 'cust', `UPDATE public.places SET photos=${arr([pu('x/new.jpg')])}, cover_image_url='${pu('x/new.jpg')}' WHERE id='${PL_A}' RETURNING id`).then(r => ({ ok: r.ok && r.rows.length === 1 })), true)
  t('  ... and the live place now shows the owner\'s photo with no review', (await placeRow(d, PL_A)).photos, [pu('x/new.jpg')])
  tm('RED the claimed-place provider does the same', await q(d, 'prov', `UPDATE public.places SET photos=${arr([pu('x/n2.jpg')])} WHERE id='${PL_C}' RETURNING id`).then(r => ({ ok: r.ok && r.rows.length === 1 })), true)
  t('RED no review path exists: no table, no request / approve / reject function', (await q(d, 'pg', `SELECT to_regclass('public.place_photo_changes') IS NULL AS no_table,
    to_regprocedure('public.request_place_photo_change(uuid,text[],text[])') IS NULL AS no_request, to_regprocedure('public.approve_place_photo_change(uuid)') IS NULL AS no_approve, to_regprocedure('public.reject_place_photo_change(uuid)') IS NULL AS no_reject`)).rows[0],
    { no_table: true, no_request: true, no_approve: true, no_reject: true })
  tm('RED the request RPC call fails (does not exist)', await q(d, 'cust', `SELECT public.request_place_photo_change('${PL_A}'::uuid, '{}'::text[], '{}'::text[])`), false, 'does not exist')
  t('baseline INSERT-firing triggers on places (20261207 counts these; must not change)', (await q(d, 'pg', `SELECT count(*)::int c FROM pg_trigger WHERE tgrelid='public.places'::regclass AND NOT tgisinternal AND (tgtype & 4) <> 0`)).rows[0].c, 1)
}

console.log('\nAFTER 20261266: the full battery (owner / other customer / guest / admin / anon / service role)')
const dp = await fresh(); for (const f of [SOC1, SOC2, P1]) await applyFile(dp, dir(f))
const rpc = await applyFile(dp, dir(PC))
t('20261266 applies on 20261264, incl. its own assertions (and prints no row data)', rpc, { ok: true, msg: null })
if (!rpc.ok) { console.log(`\n${bad} FAILED (20261266 did not apply)`); process.exit(1) }
t('re-run is safe', await applyFile(dp, dir(PC)), { ok: true, msg: null })
t('INSERT-firing triggers on places unchanged by 20261266', (await q(dp, 'pg', `SELECT count(*)::int c FROM pg_trigger WHERE tgrelid='public.places'::regclass AND NOT tgisinternal AND (tgtype & 4) <> 0`)).rows[0].c, 1)
t('the base URL constant of the test = the constant in the migration', readFileSync(dir(PC), 'utf8').includes(`c_base constant text := '${BASE}'`), true)
await battery(dp)
const okMain = nOk, badMain = bad

// ── Phase 2 ──────────────────────────────────────────────────────────────────────────────────────────────
console.log('\nPHASE 2 (20261265), after 20261266 (the photo-change migration is applied first, as in the release run)')
t('refuses on a database without phase 1', (await applyFile(await fresh(), dir(P2))).msg, 'REFUSING: 20261264_events_photos_security.sql has not been applied. Nothing applied.')
t('20261266 applies on top of phase 1 (the release run applies it before phase 2)', await applyFile(d1, dir(PC)), { ok: true, msg: null })
t('verify_schema H tokens after 20261266, phase 2 still in its old state: all green', tokenSummary(await tokens(d1)), 'TTTTTTT')
const r2 = await applyFile(d1, dir(P2))
t('20261265 applies, incl. its own assertions', r2, { ok: true, msg: null })
t('re-run is safe', await applyFile(d1, dir(P2)), { ok: true, msg: null })
t('verify_schema H tokens after phase 2 (the stamp row is inserted by the file): all green', tokenSummary(await tokens(d1)), 'TTTTTTT')
tm('customer INSERT into place-photos refused now', await q(d1, 'cust', `INSERT INTO storage.objects (bucket_id,name) VALUES ('place-photos','${CUST}/1700000000000/8.jpg')`), false, 'row-level security')
tm('guest claim on the admin id refused', await q(d1, 'guestadmin', `INSERT INTO storage.objects (bucket_id,name) VALUES ('place-photos','places/g.jpg')`), false, 'row-level security')
tm('anon refused', await q(d1, 'anon', `INSERT INTO storage.objects (bucket_id,name) VALUES ('place-photos','places/a.jpg')`), false)
tm('CONTROL admin INSERT into place-photos works (the move checks it)', await q(d1, 'admin', `INSERT INTO storage.objects (bucket_id,name) VALUES ('place-photos','places/admin.jpg')`), true)
tm('CONTROL the admin MOVE still works after phase 2', await (async () => {
  await q(d1, 'cust', SUB(`${CUST}/1700000000000/10.jpg`))
  return q(d1, 'admin', `UPDATE storage.objects SET bucket_id='place-photos' WHERE bucket_id='place-submissions' AND name='${CUST}/1700000000000/10.jpg' RETURNING id`).then(r => ({ ok: r.ok && r.rows.length === 1 }))
})(), true)
tm('CONTROL owner still deletes an own-folder place-photos object (place_photos_delete)', await q(d1, 'cust', `DELETE FROM storage.objects WHERE bucket_id='place-photos' AND name LIKE '${CUST}/%' RETURNING id`).then(r => ({ ok: r.ok && r.rows.length >= 1 })), true)
t('CONTROL place-photos still public-readable', (await q(d1, 'anon', `SELECT count(*)::int c FROM storage.objects WHERE bucket_id='place-photos'`)).rows[0].c > 0, true)
t('place-photos limits', (await q(d1, 'pg', `SELECT file_size_limit, allowed_mime_types FROM storage.buckets WHERE id='place-photos'`)).rows[0], { file_size_limit: 5242880, allowed_mime_types: ['image/jpeg', 'image/png', 'image/webp'] })
t('storage.objects policy count: 6 live photo policies + 1 other + 4 net new in phase 1 = 11 (+0 in phase 2)', (await q(d1, 'pg', `SELECT count(*)::int c FROM pg_policies WHERE schemaname='storage'`)).rows[0].c, 11)

// ── Red-first mutants: each break must be refused by the migration's own assertions ──────────────────────
console.log('\nRED-FIRST MUTANTS (each must be refused by the file itself)')
const refused = async (name, file, from, to, pre = []) => {
  const d = await fresh()
  for (const f of [SOC1, SOC2, ...pre]) await applyFile(d, dir(f))
  const r = await applyFile(d, mutant(file, from, to))
  t(`${name}: refused`, r.ok, false)
  console.log(`       why: ${r.msg}`)
}
await refused('1: restrictive insert policy is permissive', P1, 'AS RESTRICTIVE FOR INSERT TO authenticated', 'AS PERMISSIVE FOR INSERT TO authenticated')
await refused('1: restrictive insert policy allows everyone', P1, 'WITH CHECK ((select public.is_admin()));\n\n-- ─── 2.', 'WITH CHECK (true);\n\n-- ─── 2.')
await refused('2: an owner edit no longer re-queues', P1, "    NEW.status := 'pending';", '    NULL;')
await refused('2: a cancelled event stays editable', P1, "  IF OLD.status = 'cancelled' THEN", "  IF false THEN")
await refused('3: source is editable', P1, "     OR NEW.last_seen_at IS DISTINCT FROM OLD.last_seen_at THEN\n    RAISE EXCEPTION 'events: source, external_id and last_seen_at are admin-only';\n  END IF;\n  IF OLD.status", "     OR false THEN\n    RAISE EXCEPTION 'events: source, external_id and last_seen_at are admin-only';\n  END IF;\n  IF OLD.status")
await refused('4: organizer_id left readable', P1, "id, organizer_name, title, description, images,", "id, organizer_id, organizer_name, title, description, images,")
await refused('4: table-level SELECT not revoked', P1, 'REVOKE SELECT ON public.events FROM anon, authenticated, PUBLIC;', '')
await refused('4: PUBLIC keeps the table grant', P1, 'REVOKE SELECT ON public.events FROM anon, authenticated, PUBLIC;', 'REVOKE SELECT ON public.events FROM anon, authenticated;\nGRANT SELECT ON public.events TO PUBLIC;')
await refused('4: admin_event_organizers open to anon', P1, 'REVOKE ALL ON FUNCTION public.admin_event_organizers(uuid[]) FROM anon;', '')
await refused('4: admin_event_organizers not gated', P1, '  IF NOT is_admin() THEN\n    RAISE EXCEPTION \'ADMIN_ONLY\';\n  END IF;\n  RETURN QUERY', '  RETURN QUERY')
await refused('4: admin_event_organizers search_path not pinned to pg_temp', P1, " SET search_path TO 'public', 'pg_temp'\nAS $function$\nBEGIN\n  IF NOT is_admin() THEN", " SET search_path TO 'public'\nAS $function$\nBEGIN\n  IF NOT is_admin() THEN")
await refused('4: my_organizer_events open to anon', P1, 'REVOKE ALL ON FUNCTION public.my_organizer_events() FROM anon;', '')
await refused('4: my_organizer_events without the uid filter (shape intact, only the behaviour assertion can see it)', P1, 'WHERE e.organizer_id = auth.uid()\n   ORDER BY', 'WHERE e.organizer_id = auth.uid() OR true\n   ORDER BY')
await refused('4: my_organizer_events without the uid filter at all', P1, 'WHERE e.organizer_id = auth.uid()\n   ORDER BY', 'WHERE true\n   ORDER BY')
await refused('4: my_organizer_events returns organizer_id', P1, 'RETURNS TABLE(id uuid, title text, description text', 'RETURNS TABLE(organizer_id uuid, id uuid, title text, description text')
await refused('4: my_organizer_events without the session gate', P1, "  IF auth.uid() IS NULL THEN\n    RAISE EXCEPTION 'my_organizer_events: authentication required';", "  IF false THEN\n    RAISE EXCEPTION 'my_organizer_events: authentication required';")
await refused('5: event-images gets a size/mime limit (would break the Gişe mirror)', P1, "-- 4b. place-submissions", "UPDATE storage.buckets SET file_size_limit = 5242880 WHERE id = 'event-images';\n-- 4b. place-submissions")
await refused('5: event-images insert not admin-only', P1, "WITH CHECK (bucket_id = 'event-images'\n              AND NOT (select public.is_anonymous_session())\n              AND (select public.is_admin()));", "WITH CHECK (bucket_id = 'event-images'\n              AND NOT (select public.is_anonymous_session()));")
await refused('5: old event-images upload policy survives', P1, 'DROP POLICY IF EXISTS "authenticated upload event images" ON storage.objects;', '')
await refused('5: place-submissions insert lacks the uid pin', P1, "AND (storage.foldername(name))[1] = (select auth.uid())::text);\nCREATE POLICY \"place_submissions_select\"", "AND true);\nCREATE POLICY \"place_submissions_select\"")
await refused('5: place-submissions insert lacks the guest guard', P1, "WITH CHECK (bucket_id = 'place-submissions'\n              AND NOT (select public.is_anonymous_session())\n              AND (storage.foldername(name))[1] = (select auth.uid())::text);", "WITH CHECK (bucket_id = 'place-submissions'\n              AND (storage.foldername(name))[1] = (select auth.uid())::text);")
await refused('5: place-submissions bucket is public', P1, "VALUES ('place-submissions', 'place-submissions', false, 5242880", "VALUES ('place-submissions', 'place-submissions', true, 5242880")
{
  const d = await fresh(); for (const f of [SOC1, SOC2]) await applyFile(d, dir(f))
  await d.exec(`INSERT INTO storage.buckets (id, name, public) VALUES ('place-submissions','place-submissions',true)`)
  t('a pre-existing PUBLIC place-submissions bucket is forced private by the file', [(await applyFile(d, dir(P1))).ok, (await q(d, 'pg', `SELECT public FROM storage.buckets WHERE id='place-submissions'`)).rows[0].public], [true, false])
}
await refused('5: move policy lets an admin move anywhere', P1, "WITH CHECK (bucket_id = 'place-photos'\n              AND NOT (select public.is_anonymous_session())\n              AND (select public.is_admin()));\n\n-- 4c.", "WITH CHECK (NOT (select public.is_anonymous_session())\n              AND (select public.is_admin()));\n\n-- 4c.")
await refused('5: a policy reaches photo-quarantine', P1, "-- 4d. A place cannot", "CREATE POLICY q_leak ON storage.objects FOR SELECT TO authenticated USING (bucket_id = 'photo-quarantine');\n-- 4d. A place cannot")
await refused('5: an unscoped permissive storage policy', P1, "-- 4d. A place cannot", "CREATE POLICY unscoped ON storage.objects FOR SELECT TO authenticated USING (true);\n-- 4d. A place cannot")
await refused('5: trigger lets a private photo go live', P1, "AND EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'place-submissions'", "AND EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'place-nowhere'")
await refused('5: trigger ignores the cover', P1, "|| ARRAY[NEW.cover_image_url]", "|| ARRAY[NULL::text]")
await refused('5: trigger only fires on status change', P1, "     AND NEW.photos IS NOT DISTINCT FROM OLD.photos\n     AND NEW.cover_image_url IS NOT DISTINCT FROM OLD.cover_image_url THEN", "     AND true THEN")
await refused('2: pin ignores a drifted ev_guard_write', P1, "'7174f9e43571794634ff3553f336d18b'", "'00000000000000000000000000000000'")
await refused('P2: place_photos_upload kept', P2, 'DROP POLICY IF EXISTS "place_photos_upload" ON storage.objects;', '', [P1])
await refused('P2: admin insert lacks is_admin', P2, "AND NOT (select public.is_anonymous_session())\n              AND (select public.is_admin()));", "AND NOT (select public.is_anonymous_session()));", [P1])
await refused('P2: place-photos limits not set', P2, "SET file_size_limit = 5242880, allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp']\n WHERE id = 'place-photos';", "SET file_size_limit = 5242880\n WHERE id = 'place-photos';", [P1])

// ── Mutants of 20261266: each break must turn the run red ─────────────────────────────────────────────────
// Two layers per mutant. (a) the file as mutated: do its OWN in-migration assertions refuse it? (b) the file as mutated with the
// verification section cut out: does the behavioural battery above go red? A mutant counts as caught when (b) is red, or (b) cannot
// even apply; (a) is reported beside it. A mutant that neither layer notices fails the run.
console.log('\nMUTANTS of 20261266 (each must turn the run red)')
const stripVerify = sql => {
  const a = sql.indexOf('-- verification:begin'), b = sql.indexOf('-- verification:end')
  if (a < 0 || b < a) throw new Error('verification markers not found')
  return sql.slice(0, a) + sql.slice(b)
}
const pcSrc = readFileSync(dir(PC), 'utf8')
const writeTmp = txt => { const p = join(mkdtempSync(join(tmpdir(), 'evp-')), PC); writeFileSync(p, txt); return p }
let mutN = 0, mutCaught = 0
const mut = async (name, from, to) => {
  if (!pcSrc.includes(from)) throw new Error(`anchor not found: ${from}`)
  mutN++
  const mutated = pcSrc.replace(from, to)
  const da = await fresh(); for (const f of [SOC1, SOC2, P1]) await applyFile(da, dir(f))
  const ra = await applyFile(da, writeTmp(mutated))
  const db = await fresh(); for (const f of [SOC1, SOC2, P1]) await applyFile(db, dir(f))
  const rb = await applyFile(db, writeTmp(stripVerify(mutated)))
  let note, red
  if (!rb.ok) { red = true; note = `does not apply even without its assertions (${rb.msg})` }
  else {
    const b0 = bad; quiet = true
    try { await battery(db); note = `battery ${bad - b0} BAD` ; red = bad - b0 > 0 }
    catch (e) { red = true; note = `battery threw: ${String(e.message || e).slice(0, 80)}` }
    finally { quiet = false; bad = b0 }
  }
  if (red) mutCaught++; else bad++
  console.log(`  ${red ? 'ok ' : 'BAD'} mutant ${mutN} (${name}): ${red ? 'RED' : 'NOT CAUGHT'}; ${note}; the file's own assertions ${ra.ok ? 'did NOT notice' : 'refused it'}`)
}
await mut('drop the lock trigger', "CREATE TRIGGER places_guard_photo_lock\n  BEFORE UPDATE ON public.places\n  FOR EACH ROW EXECUTE FUNCTION public.places_guard_photo_lock();", '')
await mut('the lock refuses admins too', "AND NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role = 'admin') THEN", 'AND true THEN')
await mut('the lock only watches photos, not the cover', "AND (NEW.photos IS DISTINCT FROM OLD.photos OR NEW.cover_image_url IS DISTINCT FROM OLD.cover_image_url)", 'AND (NEW.photos IS DISTINCT FROM OLD.photos)')
await mut('drop the owner check in the request RPC', 'IF NOT FOUND OR (v_place.submitted_by IS DISTINCT FROM v_uid AND v_place.provider_id IS DISTINCT FROM v_uid) THEN', 'IF NOT FOUND THEN')
await mut('drop the guest check in the request RPC', 'IF v_uid IS NULL OR public.is_anonymous_session() THEN\n    RAISE EXCEPTION \'request_place_photo_change', 'IF v_uid IS NULL THEN\n    RAISE EXCEPTION \'request_place_photo_change')
await mut('drop the "place is active" check in the request RPC', "IF v_place.status IS DISTINCT FROM 'active' THEN\n    RAISE EXCEPTION 'request_place_photo_change: only", "IF false THEN\n    RAISE EXCEPTION 'request_place_photo_change: only")
await mut('drop the "exists in place-submissions" check', "IF NOT FOUND THEN\n      RAISE EXCEPTION 'request_place_photo_change: a new photo was not uploaded';", "IF false THEN\n      RAISE EXCEPTION 'request_place_photo_change: a new photo was not uploaded';")
await mut('drop the own-folder / extension path check', "IF v_item !~ ('^' || v_uid::text || '/[0-9]+/[0-9]+\\.(jpg|jpeg|png|webp)$') THEN", 'IF false THEN')
await mut('a kept URL need not be a current photo', 'IF NOT (v_item = ANY (v_cur)) THEN', 'IF false THEN')
await mut('widen the SELECT policy to every authenticated', "USING (NOT (select public.is_anonymous_session())\n         AND (submitted_by = (select auth.uid()) OR (select public.is_admin())));", 'USING (true);')
await mut('SELECT policy without the guest guard', "USING (NOT (select public.is_anonymous_session())\n         AND (submitted_by", 'USING (true\n         AND (submitted_by')
await mut('authenticated can write the table (grant + policy)', 'GRANT SELECT ON public.place_photo_changes TO authenticated;', 'GRANT ALL ON public.place_photo_changes TO authenticated;\nCREATE POLICY mut_write ON public.place_photo_changes FOR ALL TO authenticated USING (true) WITH CHECK (true);')
await mut('anon keeps the table grant (default privileges not revoked)', 'REVOKE ALL ON public.place_photo_changes FROM PUBLIC, anon, authenticated;', 'REVOKE ALL ON public.place_photo_changes FROM PUBLIC, authenticated;')
await mut('drop the admin check in approve', "IF auth.uid() IS NULL OR public.is_anonymous_session() OR NOT public.is_admin() THEN\n    RAISE EXCEPTION 'approve_place_photo_change: ADMIN_ONLY';", "IF false THEN\n    RAISE EXCEPTION 'approve_place_photo_change: ADMIN_ONLY';")
await mut('drop the admin check in reject', "IF auth.uid() IS NULL OR public.is_anonymous_session() OR NOT public.is_admin() THEN\n    RAISE EXCEPTION 'reject_place_photo_change: ADMIN_ONLY';", "IF false THEN\n    RAISE EXCEPTION 'reject_place_photo_change: ADMIN_ONLY';")
await mut('approve does not wait for the photos to be published', "RAISE EXCEPTION 'approve_place_photo_change: publish photos first (a new photo is not in place-photos, or is not the file that was uploaded)';", 'NULL;')
await mut('approve without the storage id check (swap after review publishes)', 'AND o.name = n.p AND o.id = n.obj)', 'AND o.name = n.p)')
await mut('approve accepts a new file that is nowhere (deleted by the owner)', "WHERE NOT EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'place-photos' AND o.name = n.p AND o.id = n.obj)\n        OR EXISTS", "WHERE false\n        OR EXISTS")
await mut('approve ignores a file left behind in place-submissions', "\n        OR EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'place-submissions' AND o.name = n.p)\n  ) THEN", "\n  ) THEN")
await mut('request records a wrong storage id', 'v_oids := v_oids || v_oid;', 'v_oids := v_oids || gen_random_uuid();')
await mut('request allows an empty final list', 'IF cardinality(v_final) < 1 THEN', 'IF false THEN')
await mut('request allows a duplicate in the final list', "IF (SELECT count(DISTINCT f.u) FROM unnest(v_final) AS f(u)) IS DISTINCT FROM cardinality(v_final) THEN", 'IF false THEN')
await mut('the same-length CHECK is gone', "CONSTRAINT place_photo_changes_new_lengths_check\n    CHECK (cardinality(new_paths) = cardinality(new_object_ids) AND cardinality(new_paths) <= 5)", "CONSTRAINT place_photo_changes_new_lengths_check\n    CHECK (true)")
await mut('approve does not set the cover', 'SET photos = v_chg.photos, cover_image_url = v_chg.photos[1]', 'SET photos = v_chg.photos')
await mut('approve ignores a place that is no longer active', "IF v_status IS DISTINCT FROM 'active' THEN\n    RAISE EXCEPTION 'approve_place_photo_change: the place", "IF false THEN\n    RAISE EXCEPTION 'approve_place_photo_change: the place")
await mut('reject returns every proposed path, moved or not', "WHERE EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'place-submissions' AND o.name = n.p);\n  RETURN v_paths;", "WHERE true;\n  RETURN v_paths;")
console.log(`  mutants of 20261266 caught: ${mutCaught} of ${mutN}`)

console.log(`\ncounts: ok ${nOk}, BAD ${bad}, mutants of 20261266 caught ${mutCaught} of ${mutN}`)
console.log(bad ? `\n${bad} FAILED` : '\nall passed')
process.exit(bad ? 1 : 0)
