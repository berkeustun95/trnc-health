-- ═══════════════════════════════════════════════════════════════════════════
-- 20261340 — UNDO of 20261339 (event poster protection)
-- ═══════════════════════════════════════════════════════════════════════════
-- ledger:undo-of 20261339_event_poster_protection.sql
--
-- ⚠ HELD: NEVER APPLIED, NOT PART OF A RELEASE. Apply it only on Berke's explicit go.
--
-- WHAT IT DOES: puts event_photo_orphans(int) back to the 20261330 body and comment and deletes the ledger row of 20261339. After
-- it the daily sweep may again delete the poster of a report-hidden organiser event whose submission is gone. No file is moved or
-- deleted by this file.
-- THE FUNCTION: the deployed event-maintenance re-reads the events with the same rule, so after this undo alone it still keeps the
-- file; the old behaviour fully returns only with the older function deployed too.
-- WHO CAN DO WHAT AFTER IT: unchanged (service_role only).
-- ORDER: if 20261330 is to be undone too, this file runs BEFORE 20261331, which drops the function: afterwards there is no body
-- here to restore and this file refuses, leaving the 20261339 ledger row behind. supabase-migrate refuses to apply a recorded file
-- again, so the protection could then only come back through a new migration file.
-- IT REFUSES (nothing applied) unless 20261339 is in the ledger, the live body is 20261339's and the Data jobs switch
-- event-maintenance is PAUSED.
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $pre$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261339_event_poster_protection.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261339_event_poster_protection.sql is not recorded in the ledger, there is nothing to undo. Nothing applied.';
  END IF;
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = to_regprocedure('public.event_photo_orphans(integer)')) IS DISTINCT FROM '41ab757e80fb3dd2f38880210ab75ca2' THEN
    RAISE EXCEPTION 'REFUSING: event_photo_orphans() is missing or is not the body 20261339 installed. Nothing applied.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.data_jobs WHERE key = 'event-maintenance' AND paused) THEN
    RAISE EXCEPTION 'REFUSING: the Data jobs switch event-maintenance is not paused. Pause it first. Nothing applied.';
  END IF;
END $pre$;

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

DELETE FROM public.schema_migrations_applied WHERE filename = '20261339_event_poster_protection.sql';

DO $v$
DECLARE
  f text := 'public.event_photo_orphans(integer)';
BEGIN
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = to_regprocedure(f)) IS DISTINCT FROM '4c320232aecc69ea6ed70c11dcd36a45' THEN
    RAISE EXCEPTION '% is not back to the 20261330 body. Rolled back.', f;
  END IF;
  IF has_function_privilege('anon', f, 'EXECUTE') OR has_function_privilege('authenticated', f, 'EXECUTE')
     OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
                 WHERE p.oid = to_regprocedure(f) AND a.grantee = 0)
     OR NOT has_function_privilege('service_role', f, 'EXECUTE') THEN
    RAISE EXCEPTION 'the grants of % are not service_role only. Rolled back.', f;
  END IF;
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
VALUES ('20261340_undo_event_poster_protection.sql', 'd41fd88d31ca767880bfc91c9330df4211605c73e55dd9f9da648f2ad2bd8918')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

NOTIFY pgrst, 'reload schema';
