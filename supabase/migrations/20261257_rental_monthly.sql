-- ═══════════════════════════════════════════════════════════════════════════
-- 20261257 — Araç Kiralama Slice 2 (2/3): frozen monthly numbers per firm, the daily close, admin read + "sent" mark
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Builds on 20261256. Contents:
--   1. private.rental_monthly_snapshots: one row per firm per finished month (page views, calls, WhatsApp requests, QR scans).
--      FROZEN: a trigger refuses any change to the firm, the month, the four counts and created_at, refuses DELETE and
--      TRUNCATE; only sent_at / sent_by may be filled in, once.
--   2. public.rental_close_months(p_now): the daily job (pg_cron 'rental-monthly-close', 00:20 UTC, data_jobs row
--      'rental-monthly-close', runner cron_sql, kind maintenance, expected every 36 hours).
--        - Before the section launch (private.rental_settings.section_launched_on empty) it does NOTHING and sends nothing.
--        - It closes every fully finished Asia/Famagusta month from the launch month up to last month that has no row yet
--          (catch-up), never the current month.
--        - A firm is "live in month M" when its listing_start_date is set and on or before the last day of M (derived from
--          the start date, not from today's is_active). Such a firm gets a row even when every count is zero. A demo firm
--          never does, even if it somehow carried a date.
--        - Re-running changes nothing (ON CONFLICT DO NOTHING) and sends nothing.
--        - When it created rows, ONE push + in-app notice per admin: "<N> rental firms' monthly numbers are ready"
--          (N = firms, English like the other admin alerts; never a "0 firms" message). Same path as data_jobs_watchdog:
--          notifications (type admin_alert) + push_log (kind rental_monthly) + the Expo push. It writes notifications, so it
--          is the ELEVENTH notification writer (verify_schema 1066_notification_type goes 10 -> 11 in the same commit).
--        - It never swallows an error: a failed run is a failed cron run, which admin Data jobs reads as 'failed'.
--      Counting reads contact_events (module cars, entity_id = the firm): page_view, call, request_whatsapp, qr_scan, in the
--      Famagusta month window. contact_events keeps its own posture (nothing changes there).
--   3. public.admin_rental_monthly(p_month) and public.admin_rental_mark_month_sent(dealer, month): the admin read (with the
--      firm name, partner number and phone / WhatsApp for the wa.me button) and the once-only "sent" stamp.
--
-- WHO CAN READ / WRITE AFTER THIS FILE
--   private.rental_monthly_snapshots: NO privilege for anon, authenticated, service_role or PUBLIC (table, columns), RLS on
--     with 0 policies. Written only by rental_close_months (inserts) and admin_rental_mark_month_sent (sent_at / sent_by).
--     Nobody, the database owner included, can change or delete a closed month's numbers (trigger).
--   public.rental_close_months(timestamptz): EXECUTE for the owner (postgres) ONLY: revoked from PUBLIC, anon, authenticated,
--     service_role. Only the pg_cron job calls it. p_now only moves the clock (the self-test uses it).
--   admin_rental_monthly / admin_rental_mark_month_sent: SECURITY DEFINER, owner postgres, search_path empty, EXECUTE for
--     authenticated only; each refuses at its first statement with NOT_ADMIN unless is_admin() AND NOT is_anonymous_session().
--     A customer, a guest and a signed-out caller can read or write none of it.
--   Notifications: one row per admin (profiles.role = 'admin'), type admin_alert, read only by that admin through the
--     unchanged "users read own notifications" policy; the push carries data {"screen":"admin","tab":"Rental"} (an older app
--     build ignores the tap). Customers, providers and guests are never notified.
--
-- Public logs: no user totals, ids or firm names are printed. The self-test uses fictional throwaway rows in a sub-transaction
-- that is rolled back (the notifications, push_log rows and queued pushes it creates roll back with it).
-- ⚠ Late taps: a tap that reaches the server after its month closed (an offline outbox) is stamped with its arrival time, so
--   it lands in the month it arrived in, never in a closed one.
--
-- Apply: supabase-migrate with 20261256 and 20261258 in ONE run (dry first, then -f apply=true after Berke's go).
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ─── Pre-state ──────────────────────────────────────────────────────────────
DO $$
DECLARE v_def text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261256_rental_billing.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261256_rental_billing.sql is not recorded (apply it first / in the same run). Nothing applied.';
  END IF;
  IF to_regclass('private.rental_settings') IS NULL OR to_regclass('private.rental_firm_ops') IS NULL OR to_regclass('public.contact_events') IS NULL
     OR to_regclass('public.data_jobs') IS NULL OR to_regclass('public.push_log') IS NULL OR to_regclass('public.notifications') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: a table this file needs is missing. Nothing applied.';
  END IF;
  IF to_regclass('private.rental_monthly_snapshots') IS NOT NULL OR to_regprocedure('public.rental_close_months(timestamptz)') IS NOT NULL THEN
    RAISE EXCEPTION 'REFUSING: the monthly objects already exist. Nothing applied.';
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'rental-monthly-close') OR EXISTS (SELECT 1 FROM public.data_jobs WHERE key = 'rental-monthly-close') THEN
    RAISE EXCEPTION 'REFUSING: the rental-monthly-close job or registry row already exists. Nothing applied.';
  END IF;
  SELECT pg_get_constraintdef(oid) INTO v_def FROM pg_constraint WHERE conname = 'notifications_type_check' AND conrelid = to_regclass('public.notifications');
  IF v_def IS NULL OR position('''admin_alert''' IN v_def) = 0 THEN
    RAISE EXCEPTION 'REFUSING: notifications_type_check does not admit admin_alert. Nothing applied.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.push_log'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) ILIKE '%kind%') THEN
    RAISE EXCEPTION 'REFUSING: push_log has a CHECK on kind; rental_monthly would be refused. Nothing applied.';
  END IF;
  IF COALESCE((SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = to_regclass('public.contact_events') AND conname = 'contact_events_action_check'), '') NOT LIKE '%qr_scan%' THEN
    RAISE EXCEPTION 'REFUSING: contact_events_action_check does not admit qr_scan. Nothing applied.';
  END IF;
  -- the close reads contact_events as the function owner: the owner must read every row (no FORCE ROW LEVEL SECURITY without BYPASSRLS)
  IF (SELECT c.relforcerowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.contact_events'))
     AND NOT (SELECT r.rolbypassrls OR r.rolsuper FROM pg_roles r WHERE r.rolname = 'postgres') THEN
    RAISE EXCEPTION 'REFUSING: contact_events has FORCE ROW LEVEL SECURITY and postgres lacks BYPASSRLS: the close would count 0. Nothing applied.';
  END IF;
END $$;

-- ─── 1. private.rental_monthly_snapshots ────────────────────────────────────
CREATE TABLE private.rental_monthly_snapshots (
  dealer_id         uuid        NOT NULL,
  month             date        NOT NULL,
  page_views        integer     NOT NULL,
  calls             integer     NOT NULL,
  whatsapp_requests integer     NOT NULL,
  qr_scans          integer     NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  sent_at           timestamptz,
  sent_by           uuid,
  CONSTRAINT rental_monthly_snapshots_pkey PRIMARY KEY (dealer_id, month),
  CONSTRAINT rental_monthly_snapshots_dealer_fkey FOREIGN KEY (dealer_id) REFERENCES public.dealers(id),
  CONSTRAINT rental_monthly_snapshots_month_check CHECK (EXTRACT(day FROM month) = 1),
  CONSTRAINT rental_monthly_snapshots_counts_check CHECK (page_views >= 0 AND calls >= 0 AND whatsapp_requests >= 0 AND qr_scans >= 0),
  CONSTRAINT rental_monthly_snapshots_sent_check CHECK ((sent_at IS NULL) = (sent_by IS NULL))
);
ALTER TABLE private.rental_monthly_snapshots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.rental_monthly_snapshots FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.rental_monthly_snapshots IS
  'One frozen row per rental firm per finished Asia/Famagusta month: page_views, calls, whatsapp_requests, qr_scans. A trigger refuses any change to the firm, month, counts and created_at, and any DELETE / TRUNCATE; sent_at / sent_by are filled in once. No privilege for any client role or service_role; RLS on, no policy. sent_by has no foreign key on purpose (an FK to users has broken account deletion before). 20261257.';

CREATE OR REPLACE FUNCTION private.rental_snapshot_guard()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = ''
AS $fn$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'SNAPSHOT_FROZEN' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.dealer_id IS DISTINCT FROM OLD.dealer_id OR NEW.month IS DISTINCT FROM OLD.month
     OR NEW.page_views IS DISTINCT FROM OLD.page_views OR NEW.calls IS DISTINCT FROM OLD.calls
     OR NEW.whatsapp_requests IS DISTINCT FROM OLD.whatsapp_requests OR NEW.qr_scans IS DISTINCT FROM OLD.qr_scans
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'SNAPSHOT_FROZEN' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.sent_at IS NOT NULL AND (NEW.sent_at IS DISTINCT FROM OLD.sent_at OR NEW.sent_by IS DISTINCT FROM OLD.sent_by) THEN
    RAISE EXCEPTION 'SNAPSHOT_SENT_ONCE' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$fn$;
ALTER FUNCTION private.rental_snapshot_guard() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.rental_snapshot_guard() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER rental_snapshot_guard BEFORE UPDATE OR DELETE ON private.rental_monthly_snapshots
  FOR EACH ROW EXECUTE FUNCTION private.rental_snapshot_guard();
CREATE TRIGGER rental_snapshot_no_truncate BEFORE TRUNCATE ON private.rental_monthly_snapshots
  FOR EACH STATEMENT EXECUTE FUNCTION private.rental_snapshot_guard();

-- ─── 2. The daily close ─────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.rental_close_months(p_now timestamptz DEFAULT now())
  RETURNS integer
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
DECLARE
  v_launch date;
  v_first  date;
  v_last   date;
  v_rows   integer;
  v_firms  integer;
  v_body   text;
  v_req    bigint;
  r        record;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('rental_close_months'));
  SELECT s.section_launched_on INTO v_launch FROM private.rental_settings s;
  IF v_launch IS NULL THEN
    RETURN 0;
  END IF;
  v_first := pg_catalog.date_trunc('month', v_launch)::date;
  v_last  := (pg_catalog.date_trunc('month', (p_now AT TIME ZONE 'Asia/Famagusta')::date) - interval '1 month')::date;
  IF v_last < v_first THEN
    RETURN 0;
  END IF;

  WITH months AS (
    SELECT g::date AS month FROM pg_catalog.generate_series(v_first::timestamp, v_last::timestamp, interval '1 month') g
  ), due AS (
    SELECT o.dealer_id, m.month
      FROM months m
      JOIN private.rental_firm_ops o ON o.listing_start_date IS NOT NULL
                                    AND o.listing_start_date <= (m.month + interval '1 month')::date - 1
      JOIN public.dealers d ON d.id = o.dealer_id AND d.is_rental_company AND NOT d.is_demo
     WHERE NOT EXISTS (SELECT 1 FROM private.rental_monthly_snapshots s WHERE s.dealer_id = o.dealer_id AND s.month = m.month)
  ), ins AS (
    INSERT INTO private.rental_monthly_snapshots (dealer_id, month, page_views, calls, whatsapp_requests, qr_scans)
    SELECT du.dealer_id, du.month, c.page_views, c.calls, c.whatsapp_requests, c.qr_scans
      FROM due du
      CROSS JOIN LATERAL (
        SELECT pg_catalog.count(*) FILTER (WHERE e.action = 'page_view')::integer        AS page_views,
               pg_catalog.count(*) FILTER (WHERE e.action = 'call')::integer             AS calls,
               pg_catalog.count(*) FILTER (WHERE e.action = 'request_whatsapp')::integer AS whatsapp_requests,
               pg_catalog.count(*) FILTER (WHERE e.action = 'qr_scan')::integer          AS qr_scans
          FROM public.contact_events e
         WHERE e.module = 'cars' AND e.entity_id = du.dealer_id
           AND e.created_at >= (du.month::timestamp AT TIME ZONE 'Asia/Famagusta')
           AND e.created_at <  ((du.month + interval '1 month')::timestamp AT TIME ZONE 'Asia/Famagusta')) c
    ON CONFLICT (dealer_id, month) DO NOTHING
    RETURNING dealer_id
  )
  SELECT pg_catalog.count(*)::integer, pg_catalog.count(DISTINCT dealer_id)::integer INTO v_rows, v_firms FROM ins;

  IF v_rows > 0 THEN
    v_body := v_firms::text || CASE WHEN v_firms = 1 THEN ' rental firm''s monthly numbers are ready'
                                    ELSE ' rental firms'' monthly numbers are ready' END;
    FOR r IN SELECT p.id, p.push_token FROM public.profiles p WHERE p.role = 'admin' LOOP
      INSERT INTO public.notifications (user_id, title, body, type) VALUES (r.id, 'Rental', v_body, 'admin_alert');
      v_req := NULL;
      IF r.push_token IS NOT NULL THEN
        SELECT net.http_post(
          url     := 'https://exp.host/--/api/v2/push/send',
          body    := pg_catalog.jsonb_build_object('to', r.push_token, 'title', 'Rental', 'body', v_body, 'sound', 'default',
                       'data', pg_catalog.jsonb_build_object('screen', 'admin', 'tab', 'Rental')),
          headers := pg_catalog.jsonb_build_object('Content-Type', 'application/json')) INTO v_req;
      END IF;
      INSERT INTO public.push_log (user_id, kind, request_id) VALUES (r.id, 'rental_monthly', v_req);
    END LOOP;
  END IF;
  RETURN v_rows;
