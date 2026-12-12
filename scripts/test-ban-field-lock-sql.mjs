// supabase/migrations/20261284_ban_field_lock.sql on the PGlite harness (PostgreSQL 18; prod is older). By hand:
//   node scripts/test-ban-field-lock-sql.mjs        (not wired into package.json, like the other admin *-sql.mjs tests)
//   BANLOCK_FILE=<mutated copy> node scripts/test-ban-field-lock-sql.mjs      (red-first runs)
// Evidence of: the file applies on a Supabase-shaped fixture (20261270 and 20261272 under it, so the REAL admin_set_user_blocked /
// admin_moderate_report run), its preflight, its own rolled-back self-test and its assertions included; and from the OUTSIDE: before the
// file an admin and (with the legacy text) a customer write the ban field directly; after it every API role is refused with BAN_VIA_RPC
// (customer, admin, guest once the guest policy is out of the way, anon once its door is re-opened) while an UNCHANGED value, an unrelated
// column, postgres and service_role still write and both RPCs ban / unban; the trigger order before / after; a second apply refuses; the
// preflight refuses on a SECURITY INVOKER writer, a missing RPC, and a permissive INSERT policy; the verify_schema.sql tokens read true on
// the applied database and false on the planted variants.
// NOT evidence of: the live catalog (policies are copies of capture_5's, content tables / auth.users columns / pg_cron are stubs here),
// PostgREST, the live content-table triggers on facilities / questions (a prod-only difference there would abort the in-file self-test's
// fixture step cleanly, nothing applied), concurrency, or an older Postgres major.
import { fileURLToPath } from 'node:url'
import { freshDb } from './migration-harness.mjs'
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
const FAC = '00000000-0000-4000-8000-0000000000f1', Q1 = '00000000-0000-4000-8000-0000000000a2'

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
CREATE TABLE public.profiles (id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE, display_name text, push_token text, avatar_url text,
  role text NOT NULL DEFAULT 'customer' CHECK (role IN ('customer','provider','admin','organizer','estate_agent','home_service_provider')),
  ugc_banned_until timestamptz);
CREATE FUNCTION public.get_my_role() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$ SELECT role FROM profiles WHERE id = auth.uid() $$;
CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $$ select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin') $$;
CREATE FUNCTION public.is_anonymous_session() RETURNS boolean LANGUAGE sql STABLE SET search_path TO '' AS $$ SELECT coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) $$;
-- the live legacy ban guard, verbatim (20260718_capture_3_functions.sql)
CREATE FUNCTION public.guard_profile_ban_column() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF get_my_role() = 'admin' THEN RETURN NEW; END IF;
  IF NEW.ugc_banned_until IS DISTINCT FROM OLD.ugc_banned_until THEN RAISE EXCEPTION 'ugc_banned_until is admin-only'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_profile_ban BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.guard_profile_ban_column();
-- the other BEFORE UPDATE triggers the repo records on profiles (names only matter: they are no-ops here), to make the order realistic
CREATE FUNCTION public.noop_trg() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
CREATE TRIGGER check_profile_name_content BEFORE INSERT OR UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.noop_trg();
CREATE TRIGGER guard_admin_role_change BEFORE UPDATE OF role ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.noop_trg();
CREATE TRIGGER guard_checkin_notice_columns BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.noop_trg();
CREATE TRIGGER guard_marketplace_notice_columns BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.noop_trg();
CREATE TRIGGER profiles_age_confirmed_stamp BEFORE INSERT OR UPDATE OF push_token ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.noop_trg();
CREATE TABLE public.content_reports (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), reporter_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  content_type text NOT NULL, content_id uuid NOT NULL, reason text NOT NULL DEFAULT 'other', details text, status text NOT NULL DEFAULT 'pending'
  CHECK (status IN ('pending', 'actioned', 'dismissed')), resolved_at timestamptz, resolved_by uuid REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (reporter_id, content_type, content_id));
