// 20261318_event_push_tokens.sql and its held undo 20261319 on the PGlite harness (PostgreSQL 18; prod is 17.x, see supabase/CLAUDE.md). By hand:
//
//   node scripts/test-event-push-tokens-sql.mjs        (not wired into package.json, like the other *-sql.mjs tests)
//
// Evidence of: the file applies on a Supabase-shaped fixture (profiles with RLS, a guard trigger, the real 20261201 set_guest_push, a delete_own_account
// stub that ends at auth.users) and runs its own 92-row probe; from the OUTSIDE: who can read / write / delete, every denial beside a positive control
// (guest, anon, partner roles, another account, admin, service_role write, a shared phone, two phones on one account, a re-save with a new language),
// the profiles trigger (new token deletes; same value, NULL and another account do not; guest path via set_guest_push; service_role path; INSERT path;
// a failing delete (an error, not a lock wait) does not fail the profile write), account deletion with a row, forget_event_push (exact match, silent), no double address, undo then
// re-apply, the verify_schema tokens, and mutants that each guard refuses.
// NOT evidence of: real concurrency (one connection: two phones racing are run one after the other, in both orders; the advisory lock is asserted by shape),
// prod's catalogs, the real profiles triggers (one stand-in guard), the real delete_own_account body, PostgREST, or an older Postgres major.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { freshDb, applyFile as rawApply } from './migration-harness.mjs'

const mig = f => fileURLToPath(new URL('../supabase/migrations/' + f, import.meta.url))
const F_GUEST = mig('20261201_set_guest_push.sql'), F = mig('20261318_event_push_tokens.sql'), U = mig('20261319_undo_event_push_tokens.sql')
const SQL = readFileSync(F, 'utf8'), USQL = readFileSync(U, 'utf8')
const VS = readFileSync(fileURLToPath(new URL('../supabase/verify_schema.sql', import.meta.url)), 'utf8')

let bad = 0, total = 0
const t = (name, got, want) => {
  total++
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) bad++
  console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : `  — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`)
}
const yes = (name, cond, extra = '') => t(name, !!cond, true) || (cond ? 0 : console.log('      ' + extra))

const FIX = `
ALTER TABLE auth.users ADD COLUMN email text, ADD COLUMN is_anonymous boolean NOT NULL DEFAULT false;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb) $$;
GRANT EXECUTE ON FUNCTION auth.jwt() TO anon, authenticated, service_role;
CREATE TABLE public.profiles (id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE, full_name text, preferred_language text, push_token text,
  role text NOT NULL DEFAULT 'customer' CHECK (role IN ('customer','provider','admin','organizer','estate_agent','home_service_provider')));
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
CREATE FUNCTION public.is_anonymous_session() RETURNS boolean LANGUAGE sql STABLE SET search_path TO '' AS $$ SELECT coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) $$;
GRANT EXECUTE ON FUNCTION public.is_anonymous_session() TO authenticated;
CREATE POLICY owner_select ON public.profiles FOR SELECT TO authenticated USING (id = (select auth.uid()));
CREATE POLICY owner_update ON public.profiles FOR UPDATE TO authenticated USING (id = (select auth.uid())) WITH CHECK (id = (select auth.uid()));
CREATE POLICY no_anon_update_profiles ON public.profiles AS RESTRICTIVE FOR UPDATE TO authenticated USING (NOT (select public.is_anonymous_session()));
CREATE FUNCTION public.guard_x() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.full_name IS DISTINCT FROM OLD.full_name THEN RAISE EXCEPTION 'name locked'; END IF; RETURN NEW; END $$;
CREATE TRIGGER guard_profile_ban BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.guard_x();
CREATE FUNCTION public.delete_own_account() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'auth' AS $$
BEGIN
  DELETE FROM profiles WHERE id = auth.uid();
  DELETE FROM auth.users WHERE id = auth.uid();
END $$;
REVOKE ALL ON FUNCTION public.delete_own_account() FROM PUBLIC, anon;
`
// A refused file leaves its transaction open in PGlite; close it the way the workflow's connection would.
const applyFile = async (d, path) => { const r = await rawApply(d, path); if (!r.ok) await d.exec('ROLLBACK; RESET ROLE;'); return r }
const fresh = async (fix = FIX) => { const d = await freshDb(fix); const r = await applyFile(d, F_GUEST); if (!r.ok) throw new Error('20261201: ' + r.msg); return d }
const built = async (file = F) => { const d = await fresh(); const r = await applyFile(d, file); return { d, r } }

