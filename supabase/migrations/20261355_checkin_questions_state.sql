-- ═══════════════════════════════════════════════════════════════════════════
-- 20261355 — Check-in question: whether one is waiting, a rule for when a place is served, and admin delete
-- ═══════════════════════════════════════════════════════════════════════════
--
-- CHANGES NO SWITCH and writes no row but its ledger stamp. It carries no question and no story.
--   1. question_state(check-in): 'ready', 'tried' or 'none', so the app can tell before it starts a question. It writes nothing and uses up nothing.
--   2. A place is served only with an active story and at least 2 active questions (private.question_place_open, the one place this is written).
--      A third active question joins with no change in the app.
--   3. Admin can delete a switched-off question or story.
--
-- WHO CAN DO WHAT
--   - Guests and signed-out: nothing. A guest who calls question_state reads 'none'; signed-out may not call it.
--   - A signed-in account: question_state, about its own check-in only. Someone else's check-in, or an unknown one, reads 'none'. The answer is
--     one of the three words: no question, no story, no place.
--   - Admin accounts: admin_delete_question and admin_delete_place_story.
--   - private.question_place_open and private.question_state: no client role. The three question tables stay closed to every client role.
--
-- THE RULES
--   - 'tried': this person already had the question for that place and day, whatever came of it.
--   - A question a person was already served still replays when its place has since stopped being served.
--   - A question is deleted only when switched off and every attempt at it belongs to a tester account (those attempts go with it). A story only
--     when switched off. No ticket and no check-in is removed.
--
-- APPLY ORDER: after 20261343. Replaces private.question_start (one line more) and REFUSES unless the live one is the 20261343 body or
--   already this one: safe to run again.
-- UNDO: 20261356_undo_checkin_questions_state.sql (held).
--
-- gh workflow run supabase-migrate -f file=20261355_checkin_questions_state.sql
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $pre$
DECLARE
  r     record;
  v_md5 text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261343_checkin_questions.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261343_checkin_questions.sql is not recorded in the ledger. Nothing applied.';
  END IF;
  IF to_regprocedure('private.part_mode(uuid,text)') IS NULL OR to_regprocedure('private.draw_caller()') IS NULL
     OR to_regprocedure('private.admin_gate()') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: a helper of 20261290 / 20261341 / 20261342 is missing. Nothing applied.';
  END IF;
  SELECT md5(p.prosrc) INTO v_md5 FROM pg_proc p WHERE p.oid = to_regprocedure('private.question_start(uuid,uuid,uuid,text,boolean,timestamptz)');
  IF v_md5 IS NULL OR v_md5 NOT IN ('205b4572db0c388f1e486cbca0fbef57', 'a5f6ef688d605c583e90ba8209838ddc') THEN
    RAISE EXCEPTION 'REFUSING: private.question_start is not the text this file was written against (live md5 %, expected % or %). Nothing applied.',
      COALESCE(v_md5, '(function missing)'), '205b4572db0c388f1e486cbca0fbef57', 'a5f6ef688d605c583e90ba8209838ddc';
  END IF;
  -- the new ones: absent, or already this file's
  FOR r IN SELECT * FROM (VALUES
      ('private.question_place_open(uuid)', 'f57b579cd482643a62416b70434a3e8f'),
      ('private.question_state(uuid,uuid,timestamptz)', '47909127390d1eed55f1a8161e72247d'),
      ('public.question_state(uuid)', '48a0664e46471435fcdb442fc31402f1'),
      ('public.admin_delete_question(uuid)', '8e90d7095a801194561593075c0fef71'),
      ('public.admin_delete_place_story(uuid)', 'd5a7321d74ba7bf9602e1dffc05601a8')) AS v(sig, after) LOOP
    SELECT md5(p.prosrc) INTO v_md5 FROM pg_proc p WHERE p.oid = to_regprocedure(r.sig);
    IF v_md5 IS NOT NULL AND v_md5 IS DISTINCT FROM r.after THEN
      RAISE EXCEPTION 'REFUSING: % already exists with another body (live md5 %, expected %). Nothing applied.', r.sig, v_md5, r.after;
    END IF;
  END LOOP;
  PERFORM set_config('ada.m1355_start', (SELECT p.proowner::regrole::text || ' ' || COALESCE(p.proacl::text, 'default') FROM pg_proc p WHERE p.oid = to_regprocedure('private.question_start(uuid,uuid,uuid,text,boolean,timestamptz)')), true);
  PERFORM set_config('ada.m1355_modes', COALESCE((SELECT string_agg(s.part || '=' || s.mode, ',' ORDER BY s.part) FROM public.checkin_part_settings s), '(no row)'), true);
