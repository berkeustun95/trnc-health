-- ═══════════════════════════════════════════════════════════════════════════
-- 20261264 — Events + photos security, phase 1 (organiser ids private, admin-only event creation,
--            pending place photos private, event-images admin-only)
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Five gaps (Berke's decisions, 2026-12-07), one transaction, every assertion inside.
--
-- ─── WHAT CHANGES, IN PLAIN ENGLISH ────────────────────────────────────────────────────────────────
--
-- GAP 1 — who may create an event. Until the organiser "Part 3" ships, ONLY AN ADMIN can create an event
--   through the API. A signed-in customer (or a guest) can no longer insert a draft and move it to pending.
--   Done by a RESTRICTIVE INSERT policy `events_insert_admin_only` (must be admin on top of whatever else
--   allows the insert). service_role (Edge Functions, the Gişe Kıbrıs importer) bypasses RLS and is untouched.
--
-- GAP 2 — an organiser's edit sends an approved event back to review. A non-admin owner who changes anything
--   in an APPROVED event puts it back to `pending` (the public sees the event disappear until an admin approves
--   it again). A non-admin owner may not edit a CANCELLED event at all (the share page still renders cancelled
--   rows, so a cancelled row must not be rewritable by its owner). Admins are never touched by either rule.
--
-- GAP 3 — a non-admin owner can never set or change `source`, `external_id` or `last_seen_at`. They belong to
--   the Gişe Kıbrıs feed (the importer and daily-health read them); an owner who could edit them could hide an
--   event from, or attach it to, the feed.
--
-- GAP 4 — organiser user ids are never public. events.organizer_id was readable by anon and authenticated
--   (table-level SELECT). Same shape as 20261033 (reviews.customer_id): REVOKE the table-level SELECT from
--   anon, authenticated and PUBLIC, then GRANT SELECT on an explicit list of the other 24 columns. A column
--   revoke alone would change nothing (the table-level grant implies every column). The 25 live columns are
--   asserted INSIDE this file, so a column added later cannot silently vanish from, or appear in, the public
--   read. Consequences, written down because they will surprise somebody:
--     • select('*') on events now fails (42501) for the app keys; no client call site uses it for rows. The
--       AdminScreen pending COUNT (`select('*', {count:'exact', head:true})`) must be checked on device.
--     • `.eq('organizer_id', …)` filters and the `profiles(...)` embed (which joins on organizer_id) now fail
--       for the app keys. OrganizerScreen's own-events list moves to my_organizer_events() below and AdminScreen's
--       event detail (organizer contact) to admin_event_organizers() below.
--     • RLS policy quals are NOT column-privilege checked (measured here, as 20261033 did): the owner policy
--       `organizer_id = auth.uid()` keeps working.
--   Admins still need the organiser contact: SECURITY DEFINER `admin_event_organizers(p_ids uuid[])` returns
--   (event_id, organizer_id, full_name, phone) for the given events, and raises ADMIN_ONLY unless is_admin().
--   anon and PUBLIC are revoked by name (a function is born with anon in its ACL on Supabase; 20261033).
--   The organiser's OWN list keeps working through SECURITY DEFINER `my_organizer_events()` (no arguments): the
--   caller's events (organizer_id = auth.uid()), newest first, every status (pending and rejected included, which the
--   public policy hides), WITHOUT the organizer_id column. It refuses a call with no session; a guest gets their own
--   events, which is none. EXECUTE for authenticated only; anon and PUBLIC are revoked by name. (#710 documented that
--   `.eq('organizer_id', uid)` would fail 42501 here but never gave the screen a replacement.)
--   Surfaces swept for organizer_id: views (none depend on events), RPCs (only ev_guard_write, which reads the
--   NEW/OLD record fields, and the new function mention it), search_content, event_public_card (returns none),
--   realtime (events is in no publication).
--
-- GAP 5 — pending photos are never public.
--   • event-images: since only admins create events now, writes are admin-only. The "authenticated upload event
--     images" INSERT and the "organizer delete own event images" DELETE (which had no guest guard) are replaced by
--     event_images_admin_insert / event_images_admin_delete (admin and not a guest). Reading stays public (a
--     public bucket). The bucket keeps its current settings: NO size or mime limit is added, because the Gişe
--     Kıbrıs importer (service_role, scripts/import-gisekibris-events.mjs) mirrors source images with their original
--     content type (gif, avif, image/jpg) and a limit would make those mirrors fail. Writes are admin-only anyway.
--   • place-submissions: NEW PRIVATE bucket (5 MB, jpeg/png/webp) for photos of a Keşfet place that is still
--     pending. The app uploads to `<uid>/<timestamp>/<i>.<ext>` and keeps storing the deterministic place-photos
--     public URL for that path in places.photos / cover_image_url; it 404s until an admin approves the place and
--     the admin client MOVES each object to place-photos at the same path (storage move with destinationBucket).
--     Policies on storage.objects (all TO authenticated, all bucket-scoped, all guest-guarded):
--       INSERT  a signed-in non-guest person, only into their OWN folder (first path segment = their id).
--       SELECT  the owner of the folder, or an admin (signed URLs and the move need SELECT).
--       DELETE  the owner of the folder, or an admin.
--       UPDATE  (place_submissions_admin_move) an admin only, and only to take an object OUT of place-submissions
--               INTO place-photos: USING bucket_id = 'place-submissions', WITH CHECK bucket_id = 'place-photos'.
--               It cannot rename within a bucket or move into any other bucket.
--     No UPDATE for owners: a pending photo is never overwritten in place.
--   • A DEFINER trigger on places (places_guard_private_photos, BEFORE INSERT OR UPDATE) REFUSES a row that is
--     active while any of its photos / cover (parsed from a /storage/v1/object/public/place-photos/<path> URL)
--     still exists in place-submissions: "publish photos first". It runs for an INSERT, a status change to
--     active, and any change of photos / cover_image_url on an active place. So no place goes live with private
--     photos, even from an old admin client; a rejected / pending place is not checked.
--   • photo-quarantine: NEW PRIVATE bucket with NO storage policies (service role only). The quarantine workflow
--     MOVES unreferenced, already-public orphan photos here (reversible, never deleted).
--   • place-photos itself is NOT tightened here: old app builds (runtime 1.4.2 is frozen) keep uploading to it.
--     Phase 2 (20261265) makes its INSERT admin-only once the app that uploads to place-submissions is live.
--
-- ─── WHO CAN READ / WRITE WHAT AFTER THIS FILE ───────────────────────────────────────────────────────
--   events (RLS on, 7 policies):
--     admin manage all events (ALL, admin)                  unchanged — an admin does everything.
--     organizer manage own events (ALL, organizer_id = me)  unchanged — but its INSERT arm is now refused by the
--                                                           restrictive policy, its UPDATE arm by the guard rules.
--     read approved events (SELECT, authenticated)          unchanged — approved rows, never organizer_id.
--     events_insert_admin_only (INSERT, RESTRICTIVE)        NEW — only an admin inserts.
--     no_anon_insert / update / delete_events (RESTRICTIVE) unchanged — guests refused.
--     Column SELECT for anon + authenticated: the 24 non-organiser columns. service_role / owner: everything.
--   storage.objects, per bucket (after this file):
--     event-images:      read public; insert + delete admin only (non-guest).
--     place-photos:      unchanged (read public; insert any signed-in non-guest; delete own folder or admin);
--                        PLUS the admin UPDATE above names it as the move target.
--     place-submissions: private; owner/admin as listed above.
--     photo-quarantine:  private; nobody but service_role.
--
-- ─── WHAT IS PROVEN WHERE ─────────────────────────────────────────────────────────────────────────────
--   In this file (rolled back, no identifiers printed): the events behaviour above as a real customer and a real
--   admin (their ids are read from profiles, never printed), column privileges, the trigger against a real place
--   and a fixture object, the exact policy sets, bucket settings, ACLs. The storage.objects policies are asserted
--   STRUCTURALLY here (names, command, role, bucket scope, guard and uid clauses); their behaviour is proven in
--   scripts/test-events-photos-security-sql.mjs (PGlite) and, after apply, live by
--   scripts/test-events-photos-security-live.mjs. Prod's Storage API move is proven only live.
--
-- Storage policies on storage.objects: 43 → 47 (event-images −2 +2, place-submissions +4; verify_schema 1042 is
-- re-derived in the same commit).
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ─── 0. Pre-flight: the database this file was written against ────────────────────────────────────
DO $pre$
DECLARE v_n int; v_md5 text; v_def text;
BEGIN
  IF to_regclass('public.events') IS NULL OR to_regclass('public.places') IS NULL OR to_regclass('public.profiles') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: events / places / profiles is missing. Nothing applied.';
  END IF;
  IF to_regprocedure('public.is_admin()') IS NULL OR to_regprocedure('public.is_anonymous_session()') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: is_admin() or is_anonymous_session() is missing. Nothing applied.';
  END IF;
  -- The GRANT list in section 3 is exhaustive and hand-written: 24 granted + organizer_id = 25.
  SELECT count(*) INTO v_n FROM pg_attribute
   WHERE attrelid = 'public.events'::regclass AND attnum > 0 AND NOT attisdropped;
  IF v_n IS DISTINCT FROM 25 THEN
    RAISE EXCEPTION 'REFUSING: public.events has % columns, expected 25. The GRANT list in section 3 is stale; a real column would become unreadable (or a new one public). Nothing applied.', v_n;
  END IF;
  -- ev_guard_write: the probed live body (2026-12-07, run 47907971083) or this file's own (a re-run).
  v_def := pg_get_functiondef(to_regprocedure('public.ev_guard_write()'));
  v_md5 := md5(v_def);
  IF v_md5 IS DISTINCT FROM '7174f9e43571794634ff3553f336d18b' AND v_def NOT LIKE '%ev_guard_write v2 (20261264)%' THEN
    RAISE EXCEPTION 'REFUSING: live ev_guard_write body (md5 %) is neither the probed one nor this file''s. Re-derive from the live definition. Nothing applied.', v_md5;
  END IF;
  IF (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.events'::regclass) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'REFUSING: RLS is not enabled on events. Nothing applied.';
  END IF;
  -- Policies on storage.objects that are neither the pair this file drops nor the six it creates: those must all
  -- survive (a re-run drops and recreates, so the total is derived from this, not from the count on entry).
  PERFORM set_config('mig1264.storage_policies',
    (SELECT count(*) FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
      AND policyname NOT IN ('authenticated upload event images', 'organizer delete own event images',
                             'event_images_admin_insert', 'event_images_admin_delete', 'place_submissions_insert',
                             'place_submissions_select', 'place_submissions_delete', 'place_submissions_admin_move'))::text, true);
END $pre$;

-- ─── 1. GAP 1 — only admins insert events ─────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "events_insert_admin_only" ON public.events;
CREATE POLICY "events_insert_admin_only" ON public.events
  AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK ((select public.is_admin()));

-- ─── 2. GAPS 2 + 3 — the owner rules, in the existing write guard ─────────────────────────────────
CREATE OR REPLACE FUNCTION public.ev_guard_write()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE is_admin boolean;
BEGIN
  -- ev_guard_write v2 (20261264)
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT EXISTS(SELECT 1 FROM profiles WHERE id = auth.uid() AND role = 'admin')
    INTO is_admin;
  IF is_admin THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status IS DISTINCT FROM 'draft' THEN
      RAISE EXCEPTION 'events: new rows must be draft';
    END IF;
    IF NEW.rejection_reason IS NOT NULL THEN
      RAISE EXCEPTION 'events: rejection_reason is admin-only';
    END IF;
    IF NEW.source IS DISTINCT FROM 'manual' OR NEW.external_id IS NOT NULL OR NEW.last_seen_at IS NOT NULL THEN
      RAISE EXCEPTION 'events: source, external_id and last_seen_at are admin-only';
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE
  IF NEW.organizer_id IS DISTINCT FROM OLD.organizer_id THEN
    RAISE EXCEPTION 'events: organizer_id is immutable';
  END IF;
  IF NEW.source IS DISTINCT FROM OLD.source
     OR NEW.external_id IS DISTINCT FROM OLD.external_id
     OR NEW.last_seen_at IS DISTINCT FROM OLD.last_seen_at THEN
    RAISE EXCEPTION 'events: source, external_id and last_seen_at are admin-only';
  END IF;
  IF OLD.status = 'cancelled' THEN
    RAISE EXCEPTION 'events: a cancelled event cannot be edited by its organiser';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status
     AND NOT (OLD.status = 'draft' AND NEW.status = 'pending') THEN
    RAISE EXCEPTION 'events: status is admin-only';
  END IF;
  IF NEW.rejection_reason IS DISTINCT FROM OLD.rejection_reason THEN
    RAISE EXCEPTION 'events: rejection_reason is admin-only';
  END IF;

  -- An edit to an approved event sends it back to review (only a real change; updated_at alone is not one).
  IF OLD.status = 'approved' AND NEW.status = 'approved'
     AND (to_jsonb(NEW) - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'updated_at') THEN
    NEW.status := 'pending';
  END IF;

  RETURN NEW;
END
$function$;

-- ─── 3. GAP 4 — organiser ids are never public ────────────────────────────────────────────────────
-- Order matters (20261033): the REVOKE removes the table-level grant that makes a column revoke meaningless,
-- the GRANT then re-opens exactly the 24 columns the app reads. PUBLIC is revoked too (anon and authenticated
-- inherit it, so a grant there would defeat both statements without appearing in either).
REVOKE SELECT ON public.events FROM anon, authenticated, PUBLIC;

GRANT SELECT (
  id, organizer_name, title, description, images, start_date, end_date, location, location_url,
  status, rejection_reason, created_at, category, ticket_url, latitude, longitude, price_from,
  price_text, source, external_id, updated_at, source_image_url, description_i18n, last_seen_at
) ON public.events TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.admin_event_organizers(p_ids uuid[])
 RETURNS TABLE(event_id uuid, organizer_id uuid, full_name text, phone text)
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'ADMIN_ONLY';
  END IF;
  RETURN QUERY
  SELECT e.id, e.organizer_id, p.full_name, p.phone
    FROM events e
    LEFT JOIN profiles p ON p.id = e.organizer_id
   WHERE e.id = ANY (p_ids)
     AND e.organizer_id IS NOT NULL;
END;
$function$;

-- ⚠ BOTH LINES: a new function is born with anon in its ACL by name (ALTER DEFAULT PRIVILEGES), so
--   REVOKE ... FROM PUBLIC removes a grantee that was never there (20261033).
REVOKE ALL ON FUNCTION public.admin_event_organizers(uuid[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_event_organizers(uuid[]) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_event_organizers(uuid[]) TO authenticated;

-- The organiser's own events (the OrganizerScreen list). Types are the live events column types (probe 47907971083).
-- Every column is qualified with the alias e: the OUT parameter names would otherwise shadow them in plpgsql.
CREATE OR REPLACE FUNCTION public.my_organizer_events()
 RETURNS TABLE(id uuid, title text, description text, images text[], start_date timestamptz, end_date timestamptz,
               location text, location_url text, organizer_name text, category text, status text,
               rejection_reason text, created_at timestamptz)
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'my_organizer_events: authentication required';
  END IF;
  RETURN QUERY
  SELECT e.id, e.title, e.description, e.images, e.start_date, e.end_date, e.location, e.location_url,
         e.organizer_name, e.category, e.status, e.rejection_reason, e.created_at
    FROM public.events e
   WHERE e.organizer_id = auth.uid()
   ORDER BY e.created_at DESC;
END;
$function$;
REVOKE ALL ON FUNCTION public.my_organizer_events() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.my_organizer_events() FROM anon;
GRANT EXECUTE ON FUNCTION public.my_organizer_events() TO authenticated;

-- ─── 4. GAP 5 — storage ───────────────────────────────────────────────────────────────────────────
-- 4a. event-images: admin-only writes (bucket limits deliberately untouched).
DROP POLICY IF EXISTS "authenticated upload event images" ON storage.objects;
DROP POLICY IF EXISTS "organizer delete own event images" ON storage.objects;
DROP POLICY IF EXISTS "event_images_admin_insert" ON storage.objects;
DROP POLICY IF EXISTS "event_images_admin_delete" ON storage.objects;

CREATE POLICY "event_images_admin_insert" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'event-images'
              AND NOT (select public.is_anonymous_session())
              AND (select public.is_admin()));
CREATE POLICY "event_images_admin_delete" ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'event-images'
         AND NOT (select public.is_anonymous_session())
         AND (select public.is_admin()));

-- 4b. place-submissions: private, owner-folder writes, admin read / delete / move-out.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('place-submissions', 'place-submissions', false, 5242880, ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

DROP POLICY IF EXISTS "place_submissions_insert" ON storage.objects;
DROP POLICY IF EXISTS "place_submissions_select" ON storage.objects;
DROP POLICY IF EXISTS "place_submissions_delete" ON storage.objects;
DROP POLICY IF EXISTS "place_submissions_admin_move" ON storage.objects;

CREATE POLICY "place_submissions_insert" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'place-submissions'
              AND NOT (select public.is_anonymous_session())
              AND (storage.foldername(name))[1] = (select auth.uid())::text);
CREATE POLICY "place_submissions_select" ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id = 'place-submissions'
         AND NOT (select public.is_anonymous_session())
         AND ((storage.foldername(name))[1] = (select auth.uid())::text OR (select public.is_admin())));
