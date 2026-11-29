-- APPLY LAST, IN ITS OWN supabase-migrate RUN, AFTER the production OTA that understands 'eatery_closed'.
-- ═══════════════════════════════════════════════════════════════════════════
-- 20261249 — Yeme-İçme working hours, part 2 (the gate): create_eatery_order refuses a closed restaurant with 'eatery_closed'
-- ═══════════════════════════════════════════════════════════════════════════
--
-- WHY LAST AND ALONE: this is the one file that BLOCKS something. An app build that does not know the message 'eatery_closed'
-- would show a generic error to a customer who tries to order. So: 20261247 + 20261248 first (additive), then the production
-- OTA that maps 'eatery_closed' to a friendly message and shows the hours, THEN this file, in its own run.
--
-- WHAT: CREATE OR REPLACE public.create_eatery_order(uuid, jsonb, text, text) = the 20261198 body byte for byte, except
--   (1) the partner SELECT also reads p.opening_hours, p.closed_on, and
--   (2) one new check right after the 'order_not_supported' check:
--         IF public.eatery_open_at(v_partner.opening_hours, v_partner.closed_on, now()) IS NOT DISTINCT FROM false THEN
--           RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'eatery_closed';
--   NULL hours = "no claim" = the order goes through. No bypass: not for is_test, the ADA Preview key, an order tester or
--   a previewer (the hidden 24/7 test kitchen from 20261248 is how they order at any hour).
-- Signature, owner, EXECUTE grantees (authenticated only), the other refusals and their order are unchanged (asserted).
--
-- WHO CAN DO WHAT: unchanged. create_eatery_order is SECURITY DEFINER, owner postgres, EXECUTE for authenticated only (guests
-- included, as before); it still only inserts the caller's own order. The new check only ever REFUSES an order; it reads the
-- partner's public opening_hours / closed_on and writes nothing. Policies and grants on all eatery tables: untouched.
--
-- Re-runnable. Rollback: re-apply the CREATE OR REPLACE body of 20261198 (section (c)).
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  v_c   oid := to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)');
  v_def text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261247_eatery_hours.sql')
     OR to_regprocedure('public.eatery_open_at(jsonb,date,timestamptz)') IS NULL
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'eatery_partners' AND column_name = 'closed_on') THEN
    RAISE EXCEPTION 'pre-state: 20261247 (eatery_open_at, closed_on) is not applied. Apply it first. Nothing applied.';
  END IF;
  IF v_c IS NULL THEN
    RAISE EXCEPTION 'pre-state: create_eatery_order(uuid,jsonb,text,text) missing. Nothing applied.';
  END IF;
  v_def := pg_get_functiondef(v_c);
  IF position('MESSAGE = ''order_not_supported''' IN v_def) = 0
     OR (position('p.adult_only, p.order_method INTO v_partner' IN v_def) = 0 AND position('MESSAGE = ''eatery_closed''' IN v_def) = 0) THEN
    RAISE EXCEPTION 'pre-state: create_eatery_order is neither the 20261198 body nor this file''s. Nothing applied.';
  END IF;
  -- remember the body as it is now, to prove below that only the two intended edits differ
  PERFORM set_config('ada.m1249_pre', v_def, true);
END $$;

