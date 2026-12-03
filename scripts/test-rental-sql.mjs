// Araç Kiralama S1 (20261254 rental-only RLS, 20261255 rental firms) against the PGlite harness (PostgreSQL 18; prod is older).
// Applies the Araçlar release (20261164 → 20261189) as production has it, then the two new files, on a fixture that stubs what
// production already has (profiles, is_admin, is_previewer, the word filters, moderation functions, contact_events with its four
// policies, storage, pg_cron, the other seven is_previewer() policies of the 1120 contract).
// RED-FIRST: every behaviour check marked `red` is run against MAIN's schema (the nine release files only) and must FAIL there,
// then must PASS on the new schema. Mutants then break the new schema (a policy dropped, a gate removed) and the named checks
// must go red again. Not wired into CI, like its siblings: run by hand.
//
//   node scripts/test-rental-sql.mjs
import { fileURLToPath } from 'node:url'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { freshDb, applyFile as applyRaw } from './migration-harness.mjs'

const mig = f => fileURLToPath(new URL(`../supabase/migrations/${f}`, import.meta.url))
const MAIN = ['20261164_shared_adult_age.sql', '20261165_vehicles.sql', '20261166_vehicles_moderation.sql', '20261167_cars_waitlist_notify.sql',
  '20261181_vehicle_admin_author.sql', '20261182_vehicle_photos_via_function.sql', '20261186_vehicles_dealer_import.sql', '20261188_dealer_intake_bucket.sql', '20261189_vehicles_partner_empty_fields.sql'].map(mig)
const NEW = ['20261254_rental_only.sql', '20261255_rental_firms.sql'].map(mig)
const read = f => readFileSync(mig(f), 'utf8')

function slice(file, head, close) {
  const t = read(file)
  const s = t.indexOf(head)
  if (s < 0) throw new Error(`${file}: ${head} not found`)
  const body = t.indexOf(close, t.indexOf(close, s) + close.length)
  return t.slice(s, body + close.length) + ';'
}
const OLD_AGE = slice('20261036_age_oracle_needs_a_real_caller.sql', 'CREATE OR REPLACE FUNCTION public.may_initiate_by_age(', '$function$')
const GUARD_MOD = slice('20260712_ugc_moderation.sql', 'CREATE OR REPLACE FUNCTION guard_moderation_columns()', '$$')
const AUTO_HIDE = slice('20260824_place_moderation.sql', 'CREATE OR REPLACE FUNCTION auto_hide_reported_content()', '$$')
const NOTIF_TXT = slice('20261104_duyurular_waitlist_notify.sql', 'CREATE OR REPLACE FUNCTION public.module_notif_text(', '$function$')
const OLD_AUTHOR = slice('20261033_reviews_author_not_public.sql', 'CREATE OR REPLACE FUNCTION public.admin_content_author(', '$function$')
const NOTIFY = slice('20261104_duyurular_waitlist_notify.sql', 'CREATE OR REPLACE FUNCTION public.notify_module_waitlist(', '$function$')

const U = {
  owner:  '00000000-0000-4000-8000-0000000000a1',
  owner2: '00000000-0000-4000-8000-0000000000a2',
  user:   '00000000-0000-4000-8000-0000000000a3',
  admin:  '00000000-0000-4000-8000-0000000000a6',
  guest:  '00000000-0000-4000-8000-0000000000a7',
}
const MODS16 = ['accommodation','events','explore','garages','grooming','homeServices','hotels','insurance','jobs','pets','studentHub','towing','transport','ehliyet','connectivity','eatery']
const ACTIONS13 = ['call','whatsapp','call_secondary','website','maps','route_complete','book','instagram','facebook','email','menu','order_whatsapp','order_website']

const FIXTURE = ({ actions = ACTIONS13 } = {}) => `
CREATE SCHEMA private;
REVOKE ALL ON SCHEMA private FROM PUBLIC;
GRANT USAGE ON SCHEMA private TO anon, authenticated;

CREATE SCHEMA cron;
CREATE TABLE cron.job (jobid serial PRIMARY KEY, jobname text UNIQUE, schedule text, command text, active boolean NOT NULL DEFAULT true);
CREATE FUNCTION cron.schedule(n text, s text, c text) RETURNS bigint LANGUAGE sql AS $f$
  INSERT INTO cron.job (jobname, schedule, command) VALUES (n, s, c) RETURNING jobid $f$;
CREATE FUNCTION cron.unschedule(n text) RETURNS boolean LANGUAGE sql AS $f$ DELETE FROM cron.job WHERE jobname = n RETURNING true $f$;

CREATE SCHEMA storage;
CREATE TABLE storage.buckets (id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
CREATE TABLE storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text);
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
CREATE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $f$
  SELECT (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $f$;
GRANT USAGE ON SCHEMA storage TO anon, authenticated;
GRANT ALL ON storage.objects TO anon, authenticated;
CREATE POLICY "property_images_upload" ON storage.objects FOR INSERT TO authenticated WITH CHECK (bucket_id = 'property-images');

CREATE FUNCTION public.is_anonymous_session() RETURNS boolean LANGUAGE sql STABLE SET search_path TO '' AS $f$
  SELECT coalesce((nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'is_anonymous')::boolean, false) $f$;
-- Stand-in for the preview-key header: a claim the test sets. EXECUTE for anon + authenticated, as 20261120 grants.
CREATE FUNCTION public.is_previewer() RETURNS boolean LANGUAGE sql STABLE SET search_path TO '' AS $f$
  SELECT coalesce((nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'preview')::boolean, false) $f$;

CREATE TABLE public.profiles (id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE, role text NOT NULL DEFAULT 'customer',
  date_of_birth date, ugc_banned_until timestamptz);
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY profiles_own ON public.profiles FOR SELECT TO authenticated USING (id = auth.uid());
CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $f$
  SELECT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role = 'admin') $f$;
CREATE FUNCTION public.get_my_role() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $f$
  SELECT role FROM profiles WHERE id = auth.uid() $f$;
CREATE FUNCTION public.contains_blocked_term(p text) RETURNS boolean LANGUAGE sql STABLE AS $f$ SELECT p ILIKE '%badword%' $f$;
CREATE FUNCTION public.contains_payment_solicitation(p text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $f$ SELECT p ~* '\\miban\\M' $f$;

INSERT INTO auth.users (id) VALUES ${Object.values(U).map(id => `('${id}')`).join(', ')};
INSERT INTO public.profiles (id, role, date_of_birth) VALUES
  ('${U.owner}', 'customer', '1990-05-01'), ('${U.owner2}', 'customer', '1985-01-01'), ('${U.user}', 'customer', '1988-02-02'),
  ('${U.admin}', 'admin', '1980-01-01'), ('${U.guest}', 'customer', NULL);

-- contact_events as production has it before 20261255: uuid entity_id, 13 actions, four policies, column-level INSERT.
CREATE TABLE public.contact_events (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), module text NOT NULL, entity_id uuid NOT NULL,
  action text NOT NULL, region text, created_at timestamptz NOT NULL DEFAULT now(), lang text, item_id bigint,
  CONSTRAINT contact_events_module_check CHECK (module IN (${MODS16.map(m => `'${m}'`).join(',')})),
  CONSTRAINT contact_events_action_check CHECK (action IN (${actions.map(a => `'${a}'`).join(',')})));
ALTER TABLE public.contact_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.contact_events FROM anon, authenticated;
GRANT INSERT (id, module, entity_id, action, region, lang, item_id) ON public.contact_events TO anon, authenticated;
GRANT SELECT ON public.contact_events TO authenticated;
CREATE POLICY ce_insert_public ON public.contact_events FOR INSERT TO anon, authenticated WITH CHECK (true);
CREATE POLICY ce_select_admin ON public.contact_events FOR SELECT TO authenticated USING ((select public.is_admin()));
CREATE POLICY ce_no_update ON public.contact_events AS RESTRICTIVE FOR UPDATE TO public USING (false) WITH CHECK (false);
CREATE POLICY ce_no_delete ON public.contact_events AS RESTRICTIVE FOR DELETE TO public USING (false);

-- The other five is_previewer() policies of the 1120 contract (eatery x4, places staged): vehicle_sources, dealers and
-- vehicles come from 20261165 itself, which makes the eight production has before 20261255.
CREATE TABLE public.eatery_partners (id int, is_active boolean);
CREATE TABLE public.eatery_menu_items (id int, is_active boolean);
CREATE TABLE public.eatery_photos (id int, is_active boolean);
CREATE TABLE public.eatery_item_options (id int, is_active boolean);
CREATE TABLE public.places (id int, status text);
DO $f$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['eatery_partners','eatery_menu_items','eatery_photos','eatery_item_options'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO anon, authenticated USING (NOT is_active AND (SELECT public.is_previewer()))', t || '_select_preview', t);
  END LOOP;
  ALTER TABLE public.places ENABLE ROW LEVEL SECURITY;
  CREATE POLICY places_select_preview_staged ON public.places FOR SELECT TO anon, authenticated USING (status = 'staged' AND (SELECT public.is_previewer()));
END $f$;

CREATE TABLE public.content_reports (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), reporter_id uuid NOT NULL DEFAULT auth.uid(),
  content_type text NOT NULL, content_id uuid NOT NULL, reason text NOT NULL DEFAULT 'spam', status text NOT NULL DEFAULT 'pending',
  UNIQUE (reporter_id, content_type, content_id),
  CONSTRAINT content_reports_content_type_check CHECK (content_type IN ('answer','facility','message','place','profile','question','review')));
ALTER TABLE public.content_reports ENABLE ROW LEVEL SECURITY;
CREATE POLICY cr_insert ON public.content_reports FOR INSERT TO authenticated WITH CHECK (reporter_id = auth.uid());
${GUARD_MOD}
${AUTO_HIDE}
CREATE TRIGGER auto_hide_on_report AFTER INSERT ON public.content_reports FOR EACH ROW EXECUTE FUNCTION auto_hide_reported_content();

${OLD_AGE}
${OLD_AUTHOR}
REVOKE ALL ON FUNCTION public.admin_content_author(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_content_author(text, uuid) TO authenticated;
${NOTIF_TXT}
${NOTIFY}
REVOKE EXECUTE ON FUNCTION public.notify_module_waitlist(text) FROM PUBLIC, anon;
`