CREATE POLICY "place_submissions_delete" ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'place-submissions'
         AND NOT (select public.is_anonymous_session())
         AND ((storage.foldername(name))[1] = (select auth.uid())::text OR (select public.is_admin())));
CREATE POLICY "place_submissions_admin_move" ON storage.objects
  FOR UPDATE TO authenticated
  USING (bucket_id = 'place-submissions'
         AND NOT (select public.is_anonymous_session())
         AND (select public.is_admin()))
  WITH CHECK (bucket_id = 'place-photos'
              AND NOT (select public.is_anonymous_session())
              AND (select public.is_admin()));

-- 4c. photo-quarantine: private, NO policies (service role only).
INSERT INTO storage.buckets (id, name, public)
VALUES ('photo-quarantine', 'photo-quarantine', false)
ON CONFLICT (id) DO UPDATE SET public = false;

-- 4d. A place cannot be active while a photo of it is still private.
CREATE OR REPLACE FUNCTION public.places_guard_private_photos()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.status IS DISTINCT FROM 'active' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE'
     AND OLD.status IS NOT DISTINCT FROM 'active'
     AND NEW.photos IS NOT DISTINCT FROM OLD.photos
     AND NEW.cover_image_url IS NOT DISTINCT FROM OLD.cover_image_url THEN
    RETURN NEW;
  END IF;
  IF EXISTS (
    SELECT 1
      FROM unnest(coalesce(NEW.photos, '{}'::text[]) || ARRAY[NEW.cover_image_url]) AS u(url)
      CROSS JOIN LATERAL (SELECT substring(u.url from '/storage/v1/object/public/place-photos/([^?#]+)') AS p) x
     WHERE x.p IS NOT NULL
       AND EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'place-submissions' AND o.name = x.p)
  ) THEN
    RAISE EXCEPTION 'places: photos are still private, publish them to place-photos first'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION public.places_guard_private_photos() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS places_guard_private_photos ON public.places;
