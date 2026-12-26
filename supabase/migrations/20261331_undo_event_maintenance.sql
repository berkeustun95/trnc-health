-- ═══════════════════════════════════════════════════════════════════════════
-- 20261331 — UNDO of 20261330 (event-maintenance, database half)
-- ═══════════════════════════════════════════════════════════════════════════
-- ledger:undo-of 20261330_event_maintenance.sql
--
-- ⚠ HELD: NEVER APPLIED, NOT PART OF A RELEASE. Apply it only on Berke's explicit go.
--
-- WHAT IT DOES: unschedules the cron jobs event-maintenance and event-maintenance-sweep, deletes the data_jobs row with its run
--   records and watchdog state, drops the three work-list functions and deletes the ledger row of 20261330. No file is moved or
--   deleted, and event_photo_moves keeps its rows.
-- WHO CAN DO WHAT AFTER IT: exactly as before 20261330.
-- IT REFUSES (nothing applied) unless 20261330 is in the ledger and the Data jobs switch event-maintenance is PAUSED.
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $pre$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261330_event_maintenance.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261330_event_maintenance.sql is not recorded in the ledger, there is nothing to undo. Nothing applied.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.data_jobs WHERE key = 'event-maintenance' AND paused) THEN
    RAISE EXCEPTION 'REFUSING: the Data jobs switch event-maintenance is not paused. Pause it first. Nothing applied.';
  END IF;
END $pre$;

SELECT cron.unschedule('event-maintenance') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'event-maintenance');
SELECT cron.unschedule('event-maintenance-sweep') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'event-maintenance-sweep');

DO $d$
BEGIN
  IF to_regclass('public.data_jobs_alert_state') IS NOT NULL THEN
    EXECUTE $q$DELETE FROM public.data_jobs_alert_state WHERE job_key = 'event-maintenance'$q$;
  END IF;
END $d$;
DELETE FROM public.data_job_runs WHERE job_key = 'event-maintenance';
DELETE FROM public.data_jobs WHERE key = 'event-maintenance';

DROP FUNCTION IF EXISTS public.event_photo_unwanted(boolean, int);
DROP FUNCTION IF EXISTS public.event_photo_restore_due(int);
DROP FUNCTION IF EXISTS public.event_photo_orphans(int);

DELETE FROM public.schema_migrations_applied WHERE filename = '20261330_event_maintenance.sql';

DO $v$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname IN ('event-maintenance', 'event-maintenance-sweep'))
     OR EXISTS (SELECT 1 FROM public.data_jobs WHERE key = 'event-maintenance')
     OR EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace
                  AND proname IN ('event_photo_unwanted', 'event_photo_restore_due', 'event_photo_orphans')) THEN
    RAISE EXCEPTION 'something of 20261330 is still there. Rolled back.';
  END IF;
END $v$;

COMMIT;

NOTIFY pgrst, 'reload schema';
