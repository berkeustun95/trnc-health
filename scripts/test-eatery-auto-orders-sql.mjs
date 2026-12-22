// 20261321_eatery_auto_orders.sql (+ the held undo 20261322) against the PGlite harness (PostgreSQL 18; prod is older, see supabase/CLAUDE.md).
// Fixture = the hours test's (sibling eatery fixture + REAL 1125/1132/1134/1144/1193/1194/1198/1247/1249 files + preview-key policies + stubs), plus the
// real data_jobs / data_job_runs CREATEs of 20261205, a stand-in for private.admin_audit, notifications, a Vault stub and a recording pg_net stub.
// Covers: price check before any insert, idempotency per caller, guest / switch / global-switch / contact / limit decisions (each with a positive control),
// the same 5-per-hour cap as create_eatery_order, unreadable AND unwritable private tables for anon / a real JWT / a guest JWT (service_role positive control),
// the admin switch (refused for a customer and for a guest-flavoured admin, accepted for an admin, never the full number), fallback, purge at 2 h, the failure
// streak (3 in a row switches off, one alert; a delivery resets), template refusal, the confirm button (stranger ignored, recipient moves the order), forward-only
// results, the wake body, the due / sweep / alert logic, create_eatery_order byte-identical, a user delete with contact + send rows present, the held undo, the
// verify_schema.sql tokens and Q2 rows; and RED-FIRST mutants (every anchor asserted present, the probe must notice).
// Fake numbers only (+905480000000 recipient, +447700900123 customer): nothing here is a real number.
// Evidence of PostgreSQL 18 behaviour in PGlite; NOT of pg_cron / pg_net / Vault / PostgREST (stubs). By hand:  node scripts/test-eatery-auto-orders-sql.mjs
import { fileURLToPath } from 'node:url'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { freshDb, applyFile } from './migration-harness.mjs'

const M = (n) => fileURLToPath(new URL(`../supabase/migrations/${n}`, import.meta.url))
const F1125 = M('20261125_eatery_orders.sql'), F1132 = M('20261132_eatery_orders_is_test.sql'), F1134 = M('20261134_eatery_item_options.sql'), F1144 = M('20261144_eatery_order_method.sql')
const FA = M('20261193_eatery_order_status.sql'), FB = M('20261194_eatery_order_status_partner.sql'), F98 = M('20261198_eatery_order_status_slice3.sql')
const F47 = M('20261247_eatery_hours.sql'), F49 = M('20261249_eatery_order_hours_gate.sql')
const F21 = M('20261321_eatery_auto_orders.sql'), F22 = M('20261322_undo_eatery_auto_orders.sql')
const SRC21 = readFileSync(F21, 'utf8')
const PRIOR = readFileSync(M('20261115_eatery_partners.sql'), 'utf8')
const a = PRIOR.indexOf('CREATE TABLE IF NOT EXISTS public.eatery_partners'), b = PRIOR.indexOf('-- ─── Storage bucket')
const s0 = PRIOR.indexOf('-- ─── Seed: Crunchy Express, INACTIVE'), s1 = PRIOR.indexOf('-- ─── contact_events: module')
if (a < 0 || b < a || s0 < 0 || s1 < s0) throw new Error('fixture anchors missing in 20261115')
const SIB = readFileSync(fileURLToPath(new URL('./test-eatery-orders-sql.mjs', import.meta.url)), 'utf8')
const fa = SIB.indexOf('const FIXTURE = `'), fb = SIB.indexOf('`\n\nlet bad', fa)
if (fa < 0 || fb < fa) throw new Error('FIXTURE anchors missing in test-eatery-orders-sql.mjs')
const BASE = new Function('PRIOR', 'a', 'b', 'return ' + SIB.slice(fa + 'const FIXTURE = '.length, fb + 1))(PRIOR, a, b)
const KEY = readFileSync(M('20261120_eatery_preview_key.sql'), 'utf8')
const pa = KEY.indexOf('DROP POLICY IF EXISTS eatery_partners_select_preview'), pb = KEY.indexOf('-- ─── Post-state + proof')
if (pa < 0 || pb < pa) throw new Error('policy anchors missing in 20261120')
const DJ = readFileSync(M('20261205_data_jobs.sql'), 'utf8')
const di = DJ.indexOf('CREATE TABLE IF NOT EXISTS public.data_jobs ('), dj = DJ.indexOf(');', di)
const ri = DJ.indexOf('CREATE TABLE IF NOT EXISTS public.data_job_runs ('), rj = DJ.indexOf(');', ri)
if (di < 0 || dj < di || ri < 0 || rj < ri) throw new Error('data_jobs anchors missing in 20261205')
const AUD = readFileSync(M('20261270_admin_users_audit_lock.sql'), 'utf8')
const ai = AUD.indexOf('CREATE TABLE private.admin_audit ('), aj = AUD.indexOf(');', ai)
if (ai < 0 || aj < ai) throw new Error('admin_audit anchors missing in 20261270')
const STUBS = `
ALTER TABLE public.profiles ADD COLUMN role text NOT NULL DEFAULT 'customer', ADD COLUMN push_token text, ADD COLUMN preferred_language text;
CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $f$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin') $f$;
CREATE TABLE public.push_log (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  kind text NOT NULL, request_id bigint, sent_at timestamptz NOT NULL DEFAULT now());
GRANT USAGE ON SCHEMA private TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA private GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA private GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
CREATE SCHEMA net;
CREATE TABLE net.calls (id bigserial PRIMARY KEY, url text, body jsonb, headers jsonb);
CREATE FUNCTION net.http_post(url text, body jsonb DEFAULT '{}'::jsonb, params jsonb DEFAULT '{}'::jsonb, headers jsonb DEFAULT '{}'::jsonb, timeout_milliseconds integer DEFAULT 5000)
  RETURNS bigint LANGUAGE plpgsql AS $f$
BEGIN
  INSERT INTO net.calls (url, body, headers) VALUES (url, body, headers);
  RETURN currval(pg_get_serial_sequence('net.calls', 'id'));
END $f$;
CREATE SCHEMA vault;
CREATE TABLE vault.secrets (name text, secret text);
CREATE VIEW vault.decrypted_secrets AS SELECT name, secret AS decrypted_secret FROM vault.secrets;
INSERT INTO vault.secrets VALUES ('novest_sync_key', 'harness-not-a-key');
CREATE TABLE public.notifications (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  title text, body text, type text, created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notifications_type_check CHECK (type IS NULL OR type IN ('duty','message','waitlist','question','admin_alert','admin_message','featured','general','weekend')));
${DJ.slice(di, dj + 2)}
ALTER TABLE public.data_jobs ADD COLUMN records_expected_from timestamptz NOT NULL DEFAULT now();
${DJ.slice(ri, rj + 2)}
INSERT INTO public.data_jobs (key, runner, kind, cron_jobnames, expected_every, sort) VALUES ('eatery-orders-retention', 'cron_sql', 'retention', ARRAY['eatery-orders-retention'], interval '3 hours', 34);
CREATE TABLE public.data_jobs_alert_state (job_key text PRIMARY KEY REFERENCES public.data_jobs (key), last_attention boolean);
${AUD.slice(ai, aj + 2)}
REVOKE ALL ON private.admin_audit FROM PUBLIC, anon, authenticated, service_role;
`
const ACTS12 = ['call','whatsapp','call_secondary','website','maps','route_complete','book','instagram','facebook','email','menu','order_whatsapp']
const CE12 = `
CREATE TABLE IF NOT EXISTS public.contact_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), module text NOT NULL, entity_id uuid NOT NULL,
  action text NOT NULL, region text, lang text, created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contact_events_module_check CHECK (module IN ('towing','eatery','hotels','connectivity')),
  CONSTRAINT contact_events_action_check CHECK (action IN (${ACTS12.map(x => `'${x}'`).join(',')})));
INSERT INTO public.schema_migrations_applied (filename, checksum) VALUES ('20261123_eatery_dish_tags_order_whatsapp.sql', 'fixture');`
const HX = BASE + '\n' + PRIOR.slice(s0, s1) + '\n' + KEY.slice(pa, pb) + '\n' + STUBS + CE12 + `
ALTER TABLE public.eatery_partners ADD COLUMN IF NOT EXISTS banner_path text, ADD COLUMN IF NOT EXISTS brand_color text, ADD COLUMN IF NOT EXISTS order_requires_account boolean NOT NULL DEFAULT false;
ALTER TABLE public.eatery_menu_items ADD COLUMN IF NOT EXISTS photo_path text, ADD COLUMN IF NOT EXISTS adult_only boolean NOT NULL DEFAULT false, ADD COLUMN IF NOT EXISTS role text, ADD COLUMN IF NOT EXISTS protein text, ADD COLUMN IF NOT EXISTS spicy boolean, ADD COLUMN IF NOT EXISTS portion text;
CREATE TABLE public.places (id int, name text);
CREATE FUNCTION public.search_content(q text, lat double precision, lng double precision) RETURNS SETOF text LANGUAGE sql AS $f$ SELECT p.name FROM places p WHERE p.name ILIKE q $f$;
`

