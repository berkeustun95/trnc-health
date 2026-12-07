// 20261264 (events + photos security, phase 1) and 20261265 (phase 2) against the PGlite harness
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
const P1 = '20261264_events_photos_security.sql', P2 = '20261265_place_photos_admin_insert.sql'
const CUST = '00000000-0000-4000-8000-000000000001', OTHER = '00000000-0000-4000-8000-000000000002',
      ADMIN = '00000000-0000-4000-8000-000000000004'
const E_APP = '11111111-1111-4111-8111-111111111111', E_CX = '22222222-2222-4222-8222-222222222222',
      E_PEND = '33333333-3333-4333-8333-333333333333', E_ADM = '44444444-4444-4444-8444-444444444444',
      E_ARCHIVED = '55555555-5555-4555-8555-555555555555'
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
INSERT INTO auth.users (id, is_anonymous) VALUES ('${CUST}',false),('${OTHER}',false),('${ADMIN}',false);
INSERT INTO public.profiles (id, role, full_name, phone) VALUES ('${CUST}','customer','Cust Person','+90 500 000 0001'),('${OTHER}','customer','Other',NULL),('${ADMIN}','admin','Admin',NULL);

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

let bad = 0
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) bad++
  console.log(`  ${ok ? 'ok ' : 'BAD'} ${name}  got ${JSON.stringify(got)}${ok ? '' : `, want ${JSON.stringify(want)}`}`)
}
const tm = (name, r, wantOk, msgPart) => {
  const got = r.ok ? 'ok' : r.msg
  const ok = r.ok === wantOk && (wantOk || !msgPart || String(r.msg).includes(msgPart))
  if (!ok) bad++
  console.log(`  ${ok ? 'ok ' : 'BAD'} ${name}  got ${JSON.stringify(got)}, want ${wantOk ? 'ok' : `refusal${msgPart ? ` containing "${msgPart}"` : ''}`}`)
}
const applyFile = async (d, p) => { const r = await applyRaw(d, p); if (!r.ok) await d.exec('ROLLBACK;').catch(() => {}); return r }
const mutant = (file, from, to) => {
  const sql = readFileSync(dir(file), 'utf8')
  if (!sql.includes(from)) throw new Error(`anchor not found: ${from}`)
  const p = join(mkdtempSync(join(tmpdir(), 'evp-')), file)
  writeFileSync(p, sql.replace(from, to)); return p
}
// who: 'anon' | 'cust' | 'other' | 'admin' | 'guest' (customer id carrying the guest claim) | 'guestadmin' | 'pg' (postgres)
const q = async (d, who, sql) => {
  await d.exec('RESET ROLE;')
  if (who === 'pg') { await d.query("SELECT set_config('request.jwt.claims','',false)"); }
  else {
    const claims = who === 'anon' ? '' : JSON.stringify({
      sub: { cust: CUST, other: OTHER, admin: ADMIN, guest: CUST, guestadmin: ADMIN }[who], role: 'authenticated',
      ...(who.startsWith('guest') ? { is_anonymous: true } : {}) })
    await d.query("SELECT set_config('request.jwt.claims', $1, false)", [claims])
    await d.exec(`SET ROLE ${who === 'anon' ? 'anon' : 'authenticated'};`)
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
  tm('anon has the column privilege (table-level)', await q(d, 'pg', `SELECT has_column_privilege('anon','public.events','organizer_id','SELECT') AS x`), true)
  tm('customer can INSERT into event-images (own folder, no admin)', await q(d, 'cust', `INSERT INTO storage.objects (bucket_id,name) VALUES ('event-images','events/${CUST}/a.jpg')`), true)
  tm('customer can INSERT into place-photos (any path)', await q(d, 'cust', `INSERT INTO storage.objects (bucket_id,name) VALUES ('place-photos','${PATH}')`), true)
  t('verify_schema H tokens of this release (a b c d 1265-state) on the unmigrated fixture: all red except the phase-2 old-state one', tokenSummary(await tokens(d)), 'FFFFT')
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
t('verify_schema H tokens after phase 1: all five green (phase-2 token in its not-applied state)', tokenSummary(await tokens(d1)), 'TTTTT')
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

// ── Phase 2 ──────────────────────────────────────────────────────────────────────────────────────────────
console.log('\nPHASE 2 (20261265)')
t('refuses on a database without phase 1', (await applyFile(await fresh(), dir(P2))).msg, 'REFUSING: 20261264_events_photos_security.sql has not been applied. Nothing applied.')
const r2 = await applyFile(d1, dir(P2))
t('20261265 applies, incl. its own assertions', r2, { ok: true, msg: null })
t('re-run is safe', await applyFile(d1, dir(P2)), { ok: true, msg: null })
t('verify_schema H tokens after phase 2 (ledger row present in the harness? stamp inserted by the file): all green', tokenSummary(await tokens(d1)), 'TTTTT')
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

console.log(bad ? `\n${bad} FAILED` : '\nall passed')
process.exit(bad ? 1 : 0)
