// 20261247_eatery_hours.sql + 20261248_eatery_test_partner_data.sql + 20261249_eatery_order_hours_gate.sql against the PGlite harness
// (PostgreSQL 18; prod is older). Fixture = the status test's (sibling eatery fixture + 1125/1132/1134/1144/1193/1194/1198 REAL files + preview-key
// policies + stubs), plus a search_content stub (the 1247 in-file proof reads its body).
// Covers: every case of __tests__/fixtures/eatery-hours-cases.json through eatery_open_at (explicit p_now); the admin RPCs (forbidden for anon /
// guest / customer with an admin positive control, every refusal code, 00:00/00:00 ok, closed_on today ok / yesterday refused / undo null);
// the gate (open ok, closed 'eatery_closed', NULL hours ok, closed_on today refused, previewer + tester ALSO refused, the 24/7 test kitchen ok);
// RED-FIRST mutants (every anchor asserted present): a boundary flip, a closure flip, a gate bypass.
// HARNESS-ONLY EVIDENCE: now() cannot be faked in Postgres, so the time logic is tested through eatery_open_at(p_hours, p_closed_on, p_now) with
// explicit instants, and the gate is tested with partners that are open or closed relative to the REAL now (24/7, all-days-closed, closed_on = today).
// Run by hand:  node scripts/test-eatery-hours-sql.mjs   (npm run eatery:hours:sql:test)
import { fileURLToPath } from 'node:url'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { freshDb, applyFile } from './migration-harness.mjs'

const M = (n) => fileURLToPath(new URL(`../supabase/migrations/${n}`, import.meta.url))
const F = (n) => M(n)
const F1125 = M('20261125_eatery_orders.sql'), F1132 = M('20261132_eatery_orders_is_test.sql'), F1134 = M('20261134_eatery_item_options.sql'), F1144 = M('20261144_eatery_order_method.sql')
const FA = M('20261193_eatery_order_status.sql'), FB = M('20261194_eatery_order_status_partner.sql')
const SA = readFileSync(FA, 'utf8'), SB = readFileSync(FB, 'utf8')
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
const STUBS = `
ALTER TABLE public.profiles ADD COLUMN role text NOT NULL DEFAULT 'customer', ADD COLUMN push_token text, ADD COLUMN preferred_language text;
CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $f$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin') $f$;
CREATE TABLE public.push_log (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  kind text NOT NULL, request_id bigint, sent_at timestamptz NOT NULL DEFAULT now());
-- Supabase's default privileges grant new tables / sequences in schema private to anon + authenticated BY NAME, and 20261068 granted them USAGE
-- on the schema (20261120's note): modelled here so that "revoke by name" is load-bearing in this suite, not a no-op.
GRANT USAGE ON SCHEMA private TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA private GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA private GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
CREATE SCHEMA net;
CREATE TABLE net.calls (id bigserial PRIMARY KEY, url text, body jsonb, headers jsonb);
CREATE FUNCTION net.http_post(url text, body jsonb DEFAULT '{}'::jsonb, params jsonb DEFAULT '{}'::jsonb, headers jsonb DEFAULT '{}'::jsonb, timeout_milliseconds integer DEFAULT 5000)
  RETURNS bigint LANGUAGE plpgsql AS $f$
BEGIN
  IF current_setting('zz.net_fail', true) = 'on' THEN RAISE EXCEPTION 'net down'; END IF;
  INSERT INTO net.calls (url, body, headers) VALUES (url, body, headers);
  RETURN currval(pg_get_serial_sequence('net.calls', 'id'));
END $f$;
`
const ACTS12 = ['call','whatsapp','call_secondary','website','maps','route_complete','book','instagram','facebook','email','menu','order_whatsapp']
const CE12 = `
CREATE TABLE IF NOT EXISTS public.contact_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), module text NOT NULL, entity_id uuid NOT NULL,
  action text NOT NULL, region text, lang text, created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contact_events_module_check CHECK (module IN ('towing','eatery','hotels','connectivity')),
  CONSTRAINT contact_events_action_check CHECK (action IN (${ACTS12.map(x => `'${x}'`).join(',')})));
REVOKE ALL ON public.contact_events FROM anon, authenticated;
GRANT INSERT (module, entity_id, action, region, id, lang) ON public.contact_events TO anon, authenticated;
ALTER TABLE public.contact_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY "ce_insert_public" ON public.contact_events FOR INSERT TO anon, authenticated WITH CHECK (true);
CREATE POLICY "ce_select_admin" ON public.contact_events FOR SELECT TO authenticated USING (false);
CREATE POLICY "ce_no_update" ON public.contact_events AS RESTRICTIVE FOR UPDATE TO public USING (false) WITH CHECK (false);
CREATE POLICY "ce_no_delete" ON public.contact_events AS RESTRICTIVE FOR DELETE TO public USING (false);
INSERT INTO public.schema_migrations_applied (filename, checksum) VALUES ('20261123_eatery_dish_tags_order_whatsapp.sql', 'fixture');`
const FIXTURE = BASE + '\n' + PRIOR.slice(s0, s1) + '\n' + KEY.slice(pa, pb) + '\n' + STUBS

