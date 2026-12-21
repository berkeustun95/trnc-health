-- ═══════════════════════════════════════════════════════════════════════════
-- 20261313 — UNDO of 20261312 (Events organiser, admin review: the lock, removal reasons, restore answer, the previous fix list)
-- ═══════════════════════════════════════════════════════════════════════════
-- ledger:undo-of 20261312_events_organiser_review.sql
--
-- ⚠ HELD: NEVER APPLIED, NOT PART OF A RELEASE. Written and kept so that taking 20261312 back out is ONE approval. Apply it only on Berke's explicit go.
--
-- WHAT IT DOES: approvals_open goes back to false and the CHECK event_admin_settings_approvals_locked (NOT approvals_open) is added again; public.remove_event (6 arguments) and
--   public.restore_hidden_event (jsonb) are dropped and 20261290's remove_event(uuid, text, text, integer) and restore_hidden_event(uuid) (void) are created again; admin_event_review_queue,
--   admin_hidden_events and my_event_submissions are put back to 20261290's bodies; the ledger row of 20261312 is deleted in the same transaction (so 20261312 can be applied again).
--   md5(prosrc), owner, attributes and EXECUTE privileges (authenticated only, no PUBLIC, no anon) are asserted before and after. Events and submissions already approved while the lock was open
--   are NOT touched (approving again is simply locked again). Log rows written by remove_event keep their note_tr / note_en keys as plain data.
-- WHO CAN DO WHAT AFTER IT: as before 20261312: approve_event_submission raises APPROVALS_LOCKED for everyone; the 4-argument remove_event takes any key of 2 to 40 lowercase letters / underscores and an optional note;
--   restore_hidden_event answers nothing; the queue has no prev_fix_items; my_event_submissions has no admin_reason / admin_note_tr / admin_note_en.
-- IT REFUSES (nothing applied) unless: 20261312 is in the ledger; the five live bodies are exactly the ones 20261312 installed (a later change is never overwritten); the attributes and privileges are the
--   ones this file expects; remove_event and restore_hidden_event are one function each; the lock is open (true, CHECK absent).
-- ORDER: apply this file FIRST, then 20261309 (limits), then 20261291 (the undo of 20261290). 20261291 does not know the 6-argument remove_event: run first, it leaves it behind as an orphan.
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $pre$
DECLARE
  v_rm oid := to_regprocedure('public.remove_event(uuid,text,text,integer,text,text)');
  v_rs oid := to_regprocedure('public.restore_hidden_event(uuid)');
  v_qu oid := to_regprocedure('public.admin_event_review_queue()');
  v_hi oid := to_regprocedure('public.admin_hidden_events()');
  v_ms oid := to_regprocedure('public.my_event_submissions()');
  r record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261312_events_organiser_review.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261312_events_organiser_review.sql is not recorded in the ledger, there is nothing to undo. Nothing applied.';
  END IF;
  IF v_rm IS NULL OR v_rs IS NULL OR v_qu IS NULL OR v_hi IS NULL OR v_ms IS NULL OR to_regprocedure('public.remove_event(uuid,text,text,integer)') IS NOT NULL
     OR to_regclass('public.event_admin_settings') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: one of the five functions is missing, or the old 4-argument remove_event is still there (partly undone, or 20261291 ran first?). Nothing applied.';
  END IF;
  IF (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'remove_event') IS DISTINCT FROM 1
     OR (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'restore_hidden_event') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'REFUSING: remove_event or restore_hidden_event is not exactly one function. Nothing applied.';
  END IF;
  FOR r IN SELECT * FROM (VALUES (v_rm, 'remove_event', 'rm', '3f23d30975f30cc9694fc53f03400197', 'v', 'jsonb'), (v_rs, 'restore_hidden_event', 'rs', 'f10d437e2e084b1e33309c3459e5b75b', 'v', 'jsonb'),
                                 (v_qu, 'admin_event_review_queue', 'qu', 'ecb3389e88cdcdb67b7730d9bd6aeb7e', 's', 'jsonb'), (v_hi, 'admin_hidden_events', 'hi', '4277487957f499f25be93273f25d2ab5', 's', 'jsonb'),
                                 (v_ms, 'my_event_submissions', 'ms', 'b98762544b51bf912150efe480edfb4b', 's', 'jsonb')) AS x(o, nm, k, md, vol, rt) LOOP
    IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = r.o) IS DISTINCT FROM r.md THEN
      RAISE EXCEPTION 'REFUSING: the live body of public.% is not the one 20261312 installed (changed since, or already restored). Nothing applied.', r.nm;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = r.o AND p.prosecdef AND p.provolatile = r.vol::"char" AND p.prorettype = r.rt::regtype
                      AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql') AND pg_get_userbyid(p.proowner) = 'postgres'
                      AND array_to_string(p.proconfig, ',') = 'search_path=public, pg_temp') THEN
      RAISE EXCEPTION 'REFUSING: public.% is not SECURITY DEFINER / the expected volatility / return type / plpgsql / owned by postgres / search_path public, pg_temp. Nothing applied.', r.nm;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_proc p, aclexplode(p.proacl) a WHERE p.oid = r.o AND a.privilege_type = 'EXECUTE' AND (a.grantee = 0 OR pg_get_userbyid(a.grantee) = 'anon'))
       OR NOT has_function_privilege('authenticated', r.o, 'EXECUTE') THEN
      RAISE EXCEPTION 'REFUSING: EXECUTE on public.% is not authenticated-only. Nothing applied.', r.nm;
    END IF;
    PERFORM set_config('rev.' || r.k || '_acl', (SELECT coalesce(string_agg(x::text, ',' ORDER BY x::text), '') FROM pg_proc p, unnest(p.proacl) x WHERE p.oid = r.o), true);
  END LOOP;
  IF (SELECT count(*) FROM public.event_admin_settings) IS DISTINCT FROM 1
     OR (SELECT s.approvals_open FROM public.event_admin_settings s WHERE s.id) IS DISTINCT FROM true
     OR EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid = 'public.event_admin_settings'::regclass AND c.conname = 'event_admin_settings_approvals_locked') THEN
    RAISE EXCEPTION 'REFUSING: the lock is not open (approvals_open true, CHECK absent), there is nothing to close. Nothing applied.';
  END IF;
