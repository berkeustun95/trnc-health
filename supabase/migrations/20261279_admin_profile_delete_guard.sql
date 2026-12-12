-- ═══════════════════════════════════════════════════════════════════════════
-- 20261279 — An admin's profile row cannot be deleted through the app API
-- ═══════════════════════════════════════════════════════════════════════════
--
-- THE HOLE
--   20260718_capture_5_rls_policies.sql made the policy "admin delete all" ON public.profiles FOR DELETE TO public USING (is_admin()).
--   So any admin could delete ANY profile row through the API, another admin's included, and deleting an admin's profile fires
--   admin_audit_forget_user (AFTER DELETE, 20261270), which scrubs that admin out of the admin audit log: an admin could erase a
--   colleague and the trail of what the colleague did in one call.
--
-- WHAT THIS FILE DOES (Berke's decisions, binding; deliberately narrow)
--   private.guard_admin_profile_delete() + trigger guard_admin_profile_delete on public.profiles (BEFORE DELETE, FOR EACH ROW):
--   when the row being deleted has role 'admin' and the session is an API one (current_user 'authenticated' or 'anon'), the delete
--   is refused LOUDLY: RAISE EXCEPTION 'ADMIN_PROFILE_DELETE' (SQLSTATE P0001) with a plain-English DETAIL and HINT. The refusal also
--   covers an admin deleting their OWN row by a direct API delete. The BEFORE trigger raises before the row goes, so none of the three
--   AFTER DELETE scrubs (dovec_leads_forget_user, admin_audit_forget_user, partner_off_forget_user) runs for a refused delete.
--
-- WHAT KEEPS WORKING
--   - delete_own_account() (SECURITY DEFINER, owner postgres): it deletes the caller's profile and then auth.users as its owner, so
--     current_user is postgres inside it. An admin can still delete their own account the sanctioned way. Unchanged.
--   - service_role (service-key jobs) and the SQL runner / migrations (postgres): not API sessions, they pass.
--   - Deleting an auth.users row (Supabase Auth admin API, the dashboard, delete_own_account): the profile goes with it through
--     profiles_id_fkey ON DELETE CASCADE. Only GoTrue, postgres or a SECURITY DEFINER function can delete an auth.users row, so a
--     cascade never starts from an authenticated or anon session and the guard does not fire on it.
--   - An admin deleting any non-admin profile row by the API ("admin delete all" is NOT dropped or changed here), and every other
--     role's rights on profiles, are exactly as before. No last-admin logic is touched.
--   STILL OPEN, ON PURPOSE: the demote-then-delete path. An admin can demote another admin with admin_set_user_role (to customer) and
--     then delete that row through "admin delete all"; admin_audit_forget_user then scrubs the ex-admin's audit trail. This file does
--     not close it. It stays open until the follow-up migration that removes "admin delete all". Keeping this file narrow is
--     Berke's decision.
--   Why SECURITY INVOKER ON PURPOSE (same reasoning as 20261278): a DEFINER trigger function would run as its owner (postgres),
--   current_user would be postgres and the rule would never fire. Under PostgREST current_user is authenticated / anon; inside a
--   DEFINER function owned by postgres it is postgres. 'anon' is listed beside 'authenticated': strictly stricter, costs nothing.
--
-- TRIGGER NAME AND ORDER
--   Row triggers of one kind fire in alphabetical order by name. There is NO other BEFORE DELETE trigger on profiles today (the
--   preflight derives the count and refuses on any surprise; the three delete triggers that exist are AFTER DELETE). The name
--   guard_admin_profile_delete follows the guard_* family (guard_admin_role_change, guard_provider_profile) and is the one a later
--   BEFORE DELETE trigger would have to sort after, so a refusal comes before any side effect such a trigger might add; the
--   assertion block pins that this trigger sorts FIRST among the BEFORE DELETE triggers and prints the order.
--
-- WHO CAN READ / WRITE WHAT AFTER THIS FILE
--   profiles DELETE, API sessions: a customer, provider or guest still deletes nothing (no permissive policy lets them; guests are
--   also cut by the restrictive no_anon_delete_profiles). An admin with a real session deletes non-admin rows as before and
--   gets ADMIN_PROFILE_DELETE for any admin row, their own included. anon deletes nothing.
--   private.guard_admin_profile_delete(): no EXECUTE for any client role (a trigger function needs none at fire time).
--   No policy, grant, table or column changes. The set of DELETE / ALL policies on profiles is asserted before and after, unchanged.
--
-- Public logs: no ids, e-mails, names or counts of users are printed (trigger and policy names are schema facts). The self-test
-- borrows real rows inside a sub-transaction that always rolls back (each step is rolled back on its own as well); nothing it
-- changes survives.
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
  v_owner text;
  v_pol   text;
  v_exp   constant text := 'admin delete all [PERMISSIVE DELETE TO public]; no_anon_delete_profiles [RESTRICTIVE DELETE TO authenticated]';
BEGIN
  IF to_regclass('public.profiles') IS NULL OR to_regclass('auth.users') IS NULL OR to_regnamespace('private') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: a table or schema this file needs is missing. Nothing applied.';
  END IF;
  IF NOT COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'public.profiles'::regclass), false) THEN
    RAISE EXCEPTION 'REFUSING: row level security is off on public.profiles. Nothing applied.';
  END IF;
  SELECT pg_get_userbyid(c.relowner) INTO v_owner FROM pg_class c WHERE c.oid = 'public.profiles'::regclass;
  RAISE NOTICE 'profiles owner (the role a profiles_id_fkey cascade runs as): %', v_owner;
  IF v_owner IN ('authenticated', 'anon', 'service_role') THEN
    RAISE EXCEPTION 'REFUSING: profiles is owned by a client role, so a cascade delete would look like an API session. Nothing applied.';
  END IF;

  -- the DELETE / ALL policy set, from pg_policies (permissive and restrictive), against what the repo says (capture_5:482-487)
  SELECT count(*), COALESCE(string_agg(policyname || ' [' || permissive || ' ' || cmd || ' TO ' || array_to_string(roles, ',') || ']', '; ' ORDER BY policyname), 'none')
    INTO v_n, v_pol
    FROM pg_policies WHERE schemaname = 'public' AND tablename = 'profiles' AND cmd IN ('DELETE', 'ALL');
  RAISE NOTICE 'profiles DELETE / ALL policies (% found): %', v_n, v_pol;
  IF v_n <> 2 OR v_pol IS DISTINCT FROM v_exp THEN
    RAISE EXCEPTION 'REFUSING: the DELETE / ALL policies on profiles are not the two the repo records. Expected: %. Nothing applied.', v_exp;
  END IF;
  PERFORM set_config('adg.policies', v_pol, true);

  -- BEFORE DELETE triggers (any level, non-internal): the repo has none
  SELECT count(*), COALESCE(string_agg(tgname, ' > ' ORDER BY tgname), 'none') INTO v_n, v_names
    FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass AND NOT tgisinternal AND (tgtype & 2) = 2 AND (tgtype & 8) = 8;
  RAISE NOTICE 'profiles BEFORE DELETE triggers (% found): %', v_n, v_names;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'REFUSING: profiles already has a BEFORE DELETE trigger the repo does not record. Nothing applied.';
  END IF;
  PERFORM set_config('adg.trg_before', v_n::text, true);
  SELECT count(*), COALESCE(string_agg(tgname, ', ' ORDER BY tgname), 'none') INTO v_n, v_names
    FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass AND NOT tgisinternal AND (tgtype & 2) = 0 AND (tgtype & 8) = 8;
  RAISE NOTICE 'profiles AFTER DELETE triggers (information only, % found): %', v_n, v_names;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass AND tgname = 'admin_audit_forget_user' AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'REFUSING: admin_audit_forget_user (20261270) is missing, this guard protects what it scrubs. Nothing applied.';
  END IF;

  RAISE NOTICE 'DELETE privilege on public.profiles: authenticated %, anon %, service_role %',
    has_table_privilege('authenticated', 'public.profiles', 'DELETE'), has_table_privilege('anon', 'public.profiles', 'DELETE'),
    has_table_privilege('service_role', 'public.profiles', 'DELETE');

  -- delete_own_account must stay the DEFINER path that runs as its owner
  IF NOT COALESCE((SELECT p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' FROM pg_proc p WHERE p.oid = to_regprocedure('public.delete_own_account()')), false) THEN
    RAISE EXCEPTION 'REFUSING: public.delete_own_account() is missing or not a postgres-owned SECURITY DEFINER function. Nothing applied.';
  END IF;
  RAISE NOTICE 'delete_own_account(): SECURITY DEFINER, owner postgres, EXECUTE for authenticated %', has_function_privilege('authenticated', to_regprocedure('public.delete_own_account()'), 'EXECUTE');

  IF to_regprocedure('private.guard_admin_profile_delete()') IS NOT NULL
     OR EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'guard_admin_profile_delete')
     OR EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass AND tgname = 'guard_admin_profile_delete') THEN
    RAISE EXCEPTION 'REFUSING: this file''s objects already exist. Nothing applied.';
  END IF;
  RAISE NOTICE 'preflight clean: this file''s objects do not exist yet';
