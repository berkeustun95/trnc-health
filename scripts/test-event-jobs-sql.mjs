// 20261276 (supabase/migrations/20261276_event_jobs_data_jobs.sql): event-reminders and purge-event-going join the Data jobs registry.
// Against a Supabase-shaped Postgres (scripts/migration-harness.mjs; PGlite = PostgreSQL 18, prod is older). By hand (CPU-heavy: take the suite lock):
//   node scripts/test-event-jobs-sql.mjs
// Order, as supabase-migrate applies them: 20261205, 20261210, 20261211, 20261218, 20261228, 20261250, 20261253, 20261273, then the new file.
// event_reminder_runs is the REAL CREATE TABLE of 20261261, cut out of that file at run time; both cron jobs are seeded as 20261262 leaves them.
// RED-FIRST: every scenario runs on the database as it is today (BEFORE: 20261273 applied, the new file not) and again AFTER; both are printed.
// Evidence of: the overview's state for the two new keys at chosen instants (p_now is passed in), the watchdog's notice line, the global
// "every cron job has one data_jobs row" rule on both sides, 20261275's own final check turning from red to green, who can execute what.
// NOT evidence of: pg_cron / pg_net / Vault on the real database (stubs), PG 17 renderings, the Edge Function (supabase/functions/send-event-reminders).
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { freshDb, asRole } from './migration-harness.mjs'

const rel = p => fileURLToPath(new URL(p, import.meta.url))
const MIG = rel('../supabase/migrations/')
const FILES = readdirSync(MIG)
const NEW = FILES.find(f => /^\d+_event_jobs_data_jobs\.sql$/.test(f))
assert.ok(NEW, '20261276 file not found')
const PRE = ['20261205_data_jobs.sql', '20261210_data_jobs_switches.sql', '20261211_data_jobs_watchdog.sql', '20261218_admin_alerts_english.sql',
  '20261228_live_scores_ktff.sql', '20261250_daily_health_checks.sql', '20261253_daily_health_item_names.sql', '20261273_ktff_freshness.sql']
const FOLLOW = '20261275_ktff_follow.sql'
for (const f of [...PRE, FOLLOW, '20261261_event_going.sql']) assert.ok(FILES.includes(f), f + ' missing')
const read = f => readFileSync(MIG + f, 'utf8')

