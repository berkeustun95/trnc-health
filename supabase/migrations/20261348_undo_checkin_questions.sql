-- ═══════════════════════════════════════════════════════════════════════════
-- 20261348 — UNDO of 20261343 (the question and the place story)
-- ═══════════════════════════════════════════════════════════════════════════
-- ledger:undo-of 20261343_checkin_questions.sql
--
-- ⚠ HELD: NEVER APPLIED, NOT PART OF A RELEASE. Written and kept so that taking 20261343 back out is ONE approval. Apply it only on Berke's explicit go.
--
-- WHAT IT DOES: removes the cron job and its data_jobs row; drops the three tables and the functions of 20261343; deletes the ledger row of 20261343 in
--   the same transaction (so it can be applied again). It restores no function body: 20261343 replaced none.
-- WHAT IS LOST, FOR GOOD: every question, every place story and every attempt. Nothing else holds a copy.
--   EXPORT FIRST, signed in to the app as an admin: admin_list_checkin_questions() returns all questions and stories as one JSON value.
-- WHAT STAYS: every check-in and every ticket, bonus tickets from right answers included.
-- IT REFUSES: while the questions switch is 'testers' or 'on'; while 20261344, 20261345 or 20261355 is recorded.
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $pre$
DECLARE
  v_later text;
  v_mode  text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261343_checkin_questions.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261343_checkin_questions.sql is not recorded in the ledger, there is nothing to undo. Nothing applied.';
  END IF;
  SELECT string_agg(filename, ', ' ORDER BY filename) INTO v_later FROM public.schema_migrations_applied
   WHERE filename IN ('20261344_checkin_photos.sql','20261345_hidden_spots.sql','20261355_checkin_questions_state.sql');
  IF v_later IS NOT NULL THEN
    RAISE EXCEPTION 'REFUSING: undo the later files first (still applied: %). Nothing applied.', v_later;
  END IF;
  -- Held to the end of this transaction, so the switch cannot be opened between this check and the drop.
  SELECT s.mode INTO v_mode FROM public.checkin_part_settings s WHERE s.part = 'questions' FOR UPDATE;
  IF v_mode IS NOT NULL AND v_mode <> 'off' THEN
    RAISE EXCEPTION 'REFUSING: the questions switch is %, set it to off first. Nothing applied.', v_mode;
  END IF;
END $pre$;

SELECT cron.unschedule('question-cleanup') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'question-cleanup');
DELETE FROM public.data_jobs WHERE key = 'question-cleanup';

DROP FUNCTION IF EXISTS public.question_start(uuid, uuid, text, boolean);
DROP FUNCTION IF EXISTS public.question_answer(uuid, integer, text);
DROP FUNCTION IF EXISTS public.question_close(uuid);
DROP FUNCTION IF EXISTS public.admin_save_question(jsonb);
DROP FUNCTION IF EXISTS public.admin_save_place_story(jsonb);
DROP FUNCTION IF EXISTS public.admin_set_question_active(uuid, boolean);
DROP FUNCTION IF EXISTS public.admin_set_place_story_active(uuid, boolean);
DROP FUNCTION IF EXISTS public.admin_list_checkin_questions(uuid);
DROP FUNCTION IF EXISTS private.question_cleanup(timestamptz);
DROP FUNCTION IF EXISTS private.question_start(uuid, uuid, uuid, text, boolean, timestamptz);
DROP FUNCTION IF EXISTS private.question_answer(uuid, uuid, integer, text, timestamptz);
DROP FUNCTION IF EXISTS private.question_served(uuid, text, timestamptz);
DROP FUNCTION IF EXISTS private.question_lang(uuid, text);

DROP TABLE IF EXISTS public.question_attempts;
DROP TABLE IF EXISTS public.place_stories;
DROP TABLE IF EXISTS public.checkin_questions;

-- after the tables: their constraints use these
DROP FUNCTION IF EXISTS private.question_options_ok(jsonb, boolean);
DROP FUNCTION IF EXISTS private.question_text_ok(jsonb, integer, boolean);
DROP FUNCTION IF EXISTS private.question_langs();

DELETE FROM public.schema_migrations_applied WHERE filename = '20261343_checkin_questions.sql';

-- verification:begin
DO $chk$
BEGIN
  IF to_regclass('public.checkin_questions') IS NOT NULL OR to_regclass('public.place_stories') IS NOT NULL
     OR to_regclass('public.question_attempts') IS NOT NULL THEN
    RAISE EXCEPTION '1348: a table of 20261343 is still there';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(ARRAY['public.question_start(uuid,uuid,text,boolean)','public.question_answer(uuid,integer,text)',
       'public.question_close(uuid)','public.admin_save_question(jsonb)','public.admin_save_place_story(jsonb)',
       'public.admin_set_question_active(uuid,boolean)','public.admin_set_place_story_active(uuid,boolean)','public.admin_list_checkin_questions(uuid)',
       'private.question_cleanup(timestamptz)','private.question_start(uuid,uuid,uuid,text,boolean,timestamptz)',
       'private.question_answer(uuid,uuid,integer,text,timestamptz)','private.question_served(uuid,text,timestamptz)','private.question_lang(uuid,text)',
       'private.question_options_ok(jsonb,boolean)','private.question_text_ok(jsonb,integer,boolean)','private.question_langs()']) AS f(sig)
              WHERE to_regprocedure(f.sig) IS NOT NULL) THEN
    RAISE EXCEPTION '1348: a function of 20261343 is still there';
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'question-cleanup') OR EXISTS (SELECT 1 FROM public.data_jobs WHERE key = 'question-cleanup') THEN
    RAISE EXCEPTION '1348: the job is still there';
  END IF;
  IF EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261343_checkin_questions.sql') THEN
    RAISE EXCEPTION '1348: the ledger still records 20261343';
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
VALUES ('20261348_undo_checkin_questions.sql', '5d8bd0faffe6e4f059fa71c7e9f378101ba7460ac6214c496620129940c6098b')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

NOTIFY pgrst, 'reload schema';
