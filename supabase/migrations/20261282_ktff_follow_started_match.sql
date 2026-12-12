-- ═══════════════════════════════════════════════════════════════════════════
-- 20261282 — Canlı Skor follow: a match that has kicked off but has no score yet can still be followed
-- ═══════════════════════════════════════════════════════════════════════════
--
-- WHY (Berke)
--   A person may bell a match that already kicked off and has no score yet, to get the RESULT push (there is no reminder for it: the
--   reminder window is 15-75 minutes BEFORE kick-off). Today the BEFORE INSERT guard on ktff_match_follows refuses it with KF004
--   ("match already started") the moment kickoff_at <= now().
--
-- WHAT THIS FILE DOES
--   CREATE OR REPLACE public.ktff_match_follow_guard() with the 20261275 body, one condition changed: KF004 now fires only when the kick-off is
--   MORE THAN 3 DAYS ago (kickoff_at < now() - interval '3 days'), the same window ktff_follow_due_at (kickoff_at >= p_now - interval '3 days')
--   and plan.ts (RESULT_KICKOFF_MAX_DAYS = 3) use for a result push: a follow older than that could never be answered. The 00:00 "time not
--   fixed" and the NULL kick-off exemptions, KF002, KF003 (already scored), KF006 (30 matches), the advisory lock, the 42501 foreign-id check,
--   created_at := now(), INVOKER, owner, search_path and grants are exactly as in 20261275. Only the COMMENT is updated.
--   No table, policy, column, trigger or grant changes. ktff_follow_due_at and the sender (plan.ts) need no change: a follow made after
--   kick-off and before scored_at has created_at < scored_at, so the result branch (m.created_at < f.scored_at) covers it; one made after
--   scored_at gets KF003 here (a scored match is refused before the date is looked at).
--
-- WHO CAN DO WHAT AFTER THIS FILE (no RLS change)
--   Unchanged: a signed-in person, a guest included, can insert, read and delete only their own ktff_match_follows rows (3 policies, all TO
--   authenticated, 20261275); nobody can update a row; anon has nothing; service_role reads them (the sender). The trigger function is
--   not callable by anon, authenticated or PUBLIC. New: a followable match includes one that kicked off up to 3 days ago and is still unscored.
--
-- WHAT THE PREFLIGHT REFUSES ON (nothing applied)
--   20261275_ktff_follow.sql not recorded in schema_migrations_applied; the function missing, or not LANGUAGE plpgsql returning trigger,
--   INVOKER, owned by postgres, with proconfig exactly {"search_path=public, pg_temp"}; its body not equal to the 20261275 body (text between
--   the $fn$ markers, verbatim); the BEFORE INSERT row trigger missing from ktff_match_follows; anon / authenticated / PUBLIC holding EXECUTE.
--   A second apply refuses because the body no longer matches. It snapshots the EXECUTE grants and compares them after.
--
-- ASSERTIONS AFTER THE CHANGE (inside the transaction; any failure rolls everything back)
--   The new body equals the old body with exactly the one reviewed block replaced (so nothing else moved); the old test is gone and the
--   3-day test is there; KF002/KF003/KF004/KF006, the lock, 42501, created_at := now(), 00:00 and RETURN NEW-before-KF002 are all still
--   there; flags, owner, language, search_path and EXECUTE grants identical to before; the trigger is still attached; the comment is the new one.
--   Public logs: only true/false and flags are printed, no ids, e-mails or counts of users.
--
-- Apply: dry first, then -f apply=true after Berke's go. Rollback: CREATE OR REPLACE the function again with the 20261275 body.
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ─── Preflight: print the live state, refuse on any surprise ────────────────
DO $$
DECLARE
  v_oid   oid := to_regprocedure('public.ktff_match_follow_guard()');
  v_eq    boolean;
  v_acl   text;
  v_old   constant text := $old$
DECLARE
  f record;