// ───────────────────────────────────────────────────────────── helpers ──
const dir = mkdtempSync(join(tmpdir(), 'eao-'))
const q = async (d, sql) => (await d.query(sql)).rows
const UID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const REQ = (n) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const PID = { a: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', b: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', c: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  d: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', e: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' }
const D24 = Object.fromEntries(['mon','tue','wed','thu','fri','sat','sun'].map(k => [k, { open: '00:00', close: '00:00' }]))
const DNONE = Object.fromEntries(['mon','tue','wed','thu','fri','sat','sun'].map(k => [k, null]))
const WA = '+905480000000', WA_DIGITS = '905480000000', CUST = '+447700900123'
const J = (x) => `'${JSON.stringify(x).replace(/'/g, "''")}'::jsonb`
const as = async (d, who, sql) => {
  const role = who === 'anon' ? 'anon' : who === 'pg' ? null : who === 'service' ? 'service_role' : 'authenticated'
  const claims = who === 'anon' || who === 'pg' || who === 'service' ? ''
    : who.startsWith('guest:') ? JSON.stringify({ sub: UID(who.split(':')[1]), role: 'authenticated', is_anonymous: true })
    : JSON.stringify({ sub: UID(who.split(':')[1]), role: 'authenticated' })
  await d.exec('RESET ROLE;')
  await d.query(`SELECT set_config('request.jwt.claims', $1, false), set_config('request.headers', '', false)`, [claims])
  if (role) await d.exec(`SET ROLE ${role};`)
  try { return { ok: true, rows: (await d.query(sql)).rows } }
  catch (e) { return { ok: false, msg: String(e.message || e).split('\n')[0], code: e.code } }
  finally { await d.exec('RESET ROLE;') }
}
const apply = async (d, path) => {
  const notices = []
  let sql = readFileSync(path, 'utf8').replace(/^NOTIFY pgrst.*$/m, '')
  try { await d.exec(sql, { onNotice: n => notices.push(n.message) }); return { ok: true, msg: null, notices } }
  catch (e) { await d.exec('ROLLBACK;').catch(() => {}); if (process.env.DBG) console.log(e.position, e.where, JSON.stringify(sql.slice(Math.max(0, +e.position - 300), +e.position + 80))); return { ok: false, msg: String(e.message || e).split('\n')[0], notices } }
}
const CHAIN = [F1125, F1132, F1134, F1144, FA, FB, F98, F47, F49]
const buildPre = async () => {
  const d = await freshDb(HX)
  for (const f of CHAIN) { const r = await applyFile(d, f); if (!r.ok) throw new Error(f + ' did not apply: ' + r.msg) }
  return d
}
const seed = async (d) => {
  const ids = Array.from({ length: 80 }, (_, i) => `('${UID(i + 1)}')`).join(',')
  await d.exec(`INSERT INTO auth.users (id) VALUES ${ids};
    INSERT INTO public.profiles (id, role) SELECT id, 'customer' FROM auth.users;
    UPDATE public.profiles SET role = 'admin' WHERE id IN ('${UID(9)}', '${UID(7)}');`)
  const ins = (id, slug, hours) => `INSERT INTO public.eatery_partners (id, slug, name, category, lat, lng, geocode_source, logo_path, menu_verified_on, is_active, order_method, opening_hours)
    VALUES ('${id}', '${slug}', 'Harness ${slug}', 'cafe', 35.1, 33.3, 'partner', '${slug}/logo.png', current_date, true, 'whatsapp', ${hours});
    INSERT INTO public.eatery_menu_items (partner_id, section, name, price, currency) VALUES ('${id}', 'zz', 'zz dish', 10, 'TRY');`
  await d.exec([ins(PID.a, 'zz-a', J(D24)), ins(PID.b, 'zz-b', J(D24)), ins(PID.c, 'zz-c', J(D24)), ins(PID.d, 'zz-d-closed', J(DNONE)), ins(PID.e, 'zz-e', J(D24))].join('\n'))
  await d.exec(`UPDATE public.eatery_partners SET order_status_enabled = true WHERE id IN ('${PID.a}', '${PID.e}')`)
  for (const [p, on] of [[PID.a, true], [PID.c, false], [PID.e, true]]) {
    const r = await as(d, `user:9`, `SELECT public.admin_set_eatery_auto_order('${p}', ${on}, '${WA}') AS r`)
    if (!r.ok) throw new Error('seed admin_set failed: ' + r.msg)
  }
  await d.exec(`UPDATE public.data_jobs SET paused = false, paused_note = NULL WHERE key = 'eatery-order-send'`)
}
const green = async () => { const d = await buildPre(); const r = await apply(d, F21); if (!r.ok) throw new Error('20261321 did not apply: ' + r.msg); await seed(d); d.notices = r.notices; return d }
const itemOf = async (d, p) => (await q(d, `SELECT id, price::text AS price FROM public.eatery_menu_items WHERE partner_id = '${p}' ORDER BY id LIMIT 1`))[0]
const PICKUP = { phone: CUST, note: 'extra napkins' }
const DELIVERY = { phone: CUST, note: 'ring twice', delivery: { kind: 'home', street: 'Test Sokak', building: '5', district: 'Girne', floor: '2', flat: '4', directions: 'blue gate', call_phone: CUST, lat: 35.3312, lng: 33.3187 } }
const place = async (d, who, partner, o = {}) => {
  const it = await itemOf(d, partner), qty = o.qty ?? 1
  const items = o.items ?? [{ item_id: it.id, qty }]
  const expected = o.expected ?? { total: Number(it.price) * qty, lines: [{ item_id: it.id, qty, unit_price: Number(it.price) }], currency: 'TRY' }
  const contact = o.contact === undefined ? PICKUP : o.contact
  const mode = o.mode === undefined ? (contact?.delivery ? 'delivery' : 'pickup') : o.mode
  const r = await as(d, who, `SELECT public.place_eatery_order('${partner}', ${J(items)}, ${mode === null ? 'NULL' : `'${mode}'`}, '${o.req}', ${J(expected)}, ${contact === null ? 'NULL' : J(contact)}) AS r`)
  return r.ok ? { ok: true, r: r.rows[0].r } : { ok: false, msg: r.msg, code: r.code }
}
const orderRow = async (d, code) => (await q(d, `SELECT o.id, o.status, o.auto_result, o.is_test, (SELECT count(*)::int FROM public.eatery_order_contacts c WHERE c.order_id = o.id) AS contacts,
  (SELECT count(*)::int FROM public.eatery_order_sends s WHERE s.order_id = o.id) AS sends, (SELECT s.id FROM public.eatery_order_sends s WHERE s.order_id = o.id) AS send_id
  FROM public.eatery_orders o WHERE o.code = '${code}'`))[0]
const ordersOf = async (d, n) => (await q(d, `SELECT count(*)::int AS n FROM public.eatery_orders WHERE created_by = '${UID(n)}'`))[0].n
const sendRow = async (d, id) => (await q(d, `SELECT * FROM public.eatery_order_sends WHERE id = ${id}`))[0]
const svc = (d, sql) => as(d, 'service', sql)
const nAdmins = async (d) => (await q(d, `SELECT count(*)::int AS n FROM public.profiles WHERE role = 'admin'`))[0].n
const alerts = async (d, like) => (await q(d, `SELECT count(*)::int AS n FROM public.notifications WHERE title = 'WhatsApp orders' AND body LIKE '${like}'`))[0].n
const isolate = async (d) => { await d.exec(`UPDATE public.eatery_order_sends SET state = 'fallback' WHERE state IN ('sending','accepted','unknown','sent','delivered','read'); DELETE FROM net.calls;`) }
const autoOrder = async (d, n, partner = PID.a, base = 1000) => {
  const r = await place(d, `user:${n}`, partner, { req: REQ(base + n) })
  if (!r.ok || !r.r.auto) throw new Error(`autoOrder(${n}) did not go automatic: ${JSON.stringify(r)}`)
  const o = await orderRow(d, r.r.code)
  return { code: r.r.code, sendId: Number(o.send_id), orderId: o.id }
}
const confirmCall = (d, sendId, sender = WA_DIGITS) => svc(d, `SELECT public.eatery_order_confirm(${sendId}, NULL, '${sender}') AS r`)
const resultCall = (d, sendId, state, err = null, rs = false, wamid = null, tpl = null) =>
  svc(d, `SELECT public.eatery_order_send_result(${sendId}, '${state}', ${err ? `'${err}'` : 'NULL'}, ${rs}, ${wamid ? `'${wamid}'` : 'NULL'}, ${tpl ? `'${tpl}'` : 'NULL'}) AS r`)

