// 20261341 (Cyprus day, verified_at, the switches of the four check-in parts) and its held undo 20261350, against the PGlite harness
// (PostgreSQL 18; prod is 17.6). Every person, place and date here is made up.
//   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/test-checkin-parts-sql.mjs
// The clock: a clock is put into the REAL function or file text (now() replaced by a fixed time) and the anchor is asserted to exist.
// NOT evidence of: PostgREST, prod's profiles triggers, two truly concurrent sessions (the lost race is produced with a trigger).
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { createHash } from 'node:crypto'
import { freshDb, applyFile as applyRaw } from './migration-harness.mjs'

const dir = f => fileURLToPath(new URL(`../supabase/migrations/${f}`, import.meta.url))
const M92 = '20261092_checkins.sql', M93 = '20261093_checkins_google_places.sql'
const FWD = '20261341_checkin_parts.sql', UNDO = '20261350_undo_checkin_parts.sql'
const read = f => readFileSync(f, 'utf8')

let bad = 0, nOk = 0
const ok = (name, cond, got) => { if (cond) nOk++; else { bad++; console.log('FAIL', name, got === undefined ? '' : JSON.stringify(got)) } }
const eq = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), { got, want })

// a copy of a migration with one piece of text replaced; the anchor must be there
const mutant = (file, from, to) => {
  const sql = read(dir(file))
  if (!sql.includes(from)) throw new Error(`anchor not found in ${file}: ${from}`)
  const p = join(mkdtempSync(join(tmpdir(), 'ci-')), basename(file))
  writeFileSync(p, sql.replace(from, () => to))
  return p
}
const CLOCK = 'c_now  constant timestamptz := now();'
const at = ts => mutant(FWD, CLOCK, `c_now  constant timestamptz := '${ts}';`)
const SAFE = '2027-01-15 10:00:00+00'

const applyFile = async (d, p) => { const r = await applyRaw(d, p); if (!r.ok) await d.exec('ROLLBACK; RESET ROLE;').catch(() => {}); return r }
// every normal apply pins the clock of the refusal, so this test does not fail when it is run between 23:00 and 00:00 Cyprus in winter
const forward = d => applyFile(d, at(SAFE))

const baseSeed = read(fileURLToPath(new URL('./test-checkins-sql.mjs', import.meta.url)))
const SEED = baseSeed.match(/const SEED = `([\s\S]*?)`\.replace/)[1].replace(/'u0000000[^']*'::text::uuid/, "'b0000000-0000-4000-8000-000000000009'")
const sql1290 = read(dir('20261290_events_organiser.sql'))
const gate = sql1290.match(/CREATE OR REPLACE FUNCTION private\.admin_gate\(\)[\s\S]*?\n\$f\$;\n/)?.[0]
if (!gate) throw new Error('admin_gate not found in 20261290')

const U = n => `b0000000-0000-4000-8000-00000000000${n}`
const P = n => `a0000000-0000-4000-8000-00000000000${n}`
const ADMIN = U(8), CUST = U(1), CUST2 = U(2), TESTER = U(3), GUEST = U(4)