const claims = (uid, guest) => (uid ? JSON.stringify({ sub: uid, role: 'authenticated', is_anonymous: !!guest }) : '')
// who: 'pg' | 'anon' | 'svc' | 'nos' (authenticated, no user) | { u, guest? }
const as = async (d, who, sql, params = []) => {
  const role = who === 'pg' ? null : who === 'anon' ? 'anon' : who === 'svc' ? 'service_role' : 'authenticated'
  const uid = typeof who === 'object' ? who.u : null
  await d.exec('RESET ROLE')
  await d.query("SELECT set_config('request.jwt.claims', $1, false)", [claims(uid, who.guest)])
  if (role) await d.exec(`SET ROLE ${role}`)
  try { const r = await d.query(sql, params); return { ok: true, rows: r.rows, n: r.affectedRows } }
  catch (e) { return { ok: false, msg: String(e.message || e).split('\n')[0], code: e.code } }
  finally { await d.exec('RESET ROLE'); await d.query("SELECT set_config('request.jwt.claims', '', false)") }
}
const id = n => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`
const A = id(1), B = id(2), C = id(3), D = id(4), ADM = id(5), PRT = id(6), G = id(7), E = id(8), H = id(9)
const tk = n => `ExponentPushToken[zz-evtest-${String(n).padStart(4, '0')}]`
const user = async (d, u, role = 'customer', guest = false, token = null) => {
  await d.query('INSERT INTO auth.users (id, email, is_anonymous) VALUES ($1, $2, $3)', [u, `zz-${u}@example.invalid`, guest])
  await d.query('INSERT INTO public.profiles (id, role, push_token) VALUES ($1, $2, $3)', [u, role, token])
}
const save = (d, u, token, lang = 'Turkish', guest = false) => as(d, { u, guest }, 'SELECT public.save_event_push($1, $2)', [token, lang])
const rowsOf = async d => (await d.query('SELECT user_id, push_token, lang FROM public.event_push_tokens ORDER BY user_id')).rows.map(r => [r.user_id.slice(-2), r.push_token.slice(-5, -1), r.lang])
const ptok = async (d, u) => (await d.query('SELECT push_token FROM public.profiles WHERE id = $1', [u])).rows[0]?.push_token
const nrow = async (d, u) => (await d.query('SELECT count(*)::int n FROM public.event_push_tokens WHERE user_id = $1', [u])).rows[0].n
const warnLeaks = async dd => { const src = (await dd.query(`SELECT prosrc FROM pg_proc WHERE proname = 'event_push_general_token_wins'`)).rows[0].prosrc; const w = /RAISE WARNING[^;]*;/.exec(src)?.[0] ?? 'NO WARNING'; return /\bpush_token\b|NEW\./i.test(w) || w === 'NO WARNING' }
const cut = (from, to) => { const a = VS.indexOf(from), b = VS.indexOf(to, a + 1); if (a < 0 || b < 0) throw new Error('verify_schema anchor missing: ' + from); return VS.slice(a, b) }
const TOK = cut('  -- 20261318-BEGIN', '  -- 20261318-END'), TOK_U = cut('  -- 20261319-BEGIN', '  -- 20261319-END'), FILTER = cut('-- undo-filter:begin', '-- undo-filter:end')
const tokRows = async (d, tok) => { const r = await as(d, 'pg', `SELECT status FROM (SELECT ''::text AS migration, ''::text AS object, false AS status WHERE false ${tok}\n) z`); return r.ok ? r.rows.map(x => x.status) : [`ERROR ${r.msg}`] }

console.log('0. verify_schema tokens on a database without the file: red, never an error')
{
  const d = await fresh()
  t('the 20261318 token is ONE row and reads false', [TOK.match(/^  UNION ALL SELECT /gm)?.length, await tokRows(d, TOK)], [1, [false]])
  t('the undo token is ONE row and is pending (true)', [TOK_U.match(/^  UNION ALL SELECT /gm)?.length, await tokRows(d, TOK_U)], [1, [true]])
}

console.log('1. RED FIRST: before the file there is no address, no RPC and no trigger')
{
  const d = await fresh()
  await user(d, A)
  const r = await save(d, A, tk(1))
  t('save_event_push does not exist', [r.ok, r.code], [false, '42883'])
  t('a profile token write works and fires nothing', (await as(d, { u: A }, 'UPDATE public.profiles SET push_token = $1 WHERE id = $2', [tk(1), A])).ok, true)
}

console.log('2. apply')
const { d, r: ap } = await built()
t('20261318 applies (its own 92-row probe included)', ap.msg, null)
if (!ap.ok) process.exit(1)
t('it is recorded in the ledger', (await d.query(`SELECT count(*)::int n FROM public.schema_migrations_applied WHERE filename = '20261318_event_push_tokens.sql'`)).rows[0].n, 1)
t('a second apply is refused', (await applyFile(d, F)).msg?.includes('already recorded'), true)
t('the probe left nothing behind (no row, no fabricated account, no helper function)',
  [(await d.query('SELECT count(*)::int n FROM public.event_push_tokens')).rows[0].n, (await d.query(`SELECT count(*)::int n FROM auth.users WHERE email LIKE 'selftest-evpush-%'`)).rows[0].n,
   (await d.query(`SELECT count(*)::int n FROM pg_proc WHERE proname = 'zz_evpt_block'`)).rows[0].n], [0, 0, 0])
t('the 20261318 token is green', await tokRows(d, TOK), [true])
t('the undo token is still pending (green)', await tokRows(d, TOK_U), [true])

console.log('3. catalogs, read back (printed): policies, privileges, EXECUTE, triggers')
{
  const pol = (await d.query(`SELECT policyname, cmd, permissive, roles::text r FROM pg_policies WHERE schemaname = 'public' AND tablename = 'event_push_tokens' ORDER BY 1`)).rows
  console.log('    policies: ' + JSON.stringify(pol))
  t('exactly two policies, SELECT and DELETE, PERMISSIVE, authenticated only', pol.map(p => `${p.policyname}:${p.cmd}:${p.permissive}:${p.r}`),
    ['event_push_tokens_delete_own:DELETE:PERMISSIVE:{authenticated}', 'event_push_tokens_select_own:SELECT:PERMISSIVE:{authenticated}'])
  const priv = async (role, p) => (await d.query(`SELECT has_table_privilege($1, 'public.event_push_tokens', $2) h`, [role, p])).rows[0].h
  t('authenticated: SELECT + DELETE yes (positive); INSERT / UPDATE / TRUNCATE no', [await priv('authenticated', 'SELECT'), await priv('authenticated', 'DELETE'), await priv('authenticated', 'INSERT'), await priv('authenticated', 'UPDATE'), await priv('authenticated', 'TRUNCATE')], [true, true, false, false, false])
  t('service_role: SELECT yes (positive); INSERT / UPDATE / DELETE no', [await priv('service_role', 'SELECT'), await priv('service_role', 'INSERT'), await priv('service_role', 'UPDATE'), await priv('service_role', 'DELETE')], [true, false, false, false])
  t('anon: nothing', [await priv('anon', 'SELECT'), await priv('anon', 'INSERT'), await priv('anon', 'DELETE')], [false, false, false])
  const ex = async (role, fn) => (await d.query(`SELECT has_function_privilege($1, $2::regprocedure, 'EXECUTE') h`, [role, fn])).rows[0].h
  t('save_event_push: authenticated yes (positive); anon / service_role no', [await ex('authenticated', 'public.save_event_push(text,text)'), await ex('anon', 'public.save_event_push(text,text)'), await ex('service_role', 'public.save_event_push(text,text)')], [true, false, false])
  t('forget_event_push: anon + authenticated yes (positive); service_role no', [await ex('anon', 'public.forget_event_push(text)'), await ex('authenticated', 'public.forget_event_push(text)'), await ex('service_role', 'public.forget_event_push(text)')], [true, true, false])
  t('the trigger function: nobody', [await ex('anon', 'public.event_push_general_token_wins()'), await ex('authenticated', 'public.event_push_general_token_wins()'), await ex('service_role', 'public.event_push_general_token_wins()')], [false, false, false])
  const trg = (await d.query(`SELECT tgname FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass AND NOT tgisinternal ORDER BY tgname COLLATE "C"`)).rows.map(r => r.tgname)
  console.log('    profiles triggers: ' + JSON.stringify(trg))
  t('profiles carries its stand-in guard plus exactly our two', trg, ['event_push_general_token_wins_ins', 'event_push_general_token_wins_upd', 'guard_profile_ban'])
  t('the table has exactly three columns', (await d.query(`SELECT string_agg(attname, ',' ORDER BY attnum) s FROM pg_attribute WHERE attrelid = 'public.event_push_tokens'::regclass AND attnum > 0 AND NOT attisdropped`)).rows[0].s, 'user_id,push_token,lang')
  t('save_event_push carries search_path "" and a 3 s lock_timeout; the other two only the search_path',
    (await d.query(`SELECT proname, array_to_string(proconfig, ',') c FROM pg_proc WHERE proname IN ('save_event_push','forget_event_push','event_push_general_token_wins') ORDER BY 1`)).rows.map(r => `${r.proname}=${r.c}`),
    ['event_push_general_token_wins=search_path=""', 'forget_event_push=search_path=""', 'save_event_push=search_path="",lock_timeout=3s'])
  console.log('    select policy as printed: ' + (await d.query(`SELECT qual FROM pg_policies WHERE policyname = 'event_push_tokens_select_own'`)).rows[0].qual)
  t('the trigger\'s WARNING names no token (and no NEW.* value): only the SQLSTATE', await warnLeaks(d), false)
  yes('no column is called push_lang', !(await d.query(`SELECT 1 FROM pg_attribute WHERE attrelid = 'public.event_push_tokens'::regclass AND attname = 'push_lang'`)).rows.length)
  const md = (await d.query(`SELECT proname, md5(prosrc) m FROM pg_proc WHERE proname IN ('save_event_push','forget_event_push','event_push_general_token_wins') ORDER BY 1`)).rows
  console.log('    md5(prosrc): ' + JSON.stringify(md))
  yes('the three md5s in the verify_schema token and in the undo are the live ones', md.every(x => TOK.includes(`'${x.m}'`) && USQL.includes(`'${x.m}'`)), JSON.stringify(md))
  yes('no function mentions the notifications table (the 1066 writer count is untouched)', !(await d.query(`SELECT 1 FROM pg_proc WHERE proname IN ('save_event_push','forget_event_push','event_push_general_token_wins') AND prosrc ~* 'notifications'`)).rows.length)
  // The three profiles-writer scans of verify_schema (role / ugc_banned_until / hidden_*) must not newly match save_event_push.
  const pat = marker => { const a = VS.indexOf(marker); const b = VS.indexOf("prosrc ~* '", a) + "prosrc ~* '".length; let e = b; while (!(VS[e] === "'" && VS[e + 1] !== "'")) e += VS[e] === "'" ? 2 : 1; return VS.slice(b, e).replace(/''/g, "'") }
  for (const [nm, m] of [['role', 'the SECURITY DEFINER functions that write profiles.role are exactly public.admin_set_user_role; actual: '], ['ugc_banned_until', 'the functions that write profiles.ugc_banned_until are exactly public.admin_moderate_report'], ['hidden_at / hidden_reason', 'the functions that write hidden_at / hidden_reason of the 8 tables are exactly the six']]) {
    const p = pat(m)
    const hit = (await d.query(`SELECT proname FROM pg_proc WHERE proname = 'save_event_push' AND prosrc ~* $1`, [p])).rows.length
    // POSITIVE control: the same pattern does match a function that really writes the column.
    const col = nm.startsWith('role') ? 'role' : nm.startsWith('ugc') ? 'ugc_banned_until' : 'hidden_at'
    await d.exec(`CREATE FUNCTION public.zz_writer() RETURNS void LANGUAGE plpgsql AS $f$ BEGIN UPDATE public.places SET ${col} = NULL WHERE true; UPDATE public.profiles SET ${col} = NULL WHERE true; END $f$`)
    const ctrl = (await d.query(`SELECT 1 FROM pg_proc WHERE proname = 'zz_writer' AND prosrc ~* $1`, [p])).rows.length
    await d.exec('DROP FUNCTION IF EXISTS public.zz_writer()')
    t(`the ${nm} writer scan: save_event_push does not match, a real writer does (positive control)`, [hit, ctrl], [0, 1])
  }
}

console.log('4. who can save: every denial beside its positive control')
{
  await user(d, A); await user(d, B); await user(d, C); await user(d, ADM, 'admin'); await user(d, PRT, 'provider'); await user(d, G, 'customer', true)
  for (const [u, role] of [[id(20), 'provider'], [id(21), 'home_service_provider'], [id(22), 'estate_agent'], [id(23), 'organizer']]) await user(d, u, role)
  let r = await save(d, G, tk(1), 'Turkish', true)
  t('a guest session is refused', [r.ok, r.msg], [false, 'guest_not_allowed'])
  r = await save(d, G, tk(1), 'Turkish', false)
  t('  ...positive control: the SAME id without the guest claim is not refused as a guest (it is a customer row here)', r.ok, true)
  await as(d, 'pg', 'DELETE FROM public.event_push_tokens')
  r = await as(d, 'nos', 'SELECT public.save_event_push($1, $2)', [tk(1), 'Turkish'])
  t('a session with no user is refused', [r.ok, r.msg], [false, 'no_session'])
  r = await as(d, 'anon', 'SELECT public.save_event_push($1, $2)', [tk(1), 'Turkish'])
  t('anon cannot execute it', [r.ok, r.code], [false, '42501'])
  r = await as(d, 'svc', 'SELECT public.save_event_push($1, $2)', [tk(1), 'Turkish'])
  t('service_role cannot execute it', [r.ok, r.code], [false, '42501'])
  for (const [u, role] of [[PRT, 'provider'], [id(21), 'home_service_provider'], [id(22), 'estate_agent'], [id(23), 'organizer']]) {
    r = await save(d, u, tk(2))
    t(`a ${role} account is refused`, [r.ok, r.msg], [false, 'role_not_allowed'])
  }
  t('  ...and wrote nothing', await rowsOf(d), [])
  t('POSITIVE: a customer saves', (await save(d, A, tk(3), 'Turkish')).ok, true)
  t('POSITIVE: an admin saves', (await save(d, ADM, tk(4), 'English')).ok, true)
  t('both rows are there', await rowsOf(d), [['01', '0003', 'Turkish'], ['05', '0004', 'English']])
  t('an account with no profile row is refused (no_profile)', (await as(d, { u: id(30) }, 'SELECT public.save_event_push($1, $2)', [tk(5), 'Turkish'])).msg, 'no_profile')
  for (const [name, tok, lang, msg] of [['no token', null, 'Turkish', 'bad_token'], ['a malformed token', 'ExponentPushToken[short]', 'Turkish', 'bad_token'], ['a token with a space', 'ExponentPushToken[zz evtest 0001]', 'Turkish', 'bad_token'],
                                         ['a 65-character body', `ExponentPushToken[${'a'.repeat(65)}]`, 'Turkish', 'bad_token'], ['language tr', tk(6), 'tr', 'bad_lang'], ['language en', tk(6), 'en', 'bad_lang'],
                                         ['no language', tk(6), null, 'bad_lang'], ['a lowercase full name', tk(6), 'turkish', 'bad_lang']]) {
    const before = JSON.stringify(await rowsOf(d)); const x = await save(d, A, tok, lang)
    t(`${name}: refused, and A's row is unchanged`, [x.msg, JSON.stringify(await rowsOf(d)) === before], [msg, true])
  }
  for (const [i, lang] of ['English', 'Turkish', 'Arabic', 'Russian', 'Greek', 'French', 'Spanish', 'German', 'Persian'].entries()) {
    const x = await save(d, A, tk(40 + i), lang)
    if (!x.ok) { t(`POSITIVE: language ${lang} accepted`, x.msg, null) }
  }
  t('POSITIVE: all nine full English names are accepted (last one saved: Persian)', await rowsOf(d), [['01', '0048', 'Persian'], ['05', '0004', 'English']])
  t('both Expo prefixes are accepted (ExpoPushToken[...])', (await save(d, A, 'ExpoPushToken[zz-evtest-prefix]')).ok, true)
  yes('and a 10-character and a 64-character body are accepted (the limits)', (await save(d, A, `ExponentPushToken[${'a'.repeat(10)}]`)).ok && (await save(d, A, `ExponentPushToken[${'a'.repeat(64)}]`)).ok)
}

