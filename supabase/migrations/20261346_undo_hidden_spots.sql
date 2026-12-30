-- ledger:undo-of 20261345_hidden_spots.sql
-- ═══════════════════════════════════════════════════════════════════════════
-- 20261346 — undo of 20261345 (hidden spots). HELD: apply only to take hidden spots out again.
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Restores check_in, get_checkin_feed, explore_category_counts, private.can_see_checkin_photo and private.grant_ticket to their
-- previous text, drops
-- the places_hide_secret policy, the hidden functions and public.hidden_spots, and removes 20261345 from the ledger.
--
-- IT REFUSES: while the hidden switch is 'testers' or 'on'; while ANY hidden_spots row exists (with the table gone a place that
-- was never public would appear by name). Remove each spot through Admin first (admin_remove_hidden_spot); for one that was
-- never public, first set its place to another status than active, and keep it that way if it must stay unseen.
-- Undo order of the group: 20261346, 47, 48, 49, 50.
-- ═══════════════════════════════════════════════════════════════════════════
SET ROLE postgres;
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $pre$
DECLARE
  r record;
  v_mode text;
  v_md5 text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261345_hidden_spots.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261345_hidden_spots.sql is not recorded in the ledger. Nothing applied.';
  END IF;
  SELECT mode INTO v_mode FROM public.checkin_part_settings WHERE part = 'hidden' FOR UPDATE;
  IF v_mode IS DISTINCT FROM 'off' THEN
    RAISE EXCEPTION 'REFUSING: the hidden spots switch is not off. Switch it off in Admin first. Nothing applied.';
  END IF;
  LOCK TABLE public.hidden_spots IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM public.hidden_spots) THEN
    RAISE EXCEPTION 'REFUSING: hidden spots exist. Remove each through Admin first (admin_remove_hidden_spot; a spot that was never public needs its place taken off active first). Nothing applied.';
  END IF;
  FOR r IN SELECT * FROM (VALUES
      ('public.check_in(uuid,double precision,double precision,double precision)', '831bf4053a0e41bf2e95f6129188bc3b'),
      ('public.get_checkin_feed(uuid,timestamptz,uuid,integer,text)', 'b00346fd657b6bb0115673f7ac1bb413'),
      ('public.explore_category_counts()', '4131007f9b50b05e597b1e13e3177e18'),
      ('private.can_see_checkin_photo(uuid,uuid)', '849e185c1048942281cb5ab4bdd0f392'),
      ('private.grant_ticket(uuid,text,timestamptz)', 'f42332b85f0a616702769dffd3fb7f1c')) v(sig, md5) LOOP
    SELECT md5(p.prosrc) INTO v_md5 FROM pg_proc p WHERE p.oid = to_regprocedure(r.sig);
    IF v_md5 IS DISTINCT FROM r.md5 THEN
      RAISE EXCEPTION 'REFUSING: % is not the body 20261345 wrote (found md5 %, expected %): something replaced it since. Nothing applied.',
        r.sig, COALESCE(v_md5, '(function missing)'), r.md5;
    END IF;
  END LOOP;
END $pre$;

DROP POLICY IF EXISTS places_hide_secret ON public.places;