// ───────────────────────────────────────────────────────────── this test ──
let bad = 0
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) bad++
  console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : `  — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`)
  return ok
}
const dir = mkdtempSync(join(tmpdir(), 'eh-'))
const q = async (d, sql) => (await d.query(sql)).rows
const sha = async (d, s) => (await q(d, `SELECT encode(sha256(convert_to('${s}', 'UTF8')), 'hex') h`))[0].h
const UID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const F98 = M('20261198_eatery_order_status_slice3.sql')
const F47 = M('20261247_eatery_hours.sql'), F48 = M('20261248_eatery_test_partner_data.sql'), F49 = M('20261249_eatery_order_hours_gate.sql')
const CASES = JSON.parse(readFileSync(fileURLToPath(new URL('../__tests__/fixtures/eatery-hours-cases.json', import.meta.url)), 'utf8'))
const HX = FIXTURE + `
ALTER TABLE public.eatery_partners ADD COLUMN IF NOT EXISTS banner_path text, ADD COLUMN IF NOT EXISTS brand_color text, ADD COLUMN IF NOT EXISTS order_requires_account boolean NOT NULL DEFAULT false;
ALTER TABLE public.eatery_menu_items ADD COLUMN IF NOT EXISTS photo_path text, ADD COLUMN IF NOT EXISTS adult_only boolean NOT NULL DEFAULT false, ADD COLUMN IF NOT EXISTS role text, ADD COLUMN IF NOT EXISTS protein text, ADD COLUMN IF NOT EXISTS spicy boolean, ADD COLUMN IF NOT EXISTS portion text;
CREATE TABLE public.places (id int, name text);
CREATE FUNCTION public.search_content(q text, lat double precision, lng double precision) RETURNS SETOF text LANGUAGE sql AS $f$ SELECT p.name FROM places p WHERE p.name ILIKE q $f$;
`
const PREVIEW_KEY = 'zz-harness-preview-key-not-a-secret'
const TEST_PARTNER = '7b1f2a64-3c5d-4e8a-9f10-5a6c8d2e4b97'
const P = { open: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', closed: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', nul: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  today: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', hidden: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' }
const D24 = Object.fromEntries(['mon','tue','wed','thu','fri','sat','sun'].map(k => [k, { open: '00:00', close: '00:00' }]))
const DNONE = Object.fromEntries(['mon','tue','wed','thu','fri','sat','sun'].map(k => [k, null]))
const canon = (v) => JSON.stringify(v, (k, val) => (val && typeof val === 'object' && !Array.isArray(val)) ? Object.fromEntries(Object.entries(val).sort(([a], [b]) => a < b ? -1 : 1)) : val)
const J = (x) => `'${JSON.stringify(x)}'::jsonb`

