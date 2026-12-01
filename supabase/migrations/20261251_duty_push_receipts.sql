-- 20261251 — duty push receipts (step c): Expo receipts for the duty push
--
-- WHAT. The sender (send-duty-notification) already records what Expo's TICKET step said ("accepted by Expo").
-- A ticket is not a receipt: the receipt says whether FCM / APNs took the message. This file adds the storage and
-- the schedule for a second function, duty-push-receipts, that asks Expo for the receipts 15+ minutes later.
-- A receipt "ok" means accepted by FCM/APNs. It does NOT mean shown on the phone.
--
-- duty_push_runs gets 7 columns:
--   ticket_ids          text[]       Expo ticket ids of the ok tickets; a 24 h lookup key, treated as a SECRET
--                                    (an error receipt's details can embed a push token). NULLed 24 h after the run.
--   receipts_checked_at timestamptz  set once, when the receipts were read
--   receipt_tickets / receipt_ok / receipt_errors / receipt_missing   int counts; ok + errors + missing = tickets
--   receipt_kinds       jsonb        error kind -> count (fixed vocabulary or 'other', like error_kinds)
-- Table stays RLS on with ZERO policies: service_role only. No new table, no new grant.
--
-- GATE. duty_push_receipts_due(p_at): true only while some run has ticket ids, no receipt check yet, and finished
-- at least 15 minutes before p_at. Same shape as duty_push_due (STABLE SQL, INVOKER, search_path empty, owned by
-- postgres, no grant to anon / authenticated).
--
-- CRON. duty-push-receipts at 13,43 * * * *: first NULLs ticket ids older than 24 h (Expo keeps receipts 24 h, and
-- a secret is not kept longer than it is useful), then calls the function only when the gate is true. The key comes
-- from Vault (novest_sync_key), never inline. 60 s timeout like duty-push.
--
-- data_jobs: one row for the job (runner cron_http, kind health, sort 27). Also a label-only fix: the schedule_note
-- of daily-health and duyurular-paused-recheck now matches the workflow cron lines (PR #649).
--
-- Nothing here writes a count, a user id or a ticket id into a NOTICE (public Actions logs).
-- Rollback at the bottom.

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  v_n int;
BEGIN
  IF to_regclass('public.duty_push_runs') IS NULL
     OR to_regclass('public.data_jobs') IS NULL
     OR to_regprocedure('public.duty_push_due(timestamp with time zone)') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: duty_push_runs / data_jobs / duty_push_due is missing. Nothing applied.';
  END IF;

  SELECT count(*) INTO v_n FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'duty_push_runs'
     AND column_name IN ('ticket_ids', 'receipts_checked_at', 'receipt_tickets', 'receipt_ok', 'receipt_errors', 'receipt_missing', 'receipt_kinds');
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'REFUSING: some receipt columns already exist on duty_push_runs. Nothing applied.';
  END IF;

  IF to_regprocedure('public.duty_push_receipts_due(timestamp with time zone)') IS NOT NULL THEN
    RAISE EXCEPTION 'REFUSING: duty_push_receipts_due already exists. Nothing applied.';
  END IF;

  SELECT count(*) INTO v_n FROM cron.job WHERE jobname = 'duty-push';
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'REFUSING: expected exactly one cron job named duty-push, found %. Nothing applied.', v_n;
  END IF;

  IF (SELECT schedule_note FROM public.data_jobs WHERE key = 'daily-health') IS DISTINCT FROM '0 5 * * *'
     OR (SELECT schedule_note FROM public.data_jobs WHERE key = 'duyurular-paused-recheck') IS DISTINCT FROM '0 6 * * 1' THEN
    RAISE EXCEPTION 'REFUSING: the daily-health / duyurular-paused-recheck labels are not the 20261205 seed values this file corrects. Nothing applied.';
  END IF;

  IF EXISTS (SELECT 1 FROM public.data_jobs WHERE key = 'duty-push-receipts' OR sort = 27) THEN
    RAISE EXCEPTION 'REFUSING: data_jobs already has duty-push-receipts or sort 27. Nothing applied.';
  END IF;

  PERFORM set_config('r251.duty_cmd',  (SELECT md5(concat_ws('|', schedule, command, active::text, username)) FROM cron.job WHERE jobname = 'duty-push'), true);
  PERFORM set_config('r251.duty_fn',   md5(pg_get_functiondef(to_regprocedure('public.duty_push_due(timestamp with time zone)'))), true);
  PERFORM set_config('r251.purge_job', coalesce((SELECT md5(concat_ws('|', schedule, command, active::text, username)) FROM cron.job WHERE jobname = 'purge-duty-push-runs'), 'none'), true);
  RAISE NOTICE '20261251 pre-flight ok';
END
$$;

-- ── columns ──────────────────────────────────────────────────────────────────
ALTER TABLE public.duty_push_runs
  ADD COLUMN IF NOT EXISTS ticket_ids          text[],
  ADD COLUMN IF NOT EXISTS receipts_checked_at timestamptz,
  ADD COLUMN IF NOT EXISTS receipt_tickets     int,
  ADD COLUMN IF NOT EXISTS receipt_ok          int,
  ADD COLUMN IF NOT EXISTS receipt_errors      int,
  ADD COLUMN IF NOT EXISTS receipt_missing     int,
  ADD COLUMN IF NOT EXISTS receipt_kinds       jsonb;

ALTER TABLE public.duty_push_runs
  ADD CONSTRAINT duty_push_runs_ticket_ids_check CHECK (
    ticket_ids IS NULL OR (cardinality(ticket_ids) <= 10000 AND finished_at IS NOT NULL)),
  ADD CONSTRAINT duty_push_runs_receipt_counts_check CHECK (
    (receipt_tickets IS NULL OR receipt_tickets >= 0) AND (receipt_ok IS NULL OR receipt_ok >= 0)
    AND (receipt_errors IS NULL OR receipt_errors >= 0) AND (receipt_missing IS NULL OR receipt_missing >= 0)),
  ADD CONSTRAINT duty_push_runs_receipt_kinds_check CHECK (
    receipt_kinds IS NULL OR jsonb_typeof(receipt_kinds) = 'object'),
  ADD CONSTRAINT duty_push_runs_receipt_checked_check CHECK (
    receipts_checked_at IS NULL
    OR (receipt_tickets IS NOT NULL AND receipt_ok IS NOT NULL AND receipt_errors IS NOT NULL
        AND receipt_missing IS NOT NULL AND receipt_kinds IS NOT NULL
        AND receipt_ok + receipt_errors + receipt_missing = receipt_tickets));

COMMENT ON COLUMN public.duty_push_runs.ticket_ids IS
  'Expo ticket ids of the ok tickets: a 24 h lookup key for getReceipts, treated as a secret (never logged, never read by a client). NULLed by the duty-push-receipts cron job 24 h after the run, and by the receipts function once checked. 20261251.';
COMMENT ON COLUMN public.duty_push_runs.receipts_checked_at IS
  'When Expo receipts were read for this run (count only). NULL = not yet checked. 20261251.';
COMMENT ON COLUMN public.duty_push_runs.receipt_tickets IS
  'Ticket ids looked up. receipt_ok + receipt_errors + receipt_missing = receipt_tickets. 20261251.';
COMMENT ON COLUMN public.duty_push_runs.receipt_ok IS
  'Receipts with status ok: accepted by FCM/APNs, not shown on the phone. 20261251.';
COMMENT ON COLUMN public.duty_push_runs.receipt_errors IS
  'Receipts with status error (kinds in receipt_kinds): rejected by FCM/APNs, not shown on the phone. 20261251.';
COMMENT ON COLUMN public.duty_push_runs.receipt_missing IS
  'Ticket ids Expo returned no receipt for. 20261251.';
COMMENT ON COLUMN public.duty_push_runs.receipt_kinds IS
  'Receipt error kind -> count; the kind is a short code or other (no token, no message). 20261251.';

-- ── gate ─────────────────────────────────────────────────────────────────────
CREATE FUNCTION public.duty_push_receipts_due(p_at timestamptz DEFAULT now())
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.duty_push_runs r
     WHERE r.ticket_ids IS NOT NULL
       AND r.receipts_checked_at IS NULL
       AND r.finished_at <= p_at - interval '15 minutes')
$$;

COMMENT ON FUNCTION public.duty_push_receipts_due(timestamptz) IS
  'True while a duty push run has ticket ids, no receipt check yet, and finished 15+ minutes before p_at (Expo advises waiting 15 minutes). Gate of the duty-push-receipts cron job. 20261251.';

REVOKE ALL ON FUNCTION public.duty_push_receipts_due(timestamptz) FROM PUBLIC, anon, authenticated;
ALTER FUNCTION public.duty_push_receipts_due(timestamptz) OWNER TO postgres;

-- ── cron ─────────────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'duty-push-receipts') THEN
    PERFORM cron.unschedule('duty-push-receipts');
  END IF;
