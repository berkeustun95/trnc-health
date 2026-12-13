-- ═══════════════════════════════════════════════════════════════════════════
-- 20261286 — hidden_at / hidden_reason on 8 tables can be changed only by the admin RPCs and the report auto-hide, never by a direct API write
-- ═══════════════════════════════════════════════════════════════════════════
--
-- THE HOLE THIS CLOSES
--   Today an ADMIN session (an admin client, an old admin build, a stolen admin token) can PATCH hidden_at / hidden_reason straight onto a
--   review, question, answer, message, facility, place, vehicle (and, on a re-opened column grant, a listing): the legacy guards let every
--   admin through, and a few let a NON-admin through too once three people have reported the row (guard_moderation_columns permits the
--   visible -> 'auto_reports' move for any session). A direct write leaves no private.admin_audit row, skips the report bookkeeping that
--   admin_moderate_report does in one transaction, and for an old client it is how content was hidden before the RPC existed.
--   This file refuses every API session; the server paths below stay.
--
-- WHAT THIS FILE DOES (Berke, 2026-12-13; binding)
--   1. private.guard_hidden_via_rpc() + one trigger per table, named a_hidden_via_rpc_<table> (BEFORE UPDATE OF hidden_at, hidden_reason,
--      FOR EACH ROW) on reviews, questions, answers, messages, facilities, places, vehicles and marketplace_listings. When hidden_at OR
--      hidden_reason CHANGES (IS DISTINCT FROM) and current_user is 'authenticated' or 'anon' (an API session; a guest IS the authenticated
--      role) it raises HIDE_VIA_RPC (SQLSTATE P0001). SECURITY INVOKER on purpose, like 20261278 / 20261284: a DEFINER trigger function would
--      run as its owner and never fire. Inside the SECURITY DEFINER functions below current_user IS postgres, so they pass; so do migrations,
--      cron and the SQL runner (postgres) and service-key jobs (service_role).
--   2. An UNCHANGED value passes. The trigger fires whenever the column is named in the SET list and an app that saves the whole row
--      (every version since the columns were added) keeps working: `SET hidden_at = hidden_at, hidden_reason = hidden_reason` is not a change.
--   3. public.admin_set_listing_hidden(uuid, boolean) is replaced (CREATE OR REPLACE, same signature, same return type void, SECURITY
--      DEFINER, owner postgres, same REVOKE / GRANT, ADMIN_ONLY / NO_SUCH_LISTING, the app.trusted_marketplace on/off pair and the
--      coalesce(hidden_at, now()) behaviour all kept) and now ALSO writes a private.admin_audit row: action 'listing_hide' or
--      'listing_restore', target_kind 'listing', target_ref = the listing id, detail {"hidden": true|false}. No PII. search_path is now empty
--      (every name in the body is schema-qualified; the preflight checks that no trigger on marketplace_listings would inherit it).
--      Consequence, said plainly: a listing moderated THROUGH admin_moderate_report now writes TWO audit rows (moderate_report on the
--      report, and listing_hide / listing_restore on the listing). admin_moderate_report itself is not touched.
--   4. EVERY existing guard stays exactly as it is (guard_moderation_columns triggers, guard_*_soft_delete, msg_40_immutable, the place /
--      vehicle / facility guards, mkt_30_update_guard, the marketplace trusted flag). This file only puts a stricter rule in FRONT of them.
--      auto_hide_reported_content() (the AFTER INSERT trigger on content_reports) and admin_moderate_report() are not touched; a hash of
--      their bodies and of every pre-existing trigger on the 8 tables is taken in the preflight and compared at the end.
--
-- WHO CAN CHANGE hidden_at / hidden_reason AFTER THIS FILE (per table; the same rule on all eight)
--   reviews, questions, answers, messages, facilities, places, vehicles, marketplace_listings:
--     * Anon, authenticated customers, guests, providers, the author / owner / submitter, and ADMINS through the API: nobody. A direct
--       change by any of them gets HIDE_VIA_RPC. An old admin build that still PATCHes shows that raw text (decided: no app / i18n change).
--       Two refusals come earlier than the trigger and are unchanged: marketplace_listings has no client UPDATE grant on the two columns
--       (a direct write meets 'permission denied', 42501), and answers / messages have no author UPDATE policy (the write touches 0 rows).
--       The self-test shows the trigger itself bites there too, behind a re-opened door that it rolls back.
--     * public.admin_moderate_report(uuid, text, text) (20261272:161-292): hides AND restores review, question, answer, facility, place,
--       message and vehicle with its own UPDATEs, and listings through admin_set_listing_hidden. Admin only, audited, one transaction.
--     * public.admin_set_listing_hidden(uuid, boolean) (20261183, replaced here): admin only; hides and restores a listing; now audited.
--     * public.auto_hide_reported_content() (the report trigger, DEFINER): three distinct reporters hide a review / question / answer /
--       facility / place / vehicle; ONE report hides a listing. It hides only (it has no restore).
--     * Migrations, cron and the SQL runner (postgres), service_role: not API sessions, they pass (service_role still meets the legacy
--       guards that read the JWT, as before).
--   Reads are untouched: the columns stay visible exactly as before (the hide policies, the admin lists, the owner banners).
--
-- TRIGGER ORDER (BEFORE UPDATE triggers fire alphabetically by name; derived live and printed before and after by the blocks below)
--   a_hidden_via_rpc_<table> sorts BEFORE every pre-existing trigger name on all eight tables (all of them start with c, e, f, g, m, p or
--   v), so a client's direct hide meets HIDE_VIA_RPC FIRST, for an admin and for an author alike, ahead of the old texts
--   ('hidden_at / hidden_reason are admin-only', 'facilities: ...', MARKETPLACE_SERVER_ONLY, VEHICLE_FIELD_LOCKED, MESSAGE_IMMUTABLE).
--   Read from the repo's migrations (the live catalog is the authority; the assertion block prints it and asserts first place):
--     reviews:     a_hidden_via_rpc_reviews > guard_review_moderation > guard_review_soft_delete
--     questions:   a_hidden_via_rpc_questions > guard_question_moderation > guard_question_soft_delete
--     answers:     a_hidden_via_rpc_answers > guard_answer_moderation
--     messages:    a_hidden_via_rpc_messages > msg_40_immutable
--     facilities:  a_hidden_via_rpc_facilities > check_facility_content > facilities_guard_owner_update > facilities_guard_update > guard_facility_moderation
--                  (facilities_guard_update is a LIVE trigger the repo's trigger capture never recorded: 20260802:2-3; the assertion block prints what is really there)
--     places:      a_hidden_via_rpc_places > check_place_content > guard_place_moderation > places_guard_official_visit > places_guard_source > places_guard_update
--     vehicles:    a_hidden_via_rpc_vehicles > guard_vehicle_moderation > vehicles_guard
--     marketplace_listings: a_hidden_via_rpc_marketplace_listings > mkt_30_update_guard
--   A later trigger that CHANGES NEW.hidden_at (a guard that restores OLD, say) is not seen by this one: the comparison is made at this
--   trigger's own place in the chain. The preflight therefore refuses if any BEFORE UPDATE trigger on the 8 tables runs a function that
--   assigns NEW.hidden_at / NEW.hidden_reason, except the one known and read case (public.vehicles_guard, INVOKER, assigns them only in its
--   INSERT branch for client inserts: the preflight asserts the assignment sits between IF TG_OP = 'INSERT' and ELSIF is_admin()).
--
-- THE DERIVED PREFLIGHT (aborts before any change; nothing applied)
--   Every function or procedure in a non-system schema whose source ASSIGNS hidden_at / hidden_reason of these tables (UPDATE <table> SET ...
--   incl. the tuple form, ON CONFLICT DO UPDATE SET, a dynamic EXECUTE naming them, NEW.hidden_x := ..., or = at the start of a statement; a
--   comparison, a WHERE clause or an IS DISTINCT FROM is not a match; matched on prosrc, not pg_get_functiondef which carries comments) is
--   listed, and the set must be EXACTLY (derived from the repo's latest function bodies, file:line):
--     public.admin_moderate_report          (20261272:161)   DEFINER  the UPDATE-per-type moderation RPC
--     public.admin_set_listing_hidden       (20261183:431)   DEFINER  the listing hide / restore RPC (replaced by this file)
--     public.auto_hide_reported_content     (20261183:613)   DEFINER  report trigger: 3 reporters hide, one report hides a listing
--     public.check_ugc_on_insert            (20260718_capture_3:140)  DEFINER, BEFORE INSERT only: NEW.hidden_x := NULL for non-admin inserts
--     public.marketplace_listing_insert_guard (20261190:108) DEFINER, BEFORE INSERT only: forces hidden_x NULL
--     public.vehicles_guard                 (20261165:331)   INVOKER (!), INSERT branch only: NEW.hidden_x := NULL for client inserts
--   Every UPDATE-type writer (UPDATE ... SET / ON CONFLICT / EXECUTE) must be SECURITY DEFINER with an owner that is not authenticated or
--   anon. The three NEW-assignment functions are all trigger functions that only run on INSERT (vehicles_guard's INVOKER status is the one
--   exception to "writers are DEFINER": it can only force a value to NULL at insert time and only for a client, and the self-test shows a
--   client UPDATE cannot unhide a vehicle). guard_moderation_columns, guard_owner_soft_delete, guard_message_immutable, the place and
--   facility guards and mkt_30's marketplace_listing_update_guard only COMPARE NEW and OLD: they are not writers.
--   Not covered, said plainly: a function that writes the columns through some construct this regex does not recognise; the H tokens in
--   verify_schema.sql re-derive the same set after the apply.
--
-- THE INSERT PATH (report only; this file adds no INSERT guard)
--   The preflight PRINTS, per table, the permissive INSERT / DELETE / ALL policies and the BEFORE INSERT triggers. From the repo:
--   reviews / questions / answers / messages (check_ugc_on_insert) and marketplace_listings (mkt_10) and vehicles (vehicles_guard) blank
--   hidden_at / hidden_reason on a client INSERT; facilities and places do NOT (a client insert of its OWN row may carry hidden_at: it
--   hides its own new row, harmless, and it is a NEW row, not an unhide of an old one). A hidden row cannot be deleted and re-created by a
--   client: there is no permissive DELETE policy for a client on any of the 8 tables (soft delete is an UPDATE of deleted_at; facilities /
--   places DELETE is admin-only; messages and listings have none), and no client code upserts these tables. delete_own_account (DEFINER)
--   removes a user's own content with the account, which is not an unhide.
--
-- THE SELF-TEST (inside the transaction; the sentinel raise rolls EVERYTHING it does back)
--   It fabricates its own temporary accounts in auth.users (an admin, two customers, a guest, a provider, three reporters; random ids,
--   e-mails @example.invalid, never printed) and its own content: a facility, review, two questions, answer, place, conversation + message,
--   vehicle and marketplace listing, plus reports about them. No real row is borrowed. Output: step numbers, labels and codes only.
--   Per table: a direct hide AND a direct unhide by an admin and by the author / owner (or provider, where that is the realistic writer)
--   are refused with HIDE_VIA_RPC (PERM on the listing's column grant, 0 rows where the author has no UPDATE policy), each followed by a
--   read as postgres that the row did not change; guest and anon write nothing; positive controls: an UNCHANGED whole-row write by the
--   author and by an admin succeeds; postgres and service_role (where it holds UPDATE) change the columns; admin_moderate_report hides
--   AND restores each of its 7 direct types and the listing type (two audit rows each for the listing); admin_set_listing_hidden hides and
--   restores and writes listing_hide / listing_restore rows (and ADMIN_ONLY / NO_SUCH_LISTING still hold, with no audit row for a miss);
--   auto-hide: 2 reporters leave a question visible, the 3rd hides it; ONE report hides a listing. A rolled-back backup re-opens the anon
--   door on reviews and the listing's column grant: the trigger then bites on its own (HIDE_VIA_RPC) and the unchanged write passes.
--   Planted break (rolled back, runs last): the guard re-created without its RAISE, and the very statement refused at the start succeeds.
--   Residue: before / after probe over every fabricated id across 14 tables, non-zero inside (positive control; notifications has none,
--   nothing here writes one), zero after; ACL / policy fingerprints of the 8 tables unchanged; the guard's body is the created one.
--   A fixture the live schema refuses (a column added since the repo's last DDL) aborts the whole file cleanly: nothing is applied.
--
-- No notification writer is added: the 1066_notification_type writer count is NOT changed.
-- Public logs: no ids, e-mails, names or counts of users are printed.
-- Apply: dry first, then -f apply=true after Berke's go.
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ─── Preflight: print the live state, refuse on any surprise ────────────────
DO $$
DECLARE
  v_tbls  text[] := ARRAY['reviews', 'questions', 'answers', 'messages', 'facilities', 'places', 'vehicles', 'marketplace_listings'];
  t       text;
  v_n     int;
  v_ws    text;
  v_bad   text;
  v_names text;
  v_set   text[];
  v_pos0  int;
  v_pos1  int;
  v_pos2  int;
  v_pos3  int;
  -- the writer shapes, run on prosrc (the body only). UPDATE [ONLY] [public.]<table> [[AS] alias] SET .. hidden_x = .. (the SET list stops at WHERE) or the tuple form,
  -- ON CONFLICT ... DO UPDATE SET hidden_x = ..., dynamic SQL (EXECUTE ... naming hidden_x), NEW.hidden_x := ... (or = ... at the start of a statement; a comparison never matches).
  -- Same text as the H token in verify_schema.sql (20261286 writer set).
  v_w constant text := '\mupdate\s+(only\s+)?(public\.)?"?(reviews|questions|answers|messages|facilities|places|vehicles|marketplace_listings)"?(\s+(as\s+)?\w+)?\s+set\s+(\(\s*[^)]*\m(hidden_at|hidden_reason)\M|((?!\mwhere\M)[^;])*\m(hidden_at|hidden_reason)\s*=)|\mdo\s+update\s+set\s+((?!\mwhere\M)[^;])*\m(hidden_at|hidden_reason)\s*=|\mexecute\M[^;]*\m(hidden_at|hidden_reason)\M|\mnew\.(hidden_at|hidden_reason)\s*:=|(^|;|\mthen|\melse|\mbegin|\mloop)\s*new\.(hidden_at|hidden_reason)\s*=';
  -- the NEW-assignment half of the same shapes (trigger functions)
  v_nw constant text := '\mnew\.(hidden_at|hidden_reason)\s*:=|(^|;|\mthen|\melse|\mbegin|\mloop)\s*new\.(hidden_at|hidden_reason)\s*=';
BEGIN
  IF to_regclass('public.profiles') IS NULL OR to_regclass('auth.users') IS NULL OR to_regclass('private.admin_audit') IS NULL
     OR to_regclass('public.content_reports') IS NULL OR to_regclass('public.notifications') IS NULL OR to_regnamespace('private') IS NULL
     OR to_regclass('public.conversations') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: a table or schema this file needs is missing. Nothing applied.';
  END IF;
  FOREACH t IN ARRAY v_tbls LOOP
    IF to_regclass('public.' || t) IS NULL THEN
      RAISE EXCEPTION 'REFUSING: public.% is missing. Nothing applied.', t;
    END IF;
    IF (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = t AND column_name IN ('hidden_at', 'hidden_reason', 'id')) <> 3 THEN
      RAISE EXCEPTION 'REFUSING: public.% lacks hidden_at / hidden_reason / id. Nothing applied.', t;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = to_regclass('public.' || t) AND tgname = 'a_hidden_via_rpc_' || t) THEN
      RAISE EXCEPTION 'REFUSING: this file''s trigger on public.% already exists. Nothing applied.', t;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name IN ('id', 'role', 'display_name', 'date_of_birth', 'terms_version')) <> 5 THEN
    RAISE EXCEPTION 'REFUSING: public.profiles lacks a column the self-test sets. Nothing applied.';
  END IF;
  IF to_regprocedure('private.guard_hidden_via_rpc()') IS NOT NULL OR EXISTS (SELECT 1 FROM pg_proc p WHERE p.proname = 'guard_hidden_via_rpc') THEN
    RAISE EXCEPTION 'REFUSING: this file''s guard function already exists. Nothing applied.';
  END IF;

  -- the three server paths exist, DEFINER, owned by postgres
  IF (SELECT count(*) FROM pg_proc p
       WHERE p.oid IN (to_regprocedure('public.admin_moderate_report(uuid,text,text)'), to_regprocedure('public.admin_set_listing_hidden(uuid,boolean)'),
                       to_regprocedure('public.auto_hide_reported_content()'))
         AND p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres') <> 3 THEN
    RAISE EXCEPTION 'REFUSING: admin_moderate_report / admin_set_listing_hidden / auto_hide_reported_content is missing or not a postgres-owned SECURITY DEFINER function. Nothing applied.';
  END IF;
  IF (SELECT p.prorettype FROM pg_proc p WHERE p.oid = to_regprocedure('public.admin_set_listing_hidden(uuid,boolean)')) IS DISTINCT FROM 'void'::regtype THEN
    RAISE EXCEPTION 'REFUSING: admin_set_listing_hidden does not return void (the replacement keeps the return type). Nothing applied.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = to_regclass('public.content_reports') AND NOT tgisinternal AND tgenabled <> 'D'
                  AND tgfoid = to_regprocedure('public.auto_hide_reported_content()')) THEN
    RAISE EXCEPTION 'REFUSING: no enabled trigger on content_reports runs auto_hide_reported_content(). Nothing applied.';
  END IF;

  -- the derived writer set, printed
  SELECT count(*), COALESCE(string_agg(n.nspname || '.' || p.proname || CASE WHEN p.prosecdef THEN ' [DEFINER, owner ' ELSE ' [INVOKER, owner ' END || pg_get_userbyid(p.proowner) || ']', ', ' ORDER BY n.nspname, p.proname), 'none')
    INTO v_n, v_ws
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname NOT LIKE 'pg\_%' AND n.nspname <> 'information_schema' AND p.prokind IN ('f', 'p')
     AND p.prolang IN (SELECT l.oid FROM pg_language l WHERE l.lanname IN ('plpgsql', 'sql'))
     AND p.prosrc ILIKE '%hidden_%' AND p.prosrc ~* v_w;
  RAISE NOTICE 'functions that write hidden_at / hidden_reason (%): %', v_n, v_ws;
  -- every UPDATE-type writer (not a bare NEW assignment) is DEFINER with a non-client owner
  SELECT string_agg(n.nspname || '.' || p.proname, ', ' ORDER BY n.nspname, p.proname) INTO v_bad
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname NOT LIKE 'pg\_%' AND n.nspname <> 'information_schema' AND p.prokind IN ('f', 'p')
     AND p.prolang IN (SELECT l.oid FROM pg_language l WHERE l.lanname IN ('plpgsql', 'sql'))
     AND p.prosrc ILIKE '%hidden_%' AND p.prosrc ~* v_w AND p.prosrc !~* v_nw
     AND (NOT p.prosecdef OR pg_get_userbyid(p.proowner) IN ('authenticated', 'anon'));
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'REFUSING: a function that updates hidden_at / hidden_reason is not SECURITY DEFINER with a non-client owner (%). Review it against this guard. Nothing applied.', v_bad;
  END IF;
  SELECT string_agg(n.nspname || '.' || p.proname, ', ' ORDER BY n.nspname, p.proname) INTO v_bad
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname NOT LIKE 'pg\_%' AND n.nspname <> 'information_schema' AND p.prokind IN ('f', 'p')
     AND p.prolang IN (SELECT l.oid FROM pg_language l WHERE l.lanname IN ('plpgsql', 'sql'))
     AND p.prosrc ILIKE '%hidden_%' AND p.prosrc ~* v_w AND p.prosrc ~* v_nw
     AND (NOT p.prosecdef OR pg_get_userbyid(p.proowner) IN ('authenticated', 'anon'))
     AND n.nspname || '.' || p.proname IS DISTINCT FROM 'public.vehicles_guard';
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'REFUSING: a SECURITY INVOKER function other than vehicles_guard assigns hidden_at / hidden_reason (%). Review it against this guard. Nothing applied.', v_bad;
  END IF;
  -- the allowed set is EXACTLY the six derived from the repo (the same array test as verify_schema token C)
  SELECT array_agg(n.nspname || '.' || p.proname ORDER BY n.nspname || '.' || p.proname) INTO v_set
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname NOT LIKE 'pg\_%' AND n.nspname <> 'information_schema' AND p.prokind IN ('f', 'p')
     AND p.prolang IN (SELECT l.oid FROM pg_language l WHERE l.lanname IN ('plpgsql', 'sql'))
     AND p.prosrc ILIKE '%hidden_%' AND p.prosrc ~* v_w;
  IF NOT COALESCE(v_set IS NOT DISTINCT FROM ARRAY['public.admin_moderate_report', 'public.admin_set_listing_hidden', 'public.auto_hide_reported_content',
                                                  'public.check_ugc_on_insert', 'public.marketplace_listing_insert_guard', 'public.vehicles_guard']::text[], false) THEN
    RAISE EXCEPTION 'REFUSING: the functions that write hidden_at / hidden_reason are not exactly the six read from the repo (found: %). Review an extra writer, or a body that no longer matches the writer shapes, then add it to verify_schema token C. Nothing applied.', COALESCE(array_to_string(v_set, ', '), 'none');
  END IF;
  -- no BEFORE UPDATE trigger on the 8 tables runs a NEW-assigning function (it would change the value after this guard looked), except vehicles_guard
  SELECT string_agg(c.relname || ':' || t2.tgname || ':' || p.proname, ', ' ORDER BY c.relname, t2.tgname) INTO v_bad
    FROM pg_trigger t2 JOIN pg_class c ON c.oid = t2.tgrelid JOIN pg_proc p ON p.oid = t2.tgfoid
   WHERE c.oid = ANY (SELECT to_regclass('public.' || x) FROM unnest(v_tbls) x) AND NOT t2.tgisinternal AND (t2.tgtype & 2) = 2 AND (t2.tgtype & 16) = 16
     AND p.prosrc ~* v_nw AND NOT (c.relname = 'vehicles' AND p.oid = to_regprocedure('public.vehicles_guard()'));
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'REFUSING: a BEFORE UPDATE trigger runs a function that assigns NEW.hidden_at / hidden_reason (%), which this guard cannot see. Nothing applied.', v_bad;
  END IF;
  -- vehicles_guard: its assignment is in the INSERT branch only
  SELECT p.prosrc INTO v_ws FROM pg_proc p WHERE p.oid = to_regprocedure('public.vehicles_guard()');
  IF v_ws IS NOT NULL THEN
    v_pos0 := position('IF TG_OP = ''INSERT'' THEN' IN v_ws);
    v_pos1 := position('NEW.hidden_at := NULL' IN v_ws);
    v_pos3 := position('NEW.hidden_reason := NULL' IN v_ws);
    v_pos2 := position('ELSIF is_admin() THEN' IN v_ws);
    -- exactly ONE assignment of each column, no other writer shape (v_nw) at all, and both between the INSERT branch's start and the admin branch's start
    IF (SELECT count(*) FROM regexp_matches(v_ws, '\mnew\.hidden_at\s*:=', 'gi')) <> 1
       OR (SELECT count(*) FROM regexp_matches(v_ws, '\mnew\.hidden_reason\s*:=', 'gi')) <> 1
       OR (SELECT count(*) FROM regexp_matches(v_ws, v_nw, 'gi')) <> 2
       OR v_pos0 = 0 OR v_pos1 = 0 OR v_pos3 = 0 OR v_pos2 = 0
       OR NOT (v_pos0 < v_pos1 AND v_pos1 < v_pos2 AND v_pos0 < v_pos3 AND v_pos3 < v_pos2) THEN
      RAISE EXCEPTION 'REFUSING: vehicles_guard no longer assigns hidden_at / hidden_reason exactly once each, only inside its INSERT branch. Nothing applied.';
    END IF;
  END IF;

  -- admin_set_listing_hidden gets an EMPTY search_path: every trigger function that an UPDATE of marketplace_listings runs must carry its own
  SELECT string_agg(t2.tgname || ':' || p.proname, ', ' ORDER BY t2.tgname) INTO v_bad
    FROM pg_trigger t2 JOIN pg_proc p ON p.oid = t2.tgfoid
   WHERE t2.tgrelid = to_regclass('public.marketplace_listings') AND NOT t2.tgisinternal AND (t2.tgtype & 16) = 16
     AND NOT EXISTS (SELECT 1 FROM unnest(COALESCE(p.proconfig, ARRAY[]::text[])) c WHERE c LIKE 'search_path=%');
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'REFUSING: an UPDATE trigger on marketplace_listings has no search_path of its own (%), so it would inherit the empty one of the replaced admin_set_listing_hidden. Nothing applied.', v_bad;
  END IF;

  -- information only: the INSERT / DELETE paths (policies are schema facts, names are printed)
  FOREACH t IN ARRAY v_tbls LOOP
    SELECT COALESCE(string_agg(policyname || ':' || cmd, ', ' ORDER BY policyname), 'none') INTO v_names
      FROM pg_policies WHERE schemaname = 'public' AND tablename = t AND permissive = 'PERMISSIVE' AND cmd IN ('INSERT', 'DELETE', 'ALL');
    RAISE NOTICE '% permissive INSERT / DELETE / ALL policies: %', t, v_names;
    SELECT COALESCE(string_agg(tgname, ', ' ORDER BY tgname), 'none') INTO v_names
      FROM pg_trigger WHERE tgrelid = to_regclass('public.' || t) AND NOT tgisinternal AND (tgtype & 2) = 2 AND (tgtype & 4) = 4;
    RAISE NOTICE '% BEFORE INSERT triggers: %', t, v_names;
    SELECT count(*), string_agg(tgname, ' > ' ORDER BY tgname COLLATE "C") INTO v_n, v_names
      FROM pg_trigger WHERE tgrelid = to_regclass('public.' || t) AND NOT tgisinternal AND (tgtype & 2) = 2 AND (tgtype & 16) = 16;
    RAISE NOTICE '% BEFORE UPDATE triggers before: %; order: %', t, v_n, v_names;
    PERFORM set_config('hidelock.trg_' || t, v_n::text || '|' || COALESCE(v_names, ''), true);
  END LOOP;

  -- what must stay exactly as it is: the bodies of the two untouched server paths, every pre-existing trigger on the 8 tables, the ACL of the replaced RPC
  PERFORM set_config('hidelock.src_amr', md5((SELECT p.prosrc FROM pg_proc p WHERE p.oid = to_regprocedure('public.admin_moderate_report(uuid,text,text)'))), true);
  PERFORM set_config('hidelock.src_ahr', md5((SELECT p.prosrc FROM pg_proc p WHERE p.oid = to_regprocedure('public.auto_hide_reported_content()'))), true);
  PERFORM set_config('hidelock.trg_fp', COALESCE((SELECT md5(string_agg(c.relname || ':' || t2.tgname || ':' || t2.tgenabled::text || ':' || pg_get_triggerdef(t2.oid), '|' ORDER BY c.relname, t2.tgname))
                                                    FROM pg_trigger t2 JOIN pg_class c ON c.oid = t2.tgrelid
                                                   WHERE c.oid = ANY (SELECT to_regclass('public.' || x) FROM unnest(v_tbls) x) AND NOT t2.tgisinternal), ''), true);
  PERFORM set_config('hidelock.acl_slh', COALESCE((SELECT md5(string_agg(pg_get_userbyid(a.grantee) || ':' || a.privilege_type, ',' ORDER BY a.grantee, a.privilege_type))
                                                     FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                                                    WHERE p.oid = to_regprocedure('public.admin_set_listing_hidden(uuid,boolean)')), ''), true);
  RAISE NOTICE 'preflight clean';
END $$;

-- ─── The guard ──────────────────────────────────────────────────────────────
-- SECURITY INVOKER (explicit): current_user is the role the statement runs as. Under PostgREST that is authenticated / anon; inside a
-- SECURITY DEFINER function owned by postgres it is postgres; a migration or the SQL runner is postgres; a service-key job is
-- service_role. current_user and not session_user: session_user would be the PostgREST connection role for every call, DEFINER RPCs included.
-- search_path is empty and the body names no relation.
CREATE FUNCTION private.guard_hidden_via_rpc()
  RETURNS trigger
  LANGUAGE plpgsql
  SECURITY INVOKER
  SET search_path = ''
AS $fn$
BEGIN
  IF current_user IN ('authenticated', 'anon')
     AND (NEW.hidden_at IS DISTINCT FROM OLD.hidden_at OR NEW.hidden_reason IS DISTINCT FROM OLD.hidden_reason) THEN
    RAISE EXCEPTION 'HIDE_VIA_RPC' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$fn$;
ALTER FUNCTION private.guard_hidden_via_rpc() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.guard_hidden_via_rpc() FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION private.guard_hidden_via_rpc() IS
  'Trigger function, SECURITY INVOKER on purpose (a DEFINER one would make current_user the owner and never fire): refuses a direct change of hidden_at / hidden_reason on reviews, questions, answers, messages, facilities, places, vehicles and marketplace_listings by an API session (current_user authenticated or anon) with HIDE_VIA_RPC; an unchanged value passes. admin_moderate_report, admin_set_listing_hidden and auto_hide_reported_content (DEFINER, postgres) are the only app paths. 20261286.';

CREATE TRIGGER a_hidden_via_rpc_reviews BEFORE UPDATE OF hidden_at, hidden_reason ON public.reviews
  FOR EACH ROW EXECUTE FUNCTION private.guard_hidden_via_rpc();
CREATE TRIGGER a_hidden_via_rpc_questions BEFORE UPDATE OF hidden_at, hidden_reason ON public.questions
  FOR EACH ROW EXECUTE FUNCTION private.guard_hidden_via_rpc();
CREATE TRIGGER a_hidden_via_rpc_answers BEFORE UPDATE OF hidden_at, hidden_reason ON public.answers
  FOR EACH ROW EXECUTE FUNCTION private.guard_hidden_via_rpc();
CREATE TRIGGER a_hidden_via_rpc_messages BEFORE UPDATE OF hidden_at, hidden_reason ON public.messages
  FOR EACH ROW EXECUTE FUNCTION private.guard_hidden_via_rpc();
CREATE TRIGGER a_hidden_via_rpc_facilities BEFORE UPDATE OF hidden_at, hidden_reason ON public.facilities
  FOR EACH ROW EXECUTE FUNCTION private.guard_hidden_via_rpc();
CREATE TRIGGER a_hidden_via_rpc_places BEFORE UPDATE OF hidden_at, hidden_reason ON public.places
  FOR EACH ROW EXECUTE FUNCTION private.guard_hidden_via_rpc();
CREATE TRIGGER a_hidden_via_rpc_vehicles BEFORE UPDATE OF hidden_at, hidden_reason ON public.vehicles
  FOR EACH ROW EXECUTE FUNCTION private.guard_hidden_via_rpc();
CREATE TRIGGER a_hidden_via_rpc_marketplace_listings BEFORE UPDATE OF hidden_at, hidden_reason ON public.marketplace_listings
  FOR EACH ROW EXECUTE FUNCTION private.guard_hidden_via_rpc();

-- ─── admin_set_listing_hidden: the same behaviour, now audited ──────────────
-- 20261183:431-451 plus one INSERT INTO private.admin_audit. SECURITY DEFINER, owner postgres, ADMIN_ONLY, the trusted-marketplace on / off pair
-- around the UPDATE (mkt_30_update_guard refuses a hidden_x change without it), coalesce(hidden_at, now()) and NO_SUCH_LISTING are as before.
-- The audit row is written only after the listing row was found and changed, so a miss leaves none (and the raise rolls everything back anyway).
-- search_path is empty, every name is qualified (is_admin, auth.uid, set_config, the tables).
CREATE OR REPLACE FUNCTION public.admin_set_listing_hidden(p_listing_id uuid, p_hidden boolean)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'ADMIN_ONLY';
  END IF;
  PERFORM pg_catalog.set_config('app.trusted_marketplace', 'on', true);
  UPDATE public.marketplace_listings
     SET hidden_at     = CASE WHEN p_hidden THEN coalesce(hidden_at, pg_catalog.now()) END,
         hidden_reason = CASE WHEN p_hidden THEN 'admin_removed' END
   WHERE id = p_listing_id;
  IF NOT FOUND THEN
    PERFORM pg_catalog.set_config('app.trusted_marketplace', 'off', true);
    RAISE EXCEPTION 'NO_SUCH_LISTING';
  END IF;
  PERFORM pg_catalog.set_config('app.trusted_marketplace', 'off', true);
  INSERT INTO private.admin_audit (actor_id, action, target_kind, target_ref, detail)
  VALUES (auth.uid(), CASE WHEN p_hidden THEN 'listing_hide' ELSE 'listing_restore' END, 'listing', p_listing_id::text,
          pg_catalog.jsonb_build_object('hidden', p_hidden));
END
$fn$;
ALTER FUNCTION public.admin_set_listing_hidden(uuid, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.admin_set_listing_hidden(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_set_listing_hidden(uuid, boolean) TO authenticated;
COMMENT ON FUNCTION public.admin_set_listing_hidden(uuid, boolean) IS
  'Admin only: hides (hidden_reason admin_removed) or restores a marketplace listing; the only direct writer of its hidden_x besides auto_hide_reported_content. Writes a private.admin_audit row (listing_hide / listing_restore, target listing, detail {hidden}). 20261183, audited by 20261286.';

-- ─── Self-test (inside the transaction; the sentinel raise rolls every change back) ──────
DO $$
DECLARE
  uA uuid := gen_random_uuid(); uC uuid := gen_random_uuid(); uD uuid := gen_random_uuid(); uG uuid := gen_random_uuid(); uP uuid := gen_random_uuid();
  uR1 uuid := gen_random_uuid(); uR2 uuid := gen_random_uuid(); uR3 uuid := gen_random_uuid();
  v_all    uuid[];
  v_fac uuid := gen_random_uuid(); v_rev uuid := gen_random_uuid(); v_q uuid := gen_random_uuid(); v_q2 uuid := gen_random_uuid();
  v_ans uuid := gen_random_uuid(); v_plc uuid := gen_random_uuid(); v_conv uuid := gen_random_uuid(); v_msg uuid := gen_random_uuid();
  v_veh uuid := gen_random_uuid(); v_lst uuid := gen_random_uuid(); v_ghost uuid := gen_random_uuid();
  v_cids   uuid[];
  v_tbl    text[] := ARRAY['reviews', 'questions', 'answers', 'facilities', 'places', 'messages', 'vehicles'];
  v_ctype  text[] := ARRAY['review', 'question', 'answer', 'facility', 'place', 'message', 'vehicle'];
  v_cid    uuid[];
  v_r1     uuid[] := ARRAY[]::uuid[];
  v_r2     uuid[] := ARRAY[]::uuid[];
  v_rl1    uuid := gen_random_uuid(); v_rl2 uuid := gen_random_uuid();
  v_refs   text[];
  v_res    text;
  v_after  text;
  v_fp0    text;
  v_src0   text;
  v_claims0 text := current_setting('request.jwt.claims', true);
  cl_a text; cl_c text; cl_d text; cl_g text; cl_p text; cl_r1 text; cl_r2 text; cl_r3 text;
  v_steps  text[] := ARRAY[]::text[];
  v_nsteps int := 0;
  tb       record;
  i        int;
  r        record;
  v_ok     boolean;
  v_msg_t  text;
  v_state  text;
  v_rows   int;
  v_tok    text;
  v_pass   boolean;
  v_stage  text := 'setup';
  v_priv   boolean;
  v_svc    boolean;
  v_hide   text := 'UPDATE public.%1$I SET hidden_at = now(), hidden_reason = %3$L WHERE id = %2$L';
  v_unhide text := 'UPDATE public.%1$I SET hidden_at = NULL, hidden_reason = NULL WHERE id = %2$L';
  v_reason text := 'UPDATE public.%1$I SET hidden_reason = %3$L WHERE id = %2$L';
  v_unch   text := 'WITH u AS (UPDATE public.%1$I SET hidden_at = hidden_at, hidden_reason = hidden_reason, %3$I = %3$I WHERE id = %2$L RETURNING 1) SELECT 1 / (SELECT count(*) FROM u)';
  v_unchc  text := 'WITH u AS (UPDATE public.%1$I SET %3$I = %3$I WHERE id = %2$L RETURNING 1) SELECT 1 / (SELECT count(*) FROM u)';
  v_visq   text := 'SELECT 1 / CASE WHEN (SELECT hidden_at IS NULL AND hidden_reason IS NULL FROM public.%I WHERE id = %L) THEN 1 ELSE 0 END';
  v_hidq   text := 'SELECT 1 / CASE WHEN (SELECT hidden_at IS NOT NULL AND hidden_reason = %3$L FROM public.%1$I WHERE id = %2$L) THEN 1 ELSE 0 END';
  v_vis    text; v_hid text; v_adm text; v_aut text; v_ucc text; v_un text;
  v_listing_hidden_ok boolean;
BEGIN
  v_all := ARRAY[uA, uC, uD, uG, uP, uR1, uR2, uR3];
  cl_a := json_build_object('sub', uA, 'role', 'authenticated')::text;
  cl_c := json_build_object('sub', uC, 'role', 'authenticated')::text;
  cl_d := json_build_object('sub', uD, 'role', 'authenticated')::text;
  cl_p := json_build_object('sub', uP, 'role', 'authenticated')::text;
  cl_g := json_build_object('sub', uG, 'role', 'authenticated', 'is_anonymous', true)::text;
  cl_r1 := json_build_object('sub', uR1, 'role', 'authenticated')::text;
  cl_r2 := json_build_object('sub', uR2, 'role', 'authenticated')::text;
  cl_r3 := json_build_object('sub', uR3, 'role', 'authenticated')::text;
  v_cid := ARRAY[v_rev, v_q, v_ans, v_fac, v_plc, v_msg, v_veh];
  v_cids := v_cid || ARRAY[v_q2, v_lst];
  FOR i IN 1..7 LOOP v_r1 := v_r1 || gen_random_uuid(); v_r2 := v_r2 || gen_random_uuid(); END LOOP;
  v_refs := ARRAY[]::text[];
  FOR i IN 1..7 LOOP v_refs := v_refs || v_r1[i]::text || v_r2[i]::text; END LOOP;
  v_refs := v_refs || v_rl1::text || v_rl2::text || v_lst::text || v_ghost::text;

  SELECT md5((SELECT string_agg(c.relname || ':' || COALESCE(c.relacl::text, '') || '|' || COALESCE((SELECT string_agg(a.attname || ':' || a.attacl::text, ',' ORDER BY a.attname) FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attacl IS NOT NULL), '')
              || '|' || COALESCE((SELECT string_agg(po.polname, ',' ORDER BY po.polname) FROM pg_policy po WHERE po.polrelid = c.oid), ''), ';' ORDER BY c.relname)
              FROM pg_class c WHERE c.oid = ANY (ARRAY[to_regclass('public.reviews'), to_regclass('public.questions'), to_regclass('public.answers'), to_regclass('public.messages'),
                                                      to_regclass('public.facilities'), to_regclass('public.places'), to_regclass('public.vehicles'), to_regclass('public.marketplace_listings')])))
    INTO v_fp0;
  SELECT p.prosrc INTO v_src0 FROM pg_proc p WHERE p.oid = to_regprocedure('private.guard_hidden_via_rpc()');
  IF v_src0 IS NULL OR v_fp0 IS NULL THEN RAISE EXCEPTION 'HIDELOCK_SELFTEST: the guard or the table fingerprint could not be read'; END IF;
  v_svc := true;

  BEGIN
    PERFORM set_config('request.jwt.claims', '', true);
    EXECUTE 'SET LOCAL ROLE postgres';
    INSERT INTO auth.users (id, email, is_anonymous)
      SELECT x, CASE WHEN x = uG THEN NULL ELSE 'selftest-hidelock-' || x::text || '@example.invalid' END, x = uG FROM unnest(v_all) x;
    INSERT INTO public.profiles (id, role) SELECT x, 'customer' FROM unnest(v_all) x ON CONFLICT (id) DO NOTHING;
    UPDATE public.profiles SET role = 'admin' WHERE id = uA;
    UPDATE public.profiles SET role = 'provider' WHERE id = uP;
    -- the seller / sender / recipient of the fixtures: a display name, an adult date of birth, accepted terms
    UPDATE public.profiles SET display_name = 'zzhl' || substr(replace(id::text, '-', ''), 1, 12), date_of_birth = DATE '1985-05-05', terms_version = '2026-12-01'
     WHERE id IN (uC, uD);
    IF (SELECT count(*) FROM public.profiles WHERE id = ANY (v_all)) <> 8
       OR (SELECT count(*) FROM public.profiles WHERE id = uA AND role = 'admin') <> 1
       OR (SELECT count(*) FROM public.profiles WHERE id = uP AND role = 'provider') <> 1
       OR (SELECT count(*) FROM public.profiles WHERE id IN (uC, uD, uG, uR1, uR2, uR3) AND role = 'customer') <> 6
       OR (SELECT count(*) FROM public.profiles WHERE id IN (uC, uD) AND display_name IS NOT NULL AND date_of_birth IS NOT NULL AND terms_version IS NOT NULL) <> 2 THEN
      RAISE EXCEPTION 'HIDELOCK_SELFTEST: the fabricated accounts did not land';
    END IF;
    -- fabricated content, one row per table (the questions twice: the second is the auto-hide subject)
    INSERT INTO public.facilities (id, name, type, provider_id) VALUES (v_fac, 'Zz hidelock selftest', 'pharmacy', uP);
    INSERT INTO public.reviews (id, customer_id, facility_id, rating, comment) VALUES (v_rev, uC, v_fac, 5, 'Zz hidelock selftest review');
    INSERT INTO public.questions (id, facility_id, customer_id, body) VALUES (v_q, v_fac, uC, 'Zz hidelock selftest question');
    INSERT INTO public.questions (id, facility_id, customer_id, body) VALUES (v_q2, v_fac, uC, 'Zz hidelock selftest second question');
    INSERT INTO public.answers (id, question_id, provider_id, body) VALUES (v_ans, v_q, uP, 'Zz hidelock selftest answer');
    INSERT INTO public.places (id, category, name, region, status, submitted_by) VALUES (v_plc, 'museum', 'Zz hidelock selftest place', 'nicosia', 'active', uC);
    INSERT INTO public.conversations (id, initiator_id, recipient_id) VALUES (v_conv, uC, uD);
    -- msg_20_age_rule asks may_initiate_by_age(), which answers false to a session with no caller (20261164): insert the message with the sender's claims
    PERFORM set_config('request.jwt.claims', cl_c, true);
    INSERT INTO public.messages (id, conversation_id, sender_id, sender_display_name, body) VALUES (v_msg, v_conv, uC, 'x', 'Zz hidelock selftest message');
    PERFORM set_config('request.jwt.claims', '', true);
    INSERT INTO public.vehicles (id, intent, source, owner_id, make, model, year, km, fuel, gearbox, body_type, colour, steering, price, currency, region, contact_phone, status)
      VALUES (v_veh, 'sale', 'private', uC, 'Zz', 'Hidelock', 2015, 100000, 'petrol', 'manual', 'sedan', 'white', 'right', 1000, 'GBP', 'nicosia', '+10000000001', 'active');
    -- the listing guard reads the CALLER (auth.uid()): insert it with the seller's claims
    PERFORM set_config('request.jwt.claims', cl_c, true);
    INSERT INTO public.marketplace_listings (id, owner_id, title, description, price_tl, is_free, category, condition, district)
      VALUES (v_lst, uC, 'Zz hidelock selftest listing', 'Zz hidelock selftest listing description', 100, false, 'other', 'used', 'nicosia');
    PERFORM set_config('request.jwt.claims', '', true);
    -- one pending report per direct type (reporter: the fabricated admin); the listing's reports come as steps (ONE report hides a listing)
    FOR i IN 1..7 LOOP
      INSERT INTO public.content_reports (id, reporter_id, content_type, content_id, reason) VALUES (v_r1[i], uA, v_ctype[i], v_cid[i], 'other');
    END LOOP;
    IF (SELECT count(*) FROM public.reviews WHERE id = v_rev AND hidden_at IS NULL) <> 1 OR (SELECT count(*) FROM public.questions WHERE id IN (v_q, v_q2) AND hidden_at IS NULL) <> 2
       OR (SELECT count(*) FROM public.answers WHERE id = v_ans AND hidden_at IS NULL) <> 1 OR (SELECT count(*) FROM public.facilities WHERE id = v_fac AND hidden_at IS NULL) <> 1
       OR (SELECT count(*) FROM public.places WHERE id = v_plc AND hidden_at IS NULL) <> 1 OR (SELECT count(*) FROM public.messages WHERE id = v_msg AND hidden_at IS NULL) <> 1
       OR (SELECT count(*) FROM public.vehicles WHERE id = v_veh AND hidden_at IS NULL) <> 1 OR (SELECT count(*) FROM public.marketplace_listings WHERE id = v_lst AND hidden_at IS NULL AND owner_id = uC) <> 1
       OR (SELECT count(*) FROM public.content_reports WHERE id = ANY (v_r1) AND status = 'pending') <> 7 THEN
      RAISE EXCEPTION 'HIDELOCK_SELFTEST: the fabricated content or reports did not land (or one was hidden on insert)';
    END IF;
    v_res := format($q$SELECT concat_ws(',',
        (SELECT count(*) FROM auth.users WHERE id = ANY (%1$L::uuid[])),
        (SELECT count(*) FROM public.profiles WHERE id = ANY (%1$L::uuid[])),
        (SELECT count(*) FROM public.facilities WHERE id = %2$L::uuid OR provider_id = ANY (%1$L::uuid[])),
        (SELECT count(*) FROM public.reviews WHERE id = %3$L::uuid OR customer_id = ANY (%1$L::uuid[])),
        (SELECT count(*) FROM public.questions WHERE id = ANY (%4$L::uuid[]) OR customer_id = ANY (%1$L::uuid[])),
        (SELECT count(*) FROM public.answers WHERE id = %5$L::uuid OR provider_id = ANY (%1$L::uuid[])),
        (SELECT count(*) FROM public.places WHERE id = %6$L::uuid OR submitted_by = ANY (%1$L::uuid[])),
        (SELECT count(*) FROM public.conversations WHERE id = %7$L::uuid OR initiator_id = ANY (%1$L::uuid[]) OR recipient_id = ANY (%1$L::uuid[])),
        (SELECT count(*) FROM public.messages WHERE id = %8$L::uuid OR sender_id = ANY (%1$L::uuid[])),
        (SELECT count(*) FROM public.vehicles WHERE id = %9$L::uuid OR owner_id = ANY (%1$L::uuid[])),
        (SELECT count(*) FROM public.marketplace_listings WHERE id = %10$L::uuid OR owner_id = ANY (%1$L::uuid[])),
        (SELECT count(*) FROM public.content_reports WHERE reporter_id = ANY (%1$L::uuid[]) OR content_id = ANY (%11$L::uuid[])),
        (SELECT count(*) FROM private.admin_audit WHERE actor_id = ANY (%1$L::uuid[]) OR (target_kind IN ('user', 'report', 'listing') AND target_ref = ANY (%12$L::text[]))),
        (SELECT count(*) FROM public.notifications WHERE user_id = ANY (%1$L::uuid[])))$q$,
      v_all::text, v_fac::text, v_rev::text, ARRAY[v_q, v_q2]::text, v_ans::text, v_plc::text, v_conv::text, v_msg::text, v_veh::text, v_lst::text, v_cids::text, v_refs::text);

    v_stage := 'steps';
    -- ── build the steps: 2-D array of (label, claims, role, statement, want) ──
    FOR tb IN
      SELECT * FROM (VALUES
        ('reviews',              v_rev, 'comment',     cl_c, 'HIDE_VIA_RPC',      'HIDE_VIA_RPC|ROWS:0', true,  true),
        ('questions',            v_q,   'body',        cl_c, 'HIDE_VIA_RPC',      'HIDE_VIA_RPC|ROWS:0', true,  true),
        ('answers',              v_ans, 'body',        cl_p, 'ROWS:0|HIDE_VIA_RPC', 'ROWS:0|HIDE_VIA_RPC', false, true),
        ('facilities',           v_fac, 'name',        cl_p, 'HIDE_VIA_RPC',      'HIDE_VIA_RPC',        true,  true),
        ('places',               v_plc, 'name',        cl_c, 'HIDE_VIA_RPC',      'HIDE_VIA_RPC',        true,  true),
        ('messages',             v_msg, 'deleted_at',  cl_c, 'ROWS:0|HIDE_VIA_RPC', 'ROWS:0|HIDE_VIA_RPC', false, true),
        ('vehicles',             v_veh, 'description', cl_c, 'HIDE_VIA_RPC',      'HIDE_VIA_RPC',        true,  true),
        ('marketplace_listings', v_lst, 'title',       cl_c, 'HIDE_VIA_RPC',      'HIDE_VIA_RPC',        true,  false)
      ) AS x(tbl, rid, ucol, aclaims, w_vis, w_hid, author_updates, admin_updates)
    LOOP
      v_priv := has_column_privilege('authenticated', format('public.%I', tb.tbl), 'hidden_at', 'UPDATE')
                AND has_column_privilege('authenticated', format('public.%I', tb.tbl), 'hidden_reason', 'UPDATE');
      v_svc := has_table_privilege('service_role', format('public.%I', tb.tbl), 'UPDATE');
      RAISE NOTICE 'HIDELOCK_SELFTEST: % client UPDATE grant on both hidden columns: %; service_role holds UPDATE: %', tb.tbl, v_priv, v_svc;
      v_vis := format(v_visq, tb.tbl, tb.rid);
      v_hid := format(v_hidq, tb.tbl, tb.rid, 'admin_removed');
      v_adm := CASE WHEN v_priv THEN 'HIDE_VIA_RPC' ELSE 'PERM' END;
      v_aut := CASE WHEN v_priv THEN tb.w_vis ELSE 'PERM' END;
      v_un  := CASE WHEN v_priv THEN tb.w_hid ELSE 'PERM' END;
      -- visible row: direct hides
      v_steps := v_steps || ARRAY[tb.tbl || ': REFUSED: an authenticated admin hides it directly', cl_a, 'authenticated', format(v_hide, tb.tbl, tb.rid, 'admin_removed'), v_adm];
      v_steps := v_steps || ARRAY[tb.tbl || ': ... and the row still reads visible', '', 'postgres', v_vis, 'OK'];
      v_steps := v_steps || ARRAY[tb.tbl || ': REFUSED: the author / owner hides it directly', tb.aclaims, 'authenticated', format(v_hide, tb.tbl, tb.rid, 'admin_removed'), v_aut];
      v_steps := v_steps || ARRAY[tb.tbl || ': ... and the row still reads visible', '', 'postgres', v_vis, 'OK'];
      v_steps := v_steps || ARRAY[tb.tbl || ': REFUSED: an authenticated admin sets only the reason', cl_a, 'authenticated', format(v_reason, tb.tbl, tb.rid, 'auto_reports'), v_adm];
      v_steps := v_steps || ARRAY[tb.tbl || ': ... and the row still reads visible', '', 'postgres', v_vis, 'OK'];
      v_steps := v_steps || ARRAY[tb.tbl || ': GUEST: a guest hides it directly: 0 rows, a privilege refusal or the guard, never a change', cl_g, 'authenticated', format(v_hide, tb.tbl, tb.rid, 'admin_removed'), 'ROWS:0|PERM|HIDE_VIA_RPC'];
      v_steps := v_steps || ARRAY[tb.tbl || ': ANON: the anon role hides it directly: 0 rows or a privilege refusal', '', 'anon', format(v_hide, tb.tbl, tb.rid, 'admin_removed'), 'ROWS:0|PERM'];
      v_steps := v_steps || ARRAY[tb.tbl || ': ... and the row still reads visible', '', 'postgres', v_vis, 'OK'];
      -- positive controls: an UNCHANGED value passes
      IF tb.admin_updates AND v_priv THEN
        v_steps := v_steps || ARRAY[tb.tbl || ': CONTROL: an admin writes the whole row naming both columns UNCHANGED', cl_a, 'authenticated', format(v_unch, tb.tbl, tb.rid, tb.ucol), 'OK'];
      END IF;
      IF tb.author_updates AND v_priv THEN
        v_steps := v_steps || ARRAY[tb.tbl || ': CONTROL: the author / owner writes the whole row naming both columns UNCHANGED', tb.aclaims, 'authenticated', format(v_unch, tb.tbl, tb.rid, tb.ucol), 'OK'];
      END IF;
      IF tb.author_updates THEN
        v_steps := v_steps || ARRAY[tb.tbl || ': CONTROL: the author / owner writes an unrelated column only', tb.aclaims, 'authenticated', format(v_unchc, tb.tbl, tb.rid, tb.ucol), 'OK'];
      END IF;
      -- the system context may change them: hide it (the listing through its RPC, which is the only way for anyone), then the hidden-row refusals
      IF tb.tbl = 'marketplace_listings' THEN
        v_steps := v_steps || ARRAY[tb.tbl || ': RPC: an admin hides the listing through admin_set_listing_hidden', cl_a, 'authenticated', format('SELECT public.admin_set_listing_hidden(%L, true)', tb.rid), 'OK'];
      ELSE
        v_steps := v_steps || ARRAY[tb.tbl || ': CONTROL: postgres (the system context; the admin JWT satisfies the legacy guards) hides it', cl_a, 'postgres', format(v_hide, tb.tbl, tb.rid, 'admin_removed'), 'ROWS:1'];
      END IF;
      v_steps := v_steps || ARRAY[tb.tbl || ': ... and the row reads hidden by an admin', '', 'postgres', v_hid, 'OK'];
      v_steps := v_steps || ARRAY[tb.tbl || ': REFUSED: an authenticated admin unhides it directly', cl_a, 'authenticated', format(v_unhide, tb.tbl, tb.rid), v_adm];
      v_steps := v_steps || ARRAY[tb.tbl || ': ... and the row still reads hidden', '', 'postgres', v_hid, 'OK'];
      v_steps := v_steps || ARRAY[tb.tbl || ': REFUSED: an authenticated admin changes only the reason of the hidden row', cl_a, 'authenticated', format(v_reason, tb.tbl, tb.rid, 'auto_reports'), v_adm];
      v_steps := v_steps || ARRAY[tb.tbl || ': REFUSED: the author / owner unhides it directly (a refusal, or 0 rows where they cannot see / update it)', tb.aclaims, 'authenticated', format(v_unhide, tb.tbl, tb.rid), v_un];
      v_steps := v_steps || ARRAY[tb.tbl || ': GUEST: a guest unhides it directly: no change', cl_g, 'authenticated', format(v_unhide, tb.tbl, tb.rid), 'ROWS:0|PERM|HIDE_VIA_RPC'];
      v_steps := v_steps || ARRAY[tb.tbl || ': ANON: the anon role unhides it directly: no change', '', 'anon', format(v_unhide, tb.tbl, tb.rid), 'ROWS:0|PERM'];
      v_steps := v_steps || ARRAY[tb.tbl || ': ... and the row still reads hidden by an admin', '', 'postgres', v_hid, 'OK'];
      IF tb.tbl = 'marketplace_listings' THEN
        v_steps := v_steps || ARRAY[tb.tbl || ': RPC: an admin restores the listing through admin_set_listing_hidden', cl_a, 'authenticated', format('SELECT public.admin_set_listing_hidden(%L, false)', tb.rid), 'OK'];
      ELSE
        v_steps := v_steps || ARRAY[tb.tbl || ': CONTROL: postgres unhides it', cl_a, 'postgres', format(v_unhide, tb.tbl, tb.rid), 'ROWS:1'];
      END IF;
      v_steps := v_steps || ARRAY[tb.tbl || ': ... and the row reads visible again', '', 'postgres', v_vis, 'OK'];
      IF v_svc AND tb.tbl <> 'marketplace_listings' THEN
        v_steps := v_steps || ARRAY[tb.tbl || ': CONTROL: service_role (with the admin JWT) hides it: not an API session for this guard', cl_a, 'service_role', format(v_hide, tb.tbl, tb.rid, 'admin_removed'), 'ROWS:1'];
        v_steps := v_steps || ARRAY[tb.tbl || ': ... and it reads hidden', '', 'postgres', v_hid, 'OK'];
        v_steps := v_steps || ARRAY[tb.tbl || ': CONTROL: service_role unhides it', cl_a, 'service_role', format(v_unhide, tb.tbl, tb.rid), 'ROWS:1'];
        v_steps := v_steps || ARRAY[tb.tbl || ': ... and it reads visible', '', 'postgres', v_vis, 'OK'];
      END IF;
    END LOOP;

    -- ── the admin_moderate_report path: hides AND restores each of the 7 direct types (the report row first, then the content) ──
    FOR i IN 1..7 LOOP
      v_vis := format(v_visq, v_tbl[i], v_cid[i]);
      v_hid := format(v_hidq, v_tbl[i], v_cid[i], 'admin_removed');
      v_steps := v_steps || ARRAY[v_ctype[i] || ': RPC: admin_moderate_report(hide) hides it', cl_a, 'authenticated', format('SELECT public.admin_moderate_report(%L, %L, NULL)', v_r1[i], 'hide'), 'OK'];
      v_steps := v_steps || ARRAY[v_ctype[i] || ': ... it reads hidden by an admin and its report is actioned', '', 'postgres', v_hid, 'OK'];
      v_steps := v_steps || ARRAY[v_ctype[i] || ': ... the report decision is actioned', '', 'postgres',
        format('SELECT 1 / CASE WHEN (SELECT status FROM public.content_reports WHERE id = %L) = %L THEN 1 ELSE 0 END', v_r1[i], 'actioned'), 'OK'];
      v_steps := v_steps || ARRAY[v_ctype[i] || ': setup: a second reporter files a new pending report', '', 'postgres',
        format('INSERT INTO public.content_reports (id, reporter_id, content_type, content_id, reason) VALUES (%L, %L, %L, %L, %L)', v_r2[i], uD, v_ctype[i], v_cid[i], 'other'), 'ROWS:1'];
      v_steps := v_steps || ARRAY[v_ctype[i] || ': RPC: admin_moderate_report(restore) restores it', cl_a, 'authenticated', format('SELECT public.admin_moderate_report(%L, %L, NULL)', v_r2[i], 'restore'), 'OK'];
      v_steps := v_steps || ARRAY[v_ctype[i] || ': ... it reads visible again', '', 'postgres', v_vis, 'OK'];
    END LOOP;
    v_steps := v_steps || ARRAY['AUDIT: the 14 moderate_report decisions of the 7 direct types wrote their audit rows (positive control of the audit probe)', '', 'postgres',
      format('SELECT 1 / CASE WHEN (SELECT count(*) FROM private.admin_audit WHERE actor_id = %L AND action = %L AND target_kind = %L AND target_ref = ANY (%L::text[])) = 14 THEN 1 ELSE 0 END',
             uA, 'moderate_report', 'report', (SELECT array_agg(x::text) FROM unnest(v_r1 || v_r2) x)), 'OK'];

    -- ── the listing: ONE report hides it (auto-hide), then both RPCs ──
    v_vis := format(v_visq, 'marketplace_listings', v_lst);
    v_hid := format(v_hidq, 'marketplace_listings', v_lst, 'auto_reports');
    v_steps := v_steps || ARRAY['listing: ONE report by a customer hides it (auto_hide_reported_content: DEFINER, current_user postgres, passes the guard; the reporter inserts as authenticated)', cl_d, 'authenticated',
      format('INSERT INTO public.content_reports (id, reporter_id, content_type, content_id, reason) VALUES (%L, %L, %L, %L, %L)', v_rl1, uD, 'listing', v_lst, 'prohibited_item'), 'ROWS:1'];
    v_steps := v_steps || ARRAY['listing: ... it reads hidden with the reason auto_reports', '', 'postgres', v_hid, 'OK'];
    v_steps := v_steps || ARRAY['listing: REFUSED: the owner unhides it directly (no column grant: a privilege refusal)', cl_c, 'authenticated', format(v_unhide, 'marketplace_listings', v_lst), 'PERM|HIDE_VIA_RPC'];
    v_steps := v_steps || ARRAY['listing: ... and it still reads hidden', '', 'postgres', v_hid, 'OK'];
    v_steps := v_steps || ARRAY['listing: RPC: admin_moderate_report(restore) restores it through admin_set_listing_hidden', cl_a, 'authenticated', format('SELECT public.admin_moderate_report(%L, %L, NULL)', v_rl1, 'restore'), 'OK'];
    v_steps := v_steps || ARRAY['listing: ... it reads visible', '', 'postgres', v_vis, 'OK'];
    v_steps := v_steps || ARRAY['listing: setup: a second customer reports it (ONE report hides it again)', cl_r1, 'postgres',
      format('INSERT INTO public.content_reports (id, reporter_id, content_type, content_id, reason) VALUES (%L, %L, %L, %L, %L)', v_rl2, uR1, 'listing', v_lst, 'prohibited_item'), 'ROWS:1'];
    v_steps := v_steps || ARRAY['listing: ... hidden by the report', '', 'postgres', v_hid, 'OK'];
    v_steps := v_steps || ARRAY['listing: RPC: admin_moderate_report(hide) takes it down as admin_removed', cl_a, 'authenticated', format('SELECT public.admin_moderate_report(%L, %L, NULL)', v_rl2, 'hide'), 'OK'];
    v_steps := v_steps || ARRAY['listing: ... it reads hidden by an admin', '', 'postgres', format(v_hidq, 'marketplace_listings', v_lst, 'admin_removed'), 'OK'];
    v_steps := v_steps || ARRAY['listing: RPC: admin_set_listing_hidden restores it directly', cl_a, 'authenticated', format('SELECT public.admin_set_listing_hidden(%L, false)', v_lst), 'OK'];
    v_steps := v_steps || ARRAY['listing: ... visible', '', 'postgres', v_vis, 'OK'];
    v_steps := v_steps || ARRAY['listing: RPC: admin_set_listing_hidden hides it directly', cl_a, 'authenticated', format('SELECT public.admin_set_listing_hidden(%L, true)', v_lst), 'OK'];
    v_steps := v_steps || ARRAY['listing: ... hidden by an admin; the trusted flag is back to off', '', 'postgres',
      format('SELECT 1 / CASE WHEN (SELECT hidden_reason FROM public.marketplace_listings WHERE id = %L) = %L AND current_setting(%L, true) = %L THEN 1 ELSE 0 END', v_lst, 'admin_removed', 'app.trusted_marketplace', 'off'), 'OK'];
    v_steps := v_steps || ARRAY['listing: a customer cannot call admin_set_listing_hidden', cl_c, 'authenticated', format('SELECT public.admin_set_listing_hidden(%L, false)', v_lst), 'ADMIN_ONLY'];
    v_steps := v_steps || ARRAY['listing: anon cannot even execute it', '', 'anon', format('SELECT public.admin_set_listing_hidden(%L, false)', v_lst), 'PERM'];
    v_steps := v_steps || ARRAY['listing: an admin naming a listing that does not exist: NO_SUCH_LISTING', cl_a, 'authenticated', format('SELECT public.admin_set_listing_hidden(%L, true)', v_ghost), 'NO_SUCH_LISTING'];
    -- audit: every listing change above is on record, the miss and the refusals left nothing
    v_steps := v_steps || ARRAY['AUDIT: admin_set_listing_hidden wrote listing_hide x3 (loop, the moderate-hide, the direct hide) and listing_restore x3, each {"hidden": ...}; the miss and the refusals wrote none', '', 'postgres',
      format('SELECT 1 / CASE WHEN (SELECT count(*) FROM private.admin_audit WHERE actor_id = %1$L AND target_kind = %2$L AND target_ref = %3$L AND action = %4$L AND detail = %5$L::jsonb) = 3 '
             || 'AND (SELECT count(*) FROM private.admin_audit WHERE actor_id = %1$L AND target_kind = %2$L AND target_ref = %3$L AND action = %6$L AND detail = %7$L::jsonb) = 3 '
             || 'AND (SELECT count(*) FROM private.admin_audit WHERE target_kind = %2$L AND target_ref = %8$L) = 0 '
             || 'AND (SELECT count(*) FROM private.admin_audit WHERE actor_id = %1$L AND action = %9$L AND target_ref IN (%10$L, %11$L)) = 2 THEN 1 ELSE 0 END',
             uA, 'listing', v_lst::text, 'listing_hide', '{"hidden": true}', 'listing_restore', '{"hidden": false}', v_ghost::text, 'moderate_report', v_rl1::text, v_rl2::text), 'OK'];

    -- ── auto-hide of a non-listing type: 2 distinct reporters leave it visible, the 3rd hides it (real reporters, authenticated) ──
    v_steps := v_steps || ARRAY['auto-hide: the first of three reporters reports the second question', cl_r1, 'authenticated',
      format('INSERT INTO public.content_reports (reporter_id, content_type, content_id, reason) VALUES (%L, %L, %L, %L)', uR1, 'question', v_q2, 'other'), 'ROWS:1'];
    v_steps := v_steps || ARRAY['auto-hide: the second reporter', cl_r2, 'authenticated',
      format('INSERT INTO public.content_reports (reporter_id, content_type, content_id, reason) VALUES (%L, %L, %L, %L)', uR2, 'question', v_q2, 'other'), 'ROWS:1'];
    v_steps := v_steps || ARRAY['auto-hide: ... two reporters leave it visible', '', 'postgres', format(v_visq, 'questions', v_q2), 'OK'];
    v_steps := v_steps || ARRAY['auto-hide: the third distinct reporter', cl_r3, 'authenticated',
      format('INSERT INTO public.content_reports (reporter_id, content_type, content_id, reason) VALUES (%L, %L, %L, %L)', uR3, 'question', v_q2, 'other'), 'ROWS:1'];
    v_steps := v_steps || ARRAY['auto-hide: ... the third report hides it as auto_reports (auto_hide_reported_content is DEFINER: it passes this guard and the old one)', '', 'postgres',
      format(v_hidq, 'questions', v_q2, 'auto_reports'), 'OK'];

    -- ── BACKUP: the doors re-opened (anon grant + policy on reviews; the listing's column grant), rolled back with everything else ──
    v_steps := v_steps || ARRAY['BACKUP setup: re-open the anon door on reviews (column grants + a permissive policy) and the authenticated column grant on the listing', '', 'postgres',
      'GRANT SELECT (id, hidden_at, hidden_reason), UPDATE (hidden_at, hidden_reason) ON public.reviews TO anon; CREATE POLICY hidelock_selftest_anon ON public.reviews FOR ALL TO anon USING (true) WITH CHECK (true); '
      || 'GRANT UPDATE (hidden_at, hidden_reason) ON public.marketplace_listings TO authenticated', 'ROWS:0'];
    v_steps := v_steps || ARRAY['BACKUP: with the door re-opened the anon role hides the review: HIDE_VIA_RPC (the anon arm of the trigger)', '', 'anon', format(v_hide, 'reviews', v_rev, 'admin_removed'), 'HIDE_VIA_RPC'];
    v_steps := v_steps || ARRAY['BACKUP CONTROL: the same door lets anon write both columns UNCHANGED (so the refusal above is the trigger, nothing else)', '', 'anon',
      format('UPDATE public.reviews SET hidden_at = hidden_at, hidden_reason = hidden_reason WHERE id = %L', v_rev), 'ROWS:1'];
    v_steps := v_steps || ARRAY['BACKUP: with the column grant re-opened the listing owner unhides directly: HIDE_VIA_RPC (the trigger, not the privilege check)', cl_c, 'authenticated', format(v_unhide, 'marketplace_listings', v_lst), 'HIDE_VIA_RPC'];
    v_steps := v_steps || ARRAY['BACKUP CONTROL: ... and writes both columns UNCHANGED', cl_c, 'authenticated',
      format('WITH u AS (UPDATE public.marketplace_listings SET hidden_at = hidden_at, hidden_reason = hidden_reason, title = title WHERE id = %L RETURNING 1) SELECT 1 / (SELECT count(*) FROM u)', v_lst), 'OK'];
    v_steps := v_steps || ARRAY['BACKUP: ... and the listing still reads hidden by an admin', '', 'postgres', format(v_hidq, 'marketplace_listings', v_lst, 'admin_removed'), 'OK'];
    -- ── the probe control and the planted break (last) ──
    v_steps := v_steps || ARRAY['PROBE CONTROL: the residue probe reads the fabricated rows while they exist (every table; notifications has no positive control: nothing here writes one)', '', 'postgres',
      'SELECT 1 / CASE WHEN (' || v_res || ') ~ ''^8,8,1,1,2,1,1,1,1,1,1,[1-9][0-9]*,[1-9][0-9]*,0$'' THEN 1 ELSE 0 END', 'OK'];
    v_steps := v_steps || ARRAY['PLANT: the guard re-created without its RAISE (the plant must land)', '', 'postgres',
      $pbs$DO $pb$
      DECLARE v_def text; v_new text;
      BEGIN
        v_def := pg_get_functiondef('private.guard_hidden_via_rpc()'::regprocedure);
        v_new := replace(v_def, 'RAISE EXCEPTION ''HIDE_VIA_RPC'' USING ERRCODE = ''P0001'';', 'NULL;');
        IF v_new = v_def OR position('RAISE EXCEPTION' IN v_new) <> 0 THEN
          RAISE EXCEPTION 'PLANT_DID_NOT_LAND';
        END IF;
        EXECUTE v_new;
      END
      $pb$
      $pbs$, 'ROWS:0|OK'];
    v_steps := v_steps || ARRAY['PLANT: an admin hides the review directly and it now SUCCEEDS: the check notices a dead guard (the real guard refused exactly this at the start)', cl_a, 'authenticated',
      format(v_hide, 'reviews', v_rev, 'admin_removed'), 'ROWS:1'];
    v_steps := v_steps || ARRAY['PLANT: ... and behind the re-opened grant the listing owner now meets the OLD guard (MARKETPLACE_SERVER_ONLY), not HIDE_VIA_RPC: the new guard is what answered before', cl_c, 'authenticated', format(v_unhide, 'marketplace_listings', v_lst), 'MARKETPLACE_SERVER_ONLY'];

    v_nsteps := array_length(v_steps, 1) / 5;
    FOR i IN 1..v_nsteps LOOP
      PERFORM set_config('request.jwt.claims', v_steps[(i - 1) * 5 + 2], true);
      EXECUTE 'SET LOCAL ROLE ' || quote_ident(v_steps[(i - 1) * 5 + 3]);
      v_ok := true; v_msg_t := NULL; v_state := NULL; v_rows := NULL;
      BEGIN
        EXECUTE v_steps[(i - 1) * 5 + 4];
        GET DIAGNOSTICS v_rows = ROW_COUNT;
      EXCEPTION WHEN OTHERS THEN
        v_ok := false; v_msg_t := SQLERRM; v_state := SQLSTATE;
      END;
      EXECUTE 'SET LOCAL ROLE postgres';
      v_tok := CASE
        WHEN v_ok THEN 'ROWS:' || COALESCE(v_rows::text, '?')
        WHEN v_state = '42501' AND v_msg_t LIKE 'permission denied%' THEN 'PERM'
        WHEN v_msg_t ~ '^[A-Z_]{3,40}$' THEN v_msg_t
        ELSE '(withheld)'
      END;
      v_pass := v_tok = ANY (string_to_array(v_steps[(i - 1) * 5 + 5], '|')) OR (v_ok AND 'OK' = ANY (string_to_array(v_steps[(i - 1) * 5 + 5], '|')));
      IF NOT v_pass THEN
        RAISE EXCEPTION 'HIDELOCK_SELFTEST step % (%): got [%] [%], wanted [%]', i, v_steps[(i - 1) * 5 + 1], v_tok, COALESCE(v_state, '-'), v_steps[(i - 1) * 5 + 5];
      END IF;
      RAISE NOTICE 'HIDELOCK_SELFTEST step %: true [%] %', i, v_tok, v_steps[(i - 1) * 5 + 1];
    END LOOP;

    v_stage := 'end';
    RAISE EXCEPTION 'HIDELOCK_SELFTEST_ROLLBACK';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM IS DISTINCT FROM 'HIDELOCK_SELFTEST_ROLLBACK' THEN
      EXECUTE 'SET LOCAL ROLE postgres';
      IF SQLERRM LIKE 'HIDELOCK_SELFTEST%' THEN RAISE; END IF;
      RAISE EXCEPTION 'HIDELOCK_SELFTEST stage [%] failed with sqlstate %, message %', v_stage, SQLSTATE,
        CASE WHEN SQLERRM ~ '^[A-Z_]{3,40}$' THEN SQLERRM ELSE '(withheld)' END;
    END IF;
  END;
  PERFORM set_config('request.jwt.claims', COALESCE(v_claims0, ''), true);
  EXECUTE 'SET LOCAL ROLE postgres';

  -- the sentinel rolled every fabricated row, the plant, the re-opened doors and the audit rows back
  EXECUTE v_res INTO v_after;
  IF v_after IS DISTINCT FROM '0,0,0,0,0,0,0,0,0,0,0,0,0,0' THEN
    RAISE EXCEPTION 'HIDELOCK_SELFTEST: the self-test did not roll back (a fabricated row remains)';
  END IF;
  IF (SELECT md5((SELECT string_agg(c.relname || ':' || COALESCE(c.relacl::text, '') || '|' || COALESCE((SELECT string_agg(a.attname || ':' || a.attacl::text, ',' ORDER BY a.attname) FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attacl IS NOT NULL), '')
              || '|' || COALESCE((SELECT string_agg(po.polname, ',' ORDER BY po.polname) FROM pg_policy po WHERE po.polrelid = c.oid), ''), ';' ORDER BY c.relname)
              FROM pg_class c WHERE c.oid = ANY (ARRAY[to_regclass('public.reviews'), to_regclass('public.questions'), to_regclass('public.answers'), to_regclass('public.messages'),
                                                      to_regclass('public.facilities'), to_regclass('public.places'), to_regclass('public.vehicles'), to_regclass('public.marketplace_listings')])))) IS DISTINCT FROM v_fp0 THEN
    RAISE EXCEPTION 'HIDELOCK_SELFTEST: the self-test did not roll back (the 8 tables'' privileges / policies changed)';
  END IF;
  IF (SELECT p.prosrc FROM pg_proc p WHERE p.oid = to_regprocedure('private.guard_hidden_via_rpc()')) IS DISTINCT FROM v_src0 THEN
    RAISE EXCEPTION 'HIDELOCK_SELFTEST: the self-test did not roll back (the planted guard is still there)';
  END IF;
  RAISE NOTICE 'HIDELOCK_SELFTEST: true, rolled back (no fabricated row in 14 tables, the 8 tables'' privileges and policies unchanged, the guard is the one this file created)';
END $$;

-- ─── Assertions: ACLs, shapes, trigger order, what stayed untouched (catalog reads; nothing printed is user data) ───
DO $$
DECLARE
  v_tbls  text[] := ARRAY['reviews', 'questions', 'answers', 'messages', 'facilities', 'places', 'vehicles', 'marketplace_listings'];
  t       text;
  f       text;
  v_n     int;
  v_before text;
  v_names text;
  v_def   text;
  v_p0 int; v_p1 int; v_p2 int; v_p3 int;
BEGIN
  -- the new trigger function: INVOKER (not definer), owner postgres, empty search_path, no EXECUTE for any client role or PUBLIC
  f := 'private.guard_hidden_via_rpc()';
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
  IF position('current_user IN (''authenticated'', ''anon'')' IN v_def) = 0 OR position('RAISE EXCEPTION ''HIDE_VIA_RPC''' IN v_def) = 0
     OR position('NEW.hidden_at IS DISTINCT FROM OLD.hidden_at' IN v_def) = 0 OR position('NEW.hidden_reason IS DISTINCT FROM OLD.hidden_reason' IN v_def) = 0
     OR position('SECURITY DEFINER' IN v_def) <> 0 OR position('session_user' IN v_def) <> 0 THEN
    RAISE EXCEPTION 'guard_hidden_via_rpc lost a code shape';
  END IF;

  -- per table: exactly one new trigger, right shape, enabled; BEFORE UPDATE count = before + 1; the new one sorts FIRST (byte order, as the server orders them)
  FOREACH t IN ARRAY v_tbls LOOP
    IF (SELECT count(*) FROM pg_trigger WHERE tgrelid = to_regclass('public.' || t) AND tgname = 'a_hidden_via_rpc_' || t AND NOT tgisinternal
          AND tgenabled = 'O' AND (tgtype & 1) <> 0 AND (tgtype & 2) <> 0 AND (tgtype & 16) <> 0 AND (tgtype & 4) = 0 AND (tgtype & 8) = 0
          AND pg_get_triggerdef(oid) LIKE '%BEFORE UPDATE OF hidden_at, hidden_reason ON public.' || t || ' FOR EACH ROW EXECUTE FUNCTION private.guard_hidden_via_rpc()%') <> 1 THEN
      RAISE EXCEPTION 'a_hidden_via_rpc_% is missing or the wrong shape', t;
    END IF;
    v_before := current_setting('hidelock.trg_' || t);
    SELECT count(*), string_agg(tgname, ' > ' ORDER BY tgname COLLATE "C") INTO v_n, v_names
      FROM pg_trigger WHERE tgrelid = to_regclass('public.' || t) AND NOT tgisinternal AND (tgtype & 2) = 2 AND (tgtype & 16) = 16;
    RAISE NOTICE '% BEFORE UPDATE triggers: % before, % after; order: %', t, split_part(v_before, '|', 1), v_n, v_names;
    IF v_n <> split_part(v_before, '|', 1)::int + 1 THEN RAISE EXCEPTION '% gained % BEFORE UPDATE triggers, expected exactly 1', t, v_n - split_part(v_before, '|', 1)::int; END IF;
    IF split_part(v_names, ' > ', 1) IS DISTINCT FROM 'a_hidden_via_rpc_' || t THEN
      RAISE EXCEPTION 'a_hidden_via_rpc_% does not fire first on %: %', t, t, v_names;
    END IF;
    IF substr(v_names, length('a_hidden_via_rpc_' || t) + 4) IS DISTINCT FROM split_part(v_before, '|', 2) THEN
      RAISE EXCEPTION 'the other BEFORE UPDATE triggers of % changed order or membership', t;
    END IF;
  END LOOP;
  -- every pre-existing trigger on the 8 tables is as it was (name, enabled, definition); only the 8 new ones are added
  IF COALESCE((SELECT md5(string_agg(c.relname || ':' || t2.tgname || ':' || t2.tgenabled::text || ':' || pg_get_triggerdef(t2.oid), '|' ORDER BY c.relname, t2.tgname))
                 FROM pg_trigger t2 JOIN pg_class c ON c.oid = t2.tgrelid
                WHERE c.oid = ANY (SELECT to_regclass('public.' || x) FROM unnest(v_tbls) x) AND NOT t2.tgisinternal AND t2.tgname NOT LIKE 'a\_hidden\_via\_rpc\_%'), '')
     IS DISTINCT FROM current_setting('hidelock.trg_fp') THEN
    RAISE EXCEPTION 'a pre-existing trigger on the 8 tables changed';
  END IF;

  -- admin_moderate_report and auto_hide_reported_content: bodies untouched
  IF md5((SELECT p.prosrc FROM pg_proc p WHERE p.oid = to_regprocedure('public.admin_moderate_report(uuid,text,text)'))) IS DISTINCT FROM current_setting('hidelock.src_amr') THEN
    RAISE EXCEPTION 'admin_moderate_report changed';
  END IF;
  IF md5((SELECT p.prosrc FROM pg_proc p WHERE p.oid = to_regprocedure('public.auto_hide_reported_content()'))) IS DISTINCT FROM current_setting('hidelock.src_ahr') THEN
    RAISE EXCEPTION 'auto_hide_reported_content changed';
  END IF;

  -- admin_set_listing_hidden: the new body shapes, signature / owner / DEFINER / ACL as before
  f := 'public.admin_set_listing_hidden(uuid,boolean)';
  IF NOT COALESCE((SELECT p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig @> ARRAY['search_path=""'] AND p.prorettype = 'void'::regtype AND p.pronargs = 2
                     FROM pg_proc p WHERE p.oid = to_regprocedure(f)), false) THEN
    RAISE EXCEPTION '% is not SECURITY DEFINER / owner postgres / search_path empty / void', f;
  END IF;
  IF COALESCE((SELECT md5(string_agg(pg_get_userbyid(a.grantee) || ':' || a.privilege_type, ',' ORDER BY a.grantee, a.privilege_type))
                 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = to_regprocedure(f)), '') IS DISTINCT FROM current_setting('hidelock.acl_slh') THEN
    RAISE EXCEPTION '% changed its EXECUTE grants', f;
  END IF;
  IF has_function_privilege('anon', to_regprocedure(f), 'EXECUTE') OR NOT has_function_privilege('authenticated', to_regprocedure(f), 'EXECUTE') THEN
    RAISE EXCEPTION '% is not executable by authenticated only (of the client roles)', f;
  END IF;
  v_def := pg_get_functiondef(to_regprocedure(f));
  v_p0 := position('IF NOT public.is_admin() THEN' IN v_def);
  v_p1 := position('RAISE EXCEPTION ''ADMIN_ONLY''' IN v_def);
  v_p2 := position('UPDATE public.marketplace_listings' IN v_def);
  v_p3 := position('INSERT INTO private.admin_audit' IN v_def);
  IF v_p0 = 0 OR v_p1 = 0 OR v_p2 = 0 OR v_p3 = 0 OR NOT (v_p0 < v_p1 AND v_p1 < v_p2 AND v_p2 < v_p3) THEN
    RAISE EXCEPTION 'admin_set_listing_hidden: the gate, the UPDATE and the audit row are not in that order';
  END IF;
  IF position('''listing_hide''' IN v_def) = 0 OR position('''listing_restore''' IN v_def) = 0 OR position('''listing'', p_listing_id::text' IN v_def) = 0
     OR position('jsonb_build_object(''hidden'', p_hidden)' IN v_def) = 0 OR position('RAISE EXCEPTION ''NO_SUCH_LISTING''' IN v_def) = 0
     OR position('coalesce(hidden_at, pg_catalog.now())' IN v_def) = 0 OR position('''admin_removed''' IN v_def) = 0
     OR position('set_config(''app.trusted_marketplace'', ''on'', true)' IN v_def) = 0 OR position('set_config(''app.trusted_marketplace'', ''off'', true)' IN v_def) = 0 THEN
    RAISE EXCEPTION 'admin_set_listing_hidden lost a code shape';
  END IF;
  RAISE NOTICE 'assertions true: INVOKER guard owned by postgres with no client EXECUTE, 8 triggers (shape, +1, first in order), every other trigger and the two untouched RPC bodies unchanged, admin_set_listing_hidden audited with its ACL as before';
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
VALUES ('20261286_hidden_fields_lock.sql', 'f7e8bdfb8c2c4b2c2071f245e7b33dc6aad8a610f773f4e7ba6265fc952be491')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

-- ─── Verification after applying (read-only, run alone) ─────────────────────
--   verify_schema QUERY 1: the 8 D-trigger rows and the four 20261286_hidden_fields_lock rows read OK (the guard, the 8 triggers and their
--   order, the derived writer set, admin_set_listing_hidden's audit shape).
--
-- ─── Rollback ───────────────────────────────────────────────────────────────
--   DROP TRIGGER a_hidden_via_rpc_<table> ON public.<table>;   (the 8 tables above)   DROP FUNCTION private.guard_hidden_via_rpc();
--   CREATE OR REPLACE public.admin_set_listing_hidden back to 20261183:431-451 (no audit row, search_path 'public');
--   remove the verify_schema rows and delete the schema_migrations_applied row.
--   Not wanted: it re-opens the direct admin hide / unhide write described at the top.
