// supabase/migrations/20261271_admin_partner_switch.sql on the PGlite harness (PostgreSQL 18; prod is older). By hand:
//   node scripts/test-admin-partner-switch-sql.mjs
// Evidence of: the file applies cleanly on a Supabase-shaped fixture (its own in-file self-test included), the hide on all 8 parent
// tables and, by behaviour, on their children, the admin bypass (and no previewer bypass), the order trigger, the North Houses booking policy,
// partner_switches for anon, the admin gate on every function, the 5-minute undo window, search_content dropping an OFF partner.
// NOT evidence of: the live catalog (the policies below are simplified copies of the live ones; pg_cron, auth.users columns and
// the real function bodies are stubs here). PostgREST is not modelled either.
import { fileURLToPath } from 'node:url'
import { freshDb, applyFile, asRole } from './migration-harness.mjs'

const rel = p => fileURLToPath(new URL(p, import.meta.url))
let fail = 0
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  ${ok ? '✓' : '✗'} ${name}: ${JSON.stringify(got)}${ok ? '' : `  WANT ${JSON.stringify(want)}`}`)
}

const A = '00000000-0000-4000-8000-00000000000a', C = '00000000-0000-4000-8000-00000000000c', G = '00000000-0000-4000-8000-0000000000e0'
const EP = '10000000-0000-4000-8000-000000000001', EP2 = '10000000-0000-4000-8000-000000000002'   // eatery: one to hide, one that stays on
const DL = '20000000-0000-4000-8000-000000000001', DL2 = '20000000-0000-4000-8000-000000000002'
const TW = '30000000-0000-4000-8000-000000000001', TW2 = '30000000-0000-4000-8000-000000000002'
const DS = '40000000-0000-4000-8000-000000000001', DS2 = '40000000-0000-4000-8000-000000000002'
const AG = '50000000-0000-4000-8000-000000000001', AG2 = '50000000-0000-4000-8000-000000000002', AG3 = '50000000-0000-4000-8000-000000000003', DLD = '20000000-0000-4000-8000-0000000000d1'
const HT = '60000000-0000-4000-8000-000000000001', HT2 = '60000000-0000-4000-8000-000000000002'
const V1 = '70000000-0000-4000-8000-000000000001', V2 = '70000000-0000-4000-8000-000000000002', VP = '70000000-0000-4000-8000-0000000000f0'
const PR1 = '80000000-0000-4000-8000-000000000001', PR2 = '80000000-0000-4000-8000-000000000002', PRN = '80000000-0000-4000-8000-0000000000f0'

const SEED = `
CREATE SCHEMA private;
GRANT USAGE ON SCHEMA private TO anon, authenticated, service_role;
ALTER TABLE auth.users ADD COLUMN email text, ADD COLUMN is_anonymous boolean NOT NULL DEFAULT false;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb) $$;
GRANT EXECUTE ON FUNCTION auth.jwt() TO anon, authenticated, service_role;
CREATE TABLE public.profiles (id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE, role text NOT NULL DEFAULT 'customer');
CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $$ select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin') $$;
CREATE FUNCTION public.is_anonymous_session() RETURNS boolean LANGUAGE sql STABLE SET search_path TO '' AS $$ SELECT coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) $$;
CREATE FUNCTION public.is_previewer() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $$
  SELECT coalesce((nullif(current_setting('request.headers', true), '')::json ->> 'x-ada-preview-key') = 'k', false) $$;