END $$;

SELECT cron.schedule('duty-push-receipts', '13,43 * * * *', $job$
  UPDATE public.duty_push_runs SET ticket_ids = NULL
   WHERE ticket_ids IS NOT NULL AND finished_at < now() - interval '24 hours';
  SELECT net.http_post(
    url     := 'https://jeihxnwqytnxtytgkzgf.supabase.co/functions/v1/duty-push-receipts',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' ||
                 (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'novest_sync_key')),
    body    := '{}'::jsonb,
    timeout_milliseconds := 60000)
  WHERE public.duty_push_receipts_due();
$job$);

-- ── data_jobs ────────────────────────────────────────────────────────────────
INSERT INTO public.data_jobs (key, runner, kind, cron_jobnames, schedule_note, expected_every, sort) VALUES
  ('duty-push-receipts', 'cron_http', 'health', ARRAY['duty-push-receipts'], NULL, NULL, 27)
ON CONFLICT (key) DO NOTHING;

DO $$
DECLARE
  v_n int;
BEGIN
  UPDATE public.data_jobs SET schedule_note = '7 5 * * *' WHERE key = 'daily-health' AND schedule_note IS NOT DISTINCT FROM '0 5 * * *';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'daily-health label: expected one row changed, got %', v_n; END IF;
  UPDATE public.data_jobs SET schedule_note = '9 6 * * 1' WHERE key = 'duyurular-paused-recheck' AND schedule_note IS NOT DISTINCT FROM '0 6 * * 1';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'duyurular-paused-recheck label: expected one row changed, got %', v_n; END IF;
  RAISE NOTICE '20261251 labels: daily-health 0 5 * * * -> 7 5 * * *; duyurular-paused-recheck 0 6 * * 1 -> 9 6 * * 1';