END
$fn$;
ALTER FUNCTION public.rental_close_months(timestamptz) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.rental_close_months(timestamptz) FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION public.rental_close_months(timestamptz) IS
  'Owner only (the pg_cron job rental-monthly-close, 00:20 UTC). Before the section launch: nothing. Otherwise closes every finished Asia/Famagusta month from the launch month to last month that has no row, for every non-demo firm whose listing_start_date is on or before that month''s last day (zero counts included), never the current month; re-running is a no-op. Returns the number of rows created. When it created rows: one admin_alert notice + push per admin, "<N> rental firms'' monthly numbers are ready". Never swallows an error. 20261257.';

-- ─── 3. Admin read + "sent" stamp ───────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.admin_rental_monthly(p_month date DEFAULT NULL)
  RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
DECLARE v_month date;
BEGIN
  IF NOT public.is_admin() OR public.is_anonymous_session() THEN
    RAISE EXCEPTION 'NOT_ADMIN' USING ERRCODE = '42501';
  END IF;
  IF p_month IS NOT NULL THEN
    v_month := pg_catalog.date_trunc('month', p_month)::date;
  ELSE
    SELECT pg_catalog.max(s.month) INTO v_month FROM private.rental_monthly_snapshots s;
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'month', v_month,
    'months', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('month', x.month, 'firms', x.n, 'unsent', x.u) ORDER BY x.month DESC)
        FROM (SELECT s.month, pg_catalog.count(*) AS n, pg_catalog.count(*) FILTER (WHERE s.sent_at IS NULL) AS u
                FROM private.rental_monthly_snapshots s GROUP BY s.month) x), '[]'::pg_catalog.jsonb),
    'rows', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'dealer_id', s.dealer_id, 'name', d.name, 'partner_no', o.partner_no, 'phone', d.phone, 'whatsapp', d.whatsapp,
               'month', s.month, 'page_views', s.page_views, 'calls', s.calls, 'whatsapp_requests', s.whatsapp_requests,
               'qr_scans', s.qr_scans, 'created_at', s.created_at, 'sent_at', s.sent_at, 'unsent', s.sent_at IS NULL)
             ORDER BY o.partner_no NULLS LAST, d.name)
        FROM private.rental_monthly_snapshots s
        JOIN public.dealers d ON d.id = s.dealer_id
        LEFT JOIN private.rental_firm_ops o ON o.dealer_id = s.dealer_id
       WHERE s.month = v_month), '[]'::pg_catalog.jsonb));
