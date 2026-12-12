// 20261283 — Canlı Skor follow: a follower with no push token (supabase/migrations/20261283_ktff_follow_no_token.sql) against the Supabase-shaped
// Postgres of scripts/migration-harness.mjs (PGlite = PostgreSQL 18; prod is older). By hand:  node scripts/test-ktff-follow-no-token-sql.mjs
// KTFF_BEFORE=1 runs the SAME gate scenarios against 20261275 alone (+ a hand-made marker table): the production bug, red.
// Evidence of: the file applies with its own assertions, the gate stops being due after a no-token skip and is due again once the profile gains a
// token while the result is still fresh, per-follower / per-kind scoping, the 24 h and 3-day rules still hold, grants (with positive controls),
// cascade, the run-log CHECKs and the purge. NOT evidence of: pg_cron / Vault / pg_net on the real database (stubs), PG 17 or older renderings.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { freshDb } from './migration-harness.mjs'

const rel = p => fileURLToPath(new URL(p, import.meta.url))
const MIG = rel('../supabase/migrations/')
const read = f => readFileSync(MIG + f, 'utf8')
const nonotify = s => s.replace(/^NOTIFY pgrst.*$/m, '')
const BEFORE = process.env.KTFF_BEFORE === '1'
const U1 = '00000000-0000-0000-0000-0000000000a1'
const U2 = '00000000-0000-0000-0000-0000000000a2'
const U3 = '00000000-0000-0000-0000-0000000000a3'
const TOKEN = 'ExponentPushToken[harness]'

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


// ── 1. build: 20261275, then (unless KTFF_BEFORE) 20261283 ───────────────────
console.log(BEFORE ? '— BEFORE: 20261275 alone, marker table made by hand (the production bug)' : '— apply')
const db = await base()
const r75 = await run(db, nonotify(read('20261275_ktff_follow.sql')))
assert.ok(r75.ok, `20261275 must apply: ${r75.msg}`)
if (BEFORE) {
  await db.exec(`CREATE TABLE public.ktff_follow_no_token (user_id uuid NOT NULL, match_id int NOT NULL, kind text NOT NULL, noted_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (user_id, match_id, kind))`)
} else {
  const applied = await run(db, nonotify(read('20261283_ktff_follow_no_token.sql')))
  t('the migration applies and its own assertions pass', applied.ok ? 'ok' : applied.msg, 'ok')
  assert.ok(applied.ok, 'cannot go on')
  t('printed no user count or id', applied.notices.filter(n => /[0-9a-f]{8}-[0-9a-f]{4}/.test(n)), [])
  t('it printed that the gate body is the old body plus the four fragments', applied.notices.some(n => /equals the 20261275 body: (true|t)$/.test(n)), true)
}

// ── 2. the gate, result branch ───────────────────────────────────────────────
const local = iso => `(timestamp '${iso}' AT TIME ZONE 'Asia/Famagusta')`
const dueAt = async iso => (await db.query(`SELECT public.ktff_follow_due_at(${local(iso)}) AS d`)).rows[0].d
const mark = (u, m, kind) => db.exec(`INSERT INTO public.ktff_follow_no_token (user_id, match_id, kind) VALUES ('${u}', ${m}, '${kind}') ON CONFLICT DO NOTHING`)
const token = (u, v) => db.exec(`UPDATE public.profiles SET push_token = ${v === null ? 'NULL' : `'${v}'`} WHERE id = '${u}'`)
await db.exec(`
  ALTER TABLE public.ktff_fixtures DISABLE TRIGGER set_ktff_scored_at;
  INSERT INTO public.ktff_standings (league_id, team_id, team_tr, team_en) VALUES (1, 1, 'A', 'A'), (1, 2, 'B', 'B');
  INSERT INTO public.ktff_fixtures (match_id, league_id, week, match_local, kickoff_at, home_team_id, away_team_id, home_score, away_score, scored_at)
    VALUES (10, 1, 1, '2026-12-12 15:00', ${local('2026-12-12 15:00')}, 1, 2, '2', '1', ${local('2026-12-12 17:30')});
  INSERT INTO public.ktff_team_follows (user_id, team_id, league_id, created_at) VALUES ('${U1}', 1, 1, ${local('2026-12-12 10:00')});
`)
console.log('— result branch, a team follower with no token')
t('a follower with no token and no marker yet: due 15 min after the score (the sender must try)', await dueAt('2026-12-12 17:45'), true)
await mark(U1, 10, 'result')
t('after the no-token skip is recorded the gate is NOT due (the 15-minute calls stop)', await dueAt('2026-12-12 17:45'), false)
t('... and still not due an hour later', await dueAt('2026-12-12 18:45'), false)
await token(U1, TOKEN)
t('a token appears while the result is still fresh (+23 h): due again', await dueAt('2026-12-13 16:30'), true)
t('the same token, but the score is 25 h old: not due (24 h freshness still holds)', await dueAt('2026-12-13 18:30'), false)
await token(U1, null)
t('the token goes away again: not due', await dueAt('2026-12-12 18:45'), false)
await token(U1, '')
t('an empty-string token is no token (the sender tests truthiness): not due', await dueAt('2026-12-12 18:45'), false)
await token(U1, TOKEN)
await db.exec(`INSERT INTO public.ktff_follow_sends (user_id, match_id, kind, sent_home_score, sent_away_score) VALUES ('${U1}', 10, 'result', '2', '1')`)
t('once the result was sent (ledger row) it is not due, token or not (one push per match per person)', await dueAt('2026-12-12 18:45'), false)
await db.exec(`DELETE FROM public.ktff_follow_sends; DELETE FROM public.ktff_follow_no_token`)
await token(U1, null)