END $$;

-- ─── The guard ──────────────────────────────────────────────────────────────
-- SECURITY INVOKER (explicit): current_user is the role the statement runs as. authenticated / anon = an API session; postgres =
-- the SQL runner, a migration, a DEFINER function owned by postgres (delete_own_account) or a FK cascade (runs as the table owner);
-- service_role = a service-key job. search_path is empty and the body names no relation.
CREATE FUNCTION private.guard_admin_profile_delete()
  RETURNS trigger
  LANGUAGE plpgsql
  SECURITY INVOKER
  SET search_path = ''
AS $fn$
BEGIN
  IF OLD.role IS NOT DISTINCT FROM 'admin' AND current_user IN ('authenticated', 'anon') THEN
    RAISE EXCEPTION 'ADMIN_PROFILE_DELETE' USING ERRCODE = 'P0001',
      DETAIL = 'An admin profile cannot be deleted through the app API.',
      HINT = 'An admin removes their own account with delete_own_account(); admin rows are not deleted through the API.';
  END IF;
  RETURN OLD;
END
$fn$;
ALTER FUNCTION private.guard_admin_profile_delete() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.guard_admin_profile_delete() FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION private.guard_admin_profile_delete() IS
  'Trigger function, SECURITY INVOKER on purpose (a DEFINER one would make current_user the owner and never fire): refuses a DELETE of a profile whose role is admin by an API session (current_user authenticated or anon) with ADMIN_PROFILE_DELETE. delete_own_account (DEFINER, postgres), service_role, postgres and the auth.users cascade are not API sessions and pass. 20261279.';

