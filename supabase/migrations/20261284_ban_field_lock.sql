-- ═══════════════════════════════════════════════════════════════════════════
-- 20261284 — profiles.ugc_banned_until can be changed only by the two admin RPCs, never by a direct API write
-- ═══════════════════════════════════════════════════════════════════════════
--
-- THE HOLE THIS CLOSES
--   Today an ADMIN session can still write the ban field directly (PostgREST PATCH on profiles): the legacy trigger guard_profile_ban
--   ("ugc_banned_until is admin-only") lets any admin through, and the RLS policy "admin update all" lets an admin update any profile row.
--   So an admin client, an old admin build, or a stolen admin token can set or clear a ban with NO audit row, bypassing
--   admin_set_user_blocked / admin_moderate_report (which refuse self, admin, guest and provider targets and write private.admin_audit).
--   A customer is already refused by guard_profile_ban; this file refuses everyone who comes in through the API.
--
-- WHAT THIS FILE DOES (Berke, 2026-12-12; binding)
--   1. private.guard_ban_via_rpc() + trigger guard_ban_via_rpc on public.profiles (BEFORE UPDATE OF ugc_banned_until, FOR EACH ROW):
--      when the value CHANGES (NEW.ugc_banned_until IS DISTINCT FROM OLD.ugc_banned_until) and current_user is 'authenticated' or 'anon'
--      (an API session, guests included: a guest is the authenticated role), it raises BAN_VIA_RPC (SQLSTATE P0001).
--      SECURITY INVOKER on purpose, exactly like 20261278's guard_admin_role_change: a DEFINER trigger function would run as its owner,
--      current_user would be postgres and the rule would never fire. Inside admin_set_user_blocked and admin_moderate_report (SECURITY
--      DEFINER, owner postgres) current_user IS postgres, so those stay the only app path; migrations, cron and the SQL runner
--      (postgres) and service-key jobs (service_role) are not API sessions and pass.
--   2. An UNCHANGED value passes. The trigger fires whenever the column is in the SET list, and an app that sends the whole row (every
--      app version since the column was added) keeps working: `SET ugc_banned_until = ugc_banned_until` is not a change.
--   3. Scope: the ban field ONLY. The hidden_at / hidden_reason columns of reviews, messages, ... are out of scope (decided).
--   4. guard_profile_ban (public.guard_profile_ban_column) and guard_provider_profile (private.guard_provider_profile) stay EXACTLY as
--      they are. Dropping either is a separate decision for Berke. This file only puts a stricter rule in front of them.
--
-- WHO CAN CHANGE THE BAN FIELD AFTER THIS FILE
--   Nobody through the API by a direct write: anon, authenticated customers, guests, providers and admins all get BAN_VIA_RPC (a raw
--   database error; an old admin build that still PATCHes the column shows it as-is, decided: no app or i18n change). The two admin
--   RPCs are the only app path:
--     * public.admin_set_user_blocked(p_user_id, p_duration)  (20261270:413-479): '7d' | '30d' | 'permanent' | 'none'. It BANS and it
--       UNBANS ('none' writes NULL). Admin only, audited (private.admin_audit 'set_blocked'), refuses self, admin, guest, provider.
--     * public.admin_moderate_report(p_report_id, p_action, p_ban_duration)  (20261272:161-292): only 'remove_ban' writes the column
--       (line 267) and always to a FUTURE timestamp (7d / 30d / 2999-01-01). It has NO unban path. Unbanning exists ONLY through
--       admin_set_user_blocked('none'). (20261272 line 563 resets the column directly, as postgres, inside its OWN rolled-back
--       self-test; that is not an RPC path.) This file's self-test therefore exercises admin_moderate_report for banning only.
--   Unchanged by this file, and worth knowing: guard_profile_ban is a SECURITY DEFINER function that reads the caller through get_my_role()
--   (the JWT), so it already refuses a ban change that carries NO admin JWT, even from postgres or service_role. A JWT-less migration,
--   cron job or service-key write of this column is therefore refused before AND after this file; only a DEFINER RPC called by an admin
--   (current_user postgres WITH the admin's JWT) passes both guards. The PGlite test shows it, and the self-test's system-context controls
--   carry the admin JWT for that reason. Dropping guard_profile_ban is not part of this file.
--   Reads are untouched: the column stays visible exactly as before (admin views, the UGC_BANNED checks, the student / check-in filters).
--
-- TRIGGER ORDER on public.profiles BEFORE UPDATE (alphabetical by name; derived and printed by the blocks below, before and after)
--   Read from the repo's migrations (the live catalog is the authority; the assertion block derives the live order and prints it):
--     check_profile_name_content > guard_admin_role_change > guard_ban_via_rpc (NEW) > guard_checkin_notice_columns >
--     guard_marketplace_notice_columns > guard_profile_ban > guard_provider_profile > profiles_age_confirmed_stamp
--   guard_ban_via_rpc sorts AFTER check_profile_name_content and guard_admin_role_change and BEFORE guard_profile_ban and
--   guard_provider_profile, so a client ban change meets BAN_VIA_RPC first. Before this file a customer met 'ugc_banned_until is
--   admin-only' (guard_profile_ban) and an admin passed it and met PROVIDER_LOCKED only on provider rows; now both meet BAN_VIA_RPC
--   (a customer's message changes from the old text to BAN_VIA_RPC, still a refusal). The assertion block asserts the new trigger
--   sorts before guard_profile_ban and guard_provider_profile, and, when guard_admin_role_change (20261278) is present, that it still sorts before both.
--   Any earlier trigger that raises first (UNDERAGE on an under-13 row, ADMIN_ROLE_VIA_RPC on a role change in the same statement) also
--   refuses; the outcome for a client is a refusal either way.
--
-- THE DERIVED PREFLIGHT (aborts before any change; nothing applied)
--   Every function or procedure in a non-system schema whose source ASSIGNS profiles.ugc_banned_until (an UPDATE profiles SET ... shape,
--   the tuple form, ON CONFLICT DO UPDATE SET, a dynamic EXECUTE naming it, or a NEW.ugc_banned_until := assignment; matched on the
--   body prosrc, not on pg_get_functiondef which carries comments, and a trigger function that only COMPARES NEW and OLD is not a
--   match) must be SECURITY DEFINER with an owner that is not authenticated or anon. The names are printed (function names are schema
--   facts). public.admin_set_user_blocked(uuid,text) and public.admin_moderate_report(uuid,text,text) must exist and be among them.
--   It also refuses if profiles has a permissive INSERT / ALL policy (an INSERT could then carry a ban value; the trigger is UPDATE
--   only) - the same query run on the other tables is the positive control - or if an object of this file already exists.
--   Not covered, said plainly: a function that writes the column through some construct this regex does not recognise; the H token
--   in verify_schema.sql re-derives the same set after the apply.
--
-- THE SELF-TEST (inside the transaction; the sentinel raise rolls EVERYTHING it does back)
--   It fabricates its own temporary accounts in auth.users (an admin, two customers, a guest; random ids, e-mails @example.invalid,
--   never printed), plus its own facility, question and report (a report about content authored by the temporary customer), so no
--   real row is borrowed. Output: step numbers, labels and codes only; no ids, e-mails or counts of users.
--   Refused (exactly BAN_VIA_RPC): an admin direct ban of the customer; the customer's own direct ban; the customer's own direct unban;
--     an admin direct unban and extension of a ban; a direct unban after an RPC ban. Each is followed by a read as postgres that the row
--     did not change.
--   Guest and anon: a guest's own-row write meets the RESTRICTIVE policy no_anon_update_profiles (NOT is_anonymous_session()) and
--     touches 0 rows: the trigger is not reached, and that is ALL this step proves about guests (the trigger's guest coverage is the
--     customer step, since a guest IS the authenticated role; the PGlite harness additionally drops that policy and shows the guest
--     meeting BAN_VIA_RPC). The anon role touches 0 rows or is refused at the privilege check. To prove the anon arm of the trigger
--     itself, a rolled-back backup step re-opens the door (column grant + a permissive policy for anon, undone with everything else, the
--     20261280 pattern) and the same write then meets BAN_VIA_RPC, with a control that the re-opened door lets an unchanged write through.
--   Positive controls (the legitimate paths still work): the same roles' UNCHANGED `ugc_banned_until = ugc_banned_until` writes and an
--     unrelated-column write succeed (customer own row, admin own row, admin on the customer row); postgres (the system context) sets and
--     clears a ban; service_role does too when it holds UPDATE; admin_set_user_blocked bans ('7d', 'permanent') and unbans ('none');
--     admin_moderate_report('remove_ban', '7d') on the fabricated report bans the fabricated author, resolves the report, hides the
--     question and writes its two audit rows.
--   Planted break (rolled back with the rest): the guard body is replaced by a version that never raises, and the very statement refused
--     at the start now succeeds: the check notices a dead guard.
--   Residue: the sentinel rolls the fabricated accounts, content, report, audit rows and any notification back; afterwards a probe over
--     every fabricated id reads zero in auth.users, profiles, facilities, questions, content_reports, private.admin_audit and
--     notifications (the same probe reads non-zero inside the sub-transaction, so zero means something; notifications has no positive
--     control because the two RPCs write none), the profiles privilege / policy fingerprint is what it was, and the guard's body is the
--     one this file created.
--
-- Public logs: no ids, e-mails, names or counts of users are printed.
-- Apply: dry first, then -f apply=true after Berke's go.
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ─── Preflight: print the live state, refuse on any surprise ────────────────
DO $$
DECLARE
  v_n     int;
  v_ws    text;
  v_bad   text;
  v_pol   int;
  v_ctl   int;
  v_names text;
  v_set   text[];
  -- the writer shapes, run on prosrc (the body only): UPDATE [ONLY] [public.]profiles [[AS] alias] SET ugc_banned_until = ... / SET (.., ugc_banned_until, ..) = ...,
  -- ON CONFLICT ... DO UPDATE SET ugc_banned_until = ..., dynamic SQL (EXECUTE ... naming ugc_banned_until), NEW.ugc_banned_until := ... (or = ... at the start of a statement; a comparison never matches)
  -- Same text as the H token in verify_schema.sql (20261284 writer set).
  v_w constant text := '\mupdate\s+(only\s+)?(public\.)?"?profiles"?(\s+(as\s+)?\w+)?\s+set\s+(\(\s*[^)]*\mugc_banned_until\M|[^;]*\mugc_banned_until\s*=)|\mdo\s+update\s+set\s+[^;]*\mugc_banned_until\s*=|\mexecute\M[^;]*\mugc_banned_until\M|\mnew\.ugc_banned_until\s*:=|(^|;|\mthen|\melse|\mbegin|\mloop)\s*new\.ugc_banned_until\s*=';
BEGIN
  IF to_regclass('public.profiles') IS NULL OR to_regclass('auth.users') IS NULL OR to_regclass('private.admin_audit') IS NULL
     OR to_regclass('public.facilities') IS NULL OR to_regclass('public.questions') IS NULL OR to_regclass('public.content_reports') IS NULL
     OR to_regclass('public.notifications') IS NULL OR to_regnamespace('private') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: a table or schema this file needs is missing. Nothing applied.';
  END IF;
  IF (SELECT count(*) FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name IN ('id', 'role', 'ugc_banned_until', 'push_token', 'display_name')) <> 5 THEN
    RAISE EXCEPTION 'REFUSING: public.profiles lacks a column this file reads. Nothing applied.';
  END IF;
  IF to_regprocedure('private.guard_ban_via_rpc()') IS NOT NULL
     OR EXISTS (SELECT 1 FROM pg_proc p WHERE p.proname = 'guard_ban_via_rpc')
     OR EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass AND tgname = 'guard_ban_via_rpc') THEN
    RAISE EXCEPTION 'REFUSING: this file''s objects already exist. Nothing applied.';
  END IF;
  -- the legacy and provider guards this file leaves alone are there
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass AND tgname = 'guard_profile_ban' AND NOT tgisinternal)
     OR to_regprocedure('private.guard_provider_profile()') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass AND tgname = 'guard_provider_profile' AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'REFUSING: guard_profile_ban or guard_provider_profile is missing. Nothing applied.';
  END IF;

  -- the two admin RPCs exist, DEFINER, owned by postgres
  IF (SELECT count(*) FROM pg_proc p
       WHERE p.oid IN (to_regprocedure('public.admin_set_user_blocked(uuid,text)'), to_regprocedure('public.admin_moderate_report(uuid,text,text)'))
         AND p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres') <> 2 THEN
    RAISE EXCEPTION 'REFUSING: admin_set_user_blocked / admin_moderate_report is missing or not a postgres-owned SECURITY DEFINER function. Nothing applied.';
  END IF;

  -- the derived writer set
  SELECT count(*), COALESCE(string_agg(n.nspname || '.' || p.proname || CASE WHEN p.prosecdef THEN ' [DEFINER, owner ' ELSE ' [INVOKER, owner ' END || pg_get_userbyid(p.proowner) || ']', ', ' ORDER BY n.nspname, p.proname), 'none')
    INTO v_n, v_ws
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname NOT LIKE 'pg\_%' AND n.nspname <> 'information_schema' AND p.prokind IN ('f', 'p')
     AND p.prolang IN (SELECT l.oid FROM pg_language l WHERE l.lanname IN ('plpgsql', 'sql'))
     AND p.prosrc ILIKE '%ugc_banned_until%' AND p.prosrc ~* v_w;
  RAISE NOTICE 'functions that write profiles.ugc_banned_until (%): %', v_n, v_ws;
  SELECT string_agg(n.nspname || '.' || p.proname, ', ' ORDER BY n.nspname, p.proname) INTO v_bad
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname NOT LIKE 'pg\_%' AND n.nspname <> 'information_schema' AND p.prokind IN ('f', 'p')
     AND p.prolang IN (SELECT l.oid FROM pg_language l WHERE l.lanname IN ('plpgsql', 'sql'))
     AND p.prosrc ILIKE '%ugc_banned_until%' AND p.prosrc ~* v_w
     AND (NOT p.prosecdef OR pg_get_userbyid(p.proowner) IN ('authenticated', 'anon'));
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'REFUSING: a function that writes ugc_banned_until is not SECURITY DEFINER with a non-client owner (%). Review it against this guard. Nothing applied.', v_bad;
  END IF;
  -- the writer set is EXACTLY the two RPCs (the same array test as verify_schema Token 2); a third postgres-owned DEFINER writer would let this apply commit and turn Token 2 red afterwards
  SELECT array_agg(n.nspname || '.' || p.proname ORDER BY n.nspname || '.' || p.proname) INTO v_set
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE p.prosecdef AND p.prokind IN ('f', 'p') AND n.nspname NOT LIKE 'pg\_%' AND n.nspname <> 'information_schema'
     AND p.prolang IN (SELECT l.oid FROM pg_language l WHERE l.lanname IN ('plpgsql', 'sql'))
     AND p.prosrc ILIKE '%ugc_banned_until%' AND p.prosrc ~* v_w;
  IF NOT COALESCE(v_set IS NOT DISTINCT FROM ARRAY['public.admin_moderate_report', 'public.admin_set_user_blocked']::text[], false) THEN
    RAISE EXCEPTION 'REFUSING: the functions that write ugc_banned_until are not exactly public.admin_moderate_report and public.admin_set_user_blocked (found: %). Review an extra writer, or the RPCs no longer match the writer shapes, then add it to verify_schema Token 2. Nothing applied.', COALESCE(array_to_string(v_set, ', '), 'none');
  END IF;

  -- the INSERT path: no permissive INSERT / ALL policy on profiles; the same query finds one elsewhere (positive control)
  SELECT count(*) INTO v_pol FROM pg_policies WHERE schemaname = 'public' AND tablename = 'profiles' AND permissive = 'PERMISSIVE' AND cmd IN ('INSERT', 'ALL');
  SELECT count(*) INTO v_ctl FROM pg_policies WHERE schemaname = 'public' AND tablename <> 'profiles' AND permissive = 'PERMISSIVE' AND cmd IN ('INSERT', 'ALL');
  RAISE NOTICE 'permissive INSERT/ALL policies on profiles: %; control (other tables) found some: %', v_pol, v_ctl > 0;
  IF v_pol <> 0 THEN RAISE EXCEPTION 'REFUSING: profiles has a permissive INSERT / ALL policy, so an INSERT could carry a ban value and this UPDATE-only trigger would not see it. Nothing applied.'; END IF;
  IF v_ctl = 0 THEN RAISE EXCEPTION 'REFUSING: the INSERT-policy query finds no permissive INSERT policy anywhere (the zero above proves nothing). Nothing applied.'; END IF;

  SELECT count(*), string_agg(tgname, ' > ' ORDER BY tgname) INTO v_n, v_names
    FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass AND NOT tgisinternal AND (tgtype & 2) = 2 AND (tgtype & 16) = 16;
  RAISE NOTICE 'profiles BEFORE UPDATE triggers before: %; order: %', v_n, v_names;
  PERFORM set_config('banlock.trg_before', v_n::text, true);
  RAISE NOTICE 'preflight clean';
END $$;

-- ─── The guard ──────────────────────────────────────────────────────────────
-- SECURITY INVOKER (explicit): current_user is the role the statement runs as. Under PostgREST that is authenticated / anon; inside a
-- SECURITY DEFINER function owned by postgres it is postgres; a migration or the SQL runner is postgres; a service-key job is
-- service_role. current_user and not session_user: session_user would be the PostgREST connection role for every call, DEFINER RPCs included.
-- search_path is empty and the body names no relation.
CREATE FUNCTION private.guard_ban_via_rpc()
  RETURNS trigger
  LANGUAGE plpgsql
  SECURITY INVOKER
  SET search_path = ''
AS $fn$
BEGIN
  IF current_user IN ('authenticated', 'anon') AND NEW.ugc_banned_until IS DISTINCT FROM OLD.ugc_banned_until THEN
    RAISE EXCEPTION 'BAN_VIA_RPC' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$fn$;
ALTER FUNCTION private.guard_ban_via_rpc() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.guard_ban_via_rpc() FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION private.guard_ban_via_rpc() IS
  'Trigger function, SECURITY INVOKER on purpose (a DEFINER one would make current_user the owner and never fire): refuses a direct change of profiles.ugc_banned_until by an API session (current_user authenticated or anon) with BAN_VIA_RPC; an unchanged value passes. admin_set_user_blocked and admin_moderate_report (DEFINER, postgres) are the only app path. 20261284.';

CREATE TRIGGER guard_ban_via_rpc BEFORE UPDATE OF ugc_banned_until ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION private.guard_ban_via_rpc();

-- ─── Self-test (inside the transaction; the sentinel raise rolls every change back) ──────
DO $$
DECLARE
  uA uuid := gen_random_uuid(); uC uuid := gen_random_uuid(); uD uuid := gen_random_uuid(); uG uuid := gen_random_uuid();
  v_all    uuid[];
  v_fac    uuid := gen_random_uuid();
  v_q      uuid := gen_random_uuid();
  v_rid    uuid;
  v_refs   text[];
  v_res    text;
  v_in     text[];
  v_after  text;
  v_fp0    text;
  v_src0   text;
  v_claims0 text := current_setting('request.jwt.claims', true);
  cl_a text; cl_c text; cl_d text; cl_g text;
  v_svc    boolean := has_table_privilege('service_role', 'public.profiles', 'UPDATE');
  r        record;
  v_ok     boolean;
  v_msg    text;
  v_state  text;
  v_rows   int;
  v_tok    text;
  v_pass   boolean;
  v_unch   text;
  v_stage  text := 'setup';
BEGIN
  v_all := ARRAY[uA, uC, uD, uG];
  v_refs := ARRAY[uA::text, uC::text, uD::text, uG::text];
  cl_a := json_build_object('sub', uA, 'role', 'authenticated')::text;
  cl_c := json_build_object('sub', uC, 'role', 'authenticated')::text;
  cl_d := json_build_object('sub', uD, 'role', 'authenticated')::text;
  cl_g := json_build_object('sub', uG, 'role', 'authenticated', 'is_anonymous', true)::text;
  v_unch := 'WITH u AS (UPDATE public.profiles SET ugc_banned_until = ugc_banned_until, push_token = push_token WHERE id = %L RETURNING 1) SELECT 1 / (SELECT count(*) FROM u)';
  SELECT md5(COALESCE(c.relacl::text, '') || '|' || COALESCE((SELECT string_agg(a.attname || ':' || a.attacl::text, ',' ORDER BY a.attname) FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attacl IS NOT NULL), '')
              || '|' || COALESCE((SELECT string_agg(po.polname, ',' ORDER BY po.polname) FROM pg_policy po WHERE po.polrelid = c.oid), ''))
    INTO v_fp0 FROM pg_class c WHERE c.oid = 'public.profiles'::regclass;
  SELECT p.prosrc INTO v_src0 FROM pg_proc p WHERE p.oid = to_regprocedure('private.guard_ban_via_rpc()');
  IF v_src0 IS NULL OR v_fp0 IS NULL THEN RAISE EXCEPTION 'BANLOCK_SELFTEST: the guard or the profiles fingerprint could not be read'; END IF;
  RAISE NOTICE 'BANLOCK_SELFTEST: service_role holds UPDATE on profiles: %', v_svc;

  BEGIN
    PERFORM set_config('request.jwt.claims', '', true);
    EXECUTE 'SET LOCAL ROLE postgres';
    INSERT INTO auth.users (id, email, is_anonymous)
      SELECT x, CASE WHEN x = uG THEN NULL ELSE 'selftest-banlock-' || x::text || '@example.invalid' END, x = uG FROM unnest(v_all) x;
    INSERT INTO public.profiles (id, role) SELECT x, 'customer' FROM unnest(v_all) x ON CONFLICT (id) DO NOTHING;
    UPDATE public.profiles SET role = 'admin' WHERE id = uA;
    IF (SELECT count(*) FROM public.profiles WHERE id = ANY (v_all)) <> 4
       OR (SELECT count(*) FROM public.profiles WHERE id = uA AND role = 'admin') <> 1
       OR (SELECT count(*) FROM public.profiles WHERE id IN (uC, uD, uG) AND role = 'customer' AND ugc_banned_until IS NULL) <> 3 THEN
      RAISE EXCEPTION 'BANLOCK_SELFTEST: the fabricated accounts did not land';
    END IF;
    -- fabricated content authored by the fabricated customer, and a report about it filed by the fabricated admin
    INSERT INTO public.facilities (id, name, type) VALUES (v_fac, 'Zz banlock selftest', 'pharmacy');
    INSERT INTO public.questions (id, facility_id, customer_id, body) VALUES (v_q, v_fac, uC, 'Zz banlock selftest question');
    INSERT INTO public.content_reports (reporter_id, content_type, content_id, reason) VALUES (uA, 'question', v_q, 'other') RETURNING id INTO v_rid;
    v_refs := v_refs || v_rid::text;
    IF (SELECT count(*) FROM public.questions WHERE id = v_q AND customer_id = uC AND hidden_at IS NULL) <> 1
       OR (SELECT count(*) FROM public.content_reports WHERE id = v_rid AND status = 'pending') <> 1 THEN
      RAISE EXCEPTION 'BANLOCK_SELFTEST: the fabricated content or report did not land';
    END IF;
    v_res := format($q$SELECT concat_ws(',',
        (SELECT count(*) FROM auth.users WHERE id = ANY (%1$L::uuid[])),
        (SELECT count(*) FROM public.profiles WHERE id = ANY (%1$L::uuid[])),
        (SELECT count(*) FROM public.facilities WHERE id = %2$L::uuid),
        (SELECT count(*) FROM public.questions WHERE id = %3$L::uuid OR customer_id = ANY (%1$L::uuid[])),
        (SELECT count(*) FROM public.content_reports WHERE id = %4$L::uuid OR reporter_id = ANY (%1$L::uuid[]) OR content_id = %3$L::uuid),
        (SELECT count(*) FROM private.admin_audit WHERE actor_id = ANY (%1$L::uuid[]) OR (target_kind IN ('user', 'report') AND target_ref = ANY (%5$L::text[]))),
        (SELECT count(*) FROM public.notifications WHERE user_id = ANY (%1$L::uuid[])))$q$,
      v_all::text, v_fac::text, v_q::text, v_rid::text, v_refs::text);

    v_stage := 'steps';
    FOR r IN
      SELECT * FROM (VALUES
        -- A. system context is not an API session. The unchanged legacy guard guard_profile_ban (a DEFINER function that reads the JWT through
        --    get_my_role()) still refuses a ban change that carries no admin JWT, even from postgres or service_role (the PGlite harness shows it);
        --    that is how it has always been and this file leaves it alone. A DEFINER RPC runs as postgres WITH the admin's JWT, which is the
        --    combination the controls use.
        (10, 'CONTROL: current_user postgres with the admin JWT (the situation inside a DEFINER RPC) sets a ban on the customer', cl_a, 'postgres',
             format('UPDATE public.profiles SET ugc_banned_until = now() + interval %L WHERE id = %L', '1 day', uC), 'ROWS:1'),
        (11, '... and the row reads banned', '', 'postgres',
             format('SELECT 1 / CASE WHEN (SELECT ugc_banned_until FROM public.profiles WHERE id = %L) = now() + interval %L THEN 1 ELSE 0 END', uC, '1 day'), 'OK'),
        (12, 'CONTROL: ... and clears it', cl_a, 'postgres',
             format('UPDATE public.profiles SET ugc_banned_until = NULL WHERE id = %L', uC), 'ROWS:1'),
        (13, 'CONTROL: service_role with the admin JWT sets a ban (current_user service_role is not an API session for this guard)', cl_a, 'service_role',
             format('UPDATE public.profiles SET ugc_banned_until = now() + interval %L WHERE id = %L', '1 day', uC), CASE WHEN v_svc THEN 'ROWS:1' ELSE 'SKIP' END),
        (14, 'CONTROL: ... and clears it', cl_a, 'service_role',
             format('UPDATE public.profiles SET ugc_banned_until = NULL WHERE id = %L', uC), CASE WHEN v_svc THEN 'ROWS:1' ELSE 'SKIP' END),
        -- B. API sessions cannot change the ban field
        (20, 'REFUSED: an authenticated admin bans the customer directly', cl_a, 'authenticated',
             format('UPDATE public.profiles SET ugc_banned_until = now() + interval %L WHERE id = %L', '1 day', uC), 'BAN_VIA_RPC'),
        (21, '... and the row still reads not banned', '', 'postgres',
             format('SELECT 1 / CASE WHEN (SELECT ugc_banned_until FROM public.profiles WHERE id = %L) IS NULL THEN 1 ELSE 0 END', uC), 'OK'),
        (22, 'REFUSED: a customer bans their own row directly (before this file: the legacy text; the new trigger fires first by name)', cl_c, 'authenticated',
             format('UPDATE public.profiles SET ugc_banned_until = now() + interval %L WHERE id = %L', '1 day', uC), 'BAN_VIA_RPC'),
        (23, '... and the row still reads not banned', '', 'postgres',
             format('SELECT 1 / CASE WHEN (SELECT ugc_banned_until FROM public.profiles WHERE id = %L) IS NULL THEN 1 ELSE 0 END', uC), 'OK'),
        (24, 'setup: current_user postgres with the admin JWT bans the customer', cl_a, 'postgres',
             format('UPDATE public.profiles SET ugc_banned_until = now() + interval %L WHERE id = %L', '1 day', uC), 'ROWS:1'),
        (25, 'REFUSED: the banned customer clears their own ban directly', cl_c, 'authenticated',
             format('UPDATE public.profiles SET ugc_banned_until = NULL WHERE id = %L', uC), 'BAN_VIA_RPC'),
        (26, '... and the row still reads banned', '', 'postgres',
             format('SELECT 1 / CASE WHEN (SELECT ugc_banned_until FROM public.profiles WHERE id = %L) = now() + interval %L THEN 1 ELSE 0 END', uC, '1 day'), 'OK'),
        (27, 'REFUSED: an authenticated admin clears that ban directly', cl_a, 'authenticated',
             format('UPDATE public.profiles SET ugc_banned_until = NULL WHERE id = %L', uC), 'BAN_VIA_RPC'),
        (28, 'REFUSED: an authenticated admin extends that ban directly', cl_a, 'authenticated',
             format('UPDATE public.profiles SET ugc_banned_until = now() + interval %L WHERE id = %L', '30 days', uC), 'BAN_VIA_RPC'),
        (29, '... and the row still reads banned for 1 day', '', 'postgres',
             format('SELECT 1 / CASE WHEN (SELECT ugc_banned_until FROM public.profiles WHERE id = %L) = now() + interval %L THEN 1 ELSE 0 END', uC, '1 day'), 'OK'),
        (30, 'REFUSED: an authenticated admin bans their OWN row directly', cl_a, 'authenticated',
             format('UPDATE public.profiles SET ugc_banned_until = now() + interval %L WHERE id = %L', '1 day', uA), 'BAN_VIA_RPC'),
        (31, 'GUEST: a guest (is_anonymous JWT) writes their own ban: RESTRICTIVE no_anon_update_profiles leaves 0 rows and the trigger is not reached (BAN_VIA_RPC is accepted if that policy ever changes)', cl_g, 'authenticated',
             format('UPDATE public.profiles SET ugc_banned_until = now() + interval %L WHERE id = %L', '1 day', uG), 'ROWS:0|BAN_VIA_RPC'),
        (32, 'ANON: the anon role writes a ban: 0 rows, or refused at the privilege check', '', 'anon',
             format('UPDATE public.profiles SET ugc_banned_until = NULL WHERE id = %L', uC), 'ROWS:0|PERM'),
        (33, '... the customer still reads banned for 1 day and the guest not banned', '', 'postgres',
             format('SELECT 1 / CASE WHEN (SELECT ugc_banned_until FROM public.profiles WHERE id = %L) = now() + interval %L AND (SELECT ugc_banned_until FROM public.profiles WHERE id = %L) IS NULL THEN 1 ELSE 0 END', uC, '1 day', uG), 'OK'),
        (34, 'setup: current_user postgres with the admin JWT clears the customer', cl_a, 'postgres',
             format('UPDATE public.profiles SET ugc_banned_until = NULL WHERE id = %L', uC), 'ROWS:1'),
        -- C. the legitimate writes that do not CHANGE the ban field still work (whole-row updates from every app version)
        (40, 'CONTROL: the customer writes their own row naming the ban field UNCHANGED (whole-row update)', cl_c, 'authenticated',
             format(v_unch, uC), 'OK'),
        (41, 'CONTROL: the customer writes an unrelated column only', cl_c, 'authenticated',
             format('WITH u AS (UPDATE public.profiles SET push_token = push_token WHERE id = %L RETURNING 1) SELECT 1 / (SELECT count(*) FROM u)', uC), 'OK'),
        (42, 'CONTROL: an authenticated admin writes their own row naming the ban field unchanged', cl_a, 'authenticated',
             format(v_unch, uA), 'OK'),
        (43, 'CONTROL: an authenticated admin writes the customer row naming the ban field unchanged', cl_a, 'authenticated',
             format(v_unch, uC), 'OK'),
        (44, 'CONTROL: a second customer writes their own row naming the ban field unchanged', cl_d, 'authenticated',
             format(v_unch, uD), 'OK'),
        -- D. the RPCs stay the way: bans and unbans
        (50, 'RPC: an admin bans the customer through admin_set_user_blocked(7d)', cl_a, 'authenticated',
             format('SELECT public.admin_set_user_blocked(%L, %L)', uC, '7d'), 'OK'),
        (51, '... and the row reads banned for 7 days', '', 'postgres',
             format('SELECT 1 / CASE WHEN (SELECT ugc_banned_until FROM public.profiles WHERE id = %L) = now() + interval %L THEN 1 ELSE 0 END', uC, '7 days'), 'OK'),
        (52, 'REFUSED: after an RPC ban the customer still cannot clear it directly', cl_c, 'authenticated',
             format('UPDATE public.profiles SET ugc_banned_until = NULL WHERE id = %L', uC), 'BAN_VIA_RPC'),
        (53, 'REFUSED: ... nor an admin directly', cl_a, 'authenticated',
             format('UPDATE public.profiles SET ugc_banned_until = NULL WHERE id = %L', uC), 'BAN_VIA_RPC'),
        (54, 'RPC: the admin unbans through admin_set_user_blocked(none)', cl_a, 'authenticated',
             format('SELECT public.admin_set_user_blocked(%L, %L)', uC, 'none'), 'OK'),
        (55, '... and the row reads not banned', '', 'postgres',
             format('SELECT 1 / CASE WHEN (SELECT ugc_banned_until FROM public.profiles WHERE id = %L) IS NULL THEN 1 ELSE 0 END', uC), 'OK'),
        (56, 'RPC: permanent ban through admin_set_user_blocked(permanent)', cl_a, 'authenticated',
             format('SELECT public.admin_set_user_blocked(%L, %L)', uC, 'permanent'), 'OK'),
        (57, '... reads 2999-01-01', '', 'postgres',
             format('SELECT 1 / CASE WHEN (SELECT ugc_banned_until FROM public.profiles WHERE id = %L) = TIMESTAMPTZ %L THEN 1 ELSE 0 END', uC, '2999-01-01 00:00:00+00'), 'OK'),
        (58, 'RPC: unban again through admin_set_user_blocked(none)', cl_a, 'authenticated',
             format('SELECT public.admin_set_user_blocked(%L, %L)', uC, 'none'), 'OK'),
        (59, '... and the row reads not banned', '', 'postgres',
             format('SELECT 1 / CASE WHEN (SELECT ugc_banned_until FROM public.profiles WHERE id = %L) IS NULL THEN 1 ELSE 0 END', uC), 'OK'),
        (60, 'AUDIT: the four admin_set_user_blocked calls wrote their audit rows (positive control of the audit probe)', '', 'postgres',
             format('SELECT 1 / CASE WHEN (SELECT count(*) FROM private.admin_audit WHERE actor_id = %L AND action = %L AND target_ref = %L) = 4 THEN 1 ELSE 0 END', uA, 'set_blocked', uC::text), 'OK'),
        (62, 'RPC: admin_moderate_report(remove_ban, 7d) on the fabricated report bans the fabricated author', cl_a, 'authenticated',
             format('SELECT public.admin_moderate_report(%L, %L, %L)', v_rid, 'remove_ban', '7d'), 'OK'),
        (63, '... the author reads banned for 7 days, the question is hidden by the admin, the report is actioned by the admin', '', 'postgres',
             format('SELECT 1 / CASE WHEN (SELECT ugc_banned_until FROM public.profiles WHERE id = %L) = now() + interval %L '
                    || 'AND (SELECT hidden_reason FROM public.questions WHERE id = %L) = %L AND (SELECT hidden_at FROM public.questions WHERE id = %L) IS NOT NULL '
                    || 'AND (SELECT status FROM public.content_reports WHERE id = %L) = %L AND (SELECT resolved_by FROM public.content_reports WHERE id = %L) = %L THEN 1 ELSE 0 END',
                    uC, '7 days', v_q, 'admin_removed', v_q, v_rid, 'actioned', v_rid, uA), 'OK'),
        (64, '... and it wrote its two audit rows (the report decision and the ban)', '', 'postgres',
             format('SELECT 1 / CASE WHEN (SELECT count(*) FROM private.admin_audit WHERE actor_id = %L AND ((action = %L AND target_ref = %L) OR (action = %L AND target_ref = %L AND detail ->> %L = %L))) = 2 THEN 1 ELSE 0 END',
                    uA, 'moderate_report', v_rid::text, 'set_blocked', uC::text, 'via', 'report'), 'OK'),
        (65, 'REFUSED: the report path leaves no direct door either: the author cannot clear that ban', cl_c, 'authenticated',
             format('UPDATE public.profiles SET ugc_banned_until = NULL WHERE id = %L', uC), 'BAN_VIA_RPC'),
        (66, 'RPC: the only unban path is admin_set_user_blocked(none): it clears the report-path ban', cl_a, 'authenticated',
             format('SELECT public.admin_set_user_blocked(%L, %L)', uC, 'none'), 'OK'),
        (67, '... and the row reads not banned', '', 'postgres',
             format('SELECT 1 / CASE WHEN (SELECT ugc_banned_until FROM public.profiles WHERE id = %L) IS NULL THEN 1 ELSE 0 END', uC), 'OK'),
        -- E. the residue probe sees the fixtures while they exist (positive control for the zero it must read after the rollback)
        (70, 'PROBE CONTROL: the residue probe reads the fabricated rows while they exist (accounts, profiles, facility, question, report, audit rows; no notifications)', '', 'postgres',
             'SELECT 1 / CASE WHEN (' || v_res || ') ~ ''^4,4,1,1,1,[1-9][0-9]*,0$'' THEN 1 ELSE 0 END', 'OK'),
        -- F. BACKUP: the anon door re-opened (column grant + a permissive policy, rolled back with everything else): the trigger still bites
        (80, 'BACKUP setup: re-open the anon door (column grant + permissive policy)', '', 'postgres',
             'GRANT SELECT (id, ugc_banned_until), UPDATE (ugc_banned_until) ON public.profiles TO anon; CREATE POLICY banlock_selftest_anon ON public.profiles FOR ALL TO anon USING (true) WITH CHECK (true)', 'ROWS:0'),
        (81, 'BACKUP: with the door re-opened the anon role bans the customer: BAN_VIA_RPC (the anon arm of the trigger)', '', 'anon',
             format('UPDATE public.profiles SET ugc_banned_until = now() + interval %L WHERE id = %L', '1 day', uC), 'BAN_VIA_RPC'),
        (82, 'BACKUP CONTROL: the same re-opened door lets anon write the ban field UNCHANGED (so step 81 is the trigger, nothing else)', '', 'anon',
             format('UPDATE public.profiles SET ugc_banned_until = ugc_banned_until WHERE id = %L', uC), 'ROWS:1'),
        -- G. PLANTED BREAK (rolled back with everything else, runs last): the guard that never raises must turn step 20 into a success
        (90, 'PLANT: the guard re-created without its RAISE (the plant must land)', '', 'postgres',
             $pbs$DO $pb$
             DECLARE v_def text; v_new text;
             BEGIN
               v_def := pg_get_functiondef('private.guard_ban_via_rpc()'::regprocedure);
               v_new := replace(v_def, 'RAISE EXCEPTION ''BAN_VIA_RPC'' USING ERRCODE = ''P0001'';', 'NULL;');
               IF v_new = v_def OR position('RAISE EXCEPTION' IN v_new) <> 0 THEN
                 RAISE EXCEPTION 'PLANT_DID_NOT_LAND';
               END IF;
               EXECUTE v_new;
             END
             $pb$
             $pbs$, 'ROWS:0|OK'),
        (91, 'PLANT: the step-20 statement now SUCCEEDS (an admin direct ban): the check notices a dead guard; the real guard refused it at step 20', cl_a, 'authenticated',
             format('UPDATE public.profiles SET ugc_banned_until = now() + interval %L WHERE id = %L', '1 day', uC), 'ROWS:1')
      ) s(n, label, claims, dbrole, stmt, want)
      WHERE s.want <> 'SKIP'
      ORDER BY s.n
    LOOP
      PERFORM set_config('request.jwt.claims', r.claims, true);
      EXECUTE 'SET LOCAL ROLE ' || quote_ident(r.dbrole);
      v_ok := true; v_msg := NULL; v_state := NULL; v_rows := NULL;
      BEGIN
        EXECUTE r.stmt;
        GET DIAGNOSTICS v_rows = ROW_COUNT;
      EXCEPTION WHEN OTHERS THEN
        v_ok := false; v_msg := SQLERRM; v_state := SQLSTATE;
      END;
      EXECUTE 'SET LOCAL ROLE postgres';
      v_tok := CASE
        WHEN v_ok THEN 'ROWS:' || COALESCE(v_rows::text, '?')
        WHEN v_state = '42501' AND v_msg LIKE 'permission denied%' THEN 'PERM'
        WHEN v_msg ~ '^[A-Z_]{3,40}$' THEN v_msg
        ELSE '(withheld)'
      END;
      v_pass := v_tok = ANY (string_to_array(r.want, '|')) OR (v_ok AND 'OK' = ANY (string_to_array(r.want, '|')));
      IF NOT v_pass THEN
        RAISE EXCEPTION 'BANLOCK_SELFTEST step % (%): got [%] [%], wanted [%]', r.n, r.label, v_tok, COALESCE(v_state, '-'), r.want;
      END IF;
      RAISE NOTICE 'BANLOCK_SELFTEST step %: true [%] %', r.n, v_tok, r.label;
    END LOOP;

    v_stage := 'end';
    RAISE EXCEPTION 'BANLOCK_SELFTEST_ROLLBACK';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM IS DISTINCT FROM 'BANLOCK_SELFTEST_ROLLBACK' THEN
      EXECUTE 'SET LOCAL ROLE postgres';
      IF SQLERRM LIKE 'BANLOCK_SELFTEST%' THEN RAISE; END IF;
      RAISE EXCEPTION 'BANLOCK_SELFTEST stage [%] failed with sqlstate %, message %', v_stage, SQLSTATE,
        CASE WHEN SQLERRM ~ '^[A-Z_]{3,40}$' THEN SQLERRM ELSE '(withheld)' END;
    END IF;
  END;
  PERFORM set_config('request.jwt.claims', COALESCE(v_claims0, ''), true);
  EXECUTE 'SET LOCAL ROLE postgres';

  -- the sentinel rolled every fabricated row, the plant and the re-opened anon door back
  EXECUTE v_res INTO v_after;
  IF v_after IS DISTINCT FROM '0,0,0,0,0,0,0' THEN
    RAISE EXCEPTION 'BANLOCK_SELFTEST: the self-test did not roll back (a fabricated row remains)';
  END IF;
  IF (SELECT md5(COALESCE(c.relacl::text, '') || '|' || COALESCE((SELECT string_agg(a.attname || ':' || a.attacl::text, ',' ORDER BY a.attname) FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attacl IS NOT NULL), '')
                  || '|' || COALESCE((SELECT string_agg(po.polname, ',' ORDER BY po.polname) FROM pg_policy po WHERE po.polrelid = c.oid), ''))
        FROM pg_class c WHERE c.oid = 'public.profiles'::regclass) IS DISTINCT FROM v_fp0 THEN
    RAISE EXCEPTION 'BANLOCK_SELFTEST: the self-test did not roll back (profiles privileges / policies changed)';
  END IF;
  IF (SELECT p.prosrc FROM pg_proc p WHERE p.oid = to_regprocedure('private.guard_ban_via_rpc()')) IS DISTINCT FROM v_src0 THEN
    RAISE EXCEPTION 'BANLOCK_SELFTEST: the self-test did not roll back (the planted guard is still there)';
  END IF;
  RAISE NOTICE 'BANLOCK_SELFTEST: true, rolled back (no fabricated row in 7 tables, profiles privileges and policies unchanged, the guard is the one this file created)';
END $$;

-- ─── Assertions: ACLs, shapes, trigger order, the writer set (catalog reads; nothing printed is user data) ───
DO $$
DECLARE
  f text;
  v_n int;
  v_before int := current_setting('banlock.trg_before')::int;
  v_names text;
  v_def text;
BEGIN
  -- the new trigger function: INVOKER (not definer), owner postgres, empty search_path, no EXECUTE for any client role or PUBLIC
  f := 'private.guard_ban_via_rpc()';
  IF NOT COALESCE((SELECT NOT p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig @> ARRAY['search_path=""'] AND p.prorettype = 'trigger'::regtype
                     FROM pg_proc p WHERE p.oid = to_regprocedure(f)), false) THEN
    RAISE EXCEPTION '% is not SECURITY INVOKER / owner postgres / search_path empty / trigger (a DEFINER trigger function never fires the rule)', f;
  END IF;
  IF has_function_privilege('anon', to_regprocedure(f), 'EXECUTE') OR has_function_privilege('authenticated', to_regprocedure(f), 'EXECUTE')
     OR has_function_privilege('service_role', to_regprocedure(f), 'EXECUTE')
     OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = to_regprocedure(f) AND a.grantee <> p.proowner) THEN
    RAISE EXCEPTION '% is callable by a client role', f;
  END IF;
  IF NOT has_function_privilege('postgres', to_regprocedure(f), 'EXECUTE') THEN
    RAISE EXCEPTION 'the owner cannot execute its own trigger function (the denials above prove nothing)';
  END IF;
  v_def := pg_get_functiondef(to_regprocedure(f));
  IF position('current_user IN (''authenticated'', ''anon'')' IN v_def) = 0 OR position('RAISE EXCEPTION ''BAN_VIA_RPC''' IN v_def) = 0
     OR position('NEW.ugc_banned_until IS DISTINCT FROM OLD.ugc_banned_until' IN v_def) = 0 OR position('SECURITY DEFINER' IN v_def) <> 0
     OR position('session_user' IN v_def) <> 0 THEN
    RAISE EXCEPTION 'guard_ban_via_rpc lost a code shape';
  END IF;

  -- the trigger: exactly one, enabled, BEFORE UPDATE OF ugc_banned_until, FOR EACH ROW, on public.profiles
  IF (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass AND tgname = 'guard_ban_via_rpc' AND NOT tgisinternal
        AND tgenabled = 'O' AND (tgtype & 1) <> 0 AND (tgtype & 2) <> 0 AND (tgtype & 16) <> 0 AND (tgtype & 4) = 0 AND (tgtype & 8) = 0
        AND pg_get_triggerdef(oid) LIKE '%BEFORE UPDATE OF ugc_banned_until ON public.profiles FOR EACH ROW EXECUTE FUNCTION private.guard_ban_via_rpc()%') <> 1 THEN
    RAISE EXCEPTION 'guard_ban_via_rpc is missing or the wrong shape';
  END IF;
  -- the two older guards stay exactly as they were
  IF (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass AND tgname = 'guard_provider_profile' AND NOT tgisinternal AND tgenabled <> 'D'
        AND pg_get_triggerdef(oid) LIKE '%BEFORE UPDATE OF role, ugc_banned_until ON public.profiles FOR EACH ROW EXECUTE FUNCTION private.guard_provider_profile()%') <> 1 THEN
    RAISE EXCEPTION 'guard_provider_profile changed (it must stay as 20261270 left it)';
  END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass AND tgname = 'guard_profile_ban' AND NOT tgisinternal AND tgenabled <> 'D') <> 1 THEN
    RAISE EXCEPTION 'guard_profile_ban is missing or disabled (it must stay as it was)';
  END IF;
  SELECT count(*), string_agg(tgname, ' > ' ORDER BY tgname) INTO v_n, v_names
    FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass AND NOT tgisinternal AND (tgtype & 2) = 2 AND (tgtype & 16) = 16;
  RAISE NOTICE 'profiles BEFORE UPDATE triggers: % before, % after; order: %', v_before, v_n, v_names;
  IF v_n <> v_before + 1 THEN RAISE EXCEPTION 'profiles gained % BEFORE UPDATE triggers, expected exactly 1', v_n - v_before; END IF;
  IF NOT (SELECT bool_and('guard_ban_via_rpc' < t.tgname) FROM pg_trigger t
           WHERE t.tgrelid = 'public.profiles'::regclass AND NOT t.tgisinternal AND (t.tgtype & 2) = 2 AND (t.tgtype & 16) = 16
             AND t.tgname IN ('guard_provider_profile', 'guard_profile_ban')) THEN
    RAISE EXCEPTION 'guard_ban_via_rpc does not sort before guard_provider_profile / guard_profile_ban';
  END IF;
  -- 20261278 stays true: when guard_admin_role_change exists (20261278 applied) it still sorts before the two older guards. Not required to exist:
  -- this file does not depend on 20261278; the name guard_ban_via_rpc sorts after it, so adding this trigger cannot change that order.
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass AND tgname = 'guard_admin_role_change' AND NOT tgisinternal) THEN
    IF NOT COALESCE((SELECT bool_and('guard_admin_role_change' < t.tgname) FROM pg_trigger t
             WHERE t.tgrelid = 'public.profiles'::regclass AND NOT t.tgisinternal AND (t.tgtype & 2) = 2 AND (t.tgtype & 16) = 16
               AND t.tgname IN ('guard_provider_profile', 'guard_profile_ban', 'guard_ban_via_rpc')), false) THEN
      RAISE EXCEPTION 'guard_admin_role_change (20261278) no longer sorts before guard_provider_profile / guard_profile_ban / guard_ban_via_rpc';
    END IF;
    RAISE NOTICE 'guard_admin_role_change is present and still sorts first among the ban-related guards';
  ELSE
    RAISE NOTICE 'guard_admin_role_change is not present (20261278 not applied yet); nothing to keep true';
  END IF;
  RAISE NOTICE 'assertions true: INVOKER guard owned by postgres with no client EXECUTE, trigger shape and order, the two older guards unchanged';
END $$;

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
VALUES ('20261284_ban_field_lock.sql', '0208c85611575a7349c0ea6cac3a114f261978a494945808e851268f028f251d')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

-- ─── Verification after applying (read-only, run alone) ─────────────────────
--   verify_schema QUERY 1: the two 20261284_ban_field_lock rows read OK (the guard and its order; the writer set).
--
-- ─── Rollback ───────────────────────────────────────────────────────────────
--   DROP TRIGGER guard_ban_via_rpc ON public.profiles; DROP FUNCTION private.guard_ban_via_rpc();
--   remove the verify_schema rows and delete the schema_migrations_applied row.
--   Not wanted: it re-opens the direct admin ban write described at the top.