END $pre$;

-- the lock closes: false first, then the CHECK that holds it
UPDATE public.event_admin_settings SET approvals_open = false, updated_at = now() WHERE id;
ALTER TABLE public.event_admin_settings ADD CONSTRAINT event_admin_settings_approvals_locked CHECK (NOT approvals_open);

DROP FUNCTION public.remove_event(uuid, text, text, integer, text, text);
DROP FUNCTION public.restore_hidden_event(uuid);

CREATE OR REPLACE FUNCTION public.remove_event(p_id uuid, p_reason text, p_note text DEFAULT NULL, p_version integer DEFAULT NULL)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE
  v_admin uuid := private.admin_gate();
  e public.events%ROWTYPE; s public.event_submissions%ROWTYPE;
BEGIN
  IF p_reason IS NULL OR p_reason !~ '^[a-z_]{2,40}$' OR char_length(coalesce(p_note, '')) > 300 THEN RAISE EXCEPTION 'BAD_ITEMS'; END IF;
  SELECT * INTO e FROM public.events WHERE id = p_id AND source = 'organizer' FOR UPDATE;
  IF FOUND THEN
    IF e.removed_by_admin THEN RAISE EXCEPTION 'NOT_EDITABLE'; END IF;
    UPDATE public.events SET status = 'cancelled', removed_by_admin = true WHERE id = e.id;
    UPDATE public.event_submissions SET state = 'removed', reviewed_at = now() WHERE event_id = e.id AND kind = 'new';
    DELETE FROM public.event_submissions WHERE event_id = e.id AND kind = 'edit' AND state IN ('draft', 'pending', 'needs_fix');
    UPDATE public.content_reports SET status = 'actioned', resolved_at = now(), resolved_by = v_admin
     WHERE content_type = 'event' AND content_id = e.id AND status = 'pending';
    PERFORM private.log_event_review(e.id, NULL, v_admin, 'remove', jsonb_build_object('reason', p_reason, 'note', nullif(p_note, '')));
    RETURN jsonb_build_object('author_id', e.organizer_id, 'kind', 'removed', 'title', e.title);
  END IF;
  SELECT * INTO s FROM public.event_submissions WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF s.state NOT IN ('pending', 'needs_fix', 'draft') THEN RAISE EXCEPTION 'NOT_EDITABLE'; END IF;
  IF p_version IS DISTINCT FROM s.version THEN RAISE EXCEPTION 'CHANGED_SINCE_REVIEW'; END IF;
  UPDATE public.event_submissions SET state = 'removed', reviewed_at = now(), last_touched_at = now() WHERE id = s.id;
  PERFORM private.log_event_review(s.event_id, s.id, v_admin, 'remove', jsonb_build_object('reason', p_reason, 'note', nullif(p_note, '')));
  RETURN jsonb_build_object('author_id', private.notice_recipient(s.owner_place_id, s.author_id), 'kind', 'removed', 'title', s.title);
END
$f$;

CREATE OR REPLACE FUNCTION public.restore_hidden_event(p_event_id uuid)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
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
END
$f$;

