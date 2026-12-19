-- ═══════════════════════════════════════════════════════════════════════════
-- 20261308 — Events organiser: a "monthly limits off" switch, a read of one's own allowance, a Turkish + English note on an "other" fix item
-- ═══════════════════════════════════════════════════════════════════════════
--
-- THREE PIECES, ONE FILE. Nothing else in the organiser changes.
--
-- 1. THE SWITCH "ALL MONTHLY LIMITS OFF".
--    event_admin_settings gets limits_off boolean NOT NULL DEFAULT false (the single settings row). While it is true, private.event_allowance returns
--    lim = NULL ("no limit") for every caller: a place with a stored monthly number, a place on the default, and an account with no place. "used" is still
--    counted. Nothing else reads the column. The callers then follow on their own: submit_event refuses with LIMIT_REACHED only when the limit is not NULL (and
--    answers 'limit' = null while the switch is on); my_places answers left = null and limit = null. set_place_terms and admin_event_settings use
--    only .used, so the admin screen keeps showing the stored per-place numbers. Per-place monthly_limit values and default_monthly are never touched
--    by the switch, so switching it off puts back exactly the numbers that were stored. The DAILY BRAKE is not touched and still applies.
--    Body change: private.event_allowance is 20261290's body plus ONE statement at its end (proved below by string replacement; md5 constants).
--    New admin RPC public.set_event_limits_off(p_on boolean) RETURNS jsonb: private.admin_gate() (admins only, guests refused), NULL raises BAD_FIELDS, one
--    UPDATE of the one settings row (+ updated_at), one event_review_log row (action 'limits_off', actor = the admin, detail {on, was}); returns {"limits_off": <new>}.
--    set_event_admin_settings is NOT changed (a new argument would create an overload next to the 5-argument one): this file asserts, before and after, that exactly
--    ONE function of that name exists, with the arguments (text, text, integer, integer, text[]). admin_event_settings() already returns to_jsonb(row) minus id, so
--    settings.limits_off appears there with no body change.
--
-- 2. public.my_event_allowance() RETURNS jsonb. The signed-in account's own allowance with no place: {"left": n|null, "limit": n|null, "used": n}, the
--    same formula as my_places (left = greatest(limit - used, 0), null when there is no limit), read from private.event_allowance(auth.uid(), NULL), i.e. the
--    account's own sends that belong to no place. No uid argument (auth.uid() only). A guest or no session: RAISE EXCEPTION 'AUTH_REQUIRED' (a single object has no
--    empty answer). No switch, age or ban check (my_places has none). SECURITY DEFINER, STABLE, search_path public + pg_temp.
--    EXECUTE: authenticated only (no PUBLIC, no anon), the same REVOKE / GRANT as 20261290's other signed-in RPCs.
--
-- 3. public.request_event_fix(p_id uuid, p_items jsonb, p_version integer): SAME signature (CREATE OR REPLACE, no overload). THE CONTRACT, exactly:
--    p_items = a JSON array of 1 to 8 objects. Per item, unchanged from 20261290: field (one of the 14 field names), reason_key (^[a-z_]{2,40}$), note
--    (optional, at most 300 characters, any field, stored as given, null when empty). NEW per item: note_tr and note_en, each OPTIONAL; when a key is present its value
--    must be a JSON string (a number, boolean, object, array or JSON null is refused) of at most 300 characters. When field = 'other' BOTH note_tr and note_en are REQUIRED
--    and must not be empty after btrim. Any breach raises BAD_ITEMS. Stored in fix_items per item as 'note_tr' / 'note_en' (nullif '' like note; null when absent).
--    'note' is NOT synthesised from note_tr / note_en. The review log detail gets 'note_tr' and 'note_en' of the first 'other' item (null when there is none)
--    next to the existing keys fields / reasons / note. submit_event reads only field and before_hash of a stored item, my_event_submissions passes fix_items through:
--    the extra keys change nothing there. Every other byte of the body is 20261290's (proved below).
--
-- WHO CAN DO WHAT AFTER THIS FILE:
--   switch the limits off / on, and read the switch: admins only (set_event_limits_off; the switch value is read in admin_event_settings().settings). A customer, a guest, no session: refused.
--   read one's own account allowance: any signed-in non-guest account (my_event_allowance), only its own. A guest: AUTH_REQUIRED. anon: no EXECUTE.
--   send past the old limit while the switch is on: whoever may send at all (the server switch, age and ban rules are unchanged); the daily brake still refuses.
--   the new fix-note fields: admins only (request_event_fix is an admin RPC, unchanged gate).
--   Table privileges are unchanged: event_admin_settings stays RLS on, no policy, no client grant; the new column is reachable only through the admin RPCs above.
--
-- THE FILE REFUSES (nothing applied, each with its own plain message):
--   • 20261290 or 20261303 is not in the ledger, or a function / table it needs is missing;
--   • the LIVE body of private.event_allowance or public.request_event_fix is neither 20261290's exactly (md5 of prosrc below) nor this file's own (a re-run is accepted);
--   • their attributes or privileges are not the ones 20261290 installed;
--   • limits_off exists but is not boolean NOT NULL DEFAULT false, or set_event_admin_settings is not exactly one function with the 5 arguments above.
-- WHY md5(prosrc) AND NOT md5(pg_get_functiondef): prosrc is the stored body byte for byte, the same on every major version; pg_get_functiondef is rendered by the
--   server version. Attributes, owner, language, ACL are asserted field by field instead. The hashes are not typed by hand:
--   scripts/test-events-organiser-limits-sql.mjs applies 20261290 (and then this file) and compares md5(prosrc) with the constants here.
--
-- THE SELF-TEST (rolled back by a sentinel, SQLSTATE AD001; fabricated accounts only; nothing printed is an id or a total): the allowance with the switch off
--   (default number), a customer / guest / anon refused on the switch RPC, an admin switching it on (allowance limit null, log row written by the admin) and off
--   (the number back), my_event_allowance for a customer (numbers), guest (AUTH_REQUIRED) and anon (no EXECUTE). After it the file asserts limits_off and default_monthly
--   are exactly what they were before the block.
-- ORDER OF UNDOS: 20261309_undo_events_organiser_limits.sql (held on purpose, applied only on Berke's go) takes this file out. If 20261291 (the undo of 20261290) is applied
--   while this file is live, it drops private.event_allowance, public.request_event_fix and the settings table but NOT public.set_event_limits_off or
--   public.my_event_allowance (it does not know them): both stay behind as orphans (calling either then fails with a missing-relation / missing-function error) and the ledger row of this file is stale,
--   and 20261309 then refuses (its bodies are gone). So: apply 20261309 FIRST, then 20261291.
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ─── 0. Pre-flight ─────────────────────────────────────────────────────────────────────────────────────
DO $pre$
DECLARE
  v_ea oid := to_regprocedure('private.event_allowance(uuid,uuid)');
  v_rf oid := to_regprocedure('public.request_event_fix(uuid,jsonb,integer)');
  v_md5 text; v_def text; v_com text;
  v_ea_old constant text := '40f9e074926242bb45205dec1b770480';  -- md5(prosrc) of private.event_allowance as 20261290 installs it
  v_ea_new constant text := '0178f054d9b70e5894d3721b8bdb5fd7';  -- ... as this file installs it
  v_rf_old constant text := '591116f37f17a1bd6d7731a05ae99ca3';  -- md5(prosrc) of public.request_event_fix as 20261290 installs it
  v_rf_new constant text := 'cdda1a99b546765cfafa4959bb45a8a2';  -- ... as this file installs it
  v_sl_new constant text := 'c233f45f08d641af59431fd91947fef0';  -- md5(prosrc) of public.set_event_limits_off as this file installs it
  v_ma_new constant text := 'ae0c3b9c937d5153ed7e746133318ea9';  -- md5(prosrc) of public.my_event_allowance as this file installs it
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261290_events_organiser.sql')
     OR NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261303_events_organiser_agegap.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261290_events_organiser.sql and 20261303_events_organiser_agegap.sql must both be recorded in the ledger. Nothing applied.';
  END IF;
  IF v_ea IS NULL OR v_rf IS NULL OR to_regclass('public.event_admin_settings') IS NULL OR to_regclass('public.event_review_log') IS NULL
     OR to_regclass('public.place_event_terms') IS NULL OR to_regprocedure('private.admin_gate()') IS NULL OR to_regprocedure('private.log_event_review(uuid,uuid,uuid,text,jsonb)') IS NULL
     OR to_regprocedure('public.is_anonymous_session()') IS NULL OR to_regprocedure('public.my_places()') IS NULL OR to_regprocedure('public.submit_event(uuid)') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: private.event_allowance, public.request_event_fix or something the self-test needs is missing. Nothing applied.';
  END IF;
  SELECT md5(p.prosrc) INTO v_md5 FROM pg_proc p WHERE p.oid = v_ea;
  IF v_md5 IS DISTINCT FROM v_ea_old AND v_md5 IS DISTINCT FROM v_ea_new THEN
    RAISE EXCEPTION 'REFUSING: the live body of private.event_allowance is not the one 20261290 installed (changed since). Re-derive from the live definition. Nothing applied.';
  END IF;
  SELECT md5(p.prosrc) INTO v_md5 FROM pg_proc p WHERE p.oid = v_rf;
  IF v_md5 IS DISTINCT FROM v_rf_old AND v_md5 IS DISTINCT FROM v_rf_new THEN
    RAISE EXCEPTION 'REFUSING: the live body of public.request_event_fix is not the one 20261290 installed (changed since). Re-derive from the live definition. Nothing applied.';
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
    RAISE EXCEPTION 'REFUSING: public.request_event_fix EXECUTE is not authenticated-only (PUBLIC or anon holds it, or authenticated lost it). Nothing applied.';
  END IF;
  IF (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'set_event_admin_settings') IS DISTINCT FROM 1
     OR to_regprocedure('public.set_event_admin_settings(text,text,integer,integer,text[])') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: set_event_admin_settings is not exactly one function with the arguments (text, text, integer, integer, text[]). Nothing applied.';
  END IF;
  SELECT format_type(a.atttypid, a.atttypmod) || '|' || a.attnotnull::text || '|' || coalesce(pg_get_expr(d.adbin, d.adrelid), '<none>') INTO v_def
    FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
   WHERE a.attrelid = 'public.event_admin_settings'::regclass AND a.attname = 'limits_off' AND NOT a.attisdropped;
  IF v_def IS NOT NULL AND v_def IS DISTINCT FROM 'boolean|true|false' THEN
    RAISE EXCEPTION 'REFUSING: event_admin_settings.limits_off exists but is not boolean NOT NULL DEFAULT false. Nothing applied.';
  END IF;
  IF to_regprocedure('public.set_event_limits_off(boolean)') IS NOT NULL OR to_regprocedure('public.my_event_allowance()') IS NOT NULL THEN
    IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = v_rf) IS DISTINCT FROM v_rf_new OR (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = v_ea) IS DISTINCT FROM v_ea_new THEN
      RAISE EXCEPTION 'REFUSING: one of the two new functions already exists while the replaced bodies are 20261290''s. Nothing applied.';
    END IF;
    IF (to_regprocedure('public.set_event_limits_off(boolean)') IS NOT NULL AND (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = to_regprocedure('public.set_event_limits_off(boolean)')) IS DISTINCT FROM v_sl_new)
       OR (to_regprocedure('public.my_event_allowance()') IS NOT NULL AND (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = to_regprocedure('public.my_event_allowance()')) IS DISTINCT FROM v_ma_new) THEN
      RAISE EXCEPTION 'REFUSING: set_event_limits_off or my_event_allowance already exists with a body that is not this file''s. Nothing applied.';
    END IF;
  END IF;
  v_com := obj_description('public.event_admin_settings'::regclass, 'pg_class');
  IF v_com IS DISTINCT FROM 'One row. write_mode off|testers|all (starts testers), nightlife_gate off|testers|on (starts off), daily brake, default monthly allowance, summary times (Famagusta HH:MM). RLS on, no policy, no client grant: read and written only by the admin RPCs. 20261290.' AND v_com IS DISTINCT FROM 'One row. write_mode off|testers|all (starts testers), nightlife_gate off|testers|on (starts off), daily brake, default monthly allowance, summary times (Famagusta HH:MM). RLS on, no policy, no client grant: read and written only by the admin RPCs. 20261290. limits_off true = every monthly limit off (used is still counted, the stored numbers are kept). 20261308.' THEN
    RAISE EXCEPTION 'REFUSING: the comment of event_admin_settings is neither 20261290''s nor this file''s. Nothing applied.';
  END IF;
  PERFORM set_config('limoff.ea_src', (SELECT p.prosrc FROM pg_proc p WHERE p.oid = v_ea), true);
  PERFORM set_config('limoff.rf_src', (SELECT p.prosrc FROM pg_proc p WHERE p.oid = v_rf), true);
  PERFORM set_config('limoff.ea_acl', (SELECT coalesce(p.proacl::text, '') FROM pg_proc p WHERE p.oid = v_ea), true);
  PERFORM set_config('limoff.rf_acl', (SELECT coalesce(p.proacl::text, '') FROM pg_proc p WHERE p.oid = v_rf), true);
