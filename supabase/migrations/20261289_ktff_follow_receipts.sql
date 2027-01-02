-- 20261289 — Canlı Skor follow push receipts: Expo receipts for the ktff-follow-push match push
--
-- WHAT. ktff-follow-push records what Expo's TICKET step said ("accepted by Expo"). A ticket is not a receipt: the receipt says whether FCM / APNs
-- took the message. This file adds the storage and the schedule for a second function, ktff-follow-receipts, that asks Expo for the receipts
-- 15+ minutes later. It is the 20261251 design (duty push receipts) on ktff_follow_runs. A receipt "ok" means accepted by FCM/APNs. It does NOT
-- mean shown on the phone.
--
-- ktff_follow_runs gets 7 columns (same names and meaning as duty_push_runs):
--   ticket_ids          text[]       Expo ticket ids of the ok tickets; a 24 h lookup key, treated as a SECRET
--                                    (an error receipt's details can embed a push token). NULLed 24 h after the run, and when checked.
--   receipts_checked_at timestamptz  set once, when the receipts were read
--   receipt_tickets / receipt_ok / receipt_errors / receipt_missing   int counts; ok + errors + missing = tickets
--   receipt_kinds       jsonb        error kind -> count (fixed vocabulary or 'other')
-- No person, no match id, no token beside the ids. Table stays RLS on with ZERO policies: service_role only. No new table, no new grant.
--
-- GATE. ktff_follow_receipts_due(p_at): true only while some run has ticket ids, no receipt check yet, and finished at least 15 minutes before
-- p_at. STABLE SQL, INVOKER, search_path empty, owned by postgres, no grant to PUBLIC / anon / authenticated.
--
-- CRON. ktff-follow-receipts at 28,58 * * * *: no other cron job in supabase/migrations/ uses minute 28 or 58 (ktff-follow-push is 11,26,41,56,
-- duty-push-receipts 13,43). A run of the sender finishes about a minute after :11 / :26 / :41 / :56, so it is eligible at :27 / :42 / :57 / :12 and
-- is picked up at the next :28 / :58 (at most 30 minutes later; Expo keeps receipts 24 h). The command first NULLs ticket ids older than 24 h
-- (a secret is not kept longer than it is useful), then calls the function only when the gate is true. The key comes from Vault
-- (novest_sync_key), never inline. 60 s timeout.
--
-- data_jobs: one row for the job (runner cron_http, kind health, sort 66, not switchable).
--
-- UNTOUCHED, and proved so at the end: cron ktff-follow-push, cron purge-ktff-follows, ktff_follow_due_at(timestamptz), ktff_follow_due(), and
-- the one-push-per-match ledger ktff_follow_sends (definition, policies, grants; NOT its rows: the sender and the purge write rows on
-- their own schedule, so a row hash could roll back a correct apply. This file has no DML on that table, and the SQL test asserts it).
-- Nothing here writes a count, a user id or a ticket id into a NOTICE (public Actions logs). Rollback at the bottom.

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  v_n    int;
  v_snap text := $snap$
    SELECT md5(concat_ws('|',
      (SELECT string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || ':' || a.attnotnull::text || ':' || coalesce(pg_get_expr(d.adbin, d.adrelid), ''), ',' ORDER BY a.attnum)
         FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE a.attrelid = to_regclass('public.ktff_follow_sends') AND a.attnum > 0 AND NOT a.attisdropped),
      (SELECT string_agg(c.conname || ':' || pg_get_constraintdef(c.oid), ',' ORDER BY c.conname) FROM pg_constraint c WHERE c.conrelid = to_regclass('public.ktff_follow_sends')),
      (SELECT string_agg(i.indexdef, ',' ORDER BY i.indexname) FROM pg_indexes i WHERE i.schemaname = 'public' AND i.tablename = 'ktff_follow_sends'),
      (SELECT string_agg(pg_get_triggerdef(t.oid), ',' ORDER BY t.tgname) FROM pg_trigger t WHERE t.tgrelid = to_regclass('public.ktff_follow_sends') AND NOT t.tgisinternal),
      (SELECT c.relrowsecurity::text || c.relforcerowsecurity::text || coalesce(c.relacl::text, '-') || coalesce(obj_description(c.oid, 'pg_class'), '-') FROM pg_class c WHERE c.oid = to_regclass('public.ktff_follow_sends')),
      (SELECT string_agg(p.policyname || ':' || p.cmd || ':' || p.permissive || ':' || p.roles::text || ':' || coalesce(p.qual, '') || ':' || coalesce(p.with_check, ''), ',' ORDER BY p.policyname)
         FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = 'ktff_follow_sends')))
  $snap$;
  v_fp   text;
