-- ═══════════════════════════════════════════════════════════════════════════
-- 20261343 — Check-ins: one question and a place story after a check-in
-- ═══════════════════════════════════════════════════════════════════════════
--
-- SHIPS OFF. The questions switch (checkin_part_settings, 20261341) stays 'off': question_start raises PART_OFF. No function here can set it to 'on'.
-- It carries no question and no story: those are typed into Admin, never committed (this repo and its Actions logs are public).
-- Works with the draw off: the result and the story, and no ticket.
--
-- WHO CAN DO WHAT
--   - checkin_questions, place_stories, question_attempts: nobody directly (RLS on, no policy, no grant, service_role included).
--   - Guests and signed-out: nothing.
--   - A signed-in account: question_start (only for its own check-in; the question and three shuffled options, never the answer),
--     question_answer and question_close (only its own attempt). The right position and the story come in the answer reply only.
--   - Admin accounts: the admin_ functions, the only way to read the answers. Every save is stored switched off. There is no delete function.
--
-- THE RULES
--   - One attempt per person, place and Cyprus day of the check-in, used up when served. The attempt holds the check-in id as a plain value,
--     so deleting the check-in and checking in again gives no second question and no second bonus.
--   - Attempts of a deleted check-in are removed once their day is over; the rest go with the account.
--
-- APPLY ORDER: after 20261342. Replaces no existing function. Safe to run again.
-- UNDO: 20261348_undo_checkin_questions.sql (held).
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $pre$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261342_checkin_draw.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261342_checkin_draw.sql is not recorded in the ledger. Nothing applied.';
  END IF;
  IF to_regprocedure('private.part_mode(uuid,text)') IS NULL OR to_regprocedure('private.admin_gate()') IS NULL
     OR to_regprocedure('private.cyprus_day(timestamptz)') IS NULL OR to_regprocedure('private.grant_ticket(uuid,text,timestamptz)') IS NULL
     OR to_regprocedure('private.random48()') IS NULL OR to_regprocedure('private.draw_index(bigint,bigint)') IS NULL
     OR to_regprocedure('private.draw_caller()') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: a helper of 20261290 / 20261341 / 20261342 is missing. Nothing applied.';
  END IF;
END $pre$;

-- ─── 1. What a complete text is ─────────────────────────────────────────────
-- The nine app languages, full English names (the LANGUAGES keys in constants/i18n.js).
CREATE OR REPLACE FUNCTION private.question_langs()
  RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path TO ''
AS $fn$ SELECT ARRAY['English','Turkish','Arabic','Russian','Greek','French','Spanish','German','Persian'] $fn$;

-- An object of language name -> string, no other key, none longer than p_max. p_complete: all nine, each with something in it.
CREATE OR REPLACE FUNCTION private.question_text_ok(p_text jsonb, p_max integer, p_complete boolean)
  RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO ''
