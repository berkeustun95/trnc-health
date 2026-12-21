-- ═══════════════════════════════════════════════════════════════════════════
-- 20261312 — Events organiser, admin review (slice 4): the approval lock opens, removal reasons, a restore that names the organiser, the previous fix list on a resend
-- ═══════════════════════════════════════════════════════════════════════════
--
-- ONE FILE, FIVE FUNCTION REPLACEMENTS AND THE LOCK. Nothing else in the organiser changes.
--
-- 1. THE GATE (C5). The file REFUSES, nothing applied, unless BOTH hold:
--      (a) public.event_reminder_runs has a run that started at or after 2026-12-20 19:07 UTC (the deploy of #842) with outcome 'sent' or 'partial' and at least one push accepted (push_ok > 0);
--      (b) public.weekend_digest_runs has a run in mode 'all' that started at or after 2026-12-25 15:00 UTC (the 17:03 Famagusta slot) with outcome 'sent' or 'partial' and push_ok > 0.
--    There is no switch, no setting and no override: the only way past the gate is for those runs to exist. The messages print no counts and no ids.
--
-- 2. THE LOCK. event_admin_settings.approvals_open goes true and its CHECK event_admin_settings_approvals_locked (NOT approvals_open) is dropped. This file is the ONLY place the lock opens.
--    approve_event_submission is NOT changed (its first statement, the APPROVALS_LOCKED check, stays; it now passes). The file asserts that body is byte for byte what it was.
--
-- 3. public.remove_event(p_id uuid, p_reason text, p_note text DEFAULT NULL, p_version integer DEFAULT NULL, p_note_tr text DEFAULT NULL, p_note_en text DEFAULT NULL) RETURNS jsonb.
--    The old 4-argument function is DROPPED (no overload may remain: exactly one function of that name afterwards). No caller of the old signature exists in the app.
--    Reason: one of spam | not_real | not_allowed | duplicate | poster_rules | other. A preset needs a non-blank p_note; 'other' needs a non-blank p_note_tr AND p_note_en; every note is
--    btrim-ed and at most 300 characters; anything else raises BAD_ITEMS. The log row (event_review_log, action 'remove') keeps {reason, note, note_tr, note_en}.
--    A live event is otherwise removed as before, and a to_private photo move (reason 'cancelled') is queued as well (the admin client moves the files first; the queue row is the backstop).
--    A submission is removed as before (p_version = the version the admin looked at). Returns {author_id, kind 'removed', title} as before.
--
-- 4. public.restore_hidden_event(p_event_id uuid) now RETURNS jsonb {author_id, kind 'restored', title} (it returned void): author_id is the event's organiser, the account a removal of a live
--    event tells. Checks and side effects are unchanged.
--
-- 5. public.admin_event_review_queue(): each item gains prev_fix_items (the items of the last fix request, each with "changed": the field's hash now differs from the hash stored when the fix
--    was asked; null for the free-text field 'other', which cannot be compared), resent (prev_fix_items not empty), last_fix_at, last_fix_by_me (newest 'fix' log row of that submission; by_me =
--    the caller) and owner_place_name. Every other key is unchanged.
-- 6. public.admin_hidden_events(): each item gains location, organizer_name, owner_place_name and going (people going, the organiser not counted, as admin_event_delete_count).
-- 7. public.my_event_submissions(): each row gains admin_reason, admin_note_tr, admin_note_en from the newest 'remove' log row of that submission / event (only a removed one; admin_note stays).
--
-- WHO CAN DO WHAT AFTER THIS FILE:
--   remove_event, restore_hidden_event, admin_event_review_queue, admin_hidden_events, approve_event_submission: admins only (private.admin_gate: a customer, a guest, an anon session are refused; anon has no EXECUTE).
--   approving: an admin may now approve a pending submission (until now every call raised APPROVALS_LOCKED); the other approval checks (version, photos, fields) are unchanged.
--   my_event_submissions: a signed-in non-guest account reads only its own rows (and its place's, while a member), now including the removal reason and notes an admin wrote for THAT row;
--     another account never sees them. EXECUTE on all five functions: authenticated only, no PUBLIC, no anon, exactly as before.
--   Tables: no policy and no grant changes; event_review_log stays admin-readable only.
--   No new notifications writer: the admin app sends its pushes through the existing insert_notification, so the 1066_notification_type writer count does not change.
--
-- THE FILE ALSO REFUSES (nothing applied, each with its own plain message): 20261290 / 20261303 / 20261308 not in the ledger; a live body of the five that is neither 20261290's (md5 of prosrc) nor this
--   file's; the five not all old or all new; attributes, owner or EXECUTE privileges that are not the ones 20261290 installed; more than one function of the name remove_event or restore_hidden_event;
--   a lock that is neither (false + CHECK present) nor already opened by this file.
-- THE SELF-TEST (rolled back by a sentinel, SQLSTATE AD001; fabricated accounts only; nothing printed is an id or a total): every changed admin RPC refused for a customer, a guest claim and anon with an
--   admin as positive control; remove: a preset without a note, 'other' without the English note, a blank note and a bad reason refused, a valid call works, the organiser's own rows show the reason
--   while another customer's do not; restore names the organiser; the queue says changed true after a field change and false after a change-back; approve no longer raises APPROVALS_LOCKED.
-- ORDER OF UNDOS: 20261313_undo_events_organiser_review.sql (HELD, applied only on Berke's go), then 20261309 (limits), then 20261291.
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ─── 0. Pre-flight ─────────────────────────────────────────────────────────────────────────────────────
DO $pre$
DECLARE
  v_rm_old oid := to_regprocedure('public.remove_event(uuid,text,text,integer)');
  v_rm_new oid := to_regprocedure('public.remove_event(uuid,text,text,integer,text,text)');
  v_rs oid := to_regprocedure('public.restore_hidden_event(uuid)');
  v_qu oid := to_regprocedure('public.admin_event_review_queue()');
  v_hi oid := to_regprocedure('public.admin_hidden_events()');
  v_ms oid := to_regprocedure('public.my_event_submissions()');
  v_ap oid := to_regprocedure('public.approve_event_submission(uuid,integer)');
  v_rm oid; v_n_new integer; v_open boolean; v_chk boolean; r record;
  v_rm_old_md5 constant text := '3ca2a5614f4b5ffc009bd8f9251b3ecb';  -- md5(prosrc) as 20261290 installs it
  v_rm_new_md5 constant text := '3f23d30975f30cc9694fc53f03400197';  -- ... as this file installs it
  v_rs_old_md5 constant text := 'bbda0d5d719b986e16ab5b4634236681';
  v_rs_new_md5 constant text := 'f10d437e2e084b1e33309c3459e5b75b';
  v_qu_old_md5 constant text := '73c14954d219d8a900ba74e3f6998015';
  v_qu_new_md5 constant text := 'ecb3389e88cdcdb67b7730d9bd6aeb7e';
  v_hi_old_md5 constant text := 'b27d706cd06b515f035f20abfa9114b1';
  v_hi_new_md5 constant text := '4277487957f499f25be93273f25d2ab5';
  v_ms_old_md5 constant text := '0cf45f07d97b02c533ff02a4dc0ec13d';
  v_ms_new_md5 constant text := 'b98762544b51bf912150efe480edfb4b';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261290_events_organiser.sql')
     OR NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261303_events_organiser_agegap.sql')
     OR NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261308_events_organiser_limits.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261290_events_organiser.sql, 20261303_events_organiser_agegap.sql and 20261308_events_organiser_limits.sql must all be recorded in the ledger. Nothing applied.';
  END IF;
  v_rm := coalesce(v_rm_new, v_rm_old);
  IF v_rm IS NULL OR (v_rm_new IS NOT NULL AND v_rm_old IS NOT NULL) OR v_rs IS NULL OR v_qu IS NULL OR v_hi IS NULL OR v_ms IS NULL OR v_ap IS NULL
     OR to_regclass('public.event_admin_settings') IS NULL OR to_regclass('public.event_review_log') IS NULL OR to_regclass('public.event_photo_moves') IS NULL
     OR to_regclass('public.events') IS NULL OR to_regclass('public.event_submissions') IS NULL OR to_regclass('public.event_going') IS NULL OR to_regclass('public.places') IS NULL
     OR to_regclass('public.event_reminder_runs') IS NULL OR to_regclass('public.weekend_digest_runs') IS NULL
     OR to_regprocedure('private.admin_gate()') IS NULL OR to_regprocedure('private.log_event_review(uuid,uuid,uuid,text,jsonb)') IS NULL
     OR to_regprocedure('private.event_field_hash(public.event_submissions,text)') IS NULL OR to_regprocedure('private.notice_recipient(uuid,uuid)') IS NULL
     OR to_regprocedure('public.is_anonymous_session()') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: remove_event (exactly one signature), restore_hidden_event, admin_event_review_queue, admin_hidden_events, my_event_submissions, approve_event_submission or something this file needs is missing. Nothing applied.';
  END IF;
  IF (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'remove_event') IS DISTINCT FROM 1
     OR (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'restore_hidden_event') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'REFUSING: remove_event or restore_hidden_event is not exactly one function. Nothing applied.';
  END IF;
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = v_rm) IS DISTINCT FROM (CASE WHEN v_rm_new IS NULL THEN v_rm_old_md5 ELSE v_rm_new_md5 END) THEN
    RAISE EXCEPTION 'REFUSING: the live body of public.remove_event is neither the one 20261290 installed nor this file''s (changed since). Re-derive from the live definition. Nothing applied.';
  END IF;
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = v_rs) NOT IN (v_rs_old_md5, v_rs_new_md5) THEN
    RAISE EXCEPTION 'REFUSING: the live body of public.restore_hidden_event is neither the one 20261290 installed nor this file''s (changed since). Re-derive from the live definition. Nothing applied.';
  END IF;
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = v_qu) NOT IN (v_qu_old_md5, v_qu_new_md5) THEN
    RAISE EXCEPTION 'REFUSING: the live body of public.admin_event_review_queue is neither the one 20261290 installed nor this file''s (changed since). Re-derive from the live definition. Nothing applied.';
  END IF;
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = v_hi) NOT IN (v_hi_old_md5, v_hi_new_md5) THEN
    RAISE EXCEPTION 'REFUSING: the live body of public.admin_hidden_events is neither the one 20261290 installed nor this file''s (changed since). Re-derive from the live definition. Nothing applied.';
  END IF;
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = v_ms) NOT IN (v_ms_old_md5, v_ms_new_md5) THEN
    RAISE EXCEPTION 'REFUSING: the live body of public.my_event_submissions is neither the one 20261290 installed nor this file''s (changed since). Re-derive from the live definition. Nothing applied.';
  END IF;
  SELECT (SELECT md5(prosrc) = v_rm_new_md5 FROM pg_proc WHERE oid = v_rm)::int + (SELECT md5(prosrc) = v_rs_new_md5 FROM pg_proc WHERE oid = v_rs)::int
       + (SELECT md5(prosrc) = v_qu_new_md5 FROM pg_proc WHERE oid = v_qu)::int + (SELECT md5(prosrc) = v_hi_new_md5 FROM pg_proc WHERE oid = v_hi)::int
       + (SELECT md5(prosrc) = v_ms_new_md5 FROM pg_proc WHERE oid = v_ms)::int INTO v_n_new;
  IF v_n_new NOT IN (0, 5) THEN
    RAISE EXCEPTION 'REFUSING: the five replaced functions are partly this file''s and partly 20261290''s (a half-applied state). Nothing applied.';
  END IF;
  FOR r IN SELECT * FROM (VALUES (v_rm, 'remove_event', 'v', 'jsonb'), (v_rs, 'restore_hidden_event', 'v', CASE WHEN v_n_new = 5 THEN 'jsonb' ELSE 'void' END),
                                 (v_qu, 'admin_event_review_queue', 's', 'jsonb'), (v_hi, 'admin_hidden_events', 's', 'jsonb'), (v_ms, 'my_event_submissions', 's', 'jsonb'),
                                 (v_ap, 'approve_event_submission', 'v', 'jsonb')) AS x(o, nm, vol, rt) LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = r.o AND p.prosecdef AND p.provolatile = r.vol::"char" AND p.prorettype = r.rt::regtype
                      AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql') AND pg_get_userbyid(p.proowner) = 'postgres'
                      AND array_to_string(p.proconfig, ',') = 'search_path=public, pg_temp') THEN
      RAISE EXCEPTION 'REFUSING: public.% is not SECURITY DEFINER / the expected volatility / the expected return type / plpgsql / owned by postgres / search_path public, pg_temp. Nothing applied.', r.nm;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_proc p, aclexplode(p.proacl) a WHERE p.oid = r.o AND a.privilege_type = 'EXECUTE' AND (a.grantee = 0 OR pg_get_userbyid(a.grantee) = 'anon'))
       OR NOT has_function_privilege('authenticated', r.o, 'EXECUTE') THEN
      RAISE EXCEPTION 'REFUSING: EXECUTE on public.% is not authenticated-only (PUBLIC or anon holds it, or authenticated lost it). Nothing applied.', r.nm;
    END IF;
  END LOOP;
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = v_ap) IS NULL OR position('APPROVALS_LOCKED' IN (SELECT p.prosrc FROM pg_proc p WHERE p.oid = v_ap)) = 0 THEN
    RAISE EXCEPTION 'REFUSING: approve_event_submission has no APPROVALS_LOCKED check any more (changed since). Nothing applied.';
  END IF;
  IF (SELECT count(*) FROM public.event_admin_settings) IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'REFUSING: event_admin_settings is not exactly one row. Nothing applied.';
  END IF;
  SELECT s.approvals_open INTO v_open FROM public.event_admin_settings s WHERE s.id;
  v_chk := EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid = 'public.event_admin_settings'::regclass AND c.conname = 'event_admin_settings_approvals_locked'
                    AND pg_get_constraintdef(c.oid) = 'CHECK ((NOT approvals_open))' AND c.convalidated);
  IF v_open IS DISTINCT FROM (v_n_new = 5) OR v_chk IS DISTINCT FROM (v_n_new = 0) THEN
    RAISE EXCEPTION 'REFUSING: the approval lock is not in the state this file starts from (locked: false with its CHECK present, bodies as 20261290 left them; or opened by this file: true, CHECK gone, its bodies). Nothing applied.';
  END IF;
  -- the C5 gate: no switch and no override
  IF NOT EXISTS (SELECT 1 FROM public.event_reminder_runs q WHERE q.started_at >= timestamptz '2026-12-20 19:07:00+00' AND q.outcome IN ('sent', 'partial') AND q.push_ok > 0) THEN
    RAISE EXCEPTION 'REFUSING (C5 gate): no event-reminder run since the #842 deploy (2026-12-20 19:07 UTC) has sent a push yet. Approvals stay locked. Nothing applied.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.weekend_digest_runs q WHERE q.mode = 'all' AND q.started_at >= timestamptz '2026-12-25 15:00:00+00' AND q.outcome IN ('sent', 'partial') AND q.push_ok > 0) THEN
    RAISE EXCEPTION 'REFUSING (C5 gate): the weekend digest of Friday 25 December 2026 (mode all, 17:03 Famagusta) has not sent a push yet. Approvals stay locked. Nothing applied.';
  END IF;
  PERFORM set_config('rev.ap_src', (SELECT p.prosrc FROM pg_proc p WHERE p.oid = v_ap), true);
  PERFORM set_config('rev.ap_acl', (SELECT coalesce(string_agg(x::text, ',' ORDER BY x::text), '') FROM pg_proc p, unnest(p.proacl) x WHERE p.oid = v_ap), true);
  PERFORM set_config('rev.rm_acl', (SELECT coalesce(string_agg(x::text, ',' ORDER BY x::text), '') FROM pg_proc p, unnest(p.proacl) x WHERE p.oid = v_rm), true);
  PERFORM set_config('rev.rs_acl', (SELECT coalesce(string_agg(x::text, ',' ORDER BY x::text), '') FROM pg_proc p, unnest(p.proacl) x WHERE p.oid = v_rs), true);
  PERFORM set_config('rev.qu_acl', (SELECT coalesce(string_agg(x::text, ',' ORDER BY x::text), '') FROM pg_proc p, unnest(p.proacl) x WHERE p.oid = v_qu), true);
  PERFORM set_config('rev.hi_acl', (SELECT coalesce(string_agg(x::text, ',' ORDER BY x::text), '') FROM pg_proc p, unnest(p.proacl) x WHERE p.oid = v_hi), true);
  PERFORM set_config('rev.ms_acl', (SELECT coalesce(string_agg(x::text, ',' ORDER BY x::text), '') FROM pg_proc p, unnest(p.proacl) x WHERE p.oid = v_ms), true);
