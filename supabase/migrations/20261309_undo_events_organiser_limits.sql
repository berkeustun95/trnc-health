-- ═══════════════════════════════════════════════════════════════════════════
-- 20261309 — UNDO of 20261308 (Events organiser: the monthly-limits switch, the allowance read, the TR + EN fix note)
-- ═══════════════════════════════════════════════════════════════════════════
-- ledger:undo-of 20261308_events_organiser_limits.sql
--
-- ⚠ NOT PART OF A NORMAL RELEASE. Written and kept so that taking 20261308 back out is ONE approval. Apply it only on Berke's explicit go.
--
-- WHAT IT DOES: puts private.event_allowance and public.request_event_fix back to the exact bodies 20261290 installed (md5(prosrc) asserted before and after),
--   drops public.set_event_limits_off(boolean) and public.my_event_allowance(), drops event_admin_settings.limits_off, restores the table comment, and deletes the
--   ledger row of 20261308 in the same transaction (so 20261308 can be applied again). Owner, ACL and attributes of the two restored functions are asserted unchanged.
-- WHO CAN DO WHAT AFTER IT: exactly as after 20261303 and before 20261308: every monthly limit applies as stored; no switch, no allowance read; a fix item has no note_tr / note_en.
--   Fix items already stored with note_tr / note_en keep them as plain data (nothing reads them).
-- IT REFUSES (nothing applied) unless: 20261308 is in the ledger; both live bodies are exactly the ones 20261308 installed (a later change is never overwritten); the attributes
--   and privileges are the ones 20261290 gave the two functions; both new functions exist; limits_off is NOT on (switch the limits back on first with
--   public.set_event_limits_off(false): dropping the column while it is on would put every limit back at once, silently).
-- ORDER: apply this file BEFORE 20261291 (the undo of 20261290). 20261291 does not know the two new functions: if it runs first they stay behind as orphans, the ledger row of
--   20261308 is stale, and this file then refuses (its bodies are gone).
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $pre$
DECLARE
  v_ea oid := to_regprocedure('private.event_allowance(uuid,uuid)');
  v_rf oid := to_regprocedure('public.request_event_fix(uuid,jsonb,integer)');
  v_off boolean;
  v_ea_new constant text := '0178f054d9b70e5894d3721b8bdb5fd7';  -- md5(prosrc) of 20261308's private.event_allowance
  v_rf_new constant text := 'cdda1a99b546765cfafa4959bb45a8a2';  -- md5(prosrc) of 20261308's public.request_event_fix
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261308_events_organiser_limits.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261308_events_organiser_limits.sql is not recorded in the ledger, there is nothing to undo. Nothing applied.';
  END IF;
  IF v_ea IS NULL OR v_rf IS NULL OR to_regclass('public.event_admin_settings') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: private.event_allowance, public.request_event_fix or event_admin_settings is missing (20261290 undone?). Nothing applied.';
  END IF;
  IF to_regprocedure('public.set_event_limits_off(boolean)') IS NULL OR to_regprocedure('public.my_event_allowance()') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: set_event_limits_off or my_event_allowance is missing (partly undone?). Nothing applied.';
  END IF;
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = v_ea) IS DISTINCT FROM v_ea_new THEN
    RAISE EXCEPTION 'REFUSING: the live body of private.event_allowance is not the one 20261308 installed (changed since, or already restored). Nothing applied.';
  END IF;
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = v_rf) IS DISTINCT FROM v_rf_new THEN
    RAISE EXCEPTION 'REFUSING: the live body of public.request_event_fix is not the one 20261308 installed (changed since, or already restored). Nothing applied.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_ea AND p.prosecdef AND p.provolatile = 's' AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql') AND pg_get_userbyid(p.proowner) = 'postgres'
                    AND array_to_string(p.proconfig, ',') = 'search_path=""') THEN
    RAISE EXCEPTION 'REFUSING: private.event_allowance is not SECURITY DEFINER / STABLE / plpgsql / owned by postgres / search_path empty. Nothing applied.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_rf AND p.prosecdef AND p.provolatile = 'v' AND p.prorettype = 'jsonb'::regtype AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql') AND pg_get_userbyid(p.proowner) = 'postgres'
                    AND array_to_string(p.proconfig, ',') = 'search_path=public, pg_temp') THEN
    RAISE EXCEPTION 'REFUSING: public.request_event_fix is not SECURITY DEFINER / VOLATILE / plpgsql / jsonb / owned by postgres / search_path public, pg_temp. Nothing applied.';
  END IF;
  IF (SELECT p.proacl IS NULL FROM pg_proc p WHERE p.oid = v_ea) OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(p.proacl) a WHERE p.oid = v_ea AND a.privilege_type = 'EXECUTE' AND (a.grantee = 0 OR pg_get_userbyid(a.grantee) IN ('anon', 'authenticated', 'service_role'))) THEN
    RAISE EXCEPTION 'REFUSING: private.event_allowance has an API-role EXECUTE or the default ACL (it must be nobody but its owner). Nothing applied.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p, aclexplode(p.proacl) a WHERE p.oid = v_rf AND a.privilege_type = 'EXECUTE' AND (a.grantee = 0 OR pg_get_userbyid(a.grantee) = 'anon'))
     OR NOT has_function_privilege('authenticated', v_rf, 'EXECUTE') THEN
    RAISE EXCEPTION 'REFUSING: public.request_event_fix EXECUTE is not authenticated-only. Nothing applied.';
  END IF;
  IF to_regprocedure('public.set_event_admin_settings(text,text,integer,integer,text[])') IS NULL
     OR (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'set_event_admin_settings') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'REFUSING: set_event_admin_settings is not exactly one function with the 5 arguments. Nothing applied.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = 'public.event_admin_settings'::regclass AND a.attname = 'limits_off' AND NOT a.attisdropped) THEN
    RAISE EXCEPTION 'REFUSING: event_admin_settings.limits_off is missing. Nothing applied.';
  END IF;
  SELECT st.limits_off INTO v_off FROM public.event_admin_settings st WHERE st.id FOR UPDATE;
  IF v_off IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'REFUSING: the monthly-limits switch is ON (or the settings row is missing). Switch the limits back on first (set_event_limits_off(false)). Nothing applied.';
  END IF;
  PERFORM set_config('limoff.ea_acl', (SELECT coalesce(p.proacl::text, '') FROM pg_proc p WHERE p.oid = v_ea), true);
  PERFORM set_config('limoff.rf_acl', (SELECT coalesce(p.proacl::text, '') FROM pg_proc p WHERE p.oid = v_rf), true);
