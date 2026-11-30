// Daily-health checks (20261250): the column, the closed vocabulary, the validator, the renderer, the recorder and the
// watchdog's named lines, against a Supabase-shaped Postgres (scripts/migration-harness.mjs; PGlite = PostgreSQL 18, prod is
// older). By hand: node scripts/test-daily-health-checks-sql.mjs   (npm run daily-health:checks:sql:test)
// Order: 20261205 -> 20261210 -> 20261211 -> 20261218 -> 20261250, as supabase-migrate applies them.
// Evidence of: the file's own in-transaction assertions run clean, the red-first mutants are caught, the watchdog lines are
// right for failed / still / changed / recovered, with and without checks. NOT evidence of: pg_cron / pg_net on the real
// database (stubs here), PG 17 renderings of pg_get_functiondef, PostgREST.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { freshDb, asRole } from './migration-harness.mjs'

const rel = p => fileURLToPath(new URL(p, import.meta.url))
const MIG = rel('../supabase/migrations/')
const FILES = readdirSync(MIG)
const A = FILES.find(f => /^\d+_data_jobs_switches\.sql$/.test(f))
const B = FILES.find(f => /^\d+_data_jobs_watchdog\.sql$/.test(f))
const C = FILES.find(f => /^\d+_admin_alerts_english\.sql$/.test(f))
const D = '20261250_daily_health_checks.sql'
assert.ok(A && B && C && FILES.includes(D), 'R2 files, the English-text file or the daily-health checks file not found')
const read = f => readFileSync(MIG + f, 'utf8')

let fail = 0
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  ${ok ? '✓' : '✗'} ${name}: ${JSON.stringify(got)}${ok ? '' : `  WANT ${JSON.stringify(want)}`}`)
}

// the real bodies, extracted at run time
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

// every cron job name 20261205 knows, so the coverage assertion is real
const r1src = read(R1)
const r1from = r1src.indexOf('INSERT INTO public.data_jobs (key')
const r1block = r1src.slice(r1from, r1src.indexOf("('purge-data-job-runs',", r1from) + 200)
const cronNames = [...new Set([...r1block.matchAll(/ARRAY\[([^\]]*)\]/g)].flatMap(m => [...m[1].matchAll(/'([a-z0-9-]+)'/g)].map(x => x[1])))]
  .filter(n => !['x', 'zz-probe-no-such-cron-job'].includes(n))
const ADMIN = '00000000-0000-0000-0000-0000000000a1'
const ADMIN2 = '00000000-0000-0000-0000-0000000000a2'
const CUST = '00000000-0000-0000-0000-0000000000c1'

const SEED = `
CREATE SCHEMA cron;
CREATE TABLE cron.job (jobid serial PRIMARY KEY, jobname text UNIQUE, schedule text, command text, username text DEFAULT 'postgres', active boolean DEFAULT true);
CREATE TABLE cron.job_run_details (runid serial PRIMARY KEY, jobid int, status text, start_time timestamptz, end_time timestamptz, return_message text);
CREATE FUNCTION cron.schedule(n text, s text, c text) RETURNS bigint LANGUAGE sql AS $$ INSERT INTO cron.job (jobname, schedule, command) VALUES (n, s, c) ON CONFLICT (jobname) DO UPDATE SET schedule = excluded.schedule, command = excluded.command RETURNING jobid::bigint $$;
CREATE FUNCTION cron.unschedule(n text) RETURNS boolean LANGUAGE sql AS $$ DELETE FROM cron.job WHERE jobname = n RETURNING true $$;
-- cron.* is owned by postgres and NOT granted to service_role (as on Supabase): the watchdog_age DEFINER proof depends on it
CREATE SCHEMA net;
CREATE TABLE net.calls (id bigserial PRIMARY KEY, url text, body jsonb);
CREATE FUNCTION net.http_post(url text, body jsonb DEFAULT '{}', headers jsonb DEFAULT '{}') RETURNS bigint LANGUAGE sql AS $$ INSERT INTO net.calls (url, body) VALUES (url, body) RETURNING id $$;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claims', true), '')::jsonb $$;
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION auth.jwt() TO anon, authenticated, service_role;
CREATE TABLE public.profiles (id uuid PRIMARY KEY REFERENCES auth.users, role text NOT NULL DEFAULT 'customer', push_token text);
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
-- 20261196's reminder (Turkish text, live today) and its state row: file C replaces the function, and its pre-flight needs both
CREATE TABLE public.marketplace_photo_reminder_state (id boolean NOT NULL DEFAULT true PRIMARY KEY, last_sent_at timestamptz);
${grab(F196, 'CREATE OR REPLACE FUNCTION public.marketplace_photo_review_reminder()', ['$function$;'])}
REVOKE ALL ON FUNCTION public.marketplace_photo_review_reminder() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.marketplace_photo_review_reminder() TO service_role;
INSERT INTO auth.users VALUES ('${ADMIN}'), ('${ADMIN2}'), ('${CUST}');
INSERT INTO public.profiles (id, role, push_token) VALUES ('${ADMIN}', 'admin', 'ExponentPushToken[aaa]'), ('${ADMIN2}', 'admin', NULL), ('${CUST}', 'customer', 'ExponentPushToken[ccc]');
INSERT INTO cron.job (jobname, schedule, command) SELECT n, '0 3 * * *', 'SELECT 1' FROM unnest(ARRAY[${cronNames.map(n => `'${n}'`).join(',')}]) n WHERE n NOT IN ('purge-data-job-runs');
-- live-scores as on prod (read 2026-11-16): all six paused (active = false), the polls every minute, the dailies at 03:00 / 03:02 / 03:04
UPDATE cron.job SET active = false, schedule = CASE jobname WHEN 'live-scores-basketball-poll' THEN '* * * * *' WHEN 'live-scores-f1-poll' THEN '* * * * *' WHEN 'live-scores-football-poll' THEN '* * * * *'
  WHEN 'live-scores-basketball-daily' THEN '0 3 * * *' WHEN 'live-scores-f1-daily' THEN '2 3 * * *' ELSE '4 3 * * *' END WHERE jobname LIKE 'live-scores-%';