END $pre$;

-- ─── 1. When a place is served ──────────────────────────────────────────────
CREATE OR REPLACE FUNCTION private.question_place_open(p_place_id uuid)
  RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.place_stories s WHERE s.place_id = p_place_id AND s.is_active)
     AND (SELECT count(*) FROM public.checkin_questions x WHERE x.place_id = p_place_id AND x.is_active) >= 2
$fn$;

-- ─── 2. question_start: the 20261343 body and the one line that asks it ─────
CREATE OR REPLACE FUNCTION private.question_start(p_uid uuid, p_checkin_id uuid, p_request_id uuid, p_lang text, p_more_time boolean, p_now timestamptz)
  RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  c       record;
  a       record;
  q       record;
  v_perms constant text[] := ARRAY['012','021','102','120','201','210'];
  v_pick  bigint;
  v_order smallint[];
  v_id    uuid;
BEGIN
  IF p_uid IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF private.part_mode(p_uid, 'questions') = 'off' THEN RAISE EXCEPTION 'PART_OFF'; END IF;
  IF EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_uid AND p.ugc_banned_until > p_now) THEN RAISE EXCEPTION 'BANNED'; END IF;
  IF p_request_id IS NULL THEN RAISE EXCEPTION 'BAD_SHAPE'; END IF;
  SELECT k.id, k.place_id, k.checked_in_on, k.verified_at INTO c FROM public.checkins k WHERE k.id = p_checkin_id AND k.user_id = p_uid;
  IF NOT FOUND THEN RAISE EXCEPTION 'CHECKIN_NOT_FOUND'; END IF;

  -- A lost reply: the same request gets the same question on the same clock.
  SELECT x.id, x.request_id, x.result INTO a FROM public.question_attempts x
   WHERE x.user_id = p_uid AND x.place_id = c.place_id AND x.day = c.checked_in_on;
  IF FOUND THEN
    IF a.request_id = p_request_id AND a.result = 'open' THEN RETURN private.question_served(a.id, p_lang, p_now); END IF;
    RAISE EXCEPTION 'ALREADY_ASKED';
  END IF;

  IF (c.verified_at >= p_now - interval '15 minutes') IS NOT TRUE THEN RAISE EXCEPTION 'TOO_LATE'; END IF;
  IF NOT private.question_place_open(c.place_id) THEN RAISE EXCEPTION 'NO_QUESTION'; END IF;

  -- One this person never had here, at random; once all are used, the one seen longest ago. A Google place has no place_id and so no question.
  SELECT x.id, x.question_i18n, x.options_i18n, x.correct_index INTO q
    FROM public.checkin_questions x
   WHERE x.place_id = c.place_id AND x.is_active
   ORDER BY (SELECT max(h.started_at) FROM public.question_attempts h WHERE h.user_id = p_uid AND h.question_id = x.id) ASC NULLS FIRST,
            private.random48()
   LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'NO_QUESTION'; END IF;

  LOOP
    v_pick := private.draw_index(private.random48(), 6);
    EXIT WHEN v_pick IS NOT NULL;
  END LOOP;
  -- v_order[shown position] = which stored option sits there
  v_order := string_to_array(v_perms[v_pick + 1], NULL)::smallint[];

  INSERT INTO public.question_attempts (user_id, place_id, question_id, day, checkin_id, request_id, option_order, correct_shown, shown, started_at, deadline_at)
  VALUES (p_uid, c.place_id, q.id, c.checked_in_on, c.id, p_request_id, v_order, array_position(v_order, q.correct_index) - 1,
          jsonb_build_object('question', q.question_i18n, 'options',
            jsonb_build_array(q.options_i18n -> v_order[1]::int, q.options_i18n -> v_order[2]::int, q.options_i18n -> v_order[3]::int)),
          p_now, p_now + make_interval(secs => CASE WHEN p_more_time THEN 40 ELSE 20 END + 3))
  ON CONFLICT (user_id, place_id, day) DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN   -- two starts at once: the unique key decided
    SELECT x.id INTO v_id FROM public.question_attempts x
     WHERE x.user_id = p_uid AND x.place_id = c.place_id AND x.day = c.checked_in_on AND x.request_id = p_request_id AND x.result = 'open';
    IF v_id IS NULL THEN RAISE EXCEPTION 'ALREADY_ASKED'; END IF;
  END IF;
  RETURN private.question_served(v_id, p_lang, p_now);