END $pre$;

-- ─── 1. The lock opens (the ONLY place it does) ───────────────────────────────────────────────────────
ALTER TABLE public.event_admin_settings DROP CONSTRAINT IF EXISTS event_admin_settings_approvals_locked;
UPDATE public.event_admin_settings SET approvals_open = true, updated_at = now() WHERE id;

-- ─── 2. remove_event: a reason key, a note (Turkish + English for 'other'), the photo-move backstop ────────
DROP FUNCTION IF EXISTS public.remove_event(uuid, text, text, integer);
DROP FUNCTION IF EXISTS public.remove_event(uuid, text, text, integer, text, text);
-- remove: a live organiser event (cancelled + removed_by_admin: send-event-reminders already reacts to the status) or a submission.
-- p_version is required for a submission (the version the admin looked at); a live event has no version. Reason and notes: see the header of 20261312.
CREATE FUNCTION public.remove_event(p_id uuid, p_reason text, p_note text DEFAULT NULL, p_version integer DEFAULT NULL, p_note_tr text DEFAULT NULL, p_note_en text DEFAULT NULL)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE
  v_admin uuid := private.admin_gate();
  e public.events%ROWTYPE; s public.event_submissions%ROWTYPE;
  v_note text := nullif(btrim(coalesce(p_note, ''), E' \t\r\n'), '');
  v_tr text := nullif(btrim(coalesce(p_note_tr, ''), E' \t\r\n'), '');
  v_en text := nullif(btrim(coalesce(p_note_en, ''), E' \t\r\n'), '');
