-- ═══════════════════════════════════════════════════════════════════════════
-- 20261296 — Crunchy Express: match ADA's menu to crunchyexpress.com (32 prices, 50 ingredient texts, Kids Box hidden)
-- ═══════════════════════════════════════════════════════════════════════════
--
-- DATA ONLY: no schema, policy or grant change. Crunchy is LIVE and stays live; anon / guests / users read these rows the
-- moment this applies (asserted below).
--
-- SOURCE: https://crunchyexpress.com/menu, the source of truth for this menu (Berke, 2026-12-16), read on 2026-12-21: 50 dishes. This file
-- replaces the version built on the 2026-12-16 read, which was never applied; the site changed after it (the file name keeps the old date).
--
--   PRICES                  32 dishes take the site's lower price; 18 are already equal.
--   INGREDIENTS             all 50 descriptions become the site's text, word for word (Turkish only: the column has no translations).
--                           The site shows "Domuz eti içerir" as a badge on Big Pork and Hot Dog Bacon Wrapped; ADA has no badge, so
--                           those two keep "(Domuz eti içerir.)" at the end of the text. Asserted below.
--   HIDDEN, never deleted   Crunchy Kids Box (not on the site): is_available = false. It has no options. The app drops an unavailable
--                           dish from the menu, the quiz and Home; create_eatery_order refuses it.
--   UNCHANGED               dish names, all 102 options (removals and extras) and their prices, hours, photos.
--
-- Pre-state (abort otherwise): 20261147, 20261224, 20261226 in the ledger; crunchy-express live; exactly 51 dishes = the 50 below + Kids
-- Box (at its known price and text); each price and description is the old or the new one; the 50 are shown; 102 options, all shown, none on Kids Box.
-- Post-state: the expected menu and partner rows are computed BEFORE the writes (this file's changes applied on paper) and compared by
-- md5 with what the tables hold after them, over every partner; the options must not change at all. anon reads the result.
-- Re-run: writes nothing new.
--
-- WHO CAN READ / WRITE: unchanged. Live partner ⇒ anon and authenticated read the menu and options; writes: service_role / migrations only.
--
-- Apply: gh workflow run supabase-migrate -f file=20261296_crunchy_express_menu_site_1216.sql (dry), then -f apply=true (Berke approves).
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  c_id     constant uuid := 'bb9dad05-6bb0-4c1c-90fb-cb0a4ad68434';
  c_hidden constant text := 'Crunchy Kids Box';
  c_pork   constant text[] := ARRAY['Big Pork Smash Burger', 'Hot Dog Bacon Wrapped'];
  c_date   constant date := DATE '2026-12-21';
  -- [dish, price before, price on the site, description before, description on the site]
  v_menu constant jsonb := $m$[
    ["Crunchy Burger", 620, 600,
     "3 parça tavuk şerit, burger peyniri, coslow, turşu, buzdağı marul, Crunchy özel sos. Patates kızartması ile",
     "3 parça çıtır tenders, burger peyniri, Coleslaw, iceberg, turşu ve Signature sos. Yanında Patates."],
    ["Crunchy BBQ Chicken Burger", 650, 620,
     "3 parça tavuk şerit, burger peyniri, çıtır soğan, çıtır füme, barbekü soslu turşu. Patates kızartması ile",
     "3 parça çıtır tenders, burger peyniri, çıtır soğan, turşu, ranch sos ve BBQ sos. Yanında patates."],
    ["Pineapple Chicken Burger", 650, 620,
     "3 parça tavuk şerit, burger peyniri, çıtır ananaslı hardal sosu, turşu. Patates kızartması ile",
     "3 parça çıtır tenders, burger peyniri, ananaslı hardal sosu, iceberg ve turşu. Yanında patates."],
    ["Nashville Tavuk Burger", 650, 620,
     "3 parça tavuk, Nashville sosu, çıtır özel sos, burger peyniri, turşu. Patates kızartması ile",
     "3 parça Nashville sosa bulanmış çıtır tenders, signature sos, burger peyniri ve turşu. Yanında patates."],
    ["Truffle Chicken Burger", 680, 650,
     "3 parça tavuk şerit, çıtır trüf sosu, turşu, buzdağı marul, parmesan peyniri, taze frenk soğanı. Patates kızartması ile",
     "3 parça çıtır tenders, trüflü mayonez, turşu, iceberg ve parmesan. Yanında patates."],
    ["Buffalo Chicken Burger", 680, 650,
     "Üç parça tavuk bonfile, acı sos, burger peyniri, çıtır ranch sos, turşu, buzlu marul. Patates kızartması ile",
     "3 parça buffalo sosa bulanmış çıtır tenders, burger peyniri, ranch, turşu ve iceberg. Yanında patates."],
    ["Chipotle Chicken Burger", 680, 650,
     "Chipotle sos, marul, turşu, burger peyniri. Patates kızartması ile",
     "3 parça çıtır tenders, burger peyniri, Chipotle sosu, marul ve turşu. Yanında patates."],
    ["Hot Honey Glazed Chicken Burger", 680, 650,
     "3 adet tavuk tenders, burger peyniri, turşu. Mayonez, crunchy acı bal sos ve patates kızartması ile birlikte",
     "3 parça hot honey soslu çıtır tenders, burger peyniri, turşu ve ev yapımı mayonez. Yanında patates."],
    ["Cheeseme Chicken Burger", 680, 650,
     "3 adet tavuk tenders, eritilmiş kaşar peyniri sos, turşu, marul, ev yapımı mayonez. Patates kızartması ile",
     "3 parça erimiş peynire bulanmış tenders, ev yapımı mayonez, turşu ve iceberg. Yanında patates."],
    ["TNT Chicken Burger", 680, 650,
     "3 adet acı sosa bulanmış tavuk tenders, iceberg, turşu, peynir, ranch sos ve patates kızartması ile birlikte",
     "3 parça acı sosa bulanmış tenders, smoke cheese, ranch sos, iceberg ve turşu. Yanında patates."],
    ["Express Smash Burger", 820, 800,
     "Smash burger köftesi, soğan, turşu, ketçap, mayonez, cheddar peyniri. Patates kızartması, sos ile",
     "Smash köfte, soğan, turşu, ketçap, mayonez ve cheddar. Patates ve sosla."],
    ["BBQ Smash Burger", 860, 820,
     "Smash burger köftesi, çıtır soğan, barbekü sos, mayonez, dana bacon, cheddar peyniri, salatalık turşusu. Patates kızartması ile",
     "Smash burger köftesi, çıtır soğan, barbekü sos, mayonez, dana bacon, cheddar peyniri, salatalık turşusu. Patates kızartması ile"],
    ["Trüf Smash Burger", 890, 850,
     "Smash burger köftesi, dana bacon, trüf mayonez, salatalık turşusu, burger ekmeği. Patates kızartması, seçeceğiniz sos ile",
     "Smash burger köftesi, dana bacon, trüf mayonez, salatalık turşusu, burger ekmeği. Patates kızartması, seçeceğiniz sos ile"],
    ["Big Pork Smash Burger", 890, 850,
     "Smash burger köftesi, domuz bacon, smoked mayo, turşu, burger peyniri, kırmızı soğan. Patates kızartması, 1 adet seçeceğiniz küçük sos ile (Domuz eti içerir.)",
     "Smash köfte, domuz bacon, füme mayonez, turşu, peynir ve kırmızı soğan. Patates ve sosla. (Domuz eti içerir.)"],
    ["Jalapeño Drip Smash Burger", 860, 820,
     "Smash burger köftesi, ızgara jalapeño, gouda, crunchy burger sos. Patates kızartması, seçeceğiniz 1 adet sos ile",
     "Smash köfte, ızgara jalapeño, gouda ve Crunchy burger sosu. Patates ve sosla."],
    ["Cypriot Smash Burger", 850, 850,
     "Özel çörek ekmeği arasına; smash burger köftesi, hellim peyniri, soğan, salatalık turşusu, crunchy bikla mayo sosu. Seçeceğiniz sos ile",
     "Özel ekmek, smash köfte, hellim, soğan, turşu ve Crunchy bikla mayo. Sos seçimiyle."],
    ["Crunchy Box", 650, 600,
     "5 parça tavuk tenders, 1 porsiyon patates kızartması, ve tercih edilen iki adet crunchy küçük sos.",
     "5 tavuk tenders, 1 porsiyon patates ve seçtiğin 2 küçük Crunchy sos."],
    ["Crunchy Box XL", 870, 850,
     "7 parça tavuk tenders, 1 porsiyon patates kızartması, ve tercih edilen 2 adet crunchy büyük sos.",
     "7 tavuk tenders, 1 porsiyon patates ve 2 büyük Crunchy sos."],
    ["Crunchy Box XXL", 1090, 1090,
     "9 adet tavuk tenders, 2 porsiyon patates kızartması, seçeceğiniz 2 adet Crunchy büyük sos",
     "9 tavuk tenders, 2 porsiyon patates ve 2 büyük Crunchy sos."],
    ["Veggy Smash Burger", 700, 650,
     "Vejetaryen burger köftesi, burger peyniri, turşu, crunchy burger sos. Patates kızartması ile",
     "Vejetaryen burger köftesi, burger peyniri, turşu ve Crunchy burger sosu. Patatesle."],
    ["Vegan Semi Smash Burger", 750, 700,
     "Vegan burger köftesi, vegan ekmek, turşu, hardal, ketçap",
     "Vegan köfte, vegan ekmek, turşu, hardal ve ketçap."],
    ["Crunchy Classic Nachos", 490, 490,
     "Tavuk tenders, patates kızartması, eritilmiş cheddar peyniri, Crunchy özel sos, jalapeño biberi",
     "Tavuk tenders, patates, eritilmiş cheddar, Crunchy özel sosu ve jalapeño."],
    ["Buffalo Nachos", 490, 490,
     "Buffalo tavuk tenders, patates kızartması, eritilmiş cheddar peyniri, parmesan peyniri",
     "Buffalo soslu tavuk tenders, patates, eritilmiş cheddar ve parmesan."],
    ["Hot Honey Nachos", 490, 490,
     "Tavuk tenders, patates kızartması, eritilmiş cheddar peyniri, Crunchy acı bal",
     "Tavuk tenders, patates, eritilmiş cheddar ve Crunchy acı bal sosu."],
    ["Hot Dog Bacon Wrapped", 490, 450,
     "Domuz bacona sarılmış sosis, hardal sos, ketçap, turşu, çiğ soğan, kaşar peyniri, patates kızartması (Domuz eti içerir.)",
     "Domuz bacon ile sarılmış sosis, hardal, ketçap, turşu, soğan, kaşar ve patates. (Domuz eti içerir.)"],
    ["Trüf Mayonezli Hot Dog", 490, 450,
     "Eritilmiş peynir, trüf mayonez, parmesan peyniri, dana bacon, soğan. Patates kızartması ile",
     "Eritilmiş peynir, trüflü mayonez, parmesan, dana bacon ve soğan. Yanında patates."],
    ["Barbekü Soslu Hot Dog", 490, 450,
     "Çıtır soğan, turşu, eritilmiş peynir, barbekü sos. Patates kızartması ile",
     "Çıtır soğan, turşu, eritilmiş peynir ve BBQ sos. Yanında patates."],
    ["Mozzarella Sticks (6 Adet)", 300, 300,
     "Seçeceğiniz küçük sos ile",
     "Seçtiğin küçük sosla servis edilir."],
    ["4'lü Mozzarella Sticks", 220, 220,
     "Tercih edilen 1 adet küçük sos ile",
     "Seçtiğin 1 küçük sosla servis edilir."],
    ["Acılı Soğan Halkası (8 Adet)", 200, 200,
     "Seçeceğiniz küçük sos ile",
     "Baharatlı soğan halkaları; küçük sos seçimiyle."],
    ["Acılı Soğan Halkası (12 Adet)", 280, 280,
     "Seçeceğiniz sos ile",
     "Baharatlı soğan halkaları; sos seçimiyle."],
    ["Patates Kızartması", 170, 170,
     "Parmak dilim",
     "Parmak dilim patates kızartması."],
    ["Hot Honey Glazed Halloumi", 300, 300,
     "Günlük hazırlanır.",
     "Günlük hazırlanan acı ballı hellim."],
    ["Nashville Sticks (6 Adet)", 340, 340,
     "Seçeceğiniz sos ile",
     "Seçtiğin sosla servis edilir."],
    ["Crunchy Özel Sos", 65, 60,
     "Signature sauce",
     "Crunchy'nin imza sosu."],
    ["Eritilmiş Peynir Sos", 110, 100,
     "Tek kişilik",
     "Tek kişilik peynir sosu."],
    ["Sweet Chili Sos", 65, 60,
     "Adet olarak servis edilir.",
     "Adet olarak servis edilen tatlı-acı sos."],
    ["Crunchy BBQ Sos", 65, 60,
     "Paketli ürün",
     "Paketli BBQ sos."],
    ["Crunchy Buffalo Sos", 65, 60,
     "Paketli ürün",
     "Paketli Buffalo sos."],
    ["Crunchy Trüf Sos", 70, 70,
     "Paketli ürün",
     "Paketli trüflü sos."],
    ["Crunchy Ranch Sos", 65, 60,
     "Paketli ürün",
     "Paketli Ranch sos."],
    ["Crunchy Pineapple Sos", 65, 60,
     "Paketli ürün",
     "Paketli ananaslı sos."],
    ["Crunchy Hot Mayo", 65, 60,
     "Paketli ürün",
     "Paketli acılı mayonez."],
    ["Crunchy Coslow", 70, 60,
     "Paketli ürün",
     "Crunchy coleslaw."],
    ["Nutella Smash", 250, 225,
     "Nutella çikolata",
     "Çikolatalı tatlı."],
    ["Coca-Cola Zero Sugar (33 cl.)", 70, 70,
     "Kutu içecek",
     "Kutu içecek."],
    ["Coca-Cola (33 cl.)", 70, 70,
     "Kutu içecek",
     "Kutu içecek."],
    ["Fanta (33 cl.)", 70, 70,
     "Kutu içecek",
     "Kutu içecek."],
    ["Sprite (33 cl.)", 70, 70,
     "Kutu içecek",
     "Kutu içecek."],
    ["Fuse Tea (33 cl.)", 70, 70,
     "Kutu içecek",
     "Kutu içecek."]
  ]$m$::jsonb;
  v_p public.eatery_partners%ROWTYPE;
  v_n int; v_bad text;
  v_menu_want text; v_menu_got text; v_opts_want text; v_opts_got text; v_part_want text; v_part_got text;
  v_anon_items int; v_anon_hidden int; v_anon_same int; v_anon_pork int;
BEGIN
  SELECT count(*) INTO v_n FROM public.schema_migrations_applied
   WHERE filename IN ('20261147_crunchy_burger_description_tr.sql', '20261224_crunchy_express_menu_1122.sql',
                      '20261226_crunchy_express_hotdog_sausage_extras.sql');
  IF v_n IS DISTINCT FROM 3 THEN RAISE EXCEPTION '20261147, 20261224 and 20261226 are not all in the ledger (% of 3). Nothing applied.', v_n; END IF;

  SELECT * INTO v_p FROM public.eatery_partners WHERE id = c_id;
  IF NOT FOUND OR v_p.slug IS DISTINCT FROM 'crunchy-express' OR v_p.is_active IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'crunchy-express missing or not live (slug %, is_active %). Nothing applied.', v_p.slug, v_p.is_active;
  END IF;
  IF v_p.menu_verified_on > c_date THEN RAISE EXCEPTION 'menu_verified_on is already % (later than this file). Nothing applied.', v_p.menu_verified_on; END IF;

  SELECT count(DISTINCT d->>0) INTO v_n FROM jsonb_array_elements(v_menu) d;
  IF v_n IS DISTINCT FROM 50 THEN RAISE EXCEPTION 'this file lists % site dishes, expected 50', v_n; END IF;
  SELECT string_agg(coalesce(d->>0, i.name), ', ') INTO v_bad
    FROM jsonb_array_elements(v_menu) d
    FULL JOIN (SELECT * FROM public.eatery_menu_items WHERE partner_id = c_id AND name <> c_hidden) i ON i.name = d->>0
   WHERE i.id IS NULL OR d IS NULL OR i.is_available IS DISTINCT FROM true;
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'dish missing, hidden or not in this file: %. Nothing applied.', v_bad; END IF;
  SELECT count(*), count(*) FILTER (WHERE name = c_hidden) INTO v_n, v_anon_hidden FROM public.eatery_menu_items WHERE partner_id = c_id;
  IF (v_n, v_anon_hidden) IS DISTINCT FROM (51, 1) THEN RAISE EXCEPTION 'crunchy-express has % dishes and % Kids Box, expected 51 and 1. Nothing applied.', v_n, v_anon_hidden; END IF;
  SELECT count(*) INTO v_n FROM public.eatery_menu_items WHERE partner_id = c_id AND name = c_hidden AND price = 450
     AND description = '2 parça tavuk kanadı, 1 porsiyon patates kızartması, tercih edilen küçük çıtır sos.';
  IF v_n IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'Kids Box does not have the price and text this file knows. Nothing applied.'; END IF;
  SELECT string_agg(format('%s (%s)', i.name, i.price), ', ') INTO v_bad FROM public.eatery_menu_items i JOIN jsonb_array_elements(v_menu) d ON d->>0 = i.name
   WHERE i.partner_id = c_id AND (i.price IN ((d->>1)::numeric, (d->>2)::numeric)) IS DISTINCT FROM true;
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'price is neither the old one nor the new one: %. Nothing applied.', v_bad; END IF;
  SELECT string_agg(i.name, ', ') INTO v_bad FROM public.eatery_menu_items i JOIN jsonb_array_elements(v_menu) d ON d->>0 = i.name
   WHERE i.partner_id = c_id AND (i.description IN (d->>3, d->>4)) IS DISTINCT FROM true;
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'description is neither the old text nor the new one: %. Nothing applied.', v_bad; END IF;
  SELECT count(*) FILTER (WHERE o.is_available AND i.name <> c_hidden) - 1000 * count(*) FILTER (WHERE NOT o.is_available OR i.name = c_hidden) INTO v_n
    FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id WHERE i.partner_id = c_id;
  IF v_n IS DISTINCT FROM 102 THEN RAISE EXCEPTION 'crunchy-express does not have exactly 102 shown options outside Kids Box (check value %). Nothing applied.', v_n; END IF;

  -- What the tables must hold afterwards: today's rows with only this file's changes applied.
  SELECT md5(string_agg((CASE WHEN i.partner_id IS DISTINCT FROM c_id THEN to_jsonb(i)
             WHEN i.name = c_hidden THEN to_jsonb(i) || jsonb_build_object('is_available', false)
             ELSE to_jsonb(i) || (SELECT jsonb_build_object('price', (d->>2)::numeric(10,2), 'description', d->>4) FROM jsonb_array_elements(v_menu) d WHERE d->>0 = i.name)
             END)::text, ',' ORDER BY i.id))
    INTO v_menu_want FROM public.eatery_menu_items i;
  SELECT md5(string_agg(to_jsonb(o)::text, ',' ORDER BY o.id)) INTO v_opts_want FROM public.eatery_item_options o;
  SELECT md5(string_agg(((to_jsonb(p) - 'updated_at') || CASE WHEN p.id = c_id THEN jsonb_build_object('menu_verified_on', c_date) ELSE '{}'::jsonb END)::text, ',' ORDER BY p.id))
    INTO v_part_want FROM public.eatery_partners p;

  UPDATE public.eatery_menu_items i SET price = (d->>2)::numeric, description = d->>4
    FROM jsonb_array_elements(v_menu) d
   WHERE i.partner_id = c_id AND i.name = d->>0 AND (i.price, i.description) IS DISTINCT FROM ((d->>2)::numeric, d->>4);
  UPDATE public.eatery_menu_items SET is_available = false
   WHERE partner_id = c_id AND name = c_hidden AND is_available;
  UPDATE public.eatery_partners SET menu_verified_on = c_date WHERE id = c_id AND menu_verified_on IS DISTINCT FROM c_date;

  SELECT md5(string_agg(to_jsonb(i)::text, ',' ORDER BY i.id)) INTO v_menu_got FROM public.eatery_menu_items i;
  IF v_menu_got IS DISTINCT FROM v_menu_want THEN RAISE EXCEPTION 'after: the menu is not today''s menu plus this file''s changes'; END IF;
  SELECT md5(string_agg(to_jsonb(o)::text, ',' ORDER BY o.id)) INTO v_opts_got FROM public.eatery_item_options o;
  IF v_opts_got IS DISTINCT FROM v_opts_want THEN RAISE EXCEPTION 'after: an option changed'; END IF;
  SELECT md5(string_agg((to_jsonb(p) - 'updated_at')::text, ',' ORDER BY p.id)) INTO v_part_got FROM public.eatery_partners p;
  IF v_part_got IS DISTINCT FROM v_part_want THEN RAISE EXCEPTION 'after: a partner row changed beyond crunchy-express menu_verified_on'; END IF;

  -- Live: anon (no JWT, no request headers) sees the result.
  SET LOCAL ROLE anon;
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.headers', '', true);
  SELECT count(*) FILTER (WHERE is_available), count(*) FILTER (WHERE NOT is_available AND name = c_hidden),
         count(*) FILTER (WHERE is_available AND name = ANY (c_pork) AND description LIKE '% (Domuz eti içerir.)')
    INTO v_anon_items, v_anon_hidden, v_anon_pork
    FROM public.eatery_menu_items WHERE partner_id = c_id;
  SELECT count(*) INTO v_anon_same FROM public.eatery_menu_items i JOIN jsonb_array_elements(v_menu) d
      ON i.name = d->>0 AND i.price = (d->>2)::numeric AND i.description = d->>4
   WHERE i.partner_id = c_id AND i.is_available;
  RESET ROLE;
  IF (v_anon_items, v_anon_hidden, v_anon_same, v_anon_pork) IS DISTINCT FROM (50, 1, 50, 2) THEN
    RAISE EXCEPTION 'anon reads % shown / % hidden dishes, % equal to the site, % with the pork note; expected 50 / 1 / 50 / 2', v_anon_items, v_anon_hidden, v_anon_same, v_anon_pork;
  END IF;

  RAISE NOTICE 'crunchy-express matches crunchyexpress.com: 50 dishes shown at the site''s prices and texts, Kids Box hidden, menu_verified_on %', c_date;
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
VALUES ('20261296_crunchy_express_menu_site_1216.sql', '1973870f24038c4bda908c359baebfac6f16b5dc77409fa1ed975023a2e87a49')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;
RESET ROLE;

-- ─── Verification after applying (read-only, run alone) ─────────────────────
--   Run supabase/verify_schema.sql QUERY 1: the 20261296_crunchy_express_menu_site_1216 row must read OK.
--
-- ─── Rollback (old prices and texts, Kids Box shown again, menu_verified_on back to 2026-11-22) ──
--   With v_menu above pasted in place of <v_menu>:
--   UPDATE public.eatery_menu_items i SET price = (d->>1)::numeric, description = d->>3 FROM jsonb_array_elements(<v_menu>) d
--    WHERE i.partner_id = 'bb9dad05-6bb0-4c1c-90fb-cb0a4ad68434' AND i.name = d->>0;
--   UPDATE public.eatery_menu_items SET is_available = true WHERE partner_id = 'bb9dad05-6bb0-4c1c-90fb-cb0a4ad68434' AND name = 'Crunchy Kids Box';
--   UPDATE public.eatery_partners SET menu_verified_on = DATE '2026-11-22' WHERE id = 'bb9dad05-6bb0-4c1c-90fb-cb0a4ad68434';
