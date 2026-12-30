-- ═══════════════════════════════════════════════════════════════════════════
-- 20261344 — CHECK-IN PHOTOS (database half; ships OFF)
-- ═══════════════════════════════════════════════════════════════════════════
--
-- WHAT THIS ADDS
--   - private bucket checkin-photos (1 MB, image/jpeg), one SELECT policy, no client write policy.
--   - checkin_photos (one per check-in) and checkin_photo_trash (files waiting to be removed).
--   - one read rule, private.can_see_checkin_photo(photo, user), used by every reader, the storage policy included.
--   - owner RPCs, admin review RPCs, service-role RPCs for the two server functions below (neither is in this file).
--   - reports: content type checkin_photo, hidden after ONE report; admin_moderate_report and admin_content_author know it.
--   - a nightly SQL job that removes rejected rows 30 days after the review. NO http job is scheduled.
--
-- WHO CAN DO WHAT
--   - Both tables: nobody directly (RLS on, no policy, no grant, service_role included).
--   - See a photo: an admin; the uploader (never one rejected as not_suitable); any other signed-in non-guest account only if the photo is
--     approved and not hidden, the uploader's check-ins are public and they are not banned, neither side has blocked the other, and the
--     place is publicly visible (an event venue stays closed to a known minor, as in the check-in feed). While the photos switch is off for
--     a person they see nothing unless they are an admin. Guests and signed-out visitors never see one.
--   - Delete a photo: its uploader (also while the switch is off). A check-in or account deletion removes it too.
--   - Upload: only the server function (service role). Review: an admin. Report: a signed-in non-guest who can see it and did not upload it.
--   - checkin_faces_allowed: a signed-in account, about itself only, yes or no. No age or birth date leaves the database.
--   - Signed links are made by the viewer's own app under the storage SELECT policy (the Bandabuliya pattern), so only a person who passes
--     the read rule can make one. The link's lifetime is chosen by the app.
--
-- CONTRACT FOR THE UPLOAD FUNCTION (checkin-photo, not built here)
--   1. Take the user from the verified sign-in token, never from the request.
--   2. checkin_photo_can_upload(user, checkin): 'ok', or NOT_SIGNED_IN, PART_OFF, BANNED, NOT_YOURS, NO_PLACE, ALREADY_HAS_PHOTO, TOO_LATE.
--   3. Accept only a JPEG of at most 1 MB and 1280 px on the longer side, strip and re-check all metadata (location above all).
--   4. Store it in checkin-photos under a new random name <uuid>.jpg (no user id, no check-in id).
--   5. checkin_photo_save(user, checkin, name, width, height, bytes): same answers, or BAD_PATH. On anything but 'ok', or on an error,
--      the function removes the file it just stored.
-- CONTRACT FOR THE CLEAN-UP FUNCTION (not built here, not scheduled here)
--   checkin_photo_trash_take(limit) lists file names; remove them through the Storage API (never SQL); then checkin_photo_trash_done(names).
--   Removing a file that is already gone counts as done.
--
-- APPLY ORDER: after 20261341, 20261342 and 20261343, in one run with them. 20261345 comes after.
-- IT REFUSES unless those it builds on are in the ledger and the three functions it replaces are the repo's latest (or already this file's).
-- UNDO: 20261347_undo_checkin_photos.sql (held).
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $pre$
DECLARE
  r    record;
  v_md text;
BEGIN
  IF (SELECT count(*) FROM public.schema_migrations_applied
       WHERE filename IN ('20261181_vehicle_admin_author.sql','20261272_admin_search_moderation.sql','20261290_events_organiser.sql',
                          '20261341_checkin_parts.sql','20261342_checkin_draw.sql')) <> 5 THEN
    RAISE EXCEPTION 'REFUSING: this file needs 20261181, 20261272, 20261290, 20261341 and 20261342 in the ledger. Nothing applied.';
  END IF;
  IF to_regprocedure('private.part_mode(uuid,text)') IS NULL OR to_regprocedure('private.draw_self_adult(uuid,timestamp with time zone)') IS NULL
     OR to_regprocedure('private.draw_caller()') IS NULL OR to_regprocedure('private.can_see_nightlife(uuid)') IS NULL
     OR to_regprocedure('private.admin_gate()') IS NULL OR to_regclass('public.content_reports') IS NULL OR to_regclass('storage.objects') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: a function or table this file builds on is missing. Nothing applied.';
  END IF;
  FOR r IN SELECT * FROM (VALUES
      ('public.auto_hide_reported_content()', '0086880ee1dd279cc27ed29275904e37', 'a2b13cbebd7c55fd788c5f0d6145993a'),
      ('public.admin_moderate_report(uuid,text,text)', 'd16c15b95b0fb0ec8e81162e8309d2a3', '01bcafc38c30b256f0929796c99b3149'),
      ('public.admin_content_author(text,uuid)', 'a6035824be3d55b9491b72c6b1dd1d83', 'de83226b96be043e176ca2f1c8f9ddb1')) x(fn, repo, mine)
  LOOP
    SELECT md5(p.prosrc) INTO v_md FROM pg_proc p WHERE p.oid = to_regprocedure(r.fn);
    IF v_md IS NULL OR (v_md <> r.repo AND v_md <> r.mine) THEN
      RAISE EXCEPTION 'REFUSING: % is not the repo''s latest body (found md5 %, expected %). Nothing applied.', r.fn, COALESCE(v_md, 'missing'), r.repo;
    END IF;
  END LOOP;
  PERFORM set_config('mig1344.storage_policies', (SELECT count(*) FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname <> 'checkin_photos_select')::text, true);
END $pre$;