END $pre$;

-- the two bodies go back first (nothing reads the column after this), then the new functions and the column go
CREATE OR REPLACE FUNCTION private.event_allowance(p_uid uuid, p_place uuid, OUT used integer, OUT lim integer)
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''
AS $f$
DECLARE v_m0 timestamp := date_trunc('month', now() AT TIME ZONE 'Asia/Famagusta');
BEGIN
  IF p_place IS NOT NULL THEN
    SELECT CASE WHEN t.place_id IS NULL THEN s.default_monthly ELSE t.monthly_limit END INTO lim
      FROM public.event_admin_settings s LEFT JOIN public.place_event_terms t ON t.place_id = p_place WHERE s.id;
    SELECT count(*)::integer INTO used FROM public.event_submissions e
     WHERE e.kind = 'new' AND e.owner_place_id = p_place AND e.state <> 'removed' AND e.first_submitted_at IS NOT NULL
       AND (e.first_submitted_at AT TIME ZONE 'Asia/Famagusta') >= v_m0 AND (e.first_submitted_at AT TIME ZONE 'Asia/Famagusta') < v_m0 + interval '1 month';
  ELSE
    SELECT s.default_monthly INTO lim FROM public.event_admin_settings s WHERE s.id;
    SELECT count(*)::integer INTO used FROM public.event_submissions e
     WHERE e.kind = 'new' AND e.owner_place_id IS NULL AND e.first_submitted_by = p_uid AND e.state <> 'removed' AND e.first_submitted_at IS NOT NULL
       AND (e.first_submitted_at AT TIME ZONE 'Asia/Famagusta') >= v_m0 AND (e.first_submitted_at AT TIME ZONE 'Asia/Famagusta') < v_m0 + interval '1 month';
  END IF;
END
$f$;

CREATE OR REPLACE FUNCTION public.request_event_fix(p_id uuid, p_items jsonb, p_version integer)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE
  v_admin uuid := private.admin_gate();
  s public.event_submissions%ROWTYPE;
  v_item jsonb; v_out jsonb := '[]'::jsonb; v_field text;
BEGIN
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) NOT BETWEEN 1 AND 8 THEN RAISE EXCEPTION 'BAD_ITEMS'; END IF;
  SELECT * INTO s FROM public.event_submissions WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF s.state IS DISTINCT FROM 'pending' THEN RAISE EXCEPTION 'NOT_PENDING'; END IF;
  IF p_version IS DISTINCT FROM s.version THEN RAISE EXCEPTION 'CHANGED_SINCE_REVIEW'; END IF;
  FOR v_item IN SELECT x FROM jsonb_array_elements(p_items) x LOOP
    v_field := v_item ->> 'field';
    IF v_field IS NULL OR v_field NOT IN ('title', 'description', 'category', 'start', 'venue', 'hint', 'price', 'ticket', 'organiser', 'poster', 'photos', 'performers', 'genre', 'other')
       OR coalesce(v_item ->> 'reason_key', '') !~ '^[a-z_]{2,40}$' OR char_length(coalesce(v_item ->> 'note', '')) > 300 THEN
      RAISE EXCEPTION 'BAD_ITEMS';
    END IF;
    v_out := v_out || jsonb_build_array(jsonb_build_object('field', v_field, 'reason_key', v_item ->> 'reason_key', 'note', nullif(v_item ->> 'note', ''),
                                                           'before_hash', private.event_field_hash(s, v_field)));
  END LOOP;
  UPDATE public.event_submissions SET state = 'needs_fix', fix_items = v_out, fixed_other = false, reviewed_at = now(), last_touched_at = now(),
         warned_at = NULL, urgent_alerted_at = NULL WHERE id = s.id;
  PERFORM private.log_event_review(s.event_id, s.id, v_admin, 'fix',
            jsonb_build_object('fields', (SELECT jsonb_agg(i ->> 'field') FROM jsonb_array_elements(v_out) i),
                               'reasons', (SELECT jsonb_agg(i ->> 'reason_key') FROM jsonb_array_elements(v_out) i),
                               'note', (SELECT i ->> 'note' FROM jsonb_array_elements(v_out) i WHERE i ->> 'note' IS NOT NULL LIMIT 1)));
  RETURN jsonb_build_object('author_id', private.notice_recipient(s.owner_place_id, s.author_id), 'kind', 'fix', 'n', jsonb_array_length(v_out), 'title', s.title);
