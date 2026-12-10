-- ═══════════════════════════════════════════════════════════════════════════
-- 20261276 — Data jobs: register event-reminders and purge-event-going
-- ═══════════════════════════════════════════════════════════════════════════
--
-- WHY (Berke, 2026-12-10). 20261275 (ktff_follow) rolled back in production on its last check: "every pg_cron job is covered by
-- exactly one data_jobs row". A read-only look at production found exactly two jobs with no row, both created by
-- 20261262_event_reminders_cron.sql: 'event-reminders' and 'purge-event-going'. This file registers them; 20261275 is then
-- applied UNCHANGED, in its own run, afterwards. Nothing about how or when the Events reminders send changes: no cron schedule
-- or command, no Edge Function, no table of 20261261 is touched.
--
-- WHAT CHANGES
--   1. Two data_jobs rows (the registry the admin Data jobs screen and the 30-minute watchdog read):
--        event-reminders    cron_http, push,       not switchable, stale after 1 hour without an ok run    (sort 36)
--        purge-event-going  cron_sql,  retention,  not switchable, stale after 36 hours without a success (sort 52)
--      switchable = false on purpose: the event-reminders cron is NOT gated by data_job_paused (it is called ungated, every
--      15 minutes), so a Pause switch on it would claim to stop something it cannot stop.
--      records_expected_from = now() (the 20261210 grace): neither job can read stale before one full expected_every after this
--      file, so the grace prevents a false `stale` and nothing else. If the newest event_reminder_runs row, or the newest
--      purge-event-going cron run, is already a failure, the watchdog reports `failed` at its next tick: a true alarm on real
--      data, not an effect of this file. The migration only NOTICEs the live states.
--   2. data_jobs_overview(): the 20261273 body, every existing arm byte for byte, plus ONE new arm in the `runs` CTE. It reads
--      public.event_reminder_runs (one row per send-event-reminders run, counts only) as event-reminders' own record, shaped
--      like the duty-push and weekend-digest arms:
--        sent, nothing_due, off_sale_capped      -> ok      (off_sale_capped is the function's designed brake: it answers HTTP
--                                                            200 and sends nothing when more than 5 events, or more than 25 % of the
--                                                            upcoming feed, would be marked off sale at once; feed health belongs
--                                                            to gisekibris-feed, which has its own stale rule)
--        running                                 -> running (a run with no finish stamp for 15 minutes reads failed / cut_off: the
--                                                            function stops sending at 90 s and the platform kills it at 150 s)
--        partial, push_failed, events_query_failed, going_query_failed, profiles_query_failed, claim_failed
--                                                -> failed, error_class = the outcome
--        anything else                           -> failed, error_class unknown_outcome (unreachable: the table's CHECK lists the
--                                                   ten outcomes above)
--      The 15 output keys, the state CASE, the ACL and the search_path are unchanged.
--   purge-event-going is a plain SQL job: it is judged from pg_cron's own run record by the existing cron_sql arm, no new code.
--
-- THE RULES THAT FOLLOW (state of a job; first arm that fits wins, as for every job)
--   event-reminders: ok while the newest run is sent / nothing_due / off_sale_capped; failed when the newest run failed or has been
--   'running' for more than 15 minutes; stale when there is no ok run in the last hour; no_record until then if it has never run.
--   The cron ticks at minutes 1, 16, 31, 46 and the watchdog looks at :14 and :44, so a healthy run is 13 minutes old at the most
--   when the watchdog reads it (inside the 15-minute running cut-off) and the next tick replaces any failed row within 15 minutes.
--   purge-event-going: stale after 36 hours without a succeeded cron run (it runs daily at 03:49).
--
-- WHO CAN DO WHAT (nothing new for any client)
--   data_jobs and event_reminder_runs keep their policies and grants: RLS on, no policy, service_role only; this file changes
--   neither. data_jobs_overview() stays owner-only (revoked from PUBLIC, anon, authenticated, service_role), SECURITY INVOKER,
--   search_path pinned: only admin_data_jobs() (SECURITY DEFINER, admin check inside) and the watchdog (owner, cron) call it. A
--   customer, a guest, a provider or the anon key can neither call it nor read the two tables. The new arm returns counts and an
--   outcome class only: no person, no event id, no message text.
--
-- ORDER OF APPLY. Needs 20261205, 20261210, 20261261, 20261262 and 20261273 applied. It must come BEFORE 20261275 (whose last
-- check needs these two rows), so it is applied alone first; 20261275 follows in its own run. The prefix is higher than 20261275's
-- on purpose (the migration numbers are sequence numbers; a recorded file is never renumbered).
--
-- Public logs: no user ids or totals are printed; job names and states are fine. Re-runnable (INSERT ... ON CONFLICT DO NOTHING,
-- CREATE OR REPLACE). Apply: dry first, then -f apply=true after Berke's go.
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ─── Pre-state ──────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF to_regclass('public.data_jobs') IS NULL OR to_regprocedure('public.data_jobs_overview(timestamptz)') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: 20261205 / 20261210 (data_jobs, data_jobs_overview) is not applied. Nothing applied.';
  END IF;
  IF to_regclass('public.event_reminder_runs') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: 20261261 (event_reminder_runs) is not applied. Nothing applied.';
  END IF;
  IF to_regprocedure('public.ktff_window_open(timestamptz)') IS NULL
     OR pg_get_functiondef(to_regprocedure('public.data_jobs_overview(timestamptz)')) NOT LIKE '%WHEN j.key = ''live-scores-ktff''%' THEN
    RAISE EXCEPTION 'REFUSING: the live data_jobs_overview is not the 20261273 body (this file would undo its KTFF arm). Nothing applied.';
  END IF;
  IF (SELECT count(*) FROM cron.job WHERE jobname IN ('event-reminders', 'purge-event-going')) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'REFUSING: 20261262 (the event-reminders and purge-event-going cron jobs) is not applied. Nothing applied.';
  END IF;
