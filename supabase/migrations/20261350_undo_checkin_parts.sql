-- ═══════════════════════════════════════════════════════════════════════════
-- 20261350 — UNDO of 20261341 (Cyprus day, verified_at, the switches of the four parts)
-- ═══════════════════════════════════════════════════════════════════════════
-- ledger:undo-of 20261341_checkin_parts.sql
--
-- ⚠ HELD: NEVER APPLIED, NOT PART OF A RELEASE. Written and kept so that taking 20261341 back out is ONE approval. Apply it only on Berke's explicit go.
--
-- WHAT IT DOES: puts checkin_write back to its 20261093 body, byte for byte; drops the two tables, the functions, the two Cyprus helpers and checkins.verified_at;
--   deletes the ledger row of 20261341 in the same transaction (so it can be applied again).
-- WHAT COMES BACK: a winter check-in between 23:00 and 23:59 Cyprus time is filed as tomorrow again.
-- WHAT IS LOST: the tester list, the switch modes and every verified_at value. No check-in row is removed or changed otherwise.
-- ORDER: the undo files of this group run last in, first out. It refuses while 20261342, 20261343, 20261344 or 20261345 is still recorded.
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $pre$
DECLARE
  v_later text;
  v_md5   text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261341_checkin_parts.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261341_checkin_parts.sql is not recorded in the ledger, there is nothing to undo. Nothing applied.';
  END IF;
  SELECT string_agg(filename, ', ' ORDER BY filename) INTO v_later FROM public.schema_migrations_applied
   WHERE filename IN ('20261342_checkin_draw.sql','20261343_checkin_questions.sql','20261344_checkin_photos.sql','20261345_hidden_spots.sql');
  IF v_later IS NOT NULL THEN
    RAISE EXCEPTION 'REFUSING: undo the later files first (still applied: %). Nothing applied.', v_later;
  END IF;
  SELECT md5(p.prosrc) INTO v_md5 FROM pg_proc p WHERE p.oid = to_regprocedure('public.checkin_write(uuid,text,uuid,text,double precision,double precision,double precision,double precision,double precision)');
  IF v_md5 IS DISTINCT FROM '3553ff42ea4d4ac0e35111b47242b0d1' THEN
    RAISE EXCEPTION 'REFUSING: public.checkin_write is not the 20261341 body (live md5 %, expected %). Nothing applied.', COALESCE(v_md5, '(function missing)'), '3553ff42ea4d4ac0e35111b47242b0d1';
  END IF;
  PERFORM set_config('ada.m1350_acl', (SELECT p.proowner::regrole::text || ' ' || COALESCE(p.proacl::text, 'default') FROM pg_proc p WHERE p.oid = to_regprocedure('public.checkin_write(uuid,text,uuid,text,double precision,double precision,double precision,double precision,double precision)')), true);
END $pre$;

