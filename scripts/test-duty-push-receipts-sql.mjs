// 20261251 — duty push receipts (supabase/migrations/20261251_duty_push_receipts.sql) against a Supabase-shaped Postgres
// (scripts/migration-harness.mjs; PGlite = PostgreSQL 18, prod is older). By hand:
//   node scripts/test-duty-push-receipts-sql.mjs
// Order: 20261141 + 20261142 (duty_push_runs as it is live) -> 20261205 (data_jobs) -> 20261210 -> 20261251.
// Evidence of: the file's own assertions run clean, the red-first mutants are each REFUSED by the file itself, the gate and CHECKs
// measured from outside with roles. NOT evidence of: pg_cron / Vault / pg_net on the real database (cron.*, net.*, vault.* are stubs).
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { freshDb, asRole } from './migration-harness.mjs'

const rel = p => fileURLToPath(new URL(p, import.meta.url))
const MIG = rel('../supabase/migrations/')
const FILES = readdirSync(MIG)
const A = FILES.find(f => /^\d+_data_jobs_switches\.sql$/.test(f))
const RCPT = FILES.find(f => /^\d+_duty_push_receipts\.sql$/.test(f))
const P141 = '20261141_duty_push_runs.sql'
const P142 = '20261142_duty_push_runs_partial_retries.sql'
assert.ok(A && RCPT, '20261210 or 20261251 file not found')
const read = f => readFileSync(MIG + f, 'utf8')
const nonotify = s => s.replace(/^NOTIFY pgrst.*$/m, '')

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

// every cron job name 20261205 knows, so the coverage assertion is real
const r1src = read(R1)
const r1from = r1src.indexOf('INSERT INTO public.data_jobs (key')
const r1block = r1src.slice(r1from, r1src.indexOf("('purge-data-job-runs',", r1from) + 200)
const cronNames = [...new Set([...r1block.matchAll(/ARRAY\[([^\]]*)\]/g)].flatMap(m => [...m[1].matchAll(/'([a-z0-9-]+)'/g)].map(x => x[1])))]
  .filter(n => !['x', 'zz-probe-no-such-cron-job'].includes(n))
const ADMIN = '00000000-0000-0000-0000-0000000000a1'
const ADMIN2 = '00000000-0000-0000-0000-0000000000a2'
const CUST = '00000000-0000-0000-0000-0000000000c1'

// the live duty-push command, as 20261139 wrote it (cron stores it verbatim)
const CMD_RE = /SELECT cron\.schedule\('duty-push', '0,30 \* \* \* \*', \$job\$([\s\S]*?)\$job\$\);/
const DUTY_CMD_TEXT = read('20261139_duty_push_places_refresh_cron_timeout.sql').match(CMD_RE)?.[1]
assert.ok(DUTY_CMD_TEXT && DUTY_CMD_TEXT.includes('timeout_milliseconds := 60000'), '20261139 duty-push command not found')
const DUTY_CMD = `$dc$${DUTY_CMD_TEXT}$dc$`