CREATE TRIGGER places_guard_private_photos
  BEFORE INSERT OR UPDATE ON public.places
  FOR EACH ROW EXECUTE FUNCTION public.places_guard_private_photos();

-- ─── 5. VERIFICATION — aborts the whole file ──────────────────────────────────────────────────────
-- 5a. Catalogs: events policy set, column grants, function ACLs.
DO $$
DECLARE
  v_n int; v_names text; v_bad text; v_n2 int;
BEGIN
  -- events: RLS on and the FULL policy set (permissive-OR: presence of mine proves nothing about theirs).
  SELECT count(*), string_agg(policyname || ':' || cmd || ':' || permissive || ':' || roles::text, ', ' ORDER BY policyname COLLATE "C")
    INTO v_n, v_names FROM pg_policies WHERE schemaname = 'public' AND tablename = 'events';
  RAISE NOTICE 'events policies (%): %', v_n, v_names;
  IF v_n IS DISTINCT FROM 7
     OR v_names IS DISTINCT FROM 'admin manage all events:ALL:PERMISSIVE:{authenticated}, events_insert_admin_only:INSERT:RESTRICTIVE:{authenticated}, no_anon_delete_events:DELETE:RESTRICTIVE:{authenticated}, no_anon_insert_events:INSERT:RESTRICTIVE:{authenticated}, no_anon_update_events:UPDATE:RESTRICTIVE:{authenticated}, organizer manage own events:ALL:PERMISSIVE:{authenticated}, read approved events:SELECT:PERMISSIVE:{authenticated}' THEN
    RAISE EXCEPTION 'events policy set is not the expected 7: %', v_names;
  END IF;
  IF (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.events'::regclass) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'RLS is off on events';
  END IF;

  -- Columns: organizer_id unreadable for both roles, the other 24 readable (derived, printed).
  IF has_column_privilege('anon', 'public.events', 'organizer_id', 'SELECT')
     OR has_column_privilege('authenticated', 'public.events', 'organizer_id', 'SELECT') THEN
    RAISE EXCEPTION 'organizer_id is still SELECTable by anon or authenticated';
  END IF;
  SELECT count(*) INTO v_n FROM pg_attribute a
   WHERE a.attrelid = 'public.events'::regclass AND a.attnum > 0 AND NOT a.attisdropped
     AND has_column_privilege('anon', 'public.events', a.attname, 'SELECT')
     AND has_column_privilege('authenticated', 'public.events', a.attname, 'SELECT');
  SELECT count(*) INTO v_n2 FROM pg_attribute a WHERE a.attrelid = 'public.events'::regclass AND a.attnum > 0 AND NOT a.attisdropped;
  RAISE NOTICE 'events columns readable by both app roles: % of %', v_n, v_n2;
  IF v_n IS DISTINCT FROM 24 OR v_n2 IS DISTINCT FROM 25 THEN
    RAISE EXCEPTION 'events: % readable columns of %, expected 24 of 25', v_n, v_n2;
  END IF;
  IF has_table_privilege('anon', 'public.events', 'SELECT') OR has_table_privilege('authenticated', 'public.events', 'SELECT') THEN
    RAISE EXCEPTION 'a table-level SELECT on events survives for anon or authenticated';
  END IF;

  -- admin_event_organizers: DEFINER, pinned search_path, is_admin-gated, never anon / PUBLIC.
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid = to_regprocedure('public.admin_event_organizers(uuid[])')
                  AND prosecdef AND proconfig::text ILIKE '%search_path=public, pg_temp%') THEN
    RAISE EXCEPTION 'admin_event_organizers is not DEFINER with a pinned search_path';
  END IF;
  IF pg_get_functiondef(to_regprocedure('public.admin_event_organizers(uuid[])')) NOT LIKE '%IF NOT is_admin()%' THEN
    RAISE EXCEPTION 'admin_event_organizers is not gated on is_admin()';
  END IF;
  SELECT string_agg(format('%s is EXECUTE-able by %s', p.proname, COALESCE(r.rolname, 'PUBLIC')), '; ')
    INTO v_bad
    FROM pg_proc p
    LEFT JOIN LATERAL aclexplode(p.proacl) a ON TRUE
    LEFT JOIN pg_roles r ON r.oid = a.grantee
   WHERE p.oid IN (to_regprocedure('public.admin_event_organizers(uuid[])'), to_regprocedure('public.my_organizer_events()'), to_regprocedure('public.places_guard_private_photos()'))
     AND a.privilege_type = 'EXECUTE'
     AND (a.grantee = 0 OR r.rolname = 'anon'
          OR (p.proname = 'places_guard_private_photos' AND r.rolname = 'authenticated'));
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'ABORTING: %', v_bad;
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.admin_event_organizers(uuid[])', 'EXECUTE') THEN
    RAISE EXCEPTION 'CONTROL FAILED: authenticated cannot EXECUTE admin_event_organizers';
  END IF;
  -- my_organizer_events: DEFINER, pinned search_path, session-gated, filtered on the caller, never returns organizer_id, authenticated only.
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid = to_regprocedure('public.my_organizer_events()')
                  AND prosecdef AND proconfig::text ILIKE '%search_path=public, pg_temp%') THEN
    RAISE EXCEPTION 'my_organizer_events is not DEFINER with a pinned search_path';
  END IF;
  IF pg_get_functiondef(to_regprocedure('public.my_organizer_events()')) NOT LIKE '%IF auth.uid() IS NULL THEN%'
     OR pg_get_functiondef(to_regprocedure('public.my_organizer_events()')) NOT LIKE '%WHERE e.organizer_id = auth.uid()%' THEN
    RAISE EXCEPTION 'my_organizer_events is missing the session gate or the caller filter';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p, unnest(p.proargnames) AS a(n) WHERE p.oid = to_regprocedure('public.my_organizer_events()') AND a.n = 'organizer_id') THEN
    RAISE EXCEPTION 'my_organizer_events returns organizer_id';
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.my_organizer_events()', 'EXECUTE') THEN
    RAISE EXCEPTION 'CONTROL FAILED: authenticated cannot EXECUTE my_organizer_events';
  END IF;

  -- Every other function that mentions organizer_id is one this file knows about (printed, derived).
  SELECT string_agg(n.nspname || '.' || p.proname, ', ' ORDER BY n.nspname, p.proname) INTO v_names
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE p.prokind = 'f' AND n.nspname IN ('public', 'private') AND p.prosrc ILIKE '%organizer_id%';
  RAISE NOTICE 'functions mentioning organizer_id: %', coalesce(v_names, '<none>');
  IF v_names IS DISTINCT FROM 'public.admin_event_organizers, public.ev_guard_write, public.my_organizer_events' THEN
    RAISE EXCEPTION 'unexpected function(s) mention organizer_id: %', v_names;
  END IF;
  -- No view depends on events (a view would read organizer_id as its owner and re-expose it).
  SELECT count(*) INTO v_n FROM pg_depend d JOIN pg_rewrite r ON r.oid = d.objid
    JOIN pg_class c ON c.oid = r.ev_class AND c.relkind IN ('v', 'm')
   WHERE d.refobjid = 'public.events'::regclass AND d.classid = 'pg_rewrite'::regclass;
  IF v_n IS DISTINCT FROM 0 THEN RAISE EXCEPTION '% view(s) depend on events', v_n; END IF;
