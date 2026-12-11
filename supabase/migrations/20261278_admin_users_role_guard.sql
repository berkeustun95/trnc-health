-- ═══════════════════════════════════════════════════════════════════════════
-- 20261278 — Admin redesign slice 4b: full_name in the user views, profile_completed_at, and the admin-role guard
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Contents (Berke's go covers exactly these three, in one file):
--   (a) public.admin_find_users(text), public.admin_recent_signups(integer), public.admin_user_card(uuid) additionally
--       RETURN `full_name` (public.profiles.full_name). admin_find_users also SEARCHES it: a match is the exact id OR
--       display_name ILIKE OR full_name ILIKE OR e-mail ILIKE (same escaped pattern, same 2-character minimum, same LIMIT 25).
--       No phone. Every existing key keeps its meaning; keys are only added. CREATE OR REPLACE with the identical signatures
--       (return type jsonb, STABLE, SECURITY DEFINER, search_path empty). admin_global_search (20261272) calls admin_find_users
--       and passes its elements through, so global search finds people by full name too and its user rows carry the two new keys.
--   (b) private.guard_admin_role_change() + trigger guard_admin_role_change on public.profiles (BEFORE UPDATE OF role): a role
--       change TO or FROM 'admin' made by an API session (current_user 'authenticated' or 'anon') is refused with
--       ADMIN_ROLE_VIA_RPC (SQLSTATE P0001). The function is SECURITY INVOKER ON PURPOSE: a DEFINER trigger function would run
--       as its owner (postgres), current_user would be postgres and the rule would never fire. Inside admin_set_user_role
--       (SECURITY DEFINER, owner postgres) current_user IS postgres, so that RPC stays the only path customer <-> admin from the
--       app; the old direct writes to estate_agent / home_service_provider / insurance_provider on CUSTOMER rows (AdminScreen
--       Agents / Home services / Insurance tabs) change no admin role and are untouched. System context (migrations, cron, the
--       SQL runner = postgres; service-key jobs = service_role) is not an API session and still passes.
--       'anon' is included beside Berke's 'authenticated': strictly stricter, costs nothing (an anon session has no profile row it
--       may update anyway; this only closes a door that is already shut by policy).
--       INSERT path (checked, so UPDATE only): profiles has NO permissive INSERT policy for any client role. The only INSERT
--       policy is RESTRICTIVE no_anon_insert_profiles (capture_5:488) and profiles are created by handle_new_user (SECURITY
--       DEFINER, auth.users trigger; role forced to 'customer', 20260827_signup_customer_only.sql). No app code
--       inserts or upserts a profiles row. The assertion block below DERIVES the count of permissive INSERT / ALL policies on
--       profiles and refuses the apply unless it is 0 (a dashboard-made policy would abort this file, nothing applied).
--   (c) sign-up order (Berke's decision 2026-12-11): admin_recent_signups orders the newest sign-ups by ACCOUNT CREATION,
--       auth.users.created_at (then id), a server-written value that a client cannot move. `created_at` keeps its meaning. All three
--       functions additionally return `profile_completed_at` (public.profiles.profile_completed_at, raw, NULL when absent) as
--       information only; it is never used for ordering.
--       Why not profile_completed_at: it is CLIENT-WRITTEN (ProfileSetupScreen.js sends new Date().toISOString() in a plain profiles
--       update; no server stamps it), it moves on every wizard re-run, and a client may clear it to NULL.
--
-- WHO CAN READ / WRITE WHAT AFTER THIS FILE
--   The three functions: unchanged exposure. EXECUTE for authenticated only (PUBLIC, anon, service_role none), each refuses at its
--     first statement with NOT_ADMIN unless the caller is an admin with a real (non-guest) session. full_name and profile_completed_at are
--     visible to that same admin audience only; a customer, a provider, a guest and a signed-out caller read none of it.
--   private.guard_admin_role_change(): no EXECUTE for any client role (a trigger function needs none at fire time).
--   profiles.role: an API session can no longer move any row to or from 'admin' by a direct UPDATE, admins included; the only app
--     path is admin_set_user_role (admin only, customer <-> admin, audited, last-admin and self-demote refusals). Provider roles
--     keep their older lock (guard_provider_profile, 20261270), unchanged.
--
-- TRIGGER ORDER on public.profiles BEFORE UPDATE (alphabetical; the new name is chosen to sort right after
-- check_profile_name_content and before guard_checkin_notice_columns / guard_marketplace_notice_columns / guard_profile_ban /
-- guard_provider_profile). The in-file assertion block derives and prints the live order and the count (before and after), and
-- asserts guard_admin_role_change sorts before guard_provider_profile and guard_profile_ban. Effect: a provider -> admin attempt by an
-- API session meets ADMIN_ROLE_VIA_RPC first (before PROVIDER_LOCKED); a provider -> customer attempt does not touch 'admin' and meets
-- PROVIDER_LOCKED as before (20261270, accepted by Berke, not changed here). The BEFORE UPDATE OF role column list means a write that
-- does not name role never even calls the function.
--
-- ROLE-WRITER AUDIT (read from the migration files, re-checked in-file from pg_proc.prosrc): the only stored functions that write
-- profiles.role are handle_new_user (INSERT, DEFINER, not an UPDATE) and admin_set_user_role (DEFINER). 20261272's SET role lines are
-- inside its own DO-block self-test, not stored functions. The assertion block scans every public / private function for an UPDATE of
-- profiles that sets role (also aliased, tuple form and dynamic SQL) and refuses the apply if one is SECURITY INVOKER and executable by
-- authenticated or anon; the DEFINER writers are pinned to exactly admin_set_user_role by a verify_schema H token. The only direct
-- client writes are AdminScreen.js:2933 / :3111 / :3236 (estate_agent / home_service_provider / insurance_provider on customer rows).
-- insurance_provider is not in the live-shaped profiles_role_check (20260719) — a known parked bug, so it is not tested here.
--
-- Public logs: no ids, e-mails, names or counts of users are printed (trigger counts are schema facts). The self-test borrows real
-- rows inside a sub-transaction that always rolls back (the sentinel raise below); nothing it changes survives.
-- Apply: dry first, then -f apply=true after Berke's go.
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ─── Pre-state ──────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_n int;
BEGIN
  IF to_regclass('public.profiles') IS NULL OR to_regclass('auth.users') IS NULL OR to_regnamespace('private') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: a table or schema this file needs is missing. Nothing applied.';
  END IF;
  IF (SELECT count(*) FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'profiles'
         AND column_name IN ('id', 'role', 'display_name', 'full_name', 'profile_completed_at', 'ugc_banned_until', 'push_token', 'avatar_url')) <> 8 THEN
    RAISE EXCEPTION 'REFUSING: public.profiles lacks a column this file reads. Nothing applied.';
  END IF;
  IF (SELECT count(*) FROM information_schema.columns
       WHERE table_schema = 'auth' AND table_name = 'users' AND column_name IN ('id', 'email', 'is_anonymous', 'created_at', 'last_sign_in_at')) <> 5 THEN
    RAISE EXCEPTION 'REFUSING: auth.users lacks a column this file reads. Nothing applied.';
  END IF;
  -- the three functions exist with 20261270's signatures and are still its bodies (gate present, none of this file's keys yet)
  IF (SELECT count(*) FROM pg_proc p
       WHERE p.oid IN (to_regprocedure('public.admin_find_users(text)'), to_regprocedure('public.admin_recent_signups(integer)'),
                       to_regprocedure('public.admin_user_card(uuid)'))
         AND p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND p.prorettype = 'jsonb'::regtype
         AND p.prosrc LIKE '%NOT_ADMIN%' AND p.prosrc NOT LIKE '%profile_completed_at%' AND p.prosrc NOT LIKE '%full_name%') <> 3 THEN
    RAISE EXCEPTION 'REFUSING: admin_find_users / admin_recent_signups / admin_user_card are missing or not the 20261270 version. Nothing applied.';
  END IF;
  IF to_regprocedure('public.admin_set_user_role(uuid,text)') IS NULL
     OR NOT COALESCE((SELECT p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' FROM pg_proc p WHERE p.oid = to_regprocedure('public.admin_set_user_role(uuid,text)')), false) THEN
    RAISE EXCEPTION 'REFUSING: admin_set_user_role is missing or not a postgres-owned SECURITY DEFINER function. Nothing applied.';
  END IF;
  IF to_regprocedure('private.guard_provider_profile()') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass AND tgname = 'guard_provider_profile' AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'REFUSING: guard_provider_profile (20261270) is missing. Nothing applied.';
  END IF;
  IF to_regprocedure('private.guard_admin_role_change()') IS NOT NULL
     OR EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE p.proname = 'guard_admin_role_change')
     OR EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass AND tgname = 'guard_admin_role_change') THEN
    RAISE EXCEPTION 'REFUSING: this file''s objects already exist. Nothing applied.';
  END IF;
  SELECT count(*) INTO v_n FROM pg_trigger
   WHERE tgrelid = 'public.profiles'::regclass AND NOT tgisinternal AND (tgtype & 2) = 2 AND (tgtype & 16) = 16;
  PERFORM set_config('s4b.trg_before', v_n::text, true);