const SEED = `
CREATE SCHEMA cron;
CREATE TABLE cron.job (jobid serial PRIMARY KEY, jobname text UNIQUE, schedule text, command text, username text DEFAULT 'postgres', active boolean DEFAULT true);
CREATE TABLE cron.job_run_details (runid serial PRIMARY KEY, jobid int, status text, start_time timestamptz, end_time timestamptz, return_message text);
CREATE FUNCTION cron.schedule(n text, s text, c text) RETURNS bigint LANGUAGE sql AS $$ INSERT INTO cron.job (jobname, schedule, command) VALUES (n, s, c) ON CONFLICT (jobname) DO UPDATE SET schedule = excluded.schedule, command = excluded.command RETURNING jobid::bigint $$;
CREATE FUNCTION cron.unschedule(n text) RETURNS boolean LANGUAGE sql AS $$ DELETE FROM cron.job WHERE jobname = n RETURNING true $$;
-- pg_cron's own signature and argument names (>= 1.4); NULL = leave as is
CREATE FUNCTION cron.alter_job(job_id bigint, schedule text DEFAULT NULL, command text DEFAULT NULL, database text DEFAULT NULL, username text DEFAULT NULL, active boolean DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  UPDATE cron.job j SET schedule = coalesce(alter_job.schedule, j.schedule), command = coalesce(alter_job.command, j.command), active = coalesce(alter_job.active, j.active) WHERE j.jobid = alter_job.job_id;
END $$;
-- cron.* is owned by postgres and NOT granted to service_role (as on Supabase): the watchdog_age DEFINER proof depends on it
CREATE SCHEMA net;
CREATE TABLE net.calls (id bigserial PRIMARY KEY, url text, body jsonb);
CREATE FUNCTION net.http_post(url text, body jsonb DEFAULT '{}', headers jsonb DEFAULT '{}', timeout_milliseconds int DEFAULT 5000) RETURNS bigint LANGUAGE sql AS $$ INSERT INTO net.calls (url, body) VALUES (url, body) RETURNING id $$;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claims', true), '')::jsonb $$;
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION auth.jwt() TO anon, authenticated, service_role;
CREATE TABLE public.profiles (id uuid PRIMARY KEY REFERENCES auth.users, role text NOT NULL DEFAULT 'customer', push_token text);
CREATE TABLE public.notifications (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES public.profiles ON DELETE CASCADE,
  title text, body text, type text, created_at timestamptz DEFAULT now(),
  CONSTRAINT notifications_type_check CHECK (type IS NULL OR type IN ('admin_alert', 'other')));
CREATE TABLE public.push_log (id bigserial PRIMARY KEY, user_id uuid REFERENCES public.profiles ON DELETE CASCADE, kind text NOT NULL, request_id bigint, sent_at timestamptz DEFAULT now());
CREATE SCHEMA vault;
CREATE TABLE vault.decrypted_secrets (name text, decrypted_secret text);
INSERT INTO vault.decrypted_secrets VALUES ('novest_sync_key', 'harness-key');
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
UPDATE cron.job SET schedule = '0,30 * * * *', command = ${DUTY_CMD} WHERE jobname = 'duty-push';
UPDATE cron.job SET schedule = '0,30 * * * 5,6', command = 'SELECT net.http_post() WHERE public.weekend_digest_due();' WHERE jobname = 'weekend-digest';
-- the live 2026-11-13 'all' run that made the old weekend probe date false on prod
INSERT INTO public.weekend_digest_runs (started_at, finished_at, outcome, mode) VALUES ('2026-11-13 15:00+00', '2026-11-13 15:00:05+00', 'sent', 'all');
`