END;
$fn$;

-- ─── 3. Is there a question for this check-in ───────────────────────────────
-- Writes nothing and never raises.
CREATE OR REPLACE FUNCTION private.question_state(p_uid uuid, p_checkin_id uuid, p_now timestamptz)
  RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  c record;
BEGIN
  -- the same checks as question_start, in the same order
  IF p_uid IS NULL THEN RETURN 'none'; END IF;
  IF private.part_mode(p_uid, 'questions') = 'off' THEN RETURN 'none'; END IF;
  IF EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_uid AND p.ugc_banned_until > p_now) THEN RETURN 'none'; END IF;
  SELECT k.place_id, k.checked_in_on, k.verified_at INTO c FROM public.checkins k WHERE k.id = p_checkin_id AND k.user_id = p_uid;
  IF NOT FOUND THEN RETURN 'none'; END IF;
  IF EXISTS (SELECT 1 FROM public.question_attempts x WHERE x.user_id = p_uid AND x.place_id = c.place_id AND x.day = c.checked_in_on) THEN RETURN 'tried'; END IF;
  IF (c.verified_at >= p_now - interval '15 minutes') IS NOT TRUE THEN RETURN 'none'; END IF;
  IF NOT private.question_place_open(c.place_id) THEN RETURN 'none'; END IF;
  RETURN 'ready';
END;
$fn$;

CREATE OR REPLACE FUNCTION public.question_state(p_checkin_id uuid)
  RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
BEGIN
  RETURN private.question_state(private.draw_caller(), p_checkin_id, now());
END;
$fn$;

-- ─── 4. Admin delete ────────────────────────────────────────────────────────
-- Refusals never repeat a text or an id: error messages reach the logs.
CREATE OR REPLACE FUNCTION public.admin_delete_question(p_id uuid)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_active boolean;
BEGIN
  PERFORM private.admin_gate();
  -- its own statement: a start in flight holds the row, and the next statement sees what it wrote
  SELECT x.is_active INTO v_active FROM public.checkin_questions x WHERE x.id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF v_active THEN RAISE EXCEPTION 'STILL_ACTIVE'; END IF;
  IF EXISTS (SELECT 1 FROM public.question_attempts a
              WHERE a.question_id = p_id AND NOT EXISTS (SELECT 1 FROM public.checkin_testers t WHERE t.user_id = a.user_id)) THEN
    RAISE EXCEPTION 'HAS_ATTEMPTS';
  END IF;
  DELETE FROM public.checkin_questions WHERE id = p_id;   -- testers' attempts go with it
END;
$fn$;