BEGIN
  IF to_regclass('public.ktff_follow_runs') IS NULL OR to_regclass('public.ktff_follow_sends') IS NULL OR to_regclass('public.data_jobs') IS NULL
     OR to_regprocedure('public.ktff_follow_due_at(timestamp with time zone)') IS NULL OR to_regprocedure('public.ktff_follow_due()') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: ktff_follow_runs / ktff_follow_sends / data_jobs / ktff_follow_due_at / ktff_follow_due is missing. Nothing applied.';
  END IF;

  IF (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c WHERE c.conrelid = to_regclass('public.data_job_runs') AND c.conname = 'data_job_runs_outcome_check') IS NULL
     OR (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c WHERE c.conrelid = to_regclass('public.data_job_runs') AND c.conname = 'data_job_runs_outcome_check') NOT LIKE '%''warning''%' THEN
    RAISE EXCEPTION 'REFUSING: 20261283 (Data jobs warning grade) is not applied. Nothing applied.';
  END IF;

  SELECT count(*) INTO v_n FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'ktff_follow_runs'
     AND column_name IN ('ticket_ids', 'receipts_checked_at', 'receipt_tickets', 'receipt_ok', 'receipt_errors', 'receipt_missing', 'receipt_kinds');
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'REFUSING: some receipt columns already exist on ktff_follow_runs. Nothing applied.';
  END IF;

  SELECT count(*) INTO v_n FROM pg_constraint
   WHERE conrelid = to_regclass('public.ktff_follow_runs')
     AND conname IN ('ktff_follow_runs_ticket_ids_check', 'ktff_follow_runs_receipt_counts_check', 'ktff_follow_runs_receipt_kinds_check', 'ktff_follow_runs_receipt_checked_check');
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'REFUSING: some receipt CHECKs already exist on ktff_follow_runs. Nothing applied.';
  END IF;

  IF to_regprocedure('public.ktff_follow_receipts_due(timestamp with time zone)') IS NOT NULL THEN
    RAISE EXCEPTION 'REFUSING: ktff_follow_receipts_due already exists. Nothing applied.';
  END IF;

  SELECT count(*) INTO v_n FROM cron.job WHERE jobname = 'ktff-follow-push';
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'REFUSING: expected exactly one cron job named ktff-follow-push, found %. Nothing applied.', v_n;
  END IF;
  SELECT count(*) INTO v_n FROM cron.job WHERE jobname = 'purge-ktff-follows';
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'REFUSING: expected exactly one cron job named purge-ktff-follows, found %. Nothing applied.', v_n;
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ktff-follow-receipts' OR schedule = '28,58 * * * *') THEN
    RAISE EXCEPTION 'REFUSING: a cron job named ktff-follow-receipts, or one at 28,58 * * * *, already exists. Nothing applied.';
  END IF;

  IF EXISTS (SELECT 1 FROM public.data_jobs WHERE key = 'ktff-follow-receipts' OR sort = 66) THEN
    RAISE EXCEPTION 'REFUSING: data_jobs already has ktff-follow-receipts or sort 66. Nothing applied.';
  END IF;
  IF (SELECT count(*) FROM public.data_jobs WHERE key IN ('ktff-follow-push', 'purge-ktff-follows') AND sort IN (64, 65)) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'REFUSING: the ktff-follow-push / purge-ktff-follows data_jobs rows are not the 20261275 rows (sort 64 / 65). Nothing applied.';
  END IF;

  EXECUTE v_snap INTO v_fp;
  PERFORM set_config('r289.snap_sql', v_snap, true);
  PERFORM set_config('r289.sends',     v_fp, true);
  PERFORM set_config('r289.push_job',  (SELECT md5(concat_ws('|', schedule, command, active::text, username)) FROM cron.job WHERE jobname = 'ktff-follow-push'), true);
  PERFORM set_config('r289.purge_job', (SELECT md5(concat_ws('|', schedule, command, active::text, username)) FROM cron.job WHERE jobname = 'purge-ktff-follows'), true);
  PERFORM set_config('r289.due_at_fn', md5(pg_get_functiondef(to_regprocedure('public.ktff_follow_due_at(timestamp with time zone)'))), true);
  PERFORM set_config('r289.due_fn',    md5(pg_get_functiondef(to_regprocedure('public.ktff_follow_due()'))), true);
  RAISE NOTICE '20261289 pre-flight ok';