let fail = 0
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  ${ok ? '✓' : '✗'} ${name}: ${JSON.stringify(got)}${ok ? '' : `  WANT ${JSON.stringify(want)}`}`)
}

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

const stripN = s => s.replace(/^NOTIFY pgrst.*$/m, '')
const run = async (db, sql) => {
  const notices = []
  try { await db.exec(sql, { onNotice: n => notices.push(n.message) }); return { ok: true, notices } }
  catch (e) { return { ok: false, notices, msg: String(e.message || e).split('\n')[0] } }
}
const build = async (withNew, newText = null) => {
  const db = await freshDb(SEED)
  for (const f of PRE) { const r = await run(db, stripN(read(f))); if (!r.ok) throw new Error(`${f}: ${r.msg}`) }
  await db.exec("INSERT INTO public.ktff_leagues (league_id, name_tr) VALUES (1, 'test league')")
  // 20261262 comes after every PRE file (and after 20261205's own coverage check): its two jobs arrive with no data_jobs row, as on production
  await db.exec(`INSERT INTO cron.job (jobname, schedule, command) VALUES ('event-reminders', '${evSched('event-reminders')}', 'SELECT 1'), ('purge-event-going', '${evSched('purge-event-going')}', 'SELECT 1');`)
  if (withNew) { const r = await run(db, stripN(newText ?? read(NEW))); if (!r.ok) throw new Error(`${NEW}: ${r.msg}`); db.__notices = r.notices }
  return db
}

const P = '2030-06-15 12:00:00+00'
const EVK = 'event-reminders', PUR = 'purge-event-going'
const agoMin = m => `'${P}'::timestamptz - interval '${m} minutes'`
const resetTo = async db => {
  await db.exec(`DELETE FROM public.event_reminder_runs; DELETE FROM cron.job_run_details WHERE jobid IN (SELECT jobid FROM cron.job WHERE jobname IN ('${PUR}'));
    UPDATE public.data_jobs SET records_expected_from = ${agoMin(60 * 24 * 30)} WHERE key IN ('${EVK}', '${PUR}');`)
}
const stateRow = async (db, key) => (await db.query(`SELECT e->>'state' s, (e->>'attention')::boolean a, e->'last_run'->>'outcome' o, e->'last_run'->>'error_class' c
  FROM jsonb_array_elements(public.data_jobs_overview('${P}')) e WHERE e->>'key' = '${key}'`)).rows[0]
const evState = async (db, runs, from) => {
  await resetTo(db)
  if (from != null) await db.exec(`UPDATE public.data_jobs SET records_expected_from = ${agoMin(from)} WHERE key = '${EVK}'`)
  for (const r of runs) await db.exec(`INSERT INTO public.event_reminder_runs (started_at, finished_at, outcome) VALUES (${agoMin(r.ago)}, ${r.fin === false ? 'NULL' : agoMin(r.ago)}, '${r.outcome}')`)
  return stateRow(db, EVK)
}
const purState = async (db, runs, from) => {
  await resetTo(db)
  if (from != null) await db.exec(`UPDATE public.data_jobs SET records_expected_from = ${agoMin(from)} WHERE key = '${PUR}'`)
  for (const r of runs) await db.exec(`INSERT INTO cron.job_run_details (jobid, status, start_time, end_time) SELECT jobid, '${r.status}', ${agoMin(r.ago * 60)}, ${agoMin(r.ago * 60)} + interval '2 seconds' FROM cron.job WHERE jobname = '${PUR}'`)
  return stateRow(db, PUR)
}

// A scenario: runs = [{ago minutes, outcome, fin?}]; wants as [state, last_run outcome, error_class]
const EV_SC = [
  { id: 'a', name: 'nothing_due 20 min ago', runs: [{ ago: 20, outcome: 'nothing_due' }], want: ['ok', 'ok', null] },
  { id: 'a2', name: 'sent 5 min ago', runs: [{ ago: 5, outcome: 'sent' }], want: ['ok', 'ok', null] },
  { id: 'b', name: 'nothing_due 61 min ago, nothing newer', runs: [{ ago: 61, outcome: 'nothing_due' }], want: ['stale', 'ok', null] },
  { id: 'b2', name: 'nothing_due 59 min ago (not yet)', runs: [{ ago: 59, outcome: 'nothing_due' }], want: ['ok', 'ok', null] },
  { id: 'c1', name: 'push_failed 5 min ago', runs: [{ ago: 30, outcome: 'nothing_due' }, { ago: 5, outcome: 'push_failed' }], want: ['failed', 'failed', 'push_failed'] },
  { id: 'c2', name: 'partial 5 min ago', runs: [{ ago: 30, outcome: 'nothing_due' }, { ago: 5, outcome: 'partial' }], want: ['failed', 'failed', 'partial'] },
  { id: 'c3', name: 'events_query_failed', runs: [{ ago: 30, outcome: 'sent' }, { ago: 5, outcome: 'events_query_failed' }], want: ['failed', 'failed', 'events_query_failed'] },
  { id: 'c4', name: 'going_query_failed', runs: [{ ago: 30, outcome: 'sent' }, { ago: 5, outcome: 'going_query_failed' }], want: ['failed', 'failed', 'going_query_failed'] },
  { id: 'c5', name: 'profiles_query_failed', runs: [{ ago: 30, outcome: 'sent' }, { ago: 5, outcome: 'profiles_query_failed' }], want: ['failed', 'failed', 'profiles_query_failed'] },
  { id: 'c6', name: 'claim_failed', runs: [{ ago: 30, outcome: 'sent' }, { ago: 5, outcome: 'claim_failed' }], want: ['failed', 'failed', 'claim_failed'] },
  { id: 'c7', name: 'a failure healed by the next tick (failed 20 min ago, nothing_due 5 min ago)', runs: [{ ago: 20, outcome: 'push_failed' }, { ago: 5, outcome: 'nothing_due' }], want: ['ok', 'ok', null] },
  { id: 'd1', name: 'running 5 min ago (unfinished), ok 20 min ago', runs: [{ ago: 20, outcome: 'nothing_due' }, { ago: 5, outcome: 'running', fin: false }], want: ['ok', 'running', null] },
  { id: 'd2', name: 'running 14 min ago, ok 30 min ago (still inside the 15 min cut-off)', runs: [{ ago: 30, outcome: 'nothing_due' }, { ago: 14, outcome: 'running', fin: false }], want: ['ok', 'running', null] },
  { id: 'd3', name: 'running 16 min ago, nothing newer, ok 30 min ago', runs: [{ ago: 30, outcome: 'nothing_due' }, { ago: 16, outcome: 'running', fin: false }], want: ['failed', 'running', 'cut_off'] },
  { id: 'e', name: 'off_sale_capped 5 min ago (the designed brake)', runs: [{ ago: 5, outcome: 'off_sale_capped' }], want: ['ok', 'ok', null] },
  { id: 'e2', name: 'off_sale_capped every tick for an hour: still ok', runs: [{ ago: 50, outcome: 'off_sale_capped' }, { ago: 35, outcome: 'off_sale_capped' }, { ago: 20, outcome: 'off_sale_capped' }, { ago: 5, outcome: 'off_sale_capped' }], want: ['ok', 'ok', null] },
  { id: 'f1', name: 'no record, grace 5 min', runs: [], from: 5, want: ['no_record', undefined, undefined] },
  { id: 'f2', name: 'no record, 61 min after the grace start', runs: [], from: 61, want: ['stale', undefined, undefined] },
]
const PUR_SC = [
  { id: 'p1', name: 'last succeeded 30 h ago', runs: [{ ago: 30, status: 'succeeded' }], want: ['ok', 'ok', null] },
  { id: 'p2', name: 'last succeeded 36 h ago minus 1 min', runs: [{ ago: 35.98, status: 'succeeded' }], want: ['ok', 'ok', null] },
  { id: 'p3', name: 'last succeeded 37 h ago', runs: [{ ago: 37, status: 'succeeded' }], want: ['stale', 'ok', null] },
  { id: 'p4', name: 'last run failed 2 h ago, succeeded 26 h ago', runs: [{ ago: 26, status: 'succeeded' }, { ago: 2, status: 'failed' }], want: ['failed', 'failed', 'sql_failed'] },
  { id: 'p5', name: 'no record, grace 5 min', runs: [], from: 5, want: ['no_record', undefined, undefined] },
  { id: 'p6', name: 'no record, 37 h after the grace start', runs: [], from: 37 * 60, want: ['stale', undefined, undefined] },
]
const stripAttn = r => [r.s, r.o, r.c]
const scenarioRows = async db => {
  const out = []
  for (const sc of EV_SC) out.push([`ev ${sc.id}`, stripAttn(await evState(db, sc.runs, sc.from)), sc.want])
  for (const sc of PUR_SC) out.push([`pu ${sc.id}`, stripAttn(await purState(db, sc.runs, sc.from)), sc.want])
  return out
}
const mismatches = rows => rows.filter(([, got, want]) => JSON.stringify(got) !== JSON.stringify(want.map(x => x === undefined ? null : x)))

console.log('── building BEFORE (20261273 applied, the new file not) and AFTER; AFTER applies the file\'s own in-transaction assertions')
const dbB = await build(false)
const dbA = await build(true)
console.log('  ✓ both databases built, the new file\'s own assertions passed')
console.log('  notices the file printed (job names and states only):')
for (const n of dbA.__notices) console.log('    ·', n)
t('the notices carry no uuid', dbA.__notices.filter(n => /[0-9a-f]{8}-[0-9a-f]{4}/.test(n)), [])

console.log('── the problem itself (BEFORE): the global rule 20261275 ends on is red with exactly the two names')
const globalCheck = db => db.query(`SELECT count(*)::int n, string_agg(j.jobname, ', ' ORDER BY j.jobname) names FROM cron.job j
  WHERE (SELECT count(*) FROM public.data_jobs d WHERE j.jobname = ANY (d.cron_jobnames)) IS DISTINCT FROM 1`).then(r => r.rows[0])
t('BEFORE: cron jobs without exactly one data_jobs row', await globalCheck(dbB), { n: 2, names: 'event-reminders, purge-event-going' })
t('AFTER: none', await globalCheck(dbA), { n: 0, names: null })
t('AFTER: both rows, one cron job each, not switchable', (await dbA.query(`SELECT key, runner, kind, switchable, cardinality(cron_jobnames) c, extract(epoch FROM expected_every)::int s, sort FROM public.data_jobs WHERE key IN ('${EVK}', '${PUR}') ORDER BY key`)).rows,
  [{ key: EVK, runner: 'cron_http', kind: 'push', switchable: false, c: 1, s: 3600, sort: 36 }, { key: PUR, runner: 'cron_sql', kind: 'retention', switchable: false, c: 1, s: 129600, sort: 52 }])
t('BEFORE: no such rows', (await dbB.query(`SELECT count(*)::int n FROM public.data_jobs WHERE key IN ('${EVK}', '${PUR}')`)).rows[0].n, 0)

console.log('── 20261275 (UNCHANGED) on both sides: the real final check')
{
  const b = await build(false), a = await build(true)
  const rb = await run(b, stripN(read(FOLLOW)))
  t('BEFORE: 20261275 rolls back on its last check, naming the count', rb.ok ? 'applied' : rb.msg, '2 cron job(s) lack exactly one data_jobs row')
  const ra = await run(a, stripN(read(FOLLOW)))
  t('AFTER: 20261275 applies (its own assertions pass)', ra.ok ? 'applied' : ra.msg, 'applied')
  t('AFTER 1276 + 1275: every cron job still has one row', await globalCheck(a), { n: 0, names: null })
}

console.log('── right after the apply: neither key reads stale')
t('state of both keys at now() right after the apply', await (async () => {
  const b = await build(true)
  const r = (await b.query(`SELECT e->>'key' k, e->>'state' s FROM jsonb_array_elements(public.data_jobs_overview(now())) e WHERE e->>'key' IN ('${EVK}', '${PUR}') ORDER BY 1`)).rows
  return r.map(x => x.s !== 'stale' && ['no_record', 'ok'].includes(x.s))
})(), [true, true])
t('and at 59 min with no record at all (grace not over)', await (async () => {
  const b = await build(true)
  const r = (await b.query(`SELECT e->>'key' k, e->>'state' s FROM jsonb_array_elements(public.data_jobs_overview(now() + interval '59 minutes')) e WHERE e->>'key' = '${EVK}'`)).rows
  return r[0].s
})(), 'no_record')
t('the file is re-runnable (second apply ok, still exactly two rows)', await (async () => {
  const b = await build(true)
  const r = await run(b, stripN(read(NEW)))
  return [r.ok, (await b.query(`SELECT count(*)::int n FROM public.data_jobs WHERE key IN ('${EVK}', '${PUR}')`)).rows[0].n]
})(), [true, 2])

console.log('── scenarios: state / last outcome / error_class of each new key from data_jobs_overview(p_now), AFTER')
const rowsA = await scenarioRows(dbA)
for (const [id, got, want] of rowsA) {
  const ok = JSON.stringify(got) === JSON.stringify(want.map(x => x === undefined ? null : x))
  if (!ok) fail++
  console.log(`  ${ok ? '✓' : '✗'} ${id.padEnd(6)} ${JSON.stringify(got)}${ok ? '' : `  WANT ${JSON.stringify(want)}`}`)
}
console.log('── the same scenarios BEFORE (red: the keys do not exist, so every state is missing)')
{
  const none = (await dbB.query(`SELECT count(*)::int n FROM jsonb_array_elements(public.data_jobs_overview('${P}')) e WHERE e->>'key' IN ('${EVK}', '${PUR}')`)).rows[0].n
  t('BEFORE: the overview has no element for either key', none, 0)
}
t('attention: failed and stale carry true, ok carries false', await (async () => {
  const f = await evState(dbA, [{ ago: 5, outcome: 'push_failed' }]), s = await evState(dbA, [{ ago: 61, outcome: 'nothing_due' }]), o = await evState(dbA, [{ ago: 5, outcome: 'nothing_due' }])
  return [f.a, s.a, o.a]
})(), [true, true, false])
t('an outcome the table would not allow today reads failed / unknown_outcome (CHECK dropped in a scratch db)', await (async () => {
  const d = await build(true)
  await d.exec(`ALTER TABLE public.event_reminder_runs DROP CONSTRAINT event_reminder_runs_outcome_check`)
  await d.exec(`INSERT INTO public.event_reminder_runs (started_at, finished_at, outcome) VALUES (${agoMin(5)}, ${agoMin(5)}, 'zzz_new_outcome')`)
  const r = await stateRow(d, EVK)
  return [r.s, r.o, r.c]
})(), ['failed', 'failed', 'unknown_outcome'])
t('the data_job_runs arm adds nothing for event-reminders (cron_http joins it, but the function writes no row there)', (await dbA.query(`SELECT count(*)::int n FROM public.data_job_runs WHERE job_key = '${EVK}'`)).rows[0].n, 0)

console.log('── every other key reads the same BEFORE (20261273 body) and AFTER, on the same fixture')
{
  const fixture = `
    INSERT INTO public.duty_push_runs (started_at, finished_at, outcome) VALUES (${agoMin(100)}, ${agoMin(100)}, 'sent'), (${agoMin(40)}, ${agoMin(40)}, 'push_failed');
    INSERT INTO public.weekend_digest_runs (started_at, finished_at, outcome, mode) VALUES (${agoMin(300)}, ${agoMin(300)}, 'sent', 'all');
    INSERT INTO public.data_job_runs (job_key, started_at, finished_at, outcome, source) VALUES ('daily-health', ${agoMin(60)}, ${agoMin(59)}, 'ok', 'github'), ('live-scores-ktff', ${agoMin(20)}, ${agoMin(19)}, 'ok', 'edge');
    INSERT INTO cron.job_run_details (jobid, status, start_time, end_time) SELECT jobid, 'succeeded', ${agoMin(90)}, ${agoMin(90)} FROM cron.job WHERE jobname IN ('expire-vehicles', 'purge-oli-messages');
    INSERT INTO cron.job_run_details (jobid, status, start_time, end_time) SELECT jobid, 'failed', ${agoMin(30)}, ${agoMin(30)} FROM cron.job WHERE jobname = 'featured-expiry-reminder';`
  await dbB.exec(fixture); await dbA.exec(fixture)
  const q = async db => (await db.query(`SELECT e->>'key' k, e::text j FROM jsonb_array_elements(public.data_jobs_overview('${P}')) e WHERE e->>'key' NOT IN ('${EVK}', '${PUR}') ORDER BY 1`)).rows
  const qa = await q(dbA), qb = await q(dbB)
  t('the other jobs: every element identical (whole JSON), same count', [JSON.stringify(qa) === JSON.stringify(qb), qa.length === qb.length, qa.length > 20], [true, true, true])
  const states = (await dbA.query(`SELECT e->>'state' s, count(*)::int n FROM jsonb_array_elements(public.data_jobs_overview('${P}')) e WHERE e->>'key' NOT IN ('${EVK}', '${PUR}') GROUP BY 1 ORDER BY 1`)).rows
  console.log('    (states among the other jobs on the fixture, so the comparison is not all one value:', JSON.stringify(states) + ')')
  t('the fixture reaches more than one state', states.length > 1, true)
  t('overview elements keep 15 keys, for old and new keys', (await dbA.query(`SELECT DISTINCT (SELECT count(*) FROM jsonb_object_keys(e))::int n FROM jsonb_array_elements(public.data_jobs_overview('${P}')) e`)).rows, [{ n: 15 }])
  t('the new rows come after live-scores-ktff-style pushes by sort: keys in order', (await dbA.query(`SELECT string_agg(e->>'key', ',') k FROM (SELECT e FROM jsonb_array_elements(public.data_jobs_overview('${P}')) WITH ORDINALITY x(e, i) WHERE e->>'key' IN ('${EVK}', '${PUR}') ORDER BY i) y`)).rows[0].k, `${EVK},${PUR}`)
}

console.log('── the watchdog notice names them')
const watch = async (db, key, runs, kind, from) => {
  if (kind === 'ev') await evState(db, runs, from); else await purState(db, runs, from)
  // every other job is put inside its grace so the notice (300 characters, then "…+n") carries only the key under test
  await db.exec(`UPDATE public.data_jobs SET records_expected_from = '${P}' WHERE key NOT IN ('${EVK}', '${PUR}');
    DELETE FROM public.notifications; DELETE FROM public.push_log; DELETE FROM net.calls; DELETE FROM public.data_jobs_alert_state`)
  const r = await run(db, `SELECT public.data_jobs_watchdog('${P}')`)
  if (!r.ok) return { err: r.msg }
  const rows = (await db.query(`SELECT body FROM public.notifications WHERE type = 'admin_alert'`)).rows
  return [...new Set(rows.flatMap(x => String(x.body).split('\n')))].filter(l => l.startsWith(key))
}
t('event-reminders stale: the line "event-reminders: stale"', await watch(dbA, EVK, [{ ago: 61, outcome: 'nothing_due' }], 'ev'), [`${EVK}: stale`])
t('event-reminders failed (push_failed): the line "event-reminders: failed"', await watch(dbA, EVK, [{ ago: 20, outcome: 'nothing_due' }, { ago: 5, outcome: 'push_failed' }], 'ev'), [`${EVK}: failed`])
t('event-reminders healthy (nothing_due 20 min ago): no event-reminders line', await watch(dbA, EVK, [{ ago: 20, outcome: 'nothing_due' }], 'ev'), [])
t('event-reminders off_sale_capped: no line (a designed state)', await watch(dbA, EVK, [{ ago: 5, outcome: 'off_sale_capped' }], 'ev'), [])
t('purge-event-going stale (37 h): the line "purge-event-going: stale"', await watch(dbA, PUR, [{ ago: 37, status: 'succeeded' }], 'pu'), [`${PUR}: stale`])
t('purge-event-going ok (30 h): no line', await watch(dbA, PUR, [{ ago: 30, status: 'succeeded' }], 'pu'), [])

console.log('── who can execute / read what (each denial beside a positive control)')
const denied = r => (!r.ok && /permission denied/.test(r.msg)) ? 'denied' : (r.ok ? 'ALLOWED' : r.msg)
for (const role of ['anon', 'authenticated', 'service_role']) t(`${role} cannot call data_jobs_overview`, denied(await asRole(dbA, role, role === 'authenticated' ? ADMIN : null, `SELECT public.data_jobs_overview()`)), 'denied')
t('owner can (positive control)', (await asRole(dbA, null, null, `SELECT public.data_jobs_overview()`)).ok, true)
for (const role of ['anon', 'authenticated']) t(`${role} cannot read event_reminder_runs`, denied(await asRole(dbA, role, role === 'authenticated' ? CUST : null, `SELECT 1 FROM public.event_reminder_runs LIMIT 1`)), 'denied')
t('service_role can read event_reminder_runs (positive control)', (await asRole(dbA, 'service_role', null, `SELECT 1 FROM public.event_reminder_runs LIMIT 1`)).ok, true)
for (const role of ['anon', 'authenticated']) t(`${role} cannot read data_jobs`, denied(await asRole(dbA, role, role === 'authenticated' ? CUST : null, `SELECT 1 FROM public.data_jobs LIMIT 1`)), 'denied')
t('service_role can read data_jobs (positive control)', (await asRole(dbA, 'service_role', null, `SELECT 1 FROM public.data_jobs LIMIT 1`)).ok, true)
t('an admin sees both new rows through admin_data_jobs() (positive control)', await (async () => {
  const r = await asRole(dbA, 'authenticated', ADMIN, `SELECT count(*)::int n FROM jsonb_array_elements(public.admin_data_jobs()) e WHERE e->>'key' IN ('${EVK}', '${PUR}')`)
  return r.ok ? r.rows[0].n : r.msg
})(), 2)
t('a customer is refused by admin_data_jobs()', (await asRole(dbA, 'authenticated', CUST, `SELECT public.admin_data_jobs()`)).msg?.slice(0, 10), 'ADMIN_ONLY')

console.log('── verify_schema.sql: the 1276 H tokens and the derived QUERY 1 cron row, run against the databases')
{
  const vs = readFileSync(rel('../supabase/verify_schema.sql'), 'utf8')
  const a1 = vs.indexOf('    -- 1276-BEGIN'), b1 = vs.indexOf('    -- 1276-END')
  assert.ok(a1 > 0 && b1 > a1, '1276 markers not found')
  const qa = vs.indexOf('1276-Q1-BEGIN\n') + '1276-Q1-BEGIN\n'.length, qb = vs.indexOf('  -- 1276-Q1-END')
  assert.ok(qa > 20 && qb > qa, '1276-Q1 markers not found')
  const tokenSql = vs.slice(a1, b1), rowSql = vs.slice(qa, qb)
  const tokens = async d => (await d.query(`SELECT * FROM (SELECT ''::text AS m, ''::text AS o, true AS ok WHERE false ${tokenSql}) t`)).rows
  const row = async (d, role) => {
    const sql = `SELECT * FROM (SELECT ''::text AS section, ''::text AS migration, ''::text AS object, ''::text AS status WHERE false UNION ALL ${rowSql}) t`
    if (!role) return (await d.query(sql)).rows[0]
    await d.exec(`SET ROLE ${role}`)
    try { return (await d.query(sql)).rows[0] } finally { await d.exec('RESET ROLE') }
  }
  const tb = await tokens(dbB), ta = await tokens(dbA)
  t('BEFORE: the two H tokens read false (red until applied)', [tb.length, tb.map(r => r.ok)], [2, [false, false]])
  t('AFTER: the two H tokens read true', [ta.length, ta.map(r => r.ok)], [2, [true, true]])
  const rb = await row(dbB), ra = await row(dbA)
  t('BEFORE: the derived row is red and NAMES the two jobs', [rb.status, rb.object], ['UNREGISTERED CRON JOB ← FIX', 'uncovered: event-reminders, purge-event-going'])
  t('AFTER: the derived row is OK', ra.status, 'OK')
  {
    const d = await build(true)
    await d.exec(`INSERT INTO public.data_jobs (key, runner, kind, cron_jobnames, expected_every, sort) VALUES ('zz-listed-absent', 'cron_sql', 'retention', ARRAY['no-such-job'], NULL, 99)`)
    const r = await row(d)
    t('RED: a row listing a job that does not exist is named', [r.status, r.object], ['UNREGISTERED CRON JOB ← FIX', 'listed but absent: no-such-job'])
    await d.exec(`INSERT INTO cron.job (jobname, schedule, command) VALUES ('brand-new-job', '0 1 * * *', 'SELECT 1')`)
    const r2 = await row(d)
    t('RED: both halves at once are both named', r2.object, 'uncovered: brand-new-job; listed but absent: no-such-job')
  }
  {
    const d = await build(true)
    await d.exec(`UPDATE public.data_jobs SET switchable = true WHERE key = '${EVK}'`)
    t('RED: event-reminders made switchable turns token 1 false', (await tokens(d))[0].ok, false)
    await d.exec(`UPDATE public.data_jobs SET switchable = false WHERE key = '${EVK}'`)
    t('green again after restoring it', (await tokens(d)).every(r => r.ok), true)
    await d.exec(`UPDATE public.data_jobs SET expected_every = interval '2 hours' WHERE key = '${EVK}'`)
    t('RED: 2 hours turns token 1 false', (await tokens(d))[0].ok, false)
    await d.exec(`DELETE FROM public.data_jobs WHERE key = '${PUR}'`)
    t('RED: a deleted row turns token 1 false and the derived row red', [(await tokens(d))[0].ok, (await row(d)).status], [false, 'UNREGISTERED CRON JOB ← FIX'])
    const d2 = await build(true)
    const old = read('20261273_ktff_freshness.sql')
    const j = old.indexOf('CREATE OR REPLACE FUNCTION public.data_jobs_overview(')
    assert.ok((await run(d2, old.slice(j, old.indexOf('$function$;', old.indexOf('AS $function$', j)) + '$function$;'.length))).ok)
    t('RED: the overview without the arm (20261273 body) turns token 2 false', (await tokens(d2))[1].ok, false)
    const d3 = await build(true)
    await d3.exec('GRANT EXECUTE ON FUNCTION public.data_jobs_overview(timestamptz) TO authenticated')
    t('RED: the overview opened to authenticated turns token 2 false', (await tokens(d3))[1].ok, false)
  }
  {
    // the read-only role's case: USAGE on cron but no SELECT on cron.job reads UNREADABLE, never OK; with SELECT it reads OK (positive control)
    const d = await build(true)
    await d.exec(`CREATE ROLE ro_probe NOLOGIN BYPASSRLS; GRANT USAGE ON SCHEMA cron, public TO ro_probe; GRANT SELECT ON public.data_jobs TO ro_probe;`)
    const u = await row(d, 'ro_probe')
    t('a role without SELECT on cron.job: UNREADABLE (a status of its own, not OK)', [u.status, u.object.includes('not checked')], ['UNREADABLE ← FIX', true])
    await d.exec(`ALTER ROLE ro_probe NOBYPASSRLS; GRANT SELECT ON cron.job TO ro_probe`)
    t('a role that can read cron.job but does not bypass RLS (data_jobs would read empty): UNREADABLE, not a false red', (await row(d, 'ro_probe')).status, 'UNREADABLE ← FIX')
    await d.exec(`ALTER ROLE ro_probe BYPASSRLS`)
    t('the same role once it can read cron.job: OK (positive control)', (await row(d, 'ro_probe')).status, 'OK')
    const n = await build(true)
    await n.exec(`DROP TABLE public.data_jobs CASCADE`)
    t('data_jobs absent: MISSING, no error', (await row(n)).status, 'MISSING')
  }
}

console.log('── red-first mutants of the behaviour (each applied over the correct AFTER database; the scenarios above must notice)')
{
  const text = read(NEW)
  const i = text.indexOf('CREATE OR REPLACE FUNCTION public.data_jobs_overview(')
  const body = text.slice(i, text.indexOf('$function$;', text.indexOf('AS $function$', i)) + '$function$;'.length)
  const mutBody = async (label, from, to) => {
    assert.ok(body.includes(from), `anchor missing: ${label}`)
    const d = await build(true)
    const r = await run(d, body.replace(from, () => to))
    assert.ok(r.ok, `${label}: mutant body did not apply: ${r.msg}`)
    const bad = mismatches(await scenarioRows(d))
    t(`mutant noticed: ${label}`, bad.length > 0 ? `caught by ${bad.map(b => b[0]).join(', ')}` : 'NOT caught', bad.length > 0 ? `caught by ${bad.map(b => b[0]).join(', ')}` : '')
  }
  // the whole arm dropped: the 20261273 body back
  {
    const old = read('20261273_ktff_freshness.sql')
    const j = old.indexOf('CREATE OR REPLACE FUNCTION public.data_jobs_overview(')
    const oldBody = old.slice(j, old.indexOf('$function$;', old.indexOf('AS $function$', j)) + '$function$;'.length)
    const d = await build(true)
    assert.ok((await run(d, oldBody)).ok)
    const bad = mismatches(await scenarioRows(d))
    t('mutant noticed: the arm dropped (20261273 body back)', bad.length > 0 ? 'caught' : 'NOT caught', 'caught')
    console.log('      first mismatches:', bad.slice(0, 4).map(b => `${b[0]} got ${JSON.stringify(b[1])}`).join(' | '))
  }
  await mutBody("nothing_due mapped to failed", "WHEN 'nothing_due' THEN 'ok'", "WHEN 'nothing_due' THEN 'failed'")
  await mutBody("off_sale_capped mapped to failed", "WHEN 'off_sale_capped' THEN 'ok'", "WHEN 'off_sale_capped' THEN 'failed'")
  await mutBody("running mapped to ok (a dead run could never fail)", "WHEN 'running' THEN 'running' ELSE 'failed' END,\n           CASE WHEN er.outcome", "WHEN 'running' THEN 'ok' ELSE 'failed' END,\n           CASE WHEN er.outcome")
  await mutBody("partial mapped to ok", "WHEN 'sent' THEN 'ok' WHEN 'nothing_due' THEN 'ok'", "WHEN 'sent' THEN 'ok' WHEN 'partial' THEN 'ok' WHEN 'nothing_due' THEN 'ok'")
  await mutBody("error_class dropped for push_failed", "'partial', 'push_failed', 'events_query_failed', 'going_query_failed', 'profiles_query_failed', 'claim_failed') THEN er.outcome", "'partial', 'events_query_failed', 'going_query_failed', 'profiles_query_failed', 'claim_failed') THEN er.outcome")
  await mutBody("the arm reads only 'sent' as ok (nothing_due -> failed AND capped -> failed)", "WHEN 'sent' THEN 'ok' WHEN 'nothing_due' THEN 'ok' WHEN 'off_sale_capped' THEN 'ok'", "WHEN 'sent' THEN 'ok'")
  // data mutants: 2-hour expected_every / 48-hour purge
  {
    const d = await build(true)
    await d.exec(`UPDATE public.data_jobs SET expected_every = interval '2 hours' WHERE key = '${EVK}'`)
    const bad = mismatches(await scenarioRows(d))
    t('mutant noticed: event-reminders expected_every 2 hours', bad.map(b => b[0]).join(',').includes('ev b') ? 'caught by ev b' : `NOT caught (${bad.map(b => b[0])})`, 'caught by ev b')
    const d2 = await build(true)
    await d2.exec(`UPDATE public.data_jobs SET expected_every = interval '48 hours' WHERE key = '${PUR}'`)
    const bad2 = mismatches(await scenarioRows(d2))
    t('mutant noticed: purge-event-going expected_every 48 hours', bad2.map(b => b[0]).join(',').includes('pu p3') ? 'caught by pu p3' : `NOT caught (${bad2.map(b => b[0])})`, 'caught by pu p3')
    const d3 = await build(true)
    await d3.exec(`UPDATE public.data_jobs SET expected_every = NULL WHERE key = '${EVK}'`)
    const bad3 = mismatches(await scenarioRows(d3))
    t('mutant noticed: event-reminders expected_every NULL (never stale)', bad3.length > 0 ? 'caught' : 'NOT caught', 'caught')
  }
  // the watchdog line for a dropped key
  {
    const d = await build(true)
    await d.exec(`DELETE FROM public.data_jobs WHERE key = '${EVK}'`)
    const lines = await watch(d, EVK, [{ ago: 61, outcome: 'nothing_due' }], 'ev')
    t('mutant noticed: row deleted, the "event-reminders: stale" line is gone', JSON.stringify(lines) !== JSON.stringify([`${EVK}: stale`]), true)
  }
}

console.log('── red-first mutants refused by the file itself (its own in-transaction assertions)')
{
  const text = read(NEW)
  const mut = async (label, from, to, want, pre = '') => {
    assert.ok(text.includes(from), `anchor missing: ${label}`)
    const d = await build(false)
    if (pre) assert.ok((await run(d, pre)).ok, `${label}: pre-SQL failed`)
    const x = await run(d, stripN(text.replace(from, () => to)))
    t(`refused: ${label}`, !x.ok && x.msg.includes(want) ? 'caught' : `NOT caught: ${x.ok ? 'applied' : x.msg}`, 'caught')
  }
  await mut('purge-event-going row left out', `,\n  ('purge-event-going', 'cron_sql',  'retention', ARRAY['purge-event-going'], NULL, false, interval '36 hours', 52, now())`, '', 'not each covered')
  await mut('event-reminders made switchable', `NULL, false, interval '1 hour',   36, now())`, `NULL, true, interval '1 hour',   36, now())`, 'not each covered')
  await mut('event-reminders 2 hours', `interval '1 hour',   36, now())`, `interval '2 hours',   36, now())`, 'not each covered')
  await mut('purge-event-going 48 hours', `interval '36 hours', 52, now())`, `interval '48 hours', 52, now())`, 'not each covered')
  await mut('the new arm reads the wrong table', `      FROM public.event_reminder_runs er\n    UNION ALL\n    -- cron_sql jobs ONLY`, `      FROM public.weekend_digest_runs er\n    UNION ALL\n    -- cron_sql jobs ONLY`, 'missing or not between')
  await mut('overview opened to authenticated', `REVOKE ALL ON FUNCTION public.data_jobs_overview(timestamptz) FROM PUBLIC, anon, authenticated, service_role;`, `REVOKE ALL ON FUNCTION public.data_jobs_overview(timestamptz) FROM PUBLIC, anon, service_role;`, 'held by someone other than its owner', 'GRANT EXECUTE ON FUNCTION public.data_jobs_overview(timestamptz) TO authenticated;')
  await mut('overview made DEFINER', `STABLE\n SET search_path TO 'public'\nAS $function$`, `STABLE SECURITY DEFINER\n SET search_path TO 'public'\nAS $function$`, 'DEFINER')
  {
    // pre-state: the file refuses when the cron jobs are missing, when event_reminder_runs is missing, when 20261273's body is not live
    const d = await build(false)
    await d.exec(`DELETE FROM cron.job WHERE jobname = 'purge-event-going'`)
    const x = await run(d, stripN(text))
    t('refused: purge-event-going cron job absent (20261262 not applied)', !x.ok && x.msg.includes('20261262') ? 'caught' : 'NOT caught', 'caught')
    const d2 = await build(false)
    await d2.exec(`DROP TABLE public.event_reminder_runs`)
    const x2 = await run(d2, stripN(text))
    t('refused: event_reminder_runs absent (20261261 not applied)', !x2.ok && x2.msg.includes('20261261') ? 'caught' : 'NOT caught', 'caught')
    const d3 = await build(false)
    const old = read('20261210_data_jobs_switches.sql')
    const j = old.indexOf('CREATE OR REPLACE FUNCTION public.data_jobs_overview(')
    assert.ok((await run(d3, old.slice(j, old.indexOf('$function$;', old.indexOf('AS $function$', j)) + '$function$;'.length))).ok)
    const x3 = await run(d3, stripN(text))
    t('refused: the live overview is the 20261210 body (would undo the KTFF arm)', !x3.ok && x3.msg.includes('20261273') ? 'caught' : 'NOT caught', 'caught')
    const d4 = await build(false)
    await d4.exec(`INSERT INTO cron.job (jobname, schedule, command) VALUES ('some-unregistered-job', '0 1 * * *', 'SELECT 1')`)
    const x4 = await run(d4, stripN(text))
    t('refused: a third unregistered cron job is named by the global check', !x4.ok && x4.msg.includes('some-unregistered-job') ? 'caught' : `NOT caught: ${x4.msg}`, 'caught')
  }
}

console.log(fail ? `\nFAILED: ${fail}` : '\nevent jobs harness: all OK')
process.exit(fail ? 1 : 0)
