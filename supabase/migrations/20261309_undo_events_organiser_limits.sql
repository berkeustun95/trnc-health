-- ═══════════════════════════════════════════════════════════════════════════
-- 20261309 — UNDO of 20261308 (Events organiser: the active-events limit, the limits-off switch, the allowance read, the TR + EN fix note)
-- ═══════════════════════════════════════════════════════════════════════════
-- ledger:undo-of 20261308_events_organiser_limits.sql
--
-- ⚠ NOT PART OF A NORMAL RELEASE. Written and kept so that taking 20261308 back out is ONE approval. Apply it only on Berke's explicit go.
--
-- WHAT IT DOES: puts private.event_allowance, public.request_event_fix, public.submit_event and public.withdraw_event_submission back to the exact bodies 20261290 installed
--   (md5(prosrc) asserted before and after), drops public.set_event_limits_off(boolean) and public.my_event_allowance(), drops event_admin_settings.limits_off, restores the comment of
--   the settings table to 20261290's text and removes the two column comments 20261308 added (default_monthly, monthly_limit had none), and deletes the ledger row of 20261308 in the same
--   transaction (so 20261308 can be applied again). Owner, ACL and attributes of the four restored functions are asserted unchanged.
-- WHO CAN DO WHAT AFTER IT: exactly as after 20261303 and before 20261308: the per-calendar-month send count applies as stored; no switch, no allowance read; a needs_fix submission cannot be
--   withdrawn; a fix item has no note_tr / note_en. Fix items already stored with note_tr / note_en keep them as plain data (nothing reads them). Rows that sit in a draft after a
--   withdraw from needs_fix stay drafts (nothing moves them).
-- IT REFUSES (nothing applied) unless: 20261308 is in the ledger; the four live bodies are exactly the ones 20261308 installed (a later change is never overwritten); the attributes
--   and privileges are the ones 20261290 gave the four functions; both new functions exist; the comments are the ones 20261308 set; limits_off is NOT on (switch the limits back on first with
--   public.set_event_limits_off(false): dropping the column while it is on would put every limit back at once, silently). The switch row is locked (FOR UPDATE) for the whole transaction.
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
  v_sm oid := to_regprocedure('public.submit_event(uuid)');
  v_wd oid := to_regprocedure('public.withdraw_event_submission(uuid)');
  v_off boolean;
  v_ea_new constant text := '7f370ba9e666f215814b1b74cca92ef6';  -- md5(prosrc) of 20261308's private.event_allowance
  v_rf_new constant text := 'cdda1a99b546765cfafa4959bb45a8a2';  -- md5(prosrc) of 20261308's public.request_event_fix
  v_sm_new constant text := 'dcd69944da953951964c861bb19a2c90';  -- md5(prosrc) of 20261308's public.submit_event
  v_wd_new constant text := '7cef4f3c7cf4715263b976cf66fb18de';  -- md5(prosrc) of 20261308's public.withdraw_event_submission
  v_tbl_new constant text := 'One row. write_mode off|testers|all (starts testers), nightlife_gate off|testers|on (starts off), daily brake, default number of active events at once, summary times (Famagusta HH:MM). RLS on, no policy, no client grant: read and written only by the admin RPCs. 20261290. limits_off true = every active-events limit off (the count is still read, the stored numbers are kept). 20261308.';
  v_col_def constant text := 'Active events at once allowed for a place with no row of its own in place_event_terms (and for an account with no place). 20261308.';
  v_col_lim constant text := 'Active events at once allowed for this place; NULL = no limit. 20261308.';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261308_events_organiser_limits.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261308_events_organiser_limits.sql is not recorded in the ledger, there is nothing to undo. Nothing applied.';
  END IF;
  IF v_ea IS NULL OR v_rf IS NULL OR v_sm IS NULL OR v_wd IS NULL OR to_regclass('public.event_admin_settings') IS NULL OR to_regclass('public.place_event_terms') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: private.event_allowance, public.request_event_fix, public.submit_event, public.withdraw_event_submission, event_admin_settings or place_event_terms is missing (20261290 undone?). Nothing applied.';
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
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = v_sm) IS DISTINCT FROM v_sm_new THEN
    RAISE EXCEPTION 'REFUSING: the live body of public.submit_event is not the one 20261308 installed (changed since, or already restored). Nothing applied.';
  END IF;
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = v_wd) IS DISTINCT FROM v_wd_new THEN
    RAISE EXCEPTION 'REFUSING: the live body of public.withdraw_event_submission is not the one 20261308 installed (changed since, or already restored). Nothing applied.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_ea AND p.prosecdef AND p.provolatile = 's' AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql') AND pg_get_userbyid(p.proowner) = 'postgres'
                    AND array_to_string(p.proconfig, ',') = 'search_path=""') THEN
    RAISE EXCEPTION 'REFUSING: private.event_allowance is not SECURITY DEFINER / STABLE / plpgsql / owned by postgres / search_path empty. Nothing applied.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_rf AND p.prosecdef AND p.provolatile = 'v' AND p.prorettype = 'jsonb'::regtype AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql') AND pg_get_userbyid(p.proowner) = 'postgres'
                    AND array_to_string(p.proconfig, ',') = 'search_path=public, pg_temp') THEN
    RAISE EXCEPTION 'REFUSING: public.request_event_fix is not SECURITY DEFINER / VOLATILE / plpgsql / jsonb / owned by postgres / search_path public, pg_temp. Nothing applied.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_sm AND p.prosecdef AND p.provolatile = 'v' AND p.prorettype = 'jsonb'::regtype AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql') AND pg_get_userbyid(p.proowner) = 'postgres'
                    AND array_to_string(p.proconfig, ',') = 'search_path=public, pg_temp') THEN
    RAISE EXCEPTION 'REFUSING: public.submit_event is not SECURITY DEFINER / VOLATILE / plpgsql / jsonb / owned by postgres / search_path public, pg_temp. Nothing applied.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_wd AND p.prosecdef AND p.provolatile = 'v' AND p.prorettype = 'void'::regtype AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql') AND pg_get_userbyid(p.proowner) = 'postgres'
                    AND array_to_string(p.proconfig, ',') = 'search_path=public, pg_temp') THEN
    RAISE EXCEPTION 'REFUSING: public.withdraw_event_submission is not SECURITY DEFINER / VOLATILE / plpgsql / void / owned by postgres / search_path public, pg_temp. Nothing applied.';
  END IF;
  IF (SELECT p.proacl IS NULL FROM pg_proc p WHERE p.oid = v_ea) OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(p.proacl) a WHERE p.oid = v_ea AND a.privilege_type = 'EXECUTE' AND (a.grantee = 0 OR pg_get_userbyid(a.grantee) IN ('anon', 'authenticated', 'service_role'))) THEN
    RAISE EXCEPTION 'REFUSING: private.event_allowance has an API-role EXECUTE or the default ACL (it must be nobody but its owner). Nothing applied.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p, aclexplode(p.proacl) a WHERE p.oid IN (v_rf, v_sm, v_wd) AND a.privilege_type = 'EXECUTE' AND (a.grantee = 0 OR pg_get_userbyid(a.grantee) = 'anon'))
     OR NOT has_function_privilege('authenticated', v_rf, 'EXECUTE') OR NOT has_function_privilege('authenticated', v_sm, 'EXECUTE') OR NOT has_function_privilege('authenticated', v_wd, 'EXECUTE') THEN
    RAISE EXCEPTION 'REFUSING: EXECUTE on request_event_fix / submit_event / withdraw_event_submission is not authenticated-only. Nothing applied.';
  END IF;
  IF to_regprocedure('public.set_event_admin_settings(text,text,integer,integer,text[])') IS NULL
     OR (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'set_event_admin_settings') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'REFUSING: set_event_admin_settings is not exactly one function with the 5 arguments. Nothing applied.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = 'public.event_admin_settings'::regclass AND a.attname = 'limits_off' AND NOT a.attisdropped) THEN
    RAISE EXCEPTION 'REFUSING: event_admin_settings.limits_off is missing. Nothing applied.';
  END IF;
  IF obj_description('public.event_admin_settings'::regclass, 'pg_class') IS DISTINCT FROM v_tbl_new
     OR col_description('public.event_admin_settings'::regclass, (SELECT attnum FROM pg_attribute WHERE attrelid = 'public.event_admin_settings'::regclass AND attname = 'default_monthly')) IS DISTINCT FROM v_col_def
     OR col_description('public.place_event_terms'::regclass, (SELECT attnum FROM pg_attribute WHERE attrelid = 'public.place_event_terms'::regclass AND attname = 'monthly_limit')) IS DISTINCT FROM v_col_lim THEN
    RAISE EXCEPTION 'REFUSING: a comment (settings table, default_monthly, monthly_limit) is not the one 20261308 set (changed since). Nothing applied.';
  END IF;
  SELECT st.limits_off INTO v_off FROM public.event_admin_settings st WHERE st.id FOR UPDATE;
  IF v_off IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'REFUSING: the limits-off switch is ON (or the settings row is missing). Switch the limits back on first (set_event_limits_off(false)). Nothing applied.';
  END IF;
  PERFORM set_config('limoff.ea_acl', (SELECT coalesce(p.proacl::text, '') FROM pg_proc p WHERE p.oid = v_ea), true);
  PERFORM set_config('limoff.rf_acl', (SELECT coalesce(p.proacl::text, '') FROM pg_proc p WHERE p.oid = v_rf), true);
  PERFORM set_config('limoff.sm_acl', (SELECT coalesce(p.proacl::text, '') FROM pg_proc p WHERE p.oid = v_sm), true);
  PERFORM set_config('limoff.wd_acl', (SELECT coalesce(p.proacl::text, '') FROM pg_proc p WHERE p.oid = v_wd), true);
