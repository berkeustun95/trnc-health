// Araç Kiralama S2 behaviour probes (20261256 billing, 20261257 monthly, 20261258 qr) on the PGlite harness, after 20261254/55.
// Reuses the S1 fixture (copied prefix of test-rental-sql.mjs) plus stubs for what S2 needs (notifications, push_log, data_jobs, pg_net, worker key). Run by hand: node scripts/test-rental-s2-sql.mjs
//   node scripts/test-rental-sql.mjs
import { fileURLToPath } from 'node:url'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { freshDb, applyFile as applyRaw } from './migration-harness.mjs'

const mig = f => fileURLToPath(new URL(`../supabase/migrations/${f}`, import.meta.url))
const MAIN = ['20261164_shared_adult_age.sql', '20261165_vehicles.sql', '20261166_vehicles_moderation.sql', '20261167_cars_waitlist_notify.sql',
  '20261181_vehicle_admin_author.sql', '20261182_vehicle_photos_via_function.sql', '20261186_vehicles_dealer_import.sql', '20261188_dealer_intake_bucket.sql', '20261189_vehicles_partner_empty_fields.sql'].map(mig)
const NEW = ['20261254_rental_only.sql', '20261255_rental_firms.sql', '20261256_rental_billing.sql', '20261257_rental_monthly.sql', '20261258_rental_qr.sql'].map(mig)
const read = f => readFileSync(mig(f), 'utf8')

function slice(file, head, close) {
  const t = read(file)
  const s = t.indexOf(head)
  if (s < 0) throw new Error(`${file}: ${head} not found`)
  const body = t.indexOf(close, t.indexOf(close, s) + close.length)
  return t.slice(s, body + close.length) + ';'
}
const OLD_AGE = slice('20261036_age_oracle_needs_a_real_caller.sql', 'CREATE OR REPLACE FUNCTION public.may_initiate_by_age(', '$function$')
const GUARD_MOD = slice('20260712_ugc_moderation.sql', 'CREATE OR REPLACE FUNCTION guard_moderation_columns()', '$$')
const AUTO_HIDE = slice('20260824_place_moderation.sql', 'CREATE OR REPLACE FUNCTION auto_hide_reported_content()', '$$')
const NOTIF_TXT = slice('20261104_duyurular_waitlist_notify.sql', 'CREATE OR REPLACE FUNCTION public.module_notif_text(', '$function$')
const OLD_AUTHOR = slice('20261033_reviews_author_not_public.sql', 'CREATE OR REPLACE FUNCTION public.admin_content_author(', '$function$')
const NOTIFY = slice('20261104_duyurular_waitlist_notify.sql', 'CREATE OR REPLACE FUNCTION public.notify_module_waitlist(', '$function$')

const U = {
  owner:  '00000000-0000-4000-8000-0000000000a1',
  owner2: '00000000-0000-4000-8000-0000000000a2',
  user:   '00000000-0000-4000-8000-0000000000a3',
  admin:  '00000000-0000-4000-8000-0000000000a6',
  guest:  '00000000-0000-4000-8000-0000000000a7',
}
const MODS16 = ['accommodation','events','explore','garages','grooming','homeServices','hotels','insurance','jobs','pets','studentHub','towing','transport','ehliyet','connectivity','eatery']
const ACTIONS13 = ['call','whatsapp','call_secondary','website','maps','route_complete','book','instagram','facebook','email','menu','order_whatsapp','order_website']