console.log('5. who can read and delete: own row only')
{
  await as(d, 'pg', 'DELETE FROM public.event_push_tokens')
  await save(d, A, tk(1)); await save(d, ADM, tk(2), 'English'); await save(d, B, tk(3), 'Greek')
  const ids = r => r.rows.map(x => x.user_id.slice(-2))
  t('POSITIVE: a customer reads exactly their own row', ids(await as(d, { u: A }, 'SELECT user_id FROM public.event_push_tokens')), ['01'])
  t('POSITIVE: B reads exactly B\'s', ids(await as(d, { u: B }, 'SELECT user_id FROM public.event_push_tokens')), ['02'])
  t('an admin reads only their own row, never another account\'s', ids(await as(d, { u: ADM }, 'SELECT user_id FROM public.event_push_tokens')), ['05'])
  t('  ...and asking for A\'s row by id returns nothing', (await as(d, { u: ADM }, 'SELECT user_id FROM public.event_push_tokens WHERE user_id = $1', [A])).rows.length, 0)
  t('an account with no row (C) reads nothing although three rows exist', (await as(d, { u: C }, 'SELECT user_id FROM public.event_push_tokens')).rows.length, 0)
  t('a session with no user reads nothing', (await as(d, 'nos', 'SELECT user_id FROM public.event_push_tokens')).rows.length, 0)
  t('anon: permission denied', (await as(d, 'anon', 'SELECT 1 FROM public.event_push_tokens')).code, '42501')
  t('POSITIVE: service_role reads all three rows', (await as(d, 'svc', 'SELECT user_id FROM public.event_push_tokens')).rows.length, 3)
  for (const [nm, sql] of [['INSERT', `INSERT INTO public.event_push_tokens (user_id, push_token, lang) VALUES ('${D}', '${tk(9)}', 'Turkish')`], ['UPDATE', `UPDATE public.event_push_tokens SET lang = 'German'`], ['DELETE', 'DELETE FROM public.event_push_tokens'], ['TRUNCATE', 'TRUNCATE public.event_push_tokens']])
    t(`service_role cannot ${nm}`, (await as(d, 'svc', sql)).code, '42501')
  for (const [nm, sql] of [['INSERT', `INSERT INTO public.event_push_tokens (user_id, push_token, lang) VALUES ('${A}', '${tk(9)}', 'Turkish')`], ['UPDATE', `UPDATE public.event_push_tokens SET lang = 'German'`], ['TRUNCATE', 'TRUNCATE public.event_push_tokens']]) {
    t(`a customer cannot ${nm} directly`, (await as(d, { u: A }, sql)).code, '42501')
    t(`an admin cannot ${nm} directly`, (await as(d, { u: ADM }, sql.replace(`'${A}'`, `'${ADM}'`))).code, '42501')
  }
  // a guest holding a row: planted by the owner role (a guest cannot save one)
  await as(d, 'pg', `INSERT INTO public.event_push_tokens (user_id, push_token, lang) VALUES ('${G}', '${tk(7)}', 'Turkish')`)
  t('POSITIVE: the planted guest row exists', await nrow(d, G), 1)
  t('a guest session reads nothing (not even its own planted row)', (await as(d, { u: G, guest: true }, 'SELECT user_id FROM public.event_push_tokens')).rows.length, 0)
  t('  ...positive control: the same id without the guest claim reads it', (await as(d, { u: G }, 'SELECT user_id FROM public.event_push_tokens')).rows.length, 1)
  await as(d, { u: G, guest: true }, 'DELETE FROM public.event_push_tokens')
  t('a guest session deletes nothing', await nrow(d, G), 1)
  await as(d, { u: G }, 'DELETE FROM public.event_push_tokens')
  t('  ...positive control: the same id without the guest claim deletes it', await nrow(d, G), 0)
  await as(d, { u: A }, 'DELETE FROM public.event_push_tokens WHERE user_id = $1', [B])
  await as(d, { u: ADM }, 'DELETE FROM public.event_push_tokens WHERE user_id = $1', [B])
  await as(d, { u: C }, 'DELETE FROM public.event_push_tokens')
  t('nobody else deleted B\'s row (a customer, an admin, an account with no row)', await nrow(d, B), 1)
  await as(d, { u: B }, 'DELETE FROM public.event_push_tokens')
  t('POSITIVE: B deletes their own row, and only that', [await nrow(d, B), await nrow(d, A), await nrow(d, ADM)], [0, 1, 1])
}

