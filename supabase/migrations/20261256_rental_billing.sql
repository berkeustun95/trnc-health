-- ═══════════════════════════════════════════════════════════════════════════
-- 20261256 — Araç Kiralama Slice 2 (1/3): the section launch date, the listing start stamp, billing view, promoted firms
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Builds on 20261255 (rental firms). Contents:
--   1. private.rental_settings: ONE row, section_launched_on (date, NULL until the section goes live).
--   2. private.rental_firm_ops: promoted / promoted_since (tracking only, no money logic) and free_reminder_sent_at.
--   3. private.rental_today(): today's date in Asia/Famagusta (the one clock every rental rule reads).
--   4. private.rental_firm_ops_guard() extended: a DEMO firm can never carry a listing start date (the dealers CHECK keeps a
--      demo firm off-air; this keeps it out of the billing books too). LISTING_START_WRITE_ONCE and PARTNER_NO_WRITE_ONCE stay
--      exactly as 20261255 wrote them: that trigger is the ONLY rule for the start date. There is NO correction or restart
--      function (Berke: the start date is set once and never restarted).
--   5. public.admin_rental_mark_section_launched(): the go-live stamp. Sets section_launched_on to today (Famagusta) if it is
--      still empty, and in the same transaction gives every firm that is active AND approved AND not a demo and has no start
--      date yet that same date. A second call changes nothing and returns the date it already holds.
--   6. public.admin_rental_set_live(uuid, boolean) REPLACED: every 20261255 refusal stays, in the same order (NOT_ADMIN,
--      BAD_INPUT, NOT_A_RENTAL_FIRM, NOT_APPROVED, IS_DEMO, NO_CONTACT, NO_CARS). New: switching a firm ON after the section
--      has launched stamps today as its listing start date if it has none. Before the launch it activates without a stamp
--      (the launch stamps it). Switching OFF never touches the date; switching back ON keeps it (write-once).
--   7. public.admin_rental_set_promoted(uuid, boolean), public.admin_rental_mark_reminder_sent(uuid),
--      public.admin_rental_billing(): the billing view (free period = start date + 6 months, computed on read, never stored;
--      "warn" = within 30 days of its end and no reminder sent yet).
--
-- WHO CAN READ / WRITE AFTER THIS FILE
--   private.rental_settings: NO privilege for anon, authenticated, service_role or PUBLIC (table, columns), RLS on with 0
--     policies. Only the admin functions below (owner postgres) reach it. It holds one date.
--   private.rental_firm_ops (new columns promoted, promoted_since, free_reminder_sent_at): same posture as before, no client
--     privilege at all, RLS on, 0 policies; written only by the admin functions below.
--   Admin functions (the three new writers, the billing read and the replaced set_live): SECURITY DEFINER, owner postgres,
--     search_path empty, EXECUTE for authenticated only (not anon, not PUBLIC, not service_role). Each refuses at its FIRST
--     statement with NOT_ADMIN unless public.is_admin() AND NOT is_anonymous_session(): a guest, a normal user and a
--     signed-out caller are all refused. No customer can read any of it, and nobody but an admin can write any of it.
--   private.rental_today(): no client EXECUTE (called only from the functions above).
--   Nothing here is readable or writable from the app by anyone but an admin. The listing start date, once set, can never
--   change, for anybody, through any path (the trigger refuses even the database owner's UPDATE).
--
-- Public logs: no user totals, ids or firm names are printed. The self-test uses fictional throwaway rows inside a
-- sub-transaction that is rolled back; what it captured is restored.
--
-- Apply: supabase-migrate with 20261257 and 20261258 in ONE run (dry first, then -f apply=true after Berke's go).
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ─── Pre-state ──────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261255_rental_firms.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261255_rental_firms.sql is not recorded (apply it first). Nothing applied.';
  END IF;
  IF to_regclass('private.rental_firm_ops') IS NULL OR to_regprocedure('private.rental_firm_ops_guard()') IS NULL
     OR to_regprocedure('public.admin_rental_set_live(uuid,boolean)') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: the 20261255 objects are missing. Nothing applied.';
  END IF;
  IF to_regclass('private.rental_settings') IS NOT NULL THEN
    RAISE EXCEPTION 'REFUSING: private.rental_settings already exists. Nothing applied.';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'private' AND table_name = 'rental_firm_ops'
              AND column_name IN ('promoted', 'promoted_since', 'free_reminder_sent_at')) THEN
    RAISE EXCEPTION 'REFUSING: private.rental_firm_ops already has one of the new columns. Nothing applied.';
  END IF;
  IF EXISTS (SELECT 1 FROM private.rental_firm_ops WHERE listing_start_date IS NOT NULL) THEN
    RAISE EXCEPTION 'REFUSING: a listing start date exists before the section launch was built. Nothing applied.';
  END IF;
END $$;

-- ─── 1. private.rental_settings ─────────────────────────────────────────────
CREATE TABLE private.rental_settings (
  id                  boolean     NOT NULL DEFAULT true,
  section_launched_on date,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rental_settings_pkey PRIMARY KEY (id),
  CONSTRAINT rental_settings_single_row_check CHECK (id)
);
ALTER TABLE private.rental_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.rental_settings FROM PUBLIC, anon, authenticated, service_role;
INSERT INTO private.rental_settings (id) VALUES (true);
COMMENT ON TABLE private.rental_settings IS
  'Araç Kiralama settings, exactly one row (CHECK id). section_launched_on = the day (Asia/Famagusta) the rental section went live; NULL until admin_rental_mark_section_launched() runs. No privilege for any client role or service_role; RLS on, no policy. 20261256.';

-- ─── 2. private.rental_firm_ops: promoted + reminder ────────────────────────
ALTER TABLE private.rental_firm_ops
  ADD COLUMN promoted              boolean     NOT NULL DEFAULT false,
  ADD COLUMN promoted_since        date,
  ADD COLUMN free_reminder_sent_at timestamptz;
ALTER TABLE private.rental_firm_ops
  ADD CONSTRAINT rental_firm_ops_promoted_check CHECK (promoted = (promoted_since IS NOT NULL));
COMMENT ON COLUMN private.rental_firm_ops.promoted IS 'Firm is promoted (tracking only; no money logic anywhere). promoted_since is set exactly when this is true. 20261256.';
COMMENT ON COLUMN private.rental_firm_ops.free_reminder_sent_at IS 'When the admin marked the end-of-free-period reminder as sent to the firm; NULL = not sent. 20261256.';

-- ─── 3. private.rental_today() ──────────────────────────────────────────────
CREATE OR REPLACE FUNCTION private.rental_today()
  RETURNS date
  LANGUAGE sql
  STABLE
  SET search_path = ''
AS $fn$
  SELECT (pg_catalog.now() AT TIME ZONE 'Asia/Famagusta')::date
$fn$;
ALTER FUNCTION private.rental_today() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.rental_today() FROM PUBLIC, anon, authenticated;
COMMENT ON FUNCTION private.rental_today() IS 'Today in Asia/Famagusta (the clock of every Araç Kiralama rule; never Europe/Istanbul). No client EXECUTE. 20261256.';

-- ─── 4. The write-once guard, plus: a demo firm never carries a start date ──
CREATE OR REPLACE FUNCTION private.rental_firm_ops_guard()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = ''
AS $fn$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.listing_start_date IS NOT NULL AND NEW.listing_start_date IS DISTINCT FROM OLD.listing_start_date THEN
      RAISE EXCEPTION 'LISTING_START_WRITE_ONCE' USING ERRCODE = 'P0001';
    END IF;
    IF OLD.partner_no IS NOT NULL AND NEW.partner_no IS DISTINCT FROM OLD.partner_no THEN
      RAISE EXCEPTION 'PARTNER_NO_WRITE_ONCE' USING ERRCODE = 'P0001';
    END IF;
    NEW.updated_at := now();
  END IF;
  IF NEW.listing_start_date IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.dealers d WHERE d.id = NEW.dealer_id AND d.is_demo) THEN
    RAISE EXCEPTION 'DEMO_NO_LISTING_START' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$fn$;
