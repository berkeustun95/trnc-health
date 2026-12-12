// 20261283 — Canlı Skor follow: a follower with no push token (supabase/migrations/20261283_ktff_follow_no_token.sql) against the Supabase-shaped
// Postgres of scripts/migration-harness.mjs (PGlite = PostgreSQL 18; prod is older). By hand:  node scripts/test-ktff-follow-no-token-sql.mjs
// KTFF_BEFORE=1 runs the SAME gate scenarios against 20261275 alone (+ a hand-made marker table): the production bug, red.
// Evidence of: the file applies with its own assertions, the gate stops being due after a no-token skip and is due again once the profile gains a
// token while the result is still fresh, per-follower / per-kind scoping, the 24 h and 3-day rules still hold, grants (with positive controls),
// cascade, the run-log CHECKs and the purge. NOT evidence of: pg_cron / Vault / pg_net on the real database (stubs), PG 17 or older renderings.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { readdirSync } from 'node:fs'
import { freshDb } from './migration-harness.mjs'

const rel = p => fileURLToPath(new URL(p, import.meta.url))
const MIG = rel('../supabase/migrations/')
const FILES = readdirSync(MIG)
// KTFF_OLD_83=<path> runs every scenario against that copy of 20261283 instead (the red run on the old code).
const NEW83 = process.env.KTFF_OLD_83 || (MIG + '20261283_ktff_follow_no_token.sql')
const read = f => readFileSync(f === '20261283_ktff_follow_no_token.sql' ? NEW83 : MIG + f, 'utf8')
const nonotify = s => s.replace(/^NOTIFY pgrst.*$/m, '')
const BEFORE = process.env.KTFF_BEFORE === '1'
const U1 = '00000000-0000-0000-0000-0000000000b1'
const U2 = '00000000-0000-0000-0000-0000000000b2'
const U3 = '00000000-0000-0000-0000-0000000000b3'
const TOKEN = 'ExponentPushToken[harness-token-1]'
const TOKEN2 = 'ExponentPushToken[harness-token-2]'

let fail = 0
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  ${ok ? '✓' : '✗'} ${name}: ${JSON.stringify(got)}${ok ? '' : `  WANT ${JSON.stringify(want)}`}`)
}

const PRE = ['20261205_data_jobs.sql', '20261210_data_jobs_switches.sql', '20261211_data_jobs_watchdog.sql', '20261218_admin_alerts_english.sql',
  '20261228_live_scores_ktff.sql', '20261250_daily_health_checks.sql', '20261253_daily_health_item_names.sql', '20261273_ktff_freshness.sql']
const grab = (file, start, ends) => {
  const s = read(file)
  const i = s.indexOf(start)
  assert.ok(i >= 0, `${file}: ${start} not found`)
  const hits = ends.map(e => [s.indexOf(e, i + start.length), e]).filter(([j]) => j >= 0).sort((a, b) => a[0] - b[0])
  assert.ok(hits.length, `${file}: end of ${start} not found`)
  return s.slice(i, hits[0][0] + hits[0][1].length)
}
const cap = FILES.find(f => f.startsWith('20260718_capture_3_functions'))
const DUTY = FILES.find(f => f.startsWith('20261103_duty_push_famagusta'))
const WEEK = FILES.find(f => f.startsWith('20261177_weekend_digest_schedule'))
const R1 = '20261205_data_jobs.sql'
const F196 = '20261196_marketplace_photo_review_reminder.sql'
const EV = '20261261_event_going.sql'

const r1src = read(R1)
const r1from = r1src.indexOf('INSERT INTO public.data_jobs (key')
const r1block = r1src.slice(r1from, r1src.indexOf("('purge-data-job-runs',", r1from) + 200)
const cronNames = [...new Set([...r1block.matchAll(/ARRAY\[([^\]]*)\]/g)].flatMap(m => [...m[1].matchAll(/'([a-z0-9-]+)'/g)].map(x => x[1])))]
  .filter(n => !['x', 'zz-probe-no-such-cron-job'].includes(n))
const ADMIN = '00000000-0000-0000-0000-0000000000a1'
const ADMIN2 = '00000000-0000-0000-0000-0000000000a2'
const CUST = '00000000-0000-0000-0000-0000000000c1'

// 20261262's two jobs, copied from the file's own cron.schedule lines at run time (schedule text only; the command is a stub)
const evCron = read('20261262_event_reminders_cron.sql')
const evSched = n => { const m = new RegExp(`cron\\.schedule\\('${n}', '([^']+)'`).exec(evCron); assert.ok(m, `${n} schedule not found in 20261262`); return m[1] }

