-- ═══════════════════════════════════════════════════════════════════════════
-- 20261341 — Check-ins: the Cyprus day, verified_at, and the server switches of the four parts
-- ═══════════════════════════════════════════════════════════════════════════
--
-- THE FAULT (the one thing here that changes what happens today). checkin_write (20261093) files a check-in under the Europe/Istanbul date. Istanbul is UTC+3 all year,
-- Cyprus is UTC+2 in winter: a winter check-in between 23:00 and 23:59 is filed as tomorrow. From now on the day is private.cyprus_day(now()), on Asia/Famagusta.
-- Old rows are not rewritten. Signature, return columns, refusals, their order and the grants of checkin_write are unchanged.
--
-- ALSO
--   - private.cyprus_day(timestamptz) and private.cyprus_week_start(date) (the ISO Monday). Later files of this group use the same two.
--   - checkins.verified_at: set when a check-in is made, and set again when the same person checks in at the same place the same day (the 150 m test has already run).
--     EXISTING ROWS STAY NULL: they were never re-verified under this meaning, NULL reads as "not fresh", and no row has to be rewritten.
--     No column default, so a row written any other way never claims to be verified.
--   - checkin_part_settings, checkin_testers, private.part_mode, get_my_checkin_parts, admin_set_checkin_part, admin_add_/admin_remove_checkin_tester,
--     admin_get_checkin_parts (the Admin screen's list; no e-mail addresses). Every part ships 'off'. No function can set 'on'.
--
-- WHO CAN DO WHAT
--   - Both new tables: nobody directly (RLS on, no policy, no grant, service_role included).
--   - get_my_checkin_parts: anyone, guests included; four yes/no about the caller only, never says who is a tester.
--   - The four admin_ functions: a signed-in admin account only.
--   - checkins.verified_at: the owner can read it (existing table-level SELECT and owner policy); no client can write it.
--
-- APPLY TIME: it refuses while the Istanbul and Cyprus dates differ (23:00-23:59 Cyprus time in winter).
-- IT REFUSES unless 20261093 is in the ledger and checkin_write is its body (or already this one: safe to run again, switches are never reset).
-- UNDO: 20261350_undo_checkin_parts.sql (held).
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $pre$
DECLARE
  c_now  constant timestamptz := now();
  v_md5  text;
BEGIN
  IF (c_now AT TIME ZONE 'Europe/Istanbul')::date IS DISTINCT FROM (c_now AT TIME ZONE 'Asia/Famagusta')::date THEN
    RAISE EXCEPTION 'REFUSING: the Istanbul date and the Cyprus date differ right now (winter, 23:00-23:59 Cyprus). Apply after midnight Cyprus time. Nothing applied.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261093_checkins_google_places.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261093_checkins_google_places.sql is not recorded in the ledger. Nothing applied.';
  END IF;
  IF to_regprocedure('private.admin_gate()') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: private.admin_gate() (20261290) is missing. Nothing applied.';
  END IF;
  SELECT md5(p.prosrc) INTO v_md5 FROM pg_proc p
   WHERE p.oid = to_regprocedure('public.checkin_write(uuid,text,uuid,text,double precision,double precision,double precision,double precision,double precision)');
  IF v_md5 IS NULL OR v_md5 NOT IN ('5d4ae51ca6b607b5f25d91a2e079316c', '3553ff42ea4d4ac0e35111b47242b0d1') THEN
    RAISE EXCEPTION 'REFUSING: public.checkin_write is not the text this file was written against (live md5 %, expected %). Nothing applied.',
      COALESCE(v_md5, '(function missing)'), '5d4ae51ca6b607b5f25d91a2e079316c';
  END IF;
  PERFORM set_config('ada.m1341_acl', (SELECT p.proowner::regrole::text || ' ' || COALESCE(p.proacl::text, 'default') FROM pg_proc p
    WHERE p.oid = to_regprocedure('public.checkin_write(uuid,text,uuid,text,double precision,double precision,double precision,double precision,double precision)')), true);
END $pre$;

-- ─── 1. The Cyprus day and week ─────────────────────────────────────────────
CREATE SCHEMA IF NOT EXISTS private;
GRANT USAGE ON SCHEMA private TO anon, authenticated;

-- STABLE, not IMMUTABLE: the offset of a named zone comes from the server's time zone data.
CREATE OR REPLACE FUNCTION private.cyprus_day(p_at timestamptz)
  RETURNS date LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$ SELECT (p_at AT TIME ZONE 'Asia/Famagusta')::date $fn$;

CREATE OR REPLACE FUNCTION private.cyprus_week_start(p_day date)
  RETURNS date LANGUAGE sql IMMUTABLE SECURITY DEFINER SET search_path TO ''
AS $fn$ SELECT p_day - (extract(isodow FROM p_day)::int - 1) $fn$;

REVOKE ALL ON FUNCTION private.cyprus_day(timestamptz) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.cyprus_week_start(date) FROM PUBLIC, anon, authenticated, service_role;

-- ─── 2. checkins.verified_at ────────────────────────────────────────────────
ALTER TABLE public.checkins ADD COLUMN IF NOT EXISTS verified_at timestamptz;
COMMENT ON COLUMN public.checkins.verified_at IS
  'When the person was last verified at the place for this check-in (made, or checked in again the same day). Written by checkin_write only. NULL = before 20261341. 20261341.';

-- ─── 3. checkin_write: the 20261093 body with the Cyprus day and verified_at ─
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

REVOKE ALL ON FUNCTION public.checkin_write(uuid, text, uuid, text, double precision, double precision, double precision, double precision, double precision)
  FROM PUBLIC, anon, authenticated, service_role;

-- ─── 4. The switches and the testers ────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.checkin_part_settings (
  part       text PRIMARY KEY CHECK (part IN ('draw','questions','photos','hidden')),
  mode       text NOT NULL DEFAULT 'off' CHECK (mode IN ('off','testers','on')),
  live_from  date CHECK (live_from IS NULL OR (part = 'draw' AND extract(isodow FROM live_from) = 1)),
  changed_at timestamptz NOT NULL DEFAULT now(),
  changed_by uuid
);
CREATE TABLE IF NOT EXISTS public.checkin_testers (
  user_id  uuid PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  added_by uuid,
  added_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.checkin_part_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.checkin_testers       ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.checkin_part_settings FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.checkin_testers       FROM PUBLIC, anon, authenticated, service_role;

INSERT INTO public.checkin_part_settings (part) VALUES ('draw'), ('questions'), ('photos'), ('hidden')
ON CONFLICT (part) DO NOTHING;

-- off / test / real. A missing row is off. 'on' is real for every caller, a session-less one included.
CREATE OR REPLACE FUNCTION private.part_mode(p_uid uuid, p_part text)
  RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
  SELECT COALESCE((
    SELECT CASE WHEN s.mode = 'on' THEN 'real'
                WHEN s.mode = 'testers' AND EXISTS (SELECT 1 FROM public.checkin_testers t WHERE t.user_id = p_uid) THEN 'test'
                ELSE 'off' END
      FROM public.checkin_part_settings s WHERE s.part = p_part), 'off')
$fn$;
REVOKE ALL ON FUNCTION private.part_mode(uuid, text) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_my_checkin_parts()
  RETURNS TABLE(draw boolean, questions boolean, photos boolean, hidden boolean)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
  SELECT private.part_mode(auth.uid(), 'draw') <> 'off',
         private.part_mode(auth.uid(), 'questions') <> 'off',
         private.part_mode(auth.uid(), 'photos') <> 'off',
         private.part_mode(auth.uid(), 'hidden') <> 'off'
$fn$;
REVOKE ALL ON FUNCTION public.get_my_checkin_parts() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_my_checkin_parts() TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.admin_set_checkin_part(p_part text, p_mode text)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_admin uuid := private.admin_gate();
BEGIN
  IF p_part IS NULL OR p_part NOT IN ('draw','questions','photos','hidden') THEN
    RAISE EXCEPTION 'BAD_PART';
  END IF;
  IF p_mode IS NOT DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'NEEDS_MIGRATION';
  END IF;
  IF p_mode IS NULL OR p_mode NOT IN ('off','testers') THEN
    RAISE EXCEPTION 'BAD_MODE';
  END IF;
  INSERT INTO public.checkin_part_settings AS s (part, mode, changed_at, changed_by)
  VALUES (p_part, p_mode, now(), v_admin)
  ON CONFLICT (part) DO UPDATE SET mode = excluded.mode, changed_at = excluded.changed_at, changed_by = excluded.changed_by;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.admin_add_checkin_tester(p_email text)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_admin uuid := private.admin_gate();
  v_ids   uuid[];
BEGIN
  SELECT array_agg(u.id) INTO v_ids FROM auth.users u
   WHERE lower(u.email) = lower(btrim(COALESCE(p_email, ''))) AND u.is_anonymous IS NOT TRUE;
  IF v_ids IS NULL THEN
    RAISE EXCEPTION 'NOT_FOUND';   -- never put the address in a message
  END IF;
  INSERT INTO public.checkin_testers (user_id, added_by)
  SELECT x, v_admin FROM unnest(v_ids) AS x
  ON CONFLICT (user_id) DO NOTHING;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.admin_remove_checkin_tester(p_email text)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
BEGIN
  PERFORM private.admin_gate();
  DELETE FROM public.checkin_testers t USING auth.users u
   WHERE t.user_id = u.id AND lower(u.email) = lower(btrim(COALESCE(p_email, '')));
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND';
  END IF;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.admin_get_checkin_parts()
  RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
BEGIN
  PERFORM private.admin_gate();
  RETURN jsonb_build_object(
    'parts', (SELECT COALESCE(jsonb_agg(jsonb_build_object('part', s.part, 'mode', s.mode, 'live_from', s.live_from, 'changed_at', s.changed_at) ORDER BY s.part), '[]'::jsonb)
                FROM public.checkin_part_settings s),
    'testers', (SELECT COALESCE(jsonb_agg(jsonb_build_object('user_id', t.user_id, 'name', COALESCE(p.full_name, p.display_name), 'added_at', t.added_at) ORDER BY t.added_at, t.user_id), '[]'::jsonb)
                  FROM public.checkin_testers t LEFT JOIN public.profiles p ON p.id = t.user_id));
END;
$fn$;

REVOKE ALL ON FUNCTION public.admin_set_checkin_part(text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.admin_add_checkin_tester(text)     FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.admin_remove_checkin_tester(text)  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.admin_get_checkin_parts()          FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_set_checkin_part(text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_add_checkin_tester(text)     TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_remove_checkin_tester(text)  TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_get_checkin_parts()          TO authenticated;

-- verification:begin
DO $chk$
DECLARE
  r     record;
  v_t   text;
  v_got text;
BEGIN
  FOREACH v_t IN ARRAY ARRAY['public.checkin_part_settings','public.checkin_testers'] LOOP
    IF (SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass(v_t)) IS DISTINCT FROM true THEN
      RAISE EXCEPTION '1341: RLS is not on for %', v_t;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = to_regclass(v_t)) THEN
      RAISE EXCEPTION '1341: % has a policy, it must have none', v_t;
    END IF;
    IF EXISTS (SELECT 1 FROM unnest(ARRAY['anon','authenticated','service_role']) AS g(role)
                WHERE has_table_privilege(g.role, v_t, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')) THEN
      RAISE EXCEPTION '1341: a client role holds a privilege on %', v_t;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM public.checkin_part_settings) IS DISTINCT FROM 4 THEN
    RAISE EXCEPTION '1341: expected 4 part rows';
  END IF;

  FOR r IN SELECT * FROM (VALUES
      ('private.cyprus_day(timestamptz)', ''),
      ('private.cyprus_week_start(date)', ''),
      ('private.part_mode(uuid,text)', ''),
      ('public.checkin_write(uuid,text,uuid,text,double precision,double precision,double precision,double precision,double precision)', ''),
      ('public.get_my_checkin_parts()', 'anon,authenticated'),
      ('public.admin_set_checkin_part(text,text)', 'authenticated'),
      ('public.admin_add_checkin_tester(text)', 'authenticated'),
      ('public.admin_remove_checkin_tester(text)', 'authenticated'),
      ('public.admin_get_checkin_parts()', 'authenticated')) AS v(sig, grantees)
  LOOP
    SELECT COALESCE(string_agg(DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE g.rolname::text END, ',' ORDER BY CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE g.rolname::text END), '')
      INTO v_got
      FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a LEFT JOIN pg_roles g ON g.oid = a.grantee
     WHERE p.oid = to_regprocedure(r.sig) AND a.privilege_type = 'EXECUTE' AND a.grantee <> p.proowner;
    IF v_got IS DISTINCT FROM r.grantees THEN
      RAISE EXCEPTION '1341: EXECUTE on % is "%", expected "%"', r.sig, v_got, r.grantees;
    END IF;
    IF (SELECT p.prosecdef AND p.proconfig IS NOT NULL FROM pg_proc p WHERE p.oid = to_regprocedure(r.sig)) IS DISTINCT FROM true THEN
      RAISE EXCEPTION '1341: % is not SECURITY DEFINER with a pinned search_path', r.sig;
    END IF;
  END LOOP;

  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = to_regprocedure('public.checkin_write(uuid,text,uuid,text,double precision,double precision,double precision,double precision,double precision)'))
     IS DISTINCT FROM '3553ff42ea4d4ac0e35111b47242b0d1' THEN
    RAISE EXCEPTION '1341: checkin_write is not the body of this file';
  END IF;
  IF (SELECT p.proowner::regrole::text || ' ' || COALESCE(p.proacl::text, 'default') FROM pg_proc p
       WHERE p.oid = to_regprocedure('public.checkin_write(uuid,text,uuid,text,double precision,double precision,double precision,double precision,double precision)'))
     IS DISTINCT FROM current_setting('ada.m1341_acl', true) THEN
    RAISE EXCEPTION '1341: the owner or the grants of checkin_write changed';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = 'public.checkins'::regclass AND a.attname = 'verified_at' AND NOT a.attisdropped
                    AND a.atttypid = 'timestamptz'::regtype AND NOT a.attnotnull AND NOT a.atthasdef) THEN
    RAISE EXCEPTION '1341: checkins.verified_at is not a nullable timestamptz without a default';
  END IF;
  IF has_column_privilege('authenticated', 'public.checkins', 'verified_at', 'INSERT, UPDATE')
     OR has_column_privilege('anon', 'public.checkins', 'verified_at', 'SELECT, INSERT, UPDATE') THEN
    RAISE EXCEPTION '1341: a client can write checkins.verified_at (or anon can read it)';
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
VALUES ('20261341_checkin_parts.sql', '07d75db3c47a9ae556056c496c138aca7218cba8b44279948abdbe30a1867166')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

NOTIFY pgrst, 'reload schema';
