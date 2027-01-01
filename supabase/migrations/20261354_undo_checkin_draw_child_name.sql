-- ═══════════════════════════════════════════════════════════════════════════
-- 20261354 — UNDO of 20261353 (the child's name on a guardian's prize, and draw_on on age notes)
-- ═══════════════════════════════════════════════════════════════════════════
-- ledger:undo-of 20261353_checkin_draw_child_name.sql
--
-- ⚠ HELD: NEVER APPLIED, NOT PART OF A RELEASE. Apply it only on Berke's explicit go.
--
-- WHAT IT DOES: puts the six functions back to their 20261352 / 20261351 bodies, byte for byte, with the same grants and return
--   columns; drops draw_age_flags.off_flagged_draw_on; deletes the ledger row of 20261353 in the same transaction (so it can be
--   applied again).
-- WHAT IS LOST: the draw_on values on age notes. WHAT STAYS: every note, prize, link and ticket.
-- WHO CAN READ WHAT afterwards: as after 20261352. No prize row names a child, and the admin list has no draw_on.
-- IT REFUSES: when 20261353 is not recorded, or a function is not the text 20261353 left (for instance after 20261349).
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $pre$
DECLARE
  r     record;
  v_md5 text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261353_checkin_draw_child_name.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261353_checkin_draw_child_name.sql is not recorded as applied. Nothing applied.';
  END IF;
  -- each body is the one 20261353 left, or the one this file restores
  FOR r IN SELECT * FROM (VALUES
      ('private.draw_my_prize(uuid,text,timestamptz)', '63853d57af1ebb0e8384ace2307fd7d5', '744d3f3cda3910a93f2ffa131c6292e4'),
      ('public.get_my_prize(text)', '7f1a35e4a3dc04b47f9c7f5a985068db', '7f1a35e4a3dc04b47f9c7f5a985068db'),
      ('private.draw_note_birthdate()', 'fac3e891ef05c48053aaaffda21083e2', 'cb791901b7ac30687c7243033b3747be'),
      ('private.draw_cleanup(timestamptz)', '8de566789f5882a0f13286d46c7a491e', '1f76bbb06ef8e252b7584ef17058d87b'),
      ('public.admin_list_draw_flags()', '458132784760835f6f8cfa7fed97ca27', '44a8a935980f9629165f85ba19948fbb'),
      ('public.admin_clear_draw_flag(uuid)', '67c05860f4f94733487432e7be4fcb41', 'edf0e0380f1bae02ce2f6c477b1292c4')) AS v(sig, before, after) LOOP
    SELECT md5(p.prosrc) INTO v_md5 FROM pg_proc p WHERE p.oid = to_regprocedure(r.sig);
    IF v_md5 IS DISTINCT FROM r.before AND v_md5 IS DISTINCT FROM r.after THEN
      RAISE EXCEPTION 'REFUSING: % is not the text this file was written against (live md5 %, expected % or %). Nothing applied.', r.sig, COALESCE(v_md5, '(missing)'), r.before, r.after;
    END IF;
    PERFORM set_config('ada.m1354_' || md5(r.sig), (SELECT p.proowner::regrole::text || ' ' || COALESCE(p.proacl::text, 'default') FROM pg_proc p WHERE p.oid = to_regprocedure(r.sig)), true);
  END LOOP;
  PERFORM set_config('ada.m1354_mode', COALESCE((SELECT s.mode FROM public.checkin_part_settings s WHERE s.part = 'draw'), '(no row)'), true);
END $pre$;

-- the return type of these two changes, so drop and create (both are called by name, nothing depends on them)
DROP FUNCTION public.get_my_prize(text);
DROP FUNCTION private.draw_my_prize(uuid,text,timestamptz);

