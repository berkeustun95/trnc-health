-- ═══════════════════════════════════════════════════════════════════════════════════════════════════
-- 20261292 — Events: take three Gişe Kıbrıs events out of the list and the map (approved → rejected)
-- ═══════════════════════════════════════════════════════════════════════════════════════════════════
--
-- Data only. No table, column, constraint, policy, grant, trigger or function is created or changed.
--
-- WHY: these three left the partner's feed and their ticket pages answer 404, but the app still lists them. They are NOT confirmed
-- cancelled, so status 'cancelled' would be wrong. 'rejected' is what Admin → Events → Reject writes: status + rejection_reason.
--
-- CHANGED (matched by id; external_id and start_date must agree; times are Cyprus time):
--   0f162cc6-e417-4d62-b2ca-6e0bd156c5b0   Yusuf Bilal Altıntaş - Stand Up · Sat 19 Dec 2026 20:00 · Mısırlızade Sahnesi, Lefkoşa
--   fc57de56-2271-473f-b51f-5ca18d2427ea   Oğuzhan’la Şaşaalı Geceler · Sat 19 Dec 2026 20:00 · Golden Cage, Girne
--   1a876a2d-447b-423d-99b9-5a08e3ccf12d   Maskeliler · Wed 23 Dec 2026 20:00 · Rüstem Kitabevi, Lefkoşa
--
-- MUST NOT CHANGE (other dates of the same shows; asserted byte-identical, like every other row of events):
--   a20324d4-f534-4ae5-afd0-56c0dcc1eca3   Maskeliler, Wed 16 Dec 2026 20:00
--   fcc166ce-900c-4112-b937-71284981f903   Oğuzhan’la Şaşaalı Geceler, Sat 26 Dec 2026 20:00
--   b981923d-a9d6-4874-a9f1-a3d0bbefd3e2   Oğuzhan’la Şaşaalı Geceler Yılbaşı Özel, Thu 31 Dec 2026 20:30
--
-- UNDO, per event: 20261293, 20261294, 20261295 (one file per event), or Admin → Events → rejected → Approve.
-- The daily import never writes status on an existing row, so a hidden event stays hidden until one of those is done.
--
-- GUARDS, in one DO block, so any RAISE rolls back the whole file:
--   1. Each id must be exactly one gisekibris row with the expected external_id and start_date. Otherwise RAISE.
--   2. SKIPPED with a NOTICE: an event that is no longer 'approved' (decided by hand meanwhile), or whose last_seen_at moved since
--      15 Dec 2026 (the partner lists it again). One skipped event does not hold back the others; if all are skipped, RAISE.
--      A NOTICE does not reach the workflow log, so after the apply the three rows are read back: a skipped one still shows in the app.
--   3. The triggers on events must be exactly ev_guard_write (read live on 7 Dec 2026), which notifies nobody.
--   4. Every row of events outside the changed ids is identical before and after (the table is locked against writers).
--   5. RAISE if this change would lift the reminder job's off-sale cap (see NO PUSH).
--
-- NO PUSH about these three: the push jobs that read events (send-event-reminders, send-weekend-digest) select by status, so a rejected
-- event is out of their reach. NO PUSH about OTHER events either: send-event-reminders holds back every off-sale push while more than 5
-- upcoming events, or more than 25% of the upcoming partner events, are off sale (window.ts offSaleCapped). Hiding three can end that
-- state and release pushes about unrelated events, so guard 5 refuses if the cap is on before and off after. People's saved plans are kept in event_going (the purge works on dates only) and return with an undo.
--
-- WHO CAN READ / WRITE WHAT: unchanged. The file runs as postgres; app users read status = 'approved' rows only.

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

LOCK TABLE public.events IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE
  c_reason constant text := 'Left Gişe feed, hidden 15 Dec';
  r        record;
  e        record;
  v_done   uuid[] := '{}';
  v_names  text;
  v_capped boolean;
  v_rows   int;
  v_before text;
  v_after  text;