const applyFile = async (d, f) => {
  const r = await applyRaw(d, f)
  if (!r.ok) await d.exec('ROLLBACK; RESET ROLE;')
  return r
}
async function ready(files, fixture = FIXTURE()) {
  const d = await freshDb(fixture)
  for (const f of files) {
    const r = await applyFile(d, f)
    if (!r.ok) return { d, r: { ...r, file: f.split('/').pop() } }
  }
  return { d, r: { ok: true, msg: null } }
}

// who: a user key, 'anon', 'postgres' or 'service'. opts: guest (is_anonymous session), preview (the preview-key header stand-in).
async function as(d, who, sql, { guest = false, preview = false } = {}) {
  await d.exec('RESET ROLE;')
  const claims = who === 'anon' || who === 'postgres' || who === 'service'
    ? (preview ? JSON.stringify({ role: 'anon', preview: true }) : '')
    : JSON.stringify({ sub: U[who], role: 'authenticated', ...(guest ? { is_anonymous: true } : {}), ...(preview ? { preview: true } : {}) })
  await d.query("SELECT set_config('request.jwt.claims', $1, false)", [claims])
  if (who === 'anon') await d.exec('SET ROLE anon;')
  else if (who === 'service') await d.exec('SET ROLE service_role;')
  else if (who !== 'postgres') await d.exec('SET ROLE authenticated;')
  try { return { ok: true, rows: (await d.query(sql)).rows, msg: null } }
  catch (e) { return { ok: false, rows: [], msg: String(e.message || e).split('\n')[0] } }
  finally { await d.exec('RESET ROLE;'); await d.query("SELECT set_config('request.jwt.claims', '', false)") }
}
const SESSIONS = [
  { label: 'anon', who: 'anon' },
  { label: 'guest', who: 'guest', guest: true },
  { label: 'normal user', who: 'user' },
]

// ── ids ────────────────────────────────────────────────────────────────────
const D = { rentA: '11111111-1111-4111-8111-000000000001', rentB: '11111111-1111-4111-8111-000000000002',
            saleA: '11111111-1111-4111-8111-000000000003', saleB: '11111111-1111-4111-8111-000000000004' }
const V = { rentA: '22222222-2222-4222-8222-000000000001', rentB: '22222222-2222-4222-8222-000000000002',
            saleA: '22222222-2222-4222-8222-000000000003', saleB: '22222222-2222-4222-8222-000000000004',
            priv: '22222222-2222-4222-8222-000000000005' }
const label = (map, id) => Object.entries(map).find(([, v]) => v === id)?.[0] ?? `?${id}`
const FIRM_CALL = (mod, dealer, action, vehicle) =>
  `INSERT INTO public.contact_events (module, entity_id, action${vehicle ? ', vehicle_id' : ''}) VALUES ('${mod}', '${dealer}', '${action}'${vehicle ? `, '${vehicle}'` : ''})`

// Seed on any schema (main or new): four dealers, five cars with a photo each, one private listing of owner.
async function seedExec(d) {
  await d.exec('RESET ROLE;')
  await d.query("SELECT set_config('request.jwt.claims', '', false)")
  await d.exec(`
    INSERT INTO public.dealers (id, slug, name, is_rental_company, is_active) VALUES
      ('${D.rentA}', 'rent-a', 'Rent A', true, true), ('${D.rentB}', 'rent-b', 'Rent B', true, false),
      ('${D.saleA}', 'sale-a', 'Sale A', false, true), ('${D.saleB}', 'sale-b', 'Sale B', false, false);
    INSERT INTO public.vehicles (id, intent, source, dealer_id, make, model, status, price, price_per_day, currency, published_at) VALUES
      ('${V.rentA}', 'rent', 'dealer', '${D.rentA}', 'Fiat', 'Egea', 'active', NULL, 30, 'GBP', now()),
      ('${V.rentB}', 'rent', 'dealer', '${D.rentB}', 'Fiat', 'Doblo', 'active', NULL, 35, 'GBP', now()),
      ('${V.saleA}', 'sale', 'dealer', '${D.saleA}', 'Opel', 'Astra', 'active', 5000, NULL, 'GBP', now()),
      ('${V.saleB}', 'sale', 'dealer', '${D.saleB}', 'Opel', 'Corsa', 'active', 4000, NULL, 'GBP', now());
    INSERT INTO public.vehicles (id, intent, source, owner_id, make, model, year, km, fuel, gearbox, body_type, colour, steering, price, currency,
                                 region, contact_phone, status, published_at)
      VALUES ('${V.priv}', 'sale', 'private', '${U.owner}', 'Toyota', 'Corolla', 2018, 65000, 'petrol', 'automatic', 'sedan', 'white', 'right', 9500, 'GBP',
              'Girne', '+905338000000', 'active', now());
    INSERT INTO public.vehicle_images (vehicle_id, storage_path) SELECT id, 'seed/' || right(id::text, 4) || '.jpg' FROM public.vehicles;`)
}

const seenCars = async (d, who, opts) => (await as(d, who, 'SELECT id FROM public.vehicles', opts)).rows.map(r => label(V, r.id)).sort()
const seenDealers = async (d, who, opts) => (await as(d, who, 'SELECT id FROM public.dealers', opts)).rows.map(r => label(D, r.id)).sort()
const LISTING = `INSERT INTO public.vehicles (intent, make, model, year, km, fuel, gearbox, body_type, colour, steering, price, currency, region, area, description, contact_phone)
  VALUES ('sale', 'Toyota', 'Yaris', 2018, 65000, 'petrol', 'automatic', 'sedan', 'white', 'right', 9500, 'GBP', 'Girne', 'Alsancak', 'Tek elden.', '+905338000000')`
const events = async d => (await as(d, 'postgres', `SELECT module, action, entity_id, vehicle_id FROM public.contact_events ORDER BY created_at, id`)).rows

// ── Checks. red: true = must FAIL on main's schema and PASS on the new one; red: false = a positive control, true on both. ──
// Each returns [pass, detail] where detail is the raw value beside the expectation.
const CHECKS = []
const check = (name, red, fn, { newOnly = false } = {}) => CHECKS.push({ name, red, fn, newOnly })

