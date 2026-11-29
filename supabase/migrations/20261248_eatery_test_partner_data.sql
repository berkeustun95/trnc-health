-- ═══════════════════════════════════════════════════════════════════════════
-- 20261248 — Yeme-İçme: the hidden ADA test kitchen ("ADA Test Mutfak", 24/7), INACTIVE FOREVER
-- ═══════════════════════════════════════════════════════════════════════════
--
-- DATA ONLY, NO SCHEMA, NO POLICY, NO GRANT. One eatery_partners row (slug ada-test-mutfak) and 4 fake menu items so that
-- a tester can place an order on ADA Preview at ANY hour once 20261249 (the closed-hours gate) is live. is_active = false
-- and it STAYS false: production clients (anon / authenticated) see nothing of it; the ADA Preview key sees it through the
-- existing eatery_*_select_preview policies (20261119/1120). Asserted below as anon and as authenticated (postgres the
-- positive control).
--
-- order_method 'whatsapp', hours = the 24/7 encoding on every day ({"open":"00:00","close":"00:00"}), adult_only false,
-- order_requires_account false. phone and whatsapp are NULL (both CHECKs allow NULL; no CHECK needs a number). ADA Preview
-- swaps in EXPO_PUBLIC_ADA_TEST_WHATSAPP (constants/eatery.js eateryContactNumbers); production has no number, so it shows
-- no basket (fails closed). No address, website, maps link, logo or photos (an inactive partner needs none: the
-- eatery_partners_active_check only binds ACTIVE rows).
--
-- Orders placed here by a previewer or an order tester are is_test (20261132) and are deleted by the daily retention cron
-- after 24 hours (it runs at 03:40 UTC, so a row can linger up to ~48 h).
--
-- Re-runnable: the row and items are inserted only when absent; if present they must equal this file, else it stops.
-- Apply together with 20261247: gh workflow run supabase-migrate -f files="20261247_eatery_hours.sql 20261248_eatery_test_partner_data.sql"
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  c_id    constant uuid := '7b1f2a64-3c5d-4e8a-9f10-5a6c8d2e4b97';
  c_slug  constant text := 'ada-test-mutfak';
  c_day   constant jsonb := '{"open": "00:00", "close": "00:00"}';
  c_hours constant jsonb := '{"mon": {"open": "00:00", "close": "00:00"}, "tue": {"open": "00:00", "close": "00:00"}, "wed": {"open": "00:00", "close": "00:00"}, "thu": {"open": "00:00", "close": "00:00"}, "fri": {"open": "00:00", "close": "00:00"}, "sat": {"open": "00:00", "close": "00:00"}, "sun": {"open": "00:00", "close": "00:00"}}';
  v_menu  constant jsonb := '[
    {"section": "Test", "section_order": 1, "name": "Test Burger", "sort_order": 1, "description": "Fake item for order tests", "price": 100},
    {"section": "Test", "section_order": 1, "name": "Test Pizza", "sort_order": 2, "description": "Fake item for order tests", "price": 150},
    {"section": "Test", "section_order": 1, "name": "Test Salad", "sort_order": 3, "description": "Fake item for order tests", "price": 80},
    {"section": "Test", "section_order": 1, "name": "Test Drink", "sort_order": 4, "description": "Fake item for order tests", "price": 30}
  ]';
  v_p      public.eatery_partners%ROWTYPE;
  v_n      int;
  v_want   jsonb;
  v_have   jsonb;
  v_before text; v_after text; v_ibefore text; v_iafter text;
  v_active_before text; v_active_after text;
  v_pos_p int; v_pos_i int; v_live int;
  v_anon_live int; v_anon_p int; v_anon_i int; v_auth_p int; v_auth_i int;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261144_eatery_order_method.sql') THEN
    RAISE EXCEPTION 'pre-state: 20261144 is not in the ledger. Nothing applied.';
  END IF;
  IF (SELECT count(*) FROM jsonb_each(c_hours) d WHERE d.value IS DISTINCT FROM c_day) <> 0 OR (SELECT count(*) FROM jsonb_object_keys(c_hours)) <> 7
     OR NOT public.towing_hours_valid(c_hours) THEN
    RAISE EXCEPTION 'the 24/7 constant is not 7 days of 00:00-00:00 or fails towing_hours_valid. Nothing applied.';
  END IF;

  SELECT md5(COALESCE(string_agg(to_jsonb(p)::text, ',' ORDER BY p.id), '')) INTO v_before FROM public.eatery_partners p WHERE p.id <> c_id;
  SELECT md5(COALESCE(string_agg(to_jsonb(i)::text, ',' ORDER BY i.id), '')) INTO v_ibefore FROM public.eatery_menu_items i WHERE i.partner_id <> c_id;
  SELECT COALESCE(string_agg(slug, ',' ORDER BY slug), '') INTO v_active_before FROM public.eatery_partners WHERE is_active;

  -- ── Partner ──
  SELECT * INTO v_p FROM public.eatery_partners WHERE id = c_id;
  IF NOT FOUND THEN
    IF EXISTS (SELECT 1 FROM public.eatery_partners WHERE slug = c_slug) THEN
      RAISE EXCEPTION 'slug % is taken by another id. Nothing applied.', c_slug;
    END IF;
    INSERT INTO public.eatery_partners (id, slug, name, category, phone, whatsapp, website_url, menu_url, maps_url,
                                        region, address, lat, lng, geocode_source, opening_hours, logo_path, menu_verified_on,
                                        sort_order, is_active, order_method, adult_only, order_requires_account)
    VALUES (c_id, c_slug, 'ADA Test Mutfak', 'restaurant', NULL, NULL, NULL, NULL, NULL,
            NULL, NULL, NULL, NULL, NULL, c_hours, NULL, NULL,
            999, false, 'whatsapp', false, false);
    SELECT * INTO v_p FROM public.eatery_partners WHERE id = c_id;
  END IF;
  IF v_p.slug IS DISTINCT FROM c_slug OR v_p.name IS DISTINCT FROM 'ADA Test Mutfak' OR v_p.category IS DISTINCT FROM 'restaurant'
     OR v_p.phone IS NOT NULL OR v_p.whatsapp IS NOT NULL OR v_p.website_url IS NOT NULL OR v_p.menu_url IS NOT NULL OR v_p.maps_url IS NOT NULL
     OR v_p.region IS NOT NULL OR v_p.address IS NOT NULL OR v_p.lat IS NOT NULL OR v_p.lng IS NOT NULL OR v_p.geocode_source IS NOT NULL
     OR v_p.opening_hours IS DISTINCT FROM c_hours OR v_p.logo_path IS NOT NULL OR v_p.banner_path IS NOT NULL
     OR v_p.sort_order IS DISTINCT FROM 999 OR v_p.is_active IS DISTINCT FROM false OR v_p.order_method IS DISTINCT FROM 'whatsapp'
     OR v_p.adult_only IS DISTINCT FROM false OR v_p.order_requires_account IS DISTINCT FROM false
     OR v_p.closed_on IS NOT NULL THEN
    RAISE EXCEPTION 'test partner row exists but differs from this file: %. Nothing applied.', to_jsonb(v_p);
  END IF;

  -- ── Menu ──
  SELECT jsonb_agg(e ORDER BY (e->>'sort_order')::int) INTO v_want FROM jsonb_array_elements(v_menu) e;
  SELECT count(*) INTO v_n FROM public.eatery_menu_items WHERE partner_id = c_id;
  IF v_n = 0 THEN
    INSERT INTO public.eatery_menu_items (partner_id, section, section_order, name, description, price, currency, sort_order, is_available)
    SELECT c_id, e->>'section', (e->>'section_order')::int, e->>'name', e->>'description', (e->>'price')::numeric, 'TRY', (e->>'sort_order')::int, true
      FROM jsonb_array_elements(v_menu) e;
  END IF;
  SELECT jsonb_agg(jsonb_build_object('section', i.section, 'section_order', i.section_order, 'name', i.name,
                                      'sort_order', i.sort_order, 'description', i.description, 'price', i.price::int)
                   ORDER BY i.sort_order)
    INTO v_have FROM public.eatery_menu_items i WHERE i.partner_id = c_id;
  IF v_have IS DISTINCT FROM v_want THEN
    RAISE EXCEPTION 'test menu is not exactly this file''s 4 items (live: % rows). Nothing applied.', COALESCE(jsonb_array_length(v_have), 0);
  END IF;
  SELECT count(*) INTO v_n FROM public.eatery_menu_items
   WHERE partner_id = c_id AND (currency IS DISTINCT FROM 'TRY' OR photo_path IS NOT NULL OR NOT is_available OR adult_only
                                OR role IS NOT NULL OR protein IS NOT NULL OR spicy IS NOT NULL OR portion IS NOT NULL);
  IF v_n <> 0 THEN
    RAISE EXCEPTION '% test item(s) carry a photo, tags, adult_only, a non-TRY currency or are unavailable. Nothing applied.', v_n;
  END IF;
  SELECT count(*) INTO v_n FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id WHERE i.partner_id = c_id;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'the test kitchen has % item option(s); it has none. Nothing applied.', v_n;
  END IF;
  SELECT count(*) INTO v_n FROM public.eatery_photos WHERE partner_id = c_id;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'the test kitchen has % photo row(s); it has none. Nothing applied.', v_n;
  END IF;

  -- ── Post-state: nothing else moved ──
  SELECT md5(COALESCE(string_agg(to_jsonb(p)::text, ',' ORDER BY p.id), '')) INTO v_after FROM public.eatery_partners p WHERE p.id <> c_id;
  SELECT md5(COALESCE(string_agg(to_jsonb(i)::text, ',' ORDER BY i.id), '')) INTO v_iafter FROM public.eatery_menu_items i WHERE i.partner_id <> c_id;
  SELECT COALESCE(string_agg(slug, ',' ORDER BY slug), '') INTO v_active_after FROM public.eatery_partners WHERE is_active;
  IF v_after IS DISTINCT FROM v_before OR v_iafter IS DISTINCT FROM v_ibefore THEN
    RAISE EXCEPTION 'another partner or its menu changed. Nothing applied.';
  END IF;
  IF v_active_after IS DISTINCT FROM v_active_before OR v_active_after LIKE '%' || c_slug || '%' THEN
    RAISE EXCEPTION 'active partner set changed: {%} -> {%}. Nothing applied.', v_active_before, v_active_after;
  END IF;

  -- ── Visibility: production roles see nothing (postgres = positive control) ──
  SELECT count(*) INTO v_pos_p FROM public.eatery_partners WHERE id = c_id;
  SELECT count(*) INTO v_pos_i FROM public.eatery_menu_items WHERE partner_id = c_id;
  SELECT count(*) INTO v_live FROM public.eatery_partners WHERE is_active;
  SET LOCAL ROLE anon;
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.headers', '', true);
  SELECT count(*) INTO v_anon_live FROM public.eatery_partners;
  SELECT count(*) INTO v_anon_p FROM public.eatery_partners WHERE id = c_id;
  SELECT count(*) INTO v_anon_i FROM public.eatery_menu_items WHERE partner_id = c_id;
  RESET ROLE;
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', gen_random_uuid(), 'role', 'authenticated', 'is_anonymous', false)::text, true);
  SELECT count(*) INTO v_auth_p FROM public.eatery_partners WHERE id = c_id;
  SELECT count(*) INTO v_auth_i FROM public.eatery_menu_items WHERE partner_id = c_id;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  IF v_pos_p IS DISTINCT FROM 1 OR v_pos_i IS DISTINCT FROM 4 THEN
    RAISE EXCEPTION 'positive control failed: postgres sees % partner / % items', v_pos_p, v_pos_i;
  END IF;
  IF v_anon_live IS DISTINCT FROM v_live THEN
    RAISE EXCEPTION 'positive control failed: anon sees % partners, % are active', v_anon_live, v_live;
  END IF;
  IF v_anon_p <> 0 OR v_anon_i <> 0 OR v_auth_p <> 0 OR v_auth_i <> 0 THEN
    RAISE EXCEPTION 'inactive test partner visible: anon % / %, authenticated % / %', v_anon_p, v_anon_i, v_auth_p, v_auth_i;
  END IF;

  RAISE NOTICE 'ada-test-mutfak INACTIVE, whatsapp, 24/7, % menu items; anon sees % / %, authenticated % / % (postgres % / %); other partners unchanged',
    v_pos_i, v_anon_p, v_anon_i, v_auth_p, v_auth_i, v_pos_p, v_pos_i;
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
VALUES ('20261248_eatery_test_partner_data.sql', '861e898f91cb6156868f14a56f4782076a7d71a2a287924fda994656d9219ccd')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;
RESET ROLE;

-- ─── Rollback ──
--   DELETE FROM public.eatery_partners WHERE slug = 'ada-test-mutfak';   (menu items cascade)
