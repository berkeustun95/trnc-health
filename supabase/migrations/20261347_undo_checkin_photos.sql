-- ═══════════════════════════════════════════════════════════════════════════
-- 20261347 — UNDO of 20261344 (check-in photos)
-- ═══════════════════════════════════════════════════════════════════════════
-- ledger:undo-of 20261344_checkin_photos.sql
--
-- HELD: NEVER APPLIED as part of a release. Only on Berke's explicit go. If 20261344 is not in the ledger this file refuses.
--
-- IT REFUSES (nothing applied) while: 20261345 is recorded (undo that first); the photos switch is not off; any photo row, any file still
--   waiting for removal or any object in the checkin-photos bucket exists.
-- HOW TO GET THERE: switch the part off; files are removed only through the Storage API (the clean-up function, or Dashboard > Storage),
--   never by SQL, which storage refuses. Photo rows are people's content: removing them is Berke's call and goes in its own migration (their
--   file names then arrive in checkin_photo_trash for the clean-up function).
--
-- WHAT IT PUTS BACK: the three replaced functions byte for byte (md5 checked), and the report content types without checkin_photo, unless
--   reports of that type exist, which are kept and so is the value. The empty private bucket row stays (storage refuses deleting it from SQL).
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $pre$
DECLARE
  r record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261344_checkin_photos.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261344 is not in the ledger; there is nothing to undo. Nothing applied.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261345_hidden_spots.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261345 is still applied; undo it first. Nothing applied.';
  END IF;
  IF (SELECT s.mode FROM public.checkin_part_settings s WHERE s.part = 'photos' FOR UPDATE) IS DISTINCT FROM 'off' THEN
    RAISE EXCEPTION 'REFUSING: the photos switch is not off. Nothing applied.';
  END IF;
  LOCK TABLE public.checkin_photos, public.checkin_photo_trash IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM public.checkin_photos) THEN
    RAISE EXCEPTION 'REFUSING: photo rows exist. The undo does not delete them. Nothing applied.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.checkin_photo_trash) THEN
    RAISE EXCEPTION 'REFUSING: files are still waiting for removal. Remove them through the Storage API first. Nothing applied.';
  END IF;
  IF EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'checkin-photos') THEN
    RAISE EXCEPTION 'REFUSING: files are still in the checkin-photos bucket. Remove them through the Storage API first. Nothing applied.';
  END IF;
  -- only the bodies 20261344 installed are replaced back
  FOR r IN SELECT * FROM (VALUES ('public.auto_hide_reported_content()', 'a2b13cbebd7c55fd788c5f0d6145993a'),
      ('public.admin_moderate_report(uuid,text,text)', '01bcafc38c30b256f0929796c99b3149'), ('public.admin_content_author(text,uuid)', 'de83226b96be043e176ca2f1c8f9ddb1')) x(fn, mine) LOOP
    IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = to_regprocedure(r.fn)) IS DISTINCT FROM r.mine THEN
      RAISE EXCEPTION 'REFUSING: % changed after 20261344; this undo would overwrite it. Nothing applied.', r.fn;
    END IF;
  END LOOP;
END $pre$;

SELECT cron.unschedule('checkin-photo-cleanup') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'checkin-photo-cleanup');
DELETE FROM public.data_jobs WHERE key = 'checkin-photo-cleanup';
DROP POLICY IF EXISTS "checkin_photos_select" ON storage.objects;
DROP TRIGGER IF EXISTS a_checkin_photo_report_guard ON public.content_reports;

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
    IF v_type NOT IN ('review', 'question', 'answer', 'facility', 'place', 'message', 'vehicle', 'listing') THEN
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
    ELSE RAISE EXCEPTION 'UNSUPPORTED_CONTENT_TYPE: %', p_content_type;
  END CASE;

  RETURN v_author;
END;
$function$;

