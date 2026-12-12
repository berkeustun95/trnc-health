// 20261285 — Canlı Skor follow needs an account (supabase/migrations/20261285_ktff_follow_accounts_only.sql) against the Supabase-shaped
// Postgres of scripts/migration-harness.mjs (PGlite = PostgreSQL 18; prod is older). By hand:  node scripts/test-ktff-follow-accounts-only-sql.mjs
// Order: the 20261283 test database -> 20261275 -> 20261283 -> guest and account follow rows seeded -> 20261285.
// Evidence of: the file applies with its own assertions, guest rows (and only guest rows) are gone from the four tables while the send ledger
// and the accounts' rows stay, a guest claim is refused on insert / upsert / settings update with the account claim succeeding beside it,
// anon has no grant, and the file prints no uuid. NOT evidence of: PG 17 or older renderings, PostgREST (no HTTP, no JWT verification).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { readdirSync } from 'node:fs'
import { freshDb } from './migration-harness.mjs'

const rel = p => fileURLToPath(new URL(p, import.meta.url))
const MIG = rel('../supabase/migrations/')
const FILES = readdirSync(MIG)
const read = f => readFileSync(MIG + f, 'utf8')
const nonotify = s => s.replace(/^NOTIFY pgrst.*$/m, '')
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



const NEW = process.env.KTFF_OLD_85 || (MIG + '20261285_ktff_follow_accounts_only.sql')
const G1 = '00000000-0000-0000-0000-0000000000d1'
const G2 = '00000000-0000-0000-0000-0000000000d2'

console.log('— build: 20261275, 20261283')
const db = await base()
for (const f of ['20261275_ktff_follow.sql', '20261283_ktff_follow_no_token.sql']) {
  const r = await run(db, nonotify(read(f))); assert.ok(r.ok, `${f} must apply: ${r.msg}`)
}
await db.exec(`INSERT INTO auth.users (id, is_anonymous) VALUES ('${G1}', true), ('${G2}', true);
  INSERT INTO public.profiles (id) VALUES ('${G1}'), ('${G2}');
  INSERT INTO public.ktff_standings (league_id, team_id, team_tr, team_en) VALUES (1, 7, 'Seven', 'Seven');
  INSERT INTO public.ktff_fixtures (match_id, league_id, week, match_local, kickoff_at) VALUES (50, 1, 9, '2099-01-01 15:00', now() + interval '2 days');
  INSERT INTO public.ktff_team_follows (user_id, team_id, league_id) VALUES ('${G1}', 7, 1), ('${G2}', 7, 1), ('${U1}', 7, 1);
  INSERT INTO public.ktff_match_follows (user_id, match_id) VALUES ('${G1}', 50), ('${U1}', 50);
  INSERT INTO public.ktff_follow_settings (user_id, push_on) VALUES ('${G1}', false), ('${U1}', false);
  INSERT INTO public.ktff_follow_no_token (user_id, match_id, kind) VALUES ('${G1}', 50, 'result'), ('${U1}', 50, 'result');
  INSERT INTO public.ktff_follow_sends (user_id, match_id, kind, sent_home_score, sent_away_score) VALUES ('${G1}', 50, 'result', '1', '0');`)
const cnt = async () => (await db.query(`SELECT (SELECT count(*) FROM public.ktff_team_follows)::int a, (SELECT count(*) FROM public.ktff_match_follows)::int b,
  (SELECT count(*) FROM public.ktff_follow_settings)::int c, (SELECT count(*) FROM public.ktff_follow_no_token)::int d, (SELECT count(*) FROM public.ktff_follow_sends)::int e`)).rows[0]
t('before: guest and account rows in all four tables, one guest ledger row', await cnt(), { a: 3, b: 2, c: 2, d: 2, e: 1 })

// the old behaviour (control that the denial below is the NEW file's doing)
t('before 20261285 a guest claim can insert a follow (the 20261275 behaviour)', (await q(db, 'authenticated', claims(G2, true), `INSERT INTO public.ktff_match_follows (user_id, match_id) VALUES ('${G2}', 50)`)).ok, true)
await db.exec(`DELETE FROM public.ktff_match_follows WHERE user_id = '${G2}'`)

console.log('— apply 20261285')
const applied = await run(db, nonotify(readFileSync(NEW, 'utf8')))
t('the migration applies and its own assertions pass', applied.ok ? 'ok' : applied.msg, 'ok')
assert.ok(applied.ok, 'cannot go on')
t('printed no uuid and no row count', applied.notices.filter(n => /[0-9a-f]{8}-[0-9a-f]{4}/.test(n) || /\b(rows?|deleted)\b.*\d/i.test(n)), [])
t('after: only the account rows remain, the ledger is untouched', await cnt(), { a: 1, b: 1, c: 1, d: 1, e: 1 })
t('the remaining rows are the account\'s', (await db.query(`SELECT count(*)::int n FROM public.ktff_team_follows WHERE user_id = '${U1}'`)).rows[0].n, 1)

