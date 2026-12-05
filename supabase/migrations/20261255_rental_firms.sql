-- ═══════════════════════════════════════════════════════════════════════════
-- 20261255 — Araç Kiralama: rental firms (profile columns, private ops, admin RPCs, counted taps)
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Slice 1 of Araç Kiralama (Berke, GO 2026-12-03). Builds on 20261254 (rental-only RLS). Contents:
--   1. public.dealers: the firm page columns (profile text per language, airport delivery, desk languages, minimum
--      days / age / licence years, deposit / excess, currency, payment methods, sort_rank, is_founding, is_demo) with
--      CHECKs; dealers_demo_never_active (a demo firm can never be live). Empty = hidden in the app (partner rule).
--   2. public.vehicles: seats, season_rates (a base daily price stays in price_per_day).
--   3. private.rental_firm_ops: the business side of a firm (partner number, kind, approval, signing date, the
--      WRITE-ONCE listing_start_date, notes). No client privilege at all; reached only through the admin RPCs.
--      Slice 1 NEVER stamps listing_start_date (the launch stamp is Slice 2).
--   4. Admin RPCs (SECURITY DEFINER, admin + not-a-guest only): admin_rental_firms, admin_rental_upsert_firm,
--      admin_rental_upsert_car, admin_rental_remove_car, admin_rental_set_approval, admin_rental_set_live.
--      public.rental_partner_dealer(partner_no): service_role only (photo import resolves "partner #N" to a dealer id).
--   5. contact_events: actions page_view / request_whatsapp / qr_scan; vehicle_id; RESTRICTIVE INSERT ce_cars_live_only.
--
-- WHO CAN READ / WRITE AFTER THIS FILE
--   public.dealers (new columns): everyone can READ the new columns (anon, guests, signed in, Preview), through the same
--     rows the existing policies already allow (active rental firms; Preview also unpublished rental firms; admins all).
--     Nobody but the admin functions below (and service_role) can WRITE them: no INSERT/UPDATE grant on any dealers or
--     vehicles column was added. consent_date / consent_note stay unreadable by every client (20261186), admin_rental_firms
--     leaves them out too.
--   public.vehicles (seats, season_rates): readable like the other listing columns (same row rules); not writable by any
--     client.
--   private.rental_firm_ops + its sequence: NO privilege for anon, authenticated or PUBLIC, RLS on with 0 policies. Only the
--     functions below (owner postgres) reach it.
--   Admin functions: EXECUTE for authenticated only (not anon, not PUBLIC); each refuses at its first statement unless
--     public.is_admin() AND NOT is_anonymous_session(). A guest, a normal user and a signed-out caller all get NOT_ADMIN.
--     They write as postgres, so vehicles_guard (which branches on current_user) lets them through and 20261254's
--     "private posting paused" policy (anon/authenticated only) never applies to them. Every car they write is
--     intent 'rent', source 'dealer', owner_id NULL, status 'active'.
--     admin_rental_upsert_firm never writes is_active; admin_rental_set_live is the only path that does, and it refuses a
--     firm that is not approved (NOT_APPROVED), is a demo (IS_DEMO), has neither a phone nor a WhatsApp
--     number (NO_CONTACT: a live firm page with no way to reach the firm is a dead end for renters) or has no active
--     photographed car (NO_CARS), checked in that order.
--     admin_rental_set_approval moving a firm OUT of 'approved' also switches it off (a firm that withdrew must not stay
--     on screen).
--   public.rental_partner_dealer(int): EXECUTE service_role only.
--   contact_events (INSERT, restrictive ce_cars_live_only, anon + authenticated): a row with module <> 'cars' is exactly
--     as before. A 'cars' row is accepted only if the request does NOT carry the ADA Preview key (is_previewer() is
--     false: Preview taps are never counted), the action is page_view / call / request_whatsapp (a client can never write
--     qr_scan), and the firm is live: it exists, is_active, is_rental_company, NOT is_demo, and a given vehicle_id belongs
--     to that firm. vehicle_id may only be set on a 'cars' row (CHECK). SELECT stays admin-only; UPDATE/DELETE nobody.
--   ⚠ This puts public.is_previewer() in an INSERT policy. The 20261120 contract ("is_previewer() only in SELECT policies")
--     is changed on purpose (Berke, answer 7, 2026-12-03): Preview taps are excluded IN THE DATABASE. The verify_schema 1120
--     reuse-contract token is retired and re-owned by this file (count 9: the eight SELECT policies + exactly this one INSERT
--     policy, negated).
--
-- Reversible: DROP the new policy / functions / table / columns (rollback at the foot). Re-runnable only before the
-- ledger records it (every ADD COLUMN is plain; a pre-state block refuses otherwise).
--
-- Apply: with 20261254, one run: gh workflow run supabase-migrate -f files="20261254_rental_only.sql 20261255_rental_firms.sql"
-- (dry first, then -f apply=true after Berke's go). No user totals, ids or firm names appear in any message below.
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- Both tables up front, vehicles first (a client query holds vehicles and reaches dealers through the RLS subquery).
LOCK TABLE public.vehicles, public.dealers IN ACCESS EXCLUSIVE MODE;

-- ─── Pre-state ──────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_live  text[];
  v_want  text[] := ARRAY['book','call','call_secondary','email','facebook','instagram','maps','menu',
                          'order_website','order_whatsapp','route_complete','website','whatsapp'];
  v_def   text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261254_rental_only.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261254_rental_only.sql is not recorded (apply it first / in the same run). Nothing applied.';
  END IF;
  IF (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'dealers') <> 15 THEN
    RAISE EXCEPTION 'REFUSING: dealers does not have the 15 columns of 20261165 + 20261186; the column grant below would hide or expose a column nobody reviewed. Nothing applied.';
  END IF;
  IF (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'vehicles') <> 34 THEN
    RAISE EXCEPTION 'REFUSING: vehicles does not have its 34 columns. Nothing applied.';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'contact_events' AND column_name = 'vehicle_id') THEN
    RAISE EXCEPTION 'REFUSING: contact_events.vehicle_id already exists. Nothing applied.';
  END IF;
  SELECT pg_get_constraintdef(oid) INTO v_def FROM pg_constraint
   WHERE conrelid = to_regclass('public.contact_events') AND conname = 'contact_events_action_check';
  IF v_def IS NULL THEN RAISE EXCEPTION 'REFUSING: contact_events_action_check does not exist. Nothing applied.'; END IF;
  SELECT coalesce(array_agg(DISTINCT m[1] ORDER BY m[1]), ARRAY[]::text[]) INTO v_live
    FROM regexp_matches(v_def, '''([a-z_]+)''::text', 'g') AS m;
  IF v_live IS DISTINCT FROM v_want THEN
    RAISE EXCEPTION 'REFUSING: the live action CHECK is % — expected the 13 of 20261157 %. Rebuild this file from the live definition. Nothing applied.', v_live, v_want;
  END IF;
  IF position('''cars''' IN coalesce((SELECT pg_get_constraintdef(oid) FROM pg_constraint
        WHERE conrelid = to_regclass('public.contact_events') AND conname = 'contact_events_module_check'), '')) = 0 THEN
    RAISE EXCEPTION 'REFUSING: contact_events_module_check does not accept cars. Nothing applied.';
  END IF;
  IF (SELECT array_agg(policyname::text ORDER BY policyname) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'contact_events')
     IS DISTINCT FROM ARRAY['ce_insert_public','ce_no_delete','ce_no_update','ce_select_admin'] THEN
    RAISE EXCEPTION 'REFUSING: contact_events has an unexpected policy set. Nothing applied.';
  END IF;
  IF to_regclass('private.rental_firm_ops') IS NOT NULL THEN
    RAISE EXCEPTION 'REFUSING: private.rental_firm_ops already exists. Nothing applied.';
  END IF;
END $$;

-- ─── 1. CHECK helpers (IMMUTABLE; no client EXECUTE; precedent eatery_option_label_valid) ───
-- Why functions and not inline expressions: the CHECK then renders as CHECK (fn(col)) on every Postgres major.
CREATE OR REPLACE FUNCTION public.rental_profile_i18n_valid(j jsonb)
  RETURNS boolean
  LANGUAGE sql
  IMMUTABLE
  SET search_path = ''
AS $fn$
  SELECT COALESCE(
    CASE WHEN pg_catalog.jsonb_typeof(j) IS DISTINCT FROM 'object' THEN false
         WHEN (j - ARRAY['English','Turkish','Arabic','Russian','Greek','French','Spanish','German','Persian']) <> '{}'::pg_catalog.jsonb THEN false
         ELSE NOT EXISTS (
           SELECT 1 FROM pg_catalog.jsonb_each(j) AS l(lang, body)
            WHERE CASE WHEN pg_catalog.jsonb_typeof(l.body) <> 'object' THEN true
                       WHEN (l.body - ARRAY['description','pickup_points','hours','long_term_note','student_note','deposit_note',
                                            'insurance_note','extras','drive_area','ada_offer','ada_offer_claim']) <> '{}'::pg_catalog.jsonb THEN true
                       ELSE EXISTS (SELECT 1 FROM pg_catalog.jsonb_each(l.body) AS f(k, v)
                                     WHERE pg_catalog.jsonb_typeof(f.v) <> 'string'
                                        OR pg_catalog.btrim(f.v #>> '{}') = ''
                                        OR pg_catalog.char_length(f.v #>> '{}') > 2000) END)
    END, false)
$fn$;

CREATE OR REPLACE FUNCTION public.rental_season_rates_valid(j jsonb)
  RETURNS boolean
  LANGUAGE sql
  IMMUTABLE
  SET search_path = ''
AS $fn$
  SELECT COALESCE(
    CASE WHEN pg_catalog.jsonb_typeof(j) IS DISTINCT FROM 'array' THEN false
         WHEN pg_catalog.jsonb_array_length(j) > 6 THEN false
         ELSE NOT EXISTS (
           SELECT 1 FROM pg_catalog.jsonb_array_elements(j) AS e(x)
            WHERE NOT (CASE WHEN pg_catalog.jsonb_typeof(e.x) <> 'object' THEN false
                            WHEN NOT (e.x ?& ARRAY['from','to','price_per_day']) THEN false
                            WHEN (e.x - ARRAY['from','to','price_per_day']) <> '{}'::pg_catalog.jsonb THEN false
                            WHEN pg_catalog.jsonb_typeof(e.x -> 'from') <> 'string' OR pg_catalog.jsonb_typeof(e.x -> 'to') <> 'string'
                              OR pg_catalog.jsonb_typeof(e.x -> 'price_per_day') <> 'number' THEN false
                            ELSE (e.x ->> 'from') ~ '^((0[13578]|1[02])-(0[1-9]|[12][0-9]|3[01])|(0[469]|11)-(0[1-9]|[12][0-9]|30)|02-(0[1-9]|[12][0-9]))$'
                             AND (e.x ->> 'to')   ~ '^((0[13578]|1[02])-(0[1-9]|[12][0-9]|3[01])|(0[469]|11)-(0[1-9]|[12][0-9]|30)|02-(0[1-9]|[12][0-9]))$'
                             AND (e.x ->> 'price_per_day')::numeric > 0 AND (e.x ->> 'price_per_day')::numeric <= 1000000 END))
    END, false)
$fn$;

CREATE OR REPLACE FUNCTION public.rental_desk_languages_valid(a text[])
  RETURNS boolean
  LANGUAGE sql
  IMMUTABLE
  SET search_path = ''
AS $fn$
  SELECT COALESCE(
    pg_catalog.cardinality(a) BETWEEN 1 AND 12
    AND NOT EXISTS (SELECT 1 FROM pg_catalog.unnest(a) AS e(x)
                     WHERE e.x IS NULL OR e.x !~ '^[A-Z][A-Za-z]+( [A-Z][A-Za-z]+)*$' OR pg_catalog.char_length(e.x) NOT BETWEEN 3 AND 40),
    false)
$fn$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.rental_profile_i18n_valid(jsonb)','public.rental_season_rates_valid(jsonb)','public.rental_desk_languages_valid(text[])'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $$;
-- A CHECK function runs with the privileges of the role that writes the row. vehicles.season_rates is checked on EVERY update of a
-- vehicles row, and an owner (authenticated) still edits their own private listing, so authenticated needs EXECUTE on this one helper
-- (found by test-rental-sql.mjs: without it every owner edit fails with "permission denied for function"). It is a pure validator
-- of its argument: it reads no table and reveals nothing. The two dealers helpers stay service_role only: no client writes dealers.
GRANT EXECUTE ON FUNCTION public.rental_season_rates_valid(jsonb) TO authenticated;
COMMENT ON FUNCTION public.is_previewer() IS
  'true when the request carries the ADA Preview app key (x-ada-preview-key, SHA-256 in private.preview_key_hashes). Use ONLY in SELECT policies, ALWAYS paired with an unpublished restriction (NOT is_active); never in a write policy, never alone. ONE exception, on purpose (Berke, answer 7, 2026-12-03): the RESTRICTIVE INSERT policy ce_cars_live_only on contact_events uses NOT is_previewer(), so Preview taps are never counted. Contract count: 8 SELECT policies + that one INSERT = 9. 20261120, 20261255.';
COMMENT ON FUNCTION public.rental_profile_i18n_valid(jsonb) IS
  'CHECK helper for dealers.profile_i18n: an object whose keys are among the nine full-English-name languages, each an object of the eleven firm text fields, each value a non-blank string of at most 2000 characters. IMMUTABLE; no client EXECUTE. 20261255.';
COMMENT ON FUNCTION public.rental_season_rates_valid(jsonb) IS
  'CHECK helper for vehicles.season_rates: an array of at most 6 objects {from MM-DD, to MM-DD, price_per_day > 0}. IMMUTABLE; EXECUTE for authenticated + service_role (the CHECK runs as the writing role; see the grant). 20261255.';
COMMENT ON FUNCTION public.rental_desk_languages_valid(text[]) IS
  'CHECK helper for dealers.desk_languages: 1 to 12 full English language names (capitalised, 3 to 40 characters), so an ISO code never passes. IMMUTABLE; no client EXECUTE. 20261255.';

-- ─── 2. dealers: the firm page columns ──────────────────────────────────────
ALTER TABLE public.dealers
  ADD COLUMN profile_i18n       jsonb         NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN airport_delivery   boolean,
  ADD COLUMN airport_fee        numeric(10,2),
  ADD COLUMN desk_languages     text[],
  ADD COLUMN min_days           smallint,
  ADD COLUMN min_age            smallint,
  ADD COLUMN min_licence_years  smallint,
  ADD COLUMN deposit_amount     numeric(10,2),
  ADD COLUMN excess_amount      numeric(10,2),
  ADD COLUMN currency           text,
  ADD COLUMN payment_methods    text[],
  ADD COLUMN sort_rank          smallint      NOT NULL DEFAULT 100,
  ADD COLUMN is_founding        boolean       NOT NULL DEFAULT false,
  ADD COLUMN is_demo            boolean       NOT NULL DEFAULT false;

ALTER TABLE public.dealers
  ADD CONSTRAINT dealers_profile_i18n_check     CHECK (public.rental_profile_i18n_valid(profile_i18n)),
  ADD CONSTRAINT dealers_airport_fee_check      CHECK (airport_fee IS NULL OR airport_fee >= 0),
  ADD CONSTRAINT dealers_desk_languages_check   CHECK (desk_languages IS NULL OR public.rental_desk_languages_valid(desk_languages)),
  ADD CONSTRAINT dealers_min_days_check         CHECK (min_days IS NULL OR min_days BETWEEN 1 AND 365),
  ADD CONSTRAINT dealers_min_age_check          CHECK (min_age IS NULL OR min_age BETWEEN 16 AND 99),
  ADD CONSTRAINT dealers_min_licence_years_check CHECK (min_licence_years IS NULL OR min_licence_years BETWEEN 0 AND 50),
  ADD CONSTRAINT dealers_deposit_amount_check   CHECK (deposit_amount IS NULL OR deposit_amount >= 0),
  ADD CONSTRAINT dealers_excess_amount_check    CHECK (excess_amount IS NULL OR excess_amount >= 0),
  ADD CONSTRAINT dealers_currency_check         CHECK (currency IS NULL OR currency IN ('GBP', 'TRY', 'EUR', 'USD')),
  ADD CONSTRAINT dealers_payment_methods_check  CHECK (payment_methods IS NULL OR payment_methods <@ ARRAY['cash','card','bank_transfer','online']::text[]),
  ADD CONSTRAINT dealers_sort_rank_check        CHECK (sort_rank BETWEEN 0 AND 10000),
  ADD CONSTRAINT dealers_demo_never_active      CHECK (NOT (is_demo AND is_active));

COMMENT ON COLUMN public.dealers.profile_i18n IS 'Firm free text per language (full English names), fields description, pickup_points, hours, long_term_note, student_note, deposit_note, insurance_note, extras, drive_area, ada_offer, ada_offer_claim. Turkish is the source; empty = hidden in the app. 20261255.';
COMMENT ON COLUMN public.dealers.desk_languages IS 'Any language the firm serves, full English names (never ISO codes). 20261255.';
COMMENT ON COLUMN public.dealers.is_demo IS 'A fictional Preview firm. dealers_demo_never_active: it can never be is_active, so it is never counted and never in production. 20261255.';
COMMENT ON COLUMN public.dealers.sort_rank IS 'List order, ascending; 100 = default. 20261255.';
COMMENT ON COLUMN public.dealers.is_founding IS 'Founding-partner badge. 20261255.';

-- Clients read every new column (the dealers column grant of 20261186 names its columns, so a new column needs its own).
GRANT SELECT (profile_i18n, airport_delivery, airport_fee, desk_languages, min_days, min_age, min_licence_years,
              deposit_amount, excess_amount, currency, payment_methods, sort_rank, is_founding, is_demo)
  ON public.dealers TO anon, authenticated;

-- ─── 3. vehicles: seats, season_rates ───────────────────────────────────────
ALTER TABLE public.vehicles
  ADD COLUMN seats        smallint,
  ADD COLUMN season_rates jsonb;
ALTER TABLE public.vehicles
  ADD CONSTRAINT vehicles_seats_check        CHECK (seats IS NULL OR seats BETWEEN 2 AND 20),
  ADD CONSTRAINT vehicles_season_rates_check CHECK (season_rates IS NULL OR public.rental_season_rates_valid(season_rates));
COMMENT ON COLUMN public.vehicles.seats IS 'Seat count of a rental car (2 to 20); NULL = not given. 20261255.';
COMMENT ON COLUMN public.vehicles.season_rates IS 'Seasonal daily prices: array of {from MM-DD, to MM-DD, price_per_day}, at most 6; price_per_day stays the base price. 20261255.';
GRANT SELECT (seats, season_rates) ON public.vehicles TO anon, authenticated;

-- ─── 4. private.rental_firm_ops ─────────────────────────────────────────────
CREATE SEQUENCE private.rental_partner_no_seq AS integer MINVALUE 1 START 1;
REVOKE ALL ON SEQUENCE private.rental_partner_no_seq FROM PUBLIC, anon, authenticated;

CREATE TABLE private.rental_firm_ops (
  dealer_id          uuid        NOT NULL,
  partner_no         integer,
  kind               text        NOT NULL DEFAULT 'c',
  approval_state     text        NOT NULL DEFAULT 'draft',
  signed_at          date,
  listing_start_date date,
  notes              text,
  next_car_no        integer     NOT NULL DEFAULT 1,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rental_firm_ops_pkey PRIMARY KEY (dealer_id),
  CONSTRAINT rental_firm_ops_dealer_fkey FOREIGN KEY (dealer_id) REFERENCES public.dealers(id) ON DELETE CASCADE,
  CONSTRAINT rental_firm_ops_partner_no_key UNIQUE (partner_no),
  CONSTRAINT rental_firm_ops_partner_no_check CHECK (partner_no IS NULL OR partner_no > 0),
  CONSTRAINT rental_firm_ops_kind_check CHECK (kind IN ('a', 'b', 'c')),
  CONSTRAINT rental_firm_ops_approval_check CHECK (approval_state IN ('draft', 'shown', 'approved', 'withdrawn')),
  CONSTRAINT rental_firm_ops_notes_check CHECK (notes IS NULL OR char_length(notes) <= 4000),
  CONSTRAINT rental_firm_ops_next_car_no_check CHECK (next_car_no >= 1)
);
ALTER TABLE private.rental_firm_ops ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.rental_firm_ops FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE private.rental_firm_ops IS
  'Business side of a rental firm: partner number (from a sequence, never reused; NULL for demo firms), kind a/b/c, approval_state, signed_at, the write-once listing_start_date, notes, the per-firm car counter. No privilege for anon / authenticated; RLS on, no policy; reached only through the admin_rental_* functions. 20261255.';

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
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END
$fn$;
ALTER FUNCTION private.rental_firm_ops_guard() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.rental_firm_ops_guard() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER rental_firm_ops_guard BEFORE INSERT OR UPDATE ON private.rental_firm_ops
  FOR EACH ROW EXECUTE FUNCTION private.rental_firm_ops_guard();

-- ─── 5. Private helpers for the admin functions ─────────────────────────────
CREATE OR REPLACE FUNCTION private.rental_json_text_array(j jsonb)
  RETURNS text[]
  LANGUAGE plpgsql
  IMMUTABLE
  SET search_path = ''
AS $fn$
DECLARE r text[];
BEGIN
  IF j IS NULL OR pg_catalog.jsonb_typeof(j) = 'null' THEN RETURN NULL; END IF;
  IF pg_catalog.jsonb_typeof(j) <> 'array' THEN RAISE EXCEPTION 'BAD_INPUT' USING ERRCODE = '22023'; END IF;
  SELECT pg_catalog.array_agg(e.x ORDER BY e.n) INTO r FROM pg_catalog.jsonb_array_elements_text(j) WITH ORDINALITY AS e(x, n);
  RETURN r;
END
$fn$;
ALTER FUNCTION private.rental_json_text_array(jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.rental_json_text_array(jsonb) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.rental_ops_ensure(p_dealer uuid)
  RETURNS void
  LANGUAGE plpgsql
  SET search_path = ''
AS $fn$
DECLARE v_demo boolean;
BEGIN
  SELECT d.is_demo INTO v_demo FROM public.dealers d WHERE d.id = p_dealer AND d.is_rental_company;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_A_RENTAL_FIRM' USING ERRCODE = 'P0001'; END IF;
  INSERT INTO private.rental_firm_ops (dealer_id, partner_no)
  VALUES (p_dealer, CASE WHEN v_demo THEN NULL ELSE pg_catalog.nextval('private.rental_partner_no_seq')::integer END)
  ON CONFLICT (dealer_id) DO NOTHING;
END
$fn$;
ALTER FUNCTION private.rental_ops_ensure(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.rental_ops_ensure(uuid) FROM PUBLIC, anon, authenticated;

-- A firm is "countable" (its taps are written to contact_events) only while it is live: active, rental, not a demo; and a
-- given vehicle must be one of its own. Called from the restrictive INSERT policy as the tapping role, so DEFINER.
CREATE OR REPLACE FUNCTION private.rental_firm_countable(p_dealer uuid, p_vehicle uuid)
  RETURNS boolean
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
  SELECT EXISTS (
    SELECT 1 FROM public.dealers d
     WHERE d.id = p_dealer AND d.is_active AND d.is_rental_company AND NOT d.is_demo
       AND (p_vehicle IS NULL OR EXISTS (SELECT 1 FROM public.vehicles v WHERE v.id = p_vehicle AND v.dealer_id = d.id)))
$fn$;
ALTER FUNCTION private.rental_firm_countable(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.rental_firm_countable(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.rental_firm_countable(uuid, uuid) TO anon, authenticated;
COMMENT ON FUNCTION private.rental_firm_countable(uuid, uuid) IS
  'true when the dealer exists, is_active, is_rental_company and NOT is_demo, and vehicle (if given) belongs to it. Used by ce_cars_live_only; returns one boolean, reveals nothing else. 20261255.';

-- ─── 6. Admin functions ─────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.admin_rental_firms()
  RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
BEGIN
  IF NOT public.is_admin() OR public.is_anonymous_session() THEN
    RAISE EXCEPTION 'NOT_ADMIN' USING ERRCODE = '42501';
  END IF;
  RETURN COALESCE((
    SELECT pg_catalog.jsonb_agg(f.j ORDER BY f.sort_rank, f.partner_no NULLS LAST, f.name)
      FROM (
        SELECT d.sort_rank, o.partner_no, d.name,
               (pg_catalog.to_jsonb(d) - 'consent_date' - 'consent_note')
               || pg_catalog.jsonb_build_object(
                    'ops', pg_catalog.jsonb_build_object('partner_no', o.partner_no, 'kind', o.kind, 'approval_state', o.approval_state,
                                                         'signed_at', o.signed_at, 'listing_start_date', o.listing_start_date, 'notes', o.notes),
                    'cars', COALESCE((
                      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                               'id', v.id, 'external_id', v.external_id, 'make', v.make, 'model', v.model, 'year', v.year,
                               'gearbox', v.gearbox, 'fuel', v.fuel, 'seats', v.seats, 'price_per_day', v.price_per_day,
                               'currency', v.currency, 'season_rates', v.season_rates, 'status', v.status,
                               'photo_count', (SELECT pg_catalog.count(*) FROM public.vehicle_images i WHERE i.vehicle_id = v.id))
                             ORDER BY v.created_at, v.id)
                        FROM public.vehicles v WHERE v.dealer_id = d.id AND v.source = 'dealer' AND v.intent = 'rent'), '[]'::pg_catalog.jsonb)) AS j
          FROM public.dealers d LEFT JOIN private.rental_firm_ops o ON o.dealer_id = d.id
         WHERE d.is_rental_company) f), '[]'::pg_catalog.jsonb);
END
$fn$;

CREATE OR REPLACE FUNCTION public.admin_rental_upsert_firm(p jsonb)
  RETURNS uuid
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
DECLARE
  v_allowed text[] := ARRAY['id','name','logo_path','phone','whatsapp','region','area','website','profile_i18n','airport_delivery',
                            'airport_fee','desk_languages','min_days','min_age','min_licence_years','deposit_amount','excess_amount',
                            'currency','payment_methods','sort_rank','is_founding','is_demo','kind','signed_at','notes'];
  v_key  text;
  v_id   uuid;
  v_demo boolean;
  v_no   integer;
  v_cur  public.dealers%ROWTYPE;
BEGIN
  IF NOT public.is_admin() OR public.is_anonymous_session() THEN
    RAISE EXCEPTION 'NOT_ADMIN' USING ERRCODE = '42501';
  END IF;
  IF p IS NULL OR pg_catalog.jsonb_typeof(p) <> 'object' THEN RAISE EXCEPTION 'BAD_INPUT' USING ERRCODE = '22023'; END IF;
  FOR v_key IN SELECT k FROM pg_catalog.jsonb_object_keys(p) AS k LOOP
    IF v_key <> ALL (v_allowed) THEN RAISE EXCEPTION 'UNKNOWN_FIELD: %', v_key USING ERRCODE = '22023'; END IF;
  END LOOP;
  v_id := NULLIF(p ->> 'id', '')::uuid;

  IF v_id IS NULL THEN
    IF COALESCE(pg_catalog.btrim(p ->> 'name'), '') = '' THEN RAISE EXCEPTION 'NAME_REQUIRED' USING ERRCODE = '22023'; END IF;
    v_demo := COALESCE((p ->> 'is_demo')::boolean, false);
    IF NOT v_demo THEN v_no := pg_catalog.nextval('private.rental_partner_no_seq')::integer; END IF;
    INSERT INTO public.dealers (slug, name, logo_path, phone, whatsapp, region, area, website, is_rental_company, is_active,
                                profile_i18n, airport_delivery, airport_fee, desk_languages, min_days, min_age, min_licence_years,
                                deposit_amount, excess_amount, currency, payment_methods, sort_rank, is_founding, is_demo)
    VALUES (CASE WHEN v_demo THEN 'demo-' || pg_catalog.substr(pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', ''), 1, 8)
                 ELSE 'partner-' || v_no::text END,
            p ->> 'name', p ->> 'logo_path', p ->> 'phone', p ->> 'whatsapp', p ->> 'region', p ->> 'area', p ->> 'website', true, false,
            COALESCE(p -> 'profile_i18n', '{}'::pg_catalog.jsonb), (p ->> 'airport_delivery')::boolean, (p ->> 'airport_fee')::numeric,
            private.rental_json_text_array(p -> 'desk_languages'), (p ->> 'min_days')::smallint, (p ->> 'min_age')::smallint,
            (p ->> 'min_licence_years')::smallint, (p ->> 'deposit_amount')::numeric, (p ->> 'excess_amount')::numeric, p ->> 'currency',
            private.rental_json_text_array(p -> 'payment_methods'), COALESCE((p ->> 'sort_rank')::smallint, 100),
            COALESCE((p ->> 'is_founding')::boolean, false), v_demo)
    RETURNING id INTO v_id;
    INSERT INTO private.rental_firm_ops (dealer_id, partner_no, kind, signed_at, notes)
    VALUES (v_id, v_no, COALESCE(p ->> 'kind', 'c'), (p ->> 'signed_at')::date, p ->> 'notes');
    RETURN v_id;
  END IF;

  SELECT * INTO v_cur FROM public.dealers d WHERE d.id = v_id AND d.is_rental_company FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_A_RENTAL_FIRM' USING ERRCODE = 'P0001'; END IF;
  IF p ? 'is_demo' AND (p ->> 'is_demo')::boolean IS DISTINCT FROM v_cur.is_demo THEN
    RAISE EXCEPTION 'IS_DEMO_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.dealers d SET
    name              = CASE WHEN p ? 'name'              THEN p ->> 'name'                                  ELSE d.name END,
    logo_path         = CASE WHEN p ? 'logo_path'         THEN p ->> 'logo_path'                             ELSE d.logo_path END,
    phone             = CASE WHEN p ? 'phone'             THEN p ->> 'phone'                                 ELSE d.phone END,
    whatsapp          = CASE WHEN p ? 'whatsapp'          THEN p ->> 'whatsapp'                              ELSE d.whatsapp END,
    region            = CASE WHEN p ? 'region'            THEN p ->> 'region'                                ELSE d.region END,
    area              = CASE WHEN p ? 'area'              THEN p ->> 'area'                                  ELSE d.area END,
    website           = CASE WHEN p ? 'website'           THEN p ->> 'website'                               ELSE d.website END,
    profile_i18n      = CASE WHEN p ? 'profile_i18n'      THEN p -> 'profile_i18n'                           ELSE d.profile_i18n END,
    airport_delivery  = CASE WHEN p ? 'airport_delivery'  THEN (p ->> 'airport_delivery')::boolean           ELSE d.airport_delivery END,
    airport_fee       = CASE WHEN p ? 'airport_fee'       THEN (p ->> 'airport_fee')::numeric                ELSE d.airport_fee END,
    desk_languages    = CASE WHEN p ? 'desk_languages'    THEN private.rental_json_text_array(p -> 'desk_languages') ELSE d.desk_languages END,
    min_days          = CASE WHEN p ? 'min_days'          THEN (p ->> 'min_days')::smallint                  ELSE d.min_days END,
    min_age           = CASE WHEN p ? 'min_age'           THEN (p ->> 'min_age')::smallint                   ELSE d.min_age END,
    min_licence_years = CASE WHEN p ? 'min_licence_years' THEN (p ->> 'min_licence_years')::smallint         ELSE d.min_licence_years END,
    deposit_amount    = CASE WHEN p ? 'deposit_amount'    THEN (p ->> 'deposit_amount')::numeric             ELSE d.deposit_amount END,
    excess_amount     = CASE WHEN p ? 'excess_amount'     THEN (p ->> 'excess_amount')::numeric              ELSE d.excess_amount END,
    currency          = CASE WHEN p ? 'currency'          THEN p ->> 'currency'                              ELSE d.currency END,
    payment_methods   = CASE WHEN p ? 'payment_methods'   THEN private.rental_json_text_array(p -> 'payment_methods') ELSE d.payment_methods END,
    sort_rank         = CASE WHEN p ? 'sort_rank'         THEN (p ->> 'sort_rank')::smallint                 ELSE d.sort_rank END,
    is_founding       = CASE WHEN p ? 'is_founding'       THEN (p ->> 'is_founding')::boolean                ELSE d.is_founding END,
    updated_at        = pg_catalog.now()
  WHERE d.id = v_id;
  PERFORM private.rental_ops_ensure(v_id);
  UPDATE private.rental_firm_ops o SET
    kind      = CASE WHEN p ? 'kind'      THEN p ->> 'kind'              ELSE o.kind END,
    signed_at = CASE WHEN p ? 'signed_at' THEN (p ->> 'signed_at')::date ELSE o.signed_at END,
    notes     = CASE WHEN p ? 'notes'     THEN p ->> 'notes'             ELSE o.notes END
  WHERE o.dealer_id = v_id;
  RETURN v_id;
END
$fn$;

CREATE OR REPLACE FUNCTION public.admin_rental_upsert_car(p jsonb)
  RETURNS uuid
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
DECLARE
  v_allowed text[] := ARRAY['id','dealer_id','make','model','year','gearbox','fuel','body_type','colour','steering','km',
                            'price_per_day','currency','seats','season_rates','region','area','description','contact_phone','whatsapp'];
  v_key      text;
  v_id       uuid;
  v_dealer   uuid;
  v_currency text;
  v_k        integer;
  v_cur      public.vehicles%ROWTYPE;
BEGIN
  IF NOT public.is_admin() OR public.is_anonymous_session() THEN
    RAISE EXCEPTION 'NOT_ADMIN' USING ERRCODE = '42501';
  END IF;
  IF p IS NULL OR pg_catalog.jsonb_typeof(p) <> 'object' THEN RAISE EXCEPTION 'BAD_INPUT' USING ERRCODE = '22023'; END IF;
  FOR v_key IN SELECT k FROM pg_catalog.jsonb_object_keys(p) AS k LOOP
    IF v_key <> ALL (v_allowed) THEN RAISE EXCEPTION 'UNKNOWN_FIELD: %', v_key USING ERRCODE = '22023'; END IF;
  END LOOP;
  v_id := NULLIF(p ->> 'id', '')::uuid;

  IF v_id IS NULL THEN
    v_dealer := NULLIF(p ->> 'dealer_id', '')::uuid;
    IF v_dealer IS NULL THEN RAISE EXCEPTION 'DEALER_REQUIRED' USING ERRCODE = '22023'; END IF;
    PERFORM private.rental_ops_ensure(v_dealer);
    SELECT d.currency INTO v_currency FROM public.dealers d WHERE d.id = v_dealer;
    UPDATE private.rental_firm_ops o SET next_car_no = o.next_car_no + 1 WHERE o.dealer_id = v_dealer RETURNING o.next_car_no - 1 INTO v_k;
    INSERT INTO public.vehicles (intent, source, external_id, dealer_id, owner_id, make, model, year, km, fuel, gearbox, body_type,
                                 colour, steering, price_per_day, currency, seats, season_rates, region, area, description,
                                 contact_phone, whatsapp, status, published_at)
    VALUES ('rent', 'dealer', 'c' || v_k::text, v_dealer, NULL, p ->> 'make', p ->> 'model', (p ->> 'year')::smallint, (p ->> 'km')::integer,
            p ->> 'fuel', p ->> 'gearbox', p ->> 'body_type', p ->> 'colour', p ->> 'steering', (p ->> 'price_per_day')::numeric,
            CASE WHEN p ? 'currency' THEN p ->> 'currency' ELSE v_currency END, (p ->> 'seats')::smallint,
            NULLIF(p -> 'season_rates', 'null'::pg_catalog.jsonb), p ->> 'region', p ->> 'area', p ->> 'description',
            p ->> 'contact_phone', p ->> 'whatsapp', 'active', pg_catalog.now())
    RETURNING id INTO v_id;
    RETURN v_id;
  END IF;

  SELECT * INTO v_cur FROM public.vehicles v
   WHERE v.id = v_id AND v.source = 'dealer' AND v.intent = 'rent'
     AND EXISTS (SELECT 1 FROM public.dealers d WHERE d.id = v.dealer_id AND d.is_rental_company) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CAR_NOT_FOUND' USING ERRCODE = 'P0001'; END IF;
  IF p ? 'dealer_id' AND NULLIF(p ->> 'dealer_id', '')::uuid IS DISTINCT FROM v_cur.dealer_id THEN
    RAISE EXCEPTION 'DEALER_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.vehicles v SET
    make          = CASE WHEN p ? 'make'          THEN p ->> 'make'                        ELSE v.make END,
    model         = CASE WHEN p ? 'model'         THEN p ->> 'model'                       ELSE v.model END,
    year          = CASE WHEN p ? 'year'          THEN (p ->> 'year')::smallint            ELSE v.year END,
    km            = CASE WHEN p ? 'km'            THEN (p ->> 'km')::integer               ELSE v.km END,
    fuel          = CASE WHEN p ? 'fuel'          THEN p ->> 'fuel'                        ELSE v.fuel END,
    gearbox       = CASE WHEN p ? 'gearbox'       THEN p ->> 'gearbox'                     ELSE v.gearbox END,
    body_type     = CASE WHEN p ? 'body_type'     THEN p ->> 'body_type'                   ELSE v.body_type END,
    colour        = CASE WHEN p ? 'colour'        THEN p ->> 'colour'                      ELSE v.colour END,
    steering      = CASE WHEN p ? 'steering'      THEN p ->> 'steering'                    ELSE v.steering END,
    price_per_day = CASE WHEN p ? 'price_per_day' THEN (p ->> 'price_per_day')::numeric    ELSE v.price_per_day END,
    currency      = CASE WHEN p ? 'currency'      THEN p ->> 'currency'                    ELSE v.currency END,
    seats         = CASE WHEN p ? 'seats'         THEN (p ->> 'seats')::smallint           ELSE v.seats END,
    season_rates  = CASE WHEN p ? 'season_rates'  THEN NULLIF(p -> 'season_rates', 'null'::pg_catalog.jsonb) ELSE v.season_rates END,
    region        = CASE WHEN p ? 'region'        THEN p ->> 'region'                      ELSE v.region END,
    area          = CASE WHEN p ? 'area'          THEN p ->> 'area'                        ELSE v.area END,
    description   = CASE WHEN p ? 'description'   THEN p ->> 'description'                 ELSE v.description END,
    contact_phone = CASE WHEN p ? 'contact_phone' THEN p ->> 'contact_phone'               ELSE v.contact_phone END,
    whatsapp      = CASE WHEN p ? 'whatsapp'      THEN p ->> 'whatsapp'                    ELSE v.whatsapp END
  WHERE v.id = v_id;
  RETURN v_id;
END
$fn$;

CREATE OR REPLACE FUNCTION public.admin_rental_remove_car(p_id uuid)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
BEGIN
  IF NOT public.is_admin() OR public.is_anonymous_session() THEN
    RAISE EXCEPTION 'NOT_ADMIN' USING ERRCODE = '42501';
  END IF;
  UPDATE public.vehicles v SET status = 'removed'
   WHERE v.id = p_id AND v.source = 'dealer' AND v.intent = 'rent'
     AND EXISTS (SELECT 1 FROM public.dealers d WHERE d.id = v.dealer_id AND d.is_rental_company);
  IF NOT FOUND THEN RAISE EXCEPTION 'CAR_NOT_FOUND' USING ERRCODE = 'P0001'; END IF;
END
$fn$;

CREATE OR REPLACE FUNCTION public.admin_rental_set_approval(p_dealer uuid, p_state text)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
BEGIN
  IF NOT public.is_admin() OR public.is_anonymous_session() THEN
    RAISE EXCEPTION 'NOT_ADMIN' USING ERRCODE = '42501';
  END IF;
  IF p_state IS NULL OR p_state NOT IN ('draft', 'shown', 'approved', 'withdrawn') THEN
    RAISE EXCEPTION 'BAD_STATE' USING ERRCODE = '22023';
  END IF;
  PERFORM private.rental_ops_ensure(p_dealer);
  UPDATE private.rental_firm_ops o SET approval_state = p_state WHERE o.dealer_id = p_dealer;
  IF p_state <> 'approved' THEN
    UPDATE public.dealers d SET is_active = false, updated_at = pg_catalog.now() WHERE d.id = p_dealer AND d.is_active;
  END IF;
END
$fn$;

CREATE OR REPLACE FUNCTION public.admin_rental_set_live(p_dealer uuid, p_live boolean)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
DECLARE
  v_demo     boolean;
  v_phone    text;
  v_whatsapp text;
  v_approval text;
BEGIN
  IF NOT public.is_admin() OR public.is_anonymous_session() THEN
    RAISE EXCEPTION 'NOT_ADMIN' USING ERRCODE = '42501';
  END IF;
  IF p_live IS NULL THEN RAISE EXCEPTION 'BAD_INPUT' USING ERRCODE = '22023'; END IF;
  SELECT d.is_demo, d.phone, d.whatsapp INTO v_demo, v_phone, v_whatsapp FROM public.dealers d WHERE d.id = p_dealer AND d.is_rental_company FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_A_RENTAL_FIRM' USING ERRCODE = 'P0001'; END IF;
  IF p_live THEN
    SELECT o.approval_state INTO v_approval FROM private.rental_firm_ops o WHERE o.dealer_id = p_dealer;
    IF v_approval IS DISTINCT FROM 'approved' THEN RAISE EXCEPTION 'NOT_APPROVED' USING ERRCODE = 'P0001'; END IF;
    IF v_demo THEN RAISE EXCEPTION 'IS_DEMO' USING ERRCODE = 'P0001'; END IF;
    IF pg_catalog.btrim(COALESCE(v_phone, '')) = '' AND pg_catalog.btrim(COALESCE(v_whatsapp, '')) = '' THEN
      RAISE EXCEPTION 'NO_CONTACT' USING ERRCODE = 'P0001';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.vehicles v
                    WHERE v.dealer_id = p_dealer AND v.source = 'dealer' AND v.intent = 'rent' AND v.status = 'active'
                      AND EXISTS (SELECT 1 FROM public.vehicle_images i WHERE i.vehicle_id = v.id)) THEN
      RAISE EXCEPTION 'NO_CARS' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  UPDATE public.dealers d SET is_active = p_live, updated_at = pg_catalog.now() WHERE d.id = p_dealer;
END
$fn$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.admin_rental_firms()', 'public.admin_rental_upsert_firm(jsonb)', 'public.admin_rental_upsert_car(jsonb)',
                           'public.admin_rental_remove_car(uuid)', 'public.admin_rental_set_approval(uuid,text)', 'public.admin_rental_set_live(uuid,boolean)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
END $$;
COMMENT ON FUNCTION public.admin_rental_firms() IS 'Admin only (NOT_ADMIN otherwise): every rental firm with its ops (nested under ops) and cars (nested under cars). 20261255.';
COMMENT ON FUNCTION public.admin_rental_upsert_firm(jsonb) IS 'Admin only: insert (no id) or update a rental firm; never writes is_active; slug generated (partner-N / demo-xxxxxxxx), never from the name. 20261255.';
COMMENT ON FUNCTION public.admin_rental_upsert_car(jsonb) IS 'Admin only: insert or update a rental car (intent rent, source dealer, owner NULL, status active); external_id cN from a per-firm counter, never reused. 20261255.';
COMMENT ON FUNCTION public.admin_rental_remove_car(uuid) IS 'Admin only: sets a rental car to status removed (never deletes). 20261255.';
COMMENT ON FUNCTION public.admin_rental_set_approval(uuid, text) IS 'Admin only: draft / shown / approved / withdrawn; leaving approved switches the firm off. 20261255.';
COMMENT ON FUNCTION public.admin_rental_set_live(uuid, boolean) IS 'Admin only: the only path to dealers.is_active = true; refuses NOT_APPROVED / IS_DEMO / NO_CONTACT / NO_CARS (in that order). Never stamps listing_start_date (Slice 2). 20261255.';

CREATE OR REPLACE FUNCTION public.rental_partner_dealer(p_partner_no integer)
  RETURNS uuid
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
  SELECT o.dealer_id FROM private.rental_firm_ops o WHERE o.partner_no = p_partner_no
$fn$;
ALTER FUNCTION public.rental_partner_dealer(integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.rental_partner_dealer(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rental_partner_dealer(integer) TO service_role;
COMMENT ON FUNCTION public.rental_partner_dealer(integer) IS 'service_role only: partner number to dealer id, so photo imports take "partner #N" and never a slug. 20261255.';

-- ─── 7. contact_events ──────────────────────────────────────────────────────
-- Static literals on purpose: scripts/audit-schema-drift.mjs reads CHECK literals from this file. The live definition was
-- checked in the pre-state block (13 actions); this adds page_view, request_whatsapp and qr_scan (qr_scan is reserved for
-- Slice 2's scan RPC; the restrictive policy below never lets a client write it).
ALTER TABLE public.contact_events DROP CONSTRAINT contact_events_action_check;
ALTER TABLE public.contact_events ADD CONSTRAINT contact_events_action_check
  CHECK (action IN ('call','whatsapp','call_secondary','website','maps','route_complete','book',
                    'instagram','facebook','email','menu','order_whatsapp','order_website',
                    'page_view','request_whatsapp','qr_scan'));

ALTER TABLE public.contact_events ADD COLUMN vehicle_id uuid;
ALTER TABLE public.contact_events ADD CONSTRAINT contact_events_vehicle_id_check CHECK (vehicle_id IS NULL OR module = 'cars');
COMMENT ON COLUMN public.contact_events.vehicle_id IS 'The rental car a cars tap refers to (page_view / call / request_whatsapp); NULL otherwise. No FK, like entity_id. Only on module cars (CHECK). 20261255.';
GRANT INSERT (vehicle_id) ON public.contact_events TO anon, authenticated;

DROP POLICY IF EXISTS ce_cars_live_only ON public.contact_events;
CREATE POLICY ce_cars_live_only ON public.contact_events
  AS RESTRICTIVE FOR INSERT TO anon, authenticated
  WITH CHECK (module <> 'cars'
              OR (NOT (SELECT public.is_previewer())
                  AND action IN ('page_view', 'call', 'request_whatsapp')
                  AND private.rental_firm_countable(entity_id, vehicle_id)));

-- ─── Assertions (inside the transaction; a failure rolls the file back) ─────
-- Catalog reads and pure function calls only; nothing printed is user data, an id or a firm name.
DO $$
DECLARE
  v_got   text[];
  v_def   text;
  v_live  text[];
  v_n     int;
  v_txt   text;
  r       record;
  f       text;
  v_pol   text := '';
  v_one   jsonb := '{"Turkish": {"description": "x", "hours": "9-5"}}';
BEGIN
  -- ── The FULL policy set on every object this file touches, derived and printed ──
  SELECT array_agg(policyname::text ORDER BY policyname) INTO v_got FROM pg_policies WHERE schemaname = 'public' AND tablename = 'contact_events';
  IF v_got IS DISTINCT FROM ARRAY['ce_cars_live_only','ce_insert_public','ce_no_delete','ce_no_update','ce_select_admin'] THEN
    RAISE EXCEPTION 'contact_events policy set is %', v_got;
  END IF;
  SELECT array_agg(policyname::text ORDER BY policyname) INTO v_got FROM pg_policies WHERE schemaname = 'public' AND tablename = 'vehicles';
  IF v_got IS DISTINCT FROM ARRAY['vehicles_hide_photoless','vehicles_hide_reported','vehicles_insert_own','vehicles_private_posting_paused',
        'vehicles_rental_only','vehicles_select_admin','vehicles_select_own','vehicles_select_preview','vehicles_select_public','vehicles_update_admin','vehicles_update_own'] THEN
    RAISE EXCEPTION 'vehicles policy set is %', v_got;
  END IF;
  SELECT array_agg(policyname::text ORDER BY policyname) INTO v_got FROM pg_policies WHERE schemaname = 'public' AND tablename = 'dealers';
  IF v_got IS DISTINCT FROM ARRAY['dealers_rental_only','dealers_select_admin','dealers_select_preview','dealers_select_public'] THEN
    RAISE EXCEPTION 'dealers policy set is %', v_got;
  END IF;
  SELECT count(*) INTO v_n FROM pg_policies WHERE schemaname = 'private' AND tablename = 'rental_firm_ops';
  IF v_n <> 0 THEN RAISE EXCEPTION 'private.rental_firm_ops has % policies, expected 0', v_n; END IF;
  FOR r IN SELECT schemaname, tablename, policyname, cmd, permissive, roles::text AS roles FROM pg_policies
            WHERE (schemaname = 'public' AND tablename IN ('contact_events', 'vehicles', 'dealers')) OR (schemaname = 'private' AND tablename = 'rental_firm_ops')
            ORDER BY tablename, policyname LOOP
    v_pol := v_pol || E'\n  ' || r.tablename || '.' || r.policyname || ' ' || r.cmd || ' ' || r.permissive || ' ' || r.roles;
  END LOOP;
  RAISE NOTICE 'policy sets after this file:%', v_pol;
  IF NOT COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('private.rental_firm_ops')), false) THEN
    RAISE EXCEPTION 'RLS is off on private.rental_firm_ops';
  END IF;

  -- ── ce_cars_live_only: shape ──
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'contact_events' AND policyname = 'ce_cars_live_only'
                  AND cmd = 'INSERT' AND permissive = 'RESTRICTIVE' AND roles::text[] = ARRAY['anon','authenticated']::text[] AND qual IS NULL
                  AND with_check LIKE '%NOT%is_previewer()%' AND with_check LIKE '%page_view%' AND with_check LIKE '%request_whatsapp%'
                  AND with_check LIKE '%rental_firm_countable(entity_id, vehicle_id)%' AND with_check NOT LIKE '%qr_scan%') THEN
    RAISE EXCEPTION 'ce_cars_live_only is missing or the wrong shape';
  END IF;
  -- The 20261120 contract after this file: every is_previewer() policy is a SELECT with an unpublished condition, except this one INSERT.
  SELECT count(*) INTO v_n FROM pg_policies WHERE coalesce(qual, '') LIKE '%is_previewer()%' OR coalesce(with_check, '') LIKE '%is_previewer()%';
  IF v_n IS DISTINCT FROM 9 THEN RAISE EXCEPTION 'is_previewer() appears in % policies, expected 9 (8 SELECT + ce_cars_live_only)', v_n; END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE (coalesce(qual, '') LIKE '%is_previewer()%' OR coalesce(with_check, '') LIKE '%is_previewer()%')
               AND NOT (policyname = 'ce_cars_live_only'
                        OR (cmd = 'SELECT' AND with_check IS NULL AND (qual LIKE '%is_active%' OR (tablename = 'places' AND qual LIKE '%''staged''%'))))) THEN
    RAISE EXCEPTION 'an is_previewer() policy outside the contract exists';
  END IF;

  -- ── contact_events: action vocabulary (16), vehicle_id, grants ──
  SELECT pg_get_constraintdef(oid) INTO v_def FROM pg_constraint WHERE conrelid = to_regclass('public.contact_events') AND conname = 'contact_events_action_check';
  SELECT coalesce(array_agg(DISTINCT m[1] ORDER BY m[1]), ARRAY[]::text[]) INTO v_live FROM regexp_matches(coalesce(v_def, ''), '''([a-z_]+)''::text', 'g') AS m;
  IF v_live IS DISTINCT FROM ARRAY['book','call','call_secondary','email','facebook','instagram','maps','menu','order_website','order_whatsapp',
                                   'page_view','qr_scan','request_whatsapp','route_complete','website','whatsapp'] THEN
    RAISE EXCEPTION 'contact_events_action_check is % after the rebuild', v_live;
  END IF;
  RAISE NOTICE 'contact_events_action_check: % actions', cardinality(v_live);
  IF NOT (has_column_privilege('anon', 'public.contact_events', 'vehicle_id', 'INSERT') AND has_column_privilege('authenticated', 'public.contact_events', 'vehicle_id', 'INSERT'))
     OR has_column_privilege('anon', 'public.contact_events', 'created_at', 'INSERT') OR has_column_privilege('authenticated', 'public.contact_events', 'created_at', 'INSERT')
     OR has_table_privilege('anon', 'public.contact_events', 'SELECT') THEN
    RAISE EXCEPTION 'contact_events grants are wrong (vehicle_id insertable by both, created_at by neither, anon cannot read)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.contact_events') AND conname = 'contact_events_vehicle_id_check'
                  AND pg_get_constraintdef(oid) LIKE '%vehicle_id IS NULL%' AND pg_get_constraintdef(oid) LIKE '%''cars''%') THEN
    RAISE EXCEPTION 'contact_events_vehicle_id_check is missing or the wrong shape';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.contact_events') AND contype = 'f') THEN
    RAISE EXCEPTION 'contact_events gained a foreign key';
  END IF;

  -- ── Column counts and client column privileges ──
  IF (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'dealers') <> 29
     OR (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'vehicles') <> 36 THEN
    RAISE EXCEPTION 'dealers / vehicles column counts are not 29 / 36';
  END IF;
  SELECT string_agg(a.attname, ',' ORDER BY a.attname) INTO v_txt FROM pg_attribute a
   WHERE a.attrelid = to_regclass('public.dealers') AND a.attnum > 0 AND NOT a.attisdropped AND NOT has_column_privilege('anon', a.attrelid, a.attnum, 'SELECT');
  IF v_txt IS DISTINCT FROM 'consent_date,consent_note' THEN RAISE EXCEPTION 'anon cannot read dealers columns: % (expected the two consent columns)', v_txt; END IF;
  SELECT string_agg(a.attname, ',' ORDER BY a.attname) INTO v_txt FROM pg_attribute a
   WHERE a.attrelid = to_regclass('public.dealers') AND a.attnum > 0 AND NOT a.attisdropped AND NOT has_column_privilege('authenticated', a.attrelid, a.attnum, 'SELECT');
  IF v_txt IS DISTINCT FROM 'consent_date,consent_note' THEN RAISE EXCEPTION 'authenticated cannot read dealers columns: % (expected the two consent columns)', v_txt; END IF;
  IF EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid IN (to_regclass('public.dealers'), to_regclass('public.vehicles')) AND a.attnum > 0 AND NOT a.attisdropped
              AND a.attname IN ('profile_i18n','airport_delivery','airport_fee','desk_languages','min_days','min_age','min_licence_years','deposit_amount',
                                'excess_amount','currency','payment_methods','sort_rank','is_founding','is_demo','seats','season_rates')
              AND a.attrelid = to_regclass('public.dealers')
              AND (has_column_privilege('anon', a.attrelid, a.attnum, 'INSERT,UPDATE') OR has_column_privilege('authenticated', a.attrelid, a.attnum, 'INSERT,UPDATE'))) THEN
    RAISE EXCEPTION 'a client can write a new dealers column';
  END IF;
  IF has_column_privilege('anon', 'public.vehicles', 'seats', 'INSERT,UPDATE') OR has_column_privilege('authenticated', 'public.vehicles', 'seats', 'INSERT,UPDATE')
     OR has_column_privilege('anon', 'public.vehicles', 'season_rates', 'INSERT,UPDATE') OR has_column_privilege('authenticated', 'public.vehicles', 'season_rates', 'INSERT,UPDATE') THEN
    RAISE EXCEPTION 'a client can write seats / season_rates';
  END IF;
  IF NOT (has_column_privilege('anon', 'public.vehicles', 'seats', 'SELECT') AND has_column_privilege('anon', 'public.vehicles', 'season_rates', 'SELECT')
          AND has_column_privilege('anon', 'public.dealers', 'profile_i18n', 'SELECT') AND has_column_privilege('authenticated', 'public.dealers', 'is_demo', 'SELECT')) THEN
    RAISE EXCEPTION 'CONTROL FAILED: clients cannot read the new columns';
  END IF;

  -- ── private.rental_firm_ops: no privilege for anon, authenticated or PUBLIC, table or column or sequence ──
  IF EXISTS (SELECT 1 FROM pg_class c, aclexplode(coalesce(c.relacl, acldefault((CASE WHEN c.relkind = 'S' THEN 's' ELSE 'r' END)::"char", c.relowner))) a
              WHERE c.oid IN (to_regclass('private.rental_firm_ops'), to_regclass('private.rental_partner_no_seq'))
                AND a.grantee IN (0, (SELECT oid FROM pg_roles WHERE rolname = 'anon'), (SELECT oid FROM pg_roles WHERE rolname = 'authenticated')))
     OR EXISTS (SELECT 1 FROM pg_attribute a, aclexplode(a.attacl) x WHERE a.attrelid = to_regclass('private.rental_firm_ops') AND a.attacl IS NOT NULL
                 AND x.grantee IN (0, (SELECT oid FROM pg_roles WHERE rolname = 'anon'), (SELECT oid FROM pg_roles WHERE rolname = 'authenticated')))
     OR has_table_privilege('anon', 'private.rental_firm_ops', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_table_privilege('authenticated', 'private.rental_firm_ops', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
    RAISE EXCEPTION 'a client role has a privilege on private.rental_firm_ops or its sequence';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = to_regclass('private.rental_firm_ops') AND tgname = 'rental_firm_ops_guard' AND NOT tgisinternal AND tgenabled <> 'D'
                  AND pg_get_triggerdef(oid) LIKE '%BEFORE INSERT OR UPDATE ON private.rental_firm_ops FOR EACH ROW EXECUTE FUNCTION private.rental_firm_ops_guard()%') THEN
    RAISE EXCEPTION 'rental_firm_ops_guard trigger is missing or the wrong shape';
  END IF;
  IF pg_get_functiondef(to_regprocedure('private.rental_firm_ops_guard()')) NOT LIKE '%LISTING_START_WRITE_ONCE%'
     OR pg_get_functiondef(to_regprocedure('private.rental_firm_ops_guard()')) NOT LIKE '%OLD.listing_start_date IS NOT NULL AND NEW.listing_start_date IS DISTINCT FROM OLD.listing_start_date%' THEN
    RAISE EXCEPTION 'the write-once guard lost its shape';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.dealers') AND conname = 'dealers_demo_never_active'
                  AND pg_get_constraintdef(oid) LIKE '%is_demo%' AND pg_get_constraintdef(oid) LIKE '%is_active%') THEN
    RAISE EXCEPTION 'dealers_demo_never_active is missing or the wrong shape';
  END IF;

  -- ── Function privileges, by role: derived from the catalog ──
  FOREACH f IN ARRAY ARRAY['public.admin_rental_firms()', 'public.admin_rental_upsert_firm(jsonb)', 'public.admin_rental_upsert_car(jsonb)',
                           'public.admin_rental_remove_car(uuid)', 'public.admin_rental_set_approval(uuid,text)', 'public.admin_rental_set_live(uuid,boolean)'] LOOP
    IF to_regprocedure(f) IS NULL THEN RAISE EXCEPTION '% is missing', f; END IF;
    IF NOT (SELECT p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig @> ARRAY['search_path=""'] FROM pg_proc p WHERE p.oid = to_regprocedure(f)) THEN
      RAISE EXCEPTION '% is not SECURITY DEFINER / owner postgres / search_path empty', f;
    END IF;
    IF has_function_privilege('anon', to_regprocedure(f), 'EXECUTE') OR NOT has_function_privilege('authenticated', to_regprocedure(f), 'EXECUTE')
       OR has_function_privilege('service_role', to_regprocedure(f), 'EXECUTE')
       OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = to_regprocedure(f) AND a.grantee = 0) THEN
      RAISE EXCEPTION '% EXECUTE is wrong (want authenticated only)', f;
    END IF;
    IF pg_get_functiondef(to_regprocedure(f)) NOT LIKE '%IF NOT public.is_admin() OR public.is_anonymous_session() THEN%' THEN
      RAISE EXCEPTION '% lost its admin gate', f;
    END IF;
  END LOOP;
  IF has_function_privilege('anon', to_regprocedure('public.rental_partner_dealer(integer)'), 'EXECUTE')
     OR has_function_privilege('authenticated', to_regprocedure('public.rental_partner_dealer(integer)'), 'EXECUTE')
     OR NOT has_function_privilege('service_role', to_regprocedure('public.rental_partner_dealer(integer)'), 'EXECUTE')
     OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = to_regprocedure('public.rental_partner_dealer(integer)') AND a.grantee = 0) THEN
    RAISE EXCEPTION 'rental_partner_dealer EXECUTE is wrong (want service_role only)';
  END IF;
  IF has_function_privilege('anon', to_regprocedure('public.rental_season_rates_valid(jsonb)'), 'EXECUTE')
     OR NOT has_function_privilege('authenticated', to_regprocedure('public.rental_season_rates_valid(jsonb)'), 'EXECUTE')
     OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = to_regprocedure('public.rental_season_rates_valid(jsonb)') AND a.grantee = 0) THEN
    RAISE EXCEPTION 'rental_season_rates_valid EXECUTE is wrong (want authenticated + service_role, not anon, not PUBLIC)';
  END IF;
  FOREACH f IN ARRAY ARRAY['public.rental_profile_i18n_valid(jsonb)', 'public.rental_desk_languages_valid(text[])',
                           'private.rental_firm_ops_guard()', 'private.rental_json_text_array(jsonb)', 'private.rental_ops_ensure(uuid)'] LOOP
    IF to_regprocedure(f) IS NULL THEN RAISE EXCEPTION '% is missing', f; END IF;
    IF has_function_privilege('anon', to_regprocedure(f), 'EXECUTE') OR has_function_privilege('authenticated', to_regprocedure(f), 'EXECUTE')
       OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = to_regprocedure(f) AND a.grantee = 0) THEN
      RAISE EXCEPTION '% is callable by a client role or PUBLIC', f;
    END IF;
  END LOOP;
  IF NOT (has_function_privilege('anon', to_regprocedure('private.rental_firm_countable(uuid,uuid)'), 'EXECUTE')
          AND has_function_privilege('authenticated', to_regprocedure('private.rental_firm_countable(uuid,uuid)'), 'EXECUTE'))
     OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = to_regprocedure('private.rental_firm_countable(uuid,uuid)') AND a.grantee = 0) THEN
    RAISE EXCEPTION 'rental_firm_countable EXECUTE is wrong (want anon + authenticated, not PUBLIC)';
  END IF;

  -- ── The CHECK helpers: a positive control beside every refusal (pure calls, no rows) ──
  IF NOT public.rental_profile_i18n_valid(v_one) OR NOT public.rental_profile_i18n_valid('{}')
     OR public.rental_profile_i18n_valid('{"tr": {"description": "x"}}') OR public.rental_profile_i18n_valid('{"Turkish": {"nope": "x"}}')
     OR public.rental_profile_i18n_valid('{"Turkish": {"description": 5}}') OR public.rental_profile_i18n_valid('{"Turkish": {"description": " "}}')
     OR public.rental_profile_i18n_valid('[]') OR public.rental_profile_i18n_valid('{"Turkish": "x"}') THEN
    RAISE EXCEPTION 'rental_profile_i18n_valid is wrong';
  END IF;
  IF NOT public.rental_desk_languages_valid(ARRAY['Turkish','Russian','Ukrainian']) OR public.rental_desk_languages_valid(ARRAY['tr'])
     OR public.rental_desk_languages_valid(ARRAY['TR']) OR public.rental_desk_languages_valid(ARRAY[]::text[]) OR public.rental_desk_languages_valid(ARRAY['Turkish', NULL]) THEN
    RAISE EXCEPTION 'rental_desk_languages_valid is wrong';
  END IF;
  IF NOT public.rental_season_rates_valid('[{"from":"06-01","to":"09-15","price_per_day":40}]') OR NOT public.rental_season_rates_valid('[]')
     OR public.rental_season_rates_valid('[{"from":"13-01","to":"09-15","price_per_day":40}]') OR public.rental_season_rates_valid('[{"from":"06-01","to":"09-15","price_per_day":0}]')
     OR public.rental_season_rates_valid('[{"from":"06-01","to":"09-15"}]') OR public.rental_season_rates_valid('{"from":"06-01"}')
     OR public.rental_season_rates_valid('[{"from":"02-30","to":"09-15","price_per_day":40}]') THEN
    RAISE EXCEPTION 'rental_season_rates_valid is wrong';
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
VALUES ('20261255_rental_firms.sql', '5637854178565d69a09bcb4b17dc46ff38a5d4a478a6bc10108599771a63c483')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