END
$$;

-- ── proofs (all inside the transaction; any failure rolls everything back) ───
DO $$
DECLARE
  v_t     regclass := to_regclass('public.duty_push_runs');
  v_f     regprocedure := to_regprocedure('public.duty_push_receipts_due(timestamp with time zone)');
  v_n     int;
  v_cmd   text;
  v_sched text;
  v_id    bigint;
  v_got   text;
  v_nulls int;
BEGIN
  -- table posture: RLS on, zero policies, service_role only
  IF (SELECT relrowsecurity FROM pg_class WHERE oid = v_t) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'RLS is not enabled on duty_push_runs';
  END IF;
  SELECT count(*) INTO v_n FROM pg_policies WHERE schemaname = 'public' AND tablename = 'duty_push_runs';
  IF v_n IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'duty_push_runs must have zero policies, found %', v_n; END IF;
  IF has_table_privilege('anon', v_t, 'SELECT') OR has_table_privilege('authenticated', v_t, 'SELECT')
     OR has_table_privilege('anon', v_t, 'INSERT') OR has_table_privilege('authenticated', v_t, 'UPDATE') THEN
    RAISE EXCEPTION 'anon or authenticated can touch duty_push_runs';
  END IF;
  IF NOT has_table_privilege('service_role', v_t, 'UPDATE') OR NOT has_table_privilege('postgres', v_t, 'SELECT') THEN
    RAISE EXCEPTION 'positive control failed: service_role cannot UPDATE / owner cannot SELECT duty_push_runs';
  END IF;
  IF has_column_privilege('anon', v_t, 'ticket_ids', 'SELECT') OR has_column_privilege('authenticated', v_t, 'ticket_ids', 'SELECT') THEN
    RAISE EXCEPTION 'anon or authenticated can read ticket_ids';
  END IF;
  IF NOT has_column_privilege('service_role', v_t, 'ticket_ids', 'SELECT') THEN
    RAISE EXCEPTION 'positive control failed: service_role cannot read ticket_ids';
  END IF;

  -- gate attributes and grants
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_f AND p.provolatile = 's' AND NOT p.prosecdef
                    AND p.proconfig = ARRAY['search_path=""']
                    AND pg_get_userbyid(p.proowner) = 'postgres' AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'sql')) THEN
    RAISE EXCEPTION 'duty_push_receipts_due must be STABLE SQL, INVOKER, search_path empty, owned by postgres';
  END IF;
  IF has_function_privilege('anon', v_f, 'EXECUTE') OR has_function_privilege('authenticated', v_f, 'EXECUTE') THEN
    RAISE EXCEPTION 'duty_push_receipts_due must not be executable by anon or authenticated';
  END IF;
  IF NOT has_function_privilege('postgres', v_f, 'EXECUTE') THEN
    RAISE EXCEPTION 'positive control failed: the owner cannot execute duty_push_receipts_due';
  END IF;

  -- cron: exactly one job, right schedule, gate, timeout, Vault, no key
  SELECT count(*) INTO v_n FROM cron.job WHERE jobname = 'duty-push-receipts';
  IF v_n IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'expected exactly one duty-push-receipts job, found %', v_n; END IF;
  SELECT schedule, command INTO v_sched, v_cmd FROM cron.job WHERE jobname = 'duty-push-receipts' AND active;
  IF v_sched IS DISTINCT FROM '13,43 * * * *' THEN RAISE EXCEPTION 'duty-push-receipts is not active at 13,43 * * * *: %', v_sched; END IF;
  IF v_cmd NOT LIKE '%WHERE public.duty_push_receipts_due()%' OR v_cmd NOT LIKE '%timeout_milliseconds := 60000%'
     OR v_cmd NOT LIKE '%vault.decrypted_secrets%' OR v_cmd NOT LIKE '%/functions/v1/duty-push-receipts%'
     OR v_cmd NOT LIKE '%interval ''24 hours''%' OR v_cmd LIKE '%eyJ%' OR v_cmd LIKE '%sb_secret%' THEN
    RAISE EXCEPTION 'the duty-push-receipts command lost its gate, 24 h null-out, 60 s timeout or Vault lookup (or carries a key)';
  END IF;
  SELECT count(*) INTO v_n FROM cron.job WHERE command LIKE '%public.duty_push_receipts_due()%';
  IF v_n IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'expected exactly one job calling duty_push_receipts_due, found %', v_n; END IF;

  -- the existing duty-push job, its gate and the purge job are untouched
  IF (SELECT md5(concat_ws('|', schedule, command, active::text, username)) FROM cron.job WHERE jobname = 'duty-push') IS DISTINCT FROM current_setting('r251.duty_cmd') THEN
    RAISE EXCEPTION 'the duty-push job changed';
  END IF;
  IF md5(pg_get_functiondef(to_regprocedure('public.duty_push_due(timestamp with time zone)'))) IS DISTINCT FROM current_setting('r251.duty_fn') THEN
    RAISE EXCEPTION 'duty_push_due changed';
  END IF;
  IF coalesce((SELECT md5(concat_ws('|', schedule, command, active::text, username)) FROM cron.job WHERE jobname = 'purge-duty-push-runs'), 'none') IS DISTINCT FROM current_setting('r251.purge_job') THEN
    RAISE EXCEPTION 'the purge-duty-push-runs job changed';
  END IF;

  -- data_jobs coverage: exactly one row owns the new job; labels
  SELECT count(*) INTO v_n FROM public.data_jobs WHERE cron_jobnames @> ARRAY['duty-push-receipts'];
  IF v_n IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'expected exactly one data_jobs row owning duty-push-receipts, found %', v_n; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.data_jobs WHERE key = 'duty-push-receipts' AND runner = 'cron_http' AND kind = 'health'
                    AND schedule_note IS NULL AND expected_every IS NULL AND NOT switchable AND sort = 27) THEN
    RAISE EXCEPTION 'the duty-push-receipts data_jobs row is not the intended shape';
  END IF;
  IF (SELECT schedule_note FROM public.data_jobs WHERE key = 'daily-health') IS DISTINCT FROM '7 5 * * *'
     OR (SELECT schedule_note FROM public.data_jobs WHERE key = 'duyurular-paused-recheck') IS DISTINCT FROM '9 6 * * 1' THEN
    RAISE EXCEPTION 'schedule_note labels are not corrected';
  END IF;

  -- behaviour, in a sub-transaction that always rolls back
  BEGIN
    INSERT INTO public.duty_push_runs (started_at, finished_at, outcome, ticket_ids)
    VALUES (now() - interval '2 hours', now() - interval '16 minutes', 'sent', ARRAY['00000000-0000-0000-0000-000000000001'])
    RETURNING id INTO v_id;

    IF NOT public.duty_push_receipts_due() THEN RAISE EXCEPTION 'gate: a run finished 16 min ago with ids must be due'; END IF;
    IF public.duty_push_receipts_due(now() - interval '5 minutes') THEN RAISE EXCEPTION 'gate: must not be due before 15 minutes have passed'; END IF;

    UPDATE public.duty_push_runs SET finished_at = now() - interval '14 minutes' WHERE id = v_id;
    IF public.duty_push_receipts_due() THEN RAISE EXCEPTION 'gate: a run finished 14 min ago must not be due'; END IF;

    UPDATE public.duty_push_runs SET finished_at = now() - interval '16 minutes',
           receipts_checked_at = now(), receipt_tickets = 1, receipt_ok = 1, receipt_errors = 0, receipt_missing = 0, receipt_kinds = '{}'::jsonb
     WHERE id = v_id;
    IF public.duty_push_receipts_due() THEN RAISE EXCEPTION 'gate: an already-checked run must not be due'; END IF;

    UPDATE public.duty_push_runs SET receipts_checked_at = NULL, receipt_tickets = NULL, receipt_ok = NULL,
           receipt_errors = NULL, receipt_missing = NULL, receipt_kinds = NULL, ticket_ids = NULL WHERE id = v_id;
    IF public.duty_push_receipts_due() THEN RAISE EXCEPTION 'gate: a run with NULL ids must not be due'; END IF;

    -- CHECKs reject what they must (each in its own nested block)
    BEGIN
      UPDATE public.duty_push_runs SET receipts_checked_at = now(), receipt_tickets = 3, receipt_ok = 1, receipt_errors = 1, receipt_missing = 0, receipt_kinds = '{}'::jsonb WHERE id = v_id;
      RAISE EXCEPTION 'ZZ_NOT_REJECTED';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    BEGIN
      UPDATE public.duty_push_runs SET receipt_kinds = '[]'::jsonb WHERE id = v_id;
      RAISE EXCEPTION 'ZZ_NOT_REJECTED';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    BEGIN
      UPDATE public.duty_push_runs SET receipt_ok = -1 WHERE id = v_id;
      RAISE EXCEPTION 'ZZ_NOT_REJECTED';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    BEGIN
      UPDATE public.duty_push_runs SET ticket_ids = (SELECT array_agg('x'::text) FROM generate_series(1, 10001)) WHERE id = v_id;
      RAISE EXCEPTION 'ZZ_NOT_REJECTED';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    -- positive control: a consistent checked row is accepted
    UPDATE public.duty_push_runs SET receipts_checked_at = now(), receipt_tickets = 3, receipt_ok = 1, receipt_errors = 1, receipt_missing = 1, receipt_kinds = '{"DeviceNotRegistered":1}'::jsonb WHERE id = v_id;

    -- the cron command's 24 h null-out (the whole command runs; the gate is false afterwards, so no HTTP call is made)
    UPDATE public.duty_push_runs SET receipts_checked_at = NULL, receipt_tickets = NULL, receipt_ok = NULL,
           receipt_errors = NULL, receipt_missing = NULL, receipt_kinds = NULL,
           ticket_ids = ARRAY['00000000-0000-0000-0000-000000000002'],
           started_at = now() - interval '26 hours', finished_at = now() - interval '25 hours' WHERE id = v_id;
    SELECT command INTO v_cmd FROM cron.job WHERE jobname = 'duty-push-receipts';
    EXECUTE v_cmd;
    SELECT count(*) INTO v_nulls FROM public.duty_push_runs WHERE id = v_id AND ticket_ids IS NULL;
    IF v_nulls IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'the 24 h null-out did not clear a 25 h old run'; END IF;

    -- a 23 h old run keeps its ids
    UPDATE public.duty_push_runs SET ticket_ids = ARRAY['00000000-0000-0000-0000-000000000003'],
           started_at = now() - interval '24 hours', finished_at = now() - interval '23 hours',
           receipts_checked_at = now(), receipt_tickets = 1, receipt_ok = 1, receipt_errors = 0, receipt_missing = 0, receipt_kinds = '{}'::jsonb WHERE id = v_id;
    EXECUTE v_cmd;
    SELECT count(*) INTO v_nulls FROM public.duty_push_runs WHERE id = v_id AND ticket_ids IS NOT NULL;
    IF v_nulls IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'the null-out cleared a 23 h old run'; END IF;

    RAISE EXCEPTION 'ZZ_PROBE_ROLLBACK';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_got = MESSAGE_TEXT;
    IF v_got IS DISTINCT FROM 'ZZ_PROBE_ROLLBACK' THEN RAISE EXCEPTION 'probe failed: %', v_got; END IF;
  END;

  SELECT count(*) INTO v_n FROM public.duty_push_runs WHERE ticket_ids IS NOT NULL;
  IF v_n IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'the probe left ticket ids behind'; END IF;

  RAISE NOTICE '20261251 proofs ok: gate, CHECKs, 24 h null-out, grants (with owner control), cron shape, data_jobs, untouched duty-push';