BEGIN
  -- reason: one of six keys. A preset needs a note; 'other' needs a Turkish AND an English note. Each at most 300 characters after trimming.
  IF p_reason IS NULL OR p_reason NOT IN ('spam', 'not_real', 'not_allowed', 'duplicate', 'poster_rules', 'other')
     OR char_length(coalesce(v_note, '')) > 300 OR char_length(coalesce(v_tr, '')) > 300 OR char_length(coalesce(v_en, '')) > 300
     OR (p_reason IS DISTINCT FROM 'other' AND v_note IS NULL)
     OR (p_reason IS NOT DISTINCT FROM 'other' AND (v_tr IS NULL OR v_en IS NULL)) THEN
    RAISE EXCEPTION 'BAD_ITEMS';
  END IF;
  SELECT * INTO e FROM public.events WHERE id = p_id AND source = 'organizer' FOR UPDATE;
  IF FOUND THEN
    IF e.removed_by_admin THEN RAISE EXCEPTION 'NOT_EDITABLE'; END IF;
    UPDATE public.events SET status = 'cancelled', removed_by_admin = true WHERE id = e.id;
    UPDATE public.event_submissions SET state = 'removed', reviewed_at = now() WHERE event_id = e.id AND kind = 'new';
    DELETE FROM public.event_submissions WHERE event_id = e.id AND kind = 'edit' AND state IN ('draft', 'pending', 'needs_fix');
    UPDATE public.content_reports SET status = 'actioned', resolved_at = now(), resolved_by = v_admin
     WHERE content_type = 'event' AND content_id = e.id AND status = 'pending';
    -- the photos go back to private: the admin client moves them first; this queued move is the backstop for the maintenance job
    INSERT INTO public.event_photo_moves (event_id, direction, reason) VALUES (e.id, 'to_private', 'cancelled');
    PERFORM private.log_event_review(e.id, NULL, v_admin, 'remove', jsonb_build_object('reason', p_reason, 'note', v_note, 'note_tr', v_tr, 'note_en', v_en));
    RETURN jsonb_build_object('author_id', e.organizer_id, 'kind', 'removed', 'title', e.title);
  END IF;
  SELECT * INTO s FROM public.event_submissions WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF s.state NOT IN ('pending', 'needs_fix', 'draft') THEN RAISE EXCEPTION 'NOT_EDITABLE'; END IF;
  IF p_version IS DISTINCT FROM s.version THEN RAISE EXCEPTION 'CHANGED_SINCE_REVIEW'; END IF;
  UPDATE public.event_submissions SET state = 'removed', reviewed_at = now(), last_touched_at = now() WHERE id = s.id;
  PERFORM private.log_event_review(s.event_id, s.id, v_admin, 'remove', jsonb_build_object('reason', p_reason, 'note', v_note, 'note_tr', v_tr, 'note_en', v_en));
  RETURN jsonb_build_object('author_id', private.notice_recipient(s.owner_place_id, s.author_id), 'kind', 'removed', 'title', s.title);
