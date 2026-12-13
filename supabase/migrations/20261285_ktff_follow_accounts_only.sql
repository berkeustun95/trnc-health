-- ═══════════════════════════════════════════════════════════════════════════
-- 20261285 — Canlı Skor follow needs an account: guest sessions can no longer ADD a follow or change the push switch, and the follow
--            data guests already left is deleted
-- ═══════════════════════════════════════════════════════════════════════════
--
-- WHY (Berke, 2026-12-13)
--   20261275 let guest sessions (signInAnonymously) follow teams and matches, on purpose. A guest has no way back into the same session
--   after a reinstall or a cleared app, so a follow made as a guest is lost and its push goes to a phone nobody can reach again. Following
--   now needs an account. The app side is dark behind KTFF_FOLLOW_LIVE; this file is the database half and changes nothing visible until
--   the feature goes live.
--
-- WHAT THIS FILE DOES
--   1. The three WRITE policies that let a guest in are tightened (ALTER POLICY, same names, same role, same table grants):
--        ktff_team_follows_insert_own, ktff_match_follows_insert_own, ktff_follow_settings_insert_own, ktff_follow_settings_update_own
--      now require  user_id = (select auth.uid()) AND NOT (select public.is_anonymous_session())  (the form 20260714 introduced and the
--      later migrations use; is_anonymous_session() is a STABLE SQL INVOKER function with search_path '', true only for a guest claim).
--      SELECT and DELETE on the three tables are NOT touched: still own-row, TO authenticated. A guest therefore reads and deletes only
--      what is its own, and after step 2 it has nothing.
--   2. Existing guest data is deleted from ktff_team_follows, ktff_match_follows, ktff_follow_settings and ktff_follow_no_token: every
--      row whose user_id belongs to an auth.users row with is_anonymous = true at the moment this file applies. A guest who had already
--      linked an email or social sign-in is is_anonymous = false by then and keeps everything. The ALTER POLICY statements come first,
--      so the table locks they take are held to COMMIT and no guest can insert between the delete and the commit.
--      ktff_follow_no_token has no policy, so it gets an explicit LOCK TABLE ... SHARE ROW EXCLUSIVE before its delete (same 5 s
--      lock_timeout): a sender run cannot write a guest marker after the delete and before COMMIT.
--      ktff_follow_sends is NOT touched: it is the send-once ledger, service_role only, and the existing purge-ktff-follows cron already
--      ages it out after 30 days; deleting from it could re-send a result.
--      Nothing in this file prints a count or an id (the repository and its Actions logs are public); the only things printed are policy
--      names and yes/no results.
--   3. Nothing else: no table, column, grant, function, trigger or cron changes. The edge function ktff-follow-push has no guest-specific
--      code (its per-token de-duplication is still needed for two accounts on one phone), so it needs no deploy.
--
-- WHO CAN DO WHAT AFTER THIS FILE (ktff_team_follows, ktff_match_follows, ktff_follow_settings)
--   anon (signed out): nothing. No grant, no policy.
--   a guest session (authenticated, is_anonymous = true): cannot INSERT a follow or a settings row and cannot UPDATE settings (0 rows /
--     refused). It can still SELECT and DELETE its own rows, but its rows were deleted here, so there are none.
--   an account (authenticated, not anonymous): reads, inserts and deletes its own follows; reads, inserts and updates its own settings
--     row (no delete on settings: no grant). Never another person's rows. The caps and checks of the guard triggers are unchanged.
--   service_role (the sender): reads all three tables, as before. ktff_follow_sends, ktff_follow_runs, ktff_follow_no_token stay
--     service_role only (RLS on, zero policies).
--
-- WHAT THE PREFLIGHT REFUSES ON (nothing applied)
--   20261275 or 20261283 not recorded; any of the three tables missing or without RLS; their policies not exactly the nine 20261275
--   names, each PERMISSIVE and TO authenticated alone; ktff_follow_sends / ktff_follow_runs / ktff_follow_no_token carrying any policy;
--   is_anonymous_session() missing, not one STABLE SQL INVOKER function, or not executable by authenticated; auth.users.is_anonymous
--   missing; anon holding any privilege on the three tables; fewer than one signed-up (non-guest) account to run the behaviour test
--   with (the test needs a real account, it writes nothing that survives).
--
-- ASSERTIONS AFTER THE CHANGE (inside the transaction; any failure rolls everything back)
--   The full policy set on each of the three tables (count and names printed, names only) and on the three service-only tables (zero);
--   the four write policies carry is_anonymous_session and auth.uid(), the five others do not; no policy reaches anon or public; anon has
--   no privilege; no guest row remains in the four tables (yes/no). Behaviour, with claims, in a subtransaction that is always rolled
--   back: a guest claim is REFUSED for INSERT on both follow tables and for INSERT and UPDATE on settings; each denial has a positive
--   control, the SAME user id with is_anonymous false, which succeeds. The test writes only fixtures and rows that its rollback removes (it first clears the borrowed account's own follows inside that rollback, so the 10 / 30 caps cannot get in the way),
--   and a fingerprint of the four tables before and after proves the restore. The 20261275 assertion "a follow policy excludes guests or
--   reaches anon / public" is in an APPLIED file and is not edited: this file supersedes it, and verify_schema.sql retires its half.
--
-- Apply: dry first, then -f apply=true after Berke's go. Re-runnable (ALTER POLICY and the deletes are idempotent), though the ledger
--   records the file once.
-- Rollback (reopens guest following; deleted guest rows do not come back):
--   ALTER POLICY ktff_team_follows_insert_own ON public.ktff_team_follows WITH CHECK (user_id = (select auth.uid()));
--   ALTER POLICY ktff_match_follows_insert_own ON public.ktff_match_follows WITH CHECK (user_id = (select auth.uid()));
--   ALTER POLICY ktff_follow_settings_insert_own ON public.ktff_follow_settings WITH CHECK (user_id = (select auth.uid()));
--   ALTER POLICY ktff_follow_settings_update_own ON public.ktff_follow_settings USING (user_id = (select auth.uid())) WITH CHECK (user_id = (select auth.uid()));
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ─── Preflight: refuse on any surprise ──────────────────────────────────────
DO $$
DECLARE
  v_t     text;
  v_n     int;
  v_names text;
  v_nine  constant text[] := ARRAY[
    'ktff_team_follows.ktff_team_follows_select_own', 'ktff_team_follows.ktff_team_follows_insert_own', 'ktff_team_follows.ktff_team_follows_delete_own',
    'ktff_match_follows.ktff_match_follows_select_own', 'ktff_match_follows.ktff_match_follows_insert_own', 'ktff_match_follows.ktff_match_follows_delete_own',
    'ktff_follow_settings.ktff_follow_settings_select_own', 'ktff_follow_settings.ktff_follow_settings_insert_own', 'ktff_follow_settings.ktff_follow_settings_update_own'];
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261275_ktff_follow.sql')
     OR NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261283_ktff_follow_no_token.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261275_ktff_follow.sql or 20261283_ktff_follow_no_token.sql is not recorded as applied. Nothing applied.';
  END IF;
  FOREACH v_t IN ARRAY ARRAY['ktff_team_follows', 'ktff_match_follows', 'ktff_follow_settings', 'ktff_follow_no_token'] LOOP
    IF to_regclass('public.' || v_t) IS NULL THEN RAISE EXCEPTION 'REFUSING: public.% is missing. Nothing applied.', v_t; END IF;
  END LOOP;
  IF to_regclass('public.ktff_follow_sends') IS NULL OR to_regclass('public.ktff_follow_runs') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: ktff_follow_sends or ktff_follow_runs is missing. Nothing applied.';
  END IF;
  IF NOT COALESCE((SELECT bool_and(c.relrowsecurity) FROM pg_class c
                    WHERE c.oid IN (to_regclass('public.ktff_team_follows'), to_regclass('public.ktff_match_follows'), to_regclass('public.ktff_follow_settings'),
                                    to_regclass('public.ktff_follow_no_token'), to_regclass('public.ktff_follow_sends'), to_regclass('public.ktff_follow_runs'))), false) THEN
    RAISE EXCEPTION 'REFUSING: a ktff follow table has row level security off. Nothing applied.';
  END IF;

  SELECT count(*), string_agg(tablename || '.' || policyname, ', ' ORDER BY tablename COLLATE "C", policyname COLLATE "C") INTO v_n, v_names
    FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('ktff_team_follows', 'ktff_match_follows', 'ktff_follow_settings');
  RAISE NOTICE 'preflight: follow policies (%): %', v_n, v_names;
  IF v_n IS DISTINCT FROM 9
     OR (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('ktff_team_follows', 'ktff_match_follows', 'ktff_follow_settings')
            AND (tablename || '.' || policyname) = ANY (v_nine) AND permissive = 'PERMISSIVE' AND roles = ARRAY['authenticated']::name[]) IS DISTINCT FROM 9 THEN
    RAISE EXCEPTION 'REFUSING: the three follow tables do not carry exactly the nine 20261275 policies, each PERMISSIVE TO authenticated only. Nothing applied.';
  END IF;
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('ktff_follow_sends', 'ktff_follow_runs', 'ktff_follow_no_token')) IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'REFUSING: a service-only ktff table carries a policy. Nothing applied.';
  END IF;

  IF to_regprocedure('public.is_anonymous_session()') IS NULL
     OR NOT COALESCE((SELECT NOT p.prosecdef AND p.provolatile = 's' AND p.prorettype = 'boolean'::regtype AND p.prolang = (SELECT l.oid FROM pg_language l WHERE l.lanname = 'sql')
                        AND EXISTS (SELECT 1 FROM unnest(p.proconfig) x WHERE x LIKE 'search_path=%')
                        AND (SELECT count(*) FROM pg_proc q WHERE q.pronamespace = 'public'::regnamespace AND q.proname = 'is_anonymous_session') = 1
                        AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
                     FROM pg_proc p WHERE p.oid = to_regprocedure('public.is_anonymous_session()')), false) THEN
    RAISE EXCEPTION 'REFUSING: public.is_anonymous_session() is missing or is not the one STABLE SQL INVOKER function (search_path empty) executable by authenticated. Nothing applied.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'auth' AND table_name = 'users' AND column_name = 'is_anonymous' AND data_type = 'boolean') THEN
    RAISE EXCEPTION 'REFUSING: auth.users.is_anonymous (boolean) is missing. Nothing applied.';
  END IF;
  IF has_table_privilege('anon', 'public.ktff_team_follows', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_table_privilege('anon', 'public.ktff_match_follows', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_table_privilege('anon', 'public.ktff_follow_settings', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
    RAISE EXCEPTION 'REFUSING: anon holds a privilege on a follow table. Nothing applied.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.is_anonymous IS NOT TRUE) THEN
    RAISE EXCEPTION 'REFUSING: no signed-up account exists to run the positive controls with. Nothing applied.';
  END IF;
  RAISE NOTICE 'preflight ok: nine own-row policies, helper function, RLS on, anon without privilege';
END $$;

-- ─── 1. The write policies: an account, not a guest ─────────────────────────
-- ALTER POLICY takes the table lock now and keeps it to COMMIT: the guest delete below cannot be raced by a guest insert.
ALTER POLICY ktff_team_follows_insert_own ON public.ktff_team_follows
  WITH CHECK (user_id = (select auth.uid()) AND NOT (select public.is_anonymous_session()));
ALTER POLICY ktff_match_follows_insert_own ON public.ktff_match_follows
  WITH CHECK (user_id = (select auth.uid()) AND NOT (select public.is_anonymous_session()));
ALTER POLICY ktff_follow_settings_insert_own ON public.ktff_follow_settings
  WITH CHECK (user_id = (select auth.uid()) AND NOT (select public.is_anonymous_session()));
ALTER POLICY ktff_follow_settings_update_own ON public.ktff_follow_settings
  USING (user_id = (select auth.uid()) AND NOT (select public.is_anonymous_session()))
  WITH CHECK (user_id = (select auth.uid()) AND NOT (select public.is_anonymous_session()));

-- ─── 2. Guest data goes (no count, no id is printed) ────────────────────────
-- ktff_follow_no_token has no policy to carry a lock (only service_role writes it), so take one explicitly: a sender run cannot write a
-- guest marker between the delete and the commit. It waits for in-flight sender writes, and gives up after the 5 s lock_timeout above.
LOCK TABLE public.ktff_follow_no_token IN SHARE ROW EXCLUSIVE MODE;
DELETE FROM public.ktff_team_follows   t WHERE EXISTS (SELECT 1 FROM auth.users u WHERE u.id = t.user_id AND u.is_anonymous IS TRUE);
DELETE FROM public.ktff_match_follows  t WHERE EXISTS (SELECT 1 FROM auth.users u WHERE u.id = t.user_id AND u.is_anonymous IS TRUE);
DELETE FROM public.ktff_follow_settings t WHERE EXISTS (SELECT 1 FROM auth.users u WHERE u.id = t.user_id AND u.is_anonymous IS TRUE);
DELETE FROM public.ktff_follow_no_token t WHERE EXISTS (SELECT 1 FROM auth.users u WHERE u.id = t.user_id AND u.is_anonymous IS TRUE);

-- ─── Assertions ─────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_t       text;
  v_n       int;
  v_names   text;
  v_w       constant text[] := ARRAY['ktff_team_follows_insert_own', 'ktff_match_follows_insert_own', 'ktff_follow_settings_insert_own', 'ktff_follow_settings_update_own'];
  v_denied  boolean;
  v_step    text := 'start';
  v_rolled  boolean := false;
  v_u       uuid;
  v_lg      int;
  v_team    constant int := 2000000500;
  v_match   constant int := 2000000500;
  v_cu      text;
  v_cg      text;
  v_rows    bigint;
  v_fp0     text;
  v_fp1     text;
  v_push    boolean;
BEGIN
  -- ── the full policy set, per table: count and names (names only) ──
  FOREACH v_t IN ARRAY ARRAY['ktff_team_follows', 'ktff_match_follows', 'ktff_follow_settings'] LOOP
    SELECT count(*), string_agg(policyname || ':' || cmd || ':' || permissive || ':' || roles::text, ', ' ORDER BY policyname COLLATE "C")
      INTO v_n, v_names FROM pg_policies WHERE schemaname = 'public' AND tablename = v_t;
    RAISE NOTICE 'policies on % (%): %', v_t, v_n, v_names;
    IF v_n IS DISTINCT FROM 3 THEN RAISE EXCEPTION '% carries % policies, expected exactly 3: %', v_t, v_n, v_names; END IF;
  END LOOP;
  FOREACH v_t IN ARRAY ARRAY['ktff_follow_sends', 'ktff_follow_runs', 'ktff_follow_no_token'] LOOP
    IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = v_t) IS DISTINCT FROM 0 THEN RAISE EXCEPTION '% must have no policy', v_t; END IF;
  END LOOP;
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('ktff_team_follows', 'ktff_match_follows', 'ktff_follow_settings')
        AND permissive = 'PERMISSIVE' AND roles = ARRAY['authenticated']::name[] AND position('auth.uid()' IN coalesce(qual, with_check)) > 0
        AND policyname IN ('ktff_team_follows_select_own', 'ktff_team_follows_insert_own', 'ktff_team_follows_delete_own',
                           'ktff_match_follows_select_own', 'ktff_match_follows_insert_own', 'ktff_match_follows_delete_own',
                           'ktff_follow_settings_select_own', 'ktff_follow_settings_insert_own', 'ktff_follow_settings_update_own')) IS DISTINCT FROM 9 THEN
    RAISE EXCEPTION 'the nine follow policies are not the nine own-row authenticated ones';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('ktff_team_follows', 'ktff_match_follows', 'ktff_follow_settings')
               AND ('anon' = ANY (roles::text[]) OR 'public' = ANY (roles::text[]))) THEN
    RAISE EXCEPTION 'a follow policy reaches anon or public';
  END IF;
  -- the four write policies carry the guest exclusion (INSERT: WITH CHECK; UPDATE: both halves); the five others do not
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND policyname = ANY (v_w)
        AND position('is_anonymous_session' IN coalesce(with_check, '')) > 0 AND position('auth.uid()' IN coalesce(with_check, '')) > 0
        AND (cmd = 'INSERT' OR (position('is_anonymous_session' IN coalesce(qual, '')) > 0 AND position('auth.uid()' IN coalesce(qual, '')) > 0))) IS DISTINCT FROM 4 THEN
    RAISE EXCEPTION 'the four write policies do not all carry user_id = auth.uid() AND NOT is_anonymous_session()';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('ktff_team_follows', 'ktff_match_follows', 'ktff_follow_settings')
               AND NOT (policyname = ANY (v_w)) AND position('is_anonymous_session' IN coalesce(qual, '') || coalesce(with_check, '')) > 0) THEN
    RAISE EXCEPTION 'a SELECT or DELETE follow policy names is_anonymous_session (only the four write policies may)';
  END IF;
  -- grants: unchanged. anon none; authenticated as before; service_role reads
  IF has_table_privilege('anon', 'public.ktff_team_follows', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_table_privilege('anon', 'public.ktff_match_follows', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_table_privilege('anon', 'public.ktff_follow_settings', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_any_column_privilege('anon', 'public.ktff_team_follows', 'SELECT,INSERT,UPDATE,REFERENCES')
     OR has_any_column_privilege('anon', 'public.ktff_match_follows', 'SELECT,INSERT,UPDATE,REFERENCES')
     OR has_any_column_privilege('anon', 'public.ktff_follow_settings', 'SELECT,INSERT,UPDATE,REFERENCES') THEN
    RAISE EXCEPTION 'anon holds a privilege on a follow table';
  END IF;
  IF NOT (has_table_privilege('authenticated', 'public.ktff_team_follows', 'SELECT,INSERT,DELETE') AND has_table_privilege('authenticated', 'public.ktff_match_follows', 'SELECT,INSERT,DELETE')
          AND has_table_privilege('authenticated', 'public.ktff_follow_settings', 'SELECT,INSERT,UPDATE') AND NOT has_table_privilege('authenticated', 'public.ktff_follow_settings', 'DELETE')
          AND has_table_privilege('service_role', 'public.ktff_team_follows', 'SELECT') AND has_table_privilege('service_role', 'public.ktff_match_follows', 'SELECT')
          AND has_table_privilege('service_role', 'public.ktff_follow_settings', 'SELECT')) THEN
    RAISE EXCEPTION 'the follow table grants are not the 20261275 ones (they must be unchanged)';
  END IF;

  -- ── no guest row remains (yes/no only) ──
  IF EXISTS (SELECT 1 FROM public.ktff_team_follows t JOIN auth.users u ON u.id = t.user_id WHERE u.is_anonymous IS TRUE)
     OR EXISTS (SELECT 1 FROM public.ktff_match_follows t JOIN auth.users u ON u.id = t.user_id WHERE u.is_anonymous IS TRUE)
     OR EXISTS (SELECT 1 FROM public.ktff_follow_settings t JOIN auth.users u ON u.id = t.user_id WHERE u.is_anonymous IS TRUE)
     OR EXISTS (SELECT 1 FROM public.ktff_follow_no_token t JOIN auth.users u ON u.id = t.user_id WHERE u.is_anonymous IS TRUE) THEN
    RAISE EXCEPTION 'a guest row remains in a ktff follow table';
  END IF;
  RAISE NOTICE 'no guest row remains in the four tables: true';

  -- ── behaviour, with claims, in a subtransaction that is always rolled back ──
  SELECT u.id INTO v_u FROM auth.users u WHERE u.is_anonymous IS NOT TRUE ORDER BY u.id LIMIT 1;
  IF v_u IS NULL THEN RAISE EXCEPTION 'no signed-up account to run the positive controls with'; END IF;
  v_cu := json_build_object('sub', v_u, 'role', 'authenticated', 'is_anonymous', false)::text;
  -- the SAME user id carrying a guest claim: the only difference between control and denial is the claim
  v_cg := json_build_object('sub', v_u, 'role', 'authenticated', 'is_anonymous', true)::text;

  SELECT md5(coalesce((SELECT string_agg(t::text, '|' ORDER BY t.user_id, t.team_id) FROM public.ktff_team_follows t), '')
          || '#' || coalesce((SELECT string_agg(t::text, '|' ORDER BY t.user_id, t.match_id) FROM public.ktff_match_follows t), '')
          || '#' || coalesce((SELECT string_agg(t::text, '|' ORDER BY t.user_id) FROM public.ktff_follow_settings t), '')
          || '#' || coalesce((SELECT string_agg(t::text, '|' ORDER BY t.user_id, t.match_id, t.kind) FROM public.ktff_follow_no_token t), '')) INTO v_fp0;

  BEGIN
    PERFORM set_config('request.jwt.claims', '', true);
    SELECT league_id INTO v_lg FROM public.ktff_leagues ORDER BY league_id LIMIT 1;
    IF v_lg IS NULL THEN INSERT INTO public.ktff_leagues (league_id) VALUES (1); v_lg := 1; END IF;

    v_step := 'fixtures';
    INSERT INTO public.ktff_standings (league_id, team_id, team_tr, team_en) VALUES (v_lg, v_team, 'zz-probe-20261285', 'zz-probe-20261285');
    INSERT INTO public.ktff_fixtures (match_id, league_id, week, match_local, kickoff_at) VALUES (v_match, v_lg, 99, '2099-01-01 15:00', now() + interval '2 days');
    DELETE FROM public.ktff_follow_settings WHERE user_id = v_u;      -- rolled back below with everything else
    -- the account may already sit at the 10-team / 30-match caps (KF005 / KF006 fire before RLS is reached): clear its own follows
    -- inside this rolled-back subtransaction so the positive controls do not depend on how many it has
    DELETE FROM public.ktff_team_follows WHERE user_id = v_u;
    DELETE FROM public.ktff_match_follows WHERE user_id = v_u;

    v_step := 'guest claim refused';
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claims', v_cg, true);
    v_denied := false;
    BEGIN INSERT INTO public.ktff_team_follows (user_id, team_id, league_id) VALUES (v_u, v_team, v_lg);
    EXCEPTION WHEN insufficient_privilege THEN v_denied := true; END;
    IF NOT v_denied THEN RESET ROLE; RAISE EXCEPTION 'a guest claim inserted a team follow'; END IF;
    v_denied := false;
    BEGIN INSERT INTO public.ktff_match_follows (user_id, match_id) VALUES (v_u, v_match);
    EXCEPTION WHEN insufficient_privilege THEN v_denied := true; END;
    IF NOT v_denied THEN RESET ROLE; RAISE EXCEPTION 'a guest claim inserted a match follow'; END IF;
    v_denied := false;
    BEGIN INSERT INTO public.ktff_follow_settings (user_id, push_on) VALUES (v_u, false);
    EXCEPTION WHEN insufficient_privilege THEN v_denied := true; END;
    IF NOT v_denied THEN RESET ROLE; RAISE EXCEPTION 'a guest claim inserted a settings row'; END IF;
    -- an upsert (INSERT .. ON CONFLICT DO UPDATE) is the same INSERT policy
    v_denied := false;
    BEGIN INSERT INTO public.ktff_follow_settings (user_id, push_on) VALUES (v_u, false) ON CONFLICT (user_id) DO UPDATE SET push_on = excluded.push_on;
    EXCEPTION WHEN insufficient_privilege THEN v_denied := true; END;
    IF NOT v_denied THEN RESET ROLE; RAISE EXCEPTION 'a guest claim upserted a settings row'; END IF;

    v_step := 'account controls';
    PERFORM set_config('request.jwt.claims', v_cu, true);
    INSERT INTO public.ktff_team_follows (user_id, team_id, league_id) VALUES (v_u, v_team, v_lg);
    INSERT INTO public.ktff_match_follows (user_id, match_id) VALUES (v_u, v_match);
    INSERT INTO public.ktff_follow_settings (user_id, push_on) VALUES (v_u, false);
    IF (SELECT count(*) FROM public.ktff_team_follows WHERE team_id = v_team) IS DISTINCT FROM 1
       OR (SELECT count(*) FROM public.ktff_match_follows WHERE match_id = v_match) IS DISTINCT FROM 1
       OR (SELECT count(*) FROM public.ktff_follow_settings) IS DISTINCT FROM 1 THEN
      RESET ROLE; RAISE EXCEPTION 'CONTROL FAILED: the account cannot insert and read its own follows and settings row';
    END IF;

    v_step := 'guest update refused';
    PERFORM set_config('request.jwt.claims', v_cg, true);
    v_denied := false; v_rows := NULL;
    BEGIN
      UPDATE public.ktff_follow_settings SET push_on = true WHERE user_id = v_u;
      GET DIAGNOSTICS v_rows = ROW_COUNT;
      v_denied := v_rows = 0;
    EXCEPTION WHEN insufficient_privilege THEN v_denied := true; END;
    IF NOT v_denied THEN RESET ROLE; RAISE EXCEPTION 'a guest claim changed the settings row'; END IF;
    RESET ROLE;
    SELECT push_on INTO v_push FROM public.ktff_follow_settings WHERE user_id = v_u;
    IF v_push IS DISTINCT FROM false THEN RAISE EXCEPTION 'the guest update reached the settings row'; END IF;

    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claims', v_cu, true);
    UPDATE public.ktff_follow_settings SET push_on = true WHERE user_id = v_u;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows IS DISTINCT FROM 1 THEN RESET ROLE; RAISE EXCEPTION 'CONTROL FAILED: the account cannot update its own settings row'; END IF;
    RESET ROLE;
    SELECT push_on INTO v_push FROM public.ktff_follow_settings WHERE user_id = v_u;
    IF v_push IS DISTINCT FROM true THEN RAISE EXCEPTION 'CONTROL FAILED: the account update did not land'; END IF;

    v_step := 'own delete still works';
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claims', v_cu, true);
    DELETE FROM public.ktff_team_follows WHERE user_id = v_u AND team_id = v_team;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows IS DISTINCT FROM 1 THEN RESET ROLE; RAISE EXCEPTION 'CONTROL FAILED: the account cannot delete its own team follow'; END IF;
    RESET ROLE;

    RAISE EXCEPTION 'rollback checks' USING ERRCODE = 'AD001';
  EXCEPTION
    WHEN SQLSTATE 'AD001' THEN
      v_rolled := true;
    WHEN OTHERS THEN
      -- step, message and code only: a PostgreSQL DETAIL can quote a real row, and this text reaches the public Actions log
      RAISE EXCEPTION '20261285 test failed at [%]: % (SQLSTATE %)', v_step, SQLERRM, SQLSTATE;
  END;

  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  IF NOT v_rolled THEN RAISE EXCEPTION 'the verification subtransaction did not end in its rollback'; END IF;
  SELECT md5(coalesce((SELECT string_agg(t::text, '|' ORDER BY t.user_id, t.team_id) FROM public.ktff_team_follows t), '')
          || '#' || coalesce((SELECT string_agg(t::text, '|' ORDER BY t.user_id, t.match_id) FROM public.ktff_match_follows t), '')
          || '#' || coalesce((SELECT string_agg(t::text, '|' ORDER BY t.user_id) FROM public.ktff_follow_settings t), '')
          || '#' || coalesce((SELECT string_agg(t::text, '|' ORDER BY t.user_id, t.match_id, t.kind) FROM public.ktff_follow_no_token t), '')) INTO v_fp1;
  IF v_fp1 IS DISTINCT FROM v_fp0 THEN RAISE EXCEPTION 'the verification writes survived their rollback'; END IF;
  IF EXISTS (SELECT 1 FROM public.ktff_fixtures WHERE match_id = v_match) OR EXISTS (SELECT 1 FROM public.ktff_standings WHERE team_id = v_team) THEN
    RAISE EXCEPTION 'the test fixtures survived their rollback';
  END IF;

  RAISE NOTICE 'ktff follow accounts-only verified: 3 own-row policies on each follow table, the four write policies refuse a guest claim (insert, upsert, update) beside an account that succeeds, no guest row remains, anon has no privilege, test writes rolled back';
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
VALUES ('20261285_ktff_follow_accounts_only.sql', '92fda1efb29d98168e493da9b4bae5c8c7d0a98322083031decbc0cc525e0033')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;
NOTIFY pgrst, 'reload schema';

-- ─── Verification after applying (read-only, run alone) ─────────────────────
--   verify_schema QUERY 1: the 20261285_ktff_follow_accounts_only rows read OK.
