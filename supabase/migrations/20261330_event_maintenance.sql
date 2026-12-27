-- ═══════════════════════════════════════════════════════════════════════════
-- 20261330 — event-maintenance: the organiser photo clean-up job (database half)
-- ═══════════════════════════════════════════════════════════════════════════
--
-- WHAT THIS IS. Organiser event photos sit in the public bucket event-images only while their event is live. SQL cannot move or
-- delete Storage files, so the edge function event-maintenance does it; this file gives it three read-only work lists, two timers
-- and one Data jobs row. The row is inserted PAUSED: until an admin turns it on, the function is a dry run and changes nothing.
--
--   1. event_photo_unwanted(include_pending, limit): public organiser files of an existing submission that no live event names.
--      "Live" = source organizer, approved, not hidden, not removed by an admin, not past event_listed_until().
--   2. event_photo_restore_due(limit): open "to_public" rows of event_photo_moves, with whether the event is live now.
--   3. event_photo_orphans(limit): files the daily sweep may delete: public files with no submission and named by no event;
--      private files with no submission, older than 24 hours; parked superseded/ copies equal (same eTag) to the file kept.
--   4. Cron 'event-maintenance' every 5 minutes and 'event-maintenance-sweep' daily 01:39 UTC (pg_net, Vault key
--      'novest_sync_key'); one data_jobs row 'event-maintenance' covering both.
--
-- WHO CAN READ / WRITE WHAT (plain English)
--   The three functions: SECURITY DEFINER, read-only, EXECUTE for service_role only (the edge function). anon, authenticated
--   (guests included) and PUBLIC cannot call them: they return file paths, which contain account and submission ids.
--   No table, column, policy or table grant changes. RLS is untouched.
--
-- Apply: supabase-migrate (needs 20261261, 20261290, 20261205/20261210). The function must be deployed first; while it is not,
-- the two timers get a 404 and nothing else happens.
-- Held undo: 20261331_undo_event_maintenance.sql (never part of a release).
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ─── Pre-state ──────────────────────────────────────────────────────────────
DO $pre$
BEGIN
  IF to_regclass('public.events') IS NULL OR to_regclass('public.event_submissions') IS NULL OR to_regclass('public.event_photo_moves') IS NULL
     OR to_regclass('public.data_jobs') IS NULL OR to_regclass('public.data_job_runs') IS NULL OR to_regclass('storage.objects') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: a table this file needs is missing (20261205, 20261290). Nothing applied.';
  END IF;
  IF to_regprocedure('public.event_listed_until(public.events)') IS NULL
     OR to_regprocedure('public.data_job_gate(text,text,text)') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: a function this file relies on is missing (20261261, 20261210). Nothing applied.';
  END IF;
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = to_regprocedure('public.event_listed_until(public.events)'))
       IS DISTINCT FROM '7e0eb5686213d732ddde9a1ae72b8a53' THEN
    RAISE EXCEPTION 'REFUSING: event_listed_until() is not the body this file was written against (20261261). Nothing applied.';
  END IF;
  IF (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'events'
        AND column_name IN ('source', 'status', 'hidden_at', 'removed_by_admin', 'images')) IS DISTINCT FROM 5
     OR (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'storage' AND table_name = 'objects'
        AND column_name IN ('bucket_id', 'name', 'created_at', 'metadata')) IS DISTINCT FROM 4 THEN
    RAISE EXCEPTION 'REFUSING: events or storage.objects lacks a column this file reads. Nothing applied.';
  END IF;
  IF NOT has_table_privilege('service_role', 'public.events', 'SELECT')
     OR NOT has_table_privilege('service_role', 'public.event_submissions', 'SELECT')
     OR NOT has_table_privilege('service_role', 'public.event_photo_moves', 'SELECT')
     OR NOT has_table_privilege('service_role', 'public.event_photo_moves', 'UPDATE') THEN
    RAISE EXCEPTION 'REFUSING: service_role cannot read events / submissions or close queue rows. Nothing applied.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                  WHERE n.nspname = 'net' AND p.proname = 'http_post' AND 'timeout_milliseconds' = ANY (p.proargnames)) THEN
    RAISE EXCEPTION 'REFUSING: net.http_post has no timeout_milliseconds parameter on this pg_net. Nothing applied.';
  END IF;
  IF (SELECT count(*) FROM vault.secrets WHERE name = 'novest_sync_key') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'REFUSING: the Vault key novest_sync_key is not exactly one secret. Nothing applied.';
  END IF;
