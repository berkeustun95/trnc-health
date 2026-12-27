-- ═══════════════════════════════════════════════════════════════════════════
-- 20261333 — Yeme-İçme: admin summary of automatic WhatsApp orders (database half)
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Orders are deleted after 30 days (test orders after 24 h, 20261132). This file keeps per-day, per-restaurant COUNTS so the
-- admin screen can still report a past month. No person is stored in any table made here.
--
-- BUCKETS (one automatic order = one eatery_order_sends row; the day is the Asia/Famagusta date of the ORDER's created_at)
--   total       every send row (the order went to the automatic path).
--   delivered   delivered_at IS NOT NULL OR confirmed_at IS NOT NULL. The second arm: a LATE button tap on a send that had already
--               fallen back or expired stamps confirmed_at without delivered_at (eatery_order_confirm), and the tap proves arrival.
--   confirmed   confirmed_at IS NOT NULL (the restaurant tapped the button). Always a subset of delivered.
--   fell_back   state IN ('fallback','expired','failed') AND delivered_at IS NULL AND confirmed_at IS NULL.
--   in_progress total - delivered - fell_back. Live only, never stored.
--
-- MERGE (stored counts vs what the surviving orders still show), one place: eatery_auto_order_daily_merged.
--   total / delivered / confirmed only grow: GREATEST. fell_back can go DOWN (the late tap above moves an order into delivered),
--   so it follows the live figure while the day's orders are all still there (live total >= stored total), else GREATEST, and is
--   always capped at total - delivered so the table's CHECK can never stop the refresh.
--
-- ESTIMATE, not an invoice: est_usd = (delivered + test delivered) x the utility rate in effect that day for +90 numbers. A message
-- that arrives after the customer was sent back has no delivered_at and is not counted; a resent message is counted once.
--
-- RATE: read on 2026-12-27 from Meta's USD list-rate card linked on https://developers.facebook.com/docs/whatsapp/pricing
-- ("Cost per message in USD on the WhatsApp Business Platform, effective October 1, 2026", row Turkey | USD | Marketing 0.0109 |
-- Utility 0.0009). The page's January 1 2027 update changes USD rates for India and Indonesia only. Meta charges per DELIVERED
-- message, and since 1 October 2026 utility messages inside an open service window are charged too. A new rate = a new row by migration.
--
-- WHO CAN READ / WRITE WHAT (plain English)
--   eatery_auto_order_daily, wa_rate_card: RLS on, ZERO policies, no privilege of any kind for PUBLIC, anon, authenticated or
--     service_role (table and column). Only the database owner and the DEFINER functions below reach them.
--   admin_eatery_auto_order_summary, admin_eatery_auto_order_people: authenticated only, and each refuses at its first statement
--     with NOT_ADMIN unless the caller is an admin with a real (non-guest) session. anon has no EXECUTE.
--   admin_eatery_auto_order_people returns a customer's display name and MASKED e-mail for automatic orders of the last 30 days.
--     It never returns a user id, a phone, an address or the full e-mail. eatery_mask_email is owner only.
--     Shape {total, rows}: rows = newest first, max 200; total = every automatic order of the window, so total > rows means cut.
--   eatery_auto_order_daily_live / _merged / _refresh, eatery_mask_email: owner only (no API role).
--
-- Public logs: no user totals, ids, numbers or names are printed; every RAISE text is a fixed phrase.
-- Apply: supabase-migrate (needs 20261321 and 20261205). Held undo: 20261334_undo_eatery_auto_order_stats.sql (never part of a release).
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ─── Pre-state ──────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF to_regclass('public.schema_migrations_applied') IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261321_eatery_auto_orders.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261321 (automatic WhatsApp orders) is not applied. Nothing applied.';
  END IF;
  IF to_regclass('public.eatery_orders') IS NULL OR to_regclass('public.eatery_order_sends') IS NULL OR to_regclass('public.eatery_partners') IS NULL
     OR to_regclass('public.profiles') IS NULL OR to_regclass('auth.users') IS NULL OR to_regclass('public.data_jobs') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: a table this file needs is missing. Nothing applied.';
  END IF;
  IF to_regprocedure('public.is_admin()') IS NULL OR to_regprocedure('public.is_anonymous_session()') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: a function this file relies on is missing. Nothing applied.';
  END IF;
  IF to_regclass('public.eatery_auto_order_daily') IS NOT NULL OR to_regclass('public.wa_rate_card') IS NOT NULL
     OR EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace
                 AND proname IN ('eatery_auto_order_daily_live', 'eatery_auto_order_daily_merged', 'eatery_auto_order_daily_refresh',
                                 'eatery_mask_email', 'admin_eatery_auto_order_summary', 'admin_eatery_auto_order_people')) THEN
    RAISE EXCEPTION 'REFUSING: an object of this file already exists. Nothing applied.';
  END IF;