async function build() {
  const db = await freshDb(SEED)
  await db.exec(`
    ALTER TABLE auth.users ADD COLUMN email text;
    ALTER TABLE public.profiles ADD COLUMN full_name text, ADD COLUMN role text NOT NULL DEFAULT 'customer';
    CREATE SCHEMA private; GRANT USAGE ON SCHEMA private TO anon, authenticated;
    CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $f$
      SELECT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role = 'admin') $f$;
    ${gate}
    INSERT INTO auth.users (id) SELECT id FROM public.profiles;
    INSERT INTO auth.users (id, email, is_anonymous) VALUES ('${CUST}','one@fixture.invalid',false), ('${CUST2}','two@fixture.invalid',false),
      ('${TESTER}','Tester@fixture.invalid',false), ('${GUEST}',null,true), ('${ADMIN}','boss@fixture.invalid',false);
    INSERT INTO public.profiles (id, display_name, date_of_birth, role) VALUES ('${CUST}','One','1990-01-01','customer'), ('${CUST2}','Two','1990-01-01','customer'),
      ('${TESTER}','Tess','1990-01-01','customer'), ('${GUEST}',null,null,'customer'), ('${ADMIN}','Boss','1990-01-01','admin');`)
  for (const f of [M92, M93]) { const r = await applyFile(db, dir(f)); if (!r.ok) throw new Error(`${f}: ${r.msg}`) }
  for (const u of [CUST, CUST2, TESTER]) {
    await db.query("SELECT set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: u, role: 'authenticated' })])
    await db.query(`SELECT public.accept_checkin_notice('2026-10-02')`)
  }
  return db
}

// who: 'pg' | 'anon' | 'service' | a uid (the guest is anonymous)
async function q(db, who, sql) {
  await db.exec('RESET ROLE;')
  const uid = ['pg', 'anon', 'service'].includes(who) ? null : who
  await db.query("SELECT set_config('request.jwt.claims', $1, false)", [uid ? JSON.stringify({ sub: uid, role: 'authenticated', is_anonymous: uid === GUEST }) : ''])
  if (who !== 'pg') await db.exec(`SET ROLE ${who === 'anon' ? 'anon' : who === 'service' ? 'service_role' : 'authenticated'};`)
  try { return { ok: true, rows: (await db.query(sql)).rows } }
  catch (e) { return { ok: false, msg: String(e.message || e).split('\n')[0] } }
  finally { await db.exec('RESET ROLE;') }
}
const one = async (db, sql) => { const r = await q(db, 'pg', sql); if (!r.ok) throw new Error(`${r.msg} :: ${sql}`); return r.rows[0] }
const WRITE_SIG = 'public.checkin_write(uuid,text,uuid,text,double precision,double precision,double precision,double precision,double precision)'
const writeDef = async db => (await one(db, `SELECT pg_get_functiondef('${WRITE_SIG}'::regprocedure) d`)).d
const ledger = async (db, f) => (await one(db, `SELECT count(*)::int n FROM public.schema_migrations_applied WHERE filename = '${f}'`)).n

// ── 0. the clock refusal (spec 1.1) ─────────────────────────────────────────
const db = await build()
const before = {
  def: await writeDef(db),
  fns: (await q(db, 'pg', `SELECT p.oid::regprocedure::text f, md5(p.prosrc) m, coalesce(p.proacl::text,'-') a FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN ('public','private') ORDER BY 1`)).rows,
  rel: (await q(db, 'pg', `SELECT c.relname, coalesce(c.relacl::text,'-') a, c.relrowsecurity r FROM pg_class c WHERE c.relnamespace='public'::regnamespace ORDER BY 1`)).rows,
  cols: (await q(db, 'pg', `SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema='public' ORDER BY 1,2`)).rows,
}
ok('0: fixture has the 20261093 body', createHash('md5').update(before.def.split('$function$')[1]).digest('hex') === '5d4ae51ca6b607b5f25d91a2e079316c')

for (const [ts, label] of [['2027-01-15 21:00:00+00', '23:00 Cyprus winter'], ['2027-01-15 21:59:59+00', '23:59:59 Cyprus winter']]) {
  const r = await applyFile(db, at(ts))
  ok(`0: refuses at ${label}`, !r.ok && /REFUSING: the Istanbul date and the Cyprus date differ/.test(r.msg), r)
  ok(`0: nothing applied at ${label}`, (await writeDef(db)) === before.def && await ledger(db, FWD) === 0
    && (await one(db, `SELECT to_regclass('public.checkin_testers') IS NULL AS n`)).n)
}

// ── 0b. red first: the 20261093 body files winter 23:30 Cyprus as tomorrow ──
const clocked = (def, ts) => { if (!def.includes('now()')) throw new Error('no now() anchor'); return def.replaceAll('now()', `'${ts}'::timestamptz`) }
async function dayAt(d, ts) {
  const def = await writeDef(d)
  await d.exec('BEGIN;')
  try {
    await d.exec(clocked(def, ts))
    await q(d, 'pg', `SELECT set_config('request.jwt.claims','',false)`)
    const r = await d.query(`SELECT checkin_id FROM public.checkin_write('${CUST2}','Two','${P(1)}',NULL,35.0,33.0,35.0,33.0,10)`)
    return (await d.query(`SELECT checked_in_on::text d FROM public.checkins WHERE id = '${r.rows[0].checkin_id}'`)).rows[0].d
  } finally { await d.exec('ROLLBACK;') }
}
const WINTER = '2027-01-15 21:30:00+00'   // 23:30 in Cyprus, Friday 15 January
eq('0b RED: the old body files 23:30 Cyprus winter as tomorrow', await dayAt(db, WINTER), '2027-01-16')

// an old row, so "existing rows stay NULL" has something to look at
await q(db, 'pg', `INSERT INTO public.checkins (user_id, place_id, checked_in_on, display_name_snapshot, created_at) VALUES ('${CUST2}','${P(5)}','2026-11-01','Two','2026-11-01 10:00+00')`)

// a changed live body is refused, naming both md5s and no code
{
  const d = await build()
  await d.exec((await writeDef(d)).replace('-- Already here today', '-- Already here todayX'))
  const r = await forward(d)
  ok('0c: a changed checkin_write is refused', !r.ok && /public\.checkin_write is not the text/.test(r.msg) && /live md5 [0-9a-f]{32}, expected 5d4ae51c/.test(r.msg) && !/v_day|BEGIN|DECLARE/.test(r.msg), r)
}

// ── 1. apply ────────────────────────────────────────────────────────────────
const applied = await applyFile(db, at('2027-07-15 20:30:00+00'))   // 23:30 Cyprus in summer: the two zones agree
ok('1: applies (also at 23:30 in summer)', applied.ok, applied)
if (!applied.ok) process.exit(1)
eq('1: ledger row', await ledger(db, FWD), 1)
eq('1 GREEN: 23:30 Cyprus winter is today', await dayAt(db, WINTER), '2027-01-15')
eq('1: existing rows keep verified_at NULL', (await one(db, `SELECT count(*)::int n FROM public.checkins WHERE verified_at IS NOT NULL`)).n, 0)

// ── 2. days and weeks (spec 10) ─────────────────────────────────────────────
const dayWeek = async ts => { const r = await one(db, `SELECT private.cyprus_day('${ts}')::text d, private.cyprus_week_start(private.cyprus_day('${ts}'))::text w, to_char(timestamptz '${ts}' AT TIME ZONE 'Asia/Famagusta','YYYY-MM-DD HH24:MI:SS') l`); return [r.l, r.d, r.w] }
for (const [ts, local, day, week] of [
  // winter (UTC+2)
  ['2027-01-17 21:59:59+00', '2027-01-17 23:59:59', '2027-01-17', '2027-01-11'],   // Sunday
  ['2027-01-17 22:00:00+00', '2027-01-18 00:00:00', '2027-01-18', '2027-01-18'],   // Monday
  // summer (UTC+3)
  ['2027-07-18 20:59:59+00', '2027-07-18 23:59:59', '2027-07-18', '2027-07-12'],
  ['2027-07-18 21:00:00+00', '2027-07-19 00:00:00', '2027-07-19', '2027-07-19'],
  // 28 March 2027: 03:00 becomes 04:00
  ['2027-03-27 21:59:59+00', '2027-03-27 23:59:59', '2027-03-27', '2027-03-22'],
  ['2027-03-27 22:00:00+00', '2027-03-28 00:00:00', '2027-03-28', '2027-03-22'],
  ['2027-03-28 00:59:59+00', '2027-03-28 02:59:59', '2027-03-28', '2027-03-22'],
  ['2027-03-28 01:00:00+00', '2027-03-28 04:00:00', '2027-03-28', '2027-03-22'],
  ['2027-03-28 20:59:59+00', '2027-03-28 23:59:59', '2027-03-28', '2027-03-22'],
  ['2027-03-28 21:00:00+00', '2027-03-29 00:00:00', '2027-03-29', '2027-03-29'],
  // 31 October 2027: 04:00 becomes 03:00, so 03:30 happens twice
  ['2027-10-30 21:00:00+00', '2027-10-31 00:00:00', '2027-10-31', '2027-10-25'],
  ['2027-10-31 00:30:00+00', '2027-10-31 03:30:00', '2027-10-31', '2027-10-25'],
  ['2027-10-31 01:30:00+00', '2027-10-31 03:30:00', '2027-10-31', '2027-10-25'],
  ['2027-10-31 21:59:59+00', '2027-10-31 23:59:59', '2027-10-31', '2027-10-25'],
  ['2027-10-31 22:00:00+00', '2027-11-01 00:00:00', '2027-11-01', '2027-11-01'],
  // a week across New Year
  ['2026-12-28 10:00:00+00', '2026-12-28 12:00:00', '2026-12-28', '2026-12-28'],
  ['2026-12-31 22:00:00+00', '2027-01-01 00:00:00', '2027-01-01', '2026-12-28'],
  ['2027-01-03 21:59:59+00', '2027-01-03 23:59:59', '2027-01-03', '2026-12-28'],
]) eq(`2: ${local}`, await dayWeek(ts), [local, day, week])
eq('2: the check-in itself at 03:30 (first) and 03:30 (second) is the 31st', [await dayAt(db, '2027-10-31 00:30:00+00'), await dayAt(db, '2027-10-31 01:30:00+00')], ['2027-10-31', '2027-10-31'])

// ── 3. checkin_write: verified_at, both already paths ───────────────────────
const checkIn = (who, p, lat = 35.0, acc = 10) => q(db, who, `SELECT * FROM public.check_in('${P(p)}', ${lat}, 33, ${acc})`)
const row = async id => one(db, `SELECT created_at::text c, verified_at::text v, (verified_at > now() - interval '1 minute') fresh FROM public.checkins WHERE id = '${id}'`)
const first = await checkIn(CUST, 1)
ok('3: check-in works, three columns as before', first.ok && JSON.stringify(Object.keys(first.rows[0])) === '["checkin_id","created_at","already"]' && first.rows[0].already === false, first)
const id1 = first.rows[0].checkin_id
ok('3: insert sets verified_at', (await row(id1)).fresh === true)
const age = () => q(db, 'pg', `UPDATE public.checkins SET verified_at = now() - interval '2 hours' WHERE id = '${id1}'`)
const early = async () => {
  await age()
  const c0 = (await row(id1)).c
  const r = await checkIn(CUST, 1)
  const after = await row(id1)
  return r.ok && r.rows[0].already === true && r.rows[0].checkin_id === id1 && after.c === c0 && after.fresh === true
}
ok('3: checking in again refreshes verified_at (early path), created_at unchanged', await early())
await age()
eq('3: too far is still refused before "already"', (await checkIn(CUST, 1, 35.01)).msg, 'TOO_FAR')
ok('3: a refused attempt does not refresh', (await row(id1)).fresh === false)
eq('3: refusals unchanged', [(await checkIn(CUST, 1, 200)).msg, (await checkIn(CUST, 1, 35.0, 80)).msg, (await checkIn(GUEST, 1)).msg], ['BAD_FIX', 'LOW_ACCURACY', 'AUTH_REQUIRED'])

// the lost race: a trigger inserts the winner between the "already here?" read and the insert
await db.exec(`
  CREATE FUNCTION public.t_race() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN
    IF pg_trigger_depth() = 1 THEN
      INSERT INTO public.checkins (user_id, place_id, checked_in_on, display_name_snapshot, verified_at) VALUES (NEW.user_id, NEW.place_id, NEW.checked_in_on, 'winner', now() - interval '2 hours');
    END IF; RETURN NEW; END $f$;
  CREATE TRIGGER t_race BEFORE INSERT ON public.checkins FOR EACH ROW WHEN (NEW.place_id = '${P(3)}') EXECUTE FUNCTION public.t_race();`)
const race = async () => {
  await q(db, 'pg', `DELETE FROM public.checkins WHERE place_id = '${P(3)}'`)
  const r = await checkIn(CUST, 3, 35.004)
  if (!r.ok || r.rows.length !== 1 || r.rows[0].already !== true) return false
  return (await row(r.rows[0].checkin_id)).fresh === true && (await one(db, `SELECT count(*)::int n FROM public.checkins WHERE place_id = '${P(3)}'`)).n === 1
}
ok('3: the lost race answers already=true with the winner, verified_at refreshed', await race())

// red first: take each refresh out and the probe must notice
const good = await writeDef(db)
for (const [label, probe, from, to] of [
  ['early path', early, 'UPDATE checkins c SET verified_at = now() WHERE c.id = v_prev.id;', ''],
  ['race path', race, 'RETURN QUERY UPDATE checkins c SET verified_at = now()', 'RETURN QUERY UPDATE checkins c SET verified_at = c.verified_at'],
]) {
  ok(`3 mutant anchor (${label})`, good.includes(from))
  await db.exec(good.replace(from, () => to))
  ok(`3 RED: without the refresh on the ${label} the probe fails`, (await probe()) === false)
  await db.exec(good)
  ok(`3 green again (${label})`, await probe())
}
await db.exec(`DROP TRIGGER t_race ON public.checkins; DROP FUNCTION public.t_race();`)

// ── 4. who can read and write verified_at; old app reads ────────────────────
const mine = await q(db, CUST, `SELECT id, verified_at FROM public.checkins`)
ok('4: the owner reads own rows, verified_at included', mine.ok && mine.rows.length >= 1, mine)
const other = await q(db, CUST2, `SELECT id FROM public.checkins WHERE id = '${id1}'`)
ok('4: another customer sees none of them', other.ok && other.rows.length === 0, other)
ok('4: the old app select list still works', (await q(db, CUST, `SELECT id, created_at, place_id, google_place_id FROM public.checkins`)).ok)
for (const [who, label] of [[CUST, 'customer'], [ADMIN, 'admin'], [GUEST, 'guest'], ['anon', 'anon']]) {
  const u = await q(db, who, `UPDATE public.checkins SET verified_at = now()`)
  ok(`4: ${label} cannot write verified_at`, !u.ok && /permission denied/.test(u.msg), u)
}
ok('4: a client cannot call checkin_write', /permission denied/.test((await q(db, CUST, `SELECT * FROM public.checkin_write('${CUST}','x','${P(1)}',NULL,35,33,35,33,10)`)).msg || ''))

// ── 5. switches, testers, part_mode ─────────────────────────────────────────
const modes = async who => { const r = await q(db, who, `SELECT * FROM public.get_my_checkin_parts()`); return r.ok ? r.rows.map(x => [x.draw, x.questions, x.photos, x.hidden, Object.keys(x).length]) : r.msg }
const NONE = [[false, false, false, false, 4]]
eq('5: everything ships off', (await q(db, 'pg', `SELECT part, mode, live_from FROM public.checkin_part_settings ORDER BY part`)).rows,
  ['draw', 'hidden', 'photos', 'questions'].map(part => ({ part, mode: 'off', live_from: null })))
for (const who of ['anon', GUEST, CUST, TESTER, ADMIN]) eq(`5: all off, ${who}`, await modes(who), NONE)

const admin = (who, call) => q(db, who, `SELECT public.${call}`)
for (const call of [`admin_set_checkin_part('draw','testers')`, `admin_add_checkin_tester('one@fixture.invalid')`, `admin_remove_checkin_tester('one@fixture.invalid')`, `admin_get_checkin_parts()`]) {
  for (const who of [CUST, GUEST]) eq(`5: ${call.split('(')[0]} refuses ${who === GUEST ? 'a guest' : 'a customer'}`, (await admin(who, call)).msg, 'ADMIN_ONLY')
  ok(`5: ${call.split('(')[0]} is not callable without a session`, /permission denied/.test((await admin('anon', call)).msg || ''))
}
// an anonymous session is refused even if its profile row said admin
await q(db, 'pg', `UPDATE public.profiles SET role = 'admin' WHERE id = '${GUEST}'`)
eq('5: an anonymous session with an admin profile is refused', (await admin(GUEST, `admin_get_checkin_parts()`)).msg, 'ADMIN_ONLY')
await q(db, 'pg', `UPDATE public.profiles SET role = 'customer' WHERE id = '${GUEST}'`)

ok('5 control: admin adds a tester (case and spaces ignored)', (await admin(ADMIN, `admin_add_checkin_tester('  tester@FIXTURE.invalid ')`)).ok)
ok('5: adding twice is fine', (await admin(ADMIN, `admin_add_checkin_tester('tester@fixture.invalid')`)).ok)
eq('5: one tester', (await q(db, 'pg', `SELECT user_id, added_by FROM public.checkin_testers`)).rows, [{ user_id: TESTER, added_by: ADMIN }])
for (const call of [`admin_add_checkin_tester('nobody@fixture.invalid')`, `admin_add_checkin_tester(NULL)`, `admin_add_checkin_tester('')`, `admin_remove_checkin_tester('nobody@fixture.invalid')`, `admin_remove_checkin_tester('one@fixture.invalid')`]) {
  const r = await admin(ADMIN, call)
  ok(`5: ${call} -> NOT_FOUND, no address in the message`, !r.ok && r.msg === 'NOT_FOUND', r)
}
eq('5: BAD_PART', [(await admin(ADMIN, `admin_set_checkin_part('x','off')`)).msg, (await admin(ADMIN, `admin_set_checkin_part(NULL,'off')`)).msg], ['BAD_PART', 'BAD_PART'])
eq('5: BAD_MODE', [(await admin(ADMIN, `admin_set_checkin_part('draw','all')`)).msg, (await admin(ADMIN, `admin_set_checkin_part('draw',NULL)`)).msg], ['BAD_MODE', 'BAD_MODE'])
eq('5: NEEDS_MIGRATION for on', (await admin(ADMIN, `admin_set_checkin_part('draw','on')`)).msg, 'NEEDS_MIGRATION')
eq('5: nothing changed after the refusals', (await one(db, `SELECT count(*)::int n FROM public.checkin_part_settings WHERE mode <> 'off' OR changed_by IS NOT NULL`)).n, 0)

ok('5 control: admin sets draw and hidden to testers', (await admin(ADMIN, `admin_set_checkin_part('draw','testers')`)).ok && (await admin(ADMIN, `admin_set_checkin_part('hidden','testers')`)).ok)
eq('5: changed_by is the admin', (await one(db, `SELECT changed_by FROM public.checkin_part_settings WHERE part = 'draw'`)).changed_by, ADMIN)
eq('5: the tester sees draw + hidden', await modes(TESTER), [[true, false, false, true, 4]])
for (const who of ['anon', GUEST, CUST, ADMIN]) eq(`5: testers mode, not listed: ${who} (the admin gets nothing special)`, await modes(who), NONE)
const pm = async (uid, part) => (await one(db, `SELECT private.part_mode(${uid ? `'${uid}'` : 'NULL'}, '${part}') m`)).m
eq('5: part_mode in testers mode', [await pm(TESTER, 'draw'), await pm(CUST, 'draw'), await pm(GUEST, 'draw'), await pm(ADMIN, 'draw'), await pm(null, 'draw'), await pm(TESTER, 'photos')], ['test', 'off', 'off', 'off', 'off', 'off'])
await admin(ADMIN, `admin_add_checkin_tester('boss@fixture.invalid')`)
eq('5: a listed admin is a tester like anyone', await pm(ADMIN, 'draw'), 'test')
await q(db, 'pg', `INSERT INTO public.checkin_testers (user_id) VALUES ('${GUEST}')`)
eq('5: a listed guest is a tester', await modes(GUEST), [[true, false, false, true, 4]])
// 'on' can only be written by a migration
await q(db, 'pg', `UPDATE public.checkin_part_settings SET mode = 'on' WHERE part = 'photos'`)
eq('5: on = real for everyone', [await pm(CUST, 'photos'), await pm(GUEST, 'photos'), await pm(TESTER, 'photos'), await pm(null, 'photos')], ['real', 'real', 'real', 'real'])
eq('5: a customer sees photos', await modes(CUST), [[false, false, true, false, 4]])
ok('5: from on, the admin can switch off (the kill switch)', (await admin(ADMIN, `admin_set_checkin_part('photos','off')`)).ok)
await q(db, 'pg', `DELETE FROM public.checkin_part_settings WHERE part = 'questions'`)
eq('5: a missing row is off', await pm(TESTER, 'questions'), 'off')
ok('5: the admin function restores a missing row', (await admin(ADMIN, `admin_set_checkin_part('questions','off')`)).ok)

const got = await admin(ADMIN, `admin_get_checkin_parts() AS j`)
ok('5: admin list: 4 parts, testers by name, no address anywhere', got.ok && got.rows[0].j.parts.length === 4 && got.rows[0].j.testers.some(t => t.name === 'Tess') && !JSON.stringify(got.rows[0].j).includes('@'), got)
ok('5 control: admin removes a tester', (await admin(ADMIN, `admin_remove_checkin_tester('TESTER@fixture.invalid')`)).ok)
eq('5: removed means off', await pm(TESTER, 'draw'), 'off')
await db.exec(`DELETE FROM public.profiles WHERE id = '${GUEST}'; DELETE FROM auth.users WHERE id = '${GUEST}';`)
eq('5: an account deletion removes the tester row', (await one(db, `SELECT count(*)::int n FROM public.checkin_testers WHERE user_id = '${GUEST}'`)).n, 0)

eq('5: live_from must be a Monday', (await q(db, 'pg', `UPDATE public.checkin_part_settings SET live_from = '2027-01-19' WHERE part = 'draw'`)).ok, false)
eq('5: live_from only on draw', (await q(db, 'pg', `UPDATE public.checkin_part_settings SET live_from = '2027-01-18' WHERE part = 'photos'`)).ok, false)
eq('5 control: a Monday on draw', (await q(db, 'pg', `UPDATE public.checkin_part_settings SET live_from = '2027-01-18' WHERE part = 'draw'`)).ok, true)

// ── 6. no direct table access ───────────────────────────────────────────────
for (const t of ['checkin_part_settings', 'checkin_testers']) {
  ok(`6 control: postgres reads ${t}`, (await q(db, 'pg', `SELECT * FROM public.${t}`)).rows.length >= 1)
  for (const who of ['anon', CUST, ADMIN, 'service']) {
    for (const sql of [`SELECT * FROM public.${t}`, `DELETE FROM public.${t}`, t === 'checkin_testers' ? `INSERT INTO public.${t} (user_id) VALUES ('${CUST}')` : `UPDATE public.${t} SET mode = 'on'`]) {
      const r = await q(db, who, sql)
      ok(`6: ${who} ${sql.slice(0, 6)} ${t} denied`, !r.ok && /permission denied/.test(r.msg), r)
    }
  }
}
for (const fn of [`private.part_mode('${CUST}','draw')`, `private.cyprus_day(now())`]) {
  for (const who of ['anon', CUST]) ok(`6: ${who} cannot call ${fn.split('(')[0]}`, /permission denied/.test((await q(db, who, `SELECT ${fn}`)).msg || ''))
}

// ── 7. run again: switches and testers are not reset ────────────────────────
const state = async () => (await q(db, 'pg', `SELECT (SELECT string_agg(part||':'||mode, ',' ORDER BY part) FROM public.checkin_part_settings) s, (SELECT count(*)::int FROM public.checkin_testers) n`)).rows[0]
const s0 = await state()
ok('7: applies a second time', (await forward(db)).ok)
eq('7: switches and testers kept', await state(), s0)

// ── 8. verify_schema.sql ────────────────────────────────────────────────────
const VERIFY = read(fileURLToPath(new URL('../supabase/verify_schema.sql', import.meta.url)))
const cut = (from, to) => { const a = VERIFY.indexOf(from), b = VERIFY.indexOf(to, a + 1); if (a < 0 || b < 0) throw new Error(`verify_schema anchor missing: ${from}`); return VERIFY.slice(a, b) }
const TOK = cut('  -- 1341-BEGIN', '  -- 1350-END')
const RULES = cut("UNION ALL SELECT '1092_checkins','check_in: DEFINER", '    -- (5) ')
const FILTER = cut('-- undo-filter:begin', '-- undo-filter:end')
const tokens = async (d, tok) => { const r = await q(d, 'pg', `SELECT migration, status FROM (SELECT ''::text AS migration, ''::text AS object, false AS status WHERE false ${tok}\n) z`); return r.ok ? r.rows : [{ migration: 'ERROR', status: r.msg }] }
const red = rows => rows.filter(r => r.migration === '20261341_checkin_parts' && r.status !== true).length
const green = rows => rows.every(r => r.status === true)
const kept = async d => (await q(d, 'pg', `WITH report(section, migration, object, status) AS (VALUES ('H','20261341_checkin_parts','x','OK'), ('H','20261350_undo_checkin_parts','x','OK')) ${FILTER} ORDER BY r.migration`)).rows.length
{
  const d = await build()
  const t = await tokens(d, TOK)
  ok('8 before apply: no error, every 1341 token red, the undo token pending-green', t.length === 6 && red(t) === 5 && t[5].status === true, t)
  ok('8 before apply: the 1092 rules token is green', green(await tokens(d, RULES)), await tokens(d, RULES))
  eq('8 before apply: rows required', await kept(d), 2)
  await forward(d)
  ok('8 applied: every token green', green(await tokens(d, TOK)), await tokens(d, TOK))
  ok('8 applied: the 1092 rules token is green', green(await tokens(d, RULES)), await tokens(d, RULES))
  await d.exec(`GRANT SELECT ON public.checkin_testers TO authenticated`)
  eq('8 RED: a client grant on checkin_testers turns one token red', red(await tokens(d, TOK)), 1)
  await d.exec(`REVOKE SELECT ON public.checkin_testers FROM authenticated`)

  // ── 9. the undo ──
  const refused = async (label, re, path = dir(UNDO)) => {
    const def = await writeDef(d)
    const r = await applyFile(d, path)
    ok(`9: undo refuses ${label}`, !r.ok && re.test(r.msg), r)
    ok(`9: nothing changed (${label})`, (await writeDef(d)) === def && await ledger(d, FWD) === 1 && (await one(d, `SELECT to_regclass('public.checkin_testers') IS NOT NULL y`)).y)
  }
  for (const later of ['20261342_checkin_draw.sql', '20261343_checkin_questions.sql', '20261344_checkin_photos.sql', '20261345_hidden_spots.sql']) {
    await d.exec(`INSERT INTO public.schema_migrations_applied (filename) VALUES ('${later}')`)
    await refused(`while ${later} is recorded`, /undo the later files first/)
    await d.exec(`DELETE FROM public.schema_migrations_applied WHERE filename = '${later}'`)
  }
  const g = await writeDef(d)
  await d.exec(g.replace('-- Already here today', '-- Already here todayX'))
  await refused('over a changed checkin_write', /not the 20261341 body/)
  await d.exec(g)

  const u = await applyFile(d, dir(UNDO))
  ok('9: undo applies', u.ok, u)
  const after = {
    def: await writeDef(d),
    fns: (await q(d, 'pg', `SELECT p.oid::regprocedure::text f, md5(p.prosrc) m, coalesce(p.proacl::text,'-') a FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN ('public','private') ORDER BY 1`)).rows,
    rel: (await q(d, 'pg', `SELECT c.relname, coalesce(c.relacl::text,'-') a, c.relrowsecurity r FROM pg_class c WHERE c.relnamespace='public'::regnamespace ORDER BY 1`)).rows,
    cols: (await q(d, 'pg', `SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema='public' ORDER BY 1,2`)).rows,
  }
  for (const k of ['def', 'fns', 'rel', 'cols']) eq(`9: ${k} exactly as before 20261341`, after[k], before[k])
  eq('9: ledger rows', [await ledger(d, FWD), await ledger(d, UNDO)], [0, 1])
  const ut = await tokens(d, TOK)
  ok('9 undone: the undo-state token is green', ut.at(-1).migration === '20261350_undo_checkin_parts' && ut.at(-1).status === true, ut)
  eq('9 undone: the 1341 rows are filtered, the undo row stays', await kept(d), 1)
  ok('9 undone: the 1092 rules token is green', green(await tokens(d, RULES)), await tokens(d, RULES))
  const again = await applyFile(d, dir(UNDO))
  ok('9: a second undo refuses', !again.ok && /nothing to undo/.test(again.msg), again)
  const re = await forward(d)
  ok('9: applies again after the undo', re.ok, re)
  ok('9 re-applied: tokens green, rows required again', green(await tokens(d, TOK)) && await kept(d) === 2, await tokens(d, TOK))
  eq('9 re-applied: all off, no testers', (await q(d, 'pg', `SELECT (SELECT count(*)::int FROM public.checkin_part_settings WHERE mode='off') s, (SELECT count(*)::int FROM public.checkin_testers) n`)).rows[0], { s: 4, n: 0 })
}

console.log(`\n${nOk} passed, ${bad} failed`)
process.exit(bad ? 1 : 0)