END $pre$;

-- ─── (1) public files that must leave the public bucket ─────────────────────
CREATE OR REPLACE FUNCTION public.event_photo_unwanted(p_include_pending boolean DEFAULT false, p_limit int DEFAULT 200)
  RETURNS TABLE (name text, submission_id text)
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $fn$
  SELECT o.name, s.id::text
    FROM storage.objects o
    JOIN public.event_submissions s ON s.id::text = split_part(o.name, '/', 2)
   WHERE o.bucket_id = 'event-images'
     AND o.name ~ '^organiser/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/]+$'
     AND (p_include_pending IS TRUE OR s.state IS DISTINCT FROM 'pending')
     AND NOT EXISTS (
       SELECT 1 FROM public.events e CROSS JOIN LATERAL unnest(e.images) AS i(url)
        WHERE e.source = 'organizer' AND e.status = 'approved' AND e.hidden_at IS NULL AND e.removed_by_admin IS NOT TRUE
          AND public.event_listed_until(e) > now()
          AND right(split_part(split_part(i.url, '?', 1), '#', 1), length('/event-images/' || o.name)) = '/event-images/' || o.name)
   ORDER BY o.created_at, o.name
   LIMIT least(greatest(coalesce(p_limit, 200), 1), 500)
$fn$;
REVOKE ALL ON FUNCTION public.event_photo_unwanted(boolean, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.event_photo_unwanted(boolean, int) TO service_role;
COMMENT ON FUNCTION public.event_photo_unwanted(boolean, int) IS
  'Public organiser files (event-images/organiser/<submission>/<file>) of an existing submission that no live organiser event names. Pending submissions only when asked. Read-only; service_role only. 20261330.';

-- ─── (2) queued restores ────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.event_photo_restore_due(p_limit int DEFAULT 20)
  RETURNS TABLE (queue_id bigint, event_id uuid, live boolean)
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $fn$
  SELECT m.id, m.event_id,
         EXISTS (SELECT 1 FROM public.events e
                  WHERE e.id = m.event_id AND e.source = 'organizer' AND e.status = 'approved' AND e.hidden_at IS NULL
                    AND e.removed_by_admin IS NOT TRUE AND public.event_listed_until(e) > now())
    FROM public.event_photo_moves m
   WHERE m.direction = 'to_public' AND m.done_at IS NULL
   ORDER BY m.queued_at, m.id
   LIMIT least(greatest(coalesce(p_limit, 20), 1), 100)
$fn$;
REVOKE ALL ON FUNCTION public.event_photo_restore_due(int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.event_photo_restore_due(int) TO service_role;
COMMENT ON FUNCTION public.event_photo_restore_due(int) IS
  'Open to_public rows of event_photo_moves, oldest first, with whether the event is live now. Read-only; service_role only. 20261330.';

-- ─── (3) files the daily sweep may delete ───────────────────────────────────
CREATE OR REPLACE FUNCTION public.event_photo_orphans(p_limit int DEFAULT 500)
  RETURNS TABLE (bucket text, name text, submission_id text, reason text)
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $fn$
  WITH f AS (
    SELECT o.bucket_id, o.name, o.created_at, o.metadata,
           CASE WHEN o.bucket_id = 'event-images'
                     AND o.name ~ '^organiser/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/]+$' THEN 'public'
                WHEN o.bucket_id = 'event-submissions'
                     AND o.name ~ '^superseded/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/]+$' THEN 'parked'
                WHEN o.bucket_id = 'event-submissions'
                     AND o.name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/]+$' THEN 'private'
           END AS place
      FROM storage.objects o
     WHERE o.bucket_id IN ('event-images', 'event-submissions')
  ),
  g AS (
    SELECT f.*, split_part(f.name, '/', 2) AS sub FROM f WHERE f.place IS NOT NULL
  ),
  found AS (
    -- a public file with no submission row; one a LIVE event still names is left alone (any source). A place event keeps its row
    -- after its author's account and submissions are gone, so an ended one must not keep its poster public.
    SELECT g.bucket_id, g.name, g.sub, 'public_orphan' AS why, g.created_at
      FROM g
     WHERE g.place = 'public'
       AND NOT EXISTS (SELECT 1 FROM public.event_submissions s WHERE s.id::text = g.sub)
       AND NOT EXISTS (
         SELECT 1 FROM public.events e CROSS JOIN LATERAL unnest(e.images) AS i(url)
          WHERE e.status = 'approved' AND e.hidden_at IS NULL AND e.removed_by_admin IS NOT TRUE
            AND public.event_listed_until(e) > now()
            AND right(split_part(split_part(i.url, '?', 1), '#', 1), length('/event-images/' || g.name)) = '/event-images/' || g.name)
    UNION ALL
    SELECT g.bucket_id, g.name, g.sub, 'private_orphan', g.created_at
      FROM g
     WHERE g.place IN ('private', 'parked')
       AND g.created_at < now() - interval '24 hours'
       AND NOT EXISTS (SELECT 1 FROM public.event_submissions s WHERE s.id::text = g.sub)
    UNION ALL
    -- a parked copy goes only while the same bytes sit at the file's normal private path
    SELECT g.bucket_id, g.name, g.sub, 'superseded', g.created_at
      FROM g
      JOIN public.event_submissions s ON s.id::text = g.sub
      CROSS JOIN LATERAL (SELECT regexp_replace(split_part(g.name, '/', 3), '^[0-9]+(-[0-9]+)?-', '') AS file) n
      JOIN storage.objects k
        ON k.bucket_id = 'event-submissions'
       AND k.name = COALESCE(
             (SELECT p.path FROM unnest(s.photos) WITH ORDINALITY AS p(path, ord)
               WHERE p.path !~* '^https?://' AND regexp_replace(p.path, '^.*/', '') = n.file ORDER BY p.ord LIMIT 1),
             s.author_id::text || '/' || s.id::text || '/' || n.file)
     WHERE g.place = 'parked' AND k.metadata ->> 'eTag' <> '' AND k.metadata ->> 'eTag' = g.metadata ->> 'eTag'
  )
  SELECT found.bucket_id, found.name, found.sub, found.why
    FROM found
   ORDER BY (found.why = 'public_orphan') DESC, found.created_at, found.name
   LIMIT least(greatest(coalesce(p_limit, 500), 1), 1000)
$fn$;
REVOKE ALL ON FUNCTION public.event_photo_orphans(int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.event_photo_orphans(int) TO service_role;
COMMENT ON FUNCTION public.event_photo_orphans(int) IS
  'Organiser photo files the daily sweep may delete: public_orphan (no submission and no live event names it), private_orphan (older than 24 h), superseded (equal eTag to the kept file). Public first. Read-only; service_role only. 20261330.';

-- ─── (4) cron + registry ────────────────────────────────────────────────────
SELECT cron.unschedule('event-maintenance') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'event-maintenance');
SELECT cron.schedule('event-maintenance', '2-57/5 * * * *', $job$
  SELECT net.http_post(
    url     := 'https://jeihxnwqytnxtytgkzgf.supabase.co/functions/v1/event-maintenance',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' ||
                 (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'novest_sync_key')),
    body    := '{"apply": true}'::jsonb,
    timeout_milliseconds := 120000);
$job$);

