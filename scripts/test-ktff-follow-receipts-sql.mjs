// 20261289 — Canlı Skor follow push receipts (supabase/migrations/20261289_ktff_follow_receipts.sql) against a Supabase-shaped Postgres
// (scripts/migration-harness.mjs; PGlite = PostgreSQL 18, prod is older). By hand:  node scripts/test-ktff-follow-receipts-sql.mjs
// Order: Data jobs (20261205/10/11/18, 20261228, 20261250/53, 20261273) -> 20261275 -> 20261283 -> 20261289. Modelled on test-duty-push-receipts-sql.mjs.
// Evidence of: the file's own assertions run clean, the red-first mutants are each REFUSED by the file itself, the gate and CHECKs measured from
// outside with roles (each denial beside its positive control), ktff_follow_sends untouched, the verify_schema.sql tokens green after the apply and
// red before. NOT evidence of: pg_cron / Vault / pg_net on the real database (cron.*, net.*, vault.* are stubs), PG 17 or older renderings.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { freshDb, asRole } from './migration-harness.mjs'

const rel = p => fileURLToPath(new URL(p, import.meta.url))
const MIG = rel('../supabase/migrations/')
const FILES = readdirSync(MIG)
const read = f => readFileSync(MIG + f, 'utf8')
const nonotify = s => s.replace(/^NOTIFY pgrst.*$/m, '')
const RCPT = FILES.find(f => /^\d+_ktff_follow_receipts\.sql$/.test(f))
assert.ok(RCPT, '20261289 file not found')
const U1 = '00000000-0000-0000-0000-0000000000b1'
const CUST_ID = '00000000-0000-0000-0000-0000000000c1'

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
  return db
}

const msg = r => (r.ok ? 'ALLOWED' : /permission denied/.test(r.msg) ? 'permission denied' : r.msg)

