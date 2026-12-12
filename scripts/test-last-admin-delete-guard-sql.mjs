// supabase/migrations/20261281_last_admin_delete_guard.sql on the PGlite harness (PostgreSQL 18; prod is older). By hand:
//   node scripts/test-last-admin-delete-guard-sql.mjs        (not wired into package.json, like the other admin *-sql.mjs tests)
//   LASTADM_FILE=<mutated copy> node scripts/test-last-admin-delete-guard-sql.mjs      (red-first runs)
// Evidence of: the file applies on a Supabase-shaped fixture (20261270, 20261279, 20261280 under it, and the REAL 20261004 delete_own_account
// body, read from that file, as the function it replaces), preflight and its own rolled-back self-test included; and from the OUTSIDE: the last
// admin is refused with LAST_ADMIN / P0001 / the hint and keeps profile and auth.users row, an admin with another admin present, a customer, a
// partner and a guest still delete; the EXECUTE grants are unchanged; a second apply refuses.
// NOT evidence of: the live catalog (policies are copies of capture_5's, auth.users columns / pg_cron are stubs, the tables the body deletes from
// are stubs), PostgREST, concurrency (the demote / delete deadlock is accepted), or an older Postgres major.
import { fileURLToPath } from 'node:url'
import { freshDb, applyFile } from './migration-harness.mjs'
import { readFileSync } from 'node:fs'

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

const OLD1004 = readFileSync(rel('../supabase/migrations/20261004_appointments_removal.sql'), 'utf8')
  .match(/CREATE OR REPLACE FUNCTION public\.delete_own_account\(\)[\s\S]*?AS \$function\$([\s\S]*?)\$function\$;/)[1]
