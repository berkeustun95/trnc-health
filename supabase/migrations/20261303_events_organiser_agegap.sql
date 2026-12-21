-- ═══════════════════════════════════════════════════════════════════════════
-- 20261303 — Events organiser: a draft's PRIVATE PHOTO UPLOAD asks for 18+ like every other organiser write
-- ═══════════════════════════════════════════════════════════════════════════
--
-- THE GAP (found after 20261290 was applied): private.organiser_gate (every organiser RPC) refuses an account that is not 18+ by date of birth
-- (public.i_am_adult(): unknown date of birth, a guest or no session all read as not-adult). The storage helper
-- public.event_submission_path_ok did not: its 'insert' mode checked guest, the server switch, a ban and the draft's own folder, but not age. Someone
-- who started a draft as an adult and later changed their birth date to under 18 could still add private photos to that draft.
--
-- WHAT THIS CHANGES (Berke, 2026-12-17: UPLOADS ONLY): ONE thing, in ONE function. The 'insert' branch of public.event_submission_path_ok now starts with
-- `public.i_am_adult() AND …`. Every other byte of the body is 20261290's. 'read' and 'delete' stay exactly as they were: an account that is no longer
-- 18+ still sees its own draft photos and can still delete them (and every organiser RPC already refuses it, so nothing can be sent for review).
--
-- WHO CAN DO WHAT AFTER THIS FILE (the storage policies `event_submissions_insert / _select / _delete` call this function; they are untouched):
--   add a private photo to a draft / needs_fix submission: a signed-in, non-guest account that is 18+ by date of birth, the server switch open for it
--     (write_mode all, or testers and listed), not banned, into its own <uid>/<submission>/ folder, under the file caps. Under 18, no date of birth, a
--     guest: refused. Before this file: the same, minus the age condition.
--   read a photo of one's own reachable submission: as before (age is not asked).
--   delete a photo while the submission is a draft / needs_fix: as before (the switch and the ban are asked, age is not).
--   Admins keep their own storage policies (read, delete, the move at approval): not touched.
-- WHO CAN CALL THE FUNCTION: unchanged (CREATE OR REPLACE keeps owner, ACL and attributes; asserted below: postgres owner, authenticated and
--   service_role EXECUTE as before, nothing for PUBLIC or anon). It stays SECURITY DEFINER + STABLE with search_path 'public','pg_temp'. i_am_adult()
--   is itself SECURITY DEFINER and reads auth.uid() (the caller, not the definer); the definer (postgres) owns it, so the call from inside works for
--   every caller (20261183: EXECUTE to authenticated, nothing to anon).
--
-- WHAT THE FILE REFUSES (nothing applied, each with its own plain message):
--   • 20261290 is not in the ledger, or the function / i_am_adult is missing;
--   • the LIVE body of event_submission_path_ok is neither 20261290's exactly (md5 of prosrc below) nor this file's own (a re-run is accepted);
--   • its attributes or privileges are not the ones 20261290 installed.
-- WHY md5(prosrc) AND NOT md5(pg_get_functiondef): prosrc is the stored body, byte for byte, the same on PG 17 and 18; pg_get_functiondef is rendered by
--   the server version (header layout, quoting of the search_path), so a hash of it read on one major would not match the other. What the
--   definition adds beyond the body (SECURITY DEFINER, STABLE, search_path, owner, return type, language, ACL) is asserted on its own, field by field.
--   The expected hash is not typed by hand: scripts/test-events-organiser-agegap-sql.mjs applies 20261290 and compares md5(prosrc) with the constant here.
--
-- THE SELF-TEST (rolled back by a sentinel, SQLSTATE AD001; fabricated accounts only; nothing printed is an id or a total): an adult account
-- that is a listed tester with a draft: add allowed (positive control: the switch is open, the only thing that changes below is the age); birth date
-- set to under 18: add refused, read and delete as before; an account with no birth date: add refused, read and delete as before; back to an adult:
-- add allowed. The switch (write_mode) and the tester list are changed INSIDE the rolled-back block only; after it the file asserts both are
-- exactly what they were before the block (live today: testers, no testers; it does NOT require 'testers', because a later, legitimate change of the
-- switch must not make a re-run refuse).
-- UNDO: 20261304_undo_events_organiser_agegap.sql (held on purpose, applied only on Berke's go).
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ─── 0. Pre-flight ─────────────────────────────────────────────────────────────────────────────────────
DO $pre$
DECLARE
  v_oid oid := to_regprocedure('public.event_submission_path_ok(text,text)');
  v_md5 text;
  v_old constant text := 'e9527fd317dfaab8a50c1689d3b11d2e';  -- md5(prosrc) of the body 20261290 installs
  v_new constant text := '5aa78dbce2709ddd8c0e1cb6a8033a80';  -- md5(prosrc) of the body this file installs
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261290_events_organiser.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261290_events_organiser.sql is not recorded in the ledger. Nothing applied.';
  END IF;
  IF v_oid IS NULL OR to_regprocedure('public.i_am_adult()') IS NULL OR to_regprocedure('private.organiser_switch_open(uuid)') IS NULL
     OR to_regclass('public.event_testers') IS NULL OR to_regclass('public.event_submissions') IS NULL OR to_regclass('public.event_admin_settings') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: event_submission_path_ok or something the self-test needs is missing. Nothing applied.';
  END IF;
  SELECT md5(p.prosrc) INTO v_md5 FROM pg_proc p WHERE p.oid = v_oid;
  IF v_md5 IS DISTINCT FROM v_old AND v_md5 IS DISTINCT FROM v_new THEN
    RAISE EXCEPTION 'REFUSING: the live body of public.event_submission_path_ok is not the one 20261290 installed (changed since). Re-derive from the live definition. Nothing applied.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_oid AND p.prosecdef AND p.provolatile = 's' AND p.prorettype = 'boolean'::regtype
                    AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql') AND pg_get_userbyid(p.proowner) = 'postgres'
                    AND array_to_string(p.proconfig, ',') = 'search_path=public, pg_temp') THEN
    RAISE EXCEPTION 'REFUSING: event_submission_path_ok is not SECURITY DEFINER / STABLE / plpgsql / boolean / owned by postgres / search_path public, pg_temp. Nothing applied.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p, aclexplode(p.proacl) a WHERE p.oid = v_oid AND a.privilege_type = 'EXECUTE' AND (a.grantee = 0 OR pg_get_userbyid(a.grantee) = 'anon'))
     OR NOT has_function_privilege('authenticated', v_oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'REFUSING: event_submission_path_ok EXECUTE is not authenticated-only (PUBLIC or anon holds it, or authenticated lost it). Nothing applied.';
  END IF;
  PERFORM set_config('agegap.acl', (SELECT coalesce(p.proacl::text, '') FROM pg_proc p WHERE p.oid = v_oid), true);
  PERFORM set_config('agegap.src_before', (SELECT p.prosrc FROM pg_proc p WHERE p.oid = v_oid), true);
END $pre$;

-- ─── 1. The function: 20261290's body with ONE condition added on the insert branch ─────────────────────
-- storage: may the caller reach this event-submissions object (path <uid>/<submission>/<file>)? Read the helper's mode.
--   read:   whoever reaches the submission.
--   insert: 18+ by date of birth (public.i_am_adult(); added by this file), a draft / needs_fix submission, into the caller's own folder, as <1 to 4 digits>.<jpg|jpeg|png|webp>,
--           while the submission's folder holds fewer than 12 files and the caller's own folder fewer than 200 (private files only: approved photos have moved out).
--           Two uploads at the very same moment can overshoot a limit by a few: the limits bound the folder, they do not meter it. Never while Storage reports a
--           signed-URL, resumable (tus) or S3 upload: those finish as super user and keep an existing object's id, so the recorded eTag is the lock
--           (submit_event / approve_event_submission); this only closes the door earlier.
--   delete: only while the submission is a draft or needs a fix (age is not asked, so an account that fell under 18 can still clean its own draft up).
CREATE OR REPLACE FUNCTION public.event_submission_path_ok(p_name text, p_mode text)
 RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE v_sub uuid; v_state text; v_author uuid; v_place uuid;
BEGIN
  IF auth.uid() IS NULL OR public.is_anonymous_session() THEN RETURN false; END IF;
  BEGIN
    v_sub := (storage.foldername(p_name))[2]::uuid;
  EXCEPTION WHEN invalid_text_representation OR data_exception THEN
    RETURN false;
  END;
  SELECT s.state, s.author_id, s.owner_place_id INTO v_state, v_author, v_place FROM public.event_submissions s WHERE s.id = v_sub;
  IF NOT FOUND OR NOT private.row_accessible(auth.uid(), v_place, v_author) THEN RETURN false; END IF;
  -- Berke, 2026-12-16: only cancelling ignores the emergency stop. Adding or deleting a photo follows the same switch rule as every organiser write (the gate)
  -- (off: nobody, testers: testers, all: everyone) and is refused for a banned account; reading one's own photos stays allowed.
  IF p_mode IN ('insert', 'delete') AND (NOT private.organiser_switch_open(auth.uid())
     OR EXISTS (SELECT 1 FROM public.profiles pr WHERE pr.id = auth.uid() AND pr.ugc_banned_until IS NOT NULL AND pr.ugc_banned_until > now())) THEN
    RETURN false;
  END IF;
  RETURN CASE p_mode
    WHEN 'read'   THEN true
    WHEN 'insert' THEN public.i_am_adult() AND v_state IN ('draft', 'needs_fix') AND (storage.foldername(p_name))[1] = auth.uid()::text
                       AND (storage.foldername(p_name))[2] = v_sub::text
                       AND p_name ~ '^[^/]+/[^/]+/[0-9]{1,4}\.(jpg|jpeg|png|webp)$'
                       AND coalesce(current_setting('storage.operation', true), '') !~* '(sign|tus|s3)'
                       AND (SELECT count(*) FROM storage.objects o WHERE o.bucket_id = 'event-submissions'
                                                                     AND o.name LIKE auth.uid()::text || '/' || v_sub::text || '/%') < 12
                       AND (SELECT count(*) FROM storage.objects o WHERE o.bucket_id = 'event-submissions'
                                                                     AND o.name LIKE auth.uid()::text || '/%') < 200
    WHEN 'delete' THEN v_state IN ('draft', 'needs_fix')
    ELSE false END;
END
$f$;

-- ─── 2. Proof: the body is 20261290's plus the one condition, nothing else moved ─────────────────────────
DO $chk$
DECLARE
  v_oid oid := to_regprocedure('public.event_submission_path_ok(text,text)');
  v_before text := current_setting('agegap.src_before');
  v_want text := replace(v_before, E'    WHEN ''insert'' THEN v_state IN', E'    WHEN ''insert'' THEN public.i_am_adult() AND v_state IN');
  v_src text;
BEGIN
  SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = v_oid;
  IF v_src IS DISTINCT FROM v_want THEN
    RAISE EXCEPTION 'AGEGAP: the installed body is not the previous body plus the one age condition (md5 %). Aborting.', md5(v_src);
  END IF;
  IF md5(v_src) IS DISTINCT FROM '5aa78dbce2709ddd8c0e1cb6a8033a80' THEN RAISE EXCEPTION 'AGEGAP: the installed body does not hash to the expected value (md5 %).', md5(v_src); END IF;
  IF (length(v_src) - length(replace(v_src, 'i_am_adult', ''))) <> length('i_am_adult') THEN
    RAISE EXCEPTION 'AGEGAP: i_am_adult is not called exactly once (the read and delete branches must not ask the age).';
  END IF;
  IF v_src NOT LIKE '%private.organiser_switch_open(auth.uid())%' THEN RAISE EXCEPTION 'AGEGAP: the switch call is gone from the body.'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_oid AND p.prosecdef AND p.provolatile = 's' AND p.prorettype = 'boolean'::regtype
                    AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql') AND pg_get_userbyid(p.proowner) = 'postgres'
                    AND array_to_string(p.proconfig, ',') = 'search_path=public, pg_temp') THEN
    RAISE EXCEPTION 'AGEGAP: an attribute of event_submission_path_ok changed.';
  END IF;
  IF (SELECT coalesce(p.proacl::text, '') FROM pg_proc p WHERE p.oid = v_oid) IS DISTINCT FROM current_setting('agegap.acl') THEN
    RAISE EXCEPTION 'AGEGAP: the ACL of event_submission_path_ok changed.';
  END IF;
  RAISE NOTICE 'AGEGAP: body = previous body + the age condition on the insert branch; attributes and ACL unchanged';