END
$f$;

DROP FUNCTION public.set_event_limits_off(boolean);
DROP FUNCTION public.my_event_allowance();
ALTER TABLE public.event_admin_settings DROP COLUMN limits_off;
COMMENT ON TABLE public.event_admin_settings IS
  'One row. write_mode off|testers|all (starts testers), nightlife_gate off|testers|on (starts off), daily brake, default monthly allowance, summary times (Famagusta HH:MM). RLS on, no policy, no client grant: read and written only by the admin RPCs. 20261290.';

-- verification:begin
DO $chk$
DECLARE
  v_ea oid := to_regprocedure('private.event_allowance(uuid,uuid)');
  v_rf oid := to_regprocedure('public.request_event_fix(uuid,jsonb,integer)');
BEGIN
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = v_ea) IS DISTINCT FROM '40f9e074926242bb45205dec1b770480' THEN
    RAISE EXCEPTION 'UNDO_LIMITS: the restored private.event_allowance does not hash to 20261290''s (md5 %).', (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = v_ea);
  END IF;
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = v_rf) IS DISTINCT FROM '591116f37f17a1bd6d7731a05ae99ca3' THEN
    RAISE EXCEPTION 'UNDO_LIMITS: the restored public.request_event_fix does not hash to 20261290''s (md5 %).', (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = v_rf);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_ea AND p.prosecdef AND p.provolatile = 's' AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql') AND pg_get_userbyid(p.proowner) = 'postgres'
                    AND array_to_string(p.proconfig, ',') = 'search_path=""') OR NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_rf AND p.prosecdef AND p.provolatile = 'v' AND p.prorettype = 'jsonb'::regtype AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql') AND pg_get_userbyid(p.proowner) = 'postgres'
                    AND array_to_string(p.proconfig, ',') = 'search_path=public, pg_temp') THEN
    RAISE EXCEPTION 'UNDO_LIMITS: an attribute of a restored function changed.';
  END IF;
  IF (SELECT coalesce(p.proacl::text, '') FROM pg_proc p WHERE p.oid = v_ea) IS DISTINCT FROM current_setting('limoff.ea_acl')
     OR (SELECT coalesce(p.proacl::text, '') FROM pg_proc p WHERE p.oid = v_rf) IS DISTINCT FROM current_setting('limoff.rf_acl') THEN
    RAISE EXCEPTION 'UNDO_LIMITS: the ACL of a restored function changed.';
  END IF;
  IF to_regprocedure('public.set_event_limits_off(boolean)') IS NOT NULL OR to_regprocedure('public.my_event_allowance()') IS NOT NULL THEN
    RAISE EXCEPTION 'UNDO_LIMITS: a new function is still there.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = 'public.event_admin_settings'::regclass AND a.attname = 'limits_off' AND NOT a.attisdropped) THEN
    RAISE EXCEPTION 'UNDO_LIMITS: limits_off is still there.';
  END IF;
  IF obj_description('public.event_admin_settings'::regclass, 'pg_class') IS DISTINCT FROM 'One row. write_mode off|testers|all (starts testers), nightlife_gate off|testers|on (starts off), daily brake, default monthly allowance, summary times (Famagusta HH:MM). RLS on, no policy, no client grant: read and written only by the admin RPCs. 20261290.' THEN
    RAISE EXCEPTION 'UNDO_LIMITS: the table comment is not 20261290''s.';
  END IF;
  IF (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'set_event_admin_settings') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'UNDO_LIMITS: set_event_admin_settings is not one function.';
  END IF;
END $chk$;
-- verification:end

DELETE FROM public.schema_migrations_applied WHERE filename = '20261308_events_organiser_limits.sql';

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
VALUES ('20261309_undo_events_organiser_limits.sql', '7601daaf7ef7802124eb9b2b307335aa249474199a234fd7547dc8db11079039')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

NOTIFY pgrst, 'reload schema';