END $pre$;

-- ─── 1. The column (default false = nothing changes until an admin switches it) ─────────────────────────
ALTER TABLE public.event_admin_settings ADD COLUMN IF NOT EXISTS limits_off boolean NOT NULL DEFAULT false;
COMMENT ON TABLE public.event_admin_settings IS
  'One row. write_mode off|testers|all (starts testers), nightlife_gate off|testers|on (starts off), daily brake, default monthly allowance, summary times (Famagusta HH:MM). RLS on, no policy, no client grant: read and written only by the admin RPCs. 20261290. limits_off true = every monthly limit off (used is still counted, the stored numbers are kept). 20261308.';

-- ─── 2. private.event_allowance: 20261290's body plus ONE statement at the end ───────────────────────────
-- Monthly allowance (3.4): used and limit for a place (members) or for an account (no place). limit NULL = no limit. limits_off true = no limit for everyone.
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
  -- every monthly limit off while the switch is on: the number is dropped, used is still counted
  IF coalesce((SELECT s.limits_off FROM public.event_admin_settings s WHERE s.id), false) THEN lim := NULL; END IF;
END
$f$;

-- ─── 3. public.request_event_fix: 20261290's body plus the note_tr / note_en checks, storage and log keys ─
-- request a fix: one or several items {field, reason_key, note, note_tr, note_en}; each stores a hash of the current value so a change-back is not a fix.
-- p_version: the version the admin looked at; a changed submission is refused. 'other' needs note_tr AND note_en (see the header of 20261308).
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
    -- note_tr / note_en: optional JSON strings of at most 300 characters; for field 'other' both are required and not blank
    IF (v_item ? 'note_tr' AND jsonb_typeof(v_item -> 'note_tr') IS DISTINCT FROM 'string')
       OR (v_item ? 'note_en' AND jsonb_typeof(v_item -> 'note_en') IS DISTINCT FROM 'string')
       OR char_length(coalesce(v_item ->> 'note_tr', '')) > 300 OR char_length(coalesce(v_item ->> 'note_en', '')) > 300
       OR (v_field = 'other' AND (nullif(btrim(coalesce(v_item ->> 'note_tr', ''), E' \t\r\n'), '') IS NULL OR nullif(btrim(coalesce(v_item ->> 'note_en', ''), E' \t\r\n'), '') IS NULL)) THEN
      RAISE EXCEPTION 'BAD_ITEMS';
    END IF;
    v_out := v_out || jsonb_build_array(jsonb_build_object('field', v_field, 'reason_key', v_item ->> 'reason_key', 'note', nullif(v_item ->> 'note', ''),
                                                           'note_tr', nullif(v_item ->> 'note_tr', ''), 'note_en', nullif(v_item ->> 'note_en', ''),
                                                           'before_hash', private.event_field_hash(s, v_field)));
  END LOOP;
  UPDATE public.event_submissions SET state = 'needs_fix', fix_items = v_out, fixed_other = false, reviewed_at = now(), last_touched_at = now(),
         warned_at = NULL, urgent_alerted_at = NULL WHERE id = s.id;
  PERFORM private.log_event_review(s.event_id, s.id, v_admin, 'fix',
            jsonb_build_object('fields', (SELECT jsonb_agg(i ->> 'field') FROM jsonb_array_elements(v_out) i),
                               'reasons', (SELECT jsonb_agg(i ->> 'reason_key') FROM jsonb_array_elements(v_out) i),
                               'note', (SELECT i ->> 'note' FROM jsonb_array_elements(v_out) i WHERE i ->> 'note' IS NOT NULL LIMIT 1),
                               'note_tr', (SELECT i ->> 'note_tr' FROM jsonb_array_elements(v_out) i WHERE i ->> 'field' = 'other' LIMIT 1),
                               'note_en', (SELECT i ->> 'note_en' FROM jsonb_array_elements(v_out) i WHERE i ->> 'field' = 'other' LIMIT 1)));
  RETURN jsonb_build_object('author_id', private.notice_recipient(s.owner_place_id, s.author_id), 'kind', 'fix', 'n', jsonb_array_length(v_out), 'title', s.title);
