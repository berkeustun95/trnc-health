-- ═══════════════════════════════════════════════════════════════════════════
-- 20261268 — UNDO of 20261264 (events + photos security, phase 1) and 20261266 (photo change on a live place)
-- ═══════════════════════════════════════════════════════════════════════════
-- ledger:undo-of 20261264_events_photos_security.sql 20261266_place_photo_changes.sql
--
-- ⚠ THIS FILE IS NOT PART OF A NORMAL RELEASE. It is written, dry-run and kept so that rolling #713's database half back is ONE
--   approval instead of an improvised night. Apply it only on Berke's explicit go, and only if 20261264 (and maybe 20261266) are
--   live and must come OUT again. If they are not applied, there is nothing to undo and this file refuses.
--
-- WHEN TO USE IT
--   • 20261264 + 20261266 are applied and something they changed breaks the app, and the fix is not quick.
--   • Reachable states: 20261264 + 20261266 both applied (the planned release), or 20261264 only (a release run stops at the first
--     failure, so 20261266 may never have run). Both are handled; every DROP is IF EXISTS.
-- WHEN NOT TO USE IT
--   • 20261265 (phase 2: place-photos writes admin-only) is recorded in the ledger. 20261265 depends on 20261264 (the private
--     place-submissions bucket and the admin move policy); undoing underneath it is a different job. This file REFUSES then.
--   • Nothing from 20261264 is applied. This file REFUSES then too (20261264 not in the ledger).
--
-- WHAT IT RESTORES (the state read from production on 7 Dec 2026 by probe run 47907971083, before 20261264 ran)
--   events        the write guard function ev_guard_write goes back to the probed body (md5 7174f9e43571794634ff3553f336d18b).
--                 The restrictive policy events_insert_admin_only is dropped: the 6 original policies are all that is left (asserted
--                 by count and by name). The table-level SELECT on events comes back for anon and authenticated, and the 24
--                 column-level SELECT grants 20261264 added are revoked (a table grant does not clear them): organizer_id is readable
--                 again by the app keys, exactly as before. admin_event_organizers(uuid[]) is dropped.
--                 The pre-flight accepts only 20261264's exact ev_guard_write (md5 d6d3cb25c4c0cc4d62892d1260ba5641, computed in the PGlite harness)
--                 or the 7 Dec body; any other body REFUSES.
--   storage       event_images_admin_insert / event_images_admin_delete and the four place_submissions_* policies are dropped;
--                 "authenticated upload event images" and "organizer delete own event images" are recreated as they were. The policy
--                 count on storage.objects returns to what it was before 20261264 (derived and printed, not remembered).
--   places        the triggers and functions places_guard_private_photos (20261264) and places_guard_photo_lock (20261266) are dropped.
--   photo changes the table place_photo_changes and the three functions request_ / approve_ / reject_place_photo_change are dropped.
--   ledger        the rows for 20261264 and 20261266 are DELETED, in the same transaction, before this file's own row is written.
--                 Consequences, on purpose: (1) supabase-migrate no longer refuses 20261264 / 20261266 as "already recorded", so both can
--                 be applied again afterwards (their own stamps re-insert their rows); (2) 20261265's pre-check (a ledger row for
--                 20261264 plus the private bucket) REFUSES until 20261264 is applied again. This file's own row stays; a second undo
--                 would be a new file.
--
-- WHAT IS NOT TOUCHED (a migration cannot, and must not, delete Storage objects)
--   The buckets place-submissions and photo-quarantine STAY, private, with their settings. Their objects stay too. With the
--   place_submissions_* policies gone nobody but the service role can read or delete what is in place-submissions.
--
-- WHAT IS LOST OR REOPENS (read before saying go)
--   • Pending photo-change requests (rows of place_photo_changes) are LOST with the table. The new files of those requests stay
--     in the private place-submissions folder, unused. The place itself keeps its old, live photos.
--   • Files already uploaded to place-submissions stay there unused.
--   • A place submitted from an app build that uploads to place-submissions (the #713 Preview / OTA) during the window points at
--     place-photos URLs whose objects sit in the PRIVATE bucket: those photos 404 until someone moves the objects to place-photos
--     by hand (admin move, same path). The trigger that refused such a place going live is gone with this file.
--   • The gaps 20261264 closed reopen: organiser user ids are readable by the app keys again; a signed-in non-admin (guests
--     excluded by the existing no_anon_* policies) can create events again; a non-admin can upload to and delete from event-images;
--     an owner's edit of an approved event no longer sends it back to review, an owner may edit a cancelled event, and an owner may
--     set source / external_id / last_seen_at again.
--   • The #713 app code (admin tab, organiser-id reads through admin_event_organizers, photo-change RPCs) calls objects this file
--     removes: if the OTA carrying it is live, that code fails until it is rolled back too. Undo the OTA first or together.
--
-- BASELINE HONESTY (what "restored" can and cannot mean)
--   The 7 Dec probe recorded the events policies, the events column list, the ev_guard_write body and the storage policies of
--   event-images / place-photos. It did NOT record: the events table ACL and column ACLs, whether PUBLIC held a grant on events,
--   the other triggers on places, the bucket rows, or function ACLs. This file restores the events SELECT grant for anon and
--   authenticated only (what 20261264 revoked). It does NOT grant PUBLIC: if production's events table had a PUBLIC SELECT grant
--   before 20261264, that one entry is not restored (anon / authenticated still read through their own grants). The PGlite test
--   proves "equal to the state the harness built", not "equal to live"; a read-only catalog probe of those items (not yet written
--   into the repo, never run) would close the gap.
--
-- HOW TO RUN IT
--   Dry:    gh workflow run supabase-migrate -f file=20261268_undo_events_photos_security.sql      (then: gh run watch)
--   Apply:  the same with -f apply=true, ONLY after Berke's go (it waits for his production-db approval).
--   Afterwards QUERY 1 of supabase/verify_schema.sql must be green: its 20261264 / 20261266 rows are not required while the ledger
--   records this file and not them, and the row '20261268 undone state' asserts the end state above. To go forward again:
--   -f files="20261264_events_photos_security.sql 20261266_place_photo_changes.sql" (one run, name order).
--
-- WHO CAN READ / WRITE WHAT AFTER THIS FILE: exactly as on 7 Dec 2026. events: anon and authenticated read every column of the
--   rows the SELECT policies allow; the 6 original policies decide writes (admin all; owner own rows; guests refused by the
--   no_anon_* restrictive policies). storage event-images: public read; any signed-in non-guest uploads under events/<their id>/...;
--   delete own folder (no guest guard, as before). place-photos: unchanged by this file.
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ─── 0. Pre-flight ────────────────────────────────────────────────────────────────────────────────
DO $pre$
DECLARE v_def text; v_md5 text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261264_events_photos_security.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261264_events_photos_security.sql is not recorded in the ledger, there is nothing to undo. Nothing applied.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261265_place_photos_admin_insert.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261265_place_photos_admin_insert.sql is recorded; it depends on 20261264, undoing underneath it is a different job. Nothing applied.';
  END IF;
  IF to_regclass('public.events') IS NULL OR to_regclass('public.places') IS NULL
     OR to_regprocedure('public.ev_guard_write()') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: events / places / ev_guard_write() is missing. Nothing applied.';
  END IF;
  -- ev_guard_write must be EXACTLY 20261264's body (md5 of pg_get_functiondef) or already the probed 7 Dec body; anything else is a body this file has never seen.
  v_def := pg_get_functiondef(to_regprocedure('public.ev_guard_write()'));
  v_md5 := md5(v_def);
  IF v_md5 IS DISTINCT FROM '7174f9e43571794634ff3553f336d18b' AND v_md5 IS DISTINCT FROM 'd6d3cb25c4c0cc4d62892d1260ba5641' THEN
    RAISE EXCEPTION 'REFUSING: live ev_guard_write body (md5 %) is neither the 7 Dec one nor 20261264''s. Nothing applied.', v_md5;
  END IF;
  -- the numbers the VERIFICATION section compares against (derived now, not remembered)
  PERFORM set_config('mig1268.storage_others',
    (SELECT count(*) FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
      AND policyname NOT IN ('authenticated upload event images', 'organizer delete own event images',
                             'event_images_admin_insert', 'event_images_admin_delete', 'place_submissions_insert',
                             'place_submissions_select', 'place_submissions_delete', 'place_submissions_admin_move'))::text, true);
  PERFORM set_config('mig1268.places_others',
    (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.places'::regclass AND NOT tgisinternal
      AND tgname NOT IN ('places_guard_private_photos', 'places_guard_photo_lock'))::text, true);
END $pre$;

-- ─── 1. events: only the restrictive insert policy was added; the other six stay ─────────────────
DROP POLICY IF EXISTS "events_insert_admin_only" ON public.events;

-- ─── 2. ev_guard_write back to the probed 7 Dec body, VERBATIM (scripts/fixtures/events-photos-live-defs.json) ──
CREATE OR REPLACE FUNCTION public.ev_guard_write()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE is_admin boolean;
BEGIN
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
    RETURN NEW;
  END IF;

  -- UPDATE
  IF NEW.organizer_id IS DISTINCT FROM OLD.organizer_id THEN
    RAISE EXCEPTION 'events: organizer_id is immutable';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status
     AND NOT (OLD.status = 'draft' AND NEW.status = 'pending') THEN
    RAISE EXCEPTION 'events: status is admin-only';
  END IF;
  IF NEW.rejection_reason IS DISTINCT FROM OLD.rejection_reason THEN
    RAISE EXCEPTION 'events: rejection_reason is admin-only';
  END IF;

  RETURN NEW;
END
$function$;

-- ─── 3. organiser ids readable again (the reverse of 20261264 section 3) ──────────────────────────
-- A table-level GRANT does not clear column-level grants: revoke every column grant of the two app roles first (derived over the
-- live columns, so a column added after 20261264 is covered), then give the table-level SELECT back.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT attname FROM pg_attribute WHERE attrelid = 'public.events'::regclass AND attnum > 0 AND NOT attisdropped LOOP
    EXECUTE format('REVOKE SELECT (%I) ON public.events FROM anon, authenticated', r.attname);
  END LOOP;
END $$;
GRANT SELECT ON public.events TO anon, authenticated;

DROP FUNCTION IF EXISTS public.admin_event_organizers(uuid[]);

-- ─── 4. places: both guards out (triggers first, then their functions) ────────────────────────────
DROP TRIGGER IF EXISTS places_guard_photo_lock ON public.places;
DROP TRIGGER IF EXISTS places_guard_private_photos ON public.places;
DROP FUNCTION IF EXISTS public.places_guard_photo_lock();
DROP FUNCTION IF EXISTS public.places_guard_private_photos();

-- ─── 5. the photo-change table and its three functions ────────────────────────────────────────────
DROP FUNCTION IF EXISTS public.request_place_photo_change(uuid, text[], text[]);
DROP FUNCTION IF EXISTS public.approve_place_photo_change(uuid);
DROP FUNCTION IF EXISTS public.reject_place_photo_change(uuid);
DROP TABLE IF EXISTS public.place_photo_changes;

-- ─── 6. storage.objects policies (buckets and objects are NOT touched) ────────────────────────────
DROP POLICY IF EXISTS "event_images_admin_insert" ON storage.objects;
DROP POLICY IF EXISTS "event_images_admin_delete" ON storage.objects;
DROP POLICY IF EXISTS "place_submissions_insert" ON storage.objects;
DROP POLICY IF EXISTS "place_submissions_select" ON storage.objects;
DROP POLICY IF EXISTS "place_submissions_delete" ON storage.objects;
DROP POLICY IF EXISTS "place_submissions_admin_move" ON storage.objects;
DROP POLICY IF EXISTS "authenticated upload event images" ON storage.objects;
DROP POLICY IF EXISTS "organizer delete own event images" ON storage.objects;

-- As captured on 7 Dec (probe run 47907971083): a signed-in non-guest inserts under events/<their id>/..., (foldername[2] = their id);
-- the delete policy has no guest guard (the known defect 20261264 closed and this file reopens).
CREATE POLICY "authenticated upload event images" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'event-images'
              AND (storage.foldername(name))[2] = (select auth.uid())::text
              AND NOT (select is_anonymous_session()));
