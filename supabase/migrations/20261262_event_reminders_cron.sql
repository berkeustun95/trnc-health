-- ═══════════════════════════════════════════════════════════
-- 20261262 — event reminders: the 15-minute tick and the 30-day purge (Events social, behind EVENTS_SOCIAL_LIVE)
-- ═══════════════════════════════════════════════════════════
--
-- ⚠ APPLY AFTER 20261261 (event_going and its tables) AND AFTER the send-event-reminders Edge Function is deployed
--   (Berke's go): from the first tick on, the function is called every 15 minutes. With no going rows (the feature is
--   dark) it records a 'nothing_due' run and sends nothing.
--
-- Two pg_cron jobs, no table, no policy, no grant change (RLS is untouched by this file):
--   • 'event-reminders'  '1,16,31,46 * * * *' — POSTs to functions/v1/send-event-reminders with the Vault key
--     'novest_sync_key' as the Bearer (the 20261177 / 20261238 pattern; never inline in cron.job; 60 s pg_net timeout).
--     The function itself decides what is due (day before 18:00-21:59 Asia/Famagusta, 3 h before, off sale); the job
--     is ungated, so DST needs no cron change. Minutes 1/16/31/46 are free: 3,33 weekend-digest and 7,22,37,52
--     live-scores-ktff are not touched.
--   • 'purge-event-going' '49 3 * * *' — daily: deletes event_going and event_reminder_sends rows of events whose
--     public.event_listed_until() is more than 30 days past (a person's plan and the send-once ledger are kept for
--     30 days after the event ends), and event_reminder_runs rows older than 90 days (the 90-day retention of
--     weekend_digest_runs; deviation from the contract, which listed only the first two; counts-only table).
--
-- Who can read/write what: unchanged. The jobs run as the cron owner (postgres); nobody gains access to anything.
--
-- To stop them: SELECT cron.unschedule('event-reminders'); / ('purge-event-going'); (a migration).
-- Apply: gh workflow run supabase-migrate -f file=20261262_event_reminders_cron.sql (dry), then -f apply=true.

BEGIN;

SET ROLE postgres;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF to_regclass('public.event_going') IS NULL OR to_regclass('public.event_reminder_sends') IS NULL
     OR to_regclass('public.event_reminder_runs') IS NULL
     OR to_regprocedure('public.event_listed_until(public.events)') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: 20261261_event_going has not been applied. Nothing applied.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                  WHERE n.nspname = 'net' AND p.proname = 'http_post' AND 'timeout_milliseconds' = ANY (p.proargnames)) THEN
    RAISE EXCEPTION 'REFUSING: net.http_post has no timeout_milliseconds parameter on this pg_net. Nothing applied.';
  END IF;
END $$;

SELECT cron.unschedule('event-reminders') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'event-reminders');
SELECT cron.schedule('event-reminders', '1,16,31,46 * * * *', $job$
  SELECT net.http_post(
    url     := 'https://jeihxnwqytnxtytgkzgf.supabase.co/functions/v1/send-event-reminders',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' ||
                 (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'novest_sync_key')),
    body    := '{}'::jsonb,
    timeout_milliseconds := 60000);
$job$);

SELECT cron.unschedule('purge-event-going') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'purge-event-going');
SELECT cron.schedule('purge-event-going', '49 3 * * *', $job$
  DELETE FROM public.event_going g USING public.events e
   WHERE e.id = g.event_id AND public.event_listed_until(e) < now() - interval '30 days';
  DELETE FROM public.event_reminder_sends s USING public.events e
   WHERE e.id = s.event_id AND public.event_listed_until(e) < now() - interval '30 days';
  DELETE FROM public.event_reminder_runs WHERE started_at < now() - interval '90 days';
$job$);

-- ─── Assertions ─────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_cmd   text;
  v_n     int;
  v_u     uuid;
  v_old   uuid;
  v_new   uuid;
  v_fp0   text;
  v_fp1   text;
  v_rolled boolean := false;
