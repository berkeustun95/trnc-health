-- ═══════════════════════════════════════════════════════════════════════════
-- 20261254 — Araçlar becomes rental-only (Araç Kiralama, Slice 1)
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Berke, 2026-12-03: Araçlar is a RENTAL section. Sales and private listings stop being visible to everyone but
-- admins and a listing's own owner; private posting is paused. Nothing is deleted: the sale rows, the dealer behind
-- them and every private listing stay in the tables, so the change is reversible (rollback at the foot).
--
-- WHO CAN READ / WRITE AFTER THIS FILE
--   vehicles (the three new policies are RESTRICTIVE: they subtract from what the permissive policies allow, so a
--   permissive policy added later cannot widen them)
--     • vehicles_rental_only   (SELECT, everyone): a row is readable only if it is a rental by a dealer / importer
--         (intent = 'rent' AND source <> 'private'), OR it is the caller's own listing (owner_id = their id), OR the
--         caller is an admin. So anon, guests, signed-in adults and the ADA Preview app all see 0 sale rows and 0
--         private rows. ADA Preview still sees unpublished rental firms' cars (the existing preview policy is
--         unchanged and ANDed with this one). The permissive rules still apply on top (active, unexpired, dealer
--         live, photographed, not hidden): this only removes rows.
--     • vehicles_private_posting_paused (INSERT, anon + authenticated): WITH CHECK (false). Nobody can post a private
--         listing through the API any more, whatever vehicles_insert_own says. The admin rental functions of
--         20261255 are SECURITY DEFINER (owner postgres) and service_role bypasses RLS: both are unaffected.
--   dealers
--     • dealers_rental_only    (SELECT, everyone): a dealer row is readable only if it is a rental company, or the
--         caller is an admin. A sale dealer (the 30-car dealer imported earlier) is invisible to everyone but admins,
--         Preview included.
--   Unchanged: every other policy on vehicles and dealers; the grants; every owner's ability to read, edit and remove
--   their own private listing; admins' ability to read and moderate every row.
--
-- Reversible: DROP the three policies (see the rollback at the foot). No data changes.
--
-- Apply: with 20261255, one run: gh workflow run supabase-migrate -f files="20261254_rental_only.sql 20261255_rental_firms.sql"
-- (dry first, then -f apply=true after Berke's go).
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ─── Pre-state: refuse unless the policy sets are exactly what 20261165 / 20261166 left ───
DO $$
DECLARE
  v_names text[];
  v_vehicles text[] := ARRAY['vehicles_hide_photoless','vehicles_hide_reported','vehicles_insert_own','vehicles_select_admin',
                             'vehicles_select_own','vehicles_select_preview','vehicles_select_public','vehicles_update_admin','vehicles_update_own'];
  v_dealers  text[] := ARRAY['dealers_select_admin','dealers_select_preview','dealers_select_public'];
BEGIN
  IF to_regclass('public.vehicles') IS NULL OR to_regclass('public.dealers') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: vehicles / dealers missing (is 20261165 applied?). Nothing applied.';
  END IF;
  SELECT coalesce(array_agg(policyname::text ORDER BY policyname), ARRAY[]::text[]) INTO v_names
    FROM pg_policies WHERE schemaname = 'public' AND tablename = 'vehicles';
  IF v_names IS DISTINCT FROM v_vehicles THEN
    RAISE EXCEPTION 'REFUSING: vehicles has policies % — expected the nine of 20261165/20261166 %. Nothing applied.', v_names, v_vehicles;
  END IF;
  SELECT coalesce(array_agg(policyname::text ORDER BY policyname), ARRAY[]::text[]) INTO v_names
    FROM pg_policies WHERE schemaname = 'public' AND tablename = 'dealers';
  IF v_names IS DISTINCT FROM v_dealers THEN
    RAISE EXCEPTION 'REFUSING: dealers has policies % — expected the three of 20261165 %. Nothing applied.', v_names, v_dealers;
  END IF;
END $$;

-- ─── The three policies ─────────────────────────────────────────────────────
DROP POLICY IF EXISTS vehicles_rental_only ON public.vehicles;
CREATE POLICY vehicles_rental_only ON public.vehicles
  AS RESTRICTIVE FOR SELECT TO public
  USING ((intent = 'rent' AND source <> 'private')
         OR owner_id = (SELECT auth.uid())
         OR (SELECT public.is_admin()));

DROP POLICY IF EXISTS dealers_rental_only ON public.dealers;
CREATE POLICY dealers_rental_only ON public.dealers
  AS RESTRICTIVE FOR SELECT TO public
  USING (is_rental_company OR (SELECT public.is_admin()));

DROP POLICY IF EXISTS vehicles_private_posting_paused ON public.vehicles;
CREATE POLICY vehicles_private_posting_paused ON public.vehicles
  AS RESTRICTIVE FOR INSERT TO anon, authenticated
  WITH CHECK (false);

-- ─── Assertions (inside the transaction; a failure rolls the file back) ─────
-- Catalog reads only; nothing printed is user data.
DO $$
DECLARE
  v_n      int;
  v_names  text;
  r        record;
  v_want_v text[] := ARRAY['vehicles_hide_photoless','vehicles_hide_reported','vehicles_insert_own','vehicles_private_posting_paused',
                           'vehicles_rental_only','vehicles_select_admin','vehicles_select_own','vehicles_select_preview',
                           'vehicles_select_public','vehicles_update_admin','vehicles_update_own'];
  v_want_d text[] := ARRAY['dealers_rental_only','dealers_select_admin','dealers_select_preview','dealers_select_public'];
  v_got    text[];
BEGIN
  -- The FULL policy set on each table, derived and printed (RLS is permissive-OR: my rows prove nothing about theirs).
  SELECT array_agg(policyname::text ORDER BY policyname) INTO v_got FROM pg_policies WHERE schemaname = 'public' AND tablename = 'vehicles';
  IF v_got IS DISTINCT FROM v_want_v THEN RAISE EXCEPTION 'vehicles policy set is % — expected %', v_got, v_want_v; END IF;
  SELECT array_agg(policyname::text ORDER BY policyname) INTO v_got FROM pg_policies WHERE schemaname = 'public' AND tablename = 'dealers';
  IF v_got IS DISTINCT FROM v_want_d THEN RAISE EXCEPTION 'dealers policy set is % — expected %', v_got, v_want_d; END IF;
  SELECT count(*) INTO v_n FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('vehicles', 'dealers');
  v_names := '';
  FOR r IN SELECT tablename, policyname, cmd, permissive, roles::text AS roles FROM pg_policies
            WHERE schemaname = 'public' AND tablename IN ('vehicles', 'dealers') ORDER BY tablename, policyname LOOP
    v_names := v_names || E'\n  ' || r.tablename || '.' || r.policyname || ' ' || r.cmd || ' ' || r.permissive || ' ' || r.roles;
  END LOOP;
  RAISE NOTICE 'policies on vehicles + dealers (% in all):%', v_n, v_names;

  -- The three new ones: shape.
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'vehicles' AND policyname = 'vehicles_rental_only'
                  AND cmd = 'SELECT' AND permissive = 'RESTRICTIVE' AND roles::text[] = ARRAY['public']::text[]
                  AND qual LIKE '%''rent''%' AND qual LIKE '%private%' AND qual LIKE '%owner_id%' AND qual LIKE '%is_admin()%' AND with_check IS NULL) THEN
    RAISE EXCEPTION 'vehicles_rental_only is missing or the wrong shape';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'dealers' AND policyname = 'dealers_rental_only'
                  AND cmd = 'SELECT' AND permissive = 'RESTRICTIVE' AND roles::text[] = ARRAY['public']::text[]
                  AND qual LIKE '%is_rental_company%' AND qual LIKE '%is_admin()%' AND with_check IS NULL) THEN
    RAISE EXCEPTION 'dealers_rental_only is missing or the wrong shape';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'vehicles' AND policyname = 'vehicles_private_posting_paused'
                  AND cmd = 'INSERT' AND permissive = 'RESTRICTIVE' AND roles::text[] = ARRAY['anon','authenticated']::text[]
                  AND with_check = 'false' AND qual IS NULL) THEN
    RAISE EXCEPTION 'vehicles_private_posting_paused is missing or the wrong shape';
  END IF;

  -- No other RESTRICTIVE policy was lost; the four restrictive ones on vehicles are exactly these.
  SELECT array_agg(policyname::text ORDER BY policyname) INTO v_got FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'vehicles' AND permissive = 'RESTRICTIVE';
  IF v_got IS DISTINCT FROM ARRAY['vehicles_hide_photoless','vehicles_hide_reported','vehicles_private_posting_paused','vehicles_rental_only'] THEN
    RAISE EXCEPTION 'vehicles RESTRICTIVE set is %', v_got;
  END IF;

  -- RLS still on; grants unchanged by this file: anon cannot write either table, authenticated cannot write dealers.
  IF NOT COALESCE((SELECT bool_and(relrowsecurity) FROM pg_class WHERE oid IN (to_regclass('public.vehicles'), to_regclass('public.dealers'))), false) THEN
    RAISE EXCEPTION 'RLS is off on vehicles or dealers';
  END IF;
  IF has_table_privilege('anon', 'public.vehicles', 'INSERT') OR has_table_privilege('anon', 'public.dealers', 'INSERT')
     OR has_table_privilege('authenticated', 'public.dealers', 'INSERT') OR has_table_privilege('authenticated', 'public.dealers', 'UPDATE') THEN
    RAISE EXCEPTION 'a client role can write vehicles or dealers at table level';
  END IF;
  -- Positive control: the authenticated column-level INSERT on vehicles is still granted (the policy, not the grant, stops it).
  IF NOT has_column_privilege('authenticated', 'public.vehicles', 'make', 'INSERT') THEN
    RAISE EXCEPTION 'CONTROL FAILED: authenticated lost its column INSERT on vehicles — this file must not change grants';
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
VALUES ('20261254_rental_only.sql', 'c99afcea6193abf133ddd891443dd211cfdd4580e9349037482dcb41d0f8ebda')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

-- ─── Verification after applying (read-only, run alone) ─────────────────────
--   verify_schema QUERY 1: the 20261254_rental_only rows read OK.
--
-- ─── Rollback (policies only; no data was changed) ──────────────────────────
--   DROP POLICY vehicles_rental_only ON public.vehicles;
--   DROP POLICY vehicles_private_posting_paused ON public.vehicles;
--   DROP POLICY dealers_rental_only ON public.dealers;
--   then revert the 20261254 rows of verify_schema.sql and delete the schema_migrations_applied row.