const as2 = async (d, who, sql, { preview = false } = {}) => {
  const role = who === 'anon' ? 'anon' : who === 'pg' ? null : 'authenticated'
  const claims = who === 'anon' || who === 'pg' ? ''
    : who.startsWith('guest:') ? JSON.stringify({ sub: UID(who.split(':')[1]), role: 'authenticated', is_anonymous: true })
    : JSON.stringify({ sub: UID(who.split(':')[1]), role: 'authenticated' })
  await d.exec('RESET ROLE;')
  await d.query(`SELECT set_config('request.jwt.claims', $1, false), set_config('request.headers', $2, false)`, [claims, preview ? JSON.stringify({ 'x-ada-preview-key': PREVIEW_KEY }) : ''])
  if (role) await d.exec(`SET ROLE ${role};`)
  try { return { ok: true, rows: (await d.query(sql)).rows } }
  catch (e) { return { ok: false, msg: String(e.message || e).split('\n')[0], code: e.code } }
  finally { await d.exec('RESET ROLE;') }
}
const CHAIN = [F1125, F1132, F1134, F1144, FA, FB, F98]
const build = async (files) => {
  const d = await freshDb(HX)
  for (const f of [...CHAIN, ...files]) { const r = await applyFile(d, f); if (!r.ok) throw new Error(f + ' did not apply: ' + r.msg) }
  return d
}
const seedOrders = async (d) => {
  const ids = Array.from({ length: 40 }, (_, i) => `('${UID(i + 1)}')`).join(',')
  await d.exec(`INSERT INTO auth.users (id) VALUES ${ids} ON CONFLICT DO NOTHING;
    INSERT INTO public.profiles (id, role) SELECT id, 'customer' FROM auth.users ON CONFLICT DO NOTHING;
    UPDATE public.profiles SET role = 'admin' WHERE id = '${UID(9)}';
    INSERT INTO private.preview_key_hashes (hash, label) VALUES ('${await sha(d, PREVIEW_KEY)}', 'harness') ON CONFLICT DO NOTHING;
    INSERT INTO public.order_testers (uid_sha256) VALUES ('${await sha(d, UID(20))}') ON CONFLICT DO NOTHING;`)
  const ins = (id, slug, active, hours) => `INSERT INTO public.eatery_partners (id, slug, name, category, lat, lng, geocode_source, logo_path, menu_verified_on, is_active, order_method, opening_hours)
    VALUES ('${id}', '${slug}', 'Harness ${slug}', 'cafe', 35.1, 33.3, 'partner', '${slug}/logo.png', current_date, ${active}, 'whatsapp', ${hours}) ON CONFLICT DO NOTHING;
    INSERT INTO public.eatery_menu_items (partner_id, section, name, price, currency) VALUES ('${id}', 'zz', 'zz dish', 10, 'TRY');`
  await d.exec([ins(P.open, 'zz-open', true, J(D24)), ins(P.closed, 'zz-closed', true, J(DNONE)), ins(P.nul, 'zz-null', true, 'NULL'),
    ins(P.today, 'zz-today', true, J(D24)), ins(P.hidden, 'zz-hidden-closed', false, J(DNONE))].join('\n'))
}
const itemOf = async (d, p) => (await q(d, `SELECT id FROM public.eatery_menu_items WHERE partner_id = '${p}' ORDER BY id LIMIT 1`))[0].id
let uidN = 0
const order = async (d, partner, who, opts) => {
  const item = await itemOf(d, partner)
  const r = await as2(d, who ?? `user:${10 + (uidN++ % 9)}`, `SELECT public.create_eatery_order('${partner}', '[{"item_id":${item},"qty":1}]'::jsonb) AS r`, opts)
  return r.ok ? 'ok' : `${r.code} ${r.msg}`
}
const openAt = async (d, c) => (await q(d, `SELECT public.eatery_open_at(${J(c.hours)}, ${c.closed_on ? `'${c.closed_on}'::date` : 'NULL'}, '${c.now}'::timestamptz) AS r`))[0].r
const runCases = async (d) => {
  const bads = []
  for (const c of CASES) { const got = await openAt(d, c); if (got !== c.open) bads.push(`${c.name}: got ${got}, want ${c.open}`) }
  return bads
}
const todayNic = async (d) => (await q(d, `SELECT (now() AT TIME ZONE 'Europe/Nicosia')::date::text AS d`))[0].d
const dayShift = async (d, n) => (await q(d, `SELECT ((now() AT TIME ZONE 'Europe/Nicosia')::date + ${n})::text AS d`))[0].d

console.log(`fixture: ${CASES.length} cases`)
t('fixture is a non-trivial array of well-formed cases', [CASES.length >= 60, CASES.every(c => typeof c.name === 'string' && 'hours' in c && 'closed_on' in c && typeof c.now === 'string' && (c.open === true || c.open === false || c.open === null))], [true, true])

// ── 1247: eatery_open_at over the shared fixture ──
console.log('1247: eatery_open_at')
const d47 = await build([F47])
{
  const bads = await runCases(d47)
  t(`every one of ${CASES.length} fixture cases agrees`, bads, [])
  if (bads.length) console.log(bads.map(x => '      ' + x).join('\n'))
  t('hours as a JSON array (JS treats it as closed) -> NULL in SQL (no claim); documented divergence, not in the fixture',
    (await q(d47, `SELECT public.eatery_open_at('[1,2]'::jsonb, NULL, '2026-07-15T09:00:00Z'::timestamptz) AS r`))[0].r, null)
  const dup = await as2(d47, 'user:1', `SELECT public.eatery_open_at(${J(D24)}, NULL, now()) AS r`)
  t('authenticated cannot EXECUTE eatery_open_at (42501); postgres can (positive control)', [dup.ok, dup.code, (await q(d47, `SELECT public.eatery_open_at(${J(D24)}, NULL, now()) AS r`))[0].r], [false, '42501', true])
  const aon = await as2(d47, 'anon', `SELECT public.eatery_open_at(${J(D24)}, NULL, now()) AS r`)
  t('anon cannot EXECUTE eatery_open_at (42501)', [aon.ok, aon.code], [false, '42501'])
  t('1247 applies a SECOND time (re-runnable, in-file proof green)', (await applyFile(d47, F47)).ok, true)
  t('closed_on is date, nullable, no default', (await q(d47, `SELECT data_type, is_nullable, column_default FROM information_schema.columns WHERE table_name = 'eatery_partners' AND column_name = 'closed_on'`))[0], { data_type: 'date', is_nullable: 'YES', column_default: null })
}

// ── 1248: the hidden test kitchen ──
console.log('1248: test partner')
const d48 = await build([F47, F48])
{
  const row = (await q(d48, `SELECT slug, is_active, order_method, adult_only, order_requires_account, phone, whatsapp, opening_hours, closed_on FROM public.eatery_partners WHERE id = '${TEST_PARTNER}'`))[0]
  t('test partner: inactive, whatsapp, 24/7, no number, no closure', [row.slug, row.is_active, row.order_method, row.adult_only, row.order_requires_account, row.phone, row.whatsapp, row.closed_on], ['ada-test-mutfak', false, 'whatsapp', false, false, null, null, null])
  t('test partner hours = 7 days of 00:00-00:00', canon(row.opening_hours), canon(D24))
  t('test partner has 4 items', (await q(d48, `SELECT count(*)::int n FROM public.eatery_menu_items WHERE partner_id = '${TEST_PARTNER}'`))[0].n, 4)
  t('1248 applies a SECOND time (no-op)', [(await applyFile(d48, F48)).ok, (await q(d48, `SELECT count(*)::int n FROM public.eatery_partners WHERE slug = 'ada-test-mutfak'`))[0].n], [true, 1])
}

