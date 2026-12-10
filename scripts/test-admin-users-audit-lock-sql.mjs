// supabase/migrations/20261270_admin_users_audit_lock.sql on the PGlite harness (PostgreSQL 18; prod is older). By hand:
//   node scripts/test-admin-users-audit-lock-sql.mjs
// Evidence of: the file applies cleanly on a Supabase-shaped fixture (its own in-file self-test included), the provider lock,
// the admin gate on every function, the audit scrub on a REAL profile delete (and that a failing scrub cannot block it).
// NOT evidence of: the live catalog (the real handle_new_user / RLS / auth.users columns / pg_cron are stubs here).
import { fileURLToPath } from 'node:url'
import { freshDb, applyFile, asRole } from './migration-harness.mjs'

const rel = p => fileURLToPath(new URL(p, import.meta.url))
let fail = 0
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  ${ok ? '✓' : '✗'} ${name}: ${JSON.stringify(got)}${ok ? '' : `  WANT ${JSON.stringify(want)}`}`)
}

const A = '00000000-0000-4000-8000-00000000000a', B = '00000000-0000-4000-8000-00000000000b'
const C = '00000000-0000-4000-8000-00000000000c', D = '00000000-0000-4000-8000-00000000000d'
const G = '00000000-0000-4000-8000-0000000000e0', P = '00000000-0000-4000-8000-0000000000f0'

const SEED = `
CREATE SCHEMA private;
GRANT USAGE ON SCHEMA private TO anon, authenticated, service_role;
CREATE SCHEMA cron;
CREATE TABLE cron.job (jobid serial, jobname text, schedule text, command text, active boolean DEFAULT true);
CREATE FUNCTION cron.schedule(n text, s text, c text) RETURNS bigint LANGUAGE sql AS $$ INSERT INTO cron.job (jobname, schedule, command) VALUES (n, s, c) RETURNING jobid::bigint $$;
CREATE FUNCTION cron.unschedule(n text) RETURNS boolean LANGUAGE sql AS $$ DELETE FROM cron.job WHERE jobname = n RETURNING true $$;
ALTER TABLE auth.users ADD COLUMN email text, ADD COLUMN is_anonymous boolean NOT NULL DEFAULT false,
  ADD COLUMN created_at timestamptz DEFAULT now(), ADD COLUMN last_sign_in_at timestamptz;
CREATE TABLE auth.sessions (id uuid DEFAULT gen_random_uuid(), user_id uuid, user_agent text, created_at timestamptz DEFAULT now(), updated_at timestamptz);
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb) $$;
GRANT EXECUTE ON FUNCTION auth.jwt() TO anon, authenticated, service_role;
CREATE TABLE public.profiles (id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE, display_name text,
  role text NOT NULL DEFAULT 'customer' CHECK (role IN ('customer','provider','admin','organizer','estate_agent','home_service_provider')),
  ugc_banned_until timestamptz);
CREATE FUNCTION public.get_my_role() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$ SELECT role FROM profiles WHERE id = auth.uid() $$;
CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $$ select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin') $$;
CREATE FUNCTION public.is_anonymous_session() RETURNS boolean LANGUAGE sql STABLE SET search_path TO '' AS $$ SELECT coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) $$;
CREATE FUNCTION public.guard_profile_ban_column() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF get_my_role() = 'admin' THEN RETURN NEW; END IF;
  IF NEW.ugc_banned_until IS DISTINCT FROM OLD.ugc_banned_until THEN RAISE EXCEPTION 'ugc_banned_until is admin-only'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_profile_ban BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.guard_profile_ban_column();
CREATE TABLE public.content_reports (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), reporter_id uuid NOT NULL, content_type text NOT NULL,
  content_id uuid NOT NULL, status text NOT NULL DEFAULT 'pending');
CREATE TABLE public.reviews (id uuid PRIMARY KEY, customer_id uuid);
CREATE TABLE public.questions (id uuid PRIMARY KEY, customer_id uuid);
CREATE TABLE public.answers (id uuid PRIMARY KEY, provider_id uuid);
CREATE TABLE public.facilities (id uuid PRIMARY KEY, provider_id uuid);
CREATE TABLE public.places (id uuid PRIMARY KEY, submitted_by uuid);
CREATE TABLE public.messages (id uuid PRIMARY KEY, sender_id uuid);
CREATE TABLE public.vehicles (id uuid PRIMARY KEY, owner_id uuid);
CREATE TABLE public.marketplace_listings (id uuid PRIMARY KEY, owner_id uuid);
CREATE TABLE public.data_jobs (key text PRIMARY KEY, runner text NOT NULL, kind text NOT NULL, cron_jobnames text[] NOT NULL DEFAULT '{}',
  schedule_note text, switchable boolean NOT NULL DEFAULT false, paused boolean NOT NULL DEFAULT false, expected_every interval, sort int NOT NULL DEFAULT 0);
