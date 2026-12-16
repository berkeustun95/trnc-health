// Shared fixture for the 20261253 (partner names in the daily-health push) test and preview: the Supabase-shaped seed and the
// migration chain 20261205 -> 20261210 -> 20261211 -> 20261218 -> 20261250 -> 20261253, applied to PGlite (PostgreSQL 18).
// The seed block is a copy of scripts/test-daily-health-checks-sql.mjs plus a three-column eatery_partners stub; keep them in step.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { freshDb } from '../migration-harness.mjs'

export const rel = p => fileURLToPath(new URL(p, import.meta.url))

const MIG = rel('../../supabase/migrations/')
const FILES = readdirSync(MIG)
export const A = FILES.find(f => /^\d+_data_jobs_switches\.sql$/.test(f))
export const B = FILES.find(f => /^\d+_data_jobs_watchdog\.sql$/.test(f))
export const C = FILES.find(f => /^\d+_admin_alerts_english\.sql$/.test(f))
export const D = '20261250_daily_health_checks.sql'
export const E = '20261253_daily_health_item_names.sql'
assert.ok(A && B && C && FILES.includes(D) && FILES.includes(E), 'R2 files, the English-text file or the daily-health checks file not found')
export const read = f => readFileSync(MIG + f, 'utf8')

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
export const R1 = '20261205_data_jobs.sql'
const F196 = '20261196_marketplace_photo_review_reminder.sql'

// every cron job name 20261205 knows, so the coverage assertion is real
const r1src = read(R1)
const r1from = r1src.indexOf('INSERT INTO public.data_jobs (key')
const r1block = r1src.slice(r1from, r1src.indexOf("('purge-data-job-runs',", r1from) + 200)
const cronNames = [...new Set([...r1block.matchAll(/ARRAY\[([^\]]*)\]/g)].flatMap(m => [...m[1].matchAll(/'([a-z0-9-]+)'/g)].map(x => x[1])))]
  .filter(n => !['x', 'zz-probe-no-such-cron-job'].includes(n))
export const ADMIN = '00000000-0000-0000-0000-0000000000a1'
export const ADMIN2 = '00000000-0000-0000-0000-0000000000a2'
export const CUST = '00000000-0000-0000-0000-0000000000c1'

