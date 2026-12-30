-- ═══════════════════════════════════════════════════════════════════════════
-- 20261349 — UNDO of 20261342 (tickets, the weekly draw, the guardian link)
-- ═══════════════════════════════════════════════════════════════════════════
-- ledger:undo-of 20261342_checkin_draw.sql
--
-- ⚠ HELD: NEVER APPLIED, NOT PART OF A RELEASE. Written and kept so that taking 20261342 back out is ONE approval. Apply it only on Berke's explicit go.
--
-- WHAT IT DOES: puts checkin_write back to its 20261341 body, byte for byte; removes the two cron jobs and their data_jobs rows; drops the trigger on
--   profiles, the twelve tables and the functions of 20261342; deletes the ledger row of 20261342 in the same transaction (so it can be applied again).
-- WHAT IS LOST: test tickets, test prizes and results, entrants, guardian links and their consent records, age flags, cooldowns.
-- WHAT STAYS: every check-in; notifications already sent; the three extra values in notifications_type_check (rows of those types may exist).
-- IT REFUSES: while the draw switch is 'on'; once a real (not test) ticket or draw result exists; while 20261343, 20261344 or 20261345 is recorded.
--   With a real draw on record, turn the switch off instead: that stops everything and keeps the records.
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $pre$
DECLARE
  v_later text;
  v_md5   text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261342_checkin_draw.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261342_checkin_draw.sql is not recorded in the ledger, there is nothing to undo. Nothing applied.';
  END IF;
  SELECT string_agg(filename, ', ' ORDER BY filename) INTO v_later FROM public.schema_migrations_applied
   WHERE filename IN ('20261343_checkin_questions.sql','20261344_checkin_photos.sql','20261345_hidden_spots.sql');
  IF v_later IS NOT NULL THEN
    RAISE EXCEPTION 'REFUSING: undo the later files first (still applied: %). Nothing applied.', v_later;
  END IF;
  SELECT md5(p.prosrc) INTO v_md5 FROM pg_proc p WHERE p.oid = to_regprocedure('public.checkin_write(uuid,text,uuid,text,double precision,double precision,double precision,double precision,double precision)');
  IF v_md5 IS DISTINCT FROM '5bb42eb38a15f368f2e2966ff5294659' THEN
    RAISE EXCEPTION 'REFUSING: public.checkin_write is not the 20261342 body (live md5 %, expected %). Nothing applied.', COALESCE(v_md5, '(function missing)'), '5bb42eb38a15f368f2e2966ff5294659';
  END IF;
  -- Hold the switch and the tables a real draw would write, so none can appear between this check and the drop.
  PERFORM 1 FROM public.checkin_part_settings s WHERE s.part = 'draw' FOR UPDATE;
  LOCK TABLE public.draw_tickets, public.draw_log IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM public.checkin_part_settings s WHERE s.part = 'draw' AND s.mode = 'on') THEN
    RAISE EXCEPTION 'REFUSING: the draw is on. Nothing applied.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.draw_tickets t WHERE NOT t.is_test) OR EXISTS (SELECT 1 FROM public.draw_log l WHERE NOT l.is_test) THEN
    RAISE EXCEPTION 'REFUSING: real tickets or a real draw result exist, this file would delete them. Nothing applied.';
  END IF;
  PERFORM set_config('ada.m1349_acl', (SELECT p.proowner::regrole::text || ' ' || COALESCE(p.proacl::text, 'default') FROM pg_proc p WHERE p.oid = to_regprocedure('public.checkin_write(uuid,text,uuid,text,double precision,double precision,double precision,double precision,double precision)')), true);
END $pre$;

-- checkin_write: the 20261341 body, byte for byte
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
  v_day  date := private.cyprus_day(now());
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
    UPDATE checkins c SET verified_at = now() WHERE c.id = v_prev.id;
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

  INSERT INTO checkins (user_id, place_id, google_place_id, checked_in_on, display_name_snapshot, verified_at)
  VALUES (p_user_id, p_place_id, p_google_place_id, v_day, p_display_name, now())
  ON CONFLICT DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN   -- lost a same-day race to a concurrent call: report the winner
    RETURN QUERY UPDATE checkins c SET verified_at = now()
      WHERE c.user_id = p_user_id AND c.checked_in_on = v_day
        AND c.place_id IS NOT DISTINCT FROM p_place_id
        AND c.google_place_id IS NOT DISTINCT FROM p_google_place_id
      RETURNING c.id, c.created_at, true;
    RETURN;
  END IF;
  RETURN QUERY SELECT c.id, c.created_at, false FROM checkins c WHERE c.id = v_id;