END
$fn$;

CREATE OR REPLACE FUNCTION public.admin_rental_mark_month_sent(p_dealer uuid, p_month date)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
DECLARE
  v_month date;
  v_sent  timestamptz;
  v_found boolean;
BEGIN
  IF NOT public.is_admin() OR public.is_anonymous_session() THEN
    RAISE EXCEPTION 'NOT_ADMIN' USING ERRCODE = '42501';
  END IF;
  IF p_dealer IS NULL OR p_month IS NULL THEN RAISE EXCEPTION 'BAD_INPUT' USING ERRCODE = '22023'; END IF;
  v_month := pg_catalog.date_trunc('month', p_month)::date;
  UPDATE private.rental_monthly_snapshots s SET sent_at = pg_catalog.now(), sent_by = auth.uid()
   WHERE s.dealer_id = p_dealer AND s.month = v_month AND s.sent_at IS NULL
  RETURNING s.sent_at INTO v_sent;
  v_found := FOUND;
  IF NOT v_found THEN
    SELECT s.sent_at INTO v_sent FROM private.rental_monthly_snapshots s WHERE s.dealer_id = p_dealer AND s.month = v_month;
    IF NOT FOUND THEN RAISE EXCEPTION 'SNAPSHOT_NOT_FOUND' USING ERRCODE = 'P0001'; END IF;
  END IF;
  RETURN pg_catalog.jsonb_build_object('sent_at', v_sent, 'already_sent', NOT v_found);
END
$fn$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.admin_rental_monthly(date)', 'public.admin_rental_mark_month_sent(uuid,date)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
END $$;
COMMENT ON FUNCTION public.admin_rental_monthly(date) IS
  'Admin only: {month, months[{month, firms, unsent}], rows[]} for one closed month (default: the latest). Each row: dealer_id, name, partner_no, phone, whatsapp, month, page_views, calls, whatsapp_requests, qr_scans, created_at, sent_at, unsent. 20261257.';