END
$$;

-- ── columns ──────────────────────────────────────────────────────────────────
ALTER TABLE public.ktff_follow_runs
  ADD COLUMN IF NOT EXISTS ticket_ids          text[],
  ADD COLUMN IF NOT EXISTS receipts_checked_at timestamptz,
  ADD COLUMN IF NOT EXISTS receipt_tickets     int,
  ADD COLUMN IF NOT EXISTS receipt_ok          int,
  ADD COLUMN IF NOT EXISTS receipt_errors      int,
  ADD COLUMN IF NOT EXISTS receipt_missing     int,
  ADD COLUMN IF NOT EXISTS receipt_kinds       jsonb;

ALTER TABLE public.ktff_follow_runs
  ADD CONSTRAINT ktff_follow_runs_ticket_ids_check CHECK (
    ticket_ids IS NULL OR (cardinality(ticket_ids) <= 10000 AND finished_at IS NOT NULL)),
  ADD CONSTRAINT ktff_follow_runs_receipt_counts_check CHECK (
    (receipt_tickets IS NULL OR receipt_tickets >= 0) AND (receipt_ok IS NULL OR receipt_ok >= 0)
    AND (receipt_errors IS NULL OR receipt_errors >= 0) AND (receipt_missing IS NULL OR receipt_missing >= 0)),
  ADD CONSTRAINT ktff_follow_runs_receipt_kinds_check CHECK (
    receipt_kinds IS NULL OR jsonb_typeof(receipt_kinds) = 'object'),
  ADD CONSTRAINT ktff_follow_runs_receipt_checked_check CHECK (
    receipts_checked_at IS NULL
    OR (receipt_tickets IS NOT NULL AND receipt_ok IS NOT NULL AND receipt_errors IS NOT NULL
        AND receipt_missing IS NOT NULL AND receipt_kinds IS NOT NULL
        AND receipt_ok + receipt_errors + receipt_missing = receipt_tickets));

COMMENT ON COLUMN public.ktff_follow_runs.ticket_ids IS
  'Expo ticket ids of the ok tickets: a 24 h lookup key for getReceipts, treated as a secret (never logged, never read by a client). NULLed by the ktff-follow-receipts cron job 24 h after the run, and by the receipts function once checked. 20261289.';
COMMENT ON COLUMN public.ktff_follow_runs.receipts_checked_at IS
  'When Expo receipts were read for this run (count only). NULL = not yet checked. 20261289.';
COMMENT ON COLUMN public.ktff_follow_runs.receipt_tickets IS
  'Ticket ids looked up. receipt_ok + receipt_errors + receipt_missing = receipt_tickets. 20261289.';
COMMENT ON COLUMN public.ktff_follow_runs.receipt_ok IS
  'Receipts with status ok: accepted by FCM/APNs, not shown on the phone. 20261289.';
COMMENT ON COLUMN public.ktff_follow_runs.receipt_errors IS
  'Receipts with status error (kinds in receipt_kinds): rejected by FCM/APNs, not shown on the phone. 20261289.';
COMMENT ON COLUMN public.ktff_follow_runs.receipt_missing IS
  'Ticket ids Expo returned no receipt for. 20261289.';
COMMENT ON COLUMN public.ktff_follow_runs.receipt_kinds IS
  'Receipt error kind -> count; the kind is a short code or other (no token, no message). 20261289.';