INSERT INTO auth.users (id, email, is_anonymous) VALUES
  ('${A}', 'a@example.invalid', false), ('${B}', 'b@example.invalid', false), ('${C}', 'c@example.invalid', false),
  ('${D}', 'd@example.invalid', false), ('${G}', NULL, true), ('${P}', 'p@example.invalid', false);
INSERT INTO public.profiles (id, display_name, role) VALUES
  ('${A}', 'Alice Admin', 'admin'), ('${B}', 'Bob Admin', 'admin'), ('${C}', 'Cem Customer', 'customer'),
  ('${D}', 'Deniz Customer', 'customer'), ('${G}', NULL, 'customer'), ('${P}', 'Pınar Provider', 'estate_agent');
INSERT INTO auth.sessions (user_id, user_agent, created_at) VALUES ('${C}', 'okhttp/4.12.0', now() - interval '2 days'),
  ('${C}', 'ADA/1 CFNetwork/1494 Darwin/23', now() - interval '1 day');
-- C authored a review that D reported; C reported something of its own.
INSERT INTO public.reviews VALUES ('00000000-0000-4000-8000-0000000000a1', '${C}');
INSERT INTO public.content_reports (reporter_id, content_type, content_id, status) VALUES
  ('${D}', 'review', '00000000-0000-4000-8000-0000000000a1', 'pending'),
  ('${C}', 'review', '00000000-0000-4000-8000-0000000000a2', 'actioned');