// every non-probe data_jobs INSERT of a file that no test file applies, replayed from the real files, so display positions already taken live
// (the sort a new row wants) are taken here too. Files applied above are not replayed.
const APPLIED = new Set([...PRE, '20261205_data_jobs.sql', '20261210_data_jobs_switches.sql', '20261275_ktff_follow.sql', '20261283_ktff_follow_no_token.sql', '20261276_event_jobs_data_jobs.sql'])
const LATER = FILES.filter(f => f > '20261210' && f < RCPT && !APPLIED.has(f))
const LATER_JOB_INSERTS = LATER.flatMap(f =>
  [...read(f).matchAll(/^[ \t]*INSERT INTO public\.data_jobs \(key[^;]*?VALUES\s*\('(?!probe-)[\s\S]*?;$/gm)].map(m => [f, m[0].trim()]))
const ALL_REAL_INSERTS = LATER.flatMap(f =>
  [...read(f).matchAll(/INSERT INTO public\.data_jobs \(/g)].filter(m => !/'probe-/.test(read(f).slice(m.index, m.index + 400))).map(() => f))
assert.deepStrictEqual(LATER_JOB_INSERTS.map(([f]) => f), ALL_REAL_INSERTS,
  'every non-probe data_jobs insert of a file not applied here must be replayed (one the regex cannot read would leave its display position free here but taken on prod)')
console.log('  replayed data_jobs inserts:', LATER_JOB_INSERTS.map(([f, sql]) => `${f.slice(0, 8)}x${(sql.match(/\(\s*'[a-z0-9-]+'/g) || []).length}`).join(' '))

const build = async () => {
  const d = await base()
  for (const f of ['20261275_ktff_follow.sql', '20261283_ktff_follow_no_token.sql']) {
    const r = await run(d, nonotify(read(f))); assert.ok(r.ok, `${f} must apply: ${r.msg}`)
  }
  for (const [f, sql] of LATER_JOB_INSERTS) {
    const r = await run(d, sql); assert.ok(r.ok, `${f} data_jobs insert must replay: ${r.msg}`)
  }
  // one real-shaped ledger row, so "ktff_follow_sends untouched" covers rows as well as the definition
  await d.exec(`INSERT INTO auth.users (id) VALUES ('${U1}'); INSERT INTO public.profiles (id) VALUES ('${U1}');
    INSERT INTO public.ktff_follow_sends (user_id, match_id, kind, announced_kickoff_at) VALUES ('${U1}', 7, 'reminder', now())`)
  return d
}
const RCPT_SQL = read(RCPT)
const mutant = async (label, from, to, want) => {
  assert.ok(RCPT_SQL.includes(from), `${label}: anchor not in file: ${from}`)
  const mutated = RCPT_SQL.replace(from, () => to)
  assert.ok(mutated !== RCPT_SQL, `${label}: mutation did not land`)
  const d = await build()
  const r = await run(d, nonotify(mutated))
  const caught = !r.ok && r.msg.includes(want)
  t(`red-first ${label}`, caught ? 'caught' : `NOT caught: ${r.ok ? 'applied' : r.msg}`, 'caught')
  if (caught) console.log(`      refusal: ${r.msg}`)
}
const SENDS_SNAP = `SELECT md5(concat_ws('|',
  (SELECT string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || ':' || a.attnotnull::text, ',' ORDER BY a.attnum) FROM pg_attribute a WHERE a.attrelid = 'public.ktff_follow_sends'::regclass AND a.attnum > 0 AND NOT a.attisdropped),
  (SELECT string_agg(conname || pg_get_constraintdef(oid), ',' ORDER BY conname) FROM pg_constraint WHERE conrelid = 'public.ktff_follow_sends'::regclass),
  (SELECT string_agg(indexdef, ',' ORDER BY indexname) FROM pg_indexes WHERE tablename = 'ktff_follow_sends'),
  (SELECT relrowsecurity::text || coalesce(relacl::text, '-') || coalesce(obj_description(oid, 'pg_class'), '-') FROM pg_class WHERE oid = 'public.ktff_follow_sends'::regclass),
  (SELECT count(*)::text FROM pg_policies WHERE tablename = 'ktff_follow_sends'))) AS m`

console.log('── 20261289 applied on top of the Data jobs files + 20261275 + 20261283: the file\'s own assertions + probes')
const db = await build()
const q = async sql => (await db.query(sql)).rows
const before = {
  push: (await q(`SELECT md5(concat_ws('|', schedule, command, active::text, username)) m FROM cron.job WHERE jobname='ktff-follow-push'`))[0].m,
  purge: (await q(`SELECT md5(concat_ws('|', schedule, command, active::text, username)) m FROM cron.job WHERE jobname='purge-ktff-follows'`))[0].m,
  dueAt: (await q(`SELECT md5(pg_get_functiondef('public.ktff_follow_due_at(timestamptz)'::regprocedure)) m`))[0].m,
  due: (await q(`SELECT md5(pg_get_functiondef('public.ktff_follow_due()'::regprocedure)) m`))[0].m,
  sends: (await q(SENDS_SNAP))[0].m,
  cols: (await q(`SELECT count(*)::int n FROM information_schema.columns WHERE table_name='ktff_follow_runs'`))[0].n,
  jobs: (await q(`SELECT count(*)::int n FROM data_jobs`))[0].n,
}
t('before: the ledger row is there (positive control for the untouched check)', (await q(`SELECT count(*)::int n FROM public.ktff_follow_sends`))[0].n, 1)
t('before: no row owns display position 66, but 64 and 65 are the two ktff rows (the replay is real)',
  [(await q(`SELECT count(*)::int n FROM data_jobs WHERE sort = 66`))[0].n, (await q(`SELECT key FROM data_jobs WHERE sort IN (64, 65) ORDER BY sort`)).map(r => r.key)], [0, ['ktff-follow-push', 'purge-ktff-follows']])
const res = await run(db, nonotify(RCPT_SQL))
t('the exact file applies', [res.ok, res.msg ?? null], [true, null])
console.log('  NOTICE lines printed by the file:')
for (const n of res.notices ?? []) console.log('    ' + n)
t('NOTICES carry no user / token / id / count words', (res.notices ?? []).every(n => !/\b(users?|tokens?|notified|push_ok|tickets?)\b/i.test(n) && !/[0-9a-f]{8}-[0-9a-f]{4}/.test(n) && !/\d{3,}/.test(n.replace(/2026128\d/g, ''))), true)

console.log('── state after the apply (measured from outside the file)')
t('before + 7 columns; the 7 new ones are present',
  [(await q(`SELECT count(*)::int n FROM information_schema.columns WHERE table_name='ktff_follow_runs'`))[0].n - before.cols,
   (await q(`SELECT column_name FROM information_schema.columns WHERE table_name='ktff_follow_runs' AND column_name IN ('ticket_ids','receipts_checked_at','receipt_tickets','receipt_ok','receipt_errors','receipt_missing','receipt_kinds') ORDER BY 1`)).map(r => r.column_name)],
  [7, ['receipt_errors', 'receipt_kinds', 'receipt_missing', 'receipt_ok', 'receipt_tickets', 'receipts_checked_at', 'ticket_ids']])
t('cron job: exactly one, 28,58 * * * *, active', (await q(`SELECT schedule, active FROM cron.job WHERE jobname='ktff-follow-receipts'`)), [{ schedule: '28,58 * * * *', active: true }])
{
  // the harness cron rows carry stub schedules, so read the real ones: every cron.schedule('name', 'minute ...') in supabase/migrations/ (applied or since replaced), minute field expanded; the every-minute live-scores polls (paused) are left out, they overlap every minute by design
  const minutes = f => { const m = f.split(' ')[0]; return m === '*' ? [...Array(60).keys()] : m.startsWith('*/') ? [...Array(60).keys()].filter(x => x % +m.slice(2) === 0) : m.split(',').flatMap(x => /^\d+$/.test(x) ? [+x] : []) }
  const used = []
  for (const f of FILES) for (const m of read(f).matchAll(/cron\.schedule\(\s*'([a-z0-9-]+)',\s*'([^']+)'/g)) if (m[1] !== 'ktff-follow-receipts' && m[2].split(' ')[0] !== '*' && (minutes(m[2]).includes(28) || minutes(m[2]).includes(58))) used.push(`${f.slice(0, 8)} ${m[1]} ${m[2]}`)
  const control = []
  for (const f of FILES) for (const m of read(f).matchAll(/cron\.schedule\(\s*'(ktff-follow-push|duty-push-receipts)',\s*'([^']+)'/g)) control.push(`${m[1]} ${minutes(m[2]).join('/')}`)
  t('positive control: the minute reader sees the ktff push (11,26,41,56) and duty receipts (13,43)', [...new Set(control)].sort(), ['duty-push-receipts 13/43', 'ktff-follow-push 11/26/41/56'])
  t('no cron.schedule in any migration (other than this one) has minute 28 or 58 in its minute field', used, [])
}
t('exactly one job calls the gate', (await q(`SELECT count(*)::int n FROM cron.job WHERE command LIKE '%ktff_follow_receipts_due()%'`))[0].n, 1)
t('ktff-follow-push job, purge job, ktff_follow_due_at and ktff_follow_due unchanged',
  [(await q(`SELECT md5(concat_ws('|', schedule, command, active::text, username)) m FROM cron.job WHERE jobname='ktff-follow-push'`))[0].m === before.push,
   (await q(`SELECT md5(concat_ws('|', schedule, command, active::text, username)) m FROM cron.job WHERE jobname='purge-ktff-follows'`))[0].m === before.purge,
   (await q(`SELECT md5(pg_get_functiondef('public.ktff_follow_due_at(timestamptz)'::regprocedure)) m`))[0].m === before.dueAt,
   (await q(`SELECT md5(pg_get_functiondef('public.ktff_follow_due()'::regprocedure)) m`))[0].m === before.due], [true, true, true, true])
t('ktff_follow_sends (columns, constraints, indexes, grants, comment, policy count) unchanged', (await q(SENDS_SNAP))[0].m === before.sends, true)
t('data_jobs: one row added, shape as intended',
  [(await q(`SELECT count(*)::int n FROM data_jobs`))[0].n - before.jobs, (await q(`SELECT runner, kind, cron_jobnames, schedule_note, switchable, paused, expected_every, sort FROM data_jobs WHERE key='ktff-follow-receipts'`))],
  [1, [{ runner: 'cron_http', kind: 'health', cron_jobnames: ['ktff-follow-receipts'], schedule_note: null, switchable: false, paused: false, expected_every: null, sort: 66 }]])
t('ledger row written by the file itself', (await q(`SELECT count(*)::int n FROM schema_migrations_applied WHERE filename = '${RCPT}'`))[0].n, 1)
t('RLS on, zero policies, no anon/authenticated grants on the table; service_role can UPDATE (positive control)',
  (await q(`SELECT (SELECT relrowsecurity FROM pg_class WHERE oid='public.ktff_follow_runs'::regclass) rls, (SELECT count(*)::int FROM pg_policies WHERE tablename='ktff_follow_runs') pol,
    has_table_privilege('anon','public.ktff_follow_runs','SELECT') a, has_table_privilege('authenticated','public.ktff_follow_runs','SELECT') u, has_table_privilege('service_role','public.ktff_follow_runs','UPDATE') s`))[0],
  { rls: true, pol: 0, a: false, u: false, s: true })

console.log('── the gate, measured from outside (service_role writes, fixed p_at)')
const P = '2026-12-01 12:00+00'
const svc = sql => asRole(db, 'service_role', null, sql)
const gate = async () => (await q(`SELECT public.ktff_follow_receipts_due('${P}') b`))[0].b
const ID1 = '11111111-1111-1111-1111-111111111111'
const ins = (fin, ids) => svc(`INSERT INTO public.ktff_follow_runs (started_at, finished_at, outcome, ticket_ids) VALUES ('${P}'::timestamptz - interval '3 hours', '${P}'::timestamptz - interval '${fin}', 'sent', ${ids})`)
t('empty table: not due', await gate(), false)
t('insert (service_role, positive control)', (await ins('16 minutes', `ARRAY['${ID1}']`)).ok, true)
t('finished 16 min before p_at, ids present: due', await gate(), true)
await db.exec(`DELETE FROM public.ktff_follow_runs`)
await ins('14 minutes', `ARRAY['${ID1}']`)
t('finished 14 min before: not due (15 min wait)', await gate(), false)
await db.exec(`DELETE FROM public.ktff_follow_runs`)
await ins('15 minutes', `ARRAY['${ID1}']`)
t('finished exactly 15 min before: due (boundary)', await gate(), true)
await db.exec(`DELETE FROM public.ktff_follow_runs`)
await svc(`INSERT INTO public.ktff_follow_runs (started_at, finished_at, outcome, ticket_ids, receipts_checked_at, receipt_tickets, receipt_ok, receipt_errors, receipt_missing, receipt_kinds) VALUES ('${P}'::timestamptz - interval '3 hours', '${P}'::timestamptz - interval '2 hours', 'sent', ARRAY['${ID1}'], now(), 1, 1, 0, 0, '{}')`)
t('already checked: not due', await gate(), false)
await db.exec(`DELETE FROM public.ktff_follow_runs`)
await ins('2 hours', 'NULL')
t('NULL ids: not due', await gate(), false)
await db.exec(`DELETE FROM public.ktff_follow_runs`)

console.log('── CHECKs and who can call (each denial with its positive control)')
const bad = async (name, sql) => { const r = await svc(sql); t(name, [r.ok, /check constraint/.test(r.msg || '')], [false, true]) }
await bad('checked with ok+errors+missing != tickets: rejected', `INSERT INTO public.ktff_follow_runs (outcome, receipts_checked_at, receipt_tickets, receipt_ok, receipt_errors, receipt_missing, receipt_kinds) VALUES ('sent', now(), 3, 1, 1, 0, '{}')`)
await bad('checked with a NULL count: rejected', `INSERT INTO public.ktff_follow_runs (outcome, receipts_checked_at, receipt_tickets, receipt_ok, receipt_errors, receipt_kinds) VALUES ('sent', now(), 1, 1, 0, '{}')`)
await bad('receipt_kinds as an array: rejected', `INSERT INTO public.ktff_follow_runs (outcome, receipt_kinds) VALUES ('sent', '[]')`)
await bad('negative count: rejected', `INSERT INTO public.ktff_follow_runs (outcome, receipt_ok) VALUES ('sent', -1)`)
await bad('ticket ids without finished_at: rejected', `INSERT INTO public.ktff_follow_runs (outcome, ticket_ids) VALUES ('running', ARRAY['x'])`)
await bad('10001 ticket ids: rejected', `INSERT INTO public.ktff_follow_runs (outcome, finished_at, ticket_ids) SELECT 'sent', now(), array_agg('x'::text) FROM generate_series(1, 10001)`)
t('10000 ticket ids: accepted (positive control for the cap)', (await svc(`INSERT INTO public.ktff_follow_runs (outcome, finished_at, ticket_ids) SELECT 'sent', now(), array_agg('x'::text) FROM generate_series(1, 10000)`)).ok, true)
t('consistent checked row: accepted (positive control)', (await svc(`INSERT INTO public.ktff_follow_runs (outcome, receipts_checked_at, receipt_tickets, receipt_ok, receipt_errors, receipt_missing, receipt_kinds) VALUES ('sent', now(), 3, 1, 1, 1, '{"DeviceNotRegistered":1}')`)).ok, true)
t('the sender\'s own finish patch (counts + outcome + no_token, no ticket_ids) still fits the old CHECKs (a pre-receipts function keeps working)',
  (await svc(`INSERT INTO public.ktff_follow_runs (outcome, finished_at, reminders, push_attempted, push_ok, no_token, error_kinds) VALUES ('sent', now(), 1, 1, 1, 0, '{}')`)).ok, true)
await db.exec(`DELETE FROM public.ktff_follow_runs`)
t('gate: anon / authenticated denied; owner and service_role allowed (positive controls)',
  [msg(await asRole(db, 'anon', null, `SELECT public.ktff_follow_receipts_due()`)),
   msg(await asRole(db, 'authenticated', CUST_ID, `SELECT public.ktff_follow_receipts_due()`)),
   msg(await asRole(db, null, null, `SELECT public.ktff_follow_receipts_due() b`)),
   msg(await asRole(db, 'service_role', null, `SELECT public.ktff_follow_receipts_due() b`))],
  ['permission denied', 'permission denied', 'ALLOWED', 'ALLOWED'])
t('table: anon / authenticated cannot read ticket_ids; service_role can (positive control)',
  [msg(await asRole(db, 'anon', null, `SELECT ticket_ids FROM public.ktff_follow_runs`)), msg(await asRole(db, 'authenticated', CUST_ID, `SELECT ticket_ids FROM public.ktff_follow_runs`)),
   msg(await asRole(db, 'service_role', null, `SELECT ticket_ids FROM public.ktff_follow_runs`))], ['permission denied', 'permission denied', 'ALLOWED'])
t('table: anon / authenticated cannot write ticket_ids either',
  [msg(await asRole(db, 'anon', null, `UPDATE public.ktff_follow_runs SET ticket_ids = NULL`)), msg(await asRole(db, 'authenticated', CUST_ID, `UPDATE public.ktff_follow_runs SET ticket_ids = NULL`))], ['permission denied', 'permission denied'])
t('gate attributes: STABLE SQL INVOKER search_path empty, owner postgres',
  (await q(`SELECT provolatile, prosecdef, proconfig::text cfg, pg_get_userbyid(proowner) o FROM pg_proc WHERE oid='public.ktff_follow_receipts_due(timestamptz)'::regprocedure`))[0],
  { provolatile: 's', prosecdef: false, cfg: '{"search_path=\\"\\""}', o: 'postgres' })

console.log('── the cron command run as a whole (null-out, then gate)')
{
  const cmd = (await q(`SELECT command FROM cron.job WHERE jobname='ktff-follow-receipts'`))[0].command
  await db.exec(`DELETE FROM public.ktff_follow_runs; TRUNCATE net.calls`)
  await db.exec(`INSERT INTO public.ktff_follow_runs (started_at, finished_at, outcome, ticket_ids) VALUES (now() - interval '26 hours', now() - interval '25 hours', 'sent', ARRAY['${ID1}']), (now() - interval '2 hours', now() - interval '23 hours' + interval '22 hours', 'sent', ARRAY['${ID1}'])`)
  await db.exec(cmd)
  t('25 h old run nulled, 1 h old run kept; the HTTP call is made once (the young run is due), url path',
    [(await q(`SELECT count(*)::int n FROM public.ktff_follow_runs WHERE ticket_ids IS NULL`))[0].n, (await q(`SELECT count(*)::int n FROM public.ktff_follow_runs WHERE ticket_ids IS NOT NULL`))[0].n,
     (await q(`SELECT url FROM net.calls`))], [1, 1, [{ url: 'https://jeihxnwqytnxtytgkzgf.supabase.co/functions/v1/ktff-follow-receipts' }]])
  await db.exec(`DELETE FROM public.ktff_follow_runs; TRUNCATE net.calls`)
  await db.exec(`INSERT INTO public.ktff_follow_runs (started_at, finished_at, outcome, ticket_ids) VALUES (now() - interval '26 hours', now() - interval '25 hours', 'sent', ARRAY['${ID1}'])`)
  await db.exec(cmd)
  t('only an expired run: nulled and NO call made', [(await q(`SELECT count(*)::int n FROM public.ktff_follow_runs WHERE ticket_ids IS NULL`))[0].n, (await q(`SELECT count(*)::int n FROM net.calls`))[0].n], [1, 0])
  await db.exec(`DELETE FROM public.ktff_follow_runs`)
}

console.log('── the purge job still deletes old runs with their ticket ids (the 90-day purge is untouched)')
{
  await db.exec(`INSERT INTO public.ktff_follow_runs (started_at, finished_at, outcome) VALUES (now() - interval '91 days', now() - interval '91 days', 'sent'), (now() - interval '1 day', now() - interval '1 day', 'sent')`)
  await db.exec((await q(`SELECT command FROM cron.job WHERE jobname = 'purge-ktff-follows'`))[0].command)
  t('purge keeps the 1-day-old run and removes the 91-day-old one', (await q(`SELECT count(*)::int n FROM public.ktff_follow_runs`))[0].n, 1)
  await db.exec(`DELETE FROM public.ktff_follow_runs`)
}

console.log('── supabase/verify_schema.sql: the 1289 tokens and registrations, run on the applied db (and red before the apply)')
{
  const VS = readFileSync(rel('../supabase/verify_schema.sql'), 'utf8')
  const a1 = VS.indexOf('    -- 1289-BEGIN'), b1 = VS.indexOf('    -- 1289-END')
  assert.ok(a1 > 0 && b1 > a1, '1289 token block not found')
  const tokens = async d => (await d.query(`SELECT * FROM (SELECT ''::text AS m, ''::text AS o, true AS ok WHERE false ${VS.slice(a1, b1)}) t`)).rows
  const tk = await tokens(db)
  t('H tokens: count, then all true after the apply', [tk.length, tk.every(r => r.ok === true)], [2, true])
  const qFrom = VS.indexOf("SELECT '20261289_ktff_follow_receipts', 'ktff-follow-receipts: exactly one job")
  const qTo = VS.indexOf('ORDER BY status ASC, migration;', qFrom)
  assert.ok(qFrom > 0 && qTo > qFrom, 'Q2 token not found')
  const qSql = VS.slice(qFrom, qTo)
  t('Q2 cron token: OK after the apply', (await db.query(qSql, [], { rowMode: 'array' })).rows[0][2], 'OK')
  const pre = await build()
  t('H tokens: every one red before the apply', (await tokens(pre)).map(r => r.ok), [false, false])
  t('Q2 cron token: red text before the apply', (await pre.query(qSql, [], { rowMode: 'array' })).rows[0][2], 'ktff-follow-receipts IS NOT THE ACTIVE JOB AT 28,58 * * * * WITH THE NULL-OUT, THE GATE, THE VAULT LOOKUP AND THE 60 s TIMEOUT ← FIX (20261289)')
  const regs = [...VS.matchAll(/\('20261289_ktff_follow_receipts','([a-z_]+)'(?:,'([a-z_]+)')?\)/g)].map(m => [m[1], m[2]])
  const exists = async ([x, col]) => {
    if (col) return (await db.query(`SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.${x}') AND attname = '${col}' AND attnum > 0 AND NOT attisdropped`)).rows.length === 1
    return (await db.query(`SELECT EXISTS (SELECT 1 FROM pg_proc WHERE proname = '${x}' AND pronamespace = 'public'::regnamespace) OR EXISTS (SELECT 1 FROM pg_constraint WHERE conname = '${x}') AS e`)).rows[0].e
  }
  const missing = []
  for (const r of regs) if (!(await exists(r))) missing.push(r.join('.'))
  t(`A-F registrations of 20261289 resolve (${regs.length} read from verify_schema.sql; 7 columns + 1 function + 4 constraints)`, [regs.length, missing], [12, []])
  const redTok = async (name, breakSql, fixSql) => {
    await db.exec(breakSql)
    const bad = (await tokens(db)).filter(r => r.ok !== true).length
    await db.exec(fixSql)
    t(`RED: ${name} turns a token false; green again after restoring`, [bad > 0, (await tokens(db)).every(r => r.ok === true)], [true, true])
  }
  await redTok('authenticated may execute the gate', 'GRANT EXECUTE ON FUNCTION public.ktff_follow_receipts_due(timestamptz) TO authenticated', 'REVOKE EXECUTE ON FUNCTION public.ktff_follow_receipts_due(timestamptz) FROM authenticated')
  await redTok('the gate granted to PUBLIC', 'GRANT EXECUTE ON FUNCTION public.ktff_follow_receipts_due(timestamptz) TO PUBLIC', 'REVOKE EXECUTE ON FUNCTION public.ktff_follow_receipts_due(timestamptz) FROM PUBLIC')
  await redTok('a client column grant on ticket_ids', 'GRANT SELECT (ticket_ids) ON public.ktff_follow_runs TO authenticated', 'REVOKE SELECT (ticket_ids) ON public.ktff_follow_runs FROM authenticated')
  await redTok('the data_jobs row made switchable', `UPDATE public.data_jobs SET switchable = true WHERE key = 'ktff-follow-receipts'`, `UPDATE public.data_jobs SET switchable = false WHERE key = 'ktff-follow-receipts'`)
  await redTok('the sum CHECK dropped', 'ALTER TABLE public.ktff_follow_runs DROP CONSTRAINT ktff_follow_runs_receipt_checked_check', `ALTER TABLE public.ktff_follow_runs ADD CONSTRAINT ktff_follow_runs_receipt_checked_check CHECK (
    receipts_checked_at IS NULL OR (receipt_tickets IS NOT NULL AND receipt_ok IS NOT NULL AND receipt_errors IS NOT NULL AND receipt_missing IS NOT NULL AND receipt_kinds IS NOT NULL
      AND receipt_ok + receipt_errors + receipt_missing = receipt_tickets))`)
}

console.log('── refusals (the file stops, nothing applied)')
{
  const d = await build()
  await run(d, nonotify(RCPT_SQL))
  const r = await run(d, nonotify(RCPT_SQL))
  t('applied twice: refused (columns exist)', [r.ok, (r.msg || '').includes('some receipt columns already exist')], [false, true])
  const d1 = await build()
  await d1.exec(`DELETE FROM cron.job WHERE jobname = 'ktff-follow-push'`)
  const r1 = await run(d1, nonotify(RCPT_SQL))
  t('no ktff-follow-push job: refused', [r1.ok, (r1.msg || '').includes('exactly one cron job named ktff-follow-push')], [false, true])
  const d2 = await build()
  await d2.exec(`DELETE FROM cron.job WHERE jobname = 'purge-ktff-follows'`)
  const r2 = await run(d2, nonotify(RCPT_SQL))
  t('no purge-ktff-follows job: refused', [r2.ok, (r2.msg || '').includes('exactly one cron job named purge-ktff-follows')], [false, true])
  const d3 = await build()
  await d3.exec(`SELECT cron.schedule('zz-other', '28,58 * * * *', 'SELECT 1')`)
  const r3 = await run(d3, nonotify(RCPT_SQL))
  t('another job already at 28,58: refused', [r3.ok, (r3.msg || '').includes('already exists')], [false, true])
  const d4 = await build()
  t('dovec-sync holds sort 27 as on prod (positive control for the replay)', (await d4.query(`SELECT key FROM data_jobs WHERE sort = 27`)).rows, [{ key: 'dovec-sync' }])
  await d4.exec(`UPDATE data_jobs SET sort = 66 WHERE key = 'dovec-sync'`)
  const r4 = await run(d4, nonotify(RCPT_SQL))
  t('display position 66 already taken: refused', [r4.ok, (r4.msg || '').includes('already has ktff-follow-receipts or sort 66')], [false, true])
  const d5 = await build()
  await d5.exec(`ALTER TABLE public.ktff_follow_runs ADD COLUMN ticket_ids text[]`)
  const r5 = await run(d5, nonotify(RCPT_SQL))
  t('a ticket_ids column already there: refused', [r5.ok, (r5.msg || '').includes('some receipt columns already exist')], [false, true])
}

console.log('── red-first mutants (each breaks ONE thing; the file itself must refuse; the anchor is asserted present)')
await mutant('15-minute wait removed', `AND r.finished_at <= p_at - interval '15 minutes')`, `AND r.finished_at <= p_at)`, 'must not be due before 15 minutes')
await mutant('15 minutes -> 5 minutes', `AND r.finished_at <= p_at - interval '15 minutes')`, `AND r.finished_at <= p_at - interval '5 minutes')`, 'must not be due')
await mutant('checked rows still due (receipts_checked_at test removed)', `       AND r.receipts_checked_at IS NULL\n`, ``, 'already-checked')
await mutant('NULL ids still due', `WHERE r.ticket_ids IS NOT NULL\n       AND r.receipts_checked_at`, `WHERE r.receipts_checked_at`, 'NULL ids')
await mutant('24 h null-out removed from the cron command', `UPDATE public.ktff_follow_runs SET ticket_ids = NULL\n   WHERE ticket_ids IS NOT NULL AND finished_at < now() - interval '24 hours';\n`, ``, 'lost its gate, 24 h null-out')
await mutant('24 h -> 48 h in the null-out (the command-text check refuses)', `finished_at < now() - interval '24 hours'`, `finished_at < now() - interval '48 hours'`, 'lost its gate, 24 h null-out')
await mutant('grant to authenticated', `REVOKE ALL ON FUNCTION public.ktff_follow_receipts_due(timestamptz) FROM PUBLIC, anon, authenticated;`, `REVOKE ALL ON FUNCTION public.ktff_follow_receipts_due(timestamptz) FROM PUBLIC, anon;\nGRANT EXECUTE ON FUNCTION public.ktff_follow_receipts_due(timestamptz) TO authenticated;`, 'must not be executable by anon')
await mutant('left executable by PUBLIC', `REVOKE ALL ON FUNCTION public.ktff_follow_receipts_due(timestamptz) FROM PUBLIC, anon, authenticated;`, `REVOKE ALL ON FUNCTION public.ktff_follow_receipts_due(timestamptz) FROM anon, authenticated;`, 'must not be executable by anon')
await mutant('wrong schedule', `cron.schedule('ktff-follow-receipts', '28,58 * * * *'`, `cron.schedule('ktff-follow-receipts', '28,58,13 * * * *'`, 'is not active at 28,58')
await mutant('timeout dropped', `    timeout_milliseconds := 60000)\n  WHERE public.ktff_follow_receipts_due();`, `    timeout_milliseconds := 5000)\n  WHERE public.ktff_follow_receipts_due();`, 'lost its gate')
await mutant('gate dropped from the cron command', `  WHERE public.ktff_follow_receipts_due();\n$job$`, `  ;\n$job$`, 'lost its gate')
await mutant('data_jobs row missing', `('ktff-follow-receipts', 'cron_http', 'health', ARRAY['ktff-follow-receipts'], NULL, NULL, 66)`, `('ktff-follow-receipts-x', 'cron_http', 'health', ARRAY['ktff-follow-receipts-x'], NULL, NULL, 66)`, 'exactly one data_jobs row owning')
await mutant('data_jobs row at the wrong sort', `ARRAY['ktff-follow-receipts'], NULL, NULL, 66)`, `ARRAY['ktff-follow-receipts'], NULL, NULL, 67)`, 'not the intended shape')
await mutant('checked CHECK weakened (sum no longer enforced): the in-file CHECK probe notices', `AND receipt_ok + receipt_errors + receipt_missing = receipt_tickets));`, `));`, 'probe failed')
await mutant('ticket cap CHECK removed: the in-file CHECK probe notices', `cardinality(ticket_ids) <= 10000 AND finished_at IS NOT NULL`, `finished_at IS NOT NULL`, 'probe failed')
await mutant('ktff-follow-push job touched in the same file', `SELECT cron.schedule('ktff-follow-receipts'`, `SELECT cron.unschedule('ktff-follow-push');\nSELECT cron.schedule('ktff-follow-push', '12,26,41,56 * * * *', 'SELECT 1');\nSELECT cron.schedule('ktff-follow-receipts'`, 'the ktff-follow-push job changed')
await mutant('purge job touched in the same file', `SELECT cron.schedule('ktff-follow-receipts'`, `SELECT cron.unschedule('purge-ktff-follows');\nSELECT cron.schedule('purge-ktff-follows', '19 3 * * *', 'SELECT 1');\nSELECT cron.schedule('ktff-follow-receipts'`, 'the purge-ktff-follows job changed')
await mutant('ktff_follow_due_at redefined in the same file', `-- ── gate ──`, `CREATE OR REPLACE FUNCTION public.ktff_follow_due_at(p_now timestamptz) RETURNS boolean LANGUAGE sql STABLE AS $f$ SELECT false $f$;\n-- ── gate ──`, 'ktff_follow_due_at changed')
await mutant('ktff_follow_sends granted to authenticated in the same file', `-- ── gate ──`, `GRANT SELECT ON public.ktff_follow_sends TO authenticated;\n-- ── gate ──`, 'ktff_follow_sends changed')
{
  const noDml = sql => !/\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM|TRUNCATE(\s+TABLE)?)\s+(ONLY\s+)?(public\.)?ktff_follow_sends\b/i.test(sql.replace(/--[^\n]*/g, ''))
  t('static: the migration text (comments stripped) has no INSERT/UPDATE/DELETE/TRUNCATE on ktff_follow_sends', noDml(RCPT_SQL), true)
  t('static check red-first: a DELETE on the ledger is noticed', noDml(RCPT_SQL.replace('-- ── gate ──', 'DELETE FROM public.ktff_follow_sends;\n-- ── gate ──')), false)
  t('static check red-first: an UPDATE on the ledger is noticed', noDml(RCPT_SQL.replace('-- ── gate ──', 'UPDATE ktff_follow_sends SET kind = kind;\n-- ── gate ──')), false)
}
{
  const d = await build()
  const def = (await d.query(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'data_job_runs_outcome_check'`)).rows[0].d
  assert.ok(def.includes("'warning'"), 'positive control: 20261283 is applied in the base')
  await d.exec(`ALTER TABLE public.data_job_runs DROP CONSTRAINT data_job_runs_outcome_check; ALTER TABLE public.data_job_runs ADD CONSTRAINT data_job_runs_outcome_check CHECK (outcome IN ('running','ok','failed','skipped_paused'))`)
  const r = await run(d, nonotify(RCPT_SQL))
  t('red-first: outcome CHECK without warning (20261283 missing) is refused', [r.ok, (r.msg || '').includes('20261283 (Data jobs warning grade) is not applied. Nothing applied.')], [false, true])
}
await mutant('a policy added to ktff_follow_sends in the same file', `-- ── gate ──`, `CREATE POLICY zz_open ON public.ktff_follow_sends FOR SELECT TO authenticated USING (true);\n-- ── gate ──`, 'ktff_follow_sends changed')

console.log(fail ? `\n${fail} FAILED` : '\nall checks passed')
process.exit(fail ? 1 : 0)
