-- ═══════════════════════════════════════════════════════════════════════════
-- 20261280 — No API session deletes a profile row any more: "admin delete all" dropped, DELETE revoked
-- ═══════════════════════════════════════════════════════════════════════════
--
-- THE HOLE THIS CLOSES
--   20261279 stopped an API admin deleting a role = 'admin' row. It documented one path left open: an admin demotes another admin
--   with admin_set_user_role (to customer), then deletes the now-customer row through the policy "admin delete all" ON public.profiles
--   FOR DELETE TO public USING (is_admin()). The AFTER DELETE trigger admin_audit_forget_user then scrubs the ex-admin's trail
--   out of the admin audit log, so one admin could erase a colleague and what the colleague did.
--
-- WHAT THIS FILE DOES (Berke's decisions, binding)
--   1. DROP POLICY "admin delete all" ON public.profiles.
--   2. REVOKE DELETE ON public.profiles FROM anon, authenticated (table level). service_role keeps its DELETE grant. No other
--      privilege on profiles is touched. The RESTRICTIVE policy no_anon_delete_profiles stays as it is.
--   3. The 20261279 trigger guard_admin_profile_delete and its function stay UNCHANGED, as a second lock: with the privilege and
--      the policy gone it cannot be reached by an API session, but it is the net if either is ever put back.
--
-- WHO CAN DELETE A PROFILE ROW AFTER THIS FILE
--   - postgres directly (SQL runner, migrations, dashboard SQL) and service_role (service-key jobs): as before.
--   - A user, customer or admin, through delete_own_account() (SECURITY DEFINER, owner postgres): it deletes the caller's own profile
--     and then the auth.users row as its owner. Unchanged.
--   - Deleting an auth.users row (Supabase Auth admin API, the dashboard, delete_own_account): the profile goes with it through
--     profiles_id_fkey ON DELETE CASCADE. Unchanged.
--   - NOBODY through the API: an authenticated session (customer, provider, guest, admin) or anon gets "permission denied for table
--     profiles" (SQLSTATE 42501) on any DELETE from public.profiles. An admin can no longer delete a customer's profile row from the
--     app either; the app, the edge functions and the SQL functions do not do that (checked: the only function that deletes a profile
--     is delete_own_account, a DEFINER one; the preflight refuses if it finds an INVOKER one).
--   - Reads and writes of profiles other than DELETE: not touched.
--
-- WHAT THE PREFLIGHT REFUSES ON (nothing applied)
--   The 20261279 trigger / function missing; the live DELETE / ALL policy set on profiles not exactly
--   "admin delete all [PERMISSIVE DELETE TO public]; no_anon_delete_profiles [RESTRICTIVE DELETE TO authenticated]" (so a second
--   apply refuses); service_role without DELETE (its positive control would mean nothing); delete_own_account or
--   admin_set_user_role missing / not a postgres-owned DEFINER; an INVOKER function in public / private whose body deletes from profiles.
--   Before asserting it prints the policy set, the DELETE privilege per role (has_table_privilege, which resolves PUBLIC and inherited
--   grants), the role names holding DELETE in relacl, the triggers on profiles and the non-internal triggers on auth.users (names and enabled flag).
--
-- SELF-TEST (inside the transaction, after the DROP and REVOKE; the sentinel raise rolls EVERYTHING it does back)
--   It fabricates its own accounts in auth.users (no real row is read or written; the ids are random, never printed): three admins,
--   three customers and a guest, each with a profile. Every step runs in its own sub-transaction that is rolled back on its own.
--   Controls (must succeed): postgres deletes a customer profile; service_role deletes a customer and an admin profile; postgres with
--   an admin JWT deletes an admin profile; deleting an auth.users row cascades to the profile; delete_own_account() as a customer and
--   as an admin.
--   Refusals (must fail with 42501 "permission denied for table profiles", and the row must still exist, checked after the refusal): an admin deletes a customer,
--   another admin, their own row, and a bulk delete of all admins; a customer deletes their own row; a guest deletes their own row;
--   anon deletes a row.
--   Backup (in a step that also re-creates a permissive delete policy and re-grants DELETE, then rolls back): with the front doors
--   open again, the 20261279 trigger still refuses an admin row (ADMIN_PROFILE_DELETE), and the same setup still lets an admin delete
--   a customer row (so the refusal is the trigger, not something else).
--   Policy gone (a step that re-grants DELETE only): an admin's delete then removes 0 rows, because no permissive delete policy is left.
--   Demote-then-delete: admin A demotes admin B with admin_set_user_role (must succeed), A's DELETE of B's profile must fail with 42501,
--   B's row must still exist, and B's audit rows must still exist.
--   The output carries step numbers, labels, true/false and codes only. Policy, trigger and role names are schema facts.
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
  v_names text;
  v_pol   text;
  v_exp   constant text := 'admin delete all [PERMISSIVE DELETE TO public]; no_anon_delete_profiles [RESTRICTIVE DELETE TO authenticated]';
BEGIN
  IF to_regclass('public.profiles') IS NULL OR to_regclass('auth.users') IS NULL OR to_regclass('private.admin_audit') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: a table this file needs is missing. Nothing applied.';
  END IF;
  IF NOT COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'public.profiles'::regclass), false) THEN
    RAISE EXCEPTION 'REFUSING: row level security is off on public.profiles. Nothing applied.';
  END IF;

  -- the DELETE / ALL policy set (permissive and restrictive)
  SELECT count(*), COALESCE(string_agg(policyname || ' [' || permissive || ' ' || cmd || ' TO ' || array_to_string(roles, ',') || ']', '; ' ORDER BY policyname), 'none')
    INTO v_n, v_pol
    FROM pg_policies WHERE schemaname = 'public' AND tablename = 'profiles' AND cmd IN ('DELETE', 'ALL');
  RAISE NOTICE 'profiles DELETE / ALL policies (% found): %', v_n, v_pol;

  -- DELETE privilege per role, and who holds it in relacl (grantee 0 = PUBLIC)
  RAISE NOTICE 'DELETE privilege on public.profiles (has_table_privilege): authenticated %, anon %, service_role %',
    has_table_privilege('authenticated', 'public.profiles', 'DELETE'), has_table_privilege('anon', 'public.profiles', 'DELETE'),
    has_table_privilege('service_role', 'public.profiles', 'DELETE');
  SELECT COALESCE(string_agg(DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END, ', ' ORDER BY CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END), 'none')
    INTO v_names
    FROM pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
   WHERE c.oid = 'public.profiles'::regclass AND a.privilege_type = 'DELETE';
  RAISE NOTICE 'roles holding DELETE on public.profiles in relacl: %', v_names;

  -- non-internal triggers on auth.users (name, enabled flag only)
  SELECT count(*), COALESCE(string_agg(tgname || ' [enabled=' || tgenabled::text || ']', '; ' ORDER BY tgname), 'none')
    INTO v_n, v_names
    FROM pg_trigger WHERE tgrelid = 'auth.users'::regclass AND NOT tgisinternal;
  RAISE NOTICE 'non-internal triggers on auth.users (% found): %', v_n, v_names;

  -- triggers on profiles (name, timing, event, enabled)
  SELECT count(*), COALESCE(string_agg(tgname || ' [' || CASE WHEN (tgtype & 2) = 2 THEN 'BEFORE' ELSE 'AFTER' END
                                        || CASE WHEN (tgtype & 8) = 8 THEN ' DELETE' ELSE '' END || ' enabled=' || tgenabled::text || ']', '; ' ORDER BY tgname), 'none')
    INTO v_n, v_names
    FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass AND NOT tgisinternal;
  RAISE NOTICE 'triggers on profiles (% found): %', v_n, v_names;

  IF NOT COALESCE((SELECT count(*) = 1 AND bool_and(t.tgenabled = 'O' AND (t.tgtype & 1) <> 0 AND (t.tgtype & 2) <> 0 AND (t.tgtype & 8) <> 0 AND (t.tgtype & 4) = 0 AND (t.tgtype & 16) = 0
                     AND pg_get_triggerdef(t.oid) LIKE '%BEFORE DELETE ON public.profiles FOR EACH ROW EXECUTE FUNCTION private.guard_admin_profile_delete()%')
                     FROM pg_trigger t WHERE t.tgrelid = 'public.profiles'::regclass AND t.tgname = 'guard_admin_profile_delete' AND NOT t.tgisinternal), false)
     OR to_regprocedure('private.guard_admin_profile_delete()') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: the 20261279 trigger guard_admin_profile_delete (or its function) is missing or the wrong shape. Nothing applied.';
  END IF;

  IF v_pol IS DISTINCT FROM v_exp THEN
    RAISE EXCEPTION 'REFUSING: the DELETE / ALL policies on profiles are not exactly the two the repo records. Expected: %. Nothing applied.', v_exp;
  END IF;
  PERFORM set_config('adg2.policies', v_pol, true);

  IF NOT has_table_privilege('service_role', 'public.profiles', 'DELETE') THEN
    RAISE EXCEPTION 'REFUSING: service_role has no DELETE on profiles, so the positive controls would prove nothing. Nothing applied.';
  END IF;
  IF NOT COALESCE((SELECT p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' FROM pg_proc p WHERE p.oid = to_regprocedure('public.delete_own_account()')), false)
     OR NOT COALESCE((SELECT p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' FROM pg_proc p WHERE p.oid = to_regprocedure('public.admin_set_user_role(uuid,text)')), false) THEN
    RAISE EXCEPTION 'REFUSING: delete_own_account() or admin_set_user_role(uuid,text) is missing or not a postgres-owned SECURITY DEFINER function. Nothing applied.';
  END IF;
  RAISE NOTICE 'delete_own_account(), admin_set_user_role(uuid,text): SECURITY DEFINER, owner postgres';

  -- no INVOKER function may DELETE FROM profiles: it would lose its delete with the revoke
  SELECT count(*), COALESCE(string_agg(n.nspname || '.' || p.proname, ', ' ORDER BY n.nspname || '.' || p.proname), 'none') INTO v_n, v_names
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname IN ('public', 'private') AND p.prokind = 'f' AND NOT p.prosecdef
     AND p.prosrc ~* '\mdelete\s+from\s+(only\s+)?(public\.)?"?profiles"?(\s|;|$)';
  RAISE NOTICE 'SECURITY INVOKER functions whose body deletes from profiles (% found): %', v_n, v_names;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'REFUSING: an INVOKER function deletes from profiles and would lose that right. Nothing applied.';
  END IF;
  RAISE NOTICE 'preflight clean';
END $$;

-- ─── The change ─────────────────────────────────────────────────────────────
DROP POLICY "admin delete all" ON public.profiles;
REVOKE DELETE ON public.profiles FROM anon, authenticated;

-- ─── Self-test (inside the transaction; the sentinel raise rolls every change back) ──────
DO $$
DECLARE
  uA uuid := gen_random_uuid(); uB uuid := gen_random_uuid(); uF uuid := gen_random_uuid();
  uC uuid := gen_random_uuid(); uD uuid := gen_random_uuid(); uE uuid := gen_random_uuid();
  uG uuid := gen_random_uuid();
  v_all    uuid[];
  cl_a text; cl_b text; cl_c text; cl_e text; cl_f text; cl_g text;
  v_claims0 text := current_setting('request.jwt.claims', true);
  v_post_ok boolean;
  r        record;
  v_msg    text;
  v_state  text;
  v_stage  int;
  v_rows   int;
  v_tok    text;
  v_exists text := 'SELECT 1 / CASE WHEN EXISTS (SELECT 1 FROM public.profiles WHERE id = %L AND role = %L) THEN 1 ELSE 0 END';
  v_gone   text := 'SELECT 1 / CASE WHEN NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = %L) THEN 1 ELSE 0 END';
  v_gone2  text := 'SELECT 1 / CASE WHEN NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = %L) AND NOT EXISTS (SELECT 1 FROM auth.users WHERE id = %L) THEN 1 ELSE 0 END';
  v_changed boolean; v_b_role text; v_refused boolean; v_still boolean; v_audit_n int;
BEGIN
  v_all := ARRAY[uA, uB, uF, uC, uD, uE, uG];
  cl_a := json_build_object('sub', uA, 'role', 'authenticated')::text;
  cl_b := json_build_object('sub', uB, 'role', 'authenticated')::text;
  cl_c := json_build_object('sub', uC, 'role', 'authenticated')::text;
  cl_e := json_build_object('sub', uE, 'role', 'authenticated')::text;
  cl_f := json_build_object('sub', uF, 'role', 'authenticated')::text;
  cl_g := json_build_object('sub', uG, 'role', 'authenticated', 'is_anonymous', true)::text;

  BEGIN
    PERFORM set_config('request.jwt.claims', '', true);
    EXECUTE 'SET LOCAL ROLE postgres';
    -- fabricated accounts: auth.users rows, profiles (created by the signup trigger where it exists, inserted otherwise), roles by postgres
    INSERT INTO auth.users (id, email, is_anonymous)
      SELECT x, CASE WHEN x = uG THEN NULL ELSE 'selftest-' || x::text || '@example.invalid' END, x = uG FROM unnest(v_all) x;
    INSERT INTO public.profiles (id, role) SELECT x, 'customer' FROM unnest(v_all) x ON CONFLICT (id) DO NOTHING;
    UPDATE public.profiles SET role = 'admin' WHERE id IN (uA, uB, uF);
    IF (SELECT count(*) FROM public.profiles WHERE id = ANY (v_all)) <> 7
       OR (SELECT count(*) FROM public.profiles WHERE id IN (uA, uB, uF) AND role = 'admin') <> 3
       OR (SELECT count(*) FROM public.profiles WHERE id IN (uC, uD, uE, uG) AND role = 'customer') <> 4 THEN
      RAISE EXCEPTION 'ADMDEL2_SELFTEST: the fabricated fixture did not land';
    END IF;

    FOR r IN
      SELECT * FROM (VALUES
        -- A. controls: the legitimate paths still work
        (10, 'CONTROL: postgres deletes a customer profile row', '', 'postgres', NULL::text,
             format('DELETE FROM public.profiles WHERE id = %L', uC), 'ROWS:1', format(v_gone, uC)),
        (11, 'CONTROL: service_role deletes a customer profile row', '', 'service_role', NULL,
             format('DELETE FROM public.profiles WHERE id = %L', uD), 'ROWS:1', format(v_gone, uD)),
        (12, 'CONTROL: service_role deletes an admin profile row', '', 'service_role', NULL,
             format('DELETE FROM public.profiles WHERE id = %L', uB), 'ROWS:1', format(v_gone, uB)),
        (13, 'CONTROL: postgres with an admin JWT deletes an admin profile row (current_user decides, not the claims)', cl_a, 'postgres', NULL,
             format('DELETE FROM public.profiles WHERE id = %L', uB), 'ROWS:1', format(v_gone, uB)),
        (14, 'CONTROL: deleting an auth.users row takes its profile with it (cascade)', '', 'postgres', NULL,
             format('DELETE FROM auth.users WHERE id = %L', uC), 'ROWS:1', format(v_gone2, uC, uC)),
        (15, 'CONTROL: a customer calls delete_own_account(): profile and auth.users row gone', cl_e, 'authenticated', NULL,
             'SELECT public.delete_own_account()', 'ROWS:1', format(v_gone2, uE, uE)),
        (16, 'CONTROL: an admin calls delete_own_account(): profile and auth.users row gone', cl_f, 'authenticated', NULL,
             'SELECT public.delete_own_account()', 'ROWS:1', format(v_gone2, uF, uF)),
        -- B. refusals: permission denied for table profiles, the row still there
        (20, 'REFUSED: an authenticated admin deletes a customer profile row', cl_a, 'authenticated', NULL,
             format('DELETE FROM public.profiles WHERE id = %L', uC), 'PERM', format(v_exists, uC, 'customer')),
        (21, 'REFUSED: an authenticated admin deletes another admin''s row', cl_a, 'authenticated', NULL,
             format('DELETE FROM public.profiles WHERE id = %L', uB), 'PERM', format(v_exists, uB, 'admin')),
        (22, 'REFUSED: an authenticated admin deletes their OWN row', cl_a, 'authenticated', NULL,
             format('DELETE FROM public.profiles WHERE id = %L', uA), 'PERM', format(v_exists, uA, 'admin')),
        (23, 'REFUSED: a bulk delete of every admin row by an admin', cl_a, 'authenticated', NULL,
             'DELETE FROM public.profiles WHERE role = ''admin''', 'PERM', format(v_exists, uB, 'admin')),
        (24, 'REFUSED: a customer deletes their own row directly', cl_c, 'authenticated', NULL,
             format('DELETE FROM public.profiles WHERE id = %L', uC), 'PERM', format(v_exists, uC, 'customer')),
        (25, 'REFUSED: a guest (is_anonymous JWT) deletes their own row', cl_g, 'authenticated', NULL,
             format('DELETE FROM public.profiles WHERE id = %L', uG), 'PERM', format(v_exists, uG, 'customer')),
        (26, 'REFUSED: the anon role deletes a row', '', 'anon', NULL,
             format('DELETE FROM public.profiles WHERE id = %L', uC), 'PERM', format(v_exists, uC, 'customer')),
        -- C. backup: front doors re-opened in the step (grant + a permissive policy, rolled back with it): the 20261279 trigger still bites
        (40, 'BACKUP: with DELETE and a permissive policy put back, the 20261279 trigger still refuses an admin row (ADMIN_PROFILE_DELETE)', cl_a, 'authenticated',
             'GRANT DELETE ON public.profiles TO authenticated; CREATE POLICY adm_selftest_delete ON public.profiles FOR DELETE TO public USING (public.is_admin())',
             format('DELETE FROM public.profiles WHERE id = %L', uB), 'ADMIN_PROFILE_DELETE/P0001', format(v_exists, uB, 'admin')),
        (41, 'BACKUP CONTROL: the same re-opened setup lets an admin delete a customer row (so step 40 is the trigger, nothing else)', cl_a, 'authenticated',
             'GRANT DELETE ON public.profiles TO authenticated; CREATE POLICY adm_selftest_delete ON public.profiles FOR DELETE TO public USING (public.is_admin())',
             format('DELETE FROM public.profiles WHERE id = %L', uC), 'ROWS:1', format(v_gone, uC)),
        (42, 'POLICY GONE: with only the DELETE privilege put back (no policy re-created), an admin deletes 0 rows: no permissive delete policy is left', cl_a, 'authenticated',
             'GRANT DELETE ON public.profiles TO authenticated',
             format('DELETE FROM public.profiles WHERE id = %L', uC), 'ROWS:0', format(v_exists, uC, 'customer'))
      ) s(n, label, claims, dbrole, pre, stmt, want, post)
      ORDER BY s.n
    LOOP
      v_stage := 0; v_msg := NULL; v_state := NULL; v_rows := NULL; v_post_ok := NULL;
      BEGIN
        PERFORM set_config('request.jwt.claims', '', true);
        EXECUTE 'SET LOCAL ROLE postgres';
        IF r.pre IS NOT NULL THEN EXECUTE r.pre; END IF;
        PERFORM set_config('request.jwt.claims', r.claims, true);
        EXECUTE 'SET LOCAL ROLE ' || quote_ident(r.dbrole);
        v_stage := 1;
        EXECUTE r.stmt;
        GET DIAGNOSTICS v_rows = ROW_COUNT;
        v_stage := 2;
        EXECUTE 'SET LOCAL ROLE postgres';
        PERFORM set_config('request.jwt.claims', '', true);
        IF r.post IS NOT NULL THEN EXECUTE r.post; END IF;
        v_stage := 3;
        RAISE EXCEPTION 'ADMDEL2_STEP_UNDO';
      EXCEPTION WHEN OTHERS THEN
        v_msg := SQLERRM; v_state := SQLSTATE;
        IF v_stage = 1 AND r.post IS NOT NULL THEN
          v_post_ok := false;
          BEGIN
            EXECUTE 'SET LOCAL ROLE postgres';
            PERFORM set_config('request.jwt.claims', '', true);
            EXECUTE r.post;
            v_post_ok := true;
          EXCEPTION WHEN OTHERS THEN
            v_post_ok := false;
          END;
        END IF;
      END;
      EXECUTE 'SET LOCAL ROLE postgres';
      PERFORM set_config('request.jwt.claims', '', true);
      v_tok := CASE
        WHEN v_stage = 3 THEN 'ROWS:' || COALESCE(v_rows::text, '?')
        WHEN v_stage = 1 AND v_post_ok IS NOT DISTINCT FROM false THEN 'POST_CHECK_FAILED'
        WHEN v_stage = 1 AND v_state = '42501' AND v_msg LIKE 'permission denied for table profiles%' THEN 'PERM'
        WHEN v_stage = 1 THEN CASE WHEN v_msg ~ '^[A-Z_]{3,40}$' THEN v_msg || '/' || v_state ELSE '(withheld)/' || v_state END
        ELSE 'POST_CHECK_FAILED'
      END;
      IF v_tok = r.want THEN
        RAISE NOTICE 'ADMDEL2_SELFTEST step %: true [%] %', r.n, v_tok, r.label;
      ELSE
        RAISE EXCEPTION 'ADMDEL2_SELFTEST step % (%): false, got [%], wanted [%]', r.n, r.label, v_tok, r.want;
      END IF;
    END LOOP;

    -- D. demote-then-delete: A demotes admin B (a positive control), then A tries to delete B's profile; B's audit trail must survive
    v_changed := NULL; v_b_role := NULL; v_refused := false; v_still := false; v_audit_n := 0;
    BEGIN
      INSERT INTO private.admin_audit (actor_id, action, target_kind, target_ref) VALUES (uB, 'x_selftest', 'user', uD::text);
      PERFORM set_config('request.jwt.claims', cl_a, true);
      EXECUTE 'SET LOCAL ROLE authenticated';
      v_changed := COALESCE((public.admin_set_user_role(uB, 'customer') ->> 'changed')::boolean, false);
      EXECUTE 'SET LOCAL ROLE postgres';
      PERFORM set_config('request.jwt.claims', '', true);
      SELECT role INTO v_b_role FROM public.profiles WHERE id = uB;
      PERFORM set_config('request.jwt.claims', cl_a, true);
      EXECUTE 'SET LOCAL ROLE authenticated';
      BEGIN
        DELETE FROM public.profiles WHERE id = uB;
      EXCEPTION WHEN OTHERS THEN
        v_refused := (SQLSTATE = '42501' AND SQLERRM LIKE 'permission denied for table profiles%');
      END;
      EXECUTE 'SET LOCAL ROLE postgres';
      PERFORM set_config('request.jwt.claims', '', true);
      v_still := EXISTS (SELECT 1 FROM public.profiles WHERE id = uB AND role = 'customer');
      SELECT count(*) INTO v_audit_n FROM private.admin_audit WHERE actor_id = uB OR (target_kind = 'user' AND target_ref = uB::text);
      RAISE EXCEPTION 'ADMDEL2_STEP_UNDO';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM IS DISTINCT FROM 'ADMDEL2_STEP_UNDO' THEN
        RAISE EXCEPTION 'ADMDEL2_SELFTEST step 50: false, the demote-then-delete step failed with sqlstate %', SQLSTATE;
      END IF;
    END;
    EXECUTE 'SET LOCAL ROLE postgres';
    PERFORM set_config('request.jwt.claims', '', true);
    RAISE NOTICE 'ADMDEL2_SELFTEST step 50: % CONTROL admin_set_user_role demotes the other admin (changed, role is now customer)', (COALESCE(v_changed, false) AND v_b_role IS NOT DISTINCT FROM 'customer')::text;
    RAISE NOTICE 'ADMDEL2_SELFTEST step 51: % the demoted admin''s profile delete by the demoting admin is refused with 42501 permission denied', v_refused::text;
    RAISE NOTICE 'ADMDEL2_SELFTEST step 52: % the demoted admin''s profile row still exists', v_still::text;
    RAISE NOTICE 'ADMDEL2_SELFTEST step 53: % the demoted admin''s audit trail still exists (actor and target rows)', (v_audit_n >= 2)::text;
    IF NOT (COALESCE(v_changed, false) AND v_b_role IS NOT DISTINCT FROM 'customer' AND v_refused AND v_still AND v_audit_n >= 2) THEN
      RAISE EXCEPTION 'ADMDEL2_SELFTEST demote-then-delete: false';
    END IF;

    RAISE EXCEPTION 'ADMDEL2_SELFTEST_ROLLBACK';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM IS DISTINCT FROM 'ADMDEL2_SELFTEST_ROLLBACK' THEN
      IF SQLERRM LIKE 'ADMDEL2_SELFTEST%' THEN RAISE; END IF;
      RAISE EXCEPTION 'ADMDEL2_SELFTEST failed with sqlstate %, message %', SQLSTATE,
        CASE WHEN SQLERRM ~ '^[A-Z_]{3,40}$' THEN SQLERRM ELSE '(withheld)' END;
    END IF;
  END;
  PERFORM set_config('request.jwt.claims', COALESCE(v_claims0, ''), true);
  EXECUTE 'SET LOCAL ROLE postgres';

  -- the sentinel rolled the fabricated accounts, their profiles and the audit rows back: none exists, none of the fabricated accounts has an audit row left
  IF (SELECT count(*) FROM public.profiles WHERE id = ANY (v_all)) <> 0 OR (SELECT count(*) FROM auth.users WHERE id = ANY (v_all)) <> 0
     OR (SELECT count(*) FROM private.admin_audit WHERE actor_id = ANY (v_all) OR (target_kind = 'user' AND target_ref = ANY (v_all::text[]))) <> 0
     OR EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'profiles' AND policyname = 'adm_selftest_delete') THEN
    RAISE EXCEPTION 'the self-test did not roll back';
  END IF;
  RAISE NOTICE 'ADMDEL2_SELFTEST: true, rolled back (no fabricated row, no audit row of a fabricated account, no leftover self-test policy)';
END $$;

-- ─── Assertions: the end state (catalog reads; nothing printed is user data) ───
DO $$
DECLARE
  v_pol text;
  v_hold text;
BEGIN
  SELECT string_agg(policyname || ' [' || permissive || ' ' || cmd || ' TO ' || array_to_string(roles, ',') || ']', '; ' ORDER BY policyname) INTO v_pol
    FROM pg_policies WHERE schemaname = 'public' AND tablename = 'profiles' AND cmd IN ('DELETE', 'ALL');
  RAISE NOTICE 'profiles DELETE / ALL policies after: %', v_pol;
  IF v_pol IS DISTINCT FROM 'no_anon_delete_profiles [RESTRICTIVE DELETE TO authenticated]' THEN
    RAISE EXCEPTION 'the DELETE / ALL policy set on profiles is not exactly no_anon_delete_profiles';
  END IF;
  IF NOT COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'public.profiles'::regclass), false) THEN
    RAISE EXCEPTION 'row level security is off on public.profiles';
  END IF;

  RAISE NOTICE 'DELETE privilege on public.profiles after: authenticated %, anon %, service_role %',
    has_table_privilege('authenticated', 'public.profiles', 'DELETE'), has_table_privilege('anon', 'public.profiles', 'DELETE'),
    has_table_privilege('service_role', 'public.profiles', 'DELETE');
  IF has_table_privilege('anon', 'public.profiles', 'DELETE') OR has_table_privilege('authenticated', 'public.profiles', 'DELETE') THEN
    RAISE EXCEPTION 'anon or authenticated still has DELETE on public.profiles';
  END IF;
  IF NOT has_table_privilege('service_role', 'public.profiles', 'DELETE') THEN
    RAISE EXCEPTION 'service_role lost DELETE on public.profiles';
  END IF;
  SELECT COALESCE(string_agg(DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END, ', ' ORDER BY CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END), 'none')
    INTO v_hold
    FROM pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
   WHERE c.oid = 'public.profiles'::regclass AND a.privilege_type = 'DELETE';
  RAISE NOTICE 'roles holding DELETE on public.profiles in relacl after: %', v_hold;
  IF EXISTS (SELECT 1 FROM pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a WHERE c.oid = 'public.profiles'::regclass AND a.privilege_type = 'DELETE' AND a.grantee = 0) THEN
    RAISE EXCEPTION 'PUBLIC holds DELETE on public.profiles';
  END IF;

  IF NOT COALESCE((SELECT count(*) = 1 AND bool_and(t.tgenabled = 'O' AND pg_get_triggerdef(t.oid) LIKE '%BEFORE DELETE ON public.profiles FOR EACH ROW EXECUTE FUNCTION private.guard_admin_profile_delete()%')
                     FROM pg_trigger t WHERE t.tgrelid = 'public.profiles'::regclass AND t.tgname = 'guard_admin_profile_delete' AND NOT t.tgisinternal), false) THEN
    RAISE EXCEPTION 'the 20261279 trigger guard_admin_profile_delete is missing or changed';
  END IF;
  RAISE NOTICE 'assertions true: single DELETE policy, no DELETE for anon / authenticated / PUBLIC, service_role keeps it, 20261279 trigger unchanged';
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
VALUES ('20261280_remove_admin_delete_all.sql', '613c591188ccbce1300d7b7bca44e9e3bae7e724fd4ebb6fa1a2bf20e20a9902')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

-- ─── Verification after applying (read-only, run alone) ─────────────────────
--   verify_schema QUERY 1: the 20261280_remove_admin_delete_all rows read OK.
--
-- ─── Rollback ───────────────────────────────────────────────────────────────
--   CREATE POLICY "admin delete all" ON public.profiles FOR DELETE TO public USING (is_admin());
--   GRANT DELETE ON public.profiles TO anon, authenticated;
--   (the repo's capture_5 policy text; only with Berke's decision: it reopens the demote-then-delete path)
--   remove the verify_schema rows and delete the schema_migrations_applied row.