CREATE OR REPLACE FUNCTION public.create_eatery_order(p_partner uuid, p_items jsonb, p_client_id text DEFAULT NULL, p_mode text DEFAULT NULL)
  RETURNS jsonb
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $fn$
DECLARE
  c_alpha constant text := '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  v_uid     uuid := auth.uid();
  v_partner record;
  v_found   int;
  v_lines   jsonb;
  v_total   numeric;
  v_ncur    int;
  v_cur     text;
  v_user_n  int;
  v_part_n  int;
  v_guest   boolean := public.is_anonymous_session();
  v_dob     date;
  v_gate    text;
  v_code    text;
  v_b       bytea;
  v_bits    bigint;
  v_i       int;
  v_try     int := 0;
  v_expires timestamptz;
  v_done    boolean := false;
  v_test    boolean;
  v_bad     int;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'not_authenticated';
  END IF;

  -- 20261132: a TEST order is decided by the server, never by a parameter: the ADA Preview app (its key header) or a
  -- listed order tester. Test orders are deleted after 24 h and never count toward the partner cap.
  v_test := public.is_previewer() OR public.is_order_tester(v_uid);

  SELECT p.id, p.is_active, p.order_requires_account, p.adult_only, p.order_method, p.opening_hours, p.closed_on INTO v_partner
    FROM public.eatery_partners p WHERE p.id = p_partner;
  IF NOT FOUND OR NOT (v_partner.is_active OR public.is_previewer()) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'partner_unavailable';
  END IF;

  -- 20261144: a phone-only restaurant has no basket. Unconditional: the ADA Preview key does not bypass it, so a
  -- phone partner can never gain an order row, even while it is being previewed.
  IF v_partner.order_method IS DISTINCT FROM 'whatsapp' THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'order_not_supported';
  END IF;

  -- 20261249: closed right now (Europe/Nicosia clock, one-off closure day included) = no order. Unconditional, like the
  -- order_not_supported check above: no bypass for the ADA Preview key, a previewer or an order tester. NULL hours = no claim.
  IF public.eatery_open_at(v_partner.opening_hours, v_partner.closed_on, now()) IS NOT DISTINCT FROM false THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'eatery_closed';
  END IF;

  IF v_partner.adult_only THEN
    IF v_guest THEN
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'adult_only', DETAIL = 'guest';
    END IF;
    SELECT pr.date_of_birth INTO v_dob FROM public.profiles pr WHERE pr.id = v_uid;
    v_gate := public.eatery_order_age_gate(v_dob, (now() AT TIME ZONE 'Europe/Nicosia')::date);
    IF v_gate IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'adult_only', DETAIL = v_gate;
    END IF;
  END IF;

  IF v_partner.order_requires_account AND public.is_anonymous_session() THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'order_requires_account';
  END IF;

  IF p_client_id IS NOT NULL AND p_client_id !~ '^[A-Za-z0-9_-]{8,64}$' THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'invalid_client_id';
  END IF;

  -- 20261193: the fulfilment the customer chose; NULL = an order from an older app. Checked before anything is written or counted.
  IF p_mode IS NOT NULL AND p_mode NOT IN ('pickup','delivery') THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'invalid_mode';
  END IF;

  -- Shape of p_items: 1..30 objects {item_id: integer, qty: integer 1..99}, optionally with "opts": 1..20 objects
  -- {id: integer, qty: integer 1..10} and no repeated option id. CASE guards every cast.
  IF p_items IS NULL OR jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR jsonb_array_length(p_items) NOT BETWEEN 1 AND 30 THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'invalid_items';
  END IF;
  IF EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_items) e
        WHERE jsonb_typeof(e) IS DISTINCT FROM 'object'
           OR jsonb_typeof(e -> 'item_id') IS DISTINCT FROM 'number'
           OR jsonb_typeof(e -> 'qty') IS DISTINCT FROM 'number'
           OR (e ->> 'item_id') !~ '^[0-9]{1,15}$'
           OR CASE WHEN (e ->> 'qty') ~ '^[0-9]{1,2}$' THEN (e ->> 'qty')::int NOT BETWEEN 1 AND 99 ELSE true END)
  THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'invalid_items';
  END IF;
  IF EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_items) e
        WHERE e ? 'opts'
          AND CASE WHEN jsonb_typeof(e -> 'opts') IS DISTINCT FROM 'array' THEN true
                   WHEN jsonb_array_length(e -> 'opts') NOT BETWEEN 1 AND 20 THEN true
                   WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(e -> 'opts') o
                                 WHERE jsonb_typeof(o) IS DISTINCT FROM 'object'
                                    OR jsonb_typeof(o -> 'id') IS DISTINCT FROM 'number'
                                    OR jsonb_typeof(o -> 'qty') IS DISTINCT FROM 'number'
                                    OR (o ->> 'id') !~ '^[0-9]{1,15}$'
                                    OR CASE WHEN (o ->> 'qty') ~ '^[0-9]{1,2}$' THEN (o ->> 'qty')::int NOT BETWEEN 1 AND 10 ELSE true END)
                        THEN true
                   ELSE (SELECT count(DISTINCT (o ->> 'id')::bigint) FROM jsonb_array_elements(e -> 'opts') o) IS DISTINCT FROM jsonb_array_length(e -> 'opts')
              END)
  THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'invalid_items';
  END IF;
  -- Lines are distinct by (item_id, sorted option id x qty); without opts that is "no repeated item_id".
  IF (SELECT count(DISTINCT (e ->> 'item_id')::bigint::text || ':' ||
                COALESCE((SELECT string_agg((o ->> 'id')::bigint::text || 'x' || (o ->> 'qty')::int::text, ',' ORDER BY (o ->> 'id')::bigint)
                            FROM jsonb_array_elements(CASE WHEN e ? 'opts' THEN e -> 'opts' ELSE '[]'::jsonb END) o), ''))
        FROM jsonb_array_elements(p_items) e) IS DISTINCT FROM jsonb_array_length(p_items) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'invalid_items';
  END IF;

  -- Lines come from the DATABASE: name, price and currency of this partner's available, priced items, and the
  -- price of each chosen extra. Any price the client sent is never read.
  SELECT count(*),
         jsonb_agg(z.line ORDER BY z.ord),
         sum(z.qty * z.unit),
         count(DISTINCT z.currency),
         min(z.currency)
    INTO v_found, v_lines, v_total, v_ncur, v_cur
    FROM (SELECT x.ord, x.qty, m.currency, m.price + ox.extra AS unit,
                 CASE WHEN x.opts IS NULL
                      THEN jsonb_build_object('item_id', m.id, 'name', m.name, 'qty', x.qty, 'unit_price', m.price)
                      ELSE jsonb_build_object('item_id', m.id, 'name', m.name, 'qty', x.qty, 'unit_price', m.price + ox.extra,
                                              'base_price', m.price, 'options', ox.opts, 'detail', ox.detail)
                 END AS line
            FROM (SELECT (e ->> 'item_id')::bigint AS item_id, (e ->> 'qty')::int AS qty, e -> 'opts' AS opts, t.ord
                    FROM jsonb_array_elements(p_items) WITH ORDINALITY AS t(e, ord)) x
            JOIN public.eatery_menu_items m
              ON m.id = x.item_id AND m.partner_id = p_partner AND m.is_available AND m.price IS NOT NULL
           CROSS JOIN LATERAL (
                 SELECT COALESCE(sum(CASE WHEN io.kind = 'extra' THEN io.price * r.qty END), 0) AS extra,
                        jsonb_agg(jsonb_build_object('option_id', io.id, 'kind', io.kind, 'name', io.message_tr, 'qty', r.qty, 'price', io.price)
                                  ORDER BY (io.kind = 'extra'), io.sort_order, io.id) AS opts,
                        string_agg(CASE WHEN io.kind = 'remove' THEN io.message_tr
                                        WHEN r.qty = 1 THEN '+ekstra ' || io.message_tr
                                        ELSE '+' || r.qty::text || ' ekstra ' || io.message_tr END,
                                   ', ' ORDER BY (io.kind = 'extra'), io.sort_order, io.id) AS detail
                   FROM (SELECT (o ->> 'id')::bigint AS id, (o ->> 'qty')::int AS qty FROM jsonb_array_elements(x.opts) o) r
                   JOIN public.eatery_item_options io
                     ON io.id = r.id AND io.item_id = m.id AND io.is_available AND (io.kind = 'remove' OR io.price IS NOT NULL)) ox) z;
  IF v_found IS DISTINCT FROM jsonb_array_length(p_items) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'item_unavailable';
  END IF;
  -- Every requested option must exist, belong to ITS line's dish, be available, and (extras) be priced.
  SELECT count(*) INTO v_bad
    FROM (SELECT (e ->> 'item_id')::bigint AS item_id, (o ->> 'id')::bigint AS id
            FROM jsonb_array_elements(p_items) e CROSS JOIN LATERAL jsonb_array_elements(e -> 'opts') o) r
    LEFT JOIN public.eatery_item_options io
      ON io.id = r.id AND io.item_id = r.item_id AND io.is_available AND (io.kind = 'remove' OR io.price IS NOT NULL)
   WHERE io.id IS NULL;
  IF v_bad > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'option_unavailable';
  END IF;
  -- A removal is chosen once; an extra at most max_qty times.
  SELECT count(*) INTO v_bad
    FROM (SELECT (o ->> 'id')::bigint AS id, (o ->> 'qty')::int AS qty
            FROM jsonb_array_elements(p_items) e CROSS JOIN LATERAL jsonb_array_elements(e -> 'opts') o) r
    JOIN public.eatery_item_options io ON io.id = r.id
   WHERE r.qty > io.max_qty OR (io.kind = 'remove' AND r.qty <> 1);
  IF v_bad > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'invalid_items';
  END IF;
  IF v_ncur IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'mixed_currency';
  END IF;
  v_total := round(v_total, 2);
  IF v_total > 99999999.99 THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'invalid_items';
  END IF;

  -- Rate limits. Two transaction-scoped advisory locks (always user first, then partner) serialise concurrent
  -- creates of the same user / same partner, so the count below cannot be raced past the cap.
  PERFORM pg_advisory_xact_lock(hashtext('eatery_orders:user:' || v_uid::text));
  PERFORM pg_advisory_xact_lock(hashtext('eatery_orders:partner:' || p_partner::text));
  SELECT count(*) INTO v_user_n FROM public.eatery_orders WHERE created_by = v_uid AND created_at > now() - interval '1 hour';
  IF v_user_n >= 5 THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'rate_limited', DETAIL = 'user';
  END IF;
  SELECT count(*) INTO v_part_n FROM public.eatery_orders WHERE partner_id = p_partner AND created_as_guest AND NOT is_test AND created_at > now() - interval '1 hour';
  IF v_guest AND v_part_n >= 60 THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'rate_limited', DETAIL = 'partner';
  END IF;

  -- Code: 8 x 5 bits from bytes 0-3 and 10 of gen_random_uuid(); retry on a collision.
  WHILE NOT v_done AND v_try < 5 LOOP
    v_try := v_try + 1;
    v_b := decode(replace(gen_random_uuid()::text, '-', ''), 'hex');
    v_bits := ((((get_byte(v_b, 0)::bigint * 256 + get_byte(v_b, 1)) * 256 + get_byte(v_b, 2)) * 256 + get_byte(v_b, 3)) * 256 + get_byte(v_b, 10));
    v_code := '';
    FOR v_i IN 0..7 LOOP
      v_code := v_code || substr(c_alpha, ((v_bits >> (5 * (7 - v_i))) & 31)::int + 1, 1);
    END LOOP;
    BEGIN
      INSERT INTO public.eatery_orders (code, partner_id, lines, total, currency, created_by, client_id, created_as_guest, is_test, fulfilment)
      VALUES (v_code, p_partner, v_lines, v_total, v_cur, v_uid, p_client_id, v_guest, v_test, p_mode)
      RETURNING expires_at INTO v_expires;
      v_done := true;
    EXCEPTION WHEN unique_violation THEN
      v_done := false;
    END;
  END LOOP;
  IF NOT v_done THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'code_generation_failed';
  END IF;

  RETURN jsonb_build_object('code', v_code, 'lines', v_lines, 'total', v_total, 'currency', v_cur, 'expires_at', v_expires);