-- a stand-in for the table 20261270 creates (this file's pre-state requires it; 20261270 has its own test)
CREATE TABLE private.admin_audit (id uuid NOT NULL DEFAULT gen_random_uuid(), at timestamptz NOT NULL DEFAULT now(), actor_id uuid, action text NOT NULL,
  target_kind text NOT NULL, target_ref text, detail jsonb NOT NULL DEFAULT '{}'::jsonb, PRIMARY KEY (id));
REVOKE ALL ON private.admin_audit FROM PUBLIC, anon, authenticated, service_role;

-- partner tables: columns this file reads + simplified copies of the live SELECT policies
CREATE TABLE public.eatery_partners (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, is_active boolean NOT NULL DEFAULT false);
ALTER TABLE public.eatery_partners ENABLE ROW LEVEL SECURITY;
CREATE POLICY eatery_partners_select_active ON public.eatery_partners FOR SELECT TO anon, authenticated USING (is_active);
CREATE POLICY eatery_partners_select_preview ON public.eatery_partners FOR SELECT TO anon, authenticated USING ((NOT is_active) AND (SELECT public.is_previewer()));
CREATE TABLE public.eatery_menu_items (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, partner_id uuid NOT NULL, section text NOT NULL DEFAULT 's', section_order int NOT NULL DEFAULT 0,
  name text NOT NULL, sort_order int NOT NULL DEFAULT 0, is_available boolean NOT NULL DEFAULT true);
ALTER TABLE public.eatery_menu_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY eatery_menu_items_select_active ON public.eatery_menu_items FOR SELECT TO anon, authenticated USING (EXISTS (SELECT 1 FROM public.eatery_partners p WHERE p.id = partner_id AND p.is_active));
CREATE TABLE public.eatery_photos (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, partner_id uuid NOT NULL);
ALTER TABLE public.eatery_photos ENABLE ROW LEVEL SECURITY;
CREATE POLICY eatery_photos_select_active ON public.eatery_photos FOR SELECT TO anon, authenticated USING (EXISTS (SELECT 1 FROM public.eatery_partners p WHERE p.id = partner_id AND p.is_active));
CREATE TABLE public.eatery_orders (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), code text NOT NULL, partner_id uuid NOT NULL, lines jsonb NOT NULL, total numeric NOT NULL, currency text NOT NULL,
  created_by uuid NOT NULL);
ALTER TABLE public.eatery_orders ENABLE ROW LEVEL SECURITY;

CREATE TABLE public.dealers (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, is_active boolean NOT NULL DEFAULT false, is_demo boolean NOT NULL DEFAULT false, is_rental_company boolean NOT NULL DEFAULT false);
ALTER TABLE public.dealers ENABLE ROW LEVEL SECURITY;
CREATE POLICY dealers_select_public ON public.dealers FOR SELECT TO anon, authenticated USING (is_active);
CREATE TABLE public.vehicles (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), dealer_id uuid, owner_id uuid, make text NOT NULL DEFAULT 'm', model text NOT NULL DEFAULT 'x', year smallint NOT NULL DEFAULT 2020, status text NOT NULL DEFAULT 'active');
ALTER TABLE public.vehicles ENABLE ROW LEVEL SECURITY;
CREATE POLICY vehicles_select_public ON public.vehicles FOR SELECT TO anon, authenticated
  USING (status = 'active' AND (dealer_id IS NULL OR EXISTS (SELECT 1 FROM public.dealers d WHERE d.id = vehicles.dealer_id AND d.is_active)));
CREATE TABLE public.vehicle_images (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), vehicle_id uuid NOT NULL);
ALTER TABLE public.vehicle_images ENABLE ROW LEVEL SECURITY;
CREATE POLICY vehicle_images_select ON public.vehicle_images FOR SELECT TO anon, authenticated USING (EXISTS (SELECT 1 FROM public.vehicles v WHERE v.id = vehicle_images.vehicle_id));

CREATE TABLE public.towing_companies (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, is_active boolean NOT NULL DEFAULT true);
ALTER TABLE public.towing_companies ENABLE ROW LEVEL SECURITY;
CREATE POLICY towing_select_public ON public.towing_companies FOR SELECT TO public USING (is_active = true);

CREATE TABLE public.driving_schools (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, is_active boolean NOT NULL DEFAULT false);
ALTER TABLE public.driving_schools ENABLE ROW LEVEL SECURITY;
CREATE POLICY driving_schools_select_active ON public.driving_schools FOR SELECT TO anon, authenticated USING (is_active);
CREATE TABLE public.driving_school_branches (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, school_id uuid NOT NULL, region text NOT NULL DEFAULT 'nicosia', sort_order int NOT NULL DEFAULT 0);
ALTER TABLE public.driving_school_branches ENABLE ROW LEVEL SECURITY;
CREATE POLICY driving_school_branches_select_active ON public.driving_school_branches FOR SELECT TO anon, authenticated USING (EXISTS (SELECT 1 FROM public.driving_schools s WHERE s.id = school_id AND s.is_active));