const SEED = `
CREATE SCHEMA cron;
CREATE TABLE cron.job (jobid serial PRIMARY KEY, jobname text UNIQUE, schedule text, command text, username text DEFAULT 'postgres', active boolean DEFAULT true);
CREATE TABLE cron.job_run_details (runid serial PRIMARY KEY, jobid int, status text, start_time timestamptz, end_time timestamptz, return_message text);
CREATE FUNCTION cron.schedule(n text, s text, c text) RETURNS bigint LANGUAGE sql AS $$ INSERT INTO cron.job (jobname, schedule, command) VALUES (n, s, c) ON CONFLICT (jobname) DO UPDATE SET schedule = excluded.schedule, command = excluded.command RETURNING jobid::bigint $$;
CREATE FUNCTION cron.unschedule(n text) RETURNS boolean LANGUAGE sql AS $$ DELETE FROM cron.job WHERE jobname = n RETURNING true $$;
CREATE TABLE public.eatery_partners (slug text PRIMARY KEY, name text NOT NULL, is_active boolean NOT NULL DEFAULT false);
CREATE SCHEMA vault;
CREATE TABLE vault.secrets (id serial PRIMARY KEY, name text UNIQUE, secret text);
CREATE VIEW vault.decrypted_secrets AS SELECT id, name, secret AS decrypted_secret FROM vault.secrets;
INSERT INTO vault.secrets (name, secret) VALUES ('novest_sync_key', 'test-not-a-real-key');
CREATE SCHEMA net;
CREATE TABLE net.calls (id bigserial PRIMARY KEY, url text, body jsonb);
CREATE FUNCTION net.http_post(url text, body jsonb DEFAULT '{}', headers jsonb DEFAULT '{}', timeout_milliseconds int DEFAULT 5000) RETURNS bigint LANGUAGE sql AS $$ INSERT INTO net.calls (url, body) VALUES (url, body) RETURNING id $$;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claims', true), '')::jsonb $$;
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION auth.jwt() TO anon, authenticated, service_role;
ALTER TABLE auth.users ADD COLUMN is_anonymous boolean NOT NULL DEFAULT false;
CREATE TABLE public.profiles (id uuid PRIMARY KEY REFERENCES auth.users ON DELETE CASCADE, role text NOT NULL DEFAULT 'customer', push_token text);
CREATE TABLE public.facilities (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), provider_id uuid);
CREATE FUNCTION public.delete_own_account() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth AS $$ BEGIN DELETE FROM public.profiles WHERE id = auth.uid(); DELETE FROM auth.users WHERE id = auth.uid(); END $$;
CREATE TABLE public.notifications (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES public.profiles ON DELETE CASCADE,
  title text, body text, type text, created_at timestamptz DEFAULT now(),
  CONSTRAINT notifications_type_check CHECK (type IS NULL OR type IN ('admin_alert', 'other')));
CREATE TABLE public.push_log (id bigserial PRIMARY KEY, user_id uuid REFERENCES public.profiles ON DELETE CASCADE, kind text NOT NULL, request_id bigint, sent_at timestamptz DEFAULT now());
CREATE TABLE public.duty_push_runs (id bigserial PRIMARY KEY, started_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz, outcome text NOT NULL);
CREATE TABLE public.weekend_digest_runs (id bigserial PRIMARY KEY, started_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz, outcome text NOT NULL, mode text NOT NULL DEFAULT 'all');
${grab(cap, 'CREATE OR REPLACE FUNCTION public.is_admin()', ['$function$;'])}
${grab(cap, 'CREATE OR REPLACE FUNCTION public.is_anonymous_session()', ['$function$;'])}
${grab(DUTY, '\nCREATE OR REPLACE FUNCTION public.duty_thursday_closing_local()\n', ['$$;'])}
${grab(DUTY, 'CREATE OR REPLACE FUNCTION public.duty_push_due(', ['$$;'])}
${grab(WEEK, 'CREATE OR REPLACE FUNCTION public.weekend_digest_due(', ['$fn$;'])}
REVOKE ALL ON FUNCTION public.duty_push_due(timestamptz), public.weekend_digest_due(timestamptz) FROM PUBLIC, anon, authenticated;
CREATE TABLE public.marketplace_photo_reminder_state (id boolean NOT NULL DEFAULT true PRIMARY KEY, last_sent_at timestamptz);
${grab(F196, 'CREATE OR REPLACE FUNCTION public.marketplace_photo_review_reminder()', ['$function$;'])}
REVOKE ALL ON FUNCTION public.marketplace_photo_review_reminder() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.marketplace_photo_review_reminder() TO service_role;
-- the real event_reminder_runs of 20261261 (CREATE TABLE text cut out of the file), with its RLS / grants
${grab(EV, 'CREATE TABLE IF NOT EXISTS public.event_reminder_runs (', ['\n);'])}
ALTER TABLE public.event_reminder_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.event_reminder_runs FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.event_reminder_runs TO service_role;
INSERT INTO auth.users (id) VALUES ('${ADMIN}'), ('${ADMIN2}'), ('${CUST}');
INSERT INTO public.profiles (id, role, push_token) VALUES ('${ADMIN}', 'admin', 'ExponentPushToken[aaa]'), ('${ADMIN2}', 'admin', NULL), ('${CUST}', 'customer', 'ExponentPushToken[ccc]');
INSERT INTO cron.job (jobname, schedule, command) SELECT n, '0 3 * * *', 'SELECT 1' FROM unnest(ARRAY[${cronNames.map(n => `'${n}'`).join(',')}]) n WHERE n NOT IN ('purge-data-job-runs');
UPDATE cron.job SET active = false, schedule = CASE jobname WHEN 'live-scores-basketball-poll' THEN '* * * * *' WHEN 'live-scores-f1-poll' THEN '* * * * *' WHEN 'live-scores-football-poll' THEN '* * * * *'
  WHEN 'live-scores-basketball-daily' THEN '0 3 * * *' WHEN 'live-scores-f1-daily' THEN '2 3 * * *' ELSE '4 3 * * *' END WHERE jobname LIKE 'live-scores-%';
UPDATE cron.job SET schedule = '0,30 * * * *', command = 'SELECT net.http_post() WHERE public.duty_push_due();' WHERE jobname = 'duty-push';
UPDATE cron.job SET schedule = '0,30 * * * 5,6', command = 'SELECT net.http_post() WHERE public.weekend_digest_due();' WHERE jobname = 'weekend-digest';
INSERT INTO public.weekend_digest_runs (started_at, finished_at, outcome, mode) VALUES ('2026-11-13 15:00+00', '2026-11-13 15:00:05+00', 'sent', 'all');
`