SELECT cron.unschedule('event-maintenance-sweep') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'event-maintenance-sweep');
SELECT cron.schedule('event-maintenance-sweep', '39 1 * * *', $job$
  SELECT net.http_post(
    url     := 'https://jeihxnwqytnxtytgkzgf.supabase.co/functions/v1/event-maintenance',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' ||
                 (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'novest_sync_key')),
    body    := '{"apply": true, "sweep": true}'::jsonb,
    timeout_milliseconds := 120000);
$job$);

INSERT INTO public.data_jobs (key, runner, kind, cron_jobnames, schedule_note, switchable, expected_every, sort, paused, paused_note, paused_at, records_expected_from) VALUES
  ('event-maintenance', 'cron_http', 'maintenance', ARRAY['event-maintenance', 'event-maintenance-sweep'], NULL, true, interval '1 hour', 69,
   true, 'Organiser photo clean-up: off until its first check is done', now(), now())
ON CONFLICT (key) DO NOTHING;

-- ═══ VERIFICATION — inside the transaction ══════════════════════════════════
DO $v$
DECLARE
  f   text;
  s   text;
  v_n int;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.event_photo_unwanted(boolean,integer)', 'public.event_photo_restore_due(integer)', 'public.event_photo_orphans(integer)'] LOOP
    IF has_function_privilege('anon', f, 'EXECUTE') OR has_function_privilege('authenticated', f, 'EXECUTE')
       OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
                   WHERE p.oid = to_regprocedure(f) AND a.grantee = 0) THEN
      RAISE EXCEPTION 'an app role or PUBLIC can execute %. Rolled back.', f;
    END IF;
    IF NOT has_function_privilege('service_role', f, 'EXECUTE') THEN
      RAISE EXCEPTION 'service_role cannot execute %: the job would fail. Rolled back.', f;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure(f) AND p.prosecdef AND p.provolatile = 's'
                     AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig @> ARRAY['search_path=public, pg_temp']) THEN
      RAISE EXCEPTION '% is not a STABLE SECURITY DEFINER function of postgres with a pinned search_path. Rolled back.', f;
    END IF;
  END LOOP;
  -- each list runs against the real schema (nothing is printed: paths carry ids)
  PERFORM count(*) FROM public.event_photo_unwanted(true, 1);
  PERFORM count(*) FROM public.event_photo_restore_due(1);
  PERFORM count(*) FROM public.event_photo_orphans(1);

  FOR f, s IN VALUES ('event-maintenance', '2-57/5 * * * *'), ('event-maintenance-sweep', '39 1 * * *') LOOP
    IF (SELECT count(*) FROM cron.job WHERE jobname = f) IS DISTINCT FROM 1
       OR (SELECT count(*) FROM cron.job WHERE jobname = f AND active AND schedule = s
             AND command LIKE '%/functions/v1/event-maintenance''%' AND command LIKE '%name = ''novest_sync_key''%'
             AND command LIKE '%timeout_milliseconds := 120000%' AND command LIKE '%{"apply": true%'
             AND command NOT LIKE '%eyJ%' AND command NOT LIKE '%sb_secret%'
             AND (command LIKE '%"sweep": true%') = (f = 'event-maintenance-sweep')) IS DISTINCT FROM 1 THEN
      RAISE EXCEPTION 'cron job % is not the Vault-keyed call at %. Rolled back.', f, s;
    END IF;
  END LOOP;
  SELECT count(*) INTO v_n FROM cron.job j WHERE (SELECT count(*) FROM public.data_jobs d WHERE j.jobname = ANY (d.cron_jobnames)) IS DISTINCT FROM 1;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION '% cron job(s) lack exactly one data_jobs row. Rolled back.', v_n;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.data_jobs WHERE key = 'event-maintenance' AND runner = 'cron_http' AND kind = 'maintenance'
                   AND switchable AND paused AND expected_every = interval '1 hour' AND records_expected_from IS NOT NULL
                   AND cron_jobnames = ARRAY['event-maintenance', 'event-maintenance-sweep']) THEN
    RAISE EXCEPTION 'the data_jobs row event-maintenance is not of the intended shape (PAUSED). Rolled back.';
  END IF;
  RAISE NOTICE 'event-maintenance: 3 work lists (service_role only), 2 cron jobs, 1 data_jobs row, PAUSED';
END $v$;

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
VALUES ('20261330_event_maintenance.sql', '7eefd176ed778210f37a9e3ff15c41a139d8e3713947c5efc296431608452d2f')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

NOTIFY pgrst, 'reload schema';