END
$f$;

-- ─── 4. The two new functions ───────────────────────────────────────────────────────────────────────────
-- Admin: turn every monthly limit off (true) or back on (false). One call, one row, one log entry.
CREATE OR REPLACE FUNCTION public.set_event_limits_off(p_on boolean)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE v_admin uuid := private.admin_gate(); v_was boolean;
BEGIN
  IF p_on IS NULL THEN RAISE EXCEPTION 'BAD_FIELDS'; END IF;
  SELECT st.limits_off INTO v_was FROM public.event_admin_settings st WHERE st.id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  UPDATE public.event_admin_settings SET limits_off = p_on, updated_at = now() WHERE id;
  PERFORM private.log_event_review(NULL, NULL, v_admin, 'limits_off', jsonb_build_object('on', p_on, 'was', v_was));
  RETURN jsonb_build_object('limits_off', p_on);
END
$f$;

-- The caller's own allowance with no place (the account's own sends that belong to no place), same formula as my_places. A guest or no session: AUTH_REQUIRED.
CREATE OR REPLACE FUNCTION public.my_event_allowance()
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE v_uid uuid := auth.uid(); v_used integer; v_lim integer;
BEGIN
  IF v_uid IS NULL OR public.is_anonymous_session() THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  SELECT a.used, a.lim INTO v_used, v_lim FROM private.event_allowance(v_uid, NULL) a;
  RETURN jsonb_build_object('left', CASE WHEN v_lim IS NULL THEN NULL ELSE greatest(v_lim - v_used, 0) END, 'limit', v_lim, 'used', v_used);