console.log('— from outside, with claims')
const sel = (tbl) => `SELECT 1 FROM public.${tbl}`
t('guest claim: team follow insert refused (42501)', (await q(db, 'authenticated', claims(G1, true), `INSERT INTO public.ktff_team_follows (user_id, team_id, league_id) VALUES ('${G1}', 7, 1)`)).code, '42501')
t('guest claim: match follow insert refused (42501)', (await q(db, 'authenticated', claims(G1, true), `INSERT INTO public.ktff_match_follows (user_id, match_id) VALUES ('${G1}', 50)`)).code, '42501')
t('guest claim: settings insert refused (42501)', (await q(db, 'authenticated', claims(G1, true), `INSERT INTO public.ktff_follow_settings (user_id, push_on) VALUES ('${G1}', false)`)).code, '42501')
t('guest claim: settings upsert refused (42501)', (await q(db, 'authenticated', claims(G1, true), `INSERT INTO public.ktff_follow_settings (user_id, push_on) VALUES ('${G1}', false) ON CONFLICT (user_id) DO UPDATE SET push_on = true`)).code, '42501')
t('control: the account claim (same shape) inserts a team follow', (await q(db, 'authenticated', claims(U2), `INSERT INTO public.ktff_team_follows (user_id, team_id, league_id) VALUES ('${U2}', 7, 1)`)).ok, true)
t('control: ... a match follow', (await q(db, 'authenticated', claims(U2), `INSERT INTO public.ktff_match_follows (user_id, match_id) VALUES ('${U2}', 50)`)).ok, true)
t('control: ... a settings row', (await q(db, 'authenticated', claims(U2), `INSERT INTO public.ktff_follow_settings (user_id, push_on) VALUES ('${U2}', false)`)).ok, true)
t('guest claim on the account\'s id: settings update changes 0 rows', (await q(db, 'authenticated', claims(U2, true), `UPDATE public.ktff_follow_settings SET push_on = true WHERE user_id = '${U2}'`)).n, 0)
t('... and the row is untouched', (await db.query(`SELECT push_on FROM public.ktff_follow_settings WHERE user_id = '${U2}'`)).rows[0].push_on, false)
t('control: the account claim updates it (1 row)', (await q(db, 'authenticated', claims(U2), `UPDATE public.ktff_follow_settings SET push_on = true WHERE user_id = '${U2}'`)).n, 1)
t('an account still reads only its own rows', (await q(db, 'authenticated', claims(U1), sel('ktff_team_follows'))).rows.length, 1)
t('an account still deletes its own follow', (await q(db, 'authenticated', claims(U2), `DELETE FROM public.ktff_team_follows WHERE user_id = '${U2}'`)).n, 1)
t('an account cannot delete another person\'s follow', (await q(db, 'authenticated', claims(U2), `DELETE FROM public.ktff_team_follows WHERE user_id = '${U1}'`)).n, 0)
for (const tbl of ['ktff_team_follows', 'ktff_match_follows', 'ktff_follow_settings']) {
  t(`anon: ${tbl} has no grant (42501)`, (await q(db, 'anon', '', sel(tbl))).code, '42501')
}
t('control: service_role reads the follow table', (await q(db, 'service_role', '', sel('ktff_team_follows'))).ok, true)
t('policy names unchanged: nine own-row policies', (await db.query(`SELECT count(*)::int n FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('ktff_team_follows','ktff_match_follows','ktff_follow_settings') AND policyname LIKE '%\\_own'`)).rows[0].n, 9)

console.log('— verify_schema.sql: the 1285 tokens, and the retired half of the 1275 token, run against the applied database')
const vs = readFileSync(process.env.KTFF_OLD_VS || rel('../supabase/verify_schema.sql'), 'utf8')
const block = (n) => { const a = vs.indexOf(`    -- ${n}-BEGIN`), b = vs.indexOf(`    -- ${n}-END`); assert.ok(a > 0 && b > a, `${n} block not found`); return vs.slice(a, b) }
const tokens = async n => (await db.query(`SELECT * FROM (SELECT ''::text AS m, ''::text AS o, true AS ok WHERE false ${block(n)}) t`)).rows
const t85 = await tokens(1285)
t('the 1285 H tokens: count, then all true', [t85.length, t85.every(r => r.ok === true)], [2, true])
const t75 = await tokens(1275)
t('the 1275 H tokens (policy half retired): all true on the applied database', [t75.length > 0, t75.every(r => r.ok === true)], [true, true])
const redTok = async (name, breakSql, fixSql) => {
  await db.exec(breakSql)
  const bad = (await tokens(1285)).filter(r => r.ok !== true).length
  await db.exec(fixSql)
  t(`RED: ${name} turns a 1285 token false; green again after restoring`, [bad > 0, (await tokens(1285)).every(r => r.ok === true)], [true, true])
}
await redTok('the guest clause dropped from the match insert policy', 'ALTER POLICY ktff_match_follows_insert_own ON public.ktff_match_follows WITH CHECK (user_id = (select auth.uid()))',
  'ALTER POLICY ktff_match_follows_insert_own ON public.ktff_match_follows WITH CHECK (user_id = (select auth.uid()) AND NOT (select public.is_anonymous_session()))')