CREATE OR REPLACE FUNCTION private.draw_my_prize(p_uid uuid, p_lang text, p_now timestamptz)
  RETURNS TABLE(week_id uuid, role text, prize text, partner_name text, award_on date, code text, expires_at timestamptz, state text, seen boolean, guardian_ready boolean)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
  SELECT w.id, r.role,
         COALESCE(NULLIF(btrim(w.prize_i18n ->> COALESCE(p_lang, (SELECT p.preferred_language FROM public.profiles p WHERE p.id = p_uid))), ''), w.prize_i18n ->> 'English'),
         w.partner_name, w.award_on,
         CASE WHEN r.role IN ('winner','guardian') THEN d.code END,
         d.expires_at,
         CASE WHEN d.used_at IS NOT NULL THEN 'used' WHEN d.expires_at <= p_now THEN 'expired' ELSE 'active' END,
         CASE WHEN r.role = 'guardian' THEN d.guardian_seen_at ELSE d.seen_at END IS NOT NULL,
         CASE WHEN r.role <> 'child' THEN NULL
              WHEN w.is_test THEN private.draw_guardian_ready(d.user_id, p_now)
              ELSE private.draw_valid_guardian(d.user_id, p_now) IS NOT NULL END
    FROM public.draw_wins d
    JOIN public.draw_weeks w ON w.id = d.week_id
    CROSS JOIN LATERAL (SELECT CASE
        WHEN d.user_id = p_uid AND NOT d.needs_guardian THEN 'winner'
        WHEN d.user_id = p_uid THEN 'child'
        WHEN d.needs_guardian AND private.draw_valid_guardian(d.user_id, p_now) = p_uid THEN 'guardian'
      END AS role) r
   -- A real prize that is still open shows in every mode, so it can be collected. Everything else (used, expired, cancelled and test wins)
   -- follows the switch and shows nothing while off. In 'testers' mode a person not on the list counts as off, and a listed tester was
   -- shown test wins only: both lost sight of a real open prize. Same fault, one rule.
   WHERE p_uid IS NOT NULL
     AND ((private.part_mode(p_uid, 'draw') <> 'off' AND w.is_test = (private.part_mode(p_uid, 'draw') = 'test'))
          OR (NOT w.is_test AND d.used_at IS NULL AND d.cancelled_at IS NULL AND d.expires_at > p_now))
     AND d.code IS NOT NULL AND r.role IS NOT NULL
   ORDER BY w.week_start DESC
$fn$;

CREATE OR REPLACE FUNCTION public.get_my_prize(p_lang text DEFAULT NULL)
  RETURNS TABLE(week_id uuid, role text, prize text, partner_name text, award_on date, code text, expires_at timestamptz, state text, seen boolean, guardian_ready boolean)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$ SELECT * FROM private.draw_my_prize(private.draw_caller(), p_lang, now()) $fn$;

CREATE OR REPLACE FUNCTION private.draw_note_birthdate()
  RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_off       boolean;
  v_today     date;
  v_was_minor boolean;
BEGIN
  BEGIN
    v_off := private.part_mode(NEW.id, 'draw') = 'off';
    IF v_off THEN
      IF NOT private.draw_any_child_prize_open(now()) THEN RETURN NULL; END IF;
    END IF;
    v_today := private.cyprus_day(now());
    v_was_minor := OLD.date_of_birth IS NOT NULL AND NOT private.is_adult_on(OLD.date_of_birth, v_today);
    IF v_was_minor AND NEW.date_of_birth IS NULL THEN
      IF v_off THEN
        INSERT INTO public.draw_age_flags (user_id, off_removed_minor_at) VALUES (NEW.id, now())
        ON CONFLICT (user_id) DO UPDATE SET off_removed_minor_at = excluded.off_removed_minor_at;
      ELSE
        INSERT INTO public.draw_age_flags (user_id, removed_minor_at) VALUES (NEW.id, now())
        ON CONFLICT (user_id) DO UPDATE SET removed_minor_at = excluded.removed_minor_at;
      END IF;
    ELSIF private.is_adult_on(NEW.date_of_birth, v_today)
          AND (v_was_minor OR (OLD.date_of_birth IS NULL AND EXISTS (
                 SELECT 1 FROM public.draw_age_flags f WHERE f.user_id = NEW.id
                    AND (f.removed_minor_at IS NOT NULL OR f.off_removed_minor_at IS NOT NULL)))) THEN
      IF v_off OR (NOT v_was_minor AND NOT EXISTS (
           SELECT 1 FROM public.draw_age_flags f WHERE f.user_id = NEW.id AND f.removed_minor_at IS NOT NULL)) THEN
        INSERT INTO public.draw_age_flags (user_id, off_flagged_at) VALUES (NEW.id, now())
        ON CONFLICT (user_id) DO UPDATE SET off_flagged_at = excluded.off_flagged_at;
      ELSE
        INSERT INTO public.draw_age_flags (user_id, flagged_at) VALUES (NEW.id, now())
        ON CONFLICT (user_id) DO UPDATE SET flagged_at = excluded.flagged_at, cleared_at = NULL, cleared_by = NULL;
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'private.draw_note_birthdate: SQLSTATE %', SQLSTATE;
  END;
  RETURN NULL;