END $$;

-- ─── 1. The two registry rows ───────────────────────────────────────────────
INSERT INTO public.data_jobs (key, runner, kind, cron_jobnames, schedule_note, switchable, expected_every, sort, records_expected_from) VALUES
  ('event-reminders',   'cron_http', 'push',      ARRAY['event-reminders'],   NULL, false, interval '1 hour',   36, now()),
  ('purge-event-going', 'cron_sql',  'retention', ARRAY['purge-event-going'], NULL, false, interval '36 hours', 52, now())
ON CONFLICT (key) DO NOTHING;

-- ─── 2. data_jobs_overview(): the 20261273 body + one arm ───────────────────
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
    -- own records: the event-reminders log (20261276). Counts only; off_sale_capped is the function's designed brake (HTTP 200), so it is ok.
    SELECT 'event-reminders', er.started_at, er.finished_at,
           CASE er.outcome WHEN 'sent' THEN 'ok' WHEN 'nothing_due' THEN 'ok' WHEN 'off_sale_capped' THEN 'ok'
                           WHEN 'running' THEN 'running' ELSE 'failed' END,
           CASE WHEN er.outcome IN ('sent', 'nothing_due', 'off_sale_capped', 'running') THEN NULL
                WHEN er.outcome IN ('partial', 'push_failed', 'events_query_failed', 'going_query_failed', 'profiles_query_failed', 'claim_failed') THEN er.outcome
                ELSE 'unknown_outcome' END,
           'edge', 'own'
      FROM public.event_reminder_runs er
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

-- ─── 3. Assertions ──────────────────────────────────────────────────────────
DO $$
DECLARE
  v_def    text;
  v_n      int;
  v_names  text;
  v_key    text;
  v_keys   int;
  v_rf     timestamptz;
  v_state  text;
  v_live   text;
  v_a      text := 'FROM public.weekend_digest_runs w';
  v_b      text := 'FROM public.event_reminder_runs er';
  v_c      text := '-- cron_sql jobs ONLY';