console.log('6. a shared phone, two phones, a new language, no double address')
{
  await as(d, 'pg', 'DELETE FROM public.event_push_tokens')
  await save(d, A, tk(1), 'Turkish')
  await save(d, A, tk(1), 'German')
  t('re-saving the same token with a new language replaces the language, still one row', await rowsOf(d), [['01', '0001', 'German']])
  await save(d, A, tk(2), 'English')
  t('a second phone on the same account replaces the first (latest wins), one row', await rowsOf(d), [['01', '0002', 'English']])
  await save(d, B, tk(2), 'Greek')
  t('a shared phone: the next account to say yes takes the row; A holds none', await rowsOf(d), [['02', '0002', 'Greek']])
  await save(d, A, tk(2), 'Turkish')
  t('  ...and the other way round (A takes it back): exactly one row holds the token', await rowsOf(d), [['01', '0002', 'Turkish']])
  t('POSITIVE: the unique key is what forbids two rows (a direct insert of a held token fails)', (await as(d, 'pg', `INSERT INTO public.event_push_tokens (user_id, push_token, lang) VALUES ('${C}', '${tk(2)}', 'Turkish')`)).code, '23505')
  // no double address
  await as(d, 'pg', 'DELETE FROM public.event_push_tokens')
  await as(d, 'pg', `UPDATE public.profiles SET push_token = $1 WHERE id = $2`, [tk(5), A])
  await as(d, 'pg', `UPDATE public.profiles SET push_token = $1 WHERE id = $2`, [tk(5), C])
  await save(d, A, tk(5), 'Turkish')
  t('the same phone saves: the row holds it and the caller\'s own profile token is NULL', [await rowsOf(d), await ptok(d, A)], [[['01', '0005', 'Turkish']], null])
  t('  ...another account\'s profile is never touched', await ptok(d, C), tk(5))
  await as(d, 'pg', `UPDATE public.profiles SET push_token = $1 WHERE id = $2`, [tk(6), B])
  await save(d, B, tk(7), 'Greek')
  t('POSITIVE: a different phone: the profile keeps its general token, the row holds the other', [await ptok(d, B), (await rowsOf(d)).map(r => r[1])], [tk(6), ['0005', '0007']])
  // both interleavings of two saves for one token (no real concurrency here: see the header)
  for (const order of [[A, B], [B, A]]) {
    await as(d, 'pg', 'DELETE FROM public.event_push_tokens')
    for (const u of order) await save(d, u, tk(8))
    t(`two accounts, one phone, order ${order.map(x => x.slice(-2)).join('>')}: one row, the later one`, await rowsOf(d), [[order[1].slice(-2), '0008', 'Turkish']])
  }
  // a refused save leaves everything as it was
  await as(d, 'pg', 'DELETE FROM public.event_push_tokens'); await as(d, 'pg', `UPDATE public.profiles SET push_token = $1 WHERE id = $2`, [tk(9), A])
  await save(d, A, tk(9), 'tr')
  t('a refused save (bad language) leaves the profile token and the table untouched', [await ptok(d, A), await rowsOf(d)], [tk(9), []])
}

console.log('7. the trigger')
{
  await as(d, 'pg', 'DELETE FROM public.event_push_tokens')
  await as(d, 'pg', 'UPDATE public.profiles SET push_token = NULL')
  const setTok = (who, u, tok) => as(d, who, 'UPDATE public.profiles SET push_token = $1 WHERE id = $2', [tok, u])
  await save(d, A, tk(1)); await save(d, ADM, tk(2), 'English')
  t('setup: A and the admin hold a row', await rowsOf(d), [['01', '0001', 'Turkish'], ['05', '0002', 'English']])
  t('a NEW general token written by the signed-in account itself (RLS update path) deletes its row', [(await setTok({ u: A }, A, tk(11))).ok, await nrow(d, A), await nrow(d, ADM)], [true, 0, 1])
  await save(d, A, tk(12))
  t('the same value written again (every launch) does NOT delete', [(await setTok({ u: A }, A, tk(11))).ok, await nrow(d, A)], [true, 1])
  await setTok('pg', A, null)
  t('NULL does NOT delete', await nrow(d, A), 1)
  await setTok('pg', A, tk(11)); await save(d, A, tk(12))
  t('a new token delivered by the OWNER role (the dedupe-style write) deletes it', [(await setTok('pg', A, tk(13))).ok, await nrow(d, A)], [true, 0])
  await save(d, A, tk(14))
  await as(d, 'pg', `INSERT INTO public.event_push_tokens (user_id, push_token, lang) VALUES ('${G}', '${tk(15)}', 'Turkish')`)
  const g = await as(d, { u: G, guest: true }, 'SELECT public.set_guest_push($1, $2)', [tk(16), 'Turkish'])
  t('  set_guest_push by a guest with a new token: allowed, and the planted row is gone, others untouched', [g.ok, await nrow(d, G), await nrow(d, A), await nrow(d, ADM)], [true, 0, 1, 1])
  await as(d, 'pg', `INSERT INTO public.event_push_tokens (user_id, push_token, lang) VALUES ('${G}', '${tk(15)}', 'Turkish')`)
  await as(d, { u: G, guest: true }, 'SELECT public.set_guest_push($1, $2)', [tk(16), 'Turkish'])
  t('  the same value through set_guest_push (every launch): the row survives', await nrow(d, G), 1)
  await as(d, { u: G, guest: true }, 'SELECT public.set_guest_push(NULL, $1)', ['Turkish'])
  t('  set_guest_push(NULL): row survives', await nrow(d, G), 1)
  t('a service_role write of a new token deletes the row (service_role has no DELETE on the table: the trigger is DEFINER)', [(await setTok('svc', A, tk(17))).ok, await nrow(d, A), await nrow(d, ADM)], [true, 0, 1])
  t('  POSITIVE: service_role really cannot delete directly', (await as(d, 'svc', 'DELETE FROM public.event_push_tokens')).code, '42501')
  // a phone that changes hands: A saved event-only; B then registers the SAME phone for general push
  await as(d, 'pg', 'DELETE FROM public.event_push_tokens'); await as(d, 'pg', 'UPDATE public.profiles SET push_token = NULL')
  await save(d, A, tk(60)); await save(d, C, tk(61))
  t('setup: A holds token 60, C holds token 61', await rowsOf(d), [['01', '0060', 'Turkish'], ['03', '0061', 'Turkish']])
  t('B registers token 60 as a general token: allowed', (await setTok({ u: B }, B, tk(60))).ok, true)
  t('A\'s event row (same token) is gone; C\'s row (another token) is untouched (positive control); B has none', [await nrow(d, A), await nrow(d, C), await nrow(d, B)], [0, 1, 0])
  t('  ...and B\'s profile really holds token 60 (the write went through)', await ptok(d, B), tk(60))
  await setTok({ u: B }, B, tk(60))
  t('  ...writing the same value again deletes nothing more', await nrow(d, C), 1)
  // INSERT path: a profiles row inserted WITH a token
  await as(d, 'pg', 'DELETE FROM public.event_push_tokens')
  await user(d, E)
  await save(d, E, tk(20))
  await as(d, 'pg', 'DELETE FROM public.profiles WHERE id = $1', [E])
  t('setup: E has a row and no profile', [await nrow(d, E), (await d.query('SELECT count(*)::int n FROM public.profiles WHERE id = $1', [E])).rows[0].n], [1, 0])
  await as(d, 'pg', `INSERT INTO public.profiles (id, role, push_token) VALUES ($1, 'customer', NULL)`, [E])
  t('inserting the profile WITHOUT a token does not delete the row', await nrow(d, E), 1)
  await as(d, 'pg', 'DELETE FROM public.profiles WHERE id = $1', [E])
  await as(d, 'pg', `INSERT INTO public.profiles (id, role, push_token) VALUES ($1, 'customer', $2)`, [E, tk(21)])
  t('inserting the profile WITH a token deletes it', await nrow(d, E), 0)
  // an ERROR in the trigger's delete does not fail the profile write (a lock wait is not tested: one connection)
  await save(d, A, tk(22))
  await d.exec(`CREATE FUNCTION public.zz_block() RETURNS trigger LANGUAGE plpgsql AS $z$ BEGIN RAISE EXCEPTION 'zz_block'; END $z$; CREATE TRIGGER zz_block BEFORE DELETE ON public.event_push_tokens FOR EACH ROW EXECUTE FUNCTION public.zz_block()`)
  t('POSITIVE: the failing delete does fail on its own', (await as(d, 'pg', 'DELETE FROM public.event_push_tokens WHERE user_id = $1', [A])).msg, 'zz_block')
  t('a new token still goes through; the row is still there (its delete failed quietly)', [(await setTok({ u: A }, A, tk(23))).ok, await ptok(d, A), await nrow(d, A)], [true, tk(23), 1])
  await d.exec('DROP TRIGGER zz_block ON public.event_push_tokens; DROP FUNCTION public.zz_block()')
  // the existing guard still bites and a token-only write still passes
  t('the existing guard still refuses a name change (positive: the token write above passed)', (await as(d, { u: A }, `UPDATE public.profiles SET full_name = 'x' WHERE id = $1`, [A])).msg, 'name locked')
}