END;
$fn$;

CREATE OR REPLACE FUNCTION private.draw_cleanup(p_now timestamptz)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_today date := private.cyprus_day(p_now);
BEGIN
  -- A teen who turned 18: the link ends, tickets stay. Not while a prize that only the guardian can collect is still open.
  UPDATE public.guardian_links l SET ended_at = p_now
   WHERE l.ended_at IS NULL AND private.draw_self_adult(l.child_id, p_now)
     AND NOT EXISTS (SELECT 1 FROM public.draw_wins d WHERE d.user_id = l.child_id AND d.needs_guardian
                      AND d.used_at IS NULL AND d.code IS NOT NULL AND d.expires_at > p_now);
  DELETE FROM public.guardian_links WHERE ended_at < p_now - interval '30 days';
  DELETE FROM public.guardian_attempts WHERE at < p_now - interval '24 hours';
  DELETE FROM public.guardian_invites WHERE created_at < p_now - interval '48 hours';
  UPDATE public.draw_wins SET code = NULL
   WHERE code IS NOT NULL AND (used_at < p_now - interval '30 days' OR expires_at < p_now - interval '30 days');
  DELETE FROM public.draw_tickets WHERE week_start + 6 < v_today - 90;
  DELETE FROM public.draw_ticket_misses WHERE at < p_now - interval '90 days';
  DELETE FROM public.draw_cooldowns WHERE until <= v_today;
  -- Notes made while the draw was off last only while a real prize of a winner under 18 is open.
  IF NOT private.draw_any_child_prize_open(p_now) THEN
    UPDATE public.draw_age_flags SET off_flagged_at = NULL, off_removed_minor_at = NULL
     WHERE off_flagged_at IS NOT NULL OR off_removed_minor_at IS NOT NULL;
    DELETE FROM public.draw_age_flags WHERE flagged_at IS NULL AND removed_minor_at IS NULL AND cleared_at IS NULL AND cleared_by IS NULL;
  END IF;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.admin_list_draw_flags()
  RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
BEGIN
  PERFORM private.admin_gate();
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('user_id', f.user_id, 'name', COALESCE(p.full_name, p.display_name), 'flagged_at', f.at)
                                    ORDER BY f.at), '[]'::jsonb)
            FROM (SELECT x.user_id, CASE WHEN x.flagged_at IS NOT NULL AND x.cleared_at IS NULL THEN x.flagged_at ELSE x.off_flagged_at END AS at
                    FROM public.draw_age_flags x) f
            LEFT JOIN public.profiles p ON p.id = f.user_id
           WHERE f.at IS NOT NULL);
END;
$fn$;

CREATE OR REPLACE FUNCTION public.admin_clear_draw_flag(p_user_id uuid)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_admin uuid := private.admin_gate();
BEGIN
  UPDATE public.draw_age_flags SET cleared_at = now(), cleared_by = v_admin, removed_minor_at = NULL,
         off_flagged_at = NULL, off_removed_minor_at = NULL
   WHERE user_id = p_user_id AND flagged_at IS NOT NULL AND cleared_at IS NULL;
  IF FOUND THEN RETURN; END IF;
  -- only a note made while off is open: the other columns stay as they are
  UPDATE public.draw_age_flags SET off_flagged_at = NULL, off_removed_minor_at = NULL
   WHERE user_id = p_user_id AND off_flagged_at IS NOT NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  DELETE FROM public.draw_age_flags
   WHERE user_id = p_user_id AND flagged_at IS NULL AND removed_minor_at IS NULL AND cleared_at IS NULL AND cleared_by IS NULL;
END;
$fn$;

-- ─── Grants: as before ──────────────────────────────────────────────────────
DO $grants$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('private.draw_my_prize(uuid,text,timestamptz)', ''),
      ('public.get_my_prize(text)', 'authenticated'),
      ('private.draw_note_birthdate()', ''),
      ('private.draw_cleanup(timestamptz)', ''),
      ('public.admin_list_draw_flags()', 'authenticated'),
      ('public.admin_clear_draw_flag(uuid)', 'authenticated')) AS v(sig, grantees) LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', r.sig);
    IF r.grantees <> '' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %s', r.sig, r.grantees); END IF;
  END LOOP;
END $grants$;

ALTER TABLE public.draw_age_flags DROP COLUMN off_flagged_draw_on;

