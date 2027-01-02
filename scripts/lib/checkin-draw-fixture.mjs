// Fixture for the draw and guardian tests (20261342): the check-ins fixture, plus real helper functions cut from the migrations that own them,
// plus 20261092, 20261093, 20261341, 20261342, 20261351, 20261352 and 20261353 applied as files. Every person, place and prize is made up.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { freshDb, applyFile as applyRaw } from '../migration-harness.mjs'

export const dir = f => fileURLToPath(new URL(`../../supabase/migrations/${f}`, import.meta.url))
export const read = f => readFileSync(f, 'utf8')
export const M92 = '20261092_checkins.sql', M93 = '20261093_checkins_google_places.sql', M41 = '20261341_checkin_parts.sql'
export const FWD = '20261342_checkin_draw.sql', UNDO = '20261349_undo_checkin_draw.sql'
export const GAPS = '20261351_checkin_draw_gaps.sql'
export const OPEN = '20261352_checkin_open_prize.sql'
export const NAMES = '20261353_checkin_draw_child_name.sql', NAMES_UNDO = '20261354_undo_checkin_draw_child_name.sql'

// 20261353 and its undo as text; NAMES_MUTANT / NAMES_UNDO_MUTANT='["from","to"]' break a copy (its verification block would refuse, so it is cut)
export function source(file) {
  const env = process.env[file === NAMES ? 'NAMES_MUTANT' : file === NAMES_UNDO ? 'NAMES_UNDO_MUTANT' : '']
  if (!env) return read(dir(file))
  const [from, to] = JSON.parse(env)
  const sql = read(dir(file)).replace(/-- verification:begin[\s\S]*?-- verification:end/, '')
  if (!sql.includes(from)) throw new Error(`mutant anchor not found: ${from}`)
  return sql.replaceAll(from, () => to)
}
export async function apply1353(db, file = NAMES) {
  try { await db.exec(source(file).replace(/^NOTIFY pgrst.*$/m, '')); return { ok: true, msg: null } }
  catch (e) { await db.exec('ROLLBACK; RESET ROLE;').catch(() => {}); return { ok: false, msg: String(e.message || e).split('\n')[0] } }
}

let bad = 0, nOk = 0
export const ok = (name, cond, got) => { if (cond) nOk++; else { bad++; console.log('FAIL', name, got === undefined ? '' : JSON.stringify(got)) } }
export const eq = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), { got, want })
export const done = () => { console.log(`${nOk} passed, ${bad} failed`); process.exit(bad ? 1 : 0) }

export const applyFile = async (d, p) => { const r = await applyRaw(d, p); if (!r.ok) await d.exec('ROLLBACK; RESET ROLE;').catch(() => {}); return r }

export const U = n => `b0000000-0000-4000-8000-${String(n).padStart(12, '0')}`
export const P = n => `a0000000-0000-4000-8000-${String(n).padStart(12, '0')}`
export const ADMIN = U(90), GUEST = U(91)

const cut = (file, name) => {
  const sql = read(dir(file))
  const re = new RegExp(`CREATE OR REPLACE FUNCTION ${name.replace('.', '\\.')}\\([\\s\\S]*?\\n?(\\$[a-z_]*\\$)[\\s\\S]*?\\1;`)
  const m = sql.match(re)
  if (!m) throw new Error(`${name} not found in ${file}`)
  return m[0]
}
const table = (file, name) => {
  const m = read(dir(file)).match(new RegExp(`CREATE TABLE IF NOT EXISTS ${name.replace('.', '\\.')} \\([\\s\\S]*?\\n\\);`))
  if (!m) throw new Error(`${name} not found in ${file}`)
  return m[0]
}

const baseSeed = read(fileURLToPath(new URL('../test-checkins-sql.mjs', import.meta.url)))
const SEED = baseSeed.match(/const SEED = `([\s\S]*?)`\.replace/)[1].replace(/'u0000000[^']*'::text::uuid/, "'b0000000-0000-4000-8000-000000000999'")

export const NOTIF_TYPES = "'content_report','admin_alert'"

