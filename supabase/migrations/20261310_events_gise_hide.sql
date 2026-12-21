-- ═══════════════════════════════════════════════════════════════════════════════════════════════════
-- 20261310 — Events 2C, database part: a Gişe event can be HIDDEN (not rejected, not cancelled), by hand or by itself when its page is gone
-- ═══════════════════════════════════════════════════════════════════════════════════════════════════
--
-- WHAT THIS FILE DOES (Berke's answers of 20 Dec 2026: storage B, views B, "İptal edildi", the note and the push texts)
--   1. A hide of a Gişe Kıbrıs event is stored in events.hidden_at / events.hidden_reason (columns since 20261290), status STAYS 'approved'.
--      hidden_reason: ADA-GIZLE|<kind>|<ISO time, UTC, ms, Z>|<by>      kind: iptal | ertelendi | diger (by hand) | sayfa_yok | gise_iptal (by ADA)
--                                                                   by:   the admin's uuid, or the word auto
--      A moved legacy hide keeps its exact legacy text ('Left Gişe feed, hidden 15 Dec' / 'Gişe page gone, hidden 17 Dec').
--      The read rule of 20261290 (events_select: hidden_at IS NULL) already keeps a hidden row away from every app version, old ones included.
--      "Counts as cancelled" = status 'cancelled' (organiser) OR a Gişe event hidden with kind iptal / gise_iptal. "Rejected" from now on means
--      only an organiser event Berke turned down.
--   2. The server switch public.gise_hide_settings (one row, live = false, live_since NULL). While live is false ADA hides NOTHING by itself, the
--      Gidiyorum list and the shared page show no hidden row, and private.event_off_sale keeps today's 20-hour rule. The switch is flipped by a LATER
--      migration (not this file). Hand hides (admin_hide_event) work regardless of the switch.
--   3. The MOVE: upcoming Gişe events that are status 'rejected' with a recognised hide reason (ADA-GIZLE|… or the two legacy texts) become
--      status 'approved' + hidden_at + hidden_reason (= the old rejection_reason), rejection_reason NULL. Past hides stay as they are. The moved ids
--      are kept in private.gise_hide_moved so 20261311 reverses EXACTLY those rows. Nothing is printed: no ids, no counts.
--   4. Admin RPCs: admin_hide_event(uuid, text), admin_show_event(uuid), admin_gise_hidden_events(text). Each writes a private.admin_audit row
--      (20261270 pattern). Admin (not a guest) only.
--   5. my_event_plans_v2() (a NEW function; my_event_plans() is untouched) and event_public_card(uuid) (DROP + CREATE: one column appended, `hidden`).
--   6. private.event_off_sale(e): switch on -> true only for "counts as cancelled"; switch off -> today's body, unchanged.
--   7. private.gise_feed_absence + private.gise_admin_notices + public.gise_feed_record(...): the daily feed job reports which ids it saw and what a page
--      check said about the absent ones; ADA counts each absence once per run and hides only on the rule below. service_role only. A dry run writes nothing.
--   8. event_reminder_sends_kind_check gains 'plan_check'; public.event_reminder_gise_state() and public.event_reminder_gise_mark_sent(uuid[]) are the
--      only things send-event-reminders needs from the database for 2C (service_role only).
--
-- THE AUTO-HIDE RULE (public.gise_feed_record; every other case only leaves a note for Berke)
--   absent from today's feed + the page check answered "gone" on TWO reads + this is the event's second or later missed RUN (a run key is the UTC date plus
--   am / pm, so the 04:15 and the 16:15 job each count once; a second call in the same slot counts nothing)         -> hide, kind sayfa_yok
--   absent from today's feed + the page carries "isCancelled": true (verdict cancelled)                                  -> hide, kind gise_iptal
--   verdict live, unknown, or gone read once only                                                                       -> nothing, only a note
--   At most 5 auto-hides per run and at most 25% of the upcoming visible Gişe events (rounded down); the rest wait for the next run and a cap_stopped note
--   is queued. An event hidden by ADA (|auto) comes back by itself the next time it is in the feed; a hand hide never does. Only while the switch is on
--   and only when p_dry is false does anything get written; a dry run (and every run while the switch is off) computes in a subtransaction and rolls it back.
--
-- WHO CAN READ / WRITE WHAT AFTER THIS FILE (plain English)
--   gise_hide_settings        RLS on, ZERO policies, no privilege for PUBLIC / anon / authenticated / service_role: only the owner and the SECURITY DEFINER
--                             functions below read it. A customer, a guest, the anon key and even the service key cannot read or change it directly.
--   private.gise_feed_absence / gise_admin_notices / gise_hide_moved
--                             RLS on, ZERO policies, no privilege for anyone but the owner. Reached only through the functions below.
--   admin_hide_event / admin_show_event / admin_gise_hidden_events
--                             EXECUTE: authenticated only; inside, a real (non-guest) admin is required (NOT_ALLOWED otherwise). A customer, a guest and the
--                             anon key are refused; an admin may hide / show only Gişe events (never an organiser event: NOT_HIDEABLE).
--   my_event_plans_v2()       EXECUTE: authenticated only (like my_event_plans); a guest or a signed-out caller gets nothing; each person sees their own plans only.
--   event_public_card(uuid)   the same grantees as before (restored exactly); a hidden Gişe event is shown only while the switch is on.
--   gise_feed_record, event_reminder_gise_state, event_reminder_gise_mark_sent
--                             EXECUTE: service_role only (no PUBLIC, anon, authenticated). They return event titles, dates and page links: never a user id, a
--                             user count or a Gidiyorum total.
--
-- THE ORGANISER GUARD (ev_guard_write v3, 20261290) AND THE IMPORT
--   ev_guard_write lets the owner role and service_role through and refuses a direct hidden_at / hidden_reason write from everyone else, an admin
--   session included. Every write here runs inside a SECURITY DEFINER function owned by postgres (current_user = postgres), so it passes, and no
--   API session can set hidden_at on a Gişe row any other way. scripts/import-gisekibris-events.mjs writes only its MUTABLE column list (title, venue, times,
--   images, ticket_url, …): hidden_at, hidden_reason, status and rejection_reason are not in it, so a re-import neither clears a hide nor re-approves a row.
--   The organiser update guard compares hidden_at too, which is why an admin's direct PATCH of a hide is refused: only the three RPCs write it.
--
-- WHAT THE FILE REFUSES (nothing applied): 20261290 not in the ledger; events lacking a column or a trigger it needs; private.admin_audit missing; the live
--   bodies of private.event_off_sale and public.event_public_card not the ones this file was written against (md5 of prosrc); event_reminder_sends_kind_check
--   not the three kinds; a trigger on events that could notify someone; any of the new names already present.
-- UNDO: 20261311_undo_events_gise_hide.sql (applied only on Berke's go; refuses while the switch is on).
-- ═══════════════════════════════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ─── 0. Pre-flight ───────────────────────────────────────────────────────────────────────────────
DO $pre$
DECLARE
  v_off_old constant text := 'd92f10c54e6f8ab8884c43ed6f8bcdf2';   -- md5(prosrc) of private.event_off_sale as 20261261 installs it
  v_card_old constant text := '0f08bcd6560f9176190ca4e5563678be';  -- md5(prosrc) of public.event_public_card as 20261290 installs it
  v_md5 text; v_bad text; v_def text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261290_events_organiser.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261290_events_organiser.sql is not in the ledger. Nothing applied.';
  END IF;
  IF to_regclass('public.events') IS NULL OR to_regclass('private.admin_audit') IS NULL OR to_regclass('public.event_reminder_sends') IS NULL
     OR to_regclass('public.event_going') IS NULL OR to_regprocedure('public.event_listed_until(public.events)') IS NULL
     OR to_regprocedure('public.is_admin()') IS NULL OR to_regprocedure('public.is_anonymous_session()') IS NULL
     OR to_regprocedure('public.my_event_plans()') IS NULL OR to_regprocedure('public.event_going_count(uuid)') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: a table or function this file needs is missing. Nothing applied.';
  END IF;
  IF (SELECT count(*) FROM pg_attribute WHERE attrelid = 'public.events'::regclass AND NOT attisdropped
        AND attname IN ('id','source','status','external_id','rejection_reason','hidden_at','hidden_reason','start_date','end_date','title','organizer_name','location',
                        'images','category','created_at','ticket_url','last_seen_at','is_test','is_nightlife','source_image_url')) <> 20 THEN
    RAISE EXCEPTION 'REFUSING: public.events lacks a column this file reads. Nothing applied.';
  END IF;
  IF to_regclass('public.gise_hide_settings') IS NOT NULL OR to_regclass('private.gise_feed_absence') IS NOT NULL OR to_regclass('private.gise_admin_notices') IS NOT NULL
     OR to_regclass('private.gise_hide_moved') IS NOT NULL OR to_regprocedure('public.gise_feed_record(text[],jsonb,boolean)') IS NOT NULL
     OR to_regprocedure('public.admin_hide_event(uuid,text)') IS NOT NULL OR to_regprocedure('public.my_event_plans_v2()') IS NOT NULL
     OR to_regprocedure('private.gise_hide_live()') IS NOT NULL THEN
    RAISE EXCEPTION 'REFUSING: one of the objects this file creates already exists. Nothing applied.';
  END IF;
  SELECT md5(p.prosrc) INTO v_md5 FROM pg_proc p WHERE p.oid = to_regprocedure('private.event_off_sale(public.events)');
  IF v_md5 IS DISTINCT FROM v_off_old THEN
    RAISE EXCEPTION 'REFUSING: private.event_off_sale is not the 20261261 body (md5 %). Re-derive from the live definition. Nothing applied.', v_md5;
  END IF;
  SELECT md5(p.prosrc) INTO v_md5 FROM pg_proc p WHERE p.oid = to_regprocedure('public.event_public_card(uuid)');
  IF v_md5 IS DISTINCT FROM v_card_old THEN
    RAISE EXCEPTION 'REFUSING: public.event_public_card is not the 20261290 body (md5 %). Re-derive from the live definition. Nothing applied.', v_md5;
  END IF;
  v_def := pg_get_constraintdef((SELECT c.oid FROM pg_constraint c WHERE c.conname = 'event_reminder_sends_kind_check' AND c.conrelid = 'public.event_reminder_sends'::regclass));
  IF v_def IS NULL OR v_def NOT LIKE '%day_before%' OR v_def NOT LIKE '%three_hours%' OR v_def NOT LIKE '%off_sale%' OR v_def LIKE '%plan_check%' THEN
    RAISE EXCEPTION 'REFUSING: event_reminder_sends_kind_check is not the three-kind check of 20261261 (%). Nothing applied.', v_def;
  END IF;
  -- no trigger on events may be able to notify someone: the move below updates rows
  SELECT string_agg(t.tgname, ', ' ORDER BY t.tgname) INTO v_bad
    FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
   WHERE t.tgrelid = 'public.events'::regclass AND NOT t.tgisinternal
     AND (p.prosrc = '' OR p.prosrc ~* '(into\s+(public\.)?notifications|net\.http_|pg_notify|notify_\w+\s*\()');
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'REFUSING: a trigger on events could notify someone (%). Nothing applied.', v_bad; END IF;
END $pre$;

-- the ACL and comment of event_public_card, captured now (it is dropped and recreated below because its return type gains a column)
SELECT set_config('mig1310.card_acl', coalesce((SELECT string_agg(a::text, '|' ORDER BY a::text) FROM pg_proc p, unnest(p.proacl) a WHERE p.oid = 'public.event_public_card(uuid)'::regprocedure), ''), true);
SELECT set_config('mig1310.card_grantees', coalesce((SELECT string_agg(CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END, ',' ORDER BY a.grantee)
      FROM pg_proc p, aclexplode(p.proacl) a WHERE p.oid = 'public.event_public_card(uuid)'::regprocedure AND a.grantee <> p.proowner AND a.privilege_type = 'EXECUTE'), ''), true);
SELECT set_config('mig1310.card_comment', coalesce(obj_description('public.event_public_card(uuid)'::regprocedure, 'pg_proc'), ''), true);
-- a fingerprint of every events column except the four a move may change, for every row: taken now, compared after the move
SELECT set_config('mig1310.events_fp', (SELECT coalesce(md5(string_agg((to_jsonb(e) - 'status' - 'hidden_at' - 'hidden_reason' - 'rejection_reason')::text, '|' ORDER BY e.id)), '') FROM public.events e), true);

-- ─── 1. The server switch ────────────────────────────────────────────────────────────────────────
CREATE TABLE public.gise_hide_settings (
  id         boolean     PRIMARY KEY DEFAULT true CONSTRAINT gise_hide_settings_one_row CHECK (id),
  live       boolean     NOT NULL DEFAULT false,
  live_since timestamptz,
  CONSTRAINT gise_hide_settings_live_since_check CHECK (NOT live OR live_since IS NOT NULL)
);
ALTER TABLE public.gise_hide_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.gise_hide_settings FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE public.gise_hide_settings IS
  'One row. live false (the start) = ADA hides no Gişe event by itself, hidden Gişe events are not shown in Gidiyorum or on the shared page, private.event_off_sale keeps the 20-hour rule; live true = the 2C rules. RLS on, no policy, no privilege for any client role: read through private.gise_hide_live() only. 20261310.';
INSERT INTO public.gise_hide_settings (id, live, live_since) VALUES (true, false, NULL);

CREATE FUNCTION private.gise_hide_live()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $f$ SELECT coalesce((SELECT s.live FROM public.gise_hide_settings s WHERE s.id), false) $f$;
REVOKE ALL ON FUNCTION private.gise_hide_live() FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION private.gise_hide_live() IS 'True while the 2C switch is on; false when off or when the settings row is missing. Owner-only. 20261310.';

-- ─── 2. Reason helpers (pure, owner-only) ────────────────────────────────────────────────────────
-- The kind of an ADA-GIZLE reason, else NULL (legacy texts, other text, NULL).
CREATE FUNCTION private.gise_hide_kind(p_reason text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = ''
AS $f$
  SELECT CASE WHEN p_reason ~ '^ADA-GIZLE\|(iptal|ertelendi|diger|sayfa_yok|gise_iptal)\|[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,3})?Z\|([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|auto)$'
              THEN split_part(p_reason, '|', 2) END
$f$;
-- A reason that is a hide: the ADA-GIZLE form or exactly one of the two legacy texts of 20261292 / 20261299 / 20261301.
CREATE FUNCTION private.gise_hide_recognised(p_reason text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = ''
AS $f$ SELECT private.gise_hide_kind(p_reason) IS NOT NULL OR coalesce(p_reason ~ '^(Left Gişe feed|Gişe page gone), hidden [0-9]{1,2} Dec$', false) $f$;
-- The time in a recognised reason: the ISO time of the ADA-GIZLE form; for a legacy text the day it names, 12:00 UTC, year 2026 (as utils/adminEventHide.js parseHide);
-- NULL for anything else or an impossible date.
CREATE FUNCTION private.gise_hide_at(p_reason text)
RETURNS timestamptz LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $f$
BEGIN
  IF private.gise_hide_kind(p_reason) IS NOT NULL THEN RETURN split_part(p_reason, '|', 3)::timestamptz; END IF;
  IF p_reason ~ '^(Left Gişe feed|Gişe page gone), hidden [0-9]{1,2} Dec$' THEN
    RETURN make_timestamptz(2026, 12, (regexp_match(p_reason, 'hidden ([0-9]{1,2}) Dec'))[1]::int, 12, 0, 0, 'UTC');
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN RETURN NULL;
END
$f$;
-- A search text folded the way the admin types it: İ I ı → i, Ş ş → s, Ğ ğ → g, Ü ü → u, Ö ö → o, Ç ç → c, Â â → a, Î î → i, Û û → u, lower case.
CREATE FUNCTION private.tr_fold(p_text text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = ''
AS $f$ SELECT lower(translate(coalesce(p_text, ''), 'İIıŞşĞğÜüÖöÇçÂâÎîÛû', 'iiissgguuooccaaiiuu')) $f$;
-- Counts as cancelled: an organiser event the organiser or an admin cancelled, or a Gişe event hidden as iptal / gise_iptal.
CREATE FUNCTION private.event_counts_cancelled(e public.events)
RETURNS boolean LANGUAGE sql STABLE SET search_path = ''
AS $f$
  SELECT coalesce(e.status = 'cancelled', false)
      OR coalesce(e.source = 'gisekibris' AND e.hidden_at IS NOT NULL AND private.gise_hide_kind(e.hidden_reason) IN ('iptal', 'gise_iptal'), false)
$f$;
REVOKE ALL ON FUNCTION private.gise_hide_kind(text), private.gise_hide_recognised(text), private.gise_hide_at(text), private.tr_fold(text),
                       private.event_counts_cancelled(public.events) FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION private.gise_hide_kind(text) IS 'The kind in an ADA-GIZLE|kind|ISO|by reason, else NULL. Owner-only. 20261310.';
COMMENT ON FUNCTION private.gise_hide_recognised(text) IS 'True for an ADA-GIZLE reason or one of the two legacy hide texts. Owner-only. 20261310.';
COMMENT ON FUNCTION private.gise_hide_at(text) IS 'The time a recognised hide reason names (legacy: that day 12:00 UTC, 2026); NULL otherwise. Owner-only. 20261310.';
COMMENT ON FUNCTION private.tr_fold(text) IS 'Lower case with Turkish letters folded to ASCII, for the admin search. Owner-only. 20261310.';
COMMENT ON FUNCTION private.event_counts_cancelled(public.events) IS 'status cancelled, or a Gişe event hidden as iptal / gise_iptal. Owner-only. 20261310.';

-- ─── 3. Private tables ───────────────────────────────────────────────────────────────────────────
-- One row per upcoming Gişe event that is missing from the feed right now (the "absence spell"); deleted when the event is seen again.
CREATE TABLE private.gise_feed_absence (
  event_id         uuid        PRIMARY KEY REFERENCES public.events(id) ON DELETE CASCADE,
  misses           integer     NOT NULL DEFAULT 0 CONSTRAINT gise_feed_absence_misses_check CHECK (misses >= 0),
  first_missed_at  timestamptz NOT NULL DEFAULT now(),
  last_run_key     text,
  last_verdict     text        CONSTRAINT gise_feed_absence_verdict_check CHECK (last_verdict IN ('live', 'gone', 'cancelled', 'unknown')),
  notified_left_at timestamptz
);
CREATE TABLE private.gise_admin_notices (
  id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  kind       text        NOT NULL CONSTRAINT gise_admin_notices_kind_check CHECK (kind IN ('left_feed', 'auto_hidden', 'cap_stopped', 'back')),
  event_id   uuid        REFERENCES public.events(id) ON DELETE CASCADE,
  title      text,
  start_date timestamptz,
  page_url   text,
  page_up    boolean,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at    timestamptz
);
CREATE INDEX gise_admin_notices_due_idx ON private.gise_admin_notices (created_at) WHERE sent_at IS NULL;
-- The rows the move below changed, so the undo reverses exactly those.
CREATE TABLE private.gise_hide_moved (
  event_id             uuid        PRIMARY KEY REFERENCES public.events(id) ON DELETE CASCADE,
  old_rejection_reason text        NOT NULL,
  moved_at             timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.gise_feed_absence ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.gise_admin_notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.gise_hide_moved ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.gise_feed_absence, private.gise_admin_notices, private.gise_hide_moved FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.gise_feed_absence IS 'Gişe events missing from the daily feed: misses counted once per run, last page verdict. RLS on, no policy, no client privilege. Written by gise_feed_record only. 20261310.';
COMMENT ON TABLE private.gise_admin_notices IS 'Notes for the admins (left the feed, auto-hidden, cap reached, back): English text is built by send-event-reminders. RLS on, no policy, no client privilege. 20261310.';
COMMENT ON TABLE private.gise_hide_moved IS 'The events 20261310 moved from rejected to hidden, with the old rejection_reason, for the exact undo 20261311. RLS on, no policy, no client privilege. 20261310.';

-- ─── 4. event_off_sale: cancelled-only once the switch is on; today's body untouched while it is off ─────
CREATE OR REPLACE FUNCTION private.event_off_sale(e public.events)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $fn$
  SELECT CASE WHEN private.gise_hide_live()
              THEN private.event_counts_cancelled(e)
              ELSE e.status = 'cancelled'
                OR COALESCE(
                     e.source = 'gisekibris'
                     AND e.last_seen_at < (SELECT max(x.last_seen_at) FROM public.events x WHERE x.source = 'gisekibris') - interval '20 hours',
                     false)
         END
$fn$;
COMMENT ON FUNCTION private.event_off_sale(public.events) IS
  'Switch off: true for a cancelled event, or a gisekibris event more than 20 h older than the newest gisekibris last_seen_at (20261261). Switch on (gise_hide_settings.live): true only for an event that counts as cancelled (status cancelled, or a Gişe event hidden as iptal / gise_iptal). Owner-only. 20261310.';

-- ─── 5. The MOVE: upcoming recognised hand hides, rejected → hidden ──────────────────────────────
DO $move$
DECLARE
  v_n int; v_fp text; v_left int;
BEGIN
  WITH m AS (
    UPDATE public.events e
       SET status = 'approved',
           hidden_at = CASE WHEN private.gise_hide_kind(e.rejection_reason) IS NOT NULL THEN coalesce(private.gise_hide_at(e.rejection_reason), now()) ELSE now() END,
           hidden_reason = e.rejection_reason,
           rejection_reason = NULL
     WHERE e.source = 'gisekibris' AND e.status = 'rejected' AND e.start_date > now() AND e.hidden_at IS NULL
       AND private.gise_hide_recognised(e.rejection_reason)
    RETURNING e.id, e.hidden_reason
  )
  INSERT INTO private.gise_hide_moved (event_id, old_rejection_reason) SELECT m.id, m.hidden_reason FROM m;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  SELECT coalesce(md5(string_agg((to_jsonb(e) - 'status' - 'hidden_at' - 'hidden_reason' - 'rejection_reason')::text, '|' ORDER BY e.id)), '') INTO v_fp FROM public.events e;
  IF v_fp IS DISTINCT FROM current_setting('mig1310.events_fp') THEN
    RAISE EXCEPTION 'ABORTING: the move changed a column other than status / hidden_at / hidden_reason / rejection_reason, or a row outside the moved set.';
  END IF;
  SELECT count(*) INTO v_left FROM public.events e
   WHERE e.source = 'gisekibris' AND e.status = 'rejected' AND e.start_date > now() AND private.gise_hide_recognised(e.rejection_reason);
  IF v_left <> 0 THEN RAISE EXCEPTION 'ABORTING: an upcoming recognised hide is still rejected after the move.'; END IF;
  IF (SELECT count(*) FROM private.gise_hide_moved) IS DISTINCT FROM v_n THEN RAISE EXCEPTION 'ABORTING: the moved-set table does not match the move.'; END IF;
  IF EXISTS (SELECT 1 FROM public.events e JOIN private.gise_hide_moved m ON m.event_id = e.id
              WHERE e.status IS DISTINCT FROM 'approved' OR e.hidden_at IS NULL OR e.hidden_reason IS DISTINCT FROM m.old_rejection_reason OR e.rejection_reason IS NOT NULL) THEN
    RAISE EXCEPTION 'ABORTING: a moved row is not (approved, hidden, reason kept, rejection_reason NULL).';
  END IF;
END $move$;

-- ─── 6. Admin RPCs (admin, never a guest; every write also a private.admin_audit row) ────────────
CREATE FUNCTION public.admin_hide_event(p_event uuid, p_kind text)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $f$
DECLARE
  v_uid uuid := auth.uid();
  e public.events%ROWTYPE;
BEGIN
  IF v_uid IS NULL OR public.is_anonymous_session() OR NOT public.is_admin() THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  SELECT * INTO e FROM public.events WHERE id = p_event FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF e.source IS DISTINCT FROM 'gisekibris' OR e.status IS DISTINCT FROM 'approved' OR e.hidden_at IS NOT NULL
     OR p_kind IS NULL OR p_kind NOT IN ('iptal', 'ertelendi', 'diger') THEN
    RAISE EXCEPTION 'NOT_HIDEABLE';
  END IF;
  UPDATE public.events
     SET hidden_at = now(),
         hidden_reason = 'ADA-GIZLE|' || p_kind || '|' || to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') || '|' || v_uid::text
   WHERE id = e.id;
  INSERT INTO private.admin_audit (actor_id, action, target_kind, target_ref, detail)
  VALUES (v_uid, 'event_hide', 'event', e.id::text, jsonb_build_object('kind', p_kind));
END
$f$;

CREATE FUNCTION public.admin_show_event(p_event uuid)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $f$
DECLARE
  v_uid uuid := auth.uid();
  e public.events%ROWTYPE;
  v_from text;
BEGIN
  IF v_uid IS NULL OR public.is_anonymous_session() OR NOT public.is_admin() THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  SELECT * INTO e FROM public.events WHERE id = p_event FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF e.source IS DISTINCT FROM 'gisekibris' THEN RAISE EXCEPTION 'NOT_HIDEABLE'; END IF;
  IF e.hidden_at IS NOT NULL THEN
    UPDATE public.events SET hidden_at = NULL, hidden_reason = NULL WHERE id = e.id;
    v_from := 'hidden';
  ELSIF e.status = 'rejected' AND private.gise_hide_recognised(e.rejection_reason) THEN
    UPDATE public.events SET status = 'approved', rejection_reason = NULL WHERE id = e.id;
    v_from := 'rejected';
  ELSE
    RAISE EXCEPTION 'NOT_HIDEABLE';
  END IF;
  INSERT INTO private.admin_audit (actor_id, action, target_kind, target_ref, detail)
  VALUES (v_uid, 'event_show', 'event', e.id::text, jsonb_build_object('from', v_from));
END
$f$;

CREATE FUNCTION public.admin_gise_hidden_events(p_q text DEFAULT NULL)
RETURNS TABLE (id uuid, title text, organizer_name text, start_date timestamptz, end_date timestamptz, location text, images text[], category text,
               source text, created_at timestamptz, hide_reason text, hidden_at timestamptz, storage text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $f$
#variable_conflict use_column
DECLARE
  v_q text := nullif(private.tr_fold(btrim(coalesce(p_q, ''))), '');
BEGIN
  IF auth.uid() IS NULL OR public.is_anonymous_session() OR NOT public.is_admin() THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  RETURN QUERY
  SELECT e.id, e.title, e.organizer_name, e.start_date, e.end_date, e.location, e.images, e.category, e.source, e.created_at,
         CASE WHEN e.hidden_at IS NOT NULL THEN e.hidden_reason ELSE e.rejection_reason END,
         CASE WHEN e.hidden_at IS NOT NULL THEN e.hidden_at ELSE private.gise_hide_at(e.rejection_reason) END,
         CASE WHEN e.hidden_at IS NOT NULL THEN 'hidden' ELSE 'rejected' END
    FROM public.events e
   WHERE e.source = 'gisekibris'
     AND (e.hidden_at IS NOT NULL OR (e.status = 'rejected' AND private.gise_hide_recognised(e.rejection_reason)))
     AND (v_q IS NULL OR strpos(private.tr_fold(e.title), v_q) > 0 OR strpos(private.tr_fold(e.organizer_name), v_q) > 0 OR strpos(private.tr_fold(e.location), v_q) > 0)
   ORDER BY 12 DESC NULLS LAST, e.id
   LIMIT 300;
END
$f$;

REVOKE ALL ON FUNCTION public.admin_hide_event(uuid, text), public.admin_show_event(uuid), public.admin_gise_hidden_events(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_hide_event(uuid, text), public.admin_show_event(uuid), public.admin_gise_hidden_events(text) TO authenticated;
COMMENT ON FUNCTION public.admin_hide_event(uuid, text) IS 'Admin (not a guest): hide an approved, not yet hidden Gişe event as iptal / ertelendi / diger; writes hidden_at + ADA-GIZLE reason + an audit row. NOT_ALLOWED / NOT_FOUND / NOT_HIDEABLE. 20261310.';
COMMENT ON FUNCTION public.admin_show_event(uuid) IS 'Admin (not a guest): show a hidden Gişe event again (also a legacy rejected hide). Audit row. NOT_ALLOWED / NOT_FOUND / NOT_HIDEABLE. 20261310.';
COMMENT ON FUNCTION public.admin_gise_hidden_events(text) IS 'Admin (not a guest): hidden Gişe events (hidden_at) and legacy rejected hides, newest hide first, at most 300, optional Turkish-insensitive search of title / organiser / place. 20261310.';

-- ─── 7. my_event_plans_v2: my_event_plans() plus source / hidden / cancelled / ticket_url ──────────
CREATE FUNCTION public.my_event_plans_v2()
RETURNS TABLE (
  event_id uuid, title text, start_date timestamptz, end_date timestamptz, location text, image text,
  latitude double precision, longitude double precision, ended boolean, off_sale boolean, going_since timestamptz,
  source text, hidden boolean, cancelled boolean, ticket_url text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  -- 2C (20261310): a hidden Gişe row only while the switch is on
  SELECT e.id, e.title, e.start_date, e.end_date, e.location,
         COALESCE(NULLIF(e.images[1], ''), e.source_image_url),
         e.latitude::double precision, e.longitude::double precision,
         (now() >= public.event_listed_until(e) OR private.event_off_sale(e)),
         private.event_off_sale(e),
         g.created_at,
         e.source,
         (e.hidden_at IS NOT NULL),
         private.event_counts_cancelled(e),
         CASE WHEN e.hidden_at IS NOT NULL OR now() >= public.event_listed_until(e) OR private.event_off_sale(e) THEN NULL ELSE e.ticket_url END
    FROM public.event_going g
    JOIN public.events e ON e.id = g.event_id
   WHERE g.user_id = (select auth.uid())
     AND NOT (select public.is_anonymous_session())
     AND e.status IN ('approved', 'cancelled')
     AND (e.hidden_at IS NULL OR (e.source = 'gisekibris' AND private.gise_hide_live()))
     AND (NOT e.is_test OR public.i_am_event_tester())
     AND (NOT e.is_nightlife OR public.can_see_nightlife())
   ORDER BY e.start_date, e.id
$fn$;
REVOKE ALL ON FUNCTION public.my_event_plans_v2() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.my_event_plans_v2() TO authenticated;
COMMENT ON FUNCTION public.my_event_plans_v2() IS
  'The signed-in caller''s own going list: my_event_plans() columns plus source, hidden, cancelled and ticket_url (NULL for a hidden or ended event). A hidden Gişe event appears only while gise_hide_settings.live is true. A guest or signed-out caller gets nothing. 20261310.';

-- ─── 8. event_public_card: one column appended (hidden); a hidden Gişe row only while the switch is on ──
DROP FUNCTION public.event_public_card(uuid);
CREATE FUNCTION public.event_public_card(p_id uuid)
RETURNS TABLE (
  id uuid, title text, start_date timestamptz, end_date timestamptz, location text, image text, category text,
  price_text text, price_from numeric, ticket_url text, going_count integer, ended boolean,
  is_organiser boolean, cancelled boolean, is_free boolean, price_amount numeric, price_currency text, is_nightlife boolean,
  hidden boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  -- organiser (20261290), hidden (20261310)
  SELECT e.id, e.title, e.start_date, e.end_date, e.location,
         CASE WHEN e.source = 'organizer' AND x.ended THEN NULL ELSE COALESCE(NULLIF(e.images[1], ''), e.source_image_url) END,
         e.category, e.price_text, e.price_from,
         CASE WHEN x.ended OR x.hid THEN NULL ELSE e.ticket_url END,
         CASE WHEN x.ended OR x.hid THEN NULL ELSE public.event_going_count(e.id) END,
         x.ended,
         e.source = 'organizer', private.event_counts_cancelled(e), e.is_free, e.price_amount, e.price_currency, e.is_nightlife,
         x.hid
    FROM public.events e
   CROSS JOIN LATERAL (SELECT (e.hidden_at IS NOT NULL) AS hid,
                              CASE WHEN e.hidden_at IS NOT NULL THEN now() >= public.event_listed_until(e)
                                   ELSE (now() >= public.event_listed_until(e) OR private.event_off_sale(e)) END AS ended) x
   WHERE e.id = p_id AND e.status IN ('approved', 'cancelled')
     AND (e.hidden_at IS NULL OR (e.source = 'gisekibris' AND private.gise_hide_live()))
     AND (NOT e.is_test OR public.i_am_event_tester())
     AND (NOT e.is_nightlife OR public.can_see_nightlife())
$fn$;
DO $card$
DECLARE g text; v_cmt text := nullif(current_setting('mig1310.card_comment'), ''); v_want text[]; v_have text[];
BEGIN
  EXECUTE 'REVOKE ALL ON FUNCTION public.event_public_card(uuid) FROM PUBLIC, anon, authenticated, service_role';
  FOREACH g IN ARRAY string_to_array(current_setting('mig1310.card_grantees'), ',') LOOP
    IF g <> '' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION public.event_public_card(uuid) TO %s', CASE WHEN g = 'PUBLIC' THEN 'PUBLIC' ELSE quote_ident(g) END); END IF;
  END LOOP;
  IF v_cmt IS NOT NULL THEN EXECUTE format('COMMENT ON FUNCTION public.event_public_card(uuid) IS %L', v_cmt); END IF;
  SELECT array_agg(x ORDER BY x) INTO v_have FROM (SELECT a::text AS x FROM pg_proc p, unnest(coalesce(p.proacl, ARRAY[]::aclitem[])) a WHERE p.oid = 'public.event_public_card(uuid)'::regprocedure) q;
  SELECT array_agg(x ORDER BY x) INTO v_want FROM unnest(string_to_array(current_setting('mig1310.card_acl'), '|')) x WHERE x <> '';
  IF v_have IS DISTINCT FROM v_want THEN
    RAISE EXCEPTION 'event_public_card ACL was not restored exactly: now %, before %', v_have, v_want;
  END IF;
  IF coalesce(obj_description('public.event_public_card(uuid)'::regprocedure, 'pg_proc'), '') IS DISTINCT FROM coalesce(v_cmt, '') THEN
    RAISE EXCEPTION 'event_public_card comment was not restored exactly';
  END IF;
END $card$;

-- ─── 9. The reminder ledger gains 'plan_check' ───────────────────────────────────────────────────
ALTER TABLE public.event_reminder_sends DROP CONSTRAINT event_reminder_sends_kind_check;
ALTER TABLE public.event_reminder_sends ADD CONSTRAINT event_reminder_sends_kind_check CHECK (kind IN ('day_before', 'three_hours', 'off_sale', 'plan_check'));

-- ─── 10. gise_feed_record: the daily feed job reports, ADA decides ───────────────────────────────
-- p_seen  = every external_id in today's feed.
-- p_pages = [{"external_id": "...", "verdict": "live"|"gone"|"cancelled"|"unknown", "reads": 1|2, "up": true|false (optional)}] for upcoming approved Gişe events absent from the feed.
-- "up" = the page answered (true) or is gone (false); absent = not read / fetch failed; any other type is BAD_INPUT. It sets gise_admin_notices.page_up; without it page_up follows the verdict (gone false, live / cancelled true, unknown NULL).
-- Returns {live, run_key, absent:[{external_id,title,start_date,misses,verdict,action}], hidden:[{external_id,title,start_date,kind}],
--          unhidden:[{external_id,title,start_date}], capped}. action: wait | hide | capped. No user data of any kind.
CREATE FUNCTION public.gise_feed_record(p_seen text[], p_pages jsonb, p_dry boolean DEFAULT true)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $f$
DECLARE
  v_live boolean := private.gise_hide_live();
  v_commit boolean := private.gise_hide_live() AND NOT coalesce(p_dry, true);
  v_now timestamptz := now();
  v_run text := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD') || '-' || CASE WHEN extract(hour FROM now() AT TIME ZONE 'UTC') < 10 THEN 'am' ELSE 'pm' END;
  v_pages jsonb := coalesce(p_pages, '[]'::jsonb);
  v_iso text := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_summary jsonb;
  v_absent jsonb := '[]'::jsonb; v_hidden jsonb := '[]'::jsonb; v_unhidden jsonb := '[]'::jsonb;
  v_unhid uuid[] := ARRAY[]::uuid[];
  v_eligible int; v_cap int; v_n_hide int := 0; v_capped boolean := false;
  r record;
  v_page jsonb; v_up boolean; v_verdict text; v_reads int; v_misses int; v_kind text; v_action text;
BEGIN
  IF p_seen IS NULL OR cardinality(p_seen) = 0 THEN RAISE EXCEPTION 'EMPTY_FEED'; END IF;
  IF cardinality(p_seen) > 5000 OR jsonb_typeof(v_pages) IS DISTINCT FROM 'array' OR jsonb_array_length(v_pages) > 2000 THEN RAISE EXCEPTION 'BAD_INPUT'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_pages) x WHERE (x ? 'up' AND jsonb_typeof(x -> 'up') IS DISTINCT FROM 'boolean')) THEN RAISE EXCEPTION 'BAD_INPUT'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.events e WHERE e.source = 'gisekibris' AND e.external_id = ANY (p_seen)) THEN RAISE EXCEPTION 'FEED_MISMATCH'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('gise_feed_record'));

  BEGIN
    -- (a) events ADA hid by itself that are in the feed again: show them, tell the admins
    FOR r IN SELECT e.id, e.external_id, e.title, e.start_date, e.ticket_url FROM public.events e
              WHERE e.source = 'gisekibris' AND e.hidden_at IS NOT NULL AND private.gise_hide_kind(e.hidden_reason) IS NOT NULL AND e.hidden_reason LIKE '%|auto'
                AND e.external_id = ANY (p_seen) ORDER BY e.start_date, e.id LOOP
      UPDATE public.events SET hidden_at = NULL, hidden_reason = NULL WHERE id = r.id;
      INSERT INTO private.gise_admin_notices (kind, event_id, title, start_date, page_url, page_up) VALUES ('back', r.id, r.title, r.start_date, r.ticket_url, true);
      INSERT INTO private.admin_audit (actor_id, action, target_kind, target_ref, detail) VALUES (NULL, 'event_show', 'event', r.id::text, jsonb_build_object('from', 'hidden', 'auto', true));
      v_unhid := v_unhid || r.id;
      v_unhidden := v_unhidden || jsonb_build_object('external_id', r.external_id, 'title', r.title, 'start_date', r.start_date);
    END LOOP;
    -- (b) an absence spell that ended: one "back" note when the admins were told it had left; then forget the spell
    INSERT INTO private.gise_admin_notices (kind, event_id, title, start_date, page_url, page_up)
    SELECT 'back', e.id, e.title, e.start_date, e.ticket_url, true
      FROM private.gise_feed_absence a JOIN public.events e ON e.id = a.event_id
     WHERE e.external_id = ANY (p_seen) AND a.notified_left_at IS NOT NULL AND e.hidden_at IS NULL AND NOT (e.id = ANY (v_unhid));
    DELETE FROM private.gise_feed_absence a USING public.events e WHERE e.id = a.event_id AND e.external_id = ANY (p_seen);

    -- (c) the upcoming visible Gişe events that are not in the feed: count the miss once per run, decide
    SELECT count(*) INTO v_eligible FROM public.events e WHERE e.source = 'gisekibris' AND e.status = 'approved' AND e.hidden_at IS NULL AND e.start_date > v_now;
    v_cap := least(5, floor(v_eligible * 0.25)::int);
    FOR r IN SELECT e.id, e.external_id, e.title, e.start_date, e.ticket_url, a.misses AS prev_misses, a.last_run_key AS prev_key,
                    (a.event_id IS NOT NULL) AS had_row, a.notified_left_at
               FROM public.events e LEFT JOIN private.gise_feed_absence a ON a.event_id = e.id
              WHERE e.source = 'gisekibris' AND e.status = 'approved' AND e.hidden_at IS NULL AND e.start_date > v_now
                AND e.external_id IS NOT NULL AND NOT (e.external_id = ANY (p_seen))
              ORDER BY e.start_date, e.id LOOP
      SELECT x INTO v_page FROM jsonb_array_elements(v_pages) x WHERE x ->> 'external_id' = r.external_id LIMIT 1;
      v_verdict := CASE WHEN v_page ->> 'verdict' IN ('live', 'gone', 'cancelled', 'unknown') THEN v_page ->> 'verdict' ELSE 'unknown' END;
      v_up := CASE WHEN v_page ? 'up' THEN (v_page ->> 'up')::boolean END;
      v_reads := CASE WHEN v_page ->> 'reads' IN ('1', '2') THEN (v_page ->> 'reads')::int ELSE 1 END;
      v_misses := CASE WHEN NOT r.had_row THEN 1 WHEN r.prev_key IS DISTINCT FROM v_run THEN r.prev_misses + 1 ELSE r.prev_misses END;
      INSERT INTO private.gise_feed_absence (event_id, misses, first_missed_at, last_run_key, last_verdict, notified_left_at)
      VALUES (r.id, v_misses, v_now, v_run, v_verdict, v_now)
      ON CONFLICT (event_id) DO UPDATE SET misses = v_misses, last_run_key = v_run, last_verdict = v_verdict;
      IF NOT r.had_row OR r.notified_left_at IS NULL THEN
        INSERT INTO private.gise_admin_notices (kind, event_id, title, start_date, page_url, page_up)
        VALUES ('left_feed', r.id, r.title, r.start_date, r.ticket_url, coalesce(v_up, CASE v_verdict WHEN 'gone' THEN false WHEN 'unknown' THEN NULL ELSE true END));
        UPDATE private.gise_feed_absence SET notified_left_at = v_now WHERE event_id = r.id;
      END IF;
      v_kind := CASE WHEN v_verdict = 'gone' AND v_reads = 2 AND v_misses >= 2 THEN 'sayfa_yok' WHEN v_verdict = 'cancelled' THEN 'gise_iptal' END;
      IF v_kind IS NULL THEN
        v_action := 'wait';
      ELSIF v_n_hide < v_cap THEN
        v_action := 'hide'; v_n_hide := v_n_hide + 1;
        UPDATE public.events SET hidden_at = v_now, hidden_reason = 'ADA-GIZLE|' || v_kind || '|' || v_iso || '|auto' WHERE id = r.id;
        INSERT INTO private.gise_admin_notices (kind, event_id, title, start_date, page_url, page_up)
        VALUES ('auto_hidden', r.id, r.title, r.start_date, r.ticket_url, coalesce(v_up, v_verdict = 'cancelled'));
        INSERT INTO private.admin_audit (actor_id, action, target_kind, target_ref, detail) VALUES (NULL, 'event_hide', 'event', r.id::text, jsonb_build_object('kind', v_kind, 'auto', true));
        v_hidden := v_hidden || jsonb_build_object('external_id', r.external_id, 'title', r.title, 'start_date', r.start_date, 'kind', v_kind);
      ELSE
        v_action := 'capped'; v_capped := true;
      END IF;
      v_absent := v_absent || jsonb_build_object('external_id', r.external_id, 'title', r.title, 'start_date', r.start_date, 'misses', v_misses, 'verdict', v_verdict, 'action', v_action);
    END LOOP;
    IF v_capped AND NOT EXISTS (SELECT 1 FROM private.gise_admin_notices n WHERE n.kind = 'cap_stopped' AND n.created_at > v_now - interval '6 hours') THEN
      INSERT INTO private.gise_admin_notices (kind) VALUES ('cap_stopped');
    END IF;
    DELETE FROM private.gise_feed_absence a USING public.events e WHERE e.id = a.event_id AND e.start_date < v_now - interval '2 days';
    DELETE FROM private.gise_admin_notices n WHERE n.sent_at IS NOT NULL AND n.sent_at < v_now - interval '60 days';

    v_summary := jsonb_build_object('live', v_live, 'run_key', v_run, 'absent', v_absent, 'hidden', v_hidden, 'unhidden', v_unhidden, 'capped', v_capped);
    IF NOT v_commit THEN RAISE EXCEPTION '%', v_summary::text USING ERRCODE = 'AD001'; END IF;
  EXCEPTION WHEN SQLSTATE 'AD001' THEN
    v_summary := SQLERRM::jsonb;
  END;
  RETURN v_summary;
END
$f$;

-- ─── 11. What send-event-reminders reads and marks (service_role only) ───────────────────────────
-- event_reminder_gise_state() -> {live, live_since, notices:[{id,kind,event_id,title,start_date,page_url,page_up,created_at}] (unsent, oldest first, at most 100),
--   hidden:[{event_id,title,start_date,ends_at,hidden_at,kind,auto,cancelled,is_test,is_nightlife}] (Gişe events hidden at or after live_since that have not ended; at most 500)}.
-- With the switch off: {live:false, live_since:null, notices:[], hidden:[]}.
CREATE FUNCTION public.event_reminder_gise_state()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $f$
DECLARE s public.gise_hide_settings%ROWTYPE;
BEGIN
  SELECT * INTO s FROM public.gise_hide_settings WHERE id;
  IF NOT FOUND OR NOT s.live THEN
    RETURN jsonb_build_object('live', false, 'live_since', NULL, 'notices', '[]'::jsonb, 'hidden', '[]'::jsonb);
  END IF;
  RETURN jsonb_build_object(
    'live', true, 'live_since', s.live_since,
    'notices', coalesce((SELECT jsonb_agg(jsonb_build_object('id', n.id, 'kind', n.kind, 'event_id', n.event_id, 'title', n.title, 'start_date', n.start_date,
                                                           'page_url', n.page_url, 'page_up', n.page_up, 'created_at', n.created_at) ORDER BY n.created_at, n.id)
                           FROM (SELECT * FROM private.gise_admin_notices WHERE sent_at IS NULL ORDER BY created_at, id LIMIT 100) n), '[]'::jsonb),
    'hidden', coalesce((SELECT jsonb_agg(jsonb_build_object('event_id', h.id, 'title', h.title, 'start_date', h.start_date, 'ends_at', h.ends_at, 'hidden_at', h.hidden_at,
                                                          'kind', h.kind, 'auto', h.auto, 'cancelled', h.cancelled,
                                                          'is_test', h.is_test, 'is_nightlife', h.is_nightlife) ORDER BY h.hidden_at, h.id)
                          FROM (SELECT e.id, e.title, e.start_date, public.event_listed_until(e) AS ends_at, e.hidden_at, private.gise_hide_kind(e.hidden_reason) AS kind,
                                       coalesce(e.hidden_reason LIKE '%|auto', false) AS auto, private.event_counts_cancelled(e) AS cancelled,
                                       e.is_test, e.is_nightlife
                                  FROM public.events e
                                 WHERE e.source = 'gisekibris' AND e.hidden_at IS NOT NULL AND e.hidden_at >= s.live_since AND public.event_listed_until(e) > now()
                                 ORDER BY e.hidden_at, e.id LIMIT 500) h), '[]'::jsonb));
END
$f$;
CREATE FUNCTION public.event_reminder_gise_mark_sent(p_ids uuid[])
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $f$
DECLARE v_n integer;
BEGIN
  UPDATE private.gise_admin_notices SET sent_at = now() WHERE id = ANY (coalesce(p_ids, ARRAY[]::uuid[])) AND sent_at IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END
$f$;
REVOKE ALL ON FUNCTION public.gise_feed_record(text[], jsonb, boolean), public.event_reminder_gise_state(), public.event_reminder_gise_mark_sent(uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.gise_feed_record(text[], jsonb, boolean), public.event_reminder_gise_state(), public.event_reminder_gise_mark_sent(uuid[]) TO service_role;
COMMENT ON FUNCTION public.gise_feed_record(text[], jsonb, boolean) IS 'service_role only. The daily Gişe feed job reports the ids it saw and a page verdict for the absent ones; counts each miss once per run, auto-hides on the 2C rule (live only, p_dry false only, cap 5 and 25%), un-hides only |auto hides seen again. Returns titles and dates only. 20261310.';
COMMENT ON FUNCTION public.event_reminder_gise_state() IS 'service_role only. {live, live_since, notices, hidden} for send-event-reminders; empty while the switch is off. 20261310.';
COMMENT ON FUNCTION public.event_reminder_gise_mark_sent(uuid[]) IS 'service_role only. Marks admin notices as sent; returns how many changed. 20261310.';

-- ═══ VERIFICATION — inside the transaction. Nothing printed is a user total or an id. ═════════════
DO $chk$
DECLARE
  v_n int; v_names text; v_s text;
BEGIN
  -- the four tables: RLS on, ZERO policies, no privilege for any client role (table or column)
  FOR v_s IN SELECT unnest(ARRAY['public.gise_hide_settings', 'private.gise_feed_absence', 'private.gise_admin_notices', 'private.gise_hide_moved']) LOOP
    IF NOT COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass(v_s)), false) THEN RAISE EXCEPTION 'ABORTING: RLS is off on %', v_s; END IF;
    SELECT count(*) INTO v_n FROM pg_policies WHERE (schemaname || '.' || tablename) = v_s;
    IF v_n <> 0 THEN RAISE EXCEPTION 'ABORTING: % has % policies, expected 0', v_s, v_n; END IF;
    IF has_table_privilege('anon', to_regclass(v_s), 'SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('authenticated', to_regclass(v_s), 'SELECT,INSERT,UPDATE,DELETE')
       OR has_table_privilege('service_role', to_regclass(v_s), 'SELECT,INSERT,UPDATE,DELETE') THEN RAISE EXCEPTION 'ABORTING: a client role holds a privilege on %', v_s; END IF;
  END LOOP;
  IF (SELECT count(*) FROM public.gise_hide_settings) <> 1 OR (SELECT live FROM public.gise_hide_settings) IS DISTINCT FROM false OR (SELECT live_since FROM public.gise_hide_settings) IS NOT NULL THEN
    RAISE EXCEPTION 'ABORTING: the switch row is not (one row, live false, live_since NULL)';
  END IF;
  IF private.gise_hide_live() IS DISTINCT FROM false THEN RAISE EXCEPTION 'ABORTING: the switch reads true'; END IF;
  -- functions: owner, DEFINER, pinned path, and exactly the grantees designed
  FOR v_s IN SELECT unnest(ARRAY['public.admin_hide_event(uuid,text)', 'public.admin_show_event(uuid)', 'public.admin_gise_hidden_events(text)', 'public.my_event_plans_v2()',
                                'public.gise_feed_record(text[],jsonb,boolean)', 'public.event_reminder_gise_state()', 'public.event_reminder_gise_mark_sent(uuid[])']) LOOP
    IF NOT COALESCE((SELECT p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig IS NOT NULL FROM pg_proc p WHERE p.oid = to_regprocedure(v_s)), false) THEN
      RAISE EXCEPTION 'ABORTING: % is not SECURITY DEFINER owned by postgres with a pinned path', v_s;
    END IF;
  END LOOP;
  FOR v_s IN SELECT unnest(ARRAY['public.admin_hide_event(uuid,text)', 'public.admin_show_event(uuid)', 'public.admin_gise_hidden_events(text)', 'public.my_event_plans_v2()']) LOOP
    IF NOT (has_function_privilege('authenticated', to_regprocedure(v_s), 'EXECUTE') AND NOT has_function_privilege('anon', to_regprocedure(v_s), 'EXECUTE')
            AND NOT has_function_privilege('service_role', to_regprocedure(v_s), 'EXECUTE')) THEN RAISE EXCEPTION 'ABORTING: % is not authenticated-only', v_s; END IF;
    IF EXISTS (SELECT 1 FROM pg_proc p, aclexplode(p.proacl) a WHERE p.oid = to_regprocedure(v_s) AND a.grantee = 0) THEN RAISE EXCEPTION 'ABORTING: % is open to PUBLIC', v_s; END IF;
  END LOOP;
  FOR v_s IN SELECT unnest(ARRAY['public.gise_feed_record(text[],jsonb,boolean)', 'public.event_reminder_gise_state()', 'public.event_reminder_gise_mark_sent(uuid[])']) LOOP
    IF NOT (has_function_privilege('service_role', to_regprocedure(v_s), 'EXECUTE') AND NOT has_function_privilege('anon', to_regprocedure(v_s), 'EXECUTE')
            AND NOT has_function_privilege('authenticated', to_regprocedure(v_s), 'EXECUTE')) THEN RAISE EXCEPTION 'ABORTING: % is not service_role-only', v_s; END IF;
    IF EXISTS (SELECT 1 FROM pg_proc p, aclexplode(p.proacl) a WHERE p.oid = to_regprocedure(v_s) AND a.grantee = 0) THEN RAISE EXCEPTION 'ABORTING: % is open to PUBLIC', v_s; END IF;
  END LOOP;
  FOR v_s IN SELECT unnest(ARRAY['private.gise_hide_live()', 'private.gise_hide_kind(text)', 'private.gise_hide_recognised(text)', 'private.gise_hide_at(text)', 'private.tr_fold(text)',
                                'private.event_counts_cancelled(public.events)', 'private.event_off_sale(public.events)']) LOOP
    IF has_function_privilege('anon', to_regprocedure(v_s), 'EXECUTE') OR has_function_privilege('authenticated', to_regprocedure(v_s), 'EXECUTE')
       OR has_function_privilege('service_role', to_regprocedure(v_s), 'EXECUTE') OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(p.proacl) a WHERE p.oid = to_regprocedure(v_s) AND a.grantee = 0) THEN
      RAISE EXCEPTION 'ABORTING: % is not owner-only', v_s;
    END IF;
  END LOOP;
  -- the card: 19 outputs, the first 18 unchanged, `hidden` last
  SELECT cardinality(p.proargnames) INTO v_n FROM pg_proc p WHERE p.oid = 'public.event_public_card(uuid)'::regprocedure;
  IF v_n IS DISTINCT FROM 20 THEN RAISE EXCEPTION 'ABORTING: event_public_card must have 19 output columns'; END IF;
  IF (SELECT p.proargnames[20] FROM pg_proc p WHERE p.oid = 'public.event_public_card(uuid)'::regprocedure) IS DISTINCT FROM 'hidden' THEN RAISE EXCEPTION 'ABORTING: event_public_card must end with hidden'; END IF;
  -- v2 keeps the 11 columns of v1 first
  IF (SELECT p.proargnames[1:11] FROM pg_proc p WHERE p.oid = 'public.my_event_plans_v2()'::regprocedure) IS DISTINCT FROM (SELECT p.proargnames FROM pg_proc p WHERE p.oid = 'public.my_event_plans()'::regprocedure) THEN
    RAISE EXCEPTION 'ABORTING: my_event_plans_v2 does not start with the 11 columns of my_event_plans';
  END IF;
  SELECT string_agg(conname, ',' ORDER BY conname) INTO v_names FROM pg_constraint WHERE conrelid = 'public.event_reminder_sends'::regclass AND conname = 'event_reminder_sends_kind_check' AND pg_get_constraintdef(oid) LIKE '%plan_check%';
  IF v_names IS NULL THEN RAISE EXCEPTION 'ABORTING: event_reminder_sends_kind_check does not carry plan_check'; END IF;
END $chk$;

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
VALUES ('20261310_events_gise_hide.sql', '8c92b9d02bef0cbec593902e24a781d4fdb39f2e9d800baf603ff2b1eeffad35')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

NOTIFY pgrst, 'reload schema';
