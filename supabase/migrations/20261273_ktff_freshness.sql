-- ═══════════════════════════════════════════════════════════════════════════
-- 20261273 — KTFF live scores: its own freshness rule in Data jobs
-- ═══════════════════════════════════════════════════════════════════════════
--
-- WHAT CHANGES (Berke, 2026-12-10: "stale after 7 h outside match windows, stale after 45 min during a match window
-- (30 min before kick-off to 150 min after)").
--   1. public.ktff_window_open(p_at) — new, true when a ktff_fixtures row kicks off between p_at - 150 minutes and
--      p_at + 30 minutes. It is the window half of ktff_sync_due() (20261228), computed from p_at instead of now().
--      ktff_sync_due() itself is NOT touched: it drives the live cron job.
--   2. public.data_jobs_overview(): the 20261210 body, byte for byte, plus ONE new arm in the state CASE, after the second
--      stale arm and before ELSE 'ok'. The 15 output keys, the ACL and every other arm are unchanged.
--   3. data_jobs 'live-scores-ktff': expected_every NULL -> 7 hours, records_expected_from restamped to now().
--      (20261228 left expected_every NULL: "silent by design while KTFF's approval is pending and between match windows".
--      That intent is replaced: a failed run now says so, and silence is judged by the two rules below.)
--
-- THE RULES (state of the live-scores-ktff row; first arm that fits wins, as for every job)
--   inactive / paused                                   as before
--   no record at all                                    no_record until 7 h after records_expected_from, then stale
--   last run failed (or cut off)                        failed: wins over every stale arm below
--   last ok run older than 7 h                          stale (expected_every, the existing second stale arm)
--   INSIDE A MATCH WINDOW: stale when the window has been open for 45 minutes AND there has been no ok run in the
--   last 45 minutes. In SQL: ktff_window_open(now) AND ktff_window_open(now - 45 min) AND last ok older than 45 min.
--   Otherwise ok.
--   WHY THE ORDER: the window arm comes last, so a failed run, a pause, a missing cron job and "no record yet" are all
--   judged exactly as before. WHY TWO WINDOW TESTS: the 45-minute clock must start when the window OPENS, not at the last
--   success. A sync that is 5 hours old on a quiet afternoon is healthy; the minute a window opens it must not read stale.
--   While a window is open the cron job calls every 15 minutes (ticks :07 :22 :37 :52), so three missed ticks in a row
--   (45 min without an ok run) is the signal.
--   WHY 7 HOURS: on a quiet day ktff_sync_due() fires at the first tick after 6 hours of age, so the gap between
--   successes reaches about 6 h 15 min (plus up to 90 s of run time). 7 h leaves one missed tick of slack.
--   A 304 (unchanged) counts as ok: the edge function records ok for every run whose requests all came back 200 or 304.
--
-- WHO CAN EXECUTE WHAT
--   ktff_window_open(timestamptz): the owner only (revoked from PUBLIC, anon, authenticated, service_role). SECURITY
--   INVOKER, search_path pinned. It reads ktff_fixtures only. data_jobs_overview() stays owner-only; admins reach it through
--   admin_data_jobs() (SECURITY DEFINER, admin check inside) and the 30-minute watchdog (owner, cron). Nothing here is
--   callable by a customer, a guest, a provider or the anon key, and nothing here returns a user's data.
--   The watchdog is NOT changed: it already prints "<job>: failed" / "<job>: stale" from the overview.
--
-- DEPLOY ORDER. Function first (it starts recording; failed runs alert even before this file, because a failed last
-- record already reads failed), this file second, is the recommended order. Either order is quiet: the restamp gives the
-- job a fresh 7 h grace, so a migration applied before the function deploy reads no_record, never stale, for 7 h.
-- Hand POSTs with the service key are recorded like scheduled runs.
--
-- Public logs: no user ids or totals are printed. Re-runnable (CREATE OR REPLACE, idempotent UPDATE).
-- Apply: dry first, then -f apply=true after Berke's go. Needs 20261205, 20261210, 20261228 and 20261250 applied.
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ─── Pre-state ──────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF to_regprocedure('public.ktff_sync_due()') IS NULL OR to_regclass('public.ktff_fixtures') IS NULL THEN
    RAISE EXCEPTION '20261228 (ktff_sync_due, ktff_fixtures) is not applied';
  END IF;
  IF to_regprocedure('public.data_jobs_overview(timestamptz)') IS NULL THEN
    RAISE EXCEPTION '20261205 / 20261210 (data_jobs_overview) is not applied';
  END IF;
  IF (SELECT count(*) FROM public.data_jobs WHERE key = 'live-scores-ktff' AND runner = 'cron_http') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'data_jobs has no single cron_http row for live-scores-ktff';
  END IF;
END $$;

-- ─── 1. The window ──────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.ktff_window_open(p_at timestamptz)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM public.ktff_fixtures f
                  WHERE f.kickoff_at >= p_at - interval '150 minutes'
                    AND f.kickoff_at <= p_at + interval '30 minutes');
