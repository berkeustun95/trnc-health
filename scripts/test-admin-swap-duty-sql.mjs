// 20261288_admin_swap_duty.sql on the PGlite harness (PostgreSQL 18; prod is an older major). By hand, under the suite lock:
//   node scripts/test-admin-swap-duty-sql.mjs
// Evidence of: the gate, every refusal code, the swap itself, the log row, the picker list, coords_missing, that the
// roster policy set is unchanged. NOT evidence of: pharmacy_name_key()'s live body (stubbed as lower(btrim())), live data.
import { fileURLToPath } from 'node:url'
import { freshDb, applyFile, asRole } from './migration-harness.mjs'

const rel = p => fileURLToPath(new URL(p, import.meta.url))
let fail = 0
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  ${ok ? '✓' : '✗'} ${name}: ${JSON.stringify(got)}${ok ? '' : `  WANT ${JSON.stringify(want)}`}`)
}
const ADMIN = '00000000-0000-0000-0000-0000000000a1'
const CUST = '00000000-0000-0000-0000-0000000000c1'

const db = await freshDb(`
CREATE TABLE public.profiles (id uuid PRIMARY KEY, role text);
CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin') $$;
CREATE FUNCTION public.is_anonymous_session() RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  select coalesce((nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'is_anonymous')::boolean, false) $$;
CREATE FUNCTION public.pharmacy_name_key(t text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ select lower(btrim(t)) $$;
CREATE TABLE public.duty_list (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), duty_date date NOT NULL,
  open_from text NOT NULL DEFAULT '08:00', open_until text NOT NULL DEFAULT '00:00', name text NOT NULL, address text, phone text, region text,
  CONSTRAINT duty_list_date_name_unique UNIQUE (duty_date, name));
ALTER TABLE public.duty_list ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Anyone can read duty_list" ON public.duty_list FOR SELECT TO authenticated USING (true);
CREATE TABLE public.pharmacy_coords (name_key text PRIMARY KEY, name text, region text, lat double precision, lng double precision);
INSERT INTO public.profiles VALUES ('${ADMIN}','admin'), ('${CUST}','customer');
INSERT INTO auth.users VALUES ('${ADMIN}'), ('${CUST}');
`)
const q = async (sql) => (await db.query(sql)).rows
const D = '2026-12-14'
await db.exec(`
INSERT INTO public.duty_list (id, duty_date, name, address, phone, region, open_from, open_until) VALUES
 ('11111111-1111-1111-1111-111111111111','${D}','TULIS','tulis addr','111','Lefkoşa','08:00','00:00'),
 ('22222222-2222-2222-2222-222222222222','${D}','OTHER','o addr','222','Lefkoşa','08:00','00:00'),
 ('33333333-3333-3333-3333-333333333333','${D}','KYR ONDAY','k addr','333','Girne','08:00','00:00'),
 ('44444444-4444-4444-4444-444444444444','2026-12-01','AKDENIZ','old addr','oldphone','Lefkoşa','08:00','00:00'),
 ('55555555-5555-5555-5555-555555555555','2026-12-10','AKDENIZ','new addr','newphone','Lefkoşa','08:00','00:00'),
 ('66666666-6666-6666-6666-666666666666','2026-12-11','NOPHONE','x',NULL,'Lefkoşa','08:00','00:00'),
 ('77777777-7777-7777-7777-777777777777','2026-12-11','BLANKPHONE','x','  ','Lefkoşa','08:00','00:00'),
 ('88888888-8888-8888-8888-888888888888','2026-12-11','GIRNEONLY','g addr','999','Girne','08:00','00:00'),
 ('99999999-9999-9999-9999-999999999999','2026-12-09','PINNED','p addr','777','Lefkoşa','08:00','00:00');
INSERT INTO public.pharmacy_coords VALUES ('pinned','PINNED','Lefkoşa',35.1,33.3), ('girneonly','GIRNEONLY','Girne',35.3,33.3),
  ('akdeniz','AKDENIZ','Lefkoşa',NULL,NULL);
