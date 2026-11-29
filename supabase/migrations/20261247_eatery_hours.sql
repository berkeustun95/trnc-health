-- ═══════════════════════════════════════════════════════════════════════════
-- 20261247 — Yeme-İçme working hours, part 1 (additive): eatery_partners.closed_on, eatery_open_at(), two admin RPCs
-- ═══════════════════════════════════════════════════════════════════════════
--
-- NOTHING IS BLOCKED BY THIS FILE. It adds the clock, the one-off closure date and the admin setters; it changes no order
-- path. The enforcement (create_eatery_order refusing 'eatery_closed') is 20261249, applied last and on its own, after the
-- production OTA that understands that message.
--
-- (1) eatery_partners.closed_on date, nullable. A ONE-OFF closure: the window that STARTS on that Cyprus date is closed,
--     including its after-midnight tail. Yesterday's tail running in the early hours of that date stays open. It expires by
--     itself (once the date is past it no longer matches anything). Readable under the existing table SELECT grant
--     (it is public information: "closed today"); no grant, policy or RLS change.
-- (2) public.eatery_open_at(p_hours jsonb, p_closed_on date, p_now timestamptz) RETURNS boolean, STABLE, the SQL twin of
--     utils/towingHours.js openState / windowFor, on the Europe/Nicosia clock:
--       • NULL or a non-object p_hours (or a NULL p_now) -> NULL, "no claim" (an order is allowed).
--       • day keys mon..sun; an absent key or an explicit null = closed that day; a malformed window (not
--         ^([01]\d|2[0-3]):[0-5]\d$, or not a string) = closed that day.
--       • close <= open = the window crosses midnight. Yesterday's overnight window is open while minutes < its close.
--         Today's window is open for [open, close), or for minutes >= open when it crosses midnight. Exactly at close: closed.
--       • closure: yesterday's tail counts as closed when p_closed_on = local date - 1; today's window counts as closed when
--         p_closed_on = local date.
--       • 24/7 is {"open":"00:00","close":"00:00"} on every day (close <= open: a window from 00:00 to the next 00:00).
--         No new key, no "24:00". It is open at 00:00, 12:00 and 23:59, and across the 23:59 -> 00:00 minute.
--     EXECUTE: NO client role (revoked from PUBLIC, anon, authenticated). Least privilege: it is pure, the app computes
--     the same thing in JS (shared fixture __tests__/fixtures/eatery-hours-cases.json), and create_eatery_order
--     (SECURITY DEFINER, owner postgres, 20261249) calls it as its owner.
-- (3) public.admin_set_eatery_hours(p_partner uuid, p_hours jsonb) RETURNS jsonb. Admin only. All 7 day keys must be
--     present (closed = explicit JSON null); each value is null or exactly {open, close} as HH:MM. Refusals (P0001):
--     forbidden | invalid_partner | invalid_hours (NULL, not an object, a missing / extra key, a malformed window) |
--     all_closed (all 7 null) | same_time (open = close unless both are 00:00). Writes opening_hours and returns
--     {opening_hours, closed_on}.
-- (4) public.admin_set_eatery_closed_on(p_partner uuid, p_date date) RETURNS jsonb. Admin only. p_date must be NULL (undo)
--     or today's Europe/Nicosia date (invalid_date otherwise; invalid_partner for an unknown partner). Writes closed_on and
--     returns {opening_hours, closed_on}.
--
-- ─── WHO CAN READ / WRITE WHAT ──────────────────────────────────────────────
--   • eatery_partners: NO policy, grant or RLS change. The pair of SELECT policies (active rows; ADA Preview key for inactive
--     rows) is asserted unchanged below. closed_on is readable by whoever can read the row (public info). No client role has
--     INSERT / UPDATE / DELETE on the table (asserted); all writes still go through service_role, postgres, or these two RPCs.
--   • admin_set_eatery_hours / admin_set_eatery_closed_on: EXECUTE for authenticated only (no PUBLIC, no anon), and the body
--     refuses unless the caller is a signed-in NON-GUEST ADMIN (auth.uid() not null, not an anonymous session, is_admin()):
--     a guest, a customer, a provider or a signed-out caller gets 'forbidden' (or 42501 for anon) and nothing is written.
--     They change one column of one partner row each (opening_hours, closed_on) plus updated_at, never anything else.
--   • eatery_open_at: nobody on the client side; pure, reads and writes nothing.
--   Business details only; no personal data.
--
-- PROOF (inside this file): the column is date / nullable / no default; the three functions exist once, owner postgres,
-- search_path pinned, the right volatility, the exact EXECUTE grantee lists; both admin bodies carry the gate before any
-- UPDATE; behaviour on fixed instants (positive and negative, summer, winter and both DST changes); the admin gate refuses a
-- guest and a non-admin as authenticated and anon cannot execute (positive control: the grants and eatery_open_at work);
-- the eatery_partners policy set and table privileges are what they were; search_content still has no eatery arm.
-- The full behaviour matrix is the shared fixture, run by scripts/test-eatery-hours-sql.mjs. Nothing printed is a count of
-- users or an id.
--
-- Apply: gh workflow run supabase-migrate -f files="20261247_eatery_hours.sql 20261248_eatery_test_partner_data.sql" (dry),
-- then -f apply=true after Berke's go. Re-runnable. Ends with NOTIFY pgrst (new column).
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ─── Pre-state ──────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_names text[];
  v_t record;