END $$;

-- ─── Tables ─────────────────────────────────────────────────────────────────
-- partner_id has NO foreign key on purpose: a removed restaurant keeps its history (20261327).
CREATE TABLE public.eatery_auto_order_daily (
  day          date        NOT NULL,
  partner_id   uuid        NOT NULL,
  partner_name text        NOT NULL,
  is_test      boolean     NOT NULL,
  total        integer     NOT NULL,
  delivered    integer     NOT NULL,
  confirmed    integer     NOT NULL,
  fell_back    integer     NOT NULL,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT eatery_auto_order_daily_pkey PRIMARY KEY (day, partner_id, is_test),
  CONSTRAINT eatery_auto_order_daily_counts_check CHECK (
    total >= 0 AND delivered >= 0 AND confirmed >= 0 AND fell_back >= 0
    AND delivered <= total AND confirmed <= delivered AND fell_back <= total AND delivered + fell_back <= total)
);

CREATE TABLE public.wa_rate_card (
  effective_from  date    NOT NULL,
  country_code    text    NOT NULL,
  category        text    NOT NULL,
  usd_per_message numeric NOT NULL,
  source_url      text    NOT NULL,
  checked_on      date    NOT NULL,
  CONSTRAINT wa_rate_card_pkey PRIMARY KEY (effective_from, country_code, category),
  CONSTRAINT wa_rate_card_usd_check CHECK (usd_per_message >= 0)
);

ALTER TABLE public.eatery_auto_order_daily ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wa_rate_card ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.eatery_auto_order_daily, public.wa_rate_card FROM PUBLIC, anon, authenticated, service_role;

INSERT INTO public.wa_rate_card (effective_from, country_code, category, usd_per_message, source_url, checked_on) VALUES
  (DATE '2026-10-01', '+90', 'utility', 0.0009, 'https://developers.facebook.com/docs/whatsapp/pricing', DATE '2026-12-27');

-- ─── Functions ──────────────────────────────────────────────────────────────
CREATE FUNCTION public.eatery_mask_email(p text)
  RETURNS text
  LANGUAGE sql
  IMMUTABLE
  SET search_path = public, pg_temp
AS $fn$
  SELECT CASE
    WHEN p IS NULL OR p = '' THEN NULL
    WHEN p !~ '^[^@]+@[^@.][^@]*\.[^@.]+$' THEN '***'
    ELSE left(p, 1) || '***@' || left(split_part(p, '@', 2), 1) || '***.' || substring(p FROM '[^.]+$')
  END
$fn$;

CREATE FUNCTION public.eatery_auto_order_daily_live(p_from date)
  RETURNS TABLE (day date, partner_id uuid, partner_name text, is_test boolean, total integer, delivered integer,
                 confirmed integer, fell_back integer, in_progress integer)
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $fn$
  SELECT x.day, x.partner_id, x.partner_name, x.is_test,
         count(*)::int,
         count(*) FILTER (WHERE x.arrived)::int,
         count(*) FILTER (WHERE x.tapped)::int,
         count(*) FILTER (WHERE x.back)::int,
         count(*) FILTER (WHERE NOT x.arrived AND NOT x.back)::int
    FROM (SELECT (o.created_at AT TIME ZONE 'Asia/Famagusta')::date AS day, o.partner_id, p.name AS partner_name, o.is_test,
                 (s.delivered_at IS NOT NULL OR s.confirmed_at IS NOT NULL) AS arrived,
                 (s.confirmed_at IS NOT NULL) AS tapped,
                 (s.state IN ('fallback', 'expired', 'failed') AND s.delivered_at IS NULL AND s.confirmed_at IS NULL) AS back
            FROM public.eatery_order_sends s
            JOIN public.eatery_orders o ON o.id = s.order_id
            JOIN public.eatery_partners p ON p.id = o.partner_id
           WHERE o.created_at >= (p_from::timestamp AT TIME ZONE 'Asia/Famagusta')) x
   GROUP BY x.day, x.partner_id, x.partner_name, x.is_test
