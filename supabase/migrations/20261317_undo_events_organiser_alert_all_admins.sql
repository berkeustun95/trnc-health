-- ═══════════════════════════════════════════════════════════════════════════
-- 20261317 — UNDO of 20261316 (Events organiser: the review alert goes to every admin)
-- ═══════════════════════════════════════════════════════════════════════════
-- ledger:undo-of 20261316_events_organiser_alert_all_admins.sql
--
-- ⚠ NOT PART OF A NORMAL RELEASE. Written and kept so that taking the change back out is ONE approval. Apply it only on Berke's explicit go.
--
-- WHAT IT DOES: puts public.event_review_alerts() back to the exact body 20261290 installed (md5(prosrc) asserted before and after). Nothing else moves
-- (owner, ACL, attributes asserted unchanged).
-- WHO GETS THE ALERT AFTER IT: exactly as after 20261290 and before 20261316: write_mode 'all' tells every admin; 'off' and 'testers' tell only the admins who
-- are also on the tester list. Only accounts with role admin are ever told.
-- AN ITEM THAT IS WAITING at that moment (nobody told yet) is simply handled by the old rule from the next timer run on. This file sends nothing and never
-- calls the function.
-- IT REFUSES (nothing applied) unless: 20261316 is in the ledger; the live body is exactly the one 20261316 installed (a later change is never overwritten);
--   the attributes and privileges are the ones 20261290 gave the function.
-- If 20261291 (the undo of 20261290) was applied first the function is gone and this file refuses; the ledger row of 20261316 then stays as a stale record
--   (verify_schema.sql filters its token in that state).
-- The ledger row of 20261316 is removed in the same transaction, so 20261316 can be applied again.
-- It does NOT require 20261312, and it is independent of 20261313 (the undo of 20261312): the two undos can be applied in either order.
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $pre$
DECLARE
  v_oid oid := to_regprocedure('public.event_review_alerts()');
  v_alladm constant text := '91a97d7a0bd1a1ecabf996384bcc2926';  -- md5(prosrc) of 20261316's body
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261316_events_organiser_alert_all_admins.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261316_events_organiser_alert_all_admins.sql is not recorded in the ledger, there is nothing to undo. Nothing applied.';
  END IF;
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'REFUSING: public.event_review_alerts() is missing (20261290 undone?). Nothing applied.';
  END IF;
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = v_oid) IS DISTINCT FROM v_alladm THEN
    RAISE EXCEPTION 'REFUSING: the live body of public.event_review_alerts() is not the one 20261316 installed (changed since, or already restored). Nothing applied.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_oid AND p.prosecdef AND p.provolatile = 'v' AND p.prorettype = 'integer'::regtype
                    AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql') AND pg_get_userbyid(p.proowner) = 'postgres'
                    AND array_to_string(p.proconfig, ',') = 'search_path=public') THEN
    RAISE EXCEPTION 'REFUSING: event_review_alerts is not SECURITY DEFINER / VOLATILE / plpgsql / integer / owned by postgres / search_path public. Nothing applied.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p, aclexplode(p.proacl) a WHERE p.oid = v_oid AND a.privilege_type = 'EXECUTE'
                AND (a.grantee = 0 OR pg_get_userbyid(a.grantee) IN ('anon', 'authenticated')))
     OR NOT has_function_privilege('service_role', v_oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'REFUSING: event_review_alerts EXECUTE is not service_role-only. Nothing applied.';
  END IF;
  PERFORM set_config('alertadmins.acl', (SELECT coalesce(p.proacl::text, '') FROM pg_proc p WHERE p.oid = v_oid), true);
END $pre$;

-- the exact body 20261290 installed
CREATE OR REPLACE FUNCTION public.event_review_alerts()
 RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  s        public.event_admin_settings%ROWTYPE;
  st       public.event_alert_state%ROWTYPE;
  v_all    boolean;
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
  v_all := s.write_mode = 'all';

  SELECT count(*) INTO v_urgent FROM event_submissions q
    LEFT JOIN place_event_terms t ON t.place_id = coalesce(q.owner_place_id, q.place_id)
   WHERE q.state = 'pending' AND q.urgent_alerted_at IS NULL AND (q.start_date < now() + interval '24 hours' OR coalesce(t.is_partner, false));
  SELECT count(*) INTO v_hidden FROM events e WHERE e.source = 'organizer' AND e.status = 'approved' AND e.hidden_at IS NOT NULL AND e.reports_alerted_at IS NULL;

  IF v_urgent + v_hidden > 0 THEN
    v_sent := 0;
    FOR r IN SELECT p.id, p.push_token FROM profiles p
              WHERE p.role = 'admin' AND (v_all OR EXISTS (SELECT 1 FROM event_testers x WHERE x.user_id = p.id)) LOOP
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
                WHERE p.role = 'admin' AND (v_all OR EXISTS (SELECT 1 FROM event_testers x WHERE x.user_id = p.id)) LOOP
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
-- verification:begin
DO $chk$
DECLARE v_oid oid := to_regprocedure('public.event_review_alerts()');
BEGIN
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = v_oid) IS DISTINCT FROM '1759a47eec76d41e2a174b1cb7e84535' THEN
    RAISE EXCEPTION 'UNDO_ALERT_ADMINS: the restored body does not hash to 20261290''s (md5 %).', (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = v_oid);
  END IF;
  IF (SELECT p.prosrc FROM pg_proc p WHERE p.oid = v_oid) NOT LIKE '%event_testers%' THEN RAISE EXCEPTION 'UNDO_ALERT_ADMINS: the body does not carry the tester condition again.'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_oid AND p.prosecdef AND p.provolatile = 'v' AND p.prorettype = 'integer'::regtype
                    AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql') AND pg_get_userbyid(p.proowner) = 'postgres'
                    AND array_to_string(p.proconfig, ',') = 'search_path=public') THEN
    RAISE EXCEPTION 'UNDO_ALERT_ADMINS: an attribute of event_review_alerts changed.';
  END IF;
  IF (SELECT coalesce(p.proacl::text, '') FROM pg_proc p WHERE p.oid = v_oid) IS DISTINCT FROM current_setting('alertadmins.acl') THEN
    RAISE EXCEPTION 'UNDO_ALERT_ADMINS: the ACL of event_review_alerts changed.';
  END IF;
END $chk$;
-- verification:end

DELETE FROM public.schema_migrations_applied WHERE filename = '20261316_events_organiser_alert_all_admins.sql';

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
VALUES ('20261317_undo_events_organiser_alert_all_admins.sql', '4a5e68209ca987875687ce7ce6d508cbba004b7d60c10cef1852424cad0ecf9e')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;