`)

console.log('apply')
const ap = await applyFile(db, rel('../supabase/migrations/20261288_admin_swap_duty.sql'))
t('migration applies (assertions inside)', ap, { ok: true, msg: null })

const T = '11111111-1111-1111-1111-111111111111'
const swap = (role, uid, id, name) => asRole(db, role, uid, `select public.admin_swap_duty('${id}', ${name === null ? 'NULL' : `'${name}'`}) as r`)
const code = async (id, name) => { const r = await swap('authenticated', ADMIN, id, name); return r.ok ? r.rows[0].r.error ?? 'OK' : r.msg }

console.log('gate')
t('anon role: no execute', (await swap('anon', null, T, 'AKDENIZ')).msg?.includes('permission denied'), true)
t('customer: not_admin', (await swap('authenticated', CUST, T, 'AKDENIZ')).msg, 'not_admin')
t('no session: not_admin', (await swap('authenticated', null, T, 'AKDENIZ')).msg, 'not_admin')
await db.exec('RESET ROLE'); await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: ADMIN, role: 'authenticated', is_anonymous: true })])
await db.exec('SET ROLE authenticated')
t('admin id but guest claim: not_admin', await db.query(`select public.admin_swap_duty('${T}','AKDENIZ')`).then(() => 'answered', e => e.message), 'not_admin')
await db.exec('RESET ROLE')
t('candidates, customer: not_admin', (await asRole(db, 'authenticated', CUST, `select * from public.admin_duty_swap_candidates('${T}')`)).msg, 'not_admin')
t('nothing changed so far', (await q(`select name from duty_list where id='${T}'`))[0].name, 'TULIS')

console.log('refusals')
t('null name', await code(T, null), 'bad_request')
t('blank name', await code(T, '   '), 'bad_request')
t('unknown id', await code('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'AKDENIZ'), 'not_found')
t('same pharmacy (key match)', await code(T, ' tulis'), 'same_pharmacy')
t('already on duty (other row same day)', await code(T, 'OTHER'), 'already_on_duty')
t('already on duty in another region', await code(T, 'KYR ONDAY'), 'already_on_duty')
t('only in another region', await code(T, 'GIRNEONLY'), 'wrong_region')
t('region row without phone', await code(T, 'NOPHONE'), 'no_roster_phone')
t('region row with blank phone', await code(T, 'BLANKPHONE'), 'no_roster_phone')
t('no such pharmacy', await code(T, 'NOBODY'), 'unknown_pharmacy')
t('refusals wrote nothing', [(await q(`select count(*)::int n from duty_swaps`))[0].n, (await q(`select name from duty_list where id='${T}'`))[0].name], [0, 'TULIS'])

console.log('candidates')
const cand = await asRole(db, 'authenticated', ADMIN, `select * from public.admin_duty_swap_candidates('${T}')`)
t('Lefkoşa phone-bearing names not on duty that day, latest row, with pin flag',
  cand.rows.map(r => [r.name, r.phone, r.last_duty_date.toISOString().slice(0, 10), r.has_coords]),
  [['AKDENIZ', 'newphone', '2026-12-10', false], ['PINNED', '777', '2026-12-09', true]])

console.log('swap')
const before = await q(`select count(*)::int n from duty_list where duty_date='${D}'`)
const ok = await swap('authenticated', ADMIN, T, 'AKDENIZ')
const r = ok.rows[0].r
t('ok, old name, coords_missing (pin has null lat)', [r.ok, r.old_name, r.coords_missing], [true, 'TULIS', true])
t('row: name/address/phone from the LATEST phone row; date, region, hours untouched',
  [r.row.name, r.row.address, r.row.phone, r.row.duty_date, r.row.region, r.row.open_from, r.row.open_until],
  ['AKDENIZ', 'new addr', 'newphone', D, 'Lefkoşa', '08:00', '00:00'])
t('day row count unchanged, other rows untouched',
  [(await q(`select count(*)::int n from duty_list where duty_date='${D}'`))[0].n === before[0].n,
   (await q(`select name, phone from duty_list where id='22222222-2222-2222-2222-222222222222'`))[0]], [true, { name: 'OTHER', phone: '222' }])
const log = await q(`select duty_list_id::text, duty_date::text, region, old_name, old_address, old_phone, new_name, admin_id::text, id::text from duty_swaps`)
t('one log row, correct', [log.length, log[0].duty_list_id, log[0].duty_date, log[0].region, log[0].old_name, log[0].old_address, log[0].old_phone, log[0].new_name, log[0].admin_id, log[0].id === r.swap_id], [1, T, D, 'Lefkoşa', 'TULIS', 'tulis addr', '111', 'AKDENIZ', ADMIN, true])
t('second swap to the same pharmacy is now same_pharmacy', await code(T, 'AKDENIZ'), 'same_pharmacy')
const pin = await swap('authenticated', ADMIN, '22222222-2222-2222-2222-222222222222', 'PINNED')
t('pinned pharmacy: coords_missing false', pin.rows[0].r.coords_missing, false)
const gone = await asRole(db, 'authenticated', ADMIN, `select * from public.admin_duty_swap_candidates('${T}')`)
t('picker now excludes the two names that went on duty', gone.rows.map(x => x.name), [])

console.log('who can read / write what')
t('authenticated cannot UPDATE duty_list directly (0 rows, the original bug, RLS still blocks)',
  (await asRole(db, 'authenticated', ADMIN, `update duty_list set name='X' where id='${T}' returning 1`)).rows, [])
t('authenticated cannot read duty_swaps', (await asRole(db, 'authenticated', ADMIN, 'select * from duty_swaps')).msg?.includes('permission denied'), true)
t('anon cannot read duty_swaps', (await asRole(db, 'anon', null, 'select * from duty_swaps')).msg?.includes('permission denied'), true)
t('service_role can read duty_swaps (positive control)', (await asRole(db, 'service_role', null, 'select count(*)::int n from duty_swaps')).rows[0].n, 2)
t('service_role cannot write duty_swaps', (await asRole(db, 'service_role', null, 'delete from duty_swaps')).msg?.includes('permission denied'), true)
await db.exec(`INSERT INTO public.duty_list (id, duty_date, name, address, phone, region) VALUES
 ('cccccccc-cccc-cccc-cccc-cccccccccccc','2026-12-20','NOREGION A',NULL,NULL,NULL), ('dddddddd-dddd-dddd-dddd-dddddddddddd','2026-12-21','NOREGION B','b','555',NULL)`)
t('a row with no region, address or phone swaps and logs', await code('cccccccc-cccc-cccc-cccc-cccccccccccc', 'NOREGION B'), 'OK')
t('duty_list policy set', await q(`select policyname, cmd from pg_policies where tablename='duty_list'`), [{ policyname: 'Anyone can read duty_list', cmd: 'SELECT' }])
console.log(fail ? `FAIL (${fail})` : 'ALL PASS')
process.exit(fail ? 1 : 0)