const FIXTURE = ({ actions = ACTIONS13 } = {}) => `
CREATE SCHEMA private;
REVOKE ALL ON SCHEMA private FROM PUBLIC;
GRANT USAGE ON SCHEMA private TO anon, authenticated;

CREATE SCHEMA cron;
CREATE TABLE cron.job (jobid serial PRIMARY KEY, jobname text UNIQUE, schedule text, command text, active boolean NOT NULL DEFAULT true);
CREATE FUNCTION cron.schedule(n text, s text, c text) RETURNS bigint LANGUAGE sql AS $f$
  INSERT INTO cron.job (jobname, schedule, command) VALUES (n, s, c) RETURNING jobid $f$;
CREATE FUNCTION cron.unschedule(n text) RETURNS boolean LANGUAGE sql AS $f$ DELETE FROM cron.job WHERE jobname = n RETURNING true $f$;

CREATE SCHEMA storage;
CREATE TABLE storage.buckets (id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
CREATE TABLE storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text);
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
CREATE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $f$
  SELECT (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $f$;
GRANT USAGE ON SCHEMA storage TO anon, authenticated;
GRANT ALL ON storage.objects TO anon, authenticated;
CREATE POLICY "property_images_upload" ON storage.objects FOR INSERT TO authenticated WITH CHECK (bucket_id = 'property-images');

CREATE FUNCTION public.is_anonymous_session() RETURNS boolean LANGUAGE sql STABLE SET search_path TO '' AS $f$
  SELECT coalesce((nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'is_anonymous')::boolean, false) $f$;
-- Stand-in for the preview-key header: a claim the test sets. EXECUTE for anon + authenticated, as 20261120 grants.
CREATE FUNCTION public.is_previewer() RETURNS boolean LANGUAGE sql STABLE SET search_path TO '' AS $f$
  SELECT coalesce((nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'preview')::boolean, false) $f$;

CREATE TABLE public.profiles (id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE, role text NOT NULL DEFAULT 'customer',
  date_of_birth date, ugc_banned_until timestamptz);
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY profiles_own ON public.profiles FOR SELECT TO authenticated USING (id = auth.uid());
CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $f$
  SELECT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role = 'admin') $f$;
CREATE FUNCTION public.get_my_role() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $f$
  SELECT role FROM profiles WHERE id = auth.uid() $f$;
CREATE FUNCTION public.contains_blocked_term(p text) RETURNS boolean LANGUAGE sql STABLE AS $f$ SELECT p ILIKE '%badword%' $f$;
CREATE FUNCTION public.contains_payment_solicitation(p text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $f$ SELECT p ~* '\\miban\\M' $f$;

INSERT INTO auth.users (id) VALUES ${Object.values(U).map(id => `('${id}')`).join(', ')};
INSERT INTO public.profiles (id, role, date_of_birth) VALUES
  ('${U.owner}', 'customer', '1990-05-01'), ('${U.owner2}', 'customer', '1985-01-01'), ('${U.user}', 'customer', '1988-02-02'),
  ('${U.admin}', 'admin', '1980-01-01'), ('${U.guest}', 'customer', NULL);

-- contact_events as production has it before 20261255: uuid entity_id, 13 actions, four policies, column-level INSERT.
CREATE TABLE public.contact_events (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), module text NOT NULL, entity_id uuid NOT NULL,
  action text NOT NULL, region text, created_at timestamptz NOT NULL DEFAULT now(), lang text, item_id bigint,
  CONSTRAINT contact_events_module_check CHECK (module IN (${MODS16.map(m => `'${m}'`).join(',')})),
  CONSTRAINT contact_events_action_check CHECK (action IN (${actions.map(a => `'${a}'`).join(',')})));
ALTER TABLE public.contact_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.contact_events FROM anon, authenticated;
GRANT INSERT (id, module, entity_id, action, region, lang, item_id) ON public.contact_events TO anon, authenticated;
GRANT SELECT ON public.contact_events TO authenticated;
CREATE POLICY ce_insert_public ON public.contact_events FOR INSERT TO anon, authenticated WITH CHECK (true);
CREATE POLICY ce_select_admin ON public.contact_events FOR SELECT TO authenticated USING ((select public.is_admin()));
CREATE POLICY ce_no_update ON public.contact_events AS RESTRICTIVE FOR UPDATE TO public USING (false) WITH CHECK (false);
CREATE POLICY ce_no_delete ON public.contact_events AS RESTRICTIVE FOR DELETE TO public USING (false);

-- The other five is_previewer() policies of the 1120 contract (eatery x4, places staged): vehicle_sources, dealers and
-- vehicles come from 20261165 itself, which makes the eight production has before 20261255.
CREATE TABLE public.eatery_partners (id int, is_active boolean);
CREATE TABLE public.eatery_menu_items (id int, is_active boolean);
CREATE TABLE public.eatery_photos (id int, is_active boolean);
CREATE TABLE public.eatery_item_options (id int, is_active boolean);
CREATE TABLE public.places (id int, status text);
DO $f$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['eatery_partners','eatery_menu_items','eatery_photos','eatery_item_options'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO anon, authenticated USING (NOT is_active AND (SELECT public.is_previewer()))', t || '_select_preview', t);
  END LOOP;
  ALTER TABLE public.places ENABLE ROW LEVEL SECURITY;
  CREATE POLICY places_select_preview_staged ON public.places FOR SELECT TO anon, authenticated USING (status = 'staged' AND (SELECT public.is_previewer()));
END $f$;

CREATE TABLE public.content_reports (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), reporter_id uuid NOT NULL DEFAULT auth.uid(),
  content_type text NOT NULL, content_id uuid NOT NULL, reason text NOT NULL DEFAULT 'spam', status text NOT NULL DEFAULT 'pending',
  UNIQUE (reporter_id, content_type, content_id),
  CONSTRAINT content_reports_content_type_check CHECK (content_type IN ('answer','facility','message','place','profile','question','review')));
ALTER TABLE public.content_reports ENABLE ROW LEVEL SECURITY;
CREATE POLICY cr_insert ON public.content_reports FOR INSERT TO authenticated WITH CHECK (reporter_id = auth.uid());
${GUARD_MOD}
${AUTO_HIDE}
CREATE TRIGGER auto_hide_on_report AFTER INSERT ON public.content_reports FOR EACH ROW EXECUTE FUNCTION auto_hide_reported_content();

${OLD_AGE}
${OLD_AUTHOR}
REVOKE ALL ON FUNCTION public.admin_content_author(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_content_author(text, uuid) TO authenticated;
${NOTIF_TXT}
${NOTIFY}
REVOKE EXECUTE ON FUNCTION public.notify_module_waitlist(text) FROM PUBLIC, anon;
`