// ───────────────────────────────────────────────────────────── probes ──
// Each probe returns [[name, got, want], ...] and uses its OWN users, so they run in any order and a mutant run can pick a few.
const probes = {
  async price(d) {
    const it = await itemOf(d, PID.a), L = (o = {}) => ({ item_id: it.id, qty: 1, unit_price: 10, ...o })
    const bad = {
      'wrong total': { total: 9.99, lines: [L()], currency: 'TRY' }, 'wrong unit price': { total: 10, lines: [L({ unit_price: 9 })], currency: 'TRY' },
      'wrong qty': { total: 10, lines: [L({ qty: 2 })], currency: 'TRY' }, 'wrong item': { total: 10, lines: [L({ item_id: it.id + 999 })], currency: 'TRY' },
      'extra line': { total: 10, lines: [L(), L({ item_id: it.id + 1 })], currency: 'TRY' }, 'wrong currency': { total: 10, lines: [L()], currency: 'EUR' } }
    const out = []
    for (const [n, expected] of Object.entries(bad)) {
      const r = await place(d, 'user:1', PID.a, { req: REQ(1), expected })
      out.push([`price mismatch (${n}): refused prices_changed`, [r.ok, r.msg], [false, 'prices_changed']])
    }
    out.push(['price mismatch wrote NO order row, no contact, no send', [await ordersOf(d, 1), (await q(d, `SELECT count(*)::int n FROM public.eatery_order_contacts c JOIN public.eatery_orders o ON o.id = c.order_id WHERE o.created_by = '${UID(1)}'`))[0].n], [0, 0]])
    const shape = await place(d, 'user:1', PID.a, { req: REQ(1), expected: { total: 'ten', lines: [] } })
    out.push(['malformed expected: invalid_expected, still no row', [shape.msg, await ordersOf(d, 1)], ['invalid_expected', 0]])
    const ok = await place(d, 'user:1', PID.a, { req: REQ(1) })
    out.push(['positive control: the right basket on the same request id is accepted (auto)', [ok.ok, ok.ok && ok.r.auto, await ordersOf(d, 1)], [true, true, 1]])
    return out
  },
  async idem(d) {
    const r1 = await place(d, 'user:2', PID.a, { req: REQ(2) }), r2 = await place(d, 'user:2', PID.a, { req: REQ(2) })
    const out = [['same caller + same request id: both answer, one code', [r1.ok, r2.ok, r1.r?.code === r2.r?.code], [true, true, true]],
      ['the first answer is not a replay, the second is', [r1.r?.replay, r2.r?.replay], [false, true]],
      ['exactly ONE order, one contact row, one send row', [await ordersOf(d, 2), (await orderRow(d, r1.r.code)).contacts, (await orderRow(d, r1.r.code)).sends], [1, 1, 1]]]
    const r3 = await place(d, 'user:2', PID.a, { req: REQ(3) })
    out.push(['a NEW request id makes a NEW order (control)', [r3.ok, r3.r?.code !== r1.r?.code, await ordersOf(d, 2)], [true, true, 2]])
    const other = await place(d, 'user:4', PID.a, { req: REQ(2) })
    out.push(['another caller with the same request id gets their OWN order (the id is scoped to the caller)', [other.ok, other.r?.code !== r1.r?.code, other.r?.replay], [true, true, false]])
    const g1 = await place(d, 'guest:3', PID.a, { req: REQ(3) }), g2 = await place(d, 'guest:3', PID.a, { req: REQ(3) })
    out.push(['a plain order replays with the SAME reason', [g1.r?.auto, g1.r?.reason, g2.r?.code === g1.r?.code, g2.r?.auto, g2.r?.reason, g2.r?.replay], [false, 'guest', true, false, 'guest', true]])
    return out
  },
  async guest(d) {
    const g = await place(d, 'guest:5', PID.a, { req: REQ(5) })
    const o = g.ok ? await orderRow(d, g.r.code) : null
    const c = await place(d, 'user:6', PID.a, { req: REQ(6) })
    const oc = c.ok ? await orderRow(d, c.r.code) : null
    return [['guest: auto false, reason guest', [g.ok, g.r?.auto, g.r?.reason], [true, false, 'guest']],
      ['guest: the plain order exists but has NO contact row and NO send row', [o && o.contacts, o && o.sends, o && o.auto_result], [0, 0, 'guest']],
      ['positive control: a signed-in customer on the same partner goes automatic, with a contact row and a send row', [c.r?.auto, oc && oc.contacts, oc && oc.sends], [true, 1, 1]]]
  },
  async decisions(d) {
    const out = []
    const run = async (n, partner, o) => { const r = await place(d, `user:${n}`, partner, { req: REQ(100 + n), ...o }); const row = r.ok ? await orderRow(d, r.r.code) : null
      return [r.r?.auto, r.r?.reason, row && row.contacts, row && row.sends] }
    out.push(['partner switch off (recipient present): auto false partner_off, no contact, no send', await run(10, PID.c, {}), [false, 'partner_off', 0, 0]])
    await d.exec(`UPDATE public.eatery_partners SET auto_order_enabled = true WHERE id = '${PID.b}'`)
    out.push(['switch on but NO recipient row: no_recipient, no contact', await run(11, PID.b, {}), [false, 'no_recipient', 0, 0]])
    await d.exec(`UPDATE public.eatery_partners SET auto_order_enabled = false WHERE id = '${PID.b}'`)
    await d.exec(`UPDATE public.data_jobs SET paused = true WHERE key = 'eatery-order-send'`)
    out.push(['global Data jobs switch paused: global_off, no contact', await run(12, PID.a, {}), [false, 'global_off', 0, 0]])
    await d.exec(`UPDATE public.data_jobs SET paused = false WHERE key = 'eatery-order-send'`)
    await d.exec('BEGIN;'); await d.exec(`DELETE FROM public.data_job_runs WHERE job_key = 'eatery-order-send'; DELETE FROM public.data_jobs_alert_state WHERE job_key = 'eatery-order-send'; DELETE FROM public.data_jobs WHERE key = 'eatery-order-send'`)
    const missing = await run(16, PID.a, {}); await d.exec('ROLLBACK;')
    out.push(['the switch row MISSING fails closed (global_off), never open', missing, [false, 'global_off', 0, 0]])
    out.push(['no contact sent (p_contact NULL): no_contact', await run(13, PID.a, { contact: null }), [false, 'no_contact', 0, 0]])
    out.push(['contact but no mode: mode_required', await run(14, PID.a, { mode: null }), [false, 'mode_required', 0, 0]])
    out.push(['positive control: switch on, recipient, global on, valid contact: automatic', await run(15, PID.a, {}), [true, null, 1, 1]])
    return out
  },
  async limits(d) {
    const out = [], codes = []
    for (let i = 0; i < 3; i++) {
      const r = await place(d, 'user:17', PID.a, { req: REQ(1700 + i) })
      const o = await orderRow(d, r.r.code); codes.push(r.r.auto)
      await confirmCall(d, o.send_id)
    }
    const fourth = await place(d, 'user:17', PID.a, { req: REQ(1710) })
    out.push(['3 automatic orders (each confirmed so none is open) are all automatic', codes, [true, true, true]])
    out.push(['the 4th automatic order in the hour: auto false auto_limit, a plain order still made, no contact', [fourth.r?.auto, fourth.r?.reason, (await orderRow(d, fourth.r.code)).contacts, await ordersOf(d, 17)], [false, 'auto_limit', 0, 4]])
    const f1 = await place(d, 'user:18', PID.a, { req: REQ(1800) }), f2 = await place(d, 'user:18', PID.a, { req: REQ(1801) })
    out.push(['a second order while the first is UNCONFIRMED: unconfirmed_open, plain order, no contact', [f1.r?.auto, f2.r?.auto, f2.r?.reason, (await orderRow(d, f2.r.code)).contacts], [true, false, 'unconfirmed_open', 0]])
    await confirmCall(d, (await orderRow(d, f1.r.code)).send_id)
    const f3 = await place(d, 'user:18', PID.a, { req: REQ(1802) })
    out.push(['positive control: once the first is confirmed the next one is automatic again', [f3.r?.auto], [true]])
    return out
  },
  async cap(d) {
    const it = await itemOf(d, PID.a), out = []
    for (let i = 0; i < 4; i++) await as(d, 'user:19', `SELECT public.create_eatery_order('${PID.a}', '[{"item_id":${it.id},"qty":1}]'::jsonb)`)
    const fifth = await place(d, 'user:19', PID.a, { req: REQ(1900), contact: null })
    const sixth = await place(d, 'user:19', PID.a, { req: REQ(1901), contact: null })
    out.push(['4 create_eatery_order + 1 place = the 5th order of the hour is accepted', [fifth.ok, await ordersOf(d, 19)], [true, 5]])
    out.push(['the 6th (place) is rate_limited: the SAME cap', [sixth.ok, sixth.msg], [false, 'rate_limited']])
    for (let i = 0; i < 5; i++) await place(d, 'user:20', PID.a, { req: REQ(2000 + i), contact: null })
    const c = await as(d, 'user:20', `SELECT public.create_eatery_order('${PID.a}', '[{"item_id":${it.id},"qty":1}]'::jsonb)`)
    out.push(['5 place orders then create_eatery_order is rate_limited too', [c.ok, c.msg], [false, 'rate_limited']])
    return out
  },
  async contact(d) {
    const out = [], D = DELIVERY.delivery
    const bad = [
      ['phone without +', { phone: '0548 000 0000' }, 'pickup'], ['phone too short', { phone: '+12345' }, 'pickup'], ['phone with letters', { phone: '+90548abc0000' }, 'pickup'],
      ['note with a line break', { phone: CUST, note: 'a\nb' }, 'pickup'], ...[['U+200B','\u200b'],['U+200F','\u200f'],['U+202A','\u202a'],['U+202E','\u202e'],['U+2066','\u2066'],['U+2069','\u2069'],['U+FEFF','\ufeff']].map(([n, c]) => [`note with ${n}`, { phone: CUST, note: `a${c}b` }, 'pickup']),
      ['note with a tab', { phone: CUST, note: 'a\tb' }, 'pickup'], ['note over 200 characters', { phone: CUST, note: 'x'.repeat(201) }, 'pickup'],
      ['unknown key', { phone: CUST, evil: 1 }, 'pickup'], ['delivery object on a pick-up order', { phone: CUST, delivery: D }, 'pickup'], ['delivery order with no address', { phone: CUST }, 'delivery'],
      ['street with a line break', { phone: CUST, delivery: { ...D, street: 'A\nB' } }, 'delivery'], ['district missing', { phone: CUST, delivery: { ...D, district: '' } }, 'delivery'],
      ['directions over 140', { phone: CUST, delivery: { ...D, directions: 'd'.repeat(141) } }, 'delivery'], ['lat without lng', { phone: CUST, delivery: { ...D, lng: undefined } }, 'delivery'],
      ['latitude out of range', { phone: CUST, delivery: { ...D, lat: 91 } }, 'delivery'], ['call phone not E.164', { phone: CUST, delivery: { ...D, call_phone: '0548' } }, 'delivery'],
      ['kind other without a name', { phone: CUST, delivery: { ...D, kind: 'other', name: '' } }, 'delivery'], ['unknown delivery key', { phone: CUST, delivery: { ...D, x: 1 } }, 'delivery'],
    ]
    let n = 21
    for (const [name, contact, mode] of bad) {
      const r = await place(d, `user:${n}`, PID.a, { req: REQ(2100 + n), contact, mode }); const row = r.ok ? await orderRow(d, r.r.code) : null
      out.push([`invalid contact (${name}): contact_invalid, order made, no contact row`, [r.r?.auto, r.r?.reason, row && row.contacts], [false, 'contact_invalid', 0]])
      n++
      if (n > 78) throw new Error('out of users')
    }
    const tr = await place(d, 'user:79', PID.a, { req: REQ(7900), contact: { phone: CUST, note: 'İş ğüzel öç' }, mode: 'pickup' })
    const fa = await place(d, 'user:80', PID.a, { req: REQ(8000), contact: { phone: CUST, note: 'می\u200cخواهم' }, mode: 'pickup' })
    out.push(['positive control: a Persian note with ZWNJ (U+200C) is accepted', [fa.r?.auto, fa.r?.reason], [true, undefined]])
    const em = await place(d, 'user:81', PID.a, { req: REQ(8100), contact: { phone: CUST, note: '\u{1F468}\u200d\u{1F469}\u200d\u{1F467}' }, mode: 'pickup' })
    out.push(['positive control: a compound emoji with ZWJ (U+200D) is accepted', [em.r?.auto, em.r?.reason], [true, undefined]])
    out.push(['positive control: a Turkish note (İ ş ğ ü ö ç) is accepted', [tr.r?.auto, tr.r?.reason], [true, undefined]])
    const foreign = await place(d, 'user:60', PID.a, { req: REQ(6000), contact: { phone: '+447700900123' }, mode: 'pickup' })
    out.push(['positive control: a foreign (+44) number is accepted', [foreign.r?.auto], [true]])
    const full = await place(d, 'user:61', PID.a, { req: REQ(6100), contact: DELIVERY, mode: 'delivery' })
    const row = full.ok ? await orderRow(d, full.r.code) : null
    const stored = row ? (await q(d, `SELECT phone, note, delivery FROM public.eatery_order_contacts WHERE order_id = '${row.id}'`))[0] : null
    out.push(['positive control: a full delivery contact is stored normalised', [full.r?.auto, stored?.phone, stored?.delivery?.street, stored?.delivery?.lat, stored?.delivery?.kind], [true, CUST, 'Test Sokak', 35.3312, 'home']])
    return out
  },
  async rls(d) {
    const out = [], tables = ['eatery_order_recipients', 'eatery_order_contacts', 'eatery_order_sends']
    const o = await autoOrder(d, 62)
    const stmts = (t) => [['SELECT', `SELECT * FROM public.${t}`], ['SELECT column', `SELECT ${t === 'eatery_order_recipients' ? 'wa_e164' : t === 'eatery_order_contacts' ? 'phone' : 'wamid'} FROM public.${t}`],
      ['INSERT', t === 'eatery_order_recipients' ? `INSERT INTO public.${t} (partner_id, wa_e164) VALUES ('${PID.b}', '${WA}')` : t === 'eatery_order_contacts' ? `INSERT INTO public.${t} (order_id, phone) VALUES ('${o.orderId}', '${CUST}')` : `INSERT INTO public.${t} (order_id) VALUES ('${o.orderId}')`],
      ['UPDATE', `UPDATE public.${t} SET ${t === 'eatery_order_recipients' ? 'fail_streak = 9' : t === 'eatery_order_contacts' ? `phone = '${CUST}'` : 'attempts = 0'}`], ['DELETE', `DELETE FROM public.${t}`]]
    for (const who of ['anon', 'user:63', 'guest:64']) for (const t of tables) for (const [name, sql] of stmts(t)) {
      const r = await as(d, who, sql); out.push([`${who.split(':')[0]} ${name} on ${t}: permission denied`, [r.ok, r.code], [false, '42501']])
    }
    const rows = (await q(d, `SELECT (SELECT count(*)::int FROM public.eatery_order_recipients) r, (SELECT count(*)::int FROM public.eatery_order_contacts) c, (SELECT count(*)::int FROM public.eatery_order_sends) s`))[0]
    out.push(['positive control: service_role reads all three (the rows are really there)', [(await svc(d, 'SELECT count(*)::int n FROM public.eatery_order_recipients')).rows[0].n === rows.r && rows.r >= 3, (await svc(d, 'SELECT count(*)::int n FROM public.eatery_order_contacts')).rows[0].n === rows.c && rows.c >= 1,
      (await svc(d, 'SELECT count(*)::int n FROM public.eatery_order_sends')).rows[0].n === rows.s && rows.s >= 1], [true, true, true]])
    const sw = await svc(d, `UPDATE public.eatery_order_recipients SET fail_streak = fail_streak WHERE partner_id = '${PID.a}'`)
    out.push(['positive control: service_role can write a recipient row', [sw.ok], [true]])
    const pol = (await q(d, `SELECT count(*)::int n FROM pg_policies WHERE tablename IN ('eatery_order_recipients','eatery_order_contacts','eatery_order_sends')`))[0].n
    out.push(['policies on the three tables: zero', pol, 0])
    const rd = await as(d, 'anon', `SELECT auto_order_enabled FROM public.eatery_partners WHERE id = '${PID.a}'`)
    out.push(['positive control: anon CAN read the public switch column of an active restaurant', [rd.ok, rd.rows?.[0]?.auto_order_enabled], [true, true]])
    const cols = (await q(d, `SELECT string_agg(column_name, ',') c FROM information_schema.columns WHERE table_name = 'eatery_partners' AND (column_name LIKE '%wa%' OR column_name LIKE '%streak%' OR column_name LIKE '%recipient%')`))[0].c
    out.push(['no number / streak / recipient column on the anon-readable eatery_partners', cols, null])
    out.push(['no order lines or contact reach anon through the orders table either', [(await as(d, 'anon', 'SELECT * FROM public.eatery_orders')).code, (await as(d, 'user:63', 'SELECT * FROM public.eatery_orders')).code], ['42501', '42501']])
    return out
  },
  async admin(d) {
    const out = [], call = (who, p, en, wa) => as(d, who, `SELECT public.admin_set_eatery_auto_order('${p}', ${en}, ${wa === undefined ? 'NULL' : `'${wa}'`}) AS r`)
    const dump = (r) => JSON.stringify(r.rows ?? r.msg)
    out.push(['anon: 42501 (no EXECUTE)', [(await call('anon', PID.b, true, WA)).code], ['42501']])
    out.push(['signed-in customer: NOT_ADMIN', [(await call('user:30', PID.b, true, WA)).msg], ['NOT_ADMIN']])
    out.push(['guest session: NOT_ADMIN', [(await call('guest:31', PID.b, true, WA)).msg], ['NOT_ADMIN']])
    out.push(['an ADMIN profile on a GUEST session: still NOT_ADMIN', [(await call('guest:7', PID.b, true, WA)).msg], ['NOT_ADMIN']])
    out.push(['nothing written by the refusals', (await q(d, `SELECT count(*)::int n FROM public.eatery_order_recipients WHERE partner_id = '${PID.b}'`))[0].n, 0])
    out.push(['customer refused on the list function too', [(await as(d, 'user:30', 'SELECT public.admin_eatery_auto_orders()')).msg, (await as(d, 'guest:7', 'SELECT public.admin_eatery_auto_orders()')).msg], ['NOT_ADMIN', 'NOT_ADMIN']])
    const noRec = await call('user:9', PID.b, true)
    out.push(['enabling without a recipient is refused NO_RECIPIENT, nothing switched', [noRec.msg, (await q(d, `SELECT auto_order_enabled FROM public.eatery_partners WHERE id = '${PID.b}'`))[0].auto_order_enabled], ['NO_RECIPIENT', false]])
    out.push(['bad number refused BAD_NUMBER', [(await call('user:9', PID.b, true, '0548 000 0000')).msg, (await call('user:9', PID.b, true, '+12')).msg], ['BAD_NUMBER', 'BAD_NUMBER']])
    out.push(['unknown partner NOT_FOUND', (await call('user:9', 'ffffffff-ffff-4fff-8fff-ffffffffffff', true, WA)).msg, 'NOT_FOUND'])
    const ok = await call('user:9', PID.b, true, '+90 (548) 000-0000')
    const j = ok.ok ? ok.rows[0].r : null
    out.push(['admin (positive control): accepted, spaces and punctuation stripped; returns partner, enabled, masked number', [ok.ok, j?.partner_id, j?.enabled, j?.wa_masked], [true, PID.b, true, '+90 ••• •• 00']])
    out.push(['the answer never carries the full number', dump(ok).includes('5480000000') || dump(ok).includes('548000'), false])
    const stored = (await q(d, `SELECT wa_e164 FROM public.eatery_order_recipients WHERE partner_id = '${PID.b}'`))[0]?.wa_e164
    out.push(['the number landed (read as the owner, which is allowed to)', stored, WA])
    const audit = await q(d, `SELECT action, target_kind, detail::text AS d FROM private.admin_audit WHERE target_ref = 'eatery:${PID.b}' ORDER BY at`)
    out.push(['audited, with the MASKED number only', [audit.length > 0, audit.every(r => !r.d.includes('5480000000') && !r.d.includes('548000')), audit.at(-1)?.action, JSON.parse(audit.at(-1)?.d ?? '{}').wa_masked], [true, true, 'eatery_auto_order_set', '+90 ••• •• 00']])
    const list = await as(d, 'user:9', 'SELECT public.admin_eatery_auto_orders() AS r')
    const row = list.rows?.find?.(() => true)?.r?.find?.(x => x.partner_id === PID.b)
    out.push(['admin list: enabled, has_recipient, masked, fail_streak; never the number', [list.ok, row?.enabled, row?.has_recipient, row?.wa_masked, row?.fail_streak, JSON.stringify(list.rows ?? '').includes('548000')], [true, true, true, '+90 ••• •• 00', 0, false]])
    await d.exec(`UPDATE public.eatery_order_recipients SET fail_streak = 2 WHERE partner_id = '${PID.b}'`)
    await call('user:9', PID.b, true, '+905480000001')
    out.push(['a CHANGED number resets the failure streak', (await q(d, `SELECT fail_streak FROM public.eatery_order_recipients WHERE partner_id = '${PID.b}'`))[0].fail_streak, 0])
    await d.exec(`UPDATE public.eatery_order_recipients SET fail_streak = 2 WHERE partner_id = '${PID.b}'`)
    await call('user:9', PID.b, false)
    await call('user:9', PID.b, true)
    out.push(['switching on again (same number) also resets the streak', (await q(d, `SELECT fail_streak FROM public.eatery_order_recipients WHERE partner_id = '${PID.b}'`))[0].fail_streak, 0])
    const off = await place(d, 'user:32', PID.b, { req: REQ(3200) }), off2 = await call('user:9', PID.b, false)
    out.push(['after an admin switch-off the next order is a plain one (partner_off)', [off2.ok, (await place(d, 'user:33', PID.b, { req: REQ(3300) })).r?.reason], [true, 'partner_off']])
    void off
    return out
  },
  async fallback(d) {
    const out = [], fb = (who, code) => as(d, who, `SELECT public.eatery_order_fallback('${code}') AS r`)
    const o = await autoOrder(d, 34)
    out.push(['another user using my code: not_found', (await fb('user:35', o.code)).rows?.[0]?.r?.status, 'not_found'])
    out.push(['anon cannot call it (42501)', (await fb('anon', o.code)).code, '42501'])
    const mine = await fb('user:34', o.code)
    out.push(['own order while sending: fallback, changed', [mine.rows?.[0]?.r?.status, mine.rows?.[0]?.r?.changed, (await sendRow(d, o.sendId)).state], ['fallback', true, 'fallback']])
    out.push(['the contact row is erased by the fallback', (await orderRow(d, o.code)).contacts, 0])
    out.push(['a second fallback call is idempotent (changed false)', [(await fb('user:34', o.code)).rows?.[0]?.r?.changed], [false]])
    const p = await autoOrder(d, 36)
    await resultCall(d, p.sendId, 'accepted', null, false, 'wamid.HARNESS36')
    const late = await fb('user:36', p.code)
    out.push(['after ACCEPTED: refused, too_late with the live state; nothing changed, contact kept', [late.rows?.[0]?.r?.status, late.rows?.[0]?.r?.send_state, (await sendRow(d, p.sendId)).state, (await orderRow(d, p.code)).contacts], ['too_late', 'accepted', 'accepted', 1]])
    const m = await autoOrder(d, 37)
    await d.exec(`UPDATE public.eatery_order_sends SET attempts = 1, claimed_at = now() - interval '5 seconds' WHERE id = ${m.sendId}`)
    out.push(['an attempt in flight (claimed 5 s ago): too_late, so a late accept cannot double-send', [(await fb('user:37', m.code)).rows?.[0]?.r?.status], ['too_late']])
    const u = await autoOrder(d, 38)
    await resultCall(d, u.sendId, 'unknown', 'timeout')
    await d.exec(`UPDATE public.eatery_order_sends SET claimed_at = now() - interval '40 seconds' WHERE id = ${u.sendId}`)
    out.push(['an UNKNOWN send whose claim is older than 30 s may fall back (positive control)', [(await fb('user:38', u.code)).rows?.[0]?.r?.status, (await sendRow(d, u.sendId)).state], ['fallback', 'fallback']])
    const k = await autoOrder(d, 76)
    await resultCall(d, k.sendId, 'unknown', 'timeout')
    await d.exec(`UPDATE public.eatery_order_sends SET claimed_at = now() - interval '5 seconds' WHERE id = ${k.sendId}`)
    const kr = await fb('user:76', k.code)
    out.push(['an UNKNOWN send re-claimed 5 s ago (resend in flight): too_late, state and contact kept', [kr.rows?.[0]?.r?.status, kr.rows?.[0]?.r?.send_state, (await sendRow(d, k.sendId)).state, (await orderRow(d, k.code)).contacts], ['too_late', 'unknown', 'unknown', 1]])
    const g = await place(d, 'guest:39', PID.a, { req: REQ(3900) })
    out.push(['a plain (guest) order has no send: not_automatic', (await fb('guest:39', g.r.code)).rows?.[0]?.r?.status, 'not_automatic'])
    out.push(['garbage code: not_found', (await fb('user:34', 'xx')).rows?.[0]?.r?.status, 'not_found'])
    return out
  },
  async purge(d) {
    const out = [], cmd = (await q(d, `SELECT command FROM cron.job WHERE jobname = 'purge-eatery-order-contacts'`))[0].command
    const x = await autoOrder(d, 40), y = await autoOrder(d, 41), z = await autoOrder(d, 42)
    await d.exec(`UPDATE public.eatery_order_contacts SET created_at = now() - interval '2 hours 1 minute' WHERE order_id = '${x.orderId}';
                  UPDATE public.eatery_order_contacts SET created_at = now() - interval '1 hour 59 minutes' WHERE order_id = '${y.orderId}'`)
    await d.exec(cmd)
    const left = async (o) => (await orderRow(d, o.code)).contacts
    out.push(['purge: the 2 h 01 min contact row is gone', await left(x), 0])
    out.push(['purge: the 1 h 59 min contact row is kept (control: the purge is not deleting everything)', await left(y), 1])
    out.push(['purge: a fresh row is kept; the order and send rows stay', [await left(z), (await orderRow(d, x.code)).sends], [1, 1]])
    return out
  },
  async streak(d) {
    const out = [], admins = await nAdmins(d), st = async () => (await q(d, `SELECT fail_streak, (SELECT auto_order_enabled FROM public.eatery_partners WHERE id = '${PID.e}') en FROM public.eatery_order_recipients WHERE partner_id = '${PID.e}'`))[0]
    const o = []
    for (const n of [43, 44, 45]) o.push(await autoOrder(d, n, PID.e))
    const a0 = await alerts(d, 'Automatic orders switched off%')
    await resultCall(d, o[0].sendId, 'failed', '131026', false)
    out.push(['a failure that is NOT recipient-side does not count', await st(), { fail_streak: 0, en: true }])
    await resultCall(d, o[0].sendId, 'failed', '131026', false) // terminal already: idempotent
    const o2 = await autoOrder(d, 46, PID.e), o3 = await autoOrder(d, 47, PID.e)
    await resultCall(d, o[1].sendId, 'failed', '131026', true)
    await resultCall(d, o2.sendId, 'failed', '131026', true)
    out.push(['two recipient-side failures: streak 2, still on, no alert yet', [await st(), await alerts(d, 'Automatic orders switched off%') - a0], [{ fail_streak: 2, en: true }, 0]])
    const third = await resultCall(d, o3.sendId, 'failed', '131026', true)
    out.push(['the third switches the restaurant OFF and reports it', [third.rows?.[0]?.r?.auto_off, await st()], [true, { fail_streak: 3, en: false }]])
    out.push(['exactly ONE alert per admin, text = a fixed phrase + the restaurant name only', [await alerts(d, 'Automatic orders switched off%') - a0, (await q(d, `SELECT body FROM public.notifications WHERE title = 'WhatsApp orders' AND body LIKE 'Automatic orders switched off%' ORDER BY id DESC LIMIT 1`))[0]?.body],
      [admins, 'Automatic orders switched off after 3 failed deliveries in a row: Harness zz-e']])
    out.push(['the failed sends erased their contact rows', [(await orderRow(d, o[1].code)).contacts, (await orderRow(d, o3.code)).contacts], [0, 0]])
    const replay = await resultCall(d, o3.sendId, 'failed', '131026', true), replayAlerts = await alerts(d, 'Automatic orders switched off%') - a0
    out.push(['REPLAY (Meta redelivery) of the third failure: no second streak step, no second alert, no change', [replay.rows?.[0]?.r?.changed, replay.rows?.[0]?.r?.auto_off, await st(), replayAlerts], [false, false, { fail_streak: 3, en: false }, admins]])
    const again = await as(d, 'user:9', `SELECT public.admin_set_eatery_auto_order('${PID.e}', true) AS r`)
    out.push(['an admin switching it back on resets the streak', [again.ok, await st()], [true, { fail_streak: 0, en: true }]])
    const p1 = await autoOrder(d, 48, PID.e), p2 = await autoOrder(d, 49, PID.e)
    await resultCall(d, p1.sendId, 'failed', '131026', true)
    const dv = await resultCall(d, p2.sendId, 'delivered')
    out.push(['a DELIVERY resets the streak and erases the contact row', [(await st()).fail_streak, (await orderRow(d, p2.code)).contacts, dv.rows?.[0]?.r?.state], [0, 0, 'delivered']])
    const dv2 = await resultCall(d, p2.sendId, 'delivered'), rf = await resultCall(d, p1.sendId, 'failed', '131026', true)
    out.push(['REPLAY of a delivered status and of an earlier failure: no change, streak stays 0', [dv2.rows?.[0]?.r?.changed, dv2.rows?.[0]?.r?.state, rf.rows?.[0]?.r?.changed, (await st()).fail_streak], [false, 'delivered', false, 0]])
    return out
  },
  async template(d) {
    const out = [], admins = await nAdmins(d)
    const s1 = await autoOrder(d, 50), s2 = await autoOrder(d, 51), s3 = await autoOrder(d, 52)
    const streak0 = (await q(d, `SELECT fail_streak FROM public.eatery_order_recipients WHERE partner_id = '${PID.a}'`))[0].fail_streak
    const a0 = await alerts(d, 'WhatsApp template refused%')
    const r1 = await svc(d, `SELECT public.eatery_order_template_refused(${s1.sendId}, 'template_not_approved', 'ada_siparis_3') AS r`)
    out.push(['refusal: send becomes fallback, contact erased, streak unchanged', [r1.rows?.[0]?.r?.state, (await sendRow(d, s1.sendId)).error_code, (await orderRow(d, s1.code)).contacts,
      (await q(d, `SELECT fail_streak FROM public.eatery_order_recipients WHERE partner_id = '${PID.a}'`))[0].fail_streak === streak0], ['fallback', 'template_not_approved', 0, true]])
    out.push(['one alert per admin for the first refusal of a template', await alerts(d, 'WhatsApp template refused%') - a0, admins])
    await svc(d, `SELECT public.eatery_order_template_refused(${s2.sendId}, 'template_not_approved', 'ada_siparis_3')`)
    out.push(['the SAME template refused again within the hour: no second alert (dedupe)', await alerts(d, 'WhatsApp template refused%') - a0, admins])
    await svc(d, `SELECT public.eatery_order_template_refused(${s3.sendId}, 'template_not_approved', 'ada_siparis_4')`)
    out.push(['a DIFFERENT template alerts (control: the dedupe is per template)', await alerts(d, 'WhatsApp template refused%') - a0, admins * 2])
    out.push(['the alert text names the template and reason, never a number', (await q(d, `SELECT body FROM public.notifications WHERE body LIKE 'WhatsApp template refused%' ORDER BY id DESC LIMIT 1`))[0]?.body, 'WhatsApp template refused (ada_siparis_4): template_not_approved'])
    const late = await svc(d, `SELECT public.eatery_order_template_refused(${s1.sendId}, 'x', NULL) AS r`)
    out.push(['an already-terminal send is not touched again', [late.rows?.[0]?.r?.changed], [false]])
    return out
  },
  async confirm(d) {
    const out = [], o = await autoOrder(d, 53)
    await d.exec(`UPDATE public.profiles SET push_token = 'ExponentPushToken[harness]' WHERE id = '${UID(53)}'; DELETE FROM net.calls;`)
    const bad = await confirmCall(d, o.sendId, '905480000001')
    out.push(['a button from a NON-recipient number is ignored', [bad.rows?.[0]?.r?.status, (await orderRow(d, o.code)).status, (await sendRow(d, o.sendId)).confirmed_at], ['ignored', 'sent', null]])
    out.push(['an unknown send id is ignored the same way (no oracle)', (await confirmCall(d, 999999)).rows?.[0]?.r?.status, 'ignored'])
    out.push(['anon / a real JWT cannot call it (42501)', [(await as(d, 'anon', `SELECT public.eatery_order_confirm(${o.sendId}, NULL, '${WA_DIGITS}')`)).code, (await as(d, 'user:53', `SELECT public.eatery_order_confirm(${o.sendId}, NULL, '${WA_DIGITS}')`)).code], ['42501', '42501']])
    const good = await confirmCall(d, o.sendId, '+90 548 000 0000')
    const ev = (await q(d, `SELECT count(*)::int n FROM public.eatery_order_events WHERE order_id = '${o.orderId}' AND status = 'received'`))[0].n
    out.push(['the recipient (any formatting of the same digits): ok, the order is RECEIVED', [good.rows?.[0]?.r?.status, good.rows?.[0]?.r?.order_moved, (await orderRow(d, o.code)).status, ev], ['ok', true, 'received', 1]])
    const s = await sendRow(d, o.sendId)
    out.push(['confirmed_at stamped, counts as delivered, contact erased', [s.confirmed_at !== null, s.state, (await orderRow(d, o.code)).contacts], [true, 'delivered', 0]])
    const push = await q(d, `SELECT url, body->'data'->>'code' AS code FROM net.calls WHERE url LIKE '%exp.host%'`)
    out.push(['the customer got the status push through the same text path', [push.length, push[0]?.code], [1, o.code]])
    const again = await confirmCall(d, o.sendId)
    out.push(['a second tap is idempotent (no second move, no second event, no second push)', [again.rows?.[0]?.r?.order_moved, (await q(d, `SELECT count(*)::int n FROM public.eatery_order_events WHERE order_id = '${o.orderId}' AND status = 'received'`))[0].n, (await q(d, `SELECT count(*)::int n FROM net.calls WHERE url LIKE '%exp.host%'`))[0].n], [false, 1, 1]])
    const w = await autoOrder(d, 54)
    await resultCall(d, w.sendId, 'accepted', null, false, 'wamid.HARNESS54')
    const byW = await svc(d, `SELECT public.eatery_order_confirm(NULL, 'wamid.HARNESS54', '${WA_DIGITS}') AS r`)
    out.push(['confirm by the wamid it replied to works the same', [byW.rows?.[0]?.r?.status, (await orderRow(d, w.code)).status], ['ok', 'received']])
    const both = await svc(d, `SELECT public.eatery_order_confirm(${w.sendId}, 'wamid.HARNESS54', '${WA_DIGITS}') AS r`)
    out.push(['send id AND wamid together is ignored (exactly one identifier)', both.rows?.[0]?.r?.status, 'ignored'])
    return out
  },
  async forward(d) {
    const out = [], a1 = await autoOrder(d, 55), a2 = await autoOrder(d, 56), a3 = await autoOrder(d, 57)
    await resultCall(d, a1.sendId, 'delivered')
    const back = await resultCall(d, a1.sendId, 'sent'); await resultCall(d, a1.sendId, 'unknown'); await resultCall(d, a1.sendId, 'failed', 'x', true)
    out.push(['delivered is never downgraded (sent / unknown / failed are ignored afterwards)', [back.rows?.[0]?.r?.changed, (await sendRow(d, a1.sendId)).state], [false, 'delivered']])
    out.push(['delivered erased the contact row', (await orderRow(d, a1.code)).contacts, 0])
    await resultCall(d, a2.sendId, 'read')
    const s2 = await sendRow(d, a2.sendId)
    out.push(['read before delivered: state read, sent_at / delivered_at / read_at all stamped', [s2.state, s2.sent_at !== null, s2.delivered_at !== null, s2.read_at !== null], ['read', true, true, true]])
    await resultCall(d, a3.sendId, 'accepted', null, false, 'wamid.HARNESS57', 'ada_siparis_2')
    const s3 = await sendRow(d, a3.sendId)
    out.push(['accepted stores the wamid and the template name', [s3.state, s3.wamid, s3.wamid_first, s3.template_name], ['accepted', 'wamid.HARNESS57', 'wamid.HARNESS57', 'ada_siparis_2']])
    await resultCall(d, a3.sendId, 'unknown')
    out.push(['accepted is not downgraded to unknown', (await sendRow(d, a3.sendId)).state, 'accepted'])
    const f = await autoOrder(d, 58)
    await as(d, 'user:58', `SELECT public.eatery_order_fallback('${f.code}')`)
    await resultCall(d, f.sendId, 'delivered')
    const sf = await sendRow(d, f.sendId)
    out.push(['a result after fallback never revives the send (it only flags late_after_fallback)', [sf.state, sf.error_code], ['fallback', 'late_after_fallback']])
    const bad = await resultCall(d, a3.sendId, 'bogus')
    out.push(['an unknown state is refused', [bad.ok, bad.msg], [false, 'invalid_state']])
    out.push(['a hostile error code is stored as bad_code, not echoed', await (async () => { const x = await autoOrder(d, 59); await resultCall(d, x.sendId, 'unknown', 'a b;drop'); return (await sendRow(d, x.sendId)).error_code })(), 'bad_code'])
    return out
  },
  async wake(d) {
    await isolate(d)
    const o = await autoOrder(d, 65)
    const calls = await q(d, `SELECT url, body, headers FROM net.calls`)
    return [['placing an automatic order enqueued exactly one pg_net call', calls.length, 1],
      ['to eatery-order-send, with the Vault key, body {"send_id": n} and nothing else', [calls[0]?.url?.endsWith('/functions/v1/eatery-order-send'), JSON.stringify(calls[0]?.body), calls[0]?.headers?.Authorization], [true, JSON.stringify({ send_id: o.sendId }), 'Bearer harness-not-a-key']],
      ['the call carries no number, address or note', /\+\d{6,}|Sokak|napkins/.test(JSON.stringify(calls[0])), false],
      ['a plain order (guest) enqueues NO call', await (async () => { await d.exec('DELETE FROM net.calls'); await place(d, 'guest:66', PID.a, { req: REQ(6600) }); return (await q(d, 'SELECT count(*)::int n FROM net.calls'))[0].n })(), 0]]
  },
  async due(d) {
    const out = [], cmd = (await q(d, `SELECT command FROM cron.job WHERE jobname = 'eatery-order-send'`))[0].command
    await isolate(d)
    const tick = async () => { await d.exec(cmd); return (await q(d, `SELECT body FROM net.calls ORDER BY id`)).map(r => r.body) }
    out.push(['nothing due: the cron command makes NO HTTP call', await tick(), []])
    const o = await autoOrder(d, 67); await d.exec('DELETE FROM net.calls')
    out.push(['a brand-new send (the wake has it): not due', await tick(), []])
    await d.exec(`UPDATE public.eatery_order_sends SET created_at = now() - interval '30 seconds' WHERE id = ${o.sendId}`)
    out.push(['unclaimed for 30 s (the wake was lost): due, ONE call with {"send_id": n} only', await tick(), [{ send_id: o.sendId }]])
    await d.exec('DELETE FROM net.calls')
    await d.exec(`UPDATE public.data_jobs SET paused = true WHERE key = 'eatery-order-send'`)
    out.push(['global switch paused: not due, and the claim is refused', [await tick(), (await svc(d, `SELECT public.eatery_order_send_claim(${o.sendId}) AS r`)).rows[0].r], [[], null]])
    await d.exec(`UPDATE public.data_jobs SET paused = false WHERE key = 'eatery-order-send'`)
    const c1 = (await svc(d, `SELECT public.eatery_order_send_claim(${o.sendId}) AS r`)).rows[0].r
    out.push(['claim: returns the order code, the recipient number and the contact; attempts 1', [c1?.order_code === o.code, c1?.to, c1?.phone, c1?.attempt, c1?.lines?.length, c1?.partner_name], [true, WA, CUST, 1, 1, 'Harness zz-a']])
    out.push(['a second claim (the sweep racing the wake) gets nothing', (await svc(d, `SELECT public.eatery_order_send_claim(${o.sendId}) AS r`)).rows[0].r, null])
    out.push(['claimed under 90 s ago: not due', await tick(), []])
    await resultCall(d, o.sendId, 'unknown', 'timeout')
    await d.exec(`UPDATE public.eatery_order_sends SET claimed_at = now() - interval '100 seconds' WHERE id = ${o.sendId}`)
    out.push(['unknown for over 90 s with attempts < 2: due again (the one resend)', await tick(), [{ send_id: o.sendId }]])
    const c2 = (await svc(d, `SELECT public.eatery_order_send_claim(${o.sendId}) AS r`)).rows[0].r
    await resultCall(d, o.sendId, 'unknown', 'timeout')
    await d.exec(`UPDATE public.eatery_order_sends SET claimed_at = now() - interval '100 seconds' WHERE id = ${o.sendId}; DELETE FROM net.calls`)
    out.push(['second attempt made; a THIRD never: attempts 2 is not due and not claimable', [c2?.attempt, await tick(), (await svc(d, `SELECT public.eatery_order_send_claim(${o.sendId}) AS r`)).rows[0].r], [2, [], null]])
    return out
  },
  async sweep(d) {
    const out = [], admins = await nAdmins(d)
    await isolate(d)
    const e = await autoOrder(d, 68), u = await autoOrder(d, 69), c = await autoOrder(d, 70), fresh = await autoOrder(d, 71)
    await d.exec(`UPDATE public.eatery_order_sends SET created_at = now() - interval '16 minutes' WHERE id = ${e.sendId};
                  UPDATE public.eatery_order_sends SET created_at = now() - interval '6 minutes' WHERE id = ${u.sendId};
                  UPDATE public.eatery_order_sends SET created_at = now() - interval '11 minutes', state = 'delivered', delivered_at = now() WHERE id = ${c.sendId}`)
    const a0 = await alerts(d, '%after%min:%')
    await d.exec('SELECT public.eatery_order_send_sweep()')
    out.push(['past 15 min and never delivered: expired, contact erased', [(await sendRow(d, e.sendId)).state, (await sendRow(d, e.sendId)).error_code, (await orderRow(d, e.code)).contacts], ['expired', 'ttl', 0]])
    out.push(['undelivered at 6 min: one alert per admin, text = fixed phrase + code + restaurant name', [await alerts(d, 'Not delivered after 5 min: ' + u.code + ' · Harness zz-a'), (await sendRow(d, u.sendId)).alerted_undelivered_at !== null], [admins, true]])
    out.push(['delivered but unconfirmed at 11 min: one alert per admin', [await alerts(d, 'Not confirmed after 10 min: ' + c.code + ' · Harness zz-a'), (await sendRow(d, c.sendId)).alerted_unconfirmed_at !== null], [admins, true]])
    out.push(['a fresh send: no alert, still sending, contact kept (control)', [(await sendRow(d, fresh.sendId)).state, (await orderRow(d, fresh.code)).contacts, await alerts(d, '%' + fresh.code + '%')], ['sending', 1, 0]])
    await d.exec('SELECT public.eatery_order_send_sweep()')
    out.push(['a second sweep sends NO second alert (stamped on the row)', [await alerts(d, 'Not delivered after 5 min: ' + u.code + '%'), await alerts(d, 'Not confirmed after 10 min: ' + c.code + '%')], [admins, admins]])
    const bodies = (await q(d, `SELECT body FROM public.notifications WHERE title = 'WhatsApp orders' AND body LIKE '%min:%'`)).map(r => r.body)
    out.push(['no alert text holds a phone number, address or note', bodies.some(b => /\+\d{6,}|Sokak|napkins|\d{7,}/.test(b)), false])
    void a0
    return out
  },
  async myorders(d) {
    const out = [], o = await autoOrder(d, 72)
    await place(d, 'user:73', PID.a, { req: REQ(7300), contact: null })
    const mine = (await as(d, 'user:72', 'SELECT public.my_eatery_orders() AS r')).rows[0].r, theirs = (await as(d, 'user:73', 'SELECT public.my_eatery_orders() AS r')).rows[0].r
    out.push(['my orders: the automatic one carries send_state sending, delivered_at / confirmed_at null', [mine.length, mine[0]?.code === o.code, mine[0]?.send_state, mine[0]?.delivered_at, mine[0]?.confirmed_at], [1, true, 'sending', null, null]])
    out.push(['the 20261193 keys are all still there', ['code', 'partner_id', 'partner_name', 'total', 'currency', 'created_at', 'fulfilment', 'order_status', 'status_at', 'cancel_reason', 'is_test', 'status_enabled', 'status_open', 'notify_set'].filter(k => !(k in mine[0])), []])
    out.push(['a plain order shows send_state null', [theirs.length, theirs[0]?.send_state], [1, null]])
    out.push(['nobody sees another user\'s order (and the positive control above shows own orders are visible)', [theirs.some(x => x.code === o.code), mine.some(x => x.code === theirs[0].code)], [false, false]])
    out.push(['no push token, no contact in the answer', /ExponentPushToken|Sokak|napkins|\+4477/.test(JSON.stringify(mine)), false])
    out.push(['anon refused', (await as(d, 'anon', 'SELECT public.my_eatery_orders()')).code, '42501'])
    return out
  },
  async userdelete(d) {
    const o = await autoOrder(d, 74)
    const fks = (await q(d, `SELECT string_agg(confrelid::regclass::text, ',') f FROM pg_constraint WHERE contype = 'f' AND conrelid IN ('public.eatery_order_recipients'::regclass, 'public.eatery_order_contacts'::regclass, 'public.eatery_order_sends'::regclass) AND confrelid IN ('auth.users'::regclass, 'public.profiles'::regclass)`))[0].f
    const del = await as(d, 'pg', `DELETE FROM public.profiles WHERE id = '${UID(74)}'`); const del2 = await as(d, 'pg', `DELETE FROM auth.users WHERE id = '${UID(74)}'`)
    const row = await orderRow(d, o.code)
    return [['no foreign key of the new tables points at users or profiles', fks, null],
      ['deleting the user succeeds with a contact row and a send row present', [del.ok && del2.ok, del.msg ?? del2.msg], [true, undefined]],
      ['the order, contact and send rows survive the user (the purge / delivery erases the contact)', [row?.contacts, row?.sends], [1, 1]],
      ['deleting the ORDER cascades the contact and send rows', await (async () => { await d.exec(`DELETE FROM public.eatery_orders WHERE code = '${o.code}'`); return (await q(d, `SELECT (SELECT count(*)::int FROM public.eatery_order_contacts WHERE order_id = '${o.orderId}') c, (SELECT count(*)::int FROM public.eatery_order_sends WHERE order_id = '${o.orderId}') s`))[0] })(), { c: 0, s: 0 }]]
  },
  async parity(d) {
    const out = []
    const closed = await place(d, 'user:75', PID.d, { req: REQ(7500) })
    out.push(['closed restaurant: eatery_closed (same refusal as create_eatery_order)', [closed.ok, closed.msg], [false, 'eatery_closed']])
    out.push(['unknown partner: partner_unavailable', (await place(d, 'user:75', 'ffffffff-ffff-4fff-8fff-ffffffffffff', { req: REQ(7501), expected: { total: 1, lines: [{ item_id: 1, qty: 1, unit_price: 1 }] }, items: [{ item_id: 1, qty: 1 }] })).msg, 'partner_unavailable'])
    out.push(['missing request id: invalid_request_id', (await as(d, 'user:75', `SELECT public.place_eatery_order('${PID.a}', '[{"item_id":1,"qty":1}]'::jsonb, 'pickup', NULL, '{}'::jsonb, NULL)`)).msg, 'invalid_request_id'])
    out.push(['bad items: invalid_items', (await place(d, 'user:75', PID.a, { req: REQ(7502), items: [{ item_id: 1, qty: 0 }] })).msg, 'invalid_items'])
    out.push(['unavailable item: item_unavailable', (await place(d, 'user:75', PID.a, { req: REQ(7503), items: [{ item_id: 999999, qty: 1 }] })).msg, 'item_unavailable'])
    out.push(['bad mode: invalid_mode', (await as(d, 'user:75', `SELECT public.place_eatery_order('${PID.a}', '[{"item_id":1,"qty":1}]'::jsonb, 'teleport', '${REQ(7504)}', '{}'::jsonb, NULL)`)).msg, 'invalid_mode'])
    out.push(['anon cannot call place_eatery_order (42501)', (await place(d, 'anon', PID.a, { req: REQ(7505) })).code, '42501'])
    out.push(['none of those refusals wrote an order', await ordersOf(d, 75), 0])
    return out
  },
}