COMMENT ON FUNCTION public.admin_rental_mark_month_sent(uuid, date) IS
  'Admin only: stamps sent_at / sent_by once for (firm, month); a second call returns the first time with already_sent true; SNAPSHOT_NOT_FOUND when no such row. Returns {sent_at, already_sent}. 20261257.';

-- ─── 4. The registry row and the cron job ───────────────────────────────────
-- kind maintenance (not reminder): the job's work is closing the books; the admin notice is a side effect.
INSERT INTO public.data_jobs (key, runner, kind, cron_jobnames, schedule_note, expected_every, sort) VALUES
  ('rental-monthly-close', 'cron_sql', 'maintenance', ARRAY['rental-monthly-close'], NULL, interval '36 hours', 63)
ON CONFLICT (key) DO NOTHING;

SELECT cron.unschedule('rental-monthly-close') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'rental-monthly-close');
SELECT cron.schedule('rental-monthly-close', '20 0 * * *', 'SELECT public.rental_close_months();');

-- ─── Self-test (inside the transaction; a failure rolls the file back) ──────
DO $$
DECLARE
  v_admin  uuid;
  v_now1   timestamptz := TIMESTAMPTZ '2030-04-10 12:00+00';
  v_now2   timestamptz := TIMESTAMPTZ '2030-06-05 12:00+00';
  v_j      jsonb;
  v_msg    text;
  v_ret    int;
  v_n      int;
  v_adm_n  int;
  v_launch0 date;
  v_notif0 int;
  v_push0  int;
  v_f1 uuid; v_f2 uuid; v_f3 uuid; v_f4 uuid; v_f5 uuid;
  v_elem   jsonb;
  v_sent1  timestamptz;
  v_i      int;
  v_who    int;