AS $fn$
  SELECT CASE WHEN jsonb_typeof(p_text) IS DISTINCT FROM 'object' THEN false ELSE
    NOT EXISTS (SELECT 1 FROM jsonb_each(p_text) e
                 WHERE e.key <> ALL (private.question_langs()) OR jsonb_typeof(e.value) <> 'string' OR char_length(e.value #>> '{}') > p_max)
    AND (NOT p_complete OR NOT EXISTS (SELECT 1 FROM unnest(private.question_langs()) l WHERE COALESCE(p_text ->> l, '') !~ '\S'))
  END
$fn$;

-- Exactly three options; no two the same in any language.
CREATE OR REPLACE FUNCTION private.question_options_ok(p_options jsonb, p_complete boolean)
  RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO ''
AS $fn$
  SELECT CASE
    WHEN jsonb_typeof(p_options) IS DISTINCT FROM 'array' THEN false
    WHEN jsonb_array_length(p_options) <> 3 THEN false
    WHEN NOT (private.question_text_ok(p_options -> 0, 120, p_complete) AND private.question_text_ok(p_options -> 1, 120, p_complete)
              AND private.question_text_ok(p_options -> 2, 120, p_complete)) THEN false
    ELSE NOT EXISTS (
      SELECT 1 FROM unnest(private.question_langs()) l
       CROSS JOIN (VALUES (0, 1), (0, 2), (1, 2)) AS v(a, b)
       WHERE lower(btrim(p_options -> v.a ->> l)) = lower(btrim(p_options -> v.b ->> l)))
  END
$fn$;

-- ─── 2. Tables ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.checkin_questions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  place_id      uuid NOT NULL REFERENCES public.places (id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('history','look')),
  question_i18n jsonb NOT NULL,
  options_i18n  jsonb NOT NULL,
  correct_index smallint NOT NULL CHECK (correct_index BETWEEN 0 AND 2),
  source_note   text CHECK (char_length(source_note) <= 1000),
  verified_at   timestamptz,
  is_active     boolean NOT NULL DEFAULT false,
  updated_by    uuid,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT checkin_questions_shape CHECK (private.question_text_ok(question_i18n, 300, false) AND private.question_options_ok(options_i18n, false)),
  CONSTRAINT checkin_questions_active CHECK (NOT is_active OR (verified_at IS NOT NULL
    AND private.question_text_ok(question_i18n, 300, true) AND private.question_options_ok(options_i18n, true)))
);
CREATE INDEX IF NOT EXISTS checkin_questions_place_idx ON public.checkin_questions (place_id);

CREATE TABLE IF NOT EXISTS public.place_stories (
  place_id    uuid PRIMARY KEY REFERENCES public.places (id) ON DELETE CASCADE,
  story_i18n  jsonb NOT NULL,
  source_note text CHECK (char_length(source_note) <= 1000),
  verified_at timestamptz,
  is_active   boolean NOT NULL DEFAULT false,
  updated_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT place_stories_shape CHECK (private.question_text_ok(story_i18n, 1200, false)),
  CONSTRAINT place_stories_active CHECK (NOT is_active OR (verified_at IS NOT NULL AND private.question_text_ok(story_i18n, 1200, true)))
);

-- shown: the question and options exactly as served, so an admin edit cannot change what this person is being asked or which position is right.
-- checkin_id has no foreign key on purpose: the attempt must outlive a deleted check-in.
CREATE TABLE IF NOT EXISTS public.question_attempts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES public.profiles (id) ON DELETE CASCADE,
  place_id      uuid NOT NULL REFERENCES public.places (id) ON DELETE CASCADE,
  question_id   uuid NOT NULL REFERENCES public.checkin_questions (id) ON DELETE CASCADE,
  day           date NOT NULL,
  checkin_id    uuid NOT NULL,
  request_id    uuid NOT NULL,
  option_order  smallint[] NOT NULL,
  correct_shown smallint NOT NULL CHECK (correct_shown BETWEEN 0 AND 2),
  shown         jsonb NOT NULL,
  started_at    timestamptz NOT NULL,
  deadline_at   timestamptz NOT NULL,
  result        text NOT NULL DEFAULT 'open' CHECK (result IN ('open','right','wrong','timeout','left')),
  answered_at   timestamptz,
  tickets_added smallint NOT NULL DEFAULT 0,
  CONSTRAINT question_attempts_once UNIQUE (user_id, place_id, day)
);
CREATE INDEX IF NOT EXISTS question_attempts_question_idx ON public.question_attempts (user_id, question_id);
CREATE INDEX IF NOT EXISTS question_attempts_day_idx ON public.question_attempts (day);