// ── 1247: the admin RPCs ──
console.log('1247: admin RPCs')
{
  const d = d48
  await seedOrders(d)
  const W = { ...D24, mon: { open: '09:00', close: '22:00' }, tue: null }
  const call = (who, p, h) => as2(d, who, `SELECT public.admin_set_eatery_hours('${p}', ${h}) AS r`)
  const hoursOf = async (p) => (await q(d, `SELECT opening_hours, closed_on::text c, updated_at FROM public.eatery_partners WHERE id = '${p}'`))[0]
  const before = await hoursOf(P.nul)
  const code = (r) => r.ok ? 'ok' : r.msg
  t('anon: 42501', (({ ok, code }) => [ok, code])(await call('anon', P.nul, J(W))), [false, '42501'])
  t('signed-in customer: forbidden', code(await call('user:1', P.nul, J(W))), 'forbidden')
  t('guest: forbidden', code(await call('guest:2', P.nul, J(W))), 'forbidden')
  t('nothing written by the three refusals', JSON.stringify((await hoursOf(P.nul)).opening_hours), JSON.stringify(before.opening_hours))
  const okc = await call('user:9', P.nul, J(W))
  t('admin (positive control): accepted, returns {opening_hours, closed_on}', [okc.ok, okc.ok && canon(okc.rows[0].r.opening_hours), okc.ok && okc.rows[0].r.closed_on], [true, canon(W), null])
  const after = await hoursOf(P.nul)
  t('admin write landed and updated_at moved', [canon(after.opening_hours), after.updated_at > before.updated_at], [canon(W), true])
  const refusals = [
    ['all 7 null -> all_closed', P.nul, J(DNONE), 'all_closed'],
    ['open = close 09:00 -> same_time', P.nul, J({ ...D24, wed: { open: '09:00', close: '09:00' } }), 'same_time'],
    ['NULL hours -> invalid_hours', P.nul, 'NULL', 'invalid_hours'],
    ['not an object -> invalid_hours', P.nul, `'[1]'::jsonb`, 'invalid_hours'],
    ['a missing key (6 keys) -> invalid_hours', P.nul, J(Object.fromEntries(Object.entries(D24).slice(0, 6))), 'invalid_hours'],
    ['an extra key -> invalid_hours', P.nul, J({ ...D24, xyz: null }), 'invalid_hours'],
    ['25:00 -> invalid_hours', P.nul, J({ ...D24, wed: { open: '25:00', close: '10:00' } }), 'invalid_hours'],
    ['9:00 (no zero) -> invalid_hours', P.nul, J({ ...D24, wed: { open: '9:00', close: '10:00' } }), 'invalid_hours'],
    ['a string day -> invalid_hours', P.nul, J({ ...D24, wed: 'open' }), 'invalid_hours'],
    ['an extra key inside a day -> invalid_hours', P.nul, J({ ...D24, wed: { open: '09:00', close: '10:00', x: 1 } }), 'invalid_hours'],
    ['a numeric time -> invalid_hours', P.nul, J({ ...D24, wed: { open: 900, close: '10:00' } }), 'invalid_hours'],
    ['unknown partner -> invalid_partner', 'ffffffff-ffff-4fff-8fff-ffffffffffff', J(W), 'invalid_partner'],
  ]
  for (const [n, p, h, want] of refusals) t(`admin_set_eatery_hours: ${n}`, code(await call('user:9', p, h)), want)
  t('refusals wrote nothing', canon((await hoursOf(P.nul)).opening_hours), canon(W))
  const full = await call('user:9', P.nul, J(D24))
  t('00:00/00:00 on all 7 days accepted (24/7)', [full.ok, canon((await hoursOf(P.nul)).opening_hours)], [true, canon(D24)])
  t('overnight 20:00-04:00 accepted', (await call('user:9', P.nul, J({ ...DNONE, fri: { open: '20:00', close: '04:00' } }))).ok, true)
  await d.exec(`UPDATE public.eatery_partners SET opening_hours = NULL WHERE id = '${P.nul}'`)

  const cl = (who, p, dt) => as2(d, who, `SELECT public.admin_set_eatery_closed_on('${p}', ${dt === null ? 'NULL::date' : `'${dt}'::date`}) AS r`)
  const today = await todayNic(d), yest = await dayShift(d, -1), tom = await dayShift(d, 1)
  t('closed_on: anon 42501', (({ ok, code }) => [ok, code])(await cl('anon', P.today, today)), [false, '42501'])
  t('closed_on: customer forbidden', code(await cl('user:1', P.today, today)), 'forbidden')
  t('closed_on: guest forbidden', code(await cl('guest:2', P.today, today)), 'forbidden')
  t('closed_on: nothing written by the refusals', (await hoursOf(P.today)).c, null)
  t('closed_on yesterday -> invalid_date', code(await cl('user:9', P.today, yest)), 'invalid_date')
  t('closed_on tomorrow -> invalid_date', code(await cl('user:9', P.today, tom)), 'invalid_date')
  t('closed_on unknown partner -> invalid_partner', code(await cl('user:9', 'ffffffff-ffff-4fff-8fff-ffffffffffff', today)), 'invalid_partner')
  const set = await cl('user:9', P.today, today)
  t('closed_on today accepted (admin positive control), returns the date and the hours', [set.ok, set.ok && set.rows[0].r.closed_on, set.ok && canon(set.rows[0].r.opening_hours)], [true, today, canon(D24)])
  t('closed_on stored', (await hoursOf(P.today)).c, today)
  const undo = await cl('user:9', P.today, null)
  t('closed_on NULL undoes it', [undo.ok, (await hoursOf(P.today)).c], [true, null])
  t('table writes are closed to clients: UPDATE opening_hours as authenticated refused, as postgres allowed (positive control)',
    [(await as2(d, 'user:9', `UPDATE public.eatery_partners SET opening_hours = NULL WHERE id = '${P.nul}'`)).code, (await as2(d, 'pg', `UPDATE public.eatery_partners SET opening_hours = NULL WHERE id = '${P.nul}'`)).ok], ['42501', true])
  t('policy set unchanged: exactly the two SELECT policies', (await q(d, `SELECT policyname FROM pg_policies WHERE tablename = 'eatery_partners' ORDER BY 1`)).map(r => r.policyname), ['eatery_partners_select_active', 'eatery_partners_select_preview'])
}