END $$;

-- ─── (b) The admin-role guard ───────────────────────────────────────────────
-- SECURITY INVOKER (explicit): current_user is the role the statement runs as. Under PostgREST that is authenticated / anon; inside
-- a SECURITY DEFINER function owned by postgres it is postgres; a migration or the SQL runner is postgres; a service-key job is
-- service_role. Only the first two are API sessions. search_path is empty and the body names no relation.
CREATE FUNCTION private.guard_admin_role_change()
  RETURNS trigger
  LANGUAGE plpgsql
  SECURITY INVOKER
  SET search_path = ''
AS $fn$
BEGIN
  IF NEW.role IS DISTINCT FROM OLD.role
     AND (OLD.role IS NOT DISTINCT FROM 'admin' OR NEW.role IS NOT DISTINCT FROM 'admin')
     AND current_user IN ('authenticated', 'anon') THEN
    RAISE EXCEPTION 'ADMIN_ROLE_VIA_RPC' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$fn$;
ALTER FUNCTION private.guard_admin_role_change() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.guard_admin_role_change() FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION private.guard_admin_role_change() IS
  'Trigger function, SECURITY INVOKER on purpose (a DEFINER one would make current_user the owner and never fire): refuses a direct role change TO or FROM admin by an API session (current_user authenticated or anon) with ADMIN_ROLE_VIA_RPC. admin_set_user_role (DEFINER, postgres) is the only app path. 20261278.';

CREATE TRIGGER guard_admin_role_change BEFORE UPDATE OF role ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION private.guard_admin_role_change();

-- ─── (a) + (c) The three user views ─────────────────────────────────────────
-- Sign-ups are ordered by auth.users.created_at; profile_completed_at is returned raw, as information only (header, (c)).
CREATE OR REPLACE FUNCTION public.admin_find_users(p_q text)
  RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
DECLARE
  v_q   text := btrim(COALESCE(p_q, ''));
  v_pat text;
BEGIN
  IF NOT public.is_admin() OR public.is_anonymous_session() THEN
    RAISE EXCEPTION 'NOT_ADMIN' USING ERRCODE = '42501';
  END IF;
  IF char_length(v_q) < 2 THEN
    RETURN '[]'::jsonb;
  END IF;
  v_pat := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  RETURN COALESCE((
    SELECT jsonb_agg(x.j ORDER BY x.created_at DESC)
      FROM (SELECT u.created_at,
                   jsonb_build_object('id', u.id, 'display_name', p.display_name, 'full_name', p.full_name, 'email', u.email, 'role', p.role,
                                      'is_guest', u.is_anonymous, 'ugc_banned_until', p.ugc_banned_until,
                                      'blocked', COALESCE(p.ugc_banned_until > now(), false),
                                      'created_at', u.created_at,
                                      'profile_completed_at', p.profile_completed_at) AS j
              FROM public.profiles p
              JOIN auth.users u ON u.id = p.id
             WHERE u.id::text = v_q
                OR p.display_name ILIKE v_pat ESCAPE '\'
                OR p.full_name ILIKE v_pat ESCAPE '\'
                OR u.email ILIKE v_pat ESCAPE '\'
             ORDER BY u.created_at DESC
             LIMIT 25) x), '[]'::jsonb);
END
$fn$;

CREATE OR REPLACE FUNCTION public.admin_recent_signups(p_limit integer DEFAULT 20)
  RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
BEGIN
  IF NOT public.is_admin() OR public.is_anonymous_session() THEN
    RAISE EXCEPTION 'NOT_ADMIN' USING ERRCODE = '42501';
  END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(x.j ORDER BY x.created_at DESC, x.id DESC)
      FROM (SELECT u.id, u.created_at,
                   jsonb_build_object('id', u.id, 'display_name', p.display_name, 'full_name', p.full_name, 'email', u.email, 'role', p.role,
                                      'is_guest', u.is_anonymous, 'ugc_banned_until', p.ugc_banned_until,
                                      'blocked', COALESCE(p.ugc_banned_until > now(), false),
                                      'created_at', u.created_at,
                                      'profile_completed_at', p.profile_completed_at) AS j
              FROM public.profiles p
              JOIN auth.users u ON u.id = p.id
             WHERE NOT u.is_anonymous
             ORDER BY u.created_at DESC, u.id DESC
             LIMIT LEAST(GREATEST(COALESCE(p_limit, 20), 1), 100)) x), '[]'::jsonb);
END
$fn$;

CREATE OR REPLACE FUNCTION public.admin_user_card(p_user_id uuid)
  RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
DECLARE
  v_found    boolean;
  v_email    text;
  v_guest    boolean;
  v_created  timestamptz;
  v_completed timestamptz;
  v_last     timestamptz;
  v_name     text;
  v_full     text;
  v_role     text;
  v_until    timestamptz;
  v_platform text;
  v_ag_total int;
  v_ag_pend  int;
  v_fi_total int;
  v_fi_pend  int;
