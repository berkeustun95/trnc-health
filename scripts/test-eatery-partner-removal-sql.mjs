// 20261327 (remove one never-launched eatery partner), its companion count and its read-only probe, on the PGlite harness
// (PostgreSQL 18; prod is older — see supabase/CLAUDE.md). Fixture: the real eatery chain, the partner's own seed files
// (found by numeric prefix), the real 20261193 / 20261194 / 20261271, the real private.admin_audit of 20261270 and stubs
// for the other partner tables 20261271 reads (sliced from its test). The partner is only ever picked by what it is.
// NOT evidence of: concurrency (PGlite has one connection), how the Management API returns a request, or the live catalog.
// Failure output can reach a public log: it prints counts and fixed messages, never rows. Run by hand:
//
//   node scripts/test-eatery-partner-removal-sql.mjs
import { fileURLToPath } from 'node:url'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, basename } from 'node:path'
import { applyFile } from './migration-harness.mjs'
import { eateryChain, activateCrunchy, apply, read } from './lib/eatery-sql-chain.mjs'
import { wrapPrecount, readPrecount, PRECOUNT_REQUIRED } from './lib/migration-precount.mjs'

const rel = p => fileURLToPath(new URL(p, import.meta.url))
const FILE = rel('../supabase/migrations/20261327_eatery_partner_removal.sql')
const NAME = basename(FILE)
const SQL = readFileSync(FILE, 'utf8')
const COMPANION = readFileSync(rel(`../supabase/migration_precounts/${NAME}`), 'utf8')
const PROBE = readFileSync(rel('../supabase/readonly/eatery_partner_removal_check.sql'), 'utf8')

let bad = 0
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) bad++
  console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : `  — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`)
}
const q = async (d, sql) => (await d.query(sql)).rows
const one = async (d, sql) => Object.values((await q(d, sql))[0])[0]
const dir = mkdtempSync(join(tmpdir(), 'pr-'))

const cut = (text, from, to) => {
  const a = text.indexOf(from), b = text.indexOf(to, a)
  if (a < 0 || b < a) throw new Error(`fixture anchors missing: ${from.slice(0, 40)}`)
  return text.slice(a, b)
}
const SWITCH = readFileSync(rel('./test-admin-partner-switch-sql.mjs'), 'utf8')
const STATUS = readFileSync(rel('./test-eatery-order-status-sql.mjs'), 'utf8')
const STUBS = cut(STATUS, 'ALTER TABLE public.profiles ADD COLUMN role', '`\nconst ACTS12')
const OTHER_PARTNERS = `
ALTER TABLE auth.users ADD COLUMN email text, ADD COLUMN is_anonymous boolean NOT NULL DEFAULT false;
${cut(SWITCH, 'CREATE TABLE public.dealers', '-- search: INVOKER')}
${cut(SWITCH, '-- search: INVOKER', '-- column-level grants only')}
${cut(read('20261270'), 'CREATE TABLE private.admin_audit', 'ALTER TABLE private.admin_audit')}
REVOKE ALL ON private.admin_audit FROM PUBLIC, anon, authenticated, service_role;
`
const ADMIN = '00000000-0000-4000-8000-00000000000a', CUST = '00000000-0000-4000-8000-00000000000c'
const TARGET = `(SELECT id FROM public.eatery_partners WHERE order_method = 'website')`
const CRUNCHY = `(SELECT id FROM public.eatery_partners WHERE slug = 'crunchy-express')`
const OTHER = '33333333-3333-4333-8333-333333333333'

console.log('fixture: the real chain up to 20261271')
const base = await eateryChain({ extraSeed: STUBS })
await activateCrunchy(base)
for (const p of ['20261158', '20261159', '20261160', '20261193', '20261194', '20261197']) await apply(base, p)
await base.exec(OTHER_PARTNERS)
await base.exec(`INSERT INTO auth.users (id, is_anonymous) VALUES ('${ADMIN}', false), ('${CUST}', false) ON CONFLICT DO NOTHING;
  INSERT INTO public.profiles (id, role) VALUES ('${ADMIN}', 'admin'), ('${CUST}', 'customer') ON CONFLICT (id) DO UPDATE SET role = excluded.role;`)