END;
$fn$;
ALTER FUNCTION public.create_eatery_order(uuid, jsonb, text, text) OWNER TO postgres;
REVOKE EXECUTE ON FUNCTION public.create_eatery_order(uuid, jsonb, text, text) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.create_eatery_order(uuid, jsonb, text, text) TO authenticated;

-- ─── Post-state ─────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_c    oid := to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)');
  v_def  text;
  v_pre  text := current_setting('ada.m1249_pre', true);
  v_undo text;
  v_g    text;
  c_sel_old constant text := 'p.adult_only, p.order_method INTO v_partner';
  c_sel_new constant text := 'p.adult_only, p.order_method, p.opening_hours, p.closed_on INTO v_partner';
  i_ns int; i_cl int; i_ad int;
BEGIN
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'create_eatery_order') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'post-state: create_eatery_order must have exactly one overload. Rolled back.';
  END IF;
  IF (SELECT count(*) FROM pg_proc p WHERE p.oid = v_c AND p.prosecdef AND p.provolatile = 'v'
        AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig @> ARRAY['search_path=public, pg_temp']) IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'post-state: create_eatery_order must be DEFINER VOLATILE, owner postgres, search_path public, pg_temp. Rolled back.';
  END IF;
  SELECT COALESCE((SELECT string_agg(DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE r2.rolname END, ',')
                     FROM pg_proc p, LATERAL aclexplode(p.proacl) a LEFT JOIN pg_roles r2 ON r2.oid = a.grantee
                    WHERE p.oid = v_c AND a.privilege_type = 'EXECUTE' AND a.grantee <> p.proowner
                      AND r2.rolname IS DISTINCT FROM 'service_role'), '') INTO v_g;
  IF v_g IS DISTINCT FROM 'authenticated' OR has_function_privilege('anon', v_c, 'EXECUTE') OR NOT has_function_privilege('authenticated', v_c, 'EXECUTE') THEN
    RAISE EXCEPTION 'post-state: create_eatery_order EXECUTE list is [%] (want authenticated only). Rolled back.', v_g;
  END IF;

  v_def := pg_get_functiondef(v_c);
  i_ns := position('MESSAGE = ''order_not_supported''' IN v_def);
  i_cl := position('MESSAGE = ''eatery_closed''' IN v_def);
  i_ad := position('IF v_partner.adult_only THEN' IN v_def);
  IF i_ns = 0 OR i_cl = 0 OR i_ad = 0 OR NOT (i_ns < i_cl AND i_cl < i_ad)
     OR position('IF public.eatery_open_at(v_partner.opening_hours, v_partner.closed_on, now()) IS NOT DISTINCT FROM false THEN' IN v_def) = 0
     OR position(c_sel_new IN v_def) = 0 OR position(c_sel_old IN v_def) <> 0
     OR (length(v_def) - length(replace(v_def, 'MESSAGE = ''eatery_closed''', ''))) / length('MESSAGE = ''eatery_closed''') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'create_eatery_order body: the eatery_closed check must come once, after order_not_supported and before the adult_only block, and the partner SELECT must read opening_hours + closed_on. Rolled back.';
  END IF;
  -- the 20261198 shapes are all still there
  IF position('v_gate := public.eatery_order_age_gate(v_dob, (now() AT TIME ZONE ''Europe/Nicosia'')::date);' IN v_def) = 0
     OR v_def LIKE '%Europe/Istanbul%'
     OR position('MESSAGE = ''invalid_mode''' IN v_def) = 0
     OR position('MESSAGE = ''partner_unavailable''' IN v_def) = 0
     OR position('v_test := public.is_previewer() OR public.is_order_tester(v_uid);' IN v_def) = 0
     OR position('client_id, created_as_guest, is_test, fulfilment)' IN v_def) = 0 THEN
    RAISE EXCEPTION 'create_eatery_order body: a 20261198 shape was lost. Rolled back.';
  END IF;
  -- nothing else changed: undo the two edits and compare with the body as it was before this file (when that was the 1198 body)
  IF position(c_sel_old IN v_pre) <> 0 THEN
    v_undo := replace(v_def, c_sel_new, c_sel_old);
    v_undo := regexp_replace(v_undo, E'\n  -- 20261249: closed right now.*?MESSAGE = ''eatery_closed'';\n  END IF;\n', '');
    IF v_undo IS DISTINCT FROM v_pre THEN
      RAISE EXCEPTION 'create_eatery_order: the new body differs from the old one by more than the two intended edits. Rolled back.';
    END IF;
  END IF;

  RAISE NOTICE 'create_eatery_order now refuses a closed restaurant (eatery_closed) after order_not_supported; authenticated-only EXECUTE; rest of the body unchanged';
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
VALUES ('20261249_eatery_order_hours_gate.sql', 'a6171b329cbcc3dd4dd0b2b0c7b1257c27b63547b20f2ddc14dc4cdbd6e7c244')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;
RESET ROLE;

-- ─── Rollback ──
--   Re-apply section (c) of 20261198_eatery_order_status_slice3.sql (the CREATE OR REPLACE of create_eatery_order).
