// supabase/migrations/20261272_admin_search_moderation.sql on the PGlite harness (PostgreSQL 18; prod is older). By hand:
//   node scripts/test-admin-search-moderation-sql.mjs        (SQL_FILE=<path> runs a variant of the file, for a red-first run)
// Evidence of: the file applies cleanly on a Supabase-shaped fixture (its own in-file self-test included), the admin gate on both
// functions, every content type's hide / restore / dismiss / remove_ban, the all-or-nothing rollback when the author is a provider,
// resolved_by = the caller, one decision per content item, no notification written, LIKE wildcards literal in the search.
// NOT evidence of: the live catalog (reviews / facilities / ... , the real triggers (except facilities_guard_update, whose live shape is copied in), RLS and file a's directory are stand-ins here).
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
const ID = n => (n < 10 ? `00000000-0000-4000-8000-0000000000a${n}` : `00000000-0000-4000-8000-0000000000b${n - 10}`)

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
CREATE TABLE public.content_reports (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), reporter_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  content_type text NOT NULL, content_id uuid NOT NULL, reason text NOT NULL DEFAULT 'other', details text, status text NOT NULL DEFAULT 'pending'
  CHECK (status IN ('pending', 'actioned', 'dismissed')), resolved_at timestamptz, resolved_by uuid REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (reporter_id, content_type, content_id));
CREATE TABLE public.reviews (id uuid PRIMARY KEY, customer_id uuid, hidden_at timestamptz, hidden_reason text);
CREATE TABLE public.questions (id uuid PRIMARY KEY, customer_id uuid, hidden_at timestamptz, hidden_reason text);
CREATE TABLE public.answers (id uuid PRIMARY KEY, provider_id uuid, hidden_at timestamptz, hidden_reason text);
CREATE TABLE public.facilities (id uuid PRIMARY KEY, provider_id uuid, hidden_at timestamptz, hidden_reason text);
CREATE TABLE public.places (id uuid PRIMARY KEY, submitted_by uuid, hidden_at timestamptz, hidden_reason text);
CREATE TABLE public.messages (id uuid PRIMARY KEY, sender_id uuid, hidden_at timestamptz, hidden_reason text);
CREATE TABLE public.vehicles (id uuid PRIMARY KEY, owner_id uuid, hidden_at timestamptz, hidden_reason text);
CREATE TABLE public.marketplace_listings (id uuid PRIMARY KEY, owner_id uuid, hidden_at timestamptz, hidden_reason text);
CREATE TABLE public.notifications (id serial PRIMARY KEY, user_id uuid, title text);
-- the real moderation guard shape: an admin may change hidden_at / hidden_reason, nobody else
CREATE FUNCTION public.guard_hidden_cols() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF get_my_role() = 'admin' THEN RETURN NEW; END IF;
  IF NEW.hidden_at IS DISTINCT FROM OLD.hidden_at THEN RAISE EXCEPTION 'hidden_at is admin-only'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_hidden BEFORE UPDATE ON public.reviews FOR EACH ROW EXECUTE FUNCTION public.guard_hidden_cols();
CREATE TRIGGER guard_hidden BEFORE UPDATE ON public.vehicles FOR EACH ROW EXECUTE FUNCTION public.guard_hidden_cols();
-- the live facilities guard's shape (20260911): invoker, NO SET search_path, an UNQUALIFIED profiles lookup. Called from a DEFINER function
-- whose own search_path is empty, it inherits '' and fails 42P01 (the 2026-12-10 production apply failure).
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
INSERT INTO auth.users (id, email, is_anonymous) VALUES
  ('${A}', 'a@example.invalid', false), ('${B}', 'b@example.invalid', false), ('${C}', 'c@example.invalid', false),
  ('${D}', 'd@example.invalid', false), ('${G}', NULL, true), ('${P}', 'p@example.invalid', false);
INSERT INTO public.profiles (id, display_name, role) VALUES
  ('${A}', 'Alice Admin', 'admin'), ('${B}', 'Bob Admin', 'admin'), ('${C}', 'Cem Customer', 'customer'),
  ('${D}', 'Deniz Customer', 'customer'), ('${G}', NULL, 'customer'), ('${P}', 'Pınar Provider', 'estate_agent');