`

const db = await freshDb(SEED)
const res = await applyFile(db, rel('../supabase/migrations/20261270_admin_users_audit_lock.sql'))
t('the file applies (self-test and assertions inside it included)', res, { ok: true, msg: null })
if (!res.ok) { console.log('FAIL (file refused)'); process.exit(1) }

const sys = async (sql) => { await db.query("SELECT set_config('request.jwt.claims', '', false)"); return db.exec(sql) }  // asRole leaves its claims behind
const q = async (sql) => { await db.query("SELECT set_config('request.jwt.claims', '', false)"); return (await db.query(sql)).rows }
const asAdmin = (sql, uid = A) => asRole(db, 'authenticated', uid, sql)

t('the self-test left no audit rows', (await q('SELECT count(*)::int n FROM private.admin_audit'))[0].n, 0)
t('the migration ledger row is in', (await q(`SELECT count(*)::int n FROM public.schema_migrations_applied WHERE filename = '20261270_admin_users_audit_lock.sql'`))[0].n, 1)

// the card: reports side by side, platform from the newest session
const card = await asAdmin(`SELECT public.admin_user_card('${C}') AS c`)
t('card of C: reports_against 1 pending, reports_filed 1 (actioned), platform ios (newest session), e-mail present',
  [card.rows[0].c.reports_against, card.rows[0].c.reports_filed, card.rows[0].c.platform, card.rows[0].c.email],
  [{ total: 1, pending: 1 }, { total: 1, pending: 0 }, 'ios', 'c@example.invalid'])
const cardD = await asAdmin(`SELECT public.admin_user_card('${D}') AS c`)
t('card of D: nothing against, one filed, platform unknown (no session)', [cardD.rows[0].c.reports_against.total, cardD.rows[0].c.reports_filed.total, cardD.rows[0].c.platform], [0, 1, 'unknown'])
const find = await asAdmin(`SELECT public.admin_find_users('deniz') AS r`)
t('find by name (case-insensitive)', find.rows[0].r.map(x => x.id), [D])
const findP = await asAdmin(`SELECT public.admin_find_users('%') AS r`)
t('find: a bare % matches nothing (escaped), and is under the 2-character floor anyway', findP.rows[0].r, [])
const findU = await asAdmin(`SELECT public.admin_find_users('_e') AS r`)
t('find: an underscore is literal (no wildcard match on "_e")', findU.rows[0].r, [])
const rs = await asAdmin(`SELECT public.admin_recent_signups(50) AS r`)
t('recent signups exclude guests', rs.rows[0].r.some(x => x.id === G), false)

// who can call what
for (const [who, uid, role] of [['anon', null, 'anon'], ['customer', C, 'authenticated'], ['provider', P, 'authenticated']]) {
  const r = await asRole(db, role, uid, `SELECT public.admin_find_users('de')`)
  t(`${who} cannot call admin_find_users`, [r.ok, /NOT_ADMIN|permission denied/.test(r.msg || '')], [false, true])
}
t('positive control: an admin can', (await asAdmin(`SELECT 1 AS x FROM (SELECT public.admin_find_users('de')) s`)).ok, true)

// the lock through the real roles
const lock = (uid, sql) => asRole(db, 'postgres', uid, sql)
t('admin cannot demote a provider row', (await lock(A, `UPDATE public.profiles SET role = 'customer' WHERE id = '${P}'`)).msg, 'PROVIDER_LOCKED')
t('admin cannot ban a provider row', (await lock(A, `UPDATE public.profiles SET ugc_banned_until = now() + interval '1 day' WHERE id = '${P}'`)).msg, 'PROVIDER_LOCKED')
t('no JWT (system context) can change a provider row', (await lock(null, `UPDATE public.profiles SET role = 'customer' WHERE id = '${P}'`)).ok, true)
t('... and the row now reads customer', (await q(`SELECT role FROM public.profiles WHERE id = '${P}'`))[0].role, 'customer')
await sys(`UPDATE public.profiles SET role = 'estate_agent' WHERE id = '${P}'`)
t('admin can still move a customer to a provider role', (await lock(A, `UPDATE public.profiles SET role = 'home_service_provider' WHERE id = '${D}'`)).ok, true)
await sys(`UPDATE public.profiles SET role = 'customer' WHERE id = '${D}'`)

// the role / block functions end to end
t('promote D', (await asAdmin(`SELECT public.admin_set_user_role('${D}', 'admin') AS r`)).rows[0].r, { role: 'admin', changed: true })
t('D (now admin) can use the admin functions', (await asAdmin(`SELECT public.admin_audit_recent(10) AS r`, D)).ok, true)
t('demote D', (await asAdmin(`SELECT public.admin_set_user_role('${D}', 'customer') AS r`)).rows[0].r, { role: 'customer', changed: true })
t('D lost access again (the control for the line above)', (await asAdmin(`SELECT public.admin_audit_recent(10) AS r`, D)).msg, 'NOT_ADMIN')
t('block C for 7 days', (await asAdmin(`SELECT public.admin_set_user_blocked('${C}', '7d') AS r`)).ok, true)
t('C reads blocked', (await asAdmin(`SELECT (public.admin_user_card('${C}') ->> 'blocked') AS b`)).rows[0].b, 'true')
await asAdmin(`SELECT public.admin_set_user_blocked('${C}', 'none')`)
const audit = (await asAdmin(`SELECT public.admin_audit_recent(10) AS r`)).rows[0].r
t('audit: four rows, newest first, with from/to and duration details, no ids inside detail',
  [audit.length, audit.map(x => x.action), JSON.stringify(audit.map(x => x.detail)).includes(C)],
  [4, ['set_blocked', 'set_blocked', 'set_role', 'set_role'], false])

// the audit table through the real roles
for (const role of ['anon', 'authenticated', 'service_role']) {
  const r = await asRole(db, role, null, 'SELECT 1 FROM private.admin_audit')
  t(`${role} cannot read private.admin_audit`, /permission denied/.test(r.msg || ''), true)
}

// the scrub on a REAL delete, then the swallow
await sys(`INSERT INTO private.admin_audit (actor_id, action, target_kind, target_ref) VALUES
  ('${P}', 'selftest', 'user', '${P}'), ('${A}', 'selftest', 'user', '${P}'), ('${A}', 'selftest', 'user', '${A}')`)
await sys(`DELETE FROM public.profiles WHERE id = '${P}'`)
t('a profile delete nulls the person out of the log',
  (await q(`SELECT count(*)::int n FROM private.admin_audit WHERE action = 'selftest' AND (actor_id = '${P}' OR target_ref = '${P}')`))[0].n, 0)
t('... and keeps the rows that name other people', (await q(`SELECT count(*)::int n FROM private.admin_audit WHERE action = 'selftest' AND actor_id = '${A}'`))[0].n, 2)
await sys('ALTER TABLE private.admin_audit RENAME TO admin_audit_moved')
const del = await asRole(db, 'postgres', null, `DELETE FROM public.profiles WHERE id = '${D}'`)
t('a scrub that FAILS (log table missing) cannot block the delete', del.ok, true)
await sys('ALTER TABLE private.admin_audit_moved RENAME TO admin_audit')

// retention
const cron = await q(`SELECT schedule, btrim(command) AS c FROM cron.job WHERE jobname = 'purge-admin-audit'`)
t('retention job', cron, [{ schedule: '47 3 * * *', c: "DELETE FROM private.admin_audit WHERE at < now() - interval '12 months'" }])
await sys(`INSERT INTO private.admin_audit (at, action, target_kind) VALUES (now() - interval '13 months', 'old_row', 'user'), (now() - interval '11 months', 'young_row', 'user')`)
await sys(cron[0].c)
t('the delete takes the 13-month row and keeps the 11-month row', (await q(`SELECT action FROM private.admin_audit WHERE action IN ('old_row','young_row')`)).map(x => x.action), ['young_row'])

// a second apply refuses (re-run safety is the in-file pre-state check)
const again = await applyFile(db, rel('../supabase/migrations/20261270_admin_users_audit_lock.sql'))
t('a second apply refuses and changes nothing', [again.ok, /REFUSING/.test(again.msg || '')], [false, true])

console.log(fail ? `FAIL (${fail})` : 'ALL PASS')
process.exit(fail ? 1 : 0)