CREATE POLICY "organizer delete own event images" ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'event-images'
         AND (storage.foldername(name))[2] = (auth.uid())::text);

-- ─── 7. the ledger: forget 20261264 and 20261266 (this file's own row is the stamp below) ─────────
DELETE FROM public.schema_migrations_applied
 WHERE filename IN ('20261264_events_photos_security.sql', '20261266_place_photo_changes.sql');

-- ─── 8. VERIFICATION — aborts the whole file ──────────────────────────────────────────────────────
DO $$
DECLARE
  v_n int; v_names text; v_bad text;
BEGIN
  -- ledger: both rows gone, 20261265 still absent
  IF EXISTS (SELECT 1 FROM public.schema_migrations_applied
              WHERE filename IN ('20261264_events_photos_security.sql', '20261266_place_photo_changes.sql', '20261265_place_photos_admin_insert.sql')) THEN
    RAISE EXCEPTION 'a ledger row of 20261264 / 20261265 / 20261266 is still recorded';
  END IF;

  -- events: RLS on and the FULL policy set = the six of 7 Dec
  SELECT count(*), string_agg(policyname || ':' || cmd || ':' || permissive || ':' || roles::text, ', ' ORDER BY policyname COLLATE "C")
    INTO v_n, v_names FROM pg_policies WHERE schemaname = 'public' AND tablename = 'events';
  RAISE NOTICE 'events policies (%): %', v_n, v_names;
  IF v_n IS DISTINCT FROM 6
     OR v_names IS DISTINCT FROM 'admin manage all events:ALL:PERMISSIVE:{authenticated}, no_anon_delete_events:DELETE:RESTRICTIVE:{authenticated}, no_anon_insert_events:INSERT:RESTRICTIVE:{authenticated}, no_anon_update_events:UPDATE:RESTRICTIVE:{authenticated}, organizer manage own events:ALL:PERMISSIVE:{authenticated}, read approved events:SELECT:PERMISSIVE:{authenticated}' THEN
    RAISE EXCEPTION 'events policy set is not the expected 6 of 7 Dec: %', v_names;
  END IF;
  IF (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.events'::regclass) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'RLS is off on events';
  END IF;

  -- events grants: table-level SELECT back for both roles, no column-level SELECT entry left for them (positive control: organizer_id reads)
  IF NOT has_table_privilege('anon', 'public.events', 'SELECT') OR NOT has_table_privilege('authenticated', 'public.events', 'SELECT') THEN
    RAISE EXCEPTION 'events table-level SELECT is not back for anon and authenticated';
  END IF;
  IF NOT has_column_privilege('anon', 'public.events', 'organizer_id', 'SELECT')
     OR NOT has_column_privilege('authenticated', 'public.events', 'organizer_id', 'SELECT') THEN
    RAISE EXCEPTION 'CONTROL FAILED: organizer_id is not readable by anon / authenticated again';
  END IF;
  SELECT count(*) INTO v_n FROM pg_attribute a CROSS JOIN LATERAL aclexplode(a.attacl) x
   WHERE a.attrelid = 'public.events'::regclass AND a.attacl IS NOT NULL AND x.privilege_type = 'SELECT'
     AND x.grantee IN ('anon'::regrole, 'authenticated'::regrole);
  RAISE NOTICE 'events column-level SELECT entries left for anon / authenticated: %', v_n;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION '% column-level SELECT grant(s) on events survive for anon / authenticated', v_n;
  END IF;

  -- ev_guard_write: the 7 Dec body exactly
  IF md5(pg_get_functiondef(to_regprocedure('public.ev_guard_write()'))) IS DISTINCT FROM '7174f9e43571794634ff3553f336d18b'
     OR pg_get_functiondef(to_regprocedure('public.ev_guard_write()')) LIKE '%ev_guard_write v2 (20261264)%' THEN
    RAISE EXCEPTION 'ev_guard_write is not the 7 Dec body (md5 %)', md5(pg_get_functiondef(to_regprocedure('public.ev_guard_write()')));
  END IF;

  -- every object of 20261264 / 20261266 is gone
  IF to_regclass('public.place_photo_changes') IS NOT NULL
     OR to_regprocedure('public.admin_event_organizers(uuid[])') IS NOT NULL
     OR to_regprocedure('public.places_guard_private_photos()') IS NOT NULL
     OR to_regprocedure('public.places_guard_photo_lock()') IS NOT NULL
     OR to_regprocedure('public.request_place_photo_change(uuid,text[],text[])') IS NOT NULL
     OR to_regprocedure('public.approve_place_photo_change(uuid)') IS NOT NULL
     OR to_regprocedure('public.reject_place_photo_change(uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'a table or function of 20261264 / 20261266 survives';
  END IF;

  -- places triggers: both mine gone, every other one untouched, the existing update guard still there (positive control)
  SELECT string_agg(tgname, ', ' ORDER BY tgname COLLATE "C") INTO v_names
    FROM pg_trigger WHERE tgrelid = 'public.places'::regclass AND NOT tgisinternal;
  RAISE NOTICE 'places triggers: %', v_names;
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.places'::regclass AND tgname IN ('places_guard_private_photos', 'places_guard_photo_lock')) THEN
    RAISE EXCEPTION 'a places trigger of 20261264 / 20261266 survives';
  END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.places'::regclass AND NOT tgisinternal) IS DISTINCT FROM current_setting('mig1268.places_others')::int THEN
    RAISE EXCEPTION 'the other places triggers changed during this file (were %)', current_setting('mig1268.places_others');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.places'::regclass AND tgname = 'places_guard_update' AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'CONTROL FAILED: places_guard_update went missing';
  END IF;

  -- storage.objects: the FULL set, names printed. The six policies of 20261264 are gone, the old pair is back, the rest is untouched.
  SELECT count(*), string_agg(policyname || ':' || cmd || ':' || roles::text, ', ' ORDER BY policyname COLLATE "C")
    INTO v_n, v_names FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects';
  RAISE NOTICE 'storage.objects policies (%): %', v_n, v_names;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
              AND (policyname IN ('event_images_admin_insert', 'event_images_admin_delete') OR policyname LIKE 'place\_submissions\_%')) THEN
    RAISE EXCEPTION 'a storage policy of 20261264 survives';
  END IF;
  IF v_n IS DISTINCT FROM current_setting('mig1268.storage_others')::int + 2 THEN
    RAISE EXCEPTION 'storage.objects has % policies, expected % others + the 2 restored', v_n, current_setting('mig1268.storage_others');
  END IF;
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
       AND policyname = 'authenticated upload event images' AND cmd = 'INSERT' AND roles = ARRAY['authenticated']::name[] AND permissive = 'PERMISSIVE'
       AND with_check LIKE '%event-images%' AND with_check LIKE '%foldername(name))[2]%' AND with_check LIKE '%is_anonymous_session()%') IS DISTINCT FROM 1
     OR (SELECT count(*) FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
       AND policyname = 'organizer delete own event images' AND cmd = 'DELETE' AND roles = ARRAY['authenticated']::name[] AND permissive = 'PERMISSIVE'
       AND qual LIKE '%event-images%' AND qual LIKE '%foldername(name))[2]%' AND qual NOT LIKE '%is_anonymous_session()%') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'the two restored event-images policies do not have their 7 Dec shape';
  END IF;
  -- positive control: place-photos is exactly as before (this file never touches it)
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
       AND policyname IN ('place_photos_upload', 'place_photos_delete', 'place_photos_public', 'public read event images')) IS DISTINCT FROM 4 THEN
    RAISE EXCEPTION 'CONTROL FAILED: place_photos_upload / _delete / _public or public read event images went missing';
  END IF;
  SELECT string_agg(policyname, ', ') INTO v_bad FROM pg_policies
   WHERE schemaname = 'storage' AND tablename = 'objects' AND permissive = 'PERMISSIVE'
     AND (coalesce(qual, '') || coalesce(with_check, '')) NOT LIKE '%bucket_id%';
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'bucket-unscoped permissive storage policy: %', v_bad; END IF;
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
VALUES ('20261268_undo_events_photos_security.sql', '17e563a1fb822b87547218d3c7f46407258eeb57f742f716f10c4942c2e985df')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

NOTIFY pgrst, 'reload schema';
