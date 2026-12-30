-- ============================================================================
-- An open prize stays visible while the weekly draw is off, its winner under 18 can still add a guardian,
-- and a birth-date change from under 18 to 18+ is noted while such a prize is open
-- ============================================================================
-- Changes 20261342 and 20261351. Applied files are never edited. Needs 20261351. Never writes checkin_part_settings.
--
-- OPEN PRIZE: a real draw (not a test), the code is there, not used, not cancelled, not expired.
--
-- WHO CAN READ WHAT, while the draw is off (or, in testers mode, for a person not on the list):
--   * an adult winner of an open prize: their prize, with the code;
--   * a winner under 18 of an open prize: their prize, WITHOUT the code, and whether a guardian can see it;
--   * that winner's current, usable guardian: the prize, with the code;
--   * nobody else, and nothing else. Used, expired, cancelled and test wins show nothing. Signed-out and guests: nothing.
-- public.get_my_prize therefore no longer answers "nothing" just because the draw is off.
-- 'seen' can be marked by exactly the people above, for the prize they see.
--
-- ADDING A GUARDIAN while off: only for a winner under 18 with an open prize. The winner makes a code, an adult claims it, the winner
-- confirms. Each step checks again; if the prize is used, cancelled or expired in between, or the winner has turned 18, the step is
-- refused. An adult who types a code that may not be claimed gets the same answer as for an unknown code, and the try is counted.
-- The invite is listed (get_my_guardian_links) to that winner, and to the adult who claimed it, only while the prize is open.
--
-- With the draw on, every answer is as before. Marking a code used and the prize-week admin list are not changed.
--
-- BIRTH-DATE NOTES (public.draw_age_flags: a mark and a time, never a date of birth)
--   * Draw on for the account: recorded as before, in flagged_at / removed_minor_at. One case goes to off_flagged_at instead: an empty
--     date changed to 18+ where the only noted removal is off_removed_minor_at (recorded while off). flagged_at, removed_minor_at,
--     cleared_at and cleared_by are not touched, so the note stays removable and an admin's clearing stays.
--   * Draw off for the account: recorded only while ANY real prize of a winner under 18 is open (with or without a guardian, and also
--     if that winner has turned 18 since), in off_flagged_at / off_removed_minor_at. An under-18 date taken off and an 18+ date set
--     later counts as one change. With no such prize open, nothing is recorded.
--   * A marked account is refused as a guardian the same way in both cases.
--   * Removal: the daily cleanup (draw-cleanup) empties the two off_ columns once no such prize is open, and deletes a row that then
--     holds nothing. An off change and that cleanup never write the other columns. An admin can clear either kind.
--   * Who can read or write the table: no API role (RLS on, no policy, no grant). Admins see open marks (user id, name, time)
--     through public.admin_list_draw_flags and clear them through public.admin_clear_draw_flag.
--
-- NO UNDO FILE (as with 20261351): reverting is a new numbered file with the earlier bodies. The held undo 20261349 still applies after
-- this file; it leaves private.draw_child_prize_open and private.draw_any_child_prize_open behind, which nothing calls then and no API
-- role can run.
--
--   gh workflow run supabase-migrate -f file=20261352_checkin_open_prize.sql     (dry), then -f apply=true
-- ============================================================================

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $pre$
DECLARE
  r     record;
  v_md5 text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261351_checkin_draw_gaps.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261351_checkin_draw_gaps.sql is not recorded as applied. Nothing applied.';
  END IF;
  -- each body is the one this file was written against (md5 as 20261342 / 20261351 left it), or this file's own
  FOR r IN SELECT * FROM (VALUES
      ('private.draw_my_prize(uuid,text,timestamptz)', '5f1e5557f033f059c4ba7f73df71a2d3', '744d3f3cda3910a93f2ffa131c6292e4'),
      ('private.guardian_gate(uuid,timestamptz)', '8384c610ad93b2b79fce93b4ffac7aa8', '8ffafaba31b41f6f2cd93202ff7634df'),
      ('private.guardian_confirm(uuid,boolean,timestamptz)', 'ae8ecb7f36d73c4baaf30b59d7d30417', 'c7a338abfd1f1acd840e0ea29f79c4e4'),
      ('private.guardian_claim(uuid,text,text,timestamptz)', 'e8dd316123625b53632e7023f6db13f8', 'af2c10d4b5c7651ee3ea553e34a7775a'),
      ('private.guardian_mine(uuid,timestamptz)', 'ab01f9c772e089381e780883e648f56b', '26d3419f8c0e9c1719cd1c2d2c28e2ac'),
      ('public.mark_draw_prize_seen(uuid)', '75064a2de1424273bb4e7a7179d1fcbd', 'f2a379a9fef1458d80b16ba5a0682750'),
      ('private.draw_age_flagged(uuid)', '7876f642752dec7e208e8700ef24e1a5', 'b260c199b85c27e02af1ddf693378e9c'),
      ('private.draw_note_birthdate()', '3f474467a22e1320d1e4d0ad76d2245b', 'cb791901b7ac30687c7243033b3747be'),
      ('private.draw_cleanup(timestamptz)', 'c6969711e9bc402ae20a07855283add0', '1f76bbb06ef8e252b7584ef17058d87b'),
      ('public.admin_list_draw_flags()', 'b9c22fa8ece1bf77ec72204ac2a53d5b', '44a8a935980f9629165f85ba19948fbb'),
      ('public.admin_clear_draw_flag(uuid)', '8aa94b7378da1325749cd20640791db4', 'edf0e0380f1bae02ce2f6c477b1292c4')) AS v(sig, before, after) LOOP
    SELECT md5(p.prosrc) INTO v_md5 FROM pg_proc p WHERE p.oid = to_regprocedure(r.sig);
    IF v_md5 IS DISTINCT FROM r.before AND v_md5 IS DISTINCT FROM r.after THEN
      RAISE EXCEPTION 'REFUSING: % is not the text this file was written against (live md5 %, expected % or %). Nothing applied.', r.sig, COALESCE(v_md5, '(missing)'), r.before, r.after;
    END IF;
    PERFORM set_config('ada.m1352_' || md5(r.sig), (SELECT p.proowner::regrole::text || ' ' || COALESCE(p.proacl::text, 'default') FROM pg_proc p WHERE p.oid = to_regprocedure(r.sig)), true);
  END LOOP;
  SELECT md5(p.prosrc) INTO v_md5 FROM pg_proc p WHERE p.oid = to_regprocedure('private.draw_child_prize_open(uuid,timestamptz)');
  IF v_md5 IS NOT NULL AND v_md5 IS DISTINCT FROM 'a1c34d5649fba9df86073bcbc77fa9a7' THEN
    RAISE EXCEPTION 'REFUSING: private.draw_child_prize_open(uuid,timestamptz) already exists with another body. Nothing applied.';
  END IF;
  SELECT md5(p.prosrc) INTO v_md5 FROM pg_proc p WHERE p.oid = to_regprocedure('private.draw_any_child_prize_open(timestamptz)');
  IF v_md5 IS NOT NULL AND v_md5 IS DISTINCT FROM '7cdf84c1d07f6d92e8f3f95db90762c3' THEN
    RAISE EXCEPTION 'REFUSING: private.draw_any_child_prize_open(timestamptz) already exists with another body. Nothing applied.';
  END IF;
  PERFORM set_config('ada.m1352_mode', COALESCE((SELECT s.mode FROM public.checkin_part_settings s WHERE s.part = 'draw'), '(no row)'), true);