BEGIN
  SELECT string_agg(t.tgname, ', ' ORDER BY t.tgname) INTO v_names
    FROM pg_trigger t WHERE t.tgrelid = 'public.events'::regclass AND NOT t.tgisinternal;
  IF v_names IS DISTINCT FROM 'ev_guard_write' THEN
    RAISE EXCEPTION 'the triggers on events are not exactly ev_guard_write but: %; nothing was changed', coalesce(v_names, '<none>');
  END IF;

  -- The reminder job's cap, as in window.ts: more than 5 off-sale events, or more than 25% of the upcoming approved partner events.
  SELECT c.q > 5 OR (c.u > 0 AND c.q > 0.25 * c.u) INTO v_capped FROM (
    SELECT count(*) FILTER (WHERE x.status IN ('approved', 'cancelled') AND private.event_off_sale(x)) AS q,
           count(*) FILTER (WHERE x.status = 'approved' AND x.source = 'gisekibris') AS u
      FROM public.events x WHERE x.start_date > now()) c;

  FOR r IN
    SELECT * FROM (VALUES
      (uuid 'a20324d4-f534-4ae5-afd0-56c0dcc1eca3', 'gk-ZXcLMaUFAPUIKniFYjn9', timestamptz '2026-12-16 18:00:00+00', 'Maskeliler, Wed 16 Dec 2026 20:00'),
      (uuid 'fcc166ce-900c-4112-b937-71284981f903', 'gk-cmwdvxjw00091echdvb495odf', timestamptz '2026-12-26 18:00:00+00', 'Oğuzhan’la Şaşaalı Geceler, Sat 26 Dec 2026 20:00'),
      (uuid 'b981923d-a9d6-4874-a9f1-a3d0bbefd3e2', 'gk-cmwx5cs8h004jecucl1si0ua3', timestamptz '2026-12-31 18:30:00+00', 'Oğuzhan’la Şaşaalı Geceler Yılbaşı Özel, Thu 31 Dec 2026 20:30')
    ) AS k(id, external_id, start_at, label)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM public.events x WHERE x.id = r.id AND x.external_id = r.external_id AND x.start_date = r.start_at) THEN
      RAISE EXCEPTION 'the date that must stay is not as expected: %; nothing was changed', r.label;
    END IF;
  END LOOP;

  SELECT md5(string_agg(x::text, '|' ORDER BY x.id)) INTO v_before
    FROM public.events x WHERE x.id NOT IN ('0f162cc6-e417-4d62-b2ca-6e0bd156c5b0', 'fc57de56-2271-473f-b51f-5ca18d2427ea', '1a876a2d-447b-423d-99b9-5a08e3ccf12d');

  FOR r IN
    SELECT * FROM (VALUES
      (uuid '0f162cc6-e417-4d62-b2ca-6e0bd156c5b0', 'gk-Xz2PcM8zcsO4M9GmZFCb', timestamptz '2026-12-19 18:00:00+00', timestamptz '2026-11-18 13:04:17.174+00', 'Yusuf Bilal Altıntaş - Stand Up, Sat 19 Dec 2026 20:00'),
      (uuid 'fc57de56-2271-473f-b51f-5ca18d2427ea', 'gk-cmwdvwt1f0090echd1lqr4l6b', timestamptz '2026-12-19 18:00:00+00', timestamptz '2026-12-12 04:16:41.494+00', 'Oğuzhan’la Şaşaalı Geceler, Sat 19 Dec 2026 20:00'),
      (uuid '1a876a2d-447b-423d-99b9-5a08e3ccf12d', 'gk-iJde8UZp2mFNErAX9Yh0', timestamptz '2026-12-23 18:00:00+00', timestamptz '2026-12-01 22:39:45.018+00', 'Maskeliler, Wed 23 Dec 2026 20:00')
    ) AS m(id, external_id, start_at, seen_at, label)
  LOOP
    SELECT x.status, x.source, x.external_id, x.start_date, x.last_seen_at INTO e FROM public.events x WHERE x.id = r.id;
    IF NOT FOUND OR e.source IS DISTINCT FROM 'gisekibris' OR e.external_id IS DISTINCT FROM r.external_id
       OR e.start_date IS DISTINCT FROM r.start_at THEN
      RAISE EXCEPTION '% is not the expected gisekibris row; nothing was changed', r.label;
    END IF;
    IF e.status IS DISTINCT FROM 'approved' THEN
      RAISE NOTICE 'SKIPPED %: status is already %', r.label, e.status;
      CONTINUE;
    END IF;
    IF e.last_seen_at IS DISTINCT FROM r.seen_at THEN
      RAISE NOTICE 'SKIPPED %: the partner listed it again (last seen %)', r.label, e.last_seen_at;
      CONTINUE;
    END IF;

    UPDATE public.events SET status = 'rejected', rejection_reason = c_reason
     WHERE id = r.id AND external_id = r.external_id AND status = 'approved';
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows IS DISTINCT FROM 1 THEN RAISE EXCEPTION '% updated % row(s), expected 1', r.label, v_rows; END IF;
    v_done := v_done || r.id;
    RAISE NOTICE 'HIDDEN %', r.label;
  END LOOP;

  IF cardinality(v_done) = 0 THEN RAISE EXCEPTION 'all three were skipped (see the notices); nothing was changed'; END IF;

  IF (SELECT count(*) FROM public.events x WHERE x.id = ANY (v_done) AND x.status = 'rejected' AND x.rejection_reason = c_reason)
       IS DISTINCT FROM cardinality(v_done)::bigint THEN
    RAISE EXCEPTION 'end state: not every hidden event reads rejected with the reason';
  END IF;

  IF v_capped AND NOT (
    SELECT c.q > 5 OR (c.u > 0 AND c.q > 0.25 * c.u) FROM (
      SELECT count(*) FILTER (WHERE x.status IN ('approved', 'cancelled') AND private.event_off_sale(x)) AS q,
             count(*) FILTER (WHERE x.status = 'approved' AND x.source = 'gisekibris') AS u
        FROM public.events x WHERE x.start_date > now()) c) THEN
    RAISE EXCEPTION 'this would lift the off-sale push cap and could push people about other events; nothing was changed';
  END IF;

  SELECT md5(string_agg(x::text, '|' ORDER BY x.id)) INTO v_after
    FROM public.events x WHERE x.id NOT IN ('0f162cc6-e417-4d62-b2ca-6e0bd156c5b0', 'fc57de56-2271-473f-b51f-5ca18d2427ea', '1a876a2d-447b-423d-99b9-5a08e3ccf12d');
  IF v_after IS DISTINCT FROM v_before THEN RAISE EXCEPTION 'an event outside the three changed; nothing was kept'; END IF;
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
VALUES ('20261292_events_gise_hide_three.sql', '0e1815bdadb24bfb61677a4a017e323caae0c475fae70ee5dcbd47eac1fbbb51')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;