END
$$;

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
VALUES ('20261251_duty_push_receipts.sql', 'c0252300a663107928200815f0b4678eceaac66587b681842ad337d069dfbf4b')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;
RESET ROLE;

NOTIFY pgrst, 'reload schema';

-- ─── Rollback ──
--   SELECT cron.unschedule('duty-push-receipts');
--   DELETE FROM public.data_jobs WHERE key = 'duty-push-receipts';
--   UPDATE public.data_jobs SET schedule_note = '0 5 * * *' WHERE key = 'daily-health';
--   UPDATE public.data_jobs SET schedule_note = '0 6 * * 1' WHERE key = 'duyurular-paused-recheck';
--   DROP FUNCTION public.duty_push_receipts_due(timestamptz);
--   ALTER TABLE public.duty_push_runs DROP CONSTRAINT duty_push_runs_receipt_checked_check, DROP CONSTRAINT duty_push_runs_receipt_kinds_check,
--     DROP CONSTRAINT duty_push_runs_receipt_counts_check, DROP CONSTRAINT duty_push_runs_ticket_ids_check;
--   ALTER TABLE public.duty_push_runs DROP COLUMN ticket_ids, DROP COLUMN receipts_checked_at, DROP COLUMN receipt_tickets,
--     DROP COLUMN receipt_ok, DROP COLUMN receipt_errors, DROP COLUMN receipt_missing, DROP COLUMN receipt_kinds;