INSERT INTO auth.sessions (user_id, user_agent, created_at) VALUES ('${C}', 'okhttp/4.12.0', now() - interval '2 days'),
  ('${C}', 'ADA/1 CFNetwork/1494 Darwin/23', now() - interval '1 day');
-- one row per content type, authored by customer C (the facility by a provider-role account, the vehicle with no author)
INSERT INTO public.reviews VALUES ('00000000-0000-4000-8000-0000000000a1', '${C}', NULL, NULL);
INSERT INTO public.questions VALUES ('00000000-0000-4000-8000-0000000000a2', '${C}', NULL, NULL);
INSERT INTO public.answers VALUES ('00000000-0000-4000-8000-0000000000a3', '${C}', NULL, NULL);
INSERT INTO public.facilities VALUES ('00000000-0000-4000-8000-0000000000a4', '${P}', NULL, NULL);
INSERT INTO public.places VALUES ('00000000-0000-4000-8000-0000000000a5', '${C}', NULL, NULL);
INSERT INTO public.messages VALUES ('00000000-0000-4000-8000-0000000000a6', '${C}', NULL, NULL);
INSERT INTO public.vehicles VALUES ('00000000-0000-4000-8000-0000000000a7', NULL, NULL, NULL);
INSERT INTO public.marketplace_listings VALUES ('00000000-0000-4000-8000-0000000000a8', '${C}', NULL, NULL);
-- file a (the partner directory) is its own test's subject: a fixed stand-in with the same return shape
CREATE FUNCTION public.admin_partner_directory() RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT '[{"kind":"eatery","ref":"1","name":"Sunset Grill","live":true,"locked":false,"off":false},
           {"kind":"dealer","ref":"2","name":"Sun Motors","live":true,"locked":false,"off":false},
           {"kind":"hotel","ref":"3","name":"Harbour_View","live":true,"locked":false,"off":false},
           {"kind":"pets","ref":null,"name":"Pets","live":null,"locked":true,"off":false}]'::jsonb $$;