CREATE TRIGGER guard_admin_profile_delete BEFORE DELETE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION private.guard_admin_profile_delete();

-- ─── Self-test (inside the transaction; the sentinel raise rolls every change back) ──────
-- Real rows are borrowed: the first admin (actor and target), two customers with nothing that could block a delete (no NO ACTION /
-- RESTRICT foreign key row pointing at them; derived from pg_constraint) and a guest. One customer is promoted to admin by postgres
-- (an allowed system write) to be "another admin". EVERY step below runs in its own sub-transaction and is rolled back on its own,
-- so each step sees the same starting state. Output carries step numbers, labels and codes only.
DO $$
DECLARE
  v_admin  uuid;
  v_t      uuid;
  v_c      uuid;
  v_guest  uuid;
  v_cand   uuid[];
  v_dep    text;
  cl_admin text;
  cl_t     text;
  cl_c     text;
  cl_admin_guest text;
  cl_guest text;
  v_svc    boolean := has_table_privilege('service_role', 'public.profiles', 'DELETE');
  v_own    boolean := has_function_privilege('authenticated', to_regprocedure('public.delete_own_account()'), 'EXECUTE');
  v_claims0 text := current_setting('request.jwt.claims', true);
  r        record;
  v_msg    text;
  v_state  text;
  v_stage  int;
  v_rows   int;
  v_tok    text;
  v_exists text := 'SELECT 1 / CASE WHEN EXISTS (SELECT 1 FROM public.profiles WHERE id = %L AND role = %L) THEN 1 ELSE 0 END';
  v_gone   text := 'SELECT 1 / CASE WHEN NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = %L) THEN 1 ELSE 0 END';