BEGIN
  SELECT count(*) INTO v_n FROM cron.job WHERE jobname = 'event-reminders';
  IF v_n IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'expected exactly one event-reminders job, found %', v_n; END IF;
  SELECT command INTO v_cmd FROM cron.job WHERE jobname = 'event-reminders' AND active AND schedule = '1,16,31,46 * * * *';
  IF v_cmd IS NULL THEN RAISE EXCEPTION 'event-reminders is not the active job at 1,16,31,46 * * * *'; END IF;
  IF v_cmd NOT LIKE '%/functions/v1/send-event-reminders%' OR v_cmd NOT LIKE '%vault.decrypted_secrets%'
     OR v_cmd NOT LIKE '%''novest_sync_key''%' OR v_cmd NOT LIKE '%net.http_post(%'
     OR (length(v_cmd) - length(replace(v_cmd, 'timeout_milliseconds := 60000', ''))) / length('timeout_milliseconds := 60000') IS DISTINCT FROM 1
     OR v_cmd LIKE '%eyJ%' OR v_cmd LIKE '%sb_secret%' THEN
    RAISE EXCEPTION 'the event-reminders command lost its URL, its Vault lookup or its single 60 s timeout (or carries a key)';
  END IF;
  SELECT count(*) INTO v_n FROM cron.job WHERE jobname <> 'event-reminders' AND schedule = '1,16,31,46 * * * *';
  IF v_n IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'another job shares the event-reminders schedule (%)', v_n; END IF;

  SELECT count(*) INTO v_n FROM cron.job WHERE jobname = 'purge-event-going';
  IF v_n IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'expected exactly one purge-event-going job, found %', v_n; END IF;
  SELECT command INTO v_cmd FROM cron.job WHERE jobname = 'purge-event-going' AND active AND schedule = '49 3 * * *';
  IF v_cmd IS NULL THEN RAISE EXCEPTION 'purge-event-going is not the active job at 49 3 * * *'; END IF;
  IF v_cmd NOT LIKE '%DELETE FROM public.event_going g%' OR v_cmd NOT LIKE '%DELETE FROM public.event_reminder_sends s%'
     OR v_cmd NOT LIKE '%public.event_listed_until(e) < now() - interval ''30 days''%' THEN
    RAISE EXCEPTION 'the purge-event-going command is not the 30-day purge by event_listed_until';
  END IF;

  -- What the purge does, run for real on fixtures inside a rolled-back subtransaction:
  -- an event that ended 31 days ago loses its going and ledger rows, one that ended 29 days ago keeps them.
  SELECT id INTO v_u FROM auth.users ORDER BY id LIMIT 1;
  IF v_u IS NULL THEN RAISE EXCEPTION 'no user to run the purge control with'; END IF;
  BEGIN
    PERFORM set_config('request.jwt.claims', '', true);
    INSERT INTO public.events (title, organizer_name, status, start_date, end_date)
    VALUES ('zz-probe-20261262-old', 'zz-probe', 'approved', now() - interval '32 days', now() - interval '31 days') RETURNING id INTO v_old;
    INSERT INTO public.events (title, organizer_name, status, start_date, end_date)
    VALUES ('zz-probe-20261262-new', 'zz-probe', 'approved', now() - interval '30 days', now() - interval '29 days') RETURNING id INTO v_new;
    INSERT INTO public.event_going (user_id, event_id) VALUES (v_u, v_old), (v_u, v_new);
    INSERT INTO public.event_reminder_sends (user_id, event_id, kind) VALUES (v_u, v_old, 'day_before'), (v_u, v_new, 'day_before');
    INSERT INTO public.event_reminder_runs (started_at, outcome) VALUES (now() - interval '91 days', 'nothing_due'), (now() - interval '89 days', 'nothing_due');
    EXECUTE (SELECT command FROM cron.job WHERE jobname = 'purge-event-going');
    IF EXISTS (SELECT 1 FROM public.event_going WHERE event_id = v_old) OR EXISTS (SELECT 1 FROM public.event_reminder_sends WHERE event_id = v_old) THEN
      RAISE EXCEPTION 'the purge kept rows of an event that ended 31 days ago';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.event_going WHERE event_id = v_new) OR NOT EXISTS (SELECT 1 FROM public.event_reminder_sends WHERE event_id = v_new) THEN
      RAISE EXCEPTION 'CONTROL FAILED: the purge deleted rows of an event that ended 29 days ago';
    END IF;
    IF EXISTS (SELECT 1 FROM public.event_reminder_runs WHERE started_at < now() - interval '90 days') THEN
      RAISE EXCEPTION 'the purge kept a run row older than 90 days';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.event_reminder_runs WHERE started_at < now() - interval '88 days') THEN
      RAISE EXCEPTION 'CONTROL FAILED: the purge deleted a run row younger than 90 days';
    END IF;
    RAISE EXCEPTION 'rollback checks' USING ERRCODE = 'AD001';
  EXCEPTION WHEN SQLSTATE 'AD001' THEN
    v_rolled := true;
  END;
  IF NOT v_rolled THEN RAISE EXCEPTION 'the purge-check subtransaction did not end in its rollback'; END IF;
  IF EXISTS (SELECT 1 FROM public.events WHERE title LIKE 'zz-probe-20261262-%') THEN
    RAISE EXCEPTION 'the purge-check fixtures survived their rollback';
  END IF;

  RAISE NOTICE '20261262 OK: event-reminders (1,16,31,46 * * * *, Vault key, 60 s timeout) and purge-event-going (49 3 * * *, 30 days) scheduled; purge verified on fixtures, rolled back';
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
VALUES ('20261262_event_reminders_cron.sql', '47a0f34e03807a68a4d951e6dde396d3941902582368fa71141885474bc41d2f')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;
RESET ROLE;