$fn$;

CREATE FUNCTION public.eatery_auto_order_daily_merged(p_from date)
  RETURNS TABLE (day date, partner_id uuid, partner_name text, is_test boolean, total integer, delivered integer,
                 confirmed integer, fell_back integer, in_progress integer, has_live boolean)
  LANGUAGE sql
  STABLE
  SET search_path = public, pg_temp
AS $fn$
  SELECT m.day, m.partner_id, m.partner_name, m.is_test, m.total, m.delivered, m.confirmed,
         LEAST(m.back, m.total - m.delivered),
         CASE WHEN m.has_live THEN LEAST(m.open, m.total - m.delivered - LEAST(m.back, m.total - m.delivered)) ELSE 0 END,
         m.has_live
    FROM (SELECT day, partner_id, COALESCE(l.partner_name, s.partner_name) AS partner_name, is_test,
                 GREATEST(s.total, l.total) AS total,
                 GREATEST(s.delivered, l.delivered) AS delivered,
                 GREATEST(s.confirmed, l.confirmed) AS confirmed,
                 CASE WHEN l.total >= COALESCE(s.total, 0) THEN l.fell_back ELSE GREATEST(s.fell_back, l.fell_back) END AS back,
                 l.in_progress AS open,
                 l.total IS NOT NULL AS has_live
            FROM (SELECT * FROM public.eatery_auto_order_daily d WHERE d.day >= p_from) s
            FULL JOIN public.eatery_auto_order_daily_live(p_from) l USING (day, partner_id, is_test)) m
$fn$;

CREATE FUNCTION public.eatery_auto_order_daily_refresh()
  RETURNS integer
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_n integer;
BEGIN
  INSERT INTO public.eatery_auto_order_daily AS t (day, partner_id, partner_name, is_test, total, delivered, confirmed, fell_back)
  SELECT m.day, m.partner_id, m.partner_name, m.is_test, m.total, m.delivered, m.confirmed, m.fell_back
    FROM public.eatery_auto_order_daily_merged((now() AT TIME ZONE 'Asia/Famagusta')::date - 31) m
   WHERE m.has_live
  ON CONFLICT (day, partner_id, is_test) DO UPDATE
     SET partner_name = excluded.partner_name, total = excluded.total, delivered = excluded.delivered,
         confirmed = excluded.confirmed, fell_back = excluded.fell_back, updated_at = now()
   WHERE (t.partner_name, t.total, t.delivered, t.confirmed, t.fell_back)
         IS DISTINCT FROM (excluded.partner_name, excluded.total, excluded.delivered, excluded.confirmed, excluded.fell_back);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$fn$;

CREATE FUNCTION public.admin_eatery_auto_order_summary(p_month date DEFAULT NULL)
  RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_today  date;
  v_from   date;
  v_to     date;
  v_months jsonb;
  v_rate   jsonb;
  v_days   jsonb;
