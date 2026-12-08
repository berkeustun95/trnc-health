-- ═══════════════════════════════════════════════════════════════════════════
-- 20261266 — Photo change on a LIVE Keşfet place goes to review (Berke's decision, 2026-12-07)
-- ═══════════════════════════════════════════════════════════════════════════
--
-- APPLY ORDER: 20261264 + THIS file in ONE run (files="20261264_events_photos_security.sql 20261266_place_photo_changes.sql");
-- 20261264 creates the private place-submissions bucket and the places private-photo trigger this file builds on.
-- 20261265_place_photos_admin_insert.sql (place-photos writes admin-only, phase 2 of #710) is applied LATER, after the
-- app that uploads to place-submissions is live. This file does not need 20261265 and works whether or not it has been
-- applied; 20261265 applies cleanly after this one (it touches only storage.objects policies, this file none).
-- The number is higher than 20261265 on purpose: #710's file names stay unchanged.
--
-- ─── WHAT CHANGES, IN PLAIN ENGLISH ────────────────────────────────────────────────────────────────
--   Before: the owner of an ACTIVE place could replace its photos / cover with a direct UPDATE, live, no review.
--   After:  that direct UPDATE is refused for everyone except an admin (and the service role / migrations, which
--           have no session). The owner asks for a change through request_place_photo_change(): the place stays
--           live with its OLD photos, the proposed list waits in public.place_photo_changes, the new files sit in
--           the PRIVATE place-submissions bucket, and an admin approves (the place switches to the new list) or
--           rejects (the place keeps its old photos, the private files are cleaned up).
--
--   1. TABLE public.place_photo_changes  (one pending change per place; RLS on)
--        id, place_id (UNIQUE, cascades with the place), submitted_by (cascades with the account), photos (the
--        FULL proposed list, first = cover), new_paths (the private place-submissions paths of the NEW photos, in
--        order) and new_object_ids (the storage.objects id of each of those files AT REQUEST TIME, same length,
--        CHECKed), created_at.
--        SELECT policy place_photo_changes_select (TO authenticated): the person who asked, or an admin; never a
--          guest, never another customer. No INSERT / UPDATE / DELETE policy exists AND the table grants give
--          authenticated SELECT only and anon nothing: a customer cannot write the table at all, the three RPCs
--          below are the only writers.
--   2. request_place_photo_change(place, keep[], new_paths[]) -> uuid   (SECURITY DEFINER, authenticated only)
--        Who: a signed-in non-guest who is the place's submitter or its claimed provider. Refused: no session,
--        guest, unknown place or not yours (one message for both: no probing), place not 'active', a change
--        already pending for the place. Every kept URL must be EXACTLY one of the place's current photos (no
--        duplicates, no nulls). Every new path must be `<my user id>/<digits>/<digits>.(jpg|jpeg|png|webp)` AND
--        exist in the private place-submissions bucket (no duplicates): nobody can attach someone else's file, a
--        file that was never uploaded, or an arbitrary URL. The SERVER builds the public URL of each new photo
--        from a constant base (the client never chooses a host) and records each file's storage id. The final list
--        has no duplicate (a new path equal to a kept photo is refused), 1..5 photos ('at least one photo': a live
--        place is never blanked through the owner flow; an admin can still do it directly) and differs from the
--        current list.
--   3. approve_place_photo_change(change) -> void   (SECURITY DEFINER, admin only)
--        Refused unless is_admin(). The place must still be active, and for EVERY new path there must be an object
--        in place-photos with that name AND the SAME storage id the file had when the owner asked, and none left in
--        place-submissions ("publish photos first"). So a file the owner deleted, or deleted and re-uploaded under
--        the same path (different bytes, different id) after the admin looked, is never published. Then the place
--        gets the proposed list, its cover = the first photo (NULL when the list is empty), and the row is deleted.
--        ASSUMPTION proven only LIVE: a Storage move (the admin client's move with destinationBucket) is an UPDATE of
--        the storage.objects row, so the id carries over. If the real Storage API ever creates a new row with a new
--        id instead, this check FAILS CLOSED (approve always says 'publish photos first'); nothing is published
--        wrongly, but the first real approve after the OTA is the test, and it must be done before announcing.
--   4. reject_place_photo_change(change) -> text[]   (SECURITY DEFINER, admin only)
--        Refused unless is_admin(). Deletes the request row, leaves the place untouched, and returns the new_paths
--        (read from the column, no URL parsing) still sitting in place-submissions so the admin client can delete them.
--   5. TRIGGER places_guard_photo_lock (BEFORE UPDATE, per row, on places, NO escape hatch, no GUC)
--        A caller with a session who is not an admin cannot change photos or cover_image_url of a row whose
--        status was 'active'. The service role / migrations (no session) and admins pass. Pending and rejected
--        places keep today's behaviour (the submit / resubmit flows edit photos there). It fires only on UPDATE,
--        so the count of INSERT-firing triggers on places (20261207) is unchanged: asserted below.
--
-- ─── WHO CAN READ / WRITE WHAT AFTER THIS FILE ───────────────────────────────────────────────────────
--   place_photo_changes: read = the requester or an admin; write = nobody directly, only the three functions above.
--   places.photos / cover_image_url of an active place: written by an admin (or the service side) only.
--   An owner who is a guest, another customer, or anon can do none of it.
--
-- ─── KNOWN GAP UNTIL 20261265 IS APPLIED (not a regression; closed by 20261265) ──────────────────────
--   Until 20261265 is applied, an owner can still replace the BYTES of a photo that is ALREADY LIVE in place-photos,
--   under their own folder, with no review: the policies place_photos_delete (own folder) + place_photos_upload (any
--   signed-in non-guest) let them delete the object and upload another file at the same path, and the live place keeps
--   showing that path. This file's lock covers the places row, not the files. It existed before this file. 20261265
--   makes place-photos INSERT admin-only and closes it: APPLY 20261265 PROMPTLY AFTER THE OTA that uploads to
--   place-submissions is live (the id check below also stops such a swap from being APPROVED as a NEW photo, but not
--   from touching an already-published one).
--
-- ─── WHAT IS PROVEN WHERE ─────────────────────────────────────────────────────────────────────────────
--   In this file (the VERIFICATION section; aborts the whole file): table shape, RLS, the full policy set, grants
--   on table and columns, constraints, the three functions (DEFINER, pinned path, ACL, code shapes), the trigger
--   (shape, UPDATE only, the places trigger set derived and printed, INSERT-trigger count unchanged).
--   Behaviour as each role: scripts/test-events-photos-security-sql.mjs (PGlite) and, after apply,
--   scripts/test-events-photos-security-live.mjs. The real Storage API move is proven only live.
--
-- Project URL in request_place_photo_change: https://jeihxnwqytnxtytgkzgf.supabase.co (the project's public API URL,
-- not a secret; it is already in the cron migrations, e.g. 20261262_event_reminders_cron.sql). A different project
-- means a different constant: the VERIFICATION section pins it.
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ─── 0. Pre-flight ────────────────────────────────────────────────────────────────────────────────
DO $pre$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261264_events_photos_security.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261264_events_photos_security.sql has not been applied. Nothing applied.';
  END IF;
  IF to_regclass('public.places') IS NULL OR to_regclass('public.profiles') IS NULL
     OR to_regprocedure('public.is_admin()') IS NULL OR to_regprocedure('public.is_anonymous_session()') IS NULL
     OR to_regprocedure('public.places_guard_private_photos()') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: places / profiles / is_admin() / is_anonymous_session() / places_guard_private_photos() missing. Nothing applied.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'place-submissions' AND NOT public) THEN
    RAISE EXCEPTION 'REFUSING: the private place-submissions bucket is missing. Nothing applied.';
  END IF;
  IF (SELECT count(*) FROM pg_attribute WHERE attrelid = 'public.places'::regclass AND attnum > 0 AND NOT attisdropped
        AND attname IN ('id', 'status', 'photos', 'cover_image_url', 'submitted_by', 'provider_id')) IS DISTINCT FROM 6 THEN
    RAISE EXCEPTION 'REFUSING: places lacks one of id / status / photos / cover_image_url / submitted_by / provider_id. Nothing applied.';
  END IF;
  -- the numbers the VERIFICATION section compares against: places triggers other than mine, and how many fire on INSERT
  PERFORM set_config('mig1266.places_triggers',
    (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.places'::regclass AND NOT tgisinternal AND tgname <> 'places_guard_photo_lock')::text, true);
  PERFORM set_config('mig1266.places_insert_triggers',
    (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.places'::regclass AND NOT tgisinternal AND (tgtype & 4) <> 0)::text, true);
END $pre$;

-- ─── 1. The table ─────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.place_photo_changes (
  id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  place_id     uuid        NOT NULL UNIQUE REFERENCES public.places(id) ON DELETE CASCADE,
  submitted_by uuid        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  photos       text[]      NOT NULL CHECK (cardinality(photos) <= 5),
  new_paths      text[]    NOT NULL,
  new_object_ids uuid[]    NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT place_photo_changes_new_lengths_check
    CHECK (cardinality(new_paths) = cardinality(new_object_ids) AND cardinality(new_paths) <= 5)
);
COMMENT ON TABLE public.place_photo_changes IS
  'A pending photo change of an ACTIVE place (one per place). photos = the FULL proposed list, first = cover; new_paths / new_object_ids = the private files of the new photos and their storage ids at request time. Written only by request/approve/reject_place_photo_change (DEFINER); read by the requester or an admin.';

ALTER TABLE public.place_photo_changes ENABLE ROW LEVEL SECURITY;

-- Supabase hands every new table to anon and authenticated by name (default privileges): take it all back, then give
-- authenticated back SELECT only. A write needs a function, never the table.
REVOKE ALL ON public.place_photo_changes FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.place_photo_changes TO authenticated;

-- Who can READ a row: the signed-in non-guest person who asked for it, or an admin. Nobody else, so one customer never
-- sees another customer's pending change. There is deliberately NO insert / update / delete policy.
DROP POLICY IF EXISTS "place_photo_changes_select" ON public.place_photo_changes;
CREATE POLICY "place_photo_changes_select" ON public.place_photo_changes
  FOR SELECT TO authenticated
  USING (NOT (select public.is_anonymous_session())
         AND (submitted_by = (select auth.uid()) OR (select public.is_admin())));

-- ─── 2. The lock: no direct photo edit of a live place (no GUC escape) ───────────────────────────────
CREATE OR REPLACE FUNCTION public.places_guard_photo_lock()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- no session = the service role / a migration: not the owner path this lock is about
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;
  IF OLD.status IS NOT DISTINCT FROM 'active'
     AND (NEW.photos IS DISTINCT FROM OLD.photos OR NEW.cover_image_url IS DISTINCT FROM OLD.cover_image_url)
     AND NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role = 'admin') THEN
    RAISE EXCEPTION 'places: photos of a live place change through review'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION public.places_guard_photo_lock() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS places_guard_photo_lock ON public.places;
CREATE TRIGGER places_guard_photo_lock
  BEFORE UPDATE ON public.places
  FOR EACH ROW EXECUTE FUNCTION public.places_guard_photo_lock();

-- ─── 3. request_place_photo_change ───────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.request_place_photo_change(p_place_id uuid, p_keep text[], p_new_paths text[])
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c_base constant text := 'https://jeihxnwqytnxtytgkzgf.supabase.co/storage/v1/object/public/place-photos/';
  v_uid   uuid := auth.uid();
  v_place public.places%ROWTYPE;
  v_cur   text[];
  v_keep  text[] := coalesce(p_keep, '{}'::text[]);
  v_new   text[] := coalesce(p_new_paths, '{}'::text[]);
  v_final text[];
  v_item  text;
  v_oid   uuid;
  v_oids  uuid[] := '{}'::uuid[];
  v_id    uuid;
BEGIN
  IF v_uid IS NULL OR public.is_anonymous_session() THEN
    RAISE EXCEPTION 'request_place_photo_change: authentication required';
  END IF;

  -- lock the place row so a concurrent admin action and this request cannot interleave
  SELECT * INTO v_place FROM public.places WHERE id = p_place_id FOR UPDATE;
  IF NOT FOUND OR (v_place.submitted_by IS DISTINCT FROM v_uid AND v_place.provider_id IS DISTINCT FROM v_uid) THEN
    RAISE EXCEPTION 'request_place_photo_change: place not found or not yours';
  END IF;
  IF v_place.status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'request_place_photo_change: only a live place goes through photo review';
  END IF;
  IF EXISTS (SELECT 1 FROM public.place_photo_changes WHERE place_id = p_place_id) THEN
    RAISE EXCEPTION 'request_place_photo_change: a photo change is already waiting for review';
  END IF;

  v_cur := coalesce(v_place.photos, '{}'::text[]);

  -- kept photos: exactly the place's current photos, each once
  IF EXISTS (SELECT 1 FROM unnest(v_keep) AS k(u) WHERE k.u IS NULL)
     OR (SELECT count(DISTINCT k.u) FROM unnest(v_keep) AS k(u)) IS DISTINCT FROM cardinality(v_keep) THEN
    RAISE EXCEPTION 'request_place_photo_change: kept photos must be distinct and not empty';
  END IF;
  FOREACH v_item IN ARRAY v_keep LOOP
    IF NOT (v_item = ANY (v_cur)) THEN
      RAISE EXCEPTION 'request_place_photo_change: a kept photo is not a current photo of this place';
    END IF;
  END LOOP;

  -- new photos: my own folder, a real file in the private bucket, each once
  IF EXISTS (SELECT 1 FROM unnest(v_new) AS n(u) WHERE n.u IS NULL)
     OR (SELECT count(DISTINCT n.u) FROM unnest(v_new) AS n(u)) IS DISTINCT FROM cardinality(v_new) THEN
    RAISE EXCEPTION 'request_place_photo_change: new photos must be distinct and not empty';
  END IF;
  FOREACH v_item IN ARRAY v_new LOOP
    IF v_item !~ ('^' || v_uid::text || '/[0-9]+/[0-9]+\.(jpg|jpeg|png|webp)$') THEN
      RAISE EXCEPTION 'request_place_photo_change: a new photo path is not in your upload folder';
    END IF;
    SELECT o.id INTO v_oid FROM storage.objects o WHERE o.bucket_id = 'place-submissions' AND o.name = v_item;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'request_place_photo_change: a new photo was not uploaded';
    END IF;
    v_oids := v_oids || v_oid;
  END LOOP;

  v_final := v_keep || coalesce((SELECT array_agg(c_base || n.u ORDER BY n.i) FROM unnest(v_new) WITH ORDINALITY AS n(u, i)), '{}'::text[]);
  IF (SELECT count(DISTINCT f.u) FROM unnest(v_final) AS f(u)) IS DISTINCT FROM cardinality(v_final) THEN
    RAISE EXCEPTION 'request_place_photo_change: duplicate photo';
  END IF;
  IF cardinality(v_final) < 1 THEN
    RAISE EXCEPTION 'request_place_photo_change: at least one photo';
  END IF;
  IF cardinality(v_final) > 5 THEN
    RAISE EXCEPTION 'request_place_photo_change: at most 5 photos';
  END IF;
  IF v_final IS NOT DISTINCT FROM v_cur THEN
    RAISE EXCEPTION 'request_place_photo_change: nothing changes';
  END IF;

  INSERT INTO public.place_photo_changes (place_id, submitted_by, photos, new_paths, new_object_ids)
  VALUES (p_place_id, v_uid, v_final, v_new, v_oids)
  RETURNING id INTO v_id;
  RETURN v_id;
END
$function$;
REVOKE ALL ON FUNCTION public.request_place_photo_change(uuid, text[], text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_place_photo_change(uuid, text[], text[]) TO authenticated;

-- ─── 4. approve_place_photo_change ───────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.approve_place_photo_change(p_change_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_chg    public.place_photo_changes%ROWTYPE;
  v_status text;
BEGIN
  IF auth.uid() IS NULL OR public.is_anonymous_session() OR NOT public.is_admin() THEN
    RAISE EXCEPTION 'approve_place_photo_change: ADMIN_ONLY';
  END IF;
  SELECT * INTO v_chg FROM public.place_photo_changes WHERE id = p_change_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'approve_place_photo_change: no such change';
  END IF;
  SELECT status INTO v_status FROM public.places WHERE id = v_chg.place_id FOR UPDATE;
  IF v_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'approve_place_photo_change: the place is not live any more, reject the change instead';
  END IF;
  -- the admin client moves each new photo to place-photos first. Every new path must be there as the SAME file the owner
  -- uploaded (same storage id: a move is an UPDATE of the row; deleted, or deleted and re-uploaded = another id = refused),
  -- and none may be left in place-submissions.
  IF EXISTS (
    SELECT 1
      FROM unnest(v_chg.new_paths, v_chg.new_object_ids) AS n(p, obj)
     WHERE NOT EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'place-photos' AND o.name = n.p AND o.id = n.obj)
        OR EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'place-submissions' AND o.name = n.p)
  ) THEN
    RAISE EXCEPTION 'approve_place_photo_change: publish photos first (a new photo is not in place-photos, or is not the file that was uploaded)';
  END IF;
  UPDATE public.places
     SET photos = v_chg.photos, cover_image_url = v_chg.photos[1]
   WHERE id = v_chg.place_id;
  DELETE FROM public.place_photo_changes WHERE id = v_chg.id;
END
$function$;
REVOKE ALL ON FUNCTION public.approve_place_photo_change(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_place_photo_change(uuid) TO authenticated;

-- ─── 5. reject_place_photo_change ────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.reject_place_photo_change(p_change_id uuid)
 RETURNS text[]
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_chg   public.place_photo_changes%ROWTYPE;
  v_paths text[];
BEGIN
  IF auth.uid() IS NULL OR public.is_anonymous_session() OR NOT public.is_admin() THEN
    RAISE EXCEPTION 'reject_place_photo_change: ADMIN_ONLY';
  END IF;
  DELETE FROM public.place_photo_changes WHERE id = p_change_id RETURNING * INTO v_chg;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'reject_place_photo_change: no such change';
  END IF;
  -- the proposed photos that are still private files of the requester: the admin client deletes them
  SELECT coalesce(array_agg(n.p ORDER BY n.i), '{}'::text[]) INTO v_paths
    FROM unnest(v_chg.new_paths) WITH ORDINALITY AS n(p, i)
   WHERE EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'place-submissions' AND o.name = n.p);
  RETURN v_paths;
END
$function$;
REVOKE ALL ON FUNCTION public.reject_place_photo_change(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reject_place_photo_change(uuid) TO authenticated;

-- ─── 6. VERIFICATION — aborts the whole file ──────────────────────────────────────────────────────
-- verification:begin
DO $$
DECLARE
  v_n int; v_s text; v_t text;
BEGIN
  -- table: RLS on, exact columns
  IF (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.place_photo_changes'::regclass) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'RLS is not enabled on place_photo_changes';
  END IF;
  SELECT string_agg(attname || ':' || format_type(atttypid, atttypmod), ', ' ORDER BY attnum) INTO v_s
    FROM pg_attribute WHERE attrelid = 'public.place_photo_changes'::regclass AND attnum > 0 AND NOT attisdropped;
  RAISE NOTICE 'place_photo_changes columns: %', v_s;
  IF v_s IS DISTINCT FROM 'id:uuid, place_id:uuid, submitted_by:uuid, photos:text[], new_paths:text[], new_object_ids:uuid[], created_at:timestamp with time zone' THEN
    RAISE EXCEPTION 'place_photo_changes columns are not the expected 7: %', v_s;
  END IF;
  -- constraints: pk, unique(place_id), two cascading FKs, the 5-photo check; all listed
  SELECT string_agg(conname || ':' || contype::text || ':' || pg_get_constraintdef(oid), ' | ' ORDER BY conname COLLATE "C") INTO v_s
    FROM pg_constraint WHERE conrelid = 'public.place_photo_changes'::regclass;
  RAISE NOTICE 'place_photo_changes constraints: %', v_s;
  IF (SELECT count(*) FROM pg_constraint WHERE conrelid = 'public.place_photo_changes'::regclass AND contype = 'p') IS DISTINCT FROM 1
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.place_photo_changes'::regclass AND contype = 'u'
                     AND pg_get_constraintdef(oid) = 'UNIQUE (place_id)')
     OR (SELECT count(*) FROM pg_constraint WHERE conrelid = 'public.place_photo_changes'::regclass AND contype = 'f' AND confdeltype = 'c') IS DISTINCT FROM 2
     OR (SELECT count(*) FROM pg_constraint WHERE conrelid = 'public.place_photo_changes'::regclass AND contype = 'f') IS DISTINCT FROM 2
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.place_photo_changes'::regclass AND contype = 'c'
                     AND pg_get_constraintdef(oid) LIKE '%cardinality(photos)%<= 5%')
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.place_photo_changes'::regclass AND contype = 'c'
                     AND conname = 'place_photo_changes_new_lengths_check'
                     AND pg_get_constraintdef(oid) LIKE '%cardinality(new_paths) = cardinality(new_object_ids)%') THEN
    RAISE EXCEPTION 'place_photo_changes constraints are not pk + unique(place_id) + 2 cascading FKs + cardinality <= 5 + new_paths/new_object_ids same length: %', v_s;
  END IF;

  -- the FULL policy set of the table: exactly one, SELECT, authenticated, permissive, guest-guarded, owner-or-admin
  SELECT count(*), string_agg(policyname || ':' || cmd || ':' || roles::text || ':' || permissive, ', ' ORDER BY policyname COLLATE "C")
    INTO v_n, v_s FROM pg_policies WHERE schemaname = 'public' AND tablename = 'place_photo_changes';
  RAISE NOTICE 'place_photo_changes policies (%): %', v_n, v_s;
  IF v_n IS DISTINCT FROM 1 OR v_s IS DISTINCT FROM 'place_photo_changes_select:SELECT:{authenticated}:PERMISSIVE' THEN
    RAISE EXCEPTION 'place_photo_changes policy set is not exactly the one SELECT policy: %', v_s;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'place_photo_changes'
                  AND qual LIKE '%is_anonymous_session()%' AND qual LIKE '%submitted_by%' AND qual LIKE '%auth.uid()%' AND qual LIKE '%is_admin()%') THEN
    RAISE EXCEPTION 'place_photo_changes_select is not guest-guarded owner-or-admin';
  END IF;

  -- grants on the table AND its columns: anon nothing; authenticated SELECT only
  IF has_table_privilege('anon', 'public.place_photo_changes', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_any_column_privilege('anon', 'public.place_photo_changes', 'SELECT,INSERT,UPDATE,REFERENCES') THEN
    RAISE EXCEPTION 'anon holds a privilege on place_photo_changes';
  END IF;
  IF has_table_privilege('authenticated', 'public.place_photo_changes', 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_any_column_privilege('authenticated', 'public.place_photo_changes', 'INSERT,UPDATE,REFERENCES') THEN
    RAISE EXCEPTION 'authenticated can write place_photo_changes';
  END IF;
  IF NOT has_table_privilege('authenticated', 'public.place_photo_changes', 'SELECT') THEN
    RAISE EXCEPTION 'authenticated cannot SELECT place_photo_changes (the policy would be unreachable)';
  END IF;
  -- no PUBLIC grantee on the table either (PUBLIC is grantee 0)
  IF EXISTS (SELECT 1 FROM pg_class c, aclexplode(c.relacl) a WHERE c.oid = 'public.place_photo_changes'::regclass AND a.grantee = 0) THEN
    RAISE EXCEPTION 'PUBLIC holds a privilege on place_photo_changes';
  END IF;

  -- functions: DEFINER, pinned search_path, no PUBLIC / anon grantee; the three RPCs EXECUTE for authenticated, the trigger function for nobody
  SELECT count(*) INTO v_n FROM pg_proc p
   WHERE p.oid IN (to_regprocedure('public.request_place_photo_change(uuid,text[],text[])'), to_regprocedure('public.approve_place_photo_change(uuid)'),
                   to_regprocedure('public.reject_place_photo_change(uuid)'), to_regprocedure('public.places_guard_photo_lock()'))
     AND p.prosecdef AND p.proconfig::text ILIKE '%search_path=public, pg_temp%';
  IF v_n IS DISTINCT FROM 4 THEN RAISE EXCEPTION '% of the 4 new functions are DEFINER with a pinned search_path, expected 4', v_n; END IF;
  SELECT string_agg(p.proname || ':' || coalesce(r.rolname, 'PUBLIC'), ', ' ORDER BY p.proname, r.rolname) INTO v_s
    FROM pg_proc p, aclexplode(p.proacl) a LEFT JOIN pg_roles r ON r.oid = a.grantee
   WHERE p.oid IN (to_regprocedure('public.request_place_photo_change(uuid,text[],text[])'), to_regprocedure('public.approve_place_photo_change(uuid)'),
                   to_regprocedure('public.reject_place_photo_change(uuid)'), to_regprocedure('public.places_guard_photo_lock()'))
     AND a.privilege_type = 'EXECUTE';
  RAISE NOTICE 'EXECUTE grantees of the new functions: %', v_s;
  IF v_s ILIKE '%:PUBLIC%' OR v_s ILIKE '%:anon%' THEN RAISE EXCEPTION 'PUBLIC or anon can EXECUTE a new function: %', v_s; END IF;
  IF v_s ILIKE '%places_guard_photo_lock:authenticated%' THEN RAISE EXCEPTION 'authenticated can EXECUTE the trigger function'; END IF;
  IF (SELECT count(*) FROM pg_proc p, aclexplode(p.proacl) a JOIN pg_roles r ON r.oid = a.grantee
       WHERE p.proname IN ('request_place_photo_change', 'approve_place_photo_change', 'reject_place_photo_change')
         AND p.pronamespace = 'public'::regnamespace AND a.privilege_type = 'EXECUTE' AND r.rolname = 'authenticated') IS DISTINCT FROM 3 THEN
    RAISE EXCEPTION 'authenticated cannot EXECUTE all three photo-change RPCs (positive control)';
  END IF;
  -- code shapes (a negative is anchored to a shape, with its positive beside it)
  v_t := pg_get_functiondef(to_regprocedure('public.request_place_photo_change(uuid,text[],text[])'));
  IF v_t NOT LIKE '%https://jeihxnwqytnxtytgkzgf.supabase.co/storage/v1/object/public/place-photos/%'
     OR v_t NOT LIKE '%is_anonymous_session()%' OR v_t NOT LIKE '%FROM storage.objects o WHERE o.bucket_id = ''place-submissions''%'
     OR v_t NOT LIKE '%v_place.submitted_by IS DISTINCT FROM v_uid AND v_place.provider_id IS DISTINCT FROM v_uid%'
     OR v_t NOT LIKE '%v_place.status IS DISTINCT FROM ''active''%' OR v_t NOT LIKE '%FOR UPDATE%'
     OR v_t NOT LIKE '%SELECT o.id INTO v_oid FROM storage.objects o WHERE o.bucket_id = ''place-submissions'' AND o.name = v_item%'
     OR v_t NOT LIKE '%request_place_photo_change: at least one photo%' OR v_t NOT LIKE '%request_place_photo_change: duplicate photo%' THEN
    RAISE EXCEPTION 'request_place_photo_change is missing a guard: base URL, guest, storage existence + id, ownership, status, duplicate or at-least-one';
  END IF;
  IF pg_get_functiondef(to_regprocedure('public.approve_place_photo_change(uuid)')) NOT LIKE '%NOT public.is_admin()%'
     OR pg_get_functiondef(to_regprocedure('public.approve_place_photo_change(uuid)')) NOT LIKE '%o.bucket_id = ''place-photos'' AND o.name = n.p AND o.id = n.obj%'
     OR pg_get_functiondef(to_regprocedure('public.approve_place_photo_change(uuid)')) NOT LIKE '%o.bucket_id = ''place-submissions'' AND o.name = n.p%'
     OR pg_get_functiondef(to_regprocedure('public.reject_place_photo_change(uuid)')) NOT LIKE '%NOT public.is_admin()%'
     OR pg_get_functiondef(to_regprocedure('public.reject_place_photo_change(uuid)')) NOT LIKE '%unnest(v_chg.new_paths)%' THEN
    RAISE EXCEPTION 'approve / reject is missing the admin check, the publish-first + same-id check, or the new_paths read';
  END IF;

  -- the places trigger set: derived, printed; mine exactly once, BEFORE UPDATE only, no INSERT; the others untouched
  SELECT string_agg(t.tgname || ':' || (CASE WHEN t.tgtype & 2 <> 0 THEN 'BEFORE' ELSE 'AFTER' END)
                    || (CASE WHEN t.tgtype & 4 <> 0 THEN ' INSERT' ELSE '' END) || (CASE WHEN t.tgtype & 16 <> 0 THEN ' UPDATE' ELSE '' END)
                    || (CASE WHEN t.tgtype & 8 <> 0 THEN ' DELETE' ELSE '' END), ', ' ORDER BY t.tgname COLLATE "C") INTO v_s
    FROM pg_trigger t WHERE t.tgrelid = 'public.places'::regclass AND NOT t.tgisinternal;
  RAISE NOTICE 'places triggers: %', v_s;
  IF (SELECT count(*) FROM pg_trigger t WHERE t.tgrelid = 'public.places'::regclass AND NOT t.tgisinternal AND t.tgname = 'places_guard_photo_lock'
         AND t.tgenabled = 'O' AND (t.tgtype & 1) <> 0 AND (t.tgtype & 2) <> 0 AND (t.tgtype & 16) <> 0 AND (t.tgtype & 4) = 0 AND (t.tgtype & 8) = 0
         AND pg_get_triggerdef(t.oid) LIKE 'CREATE TRIGGER places_guard_photo_lock BEFORE UPDATE ON public.places FOR EACH ROW EXECUTE FUNCTION %places_guard_photo_lock()') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'places_guard_photo_lock is missing or is not an enabled BEFORE UPDATE row trigger: %', v_s;
  END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.places'::regclass AND NOT tgisinternal AND tgname <> 'places_guard_photo_lock')
       IS DISTINCT FROM current_setting('mig1266.places_triggers')::int THEN
    RAISE EXCEPTION 'the other places triggers changed during this file (was %)', current_setting('mig1266.places_triggers');
  END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.places'::regclass AND NOT tgisinternal AND (tgtype & 4) <> 0)
       IS DISTINCT FROM current_setting('mig1266.places_insert_triggers')::int THEN
    RAISE EXCEPTION 'the INSERT-firing trigger count on places changed (was %): 20261207 counts those', current_setting('mig1266.places_insert_triggers');
  END IF;
  -- the 20261264 private-photo trigger and the existing update guard are still there (positive control for the set above)
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.places'::regclass AND tgname = 'places_guard_private_photos' AND NOT tgisinternal)
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.places'::regclass AND tgname = 'places_guard_update' AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'places_guard_private_photos or places_guard_update went missing';
  END IF;
END $$;
-- verification:end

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
VALUES ('20261266_place_photo_changes.sql', '3f89326dfd1fb539f9d5ac834f032ceb1a1e15e07782ee428e75cf5a37c0fae3')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

NOTIFY pgrst, 'reload schema';

-- ─── Rollback (reference, not run) ───────────────────────────────────────────────────────────────────
--   DROP TRIGGER places_guard_photo_lock ON public.places; DROP FUNCTION public.places_guard_photo_lock();
--   DROP FUNCTION public.request_place_photo_change(uuid, text[], text[]); DROP FUNCTION public.approve_place_photo_change(uuid);
--   DROP FUNCTION public.reject_place_photo_change(uuid); DROP TABLE public.place_photo_changes (pending requests are lost;
--   their files stay in place-submissions); revert verify_schema.