END
$f$;

-- ─── 3. restore_hidden_event: answers who to tell ────────────────────────────────────────────────────────
DROP FUNCTION IF EXISTS public.restore_hidden_event(uuid);
-- restore an event the reports hid: live again, the report count starts fresh (restored_at), the open reports are resolved; answers {author_id, kind, title} for the push
CREATE FUNCTION public.restore_hidden_event(p_event_id uuid)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE v_admin uuid := private.admin_gate(); e public.events%ROWTYPE;
BEGIN
  SELECT * INTO e FROM public.events WHERE id = p_event_id AND source = 'organizer' FOR UPDATE;
  IF NOT FOUND OR e.hidden_at IS NULL OR e.removed_by_admin OR e.status IS DISTINCT FROM 'approved' THEN RAISE EXCEPTION 'NOT_EDITABLE'; END IF;
  UPDATE public.events SET hidden_at = NULL, hidden_reason = NULL, restored_at = now(), restore_count = restore_count + 1 WHERE id = e.id;
  UPDATE public.content_reports SET status = 'dismissed', resolved_at = now(), resolved_by = v_admin
   WHERE content_type = 'event' AND content_id = e.id AND status = 'pending';
  INSERT INTO public.event_photo_moves (event_id, direction, reason) VALUES (e.id, 'to_public', 'restored');
  PERFORM private.log_event_review(e.id, NULL, v_admin, 'restore', '{}'::jsonb);
  -- who to tell: the same account a removal of a live event tells
  RETURN jsonb_build_object('author_id', e.organizer_id, 'kind', 'restored', 'title', e.title);
END
$f$;

REVOKE ALL ON FUNCTION public.remove_event(uuid, text, text, integer, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.remove_event(uuid, text, text, integer, text, text) TO authenticated;
REVOKE ALL ON FUNCTION public.restore_hidden_event(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.restore_hidden_event(uuid) TO authenticated;

-- ─── 4. The three read functions: 20261290's bodies plus the new keys (same signatures, CREATE OR REPLACE keeps the ACL) ───
-- the review queue: oldest first, partner and under-24-hours first; flags the admin screen shows. A resend carries the previous fix list (prev_fix_items, "changed" per item).
CREATE OR REPLACE FUNCTION public.admin_event_review_queue()
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
BEGIN
  PERFORM private.admin_gate();
  RETURN coalesce((SELECT jsonb_agg(q.j ORDER BY q.urgent DESC, q.submitted_at) FROM (
    SELECT s.submitted_at,
           (s.start_date < now() + interval '24 hours' OR coalesce(t.is_partner, false)) AS urgent,
           jsonb_build_object('id', s.id, 'kind', s.kind, 'state', s.state, 'event_id', s.event_id, 'author_id', s.author_id, 'title', s.title,
             'description', s.description, 'category', s.category, 'start_date', s.start_date, 'end_date', s.end_date, 'place_id', s.place_id,
             'venue_name', s.venue_name, 'latitude', s.latitude, 'longitude', s.longitude, 'venue_hint', s.venue_hint, 'is_free', s.is_free,
             'place_category', pl.category,
             'price_amount', s.price_amount, 'price_currency', s.price_currency, 'ticket_url', s.ticket_url, 'organizer_name', s.organizer_name,
             'performers', to_jsonb(s.performers), 'music_genre', s.music_genre,
             'photos', to_jsonb(s.photos), 'private_object_etags', to_jsonb(s.private_object_etags), 'version', s.version, 'submitted_at', s.submitted_at,
             'partner', coalesce(t.is_partner, false), 'starts_within_24h', s.start_date < now() + interval '24 hours',
             'banned', coalesce((SELECT p.ugc_banned_until > now() FROM public.profiles p WHERE p.id = s.author_id), false),
             'venue_linked_elsewhere', (s.place_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.place_members m WHERE m.place_id = s.place_id AND m.user_id IS DISTINCT FROM s.author_id)),
             'possible_duplicate', EXISTS (SELECT 1 FROM public.events e WHERE e.source = 'organizer' AND e.status = 'approved' AND e.id IS DISTINCT FROM s.event_id
                                              AND lower(e.title) = lower(s.title) AND e.start_date = s.start_date),
             'prev_fix_items', coalesce((SELECT jsonb_agg(i || jsonb_build_object('changed', CASE WHEN i ->> 'field' = 'other' THEN NULL
                                                                                                  ELSE private.event_field_hash(s, i ->> 'field') IS DISTINCT FROM (i ->> 'before_hash') END) ORDER BY o)
                                           FROM jsonb_array_elements(s.prev_fix_items) WITH ORDINALITY x(i, o)), '[]'::jsonb),
             'resent', jsonb_array_length(s.prev_fix_items) > 0,
             'last_fix_at', (SELECT l.at FROM public.event_review_log l WHERE l.submission_id = s.id AND l.action = 'fix' ORDER BY l.id DESC LIMIT 1),
             'last_fix_by_me', coalesce((SELECT l.actor IS NOT DISTINCT FROM auth.uid() FROM public.event_review_log l WHERE l.submission_id = s.id AND l.action = 'fix' ORDER BY l.id DESC LIMIT 1), false),
             'owner_place_name', (SELECT op.name FROM public.places op WHERE op.id = s.owner_place_id),
             'live', CASE WHEN s.kind = 'edit' THEN (SELECT jsonb_build_object('title', e.title, 'description', e.description, 'category', e.category,
                         'start_date', e.start_date, 'end_date', e.end_date, 'venue_name', e.location, 'venue_hint', e.venue_hint, 'is_free', e.is_free,
                         'price_amount', e.price_amount, 'price_currency', e.price_currency, 'ticket_url', e.ticket_url, 'images', to_jsonb(e.images),
                         'performers', to_jsonb(e.performers), 'music_genre', e.music_genre)
                         FROM public.events e WHERE e.id = s.event_id) END) AS j
      FROM public.event_submissions s
      LEFT JOIN public.place_event_terms t ON t.place_id = coalesce(s.owner_place_id, s.place_id)
      LEFT JOIN public.places pl ON pl.id = s.place_id
     WHERE s.state = 'pending') q), '[]'::jsonb);
END
$f$;

-- events hidden by reports, for the admin's restore list: the reasons people gave and how many, never who reported (no reporter id, no name,
-- no free text of a reporter). hide_count / restore_count say how often this event went round. Also the place, the organiser's name and how many are going.
CREATE OR REPLACE FUNCTION public.admin_hidden_events()
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
BEGIN
  PERFORM private.admin_gate();
  RETURN coalesce((SELECT jsonb_agg(q.j ORDER BY q.hidden_at DESC, q.id) FROM (
    SELECT e.id, e.hidden_at,
           jsonb_build_object('event_id', e.id, 'title', e.title, 'start_date', e.start_date, 'hidden_at', e.hidden_at, 'hidden_reason', e.hidden_reason,
             'hide_count', e.hide_count, 'restore_count', e.restore_count, 'organizer_id', e.organizer_id, 'owner_place_id', e.owner_place_id,
             'location', e.location, 'organizer_name', e.organizer_name,
             'owner_place_name', (SELECT op.name FROM public.places op WHERE op.id = e.owner_place_id),
             'going', (SELECT count(*)::int FROM public.event_going g WHERE g.event_id = e.id AND g.user_id IS DISTINCT FROM e.organizer_id),
             'report_count', (SELECT count(*)::int FROM public.content_reports r WHERE r.content_type = 'event' AND r.content_id = e.id
                                 AND r.created_at > coalesce(e.restored_at, '-infinity'::timestamptz)),
             'reasons', coalesce((SELECT jsonb_object_agg(g.reason, g.n) FROM (
                                    SELECT r.reason, count(*)::int AS n FROM public.content_reports r
                                     WHERE r.content_type = 'event' AND r.content_id = e.id AND r.created_at > coalesce(e.restored_at, '-infinity'::timestamptz)
                                     GROUP BY r.reason) g), '{}'::jsonb)) AS j
      FROM public.events e
     WHERE e.source = 'organizer' AND e.hidden_at IS NOT NULL AND e.status = 'approved') q), '[]'::jsonb);