DO $lock$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['checkin_questions','place_stories','question_attempts'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated, service_role', t);
  END LOOP;
END $lock$;

-- ─── 3. Playing ─────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION private.question_lang(p_uid uuid, p_lang text)
  RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
  SELECT CASE WHEN p_lang = ANY (private.question_langs()) THEN p_lang
    ELSE COALESCE((SELECT p.preferred_language FROM public.profiles p WHERE p.id = p_uid AND p.preferred_language = ANY (private.question_langs())), 'English') END
$fn$;

-- The start reply, built from the attempt alone. Nothing else may be added here: no answer, no story, no question id, no kind.
CREATE OR REPLACE FUNCTION private.question_served(p_attempt_id uuid, p_lang text, p_now timestamptz)
  RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
  SELECT jsonb_build_object(
    'attempt_id', a.id,
    'question', a.shown -> 'question' ->> private.question_lang(a.user_id, p_lang),
    'options', (SELECT jsonb_agg(o.v ->> private.question_lang(a.user_id, p_lang) ORDER BY o.i)
                  FROM jsonb_array_elements(a.shown -> 'options') WITH ORDINALITY AS o(v, i)),
    -- whole seconds left of the time the person is shown; the 3 s of grace are the server's alone
    'seconds', GREATEST(0, ceil(extract(epoch FROM (a.deadline_at - interval '3 seconds' - p_now)))::integer))
    FROM public.question_attempts a WHERE a.id = p_attempt_id
$fn$;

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

CREATE OR REPLACE FUNCTION private.question_answer(p_uid uuid, p_attempt_id uuid, p_choice integer, p_lang text, p_now timestamptz)
  RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  a        record;
  v_result text;
  v_n      integer := 0;
  v_err    text;
BEGIN
  IF p_uid IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  SELECT x.id, x.place_id, x.checkin_id, x.correct_shown, x.deadline_at, x.result, x.tickets_added INTO a
    FROM public.question_attempts x WHERE x.id = p_attempt_id AND x.user_id = p_uid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ATTEMPT_NOT_FOUND'; END IF;

  v_result := a.result;
  IF v_result = 'open' THEN
    IF p_now > a.deadline_at THEN
      v_result := 'timeout';
    ELSIF p_choice IS NULL OR p_choice NOT BETWEEN 0 AND 2 THEN
      RAISE EXCEPTION 'BAD_CHOICE';
    ELSE
      v_result := CASE WHEN p_choice = a.correct_shown THEN 'right' ELSE 'wrong' END;
    END IF;
    IF v_result = 'right' THEN
      -- grant_ticket decides whether anything is earned. A fault in the draw never breaks an answer: it is noted and the answer goes on.
      BEGIN
        v_n := private.grant_ticket(a.checkin_id, 'question', p_now);
      EXCEPTION WHEN OTHERS THEN
        v_err := SQLSTATE;
        v_n := 0;
        BEGIN
          INSERT INTO public.draw_ticket_misses (checkin_id, error_code) VALUES (a.checkin_id, v_err);
        EXCEPTION WHEN OTHERS THEN
          NULL;
        END;
      END;
    END IF;
    UPDATE public.question_attempts SET result = v_result, answered_at = p_now, tickets_added = v_n WHERE id = a.id;
  ELSE
    v_n := a.tickets_added;   -- the first result wins; a repeat earns nothing and reads the same
  END IF;

  RETURN jsonb_build_object(
    'result', v_result,
    'correct', a.correct_shown,
    'story', (SELECT s.story_i18n ->> private.question_lang(p_uid, p_lang) FROM public.place_stories s WHERE s.place_id = a.place_id AND s.is_active),
    'tickets_added', v_n);
END;
$fn$;

CREATE OR REPLACE FUNCTION public.question_start(p_checkin_id uuid, p_request_id uuid, p_lang text DEFAULT NULL, p_more_time boolean DEFAULT false)
  RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
BEGIN
  RETURN private.question_start(private.draw_caller(), p_checkin_id, p_request_id, p_lang, p_more_time, now());
END;
$fn$;

CREATE OR REPLACE FUNCTION public.question_answer(p_attempt_id uuid, p_choice integer, p_lang text DEFAULT NULL)
  RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
BEGIN
  RETURN private.question_answer(private.draw_caller(), p_attempt_id, p_choice, p_lang, now());
END;
$fn$;

CREATE OR REPLACE FUNCTION public.question_close(p_attempt_id uuid)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_uid uuid := private.draw_caller();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  PERFORM 1 FROM public.question_attempts x WHERE x.id = p_attempt_id AND x.user_id = v_uid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ATTEMPT_NOT_FOUND'; END IF;
  UPDATE public.question_attempts SET result = 'left', answered_at = now() WHERE id = p_attempt_id AND result = 'open';
END;
$fn$;

-- ─── 4. Admin ───────────────────────────────────────────────────────────────
-- Refusals never repeat a question, option or story: error messages reach the logs.
CREATE OR REPLACE FUNCTION public.admin_save_question(p_question jsonb)
  RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_admin uuid := private.admin_gate();
  v_id    uuid;
  v_place uuid;
  v_ver   timestamptz;
BEGIN
  IF jsonb_typeof(p_question) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'BAD_SHAPE'; END IF;
  BEGIN
    v_id    := (p_question ->> 'id')::uuid;
    v_place := (p_question ->> 'place_id')::uuid;
    v_ver   := (p_question ->> 'verified_at')::timestamptz;
  EXCEPTION WHEN data_exception THEN
    RAISE EXCEPTION 'BAD_SHAPE';
  END;
  IF v_place IS NULL
     OR COALESCE(p_question ->> 'kind', '') NOT IN ('history','look')
     OR COALESCE(p_question ->> 'correct_index', '') NOT IN ('0','1','2')
     OR private.question_text_ok(p_question -> 'question_i18n', 300, false) IS NOT TRUE
     OR private.question_options_ok(p_question -> 'options_i18n', false) IS NOT TRUE
     OR char_length(p_question ->> 'source_note') > 1000 THEN
    RAISE EXCEPTION 'BAD_SHAPE';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.places p WHERE p.id = v_place) THEN RAISE EXCEPTION 'PLACE_NOT_FOUND'; END IF;
  IF NOT private.question_text_ok(p_question -> 'question_i18n', 300, true) OR NOT private.question_options_ok(p_question -> 'options_i18n', true) THEN
    RAISE EXCEPTION 'MISSING_LANGUAGE';
  END IF;
  IF v_ver IS NULL THEN RAISE EXCEPTION 'NOT_VERIFIED'; END IF;

  -- Always stored switched off, an edit of a live one included.
  IF v_id IS NULL THEN
    INSERT INTO public.checkin_questions (place_id, kind, question_i18n, options_i18n, correct_index, source_note, verified_at, updated_by)
    VALUES (v_place, p_question ->> 'kind', p_question -> 'question_i18n', p_question -> 'options_i18n', (p_question ->> 'correct_index')::smallint,
            p_question ->> 'source_note', v_ver, v_admin)
    RETURNING id INTO v_id;
  ELSE
    UPDATE public.checkin_questions SET place_id = v_place, kind = p_question ->> 'kind', question_i18n = p_question -> 'question_i18n',
      options_i18n = p_question -> 'options_i18n', correct_index = (p_question ->> 'correct_index')::smallint, source_note = p_question ->> 'source_note',
      verified_at = v_ver, is_active = false, updated_by = v_admin, updated_at = now()
     WHERE id = v_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  END IF;
  RETURN v_id;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.admin_save_place_story(p_story jsonb)
  RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_admin uuid := private.admin_gate();
  v_place uuid;
  v_ver   timestamptz;
