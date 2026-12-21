-- ═══════════════════════════════════════════════════════════════════════════════════════════════════
-- 20261306 — Events: map positions for eight upcoming Gişe Kıbrıs events at five venues (step 2B)
-- ═══════════════════════════════════════════════════════════════════════════════════════════════════
--
-- Data only. No table, column, constraint, policy, grant, trigger or function is created or changed.
--
-- WHY: five venues in the partner's feed had no map position, so their events show in Etkinlikler but get no pin on the Keşfet map
-- and no Şimdi pin. Berke read the five points off Google Maps and confirmed them on 16 Dec; go for 2B on 19 Dec.
--   kolektif        (Girne, Karaoğlanoğlu Cd 323)  35.342681, 33.2481882
--   KAPI Lefkoşa    (Lefkoşa, Tanzimat Sk)         35.1802749, 33.3590582
--   Elizabeth Club  (Girne, Dr. Fazıl Küçük Cd)    35.3305554, 33.3341724
--   Cheetah Club    (Girne, Ecevit Cd 176)         35.3217273, 33.3194
--   Red Moon        (Lefkoşa, Google "MOON Nicosia") 35.1943762, 33.3475422
-- The same five, with the same numbers, go into scripts/gisekibris-venues.json in the same PR: the daily import rewrites latitude and
-- longitude of every feed event from that file, so without them the 06:15 run would set these rows back to empty.
-- scripts/test-events-venue-pins-sql.mjs asserts the five name/point pairs here and in the file are identical.
--
-- CHANGED (matched by id; source, external_id, venue name and start_date must agree; times are Cyprus time):
--   76653d91-56e3-457d-9441-fa2851fe1bcb  PURA VİDA CANDLES             Sat 19 Dec 14:00  kolektif
--   44f5d4b8-848e-468a-8459-79ae11b48b83  SECRET PROJECT                Sat 19 Dec 21:30  Red Moon
--   9e25ea8e-7015-419c-8287-ea59e90db087  DJ FERE – YALDA NIGHT         Mon 21 Dec 23:00  Elizabeth Club
--   c48493ec-dc38-4d88-8234-d0246e352d65  COFFEE WORKSHOP               Tue 22 Dec 18:30  kolektif
--   cd4642b9-f922-4dee-843c-4db60453d1c9  KOKTEYL WORKSHOP              Wed 23 Dec 18:30  kolektif
--   e0a043c7-bf65-4ca3-afea-75680749a24e  PAINT & SIP WITH BEYZA        Sat 26 Dec 14:00  kolektif
--   55709375-d244-477e-bf9d-3d77ad1280c7  TECHNOPORT | NYE WITH PLAN B  Thu 31 Dec 21:00  KAPI Lefkoşa
--   3d5c1a3d-f315-4bc3-b6bb-3b7b2d7351d7  CHEETAH NEW YEAR PARTY        Thu 31 Dec 22:00  Cheetah Club
-- Past events at these venues are left as they are (no position): the app does not show them and the import never touches them.
-- KTÖS Salon, Bliss Bar and Retro Lefke are NOT touched: no confirmed location.
--
-- MUST NOT CHANGE: every other row of events, asserted byte-identical before and after.
--
-- UNDO: 20261307 (applied only on Berke's go) empties these eight positions again. It holds only together with removing the five
-- entries from scripts/gisekibris-venues.json: with them on main, the next import writes the positions back.
--
-- GUARDS, in one DO block, so any RAISE rolls back the whole file:
--   1. No trigger on events may be able to notify someone (an INSERT into notifications, net.http_*, pg_notify, notify_*(); an empty
--      body also refuses). This UPDATE (latitude, longitude) fires ev_guard_write only, which lets the postgres role through;
--      events_set_nightlife fires on category, place_id, location, nightlife_override only; events_before_delete on DELETE only.
--   2. Each id must be exactly one approved gisekibris row with the expected external_id, venue name and start_date, and no position
--      yet (latitude and longitude both empty). Otherwise RAISE: nothing is changed.
--   3. Exactly eight rows change, each to its venue's point; every other row of events is identical before and after (the table is
--      locked against writers).
--
-- NO PUSH: no push job selects on latitude or longitude. The rows stay approved; only where they are drawn changes.
-- WHO CAN READ / WRITE WHAT: unchanged. The file runs as postgres; app users read status = 'approved' rows only.

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