CREATE TABLE public.reviews (id uuid PRIMARY KEY, customer_id uuid, hidden_at timestamptz, hidden_reason text);
CREATE TABLE public.facilities (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, type text NOT NULL, provider_id uuid, hidden_at timestamptz, hidden_reason text);
CREATE TABLE public.questions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), facility_id uuid NOT NULL REFERENCES public.facilities(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE, body text NOT NULL, hidden_at timestamptz, hidden_reason text);
CREATE TABLE public.answers (id uuid PRIMARY KEY, provider_id uuid, hidden_at timestamptz, hidden_reason text);
CREATE TABLE public.places (id uuid PRIMARY KEY, submitted_by uuid, hidden_at timestamptz, hidden_reason text);
CREATE TABLE public.messages (id uuid PRIMARY KEY, sender_id uuid, hidden_at timestamptz, hidden_reason text);
CREATE TABLE public.vehicles (id uuid PRIMARY KEY, owner_id uuid, hidden_at timestamptz, hidden_reason text);
CREATE TABLE public.marketplace_listings (id uuid PRIMARY KEY, owner_id uuid, hidden_at timestamptz, hidden_reason text);
CREATE TABLE public.notifications (id serial PRIMARY KEY, user_id uuid, title text);
CREATE FUNCTION public.guard_hidden_cols() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF get_my_role() = 'admin' THEN RETURN NEW; END IF;
  IF NEW.hidden_at IS DISTINCT FROM OLD.hidden_at THEN RAISE EXCEPTION 'hidden_at is admin-only'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_hidden BEFORE UPDATE ON public.reviews FOR EACH ROW EXECUTE FUNCTION public.guard_hidden_cols();
CREATE TRIGGER guard_hidden BEFORE UPDATE ON public.questions FOR EACH ROW EXECUTE FUNCTION public.guard_hidden_cols();
CREATE TRIGGER guard_hidden BEFORE UPDATE ON public.vehicles FOR EACH ROW EXECUTE FUNCTION public.guard_hidden_cols();
CREATE FUNCTION public.facilities_guard_update() RETURNS trigger LANGUAGE plpgsql AS $$
declare is_admin_user boolean;
begin
  if auth.uid() is null then return new; end if;
  select exists(select 1 from profiles where id = auth.uid() and role = 'admin') into is_admin_user;
  if is_admin_user then return new; end if;
  if new.provider_id is distinct from old.provider_id then raise exception 'facilities: provider_id is immutable'; end if;
  return new;
end $$;
CREATE TRIGGER facilities_guard_update BEFORE UPDATE ON public.facilities FOR EACH ROW EXECUTE FUNCTION public.facilities_guard_update();
CREATE FUNCTION public.admin_set_listing_hidden(p_listing_id uuid, p_hidden boolean) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'ADMIN_ONLY'; END IF;
  UPDATE marketplace_listings SET hidden_at = CASE WHEN p_hidden THEN coalesce(hidden_at, now()) END, hidden_reason = CASE WHEN p_hidden THEN 'admin_removed' END WHERE id = p_listing_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'NO_SUCH_LISTING'; END IF;
END $$;
CREATE TABLE public.data_jobs (key text PRIMARY KEY, runner text NOT NULL, kind text NOT NULL, cron_jobnames text[] NOT NULL DEFAULT '{}',
  schedule_note text, switchable boolean NOT NULL DEFAULT false, paused boolean NOT NULL DEFAULT false, expected_every interval, sort int NOT NULL DEFAULT 0);
CREATE FUNCTION public.admin_partner_directory() RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT '[{"kind":"eatery","ref":"1","name":"Sunset Grill","live":true,"locked":false,"off":false}]'::jsonb $$;
-- a permissive INSERT policy somewhere else: the positive control of the preflight's INSERT-policy query
ALTER TABLE public.questions ENABLE ROW LEVEL SECURITY;
CREATE POLICY ctl_insert ON public.questions FOR INSERT TO authenticated WITH CHECK (true);
INSERT INTO auth.users (id, email, is_anonymous) VALUES
  ('${A}', 'a@example.invalid', false), ('${B}', 'b@example.invalid', false), ('${C}', 'c@example.invalid', false),
  ('${D}', 'd@example.invalid', false), ('${G}', NULL, true), ('${P}', 'p@example.invalid', false);