BEGIN
  IF to_regclass('public.schema_migrations_applied') IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261198_eatery_order_status_slice3.sql') THEN
    RAISE EXCEPTION 'pre-state: 20261198 is not in the ledger. Nothing applied.';
  END IF;
  IF to_regprocedure('public.is_admin()') IS NULL OR to_regprocedure('public.is_anonymous_session()') IS NULL THEN
    RAISE EXCEPTION 'pre-state: is_admin() / is_anonymous_session() missing. Nothing applied.';
  END IF;
  SELECT data_type, is_nullable, column_default INTO v_t FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'eatery_partners' AND column_name = 'closed_on';
  IF FOUND AND (v_t.data_type IS DISTINCT FROM 'date' OR v_t.is_nullable IS DISTINCT FROM 'YES' OR v_t.column_default IS NOT NULL) THEN
    RAISE EXCEPTION 'pre-state: eatery_partners.closed_on exists as % nullable=% default=% (want date NULL, no default). Nothing applied.',
      v_t.data_type, v_t.is_nullable, v_t.column_default;
  END IF;
  SELECT array_agg(policyname::text ORDER BY policyname) INTO v_names FROM pg_policies WHERE schemaname = 'public' AND tablename = 'eatery_partners';
  IF v_names IS DISTINCT FROM ARRAY['eatery_partners_select_active','eatery_partners_select_preview'] THEN
    RAISE EXCEPTION 'pre-state: eatery_partners policies are % (want the 1119 pair). Nothing applied.', v_names;
  END IF;
  PERFORM set_config('ada.m1247_policies', array_to_string(v_names, ','), true);
END $$;

-- ─── (1) the closure column ─────────────────────────────────────────────────
ALTER TABLE public.eatery_partners ADD COLUMN IF NOT EXISTS closed_on date;
COMMENT ON COLUMN public.eatery_partners.closed_on IS
  'A one-off closure: the opening window that STARTS on this Europe/Nicosia date is closed, including its after-midnight tail; yesterday''s tail running in the early hours of that date stays open. NULL = no closure. Expires by itself once the date is past. Written only by admin_set_eatery_closed_on (today or NULL). Public information. 20261247.';

-- ─── (2) eatery_open_at: the SQL twin of utils/towingHours.js openState ─────
CREATE OR REPLACE FUNCTION public.eatery_open_at(p_hours jsonb, p_closed_on date, p_now timestamptz)
  RETURNS boolean
  LANGUAGE plpgsql
  STABLE
  SET search_path = public, pg_temp
AS $fn$
DECLARE
  c_days constant text[] := ARRAY['sun','mon','tue','wed','thu','fri','sat'];
  c_hhmm constant text := '^([01][0-9]|2[0-3]):[0-5][0-9]$';
  v_local timestamp;
  v_date  date;
  v_min   int;
  v_dow   int;
  v_w     jsonb;
  v_open  int;
  v_close int;