LOCK TABLE public.events IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE
  -- One row per event. lat/lng are JSON numbers read as numeric (exact). Venue points: see the header.
  c_pins   constant jsonb := '[
    {"id": "76653d91-56e3-457d-9441-fa2851fe1bcb", "external_id": "gk-cmx4pn6vg0032cxqx45j6hsz7", "venue": "kolektif", "start_date": "2026-12-19 12:00:00+00", "title": "PURA VİDA CANDLES", "lat": 35.342681, "lng": 33.2481882},
    {"id": "44f5d4b8-848e-468a-8459-79ae11b48b83", "external_id": "gk-cmwxm5jwo001eecxdd49p2tni", "venue": "Red Moon", "start_date": "2026-12-19 19:30:00+00", "title": "SECRET PROJECT", "lat": 35.1943762, "lng": 33.3475422},
    {"id": "9e25ea8e-7015-419c-8287-ea59e90db087", "external_id": "gk-cmwvver6000aucxntuw4yvs1v", "venue": "Elizabeth Club", "start_date": "2026-12-21 21:00:00+00", "title": "DJ FERE – YALDA NIGHT", "lat": 35.3305554, "lng": 33.3341724},
    {"id": "c48493ec-dc38-4d88-8234-d0246e352d65", "external_id": "gk-cmxopuu9s00kxecz1wdjm1bop", "venue": "kolektif", "start_date": "2026-12-22 16:30:00+00", "title": "COFFEE WORKSHOP", "lat": 35.342681, "lng": 33.2481882},
    {"id": "cd4642b9-f922-4dee-843c-4db60453d1c9", "external_id": "gk-cmx4pswei003tecgnyo2nw9zw", "venue": "kolektif", "start_date": "2026-12-23 16:30:00+00", "title": "KOKTEYL WORKSHOP", "lat": 35.342681, "lng": 33.2481882},
    {"id": "e0a043c7-bf65-4ca3-afea-75680749a24e", "external_id": "gk-cmx4pyaho0043ecgn1wl7nhlh", "venue": "kolektif", "start_date": "2026-12-26 12:00:00+00", "title": "PAINT & SIP WITH BEYZA", "lat": 35.342681, "lng": 33.2481882},
    {"id": "55709375-d244-477e-bf9d-3d77ad1280c7", "external_id": "gk-cmwl4jy3g01hpcx00epsbeckc", "venue": "KAPI Lefkoşa", "start_date": "2026-12-31 19:00:00+00", "title": "TECHNOPORT | NYE WITH PLAN B", "lat": 35.1802749, "lng": 33.3590582},
    {"id": "3d5c1a3d-f315-4bc3-b6bb-3b7b2d7351d7", "external_id": "gk-cmxoiewa500encxl7gychzd0c", "venue": "Cheetah Club", "start_date": "2026-12-31 20:00:00+00", "title": "CHEETAH NEW YEAR PARTY", "lat": 35.3217273, "lng": 33.3194}
  ]';
  p        record;
  e        record;
  v_bad    text;
  v_rows   int;
  v_before text;
  v_after  text;