END
$f$;

REVOKE ALL ON FUNCTION public.set_event_limits_off(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_event_limits_off(boolean) TO authenticated;
REVOKE ALL ON FUNCTION public.my_event_allowance() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_event_allowance() TO authenticated;

-- ─── 5. Proof: each body is 20261290's plus the intended edits only; attributes and ACLs unchanged ───────
DO $chk$
DECLARE
  v_ea oid := to_regprocedure('private.event_allowance(uuid,uuid)');
  v_rf oid := to_regprocedure('public.request_event_fix(uuid,jsonb,integer)');
  v_ea_before text := current_setting('limoff.ea_src'); v_rf_before text := current_setting('limoff.rf_src');
  v_ea_from constant text := $a$< v_m0 + interval '1 month';
  END IF;
END
$a$;
  v_ea_to   constant text := $a$< v_m0 + interval '1 month';
  END IF;
  -- every monthly limit off while the switch is on: the number is dropped, used is still counted
  IF coalesce((SELECT s.limits_off FROM public.event_admin_settings s WHERE s.id), false) THEN lim := NULL; END IF;
END
$a$;
  v_rf_from1 constant text := $a$      RAISE EXCEPTION 'BAD_ITEMS';
    END IF;
    v_out := v_out || jsonb_build_array(jsonb_build_object('field', v_field, 'reason_key', v_item ->> 'reason_key', 'note', nullif(v_item ->> 'note', ''),
                                                           'before_hash', private.event_field_hash(s, v_field)));
$a$;
  v_rf_to1   constant text := $a$      RAISE EXCEPTION 'BAD_ITEMS';
    END IF;
    -- note_tr / note_en: optional JSON strings of at most 300 characters; for field 'other' both are required and not blank
    IF (v_item ? 'note_tr' AND jsonb_typeof(v_item -> 'note_tr') IS DISTINCT FROM 'string')
       OR (v_item ? 'note_en' AND jsonb_typeof(v_item -> 'note_en') IS DISTINCT FROM 'string')
       OR char_length(coalesce(v_item ->> 'note_tr', '')) > 300 OR char_length(coalesce(v_item ->> 'note_en', '')) > 300
       OR (v_field = 'other' AND (nullif(btrim(coalesce(v_item ->> 'note_tr', ''), E' \t\r\n'), '') IS NULL OR nullif(btrim(coalesce(v_item ->> 'note_en', ''), E' \t\r\n'), '') IS NULL)) THEN
      RAISE EXCEPTION 'BAD_ITEMS';
    END IF;
    v_out := v_out || jsonb_build_array(jsonb_build_object('field', v_field, 'reason_key', v_item ->> 'reason_key', 'note', nullif(v_item ->> 'note', ''),
                                                           'note_tr', nullif(v_item ->> 'note_tr', ''), 'note_en', nullif(v_item ->> 'note_en', ''),
                                                           'before_hash', private.event_field_hash(s, v_field)));
$a$;
  v_rf_from2 constant text := $a$'note', (SELECT i ->> 'note' FROM jsonb_array_elements(v_out) i WHERE i ->> 'note' IS NOT NULL LIMIT 1)));