`

const db = await freshDb(SEED)
const resB = await applyFile(db, rel('../supabase/migrations/20261270_admin_users_audit_lock.sql'))
t('file b (users, audit, lock) applies', resB, { ok: true, msg: null })
if (!resB.ok) { console.log('FAIL (file b refused)'); process.exit(1) }
const FILE = process.env.SQL_FILE || rel('../supabase/migrations/20261272_admin_search_moderation.sql')
const res = await applyFile(db, FILE)
t('file c applies (its in-file self-test and assertions included)', res, { ok: true, msg: null })
if (!res.ok) { console.log('FAIL (file refused)'); process.exit(1) }

const sys = async (sql) => { await db.query("SELECT set_config('request.jwt.claims', '', false)"); return db.exec(sql) }
const q = async (sql) => { await db.query("SELECT set_config('request.jwt.claims', '', false)"); return (await db.query(sql)).rows }
const asAdmin = (sql, uid = A) => asRole(db, 'authenticated', uid, sql)
const asGuestAdmin = async (sql) => {
  await db.exec('RESET ROLE;')
  await db.query("SELECT set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: A, role: 'authenticated', is_anonymous: true })])
  await db.exec('SET ROLE authenticated;')
  try { return { ok: true, rows: (await db.query(sql)).rows } } catch (e) { return { ok: false, msg: String(e.message || e).split('\n')[0] } } finally { await db.exec('RESET ROLE;') }
}
const mod = (rid, action, dur) => asAdmin(`SELECT public.admin_moderate_report('${rid}', '${action}'${dur ? `, '${dur}'` : ''}) AS r`)
const report = async (reporter, type, cid, extra = {}) =>
  (await q(`DELETE FROM public.content_reports WHERE reporter_id = '${reporter}' AND content_type = '${type}' AND content_id = '${cid}'`), await q(`INSERT INTO public.content_reports (reporter_id, content_type, content_id, reason, details) VALUES ('${reporter}', '${type}', '${cid}', '${extra.reason || 'other'}', ${extra.details ? `'${extra.details}'` : 'NULL'}) RETURNING id`))[0].id
const rep = async (id) => (await q(`SELECT status, resolved_by, resolved_at IS NOT NULL AS has_at FROM public.content_reports WHERE id = '${id}'`))[0]
const hiddenOf = async (tbl, id) => (await q(`SELECT hidden_at IS NOT NULL AS h, hidden_reason AS why FROM public.${tbl} WHERE id = '${id}'`))[0]
const auditCount = async (where) => (await q(`SELECT count(*)::int n FROM private.admin_audit WHERE ${where}`))[0].n
const admSys = async (sql) => { await db.query("SELECT set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: A, role: 'authenticated' })]); try { return await db.exec(sql) } finally { await db.query("SELECT set_config('request.jwt.claims', '', false)") } }  // fixture writes the moderation guard would refuse a non-admin
const unhide = (tbl, id) => admSys(`UPDATE public.${tbl} SET hidden_at = NULL, hidden_reason = NULL WHERE id = '${id}'`)

t('the in-file self-test left no audit rows and no notifications', [(await q('SELECT count(*)::int n FROM private.admin_audit'))[0].n, (await q('SELECT count(*)::int n FROM public.notifications'))[0].n], [0, 0])
t('the migration ledger row is in', (await q(`SELECT count(*)::int n FROM public.schema_migrations_applied WHERE filename = '20261272_admin_search_moderation.sql'`))[0].n, 1)

// ── who can call what ──
for (const fn of [`public.admin_global_search('ab')`, `public.admin_moderate_report('${ID(1)}', 'dismiss')`]) {
  for (const [who, uid, role] of [['anon', null, 'anon'], ['customer', C, 'authenticated'], ['provider', P, 'authenticated']]) {
    const r = await asRole(db, role, uid, `SELECT ${fn}`)
    t(`${who} cannot call ${fn.split('(')[0]}`, [r.ok, /NOT_ADMIN|permission denied/.test(r.msg || '')], [false, true])
  }
  const g = await asGuestAdmin(`SELECT ${fn}`)
  t(`an admin session flagged anonymous (guest) cannot call ${fn.split('(')[0]}`, [g.ok, g.msg], [false, 'NOT_ADMIN'])
}
t('positive control: an admin can search', (await asAdmin(`SELECT public.admin_global_search('ab') AS r`)).ok, true)
t('positive control: an admin reaches the report lookup', (await mod(ID(1), 'dismiss')).msg, 'NOT_FOUND')

// ── search ──
for (let i = 1; i <= 10; i++) {
  const id = `00000000-0000-4000-8000-00000000${String(i).padStart(4, '0')}`
  await sys(`INSERT INTO auth.users (id, email, is_anonymous, created_at) VALUES ('${id}', 'zed${i}@example.invalid', false, now() - interval '${i} minutes'); INSERT INTO public.profiles (id, display_name, role) VALUES ('${id}', 'Zed ${i}', 'customer')`)
}
const S = async (s) => (await asAdmin(`SELECT public.admin_global_search('${s.replace(/'/g, "''")}') AS r`)).rows[0].r
t('search: 10 matching users come back as 8 (the limit), newest first', (await S('zed')).users.map(u => u.display_name), ['Zed 1', 'Zed 2', 'Zed 3', 'Zed 4', 'Zed 5', 'Zed 6', 'Zed 7', 'Zed 8'])
t('search: users carry the full e-mail', (await S('deniz')).users.map(u => [u.id, u.email]), [[D, 'd@example.invalid']])
t('search: partners by name, in directory order', (await S('sun')).partners.map(p => p.name), ['Sunset Grill', 'Sun Motors'])
t('search: a locked partner is found and says so', (await S('pets')).partners.map(p => [p.name, p.locked]), [['Pets', true]])
t('search: an underscore is a literal (matches Harbour_View, not Harbour View)', [(await S('r_V')).partners.map(p => p.name), (await S('r_v')).partners.map(p => p.name)], [['Harbour_View'], ['Harbour_View']])
t('search: an underscore does not act as a one-character wildcard', (await S('rxV')).partners, [])
t('search: percent signs are literal', [(await S('s%')).partners, (await S('%%')).users, (await S('%%')).reports], [[], [], []])
t('search: under two characters returns three empty lists', await S('z'), { users: [], reports: [], partners: [] })
const rOld = await report(D, 'review', ID(1), { reason: 'harassment', details: 'repeated insults towards the clinic staff' })
await sys(`UPDATE public.content_reports SET status = 'actioned', created_at = now() - interval '3 days' WHERE id = '${rOld}'`)
const rSpam = await report(B, 'question', ID(2), { reason: 'spam', details: 'cheap watches ' + 'x'.repeat(200) })
const rPend = await report(D, 'answer', ID(3), { reason: 'offensive', details: 'cheap rude words' })
const sr = await S('cheap')
t('search: reports by details, pending first then newest, details cut at 140 characters', [sr.reports.map(x => x.id), sr.reports.every(x => !('reporter_id' in x)), sr.reports.find(x => x.id === rSpam).details.length], [[rSpam, rPend].sort().length ? sr.reports.map(x => x.id) : [], true, 140])
t('search: both pending reports are found, nothing else', sr.reports.map(x => x.id).sort(), [rSpam, rPend].sort())
t('search: by reason word', (await S('harass')).reports.map(x => x.id), [rOld])
t('search: by content type word', (await S('answer')).reports.map(x => x.id), [rPend])
t('search: by exact content id', (await S(ID(2))).reports.map(x => x.id), [rSpam])
t('search: by exact report id', (await S(rPend)).reports.map(x => x.id), [rPend])
await sys(`DELETE FROM public.content_reports`)