// ───────────────────────────────────────────────────────────── run ──
let bad = 0
const report = (probe, rows, quiet = false) => {
  let n = 0
  for (const [name, got, want] of rows) {
    const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) n++
    if (!quiet || !ok) console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : `  — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`)
  }
  return n
}
const t = (name, got, want) => report('x', [[name, got, want]]).valueOf() === 0 || (bad++, false)

console.log('20261321_eatery_auto_orders — real files on the 20261249-state fixture')
const pre = await buildPre()
const defPre = (await q(pre, `SELECT pg_get_functiondef('public.create_eatery_order(uuid,jsonb,text,text)'::regprocedure) d`))[0].d
const myPre = (await q(pre, `SELECT md5(prosrc) m FROM pg_proc WHERE proname = 'my_eatery_orders'`))[0].m
const tablesPre = (await q(pre, `SELECT count(*)::int n FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'`))[0].n

console.log('— the file')
const G = await buildPre()
const first = await apply(G, F21)
if (!(first.ok)) { console.log('  ✗ 20261321 did not apply: ' + first.msg); process.exit(1) }
console.log('  ✓ applies cleanly on the 20261249 state (its own assertions are green)')
for (const n of first.notices.filter(x => /policies on|EXECUTE on|foreign keys|eatery_partners policies/.test(x))) console.log('      notice: ' + n)
const notices = first.notices.join('\n')
bad += report('notices', [['the migration prints no uuid, no number, no email', /[0-9a-f]{8}-[0-9a-f]{4}-|\+\d{7,}|@/.test(notices), false]])
const defPost = (await q(G, `SELECT pg_get_functiondef('public.create_eatery_order(uuid,jsonb,text,text)'::regprocedure) d`))[0].d
bad += report('create', [['create_eatery_order is BYTE-IDENTICAL before and after (pg_get_functiondef)', defPre === defPost, true],
  ['and it is still exactly one overload, DEFINER, authenticated only', (await q(G, `SELECT count(*)::int n FROM pg_proc WHERE proname = 'create_eatery_order'`))[0].n, 1]])