BEGIN
  IF NOT public.is_admin() OR public.is_anonymous_session() THEN
    RAISE EXCEPTION 'NOT_ADMIN' USING ERRCODE = '42501';
  END IF;
  SELECT u.email, u.is_anonymous, u.created_at, p.profile_completed_at, u.last_sign_in_at,
         p.display_name, p.full_name, p.role, p.ugc_banned_until, true
    INTO v_email, v_guest, v_created, v_completed, v_last, v_name, v_full, v_role, v_until, v_found
    FROM auth.users u JOIN public.profiles p ON p.id = u.id
   WHERE u.id = p_user_id;
  IF v_found IS NOT TRUE THEN
    RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;
  SELECT private.admin_ua_platform(s.user_agent) INTO v_platform
    FROM auth.sessions s WHERE s.user_id = p_user_id
   ORDER BY COALESCE(s.updated_at, s.created_at) DESC NULLS LAST LIMIT 1;
  SELECT count(*), count(*) FILTER (WHERE cr.status = 'pending') INTO v_ag_total, v_ag_pend
    FROM public.content_reports cr
   WHERE CASE cr.content_type
           WHEN 'review'   THEN EXISTS (SELECT 1 FROM public.reviews x WHERE x.id = cr.content_id AND x.customer_id = p_user_id)
           WHEN 'question' THEN EXISTS (SELECT 1 FROM public.questions x WHERE x.id = cr.content_id AND x.customer_id = p_user_id)
           WHEN 'answer'   THEN EXISTS (SELECT 1 FROM public.answers x WHERE x.id = cr.content_id AND x.provider_id = p_user_id)
           WHEN 'facility' THEN EXISTS (SELECT 1 FROM public.facilities x WHERE x.id = cr.content_id AND x.provider_id = p_user_id)
           WHEN 'place'    THEN EXISTS (SELECT 1 FROM public.places x WHERE x.id = cr.content_id AND x.submitted_by = p_user_id)
           WHEN 'profile'  THEN cr.content_id = p_user_id
           WHEN 'message'  THEN EXISTS (SELECT 1 FROM public.messages x WHERE x.id = cr.content_id AND x.sender_id = p_user_id)
           WHEN 'vehicle'  THEN EXISTS (SELECT 1 FROM public.vehicles x WHERE x.id = cr.content_id AND x.owner_id = p_user_id)
           WHEN 'listing'  THEN EXISTS (SELECT 1 FROM public.marketplace_listings x WHERE x.id = cr.content_id AND x.owner_id = p_user_id)
           ELSE false
         END;
  SELECT count(*), count(*) FILTER (WHERE cr.status = 'pending') INTO v_fi_total, v_fi_pend
    FROM public.content_reports cr WHERE cr.reporter_id = p_user_id;
  RETURN jsonb_build_object(
    'id', p_user_id, 'display_name', v_name, 'full_name', v_full, 'email', v_email, 'role', v_role,
    'is_guest', v_guest, 'ugc_banned_until', v_until,
    'blocked', COALESCE(v_until > now(), false),
    'created_at', v_created, 'profile_completed_at', v_completed, 'last_sign_in_at', v_last,
    'platform', COALESCE(v_platform, 'unknown'),
    'reports_against', jsonb_build_object('total', v_ag_total, 'pending', v_ag_pend),
    'reports_filed', jsonb_build_object('total', v_fi_total, 'pending', v_fi_pend));
END
$fn$;