END
$f$;

-- my_event_submissions: the caller's own open submissions and live / past events (a place's, for its CURRENT member); a removed row carries the removal reason and notes
CREATE OR REPLACE FUNCTION public.my_event_submissions()
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE v_uid uuid := auth.uid(); v_out jsonb;
BEGIN
  IF v_uid IS NULL OR public.is_anonymous_session() THEN RETURN '[]'::jsonb; END IF;
  SELECT coalesce(jsonb_agg(x.j ORDER BY x.sort_at DESC, x.id), '[]'::jsonb) INTO v_out FROM (
    SELECT s.id, coalesce(s.start_date, s.created_at) AS sort_at,
           jsonb_build_object('type', 'submission', 'id', s.id, 'kind', s.kind, 'state', s.state, 'event_id', s.event_id, 'title', s.title,
             'description', s.description, 'category', s.category, 'start_date', s.start_date, 'end_date', s.end_date, 'place_id', s.place_id,
             'venue_name', s.venue_name, 'latitude', s.latitude, 'longitude', s.longitude, 'venue_hint', s.venue_hint, 'is_free', s.is_free,
             'price_amount', s.price_amount, 'price_currency', s.price_currency, 'ticket_url', s.ticket_url, 'organizer_name', s.organizer_name,
             'poster_crop', s.poster_crop, 'performers', to_jsonb(s.performers), 'music_genre', s.music_genre, 'photos', to_jsonb(s.photos), 'version', s.version,
             'owner_place_id', s.owner_place_id, 'fix_items', s.fix_items, 'last_touched_at', s.last_touched_at, 'first_submitted_at', s.first_submitted_at,
             'copied_from', s.copied_from, 'admin_note', (SELECT l.detail ->> 'note' FROM public.event_review_log l WHERE l.submission_id = s.id AND l.action IN ('fix', 'remove') ORDER BY l.id DESC LIMIT 1),
             'admin_reason', CASE WHEN s.state = 'removed' THEN (SELECT l.detail ->> 'reason' FROM public.event_review_log l WHERE l.submission_id = s.id AND l.action = 'remove' ORDER BY l.id DESC LIMIT 1) END,
             'admin_note_tr', CASE WHEN s.state = 'removed' THEN (SELECT l.detail ->> 'note_tr' FROM public.event_review_log l WHERE l.submission_id = s.id AND l.action = 'remove' ORDER BY l.id DESC LIMIT 1) END,
             'admin_note_en', CASE WHEN s.state = 'removed' THEN (SELECT l.detail ->> 'note_en' FROM public.event_review_log l WHERE l.submission_id = s.id AND l.action = 'remove' ORDER BY l.id DESC LIMIT 1) END) AS j
      FROM public.event_submissions s
     WHERE private.row_accessible(v_uid, s.owner_place_id, s.author_id) AND s.state IN ('draft', 'pending', 'needs_fix', 'removed')
       -- a live event the admin removed shows once, as the event row below (its 'new' submission is the same thing)
       AND NOT (s.state = 'removed' AND s.kind = 'new' AND s.event_id IS NOT NULL)
    UNION ALL
    SELECT e.id, e.start_date,
           jsonb_build_object('type', 'event', 'id', e.id,
             'status', CASE WHEN e.removed_by_admin THEN 'removed' WHEN e.status = 'cancelled' THEN 'cancelled' WHEN e.hidden_at IS NOT NULL THEN 'hidden'
                            WHEN now() >= public.event_listed_until(e) THEN 'past' ELSE 'live' END,
             'title', e.title, 'description', e.description, 'category', e.category, 'start_date', e.start_date, 'end_date', e.end_date, 'place_id', e.place_id,
             'venue_name', e.location, 'latitude', e.latitude, 'longitude', e.longitude, 'venue_hint', e.venue_hint, 'is_free', e.is_free,
             'price_amount', e.price_amount, 'price_currency', e.price_currency, 'ticket_url', e.ticket_url, 'organizer_name', e.organizer_name,
             'poster_crop', e.poster_crop, 'performers', to_jsonb(e.performers), 'music_genre', e.music_genre, 'images', to_jsonb(e.images), 'owner_place_id', e.owner_place_id,
             'going', (SELECT public.event_going_count(e.id)),
             'edit_submission_id', (SELECT s2.id FROM public.event_submissions s2 WHERE s2.event_id = e.id AND s2.kind = 'edit' AND s2.state IN ('draft', 'pending', 'needs_fix')),
             'admin_note', CASE WHEN e.removed_by_admin THEN (SELECT l.detail ->> 'note' FROM public.event_review_log l WHERE l.event_id = e.id AND l.action = 'remove' ORDER BY l.id DESC LIMIT 1) END,
             'admin_reason', CASE WHEN e.removed_by_admin THEN (SELECT l.detail ->> 'reason' FROM public.event_review_log l WHERE l.event_id = e.id AND l.action = 'remove' ORDER BY l.id DESC LIMIT 1) END,
             'admin_note_tr', CASE WHEN e.removed_by_admin THEN (SELECT l.detail ->> 'note_tr' FROM public.event_review_log l WHERE l.event_id = e.id AND l.action = 'remove' ORDER BY l.id DESC LIMIT 1) END,
             'admin_note_en', CASE WHEN e.removed_by_admin THEN (SELECT l.detail ->> 'note_en' FROM public.event_review_log l WHERE l.event_id = e.id AND l.action = 'remove' ORDER BY l.id DESC LIMIT 1) END)
      FROM public.events e
     WHERE e.source = 'organizer' AND e.organizer_id IS NOT NULL AND private.row_accessible(v_uid, e.owner_place_id, e.organizer_id)
  ) x;
  RETURN v_out;
END
$f$;