CREATE OR REPLACE FUNCTION public.check_in(p_place_id uuid, p_lat double precision,
                                           p_lng double precision, p_accuracy double precision)
 RETURNS TABLE(checkin_id uuid, created_at timestamptz, already boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_me    uuid := auth.uid();
  v_prof  profiles%ROWTYPE;
  v_place places%ROWTYPE;
BEGIN
  IF v_me IS NULL OR is_anonymous_session() THEN
    RAISE EXCEPTION 'AUTH_REQUIRED';
  END IF;
  v_prof := checkin_guard_person(v_me);

  SELECT * INTO v_place FROM places
   WHERE id = p_place_id AND status = 'active' AND hidden_at IS NULL
     AND latitude IS NOT NULL AND longitude IS NOT NULL
     -- organiser (20261290)
     AND (category IS DISTINCT FROM 'venue' OR public.can_see_nightlife());
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PLACE_NOT_FOUND';
  END IF;

  RETURN QUERY SELECT * FROM checkin_write(v_me, v_prof.display_name, p_place_id, NULL,
    v_place.latitude, v_place.longitude, p_lat, p_lng, p_accuracy);
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_checkin_feed(
  p_place_id        uuid        DEFAULT NULL,
  p_before_at       timestamptz DEFAULT NULL,
  p_before_id       uuid        DEFAULT NULL,
  p_limit           integer     DEFAULT 20,
  p_google_place_id text        DEFAULT NULL
)
 RETURNS TABLE(checkin_id uuid, created_at timestamptz, place_id uuid, place_name text,
               place_name_i18n jsonb, place_category text, display_name text,
               avatar_url text, is_mine boolean, google_place_id text)
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_me uuid := auth.uid();
BEGIN
  IF v_me IS NULL OR is_anonymous_session() THEN
    RAISE EXCEPTION 'AUTH_REQUIRED';
  END IF;

  RETURN QUERY
  SELECT c.id, c.created_at, pl.id, pl.name, pl.name_i18n, pl.category,
         c.display_name_snapshot, p.avatar_url, (c.user_id = v_me), c.google_place_id
    FROM checkins c
    JOIN profiles p ON p.id = c.user_id
    LEFT JOIN places pl ON pl.id = c.place_id
   WHERE (c.google_place_id IS NOT NULL OR (pl.status = 'active' AND pl.hidden_at IS NULL))
     -- organiser (20261290)
     AND (pl.id IS NULL OR pl.category IS DISTINCT FROM 'venue' OR public.can_see_nightlife())
     AND (p_place_id IS NULL OR c.place_id = p_place_id)
     AND (p_google_place_id IS NULL OR c.google_place_id = p_google_place_id)
     AND (p_before_at IS NULL OR c.created_at < p_before_at
          OR (c.created_at = p_before_at AND c.id < p_before_id))
     AND (
       c.user_id = v_me
       OR (    p.checkins_public IS TRUE
           AND p.display_name IS NOT NULL
           AND (p.ugc_banned_until IS NULL OR p.ugc_banned_until <= now())
           AND NOT EXISTS (
             SELECT 1 FROM blocks b
              WHERE (b.blocker_id = v_me AND b.blocked_id = c.user_id)
                 OR (b.blocker_id = c.user_id AND b.blocked_id = v_me)))
     )
   ORDER BY c.created_at DESC, c.id DESC
   LIMIT least(greatest(coalesce(p_limit, 20), 1), 50);
END;
$function$;

CREATE OR REPLACE FUNCTION public.explore_category_counts()
RETURNS TABLE(category text, n bigint)
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  -- organiser (20261290)
  SELECT category, count(*) FROM places WHERE status = 'active' AND (category IS DISTINCT FROM 'venue' OR public.can_see_nightlife()) GROUP BY category;
$$;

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

-- the 20261342 body, byte for byte
CREATE OR REPLACE FUNCTION private.grant_ticket(p_checkin_id uuid, p_source text, p_now timestamptz DEFAULT now())
  RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  c      record;
  v_mode text;
  v_test boolean;
  v_week date;
  v_n    integer := 0;
BEGIN
  IF p_source IS NULL OR p_source NOT IN ('checkin','question') THEN
    RAISE EXCEPTION 'BAD_SOURCE';
  END IF;
  SELECT k.user_id, k.place_id, k.checked_in_on INTO c FROM public.checkins k WHERE k.id = p_checkin_id;
  IF NOT FOUND OR c.place_id IS NULL THEN RETURN 0; END IF;   -- Google places earn nothing
  v_mode := private.part_mode(c.user_id, 'draw');
  IF v_mode = 'off' THEN RETURN 0; END IF;
  v_test := v_mode = 'test';
  v_week := private.cyprus_week_start(c.checked_in_on);
  IF NOT v_test AND NOT EXISTS (SELECT 1 FROM public.checkin_part_settings s
                                 WHERE s.part = 'draw' AND s.live_from IS NOT NULL AND v_week >= s.live_from) THEN
    RETURN 0;
  END IF;

  PERFORM pg_advisory_xact_lock_shared(hashtext('ada.draw_week'), hashtext(v_week::text || v_test::text));
  IF NOT EXISTS (SELECT 1 FROM public.draw_weeks w
                  WHERE w.week_start = v_week AND w.is_test = v_test AND w.published_at IS NOT NULL AND w.outcome IS NULL) THEN
    RETURN 0;
  END IF;
  IF private.draw_eligibility(c.user_id, v_test, p_now) NOT IN ('ok_self','ok_guardian') THEN RETURN 0; END IF;

  PERFORM pg_advisory_xact_lock(hashtext('ada.draw_user'), hashtext(c.user_id::text));
  IF p_source = 'checkin' THEN
    IF (SELECT count(*) FROM public.draw_tickets t JOIN public.checkins k ON k.id = t.checkin_id
         WHERE t.user_id = c.user_id AND t.source = 'checkin' AND t.is_test = v_test AND k.checked_in_on = c.checked_in_on)
       >= (private.draw_limits() ->> 'tickets_per_day')::int THEN
      RETURN 0;
    END IF;
    INSERT INTO public.draw_tickets (user_id, checkin_id, week_start, source, slot, is_test)
    VALUES (c.user_id, p_checkin_id, v_week, 'checkin', 1, v_test)
    ON CONFLICT (checkin_id, source, slot) DO NOTHING;
  ELSE
    -- No check-in ticket, no bonus: otherwise the daily cap leaks.
    IF NOT EXISTS (SELECT 1 FROM public.draw_tickets t WHERE t.checkin_id = p_checkin_id AND t.source = 'checkin' AND t.is_test = v_test) THEN
      RETURN 0;
    END IF;
    INSERT INTO public.draw_tickets (user_id, checkin_id, week_start, source, slot, is_test)
    SELECT c.user_id, p_checkin_id, v_week, 'question', s::smallint, v_test
      FROM generate_series(1, (private.draw_limits() ->> 'bonus_tickets')::int) AS s
    ON CONFLICT (checkin_id, source, slot) DO NOTHING;
  END IF;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$fn$;

DROP FUNCTION IF EXISTS public.hidden_google_place_ids(uuid);
DROP FUNCTION IF EXISTS public.admin_list_hidden_spots();
DROP FUNCTION IF EXISTS public.admin_remove_hidden_spot(uuid);
DROP FUNCTION IF EXISTS public.admin_set_hidden_spot_active(uuid,boolean);
DROP FUNCTION IF EXISTS public.admin_approve_hidden_spot(uuid);
DROP FUNCTION IF EXISTS public.admin_set_hidden_spot(uuid,jsonb);
DROP FUNCTION IF EXISTS public.admin_hidden_spot_nearby(uuid);
DROP FUNCTION IF EXISTS public.check_in_hidden(uuid,double precision,double precision,double precision);
DROP FUNCTION IF EXISTS public.get_my_opened_spots();
DROP FUNCTION IF EXISTS public.get_hidden_pins(text);
DROP FUNCTION IF EXISTS private.hidden_spot_neighbours(uuid);
DROP FUNCTION IF EXISTS private.hidden_spot_kind_refusal(uuid);
DROP FUNCTION IF EXISTS private.hidden_closed_ids();
DROP FUNCTION IF EXISTS private.hidden_closed_ids_for(uuid);
DROP TABLE IF EXISTS public.hidden_spots;

DELETE FROM public.schema_migrations_applied WHERE filename = '20261345_hidden_spots.sql';

--- verification:begin
DO $verify$
DECLARE
  r record;
BEGIN
  IF to_regclass('public.hidden_spots') IS NOT NULL
     OR EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'places' AND policyname = 'places_hide_secret')
     OR EXISTS (SELECT 1 FROM unnest(ARRAY['private.hidden_closed_ids_for(uuid)', 'private.hidden_closed_ids()', 'private.hidden_spot_kind_refusal(uuid)', 'private.hidden_spot_neighbours(uuid)', 'public.get_hidden_pins(text)', 'public.get_my_opened_spots()', 'public.check_in_hidden(uuid,double precision,double precision,double precision)', 'public.admin_hidden_spot_nearby(uuid)', 'public.admin_set_hidden_spot(uuid,jsonb)', 'public.admin_approve_hidden_spot(uuid)', 'public.admin_set_hidden_spot_active(uuid,boolean)', 'public.admin_remove_hidden_spot(uuid)', 'public.admin_list_hidden_spots()', 'public.hidden_google_place_ids(uuid)']) s WHERE to_regprocedure(s) IS NOT NULL) THEN
    RAISE EXCEPTION 'VERIFY: something of 20261345 is still there';
  END IF;
  FOR r IN SELECT * FROM (VALUES
      ('public.check_in(uuid,double precision,double precision,double precision)', '9e09e0286611d1c1c51c76c57c97ed90'),
      ('public.get_checkin_feed(uuid,timestamptz,uuid,integer,text)', 'a1528b1666f2981645170bcaeb2c94fd'),
      ('public.explore_category_counts()', '4c6c7b5fbe17326d27718561d381bb4c'),
      ('private.can_see_checkin_photo(uuid,uuid)', '4931f30e7e04918741b02f64899a9395'),
      ('private.grant_ticket(uuid,text,timestamptz)', '36ce68cede298da93c4e75ab01ae8734')) v(sig, md5) LOOP
    IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = to_regprocedure(r.sig)) IS DISTINCT FROM r.md5 THEN
      RAISE EXCEPTION 'VERIFY: % is not restored', r.sig;
    END IF;
  END LOOP;
END $verify$;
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
VALUES ('20261346_undo_hidden_spots.sql', '927c4d62c6a5d7b4c63a02476953bb4a629c408468f9c7fae081315b9aaff242')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;
RESET ROLE;
NOTIFY pgrst, 'reload schema';