-- CREATE OR REPLACE keeps owner and ACL; re-asserted anyway, and derived again in the assertion block.
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.admin_find_users(text)', 'public.admin_recent_signups(integer)', 'public.admin_user_card(uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, service_role', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
END $$;

COMMENT ON FUNCTION public.admin_find_users(text) IS 'Admin only: up to 25 accounts matching a display name, full name, e-mail (full) or exact id; query under 2 characters returns []. Each row carries full_name and profile_completed_at (raw, information only; NULL when absent); created_at is auth.users.created_at. 20261270, 20261278.';
COMMENT ON FUNCTION public.admin_recent_signups(integer) IS 'Admin only: newest non-guest accounts (limit 1-100, default 20) with full e-mail and full_name, ordered by auth.users.created_at (newest first, then id); profile_completed_at is returned raw as information only and never used for ordering. 20261270, 20261278.';
COMMENT ON FUNCTION public.admin_user_card(uuid) IS 'Admin only: profile, full name, full e-mail, role, ban, created_at (auth.users) and profile_completed_at (raw, information only), platform word (ios / android / web / unknown, from the latest session user agent), reports_against and reports_filed {total, pending}; NOT_FOUND when absent. 20261270, 20261278.';

-- ─── Self-test (inside the transaction; the sentinel raise rolls every change back) ──────
-- Real rows are borrowed (an admin, two customers, a guest, a completed profile) and changed only inside the sub-transaction.
-- Output carries step numbers and codes only.
DO $$
DECLARE
  v_admin  uuid;
  v_c      uuid;
  v_d      uuid;
  v_guest  uuid;
  v_d_full text;
  v_nobody uuid := gen_random_uuid();
  v_claims0 text := current_setting('request.jwt.claims', true);
  cl_admin text;
  cl_adminguest text;
  cl_cust text;
  v_svc    boolean := has_table_privilege('service_role', 'public.profiles', 'UPDATE');
  v_ins    boolean := COALESCE((SELECT pg_get_constraintdef(c.oid) LIKE '%insurance_provider%' FROM pg_constraint c
                                 WHERE c.conrelid = 'public.profiles'::regclass AND c.conname = 'profiles_role_check'), false);
  r        record;
  v_msg    text;
  v_state  text;
  v_ok     boolean;
  v_pass   boolean;
  v_n      int;
  v_a      uuid;
  v_b      uuid;
  v_a_at   timestamptz;
  v_b_at   timestamptz;
  v_ord    text := 'WITH r AS (SELECT public.admin_recent_signups(100) AS j) SELECT 1 / CASE WHEN '
    || '(SELECT count(*) FROM r, jsonb_array_elements(r.j)) > 0 '
    || 'AND NOT EXISTS (SELECT 1 FROM r, jsonb_array_elements(r.j) WITH ORDINALITY a(e, n) JOIN jsonb_array_elements(r.j) WITH ORDINALITY b(e, n) ON b.n = a.n + 1 '
    || 'WHERE (a.e ->> ''created_at'')::timestamptz < (b.e ->> ''created_at'')::timestamptz) '
    || 'AND NOT EXISTS (SELECT 1 FROM r, jsonb_array_elements(r.j) e JOIN auth.users u ON u.id = (e.value ->> ''id'')::uuid JOIN public.profiles p ON p.id = u.id '
    || 'WHERE (e.value ->> ''created_at'')::timestamptz IS DISTINCT FROM u.created_at '
    || 'OR (e.value ->> ''profile_completed_at'')::timestamptz IS DISTINCT FROM p.profile_completed_at '
    || 'OR e.value ? ''signed_up_at'' '
    || 'OR NOT (e.value ? ''full_name'' AND e.value ? ''profile_completed_at'' AND e.value ? ''created_at'' AND e.value ? ''email'')) '
    || 'THEN 1 ELSE 0 END';
  v_ab     text;
BEGIN
  SELECT p.id INTO v_admin FROM public.profiles p JOIN auth.users u ON u.id = p.id
   WHERE p.role = 'admin' AND NOT u.is_anonymous ORDER BY p.id LIMIT 1;
  SELECT p.id INTO v_c FROM public.profiles p JOIN auth.users u ON u.id = p.id
   WHERE p.role = 'customer' AND NOT u.is_anonymous ORDER BY p.id LIMIT 1;
  SELECT p.id INTO v_d FROM public.profiles p JOIN auth.users u ON u.id = p.id
   WHERE p.role = 'customer' AND NOT u.is_anonymous AND p.id IS DISTINCT FROM v_c ORDER BY p.id DESC LIMIT 1;
  SELECT u.id INTO v_guest FROM auth.users u WHERE u.is_anonymous ORDER BY u.id LIMIT 1;
  -- B = the newest non-guest account; A = the newest OLDER one whose profile_completed_at is already set; both inside the 100 newest
  -- (the size of the list the checks read). Their profile_completed_at values are made to DISAGREE with the created_at order.
  SELECT t.id, t.profile_completed_at INTO v_b, v_b_at
    FROM (SELECT p.id, p.profile_completed_at FROM public.profiles p JOIN auth.users u ON u.id = p.id
           WHERE NOT u.is_anonymous ORDER BY u.created_at DESC, u.id DESC LIMIT 100) t LIMIT 1;
  SELECT t.id, t.profile_completed_at INTO v_a, v_a_at
    FROM (SELECT p.id, p.profile_completed_at, u.created_at FROM public.profiles p JOIN auth.users u ON u.id = p.id
           WHERE NOT u.is_anonymous ORDER BY u.created_at DESC, u.id DESC LIMIT 100) t
   WHERE t.profile_completed_at IS NOT NULL AND t.id IS DISTINCT FROM v_b
     AND t.created_at < (SELECT u.created_at FROM auth.users u WHERE u.id = v_b)
   ORDER BY t.created_at DESC LIMIT 1;
  IF v_admin IS NULL OR v_c IS NULL OR v_d IS NULL THEN
    RAISE EXCEPTION 'S4B_SELFTEST: need one admin and two customer profiles to run the controls with';
  END IF;
  SELECT p.full_name INTO v_d_full FROM public.profiles p WHERE p.id = v_d;
  IF v_a IS NULL OR v_b IS NULL THEN RAISE NOTICE 'S4B_SELFTEST: no two sign-ups to borrow (an older one with a completion time), the created_at ordering steps are skipped'; END IF;
  v_ab := format('WITH r AS (SELECT public.admin_recent_signups(100) AS j), pos AS (SELECT (e.value ->> %L)::uuid AS id, e.n FROM r, jsonb_array_elements(r.j) WITH ORDINALITY e(value, n)) '
                 || 'SELECT 1 / CASE WHEN (SELECT n FROM pos WHERE id = %L) < (SELECT n FROM pos WHERE id = %L) THEN 1 ELSE 0 END', 'id', v_b, v_a);
  IF NOT v_svc THEN RAISE NOTICE 'S4B_SELFTEST: service_role has no UPDATE on profiles, the service_role step is skipped'; END IF;
  IF NOT v_ins THEN RAISE NOTICE 'S4B_SELFTEST: insurance_provider is not in profiles_role_check (known parked bug), its step is skipped'; END IF;

  cl_admin      := json_build_object('sub', v_admin, 'role', 'authenticated')::text;
  cl_adminguest := json_build_object('sub', v_admin, 'role', 'authenticated', 'is_anonymous', true)::text;
  cl_cust       := json_build_object('sub', v_c, 'role', 'authenticated')::text;

  BEGIN
    FOR r IN
      SELECT * FROM (
        -- Group 1: the three changed functions x every kind of caller. The admin row is each denial's positive control.
        SELECT 1 AS g, c.o AS o1, f.o AS o2, f.fname || ' / ' || c.cname AS label, c.claims, c.dbrole, f.stmt, c.want
          FROM (VALUES
                  (1, 'find_users',    format('SELECT public.admin_find_users(%L)', 'zz')),
                  (2, 'recent_signups','SELECT public.admin_recent_signups(1)'),
                  (3, 'user_card',     format('SELECT public.admin_user_card(%L)', v_d))
               ) f(o, fname, stmt)
          CROSS JOIN (VALUES
                  (1, 'customer',               cl_cust,       'authenticated', 'NOT_ADMIN'),
                  (2, 'admin sub, guest flag',  cl_adminguest, 'authenticated', 'NOT_ADMIN'),
                  (3, 'signed in, no sub',      '',            'authenticated', 'NOT_ADMIN'),
                  (4, 'anon role',              '',            'anon',          'PERM'),
                  (5, 'admin',                  cl_admin,      'authenticated', 'OK')
               ) c(o, cname, claims, dbrole, want)
        UNION ALL
        SELECT 2, s.n, 0, s.label, s.claims, s.dbrole, s.stmt, s.want
          FROM (VALUES
            -- A. system context is not an API session
            (10, 'system (no JWT, postgres) promotes a customer to admin', '', 'postgres',
                 format('UPDATE public.profiles SET role = %L WHERE id = %L', 'admin', v_d), 'OK'),
            (11, '... and the row reads admin', '', 'postgres',
                 format('SELECT 1 / CASE WHEN (SELECT role FROM public.profiles WHERE id = %L) = %L THEN 1 ELSE 0 END', v_d, 'admin'), 'OK'),
            (12, 'API: an authenticated admin cannot demote another admin directly', cl_admin, 'authenticated',
                 format('UPDATE public.profiles SET role = %L WHERE id = %L', 'customer', v_d), 'ADMIN_ROLE_VIA_RPC'),
            (13, '... and the row still reads admin', '', 'postgres',
                 format('SELECT 1 / CASE WHEN (SELECT role FROM public.profiles WHERE id = %L) = %L THEN 1 ELSE 0 END', v_d, 'admin'), 'OK'),
            (14, 'system (no JWT, postgres) demotes it again', '', 'postgres',
                 format('UPDATE public.profiles SET role = %L WHERE id = %L', 'customer', v_d), 'OK'),
            (15, '... and the row reads customer', '', 'postgres',
                 format('SELECT 1 / CASE WHEN (SELECT role FROM public.profiles WHERE id = %L) = %L THEN 1 ELSE 0 END', v_d, 'customer'), 'OK'),
            (16, 'service_role (service-key job) may change a role to admin (not an API session)', '', 'service_role',
                 format('UPDATE public.profiles SET role = %L WHERE id = %L', 'admin', v_d), CASE WHEN v_svc THEN 'OK' ELSE 'SKIP' END),
            (17, '... restored by the system', '', 'postgres',
                 format('UPDATE public.profiles SET role = %L WHERE id = %L', 'customer', v_d), 'OK'),
            -- B. API sessions cannot promote
            (20, 'API: an authenticated admin cannot promote a customer directly', cl_admin, 'authenticated',
                 format('UPDATE public.profiles SET role = %L WHERE id = %L', 'admin', v_d), 'ADMIN_ROLE_VIA_RPC'),
            (21, '... and the row still reads customer', '', 'postgres',
                 format('SELECT 1 / CASE WHEN (SELECT role FROM public.profiles WHERE id = %L) = %L THEN 1 ELSE 0 END', v_d, 'customer'), 'OK'),
            (22, 'API: a customer cannot promote itself', cl_cust, 'authenticated',
                 format('UPDATE public.profiles SET role = %L WHERE id = %L', 'admin', v_c), 'ADMIN_ROLE_VIA_RPC'),
            (23, 'control: the same customer may write its own row without changing the role', cl_cust, 'authenticated',
                 format('WITH u AS (UPDATE public.profiles SET role = role, push_token = push_token WHERE id = %L RETURNING 1) SELECT 1 / (SELECT count(*) FROM u)', v_c), 'OK'),
            (24, 'control: an authenticated admin may write its own non-role columns', cl_admin, 'authenticated',
                 format('WITH u AS (UPDATE public.profiles SET push_token = push_token, avatar_url = avatar_url WHERE id = %L RETURNING 1) SELECT 1 / (SELECT count(*) FROM u)', v_admin), 'OK'),
            (25, 'control: an authenticated admin may name role on its own row without changing it', cl_admin, 'authenticated',
                 format('WITH u AS (UPDATE public.profiles SET role = role WHERE id = %L RETURNING 1) SELECT 1 / (SELECT count(*) FROM u)', v_admin), 'OK'),
            -- C. the RPC stays the way
            (30, 'RPC: an admin promotes a customer through admin_set_user_role', cl_admin, 'authenticated',
                 format('SELECT public.admin_set_user_role(%L, %L)', v_d, 'admin'), 'OK'),
            (31, '... and the row reads admin', '', 'postgres',
                 format('SELECT 1 / CASE WHEN (SELECT role FROM public.profiles WHERE id = %L) = %L THEN 1 ELSE 0 END', v_d, 'admin'), 'OK'),
            (32, 'RPC: and demotes it again', cl_admin, 'authenticated',
                 format('SELECT public.admin_set_user_role(%L, %L)', v_d, 'customer'), 'OK'),
            (33, '... and the row reads customer', '', 'postgres',
                 format('SELECT 1 / CASE WHEN (SELECT role FROM public.profiles WHERE id = %L) = %L THEN 1 ELSE 0 END', v_d, 'customer'), 'OK'),
            -- D. the old admin tabs: customer -> provider roles by direct write still works (no admin involved)
            (40, 'old tabs: an authenticated admin moves a customer to estate_agent directly', cl_admin, 'authenticated',
                 format('WITH u AS (UPDATE public.profiles SET role = %L WHERE id = %L RETURNING 1) SELECT 1 / (SELECT count(*) FROM u)', 'estate_agent', v_d), 'OK'),
            (41, '... and the row reads estate_agent', '', 'postgres',
                 format('SELECT 1 / CASE WHEN (SELECT role FROM public.profiles WHERE id = %L) = %L THEN 1 ELSE 0 END', v_d, 'estate_agent'), 'OK'),
            (42, 'unchanged older lock: an admin cannot move that provider row back to customer (guard_provider_profile)', cl_admin, 'authenticated',
                 format('UPDATE public.profiles SET role = %L WHERE id = %L', 'customer', v_d), 'PROVIDER_LOCKED'),
            (43, 'order: an admin cannot move that provider row to admin directly either (the new guard fires first)', cl_admin, 'authenticated',
                 format('UPDATE public.profiles SET role = %L WHERE id = %L', 'admin', v_d), 'ADMIN_ROLE_VIA_RPC'),
            (44, 'system restores the customer', '', 'postgres',
                 format('UPDATE public.profiles SET role = %L WHERE id = %L', 'customer', v_d), 'OK'),
            (45, 'old tabs: an authenticated admin moves a customer to home_service_provider directly', cl_admin, 'authenticated',
                 format('WITH u AS (UPDATE public.profiles SET role = %L WHERE id = %L RETURNING 1) SELECT 1 / (SELECT count(*) FROM u)', 'home_service_provider', v_d), 'OK'),
            (46, '... and the row reads home_service_provider', '', 'postgres',
                 format('SELECT 1 / CASE WHEN (SELECT role FROM public.profiles WHERE id = %L) = %L THEN 1 ELSE 0 END', v_d, 'home_service_provider'), 'OK'),
            (47, 'system restores the customer', '', 'postgres',
                 format('UPDATE public.profiles SET role = %L WHERE id = %L', 'customer', v_d), 'OK'),
            (48, 'old tabs: an authenticated admin moves a customer to insurance_provider directly', cl_admin, 'authenticated',
                 format('WITH u AS (UPDATE public.profiles SET role = %L WHERE id = %L RETURNING 1) SELECT 1 / (SELECT count(*) FROM u)', 'insurance_provider', v_d),
                 CASE WHEN v_ins THEN 'OK' ELSE 'SKIP' END),
            (49, 'system restores the customer', '', 'postgres',
                 format('UPDATE public.profiles SET role = %L WHERE id = %L', 'customer', v_d), 'OK'),
            -- E. full_name: returned, and searched (escaped), with a control that the hit comes from full_name
            (50, 'find: before the fixture, the fragment finds nothing (control)', cl_admin, 'authenticated',
                 format('SELECT 1 / CASE WHEN public.admin_find_users(%L) = %L::jsonb THEN 1 ELSE 0 END', 'qzxv-s4b', '[]'), 'OK'),
            (51, 'fixture: a full_name that display_name does not contain', '', 'postgres',
                 format('UPDATE public.profiles SET full_name = %L WHERE id = %L', 'Qzxv-s4b Selftest', v_d), 'OK'),
            (52, 'find: the fragment (any case) finds exactly that account and returns its full_name', cl_admin, 'authenticated',
                 format('SELECT 1 / CASE WHEN jsonb_array_length(public.admin_find_users(%L)) = 1 AND public.admin_find_users(%L) -> 0 ->> %L = %L AND public.admin_find_users(%L) -> 0 ->> %L = %L THEN 1 ELSE 0 END',
                        'qzxv-S4B', 'qzxv-S4B', 'id', v_d::text, 'qzxv-S4B', 'full_name', 'Qzxv-s4b Selftest'), 'OK'),
            (53, 'find: the match really comes from full_name (display_name does not contain the fragment)', '', 'postgres',
                 format('SELECT 1 / CASE WHEN (SELECT COALESCE(display_name, %L) NOT ILIKE %L FROM public.profiles WHERE id = %L) THEN 1 ELSE 0 END', '', '%qzxv-s4b%', v_d), 'OK'),
            (54, 'find: an underscore in the query is literal (no wildcard match on the fragment)', cl_admin, 'authenticated',
                 format('SELECT 1 / CASE WHEN public.admin_find_users(%L) = %L::jsonb THEN 1 ELSE 0 END', 'qzxv_s4b', '[]'), 'OK'),
            (55, 'find: a one-character query still returns nothing', cl_admin, 'authenticated',
                 format('SELECT 1 / CASE WHEN public.admin_find_users(%L) = %L::jsonb THEN 1 ELSE 0 END', 'q', '[]'), 'OK'),
            (56, 'find: exact id still works and carries id, display_name, full_name, email, created_at, profile_completed_at', cl_admin, 'authenticated',
                 format('SELECT 1 / CASE WHEN jsonb_array_length(public.admin_find_users(%L)) = 1 AND (public.admin_find_users(%L) -> 0) ?& %L::text[] THEN 1 ELSE 0 END',
                        v_d::text, v_d::text, '{id,display_name,full_name,email,role,is_guest,ugc_banned_until,blocked,created_at,profile_completed_at}'), 'OK'),
            (57, 'card: carries full_name, profile_completed_at and every older key', cl_admin, 'authenticated',
                 format('SELECT 1 / CASE WHEN public.admin_user_card(%L) ->> %L = %L AND public.admin_user_card(%L) ?& %L::text[] THEN 1 ELSE 0 END',
                        v_d, 'full_name', 'Qzxv-s4b Selftest', v_d,
                        '{id,display_name,full_name,email,role,is_guest,ugc_banned_until,blocked,created_at,profile_completed_at,last_sign_in_at,platform,reports_against,reports_filed}'), 'OK'),
            (58, 'fixture removed by the system (full_name back to what it was)', '', 'postgres',
                 format('UPDATE public.profiles SET full_name = %L WHERE id = %L', v_d_full, v_d), 'OK'),
            -- F. sign-up order is auth.users.created_at; profile_completed_at is returned raw and never orders
            (60, 'recent signups: non-increasing by created_at, created_at = auth.users.created_at, profile_completed_at = the raw column (NULL included), no signed_up_at, keys present', cl_admin, 'postgres',
                 v_ord, 'OK'),
            (61, 'borrowed older sign-up A: completion time set so far ahead no real row can beat it (+500 years; rolled back)', '', 'postgres',
                 format('UPDATE public.profiles SET profile_completed_at = now() + interval %L WHERE id = %L', '500 years', v_a),
                 CASE WHEN v_a IS NULL OR v_b IS NULL THEN 'SKIP' ELSE 'OK' END),
            (62, 'borrowed newer sign-up B: completion time cleared (NULL; rolled back)', '', 'postgres',
                 format('UPDATE public.profiles SET profile_completed_at = NULL WHERE id = %L', v_b),
                 CASE WHEN v_a IS NULL OR v_b IS NULL THEN 'SKIP' ELSE 'OK' END),
            (63, 'POSITIVE CONTROL: B (newer account, no completion time) still precedes A (older account, completion +500 years) in recent signups', cl_admin, 'postgres',
                 v_ab, CASE WHEN v_a IS NULL OR v_b IS NULL THEN 'SKIP' ELSE 'OK' END),
            (64, '... the rows carry the raw values: A = +500 years, B = JSON null, both created_at = auth.users.created_at', cl_admin, 'postgres',
                 format('WITH r AS (SELECT public.admin_recent_signups(100) AS j), ea AS (SELECT e.value FROM r, jsonb_array_elements(r.j) e WHERE e.value ->> %L = %L), eb AS (SELECT e.value FROM r, jsonb_array_elements(r.j) e WHERE e.value ->> %L = %L) '
                        || 'SELECT 1 / CASE WHEN (SELECT (value ->> %L)::timestamptz FROM ea) = now() + interval %L AND (SELECT (value ->> %L)::timestamptz FROM ea) = (SELECT u.created_at FROM auth.users u WHERE u.id = %L) '
                        || 'AND (SELECT value -> %L FROM eb) = ''null''::jsonb AND (SELECT (value ->> %L)::timestamptz FROM eb) = (SELECT u.created_at FROM auth.users u WHERE u.id = %L) THEN 1 ELSE 0 END',
                        'id', v_a::text, 'id', v_b::text, 'profile_completed_at', '500 years', 'created_at', v_a, 'profile_completed_at', 'created_at', v_b),
                 CASE WHEN v_a IS NULL OR v_b IS NULL THEN 'SKIP' ELSE 'OK' END),
            (65, '... the whole list is still non-increasing by created_at with the disagreeing values in place', cl_admin, 'postgres', v_ord,
                 CASE WHEN v_a IS NULL OR v_b IS NULL THEN 'SKIP' ELSE 'OK' END),
            (66, '... the card and the exact-id find agree: A = +500 years, B = null, created_at unchanged', cl_admin, 'postgres',
                 format('SELECT 1 / CASE WHEN (public.admin_user_card(%L) ->> %L)::timestamptz = now() + interval %L AND (public.admin_find_users(%L) -> 0 ->> %L)::timestamptz = now() + interval %L '
                        || 'AND public.admin_user_card(%L) -> %L = ''null''::jsonb AND public.admin_find_users(%L) -> 0 -> %L = ''null''::jsonb '
                        || 'AND (public.admin_user_card(%L) ->> %L)::timestamptz = (SELECT u.created_at FROM auth.users u WHERE u.id = %L) THEN 1 ELSE 0 END',
                        v_a, 'profile_completed_at', '500 years', v_a::text, 'profile_completed_at', '500 years',
                        v_b, 'profile_completed_at', v_b::text, 'profile_completed_at', v_b, 'created_at', v_b),
                 CASE WHEN v_a IS NULL OR v_b IS NULL THEN 'SKIP' ELSE 'OK' END),
            -- G. the other admin functions are untouched
            (70, 'unchanged: admin_set_user_role refuses a bad role', cl_admin, 'authenticated',
                 format('SELECT public.admin_set_user_role(%L, %L)', v_d, 'superuser'), 'BAD_ROLE'),
            (71, 'unchanged: admin_set_user_role refuses self demotion', cl_admin, 'authenticated',
                 format('SELECT public.admin_set_user_role(%L, %L)', v_admin, 'customer'), 'SELF_DEMOTE'),
            -- H. PLANTED BREAK (rolled back with everything else, runs last): the same function re-created ordering by
            --    COALESCE(profile_completed_at, created_at) must turn the step-63 check RED; the real one was GREEN at step 63.
            (90, 'PLANT: admin_recent_signups re-created ordering by COALESCE(profile_completed_at, created_at) (the plant must land)', '', 'postgres',
                 $pbs$DO $pb$
                 DECLARE v_def text; v_new text;
                 BEGIN
                   v_def := pg_get_functiondef('public.admin_recent_signups(integer)'::regprocedure);
                   v_new := replace(replace(v_def, 'ORDER BY u.created_at DESC, u.id DESC', 'ORDER BY COALESCE(p.profile_completed_at, u.created_at) DESC, u.id DESC'),
                                    'ORDER BY x.created_at DESC, x.id DESC', 'ORDER BY COALESCE((x.j ->> ''profile_completed_at'')::timestamptz, x.created_at) DESC, x.id DESC');
                   IF v_new = v_def OR position('ORDER BY COALESCE(p.profile_completed_at' IN v_new) = 0 OR position('ORDER BY COALESCE((x.j' IN v_new) = 0 THEN
                     RAISE EXCEPTION 'PLANT_DID_NOT_LAND';
                   END IF;
                   EXECUTE v_new;
                 END
                 $pb$
                 $pbs$, CASE WHEN v_a IS NULL OR v_b IS NULL THEN 'SKIP' ELSE 'OK' END),
            (91, 'PLANT: the step-63 check now fails (B no longer precedes A): the check notices an ordering by completion time', cl_admin, 'postgres',
                 v_ab, CASE WHEN v_a IS NULL OR v_b IS NULL THEN 'SKIP' ELSE 'division by zero' END)
          ) s(n, label, claims, dbrole, stmt, want)
      ) q
      WHERE q.want <> 'SKIP'
      ORDER BY q.g, q.o1, q.o2
    LOOP
      PERFORM set_config('request.jwt.claims', r.claims, true);
      EXECUTE 'SET LOCAL ROLE ' || quote_ident(r.dbrole);
      v_ok := true; v_msg := NULL; v_state := NULL;
      BEGIN
        EXECUTE r.stmt;
      EXCEPTION WHEN OTHERS THEN
        v_ok := false; v_msg := SQLERRM; v_state := SQLSTATE;
      END;
      EXECUTE 'SET LOCAL ROLE postgres';
      v_pass := CASE
        WHEN r.want = 'OK'   THEN v_ok
        WHEN r.want = 'PERM' THEN NOT v_ok AND v_state = '42501' AND v_msg LIKE 'permission denied%'
        ELSE NOT v_ok AND v_msg = ANY (string_to_array(r.want, '|'))
      END;
      IF NOT v_pass THEN
        RAISE EXCEPTION 'S4B_SELFTEST step g% % (%): got [%] [%], wanted [%]', r.g, r.o1, r.label,
          CASE WHEN v_msg IS NULL THEN 'OK' WHEN v_msg ~ '^[A-Z_]{3,40}$' THEN v_msg ELSE '(withheld)' END, COALESCE(v_state, '-'), r.want;
      END IF;
    END LOOP;

    RAISE EXCEPTION 'S4B_SELFTEST_ROLLBACK';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM IS DISTINCT FROM 'S4B_SELFTEST_ROLLBACK' THEN
      IF SQLERRM LIKE 'S4B_SELFTEST%' THEN RAISE; END IF;
      RAISE EXCEPTION 'S4B_SELFTEST failed with sqlstate %, message %', SQLSTATE,
        CASE WHEN SQLERRM ~ '^[A-Z_]{3,40}$' THEN SQLERRM ELSE '(withheld)' END;
    END IF;
  END;
  PERFORM set_config('request.jwt.claims', COALESCE(v_claims0, ''), true);
  EXECUTE 'SET LOCAL ROLE postgres';

  -- the sub-transaction left nothing behind
  SELECT count(*) INTO v_n FROM public.profiles WHERE id IN (v_admin, v_c, v_d) AND role IS DISTINCT FROM
        CASE WHEN id = v_admin THEN 'admin' ELSE 'customer' END;
  IF v_n <> 0 THEN RAISE EXCEPTION 'the self-test did not roll back (profiles)'; END IF;
  IF EXISTS (SELECT 1 FROM public.profiles WHERE id = v_d AND full_name IS DISTINCT FROM v_d_full) THEN
    RAISE EXCEPTION 'the self-test did not roll back (full_name)';
  END IF;
  IF EXISTS (SELECT 1 FROM public.profiles WHERE (id = v_a AND profile_completed_at IS DISTINCT FROM v_a_at) OR (id = v_b AND profile_completed_at IS DISTINCT FROM v_b_at)) THEN
    RAISE EXCEPTION 'the self-test did not roll back (profile_completed_at)';
  END IF;
  IF v_a IS NOT NULL AND v_b IS NOT NULL AND position('ORDER BY u.created_at DESC, u.id DESC' IN pg_get_functiondef('public.admin_recent_signups(integer)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'the self-test did not roll back (planted admin_recent_signups)';
  END IF;
  IF EXISTS (SELECT 1 FROM private.admin_audit WHERE action = 'set_role' AND at = now()) THEN
    RAISE EXCEPTION 'the self-test did not roll back (audit)';
  END IF;
END $$;

-- ─── Assertions: ACLs, shapes, trigger order, the role-writer audit, the INSERT path (catalog reads; nothing printed is user data) ───
DO $$
DECLARE
  f text;
  v_n int;
  v_before int := current_setting('s4b.trg_before')::int;
  v_names text;
  v_def text;
  v_pol int;
  v_ctl int;
  v_ws text;
  -- the role-writer shape, run on prosrc (the body only, not pg_get_functiondef: that carries comments): UPDATE [ONLY] [public.]profiles [[AS] alias] SET role = ... or SET (..., role, ...) = ...,
  -- and dynamic SQL (EXECUTE ... naming profiles and role). Same text as the H token in verify_schema.sql (20261278 role-writer set).
  v_rw constant text := '\mupdate\s+(only\s+)?(public\.)?"?profiles"?(\s+(as\s+)?\w+)?\s+set\s+(\(\s*[^)]*\mrole\M|[^;]*\mrole\s*=)|\mexecute\M[^;]*(\mprofiles\M[^;]*\mrole\M|\mrole\M[^;]*\mprofiles\M)';
BEGIN
  -- the three functions: DEFINER, owner postgres, empty search_path, gate first, EXECUTE for authenticated ONLY (derived)
  FOREACH f IN ARRAY ARRAY['public.admin_find_users(text)', 'public.admin_recent_signups(integer)', 'public.admin_user_card(uuid)'] LOOP
    IF NOT COALESCE((SELECT p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig @> ARRAY['search_path=""'] AND p.provolatile = 's' AND p.prorettype = 'jsonb'::regtype
                       FROM pg_proc p WHERE p.oid = to_regprocedure(f)), false) THEN
      RAISE EXCEPTION '% is not STABLE SECURITY DEFINER / owner postgres / search_path empty / jsonb', f;
    END IF;
    IF has_function_privilege('anon', to_regprocedure(f), 'EXECUTE') OR NOT has_function_privilege('authenticated', to_regprocedure(f), 'EXECUTE')
       OR has_function_privilege('service_role', to_regprocedure(f), 'EXECUTE')
       OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = to_regprocedure(f) AND a.grantee = 0) THEN
      RAISE EXCEPTION '% EXECUTE is wrong (want authenticated only)', f;
    END IF;
    v_def := pg_get_functiondef(to_regprocedure(f));
    IF position('  IF NOT public.is_admin() OR public.is_anonymous_session() THEN' || E'\n' || '    RAISE EXCEPTION ''NOT_ADMIN''' IN v_def) = 0
       OR substring(v_def FROM position('BEGIN' IN v_def) FOR position('  IF NOT public.is_admin()' IN v_def) - position('BEGIN' IN v_def)) ~* '(select|update|insert|delete|from)' THEN
      RAISE EXCEPTION '% lost its admin gate (it must be the first statement)', f;
    END IF;
    IF position('''full_name''' IN v_def) = 0 OR position('''profile_completed_at'', ' IN v_def) = 0 OR position('signed_up_at' IN v_def) <> 0 THEN
      RAISE EXCEPTION '% lost full_name / profile_completed_at, or still carries signed_up_at', f;
    END IF;
  END LOOP;
  v_def := pg_get_functiondef(to_regprocedure('public.admin_find_users(text)'));
  IF position('p.full_name ILIKE v_pat ESCAPE' IN v_def) = 0 OR position('p.display_name ILIKE v_pat ESCAPE' IN v_def) = 0
     OR position('u.email ILIKE v_pat ESCAPE' IN v_def) = 0 OR position('u.id::text = v_q' IN v_def) = 0
     OR position('char_length(v_q) < 2' IN v_def) = 0 OR position('LIMIT 25' IN v_def) = 0 OR position('''email'', u.email' IN v_def) = 0 THEN
    RAISE EXCEPTION 'admin_find_users lost a search arm';
  END IF;
  IF position('p.phone' IN v_def) <> 0 THEN RAISE EXCEPTION 'admin_find_users reads a phone'; END IF;
  v_def := pg_get_functiondef(to_regprocedure('public.admin_recent_signups(integer)'));
  IF position('ORDER BY u.created_at DESC' IN v_def) = 0 OR position('ORDER BY x.created_at DESC, x.id DESC' IN v_def) = 0
     OR position('COALESCE(p.profile_completed_at' IN v_def) <> 0 OR position('WHERE NOT u.is_anonymous' IN v_def) = 0 THEN
    RAISE EXCEPTION 'admin_recent_signups lost its created_at order (or orders by profile_completed_at) or its guest filter';
  END IF;
  v_def := pg_get_functiondef(to_regprocedure('public.admin_user_card(uuid)'));
  IF position('''reports_against''' IN v_def) = 0 OR position('''reports_filed''' IN v_def) = 0 OR position('''user_agent''' IN v_def) <> 0 THEN
    RAISE EXCEPTION 'admin_user_card lost a key or leaks the raw user agent';
  END IF;

  -- the new trigger function: INVOKER (not definer), owner postgres, empty search_path, no EXECUTE for any client role or PUBLIC
  f := 'private.guard_admin_role_change()';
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
  IF position('current_user IN (''authenticated'', ''anon'')' IN v_def) = 0 OR position('RAISE EXCEPTION ''ADMIN_ROLE_VIA_RPC''' IN v_def) = 0
     OR position('NEW.role IS DISTINCT FROM OLD.role' IN v_def) = 0 OR position('SECURITY DEFINER' IN v_def) <> 0 THEN
    RAISE EXCEPTION 'guard_admin_role_change lost a code shape';
  END IF;

  -- the trigger: exactly one, enabled, BEFORE UPDATE OF role, FOR EACH ROW, on public.profiles
  IF (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass AND tgname = 'guard_admin_role_change' AND NOT tgisinternal
        AND tgenabled = 'O' AND (tgtype & 1) <> 0 AND (tgtype & 2) <> 0 AND (tgtype & 16) <> 0 AND (tgtype & 4) = 0 AND (tgtype & 8) = 0
        AND pg_get_triggerdef(oid) LIKE '%BEFORE UPDATE OF role ON public.profiles FOR EACH ROW EXECUTE FUNCTION private.guard_admin_role_change()%') <> 1 THEN
    RAISE EXCEPTION 'guard_admin_role_change is missing or the wrong shape';
  END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass AND tgname = 'guard_provider_profile' AND NOT tgisinternal AND tgenabled <> 'D'
        AND pg_get_triggerdef(oid) LIKE '%BEFORE UPDATE OF role, ugc_banned_until ON public.profiles FOR EACH ROW EXECUTE FUNCTION private.guard_provider_profile()%') <> 1 THEN
    RAISE EXCEPTION 'guard_provider_profile changed (it must stay as 20261270 left it)';
  END IF;
  SELECT count(*), string_agg(tgname, ' > ' ORDER BY tgname) INTO v_n, v_names
    FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass AND NOT tgisinternal AND (tgtype & 2) = 2 AND (tgtype & 16) = 16;
  RAISE NOTICE 'profiles BEFORE UPDATE triggers: % before, % after; order: %', v_before, v_n, v_names;
  IF v_n <> v_before + 1 THEN RAISE EXCEPTION 'profiles gained % BEFORE UPDATE triggers, expected exactly 1', v_n - v_before; END IF;
  IF NOT (SELECT bool_and('guard_admin_role_change' < t.tgname) FROM pg_trigger t
           WHERE t.tgrelid = 'public.profiles'::regclass AND NOT t.tgisinternal AND (t.tgtype & 2) = 2 AND (t.tgtype & 16) = 16
             AND t.tgname IN ('guard_provider_profile', 'guard_profile_ban')) THEN
    RAISE EXCEPTION 'guard_admin_role_change does not sort before guard_provider_profile / guard_profile_ban';
  END IF;

  -- ROLE-WRITER AUDIT: every public / private function that UPDATEs profiles setting role (aliased, tuple form, or dynamic SQL; the DEFINER set is pinned by the verify_schema H token), with its security mode and its client EXECUTE (printed: names only)
  SELECT count(*), COALESCE(string_agg(n.nspname || '.' || p.proname || CASE WHEN p.prosecdef THEN ' [DEFINER]' ELSE ' [INVOKER]' END, ', ' ORDER BY n.nspname, p.proname), 'none')
    INTO v_n, v_ws
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname IN ('public', 'private') AND p.prokind = 'f'
     AND p.prosrc ~* v_rw;
  RAISE NOTICE 'functions that UPDATE profiles SET role: %', v_ws;
  IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
              WHERE n.nspname IN ('public', 'private') AND p.prokind = 'f' AND NOT p.prosecdef
                AND p.prosrc ~* v_rw
                AND (has_function_privilege('authenticated', p.oid, 'EXECUTE') OR has_function_privilege('anon', p.oid, 'EXECUTE'))) THEN
    RAISE EXCEPTION 'a SECURITY INVOKER function reachable by authenticated / anon writes profiles.role: review it against guard_admin_role_change';
  END IF;
  -- information only: stored functions in public / private whose source switches the database role (the rule reads current_user). Printed, not
  -- asserted: a comment in a live function can quote the words, and an authenticated session cannot create or alter a function anyway.
  SELECT count(*), COALESCE(string_agg(n.nspname || '.' || p.proname, ', ' ORDER BY n.nspname, p.proname), 'none') INTO v_n, v_ws
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname IN ('public', 'private') AND p.prokind = 'f' AND p.oid <> to_regprocedure('private.guard_admin_role_change()')
     AND (p.prosrc ~* 'set\s+(local\s+|session\s+)?role\s+[a-z"]' OR p.prosrc ~* 'set_config\s*\(\s*''role''');
  RAISE NOTICE 'functions whose source switches the database role: %', v_ws;

  -- the INSERT path: NO permissive INSERT / ALL policy on profiles (so UPDATE is the only door); the same query finds one elsewhere (positive control)
  SELECT count(*) INTO v_pol FROM pg_policies WHERE schemaname = 'public' AND tablename = 'profiles' AND permissive = 'PERMISSIVE' AND cmd IN ('INSERT', 'ALL');
  SELECT count(*) INTO v_ctl FROM pg_policies WHERE schemaname = 'public' AND tablename <> 'profiles' AND permissive = 'PERMISSIVE' AND cmd IN ('INSERT', 'ALL');
  RAISE NOTICE 'permissive INSERT/ALL policies on profiles: %; control (other tables) found some: %', v_pol, v_ctl > 0;
  IF v_pol <> 0 THEN RAISE EXCEPTION 'profiles has a permissive INSERT / ALL policy: an API INSERT with role admin is possible, this trigger must cover INSERT too'; END IF;
  IF v_ctl = 0 THEN RAISE EXCEPTION 'the INSERT-policy query finds no permissive INSERT policy anywhere (the zero above proves nothing)'; END IF;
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
VALUES ('20261278_admin_users_role_guard.sql', '06191a27916aaa21ee1b819b09017ae12d978accf643ebbab6f84302c16dbaf3')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

NOTIFY pgrst, 'reload schema';

-- ─── Verification after applying (read-only, run alone) ─────────────────────
--   verify_schema QUERY 1: the 20261278_admin_users_role_guard rows read OK.
--
-- ─── Rollback ───────────────────────────────────────────────────────────────
--   DROP TRIGGER guard_admin_role_change ON public.profiles; DROP FUNCTION private.guard_admin_role_change();
--   then CREATE OR REPLACE the three functions from 20261270 (admin_find_users, admin_recent_signups, admin_user_card),
--   restore their COMMENTs, remove the verify_schema rows and delete the schema_migrations_applied row.
