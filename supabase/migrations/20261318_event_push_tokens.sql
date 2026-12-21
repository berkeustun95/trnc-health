-- ═══════════════════════════════════════════════════════════════════════════
-- 20261318 — event_push_tokens: the phone address used ONLY for reminders and changes about events a person said "Gidiyorum" to
-- ═══════════════════════════════════════════════════════════════════════════
--
-- WHY: some people want event reminders and nothing else. The daily pharmacy alert and the Friday note go to profiles.push_token; this address
-- is separate, so saying yes to event reminders never opts anyone into those two. Nothing sends to it yet: the sender is a later function
-- change, and the app side is a later PR. This file is the database half only.
--
-- WHAT IT ADDS
--   • table public.event_push_tokens (user_id PRIMARY KEY -> auth.users ON DELETE CASCADE, push_token UNIQUE, lang). No timestamps, nothing else.
--     push_token must look like an Expo push token (the CHECK of set_guest_push, 20261201); lang must be one of the nine FULL English names.
--   • public.save_event_push(p_token, p_lang)   the one way to write a row. SECURITY DEFINER, empty search_path, EXECUTE for authenticated only.
--   • public.forget_event_push(p_token)         deletes the row holding exactly that token. EXECUTE for anon and authenticated.
--   • a trigger on public.profiles ("a general yes wins"): when an account's profiles.push_token changes to a NEW non-null value, that
--     account's event row is deleted. Old app versions know nothing of this table; this is what keeps "one yes wins" true for them.
--
-- ─── WHO CAN READ / WRITE WHAT ──────────────────────────────────────────────
--   • A signed-in, non-guest account can READ and DELETE its own row, nothing else. Policies: event_push_tokens_select_own and
--     event_push_tokens_delete_own, both TO authenticated, both user_id = auth.uid() AND NOT is_anonymous_session().
--   • Nobody can INSERT or UPDATE through the API: there is no grant and no policy for it. save_event_push is the only writer.
--   • A GUEST (anonymous session) reads and deletes nothing and cannot call save_event_push. anon (no session) has no privilege at all on the table.
--   • Admins get no extra access: no policy names them, so an admin sees only their own row, like everyone.
--   • service_role (the future sender) can SELECT every row and write nothing. (A dead-token clean-up by the sender would need a DELETE grant: a later decision.)
--   • save_event_push refuses: no session, a guest, any role other than customer or admin, a bad token, a bad language. In ONE transaction it
--     (1) takes a table-wide lock and then locks the caller's own profiles row, so two saves queue instead of interleaving, (2) deletes any OTHER account's
--     row holding this token (a phone changes hands: the latest account to say yes holds the address), (3) upserts the caller's own row (a second
--     phone or a new language replaces the old values), (4) sets the CALLER'S OWN profiles.push_token to NULL if it equals this token, so one phone
--     never gets the general alert and the event reminder both. It never touches another account's profiles row.
--   • forget_event_push(token) deletes the row whose token matches EXACTLY and answers nothing either way. A malformed or NULL token is a silent
--     no-op, not an error: an error would tell a caller with no session which formats are valid, and the answer is the same as "no such row".
--     Anyone who already holds a token string can therefore delete its row; a token string is as good as the address itself, so nothing new is exposed.
--
-- ─── THE TRIGGER (cost and limits) ──────────────────────────────────────────
--   AFTER UPDATE OF push_token ON profiles, with WHEN (NEW.push_token IS NOT NULL AND NEW.push_token IS DISTINCT FROM OLD.push_token), plus
--   AFTER INSERT ... WHEN (NEW.push_token IS NOT NULL) (a profiles row can in principle be inserted with a token). SECURITY DEFINER (service_role
--   has no DELETE on the table), empty search_path, EXECUTE for nobody. What is guaranteed: its one DELETE sits in a block that turns any ERROR into a
--   WARNING (SQLSTATE only, never the token), so an error there does not fail the profile write. NOT guaranteed: it can wait for a lock on the table
--   (a concurrent save_event_push holds it briefly), and that wait is not an error. It does not fire for save_event_push's own NULL write. It works for writes by authenticated,
--   by set_guest_push and by service_role (it does not look at who writes). It deletes the event row of THAT account AND any event row holding the
--   same token (a phone that changes hands: account A saved event-only, account B then registers the same phone for general push; A's reminders
--   must not reach B's phone). No existing trigger on profiles is changed (asserted below).
--   COST for a normal app launch: savePushToken writes the SAME value every launch, so WHEN is false and the function is not even called: no delete.
--   Only a genuinely new general token costs one delete by primary key or unique token (usually of nothing).
--   Known limit: Expo rotates a device token rarely; when it does, an account that also had an event row loses it (a general token is then what it holds).
--   Known limit: the trigger fires only on a CHANGED token. An account whose profile already holds the token (its sign-out could not clear it) does not
--   remove another account's event row by re-writing the same value; the app retries forget_event_push after a failed sign-out for that.
--
-- ─── ORDER AND RACES ────────────────────────────────────────────────────────
--   save_event_push (with its own lock_timeout of 3 s, so a lock wait fails fast) takes pg_advisory_xact_lock (one key for the whole table, saves are rare) and then FOR NO KEY UPDATE on the caller's profiles
--   row. The first makes two phones, or two accounts on one phone, save one after the other (no unique-violation, no crossed-delete deadlock); the
--   second makes an old app's concurrent profiles.push_token write wait, so its trigger sees the committed event row. The function writes NULL
--   to profiles.push_token only (never a non-null value), so it cannot fire its own trigger.
--
-- REFUSES (nothing applied) unless: profiles / auth.users / the profiles->auth.users cascade foreign key / is_anonymous_session() / delete_own_account()
--   are as expected; none of the new names exists yet; this file is not recorded. It does NOT depend on 20261312, 20261316 or 20261310 and shares no object with them.
-- ASSERTS (inside the transaction, derived from the catalogs): the table's columns, constraints, RLS and its two policies; its privileges per role;
--   each function's attributes and EXECUTE list; the two triggers; every pre-existing trigger of profiles unchanged; then BEHAVIOUR with fabricated
--   accounts only, rolled back by a sentinel (every denial has a positive control; a deliberately failing delete proves a profile write still goes through).
-- UNDO: 20261319_undo_event_push_tokens.sql, HELD. Ship it together with the app rollback.
-- No counts, ids or e-mails anywhere: supabase-migrate prints this file to public Actions logs.
-- Apply: supabase-migrate (dry), then apply=true after Berke's go. New RPCs => ends with NOTIFY pgrst.
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ─── Pre-flight: refuse on any surprise ─────────────────────────────────────
DO $pre$
DECLARE
  v_prof  regclass := to_regclass('public.profiles');
  v_users regclass := to_regclass('auth.users');
  v_n     int;
  v_fks   text;
  v_trg   text;
BEGIN
  IF EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261318_event_push_tokens.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261318_event_push_tokens.sql is already recorded. Nothing applied.';
  END IF;
  IF v_prof IS NULL OR v_users IS NULL THEN
    RAISE EXCEPTION 'REFUSING: public.profiles or auth.users is missing. Nothing applied.';
  END IF;
  IF (SELECT count(*) FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'profiles'
         AND ((column_name = 'id' AND data_type = 'uuid') OR (column_name = 'push_token' AND data_type = 'text') OR (column_name = 'role' AND data_type = 'text'))) IS DISTINCT FROM 3
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'auth' AND table_name = 'users' AND column_name = 'is_anonymous' AND data_type = 'boolean') THEN
    RAISE EXCEPTION 'REFUSING: profiles.id (uuid) / push_token (text) / role (text) or auth.users.is_anonymous (boolean) is missing. Nothing applied.';
  END IF;
  IF to_regclass('public.event_push_tokens') IS NOT NULL
     OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
          AND proname IN ('save_event_push', 'forget_event_push', 'event_push_general_token_wins')) IS DISTINCT FROM 0
     OR EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = v_prof AND t.tgname IN ('event_push_general_token_wins_upd', 'event_push_general_token_wins_ins')) THEN
    RAISE EXCEPTION 'REFUSING: an event_push_tokens object already exists. Nothing applied.';
  END IF;

  -- The cascade: deleting the auth user (delete_own_account ends there) must take the event row along. Found by shape, not by name.
  SELECT count(*), coalesce(string_agg(c.conname || ' (on delete ' || c.confdeltype::text || ')', ', ' ORDER BY c.conname), '(none)')
    INTO v_n, v_fks
    FROM pg_constraint c
   WHERE c.contype = 'f' AND c.conrelid = v_prof AND c.confrelid = v_users
     AND c.conkey = ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid = v_prof AND attname = 'id' AND NOT attisdropped)]::smallint[]
     AND c.confkey = ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid = v_users AND attname = 'id' AND NOT attisdropped)]::smallint[];
  IF v_n IS DISTINCT FROM 1 OR v_fks NOT LIKE '%(on delete c)' THEN
    RAISE EXCEPTION 'REFUSING: expected exactly one cascading foreign key profiles(id) -> auth.users(id); found: %. Nothing applied.', v_fks;
  END IF;
  IF NOT COALESCE((SELECT p.prosecdef AND p.prosrc ~* 'delete\s+from\s+auth\.users'
                     FROM pg_proc p WHERE p.oid = to_regprocedure('public.delete_own_account()')), false) THEN
    RAISE EXCEPTION 'REFUSING: public.delete_own_account() is missing, not SECURITY DEFINER, or no longer ends at auth.users. Nothing applied.';
  END IF;

  IF to_regprocedure('public.is_anonymous_session()') IS NULL
     OR NOT COALESCE((SELECT NOT p.prosecdef AND p.provolatile = 's' AND p.prorettype = 'boolean'::regtype AND p.prolang = (SELECT l.oid FROM pg_language l WHERE l.lanname = 'sql')
                        AND EXISTS (SELECT 1 FROM unnest(p.proconfig) x WHERE x LIKE 'search_path=%')
                        AND (SELECT count(*) FROM pg_proc q WHERE q.pronamespace = 'public'::regnamespace AND q.proname = 'is_anonymous_session') = 1
                        AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
                     FROM pg_proc p WHERE p.oid = to_regprocedure('public.is_anonymous_session()')), false) THEN
    RAISE EXCEPTION 'REFUSING: public.is_anonymous_session() is missing or is not the one STABLE SQL INVOKER function executable by authenticated. Nothing applied.';
  END IF;
  IF (SELECT count(*) FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role')) IS DISTINCT FROM 3 THEN
    RAISE EXCEPTION 'REFUSING: anon / authenticated / service_role is missing. Nothing applied.';
  END IF;
  -- The functions below write profiles as their owner: the owner must get past RLS on profiles (superuser, BYPASSRLS, or owner without FORCE).
  IF NOT COALESCE((SELECT r.rolsuper OR r.rolbypassrls OR (c.relowner = r.oid AND NOT c.relforcerowsecurity)
                     FROM pg_class c, pg_roles r WHERE c.oid = v_prof AND r.rolname = 'postgres'), false) THEN
    RAISE EXCEPTION 'REFUSING: postgres cannot get past row level security on profiles. Nothing applied.';
  END IF;

  -- Every trigger of profiles as it is now, so the end of this file can prove only ours were added.
  SELECT md5(coalesce(string_agg(t.tgname || '=' || pg_get_triggerdef(t.oid), E'\n' ORDER BY t.tgname COLLATE "C"), '')) || ':' || count(*)::text
    INTO v_trg FROM pg_trigger t WHERE t.tgrelid = v_prof AND NOT t.tgisinternal;
  PERFORM set_config('evpt.profiles_triggers', v_trg, true);
  RAISE NOTICE 'preflight ok: the profiles trigger set is recorded';
END $pre$;

-- ─── 1. The table ───────────────────────────────────────────────────────────
CREATE TABLE public.event_push_tokens (
  user_id    uuid NOT NULL,
  push_token text NOT NULL,
  lang       text NOT NULL,
  CONSTRAINT event_push_tokens_pkey PRIMARY KEY (user_id),
  CONSTRAINT event_push_tokens_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users (id) ON DELETE CASCADE,
  CONSTRAINT event_push_tokens_push_token_key UNIQUE (push_token),
  CONSTRAINT event_push_tokens_push_token_check CHECK (push_token ~ '^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,64}\]$'),
  CONSTRAINT event_push_tokens_lang_check CHECK (lang = ANY (ARRAY['English','Turkish','Arabic','Russian','Greek','French','Spanish','German','Persian']))
);
COMMENT ON TABLE public.event_push_tokens IS
  'The phone address for reminders and changes about events a person said "Gidiyorum" to; never used for the pharmacy alert or the Friday note. One row per account, written only by save_event_push, removed by forget_event_push, the profiles trigger, the owner, or the account''s deletion. 20261318.';

ALTER TABLE public.event_push_tokens ENABLE ROW LEVEL SECURITY;

CREATE POLICY event_push_tokens_select_own ON public.event_push_tokens FOR SELECT TO authenticated
  USING (user_id = (select auth.uid()) AND NOT (select public.is_anonymous_session()));
CREATE POLICY event_push_tokens_delete_own ON public.event_push_tokens FOR DELETE TO authenticated
  USING (user_id = (select auth.uid()) AND NOT (select public.is_anonymous_session()));

REVOKE ALL ON public.event_push_tokens FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, DELETE ON public.event_push_tokens TO authenticated;
GRANT SELECT ON public.event_push_tokens TO service_role;

-- ─── 2. save_event_push ─────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.save_event_push(p_token text, p_lang text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '3s'
AS $function$
DECLARE
  v_uid  uuid := auth.uid();
  v_role text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'no_session';
  END IF;
  -- Not FALSE (so a NULL answer refuses too): a guest never gets an event address.
  IF public.is_anonymous_session() IS DISTINCT FROM false THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'guest_not_allowed';
  END IF;
  IF p_token IS NULL OR p_token !~ '^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,64}\]$' THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'bad_token';
  END IF;
  IF p_lang IS NULL
     OR p_lang <> ALL (ARRAY['English','Turkish','Arabic','Russian','Greek','French','Spanish','German','Persian']) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'bad_lang';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('public.event_push_tokens', 0));

  SELECT p.role INTO v_role FROM public.profiles p WHERE p.id = v_uid FOR NO KEY UPDATE;
  IF v_role IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'no_profile';
  END IF;
  IF v_role <> ALL (ARRAY['customer', 'admin']) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'role_not_allowed';
  END IF;

  DELETE FROM public.event_push_tokens WHERE push_token = p_token AND user_id IS DISTINCT FROM v_uid;
  INSERT INTO public.event_push_tokens (user_id, push_token, lang) VALUES (v_uid, p_token, p_lang)
    ON CONFLICT (user_id) DO UPDATE SET push_token = EXCLUDED.push_token, lang = EXCLUDED.lang;
  UPDATE public.profiles SET push_token = NULL WHERE id = v_uid AND push_token = p_token;
END;
$function$;

COMMENT ON FUNCTION public.save_event_push(text, text) IS
  'Signed-in customer or admin (not a guest): saves THIS phone''s Expo token and the app language as the caller''s event-reminder address. Takes the token off any other account''s event row and off the caller''s own profiles.push_token (one phone, one push). Never touches another account''s profile. 20261318.';

-- ─── 3. forget_event_push ───────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.forget_event_push(p_token text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF p_token IS NULL OR p_token !~ '^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,64}\]$' THEN
    RETURN;
  END IF;
  DELETE FROM public.event_push_tokens WHERE push_token = p_token;
END;
$function$;

COMMENT ON FUNCTION public.forget_event_push(text) IS
  'Deletes the event-reminder row holding exactly this token. Callable signed out or as a guest (the sign-out retry). Answers nothing whether or not a row existed; a malformed token is a silent no-op. 20261318.';

-- ─── 4. The trigger: a new general token wins ───────────────────────────────
CREATE OR REPLACE FUNCTION public.event_push_general_token_wins()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  BEGIN
    DELETE FROM public.event_push_tokens WHERE user_id = NEW.id OR push_token = NEW.push_token;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'event_push_tokens: clearing on a new general token failed (SQLSTATE %)', SQLSTATE;
  END;
  RETURN NULL;
END;
$function$;

COMMENT ON FUNCTION public.event_push_general_token_wins() IS
  'AFTER trigger function on profiles: a NEW non-null push_token deletes that account''s event_push_tokens row (a general yes wins, also for app versions that do not know the table), and any other account''s event row holding that same token (a phone that changed hands). Errors in the delete become a WARNING; a lock wait is still possible. 20261318.';

CREATE TRIGGER event_push_general_token_wins_upd AFTER UPDATE OF push_token ON public.profiles
  FOR EACH ROW WHEN (NEW.push_token IS NOT NULL AND NEW.push_token IS DISTINCT FROM OLD.push_token)
  EXECUTE FUNCTION public.event_push_general_token_wins();
CREATE TRIGGER event_push_general_token_wins_ins AFTER INSERT ON public.profiles
  FOR EACH ROW WHEN (NEW.push_token IS NOT NULL)
  EXECUTE FUNCTION public.event_push_general_token_wins();

-- ─── 5. Execute rights ──────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION public.save_event_push(text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.forget_event_push(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.event_push_general_token_wins() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_event_push(text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.forget_event_push(text) TO anon, authenticated;

-- ─── Assertions: structure, derived from the catalogs ───────────────────────
DO $chk$
DECLARE
  v_t     regclass := to_regclass('public.event_push_tokens');
  v_prof  regclass := to_regclass('public.profiles');
  v_save  oid := to_regprocedure('public.save_event_push(text,text)');
  v_forg  oid := to_regprocedure('public.forget_event_push(text)');
  v_trgf  oid := to_regprocedure('public.event_push_general_token_wins()');
  v_s     text;
  v_pre   text := current_setting('evpt.profiles_triggers');
  v_post  text;
  r       record;
BEGIN
  IF v_t IS NULL OR v_save IS NULL OR v_forg IS NULL OR v_trgf IS NULL THEN
    RAISE EXCEPTION 'EVPT_CHECK: an object is not visible to this block. Nothing committed.';
  END IF;

  -- Columns: exactly these three, in order, all NOT NULL; no default anywhere.
  SELECT string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || CASE WHEN a.attnotnull THEN ':nn' ELSE ':nullable' END || CASE WHEN a.atthasdef THEN ':default' ELSE '' END, ', ' ORDER BY a.attnum)
    INTO v_s FROM pg_attribute a WHERE a.attrelid = v_t AND a.attnum > 0 AND NOT a.attisdropped;
  IF v_s IS DISTINCT FROM 'user_id:uuid:nn, push_token:text:nn, lang:text:nn' THEN
    RAISE EXCEPTION 'EVPT_CHECK: the columns are %', v_s;
  END IF;

  -- Constraints: exactly the five, with the shapes that matter.
  SELECT string_agg(c.conname || ':' || c.contype::text, ', ' ORDER BY c.conname COLLATE "C") INTO v_s FROM pg_constraint c WHERE c.conrelid = v_t AND c.contype IN ('c', 'p', 'u', 'f');
  IF v_s IS DISTINCT FROM 'event_push_tokens_lang_check:c, event_push_tokens_pkey:p, event_push_tokens_push_token_check:c, event_push_tokens_push_token_key:u, event_push_tokens_user_id_fkey:f' THEN
    RAISE EXCEPTION 'EVPT_CHECK: the constraints are %', v_s;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid = v_t AND c.conname = 'event_push_tokens_user_id_fkey' AND c.confrelid = to_regclass('auth.users') AND c.confdeltype = 'c')
     OR NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid = v_t AND c.conname = 'event_push_tokens_pkey' AND c.conkey = ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid = v_t AND attname = 'user_id')]::smallint[])
     OR NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid = v_t AND c.conname = 'event_push_tokens_push_token_key' AND c.conkey = ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid = v_t AND attname = 'push_token')]::smallint[]) THEN
    RAISE EXCEPTION 'EVPT_CHECK: the foreign key (cascade to auth.users), the primary key (user_id) or the unique key (push_token) is not as designed';
  END IF;
  -- The two CHECKs say what they must: the live rendering is read, never remembered.
  SELECT pg_get_constraintdef(c.oid) INTO v_s FROM pg_constraint c WHERE c.conrelid = v_t AND c.conname = 'event_push_tokens_lang_check';
  IF (SELECT count(*) FROM unnest(ARRAY['English','Turkish','Arabic','Russian','Greek','French','Spanish','German','Persian']) n WHERE v_s LIKE '%''' || n || '''%') IS DISTINCT FROM 9
     OR v_s LIKE '%''tr''%' OR v_s LIKE '%''en''%' THEN
    RAISE EXCEPTION 'EVPT_CHECK: the language CHECK does not hold exactly the nine full names: %', v_s;
  END IF;

  -- RLS on, not forced (the DEFINER owner must pass it), and the FULL policy set (names printed).
  IF NOT COALESCE((SELECT c.relrowsecurity AND NOT c.relforcerowsecurity AND pg_get_userbyid(c.relowner) = 'postgres' FROM pg_class c WHERE c.oid = v_t), false) THEN
    RAISE EXCEPTION 'EVPT_CHECK: event_push_tokens must have RLS on (not forced) and be owned by postgres';
  END IF;
  SELECT string_agg(policyname || ':' || cmd || ':' || permissive || ':' || roles::text, ' | ' ORDER BY policyname COLLATE "C") INTO v_s
    FROM pg_policies WHERE schemaname = 'public' AND tablename = 'event_push_tokens';
  RAISE NOTICE 'event_push_tokens policies: %', v_s;
  IF v_s IS DISTINCT FROM 'event_push_tokens_delete_own:DELETE:PERMISSIVE:{authenticated} | event_push_tokens_select_own:SELECT:PERMISSIVE:{authenticated}' THEN
    RAISE EXCEPTION 'EVPT_CHECK: the policy set is %', coalesce(v_s, '(none)');
  END IF;
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'event_push_tokens'
         AND qual LIKE '%(user_id = ( SELECT auth.uid() AS uid))%' AND qual LIKE '%(NOT ( SELECT %is_anonymous_session() AS is_anonymous_session))%' AND with_check IS NULL) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'EVPT_CHECK: both policies must test user_id = (select auth.uid()) AND NOT (select is_anonymous_session()), in the wrapped form';
  END IF;

  -- Table privileges, derived from the ACL: exactly authenticated SELECT + DELETE and service_role SELECT; no PUBLIC; no column-level grant.
  SELECT coalesce(string_agg(CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END || ':' || a.privilege_type, ', '
                            ORDER BY CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END, a.privilege_type), '(none)')
    INTO v_s FROM pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
     WHERE c.oid = v_t AND (a.grantee = 0 OR pg_get_userbyid(a.grantee) IN ('anon', 'authenticated', 'service_role'));
  IF v_s IS DISTINCT FROM 'authenticated:DELETE, authenticated:SELECT, service_role:SELECT' THEN
    RAISE EXCEPTION 'EVPT_CHECK: the table privileges of PUBLIC / anon / authenticated / service_role are %', v_s;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = v_t AND a.attacl IS NOT NULL) THEN
    RAISE EXCEPTION 'EVPT_CHECK: a column-level grant exists on event_push_tokens';
  END IF;
  IF has_table_privilege('anon', v_t, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_any_column_privilege('anon', v_t, 'SELECT,INSERT,UPDATE,REFERENCES')
     OR has_any_column_privilege('authenticated', v_t, 'INSERT,UPDATE,REFERENCES')
     OR has_any_column_privilege('service_role', v_t, 'INSERT,UPDATE,REFERENCES')
     OR has_table_privilege('authenticated', v_t, 'TRUNCATE,TRIGGER') OR has_table_privilege('service_role', v_t, 'DELETE,TRUNCATE,TRIGGER') THEN
    RAISE EXCEPTION 'EVPT_CHECK: a role holds a privilege on event_push_tokens it must not hold';
  END IF;
  -- POSITIVE CONTROLS: the denials above would also pass on a table nobody can use.
  IF NOT (has_table_privilege('authenticated', v_t, 'SELECT') AND has_table_privilege('authenticated', v_t, 'DELETE') AND has_table_privilege('service_role', v_t, 'SELECT')) THEN
    RAISE EXCEPTION 'EVPT_CHECK: authenticated SELECT / DELETE or service_role SELECT is missing';
  END IF;

  -- Functions: one overload each, DEFINER, empty search_path, plpgsql, owner postgres, void / trigger; EXECUTE lists derived from proacl.
  FOR r IN SELECT * FROM (VALUES ('save_event_push', v_save, 'void', 'authenticated'), ('forget_event_push', v_forg, 'void', 'anon, authenticated'),
                                 ('event_push_general_token_wins', v_trgf, 'trigger', '(none)')) AS x(nm, o, rt, want) LOOP
    IF (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = r.nm) IS DISTINCT FROM 1 THEN
      RAISE EXCEPTION 'EVPT_CHECK: % must have exactly one overload', r.nm;
    END IF;
    IF NOT COALESCE((SELECT p.prosecdef AND p.proconfig = CASE r.nm WHEN 'save_event_push' THEN ARRAY['search_path=""', 'lock_timeout=3s'] ELSE ARRAY['search_path=""'] END AND pg_get_userbyid(p.proowner) = 'postgres' AND p.prorettype = r.rt::regtype
                            AND p.prolang = (SELECT l.oid FROM pg_language l WHERE l.lanname = 'plpgsql') AND p.provolatile = 'v'
                       FROM pg_proc p WHERE p.oid = r.o), false) THEN
      RAISE EXCEPTION 'EVPT_CHECK: % is not a postgres-owned plpgsql SECURITY DEFINER with an empty search_path (save_event_push also lock_timeout 3s) returning %', r.nm, r.rt;
    END IF;
    IF (SELECT p.proacl FROM pg_proc p WHERE p.oid = r.o) IS NULL THEN
      RAISE EXCEPTION 'EVPT_CHECK: % has a NULL acl (PUBLIC may EXECUTE)', r.nm;
    END IF;
    SELECT coalesce(string_agg(CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END, ', ' ORDER BY CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END), '(none)')
      INTO v_s FROM pg_proc p, aclexplode(p.proacl) a WHERE p.oid = r.o AND a.privilege_type = 'EXECUTE' AND (a.grantee = 0 OR pg_get_userbyid(a.grantee) IN ('anon', 'authenticated', 'service_role'));
    IF v_s IS DISTINCT FROM r.want THEN
      RAISE EXCEPTION 'EVPT_CHECK: EXECUTE on % is held by %, want %', r.nm, v_s, r.want;
    END IF;
  END LOOP;
  -- POSITIVE CONTROLS for the EXECUTE denials.
  IF NOT (has_function_privilege('authenticated', v_save, 'EXECUTE') AND has_function_privilege('anon', v_forg, 'EXECUTE') AND has_function_privilege('authenticated', v_forg, 'EXECUTE'))
     OR has_function_privilege('anon', v_save, 'EXECUTE') OR has_function_privilege('service_role', v_save, 'EXECUTE') OR has_function_privilege('service_role', v_forg, 'EXECUTE') THEN
    RAISE EXCEPTION 'EVPT_CHECK: EXECUTE on save_event_push / forget_event_push is not as designed';
  END IF;
  -- Code shapes (pg_get_functiondef carries comments, so each negative is a shape paired with a positive).
  v_s := pg_get_functiondef(v_save);
  IF position('IS DISTINCT FROM false THEN' IN v_s) = 0
     OR position('pg_advisory_xact_lock' IN v_s) = 0 OR position('FOR NO KEY UPDATE' IN v_s) = 0
     OR position('pg_advisory_xact_lock' IN v_s) > position('DELETE FROM public.event_push_tokens' IN v_s)
     OR position('FOR NO KEY UPDATE' IN v_s) > position('DELETE FROM public.event_push_tokens' IN v_s)
     OR position('UPDATE public.profiles SET push_token = NULL WHERE id = v_uid AND push_token = p_token;' IN v_s) = 0
     OR position('push_token = p_token AND user_id IS DISTINCT FROM v_uid' IN v_s) = 0
     OR v_s ~* 'update\s+public\.profiles\s+set\s+push_token\s*=\s*(p_token|excluded)' THEN
    RAISE EXCEPTION 'EVPT_CHECK: save_event_push does not have the designed shape';
  END IF;
  IF pg_get_functiondef(v_trgf) NOT LIKE '%EXCEPTION WHEN OTHERS THEN%RAISE WARNING%'
     OR pg_get_functiondef(v_trgf) NOT LIKE '%WHERE user_id = NEW.id OR push_token = NEW.push_token;%'
     OR substring((SELECT prosrc FROM pg_proc WHERE oid = v_trgf) from 'RAISE WARNING[^;]*;') ~* '\mpush_token\M|\mnew\.' THEN
    RAISE EXCEPTION 'EVPT_CHECK: the trigger function must delete by account AND token, and turn any error into a warning that names no token';
  END IF;

  -- Triggers: ours are exactly two, enabled, AFTER, FOR EACH ROW, with their WHEN; every earlier trigger of profiles is byte for byte unchanged.
  SELECT string_agg(pg_get_triggerdef(t.oid), ' || ' ORDER BY t.tgname COLLATE "C") INTO v_s
    FROM pg_trigger t WHERE t.tgrelid = v_prof AND NOT t.tgisinternal AND t.tgfoid = v_trgf;
  IF (SELECT count(*) FROM pg_trigger t WHERE t.tgrelid = v_prof AND NOT t.tgisinternal AND t.tgfoid = v_trgf AND t.tgenabled = 'O'
         AND (t.tgtype & 1) = 1 AND (t.tgtype & 2) = 0) IS DISTINCT FROM 2
     OR v_s NOT LIKE '%AFTER INSERT ON public.profiles FOR EACH ROW WHEN (%new.push_token IS NOT NULL%)%'
     OR v_s NOT LIKE '%AFTER UPDATE OF push_token ON public.profiles FOR EACH ROW WHEN (%new.push_token IS NOT NULL%new.push_token IS DISTINCT FROM old.push_token%)%' THEN
    RAISE EXCEPTION 'EVPT_CHECK: the two triggers are not as designed: %', coalesce(v_s, '(none)');
  END IF;
  SELECT md5(coalesce(string_agg(t.tgname || '=' || pg_get_triggerdef(t.oid), E'\n' ORDER BY t.tgname COLLATE "C"), '')) || ':' || count(*)::text
    INTO v_post FROM pg_trigger t WHERE t.tgrelid = v_prof AND NOT t.tgisinternal AND t.tgfoid IS DISTINCT FROM v_trgf;
  IF v_post IS DISTINCT FROM v_pre THEN
    RAISE EXCEPTION 'EVPT_CHECK: a pre-existing trigger of profiles changed (before %, now %)', v_pre, v_post;
  END IF;
END $chk$;

-- ─── Assertions: behaviour, fabricated accounts only, rolled back by a sentinel ──
-- Each row is one statement run as one role with one session. 'refuse' = it must raise (and say the fragment); 'allow' = it must not raise;
-- 'true' = it must return true. Rows run in order and carry state from one to the next; the sentinel then undoes all of it.
DO $probe$
DECLARE
  uA uuid := gen_random_uuid(); uB uuid := gen_random_uuid(); uC uuid := gen_random_uuid(); uD uuid := gen_random_uuid();
  uAdm uuid := gen_random_uuid(); uPrt uuid := gen_random_uuid(); uG uuid := gen_random_uuid();
  t1 constant text := 'ExponentPushToken[zz-selftest-0001]'; t2 constant text := 'ExponentPushToken[zz-selftest-0002]';
  t3 constant text := 'ExpoPushToken[zz-selftest-0003]';      t4 constant text := 'ExponentPushToken[zz-selftest-0004]';
  t5 constant text := 'ExponentPushToken[zz-selftest-0005]'; t6 constant text := 'ExponentPushToken[zz-selftest-0006]';
  t7 constant text := 'ExponentPushToken[zz-selftest-0007]'; t8 constant text := 'ExponentPushToken[zz-selftest-0008]';
  t9 constant text := 'ExponentPushToken[zz-selftest-0009]'; t10 constant text := 'ExponentPushToken[zz-selftest-0010]';
  r       record;
  v_uid   uuid;
  v_role  text;
  v_err   text;
  v_bool  boolean;
  v_ok    boolean;
  v_ran   int := 0;
  v_pos   int := 0;
  v_fail  text := '';
BEGIN
  BEGIN
    PERFORM set_config('request.jwt.claims', '', true);
    EXECUTE 'SET LOCAL ROLE postgres';
    INSERT INTO auth.users (id, email, is_anonymous) VALUES
      (uA, 'selftest-evpush-' || uA::text || '@example.invalid', false), (uB, 'selftest-evpush-' || uB::text || '@example.invalid', false),
      (uC, 'selftest-evpush-' || uC::text || '@example.invalid', false), (uD, 'selftest-evpush-' || uD::text || '@example.invalid', false),
      (uAdm, 'selftest-evpush-' || uAdm::text || '@example.invalid', false), (uPrt, 'selftest-evpush-' || uPrt::text || '@example.invalid', false),
      (uG, 'selftest-evpush-' || uG::text || '@example.invalid', true);
    INSERT INTO public.profiles (id, role) SELECT x, 'customer' FROM unnest(ARRAY[uA, uB, uC, uD, uAdm, uPrt, uG]) x ON CONFLICT (id) DO NOTHING;
    UPDATE public.profiles SET role = 'admin' WHERE id = uAdm;
    UPDATE public.profiles SET role = 'provider' WHERE id = uPrt;
    IF (SELECT count(*) FROM public.profiles WHERE id IN (uA, uB, uC, uD, uAdm, uPrt, uG)) IS DISTINCT FROM 7
       OR (SELECT count(*) FROM public.profiles WHERE id = uAdm AND role = 'admin') IS DISTINCT FROM 1
       OR (SELECT count(*) FROM public.profiles WHERE id = uPrt AND role = 'provider') IS DISTINCT FROM 1 THEN
      RAISE EXCEPTION 'EVPT_PROBE: the fabricated accounts did not land';
    END IF;

    FOR r IN
      SELECT * FROM (
        -- ── who may call save_event_push ──
        SELECT 1 AS ord, 'guest is refused' AS lbl, 'g' AS who, format('SELECT public.save_event_push(%L, ''Turkish'')', t1) AS stmt, 'refuse' AS want, 'guest_not_allowed' AS frag
        UNION ALL SELECT 2, 'a session with no user is refused', 'nos', format('SELECT public.save_event_push(%L, ''Turkish'')', t1), 'refuse', 'no_session'
        UNION ALL SELECT 3, 'anon cannot execute it', 'anon', format('SELECT public.save_event_push(%L, ''Turkish'')', t1), 'refuse', 'permission denied'
        UNION ALL SELECT 4, 'service_role cannot execute it', 'svc', format('SELECT public.save_event_push(%L, ''Turkish'')', t1), 'refuse', 'permission denied'
        UNION ALL SELECT 5, 'a provider account is refused', 'prt', format('SELECT public.save_event_push(%L, ''Turkish'')', t1), 'refuse', 'role_not_allowed'
        UNION ALL SELECT 6, 'a bad token is refused', 'a', 'SELECT public.save_event_push(''x'', ''Turkish'')', 'refuse', 'bad_token'
        UNION ALL SELECT 7, 'a NULL token is refused', 'a', 'SELECT public.save_event_push(NULL, ''Turkish'')', 'refuse', 'bad_token'
        UNION ALL SELECT 8, 'a token with a 65-character body is refused', 'a', format('SELECT public.save_event_push(%L, ''Turkish'')', 'ExponentPushToken[' || repeat('a', 65) || ']'), 'refuse', 'bad_token'
        UNION ALL SELECT 9, 'the language tr is refused', 'a', format('SELECT public.save_event_push(%L, ''tr'')', t1), 'refuse', 'bad_lang'
        UNION ALL SELECT 10, 'the language en is refused', 'a', format('SELECT public.save_event_push(%L, ''en'')', t1), 'refuse', 'bad_lang'
        UNION ALL SELECT 11, 'a NULL language is refused', 'a', format('SELECT public.save_event_push(%L, NULL)', t1), 'refuse', 'bad_lang'
        UNION ALL SELECT 12, 'none of the refusals wrote a row', 'pg', 'SELECT NOT EXISTS (SELECT 1 FROM public.event_push_tokens)', 'true', ''
        -- ── saving, re-saving, a second phone ──
        UNION ALL SELECT 13, 'POSITIVE a customer saves', 'a', format('SELECT public.save_event_push(%L, ''Turkish'')', t1), 'allow', ''
        UNION ALL SELECT 14, 'the row holds that token and language', 'pg', format('SELECT count(*) = 1 AND bool_and(user_id = %L AND push_token = %L AND lang = ''Turkish'') FROM public.event_push_tokens', uA, t1), 'true', ''
        UNION ALL SELECT 15, 'POSITIVE the same token with a new language replaces the language', 'a', format('SELECT public.save_event_push(%L, ''German'')', t1), 'allow', ''
        UNION ALL SELECT 16, 'still one row, language German', 'pg', format('SELECT count(*) = 1 AND bool_and(push_token = %L AND lang = ''German'') FROM public.event_push_tokens WHERE user_id = %L', t1, uA), 'true', ''
        UNION ALL SELECT 17, 'POSITIVE a second phone on the same account replaces the first', 'a', format('SELECT public.save_event_push(%L, ''English'')', t2), 'allow', ''
        UNION ALL SELECT 18, 'one row, the second phone', 'pg', format('SELECT count(*) = 1 AND bool_and(push_token = %L AND lang = ''English'') FROM public.event_push_tokens WHERE user_id = %L', t2, uA), 'true', ''
        UNION ALL SELECT 19, 'POSITIVE an admin account may save', 'adm', format('SELECT public.save_event_push(%L, ''English'')', t10), 'allow', ''
        UNION ALL SELECT 20, 'POSITIVE a shared phone: the next account to say yes takes the row', 'b', format('SELECT public.save_event_push(%L, ''Greek'')', t2), 'allow', ''
        UNION ALL SELECT 21, 'the first account lost the row, the second holds it, the admin''s is untouched', 'pg',
          format('SELECT NOT EXISTS (SELECT 1 FROM public.event_push_tokens WHERE user_id = %L) AND EXISTS (SELECT 1 FROM public.event_push_tokens WHERE user_id = %L AND push_token = %L AND lang = ''Greek'') AND EXISTS (SELECT 1 FROM public.event_push_tokens WHERE user_id = %L AND push_token = %L)', uA, uB, t2, uAdm, t10), 'true', ''
        -- ── the trigger: a new general token wins; the same value, NULL and another account do not ──
        UNION ALL SELECT 22, 'a new general token is written by the app', 'pg', format('UPDATE public.profiles SET push_token = %L WHERE id = %L', t3, uB), 'allow', ''
        UNION ALL SELECT 23, 'it deleted that account''s event row, and only that', 'pg', format('SELECT NOT EXISTS (SELECT 1 FROM public.event_push_tokens WHERE user_id = %L) AND EXISTS (SELECT 1 FROM public.event_push_tokens WHERE user_id = %L)', uB, uAdm), 'true', ''
        UNION ALL SELECT 24, 'POSITIVE saving that same phone moves the token off the profile (no double address)', 'b', format('SELECT public.save_event_push(%L, ''Greek'')', t3), 'allow', ''
        UNION ALL SELECT 25, 'the row exists and the caller''s own profile token is NULL', 'pg', format('SELECT EXISTS (SELECT 1 FROM public.event_push_tokens WHERE user_id = %L AND push_token = %L) AND (SELECT push_token IS NULL FROM public.profiles WHERE id = %L)', uB, t3, uB), 'true', ''
        UNION ALL SELECT 26, 'another account on that phone keeps its own profile token', 'pg', format('UPDATE public.profiles SET push_token = %L WHERE id = %L', t3, uC), 'allow', ''
        UNION ALL SELECT 27, 'POSITIVE saving again does not touch the other account''s profile', 'b', format('SELECT public.save_event_push(%L, ''Greek'')', t3), 'allow', ''
        UNION ALL SELECT 28, 'the other account''s profile token is still there; the caller''s row too', 'pg', format('SELECT (SELECT push_token = %L FROM public.profiles WHERE id = %L) AND EXISTS (SELECT 1 FROM public.event_push_tokens WHERE user_id = %L AND push_token = %L)', t3, uC, uB, t3), 'true', ''
        UNION ALL SELECT 29, 'a general token is written for the saver', 'pg', format('UPDATE public.profiles SET push_token = %L WHERE id = %L', t4, uB), 'allow', ''
        UNION ALL SELECT 30, 'POSITIVE a different phone saves its event address (profile token differs)', 'b', format('SELECT public.save_event_push(%L, ''Greek'')', t5), 'allow', ''
        UNION ALL SELECT 31, 'the profile keeps its general token, the row exists', 'pg', format('SELECT (SELECT push_token = %L FROM public.profiles WHERE id = %L) AND EXISTS (SELECT 1 FROM public.event_push_tokens WHERE user_id = %L AND push_token = %L)', t4, uB, uB, t5), 'true', ''
        UNION ALL SELECT 32, 'the same value written again (every launch)', 'pg', format('UPDATE public.profiles SET push_token = %L WHERE id = %L', t4, uB), 'allow', ''
        UNION ALL SELECT 33, 'it did NOT delete the row', 'pg', format('SELECT EXISTS (SELECT 1 FROM public.event_push_tokens WHERE user_id = %L AND push_token = %L)', uB, t5), 'true', ''
        UNION ALL SELECT 34, 'the token cleared to NULL', 'pg', format('UPDATE public.profiles SET push_token = NULL WHERE id = %L', uB), 'allow', ''
        UNION ALL SELECT 35, 'NULL did NOT delete the row', 'pg', format('SELECT EXISTS (SELECT 1 FROM public.event_push_tokens WHERE user_id = %L AND push_token = %L)', uB, t5), 'true', ''
        UNION ALL SELECT 36, 'a different non-null token', 'pg', format('UPDATE public.profiles SET push_token = %L WHERE id = %L', t6, uB), 'allow', ''
        UNION ALL SELECT 37, 'it deleted the row; the admin''s row is untouched', 'pg', format('SELECT NOT EXISTS (SELECT 1 FROM public.event_push_tokens WHERE user_id = %L) AND EXISTS (SELECT 1 FROM public.event_push_tokens WHERE user_id = %L)', uB, uAdm), 'true', ''
        UNION ALL SELECT 38, 'a profile token written by the signed-in account itself (the app)', 'a', format('UPDATE public.profiles SET push_token = %L WHERE id = %L', t7, uA), 'allow', ''
        UNION ALL SELECT 39, 'POSITIVE the owner then saves the event address', 'a', format('SELECT public.save_event_push(%L, ''Turkish'')', t1), 'allow', ''
        UNION ALL SELECT 40, 'a new general token written by the app itself deletes it', 'a', format('UPDATE public.profiles SET push_token = %L WHERE id = %L', t8, uA), 'allow', ''
        UNION ALL SELECT 41, 'the row is gone (authenticated writer), the admin''s untouched', 'pg', format('SELECT NOT EXISTS (SELECT 1 FROM public.event_push_tokens WHERE user_id = %L) AND EXISTS (SELECT 1 FROM public.event_push_tokens WHERE user_id = %L)', uA, uAdm), 'true', ''
        -- ── who can read and delete ──
        UNION ALL SELECT 43, 'a customer saves again', 'a', format('SELECT public.save_event_push(%L, ''Turkish'')', t1), 'allow', ''
        UNION ALL SELECT 44, 'POSITIVE a customer reads exactly their own row', 'a', format('SELECT count(*) = 1 AND bool_and(user_id = %L) FROM public.event_push_tokens', uA), 'true', ''
        UNION ALL SELECT 45, 'an admin reads nobody else''s row (own row only)', 'adm', format('SELECT count(*) = 1 AND bool_and(user_id = %L) FROM public.event_push_tokens', uAdm), 'true', ''
        UNION ALL SELECT 46, 'an account with no row reads nothing, although two rows exist', 'b', 'SELECT count(*) = 0 FROM public.event_push_tokens', 'true', ''
        UNION ALL SELECT 47, 'a session with no user reads nothing', 'nos', 'SELECT count(*) = 0 FROM public.event_push_tokens', 'true', ''
        UNION ALL SELECT 48, 'anon has no privilege on the table', 'anon', 'SELECT count(*) FROM public.event_push_tokens', 'refuse', 'permission denied'
        UNION ALL SELECT 49, 'POSITIVE service_role reads every row', 'svc', 'SELECT count(*) >= 2 FROM public.event_push_tokens', 'true', ''
        UNION ALL SELECT 50, 'service_role cannot insert', 'svc', format('INSERT INTO public.event_push_tokens (user_id, push_token, lang) VALUES (%L, %L, ''Turkish'')', uD, t9), 'refuse', 'permission denied'
        UNION ALL SELECT 51, 'service_role cannot update', 'svc', 'UPDATE public.event_push_tokens SET lang = ''German''', 'refuse', 'permission denied'
        UNION ALL SELECT 52, 'service_role cannot delete', 'svc', 'DELETE FROM public.event_push_tokens', 'refuse', 'permission denied'
        UNION ALL SELECT 53, 'a customer cannot insert', 'a', format('INSERT INTO public.event_push_tokens (user_id, push_token, lang) VALUES (%L, %L, ''Turkish'')', uA, t9), 'refuse', 'permission denied'
        UNION ALL SELECT 54, 'a customer cannot update their own row', 'a', 'UPDATE public.event_push_tokens SET lang = ''German''', 'refuse', 'permission denied'
        UNION ALL SELECT 55, 'a guest holding a row (planted by the owner role) reads nothing', 'pg', format('INSERT INTO public.event_push_tokens (user_id, push_token, lang) VALUES (%L, %L, ''Turkish'')', uG, t9), 'allow', ''
        UNION ALL SELECT 56, 'POSITIVE that row exists', 'pg', format('SELECT EXISTS (SELECT 1 FROM public.event_push_tokens WHERE user_id = %L)', uG), 'true', ''
        UNION ALL SELECT 57, 'a guest session reads nothing of it', 'g', 'SELECT count(*) = 0 FROM public.event_push_tokens', 'true', ''
        UNION ALL SELECT 58, 'a guest session deletes nothing of it', 'g', 'DELETE FROM public.event_push_tokens', 'allow', ''
        UNION ALL SELECT 59, 'the guest''s row is still there', 'pg', format('SELECT EXISTS (SELECT 1 FROM public.event_push_tokens WHERE user_id = %L)', uG), 'true', ''
        UNION ALL SELECT 60, 'a customer deletes nothing of another account''s', 'a', format('DELETE FROM public.event_push_tokens WHERE user_id = %L', uAdm), 'allow', ''
        UNION ALL SELECT 61, 'an admin deletes nothing of another account''s', 'adm', format('DELETE FROM public.event_push_tokens WHERE user_id = %L', uA), 'allow', ''
        UNION ALL SELECT 62, 'both rows are still there', 'pg', format('SELECT EXISTS (SELECT 1 FROM public.event_push_tokens WHERE user_id = %L) AND EXISTS (SELECT 1 FROM public.event_push_tokens WHERE user_id = %L)', uA, uAdm), 'true', ''
        UNION ALL SELECT 63, 'POSITIVE a customer deletes their own row', 'a', 'DELETE FROM public.event_push_tokens', 'allow', ''
        UNION ALL SELECT 64, 'only their own row went', 'pg', format('SELECT NOT EXISTS (SELECT 1 FROM public.event_push_tokens WHERE user_id = %L) AND EXISTS (SELECT 1 FROM public.event_push_tokens WHERE user_id = %L)', uA, uAdm), 'true', ''
        -- ── forget_event_push: exact match only, silent ──
        UNION ALL SELECT 65, 'a customer saves again', 'a', format('SELECT public.save_event_push(%L, ''Turkish'')', t1), 'allow', ''
        UNION ALL SELECT 66, 'forget with a different valid token (anon): silent', 'anon', format('SELECT public.forget_event_push(%L)', t8), 'allow', ''
        UNION ALL SELECT 67, 'forget with a malformed token (anon): silent', 'anon', 'SELECT public.forget_event_push(''x'')', 'allow', ''
        UNION ALL SELECT 68, 'forget with NULL (anon): silent', 'anon', 'SELECT public.forget_event_push(NULL)', 'allow', ''
        UNION ALL SELECT 69, 'forget with the token in another letter case (anon): silent', 'anon', format('SELECT public.forget_event_push(%L)', 'ExponentPushToken[ZZ-SELFTEST-0001]'), 'allow', ''
        UNION ALL SELECT 70, 'nothing was deleted by any of those', 'pg', format('SELECT EXISTS (SELECT 1 FROM public.event_push_tokens WHERE user_id = %L AND push_token = %L) AND EXISTS (SELECT 1 FROM public.event_push_tokens WHERE user_id = %L)', uA, t1, uAdm), 'true', ''
        UNION ALL SELECT 71, 'POSITIVE forget with the exact token (anon) deletes that row only', 'anon', format('SELECT public.forget_event_push(%L)', t1), 'allow', ''
        UNION ALL SELECT 72, 'that row is gone, the admin''s is not', 'pg', format('SELECT NOT EXISTS (SELECT 1 FROM public.event_push_tokens WHERE user_id = %L) AND EXISTS (SELECT 1 FROM public.event_push_tokens WHERE user_id = %L)', uA, uAdm), 'true', ''
        UNION ALL SELECT 73, 'POSITIVE forget as a signed-in guest session works too', 'g', format('SELECT public.forget_event_push(%L)', t10), 'allow', ''
        UNION ALL SELECT 74, 'the admin''s row is gone', 'pg', format('SELECT NOT EXISTS (SELECT 1 FROM public.event_push_tokens WHERE user_id = %L)', uAdm), 'true', ''
        UNION ALL SELECT 75, 'service_role cannot execute forget', 'svc', format('SELECT public.forget_event_push(%L)', t1), 'refuse', 'permission denied'
        -- ── account deletion takes the row along ──
        UNION ALL SELECT 76, 'a customer saves', 'd', format('SELECT public.save_event_push(%L, ''Turkish'')', t9), 'allow', ''
        UNION ALL SELECT 77, 'POSITIVE: the row is there (the guest''s planted row used t9; it is replaced)', 'pg', format('SELECT EXISTS (SELECT 1 FROM public.event_push_tokens WHERE user_id = %L AND push_token = %L) AND NOT EXISTS (SELECT 1 FROM public.event_push_tokens WHERE user_id = %L)', uD, t9, uG), 'true', ''
        UNION ALL SELECT 78, 'the account deletes itself (the app''s own call)', 'd', 'SELECT public.delete_own_account()', 'allow', ''
        UNION ALL SELECT 79, 'the account and its event row are gone', 'pg', format('SELECT NOT EXISTS (SELECT 1 FROM public.event_push_tokens WHERE user_id = %L) AND NOT EXISTS (SELECT 1 FROM auth.users WHERE id = %L)', uD, uD), 'true', ''
        -- ── the trigger never fails a profile write: make its DELETE fail on purpose ──
        UNION ALL SELECT 80, 'a customer saves', 'a', format('SELECT public.save_event_push(%L, ''Turkish'')', t1), 'allow', ''
        UNION ALL SELECT 81, 'a deliberately failing delete is installed (inside the rollback)', 'pg',
          'CREATE FUNCTION public.zz_evpt_block() RETURNS trigger LANGUAGE plpgsql AS $z$ BEGIN RAISE EXCEPTION ''zz_evpt_block''; END $z$', 'allow', ''
        UNION ALL SELECT 82, 'it is attached', 'pg', 'CREATE TRIGGER zz_evpt_block BEFORE DELETE ON public.event_push_tokens FOR EACH ROW EXECUTE FUNCTION public.zz_evpt_block()', 'allow', ''
        UNION ALL SELECT 83, 'POSITIVE the failing delete does fail by itself', 'pg', format('DELETE FROM public.event_push_tokens WHERE user_id = %L', uA), 'refuse', 'zz_evpt_block'
        UNION ALL SELECT 84, 'a new general token is written anyway: the profile write goes through', 'a', format('UPDATE public.profiles SET push_token = %L WHERE id = %L', t6, uA), 'allow', ''
        UNION ALL SELECT 85, 'the profile holds the new token (the write was not blocked); the row is still there (its delete failed quietly)', 'pg',
          format('SELECT (SELECT push_token = %L FROM public.profiles WHERE id = %L) AND EXISTS (SELECT 1 FROM public.event_push_tokens WHERE user_id = %L)', t6, uA, uA), 'true', ''
        -- ── the table's own CHECKs, beneath the function ──
        UNION ALL SELECT 86, 'the language tr is refused by the table itself', 'pg', format('INSERT INTO public.event_push_tokens (user_id, push_token, lang) VALUES (%L, %L, ''tr'')', uC, t9), 'refuse', 'event_push_tokens_lang_check'
        UNION ALL SELECT 87, 'a token of the wrong shape is refused by the table itself', 'pg', format('INSERT INTO public.event_push_tokens (user_id, push_token, lang) VALUES (%L, ''x'', ''Turkish'')', uC), 'refuse', 'event_push_tokens_push_token_check'
        UNION ALL SELECT 88, 'POSITIVE the table accepts a valid row', 'pg', format('INSERT INTO public.event_push_tokens (user_id, push_token, lang) VALUES (%L, %L, ''Persian'')', uC, t9), 'allow', ''
        UNION ALL SELECT 89, 'POSITIVE save_event_push accepts Persian (the last name of the nine)', 'c', format('SELECT public.save_event_push(%L, ''Persian'')', t10), 'allow', ''
        UNION ALL SELECT 90, 'the failing delete is removed again', 'pg', 'DROP TRIGGER zz_evpt_block ON public.event_push_tokens', 'allow', ''
        UNION ALL SELECT 91, 'POSITIVE a phone that changes hands: two accounts hold event rows, with different tokens', 'pg',
          format('SELECT EXISTS (SELECT 1 FROM public.event_push_tokens WHERE user_id = %L AND push_token = %L) AND EXISTS (SELECT 1 FROM public.event_push_tokens WHERE user_id = %L AND push_token = %L AND lang = ''Persian'')', uA, t1, uC, t10), 'true', ''
        UNION ALL SELECT 92, 'another account registers the phone the first account saved, for general push', 'b', format('UPDATE public.profiles SET push_token = %L WHERE id = %L', t1, uB), 'allow', ''
        UNION ALL SELECT 93, 'the first account''s event row is gone, the third account''s (another token) is untouched', 'pg',
          format('SELECT NOT EXISTS (SELECT 1 FROM public.event_push_tokens WHERE user_id = %L) AND EXISTS (SELECT 1 FROM public.event_push_tokens WHERE user_id = %L AND push_token = %L)', uA, uC, t10), 'true', ''
      ) c ORDER BY c.ord
    LOOP
      v_uid := CASE r.who WHEN 'a' THEN uA WHEN 'b' THEN uB WHEN 'c' THEN uC WHEN 'd' THEN uD WHEN 'adm' THEN uAdm WHEN 'prt' THEN uPrt WHEN 'g' THEN uG ELSE NULL END;
      v_role := CASE r.who WHEN 'anon' THEN 'anon' WHEN 'svc' THEN 'service_role' WHEN 'pg' THEN 'postgres' ELSE 'authenticated' END;
      PERFORM set_config('request.jwt.claims', CASE WHEN v_uid IS NULL THEN '' ELSE jsonb_build_object('sub', v_uid, 'role', 'authenticated', 'is_anonymous', r.who = 'g')::text END, true);
      EXECUTE format('SET LOCAL ROLE %I', v_role);
      v_err := NULL; v_bool := NULL;
      BEGIN
        IF r.want = 'true' THEN EXECUTE r.stmt INTO v_bool; ELSE EXECUTE r.stmt; END IF;
      EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
      END;
      EXECUTE 'SET LOCAL ROLE postgres';
      PERFORM set_config('request.jwt.claims', '', true);
      v_ok := CASE r.want
        WHEN 'refuse' THEN v_err IS NOT NULL AND (r.frag = '' OR v_err LIKE '%' || r.frag || '%')
        WHEN 'allow'  THEN v_err IS NULL
        WHEN 'true'   THEN v_err IS NULL AND v_bool IS TRUE
        ELSE false END;
      v_ran := v_ran + 1;
      IF r.lbl LIKE 'POSITIVE%' THEN v_pos := v_pos + 1; END IF;
      IF v_ok IS NOT TRUE THEN
        v_fail := v_fail || ' | #' || r.ord::text || ' ' || r.lbl || ' [' || r.want || coalesce(' ' || nullif(r.frag, ''), '') || '] -> ' || coalesce(v_err, CASE WHEN r.want = 'true' THEN coalesce(v_bool::text, 'NULL') ELSE 'no error' END);
      END IF;
    END LOOP;
    RAISE EXCEPTION 'ZZ_PROBE_ROLLBACK';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM IS DISTINCT FROM 'ZZ_PROBE_ROLLBACK' THEN RAISE; END IF;
  END;

  IF v_ran < 92 OR v_pos < 12 THEN
    RAISE EXCEPTION 'EVPT_PROBE: only % rows ran (% positive controls): the probe list is not what it should be', v_ran, v_pos;
  END IF;
  IF v_fail <> '' THEN
    RAISE EXCEPTION 'EVPT_PROBE failed:%', v_fail;
  END IF;
  IF EXISTS (SELECT 1 FROM public.event_push_tokens)
     OR EXISTS (SELECT 1 FROM auth.users WHERE email LIKE 'selftest-evpush-%@example.invalid')
     OR to_regprocedure('public.zz_evpt_block()') IS NOT NULL THEN
    RAISE EXCEPTION 'EVPT_PROBE: probe rows survived the rollback';
  END IF;
END $probe$;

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
VALUES ('20261318_event_push_tokens.sql', 'cb3d0d782e81c50d3f0b508968f500dc799f7cfeb173d36e89ab04f944185c42')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

NOTIFY pgrst, 'reload schema';