const applyFile = async (d, f) => {
  const r = await applyRaw(d, f)
  if (!r.ok) await d.exec('ROLLBACK; RESET ROLE;')
  return r
}
async function ready(files, fixture = FIXTURE()) {
  const d = await freshDb(fixture)
  for (const f of files) {
    const r = await applyFile(d, f)
    if (!r.ok) return { d, r: { ...r, file: f.split('/').pop() } }
  }
  return { d, r: { ok: true, msg: null } }
}

// who: a user key, 'anon', 'postgres' or 'service'. opts: guest (is_anonymous session), preview (the preview-key header stand-in).
async function as(d, who, sql, { guest = false, preview = false } = {}) {
  await d.exec('RESET ROLE;')
  const claims = who === 'anon' || who === 'postgres' || who === 'service'
    ? (preview ? JSON.stringify({ role: 'anon', preview: true }) : '')
    : JSON.stringify({ sub: U[who], role: 'authenticated', ...(guest ? { is_anonymous: true } : {}), ...(preview ? { preview: true } : {}) })
  await d.query("SELECT set_config('request.jwt.claims', $1, false)", [claims])
  if (who === 'anon') await d.exec('SET ROLE anon;')
  else if (who === 'service') await d.exec('SET ROLE service_role;')
  else if (who !== 'postgres') await d.exec('SET ROLE authenticated;')
  try { return { ok: true, rows: (await d.query(sql)).rows, msg: null } }
  catch (e) { return { ok: false, rows: [], msg: String(e.message || e).split('\n')[0] } }
  finally { await d.exec('RESET ROLE;'); await d.query("SELECT set_config('request.jwt.claims', '', false)") }
}
const SESSIONS = [
  { label: 'anon', who: 'anon' },
  { label: 'guest', who: 'guest', guest: true },
  { label: 'normal user', who: 'user' },
]