BEGIN
  IF p_hours IS NULL OR jsonb_typeof(p_hours) IS DISTINCT FROM 'object' OR p_now IS NULL THEN
    RETURN NULL;
  END IF;

  v_local := p_now AT TIME ZONE 'Europe/Nicosia';
  v_date  := v_local::date;
  v_min   := extract(hour FROM v_local)::int * 60 + extract(minute FROM v_local)::int;
  v_dow   := extract(dow FROM v_local)::int;

  -- Yesterday's overnight window (close <= open) is still running while minutes < its close, unless that window was the closed one.
  v_w := p_hours -> c_days[((v_dow + 6) % 7) + 1];
  IF jsonb_typeof(v_w) = 'object'
     AND jsonb_typeof(v_w -> 'open') = 'string' AND jsonb_typeof(v_w -> 'close') = 'string'
     AND (v_w ->> 'open') ~ c_hhmm AND (v_w ->> 'close') ~ c_hhmm THEN
    v_open  := substr(v_w ->> 'open', 1, 2)::int * 60 + substr(v_w ->> 'open', 4, 2)::int;
    v_close := substr(v_w ->> 'close', 1, 2)::int * 60 + substr(v_w ->> 'close', 4, 2)::int;
    IF v_close <= v_open AND v_min < v_close AND p_closed_on IS DISTINCT FROM v_date - 1 THEN
      RETURN true;
    END IF;
  END IF;

  -- Today's window.
  v_w := p_hours -> c_days[v_dow + 1];
  IF jsonb_typeof(v_w) = 'object'
     AND jsonb_typeof(v_w -> 'open') = 'string' AND jsonb_typeof(v_w -> 'close') = 'string'
     AND (v_w ->> 'open') ~ c_hhmm AND (v_w ->> 'close') ~ c_hhmm THEN
    IF p_closed_on IS NOT DISTINCT FROM v_date THEN
      RETURN false;
    END IF;
    v_open  := substr(v_w ->> 'open', 1, 2)::int * 60 + substr(v_w ->> 'open', 4, 2)::int;
    v_close := substr(v_w ->> 'close', 1, 2)::int * 60 + substr(v_w ->> 'close', 4, 2)::int;
    IF v_close <= v_open THEN
      RETURN v_min >= v_open;
    END IF;
    RETURN v_min >= v_open AND v_min < v_close;
  END IF;

  RETURN false;
END;
$fn$;
ALTER FUNCTION public.eatery_open_at(jsonb, date, timestamptz) OWNER TO postgres;
REVOKE EXECUTE ON FUNCTION public.eatery_open_at(jsonb, date, timestamptz) FROM PUBLIC, anon, authenticated;
COMMENT ON FUNCTION public.eatery_open_at(jsonb, date, timestamptz) IS
  'Is a partner open at p_now (Europe/Nicosia clock)? SQL twin of utils/towingHours.js openState: day keys mon..sun, absent / null / malformed day = closed, close <= open crosses midnight, exactly at close = closed, yesterday''s overnight tail counted. p_closed_on closes the window that starts on that local date (and yesterday''s tail when it is the day before). {"open":"00:00","close":"00:00"} on a day = open all day. NULL or non-object hours (or NULL p_now) = NULL, no claim. No client EXECUTE; create_eatery_order (20261249) calls it as its owner. 20261247.';

-- ─── (3) admin_set_eatery_hours ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.admin_set_eatery_hours(p_partner uuid, p_hours jsonb)
  RETURNS jsonb
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $fn$
DECLARE
  c_days constant text[] := ARRAY['mon','tue','wed','thu','fri','sat','sun'];
  c_hhmm constant text := '^([01][0-9]|2[0-3]):[0-5][0-9]$';
  v_k      text;
  v_w      jsonb;
  v_n      int := 0;
  v_same   boolean := false;
  v_row    record;