END $pre$;

-- A winner under 18 with a real prize still to be collected. Someone who has turned 18 since winning is not one.
CREATE OR REPLACE FUNCTION private.draw_child_prize_open(p_uid uuid, p_now timestamptz)
  RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.draw_wins d JOIN public.draw_weeks w ON w.id = d.week_id
                  WHERE d.user_id = p_uid AND d.needs_guardian AND NOT w.is_test AND d.code IS NOT NULL
                    AND d.used_at IS NULL AND d.cancelled_at IS NULL AND d.expires_at > p_now)
     AND NOT private.draw_self_adult(p_uid, p_now)
$fn$;

-- role: 'winner' (adult, with the code), 'child' (no code), 'guardian' (with the code, only while valid). guardian_ready: for 'child' only.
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

-- ─── Adding a guardian ──────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION private.guardian_gate(p_uid uuid, p_now timestamptz)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
BEGIN
  IF p_uid IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF private.part_mode(p_uid, 'draw') = 'off' AND NOT private.draw_child_prize_open(p_uid, p_now) THEN RAISE EXCEPTION 'PART_OFF'; END IF;
  IF EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_uid AND p.ugc_banned_until > p_now) THEN RAISE EXCEPTION 'BANNED'; END IF;
  IF NOT private.draw_account_open(p_uid, p_now) THEN RAISE EXCEPTION 'NOT_OPEN'; END IF;