UPDATE cron.job SET schedule = '0,30 * * * *', command = 'SELECT net.http_post() WHERE public.duty_push_due();' WHERE jobname = 'duty-push';
UPDATE cron.job SET schedule = '0,30 * * * 5,6', command = 'SELECT net.http_post() WHERE public.weekend_digest_due();' WHERE jobname = 'weekend-digest';
-- the live 2026-11-13 'all' run that made the old weekend probe date false on prod
INSERT INTO public.weekend_digest_runs (started_at, finished_at, outcome, mode) VALUES ('2026-11-13 15:00+00', '2026-11-13 15:00:05+00', 'sent', 'all');
`

const run = async (db, sql) => { try { await db.exec(sql); return { ok: true } } catch (e) { return { ok: false, msg: String(e.message || e).split('\n')[0] } } }
const build = async (upTo) => {
  const db = await freshDb(SEED)
  const r1r = await run(db, read(R1).replace(/^NOTIFY pgrst.*$/m, ''))
  assert.ok(r1r.ok, 'R1 must apply: ' + r1r.msg)
  if (upTo >= 1) { const r = await run(db, read(A).replace(/^NOTIFY pgrst.*$/m, '')); if (!r.ok) throw new Error('A: ' + r.msg) }
  if (upTo >= 2) { const r = await run(db, read(B).replace(/^NOTIFY pgrst.*$/m, '')); if (!r.ok) throw new Error('B: ' + r.msg) }
  if (upTo >= 3) { const r = await run(db, read(C).replace(/^NOTIFY pgrst.*$/m, '')); if (!r.ok) throw new Error('C: ' + r.msg) }
  if (upTo >= 4) { const r = await run(db, read(D).replace(/^NOTIFY pgrst.*$/m, '')); if (!r.ok) throw new Error('D: ' + r.msg) }
  return db
}
// red-first: break ONE thing in a file, require the file to refuse with a message naming it
const mutant = async (label, file, upTo, from, to, want, pre = '') => {
  const text = read(file)
  assert.ok(text.includes(from), `${label}: anchor not in file: ${from}`)
  const db = await freshDb(SEED)
  assert.ok((await run(db, read(R1).replace(/^NOTIFY pgrst.*$/m, ''))).ok)
  if (upTo >= 2) assert.ok((await run(db, read(A).replace(/^NOTIFY pgrst.*$/m, ''))).ok)
  if (upTo >= 3) assert.ok((await run(db, read(B).replace(/^NOTIFY pgrst.*$/m, ''))).ok)
  if (upTo >= 4) assert.ok((await run(db, read(C).replace(/^NOTIFY pgrst.*$/m, ''))).ok)
  if (pre) assert.ok((await run(db, pre)).ok, `${label}: pre-SQL failed`)
  const r = await run(db, text.replace(from, to).replace(/^NOTIFY pgrst.*$/m, ''))
  t(`red-first ${label}`, !r.ok && r.msg.includes(want) ? 'caught' : `NOT caught: ${r.ok ? 'applied' : r.msg}`, 'caught')
}
const mut = (text, from, to) => { assert.ok(text.includes(from), `mutant anchor not in file: ${from}`); return text.replace(from, to) }
const TODAY = new Date().toISOString().slice(0, 10)
const dm = s => `${s.slice(8, 10)}.${s.slice(5, 7)}`
const V1 = JSON.stringify([
  { check: 'duyurular_health', code: 'duyurular_many_down', kind: 'outside', n: 7, since: TODAY },
  { check: 'duyurular_health', code: 'duyurular_no_new_fetch_ok', kind: 'ada', at: '2026-11-26' }])
const V1_TEXT = `outside: Duyurular: 7 sites down, since ${dm(TODAY)} · ADA: Duyurular: none new since 26.11, fetch ok`
const V2 = JSON.stringify([{ check: 'hotels', code: 'hotels_list_old', kind: 'ada' }])
const V2_TEXT = 'ADA: Hotels: KITOB list over 1 year old'
const V1N = JSON.stringify([{ check: 'duyurular_health', code: 'duyurular_many_down', kind: 'outside', n: 9, since: TODAY },
  { check: 'duyurular_health', code: 'duyurular_no_new_fetch_ok', kind: 'ada', at: '2026-11-27' }])
const MANYSQL = `SELECT jsonb_agg(jsonb_build_object('check', 'hotels', 'code', k, 'kind', 'ada') ORDER BY k)::text AS j FROM (SELECT key AS k FROM jsonb_each(data_job_check_spec()->'codes') WHERE value->'kinds' ? 'ada' AND (value->>'n') = 'false' AND (value->>'old') = 'false' ORDER BY key LIMIT 30) z`

// the watchdog scenario, measured as admin notices; returns what it saw so a mutated file can be compared with the real one
const scenario = async (d) => {
  const q2 = async sql => (await d.query(sql)).rows
  const tick = async () => { await d.exec(`DELETE FROM notifications; DELETE FROM push_log; DELETE FROM net.calls`); await d.exec(`SELECT public.data_jobs_watchdog(now())`); return q2(`SELECT body FROM notifications WHERE user_id = '${ADMIN}'`) }
  const lines = async key => (await q2(`SELECT l FROM notifications n, regexp_split_to_table(n.body, E'\\n') l WHERE n.user_id = '${ADMIN}' AND l LIKE '${key}%' ORDER BY l`)).map(r => r.l)
  const fail = (checks, extra = '') => d.exec(`INSERT INTO data_job_runs (job_key, started_at, finished_at, outcome, error_class, source, checks) VALUES ('daily-health', clock_timestamp() - interval '1 second', clock_timestamp(), 'failed', 'x', 'github', ${checks ? `'${checks}'::jsonb` : 'NULL'})`)
  const lc = async () => (await q2(`SELECT last_checks FROM data_jobs_alert_state WHERE job_key = 'daily-health'`))[0]?.last_checks ?? null
  const o = {}
  await tick(); await tick()
  await fail(V1); await tick()
  o.first = await lines('daily-health'); o.sig1 = await lc()
  o.silent = (await tick()).length
  await fail(V1N); o.sameSetOtherCounts = (await tick()).length
  await fail(V2); await tick(); o.changed = await lines('daily-health'); o.sig2 = await lc()
  await fail(V2); o.sameAgain = (await tick()).length
  await d.exec(`UPDATE data_jobs_alert_state SET alerted_at = now() - interval '25 hours' WHERE job_key = 'daily-health'`)
  await tick(); o.still = await lines('daily-health')
  await fail(null); o.failNoChecksSilent = (await tick()).length
  await d.exec(`UPDATE data_jobs_alert_state SET alerted_at = now() - interval '25 hours' WHERE job_key = 'daily-health'`)
  await tick(); o.stillNoChecks = await lines('daily-health'); o.sigKept = await lc()
  await d.exec(`INSERT INTO data_job_runs (job_key, started_at, finished_at, outcome, source) VALUES ('daily-health', clock_timestamp() - interval '1 second', clock_timestamp(), 'ok', 'github')`)
  await tick(); o.recovered = await lines('daily-health'); o.sigCleared = await lc()
  await fail(null); await tick(); o.freshNoChecks = await lines('daily-health'); o.sigNone = await lc()
  await fail(V2); o.firstChecksAfterNone = (await tick()).length; o.sigSet = await lc()
  await d.exec(`INSERT INTO data_job_runs (job_key, started_at, finished_at, outcome, source) VALUES ('daily-health', clock_timestamp() - interval '1 second', clock_timestamp(), 'ok', 'github')`)
  await tick()
  const MANY = (await q2(MANYSQL))[0].j
  await fail(MANY); await tick(); const big = (await lines('daily-health'))[0] ?? ''
  o.capped = [big.length <= 300, /^daily-health: failed · ADA: .* · …\+\d+$/.test(big)]
  await fail(V2); await d.exec(`INSERT INTO data_job_runs (job_key, started_at, finished_at, outcome, error_class, source) VALUES ('duyurular-fetch', now() - interval '2 minutes', now() - interval '1 minute', 'failed', 'http_500', 'github')`)
  await d.exec(`UPDATE data_jobs_alert_state SET alerted_at = now() - interval '25 hours' WHERE job_key = 'daily-health'`)
  await tick(); o.otherJob = await lines('duyurular-fetch')
  const ins = (start, fin, outcome, checks) => d.exec(`INSERT INTO data_job_runs (job_key, started_at, finished_at, outcome, error_class, source, checks) VALUES ('daily-health', ${start}, ${fin}, '${outcome}', ${outcome === 'failed' ? "'x'" : 'NULL'}, 'github', ${checks ? `'${checks}'::jsonb` : 'NULL'})`)
  await d.exec(`DELETE FROM data_job_runs WHERE job_key = 'daily-health'`)
  await ins("now() - interval '1 hour'", "now() - interval '1 hour'", 'ok', null); await tick()
  await ins("clock_timestamp() - interval '20 seconds'", 'clock_timestamp()', 'failed', V1)
  await ins("clock_timestamp() - interval '10 seconds'", "clock_timestamp() - interval '9 seconds'", 'failed', V2)
  await tick(); o.judgedRunNotLatestFinished = await lines('daily-health')
  await d.exec(`DELETE FROM data_job_runs WHERE job_key = 'daily-health'`)
  await ins("now() - interval '1 hour'", "now() - interval '1 hour'", 'ok', null); await tick()
  await ins("now() - interval '40 minutes'", "now() - interval '39 minutes'", 'failed', V1)
  await ins("now() - interval '20 minutes'", 'NULL', 'running', null)
  await tick(); o.cutOffRunPlainLine = await lines('daily-health')
  await d.exec(`DELETE FROM data_job_runs WHERE job_key = 'daily-health'`)
  await ins("now() - interval '1 hour'", "now() - interval '1 hour'", 'ok', null); await tick()
  await ins("clock_timestamp() - interval '1 second'", 'clock_timestamp()', 'failed', MANY)
  for (const k of ['sync-novest', 'duty-push']) await d.exec(`INSERT INTO data_job_runs (job_key, started_at, finished_at, outcome, error_class, source) VALUES ('${k}', now() - interval '2 minutes', now() - interval '1 minute', 'failed', 'http_500', 'github')`)
  await d.exec(`DELETE FROM notifications; DELETE FROM push_log; DELETE FROM net.calls`); await d.exec(`SELECT public.data_jobs_watchdog(now())`)
  const shared = (await q2(`SELECT body FROM notifications WHERE user_id = '${ADMIN}'`)).map(r => r.body)
  const sb = shared[0] ?? ''
  const has = k => new RegExp(`(^|\\n)${k}: failed(\\n|$)`).test(sb)
  o.otherJobsKeepTheirLines = [shared.length, sb.replace(/\n…\+\d+$/, '').length <= 300, has('sync-novest'), has('duty-push'), /(^|\n)daily-health: failed · ADA: /.test(sb), !/\n…\+\d+$/.test(sb)]
  return o
}
const EXPECT = {
  first: [`daily-health: failed · ${V1_TEXT}`],
  sig1: 'duyurular_many_down:outside,duyurular_no_new_fetch_ok:ada',
  silent: 0,
  sameSetOtherCounts: 0,
  changed: [`daily-health: changed · ${V2_TEXT}`],
  sig2: 'hotels_list_old:ada',
  sameAgain: 0,
  still: [`daily-health: still failed · ${V2_TEXT}`],
  failNoChecksSilent: 0,
  stillNoChecks: ['daily-health: still failed'],
  sigKept: 'hotels_list_old:ada',
  recovered: ['daily-health: recovered'],
  sigCleared: null,
  freshNoChecks: ['daily-health: failed'],
  sigNone: null,
  firstChecksAfterNone: 0,
  sigSet: 'hotels_list_old:ada',
  capped: [true, true],
  otherJob: ['duyurular-fetch: failed'],
  judgedRunNotLatestFinished: [`daily-health: failed · ${V2_TEXT}`],
  cutOffRunPlainLine: ['daily-health: failed'],
  otherJobsKeepTheirLines: [1, true, true, true, true, true],
}

console.log('── file D applied after R1 + A + B + C: its own assertions and probes ran inside the transaction')
let db = await build(4)
const q = async sql => (await db.query(sql)).rows
t('labels = spec codes, both directions (derived)', (await q(`SELECT (SELECT count(*) FROM data_job_check_labels)::int a, (SELECT count(*) FROM jsonb_object_keys(data_job_check_spec()->'codes'))::int b`))[0].a > 0
  && (await q(`SELECT count(*)::int n FROM (SELECT code FROM data_job_check_labels EXCEPT SELECT k FROM jsonb_object_keys(data_job_check_spec()->'codes') k) z`))[0].n === 0, true)
t('exactly one record_data_job_run', (await q(`SELECT count(*)::int n FROM pg_proc WHERE proname = 'record_data_job_run'`))[0].n, 1)
t('re-applying D is safe (ADD COLUMN IF NOT EXISTS, CREATE OR REPLACE, upserts)', (await run(db, read(D).replace(/^NOTIFY pgrst.*$/m, ''))).ok, true)
t('data_jobs_overview untouched by D (D never mentions it as a definition)', /CREATE OR REPLACE FUNCTION public\.data_jobs_overview/.test(read(D)), false)

console.log('── who can call what, measured from outside (positive control beside every denial)')
const msg = r => (r.ok ? 'ALLOWED' : r.msg.startsWith('permission denied') ? 'permission denied' : r.msg)
const REC = `SELECT public.record_data_job_run('daily-health', 'failed', 'probe', NULL, 'github', NULL, '${V2}'::jsonb) id`
t('service_role records a failed run with checks (positive control)', msg(await asRole(db, 'service_role', null, REC)), 'ALLOWED')
t('anon / authenticated cannot record', [msg(await asRole(db, 'anon', null, REC)), msg(await asRole(db, 'authenticated', ADMIN, REC))], ['permission denied', 'permission denied'])
t('named arguments of both existing callers still bind (scripts/record-data-job-run.mjs, _shared/data-jobs.mjs)',
  msg(await asRole(db, 'service_role', null, `SELECT public.record_data_job_run(p_job := 'daily-health', p_outcome := 'ok', p_error_class := NULL, p_run_ref := '1', p_source := 'github', p_started_at := now())`)), 'ALLOWED')
t('stored as sent', (await q(`SELECT checks = '${V2}'::jsonb AS same FROM data_job_runs WHERE error_class = 'probe' ORDER BY id DESC LIMIT 1`))[0].same, true)
t('text() / watchdog / labels: nobody but the owner', await Promise.all(['anon', 'authenticated', 'service_role'].map(async r =>
  [msg(await asRole(db, r, ADMIN, `SELECT public.data_job_checks_text('${V2}'::jsonb, now())`)), msg(await asRole(db, r, ADMIN, `SELECT 1 FROM data_job_check_labels`))].join('/'))),
  Array(3).fill('permission denied/permission denied'))
t('owner can (positive control)', (await asRole(db, null, null, `SELECT public.data_job_checks_text('${V2}'::jsonb, now()) x`)).rows?.[0]?.x, V2_TEXT)
t('spec / valid: service_role yes, anon / authenticated no',
  [msg(await asRole(db, 'service_role', null, `SELECT public.data_job_checks_valid('${V2}'::jsonb)`)), msg(await asRole(db, 'anon', null, `SELECT public.data_job_check_spec()`)), msg(await asRole(db, 'authenticated', ADMIN, `SELECT public.data_job_checks_valid('${V2}'::jsonb)`))],
  ['ALLOWED', 'permission denied', 'permission denied'])
t('a bad list straight into the table from service_role is refused by the CHECK', msg(await asRole(db, 'service_role', null,
  `INSERT INTO data_job_runs (job_key, outcome, source, checks) VALUES ('daily-health', 'failed', 'github', '[{"x":1}]'::jsonb)`)).slice(0, 20), 'new row for relation')
await db.exec(`DELETE FROM data_job_runs WHERE job_key = 'daily-health' AND (checks IS NOT NULL OR error_class = 'probe' OR run_ref = '1')`)

console.log('── watchdog lines measured from outside (failed / changed / still / recovered, with and without checks)')
const obs = await scenario(db)
for (const k of Object.keys(EXPECT)) t(`scenario ${k}`, obs[k], EXPECT[k])

console.log('── red-first: the file must refuse each break, and a broken watchdog must read differently from the real one')
const M = (label, from, to, want, upTo = 4, pre = '') => mutant(label, D, upTo, from, to, want, pre)
const LBL = 'REVOKE ALL ON TABLE public.data_job_check_labels FROM PUBLIC, anon, authenticated, service_role;'
await M('D: labels readable by service_role', LBL, 'REVOKE ALL ON TABLE public.data_job_check_labels FROM PUBLIC, anon, authenticated;', 'service_role holds a privilege on data_job_check_labels')
await M('D: labels readable by anon', LBL, 'REVOKE ALL ON TABLE public.data_job_check_labels FROM PUBLIC, authenticated, service_role;', 'anon holds')
await M('D: RLS off on the labels', 'ALTER TABLE public.data_job_check_labels ENABLE ROW LEVEL SECURITY;', 'ALTER TABLE public.data_job_check_labels DISABLE ROW LEVEL SECURITY;', 'RLS is not enabled')
await M('D: a policy on the labels', 'ALTER TABLE public.data_job_check_labels ENABLE ROW LEVEL SECURITY;', 'ALTER TABLE public.data_job_check_labels ENABLE ROW LEVEL SECURITY;\nCREATE POLICY p ON public.data_job_check_labels FOR SELECT TO authenticated USING (true);', 'ZERO policies')
await M('D: text() left open to service_role', 'REVOKE ALL ON FUNCTION public.data_job_checks_text(jsonb, timestamptz, int) FROM PUBLIC, anon, authenticated, service_role;', 'REVOKE ALL ON FUNCTION public.data_job_checks_text(jsonb, timestamptz, int) FROM PUBLIC, anon, authenticated;', 'EXECUTE-able by a role other than its owner')
await M('D: spec left open to anon', 'REVOKE ALL ON FUNCTION public.data_job_check_spec() FROM PUBLIC, anon, authenticated;', 'REVOKE ALL ON FUNCTION public.data_job_check_spec() FROM PUBLIC;', 'a client role can EXECUTE')
await M('D: valid() taken from service_role', 'GRANT EXECUTE ON FUNCTION public.data_job_checks_valid(jsonb) TO service_role;', 'REVOKE ALL ON FUNCTION public.data_job_checks_valid(jsonb) FROM service_role;', 'service_role cannot EXECUTE')
await M('D: record() opened to authenticated', 'TO service_role;\n\n-- ─── 8.', 'TO service_role, authenticated;\n\n-- ─── 8.', 'a client role can EXECUTE')
await M('D: the old six-argument recorder left behind', 'DROP FUNCTION IF EXISTS public.record_data_job_run(text, text, text, text, text, timestamptz);', 'SELECT 1;', 'exactly once')
await M('D: validator accepts n = 0', 'v_num < 1 OR v_num > 999', 'v_num < 0 OR v_num > 999', 'validator accepts')
await M('D: validator accepts a 51-item list', 'jsonb_array_length(p) > 50', 'jsonb_array_length(p) > 51', 'item limit')
await M('D: validator accepts 30 Feb', 'WHEN 2 THEN 28 + (', 'WHEN 2 THEN 30 + (', 'validator accepts')
await M('D: renderer: needs-action threshold moved', 'IF v_d >= 3 THEN', 'IF v_d >= 4 THEN', 'renderer, outside, 3 days')
await M('D: renderer: outside no longer first', '((a.x->>\'kind\' = \'outside\') = (g = 0))', '((a.x->>\'kind\' = \'outside\') = (g = 1))', 'renderer')
await M('D: renderer: truncation drops the count', "' · …+' || (v_total - k)", "' · …'", 'renderer truncation')
await M('D: recorder: an invalid list is dropped instead of marked', `v_checks := '[{"check":"setup","code":"unlisted_check","kind":"ada"}]'::jsonb;`, 'v_checks := NULL;', 'must store the marker')
await M('D: recorder: stores checks for an ok run', "IF p_outcome = 'failed' AND p_checks IS NOT NULL", 'IF p_checks IS NOT NULL', 'data_job_runs_checks_check')
await M('D: the CHECK no longer demands outcome failed', "CHECK (checks IS NULL OR (outcome = 'failed' AND public.data_job_checks_valid(checks)))", 'CHECK (checks IS NULL OR public.data_job_checks_valid(checks))', 'on an ok run')
await M('D: a label row for a code the spec lacks', "('watchdog_could_not_run',", "('zz_no_such_code',", 'violates check constraint')
await M('D: watchdog loses the 24 h shape', "v_alerted < p_now - interval '24 hours'", "v_alerted < p_now - interval '240 hours'", 'lacks an expected code shape')
await M('D: watchdog loses the 300 cap on the text', "v_fchk[v_j], p_now, v_room - 3", 'v_fchk[v_j], p_now, 1000', 'lacks an expected code shape')
await M('D: watchdog loses its changed line', "(v_key || ': changed')", "(v_key || ': failed')", 'lacks an expected code shape')
await M('D: watchdog no longer SECURITY DEFINER', ' LANGUAGE plpgsql\n SECURITY DEFINER\n SET search_path TO \'public\'\nAS $function$\nDECLARE\n  v_ov', ' LANGUAGE plpgsql\n SET search_path TO \'public\'\nAS $function$\nDECLARE\n  v_ov', 'SECURITY DEFINER set must be exactly the watchdog')
await M('D: watchdog left callable by service_role', 'REVOKE ALL ON FUNCTION public.data_jobs_watchdog(timestamptz) FROM PUBLIC, anon, authenticated, service_role;', 'GRANT EXECUTE ON FUNCTION public.data_jobs_watchdog(timestamptz) TO service_role;', 'EXECUTE-able by a role other than its owner')

console.log('── a broken watchdog must read differently from the real one (behaviour mutants, measured from outside)')
const behave = async (label, from, to) => {
  const d = await freshDb(SEED)
  for (const f of [R1, A, B, C]) assert.ok((await run(d, read(f).replace(/^NOTIFY pgrst.*$/m, ''))).ok)
  const r = await run(d, mut(read(D), from, to).replace(/^NOTIFY pgrst.*$/m, ''))
  if (!r.ok) { t(`red-first ${label}`, 'caught', 'caught'); return }
  const got = await scenario(d)
  const diff = Object.keys(EXPECT).filter(k => JSON.stringify(got[k]) !== JSON.stringify(EXPECT[k]))
  t(`red-first ${label}`, diff.length ? 'caught' : 'NOT caught: the scenario read the same', 'caught')
}
await behave('findings sized before the other lines are known', "    v_room := v_room - char_length(v_lines[v_i]);\n  END LOOP;\n  FOR v_j", "    NULL;\n  END LOOP;\n  FOR v_j")
await behave('no changed branch', "AND v_sig IS DISTINCT FROM v_lastchk THEN\n      v_line := (v_key || ': changed');", "AND false THEN\n      v_line := (v_key || ': changed');")
await behave('text never cut to the cap', "v_fchk[v_j], p_now, v_room - 3", 'v_fchk[v_j], p_now, 100000')
await behave('last_checks kept after recovery', "ELSE NULL END;\n    v_line := NULL;", "ELSE v_lastchk END;\n    v_line := NULL;")
await behave('checks read from the latest-finished run, not the run the overview judged', "j.started_at = (e->'last_run'->>'started_at')::timestamptz AND j.outcome = 'failed'\n       ORDER BY j.id DESC LIMIT 1;", "j.outcome <> 'skipped_paused'\n       ORDER BY j.finished_at DESC, j.id DESC LIMIT 1;")
await behave('signature ignores kind', "((x->>'code') || ':' || (x->>'kind'))", "(x->>'code')")

console.log('── supabase/verify_schema.sql H tokens 1205 / 1210 / 1218 / 1250, evaluated as the file writes them')
{
  const VS = readFileSync(process.env.VERIFY_SCHEMA || rel('../supabase/verify_schema.sql'), 'utf8')
  const slice = (from, to) => { const x = VS.indexOf(from), y = VS.indexOf(to, x + 1); assert.ok(x >= 0 && y > x, 'verify_schema anchors missing: ' + from); return VS.slice(x, y) }
  const tokq = sl => `SELECT m, label, ok FROM (SELECT ''::text m, ''::text label, false ok WHERE false\n${sl}) z`
  const T = n => tokq(slice(`    -- ${n}-BEGIN`, `    -- ${n}-END`))
  const [T05, T10, T18, T50] = [1205, 1210, 1218, 1250].map(T)
  const oks = async (d, sql) => (await d.query(sql)).rows.map(r => r.ok)
  const dC = await build(3), dD = await build(4)
  t('1250 tokens before D: four, all false, no error', await oks(dC, T50), [false, false, false, false])
  t('1250 tokens after D: all true', await oks(dD, T50), [true, true, true, true])
  t('1205 tokens after D (the record_data_job_run clauses moved): all true', await oks(dD, T05), [true, true, true, true])
  t('1210 tokens after D: all true', await oks(dD, T10), Array(7).fill(true))
  t('1218 tokens after D (the English shapes survive the checks edit): both true', await oks(dD, T18), [true, true])
  const tk = async (label, sql, want) => { const d = await build(4); assert.ok((await run(d, sql)).ok, `${label}: mutant did not apply`); t(`MUTANT ${label}, 1250 tokens`, await oks(d, T50), want) }
  await tk('labels: RLS off', 'ALTER TABLE public.data_job_check_labels DISABLE ROW LEVEL SECURITY', [false, true, true, true])
  await tk('labels: a policy', 'CREATE POLICY p ON public.data_job_check_labels FOR SELECT TO authenticated USING (true)', [false, true, true, true])
  await tk('labels: service_role can read', 'GRANT SELECT ON public.data_job_check_labels TO service_role', [false, true, true, true])
  await tk('text(): service_role can call', 'GRANT EXECUTE ON FUNCTION public.data_job_checks_text(jsonb, timestamptz, int) TO service_role', [true, false, true, true])
  await tk('record(): anon can call', 'GRANT EXECUTE ON FUNCTION public.record_data_job_run(text, text, text, text, text, timestamptz, jsonb) TO anon', [true, false, true, true])
  await tk('spec(): PUBLIC can call', 'GRANT EXECUTE ON FUNCTION public.data_job_check_spec() TO PUBLIC', [true, false, true, true])
  await tk('the six-argument recorder is back (an overload)', 'CREATE FUNCTION public.record_data_job_run(text, text, text, text, text, timestamptz) RETURNS bigint LANGUAGE sql AS $$ SELECT 1::bigint $$', [true, false, true, true])
  await tk('a label for a code the spec lacks is impossible, so a label goes missing', "DELETE FROM public.data_job_check_labels WHERE code = 'hotels_list_old'", [true, true, false, true])
  await tk('the CHECK is dropped', 'ALTER TABLE public.data_job_runs DROP CONSTRAINT data_job_runs_checks_check', [false, true, true, true])
}

console.log(fail ? `FAIL (${fail})` : 'ALL PASS')
process.exit(fail ? 1 : 0)
