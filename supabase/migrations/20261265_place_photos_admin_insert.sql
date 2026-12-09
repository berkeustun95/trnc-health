-- ═══════════════════════════════════════════════════════════════════════════
-- 20261265 — Events + photos security, PHASE 2 (place-photos writes become admin-only)
-- ═══════════════════════════════════════════════════════════════════════════
--
-- ⚠ DO NOT APPLY UNTIL THE APP OTA THAT UPLOADS PENDING PLACE PHOTOS TO place-submissions IS LIVE.
--   Applying this file BREAKS PHOTO SUBMITS from every app build without that OTA: they upload straight to
--   place-photos, and from this file on only an admin may. Runtime 1.4.2 is FROZEN and never gets the OTA, so
--   its users cannot submit a place with photos after this applies (they update to 1.4.3 to get it back).
--   Written and dry-run now so the release is one approval; applied only on Berke's go after the OTA is live.
--   Requires 20261264 (the place-submissions bucket, the move policy, the places trigger).
--
-- ─── WHAT CHANGES, IN PLAIN ENGLISH ──────────────────────────────────────────────────────────────────
--   place-photos (a PUBLIC bucket: anyone with a URL reads it, RLS is not evaluated for reads):
--     INSERT  was: any signed-in non-guest, any path (place_photos_upload).
--             now: an admin only, non-guest (place_photos_admin_insert). A customer's photo reaches place-photos
--             only when an admin approves the place and the admin client moves it from place-submissions; the
--             storage move checks INSERT on the destination as the admin, so this policy is what keeps the move
--             working after phase 2.
--     SELECT  unchanged (place_photos_public, public read).
--     DELETE  unchanged (place_photos_delete: the owner folder or an admin, non-guest).
--   The bucket gets a 5 MB limit and jpeg/png/webp only (binds service_role too; scripts/seed-explore-photos.mjs
--   uploads image/jpeg).
--
-- Storage policies on storage.objects stay at 47 (one dropped, one added).
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $pre$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261264_events_photos_security.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261264_events_photos_security.sql has not been applied. Nothing applied.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'place-submissions' AND NOT public) THEN
    RAISE EXCEPTION 'REFUSING: the private place-submissions bucket is missing. Nothing applied.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'place_submissions_admin_move') THEN
    RAISE EXCEPTION 'REFUSING: place_submissions_admin_move is missing. Nothing applied.';
  END IF;
  PERFORM set_config('mig1265.storage_policies',
    (SELECT count(*) FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects')::text, true);
END $pre$;

DROP POLICY IF EXISTS "place_photos_upload" ON storage.objects;
DROP POLICY IF EXISTS "place_photos_admin_insert" ON storage.objects;
CREATE POLICY "place_photos_admin_insert" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'place-photos'
              AND NOT (select public.is_anonymous_session())
              AND (select public.is_admin()));

UPDATE storage.buckets
   SET file_size_limit = 5242880, allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp']
 WHERE id = 'place-photos';

DO $$
DECLARE v_n int; v_names text; v_bad text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'place-photos' AND public AND file_size_limit = 5242880
                  AND allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp']) THEN
    RAISE EXCEPTION 'place-photos is not public / 5 MB / jpeg-png-webp';
  END IF;
  -- Every policy that names place-photos, in full: read, delete, admin insert, and the admin move (names it as target).
  -- Whole bucket id only (a boundary, not a substring): 'place-photos' is a substring of the marketplace-photos bucket, whose policies do not count.
  SELECT count(*), string_agg(policyname || ':' || cmd || ':' || roles::text, ', ' ORDER BY policyname COLLATE "C")
    INTO v_n, v_names FROM pg_policies
   WHERE schemaname = 'storage' AND tablename = 'objects' AND (coalesce(qual, '') || coalesce(with_check, '')) ~ '(^|[^a-z0-9_-])place-photos($|[^a-z0-9_-])';
  RAISE NOTICE 'storage policies naming place-photos (%): %', v_n, v_names;
  IF v_names IS DISTINCT FROM
     'place_photos_admin_insert:INSERT:{authenticated}, place_photos_delete:DELETE:{authenticated}, place_photos_public:SELECT:{public}, place_submissions_admin_move:UPDATE:{authenticated}' THEN
    RAISE EXCEPTION 'place-photos policies are not the expected 4: %', v_names;
  END IF;
  -- The only INSERT reaching place-photos is the admin one: no customer path in.
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND cmd IN ('INSERT', 'ALL')
        AND permissive = 'PERMISSIVE' AND (coalesce(qual, '') || coalesce(with_check, '')) ~ '(^|[^a-z0-9_-])place-photos($|[^a-z0-9_-])') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'more than one permissive INSERT/ALL policy reaches place-photos';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
                  AND policyname = 'place_photos_admin_insert'
                  AND with_check LIKE '%is_admin()%' AND with_check LIKE '%is_anonymous_session()%' AND with_check LIKE '%bucket_id%') THEN
    RAISE EXCEPTION 'place_photos_admin_insert is not admin-only, guest-guarded and bucket-scoped';
  END IF;
  SELECT string_agg(policyname, ', ') INTO v_bad FROM pg_policies
   WHERE schemaname = 'storage' AND tablename = 'objects' AND permissive = 'PERMISSIVE'
     AND (coalesce(qual, '') || coalesce(with_check, '')) NOT LIKE '%bucket_id%';
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'bucket-unscoped permissive storage policy: %', v_bad; END IF;
  SELECT count(*) INTO v_n FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects';
  IF v_n IS DISTINCT FROM current_setting('mig1265.storage_policies')::int THEN
    RAISE EXCEPTION 'storage.objects has % policies, expected % (one dropped, one added)', v_n, current_setting('mig1265.storage_policies');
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
VALUES ('20261265_place_photos_admin_insert.sql', 'bc3e13a54bf7ef159d61a12665c648b1ed924a895340d5688d7b9b9f5011ce61')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

-- ─── Rollback (reference, not run) ───────────────────────────────────────────────────────────────────
--   DROP POLICY place_photos_admin_insert; recreate place_photos_upload (INSERT TO authenticated WITH CHECK
--   bucket_id = 'place-photos' AND NOT is_anonymous_session()); place-photos limits back to NULL; revert verify_schema.