// ── 1249: the gate ──
console.log('1249: the gate')
const gateResults = async (d) => {
  await seedOrders(d)
  await d.exec(`UPDATE public.eatery_partners SET closed_on = (now() AT TIME ZONE 'Europe/Nicosia')::date WHERE id = '${P.today}'`)
  return {
    openOk: await order(d, P.open), closed: await order(d, P.closed), nullHours: await order(d, P.nul), closedToday: await order(d, P.today),
    previewerClosed: await order(d, P.hidden, 'user:11', { preview: true }),
    testerClosed: await order(d, P.closed, 'user:20'),
    guestClosed: await order(d, P.closed, 'guest:12'),
    testKitchenPreviewer: await order(d, TEST_PARTNER, 'user:13', { preview: true }),
    testKitchenPlain: await order(d, TEST_PARTNER, 'user:14'),
  }
}
const WANT_BEFORE = { openOk: 'ok', closed: 'ok', nullHours: 'ok', closedToday: 'ok', previewerClosed: 'ok', testerClosed: 'ok', guestClosed: 'ok', testKitchenPreviewer: 'ok', testKitchenPlain: 'P0001 partner_unavailable' }
const WANT_AFTER = { openOk: 'ok', closed: 'P0001 eatery_closed', nullHours: 'ok', closedToday: 'P0001 eatery_closed', previewerClosed: 'P0001 eatery_closed', testerClosed: 'P0001 eatery_closed',
  guestClosed: 'P0001 eatery_closed', testKitchenPreviewer: 'ok', testKitchenPlain: 'P0001 partner_unavailable' }
{
  const pre = await build([F47, F48])
  t('BEFORE 1249 (no gate yet): a closed restaurant still takes an order (control: the gate is 1249 doing)', await gateResults(pre), WANT_BEFORE)
  const none = await build([])
  const r0 = await applyFile(none, F49); await none.exec('ROLLBACK;').catch(() => {})
  t('1249 REFUSES before 1247 (nothing applied)', [r0.ok, (r0.msg || '').includes('20261247')], [false, true])
  const g = await build([F47, F48, F49])
  t('AFTER 1249: open ok, closed / closed_on today refused for everyone (previewer, tester, guest too), NULL hours ok, 24/7 test kitchen ok at any hour', await gateResults(g), WANT_AFTER)
  t('1249 applies a SECOND time (re-runnable)', (await applyFile(g, F49)).ok, true)
  t('create_eatery_order EXECUTE: authenticated yes, anon no', (await q(g, `SELECT has_function_privilege('authenticated','public.create_eatery_order(uuid,jsonb,text,text)','EXECUTE') a, has_function_privilege('anon','public.create_eatery_order(uuid,jsonb,text,text)','EXECUTE') n`))[0], { a: true, n: false })
  t('refused orders created no row', (await q(g, `SELECT count(*)::int n FROM public.eatery_orders WHERE partner_id IN ('${P.closed}', '${P.today}', '${P.hidden}')`))[0].n, 0)
}