END $$;

-- 5b. Behaviour as a real customer / a real admin / anon / a guest claim. Everything is rolled back by a
--     sentinel exception (ZZ001); no id or count is printed. The ids are read from profiles.
DO $$
DECLARE
  v_admin uuid; v_cust uuid;
  c_cust text; c_admin text; c_guest text;
  e_app uuid; e_cx uuid; e_pend uuid; e_card uuid; e_admin uuid;
  v_st text; v_n int; v_ok boolean;
BEGIN
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' ORDER BY id LIMIT 1;
  SELECT id INTO v_cust FROM public.profiles WHERE role IS DISTINCT FROM 'admin' ORDER BY id LIMIT 1;
  IF v_admin IS NULL OR v_cust IS NULL THEN
    RAISE EXCEPTION 'cannot run the events behaviour checks: need one admin and one non-admin profile';
  END IF;
  c_cust  := json_build_object('sub', v_cust,  'role', 'authenticated')::text;
  c_admin := json_build_object('sub', v_admin, 'role', 'authenticated')::text;
  c_guest := json_build_object('sub', v_cust,  'role', 'authenticated', 'is_anonymous', true)::text;

  BEGIN
    PERFORM set_config('request.jwt.claims', '', true);
    INSERT INTO public.events (organizer_id, organizer_name, title, start_date, status)
      VALUES (v_cust, 'fixture', 'fixture approved', now() + interval '2 days', 'approved') RETURNING id INTO e_app;
    INSERT INTO public.events (organizer_id, organizer_name, title, start_date, status)
      VALUES (v_cust, 'fixture', 'fixture cancelled', now() + interval '2 days', 'cancelled') RETURNING id INTO e_cx;
    INSERT INTO public.events (organizer_id, organizer_name, title, start_date, status)
      VALUES (v_cust, 'fixture', 'fixture pending', now() + interval '2 days', 'pending') RETURNING id INTO e_pend;
    INSERT INTO public.events (organizer_id, organizer_name, title, start_date, status)
      VALUES (v_cust, 'fixture', 'fixture card', now() + interval '2 days', 'approved') RETURNING id INTO e_card;
    INSERT INTO public.events (organizer_id, organizer_name, title, start_date, status)
      VALUES (v_admin, 'fixture', 'fixture admin', now() + interval '2 days', 'approved') RETURNING id INTO e_admin;

    -- GAP 1: a customer cannot insert (draft included), a guest claim cannot, an admin can (control).
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claims', c_cust, true);
    v_ok := false;
    BEGIN
      INSERT INTO public.events (organizer_id, organizer_name, title, start_date, status)
        VALUES (v_cust, 'x', 'x', now() + interval '1 day', 'draft');
    EXCEPTION WHEN insufficient_privilege THEN v_ok := true; END;
    IF NOT v_ok THEN RESET ROLE; RAISE EXCEPTION 'a customer inserted an event'; END IF;
    PERFORM set_config('request.jwt.claims', c_admin, true);
    INSERT INTO public.events (organizer_name, title, start_date, status) VALUES ('x', 'x', now() + interval '1 day', 'draft');
    RESET ROLE;

    -- GAP 2: an owner's edit of an approved event sends it to pending; an admin's edit keeps it approved.
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claims', c_cust, true);
    UPDATE public.events SET title = 'fixture edited' WHERE id = e_app;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    RESET ROLE;
    IF v_n IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'CONTROL FAILED: the owner could not edit its own approved event'; END IF;
    SELECT status INTO v_st FROM public.events WHERE id = e_app;
    IF v_st IS DISTINCT FROM 'pending' THEN RAISE EXCEPTION 'an owner edit left the approved event %', v_st; END IF;
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claims', c_admin, true);
    UPDATE public.events SET title = 'fixture admin edited' WHERE id = e_admin;
    RESET ROLE;
    SELECT status INTO v_st FROM public.events WHERE id = e_admin;
    IF v_st IS DISTINCT FROM 'approved' THEN RAISE EXCEPTION 'an admin edit changed the status to %', v_st; END IF;

    -- GAP 2: an owner may not edit a cancelled event; control: a pending event is editable.
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claims', c_cust, true);
    v_ok := false;
    BEGIN UPDATE public.events SET title = 'fixture cx edited' WHERE id = e_cx;
    EXCEPTION WHEN raise_exception THEN v_ok := true; END;
    IF NOT v_ok THEN RESET ROLE; RAISE EXCEPTION 'an owner edited a cancelled event'; END IF;
    UPDATE public.events SET title = 'fixture pending edited' WHERE id = e_pend;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n IS DISTINCT FROM 1 THEN RESET ROLE; RAISE EXCEPTION 'CONTROL FAILED: the owner could not edit its pending event'; END IF;

    -- GAP 3: source / external_id / last_seen_at are untouchable for the owner.
    v_ok := false;
    BEGIN UPDATE public.events SET source = 'gisekibris' WHERE id = e_pend;
    EXCEPTION WHEN raise_exception THEN v_ok := true; END;
    IF NOT v_ok THEN RESET ROLE; RAISE EXCEPTION 'an owner changed source'; END IF;
    v_ok := false;
    BEGIN UPDATE public.events SET external_id = 'x' WHERE id = e_pend;
    EXCEPTION WHEN raise_exception THEN v_ok := true; END;
    IF NOT v_ok THEN RESET ROLE; RAISE EXCEPTION 'an owner changed external_id'; END IF;
    v_ok := false;
    BEGIN UPDATE public.events SET last_seen_at = now() WHERE id = e_pend;
    EXCEPTION WHEN raise_exception THEN v_ok := true; END;
    IF NOT v_ok THEN RESET ROLE; RAISE EXCEPTION 'an owner changed last_seen_at'; END IF;
    RESET ROLE;

    -- GAP 4: organizer_id is refused to both app roles, public columns still read (control), the
    -- owner policy still evaluates, the public card still answers.
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claims', c_cust, true);
    v_ok := false;
    BEGIN PERFORM count(organizer_id) FROM public.events;
    EXCEPTION WHEN insufficient_privilege THEN v_ok := true; END;
    IF NOT v_ok THEN RESET ROLE; RAISE EXCEPTION 'authenticated read events.organizer_id'; END IF;
    v_ok := false;
    BEGIN PERFORM 1 FROM public.events WHERE organizer_id = v_cust;
    EXCEPTION WHEN insufficient_privilege THEN v_ok := true; END;
    IF NOT v_ok THEN RESET ROLE; RAISE EXCEPTION 'authenticated filtered events on organizer_id'; END IF;
    SELECT count(title) INTO v_n FROM public.events;
    IF v_n < 1 THEN RESET ROLE; RAISE EXCEPTION 'CONTROL FAILED: authenticated cannot read events.title'; END IF;
    PERFORM set_config('request.jwt.claims', c_guest, true);
    v_ok := false;
    BEGIN PERFORM count(organizer_id) FROM public.events;
    EXCEPTION WHEN insufficient_privilege THEN v_ok := true; END;
    IF NOT v_ok THEN RESET ROLE; RAISE EXCEPTION 'a guest read events.organizer_id'; END IF;
    RESET ROLE;
    SET LOCAL ROLE anon;
    PERFORM set_config('request.jwt.claims', '', true);
    v_ok := false;
    BEGIN PERFORM count(organizer_id) FROM public.events;
    EXCEPTION WHEN insufficient_privilege THEN v_ok := true; END;
    IF NOT v_ok THEN RESET ROLE; RAISE EXCEPTION 'anon read events.organizer_id'; END IF;
    PERFORM count(title) FROM public.events;
    SELECT count(*) INTO v_n FROM public.event_public_card(e_card);
    RESET ROLE;
    IF v_n IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'CONTROL FAILED: event_public_card(anon) returned % rows for an approved event', v_n; END IF;

    -- admin_event_organizers: customer refused, anon refused, admin answers (control).
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claims', c_cust, true);
    v_ok := false;
    BEGIN PERFORM * FROM public.admin_event_organizers(ARRAY[e_app]);
    EXCEPTION WHEN raise_exception THEN v_ok := true; END;
    IF NOT v_ok THEN RESET ROLE; RAISE EXCEPTION 'a customer called admin_event_organizers'; END IF;
    PERFORM set_config('request.jwt.claims', c_guest, true);
    v_ok := false;
    BEGIN PERFORM * FROM public.admin_event_organizers(ARRAY[e_app]);
    EXCEPTION WHEN raise_exception THEN v_ok := true; END;
    IF NOT v_ok THEN RESET ROLE; RAISE EXCEPTION 'a guest called admin_event_organizers'; END IF;
    PERFORM set_config('request.jwt.claims', c_admin, true);
    SELECT count(*) INTO v_n FROM public.admin_event_organizers(ARRAY[e_app, e_pend]) WHERE organizer_id = v_cust;
    RESET ROLE;
    IF v_n IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'CONTROL FAILED: admin_event_organizers returned % of 2 organiser rows', v_n; END IF;
    SET LOCAL ROLE anon;
    PERFORM set_config('request.jwt.claims', '', true);
    v_ok := false;
    BEGIN PERFORM * FROM public.admin_event_organizers(ARRAY[e_app]);
    EXCEPTION WHEN insufficient_privilege THEN v_ok := true; END;
    RESET ROLE;
    IF NOT v_ok THEN RAISE EXCEPTION 'anon called admin_event_organizers'; END IF;

    -- my_organizer_events: the owner reads own events incl. pending / cancelled (control), another person reads none of them, anon refused.
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claims', c_cust, true);
    SELECT count(*) INTO v_n FROM public.my_organizer_events() WHERE id IN (e_app, e_cx, e_pend, e_card);
    IF v_n IS DISTINCT FROM 4 THEN RESET ROLE; RAISE EXCEPTION 'CONTROL FAILED: my_organizer_events returned % of 4 own events', v_n; END IF;
    SELECT count(*) INTO v_n FROM public.my_organizer_events() WHERE id = e_admin;
    IF v_n IS DISTINCT FROM 0 THEN RESET ROLE; RAISE EXCEPTION 'my_organizer_events returned another person''s event'; END IF;
    PERFORM set_config('request.jwt.claims', c_admin, true);
    SELECT count(*) INTO v_n FROM public.my_organizer_events() WHERE id IN (e_app, e_cx, e_pend, e_card);
    IF v_n IS DISTINCT FROM 0 THEN RESET ROLE; RAISE EXCEPTION 'my_organizer_events returned the customer''s events to someone else'; END IF;
    SELECT count(*) INTO v_n FROM public.my_organizer_events() WHERE id = e_admin;
    IF v_n IS DISTINCT FROM 1 THEN RESET ROLE; RAISE EXCEPTION 'CONTROL FAILED: my_organizer_events did not return the admin''s own event'; END IF;
    RESET ROLE;
    SET LOCAL ROLE anon;
    PERFORM set_config('request.jwt.claims', '', true);
    v_ok := false;
    BEGIN PERFORM * FROM public.my_organizer_events();
    EXCEPTION WHEN insufficient_privilege THEN v_ok := true; END;
    RESET ROLE;
    IF NOT v_ok THEN RAISE EXCEPTION 'anon called my_organizer_events'; END IF;

    RAISE EXCEPTION 'rollback the events fixtures' USING ERRCODE = 'ZZ001';
  EXCEPTION WHEN SQLSTATE 'ZZ001' THEN
    RESET ROLE;
  END;
  RAISE NOTICE 'events behaviour: all cases held (rolled back)';