END $pre$;

-- the four bodies go back first (nothing reads the column after this), then the new functions and the column go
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

CREATE OR REPLACE FUNCTION public.submit_event(p_id uuid)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE
  v_uid uuid := private.organiser_gate();
  s public.event_submissions%ROWTYPE;
  v_place uuid;
  v_name text;
  v_prob jsonb;
  v_item jsonb;
  v_unfixed text[] := '{}';
  v_oids uuid[] := '{}';
  v_etags text[] := '{}';
  v_oid uuid;
  v_etag text;
  v_pname text; v_plat numeric; v_plng numeric;
  v_path text;
  v_used int; v_lim int; v_brake int; v_today_n int;
  v_first boolean;
BEGIN
  SELECT * INTO s FROM public.event_submissions WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR NOT private.row_accessible(v_uid, s.owner_place_id, s.author_id) THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF s.state = 'pending' THEN RETURN jsonb_build_object('ok', true, 'state', 'pending', 'already', true); END IF;
  IF s.state NOT IN ('draft', 'needs_fix') THEN RAISE EXCEPTION 'NOT_EDITABLE'; END IF;
  -- lock order: the submission (above), the account, the place
  PERFORM 1 FROM public.profiles p WHERE p.id = v_uid FOR UPDATE;
  v_place := s.owner_place_id;
  IF s.kind = 'new' AND v_place IS NULL AND s.place_id IS NOT NULL AND private.is_place_member(v_uid, s.place_id) THEN v_place := s.place_id; END IF;
  IF v_place IS NOT NULL THEN PERFORM 1 FROM public.places pl WHERE pl.id = v_place FOR UPDATE; END IF;

  -- a Keşfet venue is its place's own name and point as of this send (the admin publishes exactly this copy); copied BEFORE the checks so the
  -- word filter reads the real name. A place that is not active and visible is left alone: the venue check below names it.
  IF s.place_id IS NOT NULL THEN
    SELECT left(pl.name, 120), pl.latitude::numeric, pl.longitude::numeric INTO v_pname, v_plat, v_plng
      FROM public.places pl WHERE pl.id = s.place_id AND pl.status = 'active' AND pl.hidden_at IS NULL;
    IF FOUND THEN s.venue_name := v_pname; s.latitude := v_plat; s.longitude := v_plng; END IF;
  END IF;

  v_name := private.submission_organiser_name(s, v_uid, v_place);
  v_prob := private.submission_problems(s, v_uid, v_place, true);
  IF v_prob IS NOT NULL THEN RETURN v_prob; END IF;

  -- photos: well formed, each private file exists, and its storage id AND eTag are recorded (approve needs the SAME file at the public path)
  PERFORM private.validate_submission_photos(s);
  FOREACH v_path IN ARRAY s.photos LOOP
    IF private.photo_is_kept(v_path) THEN CONTINUE; END IF;
    SELECT o.id, o.metadata ->> 'eTag' INTO v_oid, v_etag FROM storage.objects o WHERE o.bucket_id = 'event-submissions' AND o.name = v_path;
    IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'code', 'PHOTO_MISSING'); END IF;
    -- a multipart eTag ('-') would not survive the admin's move: refuse it now rather than at approve
    IF v_etag IS NULL OR v_etag = '' OR position('-' IN v_etag) > 0 THEN RETURN jsonb_build_object('ok', false, 'code', 'PHOTO_UNREADABLE'); END IF;
    v_oids := v_oids || v_oid;
    v_etags := v_etags || v_etag;
  END LOOP;

  -- a fix request: every item must be fixed (a changed value; "other" by its tick). Change-back = not fixed.
  IF jsonb_array_length(s.fix_items) > 0 THEN
    FOR v_item IN SELECT x FROM jsonb_array_elements(s.fix_items) x LOOP
      IF v_item ->> 'field' = 'other' THEN
        IF NOT s.fixed_other THEN v_unfixed := v_unfixed || 'other'::text; END IF;
      ELSIF private.event_field_hash(s, v_item ->> 'field') IS NOT DISTINCT FROM (v_item ->> 'before_hash') THEN
        v_unfixed := v_unfixed || (v_item ->> 'field');
      END IF;
    END LOOP;
    IF cardinality(v_unfixed) > 0 THEN
      RETURN jsonb_build_object('ok', false, 'code', 'FIX_INCOMPLETE', 'unfixed', to_jsonb(v_unfixed));
    END IF;
  END IF;

  v_first := s.kind = 'new' AND s.first_submitted_at IS NULL;
  IF v_first THEN
    SELECT st.daily_brake INTO v_brake FROM public.event_admin_settings st WHERE st.id;
    SELECT count(*)::int INTO v_today_n FROM public.event_submissions e
     WHERE e.kind = 'new' AND e.first_submitted_by = v_uid AND e.first_submitted_at IS NOT NULL
       AND (e.first_submitted_at AT TIME ZONE 'Asia/Famagusta')::date = (now() AT TIME ZONE 'Asia/Famagusta')::date;
    IF v_today_n >= v_brake THEN RETURN jsonb_build_object('ok', false, 'code', 'DAILY_BRAKE'); END IF;
    SELECT a.used, a.lim INTO v_used, v_lim FROM private.event_allowance(v_uid, v_place) a;
    IF v_lim IS NOT NULL AND v_used >= v_lim THEN
      RETURN jsonb_build_object('ok', false, 'code', 'LIMIT_REACHED', 'used', v_used, 'limit', v_lim);
    END IF;
  END IF;

  UPDATE public.event_submissions u
     SET state = 'pending', submitted_at = now(), last_touched_at = now(), warned_at = NULL,
         owner_place_id = CASE WHEN v_first THEN v_place ELSE u.owner_place_id END,
         first_submitted_at = CASE WHEN v_first THEN now() ELSE u.first_submitted_at END,
         first_submitted_by = CASE WHEN v_first THEN v_uid ELSE u.first_submitted_by END,
         organizer_name = v_name, private_object_ids = v_oids, private_object_etags = v_etags,
         venue_name = s.venue_name, latitude = s.latitude, longitude = s.longitude,
         prev_fix_items = CASE WHEN jsonb_array_length(u.fix_items) > 0 THEN u.fix_items ELSE u.prev_fix_items END,
         fix_items = '[]'::jsonb, fixed_other = false, urgent_alerted_at = NULL, summarised_at = NULL
   WHERE u.id = s.id;
  IF v_first THEN
    SELECT a.used, a.lim INTO v_used, v_lim FROM private.event_allowance(v_uid, v_place) a;
  END IF;
  RETURN jsonb_build_object('ok', true, 'state', 'pending', 'used', v_used, 'limit', v_lim);