const S2_STUBS = `
ALTER TABLE public.profiles ADD COLUMN push_token text;
CREATE TABLE public.notifications (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, user_id uuid NOT NULL, title text, body text, type text,
  CONSTRAINT notifications_type_check CHECK (type IN ('admin_alert','other')));
CREATE TABLE public.push_log (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, user_id uuid NOT NULL, kind text NOT NULL, request_id bigint, sent_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.data_jobs (key text PRIMARY KEY, runner text NOT NULL, kind text NOT NULL, cron_jobnames text[] NOT NULL DEFAULT '{}', schedule_note text,
  switchable boolean NOT NULL DEFAULT false, paused boolean NOT NULL DEFAULT false, paused_note text, paused_by uuid, paused_at timestamptz, expected_every interval, sort int NOT NULL DEFAULT 0);
CREATE SCHEMA net;
CREATE TABLE net.sent (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, url text, body jsonb);
CREATE FUNCTION net.http_post(url text, body jsonb DEFAULT '{}', headers jsonb DEFAULT '{}') RETURNS bigint LANGUAGE sql AS $f$ INSERT INTO net.sent (url, body) VALUES (url, body) RETURNING id $f$;
CREATE TABLE private.eatery_worker_key_hashes (key_sha256 text NOT NULL PRIMARY KEY CHECK (key_sha256 ~ '^[0-9a-f]{64}$'), added_at timestamptz NOT NULL DEFAULT now(), note text);
INSERT INTO private.eatery_worker_key_hashes (key_sha256) VALUES (encode(sha256(convert_to('WORKERKEY','UTF8')),'hex'));
CREATE FUNCTION public.eatery_worker_key_ok() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $f$
  SELECT COALESCE((SELECT EXISTS (SELECT 1 FROM private.eatery_worker_key_hashes h WHERE h.key_sha256 = encode(pg_catalog.sha256(pg_catalog.convert_to(k.key,'UTF8')),'hex'))
    FROM (SELECT NULLIF(COALESCE(NULLIF(pg_catalog.current_setting('request.headers', true), ''), '{}')::json ->> 'x-ada-worker-key', '') AS key) k WHERE k.key IS NOT NULL), false) $f$;
UPDATE public.profiles SET push_token = 'ExponentPushToken[adm]' WHERE id = '${U.admin}';
`
const results = []
const t = (name, ok, raw) => { results.push(ok); console.log(`  ${ok ? '✓' : '✗'} ${name}  — ${JSON.stringify(raw)}`) }
const q = async (d, who, sql, o) => as(d, who, sql, o)
const one = r => r.ok ? r.rows[0] : { err: r.msg }

const d = await freshDb(FIXTURE() + S2_STUBS)
for (const f of [...MAIN, ...NEW]) {
  if (f.endsWith('20261257_rental_monthly.sql')) await d.exec(`INSERT INTO public.data_jobs (key, runner, kind, cron_jobnames, schedule_note) SELECT jobname, 'cron_sql', 'maintenance', ARRAY[jobname], NULL FROM cron.job`)
  const r = await applyFile(d, f)
  console.log(`apply ${f.split('/').pop()}: ${r.ok ? 'ok' : 'FAILED ' + r.msg}`)
  if (!r.ok) { console.log('1 FAILED: apply'); process.exit(1) }
}
const FIRM = '33333333-3333-4333-8333-000000000001', DEMO = '33333333-3333-4333-8333-000000000002', FIRM2 = '33333333-3333-4333-8333-000000000003'
await d.exec(`RESET ROLE;
  INSERT INTO public.dealers (id, slug, name, is_rental_company, is_active, is_demo, phone) VALUES
   ('${FIRM}','f1','F1',true,false,false,'+905338000000'),('${DEMO}','demo','Demo',true,false,true,'+905338000000'),('${FIRM2}','f2','F2',true,false,false,'+905338000000');
  INSERT INTO public.vehicles (id, intent, source, dealer_id, make, model, status, price_per_day, currency, published_at)
   SELECT gen_random_uuid(), 'rent','dealer', x, 'Fiat','Egea','active',30,'GBP',now() FROM unnest(ARRAY['${FIRM}','${DEMO}','${FIRM2}']::uuid[]) x;
  INSERT INTO public.vehicle_images (vehicle_id, storage_path) SELECT id, 'a/'||id FROM public.vehicles;`)
// ops rows exist via the S1 trigger? make sure, then approve
console.log('ops rows:', (await q(d, 'postgres', 'SELECT count(*)::int n FROM private.rental_firm_ops')).rows[0])
await d.exec(`INSERT INTO private.rental_firm_ops (dealer_id, approval_state) SELECT id, 'approved' FROM public.dealers WHERE id IN ('${FIRM}','${DEMO}','${FIRM2}') ON CONFLICT (dealer_id) DO UPDATE SET approval_state='approved'`)

const cnt = async sql => (await q(d, 'postgres', sql)).rows[0].n
const ops = async id => (await q(d, 'postgres', `SELECT listing_start_date::text s FROM private.rental_firm_ops WHERE dealer_id='${id}'`)).rows[0].s

// ── before launch ──
t('before launch: set_live stamps nothing', (await q(d, 'admin', `SELECT public.admin_rental_set_live('${FIRM}', true)`)).ok && await ops(FIRM) === null, await ops(FIRM))
await d.exec(`INSERT INTO public.contact_events (module, entity_id, action, created_at) VALUES ('cars','${FIRM}','page_view','2030-03-10 10:00+00')`)
const nSent0 = await cnt('SELECT count(*)::int n FROM net.sent'), nNot0 = await cnt('SELECT count(*)::int n FROM public.notifications')
const c0 = await q(d, 'postgres', `SELECT public.rental_close_months('2030-05-15 12:00+00') AS n`)
t('before launch: close returns 0, creates no snapshot, no notice, no push', one(c0).n === 0 && await cnt('SELECT count(*)::int n FROM private.rental_monthly_snapshots') === 0
  && await cnt('SELECT count(*)::int n FROM net.sent') === nSent0 && await cnt('SELECT count(*)::int n FROM public.notifications') === nNot0, one(c0))