END;
$function$;

SELECT cron.unschedule('weekly-draw')  WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'weekly-draw');
SELECT cron.unschedule('draw-cleanup') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'draw-cleanup');
DELETE FROM public.data_jobs WHERE key IN ('weekly-draw','draw-cleanup');

DROP TRIGGER draw_note_birthdate ON public.profiles;
DROP TABLE public.guardian_links;
DROP TABLE public.guardian_invites;
DROP TABLE public.guardian_attempts;
DROP TABLE public.guardian_pause;
DROP TABLE public.draw_wins;
DROP TABLE public.draw_log;
DROP TABLE public.draw_weeks;
DROP TABLE public.draw_tickets;
DROP TABLE public.draw_ticket_misses;
DROP TABLE public.draw_entrants;
DROP TABLE public.draw_cooldowns;
DROP TABLE public.draw_age_flags;
DROP FUNCTION private.draw_log_append_only();
DROP FUNCTION public.draw_notify(uuid,text,text);
DROP FUNCTION private.draw_tell_admins(text);
DROP FUNCTION private.draw_limits();
DROP FUNCTION private.draw_account_open(uuid,timestamptz);
DROP FUNCTION private.draw_age_flagged(uuid);
DROP FUNCTION private.draw_self_adult(uuid,timestamptz);
DROP FUNCTION private.draw_valid_guardian(uuid,timestamptz);
DROP FUNCTION private.draw_eligibility(uuid,boolean,timestamptz);
DROP FUNCTION private.draw_family(uuid);
DROP FUNCTION private.grant_ticket(uuid,text,timestamptz);
DROP FUNCTION private.draw_index(bigint,bigint);
DROP FUNCTION private.random48();
DROP FUNCTION private.run_weekly_draw(date,boolean,timestamptz);
DROP FUNCTION private.draw_job(timestamptz);
DROP FUNCTION private.draw_cleanup(timestamptz);
DROP FUNCTION private.draw_note_birthdate();
DROP FUNCTION private.draw_link_deleted();
DROP FUNCTION private.draw_caller();
DROP FUNCTION private.draw_status(uuid,uuid,text,timestamptz);
DROP FUNCTION private.draw_my_prize(uuid,text,timestamptz);
DROP FUNCTION private.guardian_gate(uuid,timestamptz);
DROP FUNCTION private.guardian_adult_problem(uuid,timestamptz);
DROP FUNCTION private.guardian_create_code(uuid,timestamptz);
DROP FUNCTION private.guardian_claim(uuid,text,text,timestamptz);
DROP FUNCTION private.guardian_confirm(uuid,boolean,timestamptz);
DROP FUNCTION private.guardian_end(uuid,uuid,timestamptz);
DROP FUNCTION private.guardian_mine(uuid,timestamptz);
DROP FUNCTION private.draw_save_week(uuid,date,boolean,jsonb,text,date,timestamptz);
DROP FUNCTION private.draw_publish_week(uuid,date,boolean,timestamptz);
DROP FUNCTION private.draw_mark_used(uuid,text,timestamptz);
DROP FUNCTION public.get_draw_status(text);
DROP FUNCTION public.get_draw_rules();
DROP FUNCTION public.get_my_prize(text);
DROP FUNCTION public.mark_draw_prize_seen(uuid);
DROP FUNCTION public.join_draw(text);
DROP FUNCTION public.create_guardian_code();
DROP FUNCTION public.claim_guardian_code(text,text);
DROP FUNCTION public.confirm_guardian(boolean);
DROP FUNCTION public.end_guardian_link(uuid);
DROP FUNCTION public.get_my_guardian_links();
DROP FUNCTION public.admin_save_prize_week(date,boolean,jsonb,text,date);
DROP FUNCTION public.admin_publish_prize_week(date,boolean);
DROP FUNCTION public.admin_cancel_prize_week(date,boolean,text);
DROP FUNCTION public.admin_list_prize_weeks();
DROP FUNCTION public.admin_mark_prize_used(text);
DROP FUNCTION public.admin_cancel_prize_code(date,boolean);
DROP FUNCTION public.admin_run_test_draw(date);
DROP FUNCTION public.admin_list_draw_flags();
DROP FUNCTION public.admin_clear_draw_flag(uuid);
DROP FUNCTION public.admin_list_draw_misses();

DELETE FROM public.schema_migrations_applied WHERE filename = '20261342_checkin_draw.sql';