END
$f$;

CREATE OR REPLACE FUNCTION public.withdraw_event_submission(p_id uuid)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE v_uid uuid := private.organiser_gate(true); s public.event_submissions%ROWTYPE;
BEGIN
  SELECT * INTO s FROM public.event_submissions WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR NOT private.row_accessible(v_uid, s.owner_place_id, s.author_id) THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF s.state IS DISTINCT FROM 'pending' THEN RAISE EXCEPTION 'NOT_EDITABLE'; END IF;
  UPDATE public.event_submissions SET state = 'draft', last_touched_at = now(), warned_at = NULL, urgent_alerted_at = NULL WHERE id = s.id;
END
$f$;

DROP FUNCTION public.set_event_limits_off(boolean);
DROP FUNCTION public.my_event_allowance();
ALTER TABLE public.event_admin_settings DROP COLUMN limits_off;
COMMENT ON TABLE public.event_admin_settings IS
  'One row. write_mode off|testers|all (starts testers), nightlife_gate off|testers|on (starts off), daily brake, default monthly allowance, summary times (Famagusta HH:MM). RLS on, no policy, no client grant: read and written only by the admin RPCs. 20261290.';
COMMENT ON COLUMN public.event_admin_settings.default_monthly IS NULL;
COMMENT ON COLUMN public.place_event_terms.monthly_limit IS NULL;