// ── RED-FIRST mutants (anchors asserted present; the apply is refused by the in-file proof, or applies and a named check goes red) ──
console.log('mutants (red first)')
const mutantFile = (name, src, pairs) => {
  let text = src
  for (const [from, to] of pairs) {
    const n = text.split(from).length - 1
    if (n < 1) { bad++; console.log(`  ✗ ${name}: anchor ${JSON.stringify(from.slice(0, 70))} not found`); return null }
    text = text.split(from).join(to)
  }
  const p = join(dir, name + '.sql'); writeFileSync(p, text); return p
}
const S47 = readFileSync(F47, 'utf8'), S49 = readFileSync(F49, 'utf8')
const BOUNDARY = ['    RETURN v_min >= v_open AND v_min < v_close;', '    RETURN v_min >= v_open AND v_min <= v_close;']
const NEUT = ["RAISE EXCEPTION 'eatery_open_at behaviour:", "RAISE NOTICE 'eatery_open_at behaviour:"]
{
  const m = mutantFile('boundary_in_file', S47, [BOUNDARY])
  if (m) { const d = await build([]); const r = await applyFile(d, m); t('mutant: close boundary flipped to <= : the in-file proof REFUSES the apply', [r.ok, (r.msg || '').includes('eatery_open_at behaviour')], [false, true]) }
  const m2 = mutantFile('boundary_neut', S47, [BOUNDARY, NEUT])
  if (m2) { const d = await build([m2]); const bads = await runCases(d); t('mutant: boundary flipped, in-file proof neutralised: the fixture goes RED', [bads.length > 0, bads.some(x => x.includes('exactly at close') || x.includes('at close'))], [true, true]); console.log(`      (${bads.length} fixture cases red, e.g. ${bads[0]})`) }
  const m3 = mutantFile('closure_neut', S47, [['      RETURN false;\n    END IF;\n    v_open', '      RETURN true;\n    END IF;\n    v_open'], NEUT])
  if (m3) { const d = await build([m3]); const bads = await runCases(d); t('mutant: closed_on today no longer closes, in-file proof neutralised: the fixture goes RED', bads.length > 0, true); console.log(`      (${bads.length} fixture cases red)`) }
  const m4a = mutantFile('tz_in_file', S47, [["p_now AT TIME ZONE 'Europe/Nicosia'", "p_now AT TIME ZONE 'UTC'"]])
  if (m4a) { const d = await build([]); const r = await applyFile(d, m4a); t('mutant: UTC instead of Europe/Nicosia: the in-file proof REFUSES the apply', [r.ok, (r.msg || '').includes('Europe/Nicosia')], [false, true]) }
  const m4 = mutantFile('tz_neut', S47, [["v_local := p_now AT TIME ZONE 'Europe/Nicosia';", "v_local := p_now AT TIME ZONE 'Etc/GMT-2'; -- Europe/Nicosia"], NEUT])
  if (m4) { const d = await build([m4]); const bads = await runCases(d); t('mutant: a fixed UTC+2 instead of Europe/Nicosia (no summer time), in-file proof neutralised: the fixture goes RED', bads.length > 0, true); console.log(`      (${bads.length} fixture cases red)`) }
  const g1 = mutantFile('gate_removed', S49, [['IS NOT DISTINCT FROM false THEN\n    RAISE EXCEPTION USING ERRCODE = \'P0001\', MESSAGE = \'eatery_closed\';', 'IS NOT DISTINCT FROM true THEN\n    RAISE EXCEPTION USING ERRCODE = \'P0001\', MESSAGE = \'eatery_closed\';']])
  if (g1) { const d = await build([F47, F48]); const r = await applyFile(d, g1); t('mutant: gate inverted: the in-file post-state REFUSES the apply', [r.ok, (r.msg || '').includes('eatery_closed')], [false, true]) }
  const COND = 'v_partner.closed_on, now()) IS NOT DISTINCT FROM false THEN'
  const g2 = mutantFile('gate_bypass_tests', S49, [[COND, 'v_partner.closed_on, now()) IS NOT DISTINCT FROM false AND NOT v_test THEN']])
  if (g2) { const d = await build([F47, F48, g2]); const res = await gateResults(d)
    t('mutant: gate skipped for test orders (body + proof edited together): the previewer / tester checks go RED, the plain ones stay green',
      [res.previewerClosed, res.testerClosed, res.closed], ['ok', 'ok', 'P0001 eatery_closed']) }
  const g3 = mutantFile('gate_null_closed', S49, [[COND, 'v_partner.closed_on, now()) IS DISTINCT FROM true THEN']])
  if (g3) { const d = await build([F47, F48, g3]); const res = await gateResults(d); t('mutant: NULL hours treated as closed (body + proof edited together): the NULL-hours check goes RED (refused), the open one stays green', [res.nullHours, res.openOk], ['P0001 eatery_closed', 'ok']) }
}