-- verification:begin
DO $chk$
BEGIN
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = to_regprocedure('public.checkin_write(uuid,text,uuid,text,double precision,double precision,double precision,double precision,double precision)')) IS DISTINCT FROM '3553ff42ea4d4ac0e35111b47242b0d1' THEN
    RAISE EXCEPTION 'UNDO: checkin_write is not the 20261341 body.';
  END IF;
  IF (SELECT p.proowner::regrole::text || ' ' || COALESCE(p.proacl::text, 'default') FROM pg_proc p WHERE p.oid = to_regprocedure('public.checkin_write(uuid,text,uuid,text,double precision,double precision,double precision,double precision,double precision)'))
     IS DISTINCT FROM current_setting('ada.m1349_acl', true) THEN
    RAISE EXCEPTION 'UNDO: the owner or the grants of checkin_write changed.';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(ARRAY['public.guardian_links','public.guardian_invites','public.guardian_attempts','public.guardian_pause','public.draw_wins','public.draw_log','public.draw_weeks','public.draw_tickets','public.draw_ticket_misses','public.draw_entrants','public.draw_cooldowns','public.draw_age_flags']) AS t(n) WHERE to_regclass(t.n) IS NOT NULL)
     OR EXISTS (SELECT 1 FROM unnest(ARRAY[
      'private.draw_log_append_only()',
      'public.draw_notify(uuid,text,text)',
      'private.draw_tell_admins(text)',
      'private.draw_limits()',
      'private.draw_account_open(uuid,timestamptz)',
      'private.draw_age_flagged(uuid)',
      'private.draw_self_adult(uuid,timestamptz)',
      'private.draw_valid_guardian(uuid,timestamptz)',
      'private.draw_eligibility(uuid,boolean,timestamptz)',
      'private.draw_family(uuid)',
      'private.grant_ticket(uuid,text,timestamptz)',
      'private.draw_index(bigint,bigint)',
      'private.random48()',
      'private.run_weekly_draw(date,boolean,timestamptz)',
      'private.draw_job(timestamptz)',
      'private.draw_cleanup(timestamptz)',
      'private.draw_note_birthdate()',
      'private.draw_link_deleted()',
      'private.draw_caller()',
      'private.draw_status(uuid,uuid,text,timestamptz)',
      'private.draw_my_prize(uuid,text,timestamptz)',
      'private.guardian_gate(uuid,timestamptz)',
      'private.guardian_adult_problem(uuid,timestamptz)',
      'private.guardian_create_code(uuid,timestamptz)',
      'private.guardian_claim(uuid,text,text,timestamptz)',
      'private.guardian_confirm(uuid,boolean,timestamptz)',
      'private.guardian_end(uuid,uuid,timestamptz)',
      'private.guardian_mine(uuid,timestamptz)',
      'private.draw_save_week(uuid,date,boolean,jsonb,text,date,timestamptz)',
      'private.draw_publish_week(uuid,date,boolean,timestamptz)',
      'private.draw_mark_used(uuid,text,timestamptz)',
      'public.get_draw_status(text)',
      'public.get_draw_rules()',
      'public.get_my_prize(text)',
      'public.mark_draw_prize_seen(uuid)',
      'public.join_draw(text)',
      'public.create_guardian_code()',
      'public.claim_guardian_code(text,text)',
      'public.confirm_guardian(boolean)',
      'public.end_guardian_link(uuid)',
      'public.get_my_guardian_links()',
      'public.admin_save_prize_week(date,boolean,jsonb,text,date)',
      'public.admin_publish_prize_week(date,boolean)',
      'public.admin_cancel_prize_week(date,boolean,text)',
      'public.admin_list_prize_weeks()',
      'public.admin_mark_prize_used(text)',
      'public.admin_cancel_prize_code(date,boolean)',
      'public.admin_run_test_draw(date)',
      'public.admin_list_draw_flags()',
      'public.admin_clear_draw_flag(uuid)',
      'public.admin_list_draw_misses()']) AS f(sig) WHERE to_regprocedure(f.sig) IS NOT NULL)
     OR EXISTS (SELECT 1 FROM cron.job WHERE jobname IN ('weekly-draw','draw-cleanup'))
     OR EXISTS (SELECT 1 FROM public.data_jobs WHERE key IN ('weekly-draw','draw-cleanup')) THEN
    RAISE EXCEPTION 'UNDO: an object of 20261342 is still there.';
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
VALUES ('20261349_undo_checkin_draw.sql', '0cad06d77037f3248d609b34480e7a2b8d11208aed194079f102e46a8c9e727d')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

NOTIFY pgrst, 'reload schema';