// gaps: false leaves 20261351 to 20261353 out (the definitions as 20261342 made them); open: false, or NO_OPEN=1, leaves 20261352 and
// 20261353 out; names: false, or NO_NAMES=1, leaves 20261353 out
export async function build({ apply = true, gaps = true, open = !process.env.NO_OPEN, names = !process.env.NO_NAMES } = {}) {
  const db = await freshDb(SEED)
  await db.exec(`
    ALTER TABLE auth.users ADD COLUMN email text;
    ALTER TABLE public.profiles ADD COLUMN full_name text, ADD COLUMN role text NOT NULL DEFAULT 'customer', ADD COLUMN preferred_language text, ADD COLUMN push_token text;
    CREATE SCHEMA private; GRANT USAGE ON SCHEMA private TO anon, authenticated;
    CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $f$
      SELECT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role = 'admin') $f$;
    CREATE TABLE public.notifications (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, title text, body text,
      type text CONSTRAINT notifications_type_check CHECK (type IN (${NOTIF_TYPES})), read boolean DEFAULT false, created_at timestamptz DEFAULT now());
    ${table('20260923_server_side_notifications.sql', 'public.push_log')}
    ${table('20261205_data_jobs.sql', 'public.data_jobs')}
    ALTER TABLE public.data_jobs ENABLE ROW LEVEL SECURITY; REVOKE ALL ON public.data_jobs FROM PUBLIC, anon, authenticated;
    ${cut('20261164_shared_adult_age.sql', 'private.is_adult_on')}
    ${cut('20261210_data_jobs_switches.sql', 'public.data_job_paused')}
    ${cut('20261290_events_organiser.sql', 'private.random_code')}
    ${cut('20261290_events_organiser.sql', 'private.push_one')}
    ${cut('20261290_events_organiser.sql', 'private.admin_gate')}
    -- what delete_own_account() touches
    CREATE FUNCTION private.admin_would_leave_no_admin(uuid) RETURNS boolean LANGUAGE sql STABLE AS $f$
      SELECT NOT EXISTS (SELECT 1 FROM public.profiles WHERE role = 'admin' AND id <> $1) $f$;
    CREATE TABLE public.facilities (id uuid PRIMARY KEY, provider_id uuid);
    CREATE TABLE public.reviews (facility_id uuid, customer_id uuid);
    ${cut('20261281_last_admin_delete_guard.sql', 'public.delete_own_account')}
    INSERT INTO auth.users (id) SELECT id FROM public.profiles;
    INSERT INTO auth.users (id, is_anonymous) VALUES ('${ADMIN}', false), ('${GUEST}', true);
    INSERT INTO public.profiles (id, display_name, full_name, date_of_birth, role) VALUES
      ('${ADMIN}', 'Boss', 'Boss Person', '1980-01-01', 'admin'), ('${GUEST}', NULL, NULL, NULL, 'customer');
    INSERT INTO public.places (id, name, category, latitude, longitude, status)
      SELECT ('a0000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, 'Place ' || n, 'cafe', 35.0, 33.0, 'active' FROM generate_series(101, 130) n;`)
  const files = [M92, M93, M41, ...(apply ? [FWD, ...(gaps ? [GAPS, ...(open ? [OPEN, ...(names ? [NAMES] : [])] : [])] : [])] : [])]
  for (const f of files) {
    // 20261341 refuses between 23:00 and 00:00 Cyprus in winter: pin its clock so the test runs at any hour
    let r
    if (f === M41) {
      const sql = read(dir(f)).replace('c_now  constant timestamptz := now();', "c_now  constant timestamptz := '2027-01-15 10:00:00+00';")
      try { await db.exec(sql.replace(/^NOTIFY pgrst.*$/m, '')); r = { ok: true } } catch (e) { r = { ok: false, msg: e.message } }
    } else if (f === FWD && process.env.DRAW_MUTANT) {
      // red-first: run the tests against a broken copy. The anchor must be there, so the break provably landed.
      const [from, to] = JSON.parse(process.env.DRAW_MUTANT)
      const sql = read(dir(f))
      if (!sql.includes(from)) throw new Error(`mutant anchor not found: ${from}`)
      await db.exec(sql.replace(from, () => to).replace(/^NOTIFY pgrst.*$/m, '')); r = { ok: true }
    } else if (f === GAPS && process.env.GAPS_MUTANT) {
      // the same for 20261351, whose own verification block would refuse a broken copy: cut it, then break
      const [from, to] = JSON.parse(process.env.GAPS_MUTANT)
      const sql = read(dir(f)).replace(/-- verification:begin[\s\S]*?-- verification:end/, '')
      if (!sql.includes(from)) throw new Error(`mutant anchor not found: ${from}`)
      await db.exec(sql.replace(from, () => to).replace(/^NOTIFY pgrst.*$/m, '')); r = { ok: true }
    } else if (f === OPEN && process.env.OPEN_MUTANT) {
      // the same for 20261352; every occurrence of the anchor is broken
      const [from, to] = JSON.parse(process.env.OPEN_MUTANT)
      const sql = read(dir(f)).replace(/-- verification:begin[\s\S]*?-- verification:end/, '')
      if (!sql.includes(from)) throw new Error(`mutant anchor not found: ${from}`)
      await db.exec(sql.replaceAll(from, () => to).replace(/^NOTIFY pgrst.*$/m, '')); r = { ok: true }
    } else if (f === NAMES) r = await apply1353(db)
    else r = await applyFile(db, dir(f))
    if (!r.ok) throw new Error(`${f}: ${r.msg}`)
  }
  return db
}