BEGIN
  IF auth.uid() IS NULL OR public.is_anonymous_session() OR NOT public.is_admin() THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'forbidden';
  END IF;
  IF p_partner IS NULL OR NOT EXISTS (SELECT 1 FROM public.eatery_partners WHERE id = p_partner) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'invalid_partner';
  END IF;
  IF p_hours IS NULL OR jsonb_typeof(p_hours) IS DISTINCT FROM 'object'
     OR (SELECT count(*) FROM jsonb_object_keys(p_hours)) IS DISTINCT FROM 7 THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'invalid_hours';
  END IF;
  FOREACH v_k IN ARRAY c_days LOOP
    IF NOT (p_hours ? v_k) THEN
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'invalid_hours';
    END IF;
    v_w := p_hours -> v_k;
    IF jsonb_typeof(v_w) = 'null' THEN
      CONTINUE;
    END IF;
    IF jsonb_typeof(v_w) IS DISTINCT FROM 'object'
       OR (SELECT count(*) FROM jsonb_object_keys(v_w)) IS DISTINCT FROM 2
       OR NOT (v_w ? 'open' AND v_w ? 'close')
       OR jsonb_typeof(v_w -> 'open') IS DISTINCT FROM 'string' OR jsonb_typeof(v_w -> 'close') IS DISTINCT FROM 'string'
       OR (v_w ->> 'open') !~ c_hhmm OR (v_w ->> 'close') !~ c_hhmm THEN
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'invalid_hours';
    END IF;
    v_n := v_n + 1;
    IF (v_w ->> 'open') = (v_w ->> 'close') AND (v_w ->> 'open') <> '00:00' THEN
      v_same := true;
    END IF;
  END LOOP;
  IF v_n = 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'all_closed';
  END IF;
  IF v_same THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'same_time';
  END IF;

  UPDATE public.eatery_partners SET opening_hours = p_hours, updated_at = now()
   WHERE id = p_partner
  RETURNING opening_hours, closed_on INTO v_row;
  RETURN jsonb_build_object('opening_hours', v_row.opening_hours, 'closed_on', v_row.closed_on);