$$;

REVOKE ALL ON FUNCTION public.ktff_window_open(timestamptz) FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION public.ktff_window_open(timestamptz) IS
  'True when a KTFF fixture kicks off between p_at - 150 min and p_at + 30 min (the window half of ktff_sync_due). Owner only; used by data_jobs_overview. 20261273.';

-- ─── 2. data_jobs_overview(): the 20261210 body + one arm ───────────────────
CREATE OR REPLACE FUNCTION public.data_jobs_overview(p_now timestamptz DEFAULT now())
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  WITH runs AS (
    -- own records: data_job_runs (github + cron_http jobs only)
    SELECT r.job_key, r.started_at, r.finished_at,
           CASE r.outcome WHEN 'ok' THEN 'ok' WHEN 'running' THEN 'running'
                          WHEN 'skipped_paused' THEN 'skipped_paused' ELSE 'failed' END AS outcome,
           r.error_class, r.source, 'own'::text AS rec
      FROM public.data_job_runs r
      JOIN public.data_jobs dj ON dj.key = r.job_key AND dj.runner IN ('github', 'cron_http')
    UNION ALL
    -- own records: the existing duty-push log
    SELECT 'duty-push', p.started_at, p.finished_at,
           CASE p.outcome WHEN 'sent' THEN 'ok' WHEN 'no_duties' THEN 'ok' WHEN 'no_profiles' THEN 'ok'
                          WHEN 'running' THEN 'running' ELSE 'failed' END,
           CASE WHEN p.outcome IN ('sent', 'no_duties', 'no_profiles', 'running') THEN NULL
                WHEN p.outcome IN ('partial', 'push_failed', 'duty_query_failed', 'profiles_query_failed') THEN p.outcome
                ELSE 'unknown_outcome' END,
           'edge', 'own'
      FROM public.duty_push_runs p
    UNION ALL
    -- own records: the existing weekend-digest log; testers sends are not the weekly job
    SELECT 'weekend-digest', w.started_at, w.finished_at,
           CASE w.outcome WHEN 'sent' THEN 'ok' WHEN 'no_events' THEN 'ok' WHEN 'no_profiles' THEN 'ok'
                          WHEN 'running' THEN 'running' ELSE 'failed' END,
           CASE WHEN w.outcome IN ('sent', 'no_events', 'no_profiles', 'running') THEN NULL
                WHEN w.outcome IN ('partial', 'push_failed', 'events_query_failed', 'profiles_query_failed') THEN w.outcome
                ELSE 'unknown_outcome' END,
           'edge', 'own'
      FROM public.weekend_digest_runs w
     WHERE w.mode = 'all'
    UNION ALL
    -- cron_sql jobs ONLY: the statement runs inside the database, so cron's status is the result.
    -- Reads status + start/end times, nothing else (never return_message, never the command).
    -- Last 30 days only (the 5-minute job's history is large); older = no run row (reads stale when
    -- the job has expected_every). The row's time is coalesce(start_time, end_time): a pre-start
    -- failure has no start_time; a row with neither time is left out.
    SELECT dj.key, coalesce(d.start_time, d.end_time), d.end_time,
           CASE d.status WHEN 'succeeded' THEN 'ok'
                         WHEN 'starting' THEN 'running' WHEN 'connecting' THEN 'running'
                         WHEN 'sending' THEN 'running' WHEN 'running' THEN 'running' ELSE 'failed' END,
           CASE WHEN d.status IN ('succeeded', 'starting', 'connecting', 'sending', 'running') THEN NULL ELSE 'sql_failed' END,
           'cron_sql', 'cron_sql'
      FROM public.data_jobs dj
      JOIN cron.job j ON j.jobname = ANY (dj.cron_jobnames)
      JOIN cron.job_run_details d ON d.jobid = j.jobid
     WHERE dj.runner = 'cron_sql' AND coalesce(d.start_time, d.end_time) > p_now - interval '30 days'
  ), last_run AS (
    SELECT DISTINCT ON (job_key) job_key, started_at, finished_at, outcome, error_class, source, rec,
           (outcome = 'running' AND started_at < p_now - interval '15 minutes') AS cut_off
      FROM runs ORDER BY job_key, started_at DESC
  ), last_ok AS (
    SELECT job_key, max(coalesce(finished_at, started_at)) AS last_ok_at
      FROM runs WHERE outcome = 'ok' GROUP BY job_key
  ), job AS (
    SELECT d.*,
           (p_now > d.records_expected_from + d.expected_every) AS grace_over,
           CASE WHEN d.runner = 'github' THEN NULL
                ELSE (SELECT count(*) FROM cron.job j WHERE j.jobname = ANY (d.cron_jobnames) AND j.active) = cardinality(d.cron_jobnames)
           END AS cron_active,
           CASE WHEN d.runner = 'github' THEN d.schedule_note
                ELSE (SELECT string_agg(j.schedule, ' | ' ORDER BY j.jobname) FROM cron.job j WHERE j.jobname = ANY (d.cron_jobnames))
           END AS schedule,
           l.job_key AS l_key, l.started_at AS l_started, l.finished_at AS l_finished, l.outcome AS l_outcome,
           l.error_class AS l_class, l.source AS l_source, l.rec AS l_rec, l.cut_off AS l_cut,
           o.last_ok_at
      FROM public.data_jobs d
      LEFT JOIN last_run l ON l.job_key = d.key
      LEFT JOIN last_ok o ON o.job_key = d.key
  ), judged AS (
    SELECT j.*,
           CASE
             WHEN j.cron_active IS NOT DISTINCT FROM false THEN 'inactive'
             WHEN j.paused THEN 'paused'
             WHEN j.expected_every IS NOT NULL AND j.l_key IS NULL AND j.grace_over THEN 'stale'
             WHEN j.l_key IS NULL THEN 'no_record'
             WHEN j.l_outcome = 'failed' OR j.l_cut THEN 'failed'
             WHEN j.expected_every IS NOT NULL AND j.grace_over AND (j.last_ok_at IS NULL OR j.last_ok_at < p_now - j.expected_every) THEN 'stale'
             WHEN j.key = 'live-scores-ktff' AND p_now > j.records_expected_from + interval '45 minutes'
                  AND public.ktff_window_open(p_now) AND public.ktff_window_open(p_now - interval '45 minutes')
                  AND (j.last_ok_at IS NULL OR j.last_ok_at < p_now - interval '45 minutes') THEN 'stale'
             ELSE 'ok' END AS state
      FROM job j
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'key', j.key,
    'runner', j.runner,
    'kind', j.kind,
    'switchable', j.switchable,
    'paused', j.paused,
    'paused_note', j.paused_note,
    'paused_at', j.paused_at,
    'expected_every_seconds', extract(epoch FROM j.expected_every)::bigint,
    'schedule', j.schedule,
    'cron_active', j.cron_active,
    'last_run', CASE WHEN j.l_key IS NULL THEN NULL ELSE jsonb_build_object(
                  'started_at', j.l_started, 'finished_at', j.l_finished, 'outcome', j.l_outcome,
                  'error_class', CASE WHEN j.l_cut THEN 'cut_off' ELSE j.l_class END,
                  'source', j.l_source) END,
    'last_ok_at', j.last_ok_at,
    'record_source', CASE WHEN j.l_key IS NULL THEN NULL ELSE j.l_rec END,
    'state', j.state,
    'attention', (j.state IN ('failed', 'stale') OR (j.state = 'inactive' AND j.expected_every IS NOT NULL))
  ) ORDER BY j.sort, j.key), '[]'::jsonb)
  FROM judged j