CREATE TABLE public.estate_agencies (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, status text NOT NULL DEFAULT 'active');
CREATE TABLE public.properties (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), agency_id uuid, title text NOT NULL, status text NOT NULL DEFAULT 'active', source text);
ALTER TABLE public.properties ENABLE ROW LEVEL SECURITY;
CREATE POLICY props_select_public ON public.properties FOR SELECT TO public USING (status = 'active');
CREATE TABLE public.property_images (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), property_id uuid NOT NULL);
ALTER TABLE public.property_images ENABLE ROW LEVEL SECURITY;
CREATE POLICY images_select_public ON public.property_images FOR SELECT TO public USING (property_id IN (SELECT p.id FROM public.properties p WHERE p.status = 'active'));

CREATE TABLE public.dovec_settings (id int PRIMARY KEY, published boolean NOT NULL DEFAULT false);
INSERT INTO public.dovec_settings VALUES (1, true);
CREATE TABLE public.dovec_projects (id text PRIMARY KEY, name text NOT NULL, listed boolean NOT NULL DEFAULT true);
ALTER TABLE public.dovec_projects ENABLE ROW LEVEL SECURITY;
CREATE POLICY dovec_projects_read ON public.dovec_projects FOR SELECT TO anon, authenticated USING (listed AND (SELECT published FROM public.dovec_settings WHERE id = 1));

CREATE TABLE public.hotels (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, is_active boolean NOT NULL DEFAULT false, delisted_at timestamptz);
ALTER TABLE public.hotels ENABLE ROW LEVEL SECURITY;
CREATE POLICY hotels_select_public ON public.hotels FOR SELECT TO anon, authenticated USING (is_active AND delisted_at IS NULL);

CREATE TABLE public.partner_booking_requests (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, partner text NOT NULL, apartment text NOT NULL, check_in date NOT NULL, check_out date NOT NULL, guests int NOT NULL);
ALTER TABLE public.partner_booking_requests ENABLE ROW LEVEL SECURITY;
CREATE POLICY pbr_insert_authenticated ON public.partner_booking_requests FOR INSERT TO authenticated
  WITH CHECK (partner = 'north_houses' AND apartment = 'yasemin-2plus1' AND check_out > check_in AND guests BETWEEN 1 AND 12);
CREATE POLICY pbr_select_admin ON public.partner_booking_requests FOR SELECT TO authenticated USING ((SELECT public.is_admin()));
CREATE POLICY pbr_no_update ON public.partner_booking_requests AS RESTRICTIVE FOR UPDATE TO public USING (false) WITH CHECK (false);
CREATE POLICY pbr_no_delete ON public.partner_booking_requests AS RESTRICTIVE FOR DELETE TO public USING (false);

-- search: INVOKER, like the live one, reading a parent table directly
CREATE FUNCTION public.search_content(query text, user_lat double precision DEFAULT NULL, user_lon double precision DEFAULT NULL)
  RETURNS TABLE(id text, title text) LANGUAGE sql STABLE AS $$ SELECT p.id::text, p.name FROM public.eatery_partners p WHERE p.name ILIKE '%' || query || '%' $$;

-- column-level grants only, as on the live vehicles / eatery_partners / dealers: a system column (ctid) is NOT selectable by anon there
REVOKE SELECT ON public.vehicles, public.eatery_partners, public.dealers FROM anon, authenticated;
GRANT SELECT (id, dealer_id, make, model, year, status) ON public.vehicles TO anon, authenticated;
GRANT SELECT (id, name, is_active) ON public.eatery_partners TO anon, authenticated;
GRANT SELECT (id, name, is_active, is_rental_company) ON public.dealers TO anon, authenticated;
INSERT INTO auth.users (id, email, is_anonymous) VALUES ('${A}', 'a@example.invalid', false), ('${C}', 'c@example.invalid', false), ('${G}', NULL, true);
INSERT INTO public.profiles (id, role) VALUES ('${A}', 'admin'), ('${C}', 'customer'), ('${G}', 'customer');