DELETE FROM public.schema_migrations_applied WHERE filename = '20261353_checkin_draw_child_name.sql';

-- verification:begin
DO $chk$
DECLARE
  r     record;
  v_got text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('private.draw_my_prize(uuid,text,timestamptz)', '', '744d3f3cda3910a93f2ffa131c6292e4'),
      ('public.get_my_prize(text)', 'authenticated', '7f1a35e4a3dc04b47f9c7f5a985068db'),
      ('private.draw_note_birthdate()', '', 'cb791901b7ac30687c7243033b3747be'),
      ('private.draw_cleanup(timestamptz)', '', '1f76bbb06ef8e252b7584ef17058d87b'),
      ('public.admin_list_draw_flags()', 'authenticated', '44a8a935980f9629165f85ba19948fbb'),
      ('public.admin_clear_draw_flag(uuid)', 'authenticated', 'edf0e0380f1bae02ce2f6c477b1292c4')) AS v(sig, grantees, body) LOOP
    IF to_regprocedure(r.sig) IS NULL THEN RAISE EXCEPTION '1354: % is missing', r.sig; END IF;
    SELECT COALESCE(string_agg(DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE g.rolname::text END, ', ' ORDER BY CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE g.rolname::text END), '')
      INTO v_got
      FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a LEFT JOIN pg_roles g ON g.oid = a.grantee
     WHERE p.oid = to_regprocedure(r.sig) AND a.privilege_type = 'EXECUTE' AND a.grantee <> p.proowner;
    IF v_got IS DISTINCT FROM r.grantees THEN
      RAISE EXCEPTION '1354: EXECUTE on % is "%", expected "%"', r.sig, v_got, r.grantees;
    END IF;
    IF (SELECT p.prosecdef AND p.proconfig IS NOT NULL FROM pg_proc p WHERE p.oid = to_regprocedure(r.sig)) IS DISTINCT FROM true THEN
      RAISE EXCEPTION '1354: % is not SECURITY DEFINER with a pinned search_path', r.sig;
    END IF;
    IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = to_regprocedure(r.sig)) IS DISTINCT FROM r.body THEN
      RAISE EXCEPTION '1354: % is not the body of this file', r.sig;
    END IF;
    IF (SELECT p.proowner::regrole::text || ' ' || COALESCE(p.proacl::text, 'default') FROM pg_proc p WHERE p.oid = to_regprocedure(r.sig)) IS DISTINCT FROM current_setting('ada.m1354_' || md5(r.sig), true) THEN
      RAISE EXCEPTION '1354: the owner or the grants of % changed', r.sig;
    END IF;
  END LOOP;
  FOR r IN SELECT * FROM (VALUES ('private.draw_my_prize(uuid,text,timestamptz)'), ('public.get_my_prize(text)')) AS v(sig) LOOP
    IF pg_get_function_result(to_regprocedure(r.sig)) IS DISTINCT FROM 'TABLE(week_id uuid, role text, prize text, partner_name text, award_on date, code text, expires_at timestamp with time zone, state text, seen boolean, guardian_ready boolean)' THEN
      RAISE EXCEPTION '1354: % does not return the columns of this file', r.sig;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = 'public.draw_age_flags'::regclass AND a.attname = 'off_flagged_draw_on' AND NOT a.attisdropped) THEN
    RAISE EXCEPTION '1354: draw_age_flags.off_flagged_draw_on is still there';
  END IF;
  IF EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261353_checkin_draw_child_name.sql') THEN
    RAISE EXCEPTION '1354: the ledger still records 20261353_checkin_draw_child_name.sql';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(ARRAY['anon','authenticated','service_role']) AS g(role)
              WHERE has_table_privilege(g.role, 'public.draw_age_flags', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                 OR has_any_column_privilege(g.role, 'public.draw_age_flags', 'SELECT, INSERT, UPDATE, REFERENCES')) THEN
    RAISE EXCEPTION '1354: an API role holds a privilege on draw_age_flags';
  END IF;
  IF COALESCE((SELECT s.mode FROM public.checkin_part_settings s WHERE s.part = 'draw'), '(no row)') IS DISTINCT FROM current_setting('ada.m1354_mode', true) THEN
    RAISE EXCEPTION '1354: the draw switch changed';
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
VALUES ('20261354_undo_checkin_draw_child_name.sql', '0ec046f0f2361d5541e651f7c1032db49f179a41e88921a945b3195a781148db')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

NOTIFY pgrst, 'reload schema';
