-- ═══════════════════════════════════════════════════════════════════════════
-- 20261339 — event-maintenance: keep the poster of a hidden organiser event that can still be restored
-- ═══════════════════════════════════════════════════════════════════════════
--
-- WHAT THIS IS. The daily sweep deletes a public organiser file whose submission row is gone and that no LIVE event names. A
-- report-hidden organiser event is not live, but an admin can restore it (restore_hidden_event), and a deleted poster cannot come
-- back. Such a file is now left alone while the event is approved, not removed by an admin and not past event_listed_until().
-- Only event_photo_orphans(int) changes, in that one condition. Which files may be made public (the two other lists) does not change.
-- NOT COVERED: this is only about a file still in the public bucket. A poster already moved to the private bucket whose submission
-- is then deleted is still a private_orphan.
-- CONSEQUENCE: such a hidden event's poster stays reachable by its public link until the event is over, restored, cancelled or
-- removed by an admin.
--
-- WHO CAN READ / WRITE WHAT (plain English)
--   Unchanged: event_photo_orphans is SECURITY DEFINER, read-only, EXECUTE for service_role only (the edge function). anon,
--   authenticated (guests included) and PUBLIC cannot call it. No table, column, policy or table grant changes. RLS is untouched.
--
-- Apply: supabase-migrate (needs 20261330). Deploy the matching event-maintenance function too: it re-reads the events before it
-- deletes, with the same rule.
-- Held undo: 20261340_undo_event_poster_protection.sql (never part of a release). If 20261330 is ever undone as well, 20261340 runs
-- FIRST: 20261331 drops the function, and 20261340 then has nothing to restore.
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ─── Pre-state ──────────────────────────────────────────────────────────────
DO $pre$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261330_event_maintenance.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261330_event_maintenance.sql is not recorded in the ledger. Nothing applied.';
  END IF;
  IF COALESCE((SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = to_regprocedure('public.event_photo_orphans(integer)')), '')
       NOT IN ('4c320232aecc69ea6ed70c11dcd36a45', '41ab757e80fb3dd2f38880210ab75ca2') THEN
    RAISE EXCEPTION 'REFUSING: event_photo_orphans() is missing or is not the body this file was written against (20261330). Nothing applied.';
  END IF;
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = to_regprocedure('public.event_listed_until(public.events)'))
       IS DISTINCT FROM '7e0eb5686213d732ddde9a1ae72b8a53' THEN
    RAISE EXCEPTION 'REFUSING: event_listed_until() is not the body this file was written against (20261261). Nothing applied.';
  END IF;
  -- the rule below copies the restore guard: if restore changes what it accepts, this file is out of date
  IF COALESCE((SELECT strpos(p.prosrc, $g$IF NOT FOUND OR e.hidden_at IS NULL OR e.removed_by_admin OR e.status IS DISTINCT FROM 'approved'$g$)
                 FROM pg_proc p WHERE p.oid = to_regprocedure('public.restore_hidden_event(uuid)')), 0) = 0 THEN
    RAISE EXCEPTION 'REFUSING: restore_hidden_event() is missing or no longer has the guard this file copies. Nothing applied.';
  END IF;
END $pre$;

-- ─── files the daily sweep may delete ───────────────────────────────────────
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
    -- a public file with no submission row. One an approved, not admin-removed, not over event names is left alone while the event
    -- is shown (any source), and while a hidden ORGANISER event can still be restored (restore_hidden_event: its poster could not be
    -- brought back). A place event keeps its row after its author's account and submissions are gone, so an ended one must not
    -- keep its poster public.
    SELECT g.bucket_id, g.name, g.sub, 'public_orphan' AS why, g.created_at
      FROM g
     WHERE g.place = 'public'
       AND NOT EXISTS (SELECT 1 FROM public.event_submissions s WHERE s.id::text = g.sub)
       AND NOT EXISTS (
         SELECT 1 FROM public.events e CROSS JOIN LATERAL unnest(e.images) AS i(url)
          WHERE e.status = 'approved' AND (e.hidden_at IS NULL OR e.source = 'organizer') AND e.removed_by_admin IS NOT TRUE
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
  'Organiser photo files the daily sweep may delete: public_orphan (no submission, and no live event or hidden restorable organiser event names it), private_orphan (older than 24 h), superseded (equal eTag to the kept file). Public first. Read-only; service_role only. 20261339.';

-- ═══ VERIFICATION — inside the transaction ══════════════════════════════════
DO $v$
DECLARE
  f text := 'public.event_photo_orphans(integer)';
BEGIN
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = to_regprocedure(f)) IS DISTINCT FROM '41ab757e80fb3dd2f38880210ab75ca2' THEN
    RAISE EXCEPTION '% does not have the body of this file. Rolled back.', f;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure(f) AND p.prosecdef AND p.provolatile = 's'
                   AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig @> ARRAY['search_path=public, pg_temp']) THEN
    RAISE EXCEPTION '% is not a STABLE SECURITY DEFINER function of postgres with a pinned search_path. Rolled back.', f;
  END IF;
  IF has_function_privilege('anon', f, 'EXECUTE') OR has_function_privilege('authenticated', f, 'EXECUTE')
     OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
                 WHERE p.oid = to_regprocedure(f) AND a.grantee = 0) THEN
    RAISE EXCEPTION 'an app role or PUBLIC can execute %. Rolled back.', f;
  END IF;
  IF NOT has_function_privilege('service_role', f, 'EXECUTE') THEN
    RAISE EXCEPTION 'service_role cannot execute %: the job would fail. Rolled back.', f;
  END IF;
  -- runs against the real schema (nothing is printed: paths carry ids)
  PERFORM count(*) FROM public.event_photo_orphans(1);
  RAISE NOTICE 'event_photo_orphans: a public poster is not listed for deletion while its hidden organiser event can be restored';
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
VALUES ('20261339_event_poster_protection.sql', '0a54a03857fed5feda8b182ac80309c4ec13711949895801c2feec37a4641098')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

NOTIFY pgrst, 'reload schema';
