-- ═══════════════════════════════════════════════════════════════════════════
-- 20261320 — Crunchy Express: the options follow the menu 20261296 matched to crunchyexpress.com (Berke, 2026-12-21)
-- ═══════════════════════════════════════════════════════════════════════════
--
-- DATA ONLY: no schema, policy or grant change. Crunchy is LIVE; customers see these options the moment this applies.
--
--   PRICE     the 3 nachos: extra "eritilmiş peynir sos" 110 → 100, the price of the same sauce on the menu
--   HIDDEN    Truffle Chicken "frenk soğansız" (no chives in it any more); TNT Chicken "peynirsiz" (its only cheese is the smoke cheese,
--             and "füme peynirsiz" stays). is_available = false, not deleted: the app does not show it, create_eatery_order refuses it.
--   REWORDED  Cheeseme Chicken "kaşar sossuz" → "peynir sossuz", label in nine languages. UPDATE in place: the option id stays, so a held
--             basket keeps working.
--   ADDED     Crunchy BBQ Chicken "ranch sossuz", last in its list, with the label Buffalo Chicken's "ranch sossuz" already has.
--   Every other option, and every dish, price and text: unchanged.
--
-- Pre-state (abort otherwise): 20261296 in the ledger; crunchy-express live; its nachos sauce costs 100 on the menu; every row touched is
-- found exactly once, in its old or its new state. Post-state: the 102 old rows are compared by md5 with this file's changes applied on
-- paper (over every partner), exactly one row is new, no dish changed. anon reads the result. Re-run: writes nothing new.
--
-- WHO CAN READ / WRITE: unchanged. Live partner ⇒ anon and authenticated read the options; writes: service_role / migrations only.
--
-- Apply: gh workflow run supabase-migrate -f file=20261320_crunchy_express_options_site_1221.sql (dry), then -f apply=true (Berke approves).
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  c_id    constant uuid := 'bb9dad05-6bb0-4c1c-90fb-cb0a4ad68434';
  c_label constant jsonb := '{"English":"Cheese sauce","Turkish":"Peynir sos","Arabic":"صلصة الجبن","Russian":"Сырный соус","Greek":"Σάλτσα τυριού","French":"Sauce au fromage","Spanish":"Salsa de queso","German":"Käsesauce","Persian":"سس پنیر"}';
  v_n int; v_max bigint; v_ranch jsonb;
  v_nachos bigint[]; v_hide bigint[]; v_cheese bigint; v_bbq bigint;
  v_opts_want text; v_opts_got text; v_menu_want text; v_menu_got text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261296_crunchy_express_menu_site_1216.sql') THEN
    RAISE EXCEPTION '20261296 is not in the ledger. Nothing applied.'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.eatery_partners WHERE id = c_id AND slug = 'crunchy-express' AND is_active) THEN
    RAISE EXCEPTION 'crunchy-express missing or not live. Nothing applied.'; END IF;
  SELECT count(*) INTO v_n FROM public.eatery_menu_items WHERE partner_id = c_id AND name = 'Eritilmiş Peynir Sos' AND price = 100 AND is_available;
  IF v_n IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'the menu''s Eritilmiş Peynir Sos is not 100. Nothing applied.'; END IF;

  SELECT array_agg(o.id) INTO v_nachos FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id
   WHERE i.partner_id = c_id AND i.name IN ('Crunchy Classic Nachos', 'Buffalo Nachos', 'Hot Honey Nachos')
     AND o.kind = 'extra' AND o.message_tr = 'eritilmiş peynir sos' AND o.price IN (110, 100) AND o.is_available;
  IF cardinality(v_nachos) IS DISTINCT FROM 3 THEN RAISE EXCEPTION 'nachos cheese extra found % times, expected 3. Nothing applied.', coalesce(cardinality(v_nachos), 0); END IF;
  SELECT array_agg(o.id) INTO v_hide FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id
   WHERE i.partner_id = c_id AND o.kind = 'remove'
     AND (i.name, o.message_tr) IN (('Truffle Chicken Burger', 'frenk soğansız'), ('TNT Chicken Burger', 'peynirsiz'));
  IF cardinality(v_hide) IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'options to hide found % times, expected 2. Nothing applied.', coalesce(cardinality(v_hide), 0); END IF;
  SELECT count(*) INTO v_n FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id
   WHERE i.partner_id = c_id AND i.name = 'TNT Chicken Burger' AND o.kind = 'remove' AND o.message_tr = 'füme peynirsiz' AND o.is_available;
  IF v_n IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'TNT has no shown "füme peynirsiz" to keep. Nothing applied.'; END IF;
  SELECT count(*), max(o.id) INTO v_n, v_cheese FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id
   WHERE i.partner_id = c_id AND i.name = 'Cheeseme Chicken Burger' AND o.kind = 'remove' AND o.message_tr IN ('kaşar sossuz', 'peynir sossuz') AND o.is_available;
  IF v_n IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'Cheeseme cheese removal found % times, expected 1. Nothing applied.', v_n; END IF;
  SELECT count(*), max(id) INTO v_n, v_bbq FROM public.eatery_menu_items WHERE partner_id = c_id AND name = 'Crunchy BBQ Chicken Burger' AND is_available;
  IF v_n IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'Crunchy BBQ Chicken Burger found % times, expected 1. Nothing applied.', v_n; END IF;
  SELECT o.label_i18n INTO v_ranch FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id
   WHERE i.partner_id = c_id AND i.name = 'Buffalo Chicken Burger' AND o.kind = 'remove' AND o.message_tr = 'ranch sossuz' AND o.is_available;
  IF v_ranch IS NULL THEN RAISE EXCEPTION 'Buffalo''s "ranch sossuz" label not found. Nothing applied.'; END IF;

  -- What the existing rows must hold afterwards: today's rows with only this file's changes applied.
  SELECT max(id), md5(string_agg((to_jsonb(o)
           || CASE WHEN o.id = ANY (v_nachos) THEN jsonb_build_object('price', 100::numeric(8,2)) ELSE '{}'::jsonb END
           || CASE WHEN o.id = ANY (v_hide) THEN jsonb_build_object('is_available', false) ELSE '{}'::jsonb END
           || CASE WHEN o.id = v_cheese THEN jsonb_build_object('message_tr', 'peynir sossuz', 'label_i18n', c_label) ELSE '{}'::jsonb END)::text, ',' ORDER BY o.id))
    INTO v_max, v_opts_want FROM public.eatery_item_options o;
  SELECT md5(string_agg(to_jsonb(i)::text, ',' ORDER BY i.id)) INTO v_menu_want FROM public.eatery_menu_items i;

  UPDATE public.eatery_item_options SET price = 100 WHERE id = ANY (v_nachos) AND price IS DISTINCT FROM 100;
  UPDATE public.eatery_item_options SET is_available = false WHERE id = ANY (v_hide) AND is_available;
  UPDATE public.eatery_item_options SET message_tr = 'peynir sossuz', label_i18n = c_label
   WHERE id = v_cheese AND (message_tr, label_i18n) IS DISTINCT FROM ('peynir sossuz', c_label);
  INSERT INTO public.eatery_item_options (item_id, kind, label_i18n, message_tr, price, max_qty, sort_order)
  SELECT v_bbq, 'remove', v_ranch, 'ranch sossuz', NULL, 1, 5
   WHERE NOT EXISTS (SELECT 1 FROM public.eatery_item_options WHERE item_id = v_bbq AND kind = 'remove' AND message_tr = 'ranch sossuz');

  SELECT md5(string_agg(to_jsonb(o)::text, ',' ORDER BY o.id)) INTO v_opts_got FROM public.eatery_item_options o WHERE o.id <= v_max;
  IF v_opts_got IS DISTINCT FROM v_opts_want THEN RAISE EXCEPTION 'after: the options are not today''s options plus this file''s changes'; END IF;
  SELECT md5(string_agg(to_jsonb(i)::text, ',' ORDER BY i.id)) INTO v_menu_got FROM public.eatery_menu_items i;
  IF v_menu_got IS DISTINCT FROM v_menu_want THEN RAISE EXCEPTION 'after: a dish changed'; END IF;

  -- Live: anon (no JWT, no request headers) sees the result.
  SET LOCAL ROLE anon;
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.headers', '', true);
  SELECT count(*) INTO v_n FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id
   WHERE i.partner_id = c_id AND o.is_available;
  IF v_n IS DISTINCT FROM 101 THEN RAISE EXCEPTION 'anon reads % shown options, expected 101 (102 - 2 + 1)', v_n; END IF;
  SELECT count(*) INTO v_n FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id
   WHERE i.partner_id = c_id AND o.is_available
     AND ((o.kind = 'extra' AND o.message_tr = 'eritilmiş peynir sos' AND o.price = 100)
       OR (i.name = 'Cheeseme Chicken Burger' AND o.message_tr = 'peynir sossuz' AND o.label_i18n = c_label)
       OR (i.name = 'Crunchy BBQ Chicken Burger' AND o.message_tr = 'ranch sossuz' AND o.sort_order = 5 AND o.label_i18n = v_ranch));
  RESET ROLE;
  IF v_n IS DISTINCT FROM 5 THEN RAISE EXCEPTION 'anon reads % of the 5 changed or added options', v_n; END IF;

  RAISE NOTICE 'crunchy-express options follow the site: 101 shown, 2 hidden, nachos cheese extra 100, peynir sossuz, ranch sossuz on BBQ';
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
VALUES ('20261320_crunchy_express_options_site_1221.sql', '0fb4c2eed5ae3268869f9325cdabbb0cb473da5ab7608f144139a3048d4b5c2b')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;
RESET ROLE;

-- ─── Verification after applying (read-only, run alone) ─────────────────────
--   Run supabase/verify_schema.sql QUERY 1: the 20261320_crunchy_express_options_site_1221 row must read OK.
--
-- ─── Rollback ──
--   Same rows by dish + message_tr: nachos price 110; is_available = true on the 2 hidden; message_tr 'kaşar sossuz' with the label of
--   20261136; is_available = false on Crunchy BBQ "ranch sossuz".