// ── verify_schema.sql tokens (1247 / 1248 / 1249) ──
{
  const VS = readFileSync(fileURLToPath(new URL('../supabase/verify_schema.sql', import.meta.url)), 'utf8')
  const sl = (a, b) => { const i = VS.indexOf(a), j = VS.indexOf(b); if (i < 0 || j < i) throw new Error('verify_schema anchors missing: ' + a); return VS.slice(i, j + b.length) }
  const TOK = `SELECT migration, object, ok FROM (SELECT ''::text migration, ''::text object, false ok WHERE false\n${sl('-- 1247-BEGIN', '-- 1249-END')}\n) z`
  const tokens = async (d) => { try { return { rows: (await d.query(TOK)).rows } } catch (e) { return { err: e.message.split('\n')[0] } } }
  const sum = (r) => r.err ? 'ERROR ' + r.err : `${r.rows.length} rows, ${r.rows.filter(x => x.ok === true).length} true`
  const d0 = await build([])
  const r0 = await tokens(d0)
  t('tokens before 1247: never error; 1247/1248 red (not applied), the 1249 token green (ledger-aware pending)',
    r0.err ? r0.err : [r0.rows.length, r0.rows.filter(x => x.migration.startsWith('20261249')).map(x => x.ok), r0.rows.filter(x => !x.migration.startsWith('20261249')).every(x => x.ok === false)], [6, [true], true])
  const dA = await build([F47, F48])
  const rA = await tokens(dA)
  t('tokens after 1247 + 1248 (run A): ALL green, so run A\'s QUERY 1 passes with 1249 still pending', sum(rA), '6 rows, 6 true')
  if (rA.rows) console.log(rA.rows.map(x => `      ${x.ok ? 'true ' : 'FALSE'} ${x.migration}  ${x.object.slice(0, 70)}`).join('\n'))
  const dB = await build([F47, F48, F49])
  t('tokens after 1249 (run B): ALL green', sum(await tokens(dB)), '6 rows, 6 true')
  // 1144 token: the two exact select strings (1198 body / 1249 body), checked against the pg_get_functiondef rendering
  const S1198 = 'p.adult_only, p.order_method INTO v_partner', S1249 = 'p.adult_only, p.order_method, p.opening_hours, p.closed_on INTO v_partner'
  t('the 1144 token carries both exact strings, and no loosened %…% pattern', [VS.includes(`LIKE '%${S1198}%'`), VS.includes(`LIKE '%${S1249}%'`), VS.includes("p.order_method%INTO v_partner")], [true, true, false])
  const has = async (d, str) => (await q(d, `SELECT position('${str}' IN pg_get_functiondef(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)')))>0 AS m`))[0].m
  t('rendering: the 1198 body holds the 1198 string on ONE line, the 1249 body the 1249 string on ONE line', [await has(dA, S1198), await has(dB, S1249)], [true, true])
  const sl1144 = () => { const a = VS.indexOf("UNION ALL SELECT '20261144_eatery_order_method','create_eatery_order body"); const b = VS.indexOf('UNION ALL SELECT', a + 10); return VS.slice(a, b) }
  const t1144 = async (d) => { try { return (await d.query(`SELECT ok FROM (SELECT ''::text m, ''::text o, false ok WHERE false\n${sl1144()}\n) z`)).rows.map(x => x.ok) } catch (e) { return 'ERROR ' + e.message.split('\n')[0] } }
  t('1144 token: green on the 1198 body (run A) and on the 1249 body (run B)', [await t1144(dA), await t1144(dB)], [[true], [true]])
  const redef = async (d, pairs) => {
    let def = (await q(d, `SELECT pg_get_functiondef(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)')) AS f`))[0].f
    for (const [from, to] of pairs) { if (!def.includes(from)) { bad++; console.log(`  ✗ redef anchor not found: ${JSON.stringify(from.slice(0, 80))}`); return false } def = def.split(from).join(to) }
    await d.exec(def); return true
  }
  const dX = await build([F47, F48, F49]); await dX.exec(`INSERT INTO public.schema_migrations_applied (filename, checksum) VALUES ('20261249_eatery_order_hours_gate.sql', 'x') ON CONFLICT DO NOTHING`)
  const gate = async (d) => { const r = await tokens(d); return r.err ? r.err : [r.rows.filter(x => x.migration.startsWith('20261249')).map(x => x.ok), r.rows.filter(x => !x.migration.startsWith('20261249')).every(x => x.ok)] }
  t('1249 token with the ledger row present and the real 1249 body: green', await gate(dX), [[true], true])
  const NS = "MESSAGE = 'order_not_supported';\n  END IF;"
  const mut = async (label, pairs, anchor) => {
    const d = await build([F47, F48, F49]); await d.exec(`INSERT INTO public.schema_migrations_applied (filename, checksum) VALUES ('20261249_eatery_order_hours_gate.sql', 'x') ON CONFLICT DO NOTHING`)
    if (await redef(d, pairs)) t(`mutant (anchor broken: ${anchor}): ${label}: the 1249 token goes RED`, await gate(d), [[false], true])
  }
  await mut('previewer clause between the two raises', [[NS, NS + '\n  IF public.is_previewer() THEN NULL; END IF;']], "inserted is_previewer() after the order_not_supported END IF")
  await mut('order-tester clause between the two raises', [[NS, NS + '\n  IF public.is_order_tester(v_uid) THEN NULL; END IF;']], "inserted is_order_tester( after the order_not_supported END IF")
  await mut('v_test clause between the two raises', [[NS, NS + '\n  IF v_test THEN NULL; END IF;']], "inserted v_test after the order_not_supported END IF")
  await mut('gate raise errcode changed (loose anchors would still pass)', [["ERRCODE = 'P0001', MESSAGE = 'eatery_closed'", "ERRCODE = 'P0002', MESSAGE = 'eatery_closed'"]], "RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'eatery_closed' (gate sequence)")
  await mut('gate bypass for test orders', [['closed_on, now()) IS NOT DISTINCT FROM false THEN', 'closed_on, now()) IS NOT DISTINCT FROM false AND NOT v_test THEN']], "the IF public.eatery_open_at(...) IS NOT DISTINCT FROM false THEN line")
  // 1144 token: neither exact string present while the old loosened pattern would still match
  const d44 = await build([F47, F48, F49])
  if (await redef(d44, [[S1249, 'p.adult_only, p.order_method, p.closed_on INTO v_partner']])) {
    t(`mutant (anchor broken: ${S1249}): the 1144 token goes RED (the loosened pattern would still have matched: ${(await q(d44, `SELECT pg_get_functiondef(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)')) LIKE '%p.adult_only, p.order_method%INTO v_partner%' AS m`))[0].m})`, await t1144(d44), [false])
  }
  // The preview policy is guarded BY NAME by the 1119 token (20261271 retired the total policy count on purpose, so the 1247 token no longer
  // sees a swap). Picked by migration id + object label, never by position.
  const pol = async (d) => (await q(d, `SELECT array_agg(policyname::text ORDER BY policyname) AS a FROM pg_policies WHERE schemaname='public' AND tablename='eatery_partners'`))[0].a
  const dP = await build([F47, F48])
  const t1119 = VS.split(/\n(?=    UNION ALL SELECT ')/).filter(x => x.startsWith("    UNION ALL SELECT '1119_eatery_preview_read','eatery_partners: eatery_partners_select_preview"))
  t('positive control: exactly one 1119 eatery_partners preview-policy token found in verify_schema', t1119.length, 1)
  await dP.exec(`INSERT INTO public.schema_migrations_applied (filename, checksum) VALUES ('20261120_eatery_preview_key.sql', 'x') ON CONFLICT DO NOTHING`) // prod has the 1120 row; the token accepts the 1120 roles only then
  const p1119 = async (d) => { try { return (await d.query(`SELECT ok FROM (SELECT ''::text migration, ''::text object, false ok WHERE false\n${t1119[0]}\n) z`)).rows.map(x => x.ok) } catch (e) { return 'ERROR ' + e.message.split('\n')[0] } }
  console.log(`      eatery_partners policies: ${JSON.stringify(await pol(dP))}`)
  t('1119 preview-policy token: green with exactly [eatery_partners_select_active, eatery_partners_select_preview]', [await pol(dP), await p1119(dP)], [['eatery_partners_select_active', 'eatery_partners_select_preview'], [true]])
  await dP.exec(`DROP POLICY eatery_partners_select_preview ON public.eatery_partners; CREATE POLICY eatery_partners_select_other ON public.eatery_partners FOR SELECT USING (true)`)
  t('mutant (anchor broken: policy eatery_partners_select_preview swapped for eatery_partners_select_other): the 1119 preview-policy token goes RED', [await pol(dP), await p1119(dP)], [['eatery_partners_select_active', 'eatery_partners_select_other'], [false]])
  // red-first: ledger row present, body lacks the check
  const dM = await build([F47, F48])
  await dM.exec(`INSERT INTO public.schema_migrations_applied (filename, checksum) VALUES ('20261249_eatery_order_hours_gate.sql', 'x') ON CONFLICT DO NOTHING`)
  const rM = await tokens(dM)
  t('mutant: 1249 ledger row present but the body lacks the check: the 1249 token goes RED (others stay green)',
    rM.err ? rM.err : [rM.rows.filter(x => x.migration.startsWith('20261249')).map(x => x.ok), rM.rows.filter(x => !x.migration.startsWith('20261249')).every(x => x.ok)], [[false], true])
  // red-first: 1248 row broken (partner activated)
  await dA.exec(`UPDATE public.eatery_partners SET adult_only = true WHERE slug = 'ada-test-mutfak'`)
  const rI = await tokens(dA)
  t('mutant: the test kitchen made adult-only: the 1248 token goes RED', rI.err ? rI.err : rI.rows.filter(x => x.migration.startsWith('20261248')).map(x => x.ok), [false])
  // red-first: client EXECUTE on eatery_open_at
  await dB.exec(`GRANT EXECUTE ON FUNCTION public.eatery_open_at(jsonb,date,timestamptz) TO authenticated`)
  const rG = await tokens(dB)
  t('mutant: authenticated granted EXECUTE on eatery_open_at: the 1247 token goes RED', rG.err ? rG.err : rG.rows.filter(x => x.object.startsWith('eatery_open_at')).map(x => x.ok), [false])
}

console.log(bad ? `\n${bad} FAILED` : '\nall green')
process.exit(bad ? 1 : 0)