-- ── gate ─────────────────────────────────────────────────────────────────────
CREATE FUNCTION public.ktff_follow_receipts_due(p_at timestamptz DEFAULT now())
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.ktff_follow_runs r
     WHERE r.ticket_ids IS NOT NULL
       AND r.receipts_checked_at IS NULL
       AND r.finished_at <= p_at - interval '15 minutes')
$$;

COMMENT ON FUNCTION public.ktff_follow_receipts_due(timestamptz) IS
  'True while a Canlı Skor follow push run has ticket ids, no receipt check yet, and finished 15+ minutes before p_at (Expo advises waiting 15 minutes). Gate of the ktff-follow-receipts cron job. 20261289.';

REVOKE ALL ON FUNCTION public.ktff_follow_receipts_due(timestamptz) FROM PUBLIC, anon, authenticated;
ALTER FUNCTION public.ktff_follow_receipts_due(timestamptz) OWNER TO postgres;

-- ── cron ─────────────────────────────────────────────────────────────────────
SELECT cron.schedule('ktff-follow-receipts', '28,58 * * * *', $job$
  UPDATE public.ktff_follow_runs SET ticket_ids = NULL
   WHERE ticket_ids IS NOT NULL AND finished_at < now() - interval '24 hours';
  SELECT net.http_post(
    url     := 'https://jeihxnwqytnxtytgkzgf.supabase.co/functions/v1/ktff-follow-receipts',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' ||
                 (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'novest_sync_key')),
    body    := '{}'::jsonb,
    timeout_milliseconds := 60000)
  WHERE public.ktff_follow_receipts_due();
$job$);

-- ── data_jobs ────────────────────────────────────────────────────────────────
INSERT INTO public.data_jobs (key, runner, kind, cron_jobnames, schedule_note, expected_every, sort) VALUES
  ('ktff-follow-receipts', 'cron_http', 'health', ARRAY['ktff-follow-receipts'], NULL, NULL, 66)
ON CONFLICT (key) DO NOTHING;

-- ── proofs (all inside the transaction; any failure rolls everything back) ───
DO $$
DECLARE
  v_t     regclass := to_regclass('public.ktff_follow_runs');
  v_f     regprocedure := to_regprocedure('public.ktff_follow_receipts_due(timestamp with time zone)');
  v_n     int;
  v_cmd   text;
  v_sched text;
  v_id    bigint;
  v_got   text;
  v_nulls int;
  v_fp    text;