BEGIN
  IF (select auth.uid()) IS NOT NULL AND NEW.user_id IS DISTINCT FROM (select auth.uid()) THEN
    RAISE EXCEPTION 'new row violates row-level security policy for table "ktff_match_follows"' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ktff_match_follows:' || NEW.user_id::text, 0));
  IF EXISTS (SELECT 1 FROM public.ktff_match_follows m WHERE m.user_id = NEW.user_id AND m.match_id = NEW.match_id) THEN
    RETURN NEW;
  END IF;
  SELECT x.home_score, x.away_score, x.match_local, x.kickoff_at INTO f FROM public.ktff_fixtures x WHERE x.match_id = NEW.match_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ktff_follow: unknown match' USING ERRCODE = 'KF002', HINT = 'skip this row: the match is not in the fixtures';
  END IF;
  IF nullif(btrim(coalesce(f.home_score, '')), '') IS NOT NULL AND nullif(btrim(coalesce(f.away_score, '')), '') IS NOT NULL THEN
    RAISE EXCEPTION 'ktff_follow: match already scored' USING ERRCODE = 'KF003', HINT = 'skip this row: the result is in';
  END IF;
  -- 00:00 is KTFF's "kick-off not fixed yet" (screens/LiveScoresScreen.js): allowed, like a NULL kick-off.
  IF f.kickoff_at IS NOT NULL AND f.kickoff_at <= now() AND coalesce(f.match_local, '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2} 00:00' THEN
    RAISE EXCEPTION 'ktff_follow: match already started' USING ERRCODE = 'KF004', HINT = 'skip this row: the kick-off has passed';
  END IF;
  IF (SELECT count(*) FROM public.ktff_match_follows m WHERE m.user_id = NEW.user_id) >= 30 THEN
    RAISE EXCEPTION 'ktff_follow: match limit reached' USING ERRCODE = 'KF006', HINT = 'at most 30 followed matches per person';
  END IF;
  NEW.created_at := now();
  RETURN NEW;
END;
$old$;
BEGIN
  IF to_regclass('public.ktff_match_follows') IS NULL OR to_regclass('public.ktff_fixtures') IS NULL OR to_regclass('public.schema_migrations_applied') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: ktff_match_follows, ktff_fixtures or schema_migrations_applied is missing. Nothing applied.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261275_ktff_follow.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261275_ktff_follow.sql is not recorded as applied. Nothing applied.';
  END IF;
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'REFUSING: public.ktff_match_follow_guard() is missing. Nothing applied.';
  END IF;

  SELECT p.prosrc = v_old INTO v_eq FROM pg_proc p WHERE p.oid = v_oid;
  RAISE NOTICE 'ktff_match_follow_guard(): secdef %, owner %, proconfig %, language %, returns %, body equals the 20261275 body: %',
    (SELECT p.prosecdef FROM pg_proc p WHERE p.oid = v_oid), (SELECT pg_get_userbyid(p.proowner) FROM pg_proc p WHERE p.oid = v_oid),
    (SELECT p.proconfig::text FROM pg_proc p WHERE p.oid = v_oid),
    (SELECT l.lanname FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang WHERE p.oid = v_oid), (SELECT p.prorettype::regtype FROM pg_proc p WHERE p.oid = v_oid), v_eq;
  IF NOT COALESCE(v_eq, false) THEN
    RAISE EXCEPTION 'REFUSING: the live ktff_match_follow_guard() body is not the 20261275 body (already changed, or drifted). Nothing applied.';
  END IF;
  IF NOT COALESCE((SELECT NOT p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig = ARRAY['search_path=public, pg_temp']
                          AND p.prorettype = 'trigger'::regtype AND p.prolang = (SELECT l.oid FROM pg_language l WHERE l.lanname = 'plpgsql')
                     FROM pg_proc p WHERE p.oid = v_oid), false) THEN
    RAISE EXCEPTION 'REFUSING: ktff_match_follow_guard() is not a postgres-owned plpgsql SECURITY INVOKER trigger function with search_path public, pg_temp. Nothing applied.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger tg WHERE NOT tg.tgisinternal AND tg.tgrelid = to_regclass('public.ktff_match_follows') AND tg.tgname = 'ktff_match_follow_guard'
                    AND tg.tgfoid = v_oid AND (tg.tgtype & 3) = 3 AND (tg.tgtype & 4) = 4) THEN
    RAISE EXCEPTION 'REFUSING: the BEFORE INSERT row trigger ktff_match_follow_guard on ktff_match_follows is missing or points elsewhere. Nothing applied.';
  END IF;
  IF has_function_privilege('anon', v_oid, 'EXECUTE') OR has_function_privilege('authenticated', v_oid, 'EXECUTE')
     OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = v_oid AND a.grantee = 0) THEN
    RAISE EXCEPTION 'REFUSING: anon, authenticated or PUBLIC can EXECUTE ktff_match_follow_guard(). Nothing applied.';
  END IF;

  SELECT COALESCE(string_agg(CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END || ':' || a.privilege_type || CASE WHEN a.is_grantable THEN '+grant' ELSE '' END,
                             ', ' ORDER BY CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END, a.privilege_type), 'none')
    INTO v_acl
    FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = v_oid;
  RAISE NOTICE 'ktff_match_follow_guard() EXECUTE / ACL snapshot before: %', v_acl;
  PERFORM set_config('kmg.acl', v_acl, true);
  RAISE NOTICE 'preflight clean';