console.log('— scoping: per follower, per kind, per match')
await mark(U1, 10, 'result')
await db.exec(`INSERT INTO public.ktff_team_follows (user_id, team_id, league_id, created_at) VALUES ('${U2}', 2, 1, ${local('2026-12-12 10:00')})`)
await token(U2, TOKEN)
t('another follower WITH a token is still due while the first is marked', await dueAt('2026-12-12 18:45'), true)
await db.exec(`DELETE FROM public.ktff_team_follows WHERE user_id = '${U2}'`)
t('(control) with the second follower gone, only the marked one is left: not due', await dueAt('2026-12-12 18:45'), false)
await db.exec(`DELETE FROM public.ktff_follow_no_token`)
await mark(U1, 10, 'reminder')
t('a REMINDER marker does not block a result', await dueAt('2026-12-12 18:45'), true)
await db.exec(`DELETE FROM public.ktff_follow_no_token`)
await mark(U1, 99, 'result')
t('a marker for ANOTHER match does not block this one', await dueAt('2026-12-12 18:45'), true)
await db.exec(`DELETE FROM public.ktff_follow_no_token`)

console.log('— result branch, a match follower (the bell)')
await db.exec(`DELETE FROM public.ktff_team_follows;
  ALTER TABLE public.ktff_match_follows DISABLE TRIGGER ktff_match_follow_guard;
  INSERT INTO public.ktff_match_follows (user_id, match_id, created_at) VALUES ('${U3}', 10, ${local('2026-12-12 10:00')});`)
t('a bell, no token, no marker: due', await dueAt('2026-12-12 17:45'), true)
await mark(U3, 10, 'result')
t('a bell, no token, marked: not due', await dueAt('2026-12-12 17:45'), false)
await token(U3, TOKEN)
t('a bell, token appeared: due again', await dueAt('2026-12-12 17:45'), true)
await db.exec(`DELETE FROM public.ktff_match_follows; DELETE FROM public.ktff_follow_no_token`)
await token(U3, null)

console.log('— reminder branch')
await db.exec(`INSERT INTO public.ktff_fixtures (match_id, league_id, week, match_local, kickoff_at, home_team_id, away_team_id)
    VALUES (11, 1, 1, '2026-12-14 15:00', ${local('2026-12-14 15:00')}, 1, 2);
  INSERT INTO public.ktff_team_follows (user_id, team_id, league_id, created_at) VALUES ('${U1}', 1, 1, ${local('2026-12-01 10:00')});`)
t('reminder, no token, no marker: due 65 min before', await dueAt('2026-12-14 13:55'), true)
await mark(U1, 11, 'reminder')
t('reminder, no token, marked: not due', await dueAt('2026-12-14 13:55'), false)
await token(U1, TOKEN)
t('reminder, token appeared inside the window: due again', await dueAt('2026-12-14 13:55'), true)
await token(U1, null)
await db.exec(`DELETE FROM public.ktff_follow_no_token; DELETE FROM public.ktff_team_follows; DELETE FROM public.ktff_fixtures WHERE match_id = 11`)