const run = async (db, sql) => {
  const notices = []
  try { await db.exec(sql, { onNotice: n => notices.push(n.message) }); return { ok: true, notices } }
  catch (e) { return { ok: false, notices, msg: String(e.message || e).split('\n')[0] } }
}
// every top-level data_jobs INSERT a later migration (after 20261210, before 20261251) made, replayed from the real files,
// so positions already taken live (dovec-sync = sort 27, 2026-12-01 refusal) are taken here too
// indented inserts (inside DO blocks) count too; self-test rows ('probe-…' keys) roll back and are left out
const LATER = FILES.filter(f => f > A && f < RCPT)
const LATER_JOB_INSERTS = LATER.flatMap(f =>
  [...read(f).matchAll(/^[ \t]*INSERT INTO public\.data_jobs \(key[^;]*?VALUES\s*\('(?!probe-)[\s\S]*?;$/gm)].map(m => [f, m[0].trim()]))
const ALL_REAL_INSERTS = LATER.flatMap(f =>
  [...read(f).matchAll(/INSERT INTO public\.data_jobs \(/g)].filter(m => !/'probe-/.test(read(f).slice(m.index, m.index + 400))).map(() => f))
assert.deepStrictEqual(LATER_JOB_INSERTS.map(([f]) => f), ALL_REAL_INSERTS,
  'every non-probe data_jobs insert after 20261210 must be replayed (one the regex cannot read would leave its display position free here but taken on prod)')
assert.ok(LATER_JOB_INSERTS.some(([f]) => f.startsWith('20261232_dovec_cron')), 'the 20261232 Döveç data_jobs insert was not found')
assert.ok(LATER_JOB_INSERTS.some(([f]) => f.startsWith('20261245_')), 'the indented 20261245 data_jobs insert was not found')
console.log('  replayed data_jobs inserts:', LATER_JOB_INSERTS.map(([f, sql]) => `${f.slice(0, 8)}×${(sql.match(/\(\s*'[a-z0-9-]+'/g) || []).length}`).join(' '))
const base = async () => {
  const db = await freshDb(SEED)
  for (const [f, label] of [[P141, '20261141'], [P142, '20261142'], [R1, '20261205'], [A, '20261210']]) {
    const r = await run(db, nonotify(read(f))); assert.ok(r.ok, `${label} must apply: ${r.msg}`)
  }
  for (const [f, sql] of LATER_JOB_INSERTS) {
    const r = await run(db, sql); assert.ok(r.ok, `${f} data_jobs insert must replay: ${r.msg}`)
  }
  return db
}
const RCPT_SQL = read(RCPT)
const msg = r => (r.ok ? 'ALLOWED' : /permission denied/.test(r.msg) ? 'permission denied' : r.msg)
const mutant = async (label, from, to, want) => {
  assert.ok(RCPT_SQL.includes(from), `${label}: anchor not in file: ${from}`)
  const mutated = RCPT_SQL.replace(from, () => to)
  assert.ok(mutated !== RCPT_SQL, `${label}: mutation did not land`)
  const db = await base()
  const r = await run(db, nonotify(mutated))
  const caught = !r.ok && r.msg.includes(want)
  t(`red-first ${label}`, caught ? 'caught' : `NOT caught: ${r.ok ? 'applied' : r.msg}`, 'caught')
  if (caught) console.log(`      refusal: ${r.msg}`)
}

console.log('── 20261251 applied on top of 20261141 + 20261142 + 20261205 + 20261210: the file\'s own assertions + probes')
const db = await base()
const q = async sql => (await db.query(sql)).rows
const before = {
  duty: (await q(`SELECT md5(concat_ws('|', schedule, command, active::text, username)) m FROM cron.job WHERE jobname='duty-push'`))[0].m,
  fn: (await q(`SELECT md5(pg_get_functiondef('public.duty_push_due(timestamptz)'::regprocedure)) m`))[0].m,
  purge: (await q(`SELECT md5(concat_ws('|', schedule, command, active::text, username)) m FROM cron.job WHERE jobname='purge-duty-push-runs'`))[0].m,
  cols: (await q(`SELECT count(*)::int n FROM information_schema.columns WHERE table_name='duty_push_runs'`))[0].n,
  labels: (await q(`SELECT key, schedule_note FROM data_jobs WHERE key IN ('daily-health','duyurular-paused-recheck') ORDER BY key`)),
}
t('before: 13 columns; labels are the 20261205 seed values', [before.cols, before.labels], [13, [{ key: 'daily-health', schedule_note: '0 5 * * *' }, { key: 'duyurular-paused-recheck', schedule_note: '0 6 * * 1' }]])
const res = await run(db, nonotify(RCPT_SQL))
t('the exact file applies', [res.ok, res.msg ?? null], [true, null])
console.log('  NOTICE lines printed by the file:')
for (const n of res.notices ?? []) console.log('    ' + n)
t('NOTICES carry no user / token / count words', (res.notices ?? []).every(n => !/\b(users?|tokens?|notified|push_ok|tickets?)\b/i.test(n)), true)

console.log('── state after the apply (measured from outside the file)')
t('20 columns; the 7 new ones are present',
  [(await q(`SELECT count(*)::int n FROM information_schema.columns WHERE table_name='duty_push_runs'`))[0].n,
   (await q(`SELECT column_name FROM information_schema.columns WHERE table_name='duty_push_runs' AND column_name IN ('ticket_ids','receipts_checked_at','receipt_tickets','receipt_ok','receipt_errors','receipt_missing','receipt_kinds') ORDER BY 1`)).map(r => r.column_name)],
  [20, ['receipt_errors', 'receipt_kinds', 'receipt_missing', 'receipt_ok', 'receipt_tickets', 'receipts_checked_at', 'ticket_ids']])
t('cron job: exactly one, 13,43 * * * *, active', (await q(`SELECT schedule, active FROM cron.job WHERE jobname='duty-push-receipts'`)), [{ schedule: '13,43 * * * *', active: true }])
t('exactly one job calls the gate', (await q(`SELECT count(*)::int n FROM cron.job WHERE command LIKE '%duty_push_receipts_due()%'`))[0].n, 1)
t('duty-push job, duty_push_due and the purge job unchanged',
  [(await q(`SELECT md5(concat_ws('|', schedule, command, active::text, username)) m FROM cron.job WHERE jobname='duty-push'`))[0].m === before.duty,
   (await q(`SELECT md5(pg_get_functiondef('public.duty_push_due(timestamptz)'::regprocedure)) m`))[0].m === before.fn,
   (await q(`SELECT md5(concat_ws('|', schedule, command, active::text, username)) m FROM cron.job WHERE jobname='purge-duty-push-runs'`))[0].m === before.purge], [true, true, true])
t('labels corrected, rest of data_jobs untouched', (await q(`SELECT key, schedule_note FROM data_jobs WHERE key IN ('daily-health','duyurular-paused-recheck') ORDER BY key`)),
  [{ key: 'daily-health', schedule_note: '7 5 * * *' }, { key: 'duyurular-paused-recheck', schedule_note: '9 6 * * 1' }])
t('data_jobs row', (await q(`SELECT runner, kind, cron_jobnames, schedule_note, switchable, expected_every, sort FROM data_jobs WHERE key='duty-push-receipts'`)),
  [{ runner: 'cron_http', kind: 'health', cron_jobnames: ['duty-push-receipts'], schedule_note: null, switchable: false, expected_every: null, sort: 35 }])
t('ledger row written by the file itself', (await q(`SELECT count(*)::int n FROM schema_migrations_applied WHERE filename = '${RCPT}'`))[0].n, 1)
t('RLS on, zero policies, no anon/authenticated grants on the table',
  (await q(`SELECT (SELECT relrowsecurity FROM pg_class WHERE oid='public.duty_push_runs'::regclass) rls, (SELECT count(*)::int FROM pg_policies WHERE tablename='duty_push_runs') pol,
    has_table_privilege('anon','public.duty_push_runs','SELECT') a, has_table_privilege('authenticated','public.duty_push_runs','SELECT') u, has_table_privilege('service_role','public.duty_push_runs','UPDATE') s`))[0],
  { rls: true, pol: 0, a: false, u: false, s: true })

console.log('── the gate, measured from outside (service_role writes, fixed p_at)')
const P = '2026-12-01 12:00+00'
const svc = sql => asRole(db, 'service_role', null, sql)
const gate = async () => (await q(`SELECT public.duty_push_receipts_due('${P}') b`))[0].b
const ID1 = '11111111-1111-1111-1111-111111111111'
const ins = (fin, ids, extra = '') => svc(`INSERT INTO public.duty_push_runs (started_at, finished_at, outcome, ticket_ids${extra ? ', ' + extra.split('=')[0] : ''}) VALUES ('${P}'::timestamptz - interval '3 hours', '${P}'::timestamptz - interval '${fin}', 'sent', ${ids}${extra ? ', ' + extra.split('=')[1] : ''})`)
t('empty table: not due', await gate(), false)
t('insert (service_role, positive control)', (await ins('16 minutes', `ARRAY['${ID1}']`)).ok, true)
t('finished 16 min before p_at, ids present: due', await gate(), true)
await db.exec(`DELETE FROM public.duty_push_runs`)
await ins('14 minutes', `ARRAY['${ID1}']`)
t('finished 14 min before: not due (15 min wait)', await gate(), false)
await db.exec(`DELETE FROM public.duty_push_runs`)
await ins('15 minutes', `ARRAY['${ID1}']`)
t('finished exactly 15 min before: due (boundary)', await gate(), true)
await db.exec(`DELETE FROM public.duty_push_runs`)
await svc(`INSERT INTO public.duty_push_runs (started_at, finished_at, outcome, ticket_ids, receipts_checked_at, receipt_tickets, receipt_ok, receipt_errors, receipt_missing, receipt_kinds) VALUES ('${P}'::timestamptz - interval '3 hours', '${P}'::timestamptz - interval '2 hours', 'sent', ARRAY['${ID1}'], now(), 1, 1, 0, 0, '{}')`)
t('already checked: not due', await gate(), false)
await db.exec(`DELETE FROM public.duty_push_runs`)
await ins('2 hours', 'NULL')
t('NULL ids: not due', await gate(), false)
await db.exec(`DELETE FROM public.duty_push_runs`)

console.log('── CHECKs and who can call (each denial with its positive control)')
const bad = async (name, sql) => { const r = await svc(sql); t(name, [r.ok, /check constraint/.test(r.msg || '')], [false, true]) }
await bad('checked with ok+errors+missing != tickets: rejected', `INSERT INTO public.duty_push_runs (outcome, receipts_checked_at, receipt_tickets, receipt_ok, receipt_errors, receipt_missing, receipt_kinds) VALUES ('sent', now(), 3, 1, 1, 0, '{}')`)
await bad('checked with a NULL count: rejected', `INSERT INTO public.duty_push_runs (outcome, receipts_checked_at, receipt_tickets, receipt_ok, receipt_errors, receipt_kinds) VALUES ('sent', now(), 1, 1, 0, '{}')`)
await bad('receipt_kinds as an array: rejected', `INSERT INTO public.duty_push_runs (outcome, receipt_kinds) VALUES ('sent', '[]')`)
await bad('negative count: rejected', `INSERT INTO public.duty_push_runs (outcome, receipt_ok) VALUES ('sent', -1)`)
await bad('ticket ids without finished_at: rejected', `INSERT INTO public.duty_push_runs (outcome, ticket_ids) VALUES ('running', ARRAY['x'])`)
await bad('10001 ticket ids: rejected', `INSERT INTO public.duty_push_runs (outcome, finished_at, ticket_ids) SELECT 'sent', now(), array_agg('x'::text) FROM generate_series(1, 10001)`)
t('10000 ticket ids: accepted (positive control for the cap)', (await svc(`INSERT INTO public.duty_push_runs (outcome, finished_at, ticket_ids) SELECT 'sent', now(), array_agg('x'::text) FROM generate_series(1, 10000)`)).ok, true)
t('consistent checked row: accepted (positive control)', (await svc(`INSERT INTO public.duty_push_runs (outcome, receipts_checked_at, receipt_tickets, receipt_ok, receipt_errors, receipt_missing, receipt_kinds) VALUES ('sent', now(), 3, 1, 1, 1, '{"DeviceNotRegistered":1}')`)).ok, true)
await db.exec(`DELETE FROM public.duty_push_runs`)
t('gate: anon / authenticated denied; owner and service_role allowed (positive controls)',
  [msg(await asRole(db, 'anon', null, `SELECT public.duty_push_receipts_due()`)),
   msg(await asRole(db, 'authenticated', CUST, `SELECT public.duty_push_receipts_due()`)),
   msg(await asRole(db, null, null, `SELECT public.duty_push_receipts_due() b`)),
   msg(await asRole(db, 'service_role', null, `SELECT public.duty_push_receipts_due() b`))],
  ['permission denied', 'permission denied', 'ALLOWED', 'ALLOWED'])
t('table: anon / authenticated cannot read ticket_ids; service_role can (positive control)',
  [msg(await asRole(db, 'anon', null, `SELECT ticket_ids FROM public.duty_push_runs`)), msg(await asRole(db, 'authenticated', CUST, `SELECT ticket_ids FROM public.duty_push_runs`)),
   msg(await asRole(db, 'service_role', null, `SELECT ticket_ids FROM public.duty_push_runs`))], ['permission denied', 'permission denied', 'ALLOWED'])
t('gate attributes: STABLE SQL INVOKER search_path empty, owner postgres',
  (await q(`SELECT provolatile, prosecdef, proconfig::text cfg, pg_get_userbyid(proowner) o FROM pg_proc WHERE oid='public.duty_push_receipts_due(timestamptz)'::regprocedure`))[0],
  { provolatile: 's', prosecdef: false, cfg: '{"search_path=\\"\\""}', o: 'postgres' })

console.log('── the cron command run as a whole (null-out, then gate)')
{
  const cmd = (await q(`SELECT command FROM cron.job WHERE jobname='duty-push-receipts'`))[0].command
  await db.exec(`DELETE FROM public.duty_push_runs; TRUNCATE net.calls`)
  await db.exec(`INSERT INTO public.duty_push_runs (started_at, finished_at, outcome, ticket_ids) VALUES (now() - interval '26 hours', now() - interval '25 hours', 'sent', ARRAY['${ID1}']), (now() - interval '2 hours', now() - interval '23 hours' + interval '22 hours', 'sent', ARRAY['${ID1}'])`)
  await db.exec(cmd)
  t('25 h old run nulled, 1 h old run kept; the HTTP call is made once (the young run is due), url + 60 s path',
    [(await q(`SELECT count(*)::int n FROM public.duty_push_runs WHERE ticket_ids IS NULL`))[0].n, (await q(`SELECT count(*)::int n FROM public.duty_push_runs WHERE ticket_ids IS NOT NULL`))[0].n,
     (await q(`SELECT url FROM net.calls`))], [1, 1, [{ url: 'https://jeihxnwqytnxtytgkzgf.supabase.co/functions/v1/duty-push-receipts' }]])
  await db.exec(`DELETE FROM public.duty_push_runs; TRUNCATE net.calls`)
  await db.exec(`INSERT INTO public.duty_push_runs (started_at, finished_at, outcome, ticket_ids) VALUES (now() - interval '26 hours', now() - interval '25 hours', 'sent', ARRAY['${ID1}'])`)
  await db.exec(cmd)
  t('only an expired run: nulled and NO call made', [(await q(`SELECT count(*)::int n FROM public.duty_push_runs WHERE ticket_ids IS NULL`))[0].n, (await q(`SELECT count(*)::int n FROM net.calls`))[0].n], [1, 0])
  await db.exec(`DELETE FROM public.duty_push_runs`)
}


console.log('── supabase/verify_schema.sql tokens for this file, run on the applied db (and red before the apply)')
{
  const VS = readFileSync(rel('../supabase/verify_schema.sql'), 'utf8')
  const hFrom = VS.indexOf("  SELECT '20261251_duty_push_receipts','duty_push_runs: 20 columns")
  const hTo = VS.indexOf('  UNION ALL\n  -- 20261143: partner_booking_requests', hFrom)
  assert.ok(hFrom > 0 && hTo > hFrom, 'H tokens not found')
  const hSql = VS.slice(hFrom, hTo)
  const qFrom = VS.indexOf("SELECT '20261251_duty_push_receipts', 'duty-push-receipts: exactly one job")
  const qTo = VS.indexOf('ORDER BY status ASC, migration;', qFrom)
  assert.ok(qFrom > 0 && qTo > qFrom, 'Q2 token not found')
  const qSql = VS.slice(qFrom, qTo)
  const hTokens = sql => sql.split(/\n  UNION ALL\n/).map(s => s.slice(s.indexOf('SELECT')))
  const evalH = async d => { const out = []; for (const s of hTokens(hSql)) out.push(Object.values((await d.query(s.replace(/^SELECT '[^']*',\s*'[^']*',/, 'SELECT'))).rows[0])[0]); return out }
  t('H tokens: all true after the apply', await evalH(db), [true, true])
  t('Q2 cron token: OK after the apply', (await db.query(qSql, [], { rowMode: 'array' })).rows[0][2], 'OK')
  const pre = await base()
  t('H tokens: red before the apply (the gate and columns are missing)', (await pre.query(hSql.split(/\n  UNION ALL\n/)[0].replace(/^[\s\S]*?SELECT '[^']*',\s*'[^']*',/, 'SELECT')).catch(() => ({ rows: [{ x: 'error' }] }))).rows[0], { '?column?': false })
  t('Q2 cron token: red text before the apply', (await pre.query(qSql, [], { rowMode: 'array' })).rows[0][2], 'duty-push-receipts IS NOT THE ACTIVE JOB AT 13,43 * * * * WITH THE NULL-OUT, THE GATE, THE VAULT LOOKUP AND THE 60 s TIMEOUT ← FIX (20261251)')
}

console.log('── refusals (the file stops, nothing applied)')
{
  const d = await base()
  await run(d, nonotify(RCPT_SQL))
  const r = await run(d, nonotify(RCPT_SQL))
  t('applied twice: refused (columns exist)', [r.ok, (r.msg || '').includes('some receipt columns already exist')], [false, true])
  const d2 = await base()
  await d2.exec(`UPDATE data_jobs SET schedule_note = '1 5 * * *' WHERE key = 'daily-health'`)
  const r2 = await run(d2, nonotify(RCPT_SQL))
  t('a hand-edited label: refused', [r2.ok, (r2.msg || '').includes('labels are not the 20261205 seed values')], [false, true])
  const d3 = await base()
  await d3.exec(`DELETE FROM cron.job WHERE jobname = 'duty-push'`)
  const r3 = await run(d3, nonotify(RCPT_SQL))
  t('no duty-push job: refused', [r3.ok, (r3.msg || '').includes('exactly one cron job named duty-push')], [false, true])
  const d4 = await base()
  t('dovec-sync holds sort 27 as on prod (positive control for the replay)', (await d4.query(`SELECT key FROM data_jobs WHERE sort = 27`)).rows, [{ key: 'dovec-sync' }])
  await d4.exec(`UPDATE data_jobs SET sort = 35 WHERE key = 'dovec-sync'`)
  const r4 = await run(d4, nonotify(RCPT_SQL))
  t('display position 35 already taken: refused', [r4.ok, (r4.msg || '').includes('already has duty-push-receipts or sort 35')], [false, true])
}

console.log('── supabase/readonly/duty_push_runs.sql runs on the applied schema and prints counts, never ids')
{
  const probe = read('../readonly/duty_push_runs.sql')
  const TID = '11111111-2222-4333-8444-555555555555'
  await db.query(`INSERT INTO public.duty_push_runs (started_at, finished_at, outcome, ticket_ids) VALUES (now() - interval '1 hour', now() - interval '50 minutes', 'sent', ARRAY['${TID}']::text[])`)
  await db.query(`INSERT INTO public.duty_push_runs (started_at, finished_at, outcome, ticket_ids, receipts_checked_at, receipt_tickets, receipt_ok, receipt_errors, receipt_missing, receipt_kinds)
    VALUES (now() - interval '2 hour', now() - interval '110 minutes', 'sent', NULL, now(), 3, 2, 1, 0, '{"DeviceNotRegistered":1}'::jsonb)`)
  const out = (await db.query(probe)).rows[0].duty_push_runs
  t('probe: waiting 1, checked 1, sums 3/2/1/0, kind DeviceNotRegistered',
    [out.receipts_waiting_runs, out.receipts_checked_runs, out.sum_receipt_tickets, out.sum_receipt_ok, out.sum_receipt_errors, out.sum_receipt_missing, out.receipt_kinds],
    [1, 1, 3, 2, 1, 0, { DeviceNotRegistered: 1 }])
  t('probe prints no ticket id', JSON.stringify(out).includes(TID), false)
  await db.query(`DELETE FROM public.duty_push_runs WHERE outcome = 'sent' AND started_at > now() - interval '3 hours'`)
}

console.log('── red-first mutants (each breaks ONE thing; the file itself must refuse; the anchor is asserted present)')
await mutant('15-minute wait removed', `AND r.finished_at <= p_at - interval '15 minutes')`, `AND r.finished_at <= p_at)`, 'must not be due before 15 minutes')
await mutant('15 minutes -> 5 minutes', `AND r.finished_at <= p_at - interval '15 minutes')`, `AND r.finished_at <= p_at - interval '5 minutes')`, 'must not be due')
await mutant('checked rows still due (receipts_checked_at test removed)', `       AND r.receipts_checked_at IS NULL\n`, ``, 'already-checked')
await mutant('NULL ids still due', `WHERE r.ticket_ids IS NOT NULL\n       AND r.receipts_checked_at`, `WHERE r.receipts_checked_at`, 'NULL ids')
await mutant('24 h null-out removed from the cron command', `UPDATE public.duty_push_runs SET ticket_ids = NULL\n   WHERE ticket_ids IS NOT NULL AND finished_at < now() - interval '24 hours';\n`, ``, 'lost its gate, 24 h null-out')
await mutant('24 h -> 48 h in the null-out (the command-text check refuses)', `finished_at < now() - interval '24 hours'`, `finished_at < now() - interval '48 hours'`, 'lost its gate, 24 h null-out')
await mutant('grant to authenticated', `REVOKE ALL ON FUNCTION public.duty_push_receipts_due(timestamptz) FROM PUBLIC, anon, authenticated;`, `REVOKE ALL ON FUNCTION public.duty_push_receipts_due(timestamptz) FROM PUBLIC, anon;\nGRANT EXECUTE ON FUNCTION public.duty_push_receipts_due(timestamptz) TO authenticated;`, 'must not be executable by anon or authenticated')
await mutant('left executable by PUBLIC', `REVOKE ALL ON FUNCTION public.duty_push_receipts_due(timestamptz) FROM PUBLIC, anon, authenticated;`, `REVOKE ALL ON FUNCTION public.duty_push_receipts_due(timestamptz) FROM anon, authenticated;`, 'must not be executable by anon or authenticated')
await mutant('wrong schedule', `cron.schedule('duty-push-receipts', '13,43 * * * *'`, `cron.schedule('duty-push-receipts', '13,43,58 * * * *'`, 'is not active at 13,43')
await mutant('timeout dropped', `    timeout_milliseconds := 60000)\n  WHERE public.duty_push_receipts_due();`, `    timeout_milliseconds := 5000)\n  WHERE public.duty_push_receipts_due();`, 'lost its gate')
await mutant('gate dropped from the cron command', `  WHERE public.duty_push_receipts_due();\n$job$`, `  ;\n$job$`, 'lost its gate')
await mutant('labels unchanged', `schedule_note = '7 5 * * *' WHERE key = 'daily-health'`, `schedule_note = '0 5 * * *' WHERE key = 'daily-health'`, 'labels')
await mutant('one label update matches no row', `WHERE key = 'duyurular-paused-recheck' AND schedule_note IS NOT DISTINCT FROM '0 6 * * 1'`, `WHERE key = 'duyurular-paused-recheck-x' AND schedule_note IS NOT DISTINCT FROM '0 6 * * 1'`, 'expected one row changed')
await mutant('data_jobs row missing', `('duty-push-receipts', 'cron_http', 'health', ARRAY['duty-push-receipts'], NULL, NULL, 35)`, `('duty-push-receipts-x', 'cron_http', 'health', ARRAY['duty-push-receipts-x'], NULL, NULL, 35)`, 'exactly one data_jobs row owning')
await mutant('checked CHECK weakened (sum no longer enforced): the in-file CHECK probe notices', `AND receipt_ok + receipt_errors + receipt_missing = receipt_tickets));`, `));`, 'probe failed')
await mutant('ticket cap CHECK removed: the in-file CHECK probe notices', `cardinality(ticket_ids) <= 10000 AND finished_at IS NOT NULL`, `finished_at IS NOT NULL`, 'probe failed')
await mutant('duty-push job touched in the same file', `SELECT cron.schedule('duty-push-receipts'`, `SELECT cron.alter_job((SELECT jobid FROM cron.job WHERE jobname='duty-push'), schedule := '1,31 * * * *');\nSELECT cron.schedule('duty-push-receipts'`, 'the duty-push job changed')

console.log(fail ? `\n${fail} FAILED` : '\nall checks passed')
process.exit(fail ? 1 : 0)