await apply(base, '20261271')
await base.exec(`
  INSERT INTO public.eatery_partners (id, slug, name, category, lat, lng, geocode_source, logo_path, menu_verified_on, is_active, order_method)
    VALUES ('${OTHER}', 'zz-other', 'Other Grill', 'cafe', 35.1, 33.3, 'partner', 'zz-other/logo.png', current_date, true, 'whatsapp');
  INSERT INTO public.eatery_menu_items (partner_id, section, name) SELECT '${OTHER}', 's', 'dish ' || g FROM generate_series(1, 7) g;
  INSERT INTO public.contact_events (module, entity_id, action) SELECT 'eatery', ${TARGET}, 'call' FROM generate_series(1, 3);
  INSERT INTO public.contact_events (module, entity_id, action) SELECT 'eatery', ${CRUNCHY}, 'call' FROM generate_series(1, 2);
  INSERT INTO public.contact_events (module, entity_id, action) VALUES ('eatery', gen_random_uuid(), 'call');
  INSERT INTO public.contact_events (module, entity_id, action) SELECT 'towing', ${TARGET}, 'call';
  INSERT INTO private.partner_off (kind, ref, off, off_since) SELECT 'eatery', id::text, true, now() FROM public.eatery_partners WHERE order_method = 'website';
  INSERT INTO private.partner_off (kind, ref, off, off_since) VALUES ('eatery', '${OTHER}', true, now());
  INSERT INTO private.admin_audit (action, target_kind, target_ref) SELECT 'partner_off', 'partner', 'eatery:' || id::text FROM public.eatery_partners WHERE order_method = 'website';
  INSERT INTO private.admin_audit (action, target_kind, target_ref) VALUES ('partner_off', 'partner', 'eatery:${OTHER}');
  INSERT INTO private.eatery_partner_pins (scope, partner_id, salt, pin_sha256) SELECT 'partner', ${TARGET}, repeat('s', 32), repeat('a', 64);
  INSERT INTO private.eatery_partner_devices (scope, partner_id, token_sha256) SELECT 'partner', ${TARGET}, repeat('b', 64);
  INSERT INTO public.eatery_item_options (item_id, kind, label_i18n, message_tr)
    SELECT (SELECT min(id) FROM public.eatery_menu_items WHERE partner_id = '${OTHER}'), 'remove',
      jsonb_object_agg(l, 'x'), 'x' FROM unnest(ARRAY['English','Turkish','Arabic','Russian','Greek','French','Spanish','German','Persian']) l;
  INSERT INTO private.eatery_pin_resets (scope, partner_id, admin_id) SELECT 'partner', ${TARGET}, '${ADMIN}';
  INSERT INTO public.eatery_photos (partner_id, kind, storage_path) SELECT ${TARGET}, 'gallery', 'zz/g.jpg';
`)
// One clone at a time: each is a whole database in memory.
let last
const clone = async (prep) => { await last?.close(); const d = last = await base.clone(); if (prep) await d.exec(prep); return d }