BEGIN
  IF NOT public.is_admin() OR public.is_anonymous_session() THEN RAISE EXCEPTION 'NOT_ADMIN' USING ERRCODE = '42501'; END IF;

  v_today := (now() AT TIME ZONE 'Asia/Famagusta')::date;
  v_from  := date_trunc('month', COALESCE(p_month, v_today)::timestamp)::date;
  v_to    := (v_from + interval '1 month')::date;

  SELECT COALESCE(jsonb_agg(to_char(x.m, 'YYYY-MM-DD') ORDER BY x.m DESC), '[]'::jsonb) INTO v_months
    FROM (SELECT DISTINCT date_trunc('month', a.day::timestamp)::date AS m
            FROM (SELECT d.day FROM public.eatery_auto_order_daily d
                  UNION ALL
                  SELECT l.day FROM public.eatery_auto_order_daily_live(DATE '2000-01-01') l) a
           ORDER BY m DESC LIMIT 24) x;

  SELECT jsonb_build_object('usd_per_message', r.usd_per_message, 'country_code', r.country_code, 'category', r.category,
                            'effective_from', r.effective_from, 'source_url', r.source_url, 'checked_on', r.checked_on) INTO v_rate
    FROM public.wa_rate_card r
   WHERE r.country_code = '+90' AND r.category = 'utility' AND r.effective_from <= v_to - 1
   ORDER BY r.effective_from DESC LIMIT 1;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'day', x.day, 'partner_id', x.partner_id, 'partner_name', x.partner_name,
           'total', x.total, 'delivered', x.delivered, 'confirmed', x.confirmed, 'fell_back', x.fell_back, 'in_progress', x.in_progress,
           'test_total', x.test_total, 'test_delivered', x.test_delivered,
           'est_usd', round((x.delivered + x.test_delivered) * (SELECT r.usd_per_message FROM public.wa_rate_card r
                                                                 WHERE r.country_code = '+90' AND r.category = 'utility' AND r.effective_from <= x.day
                                                                 ORDER BY r.effective_from DESC LIMIT 1), 6))
           ORDER BY x.day DESC, x.partner_name, x.partner_id), '[]'::jsonb) INTO v_days
    FROM (SELECT m.day, m.partner_id,
                 COALESCE(max(m.partner_name) FILTER (WHERE NOT m.is_test), max(m.partner_name)) AS partner_name,
                 COALESCE(sum(m.total)       FILTER (WHERE NOT m.is_test), 0)::int AS total,
                 COALESCE(sum(m.delivered)   FILTER (WHERE NOT m.is_test), 0)::int AS delivered,
                 COALESCE(sum(m.confirmed)   FILTER (WHERE NOT m.is_test), 0)::int AS confirmed,
                 COALESCE(sum(m.fell_back)   FILTER (WHERE NOT m.is_test), 0)::int AS fell_back,
                 COALESCE(sum(m.in_progress) FILTER (WHERE NOT m.is_test), 0)::int AS in_progress,
                 COALESCE(sum(m.total)       FILTER (WHERE m.is_test), 0)::int AS test_total,
                 COALESCE(sum(m.delivered)   FILTER (WHERE m.is_test), 0)::int AS test_delivered
            FROM public.eatery_auto_order_daily_merged(v_from) m
           WHERE m.day < v_to
           GROUP BY m.day, m.partner_id) x;

  RETURN jsonb_build_object('month', v_from, 'today', v_today, 'months', v_months, 'rate', v_rate, 'days', v_days);
END;
$fn$;

CREATE FUNCTION public.admin_eatery_auto_order_people()
  RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_res jsonb;
BEGIN
  IF NOT public.is_admin() OR public.is_anonymous_session() THEN RAISE EXCEPTION 'NOT_ADMIN' USING ERRCODE = '42501'; END IF;

  -- count(*) OVER () runs before LIMIT: total is the whole window, over the same joins as the rows.
  SELECT jsonb_build_object(
           'total', COALESCE(max(x.total), 0),
           'rows',  COALESCE(jsonb_agg(x.j ORDER BY x.created_at DESC, x.code), '[]'::jsonb)) INTO v_res
    FROM (SELECT o.created_at, o.code, count(*) OVER () AS total,
                 jsonb_build_object(
                   'code',         o.code,
                   'created_at',   o.created_at,
                   'partner_name', p.name,
                   'outcome',      CASE WHEN s.confirmed_at IS NOT NULL THEN 'confirmed'
                                        WHEN s.delivered_at IS NOT NULL THEN 'delivered'
                                        WHEN s.state IN ('fallback', 'expired', 'failed') THEN 'fell_back'
                                        ELSE 'in_progress' END,
                   'is_test',      o.is_test,
                   'display_name', pr.display_name,
                   'email_masked', public.eatery_mask_email(u.email)) AS j
            FROM public.eatery_order_sends s
            JOIN public.eatery_orders o ON o.id = s.order_id
            JOIN public.eatery_partners p ON p.id = o.partner_id
            LEFT JOIN public.profiles pr ON pr.id = o.created_by
            LEFT JOIN auth.users u ON u.id = o.created_by
           WHERE o.created_at >= now() - interval '30 days'
           ORDER BY o.created_at DESC, o.code
           LIMIT 200) x;
  RETURN v_res;