BEGIN
  IF jsonb_typeof(p_story) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'BAD_SHAPE'; END IF;
  BEGIN
    v_place := (p_story ->> 'place_id')::uuid;
    v_ver   := (p_story ->> 'verified_at')::timestamptz;
  EXCEPTION WHEN data_exception THEN
    RAISE EXCEPTION 'BAD_SHAPE';
  END;
  IF v_place IS NULL OR private.question_text_ok(p_story -> 'story_i18n', 1200, false) IS NOT TRUE OR char_length(p_story ->> 'source_note') > 1000 THEN
    RAISE EXCEPTION 'BAD_SHAPE';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.places p WHERE p.id = v_place) THEN RAISE EXCEPTION 'PLACE_NOT_FOUND'; END IF;
  IF NOT private.question_text_ok(p_story -> 'story_i18n', 1200, true) THEN RAISE EXCEPTION 'MISSING_LANGUAGE'; END IF;
  IF v_ver IS NULL THEN RAISE EXCEPTION 'NOT_VERIFIED'; END IF;

  INSERT INTO public.place_stories (place_id, story_i18n, source_note, verified_at, updated_by)
  VALUES (v_place, p_story -> 'story_i18n', p_story ->> 'source_note', v_ver, v_admin)
  ON CONFLICT (place_id) DO UPDATE SET story_i18n = excluded.story_i18n, source_note = excluded.source_note, verified_at = excluded.verified_at,
    is_active = false, updated_by = excluded.updated_by, updated_at = now();
  RETURN v_place;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.admin_set_question_active(p_id uuid, p_active boolean)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_admin uuid := private.admin_gate();
  q       record;
