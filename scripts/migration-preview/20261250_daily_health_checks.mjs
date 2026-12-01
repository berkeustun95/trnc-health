// Preview for 20261250_daily_health_checks.sql: the REAL push texts the Data jobs alert will carry.
//   node scripts/migration-preview.mjs 20261250_daily_health_checks.sql     (the dry run of supabase-migrate prints this)
// Everything below is FIXTURE data. No production data, no network: the chain 20261205 -> 20261210 -> 20261211 -> 20261218 ->
// 20261250 is applied to a throwaway Supabase-shaped Postgres (PGlite, PostgreSQL 18; scripts/migration-harness.mjs) and the
// REAL data_jobs_watchdog(p_now) from that file renders each notice. Titles and bodies are printed as stored.
// The setup block (seed, chain loader) is a copy of scripts/test-daily-health-checks-sql.mjs; keep them in step.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { freshDb } from '../migration-harness.mjs'

const rel = p => fileURLToPath(new URL(p, import.meta.url))

const MIG = rel('../../supabase/migrations/')
const FILES = readdirSync(MIG)
const A = FILES.find(f => /^\d+_data_jobs_switches\.sql$/.test(f))
const B = FILES.find(f => /^\d+_data_jobs_watchdog\.sql$/.test(f))
const C = FILES.find(f => /^\d+_admin_alerts_english\.sql$/.test(f))
const D = '20261250_daily_health_checks.sql'
assert.ok(A && B && C && FILES.includes(D), 'R2 files, the English-text file or the daily-health checks file not found')
const read = f => readFileSync(MIG + f, 'utf8')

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
const MANYSQL = `SELECT jsonb_agg(jsonb_build_object('check', 'hotels', 'code', k, 'kind', 'ada') ORDER BY k)::text AS j FROM (SELECT key AS k FROM jsonb_each(data_job_check_spec()->'codes') WHERE value->'kinds' ? 'ada' AND (value->>'n') = 'false' AND (value->>'old') = 'false' ORDER BY key LIMIT 30) z`

// ── the fixture clock: every run and every tick is stamped from here, so the output does not change from day to day ──
const NOW = Date.parse('2026-12-02T10:00:00Z')              // a Wednesday, 13:00 Famagusta
const at = ms => new Date(ms).toISOString()
const H = 3600e3
const db = await freshDb(SEED)
for (const f of [R1, A, B, C, D]) {
  const r = await run(db, read(f).replace(/^NOTIFY pgrst.*$/m, ''))
  assert.ok(r.ok, `${f} must apply in the fixture database: ${r.msg}`)
}
const rows = async sql => (await db.query(sql)).rows
const reset = () => db.exec('DELETE FROM notifications; DELETE FROM push_log; DELETE FROM net.calls; DELETE FROM data_job_runs; DELETE FROM data_jobs_alert_state')
const failedRun = (when, checks) => db.exec(`INSERT INTO data_job_runs (job_key, started_at, finished_at, outcome, error_class, source, checks) VALUES ('daily-health', '${at(when - 60e3)}', '${at(when)}', 'failed', 'x', 'github', ${checks ? `'${JSON.stringify(checks)}'::jsonb` : 'NULL'})`)
const okRun = when => db.exec(`INSERT INTO data_job_runs (job_key, started_at, finished_at, outcome, source) VALUES ('daily-health', '${at(when - 60e3)}', '${at(when)}', 'ok', 'github')`)
const tick = async when => {
  await db.exec('DELETE FROM notifications; DELETE FROM push_log; DELETE FROM net.calls')
  // every other job is healthy at this tick, so the notice shows daily-health alone (the other jobs are not the subject)
  await db.exec(`INSERT INTO data_job_runs (job_key, started_at, finished_at, outcome, source) SELECT key, '${at(when - 120e3)}', '${at(when - 60e3)}', 'ok', 'github' FROM data_jobs WHERE key <> 'daily-health'`)
  await db.exec(`DELETE FROM cron.job_run_details; INSERT INTO cron.job_run_details (jobid, status, start_time, end_time, return_message) SELECT jobid, 'succeeded', '${at(when - 120e3)}', '${at(when - 60e3)}', '1 row' FROM cron.job WHERE active`)
  await db.exec(`SELECT public.data_jobs_watchdog('${at(when)}'::timestamptz)`)
  return rows(`SELECT title, body FROM notifications WHERE user_id = '${ADMIN}' ORDER BY created_at, id`)
}
let missing = 0
const show = (when, label, got, silent) => {
  console.log(`  ${label} (fixture clock ${at(when).slice(0, 16).replace('T', ' ')} UTC)`)
  if (silent) {
    if (got.length) { missing++; console.log('    SENT SOMETHING, but this step must stay silent: preview failure') } else console.log('    (no notification: silent by design, the same set is not re-sent)')
    return
  }
  if (!got.length) { missing++; console.log('    NO NOTIFICATION: the scenario produced nothing, which is a preview failure') }
  for (const n of got) console.log(`    title: ${n.title}\n    body : ${n.body}   [${[...n.body].length} chars]`)
}
const scenario = async (name, steps) => {
  console.log(`\n${name}`)
  await reset()
  for (const [when, label, before, silent] of steps) { if (before) await before(); show(when, label, await tick(when), silent) }
}
const D1 = (n) => at(NOW - n * 24 * H).slice(0, 10)

