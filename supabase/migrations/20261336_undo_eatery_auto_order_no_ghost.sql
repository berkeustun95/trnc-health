-- ═══════════════════════════════════════════════════════════════════════════
-- 20261336 — UNDO of 20261335 (an unconfirmed_open answer creates no order)
-- ═══════════════════════════════════════════════════════════════════════════
-- ledger:undo-of 20261335_eatery_auto_order_no_ghost.sql
--
-- ⚠ HELD: NEVER APPLIED, NOT PART OF A RELEASE. Written and kept so that taking 20261335 back out is ONE approval. Apply it only on Berke's explicit go.
--
-- WHAT IT DOES: puts place_eatery_order back to its 20261321 body and comment, byte for byte, and deletes the ledger row of 20261335 in the same transaction
--   (so it can be applied again). No table, column, row or grant is touched.
-- WHAT COMES BACK: a second order while the first is unconfirmed again creates a plain order that the app does not send.
-- WHO CAN DO WHAT AFTER IT: exactly as before 20261335 (EXECUTE for authenticated only).
-- IT REFUSES (nothing applied) unless 20261335 is in the ledger and the function is still its body (a later change is never overwritten).
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $pre$
DECLARE
  c_block constant text := $blk$  -- 20261335: the one exception to "the order is made either way". The app never sends a plain order it did not ask for, so nothing is written.
  IF v_result = 'unconfirmed_open' THEN
    RETURN jsonb_build_object('code', NULL, 'lines', NULL, 'total', NULL, 'currency', NULL, 'expires_at', NULL,
                              'auto', false, 'reason', 'unconfirmed_open', 'send_state', NULL, 'replay', false);
  END IF;