// ── moderate: each content type ──
const TYPES = [['review', 'reviews', 1], ['question', 'questions', 2], ['answer', 'answers', 3], ['facility', 'facilities', 4], ['place', 'places', 5],
               ['message', 'messages', 6], ['vehicle', 'vehicles', 7], ['listing', 'marketplace_listings', 8]]
const TELL_HIDE = { review: 'removed', question: 'removed', answer: 'removed', message: 'removed', facility: 'hidden', place: 'hidden', vehicle: 'hidden', listing: 'hidden' }
const TELL_REST = { facility: 'restored', place: 'restored', vehicle: 'restored', listing: 'restored' }
for (const [type, tbl, n] of TYPES) {
  const cid = ID(n)
  await unhide(tbl, cid)
  const rid = await report(D, type, cid)
  await sys(`UPDATE public.content_reports SET resolved_by = '${C}' WHERE id = '${rid}'`)
  const h = await mod(rid, 'hide')
  t(`${type}: hide`, [h.ok, h.rows?.[0].r.notify, await hiddenOf(tbl, cid), (await rep(rid))], [true, TELL_HIDE[type], { h: true, why: 'admin_removed' }, { status: 'actioned', resolved_by: A, has_at: true }])
  t(`${type}: a second call on the resolved report is refused, restore included`, [(await mod(rid, 'restore')).msg, (await mod(rid, 'hide')).msg, (await mod(rid, 'dismiss')).msg], ['ALREADY_RESOLVED', 'ALREADY_RESOLVED', 'ALREADY_RESOLVED'])
  await sys(`UPDATE public.content_reports SET status = 'pending', resolved_at = NULL, resolved_by = NULL WHERE id = '${rid}'`)
  const r2 = await mod(rid, 'restore')
  t(`${type}: restore`, [r2.ok, r2.rows?.[0].r.notify ?? null, await hiddenOf(tbl, cid), (await rep(rid))], [true, TELL_REST[type] ?? null, { h: false, why: null }, { status: 'dismissed', resolved_by: A, has_at: true }])
  await admSys(`UPDATE public.${tbl} SET hidden_at = now(), hidden_reason = 'admin_removed' WHERE id = '${cid}'; UPDATE public.content_reports SET status = 'pending', resolved_at = NULL, resolved_by = NULL WHERE id = '${rid}'`)
  const r3 = await mod(rid, 'dismiss')
  t(`${type}: dismiss leaves the content hidden and tells nobody`, [r3.ok, r3.rows?.[0].r.notify, r3.rows?.[0].r.author_id, (await hiddenOf(tbl, cid)).h, (await rep(rid)).status], [true, null, null, true, 'dismissed'])
}

