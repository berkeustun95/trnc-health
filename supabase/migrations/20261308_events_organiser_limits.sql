-- ═══════════════════════════════════════════════════════════════════════════
-- 20261308 — Events organiser: an active-events limit, a "limits off" switch, a read of one's own allowance, a Turkish + English note on an "other" fix item
-- ═══════════════════════════════════════════════════════════════════════════
--
-- FOUR PIECES, ONE FILE. Nothing else in the organiser changes.
--
-- 1. THE LIMIT: AT MOST N EVENTS ACTIVE AT THE SAME TIME (replaces the count per calendar month).
--    N = event_admin_settings.default_monthly (default 8) or, for a place with a row, place_event_terms.monthly_limit (NULL = no limit). The column names stay
--    (the admin app reads and writes them; set_place_terms and set_event_admin_settings keep their arguments); both columns get a COMMENT saying "active events at once".
--    ACTIVE =
--      • kind 'new' submissions in state 'pending' or 'needs_fix', plus
--      • organiser events (events.source = 'organizer') with status 'approved' that have not ended, INCLUDING an approved event that reports have hidden (hidden_at set).
--    "ENDED" = exactly what start_event_edit and cancel_my_event use: now() >= public.event_listed_until(e) (20261261: end_date, else 06:00 Asia/Famagusta the day after the local start date).
--    NOT ACTIVE: a draft (never), an ended event, a cancelled event (status 'cancelled', which includes one removed by an admin), a withdrawn submission (back to draft),
--    a submission in state 'removed', a deleted row. Kind 'edit' submissions never count (an edit of a live event takes no second slot). An approved 'new' submission (state
--    'approved') is NOT counted as a submission: it is counted once, through its events row.
--    WHOSE ROW IS WHOSE (read from approve_event_submission, reassign_place_rows, submit_event):
--      • a place counts submissions with owner_place_id = the place, and events with events.owner_place_id = the place (approve copies the submission's owner_place_id);
--      • an account with no place counts submissions with owner_place_id IS NULL AND first_submitted_by = the account, and events with owner_place_id IS NULL AND
--        organizer_id = the account (approve writes organizer_id = notice_recipient(owner_place_id, author_id), which is author_id when there is no place).
--        first_submitted_by is the column the daily brake and the old count already used; for a row without a place it equals author_id (row_accessible lets only the author reach it,
--        reassign_place_rows only touches rows that have an owner_place_id), and it never changes after the first send, so a withdrawn-and-resent row keeps the same owner.
--    private.event_allowance(p_uid, p_place, OUT used, OUT lim): used = that active count; lim as before; limits_off true -> lim NULL. The month window and the "counts once" logic are gone.
--      The body is REWRITTEN (not patched): its md5 is pinned below. It calls public.event_listed_until schema-qualified (the function has an empty search_path); event_listed_until is
--      callable by its owner only, and event_allowance is SECURITY DEFINER owned by postgres, so the call works (the tests apply it with real rows).
--    public.submit_event(p_id): a kind-'new' submission that moves draft -> pending (first send, or a resend after a withdraw) is checked against the limit, for v_place as submit_event
--      computes it (the place it belongs to, else the sender's own account). LIMIT_REACHED answers with used / limit as before. needs_fix -> pending is NOT checked (the row holds its slot).
--      The check runs after the three locks (submission, account, place), so concurrent sends for one place or account queue up. After a successful send used / limit are returned
--      whenever the check ran. The DAILY BRAKE is unchanged (first sends only, first_submitted_at, Famagusta day) and is checked first. One more edit: a resent draft whose
--      row has no owner_place_id yet but belongs to a place the sender is a member of takes that place as owner on the send (as a first send does), so the slot that is
--      checked is the slot that is taken.
--    public.withdraw_event_submission(p_id): now also accepts state 'needs_fix' (same gate and signature): new or edit -> draft, which frees the slot at once; urgent / warned stamps reset
--      as before. FIX ITEMS: kept, so the resend still has to address them (submit_event checks fix_items whatever the state), EXCEPT an "other" item that is not ticked: the tick
--      (fixed_other) is accepted only in needs_fix, so in a draft it could never be given and the row could be neither sent nor deleted. Those items are dropped; every item goes to
--      prev_fix_items (what a resend does). A ticked "other" item is kept with its tick. A pending row has no fix items: nothing changes there.
--    public.delete_my_draft is NOT changed: a draft that was sent once is still refused (COUNTS_ALREADY). Deleting it would no longer give a slot back, but it would lower the daily-brake count
--      (it reads first_submitted_at), so the refusal still holds.
--    my_places and admin_event_settings read private.event_allowance and need no change; my_places and my_event_allowance keep answering {left, limit, used} with used = the active count.
--    Lowering N, or switching the limits back on, changes nothing that is live: only new draft -> pending sends are refused until used < N.
--
-- 2. THE SWITCH "ALL LIMITS OFF".
--    event_admin_settings gets limits_off boolean NOT NULL DEFAULT false (the single settings row). While it is true, private.event_allowance returns lim = NULL ("no limit") for every
--    caller; "used" is still counted. submit_event then refuses with LIMIT_REACHED only when the limit is not NULL (and answers 'limit' = null while the switch is on); my_places answers
--    left = null and limit = null. Stored numbers are never touched by the switch. The DAILY BRAKE is not touched and still applies.
--    New admin RPC public.set_event_limits_off(p_on boolean) RETURNS jsonb: private.admin_gate() (admins only, guests refused), NULL raises BAD_FIELDS, one UPDATE of the one settings row (+ updated_at),
--    one event_review_log row (action 'limits_off', actor = the admin, detail {on, was}); returns {"limits_off": <new>}. set_event_admin_settings is NOT changed (a new argument would create an
--    overload next to the 5-argument one): this file asserts, before and after, that exactly ONE function of that name exists, with the arguments (text, text, integer, integer, text[]).
--
-- 3. public.my_event_allowance() RETURNS jsonb. The signed-in account's own allowance with no place: {"left": n|null, "limit": n|null, "used": n}, left = greatest(limit - used, 0), null when there is
--    no limit, read from private.event_allowance(auth.uid(), NULL). No uid argument. A guest or no session: RAISE EXCEPTION 'AUTH_REQUIRED'. SECURITY DEFINER, STABLE, search_path public + pg_temp.
--    EXECUTE: authenticated only (no PUBLIC, no anon).
--
-- 4. public.request_event_fix(p_id uuid, p_items jsonb, p_version integer): SAME signature (CREATE OR REPLACE, no overload). THE CONTRACT, exactly:
--    p_items = a JSON array of 1 to 8 objects. Per item, unchanged from 20261290: field (one of the 14 field names), reason_key (^[a-z_]{2,40}$), note
--    (optional, at most 300 characters, any field, stored as given, null when empty). NEW per item: note_tr and note_en, each OPTIONAL; when a key is present its value
--    must be a JSON string (a number, boolean, object, array or JSON null is refused) of at most 300 characters. When field = 'other' BOTH note_tr and note_en are REQUIRED
--    and must not be empty after btrim. Any breach raises BAD_ITEMS. Stored in fix_items per item as 'note_tr' / 'note_en' (nullif '' like note; null when absent).
--    'note' is NOT synthesised from note_tr / note_en. The review log detail gets 'note_tr' and 'note_en' of the first 'other' item (null when there is none)
--    next to the existing keys fields / reasons / note. submit_event reads only field and before_hash of a stored item, my_event_submissions passes fix_items through.
--    Every other byte of the body is 20261290's (proved below).
--
-- WHO CAN DO WHAT AFTER THIS FILE:
--   switch the limits off / on, and read the switch: admins only (set_event_limits_off; the switch value is read in admin_event_settings().settings). A customer, a guest, no session: refused.
--   read one's own account allowance: any signed-in non-guest account (my_event_allowance), only its own. A guest: AUTH_REQUIRED. anon: no EXECUTE.
--   send while at the limit: nobody, unless the switch is on or the place has no limit; the server switch, age and ban rules and the daily brake are unchanged.
--   withdraw a submission that needs a fix: the same people who can withdraw a pending one (the author, or a member of the place that owns it); nobody else, a guest included.
--   the new fix-note fields: admins only (request_event_fix is an admin RPC, unchanged gate).
--   Table privileges are unchanged: event_admin_settings stays RLS on, no policy, no client grant; the new column is reachable only through the admin RPCs above.
--
-- THE FILE REFUSES (nothing applied, each with its own plain message):
--   • 20261290 or 20261303 is not in the ledger, or a function / table it needs is missing;
--   • the LIVE body of private.event_allowance, public.request_event_fix, public.submit_event or public.withdraw_event_submission is neither 20261290's exactly (md5 of prosrc below;
--     no later migration replaced any of the four) nor this file's own (a re-run is accepted), or the four are not all old or all new;
--   • their attributes or privileges are not the ones 20261290 installed;
--   • limits_off exists but is not boolean NOT NULL DEFAULT false, set_event_admin_settings is not exactly one function with the 5 arguments above, or one of the two comments
--     (settings table, the two limit columns) is neither the previous text nor this file's.
-- WHY md5(prosrc) AND NOT md5(pg_get_functiondef): prosrc is the stored body byte for byte, the same on every major version; pg_get_functiondef is rendered by the
--   server version. Attributes, owner, language, ACL are asserted field by field instead. The hashes are not typed by hand:
--   scripts/test-events-organiser-limits-sql.mjs applies 20261290 (and then this file) and compares md5(prosrc) with the constants here.
--
-- THE SELF-TEST (rolled back by a sentinel, SQLSTATE AD001; fabricated accounts only; nothing printed is an id or a total): the allowance with the switch off
--   (default number), a customer / guest / anon refused on the switch RPC, an admin switching it on (allowance limit null, log row written by the admin) and off
--   (the number back), my_event_allowance for a customer (numbers), guest (AUTH_REQUIRED) and anon (no EXECUTE), and the active count: a pending row counts, a draft and a removed row do not.
--   After it the file asserts limits_off and default_monthly are exactly what they were before the block.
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
  v_sm oid := to_regprocedure('public.submit_event(uuid)');
  v_wd oid := to_regprocedure('public.withdraw_event_submission(uuid)');
  v_md5 text; v_def text; v_com text; v_n_new integer;
  v_ea_old constant text := '40f9e074926242bb45205dec1b770480';  -- md5(prosrc) of private.event_allowance as 20261290 installs it
  v_ea_new constant text := '7f370ba9e666f215814b1b74cca92ef6';  -- ... as this file installs it (rewritten body)
  v_rf_old constant text := '591116f37f17a1bd6d7731a05ae99ca3';  -- md5(prosrc) of public.request_event_fix as 20261290 installs it
  v_rf_new constant text := 'cdda1a99b546765cfafa4959bb45a8a2';  -- ... as this file installs it
  v_sm_old constant text := '3e5ae797fe2da44dcdcbe16e3a46c84e';  -- md5(prosrc) of public.submit_event as 20261290 installs it
  v_sm_new constant text := '1f2ab91b37f424a06314fa7ce8e1fac4';  -- ... as this file installs it
  v_wd_old constant text := 'd378ac1510a557e6f1420b10687f6936';  -- md5(prosrc) of public.withdraw_event_submission as 20261290 installs it
  v_wd_new constant text := 'e41f6f8f8c3a81bdf19e15f92a20a4f2';  -- ... as this file installs it
  v_sl_new constant text := 'c233f45f08d641af59431fd91947fef0';  -- md5(prosrc) of public.set_event_limits_off as this file installs it
  v_ma_new constant text := 'ae0c3b9c937d5153ed7e746133318ea9';  -- md5(prosrc) of public.my_event_allowance as this file installs it
  v_tbl_old constant text := 'f61190c252c2cb241f168503074c07e4';  -- md5 of the comment of event_admin_settings as 20261290 sets it
  v_tbl_new constant text := 'One row. write_mode off|testers|all (starts testers), nightlife_gate off|testers|on (starts off), daily brake, default number of active events at once, summary times (Famagusta HH:MM). RLS on, no policy, no client grant: read and written only by the admin RPCs. 20261290. limits_off true = every active-events limit off (the count is still read, the stored numbers are kept). 20261308.';
  v_col_def constant text := 'Active events at once allowed for a place with no row of its own in place_event_terms (and for an account with no place). 20261308.';
  v_col_lim constant text := 'Active events at once allowed for this place; NULL = no limit. 20261308.';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261290_events_organiser.sql')
     OR NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261303_events_organiser_agegap.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261290_events_organiser.sql and 20261303_events_organiser_agegap.sql must both be recorded in the ledger. Nothing applied.';
  END IF;
  IF v_ea IS NULL OR v_rf IS NULL OR v_sm IS NULL OR v_wd IS NULL OR to_regclass('public.event_admin_settings') IS NULL OR to_regclass('public.event_review_log') IS NULL
     OR to_regclass('public.place_event_terms') IS NULL OR to_regclass('public.events') IS NULL OR to_regclass('public.event_submissions') IS NULL
     OR to_regprocedure('private.admin_gate()') IS NULL OR to_regprocedure('private.log_event_review(uuid,uuid,uuid,text,jsonb)') IS NULL
     OR to_regprocedure('public.is_anonymous_session()') IS NULL OR to_regprocedure('public.my_places()') IS NULL OR to_regprocedure('public.event_listed_until(public.events)') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: private.event_allowance, public.request_event_fix, public.submit_event, public.withdraw_event_submission or something the self-test needs is missing. Nothing applied.';
  END IF;
  SELECT md5(p.prosrc) INTO v_md5 FROM pg_proc p WHERE p.oid = v_ea;
  IF v_md5 IS DISTINCT FROM v_ea_old AND v_md5 IS DISTINCT FROM v_ea_new THEN
    RAISE EXCEPTION 'REFUSING: the live body of private.event_allowance is not the one 20261290 installed (changed since). Re-derive from the live definition. Nothing applied.';
  END IF;
  SELECT md5(p.prosrc) INTO v_md5 FROM pg_proc p WHERE p.oid = v_rf;
  IF v_md5 IS DISTINCT FROM v_rf_old AND v_md5 IS DISTINCT FROM v_rf_new THEN
    RAISE EXCEPTION 'REFUSING: the live body of public.request_event_fix is not the one 20261290 installed (changed since). Re-derive from the live definition. Nothing applied.';
  END IF;
  SELECT md5(p.prosrc) INTO v_md5 FROM pg_proc p WHERE p.oid = v_sm;
  IF v_md5 IS DISTINCT FROM v_sm_old AND v_md5 IS DISTINCT FROM v_sm_new THEN
    RAISE EXCEPTION 'REFUSING: the live body of public.submit_event is not the one 20261290 installed (changed since). Re-derive from the live definition. Nothing applied.';
  END IF;
  SELECT md5(p.prosrc) INTO v_md5 FROM pg_proc p WHERE p.oid = v_wd;
  IF v_md5 IS DISTINCT FROM v_wd_old AND v_md5 IS DISTINCT FROM v_wd_new THEN
    RAISE EXCEPTION 'REFUSING: the live body of public.withdraw_event_submission is not the one 20261290 installed (changed since). Re-derive from the live definition. Nothing applied.';
  END IF;
  SELECT (SELECT md5(prosrc) = v_ea_new FROM pg_proc WHERE oid = v_ea)::int + (SELECT md5(prosrc) = v_rf_new FROM pg_proc WHERE oid = v_rf)::int
       + (SELECT md5(prosrc) = v_sm_new FROM pg_proc WHERE oid = v_sm)::int + (SELECT md5(prosrc) = v_wd_new FROM pg_proc WHERE oid = v_wd)::int INTO v_n_new;
  IF v_n_new NOT IN (0, 4) THEN
    RAISE EXCEPTION 'REFUSING: the four replaced functions are partly this file''s and partly 20261290''s (a half-applied state). Nothing applied.';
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
    RAISE EXCEPTION 'REFUSING: EXECUTE on request_event_fix / submit_event / withdraw_event_submission is not authenticated-only (PUBLIC or anon holds it, or authenticated lost it). Nothing applied.';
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
    IF v_n_new <> 4 THEN
      RAISE EXCEPTION 'REFUSING: one of the two new functions already exists while the replaced bodies are 20261290''s. Nothing applied.';
    END IF;
    IF (to_regprocedure('public.set_event_limits_off(boolean)') IS NOT NULL AND (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = to_regprocedure('public.set_event_limits_off(boolean)')) IS DISTINCT FROM v_sl_new)
       OR (to_regprocedure('public.my_event_allowance()') IS NOT NULL AND (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = to_regprocedure('public.my_event_allowance()')) IS DISTINCT FROM v_ma_new) THEN
      RAISE EXCEPTION 'REFUSING: set_event_limits_off or my_event_allowance already exists with a body that is not this file''s. Nothing applied.';
    END IF;
  END IF;
  v_com := obj_description('public.event_admin_settings'::regclass, 'pg_class');
  IF md5(v_com) IS DISTINCT FROM v_tbl_old AND v_com IS DISTINCT FROM v_tbl_new THEN
    RAISE EXCEPTION 'REFUSING: the comment of event_admin_settings is neither 20261290''s nor this file''s. Nothing applied.';
  END IF;
  IF col_description('public.event_admin_settings'::regclass, (SELECT attnum FROM pg_attribute WHERE attrelid = 'public.event_admin_settings'::regclass AND attname = 'default_monthly')) IS NOT NULL
     AND col_description('public.event_admin_settings'::regclass, (SELECT attnum FROM pg_attribute WHERE attrelid = 'public.event_admin_settings'::regclass AND attname = 'default_monthly')) IS DISTINCT FROM v_col_def THEN
    RAISE EXCEPTION 'REFUSING: default_monthly already has a comment that is not this file''s. Nothing applied.';
  END IF;
  IF col_description('public.place_event_terms'::regclass, (SELECT attnum FROM pg_attribute WHERE attrelid = 'public.place_event_terms'::regclass AND attname = 'monthly_limit')) IS NOT NULL
     AND col_description('public.place_event_terms'::regclass, (SELECT attnum FROM pg_attribute WHERE attrelid = 'public.place_event_terms'::regclass AND attname = 'monthly_limit')) IS DISTINCT FROM v_col_lim THEN
    RAISE EXCEPTION 'REFUSING: monthly_limit already has a comment that is not this file''s. Nothing applied.';
  END IF;
  PERFORM set_config('limoff.ea_src', (SELECT p.prosrc FROM pg_proc p WHERE p.oid = v_ea), true);
  PERFORM set_config('limoff.rf_src', (SELECT p.prosrc FROM pg_proc p WHERE p.oid = v_rf), true);
  PERFORM set_config('limoff.sm_src', (SELECT p.prosrc FROM pg_proc p WHERE p.oid = v_sm), true);
  PERFORM set_config('limoff.wd_src', (SELECT p.prosrc FROM pg_proc p WHERE p.oid = v_wd), true);
  PERFORM set_config('limoff.ea_acl', (SELECT coalesce(p.proacl::text, '') FROM pg_proc p WHERE p.oid = v_ea), true);
  PERFORM set_config('limoff.rf_acl', (SELECT coalesce(p.proacl::text, '') FROM pg_proc p WHERE p.oid = v_rf), true);
  PERFORM set_config('limoff.sm_acl', (SELECT coalesce(p.proacl::text, '') FROM pg_proc p WHERE p.oid = v_sm), true);
  PERFORM set_config('limoff.wd_acl', (SELECT coalesce(p.proacl::text, '') FROM pg_proc p WHERE p.oid = v_wd), true);
END $pre$;

-- ─── 1. The column (default false = nothing changes until an admin switches it) and the comments ───────
ALTER TABLE public.event_admin_settings ADD COLUMN IF NOT EXISTS limits_off boolean NOT NULL DEFAULT false;
COMMENT ON TABLE public.event_admin_settings IS
  'One row. write_mode off|testers|all (starts testers), nightlife_gate off|testers|on (starts off), daily brake, default number of active events at once, summary times (Famagusta HH:MM). RLS on, no policy, no client grant: read and written only by the admin RPCs. 20261290. limits_off true = every active-events limit off (the count is still read, the stored numbers are kept). 20261308.';
COMMENT ON COLUMN public.event_admin_settings.default_monthly IS 'Active events at once allowed for a place with no row of its own in place_event_terms (and for an account with no place). 20261308.';
COMMENT ON COLUMN public.place_event_terms.monthly_limit IS 'Active events at once allowed for this place; NULL = no limit. 20261308.';

-- ─── 2. private.event_allowance: the active-events count (rewritten body) ────────────────────────────────
-- Allowance: used = events active at once (pending / needs_fix new submissions + approved organiser events not yet ended, hidden ones included) for a place or for an account
-- with no place; lim = the number for it, NULL = no limit. limits_off true = no limit for everyone. See the header of 20261308.
CREATE OR REPLACE FUNCTION private.event_allowance(p_uid uuid, p_place uuid, OUT used integer, OUT lim integer)
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''
AS $f$
BEGIN
  IF p_place IS NOT NULL THEN
    SELECT CASE WHEN t.place_id IS NULL THEN s.default_monthly ELSE t.monthly_limit END INTO lim
      FROM public.event_admin_settings s LEFT JOIN public.place_event_terms t ON t.place_id = p_place WHERE s.id;
    SELECT ((SELECT count(*) FROM public.event_submissions e
              WHERE e.kind = 'new' AND e.state IN ('pending', 'needs_fix') AND e.owner_place_id = p_place)
          + (SELECT count(*) FROM public.events v
              WHERE v.source = 'organizer' AND v.status = 'approved' AND v.owner_place_id = p_place AND now() < public.event_listed_until(v)))::integer INTO used;
  ELSE
    SELECT s.default_monthly INTO lim FROM public.event_admin_settings s WHERE s.id;
    SELECT ((SELECT count(*) FROM public.event_submissions e
              WHERE e.kind = 'new' AND e.state IN ('pending', 'needs_fix') AND e.owner_place_id IS NULL AND e.first_submitted_by = p_uid)
          + (SELECT count(*) FROM public.events v
              WHERE v.source = 'organizer' AND v.status = 'approved' AND v.owner_place_id IS NULL AND v.organizer_id = p_uid AND now() < public.event_listed_until(v)))::integer INTO used;
  END IF;
  -- every limit off while the switch is on: the number is dropped, used is still counted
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

-- ─── 3b. public.submit_event: 20261290's body with the limit check on draft -> pending ─────────────────
-- draft / needs_fix -> pending. A new event takes a slot when it goes draft -> pending (first send, or a resend after a withdraw); the daily brake still counts first sends only.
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
  v_first boolean; v_slot boolean;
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
  v_slot := s.kind = 'new' AND s.state = 'draft';
  IF v_first THEN
    SELECT st.daily_brake INTO v_brake FROM public.event_admin_settings st WHERE st.id;
    SELECT count(*)::int INTO v_today_n FROM public.event_submissions e
     WHERE e.kind = 'new' AND e.first_submitted_by = v_uid AND e.first_submitted_at IS NOT NULL
       AND (e.first_submitted_at AT TIME ZONE 'Asia/Famagusta')::date = (now() AT TIME ZONE 'Asia/Famagusta')::date;
    IF v_today_n >= v_brake THEN RETURN jsonb_build_object('ok', false, 'code', 'DAILY_BRAKE'); END IF;
  END IF;
  -- a new event takes a slot when it goes draft -> pending (first send, or a resend after a withdraw); needs_fix -> pending keeps the slot it holds
  IF v_slot THEN
    SELECT a.used, a.lim INTO v_used, v_lim FROM private.event_allowance(v_uid, v_place) a;
    IF v_lim IS NOT NULL AND v_used >= v_lim THEN
      RETURN jsonb_build_object('ok', false, 'code', 'LIMIT_REACHED', 'used', v_used, 'limit', v_lim);
    END IF;
  END IF;

  UPDATE public.event_submissions u
     SET state = 'pending', submitted_at = now(), last_touched_at = now(), warned_at = NULL,
         owner_place_id = CASE WHEN v_first OR (v_slot AND u.owner_place_id IS NULL) THEN v_place ELSE u.owner_place_id END,
         first_submitted_at = CASE WHEN v_first THEN now() ELSE u.first_submitted_at END,
         first_submitted_by = CASE WHEN v_first THEN v_uid ELSE u.first_submitted_by END,
         organizer_name = v_name, private_object_ids = v_oids, private_object_etags = v_etags,
         venue_name = s.venue_name, latitude = s.latitude, longitude = s.longitude,
         prev_fix_items = CASE WHEN jsonb_array_length(u.fix_items) > 0 THEN u.fix_items ELSE u.prev_fix_items END,
         fix_items = '[]'::jsonb, fixed_other = false, urgent_alerted_at = NULL, summarised_at = NULL
   WHERE u.id = s.id;
  IF v_slot THEN
    SELECT a.used, a.lim INTO v_used, v_lim FROM private.event_allowance(v_uid, v_place) a;
  END IF;
  RETURN jsonb_build_object('ok', true, 'state', 'pending', 'used', v_used, 'limit', v_lim);
END
$f$;

-- ─── 3c. public.withdraw_event_submission: pending or needs_fix -> draft ────────────────────────────────
-- withdraw: pending or needs_fix -> draft (frees the slot). See the header of 20261308 for what happens to the fix items.
CREATE OR REPLACE FUNCTION public.withdraw_event_submission(p_id uuid)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE v_uid uuid := private.organiser_gate(true); s public.event_submissions%ROWTYPE;
BEGIN
  SELECT * INTO s FROM public.event_submissions WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR NOT private.row_accessible(v_uid, s.owner_place_id, s.author_id) THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF s.state NOT IN ('pending', 'needs_fix') THEN RAISE EXCEPTION 'NOT_EDITABLE'; END IF;
  -- back to a draft, which frees the slot. Fix items stay (the resend must still address them), except an unticked "other" item: the tick is accepted only
  -- in needs_fix, so in a draft it could never be given. The items go to prev_fix_items, as a resend does. A pending row has no fix items: nothing changes there.
  UPDATE public.event_submissions SET state = 'draft', last_touched_at = now(), warned_at = NULL, urgent_alerted_at = NULL,
         prev_fix_items = CASE WHEN jsonb_array_length(fix_items) > 0 THEN fix_items ELSE prev_fix_items END,
         fix_items = CASE WHEN fixed_other THEN fix_items
                          ELSE coalesce((SELECT jsonb_agg(i.x ORDER BY i.o) FROM jsonb_array_elements(fix_items) WITH ORDINALITY i(x, o) WHERE i.x ->> 'field' IS DISTINCT FROM 'other'), '[]'::jsonb) END
   WHERE id = s.id;
END
$f$;

-- ─── 4. The two new functions ───────────────────────────────────────────────────────────────────────────
-- Admin: turn every limit off (true) or back on (false). One call, one row, one log entry.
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

-- ─── 5. Proof: each body is 20261290's plus the intended edits only (event_allowance: rewritten, exact md5); attributes and ACLs unchanged ───────
DO $chk$
DECLARE
  v_ea oid := to_regprocedure('private.event_allowance(uuid,uuid)');
  v_rf oid := to_regprocedure('public.request_event_fix(uuid,jsonb,integer)');
  v_sm oid := to_regprocedure('public.submit_event(uuid)');
  v_wd oid := to_regprocedure('public.withdraw_event_submission(uuid)');
  v_rf_before text := current_setting('limoff.rf_src'); v_sm_before text := current_setting('limoff.sm_src'); v_wd_before text := current_setting('limoff.wd_src');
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
  v_sm_from1 constant text := $a$  v_first boolean;
BEGIN
$a$;
  v_sm_to1   constant text := $a$  v_first boolean; v_slot boolean;
BEGIN
$a$;
  v_sm_from2 constant text := $a$  v_first := s.kind = 'new' AND s.first_submitted_at IS NULL;
$a$;
  v_sm_to2   constant text := $a$  v_first := s.kind = 'new' AND s.first_submitted_at IS NULL;
  v_slot := s.kind = 'new' AND s.state = 'draft';
$a$;
  v_sm_from3 constant text := $a$    IF v_today_n >= v_brake THEN RETURN jsonb_build_object('ok', false, 'code', 'DAILY_BRAKE'); END IF;
    SELECT a.used, a.lim INTO v_used, v_lim FROM private.event_allowance(v_uid, v_place) a;
    IF v_lim IS NOT NULL AND v_used >= v_lim THEN
      RETURN jsonb_build_object('ok', false, 'code', 'LIMIT_REACHED', 'used', v_used, 'limit', v_lim);
    END IF;
  END IF;
$a$;
  v_sm_to3   constant text := $a$    IF v_today_n >= v_brake THEN RETURN jsonb_build_object('ok', false, 'code', 'DAILY_BRAKE'); END IF;
  END IF;
  -- a new event takes a slot when it goes draft -> pending (first send, or a resend after a withdraw); needs_fix -> pending keeps the slot it holds
  IF v_slot THEN
    SELECT a.used, a.lim INTO v_used, v_lim FROM private.event_allowance(v_uid, v_place) a;
    IF v_lim IS NOT NULL AND v_used >= v_lim THEN
      RETURN jsonb_build_object('ok', false, 'code', 'LIMIT_REACHED', 'used', v_used, 'limit', v_lim);
    END IF;
  END IF;
$a$;
  v_sm_from4 constant text := $a$         owner_place_id = CASE WHEN v_first THEN v_place ELSE u.owner_place_id END,
$a$;
  v_sm_to4   constant text := $a$         owner_place_id = CASE WHEN v_first OR (v_slot AND u.owner_place_id IS NULL) THEN v_place ELSE u.owner_place_id END,
$a$;
  v_sm_from5 constant text := $a$  IF v_first THEN
    SELECT a.used, a.lim INTO v_used, v_lim FROM private.event_allowance(v_uid, v_place) a;
  END IF;
  RETURN jsonb_build_object('ok', true$a$;
  v_sm_to5   constant text := $a$  IF v_slot THEN
    SELECT a.used, a.lim INTO v_used, v_lim FROM private.event_allowance(v_uid, v_place) a;
  END IF;
  RETURN jsonb_build_object('ok', true$a$;
  v_wd_from1 constant text := $a$  IF s.state IS DISTINCT FROM 'pending' THEN RAISE EXCEPTION 'NOT_EDITABLE'; END IF;
  UPDATE public.event_submissions SET state = 'draft', last_touched_at = now(), warned_at = NULL, urgent_alerted_at = NULL WHERE id = s.id;
$a$;
  v_wd_to1   constant text := $a$  IF s.state NOT IN ('pending', 'needs_fix') THEN RAISE EXCEPTION 'NOT_EDITABLE'; END IF;
  -- back to a draft, which frees the slot. Fix items stay (the resend must still address them), except an unticked "other" item: the tick is accepted only
  -- in needs_fix, so in a draft it could never be given. The items go to prev_fix_items, as a resend does. A pending row has no fix items: nothing changes there.
  UPDATE public.event_submissions SET state = 'draft', last_touched_at = now(), warned_at = NULL, urgent_alerted_at = NULL,
         prev_fix_items = CASE WHEN jsonb_array_length(fix_items) > 0 THEN fix_items ELSE prev_fix_items END,
         fix_items = CASE WHEN fixed_other THEN fix_items
                          ELSE coalesce((SELECT jsonb_agg(i.x ORDER BY i.o) FROM jsonb_array_elements(fix_items) WITH ORDINALITY i(x, o) WHERE i.x ->> 'field' IS DISTINCT FROM 'other'), '[]'::jsonb) END
   WHERE id = s.id;
$a$;
  v_rf_want text; v_sm_want text; v_wd_want text; v_src text; r record;
BEGIN
  -- event_allowance is REWRITTEN: no edit list, its exact md5 is the proof (and the month window is gone, limits_off is read once, event_listed_until is called schema-qualified)
  SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = v_ea;
  IF md5(v_src) IS DISTINCT FROM '7f370ba9e666f215814b1b74cca92ef6' THEN
    RAISE EXCEPTION 'LIMITS_OFF: the installed private.event_allowance is not this file''s body (md5 %).', md5(v_src);
  END IF;
  IF (length(v_src) - length(replace(v_src, 'limits_off', ''))) <> length('limits_off') * 1 THEN RAISE EXCEPTION 'LIMITS_OFF: limits_off is not read exactly once in event_allowance.'; END IF;
  IF position('date_trunc' IN v_src) > 0 OR position('first_submitted_at' IN v_src) > 0 OR (length(v_src) - length(replace(v_src, 'public.event_listed_until(v)', ''))) <> length('public.event_listed_until(v)') * 2 THEN
    RAISE EXCEPTION 'LIMITS_OFF: event_allowance still has a month window, or does not call public.event_listed_until twice.';
  END IF;
  -- the other three: the previous body (20261290's, or this file's own on a re-run) carries each edit anchor exactly once or not at all, and the result is the previous body with the edits
  IF md5(v_rf_before) = '591116f37f17a1bd6d7731a05ae99ca3' THEN
    IF (length(v_rf_before) - length(replace(v_rf_before, v_rf_from1, ''))) <> length(v_rf_from1)
       OR (length(v_rf_before) - length(replace(v_rf_before, v_rf_from2, ''))) <> length(v_rf_from2) THEN RAISE EXCEPTION 'LIMITS_OFF: a request_event_fix anchor is not there exactly once.'; END IF;
    v_rf_want := replace(replace(v_rf_before, v_rf_from1, v_rf_to1), v_rf_from2, v_rf_to2);
  ELSE v_rf_want := v_rf_before; END IF;
  IF md5(v_sm_before) = '3e5ae797fe2da44dcdcbe16e3a46c84e' THEN
    IF (length(v_sm_before) - length(replace(v_sm_before, v_sm_from1, ''))) <> length(v_sm_from1) OR (length(v_sm_before) - length(replace(v_sm_before, v_sm_from2, ''))) <> length(v_sm_from2) OR (length(v_sm_before) - length(replace(v_sm_before, v_sm_from3, ''))) <> length(v_sm_from3) OR (length(v_sm_before) - length(replace(v_sm_before, v_sm_from4, ''))) <> length(v_sm_from4) OR (length(v_sm_before) - length(replace(v_sm_before, v_sm_from5, ''))) <> length(v_sm_from5) THEN RAISE EXCEPTION 'LIMITS_OFF: a submit_event anchor is not there exactly once.'; END IF;
    v_sm_want := replace(replace(replace(replace(replace(v_sm_before, v_sm_from1, v_sm_to1), v_sm_from2, v_sm_to2), v_sm_from3, v_sm_to3), v_sm_from4, v_sm_to4), v_sm_from5, v_sm_to5);
  ELSE v_sm_want := v_sm_before; END IF;
  IF md5(v_wd_before) = 'd378ac1510a557e6f1420b10687f6936' THEN
    IF (length(v_wd_before) - length(replace(v_wd_before, v_wd_from1, ''))) <> length(v_wd_from1) THEN RAISE EXCEPTION 'LIMITS_OFF: a withdraw_event_submission anchor is not there exactly once.'; END IF;
    v_wd_want := replace(v_wd_before, v_wd_from1, v_wd_to1);
  ELSE v_wd_want := v_wd_before; END IF;
  SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = v_rf;
  IF v_src IS DISTINCT FROM v_rf_want OR md5(v_src) IS DISTINCT FROM 'cdda1a99b546765cfafa4959bb45a8a2' THEN
    RAISE EXCEPTION 'LIMITS_OFF: the installed public.request_event_fix is not the previous body plus the note_tr / note_en edits (md5 %).', md5(v_src);
  END IF;
  SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = v_sm;
  IF v_src IS DISTINCT FROM v_sm_want OR md5(v_src) IS DISTINCT FROM '1f2ab91b37f424a06314fa7ce8e1fac4' THEN
    RAISE EXCEPTION 'LIMITS_OFF: the installed public.submit_event is not the previous body plus the limit-check edits (md5 %).', md5(v_src);
  END IF;
  SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = v_wd;
  IF v_src IS DISTINCT FROM v_wd_want OR md5(v_src) IS DISTINCT FROM 'e41f6f8f8c3a81bdf19e15f92a20a4f2' THEN
    RAISE EXCEPTION 'LIMITS_OFF: the installed public.withdraw_event_submission is not the previous body plus the needs_fix edit (md5 %).', md5(v_src);
  END IF;
  FOR r IN SELECT * FROM (VALUES (v_ea, 'event_allowance', 'ea', 's', 'search_path=""', 'void'), (v_rf, 'request_event_fix', 'rf', 'v', 'search_path=public, pg_temp', 'jsonb'),
                                 (v_sm, 'submit_event', 'sm', 'v', 'search_path=public, pg_temp', 'jsonb'), (v_wd, 'withdraw_event_submission', 'wd', 'v', 'search_path=public, pg_temp', 'void')) AS x(o, nm, k, vol, cfg, rt) LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = r.o AND p.prosecdef AND p.provolatile = r.vol::"char" AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql') AND pg_get_userbyid(p.proowner) = 'postgres'
                      AND array_to_string(p.proconfig, ',') = r.cfg) THEN RAISE EXCEPTION 'LIMITS_OFF: an attribute of % changed.', r.nm; END IF;
    IF (SELECT coalesce(p.proacl::text, '') FROM pg_proc p WHERE p.oid = r.o) IS DISTINCT FROM current_setting('limoff.' || r.k || '_acl') THEN RAISE EXCEPTION 'LIMITS_OFF: the ACL of % changed.', r.nm; END IF;
  END LOOP;
  IF (SELECT p.prorettype FROM pg_proc p WHERE p.oid = v_rf) IS DISTINCT FROM 'jsonb'::regtype OR (SELECT p.prorettype FROM pg_proc p WHERE p.oid = v_sm) IS DISTINCT FROM 'jsonb'::regtype
     OR (SELECT p.prorettype FROM pg_proc p WHERE p.oid = v_wd) IS DISTINCT FROM 'void'::regtype THEN RAISE EXCEPTION 'LIMITS_OFF: a return type changed.'; END IF;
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
  IF (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('request_event_fix', 'submit_event', 'withdraw_event_submission', 'set_event_limits_off', 'my_event_allowance')) IS DISTINCT FROM 5 THEN
    RAISE EXCEPTION 'LIMITS_OFF: an overload appeared (request_event_fix, submit_event, withdraw_event_submission, set_event_limits_off and my_event_allowance must be one function each).';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_attribute a JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
                  WHERE a.attrelid = 'public.event_admin_settings'::regclass AND a.attname = 'limits_off' AND a.atttypid = 'boolean'::regtype AND a.attnotnull AND NOT a.attisdropped
                    AND pg_get_expr(d.adbin, d.adrelid) = 'false') THEN
    RAISE EXCEPTION 'LIMITS_OFF: limits_off is not boolean NOT NULL DEFAULT false.';
  END IF;
  RAISE NOTICE 'LIMITS_OFF: event_allowance = this file''s body; the other three = previous body + the intended edits only; attributes and ACLs unchanged; the two new functions authenticated-only';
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
        (16, 'the number is back',                                               ''::text,   'postgres',            'SELECT coalesce(a.lim::text, ''null'') FROM private.event_allowance(NULL, NULL) a', NULL, '3'),
        (17, 'three submissions of the customer land: pending, draft, removed',  ''::text,   'postgres',            format('WITH i AS (INSERT INTO public.event_submissions (author_id, kind, state, first_submitted_at, first_submitted_by) VALUES (%L, ''new'', ''pending'', now(), %L), (%L, ''new'', ''draft'', NULL, NULL), (%L, ''new'', ''removed'', now(), %L) RETURNING 1) SELECT count(*)::text FROM i', uCus, uCus, uCus, uCus, uCus), NULL, '3'),
        (18, 'only the pending one is active: left 2 / limit 3 / used 1',        cl_cus,     'authenticated',       'SELECT concat_ws(''/'', coalesce(j ->> ''left'', ''null''), coalesce(j ->> ''limit'', ''null''), j ->> ''used'') FROM (SELECT public.my_event_allowance() j) x', NULL, '2/3/1')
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
    RAISE NOTICE 'LIMITS_SELFTEST: 18 cases passed (switch refused for customer, guest and anon; admin on and off; allowance read for a customer, a guest and anon; the active count)';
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
VALUES ('20261308_events_organiser_limits.sql', 'e2a345f5e5e9878328e716a0e651f7c66e1d2fe9adf7ff692b4547aed185810b')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

NOTIFY pgrst, 'reload schema';
