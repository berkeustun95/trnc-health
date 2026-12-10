// 20261273 KTFF freshness rule (supabase/migrations/20261273_ktff_freshness.sql) against a Supabase-shaped Postgres
// (scripts/migration-harness.mjs; PGlite = PostgreSQL 18, prod is older). By hand (CPU-heavy: take the suite lock):
//   node scripts/test-ktff-freshness-sql.mjs
// Order, as supabase-migrate applies them: 20261205, 20261210, 20261211, 20261218, 20261228, 20261250, 20261253, then the new file.
// RED-FIRST: every scenario runs on the database as it is today (BEFORE) and again after 20261273 (AFTER); both are printed.
// Evidence of: the overview's state for the live-scores-ktff row at chosen instants (p_now is passed in), the watchdog's notice
// line, the window helper against ktff_sync_due()'s own window half, who can execute what. NOT evidence of: pg_cron / pg_net
// / Vault on the real database (stubs), PG 17 renderings, the edge function (scripts/check-ktff-sync.mjs covers the records).
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { freshDb, asRole } from './migration-harness.mjs'

const rel = p => fileURLToPath(new URL(p, import.meta.url))
const MIG = rel('../supabase/migrations/')
const FILES = readdirSync(MIG)
const NEW = FILES.find(f => /^\d+_ktff_freshness\.sql$/.test(f))
assert.ok(NEW, '20261273 file not found')
const PRE = ['20261205_data_jobs.sql', '20261210_data_jobs_switches.sql', '20261211_data_jobs_watchdog.sql', '20261218_admin_alerts_english.sql',
  '20261228_live_scores_ktff.sql', '20261250_daily_health_checks.sql', '20261253_daily_health_item_names.sql']