ALTER FUNCTION private.rental_firm_ops_guard() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.rental_firm_ops_guard() FROM PUBLIC, anon, authenticated;

-- ─── 5. Admin functions ─────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.admin_rental_mark_section_launched()
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
DECLARE
  v_date    date;
  v_stamped integer;
BEGIN
  IF NOT public.is_admin() OR public.is_anonymous_session() THEN
    RAISE EXCEPTION 'NOT_ADMIN' USING ERRCODE = '42501';
  END IF;
  SELECT s.section_launched_on INTO v_date FROM private.rental_settings s WHERE s.id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SETTINGS_MISSING' USING ERRCODE = 'P0001'; END IF;
  IF v_date IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('section_launched_on', v_date, 'already_launched', true, 'firms_stamped', 0);
  END IF;
  v_date := private.rental_today();
  UPDATE private.rental_settings s SET section_launched_on = v_date, updated_at = pg_catalog.now() WHERE s.id;
  UPDATE private.rental_firm_ops o SET listing_start_date = v_date
    FROM public.dealers d
   WHERE d.id = o.dealer_id AND d.is_rental_company AND d.is_active AND NOT d.is_demo
     AND o.approval_state = 'approved' AND o.listing_start_date IS NULL;
  GET DIAGNOSTICS v_stamped = ROW_COUNT;
  RETURN pg_catalog.jsonb_build_object('section_launched_on', v_date, 'already_launched', false, 'firms_stamped', v_stamped);
END
$fn$;

CREATE OR REPLACE FUNCTION public.admin_rental_set_live(p_dealer uuid, p_live boolean)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
DECLARE
  v_demo     boolean;
  v_phone    text;
  v_whatsapp text;
  v_approval text;
  v_launched date;
BEGIN
  IF NOT public.is_admin() OR public.is_anonymous_session() THEN
    RAISE EXCEPTION 'NOT_ADMIN' USING ERRCODE = '42501';
  END IF;
  IF p_live IS NULL THEN RAISE EXCEPTION 'BAD_INPUT' USING ERRCODE = '22023'; END IF;
  SELECT d.is_demo, d.phone, d.whatsapp INTO v_demo, v_phone, v_whatsapp FROM public.dealers d WHERE d.id = p_dealer AND d.is_rental_company FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_A_RENTAL_FIRM' USING ERRCODE = 'P0001'; END IF;
  IF p_live THEN
    SELECT o.approval_state INTO v_approval FROM private.rental_firm_ops o WHERE o.dealer_id = p_dealer;
    IF v_approval IS DISTINCT FROM 'approved' THEN RAISE EXCEPTION 'NOT_APPROVED' USING ERRCODE = 'P0001'; END IF;
    IF v_demo THEN RAISE EXCEPTION 'IS_DEMO' USING ERRCODE = 'P0001'; END IF;
    IF pg_catalog.btrim(COALESCE(v_phone, '')) = '' AND pg_catalog.btrim(COALESCE(v_whatsapp, '')) = '' THEN
      RAISE EXCEPTION 'NO_CONTACT' USING ERRCODE = 'P0001';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.vehicles v
                    WHERE v.dealer_id = p_dealer AND v.source = 'dealer' AND v.intent = 'rent' AND v.status = 'active'
                      AND EXISTS (SELECT 1 FROM public.vehicle_images i WHERE i.vehicle_id = v.id)) THEN
      RAISE EXCEPTION 'NO_CARS' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  -- A shared lock on the settings row serialises this against admin_rental_mark_section_launched (which takes it FOR UPDATE):
  -- a firm switched on while the launch runs is either seen by the launch or sees the launch date here, never neither.
  SELECT s.section_launched_on INTO v_launched FROM private.rental_settings s WHERE s.id FOR SHARE;
  UPDATE public.dealers d SET is_active = p_live, updated_at = pg_catalog.now() WHERE d.id = p_dealer;
  IF p_live AND v_launched IS NOT NULL THEN
    UPDATE private.rental_firm_ops o SET listing_start_date = private.rental_today()
     WHERE o.dealer_id = p_dealer AND o.listing_start_date IS NULL;
  END IF;
