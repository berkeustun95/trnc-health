-- ═══════════════════════════════════════════════════════════════════════════
-- 20261258 — Araç Kiralama Slice 2 (3/3): a random QR code per firm and the scan counter
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Builds on 20261256 / 20261257. Contents:
--   1. private.rental_firm_ops.qr_code (text, nullable, UNIQUE, 10 characters from an unambiguous 32-letter alphabet, WRITE-ONCE:
--      the guard trigger raises QR_CODE_WRITE_ONCE on any change of a set code; a demo firm can never carry one).
--   2. private.rental_qr_generate(): the code source. Random, never derived from a slug, name, id or anything else: it takes
--      10 bytes from gen_random_uuid() (the server's CSPRNG; the same source 20261194's PIN generator uses; pgcrypto is not
--      used anywhere in this repo) and maps each byte's low 5 bits onto the alphabet (256 / 32 is exact: no bias). Byte 6,
--      whose high nibble is the fixed UUID version digit, is skipped.
--   3. public.admin_rental_issue_qr(dealer): admin only; non-demo firms only; returns the firm's code, creating it the first
--      time (the same code every time after).
--   4. public.rental_qr_scan(code): the scan counter. Called by the Cloudflare Worker (a later slice) when a poster is scanned.
--      It writes ONE contact_events row (module cars, entity_id = the firm, action qr_scan) and returns only a status.
--
-- WHO CAN READ / WRITE AFTER THIS FILE
--   private.rental_firm_ops.qr_code: no client privilege at all (the table has none, 20261255); reached only through the
--     functions below. A code, once set, cannot change for anybody, the database owner included (trigger).
--   admin_rental_issue_qr(uuid): SECURITY DEFINER, owner postgres, search_path empty, EXECUTE for authenticated only (not anon,
--     not PUBLIC, not service_role); refuses NOT_ADMIN unless is_admin() AND NOT is_anonymous_session() as its first statement.
--     Only an admin can read or create a code.
--   rental_qr_scan(text): SECURITY DEFINER, owner postgres, search_path empty, EXECUTE for anon and authenticated (the /o/ pattern
--     of 20261194, so the Worker can call it with the public key), not PUBLIC, not service_role. Its FIRST statement returns
--     {"status":"forbidden"} (never raises) unless the request carries the Worker key (public.eatery_worker_key_ok(), the key
--     table of 20261194/20261195; no second key table). Without the key nobody can count anything or learn whether a code exists.
--     With the key: an unknown, malformed or demo-firm code gives {"status":"not_found"}; a real code gives {"status":"ok"}
--     and one contact_events row. A firm counts from the moment it has a code, even before it is live (posters can go up
--     first). The row carries no IP, no user agent, no user or device id, no region, no language, no vehicle. The answer never
--     contains a firm id or name.
--   contact_events: unchanged. A client still cannot write qr_scan (ce_cars_live_only, 20261255): only this DEFINER function can,
--     because its owner passes RLS (asserted below: contact_events has no FORCE ROW LEVEL SECURITY).
--   This file touches no Worker route, no web file, makes no image, and never builds or prints a QR URL.
--
-- Public logs: no user totals, ids, codes or firm names are printed. The self-test uses fictional throwaway rows in a
-- sub-transaction that is rolled back (including the throwaway Worker key hash it adds).
--
-- Apply: supabase-migrate with 20261256 and 20261257 in ONE run (dry first, then -f apply=true after Berke's go).
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ─── Pre-state ──────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261256_rental_billing.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261256_rental_billing.sql is not recorded (apply it first / in the same run). Nothing applied.';
  END IF;
  IF to_regprocedure('public.eatery_worker_key_ok()') IS NULL OR to_regclass('private.eatery_worker_key_hashes') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: the Worker key function / table of 20261194 is missing. Nothing applied.';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'private' AND table_name = 'rental_firm_ops' AND column_name = 'qr_code') THEN
    RAISE EXCEPTION 'REFUSING: private.rental_firm_ops.qr_code already exists. Nothing applied.';
  END IF;
  IF to_regprocedure('public.rental_qr_scan(text)') IS NOT NULL OR to_regprocedure('public.admin_rental_issue_qr(uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'REFUSING: a QR function already exists. Nothing applied.';
  END IF;
  IF COALESCE((SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = to_regclass('public.contact_events') AND conname = 'contact_events_action_check'), '') NOT LIKE '%qr_scan%' THEN
    RAISE EXCEPTION 'REFUSING: contact_events_action_check does not admit qr_scan. Nothing applied.';
  END IF;
  -- The scan writes contact_events as the function owner (postgres): the owner must pass RLS on contact_events.
  IF (SELECT c.relforcerowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.contact_events'))
     AND NOT (SELECT r.rolbypassrls OR r.rolsuper FROM pg_roles r WHERE r.rolname = 'postgres') THEN
    RAISE EXCEPTION 'REFUSING: contact_events has FORCE ROW LEVEL SECURITY and postgres lacks BYPASSRLS: the scan would be refused. Nothing applied.';
  END IF;
END $$;

-- ─── 1. The column and its constraints ──────────────────────────────────────
ALTER TABLE private.rental_firm_ops ADD COLUMN qr_code text;
ALTER TABLE private.rental_firm_ops
  ADD CONSTRAINT rental_firm_ops_qr_code_key UNIQUE (qr_code),
  ADD CONSTRAINT rental_firm_ops_qr_code_check CHECK (qr_code IS NULL OR qr_code ~ '^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{10}$');
COMMENT ON COLUMN private.rental_firm_ops.qr_code IS
  'The firm''s poster code: 10 characters from 23456789ABCDEFGHJKLMNPQRSTUVWXYZ, random (private.rental_qr_generate), UNIQUE, write-once (QR_CODE_WRITE_ONCE), never on a demo firm. No client privilege. 20261258.';

-- ─── 2. The write-once guard: add QR_CODE_WRITE_ONCE and DEMO_NO_QR ─────────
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
    IF OLD.qr_code IS NOT NULL AND NEW.qr_code IS DISTINCT FROM OLD.qr_code THEN
      RAISE EXCEPTION 'QR_CODE_WRITE_ONCE' USING ERRCODE = 'P0001';
    END IF;
    NEW.updated_at := now();
  END IF;
  IF NEW.listing_start_date IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.dealers d WHERE d.id = NEW.dealer_id AND d.is_demo) THEN
    RAISE EXCEPTION 'DEMO_NO_LISTING_START' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.qr_code IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.dealers d WHERE d.id = NEW.dealer_id AND d.is_demo) THEN
    RAISE EXCEPTION 'DEMO_NO_QR' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$fn$;
ALTER FUNCTION private.rental_firm_ops_guard() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.rental_firm_ops_guard() FROM PUBLIC, anon, authenticated;

-- ─── 3. The code source ─────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION private.rental_qr_generate()
  RETURNS text
  LANGUAGE plpgsql
  VOLATILE
  SET search_path = ''
AS $fn$
DECLARE
  v_alpha constant text := '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  v_h     text;
  v_code  text := '';
  i       integer;
BEGIN
  v_h := pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', '');
  v_h := pg_catalog.substr(v_h, 1, 12) || pg_catalog.substr(v_h, 15, 8);
  FOR i IN 0 .. 9 LOOP
    v_code := v_code || pg_catalog.substr(v_alpha, (pg_catalog.get_byte(pg_catalog.decode(pg_catalog.substr(v_h, i * 2 + 1, 2), 'hex'), 0) % 32) + 1, 1);
  END LOOP;
  RETURN v_code;
END
$fn$;
ALTER FUNCTION private.rental_qr_generate() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.rental_qr_generate() FROM PUBLIC, anon, authenticated;
COMMENT ON FUNCTION private.rental_qr_generate() IS
  'A random 10-character code from 23456789ABCDEFGHJKLMNPQRSTUVWXYZ (CSPRNG bytes from gen_random_uuid, low 5 bits of each, byte 6 skipped); derived from nothing. No client EXECUTE. 20261258.';

-- ─── 4. Admin: issue (or read) a firm's code ────────────────────────────────
CREATE OR REPLACE FUNCTION public.admin_rental_issue_qr(p_dealer uuid)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
DECLARE
  v_demo boolean;
  v_code text;
  i      integer;
BEGIN
  IF NOT public.is_admin() OR public.is_anonymous_session() THEN
    RAISE EXCEPTION 'NOT_ADMIN' USING ERRCODE = '42501';
  END IF;
  IF p_dealer IS NULL THEN RAISE EXCEPTION 'BAD_INPUT' USING ERRCODE = '22023'; END IF;
  SELECT d.is_demo INTO v_demo FROM public.dealers d WHERE d.id = p_dealer AND d.is_rental_company;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_A_RENTAL_FIRM' USING ERRCODE = 'P0001'; END IF;
  IF v_demo THEN RAISE EXCEPTION 'IS_DEMO' USING ERRCODE = 'P0001'; END IF;
  PERFORM private.rental_ops_ensure(p_dealer);
  SELECT o.qr_code INTO v_code FROM private.rental_firm_ops o WHERE o.dealer_id = p_dealer FOR UPDATE;
  IF v_code IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('qr_code', v_code, 'created', false);
  END IF;
  FOR i IN 1 .. 5 LOOP
    BEGIN
      UPDATE private.rental_firm_ops o SET qr_code = private.rental_qr_generate()
       WHERE o.dealer_id = p_dealer AND o.qr_code IS NULL
      RETURNING o.qr_code INTO v_code;
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      v_code := NULL;
    END;
  END LOOP;
  IF v_code IS NULL THEN RAISE EXCEPTION 'QR_GENERATION_FAILED' USING ERRCODE = 'P0001'; END IF;
  RETURN pg_catalog.jsonb_build_object('qr_code', v_code, 'created', true);
END
$fn$;

-- ─── 5. The scan counter ────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.rental_qr_scan(p_code text)
  RETURNS jsonb
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
DECLARE
  v_c      text;
  v_dealer uuid;
  v_demo   boolean;
BEGIN
  IF NOT public.eatery_worker_key_ok() THEN
    RETURN pg_catalog.jsonb_build_object('status', 'forbidden');
  END IF;
  IF p_code IS NULL OR pg_catalog.length(p_code) > 40 THEN
    RETURN pg_catalog.jsonb_build_object('status', 'not_found');
  END IF;
  v_c := pg_catalog.upper(pg_catalog.regexp_replace(p_code, '[-\s]', '', 'g'));
  IF v_c !~ '^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{10}$' THEN
    RETURN pg_catalog.jsonb_build_object('status', 'not_found');
  END IF;
  SELECT o.dealer_id, d.is_demo INTO v_dealer, v_demo
    FROM private.rental_firm_ops o JOIN public.dealers d ON d.id = o.dealer_id AND d.is_rental_company
   WHERE o.qr_code = v_c;
  IF NOT FOUND OR v_demo THEN
    RETURN pg_catalog.jsonb_build_object('status', 'not_found');
  END IF;
  INSERT INTO public.contact_events (module, entity_id, action) VALUES ('cars', v_dealer, 'qr_scan');
  RETURN pg_catalog.jsonb_build_object('status', 'ok');
END
$fn$;

ALTER FUNCTION public.admin_rental_issue_qr(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.admin_rental_issue_qr(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_rental_issue_qr(uuid) TO authenticated;
ALTER FUNCTION public.rental_qr_scan(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.rental_qr_scan(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rental_qr_scan(text) TO anon, authenticated;
COMMENT ON FUNCTION public.admin_rental_issue_qr(uuid) IS
  'Admin only: the firm''s QR code, created on first call (random, write-once) and returned unchanged afterwards. Returns {qr_code, created}. Refuses a demo firm (IS_DEMO) and a non-rental dealer (NOT_A_RENTAL_FIRM). 20261258.';
COMMENT ON FUNCTION public.rental_qr_scan(text) IS
  'The Worker''s scan counter: {status: forbidden} unless the request carries the Worker key (x-ada-worker-key); {status: not_found} for an unknown, malformed or demo-firm code; {status: ok} plus one contact_events row (module cars, action qr_scan, no IP / user agent / user id) otherwise. A firm counts before it is live. Never raises, never returns a firm id or name. anon + authenticated EXECUTE. 20261258.';

-- ─── Self-test (inside the transaction; a failure rolls the file back) ──────
DO $$
DECLARE
  v_admin  uuid;
  v_j      jsonb;
  v_msg    text;
  v_state  text;
  v_code   text;
  v_code2  text;
  v_n      int;
  v_i      int;
  v_who    int;
  v_q1 uuid; v_q2 uuid; v_q3 uuid; v_q4 uuid; v_q5 uuid; v_nr uuid;
  v_key    constant text := 's2-selftest-key';
  v_alpha  constant text := '^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{10}$';
BEGIN
  SELECT p.id INTO v_admin FROM public.profiles p WHERE p.role = 'admin' ORDER BY p.id LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'need one admin profile to run the positive controls with'; END IF;

  BEGIN
    PERFORM set_config('request.jwt.claims', pg_catalog.json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    INSERT INTO private.eatery_worker_key_hashes (key_sha256, note)
      VALUES (encode(pg_catalog.sha256(pg_catalog.convert_to(v_key, 'UTF8')), 'hex'), 'self-test, rolled back');

    INSERT INTO public.dealers (slug, name, is_rental_company, is_active) VALUES ('s2q-1', 'S2 test 1', true, false) RETURNING id INTO v_q1;
    INSERT INTO public.dealers (slug, name, is_rental_company, is_active, is_demo) VALUES ('s2q-2', 'S2 test 2', true, false, true) RETURNING id INTO v_q2;
    INSERT INTO public.dealers (slug, name, is_rental_company, is_active) VALUES ('s2q-3', 'S2 test 3', true, false) RETURNING id INTO v_q3;
    INSERT INTO public.dealers (slug, name, is_rental_company, is_active) VALUES ('s2q-4', 'S2 test 4', true, false) RETURNING id INTO v_q4;
    INSERT INTO public.dealers (slug, name, is_rental_company, is_active, phone) VALUES ('s2q-5', 'S2 test 5', true, true, '0000000000') RETURNING id INTO v_q5;
    INSERT INTO public.dealers (slug, name, is_rental_company, is_active) VALUES ('s2q-nr', 'S2 test NR', false, false) RETURNING id INTO v_nr;
    INSERT INTO private.rental_firm_ops (dealer_id, approval_state) VALUES (v_q1, 'approved'), (v_q2, 'approved'), (v_q3, 'approved'), (v_q4, 'approved'), (v_q5, 'approved');

    -- (1) the code source: format, and no repeats in a few hundred draws (a derived / constant source would repeat)
    SELECT count(DISTINCT c), count(*) FILTER (WHERE c !~ v_alpha) INTO v_n, v_i FROM (SELECT private.rental_qr_generate() AS c FROM generate_series(1, 300)) x;
    IF v_i <> 0 OR v_n < 299 THEN RAISE EXCEPTION 'rental_qr_generate: % bad-format, % distinct of 300', v_i, v_n; END IF;

    -- (2) issuing: random, 10 chars, the same code every time, refusals, gate
    v_j := public.admin_rental_issue_qr(v_q1);
    v_code := v_j ->> 'qr_code';
    IF v_code !~ v_alpha OR (v_j ->> 'created')::boolean IS DISTINCT FROM true THEN RAISE EXCEPTION 'issue_qr first call is wrong'; END IF;
    IF position(lower(v_code) IN 's2q-1') > 0 OR v_code = upper(replace('s2q-1', '-', '')) THEN RAISE EXCEPTION 'the code looks derived from the slug'; END IF;
    v_j := public.admin_rental_issue_qr(v_q1);
    IF (v_j ->> 'qr_code') IS DISTINCT FROM v_code OR (v_j ->> 'created')::boolean IS DISTINCT FROM false THEN RAISE EXCEPTION 'issue_qr must return the existing code'; END IF;
    v_code2 := (public.admin_rental_issue_qr(v_q3)) ->> 'qr_code';
    IF v_code2 IS NULL OR v_code2 = v_code THEN RAISE EXCEPTION 'two firms got the same code'; END IF;
    v_msg := NULL;
    BEGIN PERFORM public.admin_rental_issue_qr(v_q2); EXCEPTION WHEN OTHERS THEN v_msg := SQLERRM; END;
    IF v_msg IS DISTINCT FROM 'IS_DEMO' THEN RAISE EXCEPTION 'issue_qr on a demo firm gave %', v_msg; END IF;
    v_msg := NULL;
    BEGIN PERFORM public.admin_rental_issue_qr(v_nr); EXCEPTION WHEN OTHERS THEN v_msg := SQLERRM; END;
    IF v_msg IS DISTINCT FROM 'NOT_A_RENTAL_FIRM' THEN RAISE EXCEPTION 'issue_qr on a non-rental dealer gave %', v_msg; END IF;
    FOR v_who IN 1..2 LOOP
      IF v_who = 1 THEN
        PERFORM set_config('request.jwt.claims', pg_catalog.json_build_object('sub', pg_catalog.gen_random_uuid(), 'role', 'authenticated')::text, true);
      ELSE
        PERFORM set_config('request.jwt.claims', pg_catalog.json_build_object('sub', v_admin, 'role', 'authenticated', 'is_anonymous', true)::text, true);
      END IF;
      v_msg := NULL;
      BEGIN PERFORM public.admin_rental_issue_qr(v_q1); EXCEPTION WHEN OTHERS THEN v_msg := SQLERRM; END;
      IF v_msg IS DISTINCT FROM 'NOT_ADMIN' THEN RAISE EXCEPTION 'identity % got past the admin gate on issue_qr (got %)', v_who, v_msg; END IF;
    END LOOP;
    PERFORM set_config('request.jwt.claims', pg_catalog.json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

    -- (3) write-once + unique + format + no demo (positive control: NULL -> code works on a firm that has none)
    v_msg := NULL;
    BEGIN UPDATE private.rental_firm_ops SET qr_code = 'AAAAAAAAAA' WHERE dealer_id = v_q1; EXCEPTION WHEN OTHERS THEN v_msg := SQLERRM; END;
    IF v_msg IS DISTINCT FROM 'QR_CODE_WRITE_ONCE' THEN RAISE EXCEPTION 'a set code was changed (got %)', v_msg; END IF;
    v_msg := NULL;
    BEGIN UPDATE private.rental_firm_ops SET qr_code = NULL WHERE dealer_id = v_q1; EXCEPTION WHEN OTHERS THEN v_msg := SQLERRM; END;
    IF v_msg IS DISTINCT FROM 'QR_CODE_WRITE_ONCE' THEN RAISE EXCEPTION 'a set code was cleared (got %)', v_msg; END IF;
    v_msg := NULL;
    BEGIN UPDATE private.rental_firm_ops SET qr_code = 'abc' WHERE dealer_id = v_q4; EXCEPTION WHEN check_violation THEN v_msg := 'check'; END;
    IF v_msg IS DISTINCT FROM 'check' THEN RAISE EXCEPTION 'a malformed code was accepted'; END IF;
    v_msg := NULL;
    BEGIN UPDATE private.rental_firm_ops SET qr_code = v_code WHERE dealer_id = v_q4; EXCEPTION WHEN unique_violation THEN v_msg := 'unique'; END;
    IF v_msg IS DISTINCT FROM 'unique' THEN RAISE EXCEPTION 'a duplicate code was accepted'; END IF;
    v_msg := NULL;
    BEGIN UPDATE private.rental_firm_ops SET qr_code = 'MMMMMMMMMM' WHERE dealer_id = v_q2; EXCEPTION WHEN OTHERS THEN v_msg := SQLERRM; END;
    IF v_msg IS DISTINCT FROM 'DEMO_NO_QR' THEN RAISE EXCEPTION 'a demo firm was given a code (got %)', v_msg; END IF;
    UPDATE private.rental_firm_ops SET qr_code = 'ZZZZZZZZZZ' WHERE dealer_id = v_q4;
    IF (SELECT qr_code FROM private.rental_firm_ops WHERE dealer_id = v_q4) IS DISTINCT FROM 'ZZZZZZZZZZ' THEN RAISE EXCEPTION 'CONTROL FAILED: setting a code from NULL no longer works'; END IF;

    -- (4) the scan, as the function owner with the Worker key header: counts, normalises, refuses
    PERFORM set_config('request.headers', pg_catalog.json_build_object('x-ada-worker-key', v_key)::text, true);
    v_j := public.rental_qr_scan(v_code);
    IF v_j IS DISTINCT FROM '{"status": "ok"}'::jsonb THEN RAISE EXCEPTION 'scan of a real code did not return exactly {status: ok}'; END IF;
    IF (SELECT count(*) FROM public.contact_events WHERE module = 'cars' AND action = 'qr_scan' AND entity_id = v_q1
          AND vehicle_id IS NULL AND region IS NULL AND lang IS NULL AND item_id IS NULL) <> 1 THEN
      RAISE EXCEPTION 'the scan did not write exactly one bare qr_scan row (a firm that is not live yet counts)';
    END IF;
    v_j := public.rental_qr_scan(lower(substr(v_code, 1, 5) || '-' || substr(v_code, 6)));
    IF v_j IS DISTINCT FROM '{"status": "ok"}'::jsonb OR (SELECT count(*) FROM public.contact_events WHERE action = 'qr_scan' AND entity_id = v_q1) <> 2 THEN
      RAISE EXCEPTION 'a lower-case, dashed code was not counted';
    END IF;
    SELECT count(*) INTO v_n FROM public.contact_events WHERE action = 'qr_scan';
    IF public.rental_qr_scan('ZZZZZZZZZY') IS DISTINCT FROM '{"status": "not_found"}'::jsonb
       OR public.rental_qr_scan('abc') IS DISTINCT FROM '{"status": "not_found"}'::jsonb
       OR public.rental_qr_scan(NULL) IS DISTINCT FROM '{"status": "not_found"}'::jsonb
       OR public.rental_qr_scan(repeat('A', 41)) IS DISTINCT FROM '{"status": "not_found"}'::jsonb
       OR public.rental_qr_scan('') IS DISTINCT FROM '{"status": "not_found"}'::jsonb THEN
      RAISE EXCEPTION 'an unknown or malformed code did not give not_found';
    END IF;
    -- a firm that became a demo after its code was issued is not counted (the code stays, the scan says not_found)
    UPDATE public.dealers SET is_demo = true WHERE id = v_q4;
    IF public.rental_qr_scan('ZZZZZZZZZZ') IS DISTINCT FROM '{"status": "not_found"}'::jsonb THEN RAISE EXCEPTION 'a demo firm was counted'; END IF;
    IF (SELECT count(*) FROM public.contact_events WHERE action = 'qr_scan') <> v_n THEN RAISE EXCEPTION 'a refused scan wrote a row'; END IF;
    -- no key / a wrong key: forbidden, nothing written (positive control: the same call with the key was ok above)
    PERFORM set_config('request.headers', '', true);
    IF public.rental_qr_scan(v_code) IS DISTINCT FROM '{"status": "forbidden"}'::jsonb THEN RAISE EXCEPTION 'a scan without the Worker key was not forbidden'; END IF;
    PERFORM set_config('request.headers', pg_catalog.json_build_object('x-ada-worker-key', 'not-the-key')::text, true);
    IF public.rental_qr_scan(v_code) IS DISTINCT FROM '{"status": "forbidden"}'::jsonb OR public.rental_qr_scan('ZZZZZZZZZY') IS DISTINCT FROM '{"status": "forbidden"}'::jsonb THEN
      RAISE EXCEPTION 'a scan with a wrong Worker key was not forbidden (and must not reveal whether a code exists)';
    END IF;
    IF (SELECT count(*) FROM public.contact_events WHERE action = 'qr_scan') <> v_n THEN RAISE EXCEPTION 'a forbidden scan wrote a row'; END IF;

    -- (5) as the real client roles: the scan is callable by anon and authenticated; a direct qr_scan write is still refused
    PERFORM set_config('request.headers', pg_catalog.json_build_object('x-ada-worker-key', v_key)::text, true);
    SET LOCAL ROLE anon;
    v_j := public.rental_qr_scan(v_code);
    v_msg := NULL; v_state := NULL;
    BEGIN INSERT INTO public.contact_events (module, entity_id, action) VALUES ('cars', v_q5, 'qr_scan'); EXCEPTION WHEN OTHERS THEN v_state := SQLSTATE; END;
    IF v_state IS DISTINCT FROM '42501' THEN RESET ROLE; RAISE EXCEPTION 'anon could write qr_scan directly (sqlstate %)', v_state; END IF;
    v_state := NULL;
    BEGIN INSERT INTO public.contact_events (module, entity_id, action) VALUES ('cars', v_q5, 'page_view'); EXCEPTION WHEN OTHERS THEN v_state := SQLSTATE; END;
    IF v_state IS NOT NULL THEN RESET ROLE; RAISE EXCEPTION 'CONTROL FAILED: anon cannot write a page_view for a live firm (sqlstate %)', v_state; END IF;
    PERFORM set_config('request.headers', '', true);
    v_msg := (public.rental_qr_scan(v_code)) ->> 'status';
    RESET ROLE;
    IF v_j IS DISTINCT FROM '{"status": "ok"}'::jsonb OR v_msg IS DISTINCT FROM 'forbidden' THEN
      RAISE EXCEPTION 'anon: scan with the key must be ok and without it forbidden';
    END IF;
    PERFORM set_config('request.jwt.claims', pg_catalog.json_build_object('sub', pg_catalog.gen_random_uuid(), 'role', 'authenticated')::text, true);
    PERFORM set_config('request.headers', pg_catalog.json_build_object('x-ada-worker-key', v_key)::text, true);
    SET LOCAL ROLE authenticated;
    v_j := public.rental_qr_scan(v_code);
    v_state := NULL;
    BEGIN INSERT INTO public.contact_events (module, entity_id, action) VALUES ('cars', v_q5, 'qr_scan'); EXCEPTION WHEN OTHERS THEN v_state := SQLSTATE; END;
    RESET ROLE;
    IF v_j IS DISTINCT FROM '{"status": "ok"}'::jsonb OR v_state IS DISTINCT FROM '42501' THEN
      RAISE EXCEPTION 'authenticated: scan must be ok and a direct qr_scan write refused (sqlstate %)', v_state;
    END IF;

    RAISE EXCEPTION 'S2_SELFTEST_ROLLBACK';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM IS DISTINCT FROM 'S2_SELFTEST_ROLLBACK' THEN RAISE; END IF;
  END;
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.headers', '', true);

  IF EXISTS (SELECT 1 FROM public.dealers WHERE slug LIKE 's2q-%')
     OR EXISTS (SELECT 1 FROM private.eatery_worker_key_hashes WHERE note = 'self-test, rolled back') THEN
    RAISE EXCEPTION 'the self-test did not roll back';
  END IF;
END $$;

-- ─── Assertions: privileges and shape (catalog reads; nothing printed is user data) ───
DO $$
DECLARE
  v_def text;
BEGIN
  -- every denial above had its positive control; here the grants themselves, derived from the catalog
  IF NOT (SELECT p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig @> ARRAY['search_path=""'] FROM pg_proc p WHERE p.oid = to_regprocedure('public.admin_rental_issue_qr(uuid)'))
     OR has_function_privilege('anon', to_regprocedure('public.admin_rental_issue_qr(uuid)'), 'EXECUTE')
     OR NOT has_function_privilege('authenticated', to_regprocedure('public.admin_rental_issue_qr(uuid)'), 'EXECUTE')
     OR has_function_privilege('service_role', to_regprocedure('public.admin_rental_issue_qr(uuid)'), 'EXECUTE')
     OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = to_regprocedure('public.admin_rental_issue_qr(uuid)') AND a.grantee = 0)
     OR position('BEGIN' || E'\n' || '  IF NOT public.is_admin() OR public.is_anonymous_session() THEN' IN pg_get_functiondef(to_regprocedure('public.admin_rental_issue_qr(uuid)'))) = 0 THEN
    RAISE EXCEPTION 'admin_rental_issue_qr is not admin-gated DEFINER with EXECUTE for authenticated only';
  END IF;
  IF NOT (SELECT p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig @> ARRAY['search_path=""'] FROM pg_proc p WHERE p.oid = to_regprocedure('public.rental_qr_scan(text)'))
     OR NOT has_function_privilege('anon', to_regprocedure('public.rental_qr_scan(text)'), 'EXECUTE')
     OR NOT has_function_privilege('authenticated', to_regprocedure('public.rental_qr_scan(text)'), 'EXECUTE')
     OR has_function_privilege('service_role', to_regprocedure('public.rental_qr_scan(text)'), 'EXECUTE')
     OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = to_regprocedure('public.rental_qr_scan(text)') AND a.grantee = 0) THEN
    RAISE EXCEPTION 'rental_qr_scan EXECUTE is wrong (want anon + authenticated, not PUBLIC, not service_role)';
  END IF;
  v_def := pg_get_functiondef(to_regprocedure('public.rental_qr_scan(text)'));
  IF position('BEGIN' || E'\n' || '  IF NOT public.eatery_worker_key_ok() THEN' || E'\n' || '    RETURN pg_catalog.jsonb_build_object(''status'', ''forbidden'');' IN v_def) = 0
     OR position('''status'', ''ok''' IN v_def) = 0 OR position('''status'', ''not_found''' IN v_def) = 0
     OR position('VALUES (''cars'', v_dealer, ''qr_scan'')' IN v_def) = 0
     OR position('inet_client_addr' IN v_def) > 0 OR position('auth.uid' IN v_def) > 0 OR position('request.headers' IN v_def) > 0 OR position('RAISE' IN v_def) > 0 THEN
    RAISE EXCEPTION 'rental_qr_scan lost a code shape (key check first, status-only answers, one bare row, no identity, never raises)';
  END IF;
  IF has_function_privilege('anon', to_regprocedure('private.rental_qr_generate()'), 'EXECUTE') OR has_function_privilege('authenticated', to_regprocedure('private.rental_qr_generate()'), 'EXECUTE')
     OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = to_regprocedure('private.rental_qr_generate()') AND a.grantee = 0) THEN
    RAISE EXCEPTION 'private.rental_qr_generate is callable by a client role or PUBLIC';
  END IF;
  v_def := pg_get_functiondef(to_regprocedure('private.rental_firm_ops_guard()'));
  IF position('LISTING_START_WRITE_ONCE' IN v_def) = 0 OR position('PARTNER_NO_WRITE_ONCE' IN v_def) = 0 OR position('DEMO_NO_LISTING_START' IN v_def) = 0
     OR position('QR_CODE_WRITE_ONCE' IN v_def) = 0 OR position('DEMO_NO_QR' IN v_def) = 0
     OR position('OLD.qr_code IS NOT NULL AND NEW.qr_code IS DISTINCT FROM OLD.qr_code' IN v_def) = 0
     OR position('OLD.listing_start_date IS NOT NULL AND NEW.listing_start_date IS DISTINCT FROM OLD.listing_start_date' IN v_def) = 0 THEN
    RAISE EXCEPTION 'the write-once guard lost its shape';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = to_regclass('private.rental_firm_ops') AND tgname = 'rental_firm_ops_guard' AND NOT tgisinternal AND tgenabled <> 'D'
                  AND pg_get_triggerdef(oid) LIKE '%BEFORE INSERT OR UPDATE ON private.rental_firm_ops FOR EACH ROW EXECUTE FUNCTION private.rental_firm_ops_guard()%') THEN
    RAISE EXCEPTION 'rental_firm_ops_guard trigger is missing or the wrong shape';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('private.rental_firm_ops') AND conname = 'rental_firm_ops_qr_code_key' AND contype = 'u'
                  AND pg_get_constraintdef(oid) = 'UNIQUE (qr_code)')
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('private.rental_firm_ops') AND conname = 'rental_firm_ops_qr_code_check' AND contype = 'c') THEN
    RAISE EXCEPTION 'the qr_code constraints are missing or the wrong shape';
  END IF;
  -- the table still has no client privilege (table, columns), and contact_events is untouched by this file
  IF has_table_privilege('anon', 'private.rental_firm_ops', 'SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('authenticated', 'private.rental_firm_ops', 'SELECT,INSERT,UPDATE,DELETE')
     OR EXISTS (SELECT 1 FROM pg_attribute a, aclexplode(a.attacl) x WHERE a.attrelid = to_regclass('private.rental_firm_ops') AND a.attacl IS NOT NULL
                 AND x.grantee IN (0, (SELECT oid FROM pg_roles WHERE rolname = 'anon'), (SELECT oid FROM pg_roles WHERE rolname = 'authenticated'))) THEN
    RAISE EXCEPTION 'a client role gained a privilege on private.rental_firm_ops';
  END IF;
  IF (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'private' AND table_name = 'rental_firm_ops') <> 14 THEN
    RAISE EXCEPTION 'private.rental_firm_ops does not have its 14 columns';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'contact_events' AND policyname = 'ce_cars_live_only'
                  AND with_check NOT LIKE '%qr_scan%')
     OR (SELECT count(*) FROM pg_policies WHERE schemaname = 'private' AND tablename = 'rental_firm_ops') <> 0 THEN
    RAISE EXCEPTION 'the contact_events / rental_firm_ops policy posture changed';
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
VALUES ('20261258_rental_qr.sql', 'a0b7288ba36db1246492b758f97f2d7f1923b19ec0fdf34c3e0a2ec292515b40')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

NOTIFY pgrst, 'reload schema';

-- ─── Verification after applying (read-only, run alone) ─────────────────────
--   verify_schema QUERY 1: the 20261258_rental_qr rows read OK.
--
-- ─── Rollback (before any code is printed on a poster; afterwards the posters stop counting) ───
--   Restore private.rental_firm_ops_guard from 20261256 (CREATE OR REPLACE with that file's body).
--   DROP FUNCTION public.rental_qr_scan(text), public.admin_rental_issue_qr(uuid), private.rental_qr_generate();
--   ALTER TABLE private.rental_firm_ops DROP CONSTRAINT rental_firm_ops_qr_code_check, DROP CONSTRAINT rental_firm_ops_qr_code_key, DROP COLUMN qr_code;
--   then restore the verify_schema rows and delete the schema_migrations_applied row.