BEGIN
  SELECT p.id INTO v_admin FROM public.profiles p JOIN auth.users u ON u.id = p.id
   WHERE p.role = 'admin' AND NOT u.is_anonymous ORDER BY p.id LIMIT 1;
  SELECT u.id INTO v_guest FROM auth.users u WHERE u.is_anonymous ORDER BY u.id LIMIT 1;
  -- customers that no NO ACTION / RESTRICT foreign key (single column, in public / private) pins to a row: a real delete of them cannot fail for an unrelated reason
  SELECT COALESCE(string_agg(format('NOT EXISTS (SELECT 1 FROM %s x WHERE x.%I::text = p.id::text)', c.conrelid::regclass, a.attname), ' AND '), 'true') INTO v_dep
    FROM pg_constraint c
    JOIN pg_class cl ON cl.oid = c.conrelid
    JOIN pg_namespace ns ON ns.oid = cl.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
   WHERE c.contype = 'f' AND c.confdeltype IN ('a', 'r') AND array_length(c.conkey, 1) = 1
     AND c.confrelid IN ('public.profiles'::regclass, 'auth.users'::regclass) AND ns.nspname IN ('public', 'private');
  EXECUTE format('SELECT COALESCE(array_agg(z.id), ''{}'') FROM (SELECT p.id FROM public.profiles p JOIN auth.users u ON u.id = p.id '
                 || 'WHERE p.role = ''customer'' AND NOT u.is_anonymous AND %s ORDER BY p.id LIMIT 2) z', v_dep) INTO v_cand;
  v_t := v_cand[1];
  v_c := v_cand[2];
  IF v_admin IS NULL OR v_t IS NULL OR v_c IS NULL THEN
    RAISE EXCEPTION 'ADMDEL_SELFTEST: need one admin and two deletable customer profiles to run the controls with';
  END IF;
  IF v_guest IS NULL THEN RAISE NOTICE 'ADMDEL_SELFTEST: no guest account to borrow, the guest step is skipped'; END IF;
  IF NOT v_svc THEN RAISE NOTICE 'ADMDEL_SELFTEST: service_role has no DELETE on profiles, its step is skipped'; END IF;
  IF NOT v_own THEN RAISE NOTICE 'ADMDEL_SELFTEST: authenticated cannot EXECUTE delete_own_account, its step is skipped'; END IF;

  cl_admin       := json_build_object('sub', v_admin, 'role', 'authenticated')::text;
  cl_t           := json_build_object('sub', v_t, 'role', 'authenticated')::text;
  cl_c           := json_build_object('sub', v_c, 'role', 'authenticated')::text;
  cl_admin_guest := json_build_object('sub', v_admin, 'role', 'authenticated', 'is_anonymous', true)::text;
  cl_guest       := json_build_object('sub', COALESCE(v_guest, gen_random_uuid()), 'role', 'authenticated', 'is_anonymous', true)::text;

  BEGIN
    PERFORM set_config('request.jwt.claims', '', true);
    EXECUTE 'SET LOCAL ROLE postgres';
    -- fixture: a second admin (system write by postgres, the path guard_admin_role_change allows)
    UPDATE public.profiles SET role = 'admin' WHERE id = v_t;
    IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_t AND role = 'admin') THEN
      RAISE EXCEPTION 'ADMDEL_SELFTEST: the second admin fixture did not land';
    END IF;

    FOR r IN
      SELECT * FROM (VALUES
        -- A. controls: what must keep working
        (10, 'CONTROL: an authenticated admin deletes a customer profile by the API (exactly 1 row)', cl_admin, 'authenticated',
             format('DELETE FROM public.profiles WHERE id = %L', v_c), 'ROWS:1', format(v_gone, v_c)),
        (11, 'CONTROL: postgres (no JWT) deletes an admin profile row', '', 'postgres',
             format('DELETE FROM public.profiles WHERE id = %L', v_t), 'ROWS:1', format(v_gone, v_t)),
        (12, 'CONTROL: postgres with an admin JWT deletes an admin profile row (current_user decides, not the claims)', cl_admin, 'postgres',
             format('DELETE FROM public.profiles WHERE id = %L', v_t), 'ROWS:1', format(v_gone, v_t)),
        (13, 'CONTROL: service_role deletes an admin profile row', '', 'service_role',
             format('DELETE FROM public.profiles WHERE id = %L', v_t), CASE WHEN v_svc THEN 'ROWS:1' ELSE 'SKIP' END, format(v_gone, v_t)),
        (14, 'CONTROL: deleting the auth.users row of an admin takes the profile with it (cascade)', '', 'postgres',
             format('DELETE FROM auth.users WHERE id = %L', v_t), 'ROWS:1', format(v_gone, v_t)),
        (15, 'CONTROL: an admin calls delete_own_account() and the profile and the auth.users row are gone', cl_t, 'authenticated',
             'SELECT public.delete_own_account()', CASE WHEN v_own THEN 'ROWS:1' ELSE 'SKIP' END,
             format('SELECT 1 / CASE WHEN NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = %L) AND NOT EXISTS (SELECT 1 FROM auth.users WHERE id = %L) THEN 1 ELSE 0 END', v_t, v_t)),
        -- B. refusals: an API session deleting an admin row
        (20, 'REFUSED: an authenticated admin deletes another admin''s row', cl_admin, 'authenticated',
             format('DELETE FROM public.profiles WHERE id = %L', v_t), 'ADMIN_PROFILE_DELETE/P0001', NULL),
        (21, 'REFUSED: an authenticated admin deletes their OWN row', cl_admin, 'authenticated',
             format('DELETE FROM public.profiles WHERE id = %L', v_admin), 'ADMIN_PROFILE_DELETE/P0001', NULL),
        (22, 'REFUSED: the second admin deletes the first admin''s row', cl_t, 'authenticated',
             format('DELETE FROM public.profiles WHERE id = %L', v_admin), 'ADMIN_PROFILE_DELETE/P0001', NULL),
        (23, 'REFUSED: a delete naming no id still stops at the first admin row it reaches (DELETE ... WHERE role = admin)', cl_admin, 'authenticated',
             'DELETE FROM public.profiles WHERE role = ''admin''', 'ADMIN_PROFILE_DELETE/P0001', NULL),
        -- C. rows the policies already hide: 0 rows, the admin row still there (the trigger is never reached)
        (30, 'a customer deletes an admin row: 0 rows, the admin row still exists', cl_c, 'authenticated',
             format('DELETE FROM public.profiles WHERE id = %L', v_admin), 'ROWS:0', format(v_exists, v_admin, 'admin')),
        (31, 'a guest (is_anonymous JWT) deletes an admin row: 0 rows, the admin row still exists',
             cl_guest, 'authenticated', format('DELETE FROM public.profiles WHERE id = %L', v_admin),
             CASE WHEN v_guest IS NULL THEN 'SKIP' ELSE 'ROWS:0' END, format(v_exists, v_admin, 'admin')),
        (32, 'an admin JWT carrying the guest flag (is_anonymous) deletes an admin row: 0 rows (no_anon_delete_profiles), the admin row still exists',
             cl_admin_guest, 'authenticated', format('DELETE FROM public.profiles WHERE id = %L', v_admin), 'ROWS:0', format(v_exists, v_admin, 'admin')),
        (33, 'a signed-in session with no subject deletes an admin row: 0 rows, the admin row still exists', '', 'authenticated',
             format('DELETE FROM public.profiles WHERE id = %L', v_admin), 'ROWS:0', format(v_exists, v_admin, 'admin')),
        (34, 'the anon role deletes an admin row: permission denied or 0 rows, the admin row still exists', '', 'anon',
             format('DELETE FROM public.profiles WHERE id = %L', v_admin), 'PERM|ROWS:0', format(v_exists, v_admin, 'admin'))
      ) s(n, label, claims, dbrole, stmt, want, post)
      WHERE s.want <> 'SKIP'
      ORDER BY s.n
    LOOP
      v_stage := 0; v_msg := NULL; v_state := NULL; v_rows := NULL;
      BEGIN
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
        RAISE EXCEPTION 'ADMDEL_STEP_UNDO';
      EXCEPTION WHEN OTHERS THEN
        v_msg := SQLERRM; v_state := SQLSTATE;
      END;
      EXECUTE 'SET LOCAL ROLE postgres';
      PERFORM set_config('request.jwt.claims', '', true);
      v_tok := CASE
        WHEN v_stage = 3 THEN 'ROWS:' || COALESCE(v_rows::text, '?')
        WHEN v_stage = 1 AND v_state = '42501' THEN 'PERM'
        WHEN v_stage = 1 THEN CASE WHEN v_msg ~ '^[A-Z_]{3,40}$' THEN v_msg || '/' || v_state ELSE '(withheld)/' || v_state END
        ELSE 'POST_CHECK_FAILED'
      END;
      IF v_tok = ANY (string_to_array(r.want, '|')) THEN
        RAISE NOTICE 'ADMDEL_SELFTEST step %: ok [%] %', r.n, v_tok, r.label;
      ELSE
        RAISE EXCEPTION 'ADMDEL_SELFTEST step % (%): got [%], wanted [%]', r.n, r.label, v_tok, r.want;
      END IF;
    END LOOP;

    RAISE EXCEPTION 'ADMDEL_SELFTEST_ROLLBACK';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM IS DISTINCT FROM 'ADMDEL_SELFTEST_ROLLBACK' THEN
      IF SQLERRM LIKE 'ADMDEL_SELFTEST%' THEN RAISE; END IF;
      RAISE EXCEPTION 'ADMDEL_SELFTEST failed with sqlstate %, message %', SQLSTATE,
        CASE WHEN SQLERRM ~ '^[A-Z_]{3,40}$' THEN SQLERRM ELSE '(withheld)' END;
    END IF;
  END;
  PERFORM set_config('request.jwt.claims', COALESCE(v_claims0, ''), true);
  EXECUTE 'SET LOCAL ROLE postgres';

  -- the sub-transactions left nothing behind: the borrowed rows exist, with the roles they had
  IF (SELECT count(*) FROM public.profiles WHERE (id = v_admin AND role = 'admin') OR (id IN (v_t, v_c) AND role = 'customer')) <> 3
     OR (SELECT count(*) FROM auth.users WHERE id IN (v_admin, v_t, v_c)) <> 3 THEN
    RAISE EXCEPTION 'the self-test did not roll back (profiles / auth.users)';
  END IF;
