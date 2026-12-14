// 20261275 — Canlı Skor follow (supabase/migrations/20261275_ktff_follow.sql) against a Supabase-shaped Postgres
// (scripts/migration-harness.mjs; PGlite = PostgreSQL 18, prod is older). By hand:  node scripts/test-ktff-follow-sql.mjs
// Order: the data_jobs table as 20261205 creates it -> 20261228 (ktff tables, sync gate) -> 20261275. Real text, stubs only for what Supabase supplies
// (pg_cron, pg_net, vault, auth.users, profiles, facilities, delete_own_account, a few fixture rows).
// Evidence of: the file's own in-transaction assertions run clean, every red-first mutant is REFUSED by the file itself, and the
// behaviour measured from outside (roles with and without a guest claim, the gate in and out of quiet hours, scored_at transitions,
// caps, re-add at the cap, cascade). NOT evidence of: pg_cron / Vault / pg_net on the real database (stubs), PG 17 or older renderings,
// PostgREST (no HTTP, no JWT verification).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { freshDb, asRole } from './migration-harness.mjs'

const rel = p => fileURLToPath(new URL(p, import.meta.url))
const MIG = rel('../supabase/migrations/')
const read = f => readFileSync(MIG + f, 'utf8')
const nonotify = s => s.replace(/^NOTIFY pgrst.*$/m, '')
const FILE = '20261275_ktff_follow.sql'
const U1 = '00000000-0000-0000-0000-0000000000a1'
const U2 = '00000000-0000-0000-0000-0000000000a2'
const U3 = '00000000-0000-0000-0000-0000000000a3'

let fail = 0
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  ${ok ? '✓' : '✗'} ${name}: ${JSON.stringify(got)}${ok ? '' : `  WANT ${JSON.stringify(want)}`}`)
}

const SEED = `
CREATE SCHEMA cron;
CREATE TABLE cron.job (jobid serial PRIMARY KEY, jobname text UNIQUE, schedule text, command text, username text DEFAULT 'postgres', active boolean DEFAULT true);
CREATE TABLE cron.job_run_details (runid serial PRIMARY KEY, jobid int, status text, start_time timestamptz, end_time timestamptz, return_message text);
CREATE FUNCTION cron.schedule(n text, s text, c text) RETURNS bigint LANGUAGE sql AS $$ INSERT INTO cron.job (jobname, schedule, command) VALUES (n, s, c) ON CONFLICT (jobname) DO UPDATE SET schedule = excluded.schedule, command = excluded.command RETURNING jobid::bigint $$;
CREATE FUNCTION cron.unschedule(n text) RETURNS boolean LANGUAGE sql AS $$ DELETE FROM cron.job WHERE jobname = n RETURNING true $$;
CREATE SCHEMA net;
CREATE FUNCTION net.http_post(url text, body jsonb DEFAULT '{}', headers jsonb DEFAULT '{}', timeout_milliseconds int DEFAULT 5000) RETURNS bigint LANGUAGE sql AS $$ SELECT 1::bigint $$;
CREATE SCHEMA vault;
CREATE TABLE vault.secrets (name text, secret text);
CREATE VIEW vault.decrypted_secrets AS SELECT name, secret AS decrypted_secret FROM vault.secrets;
INSERT INTO vault.secrets VALUES ('novest_sync_key', 'harness-not-a-key');
ALTER TABLE auth.users ADD COLUMN is_anonymous boolean NOT NULL DEFAULT false;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claims', true), '')::jsonb $$;
GRANT EXECUTE ON FUNCTION auth.jwt() TO anon, authenticated, service_role;
CREATE TABLE public.profiles (id uuid PRIMARY KEY REFERENCES auth.users ON DELETE CASCADE, role text NOT NULL DEFAULT 'customer', push_token text);
CREATE TABLE public.facilities (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), provider_id uuid);
CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
CREATE FUNCTION public.is_anonymous_session() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT coalesce((nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'is_anonymous')::boolean, false) $$;
CREATE FUNCTION public.delete_own_account() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth AS $$ BEGIN DELETE FROM public.profiles WHERE id = auth.uid(); DELETE FROM auth.users WHERE id = auth.uid(); END $$;
INSERT INTO auth.users (id, is_anonymous) VALUES ('${U1}', false), ('${U2}', false), ('${U3}', false);
INSERT INTO public.profiles (id) VALUES ('${U1}'), ('${U2}'), ('${U3}');
`

const run = async (db, sql) => {
  const notices = []
  try { await db.exec(sql, { onNotice: n => notices.push(n.message) }); return { ok: true, notices } }
  catch (e) { return { ok: false, notices, msg: String(e.message || e).split('\n')[0] } }
}
const base = async () => {
  const db = await freshDb(SEED)
  const r1 = read('20261205_data_jobs.sql')
  const i = r1.indexOf('CREATE TABLE IF NOT EXISTS public.data_jobs ('), j = r1.indexOf(');', i)
  assert.ok(i > 0 && j > i, 'data_jobs CREATE not found')
  const rt = await run(db, r1.slice(i, j + 2) + '\nALTER TABLE public.data_jobs ADD COLUMN records_expected_from timestamptz NOT NULL DEFAULT now();')
  assert.ok(rt.ok, 'data_jobs table must build: ' + rt.msg)
  const k = r1.indexOf('CREATE TABLE IF NOT EXISTS public.data_job_runs ('), l = r1.indexOf(');', k)
  assert.ok(k > 0 && l > k, 'data_job_runs CREATE not found')
  const rr = await run(db, r1.slice(k, l + 2) + `
    ALTER TABLE public.data_job_runs ADD COLUMN checks jsonb;
    ALTER TABLE public.data_job_runs ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON TABLE public.data_job_runs FROM PUBLIC, anon, authenticated;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.data_job_runs TO service_role;`)
  assert.ok(rr.ok, 'data_job_runs table must build: ' + rr.msg)
  const r = await run(db, nonotify(read('20261228_live_scores_ktff.sql'))); assert.ok(r.ok, `20261228 must apply: ${r.msg}`)
  await db.exec(`INSERT INTO public.ktff_leagues (league_id) VALUES (1);
    INSERT INTO public.ktff_standings (league_id, team_id, team_tr, team_en, source_logo_url) VALUES
      (1, 101, 'Alpha', 'Alpha-en', 'https://x.test/a.png'), (1, 102, 'Beta', 'Beta-en', 'https://x.test/b.png'),
      (1, 103, 'Twin', 'Twin-en', 'https://x.test/t1.png'), (1, 104, 'Twin', 'Twin2-en', 'https://x.test/t2.png'),
      (1, 105, 'Gamma', 'Gamma-en', 'https://x.test/shared.png'), (1, 106, 'Delta', 'Delta-en', 'https://x.test/shared.png');
    INSERT INTO public.ktff_fixtures (match_id, league_id, week, home_team_tr, home_team_en, home_source_logo_url, away_team_tr, away_team_en, away_source_logo_url, home_score, away_score) VALUES
      (1, 1, 1, 'zzz', NULL, 'https://x.test/a.png', 'Beta', NULL, NULL, NULL, NULL),
      (2, 1, 1, 'Twin', 'Twin-en', NULL, 'Gamma', NULL, 'https://x.test/shared.png', NULL, NULL),
      (3, 1, 1, NULL, 'Delta-en', NULL, 'Nobody', 'Nobody-en', NULL, '1', '0');`)
  return db
}
const claims = (sub, guest = false) => JSON.stringify({ sub, role: 'authenticated', is_anonymous: guest })
const q = async (db, role, claim, sql) => {
  await db.exec('RESET ROLE;')
  await db.query("SELECT set_config('request.jwt.claims', $1, false)", [claim ?? ''])
  if (role) await db.exec(`SET ROLE ${role};`)
  try { const r = await db.query(sql); return { ok: true, rows: r.rows, n: r.affectedRows } }
  catch (e) { return { ok: false, code: e.code, msg: String(e.message || e).split('\n')[0] } }
  finally { await db.exec('RESET ROLE;') }
}

// ── 1. the file applies clean against the real 20261205 + 20261228 ───────────
console.log('— apply')
const db = await base()
const applied = await run(db, nonotify(read(FILE)))
t('the migration applies and its own assertions pass', applied.ok ? 'ok' : applied.msg, 'ok')
assert.ok(applied.ok, 'cannot go on')
t('printed no user count or id', applied.notices.filter(n => /[0-9a-f]{8}-[0-9a-f]{4}/.test(n)), [])

// ── 2. behaviour from outside ────────────────────────────────────────────────
console.log('— back-fill of team ids, as the file ran it')
const ids = async m => (await db.query(`SELECT home_team_id AS h, away_team_id AS a, scored_at FROM public.ktff_fixtures WHERE match_id = ${m}`)).rows[0]
t('logo unique -> id; exact name -> id', [(await ids(1)).h, (await ids(1)).a], [101, 102])
t('ambiguous name stops at NULL (no fall-through to en); a shared logo falls back to the unique name', [(await ids(2)).h, (await ids(2)).a], [null, 105])
t('en name when tr is absent; unknown stays NULL; a row already scored keeps scored_at NULL', [(await ids(3)).h, (await ids(3)).a, (await ids(3)).scored_at], [106, null, null])
console.log('— the gate (ktff_follow_due_at at chosen instants)')
const local = iso => `(timestamp '${iso}' AT TIME ZONE 'Asia/Famagusta')`
const dueAt = async iso => (await db.query(`SELECT public.ktff_follow_due_at(${local(iso)}) AS d`)).rows[0].d
await db.exec(`
  INSERT INTO public.ktff_standings (league_id, team_id, team_tr, team_en) VALUES (1, 1, 'A', 'A'), (1, 2, 'B', 'B');
  INSERT INTO public.ktff_fixtures (match_id, league_id, week, match_local, kickoff_at, home_team_id, away_team_id)
    VALUES (10, 1, 1, '2026-12-12 15:00', ${local('2026-12-12 15:00')}, 1, 2);