INSERT INTO public.eatery_partners (id, name, is_active) VALUES ('${EP}', 'Hide Me Grill', true), ('${EP2}', 'Stay Grill', true);
INSERT INTO public.eatery_menu_items (partner_id, name) VALUES ('${EP}', 'dish'), ('${EP2}', 'dish2');
INSERT INTO public.eatery_photos (partner_id) VALUES ('${EP}'), ('${EP2}');
INSERT INTO public.dealers (id, name, is_active) VALUES ('${DL}', 'Dealer One', true), ('${DL2}', 'Dealer Two', true);
INSERT INTO public.vehicles (id, dealer_id, owner_id) VALUES ('${V1}', '${DL}', NULL), ('${V2}', '${DL2}', NULL), ('${VP}', NULL, '${C}');
INSERT INTO public.vehicle_images (vehicle_id) VALUES ('${V1}'), ('${V2}'), ('${VP}');
INSERT INTO public.towing_companies (id, name) VALUES ('${TW}', 'Tow One'), ('${TW2}', 'Tow Two');
INSERT INTO public.driving_schools (id, name, is_active) VALUES ('${DS}', 'School One', true), ('${DS2}', 'School Two', true);
INSERT INTO public.driving_school_branches (school_id) VALUES ('${DS}'), ('${DS2}');
INSERT INTO public.estate_agencies (id, name) VALUES ('${AG}', 'Agency One'), ('${AG2}', 'Agency Two'), ('${AG3}', 'Private Agent');
INSERT INTO public.dealers (id, name, is_active, is_demo) VALUES ('${DLD}', 'Demo Dealer', true, true);
INSERT INTO public.properties (id, agency_id, title, source) VALUES ('${PR1}', '${AG}', 'p1', 'feed'), ('${PR2}', '${AG2}', 'p2', 'feed'), ('${PRN}', NULL, 'p-no-agency', NULL), ('80000000-0000-4000-8000-0000000000f1', '${AG3}', 'p-private-agent', NULL);
INSERT INTO public.property_images (property_id) VALUES ('${PR1}'), ('${PR2}'), ('${PRN}');
INSERT INTO public.dovec_projects (id, name) VALUES ('d1', 'Project One'), ('d2', 'Project Two');
INSERT INTO public.hotels (id, name, is_active) VALUES ('${HT}', 'Hotel One', true), ('${HT2}', 'Hotel Two', true);
`

const db = await freshDb(SEED)
const FILE = process.env.S0A_FILE || rel('../supabase/migrations/20261271_admin_partner_switch.sql')
const res = await applyFile(db, FILE)
t('the file applies (self-test and assertions inside it included)', res, { ok: true, msg: null })
if (!res.ok) { console.log('FAIL (file refused)'); process.exit(1) }

const setHeaders = h => db.query("SELECT set_config('request.headers', $1, false)", [h])
const sys = async (sql) => { await db.query("SELECT set_config('request.jwt.claims', '', false)"); return db.exec(sql) }
const q = async (sql) => { await db.query("SELECT set_config('request.jwt.claims', '', false)"); return (await db.query(sql)).rows }
const as = async (who, sql) => {
  const [role, uid] = { anon: ['anon', null], cust: ['authenticated', C], admin: ['authenticated', A] }[who]
  return asRole(db, role, uid, sql)
}
const sortKeys = o => Object.fromEntries(Object.entries(o).sort())
const n = async (who, sql) => { const r = await as(who, sql); return r.ok ? r.rows[0].n : `ERR ${r.msg}` }
await setHeaders('{}')

t('the self-test left no switch row and no audit row', (await q(`SELECT (SELECT count(*) FROM private.partner_off)::int + (SELECT count(*) FROM private.admin_audit)::int AS n`))[0].n, 0)
t('the ledger insert is not in the file yet (stamped later), the table exists', (await q(`SELECT to_regclass('private.partner_off') IS NOT NULL AS ok`))[0].ok, true)

// ── the hide, table by table: [kind, ref, sql counting the hidden thing, sql counting an untouched sibling]
const CASES = [
  ['eatery',         EP, `SELECT count(*)::int n FROM public.eatery_partners WHERE id = '${EP}'`, `SELECT count(*)::int n FROM public.eatery_partners WHERE id = '${EP2}'`],
  ['eatery',         EP, `SELECT count(*)::int n FROM public.eatery_menu_items WHERE partner_id = '${EP}'`, `SELECT count(*)::int n FROM public.eatery_menu_items WHERE partner_id = '${EP2}'`],
  ['eatery',         EP, `SELECT count(*)::int n FROM public.eatery_photos WHERE partner_id = '${EP}'`, `SELECT count(*)::int n FROM public.eatery_photos WHERE partner_id = '${EP2}'`],
  ['dealer',         DL, `SELECT count(*)::int n FROM public.dealers WHERE id = '${DL}'`, `SELECT count(*)::int n FROM public.dealers WHERE id = '${DL2}'`],
  ['dealer',         DL, `SELECT count(*)::int n FROM public.vehicles WHERE id = '${V1}'`, `SELECT count(*)::int n FROM public.vehicles WHERE id = '${V2}'`],
  ['dealer',         DL, `SELECT count(*)::int n FROM public.vehicle_images WHERE vehicle_id = '${V1}'`, `SELECT count(*)::int n FROM public.vehicle_images WHERE vehicle_id = '${V2}'`],
  ['towing',         TW, `SELECT count(*)::int n FROM public.towing_companies WHERE id = '${TW}'`, `SELECT count(*)::int n FROM public.towing_companies WHERE id = '${TW2}'`],
  ['driving_school', DS, `SELECT count(*)::int n FROM public.driving_schools WHERE id = '${DS}'`, `SELECT count(*)::int n FROM public.driving_schools WHERE id = '${DS2}'`],
  ['driving_school', DS, `SELECT count(*)::int n FROM public.driving_school_branches WHERE school_id = '${DS}'`, `SELECT count(*)::int n FROM public.driving_school_branches WHERE school_id = '${DS2}'`],
  ['estate_agency',  AG, `SELECT count(*)::int n FROM public.properties WHERE id = '${PR1}'`, `SELECT count(*)::int n FROM public.properties WHERE id = '${PR2}'`],
  ['estate_agency',  AG, `SELECT count(*)::int n FROM public.property_images WHERE property_id = '${PR1}'`, `SELECT count(*)::int n FROM public.property_images WHERE property_id = '${PR2}'`],
  ['dovec',          'dovec', `SELECT count(*)::int n FROM public.dovec_projects`, `SELECT 1 AS n`],
  ['hotel',          HT, `SELECT count(*)::int n FROM public.hotels WHERE id = '${HT}'`, `SELECT count(*)::int n FROM public.hotels WHERE id = '${HT2}'`],
]
for (const [kind, ref, hidden, sibling] of CASES) {
  const label = hidden.replace(/SELECT count\(\*\)::int n FROM public\./, '').slice(0, 52)
  await sys(`DELETE FROM private.partner_off`)
  const before = [await n('anon', hidden), await n('cust', hidden), await n('admin', hidden)]
  await sys(`INSERT INTO private.partner_off (kind, ref, off, off_since, off_by) VALUES ('${kind}', '${ref}', true, now(), '${A}')`)
  const off = [await n('anon', hidden), await n('cust', hidden), await n('admin', hidden)]
  const sib = [await n('anon', sibling), await n('cust', sibling)]
  t(`${label}: on -> everybody sees it`, before.every(x => x > 0), true)
  t(`${label}: OFF -> anon 0, customer 0, admin still sees it`, [off[0], off[1], off[2] > 0], [0, 0, true])
  t(`${label}: ... and the untouched sibling is still visible (control)`, sib.every(x => x > 0), true)
  await sys(`UPDATE private.partner_off SET off = false, on_at = now(), on_via = 'undo' WHERE kind = '${kind}' AND ref = '${ref}'`)
  t(`${label}: back on -> anon sees it again`, (await n('anon', hidden)) > 0, true)
}
await sys(`DELETE FROM private.partner_off`)

// the two "never affected" rows: a private seller's car and a property with no agency, while their neighbours' partners are off
await sys(`INSERT INTO private.partner_off (kind, ref, off, off_since) VALUES ('dealer', '${DL}', true, now()), ('estate_agency', '${AG}', true, now())`)
t('a private seller car (no dealer) stays visible while a dealer is off', await n('anon', `SELECT count(*)::int n FROM public.vehicles WHERE id = '${VP}'`), 1)
t('a property with no agency stays visible while an agency is off', await n('anon', `SELECT count(*)::int n FROM public.properties WHERE id = '${PRN}'`), 1)
t('and the other agency / dealer are untouched', [await n('anon', `SELECT count(*)::int n FROM public.properties WHERE id = '${PR2}'`), await n('anon', `SELECT count(*)::int n FROM public.vehicles WHERE id = '${V2}'`)], [1, 1])
await sys(`DELETE FROM private.partner_off`)

// previewer: the preview key is NOT a bypass for an OFF partner (decision: no is_previewer() in this file's policies)
await sys(`INSERT INTO private.partner_off (kind, ref, off, off_since) VALUES ('eatery', '${EP}', true, now()), ('dealer', '${DL}', true, now()), ('towing', '${TW}', true, now()), ('hotel', '${HT}', true, now())`)
await setHeaders('{"x-ada-preview-key":"k"}')
t('a valid preview key does NOT reveal an OFF eatery, dealer, car, towing company or hotel', [await n('anon', `SELECT count(*)::int n FROM public.eatery_partners WHERE id = '${EP}'`), await n('anon', `SELECT count(*)::int n FROM public.dealers WHERE id = '${DL}'`), await n('anon', `SELECT count(*)::int n FROM public.vehicles WHERE id = '${V1}'`), await n('anon', `SELECT count(*)::int n FROM public.towing_companies WHERE id = '${TW}'`), await n('anon', `SELECT count(*)::int n FROM public.hotels WHERE id = '${HT}'`)], [0, 0, 0, 0, 0])
t('... while the same key still reads an inactive-but-not-off eatery through its own preview policy (control: the key itself works)', await (async () => { await sys(`UPDATE public.eatery_partners SET is_active = false WHERE id = '${EP2}'`); const r = await n('anon', `SELECT count(*)::int n FROM public.eatery_partners WHERE id = '${EP2}'`); await sys(`UPDATE public.eatery_partners SET is_active = true WHERE id = '${EP2}'`); return r })(), 1)
await setHeaders('{}')
// search: INVOKER, so the OFF partner drops out and its sibling stays
t('search_content drops the OFF eatery for anon', (await as('anon', `SELECT count(*)::int n FROM public.search_content('Grill')`)).rows[0].n, 1)
t('... and the admin still finds both (control)', (await as('admin', `SELECT count(*)::int n FROM public.search_content('Grill')`)).rows[0].n, 2)
await sys(`DELETE FROM private.partner_off`)

// ── the order trigger
await sys(`INSERT INTO private.partner_off (kind, ref, off, off_since) VALUES ('eatery', '${EP}', true, now())`)
const ins = id => `INSERT INTO public.eatery_orders (code, partner_id, lines, total, currency, created_by) VALUES ('T${id}', '${id}', '[]', 1, 'TRY', '${C}')`
t('an order for an OFF eatery is refused (PARTNER_OFF), even by the table owner', (await asRole(db, 'postgres', null, ins(EP))).msg, 'PARTNER_OFF')
t('... and an order for its sibling works (control)', (await asRole(db, 'postgres', null, ins(EP2))).ok, true)
await sys(`UPDATE private.partner_off SET off = false, on_at = now(), on_via = 'undo' WHERE kind = 'eatery'`)
t('... and the first eatery takes orders again once it is back on', (await asRole(db, 'postgres', null, ins(EP))).ok, true)
await sys(`DELETE FROM private.partner_off`)

// ── North Houses booking requests
const book = `INSERT INTO public.partner_booking_requests (partner, apartment, check_in, check_out, guests) VALUES ('north_houses', 'yasemin-2plus1', current_date + 10, current_date + 12, 2)`
t('a booking request works while north_houses is on (control)', (await as('cust', book)).ok, true)
await sys(`INSERT INTO private.partner_off (kind, ref, off, off_since) VALUES ('north_houses', 'north_houses', true, now())`)
const refused = await as('cust', book)
t('... and is refused by row-level security while it is off', [refused.ok, /row-level security/.test(refused.msg || '')], [false, true])
t('anon has no INSERT on it at all (the existing grant model is unchanged)', [(await as('anon', book)).ok], [false])
await sys(`DELETE FROM private.partner_off`)

// ── partner_switches, as anon
t('partner_switches: all four on', sortKeys((await as('anon', `SELECT public.partner_switches() AS s`)).rows[0].s), sortKeys({ north_houses: true, alasia_dorm: true, velesbit: true, dovec: true }))
await sys(`INSERT INTO private.partner_off (kind, ref, off, off_since) VALUES ('velesbit', 'velesbit', true, now())`)
t('partner_switches: velesbit off, the rest on', sortKeys((await as('anon', `SELECT public.partner_switches() AS s`)).rows[0].s), sortKeys({ north_houses: true, alasia_dorm: true, velesbit: false, dovec: true }))
t('partner_switches is callable by authenticated and service_role too', [(await as('cust', `SELECT 1 AS x FROM (SELECT public.partner_switches()) s`)).ok, (await asRole(db, 'service_role', null, `SELECT public.partner_switches()`)).ok], [true, true])
await sys(`DELETE FROM private.partner_off`)

// ── who can call / read what
for (const [who, uid, role] of [['anon', null, 'anon'], ['customer', C, 'authenticated'], ['guest-like (admin sub, guest flag)', null, 'authenticated']]) {
  const r = await asRole(db, role, uid, `SELECT public.admin_set_partner_off('eatery', '${EP}')`)
  t(`${who} cannot hide a partner`, [r.ok, /NOT_ADMIN|permission denied/.test(r.msg || '')], [false, true])
}
t('service_role cannot call an admin function either', (await asRole(db, 'service_role', null, `SELECT public.admin_partner_directory()`)).ok, false)
for (const role of ['anon', 'authenticated', 'service_role']) {
  t(`${role} cannot read private.partner_off`, /permission denied/.test((await asRole(db, role, null, 'SELECT 1 FROM private.partner_off')).msg || ''), true)
}
t('anon can evaluate the off list (the policies need it), and it is empty now', (await as('anon', `SELECT private.partner_off_refs('eatery') AS r`)).rows[0].r, [])
await sys(`INSERT INTO private.partner_off (kind, ref, off, off_since) VALUES ('eatery', 'b', true, now()), ('eatery', 'a', true, now()), ('eatery', 'c', true, now()), ('hotel', 'z', true, now())`)
await sys(`UPDATE private.partner_off SET off = false, on_at = now(), on_via = 'migration' WHERE ref = 'c'`)
t('the off list is the refs that are off, for that kind only, sorted', (await as('anon', `SELECT private.partner_off_refs('eatery') AS r`)).rows[0].r, ['a', 'b'])
await sys(`DELETE FROM private.partner_off`)

// ── the admin functions end to end, through real roles (the in-file self-test borrowed rows; these are the fixture's)
const hide = (kind, ref, who = 'admin') => as(who, `SELECT public.admin_set_partner_off('${kind}', '${ref}') AS r`)
const undo = (kind, ref, who = 'admin') => as(who, `SELECT public.admin_undo_partner_off('${kind}', '${ref}') AS r`)
t('admin hides the eatery', (await hide('eatery', EP)).ok, true)
t('... anon no longer sees it, the admin does', [await n('anon', `SELECT count(*)::int n FROM public.eatery_partners WHERE id = '${EP}'`), await n('admin', `SELECT count(*)::int n FROM public.eatery_partners WHERE id = '${EP}'`)], [0, 1])
t('hiding it twice: ALREADY_OFF', (await hide('eatery', EP)).msg, 'ALREADY_OFF')
t('the directory marks it off and undoable, and lists both locked kinds', await (async () => {
  const d = (await as('admin', `SELECT public.admin_partner_directory() AS d`)).rows[0].d
  const e = d.find(x => x.kind === 'eatery' && x.ref === EP)
  return [e.off, e.can_undo, d.filter(x => x.locked).map(x => x.kind).sort(), d.some(x => x.kind === 'estate_agency' && x.ref === AG)]
})(), [true, true, ['home_services', 'pets'], true])
t('listings of the eatery: its menu items', (await as('admin', `SELECT public.admin_partner_listings('eatery', '${EP}') AS l`)).rows[0].l.map(x => x.name), ['dish'])
t('listings of the dealer: its cars', (await as('admin', `SELECT jsonb_array_length(public.admin_partner_listings('dealer', '${DL}')) AS l`)).rows[0].l, 1)
t('undo inside the window works', (await undo('eatery', EP)).ok, true)
t('... anon sees it again', await n('anon', `SELECT count(*)::int n FROM public.eatery_partners WHERE id = '${EP}'`), 1)
await hide('eatery', EP)
await sys(`UPDATE private.partner_off SET off_since = now() - interval '6 minutes' WHERE kind = 'eatery'`)
t('undo after six minutes: UNDO_EXPIRED', (await undo('eatery', EP)).msg, 'UNDO_EXPIRED')
t('... and it stays hidden', await n('anon', `SELECT count(*)::int n FROM public.eatery_partners WHERE id = '${EP}'`), 0)
t('a customer cannot undo (and nothing changed)', [(await undo('eatery', EP, 'cust')).msg, await n('anon', `SELECT count(*)::int n FROM public.eatery_partners WHERE id = '${EP}'`)], ['NOT_ADMIN', 0])
t('hotel by ref: hide + undo', [(await hide('hotel', HT)).ok, await n('anon', `SELECT count(*)::int n FROM public.hotels WHERE id = '${HT}'`), (await undo('hotel', HT)).ok, await n('anon', `SELECT count(*)::int n FROM public.hotels WHERE id = '${HT}'`)], [true, 0, true, 1])
t('a private agent agency (no feed listings) and a demo dealer are NOT_FOUND, and nothing was written', [(await hide('estate_agency', AG3)).msg, (await hide('dealer', DLD)).msg, (await hide('estate_agency', AG)).ok, (await q(`SELECT count(*)::int n FROM private.partner_off WHERE ref IN ('${AG3}', '${DLD}')`))[0].n], ['NOT_FOUND', 'NOT_FOUND', true, 0])
await sys(`DELETE FROM private.partner_off WHERE kind = 'estate_agency'`)
t('locked kinds refuse', [(await hide('pets', 'x')).msg, (await hide('home_services', 'x')).msg], ['LOCKED_KIND', 'LOCKED_KIND'])
t('the table itself refuses a locked kind (defence in depth)', (await asRole(db, 'postgres', null, `INSERT INTO private.partner_off (kind, ref, off, off_since) VALUES ('pets', 'x', true, now())`)).ok, false)
const audit = (await q(`SELECT action, target_kind FROM private.admin_audit ORDER BY at, action`)).map(x => `${x.action}/${x.target_kind}`).sort()
t('audit: every real change is logged as a partner action', audit.every(x => x.endsWith('/partner')) && audit.length === 6, true)

// ── a profile delete nulls the admin out of the switch table; a failing scrub cannot block it
await sys(`DELETE FROM private.partner_off; INSERT INTO private.partner_off (kind, ref, off, off_since, off_by) VALUES ('towing', '${TW}', true, now(), '${G}')`)
await sys(`DELETE FROM public.profiles WHERE id = '${G}'`)
t('a profile delete nulls off_by', (await q(`SELECT off_by FROM private.partner_off WHERE kind = 'towing'`))[0].off_by, null)
await sys(`ALTER TABLE private.partner_off RENAME TO partner_off_moved`)
t('a scrub that FAILS (table missing) cannot block the delete', (await asRole(db, 'postgres', null, `DELETE FROM public.profiles WHERE id = '${C}'`)).ok, true)
await sys(`ALTER TABLE private.partner_off_moved RENAME TO partner_off`)

// ── a second apply refuses
const again = await applyFile(db, FILE)
t('a second apply refuses and changes nothing', [again.ok, /REFUSING/.test(again.msg || '')], [false, true])

console.log(fail ? `FAIL (${fail})` : 'ALL PASS')
process.exit(fail ? 1 : 0)