END;
$fn$;

-- TOO_MANY and INVALID are RESULTS, not errors, so a wrong attempt stays counted. Wrong, expired, used, claimed and own all answer the same bytes.
CREATE OR REPLACE FUNCTION private.guardian_claim(p_uid uuid, p_code text, p_consent text, p_now timestamptz)
  RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  l       jsonb := private.draw_limits();
  v_bad   text;
  v_i     record;
  v_until timestamptz;
BEGIN
  -- guardian_gate without PART_OFF: the switch is read for the invite below, so a code that may not be claimed answers like an unknown one.
  IF p_uid IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_uid AND p.ugc_banned_until > p_now) THEN RAISE EXCEPTION 'BANNED'; END IF;
  IF NOT private.draw_account_open(p_uid, p_now) THEN RAISE EXCEPTION 'NOT_OPEN'; END IF;
  v_bad := private.guardian_adult_problem(p_uid, p_now);
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION '%', v_bad; END IF;
  IF p_consent IS DISTINCT FROM l ->> 'consent_version' THEN RAISE EXCEPTION 'CONSENT_NEEDED'; END IF;

  PERFORM pg_advisory_xact_lock(hashtext('ada.guardian_adult'), hashtext(p_uid::text));
  SELECT g.paused_until INTO v_until FROM public.guardian_pause g WHERE g.only_row;
  IF v_until > p_now
     OR (SELECT count(*) FROM public.guardian_attempts a WHERE a.user_id = p_uid AND a.at > p_now - interval '1 hour') >= (l ->> 'wrong_per_hour')::int
     OR (SELECT count(*) FROM public.guardian_attempts a WHERE a.user_id = p_uid AND a.at > p_now - interval '24 hours') >= (l ->> 'wrong_per_day')::int THEN
    RETURN jsonb_build_object('ok', false, 'code', 'TOO_MANY');
  END IF;

  SELECT i.id, i.child_id INTO v_i FROM public.guardian_invites i
   WHERE i.code = btrim(p_code) AND i.ended_at IS NULL AND i.claimed_by IS NULL AND i.expires_at > p_now AND i.child_id <> p_uid
     AND private.draw_account_open(i.child_id, p_now) AND NOT private.draw_self_adult(i.child_id, p_now)
     AND private.draw_valid_guardian(i.child_id, p_now) IS NULL
     AND (private.part_mode(p_uid, 'draw') <> 'off' OR private.draw_child_prize_open(i.child_id, p_now))
   FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO public.guardian_attempts (user_id, at) VALUES (p_uid, p_now);
    IF (SELECT count(*) FROM public.guardian_attempts a WHERE a.at > p_now - interval '1 hour') >= (l ->> 'wrong_all_per_hour')::int THEN
      -- The row update is the once-per-pause lock.
      UPDATE public.guardian_pause SET paused_until = p_now + interval '1 hour'
       WHERE only_row AND (paused_until IS NULL OR paused_until <= p_now);
      IF FOUND THEN
        PERFORM private.draw_tell_admins('Guardian code entry is paused for one hour: too many wrong codes.');
      END IF;
    END IF;
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID');
  END IF;

  UPDATE public.guardian_invites SET claimed_by = p_uid, claimed_at = p_now, consent_version = p_consent WHERE id = v_i.id;
  PERFORM public.draw_notify(v_i.child_id, 'guardian_request');
  RETURN jsonb_build_object('ok', true, 'child_initial',
    (SELECT left(COALESCE(NULLIF(btrim(p.display_name), ''), btrim(p.full_name), ''), 1) FROM public.profiles p WHERE p.id = v_i.child_id));