console.log('what reaches the rows (read from the catalog, not remembered)')
{
  const fks = await q(base, `SELECT conrelid::regclass::text AS child, confrelid::regclass::text AS parent, confdeltype AS del FROM pg_constraint
    WHERE contype = 'f' AND confrelid IN ('public.eatery_partners'::regclass, 'public.eatery_menu_items'::regclass, 'public.eatery_orders'::regclass,
      'public.eatery_item_options'::regclass, 'public.eatery_photos'::regclass, 'public.contact_events'::regclass) ORDER BY 1, 2`)
  for (const f of fks) console.log(`      FK ${f.child} -> ${f.parent} on delete ${f.del}`)
  t('7 foreign keys reach them, every one ON DELETE CASCADE', [fks.length, fks.filter(f => f.del !== 'c').length], [7, 0])
  const trg = await q(base, `SELECT tgrelid::regclass::text AS tbl, tgname FROM pg_trigger WHERE NOT tgisinternal AND (tgtype & 8) <> 0
    AND tgrelid IN (SELECT conrelid FROM pg_constraint WHERE contype = 'f' AND confrelid IN ('public.eatery_partners'::regclass, 'public.eatery_menu_items'::regclass, 'public.eatery_orders'::regclass)
                    UNION SELECT unnest(ARRAY['public.eatery_partners'::regclass, 'public.contact_events'::regclass, 'private.partner_off'::regclass]::oid[])) ORDER BY 1, 2`)
  t('no trigger fires on DELETE on any of them', trg, [])
  const rules = await q(base, `SELECT tablename FROM pg_rules WHERE tablename LIKE 'eatery%' OR tablename IN ('contact_events', 'partner_off')`)
  t('no rule on them', rules, [])
  const loose = await q(base, `SELECT c.oid::regclass::text AS tbl FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE a.attname = 'partner_id' AND c.relkind = 'r' AND n.nspname IN ('public', 'private') AND NOT a.attisdropped
      AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conrelid = c.oid AND k.contype = 'f' AND a.attnum = ANY (k.conkey)) ORDER BY 1`)
  for (const l of loose) console.log(`      partner_id with no FK: ${l.tbl} (${await one(base, `SELECT count(*)::int FROM ${l.tbl} WHERE partner_id = ${TARGET}`)} row(s) for this partner)`)
  t('partner_id columns without an FK: the PIN attempt / reset logs only', loose.map(l => l.tbl), ['private.eatery_pin_attempts', 'private.eatery_pin_resets'])
}

const sig = text => cut(text, '-- signature:begin\n', '-- signature:end')
t('the companion and the migration use the same signature', sig(COMPANION), sig(SQL))
t('the migration carries the precount marker', PRECOUNT_REQUIRED.test(SQL), true)

const wrapped = wrapPrecount(COMPANION)
const count = async d => { try { return readPrecount((await d.exec(wrapped)).map(r => r.rows)) } finally { await d.exec('ROLLBACK').catch(() => {}) } }
const snapshot = async d => (await q(d, `SELECT md5(concat_ws('|',
  (SELECT string_agg(to_jsonb(p)::text, ',' ORDER BY p.id) FROM public.eatery_partners p),
  (SELECT string_agg(to_jsonb(i)::text, ',' ORDER BY i.id) FROM public.eatery_menu_items i),
  (SELECT string_agg(to_jsonb(c)::text, ',' ORDER BY c.id) FROM public.contact_events c),
  (SELECT string_agg(to_jsonb(o)::text, ',' ORDER BY o.kind, o.ref) FROM private.partner_off o),
  (SELECT string_agg(to_jsonb(a)::text, ',' ORDER BY a.id) FROM private.admin_audit a))) AS m`))[0].m
const others = async d => (await q(d, `SELECT p.id::text AS id, p.is_active, (SELECT count(*)::int FROM public.eatery_menu_items i WHERE i.partner_id = p.id) AS n
  FROM public.eatery_partners p WHERE p.order_method IS DISTINCT FROM 'website' ORDER BY p.id`))
const probe = async d => (await q(d, PROBE)).map(r => [r.what, r.partner, r.is_active, r.n === null ? null : Number(r.n)])
const line = (rows, what) => rows.find(r => r[0].startsWith(what))[3]

