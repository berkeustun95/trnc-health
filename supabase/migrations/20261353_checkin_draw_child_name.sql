-- ============================================================================
-- The weekly draw: a guardian's prize says which child won, and an age note says whether the draw was on
-- ============================================================================
-- Changes 20261342, 20261351 and 20261352. Applied files are never edited. Needs 20261352. Never writes checkin_part_settings.
--
-- WHO CAN READ WHAT (no new row and no new person; two new values)
--   * public.get_my_prize (signed-in accounts, their own rows only; signed-out: refused; guests: nothing): one new last column,
--     child_name. It is filled only on a row where the caller is the current, usable guardian of that prize's winner, with the same
--     name that guardian already sees in get_my_guardian_links. On the winner's own row (adult or under 18) it is empty.
--   * private.draw_my_prize: the same column; no API role can run it.
--   * public.admin_list_draw_flags (admins only): one new yes/no/unknown, draw_on: was the draw on for the account when the mark
--     shown was made. Unknown for marks made while off before this file. No date of birth, as before.
--   * public.draw_age_flags: one new yes/no column, off_flagged_draw_on. The table stays closed to every API role (RLS on, no
--     policy, no grant).
--
-- WHAT IS WRITTEN: off_flagged_draw_on together with every off_flagged_at (private.draw_note_birthdate), emptied wherever
--   off_flagged_at is emptied (the daily cleanup and the admin's clear). No default, no backfill. A mark in flagged_at was only ever
--   made with the draw on, so it needs no column.
-- Nothing else changes: the other columns of a prize, which rows are shown, who gets the code, and every other rule.
--
-- UNDO: 20261354_undo_checkin_draw_child_name.sql (held). The held undo 20261349 still applies after this file.
--
--   gh workflow run supabase-migrate -f file=20261353_checkin_draw_child_name.sql     (dry), then -f apply=true
-- ============================================================================

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $pre$
DECLARE
  r     record;
  v_md5 text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261352_checkin_open_prize.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261352_checkin_open_prize.sql is not recorded as applied. Nothing applied.';
  END IF;
  -- each body is the one this file was written against (md5 as 20261352 / 20261351 left it), or this file's own
  FOR r IN SELECT * FROM (VALUES
      ('private.draw_my_prize(uuid,text,timestamptz)', '744d3f3cda3910a93f2ffa131c6292e4', '63853d57af1ebb0e8384ace2307fd7d5'),
      ('public.get_my_prize(text)', '7f1a35e4a3dc04b47f9c7f5a985068db', '7f1a35e4a3dc04b47f9c7f5a985068db'),
      ('private.draw_note_birthdate()', 'cb791901b7ac30687c7243033b3747be', 'fac3e891ef05c48053aaaffda21083e2'),
      ('private.draw_cleanup(timestamptz)', '1f76bbb06ef8e252b7584ef17058d87b', '8de566789f5882a0f13286d46c7a491e'),
      ('public.admin_list_draw_flags()', '44a8a935980f9629165f85ba19948fbb', '458132784760835f6f8cfa7fed97ca27'),
      ('public.admin_clear_draw_flag(uuid)', 'edf0e0380f1bae02ce2f6c477b1292c4', '67c05860f4f94733487432e7be4fcb41')) AS v(sig, before, after) LOOP
    SELECT md5(p.prosrc) INTO v_md5 FROM pg_proc p WHERE p.oid = to_regprocedure(r.sig);
    IF v_md5 IS DISTINCT FROM r.before AND v_md5 IS DISTINCT FROM r.after THEN
      RAISE EXCEPTION 'REFUSING: % is not the text this file was written against (live md5 %, expected % or %). Nothing applied.', r.sig, COALESCE(v_md5, '(missing)'), r.before, r.after;
    END IF;
    PERFORM set_config('ada.m1353_' || md5(r.sig), (SELECT p.proowner::regrole::text || ' ' || COALESCE(p.proacl::text, 'default') FROM pg_proc p WHERE p.oid = to_regprocedure(r.sig)), true);
  END LOOP;
  PERFORM set_config('ada.m1353_mode', COALESCE((SELECT s.mode FROM public.checkin_part_settings s WHERE s.part = 'draw'), '(no row)'), true);
END $pre$;

ALTER TABLE public.draw_age_flags ADD COLUMN IF NOT EXISTS off_flagged_draw_on boolean;

-- the return type of these two changes, so drop and create (both are called by name, nothing depends on them)
DROP FUNCTION public.get_my_prize(text);
DROP FUNCTION private.draw_my_prize(uuid,text,timestamptz);

CREATE OR REPLACE FUNCTION private.draw_my_prize(p_uid uuid, p_lang text, p_now timestamptz)
  RETURNS TABLE(week_id uuid, role text, prize text, partner_name text, award_on date, code text, expires_at timestamptz, state text, seen boolean, guardian_ready boolean, child_name text)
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
              ELSE private.draw_valid_guardian(d.user_id, p_now) IS NOT NULL END,
         -- the winner's name, for their guardian only: the same text guardian_mine shows for that child
         CASE WHEN r.role = 'guardian' THEN (SELECT COALESCE(NULLIF(btrim(p.display_name), ''), split_part(btrim(p.full_name), ' ', 1), '')
                                               FROM public.profiles p WHERE p.id = d.user_id) END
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
  RETURNS TABLE(week_id uuid, role text, prize text, partner_name text, award_on date, code text, expires_at timestamptz, state text, seen boolean, guardian_ready boolean, child_name text)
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
        INSERT INTO public.draw_age_flags (user_id, off_flagged_at, off_flagged_draw_on) VALUES (NEW.id, now(), NOT v_off)
        ON CONFLICT (user_id) DO UPDATE SET off_flagged_at = excluded.off_flagged_at, off_flagged_draw_on = excluded.off_flagged_draw_on;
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
    UPDATE public.draw_age_flags SET off_flagged_at = NULL, off_removed_minor_at = NULL, off_flagged_draw_on = NULL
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
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('user_id', f.user_id, 'name', COALESCE(p.full_name, p.display_name), 'flagged_at', f.at, 'draw_on', f.draw_on)
                                    ORDER BY f.at), '[]'::jsonb)
            FROM (SELECT x.user_id, CASE WHEN x.flagged_at IS NOT NULL AND x.cleared_at IS NULL THEN x.flagged_at ELSE x.off_flagged_at END AS at,
                         CASE WHEN x.flagged_at IS NOT NULL AND x.cleared_at IS NULL THEN true ELSE x.off_flagged_draw_on END AS draw_on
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
         off_flagged_at = NULL, off_removed_minor_at = NULL, off_flagged_draw_on = NULL
   WHERE user_id = p_user_id AND flagged_at IS NOT NULL AND cleared_at IS NULL;
  IF FOUND THEN RETURN; END IF;
  -- only a note made while off is open: the other columns stay as they are
  UPDATE public.draw_age_flags SET off_flagged_at = NULL, off_removed_minor_at = NULL, off_flagged_draw_on = NULL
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

-- verification:begin
DO $chk$
DECLARE
  r     record;
  v_got text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('private.draw_my_prize(uuid,text,timestamptz)', '', '63853d57af1ebb0e8384ace2307fd7d5'),
      ('public.get_my_prize(text)', 'authenticated', '7f1a35e4a3dc04b47f9c7f5a985068db'),
      ('private.draw_note_birthdate()', '', 'fac3e891ef05c48053aaaffda21083e2'),
      ('private.draw_cleanup(timestamptz)', '', '8de566789f5882a0f13286d46c7a491e'),
      ('public.admin_list_draw_flags()', 'authenticated', '458132784760835f6f8cfa7fed97ca27'),
      ('public.admin_clear_draw_flag(uuid)', 'authenticated', '67c05860f4f94733487432e7be4fcb41')) AS v(sig, grantees, body) LOOP
    IF to_regprocedure(r.sig) IS NULL THEN RAISE EXCEPTION '1353: % is missing', r.sig; END IF;
    SELECT COALESCE(string_agg(DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE g.rolname::text END, ', ' ORDER BY CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE g.rolname::text END), '')
      INTO v_got
      FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a LEFT JOIN pg_roles g ON g.oid = a.grantee
     WHERE p.oid = to_regprocedure(r.sig) AND a.privilege_type = 'EXECUTE' AND a.grantee <> p.proowner;
    IF v_got IS DISTINCT FROM r.grantees THEN
      RAISE EXCEPTION '1353: EXECUTE on % is "%", expected "%"', r.sig, v_got, r.grantees;
    END IF;
    IF (SELECT p.prosecdef AND p.proconfig IS NOT NULL FROM pg_proc p WHERE p.oid = to_regprocedure(r.sig)) IS DISTINCT FROM true THEN
      RAISE EXCEPTION '1353: % is not SECURITY DEFINER with a pinned search_path', r.sig;
    END IF;
    IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = to_regprocedure(r.sig)) IS DISTINCT FROM r.body THEN
      RAISE EXCEPTION '1353: % is not the body of this file', r.sig;
    END IF;
    IF (SELECT p.proowner::regrole::text || ' ' || COALESCE(p.proacl::text, 'default') FROM pg_proc p WHERE p.oid = to_regprocedure(r.sig)) IS DISTINCT FROM current_setting('ada.m1353_' || md5(r.sig), true) THEN
      RAISE EXCEPTION '1353: the owner or the grants of % changed', r.sig;
    END IF;
  END LOOP;
  FOR r IN SELECT * FROM (VALUES ('private.draw_my_prize(uuid,text,timestamptz)'), ('public.get_my_prize(text)')) AS v(sig) LOOP
    IF pg_get_function_result(to_regprocedure(r.sig)) IS DISTINCT FROM 'TABLE(week_id uuid, role text, prize text, partner_name text, award_on date, code text, expires_at timestamp with time zone, state text, seen boolean, guardian_ready boolean, child_name text)' THEN
      RAISE EXCEPTION '1353: % does not return the columns of this file', r.sig;
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = 'public.draw_age_flags'::regclass AND a.attname = 'off_flagged_draw_on'
                  AND NOT a.attisdropped AND NOT a.attnotnull AND NOT a.atthasdef AND a.atttypid = 'boolean'::regtype) THEN
    RAISE EXCEPTION '1353: draw_age_flags.off_flagged_draw_on is not a nullable boolean without a default';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(ARRAY['anon','authenticated','service_role']) AS g(role)
              WHERE has_table_privilege(g.role, 'public.draw_age_flags', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                 OR has_any_column_privilege(g.role, 'public.draw_age_flags', 'SELECT, INSERT, UPDATE, REFERENCES')) THEN
    RAISE EXCEPTION '1353: an API role holds a privilege on draw_age_flags';
  END IF;
  IF COALESCE((SELECT s.mode FROM public.checkin_part_settings s WHERE s.part = 'draw'), '(no row)') IS DISTINCT FROM current_setting('ada.m1353_mode', true) THEN
    RAISE EXCEPTION '1353: the draw switch changed';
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
VALUES ('20261353_checkin_draw_child_name.sql', '145976b333af260f768f7f71a989f7f1e3e5e91a5ec9227d0cc420577bc296a7')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

NOTIFY pgrst, 'reload schema';