console.log('FIXTURES ONLY. No production data, no network. Rendered by data_jobs_watchdog() from supabase/migrations/20261250_daily_health_checks.sql')
console.log('in PGlite (PostgreSQL 18; production is older, text rendering is the same). One fixture admin. Titles and bodies exactly as stored.')

await scenario('1. no codes (an old recorder, or a check that says nothing): the line is exactly as today', [
  [NOW, 'daily-health fails', () => failedRun(NOW - 5 * 60e3, null)]])

await scenario('2. ADA-side: something on our side to fix', [
  [NOW, 'Duyurular fetched fine but found nothing new', () => failedRun(NOW - 5 * 60e3, [{ check: 'duyurular_health', code: 'duyurular_no_new_fetch_ok', kind: 'ada', at: D1(6) }])]])

await scenario('3. outside, within 2 days: not ours, nothing to do yet', [
  [NOW, 'seven Duyurular sites down since yesterday', () => failedRun(NOW - 5 * 60e3, [{ check: 'duyurular_health', code: 'duyurular_many_down', kind: 'outside', n: 7, since: D1(1) }])]])

await scenario('4. outside, still red: first alert, then the 24 h re-alert once 3 days have passed (needs action)', [
  [NOW - 25 * H, 'first alert, down since 2 days', () => failedRun(NOW - 25 * H - 5 * 60e3, [{ check: 'duyurular_health', code: 'duyurular_many_down', kind: 'outside', n: 7, since: D1(3) }])],
  [NOW, 'the 24 h "still failed" re-alert, the 3rd day', null]])

await scenario('5. by hand: an old event that stays until someone clears it', [
  [NOW, 'duty push batch event (clears by hand) + admin alerts below 95% (clears on a date)', () => failedRun(NOW - 5 * 60e3, [
    { check: 'duty_send_once', code: 'duty_send_once', kind: 'ada', old_from: D1(9), clears_on: 'by_hand' },
    { check: 'notify', code: 'notify_below', kind: 'ada', old_from: D1(4), clears_on: D1(-3) }])]])

const MIXED = [
  { check: 'duyurular_health', code: 'duyurular_many_down', kind: 'outside', n: 7, since: D1(1) },
  { check: 'hotels', code: 'hotels_list_old', kind: 'ada' },
  { check: 'duty_send_once', code: 'duty_send_once', kind: 'ada', old_from: D1(9), clears_on: 'by_hand' }]
await scenario('6. mixed, then the list changes while still red: a "changed" notice, not silence', [
  [NOW - 2 * H, 'first alert, three findings', () => failedRun(NOW - 2 * H - 5 * 60e3, MIXED)],
  [NOW - H, 'next run, same findings: nothing is sent', () => failedRun(NOW - H - 5 * 60e3, MIXED), true],
  [NOW, 'next run, a different set (hotels fixed, Novest sync stale)', () => failedRun(NOW - 5 * 60e3, [MIXED[0], { check: 'novest_health', code: 'novest_sync_stale', kind: 'ada' }, MIXED[2]])]])

const MANY = JSON.parse((await rows(MANYSQL))[0].j)
await scenario('7. a long list: the body is capped at 300 characters and says how many are left', [
  [NOW, `${MANY.length} ADA-side findings at once`, () => failedRun(NOW - 5 * 60e3, MANY)]])

await scenario('8. recovered: the next run is green', [
  [NOW - H, 'daily-health fails', () => failedRun(NOW - H - 5 * 60e3, MIXED)],
  [NOW, 'the next run is ok', () => okRun(NOW - 5 * 60e3)]])

console.log(missing ? `\nPREVIEW FAILED: ${missing} scenario(s) behaved wrongly (see above)` : '\nPreview ok: all 8 scenarios behaved as shown (one step is silent by design).')
process.exit(missing ? 1 : 0)
