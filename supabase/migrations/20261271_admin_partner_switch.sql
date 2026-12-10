-- ═══════════════════════════════════════════════════════════════════════════
-- 20261271 — Admin redesign slice 0 (file a): the partner kill switch
-- ═══════════════════════════════════════════════════════════════════════════
--
-- WHAT THIS IS. An admin can switch a partner OFF from the phone and the public stops seeing it at once. OFF only: switching
-- back ON is allowed from the phone for 5 minutes after the hide (a wrong-tap undo); after that ON belongs to the go-live
-- path (a migration), exactly as before (Berke, 2026-12-09). The switch lives in ONE private table, never in the partner row,
-- so a sync / import that rewrites the row cannot turn the partner back on.
--
-- Contents:
--   1. private.partner_off (kind, ref): privilege-less, RLS on, ZERO policies. private.partner_off_refs(kind): the refs
--      currently off, for the policies below.
--   2. RESTRICTIVE SELECT policy "partner_off_hide" on the 8 PARENT tables (eatery_partners, dealers, vehicles, towing_companies,
--      driving_schools, properties, dovec_projects, hotels). Child tables (menu items, item options, photos, vehicle images,
--      branches, property images) get NO policy: their existing policies already read through their parent, and a read made
--      under RLS applies the parent's policies, so a hidden parent hides its children (proved by behaviour in the self-test).
--   3. A BEFORE INSERT trigger on eatery_orders (create_eatery_order is SECURITY DEFINER, so RLS cannot stop it): PARTNER_OFF.
--   4. A RESTRICTIVE INSERT policy "pbr_partner_off" on partner_booking_requests: no North Houses request while it is off.
--   5. public.partner_switches(): the one function anon may call; which code-defined partners are on.
--   6. Admin functions: admin_partner_directory, admin_partner_listings (read-only), admin_set_partner_off, admin_undo_partner_off.
--
-- KINDS AND REFS (what "one partner" means; the ref is the partner's STABLE key, never anything a sync rewrites)
--   eatery          eatery_partners.id (uuid PK). Menu / image imports update the row by slug or id; none deletes and re-creates it.
--   dealer          dealers.id (uuid PK; import-dealer-cars upserts ON CONFLICT (id) with the dealer's fixed id). Covers the dealer's
--                   cars (vehicles.dealer_id) and a rental firm (a dealer with is_rental_company).
--   towing          towing_companies.id (uuid PK, admin-managed).
--   driving_school  driving_schools.id (uuid PK).
--   estate_agency   estate_agencies.id (uuid PK). The Novest feed agency has a fixed literal id and sync-novest / the importer set it
--                   on every listing (properties.agency_id); the sync upserts listings ON CONFLICT (external_id), never the agency.
--   hotel           hotels.id (uuid PK), PER HOTEL (Berke, Q3). import-kitob-hotels upserts ON CONFLICT (external_id) and re-keys a
--                   renamed hotel by UPDATING external_id on the same row, so the id survives. KNOWN EDGE: a hotel the importer cannot
--                   re-key is delisted and a NEW dark row is inserted; that new row is a different hotel with its own id, and it is
--                   not covered until switched. It is also dark until the hotels window opens.
--   dovec           the constant 'dovec' (the whole Döveç module is one partner: dovec_projects is rewritten by sync-dovec with the
--                   feed's text ids, which is exactly why the ref is not a project id).
--   north_houses, alasia_dorm, velesbit   code-defined partners (they are not rows). The ref equals the kind. The client reads
--                   partner_switches() (slice 3); phones on older builds ignore it. north_houses is also enforced in the database
--                   (the booking-request policy). Crunchy is an eatery row, not here.
--   home_services, pets   LOCKED: shown in the directory with no switch (the provider rule stays whole; hiding one is a manual
--                   job). Neither can ever be switched off here (LOCKED_KIND, and the table CHECK refuses the kind).
--
-- WHO CAN SEE AN OFF PARTNER (the bypass decision)
--   * ADMINS bypass the hide on every table: OFF is "instant hide for the public", and an admin must still see the row to
--     manage it, switch it back within 5 minutes, or run the go-live path.
--   * PREVIEWERS (is_previewer(): the ADA Preview key) do NOT bypass it, anywhere. An OFF partner is hidden from a Preview phone too:
--     the kill switch is stricter than the "unpublished" state, whose preview policies pair is_previewer() with NOT is_active (the
--     is_previewer() reuse contract, verify_schema 20261255, counts exactly those policies and none of this file's). So the app
--     shows plain "Hidden" for an OFF partner, and "Hidden, Preview only" stays for partners that are simply not yet active.
--     Everyone else (anon, guests, customers, providers) sees nothing of an OFF partner.
--   * The order trigger and the booking policy have NO bypass: nobody orders from or books an OFF partner, admins included.
--
-- POLICIES IN PLAIN ENGLISH (all RESTRICTIVE: they only ever take rows away, never add any; every existing permissive policy
-- stays exactly as it was)
--   partner_off_hide, SELECT, anon + authenticated, on each parent table: a row is readable only when its partner is NOT on the
--     off list, OR the reader is an admin.
--     vehicles: a private seller's listing (dealer_id NULL) is never affected. properties: a listing with no agency is never
--     affected. dovec_projects: all projects hide together when dovec is off.
--   pbr_partner_off, INSERT, anon + authenticated, on partner_booking_requests: a request for north_houses is refused while
--     north_houses is off; requests for any other partner pass this policy. The table's existing policies are unchanged.
--   Nobody gains any read or write: no permissive policy is added anywhere.
--
-- WHO CAN READ / WRITE WHAT AFTER THIS FILE
--   private.partner_off: nobody through the API (no privilege for PUBLIC / anon / authenticated / service_role; RLS on, no policy).
--     Written only by the admin functions below (owner postgres) and by a future go-live migration.
--   private.partner_off_refs(kind): EXECUTE for anon and authenticated ONLY, because the policies above are evaluated as those
--     roles; it returns the refs that are off and nothing else. service_role bypasses RLS and needs no grant. The private schema is not
--     exposed by the API, so it is not callable over REST.
--   public.partner_switches(): EXECUTE for anon, authenticated and service_role (the dovec-lead function reads it with the service
--     role). It returns four booleans.
--   The four admin functions: EXECUTE for authenticated only (revoked from PUBLIC, anon, service_role); each refuses at its first
--     statement with NOT_ADMIN unless the caller is an admin with a real (non-guest) session.
--
-- Refusal codes (RAISE message, SQLSTATE P0001 unless noted):
--   NOT_ADMIN (42501) · BAD_KIND · LOCKED_KIND · NOT_FOUND · ALREADY_OFF · NOT_OFF · UNDO_EXPIRED · PARTNER_OFF (order trigger).
--
-- Public logs: no ids, names or counts are printed. The self-test borrows real rows inside a sub-transaction that always rolls back.
-- Apply: with the other slice-0 files in ONE supabase-migrate run (name order, after 20261270); dry first, then -f apply=true after Berke's go.
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ─── Pre-state ──────────────────────────────────────────────────────────────
DO $$
DECLARE
  t text;
  v_n int;
BEGIN
  IF to_regclass('private.admin_audit') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: private.admin_audit is missing (20261270 first). Nothing applied.';
  END IF;
  IF to_regclass('public.eatery_partners') IS NULL OR to_regclass('public.eatery_orders') IS NULL OR to_regclass('public.dealers') IS NULL
     OR to_regclass('public.vehicles') IS NULL OR to_regclass('public.towing_companies') IS NULL OR to_regclass('public.driving_schools') IS NULL
     OR to_regclass('public.properties') IS NULL OR to_regclass('public.estate_agencies') IS NULL OR to_regclass('public.dovec_projects') IS NULL
     OR to_regclass('public.dovec_settings') IS NULL OR to_regclass('public.hotels') IS NULL OR to_regclass('public.partner_booking_requests') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: a partner table this file needs is missing. Nothing applied.';
  END IF;
  IF to_regprocedure('public.is_admin()') IS NULL OR to_regprocedure('public.is_anonymous_session()') IS NULL OR to_regprocedure('auth.uid()') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: an auth helper this file relies on is missing. Nothing applied.';
  END IF;
  IF (SELECT count(*) FROM information_schema.columns
       WHERE table_schema = 'public'
         AND (table_name, column_name) IN (('dealers', 'is_demo'), ('dealers', 'is_active'), ('vehicles', 'dealer_id'), ('properties', 'agency_id'),
                                           ('properties', 'source'), ('hotels', 'delisted_at'), ('hotels', 'is_active'), ('estate_agencies', 'status'),
                                           ('dovec_settings', 'published'), ('eatery_orders', 'partner_id'), ('partner_booking_requests', 'partner'),
                                           ('driving_school_branches', 'school_id'), ('eatery_menu_items', 'partner_id'))) <> 13 THEN
    RAISE EXCEPTION 'REFUSING: a column this file reads is missing. Nothing applied.';
  END IF;
  IF to_regclass('private.partner_off') IS NOT NULL
     OR EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                 WHERE (n.nspname = 'public' AND p.proname IN ('partner_switches', 'admin_partner_directory', 'admin_partner_listings',
                                                              'admin_set_partner_off', 'admin_undo_partner_off'))
                    OR (n.nspname = 'private' AND p.proname IN ('partner_off_refs', 'partner_ref_exists', 'partner_off_forget_user',
                                                               'eatery_order_partner_off_guard'))) THEN
    RAISE EXCEPTION 'REFUSING: this file''s objects already exist. Nothing applied.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE (policyname = 'partner_off_hide') OR (tablename = 'partner_booking_requests' AND policyname = 'pbr_partner_off')) THEN
    RAISE EXCEPTION 'REFUSING: a policy of this file already exists. Nothing applied.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgname IN ('eatery_orders_partner_off', 'partner_off_forget_user') AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'REFUSING: a trigger of this file already exists. Nothing applied.';
  END IF;
  -- the policy counts of every table this file touches, read BEFORE the change: the assertion block below proves each grew by exactly one
  FOREACH t IN ARRAY ARRAY['eatery_partners', 'dealers', 'vehicles', 'towing_companies', 'driving_schools', 'properties', 'dovec_projects', 'hotels', 'partner_booking_requests'] LOOP
    SELECT count(*) INTO v_n FROM pg_policies WHERE schemaname = 'public' AND tablename = t;
    PERFORM set_config('ada_s0a.pre_' || t, v_n::text, true);
  END LOOP;
END $$;

-- ─── 1. The switch table and the off list ───────────────────────────────────
-- One row per (kind, ref) that has EVER been switched off; off = true means off now. No foreign keys (an FK to users has broken
-- account deletion before): off_by / on_by are plain values, nulled when the person is deleted (trigger below).
-- on_via says how it came back on: 'undo' (the phone, inside the 5-minute window) or 'migration' (the go-live path, written by a
-- migration that does UPDATE private.partner_off SET off = false, on_at = now(), on_via = 'migration' WHERE kind = ... AND ref = ...).
CREATE TABLE private.partner_off (
  kind      text        NOT NULL,
  ref       text        NOT NULL,
  off       boolean     NOT NULL,
  off_since timestamptz NOT NULL,
  off_by    uuid,
  on_at     timestamptz,
  on_by     uuid,
  on_via    text,
  CONSTRAINT partner_off_pkey PRIMARY KEY (kind, ref),
  CONSTRAINT partner_off_kind_check CHECK (kind IN ('eatery', 'dealer', 'towing', 'driving_school', 'estate_agency', 'hotel', 'dovec',
                                                   'north_houses', 'alasia_dorm', 'velesbit')),
  CONSTRAINT partner_off_ref_check CHECK (char_length(ref) BETWEEN 1 AND 64),
  CONSTRAINT partner_off_on_via_check CHECK (on_via IS NULL OR on_via IN ('undo', 'migration')),
  CONSTRAINT partner_off_state_check CHECK ((off AND on_at IS NULL AND on_via IS NULL) OR (NOT off AND on_at IS NOT NULL AND on_via IS NOT NULL))
);
ALTER TABLE private.partner_off ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.partner_off FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.partner_off IS
  'Partner kill switch: one row per (kind, ref) ever switched off; off = true means hidden from the public now. Written only by the SECURITY DEFINER admin functions (and a go-live migration); read by the RESTRICTIVE partner_off_hide policies through private.partner_off_refs. RLS on, no policy, no privilege for PUBLIC / anon / authenticated / service_role. No foreign keys. 20261271.';

-- The refs that are off for one kind. DEFINER because the table has no client privilege; STABLE so a policy can evaluate it once
-- per query (it is wrapped in a scalar sub-select in every policy, which makes it an InitPlan). Returns an empty array, never NULL.
CREATE FUNCTION private.partner_off_refs(p_kind text)
  RETURNS text[]
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
  SELECT COALESCE(array_agg(po.ref ORDER BY po.ref), ARRAY[]::text[])
    FROM private.partner_off po
   WHERE po.kind = p_kind AND po.off
$fn$;
ALTER FUNCTION private.partner_off_refs(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.partner_off_refs(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.partner_off_refs(text) TO anon, authenticated;

-- Does this (kind, ref) name a real partner? Not callable by any client role.
CREATE FUNCTION private.partner_ref_exists(p_kind text, p_ref text)
  RETURNS boolean
  LANGUAGE plpgsql
  STABLE
  SET search_path = ''
AS $fn$
BEGIN
  IF p_ref IS NULL THEN RETURN false; END IF;
  RETURN CASE p_kind
    WHEN 'eatery'         THEN EXISTS (SELECT 1 FROM public.eatery_partners x WHERE x.id::text = p_ref)
    WHEN 'dealer'         THEN EXISTS (SELECT 1 FROM public.dealers x WHERE x.id::text = p_ref AND NOT x.is_demo)
    WHEN 'towing'         THEN EXISTS (SELECT 1 FROM public.towing_companies x WHERE x.id::text = p_ref)
    WHEN 'driving_school' THEN EXISTS (SELECT 1 FROM public.driving_schools x WHERE x.id::text = p_ref)
    WHEN 'estate_agency'  THEN EXISTS (SELECT 1 FROM public.estate_agencies x WHERE x.id::text = p_ref
                                       AND EXISTS (SELECT 1 FROM public.properties pr WHERE pr.agency_id = x.id AND pr.source IS NOT NULL))
    WHEN 'hotel'          THEN EXISTS (SELECT 1 FROM public.hotels x WHERE x.id::text = p_ref)
    WHEN 'dovec'          THEN p_ref = 'dovec'
    WHEN 'north_houses'   THEN p_ref = 'north_houses'
    WHEN 'alasia_dorm'    THEN p_ref = 'alasia_dorm'
    WHEN 'velesbit'       THEN p_ref = 'velesbit'
    ELSE false
  END;
END
$fn$;
ALTER FUNCTION private.partner_ref_exists(text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.partner_ref_exists(text, text) FROM PUBLIC, anon, authenticated, service_role;

-- A deleted admin is nulled out of the switch table, like the audit log (same swallow: a privacy scrub must never block an
-- account deletion; RAISE LOG carries no id).
CREATE FUNCTION private.partner_off_forget_user()
  RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
BEGIN
  BEGIN
    UPDATE private.partner_off SET off_by = NULL WHERE off_by = OLD.id;
    UPDATE private.partner_off SET on_by = NULL WHERE on_by = OLD.id;
  EXCEPTION WHEN OTHERS THEN
    RAISE LOG 'partner_off_forget_user: scrub skipped (sqlstate %)', SQLSTATE;
  END;
  RETURN OLD;
END
$fn$;
ALTER FUNCTION private.partner_off_forget_user() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.partner_off_forget_user() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER partner_off_forget_user AFTER DELETE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION private.partner_off_forget_user();

-- ─── 2. The hide policies (8 parent tables) ─────────────────────────────────
-- Shape: NOT (the off list for this kind contains this row's ref) OR admin [OR previewer]. The off list is read in a scalar
-- sub-select so it is evaluated once per query, not once per row.
CREATE POLICY partner_off_hide ON public.eatery_partners AS RESTRICTIVE FOR SELECT TO anon, authenticated
  USING (NOT ((SELECT private.partner_off_refs('eatery')) @> ARRAY[id::text]) OR (SELECT public.is_admin()));

CREATE POLICY partner_off_hide ON public.dealers AS RESTRICTIVE FOR SELECT TO anon, authenticated
  USING (NOT ((SELECT private.partner_off_refs('dealer')) @> ARRAY[id::text]) OR (SELECT public.is_admin()));

CREATE POLICY partner_off_hide ON public.vehicles AS RESTRICTIVE FOR SELECT TO anon, authenticated
  USING (dealer_id IS NULL OR NOT ((SELECT private.partner_off_refs('dealer')) @> ARRAY[dealer_id::text]) OR (SELECT public.is_admin()));

CREATE POLICY partner_off_hide ON public.towing_companies AS RESTRICTIVE FOR SELECT TO anon, authenticated
  USING (NOT ((SELECT private.partner_off_refs('towing')) @> ARRAY[id::text]) OR (SELECT public.is_admin()));

CREATE POLICY partner_off_hide ON public.driving_schools AS RESTRICTIVE FOR SELECT TO anon, authenticated
  USING (NOT ((SELECT private.partner_off_refs('driving_school')) @> ARRAY[id::text]) OR (SELECT public.is_admin()));

CREATE POLICY partner_off_hide ON public.properties AS RESTRICTIVE FOR SELECT TO anon, authenticated
  USING (agency_id IS NULL OR NOT ((SELECT private.partner_off_refs('estate_agency')) @> ARRAY[agency_id::text]) OR (SELECT public.is_admin()));

CREATE POLICY partner_off_hide ON public.dovec_projects AS RESTRICTIVE FOR SELECT TO anon, authenticated
  USING (NOT ((SELECT private.partner_off_refs('dovec')) @> ARRAY['dovec']) OR (SELECT public.is_admin()));

CREATE POLICY partner_off_hide ON public.hotels AS RESTRICTIVE FOR SELECT TO anon, authenticated
  USING (NOT ((SELECT private.partner_off_refs('hotel')) @> ARRAY[id::text]) OR (SELECT public.is_admin()));

-- ─── 3. Orders: no new order for an OFF eatery (create_eatery_order is DEFINER and bypasses RLS) ───
CREATE FUNCTION private.eatery_order_partner_off_guard()
  RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
BEGIN
  IF private.partner_off_refs('eatery') @> ARRAY[NEW.partner_id::text] THEN
    RAISE EXCEPTION 'PARTNER_OFF' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$fn$;
ALTER FUNCTION private.eatery_order_partner_off_guard() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.eatery_order_partner_off_guard() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER eatery_orders_partner_off BEFORE INSERT ON public.eatery_orders
  FOR EACH ROW EXECUTE FUNCTION private.eatery_order_partner_off_guard();

-- ─── 4. North Houses booking requests ───────────────────────────────────────
CREATE POLICY pbr_partner_off ON public.partner_booking_requests AS RESTRICTIVE FOR INSERT TO anon, authenticated
  WITH CHECK (partner IS DISTINCT FROM 'north_houses' OR NOT ((SELECT private.partner_off_refs('north_houses')) @> ARRAY['north_houses']));

-- ─── 5. partner_switches(): the one anon-callable function ──────────────────
-- true = shown. Booleans only (no ids, no timestamps, no names of anything else).
CREATE FUNCTION public.partner_switches()
  RETURNS jsonb
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
  SELECT jsonb_build_object(
    'north_houses', NOT (private.partner_off_refs('north_houses') @> ARRAY['north_houses']),
    'alasia_dorm',  NOT (private.partner_off_refs('alasia_dorm')  @> ARRAY['alasia_dorm']),
    'velesbit',     NOT (private.partner_off_refs('velesbit')     @> ARRAY['velesbit']),
    'dovec',        NOT (private.partner_off_refs('dovec')        @> ARRAY['dovec']))
$fn$;
ALTER FUNCTION public.partner_switches() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.partner_switches() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.partner_switches() TO anon, authenticated, service_role;
COMMENT ON FUNCTION public.partner_switches() IS 'Anon-callable: which code-defined partners are on (north_houses, alasia_dorm, velesbit, dovec); true = shown. Booleans only. 20261271.';

-- ─── 6. The admin functions ─────────────────────────────────────────────────
CREATE FUNCTION public.admin_partner_directory()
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
    SELECT jsonb_agg(x.j ORDER BY x.sort, x.kind, x.name, x.ref)
      FROM (
        SELECT i.sort, i.kind, i.name, i.ref,
               jsonb_build_object('kind', i.kind, 'ref', i.ref, 'name', i.name, 'live', i.live, 'locked', i.locked,
                                  'off', COALESCE(po.off, false),
                                  'off_since', CASE WHEN COALESCE(po.off, false) THEN po.off_since END,
                                  'can_undo', COALESCE(po.off AND now() <= po.off_since + interval '5 minutes', false),
                                  'undo_until', CASE WHEN COALESCE(po.off, false) THEN po.off_since + interval '5 minutes' END) AS j
          FROM (
            SELECT 10 AS sort, 'eatery'::text AS kind, p.id::text AS ref, p.name::text AS name, p.is_active AS live, false AS locked
              FROM public.eatery_partners p
            UNION ALL SELECT 20, 'dealer', d.id::text, d.name::text, d.is_active, false FROM public.dealers d WHERE NOT d.is_demo
            UNION ALL SELECT 30, 'towing', t.id::text, t.name::text, t.is_active, false FROM public.towing_companies t
            UNION ALL SELECT 40, 'driving_school', s.id::text, s.name::text, s.is_active, false FROM public.driving_schools s
            UNION ALL SELECT 50, 'estate_agency', a.id::text, a.name::text, a.status = 'active', false
              FROM public.estate_agencies a
             WHERE EXISTS (SELECT 1 FROM public.properties pr WHERE pr.agency_id = a.id AND pr.source IS NOT NULL)
            UNION ALL SELECT 60, 'hotel', h.id::text, h.name::text, true, false FROM public.hotels h WHERE h.is_active AND h.delisted_at IS NULL
            UNION ALL SELECT 70, 'dovec', 'dovec', 'Döveç', COALESCE((SELECT st.published FROM public.dovec_settings st WHERE st.id = 1), false), false
            UNION ALL SELECT 80, 'north_houses', 'north_houses', 'North Houses', NULL::boolean, false
            UNION ALL SELECT 81, 'alasia_dorm', 'alasia_dorm', 'Alasia Dorm', NULL::boolean, false
            UNION ALL SELECT 82, 'velesbit', 'velesbit', 'Velesbit', NULL::boolean, false
            UNION ALL SELECT 90, 'home_services', NULL::text, 'Home services', NULL::boolean, true
            UNION ALL SELECT 91, 'pets', NULL::text, 'Pets', NULL::boolean, true
          ) i
          LEFT JOIN private.partner_off po ON po.kind = i.kind AND po.ref = i.ref
      ) x), '[]'::jsonb);
END
$fn$;

CREATE FUNCTION public.admin_partner_listings(p_kind text, p_ref text)
  RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
DECLARE
  v_out jsonb;
BEGIN
  IF NOT public.is_admin() OR public.is_anonymous_session() THEN
    RAISE EXCEPTION 'NOT_ADMIN' USING ERRCODE = '42501';
  END IF;
  IF p_kind IN ('home_services', 'pets') THEN
    RAISE EXCEPTION 'LOCKED_KIND' USING ERRCODE = 'P0001';
  END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('eatery', 'dealer', 'towing', 'driving_school', 'estate_agency', 'hotel', 'dovec', 'north_houses', 'alasia_dorm', 'velesbit') THEN
    RAISE EXCEPTION 'BAD_KIND' USING ERRCODE = 'P0001';
  END IF;
  IF NOT private.partner_ref_exists(p_kind, p_ref) THEN
    RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;
  v_out := CASE p_kind
    WHEN 'eatery' THEN (
      SELECT COALESCE(jsonb_agg(jsonb_build_object('id', m.id, 'name', m.name, 'section', m.section, 'available', m.is_available) ORDER BY m.section_order, m.sort_order, m.id), '[]'::jsonb)
        FROM (SELECT * FROM public.eatery_menu_items i WHERE i.partner_id::text = p_ref ORDER BY i.section_order, i.sort_order, i.id LIMIT 300) m)
    WHEN 'dealer' THEN (
      SELECT COALESCE(jsonb_agg(jsonb_build_object('id', v.id, 'make', v.make, 'model', v.model, 'year', v.year, 'status', v.status) ORDER BY v.make, v.model, v.id), '[]'::jsonb)
        FROM (SELECT * FROM public.vehicles x WHERE x.dealer_id::text = p_ref ORDER BY x.make, x.model, x.id LIMIT 300) v)
    WHEN 'driving_school' THEN (
      SELECT COALESCE(jsonb_agg(jsonb_build_object('id', b.id, 'region', b.region) ORDER BY b.sort_order, b.id), '[]'::jsonb)
        FROM (SELECT * FROM public.driving_school_branches y WHERE y.school_id::text = p_ref ORDER BY y.sort_order, y.id LIMIT 300) b)
    WHEN 'estate_agency' THEN (
      SELECT COALESCE(jsonb_agg(jsonb_build_object('id', q.id, 'title', q.title, 'status', q.status) ORDER BY q.title, q.id), '[]'::jsonb)
        FROM (SELECT * FROM public.properties z WHERE z.agency_id::text = p_ref ORDER BY z.title, z.id LIMIT 300) q)
    WHEN 'dovec' THEN (
      SELECT COALESCE(jsonb_agg(jsonb_build_object('id', d.id, 'name', d.name, 'listed', d.listed) ORDER BY d.name, d.id), '[]'::jsonb)
        FROM (SELECT * FROM public.dovec_projects w ORDER BY w.name, w.id LIMIT 300) d)
    ELSE '[]'::jsonb
  END;
  RETURN v_out;
END
$fn$;

CREATE FUNCTION public.admin_set_partner_off(p_kind text, p_ref text)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
DECLARE
  v_since timestamptz;
BEGIN
  IF NOT public.is_admin() OR public.is_anonymous_session() THEN
    RAISE EXCEPTION 'NOT_ADMIN' USING ERRCODE = '42501';
  END IF;
  IF p_kind IN ('home_services', 'pets') THEN
    RAISE EXCEPTION 'LOCKED_KIND' USING ERRCODE = 'P0001';
  END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('eatery', 'dealer', 'towing', 'driving_school', 'estate_agency', 'hotel', 'dovec', 'north_houses', 'alasia_dorm', 'velesbit') THEN
    RAISE EXCEPTION 'BAD_KIND' USING ERRCODE = 'P0001';
  END IF;
  IF NOT private.partner_ref_exists(p_kind, p_ref) THEN
    RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;
  -- One atomic statement: a first hide inserts; a re-hide of a partner that is currently ON updates the row (and clears the
  -- on-side columns); a partner already OFF matches the WHERE and returns no row, so its original off_since is never touched.
  INSERT INTO private.partner_off AS po (kind, ref, off, off_since, off_by)
  VALUES (p_kind, p_ref, true, now(), auth.uid())
  ON CONFLICT (kind, ref) DO UPDATE
    SET off = true, off_since = now(), off_by = auth.uid(), on_at = NULL, on_by = NULL, on_via = NULL
    WHERE NOT po.off
  RETURNING po.off_since INTO v_since;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ALREADY_OFF' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO private.admin_audit (actor_id, action, target_kind, target_ref, detail)
  VALUES (auth.uid(), 'partner_off', 'partner', p_kind || ':' || p_ref, jsonb_build_object('kind', p_kind));
  RETURN jsonb_build_object('kind', p_kind, 'ref', p_ref, 'off', true, 'off_since', v_since, 'undo_until', v_since + interval '5 minutes');
END
$fn$;

CREATE FUNCTION public.admin_undo_partner_off(p_kind text, p_ref text)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
DECLARE
  v_off   boolean;
  v_since timestamptz;
BEGIN
  IF NOT public.is_admin() OR public.is_anonymous_session() THEN
    RAISE EXCEPTION 'NOT_ADMIN' USING ERRCODE = '42501';
  END IF;
  IF p_kind IN ('home_services', 'pets') THEN
    RAISE EXCEPTION 'LOCKED_KIND' USING ERRCODE = 'P0001';
  END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('eatery', 'dealer', 'towing', 'driving_school', 'estate_agency', 'hotel', 'dovec', 'north_houses', 'alasia_dorm', 'velesbit') THEN
    RAISE EXCEPTION 'BAD_KIND' USING ERRCODE = 'P0001';
  END IF;
  -- The row lock makes the window check and the write one step: two admins undoing at once queue, the second sees NOT_OFF.
  SELECT po.off, po.off_since INTO v_off, v_since
    FROM private.partner_off po WHERE po.kind = p_kind AND po.ref = p_ref FOR UPDATE;
  IF NOT FOUND OR v_off IS NOT TRUE THEN
    RAISE EXCEPTION 'NOT_OFF' USING ERRCODE = 'P0001';
  END IF;
  IF now() > v_since + interval '5 minutes' THEN
    RAISE EXCEPTION 'UNDO_EXPIRED' USING ERRCODE = 'P0001';
  END IF;
  UPDATE private.partner_off SET off = false, on_at = now(), on_by = auth.uid(), on_via = 'undo'
   WHERE kind = p_kind AND ref = p_ref;
  INSERT INTO private.admin_audit (actor_id, action, target_kind, target_ref, detail)
  VALUES (auth.uid(), 'partner_undo_off', 'partner', p_kind || ':' || p_ref, jsonb_build_object('kind', p_kind, 'on_via', 'undo'));
  RETURN jsonb_build_object('kind', p_kind, 'ref', p_ref, 'off', false);
END
$fn$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.admin_partner_directory()', 'public.admin_partner_listings(text,text)',
                           'public.admin_set_partner_off(text,text)', 'public.admin_undo_partner_off(text,text)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, service_role', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
END $$;

COMMENT ON FUNCTION public.admin_partner_directory() IS 'Admin only: every partner module and its state (live, off, off_since, can_undo, locked) as a jsonb array; home_services and pets appear locked with no switch. 20261271.';
COMMENT ON FUNCTION public.admin_partner_listings(text, text) IS 'Admin only, read-only: the listings (menu items, cars, branches, properties, projects) of one partner, up to 300; refuses BAD_KIND, LOCKED_KIND, NOT_FOUND. 20261271.';
COMMENT ON FUNCTION public.admin_set_partner_off(text, text) IS 'Admin only: hide one partner from the public (OFF only). Refuses BAD_KIND, LOCKED_KIND, NOT_FOUND, ALREADY_OFF (the original off_since is kept); audited. 20261271.';
COMMENT ON FUNCTION public.admin_undo_partner_off(text, text) IS 'Admin only: switch a partner back ON, only within 5 minutes of its own hide (row-locked); else UNDO_EXPIRED (after that ON is the go-live migration). Refuses NOT_OFF, BAD_KIND, LOCKED_KIND; audited with on_via undo. 20261271.';

-- ─── Self-test (inside the transaction; the sentinel raise rolls every change back) ──────
-- Real rows are borrowed (an admin, a customer, one anon-visible partner per table) and switched only inside the sub-transaction.
-- A table with no anon-visible row at apply time is skipped by name (it is covered by the harness fixture and by verify after
-- apply); at least one table must be exercised. Output carries step numbers, codes and table names only.
DO $$
DECLARE
  v_admin   uuid;
  v_cust    uuid;
  cl_admin  text;
  cl_guest  text;
  cl_cust   text;
  k         record;
  r         record;
  v_ref     text;
  v_row     text;
  v_phase   int;
  v_who     int;
  v_cnt     int[];
  v_n       int;
  v_msg     text;
  v_state   text;
  v_ok      boolean;
  v_pass    boolean;
  v_done    int := 0;
  v_skipped text := '';
  v_ek      text;   -- the kind and ref the function-level steps work on
  v_er      text;
  v_eatery  text;
  v_claims0 text := current_setting('request.jwt.claims', true);
BEGIN
  SELECT p.id INTO v_admin FROM public.profiles p JOIN auth.users u ON u.id = p.id
   WHERE p.role = 'admin' AND NOT u.is_anonymous ORDER BY p.id LIMIT 1;
  SELECT p.id INTO v_cust FROM public.profiles p JOIN auth.users u ON u.id = p.id
   WHERE p.role = 'customer' AND NOT u.is_anonymous ORDER BY p.id LIMIT 1;
  IF v_admin IS NULL OR v_cust IS NULL THEN
    RAISE EXCEPTION 'S0A_SELFTEST: need one admin and one customer profile to run the controls with';
  END IF;
  cl_admin := json_build_object('sub', v_admin, 'role', 'authenticated')::text;
  cl_guest := json_build_object('sub', v_admin, 'role', 'authenticated', 'is_anonymous', true)::text;
  cl_cust  := json_build_object('sub', v_cust,  'role', 'authenticated')::text;

  BEGIN
    -- ── Part 1: each table, anon / customer / admin, before / off / after undo ─────────────────────────────
    -- k.expr is the partner ref as the table sees it; parent tables and the children that read through them are both listed.
    FOR k IN
      SELECT * FROM (VALUES
        (1,  'eatery',         'public.eatery_partners',        'id::text'),
        (2,  'eatery',         'public.eatery_menu_items',      'partner_id::text'),
        (3,  'eatery',         'public.eatery_photos',          'partner_id::text'),
        (4,  'dealer',         'public.dealers',                'id::text'),
        (5,  'dealer',         'public.vehicles',               'dealer_id::text'),
        (6,  'dealer',         'public.vehicle_images',         '(SELECT v.dealer_id::text FROM public.vehicles v WHERE v.id = vehicle_images.vehicle_id)'),
        (7,  'towing',         'public.towing_companies',       'id::text'),
        (8,  'driving_school', 'public.driving_schools',        'id::text'),
        (9,  'driving_school', 'public.driving_school_branches','school_id::text'),
        (10, 'estate_agency',  'public.properties',             'agency_id::text'),
        (11, 'estate_agency',  'public.property_images',        '(SELECT p.agency_id::text FROM public.properties p WHERE p.id = property_images.property_id)'),
        (12, 'dovec',          'public.dovec_projects',         '''dovec''::text'),
        (13, 'hotel',          'public.hotels',                 'id::text')
      ) s(o, kind, tbl, expr) ORDER BY o
    LOOP
      -- Pick one ROW (by its id; a system column such as ctid needs table-level SELECT, which column-granted tables do not give anon)
      -- that anon can see (so the control is real), then read its ref as the owner (no RLS), then count THAT ROW as each caller. Counting by row, not by ref, keeps a child's check honest: a child whose ref is computed through its parent would
      -- otherwise read 0 merely because the parent is hidden.
      PERFORM set_config('request.jwt.claims', '', true);
      EXECUTE 'SET LOCAL ROLE anon';
      EXECUTE format('SELECT id::text FROM %s WHERE (%s) IS NOT NULL ORDER BY id::text LIMIT 1', k.tbl, k.expr) INTO v_row;
      EXECUTE 'SET LOCAL ROLE postgres';
      IF v_row IS NULL THEN
        v_skipped := v_skipped || ' ' || k.tbl;
        CONTINUE;
      END IF;
      EXECUTE format('SELECT (%s) FROM %s WHERE id::text = %L', k.expr, k.tbl, v_row) INTO v_ref;
      v_done := v_done + 1;
      IF v_ek IS NULL AND k.tbl IN ('public.eatery_partners', 'public.towing_companies', 'public.hotels', 'public.dealers', 'public.driving_schools') THEN
        v_ek := k.kind; v_er := v_ref;
      END IF;
      IF k.tbl = 'public.eatery_partners' THEN v_eatery := v_ref; END IF;
      FOR v_phase IN 1..3 LOOP
        IF v_phase = 2 THEN
          INSERT INTO private.partner_off (kind, ref, off, off_since, off_by) VALUES (k.kind, v_ref, true, now(), v_admin)
            ON CONFLICT (kind, ref) DO UPDATE SET off = true, off_since = now(), on_at = NULL, on_by = NULL, on_via = NULL;
        ELSIF v_phase = 3 THEN
          UPDATE private.partner_off SET off = false, on_at = now(), on_by = v_admin, on_via = 'undo' WHERE kind = k.kind AND ref = v_ref;
        END IF;
        v_cnt := ARRAY[0, 0, 0];
        FOR v_who IN 1..3 LOOP
          PERFORM set_config('request.jwt.claims', CASE v_who WHEN 1 THEN '' WHEN 2 THEN cl_cust ELSE cl_admin END, true);
          EXECUTE CASE v_who WHEN 1 THEN 'SET LOCAL ROLE anon' ELSE 'SET LOCAL ROLE authenticated' END;
          EXECUTE format('SELECT count(*) FROM %s WHERE id::text = %L', k.tbl, v_row) INTO v_n;
          v_cnt[v_who] := v_n;
        END LOOP;
        EXECUTE 'SET LOCAL ROLE postgres';
        PERFORM set_config('request.jwt.claims', '', true);
        -- phase 1 / 3: everybody sees it (the positive control for the hide); phase 2: anon and customer see none, the admin still sees it
        IF v_phase <> 2 AND (v_cnt[1] = 0 OR v_cnt[2] = 0 OR v_cnt[3] = 0) THEN
          RAISE EXCEPTION 'S0A_SELFTEST part 1 (%, phase %): a partner that is ON is not visible to everyone (anon %, customer %, admin %)', k.tbl, v_phase, v_cnt[1] > 0, v_cnt[2] > 0, v_cnt[3] > 0;
        END IF;
        IF v_phase = 2 AND (v_cnt[1] <> 0 OR v_cnt[2] <> 0 OR v_cnt[3] = 0) THEN
          RAISE EXCEPTION 'S0A_SELFTEST part 1 (%): OFF must hide from anon and customer and not from the admin (anon %, customer %, admin %)', k.tbl, v_cnt[1] > 0, v_cnt[2] > 0, v_cnt[3] > 0;
        END IF;
      END LOOP;
    END LOOP;
    IF v_done = 0 THEN
      RAISE EXCEPTION 'S0A_SELFTEST: no table had an anon-visible row to borrow, the hide was not exercised at all';
    END IF;
    RAISE NOTICE 'S0A_SELFTEST part 1: % table checks ran; skipped (no anon-visible row):%', v_done, COALESCE(NULLIF(v_skipped, ''), ' none');
    IF v_ek IS NULL THEN
      RAISE EXCEPTION 'S0A_SELFTEST: no parent partner row to run the function-level steps on';
    END IF;

    -- ── Part 2: the functions, the order trigger, the booking policy, partner_switches ──────────────────────
    FOR r IN
      SELECT * FROM (
        -- Group 1: every admin function x every kind of caller (the admin row is each denial's positive control; set_off / undo are
        -- driven for the admin in group 2, where their state matters).
        SELECT 1 AS g, c.o AS o1, f.o AS o2, f.fname || ' / ' || c.cname AS label, c.claims, c.dbrole, f.stmt, c.want
          FROM (VALUES
                  (1, 'directory', 'SELECT public.admin_partner_directory()'),
                  (2, 'listings',  format('SELECT public.admin_partner_listings(%L, %L)', v_ek, v_er)),
                  (3, 'set_off',   format('SELECT public.admin_set_partner_off(%L, %L)', v_ek, v_er)),
                  (4, 'undo',      format('SELECT public.admin_undo_partner_off(%L, %L)', v_ek, v_er))
               ) f(o, fname, stmt)
          CROSS JOIN (VALUES
                  (1, 'customer',               cl_cust,  'authenticated', 'NOT_ADMIN'),
                  (2, 'admin sub, guest flag',  cl_guest, 'authenticated', 'NOT_ADMIN'),
                  (3, 'signed in, no sub',      '',       'authenticated', 'NOT_ADMIN'),
                  (4, 'anon role',              '',       'anon',          'PERM'),
                  (5, 'admin',                  cl_admin, 'authenticated', 'OK')
               ) c(o, cname, claims, dbrole, want)
         WHERE NOT (f.o IN (3, 4) AND c.o = 5)
        UNION ALL
        SELECT 2, s.n, 0, s.label, s.claims, s.dbrole, s.stmt, s.want
          FROM (VALUES
            (10, 'refusal: unknown kind', cl_admin, 'authenticated', format('SELECT public.admin_set_partner_off(%L, %L)', 'nope', v_er), 'BAD_KIND'),
            (11, 'refusal: null kind', cl_admin, 'authenticated', format('SELECT public.admin_set_partner_off(NULL, %L)', v_er), 'BAD_KIND'),
            (12, 'refusal: home_services is locked', cl_admin, 'authenticated', format('SELECT public.admin_set_partner_off(%L, %L)', 'home_services', 'x'), 'LOCKED_KIND'),
            (13, 'refusal: pets is locked', cl_admin, 'authenticated', format('SELECT public.admin_set_partner_off(%L, %L)', 'pets', 'x'), 'LOCKED_KIND'),
            (14, 'refusal: undo of a locked kind', cl_admin, 'authenticated', format('SELECT public.admin_undo_partner_off(%L, %L)', 'pets', 'x'), 'LOCKED_KIND'),
            (15, 'refusal: listings of a locked kind', cl_admin, 'authenticated', format('SELECT public.admin_partner_listings(%L, %L)', 'home_services', 'x'), 'LOCKED_KIND'),
            (16, 'refusal: unknown ref', cl_admin, 'authenticated', format('SELECT public.admin_set_partner_off(%L, %L)', v_ek, gen_random_uuid()::text), 'NOT_FOUND'),
            (17, 'refusal: a code partner with the wrong ref', cl_admin, 'authenticated', format('SELECT public.admin_set_partner_off(%L, %L)', 'north_houses', 'x'), 'NOT_FOUND'),
            (18, 'refusal: listings of an unknown ref', cl_admin, 'authenticated', format('SELECT public.admin_partner_listings(%L, %L)', v_ek, gen_random_uuid()::text), 'NOT_FOUND'),
            (19, 'refusal: unknown kind on listings', cl_admin, 'authenticated', format('SELECT public.admin_partner_listings(%L, %L)', 'nope', 'x'), 'BAD_KIND'),
            (20, 'refusal: undo of a partner that is on', cl_admin, 'authenticated', format('SELECT public.admin_undo_partner_off(%L, %L)', v_ek, v_er), 'NOT_OFF'),
            (21, 'directory: a jsonb array that lists both locked kinds with no switch', cl_admin, 'authenticated',
                 'SELECT 1 / CASE WHEN jsonb_typeof(public.admin_partner_directory()) = ''array'' AND (SELECT count(*) FROM jsonb_array_elements(public.admin_partner_directory()) e WHERE e ->> ''kind'' IN (''home_services'', ''pets'') AND (e ->> ''locked'')::boolean AND NOT (e ->> ''off'')::boolean) = 2 THEN 1 ELSE 0 END', 'OK'),
            (22, 'listings: a jsonb array', cl_admin, 'authenticated',
                 format('SELECT 1 / CASE WHEN jsonb_typeof(public.admin_partner_listings(%L, %L)) = %L THEN 1 ELSE 0 END', v_ek, v_er, 'array'), 'OK'),
            (23, 'partner_switches: anon, everything on to start with (positive control)', '', 'anon',
                 'SELECT 1 / CASE WHEN public.partner_switches() = ''{"dovec": true, "velesbit": true, "alasia_dorm": true, "north_houses": true}''::jsonb THEN 1 ELSE 0 END', 'OK'),
            (30, 'off: the admin hides the partner', cl_admin, 'authenticated', format('SELECT public.admin_set_partner_off(%L, %L)', v_ek, v_er), 'OK'),
            (31, 'off: ... and it is on the off list with the caller as actor', '', 'postgres',
                 format('SELECT 1 / CASE WHEN (SELECT count(*) FROM private.partner_off WHERE kind = %L AND ref = %L AND off AND off_by = %L AND on_via IS NULL AND off_since = now()) = 1 THEN 1 ELSE 0 END', v_ek, v_er, v_admin), 'OK'),
            (32, 'off: age the hide by two minutes (the original off_since to keep)', '', 'postgres',
                 format('UPDATE private.partner_off SET off_since = now() - interval %L WHERE kind = %L AND ref = %L', '2 minutes', v_ek, v_er), 'OK'),
            (33, 'off: hiding it again is refused', cl_admin, 'authenticated', format('SELECT public.admin_set_partner_off(%L, %L)', v_ek, v_er), 'ALREADY_OFF'),
            (34, 'off: ... and the original off_since is untouched', '', 'postgres',
                 format('SELECT 1 / CASE WHEN (SELECT off_since FROM private.partner_off WHERE kind = %L AND ref = %L) = now() - interval %L THEN 1 ELSE 0 END', v_ek, v_er, '2 minutes'), 'OK'),
            (35, 'off: audited once, caller as actor', '', 'postgres',
                 format('SELECT 1 / CASE WHEN (SELECT count(*) FROM private.admin_audit WHERE action = %L AND target_kind = %L AND target_ref = %L AND actor_id = %L) = 1 THEN 1 ELSE 0 END', 'partner_off', 'partner', v_ek || ':' || v_er, v_admin), 'OK'),
            (36, 'off: the directory shows it off and still undoable', cl_admin, 'authenticated',
                 format('SELECT 1 / CASE WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(public.admin_partner_directory()) e WHERE e ->> %L = %L AND e ->> %L = %L AND (e ->> %L)::boolean AND (e ->> %L)::boolean) THEN 1 ELSE 0 END',
                        'kind', v_ek, 'ref', v_er, 'off', 'can_undo'), 'OK'),
            (40, 'undo: inside the window works', cl_admin, 'authenticated', format('SELECT public.admin_undo_partner_off(%L, %L)', v_ek, v_er), 'OK'),
            (41, 'undo: ... the row reads on, via undo, by the caller', '', 'postgres',
                 format('SELECT 1 / CASE WHEN (SELECT count(*) FROM private.partner_off WHERE kind = %L AND ref = %L AND NOT off AND on_via = %L AND on_by = %L AND on_at = now()) = 1 THEN 1 ELSE 0 END', v_ek, v_er, 'undo', v_admin), 'OK'),
            (42, 'undo: ... audited with on_via undo', '', 'postgres',
                 format('SELECT 1 / CASE WHEN (SELECT count(*) FROM private.admin_audit WHERE action = %L AND target_ref = %L AND detail ->> %L = %L) = 1 THEN 1 ELSE 0 END', 'partner_undo_off', v_ek || ':' || v_er, 'on_via', 'undo'), 'OK'),
            (43, 'undo: a second undo is NOT_OFF', cl_admin, 'authenticated', format('SELECT public.admin_undo_partner_off(%L, %L)', v_ek, v_er), 'NOT_OFF'),
            (44, 'undo: hide it again (a fresh window)', cl_admin, 'authenticated', format('SELECT public.admin_set_partner_off(%L, %L)', v_ek, v_er), 'OK'),
            (45, 'undo: ... the on-side columns were cleared', '', 'postgres',
                 format('SELECT 1 / CASE WHEN (SELECT count(*) FROM private.partner_off WHERE kind = %L AND ref = %L AND off AND on_at IS NULL AND on_by IS NULL AND on_via IS NULL) = 1 THEN 1 ELSE 0 END', v_ek, v_er), 'OK'),
            (46, 'undo: exactly 5 minutes after the hide is still allowed', '', 'postgres',
                 format('UPDATE private.partner_off SET off_since = now() - interval %L WHERE kind = %L AND ref = %L', '5 minutes', v_ek, v_er), 'OK'),
            (47, 'undo: ... and works', cl_admin, 'authenticated', format('SELECT public.admin_undo_partner_off(%L, %L)', v_ek, v_er), 'OK'),
            (48, 'undo: hide it once more and age it past the window', cl_admin, 'authenticated', format('SELECT public.admin_set_partner_off(%L, %L)', v_ek, v_er), 'OK'),
            (49, 'undo: 301 seconds old', '', 'postgres',
                 format('UPDATE private.partner_off SET off_since = now() - interval %L WHERE kind = %L AND ref = %L', '301 seconds', v_ek, v_er), 'OK'),
            (50, 'undo: past the window is UNDO_EXPIRED', cl_admin, 'authenticated', format('SELECT public.admin_undo_partner_off(%L, %L)', v_ek, v_er), 'UNDO_EXPIRED'),
            (51, 'undo: ... and the partner is still off', '', 'postgres',
                 format('SELECT 1 / CASE WHEN (SELECT off FROM private.partner_off WHERE kind = %L AND ref = %L) THEN 1 ELSE 0 END', v_ek, v_er), 'OK'),
            (52, 'undo: the directory no longer offers the undo', cl_admin, 'authenticated',
                 format('SELECT 1 / CASE WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(public.admin_partner_directory()) e WHERE e ->> %L = %L AND e ->> %L = %L AND (e ->> %L)::boolean AND NOT (e ->> %L)::boolean) THEN 1 ELSE 0 END',
                        'kind', v_ek, 'ref', v_er, 'off', 'can_undo'), 'OK'),
            (53, 'undo: the go-live path (a migration) can switch it on', '', 'postgres',
                 format('UPDATE private.partner_off SET off = false, on_at = now(), on_via = %L WHERE kind = %L AND ref = %L', 'migration', v_ek, v_er), 'OK'),
            (54, 'undo: ... and the row-state CHECK refuses a half-written state', '', 'postgres',
                 format('SELECT 1 / CASE WHEN (SELECT count(*) FROM private.partner_off WHERE kind = %L AND ref = %L AND NOT off AND on_via = %L) = 1 THEN 1 ELSE 0 END', v_ek, v_er, 'migration'), 'OK'),
            -- code-defined partners: partner_switches reflects the switch for anon, and only for the one partner
            (60, 'switches: hide north_houses', cl_admin, 'authenticated', format('SELECT public.admin_set_partner_off(%L, %L)', 'north_houses', 'north_houses'), 'OK'),
            (61, 'switches: anon sees north_houses false and the other three true', '', 'anon',
                 'SELECT 1 / CASE WHEN public.partner_switches() = ''{"dovec": true, "velesbit": true, "alasia_dorm": true, "north_houses": false}''::jsonb THEN 1 ELSE 0 END', 'OK'),
            (62, 'switches: a customer sees the same', cl_cust, 'authenticated',
                 'SELECT 1 / CASE WHEN (public.partner_switches() ->> ''north_houses'')::boolean = false THEN 1 ELSE 0 END', 'OK'),
            (63, 'booking: a North Houses request is refused while it is off (row-level security)', cl_cust, 'authenticated',
                 format('INSERT INTO public.partner_booking_requests (partner, apartment, check_in, check_out, guests) VALUES (%L, %L, current_date + 10, current_date + 12, 2)', 'north_houses', 'yasemin-2plus1'),
                 'RLS'),
            (64, 'switches: undo north_houses', cl_admin, 'authenticated', format('SELECT public.admin_undo_partner_off(%L, %L)', 'north_houses', 'north_houses'), 'OK'),
            (65, 'booking: ... and the same request works once it is back on (positive control)', cl_cust, 'authenticated',
                 format('INSERT INTO public.partner_booking_requests (partner, apartment, check_in, check_out, guests) VALUES (%L, %L, current_date + 10, current_date + 12, 2)', 'north_houses', 'yasemin-2plus1'), 'OK'),
            (66, 'switches: dovec off reads false for anon, the others stay true', cl_admin, 'authenticated', format('SELECT public.admin_set_partner_off(%L, %L)', 'dovec', 'dovec'), 'OK'),
            (67, 'switches: ... as anon', '', 'anon',
                 'SELECT 1 / CASE WHEN public.partner_switches() = ''{"dovec": false, "velesbit": true, "alasia_dorm": true, "north_houses": true}''::jsonb THEN 1 ELSE 0 END', 'OK')
          ) s(n, label, claims, dbrole, stmt, want)
      ) q
      ORDER BY q.g, q.o1, q.o2
    LOOP
      PERFORM set_config('request.jwt.claims', r.claims, true);
      EXECUTE 'SET LOCAL ROLE ' || quote_ident(r.dbrole);
      v_ok := true; v_msg := NULL; v_state := NULL;
      BEGIN
        EXECUTE r.stmt;
      EXCEPTION WHEN OTHERS THEN
        v_ok := false; v_msg := SQLERRM; v_state := SQLSTATE;
      END;
      EXECUTE 'SET LOCAL ROLE postgres';
      v_pass := CASE
        WHEN r.want = 'OK'   THEN v_ok
        WHEN r.want = 'PERM' THEN NOT v_ok AND v_state = '42501' AND v_msg LIKE 'permission denied%'
        WHEN r.want = 'RLS'  THEN NOT v_ok AND v_state = '42501' AND v_msg LIKE 'new row violates row-level security policy%'
        ELSE NOT v_ok AND v_msg = ANY (string_to_array(r.want, '|'))
      END;
      IF NOT v_pass THEN
        RAISE EXCEPTION 'S0A_SELFTEST step g% % (%): got [%] [%], wanted [%]', r.g, r.o1, r.label,
          CASE WHEN v_msg IS NULL THEN 'OK' WHEN v_msg ~ '^[A-Z_]{3,40}$' THEN v_msg ELSE '(withheld)' END, COALESCE(v_state, '-'), r.want;
      END IF;
    END LOOP;

    -- ── Part 3: the order trigger, on a borrowed eatery (an unrelated NOT NULL / CHECK failure is not a refusal; only PARTNER_OFF is) ──
    IF v_eatery IS NOT NULL THEN
      FOR v_phase IN 1..2 LOOP
        IF v_phase = 2 THEN
          INSERT INTO private.partner_off (kind, ref, off, off_since, off_by) VALUES ('eatery', v_eatery, true, now(), v_admin)
            ON CONFLICT (kind, ref) DO UPDATE SET off = true, off_since = now(), on_at = NULL, on_by = NULL, on_via = NULL;
        END IF;
        v_msg := NULL;
        BEGIN
          INSERT INTO public.eatery_orders (code, partner_id, lines, total, currency, created_by)
          VALUES ('SELFTEST' || v_phase, v_eatery::uuid, '[]'::jsonb, 0, 'TRY', v_cust);
        EXCEPTION WHEN OTHERS THEN
          v_msg := SQLERRM;
        END;
        IF v_phase = 1 AND v_msg IS NOT DISTINCT FROM 'PARTNER_OFF' THEN
          RAISE EXCEPTION 'S0A_SELFTEST order trigger: refused while the eatery is ON';
        END IF;
        IF v_phase = 2 AND v_msg IS DISTINCT FROM 'PARTNER_OFF' THEN
          RAISE EXCEPTION 'S0A_SELFTEST order trigger: an order for an OFF eatery was not refused with PARTNER_OFF (got [%])', CASE WHEN v_msg IS NULL THEN 'accepted' WHEN v_msg ~ '^[A-Z_]{3,40}$' THEN v_msg ELSE '(withheld)' END;
        END IF;
      END LOOP;
    ELSE
      RAISE NOTICE 'S0A_SELFTEST part 3 skipped: no anon-visible eatery to borrow';
    END IF;

    RAISE EXCEPTION 'S0A_SELFTEST_ROLLBACK';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM IS DISTINCT FROM 'S0A_SELFTEST_ROLLBACK' THEN
      IF SQLERRM LIKE 'S0A_SELFTEST%' THEN RAISE; END IF;
      RAISE EXCEPTION 'S0A_SELFTEST failed with sqlstate %, message %', SQLSTATE,
        CASE WHEN SQLERRM ~ '^[A-Z_]{3,40}$' THEN SQLERRM ELSE '(withheld)' END;
    END IF;
  END;
  PERFORM set_config('request.jwt.claims', COALESCE(v_claims0, ''), true);
  EXECUTE 'SET LOCAL ROLE postgres';

  -- the sub-transaction left nothing behind
  IF EXISTS (SELECT 1 FROM private.partner_off) OR EXISTS (SELECT 1 FROM private.admin_audit WHERE action IN ('partner_off', 'partner_undo_off')) THEN
    RAISE EXCEPTION 'the self-test did not roll back (partner_off / audit)';
  END IF;
END $$;

-- ─── Assertions: privileges, policies, triggers, search_content (catalog reads; nothing printed is user data) ───
DO $$
DECLARE
  f text;
  t text;
  v_n int;
  v_pre int;
  v_names text;
  v_def text;
  v_denied boolean;
  v_ok boolean;
  v_role text;
  v_pre_txt text;
BEGIN
  -- private.partner_off: RLS on, no policy, no privilege for any client role (table + columns), a real denial per role, owner control
  IF NOT COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('private.partner_off')), false) THEN
    RAISE EXCEPTION 'RLS is off on private.partner_off';
  END IF;
  SELECT count(*), COALESCE(string_agg(policyname, ', ' ORDER BY policyname), 'none') INTO v_n, v_names
    FROM pg_policies WHERE schemaname = 'private' AND tablename = 'partner_off';
  RAISE NOTICE 'private.partner_off policies: %', v_names;
  IF v_n <> 0 THEN RAISE EXCEPTION 'private.partner_off carries policies, expected none'; END IF;
  IF EXISTS (SELECT 1 FROM pg_class c, aclexplode(coalesce(c.relacl, acldefault('r'::"char", c.relowner))) a
              WHERE c.oid = to_regclass('private.partner_off')
                AND a.grantee IN (0, (SELECT oid FROM pg_roles WHERE rolname = 'anon'), (SELECT oid FROM pg_roles WHERE rolname = 'authenticated'),
                                  (SELECT oid FROM pg_roles WHERE rolname = 'service_role')))
     OR EXISTS (SELECT 1 FROM pg_attribute a, aclexplode(a.attacl) x WHERE a.attrelid = to_regclass('private.partner_off') AND a.attacl IS NOT NULL
                 AND x.grantee IN (0, (SELECT oid FROM pg_roles WHERE rolname = 'anon'), (SELECT oid FROM pg_roles WHERE rolname = 'authenticated'),
                                   (SELECT oid FROM pg_roles WHERE rolname = 'service_role')))
     OR has_table_privilege('anon', 'private.partner_off', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_table_privilege('authenticated', 'private.partner_off', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_table_privilege('service_role', 'private.partner_off', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
    RAISE EXCEPTION 'a client role has a privilege on private.partner_off';
  END IF;
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    v_denied := false;
    EXECUTE 'SET LOCAL ROLE ' || quote_ident(v_role);
    BEGIN
      PERFORM 1 FROM private.partner_off LIMIT 1;
    EXCEPTION WHEN insufficient_privilege THEN
      v_denied := true;
    END;
    EXECUTE 'SET LOCAL ROLE postgres';
    IF NOT v_denied THEN RAISE EXCEPTION '% can read private.partner_off', v_role; END IF;
  END LOOP;
  v_ok := false;
  BEGIN
    PERFORM 1 FROM private.partner_off LIMIT 1;  -- positive control: the owner still reads it
    v_ok := true;
  EXCEPTION WHEN OTHERS THEN v_ok := false;
  END;
  IF NOT v_ok THEN RAISE EXCEPTION 'the owner cannot read private.partner_off (the denial checks above prove nothing)'; END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE contype = 'f' AND (conrelid = to_regclass('private.partner_off') OR confrelid = to_regclass('private.partner_off'))) THEN
    RAISE EXCEPTION 'private.partner_off has a foreign key';
  END IF;

  -- partner_off_refs: DEFINER, owner postgres, search_path empty, STABLE; EXECUTE for anon + authenticated and nobody else.
  -- The policies run as anon / authenticated, so both need EXECUTE (positive control) and both need USAGE on schema private.
  IF NOT COALESCE((SELECT p.prosecdef AND p.provolatile = 's' AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig @> ARRAY['search_path=""']
                     FROM pg_proc p WHERE p.oid = to_regprocedure('private.partner_off_refs(text)')), false) THEN
    RAISE EXCEPTION 'private.partner_off_refs is not DEFINER / STABLE / owner postgres / search_path empty';
  END IF;
  IF NOT has_function_privilege('anon', to_regprocedure('private.partner_off_refs(text)'), 'EXECUTE')
     OR NOT has_function_privilege('authenticated', to_regprocedure('private.partner_off_refs(text)'), 'EXECUTE')
     OR has_function_privilege('service_role', to_regprocedure('private.partner_off_refs(text)'), 'EXECUTE')
     OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                 WHERE p.oid = to_regprocedure('private.partner_off_refs(text)') AND a.grantee = 0) THEN
    RAISE EXCEPTION 'private.partner_off_refs EXECUTE is wrong (want anon + authenticated only)';
  END IF;
  IF NOT has_schema_privilege('anon', 'private', 'USAGE') OR NOT has_schema_privilege('authenticated', 'private', 'USAGE') THEN
    RAISE EXCEPTION 'anon / authenticated lack USAGE on schema private: the policies could not evaluate';
  END IF;

  -- partner_switches: the only public function anon may call from this file; EXECUTE anon + authenticated + service_role, no PUBLIC
  IF NOT COALESCE((SELECT p.prosecdef AND p.provolatile = 's' AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig @> ARRAY['search_path=""']
                     FROM pg_proc p WHERE p.oid = to_regprocedure('public.partner_switches()')), false)
     OR NOT has_function_privilege('anon', to_regprocedure('public.partner_switches()'), 'EXECUTE')
     OR NOT has_function_privilege('authenticated', to_regprocedure('public.partner_switches()'), 'EXECUTE')
     OR NOT has_function_privilege('service_role', to_regprocedure('public.partner_switches()'), 'EXECUTE')
     OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                 WHERE p.oid = to_regprocedure('public.partner_switches()') AND a.grantee = 0) THEN
    RAISE EXCEPTION 'public.partner_switches is not DEFINER / STABLE / search_path empty, or its EXECUTE is wrong (want anon + authenticated + service_role, no PUBLIC)';
  END IF;

  -- the four admin functions: DEFINER, owner postgres, empty search_path, gate first, EXECUTE for authenticated ONLY
  FOREACH f IN ARRAY ARRAY['public.admin_partner_directory()', 'public.admin_partner_listings(text,text)',
                           'public.admin_set_partner_off(text,text)', 'public.admin_undo_partner_off(text,text)'] LOOP
    IF NOT COALESCE((SELECT p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig @> ARRAY['search_path=""'] FROM pg_proc p WHERE p.oid = to_regprocedure(f)), false) THEN
      RAISE EXCEPTION '% is not SECURITY DEFINER / owner postgres / search_path empty', f;
    END IF;
    IF has_function_privilege('anon', to_regprocedure(f), 'EXECUTE') OR NOT has_function_privilege('authenticated', to_regprocedure(f), 'EXECUTE')
       OR has_function_privilege('service_role', to_regprocedure(f), 'EXECUTE')
       OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = to_regprocedure(f) AND a.grantee = 0) THEN
      RAISE EXCEPTION '% EXECUTE is wrong (want authenticated only)', f;
    END IF;
    v_def := pg_get_functiondef(to_regprocedure(f));
    v_pre_txt := substring(v_def FROM position('BEGIN' IN v_def) FOR position('  IF NOT public.is_admin() OR public.is_anonymous_session() THEN' || E'\n' || '    RAISE EXCEPTION ''NOT_ADMIN''' IN v_def) - position('BEGIN' IN v_def));
    IF position('  IF NOT public.is_admin() OR public.is_anonymous_session() THEN' || E'\n' || '    RAISE EXCEPTION ''NOT_ADMIN''' IN v_def) = 0
       OR v_pre_txt ~* '(select|update|insert|delete|from)' THEN
      RAISE EXCEPTION '% lost its admin gate (it must be the first statement)', f;
    END IF;
  END LOOP;
  -- private functions: no EXECUTE for any client role or PUBLIC (partner_off_refs is the one deliberate exception, asserted above)
  FOREACH f IN ARRAY ARRAY['private.partner_ref_exists(text,text)', 'private.partner_off_forget_user()', 'private.eatery_order_partner_off_guard()'] LOOP
    IF to_regprocedure(f) IS NULL THEN RAISE EXCEPTION '% is missing', f; END IF;
    IF has_function_privilege('anon', to_regprocedure(f), 'EXECUTE') OR has_function_privilege('authenticated', to_regprocedure(f), 'EXECUTE')
       OR has_function_privilege('service_role', to_regprocedure(f), 'EXECUTE')
       OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = to_regprocedure(f) AND a.grantee <> p.proowner) THEN
      RAISE EXCEPTION '% is callable by a client role', f;
    END IF;
  END LOOP;
  IF NOT has_function_privilege('postgres', to_regprocedure('private.partner_ref_exists(text,text)'), 'EXECUTE') THEN
    RAISE EXCEPTION 'the owner cannot execute its own helper';
  END IF;

  -- policies: the FULL set on every table this file touched, printed; each grew by exactly ONE (mine) and nothing else changed
  FOREACH t IN ARRAY ARRAY['eatery_partners', 'dealers', 'vehicles', 'towing_companies', 'driving_schools', 'properties', 'dovec_projects', 'hotels', 'partner_booking_requests'] LOOP
    IF NOT COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.' || t)), false) THEN
      RAISE EXCEPTION 'RLS is off on public.%', t;
    END IF;
    v_pre := current_setting('ada_s0a.pre_' || t)::int;
    SELECT count(*), string_agg(policyname || ' [' || permissive || ' ' || cmd || ' ' || array_to_string(roles, '+') || ']', ', ' ORDER BY policyname)
      INTO v_n, v_names FROM pg_policies WHERE schemaname = 'public' AND tablename = t;
    RAISE NOTICE 'public.% policies (% now, % before): %', t, v_n, v_pre, v_names;
    IF v_n IS DISTINCT FROM v_pre + 1 THEN
      RAISE EXCEPTION 'public.% has % policies, expected the % it had before plus the one this file adds', t, v_n, v_pre;
    END IF;
  END LOOP;
  FOREACH t IN ARRAY ARRAY['eatery_partners', 'dealers', 'vehicles', 'towing_companies', 'driving_schools', 'properties', 'dovec_projects', 'hotels'] LOOP
    IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = t AND policyname = 'partner_off_hide'
          AND permissive = 'RESTRICTIVE' AND cmd = 'SELECT' AND roles::text[] @> ARRAY['anon', 'authenticated'] AND cardinality(roles) = 2
          AND qual LIKE '%partner_off_refs%' AND qual LIKE '%is_admin()%') <> 1 THEN
      RAISE EXCEPTION 'public.%: partner_off_hide is missing or the wrong shape', t;
    END IF;
  END LOOP;
  -- no previewer bypass anywhere (the is_previewer() reuse contract counts policies that mention it; none of this file's may)
  IF EXISTS (SELECT 1 FROM pg_policies WHERE policyname IN ('partner_off_hide', 'pbr_partner_off')
              AND (coalesce(qual, '') LIKE '%is_previewer%' OR coalesce(with_check, '') LIKE '%is_previewer%')) THEN
    RAISE EXCEPTION 'a policy of this file mentions is_previewer';
  END IF;
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'partner_booking_requests' AND policyname = 'pbr_partner_off'
        AND permissive = 'RESTRICTIVE' AND cmd = 'INSERT' AND with_check LIKE '%north_houses%' AND with_check LIKE '%partner_off_refs%') <> 1 THEN
    RAISE EXCEPTION 'pbr_partner_off is missing or the wrong shape';
  END IF;
  -- no permissive policy of this file anywhere, and no child table got one
  IF EXISTS (SELECT 1 FROM pg_policies WHERE policyname IN ('partner_off_hide', 'pbr_partner_off') AND permissive <> 'RESTRICTIVE') THEN
    RAISE EXCEPTION 'a policy of this file is permissive';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE policyname IN ('partner_off_hide', 'pbr_partner_off')
              AND tablename NOT IN ('eatery_partners', 'dealers', 'vehicles', 'towing_companies', 'driving_schools', 'properties', 'dovec_projects', 'hotels', 'partner_booking_requests')) THEN
    RAISE EXCEPTION 'a policy of this file sits on a child table';
  END IF;

  -- search_content stays INVOKER, so RLS (and with it the hide) applies to search
  IF to_regprocedure('public.search_content(text,double precision,double precision)') IS NULL THEN
    RAISE EXCEPTION 'public.search_content is missing';
  END IF;
  IF (SELECT p.prosecdef FROM pg_proc p WHERE p.oid = to_regprocedure('public.search_content(text,double precision,double precision)')) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'public.search_content is SECURITY DEFINER: an OFF partner would stay searchable';
  END IF;

  -- triggers: shape, enabled
  IF (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.eatery_orders'::regclass AND tgname = 'eatery_orders_partner_off' AND tgenabled <> 'D' AND NOT tgisinternal
        AND pg_get_triggerdef(oid) LIKE '%BEFORE INSERT ON public.eatery_orders FOR EACH ROW EXECUTE FUNCTION private.eatery_order_partner_off_guard()%') <> 1 THEN
    RAISE EXCEPTION 'eatery_orders_partner_off is missing or the wrong shape';
  END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass AND tgname = 'partner_off_forget_user' AND tgenabled <> 'D' AND NOT tgisinternal
        AND pg_get_triggerdef(oid) LIKE '%AFTER DELETE ON public.profiles FOR EACH ROW EXECUTE FUNCTION private.partner_off_forget_user()%') <> 1 THEN
    RAISE EXCEPTION 'partner_off_forget_user is missing or the wrong shape';
  END IF;
  SELECT string_agg(tgname, ' > ' ORDER BY tgname) INTO v_names
    FROM pg_trigger WHERE tgrelid = 'public.eatery_orders'::regclass AND NOT tgisinternal AND (tgtype & 2) = 2;
  RAISE NOTICE 'eatery_orders BEFORE trigger order: %', v_names;
  v_def := pg_get_functiondef(to_regprocedure('private.partner_off_forget_user()'));
  IF position('EXCEPTION WHEN OTHERS' IN v_def) = 0 OR position('RAISE LOG' IN v_def) = 0 THEN
    RAISE EXCEPTION 'partner_off_forget_user can block an account deletion';
  END IF;
  v_def := pg_get_functiondef(to_regprocedure('private.eatery_order_partner_off_guard()'));
  IF position('private.partner_off_refs(''eatery'')' IN v_def) = 0 OR position('RAISE EXCEPTION ''PARTNER_OFF''' IN v_def) = 0 THEN
    RAISE EXCEPTION 'eatery_order_partner_off_guard lost a code shape';
  END IF;

  -- the writers: refusal codes, the atomic upsert, the row lock, the window, the audit
  v_def := pg_get_functiondef(to_regprocedure('public.admin_set_partner_off(text,text)'));
  IF position('''LOCKED_KIND''' IN v_def) = 0 OR position('''BAD_KIND''' IN v_def) = 0 OR position('''NOT_FOUND''' IN v_def) = 0
     OR position('''ALREADY_OFF''' IN v_def) = 0 OR position('WHERE NOT po.off' IN v_def) = 0 OR position('INSERT INTO private.admin_audit' IN v_def) = 0 THEN
    RAISE EXCEPTION 'admin_set_partner_off lost a refusal or the audit';
  END IF;
  v_def := pg_get_functiondef(to_regprocedure('public.admin_undo_partner_off(text,text)'));
  IF position('FOR UPDATE' IN v_def) = 0 OR position('''UNDO_EXPIRED''' IN v_def) = 0 OR position('''NOT_OFF''' IN v_def) = 0
     OR position('interval ''5 minutes''' IN v_def) = 0 OR position('on_via = ''undo''' IN v_def) = 0 OR position('INSERT INTO private.admin_audit' IN v_def) = 0 THEN
    RAISE EXCEPTION 'admin_undo_partner_off lost the lock, the window or the audit';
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
VALUES ('20261271_admin_partner_switch.sql', '4ea50823a110f47d8f569c33b941175d95ba649903942a76c94b9d2698caf583')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

NOTIFY pgrst, 'reload schema';

-- ─── Verification after applying (read-only, run alone) ─────────────────────
--   verify_schema QUERY 1: the 20261271_admin_partner_switch rows read OK.
--
-- ─── Rollback ───────────────────────────────────────────────────────────────
--   DROP POLICY partner_off_hide ON public.eatery_partners; ... ON public.dealers / vehicles / towing_companies / driving_schools /
--     properties / dovec_projects / hotels;  DROP POLICY pbr_partner_off ON public.partner_booking_requests;
--   DROP TRIGGER eatery_orders_partner_off ON public.eatery_orders; DROP TRIGGER partner_off_forget_user ON public.profiles;
--   DROP FUNCTION public.admin_partner_directory(), public.admin_partner_listings(text, text), public.admin_set_partner_off(text, text),
--     public.admin_undo_partner_off(text, text), public.partner_switches();
--   DROP FUNCTION private.eatery_order_partner_off_guard(), private.partner_off_forget_user(), private.partner_ref_exists(text, text),
--     private.partner_off_refs(text);
--   DROP TABLE private.partner_off;   (a hidden partner becomes visible again the moment its policy is dropped)
--   then restore the verify_schema rows (including the retired policy-count tokens) and delete the schema_migrations_applied row.