REVOKE ALL ON FUNCTION public.remove_event(uuid, text, text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.remove_event(uuid, text, text, integer) TO authenticated;
REVOKE ALL ON FUNCTION public.restore_hidden_event(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.restore_hidden_event(uuid) TO authenticated;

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

CREATE OR REPLACE FUNCTION public.admin_hidden_events()
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
BEGIN
  PERFORM private.admin_gate();
  RETURN coalesce((SELECT jsonb_agg(q.j ORDER BY q.hidden_at DESC, q.id) FROM (
    SELECT e.id, e.hidden_at,
           jsonb_build_object('event_id', e.id, 'title', e.title, 'start_date', e.start_date, 'hidden_at', e.hidden_at, 'hidden_reason', e.hidden_reason,
             'hide_count', e.hide_count, 'restore_count', e.restore_count, 'organizer_id', e.organizer_id, 'owner_place_id', e.owner_place_id,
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
             'copied_from', s.copied_from, 'admin_note', (SELECT l.detail ->> 'note' FROM public.event_review_log l WHERE l.submission_id = s.id AND l.action IN ('fix', 'remove') ORDER BY l.id DESC LIMIT 1)) AS j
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
             'admin_note', CASE WHEN e.removed_by_admin THEN (SELECT l.detail ->> 'note' FROM public.event_review_log l WHERE l.event_id = e.id AND l.action = 'remove' ORDER BY l.id DESC LIMIT 1) END)
      FROM public.events e
     WHERE e.source = 'organizer' AND e.organizer_id IS NOT NULL AND private.row_accessible(v_uid, e.owner_place_id, e.organizer_id)
  ) x;
  RETURN v_out;
END
$f$;

-- verification:begin
DO $chk$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES (to_regprocedure('public.remove_event(uuid,text,text,integer)'), 'remove_event', 'rm', '3ca2a5614f4b5ffc009bd8f9251b3ecb', 'v', 'jsonb'),
                                 (to_regprocedure('public.restore_hidden_event(uuid)'), 'restore_hidden_event', 'rs', 'bbda0d5d719b986e16ab5b4634236681', 'v', 'void'),
                                 (to_regprocedure('public.admin_event_review_queue()'), 'admin_event_review_queue', 'qu', '73c14954d219d8a900ba74e3f6998015', 's', 'jsonb'),
                                 (to_regprocedure('public.admin_hidden_events()'), 'admin_hidden_events', 'hi', 'b27d706cd06b515f035f20abfa9114b1', 's', 'jsonb'),
                                 (to_regprocedure('public.my_event_submissions()'), 'my_event_submissions', 'ms', '0cf45f07d97b02c533ff02a4dc0ec13d', 's', 'jsonb')) AS x(o, nm, k, md, vol, rt) LOOP
    IF r.o IS NULL OR (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = r.o) IS DISTINCT FROM r.md THEN
      RAISE EXCEPTION 'UNDO_REVIEW: the restored % does not hash to 20261290''s.', r.nm;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = r.o AND p.prosecdef AND p.provolatile = r.vol::"char" AND p.prorettype = r.rt::regtype
                      AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql') AND pg_get_userbyid(p.proowner) = 'postgres'
                      AND array_to_string(p.proconfig, ',') = 'search_path=public, pg_temp') THEN
      RAISE EXCEPTION 'UNDO_REVIEW: an attribute of % changed.', r.nm;
    END IF;
    IF (SELECT coalesce(string_agg(x::text, ',' ORDER BY x::text), '') FROM pg_proc p, unnest(p.proacl) x WHERE p.oid = r.o) IS DISTINCT FROM current_setting('rev.' || r.k || '_acl')
       OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(p.proacl) a WHERE p.oid = r.o AND a.privilege_type = 'EXECUTE' AND (a.grantee = 0 OR pg_get_userbyid(a.grantee) = 'anon'))
       OR NOT has_function_privilege('authenticated', r.o, 'EXECUTE') THEN
      RAISE EXCEPTION 'UNDO_REVIEW: the EXECUTE privileges of % changed.', r.nm;
    END IF;
  END LOOP;
  IF to_regprocedure('public.remove_event(uuid,text,text,integer,text,text)') IS NOT NULL
     OR (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('remove_event', 'restore_hidden_event')) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'UNDO_REVIEW: remove_event / restore_hidden_event are not one function each with 20261290''s signatures.';
  END IF;
  IF (SELECT count(*) FROM public.event_admin_settings WHERE approvals_open IS FALSE) IS DISTINCT FROM 1
     OR NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid = 'public.event_admin_settings'::regclass AND c.conname = 'event_admin_settings_approvals_locked'
                     AND pg_get_constraintdef(c.oid) = 'CHECK ((NOT approvals_open))' AND c.convalidated) THEN
    RAISE EXCEPTION 'UNDO_REVIEW: the lock is not closed (approvals_open false with its CHECK).';
  END IF;
END $chk$;
-- verification:end

DELETE FROM public.schema_migrations_applied WHERE filename = '20261312_events_organiser_review.sql';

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
VALUES ('20261313_undo_events_organiser_review.sql', '263cefb8e946b945575a493e87e8afe33a17121e2781d1d82a85ec7630fcecbc')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

NOTIFY pgrst, 'reload schema';
