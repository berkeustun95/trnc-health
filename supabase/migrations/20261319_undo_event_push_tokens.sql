-- ═══════════════════════════════════════════════════════════════════════════
-- 20261319 — UNDO of 20261318 (event_push_tokens: the event-reminder phone address)
-- ═══════════════════════════════════════════════════════════════════════════
-- ledger:undo-of 20261318_event_push_tokens.sql
--
-- ⚠ HELD: NEVER APPLIED, NOT PART OF A RELEASE. Written and kept so that taking 20261318 back out is ONE approval. Apply it only on Berke's explicit go.
-- ⚠ SHIP IT TOGETHER WITH THE APP ROLLBACK. An app version without this feature never clears these rows at sign-out; an app version with it would
--   call save_event_push / forget_event_push, which this file drops. Roll the app (and any sender that reads the table) back FIRST or in the same step.
--
-- WHAT IT DOES: drops the two triggers on profiles, public.event_push_general_token_wins(), public.save_event_push(text, text),
--   public.forget_event_push(text) and the table public.event_push_tokens WITH EVERY ROW IN IT (a person who chose event-only reminders loses
--   that choice and gets nothing until they choose again). The ledger row of 20261318 is deleted in the same transaction, so 20261318 can be applied again.
-- WHO CAN DO WHAT AFTER IT: exactly as before 20261318: nobody has an event address; profiles.push_token alone is the address; profiles writes behave as before.
-- IT REFUSES (nothing applied) unless: 20261318 is in the ledger; the three function bodies are exactly the ones 20261318 installed (md5 of prosrc; a later
--   change is never overwritten); the table, its policies and the two triggers are as 20261318 made them; nothing else (no function, no view) mentions
--   event_push_tokens (a sender that reads it must be rolled back first).
-- ASSERTS AFTER: every object gone; every other trigger of profiles byte for byte unchanged; a fabricated account's profiles.push_token write still goes
--   through (rolled back by a sentinel).
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $pre$
DECLARE
  v_prof regclass := to_regclass('public.profiles');
  v_t    regclass := to_regclass('public.event_push_tokens');
  v_trgf oid := to_regprocedure('public.event_push_general_token_wins()');
  v_s    text;
  r      record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261318_event_push_tokens.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261318_event_push_tokens.sql is not recorded in the ledger, there is nothing to undo. Nothing applied.';
  END IF;
  IF v_prof IS NULL OR v_t IS NULL OR v_trgf IS NULL THEN
    RAISE EXCEPTION 'REFUSING: the table or the trigger function is missing (partly undone already?). Nothing applied.';
  END IF;
  FOR r IN SELECT * FROM (VALUES ('save_event_push', 'public.save_event_push(text,text)', 'beee7802e802753ed2ff7a6951701ed0'),
                                 ('forget_event_push', 'public.forget_event_push(text)', '6e1249ce5eb8726828c0edef0722e91f'),
                                 ('event_push_general_token_wins', 'public.event_push_general_token_wins()', '0c48b8cac35b20f67dc5c8f1650790a5')) AS x(nm, sig, md) LOOP
    IF (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = r.nm) IS DISTINCT FROM 1
       OR to_regprocedure(r.sig) IS NULL THEN
      RAISE EXCEPTION 'REFUSING: public.% is missing or has more than one overload. Nothing applied.', r.nm;
    END IF;
    IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = to_regprocedure(r.sig)) IS DISTINCT FROM r.md THEN
      RAISE EXCEPTION 'REFUSING: the live body of public.% is not the one 20261318 installed (changed since). Nothing applied.', r.nm;
    END IF;
  END LOOP;
  SELECT string_agg(policyname || ':' || cmd, ', ' ORDER BY policyname COLLATE "C") INTO v_s FROM pg_policies WHERE schemaname = 'public' AND tablename = 'event_push_tokens';
  IF v_s IS DISTINCT FROM 'event_push_tokens_delete_own:DELETE, event_push_tokens_select_own:SELECT' THEN
    RAISE EXCEPTION 'REFUSING: the policies on event_push_tokens are not the two 20261318 made (%). Nothing applied.', coalesce(v_s, '(none)');
  END IF;
  IF (SELECT count(*) FROM pg_trigger t WHERE t.tgrelid = v_prof AND NOT t.tgisinternal AND t.tgfoid = v_trgf
         AND t.tgname IN ('event_push_general_token_wins_upd', 'event_push_general_token_wins_ins')) IS DISTINCT FROM 2
     OR (SELECT count(*) FROM pg_trigger t WHERE NOT t.tgisinternal AND t.tgfoid = v_trgf) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'REFUSING: the trigger function is not used by exactly the two triggers 20261318 created on profiles. Nothing applied.';
  END IF;
  -- Nothing else may depend on the table: another function's body, a view, or a foreign key pointing at it.
  SELECT string_agg(n.nspname || '.' || p.proname, ', ' ORDER BY n.nspname, p.proname) INTO v_s
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE p.prokind IN ('f', 'p') AND p.prosrc ILIKE '%event_push_tokens%'
     AND p.oid NOT IN (to_regprocedure('public.save_event_push(text,text)'), to_regprocedure('public.forget_event_push(text)'), v_trgf);
  IF v_s IS NOT NULL THEN
    RAISE EXCEPTION 'REFUSING: another function mentions event_push_tokens (%): roll it back first. Nothing applied.', v_s;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_depend d JOIN pg_rewrite w ON w.oid = d.objid WHERE d.refobjid = v_t AND d.classid = 'pg_rewrite'::regclass)
     OR EXISTS (SELECT 1 FROM pg_constraint c WHERE c.confrelid = v_t) THEN
    RAISE EXCEPTION 'REFUSING: a view or a foreign key depends on event_push_tokens. Nothing applied.';
  END IF;
  PERFORM set_config('evpt.others_before',
    (SELECT md5(coalesce(string_agg(t.tgname || '=' || pg_get_triggerdef(t.oid), E'\n' ORDER BY t.tgname COLLATE "C"), '')) || ':' || count(*)::text
       FROM pg_trigger t WHERE t.tgrelid = v_prof AND NOT t.tgisinternal AND t.tgfoid IS DISTINCT FROM v_trgf), true);