END
$fn$;

CREATE OR REPLACE FUNCTION public.admin_rental_set_promoted(p_dealer uuid, p_promoted boolean)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
DECLARE v_demo boolean;
BEGIN
  IF NOT public.is_admin() OR public.is_anonymous_session() THEN
    RAISE EXCEPTION 'NOT_ADMIN' USING ERRCODE = '42501';
  END IF;
  IF p_promoted IS NULL THEN RAISE EXCEPTION 'BAD_INPUT' USING ERRCODE = '22023'; END IF;
  SELECT d.is_demo INTO v_demo FROM public.dealers d WHERE d.id = p_dealer AND d.is_rental_company;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_A_RENTAL_FIRM' USING ERRCODE = 'P0001'; END IF;
  IF v_demo THEN RAISE EXCEPTION 'IS_DEMO' USING ERRCODE = 'P0001'; END IF;
  PERFORM private.rental_ops_ensure(p_dealer);
  UPDATE private.rental_firm_ops o
     SET promoted = p_promoted,
         promoted_since = CASE WHEN p_promoted THEN COALESCE(o.promoted_since, private.rental_today()) ELSE NULL END
   WHERE o.dealer_id = p_dealer;
END
$fn$;

CREATE OR REPLACE FUNCTION public.admin_rental_mark_reminder_sent(p_dealer uuid)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
DECLARE v_demo boolean;
BEGIN
  IF NOT public.is_admin() OR public.is_anonymous_session() THEN
    RAISE EXCEPTION 'NOT_ADMIN' USING ERRCODE = '42501';
  END IF;
  SELECT d.is_demo INTO v_demo FROM public.dealers d WHERE d.id = p_dealer AND d.is_rental_company;
  IF v_demo THEN RAISE EXCEPTION 'IS_DEMO' USING ERRCODE = 'P0001'; END IF;
  PERFORM private.rental_ops_ensure(p_dealer);
  UPDATE private.rental_firm_ops o SET free_reminder_sent_at = COALESCE(o.free_reminder_sent_at, pg_catalog.now())
   WHERE o.dealer_id = p_dealer;
END
$fn$;

CREATE OR REPLACE FUNCTION public.admin_rental_billing()
  RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
DECLARE v_today date;
BEGIN
  IF NOT public.is_admin() OR public.is_anonymous_session() THEN
    RAISE EXCEPTION 'NOT_ADMIN' USING ERRCODE = '42501';
  END IF;
  v_today := private.rental_today();
  RETURN pg_catalog.jsonb_build_object(
    'section_launched_on', (SELECT s.section_launched_on FROM private.rental_settings s),
    'today', v_today,
    'firms', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'dealer_id', f.id, 'name', f.name, 'partner_no', f.partner_no, 'phone', f.phone, 'whatsapp', f.whatsapp,
               'listing_start_date', f.lsd, 'free_until', f.free_until,
               'warn', (f.lsd IS NOT NULL AND v_today >= f.free_until - 30 AND f.reminder IS NULL),
               'promoted', f.promoted, 'promoted_since', f.promoted_since, 'free_reminder_sent_at', f.reminder)
             ORDER BY f.sort_rank, f.partner_no NULLS LAST, f.name)
        FROM (
          SELECT d.id, d.name, d.phone, d.whatsapp, d.sort_rank, o.partner_no,
                 o.listing_start_date AS lsd,
                 (o.listing_start_date + interval '6 months')::date AS free_until,
                 COALESCE(o.promoted, false) AS promoted, o.promoted_since, o.free_reminder_sent_at AS reminder
            FROM public.dealers d LEFT JOIN private.rental_firm_ops o ON o.dealer_id = d.id
           WHERE d.is_rental_company AND NOT d.is_demo) f), '[]'::pg_catalog.jsonb));
END
$fn$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.admin_rental_mark_section_launched()', 'public.admin_rental_set_live(uuid,boolean)',
                           'public.admin_rental_set_promoted(uuid,boolean)', 'public.admin_rental_mark_reminder_sent(uuid)',
                           'public.admin_rental_billing()'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
END $$;

COMMENT ON FUNCTION public.admin_rental_mark_section_launched() IS
  'Admin only: stamps section_launched_on = today (Asia/Famagusta) if empty and gives every active + approved + non-demo firm without a start date that date, in one transaction. Returns {section_launched_on, already_launched, firms_stamped}; a second call changes nothing. 20261256.';
COMMENT ON FUNCTION public.admin_rental_set_live(uuid, boolean) IS
  'Admin only: the only path to dealers.is_active = true; refuses NOT_APPROVED / IS_DEMO / NO_CONTACT / NO_CARS (in that order). After the section launch, switching ON stamps today as listing_start_date when it is empty (write-once; OFF never touches it; before the launch no stamp). 20261255, 20261256.';
COMMENT ON FUNCTION public.admin_rental_set_promoted(uuid, boolean) IS
  'Admin only: promoted flag (tracking only); promoted_since = today when switched on (kept if already on), NULL when off; refuses a demo firm. 20261256.';