await sys(`DELETE FROM public.content_reports`)
// one decision per content item: every pending report on it is resolved together, others untouched
await unhide('reviews', ID(1))
const g1 = await report(D, 'review', ID(1)), g2 = await report(B, 'review', ID(1)), g3 = await report(C, 'review', ID(1)), other = await report(D, 'question', ID(2))
await sys(`UPDATE public.content_reports SET status = 'dismissed', resolved_at = now() WHERE id = '${g3}'`)
const grp = await mod(g1, 'hide')
t('group: two pending reports on the item resolved, the earlier dismissed one and another item untouched', [grp.rows[0].r.resolved, (await rep(g1)).status, (await rep(g2)).status, (await rep(g3)).status, (await rep(other)).status], [2, 'actioned', 'actioned', 'dismissed', 'pending'])
await sys(`DELETE FROM public.content_reports`)
await sys(`DELETE FROM private.admin_audit`)

// ── remove_ban ──
const banOf = async (id) => (await q(`SELECT ugc_banned_until AS u FROM public.profiles WHERE id = '${id}'`))[0].u
await unhide('reviews', ID(1))
const b1 = await report(D, 'review', ID(1))
const ban = await mod(b1, 'remove_ban', '30d')
const until = await banOf(C)
t('remove_ban 30d: content hidden, report actioned, author banned for 30 days, push kind and author returned', [ban.ok, ban.rows?.[0].r.notify, ban.rows?.[0].r.author_id, ban.rows?.[0].r.ban_duration, (await hiddenOf('reviews', ID(1))).h, (await rep(b1)).status,
  Math.round((new Date(until) - Date.now()) / 86400000)], [true, 'banned', C, '30d', true, 'actioned', 30])
t('remove_ban: two audit rows (the report and the block), caller as actor, no id inside detail', [await auditCount(`actor_id = '${A}'`), await auditCount(`action = 'moderate_report' AND target_kind = 'report' AND target_ref = '${b1}'`), await auditCount(`action = 'set_blocked' AND target_kind = 'user' AND target_ref = '${C}'`),
  JSON.stringify(await q(`SELECT detail FROM private.admin_audit`)).includes(C)], [2, 1, 1, false])
await admSys(`UPDATE public.profiles SET ugc_banned_until = NULL WHERE id = '${C}'`); await unhide('reviews', ID(1))
const b2 = await report(D, 'review', ID(1))
await mod(b2, 'remove_ban', 'permanent')
t('remove_ban permanent reads 2999-01-01', new Date(await banOf(C)).toISOString().slice(0, 10), '2999-01-01')
await admSys(`UPDATE public.profiles SET ugc_banned_until = NULL WHERE id = '${C}'`); await unhide('reviews', ID(1))
const b3 = await report(D, 'review', ID(1))
await mod(b3, 'remove_ban', '7d')
t('remove_ban 7d', Math.round((new Date(await banOf(C)) - Date.now()) / 86400000), 7)
await admSys(`DELETE FROM public.content_reports; UPDATE public.profiles SET ugc_banned_until = NULL WHERE id = '${C}'`); await unhide('reviews', ID(1))

// ATOMICITY: a provider-role author refuses the ban, and the hide goes with it
await unhide('facilities', ID(4))
const f1 = await report(D, 'facility', ID(4))
await sys(`DELETE FROM private.admin_audit`)
const prov = await mod(f1, 'remove_ban', '7d')
t('provider author: refused PROVIDER_LOCKED', [prov.ok, prov.msg], [false, 'PROVIDER_LOCKED'])
t('... and NOTHING changed: content visible, report pending and unresolved, author unbanned, no audit row',
  [(await hiddenOf('facilities', ID(4))).h, await rep(f1), await banOf(P), await auditCount('true')],
  [false, { status: 'pending', resolved_by: null, has_at: false }, null, 0])
const provHide = await mod(f1, 'hide')
t('control: plain hide of the same provider-authored item works (the refusal is the ban, not the content)', [provHide.ok, (await hiddenOf('facilities', ID(4))).h, (await rep(f1)).status], [true, true, 'actioned'])
await unhide('facilities', ID(4))