-- verification:begin
DO $chk$
DECLARE
  v_ea oid := to_regprocedure('private.event_allowance(uuid,uuid)');
  v_rf oid := to_regprocedure('public.request_event_fix(uuid,jsonb,integer)');
  v_sm oid := to_regprocedure('public.submit_event(uuid)');
  v_wd oid := to_regprocedure('public.withdraw_event_submission(uuid)');
  r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES (v_ea, 'private.event_allowance', 'ea', '40f9e074926242bb45205dec1b770480', 's', 'search_path=""'), (v_rf, 'public.request_event_fix', 'rf', '591116f37f17a1bd6d7731a05ae99ca3', 'v', 'search_path=public, pg_temp'),
                                 (v_sm, 'public.submit_event', 'sm', '3e5ae797fe2da44dcdcbe16e3a46c84e', 'v', 'search_path=public, pg_temp'), (v_wd, 'public.withdraw_event_submission', 'wd', 'd378ac1510a557e6f1420b10687f6936', 'v', 'search_path=public, pg_temp'))
                  AS x(o, nm, k, md, vol, cfg) LOOP
    IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = r.o) IS DISTINCT FROM r.md THEN
      RAISE EXCEPTION 'UNDO_LIMITS: the restored % does not hash to 20261290''s (md5 %).', r.nm, (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = r.o);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = r.o AND p.prosecdef AND p.provolatile = r.vol::"char" AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql') AND pg_get_userbyid(p.proowner) = 'postgres'
                      AND array_to_string(p.proconfig, ',') = r.cfg) THEN
      RAISE EXCEPTION 'UNDO_LIMITS: an attribute of % changed.', r.nm;
    END IF;
    IF (SELECT coalesce(p.proacl::text, '') FROM pg_proc p WHERE p.oid = r.o) IS DISTINCT FROM current_setting('limoff.' || r.k || '_acl') THEN
      RAISE EXCEPTION 'UNDO_LIMITS: the ACL of % changed.', r.nm;
    END IF;
  END LOOP;
  IF to_regprocedure('public.set_event_limits_off(boolean)') IS NOT NULL OR to_regprocedure('public.my_event_allowance()') IS NOT NULL THEN
    RAISE EXCEPTION 'UNDO_LIMITS: a new function is still there.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = 'public.event_admin_settings'::regclass AND a.attname = 'limits_off' AND NOT a.attisdropped) THEN
    RAISE EXCEPTION 'UNDO_LIMITS: limits_off is still there.';
  END IF;
  IF md5(obj_description('public.event_admin_settings'::regclass, 'pg_class')) IS DISTINCT FROM 'f61190c252c2cb241f168503074c07e4' THEN
    RAISE EXCEPTION 'UNDO_LIMITS: the table comment is not 20261290''s.';
  END IF;
  IF col_description('public.event_admin_settings'::regclass, (SELECT attnum FROM pg_attribute WHERE attrelid = 'public.event_admin_settings'::regclass AND attname = 'default_monthly')) IS NOT NULL
     OR col_description('public.place_event_terms'::regclass, (SELECT attnum FROM pg_attribute WHERE attrelid = 'public.place_event_terms'::regclass AND attname = 'monthly_limit')) IS NOT NULL THEN
    RAISE EXCEPTION 'UNDO_LIMITS: a column comment is still there.';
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
VALUES ('20261309_undo_events_organiser_limits.sql', 'd6ae1ee5849181ac6c2ea9062879b9a7034e7e41daedfce1954b52caf924113b')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

NOTIFY pgrst, 'reload schema';