END $$;

-- 5c. The places trigger, against a real place and a fixture object in place-submissions (rolled back).
DO $$
DECLARE
  v_place uuid; v_path text; v_url text; v_ok boolean;
BEGIN
  SELECT id INTO v_place FROM public.places WHERE status = 'active' ORDER BY id LIMIT 1;
  IF v_place IS NULL THEN
    RAISE NOTICE 'places trigger behaviour: no active place in this database, covered by the PGlite script only';
    RETURN;
  END IF;
  v_path := gen_random_uuid()::text || '/1700000000000/0.jpg';
  v_url  := 'https://fixture.invalid/storage/v1/object/public/place-photos/' || v_path;
  BEGIN
    PERFORM set_config('request.jwt.claims', '', true);
    INSERT INTO storage.objects (bucket_id, name) VALUES ('place-submissions', v_path);

    v_ok := false;
    BEGIN UPDATE public.places SET photos = ARRAY[v_url] WHERE id = v_place;
    EXCEPTION WHEN check_violation THEN v_ok := true; END;
    IF NOT v_ok THEN RAISE EXCEPTION 'an active place took a photo that is still private'; END IF;
    v_ok := false;
    BEGIN UPDATE public.places SET cover_image_url = v_url WHERE id = v_place;
    EXCEPTION WHEN check_violation THEN v_ok := true; END;
    IF NOT v_ok THEN RAISE EXCEPTION 'an active place took a cover that is still private'; END IF;

    -- control: a path that is not in place-submissions is fine
    UPDATE public.places SET photos = ARRAY[replace(v_url, v_path, v_path || '.other')] WHERE id = v_place;
    -- control: once the object is in place-photos (the move), the same URL is fine
    UPDATE storage.objects SET bucket_id = 'place-photos' WHERE bucket_id = 'place-submissions' AND name = v_path;
    UPDATE public.places SET photos = ARRAY[v_url] WHERE id = v_place;

    RAISE EXCEPTION 'rollback the places fixtures' USING ERRCODE = 'ZZ001';
  EXCEPTION WHEN SQLSTATE 'ZZ001' THEN
    NULL;
  END;
  RAISE NOTICE 'places trigger behaviour: refused while private, allowed after the move (rolled back)';