DROP FUNCTION IF EXISTS public.checkin_photo_can_upload(uuid, uuid);
DROP FUNCTION IF EXISTS public.checkin_photo_save(uuid, uuid, text, integer, integer, integer);
DROP FUNCTION IF EXISTS public.checkin_photo_trash_take(integer);
DROP FUNCTION IF EXISTS public.checkin_photo_trash_done(text[]);
DROP FUNCTION IF EXISTS public.checkin_faces_allowed();
DROP FUNCTION IF EXISTS public.get_place_checkin_photos(uuid, timestamptz, uuid);
DROP FUNCTION IF EXISTS public.get_my_checkin_photos();
DROP FUNCTION IF EXISTS public.delete_my_checkin_photo(uuid);
DROP FUNCTION IF EXISTS public.admin_list_checkin_photos();
DROP FUNCTION IF EXISTS public.admin_get_checkin_photo(uuid);
DROP FUNCTION IF EXISTS public.admin_review_checkin_photo(uuid, boolean, text);
DROP TABLE IF EXISTS public.checkin_photos;
DROP TABLE IF EXISTS public.checkin_photo_trash;
DROP FUNCTION IF EXISTS private.checkin_photo_trash_add();
DROP FUNCTION IF EXISTS private.checkin_photo_object_visible(text);
DROP FUNCTION IF EXISTS private.can_see_checkin_photo(uuid, uuid);
DROP FUNCTION IF EXISTS private.checkin_photo_refusal(uuid, uuid, timestamptz);
DROP FUNCTION IF EXISTS private.guard_checkin_photo_report();
DROP FUNCTION IF EXISTS private.checkin_photo_cleanup(timestamptz);

DO $ct$
DECLARE v_def text; v_vals text[];
BEGIN
  IF EXISTS (SELECT 1 FROM public.content_reports WHERE content_type = 'checkin_photo') THEN
    RAISE NOTICE 'content_reports keeps checkin_photo: reports of that type exist';
  ELSE
    SELECT pg_get_constraintdef(oid) INTO v_def FROM pg_constraint WHERE conname = 'content_reports_content_type_check' AND conrelid = 'public.content_reports'::regclass;
    SELECT array_agg(m[1] ORDER BY n) INTO v_vals FROM regexp_matches(v_def, '''([a-z_]+)''::text', 'g') WITH ORDINALITY AS r(m, n);
    EXECUTE format('ALTER TABLE public.content_reports DROP CONSTRAINT content_reports_content_type_check, '
                   'ADD CONSTRAINT content_reports_content_type_check CHECK (content_type = ANY (ARRAY[%s]))',
                   (SELECT string_agg(quote_literal(v) || '::text', ', ' ORDER BY n) FROM unnest(array_remove(v_vals, 'checkin_photo')) WITH ORDINALITY AS u(v, n)));
  END IF;
END $ct$;

DELETE FROM public.schema_migrations_applied WHERE filename = '20261344_checkin_photos.sql';

--- verification:begin
DO $chk$
DECLARE
  r record;
BEGIN
  IF to_regclass('public.checkin_photos') IS NOT NULL OR to_regclass('public.checkin_photo_trash') IS NOT NULL
     OR EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                 WHERE n.nspname IN ('public','private') AND p.proname ~ '(checkin_photo|checkin_faces)')
     OR EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'checkin_photos_select')
     OR EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'checkin-photo-cleanup')
     OR EXISTS (SELECT 1 FROM public.data_jobs WHERE key = 'checkin-photo-cleanup') THEN
    RAISE EXCEPTION '1347: something of 20261344 is left';
  END IF;
  FOR r IN SELECT * FROM (VALUES ('public.auto_hide_reported_content()', '0086880ee1dd279cc27ed29275904e37'),
      ('public.admin_moderate_report(uuid,text,text)', 'd16c15b95b0fb0ec8e81162e8309d2a3'), ('public.admin_content_author(text,uuid)', 'a6035824be3d55b9491b72c6b1dd1d83')) x(fn, repo) LOOP
    IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = to_regprocedure(r.fn)) IS DISTINCT FROM r.repo THEN
      RAISE EXCEPTION '1347: % was not restored', r.fn;
    END IF;
  END LOOP;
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
VALUES ('20261347_undo_checkin_photos.sql', '6c7dcb2661ef50cf2931d36e4d644dfe0836f00e80ed986b544dbc0d673b03d4')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;
RESET ROLE;
NOTIFY pgrst, 'reload schema';