for (const s of SESSIONS) {
  check(`${s.label}: sees exactly the rental car of the live rental firm (0 sale rows, 0 private rows)`, true, async d => {
    const got = await seenCars(d, s.who, s); return [JSON.stringify(got) === JSON.stringify(['rentA']), got]
  })
  check(`${s.label}: sees only the rental dealer (0 non-rental dealers)`, true, async d => {
    const got = await seenDealers(d, s.who, s); return [JSON.stringify(got) === JSON.stringify(['rentA']), got]
  })
  check(`${s.label}: positive control, the live rental firm's car is readable`, false, async d => {
    const got = await seenCars(d, s.who, s); return [got.includes('rentA'), got]
  })
}
check('previewer header (anon): sees the inactive RENTAL firm and its car, not the sale firm nor its car (Mustafa case)', true, async d => {
  const cars = await seenCars(d, 'anon', { preview: true }), dealers = await seenDealers(d, 'anon', { preview: true })
  return [JSON.stringify(cars) === JSON.stringify(['rentA', 'rentB']) && JSON.stringify(dealers) === JSON.stringify(['rentA', 'rentB']), { cars, dealers }]
})
check('previewer header (normal user): same', true, async d => {
  const cars = await seenCars(d, 'user', { preview: true }), dealers = await seenDealers(d, 'user', { preview: true })
  return [JSON.stringify(cars) === JSON.stringify(['rentA', 'rentB']) && JSON.stringify(dealers) === JSON.stringify(['rentA', 'rentB']), { cars, dealers }]
})
check('previewer: positive control, the unpublished rental car is visible', false, async d => {
  const cars = await seenCars(d, 'anon', { preview: true }); return [cars.includes('rentB'), cars]
})
check('admin sees every car and every dealer', false, async d => {
  const cars = await seenCars(d, 'admin'), dealers = await seenDealers(d, 'admin')
  return [cars.length === 5 && dealers.length === 4, { cars, dealers }]
})
check("the owner still sees their own private listing", false, async d => {
  const got = await seenCars(d, 'owner'); return [got.includes('priv'), got]
})
check("another user does NOT see the private listing", true, async d => {
  const got = await seenCars(d, 'owner2'); return [!got.includes('priv'), got]
})
check('private INSERT by a signed-in adult is refused (row-level security)', true, async d => {
  const r = await as(d, 'owner', LISTING); return [!r.ok && /row-level security/.test(r.msg), r.msg ?? 'inserted']
})
check("positive control: an owner still edits their own private listing (the CHECK helpers must be executable by the writing role)", false, async d => {
  const upd = await as(d, 'owner', `UPDATE public.vehicles SET description = 'Yeni açıklama' WHERE id = '${V.priv}' RETURNING id`)
  const after = (await as(d, 'postgres', `SELECT description FROM public.vehicles WHERE id = '${V.priv}'`)).rows[0]
  return [upd.ok && after.description === 'Yeni açıklama', [upd.msg, after]]
})
check('private INSERT by a guest session is refused', false, async d => {
  const r = await as(d, 'guest', LISTING, { guest: true }); return [!r.ok, r.msg ?? 'inserted']
})

// contact_events (the module-level cases use 'call' so they are comparable on main)
const PAIRS = [['anon', {}], ['guest', { guest: true }], ['normal user', {}]]
const whoOf = l => (l === 'anon' ? 'anon' : l === 'guest' ? 'guest' : 'user')
for (const [l, o] of PAIRS) {
  check(`cars tap (call) on the live rental firm is accepted as ${l}`, false, async d => {
    const r = await as(d, whoOf(l), FIRM_CALL('cars', D.rentA, 'call', null), o); return [r.ok, r.msg ?? 'ok']
  })
}
check('cars tap with a vehicle of that firm is accepted (call)', false, async d => {
  const r = await as(d, 'anon', FIRM_CALL('cars', D.rentA, 'call', V.rentA)); return [r.ok, r.msg ?? 'ok']
}, { newOnly: true })
for (const a of ['page_view', 'request_whatsapp']) {
  check(`cars ${a} on the live rental firm + its car is accepted (new actions)`, true, async d => {
    const r = await as(d, 'anon', FIRM_CALL('cars', D.rentA, a, V.rentA)); return [r.ok, r.msg ?? 'ok']
  })
}
check('cars tap refused for an INACTIVE rental firm', true, async d => {
  const r = await as(d, 'anon', FIRM_CALL('cars', D.rentB, 'call', null)); return [!r.ok && /row-level security/.test(r.msg), r.msg ?? 'accepted']
})
check('cars tap refused for a NON-RENTAL dealer (active)', true, async d => {
  const r = await as(d, 'anon', FIRM_CALL('cars', D.saleA, 'call', null)); return [!r.ok && /row-level security/.test(r.msg), r.msg ?? 'accepted']
})
check('cars tap refused for an unknown entity', true, async d => {
  const r = await as(d, 'anon', FIRM_CALL('cars', '99999999-9999-4999-8999-999999999999', 'call', null)); return [!r.ok, r.msg ?? 'accepted']
})
check('cars tap refused for a wrong vehicle_id / dealer pair', true, async d => {
  const r = await as(d, 'anon', FIRM_CALL('cars', D.rentA, 'call', V.rentB)); return [!r.ok, r.msg ?? 'accepted']
}, { newOnly: true })
check('cars tap refused for a vehicle that does not exist', true, async d => {
  const r = await as(d, 'anon', FIRM_CALL('cars', D.rentA, 'call', '99999999-9999-4999-8999-999999999999')); return [!r.ok, r.msg ?? 'accepted']
}, { newOnly: true })
check('qr_scan is never written by a client (anon, guest, admin)', true, async d => {
  const out = []
  for (const [who, o] of [['anon', {}], ['guest', { guest: true }], ['admin', {}]]) out.push((await as(d, who, FIRM_CALL('cars', D.rentA, 'qr_scan', null), o)).ok)
  return [out.every(x => x === false), out]
}, { newOnly: true })
check('a cars tap carrying the ADA Preview key is refused (call, page_view)', true, async d => {
  const a = await as(d, 'anon', FIRM_CALL('cars', D.rentA, 'call', null), { preview: true })
  const b = await as(d, 'user', FIRM_CALL('cars', D.rentA, 'page_view', V.rentA), { preview: true })
  return [!a.ok && !b.ok && /row-level security/.test(a.msg), [a.msg, b.msg]]
})
check('other modules unaffected: a towing call inserts, also with the preview header', false, async d => {
  const a = await as(d, 'anon', FIRM_CALL('towing', D.rentA, 'call', null))
  const b = await as(d, 'anon', FIRM_CALL('towing', D.rentA, 'call', null), { preview: true })
  const c = await as(d, 'user', FIRM_CALL('hotels', D.saleB, 'call', null), { preview: true })
  return [a.ok && b.ok && c.ok, [a.msg, b.msg, c.msg]]
})
check('vehicle_id on a non-cars module is refused (CHECK)', true, async d => {
  const r = await as(d, 'anon', FIRM_CALL('towing', D.rentA, 'call', V.rentA)); return [!r.ok && /contact_events_vehicle_id_check/.test(r.msg), r.msg ?? 'accepted']
}, { newOnly: true })
check('nobody reads or changes contact_events through the client (select admin only; update/delete none)', false, async d => {
  const anonRead = await as(d, 'anon', 'SELECT 1 FROM public.contact_events')
  const userRead = (await as(d, 'user', 'SELECT id FROM public.contact_events')).rows.length
  const adminRead = (await as(d, 'admin', 'SELECT id FROM public.contact_events')).rows.length
  const upd = await as(d, 'admin', "UPDATE public.contact_events SET region = 'x'")
  return [!anonRead.ok && userRead === 0 && adminRead > 0 && (upd.rows.length === 0), { anonRead: anonRead.msg, userRead, adminRead: adminRead > 0 }]
})