$a$;
  v_rf_to2   constant text := $a$'note', (SELECT i ->> 'note' FROM jsonb_array_elements(v_out) i WHERE i ->> 'note' IS NOT NULL LIMIT 1),
                               'note_tr', (SELECT i ->> 'note_tr' FROM jsonb_array_elements(v_out) i WHERE i ->> 'field' = 'other' LIMIT 1),
                               'note_en', (SELECT i ->> 'note_en' FROM jsonb_array_elements(v_out) i WHERE i ->> 'field' = 'other' LIMIT 1)));
$a$;
  v_ea_want text; v_rf_want text; v_src text; r record;
BEGIN
  -- the previous body (20261290's, or this file's own on a re-run) carries each edit anchor exactly once or not at all, and the result is the previous body with the edits
  IF md5(v_ea_before) = '40f9e074926242bb45205dec1b770480' THEN
    IF (length(v_ea_before) - length(replace(v_ea_before, v_ea_from, ''))) <> length(v_ea_from) THEN RAISE EXCEPTION 'LIMITS_OFF: the event_allowance anchor is not there exactly once.'; END IF;
    v_ea_want := replace(v_ea_before, v_ea_from, v_ea_to);
  ELSE v_ea_want := v_ea_before; END IF;
  IF md5(v_rf_before) = '591116f37f17a1bd6d7731a05ae99ca3' THEN
    IF (length(v_rf_before) - length(replace(v_rf_before, v_rf_from1, ''))) <> length(v_rf_from1)
       OR (length(v_rf_before) - length(replace(v_rf_before, v_rf_from2, ''))) <> length(v_rf_from2) THEN RAISE EXCEPTION 'LIMITS_OFF: a request_event_fix anchor is not there exactly once.'; END IF;
    v_rf_want := replace(replace(v_rf_before, v_rf_from1, v_rf_to1), v_rf_from2, v_rf_to2);
  ELSE v_rf_want := v_rf_before; END IF;
  SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = v_ea;
  IF v_src IS DISTINCT FROM v_ea_want OR md5(v_src) IS DISTINCT FROM '0178f054d9b70e5894d3721b8bdb5fd7' THEN
    RAISE EXCEPTION 'LIMITS_OFF: the installed private.event_allowance is not the previous body plus the one statement (md5 %).', md5(v_src);
  END IF;
  IF (length(v_src) - length(replace(v_src, 'limits_off', ''))) <> length('limits_off') * 1 THEN RAISE EXCEPTION 'LIMITS_OFF: limits_off is not read exactly once in event_allowance.'; END IF;
  SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = v_rf;
  IF v_src IS DISTINCT FROM v_rf_want OR md5(v_src) IS DISTINCT FROM 'cdda1a99b546765cfafa4959bb45a8a2' THEN
    RAISE EXCEPTION 'LIMITS_OFF: the installed public.request_event_fix is not the previous body plus the note_tr / note_en edits (md5 %).', md5(v_src);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_ea AND p.prosecdef AND p.provolatile = 's' AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql') AND pg_get_userbyid(p.proowner) = 'postgres'
                    AND array_to_string(p.proconfig, ',') = 'search_path=""') THEN RAISE EXCEPTION 'LIMITS_OFF: an attribute of private.event_allowance changed.'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_rf AND p.prosecdef AND p.provolatile = 'v' AND p.prorettype = 'jsonb'::regtype AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql') AND pg_get_userbyid(p.proowner) = 'postgres'
                    AND array_to_string(p.proconfig, ',') = 'search_path=public, pg_temp') THEN RAISE EXCEPTION 'LIMITS_OFF: an attribute of public.request_event_fix changed.'; END IF;
  IF (SELECT coalesce(p.proacl::text, '') FROM pg_proc p WHERE p.oid = v_ea) IS DISTINCT FROM current_setting('limoff.ea_acl')
     OR (SELECT coalesce(p.proacl::text, '') FROM pg_proc p WHERE p.oid = v_rf) IS DISTINCT FROM current_setting('limoff.rf_acl') THEN
    RAISE EXCEPTION 'LIMITS_OFF: the ACL of a replaced function changed.';
  END IF;
  -- the two new functions: DEFINER, search_path, owner postgres, authenticated EXECUTE only (no PUBLIC, no anon)
  FOR r IN SELECT * FROM (VALUES ('public.set_event_limits_off(boolean)', 'v'), ('public.my_event_allowance()', 's')) AS x(sig, vol) LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure(r.sig) AND p.prosecdef AND p.provolatile = r.vol::"char" AND p.prorettype = 'jsonb'::regtype
                      AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql') AND pg_get_userbyid(p.proowner) = 'postgres'
                      AND array_to_string(p.proconfig, ',') = 'search_path=public, pg_temp') THEN
      RAISE EXCEPTION 'LIMITS_OFF: % is not SECURITY DEFINER / the right volatility / jsonb / owned by postgres / search_path public, pg_temp.', r.sig;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_proc p, aclexplode(p.proacl) a WHERE p.oid = to_regprocedure(r.sig) AND a.privilege_type = 'EXECUTE' AND (a.grantee = 0 OR pg_get_userbyid(a.grantee) = 'anon'))
       OR NOT has_function_privilege('authenticated', to_regprocedure(r.sig), 'EXECUTE') OR NOT has_function_privilege('postgres', to_regprocedure(r.sig), 'EXECUTE') THEN
      RAISE EXCEPTION 'LIMITS_OFF: % EXECUTE is not authenticated-only.', r.sig;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'set_event_admin_settings') IS DISTINCT FROM 1
     OR to_regprocedure('public.set_event_admin_settings(text,text,integer,integer,text[])') IS NULL THEN
    RAISE EXCEPTION 'LIMITS_OFF: set_event_admin_settings is not exactly one function with the 5 arguments.';
  END IF;
  IF (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('request_event_fix', 'set_event_limits_off', 'my_event_allowance')) IS DISTINCT FROM 3 THEN
    RAISE EXCEPTION 'LIMITS_OFF: an overload appeared (request_event_fix, set_event_limits_off and my_event_allowance must be one function each).';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_attribute a JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
                  WHERE a.attrelid = 'public.event_admin_settings'::regclass AND a.attname = 'limits_off' AND a.atttypid = 'boolean'::regtype AND a.attnotnull AND NOT a.attisdropped
                    AND pg_get_expr(d.adbin, d.adrelid) = 'false') THEN
    RAISE EXCEPTION 'LIMITS_OFF: limits_off is not boolean NOT NULL DEFAULT false.';
  END IF;
  RAISE NOTICE 'LIMITS_OFF: both bodies = previous body + the intended edits only; attributes and ACLs unchanged; the two new functions authenticated-only';