BEGIN
  SELECT p.id INTO v_admin FROM public.profiles p WHERE p.role = 'admin' ORDER BY p.id LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'need one admin profile to run the positive controls with'; END IF;
  SELECT count(*) INTO v_adm_n FROM public.profiles WHERE role = 'admin';
  SELECT s.section_launched_on INTO v_launch0 FROM private.rental_settings s;

  BEGIN
    PERFORM set_config('request.jwt.claims', pg_catalog.json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

    INSERT INTO public.dealers (slug, name, is_rental_company, is_active, phone, whatsapp) VALUES ('s2m-1', 'S2 test 1', true, false, '0000000000', '0000000001') RETURNING id INTO v_f1;
    INSERT INTO public.dealers (slug, name, is_rental_company, is_active) VALUES ('s2m-2', 'S2 test 2', true, false) RETURNING id INTO v_f2;
    INSERT INTO public.dealers (slug, name, is_rental_company, is_active) VALUES ('s2m-3', 'S2 test 3', true, false) RETURNING id INTO v_f3;
    INSERT INTO public.dealers (slug, name, is_rental_company, is_active) VALUES ('s2m-4', 'S2 test 4', true, false) RETURNING id INTO v_f4;
    INSERT INTO public.dealers (slug, name, is_rental_company, is_active) VALUES ('s2m-5', 'S2 test 5', true, false) RETURNING id INTO v_f5;
    INSERT INTO private.rental_firm_ops (dealer_id, approval_state) VALUES (v_f1, 'approved'), (v_f2, 'approved'), (v_f3, 'approved'), (v_f4, 'approved'), (v_f5, 'approved');
    -- F1 live from mid launch month; F2 from March; F3 never; F4 a demo that somehow carries a date; F5 from the first days of April
    UPDATE private.rental_firm_ops SET listing_start_date = DATE '2030-01-15' WHERE dealer_id = v_f1;
    UPDATE private.rental_firm_ops SET listing_start_date = DATE '2030-03-20' WHERE dealer_id = v_f2;
    UPDATE private.rental_firm_ops SET listing_start_date = DATE '2030-01-10' WHERE dealer_id = v_f4;
    UPDATE private.rental_firm_ops SET listing_start_date = DATE '2030-04-02' WHERE dealer_id = v_f5;
    UPDATE public.dealers SET is_demo = true WHERE id = v_f4;

    -- taps for F1: January (2 views, 2 calls incl. one at 23:30 local on the 31st, 1 WhatsApp, 3 QR); February (1 call at 00:30 local on the 1st);
    -- uncounted: another action, another module, another firm, April (the current month)
    INSERT INTO public.contact_events (module, entity_id, action, created_at) VALUES
      ('cars', v_f1, 'page_view',        TIMESTAMPTZ '2030-01-20 10:00+00'),
      ('cars', v_f1, 'page_view',        TIMESTAMPTZ '2030-01-21 10:00+00'),
      ('cars', v_f1, 'call',             TIMESTAMPTZ '2030-01-20 11:00+00'),
      ('cars', v_f1, 'call',             TIMESTAMPTZ '2030-01-31 21:30+00'),
      ('cars', v_f1, 'call',             TIMESTAMPTZ '2030-01-31 22:30+00'),
      ('cars', v_f1, 'request_whatsapp', TIMESTAMPTZ '2030-01-22 10:00+00'),
      ('cars', v_f1, 'qr_scan',          TIMESTAMPTZ '2030-01-23 10:00+00'),
      ('cars', v_f1, 'qr_scan',          TIMESTAMPTZ '2030-01-23 10:01+00'),
      ('cars', v_f1, 'qr_scan',          TIMESTAMPTZ '2030-01-23 10:02+00'),
      ('cars', v_f1, 'website',          TIMESTAMPTZ '2030-01-24 10:00+00'),
      ('eatery', v_f1, 'call',           TIMESTAMPTZ '2030-01-24 10:00+00'),
      ('cars', v_f2, 'page_view',        TIMESTAMPTZ '2030-01-24 10:00+00'),
      ('cars', v_f1, 'page_view',        TIMESTAMPTZ '2030-04-05 10:00+00');

    v_notif0 := (SELECT count(*) FROM public.notifications WHERE type = 'admin_alert' AND body LIKE '%monthly numbers are ready');
    v_push0  := (SELECT count(*) FROM public.push_log WHERE kind = 'rental_monthly');

    -- (1) before the launch: nothing created, nothing sent
    UPDATE private.rental_settings SET section_launched_on = NULL;
    v_ret := public.rental_close_months(v_now1);
    IF v_ret <> 0 OR EXISTS (SELECT 1 FROM private.rental_monthly_snapshots s WHERE s.dealer_id IN (v_f1, v_f2, v_f3, v_f4, v_f5))
       OR (SELECT count(*) FROM public.notifications WHERE type = 'admin_alert' AND body LIKE '%monthly numbers are ready') <> v_notif0
       OR (SELECT count(*) FROM public.push_log WHERE kind = 'rental_monthly') <> v_push0 THEN
      RAISE EXCEPTION 'before the launch the close created rows or sent a push';
    END IF;

    -- (2) launched in January 2030, today 10 April 2030: January, February and March close (catch-up), never April
    UPDATE private.rental_settings SET section_launched_on = DATE '2030-01-15';
    v_ret := public.rental_close_months(v_now1);
    IF v_ret < 4 THEN RAISE EXCEPTION 'the close created % rows, expected at least 4 (F1 x3, F2 x1)', v_ret; END IF;
    IF (SELECT count(*) FROM private.rental_monthly_snapshots s WHERE s.dealer_id = v_f1) <> 3
       OR (SELECT count(*) FROM private.rental_monthly_snapshots s WHERE s.dealer_id = v_f2) <> 1
       OR EXISTS (SELECT 1 FROM private.rental_monthly_snapshots s WHERE s.dealer_id IN (v_f3, v_f4, v_f5))
       OR EXISTS (SELECT 1 FROM private.rental_monthly_snapshots s WHERE s.dealer_id IN (v_f1, v_f2, v_f5) AND s.month >= DATE '2030-04-01')
       OR NOT EXISTS (SELECT 1 FROM private.rental_monthly_snapshots s WHERE s.dealer_id = v_f2 AND s.month = DATE '2030-03-01') THEN
      RAISE EXCEPTION 'the close picked the wrong firm-months (live = start date on or before the month''s last day; no demo, no never-started, no current month)';
    END IF;
    -- counts, Famagusta month boundaries (23:30 local on the 31st is January; 00:30 local on the 1st is February)
    IF NOT EXISTS (SELECT 1 FROM private.rental_monthly_snapshots s WHERE s.dealer_id = v_f1 AND s.month = DATE '2030-01-01'
                    AND s.page_views = 2 AND s.calls = 2 AND s.whatsapp_requests = 1 AND s.qr_scans = 3)
       OR NOT EXISTS (SELECT 1 FROM private.rental_monthly_snapshots s WHERE s.dealer_id = v_f1 AND s.month = DATE '2030-02-01'
                       AND s.page_views = 0 AND s.calls = 1 AND s.whatsapp_requests = 0 AND s.qr_scans = 0)
       OR NOT EXISTS (SELECT 1 FROM private.rental_monthly_snapshots s WHERE s.dealer_id = v_f1 AND s.month = DATE '2030-03-01'
                       AND s.page_views = 0 AND s.calls = 0 AND s.whatsapp_requests = 0 AND s.qr_scans = 0)
       OR NOT EXISTS (SELECT 1 FROM private.rental_monthly_snapshots s WHERE s.dealer_id = v_f2 AND s.month = DATE '2030-03-01'
                       AND s.page_views = 0 AND s.calls = 0 AND s.whatsapp_requests = 0 AND s.qr_scans = 0) THEN
      RAISE EXCEPTION 'the monthly counts are wrong (action split, firm split, module split or Famagusta month boundary)';
    END IF;
    -- the push: one notice per admin, text from the firm count (two test firms; no real firm has a start date yet)
    v_n := (SELECT count(DISTINCT s.dealer_id) FROM private.rental_monthly_snapshots s WHERE s.created_at = pg_catalog.now());
    IF (SELECT count(*) FROM public.notifications WHERE type = 'admin_alert' AND body LIKE '%monthly numbers are ready') - v_notif0 <> v_adm_n
       OR (SELECT count(*) FROM public.push_log WHERE kind = 'rental_monthly') - v_push0 <> v_adm_n
       OR (SELECT count(*) FROM public.notifications WHERE user_id = v_admin AND type = 'admin_alert' AND title = 'Rental'
              AND body = v_n::text || ' rental firms'' monthly numbers are ready') < 1 THEN
      RAISE EXCEPTION 'the push after the first close is wrong (one per admin, "<N> rental firms'' monthly numbers are ready")';
    END IF;

    -- (3) re-run: nothing new, nothing sent
    v_notif0 := (SELECT count(*) FROM public.notifications WHERE type = 'admin_alert' AND body LIKE '%monthly numbers are ready');
    v_push0  := (SELECT count(*) FROM public.push_log WHERE kind = 'rental_monthly');
    v_n := (SELECT count(*) FROM private.rental_monthly_snapshots);
    v_ret := public.rental_close_months(v_now1);
    IF v_ret <> 0 OR (SELECT count(*) FROM private.rental_monthly_snapshots) <> v_n
       OR (SELECT count(*) FROM public.notifications WHERE type = 'admin_alert' AND body LIKE '%monthly numbers are ready') <> v_notif0
       OR (SELECT count(*) FROM public.push_log WHERE kind = 'rental_monthly') <> v_push0 THEN
      RAISE EXCEPTION 'a re-run created rows or sent a second push (a "0 firms" push included)';
    END IF;

    -- (4) two months later: April and May close for F1, F2, F5 (F5's April counts: started 2 April), never June
    v_ret := public.rental_close_months(v_now2);
    IF v_ret < 6
       OR (SELECT count(*) FROM private.rental_monthly_snapshots s WHERE s.dealer_id IN (v_f1, v_f2, v_f5) AND s.month IN (DATE '2030-04-01', DATE '2030-05-01')) <> 6
       OR EXISTS (SELECT 1 FROM private.rental_monthly_snapshots s WHERE s.dealer_id IN (v_f1, v_f2, v_f5) AND s.month >= DATE '2030-06-01')
       OR EXISTS (SELECT 1 FROM private.rental_monthly_snapshots s WHERE s.dealer_id = v_f5 AND s.month < DATE '2030-04-01')
       OR NOT EXISTS (SELECT 1 FROM private.rental_monthly_snapshots s WHERE s.dealer_id = v_f1 AND s.month = DATE '2030-04-01' AND s.page_views = 1) THEN
      RAISE EXCEPTION 'the second close (catch-up of April and May) is wrong';
    END IF;
    v_n := (SELECT count(DISTINCT s.dealer_id) FROM private.rental_monthly_snapshots s WHERE s.created_at = pg_catalog.now() AND s.month >= DATE '2030-04-01');
    IF (SELECT count(*) FROM public.notifications WHERE user_id = v_admin AND type = 'admin_alert' AND body = v_n::text || ' rental firms'' monthly numbers are ready') < 1 THEN
      RAISE EXCEPTION 'the second close sent the wrong text';
    END IF;

    -- (5) frozen: counts / firm / month cannot change, nothing can be deleted or truncated; the positive control is sent_at
    v_msg := NULL;
    BEGIN UPDATE private.rental_monthly_snapshots SET page_views = page_views + 1 WHERE dealer_id = v_f1; EXCEPTION WHEN OTHERS THEN v_msg := SQLERRM; END;
    IF v_msg IS DISTINCT FROM 'SNAPSHOT_FROZEN' THEN RAISE EXCEPTION 'a closed month''s count was changed (got %)', v_msg; END IF;
    v_msg := NULL;
    BEGIN UPDATE private.rental_monthly_snapshots SET month = month + 31 WHERE dealer_id = v_f1; EXCEPTION WHEN OTHERS THEN v_msg := SQLERRM; END;
    IF v_msg IS DISTINCT FROM 'SNAPSHOT_FROZEN' THEN RAISE EXCEPTION 'a closed month was moved (got %)', v_msg; END IF;
    v_msg := NULL;
    BEGIN DELETE FROM private.rental_monthly_snapshots WHERE dealer_id = v_f1; EXCEPTION WHEN OTHERS THEN v_msg := SQLERRM; END;
    IF v_msg IS DISTINCT FROM 'SNAPSHOT_FROZEN' THEN RAISE EXCEPTION 'a closed month was deleted (got %)', v_msg; END IF;
    v_msg := NULL;
    BEGIN TRUNCATE private.rental_monthly_snapshots; EXCEPTION WHEN OTHERS THEN v_msg := SQLERRM; END;
    IF v_msg IS DISTINCT FROM 'SNAPSHOT_FROZEN' THEN RAISE EXCEPTION 'the snapshots were truncated (got %)', v_msg; END IF;
    UPDATE private.rental_monthly_snapshots SET sent_at = pg_catalog.now(), sent_by = v_admin WHERE dealer_id = v_f2 AND month = DATE '2030-03-01';
    IF (SELECT sent_at FROM private.rental_monthly_snapshots WHERE dealer_id = v_f2 AND month = DATE '2030-03-01') IS NULL THEN
      RAISE EXCEPTION 'CONTROL FAILED: sent_at could not be set';
    END IF;
    v_msg := NULL;
    BEGIN UPDATE private.rental_monthly_snapshots SET sent_at = pg_catalog.now() + interval '1 day' WHERE dealer_id = v_f2 AND month = DATE '2030-03-01'; EXCEPTION WHEN OTHERS THEN v_msg := SQLERRM; END;
    IF v_msg IS DISTINCT FROM 'SNAPSHOT_SENT_ONCE' THEN RAISE EXCEPTION 'sent_at was changed a second time (got %)', v_msg; END IF;

    -- (6) the admin reads and the sent stamp
    v_j := public.admin_rental_monthly(DATE '2030-01-17');
    IF (v_j ->> 'month')::date IS DISTINCT FROM DATE '2030-01-01' THEN RAISE EXCEPTION 'admin_rental_monthly did not normalise the month'; END IF;
    SELECT e INTO v_elem FROM jsonb_array_elements(v_j -> 'rows') e WHERE e ->> 'dealer_id' = v_f1::text;
    IF v_elem IS NULL OR (v_elem ->> 'page_views')::int <> 2 OR (v_elem ->> 'calls')::int <> 2 OR (v_elem ->> 'whatsapp_requests')::int <> 1
       OR (v_elem ->> 'qr_scans')::int <> 3 OR (v_elem ->> 'unsent')::boolean IS DISTINCT FROM true OR v_elem ->> 'name' IS NULL
       OR v_elem ->> 'phone' IS NULL OR v_elem ->> 'whatsapp' IS NULL THEN
      RAISE EXCEPTION 'admin_rental_monthly row is wrong';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_j -> 'rows') e WHERE e ->> 'dealer_id' = v_f4::text) THEN RAISE EXCEPTION 'a demo firm is in the monthly read'; END IF;
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_j -> 'months') e WHERE (e ->> 'month')::date = DATE '2030-01-01' AND (e ->> 'unsent')::int >= 1) THEN
      RAISE EXCEPTION 'the months list lost an unsent month';
    END IF;
    IF (public.admin_rental_monthly() ->> 'month')::date < DATE '2030-05-01' THEN RAISE EXCEPTION 'the default month is not the latest closed one'; END IF;
    v_j := public.admin_rental_mark_month_sent(v_f1, DATE '2030-01-29');
    IF (v_j ->> 'already_sent')::boolean IS DISTINCT FROM false OR v_j ->> 'sent_at' IS NULL THEN RAISE EXCEPTION 'mark_month_sent did not stamp'; END IF;
    v_sent1 := (v_j ->> 'sent_at')::timestamptz;
    v_j := public.admin_rental_mark_month_sent(v_f1, DATE '2030-01-01');
    IF (v_j ->> 'already_sent')::boolean IS DISTINCT FROM true OR (v_j ->> 'sent_at')::timestamptz IS DISTINCT FROM v_sent1 THEN
      RAISE EXCEPTION 'mark_month_sent twice must keep the first time';
    END IF;
    IF (SELECT sent_by FROM private.rental_monthly_snapshots WHERE dealer_id = v_f1 AND month = DATE '2030-01-01') IS DISTINCT FROM v_admin THEN
      RAISE EXCEPTION 'sent_by is not the admin';
    END IF;
    SELECT e INTO v_elem FROM jsonb_array_elements(public.admin_rental_monthly(DATE '2030-01-01') -> 'rows') e WHERE e ->> 'dealer_id' = v_f1::text;
    IF (v_elem ->> 'unsent')::boolean IS DISTINCT FROM false THEN RAISE EXCEPTION 'a sent month still reads unsent'; END IF;
    v_msg := NULL;
    BEGIN PERFORM public.admin_rental_mark_month_sent(v_f3, DATE '2030-01-01'); EXCEPTION WHEN OTHERS THEN v_msg := SQLERRM; END;
    IF v_msg IS DISTINCT FROM 'SNAPSHOT_NOT_FOUND' THEN RAISE EXCEPTION 'marking a month that does not exist gave %', v_msg; END IF;

    -- (7) the gate: a normal user and a guest carrying the admin's id are refused by both functions
    FOR v_who IN 1..2 LOOP
      IF v_who = 1 THEN
        PERFORM set_config('request.jwt.claims', pg_catalog.json_build_object('sub', pg_catalog.gen_random_uuid(), 'role', 'authenticated')::text, true);
      ELSE
        PERFORM set_config('request.jwt.claims', pg_catalog.json_build_object('sub', v_admin, 'role', 'authenticated', 'is_anonymous', true)::text, true);
      END IF;
      FOR v_i IN 1..2 LOOP
        v_msg := NULL;
        BEGIN
          IF v_i = 1 THEN PERFORM public.admin_rental_monthly(); ELSE PERFORM public.admin_rental_mark_month_sent(v_f1, DATE '2030-01-01'); END IF;
        EXCEPTION WHEN OTHERS THEN v_msg := SQLERRM; END;
        IF v_msg IS DISTINCT FROM 'NOT_ADMIN' THEN RAISE EXCEPTION 'identity % got past the admin gate on function #% (got %)', v_who, v_i, v_msg; END IF;
      END LOOP;
    END LOOP;

    RAISE EXCEPTION 'S2_SELFTEST_ROLLBACK';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM IS DISTINCT FROM 'S2_SELFTEST_ROLLBACK' THEN RAISE; END IF;
  END;
  PERFORM set_config('request.jwt.claims', '', true);

  IF EXISTS (SELECT 1 FROM public.dealers WHERE slug LIKE 's2m-%') OR (SELECT section_launched_on FROM private.rental_settings) IS DISTINCT FROM v_launch0 THEN
    RAISE EXCEPTION 'the self-test did not roll back';
  END IF;
