-- ═══════════════════════════════════════════════════════════════════════════
-- 20261316 — Events organiser: the review alert goes to EVERY admin
-- ═══════════════════════════════════════════════════════════════════════════
--
-- ⚠ DO NOT MERGE THIS FILE BEFORE 20261312_events_organiser_review.sql IS APPLIED. Reason: once this file is on main, supabase/verify_schema.sql carries a row for it that
-- is red until THIS file is applied, and every apply (20261312's own included) ends by running verify_schema.sql QUERY 1 and fails while any row is red. So merging this first
-- would turn 20261312's apply red. Order: 20261312 applied -> merge this file -> dry run -> Berke's production-db approval for exactly this one file.
-- This file is applied strictly AFTER 20261312 and refuses to run without it.
--
-- WHAT THIS CHANGES (Berke, 2026-12-21): public.event_review_alerts() (the timer that tells admins "N events are waiting", every 5 minutes) chose its
-- recipients by the server switch: write_mode 'all' told every admin, 'off' and 'testers' told only the admins who are also on the tester list. Now every
-- admin is told, whatever write_mode is and whether or not the admin is on the tester list. The tester list is NOT touched (nobody is added or removed).
--
-- WHO GETS THE ALERT, before and after this file (only accounts with profiles.role = 'admin' are ever told; a customer or a non-admin tester never is):
--   write_mode 'off':      before: admins on the tester list.   after: every admin.
--   write_mode 'testers':  before: admins on the tester list.   after: every admin.
--   write_mode 'all':      before: every admin.                  after: every admin (unchanged).
-- Each admin gets, as before, one in-app notification (type admin_alert) and one push to their own token, and one push_log row. The texts, the push
-- data, the timing (urgent items at once, the summary at the set times), the stamping (an item is marked as told only when at least one recipient was
-- reached), the pause switch (public.data_job_paused('event-review-alerts')) and the one-bad-recipient-never-stops-the-rest handling are all unchanged.
--
-- BACKLOG: while no admin was on the tester list, an urgent item or a summary was NOT stamped as told and the timer kept retrying it. The first timer run
-- after this file is applied (within about 5 minutes) therefore sends that backlog, once, to every admin. This file itself sends nothing.
--
-- WHO CAN CALL THE FUNCTION: unchanged. CREATE OR REPLACE keeps owner, ACL and attributes (asserted below): owner postgres, SECURITY DEFINER, VOLATILE,
-- plpgsql, returns integer, search_path 'public', EXECUTE for service_role (the timer) only; nothing for PUBLIC, anon or authenticated.
--
-- THE ONLY CHANGE IN THE BODY: both recipient conditions (the urgent loop and the summary loop) lose `AND (v_all OR EXISTS (SELECT 1 FROM event_testers x
-- WHERE x.user_id = p.id))` and read `WHERE p.role = 'admin' LOOP`; the v_all declaration and its assignment are removed with them. Every other byte is 20261290's.
--
-- WHAT THE FILE REFUSES (nothing applied, each with its own plain message):
--   • 20261290 is not in the ledger, or the function is missing;
--   • 20261312_events_organiser_review.sql is not recorded in the ledger (this file is applied strictly after it);
--   • the LIVE body is neither 20261290's exactly (md5 of prosrc below) nor this file's own (a re-run is accepted);
--   • its attributes or privileges are not the ones 20261290 installed.
-- WHY md5(prosrc) AND NOT md5(pg_get_functiondef): prosrc is the stored body byte for byte, the same on every major; pg_get_functiondef is rendered by the
--   server version. What the definition adds beyond the body is asserted on its own, field by field. The hashes are not typed by hand:
--   scripts/test-events-organiser-alert-admins-sql.mjs applies 20261290 (and then this file) and compares md5(prosrc) with the constants here.
-- AFTER THE REPLACE the file proves, by replace() on the previous body, that the new body is the previous body with exactly those edits and no others, that its
--   md5 is the constant, that no event_testers and no v_all is left, that the two recipient conditions read exactly `p.role = 'admin' LOOP`, and that the
--   attributes and the ACL are unchanged.
--
-- THERE IS NO BEHAVIOURAL SELF-TEST IN THIS FILE, ON PURPOSE: the only way to try the function is to CALL it, and a call messages the real admins
-- of the real database. A self-test would run inside a block that is rolled back (pg_net queues its requests in a table inside the transaction, so a rollback should discard
-- them), but then the safety of every admin's phone would rest only on that rollback being right, and we do not take that risk for something the harness proves. So this file
-- never calls event_review_alerts().
-- The behaviour (every admin told in off / testers / all, a non-admin never, the backlog sent exactly once, the pause switch, a failing recipient) is proven
-- in the harness test scripts/test-events-organiser-alert-admins-sql.mjs, where the push call is a stub.
-- UNDO: 20261317_undo_events_organiser_alert_all_admins.sql (held on purpose, applied only on Berke's go).
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ─── 0. Pre-flight ─────────────────────────────────────────────────────────────────────────────────────
DO $pre$
DECLARE
  v_oid oid := to_regprocedure('public.event_review_alerts()');
  v_md5 text;
  v_old constant text := '1759a47eec76d41e2a174b1cb7e84535';  -- md5(prosrc) of the body 20261290 installs
  v_new constant text := '91a97d7a0bd1a1ecabf996384bcc2926';  -- md5(prosrc) of the body this file installs
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261290_events_organiser.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261290_events_organiser.sql is not recorded in the ledger. Nothing applied.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261312_events_organiser_review.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261312_events_organiser_review.sql is not recorded in the ledger; this file is applied strictly after it. Nothing applied.';
  END IF;
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'REFUSING: public.event_review_alerts() is missing. Nothing applied.';
  END IF;
  SELECT md5(p.prosrc) INTO v_md5 FROM pg_proc p WHERE p.oid = v_oid;
  IF v_md5 IS DISTINCT FROM v_old AND v_md5 IS DISTINCT FROM v_new THEN
    RAISE EXCEPTION 'REFUSING: the live body of public.event_review_alerts() is not the one 20261290 installed (changed since). Re-derive from the live definition. Nothing applied.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_oid AND p.prosecdef AND p.provolatile = 'v' AND p.prorettype = 'integer'::regtype
                    AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql') AND pg_get_userbyid(p.proowner) = 'postgres'
                    AND array_to_string(p.proconfig, ',') = 'search_path=public') THEN
    RAISE EXCEPTION 'REFUSING: event_review_alerts is not SECURITY DEFINER / VOLATILE / plpgsql / integer / owned by postgres / search_path public. Nothing applied.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p, aclexplode(p.proacl) a WHERE p.oid = v_oid AND a.privilege_type = 'EXECUTE'
                AND (a.grantee = 0 OR pg_get_userbyid(a.grantee) IN ('anon', 'authenticated'))) THEN
    RAISE EXCEPTION 'REFUSING: event_review_alerts EXECUTE is held by PUBLIC, anon or authenticated (it must be service_role only). Nothing applied.';
  END IF;
  IF NOT has_function_privilege('service_role', v_oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'REFUSING: service_role does not hold EXECUTE on event_review_alerts. Nothing applied.';
  END IF;
  PERFORM set_config('alertadmins.acl', (SELECT coalesce(p.proacl::text, '') FROM pg_proc p WHERE p.oid = v_oid), true);
  PERFORM set_config('alertadmins.src_before', (SELECT p.prosrc FROM pg_proc p WHERE p.oid = v_oid), true);
END $pre$;

-- ─── 1. The function: 20261290's body with the recipient condition reduced to the admin role ──────────────
-- Review alerts: urgent items at once (starts within 24 hours, a partner place, an event hidden by reports) and the summaries at the
-- set times. Every admin is told, whatever write_mode is and whether or not the admin is on the tester list.
CREATE OR REPLACE FUNCTION public.event_review_alerts()
 RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  s        public.event_admin_settings%ROWTYPE;
  st       public.event_alert_state%ROWTYPE;
  v_urgent integer; v_hidden integer; v_pending integer;
  v_slot   text; v_t text; v_now timestamp := now() AT TIME ZONE 'Asia/Famagusta';
  r        record;
  req      bigint;
  n        integer := 0;
  v_sent   integer;
BEGIN
  IF public.data_job_paused('event-review-alerts') THEN RETURN 0; END IF;
  SELECT * INTO s FROM event_admin_settings WHERE id;
  SELECT * INTO st FROM event_alert_state WHERE id FOR UPDATE;

  SELECT count(*) INTO v_urgent FROM event_submissions q
    LEFT JOIN place_event_terms t ON t.place_id = coalesce(q.owner_place_id, q.place_id)
   WHERE q.state = 'pending' AND q.urgent_alerted_at IS NULL AND (q.start_date < now() + interval '24 hours' OR coalesce(t.is_partner, false));
  SELECT count(*) INTO v_hidden FROM events e WHERE e.source = 'organizer' AND e.status = 'approved' AND e.hidden_at IS NOT NULL AND e.reports_alerted_at IS NULL;

  IF v_urgent + v_hidden > 0 THEN
    v_sent := 0;
    FOR r IN SELECT p.id, p.push_token FROM profiles p
              WHERE p.role = 'admin' LOOP
      BEGIN
        INSERT INTO notifications (user_id, title, body, type)
        VALUES (r.id, 'Etkinlikler', (v_urgent + v_hidden) || ' etkinlik acil bekliyor', 'admin_alert');
        req := private.push_one(r.push_token, 'Etkinlikler', (v_urgent + v_hidden) || ' etkinlik acil bekliyor',
                                jsonb_build_object('screen', 'admin', 'tab', 'events'));
        INSERT INTO push_log (user_id, kind, request_id) VALUES (r.id, 'event_review_urgent', req);
        v_sent := v_sent + 1;
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'event_review_alerts: one recipient failed (SQLSTATE %)', SQLSTATE;
      END;
    END LOOP;
    IF v_sent > 0 THEN
      UPDATE event_submissions q SET urgent_alerted_at = now()
       WHERE q.state = 'pending' AND q.urgent_alerted_at IS NULL
         AND (q.start_date < now() + interval '24 hours'
              OR coalesce((SELECT t.is_partner FROM place_event_terms t WHERE t.place_id = coalesce(q.owner_place_id, q.place_id)), false));
      UPDATE events SET reports_alerted_at = now() WHERE source = 'organizer' AND status = 'approved' AND hidden_at IS NOT NULL AND reports_alerted_at IS NULL;
      n := n + v_sent;
    END IF;
  END IF;

  -- summaries: the latest set time that has passed today fires once (its key is stored)
  v_slot := NULL;
  FOREACH v_t IN ARRAY s.summary_times LOOP
    IF (v_now::date + v_t::time) <= v_now AND (v_slot IS NULL OR v_t > v_slot) THEN v_slot := v_t; END IF;
  END LOOP;
  IF v_slot IS NOT NULL AND coalesce(st.last_summary_key, '') < (v_now::date)::text || 'T' || v_slot THEN
    SELECT count(*) INTO v_pending FROM event_submissions q WHERE q.state = 'pending' AND q.summarised_at IS NULL;
    v_sent := 0;
    IF v_pending > 0 THEN
      FOR r IN SELECT p.id, p.push_token FROM profiles p
                WHERE p.role = 'admin' LOOP
        BEGIN
          INSERT INTO notifications (user_id, title, body, type)
          VALUES (r.id, 'Etkinlikler', v_pending || ' etkinlik onay bekliyor', 'admin_alert');
          req := private.push_one(r.push_token, 'Etkinlikler', v_pending || ' etkinlik onay bekliyor',
                                  jsonb_build_object('screen', 'admin', 'tab', 'events'));
          INSERT INTO push_log (user_id, kind, request_id) VALUES (r.id, 'event_review_summary', req);
          v_sent := v_sent + 1;
        EXCEPTION WHEN OTHERS THEN
          RAISE WARNING 'event_review_alerts: one recipient failed (SQLSTATE %)', SQLSTATE;
        END;
      END LOOP;
      IF v_sent > 0 THEN
        UPDATE event_submissions SET summarised_at = now() WHERE state = 'pending' AND summarised_at IS NULL;
        n := n + v_sent;
      END IF;
    END IF;
    IF v_pending = 0 OR v_sent > 0 THEN
      UPDATE event_alert_state SET last_summary_key = (v_now::date)::text || 'T' || v_slot, last_summary_at = now() WHERE id;
    END IF;
  END IF;
  RETURN n;
END
$function$;
-- ─── 2. Proof: the body is 20261290's with exactly those edits, nothing else moved ───────────────────────
DO $chk$
DECLARE
  v_oid oid := to_regprocedure('public.event_review_alerts()');
  v_before text := current_setting('alertadmins.src_before');
  v_want text;
  v_src text;
BEGIN
  v_want := replace(v_before, E'  v_all    boolean;\n', '');
  v_want := replace(v_want, E'  v_all := s.write_mode = ''all'';\n', '');
  v_want := replace(v_want, ' AND (v_all OR EXISTS (SELECT 1 FROM event_testers x WHERE x.user_id = p.id))', '');
  SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = v_oid;
  IF v_src IS DISTINCT FROM v_want THEN
    RAISE EXCEPTION 'ALERT_ADMINS: the installed body is not the previous body with the recipient condition removed (md5 %). Aborting.', md5(v_src);
  END IF;
  IF md5(v_src) IS DISTINCT FROM '91a97d7a0bd1a1ecabf996384bcc2926' THEN RAISE EXCEPTION 'ALERT_ADMINS: the installed body does not hash to the expected value (md5 %).', md5(v_src); END IF;
  IF position('event_testers' IN v_src) > 0 OR position('v_all' IN v_src) > 0 THEN
    RAISE EXCEPTION 'ALERT_ADMINS: the body still names event_testers or v_all.';
  END IF;
  IF (length(v_src) - length(replace(v_src, 'p.role = ''admin'' LOOP', ''))) <> 2 * length('p.role = ''admin'' LOOP') THEN
    RAISE EXCEPTION 'ALERT_ADMINS: the recipient condition p.role = ''admin'' LOOP is not there exactly twice (the urgent loop and the summary loop).';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_oid AND p.prosecdef AND p.provolatile = 'v' AND p.prorettype = 'integer'::regtype
                    AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql') AND pg_get_userbyid(p.proowner) = 'postgres'
                    AND array_to_string(p.proconfig, ',') = 'search_path=public') THEN
    RAISE EXCEPTION 'ALERT_ADMINS: an attribute of event_review_alerts changed.';
  END IF;
  IF (SELECT coalesce(p.proacl::text, '') FROM pg_proc p WHERE p.oid = v_oid) IS DISTINCT FROM current_setting('alertadmins.acl') THEN
    RAISE EXCEPTION 'ALERT_ADMINS: the ACL of event_review_alerts changed.';
  END IF;
  RAISE NOTICE 'ALERT_ADMINS: body = previous body with the tester condition removed in both loops; attributes and ACL unchanged';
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
VALUES ('20261316_events_organiser_alert_all_admins.sql', '809cb4daebf1709f9f6ee66f312df254c0108c4e96336a52c2898f62386fe44a')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;