END $chk$;

-- ─── 6. Self-test (rolled back) ───────────────────────────────────────────────────────────────────────
-- verification:begin
DO $selftest$
DECLARE
  uAdm uuid := gen_random_uuid(); uCus uuid := gen_random_uuid();
  v_off0 boolean; v_def0 integer; v_rolled boolean := false; v_err text; v_val text; r record;
  cl_adm text := json_build_object('sub', uAdm, 'role', 'authenticated')::text;
  cl_cus text := json_build_object('sub', uCus, 'role', 'authenticated')::text;
  cl_gst text := json_build_object('sub', uCus, 'role', 'authenticated', 'is_anonymous', true)::text;
  cl_gadm text := json_build_object('sub', uAdm, 'role', 'authenticated', 'is_anonymous', true)::text;
BEGIN
  SELECT limits_off, default_monthly INTO v_off0, v_def0 FROM public.event_admin_settings WHERE id;
  BEGIN
    PERFORM set_config('request.jwt.claims', '', true);
    EXECUTE 'SET LOCAL ROLE postgres';
    UPDATE public.event_admin_settings SET limits_off = false, default_monthly = 3 WHERE id;
    INSERT INTO auth.users (id, email, is_anonymous) VALUES (uAdm, 'selftest-limits-' || uAdm::text || '@example.invalid', false), (uCus, 'selftest-limits-' || uCus::text || '@example.invalid', false);
    INSERT INTO public.profiles (id, role) VALUES (uAdm, 'customer'), (uCus, 'customer') ON CONFLICT (id) DO NOTHING;
    UPDATE public.profiles SET role = 'admin' WHERE id = uAdm;
    IF (SELECT count(*) FROM public.profiles WHERE id IN (uAdm, uCus)) <> 2 OR (SELECT count(*) FROM public.profiles WHERE id = uAdm AND role = 'admin') <> 1 THEN
      RAISE EXCEPTION 'LIMITS_SELFTEST: the fabricated accounts did not land';
    END IF;
    FOR r IN
      SELECT * FROM (VALUES
        (1,  'allowance with the switch off: the default number'::text,          ''::text,   'postgres'::text,      'SELECT coalesce(a.lim::text, ''null'') FROM private.event_allowance(NULL, NULL) a'::text, NULL::text, '3'::text),
        (2,  'a customer cannot switch the limits off',                          cl_cus,     'authenticated',       'SELECT public.set_event_limits_off(true)::text', 'ADMIN_ONLY', NULL),
        (3,  'a guest claim on the admin id cannot',                             cl_gadm,    'authenticated',       'SELECT public.set_event_limits_off(true)::text', 'ADMIN_ONLY', NULL),
        (4,  'anon cannot (no EXECUTE)',                                         '',         'anon',                'SELECT public.set_event_limits_off(true)::text', 'permission denied', NULL),
        (5,  'the admin with NULL is refused',                                   cl_adm,     'authenticated',       'SELECT public.set_event_limits_off(NULL)::text', 'BAD_FIELDS', NULL),
        (6,  'none of the refusals changed anything: the number is still 3',     ''::text,   'postgres',            'SELECT coalesce(a.lim::text, ''null'') FROM private.event_allowance(NULL, NULL) a', NULL, '3'),
        (7,  'a customer reads own allowance: left / limit / used',              cl_cus,     'authenticated',       'SELECT concat_ws(''/'', coalesce(j ->> ''left'', ''null''), coalesce(j ->> ''limit'', ''null''), j ->> ''used'') FROM (SELECT public.my_event_allowance() j) x', NULL, '3/3/0'),
        (8,  'a guest claim cannot read it',                                     cl_gst,     'authenticated',       'SELECT public.my_event_allowance()::text', 'AUTH_REQUIRED', NULL),
        (9,  'anon cannot read it (no EXECUTE)',                                 '',         'anon',                'SELECT public.my_event_allowance()::text', 'permission denied', NULL),
        (10, 'the admin switches the limits off',                                cl_adm,     'authenticated',       'SELECT public.set_event_limits_off(true) ->> ''limits_off''', NULL, 'true'),
        (11, 'allowance with the switch on: no limit',                           ''::text,   'postgres',            'SELECT coalesce(a.lim::text, ''null'') FROM private.event_allowance(NULL, NULL) a', NULL, 'null'),
        (12, 'the customer now reads left / limit null, used 0',                 cl_cus,     'authenticated',       'SELECT concat_ws(''/'', coalesce(j ->> ''left'', ''null''), coalesce(j ->> ''limit'', ''null''), j ->> ''used'') FROM (SELECT public.my_event_allowance() j) x', NULL, 'null/null/0'),
        (13, 'the stored default number is untouched while the switch is on',    ''::text,   'postgres',            'SELECT default_monthly::text FROM public.event_admin_settings WHERE id', NULL, '3'),
        (14, 'one log row by the admin: on true, was false',                     ''::text,   'postgres',            format('SELECT count(*)::text FROM public.event_review_log WHERE action = ''limits_off'' AND actor = %L AND detail = ''{"on": true, "was": false}''::jsonb', uAdm), NULL, '1'),
        (15, 'the admin switches them back on',                                  cl_adm,     'authenticated',       'SELECT public.set_event_limits_off(false) ->> ''limits_off''', NULL, 'false'),
        (16, 'the number is back',                                               ''::text,   'postgres',            'SELECT coalesce(a.lim::text, ''null'') FROM private.event_allowance(NULL, NULL) a', NULL, '3')
      ) AS c(n, lbl, claims, rl, stmt, werr, wval)
      ORDER BY n
    LOOP
      PERFORM set_config('request.jwt.claims', r.claims, true);
      EXECUTE format('SET LOCAL ROLE %I', r.rl);
      v_err := NULL; v_val := NULL;
      BEGIN
        EXECUTE r.stmt INTO v_val;
      EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
      END;
      EXECUTE 'SET LOCAL ROLE postgres';
      PERFORM set_config('request.jwt.claims', '', true);
      IF r.werr IS NOT NULL THEN
        IF v_err IS NULL OR position(r.werr IN v_err) = 0 THEN
          RAISE EXCEPTION 'LIMITS_SELFTEST: case % (%) answered %, expected a refusal with %', r.n, r.lbl, coalesce(v_err, 'no error (' || coalesce(v_val, 'null') || ')'), r.werr;
        END IF;
      ELSIF v_err IS NOT NULL OR v_val IS DISTINCT FROM r.wval THEN
        RAISE EXCEPTION 'LIMITS_SELFTEST: case % (%) answered %, expected %', r.n, r.lbl, coalesce(v_err, coalesce(v_val, 'null')), r.wval;
      END IF;
    END LOOP;
    RAISE NOTICE 'LIMITS_SELFTEST: 16 cases passed (switch refused for customer, guest and anon; admin on and off; allowance read for a customer, a guest and anon)';
    RAISE EXCEPTION 'limits selftest sentinel' USING ERRCODE = 'AD001';
  EXCEPTION WHEN SQLSTATE 'AD001' THEN v_rolled := true;
  END;
  IF NOT v_rolled THEN RAISE EXCEPTION 'LIMITS_SELFTEST: the sentinel did not fire'; END IF;
  IF (SELECT limits_off FROM public.event_admin_settings WHERE id) IS DISTINCT FROM v_off0 OR (SELECT default_monthly FROM public.event_admin_settings WHERE id) IS DISTINCT FROM v_def0 THEN
    RAISE EXCEPTION 'LIMITS_SELFTEST: limits_off or default_monthly was not restored after the self-test';
  END IF;
  IF EXISTS (SELECT 1 FROM auth.users WHERE id IN (uAdm, uCus)) OR EXISTS (SELECT 1 FROM public.event_review_log WHERE actor = uAdm) THEN
    RAISE EXCEPTION 'LIMITS_SELFTEST: the self-test did not roll back (a fabricated row remains)';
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
VALUES ('20261308_events_organiser_limits.sql', '90feed1986713704970a5cf1ed8849a661f29ad1d03676728008cb8d22016fc7')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

NOTIFY pgrst, 'reload schema';