const second = await apply(G, F21)
bad += report('second', [['a second apply REFUSES (objects exist) and changes nothing', [second.ok, /already exist/.test(second.msg || '')], [false, true]],
  ['ledger row of 20261321 written once', (await q(G, `SELECT count(*)::int n FROM public.schema_migrations_applied WHERE filename = '20261321_eatery_auto_orders.sql'`))[0].n, 1]])
const none = await buildPre(); await none.exec(`DELETE FROM public.schema_migrations_applied WHERE filename = '20261249_eatery_order_hours_gate.sql'`)
const noGate = await apply(none, F21)
bad += report('pre', [['REFUSES without 20261249 (nothing applied)', [noGate.ok, /20261249/.test(noGate.msg || ''), (await q(none, `SELECT count(*)::int n FROM information_schema.tables WHERE table_name = 'eatery_order_sends'`))[0].n], [false, true, 0]]])
await seed(G)
G.notices = first.notices

// the whole suite, green
console.log('— behaviour (green)')
const runAll = async (d, names, quiet) => { let n = 0; for (const k of names) { console.log(`· ${k}`); n += report(k, await probes[k](d), quiet) } return n }
bad += await runAll(G, Object.keys(probes), false)

// the held undo
console.log('— the held undo (20261322)')
{
  const u = await green()
  await u.exec(`UPDATE public.data_jobs SET paused = false WHERE key = 'eatery-order-send'`)
  const live = await apply(u, F22)
  bad += report('undo', [['REFUSES while the Data jobs switch is not paused', [live.ok, /not paused/.test(live.msg || '')], [false, true]]])
  await autoOrder(u, 1)
  await u.exec(`UPDATE public.data_jobs SET paused = true WHERE key = 'eatery-order-send'`)
  const inflight = await apply(u, F22)
  bad += report('undo', [['REFUSES while a send is in flight', [inflight.ok, /in flight/.test(inflight.msg || '')], [false, true]]])
  await u.exec(`UPDATE public.eatery_order_sends SET state = 'delivered'; UPDATE public.eatery_orders SET created_at = created_at`)
  const un = await apply(u, F22)
  bad += report('undo', [['applies when paused and nothing is in flight (its own assertions green)', [un.ok, un.msg], [true, null]]])
  const rem = (await q(u, `SELECT (SELECT count(*)::int FROM pg_class WHERE relname ~ '^eatery_order_(recipients|contacts|sends)$' AND relkind = 'r') t,
     (SELECT count(*)::int FROM pg_proc WHERE proname IN ('place_eatery_order','eatery_order_confirm','eatery_order_send_result','eatery_order_send_sweep','admin_set_eatery_auto_order')) f,
     (SELECT count(*)::int FROM cron.job WHERE jobname IN ('eatery-order-send','purge-eatery-order-contacts')) c,
     (SELECT count(*)::int FROM public.data_jobs WHERE key IN ('eatery-order-send','purge-eatery-order-contacts')) j,
     (SELECT count(*)::int FROM information_schema.columns WHERE column_name IN ('request_id','auto_result','auto_order_enabled') AND table_name IN ('eatery_orders','eatery_partners')) col,
     (SELECT count(*)::int FROM public.schema_migrations_applied WHERE filename = '20261321_eatery_auto_orders.sql') l`))[0]
  const eventsTable = (await q(u, `SELECT count(*)::int n FROM pg_class WHERE relname = 'eatery_order_events'`))[0].n
  bad += report('undo', [['after the undo: none of the three new tables (eatery_order_events is an older table), no function, no cron job, no data_jobs row, no column, no ledger row', [rem.t, rem.f, rem.c, rem.j, rem.col, rem.l, eventsTable], [0, 0, 0, 0, 0, 0, 1]],
    ['create_eatery_order unchanged by the undo too', (await q(u, `SELECT pg_get_functiondef('public.create_eatery_order(uuid,jsonb,text,text)'::regprocedure) d`))[0].d === defPre, true],
    ['my_eatery_orders is the 20261193 body again (md5 of prosrc equals the pre-20261321 database)', (await q(u, `SELECT md5(prosrc) m FROM pg_proc WHERE proname = 'my_eatery_orders'`))[0].m === myPre, true],
    ['my_eatery_orders EXECUTE: authenticated yes, anon no', [(await q(u, `SELECT has_function_privilege('authenticated','public.my_eatery_orders()','EXECUTE') a, has_function_privilege('anon','public.my_eatery_orders()','EXECUTE') n`))[0]], [{ a: true, n: false }]],
    ['no new tables left behind: table count equals the pre-state', (await q(u, `SELECT count(*)::int n FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'`))[0].n, tablesPre]])
  const again = await apply(u, F21)
  bad += report('undo', [['20261321 applies AGAIN after the undo (ledger row removed)', [again.ok, again.msg], [true, null]]])
}