END;
$fn$;

CREATE OR REPLACE FUNCTION private.guardian_confirm(p_uid uuid, p_yes boolean, p_now timestamptz)
  RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_i record;
BEGIN
  IF p_uid IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF private.part_mode(p_uid, 'draw') = 'off' AND NOT private.draw_child_prize_open(p_uid, p_now) THEN RAISE EXCEPTION 'PART_OFF'; END IF;
  SELECT i.id, i.claimed_by, i.expires_at, i.consent_version INTO v_i FROM public.guardian_invites i
   WHERE i.child_id = p_uid AND i.ended_at IS NULL AND i.claimed_by IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOTHING_WAITING'; END IF;
  IF p_yes IS NOT TRUE THEN   -- saying no is always allowed; it cancels the code too
    UPDATE public.guardian_invites SET ended_at = p_now WHERE id = v_i.id;
    RETURN jsonb_build_object('ok', true, 'linked', false);
  END IF;
  IF v_i.expires_at <= p_now THEN RAISE EXCEPTION 'EXPIRED'; END IF;
  PERFORM private.guardian_gate(p_uid, p_now);
  IF private.draw_self_adult(p_uid, p_now) THEN RAISE EXCEPTION 'NOT_NEEDED'; END IF;
  IF private.draw_valid_guardian(p_uid, p_now) IS NOT NULL THEN RAISE EXCEPTION 'ALREADY_LINKED'; END IF;

  -- The adult again. One answer for every reason: the teen is not told why.
  PERFORM pg_advisory_xact_lock(hashtext('ada.guardian_adult'), hashtext(v_i.claimed_by::text));
  IF NOT private.draw_account_open(v_i.claimed_by, p_now) OR NOT private.draw_self_adult(v_i.claimed_by, p_now)
     OR (SELECT count(DISTINCT l.child_id) FROM public.guardian_links l
          WHERE l.guardian_id = v_i.claimed_by AND l.child_id <> p_uid
            AND (l.ended_at IS NULL OR l.ended_at > p_now - interval '30 days')) >= (private.draw_limits() ->> 'max_teens')::int THEN
    RAISE EXCEPTION 'GUARDIAN_NOT_ELIGIBLE';
  END IF;

  -- A link whose adult no longer qualifies is replaced.
  UPDATE public.guardian_links SET ended_at = p_now WHERE child_id = p_uid AND ended_at IS NULL;
  INSERT INTO public.guardian_links (child_id, guardian_id, consent_version, accepted_at)
  VALUES (p_uid, v_i.claimed_by, v_i.consent_version, p_now);
  UPDATE public.guardian_invites SET ended_at = p_now WHERE id = v_i.id;

  -- A pause anywhere in the new family covers all of it, so linking and unlinking cannot lift it.
  INSERT INTO public.draw_cooldowns AS d (user_id, is_test, until)
  SELECT f.id, m.is_test, m.until
    FROM private.draw_family(p_uid) AS f(id)
    CROSS JOIN (SELECT c.is_test, max(c.until) AS until FROM public.draw_cooldowns c
                 WHERE c.user_id IN (SELECT x FROM private.draw_family(p_uid) AS x) AND c.until > private.cyprus_day(p_now)
                 GROUP BY c.is_test) m
  ON CONFLICT (user_id, is_test) DO UPDATE SET until = greatest(d.until, excluded.until);
  RETURN jsonb_build_object('ok', true, 'linked', true);