console.log('— the rules that were already there still hold')
await db.exec(`INSERT INTO public.ktff_team_follows (user_id, team_id, league_id, created_at) VALUES ('${U1}', 1, 1, ${local('2026-12-12 10:00')})`)
await token(U1, TOKEN)
t('quiet hours (22:45): not due', await dueAt('2026-12-12 22:45'), false)
await db.exec(`INSERT INTO public.ktff_follow_settings (user_id, push_on) VALUES ('${U1}', false)`)
t('push switch off: not due', await dueAt('2026-12-12 17:45'), false)
await db.exec(`DELETE FROM public.ktff_follow_settings`)
await db.exec(`UPDATE public.ktff_team_follows SET created_at = ${local('2026-12-12 17:45')}`)
t('followed AFTER the score arrived: not due', await dueAt('2026-12-12 18:00'), false)
await db.exec(`UPDATE public.ktff_team_follows SET created_at = ${local('2026-12-12 10:00')}; UPDATE public.ktff_fixtures SET kickoff_at = ${local('2026-12-08 15:00')} WHERE match_id = 10`)
t('kick-off more than 3 days ago: not due', await dueAt('2026-12-12 17:45'), false)
await db.exec(`UPDATE public.ktff_fixtures SET kickoff_at = ${local('2026-12-12 15:00')} WHERE match_id = 10; DELETE FROM public.ktff_team_follows`)
await token(U1, null)