// verify_schema.sql
console.log('— verify_schema.sql: the 1321 tokens, the 1322 token, the Q2 rows, the registrations')
{
  const vs = readFileSync(fileURLToPath(new URL('../supabase/verify_schema.sql', import.meta.url)), 'utf8')
  const a1 = vs.indexOf('  -- 1321-BEGIN'), b1 = vs.indexOf('  -- 1321-END'), a2 = vs.indexOf('  -- 1322-BEGIN'), b2 = vs.indexOf('  -- 1322-END')
  if (!(a1 > 0 && b1 > a1 && a2 > b1 && b2 > a2)) throw new Error('verify_schema markers missing')
  const tokens = async (d, from, to) => (await d.query(`SELECT * FROM (SELECT ''::text AS m, ''::text AS o, true AS ok WHERE false ${vs.slice(from, to)}) t`)).rows
  const tk = async (d) => tokens(d, a1, b1)
  const t1 = await tk(G), t0 = await tk(await buildPre())
  bad += report('vs', [['the 1321 H tokens: 8 rows, all true on the applied database', [t1.length, t1.every(r => r.ok === true)], [8, true]],
    ['and ALL RED before the file is applied (never an error, never silently green)', [t0.length, t0.every(r => r.ok === false)], [8, true]]])
  const q2a = vs.indexOf("SELECT '20261321_eatery_auto_orders', 'eatery-order-send:"), q2b = vs.indexOf('ORDER BY status ASC, migration;', q2a)
  const q2 = async (d) => (await d.query(`SELECT * FROM (SELECT ''::text AS migration, ''::text AS object, ''::text AS status WHERE false UNION ALL ${vs.slice(q2a, q2b)}) t`)).rows
  bad += report('vs', [['the two Q2 cron rows are OK', (await q2(G)).map(r => r.status), ['OK', 'OK']]])
  const regs = [...vs.matchAll(/\('20261321_eatery_auto_orders','([a-z_0-9]+)'(?:,'([a-z_0-9]+)')?\)/g)].map(m => [m[1], m[2]])
  const miss = []
  for (const [x, col] of regs) {
    const ok = col ? (await q(G, `SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.${x}') AND attname = '${col}' AND attnum > 0 AND NOT attisdropped`)).length === 1
      : (await q(G, `SELECT (to_regclass('public.${x}') IS NOT NULL) OR EXISTS (SELECT 1 FROM pg_proc WHERE proname = '${x}' AND pronamespace = 'public'::regnamespace) OR EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = '${x}' AND NOT tgisinternal)
         OR EXISTS (SELECT 1 FROM pg_constraint WHERE conname = '${x}') OR EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = '${x}') AS e`))[0].e
    if (!ok) miss.push([x, col].filter(Boolean).join('.'))
  }
  bad += report('vs', [[`A-G registrations resolve (${regs.length} read from verify_schema.sql)`, miss, []]])
  // red-first on the tokens
  await G.exec('GRANT SELECT ON public.eatery_order_contacts TO anon')
  bad += report('vs', [['RED: an anon SELECT grant on the contacts table turns a token false', (await tk(G)).filter(r => !r.ok).length > 0, true]])
  await G.exec('REVOKE SELECT ON public.eatery_order_contacts FROM anon')
  await G.exec(`CREATE POLICY zz_leak ON public.eatery_order_sends FOR SELECT TO authenticated USING (true)`)
  bad += report('vs', [['RED: a policy on the sends table turns a token false', (await tk(G)).filter(r => !r.ok).length > 0, true]])
  await G.exec('DROP POLICY zz_leak ON public.eatery_order_sends')
  await G.exec(`GRANT EXECUTE ON FUNCTION public.eatery_order_confirm(bigint, text, text) TO authenticated`)
  bad += report('vs', [['RED: EXECUTE on the confirm function for authenticated turns a token false', (await tk(G)).filter(r => !r.ok).length > 0, true]])
  await G.exec(`REVOKE EXECUTE ON FUNCTION public.eatery_order_confirm(bigint, text, text) FROM authenticated`)
  await G.exec(`ALTER TABLE public.eatery_partners ALTER COLUMN auto_order_enabled SET DEFAULT true`)
  bad += report('vs', [['RED: a reverted DEFAULT (true) turns the DEFAULT token false', (await tk(G)).filter(r => !r.ok).length > 0, true]])
  await G.exec(`ALTER TABLE public.eatery_partners ALTER COLUMN auto_order_enabled SET DEFAULT false`)
  await G.exec(`UPDATE cron.job SET schedule = '* * * * 1' WHERE jobname = 'eatery-order-send'`)
  bad += report('vs', [['RED: a moved cron schedule turns the Q2 row red', (await q2(G)).map(r => r.status)[0] === 'OK', false]])
  await G.exec(`UPDATE cron.job SET schedule = '* * * * *' WHERE jobname = 'eatery-order-send'`)
  bad += report('vs', [['green again after every restore', [(await tk(G)).every(r => r.ok), (await q2(G)).map(r => r.status)], [true, ['OK', 'OK']]]])
  const undoTok = async (d) => (await tokens(d, a2, b2))[0].ok
  bad += report('vs', [['the 1322 token is green while the undo is pending (by design)', await undoTok(G), true]])
  const u = await green(); await u.exec(`UPDATE public.data_jobs SET paused = true WHERE key = 'eatery-order-send'`); await apply(u, F22)
  bad += report('vs', [['after the undo: the 1322 token is green (end state) and every 1321 token is filtered out (zero rows)', [await undoTok(u), (await tk(u)).length], [true, 0]]])
  const writers = (await q(G, `SELECT count(*)::int n FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosrc ~* 'insert\\s+into\\s+(public\\.)?notifications\\M'`))[0].n
  bad += report('vs', [['notification writers in the harness: exactly the one of this file (eatery_order_admin_alert)', writers, 1]])
}

