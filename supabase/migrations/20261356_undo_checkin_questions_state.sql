-- ═══════════════════════════════════════════════════════════════════════════
-- 20261356 — UNDO of 20261355 (question_state, the served-place rule, admin delete)
-- ═══════════════════════════════════════════════════════════════════════════
-- ledger:undo-of 20261355_checkin_questions_state.sql
--
-- ⚠ HELD: NEVER APPLIED, NOT PART OF A RELEASE. Apply it only on Berke's explicit go.
--
-- WHAT IT DOES: puts private.question_start back to its 20261343 body, byte for byte, with the same owner and grants; drops question_state,
--   admin_delete_question, admin_delete_place_story and private.question_place_open; deletes the ledger row of 20261355 in the same
--   transaction (so it can be applied again).
-- WHAT IS LOST: nothing stored. WHAT STAYS: every question, story, attempt, check-in and ticket. Anything deleted by Admin stays deleted.
-- WHO CAN DO WHAT afterwards: as after 20261343. A place with one active question is served, and there is no delete function.
--   An app build that calls question_state gets "function not found".
-- IT REFUSES: when 20261355 is not recorded; when question_start is neither text; while the questions switch is 'testers' or 'on'.
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $pre$
DECLARE
  v_md5  text;
  v_mode text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261355_checkin_questions_state.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261355_checkin_questions_state.sql is not recorded in the ledger, there is nothing to undo. Nothing applied.';
  END IF;
  SELECT md5(p.prosrc) INTO v_md5 FROM pg_proc p WHERE p.oid = to_regprocedure('private.question_start(uuid,uuid,uuid,text,boolean,timestamptz)');
  IF v_md5 IS NULL OR v_md5 NOT IN ('205b4572db0c388f1e486cbca0fbef57', 'a5f6ef688d605c583e90ba8209838ddc') THEN
    RAISE EXCEPTION 'REFUSING: private.question_start is not a text this file knows (live md5 %). Nothing applied.', COALESCE(v_md5, '(function missing)');
  END IF;
  -- Held to the end of this transaction, so the switch cannot be opened between this check and the change.
  SELECT s.mode INTO v_mode FROM public.checkin_part_settings s WHERE s.part = 'questions' FOR UPDATE;
  IF v_mode IS NOT NULL AND v_mode <> 'off' THEN
    RAISE EXCEPTION 'REFUSING: the questions switch is %, set it to off first. Nothing applied.', v_mode;
  END IF;
  PERFORM set_config('ada.m1356_start', (SELECT p.proowner::regrole::text || ' ' || COALESCE(p.proacl::text, 'default') FROM pg_proc p WHERE p.oid = to_regprocedure('private.question_start(uuid,uuid,uuid,text,boolean,timestamptz)')), true);
END $pre$;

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

DROP FUNCTION IF EXISTS public.question_state(uuid);
DROP FUNCTION IF EXISTS public.admin_delete_question(uuid);
DROP FUNCTION IF EXISTS public.admin_delete_place_story(uuid);
DROP FUNCTION IF EXISTS private.question_state(uuid, uuid, timestamptz);
DROP FUNCTION IF EXISTS private.question_place_open(uuid);

DELETE FROM public.schema_migrations_applied WHERE filename = '20261355_checkin_questions_state.sql';

-- verification:begin
DO $chk$
BEGIN
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = to_regprocedure('private.question_start(uuid,uuid,uuid,text,boolean,timestamptz)')) IS DISTINCT FROM '205b4572db0c388f1e486cbca0fbef57' THEN
    RAISE EXCEPTION '1356: private.question_start is not the 20261343 body';
  END IF;
  IF (SELECT p.proowner::regrole::text || ' ' || COALESCE(p.proacl::text, 'default') FROM pg_proc p WHERE p.oid = to_regprocedure('private.question_start(uuid,uuid,uuid,text,boolean,timestamptz)'))
     IS DISTINCT FROM current_setting('ada.m1356_start', true) THEN
    RAISE EXCEPTION '1356: the owner or the grants of private.question_start changed';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(ARRAY['private.question_place_open(uuid)','private.question_state(uuid,uuid,timestamptz)','public.question_state(uuid)','public.admin_delete_question(uuid)','public.admin_delete_place_story(uuid)']) AS f(sig)
              WHERE to_regprocedure(f.sig) IS NOT NULL) THEN
    RAISE EXCEPTION '1356: a function of 20261355 is still there';
  END IF;
  IF EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261355_checkin_questions_state.sql') THEN
    RAISE EXCEPTION '1356: the ledger still records 20261355';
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
VALUES ('20261356_undo_checkin_questions_state.sql', 'b5955bb556de54c03e15bec482a76a63cec091ed722a2028cb05eca8634e862b')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

NOTIFY pgrst, 'reload schema';