CREATE OR REPLACE FUNCTION public.admin_delete_place_story(p_place_id uuid)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_active boolean;
BEGIN
  PERFORM private.admin_gate();
  SELECT x.is_active INTO v_active FROM public.place_stories x WHERE x.place_id = p_place_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF v_active THEN RAISE EXCEPTION 'STILL_ACTIVE'; END IF;
  -- attempts and tickets do not refer to a story
  DELETE FROM public.place_stories WHERE place_id = p_place_id;
END;
$fn$;

-- ─── 5. Grants: everything closed, then only what a client calls ────────────
DO $grants$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('private.question_place_open(uuid)', ''),
      ('private.question_state(uuid,uuid,timestamptz)', ''),
      ('public.question_state(uuid)', 'authenticated'),
      ('public.admin_delete_question(uuid)', 'authenticated'),
      ('public.admin_delete_place_story(uuid)', 'authenticated')) AS v(sig, grantees) LOOP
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
      ('private.question_place_open(uuid)', '', 'f57b579cd482643a62416b70434a3e8f'),
      ('private.question_state(uuid,uuid,timestamptz)', '', '47909127390d1eed55f1a8161e72247d'),
      ('public.question_state(uuid)', 'authenticated', '48a0664e46471435fcdb442fc31402f1'),
      ('public.admin_delete_question(uuid)', 'authenticated', '8e90d7095a801194561593075c0fef71'),
      ('public.admin_delete_place_story(uuid)', 'authenticated', 'd5a7321d74ba7bf9602e1dffc05601a8'),
      ('private.question_start(uuid,uuid,uuid,text,boolean,timestamptz)', '', 'a5f6ef688d605c583e90ba8209838ddc')) AS v(sig, grantees, body) LOOP
    IF to_regprocedure(r.sig) IS NULL THEN RAISE EXCEPTION '1355: % is missing', r.sig; END IF;
    SELECT COALESCE(string_agg(DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE g.rolname::text END, ', ' ORDER BY CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE g.rolname::text END), '')
      INTO v_got
      FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a LEFT JOIN pg_roles g ON g.oid = a.grantee
     WHERE p.oid = to_regprocedure(r.sig) AND a.privilege_type = 'EXECUTE' AND a.grantee <> p.proowner;
    IF v_got IS DISTINCT FROM r.grantees THEN
      RAISE EXCEPTION '1355: EXECUTE on % is "%", expected "%"', r.sig, v_got, r.grantees;
    END IF;
    IF (SELECT p.prosecdef AND p.proconfig IS NOT NULL FROM pg_proc p WHERE p.oid = to_regprocedure(r.sig)) IS DISTINCT FROM true THEN
      RAISE EXCEPTION '1355: % is not SECURITY DEFINER with a pinned search_path', r.sig;
    END IF;
    IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = to_regprocedure(r.sig)) IS DISTINCT FROM r.body THEN
      RAISE EXCEPTION '1355: % is not the body of this file', r.sig;
    END IF;
  END LOOP;
  IF (SELECT p.proowner::regrole::text || ' ' || COALESCE(p.proacl::text, 'default') FROM pg_proc p WHERE p.oid = to_regprocedure('private.question_start(uuid,uuid,uuid,text,boolean,timestamptz)'))
     IS DISTINCT FROM current_setting('ada.m1355_start', true) THEN
    RAISE EXCEPTION '1355: the owner or the grants of private.question_start changed';
  END IF;
  IF COALESCE((SELECT string_agg(s.part || '=' || s.mode, ',' ORDER BY s.part) FROM public.checkin_part_settings s), '(no row)')
     IS DISTINCT FROM current_setting('ada.m1355_modes', true) THEN
    RAISE EXCEPTION '1355: a switch changed';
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
VALUES ('20261355_checkin_questions_state.sql', '5c848aee30c0c1f1380f31d7af1d656eb17b1b5566482a7a39477a227282671d')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

NOTIFY pgrst, 'reload schema';
