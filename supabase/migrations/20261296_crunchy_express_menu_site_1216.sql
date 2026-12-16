-- ═══════════════════════════════════════════════════════════════════════════
-- 20261296 — Crunchy Express: match ADA's menu to crunchyexpress.com (2 burgers hidden, 3 ingredients reworded)
-- ═══════════════════════════════════════════════════════════════════════════
--
-- DATA ONLY: no schema, policy or grant change. Crunchy is LIVE and stays live; anon / guests / users read these rows the
-- moment this applies (asserted below).
--
-- SOURCE: https://crunchyexpress.com/menu, read in a real browser on 2026-12-16 (49 dishes; the site dates its menu 2026-11-25).
-- It replaces Yemeksepeti as the source of truth for this menu (Berke, 2026-12-16). menu_verified_on = 2026-12-16 rests on that read:
-- the 49 site dishes and prices below equal the live rows, and the pre-state asserts it again at apply time.
--
--   HIDDEN, never deleted   BBQ Smash Burger, Trüf Smash Burger (not on the site): is_available = false on the 2 dishes and on their
--                           15 options. The app drops an unavailable dish from the menu, the quiz and Home; create_eatery_order refuses it.
--   INGREDIENTS             Crunchy Burger         "coslow"                       → "lahana turşusu"
--                           Crunchy BBQ Chicken    "çıtır füme"                   → "füme et"
--                           Cheeseme               "eritilmiş kaşar peyniri sos"  → "eritilmiş cheddar sos"
--                           Only those words change; the rest of each description stays (Turkish only: the column has no translations).
--   REMOVAL OPTIONS         Crunchy Burger "coleslawsız" → "lahana turşusuz", Cheeseme "kaşar sossuz" → "cheddar sossuz", label in nine
--                           languages. UPDATE in place: the option id stays, so a held basket keeps working (20261136's rule). Crunchy
--                           BBQ never had a "füme" removal, so nothing changes there.
--   PRICES, HOURS           unchanged.
--
-- Pre-state (abort otherwise): 20261147, 20261224, 20261226 in the ledger; crunchy-express live; its 51 dishes are EXACTLY the 49 site
-- dishes at the site's prices + the 2 burgers; each description and option is the old or the new text.
-- Post-state: the expected menu, options and partner rows are computed BEFORE the writes (this file's changes applied on paper) and
-- compared by md5 with what the tables hold after them, over every partner, so any other change aborts. anon reads the result.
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
  c_hidden constant text[] := ARRAY['BBQ Smash Burger', 'Trüf Smash Burger'];
  c_date   constant date := DATE '2026-12-16';
  -- ADA dish name → price on crunchyexpress.com, 2026-12-16
  v_site constant jsonb := $s${
    "Crunchy Burger":620, "Crunchy BBQ Chicken Burger":650, "Pineapple Chicken Burger":650, "Nashville Tavuk Burger":650,
    "Truffle Chicken Burger":680, "Buffalo Chicken Burger":680, "Chipotle Chicken Burger":680, "Hot Honey Glazed Chicken Burger":680,
    "Cheeseme Chicken Burger":680, "TNT Chicken Burger":680,
    "Express Smash Burger":820, "Big Pork Smash Burger":890, "Jalapeño Drip Smash Burger":860, "Cypriot Smash Burger":850,
    "Crunchy Box":650, "Crunchy Box XL":870, "Crunchy Box XXL":1090, "Crunchy Kids Box":450,
    "Veggy Smash Burger":700, "Vegan Semi Smash Burger":750,
    "Crunchy Classic Nachos":490, "Buffalo Nachos":490, "Hot Honey Nachos":490,
    "Hot Dog Bacon Wrapped":490, "Trüf Mayonezli Hot Dog":490, "Barbekü Soslu Hot Dog":490,
    "Mozzarella Sticks (6 Adet)":300, "4'lü Mozzarella Sticks":220, "Acılı Soğan Halkası (8 Adet)":200, "Acılı Soğan Halkası (12 Adet)":280,
    "Patates Kızartması":170, "Hot Honey Glazed Halloumi":300, "Nashville Sticks (6 Adet)":340,
    "Crunchy Özel Sos":65, "Eritilmiş Peynir Sos":110, "Sweet Chili Sos":65, "Crunchy BBQ Sos":65, "Crunchy Buffalo Sos":65,
    "Crunchy Trüf Sos":70, "Crunchy Ranch Sos":65, "Crunchy Pineapple Sos":65, "Crunchy Hot Mayo":65, "Crunchy Coslow":70,
    "Nutella Smash":250,
    "Coca-Cola Zero Sugar (33 cl.)":70, "Coca-Cola (33 cl.)":70, "Fanta (33 cl.)":70, "Sprite (33 cl.)":70, "Fuse Tea (33 cl.)":70
  }$s$::jsonb;
  -- [dish, description before, description after]
  v_desc constant jsonb := $d$[
    ["Crunchy Burger",
     "3 parça tavuk şerit, burger peyniri, coslow, turşu, buzdağı marul, Crunchy özel sos. Patates kızartması ile",
     "3 parça tavuk şerit, burger peyniri, lahana turşusu, turşu, buzdağı marul, Crunchy özel sos. Patates kızartması ile"],
    ["Crunchy BBQ Chicken Burger",
     "3 parça tavuk şerit, burger peyniri, çıtır soğan, çıtır füme, barbekü soslu turşu. Patates kızartması ile",
     "3 parça tavuk şerit, burger peyniri, çıtır soğan, füme et, barbekü soslu turşu. Patates kızartması ile"],
    ["Cheeseme Chicken Burger",
     "3 adet tavuk tenders, eritilmiş kaşar peyniri sos, turşu, marul, ev yapımı mayonez. Patates kızartması ile",
     "3 adet tavuk tenders, eritilmiş cheddar sos, turşu, marul, ev yapımı mayonez. Patates kızartması ile"]
  ]$d$::jsonb;
  -- [dish, message_tr before, message_tr after, label_i18n after]
  v_opt constant jsonb := $o$[
    ["Crunchy Burger", "coleslawsız", "lahana turşusuz", {"English":"Pickled cabbage","Turkish":"Lahana turşusu","Arabic":"مخلل الكرنب","Russian":"Маринованная капуста","Greek":"Λάχανο τουρσί","French":"Chou mariné","Spanish":"Col encurtida","German":"Eingelegter Kohl","Persian":"ترشی کلم"}],
    ["Cheeseme Chicken Burger", "kaşar sossuz", "cheddar sossuz", {"English":"Cheddar cheese sauce","Turkish":"Cheddar sos","Arabic":"صلصة جبن تشيدر","Russian":"Соус из сыра чеддер","Greek":"Σάλτσα τυριού τσένταρ","French":"Sauce au cheddar","Spanish":"Salsa de queso cheddar","German":"Cheddar-Käsesauce","Persian":"سس پنیر چدار"}]
  ]$o$::jsonb;
  v_p public.eatery_partners%ROWTYPE;
  v_n int; v_bad text;
  v_menu_want text; v_menu_got text; v_opts_want text; v_opts_got text; v_part_want text; v_part_got text;
  v_anon_items int; v_anon_hidden int; v_anon_desc int; v_anon_opt int;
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

  -- The menu is the site's 49 dishes at the site's prices, plus the 2 burgers being hidden. Nothing missing, nothing extra.
  SELECT count(*) INTO v_n FROM jsonb_object_keys(v_site);
  IF v_n IS DISTINCT FROM 49 THEN RAISE EXCEPTION 'this file lists % site dishes, expected 49', v_n; END IF;
  SELECT string_agg(format('%s (site %s, ADA %s)', coalesce(s.key, i.name), coalesce(s.value, 'not listed'), coalesce(i.price::text, 'no row or price')), '; ')
    INTO v_bad
    FROM jsonb_each_text(v_site) s
    FULL JOIN (SELECT name, price, is_available FROM public.eatery_menu_items WHERE partner_id = c_id AND name <> ALL (c_hidden)) i ON i.name = s.key
   WHERE s.value::numeric IS DISTINCT FROM i.price OR i.is_available IS DISTINCT FROM true;
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'ADA differs from the site beyond this file: %. Nothing applied.', v_bad; END IF;
  SELECT count(*) INTO v_n FROM public.eatery_menu_items WHERE partner_id = c_id;
  IF v_n IS DISTINCT FROM 51 THEN RAISE EXCEPTION 'crunchy-express has % dishes, expected 51. Nothing applied.', v_n; END IF;
  SELECT count(DISTINCT name) INTO v_n FROM public.eatery_menu_items WHERE partner_id = c_id AND name = ANY (c_hidden);
  IF v_n IS DISTINCT FROM 2 THEN RAISE EXCEPTION '% of the 2 burgers to hide found. Nothing applied.', v_n; END IF;
  SELECT count(*) INTO v_n FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id
   WHERE i.partner_id = c_id AND i.name = ANY (c_hidden);
  IF v_n IS DISTINCT FROM 15 THEN RAISE EXCEPTION 'the 2 burgers have % options, expected 15. Nothing applied.', v_n; END IF;

  SELECT string_agg(d->>0, ', ') INTO v_bad FROM jsonb_array_elements(v_desc) d
   WHERE NOT EXISTS (SELECT 1 FROM public.eatery_menu_items i WHERE i.partner_id = c_id AND i.name = d->>0 AND i.description IN (d->>1, d->>2));
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'description is neither the old text nor the new one: %. Nothing applied.', v_bad; END IF;
  SELECT string_agg(t->>0, ', ') INTO v_bad FROM jsonb_array_elements(v_opt) t
   WHERE (SELECT count(*) FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id
           WHERE i.partner_id = c_id AND i.name = t->>0 AND o.kind = 'remove' AND o.is_available AND o.message_tr IN (t->>1, t->>2)) IS DISTINCT FROM 1;
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'removal option not found exactly once: %. Nothing applied.', v_bad; END IF;

  -- What the tables must hold afterwards: today's rows with only this file's changes applied.
  SELECT md5(string_agg((to_jsonb(i) || jsonb_build_object(
             'is_available', i.is_available AND NOT (i.partner_id = c_id AND i.name = ANY (c_hidden)),
             'description', coalesce((SELECT d->>2 FROM jsonb_array_elements(v_desc) d WHERE i.partner_id = c_id AND d->>0 = i.name), i.description)))::text, ',' ORDER BY i.id))
    INTO v_menu_want FROM public.eatery_menu_items i;
  SELECT md5(string_agg((to_jsonb(o)
             || jsonb_build_object('is_available', o.is_available AND NOT (i.partner_id = c_id AND i.name = ANY (c_hidden)))
             || coalesce((SELECT jsonb_build_object('message_tr', t->>2, 'label_i18n', t->3) FROM jsonb_array_elements(v_opt) t
                           WHERE i.partner_id = c_id AND t->>0 = i.name AND o.kind = 'remove' AND o.message_tr IN (t->>1, t->>2)), '{}'::jsonb))::text, ',' ORDER BY o.id))
    INTO v_opts_want FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id;
  SELECT md5(string_agg(((to_jsonb(p) - 'updated_at') || CASE WHEN p.id = c_id THEN jsonb_build_object('menu_verified_on', c_date) ELSE '{}'::jsonb END)::text, ',' ORDER BY p.id))
    INTO v_part_want FROM public.eatery_partners p;

  UPDATE public.eatery_menu_items SET is_available = false
   WHERE partner_id = c_id AND name = ANY (c_hidden) AND is_available;
  UPDATE public.eatery_item_options o SET is_available = false
    FROM public.eatery_menu_items i
   WHERE i.id = o.item_id AND i.partner_id = c_id AND i.name = ANY (c_hidden) AND o.is_available;
  UPDATE public.eatery_menu_items i SET description = d->>2
    FROM jsonb_array_elements(v_desc) d
   WHERE i.partner_id = c_id AND i.name = d->>0 AND i.description IS DISTINCT FROM d->>2;
  UPDATE public.eatery_item_options o SET message_tr = t->>2, label_i18n = t->3
    FROM jsonb_array_elements(v_opt) t, public.eatery_menu_items i
   WHERE i.id = o.item_id AND i.partner_id = c_id AND i.name = t->>0 AND o.kind = 'remove' AND o.message_tr IN (t->>1, t->>2)
     AND (o.message_tr, o.label_i18n) IS DISTINCT FROM (t->>2, t->3);
  UPDATE public.eatery_partners SET menu_verified_on = c_date WHERE id = c_id AND menu_verified_on IS DISTINCT FROM c_date;

  SELECT md5(string_agg(to_jsonb(i)::text, ',' ORDER BY i.id)) INTO v_menu_got FROM public.eatery_menu_items i;
  IF v_menu_got IS DISTINCT FROM v_menu_want THEN RAISE EXCEPTION 'after: the menu is not today''s menu plus this file''s changes'; END IF;
  SELECT md5(string_agg(to_jsonb(o)::text, ',' ORDER BY o.id)) INTO v_opts_got FROM public.eatery_item_options o;
  IF v_opts_got IS DISTINCT FROM v_opts_want THEN RAISE EXCEPTION 'after: the options are not today''s options plus this file''s changes'; END IF;
  SELECT md5(string_agg((to_jsonb(p) - 'updated_at')::text, ',' ORDER BY p.id)) INTO v_part_got FROM public.eatery_partners p;
  IF v_part_got IS DISTINCT FROM v_part_want THEN RAISE EXCEPTION 'after: a partner row changed beyond crunchy-express menu_verified_on'; END IF;

  -- Live: anon (no JWT, no request headers) sees the result.
  SET LOCAL ROLE anon;
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.headers', '', true);
  SELECT count(*) FILTER (WHERE is_available), count(*) FILTER (WHERE NOT is_available AND name = ANY (c_hidden)) INTO v_anon_items, v_anon_hidden
    FROM public.eatery_menu_items WHERE partner_id = c_id;
  SELECT count(*) INTO v_anon_desc FROM public.eatery_menu_items i JOIN jsonb_array_elements(v_desc) d ON i.name = d->>0 AND i.description = d->>2
   WHERE i.partner_id = c_id;
  SELECT count(*) INTO v_anon_opt FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id
    JOIN jsonb_array_elements(v_opt) t ON i.name = t->>0 AND o.message_tr = t->>2 AND o.label_i18n = t->3
   WHERE i.partner_id = c_id AND o.is_available;
  RESET ROLE;
  IF (v_anon_items, v_anon_hidden, v_anon_desc, v_anon_opt) IS DISTINCT FROM (49, 2, 3, 2) THEN
    RAISE EXCEPTION 'anon reads % shown / % hidden dishes, % descriptions, % options; expected 49 / 2 / 3 / 2', v_anon_items, v_anon_hidden, v_anon_desc, v_anon_opt;
  END IF;

  RAISE NOTICE 'crunchy-express matches crunchyexpress.com: 49 dishes shown, 2 hidden with 15 options, 3 descriptions, 2 removal options, menu_verified_on %', c_date;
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
VALUES ('20261296_crunchy_express_menu_site_1216.sql', '014e5f06b862992088f940458f07e67f24af4045a09efb5bbb3076e615b8c86b')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;
RESET ROLE;

-- ─── Verification after applying (read-only, run alone) ─────────────────────
--   Run supabase/verify_schema.sql QUERY 1: the 20261296_crunchy_express_menu_site_1216 row must read OK.
--
-- ─── Rollback (shows the 2 burgers again, restores the words; menu_verified_on back to 2026-11-22) ──
--   UPDATE public.eatery_menu_items SET is_available = true
--    WHERE partner_id = 'bb9dad05-6bb0-4c1c-90fb-cb0a4ad68434' AND name IN ('BBQ Smash Burger', 'Trüf Smash Burger');
--   UPDATE public.eatery_item_options SET is_available = true WHERE item_id IN (SELECT id FROM public.eatery_menu_items
--    WHERE partner_id = 'bb9dad05-6bb0-4c1c-90fb-cb0a4ad68434' AND name IN ('BBQ Smash Burger', 'Trüf Smash Burger'));
--   Descriptions: the "before" strings of v_desc. Options: message_tr back to 'coleslawsız' / 'kaşar sossuz' with the labels of 20261136.
--   UPDATE public.eatery_partners SET menu_verified_on = DATE '2026-11-22' WHERE id = 'bb9dad05-6bb0-4c1c-90fb-cb0a4ad68434';