-- ─── 5. Proof: bodies, attributes, ACLs, one function each, the lock, approve untouched ─────────────────────
DO $chk$
DECLARE
  v_rm oid := to_regprocedure('public.remove_event(uuid,text,text,integer,text,text)');
  v_rs oid := to_regprocedure('public.restore_hidden_event(uuid)');
  v_qu oid := to_regprocedure('public.admin_event_review_queue()');
  v_hi oid := to_regprocedure('public.admin_hidden_events()');
  v_ms oid := to_regprocedure('public.my_event_submissions()');
  v_ap oid := to_regprocedure('public.approve_event_submission(uuid,integer)');
  r record;
BEGIN
  IF v_rm IS NULL OR to_regprocedure('public.remove_event(uuid,text,text,integer)') IS NOT NULL
     OR (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'remove_event') IS DISTINCT FROM 1
     OR (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'restore_hidden_event') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'REVIEW: remove_event / restore_hidden_event is not exactly one function with the new signature.';
  END IF;
  IF (SELECT pg_get_function_arguments(v_rm)) IS DISTINCT FROM 'p_id uuid, p_reason text, p_note text DEFAULT NULL::text, p_version integer DEFAULT NULL::integer, p_note_tr text DEFAULT NULL::text, p_note_en text DEFAULT NULL::text' THEN
    RAISE EXCEPTION 'REVIEW: remove_event has the wrong arguments (%).', (SELECT pg_get_function_arguments(v_rm));
  END IF;
  FOR r IN SELECT * FROM (VALUES (v_rm, 'remove_event', 'rm', '3f23d30975f30cc9694fc53f03400197', 'v', 'jsonb'), (v_rs, 'restore_hidden_event', 'rs', 'f10d437e2e084b1e33309c3459e5b75b', 'v', 'jsonb'),
                                 (v_qu, 'admin_event_review_queue', 'qu', 'ecb3389e88cdcdb67b7730d9bd6aeb7e', 's', 'jsonb'), (v_hi, 'admin_hidden_events', 'hi', '4277487957f499f25be93273f25d2ab5', 's', 'jsonb'),
                                 (v_ms, 'my_event_submissions', 'ms', 'b98762544b51bf912150efe480edfb4b', 's', 'jsonb')) AS x(o, nm, k, md, vol, rt) LOOP
    IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = r.o) IS DISTINCT FROM r.md THEN
      RAISE EXCEPTION 'REVIEW: the installed % is not this file''s body (md5 %).', r.nm, (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = r.o);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = r.o AND p.prosecdef AND p.provolatile = r.vol::"char" AND p.prorettype = r.rt::regtype
                      AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql') AND pg_get_userbyid(p.proowner) = 'postgres'
                      AND array_to_string(p.proconfig, ',') = 'search_path=public, pg_temp') THEN
      RAISE EXCEPTION 'REVIEW: an attribute of % is wrong.', r.nm;
    END IF;
    IF (SELECT coalesce(string_agg(x::text, ',' ORDER BY x::text), '') FROM pg_proc p, unnest(p.proacl) x WHERE p.oid = r.o) IS DISTINCT FROM current_setting('rev.' || r.k || '_acl') THEN
      RAISE EXCEPTION 'REVIEW: the ACL of % is not what it was.', r.nm;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_proc p, aclexplode(p.proacl) a WHERE p.oid = r.o AND a.privilege_type = 'EXECUTE' AND (a.grantee = 0 OR pg_get_userbyid(a.grantee) = 'anon'))
       OR NOT has_function_privilege('authenticated', r.o, 'EXECUTE') OR has_function_privilege('anon', r.o, 'EXECUTE') THEN
      RAISE EXCEPTION 'REVIEW: EXECUTE on % is not authenticated-only.', r.nm;
    END IF;
  END LOOP;
  IF (SELECT p.prosrc FROM pg_proc p WHERE p.oid = v_ap) IS DISTINCT FROM current_setting('rev.ap_src')
     OR (SELECT coalesce(string_agg(x::text, ',' ORDER BY x::text), '') FROM pg_proc p, unnest(p.proacl) x WHERE p.oid = v_ap) IS DISTINCT FROM current_setting('rev.ap_acl')
     OR position('APPROVALS_LOCKED' IN (SELECT p.prosrc FROM pg_proc p WHERE p.oid = v_ap)) = 0 THEN
    RAISE EXCEPTION 'REVIEW: approve_event_submission changed.';
  END IF;
  IF (SELECT count(*) FROM public.event_admin_settings WHERE approvals_open IS TRUE) IS DISTINCT FROM 1
     OR EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid = 'public.event_admin_settings'::regclass AND c.conname = 'event_admin_settings_approvals_locked') THEN
    RAISE EXCEPTION 'REVIEW: the lock is not open (approvals_open true, CHECK gone).';
  END IF;
  RAISE NOTICE 'REVIEW: five bodies = this file''s; attributes and ACLs as before; one function each; approve_event_submission unchanged; the lock is open';
END $chk$;

-- ─── 6. Self-test (rolled back) ───────────────────────────────────────────────────────────────────────
-- verification:begin
DO $selftest$
DECLARE
  uAdm uuid := gen_random_uuid(); uAdm2 uuid := gen_random_uuid(); uOrg uuid := gen_random_uuid(); uOth uuid := gen_random_uuid(); uGo uuid := gen_random_uuid();
  evLive uuid := gen_random_uuid(); evHid uuid := gen_random_uuid(); subQ uuid := gen_random_uuid(); subR uuid := gen_random_uuid(); plc uuid := gen_random_uuid();
  v_ver integer; v_rolled boolean := false; v_err text; v_val text; r record;
  cl_adm text := json_build_object('sub', uAdm, 'role', 'authenticated')::text;
  cl_adm2 text := json_build_object('sub', uAdm2, 'role', 'authenticated')::text;
  cl_org text := json_build_object('sub', uOrg, 'role', 'authenticated')::text;
  cl_oth text := json_build_object('sub', uOth, 'role', 'authenticated')::text;
  cl_gadm text := json_build_object('sub', uAdm, 'role', 'authenticated', 'is_anonymous', true)::text;
  v_q text := 'SELECT x -> ''prev_fix_items'' -> 0 ->> ''changed'' FROM jsonb_array_elements(public.admin_event_review_queue()) x WHERE x ->> ''id'' = ';