// ── Checks that exist only on the new schema (the functions do not exist on main: red by construction) ──
const NEWCHECKS = []
const ncheck = (name, fn) => NEWCHECKS.push({ name, fn })
const RPC = {
  firms: 'SELECT public.admin_rental_firms()',
  upsertFirm: `SELECT public.admin_rental_upsert_firm('{"name":"X"}')`,
  upsertCar: `SELECT public.admin_rental_upsert_car('{"dealer_id":"${D.rentA}","make":"X","model":"Y"}')`,
  removeCar: `SELECT public.admin_rental_remove_car('${V.rentA}')`,
  approval: `SELECT public.admin_rental_set_approval('${D.rentA}', 'approved')`,
  live: `SELECT public.admin_rental_set_live('${D.rentA}', false)`,
}
for (const [k, sql] of Object.entries(RPC)) {
  ncheck(`${k}: anon, guest and a normal user are refused; the admin passes (positive control)`, async d => {
    const out = {}
    for (const s of SESSIONS) out[s.label] = (await as(d, s.who, sql, s)).ok
    const adminRun = await as(d, 'admin', sql)
    return [Object.values(out).every(x => x === false) && adminRun.ok, { ...out, admin: adminRun.ok, adminMsg: adminRun.msg }]
  })
}
ncheck('a guest and a normal user are refused with NOT_ADMIN (the gate itself, not only the grant)', async d => {
  const g = await as(d, 'guest', RPC.firms, { guest: true }), n = await as(d, 'user', RPC.firms)
  return [/NOT_ADMIN/.test(g.msg) && /NOT_ADMIN/.test(n.msg), [g.msg, n.msg]]
})
ncheck('an admin acting as a GUEST session is refused (is_anonymous_session)', async d => {
  const r = await as(d, 'admin', RPC.firms, { guest: true }); return [!r.ok && /NOT_ADMIN/.test(r.msg), r.msg ?? 'ran']
})