console.log('8. forget_event_push: exact match only, silent')
{
  await as(d, 'pg', 'DELETE FROM public.event_push_tokens')
  await save(d, A, tk(1)); await save(d, B, tk(2))
  const forget = (who, tok) => as(d, who, 'SELECT public.forget_event_push($1)', [tok])
  for (const [nm, tok] of [['an unknown valid token', tk(99)], ['a malformed token', 'x'], ['NULL', null], ['the token in another letter case', tk(1).replace('zz-evtest', 'ZZ-EVTEST')], ['the token without its closing bracket', tk(1).slice(0, -1)]]) {
    const r = await forget('anon', tok)
    t(`anon, ${nm}: silent success and nothing deleted`, [r.ok, r.rows.length, (await nrow(d, A)) + (await nrow(d, B))], [true, 1, 2])
  }
  const same = (await as(d, 'anon', 'SELECT public.forget_event_push($1)', [tk(99)])).rows[0], none = (await as(d, 'anon', 'SELECT public.forget_event_push($1)', [tk(1)])).rows[0]
  t('POSITIVE: the exact token (anon) deletes that row only; the answer is the same shape as for an unknown token', [await nrow(d, A), await nrow(d, B), JSON.stringify(same) === JSON.stringify(none)], [0, 1, true])
  t('POSITIVE: a signed-in account forgets its own phone', [(await forget({ u: B }, tk(2))).ok, await nrow(d, B)], [true, 0])
  await save(d, A, tk(3))
  t('POSITIVE: a guest session can forget too (the sign-out retry under a new guest session)', [(await forget({ u: G, guest: true }, tk(3))).ok, await nrow(d, A)], [true, 0])
  t('service_role cannot execute it', (await forget('svc', tk(3))).code, '42501')
  await save(d, A, tk(4))
  t('one account\'s forget with ANOTHER account\'s token deletes that row (a token string is the address itself): documented, not a denial', [(await forget({ u: B }, tk(4))).ok, await nrow(d, A)], [true, 0])
}

console.log('9. account deletion takes the row along')
{
  await as(d, 'pg', 'DELETE FROM public.event_push_tokens')
  await user(d, D)
  await save(d, D, tk(1)); await save(d, A, tk(2))
  const x = await as(d, { u: D }, 'SELECT public.delete_own_account()')
  t('delete_own_account runs for an account with a row', x.ok, true)
  t('the account, its profile and its row are gone; the other account\'s row is not', [(await d.query('SELECT count(*)::int n FROM auth.users WHERE id = $1', [D])).rows[0].n, await nrow(d, D), await nrow(d, A)], [0, 0, 1])
}

console.log('10. undo, then re-apply')
{
  const { d: d2, r } = await built()
  t('fresh build', r.msg, null)
  await user(d2, A); await user(d2, B); await save(d2, A, tk(1))
  const trigBefore = (await d2.query(`SELECT tgname FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass AND NOT tgisinternal AND tgname NOT LIKE 'event\\_push%' ORDER BY 1`)).rows.map(x => x.tgname)
  const u = await applyFile(d2, U)
  t('the undo applies with a row in the table', u.msg, null)
  t('the table, three functions and two triggers are gone; the guard trigger remains',
    [(await d2.query(`SELECT to_regclass('public.event_push_tokens') IS NULL a`)).rows[0].a, (await d2.query(`SELECT count(*)::int n FROM pg_proc WHERE proname IN ('save_event_push','forget_event_push','event_push_general_token_wins')`)).rows[0].n,
     (await d2.query(`SELECT tgname FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass AND NOT tgisinternal ORDER BY 1`)).rows.map(x => x.tgname)], [true, 0, trigBefore])
  t('the ledger: 20261318 row gone, the undo recorded', (await d2.query(`SELECT filename FROM public.schema_migrations_applied WHERE filename ~ '^2026131[89]' ORDER BY 1`)).rows.map(x => x.filename), ['20261319_undo_event_push_tokens.sql'])
  t('verify_schema after the undo: the 20261318 row reads false, the report filter drops its rows, the undo row (end state) is true', [await tokRows(d2, TOK), await tokRows(d2, TOK_U)], [[false], [true]])
  const kept = async dd => (await as(dd, 'pg', `WITH report(section, migration, object, status) AS (VALUES ('H','20261318_event_push_tokens','x','OK'),('H','20261319_undo_event_push_tokens','x','OK'),('A','20261290_events_organiser','x','OK'))
      ${FILTER} ORDER BY r.migration`)).rows?.map(r => r.migration.slice(0, 8))
  t('the report filter drops 20261318 once its undo is recorded', await kept(d2), ['20261290', '20261319'])
  t('a profile token write still works', (await as(d2, 'pg', 'UPDATE public.profiles SET push_token = $1 WHERE id = $2', [tk(5), A])).ok, true)
  t('the RPCs are gone for the app', (await save(d2, A, tk(1))).code, '42883')
  const re = await applyFile(d2, F)
  t('20261318 applies AGAIN after the undo (ledger row was removed)', re.msg, null)
  t('  ...and everything is back, green', [await tokRows(d2, TOK), await kept(d2).then(k => k.length), (await save(d2, A, tk(1))).ok, await nrow(d2, A)], [[true], 3, true, 1])
  // undo refusals
  const d3 = await fresh()
  t('the undo on a database without 20261318: refused', (await applyFile(d3, U)).msg?.includes('not recorded in the ledger'), true)
  const { d: d4 } = await built()
  await d4.exec(`CREATE OR REPLACE FUNCTION public.forget_event_push(p_token text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $f$ BEGIN NULL; END $f$`)
  t('the undo when a body changed since: refused, nothing dropped', [(await applyFile(d4, U)).msg?.includes('is not the one 20261318 installed'), (await d4.query(`SELECT to_regclass('public.event_push_tokens') IS NOT NULL a`)).rows[0].a], [true, true])
  const { d: d5 } = await built()
  await d5.exec(`CREATE FUNCTION public.zz_sender() RETURNS void LANGUAGE sql AS $f$ SELECT push_token FROM public.event_push_tokens $f$`)
  t('the undo when a sender function reads the table: refused', (await applyFile(d5, U)).msg?.includes('another function mentions event_push_tokens'), true)
  const { d: d6 } = await built()
  await d6.exec(`CREATE VIEW public.zz_v AS SELECT user_id FROM public.event_push_tokens`)
  t('the undo when a view reads the table: refused', (await applyFile(d6, U)).msg?.includes('a view or a foreign key depends'), true)
  const dir = mkdtempSync(join(tmpdir(), 'evpt-'))
  const bad1 = join(dir, 'undo-drops-guard.sql'); writeFileSync(bad1, USQL.replace('DROP TABLE public.event_push_tokens;', 'DROP TABLE public.event_push_tokens;\nDROP TRIGGER guard_profile_ban ON public.profiles;'))
  const { d: d7 } = await built()
  t('MUTANT: an undo that also drops another profiles trigger is refused by its own assertion', (await applyFile(d7, bad1)).msg?.includes('UNDO_EVPT: the triggers of profiles'), true)
  const bad2 = join(dir, 'undo-leaves-fn.sql'); writeFileSync(bad2, USQL.replace('DROP FUNCTION public.forget_event_push(text);', ''))
  const { d: d8 } = await built()
  t('MUTANT: an undo that leaves a function behind is refused', (await applyFile(d8, bad2)).msg?.includes('UNDO_EVPT: an event_push_tokens object is still there'), true)
}