END $$;

-- ─── The change ─────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.ktff_match_follow_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $fn$
DECLARE
  f record;
BEGIN
  IF (select auth.uid()) IS NOT NULL AND NEW.user_id IS DISTINCT FROM (select auth.uid()) THEN
    RAISE EXCEPTION 'new row violates row-level security policy for table "ktff_match_follows"' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ktff_match_follows:' || NEW.user_id::text, 0));
  IF EXISTS (SELECT 1 FROM public.ktff_match_follows m WHERE m.user_id = NEW.user_id AND m.match_id = NEW.match_id) THEN
    RETURN NEW;
  END IF;
  SELECT x.home_score, x.away_score, x.match_local, x.kickoff_at INTO f FROM public.ktff_fixtures x WHERE x.match_id = NEW.match_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ktff_follow: unknown match' USING ERRCODE = 'KF002', HINT = 'skip this row: the match is not in the fixtures';
  END IF;
  IF nullif(btrim(coalesce(f.home_score, '')), '') IS NOT NULL AND nullif(btrim(coalesce(f.away_score, '')), '') IS NOT NULL THEN
    RAISE EXCEPTION 'ktff_follow: match already scored' USING ERRCODE = 'KF003', HINT = 'skip this row: the result is in';
  END IF;
  -- 00:00 is KTFF's "kick-off not fixed yet" (screens/LiveScoresScreen.js): allowed, like a NULL kick-off.
  -- 20261282: a match that kicked off and has no score yet may still be followed (the bell gives the RESULT push, never a reminder), for
  -- as long as a result push can still be sent: kick-off within 3 days (ktff_follow_due_at, plan.ts RESULT_KICKOFF_MAX_DAYS).
  IF f.kickoff_at IS NOT NULL AND f.kickoff_at < now() - interval '3 days' AND coalesce(f.match_local, '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2} 00:00' THEN
    RAISE EXCEPTION 'ktff_follow: match already started' USING ERRCODE = 'KF004', HINT = 'skip this row: the kick-off has passed';
  END IF;
  IF (SELECT count(*) FROM public.ktff_match_follows m WHERE m.user_id = NEW.user_id) >= 30 THEN
    RAISE EXCEPTION 'ktff_follow: match limit reached' USING ERRCODE = 'KF006', HINT = 'at most 30 followed matches per person';
  END IF;
  NEW.created_at := now();
  RETURN NEW;
END;
$fn$;
COMMENT ON FUNCTION public.ktff_match_follow_guard() IS
  'BEFORE INSERT on ktff_match_follows: foreign id -> 42501; advisory lock per person; an existing row passes untouched; KF002 unknown match; KF003 already scored; KF004 kick-off MORE THAN 3 DAYS ago (a started, unscored match within 3 days is allowed, as are NULL and 00:00); KF006 at 30 matches; created_at = now(). 20261282 (was: any passed kick-off, 20261275).';

-- ─── Assertions: the new state, derived from what is live ───────────────────
DO $$
DECLARE
  v_oid  oid := to_regprocedure('public.ktff_match_follow_guard()');
  v_src  text;
  v_blk_old constant text := $b1$  -- 00:00 is KTFF's "kick-off not fixed yet" (screens/LiveScoresScreen.js): allowed, like a NULL kick-off.
  IF f.kickoff_at IS NOT NULL AND f.kickoff_at <= now() AND coalesce(f.match_local, '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2} 00:00' THEN
$b1$;
  v_blk_new constant text := $b2$  -- 00:00 is KTFF's "kick-off not fixed yet" (screens/LiveScoresScreen.js): allowed, like a NULL kick-off.
  -- 20261282: a match that kicked off and has no score yet may still be followed (the bell gives the RESULT push, never a reminder), for
  -- as long as a result push can still be sent: kick-off within 3 days (ktff_follow_due_at, plan.ts RESULT_KICKOFF_MAX_DAYS).
  IF f.kickoff_at IS NOT NULL AND f.kickoff_at < now() - interval '3 days' AND coalesce(f.match_local, '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2} 00:00' THEN
$b2$;
  v_old  constant text := $old$
DECLARE
  f record;
BEGIN
  IF (select auth.uid()) IS NOT NULL AND NEW.user_id IS DISTINCT FROM (select auth.uid()) THEN
    RAISE EXCEPTION 'new row violates row-level security policy for table "ktff_match_follows"' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ktff_match_follows:' || NEW.user_id::text, 0));
  IF EXISTS (SELECT 1 FROM public.ktff_match_follows m WHERE m.user_id = NEW.user_id AND m.match_id = NEW.match_id) THEN
    RETURN NEW;
  END IF;
  SELECT x.home_score, x.away_score, x.match_local, x.kickoff_at INTO f FROM public.ktff_fixtures x WHERE x.match_id = NEW.match_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ktff_follow: unknown match' USING ERRCODE = 'KF002', HINT = 'skip this row: the match is not in the fixtures';
  END IF;
  IF nullif(btrim(coalesce(f.home_score, '')), '') IS NOT NULL AND nullif(btrim(coalesce(f.away_score, '')), '') IS NOT NULL THEN
    RAISE EXCEPTION 'ktff_follow: match already scored' USING ERRCODE = 'KF003', HINT = 'skip this row: the result is in';
  END IF;
  -- 00:00 is KTFF's "kick-off not fixed yet" (screens/LiveScoresScreen.js): allowed, like a NULL kick-off.
  IF f.kickoff_at IS NOT NULL AND f.kickoff_at <= now() AND coalesce(f.match_local, '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2} 00:00' THEN
    RAISE EXCEPTION 'ktff_follow: match already started' USING ERRCODE = 'KF004', HINT = 'skip this row: the kick-off has passed';
  END IF;
  IF (SELECT count(*) FROM public.ktff_match_follows m WHERE m.user_id = NEW.user_id) >= 30 THEN
    RAISE EXCEPTION 'ktff_follow: match limit reached' USING ERRCODE = 'KF006', HINT = 'at most 30 followed matches per person';
  END IF;
  NEW.created_at := now();
  RETURN NEW;
END;
$old$;
  v_acl  text;
BEGIN
  SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = v_oid;
  RAISE NOTICE 'live body = 20261275 body with exactly the reviewed block replaced: %', v_src = replace(v_old, v_blk_old, v_blk_new);
  IF v_src IS DISTINCT FROM replace(v_old, v_blk_old, v_blk_new) OR v_src = v_old THEN
    RAISE EXCEPTION 'ktff_match_follow_guard(): the live body is not the 20261275 body with exactly the one block replaced';
  END IF;
  IF strpos(v_src, 'f.kickoff_at <= now()') > 0 OR strpos(v_src, 'f.kickoff_at < now() - interval ''3 days''') = 0 THEN
    RAISE EXCEPTION 'ktff_match_follow_guard(): the 3-day rule is not the only kick-off test';
  END IF;
  IF NOT (strpos(v_src, '''KF002''') > 0 AND strpos(v_src, '''KF003''') > 0 AND strpos(v_src, '''KF004''') > 0 AND strpos(v_src, '''KF006''') > 0 AND strpos(v_src, '>= 30') > 0
          AND strpos(v_src, 'pg_advisory_xact_lock') > 0 AND strpos(v_src, '''42501''') > 0 AND strpos(v_src, 'NEW.created_at := now()') > 0
          AND strpos(v_src, '00:00') > 0 AND strpos(v_src, 'RETURN NEW') < strpos(v_src, '''KF002''')
          AND strpos(v_src, '''KF003''') < strpos(v_src, '''KF004''') AND strpos(v_src, '''KF004''') < strpos(v_src, '''KF006''')) THEN
    RAISE EXCEPTION 'ktff_match_follow_guard(): a guard branch is missing or out of order';
  END IF;
  IF NOT COALESCE((SELECT NOT p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig = ARRAY['search_path=public, pg_temp']
                          AND p.prorettype = 'trigger'::regtype AND p.prolang = (SELECT l.oid FROM pg_language l WHERE l.lanname = 'plpgsql')
                     FROM pg_proc p WHERE p.oid = v_oid), false) THEN
    RAISE EXCEPTION 'ktff_match_follow_guard(): flags, owner, language or search_path changed';
  END IF;
  SELECT COALESCE(string_agg(CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END || ':' || a.privilege_type || CASE WHEN a.is_grantable THEN '+grant' ELSE '' END,
                             ', ' ORDER BY CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END, a.privilege_type), 'none')
    INTO v_acl
    FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = v_oid;
  IF v_acl IS DISTINCT FROM current_setting('kmg.acl', true) THEN
    RAISE EXCEPTION 'the EXECUTE grants of ktff_match_follow_guard() changed';
  END IF;
  IF has_function_privilege('anon', v_oid, 'EXECUTE') OR has_function_privilege('authenticated', v_oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'anon or authenticated can EXECUTE ktff_match_follow_guard()';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger tg WHERE NOT tg.tgisinternal AND tg.tgrelid = to_regclass('public.ktff_match_follows') AND tg.tgname = 'ktff_match_follow_guard'
                    AND tg.tgfoid = v_oid AND (tg.tgtype & 3) = 3 AND (tg.tgtype & 4) = 4) THEN
    RAISE EXCEPTION 'the BEFORE INSERT row trigger is no longer attached';
  END IF;
  IF NOT COALESCE((SELECT strpos(obj_description(v_oid, 'pg_proc'), '20261282') > 0 AND strpos(obj_description(v_oid, 'pg_proc'), '3 DAYS') > 0), false) THEN
    RAISE EXCEPTION 'the function comment was not updated';
  END IF;
  RAISE NOTICE 'assertions true: only the kick-off test changed (now > 3 days ago), every other guard branch, flags, owner, search_path, grants and the trigger unchanged';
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
VALUES ('20261282_ktff_follow_started_match.sql', '811b81a3c1032a514c3ad757474f54afcab116e5a15de15f95c7c8736cd2970a')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

-- ─── Verification after applying (read-only, run alone) ─────────────────────
--   verify_schema QUERY 1: the 20261275_ktff_follow functions row still reads OK (it only checks KF004 is present).
--
-- ─── Rollback ───────────────────────────────────────────────────────────────
--   CREATE OR REPLACE public.ktff_match_follow_guard() again with the 20261275 body (the text between the $old$ markers in the preflight).
--   Not wanted: it makes a started match unfollowable again.
