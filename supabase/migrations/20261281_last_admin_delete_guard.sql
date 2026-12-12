-- ═══════════════════════════════════════════════════════════════════════════
-- 20261281 — delete_own_account() refuses the LAST admin
-- ═══════════════════════════════════════════════════════════════════════════
--
-- THE HOLE THIS CLOSES
--   admin_set_user_role (20261270) refuses to demote the last admin, and 20261279 / 20261280 stop an API session deleting an admin's profile
--   row. delete_own_account() (SECURITY DEFINER, owner postgres) is the one path left that removes an admin: it deletes the caller's profile
--   and then the auth.users row, so the only admin could delete their own account and leave the app with no admin at all.
--
-- WHAT THIS FILE DOES (Berke's decisions, binding)
--   1. CREATE OR REPLACE public.delete_own_account() with the 20261004 body plus a guard before any delete: when the caller's profile role
--      is 'admin' and private.admin_would_leave_no_admin(auth.uid()) is true (no OTHER admin exists), it raises
--      LAST_ADMIN (SQLSTATE P0001, HINT 'Make another account admin first.') and deletes nothing.
--   2. The helper is the same one admin_set_user_role uses: it locks every admin row (id order) and then counts, so two admins deleting or
--      demoting each other at the same moment queue. Only an admin's call reaches it; a customer, partner, provider or guest takes exactly
--      the old path with no extra lock. The rare demote / delete deadlock between two admins is accepted (no extra handling).
--   3. Signature, return type, language, SECURITY DEFINER, owner postgres, search_path (public, auth) and the grants are unchanged.
--
-- WHO CAN DO WHAT AFTER THIS FILE
--   Unchanged: every signed-in account can call delete_own_account() on itself (a guest too; the grants are not touched) and it removes the
--   caller's own data and auth.users row. New: an admin whose removal would leave zero admins gets LAST_ADMIN and nothing is deleted.
--   An admin with another admin present deletes as before. Nobody can delete another person's account through this function.
--
-- WHAT THE PREFLIGHT REFUSES ON (nothing applied)
--   The live function not being exactly what 20261004 wrote: prosrc compared for equality with that body (text between the $function$
--   markers, verbatim, written below as the literal of the comparison), prosecdef true, owner postgres, proconfig exactly
--   {"search_path=public, auth"}, return type void, LANGUAGE plpgsql; private.admin_would_leave_no_admin(uuid) missing, not a postgres-owned
--   DEFINER, or without proconfig exactly {"search_path=\"\""} (20261270's SET search_path = ''; printed as rendered), or not looking at admin rows. A second apply refuses because the body no longer matches. It prints the schema facts it read
--   (proconfig as rendered, flags, owner, body-equal true/false, who holds EXECUTE) and snapshots the EXECUTE grants.
--
-- SELF-TEST (inside the transaction, after the CREATE OR REPLACE; the sentinel raise rolls EVERYTHING it does back)
--   It fabricates its own accounts in auth.users (random ids, never printed): three admins, a customer and a guest, each with a profile.
--   Each step runs in its own sub-transaction. Steps: 10 a customer calls delete_own_account (profile and auth.users row gone); 11 a guest
--   calls it (gone); 12 an admin calls it while another admin exists (gone); 20 positive control that the setup of steps 21 and 22 left
--   exactly one admin (the fabricated one; every other admin, real ones included, was demoted to customer inside the step, which rolls
--   back); 21 that LAST admin calls it: refused with exactly LAST_ADMIN / P0001 and the hint, and the post-check confirms the refusal left the account in place (it runs after the step's sub-transaction rolled back, so it does NOT prove the guard ran before the first DELETE; that proof is the end-state assertion block below, which compares the guard's position in prosrc with the first DELETE, and the verify_schema token);
--   22 control: in the same one-admin state a customer still deletes their account (the guard is for admins only).
--   After the sentinel: no fabricated profile, auth.users or admin_audit row remains, no fabricated id is admin, and a hash of
--   (id, role) over the admin rows that existed at the start (those ids, still role 'admin') equals the hash taken before (never printed; a
--   concurrent sign-up or non-admin profile edit cannot make the run refuse). Output: step numbers, labels, true / false and codes only.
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
  v_oid   oid := to_regprocedure('public.delete_own_account()');
  v_h     oid := to_regprocedure('private.admin_would_leave_no_admin(uuid)');
  v_eq    boolean;
  v_cfg   text;
  v_acl   text;
  v_old   constant text := $old$
DECLARE
  v_fids uuid[];
BEGIN
  SELECT ARRAY(SELECT id FROM facilities WHERE provider_id = auth.uid())
  INTO v_fids;

  IF array_length(v_fids, 1) > 0 THEN
    -- appointments removed 20261004; the table no longer exists.
    DELETE FROM reviews                  WHERE facility_id          = ANY(v_fids);
    DELETE FROM questions                WHERE facility_id          = ANY(v_fids);
    DELETE FROM quiz_submissions         WHERE assigned_facility_id = ANY(v_fids);
    DELETE FROM duty_schedule            WHERE facility_id          = ANY(v_fids);
    DELETE FROM facility_change_requests WHERE facility_id          = ANY(v_fids);
    DELETE FROM claim_requests           WHERE facility_id          = ANY(v_fids);
    DELETE FROM facilities               WHERE id                   = ANY(v_fids);
  END IF;

  DELETE FROM notifications WHERE user_id     = auth.uid();
  DELETE FROM reviews       WHERE customer_id = auth.uid();
  DELETE FROM profiles      WHERE id          = auth.uid();
  DELETE FROM auth.users    WHERE id          = auth.uid();
END;
$old$;
BEGIN
  IF to_regclass('public.profiles') IS NULL OR to_regclass('auth.users') IS NULL OR to_regclass('private.admin_audit') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: a table this file needs is missing. Nothing applied.';
  END IF;
  IF v_oid IS NULL OR v_h IS NULL THEN
    RAISE EXCEPTION 'REFUSING: public.delete_own_account() or private.admin_would_leave_no_admin(uuid) is missing. Nothing applied.';
  END IF;

  SELECT p.prosrc = v_old, p.proconfig::text INTO v_eq, v_cfg FROM pg_proc p WHERE p.oid = v_oid;
  RAISE NOTICE 'delete_own_account(): secdef %, owner %, proconfig %, language %, returns %, body equals the 20261004 body: %',
    (SELECT p.prosecdef FROM pg_proc p WHERE p.oid = v_oid), (SELECT pg_get_userbyid(p.proowner) FROM pg_proc p WHERE p.oid = v_oid), v_cfg,
    (SELECT l.lanname FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang WHERE p.oid = v_oid), (SELECT p.prorettype::regtype FROM pg_proc p WHERE p.oid = v_oid), v_eq;
  RAISE NOTICE 'admin_would_leave_no_admin(uuid): secdef %, owner %, proconfig %',
    (SELECT p.prosecdef FROM pg_proc p WHERE p.oid = v_h), (SELECT pg_get_userbyid(p.proowner) FROM pg_proc p WHERE p.oid = v_h), (SELECT p.proconfig::text FROM pg_proc p WHERE p.oid = v_h);

  IF NOT COALESCE(v_eq, false) THEN
    RAISE EXCEPTION 'REFUSING: the live delete_own_account() body is not the 20261004 body (already changed, or drifted). Nothing applied.';
  END IF;
  IF NOT COALESCE((SELECT p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig = ARRAY['search_path=public, auth']
                          AND p.prorettype = 'void'::regtype AND p.prolang = (SELECT l.oid FROM pg_language l WHERE l.lanname = 'plpgsql')
                     FROM pg_proc p WHERE p.oid = v_oid), false) THEN
    RAISE EXCEPTION 'REFUSING: delete_own_account() is not a postgres-owned plpgsql SECURITY DEFINER returning void with search_path public, auth. Nothing applied.';
  END IF;
  IF NOT COALESCE((SELECT p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND p.prorettype = 'boolean'::regtype
                          AND p.proconfig = ARRAY['search_path=""']
                          AND p.prosrc LIKE '%FOR UPDATE%' AND p.prosrc LIKE '%role = ''admin''%'
                     FROM pg_proc p WHERE p.oid = v_h), false) THEN
    RAISE EXCEPTION 'REFUSING: private.admin_would_leave_no_admin(uuid) is not the postgres-owned DEFINER admin-row lock helper with an empty search_path. Nothing applied.';
  END IF;

  SELECT COALESCE(string_agg(CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END || ':' || a.privilege_type || CASE WHEN a.is_grantable THEN '+grant' ELSE '' END,
                             ', ' ORDER BY CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END, a.privilege_type), 'none')
    INTO v_acl
    FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = v_oid;
  RAISE NOTICE 'delete_own_account() EXECUTE / ACL snapshot before: %', v_acl;
  PERFORM set_config('lad.acl', v_acl, true);
  RAISE NOTICE 'preflight clean';
END $$;

-- ─── The change ─────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.delete_own_account()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth'
AS $function$
DECLARE
  v_fids uuid[];
  v_role text;
BEGIN
  -- 20261281: the last admin cannot delete their own account. Only an admin pays for the lock inside the helper.
  SELECT role INTO v_role FROM public.profiles WHERE id = auth.uid();
  IF v_role IS NOT DISTINCT FROM 'admin' AND private.admin_would_leave_no_admin(auth.uid()) THEN
    RAISE EXCEPTION 'LAST_ADMIN' USING ERRCODE = 'P0001', HINT = 'Make another account admin first.';
  END IF;

  SELECT ARRAY(SELECT id FROM facilities WHERE provider_id = auth.uid())
  INTO v_fids;

  IF array_length(v_fids, 1) > 0 THEN
    -- appointments removed 20261004; the table no longer exists.
    DELETE FROM reviews                  WHERE facility_id          = ANY(v_fids);
    DELETE FROM questions                WHERE facility_id          = ANY(v_fids);
    DELETE FROM quiz_submissions         WHERE assigned_facility_id = ANY(v_fids);
    DELETE FROM duty_schedule            WHERE facility_id          = ANY(v_fids);
    DELETE FROM facility_change_requests WHERE facility_id          = ANY(v_fids);
    DELETE FROM claim_requests           WHERE facility_id          = ANY(v_fids);
    DELETE FROM facilities               WHERE id                   = ANY(v_fids);
  END IF;

  DELETE FROM notifications WHERE user_id     = auth.uid();
  DELETE FROM reviews       WHERE customer_id = auth.uid();
  DELETE FROM profiles      WHERE id          = auth.uid();
  DELETE FROM auth.users    WHERE id          = auth.uid();
END;
$function$;

-- ─── Self-test (inside the transaction; the sentinel raise rolls every change back) ──────
DO $$
DECLARE
  uA uuid := gen_random_uuid(); uB uuid := gen_random_uuid(); uF uuid := gen_random_uuid();
  uC uuid := gen_random_uuid(); uG uuid := gen_random_uuid();
  v_all    uuid[];
  cl_a text; cl_c text; cl_f text; cl_g text;
  v_claims0 text := current_setting('request.jwt.claims', true);
  v_hash0  text;
  v_adm0   uuid[];
  v_post_ok boolean;
  r        record;
  v_msg    text;
  v_state  text;
  v_hint   text;
  v_stage  int;
  v_rows   int;
  v_tok    text;
  v_gone2  text := 'SELECT 1 / CASE WHEN NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = %L) AND NOT EXISTS (SELECT 1 FROM auth.users WHERE id = %L) THEN 1 ELSE 0 END';
  v_kept   text := 'SELECT 1 / CASE WHEN EXISTS (SELECT 1 FROM public.profiles WHERE id = %L AND role = ''admin'') AND EXISTS (SELECT 1 FROM auth.users WHERE id = %L) THEN 1 ELSE 0 END';
  v_one    text := 'SELECT 1 / CASE WHEN (SELECT count(*) FROM public.profiles WHERE role = ''admin'') = 1 AND EXISTS (SELECT 1 FROM public.profiles WHERE id = %L AND role = ''admin'') THEN 1 ELSE 0 END';
  v_demote text := 'UPDATE public.profiles SET role = ''customer'' WHERE role = ''admin'' AND id <> %L';
BEGIN
  v_all := ARRAY[uA, uB, uF, uC, uG];
  cl_a := json_build_object('sub', uA, 'role', 'authenticated')::text;
  cl_c := json_build_object('sub', uC, 'role', 'authenticated')::text;
  cl_f := json_build_object('sub', uF, 'role', 'authenticated')::text;
  cl_g := json_build_object('sub', uG, 'role', 'authenticated', 'is_anonymous', true)::text;
  SELECT COALESCE(array_agg(id ORDER BY id), '{}'), md5(COALESCE(string_agg(id::text || ':' || role, ',' ORDER BY id), ''))
    INTO v_adm0, v_hash0 FROM public.profiles WHERE role = 'admin';

  BEGIN
    PERFORM set_config('request.jwt.claims', '', true);
    EXECUTE 'SET LOCAL ROLE postgres';
    INSERT INTO auth.users (id, email, is_anonymous)
      SELECT x, CASE WHEN x = uG THEN NULL ELSE 'selftest-' || x::text || '@example.invalid' END, x = uG FROM unnest(v_all) x;
    INSERT INTO public.profiles (id, role) SELECT x, 'customer' FROM unnest(v_all) x ON CONFLICT (id) DO NOTHING;
    UPDATE public.profiles SET role = 'admin' WHERE id IN (uA, uB, uF);
    IF (SELECT count(*) FROM public.profiles WHERE id = ANY (v_all)) <> 5
       OR (SELECT count(*) FROM public.profiles WHERE id IN (uA, uB, uF) AND role = 'admin') <> 3
       OR (SELECT count(*) FROM public.profiles WHERE id IN (uC, uG) AND role = 'customer') <> 2 THEN
      RAISE EXCEPTION 'LASTADM_SELFTEST: the fabricated fixture did not land';
    END IF;

    FOR r IN
      SELECT * FROM (VALUES
        (10, 'CONTROL: a customer calls delete_own_account(): profile and auth.users row gone', cl_c, 'authenticated', NULL::text,
             'SELECT public.delete_own_account()', 'ROWS:1', format(v_gone2, uC, uC)),
        (11, 'CONTROL: a guest (is_anonymous JWT) calls delete_own_account(): profile and auth.users row gone', cl_g, 'authenticated', NULL,
             'SELECT public.delete_own_account()', 'ROWS:1', format(v_gone2, uG, uG)),
        (12, 'CONTROL: an admin calls delete_own_account() while another admin exists: profile and auth.users row gone', cl_a, 'authenticated', NULL,
             'SELECT public.delete_own_account()', 'ROWS:1', format(v_gone2, uA, uA)),
        (20, 'CONTROL: the setup of steps 21 / 22 (every other admin demoted, real ones included) leaves exactly one admin, the fabricated one', '', 'postgres',
             format(v_demote, uA),
             format(v_one, uA), 'ROWS:1', format(v_one, uA)),
        (21, 'REFUSED: the LAST admin calls delete_own_account(): LAST_ADMIN, P0001, the hint; post-check: the refusal left the account in place (the sub-transaction is already rolled back, so this says nothing about ordering)', cl_a, 'authenticated',
             format(v_demote, uA),
             'SELECT public.delete_own_account()', 'LAST_ADMIN/P0001/HINT_OK', format(v_kept, uA, uA)),
        (22, 'CONTROL: in the same one-admin state a customer still deletes their account (the guard is for admins only)', cl_c, 'authenticated',
             format(v_demote, uA),
             'SELECT public.delete_own_account()', 'ROWS:1', format(v_gone2, uC, uC))
      ) s(n, label, claims, dbrole, pre, stmt, want, post)
      ORDER BY s.n
    LOOP
      v_stage := 0; v_msg := NULL; v_state := NULL; v_hint := NULL; v_rows := NULL; v_post_ok := NULL;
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
        RAISE EXCEPTION 'LASTADM_STEP_UNDO';
      EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_hint = PG_EXCEPTION_HINT;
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
        WHEN v_stage = 1 THEN CASE WHEN v_msg ~ '^[A-Z_]{3,40}$' THEN v_msg || '/' || v_state
                                       || CASE WHEN v_hint IS NOT DISTINCT FROM 'Make another account admin first.' THEN '/HINT_OK' ELSE '/HINT_OTHER' END
                                   ELSE '(withheld)/' || v_state END
        ELSE 'POST_CHECK_FAILED'
      END;
      IF v_tok = r.want THEN
        RAISE NOTICE 'LASTADM_SELFTEST step %: true [%] %', r.n, v_tok, r.label;
      ELSE
        RAISE EXCEPTION 'LASTADM_SELFTEST step % (%): false, got [%], wanted [%]', r.n, r.label, v_tok, r.want;
      END IF;
    END LOOP;

    RAISE EXCEPTION 'LASTADM_SELFTEST_ROLLBACK';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM IS DISTINCT FROM 'LASTADM_SELFTEST_ROLLBACK' THEN
      IF SQLERRM LIKE 'LASTADM_SELFTEST%' THEN RAISE; END IF;
      RAISE EXCEPTION 'LASTADM_SELFTEST failed with sqlstate %, message %', SQLSTATE,
        CASE WHEN SQLERRM ~ '^[A-Z_]{3,40}$' THEN SQLERRM ELSE '(withheld)' END;
    END IF;
  END;
  PERFORM set_config('request.jwt.claims', COALESCE(v_claims0, ''), true);
  EXECUTE 'SET LOCAL ROLE postgres';

  -- the sentinel rolled the fabricated accounts, their profiles, the demotions and any audit rows back
  IF (SELECT count(*) FROM public.profiles WHERE id = ANY (v_all)) <> 0 OR (SELECT count(*) FROM auth.users WHERE id = ANY (v_all)) <> 0
     OR (SELECT count(*) FROM private.admin_audit WHERE actor_id = ANY (v_all) OR (target_kind = 'user' AND target_ref = ANY (v_all::text[]))) <> 0 THEN
    RAISE EXCEPTION 'the self-test did not roll back';
  END IF;
  IF (SELECT md5(COALESCE(string_agg(id::text || ':' || role, ',' ORDER BY id), '')) FROM public.profiles WHERE id = ANY (v_adm0) AND role = 'admin') IS DISTINCT FROM v_hash0
     OR (SELECT count(*) FROM public.profiles WHERE id = ANY (v_all) AND role = 'admin') <> 0 THEN
    RAISE EXCEPTION 'the self-test changed an admin role and did not restore it';
  END IF;
  RAISE NOTICE 'LASTADM_SELFTEST: true, rolled back (no fabricated row, no audit row of a fabricated account, every admin that existed before still admin, no fabricated admin)';
END $$;

-- ─── Assertions: the end state (catalog reads; nothing printed is user data) ───
DO $$
DECLARE
  v_oid oid := to_regprocedure('public.delete_own_account()');
  v_def text;
  v_src text;
  v_acl text;
BEGIN
  SELECT pg_get_functiondef(p.oid), p.prosrc INTO v_def, v_src FROM pg_proc p WHERE p.oid = v_oid;
  RAISE NOTICE 'delete_own_account() after: secdef %, owner %, proconfig %',
    (SELECT p.prosecdef FROM pg_proc p WHERE p.oid = v_oid), (SELECT pg_get_userbyid(p.proowner) FROM pg_proc p WHERE p.oid = v_oid), (SELECT p.proconfig::text FROM pg_proc p WHERE p.oid = v_oid);
  IF NOT COALESCE((SELECT p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig = ARRAY['search_path=public, auth'] AND p.prorettype = 'void'::regtype
                     FROM pg_proc p WHERE p.oid = v_oid), false) THEN
    RAISE EXCEPTION 'delete_own_account() lost SECURITY DEFINER, its owner, its search_path or its return type';
  END IF;
  IF position('private.admin_would_leave_no_admin(auth.uid())' IN v_src) = 0 OR position('RAISE EXCEPTION ''LAST_ADMIN''' IN v_src) = 0
     OR position('private.admin_would_leave_no_admin(auth.uid())' IN v_src) > position('DELETE FROM' IN v_src) THEN
    RAISE EXCEPTION 'the LAST_ADMIN guard is missing from delete_own_account() or sits after a delete';
  END IF;
  IF v_def NOT ILIKE '%DELETE FROM auth.users%' OR v_def ILIKE '%FROM appointments%' THEN
    RAISE EXCEPTION 'delete_own_account() no longer ends at auth.users, or queries appointments';
  END IF;
  SELECT COALESCE(string_agg(CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END || ':' || a.privilege_type || CASE WHEN a.is_grantable THEN '+grant' ELSE '' END,
                             ', ' ORDER BY CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END, a.privilege_type), 'none')
    INTO v_acl
    FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = v_oid;
  RAISE NOTICE 'delete_own_account() EXECUTE / ACL snapshot after: %', v_acl;
  IF v_acl IS DISTINCT FROM current_setting('lad.acl', true) THEN
    RAISE EXCEPTION 'the EXECUTE grants of delete_own_account() changed';
  END IF;
  RAISE NOTICE 'assertions true: guard present before the first delete, still DEFINER owned by postgres, search_path and grants unchanged, still ends at auth.users';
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
VALUES ('20261281_last_admin_delete_guard.sql', '1c804a6ffe438e4e13df18066f4706feed97afaedaf0156fe3bb9427e98927ad')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

-- ─── Verification after applying (read-only, run alone) ─────────────────────
--   verify_schema QUERY 1: the 20261281_last_admin_delete_guard row reads OK.
--
-- ─── Rollback ───────────────────────────────────────────────────────────────
--   CREATE OR REPLACE public.delete_own_account() again with the 20261004 body (the text between the $old$ markers in the preflight above).
--   Not wanted: it re-opens the last-admin self-delete.