$blk$;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261335_eatery_auto_order_no_ghost.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261335_eatery_auto_order_no_ghost.sql is not recorded in the ledger, there is nothing to undo. Nothing applied.';
  END IF;
  IF (SELECT position(c_block IN p.prosrc) > 0 AND md5(replace(p.prosrc, c_block, '')) = '07ceca008eb1b5f5a655789cdae2ac72'
        FROM pg_proc p WHERE p.oid = to_regprocedure('public.place_eatery_order(uuid,jsonb,text,uuid,jsonb,jsonb)')) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'REFUSING: place_eatery_order is not the 20261335 body (changed or removed since?). Nothing applied.';
  END IF;
  PERFORM set_config('ada.m1336_create_md5', md5(pg_get_functiondef(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'))), true);
  PERFORM set_config('ada.m1336_acl', (SELECT p.proowner::regrole::text || ' ' || COALESCE(p.proacl::text, 'default') FROM pg_proc p WHERE p.oid = to_regprocedure('public.place_eatery_order(uuid,jsonb,text,uuid,jsonb,jsonb)')), true);
END $pre$;

-- place_eatery_order: the 20261321 body, byte for byte
CREATE OR REPLACE FUNCTION public.place_eatery_order(p_partner uuid, p_items jsonb, p_mode text, p_request_id uuid, p_expected jsonb, p_contact jsonb DEFAULT NULL)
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
  v_prev    record;
  v_oid     uuid;
  v_result  text;
  v_contact jsonb;
  v_send_id bigint;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'not_authenticated';
  END IF;
  IF p_request_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'invalid_request_id';
  END IF;

  -- One caller at a time (the same key create_eatery_order uses for its cap), so a repeated request id cannot race itself.
  PERFORM pg_advisory_xact_lock(hashtext('eatery_orders:user:' || v_uid::text));

  -- Same caller + same request id = the first answer again, whatever has changed since (hours, cap, prices).
  SELECT o.code, o.lines, o.total, o.currency, o.expires_at, o.auto_result, s.state AS send_state INTO v_prev
    FROM public.eatery_orders o LEFT JOIN public.eatery_order_sends s ON s.order_id = o.id
   WHERE o.created_by = v_uid AND o.request_id = p_request_id;
  IF FOUND THEN
    RETURN jsonb_build_object('code', v_prev.code, 'lines', v_prev.lines, 'total', v_prev.total, 'currency', v_prev.currency, 'expires_at', v_prev.expires_at,
                              'auto', v_prev.auto_result = 'auto', 'reason', CASE WHEN v_prev.auto_result = 'auto' THEN NULL ELSE v_prev.auto_result END,
                              'send_state', v_prev.send_state, 'replay', true);
  END IF;

  v_test := public.is_previewer() OR public.is_order_tester(v_uid);

  SELECT p.id, p.is_active, p.order_requires_account, p.adult_only, p.order_method, p.opening_hours, p.closed_on, p.auto_order_enabled INTO v_partner
    FROM public.eatery_partners p WHERE p.id = p_partner;
  IF NOT FOUND OR NOT (v_partner.is_active OR public.is_previewer()) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'partner_unavailable';
  END IF;

  IF v_partner.order_method IS DISTINCT FROM 'whatsapp' THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'order_not_supported';
  END IF;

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

  IF p_mode IS NOT NULL AND p_mode NOT IN ('pickup','delivery') THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'invalid_mode';
  END IF;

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
  IF (SELECT count(DISTINCT (e ->> 'item_id')::bigint::text || ':' ||
                COALESCE((SELECT string_agg((o ->> 'id')::bigint::text || 'x' || (o ->> 'qty')::int::text, ',' ORDER BY (o ->> 'id')::bigint)
                            FROM jsonb_array_elements(CASE WHEN e ? 'opts' THEN e -> 'opts' ELSE '[]'::jsonb END) o), ''))
        FROM jsonb_array_elements(p_items) e) IS DISTINCT FROM jsonb_array_length(p_items) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'invalid_items';
  END IF;

  -- The basket the person SAW: {total, lines:[{item_id, qty, unit_price}], currency?}. Shape first, so no cast can raise.
  IF p_expected IS NULL OR jsonb_typeof(p_expected) IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_expected -> 'total') IS DISTINCT FROM 'number' OR (p_expected ->> 'total') !~ '^[0-9]{1,8}(\.[0-9]{1,2})?$'
     OR jsonb_typeof(p_expected -> 'lines') IS DISTINCT FROM 'array' OR jsonb_array_length(p_expected -> 'lines') NOT BETWEEN 1 AND 30
     OR (p_expected ? 'currency' AND jsonb_typeof(p_expected -> 'currency') IS DISTINCT FROM 'string') THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'invalid_expected';
  END IF;
  IF EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_expected -> 'lines') e
        WHERE jsonb_typeof(e) IS DISTINCT FROM 'object'
           OR jsonb_typeof(e -> 'item_id') IS DISTINCT FROM 'number' OR (e ->> 'item_id') !~ '^[0-9]{1,15}$'
           OR jsonb_typeof(e -> 'qty') IS DISTINCT FROM 'number' OR (e ->> 'qty') !~ '^[0-9]{1,2}$'
           OR jsonb_typeof(e -> 'unit_price') IS DISTINCT FROM 'number' OR (e ->> 'unit_price') !~ '^[0-9]{1,8}(\.[0-9]{1,2})?$')
  THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'invalid_expected';
  END IF;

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
  SELECT count(*) INTO v_bad
    FROM (SELECT (e ->> 'item_id')::bigint AS item_id, (o ->> 'id')::bigint AS id
            FROM jsonb_array_elements(p_items) e CROSS JOIN LATERAL jsonb_array_elements(e -> 'opts') o) r
    LEFT JOIN public.eatery_item_options io
      ON io.id = r.id AND io.item_id = r.item_id AND io.is_available AND (io.kind = 'remove' OR io.price IS NOT NULL)
   WHERE io.id IS NULL;
  IF v_bad > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'option_unavailable';
  END IF;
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

  -- Price check, BEFORE any insert and before the cap is counted: the basket the person saw must be the basket the database prices.
  IF round((p_expected ->> 'total')::numeric, 2) IS DISTINCT FROM v_total
     OR (p_expected ? 'currency' AND (p_expected ->> 'currency') IS DISTINCT FROM v_cur)
     OR jsonb_array_length(p_expected -> 'lines') IS DISTINCT FROM jsonb_array_length(v_lines)
     OR EXISTS (
          SELECT 1
            FROM jsonb_array_elements(v_lines) WITH ORDINALITY a(l, i)
            JOIN jsonb_array_elements(p_expected -> 'lines') WITH ORDINALITY b(l, i) USING (i)
           WHERE (a.l ->> 'item_id')::bigint IS DISTINCT FROM (b.l ->> 'item_id')::bigint
              OR (a.l ->> 'qty')::int IS DISTINCT FROM (b.l ->> 'qty')::int
              OR (a.l ->> 'unit_price')::numeric IS DISTINCT FROM (b.l ->> 'unit_price')::numeric) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'prices_changed';
  END IF;

  -- Rate limits: the SAME 5-per-hour cap as create_eatery_order, under the same two locks (user first, then partner).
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

  -- The automatic decision. The first failing condition names the reason; the order is made either way.
  IF v_guest THEN
    v_result := 'guest';
  ELSIF p_contact IS NULL THEN
    v_result := 'no_contact';
  ELSIF NOT COALESCE(v_partner.auto_order_enabled, false) THEN
    v_result := 'partner_off';
  ELSIF NOT EXISTS (SELECT 1 FROM public.eatery_order_recipients r WHERE r.partner_id = p_partner) THEN
    v_result := 'no_recipient';
  ELSIF NOT EXISTS (SELECT 1 FROM public.data_jobs d WHERE d.key = 'eatery-order-send' AND NOT d.paused) THEN
    v_result := 'global_off';
  ELSIF p_mode IS NULL THEN
    v_result := 'mode_required';
  ELSE
    v_contact := public.eatery_order_contact_check(p_mode, p_contact);
    IF v_contact IS NULL THEN
      v_result := 'contact_invalid';
    ELSIF (SELECT count(*) FROM public.eatery_orders o WHERE o.created_by = v_uid AND o.auto_result = 'auto' AND o.created_at > now() - interval '1 hour') >= 3 THEN
      v_result := 'auto_limit';
    ELSIF EXISTS (SELECT 1 FROM public.eatery_orders o JOIN public.eatery_order_sends s ON s.order_id = o.id
                   WHERE o.created_by = v_uid AND o.status = 'sent' AND o.created_at > now() - interval '30 minutes'
                     AND s.confirmed_at IS NULL AND s.state IN ('sending','accepted','unknown','sent','delivered','read')) THEN
      v_result := 'unconfirmed_open';
    ELSE
      v_result := 'auto';
    END IF;
  END IF;

  WHILE NOT v_done AND v_try < 5 LOOP
    v_try := v_try + 1;
    v_b := decode(replace(gen_random_uuid()::text, '-', ''), 'hex');
    v_bits := ((((get_byte(v_b, 0)::bigint * 256 + get_byte(v_b, 1)) * 256 + get_byte(v_b, 2)) * 256 + get_byte(v_b, 3)) * 256 + get_byte(v_b, 10));
    v_code := '';
    FOR v_i IN 0..7 LOOP
      v_code := v_code || substr(c_alpha, ((v_bits >> (5 * (7 - v_i))) & 31)::int + 1, 1);
    END LOOP;
    BEGIN
      INSERT INTO public.eatery_orders (code, partner_id, lines, total, currency, created_by, client_id, created_as_guest, is_test, fulfilment, request_id, auto_result)
      VALUES (v_code, p_partner, v_lines, v_total, v_cur, v_uid, NULL, v_guest, v_test, p_mode, p_request_id, v_result)
      RETURNING id, expires_at INTO v_oid, v_expires;
      v_done := true;
    EXCEPTION WHEN unique_violation THEN
      v_done := false;
    END;
  END LOOP;
  IF NOT v_done THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'code_generation_failed';
  END IF;

  IF v_result = 'auto' THEN
    INSERT INTO public.eatery_order_contacts (order_id, phone, note, delivery)
    VALUES (v_oid, v_contact ->> 'phone', v_contact ->> 'note', CASE WHEN jsonb_typeof(v_contact -> 'delivery') = 'object' THEN v_contact -> 'delivery' END);
    INSERT INTO public.eatery_order_sends (order_id) VALUES (v_oid) RETURNING id INTO v_send_id;
  END IF;

  RETURN jsonb_build_object('code', v_code, 'lines', v_lines, 'total', v_total, 'currency', v_cur, 'expires_at', v_expires,
                            'auto', v_result = 'auto', 'reason', CASE WHEN v_result = 'auto' THEN NULL ELSE v_result END,
                            'send_state', CASE WHEN v_result = 'auto' THEN 'sending' END, 'replay', false);