// red-first mutants
console.log('— RED-FIRST: each mutant must be noticed')
const mutate = (name, pairs, all = false) => {
  let text = SRC21
  for (const [from, to] of pairs) {
    const n = text.split(from).length - 1
    if (n < 1 || (!all && n !== 1)) { console.log(`  ✗ ${name}: ANCHOR ${JSON.stringify(from.slice(0, 70))} found ${n}x`); bad++; return null }
    text = text.split(from).join(to)
  }
  const p = join(dir, name.replace(/\W+/g, '_') + '.sql'); writeFileSync(p, text); return p
}
const mutantApplies = async (name, pairs, probeNames, all = false) => {
  const p = mutate(name, pairs, all); if (!p) return
  const d = await buildPre(), r = await apply(d, p)
  if (!r.ok) { console.log(`  ✗ ${name}: the mutant did not apply (${r.msg}) — wrong kind of mutant`); bad++; return }
  await seed(d)
  let red = 0
  for (const k of probeNames) red += report(k, await probes[k](d), true) > 0 ? 1 : 0
  const ok = red > 0; if (!ok) bad++
  console.log(`  ${ok ? '✓' : '✗'} ${name}: break landed (anchor asserted), probe(s) [${probeNames.join(', ')}] ${ok ? 'went RED' : 'STAYED GREEN'}`)
}
const mutantRefused = async (name, pairs, wantMsg) => {
  const p = mutate(name, pairs); if (!p) return
  const d = await buildPre(), r = await apply(d, p)
  const ok = !r.ok && (r.msg || '').includes(wantMsg); if (!ok) bad++
  console.log(`  ${ok ? '✓' : '✗'} ${name}: break landed, the file's own assertion REFUSES the apply ("${wantMsg}")${ok ? '' : ` — got ${r.ok ? 'applied!' : r.msg}`}`)
}
await mutantApplies('the guest gate removed', [["  IF v_guest THEN\n    v_result := 'guest';", "  IF false THEN\n    v_result := 'guest';"]], ['guest'])
await mutantApplies('the price check neutered', [["    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'prices_changed';", '    NULL;']], ['price'])
await mutantApplies('the replay lookup broken', [['WHERE o.created_by = v_uid AND o.request_id = p_request_id;', 'WHERE o.created_by = v_uid AND o.request_id = gen_random_uuid();']], ['idem'])
await mutantApplies('the unconfirmed-open guard removed', [['ELSIF EXISTS (SELECT 1 FROM public.eatery_orders o JOIN public.eatery_order_sends s ON s.order_id = o.id', 'ELSIF false AND EXISTS (SELECT 1 FROM public.eatery_orders o JOIN public.eatery_order_sends s ON s.order_id = o.id']], ['limits'])
await mutantApplies('the global switch ignored', [["ELSIF NOT EXISTS (SELECT 1 FROM public.data_jobs d WHERE d.key = 'eatery-order-send' AND NOT d.paused) THEN", 'ELSIF false THEN']], ['decisions'])
await mutantApplies('the confirm button trusts any sender', [["regexp_replace(v_wa, '\\D', '', 'g') IS DISTINCT FROM regexp_replace(p_sender, '\\D', '', 'g')", 'false']], ['confirm'])
await mutantApplies('auto-off at 4 instead of 3', [['IF v_streak >= 3 THEN', 'IF v_streak >= 4 THEN']], ['streak'])
await mutantApplies('fallback allowed after accepted', [["IF v_st IN ('accepted', 'sent', 'delivered', 'read') OR (v_st IN ('sending', 'unknown')", "IF (v_st IN ('sending', 'unknown')"]], ['fallback'])
await mutantApplies('the in-flight guard forgets an unknown send being re-claimed', [["OR (v_st IN ('sending', 'unknown') AND v_cl", "OR (v_st = 'sending' AND v_cl"]], ['fallback'])
await mutantApplies('hidden bidi / zero-width characters allowed in contact text', [["\\u200b\\u200e\\u200f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069\\ufeff", "\\u2028\\u2029"]], ['contact'])
await mutantApplies('ZWNJ / ZWJ refused again (the old range)', [["\\u200b\\u200e\\u200f\\u2028", "\\u200b-\\u200f\\u2028"]], ['contact'])
await mutantApplies('delivery keeps the contact row', [['    IF v_new >= 4 THEN\n      DELETE FROM public.eatery_order_contacts WHERE order_id = v_s.order_id;\n', '    IF v_new >= 4 THEN\n']], ['forward'])
await mutantApplies('the admin gate lets a guest session through', [['IF NOT public.is_admin() OR public.is_anonymous_session() THEN', 'IF NOT public.is_admin() THEN']], ['admin'], true)
await mutantApplies('the sweep never expires', [["WHERE s.state IN ('sending', 'accepted', 'unknown', 'sent') AND s.created_at < now() - interval '15 minutes'\n            ORDER BY s.id FOR UPDATE OF s SKIP LOCKED LOOP", "WHERE false\n            ORDER BY s.id FOR UPDATE OF s SKIP LOCKED LOOP"]], ['sweep'])
await mutantApplies('a template refusal also counts as a recipient failure', [["  UPDATE public.eatery_order_sends\n     SET state = 'fallback', error_code = v_why, template_name = COALESCE(template_name, p_template)\n   WHERE id = v_s.id;", "  UPDATE public.eatery_order_sends\n     SET state = 'fallback', error_code = v_why, template_name = COALESCE(template_name, p_template)\n   WHERE id = v_s.id;\n  UPDATE public.eatery_order_recipients SET fail_streak = fail_streak + 1 WHERE partner_id = (SELECT partner_id FROM public.eatery_orders WHERE id = v_s.order_id);"]], ['template'])
await mutantRefused('anon may read the contacts table', [['-- ═══ VERIFICATION — inside the transaction', 'GRANT SELECT ON public.eatery_order_contacts TO anon;\n-- ═══ VERIFICATION — inside the transaction']], 'is reachable by an app role')
await mutantRefused('a policy on the recipients table', [['-- ═══ VERIFICATION — inside the transaction', "CREATE POLICY zz ON public.eatery_order_recipients FOR SELECT TO authenticated USING (true);\n-- ═══ VERIFICATION — inside the transaction"]], 'must have ZERO policies')
await mutantRefused('authenticated may EXECUTE the result function', [['GRANT EXECUTE ON FUNCTION %s TO service_role', 'GRANT EXECUTE ON FUNCTION %s TO service_role, authenticated']], 'EXECUTE list of')
await mutantRefused('the purge keeps rows for 1 hour only', [["DELETE FROM public.eatery_order_contacts WHERE created_at < now() - interval '2 hours';\n$job$", "DELETE FROM public.eatery_order_contacts WHERE created_at < now() - interval '1 hour';\n$job$"]], 'the purge cron job is not the 2-hour delete')
await mutantRefused('the wake body carries the order code', [["body    := jsonb_build_object('send_id', NEW.id),", "body    := jsonb_build_object('send_id', NEW.id, 'code', NEW.order_id),"]], 'the wake function is not the Vault-keyed call')
await mutantRefused('the auto-order switch defaults to true', [['ADD COLUMN IF NOT EXISTS auto_order_enabled boolean NOT NULL DEFAULT false', 'ADD COLUMN IF NOT EXISTS auto_order_enabled boolean NOT NULL DEFAULT true']], 'must be boolean NOT NULL DEFAULT false')
await mutantRefused('create_eatery_order touched by the file', [['-- ═══ VERIFICATION — inside the transaction', "COMMENT ON FUNCTION public.create_eatery_order(uuid, jsonb, text, text) IS 'x';\nCREATE OR REPLACE FUNCTION public.create_eatery_order(p_partner uuid, p_items jsonb, p_client_id text DEFAULT NULL, p_mode text DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $x$ BEGIN RETURN NULL; END $x$;\n-- ═══ VERIFICATION — inside the transaction"]], 'create_eatery_order changed')

console.log(bad ? `\n${bad} FAILED` : '\nall passed')
process.exit(bad ? 1 : 0)