console.log('11. verify_schema: registered objects exist; red when a guard drifts')
{
  const reg = sec => [...VS.matchAll(new RegExp(`^\\s*\\('20261318_event_push_tokens','([^']+)'\\),?\\s*$`, 'gm'))].map(m => m[1])
  const names = reg()
  console.log('    registered names (A/C/D/E/F/G): ' + names.join(', '))
  const ex = async (dd, n) => (await dd.query(`SELECT (to_regclass('public.'||$1) IS NOT NULL OR EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = $1)
        OR EXISTS (SELECT 1 FROM pg_trigger WHERE NOT tgisinternal AND tgname = $1) OR EXISTS (SELECT 1 FROM pg_constraint WHERE conname = $1) OR EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = $1)) e`, [n])).rows[0].e
  const pre = await fresh()
  t('every registered object exists after the apply, and none exists before (so they are red until applied)', [(await Promise.all(names.map(n => ex(d, n)))).every(Boolean), (await Promise.all(names.map(n => ex(pre, n)))).some(Boolean)], [true, false])
  t('registered rows: 1 table (A), 3 functions (C), 2 triggers (D), 5 constraints (E), 2 indexes (F), 2 grants (G) = 15 rows over 11 distinct names', [names.length, new Set(names).size], [15, 11])
  const mut = async sql => { const { d: dd } = await built(); await dd.exec(sql); return tokRows(dd, TOK) }
  for (const [nm, sql] of [
    ['authenticated gets INSERT', 'GRANT INSERT ON public.event_push_tokens TO authenticated'], ['anon gets SELECT', 'GRANT SELECT ON public.event_push_tokens TO anon'],
    ['service_role gets DELETE', 'GRANT DELETE ON public.event_push_tokens TO service_role'], ['a column-level grant', 'GRANT UPDATE (lang) ON public.event_push_tokens TO authenticated'],
    ['RLS switched off', 'ALTER TABLE public.event_push_tokens DISABLE ROW LEVEL SECURITY'], ['RLS forced', 'ALTER TABLE public.event_push_tokens FORCE ROW LEVEL SECURITY'],
    ['a third policy', `CREATE POLICY zz ON public.event_push_tokens FOR SELECT TO authenticated USING (true)`], ['the select policy loses the guest test', `ALTER POLICY event_push_tokens_select_own ON public.event_push_tokens USING (user_id = (select auth.uid()))`],
    ['a column is added', 'ALTER TABLE public.event_push_tokens ADD COLUMN created_at timestamptz'], ['the language CHECK admits tr', `ALTER TABLE public.event_push_tokens DROP CONSTRAINT event_push_tokens_lang_check; ALTER TABLE public.event_push_tokens ADD CONSTRAINT event_push_tokens_lang_check CHECK (lang = ANY (ARRAY['English','Turkish','Arabic','Russian','Greek','French','Spanish','German','Persian','tr']))`],
    ['PUBLIC may execute save_event_push', 'GRANT EXECUTE ON FUNCTION public.save_event_push(text,text) TO PUBLIC'], ['anon may execute save_event_push', 'GRANT EXECUTE ON FUNCTION public.save_event_push(text,text) TO anon'],
    ['forget_event_push loses anon', 'REVOKE EXECUTE ON FUNCTION public.forget_event_push(text) FROM anon'], ['the trigger function is executable by authenticated', 'GRANT EXECUTE ON FUNCTION public.event_push_general_token_wins() TO authenticated'],
    ['a body changes (one more comment)', `CREATE OR REPLACE FUNCTION public.forget_event_push(p_token text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $f$ BEGIN RETURN; END $f$`],
    ['the update trigger is dropped', 'DROP TRIGGER event_push_general_token_wins_upd ON public.profiles'], ['the insert trigger is dropped', 'DROP TRIGGER event_push_general_token_wins_ins ON public.profiles'],
    ['the update trigger is disabled', 'ALTER TABLE public.profiles DISABLE TRIGGER event_push_general_token_wins_upd'],
    ['the update trigger loses its WHEN', `DROP TRIGGER event_push_general_token_wins_upd ON public.profiles; CREATE TRIGGER event_push_general_token_wins_upd AFTER UPDATE OF push_token ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.event_push_general_token_wins()`],
  ]) t(`RED: the token notices: ${nm}`, await mut(sql), [false])
}