BEGIN
  -- table posture: RLS on, zero policies, service_role only
  IF (SELECT relrowsecurity FROM pg_class WHERE oid = v_t) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'RLS is not enabled on ktff_follow_runs';
  END IF;
  SELECT count(*) INTO v_n FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ktff_follow_runs';
  IF v_n IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'ktff_follow_runs must have zero policies, found %', v_n; END IF;
  IF has_table_privilege('anon', v_t, 'SELECT') OR has_table_privilege('authenticated', v_t, 'SELECT')
     OR has_table_privilege('anon', v_t, 'INSERT') OR has_table_privilege('authenticated', v_t, 'UPDATE') THEN
    RAISE EXCEPTION 'anon or authenticated can touch ktff_follow_runs';
  END IF;
  IF NOT has_table_privilege('service_role', v_t, 'UPDATE') OR NOT has_table_privilege('postgres', v_t, 'SELECT') THEN
    RAISE EXCEPTION 'positive control failed: service_role cannot UPDATE / owner cannot SELECT ktff_follow_runs';
  END IF;
  IF has_column_privilege('anon', v_t, 'ticket_ids', 'SELECT') OR has_column_privilege('authenticated', v_t, 'ticket_ids', 'SELECT') THEN
    RAISE EXCEPTION 'anon or authenticated can read ticket_ids';
  END IF;
  IF NOT has_column_privilege('service_role', v_t, 'ticket_ids', 'SELECT') OR NOT has_column_privilege('service_role', v_t, 'ticket_ids', 'UPDATE') THEN
    RAISE EXCEPTION 'positive control failed: service_role cannot read / write ticket_ids';
  END IF;

  -- gate attributes and grants
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_f AND p.provolatile = 's' AND NOT p.prosecdef
                    AND p.proconfig = ARRAY['search_path=""']
                    AND pg_get_userbyid(p.proowner) = 'postgres' AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'sql')) THEN
    RAISE EXCEPTION 'ktff_follow_receipts_due must be STABLE SQL, INVOKER, search_path empty, owned by postgres';
  END IF;
  IF has_function_privilege('anon', v_f, 'EXECUTE') OR has_function_privilege('authenticated', v_f, 'EXECUTE')
     OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = v_f AND a.grantee = 0) THEN
    RAISE EXCEPTION 'ktff_follow_receipts_due must not be executable by anon, authenticated or PUBLIC';
  END IF;
  IF NOT has_function_privilege('postgres', v_f, 'EXECUTE') THEN
    RAISE EXCEPTION 'positive control failed: the owner cannot execute ktff_follow_receipts_due';
  END IF;

  -- cron: exactly one job, right schedule, gate, timeout, Vault, no key
  SELECT count(*) INTO v_n FROM cron.job WHERE jobname = 'ktff-follow-receipts';
  IF v_n IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'expected exactly one ktff-follow-receipts job, found %', v_n; END IF;
  SELECT schedule, command INTO v_sched, v_cmd FROM cron.job WHERE jobname = 'ktff-follow-receipts' AND active;
  IF v_sched IS DISTINCT FROM '28,58 * * * *' THEN RAISE EXCEPTION 'ktff-follow-receipts is not active at 28,58 * * * *: %', v_sched; END IF;
  IF v_cmd NOT LIKE '%WHERE public.ktff_follow_receipts_due()%' OR v_cmd NOT LIKE '%timeout_milliseconds := 60000%'
     OR v_cmd NOT LIKE '%vault.decrypted_secrets%' OR v_cmd NOT LIKE '%/functions/v1/ktff-follow-receipts%'
     OR v_cmd NOT LIKE '%interval ''24 hours''%' OR v_cmd NOT LIKE '%SET ticket_ids = NULL%' OR v_cmd LIKE '%eyJ%' OR v_cmd LIKE '%sb_secret%' THEN
    RAISE EXCEPTION 'the ktff-follow-receipts command lost its gate, 24 h null-out, 60 s timeout or Vault lookup (or carries a key)';
  END IF;
  SELECT count(*) INTO v_n FROM cron.job WHERE command LIKE '%public.ktff_follow_receipts_due()%';
  IF v_n IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'expected exactly one job calling ktff_follow_receipts_due, found %', v_n; END IF;
  SELECT count(*) INTO v_n FROM cron.job WHERE schedule = '28,58 * * * *';
  IF v_n IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'expected exactly one job at 28,58 * * * *, found %', v_n; END IF;

  -- everything that must stay untouched: both existing cron jobs, both gate functions, and the one-push-per-match ledger
  IF (SELECT md5(concat_ws('|', schedule, command, active::text, username)) FROM cron.job WHERE jobname = 'ktff-follow-push') IS DISTINCT FROM current_setting('r289.push_job') THEN
    RAISE EXCEPTION 'the ktff-follow-push job changed';
  END IF;
  IF (SELECT md5(concat_ws('|', schedule, command, active::text, username)) FROM cron.job WHERE jobname = 'purge-ktff-follows') IS DISTINCT FROM current_setting('r289.purge_job') THEN
    RAISE EXCEPTION 'the purge-ktff-follows job changed';
  END IF;
  IF md5(pg_get_functiondef(to_regprocedure('public.ktff_follow_due_at(timestamp with time zone)'))) IS DISTINCT FROM current_setting('r289.due_at_fn') THEN
    RAISE EXCEPTION 'ktff_follow_due_at changed';
  END IF;
  IF md5(pg_get_functiondef(to_regprocedure('public.ktff_follow_due()'))) IS DISTINCT FROM current_setting('r289.due_fn') THEN
    RAISE EXCEPTION 'ktff_follow_due changed';
  END IF;
  EXECUTE current_setting('r289.snap_sql') INTO v_fp;
  IF v_fp IS DISTINCT FROM current_setting('r289.sends') THEN
    RAISE EXCEPTION 'ktff_follow_sends changed (definition, policies or grants)';
  END IF;

  -- data_jobs coverage: exactly one row owns the new job; every cron job has exactly one owner row
  SELECT count(*) INTO v_n FROM public.data_jobs WHERE cron_jobnames @> ARRAY['ktff-follow-receipts'];
  IF v_n IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'expected exactly one data_jobs row owning ktff-follow-receipts, found %', v_n; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.data_jobs WHERE key = 'ktff-follow-receipts' AND runner = 'cron_http' AND kind = 'health'
                    AND cron_jobnames = ARRAY['ktff-follow-receipts'] AND schedule_note IS NULL AND expected_every IS NULL AND NOT switchable AND NOT paused AND sort = 66) THEN
    RAISE EXCEPTION 'the ktff-follow-receipts data_jobs row is not the intended shape';
  END IF;
  SELECT count(*) INTO v_n FROM cron.job j WHERE (SELECT count(*) FROM public.data_jobs d WHERE j.jobname = ANY (d.cron_jobnames)) IS DISTINCT FROM 1;
  IF v_n IS DISTINCT FROM 0 THEN RAISE EXCEPTION '% cron job(s) lack exactly one data_jobs row', v_n; END IF;

  -- behaviour, in a sub-transaction that always rolls back
  BEGIN
    INSERT INTO public.ktff_follow_runs (started_at, finished_at, outcome, ticket_ids)
    VALUES (now() - interval '2 hours', now() - interval '16 minutes', 'sent', ARRAY['00000000-0000-0000-0000-000000000001'])
    RETURNING id INTO v_id;

    IF NOT public.ktff_follow_receipts_due() THEN RAISE EXCEPTION 'gate: a run finished 16 min ago with ids must be due'; END IF;
    IF public.ktff_follow_receipts_due(now() - interval '5 minutes') THEN RAISE EXCEPTION 'gate: must not be due before 15 minutes have passed'; END IF;

    UPDATE public.ktff_follow_runs SET finished_at = now() - interval '14 minutes' WHERE id = v_id;
    IF public.ktff_follow_receipts_due() THEN RAISE EXCEPTION 'gate: a run finished 14 min ago must not be due'; END IF;

    UPDATE public.ktff_follow_runs SET finished_at = now() - interval '16 minutes',
           receipts_checked_at = now(), receipt_tickets = 1, receipt_ok = 1, receipt_errors = 0, receipt_missing = 0, receipt_kinds = '{}'::jsonb
     WHERE id = v_id;
    IF public.ktff_follow_receipts_due() THEN RAISE EXCEPTION 'gate: an already-checked run must not be due'; END IF;

    UPDATE public.ktff_follow_runs SET receipts_checked_at = NULL, receipt_tickets = NULL, receipt_ok = NULL,
           receipt_errors = NULL, receipt_missing = NULL, receipt_kinds = NULL, ticket_ids = NULL WHERE id = v_id;
    IF public.ktff_follow_receipts_due() THEN RAISE EXCEPTION 'gate: a run with NULL ids must not be due'; END IF;

    -- CHECKs reject what they must (each in its own nested block)
    BEGIN
      UPDATE public.ktff_follow_runs SET receipts_checked_at = now(), receipt_tickets = 3, receipt_ok = 1, receipt_errors = 1, receipt_missing = 0, receipt_kinds = '{}'::jsonb WHERE id = v_id;
      RAISE EXCEPTION 'ZZ_NOT_REJECTED';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    BEGIN
      UPDATE public.ktff_follow_runs SET receipt_kinds = '[]'::jsonb WHERE id = v_id;
      RAISE EXCEPTION 'ZZ_NOT_REJECTED';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    BEGIN
      UPDATE public.ktff_follow_runs SET receipt_ok = -1 WHERE id = v_id;
      RAISE EXCEPTION 'ZZ_NOT_REJECTED';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    BEGIN
      UPDATE public.ktff_follow_runs SET ticket_ids = (SELECT array_agg('x'::text) FROM generate_series(1, 10001)) WHERE id = v_id;
      RAISE EXCEPTION 'ZZ_NOT_REJECTED';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    BEGIN
      INSERT INTO public.ktff_follow_runs (outcome, ticket_ids) VALUES ('running', ARRAY['x']);
      RAISE EXCEPTION 'ZZ_NOT_REJECTED';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    -- positive control: a consistent checked row is accepted
    UPDATE public.ktff_follow_runs SET receipts_checked_at = now(), receipt_tickets = 3, receipt_ok = 1, receipt_errors = 1, receipt_missing = 1, receipt_kinds = '{"DeviceNotRegistered":1}'::jsonb WHERE id = v_id;

    -- the cron command's 24 h null-out (the whole command runs; the gate is false afterwards, so no HTTP call is made)
    UPDATE public.ktff_follow_runs SET receipts_checked_at = NULL, receipt_tickets = NULL, receipt_ok = NULL,
           receipt_errors = NULL, receipt_missing = NULL, receipt_kinds = NULL,
           ticket_ids = ARRAY['00000000-0000-0000-0000-000000000002'],
           started_at = now() - interval '26 hours', finished_at = now() - interval '25 hours' WHERE id = v_id;
    SELECT command INTO v_cmd FROM cron.job WHERE jobname = 'ktff-follow-receipts';
    EXECUTE v_cmd;
    SELECT count(*) INTO v_nulls FROM public.ktff_follow_runs WHERE id = v_id AND ticket_ids IS NULL;
    IF v_nulls IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'the 24 h null-out did not clear a 25 h old run'; END IF;

    -- a 23 h old run keeps its ids
    UPDATE public.ktff_follow_runs SET ticket_ids = ARRAY['00000000-0000-0000-0000-000000000003'],
           started_at = now() - interval '24 hours', finished_at = now() - interval '23 hours',
           receipts_checked_at = now(), receipt_tickets = 1, receipt_ok = 1, receipt_errors = 0, receipt_missing = 0, receipt_kinds = '{}'::jsonb WHERE id = v_id;
    EXECUTE v_cmd;
    SELECT count(*) INTO v_nulls FROM public.ktff_follow_runs WHERE id = v_id AND ticket_ids IS NOT NULL;
    IF v_nulls IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'the null-out cleared a 23 h old run'; END IF;

    RAISE EXCEPTION 'ZZ_PROBE_ROLLBACK';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_got = MESSAGE_TEXT;
    IF v_got IS DISTINCT FROM 'ZZ_PROBE_ROLLBACK' THEN RAISE EXCEPTION 'probe failed: %', v_got; END IF;
  END;

  SELECT count(*) INTO v_n FROM public.ktff_follow_runs WHERE ticket_ids IS NOT NULL;
  IF v_n IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'the probe left ticket ids behind'; END IF;

  -- the ledger is still exactly what it was after the probe too
  EXECUTE current_setting('r289.snap_sql') INTO v_fp;
  IF v_fp IS DISTINCT FROM current_setting('r289.sends') THEN RAISE EXCEPTION 'ktff_follow_sends changed during the probe'; END IF;

  RAISE NOTICE '20261289 proofs ok: gate, CHECKs, 24 h null-out, grants (with owner control), cron shape, data_jobs, untouched push job / purge job / due gates / ktff_follow_sends';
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
VALUES ('20261289_ktff_follow_receipts.sql', 'd859b920b5889efa856045d49b9f925a4db5e529445d55546daf3a7384ef0f80')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;
RESET ROLE;

NOTIFY pgrst, 'reload schema';

-- ─── Rollback ──
--   SELECT cron.unschedule('ktff-follow-receipts');
--   DELETE FROM public.data_jobs WHERE key = 'ktff-follow-receipts';
--   DROP FUNCTION public.ktff_follow_receipts_due(timestamptz);
--   ALTER TABLE public.ktff_follow_runs DROP CONSTRAINT ktff_follow_runs_receipt_checked_check, DROP CONSTRAINT ktff_follow_runs_receipt_kinds_check,
--     DROP CONSTRAINT ktff_follow_runs_receipt_counts_check, DROP CONSTRAINT ktff_follow_runs_ticket_ids_check;
--   ALTER TABLE public.ktff_follow_runs DROP COLUMN ticket_ids, DROP COLUMN receipts_checked_at, DROP COLUMN receipt_tickets,
--     DROP COLUMN receipt_ok, DROP COLUMN receipt_errors, DROP COLUMN receipt_missing, DROP COLUMN receipt_kinds;
