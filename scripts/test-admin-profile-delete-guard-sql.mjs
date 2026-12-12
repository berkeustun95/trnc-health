// supabase/migrations/20261279_admin_profile_delete_guard.sql on the PGlite harness (PostgreSQL 18; prod is older). By hand:
//   node scripts/test-admin-profile-delete-guard-sql.mjs        (not wired into package.json, like the other admin *-sql.mjs tests)
// Evidence of: the file applies on a Supabase-shaped fixture with 20261270 under it (preflight and its own rolled-back self-test
// included), and from the OUTSIDE: an API admin cannot delete an admin row (another's or their own) and the audit rows of the
// refused admin survive; customers, guests, anon cannot reach the row; postgres, service_role, the auth.users cascade and
// delete_own_account() (as an admin) still delete it; the shapes; a second apply refuses.
// NOT evidence of: the live catalog (the policies here are copies of capture_5's, auth.users columns / pg_cron / the real
// delete_own_account body are stubs), PostgREST, or an older Postgres major.
import { fileURLToPath } from 'node:url'
import { freshDb, applyFile } from './migration-harness.mjs'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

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
const E1 = '00000000-0000-4000-8000-0000000000a1', E2 = '00000000-0000-4000-8000-0000000000a2', E3 = '00000000-0000-4000-8000-0000000000a3'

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

const EXTRA = `
CREATE FUNCTION public.delete_own_account() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'auth' AS $f$
BEGIN
  DELETE FROM profiles WHERE id = auth.uid();
  DELETE FROM auth.users WHERE id = auth.uid();
END $f$;
INSERT INTO auth.users (id, email, is_anonymous) VALUES ('${E1}', 'e1@example.invalid', false), ('${E2}', 'e2@example.invalid', false), ('${E3}', 'e3@example.invalid', false);
INSERT INTO public.profiles (id, display_name, role) VALUES ('${E1}', 'Extra Admin 1', 'admin'), ('${E2}', 'Extra Admin 2', 'admin'), ('${E3}', 'Extra Admin 3', 'admin');
`
// capture_5's policy set on profiles (DELETE ones verbatim) plus the SELECT policies a DELETE ... WHERE needs to see the row
const POLICIES = `
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY "admin delete all" ON public.profiles FOR DELETE TO public USING (is_admin());
CREATE POLICY "no_anon_delete_profiles" ON public.profiles AS RESTRICTIVE FOR DELETE TO authenticated USING ((NOT is_anonymous_session()));
CREATE POLICY "admin read all" ON public.profiles FOR SELECT TO public USING (is_admin());
CREATE POLICY "owner read" ON public.profiles FOR SELECT TO public USING ((auth.uid() = id));
`

const FILE = process.env.ADMDEL_FILE || rel('../supabase/migrations/20261279_admin_profile_delete_guard.sql')
const db = await freshDb(SEED)
const r0 = await applyFile(db, rel('../supabase/migrations/20261270_admin_users_audit_lock.sql'))
t('prerequisite 20261270 applies', r0, { ok: true, msg: null })
await db.exec(EXTRA + POLICIES)

const notices = []
const run = async (path) => {
  const sql = readFileSync(path, 'utf8').replace(/^NOTIFY pgrst.*$/m, '')
  try { await db.exec(sql, { onNotice: n => notices.push(n.message) }); return { ok: true, msg: null } }
  catch (e) { return { ok: false, msg: String(e.message || e).split('\n')[0] } }
}
const res = await run(FILE)
console.log('--- notices printed by the file (preflight, self-test steps, assertions) ---')
for (const n of notices) console.log('  ' + n)
console.log('---')
t('the file applies (preflight, self-test and assertions inside it included)', res, { ok: true, msg: null })
if (!res.ok) { console.log('FAIL (file refused)'); process.exit(1) }

const sys = async (sql) => { await db.query("SELECT set_config('request.jwt.claims', '', false)"); return db.exec(sql) }
const q = async (sql) => { await db.query("SELECT set_config('request.jwt.claims', '', false)"); return (await db.query(sql)).rows }
// like asRole but takes the whole claims object and returns the error's code / detail / hint too
const as = async (role, claims, sql) => {
  await db.exec('RESET ROLE;')
  await db.query("SELECT set_config('request.jwt.claims', $1, false)", [claims ? JSON.stringify(claims) : ''])
  await db.exec(`SET ROLE ${role};`)
  try { const r = await db.query(sql); return { ok: true, n: r.rows.length, rows: r.rows } }
  catch (e) { return { ok: false, msg: String(e.message || e).split('\n')[0], code: e.code, detail: e.detail, hint: e.hint } }
  finally { await db.exec('RESET ROLE;'); await db.query("SELECT set_config('request.jwt.claims', '', false)") }
}
const jwt = (uid, more = {}) => ({ sub: uid, role: 'authenticated', ...more })
const del = id => `DELETE FROM public.profiles WHERE id = '${id}' RETURNING id`
const exists = async id => (await q(`SELECT count(*)::int n FROM public.profiles WHERE id = '${id}'`))[0].n
const audit = async (id) => (await q(`SELECT count(*)::int n FROM private.admin_audit WHERE action = 'x_selftest' AND (actor_id = '${id}' OR target_ref = '${id}')`))[0].n

t('the in-file self-test left no audit rows (ledger row checked after the stamp)', (await q(`SELECT (SELECT count(*) FROM private.admin_audit)::int b`))[0], { b: 0 })