-- checkin_write: the 20261093 body, byte for byte
CREATE OR REPLACE FUNCTION public.checkin_write(
  p_user_id uuid, p_display_name text, p_place_id uuid, p_google_place_id text,
  p_place_lat double precision, p_place_lng double precision,
  p_lat double precision, p_lng double precision, p_accuracy double precision)
 RETURNS TABLE(checkin_id uuid, created_at timestamptz, already boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_day  date := (now() AT TIME ZONE 'Europe/Istanbul')::date;
  v_prev record;
  v_id   uuid;
BEGIN
  -- BETWEEN rejects NaN and ±Infinity (NaN sorts above every number in Postgres).
  IF p_lat IS NULL OR p_lng IS NULL OR p_lat NOT BETWEEN -90 AND 90 OR p_lng NOT BETWEEN -180 AND 180 THEN
    RAISE EXCEPTION 'BAD_FIX';
  END IF;
  IF p_accuracy IS NULL OR NOT (p_accuracy > 0 AND p_accuracy <= 50) THEN
    RAISE EXCEPTION 'LOW_ACCURACY';
  END IF;
  IF metres_between(p_lat, p_lng, p_place_lat, p_place_lng) > 150 THEN
    RAISE EXCEPTION 'TOO_FAR';
  END IF;

  -- Already here today: not an error, and not subject to the cap or the travel check.
  SELECT c.id, c.created_at INTO v_prev FROM checkins c
   WHERE c.user_id = p_user_id AND c.checked_in_on = v_day
     AND c.place_id IS NOT DISTINCT FROM p_place_id
     AND c.google_place_id IS NOT DISTINCT FROM p_google_place_id;
  IF FOUND THEN
    RETURN QUERY SELECT v_prev.id, v_prev.created_at, true;
    RETURN;
  END IF;

  IF (SELECT count(*) FROM checkins c WHERE c.user_id = p_user_id AND c.checked_in_on = v_day) >= 30 THEN
    RAISE EXCEPTION 'DAILY_LIMIT';
  END IF;

  -- Impossible travel, from the PREVIOUS check-in's PLACE (no device coordinates are stored).
  -- LEFT JOINs: the previous one may be a Google place, whose position is its pin if one is
  -- still cached (none for a pharmacy or after the purge → that comparison is skipped, never
  -- the next-older row). The 1 km floor: two places near one spot never refuse each other.
  SELECT c.created_at, coalesce(pl.latitude, gp.latitude) AS latitude, coalesce(pl.longitude, gp.longitude) AS longitude
    INTO v_prev
    FROM checkins c
    LEFT JOIN places pl ON pl.id = c.place_id
    LEFT JOIN google_place_pins gp ON gp.google_place_id = c.google_place_id
   WHERE c.user_id = p_user_id
   ORDER BY c.created_at DESC
   LIMIT 1;
  IF FOUND AND v_prev.latitude IS NOT NULL AND v_prev.longitude IS NOT NULL THEN
    DECLARE
      v_d double precision := metres_between(v_prev.latitude, v_prev.longitude, p_place_lat, p_place_lng);
      v_s double precision := greatest(extract(epoch FROM now() - v_prev.created_at), 1);
    BEGIN
      IF v_d > 1000 AND v_d / v_s > 150 / 3.6 THEN
        RAISE EXCEPTION 'TOO_FAST';
      END IF;
    END;
  END IF;

  INSERT INTO checkins (user_id, place_id, google_place_id, checked_in_on, display_name_snapshot)
  VALUES (p_user_id, p_place_id, p_google_place_id, v_day, p_display_name)
  ON CONFLICT DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN   -- lost a same-day race to a concurrent call: report the winner
    RETURN QUERY SELECT c.id, c.created_at, true FROM checkins c
      WHERE c.user_id = p_user_id AND c.checked_in_on = v_day
        AND c.place_id IS NOT DISTINCT FROM p_place_id
        AND c.google_place_id IS NOT DISTINCT FROM p_google_place_id;
    RETURN;
  END IF;
  RETURN QUERY SELECT c.id, c.created_at, false FROM checkins c WHERE c.id = v_id;
END;
$function$;

DROP FUNCTION public.admin_get_checkin_parts();
DROP FUNCTION public.admin_remove_checkin_tester(text);
DROP FUNCTION public.admin_add_checkin_tester(text);
DROP FUNCTION public.admin_set_checkin_part(text, text);
DROP FUNCTION public.get_my_checkin_parts();
DROP FUNCTION private.part_mode(uuid, text);
DROP TABLE public.checkin_testers;
DROP TABLE public.checkin_part_settings;
DROP FUNCTION private.cyprus_week_start(date);
DROP FUNCTION private.cyprus_day(timestamptz);
ALTER TABLE public.checkins DROP COLUMN verified_at;

DELETE FROM public.schema_migrations_applied WHERE filename = '20261341_checkin_parts.sql';

-- verification:begin
DO $chk$
BEGIN
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = to_regprocedure('public.checkin_write(uuid,text,uuid,text,double precision,double precision,double precision,double precision,double precision)')) IS DISTINCT FROM '5d4ae51ca6b607b5f25d91a2e079316c' THEN
    RAISE EXCEPTION 'UNDO: checkin_write is not the 20261093 body.';
  END IF;
  IF (SELECT p.proowner::regrole::text || ' ' || COALESCE(p.proacl::text, 'default') FROM pg_proc p WHERE p.oid = to_regprocedure('public.checkin_write(uuid,text,uuid,text,double precision,double precision,double precision,double precision,double precision)'))
     IS DISTINCT FROM current_setting('ada.m1350_acl', true) THEN
    RAISE EXCEPTION 'UNDO: the owner or the grants of checkin_write changed.';
  END IF;
  IF to_regclass('public.checkin_testers') IS NOT NULL OR to_regclass('public.checkin_part_settings') IS NOT NULL
     OR to_regprocedure('private.part_mode(uuid,text)') IS NOT NULL OR to_regprocedure('private.cyprus_day(timestamptz)') IS NOT NULL
     OR to_regprocedure('public.get_my_checkin_parts()') IS NOT NULL
     OR EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.checkins'::regclass AND attname = 'verified_at' AND NOT attisdropped) THEN
    RAISE EXCEPTION 'UNDO: an object of 20261341 is still there.';
  END IF;
END $chk$;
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
VALUES ('20261350_undo_checkin_parts.sql', 'a97fd1f656aa5e1fc764e7f0727ff9f7ee14a10134435e8c71f4f9087549d0e9')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

NOTIFY pgrst, 'reload schema';