`)
t('no follower: not due even 60 min before', await dueAt('2026-12-12 13:55'), false)
await db.exec(`INSERT INTO public.ktff_team_follows (user_id, team_id, league_id) VALUES ('${U1}', 1, 1)`)
t('a team follower: due 65 min before the kick-off', await dueAt('2026-12-12 13:55'), true)
t('not due 90 min before', await dueAt('2026-12-12 13:30'), false)
t('not due 10 min before (window 15-75)', await dueAt('2026-12-12 14:51'), false)
await db.exec(`INSERT INTO public.ktff_follow_settings (user_id, push_on) VALUES ('${U1}', false)`)
t('the only follower has the switch off: not due', await dueAt('2026-12-12 13:55'), false)
await db.exec(`DELETE FROM public.ktff_follow_settings`)
await db.exec(`UPDATE public.ktff_fixtures SET match_local = '2026-12-12 00:00', kickoff_at = ${local('2026-12-12 00:00')} WHERE match_id = 10`)
t('00:00 (time not fixed): not due at its midnight window', await dueAt('2026-12-11 23:00'), false)
await db.exec(`UPDATE public.ktff_fixtures SET match_local = '2026-12-12 08:30', kickoff_at = ${local('2026-12-12 08:30')} WHERE match_id = 10`)
t('quiet hours: 07:20 is 70 min before an 08:30 kick-off, but 07:20 < 08:00 -> not due', await dueAt('2026-12-12 07:20'), false)
t('08:00 sharp, 08:30 match (30 min ahead): due', await dueAt('2026-12-12 08:00'), true)
await db.exec(`UPDATE public.ktff_fixtures SET match_local = '2026-12-12 09:00', kickoff_at = ${local('2026-12-12 09:00')} WHERE match_id = 10`)
t('09:00 match at 08:00: due', await dueAt('2026-12-12 08:00'), true)
t('09:00 match at 07:59: quiet hours', await dueAt('2026-12-12 07:59'), false)
await db.exec(`UPDATE public.ktff_fixtures SET match_local = '2026-12-12 23:30', kickoff_at = ${local('2026-12-12 23:30')} WHERE match_id = 10`)
t('23:30 match at 22:29 (61 min ahead): due before the 22:30 edge', await dueAt('2026-12-12 22:29'), true)
t('23:30 match at 22:30 (60 min ahead): quiet hours begin -> not due', await dueAt('2026-12-12 22:30'), false)
// results: the writer's own scored_at is never trusted, so the test switches the trigger off to place a score at a chosen instant
const place = async (scoredIso) => {
  await db.exec(`ALTER TABLE public.ktff_fixtures DISABLE TRIGGER set_ktff_scored_at;
    UPDATE public.ktff_fixtures SET match_local = '2026-12-12 15:00', kickoff_at = ${local('2026-12-12 15:00')}, home_score = '2', away_score = '1',
      scored_at = ${scoredIso ? local(scoredIso) : 'NULL'} WHERE match_id = 10;
    ALTER TABLE public.ktff_fixtures ENABLE TRIGGER set_ktff_scored_at;`)
}
await db.exec(`UPDATE public.ktff_team_follows SET created_at = ${local('2026-12-12 10:00')}`)
await place('2026-12-12 17:30')
t('result: followed before the score, 30 min after it: due', await dueAt('2026-12-12 18:00'), true)
t('result: scored 22:00-ish is held in quiet hours (22:31)', await dueAt('2026-12-12 22:31'), false)
t('result: the held result goes at 08:00 next day (14.5 h later, inside 24 h)', await dueAt('2026-12-13 08:00'), true)
t('result: 24 h and a minute after the score: not due', await dueAt('2026-12-13 17:31'), false)
await db.exec(`UPDATE public.ktff_team_follows SET created_at = ${local('2026-12-12 17:45')}`)
t('result: the follow was made AFTER the score arrived: not due', await dueAt('2026-12-12 18:00'), false)
await db.exec(`UPDATE public.ktff_team_follows SET created_at = ${local('2026-12-12 10:00')}`)
await db.exec(`INSERT INTO public.ktff_follow_sends (user_id, match_id, kind, sent_home_score, sent_away_score) VALUES ('${U1}', 10, 'result', '2', '1')`)
t('result: already in the ledger: not due', await dueAt('2026-12-12 18:00'), false)
await db.exec(`DELETE FROM public.ktff_follow_sends`)
await place('2026-12-15 16:00')
t('result: kick-off more than 3 days ago: not due even with a fresh scored_at', await dueAt('2026-12-15 17:00'), false)
await place(null)
t('result: scored_at NULL (undatable / old score): not due', await dueAt('2026-12-12 18:00'), false)
await db.exec(`UPDATE public.ktff_fixtures SET home_score = NULL, away_score = NULL WHERE match_id = 10`)

console.log('— team id in two leagues / a team that moved league (gate)')
const crossLeague = async d => {
  const due = async iso => (await d.query(`SELECT public.ktff_follow_due_at(${local(iso)}) AS d`)).rows[0].d
  await d.exec(`DELETE FROM public.ktff_team_follows; DELETE FROM public.ktff_fixtures WHERE match_id IN (10, 40, 41);
    INSERT INTO public.ktff_leagues (league_id) VALUES (2) ON CONFLICT DO NOTHING;
    INSERT INTO public.ktff_standings (league_id, team_id, team_tr, team_en) VALUES (1, 1, 'A', 'A'), (1, 2, 'B', 'B'), (2, 1, 'A-other', 'A-other') ON CONFLICT DO NOTHING;
    INSERT INTO public.ktff_fixtures (match_id, league_id, week, match_local, kickoff_at, home_team_id, away_team_id)
      VALUES (40, 2, 1, '2026-12-14 15:00', ${local('2026-12-14 15:00')}, 1, NULL), (41, 2, 1, '2026-12-15 15:00', ${local('2026-12-15 15:00')}, NULL, 2);
    INSERT INTO public.ktff_team_follows (user_id, team_id, league_id) VALUES ('${U1}', 1, 1);`)
  const out = []
  out.push(await due('2026-12-14 13:55'))                      // team 1 is in leagues 1 and 2; the follow is league 1; the fixture league 2
  await d.exec(`INSERT INTO public.ktff_team_follows (user_id, team_id, league_id) VALUES ('${U2}', 1, 2)`)
  out.push(await due('2026-12-14 13:55'))                      // a league-2 follower of the same id
  await d.exec(`INSERT INTO public.ktff_team_follows (user_id, team_id, league_id) VALUES ('${U1}', 2, 1)`)
  out.push(await due('2026-12-15 13:55'))                      // team 2 sits in league 1 only: it moved, the follow still counts
  await d.exec(`INSERT INTO public.ktff_standings (league_id, team_id, team_tr, team_en) VALUES (2, 2, 'B-other', 'B-other')`)
  out.push(await due('2026-12-15 13:55'))                      // now team 2 is in two leagues: league-1 follow no longer matches a league-2 fixture
  // the result route, same rule
  await d.exec(`ALTER TABLE public.ktff_fixtures DISABLE TRIGGER set_ktff_scored_at;
    UPDATE public.ktff_fixtures SET home_score = '1', away_score = '0', scored_at = ${local('2026-12-14 17:30')} WHERE match_id = 40;
    ALTER TABLE public.ktff_fixtures ENABLE TRIGGER set_ktff_scored_at;
    DELETE FROM public.ktff_team_follows WHERE user_id = '${U2}'; UPDATE public.ktff_team_follows SET created_at = ${local('2026-12-14 10:00')};`)
  out.push(await due('2026-12-14 18:00'))                      // U1 (league 1) vs a league-2 result of a two-league id
  // the guard stamps now() on INSERT, so the instant is set by UPDATE
  await d.exec(`INSERT INTO public.ktff_team_follows (user_id, team_id, league_id) VALUES ('${U2}', 1, 2);
    UPDATE public.ktff_team_follows SET created_at = ${local('2026-12-14 10:00')} WHERE user_id = '${U2}'`)
  out.push(await due('2026-12-14 18:00'))
  await d.exec(`DELETE FROM public.ktff_team_follows; DELETE FROM public.ktff_fixtures WHERE match_id IN (40, 41); DELETE FROM public.ktff_standings WHERE league_id = 2;`)
  return out
}
t('gate by (team, league): [two-league id other league, same league, moved team, no longer moved, result other league, result same league]',
  await crossLeague(db), [false, true, true, false, false, true])
await db.exec(`INSERT INTO public.ktff_fixtures (match_id, league_id, week, match_local, kickoff_at, home_team_id, away_team_id)
  VALUES (10, 1, 1, '2026-12-12 15:00', ${local('2026-12-12 15:00')}, 1, 2) ON CONFLICT DO NOTHING`)

console.log('— run detail (data_job_runs.detail) and its setter')
const runId = async () => (await db.query(`INSERT INTO public.data_job_runs (job_key, outcome, source) VALUES ('ktff-follow-push', 'ok', 'edge') RETURNING id`)).rows[0].id
const setD = (role, id, j) => q(db, role, role === 'authenticated' ? claims(U1) : '', `SELECT public.data_job_run_set_detail(${id}, '${j}'::jsonb) AS r`)
const r1d = await runId()
t('authenticated cannot call the setter (42501)', (await setD('authenticated', r1d, '{"unresolved_sides": 2}')).code, '42501')
t('anon cannot call the setter (42501)', (await setD('anon', r1d, '{"unresolved_sides": 2}')).code, '42501')
t('service_role can (positive control)', (await setD('service_role', r1d, '{"unresolved_sides": 2}')).rows?.[0]?.r, true)
t('... the value is stored and the run is still ok', (await db.query(`SELECT detail, outcome FROM public.data_job_runs WHERE id = ${r1d}`)).rows[0], { detail: { unresolved_sides: 2 }, outcome: 'ok' })
t('a second write to the same run is refused (false), the first stays', [(await setD('service_role', r1d, '{"unresolved_sides": 9}')).rows?.[0]?.r, (await db.query(`SELECT detail FROM public.data_job_runs WHERE id = ${r1d}`)).rows[0].detail], [false, { unresolved_sides: 2 }])
t('an unknown run id is false', (await setD('service_role', 999999999, '{"unresolved_sides": 1}')).rows?.[0]?.r, false)
for (const bad of ['{"unresolved_sides": -1}', '{"unresolved_sides": "3"}', '{"unresolved_sides": 1.5}', '{"team": "Alpha"}', '{"unresolved_sides": 1, "name": "x"}', '"Alpha"', '[1]']) {
  const id = await runId()
  const s = await setD('service_role', id, bad)
  const direct = await db.query(`UPDATE public.data_job_runs SET detail = '${bad}'::jsonb WHERE id = ${id}`).then(() => 'ACCEPTED', e => e.code)
  t(`${bad}: refused: the setter answers 23514 (an object) or false (not an object), a direct write 23514`, [s.ok ? s.rows[0].r : s.code, direct], [bad.startsWith('{') ? '23514' : false, '23514'])
}
t('a detail can only be set on a run: another job key row keeps NULL detail untouched', (await db.query(`SELECT count(*)::int AS n FROM public.data_job_runs WHERE detail IS NOT NULL`)).rows[0].n, 1)

console.log('— scored_at, as the sync writes it (upsert)')
const sa = async () => (await db.query('SELECT scored_at FROM public.ktff_fixtures WHERE match_id = 11')).rows[0]?.scored_at
const upsert = (h, a) => db.exec(`INSERT INTO public.ktff_fixtures (match_id, league_id, week, match_local, home_score, away_score, updated_at)
  VALUES (11, 1, 1, '2026-12-13 15:00', ${h}, ${a}, now()) ON CONFLICT (match_id) DO UPDATE SET match_local = excluded.match_local,
  home_score = excluded.home_score, away_score = excluded.away_score, updated_at = excluded.updated_at`)
await upsert('NULL', 'NULL')
t('inserted unscored: scored_at NULL', await sa(), null)
await upsert("'1'", "'0'")
const first = await sa()
t('score arrives (upsert): scored_at set', first !== null, true)
await db.query('SELECT pg_sleep(0.05)')
await upsert("'1'", "'0'")
t('same score written again: scored_at does not move', (await sa())?.toISOString(), first?.toISOString())
await upsert("'2'", "'0'")
t('score corrected: scored_at does not move', (await sa())?.toISOString(), first?.toISOString())
await db.exec(`DELETE FROM public.ktff_fixtures WHERE match_id = 11`)
await upsert("'2'", "'0'")
t('prune + re-insert of an already scored match: scored_at NULL (undatable, never fires)', await sa(), null)
await db.exec(`INSERT INTO public.ktff_fixtures (match_id, league_id, week, scored_at) VALUES (12, 1, 1, now())`)
t('a writer that sends scored_at on insert is ignored', (await db.query('SELECT scored_at FROM public.ktff_fixtures WHERE match_id = 12')).rows[0].scored_at, null)

console.log('— RLS and caps from outside (real user, guest claim, anon)')
for (let i = 3; i <= 12; i++) await db.exec(`INSERT INTO public.ktff_standings (league_id, team_id, team_tr) VALUES (1, ${i}, 'T${i}') ON CONFLICT DO NOTHING`)
await db.exec(`DELETE FROM public.ktff_team_follows; DELETE FROM public.ktff_follow_settings; DELETE FROM public.ktff_follow_sends`)
const ins = (u, team) => `INSERT INTO public.ktff_team_follows (user_id, team_id, league_id) VALUES ('${u}', ${team}, 1)`
t('real user inserts own', (await q(db, 'authenticated', claims(U1), ins(U1, 1))).ok, true)
t('guest claim inserts own', (await q(db, 'authenticated', claims(U3, true), ins(U3, 1))).ok, true)
t('guest claim reads its own row', (await q(db, 'authenticated', claims(U3, true), 'SELECT user_id FROM public.ktff_team_follows')).rows.map(r => r.user_id), [U3])
t('another user reads none of them', (await q(db, 'authenticated', claims(U2), 'SELECT user_id FROM public.ktff_team_follows')).rows, [])
t('another user cannot insert for U1 (42501)', (await q(db, 'authenticated', claims(U2), ins(U1, 2))).code, '42501')
t('anon cannot read', (await q(db, 'anon', '', 'SELECT 1 FROM public.ktff_team_follows')).code, '42501')
t('anon cannot insert', (await q(db, 'anon', '', ins(U1, 2))).code, '42501')
t('stale team -> KF001', (await q(db, 'authenticated', claims(U1), ins(U1, 999))).code, 'KF001')
for (let i = 2; i <= 10; i++) await q(db, 'authenticated', claims(U1), ins(U1, i))
t('10 teams followed', (await q(db, 'authenticated', claims(U1), 'SELECT count(*)::int AS n FROM public.ktff_team_follows')).rows[0].n, 10)
t('11th team -> KF005', (await q(db, 'authenticated', claims(U1), ins(U1, 11))).code, 'KF005')
const re = await q(db, 'authenticated', claims(U1), `${ins(U1, 3)} ON CONFLICT DO NOTHING`)
t('re-adding an existing team at the cap: no error', re.ok, true)
t('... and the count is still 10', (await q(db, 'authenticated', claims(U1), 'SELECT count(*)::int AS n FROM public.ktff_team_follows')).rows[0].n, 10)
t('a plain duplicate at the cap is the primary key (23505), not the cap', (await q(db, 'authenticated', claims(U1), ins(U1, 3))).code, '23505')
await db.exec(`UPDATE public.ktff_fixtures SET home_score = NULL, away_score = NULL, kickoff_at = now() + interval '1 day', match_local = '2099-01-01 15:00' WHERE match_id = 10`)
for (let i = 100; i < 131; i++) await db.exec(`INSERT INTO public.ktff_fixtures (match_id, league_id, week, match_local, kickoff_at) VALUES (${i}, 1, 1, '2099-01-01 15:00', now() + interval '2 days')`)
const mins = i => `INSERT INTO public.ktff_match_follows (user_id, match_id) VALUES ('${U1}', ${i})`
for (let i = 100; i < 130; i++) await q(db, 'authenticated', claims(U1), mins(i))
t('30 matches followed', (await q(db, 'authenticated', claims(U1), 'SELECT count(*)::int AS n FROM public.ktff_match_follows')).rows[0].n, 30)
t('31st match -> KF006', (await q(db, 'authenticated', claims(U1), mins(130))).code, 'KF006')
t('re-adding an existing match at the cap: no error', (await q(db, 'authenticated', claims(U1), `${mins(105)} ON CONFLICT DO NOTHING`)).ok, true)
t('unknown match -> KF002', (await q(db, 'authenticated', claims(U1), mins(9999))).code, 'KF002')
t('scored match -> KF003', (await q(db, 'authenticated', claims(U2), `INSERT INTO public.ktff_match_follows (user_id, match_id) VALUES ('${U2}', 11)`)).code, 'KF003')
await db.exec(`INSERT INTO public.ktff_fixtures (match_id, league_id, week, match_local, kickoff_at) VALUES (20, 1, 1, '2026-12-01 15:00', now() - interval '1 hour')`)
t('kicked-off match -> KF004', (await q(db, 'authenticated', claims(U2), `INSERT INTO public.ktff_match_follows (user_id, match_id) VALUES ('${U2}', 20)`)).code, 'KF004')
await db.exec(`INSERT INTO public.ktff_fixtures (match_id, league_id, week, match_local, kickoff_at) VALUES (21, 1, 1, '2026-12-01 00:00', now() - interval '1 hour'), (22, 1, 1, NULL, NULL)`)
t('00:00 match with a passed clock: allowed', (await q(db, 'authenticated', claims(U2), `INSERT INTO public.ktff_match_follows (user_id, match_id) VALUES ('${U2}', 21)`)).ok, true)
t('NULL kick-off: allowed', (await q(db, 'authenticated', claims(U2), `INSERT INTO public.ktff_match_follows (user_id, match_id) VALUES ('${U2}', 22)`)).ok, true)
console.log('— 20261282: a kicked-off match with no score can be followed for the 3-day result window')
const STARTED = '20261282_ktff_follow_started_match.sql'
const a82 = await run(db, nonotify(read(STARTED)))
t('20261282 applies on top of 20261275 and its own checks pass', a82.ok ? 'ok' : a82.msg, 'ok')
{
  const again = await run(db, nonotify(read(STARTED)))
  t('a second apply of 20261282 refuses', [again.ok, /REFUSING/.test(again.msg || '')], [false, true])
  await db.exec('ROLLBACK').catch(() => {})
}
await db.exec(`INSERT INTO public.ktff_fixtures (match_id, league_id, week, match_local, kickoff_at) VALUES
  (23, 1, 1, '2026-12-01 15:00', now() - interval '2 days 23 hours'), (24, 1, 1, '2026-12-01 15:00', now() - interval '3 days 1 hour')`)
const f2 = m => q(db, 'authenticated', claims(U2), `INSERT INTO public.ktff_match_follows (user_id, match_id) VALUES ('${U2}', ${m})`)
t('kicked off 1 hour ago, no score: now allowed (was KF004 above)', (await f2(20)).ok, true)
t('kicked off 2 days 23 hours ago: allowed', (await f2(23)).ok, true)
t('kicked off 3 days 1 hour ago -> KF004 (no result push could follow)', (await f2(24)).code, 'KF004')
t('a scored match is still KF003', (await f2(11)).code, 'KF003')
t('the follow is still stamped with the server clock', (await db.query(`SELECT (abs(extract(epoch FROM created_at - now())) < 60) AS ok FROM public.ktff_match_follows WHERE user_id = '${U2}' AND match_id = 20`)).rows[0].ok, true)
t('ledger: authenticated cannot read it, service_role can',
  [(await q(db, 'authenticated', claims(U1), 'SELECT 1 FROM public.ktff_follow_sends')).code, (await q(db, 'service_role', '', 'SELECT 1 FROM public.ktff_follow_sends')).ok], ['42501', true])
t('the gate: authenticated cannot call it, service_role can',
  [(await q(db, 'authenticated', claims(U1), 'SELECT public.ktff_follow_due()')).code, (await q(db, 'service_role', '', 'SELECT public.ktff_follow_due()')).ok], ['42501', true])
await db.exec(`DELETE FROM auth.users WHERE id = '${U1}'`)
t('deleting the account cascades its follows', (await db.query(`SELECT (SELECT count(*) FROM public.ktff_team_follows WHERE user_id = '${U1}')::int + (SELECT count(*) FROM public.ktff_match_follows WHERE user_id = '${U1}')::int AS n`)).rows[0].n, 0)
t('... and another person keeps theirs', (await db.query(`SELECT count(*)::int AS n FROM public.ktff_team_follows WHERE user_id = '${U3}'`)).rows[0].n, 1)

console.log('— the cron jobs')
t('push job minutes', (await db.query(`SELECT schedule FROM cron.job WHERE jobname = 'ktff-follow-push'`)).rows[0].schedule, '11,26,41,56 * * * *')
t('purge job', (await db.query(`SELECT schedule FROM cron.job WHERE jobname = 'purge-ktff-follows'`)).rows[0].schedule, '19 3 * * *')
// the purge runs for real on fixtures
await db.exec(`DELETE FROM public.ktff_match_follows; DELETE FROM public.ktff_follow_sends;
  INSERT INTO auth.users (id) VALUES ('00000000-0000-0000-0000-0000000000b1') ON CONFLICT DO NOTHING;
  INSERT INTO public.ktff_fixtures (match_id, league_id, week, match_local, kickoff_at) VALUES (30, 1, 1, '2026-10-01 15:00', now() - interval '31 days'), (31, 1, 1, '2026-12-01 15:00', now() - interval '29 days');`)
await db.exec(`ALTER TABLE public.ktff_match_follows DISABLE TRIGGER ktff_match_follow_guard;
  INSERT INTO public.ktff_match_follows (user_id, match_id, created_at) VALUES ('${U3}', 30, now() - interval '40 days'), ('${U3}', 31, now() - interval '40 days'), ('${U3}', 777, now() - interval '31 days'), ('${U3}', 778, now() - interval '29 days');
  ALTER TABLE public.ktff_match_follows ENABLE TRIGGER ktff_match_follow_guard;
  INSERT INTO public.ktff_follow_sends (user_id, match_id, kind, sent_home_score, sent_away_score, sent_at) VALUES ('${U3}', 1, 'result', '1', '0', now() - interval '31 days'), ('${U3}', 2, 'result', '1', '0', now() - interval '29 days');
  INSERT INTO public.ktff_follow_runs (started_at, outcome) VALUES (now() - interval '91 days', 'nothing_due'), (now() - interval '89 days', 'nothing_due');`)
await db.exec((await db.query(`SELECT command FROM cron.job WHERE jobname = 'purge-ktff-follows'`)).rows[0].command)
t('purge: match follows kept', (await db.query('SELECT match_id FROM public.ktff_match_follows ORDER BY 1')).rows.map(r => r.match_id), [31, 778])
t('purge: ledger rows kept (29 days)', (await db.query('SELECT match_id FROM public.ktff_follow_sends ORDER BY 1')).rows.map(r => r.match_id), [2])
t('purge: runs kept (89 days)', (await db.query('SELECT count(*)::int AS n FROM public.ktff_follow_runs')).rows[0].n, 1)

console.log('— verify_schema.sql: the 1275 tokens and the two Q2 rows, run against the applied database')
const vs = readFileSync(rel('../supabase/verify_schema.sql'), 'utf8')
const a1 = vs.indexOf('    -- 1275-BEGIN'), b1 = vs.indexOf('    -- 1275-END')
assert.ok(a1 > 0 && b1 > a1, '1275 markers not found')
const tokens = async (d) => (await d.query(`SELECT * FROM (SELECT ''::text AS m, ''::text AS o, true AS ok WHERE false ${vs.slice(a1, b1)}) t`)).rows
const t1 = await tokens(db)
t('the H tokens of 20261275 (count, then all true)', [t1.length, t1.every(r => r.ok === true)], [6, true])
const q2a = vs.indexOf("SELECT '20261275_ktff_follow', 'ktff-follow-push"), q2b = vs.indexOf('ORDER BY status ASC, migration;', q2a)
const q2 = (await db.query(`SELECT * FROM (SELECT ''::text AS migration, ''::text AS object, ''::text AS status WHERE false UNION ALL ${vs.slice(q2a, q2b)}) t`)).rows
// later migrations append their own Q2 rows after 1275's (20261283's purge row is red on this pre-1283 database by design)
t('the two Q2 cron rows', q2.filter(r => r.migration === '20261275_ktff_follow').map(r => r.status), ['OK', 'OK'])
// every A-F registration of 20261275 resolves in the catalogs (a typo would read MISSING forever)
{
  const regs = [...vs.matchAll(/\('20261275_ktff_follow','([a-z_]+)'(?:,'([a-z_]+)')?\)/g)].map(m => [m[1], m[2]])
  const exists = async ([x, col]) => {
    if (col) return (await db.query(`SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.${x}') AND attname = '${col}' AND attnum > 0 AND NOT attisdropped`)).rows.length === 1
    const r = await db.query(`SELECT (to_regclass('public.${x}') IS NOT NULL) OR EXISTS (SELECT 1 FROM pg_proc WHERE proname = '${x}' AND pronamespace = 'public'::regnamespace)
      OR EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = '${x}' AND NOT tgisinternal) OR EXISTS (SELECT 1 FROM pg_constraint WHERE conname = '${x}') AS e`)
    return r.rows[0].e
  }
  const missing = []
  for (const r of regs) if (!(await exists(r))) missing.push(r.join('.'))
  t(`A-F registrations resolve (${regs.length} read from verify_schema.sql)`, missing, [])
}
// red-first on the tokens: take a privilege away / add one, the token must go red
await db.exec('GRANT UPDATE ON public.ktff_team_follows TO authenticated')
t('RED: authenticated UPDATE on the follow table turns a token false', (await tokens(db)).filter(r => !r.ok).length > 0, true)
await db.exec('REVOKE UPDATE ON public.ktff_team_follows FROM authenticated')
t('green again after the revoke', (await tokens(db)).every(r => r.ok), true)
await db.exec('ALTER TABLE public.data_job_runs DROP CONSTRAINT data_job_runs_detail_check')
t('RED: dropping the detail CHECK turns a token false', (await tokens(db)).filter(r => !r.ok).length > 0, true)
await db.exec(`ALTER TABLE public.data_job_runs ADD CONSTRAINT data_job_runs_detail_check CHECK (detail IS NULL OR (CASE WHEN jsonb_typeof(detail) = 'object' THEN detail - ARRAY['unresolved_sides'] = '{}'::jsonb AND (detail -> 'unresolved_sides' IS NULL OR (jsonb_typeof(detail -> 'unresolved_sides') = 'number' AND (detail ->> 'unresolved_sides') ~ '^[0-9]{1,9}$')) ELSE false END))`)
t('green again after restoring it', (await tokens(db)).every(r => r.ok), true)
await db.exec(`UPDATE cron.job SET schedule = '12,26,41,56 * * * *' WHERE jobname = 'ktff-follow-push'`)
t('RED: a moved cron minute turns the Q2 row red', (await db.query(`SELECT * FROM (SELECT ''::text AS migration, ''::text AS object, ''::text AS status WHERE false UNION ALL ${vs.slice(q2a, q2b)}) t`)).rows[0].status === 'OK', false)
await db.exec(`UPDATE cron.job SET schedule = '11,26,41,56 * * * *' WHERE jobname = 'ktff-follow-push'`)