// the audit log rows an admin-delete would scrub (the thing the guard protects)
await sys(`INSERT INTO private.admin_audit (actor_id, action, target_kind, target_ref) VALUES ('${B}', 'x_selftest', 'user', '${D}'), ('${A}', 'x_selftest', 'user', '${B}')`)
t('audit fixture in (two rows name admin B)', await audit(B), 2)

// REFUSALS
const r1 = await as('authenticated', jwt(A), del(B))
t('admin -> another admin: refused ADMIN_PROFILE_DELETE / P0001, with detail and hint', [r1.ok, r1.msg, r1.code, /cannot be deleted through the app API/.test(r1.detail || ''), /delete_own_account/.test(r1.hint || '')], [false, 'ADMIN_PROFILE_DELETE', 'P0001', true, true])
t('... the admin row and its audit rows are still there (the AFTER DELETE scrub did not run)', [await exists(B), await audit(B)], [1, 2])
const r2 = await as('authenticated', jwt(A), del(A))
t('admin -> OWN row: refused ADMIN_PROFILE_DELETE', [r2.ok, r2.msg, r2.code], [false, 'ADMIN_PROFILE_DELETE', 'P0001'])
t('... still there', [await exists(A), await audit(A)], [1, 1])
const r3 = await as('authenticated', jwt(A), `DELETE FROM public.profiles WHERE role = 'admin' RETURNING id`)
t('admin -> a bulk delete of all admins: refused, nothing deleted', [r3.ok, r3.msg, (await q(`SELECT count(*)::int n FROM public.profiles WHERE role = 'admin'`))[0].n], [false, 'ADMIN_PROFILE_DELETE', 5])

// rows the policies hide
const r4 = await as('authenticated', jwt(C), del(A))
t('customer -> admin row: 0 rows, still there', [r4.ok, r4.n, await exists(A)], [true, 0, 1])
const r5 = await as('authenticated', jwt(G, { is_anonymous: true }), del(A))
t('guest (is_anonymous) -> admin row: 0 rows, still there', [r5.ok, r5.n, await exists(A)], [true, 0, 1])
const r6 = await as('authenticated', jwt(A, { is_anonymous: true }), del(B))
t('admin JWT with the guest flag -> admin row: 0 rows (no_anon_delete_profiles), still there', [r6.ok, r6.n, await exists(B)], [true, 0, 1])
const r7 = await as('anon', null, del(A))
t('anon role -> admin row: 0 rows or permission denied, still there', [r7.ok ? r7.n === 0 : /permission denied/.test(r7.msg), await exists(A)], [true, 1])

// POSITIVE CONTROLS (the same statements that are refused above, by roles that must still work)
const p1 = await as('authenticated', jwt(A), del(D))
t('CONTROL admin -> a customer row: exactly 1 row, gone', [p1.ok, p1.n, await exists(D)], [true, 1, 0])
const p2 = await as('postgres', null, del(B))
t('CONTROL postgres (no JWT) -> an admin row: 1 row, gone, and the scrub ran (the log no longer names that admin)', [p2.ok, p2.n, await exists(B), await audit(B)], [true, 1, 0, 0])
const p3 = await as('service_role', null, del(E1))
t('CONTROL service_role -> an admin row: 1 row, gone', [p3.ok, p3.n, await exists(E1)], [true, 1, 0])
await sys(`DELETE FROM auth.users WHERE id = '${E2}'`)
t('CONTROL auth.users delete of an admin cascades to the profile', await exists(E2), 0)
const p4 = await as('authenticated', jwt(E3), 'SELECT public.delete_own_account()')
t('CONTROL an admin runs delete_own_account(): ok, profile and auth.users row gone', [p4.ok, await exists(E3), (await q(`SELECT count(*)::int n FROM auth.users WHERE id = '${E3}'`))[0].n], [true, 0, 0])
await sys(`UPDATE public.profiles SET role = 'customer' WHERE id = '${C}'`)
const p5 = await as('authenticated', jwt(A), del(C))
t('CONTROL a demoted admin (now customer) is deletable by an admin: 1 row', [p5.ok, p5.n], [true, 1])

// shapes
t('function: INVOKER, owner postgres, empty search_path, no client EXECUTE', (await q(`SELECT NOT p.prosecdef AS inv, pg_get_userbyid(p.proowner) AS o, p.proconfig @> ARRAY['search_path=""'] AS sp,
  has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE') OR has_function_privilege('service_role', p.oid, 'EXECUTE') AS client
  FROM pg_proc p WHERE p.oid = to_regprocedure('private.guard_admin_profile_delete()')`))[0], { inv: true, o: 'postgres', sp: true, client: false })
t('trigger definition', (await q(`SELECT pg_get_triggerdef(oid) d FROM pg_trigger WHERE tgname = 'guard_admin_profile_delete'`))[0].d,
  'CREATE TRIGGER guard_admin_profile_delete BEFORE DELETE ON public.profiles FOR EACH ROW EXECUTE FUNCTION private.guard_admin_profile_delete()')
t('"admin delete all" is still there, unchanged', (await q(`SELECT permissive, cmd FROM pg_policies WHERE tablename = 'profiles' AND policyname = 'admin delete all'`)), [{ permissive: 'PERMISSIVE', cmd: 'DELETE' }])

// a second apply refuses (the preflight sees its own objects)
const again = await run(FILE)
t('a second apply refuses and changes nothing', [again.ok, /REFUSING/.test(again.msg || '')], [false, true])

console.log(fail ? `FAIL (${fail})` : 'ALL PASS')
process.exit(fail ? 1 : 0)