END;
$fn$;

ALTER FUNCTION public.eatery_mask_email(text)                 OWNER TO postgres;
ALTER FUNCTION public.eatery_auto_order_daily_live(date)      OWNER TO postgres;
ALTER FUNCTION public.eatery_auto_order_daily_merged(date)    OWNER TO postgres;
ALTER FUNCTION public.eatery_auto_order_daily_refresh()       OWNER TO postgres;
ALTER FUNCTION public.admin_eatery_auto_order_summary(date)   OWNER TO postgres;
ALTER FUNCTION public.admin_eatery_auto_order_people()        OWNER TO postgres;

REVOKE ALL ON FUNCTION public.eatery_mask_email(text), public.eatery_auto_order_daily_live(date), public.eatery_auto_order_daily_merged(date),
                       public.eatery_auto_order_daily_refresh(), public.admin_eatery_auto_order_summary(date), public.admin_eatery_auto_order_people()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_eatery_auto_order_summary(date), public.admin_eatery_auto_order_people() TO authenticated;

COMMENT ON TABLE public.eatery_auto_order_daily IS
  'Per Famagusta day, restaurant and test flag: how many automatic WhatsApp orders were sent, delivered, confirmed, fell back. Counts only, outlives the order delete. 20261333.';
COMMENT ON TABLE public.wa_rate_card IS
  'WhatsApp price per delivered message (USD), by date, country code and category. New price = new row by migration. 20261333.';
COMMENT ON FUNCTION public.admin_eatery_auto_order_summary(date) IS
  'Admin only: one month of automatic-order counts per day and restaurant, with the estimated message cost. 20261333.';
COMMENT ON FUNCTION public.admin_eatery_auto_order_people() IS
  'Admin only: automatic orders of the last 30 days as {total, rows (newest max 200)} with display name and MASKED e-mail. Never an id, phone, address or full e-mail. 20261333.';

-- ─── Cron + registry ────────────────────────────────────────────────────────
-- Minute 36: no other hourly or sub-hourly job in this repo uses it, and it runs before the :40 order delete (20261132).
SELECT cron.unschedule('eatery-auto-order-stats') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'eatery-auto-order-stats');
SELECT cron.schedule('eatery-auto-order-stats', '36 * * * *', $job$
  SELECT public.eatery_auto_order_daily_refresh();
$job$);

INSERT INTO public.data_jobs (key, runner, kind, cron_jobnames, schedule_note, switchable, expected_every, sort) VALUES
  ('eatery-auto-order-stats', 'cron_sql', 'maintenance', ARRAY['eatery-auto-order-stats'], NULL, false, interval '3 hours', 69)
ON CONFLICT (key) DO NOTHING;

-- History starts now. PERFORM: a bare SELECT would print a row count into the public apply log.
DO $$
BEGIN
  PERFORM public.eatery_auto_order_daily_refresh();
END $$;

-- ═══ VERIFICATION — inside the transaction ══════════════════════════════════
DO $$
DECLARE
  t       text;
  v_n     int;
  v_names text;
  v_f     record;