END $pre$;

DROP TRIGGER event_push_general_token_wins_upd ON public.profiles;
DROP TRIGGER event_push_general_token_wins_ins ON public.profiles;
DROP FUNCTION public.event_push_general_token_wins();
DROP FUNCTION public.save_event_push(text, text);
DROP FUNCTION public.forget_event_push(text);
DROP TABLE public.event_push_tokens;

DELETE FROM public.schema_migrations_applied WHERE filename = '20261318_event_push_tokens.sql';

DO $chk$
DECLARE
  v_prof regclass := to_regclass('public.profiles');
  v_post text;
  v_u    uuid := gen_random_uuid();
  v_ok   boolean := false;
BEGIN
  IF to_regclass('public.event_push_tokens') IS NOT NULL OR to_regprocedure('public.save_event_push(text,text)') IS NOT NULL
     OR to_regprocedure('public.forget_event_push(text)') IS NOT NULL OR to_regprocedure('public.event_push_general_token_wins()') IS NOT NULL
     OR EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = v_prof AND t.tgname LIKE 'event\_push\_general\_token\_wins%')
     OR (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('save_event_push', 'forget_event_push', 'event_push_general_token_wins')) IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'UNDO_EVPT: an event_push_tokens object is still there.';
  END IF;
  SELECT md5(coalesce(string_agg(t.tgname || '=' || pg_get_triggerdef(t.oid), E'\n' ORDER BY t.tgname COLLATE "C"), '')) || ':' || count(*)::text
    INTO v_post FROM pg_trigger t WHERE t.tgrelid = v_prof AND NOT t.tgisinternal;
  IF v_post IS DISTINCT FROM current_setting('evpt.others_before') THEN
    RAISE EXCEPTION 'UNDO_EVPT: the triggers of profiles are not the ones that were there besides ours (before %, now %)', current_setting('evpt.others_before'), v_post;
  END IF;
  -- A profile token write still goes through (a dropped trigger must leave nothing dangling); the sentinel undoes it.
  BEGIN
    PERFORM set_config('request.jwt.claims', '', true);
    INSERT INTO auth.users (id, email, is_anonymous) VALUES (v_u, 'selftest-evpush-' || v_u::text || '@example.invalid', false);
    INSERT INTO public.profiles (id, role) VALUES (v_u, 'customer') ON CONFLICT (id) DO NOTHING;
    UPDATE public.profiles SET push_token = 'ExponentPushToken[zz-selftest-undo1]' WHERE id = v_u;
    v_ok := (SELECT push_token = 'ExponentPushToken[zz-selftest-undo1]' FROM public.profiles WHERE id = v_u);
    RAISE EXCEPTION 'ZZ_PROBE_ROLLBACK';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM IS DISTINCT FROM 'ZZ_PROBE_ROLLBACK' THEN RAISE; END IF;
  END;
  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'UNDO_EVPT: a profiles.push_token write did not go through after the undo';
  END IF;
  IF EXISTS (SELECT 1 FROM auth.users WHERE id = v_u) THEN
    RAISE EXCEPTION 'UNDO_EVPT: the probe account survived the rollback';
  END IF;
END $chk$;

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
VALUES ('20261319_undo_event_push_tokens.sql', '5c7ac0a86ea13b9dd6701d49f40f36e9ba575264d9d69063164763c7310baf21')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

NOTIFY pgrst, 'reload schema';
