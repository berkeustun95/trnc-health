-- ═══════════════════════════════════════════════════════════════════════════
-- 20261304 — UNDO of 20261303 (Events organiser: the age check on private photo uploads)
-- ═══════════════════════════════════════════════════════════════════════════
-- ledger:undo-of 20261303_events_organiser_agegap.sql
--
-- ⚠ NOT PART OF A NORMAL RELEASE. Written and kept so that taking the age check back out is ONE approval. Apply it only on Berke's explicit go.
--
-- WHAT IT DOES: puts public.event_submission_path_ok back to the exact body 20261290 installed (md5(prosrc) asserted before and after), so an account
-- under 18 or with no birth date can add private photos to its own draft again. Nothing else moves (owner, ACL, attributes asserted unchanged).
-- WHO CAN DO WHAT AFTER IT: exactly as after 20261290 and before 20261303: the 'insert' branch asks guest / switch / ban / the draft's own folder, not age.
-- IT REFUSES (nothing applied) unless: 20261303 is in the ledger; the live body is exactly the one 20261303 installed (a later change is never
--   overwritten); the attributes and privileges are the ones 20261290 gave the function.
-- If 20261291 (the undo of 20261290) was applied first the function is gone and this file refuses; the ledger row of 20261303 then stays as a stale
--   record (verify_schema.sql filters its token in that state).
-- The ledger row of 20261303 is removed in the same transaction, so 20261303 can be applied again.
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $pre$
DECLARE
  v_oid oid := to_regprocedure('public.event_submission_path_ok(text,text)');
  v_age constant text := '5aa78dbce2709ddd8c0e1cb6a8033a80';  -- md5(prosrc) of 20261303's body
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261303_events_organiser_agegap.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261303_events_organiser_agegap.sql is not recorded in the ledger, there is nothing to undo. Nothing applied.';
  END IF;
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'REFUSING: public.event_submission_path_ok is missing (20261290 undone?). Nothing applied.';
  END IF;
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = v_oid) IS DISTINCT FROM v_age THEN
    RAISE EXCEPTION 'REFUSING: the live body of public.event_submission_path_ok is not the one 20261303 installed (changed since, or already restored). Nothing applied.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_oid AND p.prosecdef AND p.provolatile = 's' AND p.prorettype = 'boolean'::regtype
                    AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql') AND pg_get_userbyid(p.proowner) = 'postgres'
                    AND array_to_string(p.proconfig, ',') = 'search_path=public, pg_temp') THEN
    RAISE EXCEPTION 'REFUSING: event_submission_path_ok is not SECURITY DEFINER / STABLE / plpgsql / boolean / owned by postgres / search_path public, pg_temp. Nothing applied.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p, aclexplode(p.proacl) a WHERE p.oid = v_oid AND a.privilege_type = 'EXECUTE' AND (a.grantee = 0 OR pg_get_userbyid(a.grantee) = 'anon'))
     OR NOT has_function_privilege('authenticated', v_oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'REFUSING: event_submission_path_ok EXECUTE is not authenticated-only. Nothing applied.';
  END IF;
  PERFORM set_config('agegap.acl', (SELECT coalesce(p.proacl::text, '') FROM pg_proc p WHERE p.oid = v_oid), true);
END $pre$;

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
    WHEN 'insert' THEN v_state IN ('draft', 'needs_fix') AND (storage.foldername(p_name))[1] = auth.uid()::text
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

-- verification:begin
DO $chk$
DECLARE v_oid oid := to_regprocedure('public.event_submission_path_ok(text,text)');
BEGIN
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = v_oid) IS DISTINCT FROM 'e9527fd317dfaab8a50c1689d3b11d2e' THEN
    RAISE EXCEPTION 'UNDO_AGEGAP: the restored body does not hash to 20261290''s (md5 %).', (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = v_oid);
  END IF;
  IF (SELECT p.prosrc FROM pg_proc p WHERE p.oid = v_oid) LIKE '%i_am_adult%' THEN RAISE EXCEPTION 'UNDO_AGEGAP: the body still asks the age.'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_oid AND p.prosecdef AND p.provolatile = 's' AND p.prorettype = 'boolean'::regtype
                    AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql') AND pg_get_userbyid(p.proowner) = 'postgres'
                    AND array_to_string(p.proconfig, ',') = 'search_path=public, pg_temp') THEN
    RAISE EXCEPTION 'UNDO_AGEGAP: an attribute of event_submission_path_ok changed.';
  END IF;
  IF (SELECT coalesce(p.proacl::text, '') FROM pg_proc p WHERE p.oid = v_oid) IS DISTINCT FROM current_setting('agegap.acl') THEN
    RAISE EXCEPTION 'UNDO_AGEGAP: the ACL of event_submission_path_ok changed.';
  END IF;
END $chk$;
-- verification:end

DELETE FROM public.schema_migrations_applied WHERE filename = '20261303_events_organiser_agegap.sql';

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
VALUES ('20261304_undo_events_organiser_agegap.sql', '99235c6885254790b065f517476c0232cf837db95a9dd87ee8e15bd297c637ff')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;