export const SEED = `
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
-- the one table the named push reads (20261115 has more columns; the renderer needs only these three)
CREATE TABLE public.eatery_partners (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), slug text NOT NULL UNIQUE, name text NOT NULL, is_active boolean NOT NULL DEFAULT false);
INSERT INTO public.eatery_partners (slug, name, is_active) VALUES ('bidda-badadez', 'Bidda Badadez', true), ('shut-partner', 'Shut Partner', false);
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

export const run = async (db, sql) => { try { await db.exec(sql); return { ok: true } } catch (e) { return { ok: false, msg: String(e.message || e).split('\n')[0] } } }
export const build = async (upTo) => {
  const db = await freshDb(SEED)
  const r1r = await run(db, read(R1).replace(/^NOTIFY pgrst.*$/m, ''))
  assert.ok(r1r.ok, 'R1 must apply: ' + r1r.msg)
  if (upTo >= 1) { const r = await run(db, read(A).replace(/^NOTIFY pgrst.*$/m, '')); if (!r.ok) throw new Error('A: ' + r.msg) }
  if (upTo >= 2) { const r = await run(db, read(B).replace(/^NOTIFY pgrst.*$/m, '')); if (!r.ok) throw new Error('B: ' + r.msg) }
  if (upTo >= 3) { const r = await run(db, read(C).replace(/^NOTIFY pgrst.*$/m, '')); if (!r.ok) throw new Error('C: ' + r.msg) }
  if (upTo >= 4) { const r = await run(db, read(D).replace(/^NOTIFY pgrst.*$/m, '')); if (!r.ok) throw new Error('D: ' + r.msg) }
  if (upTo >= 5) { const r = await run(db, read(E).replace(/^NOTIFY pgrst.*$/m, '')); if (!r.ok) throw new Error('E: ' + r.msg) }
  return db
}

// ─── 20261297 (Data jobs alert delivery): what its test and previewer add on top of build(5) ────────────────────────────────
// build(1..5) is untouched. This adds the live_score_editors table as 20261070 made it (one marked account, the everyday account =
// CUST), small stand-ins for the three functions the file must leave alone (dovec_health_watchdog, marketplace_photo_review_reminder
// is already the REAL body from build(), notify_admins has two overloads here so "all overloads" is exercised), and the grace start
// of every job moved to the past so a "stale" job can be made on purpose with a fixture clock.
export const MARKED = CUST
export const TOKEN_ADMIN = 'ExponentPushToken[aaa]'
export const TOKEN_CUST = 'ExponentPushToken[ccc]'
export const ALERT_EXTRA = `
CREATE TABLE public.live_score_editors (
  user_id   uuid        NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  added_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT live_score_editors_pkey PRIMARY KEY (user_id)
);
ALTER TABLE public.live_score_editors ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.live_score_editors FROM anon, authenticated;
GRANT SELECT ON TABLE public.live_score_editors TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.live_score_editors TO service_role;
CREATE POLICY live_score_editors_select_own ON public.live_score_editors FOR SELECT TO authenticated USING (user_id = auth.uid());
INSERT INTO public.live_score_editors (user_id, added_at) VALUES ('${MARKED}', '2026-11-01 10:00:00+00');
CREATE FUNCTION public.dovec_health_watchdog(p_now timestamptz DEFAULT now()) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $f$ BEGIN RETURN 0; END; $f$;
REVOKE ALL ON FUNCTION public.dovec_health_watchdog(timestamptz) FROM PUBLIC, anon, authenticated, service_role;
CREATE FUNCTION public.notify_admins(p_kind text, p_ref_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $f$ BEGIN NULL; END; $f$;
CREATE FUNCTION public.notify_admins(p_kind text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $f$ BEGIN NULL; END; $f$;
UPDATE public.data_jobs SET records_expected_from = '2020-01-01 00:00:00+00';
`
export const buildAlert = async () => {
  const db = await build(5)
  await db.exec(ALERT_EXTRA)
  return db
}

// The same chain with every later Data jobs migration production has (20261228 the KTFF job, 20261273 freshness, 20261274 KTFF codes,
// 20261276 event jobs, 20261275 follow (it rolled back once on the cron coverage check, so 20261276 goes first), 20261283 follow no-token), applied on the stand-ins their own tests use: vault, a pg_net with the
// timeout argument, a minimal events / facilities / event_* set (20261261 itself is not applied: its ledger row is recorded and the two
// event cron jobs exist), delete_own_account. Used by `node scripts/test-data-jobs-alert-delivery-sql.mjs --later`.
export const buildAlertLater = async () => {
  const db = await buildAlert()
  await db.exec(`
CREATE SCHEMA vault; CREATE TABLE vault.secrets (id serial PRIMARY KEY, name text UNIQUE, secret text);
CREATE VIEW vault.decrypted_secrets AS SELECT id, name, secret AS decrypted_secret FROM vault.secrets;
INSERT INTO vault.secrets (name, secret) VALUES ('novest_sync_key', 'x'), ('ktff_sync_key', 'x');
DROP FUNCTION net.http_post(text, jsonb, jsonb);
CREATE FUNCTION net.http_post(url text, body jsonb DEFAULT '{}', headers jsonb DEFAULT '{}', timeout_milliseconds int DEFAULT 5000) RETURNS bigint LANGUAGE sql AS $$ INSERT INTO net.calls (url, body) VALUES (url, body) RETURNING id $$;
INSERT INTO public.schema_migrations_applied (filename, checksum) VALUES ('20261261_event_going.sql', 'x');
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS is_anonymous boolean NOT NULL DEFAULT false;
CREATE TABLE public.events (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), title text, status text, starts_at timestamptz, ends_at timestamptz, event_date date, event_end_date date, deleted_at timestamptz);
CREATE TABLE public.facilities (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), provider_id uuid);
CREATE TABLE public.event_going (event_id uuid, user_id uuid); CREATE TABLE public.event_reminder_sends (event_id uuid, user_id uuid);
CREATE TABLE public.event_reminder_runs (id bigserial PRIMARY KEY, started_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz, outcome text NOT NULL DEFAULT 'running');
CREATE FUNCTION public.event_listed_until(e public.events) RETURNS timestamptz LANGUAGE sql STABLE AS $$ SELECT e.ends_at $$;
INSERT INTO cron.job (jobname, schedule, command) VALUES ('event-reminders', '*/10 * * * *', 'SELECT 1'), ('purge-event-going', '17 3 * * *', 'SELECT 1');
CREATE FUNCTION public.delete_own_account() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth AS $$ BEGIN DELETE FROM public.profiles WHERE id = auth.uid(); DELETE FROM auth.users WHERE id = auth.uid(); END $$;`)
  for (const f of ['20261228_live_scores_ktff.sql', '20261273_ktff_freshness.sql', '20261274_daily_health_ktff_scores.sql', '20261276_event_jobs_data_jobs.sql',
    '20261275_ktff_follow.sql', '20261283_ktff_follow_no_token.sql']) {
    const r = await run(db, read(f).replace(/^NOTIFY pgrst.*$/m, ''))
    if (!r.ok) { try { await db.exec('ROLLBACK') } catch {} ; await db.exec('RESET ROLE'); throw new Error(`later chain: ${f}: ${r.msg}`) }
  }
  return db
}