let firmId, firm2, car1, car2, demoId
ncheck('admin creates a firm: slug generated from the partner number, never the name; ops row nested; is_active stays false', async d => {
  const r = await as(d, 'admin', `SELECT public.admin_rental_upsert_firm('{"name":"Secret Cars Ltd","phone":"+905331112233","profile_i18n":{"Turkish":{"description":"Merhaba"}},"desk_languages":["Turkish","Russian"],"currency":"GBP","min_age":21,"signed_at":"2026-12-01","kind":"c","notes":"n"}') AS id`)
  firmId = r.rows[0]?.id
  const row = (await as(d, 'postgres', `SELECT slug, is_active, is_rental_company, is_demo FROM public.dealers WHERE id = '${firmId}'`)).rows[0]
  const ops = (await as(d, 'postgres', `SELECT partner_no, kind, approval_state, listing_start_date FROM private.rental_firm_ops WHERE dealer_id = '${firmId}'`)).rows[0]
  return [r.ok && row?.slug === `partner-${ops?.partner_no}` && !/secret|cars/i.test(row.slug) && row.is_active === false && row.is_rental_company === true
          && ops?.approval_state === 'draft' && ops.listing_start_date === null && ops.kind === 'c', { row, ops, msg: r.msg }]
})
ncheck('admin_rental_firms returns ops + cars nested, and never the consent columns', async d => {
  const r = await as(d, 'admin', 'SELECT public.admin_rental_firms() AS j')
  const arr = r.rows[0]?.j ?? []
  const f = arr.find(x => x.id === firmId)
  return [Array.isArray(arr) && f?.ops?.partner_no >= 1 && Array.isArray(f.cars) && !('consent_date' in f) && !('consent_note' in f) && f.profile_i18n?.Turkish?.description === 'Merhaba'
          && !arr.some(x => x.id === D.saleA), { keys: f ? Object.keys(f).length : null, ops: f?.ops, sale_in_list: arr.some(x => x.id === D.saleA) }]
})
ncheck('upsert_firm refuses is_active (never written), unknown fields, and a non-rental dealer id', async d => {
  const a = await as(d, 'admin', `SELECT public.admin_rental_upsert_firm('{"id":"${firmId}","is_active":true}')`)
  const b = await as(d, 'admin', `SELECT public.admin_rental_upsert_firm('{"id":"${firmId}","bogus":1}')`)
  const c = await as(d, 'admin', `SELECT public.admin_rental_upsert_firm('{"id":"${D.saleA}","name":"Hijack"}')`)
  const still = (await as(d, 'postgres', `SELECT is_active FROM public.dealers WHERE id = '${firmId}'`)).rows[0].is_active
  const sale = (await as(d, 'postgres', `SELECT name FROM public.dealers WHERE id = '${D.saleA}'`)).rows[0].name
  return [!a.ok && /UNKNOWN_FIELD/.test(a.msg) && !b.ok && !c.ok && /NOT_A_RENTAL_FIRM/.test(c.msg) && still === false && sale === 'Sale A', [a.msg, b.msg, c.msg, still, sale]]
})
ncheck('upsert_firm update changes only the given keys; null clears one', async d => {
  const r = await as(d, 'admin', `SELECT public.admin_rental_upsert_firm('{"id":"${firmId}","min_age":23,"phone":null}')`)
  const row = (await as(d, 'postgres', `SELECT min_age, phone, currency, desk_languages FROM public.dealers WHERE id = '${firmId}'`)).rows[0]
  return [r.ok && row.min_age === 23 && row.phone === null && row.currency === 'GBP' && JSON.stringify(row.desk_languages) === '["Turkish","Russian"]', row]
})
ncheck('profile_i18n rejects a tr key, an unknown field and a non-string; accepts the valid shape (positive control)', async d => {
  const bad = []
  for (const j of ['{"tr":{"description":"x"}}', '{"Turkish":{"nope":"x"}}', '{"Turkish":{"description":5}}', '{"Turkish":{"description":""}}', '[]']) {
    const r = await as(d, 'admin', `SELECT public.admin_rental_upsert_firm('{"id":"${firmId}","profile_i18n":${j}}')`)
    bad.push(!r.ok && /dealers_profile_i18n_check/.test(r.msg))
  }
  const ok = await as(d, 'admin', `SELECT public.admin_rental_upsert_firm('{"id":"${firmId}","profile_i18n":{"Turkish":{"description":"a","hours":"9-5"},"English":{"description":"b"}}}')`)
  return [bad.every(Boolean) && ok.ok, { bad, ok: ok.msg }]
})
ncheck('desk_languages rejects tr / en / TR / empty / 13 entries; accepts any real language name (positive control)', async d => {
  const bad = []
  for (const j of ['["tr"]', '["en"]', '["TR"]', '[]x', '["Turkish","e"]', JSON.stringify(Array.from({ length: 13 }, (_, i) => `Lang${'abcdefghijklm'[i]}`))]) {
    let arr
    try { arr = JSON.parse(j) } catch { arr = null }
    const r = await as(d, 'admin', `SELECT public.admin_rental_upsert_firm('{"id":"${firmId}","desk_languages":${arr === null ? '"x"' : JSON.stringify(arr)}}')`)
    bad.push(!r.ok)
  }
  const ok = await as(d, 'admin', `SELECT public.admin_rental_upsert_firm('{"id":"${firmId}","desk_languages":["Turkish","Ukrainian","Persian"]}')`)
  return [bad.every(Boolean) && ok.ok, { bad, ok: ok.msg }]
})
ncheck('other firm fields: negative fee, min_age 15, currency EUR2, payment method unknown are refused; valid values accepted', async d => {
  const bad = []
  for (const j of ['"airport_fee":-1', '"min_age":15', '"currency":"EU2"', '"payment_methods":["cheque"]', '"min_days":0', '"deposit_amount":-5']) {
    bad.push(!(await as(d, 'admin', `SELECT public.admin_rental_upsert_firm('{"id":"${firmId}",${j}}')`)).ok)
  }
  const ok = await as(d, 'admin', `SELECT public.admin_rental_upsert_firm('{"id":"${firmId}","airport_fee":0,"airport_delivery":true,"min_days":3,"deposit_amount":100,"excess_amount":500,"payment_methods":["cash","card"],"is_founding":true,"sort_rank":5}')`)
  return [bad.every(Boolean) && ok.ok, { bad, ok: ok.msg }]
})
ncheck('set_live refuses NOT_APPROVED, then NO_CARS (approved, no car), NO_CARS (car without photo); succeeds with an active car with a photo', async d => {
  const a = await as(d, 'admin', `SELECT public.admin_rental_set_live('${firmId}', true)`)
  await as(d, 'admin', `SELECT public.admin_rental_set_approval('${firmId}', 'approved')`)
  await as(d, 'admin', `SELECT public.admin_rental_upsert_firm('{"id":"${firmId}","phone":"+905331112233"}')`)
  const b = await as(d, 'admin', `SELECT public.admin_rental_set_live('${firmId}', true)`)
  const c1 = await as(d, 'admin', `SELECT public.admin_rental_upsert_car('{"dealer_id":"${firmId}","make":"Kia","model":"Picanto","year":2022,"gearbox":"manual","fuel":"petrol","seats":4,"price_per_day":22,"season_rates":[{"from":"06-01","to":"09-15","price_per_day":30}]}') AS id`)
  car1 = c1.rows[0]?.id
  const c = await as(d, 'admin', `SELECT public.admin_rental_set_live('${firmId}', true)`)
  await as(d, 'postgres', `INSERT INTO public.vehicle_images (vehicle_id, storage_path) VALUES ('${car1}', 'seed/c1.jpg')`)
  const e = await as(d, 'admin', `SELECT public.admin_rental_set_live('${firmId}', true)`)
  const live = (await as(d, 'postgres', `SELECT is_active FROM public.dealers WHERE id = '${firmId}'`)).rows[0].is_active
  const lsd = (await as(d, 'postgres', `SELECT listing_start_date FROM private.rental_firm_ops WHERE dealer_id = '${firmId}'`)).rows[0].listing_start_date
  return [/NOT_APPROVED/.test(a.msg) && /NO_CARS/.test(b.msg) && c1.ok && /NO_CARS/.test(c.msg) && e.ok && live === true && lsd === null, [a.msg, b.msg, c.msg, e.msg, live, lsd]]
})
ncheck('set_live refuses NO_CONTACT (neither phone nor whatsapp); allowed with phone only, and with whatsapp only', async d => {
  const mk = async (name, extra) => {
    const r = await as(d, 'admin', `SELECT public.admin_rental_upsert_firm('{"name":"${name}"${extra}}') AS id`)
    const id = r.rows[0]?.id
    await as(d, 'admin', `SELECT public.admin_rental_set_approval('${id}', 'approved')`)
    const c = await as(d, 'admin', `SELECT public.admin_rental_upsert_car('{"dealer_id":"${id}","make":"K","model":"C"}') AS id`)
    await as(d, 'postgres', `INSERT INTO public.vehicle_images (vehicle_id, storage_path) VALUES ('${c.rows[0]?.id}', 'seed/nc.jpg')`)
    return id
  }
  const none = await mk('NoContact', '')
  const ph = await mk('PhoneOnly', ',"phone":"+905331110000"')
  const wa = await mk('WaOnly', ',"whatsapp":"+905331110001"')
  const live = id => as(d, 'admin', `SELECT public.admin_rental_set_live('${id}', true)`)
  const a = await live(none), c = await live(ph), e = await live(wa)
  return [!a.ok && /NO_CONTACT/.test(a.msg) && c.ok && e.ok, [a.msg, c.msg, e.msg]]
})
ncheck('the RPC car is intent rent, source dealer, owner NULL, status active, external_id c1; vehicles_guard did not rewrite it; seats / season_rates stored', async d => {
  const row = (await as(d, 'postgres', `SELECT intent, source, owner_id, status, external_id, dealer_id = '${firmId}' mine, seats, season_rates, currency, published_at IS NOT NULL pub FROM public.vehicles WHERE id = '${car1}'`)).rows[0]
  return [row.intent === 'rent' && row.source === 'dealer' && row.owner_id === null && row.status === 'active' && row.external_id === 'c1' && row.mine && row.seats === 4
          && row.season_rates?.[0]?.price_per_day === 30 && row.currency === 'GBP' && row.pub, row]
})
ncheck('the live firm and its car are now visible to anon; a second car gets c2; removing c1 never frees the number', async d => {
  const seen = (await as(d, 'anon', `SELECT id FROM public.vehicles WHERE dealer_id = '${firmId}'`)).rows.length
  const c2 = await as(d, 'admin', `SELECT public.admin_rental_upsert_car('{"dealer_id":"${firmId}","make":"Fiat","model":"Egea"}') AS id`)
  car2 = c2.rows[0]?.id
  const rm = await as(d, 'admin', `SELECT public.admin_rental_remove_car('${car1}')`)
  const c3 = await as(d, 'admin', `SELECT public.admin_rental_upsert_car('{"dealer_id":"${firmId}","make":"Fiat","model":"Tipo"}') AS id`)
  const ext = (await as(d, 'postgres', `SELECT external_id, status FROM public.vehicles WHERE dealer_id = '${firmId}' ORDER BY external_id`)).rows
  return [seen === 1 && rm.ok && JSON.stringify(ext) === JSON.stringify([{ external_id: 'c1', status: 'removed' }, { external_id: 'c2', status: 'active' }, { external_id: 'c3', status: 'active' }]), { seen, ext }]
})
ncheck('upsert_car refuses an unknown field, a dealer that is not a rental firm, and a dealer change on update', async d => {
  const a = await as(d, 'admin', `SELECT public.admin_rental_upsert_car('{"dealer_id":"${firmId}","make":"A","model":"B","status":"pending"}')`)
  const b = await as(d, 'admin', `SELECT public.admin_rental_upsert_car('{"dealer_id":"${D.saleA}","make":"A","model":"B"}')`)
  const c = await as(d, 'admin', `SELECT public.admin_rental_upsert_car('{"id":"${car2}","dealer_id":"${D.rentA}"}')`)
  const e = await as(d, 'admin', `SELECT public.admin_rental_upsert_car('{"id":"${V.saleA}","make":"Z"}')`)
  const u = await as(d, 'admin', `SELECT public.admin_rental_upsert_car('{"id":"${car2}","price_per_day":41,"season_rates":null}')`)
  return [!a.ok && !b.ok && /NOT_A_RENTAL_FIRM/.test(b.msg) && !c.ok && !e.ok && /CAR_NOT_FOUND/.test(e.msg) && u.ok, [a.msg, b.msg, c.msg, e.msg, u.msg]]
})
ncheck('season_rates rejects 7 entries, a bad date, a zero price and an extra key; accepts none', async d => {
  const bad = []
  const seven = JSON.stringify(Array.from({ length: 7 }, () => ({ from: '01-01', to: '01-31', price_per_day: 10 })))
  for (const j of [seven, '[{"from":"13-01","to":"01-31","price_per_day":10}]', '[{"from":"01-01","to":"01-31","price_per_day":0}]', '[{"from":"01-01","to":"01-31","price_per_day":1,"x":1}]', '{"a":1}']) {
    bad.push(!(await as(d, 'admin', `SELECT public.admin_rental_upsert_car('{"id":"${car2}","season_rates":${j}}')`)).ok)
  }
  const ok = await as(d, 'admin', `SELECT public.admin_rental_upsert_car('{"id":"${car2}","seats":5,"season_rates":[{"from":"12-15","to":"01-10","price_per_day":55}]}')`)
  return [bad.every(Boolean) && ok.ok, { bad, ok: ok.msg }]
})
ncheck('moving a live firm out of approved switches it off', async d => {
  await as(d, 'postgres', `INSERT INTO public.vehicle_images (vehicle_id, storage_path) VALUES ('${car2}', 'seed/c2.jpg')`)
  const wasLive = (await as(d, 'postgres', `SELECT is_active FROM public.dealers WHERE id = '${firmId}'`)).rows[0].is_active
  await as(d, 'admin', `SELECT public.admin_rental_set_approval('${firmId}', 'withdrawn')`)
  const off = (await as(d, 'postgres', `SELECT is_active FROM public.dealers WHERE id = '${firmId}'`)).rows[0].is_active
  const bad = await as(d, 'admin', `SELECT public.admin_rental_set_approval('${firmId}', 'bogus')`)
  await as(d, 'admin', `SELECT public.admin_rental_set_approval('${firmId}', 'approved')`)
  const live = await as(d, 'admin', `SELECT public.admin_rental_set_live('${firmId}', true)`)
  const stop = await as(d, 'admin', `SELECT public.admin_rental_set_live('${firmId}', false)`)
  return [wasLive === true && off === false && !bad.ok && live.ok && stop.ok, [wasLive, off, bad.msg, live.msg, stop.msg]]
})
ncheck('demo firm: IS_DEMO from set_live, no partner number, slug demo-xxxxxxxx; dealers_demo_never_active refuses a direct activation; the demo can be read by the previewer only once active=false', async d => {
  const r = await as(d, 'admin', `SELECT public.admin_rental_upsert_firm('{"name":"Demo Cars","is_demo":true}') AS id`)
  demoId = r.rows[0]?.id
  await as(d, 'admin', `SELECT public.admin_rental_set_approval('${demoId}', 'approved')`)
  await as(d, 'admin', `SELECT public.admin_rental_upsert_car('{"dealer_id":"${demoId}","make":"D","model":"E"}')`)
  const live = await as(d, 'admin', `SELECT public.admin_rental_set_live('${demoId}', true)`)
  const direct = await as(d, 'postgres', `UPDATE public.dealers SET is_active = true WHERE id = '${demoId}'`)
  const direct2 = await as(d, 'postgres', `UPDATE public.dealers SET is_demo = true, is_active = true WHERE id = '${D.rentA}'`)
  const control = await as(d, 'postgres', `UPDATE public.dealers SET is_active = false WHERE id = '${demoId}'`)
  const row = (await as(d, 'postgres', `SELECT d.slug, o.partner_no FROM public.dealers d JOIN private.rental_firm_ops o ON o.dealer_id = d.id WHERE d.id = '${demoId}'`)).rows[0]
  const flip = await as(d, 'admin', `SELECT public.admin_rental_upsert_firm('{"id":"${demoId}","is_demo":false}')`)
  return [!live.ok && /IS_DEMO/.test(live.msg) && !direct.ok && /dealers_demo_never_active/.test(direct.msg) && !direct2.ok && /dealers_demo_never_active/.test(direct2.msg)
          && control.ok && /^demo-[0-9a-f]{8}$/.test(row.slug) && row.partner_no === null && !flip.ok && /IS_DEMO_IMMUTABLE/.test(flip.msg), [live.msg, direct.msg, row, flip.msg]]
})
ncheck('cars taps: the live firm is accepted, the demo (made active by a superuser bypass of the CHECK is impossible) and the inactive firm are refused', async d => {
  await as(d, 'admin', `SELECT public.admin_rental_set_live('${firmId}', true)`)
  const live = await as(d, 'anon', FIRM_CALL('cars', firmId, 'page_view', car2))
  const demo = await as(d, 'anon', FIRM_CALL('cars', demoId, 'call', null))
  const off = await (async () => { await as(d, 'admin', `SELECT public.admin_rental_set_live('${firmId}', false)`); return as(d, 'anon', FIRM_CALL('cars', firmId, 'call', null)) })()
  return [live.ok && !demo.ok && /row-level security/.test(demo.msg) && !off.ok, [live.msg, demo.msg, off.msg]]
})
ncheck('listing_start_date is write-once: NULL to a date is allowed, date to another date and date to NULL are refused; partner_no is write-once too', async d => {
  const set = await as(d, 'postgres', `UPDATE private.rental_firm_ops SET listing_start_date = '2026-12-31' WHERE dealer_id = '${firmId}'`)
  const same = await as(d, 'postgres', `UPDATE private.rental_firm_ops SET listing_start_date = '2026-12-31', notes = 'again' WHERE dealer_id = '${firmId}'`)
  const other = await as(d, 'postgres', `UPDATE private.rental_firm_ops SET listing_start_date = '2027-01-01' WHERE dealer_id = '${firmId}'`)
  const nul = await as(d, 'postgres', `UPDATE private.rental_firm_ops SET listing_start_date = NULL WHERE dealer_id = '${firmId}'`)
  const pn = await as(d, 'postgres', `UPDATE private.rental_firm_ops SET partner_no = 999 WHERE dealer_id = '${firmId}'`)
  const val = (await as(d, 'postgres', `SELECT listing_start_date::text s FROM private.rental_firm_ops WHERE dealer_id = '${firmId}'`)).rows[0].s
  return [set.ok && same.ok && !other.ok && /LISTING_START_WRITE_ONCE/.test(other.msg) && !nul.ok && /LISTING_START_WRITE_ONCE/.test(nul.msg) && !pn.ok && /PARTNER_NO_WRITE_ONCE/.test(pn.msg) && val === '2026-12-31', [set.msg, same.msg, other.msg, nul.msg, pn.msg, val]]
})
ncheck('admin_rental_upsert_firm / set_approval never touch listing_start_date (Slice 1 never stamps it)', async d => {
  const val = (await as(d, 'postgres', `SELECT listing_start_date::text s FROM private.rental_firm_ops WHERE dealer_id = '${demoId}'`)).rows[0].s
  const all = (await as(d, 'postgres', `SELECT count(*)::int n FROM private.rental_firm_ops WHERE listing_start_date IS NOT NULL AND dealer_id <> '${firmId}'`)).rows[0].n
  return [val === null && all === 0, [val, all]]
})
ncheck('partner_no is never reused: the next firm after a deleted one gets a new number', async d => {
  const r2 = await as(d, 'admin', `SELECT public.admin_rental_upsert_firm('{"name":"Second"}') AS id`)
  firm2 = r2.rows[0].id
  const n2 = (await as(d, 'postgres', `SELECT partner_no FROM private.rental_firm_ops WHERE dealer_id = '${firm2}'`)).rows[0].partner_no
  const del = await as(d, 'postgres', `DELETE FROM public.dealers WHERE id = '${firm2}'`)
  const r3 = await as(d, 'admin', `SELECT public.admin_rental_upsert_firm('{"name":"Third"}') AS id`)
  const n3 = (await as(d, 'postgres', `SELECT partner_no FROM private.rental_firm_ops WHERE dealer_id = '${r3.rows[0].id}'`)).rows[0].partner_no
  const gone = (await as(d, 'postgres', `SELECT count(*)::int n FROM private.rental_firm_ops WHERE dealer_id = '${firm2}'`)).rows[0].n
  const dup = await as(d, 'postgres', `INSERT INTO private.rental_firm_ops (dealer_id, partner_no) VALUES ('${D.rentB}', ${n3})`)
  return [del.ok && gone === 0 && n3 > n2 && !dup.ok, { n2, n3, dup: dup.msg }]
})
ncheck('private.rental_firm_ops is unreadable and unwritable by anon, guest, normal user and admin (positive control: postgres reads it)', async d => {
  const out = {}
  for (const s of [...SESSIONS, { label: 'admin', who: 'admin' }]) {
    const sel = await as(d, s.who, 'SELECT count(*) FROM private.rental_firm_ops', s)
    const ins = await as(d, s.who, `INSERT INTO private.rental_firm_ops (dealer_id) VALUES ('${D.saleA}')`, s)
    out[s.label] = !sel.ok && !ins.ok
  }
  const pg = await as(d, 'postgres', 'SELECT count(*)::int n FROM private.rental_firm_ops')
  const seq = await as(d, 'user', "SELECT nextval('private.rental_partner_no_seq')")
  return [Object.values(out).every(Boolean) && pg.rows[0].n > 0 && !seq.ok, { ...out, rows: pg.rows[0].n > 0 }]
})
ncheck('rental_partner_dealer: service_role resolves a partner number; anon, guest, normal user and admin are refused', async d => {
  const no = (await as(d, 'postgres', `SELECT partner_no FROM private.rental_firm_ops WHERE dealer_id = '${firmId}'`)).rows[0].partner_no
  const sv = await as(d, 'service', `SELECT public.rental_partner_dealer(${no}) AS id`)
  const none = await as(d, 'service', 'SELECT public.rental_partner_dealer(987654) AS id')
  const refused = []
  for (const s of [...SESSIONS, { label: 'admin', who: 'admin' }]) refused.push(!(await as(d, s.who, `SELECT public.rental_partner_dealer(${no})`, s)).ok)
  return [sv.ok && sv.rows[0].id === firmId && none.ok && none.rows[0].id === null && refused.every(Boolean), { sv: sv.ok, none: none.rows[0]?.id, refused }]
})
ncheck('clients read the new dealer columns on a live firm (positive control) and cannot write them', async d => {
  await as(d, 'admin', `SELECT public.admin_rental_set_live('${firmId}', true)`)
  const read = await as(d, 'anon', `SELECT profile_i18n, desk_languages, min_age, currency, sort_rank, is_founding, is_demo FROM public.dealers WHERE id = '${firmId}'`)
  const cars = await as(d, 'anon', `SELECT seats, season_rates FROM public.vehicles WHERE dealer_id = '${firmId}'`)
  const w1 = await as(d, 'user', `UPDATE public.dealers SET min_age = 99 WHERE id = '${firmId}'`)
  const w2 = await as(d, 'admin', `UPDATE public.dealers SET is_active = false WHERE id = '${firmId}'`)
  const w3 = await as(d, 'user', `UPDATE public.vehicles SET seats = 9 WHERE dealer_id = '${firmId}'`)
  const consent = await as(d, 'admin', `SELECT consent_date FROM public.dealers LIMIT 1`)
  return [read.ok && read.rows.length === 1 && cars.ok && cars.rows.length >= 1 && !w1.ok && !w2.ok && !w3.ok && !consent.ok, { read: read.rows.length, cars: cars.rows.length, w1: w1.msg, w2: w2.msg, w3: w3.msg }]
})
ncheck('policy sets: vehicles 11 (4 RESTRICTIVE), dealers 4, contact_events 5, private.rental_firm_ops 0; is_previewer() in exactly 9 policies, only SELECT-with-unpublished plus ce_cars_live_only', async d => {
  const q = async sql => (await as(d, 'postgres', sql)).rows
  const v = await q(`SELECT count(*)::int n, count(*) FILTER (WHERE permissive = 'RESTRICTIVE')::int r FROM pg_policies WHERE schemaname='public' AND tablename='vehicles'`)
  const dl = await q(`SELECT count(*)::int n FROM pg_policies WHERE schemaname='public' AND tablename='dealers'`)
  const ce = await q(`SELECT count(*)::int n FROM pg_policies WHERE schemaname='public' AND tablename='contact_events'`)
  const op = await q(`SELECT count(*)::int n FROM pg_policies WHERE schemaname='private'`)
  const pv = await q(`SELECT count(*)::int n, count(*) FILTER (WHERE cmd = 'INSERT')::int ins, string_agg(policyname, ',') FILTER (WHERE cmd = 'INSERT') p FROM pg_policies WHERE coalesce(qual,'') LIKE '%is_previewer()%' OR coalesce(with_check,'') LIKE '%is_previewer()%'`)
  return [v[0].n === 11 && v[0].r === 4 && dl[0].n === 4 && ce[0].n === 5 && op[0].n === 0 && pv[0].n === 9 && pv[0].ins === 1 && pv[0].p === 'ce_cars_live_only', { v: v[0], dl: dl[0].n, ce: ce[0].n, private: op[0].n, pv: pv[0] }]
})