BEGIN
  SELECT string_agg(t.tgname, ', ' ORDER BY t.tgname) INTO v_bad
    FROM pg_trigger t JOIN pg_proc pr ON pr.oid = t.tgfoid
   WHERE t.tgrelid = 'public.events'::regclass AND NOT t.tgisinternal
     AND (pr.prosrc = '' OR pr.prosrc ~* '(into\s+(public\.)?notifications|net\.http_|pg_notify|notify_\w+\s*\()');
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'a trigger on events could notify someone (%); nothing was changed', v_bad; END IF;

  FOR p IN SELECT * FROM (SELECT * FROM jsonb_to_recordset(c_pins) AS r(id uuid, external_id text, venue text, start_date timestamptz, title text, lat numeric, lng numeric)) q ORDER BY start_date, id LOOP
    SELECT x.status, x.source, x.external_id, x.organizer_name, x.start_date, x.latitude, x.longitude INTO e FROM public.events x WHERE x.id = p.id;
    IF NOT FOUND OR e.source IS DISTINCT FROM 'gisekibris' OR e.external_id IS DISTINCT FROM p.external_id
       OR e.organizer_name IS DISTINCT FROM p.venue OR e.start_date IS DISTINCT FROM p.start_date THEN
      RAISE EXCEPTION '% (%) is not the expected gisekibris row; nothing was changed', p.title, p.venue;
    END IF;
    IF e.status IS DISTINCT FROM 'approved' THEN
      RAISE EXCEPTION '% (%) is % now, not approved; nothing was changed', p.title, p.venue, e.status;
    END IF;
    IF e.latitude IS NOT NULL OR e.longitude IS NOT NULL THEN
      RAISE EXCEPTION '% (%) already has a position (%, %); nothing was changed', p.title, p.venue, e.latitude, e.longitude;
    END IF;
  END LOOP;

  SELECT md5(string_agg(x::text, '|' ORDER BY x.id)) INTO v_before FROM public.events x WHERE x.id NOT IN (SELECT q.id FROM (SELECT * FROM jsonb_to_recordset(c_pins) AS r(id uuid, external_id text, venue text, start_date timestamptz, title text, lat numeric, lng numeric)) q);

  UPDATE public.events x SET latitude = v.lat, longitude = v.lng
    FROM (SELECT * FROM jsonb_to_recordset(c_pins) AS r(id uuid, external_id text, venue text, start_date timestamptz, title text, lat numeric, lng numeric)) v
   WHERE x.id = v.id AND x.external_id = v.external_id AND x.source = 'gisekibris' AND x.status = 'approved'
     AND x.latitude IS NULL AND x.longitude IS NULL;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows IS DISTINCT FROM 8 THEN RAISE EXCEPTION 'updated % row(s), expected 8; nothing was kept', v_rows; END IF;

  FOR p IN SELECT * FROM (SELECT * FROM jsonb_to_recordset(c_pins) AS r(id uuid, external_id text, venue text, start_date timestamptz, title text, lat numeric, lng numeric)) q ORDER BY start_date, id LOOP
    IF (SELECT count(*) FROM public.events x WHERE x.id = p.id AND x.latitude = p.lat AND x.longitude = p.lng) IS DISTINCT FROM 1 THEN
      RAISE EXCEPTION 'end state: % (%) does not read its venue point', p.title, p.venue;
    END IF;
    RAISE NOTICE 'PINNED % · % · % (%, %)', p.title, to_char(p.start_date AT TIME ZONE 'Asia/Nicosia', 'Dy DD Mon HH24:MI'), p.venue, p.lat, p.lng;
  END LOOP;

  SELECT md5(string_agg(x::text, '|' ORDER BY x.id)) INTO v_after FROM public.events x WHERE x.id NOT IN (SELECT q.id FROM (SELECT * FROM jsonb_to_recordset(c_pins) AS r(id uuid, external_id text, venue text, start_date timestamptz, title text, lat numeric, lng numeric)) q);
  IF v_after IS DISTINCT FROM v_before THEN RAISE EXCEPTION 'an event outside the eight changed; nothing was kept'; END IF;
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
VALUES ('20261306_events_gise_venue_pins_5.sql', '93fa5a956cad77f1600b3d78b7e33a4c98a123a820c316081b09f92be5d917a0')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;