BEGIN
  IF p_active IS NULL THEN RAISE EXCEPTION 'BAD_SHAPE'; END IF;
  SELECT x.question_i18n, x.options_i18n, x.verified_at INTO q FROM public.checkin_questions x WHERE x.id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF p_active THEN
    IF q.verified_at IS NULL THEN RAISE EXCEPTION 'NOT_VERIFIED'; END IF;
    IF NOT private.question_text_ok(q.question_i18n, 300, true) OR NOT private.question_options_ok(q.options_i18n, true) THEN
      RAISE EXCEPTION 'MISSING_LANGUAGE';
    END IF;
  END IF;
  UPDATE public.checkin_questions SET is_active = p_active, updated_by = v_admin, updated_at = now() WHERE id = p_id;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.admin_set_place_story_active(p_place_id uuid, p_active boolean)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_admin uuid := private.admin_gate();
  s       record;
BEGIN
  IF p_active IS NULL THEN RAISE EXCEPTION 'BAD_SHAPE'; END IF;
  SELECT x.story_i18n, x.verified_at INTO s FROM public.place_stories x WHERE x.place_id = p_place_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF p_active THEN
    IF s.verified_at IS NULL THEN RAISE EXCEPTION 'NOT_VERIFIED'; END IF;
    IF NOT private.question_text_ok(s.story_i18n, 1200, true) THEN RAISE EXCEPTION 'MISSING_LANGUAGE'; END IF;
  END IF;
  UPDATE public.place_stories SET is_active = p_active, updated_by = v_admin, updated_at = now() WHERE place_id = p_place_id;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.admin_list_checkin_questions(p_place_id uuid DEFAULT NULL)
  RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
BEGIN
  PERFORM private.admin_gate();
  RETURN jsonb_build_object(
    'questions', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', q.id, 'place_id', q.place_id, 'place_name', p.name, 'kind', q.kind,
                              'question_i18n', q.question_i18n, 'options_i18n', q.options_i18n, 'correct_index', q.correct_index,
                              'source_note', q.source_note, 'verified_at', q.verified_at, 'is_active', q.is_active, 'updated_at', q.updated_at)
                              ORDER BY p.name, q.place_id, q.updated_at, q.id)
                             FROM public.checkin_questions q JOIN public.places p ON p.id = q.place_id
                            WHERE p_place_id IS NULL OR q.place_id = p_place_id), '[]'::jsonb),
    'stories', COALESCE((SELECT jsonb_agg(jsonb_build_object('place_id', s.place_id, 'place_name', p.name, 'story_i18n', s.story_i18n,
                              'source_note', s.source_note, 'verified_at', s.verified_at, 'is_active', s.is_active, 'updated_at', s.updated_at)
                              ORDER BY p.name, s.place_id)
                             FROM public.place_stories s JOIN public.places p ON p.id = s.place_id
                            WHERE p_place_id IS NULL OR s.place_id = p_place_id), '[]'::jsonb));
END;
$fn$;

-- ─── 5. Clean-up: a deleted check-in's attempt lasts until its day is over ──
CREATE OR REPLACE FUNCTION private.question_cleanup(p_now timestamptz)
  RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_n integer;
BEGIN
  DELETE FROM public.question_attempts a
   WHERE a.day < private.cyprus_day(p_now) AND NOT EXISTS (SELECT 1 FROM public.checkins c WHERE c.id = a.checkin_id);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$fn$;

-- ─── 6. Grants: everything closed, then only what a client calls ────────────
DO $grants$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('private.question_langs()', ''),
      ('private.question_text_ok(jsonb,integer,boolean)', ''),
      ('private.question_options_ok(jsonb,boolean)', ''),
      ('private.question_lang(uuid,text)', ''),
      ('private.question_served(uuid,text,timestamptz)', ''),
      ('private.question_start(uuid,uuid,uuid,text,boolean,timestamptz)', ''),
      ('private.question_answer(uuid,uuid,integer,text,timestamptz)', ''),
      ('private.question_cleanup(timestamptz)', ''),
      ('public.question_start(uuid,uuid,text,boolean)', 'authenticated'),
      ('public.question_answer(uuid,integer,text)', 'authenticated'),
      ('public.question_close(uuid)', 'authenticated'),
      ('public.admin_save_question(jsonb)', 'authenticated'),
      ('public.admin_save_place_story(jsonb)', 'authenticated'),
      ('public.admin_set_question_active(uuid,boolean)', 'authenticated'),
      ('public.admin_set_place_story_active(uuid,boolean)', 'authenticated'),
      ('public.admin_list_checkin_questions(uuid)', 'authenticated')) AS v(sig, grantees) LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', r.sig);
    IF r.grantees <> '' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %s', r.sig, r.grantees); END IF;
  END LOOP;