BEGIN
  FOREACH t IN ARRAY ARRAY['eatery_auto_order_daily', 'wa_rate_card'] LOOP
    IF (SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.' || t)) IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'RLS is not on for %. Rolled back.', t;
    END IF;
    SELECT count(*), string_agg(policyname, ', ') INTO v_n, v_names FROM pg_policies WHERE schemaname = 'public' AND tablename = t;
    RAISE NOTICE 'policies on %: % (%)', t, v_n, COALESCE(v_names, 'none');
    IF v_n IS DISTINCT FROM 0 THEN
      RAISE EXCEPTION '% must have no policy. Rolled back.', t;
    END IF;
    IF EXISTS (SELECT 1 FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) r
                WHERE has_table_privilege(r, 'public.' || t, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                   OR has_any_column_privilege(r, 'public.' || t, 'SELECT,INSERT,UPDATE,REFERENCES'))
       OR EXISTS (SELECT 1 FROM pg_class c, aclexplode(c.relacl) a WHERE c.oid = to_regclass('public.' || t) AND a.grantee = 0) THEN
      RAISE EXCEPTION 'an API role or PUBLIC holds a privilege on %. Rolled back.', t;
    END IF;
  END LOOP;

  v_n := 0;
  FOR v_f IN
    SELECT p.oid, p.oid::regprocedure::text AS sig, p.proname, p.prosecdef, p.proconfig, p.proacl FROM pg_proc p
     WHERE p.pronamespace = 'public'::regnamespace
       AND (p.proname LIKE 'eatery\_auto\_order\_daily\_%' OR p.proname LIKE 'admin\_eatery\_auto\_order\_%' OR p.proname = 'eatery_mask_email')
  LOOP
    v_n := v_n + 1;
    IF has_function_privilege('anon', v_f.oid, 'EXECUTE') OR has_function_privilege('service_role', v_f.oid, 'EXECUTE')
       OR EXISTS (SELECT 1 FROM aclexplode(v_f.proacl) a WHERE a.grantee = 0) OR v_f.proacl IS NULL THEN
      RAISE EXCEPTION 'anon, service_role or PUBLIC can execute %. Rolled back.', v_f.sig;
    END IF;
    IF has_function_privilege('authenticated', v_f.oid, 'EXECUTE') IS DISTINCT FROM (v_f.proname LIKE 'admin\_%') THEN
      RAISE EXCEPTION 'authenticated EXECUTE is wrong on %. Rolled back.', v_f.sig;
    END IF;
    IF COALESCE(array_to_string(v_f.proconfig, ','), '') NOT LIKE '%search_path=public, pg_temp%' THEN
      RAISE EXCEPTION 'search_path is not pinned on %. Rolled back.', v_f.sig;
    END IF;
  END LOOP;
  RAISE NOTICE 'functions of this file checked: %', v_n;
  IF v_n IS DISTINCT FROM 6 THEN
    RAISE EXCEPTION 'expected six functions of this file. Rolled back.';
  END IF;

  IF (SELECT count(*) FROM cron.job WHERE jobname = 'eatery-auto-order-stats') IS DISTINCT FROM 1
     OR (SELECT count(*) FROM cron.job WHERE jobname = 'eatery-auto-order-stats' AND schedule = '36 * * * *' AND active
           AND command LIKE '%SELECT public.eatery_auto_order_daily_refresh();%') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'the stats cron job is not the one active job at 36 * * * *. Rolled back.';
  END IF;
  SELECT count(*) INTO v_n FROM cron.job j WHERE (SELECT count(*) FROM public.data_jobs d WHERE j.jobname = ANY (d.cron_jobnames)) IS DISTINCT FROM 1;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION '% cron job(s) lack exactly one data_jobs row. Rolled back.', v_n;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.data_jobs WHERE key = 'eatery-auto-order-stats' AND runner = 'cron_sql' AND kind = 'maintenance'
                   AND NOT switchable AND NOT paused AND expected_every = interval '3 hours' AND cron_jobnames = ARRAY['eatery-auto-order-stats']) THEN
    RAISE EXCEPTION 'the data_jobs row is not the intended one. Rolled back.';
  END IF;
  IF (SELECT count(*) FROM public.wa_rate_card) IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'the rate card does not hold exactly the one seeded row. Rolled back.';
  END IF;

  RAISE NOTICE 'automatic-order summary: tables, functions, grants, cron and registry in place';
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
VALUES ('20261333_eatery_auto_order_stats.sql', 'a4130229d7cb8a7cac2f1f840a47ae37dd932fe668aa2c7be3d5499bea148dbb')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

NOTIFY pgrst, 'reload schema';