END;
$fn$;

-- kind: 'guardian' (mine), 'teen' (I guard): always. 'waiting', 'code', 'claimed' (an invite in progress): only while the draw is on for me,
-- or while the winner it belongs to has an open prize.
CREATE OR REPLACE FUNCTION private.guardian_mine(p_uid uuid, p_now timestamptz)
  RETURNS TABLE(kind text, link_id uuid, other_name text, code text, expires_at timestamptz, since timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
  WITH n AS (SELECT p.id, COALESCE(NULLIF(btrim(p.display_name), ''), split_part(btrim(p.full_name), ' ', 1), '') AS name FROM public.profiles p)
  SELECT x.kind, x.link_id, x.other_name, x.code, x.expires_at, x.since FROM (
    SELECT 'guardian'::text, l.id, n.name, NULL::text, NULL::timestamptz, l.accepted_at, NULL::uuid
      FROM public.guardian_links l JOIN n ON n.id = l.guardian_id WHERE l.child_id = p_uid AND l.ended_at IS NULL
    UNION ALL
    SELECT 'teen', l.id, n.name, NULL, NULL, l.accepted_at, NULL
      FROM public.guardian_links l JOIN n ON n.id = l.child_id WHERE l.guardian_id = p_uid AND l.ended_at IS NULL
    UNION ALL
    SELECT CASE WHEN i.claimed_by IS NULL THEN 'code' ELSE 'waiting' END, NULL, n.name,
           CASE WHEN i.claimed_by IS NULL THEN i.code END, i.expires_at, i.created_at, i.child_id
      FROM public.guardian_invites i LEFT JOIN n ON n.id = i.claimed_by
     WHERE i.child_id = p_uid AND i.ended_at IS NULL AND i.expires_at > p_now
    UNION ALL
    SELECT 'claimed', NULL, left(n.name, 1), NULL, i.expires_at, i.claimed_at, i.child_id
      FROM public.guardian_invites i JOIN n ON n.id = i.child_id
     WHERE i.claimed_by = p_uid AND i.ended_at IS NULL AND i.expires_at > p_now
  ) AS x(kind, link_id, other_name, code, expires_at, since, child_id)
  WHERE p_uid IS NOT NULL AND (x.kind IN ('guardian','teen') OR private.part_mode(p_uid, 'draw') <> 'off'
                             OR private.draw_child_prize_open(x.child_id, p_now))
$fn$;

CREATE OR REPLACE FUNCTION public.mark_draw_prize_seen(p_week_id uuid)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_uid  uuid := private.draw_caller();
  v_role text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  -- the role first: a prize that shows while the draw is off can also be marked seen
  SELECT m.role INTO v_role FROM private.draw_my_prize(v_uid, NULL, now()) m WHERE m.week_id = p_week_id;
  IF v_role IS NULL THEN
    IF private.part_mode(v_uid, 'draw') = 'off' THEN RAISE EXCEPTION 'PART_OFF'; END IF;
    RAISE EXCEPTION 'NOT_FOUND';
  END IF;
  UPDATE public.draw_wins d
     SET seen_at = CASE WHEN v_role <> 'guardian' THEN COALESCE(d.seen_at, now()) ELSE d.seen_at END,
         guardian_seen_at = CASE WHEN v_role = 'guardian' THEN COALESCE(d.guardian_seen_at, now()) ELSE d.guardian_seen_at END
   WHERE d.week_id = p_week_id;
END;
$fn$;

-- ─── The birth-date note ────────────────────────────────────────────────────
ALTER TABLE public.draw_age_flags
  ADD COLUMN IF NOT EXISTS off_flagged_at       timestamptz,
  ADD COLUMN IF NOT EXISTS off_removed_minor_at timestamptz;

-- Any winner under 18 (as at the draw) with a real prize still to be collected.
CREATE OR REPLACE FUNCTION private.draw_any_child_prize_open(p_now timestamptz)
  RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.draw_wins d JOIN public.draw_weeks w ON w.id = d.week_id
                  WHERE d.needs_guardian AND NOT w.is_test AND d.code IS NOT NULL
                    AND d.used_at IS NULL AND d.cancelled_at IS NULL AND d.expires_at > p_now)