END $chk$;

-- ─── 3. Self-test (rolled back) ────────────────────────────────────────────────────────────────────────
-- verification:begin
DO $selftest$
DECLARE
  uA uuid := gen_random_uuid(); uNod uuid := gen_random_uuid(); dA uuid := gen_random_uuid(); dN uuid := gen_random_uuid();
  v_mode0 text; v_testers0 int; v_rolled boolean := false; v_b boolean; r record;
  v_old date := (now() - interval '30 years')::date; v_young date := (now() - interval '16 years')::date;
BEGIN
  SELECT write_mode INTO v_mode0 FROM public.event_admin_settings WHERE id;
  SELECT count(*) INTO v_testers0 FROM public.event_testers;
  BEGIN
    PERFORM set_config('request.jwt.claims', '', true);
    EXECUTE 'SET LOCAL ROLE postgres';
    -- inside the rolled-back block only: the switch is 'testers' and the two accounts are listed, so the age is the one thing that varies
    UPDATE public.event_admin_settings SET write_mode = 'testers' WHERE id;
    INSERT INTO auth.users (id, email, is_anonymous) VALUES (uA, 'selftest-agegap-' || uA::text || '@example.invalid', false), (uNod, 'selftest-agegap-' || uNod::text || '@example.invalid', false);
    INSERT INTO public.profiles (id, role) VALUES (uA, 'customer'), (uNod, 'customer') ON CONFLICT (id) DO NOTHING;
    UPDATE public.profiles SET date_of_birth = v_old WHERE id = uA;
    UPDATE public.profiles SET date_of_birth = NULL WHERE id = uNod;
    INSERT INTO public.event_testers (user_id) VALUES (uA), (uNod);
    INSERT INTO public.event_submissions (id, author_id, kind, state, title) VALUES (dA, uA, 'new', 'draft', 'zz agegap selftest draft'), (dN, uNod, 'new', 'draft', 'zz agegap selftest draft');
    IF (SELECT count(*) FROM public.profiles WHERE id IN (uA, uNod)) <> 2 OR (SELECT count(*) FROM public.event_submissions WHERE id IN (dA, dN)) <> 2
       OR NOT private.organiser_switch_open(uA) OR NOT private.organiser_switch_open(uNod) THEN
      RAISE EXCEPTION 'AGEGAP_SELFTEST: the fabricated accounts or drafts did not land';
    END IF;

    FOR r IN
      SELECT * FROM (VALUES
        (1,  'adult tester: add a photo (positive control)',            uA,   NULL::text,                                                                  'insert', true),
        (2,  'adult tester: read',                                      uA,   NULL,                                                                        'read',   true),
        (3,  'adult tester: delete',                                    uA,   NULL,                                                                        'delete', true),
        (4,  'under 18 (birth date changed): add refused',              uA,   format('UPDATE public.profiles SET date_of_birth = %L WHERE id = %L', v_young, uA), 'insert', false),
        (5,  'under 18: read as before',                                uA,   NULL,                                                                        'read',   true),
        (6,  'under 18: delete as before',                              uA,   NULL,                                                                        'delete', true),
        (7,  'no birth date (cleared): add refused',                    uA,   format('UPDATE public.profiles SET date_of_birth = NULL WHERE id = %L', uA), 'insert', false),
        (8,  'no birth date: read as before',                           uA,   NULL,                                                                        'read',   true),
        (9,  'no birth date: delete as before',                         uA,   NULL,                                                                        'delete', true),
        (10, 'account that never had a birth date: add refused',        uNod, NULL,                                                                        'insert', false),
        (11, 'account that never had a birth date: read as before',     uNod, NULL,                                                                        'read',   true),
        (12, 'adult again: add allowed (positive control)',             uA,   format('UPDATE public.profiles SET date_of_birth = %L WHERE id = %L', v_old, uA), 'insert', true)
      ) AS c(n, lbl, who, setup, mode, want)
      ORDER BY n
    LOOP
      IF r.setup IS NOT NULL THEN EXECUTE r.setup; END IF;
      PERFORM set_config('request.jwt.claims', json_build_object('sub', r.who, 'role', 'authenticated')::text, true);
      EXECUTE 'SET LOCAL ROLE authenticated';
      v_b := NULL;
      BEGIN
        SELECT public.event_submission_path_ok(r.who::text || '/' || (CASE WHEN r.who = uA THEN dA ELSE dN END)::text || '/1.jpg', r.mode) INTO v_b;
      EXCEPTION WHEN OTHERS THEN v_b := NULL;
      END;
      EXECUTE 'SET LOCAL ROLE postgres';
      PERFORM set_config('request.jwt.claims', '', true);
      IF v_b IS DISTINCT FROM r.want THEN
        RAISE EXCEPTION 'AGEGAP_SELFTEST: case % (%) answered %, expected %', r.n, r.lbl, coalesce(v_b::text, 'an error'), r.want;
      END IF;
    END LOOP;
    RAISE NOTICE 'AGEGAP_SELFTEST: 12 cases passed (add refused under 18 and with no birth date, read and delete as before, adult allowed before and after)';
    RAISE EXCEPTION 'agegap selftest sentinel' USING ERRCODE = 'AD001';
  EXCEPTION WHEN SQLSTATE 'AD001' THEN v_rolled := true;
  END;
  IF NOT v_rolled THEN RAISE EXCEPTION 'AGEGAP_SELFTEST: the sentinel did not fire'; END IF;
  IF (SELECT write_mode FROM public.event_admin_settings WHERE id) IS DISTINCT FROM v_mode0 THEN RAISE EXCEPTION 'AGEGAP_SELFTEST: write_mode was not restored after the self-test'; END IF;
  IF (SELECT count(*) FROM public.event_testers) <> v_testers0 THEN RAISE EXCEPTION 'AGEGAP_SELFTEST: the tester list was not restored after the self-test'; END IF;
  IF EXISTS (SELECT 1 FROM auth.users WHERE id IN (uA, uNod)) OR EXISTS (SELECT 1 FROM public.event_submissions WHERE id IN (dA, dN)) THEN
    RAISE EXCEPTION 'AGEGAP_SELFTEST: the self-test did not roll back (a fabricated row remains)';
  END IF;
END $selftest$;
-- verification:end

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
VALUES ('20261303_events_organiser_agegap.sql', '44362f96f25f2c20962daab018b6d8f7d6d9fbb05729434196e2ecdd9b15302a')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;