END $$;

-- ─── Assertions: privileges, policies, cron, registry, shape (catalog reads; nothing printed is user data) ───
DO $$
DECLARE
  f text;
  v_n int;
  v_def text;
BEGIN
  IF NOT COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('private.rental_monthly_snapshots')), false) THEN
    RAISE EXCEPTION 'RLS is off on private.rental_monthly_snapshots';
  END IF;
  SELECT count(*) INTO v_n FROM pg_policies WHERE schemaname = 'private' AND tablename = 'rental_monthly_snapshots';
  IF v_n <> 0 THEN RAISE EXCEPTION 'private.rental_monthly_snapshots carries % policies, expected 0', v_n; END IF;
  IF EXISTS (SELECT 1 FROM pg_class c, aclexplode(coalesce(c.relacl, acldefault('r'::"char", c.relowner))) a
              WHERE c.oid = to_regclass('private.rental_monthly_snapshots')
                AND a.grantee IN (0, (SELECT oid FROM pg_roles WHERE rolname = 'anon'), (SELECT oid FROM pg_roles WHERE rolname = 'authenticated'),
                                  (SELECT oid FROM pg_roles WHERE rolname = 'service_role')))
     OR EXISTS (SELECT 1 FROM pg_attribute a, aclexplode(a.attacl) x WHERE a.attrelid = to_regclass('private.rental_monthly_snapshots') AND a.attacl IS NOT NULL
                 AND x.grantee IN (0, (SELECT oid FROM pg_roles WHERE rolname = 'anon'), (SELECT oid FROM pg_roles WHERE rolname = 'authenticated'),
                                   (SELECT oid FROM pg_roles WHERE rolname = 'service_role')))
     OR has_table_privilege('anon', 'private.rental_monthly_snapshots', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_table_privilege('authenticated', 'private.rental_monthly_snapshots', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_table_privilege('service_role', 'private.rental_monthly_snapshots', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
    RAISE EXCEPTION 'a client role has a privilege on private.rental_monthly_snapshots';
  END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE tgrelid = to_regclass('private.rental_monthly_snapshots') AND NOT tgisinternal AND tgenabled <> 'D'
        AND tgname IN ('rental_snapshot_guard', 'rental_snapshot_no_truncate')) <> 2
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = to_regclass('private.rental_monthly_snapshots') AND tgname = 'rental_snapshot_guard'
                     AND pg_get_triggerdef(oid) LIKE '%BEFORE DELETE OR UPDATE ON private.rental_monthly_snapshots FOR EACH ROW EXECUTE FUNCTION private.rental_snapshot_guard()%')
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = to_regclass('private.rental_monthly_snapshots') AND tgname = 'rental_snapshot_no_truncate'
                     AND pg_get_triggerdef(oid) LIKE '%BEFORE TRUNCATE ON private.rental_monthly_snapshots FOR EACH STATEMENT EXECUTE FUNCTION private.rental_snapshot_guard()%') THEN
    RAISE EXCEPTION 'the snapshot freeze triggers are missing or the wrong shape';
  END IF;
  FOREACH f IN ARRAY ARRAY['public.admin_rental_monthly(date)', 'public.admin_rental_mark_month_sent(uuid,date)'] LOOP
    IF NOT (SELECT p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig @> ARRAY['search_path=""'] FROM pg_proc p WHERE p.oid = to_regprocedure(f)) THEN
      RAISE EXCEPTION '% is not SECURITY DEFINER / owner postgres / search_path empty', f;
    END IF;
    IF has_function_privilege('anon', to_regprocedure(f), 'EXECUTE') OR NOT has_function_privilege('authenticated', to_regprocedure(f), 'EXECUTE')
       OR has_function_privilege('service_role', to_regprocedure(f), 'EXECUTE')
       OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = to_regprocedure(f) AND a.grantee = 0) THEN
      RAISE EXCEPTION '% EXECUTE is wrong (want authenticated only)', f;
    END IF;
    IF position('BEGIN' || E'\n' || '  IF NOT public.is_admin() OR public.is_anonymous_session() THEN' IN pg_get_functiondef(to_regprocedure(f))) = 0 THEN
      RAISE EXCEPTION '% lost its admin gate', f;
    END IF;
  END LOOP;
  -- the close: owner-only EXECUTE, DEFINER, no swallowed errors, Famagusta
  IF NOT (SELECT p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig @> ARRAY['search_path=""'] FROM pg_proc p WHERE p.oid = to_regprocedure('public.rental_close_months(timestamptz)'))
     OR has_function_privilege('anon', to_regprocedure('public.rental_close_months(timestamptz)'), 'EXECUTE')
     OR has_function_privilege('authenticated', to_regprocedure('public.rental_close_months(timestamptz)'), 'EXECUTE')
     OR has_function_privilege('service_role', to_regprocedure('public.rental_close_months(timestamptz)'), 'EXECUTE')
     OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = to_regprocedure('public.rental_close_months(timestamptz)') AND a.grantee <> p.proowner) THEN
    RAISE EXCEPTION 'rental_close_months is not owner-only DEFINER';
  END IF;
  v_def := pg_get_functiondef(to_regprocedure('public.rental_close_months(timestamptz)'));
  IF position('EXCEPTION' IN v_def) > 0 THEN RAISE EXCEPTION 'rental_close_months swallows errors: a failed run would read ok in Data jobs'; END IF;
  IF position('Asia/Famagusta' IN v_def) = 0 OR position('Europe/Istanbul' IN v_def) > 0
     OR position('IF v_launch IS NULL THEN' IN v_def) = 0 OR position('ON CONFLICT (dealer_id, month) DO NOTHING' IN v_def) = 0
     OR position('IF v_rows > 0 THEN' IN v_def) = 0 OR position('AND NOT d.is_demo' IN v_def) = 0
     OR position('INSERT INTO public.notifications (user_id, title, body, type) VALUES (r.id, ''Rental'', v_body, ''admin_alert'')' IN v_def) = 0
     OR position('FROM public.profiles p WHERE p.role = ''admin''' IN v_def) = 0 THEN
    RAISE EXCEPTION 'rental_close_months lost a code shape';
  END IF;
  -- cron + registry: exactly one registry row owns the job, and the job is the exact call
  IF (SELECT count(*) FROM cron.job WHERE jobname = 'rental-monthly-close' AND active AND schedule = '20 0 * * *'
        AND btrim(command) = 'SELECT public.rental_close_months();') <> 1 THEN
    RAISE EXCEPTION 'the rental-monthly-close cron job is missing or has the wrong schedule / command';
  END IF;
  IF (SELECT count(*) FROM public.data_jobs WHERE cron_jobnames @> ARRAY['rental-monthly-close']) <> 1
     OR NOT EXISTS (SELECT 1 FROM public.data_jobs WHERE key = 'rental-monthly-close' AND runner = 'cron_sql' AND kind = 'maintenance'
                     AND cron_jobnames = ARRAY['rental-monthly-close'] AND schedule_note IS NULL AND expected_every = interval '36 hours'
                     AND NOT switchable AND NOT paused) THEN
    RAISE EXCEPTION 'the rental-monthly-close data_jobs row is not the intended shape';
  END IF;
  -- every cron job still has exactly one registry row (20261205's coverage rule)
  SELECT count(*) INTO v_n FROM cron.job j WHERE (SELECT count(*) FROM public.data_jobs d WHERE j.jobname = ANY (d.cron_jobnames)) IS DISTINCT FROM 1;
  IF v_n <> 0 THEN RAISE EXCEPTION '% cron job(s) lack exactly one data_jobs row', v_n; END IF;
  -- push_log takes the new kind; contact_events keeps its posture
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.push_log'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) ILIKE '%kind%') THEN
    RAISE EXCEPTION 'push_log has a CHECK on kind';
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
VALUES ('20261257_rental_monthly.sql', 'f6dc30add949ac2b8f8cd4cb8b876fcc70a9d14b58c09c85c3dd935c0fef3edc')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

NOTIFY pgrst, 'reload schema';

-- ─── Verification after applying (read-only, run alone) ─────────────────────
--   verify_schema QUERY 1: the 20261257_rental_monthly rows read OK; QUERY 2: rental-monthly-close at 20 0 * * * with the exact call;
--   1066_notification_type counts 11 writers.
--
-- ─── Rollback (before any month is closed; afterwards export the snapshots first) ───
--   SELECT cron.unschedule('rental-monthly-close'); DELETE FROM public.data_jobs WHERE key = 'rental-monthly-close';
--   DROP FUNCTION public.rental_close_months(timestamptz), public.admin_rental_monthly(date), public.admin_rental_mark_month_sent(uuid, date);
--   DROP TABLE private.rental_monthly_snapshots;  -- the freeze trigger refuses DELETE / TRUNCATE, not DROP
--   DROP FUNCTION private.rental_snapshot_guard();
--   then restore the verify_schema rows (1066 count back to 10) and delete the schema_migrations_applied row.