$function$;

REVOKE ALL ON FUNCTION public.data_jobs_overview(timestamptz) FROM PUBLIC, anon, authenticated, service_role;

-- ─── 3. The job's own cadence: 7 hours, fresh grace ─────────────────────────
DO $$
DECLARE v_n int;
BEGIN
  UPDATE public.data_jobs SET expected_every = interval '7 hours', records_expected_from = now()
   WHERE key = 'live-scores-ktff' AND runner = 'cron_http';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'expected exactly one live-scores-ktff row to update, got %', v_n; END IF;
END $$;

-- ─── 4. Assertions ──────────────────────────────────────────────────────────
DO $$
DECLARE
  v_def   text;
  v_keys  int;
  v_state text;
  v_stale text := 'WHEN j.expected_every IS NOT NULL AND j.grace_over AND (j.last_ok_at IS NULL OR j.last_ok_at < p_now - j.expected_every) THEN ''stale''';
BEGIN
  -- ktff_window_open: one overload, INVOKER, STABLE, pinned search_path, the 150 / 30 predicate, owner only.
  IF (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'ktff_window_open') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'ktff_window_open: expected exactly one overload';
  END IF;
  IF NOT COALESCE((SELECT NOT p.prosecdef AND p.provolatile = 's' AND p.proconfig IS NOT NULL AND 'search_path=public, pg_temp' = ANY (p.proconfig)
                     FROM pg_proc p WHERE p.oid = to_regprocedure('public.ktff_window_open(timestamptz)')), false) THEN
    RAISE EXCEPTION 'ktff_window_open is missing, DEFINER, not STABLE, or has no pinned search_path';
  END IF;
  v_def := pg_get_functiondef(to_regprocedure('public.ktff_window_open(timestamptz)'));
  IF v_def NOT LIKE '%f.kickoff_at >= p_at - interval ''150 minutes''%' OR v_def NOT LIKE '%f.kickoff_at <= p_at + interval ''30 minutes''%' THEN
    RAISE EXCEPTION 'ktff_window_open does not carry the -150 / +30 minute predicate: %', v_def;
  END IF;
  IF has_function_privilege('anon', 'public.ktff_window_open(timestamptz)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.ktff_window_open(timestamptz)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.ktff_window_open(timestamptz)', 'EXECUTE') THEN
    RAISE EXCEPTION 'ktff_window_open is executable by a client role';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
              WHERE p.oid = to_regprocedure('public.ktff_window_open(timestamptz)') AND a.privilege_type = 'EXECUTE' AND a.grantee IS DISTINCT FROM p.proowner) THEN
    RAISE EXCEPTION 'ktff_window_open EXECUTE is held by someone other than its owner';
  END IF;
  IF NOT has_function_privilege(current_user, 'public.ktff_window_open(timestamptz)', 'EXECUTE')
     OR public.ktff_window_open(now()) IS NULL THEN
    RAISE EXCEPTION 'positive control: the owner cannot run ktff_window_open';
  END IF;

  -- data_jobs_overview: still INVOKER, pinned, owner only; the new arm sits after the second stale arm and before ELSE 'ok'.
  IF NOT COALESCE((SELECT NOT p.prosecdef AND p.proconfig = ARRAY['search_path=public'] FROM pg_proc p WHERE p.oid = to_regprocedure('public.data_jobs_overview(timestamptz)')), false) THEN
    RAISE EXCEPTION 'data_jobs_overview is missing, DEFINER, or has the wrong search_path';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
              WHERE p.oid = to_regprocedure('public.data_jobs_overview(timestamptz)') AND a.privilege_type = 'EXECUTE' AND a.grantee IS DISTINCT FROM p.proowner) THEN
    RAISE EXCEPTION 'data_jobs_overview EXECUTE is held by someone other than its owner';
  END IF;
  v_def := pg_get_functiondef(to_regprocedure('public.data_jobs_overview(timestamptz)'));
  IF strpos(v_def, v_stale) = 0
     OR strpos(v_def, 'WHEN j.key = ''live-scores-ktff''') = 0
     OR strpos(v_def, v_stale) > strpos(v_def, 'WHEN j.key = ''live-scores-ktff''')
     OR strpos(v_def, 'WHEN j.key = ''live-scores-ktff''') > strpos(v_def, 'ELSE ''ok'' END AS state')
     OR (length(v_def) - length(replace(v_def, 'public.ktff_window_open(', ''))) / length('public.ktff_window_open(') IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'the KTFF arm is not between the second stale arm and ELSE ok, or does not call ktff_window_open twice';
  END IF;

  -- The row: 7 hours, fresh grace; the overview still has 15 keys and does not call the job stale right now.
  IF (SELECT count(*) FROM public.data_jobs WHERE key = 'live-scores-ktff' AND runner = 'cron_http' AND expected_every = interval '7 hours'
        AND records_expected_from > now() - interval '5 minutes') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'live-scores-ktff is not 7 hours with a fresh grace';
  END IF;
  SELECT (SELECT count(*) FROM jsonb_object_keys(e)), e->>'state'
    INTO v_keys, v_state
    FROM jsonb_array_elements(public.data_jobs_overview(now())) e WHERE e->>'key' = 'live-scores-ktff';
  IF v_keys IS DISTINCT FROM 15 THEN RAISE EXCEPTION 'the overview element has % keys, expected 15', v_keys; END IF;
  IF v_state IS NULL OR v_state = 'stale' THEN RAISE EXCEPTION 'live-scores-ktff reads % right after the restamp', coalesce(v_state, 'missing'); END IF;
  RAISE NOTICE 'live-scores-ktff state after apply: %', v_state;
END $$;

-- ─── ledger:stamp:begin ──────────────────────────────────────────────
-- Machine-generated by scripts/migration-ledger.mjs --stamp. Do not hand-edit.
-- The checksum is of THIS FILE WITH THIS BLOCK STRIPPED, which is what lets the file
-- carry its own stamp. Everything between the markers is excluded from the checksum
-- but still runs — so it may contain NOTHING but this INSERT. See the note in the
-- generator: anything else here would execute on paste while leaving no trace in the
-- hash, and the ledger would be attesting a file it never actually verified.
--
-- This is also the LAST statement inside BEGIN/COMMIT: if a paste is truncated before
-- it, COMMIT is never reached and nothing applies.
INSERT INTO public.schema_migrations_applied (filename, checksum)
VALUES ('20261273_ktff_freshness.sql', '12148271d47cc41df70c46c5b0134a3ba8fd57669f6082d1f5779763ea1200f6')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

-- ─── Verification after applying (read-only, run alone) ─────────────────────
--   verify_schema QUERY 1: the 20261273_ktff_freshness rows read OK.