// who: 'pg' | 'anon' | 'service' | a uid (GUEST is anonymous)
export async function q(db, who, sql) {
  await db.exec('RESET ROLE;')
  const uid = ['pg', 'anon', 'service'].includes(who) ? null : who
  await db.query("SELECT set_config('request.jwt.claims', $1, false)", [uid ? JSON.stringify({ sub: uid, role: 'authenticated', is_anonymous: uid === GUEST }) : ''])
  if (who !== 'pg') await db.exec(`SET ROLE ${who === 'anon' ? 'anon' : who === 'service' ? 'service_role' : 'authenticated'};`)
  try { return { ok: true, rows: (await db.query(sql)).rows } }
  catch (e) { return { ok: false, msg: String(e.message || e).split('\n')[0] } }
  finally { await db.exec('RESET ROLE;') }
}
export const rows = async (db, sql, who = 'pg') => { const r = await q(db, who, sql); if (!r.ok) throw new Error(`${r.msg} :: ${sql}`); return r.rows }
export const one = async (db, sql, who) => (await rows(db, sql, who))[0]
export const val = async (db, sql, who) => Object.values((await one(db, sql, who)) ?? {})[0]
export const refused = async (db, name, who, sql, re) => { const r = await q(db, who, sql); ok(name, !r.ok && re.test(r.msg), r) }

export async function person(db, n, { dob = '1990-01-01', role = 'customer', name = `Person${n}`, lang = 'English', token = null, anonymous = false } = {}) {
  const id = U(n)
  await db.exec('RESET ROLE;')
  await db.query('INSERT INTO auth.users (id, is_anonymous) VALUES ($1, $2)', [id, anonymous])
  await db.query('INSERT INTO public.profiles (id, display_name, full_name, date_of_birth, role, preferred_language, push_token) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [id, name, `${name} Family`, dob, role, lang, token])
  return id
}
export const lit = v => v === null || v === undefined ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`
export const PRIZE = lit(JSON.stringify({ English: 'A made-up dinner', Turkish: 'Uydurma bir yemek' })) + '::jsonb'
export const setMode = (db, mode, liveFrom) => rows(db, `UPDATE public.checkin_part_settings SET mode = '${mode}', live_from = ${lit(liveFrom)} WHERE part = 'draw'`)
export const join = (db, u) => rows(db, `INSERT INTO public.draw_entrants (user_id, rules_version) VALUES ('${u}', '2026-12-30') ON CONFLICT DO NOTHING`)
export const week = (db, start, isTest = false, published = true) => rows(db,
  `INSERT INTO public.draw_weeks (week_start, is_test, prize_i18n, award_on, published_at) VALUES ('${start}', ${isTest}, ${PRIZE}, date '${start}' + 9, ${published ? "'2026-12-01'" : 'NULL'})`)
// a check-in row on a chosen day, then the one ticket call; returns the number of tickets made
export async function visit(db, user, day, place = 101, now = `${day} 10:00+00`) {
  const id = await val(db, `INSERT INTO public.checkins (user_id, place_id, checked_in_on, display_name_snapshot, created_at, verified_at)
    VALUES ('${user}', '${P(place)}', '${day}', 'x', '${now}', '${now}') RETURNING id`)
  return { id, n: await val(db, `SELECT private.grant_ticket('${id}', 'checkin', '${now}')`) }
}
export const tickets = (db, user) => val(db, `SELECT count(*)::int FROM public.draw_tickets WHERE user_id = '${user}'`)
export const link = (db, child, guardian) => val(db,
  `INSERT INTO public.guardian_links (child_id, guardian_id, consent_version, accepted_at) VALUES ('${child}', '${guardian}', '2026-12-30', now()) RETURNING id`)