END;
$fn$;

COMMENT ON FUNCTION public.place_eatery_order(uuid, jsonb, text, uuid, jsonb, jsonb) IS
  'The order RPC of the automatic WhatsApp path. Same checks and order as create_eatery_order (20261249) plus: a required request id (same caller + same id = the first answer, replay true), p_expected = the basket the person saw {total, lines[item_id, qty, unit_price], currency?} checked BEFORE any insert (prices_changed), the same 5-per-hour cap. Always creates the plain order; ALSO writes a private contact row and a send row only when the caller is not a guest, the restaurant switch is on with a recipient row, the Data jobs switch eatery-order-send is on, p_mode and p_contact are valid, fewer than 3 automatic orders in the last hour and no unconfirmed one still open. Otherwise answers auto false + reason. Authenticated only (guests included, as for create_eatery_order). 20261321.';

DELETE FROM public.schema_migrations_applied WHERE filename = '20261335_eatery_auto_order_no_ghost.sql';

-- verification:begin
DO $chk$
BEGIN
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = to_regprocedure('public.place_eatery_order(uuid,jsonb,text,uuid,jsonb,jsonb)')) IS DISTINCT FROM '07ceca008eb1b5f5a655789cdae2ac72' THEN
    RAISE EXCEPTION 'UNDO: place_eatery_order is not the 20261321 body.';
  END IF;
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'place_eatery_order') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'UNDO: place_eatery_order is not exactly one function.';
  END IF;
  IF (SELECT p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig @> ARRAY['search_path=public, pg_temp']
        FROM pg_proc p WHERE p.oid = to_regprocedure('public.place_eatery_order(uuid,jsonb,text,uuid,jsonb,jsonb)')) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'UNDO: place_eatery_order is not SECURITY DEFINER, owned by postgres, with search_path public, pg_temp.';
  END IF;
  IF (SELECT string_agg(DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE g.rolname END, ',')
        FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a LEFT JOIN pg_roles g ON g.oid = a.grantee
       WHERE p.oid = to_regprocedure('public.place_eatery_order(uuid,jsonb,text,uuid,jsonb,jsonb)') AND a.privilege_type = 'EXECUTE' AND a.grantee <> p.proowner) IS DISTINCT FROM 'authenticated' THEN
    RAISE EXCEPTION 'UNDO: place_eatery_order EXECUTE is not authenticated only.';
  END IF;
  IF (SELECT p.proowner::regrole::text || ' ' || COALESCE(p.proacl::text, 'default') FROM pg_proc p WHERE p.oid = to_regprocedure('public.place_eatery_order(uuid,jsonb,text,uuid,jsonb,jsonb)'))
     IS DISTINCT FROM current_setting('ada.m1336_acl', true) THEN
    RAISE EXCEPTION 'UNDO: the owner or the grants of place_eatery_order changed.';
  END IF;
  IF md5(pg_get_functiondef(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'))) IS DISTINCT FROM current_setting('ada.m1336_create_md5', true) THEN
    RAISE EXCEPTION 'UNDO: create_eatery_order changed.';
  END IF;
END $chk$;
-- verification:end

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
VALUES ('20261336_undo_eatery_auto_order_no_ghost.sql', 'ceead40d123e388595da6588ffc23275a8fa798456321114a3fa5da1fec9b2db')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

NOTIFY pgrst, 'reload schema';
