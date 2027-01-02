-- ═══════════════════════════════════════════════════════════════════════════
-- 20261315 — onboarding_events: the four Android test counters live 180 days, everything else stays at 90
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Berke, 2026-12-21: the Android 13+ test (the phone's own question on Screen 2) is judged after about 50 answers, which
-- may take longer than 90 days. The nightly purge of 20261203 would delete the first answers before the verdict.
--
-- The ONLY change: the body of public.purge_onboarding_events(interval).
--   • direct_shown, direct_granted, direct_denied, direct_dismissed   deleted after 180 days
--   • every other name, reoffer_direct_* and event_ask_* included      deleted after 90 days, as before
-- An explicit window (postgres only) still moves both: p_older_than '2 days' cuts the others at 2 days and never touches a
-- direct_* row younger than 180 days; '200 days' keeps everything 200 days.
-- Unchanged: the signature and its 90-day default, the cron job (03:37 UTC, same command), the index, the table, its
-- policies and grants. Existing rows are not affected: none carries a direct_* name before the app update that sends them.
-- When the test is over, a later file puts the four names back to 90 days.
--
-- ─── WHO CAN RUN IT / READ / WRITE (unchanged) ──────────────────────────────
--   Only postgres (the owner, i.e. the cron job) can run the purge; PUBLIC, anon, authenticated and service_role cannot.
--   On the table: anyone may INSERT the three payload columns; no client can SELECT, UPDATE or DELETE.
--
-- REFUSES (nothing applied) unless 20261314 is in place and the live body is 20261203's or already this file's.
--
-- No counts, ids or e-mails anywhere: supabase-migrate prints this file to public Actions logs.
--
-- Apply: with 20261314, in one supabase-migrate run (dry), then apply=true after Berke's go. No new column => no NOTIFY pgrst.
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $pre$
DECLARE
  v_md5 text := (SELECT md5(prosrc) FROM pg_proc WHERE oid = to_regprocedure('public.purge_onboarding_events(interval)'));
BEGIN
  IF (SELECT pg_get_constraintdef(c.oid) LIKE '%''direct_shown''%' AND pg_get_constraintdef(c.oid) LIKE '%''event_ask_shown''%'
        FROM pg_constraint c WHERE c.conrelid = to_regclass('public.onboarding_events') AND c.conname = 'onboarding_events_event_check')
     IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'REFUSING: 20261314_onboarding_events_push_asks has not been applied. Nothing applied.';
  END IF;
  IF v_md5 IS NULL OR v_md5 NOT IN ('00131dbe0332e99642db521fab0855c4', 'db37f13cd29921d5ab1705e2693ba128') THEN
    RAISE EXCEPTION 'REFUSING: the live purge_onboarding_events body is neither 20261203''s nor this file''s (md5 %). Nothing applied.', coalesce(v_md5, '(missing)');
  END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.purge_onboarding_events(p_older_than interval DEFAULT interval '90 days')
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $function$
DECLARE
  v_cut timestamptz := now() - p_older_than;
  -- The Android 13+ test (20261314): its answers may need longer than 90 days to add up to a verdict (Berke, 2026-12-21).
  v_cut_direct timestamptz := now() - greatest(p_older_than, interval '180 days');
  n int;
BEGIN
  DELETE FROM public.onboarding_events
   WHERE created_at < v_cut
     AND (event <> ALL (ARRAY['direct_shown','direct_granted','direct_denied','direct_dismissed']::text[])
          OR created_at < v_cut_direct);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN jsonb_build_object('deleted', n, 'cutoff', v_cut);
END;
$function$;

ALTER FUNCTION public.purge_onboarding_events(interval) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.purge_onboarding_events(interval) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.purge_onboarding_events(interval) IS
  'Nightly retention for onboarding_events: deletes rows older than 90 days, the four direct_* names (Android 13+ test) after 180. Cron purge-onboarding-events 03:37 UTC. Not callable by any client or service_role. 20261203, 20261315.';

-- ─── Assertions. Each derives what it checks and prints what it read (never a row count). ─
DO $$
DECLARE
  v_fn      regprocedure := to_regprocedure('public.purge_onboarding_events(interval)');
  v_n       int;
  v_cmd     text;
  v_holders text;
  v_names   text;
  v_ids     bigint[] := '{}';
  v_id      bigint;
  v_ev      text;
  v_age     int;
  v_left    text;
  v_want    text;
BEGIN
  IF v_fn IS NULL OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'purge_onboarding_events') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'purge_onboarding_events must exist with exactly one overload';
  END IF;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = v_fn) IS DISTINCT FROM 'db37f13cd29921d5ab1705e2693ba128' THEN
    RAISE EXCEPTION 'purge_onboarding_events does not carry this file''s body';
  END IF;
  IF (SELECT NOT prosecdef AND proconfig = ARRAY['search_path=public'] AND pg_get_userbyid(proowner) = 'postgres' FROM pg_proc WHERE oid = v_fn) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'purge_onboarding_events must be SECURITY INVOKER, search_path public, owned by postgres';
  END IF;

  -- EXECUTE: held by nobody but the owner, derived from proacl (grantee 0 = PUBLIC; a NULL acl means PUBLIC may run it).
  IF (SELECT proacl FROM pg_proc WHERE oid = v_fn) IS NULL THEN RAISE EXCEPTION 'purge_onboarding_events has a NULL acl (PUBLIC may EXECUTE)'; END IF;
  SELECT string_agg(CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE r.rolname END, ',') INTO v_holders
    FROM pg_proc p, LATERAL aclexplode(p.proacl) a LEFT JOIN pg_roles r ON r.oid = a.grantee
   WHERE p.oid = v_fn AND a.privilege_type = 'EXECUTE' AND a.grantee IS DISTINCT FROM p.proowner;
  IF v_holders IS NOT NULL THEN RAISE EXCEPTION 'purge_onboarding_events: EXECUTE held by % — only the owner may run it', v_holders; END IF;

  -- The job still calls it, unchanged.
  SELECT count(*), max(btrim(command)) INTO v_n, v_cmd FROM cron.job
   WHERE jobname = 'purge-onboarding-events' AND active AND schedule = '37 3 * * *';
  IF v_n IS DISTINCT FROM 1 OR v_cmd IS DISTINCT FROM 'SELECT public.purge_onboarding_events()' THEN
    RAISE EXCEPTION 'the purge-onboarding-events job is not the 20261203 one (rows=%, command=%)', v_n, v_cmd;
  END IF;

  SELECT string_agg(policyname || ':' || cmd, ', ' ORDER BY policyname) INTO v_names
    FROM pg_policies WHERE schemaname = 'public' AND tablename = 'onboarding_events';
  IF v_names IS DISTINCT FROM 'oe_insert_public:INSERT, oe_no_delete:DELETE, oe_no_update:UPDATE' THEN
    RAISE EXCEPTION 'onboarding_events must carry exactly its 3 policies; found %', v_names;
  END IF;

  -- BEHAVIOUR, rolled back by a sentinel: EVERY name the CHECK allows, at 89, 91, 179 and 181 days, then the job's command
  -- AS STORED. Names come from the live CHECK, so none can be forgotten. Probe rows are told apart by id. Real rows the
  -- purge touches inside this block come back with the rollback, so no purge is ever committed by this file.
  BEGIN
    FOR v_ev IN SELECT m[1] FROM pg_constraint c, regexp_matches(pg_get_constraintdef(c.oid), '''([^'']*)''::text', 'g') m
                 WHERE c.conrelid = 'public.onboarding_events'::regclass AND c.conname = 'onboarding_events_event_check' LOOP
      FOREACH v_age IN ARRAY ARRAY[89, 91, 179, 181] LOOP
        INSERT INTO public.onboarding_events (event, platform, runtime_version, created_at)
          VALUES (v_ev, 'android', v_age::text, now() - make_interval(days => v_age)) RETURNING id INTO v_id;
        v_ids := v_ids || v_id;
      END LOOP;
    END LOOP;
    -- What must be left: 89 days for every name, 91 and 179 days for the four only, 181 days for none.
    SELECT string_agg(event || ':' || runtime_version, ',' ORDER BY event, runtime_version) INTO v_want
      FROM public.onboarding_events WHERE id = ANY (v_ids)
       AND (runtime_version = '89' OR (runtime_version IN ('91', '179') AND event IN ('direct_shown','direct_granted','direct_denied','direct_dismissed')));

    EXECUTE v_cmd;

    SELECT string_agg(event || ':' || runtime_version, ',' ORDER BY event, runtime_version) INTO v_left
      FROM public.onboarding_events WHERE id = ANY (v_ids);
    RAISE EXCEPTION 'ZZ_PROBE_ROLLBACK';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM IS DISTINCT FROM 'ZZ_PROBE_ROLLBACK' THEN RAISE; END IF;
  END;

  -- POSITIVE CONTROL first: rows were really seeded and some were kept.
  IF coalesce(array_length(v_ids, 1), 0) = 0 OR v_want IS NULL OR v_want NOT LIKE '%direct_granted:179%' OR v_want NOT LIKE '%event_ask_shown:89%' THEN
    RAISE EXCEPTION 'the retention probe seeded nothing useful';
  END IF;
  IF v_left IS DISTINCT FROM v_want THEN
    RAISE EXCEPTION 'purge kept the wrong probe rows (name:age in days): % — want %', coalesce(v_left, '(none)'), v_want;
  END IF;
  IF EXISTS (SELECT 1 FROM public.onboarding_events WHERE id = ANY (v_ids)) THEN
    RAISE EXCEPTION 'onboarding_events probe rows survived the rollback';
  END IF;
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
VALUES ('20261315_onboarding_events_direct_retention.sql', 'cba8543732d758c6133ca4401f831bd721088994494791735391d5c6555ad099')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;