await redTok('the guest clause dropped from the settings update USING', 'ALTER POLICY ktff_follow_settings_update_own ON public.ktff_follow_settings USING (user_id = (select auth.uid()))',
  'ALTER POLICY ktff_follow_settings_update_own ON public.ktff_follow_settings USING (user_id = (select auth.uid()) AND NOT (select public.is_anonymous_session()))')
await redTok('the guest clause added to a SELECT policy', 'ALTER POLICY ktff_team_follows_select_own ON public.ktff_team_follows USING (user_id = (select auth.uid()) AND NOT (select public.is_anonymous_session()))',
  'ALTER POLICY ktff_team_follows_select_own ON public.ktff_team_follows USING (user_id = (select auth.uid()))')
await redTok('a guest row back in the settings table', `INSERT INTO public.ktff_follow_settings (user_id, push_on) VALUES ('${G2}', true)`, `DELETE FROM public.ktff_follow_settings WHERE user_id = '${G2}'`)

// a missing table must turn the guest-row token false, never raise (an error here would kill all of QUERY 1 for every other apply)
await db.exec('DROP TABLE public.ktff_follow_no_token')
const missing = await db.query(`SELECT * FROM (SELECT ''::text AS m, ''::text AS o, true AS ok WHERE false ${block(1285)}) t`).then(r => r.rows.map(x => x.ok), e => String(e.message).split('\n')[0])
t('RED: with ktff_follow_no_token missing the guest-row token reads false and raises nothing', missing, [true, false])

console.log('— an account already at both caps (10 teams, 30 matches) must not break the apply (KF005 / KF006)')
{
  const dbc = await base()
  for (const f of ['20261275_ktff_follow.sql', '20261283_ktff_follow_no_token.sql']) { const r = await run(dbc, nonotify(read(f))); assert.ok(r.ok, `${f}: ${r.msg}`) }
  // ORDER BY id: ADMIN (..a1) is the account the migration borrows first
  await dbc.exec(`INSERT INTO public.ktff_standings (league_id, team_id, team_tr, team_en) SELECT 1, 200 + g, 'cap' || g, 'cap' || g FROM generate_series(1, 10) g;
    INSERT INTO public.ktff_team_follows (user_id, team_id, league_id) SELECT '${ADMIN}', 200 + g, 1 FROM generate_series(1, 10) g;
    INSERT INTO public.ktff_fixtures (match_id, league_id, week, match_local, kickoff_at) SELECT 300 + g, 1, 9, '2099-01-01 15:00', now() + interval '2 days' FROM generate_series(1, 30) g;
    INSERT INTO public.ktff_match_follows (user_id, match_id) SELECT '${ADMIN}', 300 + g FROM generate_series(1, 30) g;`)
  const atCap = (await dbc.query(`SELECT (SELECT count(*) FROM public.ktff_team_follows WHERE user_id = '${ADMIN}')::int a, (SELECT count(*) FROM public.ktff_match_follows WHERE user_id = '${ADMIN}')::int b,
    (SELECT id::text FROM auth.users WHERE is_anonymous IS NOT TRUE ORDER BY id LIMIT 1) = '${ADMIN}' AS first`)).rows[0]
  t('setup: the first signed-up account is at both caps', atCap, { a: 10, b: 30, first: true })
  const rc = await run(dbc, nonotify(readFileSync(NEW, 'utf8')))
  t('the migration applies with the borrowed account at both caps', rc.ok ? 'ok' : rc.msg, 'ok')
  if (rc.ok) t('... and the account\'s own follows are all still there (the clearing was rolled back)', (await dbc.query(`SELECT (SELECT count(*) FROM public.ktff_team_follows WHERE user_id = '${ADMIN}')::int a, (SELECT count(*) FROM public.ktff_match_follows WHERE user_id = '${ADMIN}')::int b`)).rows[0], { a: 10, b: 30 })
}

console.log(fail ? `\n${fail} FAILED` : '\nall passed')
process.exit(fail ? 1 : 0)