COMMENT ON FUNCTION public.admin_rental_mark_reminder_sent(uuid) IS
  'Admin only: stamps free_reminder_sent_at once (a second call keeps the first time). 20261256.';
COMMENT ON FUNCTION public.admin_rental_billing() IS
  'Admin only: {section_launched_on, today, firms[]} for every non-demo rental firm: dealer_id, name, partner_no, phone, whatsapp, listing_start_date, free_until (start + 6 months, computed), warn (today >= free_until - 30 days and no reminder sent), promoted, promoted_since, free_reminder_sent_at. 20261256.';

-- ─── Self-test (inside the transaction; a failure rolls the file back) ──────
-- Fictional throwaway rows inside a sub-transaction that is always rolled back. Nothing printed is user data, an id or a name.
DO $$
DECLARE
  v_admin  uuid;
  v_today  date := private.rental_today();
  v_prev   date;
  v_j      jsonb;
  v_msg    text;
  v_i      int;
  v_who    int;
  v_a uuid; v_b uuid; v_c uuid; v_e uuid; v_l uuid; v_m uuid; v_n uuid; v_z uuid; v_w1 uuid; v_w2 uuid; v_demo uuid;
  v_x      uuid;
  v_vid    uuid;
  v_elem   jsonb;
BEGIN
  SELECT p.id INTO v_admin FROM public.profiles p WHERE p.role = 'admin' ORDER BY p.id LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'need one admin profile to run the positive controls with'; END IF;
  SELECT s.section_launched_on INTO v_prev FROM private.rental_settings s;
  IF v_prev IS NOT NULL THEN RAISE EXCEPTION 'section_launched_on must be empty right after this file creates the table'; END IF;

  BEGIN
    PERFORM set_config('request.jwt.claims', pg_catalog.json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

    -- firms: L (live candidate), M and N (switched on after launch), A (active+approved), B (inactive), C (active, draft),
    -- E (active+approved with an old date), Z (appears after launch), W1/W2 (billing), D (demo)
    INSERT INTO public.dealers (slug, name, is_rental_company, is_active, phone) VALUES
      ('s2t-l', 'S2 test L', true, false, '0000000000') RETURNING id INTO v_l;
    INSERT INTO public.dealers (slug, name, is_rental_company, is_active, phone) VALUES
      ('s2t-m', 'S2 test M', true, false, '0000000000') RETURNING id INTO v_m;
    INSERT INTO public.dealers (slug, name, is_rental_company, is_active, phone) VALUES
      ('s2t-n', 'S2 test N', true, false, '0000000000') RETURNING id INTO v_n;
    INSERT INTO public.dealers (slug, name, is_rental_company, is_active, phone) VALUES
      ('s2t-a', 'S2 test A', true, true, '0000000000') RETURNING id INTO v_a;
    INSERT INTO public.dealers (slug, name, is_rental_company, is_active, phone) VALUES
      ('s2t-b', 'S2 test B', true, false, '0000000000') RETURNING id INTO v_b;
    INSERT INTO public.dealers (slug, name, is_rental_company, is_active, phone) VALUES
      ('s2t-c', 'S2 test C', true, true, '0000000000') RETURNING id INTO v_c;
    INSERT INTO public.dealers (slug, name, is_rental_company, is_active, phone) VALUES
      ('s2t-e', 'S2 test E', true, true, '0000000000') RETURNING id INTO v_e;
    INSERT INTO public.dealers (slug, name, is_rental_company, is_active, phone) VALUES
      ('s2t-w1', 'S2 test W1', true, false, '0000000000') RETURNING id INTO v_w1;
    INSERT INTO public.dealers (slug, name, is_rental_company, is_active, phone) VALUES
      ('s2t-w2', 'S2 test W2', true, false, '0000000000') RETURNING id INTO v_w2;
    INSERT INTO public.dealers (slug, name, is_rental_company, is_active, is_demo) VALUES
      ('s2t-d', 'S2 test D', true, false, true) RETURNING id INTO v_demo;
    INSERT INTO private.rental_firm_ops (dealer_id, approval_state) VALUES
      (v_l, 'approved'), (v_m, 'approved'), (v_n, 'approved'), (v_a, 'approved'), (v_b, 'approved'), (v_c, 'draft'),
      (v_e, 'approved'), (v_w1, 'approved'), (v_w2, 'approved'), (v_demo, 'approved');
    -- one active photographed car for the three firms set_live is called on
    FOREACH v_x IN ARRAY ARRAY[v_l, v_m, v_n] LOOP
      INSERT INTO public.vehicles (intent, source, dealer_id, owner_id, make, model, status, price, price_per_day, currency, published_at)
        VALUES ('rent', 'dealer', v_x, NULL, 'Fiat', 'Egea', 'active', NULL, 30, 'GBP', pg_catalog.now()) RETURNING id INTO v_vid;
      INSERT INTO public.vehicle_images (vehicle_id, storage_path) VALUES (v_vid, 'selftest/none.jpg');
    END LOOP;
    -- the "old date" firms: setting a date from NULL works (this is the write-once positive control)
    UPDATE private.rental_firm_ops SET listing_start_date = DATE '2020-01-01' WHERE dealer_id IN (v_e, v_n);

    -- (1) BEFORE the launch: switching on activates but does not stamp
    PERFORM public.admin_rental_set_live(v_l, true);
    IF NOT (SELECT d.is_active FROM public.dealers d WHERE d.id = v_l)
       OR (SELECT o.listing_start_date FROM private.rental_firm_ops o WHERE o.dealer_id = v_l) IS NOT NULL THEN
      RAISE EXCEPTION 'before the launch set_live must activate and must NOT stamp';
    END IF;

    -- (2) the launch: stamps only active + approved + non-demo + no date yet
    v_j := public.admin_rental_mark_section_launched();
    IF (v_j ->> 'section_launched_on')::date IS DISTINCT FROM v_today OR (v_j ->> 'already_launched')::boolean IS DISTINCT FROM false
       OR (v_j ->> 'firms_stamped')::int < 2 THEN
      RAISE EXCEPTION 'the launch returned the wrong shape or date';
    END IF;
    IF (SELECT o.listing_start_date FROM private.rental_firm_ops o WHERE o.dealer_id = v_l) IS DISTINCT FROM v_today
       OR (SELECT o.listing_start_date FROM private.rental_firm_ops o WHERE o.dealer_id = v_a) IS DISTINCT FROM v_today THEN
      RAISE EXCEPTION 'the launch did not stamp an active + approved firm';
    END IF;
    IF (SELECT o.listing_start_date FROM private.rental_firm_ops o WHERE o.dealer_id = v_b) IS NOT NULL THEN
      RAISE EXCEPTION 'the launch stamped an INACTIVE firm';
    END IF;
    IF (SELECT o.listing_start_date FROM private.rental_firm_ops o WHERE o.dealer_id = v_c) IS NOT NULL THEN
      RAISE EXCEPTION 'the launch stamped a firm that is not approved';
    END IF;
    IF (SELECT o.listing_start_date FROM private.rental_firm_ops o WHERE o.dealer_id = v_e) IS DISTINCT FROM DATE '2020-01-01' THEN
      RAISE EXCEPTION 'the launch overwrote an existing start date';
    END IF;
    IF (SELECT o.listing_start_date FROM private.rental_firm_ops o WHERE o.dealer_id = v_demo) IS NOT NULL THEN
      RAISE EXCEPTION 'the launch stamped a demo firm';
    END IF;

    -- (3) a second call is a no-op and returns the date it holds (a firm that became eligible meanwhile is NOT stamped)
    INSERT INTO public.dealers (slug, name, is_rental_company, is_active, phone) VALUES
      ('s2t-z', 'S2 test Z', true, true, '0000000000') RETURNING id INTO v_z;
    INSERT INTO private.rental_firm_ops (dealer_id, approval_state) VALUES (v_z, 'approved');
    v_j := public.admin_rental_mark_section_launched();
    IF (v_j ->> 'section_launched_on')::date IS DISTINCT FROM v_today OR (v_j ->> 'already_launched')::boolean IS DISTINCT FROM true
       OR (v_j ->> 'firms_stamped')::int IS DISTINCT FROM 0
       OR (SELECT o.listing_start_date FROM private.rental_firm_ops o WHERE o.dealer_id = v_z) IS NOT NULL
       OR (SELECT s.section_launched_on FROM private.rental_settings s) IS DISTINCT FROM v_today THEN
      RAISE EXCEPTION 'the second launch call was not a no-op';
    END IF;

    -- (4) AFTER the launch: set_live stamps today once; off then on keeps it; an older date is never replaced
    PERFORM public.admin_rental_set_live(v_m, true);
    IF (SELECT o.listing_start_date FROM private.rental_firm_ops o WHERE o.dealer_id = v_m) IS DISTINCT FROM v_today THEN
      RAISE EXCEPTION 'after the launch set_live did not stamp today';
    END IF;
    PERFORM public.admin_rental_set_live(v_m, false);
    IF (SELECT d.is_active FROM public.dealers d WHERE d.id = v_m)
       OR (SELECT o.listing_start_date FROM private.rental_firm_ops o WHERE o.dealer_id = v_m) IS DISTINCT FROM v_today THEN
      RAISE EXCEPTION 'switching off must deactivate and leave the date alone';
    END IF;
    PERFORM public.admin_rental_set_live(v_m, true);
    IF (SELECT o.listing_start_date FROM private.rental_firm_ops o WHERE o.dealer_id = v_m) IS DISTINCT FROM v_today THEN
      RAISE EXCEPTION 'switching back on changed the date';
    END IF;
    PERFORM public.admin_rental_set_live(v_n, true);
    IF (SELECT o.listing_start_date FROM private.rental_firm_ops o WHERE o.dealer_id = v_n) IS DISTINCT FROM DATE '2020-01-01' THEN
      RAISE EXCEPTION 'set_live replaced an existing start date';
    END IF;

    -- (5) the write-once trigger: a change of a set date raises; the positive control (NULL -> date) was done above and again here
    v_msg := NULL;
    BEGIN
      UPDATE private.rental_firm_ops SET listing_start_date = v_today + 1 WHERE dealer_id = v_a;
    EXCEPTION WHEN OTHERS THEN v_msg := SQLERRM; END;
    IF v_msg IS DISTINCT FROM 'LISTING_START_WRITE_ONCE' THEN RAISE EXCEPTION 'a direct UPDATE of a set start date was not refused (got %)', v_msg; END IF;
    v_msg := NULL;
    BEGIN
      UPDATE private.rental_firm_ops SET listing_start_date = NULL WHERE dealer_id = v_a;
    EXCEPTION WHEN OTHERS THEN v_msg := SQLERRM; END;
    IF v_msg IS DISTINCT FROM 'LISTING_START_WRITE_ONCE' THEN RAISE EXCEPTION 'clearing a set start date was not refused (got %)', v_msg; END IF;
    UPDATE private.rental_firm_ops SET listing_start_date = v_today WHERE dealer_id = v_z;
    IF (SELECT o.listing_start_date FROM private.rental_firm_ops o WHERE o.dealer_id = v_z) IS DISTINCT FROM v_today THEN
      RAISE EXCEPTION 'CONTROL FAILED: setting a start date from NULL no longer works';
    END IF;
    -- a demo firm can never carry a date (positive control: the same UPDATE on a non-demo firm worked just above)
    v_msg := NULL;
    BEGIN
      UPDATE private.rental_firm_ops SET listing_start_date = v_today WHERE dealer_id = v_demo;
    EXCEPTION WHEN OTHERS THEN v_msg := SQLERRM; END;
    IF v_msg IS DISTINCT FROM 'DEMO_NO_LISTING_START' THEN RAISE EXCEPTION 'a demo firm was given a start date (got %)', v_msg; END IF;

    -- (6) set_live keeps its 20261255 refusals, in order (a demo firm is not approved-checked after NOT_APPROVED)
    v_msg := NULL;
    BEGIN PERFORM public.admin_rental_set_live(v_c, true); EXCEPTION WHEN OTHERS THEN v_msg := SQLERRM; END;
    IF v_msg IS DISTINCT FROM 'NOT_APPROVED' THEN RAISE EXCEPTION 'set_live on a draft firm gave % (want NOT_APPROVED)', v_msg; END IF;
    v_msg := NULL;
    BEGIN PERFORM public.admin_rental_set_live(v_demo, true); EXCEPTION WHEN OTHERS THEN v_msg := SQLERRM; END;
    IF v_msg IS DISTINCT FROM 'IS_DEMO' THEN RAISE EXCEPTION 'set_live on a demo firm gave % (want IS_DEMO)', v_msg; END IF;
    v_msg := NULL;
    BEGIN PERFORM public.admin_rental_set_live(v_b, true); EXCEPTION WHEN OTHERS THEN v_msg := SQLERRM; END;
    IF v_msg IS DISTINCT FROM 'NO_CARS' THEN RAISE EXCEPTION 'set_live on a firm with no car gave % (want NO_CARS)', v_msg; END IF;
    IF (SELECT o.listing_start_date FROM private.rental_firm_ops o WHERE o.dealer_id = v_b) IS NOT NULL THEN
      RAISE EXCEPTION 'a refused set_live stamped a date';
    END IF;

    -- (7) promoted: tracking only
    PERFORM public.admin_rental_set_promoted(v_l, true);
    IF NOT (SELECT o.promoted FROM private.rental_firm_ops o WHERE o.dealer_id = v_l)
       OR (SELECT o.promoted_since FROM private.rental_firm_ops o WHERE o.dealer_id = v_l) IS DISTINCT FROM v_today THEN
      RAISE EXCEPTION 'set_promoted(true) did not stamp promoted_since';
    END IF;
    UPDATE private.rental_firm_ops SET promoted_since = v_today - 3 WHERE dealer_id = v_l;
    PERFORM public.admin_rental_set_promoted(v_l, true);
    IF (SELECT o.promoted_since FROM private.rental_firm_ops o WHERE o.dealer_id = v_l) IS DISTINCT FROM v_today - 3 THEN
      RAISE EXCEPTION 'turning promoted on twice moved promoted_since';
    END IF;
    PERFORM public.admin_rental_set_promoted(v_l, false);
    IF (SELECT o.promoted FROM private.rental_firm_ops o WHERE o.dealer_id = v_l)
       OR (SELECT o.promoted_since FROM private.rental_firm_ops o WHERE o.dealer_id = v_l) IS NOT NULL THEN
      RAISE EXCEPTION 'set_promoted(false) did not clear promoted_since';
    END IF;
    v_msg := NULL;
    BEGIN PERFORM public.admin_rental_set_promoted(v_demo, true); EXCEPTION WHEN OTHERS THEN v_msg := SQLERRM; END;
    IF v_msg IS DISTINCT FROM 'IS_DEMO' THEN RAISE EXCEPTION 'set_promoted on a demo firm gave %', v_msg; END IF;
    v_msg := NULL;
    BEGIN PERFORM public.admin_rental_mark_reminder_sent(v_demo); EXCEPTION WHEN OTHERS THEN v_msg := SQLERRM; END;
    IF v_msg IS DISTINCT FROM 'IS_DEMO' THEN RAISE EXCEPTION 'mark_reminder_sent on a demo firm gave %', v_msg; END IF;
    IF (SELECT o.free_reminder_sent_at FROM private.rental_firm_ops o WHERE o.dealer_id = v_demo) IS NOT NULL THEN
      RAISE EXCEPTION 'mark_reminder_sent stamped a demo firm';
    END IF;

    -- (8) billing: free_until = start + 6 months, warn inside the last 30 days, a sent reminder silences it, demo firms absent
    UPDATE private.rental_firm_ops SET listing_start_date = (v_today - interval '6 months')::date + 20 WHERE dealer_id = v_w1;
    UPDATE private.rental_firm_ops SET listing_start_date = (v_today - interval '6 months')::date + 45 WHERE dealer_id = v_w2;
    v_j := public.admin_rental_billing();
    IF (v_j ->> 'section_launched_on')::date IS DISTINCT FROM v_today OR (v_j ->> 'today')::date IS DISTINCT FROM v_today THEN
      RAISE EXCEPTION 'billing top level is wrong';
    END IF;
    SELECT e INTO v_elem FROM jsonb_array_elements(v_j -> 'firms') e WHERE e ->> 'dealer_id' = v_w1::text;
    IF v_elem IS NULL OR (v_elem ->> 'warn')::boolean IS DISTINCT FROM true
       OR (v_elem ->> 'free_until')::date IS DISTINCT FROM ((v_elem ->> 'listing_start_date')::date + interval '6 months')::date THEN
      RAISE EXCEPTION 'billing: the firm inside its last 30 days must warn, with free_until = start + 6 months';
    END IF;
    SELECT e INTO v_elem FROM jsonb_array_elements(v_j -> 'firms') e WHERE e ->> 'dealer_id' = v_w2::text;
    IF v_elem IS NULL OR (v_elem ->> 'warn')::boolean IS DISTINCT FROM false THEN
      RAISE EXCEPTION 'billing: a firm with more than 30 days left must not warn';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_j -> 'firms') e WHERE e ->> 'dealer_id' = v_demo::text) THEN
      RAISE EXCEPTION 'billing lists a demo firm';
    END IF;
    PERFORM public.admin_rental_mark_reminder_sent(v_w1);
    v_j := public.admin_rental_billing();
    SELECT e INTO v_elem FROM jsonb_array_elements(v_j -> 'firms') e WHERE e ->> 'dealer_id' = v_w1::text;
    IF (v_elem ->> 'warn')::boolean IS DISTINCT FROM false OR v_elem -> 'free_reminder_sent_at' = 'null'::jsonb THEN
      RAISE EXCEPTION 'billing: a sent reminder must silence the warning';
    END IF;

    -- (9) the gate: a normal user and a guest (carrying the admin's own id) are refused by every function; the admin is not
    FOR v_who IN 1..2 LOOP
      IF v_who = 1 THEN
        PERFORM set_config('request.jwt.claims', pg_catalog.json_build_object('sub', pg_catalog.gen_random_uuid(), 'role', 'authenticated')::text, true);
      ELSE
        PERFORM set_config('request.jwt.claims', pg_catalog.json_build_object('sub', v_admin, 'role', 'authenticated', 'is_anonymous', true)::text, true);
      END IF;
      FOR v_i IN 1..5 LOOP
        v_msg := NULL;
        BEGIN
          CASE v_i
            WHEN 1 THEN PERFORM public.admin_rental_mark_section_launched();
            WHEN 2 THEN PERFORM public.admin_rental_set_live(v_l, true);
            WHEN 3 THEN PERFORM public.admin_rental_set_promoted(v_l, true);
            WHEN 4 THEN PERFORM public.admin_rental_mark_reminder_sent(v_l);
            ELSE PERFORM public.admin_rental_billing();
          END CASE;
        EXCEPTION WHEN OTHERS THEN v_msg := SQLERRM; END;
        IF v_msg IS DISTINCT FROM 'NOT_ADMIN' THEN
          RAISE EXCEPTION 'identity % got past the admin gate on function #% (got %)', v_who, v_i, v_msg;
        END IF;
      END LOOP;
    END LOOP;
    PERFORM set_config('request.jwt.claims', pg_catalog.json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    PERFORM public.admin_rental_billing();

    RAISE EXCEPTION 'S2_SELFTEST_ROLLBACK';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM IS DISTINCT FROM 'S2_SELFTEST_ROLLBACK' THEN RAISE; END IF;
  END;
  PERFORM set_config('request.jwt.claims', '', true);

  -- the self-test left nothing behind
  IF (SELECT section_launched_on FROM private.rental_settings) IS NOT NULL
     OR EXISTS (SELECT 1 FROM public.dealers WHERE slug LIKE 's2t-%') THEN
    RAISE EXCEPTION 'the self-test did not roll back';
  END IF;
END $$;

-- ─── Assertions: privileges, policies, shape (catalog reads; nothing printed is user data) ───
DO $$
DECLARE
  f text;
  v_n int;
  v_def text;
BEGIN
  IF NOT COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('private.rental_settings')), false) THEN
    RAISE EXCEPTION 'RLS is off on private.rental_settings';
  END IF;
  SELECT count(*) INTO v_n FROM pg_policies WHERE schemaname = 'private' AND tablename IN ('rental_settings', 'rental_firm_ops');
  IF v_n <> 0 THEN RAISE EXCEPTION 'private rental tables carry % policies, expected 0', v_n; END IF;
  IF (SELECT count(*) FROM private.rental_settings) <> 1 THEN RAISE EXCEPTION 'private.rental_settings must hold exactly one row'; END IF;
  IF EXISTS (SELECT 1 FROM pg_class c, aclexplode(coalesce(c.relacl, acldefault('r'::"char", c.relowner))) a
              WHERE c.oid = to_regclass('private.rental_settings')
                AND a.grantee IN (0, (SELECT oid FROM pg_roles WHERE rolname = 'anon'), (SELECT oid FROM pg_roles WHERE rolname = 'authenticated'),
                                  (SELECT oid FROM pg_roles WHERE rolname = 'service_role')))
     OR EXISTS (SELECT 1 FROM pg_attribute a, aclexplode(a.attacl) x WHERE a.attrelid = to_regclass('private.rental_settings') AND a.attacl IS NOT NULL
                 AND x.grantee IN (0, (SELECT oid FROM pg_roles WHERE rolname = 'anon'), (SELECT oid FROM pg_roles WHERE rolname = 'authenticated'),
                                   (SELECT oid FROM pg_roles WHERE rolname = 'service_role')))
     OR has_table_privilege('anon', 'private.rental_settings', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_table_privilege('authenticated', 'private.rental_settings', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_table_privilege('service_role', 'private.rental_settings', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
    RAISE EXCEPTION 'a client role has a privilege on private.rental_settings';
  END IF;
  IF has_table_privilege('anon', 'private.rental_firm_ops', 'SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('authenticated', 'private.rental_firm_ops', 'SELECT,INSERT,UPDATE,DELETE')
     OR EXISTS (SELECT 1 FROM pg_attribute a, aclexplode(a.attacl) x WHERE a.attrelid = to_regclass('private.rental_firm_ops') AND a.attacl IS NOT NULL
                 AND x.grantee IN (0, (SELECT oid FROM pg_roles WHERE rolname = 'anon'), (SELECT oid FROM pg_roles WHERE rolname = 'authenticated'))) THEN
    RAISE EXCEPTION 'a client role gained a privilege on private.rental_firm_ops';
  END IF;
  IF (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'private' AND table_name = 'rental_firm_ops') <> 13 THEN
    RAISE EXCEPTION 'private.rental_firm_ops does not have its 13 columns';
  END IF;

  FOREACH f IN ARRAY ARRAY['public.admin_rental_mark_section_launched()', 'public.admin_rental_set_live(uuid,boolean)',
                           'public.admin_rental_set_promoted(uuid,boolean)', 'public.admin_rental_mark_reminder_sent(uuid)',
                           'public.admin_rental_billing()'] LOOP
    IF to_regprocedure(f) IS NULL THEN RAISE EXCEPTION '% is missing', f; END IF;
    IF NOT (SELECT p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig @> ARRAY['search_path=""'] FROM pg_proc p WHERE p.oid = to_regprocedure(f)) THEN
      RAISE EXCEPTION '% is not SECURITY DEFINER / owner postgres / search_path empty', f;
    END IF;
    IF has_function_privilege('anon', to_regprocedure(f), 'EXECUTE') OR NOT has_function_privilege('authenticated', to_regprocedure(f), 'EXECUTE')
       OR has_function_privilege('service_role', to_regprocedure(f), 'EXECUTE')
       OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = to_regprocedure(f) AND a.grantee = 0) THEN
      RAISE EXCEPTION '% EXECUTE is wrong (want authenticated only)', f;
    END IF;
    v_def := pg_get_functiondef(to_regprocedure(f));
    IF position('BEGIN' || E'\n' || '  IF NOT public.is_admin() OR public.is_anonymous_session() THEN' IN v_def) = 0
       OR position('Europe/Istanbul' IN v_def) > 0 THEN
      RAISE EXCEPTION '% lost its admin gate or names the wrong time zone', f;
    END IF;
  END LOOP;
  v_def := pg_get_functiondef(to_regprocedure('public.admin_rental_set_live(uuid,boolean)'));
  IF position('NOT_APPROVED' IN v_def) = 0 OR position('IS_DEMO' IN v_def) <= position('NOT_APPROVED' IN v_def)
     OR position('NO_CONTACT' IN v_def) <= position('IS_DEMO' IN v_def) OR position('NO_CARS' IN v_def) <= position('NO_CONTACT' IN v_def)
     OR position('SET is_active = p_live' IN v_def) = 0 THEN
    RAISE EXCEPTION 'set_live lost a refusal or changed their order';
  END IF;
  IF has_function_privilege('anon', to_regprocedure('private.rental_today()'), 'EXECUTE') OR has_function_privilege('authenticated', to_regprocedure('private.rental_today()'), 'EXECUTE')
     OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = to_regprocedure('private.rental_today()') AND a.grantee = 0) THEN
    RAISE EXCEPTION 'private.rental_today is callable by a client role or PUBLIC';
  END IF;
  v_def := pg_get_functiondef(to_regprocedure('private.rental_today()'));
  IF position('Asia/Famagusta' IN v_def) = 0 OR position('Europe/Istanbul' IN v_def) > 0 THEN
    RAISE EXCEPTION 'private.rental_today does not read Asia/Famagusta';
  END IF;
  v_def := pg_get_functiondef(to_regprocedure('private.rental_firm_ops_guard()'));
  IF position('LISTING_START_WRITE_ONCE' IN v_def) = 0 OR position('OLD.listing_start_date IS NOT NULL AND NEW.listing_start_date IS DISTINCT FROM OLD.listing_start_date' IN v_def) = 0
     OR position('PARTNER_NO_WRITE_ONCE' IN v_def) = 0 OR position('DEMO_NO_LISTING_START' IN v_def) = 0 THEN
    RAISE EXCEPTION 'the write-once guard lost its shape';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = to_regclass('private.rental_firm_ops') AND tgname = 'rental_firm_ops_guard' AND NOT tgisinternal AND tgenabled <> 'D'
                  AND pg_get_triggerdef(oid) LIKE '%BEFORE INSERT OR UPDATE ON private.rental_firm_ops FOR EACH ROW EXECUTE FUNCTION private.rental_firm_ops_guard()%') THEN
    RAISE EXCEPTION 'rental_firm_ops_guard trigger is missing or the wrong shape';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
              WHERE n.nspname = 'public' AND p.proname LIKE 'admin_rental%' AND (p.proname LIKE '%correct%' OR p.proname LIKE '%restart%')) THEN
    RAISE EXCEPTION 'a start-date correction function exists; the start date is write-once with no bypass';
  END IF;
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
VALUES ('20261256_rental_billing.sql', 'ea77efd850692f3d979d9ac8ed8f915092bff0a2ed9a83999c15e799290adf71')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

NOTIFY pgrst, 'reload schema';

-- ─── Verification after applying (read-only, run alone) ─────────────────────
--   verify_schema QUERY 1: the 20261256_rental_billing rows read OK.
--
-- ─── Rollback (before any start date or promoted flag is in use; afterwards export first) ───
--   Restore admin_rental_set_live and rental_firm_ops_guard from 20261255 (CREATE OR REPLACE with that file's bodies).
--   DROP FUNCTION public.admin_rental_mark_section_launched(), public.admin_rental_set_promoted(uuid, boolean),
--     public.admin_rental_mark_reminder_sent(uuid), public.admin_rental_billing(), private.rental_today();
--   ALTER TABLE private.rental_firm_ops DROP CONSTRAINT rental_firm_ops_promoted_check, DROP COLUMN promoted,
--     DROP COLUMN promoted_since, DROP COLUMN free_reminder_sent_at;
--   DROP TABLE private.rental_settings;
--   then restore the verify_schema rows and delete the schema_migrations_applied row.