NOTIFY pgrst, 'reload schema';

-- ─── Verification after applying (read-only, run alone) ─────────────────────
--   verify_schema QUERY 1: the 20261255_rental_firms rows read OK, and the 1120 reuse-contract row is superseded by them.
--
-- ─── Rollback (before any firm data exists; afterwards export first) ─────────
--   DROP POLICY ce_cars_live_only ON public.contact_events;
--   ALTER TABLE public.contact_events DROP CONSTRAINT contact_events_vehicle_id_check, DROP COLUMN vehicle_id;
--   ALTER TABLE public.contact_events DROP CONSTRAINT contact_events_action_check;  -- fails while page_view / request_whatsapp / qr_scan rows exist: correct
--   ALTER TABLE public.contact_events ADD CONSTRAINT contact_events_action_check CHECK (action IN ('call','whatsapp','call_secondary','website','maps','route_complete','book','instagram','facebook','email','menu','order_whatsapp','order_website'));
--   DROP FUNCTION public.admin_rental_firms(), public.admin_rental_upsert_firm(jsonb), public.admin_rental_upsert_car(jsonb), public.admin_rental_remove_car(uuid),
--     public.admin_rental_set_approval(uuid, text), public.admin_rental_set_live(uuid, boolean), public.rental_partner_dealer(integer);
--   DROP TABLE private.rental_firm_ops; DROP SEQUENCE private.rental_partner_no_seq;
--   DROP FUNCTION private.rental_firm_countable(uuid, uuid), private.rental_ops_ensure(uuid), private.rental_json_text_array(jsonb), private.rental_firm_ops_guard();
--   ALTER TABLE public.vehicles DROP COLUMN seats, DROP COLUMN season_rates;
--   ALTER TABLE public.dealers DROP COLUMN profile_i18n, … (the fourteen columns; their CHECKs go with them);
--   DROP FUNCTION public.rental_profile_i18n_valid(jsonb), public.rental_season_rates_valid(jsonb), public.rental_desk_languages_valid(text[]);
--   then restore the verify_schema rows and delete the schema_migrations_applied row.