console.log('the real file')
{
  const d = await clone()
  t('companion before: one match, no order, 3 taps, 1 audit row, 1 switch row', await count(d), { matches: 1, orders: 0, tap_counters: 3, admin_audit_rows: 1, partner_off_rows: 1 })
  const before = await probe(d), o0 = await others(d)
  const targetId = await one(d, `SELECT ${TARGET}::text`)
  t('probe before: 1 website partner, 83 items, 3 taps, 1 unmatched', ['website partners', 'menu items', 'tap counters of', 'eatery tap counters matching'].map(w => line(before, w)), [1, 83, 3, 1])
  t('applies', await applyFile(d, FILE), { ok: true, msg: null })
  const after = await probe(d)
  t('probe after: 0 website partners, 0 items, 0 taps, the unmatched count unchanged', ['website partners', 'menu items', 'tap counters of', 'eatery tap counters matching'].map(w => line(after, w)), [0, 0, 0, 1])
  t('probe after: the other partner lines are identical', after.filter(r => r[0].startsWith('partner:')), before.filter(r => r[0].startsWith('partner:') && r[3] !== 83))
  t('other partners and their item counts unchanged (2 of them)', [await others(d), o0.length], [o0, 2])
  t('nothing of it is left (items, options, photos, taps, switch, pins, devices)', await q(d, `SELECT
    (SELECT count(*)::int FROM public.eatery_partners WHERE id = '${targetId}') AS p, (SELECT count(*)::int FROM public.eatery_menu_items WHERE partner_id = '${targetId}') AS i,
    (SELECT count(*)::int FROM public.eatery_item_options) AS o, (SELECT count(*)::int FROM public.eatery_photos WHERE partner_id = '${targetId}') AS f,
    (SELECT count(*)::int FROM public.contact_events WHERE module = 'eatery' AND entity_id = '${targetId}') AS t,
    (SELECT count(*)::int FROM private.partner_off WHERE ref = '${targetId}') AS s,
    (SELECT count(*)::int FROM private.eatery_partner_pins WHERE partner_id = '${targetId}') AS pins, (SELECT count(*)::int FROM private.eatery_partner_devices) AS dev`), [{ p: 0, i: 0, o: 1, f: 0, t: 0, s: 0, pins: 0, dev: 0 }])
  t('kept: its admin_audit row, a towing tap with the same id, the other switch row', await q(d, `SELECT (SELECT count(*)::int FROM private.admin_audit WHERE target_ref = 'eatery:${targetId}') AS a,
    (SELECT count(*)::int FROM public.contact_events WHERE module = 'towing' AND entity_id = '${targetId}') AS t, (SELECT count(*)::int FROM private.partner_off) AS s`), [{ a: 1, t: 1, s: 1 }])
  t('its PIN reset log row is left (a record, no FK)', await one(d, `SELECT count(*)::int FROM private.eatery_pin_resets WHERE partner_id = '${targetId}'`), 1)
  t('ledger row written', await one(d, `SELECT count(*)::int FROM public.schema_migrations_applied WHERE filename = '${NAME}'`), 1)
  const s1 = await snapshot(d)
  t('re-apply with its ledger row: a clean no-op', [await applyFile(d, FILE), await snapshot(d) === s1], [{ ok: true, msg: null }, true])
  await d.exec(`DELETE FROM public.schema_migrations_applied WHERE filename = '${NAME}'`)
  t('forced again without the ledger row (no match left): refused', (await applyFile(d, FILE)).msg, 'eatery partner removal: the signature does not match exactly one partner. Nothing applied; stop and ask Berke.')
  await d.exec('ROLLBACK').catch(() => {})

  console.log('verify_schema.sql after the removal')
  const VS = readFileSync(rel('../supabase/verify_schema.sql'), 'utf8')
  t('the two seed tokens that need the row are gone', (VS.match(/SELECT '(20261158|20261160)_/g) || []).length, 0)
  const own = cut(VS, '    -- ── 1157: order_method', '    -- ── 1144: eatery_partners.order_method').split(/\n(?=    (?:UNION ALL SELECT '|-- ── ))/)
    .filter(p => /^    UNION ALL SELECT '(20261157|20261159)_/.test(p))
  t('the five 1157 / 1159 tokens stay, all true', (await q(d, `SELECT x.ok FROM (SELECT ''::text, ''::text, true WHERE false\n${own.join('\n')}\n) x(t, c, ok)`)).map(r => r.ok), [true, true, true, true, true])
}

console.log('the cases that must be refused (and nothing changes)')
const NOMATCH = 'the signature does not match exactly one partner'
// The switch trigger refuses orders for a switched-off partner, so the fixture order comes with the switch row lifted.
const ORDER = `DELETE FROM private.partner_off WHERE ref = ${TARGET}::text;
  INSERT INTO public.eatery_orders (code, partner_id, lines, total, currency, created_by) SELECT '23456789', ${TARGET}, '[{"item_id":1,"name":"x","qty":1,"unit_price":1}]'::jsonb, 1, 'TRY', '${CUST}'`
const TWIN = `INSERT INTO public.eatery_partners (id, slug, name, category, lat, lng, geocode_source, menu_verified_on, is_active, order_method)
    SELECT '44444444-4444-4444-8444-444444444444', 'zz-twin', 'Twin', category, lat, lng, geocode_source, menu_verified_on, false, order_method FROM public.eatery_partners WHERE id = ${TARGET};
  INSERT INTO public.eatery_menu_items (partner_id, section, name) SELECT '44444444-4444-4444-8444-444444444444', 's', 'dish ' || g FROM generate_series(1, 83) g`
const CASES = [
  ['an order exists', ORDER, 'the partner has an order', { matches: 1, orders: 1 }],
  ['the partner is switched on', `UPDATE public.eatery_partners SET address = 'x street 1', logo_path = slug || '/logo.png', is_active = true WHERE order_method = 'website'`, NOMATCH, { matches: 0, orders: 0 }],
  ['two partners match', TWIN, NOMATCH, { matches: 2, orders: 0 }],
  ['82 menu items', `DELETE FROM public.eatery_menu_items WHERE id = (SELECT max(id) FROM public.eatery_menu_items WHERE partner_id = ${TARGET})`, NOMATCH, { matches: 0, orders: 0 }],
  ['84 menu items', `INSERT INTO public.eatery_menu_items (partner_id, section, name) SELECT ${TARGET}, 's', 'one more'`, NOMATCH, { matches: 0, orders: 0 }],
  ['no such partner', `DELETE FROM public.eatery_partners WHERE order_method = 'website'`, NOMATCH, { matches: 0, orders: 0 }],
]
const SECRET = await one(base, `SELECT string_agg(id::text || '|' || slug || '|' || name, '|') FROM public.eatery_partners WHERE order_method = 'website'`)
const leaks = msg => SECRET.split('|').some(s => (msg || '').toLowerCase().includes(s.toLowerCase()))
for (const [name, prep, want, pc] of CASES) {
  const d = await clone(prep)
  const c = await count(d)
  t(`${name}: companion says matches ${pc.matches}, orders ${pc.orders}`, { matches: c.matches, orders: c.orders }, pc)
  const s0 = await snapshot(d)
  const r = await applyFile(d, FILE)
  await d.exec('ROLLBACK').catch(() => {})
  t(`${name}: refused with "${want}", no name/slug/id in it, nothing changed`, [r.ok, (r.msg || '').includes(want), leaks(r.msg), await snapshot(d) === s0], [false, true, false, true])
}
{
  const d = await clone(`CREATE FUNCTION public.zz_boom() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'leak %', OLD.id USING ERRCODE = '23503'; END $f$;
    CREATE TRIGGER zz_boom BEFORE DELETE ON public.eatery_partners FOR EACH ROW EXECUTE FUNCTION public.zz_boom()`)
  const r = await applyFile(d, FILE)
  t('a native error carrying the id is replaced by fixed text with the SQLSTATE only', [r.ok, r.msg, leaks(r.msg)], [false, 'eatery partner removal: the delete failed (SQLSTATE 23503). Nothing applied.', false])
}
{
  const d = await clone()
  const run = async sql => { try { await d.exec(sql); return 'ran' } catch (e) { return /read-only transaction/.test(e.message) ? 'refused' : e.message.split('\n')[0] } finally { await d.exec('ROLLBACK').catch(() => {}) } }
  const writes = `WITH x AS (DELETE FROM public.contact_events RETURNING 1) SELECT count(*)::int FROM x`
  t('the companion wrapper refuses a writing CTE', await run(`SET TRANSACTION READ ONLY;\n${writes}`), 'refused')
  t('POSITIVE CONTROL: the same statement writes without READ ONLY', await run(writes), 'ran')
}

const mutated = (name, from, to) => {
  const n = SQL.split(from).length - 1
  if (n !== 1) { bad++; console.log(`  ✗ ${name}: anchor ${JSON.stringify(from.slice(0, 60))} found ${n}x`); return null }
  const p = join(dir, name.replace(/\W+/g, '_') + '.sql'); writeFileSync(p, SQL.replace(from, () => to)); return p
}

console.log('MUTANTS the file itself must refuse')
const DEL = '    DELETE FROM public.eatery_partners WHERE id = v_id;\n'
const extra = sql => [DEL, `${DEL}    ${sql};\n`]
for (const [name, [from, to], want] of [
  ['tap delete dropped', [`    DELETE FROM public.contact_events WHERE module = 'eatery' AND entity_id = v_id;\n`, ''], 'something of the partner is left'],
  ['switch row delete dropped', [`    DELETE FROM private.partner_off WHERE kind = 'eatery' AND ref = v_id::text;\n`, ''], 'something of the partner is left'],
  ['audit rows deleted too', extra(`DELETE FROM private.admin_audit WHERE target_ref = 'eatery:' || v_id::text`), 'admin_audit changed'],
  ['another partner\'s item deleted', extra(`DELETE FROM public.eatery_menu_items WHERE id = (SELECT min(id) FROM public.eatery_menu_items)`), 'something belonging to someone else changed'],
  ['another partner edited', extra(`UPDATE public.eatery_partners SET sort_order = sort_order + 1`), 'something belonging to someone else changed'],
  ['every tap counter deleted', extra(`DELETE FROM public.contact_events`), 'something belonging to someone else changed'],
  ['every switch row deleted', extra(`DELETE FROM private.partner_off`), 'something belonging to someone else changed'],
]) {
  const p = mutated(name, from, to)
  if (!p) continue
  const d = await clone(), s0 = await snapshot(d)
  const r = await applyFile(d, p)
  await d.exec('ROLLBACK').catch(() => {})
  t(`${name}: FAILS with "${want}"`, [r.ok, (r.msg || '').includes(want), await snapshot(d) === s0], [false, true, true])
}

console.log('GUARDS are load-bearing (with the guard removed, the refused case goes through)')
for (const [name, from, to, prep] of [
  ['order check removed', 'IF EXISTS (SELECT 1 FROM public.eatery_orders WHERE partner_id = v_id) THEN', 'IF false THEN', ORDER],
  ['exactly-one check removed', 'IF cardinality(v_ids) IS DISTINCT FROM 1 THEN', 'IF false THEN', TWIN],
  ['is_active dropped from the signature', `p.order_method = 'website' AND p.is_active IS NOT DISTINCT FROM false`, `p.order_method = 'website'`, CASES[1][1]],
  ['item count dropped from the signature', `AND (SELECT count(*) FROM public.eatery_menu_items i WHERE i.partner_id = p.id) = 83`, '', CASES[3][1]],
]) {
  const p = mutated(name, from, to)
  if (!p) continue
  t(`${name}: the file applies`, await applyFile(await clone(prep), p), { ok: true, msg: null })
}
{
  const p = mutated('ledger no-op removed', '    RETURN;\n  END IF;\n\n  v_ids', '  END IF;\n\n  v_ids')
  if (p) {
    const d = await clone()
    await applyFile(d, FILE)
    t('ledger no-op removed: a re-apply is no longer clean', (await applyFile(d, p)).ok, false)
  }
}

if (bad) { console.log(`\n${bad} FAILED`); process.exit(1) }
console.log('\nall green')
process.exit(0) // open PGlite instances keep node alive