END $$;

-- ─── Assertions: shapes, ACLs, trigger count and order, policy set unchanged (catalog reads; nothing printed is user data) ───
DO $$
DECLARE
  f text := 'private.guard_admin_profile_delete()';
  v_n int;
  v_names text;
  v_def text;
  v_pol text;
  v_before int := current_setting('adg.trg_before')::int;
BEGIN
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
  IF position('current_user IN (''authenticated'', ''anon'')' IN v_def) = 0 OR position('RAISE EXCEPTION ''ADMIN_PROFILE_DELETE''' IN v_def) = 0
     OR position('OLD.role IS NOT DISTINCT FROM ''admin''' IN v_def) = 0 OR position('SECURITY DEFINER' IN v_def) <> 0 THEN
    RAISE EXCEPTION 'guard_admin_profile_delete lost a code shape';
  END IF;

  IF (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass AND tgname = 'guard_admin_profile_delete' AND NOT tgisinternal
        AND tgenabled = 'O' AND (tgtype & 1) <> 0 AND (tgtype & 2) <> 0 AND (tgtype & 8) <> 0 AND (tgtype & 4) = 0 AND (tgtype & 16) = 0
        AND pg_get_triggerdef(oid) LIKE '%BEFORE DELETE ON public.profiles FOR EACH ROW EXECUTE FUNCTION private.guard_admin_profile_delete()%') <> 1 THEN
    RAISE EXCEPTION 'guard_admin_profile_delete is missing or the wrong shape';
  END IF;
  SELECT count(*), string_agg(tgname, ' > ' ORDER BY tgname) INTO v_n, v_names
    FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass AND NOT tgisinternal AND (tgtype & 2) = 2 AND (tgtype & 8) = 8;
  RAISE NOTICE 'profiles BEFORE DELETE triggers: % before, % after; order: %', v_before, v_n, v_names;
  IF v_n <> v_before + 1 THEN RAISE EXCEPTION 'profiles gained % BEFORE DELETE triggers, expected exactly 1', v_n - v_before; END IF;
  IF (SELECT min(tgname) FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass AND NOT tgisinternal AND (tgtype & 2) = 2 AND (tgtype & 8) = 8)
       IS DISTINCT FROM 'guard_admin_profile_delete' THEN
    RAISE EXCEPTION 'guard_admin_profile_delete does not sort first among the BEFORE DELETE triggers';
  END IF;

  SELECT string_agg(policyname || ' [' || permissive || ' ' || cmd || ' TO ' || array_to_string(roles, ',') || ']', '; ' ORDER BY policyname) INTO v_pol
    FROM pg_policies WHERE schemaname = 'public' AND tablename = 'profiles' AND cmd IN ('DELETE', 'ALL');
  RAISE NOTICE 'profiles DELETE / ALL policies after: %', v_pol;
  IF v_pol IS DISTINCT FROM current_setting('adg.policies') THEN
    RAISE EXCEPTION 'the DELETE / ALL policy set on profiles changed (this file must not touch it)';
  END IF;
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
VALUES ('20261279_admin_profile_delete_guard.sql', '9ac4f81a5bec4c69c5522da69979a3bb2fb361423b3b43b85705d6f1c0e31f74')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

-- ─── Verification after applying (read-only, run alone) ─────────────────────
--   verify_schema QUERY 1: the 20261279_admin_profile_delete_guard rows read OK.
--
-- ─── Rollback ───────────────────────────────────────────────────────────────
--   DROP TRIGGER guard_admin_profile_delete ON public.profiles; DROP FUNCTION private.guard_admin_profile_delete();
--   remove the verify_schema rows and delete the schema_migrations_applied row.