INSERT INTO public.profiles (id, display_name, role) VALUES
  ('${A}', 'Alice Admin', 'admin'), ('${B}', 'Bob Admin', 'admin'), ('${C}', 'Cem Customer', 'customer'),
  ('${D}', 'Deniz Customer', 'customer'), ('${G}', NULL, 'customer'), ('${P}', 'Pınar Provider', 'estate_agent');
INSERT INTO public.facilities (id, name, type, provider_id) VALUES ('${FAC}', 'Real-shaped Clinic', 'clinic', '${P}');
INSERT INTO public.questions (id, facility_id, customer_id, body) VALUES ('${Q1}', '${FAC}', '${C}', 'A real-shaped question');
`

// capture_5's policy set on profiles: the UPDATE / SELECT ones the ban write meets (verbatim), plus the restrictive no-anon insert
const POLICIES = `
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY "no_anon_insert_profiles" ON public.profiles AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK ((NOT is_anonymous_session()));
CREATE POLICY "admin read all" ON public.profiles FOR SELECT TO public USING (is_admin());
CREATE POLICY "owner read" ON public.profiles FOR SELECT TO public USING ((auth.uid() = id));
CREATE POLICY "admin update all" ON public.profiles FOR UPDATE TO public USING (is_admin()) WITH CHECK (is_admin());
CREATE POLICY "no_anon_update_profiles" ON public.profiles AS RESTRICTIVE FOR UPDATE TO authenticated USING ((NOT is_anonymous_session())) WITH CHECK ((NOT is_anonymous_session()));
CREATE POLICY "owner update" ON public.profiles FOR UPDATE TO public USING ((auth.uid() = id)) WITH CHECK (((auth.uid() = id) AND (role = get_my_role())));
`

const FILE = process.env.BANLOCK_FILE || rel('../supabase/migrations/20261284_ban_field_lock.sql')
const MIG = n => rel(`../supabase/migrations/${n}`)

const mkdb = async () => {
  const db = await freshDb(SEED)
  const notices = []
  const run = async (path, sqlOverride) => {
    const sql = (sqlOverride ?? readFileSync(path, 'utf8')).replace(/^NOTIFY pgrst.*$/m, '')
    notices.length = 0
    try { await db.exec(sql, { onNotice: n => notices.push(n.message) }); return { ok: true, msg: null, notices: [...notices] } }
    catch (e) { return { ok: false, msg: String(e.message || e).split('\n')[0], notices: [...notices] } }
  }
  for (const f of ['20261270_admin_users_audit_lock.sql', '20261272_admin_search_moderation.sql']) {
    const r = await run(MIG(f))
    if (!r.ok) { console.log(`prerequisite ${f} refused: ${r.msg}`); process.exit(1) }
  }
  await db.exec(POLICIES)
  const q = async (sql) => { await db.query("SELECT set_config('request.jwt.claims', '', false)"); return (await db.query(sql)).rows }
  const sys = async (sql, claims = '') => {
    await db.exec('RESET ROLE;')
    await db.query("SELECT set_config('request.jwt.claims', $1, false)", [claims])
    try { return await db.exec(sql) } finally { await db.query("SELECT set_config('request.jwt.claims', '', false)") }
  }
  const as = async (role, claims, sql) => {
    await db.exec('RESET ROLE;')
    await db.query("SELECT set_config('request.jwt.claims', $1, false)", [claims ? JSON.stringify(claims) : ''])
    await db.exec(`SET ROLE ${role};`)
    try { const r = await db.query(sql); return { ok: true, n: r.rows.length || (r.affectedRows ?? 0), rows: r.rows } }
    catch (e) { return { ok: false, msg: String(e.message || e).split('\n')[0], code: e.code } }
    finally { await db.exec('RESET ROLE;'); await db.query("SELECT set_config('request.jwt.claims', '', false)") }
  }
  return { db, run, q, sys, as }
}

const jwt = (uid, more = {}) => ({ sub: uid, role: 'authenticated', ...more })
const ban = (id, v = "now() + interval '1 day'") => `UPDATE public.profiles SET ugc_banned_until = ${v} WHERE id = '${id}'`
const TRIGS = `SELECT string_agg(tgname, ' > ' ORDER BY tgname) o, count(*)::int n FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass AND NOT tgisinternal AND (tgtype & 2) = 2 AND (tgtype & 16) = 16`

// ════════ main run ════════
const { db, run, q, sys, as } = await mkdb()
const bannedOf = async id => (await q(`SELECT ugc_banned_until IS NOT NULL b FROM public.profiles WHERE id = '${id}'`))[0].b

console.log('--- BEFORE the file: the hole ---')
const trgBefore = (await q(TRIGS))[0]
console.log(`  BEFORE UPDATE triggers on profiles before: ${trgBefore.n}: ${trgBefore.o}`)
const h1 = await as('authenticated', jwt(A), ban(C))
t('before: an authenticated ADMIN bans a customer by a direct write (the hole)', [h1.ok, await bannedOf(C)], [true, true])
await sys(ban(C, 'NULL'), JSON.stringify(jwt(A)))
const h2 = await as('authenticated', jwt(C), ban(C))
t('before: a customer is refused by the LEGACY guard only (its own text)', [h2.ok, h2.msg], [false, 'ugc_banned_until is admin-only'])
t('before: postgres with NO JWT is refused by the legacy guard too (so system SQL needs an admin JWT in the claims; unchanged by this file)',
  await (async () => { try { await sys(ban(C)); return 'ok' } catch (e) { return String(e.message).split('\n')[0] } })(), 'ugc_banned_until is admin-only')

console.log('--- APPLY the file ---')
const res = await run(FILE)
console.log('--- notices printed by the file (preflight, self-test steps, assertions) ---')
for (const n of res.notices) console.log('  ' + n)
console.log('---')
t('the file applies (preflight, self-test and assertions inside it included)', [res.ok, res.msg], [true, null])
if (!res.ok) { console.log('FAIL (file refused)'); process.exit(1) }
const trgAfter = (await q(TRIGS))[0]
console.log(`  BEFORE UPDATE triggers on profiles after: ${trgAfter.n}: ${trgAfter.o}`)
t('trigger count +1 and the new one sorts after guard_admin_role_change and before guard_checkin_notice_columns / guard_profile_ban / guard_provider_profile',
  [trgAfter.n, trgAfter.o.split(' > ').filter(x => /^(guard_admin_role_change|guard_ban_via_rpc|guard_checkin_notice_columns|guard_profile_ban|guard_provider_profile)$/.test(x))],
  [trgBefore.n + 1, ['guard_admin_role_change', 'guard_ban_via_rpc', 'guard_checkin_notice_columns', 'guard_profile_ban', 'guard_provider_profile']])
t('the in-file self-test left no fabricated rows (accounts, content, audit)', [
  (await q(`SELECT count(*)::int n FROM auth.users WHERE email LIKE 'selftest-banlock-%'`))[0].n,
  (await q(`SELECT count(*)::int n FROM public.facilities WHERE name LIKE 'Zz banlock%'`))[0].n,
  (await q(`SELECT count(*)::int n FROM private.admin_audit`))[0].n,
  (await q(`SELECT count(*)::int n FROM public.profiles WHERE ugc_banned_until IS NOT NULL`))[0].n], [0, 0, 0, 0])
const ledger = (await q(`SELECT count(*)::int n FROM public.schema_migrations_applied WHERE filename = '20261284_ban_field_lock.sql'`))[0].n
t('the ledger row is in', ledger, 1)

console.log('--- AFTER: from the OUTSIDE ---')
const R = async (label, role, claims, sql, want) => {
  const r = await as(role, claims, sql)
  const got = r.ok ? `ROWS:${r.n}` : r.msg
  t(label, got, want)
  return r
}
await R('REFUSED: an authenticated admin bans a customer directly', 'authenticated', jwt(A), ban(C), 'BAN_VIA_RPC')
const refused = await as('authenticated', jwt(A), ban(C))
t('... SQLSTATE P0001', refused.code, 'P0001')
t('... and the row did not change', await bannedOf(C), false)
await R('REFUSED: a customer bans their own row (the new trigger fires before the legacy one: BAN_VIA_RPC, not the legacy text)', 'authenticated', jwt(C), ban(C), 'BAN_VIA_RPC')
await R('REFUSED: an admin bans their own row', 'authenticated', jwt(A), ban(A), 'BAN_VIA_RPC')
await R('REFUSED: a provider-role account bans itself (BAN_VIA_RPC fires before PROVIDER_LOCKED)', 'authenticated', jwt(P), ban(P), 'BAN_VIA_RPC')
await R('REFUSED: an admin bans a provider row (before PROVIDER_LOCKED)', 'authenticated', jwt(A), ban(P), 'BAN_VIA_RPC')
await R('REFUSED: a bulk write by an admin over every customer', 'authenticated', jwt(A), `UPDATE public.profiles SET ugc_banned_until = now() + interval '1 day' WHERE role = 'customer'`, 'BAN_VIA_RPC')
t('... and nobody got banned', (await q(`SELECT count(*)::int n FROM public.profiles WHERE ugc_banned_until IS NOT NULL`))[0].n, 0)
await R('REFUSED: a PostgREST-style multi-column patch by a customer (ban + push_token)', 'authenticated', jwt(C), `UPDATE public.profiles SET push_token = 'x', ugc_banned_until = now() + interval '1 day' WHERE id = '${C}'`, 'BAN_VIA_RPC')
t('... and push_token was not written either (the statement is atomic)', (await q(`SELECT push_token FROM public.profiles WHERE id = '${C}'`))[0].push_token, null)
await R('GUEST: a guest writes its own ban: RESTRICTIVE no_anon_update_profiles leaves 0 rows (the trigger is not reached)', 'authenticated', jwt(G, { is_anonymous: true }), ban(G), 'ROWS:0')
await R('ANON: the anon role writes a ban: 0 rows under RLS', 'anon', null, ban(C), 'ROWS:0')

console.log('--- positive controls: legitimate writes still work ---')
const whole = id => `UPDATE public.profiles SET ugc_banned_until = ugc_banned_until, push_token = push_token, display_name = display_name, avatar_url = avatar_url WHERE id = '${id}'`
await R('a customer writes their own whole row (ban field unchanged, NULL)', 'authenticated', jwt(C), whole(C), 'ROWS:1')
await R('an unrelated column only', 'authenticated', jwt(C), `UPDATE public.profiles SET push_token = 'tok' WHERE id = '${C}'`, 'ROWS:1')
await R('an authenticated admin writes the customer row naming the ban field unchanged', 'authenticated', jwt(A), whole(C), 'ROWS:1')
await R('an authenticated admin writes their own row', 'authenticated', jwt(A), whole(A), 'ROWS:1')
await R('postgres with the admin JWT (what a DEFINER RPC is) bans', 'postgres', jwt(A), ban(C), 'ROWS:1')
t('... the row reads banned', await bannedOf(C), true)
await R('... and a customer whole-row write of a BANNED row naming the value unchanged still passes', 'authenticated', jwt(C), whole(C), 'ROWS:1')
await R('REFUSED: the banned customer clears their own ban', 'authenticated', jwt(C), ban(C, 'NULL'), 'BAN_VIA_RPC')
await R('REFUSED: an admin clears it directly', 'authenticated', jwt(A), ban(C, 'NULL'), 'BAN_VIA_RPC')
await R('service_role with the admin JWT clears it (not an API session for this guard)', 'service_role', jwt(A), ban(C, 'NULL'), 'ROWS:1')
await R('UNCHANGED LEGACY GUARD: service_role with NO JWT is still refused by guard_profile_ban (its own text, never BAN_VIA_RPC)', 'service_role', null, ban(C), 'ugc_banned_until is admin-only')
t('UNCHANGED LEGACY GUARD: postgres with NO JWT likewise', await (async () => { try { await sys(ban(C)); return 'ok' } catch (e) { return String(e.message).split('\n')[0] } })(), 'ugc_banned_until is admin-only')

console.log('--- the RPCs ---')
await R('admin_set_user_blocked(7d)', 'authenticated', jwt(A), `SELECT public.admin_set_user_blocked('${C}', '7d')`, 'ROWS:1')
t('... banned', await bannedOf(C), true)
await R('admin_set_user_blocked(none) unbans', 'authenticated', jwt(A), `SELECT public.admin_set_user_blocked('${C}', 'none')`, 'ROWS:1')
t('... unbanned', await bannedOf(C), false)
await R('a customer cannot call admin_set_user_blocked', 'authenticated', jwt(C), `SELECT public.admin_set_user_blocked('${D}', '7d')`, 'NOT_ADMIN')
await sys(`INSERT INTO public.content_reports (reporter_id, content_type, content_id, reason) VALUES ('${A}', 'question', '${Q1}', 'other')`)
const rid = (await q(`SELECT id FROM public.content_reports WHERE content_id = '${Q1}'`))[0].id
await R('admin_moderate_report(remove_ban, 7d) bans the question author', 'authenticated', jwt(A), `SELECT public.admin_moderate_report('${rid}', 'remove_ban', '7d')`, 'ROWS:1')
t('... banned, question hidden, report actioned', [await bannedOf(C),
  (await q(`SELECT hidden_reason r FROM public.questions WHERE id = '${Q1}'`))[0].r, (await q(`SELECT status s FROM public.content_reports WHERE id = '${rid}'`))[0].s], [true, 'admin_removed', 'actioned'])
await R('admin_moderate_report has no unban shape (a second call on the resolved report)', 'authenticated', jwt(A), `SELECT public.admin_moderate_report('${rid}', 'remove_ban', 'none')`, 'BAD_DURATION')
await R('admin_set_user_blocked(none) is the only unban', 'authenticated', jwt(A), `SELECT public.admin_set_user_blocked('${C}', 'none')`, 'ROWS:1')
t('... unbanned', await bannedOf(C), false)

console.log('--- the guest and anon arms of the trigger, behind the policy / grant (harness only; the in-file backup step covers anon) ---')
await sys(`DROP POLICY "no_anon_update_profiles" ON public.profiles`)
await R('GUEST with the restrictive no-anon policy removed: the trigger refuses (a guest IS the authenticated role)', 'authenticated', jwt(G, { is_anonymous: true }), ban(G), 'BAN_VIA_RPC')
await R('CONTROL: that guest may write its own row unchanged once the policy is out', 'authenticated', jwt(G, { is_anonymous: true }), whole(G), 'ROWS:1')
await sys(`CREATE POLICY "no_anon_update_profiles" ON public.profiles AS RESTRICTIVE FOR UPDATE TO authenticated USING ((NOT is_anonymous_session())) WITH CHECK ((NOT is_anonymous_session()))`)
await sys(`CREATE POLICY harness_anon_door ON public.profiles FOR ALL TO anon USING (true) WITH CHECK (true)`)
await R('ANON with a permissive policy and the default table grant: the trigger refuses', 'anon', null, ban(C), 'BAN_VIA_RPC')
await R('CONTROL: that anon may write the field unchanged', 'anon', null, `UPDATE public.profiles SET ugc_banned_until = ugc_banned_until WHERE id = '${C}'`, 'ROWS:1')
await sys(`DROP POLICY harness_anon_door ON public.profiles`)

console.log('--- a second apply refuses ---')
const again = await run(FILE)
await db.exec('ROLLBACK; RESET ROLE;')
t('a second apply refuses and changes nothing', [again.ok, /REFUSING/.test(again.msg || '')], [false, true])

console.log('--- verify_schema.sql tokens, read from that file ---')
const vs = readFileSync(rel('../supabase/verify_schema.sql'), 'utf8')
const slice = (a, b) => { const i = vs.indexOf(a), j = vs.indexOf(b); return i < 0 || j < 0 ? '' : vs.slice(i + a.length, j) }
const T1 = slice('-- 1284-T1-BEGIN', '-- 1284-T1-END'), T2 = slice('-- 1284-T2-BEGIN', '-- 1284-T2-END')
t('the token texts were found in verify_schema.sql', [T1.length > 500, T2.length > 300], [true, true])
const tok = async (pred) => (await q(`SELECT ${pred} AS ok`))[0].ok
const migText = readFileSync(FILE, 'utf8')
const W = migText.match(/v_w constant text := '(.*)';\n/)[1]
t('the writer regex in the token is the text of the preflight constant', [T2.includes(W), vs.includes(W)], [true, true])
t('token 1 (the guard, the trigger, the order) reads true on the applied database', await tok(T1), true)
t('token 2 (the writer set) reads true on the applied database', await tok(T2), true)
const label2 = (await q(`SELECT 'x' || COALESCE((SELECT string_agg(n.nspname || '.' || p.proname || CASE WHEN p.prosecdef THEN ' [DEFINER]' ELSE ' [INVOKER]' END, ', ' ORDER BY n.nspname || '.' || p.proname)
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE p.prokind IN ('f','p') AND n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'
  AND p.prolang IN (SELECT l.oid FROM pg_language l WHERE l.lanname IN ('plpgsql','sql')) AND p.prosrc ILIKE '%ugc_banned_until%' AND p.prosrc ~* '${W}'), 'none') AS l`))[0].l
console.log('  writer set printed by the label:', label2.slice(1))

// NEGATIVE CONTROLS on the tokens (each on the applied database, undone after)
await sys(`CREATE FUNCTION public.third_writer(p_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$ BEGIN UPDATE public.profiles SET ugc_banned_until = NULL WHERE id = p_id; END $$`)
t('NEGATIVE: a third SECURITY DEFINER writer makes token 2 read false', await tok(T2), false)
await sys(`DROP FUNCTION public.third_writer(uuid)`)
await sys(`CREATE FUNCTION public.invoker_writer(p_id uuid) RETURNS void LANGUAGE plpgsql AS $$ BEGIN UPDATE public.profiles p SET ugc_banned_until = NULL WHERE p.id = p_id; END $$`)
t('NEGATIVE: a SECURITY INVOKER writer (aliased UPDATE) makes token 2 read false', await tok(T2), false)
await sys(`DROP FUNCTION public.invoker_writer(uuid)`)
await sys(`CREATE FUNCTION public.dyn_writer() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$ BEGIN EXECUTE 'update public.profiles set ugc_banned_until = null'; END $$`)
t('NEGATIVE: a dynamic-SQL DEFINER writer makes token 2 read false', await tok(T2), false)
await sys(`DROP FUNCTION public.dyn_writer()`)
t('POSITIVE again: with the planted functions gone token 2 reads true', await tok(T2), true)
const plant = async (label, body, want) => {
  await sys(`CREATE FUNCTION public.rx_probe() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$ ${body} $$`)
  t(label, await tok(T2), want)
  await sys(`DROP FUNCTION public.rx_probe()`)
}
await plant('NEW.ugc_banned_until := x is caught as a writer (token 2 false)', `BEGIN NEW.ugc_banned_until := NULL; RETURN NEW; END`, false)
await plant('NEW.ugc_banned_until = x as a statement is caught (token 2 false)', `BEGIN NEW.ugc_banned_until = NULL; RETURN NEW; END`, false)
await plant('an = assignment right after THEN is caught (token 2 false)', `BEGIN IF true THEN NEW.ugc_banned_until = NULL; END IF; RETURN NEW; END`, false)
await plant('NEGATIVE: IF NEW.ugc_banned_until = OLD.ugc_banned_until THEN is not a writer (token 2 true)', `BEGIN IF NEW.ugc_banned_until = OLD.ugc_banned_until THEN RETURN NEW; END IF; RETURN NEW; END`, true)
await plant('NEGATIVE: IS DISTINCT FROM is not a writer (token 2 true)', `BEGIN IF NEW.ugc_banned_until IS DISTINCT FROM OLD.ugc_banned_until THEN RAISE EXCEPTION 'x'; END IF; RETURN NEW; END`, true)
await plant('NEGATIVE: AND NEW.ugc_banned_until = x inside a condition is not a writer (token 2 true)', `BEGIN IF true AND NEW.ugc_banned_until = OLD.ugc_banned_until THEN RETURN NEW; END IF; RETURN NEW; END`, true)
await sys(`CREATE OR REPLACE FUNCTION private.guard_ban_via_rpc() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$ BEGIN RETURN NEW; END $$`)
t('NEGATIVE: the guard re-created as SECURITY DEFINER without its rule makes token 1 read false', await tok(T1), false)
await sys(`ALTER TABLE public.profiles DISABLE TRIGGER guard_ban_via_rpc`)
t('NEGATIVE: the trigger disabled makes token 1 read false', await tok(T1), false)
await sys(`ALTER TABLE public.profiles ENABLE TRIGGER guard_ban_via_rpc`)
await sys(`DROP TRIGGER guard_ban_via_rpc ON public.profiles`)
t('NEGATIVE: the trigger dropped makes token 1 read false', await tok(T1), false)

// ════════ preflight refusals, each on a fresh database ════════
console.log('--- preflight refusals (each on its own fresh database; the refusal text, nothing applied) ---')
const refuses = async (label, mutate, want) => {
  const x = await mkdb()
  await mutate(x)
  const r = await x.run(FILE)
  await x.db.exec('ROLLBACK; RESET ROLE;').catch(() => {})
  const left = (await x.q(`SELECT count(*)::int n FROM pg_trigger WHERE tgname = 'guard_ban_via_rpc'`))[0].n
  t(label, [r.ok, (r.msg || '').startsWith(want), left], [false, true, 0])
}
await refuses('a SECURITY INVOKER function that writes the column refuses the apply',
  x => x.sys(`CREATE FUNCTION public.invoker_writer(p_id uuid) RETURNS void LANGUAGE plpgsql AS $$ BEGIN UPDATE public.profiles SET ugc_banned_until = NULL WHERE id = p_id; END $$`),
  'REFUSING: a function that writes ugc_banned_until is not SECURITY DEFINER')
await refuses('a DEFINER function OWNED BY AUTHENTICATED that writes the column refuses the apply',
  async x => { await x.sys(`CREATE FUNCTION public.client_writer(p_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN UPDATE public.profiles SET ugc_banned_until = NULL WHERE id = p_id; END $$; ALTER FUNCTION public.client_writer(uuid) OWNER TO authenticated`) },
  'REFUSING: a function that writes ugc_banned_until is not SECURITY DEFINER')
await refuses('admin_set_user_blocked missing refuses the apply', x => x.sys(`DROP FUNCTION public.admin_set_user_blocked(uuid, text)`), 'REFUSING: admin_set_user_blocked / admin_moderate_report is missing')
await refuses('a permissive INSERT policy on profiles refuses the apply', x => x.sys(`CREATE POLICY ins_open ON public.profiles FOR INSERT TO authenticated WITH CHECK (true)`), 'REFUSING: profiles has a permissive INSERT / ALL policy')
await refuses('guard_profile_ban missing refuses the apply', x => x.sys(`DROP TRIGGER guard_profile_ban ON public.profiles`), 'REFUSING: guard_profile_ban or guard_provider_profile is missing')
{
  const x = await mkdb()
  await x.sys(`DROP TRIGGER guard_admin_role_change ON public.profiles`)
  const r = await x.run(FILE)
  t('CONTROL: without 20261278 (no guard_admin_role_change) the file still applies and says so', [r.ok, r.notices.some(n => /guard_admin_role_change is not present/.test(n))], [true, true])
  await x.db.exec('ROLLBACK; RESET ROLE;').catch(() => {})
}
const DW = `CREATE FUNCTION public.definer_writer(p_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$ BEGIN UPDATE public.profiles SET ugc_banned_until = NULL WHERE id = p_id; END $$`
await refuses('a THIRD postgres-owned DEFINER writer refuses the apply (the writer set must be exactly the two RPCs)', x => x.sys(DW),
  'REFUSING: the functions that write ugc_banned_until are not exactly')
{
  const x = await mkdb()
  await x.sys(DW)
  const r = await x.run(FILE)
  t('the refusal prints the found function names', [r.ok, /found: public\.admin_moderate_report, public\.admin_set_user_blocked, public\.definer_writer\)/.test(r.msg || '')], [false, true])
  await x.db.exec('ROLLBACK; RESET ROLE;').catch(() => {})
}
{
  const x = await mkdb()
  const r = await x.run(FILE)
  t('POSITIVE CONTROL: with exactly the two RPCs as writers the file applies', r.ok, true)
  await x.db.exec('ROLLBACK; RESET ROLE;').catch(() => {})
}
console.log(fail ? `FAIL (${fail})` : 'ALL PASS')
process.exit(fail ? 1 : 0)