// ── 3. red-first: break the file, assert the break landed, and that the file refuses it ──
console.log('— red-first mutants (each must be REFUSED by the file itself)')
const orig = nonotify(read(FILE))
const mutant = async (name, from, to, expectRe) => {
  assert.ok(orig.includes(from), `RED-FIRST ANCHOR NOT FOUND (${name}): the break did not land`)
  const d = await base()
  const r = await run(d, orig.replace(from, () => to))
  const ok = !r.ok && expectRe.test(r.msg)
  if (!ok) fail++
  console.log(`  ${ok ? '✓' : '✗'} ${name}: ${r.ok ? 'APPLIED (not noticed!)' : 'refused: ' + r.msg.slice(0, 150)}`)
}
await mutant('team cap 10 -> 11', "f WHERE f.user_id = NEW.user_id) >= 10 THEN", "f WHERE f.user_id = NEW.user_id) >= 11 THEN", /the 11th team follow was ACCEPTED/)
await mutant('match cap 30 -> 31', "m WHERE m.user_id = NEW.user_id) >= 30 THEN", "m WHERE m.user_id = NEW.user_id) >= 31 THEN", /the 31st match follow was ACCEPTED/)
await mutant('existing team row no longer exempt from the cap', "IF EXISTS (SELECT 1 FROM public.ktff_team_follows f WHERE f.user_id = NEW.user_id AND f.team_id = NEW.team_id) THEN\n    RETURN NEW;\n  END IF;", "", /team limit reached/)
await mutant('existing match row no longer exempt from the cap', "IF EXISTS (SELECT 1 FROM public.ktff_match_follows m WHERE m.user_id = NEW.user_id AND m.match_id = NEW.match_id) THEN\n    RETURN NEW;\n  END IF;", "", /match limit reached/)
await mutant('a fixture INSERTED already scored gets a scored_at', "    NEW.scored_at := NULL;\n    RETURN NEW;", "    NEW.scored_at := clock_timestamp();\n    RETURN NEW;", /INSERTED already scored got a scored_at/)
await mutant('scored_at moves on a re-write', "    NEW.scored_at := OLD.scored_at;", "    NEW.scored_at := clock_timestamp();", /scored_at moved while the scores stayed present|an upsert re-write moved scored_at|re-writing an old scored row gave it/)
await mutant('a writer-supplied scored_at is accepted', "  IF NOT v_new THEN\n    NEW.scored_at := NULL;", "  IF NOT v_new THEN\n    NEW.scored_at := NEW.scored_at;", /blanking the scores did not clear scored_at|writer value|stamp/)
await mutant('a guest is excluded from the select policy', "CREATE POLICY ktff_team_follows_select_own  ON public.ktff_team_follows  FOR SELECT TO authenticated USING (user_id = (select auth.uid()));",
  "CREATE POLICY ktff_team_follows_select_own  ON public.ktff_team_follows  FOR SELECT TO authenticated USING (user_id = (select auth.uid()) AND NOT public.is_anonymous_session());", /excludes guests|nine own-row/)