const EXTRA = `
CREATE TABLE public.notifications (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid);
CREATE FUNCTION public.delete_own_account() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'auth' AS $function$${OLD1004}$function$;
REVOKE ALL ON FUNCTION public.delete_own_account() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.delete_own_account() TO authenticated, service_role;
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

const FILE = process.env.LASTADM_FILE || rel('../supabase/migrations/20261281_last_admin_delete_guard.sql')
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
t('prerequisite 20261279 applies', await run(rel('../supabase/migrations/20261279_admin_profile_delete_guard.sql')), { ok: true, msg: null })
t('prerequisite 20261280 applies', await run(rel('../supabase/migrations/20261280_remove_admin_delete_all.sql')), { ok: true, msg: null })

const sys = async (sql) => { await db.query("SELECT set_config('request.jwt.claims', '', false)"); return db.exec(sql) }
const q = async (sql) => { await db.query("SELECT set_config('request.jwt.claims', '', false)"); return (await db.query(sql)).rows }
const as = async (role, claims, sql) => {
  await db.exec('RESET ROLE;')
  await db.query("SELECT set_config('request.jwt.claims', $1, false)", [claims ? JSON.stringify(claims) : ''])
  await db.exec(`SET ROLE ${role};`)
  try { const r = await db.query(sql); return { ok: true, n: r.rows.length, rows: r.rows } }
  catch (e) { return { ok: false, msg: String(e.message || e).split('\n')[0], code: e.code, hint: e.hint } }
  finally { await db.exec('RESET ROLE;'); await db.query("SELECT set_config('request.jwt.claims', '', false)") }
}
const jwt = (uid, more = {}) => ({ sub: uid, role: 'authenticated', ...more })
const exists = async id => (await q(`SELECT count(*)::int n FROM public.profiles WHERE id = '${id}'`))[0].n
const authExists = async id => (await q(`SELECT count(*)::int n FROM auth.users WHERE id = '${id}'`))[0].n
const ACL = `SELECT COALESCE(string_agg(CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END || ':' || a.privilege_type, ', ' ORDER BY 1), 'none') acl
  FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = 'public.delete_own_account()'::regprocedure`
const SRC = `SELECT prosrc s, prosecdef d, pg_get_userbyid(proowner) o, proconfig::text c FROM pg_proc WHERE oid = 'public.delete_own_account()'::regprocedure`

const pre = (await q(SRC))[0]
t('fixture: the harness function body is the 20261004 body verbatim (no guard yet)', [pre.s === OLD1004, pre.s.includes('LAST_ADMIN')], [true, false])
const aclBefore = (await q(ACL))[0].acl
console.log('  proconfig rendering of the fixture: ' + pre.c + '   ACL before: ' + aclBefore)

notices.length = 0
const res = await run(FILE)
console.log('--- notices printed by the file (preflight, self-test steps, assertions) ---')
for (const n of notices) console.log('  ' + n)
console.log('---')
t('the file applies (preflight, self-test and assertions inside it included)', res, { ok: true, msg: null })
if (!res.ok) { console.log('FAIL (file refused)'); process.exit(1) }

t('the in-file self-test left no fabricated rows and no audit rows', [(await q(`SELECT count(*)::int b FROM auth.users WHERE email LIKE 'selftest-%'`))[0].b, (await q(`SELECT count(*)::int b FROM private.admin_audit`))[0].b], [0, 0])
const after = (await q(SRC))[0]
t('end state: guard in prosrc, DEFINER, owner postgres, search_path, EXECUTE grants unchanged',
  [after.s.includes('private.admin_would_leave_no_admin(auth.uid())'), after.s.includes("RAISE EXCEPTION 'LAST_ADMIN'"), after.s.includes('DELETE FROM auth.users'), after.s.includes('FROM appointments'), after.d, after.o, after.c, (await q(ACL))[0].acl === aclBefore],
  [true, true, true, false, true, 'postgres', pre.c, true])
t('the new body is the old body plus the guard (everything else verbatim)',
  after.s.replace(/  -- 20261281[\s\S]*?  END IF;\n\n/, '').replace('  v_role text;\n', '') === OLD1004, true)

// from the OUTSIDE. A demoted to customer-only-others: every other admin goes to customer (as postgres), then A calls it
await sys(`UPDATE public.profiles SET role = 'customer' WHERE role = 'admin' AND id <> '${A}'`)
t('CONTROL setup left exactly one admin, A', (await q(`SELECT array_agg(id) a FROM public.profiles WHERE role = 'admin'`))[0].a, [A])
const l1 = await as('authenticated', jwt(A), 'SELECT public.delete_own_account()')
t('LAST admin calls delete_own_account(): LAST_ADMIN, P0001, hint; profile and auth.users row still there', [l1.ok, l1.msg, l1.code, l1.hint, await exists(A), await authExists(A)],
  [false, 'LAST_ADMIN', 'P0001', 'Make another account admin first.', 1, 1])
await sys(`UPDATE public.profiles SET role = 'admin' WHERE id = '${B}'`)
const l2 = await as('authenticated', jwt(A), 'SELECT public.delete_own_account()')
t('CONTROL the same admin with another admin present: succeeds, profile and auth.users row gone', [l2.ok, await exists(A), await authExists(A)], [true, 0, 0])
const l3 = await as('authenticated', jwt(B), 'SELECT public.delete_own_account()')
t('B is now the last admin: refused, row still there', [l3.ok, l3.msg, await exists(B)], [false, 'LAST_ADMIN', 1])
const o1 = await as('authenticated', jwt(C), 'SELECT public.delete_own_account()')
t('CONTROL a customer deletes their account in the one-admin state', [o1.ok, await exists(C), await authExists(C)], [true, 0, 0])
const o2 = await as('authenticated', jwt(P), 'SELECT public.delete_own_account()')
t('CONTROL a partner (estate_agent) deletes their account', [o2.ok, await exists(P), await authExists(P)], [true, 0, 0])
const o3 = await as('authenticated', jwt(G, { is_anonymous: true }), 'SELECT public.delete_own_account()')
t('CONTROL a guest deletes their account', [o3.ok, await exists(G), await authExists(G)], [true, 0, 0])
const o4 = await as('anon', null, 'SELECT public.delete_own_account()')
t('CONTROL a call with no uid (anon, no JWT) is the old no-op: no error, nothing deleted (the guard does not misfire on a NULL role)', [o4.ok, await exists(B)], [true, 1])
t('the last admin B still exists at the end', [await exists(B), (await q(`SELECT count(*)::int n FROM public.profiles WHERE role = 'admin'`))[0].n], [1, 1])

const again = await run(FILE)
await db.exec('ROLLBACK; RESET ROLE;')
t('a second apply refuses and changes nothing', [again.ok, /REFUSING/.test(again.msg || '')], [false, true])

// the verify_schema.sql H token (20261281), read from that file and run here on the applied body, then on the old body (negative control)
const vs = readFileSync(rel('../supabase/verify_schema.sql'), 'utf8')
const tokStart = vs.indexOf("SELECT '20261281_last_admin_delete_guard'")
const predStart = vs.indexOf("unchanged',\n", tokStart) + "unchanged',\n".length
const pred = vs.slice(predStart, vs.indexOf('\n  ) z', predStart))
const tok = async () => (await q(`SELECT ${pred} AS ok`))[0].ok
t('the token text was found in verify_schema.sql', [tokStart > 0, pred.length > 100], [true, true])
await sys(`CREATE OR REPLACE FUNCTION public.delete_own_account() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'auth' AS $function$${OLD1004}$function$`)
t('NEGATIVE CONTROL: the token reads false on the old 20261004 body', await tok(), false)
await sys(`CREATE OR REPLACE FUNCTION public.delete_own_account() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'auth' AS $function$${after.s}$function$`)
t('POSITIVE CONTROL: the token reads true on the applied (guarded) body', await tok(), true)

console.log(fail ? `FAIL (${fail})` : 'ALL PASS')
process.exit(fail ? 1 : 0)