-- ─── 1. Tables ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.checkin_photos (
  id            uuid        NOT NULL DEFAULT gen_random_uuid(),
  checkin_id    uuid        NOT NULL REFERENCES public.checkins(id) ON DELETE CASCADE,
  user_id       uuid        NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  place_id      uuid        NOT NULL REFERENCES public.places(id)   ON DELETE CASCADE,
  path          text        NOT NULL,
  width         integer     NOT NULL,
  height        integer     NOT NULL,
  bytes         integer     NOT NULL,
  status        text        NOT NULL DEFAULT 'pending',
  reject_reason text,
  reviewed_by   uuid        REFERENCES public.profiles(id) ON DELETE SET NULL,
  reviewed_at   timestamptz,
  replaced      boolean     NOT NULL DEFAULT false,
  hidden_at     timestamptz,
  hidden_reason text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT checkin_photos_pkey PRIMARY KEY (id),
  CONSTRAINT checkin_photos_checkin_id_key UNIQUE (checkin_id),
  CONSTRAINT checkin_photos_path_key UNIQUE (path),
  CONSTRAINT checkin_photos_path_check CHECK (path ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.]jpg$'),
  CONSTRAINT checkin_photos_size_check CHECK (width BETWEEN 1 AND 1280 AND height BETWEEN 1 AND 1280 AND bytes BETWEEN 1 AND 1048576),
  CONSTRAINT checkin_photos_status_check CHECK (status IN ('pending','approved','rejected')),
  CONSTRAINT checkin_photos_reason_check CHECK (reject_reason IN ('child_or_stranger','face_not_allowed','not_this_place','unclear','not_suitable')),
  CONSTRAINT checkin_photos_rejected_reason_check CHECK ((status = 'rejected') = (reject_reason IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS checkin_photos_place_idx ON public.checkin_photos (place_id, created_at DESC, id DESC) WHERE status = 'approved';
CREATE INDEX IF NOT EXISTS checkin_photos_user_idx ON public.checkin_photos (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS checkin_photos_pending_idx ON public.checkin_photos (created_at) WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS public.checkin_photo_trash (
  path text        NOT NULL,
  at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT checkin_photo_trash_pkey PRIMARY KEY (path)
);

DO $lock$
DECLARE v_t text;
BEGIN
  FOREACH v_t IN ARRAY ARRAY['checkin_photos','checkin_photo_trash'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated, service_role', v_t);
  END LOOP;
END $lock$;

-- Every way a row or its file name goes away (check-in delete by any app version, account deletion, place delete, replacement) lands here.
CREATE OR REPLACE FUNCTION private.checkin_photo_trash_add()
  RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
BEGIN
  INSERT INTO public.checkin_photo_trash (path) VALUES (OLD.path) ON CONFLICT (path) DO NOTHING;
  RETURN NULL;
END
$fn$;
DROP TRIGGER IF EXISTS checkin_photo_to_trash_on_delete ON public.checkin_photos;
CREATE TRIGGER checkin_photo_to_trash_on_delete AFTER DELETE ON public.checkin_photos
  FOR EACH ROW EXECUTE FUNCTION private.checkin_photo_trash_add();
DROP TRIGGER IF EXISTS checkin_photo_to_trash_on_replace ON public.checkin_photos;
CREATE TRIGGER checkin_photo_to_trash_on_replace AFTER UPDATE OF path ON public.checkin_photos
  FOR EACH ROW WHEN (OLD.path IS DISTINCT FROM NEW.path) EXECUTE FUNCTION private.checkin_photo_trash_add();

-- ─── 2. The one read rule ───────────────────────────────────────────────────
-- Who else sees it: the same conditions get_checkin_feed (20261290) puts on another person's check-in, plus approved and not hidden.
CREATE OR REPLACE FUNCTION private.can_see_checkin_photo(p_photo_id uuid, p_uid uuid)
  RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
  SELECT COALESCE((
    SELECT CASE
      WHEN me.role IS NOT DISTINCT FROM 'admin' THEN true
      WHEN private.part_mode(p_uid, 'photos') = 'off' THEN false
      WHEN ph.user_id = p_uid THEN ph.reject_reason IS DISTINCT FROM 'not_suitable'
      ELSE ph.status = 'approved'
           AND ph.hidden_at IS NULL
           AND up.checkins_public IS TRUE
           AND up.display_name IS NOT NULL
           AND (up.ugc_banned_until IS NULL OR up.ugc_banned_until <= now())
           AND NOT EXISTS (SELECT 1 FROM public.blocks b
                            WHERE (b.blocker_id = p_uid AND b.blocked_id = ph.user_id)
                               OR (b.blocker_id = ph.user_id AND b.blocked_id = p_uid))
           AND pl.status = 'active' AND pl.hidden_at IS NULL
           AND (pl.category IS DISTINCT FROM 'venue' OR private.can_see_nightlife(p_uid))
      END
      FROM public.checkin_photos ph
      JOIN public.places pl ON pl.id = ph.place_id
      JOIN public.profiles up ON up.id = ph.user_id
      JOIN public.profiles me ON me.id = p_uid
      JOIN auth.users mu ON mu.id = p_uid AND mu.is_anonymous IS NOT TRUE
     WHERE ph.id = p_photo_id), false)
$fn$;

-- The storage policy's only question: may the caller read the file with this name.
CREATE OR REPLACE FUNCTION private.checkin_photo_object_visible(p_name text)
  RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.checkin_photos ph
                  WHERE ph.path = p_name AND private.can_see_checkin_photo(ph.id, private.draw_caller()))
$fn$;

-- ─── 3. Upload (service role only) ──────────────────────────────────────────
CREATE OR REPLACE FUNCTION private.checkin_photo_refusal(p_user uuid, p_checkin uuid, p_now timestamptz)
  RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  c  record;
  ph record;
BEGIN
  IF p_user IS NULL OR NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = p_user AND u.is_anonymous IS NOT TRUE) THEN RETURN 'NOT_SIGNED_IN'; END IF;
  IF private.part_mode(p_user, 'photos') = 'off' THEN RETURN 'PART_OFF'; END IF;
  IF EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_user AND (p.ugc_banned_until > p_now OR p.age_ineligible IS TRUE)) THEN RETURN 'BANNED'; END IF;
  SELECT k.user_id, k.place_id, k.created_at INTO c FROM public.checkins k WHERE k.id = p_checkin;
  IF NOT FOUND OR c.user_id IS DISTINCT FROM p_user THEN RETURN 'NOT_YOURS'; END IF;
  IF c.place_id IS NULL THEN RETURN 'NO_PLACE'; END IF;
  SELECT x.status, x.reject_reason, x.replaced, x.reviewed_at INTO ph FROM public.checkin_photos x WHERE x.checkin_id = p_checkin;
  IF FOUND THEN
    -- one replacement within 48 hours of a rejection, never after not_suitable
    IF ph.status <> 'rejected' OR ph.reject_reason IS NOT DISTINCT FROM 'not_suitable' OR ph.replaced THEN RETURN 'ALREADY_HAS_PHOTO'; END IF;
    IF p_now > ph.reviewed_at + interval '48 hours' THEN RETURN 'TOO_LATE'; END IF;
  ELSIF p_now > c.created_at + interval '24 hours' THEN
    RETURN 'TOO_LATE';
  END IF;
  RETURN 'ok';
END
$fn$;

CREATE OR REPLACE FUNCTION public.checkin_photo_can_upload(p_user uuid, p_checkin uuid)
  RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$ SELECT private.checkin_photo_refusal(p_user, p_checkin, now()) $fn$;

CREATE OR REPLACE FUNCTION public.checkin_photo_save(p_user uuid, p_checkin uuid, p_path text, p_width integer, p_height integer, p_bytes integer)
  RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_word text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('checkin_photo:' || COALESCE(p_checkin::text, ''), 0));
  PERFORM 1 FROM public.checkins k WHERE k.id = p_checkin FOR SHARE;
  PERFORM 1 FROM public.checkin_photos x WHERE x.checkin_id = p_checkin FOR UPDATE;
  v_word := private.checkin_photo_refusal(p_user, p_checkin, now());
  IF v_word <> 'ok' THEN RETURN v_word; END IF;
  -- a name already used or waiting for removal would get the new file deleted
  IF EXISTS (SELECT 1 FROM public.checkin_photo_trash t WHERE t.path = p_path)
     OR EXISTS (SELECT 1 FROM public.checkin_photos x WHERE x.path = p_path) THEN
    RETURN 'BAD_PATH';
  END IF;
  UPDATE public.checkin_photos
     SET path = p_path, width = p_width, height = p_height, bytes = p_bytes, status = 'pending', reject_reason = NULL,
         reviewed_by = NULL, reviewed_at = NULL, replaced = true, hidden_at = NULL, hidden_reason = NULL, created_at = now()
   WHERE checkin_id = p_checkin;
  IF NOT FOUND THEN
    INSERT INTO public.checkin_photos (checkin_id, user_id, place_id, path, width, height, bytes)
    SELECT k.id, k.user_id, k.place_id, p_path, p_width, p_height, p_bytes FROM public.checkins k WHERE k.id = p_checkin;
  END IF;
  RETURN 'ok';
END
$fn$;

-- ─── 4. The clean-up function's two calls (service role only) ───────────────
CREATE OR REPLACE FUNCTION public.checkin_photo_trash_take(p_limit integer DEFAULT 100)
  RETURNS SETOF text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$ SELECT t.path FROM public.checkin_photo_trash t ORDER BY t.at, t.path LIMIT least(greatest(COALESCE(p_limit, 100), 1), 500) $fn$;

CREATE OR REPLACE FUNCTION public.checkin_photo_trash_done(p_paths text[])
  RETURNS integer LANGUAGE sql SECURITY DEFINER SET search_path TO ''
AS $fn$
  WITH d AS (DELETE FROM public.checkin_photo_trash t WHERE t.path = ANY (p_paths) RETURNING 1)
  SELECT count(*)::int FROM d
$fn$;

-- ─── 5. What a person reads and deletes ─────────────────────────────────────
CREATE OR REPLACE FUNCTION public.checkin_faces_allowed()
  RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$ SELECT private.draw_self_adult(private.draw_caller(), now()) $fn$;

CREATE OR REPLACE FUNCTION public.get_place_checkin_photos(p_place_id uuid, p_before_at timestamptz DEFAULT NULL, p_before_id uuid DEFAULT NULL)
  RETURNS TABLE(photo_id uuid, checkin_id uuid, path text, width integer, height integer, created_at timestamptz,
                display_name text, avatar_url text, is_mine boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
#variable_conflict use_column
DECLARE
  v_me uuid := private.draw_caller();
BEGIN
  IF v_me IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  RETURN QUERY
  SELECT ph.id, ph.checkin_id, ph.path, ph.width, ph.height, ph.created_at,
         c.display_name_snapshot, p.avatar_url, ph.user_id = v_me
    FROM public.checkin_photos ph
    JOIN public.checkins c ON c.id = ph.checkin_id
    JOIN public.profiles p ON p.id = ph.user_id
   WHERE ph.place_id = p_place_id AND ph.status = 'approved'
     AND (p_before_at IS NULL OR ph.created_at < p_before_at OR (ph.created_at = p_before_at AND ph.id < p_before_id))
     AND private.can_see_checkin_photo(ph.id, v_me)
   ORDER BY ph.created_at DESC, ph.id DESC
   LIMIT 20;
END
$fn$;

CREATE OR REPLACE FUNCTION public.get_my_checkin_photos()
  RETURNS TABLE(photo_id uuid, checkin_id uuid, place_id uuid, place_name text, place_name_i18n jsonb, path text, width integer, height integer,
                status text, reject_reason text, hidden boolean, created_at timestamptz, replace_until timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
#variable_conflict use_column
DECLARE
  v_me uuid := private.draw_caller();
BEGIN
  IF v_me IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF private.part_mode(v_me, 'photos') = 'off' THEN RETURN; END IF;
  -- not_suitable: the row and its reason stay visible to the uploader, the file name does not
  RETURN QUERY
  SELECT ph.id, ph.checkin_id, ph.place_id, pl.name, pl.name_i18n,
         CASE WHEN ph.reject_reason IS DISTINCT FROM 'not_suitable' THEN ph.path END,
         ph.width, ph.height, ph.status, ph.reject_reason, ph.hidden_at IS NOT NULL, ph.created_at,
         CASE WHEN ph.status = 'rejected' AND ph.reject_reason <> 'not_suitable' AND NOT ph.replaced
                   AND now() <= ph.reviewed_at + interval '48 hours' THEN ph.reviewed_at + interval '48 hours' END
    FROM public.checkin_photos ph
    JOIN public.places pl ON pl.id = ph.place_id
   WHERE ph.user_id = v_me
   ORDER BY ph.created_at DESC, ph.id DESC
   LIMIT 100;
END
$fn$;

CREATE OR REPLACE FUNCTION public.delete_my_checkin_photo(p_id uuid)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_me uuid := private.draw_caller();
BEGIN
  IF v_me IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  -- a not_suitable row stays until the nightly job: deleting it would open a fresh upload for the same check-in
  DELETE FROM public.checkin_photos x WHERE x.id = p_id AND x.user_id = v_me AND x.reject_reason IS DISTINCT FROM 'not_suitable';
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
END
$fn$;

-- ─── 6. Admin review ────────────────────────────────────────────────────────
-- 'adult' is worked out now, for this review; the birth date never leaves the database.
CREATE OR REPLACE FUNCTION public.admin_list_checkin_photos()
  RETURNS TABLE(photo_id uuid, place_id uuid, place_name text, path text, width integer, height integer, created_at timestamptz,
                adult boolean, waiting integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
#variable_conflict use_column
DECLARE
  v_admin uuid := private.admin_gate();
BEGIN
  RETURN QUERY
  SELECT ph.id, ph.place_id, pl.name, ph.path, ph.width, ph.height, ph.created_at,
         private.draw_self_adult(ph.user_id, now()), count(*) OVER ()::int
    FROM public.checkin_photos ph
    JOIN public.places pl ON pl.id = ph.place_id
    JOIN public.profiles p ON p.id = ph.user_id
   WHERE ph.status = 'pending' AND p.checkins_public IS TRUE
   ORDER BY ph.created_at, ph.id
   LIMIT 100;
END
$fn$;

-- One photo by id, for a report card (the tables have no client read).
CREATE OR REPLACE FUNCTION public.admin_get_checkin_photo(p_id uuid)
  RETURNS TABLE(photo_id uuid, place_name text, path text, status text, reject_reason text, hidden_at timestamptz, created_at timestamptz, adult boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
#variable_conflict use_column
DECLARE
  v_admin uuid := private.admin_gate();
BEGIN
  RETURN QUERY
  SELECT ph.id, pl.name, ph.path, ph.status, ph.reject_reason, ph.hidden_at, ph.created_at, private.draw_self_adult(ph.user_id, now())
    FROM public.checkin_photos ph JOIN public.places pl ON pl.id = ph.place_id
   WHERE ph.id = p_id;
END
$fn$;

CREATE OR REPLACE FUNCTION public.admin_review_checkin_photo(p_id uuid, p_ok boolean, p_reason text DEFAULT NULL)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_admin uuid := private.admin_gate();
  ph      record;
BEGIN
  SELECT x.user_id, x.status INTO ph FROM public.checkin_photos x WHERE x.id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF ph.status <> 'pending' THEN RAISE EXCEPTION 'ALREADY_REVIEWED'; END IF;
  IF p_ok IS NULL OR (p_ok AND p_reason IS NOT NULL)
     OR (NOT p_ok AND (p_reason IS NULL OR p_reason NOT IN ('child_or_stranger','face_not_allowed','not_this_place','unclear','not_suitable'))) THEN
    RAISE EXCEPTION 'BAD_REASON';
  END IF;
  -- an adult account may show faces
  IF p_reason IS NOT DISTINCT FROM 'face_not_allowed' AND private.draw_self_adult(ph.user_id, now()) THEN RAISE EXCEPTION 'BAD_REASON'; END IF;
  UPDATE public.checkin_photos
     SET status = CASE WHEN p_ok THEN 'approved' ELSE 'rejected' END, reject_reason = p_reason, reviewed_by = v_admin, reviewed_at = now()
   WHERE id = p_id;
END
$fn$;

-- ─── 7. Reports ─────────────────────────────────────────────────────────────
-- content_reports accepts 'checkin_photo'; the live values are kept and the new one appended only when missing.
-- drift:extend-check content_reports_content_type_check checkin_photo
DO $$
DECLARE v_def text; v_vals text[];
BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_def FROM pg_constraint WHERE conname = 'content_reports_content_type_check' AND conrelid = 'public.content_reports'::regclass;
  SELECT array_agg(m[1] ORDER BY n) INTO v_vals FROM regexp_matches(v_def, '''([a-z_]+)''::text', 'g') WITH ORDINALITY AS r(m, n);
  IF v_vals IS NULL THEN RAISE EXCEPTION 'REFUSING: content_reports_content_type_check could not be read. Nothing applied.'; END IF;
  IF NOT ('checkin_photo' = ANY (v_vals)) THEN
    EXECUTE format('ALTER TABLE public.content_reports DROP CONSTRAINT content_reports_content_type_check, '
                   'ADD CONSTRAINT content_reports_content_type_check CHECK (content_type = ANY (ARRAY[%s]))',
                   (SELECT string_agg(quote_literal(v) || '::text', ', ' ORDER BY v) FROM unnest(v_vals || 'checkin_photo'::text) v));
  END IF;
END $$;

-- One report hides a photo, so only a person who can see it (and did not upload it) may file one.
CREATE OR REPLACE FUNCTION private.guard_checkin_photo_report()
  RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
BEGIN
  IF (auth.uid() IS NOT NULL AND public.is_anonymous_session())
     OR NOT EXISTS (SELECT 1 FROM public.checkin_photos ph
                     WHERE ph.id = NEW.content_id AND ph.user_id IS DISTINCT FROM NEW.reporter_id
                       AND ph.status = 'approved' AND ph.hidden_at IS NULL
                       AND private.can_see_checkin_photo(ph.id, NEW.reporter_id)) THEN
    RAISE EXCEPTION 'REPORT_NOT_ALLOWED';
  END IF;
  RETURN NEW;
END
$fn$;
DROP TRIGGER IF EXISTS a_checkin_photo_report_guard ON public.content_reports;
CREATE TRIGGER a_checkin_photo_report_guard BEFORE INSERT ON public.content_reports
  FOR EACH ROW WHEN (NEW.content_type = 'checkin_photo') EXECUTE FUNCTION private.guard_checkin_photo_report();

-- The three replaced functions: each is the repo's latest body plus the checkin_photo lines.
CREATE OR REPLACE FUNCTION public.auto_hide_reported_content()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_count int;
BEGIN
  -- Dükkân (20261183): ONE report hides a listing (Berke 2026-11-07). Before the 3-reporter count.
  IF NEW.content_type = 'listing' THEN
    PERFORM set_config('app.trusted_marketplace', 'on', true);
    UPDATE marketplace_listings SET hidden_at = now(), hidden_reason = 'auto_reports'
     WHERE id = NEW.content_id AND hidden_at IS NULL;
    PERFORM set_config('app.trusted_marketplace', 'off', true);
    RETURN NEW;
  END IF;
  -- organiser (20261290) event branch: begin
  IF NEW.content_type = 'event' THEN
    -- two reports at the same moment: the second waits here and then counts the first
    PERFORM 1 FROM events ev0 WHERE ev0.id = NEW.content_id FOR UPDATE;
    SELECT count(DISTINCT cr.reporter_id) INTO v_count
      FROM content_reports cr
     WHERE cr.content_type = 'event' AND cr.content_id = NEW.content_id
       AND cr.created_at > coalesce((SELECT ev.restored_at FROM events ev WHERE ev.id = NEW.content_id), '-infinity'::timestamptz);
    IF v_count >= 3 THEN
      UPDATE events SET hidden_at = now(), hidden_reason = 'auto_reports', hide_count = hide_count + 1
       WHERE id = NEW.content_id AND hidden_at IS NULL AND source = 'organizer';
      IF FOUND THEN
        INSERT INTO event_photo_moves (event_id, direction, reason) VALUES (NEW.content_id, 'to_private', 'hidden');
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  -- organiser (20261290) event branch: end
  -- check-in photos (20261344) branch: begin
  -- ONE report hides a photo, like a listing. An admin restores it from the Reports queue.
  IF NEW.content_type = 'checkin_photo' THEN
    UPDATE checkin_photos SET hidden_at = now(), hidden_reason = 'auto_reports' WHERE id = NEW.content_id AND hidden_at IS NULL;
    RETURN NEW;
  END IF;
  -- check-in photos (20261344) branch: end
  SELECT count(DISTINCT reporter_id) INTO v_count
  FROM content_reports
  WHERE content_type = NEW.content_type AND content_id = NEW.content_id;
  IF v_count < 3 THEN RETURN NEW; END IF;
  IF NEW.content_type = 'review' THEN
    UPDATE reviews    SET hidden_at = now(), hidden_reason = 'auto_reports' WHERE id = NEW.content_id AND hidden_at IS NULL;
  ELSIF NEW.content_type = 'question' THEN
    UPDATE questions  SET hidden_at = now(), hidden_reason = 'auto_reports' WHERE id = NEW.content_id AND hidden_at IS NULL;
  ELSIF NEW.content_type = 'answer' THEN
    UPDATE answers    SET hidden_at = now(), hidden_reason = 'auto_reports' WHERE id = NEW.content_id AND hidden_at IS NULL;
  ELSIF NEW.content_type = 'facility' THEN
    UPDATE facilities SET hidden_at = now(), hidden_reason = 'auto_reports' WHERE id = NEW.content_id AND hidden_at IS NULL;
  ELSIF NEW.content_type = 'place' THEN
    UPDATE places     SET hidden_at = now(), hidden_reason = 'auto_reports' WHERE id = NEW.content_id AND hidden_at IS NULL;
  ELSIF NEW.content_type = 'vehicle' THEN
    UPDATE vehicles   SET hidden_at = now(), hidden_reason = 'auto_reports' WHERE id = NEW.content_id AND hidden_at IS NULL;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_moderate_report(p_report_id uuid, p_action text, p_ban_duration text DEFAULT NULL)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_type   text;
  v_cid    uuid;
  v_status text;
  v_found  boolean;
  v_author uuid;
  v_hide   boolean;
  v_a_role text;
  v_a_gst  boolean;
  v_until  timestamptz;
  v_new    text;
  v_n      int;
  v_tell   text;
BEGIN
  IF NOT public.is_admin() OR public.is_anonymous_session() THEN
    RAISE EXCEPTION 'NOT_ADMIN' USING ERRCODE = '42501';
  END IF;
  IF p_action IS NULL OR p_action NOT IN ('hide', 'restore', 'dismiss', 'remove_ban') THEN
    RAISE EXCEPTION 'BAD_ACTION' USING ERRCODE = 'P0001';
  END IF;
  IF p_action = 'remove_ban' AND (p_ban_duration IS NULL OR p_ban_duration NOT IN ('7d', '30d', 'permanent')) THEN
    RAISE EXCEPTION 'BAD_DURATION' USING ERRCODE = 'P0001';
  END IF;

  SELECT cr.content_type, cr.content_id INTO v_type, v_cid FROM public.content_reports cr WHERE cr.id = p_report_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;
  -- Lock every pending report on this content (id order, so two admins on one item queue instead of deadlocking), then
  -- read this report's status again: it is the post-lock value that decides.
  PERFORM 1 FROM public.content_reports cr
   WHERE cr.content_type = v_type AND cr.content_id = v_cid AND cr.status = 'pending'
   ORDER BY cr.id FOR UPDATE;
  SELECT cr.status INTO v_status FROM public.content_reports cr WHERE cr.id = p_report_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;
  IF v_status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'ALREADY_RESOLVED' USING ERRCODE = 'P0001';
  END IF;

  IF p_action <> 'dismiss' THEN
    IF v_type NOT IN ('review', 'question', 'answer', 'facility', 'place', 'message', 'vehicle', 'listing', 'checkin_photo') THEN
      RAISE EXCEPTION 'UNSUPPORTED_TYPE' USING ERRCODE = 'P0001';
    END IF;
    -- The reported content and its author (NULL author = nobody to ban or to tell).
    CASE v_type
      WHEN 'review'   THEN SELECT x.customer_id,  true INTO v_author, v_found FROM public.reviews x WHERE x.id = v_cid;
      WHEN 'question' THEN SELECT x.customer_id,  true INTO v_author, v_found FROM public.questions x WHERE x.id = v_cid;
      WHEN 'answer'   THEN SELECT x.provider_id,  true INTO v_author, v_found FROM public.answers x WHERE x.id = v_cid;
      WHEN 'facility' THEN SELECT x.provider_id,  true INTO v_author, v_found FROM public.facilities x WHERE x.id = v_cid;
      WHEN 'place'    THEN SELECT x.submitted_by, true INTO v_author, v_found FROM public.places x WHERE x.id = v_cid;
      WHEN 'message'  THEN SELECT x.sender_id,    true INTO v_author, v_found FROM public.messages x WHERE x.id = v_cid;
      WHEN 'vehicle'  THEN SELECT x.owner_id,     true INTO v_author, v_found FROM public.vehicles x WHERE x.id = v_cid;
      WHEN 'listing'  THEN SELECT x.owner_id,     true INTO v_author, v_found FROM public.marketplace_listings x WHERE x.id = v_cid;
      WHEN 'checkin_photo' THEN SELECT x.user_id, true INTO v_author, v_found FROM public.checkin_photos x WHERE x.id = v_cid;
    END CASE;
    IF v_found IS NOT TRUE THEN
      RAISE EXCEPTION 'CONTENT_GONE' USING ERRCODE = 'P0001';
    END IF;
    IF p_action = 'remove_ban' AND v_author IS NULL THEN
      RAISE EXCEPTION 'NO_AUTHOR' USING ERRCODE = 'P0001';
    END IF;

    -- Content FIRST, then the ban (the order the tab used): if the ban is refused the hide is rolled back with it.
    IF p_action <> 'restore' THEN v_hide := true; ELSE v_hide := false; END IF;
    CASE v_type
      WHEN 'review'   THEN UPDATE public.reviews SET hidden_at = CASE WHEN v_hide THEN now() END, hidden_reason = CASE WHEN v_hide THEN 'admin_removed' END WHERE id = v_cid;
      WHEN 'question' THEN UPDATE public.questions SET hidden_at = CASE WHEN v_hide THEN now() END, hidden_reason = CASE WHEN v_hide THEN 'admin_removed' END WHERE id = v_cid;
      WHEN 'answer'   THEN UPDATE public.answers SET hidden_at = CASE WHEN v_hide THEN now() END, hidden_reason = CASE WHEN v_hide THEN 'admin_removed' END WHERE id = v_cid;
      WHEN 'facility' THEN UPDATE public.facilities SET hidden_at = CASE WHEN v_hide THEN now() END, hidden_reason = CASE WHEN v_hide THEN 'admin_removed' END WHERE id = v_cid;
      WHEN 'place'    THEN UPDATE public.places SET hidden_at = CASE WHEN v_hide THEN now() END, hidden_reason = CASE WHEN v_hide THEN 'admin_removed' END WHERE id = v_cid;
      WHEN 'message'  THEN UPDATE public.messages SET hidden_at = CASE WHEN v_hide THEN now() END, hidden_reason = CASE WHEN v_hide THEN 'admin_removed' END WHERE id = v_cid;
      WHEN 'vehicle'  THEN UPDATE public.vehicles SET hidden_at = CASE WHEN v_hide THEN now() END, hidden_reason = CASE WHEN v_hide THEN 'admin_removed' END WHERE id = v_cid;
      WHEN 'listing'  THEN PERFORM public.admin_set_listing_hidden(v_cid, v_hide);
      WHEN 'checkin_photo' THEN UPDATE public.checkin_photos SET hidden_at = CASE WHEN v_hide THEN now() END, hidden_reason = CASE WHEN v_hide THEN 'admin_removed' END WHERE id = v_cid;
    END CASE;

    IF p_action = 'remove_ban' THEN
      SELECT p.role, u.is_anonymous INTO v_a_role, v_a_gst
        FROM public.profiles p JOIN auth.users u ON u.id = p.id
       WHERE p.id = v_author FOR UPDATE OF p;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'NO_AUTHOR' USING ERRCODE = 'P0001';
      END IF;
      IF v_author IS NOT DISTINCT FROM auth.uid() THEN
        RAISE EXCEPTION 'SELF' USING ERRCODE = 'P0001';
      END IF;
      IF v_a_role = 'admin' THEN
        RAISE EXCEPTION 'ADMIN' USING ERRCODE = 'P0001';
      END IF;
      IF v_a_gst THEN
        RAISE EXCEPTION 'GUEST_TARGET' USING ERRCODE = 'P0001';
      END IF;
      IF v_a_role IS NULL OR v_a_role <> 'customer' THEN
        RAISE EXCEPTION 'PROVIDER_LOCKED' USING ERRCODE = 'P0001';
      END IF;
      v_until := CASE p_ban_duration
                   WHEN '7d'  THEN now() + interval '7 days'
                   WHEN '30d' THEN now() + interval '30 days'
                   ELSE TIMESTAMPTZ '2999-01-01 00:00:00+00'
                 END;
      UPDATE public.profiles SET ugc_banned_until = v_until WHERE id = v_author;
    END IF;
  END IF;

  v_new := CASE p_action WHEN 'hide' THEN 'actioned' WHEN 'remove_ban' THEN 'actioned' ELSE 'dismissed' END;
  UPDATE public.content_reports
     SET status = v_new, resolved_at = now(), resolved_by = auth.uid()
   WHERE content_type = v_type AND content_id = v_cid AND status = 'pending';
  GET DIAGNOSTICS v_n = ROW_COUNT;

  INSERT INTO private.admin_audit (actor_id, action, target_kind, target_ref, detail)
  VALUES (auth.uid(), 'moderate_report', 'report', p_report_id::text,
          jsonb_build_object('action', p_action, 'content_type', v_type, 'status', v_new, 'resolved', v_n));
  IF p_action = 'remove_ban' THEN
    INSERT INTO private.admin_audit (actor_id, action, target_kind, target_ref, detail)
    VALUES (auth.uid(), 'set_blocked', 'user', v_author::text, jsonb_build_object('duration', p_ban_duration, 'via', 'report'));
  END IF;

  v_tell := CASE p_action
              WHEN 'hide'       THEN CASE WHEN v_type IN ('facility', 'place', 'vehicle', 'listing') THEN 'hidden' ELSE 'removed' END
              WHEN 'restore'    THEN CASE WHEN v_type IN ('facility', 'place', 'vehicle', 'listing') THEN 'restored' END
              WHEN 'remove_ban' THEN 'banned'
            END;
  RETURN jsonb_build_object('action', p_action, 'status', v_new, 'resolved', v_n, 'notify', v_tell,
                            'author_id', CASE WHEN v_tell IS NULL THEN NULL ELSE v_author END,
                            'ban_duration', CASE WHEN p_action = 'remove_ban' THEN p_ban_duration END);
END
$fn$;

CREATE OR REPLACE FUNCTION public.admin_content_author(
  p_content_type text,
  p_content_id   uuid
)
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_author uuid;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'ADMIN_ONLY';
  END IF;

  CASE p_content_type
    WHEN 'review'   THEN SELECT customer_id  INTO v_author FROM reviews    WHERE id = p_content_id;
    WHEN 'question' THEN SELECT customer_id  INTO v_author FROM questions  WHERE id = p_content_id;
    WHEN 'answer'   THEN SELECT provider_id  INTO v_author FROM answers    WHERE id = p_content_id;
    WHEN 'facility' THEN SELECT provider_id  INTO v_author FROM facilities WHERE id = p_content_id;
    WHEN 'place'    THEN SELECT submitted_by INTO v_author FROM places     WHERE id = p_content_id;
    WHEN 'profile'  THEN SELECT id           INTO v_author FROM profiles   WHERE id = p_content_id;
    -- messages.sender_id is ON DELETE SET NULL, so a deleted author yields NULL here and
    -- AdminScreen's confirmBan already refuses on a null author. Not an error.
    WHEN 'message'  THEN SELECT sender_id    INTO v_author FROM messages   WHERE id = p_content_id;
    -- vehicles.owner_id: NULL for dealer and imported listings (nobody to ban). 20261181.
    WHEN 'vehicle'  THEN SELECT owner_id     INTO v_author FROM vehicles   WHERE id = p_content_id;
    WHEN 'checkin_photo' THEN SELECT user_id INTO v_author FROM checkin_photos WHERE id = p_content_id;
    ELSE RAISE EXCEPTION 'UNSUPPORTED_CONTENT_TYPE: %', p_content_type;
  END CASE;

  RETURN v_author;
END;
$function$;

-- ─── 8. Grants ──────────────────────────────────────────────────────────────
DO $grants$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('private.checkin_photo_trash_add()', NULL),
      ('private.can_see_checkin_photo(uuid,uuid)', NULL),
      ('private.checkin_photo_object_visible(text)', 'authenticated'),
      ('private.checkin_photo_refusal(uuid,uuid,timestamp with time zone)', NULL),
      ('private.guard_checkin_photo_report()', NULL),
      ('public.checkin_photo_can_upload(uuid,uuid)', 'service_role'),
      ('public.checkin_photo_save(uuid,uuid,text,integer,integer,integer)', 'service_role'),
      ('public.checkin_photo_trash_take(integer)', 'service_role'),
      ('public.checkin_photo_trash_done(text[])', 'service_role'),
      ('public.checkin_faces_allowed()', 'authenticated'),
      ('public.get_place_checkin_photos(uuid,timestamp with time zone,uuid)', 'authenticated'),
      ('public.get_my_checkin_photos()', 'authenticated'),
      ('public.delete_my_checkin_photo(uuid)', 'authenticated'),
      ('public.admin_list_checkin_photos()', 'authenticated'),
      ('public.admin_get_checkin_photo(uuid)', 'authenticated'),
      ('public.admin_review_checkin_photo(uuid,boolean,text)', 'authenticated')) x(fn, who)
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', r.fn);
    IF r.who IS NOT NULL THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I', r.fn, r.who); END IF;
  END LOOP;
END $grants$;

-- ─── 9. Storage: private bucket, one read policy, no client write ───────────
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('checkin-photos', 'checkin-photos', false, 1048576, ARRAY['image/jpeg'])
ON CONFLICT (id) DO NOTHING;
DROP POLICY IF EXISTS "checkin_photos_select" ON storage.objects;
CREATE POLICY "checkin_photos_select" ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id = 'checkin-photos' AND private.checkin_photo_object_visible(name));

-- ─── 10. Nightly: rejected photos go after 30 days (the delete trigger queues the file) ─
CREATE OR REPLACE FUNCTION private.checkin_photo_cleanup(p_now timestamptz)
  RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path TO ''
AS $fn$ DELETE FROM public.checkin_photos x WHERE x.status = 'rejected' AND x.reviewed_at < p_now - interval '30 days' $fn$;
REVOKE ALL ON FUNCTION private.checkin_photo_cleanup(timestamptz) FROM PUBLIC, anon, authenticated, service_role;

INSERT INTO public.data_jobs (key, runner, kind, cron_jobnames, schedule_note, switchable, expected_every, sort) VALUES
  ('checkin-photo-cleanup', 'cron_sql', 'retention', ARRAY['checkin-photo-cleanup'], NULL, false, interval '36 hours', 73)
ON CONFLICT (key) DO NOTHING;

SELECT cron.unschedule('checkin-photo-cleanup') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'checkin-photo-cleanup');
SELECT cron.schedule('checkin-photo-cleanup', '52 1 * * *', 'SELECT private.checkin_photo_cleanup(now());');

--- verification:begin
DO $chk$
DECLARE
  v_t text;
  v_n integer;
  v_s text;
  r   record;
BEGIN
  FOREACH v_t IN ARRAY ARRAY['checkin_photos','checkin_photo_trash'] LOOP
    IF (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.' || v_t)) IS NOT TRUE THEN
      RAISE EXCEPTION '1344: RLS is off on %', v_t;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = v_t) THEN
      RAISE EXCEPTION '1344: % must have no policy', v_t;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a WHERE c.oid = to_regclass('public.' || v_t)
                AND (a.grantee = 0 OR pg_get_userbyid(a.grantee) IN ('anon','authenticated','service_role'))) THEN
      RAISE EXCEPTION '1344: a client role holds a privilege on %', v_t;
    END IF;
  END LOOP;
  IF NOT COALESCE((SELECT NOT public AND file_size_limit = 1048576 AND allowed_mime_types = ARRAY['image/jpeg'] AND name = 'checkin-photos'
                     FROM storage.buckets WHERE id = 'checkin-photos'), false) THEN
    RAISE EXCEPTION '1344: bucket checkin-photos is not private / 1 MB / image/jpeg';
  END IF;
  SELECT count(*), string_agg(policyname || ':' || cmd || ':' || roles::text, ', ' ORDER BY policyname) INTO v_n, v_s FROM pg_policies
   WHERE schemaname = 'storage' AND tablename = 'objects' AND (COALESCE(qual, '') || COALESCE(with_check, '')) LIKE '%checkin-photos%';
  IF v_s IS DISTINCT FROM 'checkin_photos_select:SELECT:{authenticated}' THEN
    RAISE EXCEPTION '1344: storage policies naming checkin-photos are %', v_s;
  END IF;
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects')
       IS DISTINCT FROM current_setting('mig1344.storage_policies')::int + 1 THEN
    RAISE EXCEPTION '1344: storage.objects did not gain exactly one policy';
  END IF;
  -- a permissive policy that names no bucket would open this one too
  SELECT string_agg(policyname, ', ') INTO v_s FROM pg_policies
   WHERE schemaname = 'storage' AND tablename = 'objects' AND permissive = 'PERMISSIVE' AND COALESCE(qual, with_check, '') NOT LIKE '%bucket_id%';
  IF v_s IS NOT NULL THEN RAISE EXCEPTION '1344: storage policy without a bucket scope: %', v_s; END IF;
  -- who may call what: service role for the server calls, a signed-in session for the person and admin calls, nobody else
  FOR r IN SELECT p.oid, p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public' AND p.proname IN ('checkin_photo_can_upload','checkin_photo_save','checkin_photo_trash_take','checkin_photo_trash_done') LOOP
    IF has_function_privilege('anon', r.oid, 'EXECUTE') OR has_function_privilege('authenticated', r.oid, 'EXECUTE')
       OR NOT has_function_privilege('service_role', r.oid, 'EXECUTE') THEN
      RAISE EXCEPTION '1344: % must be service_role only', r.proname;
    END IF;
  END LOOP;
  SELECT count(*) INTO v_n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname IN ('checkin_faces_allowed','get_place_checkin_photos','get_my_checkin_photos','delete_my_checkin_photo',
                                                'admin_list_checkin_photos','admin_get_checkin_photo','admin_review_checkin_photo')
     AND has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
     AND p.prosecdef;
  IF v_n IS DISTINCT FROM 7 THEN RAISE EXCEPTION '1344: the person and admin functions are not 7 DEFINER, authenticated-only (found %)', v_n; END IF;
  IF has_function_privilege('authenticated', 'private.can_see_checkin_photo(uuid,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'private.checkin_photo_object_visible(text)', 'EXECUTE') THEN
    RAISE EXCEPTION '1344: the read rule or the storage helper has the wrong grant';
  END IF;
  SELECT string_agg(tgname, ', ' ORDER BY tgname) INTO v_s FROM pg_trigger WHERE tgrelid = 'public.checkin_photos'::regclass AND NOT tgisinternal AND tgenabled <> 'D';
  IF v_s IS DISTINCT FROM 'checkin_photo_to_trash_on_delete, checkin_photo_to_trash_on_replace' THEN RAISE EXCEPTION '1344: checkin_photos triggers are %', v_s; END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.content_reports'::regclass AND tgname = 'a_checkin_photo_report_guard' AND tgenabled <> 'D') <> 1 THEN
    RAISE EXCEPTION '1344: the report guard trigger is missing';
  END IF;
  SELECT pg_get_constraintdef(oid) INTO v_s FROM pg_constraint WHERE conname = 'content_reports_content_type_check' AND conrelid = 'public.content_reports'::regclass;
  IF v_s NOT LIKE '%''checkin_photo''%' THEN RAISE EXCEPTION '1344: content_reports does not admit checkin_photo'; END IF;
  FOR r IN SELECT * FROM (VALUES ('public.auto_hide_reported_content()', 'a2b13cbebd7c55fd788c5f0d6145993a'),
      ('public.admin_moderate_report(uuid,text,text)', '01bcafc38c30b256f0929796c99b3149'), ('public.admin_content_author(text,uuid)', 'de83226b96be043e176ca2f1c8f9ddb1')) x(fn, mine) LOOP
    IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = to_regprocedure(r.fn)) IS DISTINCT FROM r.mine THEN
      RAISE EXCEPTION '1344: % is not the body this file installs', r.fn;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM cron.job WHERE jobname = 'checkin-photo-cleanup') IS DISTINCT FROM 1
     OR (SELECT count(*) FROM public.data_jobs WHERE key = 'checkin-photo-cleanup') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION '1344: expected 1 cron job and 1 data_jobs row';
  END IF;
END $chk$;
--- verification:end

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
VALUES ('20261344_checkin_photos.sql', '873529364c8b22ccf02089eafe0efbbd4cc2c44f885b474436c807c042d86f92')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;
RESET ROLE;
NOTIFY pgrst, 'reload schema';
