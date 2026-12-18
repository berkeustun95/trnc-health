-- ═══════════════════════════════════════════════════════════════════════════════════════════════════
-- 20261301 — Events: take one Gişe Kıbrıs event out of the list and the map (approved → rejected)
-- ═══════════════════════════════════════════════════════════════════════════════════════════════════
--
-- Data only. No table, column, constraint, policy, grant, trigger or function is created or changed.
--
-- WHY: STABİL X BOTTEGA left the partner's feed (last listed 16 Dec) and its Gişe page is gone (404, "Sayfa Bulunamadı", checked 17 Dec),
-- while the app still lists it with a ticket button to that dead page. It is NOT confirmed cancelled, so status 'cancelled' would be wrong.
-- Berke, 17 Dec: hide it (rule: hide a Gişe event once its page is gone). 'rejected' is what Admin → Events → Reject writes: status + rejection_reason.
-- Same treatment as 20261292.
--
-- CHANGED (matched by id; external_id, source and start_date must agree; times are Cyprus time):
--   efb86fde-9398-4ade-a8a0-263db7afd8a4   STABİL X BOTTEGA · Fri 18 Dec 2026 22:00 · Bottega Club, Girne
--
-- MUST NOT CHANGE: every other row of events, asserted byte-identical before and after. No other date of this show is named here,
-- because none was read; the byte-identical guard covers all of them.
--
-- UNDO: 20261302 (applied only on Berke's go), or Admin → Events → rejected → Approve.
-- The daily import never writes status on an existing row, so a hidden event stays hidden until one of those is done.
--
-- GUARDS, in one DO block, so any RAISE rolls back the whole file (it is the only row, so a skip is a RAISE too):
--   1. The id must be exactly one gisekibris row with the expected external_id and start_date. Otherwise RAISE.
--   2. Not 'approved' any more (decided by hand meanwhile), or last_seen_at moved since 16 Dec 2026 04:16:34.36 UTC (the partner lists it
--      again): a NOTICE says SKIPPED, then RAISE, nothing changed.
--   3. No trigger on events may be able to notify someone (an INSERT into notifications, net.http_*, pg_notify, notify_*(); an empty body
--      also refuses). Not "exactly ev_guard_write": 20261290 adds events_set_nightlife and events_before_delete, and neither notifies.
--      With 20261290 applied this UPDATE (status, rejection_reason) fires only ev_guard_write, which lets the postgres role through;
--      events_set_nightlife fires on category, place_id, location, nightlife_override only and writes NEW.is_nightlife of this row alone;
--      events_before_delete fires on DELETE only.
--   4. Every other row of events is identical before and after (the table is locked against writers).
--   5. RAISE if this change would lift the reminder job's off-sale cap (see NO PUSH).
--
-- NO PUSH about this event: the push jobs that read events (send-event-reminders, send-weekend-digest) select by status, so a rejected
-- event is out of their reach. NO PUSH about OTHER events either: send-event-reminders holds back every off-sale push while more than 5
-- upcoming events, or more than 25% of the upcoming partner events, are off sale (window.ts offSaleCapped). Hiding one can end that
-- state and release pushes about unrelated events, so guard 5 refuses if the cap is on before and off after. People's saved plans are kept in event_going (the purge works on dates only) and return with an undo.
--
-- WHO CAN READ / WRITE WHAT: unchanged. The file runs as postgres; app users read status = 'approved' rows only.

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

LOCK TABLE public.events IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE
  c_reason constant text := 'Gişe page gone, hidden 17 Dec';
  e        record;
  v_bad    text;
  v_capped boolean;
  v_rows   int;
  v_before text;
  v_after  text;
BEGIN
  SELECT string_agg(t.tgname, ', ' ORDER BY t.tgname) INTO v_bad
    FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
   WHERE t.tgrelid = 'public.events'::regclass AND NOT t.tgisinternal
     AND (p.prosrc = '' OR p.prosrc ~* '(into\s+(public\.)?notifications|net\.http_|pg_notify|notify_\w+\s*\()');
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'a trigger on events could notify someone (%); nothing was changed', v_bad; END IF;

  -- The reminder job's cap, as in window.ts: more than 5 off-sale events, or more than 25% of the upcoming approved partner events.
  SELECT c.q > 5 OR (c.u > 0 AND c.q > 0.25 * c.u) INTO v_capped FROM (
    SELECT count(*) FILTER (WHERE x.status IN ('approved', 'cancelled') AND private.event_off_sale(x)) AS q,
           count(*) FILTER (WHERE x.status = 'approved' AND x.source = 'gisekibris') AS u
      FROM public.events x WHERE x.start_date > now()) c;

  SELECT x.status, x.source, x.external_id, x.start_date, x.last_seen_at INTO e FROM public.events x WHERE x.id = 'efb86fde-9398-4ade-a8a0-263db7afd8a4';
  IF NOT FOUND OR e.source IS DISTINCT FROM 'gisekibris' OR e.external_id IS DISTINCT FROM 'gk-cmxd8fsbl00ueec0vq1wjzr5q'
     OR e.start_date IS DISTINCT FROM timestamptz '2026-12-18 20:00:00+00' THEN
    RAISE EXCEPTION 'STABİL X BOTTEGA, Fri 18 Dec 2026 22:00 is not the expected gisekibris row; nothing was changed';
  END IF;
  IF e.status IS DISTINCT FROM 'approved' THEN
    RAISE NOTICE 'SKIPPED: status is already %', e.status;
    RAISE EXCEPTION 'the event is not approved any more; nothing was changed';
  END IF;
  IF e.last_seen_at IS DISTINCT FROM timestamptz '2026-12-16 04:16:34.36+00' THEN
    RAISE NOTICE 'SKIPPED: the partner listed it again (last seen %)', e.last_seen_at;
    RAISE EXCEPTION 'the partner listed the event again; nothing was changed';
  END IF;

  SELECT md5(string_agg(x::text, '|' ORDER BY x.id)) INTO v_before FROM public.events x WHERE x.id <> 'efb86fde-9398-4ade-a8a0-263db7afd8a4';

  UPDATE public.events SET status = 'rejected', rejection_reason = c_reason
   WHERE id = 'efb86fde-9398-4ade-a8a0-263db7afd8a4' AND external_id = 'gk-cmxd8fsbl00ueec0vq1wjzr5q' AND status = 'approved';
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'updated % row(s), expected 1', v_rows; END IF;
  RAISE NOTICE 'HIDDEN STABİL X BOTTEGA, Fri 18 Dec 2026 22:00';

  IF (SELECT count(*) FROM public.events x WHERE x.id = 'efb86fde-9398-4ade-a8a0-263db7afd8a4' AND x.status = 'rejected' AND x.rejection_reason = c_reason) IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'end state: the event does not read rejected with the reason';
  END IF;

  IF v_capped AND NOT (
    SELECT c.q > 5 OR (c.u > 0 AND c.q > 0.25 * c.u) FROM (
      SELECT count(*) FILTER (WHERE x.status IN ('approved', 'cancelled') AND private.event_off_sale(x)) AS q,
             count(*) FILTER (WHERE x.status = 'approved' AND x.source = 'gisekibris') AS u
        FROM public.events x WHERE x.start_date > now()) c) THEN
    RAISE EXCEPTION 'this would lift the off-sale push cap and could push people about other events; nothing was changed';
  END IF;

  SELECT md5(string_agg(x::text, '|' ORDER BY x.id)) INTO v_after FROM public.events x WHERE x.id <> 'efb86fde-9398-4ade-a8a0-263db7afd8a4';
  IF v_after IS DISTINCT FROM v_before THEN RAISE EXCEPTION 'an event outside the one changed; nothing was kept'; END IF;
END $$;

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
VALUES ('20261301_events_gise_hide_bottega.sql', '0d256167fa1ebdef31045fc6eb5317d2b46058b8102dfc658f3e5bd75f2614b5')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;