await mutant('anyone can read all follows', "FOR SELECT TO authenticated USING (user_id = (select auth.uid()));\nCREATE POLICY ktff_team_follows_insert_own", "FOR SELECT TO authenticated USING (true);\nCREATE POLICY ktff_team_follows_insert_own", /nine own-row|another customer can read/)
await mutant('authenticated may UPDATE follows', "GRANT SELECT, INSERT, DELETE ON public.ktff_team_follows, public.ktff_match_follows TO authenticated;", "GRANT SELECT, INSERT, UPDATE, DELETE ON public.ktff_team_follows, public.ktff_match_follows TO authenticated;", /can update/)
await mutant('the ledger is readable by authenticated', "GRANT SELECT, INSERT, UPDATE, DELETE ON public.ktff_follow_sends, public.ktff_follow_runs TO service_role;", "GRANT SELECT, INSERT, UPDATE, DELETE ON public.ktff_follow_sends, public.ktff_follow_runs TO service_role; GRANT SELECT ON public.ktff_follow_sends TO authenticated;", /authenticated holds a privilege on ktff_follow_sends/)
await mutant('a follow FK is SET NULL-ish (NO ACTION) instead of CASCADE', "CONSTRAINT ktff_match_follows_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users (id) ON DELETE CASCADE", "CONSTRAINT ktff_match_follows_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users (id)", /foreign keys are not exactly four cascading/)
await mutant('the gate is executable by authenticated', "GRANT EXECUTE ON FUNCTION public.ktff_follow_due_at(timestamptz), public.ktff_follow_due() TO service_role;", "GRANT EXECUTE ON FUNCTION public.ktff_follow_due_at(timestamptz), public.ktff_follow_due() TO service_role, authenticated;", /executable by anon, authenticated|could execute ktff_follow_due/)
await mutant('existing scored rows get a scored_at at apply', "DROP TRIGGER IF EXISTS set_ktff_scored_at", "UPDATE public.ktff_fixtures SET scored_at = now() WHERE home_score IS NOT NULL;\nDROP TRIGGER IF EXISTS set_ktff_scored_at", /undatable|existing scored|(?!x)x/)