if (!BEFORE) {
  // ── 3. grants, with positive controls ──────────────────────────────────────
  console.log('— who can touch what')
  const ins = `INSERT INTO public.ktff_follow_no_token (user_id, match_id, kind) VALUES ('${U1}', 50, 'result')`
  t('POSITIVE CONTROL: service_role can insert a marker', (await q(db, 'service_role', '', ins)).ok, true)
  t('POSITIVE CONTROL: service_role can read it', (await q(db, 'service_role', '', 'SELECT count(*)::int AS n FROM public.ktff_follow_no_token')).rows?.[0]?.n, 1)
  for (const [role, c] of [['authenticated', claims(U1)], ['authenticated', claims(U1, true)], ['anon', '']]) {
    const lab = role === 'authenticated' ? (c.includes('"is_anonymous":true') ? 'a guest' : 'a signed-in person') : 'anon'
    t(`${lab} cannot read the marker table`, (await q(db, role, c, 'SELECT * FROM public.ktff_follow_no_token')).code, '42501')
    t(`${lab} cannot insert a marker`, (await q(db, role, c, ins.replace("50, 'result'", "51, 'result'"))).code, '42501')
    t(`${lab} cannot call the helper`, (await q(db, role, c, `SELECT public.ktff_follow_skipped_no_token('${U1}', 50, 'result')`)).code, '42501')
    t(`${lab} cannot call the gate`, (await q(db, role, c, 'SELECT public.ktff_follow_due()')).code, '42501')
  }
  t('POSITIVE CONTROL: service_role can call the helper (marker + no token = true)', (await q(db, 'service_role', '', `SELECT public.ktff_follow_skipped_no_token('${U1}', 50, 'result') AS b`)).rows?.[0]?.b, true)
  t('POSITIVE CONTROL: service_role can call the gate', (await q(db, 'service_role', '', 'SELECT public.ktff_follow_due() AS b')).ok, true)
  t('the marker table: RLS on, zero policies', (await db.query(`SELECT c.relrowsecurity AS rls, (SELECT count(*)::int FROM pg_policies p WHERE p.tablename = 'ktff_follow_no_token') AS pol FROM pg_class c WHERE c.relname = 'ktff_follow_no_token'`)).rows[0], { rls: true, pol: 0 })
  t('a bad kind is refused by the CHECK', (await run(db, `INSERT INTO public.ktff_follow_no_token (user_id, match_id, kind) VALUES ('${U1}', 52, 'tr')`)).ok, false)
  await db.exec(`DELETE FROM auth.users WHERE id = '${U1}'`)
  t('deleting the account removes its markers (cascade)', (await db.query('SELECT count(*)::int AS n FROM public.ktff_follow_no_token')).rows[0].n, 0)

  // ── 4. the run log ─────────────────────────────────────────────────────────
  console.log('— run log')
  t('outcome no_token with a count is accepted', (await run(db, `INSERT INTO public.ktff_follow_runs (outcome, no_token) VALUES ('no_token', 3)`)).ok, true)
  t('a negative no_token is refused', (await run(db, `INSERT INTO public.ktff_follow_runs (outcome, no_token) VALUES ('sent', -1)`)).ok, false)
  t('an unknown outcome is still refused', (await run(db, `INSERT INTO public.ktff_follow_runs (outcome) VALUES ('nope')`)).ok, false)
  t('no_token defaults to 0', (await db.query(`INSERT INTO public.ktff_follow_runs (outcome) VALUES ('sent') RETURNING no_token`)).rows[0].no_token, 0)
  t('the 12 old outcomes are all still accepted', (await Promise.all(['running', 'sent', 'partial', 'push_failed', 'nothing_due', 'quiet_hours', 'paused', 'testers_sent', 'fixtures_query_failed', 'follows_query_failed', 'profiles_query_failed', 'claim_failed']
    .map(async o => (await run(db, `INSERT INTO public.ktff_follow_runs (outcome) VALUES ('${o}')`)).ok))).every(Boolean), true)

  // ── 5. the purge ───────────────────────────────────────────────────────────
  console.log('— purge')
  await db.exec(`INSERT INTO auth.users (id) VALUES ('${U1}') ON CONFLICT DO NOTHING; INSERT INTO public.profiles (id) VALUES ('${U1}') ON CONFLICT DO NOTHING;
    INSERT INTO public.ktff_follow_no_token (user_id, match_id, kind, noted_at) VALUES ('${U1}', 60, 'result', now() - interval '31 days'), ('${U1}', 61, 'result', now() - interval '2 days')`)
  await db.exec((await db.query(`SELECT command FROM cron.job WHERE jobname = 'purge-ktff-follows'`)).rows[0].command)
  t('the purge keeps a 2-day-old marker and removes a 31-day-old one', (await db.query('SELECT match_id FROM public.ktff_follow_no_token ORDER BY 1')).rows.map(r => r.match_id), [61])

  // ── 6. red-first: the migration refuses what it should ─────────────────────
  console.log('— the migration refuses (nothing applied)')
  const orig = nonotify(read('20261283_ktff_follow_no_token.sql'))
  const fresh = async () => { const d = await base(); const r = await run(d, nonotify(read('20261275_ktff_follow.sql'))); assert.ok(r.ok); return d }
  const refuse = async (name, mut, re) => {
    const d = await fresh()
    const src = mut(orig)
    assert.ok(src !== orig, `RED-FIRST ANCHOR NOT FOUND (${name})`)
    const r = await run(d, src)
    const ok = !r.ok && re.test(r.msg)
    if (!ok) fail++
    console.log(`  ${ok ? '✓' : '✗'} ${name}: ${r.ok ? 'APPLIED' : r.msg}`)
  }
  await refuse('a drifted gate body is refused', s => s.replace('v_old   constant text := $old$\n  SELECT coalesce(', 'v_old   constant text := $old$\n  SELECT  coalesce('), /not the 20261275 body/)
  await refuse('a dropped fragment is refused by the assertions', s => s.replace("AND NOT public.ktff_follow_skipped_no_token(t.user_id, f.match_id, 'result')\n                          AND NOT EXISTS (SELECT 1 FROM public.ktff_follow_sends s WHERE s.user_id = t.user_id", "\n                          AND NOT EXISTS (SELECT 1 FROM public.ktff_follow_sends s WHERE s.user_id = t.user_id"), /fragment|four fragments/)
  await refuse('a policy on the marker table is refused', s => s.replace("-- ─── 2. The run log", "CREATE POLICY ktff_follow_no_token_all ON public.ktff_follow_no_token FOR SELECT TO authenticated USING (true);\n-- ─── 2. The run log"), /no policy|anon, authenticated or PUBLIC holds/)
  await refuse('authenticated holding SELECT on the marker table is refused', s => s.replace("GRANT SELECT, INSERT, UPDATE, DELETE ON public.ktff_follow_no_token TO service_role;", "GRANT SELECT, INSERT, UPDATE, DELETE ON public.ktff_follow_no_token TO service_role; GRANT SELECT ON public.ktff_follow_no_token TO authenticated;"), /holds a privilege/)
  await refuse('a helper executable by authenticated is refused', s => s.replace("TO service_role;\n\n-- ─── 4.", "TO service_role, authenticated;\n\n-- ─── 4."), /grants are wrong/)
  await refuse('a non-cascading foreign key is refused', s => s.replace("REFERENCES auth.users (id) ON DELETE CASCADE,\n  CONSTRAINT ktff_follow_no_token_kind_check", "REFERENCES auth.users (id),\n  CONSTRAINT ktff_follow_no_token_kind_check"), /cascading foreign key/)
  await refuse('an outcome CHECK without no_token is refused', s => s.replace("'claim_failed', 'no_token'));", "'claim_failed'));"), /does not carry no_token/)
  await refuse('a purge job without the new delete is refused', s => s.replace("  DELETE FROM public.ktff_follow_no_token WHERE noted_at < now() - interval '30 days';\n$job$", "$job$"), /four deletes/)
  const twice = await run(db, orig)
  t('applying it a second time refuses (already applied)', !twice.ok && /already exists/.test(twice.msg), true)
}

console.log(fail ? `\n${fail} FAILED` : '\nall passed')
process.exit(fail ? 1 : 0)