$fn$;

CREATE OR REPLACE FUNCTION private.draw_age_flagged(p_uid uuid)
  RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.draw_age_flags f WHERE f.user_id = p_uid
                  AND ((f.flagged_at IS NOT NULL AND f.cleared_at IS NULL) OR f.off_flagged_at IS NOT NULL))
$fn$;

-- A flag and a time, never the dates. A removal column remembers that an under-18 date was taken off, so under-18 -> empty -> 18+ ends in
-- the same flag. Draw on for the account ('testers' for listed testers, 'on' for everyone): flagged_at / removed_minor_at, except that an
-- empty date changed to 18+ resting only on off_removed_minor_at goes to off_flagged_at and touches no other column. Draw off for
-- the account: only while a real prize of a winner under 18 is open, and only off_flagged_at / off_removed_minor_at.
-- A fault here never blocks or fails a profile save (a warning with the function name and SQLSTATE only). Ageing without an edit is not a flag.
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

-- ─── Grants: as before, and nothing for the new functions ───────────────────
DO $grants$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('private.draw_child_prize_open(uuid,timestamptz)', ''),
      ('private.draw_my_prize(uuid,text,timestamptz)', ''),
      ('private.guardian_gate(uuid,timestamptz)', ''),
      ('private.guardian_confirm(uuid,boolean,timestamptz)', ''),
      ('private.guardian_claim(uuid,text,text,timestamptz)', ''),
      ('private.guardian_mine(uuid,timestamptz)', ''),
      ('public.mark_draw_prize_seen(uuid)', 'authenticated'),
      ('private.draw_any_child_prize_open(timestamptz)', ''),
      ('private.draw_age_flagged(uuid)', ''),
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
      ('private.draw_child_prize_open(uuid,timestamptz)', '', 'a1c34d5649fba9df86073bcbc77fa9a7'),
      ('private.draw_my_prize(uuid,text,timestamptz)', '', '744d3f3cda3910a93f2ffa131c6292e4'),
      ('private.guardian_gate(uuid,timestamptz)', '', '8ffafaba31b41f6f2cd93202ff7634df'),
      ('private.guardian_confirm(uuid,boolean,timestamptz)', '', 'c7a338abfd1f1acd840e0ea29f79c4e4'),
      ('private.guardian_claim(uuid,text,text,timestamptz)', '', 'af2c10d4b5c7651ee3ea553e34a7775a'),
      ('private.guardian_mine(uuid,timestamptz)', '', '26d3419f8c0e9c1719cd1c2d2c28e2ac'),
      ('public.mark_draw_prize_seen(uuid)', 'authenticated', 'f2a379a9fef1458d80b16ba5a0682750'),
      ('private.draw_any_child_prize_open(timestamptz)', '', '7cdf84c1d07f6d92e8f3f95db90762c3'),
      ('private.draw_age_flagged(uuid)', '', 'b260c199b85c27e02af1ddf693378e9c'),
      ('private.draw_note_birthdate()', '', 'cb791901b7ac30687c7243033b3747be'),
      ('private.draw_cleanup(timestamptz)', '', '1f76bbb06ef8e252b7584ef17058d87b'),
      ('public.admin_list_draw_flags()', 'authenticated', '44a8a935980f9629165f85ba19948fbb'),
      ('public.admin_clear_draw_flag(uuid)', 'authenticated', 'edf0e0380f1bae02ce2f6c477b1292c4')) AS v(sig, grantees, after) LOOP
    IF to_regprocedure(r.sig) IS NULL THEN RAISE EXCEPTION '1352: % is missing', r.sig; END IF;
    SELECT COALESCE(string_agg(DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE g.rolname::text END, ', ' ORDER BY CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE g.rolname::text END), '')
      INTO v_got
      FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a LEFT JOIN pg_roles g ON g.oid = a.grantee
     WHERE p.oid = to_regprocedure(r.sig) AND a.privilege_type = 'EXECUTE' AND a.grantee <> p.proowner;
    IF v_got IS DISTINCT FROM r.grantees THEN
      RAISE EXCEPTION '1352: EXECUTE on % is "%", expected "%"', r.sig, v_got, r.grantees;
    END IF;
    IF (SELECT p.prosecdef AND p.proconfig IS NOT NULL FROM pg_proc p WHERE p.oid = to_regprocedure(r.sig)) IS DISTINCT FROM true THEN
      RAISE EXCEPTION '1352: % is not SECURITY DEFINER with a pinned search_path', r.sig;
    END IF;
    IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = to_regprocedure(r.sig)) IS DISTINCT FROM r.after THEN
      RAISE EXCEPTION '1352: % is not the body of this file', r.sig;
    END IF;
  END LOOP;
  FOR r IN SELECT * FROM (VALUES
      ('private.draw_my_prize(uuid,text,timestamptz)'),
      ('private.guardian_gate(uuid,timestamptz)'),
      ('private.guardian_confirm(uuid,boolean,timestamptz)'),
      ('private.guardian_claim(uuid,text,text,timestamptz)'),
      ('private.guardian_mine(uuid,timestamptz)'),
      ('public.mark_draw_prize_seen(uuid)'),
      ('private.draw_age_flagged(uuid)'),
      ('private.draw_note_birthdate()'),
      ('private.draw_cleanup(timestamptz)'),
      ('public.admin_list_draw_flags()'),
      ('public.admin_clear_draw_flag(uuid)')) AS v(sig) LOOP
    IF (SELECT p.proowner::regrole::text || ' ' || COALESCE(p.proacl::text, 'default') FROM pg_proc p WHERE p.oid = to_regprocedure(r.sig)) IS DISTINCT FROM current_setting('ada.m1352_' || md5(r.sig), true) THEN
      RAISE EXCEPTION '1352: the owner or the grants of % changed', r.sig;
    END IF;
  END LOOP;
  IF COALESCE((SELECT s.mode FROM public.checkin_part_settings s WHERE s.part = 'draw'), '(no row)') IS DISTINCT FROM current_setting('ada.m1352_mode', true) THEN
    RAISE EXCEPTION '1352: the draw switch changed';
  END IF;
  IF (SELECT count(*) FROM pg_attribute a WHERE a.attrelid = 'public.draw_age_flags'::regclass AND NOT a.attisdropped AND NOT a.attnotnull
        AND a.attname IN ('off_flagged_at','off_removed_minor_at') AND a.atttypid = 'timestamptz'::regtype) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION '1352: draw_age_flags lacks the two nullable timestamptz columns';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(ARRAY['anon','authenticated','service_role']) AS g(role)
              WHERE has_table_privilege(g.role, 'public.draw_age_flags', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                 OR has_any_column_privilege(g.role, 'public.draw_age_flags', 'SELECT, INSERT, UPDATE, REFERENCES')) THEN
    RAISE EXCEPTION '1352: an API role holds a privilege on draw_age_flags';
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
VALUES ('20261352_checkin_open_prize.sql', '1e774b4c95d1ea0a5703fd0efc41e4e2c754f9dea6f3ff8575f90b83a7227df5')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

NOTIFY pgrst, 'reload schema';