// the new pieces: each mutant is applied, then either the file refuses it or (gate) the scenario above no longer reads as it should
await mutant('the matcher ignores the league', "(p_follow_league = p_fixture_league\n    OR (SELECT count", "(true\n    OR (SELECT count", /matched a fixture outside its followed league/)
await mutant('the matcher loses the moved-team rule', "p_follow_league = p_fixture_league\n    OR (SELECT count(DISTINCT s.league_id) FROM public.ktff_standings s WHERE s.team_id = p_team_id) = 1)", "p_follow_league = p_fixture_league)", /lost its follow/)
await mutant('the detail CHECK allows any key', "detail - ARRAY['unresolved_sides'] = '{}'::jsonb", "true", /data_job_runs.detail accepted/)
await mutant('the detail CHECK allows a negative count', "~ '^[0-9]{1,9}$'", "~ '^-?[0-9]{1,9}$'", /data_job_runs.detail accepted/)
await mutant('the detail CHECK allows a string value', "jsonb_typeof(detail -> 'unresolved_sides') = 'number' AND ", "", /data_job_runs.detail accepted/)
await mutant('the setter is executable by authenticated', "GRANT EXECUTE ON FUNCTION public.data_job_run_set_detail(bigint, jsonb) TO service_role;", "GRANT EXECUTE ON FUNCTION public.data_job_run_set_detail(bigint, jsonb) TO service_role, authenticated;", /executable by anon, authenticated|authenticated could execute data_job_run_set_detail/)
await mutant('the setter overwrites an existing detail', "WHERE id = p_run_id AND detail IS NULL;", "WHERE id = p_run_id;", /overwrote a detail/)
await mutant('a writer-supplied scored_at survives an INSERT (unscored row)', "    NEW.scored_at := NULL;\n    RETURN NEW;", "    RETURN NEW;", /unscored fixture INSERTED with a writer-supplied scored_at kept it/)
{
  // B1: any non-AD001 failure of the in-file test must reach the public log as step + message + SQLSTATE only, never a DETAIL (a row's uuid)
  const FAKE = 'deadbeef-0000-0000-0000-00000000dead'
  const boom = "RAISE EXCEPTION 'rollback checks' USING ERRCODE = 'AD001';"
  const withBoom = src => { assert.ok(src.includes(boom), 'RED-FIRST ANCHOR NOT FOUND (boom)'); return src.replace(boom, () => `RAISE EXCEPTION 'boom' USING ERRCODE = 'XX777', DETAIL = 'Key (user_id)=(${FAKE}) is not present';`) }
  const full = async src => { const d = await base(); try { await d.exec(src); return 'APPLIED' } catch (e) { return JSON.stringify({ message: e.message, detail: e.detail, hint: e.hint }) } }
  const handler = "    WHEN OTHERS THEN\n"
  assert.ok(orig.includes(handler), 'RED-FIRST ANCHOR NOT FOUND (WHEN OTHERS handler)')
  const stripped = orig.replace(/    WHEN OTHERS THEN\n[\s\S]*?v_step, SQLERRM, SQLSTATE;\n/, () => '')
  assert.ok(stripped !== orig && !stripped.includes('test failed at'), 'RED-FIRST: the handler was not removed')
  const noHandler = await full(withBoom(stripped))
  t('RED: without the WHEN OTHERS handler the fake uuid leaks (in the DETAIL)', noHandler.includes(FAKE), true)
  const withHandler = await full(withBoom(orig))
  t('GREEN: with the handler the error carries step + message + SQLSTATE', /20261275 test failed at \[account deletion\]: boom \(SQLSTATE XX777\)/.test(withHandler), true)
  t('GREEN: and not the uuid anywhere (message, detail, hint)', withHandler.includes(FAKE), false)
}
{
  const name = 'the gate ignores the league (matcher call removed from both halves)'
  const from = "\n                          AND public.ktff_team_follow_matches(t.team_id, t.league_id, f.league_id)"
  assert.ok(orig.split(from).length === 3, `RED-FIRST ANCHOR NOT FOUND (${name}): expected the matcher call twice in ktff_follow_due_at`)
  const d = await base()
  const r = await run(d, orig.split(from).join(''))
  assert.ok(r.ok, 'the gate mutant must still apply (the in-file checks do not cover the gate): ' + r.msg)
  const got = await crossLeague(d)
  const ok = JSON.stringify(got) !== JSON.stringify([false, true, true, false, false, true])
  if (!ok) fail++
  console.log(`  ${ok ? '✓' : '✗'} ${name}: scenario reads ${JSON.stringify(got)} (correct is [false,true,true,false,false,true])`)
}

console.log(fail ? `\n${fail} FAILED` : '\nall passed')
process.exit(fail ? 1 : 0)