BEGIN
  BEGIN
    PERFORM set_config('request.jwt.claims', '', true);
    EXECUTE 'SET LOCAL ROLE postgres';
    INSERT INTO auth.users (id, email, is_anonymous) VALUES
      (uAdm, 'selftest-review-' || uAdm::text || '@example.invalid', false), (uAdm2, 'selftest-review-' || uAdm2::text || '@example.invalid', false),
      (uOrg, 'selftest-review-' || uOrg::text || '@example.invalid', false), (uOth, 'selftest-review-' || uOth::text || '@example.invalid', false),
      (uGo, 'selftest-review-' || uGo::text || '@example.invalid', false);
    INSERT INTO public.profiles (id, role) VALUES (uAdm, 'customer'), (uAdm2, 'customer'), (uOrg, 'customer'), (uOth, 'customer'), (uGo, 'customer') ON CONFLICT (id) DO NOTHING;
    UPDATE public.profiles SET role = 'admin' WHERE id IN (uAdm, uAdm2);
    IF (SELECT count(*) FROM public.profiles WHERE id IN (uAdm, uAdm2, uOrg, uOth, uGo)) <> 5 OR (SELECT count(*) FROM public.profiles WHERE id IN (uAdm, uAdm2) AND role = 'admin') <> 2 THEN
      RAISE EXCEPTION 'REVIEW_SELFTEST: the fabricated accounts did not land';
    END IF;
    INSERT INTO public.places (id, category, name, region, status, submitted_by) VALUES (plc, 'museum', 'Zz review selftest place', 'nicosia', 'active', uAdm);
    INSERT INTO public.events (id, organizer_id, organizer_name, title, start_date, status, source, location) VALUES
      (evLive, uOrg, 'zz', 'zz review selftest live', now() + interval '3 days', 'approved', 'organizer', 'Zz hall');
    INSERT INTO public.events (id, organizer_id, organizer_name, title, start_date, status, source, location, hidden_at, hidden_reason, owner_place_id) VALUES
      (evHid, uOrg, 'zz organiser', 'zz review selftest hidden', now() + interval '3 days', 'approved', 'organizer', 'Zz hall two', now(), 'auto_reports', plc);
    INSERT INTO public.event_going (user_id, event_id) VALUES (uOrg, evHid), (uGo, evHid);
    INSERT INTO public.event_submissions (id, author_id, kind, state, title, owner_place_id) VALUES (subQ, uOrg, 'new', 'pending', 'zz title one', plc);
    INSERT INTO public.event_submissions (id, author_id, kind, state, title) VALUES (subR, uOrg, 'new', 'pending', 'zz review selftest submission');
    UPDATE public.event_submissions s SET prev_fix_items = jsonb_build_array(
      jsonb_build_object('field', 'title', 'reason_key', 'unclear', 'note', NULL, 'before_hash', private.event_field_hash(s, 'title')),
      jsonb_build_object('field', 'other', 'reason_key', 'other', 'note', NULL, 'before_hash', 'x')) WHERE s.id = subQ;
    INSERT INTO public.event_review_log (submission_id, actor, action) VALUES (subQ, uAdm, 'fix');
    SELECT version INTO v_ver FROM public.event_submissions WHERE id = subR;
    FOR r IN
      SELECT * FROM (VALUES
        (1,  'customer cannot remove'::text,                     cl_oth,  'authenticated'::text, format('SELECT public.remove_event(%L, ''spam'', ''x'')::text', evLive), 'ADMIN_ONLY'::text, NULL::text),
        (2,  'guest claim on the admin id cannot remove',        cl_gadm, 'authenticated', format('SELECT public.remove_event(%L, ''spam'', ''x'')::text', evLive), 'ADMIN_ONLY', NULL),
        (3,  'anon cannot remove (no EXECUTE)',                  '',      'anon',          format('SELECT public.remove_event(%L, ''spam'', ''x'')::text', evLive), 'permission denied', NULL),
        (4,  'customer cannot restore',                          cl_oth,  'authenticated', format('SELECT public.restore_hidden_event(%L)::text', evHid), 'ADMIN_ONLY', NULL),
        (5,  'guest claim on the admin id cannot restore',       cl_gadm, 'authenticated', format('SELECT public.restore_hidden_event(%L)::text', evHid), 'ADMIN_ONLY', NULL),
        (6,  'anon cannot restore (no EXECUTE)',                 '',      'anon',          format('SELECT public.restore_hidden_event(%L)::text', evHid), 'permission denied', NULL),
        (7,  'customer cannot read the queue',                   cl_oth,  'authenticated', 'SELECT public.admin_event_review_queue()::text', 'ADMIN_ONLY', NULL),
        (8,  'guest claim on the admin id cannot read the queue', cl_gadm, 'authenticated', 'SELECT public.admin_event_review_queue()::text', 'ADMIN_ONLY', NULL),
        (9,  'anon cannot read the queue (no EXECUTE)',          '',      'anon',          'SELECT public.admin_event_review_queue()::text', 'permission denied', NULL),
        (10, 'customer cannot read the hidden list',             cl_oth,  'authenticated', 'SELECT public.admin_hidden_events()::text', 'ADMIN_ONLY', NULL),
        (11, 'guest claim on the admin id cannot read the hidden list', cl_gadm, 'authenticated', 'SELECT public.admin_hidden_events()::text', 'ADMIN_ONLY', NULL),
        (12, 'anon cannot read the hidden list (no EXECUTE)',    '',      'anon',          'SELECT public.admin_hidden_events()::text', 'permission denied', NULL),
        (13, 'customer cannot approve',                          cl_oth,  'authenticated', format('SELECT public.approve_event_submission(%L, 1)::text', subQ), 'ADMIN_ONLY', NULL),
        (14, 'POSITIVE: the admin reads the queue',              cl_adm,  'authenticated', 'SELECT jsonb_typeof(public.admin_event_review_queue())', NULL, 'array'),
        (15, 'POSITIVE: the admin reads the hidden list: location / organiser / place / going (organiser not counted)', cl_adm, 'authenticated',
             format('SELECT concat_ws(''/'', x ->> ''location'', x ->> ''organizer_name'', x ->> ''owner_place_name'', x ->> ''going'') FROM jsonb_array_elements(public.admin_hidden_events()) x WHERE x ->> ''event_id'' = %L', evHid::text),
             NULL, 'Zz hall two/zz organiser/Zz review selftest place/1'),
        (16, 'a preset without a note is refused',              cl_adm,  'authenticated', format('SELECT public.remove_event(%L, ''spam'')::text', evLive), 'BAD_ITEMS', NULL),
        (17, 'a preset with a blank note is refused',           cl_adm,  'authenticated', format('SELECT public.remove_event(%L, ''spam'', E'' \t '')::text', evLive), 'BAD_ITEMS', NULL),
        (18, 'other without the English note is refused',       cl_adm,  'authenticated', format('SELECT public.remove_event(%L, ''other'', NULL, NULL, ''turkce'', NULL)::text', evLive), 'BAD_ITEMS', NULL),
        (19, 'other with a blank English note is refused',      cl_adm,  'authenticated', format('SELECT public.remove_event(%L, ''other'', NULL, NULL, ''turkce'', ''  '')::text', evLive), 'BAD_ITEMS', NULL),
        (20, 'an unknown reason is refused',                    cl_adm,  'authenticated', format('SELECT public.remove_event(%L, ''because'', ''x'')::text', evLive), 'BAD_ITEMS', NULL),
        (21, 'a 301-character note is refused',                 cl_adm,  'authenticated', format('SELECT public.remove_event(%L, ''spam'', repeat(''x'', 301))::text', evLive), 'BAD_ITEMS', NULL),
        (22, 'none of the refusals changed the live event',     '',      'postgres',      format('SELECT status || ''/'' || removed_by_admin::text FROM public.events WHERE id = %L', evLive), NULL, 'approved/false'),
        (23, 'POSITIVE: a valid removal of the live event names the organiser', cl_adm, 'authenticated', format('SELECT public.remove_event(%L, ''spam'', ''  spammy  '')::jsonb ->> ''author_id''', evLive), NULL, uOrg::text),
        (24, 'the backstop photo move is queued (to_private, cancelled)', '', 'postgres',     format('SELECT count(*)::text FROM public.event_photo_moves WHERE event_id = %L AND direction = ''to_private'' AND reason = ''cancelled''', evLive), NULL, '1'),
        (25, 'the organiser reads the reason and the trimmed note of that event', cl_org, 'authenticated',
             format('SELECT (x ->> ''admin_reason'') || ''/'' || (x ->> ''admin_note'') FROM jsonb_array_elements(public.my_event_submissions()) x WHERE x ->> ''id'' = %L', evLive::text), NULL, 'spam/spammy'),
        (26, 'another customer does not see that event or its reason', cl_oth, 'authenticated',
             format('SELECT count(*)::text FROM jsonb_array_elements(public.my_event_submissions()) x WHERE x ->> ''id'' = %L OR x ->> ''admin_reason'' IS NOT NULL', evLive::text), NULL, '0'),
        (27, 'removing it again is refused',                    cl_adm,  'authenticated', format('SELECT public.remove_event(%L, ''spam'', ''x'')::text', evLive), 'NOT_EDITABLE', NULL),
        (28, 'POSITIVE: a pending submission removed as other with both notes', cl_adm, 'authenticated', format('SELECT public.remove_event(%L, ''other'', NULL, %s, ''turkce not'', ''english note'')::jsonb ->> ''kind''', subR, v_ver), NULL, 'removed'),
        (29, 'the organiser reads reason other + the Turkish and English notes', cl_org, 'authenticated',
             format('SELECT concat_ws(''/'', x ->> ''admin_reason'', x ->> ''admin_note_tr'', x ->> ''admin_note_en'') FROM jsonb_array_elements(public.my_event_submissions()) x WHERE x ->> ''id'' = %L', subR::text), NULL, 'other/turkce not/english note'),
        (30, 'another customer reads none of it',               cl_oth,  'authenticated', 'SELECT count(*)::text FROM jsonb_array_elements(public.my_event_submissions()) x', NULL, '0'),
        (31, 'POSITIVE: restore names the organiser',           cl_adm,  'authenticated', format('SELECT concat_ws(''/'', j ->> ''kind'', j ->> ''author_id'') FROM (SELECT public.restore_hidden_event(%L) j) z', evHid), NULL, 'restored/' || uOrg::text),
        (32, 'restoring again is refused (no longer hidden)',   cl_adm,  'authenticated', format('SELECT public.restore_hidden_event(%L)::text', evHid), 'NOT_EDITABLE', NULL),
        (33, 'queue: an unchanged field reads changed = false', cl_adm,  'authenticated', v_q || quote_literal(subQ::text), NULL, 'false'),
        (34, 'the field is changed',                            '',      'postgres',      format('WITH u AS (UPDATE public.event_submissions SET title = ''zz title two'' WHERE id = %L RETURNING 1) SELECT count(*)::text FROM u', subQ), NULL, '1'),
        (35, 'queue: the changed field reads changed = true',   cl_adm,  'authenticated', v_q || quote_literal(subQ::text), NULL, 'true'),
        (36, 'the field is changed back',                       '',      'postgres',      format('WITH u AS (UPDATE public.event_submissions SET title = ''zz title one'' WHERE id = %L RETURNING 1) SELECT count(*)::text FROM u', subQ), NULL, '1'),
        (37, 'queue: changed back reads changed = false',       cl_adm,  'authenticated', v_q || quote_literal(subQ::text), NULL, 'false'),
        (38, 'queue: the free-text item reads changed = null',  cl_adm,  'authenticated', replace(v_q, '-> 0 ->>', '-> 1 ->') || quote_literal(subQ::text), NULL, 'null'),
        (39, 'queue: resent / last fix by me / place name (the admin who asked)', cl_adm, 'authenticated',
             format('SELECT concat_ws(''/'', x ->> ''resent'', x ->> ''last_fix_by_me'', ((x ->> ''last_fix_at'') IS NOT NULL)::text, x ->> ''owner_place_name'') FROM jsonb_array_elements(public.admin_event_review_queue()) x WHERE x ->> ''id'' = %L', subQ::text),
             NULL, 'true/true/true/Zz review selftest place'),
        (40, 'queue: another admin sees last fix by me = false', cl_adm2, 'authenticated',
             format('SELECT x ->> ''last_fix_by_me'' FROM jsonb_array_elements(public.admin_event_review_queue()) x WHERE x ->> ''id'' = %L', subQ::text), NULL, 'false'),
        (41, 'approve no longer says APPROVALS_LOCKED: an unknown id reaches NOT_FOUND', cl_adm, 'authenticated', format('SELECT public.approve_event_submission(%L, 1)::text', gen_random_uuid()), 'NOT_FOUND', NULL),
        (42, 'approve reaches its version check on a real submission', cl_adm, 'authenticated', format('SELECT public.approve_event_submission(%L, 999)::text', subQ), 'CHANGED_SINCE_REVIEW', NULL)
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
          RAISE EXCEPTION 'REVIEW_SELFTEST: case % (%) answered %, expected a refusal with %', r.n, r.lbl, coalesce(v_err, 'no error (' || coalesce(v_val, 'null') || ')'), r.werr;
        END IF;
      ELSIF v_err IS NOT NULL OR v_val IS DISTINCT FROM r.wval THEN
        RAISE EXCEPTION 'REVIEW_SELFTEST: case % (%) answered %, expected %', r.n, r.lbl, coalesce(v_err, coalesce(v_val, 'null')), r.wval;
      END IF;
    END LOOP;
    RAISE NOTICE 'REVIEW_SELFTEST: 42 cases passed (customer, guest and anon refused on the admin RPCs with an admin as control; remove contract; reason shown to the organiser only; restore names the organiser; queue changed flags; approve past the lock)';
    RAISE EXCEPTION 'review selftest sentinel' USING ERRCODE = 'AD001';
  EXCEPTION WHEN SQLSTATE 'AD001' THEN v_rolled := true;
  END;
  IF NOT v_rolled THEN RAISE EXCEPTION 'REVIEW_SELFTEST: the sentinel did not fire'; END IF;
  IF EXISTS (SELECT 1 FROM auth.users WHERE id IN (uAdm, uAdm2, uOrg, uOth, uGo)) OR EXISTS (SELECT 1 FROM public.events WHERE id IN (evLive, evHid))
     OR EXISTS (SELECT 1 FROM public.event_review_log WHERE actor IN (uAdm, uAdm2)) OR EXISTS (SELECT 1 FROM public.event_photo_moves WHERE event_id IN (evLive, evHid)) THEN
    RAISE EXCEPTION 'REVIEW_SELFTEST: the self-test did not roll back (a fabricated row remains)';
  END IF;
  IF (SELECT count(*) FROM public.event_admin_settings WHERE approvals_open IS TRUE) IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'REVIEW_SELFTEST: the lock is not open after the self-test';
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
VALUES ('20261312_events_organiser_review.sql', '6d36d995b4f9b5053455bad479363ae0320613936afbb2323fa71247619cb14f')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

NOTIFY pgrst, 'reload schema';