console.log('12. mutants of the migration file: every guard refuses')
{
  const dir = mkdtempSync(join(tmpdir(), 'evpt-mut-'))
  let n = 0
  // neutral = the structural EVPT_CHECK raises are turned into notices, so the BEHAVIOUR probe has to catch the mutant on its own.
  const neutralise = s => s.replaceAll("RAISE EXCEPTION 'EVPT_CHECK:", "RAISE NOTICE 'EVPT_CHECK:")
  const mutant = async (name, from, to, { neutral = true, msg, count = 1 } = {}) => {
    if (SQL.split(from).length - 1 !== count) { bad++; total++; console.log(`  ✗ ${name}: anchor found ${SQL.split(from).length - 1} times, want ${count}`); return }
    let s = SQL.replace(from, () => to)
    if (neutral) s = neutralise(s)
    const p = join(dir, `m${++n}.sql`); writeFileSync(p, s)
    const { r } = await built(p)
    t(`${name}: refused (${neutral ? 'by the probe' : 'by a structural check'})`, [r.ok, (r.msg || '').includes(msg)], [false, true])
  }
  const lbl = s => 'EVPT_PROBE failed:'
  const GUESTCHK = "IF public.is_anonymous_session() IS DISTINCT FROM false THEN"
  const ROLECHK = "IF v_role <> ALL (ARRAY['customer', 'admin']) THEN"
  // behaviour mutants (structure checks neutralised)
  await mutant('a guest may save', GUESTCHK, 'IF false THEN', { msg: '#1 guest is refused' })
  await mutant('no role check at all', ROLECHK, 'IF false THEN', { msg: '#5 a provider account is refused' })
  await mutant('admins refused', "ARRAY['customer', 'admin']", "ARRAY['customer']", { msg: '#19 POSITIVE an admin account may save' })
  await mutant('no takeover (the other account\'s row stays)', 'DELETE FROM public.event_push_tokens WHERE push_token = p_token AND user_id IS DISTINCT FROM v_uid;', 'NULL;', { msg: '#20 POSITIVE a shared phone' })
  await mutant('the caller\'s own profile token is not cleared', '  UPDATE public.profiles SET push_token = NULL WHERE id = v_uid AND push_token = p_token;', '  NULL;', { msg: '#25 the row exists and the caller' })
  await mutant('every account\'s profile token is cleared (not only the caller\'s)', '  UPDATE public.profiles SET push_token = NULL WHERE id = v_uid AND push_token = p_token;', '  UPDATE public.profiles SET push_token = NULL WHERE push_token = p_token;', { msg: '#28 the other account' })
  await mutant('the caller\'s profile token is cleared even when it differs', '  UPDATE public.profiles SET push_token = NULL WHERE id = v_uid AND push_token = p_token;', '  UPDATE public.profiles SET push_token = NULL WHERE id = v_uid;', { msg: '#31 the profile keeps its general token' })
  await mutant('a bad token reaches the table CHECK instead of the function', "IF p_token IS NULL OR p_token !~ '^Expo(nent)?PushToken\\[[A-Za-z0-9_-]{10,64}\\]$' THEN\n    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'bad_token';", "IF p_token IS NULL THEN\n    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'bad_token';", { msg: '#6 a bad token is refused' })
  await mutant('the trigger also fires on the same value', ' AND NEW.push_token IS DISTINCT FROM OLD.push_token)\n  EXECUTE', ')\n  EXECUTE', { msg: '#33 it did NOT delete the row' })
  await mutant('the trigger also fires on NULL', 'FOR EACH ROW WHEN (NEW.push_token IS NOT NULL AND NEW.push_token IS DISTINCT FROM OLD.push_token)', 'FOR EACH ROW WHEN (NEW.push_token IS DISTINCT FROM OLD.push_token)', { msg: '#35 NULL did NOT delete the row' })
  await mutant('the trigger deletes every account\'s row', 'DELETE FROM public.event_push_tokens WHERE user_id = NEW.id OR push_token = NEW.push_token;', 'DELETE FROM public.event_push_tokens WHERE true;', { msg: '#23 it deleted that account' })
  await mutant('the trigger never deletes', 'DELETE FROM public.event_push_tokens WHERE user_id = NEW.id OR push_token = NEW.push_token;', 'NULL;', { msg: '#23 it deleted that account' })
  await mutant('the trigger can fail the profile write', "EXCEPTION WHEN OTHERS THEN\n    RAISE WARNING 'event_push_tokens: clearing on a new general token failed (SQLSTATE %)', SQLSTATE;", "EXCEPTION WHEN no_data_found THEN\n    RAISE WARNING 'event_push_tokens: clearing on a new general token failed (SQLSTATE %)', SQLSTATE;", { msg: '#84 a new general token is written anyway' })
  await mutant('the select policy lets a guest read', "FOR SELECT TO authenticated\n  USING (user_id = (select auth.uid()) AND NOT (select public.is_anonymous_session()));", "FOR SELECT TO authenticated\n  USING (user_id = (select auth.uid()));", { msg: '#57 a guest session reads nothing' })
  await mutant('the select policy lets everyone read everyone', "FOR SELECT TO authenticated\n  USING (user_id = (select auth.uid()) AND NOT (select public.is_anonymous_session()));", "FOR SELECT TO authenticated\n  USING (true);", { msg: '#45 an admin reads nobody else' })
  await mutant('the delete policy lets a guest delete', "FOR DELETE TO authenticated\n  USING (user_id = (select auth.uid()) AND NOT (select public.is_anonymous_session()));", "FOR DELETE TO authenticated\n  USING (user_id = (select auth.uid()));", { msg: '#59 the guest\'s row is still there' })
  await mutant('the delete policy lets everyone delete everything', "FOR DELETE TO authenticated\n  USING (user_id = (select auth.uid()) AND NOT (select public.is_anonymous_session()));", "FOR DELETE TO authenticated\n  USING (true);", { msg: '#62 both rows are still there' })
  await mutant('RLS never switched on', 'ALTER TABLE public.event_push_tokens ENABLE ROW LEVEL SECURITY;', '', { msg: '#46' })
  await mutant('authenticated may insert', 'GRANT SELECT, DELETE ON public.event_push_tokens TO authenticated;', 'GRANT SELECT, DELETE, INSERT ON public.event_push_tokens TO authenticated;', { msg: '#53 a customer cannot insert' })
  await mutant('authenticated may update', 'GRANT SELECT, DELETE ON public.event_push_tokens TO authenticated;', 'GRANT SELECT, DELETE, UPDATE ON public.event_push_tokens TO authenticated;', { msg: '#54 a customer cannot update' })
  await mutant('service_role may delete', 'GRANT SELECT ON public.event_push_tokens TO service_role;', 'GRANT SELECT, DELETE ON public.event_push_tokens TO service_role;', { msg: '#52 service_role cannot delete' })
  await mutant('service_role may insert', 'GRANT SELECT ON public.event_push_tokens TO service_role;', 'GRANT SELECT, INSERT ON public.event_push_tokens TO service_role;', { msg: '#50 service_role cannot insert' })
  await mutant('anon may read the table', 'GRANT SELECT, DELETE ON public.event_push_tokens TO authenticated;', 'GRANT SELECT, DELETE ON public.event_push_tokens TO authenticated;\nGRANT SELECT ON public.event_push_tokens TO anon;', { msg: '#48 anon has no privilege' })
  await mutant('anon may execute save_event_push', 'GRANT EXECUTE ON FUNCTION public.save_event_push(text, text) TO authenticated;', 'GRANT EXECUTE ON FUNCTION public.save_event_push(text, text) TO authenticated, anon;', { msg: '#3 anon cannot execute it' })
  await mutant('service_role may execute save_event_push', 'GRANT EXECUTE ON FUNCTION public.save_event_push(text, text) TO authenticated;', 'GRANT EXECUTE ON FUNCTION public.save_event_push(text, text) TO authenticated, service_role;', { msg: '#4 service_role cannot execute it' })
  await mutant('forget_event_push is not callable signed out', 'GRANT EXECUTE ON FUNCTION public.forget_event_push(text) TO anon, authenticated;', 'GRANT EXECUTE ON FUNCTION public.forget_event_push(text) TO authenticated;', { msg: '#66' })
  await mutant('forget_event_push matches loosely (case-insensitive)', 'DELETE FROM public.event_push_tokens WHERE push_token = p_token;', 'DELETE FROM public.event_push_tokens WHERE lower(push_token) = lower(p_token);', { msg: '#70 nothing was deleted by any of those' })
  await mutant('forget_event_push deletes everything', 'DELETE FROM public.event_push_tokens WHERE push_token = p_token;', 'DELETE FROM public.event_push_tokens;', { msg: '#70 nothing was deleted by any of those' })
  await mutant('forget_event_push complains about a bad token', "IF p_token IS NULL OR p_token !~ '^Expo(nent)?PushToken\\[[A-Za-z0-9_-]{10,64}\\]$' THEN\n    RETURN;", "IF p_token IS NULL OR p_token !~ '^Expo(nent)?PushToken\\[[A-Za-z0-9_-]{10,64}\\]$' THEN\n    RAISE EXCEPTION 'bad_token';", { msg: '#67 forget with a malformed token' })
  await mutant('the account delete does not cascade', 'REFERENCES auth.users (id) ON DELETE CASCADE', 'REFERENCES auth.users (id)', { msg: '#78 the account deletes itself' })
  await mutant('the token format CHECK is gone', "  CONSTRAINT event_push_tokens_push_token_check CHECK (push_token ~ '^Expo(nent)?PushToken\\[[A-Za-z0-9_-]{10,64}\\]$'),\n", '', { msg: '#87 a token of the wrong shape' })
  await mutant('the language CHECK is gone', "  CONSTRAINT event_push_tokens_lang_check CHECK (lang = ANY (ARRAY['English','Turkish','Arabic','Russian','Greek','French','Spanish','German','Persian']))\n", "  CONSTRAINT event_push_tokens_lang_check CHECK (true)\n", { msg: '#86 the language tr' })
  await mutant('the trigger deletes only by account (not by token)', 'DELETE FROM public.event_push_tokens WHERE user_id = NEW.id OR push_token = NEW.push_token;', 'DELETE FROM public.event_push_tokens WHERE user_id = NEW.id;', { msg: '#93 the first account' })
  await mutant('the trigger deletes only by token (not by account)', 'DELETE FROM public.event_push_tokens WHERE user_id = NEW.id OR push_token = NEW.push_token;', 'DELETE FROM public.event_push_tokens WHERE push_token = NEW.push_token;', { msg: '#23 it deleted that account' })
  await mutant('save_event_push drops Persian from its language list', "'Spanish','German','Persian']) THEN", "'Spanish','German']) THEN", { msg: '#89 POSITIVE save_event_push accepts Persian' })
  // structural mutants (checks ON): the catalog reading refuses
  await mutant('the unique token key is gone', '  CONSTRAINT event_push_tokens_push_token_key UNIQUE (push_token),\n', '', { neutral: false, msg: 'EVPT_CHECK: the constraints are' })
  await mutant('the advisory lock is gone', 'PERFORM pg_advisory_xact_lock(hashtextextended(\'public.event_push_tokens\', 0));', 'NULL;', { neutral: false, msg: 'save_event_push does not have the designed shape' })
  await mutant('the profile row is no longer locked', 'WHERE p.id = v_uid FOR NO KEY UPDATE;', 'WHERE p.id = v_uid;', { neutral: false, msg: 'save_event_push does not have the designed shape' })
  await mutant('the guest test accepts NULL', GUESTCHK, 'IF public.is_anonymous_session() IS TRUE THEN', { neutral: false, msg: 'save_event_push does not have the designed shape' })
  await mutant('save_event_push is SECURITY INVOKER', "RETURNS void\nLANGUAGE plpgsql\nSECURITY DEFINER\nSET search_path = ''\nSET lock_timeout = '3s'\nAS $function$\nDECLARE\n  v_uid", "RETURNS void\nLANGUAGE plpgsql\nSET search_path = ''\nSET lock_timeout = '3s'\nAS $function$\nDECLARE\n  v_uid", { neutral: false, msg: 'save_event_push is not a postgres-owned plpgsql SECURITY DEFINER' })
  await mutant('save_event_push has a search_path', "SET search_path = ''\nSET lock_timeout = '3s'\nAS $function$\nDECLARE\n  v_uid", "SET search_path = public\nSET lock_timeout = '3s'\nAS $function$\nDECLARE\n  v_uid", { neutral: false, msg: 'save_event_push is not a postgres-owned plpgsql SECURITY DEFINER' })
  await mutant('the trigger function is executable by authenticated', 'GRANT EXECUTE ON FUNCTION public.save_event_push(text, text) TO authenticated;', 'GRANT EXECUTE ON FUNCTION public.save_event_push(text, text) TO authenticated;\nGRANT EXECUTE ON FUNCTION public.event_push_general_token_wins() TO authenticated;', { neutral: false, msg: 'EXECUTE on event_push_general_token_wins is held by authenticated' })
  await mutant('a third policy (INSERT for authenticated)', 'REVOKE ALL ON public.event_push_tokens FROM PUBLIC', "CREATE POLICY zz_ins ON public.event_push_tokens FOR INSERT TO authenticated WITH CHECK (true);\nREVOKE ALL ON public.event_push_tokens FROM PUBLIC", { neutral: false, msg: 'EVPT_CHECK: the policy set is' })
  await mutant('the migration drops another profiles trigger', 'COMMENT ON TABLE public.event_push_tokens IS', 'DROP TRIGGER guard_profile_ban ON public.profiles;\nCOMMENT ON TABLE public.event_push_tokens IS', { neutral: false, msg: 'a pre-existing trigger of profiles changed' })
  await mutant('the update trigger drops its WHEN', 'FOR EACH ROW WHEN (NEW.push_token IS NOT NULL AND NEW.push_token IS DISTINCT FROM OLD.push_token)', 'FOR EACH ROW', { neutral: false, msg: 'the two triggers are not as designed' })
  await mutant('the trigger function has no safety net (shape)', "EXCEPTION WHEN OTHERS THEN\n    RAISE WARNING", "EXCEPTION WHEN no_data_found THEN\n    RAISE WARNING", { neutral: false, msg: 'turn any error into a warning', count: 1 })
  await mutant('the table has a stray default (lang)', "lang       text NOT NULL,", "lang       text NOT NULL DEFAULT 'Turkish',", { neutral: false, msg: 'EVPT_CHECK: the columns are' })
  await mutant('the table has an extra column', "lang       text NOT NULL,", "lang       text NOT NULL,\n  push_lang  text,", { neutral: false, msg: 'EVPT_CHECK: the columns are' })
  await mutant('save_event_push loses its lock_timeout', "SET lock_timeout = '3s'\n", '', { neutral: false, msg: 'is not a postgres-owned plpgsql SECURITY DEFINER' })
  await mutant('the select policy is not in the wrapped (select auth.uid()) form', "FOR SELECT TO authenticated\n  USING (user_id = (select auth.uid()) AND NOT (select public.is_anonymous_session()));", "FOR SELECT TO authenticated\n  USING (user_id = auth.uid() AND NOT (select public.is_anonymous_session()));", { neutral: false, msg: 'both policies must test' })
  await mutant('the trigger WARNING prints the token', "RAISE WARNING 'event_push_tokens: clearing on a new general token failed (SQLSTATE %)', SQLSTATE;", "RAISE WARNING 'clearing failed for % (SQLSTATE %)', NEW.push_token, SQLSTATE;", { neutral: false, msg: 'names no token' })
  {
    const base = SQL.replace("RAISE WARNING 'event_push_tokens: clearing on a new general token failed (SQLSTATE %)', SQLSTATE;", () => "RAISE WARNING 'clearing failed for % (SQLSTATE %)', NEW.push_token, SQLSTATE;")
    const p = join(dir, 'warn-leak.sql'); writeFileSync(p, neutralise(base))
    const { d: dm } = await built(p)
    t('RED: the test\'s own WARNING check notices a leaking trigger (structural check neutralised)', await warnLeaks(dm), true)
  }
  // pre-flight refusals
  const pre = async (name, fix, msg) => { const d9 = await freshDb(fix); await applyFile(d9, F_GUEST); const r = await applyFile(d9, F); t(`pre-flight: ${name}`, [r.ok, (r.msg || '').includes(msg)], [false, true]) }
  await pre('profiles without a cascading FK to auth.users', FIX.replace('REFERENCES auth.users(id) ON DELETE CASCADE', 'REFERENCES auth.users(id)'), 'cascading foreign key')
  await pre('delete_own_account no longer ends at auth.users', FIX.replace('DELETE FROM auth.users WHERE id = auth.uid();', 'NULL;'), 'no longer ends at auth.users')
  await pre('is_anonymous_session missing the pinned search_path', FIX.replace("STABLE SET search_path TO '' AS $$ SELECT coalesce((auth.jwt()", () => 'STABLE AS $$ SELECT coalesce((auth.jwt()'), 'is_anonymous_session()')
  { const d9 = await fresh(); await d9.exec('CREATE TABLE public.event_push_tokens (x int)'); const r = await applyFile(d9, F); t('pre-flight: an object with the name already exists', [r.ok, (r.msg || '').includes('already exists')], [false, true]) }
  { const d9 = await fresh(); await d9.exec(`CREATE TRIGGER event_push_general_token_wins_upd BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.guard_x()`); const r = await applyFile(d9, F); t('pre-flight: a trigger with our name already exists', [r.ok, (r.msg || '').includes('already exists')], [false, true]) }
  { const d9 = await freshDb(FIX.replace('role text NOT NULL', 'rol text NOT NULL').replace("CHECK (role IN", "CHECK (rol IN")); await applyFile(d9, F_GUEST).catch(() => {}); const r = await applyFile(d9, F); t('pre-flight: profiles without a role column', [r.ok, (r.msg || '').includes('role (text)')], [false, true]) }
}

console.log(`\n${bad ? bad + ' FAILED of ' : 'ALL PASS: '}${total} checks`)
process.exit(bad ? 1 : 0)