END;
$fn$;
ALTER FUNCTION public.admin_set_eatery_hours(uuid, jsonb) OWNER TO postgres;
REVOKE EXECUTE ON FUNCTION public.admin_set_eatery_hours(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.admin_set_eatery_hours(uuid, jsonb) TO authenticated;
COMMENT ON FUNCTION public.admin_set_eatery_hours(uuid, jsonb) IS
  'Admin only (signed-in non-guest admin session; anything else = P0001 forbidden). Replaces one eatery partner''s opening_hours: all 7 keys mon..sun present, each null (closed) or exactly {open, close} as HH:MM. Refuses invalid_partner | invalid_hours | all_closed (all 7 null) | same_time (open = close unless both 00:00, which is 24 hours). Returns {opening_hours, closed_on}. Writes only opening_hours and updated_at. 20261247.';

-- ─── (4) admin_set_eatery_closed_on ─────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.admin_set_eatery_closed_on(p_partner uuid, p_date date)
  RETURNS jsonb
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_row record;
BEGIN
  IF auth.uid() IS NULL OR public.is_anonymous_session() OR NOT public.is_admin() THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'forbidden';
  END IF;
  IF p_partner IS NULL OR NOT EXISTS (SELECT 1 FROM public.eatery_partners WHERE id = p_partner) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'invalid_partner';
  END IF;
  IF p_date IS NOT NULL AND p_date IS DISTINCT FROM (now() AT TIME ZONE 'Europe/Nicosia')::date THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'invalid_date';
  END IF;

  UPDATE public.eatery_partners SET closed_on = p_date, updated_at = now()
   WHERE id = p_partner
  RETURNING opening_hours, closed_on INTO v_row;
  RETURN jsonb_build_object('opening_hours', v_row.opening_hours, 'closed_on', v_row.closed_on);
END;
$fn$;
ALTER FUNCTION public.admin_set_eatery_closed_on(uuid, date) OWNER TO postgres;
REVOKE EXECUTE ON FUNCTION public.admin_set_eatery_closed_on(uuid, date) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.admin_set_eatery_closed_on(uuid, date) TO authenticated;
COMMENT ON FUNCTION public.admin_set_eatery_closed_on(uuid, date) IS
  'Admin only (signed-in non-guest admin session; anything else = P0001 forbidden). Sets or clears one eatery partner''s one-off closure date: p_date must be NULL (undo) or today''s Europe/Nicosia date, else invalid_date (invalid_partner for an unknown partner). Returns {opening_hours, closed_on}. Writes only closed_on and updated_at. 20261247.';

-- ─── Post-state + proof ─────────────────────────────────────────────────────
DO $$
DECLARE
  v_open oid := to_regprocedure('public.eatery_open_at(jsonb,date,timestamptz)');
  v_h    oid := to_regprocedure('public.admin_set_eatery_hours(uuid,jsonb)');
  v_c    oid := to_regprocedure('public.admin_set_eatery_closed_on(uuid,date)');
  v_def  text;
  v_g    text;
  v_want text;
  v_f    oid;
  v_names text[];
  v_report text := '';
  r record;
  v_got  boolean;
  v_hit  text;
  v_sc   text;
BEGIN
  IF v_open IS NULL OR v_h IS NULL OR v_c IS NULL THEN
    RAISE EXCEPTION 'post-state: eatery_open_at / admin_set_eatery_hours / admin_set_eatery_closed_on missing. Rolled back.';
  END IF;
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('eatery_open_at','admin_set_eatery_hours','admin_set_eatery_closed_on')) IS DISTINCT FROM 3 THEN
    RAISE EXCEPTION 'post-state: each of the three functions must have exactly one overload. Rolled back.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'eatery_partners'
                  AND column_name = 'closed_on' AND data_type = 'date' AND is_nullable = 'YES' AND column_default IS NULL) THEN
    RAISE EXCEPTION 'post-state: eatery_partners.closed_on is not date NULL with no default. Rolled back.';
  END IF;

  -- shape: owner, volatility, DEFINER-ness, search_path
  IF (SELECT count(*) FROM pg_proc p WHERE p.oid = v_open AND NOT p.prosecdef AND p.provolatile = 's'
        AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig @> ARRAY['search_path=public, pg_temp']) IS DISTINCT FROM 1
     OR (SELECT count(*) FROM pg_proc p WHERE p.oid IN (v_h, v_c) AND p.prosecdef AND p.provolatile = 'v'
           AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig @> ARRAY['search_path=public, pg_temp']) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'post-state: eatery_open_at must be INVOKER STABLE; the two admin RPCs DEFINER VOLATILE; all owner postgres, search_path public, pg_temp. Rolled back.';
  END IF;

  -- EXECUTE grantees other than the owner and service_role, as one sorted list per function.
  FOR v_f, v_want IN SELECT x.f, x.want FROM (VALUES (v_open, ''), (v_h, 'authenticated'), (v_c, 'authenticated')) x(f, want) LOOP
    SELECT COALESCE((SELECT string_agg(DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE r2.rolname END, ',')
                       FROM pg_proc p, LATERAL aclexplode(p.proacl) a LEFT JOIN pg_roles r2 ON r2.oid = a.grantee
                      WHERE p.oid = v_f AND a.privilege_type = 'EXECUTE' AND a.grantee <> p.proowner
                        AND r2.rolname IS DISTINCT FROM 'service_role'), '') INTO v_g;
    IF v_g IS DISTINCT FROM v_want THEN
      RAISE EXCEPTION 'post-state grants: an EXECUTE list is [%] (want [%]). Rolled back.', v_g, v_want;
    END IF;
  END LOOP;
  -- positive control beside the denials above: authenticated really can run the admin RPCs, anon really cannot
  IF NOT has_function_privilege('authenticated', v_h, 'EXECUTE') OR NOT has_function_privilege('authenticated', v_c, 'EXECUTE')
     OR has_function_privilege('anon', v_h, 'EXECUTE') OR has_function_privilege('anon', v_c, 'EXECUTE')
     OR has_function_privilege('authenticated', v_open, 'EXECUTE') OR has_function_privilege('anon', v_open, 'EXECUTE') THEN
    RAISE EXCEPTION 'post-state grants: has_function_privilege disagrees with the ACL lists. Rolled back.';
  END IF;

  -- bodies: the admin gate first, before any write
  FOR v_f, v_want IN SELECT x.f, x.w FROM (VALUES (v_h, 'UPDATE public.eatery_partners SET opening_hours'), (v_c, 'UPDATE public.eatery_partners SET closed_on')) x(f, w) LOOP
    v_def := pg_get_functiondef(v_f);
    IF position('IF auth.uid() IS NULL OR public.is_anonymous_session() OR NOT public.is_admin() THEN' IN v_def) = 0
       OR position('MESSAGE = ''forbidden''' IN v_def) = 0
       OR position(v_want IN v_def) = 0
       OR position('IF auth.uid() IS NULL OR public.is_anonymous_session() OR NOT public.is_admin() THEN' IN v_def) > position(v_want IN v_def) THEN
      RAISE EXCEPTION 'admin RPC body: the admin gate must come first and the one UPDATE after it (%). Rolled back.', v_want;
    END IF;
  END LOOP;
  v_def := pg_get_functiondef(v_open);
  IF v_def LIKE '%UPDATE %' OR v_def LIKE '%INSERT %' OR v_def LIKE '%DELETE FROM%' OR position('Europe/Nicosia' IN v_def) = 0 THEN
    RAISE EXCEPTION 'eatery_open_at body: must be read-only and on the Europe/Nicosia clock. Rolled back.';
  END IF;

  -- this server's tz data: UTC+2 in winter, UTC+3 in summer
  IF ('2026-01-15 21:30:00+00'::timestamptz AT TIME ZONE 'Europe/Nicosia')::date IS DISTINCT FROM date '2026-01-15'
     OR ('2026-01-15 22:30:00+00'::timestamptz AT TIME ZONE 'Europe/Nicosia')::date IS DISTINCT FROM date '2026-01-16'
     OR ('2026-07-15 20:30:00+00'::timestamptz AT TIME ZONE 'Europe/Nicosia')::date IS DISTINCT FROM date '2026-07-15'
     OR ('2026-07-15 21:30:00+00'::timestamptz AT TIME ZONE 'Europe/Nicosia')::date IS DISTINCT FROM date '2026-07-16' THEN
    RAISE EXCEPTION 'post-state: Europe/Nicosia does not give UTC+2 in winter / UTC+3 in summer on this server. Rolled back.';
  END IF;

  -- behaviour on fixed instants (positive AND negative; the whole matrix is the shared fixture in the harness)
  FOR r IN
    SELECT * FROM (VALUES
      ('summer 21:59 local is open',                 '{"wed":{"open":"09:00","close":"22:00"}}'::jsonb, NULL::date, '2026-07-15T18:59:00Z'::timestamptz, true),
      ('summer exactly at close is closed',          '{"wed":{"open":"09:00","close":"22:00"}}'::jsonb, NULL::date, '2026-07-15T19:00:00Z'::timestamptz, false),
      ('winter exactly at open is open',             '{"wed":{"open":"09:00","close":"22:00"}}'::jsonb, NULL::date, '2026-01-14T07:00:00Z'::timestamptz, true),
      ('winter 08:59 local is closed',               '{"wed":{"open":"09:00","close":"22:00"}}'::jsonb, NULL::date, '2026-01-14T06:59:00Z'::timestamptz, false),
      ('overnight tail thu 03:59 local is open',     '{"wed":{"open":"20:00","close":"04:00"}}'::jsonb, NULL::date, '2026-07-16T00:59:00Z'::timestamptz, true),
      ('overnight tail thu 04:00 local is closed',   '{"wed":{"open":"20:00","close":"04:00"}}'::jsonb, NULL::date, '2026-07-16T01:00:00Z'::timestamptz, false),
      ('24/7 at 23:59 is open',                      '{"wed":{"open":"00:00","close":"00:00"}}'::jsonb, NULL::date, '2026-07-15T20:59:00Z'::timestamptz, true),
      ('24/7 on wed only closes at thu 00:00',       '{"wed":{"open":"00:00","close":"00:00"}}'::jsonb, NULL::date, '2026-07-15T21:00:00Z'::timestamptz, false),
      ('null day is closed',                         '{"wed":null}'::jsonb,                             NULL::date, '2026-07-15T09:00:00Z'::timestamptz, false),
      ('malformed window is closed',                 '{"wed":{"open":"9:00","close":"22:00"}}'::jsonb,  NULL::date, '2026-07-15T09:00:00Z'::timestamptz, false),
      ('closure today closes the day',               '{"wed":{"open":"09:00","close":"22:00"}}'::jsonb, date '2026-07-15', '2026-07-15T09:00:00Z'::timestamptz, false),
      ('closure tomorrow has no effect',             '{"wed":{"open":"09:00","close":"22:00"}}'::jsonb, date '2026-07-16', '2026-07-15T09:00:00Z'::timestamptz, true),
      ('closure yesterday covers its tail',          '{"wed":{"open":"20:00","close":"04:00"}}'::jsonb, date '2026-07-15', '2026-07-15T23:00:00Z'::timestamptz, false),
      ('spring DST: 01:00Z is 04:00 local, open',    '{"sun":{"open":"04:00","close":"22:00"}}'::jsonb, NULL::date, '2026-03-29T01:00:00Z'::timestamptz, true),
      ('spring DST: 00:59Z is 02:59 local, closed',  '{"sun":{"open":"04:00","close":"22:00"}}'::jsonb, NULL::date, '2026-03-29T00:59:00Z'::timestamptz, false),
      ('autumn DST: 01:30Z is 03:30 local, closed',  '{"sun":{"open":"04:00","close":"22:00"}}'::jsonb, NULL::date, '2026-10-25T01:30:00Z'::timestamptz, false),
      ('autumn DST: 02:00Z is 04:00 local, open',    '{"sun":{"open":"04:00","close":"22:00"}}'::jsonb, NULL::date, '2026-10-25T02:00:00Z'::timestamptz, true)
    ) z(label, hours, closed_on, at, want)
  LOOP
    v_got := public.eatery_open_at(r.hours, r.closed_on, r.at);
    IF v_got IS DISTINCT FROM r.want THEN
      RAISE EXCEPTION 'eatery_open_at behaviour: "%" gave % (want %). Rolled back.', r.label, v_got, r.want;
    END IF;
  END LOOP;
  IF public.eatery_open_at(NULL, NULL, now()) IS NOT NULL
     OR public.eatery_open_at('"x"'::jsonb, NULL, now()) IS NOT NULL
     OR public.eatery_open_at('{"wed":{"open":"09:00","close":"22:00"}}'::jsonb, NULL, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'eatery_open_at: NULL / non-object hours and a NULL instant must answer NULL (no claim). Rolled back.';
  END IF;

  -- the admin gate refuses a signed-in non-admin, a guest and anon (positive control: the grants above, and the function works as postgres)
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'role', 'authenticated', 'is_anonymous', false)::text, true);
  v_hit := '';
  BEGIN
    PERFORM public.admin_set_eatery_hours(gen_random_uuid(), '{}'::jsonb);
    v_hit := 'hours: ran';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM IS DISTINCT FROM 'forbidden' THEN v_hit := 'hours: ' || SQLERRM; END IF;
  END;
  BEGIN
    PERFORM public.admin_set_eatery_closed_on(gen_random_uuid(), NULL);
    v_hit := v_hit || ' closed_on: ran';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM IS DISTINCT FROM 'forbidden' THEN v_hit := v_hit || ' closed_on: ' || SQLERRM; END IF;
  END;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'role', 'authenticated', 'is_anonymous', true)::text, true);
  BEGIN
    PERFORM public.admin_set_eatery_hours(gen_random_uuid(), '{}'::jsonb);
    v_hit := v_hit || ' guest hours: ran';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM IS DISTINCT FROM 'forbidden' THEN v_hit := v_hit || ' guest hours: ' || SQLERRM; END IF;
  END;
  RESET ROLE;
  SET LOCAL ROLE anon;
  PERFORM set_config('request.jwt.claims', '', true);
  BEGIN
    PERFORM public.admin_set_eatery_hours(gen_random_uuid(), '{}'::jsonb);
    v_hit := v_hit || ' anon: ran';
  EXCEPTION
    WHEN insufficient_privilege THEN NULL;
    WHEN OTHERS THEN v_hit := v_hit || ' anon: ' || SQLERRM;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  IF v_hit <> '' THEN
    RAISE EXCEPTION 'admin gate: a non-admin / guest / anon call was not refused as expected [%]. Rolled back.', v_hit;
  END IF;

  -- policies and table privileges are what they were (RLS is permissive-OR: the whole set, printed)
  SELECT array_agg(policyname::text ORDER BY policyname) INTO v_names FROM pg_policies WHERE schemaname = 'public' AND tablename = 'eatery_partners';
  IF array_to_string(v_names, ',') IS DISTINCT FROM current_setting('ada.m1247_policies', true)
     OR v_names IS DISTINCT FROM ARRAY['eatery_partners_select_active','eatery_partners_select_preview']
     OR (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'eatery_partners') IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'after: eatery_partners policies are % (want the unchanged 1119 pair). Rolled back.', v_names;
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.eatery_partners'::regclass) THEN
    RAISE EXCEPTION 'after: RLS is off on eatery_partners. Rolled back.';
  END IF;
  IF NOT has_table_privilege('anon', 'public.eatery_partners', 'SELECT') OR NOT has_table_privilege('authenticated', 'public.eatery_partners', 'SELECT')
     OR NOT has_column_privilege('anon', 'public.eatery_partners', 'closed_on', 'SELECT') THEN
    RAISE EXCEPTION 'CONTROL FAILED: anon / authenticated cannot SELECT eatery_partners.closed_on (public information). Rolled back.';
  END IF;
  IF has_table_privilege('anon', 'public.eatery_partners', 'INSERT') OR has_table_privilege('anon', 'public.eatery_partners', 'UPDATE') OR has_table_privilege('anon', 'public.eatery_partners', 'DELETE')
     OR has_table_privilege('authenticated', 'public.eatery_partners', 'INSERT') OR has_table_privilege('authenticated', 'public.eatery_partners', 'UPDATE') OR has_table_privilege('authenticated', 'public.eatery_partners', 'DELETE')
     OR has_column_privilege('anon', 'public.eatery_partners', 'closed_on', 'UPDATE') OR has_column_privilege('authenticated', 'public.eatery_partners', 'closed_on', 'UPDATE')
     OR has_column_privilege('authenticated', 'public.eatery_partners', 'opening_hours', 'UPDATE') THEN
    RAISE EXCEPTION 'after: a client role can write eatery_partners. Rolled back.';
  END IF;

  -- search_content: still no eatery arm (positive control: the places arm), as 20261119 asserted
  v_sc := pg_get_functiondef(to_regprocedure('public.search_content(text,double precision,double precision)'));
  IF v_sc IS NULL OR v_sc NOT ILIKE '%FROM places p%' THEN
    RAISE EXCEPTION 'CONTROL FAILED: search_content definition not read, or lost its places arm. Rolled back.';
  END IF;
  IF v_sc ILIKE '%FROM eatery_partners%' OR v_sc ILIKE '%FROM public.eatery_partners%'
     OR v_sc ILIKE '%JOIN eatery_partners%' OR v_sc ILIKE '%JOIN public.eatery_partners%' THEN
    RAISE EXCEPTION 'search_content has an eatery arm. Rolled back.';
  END IF;

  FOR r IN SELECT policyname, roles::text AS roles FROM pg_policies WHERE schemaname = 'public' AND tablename = 'eatery_partners' ORDER BY policyname LOOP
    v_report := v_report || E'\n  ' || r.policyname || ' ' || r.roles;
  END LOOP;
  RAISE NOTICE 'post-state ok: closed_on date NULL; eatery_open_at (no client EXECUTE), admin_set_eatery_hours + admin_set_eatery_closed_on (authenticated, admin-gated); eatery_partners policies unchanged:%', v_report;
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
VALUES ('20261247_eatery_hours.sql', '757793f76ac3d1d21198cbe43a0aaa991fd14323a511eca22d42d088badc09e5')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;
RESET ROLE;

NOTIFY pgrst, 'reload schema';

-- ─── Rollback ──
--   DROP FUNCTION IF EXISTS public.admin_set_eatery_closed_on(uuid, date);
--   DROP FUNCTION IF EXISTS public.admin_set_eatery_hours(uuid, jsonb);
--   DROP FUNCTION IF EXISTS public.eatery_open_at(jsonb, date, timestamptz);
--   ALTER TABLE public.eatery_partners DROP COLUMN IF EXISTS closed_on;   (only before 20261249 is applied)