const run = async (db, sql) => {
  const notices = []
  try { await db.exec(sql, { onNotice: n => notices.push(n.message) }); return { ok: true, notices } }
  catch (e) { return { ok: false, notices, msg: String(e.message || e).split('\n')[0] } }
}
const base = async () => {
  const db = await freshDb(SEED)
  for (const f of PRE) { const r = await run(db, nonotify(read(f))); assert.ok(r.ok, `${f}: ${r.msg}`) }
  await db.exec(`INSERT INTO cron.job (jobname, schedule, command) VALUES ('event-reminders', '${evSched('event-reminders')}', 'SELECT 1'), ('purge-event-going', '${evSched('purge-event-going')}', 'SELECT 1');`)
  const r76 = await run(db, nonotify(read('20261276_event_jobs_data_jobs.sql'))); assert.ok(r76.ok, `20261276: ${r76.msg}`)
  await db.exec(`INSERT INTO auth.users (id) VALUES ('${U1}'), ('${U2}'), ('${U3}'); INSERT INTO public.profiles (id) VALUES ('${U1}'), ('${U2}'), ('${U3}');
    INSERT INTO public.ktff_leagues (league_id) VALUES (1);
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
  -- the guard stamps created_at := now(): with it on, a follow "made at 10:00" is made at the wall-clock time the test runs, which after 17:30 reads "followed AFTER the score" (the checks failed only in the evening)
  ALTER TABLE public.ktff_team_follows DISABLE TRIGGER ktff_team_follow_guard;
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

  // ── 3b. the match-only token (C): ktff_follow_settings.push_token / push_lang ──────────────────────────────
  console.log('— match-only token: the gate')
  const V1 = '00000000-0000-0000-0000-0000000000d1', V2 = '00000000-0000-0000-0000-0000000000d2'
  await db.exec(`INSERT INTO auth.users (id, is_anonymous) VALUES ('${V1}', false), ('${V2}', true); INSERT INTO public.profiles (id) VALUES ('${V1}'), ('${V2}');
    DELETE FROM public.ktff_team_follows; DELETE FROM public.ktff_follow_no_token; DELETE FROM public.ktff_follow_settings; DELETE FROM public.ktff_follow_sends;
    UPDATE public.ktff_fixtures SET kickoff_at = ${local('2026-12-12 15:00')}, scored_at = ${local('2026-12-12 17:30')}, home_score = '2', away_score = '1' WHERE match_id = 10;
    INSERT INTO public.ktff_team_follows (user_id, team_id, league_id, created_at) VALUES ('${V1}', 1, 1, ${local('2026-12-12 10:00')});`)
  await mark(V1, 10, 'result')
  t('a follower with no token anywhere and a marker: not due', await dueAt('2026-12-12 17:45'), false)
  await db.exec(`INSERT INTO public.ktff_follow_settings (user_id, push_token, push_lang) VALUES ('${V1}', '${TOKEN}', 'Turkish')`)
  t('the SAME follower with ONLY a follow-settings token: due again (reachable)', await dueAt('2026-12-12 17:45'), true)
  await db.exec(`UPDATE public.ktff_follow_settings SET push_on = false WHERE user_id = '${V1}'`)
  t('push_on = false stops it even with a settings token', await dueAt('2026-12-12 17:45'), false)
  await db.exec(`UPDATE public.ktff_follow_settings SET push_on = true WHERE user_id = '${V1}'`)
  t('(control) switched back on: due', await dueAt('2026-12-12 17:45'), true)
  await db.exec(`DELETE FROM public.ktff_team_follows WHERE user_id = '${V1}'`)
  t('unfollowing everything stops it even with a settings token', await dueAt('2026-12-12 17:45'), false)
  await db.exec(`INSERT INTO public.ktff_team_follows (user_id, team_id, league_id, created_at) VALUES ('${V1}', 1, 1, ${local('2026-12-12 10:00')})`)
  await db.exec(`UPDATE public.ktff_follow_settings SET push_token = NULL WHERE user_id = '${V1}'`)
  t('the settings token cleared again: not due (a marker + no token anywhere)', await dueAt('2026-12-12 17:45'), false)

  console.log('— match-only token: who can read or write it')
  const claimOf = { v1: claims(V1), v2: claims(V2, true) }
  await db.exec(`UPDATE public.ktff_follow_settings SET push_token = '${TOKEN}' WHERE user_id = '${V1}'; INSERT INTO public.ktff_follow_settings (user_id, push_token, push_lang) VALUES ('${V2}', '${TOKEN2}', 'Greek')`)
  const tokOf = async u => (await db.query(`SELECT push_token FROM public.ktff_follow_settings WHERE user_id = '${u}'`)).rows[0]?.push_token ?? null
  for (const [lab, me, other, c] of [['a signed-in person', V1, V2, claimOf.v1], ['a guest', V2, V1, claimOf.v2]]) {
    const mine = await q(db, 'authenticated', c, `SELECT push_token FROM public.ktff_follow_settings WHERE user_id = '${me}'`)
    t(`POSITIVE CONTROL: ${lab} reads their own token`, mine.rows?.length, 1)
    const theirs = await q(db, 'authenticated', c, `SELECT push_token FROM public.ktff_follow_settings WHERE user_id = '${other}'`)
    t(`${lab} cannot read another person's token (0 rows, not an error)`, [theirs.ok, theirs.rows?.length], [true, 0])
    t(`${lab} cannot read it by scanning the table either`, (await q(db, 'authenticated', c, `SELECT count(*)::int AS n FROM public.ktff_follow_settings WHERE push_token IS NOT NULL`)).rows?.[0]?.n, 1)
    const own = await q(db, 'authenticated', c, `INSERT INTO public.ktff_follow_settings (user_id, push_token, push_lang) VALUES ('${me}', '${me === V1 ? TOKEN2 : TOKEN}', 'English')
      ON CONFLICT (user_id) DO UPDATE SET push_token = excluded.push_token, push_lang = excluded.push_lang`)
    t(`POSITIVE CONTROL: ${lab} can upsert {user_id, push_token, push_lang} on their own row`, own.ok, true)
    t(`${lab} cannot insert a row for someone else`, (await q(db, 'authenticated', c, `INSERT INTO public.ktff_follow_settings (user_id, push_token) VALUES ('${other}', '${TOKEN}') ON CONFLICT (user_id) DO NOTHING`)).code, '42501')
    const upd = await q(db, 'authenticated', c, `UPDATE public.ktff_follow_settings SET push_token = NULL WHERE user_id = '${other}'`)
    t(`${lab} cannot change someone else's token (0 rows touched)`, [upd.ok, upd.n], [true, 0])
    t(`${lab} cannot delete a row`, (await q(db, 'authenticated', c, `DELETE FROM public.ktff_follow_settings WHERE user_id = '${me}'`)).code, '42501')
  }
  t('their own writes landed (read as the owner)', [await tokOf(V1), await tokOf(V2)], [TOKEN2, TOKEN])
  t('anon cannot read the token table', (await q(db, 'anon', '', 'SELECT push_token FROM public.ktff_follow_settings')).code, '42501')
  t('anon cannot write a token', (await q(db, 'anon', '', `INSERT INTO public.ktff_follow_settings (user_id, push_token) VALUES ('${V1}', '${TOKEN}') ON CONFLICT (user_id) DO NOTHING`)).code, '42501')
  t('POSITIVE CONTROL: service_role (the sender) reads both tokens', (await q(db, 'service_role', '', 'SELECT count(*)::int AS n FROM public.ktff_follow_settings WHERE push_token IS NOT NULL')).rows?.[0]?.n, 2)

  console.log('— match-only token: the column rules')
  const bad = async v => (await run(db, `UPDATE public.ktff_follow_settings SET push_token = ${v} WHERE user_id = '${V1}'`)).ok
  t('an Exponent token is accepted, an Expo token too', [await bad(`'ExponentPushToken[abcdefghij]'`), await bad(`'ExpoPushToken[abcdefghij]'`)], [true, true])
  t('a short token, a wrong prefix, an empty string, a long one are refused', [await bad(`'ExponentPushToken[abc]'`), await bad(`'FcmToken[abcdefghij]'`), await bad(`''`), await bad(`'ExponentPushToken[${'a'.repeat(65)}]'`)], [false, false, false, false])
  t('NULL is accepted (clearing)', await bad('NULL'), true)
  const lang = async v => (await run(db, `UPDATE public.ktff_follow_settings SET push_lang = ${v} WHERE user_id = '${V1}'`)).ok
  const NINE = ['English', 'Turkish', 'Arabic', 'Russian', 'Greek', 'French', 'Spanish', 'German', 'Persian']
  const acc = []; for (const n of NINE) acc.push(await lang(`'${n}'`))
  t('all nine full English language names are accepted', acc, NINE.map(() => true))
  t("'tr', 'en', 'turkish' and '' are refused", [await lang(`'tr'`), await lang(`'en'`), await lang(`'turkish'`), await lang(`''`)], [false, false, false, false])
  t('push_lang NULL is accepted', await lang('NULL'), true)
  await db.exec(`UPDATE public.ktff_follow_settings SET push_token = '${TOKEN}' WHERE user_id = '${V1}'`)

  console.log('— match-only token: deleting the account removes it')
  await db.exec(`DELETE FROM auth.users WHERE id = '${V2}'`)
  t('a deleted guest takes its settings row and token along (cascade)', (await db.query(`SELECT count(*)::int AS n FROM public.ktff_follow_settings WHERE user_id = '${V2}'`)).rows[0].n, 0)
  t('(control) the other person keeps theirs', await tokOf(V1), TOKEN)
  await db.exec(`DELETE FROM auth.users WHERE id = '${V1}'`)
  t('a deleted signed-in account too', (await db.query(`SELECT count(*)::int AS n FROM public.ktff_follow_settings WHERE push_token IS NOT NULL`)).rows[0].n, 0)

  console.log('— the other senders never reach the match-only token')
  // send-duty-notification, send-weekend-digest, send-event-reminders and admin-push read public.profiles (id, push_token, preferred_language)
  // and send only to rows whose profiles.push_token is set (their index.ts, checked as text in token_scope_test.ts). The same predicate, here:
  const W1 = '00000000-0000-0000-0000-0000000000d3', W2 = '00000000-0000-0000-0000-0000000000d4'
  await db.exec(`INSERT INTO auth.users (id) VALUES ('${W1}'), ('${W2}'); INSERT INTO public.profiles (id, push_token) VALUES ('${W1}', NULL), ('${W2}', '${TOKEN2}');
    INSERT INTO public.ktff_follow_settings (user_id, push_token) VALUES ('${W1}', '${TOKEN}')`)
  const recip = async () => (await db.query(`SELECT id FROM public.profiles WHERE id IN ('${W1}', '${W2}') AND push_token IS NOT NULL AND push_token <> '' ORDER BY id`)).rows.map(r => r.id)
  t('a profile with a null push_token but a follow-settings token is NOT a recipient; the profile with a token is (control)', await recip(), [W2])
  t('(control) the settings token really exists for the first one', await tokOf(W1), TOKEN)

  // ── 3c. Data jobs: an amber warning grade (B) ───────────────────────────────
  console.log('— Data jobs: warning is amber and silent, failed still alerts')
  const JOB = 'ktff-follow-push'
  const ov = async () => (await db.query(`SELECT e->>'state' s, (e->>'attention')::boolean a, e->'last_run'->>'outcome' o, e->'last_run'->>'error_class' c, e->'last_run'->'detail'->>'no_token' n
    FROM jsonb_array_elements(public.data_jobs_overview(now())) e WHERE e->>'key' = '${JOB}'`)).rows[0]
  await db.exec(`DELETE FROM public.data_job_runs WHERE job_key = '${JOB}'; UPDATE public.data_jobs SET records_expected_from = now() - interval '30 days' WHERE true`)
  const rec = (outcome, cls) => q(db, 'service_role', '', `SELECT public.record_data_job_run('${JOB}', '${outcome}', ${cls ? `'${cls}'` : 'NULL'}, NULL, 'edge', now() - interval '1 minute') AS id`)
  const ok0 = await rec('ok', null)
  t('POSITIVE CONTROL: service_role can record an ok run', ok0.ok, true)
  t('an ok run reads ok', (await ov()).s, 'ok')
  const w = await rec('warning', 'no_token')
  t('service_role can record a warning run', w.ok, true)
  const det = await q(db, 'service_role', '', `SELECT public.data_job_run_set_detail(${w.rows?.[0]?.id}, '{"no_token": 3}'::jsonb) AS ok`)
  t('and set its count', det.rows?.[0]?.ok, true)
  t('a no_token warning run is shown as state warning, not in the attention set, with its class and count', await ov(), { s: 'warning', a: false, o: 'warning', c: 'no_token', n: '3' })
  t('a bad detail key is still refused', (await q(db, 'service_role', '', `UPDATE public.data_job_runs SET detail = '{"names": 1}'::jsonb WHERE id = ${w.rows?.[0]?.id}`)).code, '23514')
  t('anon, authenticated cannot record a run', [(await q(db, 'anon', '', `SELECT public.record_data_job_run('${JOB}', 'warning')`)).code, (await q(db, 'authenticated', claims(U1), `SELECT public.record_data_job_run('${JOB}', 'warning')`)).code], ['42501', '42501'])
  t('an unknown outcome is refused by the function (BAD_OUTCOME)', (await rec('amber', null)).msg?.includes('BAD_OUTCOME'), true)

  const watch = async (at, reset = true) => {
    if (reset) await db.exec(`UPDATE public.data_jobs SET records_expected_from = now() WHERE key <> '${JOB}'; DELETE FROM public.notifications; DELETE FROM public.push_log; DELETE FROM net.calls; DELETE FROM public.data_jobs_alert_state`)
    else await db.exec(`DELETE FROM public.notifications; DELETE FROM net.calls`)
    const r = await run(db, `SELECT public.data_jobs_watchdog(${at})`)
    if (!r.ok) return { err: r.msg }
    const rows = (await db.query(`SELECT body FROM public.notifications WHERE type = 'admin_alert'`)).rows
    return [...new Set(rows.flatMap(x => String(x.body).split('\n')))].filter(l => l.startsWith(JOB))
  }
  t('WATCHDOG: a warning run announces nothing (first sight: not "entered attention")', await watch('now()'), [])
  t('WATCHDOG: still nothing 25 h later (no daily nag for amber)', await watch(`now() + interval '25 hours'`, false), [])
  t('WATCHDOG: and 3 days later', await watch(`now() + interval '3 days'`, false), [])
  await rec('failed', 'push_failed')
  t('POSITIVE CONTROL, WATCHDOG: a failed run alerts "ktff-follow-push: failed"', await watch('now()'), [`${JOB}: failed`])
  t('failed is red: state failed, in the attention set', (await ov()).a, true)
  t('WATCHDOG: the failed job nags again after 24 h', await watch(`now() + interval '25 hours'`, false), [`${JOB}: still failed`])
  const w2 = await rec('warning', 'no_token')
  t('a warning run after the failure turns the state amber again and out of the attention set', [(await ov()).s, (await ov()).a], ['warning', false])
  await rec('ok', null)
  t('the next ok run reads ok', (await ov()).s, 'ok')
  // stale wins over warning: a job with an expected interval whose last run was a warning long ago is overdue, not "amber"
  await db.exec(`DELETE FROM public.data_job_runs WHERE job_key = '${JOB}'; UPDATE public.data_jobs SET expected_every = interval '1 hour' WHERE key = '${JOB}'`)
  const runAt = (outcome, cls, agoMin) => db.exec(`INSERT INTO public.data_job_runs (job_key, started_at, finished_at, outcome, error_class, source) VALUES ('${JOB}', now() - interval '${agoMin} minutes', now() - interval '${agoMin} minutes', '${outcome}', ${cls ? `'${cls}'` : 'NULL'}, 'edge')`)
  await runAt('warning', 'no_token', 300)
  t('STALE WINS: the last run was a warning 5 hours ago on a job due every hour: state stale, attention true', await ov().then(r => [r.s, r.a]), ['stale', true])
  await db.exec(`DELETE FROM public.data_job_runs WHERE job_key = '${JOB}'`)
  await runAt('ok', null, 10); await runAt('warning', 'no_token', 5)
  t('(control) a warning 5 minutes ago after an ok 10 minutes ago on the same job: state warning, attention false', await ov().then(r => [r.s, r.a]), ['warning', false])
  await db.exec(`DELETE FROM public.data_job_runs WHERE job_key = '${JOB}'`)
  await runAt('ok', null, 10); await runAt('failed', 'push_failed', 5)
  t('FAILED stays above both: a failed run 5 minutes ago reads failed', await ov().then(r => [r.s, r.a]), ['failed', true])
  await db.exec(`DELETE FROM public.data_job_runs WHERE job_key = '${JOB}'; UPDATE public.data_jobs SET expected_every = NULL WHERE key = '${JOB}'`)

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

  // ── 5b. verify_schema.sql: the 1283 tokens and registrations, run against the applied database ──
  console.log('— verify_schema.sql: the 1283 tokens, run against the applied database')
  const vs = readFileSync(rel('../supabase/verify_schema.sql'), 'utf8')
  const a1 = vs.indexOf('    -- 1283-BEGIN'), b1 = vs.indexOf('    -- 1283-END')
  assert.ok(a1 > 0 && b1 > a1, '1283 token block not found')
  const tokens = async d => (await d.query(`SELECT * FROM (SELECT ''::text AS m, ''::text AS o, true AS ok WHERE false ${vs.slice(a1, b1)}) t`)).rows
  const tk = await tokens(db)
  t('the 1283 H tokens: count, then all true', [tk.length, tk.every(r => r.ok === true)], [4, true])
  {
    const regs = [...vs.matchAll(/\('20261283_ktff_follow_no_token','([a-z_]+)'(?:,'([a-z_]+)')?\)/g)].map(m => [m[1], m[2]])
    const exists = async ([x, col]) => {
      if (col) return (await db.query(`SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.${x}') AND attname = '${col}' AND attnum > 0 AND NOT attisdropped`)).rows.length === 1
      return (await db.query(`SELECT (to_regclass('public.${x}') IS NOT NULL) OR EXISTS (SELECT 1 FROM pg_proc WHERE proname = '${x}' AND pronamespace = 'public'::regnamespace)
        OR EXISTS (SELECT 1 FROM pg_constraint WHERE conname = '${x}') OR EXISTS (SELECT 1 FROM pg_class WHERE relname = '${x}' AND relkind = 'i') AS e`)).rows[0].e
    }
    const missing = []
    for (const r of regs) if (!(await exists(r))) missing.push(r.join('.'))
    t(`A-F registrations of 20261283 resolve (${regs.length} read from verify_schema.sql)`, missing, [])
  }
  const redTok = async (name, breakSql, fixSql) => {
    await db.exec(breakSql)
    const bad = (await tokens(db)).filter(r => r.ok !== true).length
    await db.exec(fixSql)
    t(`RED: ${name} turns a token false; green again after restoring`, [bad > 0, (await tokens(db)).every(r => r.ok === true)], [true, true])
  }
  await redTok('authenticated DELETE on the settings table', 'GRANT DELETE ON public.ktff_follow_settings TO authenticated', 'REVOKE DELETE ON public.ktff_follow_settings FROM authenticated')
  await redTok('a fourth, open policy on the settings table', `CREATE POLICY zz_open ON public.ktff_follow_settings FOR SELECT TO authenticated USING (true)`, 'DROP POLICY zz_open ON public.ktff_follow_settings')
  await redTok('an ISO code allowed in push_lang', `ALTER TABLE public.ktff_follow_settings DROP CONSTRAINT ktff_follow_settings_push_lang_check; ALTER TABLE public.ktff_follow_settings ADD CONSTRAINT ktff_follow_settings_push_lang_check CHECK (push_lang IN ('English', 'Turkish', 'Arabic', 'Russian', 'Greek', 'French', 'Spanish', 'German', 'Persian', 'tr'))`,
    `ALTER TABLE public.ktff_follow_settings DROP CONSTRAINT ktff_follow_settings_push_lang_check; ALTER TABLE public.ktff_follow_settings ADD CONSTRAINT ktff_follow_settings_push_lang_check CHECK (push_lang IS NULL OR push_lang IN ('English', 'Turkish', 'Arabic', 'Russian', 'Greek', 'French', 'Spanish', 'German', 'Persian'))`)
  await redTok('the warning outcome dropped from data_job_runs', `DELETE FROM public.data_job_runs WHERE outcome = 'warning'; ALTER TABLE public.data_job_runs DROP CONSTRAINT data_job_runs_outcome_check; ALTER TABLE public.data_job_runs ADD CONSTRAINT data_job_runs_outcome_check CHECK (outcome IN ('running', 'ok', 'failed', 'skipped_paused'))`,
    `ALTER TABLE public.data_job_runs DROP CONSTRAINT data_job_runs_outcome_check; ALTER TABLE public.data_job_runs ADD CONSTRAINT data_job_runs_outcome_check CHECK (outcome IN ('running', 'ok', 'failed', 'skipped_paused', 'warning'))`)
  {
    // the attention line widened to include warning: the overview mutant must turn the token red (the original text is put back from the migration)
    const old = (await db.query(`SELECT pg_get_functiondef(to_regprocedure('public.data_jobs_overview(timestamptz)')) AS d`)).rows[0].d
    const from = "(j.state IN ('failed', 'stale') OR"
    assert.ok(old.includes(from))
    await db.exec(old.replace(from, () => "(j.state IN ('failed', 'stale', 'warning') OR"))
    const bad = (await tokens(db)).filter(r => r.ok !== true).length
    // and the watchdog now WOULD announce it: the behaviour the token protects
    await db.exec(old)
    t('RED: warning put in the attention set turns a token false; green again after restoring', [bad > 0, (await tokens(db)).every(r => r.ok === true)], [true, true])
  }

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
  const drift = async (name, fnSig, from, to, re) => {
    const d = await fresh()
    const def = (await d.query(`SELECT pg_get_functiondef(to_regprocedure('${fnSig}')) AS d`)).rows[0].d
    assert.ok(def.includes(from), `RED-FIRST ANCHOR NOT FOUND (${name})`)
    const mut = await run(d, def.replace(from, to)); assert.ok(mut.ok, `${name}: mutation did not apply: ${mut.msg}`)
    const r = await run(d, orig)
    const ok = !r.ok && re.test(r.msg)
    if (!ok) fail++
    console.log(`  ${ok ? '✓' : '✗'} ${name}: ${r.ok ? 'APPLIED' : r.msg}`)
  }
  await drift('a drifted data_jobs_overview is refused', 'public.data_jobs_overview(timestamptz)', '  FROM judged j\n', '  FROM judged j \n', /not the 20261276 body/)
  await drift('a drifted record_data_job_run is refused', 'public.record_data_job_run(text,text,text,text,text,timestamptz,jsonb)', 'RETURN v_id;', 'RETURN v_id; ', /not the 20261250 body/)
  await refuse('a settings column already present is refused', s => s.replace("-- ─── 1. The marker table", "ALTER TABLE public.ktff_follow_settings ADD COLUMN push_lang text;\n-- ─── 1. The marker table"), /already exists|carrying|push_lang/)
  await refuse('a push_lang CHECK that lets an ISO code in is refused by the assertions', s => s.replace("'German', 'Persian'));\nCOMMENT ON COLUMN public.ktff_follow_settings.push_token", "'German', 'Persian', 'tr'));\nCOMMENT ON COLUMN public.ktff_follow_settings.push_token"), /ISO code/)
  const twice = await run(db, orig)
  t('applying it a second time refuses (already applied)', !twice.ok && /already exists/.test(twice.msg), true)
}

console.log(fail ? `\n${fail} FAILED` : '\nall passed')
process.exit(fail ? 1 : 0)