END $$;

-- 5d. Storage: buckets, the FULL policy set per bucket (names printed), every permissive policy bucket-scoped.
DO $$
DECLARE
  v_n int; v_names text; v_bad text;
BEGIN
  -- buckets
  IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'event-images' AND public AND file_size_limit IS NULL
                  AND allowed_mime_types IS NULL) THEN
    RAISE EXCEPTION 'event-images is not public with its original no-limit settings';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'place-submissions' AND NOT public AND file_size_limit = 5242880
                  AND allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp']) THEN
    RAISE EXCEPTION 'place-submissions is not PRIVATE / 5 MB / jpeg-png-webp';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'photo-quarantine' AND NOT public) THEN
    RAISE EXCEPTION 'photo-quarantine is not PRIVATE';
  END IF;

  -- every policy that reaches one of the four buckets, with its name, command, role
  SELECT count(*), string_agg(policyname || ':' || cmd || ':' || roles::text, ', ' ORDER BY policyname COLLATE "C")
    INTO v_n, v_names FROM pg_policies
   WHERE schemaname = 'storage' AND tablename = 'objects'
     AND (coalesce(qual, '') || coalesce(with_check, '')) ~ 'event-images|place-photos|place-submissions|photo-quarantine';
  RAISE NOTICE 'storage policies reaching the four buckets (%): %', v_n, v_names;
  IF v_names IS DISTINCT FROM
     'event_images_admin_delete:DELETE:{authenticated}, event_images_admin_insert:INSERT:{authenticated}, place_photos_delete:DELETE:{authenticated}, place_photos_public:SELECT:{public}, place_photos_upload:INSERT:{authenticated}, place_submissions_admin_move:UPDATE:{authenticated}, place_submissions_delete:DELETE:{authenticated}, place_submissions_insert:INSERT:{authenticated}, place_submissions_select:SELECT:{authenticated}, public read event images:SELECT:{public}' THEN
    RAISE EXCEPTION 'storage policies reaching the four buckets are not the expected 10: %', v_names;
  END IF;
  -- nothing at all reaches photo-quarantine
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
              AND (coalesce(qual, '') || coalesce(with_check, '')) LIKE '%photo-quarantine%') THEN
    RAISE EXCEPTION 'a storage policy reaches photo-quarantine';
  END IF;
  -- the dropped pair is gone
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
              AND policyname IN ('authenticated upload event images', 'organizer delete own event images')) THEN
    RAISE EXCEPTION 'an old event-images policy survives';
  END IF;
  -- no permissive policy on storage.objects is bucket-unscoped (it would apply to every bucket)
  SELECT string_agg(policyname, ', ') INTO v_bad FROM pg_policies
   WHERE schemaname = 'storage' AND tablename = 'objects' AND permissive = 'PERMISSIVE'
     AND (coalesce(qual, '') || coalesce(with_check, '')) NOT LIKE '%bucket_id%';
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'bucket-unscoped permissive storage policy: %', v_bad; END IF;
  -- the new policies: guest-guarded, and the right clause
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
              AND (policyname LIKE 'place_submissions_%' OR policyname LIKE 'event_images_admin_%')
              AND (coalesce(qual, '') || coalesce(with_check, '')) NOT LIKE '%is_anonymous_session()%') THEN
    RAISE EXCEPTION 'a new storage policy is not guest-guarded';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
              AND policyname IN ('event_images_admin_insert', 'event_images_admin_delete', 'place_submissions_admin_move')
              AND (coalesce(qual, '') || coalesce(with_check, '')) NOT LIKE '%is_admin()%') THEN
    RAISE EXCEPTION 'an admin-only storage policy does not name is_admin()';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
              AND policyname IN ('place_submissions_insert', 'place_submissions_select', 'place_submissions_delete')
              AND (coalesce(qual, '') || coalesce(with_check, '')) NOT LIKE '%foldername(name))[1]%auth.uid()%') THEN
    RAISE EXCEPTION 'an owner-folder storage policy does not pin the folder to auth.uid()';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
                  AND policyname = 'place_submissions_admin_move' AND qual LIKE '%place-submissions%'
                  AND with_check LIKE '%place-photos%' AND with_check NOT LIKE '%place-submissions%') THEN
    RAISE EXCEPTION 'place_submissions_admin_move is not "out of place-submissions, into place-photos"';
  END IF;
  -- every other policy survived, and the six new ones are the only additions (the dropped pair is gone)
  SELECT count(*) INTO v_n FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects';
  IF v_n IS DISTINCT FROM current_setting('mig1264.storage_policies')::int + 6 THEN
    RAISE EXCEPTION 'storage.objects has % policies, expected % others + 6 new', v_n, current_setting('mig1264.storage_policies');
  END IF;

  -- the places trigger exists once, BEFORE INSERT OR UPDATE, and is DEFINER with a pinned path
  IF NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'public.places'::regclass AND t.tgname = 'places_guard_private_photos'
                  AND NOT t.tgisinternal AND pg_get_triggerdef(t.oid) LIKE 'CREATE TRIGGER places_guard_private_photos BEFORE INSERT OR UPDATE ON public.places%') THEN
    RAISE EXCEPTION 'places_guard_private_photos trigger is missing or has the wrong shape';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid = to_regprocedure('public.places_guard_private_photos()')
                  AND prosecdef AND proconfig::text ILIKE '%search_path=public, pg_temp%') THEN
    RAISE EXCEPTION 'places_guard_private_photos is not DEFINER with a pinned search_path';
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
VALUES ('20261264_events_photos_security.sql', '8e9d90e98c92ce566f4ae718c53eca67171a707b279c8ea80aa47d8431f46892')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

NOTIFY pgrst, 'reload schema';

-- ─── Rollback (reference, not run) ───────────────────────────────────────────────────────────────────
--   events: DROP POLICY events_insert_admin_only; restore ev_guard_write from the probed body (md5 7174f9e4…);
--   GRANT SELECT ON public.events TO anon, authenticated; DROP FUNCTION admin_event_organizers(uuid[]); DROP FUNCTION my_organizer_events().
--   storage: DROP the new policies; recreate "authenticated upload event images" (INSERT, foldername[2] = uid, non-guest)
--   and "organizer delete own event images" (DELETE, foldername[2] = uid); (event-images limits were never changed);
--   empty place-submissions / photo-quarantine through the Storage API, then DELETE their storage.buckets rows;
--   DROP TRIGGER places_guard_private_photos; DROP FUNCTION places_guard_private_photos(); revert verify_schema.