END $grants$;

-- ─── 7. Job ─────────────────────────────────────────────────────────────────
INSERT INTO public.data_jobs (key, runner, kind, cron_jobnames, schedule_note, switchable, expected_every, sort) VALUES
  ('question-cleanup', 'cron_sql', 'retention', ARRAY['question-cleanup'], NULL, false, interval '36 hours', 72)
ON CONFLICT (key) DO NOTHING;

SELECT cron.unschedule('question-cleanup') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'question-cleanup');
SELECT cron.schedule('question-cleanup', '51 1 * * *', 'SELECT private.question_cleanup(now());');

-- verification:begin
DO $chk$
DECLARE
  r     record;
  v_t   text;
  v_got text;
BEGIN
  FOREACH v_t IN ARRAY ARRAY['public.checkin_questions','public.place_stories','public.question_attempts'] LOOP
    IF (SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass(v_t)) IS DISTINCT FROM true THEN
      RAISE EXCEPTION '1343: RLS is not on for %', v_t;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = to_regclass(v_t)) THEN
      RAISE EXCEPTION '1343: % has a policy, it must have none', v_t;
    END IF;
    IF EXISTS (SELECT 1 FROM unnest(ARRAY['anon','authenticated','service_role']) AS g(role)
                WHERE has_table_privilege(g.role, v_t, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')) THEN
      RAISE EXCEPTION '1343: a client role holds a privilege on %', v_t;
    END IF;
  END LOOP;

  FOR r IN SELECT * FROM (VALUES
      ('private.question_langs()', ''),
      ('private.question_text_ok(jsonb,integer,boolean)', ''),
      ('private.question_options_ok(jsonb,boolean)', ''),
      ('private.question_lang(uuid,text)', ''),
      ('private.question_served(uuid,text,timestamptz)', ''),
      ('private.question_start(uuid,uuid,uuid,text,boolean,timestamptz)', ''),
      ('private.question_answer(uuid,uuid,integer,text,timestamptz)', ''),
      ('private.question_cleanup(timestamptz)', ''),
      ('public.question_start(uuid,uuid,text,boolean)', 'authenticated'),
      ('public.question_answer(uuid,integer,text)', 'authenticated'),
      ('public.question_close(uuid)', 'authenticated'),
      ('public.admin_save_question(jsonb)', 'authenticated'),
      ('public.admin_save_place_story(jsonb)', 'authenticated'),
      ('public.admin_set_question_active(uuid,boolean)', 'authenticated'),
      ('public.admin_set_place_story_active(uuid,boolean)', 'authenticated'),
      ('public.admin_list_checkin_questions(uuid)', 'authenticated')) AS v(sig, grantees)
  LOOP
    IF to_regprocedure(r.sig) IS NULL THEN RAISE EXCEPTION '1343: % is missing', r.sig; END IF;
    SELECT COALESCE(string_agg(DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE g.rolname::text END, ', ' ORDER BY CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE g.rolname::text END), '')
      INTO v_got
      FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a LEFT JOIN pg_roles g ON g.oid = a.grantee
     WHERE p.oid = to_regprocedure(r.sig) AND a.privilege_type = 'EXECUTE' AND a.grantee <> p.proowner;
    IF v_got IS DISTINCT FROM r.grantees THEN
      RAISE EXCEPTION '1343: EXECUTE on % is "%", expected "%"', r.sig, v_got, r.grantees;
    END IF;
    IF r.grantees <> '' AND (SELECT p.prosecdef AND p.proconfig IS NOT NULL FROM pg_proc p WHERE p.oid = to_regprocedure(r.sig)) IS DISTINCT FROM true THEN
      RAISE EXCEPTION '1343: % is not SECURITY DEFINER with a pinned search_path', r.sig;
    END IF;
  END LOOP;

  IF (SELECT count(*) FROM cron.job WHERE jobname = 'question-cleanup') IS DISTINCT FROM 1
     OR (SELECT count(*) FROM public.data_jobs WHERE key = 'question-cleanup') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION '1343: expected 1 cron job and 1 data_jobs row';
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
VALUES ('20261343_checkin_questions.sql', '700b7f78d05471ee282545a9bef236a26ee42302217fdf8ef88179d1f911e6fd')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

NOTIFY pgrst, 'reload schema';