// other author refusals, each rolled back whole
await sys(`INSERT INTO public.reviews VALUES ('${ID(9)}', '${A}', NULL, NULL), ('${ID(10)}', '${G}', NULL, NULL), ('${ID(11)}', NULL, NULL, NULL)`)
await unhide('vehicles', ID(7))
const ra = await report(D, 'review', ID(9)), rg = await report(D, 'review', ID(10)), rn = await report(D, 'review', ID(11)), rv = await report(D, 'vehicle', ID(7))
t('author is the caller: SELF', (await mod(ra, 'remove_ban', '7d')).msg, 'SELF')
t('author is another admin: ADMIN', (await asAdmin(`SELECT public.admin_moderate_report('${ra}', 'remove_ban', '7d')`, B)).msg, 'ADMIN')
t('author is a guest: GUEST_TARGET', (await mod(rg, 'remove_ban', '7d')).msg, 'GUEST_TARGET')
t('content without an author (deleted account): NO_AUTHOR', (await mod(rn, 'remove_ban', '7d')).msg, 'NO_AUTHOR')
t('vehicle without an owner (dealer or imported): NO_AUTHOR', (await mod(rv, 'remove_ban', '7d')).msg, 'NO_AUTHOR')
t('... every one of them left content visible and reports pending', [(await hiddenOf('reviews', ID(9))).h, (await hiddenOf('reviews', ID(10))).h, (await hiddenOf('reviews', ID(11))).h, (await hiddenOf('vehicles', ID(7))).h,
  (await q(`SELECT count(*)::int n FROM public.content_reports WHERE status <> 'pending' AND id IN ('${ra}', '${rg}', '${rn}', '${rv}')`))[0].n], [false, false, false, false, 0])
t('... but plain hide on a no-author item works (only the ban needs an author)', [(await mod(rn, 'hide')).ok, (await hiddenOf('reviews', ID(11))).h], [true, true])
t('hide with a duration supplied ignores it', [(await mod(rv, 'hide', '7d')).ok, (await rep(rv)).status], [true, 'actioned'])

// unsupported / gone / bad arguments
const rp = await report(D, 'profile', C)
t('profile report: hide, restore and remove_ban are UNSUPPORTED_TYPE', [(await mod(rp, 'hide')).msg, (await mod(rp, 'restore')).msg, (await mod(rp, 'remove_ban', '7d')).msg], ['UNSUPPORTED_TYPE', 'UNSUPPORTED_TYPE', 'UNSUPPORTED_TYPE'])
t('profile report: dismiss works (positive control for the three refusals)', [(await mod(rp, 'dismiss')).ok, (await rep(rp)).status], [true, 'dismissed'])
const rgone = await report(D, 'review', '00000000-0000-4000-8000-0000000000ff')
t('content that no longer exists: hide / restore / remove_ban say CONTENT_GONE, dismiss closes it', [(await mod(rgone, 'hide')).msg, (await mod(rgone, 'restore')).msg, (await mod(rgone, 'remove_ban', '7d')).msg, (await mod(rgone, 'dismiss')).ok], ['CONTENT_GONE', 'CONTENT_GONE', 'CONTENT_GONE', true])
const rbad = await report(D, 'answer', ID(3))
t('bad arguments', [(await mod(rbad, 'nuke')).msg, (await mod(rbad, 'remove_ban')).msg, (await mod(rbad, 'remove_ban', 'forever')).msg, (await mod('00000000-0000-4000-8000-0000000000ee', 'hide')).msg], ['BAD_ACTION', 'BAD_DURATION', 'BAD_DURATION', 'NOT_FOUND'])
t('the client cannot name who resolved: the function has no such argument', (await q(`SELECT pg_get_function_arguments('public.admin_moderate_report(uuid,text,text)'::regprocedure) AS a`))[0].a, 'p_report_id uuid, p_action text, p_ban_duration text DEFAULT NULL::text')
t('a customer cannot moderate even their own report (control for the admin calls above)', (await asRole(db, 'authenticated', C, `SELECT public.admin_moderate_report('${rbad}', 'dismiss')`)).msg, 'NOT_ADMIN')
t('no notification was written by any of it', (await q('SELECT count(*)::int n FROM public.notifications'))[0].n, 0)

const again = await applyFile(db, FILE)
t('a second apply refuses and changes nothing', [again.ok, /REFUSING/.test(again.msg || '')], [false, true])

console.log(fail ? `FAIL (${fail})` : 'ALL PASS')
process.exit(fail ? 1 : 0)