for (const f of PRE) assert.ok(FILES.includes(f), f + ' missing')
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
-- 20261253 refuses without it (it reads the partner's display name for a daily-health line)
CREATE TABLE public.eatery_partners (slug text PRIMARY KEY, name text NOT NULL, is_active boolean NOT NULL DEFAULT false);
CREATE SCHEMA vault;
CREATE TABLE vault.secrets (id serial PRIMARY KEY, name text UNIQUE, secret text);
CREATE VIEW vault.decrypted_secrets AS SELECT id, name, secret AS decrypted_secret FROM vault.secrets;
INSERT INTO vault.secrets (name, secret) VALUES ('novest_sync_key', 'test-not-a-real-key');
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

// ─── build: prerequisites in order, optionally the new file ─────────────────
const stripN = s => s.replace(/^NOTIFY pgrst.*$/m, '')
const run = async (db, sql) => { try { await db.exec(sql); return { ok: true } } catch (e) { return { ok: false, msg: String(e.message || e).split('\n')[0] } } }
const build = async withNew => {
  const db = await freshDb(SEED)
  for (const f of PRE) { const r = await run(db, stripN(read(f))); if (!r.ok) throw new Error(`${f}: ${r.msg}`) }
  await db.exec("INSERT INTO public.ktff_leagues (league_id, name_tr) VALUES (1, 'test league')")
  if (withNew) { const r = await run(db, stripN(read(NEW))); if (!r.ok) throw new Error(`${NEW}: ${r.msg}`) }
  return db
}

const P = '2030-06-15 12:00:00+00'
const KEY = 'live-scores-ktff'
const agoMin = m => `'${P}'::timestamptz - interval '${m} minutes'`
// A scenario: fixtures = kickoff offsets in minutes from P; runs = [{ago, outcome}]; from = records_expected_from offset (minutes ago)
const SCENARIOS = [
  { id: 'a', name: 'quiet day, last ok 6 h 15 min ago', fx: [], runs: [{ ago: 375, outcome: 'ok' }], before: 'ok', after: 'ok' },
  { id: 'b', name: 'quiet day, last ok 7 h 1 min ago', fx: [], runs: [{ ago: 421, outcome: 'ok' }], before: 'ok', after: 'stale' },
  { id: 'b2', name: 'quiet day, last ok 6 h 59 min ago (not yet)', fx: [], runs: [{ ago: 419, outcome: 'ok' }], before: 'ok', after: 'ok' },
  { id: 'c', name: 'window open 90 min (kickoff 60 min ago), last ok 50 min ago', fx: [-60], runs: [{ ago: 50, outcome: 'ok' }], before: 'ok', after: 'stale' },
  { id: 'c2', name: 'window open 90 min, last ok 44 min ago', fx: [-60], runs: [{ ago: 44, outcome: 'ok' }], before: 'ok', after: 'ok' },
  { id: 'd1', name: 'window opened 10 min ago (kickoff in 20), last ok 5 h ago', fx: [20], runs: [{ ago: 300, outcome: 'ok' }], before: 'ok', after: 'ok' },
  { id: 'd2', name: 'window open 44 min, last ok 5 h ago', fx: [-14], runs: [{ ago: 300, outcome: 'ok' }], before: 'ok', after: 'ok' },
  { id: 'd3', name: 'window open 45 min (boundary, inclusive), no ok in 45 min', fx: [-15], runs: [{ ago: 300, outcome: 'ok' }], before: 'ok', after: 'stale' },
  { id: 'd4', name: 'window open 46 min, no ok in 45 min', fx: [-16], runs: [{ ago: 300, outcome: 'ok' }], before: 'ok', after: 'stale' },
  { id: 'e1', name: 'window open, last ok 10 min ago', fx: [-60], runs: [{ ago: 10, outcome: 'ok' }], before: 'ok', after: 'ok' },
  { id: 'e2', name: 'window open, last record failed (5 min ago), ok 100 min ago: failed wins', fx: [-60], runs: [{ ago: 100, outcome: 'ok' }, { ago: 5, outcome: 'failed' }], before: 'failed', after: 'failed' },
  { id: 'e3', name: 'quiet day, last record failed, ok 1 h ago: failed wins', fx: [], runs: [{ ago: 60, outcome: 'ok' }, { ago: 5, outcome: 'failed' }], before: 'failed', after: 'failed' },
  { id: 'f1', name: 'no record, grace just started (5 min)', fx: [], runs: [], from: 5, before: 'no_record', after: 'no_record' },
  { id: 'f2', name: 'no record, 7 h 1 min after the restamp', fx: [], runs: [], from: 421, before: 'no_record', after: 'stale' },
  { id: 'f3', name: 'no record, in a window, grace 10 min', fx: [-60], runs: [], from: 10, before: 'no_record', after: 'no_record' },
]
const stateOf = async (db, sc) => {
  await db.exec(`DELETE FROM public.data_job_runs WHERE job_key = '${KEY}'; DELETE FROM public.ktff_fixtures;
    UPDATE public.data_jobs SET records_expected_from = ${agoMin(sc.from ?? 60 * 24 * 30)} WHERE key = '${KEY}';`)
  let n = 1
  for (const k of sc.fx) await db.exec(`INSERT INTO public.ktff_fixtures (match_id, league_id, week, kickoff_at) VALUES (${n++}, 1, 1, '${P}'::timestamptz + interval '${k} minutes')`)
  for (const r of sc.runs) await db.exec(`INSERT INTO public.data_job_runs (job_key, started_at, finished_at, outcome, error_class, source)
    VALUES ('${KEY}', ${agoMin(r.ago)}, ${agoMin(r.ago)}, '${r.outcome}', ${r.outcome === 'failed' ? "'ktff_forbidden'" : 'NULL'}, 'edge')`)
  const row = (await db.query(`SELECT e->>'state' s, (e->>'attention')::boolean a FROM jsonb_array_elements(public.data_jobs_overview('${P}')) e WHERE e->>'key' = '${KEY}'`)).rows[0]
  return row
}

console.log('── building BEFORE (today) and AFTER (20261273 applied); both apply the files\' own in-transaction assertions')
const dbB = await build(false)
const dbA = await build(true)
console.log('  ✓ both databases built, the new file\'s own assertions passed')

console.log('── scenarios a–f: state of live-scores-ktff from data_jobs_overview(p_now), BEFORE vs AFTER')
console.log('  id   before        after         scenario')
for (const sc of SCENARIOS) {
  const b = await stateOf(dbB, sc)
  const a = await stateOf(dbA, sc)
  const pass = b.s === sc.before && a.s === sc.after && (sc.after !== 'no_record' || a.a === false)
  if (!pass) fail++
  console.log(`  ${pass ? '✓' : '✗'} ${sc.id.padEnd(3)} ${(b.s + (b.a ? '*' : '')).padEnd(13)} ${(a.s + (a.a ? '*' : '')).padEnd(13)} ${sc.name}${pass ? '' : `   WANT before=${sc.before} after=${sc.after}`}`)
}
console.log('  (* = attention true)')
t('f1: no_record carries attention false after the apply', (await stateOf(dbA, SCENARIOS.find(s => s.id === 'f1'))), { s: 'no_record', a: false })
t('b: stale carries attention true', (await stateOf(dbA, SCENARIOS.find(s => s.id === 'b'))), { s: 'stale', a: true })
t('the restamp: 7 hours on the row after apply, NULL before', [(await dbA.query(`SELECT expected_every::text x FROM public.data_jobs WHERE key = '${KEY}'`)).rows[0].x, (await dbB.query(`SELECT expected_every::text x FROM public.data_jobs WHERE key = '${KEY}'`)).rows[0].x], ['07:00:00', null])
t('the other jobs read the same BEFORE and AFTER (only live-scores-ktff changed)', await (async () => {
  const q = async db => (await db.query(`SELECT e->>'key' k, e->>'state' s FROM jsonb_array_elements(public.data_jobs_overview('${P}')) e WHERE e->>'key' <> '${KEY}' ORDER BY 1`)).rows
  return JSON.stringify(await q(dbA)) === JSON.stringify(await q(dbB))
})(), true)
t('overview element keeps 15 keys', (await dbA.query(`SELECT count(*)::int n FROM jsonb_object_keys((public.data_jobs_overview('${P}')->0))`)).rows[0].n, 15)

console.log('── g: the watchdog notice (admin profile stubbed) names the line')
const ADMIN_LINE = async (db, sc, now = P) => {
  await stateOf(db, sc)
  await db.exec(`DELETE FROM public.notifications; DELETE FROM public.push_log; DELETE FROM net.calls; DELETE FROM public.data_jobs_alert_state`)
  const r = await run(db, `SELECT public.data_jobs_watchdog('${now}')`)
  if (!r.ok) return { err: r.msg }
  const rows = (await db.query(`SELECT body FROM public.notifications WHERE type = 'admin_alert'`)).rows
  return { n: rows.length, lines: [...new Set(rows.flatMap(x => String(x.body).split('\n')))].filter(l => l.startsWith(KEY)) }
}
const scC = SCENARIOS.find(s => s.id === 'c'), scE2 = SCENARIOS.find(s => s.id === 'e2'), scA = SCENARIOS.find(s => s.id === 'a')
console.log('  BEFORE c:', JSON.stringify(await ADMIN_LINE(dbB, scC)))
t('c: the notice contains exactly the line "live-scores-ktff: stale"', (await ADMIN_LINE(dbA, scC)).lines, [`${KEY}: stale`])
t('e2: a failed last record gives "live-scores-ktff: failed"', (await ADMIN_LINE(dbA, scE2)).lines, [`${KEY}: failed`])
t('a: a healthy quiet day gives no live-scores-ktff line', (await ADMIN_LINE(dbA, scA)).lines, [])

console.log('── h: ktff_window_open(now()) against the window half of ktff_sync_due() (fresh standings, so the window is the only reason to be due)')
await dbA.exec(`DELETE FROM public.ktff_sync_state; INSERT INTO public.ktff_sync_state (endpoint, last_success_at, next_allowed_at) VALUES ('standings', now() - interval '1 hour', NULL)`)
for (const [label, off] of [['151 min ago', -151], ['150 min ago (inclusive)', -150], ['149 min ago', -149], ['now', 0], ['in 29 min', 29], ['in 30 min (inclusive)', 30], ['in 31 min', 31]]) {
  const res = await dbA.exec(`BEGIN; DELETE FROM public.ktff_fixtures; INSERT INTO public.ktff_fixtures (match_id, league_id, week, kickoff_at) VALUES (1, 1, 1, now() + interval '${off} minutes');
    SELECT public.ktff_window_open(now()) AS w, public.ktff_sync_due() AS d; COMMIT;`)
  const row = res.find(x => x.rows?.length)?.rows?.[0]
  t(`kickoff ${label}: window_open equals sync_due`, [row.w === row.d, row.w], [true, off >= -150 && off <= 30])
}
await dbA.exec(`DELETE FROM public.ktff_fixtures`)
t('no fixtures: window closed', (await dbA.query(`SELECT public.ktff_window_open(now()) w`)).rows[0].w, false)

console.log('── who can execute what (each denial beside a positive control)')
const denied = r => (!r.ok && /permission denied/.test(r.msg)) ? 'denied' : (r.ok ? 'ALLOWED' : r.msg)
const WIN = `SELECT public.ktff_window_open(now())`
for (const role of ['anon', 'authenticated', 'service_role']) t(`${role} cannot call ktff_window_open`, denied(await asRole(dbA, role, role === 'authenticated' ? ADMIN : null, WIN)), 'denied')
t('owner can call ktff_window_open (positive control)', (await asRole(dbA, null, null, WIN)).ok, true)
for (const role of ['anon', 'authenticated', 'service_role']) t(`${role} cannot call data_jobs_overview`, denied(await asRole(dbA, role, role === 'authenticated' ? ADMIN : null, `SELECT public.data_jobs_overview()`)), 'denied')
t('admin reaches the overview through admin_data_jobs() and sees the KTFF row (positive control)', await (async () => {
  const r = await asRole(dbA, 'authenticated', ADMIN, `SELECT count(*)::int n FROM jsonb_array_elements(public.admin_data_jobs()) e WHERE e->>'key' = '${KEY}'`)
  return r.ok ? r.rows[0].n : r.msg
})(), 1)
t('a customer is refused by admin_data_jobs()', (await asRole(dbA, 'authenticated', CUST, `SELECT public.admin_data_jobs()`)).msg?.slice(0, 10), 'ADMIN_ONLY')

console.log('── red-first mutants')
{
  // 1. the arm removed from the live function (the 1210 body back): scenario c reads quiet, so the test would go red
  const old = read('20261210_data_jobs_switches.sql')
  const i = old.indexOf('CREATE OR REPLACE FUNCTION public.data_jobs_overview(')
  const body = old.slice(i, old.indexOf('$function$;', old.indexOf('AS $function$', i)) + '$function$;'.length)
  const db = await build(true)
  assert.ok((await run(db, body)).ok)
  const r = await stateOf(db, scC)
  t('mutant: arm removed from the overview, scenario c reads quiet (the test above would be red)', r.s, 'ok')
  // 2. the migration refuses an arm placed after ELSE / a single window call / a wrong predicate
  const text = read(NEW)
  const mut = async (label, from, to, want, pre = '') => {
    assert.ok(text.includes(from), `anchor missing: ${label}`)
    const d = await build(false)
    if (pre) assert.ok((await run(d, pre)).ok, `${label}: pre-SQL failed`)
    const x = await run(d, stripN(text.replace(from, () => to)))
    t(`mutant refused by the file itself: ${label}`, !x.ok && x.msg.includes(want) ? 'caught' : `NOT caught: ${x.ok ? 'applied' : x.msg}`, 'caught')
  }
  await mut('window predicate -150 -> -120', `f.kickoff_at >= p_at - interval '150 minutes'`, `f.kickoff_at >= p_at - interval '120 minutes'`, 'minute predicate')
  await mut('helper widened to authenticated', `FROM PUBLIC, anon, authenticated, service_role;\nCOMMENT ON FUNCTION public.ktff_window_open`, `FROM PUBLIC, anon, service_role;\nCOMMENT ON FUNCTION public.ktff_window_open`, 'executable by a client role')
  await mut('helper made DEFINER', `SECURITY INVOKER\nSET search_path = public, pg_temp\nAS $$\n  SELECT EXISTS`, `SECURITY DEFINER\nSET search_path = public, pg_temp\nAS $$\n  SELECT EXISTS`, 'DEFINER')
  await mut('only one window call in the arm', `AND public.ktff_window_open(p_now - interval '45 minutes')\n`, '\n', 'twice')
  await mut('overview opened to authenticated', `REVOKE ALL ON FUNCTION public.data_jobs_overview(timestamptz) FROM PUBLIC, anon, authenticated, service_role;\n\n-- ─── 3.`, `REVOKE ALL ON FUNCTION public.data_jobs_overview(timestamptz) FROM PUBLIC, anon, service_role;\n\n-- ─── 3.`, 'held by someone other than its owner', 'GRANT EXECUTE ON FUNCTION public.data_jobs_overview(timestamptz) TO authenticated;')
  {
    const d = await build(false)
    await d.exec('GRANT EXECUTE ON FUNCTION public.data_jobs_overview(timestamptz) TO authenticated;')
    const x = await run(d, stripN(text))
    t('the file closes an overview ACL that had drifted open to authenticated (the drift was real first)', [x.ok, denied(await asRole(d, 'authenticated', ADMIN, 'SELECT public.data_jobs_overview()'))], [true, 'denied'])
  }
  await mut('restamp matches no row', `WHERE key = 'live-scores-ktff' AND runner = 'cron_http';\n  GET DIAGNOSTICS`, `WHERE key = 'live-scores-ktff-x' AND runner = 'cron_http';\n  GET DIAGNOSTICS`, 'exactly one live-scores-ktff row')
}

console.log(fail ? `\nFAILED: ${fail}` : '\nktff freshness harness: all OK')
process.exit(fail ? 1 : 0)
