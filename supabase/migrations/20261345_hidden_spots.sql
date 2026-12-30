-- ═══════════════════════════════════════════════════════════════════════════
-- 20261345 — hidden spots: the table, the one rule for places that stay closed, hidden check-in and pins (OFF)
-- ═══════════════════════════════════════════════════════════════════════════
--
-- ─── WHAT THIS ADDS ──────────────────────────────────────────────────────────
--   public.hidden_spots (one row per place; RLS on, no policy, no privilege for anyone). private.hidden_closed_ids_for(user) is
--   THE rule for which places are closed to a person; private.hidden_closed_ids() is the same for the caller. The RESTRICTIVE
--   SELECT policy places_hide_secret on public.places, and one condition each in check_in, get_checkin_feed,
--   explore_category_counts and private.can_see_checkin_photo, all read that rule. private.grant_ticket (the only maker of
--   tickets) gets one condition. New: get_hidden_pins, get_my_opened_spots,
--   check_in_hidden, six admin functions, hidden_google_place_ids (server only). No row and no switch is set by this file:
--   with the table empty every reader gets exactly what it got before (asserted below for anon and authenticated).
--
-- ─── THE RULE ────────────────────────────────────────────────────────────────
--   born_hidden (the place was not publicly readable when its spot was first saved): closed to everyone except admins and
--   openers, whatever is_active and the switch say. A tester gets only the pin until opening.
--   Already public: closed only while the spot is active AND the hidden switch is not 'off' for that person.
--   Opener = a signed-in non-guest with a check-in at the place. Delete the check-in and it is closed again.
--
-- ─── ONE STOP, ONE TICKET ────────────────────────────────────────────────────
--   One stop never gives two tickets when a hidden spot is involved. Two normal places are not touched.
--   1. admin_approve_hidden_spot and switching a spot on refuse (NEAR_TICKET_PLACE) when another place that can give a ticket
--      has its pin <= 300 m away: active, not hidden, with a pin, any category; or the place of another ACTIVE spot, whatever
--      that place's status. Saving a draft and switching off are never refused.
--   2. For a place added, activated or moved later: grant_ticket gives no check-in ticket (so no question bonus) when this
--      person already has one from the same Cyprus day at another place <= 300 m away (or a pin is missing) and one of the two
--      is a hidden spot for them (the closed rule's clause: born_hidden, or active with the hidden switch on for them).
--   WHAT IT LEAVES OPEN: it compares CURRENT pins and the current spots (a pin moved apart, a spot removed, or an already-public
--   spot switched off between two check-ins lifts it), only within one Cyprus day (a visit before midnight and one after give
--   two), and it does not take back a ticket already given.
--
-- ─── WHO CAN DO WHAT ─────────────────────────────────────────────────────────
--   signed out / guest   get_hidden_pins (position, hint, never name / category / photo / place id); empty while off.
--   signed-in person     the above, check_in_hidden, get_my_opened_spots (own only). Nothing on the table itself.
--   admin                sees closed places; the admin_* functions below.
--   service_role         hidden_google_place_ids(user) only. No privilege on the table.
--
-- ─── CONTRACT for app and server code ────────────────────────────────────────
--   get_hidden_pins(lang) -> (pin_id, latitude, longitude, opened, hint, osm_credit). osm_credit true = show the OSM credit.
--   check_in_hidden(pin_id, lat, lng, accuracy) -> (checkin_id, created_at, already, place_id, place_name, place_name_i18n,
--     place_category). Errors: AUTH_REQUIRED, PART_OFF, PIN_NOT_FOUND, then check_in's own.
--   get_my_opened_spots() -> (place_id, checkin_at).
--   admin_set_hidden_spot(place, data) data keys, each optional, only those given change: google_place_id, safety_method
--     ('desk' | 'visit'), safety_checked_on (date), signal ('unknown' | 'confirmed' | 'known_bad'), sells_nothing (boolean),
--     hint (object, full English language names), admin_note (string or null; trimmed, blank or null clears, 1 to 1000
--     characters). A change to any key but admin_note clears the approval and switches the spot off; changing only the note
--     updates only the note. The note is for admins: only admin_list_hidden_spots returns it.
--     -> {born_hidden, nearby:[{place_id,name,status,metres,gives_ticket}]}
--   admin_approve_hidden_spot(place), admin_set_hidden_spot_active(place, bool), admin_remove_hidden_spot(place),
--   admin_list_hidden_spots(), admin_hidden_spot_nearby(place).
--     Errors: ADMIN_ONLY, PLACE_NOT_FOUND, SPOT_NOT_FOUND, NO_PIN, BAD_FIELDS, GOOGLE_ID_TAKEN, SAFETY_NOT_CONFIRMED,
--     SIGNAL_BAD, SELLS_THINGS, HINT_INCOMPLETE, NOT_APPROVED, IS_MUSEUM_SITE, IS_ROUTE_STOP, IS_PARTNER_OR_VENUE,
--     HAS_EVENT, IS_HOME_PIN, NEAR_TICKET_PLACE (approve and switch-on only; the list shows it in kind_refusal when nothing
--     else is in the way; nearby rows and the save reply carry gives_ticket), WOULD_REVEAL (a born_hidden spot cannot be removed while its place is publicly active:
--     set the place to another status first).
--   google-places Edge Function (NOT changed here): after auth, call rpc hidden_google_place_ids({p_user: caller id}) with the
--     service role and (1) drop those ids from nearby results, (2) answer no name for them in details, (3) refuse checkin
--     for them as PLACE_NOT_FOUND. Guests pass their own id (never openers).
--
-- ─── APPLY ORDER ─────────────────────────────────────────────────────────────
--   After 20261290 and 20261341 to 20261344 (same run is fine, name order). Refuses if a function it replaces is not the text
--   it was written against. UNDO: 20261346_undo_hidden_spots.sql (held).
-- ═══════════════════════════════════════════════════════════════════════════
SET ROLE postgres;
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $pre$
DECLARE
  f text;
  v_md5 text;
  r record;
  v_n bigint;
BEGIN
  FOREACH f IN ARRAY ARRAY['20261290_events_organiser.sql','20261341_checkin_parts.sql','20261342_checkin_draw.sql',
                           '20261343_checkin_questions.sql','20261344_checkin_photos.sql'] LOOP
    IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = f) THEN
      RAISE EXCEPTION 'REFUSING: % is not recorded in the ledger. Nothing applied.', f;
    END IF;
  END LOOP;
  IF to_regprocedure('private.admin_gate()') IS NULL OR to_regprocedure('private.question_text_ok(jsonb,integer,boolean)') IS NULL
     OR to_regprocedure('private.question_lang(uuid,text)') IS NULL OR to_regprocedure('private.draw_caller()') IS NULL
     OR to_regprocedure('public.metres_between(double precision,double precision,double precision,double precision)') IS NULL
     OR to_regclass('public.home_strip_pin') IS NULL OR to_regclass('public.walking_legs') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: something this file builds on is missing. Nothing applied.';
  END IF;
  -- the replaced functions: the repo's latest text, or this file's own (a second apply)
  FOR r IN SELECT * FROM (VALUES
      ('public.check_in(uuid,double precision,double precision,double precision)', '9e09e0286611d1c1c51c76c57c97ed90', '831bf4053a0e41bf2e95f6129188bc3b'),
      ('public.get_checkin_feed(uuid,timestamptz,uuid,integer,text)', 'a1528b1666f2981645170bcaeb2c94fd', 'b00346fd657b6bb0115673f7ac1bb413'),
      ('public.explore_category_counts()', '4c6c7b5fbe17326d27718561d381bb4c', '4131007f9b50b05e597b1e13e3177e18'),
      ('private.can_see_checkin_photo(uuid,uuid)', '4931f30e7e04918741b02f64899a9395', '849e185c1048942281cb5ab4bdd0f392'),
      ('private.grant_ticket(uuid,text,timestamptz)', '36ce68cede298da93c4e75ab01ae8734', 'f42332b85f0a616702769dffd3fb7f1c')) v(sig, old_md5, new_md5) LOOP
    SELECT md5(p.prosrc) INTO v_md5 FROM pg_proc p WHERE p.oid = to_regprocedure(r.sig);
    IF v_md5 IS NULL OR v_md5 NOT IN (r.old_md5, r.new_md5) THEN
      RAISE EXCEPTION 'REFUSING: % is not the repo''s latest body (found md5 %, expected %). Nothing applied.',
        r.sig, COALESCE(v_md5, '(function missing)'), r.old_md5;
    END IF;
  END LOOP;
  -- what the two app roles read before the rule, compared after it (never printed)
  SET LOCAL ROLE anon;
  SELECT count(*) INTO v_n FROM public.places;
  RESET ROLE;
  SET LOCAL ROLE postgres;
  PERFORM set_config('ada.m1345_anon', v_n::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_n FROM public.places;
  SET LOCAL ROLE postgres;
  PERFORM set_config('ada.m1345_auth', v_n::text, true);
END $pre$;

-- ─── 1. The table ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.hidden_spots (
  place_id          uuid PRIMARY KEY REFERENCES public.places (id) ON DELETE CASCADE,
  pin_id            uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  is_active         boolean NOT NULL DEFAULT false,
  born_hidden       boolean NOT NULL,
  google_place_id   text UNIQUE CHECK (google_place_id ~ '^[A-Za-z0-9_-]{16,255}$'),
  safety_method     text CHECK (safety_method IN ('desk','visit')),
  safety_checked_on date,
  signal            text NOT NULL DEFAULT 'unknown' CHECK (signal IN ('unknown','confirmed','known_bad')),
  sells_nothing     boolean NOT NULL DEFAULT false,
  hint              jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (private.question_text_ok(hint, 300, false)),
  approved_at       timestamptz,
  approved_by       uuid REFERENCES public.profiles (id) ON DELETE SET NULL,
  added_by          uuid REFERENCES public.profiles (id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  admin_note        text CHECK (char_length(btrim(admin_note)) BETWEEN 1 AND 1000),
  CONSTRAINT hidden_spots_active CHECK (NOT is_active OR (approved_at IS NOT NULL AND safety_method IS NOT NULL AND safety_checked_on IS NOT NULL
    AND sells_nothing AND signal <> 'known_bad' AND private.question_text_ok(hint, 300, true)))
);
ALTER TABLE public.hidden_spots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.hidden_spots FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE public.hidden_spots IS 'Places shown only as a pin until you check in there. RLS on, no policy, no privilege: read and written by DEFINER functions only. born_hidden is set once by the server. 20261345.';

-- ─── 2. THE rule ─────────────────────────────────────────────────────────────
-- Never NULL and never raises: a policy on places reads it for everyone.
CREATE OR REPLACE FUNCTION private.hidden_closed_ids_for(p_uid uuid)
  RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
  SELECT COALESCE(array_agg(h.place_id), '{}'::uuid[])
    FROM public.hidden_spots h
   WHERE (h.born_hidden OR (h.is_active AND private.part_mode(p_uid, 'hidden') <> 'off'))
     AND NOT EXISTS (SELECT 1 FROM public.profiles me WHERE me.id = p_uid AND me.role = 'admin')
     AND NOT EXISTS (SELECT 1 FROM public.checkins c JOIN auth.users u ON u.id = c.user_id AND u.is_anonymous IS NOT TRUE
                      WHERE c.user_id = p_uid AND c.place_id = h.place_id)
$fn$;

CREATE OR REPLACE FUNCTION private.hidden_closed_ids()
  RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$ SELECT private.hidden_closed_ids_for(auth.uid()) $fn$;

DROP POLICY IF EXISTS places_hide_secret ON public.places;
CREATE POLICY places_hide_secret ON public.places AS RESTRICTIVE FOR SELECT TO authenticated, anon
  USING (NOT (id = ANY ((SELECT private.hidden_closed_ids())::uuid[])));

-- ─── 3. The four readers that skip row rules: one condition each ─────────────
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
     AND (category IS DISTINCT FROM 'venue' OR public.can_see_nightlife())
     -- hidden spots (20261345): a place that was never public is not found by id until it is open to you
     AND NOT EXISTS (SELECT 1 FROM public.hidden_spots h WHERE h.place_id = p_place_id AND h.born_hidden
                        AND h.place_id = ANY (private.hidden_closed_ids_for(v_me)));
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
     -- hidden spots (20261345)
     AND (pl.id IS NULL OR NOT (pl.id = ANY ((SELECT private.hidden_closed_ids_for(v_me))::uuid[])))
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
  SELECT category, count(*) FROM places WHERE status = 'active' AND (category IS DISTINCT FROM 'venue' OR public.can_see_nightlife())
     -- hidden spots (20261345)
     AND NOT (id = ANY ((SELECT private.hidden_closed_ids())::uuid[])) GROUP BY category;
$$;

CREATE OR REPLACE FUNCTION private.can_see_checkin_photo(p_photo_id uuid, p_uid uuid)
  RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
  SELECT COALESCE((
    SELECT CASE
      WHEN me.role IS NOT DISTINCT FROM 'admin' THEN true
      -- hidden spots (20261345)
      WHEN ph.place_id = ANY (private.hidden_closed_ids_for(p_uid)) THEN false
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

-- the 20261342 body with one condition: one stop, one ticket (header)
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
    -- hidden spots (20261345): one stop never gives two tickets when a hidden spot is involved. Same Cyprus day, another
    -- place, the two current pins not more than 300 m apart (a missing pin counts as too close; metres_between does not
    -- answer NULL for a NULL), and one of the two is a hidden spot for this person. The check-in stands; no ticket.
    IF EXISTS (SELECT 1 FROM public.draw_tickets t
                 JOIN public.checkins k ON k.id = t.checkin_id
                 LEFT JOIN public.places a ON a.id = k.place_id
                 LEFT JOIN public.places b ON b.id = c.place_id
                WHERE t.user_id = c.user_id AND t.source = 'checkin' AND t.is_test = v_test AND k.checked_in_on = c.checked_in_on
                  AND k.place_id IS DISTINCT FROM c.place_id
                  AND CASE WHEN a.latitude IS NULL OR a.longitude IS NULL OR b.latitude IS NULL OR b.longitude IS NULL THEN true
                           ELSE public.metres_between(a.latitude, a.longitude, b.latitude, b.longitude) <= 300 END
                  AND EXISTS (SELECT 1 FROM public.hidden_spots h WHERE h.place_id IN (k.place_id, c.place_id)
                                 AND (h.born_hidden OR (h.is_active AND private.part_mode(c.user_id, 'hidden') <> 'off')))) THEN
      RETURN 0;
    END IF;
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

-- ─── 4. Pins, opened spots, hidden check-in ──────────────────────────────────
CREATE OR REPLACE FUNCTION public.get_hidden_pins(p_lang text DEFAULT NULL)
  RETURNS TABLE(pin_id uuid, latitude double precision, longitude double precision, opened boolean, hint text, osm_credit boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
#variable_conflict use_column
DECLARE
  v_me uuid := auth.uid();
BEGIN
  IF private.part_mode(v_me, 'hidden') = 'off' THEN RETURN; END IF;
  RETURN QUERY
  SELECT h.pin_id, pl.latitude, pl.longitude,
         EXISTS (SELECT 1 FROM public.checkins c JOIN auth.users u ON u.id = c.user_id AND u.is_anonymous IS NOT TRUE
                  WHERE c.user_id = v_me AND c.place_id = h.place_id),
         COALESCE(NULLIF(h.hint ->> private.question_lang(v_me, p_lang), ''), h.hint ->> 'English'),
         COALESCE(pl.source = 'osm', false)
    FROM public.hidden_spots h
    JOIN public.places pl ON pl.id = h.place_id
   WHERE h.is_active AND pl.status = 'active' AND pl.hidden_at IS NULL AND pl.latitude IS NOT NULL AND pl.longitude IS NOT NULL
     AND (pl.category IS DISTINCT FROM 'venue' OR public.can_see_nightlife())
   ORDER BY h.pin_id;
END
$fn$;

CREATE OR REPLACE FUNCTION public.get_my_opened_spots()
  RETURNS TABLE(place_id uuid, checkin_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
#variable_conflict use_column
DECLARE
  v_me uuid := auth.uid();
BEGIN
  IF v_me IS NULL OR public.is_anonymous_session() OR private.part_mode(v_me, 'hidden') = 'off' THEN RETURN; END IF;
  RETURN QUERY
  SELECT h.place_id, min(c.created_at)
    FROM public.hidden_spots h
    JOIN public.checkins c ON c.place_id = h.place_id AND c.user_id = v_me
   WHERE h.is_active OR h.born_hidden
   GROUP BY h.place_id
   ORDER BY 2 DESC, 1;
END
$fn$;

CREATE OR REPLACE FUNCTION public.check_in_hidden(p_pin_id uuid, p_lat double precision, p_lng double precision, p_accuracy double precision)
  RETURNS TABLE(checkin_id uuid, created_at timestamptz, already boolean, place_id uuid, place_name text, place_name_i18n jsonb, place_category text)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $fn$
#variable_conflict use_column
DECLARE
  v_me    uuid := auth.uid();
  v_prof  profiles;
  v_place places;
BEGIN
  IF v_me IS NULL OR is_anonymous_session() THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF private.part_mode(v_me, 'hidden') = 'off' THEN RAISE EXCEPTION 'PART_OFF'; END IF;
  SELECT pl.* INTO v_place FROM public.hidden_spots h JOIN public.places pl ON pl.id = h.place_id
   WHERE h.pin_id = p_pin_id AND h.is_active AND pl.status = 'active' AND pl.hidden_at IS NULL
     AND pl.latitude IS NOT NULL AND pl.longitude IS NOT NULL
     AND (pl.category IS DISTINCT FROM 'venue' OR public.can_see_nightlife());
  IF NOT FOUND THEN RAISE EXCEPTION 'PIN_NOT_FOUND'; END IF;
  v_prof := checkin_guard_person(v_me);
  RETURN QUERY
  SELECT w.checkin_id, w.created_at, w.already, v_place.id, v_place.name, to_jsonb(v_place.name_i18n), v_place.category
    FROM checkin_write(v_me, v_prof.display_name, v_place.id, NULL, v_place.latitude, v_place.longitude, p_lat, p_lng, p_accuracy) w;
END
$fn$;

-- ─── 5. Admin ────────────────────────────────────────────────────────────────
-- What cannot be a hidden spot, in one place. NULL = nothing in the way. Asked again at save, approve and switch-on.
CREATE OR REPLACE FUNCTION private.hidden_spot_kind_refusal(p_place_id uuid)
  RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
  SELECT CASE
    WHEN p.official_visit IS NOT NULL THEN 'IS_MUSEUM_SITE'
    WHEN EXISTS (SELECT 1 FROM public.walking_route_stops s WHERE s.place_id = p.id)
      OR EXISTS (SELECT 1 FROM public.walking_legs l WHERE l.from_place_id = p.id OR l.to_place_id = p.id) THEN 'IS_ROUTE_STOP'
    WHEN p.category IS NOT DISTINCT FROM 'venue' OR p.provider_id IS NOT NULL OR p.featured_until > now() OR p.featured_requested_at IS NOT NULL
      OR EXISTS (SELECT 1 FROM public.place_claims c WHERE c.place_id = p.id AND c.status <> 'rejected')
      OR EXISTS (SELECT 1 FROM public.place_members m WHERE m.place_id = p.id)
      OR EXISTS (SELECT 1 FROM public.place_link_requests q WHERE q.place_id = p.id AND q.status <> 'rejected')
      OR EXISTS (SELECT 1 FROM public.place_link_codes k WHERE k.place_id = p.id AND k.used_at IS NULL AND k.revoked_at IS NULL AND k.expires_at > now())
      OR EXISTS (SELECT 1 FROM public.place_event_terms t WHERE t.place_id = p.id) THEN 'IS_PARTNER_OR_VENUE'
    WHEN EXISTS (SELECT 1 FROM public.events e WHERE e.place_id = p.id OR e.owner_place_id = p.id)
      OR EXISTS (SELECT 1 FROM public.event_submissions s WHERE s.place_id = p.id OR s.owner_place_id = p.id) THEN 'HAS_EVENT'
    WHEN EXISTS (SELECT 1 FROM public.home_strip_pin h WHERE h.kind = 'place' AND h.target_id = p.id
                    AND (h.ends_at IS NULL OR h.ends_at >= now())
                    AND (h.pin_date IS NULL OR h.pin_date >= private.cyprus_day(now()))) THEN 'IS_HOME_PIN'
  END
  FROM public.places p WHERE p.id = p_place_id
$fn$;

-- Every place with a pin within 300 m, and whether it can give a ticket: what check_in accepts for somebody (active, not hidden,
-- any category), or the place of another active spot. The one copy of that condition: the admin's list and both refusals read it.
CREATE OR REPLACE FUNCTION private.hidden_spot_neighbours(p_place_id uuid)
  RETURNS TABLE(place_id uuid, name text, status text, metres integer, gives_ticket boolean)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
  SELECT o.id, o.name, o.status, round(public.metres_between(p.latitude, p.longitude, o.latitude, o.longitude))::integer,
         (o.status IS NOT DISTINCT FROM 'active' AND o.hidden_at IS NULL)
           OR EXISTS (SELECT 1 FROM public.hidden_spots h WHERE h.place_id = o.id AND h.is_active)
    FROM public.places p
    JOIN public.places o ON o.id <> p.id AND o.latitude IS NOT NULL AND o.longitude IS NOT NULL
   WHERE p.id = p_place_id AND p.latitude IS NOT NULL AND p.longitude IS NOT NULL
     AND public.metres_between(p.latitude, p.longitude, o.latitude, o.longitude) <= 300
$fn$;

CREATE OR REPLACE FUNCTION public.admin_hidden_spot_nearby(p_place_id uuid)
  RETURNS TABLE(place_id uuid, name text, status text, metres integer, gives_ticket boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
#variable_conflict use_column
BEGIN
  PERFORM private.admin_gate();
  RETURN QUERY SELECT n.place_id, n.name, n.status, n.metres, n.gives_ticket FROM private.hidden_spot_neighbours(p_place_id) n ORDER BY 4, 1;
END
$fn$;

CREATE OR REPLACE FUNCTION public.admin_set_hidden_spot(p_place_id uuid, p_data jsonb DEFAULT '{}'::jsonb)
  RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_admin uuid := private.admin_gate();
  p public.places%ROWTYPE;
  o public.hidden_spots%ROWTYPE;
  n public.hidden_spots%ROWTYPE;
  v_why text;
  v_new boolean;
BEGIN
  SELECT * INTO p FROM public.places WHERE id = p_place_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLACE_NOT_FOUND'; END IF;
  IF p.latitude IS NULL OR p.longitude IS NULL THEN RAISE EXCEPTION 'NO_PIN'; END IF;
  v_why := private.hidden_spot_kind_refusal(p_place_id);
  IF v_why IS NOT NULL THEN RAISE EXCEPTION '%', v_why; END IF;
  IF p_data IS NULL OR jsonb_typeof(p_data) <> 'object' THEN RAISE EXCEPTION 'BAD_FIELDS'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(p_data) k WHERE k NOT IN ('google_place_id','safety_method','safety_checked_on','signal','sells_nothing','hint','admin_note'))
     OR (p_data ? 'sells_nothing' AND jsonb_typeof(p_data -> 'sells_nothing') <> 'boolean')
     OR (p_data ? 'hint' AND NOT private.question_text_ok(p_data -> 'hint', 300, false))
     OR (p_data ? 'admin_note' AND jsonb_typeof(p_data -> 'admin_note') NOT IN ('string','null')) THEN
    RAISE EXCEPTION 'BAD_FIELDS';
  END IF;
  SELECT * INTO o FROM public.hidden_spots WHERE place_id = p_place_id FOR UPDATE;
  v_new := NOT FOUND;
  IF v_new THEN
    o.place_id := p_place_id;
    o.signal := 'unknown';
    o.sells_nothing := false;
    o.hint := '{}'::jsonb;
  END IF;
  n := o;
  BEGIN
    IF p_data ? 'google_place_id'   THEN n.google_place_id := NULLIF(p_data ->> 'google_place_id', ''); END IF;
    IF p_data ? 'safety_method'     THEN n.safety_method := NULLIF(p_data ->> 'safety_method', ''); END IF;
    IF p_data ? 'safety_checked_on' THEN n.safety_checked_on := NULLIF(p_data ->> 'safety_checked_on', '')::date; END IF;
    IF p_data ? 'signal'            THEN n.signal := p_data ->> 'signal'; END IF;
    IF p_data ? 'sells_nothing'     THEN n.sells_nothing := (p_data ->> 'sells_nothing')::boolean; END IF;
    IF p_data ? 'hint'              THEN n.hint := p_data -> 'hint'; END IF;
    IF p_data ? 'admin_note'        THEN n.admin_note := NULLIF(btrim(p_data ->> 'admin_note', E' \t\r\n'), ''); END IF;
    IF v_new THEN
      -- born_hidden: decided here, once. "Publicly readable" = what a signed-out reader can see.
      INSERT INTO public.hidden_spots (place_id, born_hidden, google_place_id, safety_method, safety_checked_on, signal, sells_nothing, hint, admin_note, added_by)
      VALUES (p_place_id, p.status IS DISTINCT FROM 'active' OR p.hidden_at IS NOT NULL,
              n.google_place_id, n.safety_method, n.safety_checked_on, n.signal, n.sells_nothing, n.hint, n.admin_note, v_admin);
    ELSIF ROW(n.google_place_id, n.safety_method, n.safety_checked_on, n.signal, n.sells_nothing, n.hint)
          IS DISTINCT FROM ROW(o.google_place_id, o.safety_method, o.safety_checked_on, o.signal, o.sells_nothing, o.hint) THEN
      UPDATE public.hidden_spots SET google_place_id = n.google_place_id, safety_method = n.safety_method,
             safety_checked_on = n.safety_checked_on, signal = n.signal, sells_nothing = n.sells_nothing, hint = n.hint,
             admin_note = n.admin_note, approved_at = NULL, approved_by = NULL, is_active = false
       WHERE place_id = p_place_id;
    ELSIF n.admin_note IS DISTINCT FROM o.admin_note THEN
      -- the note alone is not part of what was approved
      UPDATE public.hidden_spots SET admin_note = n.admin_note WHERE place_id = p_place_id;
    END IF;
  EXCEPTION
    WHEN unique_violation THEN RAISE EXCEPTION 'GOOGLE_ID_TAKEN';
    WHEN check_violation OR not_null_violation OR invalid_datetime_format OR datetime_field_overflow THEN RAISE EXCEPTION 'BAD_FIELDS';
  END;
  RETURN jsonb_build_object(
    'born_hidden', (SELECT h.born_hidden FROM public.hidden_spots h WHERE h.place_id = p_place_id),
    'nearby', (SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.metres, x.place_id), '[]'::jsonb) FROM public.admin_hidden_spot_nearby(p_place_id) x));
END
$fn$;

CREATE OR REPLACE FUNCTION public.admin_approve_hidden_spot(p_place_id uuid)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_admin uuid := private.admin_gate();
  p public.places%ROWTYPE;
  h public.hidden_spots%ROWTYPE;
  v_why text;
BEGIN
  SELECT * INTO p FROM public.places WHERE id = p_place_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLACE_NOT_FOUND'; END IF;
  SELECT * INTO h FROM public.hidden_spots WHERE place_id = p_place_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SPOT_NOT_FOUND'; END IF;
  IF p.latitude IS NULL OR p.longitude IS NULL THEN RAISE EXCEPTION 'NO_PIN'; END IF;
  v_why := private.hidden_spot_kind_refusal(p_place_id);
  IF v_why IS NOT NULL THEN RAISE EXCEPTION '%', v_why; END IF;
  IF EXISTS (SELECT 1 FROM private.hidden_spot_neighbours(p_place_id) n WHERE n.gives_ticket) THEN RAISE EXCEPTION 'NEAR_TICKET_PLACE'; END IF;
  IF h.safety_method IS NULL OR h.safety_checked_on IS NULL OR h.safety_checked_on > private.cyprus_day(now()) THEN
    RAISE EXCEPTION 'SAFETY_NOT_CONFIRMED';
  END IF;
  IF h.signal IS NOT DISTINCT FROM 'known_bad' THEN RAISE EXCEPTION 'SIGNAL_BAD'; END IF;
  IF h.sells_nothing IS NOT TRUE THEN RAISE EXCEPTION 'SELLS_THINGS'; END IF;
  IF NOT private.question_text_ok(h.hint, 300, true) THEN RAISE EXCEPTION 'HINT_INCOMPLETE'; END IF;
  UPDATE public.hidden_spots SET approved_at = now(), approved_by = v_admin WHERE place_id = p_place_id;
END
$fn$;

CREATE OR REPLACE FUNCTION public.admin_set_hidden_spot_active(p_place_id uuid, p_active boolean)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  h public.hidden_spots%ROWTYPE;
  v_why text;
BEGIN
  PERFORM private.admin_gate();
  IF p_active IS NULL THEN RAISE EXCEPTION 'BAD_FIELDS'; END IF;
  SELECT * INTO h FROM public.hidden_spots WHERE place_id = p_place_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SPOT_NOT_FOUND'; END IF;
  IF p_active THEN
    IF h.approved_at IS NULL THEN RAISE EXCEPTION 'NOT_APPROVED'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.places p WHERE p.id = p_place_id AND p.latitude IS NOT NULL AND p.longitude IS NOT NULL) THEN
      RAISE EXCEPTION 'NO_PIN';
    END IF;
    v_why := private.hidden_spot_kind_refusal(p_place_id);
    IF v_why IS NOT NULL THEN RAISE EXCEPTION '%', v_why; END IF;
    IF EXISTS (SELECT 1 FROM private.hidden_spot_neighbours(p_place_id) n WHERE n.gives_ticket) THEN RAISE EXCEPTION 'NEAR_TICKET_PLACE'; END IF;
  END IF;
  UPDATE public.hidden_spots SET is_active = p_active WHERE place_id = p_place_id;
END
$fn$;

CREATE OR REPLACE FUNCTION public.admin_remove_hidden_spot(p_place_id uuid)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  h public.hidden_spots%ROWTYPE;
  p public.places%ROWTYPE;
BEGIN
  PERFORM private.admin_gate();
  SELECT * INTO p FROM public.places WHERE id = p_place_id FOR UPDATE;
  SELECT * INTO h FROM public.hidden_spots WHERE place_id = p_place_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SPOT_NOT_FOUND'; END IF;
  IF h.born_hidden AND p.status IS NOT DISTINCT FROM 'active' AND p.hidden_at IS NULL THEN RAISE EXCEPTION 'WOULD_REVEAL'; END IF;
  DELETE FROM public.hidden_spots WHERE place_id = p_place_id;
END
$fn$;

CREATE OR REPLACE FUNCTION public.admin_list_hidden_spots()
  RETURNS TABLE(place_id uuid, place_name text, place_status text, place_hidden boolean, pin_id uuid, is_active boolean, born_hidden boolean,
                google_place_id text, safety_method text, safety_checked_on date, signal text, sells_nothing boolean, hint jsonb,
                approved_at timestamptz, created_at timestamptz, kind_refusal text, admin_note text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
#variable_conflict use_column
BEGIN
  PERFORM private.admin_gate();
  RETURN QUERY
  SELECT h.place_id, p.name, p.status, p.hidden_at IS NOT NULL, h.pin_id, h.is_active, h.born_hidden, h.google_place_id,
         h.safety_method, h.safety_checked_on, h.signal, h.sells_nothing, h.hint, h.approved_at, h.created_at,
         COALESCE(private.hidden_spot_kind_refusal(h.place_id),
           CASE WHEN EXISTS (SELECT 1 FROM private.hidden_spot_neighbours(h.place_id) n WHERE n.gives_ticket) THEN 'NEAR_TICKET_PLACE' END),
         h.admin_note
    FROM public.hidden_spots h
    JOIN public.places p ON p.id = h.place_id
   ORDER BY h.created_at DESC, h.place_id;
END
$fn$;

-- ─── 6. For the server that names Google places ──────────────────────────────
CREATE OR REPLACE FUNCTION public.hidden_google_place_ids(p_user uuid)
  RETURNS text[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
  SELECT COALESCE(array_agg(h.google_place_id), '{}'::text[])
    FROM public.hidden_spots h
   WHERE h.google_place_id IS NOT NULL AND h.place_id = ANY (private.hidden_closed_ids_for(p_user))
$fn$;

-- ─── 7. Who may call what ────────────────────────────────────────────────────
DO $acl$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('private.hidden_closed_ids_for(uuid)', ''),
      ('private.hidden_closed_ids()', 'anon, authenticated'),
      ('private.hidden_spot_kind_refusal(uuid)', ''),
      ('private.hidden_spot_neighbours(uuid)', ''),
      ('public.get_hidden_pins(text)', 'anon, authenticated'),
      ('public.get_my_opened_spots()', 'authenticated'),
      ('public.check_in_hidden(uuid,double precision,double precision,double precision)', 'authenticated'),
      ('public.admin_hidden_spot_nearby(uuid)', 'authenticated'),
      ('public.admin_set_hidden_spot(uuid,jsonb)', 'authenticated'),
      ('public.admin_approve_hidden_spot(uuid)', 'authenticated'),
      ('public.admin_set_hidden_spot_active(uuid,boolean)', 'authenticated'),
      ('public.admin_remove_hidden_spot(uuid)', 'authenticated'),
      ('public.admin_list_hidden_spots()', 'authenticated'),
      ('public.hidden_google_place_ids(uuid)', 'service_role')) v(sig, roles) LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', r.sig);
    IF r.roles <> '' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %s', r.sig, r.roles); END IF;
  END LOOP;
END $acl$;

--- verification:begin
DO $verify$
DECLARE
  r record;
  v_n bigint;
BEGIN
  IF NOT COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'public.hidden_spots'::regclass), false)
     OR EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = 'public.hidden_spots'::regclass)
     OR has_table_privilege('anon', 'public.hidden_spots', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
     OR has_table_privilege('authenticated', 'public.hidden_spots', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
     OR has_table_privilege('service_role', 'public.hidden_spots', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') THEN
    RAISE EXCEPTION 'VERIFY: hidden_spots is not locked';
  END IF;
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'places' AND policyname = 'places_hide_secret'
        AND permissive = 'RESTRICTIVE' AND cmd = 'SELECT' AND roles::text[] @> ARRAY['anon','authenticated']::text[]) <> 1
     OR NOT has_schema_privilege('anon', 'private', 'USAGE') OR NOT has_schema_privilege('authenticated', 'private', 'USAGE') THEN
    RAISE EXCEPTION 'VERIFY: the places rule is missing, or the app roles cannot evaluate it';
  END IF;
  FOR r IN SELECT * FROM (VALUES
      ('private.hidden_closed_ids_for(uuid)', ''),
      ('private.hidden_closed_ids()', 'anon, authenticated'),
      ('private.hidden_spot_kind_refusal(uuid)', ''),
      ('private.hidden_spot_neighbours(uuid)', ''),
      ('public.get_hidden_pins(text)', 'anon, authenticated'),
      ('public.get_my_opened_spots()', 'authenticated'),
      ('public.check_in_hidden(uuid,double precision,double precision,double precision)', 'authenticated'),
      ('public.admin_hidden_spot_nearby(uuid)', 'authenticated'),
      ('public.admin_set_hidden_spot(uuid,jsonb)', 'authenticated'),
      ('public.admin_approve_hidden_spot(uuid)', 'authenticated'),
      ('public.admin_set_hidden_spot_active(uuid,boolean)', 'authenticated'),
      ('public.admin_remove_hidden_spot(uuid)', 'authenticated'),
      ('public.admin_list_hidden_spots()', 'authenticated'),
      ('public.hidden_google_place_ids(uuid)', 'service_role')) v(sig, roles) LOOP
    IF COALESCE((SELECT string_agg(DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE g.rolname::text END, ', ' ORDER BY CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE g.rolname::text END)
                   FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a LEFT JOIN pg_roles g ON g.oid = a.grantee
                  WHERE p.oid = to_regprocedure(r.sig) AND a.privilege_type = 'EXECUTE' AND a.grantee <> p.proowner), '') IS DISTINCT FROM r.roles THEN
      RAISE EXCEPTION 'VERIFY: wrong EXECUTE list on %', r.sig;
    END IF;
    IF NOT (SELECT p.prosecdef AND p.proconfig IS NOT NULL FROM pg_proc p WHERE p.oid = to_regprocedure(r.sig)) THEN
      RAISE EXCEPTION 'VERIFY: % is not DEFINER with a pinned search_path', r.sig;
    END IF;
  END LOOP;
  IF has_function_privilege('anon', 'private.grant_ticket(uuid,text,timestamptz)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'private.grant_ticket(uuid,text,timestamptz)', 'EXECUTE')
     OR has_function_privilege('service_role', 'private.grant_ticket(uuid,text,timestamptz)', 'EXECUTE') THEN
    RAISE EXCEPTION 'VERIFY: an API role can make tickets';
  END IF;
  -- with no spot, both app roles read exactly as many places as before
  IF NOT EXISTS (SELECT 1 FROM public.hidden_spots) THEN
    SET LOCAL ROLE anon;
    SELECT count(*) INTO v_n FROM public.places;
    SET LOCAL ROLE postgres;
    IF v_n IS DISTINCT FROM current_setting('ada.m1345_anon')::bigint THEN RAISE EXCEPTION 'VERIFY: signed-out readers no longer read the same places'; END IF;
    SET LOCAL ROLE authenticated;
    SELECT count(*) INTO v_n FROM public.places;
    SET LOCAL ROLE postgres;
    IF v_n IS DISTINCT FROM current_setting('ada.m1345_auth')::bigint THEN RAISE EXCEPTION 'VERIFY: signed-in readers no longer read the same places'; END IF;
  END IF;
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
VALUES ('20261345_hidden_spots.sql', 'daa5725021e948a2767eae69dcbfdcc753fbd532a412398bd9d7d8349a51b77c')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;
RESET ROLE;
NOTIFY pgrst, 'reload schema';