BEGIN
  -- the two rows have the intended shape, and each cron job is covered by exactly one row
  IF (SELECT count(*) FROM public.data_jobs d WHERE d.cron_jobnames @> ARRAY['event-reminders']) IS DISTINCT FROM 1
     OR NOT EXISTS (SELECT 1 FROM public.data_jobs WHERE key = 'event-reminders' AND runner = 'cron_http' AND kind = 'push' AND NOT switchable AND NOT paused
                      AND cron_jobnames = ARRAY['event-reminders'] AND schedule_note IS NULL AND expected_every = interval '1 hour' AND sort = 36)
     OR (SELECT count(*) FROM public.data_jobs d WHERE d.cron_jobnames @> ARRAY['purge-event-going']) IS DISTINCT FROM 1
     OR NOT EXISTS (SELECT 1 FROM public.data_jobs WHERE key = 'purge-event-going' AND runner = 'cron_sql' AND kind = 'retention' AND NOT switchable AND NOT paused
                      AND cron_jobnames = ARRAY['purge-event-going'] AND schedule_note IS NULL AND expected_every = interval '36 hours' AND sort = 52) THEN
    RAISE EXCEPTION 'event-reminders / purge-event-going are not each covered by exactly one data_jobs row of the intended shape';
  END IF;

  -- the global rule 20261275 ends on (same SQL), with the offenders named
  SELECT count(*), string_agg(j.jobname, ', ' ORDER BY j.jobname) INTO v_n, v_names
    FROM cron.job j WHERE (SELECT count(*) FROM public.data_jobs d WHERE j.jobname = ANY (d.cron_jobnames)) IS DISTINCT FROM 1;
  IF v_n IS DISTINCT FROM 0 THEN RAISE EXCEPTION '% cron job(s) lack exactly one data_jobs row: %', v_n, v_names; END IF;
  SELECT string_agg(DISTINCT n, ', ' ORDER BY n) INTO v_names
    FROM public.data_jobs d, unnest(d.cron_jobnames) AS n WHERE NOT EXISTS (SELECT 1 FROM cron.job j WHERE j.jobname = n);
  IF v_names IS NOT NULL THEN RAISE NOTICE 'data_jobs lists cron job name(s) that are not scheduled right now (not a failure of this file): %', v_names; END IF;
  SELECT count(*) INTO v_n FROM cron.job;
  RAISE NOTICE 'every one of the % cron jobs is covered by exactly one data_jobs row', v_n;

  -- the overview: INVOKER, search_path pinned, owner-only EXECUTE, same 15 output keys, new arm in place, old arms still there
  IF NOT COALESCE((SELECT NOT p.prosecdef AND p.proconfig = ARRAY['search_path=public'] FROM pg_proc p WHERE p.oid = to_regprocedure('public.data_jobs_overview(timestamptz)')), false) THEN
    RAISE EXCEPTION 'data_jobs_overview is missing, DEFINER, or has the wrong search_path';
  END IF;
  IF (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'data_jobs_overview') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'data_jobs_overview: expected exactly one overload';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
              WHERE p.oid = to_regprocedure('public.data_jobs_overview(timestamptz)') AND a.privilege_type = 'EXECUTE' AND a.grantee IS DISTINCT FROM p.proowner) THEN
    RAISE EXCEPTION 'data_jobs_overview EXECUTE is held by someone other than its owner';
  END IF;
  IF NOT has_function_privilege(current_user, 'public.data_jobs_overview(timestamptz)', 'EXECUTE') THEN
    RAISE EXCEPTION 'positive control: the owner cannot run data_jobs_overview';
  END IF;
  v_def := pg_get_functiondef(to_regprocedure('public.data_jobs_overview(timestamptz)'));
  IF strpos(v_def, 'SELECT ''event-reminders'', er.started_at, er.finished_at,') = 0
     OR strpos(v_def, v_b) = 0
     OR strpos(v_def, v_a) = 0 OR strpos(v_def, v_c) = 0
     OR NOT (strpos(v_def, v_a) < strpos(v_def, v_b) AND strpos(v_def, v_b) < strpos(v_def, v_c))
     OR strpos(v_def, 'WHEN er.outcome IN (''partial'', ''push_failed'', ''events_query_failed'', ''going_query_failed'', ''profiles_query_failed'', ''claim_failed'') THEN er.outcome') = 0 THEN
    RAISE EXCEPTION 'the event-reminders arm is missing or not between the weekend-digest arm and the cron_sql arm';
  END IF;
  IF strpos(v_def, 'SELECT ''duty-push'', p.started_at') = 0 OR strpos(v_def, 'SELECT ''weekend-digest'', w.started_at') = 0
     OR strpos(v_def, 'FROM public.data_job_runs r') = 0 OR strpos(v_def, 'JOIN cron.job_run_details d ON d.jobid = j.jobid') = 0
     OR strpos(v_def, 'WHEN j.key = ''live-scores-ktff''') = 0
     OR strpos(v_def, '''attention'', (j.state IN (''failed'', ''stale'') OR (j.state = ''inactive'' AND j.expected_every IS NOT NULL))') = 0
     OR v_def LIKE '%d.return_message%' OR v_def LIKE '%j.command%' OR v_def LIKE '%net._http_response%' THEN
    RAISE EXCEPTION 'an existing arm of data_jobs_overview is missing, or the overview now reads something it must not';
  END IF;
  SELECT (SELECT count(*) FROM jsonb_object_keys(e)) INTO v_keys
    FROM jsonb_array_elements(public.data_jobs_overview(now())) e WHERE e->>'key' = 'event-reminders';
  IF v_keys IS DISTINCT FROM 15 THEN RAISE EXCEPTION 'the overview element has % keys, expected 15', v_keys; END IF;

  -- neither new key reads stale because of this file: judged 5 minutes into its grace, so a re-run of the file (an older
  -- records_expected_from) is judged the same way. A real failure of the live jobs is data, not this file: printed, not asserted.
  FOR v_rf, v_key IN SELECT d.records_expected_from, d.key FROM public.data_jobs d WHERE d.key IN ('event-reminders', 'purge-event-going') ORDER BY d.key LOOP
    SELECT e->>'state' INTO v_state
      FROM jsonb_array_elements(public.data_jobs_overview(v_rf + interval '5 minutes')) e WHERE e->>'key' = v_key;
    IF v_state IS NULL OR v_state = 'stale' THEN
      RAISE EXCEPTION '% reads % inside its own grace', v_key, coalesce(v_state, 'missing');
    END IF;
    SELECT e->>'state' INTO v_live
      FROM jsonb_array_elements(public.data_jobs_overview(now())) e WHERE e->>'key' = v_key;
    RAISE NOTICE '% state inside the grace: %; state right now: %', v_key, v_state, coalesce(v_live, 'missing');
  END LOOP;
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
VALUES ('20261276_event_jobs_data_jobs.sql', '0a6cffd81d998a00ea0077e7537b6287fc500aa423038b6648678772e70d8611')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

-- ─── Verification after applying (read-only, run alone) ─────────────────────
--   verify_schema QUERY 1: the three 20261276_event_jobs_data_jobs rows read OK.