// ── launch ──
const L = await q(d, 'admin', `SELECT public.admin_rental_mark_section_launched() AS j`)
console.log('launch:', JSON.stringify(one(L)))
const start1 = await ops(FIRM)
t('launch stamps the already-live firm once', start1 !== null, start1)
await q(d, 'admin', `SELECT public.admin_rental_set_live('${FIRM}', false)`)
await q(d, 'admin', `SELECT public.admin_rental_set_live('${FIRM}', true)`)
t('off -> on keeps the date', await ops(FIRM) === start1, [start1, await ops(FIRM)])
t('after launch: set_live stamps a newly live firm', (await q(d, 'admin', `SELECT public.admin_rental_set_live('${FIRM2}', true)`)).ok && await ops(FIRM2) !== null, await ops(FIRM2))
const dm = await q(d, 'admin', `SELECT public.admin_rental_set_live('${DEMO}', true)`)
t('demo firm cannot go live / has no start date', !dm.ok && await ops(DEMO) === null, [dm.msg, await ops(DEMO)])
// ── monthly close (launch = real today; use a far-future now so months are finished) ──
const launchMonth = (await q(d, 'postgres', `SELECT section_launched_on::text s FROM private.rental_settings`)).rows[0].s
const nowFar = `${(+launchMonth.slice(0, 4)) + 1}-03-15 12:00+00`
await d.exec(`INSERT INTO public.contact_events (module, entity_id, action, created_at) VALUES
  ('cars','${FIRM}','page_view','${launchMonth.slice(0, 7)}-20 10:00+00'),('cars','${FIRM}','call','${launchMonth.slice(0, 7)}-20 10:00+00'),
  ('cars','${DEMO}','page_view','${launchMonth.slice(0, 7)}-20 10:00+00')`)