// ── Run ────────────────────────────────────────────────────────────────────
let bad = 0
const failures = []
const t = (name, ok, detail) => {
  if (!ok) { bad++; failures.push(name) }
  console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : `  — ${JSON.stringify(detail)}`}`)
}
const runChecks = async (d, onMain) => {
  const res = {}
  for (const c of CHECKS) {
    if (onMain && c.newOnly) continue
    try { res[c.name] = await c.fn(d) } catch (e) { res[c.name] = [false, `threw: ${String(e.message || e).split('\n')[0]}`] }
  }
  return res
}

console.log('\nRED FIRST: main\'s schema (the nine release files, no 20261254 / 20261255)')
const main = await ready(MAIN)
t('main applies', main.r.ok, main.r)
await seedExec(main.d)
const onMain = await runChecks(main.d, true)
for (const c of CHECKS) {
  if (c.newOnly) continue
  const [pass, detail] = onMain[c.name]
  if (c.red) t(`red on main: ${c.name}`, pass === false, { passedOnMain: pass, detail })
  else t(`control true on main: ${c.name}`, pass === true, detail)
}
// The previewer count on main: the eight of the 1120 contract (the fixture seeds five, 20261165 adds three).
const mainPv = (await as(main.d, 'postgres', `SELECT count(*)::int n FROM pg_policies WHERE coalesce(qual,'') LIKE '%is_previewer()%' OR coalesce(with_check,'') LIKE '%is_previewer()%'`)).rows[0].n
t('main has the eight is_previewer() policies of the 1120 contract (fixture sanity)', mainPv === 8, mainPv)

console.log('\nGREEN: the two new files applied (their own assertions run inside the apply)')
const fresh = await ready([...MAIN, ...NEW])
t('both files apply, assertions included', fresh.r.ok, fresh.r)
if (!fresh.r.ok) { console.log(`\n${bad} FAILED`); process.exit(1) }
await seedExec(fresh.d)
const onNew = await runChecks(fresh.d, false)
for (const c of CHECKS) {
  const [pass, detail] = onNew[c.name]
  t(c.name, pass === true, detail)
}
console.log('\nnew-schema checks (functions, ops table, counted taps)')
for (const c of NEWCHECKS) {
  let out
  try { out = await c.fn(fresh.d) } catch (e) { out = [false, `threw: ${String(e.message || e).split('\n')[0]}`] }
  t(c.name, out[0] === true, out[1])
}
const onMainNew = []
for (const c of NEWCHECKS.slice(0, 6)) {
  const r = await c.fn(main.d).catch(e => [false, String(e.message || e)])
  onMainNew.push(r[0])
}
t('red on main: every admin function is missing (the six access checks fail there)', onMainNew.every(x => x === false), onMainNew)

// ── verify_schema tokens of this release: green after, and not green before ─
{
  const vs = readFileSync(fileURLToPath(new URL('../supabase/verify_schema.sql', import.meta.url)), 'utf8')
  const tokens = []
  const re = /UNION ALL SELECT '(20261254_rental_only|20261255_rental_firms)','([^']*(?:''[^']*)*)',\n/g
  let m
  while ((m = re.exec(vs))) {
    const rest = vs.slice(re.lastIndex)
    const end = rest.search(/\n\s*(?:--[^\n]*\n\s*)*(?:UNION ALL SELECT|\) z\b)/)
    tokens.push({ label: `${m[1]}: ${m[2].replace(/''/g, "'").slice(0, 100)}`, expr: rest.slice(0, end) })
  }
  console.log(`\nverify_schema tokens of this release (${tokens.length})`)
  const clean = await ready([...MAIN, ...NEW])
  for (const tk of tokens) {
    const after = await as(clean.d, 'postgres', `SELECT (${tk.expr}\n) AS ok`)
    const before = await as(main.d, 'postgres', `SELECT (${tk.expr}\n) AS ok`)
    t(`green after: ${tk.label}`, after.ok && after.rows[0].ok === true, after.ok ? after.rows[0].ok : after.msg)
    t('  …and not green on main', before.ok ? before.rows[0].ok === false : false, before.ok ? before.rows[0].ok : before.msg)
  }
  t('found the release tokens (positive control on the parser)', tokens.length >= 6, tokens.length)
}

// ── Mutants ────────────────────────────────────────────────────────────────
const dir = mkdtempSync(join(tmpdir(), 'rental-'))
function mutantFiles(file, from, to) {
  const src = readFileSync(mig(file), 'utf8')
  if (!src.includes(from)) throw new Error(`mutant anchor not found in ${file}: ${from.slice(0, 60)}`)
  const p = join(dir, file)
  writeFileSync(p, src.replace(from, () => to))
  return [...MAIN, ...NEW.map(f => (f.endsWith(file) ? p : f))]
}
console.log('\nmutants that the files must refuse at apply (their own assertions)')
const refused = async (name, files) => {
  const { r } = await ready(files)
  t(`${name} → refused`, r.ok === false, r)
  if (!r.ok) console.log(`      [${r.file}] ${r.msg.slice(0, 140)}`)
}
await refused('254: private posting policy not restrictive', mutantFiles('20261254_rental_only.sql', 'CREATE POLICY vehicles_private_posting_paused ON public.vehicles\n  AS RESTRICTIVE FOR INSERT', 'CREATE POLICY vehicles_private_posting_paused ON public.vehicles\n  FOR INSERT'))
await refused('254: dealers_rental_only forgets admins', mutantFiles('20261254_rental_only.sql', 'USING (is_rental_company OR (SELECT public.is_admin()));', 'USING (is_rental_company);'))
await refused('255: ce_cars_live_only without the preview exclusion', mutantFiles('20261255_rental_firms.sql', "OR (NOT (SELECT public.is_previewer())\n                  AND action", "OR (action"))
await refused('255: ce_cars_live_only lets a client write qr_scan', mutantFiles('20261255_rental_firms.sql', "action IN ('page_view', 'call', 'request_whatsapp')", "action IN ('page_view', 'call', 'request_whatsapp', 'qr_scan')"))
await refused('255: an admin function loses its admin gate', mutantFiles('20261255_rental_firms.sql', "  IF NOT public.is_admin() OR public.is_anonymous_session() THEN\n    RAISE EXCEPTION 'NOT_ADMIN' USING ERRCODE = '42501';\n  END IF;\n  UPDATE public.vehicles v SET status = 'removed'", "  UPDATE public.vehicles v SET status = 'removed'"))
await refused('255: the ops table granted to anon', mutantFiles('20261255_rental_firms.sql', 'REVOKE ALL ON TABLE private.rental_firm_ops FROM PUBLIC, anon, authenticated;', 'GRANT SELECT ON TABLE private.rental_firm_ops TO anon;'))
await refused('255: rental_partner_dealer granted to authenticated', mutantFiles('20261255_rental_firms.sql', 'GRANT EXECUTE ON FUNCTION public.rental_partner_dealer(integer) TO service_role;', 'GRANT EXECUTE ON FUNCTION public.rental_partner_dealer(integer) TO service_role, authenticated;'))
await refused('255: a new dealers column writable by authenticated', mutantFiles('20261255_rental_firms.sql', 'GRANT SELECT (seats, season_rates) ON public.vehicles TO anon, authenticated;', 'GRANT SELECT (seats, season_rates) ON public.vehicles TO anon, authenticated;\nGRANT UPDATE (seats) ON public.vehicles TO authenticated;'))
await refused('255: the write-once trigger loses its condition', mutantFiles('20261255_rental_firms.sql', 'IF OLD.listing_start_date IS NOT NULL AND NEW.listing_start_date IS DISTINCT FROM OLD.listing_start_date THEN', 'IF false THEN'))
{
  const { r } = await ready([...MAIN, ...NEW], FIXTURE({ actions: ACTIONS13.filter(a => a !== 'menu') }))
  t('255: the live action CHECK lacks one of the 13 (live drift) → refused', r.ok === false && /REFUSING: the live action CHECK/.test(r.msg), r)
}

console.log('\nmutants applied, then a rule is removed: the named behaviour checks must go red')
const caught = async (name, break_, mustFail) => {
  const { d, r } = await ready([...MAIN, ...NEW])
  if (!r.ok) { t(`${name}: applies`, false, r); return }
  await seedExec(d)
  await d.exec(break_)
  const res = await runChecks(d, false)
  const red = CHECKS.filter(c => res[c.name]?.[0] !== true).map(c => c.name)
  const hit = mustFail.filter(m => red.includes(m))
  t(`${name} → caught by ${mustFail.length} named check(s)`, hit.length === mustFail.length, { missing: mustFail.filter(m => !red.includes(m)) })
}
await caught('vehicles_rental_only dropped', 'DROP POLICY vehicles_rental_only ON public.vehicles;',
  ['anon: sees exactly the rental car of the live rental firm (0 sale rows, 0 private rows)', 'previewer header (anon): sees the inactive RENTAL firm and its car, not the sale firm nor its car (Mustafa case)'])
await caught('dealers_rental_only dropped', 'DROP POLICY dealers_rental_only ON public.dealers;',
  ['anon: sees only the rental dealer (0 non-rental dealers)'])
await caught('vehicles_private_posting_paused dropped', 'DROP POLICY vehicles_private_posting_paused ON public.vehicles;',
  ['private INSERT by a signed-in adult is refused (row-level security)'])
await caught('season_rates helper revoked from authenticated', 'REVOKE EXECUTE ON FUNCTION public.rental_season_rates_valid(jsonb) FROM authenticated;',
  ['positive control: an owner still edits their own private listing (the CHECK helpers must be executable by the writing role)'])
await caught('contact_events_vehicle_id_check dropped', 'ALTER TABLE public.contact_events DROP CONSTRAINT contact_events_vehicle_id_check;',
  ['vehicle_id on a non-cars module is refused (CHECK)'])
await caught('ce_cars_live_only dropped', 'DROP POLICY ce_cars_live_only ON public.contact_events;',
  ['cars tap refused for an INACTIVE rental firm', 'cars tap refused for a NON-RENTAL dealer (active)', 'a cars tap carrying the ADA Preview key is refused (call, page_view)', 'qr_scan is never written by a client (anon, guest, admin)'])
await caught('ce_cars_live_only without NOT is_previewer()', `DROP POLICY ce_cars_live_only ON public.contact_events;
  CREATE POLICY ce_cars_live_only ON public.contact_events AS RESTRICTIVE FOR INSERT TO anon, authenticated
    WITH CHECK (module <> 'cars' OR (action IN ('page_view','call','request_whatsapp') AND private.rental_firm_countable(entity_id, vehicle_id)));`,
  ['a cars tap carrying the ADA Preview key is refused (call, page_view)'])

// The same mutant on the NEW-schema behaviours: write-once trigger removed, set_live approval check removed.
{
  const { d, r } = await ready([...MAIN, ...NEW])
  await seedExec(d)
  await d.exec('DROP TRIGGER rental_firm_ops_guard ON private.rental_firm_ops;')
  const wo = NEWCHECKS.find(c => c.name.startsWith('listing_start_date is write-once'))
  // the earlier checks that build firmId run first on a copy
  const d2 = (await ready([...MAIN, ...NEW])).d
  await seedExec(d2)
  for (const c of NEWCHECKS) { if (c.name.startsWith('listing_start_date is write-once')) break; await c.fn(d2).catch(() => {}) }
  await d2.exec('DROP TRIGGER rental_firm_ops_guard ON private.rental_firm_ops;')
  const out = await wo.fn(d2).catch(e => [false, String(e.message || e)])
  t('write-once trigger removed → the write-once check goes red', r.ok && out[0] === false, out)
}
{
  const src = readFileSync(mig('20261255_rental_firms.sql'), 'utf8')
  const anchor = "    IF v_approval IS DISTINCT FROM 'approved' THEN RAISE EXCEPTION 'NOT_APPROVED' USING ERRCODE = 'P0001'; END IF;\n"
  if (!src.includes(anchor)) throw new Error('mutant anchor not found: NOT_APPROVED')
  const p = join(dir, '20261255_rental_firms.sql')
  writeFileSync(p, src.replace(anchor, ''))
  const files = [...MAIN, NEW[0], p]
  const { d, r } = await ready(files)
  await seedExec(d)
  let out = [false, 'not run']
  if (r.ok) {
    const set = NEWCHECKS.find(c => c.name.startsWith('set_live refuses'))
    for (const c of NEWCHECKS) { if (c === set) break; await c.fn(d).catch(() => {}) }
    out = await set.fn(d).catch(e => [false, String(e.message || e)])
  }
  t('set_live without the approval check → the set_live check goes red', r.ok && out[0] === false, out)
}

{
  const src = readFileSync(mig('20261255_rental_firms.sql'), 'utf8')
  const anchor = "      RAISE EXCEPTION 'NO_CONTACT' USING ERRCODE = 'P0001';\n"
  if (!src.includes(anchor)) throw new Error('mutant anchor not found: NO_CONTACT')
  const p = join(dir, '20261255_rental_firms.sql')
  writeFileSync(p, src.replace(anchor, '      NULL;\n'))
  const files = [...MAIN, NEW[0], p]
  const { d, r } = await ready(files)
  await seedExec(d)
  let out = [false, 'not run']
  if (r.ok) {
    const set = NEWCHECKS.find(c => c.name.startsWith('set_live refuses NO_CONTACT'))
    for (const c of NEWCHECKS) { if (c === set) break; await c.fn(d).catch(() => {}) }
    out = await set.fn(d).catch(e => [false, String(e.message || e)])
  }
  t('set_live without the NO_CONTACT refusal → the NO_CONTACT check goes red', r.ok && out[0] === false, out)
}

console.log(bad ? `\n${bad} FAILED: ${failures.join(' | ')}` : '\nall passed')
process.exit(bad ? 1 : 0)