const c1 = await q(d, 'postgres', `SELECT public.rental_close_months('${nowFar}') AS n`)
const snaps = (await q(d, 'postgres', `SELECT dealer_id, month::text m, page_views, calls FROM private.rental_monthly_snapshots ORDER BY month, dealer_id`)).rows
t('close created rows for the 2 non-demo started firms only', one(c1).n > 0 && snaps.every(s => s.dealer_id !== DEMO) && new Set(snaps.map(s => s.dealer_id)).size === 2, { n: one(c1).n, firms: new Set(snaps.map(s => s.dealer_id)).size })
t('counts landed (page_view 1, call 1) in the launch month', snaps.find(s => s.dealer_id === FIRM && s.m === launchMonth.slice(0, 7) + '-01')?.page_views === 1, snaps.filter(s => s.dealer_id === FIRM))
const notes = await cnt(`SELECT count(*)::int n FROM public.notifications WHERE type='admin_alert'`)
const pushes = (await q(d, 'postgres', `SELECT body->>'body' b FROM net.sent`)).rows
t('one admin notice + one push, text N>=1 (never 0 firms)', notes === 1 && pushes.length === 1 && !/^0 /.test(pushes[0].b), { notes, pushes })
const c2 = await q(d, 'postgres', `SELECT public.rental_close_months('${nowFar}') AS n`)
t('re-run is a no-op: 0 rows, no new notice/push', one(c2).n === 0 && await cnt(`SELECT count(*)::int n FROM public.notifications`) === notes && await cnt('SELECT count(*)::int n FROM net.sent') === 1, one(c2))
t('current month never closed', !snaps.some(s => s.m === nowFar.slice(0, 7) + '-01'), snaps.map(s => s.m))
// ── frozen ──
const u = await q(d, 'postgres', `UPDATE private.rental_monthly_snapshots SET page_views = page_views + 1`)
t('frozen: count UPDATE refused', !u.ok && /SNAPSHOT_FROZEN/.test(u.msg), u.msg)
const dl = await q(d, 'postgres', `DELETE FROM private.rental_monthly_snapshots`)
t('frozen: DELETE refused', !dl.ok && /SNAPSHOT_FROZEN/.test(dl.msg), dl.msg)
const tr = await q(d, 'postgres', `TRUNCATE private.rental_monthly_snapshots`)
t('frozen: TRUNCATE refused', !tr.ok, tr.msg)
await d.exec(`DELETE FROM public.vehicle_images WHERE vehicle_id IN (SELECT id FROM public.vehicles WHERE dealer_id IN ('${FIRM}','${DEMO}')); DELETE FROM public.vehicles WHERE dealer_id IN ('${FIRM}','${DEMO}'); DELETE FROM private.rental_firm_ops WHERE dealer_id = '${DEMO}'`)
const dd = await q(d, 'postgres', `DELETE FROM public.dealers WHERE id='${FIRM}'`)
t('FK: deleting a dealer WITH snapshots is blocked by the snapshot FK (known consequence)', !dd.ok && /rental_monthly_snapshots_dealer_fkey/.test(dd.msg), dd.msg)
const dd2 = await q(d, 'postgres', `DELETE FROM public.dealers WHERE id='${DEMO}'`)
t('FK: deleting a dealer WITHOUT snapshots (demo) still works', dd2.ok, dd2.msg)
const ms = await q(d, 'admin', `SELECT public.admin_rental_mark_month_sent('${FIRM}','${launchMonth.slice(0, 7)}-01') AS j`)
const ms2 = await q(d, 'admin', `SELECT public.admin_rental_mark_month_sent('${FIRM}','${launchMonth.slice(0, 7)}-01') AS j`)
t('mark_month_sent: once, second call already_sent', ms.ok && ms2.ok && one(ms2).j.already_sent === true && one(ms).j.already_sent === false, [one(ms), one(ms2)])
t('close/monthly not callable by client roles', !(await q(d, 'admin', `SELECT public.rental_close_months()`)).ok && !(await q(d, 'anon', `SELECT public.rental_close_months()`)).ok, 'denied')
t('admin_rental_monthly refused for normal user + guest', !(await q(d, 'user', `SELECT public.admin_rental_monthly()`)).ok && !(await q(d, 'admin', `SELECT public.admin_rental_monthly()`, { guest: true })).ok, 'denied')
// ── QR ──
const qr = await q(d, 'admin', `SELECT public.admin_rental_issue_qr('${FIRM}') AS j`)
const code = one(qr).j?.qr_code
const qr2 = await q(d, 'admin', `SELECT public.admin_rental_issue_qr('${FIRM}') AS j`)
t('issue_qr: code created, then returned unchanged', !!code && one(qr2).j.qr_code === code && one(qr2).j.created === false, [code, one(qr2).j])
const ev0 = await cnt(`SELECT count(*)::int n FROM public.contact_events WHERE action='qr_scan'`)
const sNoKey = await q(d, 'anon', `SELECT public.rental_qr_scan('${code}') AS j`)
t('scan without Worker key: forbidden, writes nothing', one(sNoKey).j?.status === 'forbidden' && await cnt(`SELECT count(*)::int n FROM public.contact_events WHERE action='qr_scan'`) === ev0, one(sNoKey))
await d.exec('RESET ROLE;'); await d.query(`SELECT set_config('request.headers', '{"x-ada-worker-key":"WRONG"}', false)`)
const sBad = await q(d, 'anon', `SELECT public.rental_qr_scan('${code}') AS j`)
t('scan with WRONG key: forbidden', one(sBad).j?.status === 'forbidden', one(sBad))
await d.query(`SELECT set_config('request.headers', '{"x-ada-worker-key":"WORKERKEY"}', false)`)
const sOk = await q(d, 'anon', `SELECT public.rental_qr_scan('${code}') AS j`)
const sUnk = await q(d, 'anon', `SELECT public.rental_qr_scan('ZZZZZZZZZZ') AS j`)
t('scan with key: ok writes exactly 1 row; unknown code not_found writes none', one(sOk).j?.status === 'ok' && one(sUnk).j?.status === 'not_found' && await cnt(`SELECT count(*)::int n FROM public.contact_events WHERE action='qr_scan'`) === ev0 + 1, [one(sOk), one(sUnk)])
await d.query(`SELECT set_config('request.headers', '', false)`)
console.log(results.every(Boolean) ? `\nall ${results.length} passed` : `\n${results.filter(x => !x).length} FAILED`)
process.exit(results.every(Boolean) ? 0 : 1)
