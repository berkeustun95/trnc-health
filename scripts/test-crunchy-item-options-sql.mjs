// 20261135_crunchy_express_item_options.sql and 20261136_crunchy_express_options_owner_answers.sql (data, the owner's answers) against the PGlite harness (PostgreSQL 18; prod is older).
// Fixture: the SAME fixture text as scripts/test-eatery-orders-sql.mjs (sliced, not retyped) + the 20261120 preview-key policies,
// then the REAL 20261116, 20261117, 20261122 (Crunchy's 46-dish menu), 20261125, 20261132 and 20261134 files, then Crunchy made live
// (what 20261127 does; its own gates are tested in test-crunchy-launch-sql.mjs). Proves:
//   apply green + derived counts; a re-apply writes nothing (rows, ids and the identity sequence unchanged);
//   anon reads every row and the app shows exactly the removals (0 extras with a price); an inactive partner is invisible
//   (positive control); the verify_schema token is red before / green after and never errors;
//   RED-FIRST: a renamed dish, a missing dictionary message, a duplicated dish, a partial state, a foreign row and an
//   inactive partner each make the apply FAIL with the readable message (anchor asserted present first).
// 20261136 section: applies on the 1135 state, per-dish before/after, ids kept, re-run writes nothing, red-first mutants. Its verify_schema token is
//   ledger-only since 20261137 (one count, one owner); the row-count token and its red-first probes live in the 20261137 section.
// 20261137 section (bottom): Big Pork's dana bacon extra -> domuz bacon by DELETE + INSERT on the 1136 state; before/after rows, one id replaced,
//   re-run writes nothing, the 1137 token (ledger half since 20261226: red before / green after), red-first mutants.
// 20261296 section (bottom): ADA matched to crunchyexpress.com (32 prices, 50 texts, Kids Box hidden; options untouched).
// 20261320 section (bottom): the options follow the site (nachos cheese 100, 2 hidden, 1 reworded, 1 added); its token owns every option row.
// 20261226 section: free sausage extras on the 3 hot dogs + 2 descriptions, on the 1137 state plus the 20261224 dishes and the
//   20261150 price CHECK (both stood in: their own files are tested in test-crunchy-menu-1122-sql.mjs / test-bidda-*); the 1226 token owns
//   the option counts now (red before / green after / red on each drift, the 1137 probes moved here), refusals, red-first mutants.
// Runs in CI (sql-tests shards); not in pre-push.
//
//   node scripts/test-crunchy-item-options-sql.mjs
import { fileURLToPath } from 'node:url'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { freshDb, applyFile, asRole } from './migration-harness.mjs'

const M = (n) => fileURLToPath(new URL(`../supabase/migrations/${n}`, import.meta.url))
const F1135 = M('20261135_crunchy_express_item_options.sql')
const SQL = readFileSync(F1135, 'utf8')
const F1136 = M('20261136_crunchy_express_options_owner_answers.sql')
const SQL36 = readFileSync(F1136, 'utf8')
const F1137 = M('20261137_crunchy_express_bigpork_pork_bacon.sql')
const SQL37 = readFileSync(F1137, 'utf8')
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
const FIXTURE = BASE + '\n' + PRIOR.slice(s0, s1)
const POLICIES = KEY.slice(pa, pb)
const CID0 = 'bb9dad05-6bb0-4c1c-90fb-cb0a4ad68434'
const PHOTOS = `UPDATE public.eatery_menu_items SET photo_path = 'crunchy/dish-' || id || '.jpg' WHERE id IN (SELECT id FROM public.eatery_menu_items WHERE partner_id = '${CID0}' ORDER BY id LIMIT 16)`
const CID = 'bb9dad05-6bb0-4c1c-90fb-cb0a4ad68434'
const PRE1 = ['20261116_eatery_dish_photos.sql', '20261117_crunchy_express_data.sql'].map(M)
const PRE = [ '20261122_crunchy_express_menu_1020.sql', '20261125_eatery_orders.sql',
  '20261132_eatery_orders_is_test.sql', '20261134_eatery_item_options.sql'].map(M)

let bad = 0
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) bad++
  console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : `  — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`)
}
const q = async (d, sql) => (await d.query(sql)).rows
const dir = mkdtempSync(join(tmpdir(), 'cio-'))

// The fixture state: everything before 1135, Crunchy live. `active:false` leaves it inactive (positive control).
const prepared = async ({ active = true } = {}) => {
  const d = await freshDb(FIXTURE)
  for (const f of PRE1) { const r = await applyFile(d, f); if (!r.ok) throw new Error(f + ' did not apply: ' + r.msg) }
  // 20261122 asserts the 16 dish photos the images workflow had set on prod; the fixture sets 16 (the photos themselves are irrelevant here).
  await d.exec(PHOTOS)
  await d.exec(POLICIES)
  for (const f of PRE) { const r = await applyFile(d, f); if (!r.ok) throw new Error(f + ' did not apply: ' + r.msg) }
  if (active) {
    await d.exec(`UPDATE public.eatery_partners SET logo_path = 'crunchy/logo.png', menu_verified_on = current_date, is_active = true WHERE id = '${CID}'`)
  }
  return d
}
const state = async (d) => (await q(d, `SELECT
  (SELECT count(*)::int FROM public.eatery_menu_items WHERE partner_id = '${CID}') items,
  (SELECT count(*)::int FROM public.eatery_item_options) opts,
  (SELECT md5(coalesce(string_agg(to_jsonb(o)::text, ',' ORDER BY o.id), '')) FROM public.eatery_item_options o) opts_md5,
  (SELECT md5(coalesce(string_agg(to_jsonb(i)::text, ',' ORDER BY i.id), '')) FROM public.eatery_menu_items i) menu_md5,
  (SELECT last_value::int FROM pg_sequences WHERE schemaname = 'public' AND sequencename = 'eatery_item_options_id_seq') seq,
  (SELECT is_active FROM public.eatery_partners WHERE id = '${CID}') active`))[0]

// mutant of the real file: [from, to] pairs, every anchor asserted present exactly once.
const mutant = (name, pairs) => {
  let text = SQL
  for (const [from, to] of pairs) {
    const n = text.split(from).length - 1
    if (n !== 1) { bad++; console.log(`  ✗ ${name}: anchor ${JSON.stringify(from.slice(0, 70))} found ${n}x`); return null }
    text = text.replace(from, () => to)
  }
  const p = join(dir, name.replace(/\W+/g, '_') + '.sql'); writeFileSync(p, text); return p
}
const refused = async (name, file, wantMsg, prep = async () => {}) => {
  if (!file) return
  const d = await prepared(); await prep(d)
  const before = await state(d)
  const r = await applyFile(d, file)
  t(`${name}: apply FAILS with "${wantMsg}"`, [r.ok, (r.msg || '').includes(wantMsg)], [false, true])
  console.log(`      ${r.ok ? '(applied!)' : r.msg}`)
  await d.exec('ROLLBACK').catch(() => {}); await d.exec('RESET ROLE').catch(() => {})
  const after = await state(d)
  t(`${name}: nothing written (option rows ${before.opts} -> ${after.opts}), no ledger row`,
    [after.opts, after.opts_md5, (await q(d, `SELECT count(*)::int n FROM public.schema_migrations_applied WHERE filename = '20261135_crunchy_express_item_options.sql'`))[0].n],
    [before.opts, before.opts_md5, 0])
}

console.log('20261135_crunchy_express_item_options — real 20261116/1117/1122/1125/1132/1134 files on the 1115 fixture, Crunchy live')

// ── green ──
const db = await prepared()
const pre = await state(db)
t('fixture: Crunchy live with its 46 dishes and no option rows', [pre.active, pre.items, pre.opts], [true, 46, 0])
t('verify_schema 1135 token BEFORE apply: no error, red', await (async () => {
  const VS = readFileSync(fileURLToPath(new URL('../supabase/verify_schema.sql', import.meta.url)), 'utf8')
  const i0 = VS.indexOf("    UNION ALL SELECT '20261135_crunchy_express_item_options'"), i1 = VS.indexOf("    UNION ALL SELECT '20261136_crunchy_express_options_owner_answers'")
  if (i0 < 0 || i1 < i0) return 'token anchors missing'
  globalThis.TOK = `SELECT migration, object, ok FROM (SELECT ''::text migration, ''::text object, false ok WHERE false\n${VS.slice(i0, i1)}) z`
  try { return (await q(db, globalThis.TOK)).map(r => r.ok) } catch (e) { return String(e.message).split('\n')[0] }
})(), [false])

{
  // The state prod is in until 20261134 lands: no eatery_item_options table. The token must parse and read red, not error.
  const d = await freshDb(FIXTURE)
  for (const f of PRE1) await applyFile(d, f)
  await d.exec(PHOTOS)
  await d.exec(POLICIES)
  for (const f of [M('20261122_crunchy_express_menu_1020.sql'), M('20261125_eatery_orders.sql'), M('20261132_eatery_orders_is_test.sql')]) { const r = await applyFile(d, f); if (!r.ok) throw new Error(f + ': ' + r.msg) }
  t('fixture for the token check has NO eatery_item_options table', (await q(d, `SELECT to_regclass('public.eatery_item_options') IS NULL n`))[0].n, true)
  t('verify_schema 1135 token with the table MISSING (prod before 1134): no error, red',
    await (async () => { try { return (await q(d, globalThis.TOK)).map(r => r.ok) } catch (e) { return String(e.message).split('\n')[0] } })(), [false])
}
const first = await applyFile(db, F1135)
t('1135 applies cleanly on the live Crunchy menu (in-file asserts green)', first, { ok: true, msg: null })
if (!first.ok) process.exit(1)
const s1st = await state(db)
const byKind = await q(db, `SELECT kind, count(*)::int n, count(DISTINCT item_id)::int dishes FROM public.eatery_item_options GROUP BY kind ORDER BY kind DESC`)
console.log('  derived from the table:', JSON.stringify(byKind))
t('removals: 73 rows on 19 dishes; extras: 34 rows on 20 dishes (printed above)', byKind, [{ kind: 'remove', n: 73, dishes: 19 }, { kind: 'extra', n: 34, dishes: 20 }])
t('every row of the file is in the table (107), menu untouched', [s1st.opts, s1st.items, s1st.menu_md5 === pre.menu_md5], [107, 46, true])
t('removals: all price NULL, qty 1, available; extras: all price NULL (hidden), qty 1',
  (await q(db, `SELECT count(*)::int n FROM public.eatery_item_options WHERE price IS NOT NULL OR max_qty <> 1 OR NOT is_available`))[0].n, 0)
t('no option row on any other partner', (await q(db, `SELECT count(*)::int n FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id WHERE i.partner_id <> '${CID}'`))[0].n, 0)
t('dishes with removals = the 19 of the brief (no box, no Kids Box, no drink/side/sauce)',
  (await q(db, `SELECT i.name FROM public.eatery_menu_items i WHERE EXISTS (SELECT 1 FROM public.eatery_item_options o WHERE o.item_id = i.id AND o.kind = 'remove') AND (i.name LIKE '%Box%' OR i.section IN ('Yan Ürünler','Soslar','Tatlılar','İçecekler'))`)).length, 0)
t('extras: tenders on 13 dishes (10 burgers + 3 boxes, not Kids), burger peyniri 9, köfte 5, cheddar 2, dana bacon 2, domuz bacon 1, jalapeño 2',
  (await q(db, `SELECT message_tr, count(*)::int n FROM public.eatery_item_options WHERE kind = 'extra' GROUP BY 1 ORDER BY 1`)),
  [{ message_tr: 'burger peyniri', n: 9 }, { message_tr: 'cheddar', n: 2 }, { message_tr: 'dana bacon', n: 2 }, { message_tr: 'domuz bacon', n: 1 },
   { message_tr: 'jalapeño', n: 2 }, { message_tr: 'köfte', n: 5 }, { message_tr: 'tavuk tenders', n: 13 }])
t('Kids Box has no option at all', (await q(db, `SELECT count(*)::int n FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id WHERE i.name = 'Crunchy Kids Box'`))[0].n, 0)
t('pork bacon label says pork in all nine languages',
  (await q(db, `SELECT label_i18n ->> 'English' en, label_i18n ->> 'Turkish' tr, label_i18n ->> 'Arabic' ar, label_i18n ->> 'Russian' ru, label_i18n ->> 'Greek' el, label_i18n ->> 'French' fr, label_i18n ->> 'Spanish' es, label_i18n ->> 'German' de, label_i18n ->> 'Persian' fa FROM public.eatery_item_options WHERE message_tr = 'domuz bacon' LIMIT 1`))
    .map(r => [/pork/i.test(r.en), /domuz/i.test(r.tr), /خنزير/.test(r.ar), /свин/i.test(r.ru), /χοιριν/i.test(r.el), /porc/i.test(r.fr), /cerdo/i.test(r.es), /schwein/i.test(r.de), /خوک/.test(r.fa)].every(Boolean)), [true])
console.log('  sample rows (dish | kind | sort | message_tr | English | Turkish):')
for (const r of await q(db, `SELECT i.name, o.kind, o.sort_order, o.message_tr, o.label_i18n ->> 'English' en, o.label_i18n ->> 'Turkish' tr
    FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id
    WHERE i.name IN ('Crunchy Burger','Big Pork Smash Burger','Crunchy Box') ORDER BY i.name, o.kind DESC, o.sort_order`)) console.log(`    ${r.name} | ${r.kind} | ${r.sort_order} | ${r.message_tr} | ${r.en} | ${r.tr}`)

// ── re-apply writes nothing ──
t('1135 applies a SECOND time (re-runnable)', await applyFile(db, F1135), { ok: true, msg: null })
const s2nd = await state(db)
t('re-apply wrote nothing: rows, ids, identity sequence, menu all identical', [s2nd.opts, s2nd.opts_md5, s2nd.seq, s2nd.menu_md5], [s1st.opts, s1st.opts_md5, s1st.seq, s1st.menu_md5])
// a later price migration must not turn the file red
await db.exec(`UPDATE public.eatery_item_options SET price = 25, max_qty = 3 WHERE kind = 'extra' AND message_tr = 'burger peyniri'`)
t('re-apply after a later price migration still passes', await applyFile(db, F1135), { ok: true, msg: null })

// ── anon ──
{
  const d = await prepared(); await applyFile(d, F1135)
  const anon = await asRole(d, 'anon', null, `SELECT count(*)::int total, count(*) FILTER (WHERE kind = 'remove')::int removals,
      count(*) FILTER (WHERE kind = 'extra' AND price IS NOT NULL)::int priced_extras,
      count(*) FILTER (WHERE kind = 'remove' OR price IS NOT NULL)::int shown FROM public.eatery_item_options`)
  t('anon reads all 107 rows; shown in the app = 73 removals; 0 extras with a price', anon.rows, [{ total: 107, removals: 73, priced_extras: 0, shown: 73 }])
  const auth = await asRole(d, 'authenticated', '00000000-0000-4000-8000-000000000001', `SELECT count(*)::int n FROM public.eatery_item_options`)
  t('a signed-in user reads the same 107', auth.rows, [{ n: 107 }])
  const w = await asRole(d, 'anon', null, `UPDATE public.eatery_item_options SET price = 1`)
  t('anon cannot write (positive control: the SELECT above worked)', w.ok, false)
  await d.exec(`UPDATE public.eatery_partners SET is_active = false WHERE id = '${CID}'`)
  t('positive control: with the partner NOT live anon reads 0 (so the 107 above came from the policy, not a bypass)',
    (await asRole(d, 'anon', null, `SELECT count(*)::int n FROM public.eatery_item_options`)).rows, [{ n: 0 }])
}

// ── verify_schema token after ──
t('verify_schema 1135 token AFTER apply: green', (await q(db, globalThis.TOK)).map(r => r.ok), [true])

// ── red-first mutants ──
console.log('red-first mutants (each makes the apply FAIL, readable message):')
await refused('renamed dish (Crunchy Burger -> Crunchy Burgerr in the literal)',
  mutant('rename', [['["Crunchy Burger", [', '["Crunchy Burgerr", [']]), 'dish names not matching exactly one menu item: Crunchy Burgerr (0 matches)')
await refused('dictionary key without a removed form (burger_peyniri used as a removal)',
  mutant('nokey', [['["Veggy Smash Burger", ["peynir","tursu","burger_sos"]', '["Veggy Smash Burger", ["burger_peyniri","tursu","burger_sos"]']]), 'option without a dictionary entry or message')
await refused('a dish listed twice',
  mutant('dup', [['["Buffalo Nachos", ["parmesan","cheddar"], []],', '["Buffalo Nachos", ["parmesan","cheddar"], []],\n    ["Buffalo Nachos", ["parmesan"], []],']]), 'a dish is listed twice')
await refused('the same removal twice on one dish',
  mutant('dupmsg', [['["Buffalo Nachos", ["parmesan","cheddar"], []]', '["Buffalo Nachos", ["parmesan","cheddar","cheddar"], []]']]), 'duplicate (dish, kind, message)')
await refused('partial state (one Crunchy option row already there)', F1135, 'partial state',
  async (d) => { await d.exec(`INSERT INTO public.eatery_item_options (item_id, kind, label_i18n, message_tr) SELECT id, 'remove', jsonb_build_object('English','x','Turkish','x','Arabic','x','Russian','x','Greek','x','French','x','Spanish','x','German','x','Persian','x'), 'x' FROM public.eatery_menu_items WHERE name = 'Crunchy Burger' AND partner_id = '${CID}'`) })
await refused('partner not live', F1135, 'missing or not active',
  async (d) => { await d.exec(`UPDATE public.eatery_partners SET is_active = false WHERE id = '${CID}'`) })
await refused('a Crunchy dish removed from the menu', F1135, 'not matching exactly one menu item',
  async (d) => { await d.exec(`DELETE FROM public.eatery_menu_items WHERE partner_id = '${CID}' AND name = 'Hot Honey Nachos'`) })
{
  const d = await prepared(); await applyFile(d, F1135)
  await d.exec(`UPDATE public.eatery_item_options SET label_i18n = jsonb_set(label_i18n, '{English}', '"changed"') WHERE message_tr = 'turşusuz' AND item_id = (SELECT id FROM public.eatery_menu_items WHERE name = 'Crunchy Burger')`)
  const r = await applyFile(d, F1135); await d.exec('ROLLBACK').catch(() => {}); await d.exec('RESET ROLE').catch(() => {})
  t('re-run on a table whose row differs from the file aborts ("not this file\'s rows")', [r.ok, (r.msg || '').includes('not this file')], [false, true])
  console.log(`      ${r.msg}`)
}
{
  const d = await prepared(); await d.exec(`DELETE FROM public.schema_migrations_applied WHERE filename = '20261134_eatery_item_options.sql'`)
  const r = await applyFile(d, F1135); await d.exec('ROLLBACK').catch(() => {}); await d.exec('RESET ROLE').catch(() => {})
  t('20261134 not in the ledger aborts', [r.ok, (r.msg || '').includes('is not in the ledger')], [false, true])
}

// ═══════════════════════════════════════════════════════════════════════════
// 20261136 — the owner's answers, applied on the 20261135 state
// ═══════════════════════════════════════════════════════════════════════════
console.log('\n20261136_crunchy_express_options_owner_answers — on the 1135 state')
const NAME36 = '20261136_crunchy_express_options_owner_answers.sql'
const after1135 = async () => { const d = await prepared(); const r = await applyFile(d, F1135); if (!r.ok) throw new Error('1135: ' + r.msg); return d }
const mutant36 = (name, pairs) => {
  let text = SQL36
  for (const [from, to] of pairs) {
    const n = text.split(from).length - 1
    if (n !== 1) { bad++; console.log(`  ✗ ${name}: anchor ${JSON.stringify(from.slice(0, 70))} found ${n}x`); return null }
    text = text.replace(from, () => to)
  }
  const p = join(dir, name.replace(/\W+/g, '_') + '.sql'); writeFileSync(p, text); return p
}
const led36 = async (d) => (await q(d, `SELECT count(*)::int n FROM public.schema_migrations_applied WHERE filename = '${NAME36}'`))[0].n
const refused36 = async (name, file, wantMsg, prep = async () => {}) => {
  if (!file) return
  const d = await after1135(); await prep(d)
  const before = await state(d)
  const r = await applyFile(d, file)
  t(`${name}: apply FAILS with "${wantMsg}"`, [r.ok, (r.msg || '').includes(wantMsg)], [false, true])
  console.log(`      ${r.ok ? '(applied!)' : r.msg}`)
  await d.exec('ROLLBACK').catch(() => {}); await d.exec('RESET ROLE').catch(() => {})
  const after = await state(d)
  t(`${name}: nothing written (option rows ${before.opts} -> ${after.opts}, md5 equal), no ledger row`,
    [after.opts_md5, await led36(d)], [before.opts_md5, 0])
}
const dishRows = (d) => q(d, `SELECT i.name dish, o.kind, o.sort_order ord, o.message_tr msg, o.price::float8 price, o.max_qty qty, o.id::int id
  FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id ORDER BY i.name, o.kind DESC, o.sort_order, o.id`)
const fmt = (rows, dish) => rows.filter(r => r.dish === dish).map(r => `${r.kind === 'remove' ? '-' : '+'}${r.msg}${r.price != null ? ' ' + r.price : ''}`).join(' | ')

const d36 = await after1135()
const rows0 = await dishRows(d36)
const st0 = await state(d36)
const sec0 = await q(d36, `SELECT i.section, count(*) FILTER (WHERE o.kind = 'remove')::int rm, count(*) FILTER (WHERE o.kind = 'extra')::int ex FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id GROUP BY 1 ORDER BY 1`)
t('1135 state: 107 rows (73 removals + 34 hidden extras)', [rows0.length, rows0.filter(r => r.kind === 'remove').length, rows0.filter(r => r.kind === 'extra' && r.price == null).length], [107, 73, 34])
t('verify_schema 1136 token (ledger half only) BEFORE apply: no error, red', await (async () => {
  const VS = readFileSync(fileURLToPath(new URL('../supabase/verify_schema.sql', import.meta.url)), 'utf8')
  const i0 = VS.indexOf("    UNION ALL SELECT '20261136_crunchy_express_options_owner_answers'"), i1 = VS.indexOf('    -- 1137 Big Pork')
  if (i0 < 0 || i1 < i0) return 'token anchors missing'
  globalThis.TOK36 = `SELECT migration, object, ok FROM (SELECT ''::text migration, ''::text object, false ok WHERE false\n${VS.slice(i0, i1)}) z`
  try { return (await q(d36, globalThis.TOK36)).map(r => r.ok) } catch (e) { return String(e.message).split('\n')[0] } })(), [false])
t('verify_schema 1136 token with the table MISSING (prod before 1134): no error, red', await (async () => {
  const d = await freshDb(FIXTURE)
  try { return (await q(d, globalThis.TOK36)).map(r => r.ok) } catch (e) { return String(e.message).split('\n')[0] } })(), [false])

const r36 = await applyFile(d36, F1136)
console.log('  apply:', r36.ok ? 'ok' : r36.msg)
t('1136 applies cleanly on the 1135 state (in-file asserts green)', r36, { ok: true, msg: null })
if (!r36.ok) process.exit(1)
const rows1 = await dishRows(d36)
const st1 = await state(d36)
const kinds = await q(d36, `SELECT kind, count(*)::int n, count(DISTINCT item_id)::int dishes, count(*) FILTER (WHERE price IS NULL)::int hidden FROM public.eatery_item_options GROUP BY kind ORDER BY kind DESC`)
console.log('  derived from the table:', JSON.stringify(kinds))
t('new counts: 77 removals on 19 dishes, 19 visible extras on 9 dishes, 0 hidden', kinds, [{ kind: 'remove', n: 77, dishes: 19, hidden: 77 }, { kind: 'extra', n: 19, dishes: 9, hidden: 0 }])
t('menu untouched, 96 option rows', [st1.items, st1.opts, st1.menu_md5 === st0.menu_md5], [46, 96, true])

console.log('  per dish, before -> after (- removal, + extra with TL price):')
for (const dish of [...new Set([...rows0, ...rows1].map(r => r.dish))]) {
  const b = fmt(rows0, dish), a = fmt(rows1, dish)
  if (b !== a) console.log(`    ${dish}\n      before: ${b}\n      after:  ${a}`)
}
const unchanged = [...new Set(rows0.map(r => r.dish))].filter(x => fmt(rows0, x) === fmt(rows1, x))
console.log('  unchanged dishes:', unchanged.join(', '))

const g = (dish, kind) => rows1.filter(r => r.dish === dish && r.kind === kind).map(r => r.msg)
t('BBQ Chicken Burger: barbekü soslu turşusuz is gone, barbekü sossuz + turşusuz in its place',
  g('Crunchy BBQ Chicken Burger', 'remove'), ['peynirsiz', 'çıtır soğansız', 'barbekü sossuz', 'turşusuz'])
t('Pineapple +marulsuz, TNT +füme peynirsiz, Buffalo Nachos +buffalo sossuz',
  [g('Pineapple Chicken Burger', 'remove').at(-1), g('TNT Chicken Burger', 'remove').at(-1), g('Buffalo Nachos', 'remove').at(-1)], ['marulsuz', 'füme peynirsiz', 'buffalo sossuz'])
t('renames: Nashville özel sossuz, Buffalo Chicken buffalo sossuz, Classic Nachos jalapeño turşusuz',
  [g('Nashville Tavuk Burger', 'remove')[1], g('Buffalo Chicken Burger', 'remove')[0], g('Crunchy Classic Nachos', 'remove')[0]], ['özel sossuz', 'buffalo sossuz', 'jalapeño turşusuz'])
t('Express / BBQ / Trüf / Big Pork / Jalapeño Drip: köfte 250 (max 2), dana bacon 90 (max 1), hellim 85 (max 1), in that order',
  ['Express Smash Burger', 'BBQ Smash Burger', 'Trüf Smash Burger', 'Big Pork Smash Burger', 'Jalapeño Drip Smash Burger']
    .map(x => rows1.filter(r => r.dish === x && r.kind === 'extra').map(r => `${r.msg}:${r.price}x${r.qty}`).join(',')),
  Array(5).fill('köfte:250x2,dana bacon:90x1,hellim:85x1'))
t('max_qty per message over all 19 extras: köfte 2 (5 rows), dana bacon 1 (5), hellim 1 (6), eritilmiş peynir sos 1 (3); every removal 1',
  [(await q(d36, `SELECT message_tr, min(max_qty)::int lo, max(max_qty)::int hi, count(*)::int n FROM public.eatery_item_options WHERE kind = 'extra' GROUP BY 1 ORDER BY 1`)),
   (await q(d36, `SELECT count(*)::int n FROM public.eatery_item_options WHERE kind = 'remove' AND max_qty <> 1`))[0].n],
  [[{ message_tr: 'dana bacon', lo: 1, hi: 1, n: 5 }, { message_tr: 'eritilmiş peynir sos', lo: 1, hi: 1, n: 3 }, { message_tr: 'hellim', lo: 1, hi: 1, n: 6 }, { message_tr: 'köfte', lo: 2, hi: 2, n: 5 }], 0])
t('every extra is available (none left hand-disabled)', (await q(d36, `SELECT count(*)::int n FROM public.eatery_item_options WHERE kind = 'extra' AND NOT is_available`))[0].n, 0)
t('Veggy Smash Burger: hellim 85 only (no köfte, no bacon)', rows1.filter(r => r.dish === 'Veggy Smash Burger' && r.kind === 'extra').map(r => `${r.msg}:${r.price}`), ['hellim:85'])
t('three Nachos: eritilmiş peynir sos 110, own row', ['Crunchy Classic Nachos', 'Buffalo Nachos', 'Hot Honey Nachos'].map(x => rows1.filter(r => r.dish === x && r.kind === 'extra').map(r => `${r.msg}:${r.price}`).join()), Array(3).fill('eritilmiş peynir sos:110'))
t('deleted for good: no tavuk tenders / burger peyniri / cheddar / jalapeño / domuz bacon EXTRA anywhere (positive control: 19 extras remain)',
  [rows1.filter(r => r.kind === 'extra' && ['tavuk tenders', 'burger peyniri', 'cheddar', 'jalapeño', 'domuz bacon'].includes(r.msg)).length, rows1.filter(r => r.kind === 'extra').length], [0, 19])
t('no Box dish has any option; no chicken burger has an extra; no burger has a sauce extra',
  [rows1.filter(r => r.dish.includes('Box')).length, rows1.filter(r => r.dish.includes('Chicken Burger') && r.kind === 'extra').length,
   rows1.filter(r => r.kind === 'extra' && /sos/.test(r.msg) && r.dish.includes('Burger')).length], [0, 0, 0])
// ids: in-place rows keep their id, replaced rows get new ones
const idOf = (rows, dish, kind, msg) => rows.find(r => r.dish === dish && r.kind === kind && r.msg === msg)?.id
t('rename in place keeps the option id: Nashville / Buffalo Chicken / Classic Nachos removal',
  [idOf(rows0, 'Nashville Tavuk Burger', 'remove', 'çıtır özel sossuz') === idOf(rows1, 'Nashville Tavuk Burger', 'remove', 'özel sossuz'),
   idOf(rows0, 'Buffalo Chicken Burger', 'remove', 'acı sossuz') === idOf(rows1, 'Buffalo Chicken Burger', 'remove', 'buffalo sossuz'),
   idOf(rows0, 'Crunchy Classic Nachos', 'remove', 'jalapeñosuz') === idOf(rows1, 'Crunchy Classic Nachos', 'remove', 'jalapeño turşusuz')], [true, true, true])
t('Crunchy Burger coleslaw typo fix: same option id, message "coleslawsız", Turkish label "Coleslaw (lahana salatası)", sort_order unchanged; no "coslow" left anywhere',
  [idOf(rows0, 'Crunchy Burger', 'remove', 'coslowsuz') === idOf(rows1, 'Crunchy Burger', 'remove', 'coleslawsız'), idOf(rows1, 'Crunchy Burger', 'remove', 'coleslawsız') !== undefined,
   (await q(d36, `SELECT label_i18n ->> 'Turkish' tr, sort_order FROM public.eatery_item_options WHERE message_tr = 'coleslawsız'`)),
   (await q(d36, `SELECT count(*)::int n FROM public.eatery_item_options WHERE message_tr ILIKE '%coslow%' OR label_i18n::text ILIKE '%coslow%'`))[0].n],
  [true, true, [{ tr: 'Coleslaw (lahana salatası)', sort_order: 2 }], 0])
t('hidden köfte / dana bacon extras keep their id when they become visible (BBQ Smash)',
  [idOf(rows0, 'BBQ Smash Burger', 'extra', 'köfte') === idOf(rows1, 'BBQ Smash Burger', 'extra', 'köfte'),
   idOf(rows0, 'BBQ Smash Burger', 'extra', 'dana bacon') === idOf(rows1, 'BBQ Smash Burger', 'extra', 'dana bacon')], [true, true])
t('BBQ Chicken: the old barbekü soslu turşusuz id is gone and not reused (a held basket must re-choose)',
  [idOf(rows0, 'Crunchy BBQ Chicken Burger', 'remove', 'barbekü soslu turşusuz') !== undefined,
   rows1.some(r => r.id === idOf(rows0, 'Crunchy BBQ Chicken Burger', 'remove', 'barbekü soslu turşusuz'))], [true, false])
t('ids that survive (the coleslaw row is among them) = 107 - 27 deleted extras (13 tenders, 9 burger peyniri, 2 cheddar, 2 jalapeño, 1 domuz bacon) - 1 barbekü soslu turşusuz = 79',
  rows0.filter(r => rows1.some(x => x.id === r.id)).length, 79)
// labels
const lab = await q(d36, `SELECT DISTINCT message_tr, label_i18n FROM public.eatery_item_options WHERE message_tr IN ('hellim','eritilmiş peynir sos','özel sossuz','buffalo sossuz','füme peynirsiz','jalapeño turşusuz') ORDER BY message_tr LIMIT 6`)
console.log('  new ingredient labels:'); for (const l of lab) console.log('    ' + l.message_tr + ' => ' + JSON.stringify(l.label_i18n))
t('every label of the file has exactly the nine full-English-name keys, none "tr"/"en"',
  (await q(d36, `SELECT count(*)::int n FROM public.eatery_item_options WHERE NOT public.eatery_option_label_valid(label_i18n) OR label_i18n ? 'tr' OR label_i18n ? 'en'`))[0].n, 0)
// anon + inactive control
{
  const anon = await asRole(d36, 'anon', null, `SELECT count(*)::int total, count(*) FILTER (WHERE kind = 'remove')::int removals, count(*) FILTER (WHERE kind = 'extra' AND price IS NOT NULL)::int priced_extras, count(*) FILTER (WHERE kind = 'remove' OR price IS NOT NULL)::int shown FROM public.eatery_item_options`)
  t('anon reads 96 rows: 77 removals + 19 priced extras, all shown', anon.rows, [{ total: 96, removals: 77, priced_extras: 19, shown: 96 }])
  const w = await asRole(d36, 'anon', null, `UPDATE public.eatery_item_options SET price = 1`)
  t('anon cannot write (positive control: the SELECT above worked)', w.ok, false)
}
// re-run writes nothing
const stA = await state(d36)
t('1136 applies a SECOND time (re-runnable)', await applyFile(d36, F1136), { ok: true, msg: null })
const stB = await state(d36)
t('re-apply wrote nothing: rows, ids, identity sequence, menu all identical', [stB.opts, stB.opts_md5, stB.seq, stB.menu_md5], [stA.opts, stA.opts_md5, stA.seq, stA.menu_md5])
t('verify_schema 1136 token (ledger half only) AFTER apply: green; the 1135 token (ledger half only) still green', [(await q(d36, globalThis.TOK36)).map(r => r.ok), (await q(d36, globalThis.TOK)).map(r => r.ok)], [[true], [true]])
{
  await d36.exec(`UPDATE public.eatery_item_options SET price = 99 WHERE message_tr = 'hellim'`)
  const r = await applyFile(d36, F1136)
  await d36.exec('ROLLBACK').catch(() => {}); await d36.exec('RESET ROLE').catch(() => {})
  t('a later price edit makes the re-run abort (neither state), nothing written', [r.ok, (r.msg || '').includes('neither the')], [false, true])
}
{
  const d = await after1135(); await applyFile(d, F1136)
  await d.exec(`UPDATE public.eatery_item_options SET is_available = false WHERE message_tr = 'hellim' AND item_id = (SELECT id FROM public.eatery_menu_items WHERE name = 'Veggy Smash Burger')`)
  const r = await applyFile(d, F1136); await d.exec('ROLLBACK').catch(() => {}); await d.exec('RESET ROLE').catch(() => {})
  t('re-run on a hand-disabled extra aborts (neither state)', [r.ok, (r.msg || '').includes('neither the')], [false, true])
  const d2 = await after1135(); await applyFile(d2, F1136)
  await d2.exec(`UPDATE public.eatery_item_options SET max_qty = 5 WHERE message_tr = 'köfte'`)
  const r2 = await applyFile(d2, F1136); await d2.exec('ROLLBACK').catch(() => {}); await d2.exec('RESET ROLE').catch(() => {})
  t('re-run after a max_qty edit aborts (neither state)', [r2.ok, (r2.msg || '').includes('neither the')], [false, true])
}

// (the token's row-count probes moved to the 20261137 section with the counts)
console.log('red-first mutants of 20261136 (each makes the apply FAIL, readable message):')
await refused36('1135 not in the ledger', F1136, 'are not both in the ledger',
  async (d) => { await d.exec(`DELETE FROM public.schema_migrations_applied WHERE filename = '20261135_crunchy_express_item_options.sql'`) })
await refused36('a 1135 row is missing', F1136, 'neither the',
  async (d) => { await d.exec(`DELETE FROM public.eatery_item_options WHERE id = (SELECT min(id) FROM public.eatery_item_options)`) })
await refused36('a 1135 extra already priced by hand', F1136, 'neither the',
  async (d) => { await d.exec(`UPDATE public.eatery_item_options SET price = 25 WHERE kind = 'extra' AND message_tr = 'burger peyniri'`) })
await refused36('a 1135 extra disabled by hand (is_available false) is never made visible silently', F1136, 'neither the',
  async (d) => { await d.exec(`UPDATE public.eatery_item_options SET is_available = false WHERE id = (SELECT min(id) FROM public.eatery_item_options WHERE kind = 'extra' AND message_tr = 'köfte')`) })
await refused36('a 1135 removal disabled by hand', F1136, 'neither the',
  async (d) => { await d.exec(`UPDATE public.eatery_item_options SET is_available = false WHERE id = (SELECT min(id) FROM public.eatery_item_options WHERE kind = 'remove')`) })
await refused36('a 1135 message hand-edited', F1136, 'neither the',
  async (d) => { await d.exec(`UPDATE public.eatery_item_options SET message_tr = 'turşu yok' WHERE message_tr = 'acı sossuz'`) })
await refused36('a foreign extra row on a Crunchy dish', F1136, 'neither the',
  async (d) => { await d.exec(`INSERT INTO public.eatery_item_options (item_id, kind, label_i18n, message_tr, price) SELECT id, 'extra', (SELECT label_i18n FROM public.eatery_item_options LIMIT 1), 'sucuk', 10 FROM public.eatery_menu_items WHERE name = 'Veggy Smash Burger'`) })
await refused36('partner not live', F1136, 'missing or not active',
  async (d) => { await d.exec(`UPDATE public.eatery_partners SET is_active = false WHERE id = '${CID}'`) })
await refused36('a Crunchy dish removed from the menu', F1136, 'not matching exactly one menu item',
  async (d) => { await d.exec(`DELETE FROM public.eatery_menu_items WHERE partner_id = '${CID}' AND name = 'Hot Honey Nachos'`) })
await refused36('renamed dish in the literal', mutant36('r36dish', [['["Veggy Smash Burger", ["peynir", "tursu", "burger_sos"], [["hellim"', '["Veggy Smash Burgerr", ["peynir", "tursu", "burger_sos"], [["hellim"']]), 'dish names not matching exactly one menu item: Veggy Smash Burgerr (0 matches)')
await refused36('dictionary key missing (hellim used but not defined)', mutant36('r36key', [['[["hellim", 85]]]', '[["hellim_x", 85]]]']]), 'option without a dictionary entry or message')
await refused36('an extra without a price', mutant36('r36price', [['[["hellim", 85]]]', '[["hellim"]]]']]), 'an extra without a positive price')
await refused36('a removal key used as extra (no ex message)', mutant36('r36exmsg', [['[["hellim", 85]]]', '[["peynir", 85]]]']]), 'option without a dictionary entry or message')
await refused36('a dictionary label with 8 languages', mutant36('r36lang', [['"Persian":"هالومی"', '"Farsi":"هالومی"']]), 'label not nine full-English-name languages')
await refused36('a dictionary label with an ISO code key', mutant36('r36iso', [['"English":"Halloumi"', '"en":"Halloumi"']]), 'label not nine full-English-name languages')
await refused36('a dish listed twice', mutant36('r36dup', [['["Hot Honey Nachos", ["aci_bal", "cheddar"], [[', '["Buffalo Nachos", ["parmesan"], []],\n    ["Hot Honey Nachos", ["aci_bal", "cheddar"], [[']]), 'a dish is listed twice')
await refused36('rename whose source is not a 1135 row', mutant36('r36ren', [['"remove", "çıtır özel sossuz"', '"remove", "çıtır özel sosssuz"']]), 'a rename whose source is not a 20261135 row')
await refused36('the same extra twice on one dish', mutant36('r36dupx', [['[["hellim", 85]]]', '[["hellim", 85],["hellim", 80]]]']]), 'duplicate (dish, kind, message)')
await refused36('the write counts notice an UPDATE that did not happen (AND false)',
  mutant36('r36noupd', [["AND r.r ->> 'src' = o.message_tr\n       AND (o.label_i18n", "AND r.r ->> 'src' = o.message_tr AND false\n       AND (o.label_i18n"]]), 'inserted 21 rows, expected 17')
await refused36('the write counts notice a DELETE that did not happen (AND false)',
  mutant36('r36nodel', [["WHERE o.item_id = i.id AND i.partner_id = c_id\n       AND NOT EXISTS", "WHERE o.item_id = i.id AND i.partner_id = c_id AND false\n       AND NOT EXISTS"]]), 'deleted 0 rows, expected')
// the apply path is also guarded: break the write so the post-state notices (the write really is checked)
await refused36('a zero price on a kept hidden extra is refused before any write',
  mutant36('r36zero', [['"cheddar"], [["kofte", 250, 2]', '"cheddar"], [["kofte", 0, 2]']]), 'an extra without a positive price')


// ═══════════════════════════════════════════════════════════════════════════
// 20261137 — Big Pork's priced extra becomes pork bacon, applied on the 1136 state
// ═══════════════════════════════════════════════════════════════════════════
console.log('\n20261137_crunchy_express_bigpork_pork_bacon — on the 1136 state')
const NAME37 = '20261137_crunchy_express_bigpork_pork_bacon.sql'
const BP = 'Big Pork Smash Burger'
const after1136 = async () => { const d = await after1135(); const r = await applyFile(d, F1136); if (!r.ok) throw new Error('1136: ' + r.msg); return d }
const mutant37 = (name, pairs) => {
  let text = SQL37
  for (const [from, to] of pairs) {
    const n = text.split(from).length - 1
    if (n !== 1) { bad++; console.log(`  ✗ ${name}: anchor ${JSON.stringify(from.slice(0, 70))} found ${n}x`); return null }
    text = text.replace(from, () => to)
  }
  const p = join(dir, name.replace(/\W+/g, '_') + '.sql'); writeFileSync(p, text); return p
}
const led37 = async (d) => (await q(d, `SELECT count(*)::int n FROM public.schema_migrations_applied WHERE filename = '${NAME37}'`))[0].n
const refused37 = async (name, file, wantMsg, prep = async () => {}) => {
  if (!file) return
  const d = await after1136(); await prep(d)
  const before = await state(d)
  const r = await applyFile(d, file)
  t(`${name}: apply FAILS with "${wantMsg}"`, [r.ok, (r.msg || '').includes(wantMsg)], [false, true])
  console.log(`      ${r.ok ? '(applied!)' : r.msg}`)
  await d.exec('ROLLBACK').catch(() => {}); await d.exec('RESET ROLE').catch(() => {})
  const after = await state(d)
  t(`${name}: nothing written (option rows ${before.opts} -> ${after.opts}, md5 equal; the identity sequence may skip a number on a rolled-back INSERT), no ledger row`,
    [after.opts_md5, await led37(d)], [before.opts_md5, 0])
}
const VS37 = readFileSync(fileURLToPath(new URL('../supabase/verify_schema.sql', import.meta.url)), 'utf8')
{
  const i0 = VS37.indexOf("    UNION ALL SELECT '20261137_crunchy_express_bigpork_pork_bacon'"), i1 = VS37.indexOf("    -- 1226 Crunchy hot dogs'")
  if (i0 < 0 || i1 < i0) throw new Error('1137 token anchors missing')
  const j0 = VS37.indexOf("    UNION ALL SELECT '20261226_crunchy_express_hotdog_sausage_extras'"), j1 = VS37.indexOf('    -- 1296 Crunchy matches')
  if (j0 < i1 || j1 < j0) throw new Error('1226 token anchors missing')
  const k0 = VS37.indexOf("    UNION ALL SELECT '20261296_crunchy_express_menu_site_1216'"), k1 = VS37.indexOf("    -- 1320 Crunchy's options")
  if (k0 < j1 || k1 < k0) throw new Error('1296 token anchors missing')
  const m0 = VS37.indexOf("    UNION ALL SELECT '20261320_crunchy_express_options_site_1221'"), m1 = VS37.indexOf('    -- ── 1134: per-dish options')
  if (m0 < k1 || m1 < m0) throw new Error('1320 token anchors missing')
  globalThis.TOK20 = `SELECT migration, object, ok FROM (SELECT ''::text migration, ''::text object, false ok WHERE false\n${VS37.slice(m0, m1)}) z`
  globalThis.TOK96 = `SELECT migration, object, ok FROM (SELECT ''::text migration, ''::text object, false ok WHERE false\n${VS37.slice(k0, k1)}) z`
  globalThis.TOK25 = `SELECT migration, object, ok FROM (SELECT ''::text migration, ''::text object, false ok WHERE false\n${VS37.slice(j0, j1)}) z`
  globalThis.TOK37 = `SELECT migration, object, ok FROM (SELECT ''::text migration, ''::text object, false ok WHERE false\n${VS37.slice(i0, i1)}) z`
}
const tok37 = async (d) => { try { return (await q(d, globalThis.TOK37)).map(r => r.ok) } catch (e) { return String(e.message).split('\n')[0] } }
const bpRows = (rows) => rows.filter(r => r.dish === BP).map(r => `${r.kind === 'remove' ? '-' : '+'}${r.msg}${r.price != null ? ' ' + r.price + 'x' + r.qty : ''} (ord ${r.ord}, id ${r.id})`)

const d37 = await after1136()
const b0 = await dishRows(d37), s0b = await state(d37)
const bpLabel0 = (await q(d37, `SELECT message_tr, label_i18n ->> 'English' en FROM public.eatery_item_options WHERE kind = 'extra' AND item_id = (SELECT id FROM public.eatery_menu_items WHERE name = '${BP}') ORDER BY sort_order`))
console.log('  Big Pork BEFORE:'); for (const x of bpRows(b0)) console.log('    ' + x)
console.log('  Big Pork extra labels BEFORE:', JSON.stringify(bpLabel0))
t('1136 state: 96 rows; Big Pork extras köfte 250 / dana bacon 90 / hellim 85', [b0.length, b0.filter(r => r.dish === BP && r.kind === 'extra').map(r => `${r.msg}:${r.price}`)], [96, ['köfte:250', 'dana bacon:90', 'hellim:85']])
t('verify_schema 1137 token BEFORE apply: no error, red', await tok37(d37), [false])
t('verify_schema 1137 token with the table MISSING (prod before 1134): no error, red', await (async () => { const d = await freshDb(FIXTURE); return tok37(d) })(), [false])
t('verify_schema 1136 token (ledger half only) is green on the 1136 state', (await q(d37, globalThis.TOK36)).map(r => r.ok), [true])

const r37 = await applyFile(d37, F1137)
console.log('  apply:', r37.ok ? 'ok' : r37.msg)
t('1137 applies cleanly on the 1136 state (in-file asserts green)', r37, { ok: true, msg: null })
if (!r37.ok) process.exit(1)
const b1 = await dishRows(d37), s1b = await state(d37)
console.log('  Big Pork AFTER:'); for (const x of bpRows(b1)) console.log('    ' + x)
const bpLabel1 = (await q(d37, `SELECT message_tr, label_i18n ->> 'English' en, label_i18n ->> 'Turkish' tr FROM public.eatery_item_options WHERE kind = 'extra' AND item_id = (SELECT id FROM public.eatery_menu_items WHERE name = '${BP}') ORDER BY sort_order`))
console.log('  Big Pork extra labels AFTER:', JSON.stringify(bpLabel1))
t('Big Pork extras after: köfte 250 x2 / domuz bacon 90 x1 / hellim 85 x1 in that order, label "Pork bacon"',
  [b1.filter(r => r.dish === BP && r.kind === 'extra').map(r => `${r.msg}:${r.price}x${r.qty}@${r.ord}`), bpLabel1.map(x => x.en)],
  [['köfte:250x2@1', 'domuz bacon:90x1@2', 'hellim:85x1@3'], ['Smash patty', 'Pork bacon', 'Halloumi']])
t('Big Pork has no dana bacon extra; its removals (incl. domuz baconsız) are identical rows, ids included',
  [b1.some(r => r.dish === BP && r.kind === 'extra' && r.msg === 'dana bacon'), JSON.stringify(b1.filter(r => r.dish === BP && r.kind === 'remove')) === JSON.stringify(b0.filter(r => r.dish === BP && r.kind === 'remove'))], [false, true])
{
  const oldIds = new Set(b0.map(r => r.id)), newIds = new Set(b1.map(r => r.id))
  const gone = [...oldIds].filter(i => !newIds.has(i)), fresh = [...newIds].filter(i => !oldIds.has(i)), kept = [...oldIds].filter(i => newIds.has(i))
  const goneRow = b0.find(r => r.id === gone[0]), freshRow = b1.find(r => r.id === fresh[0])
  console.log(`  ids: gone ${JSON.stringify(gone)} (${goneRow?.dish} / ${goneRow?.msg}), new ${JSON.stringify(fresh)} (${freshRow?.dish} / ${freshRow?.msg}), kept ${kept.length}`)
  t('exactly one option id gone (Big Pork dana bacon), exactly one new (Big Pork domuz bacon, fresh id above the old max), 95 kept',
    [gone.length, fresh.length, kept.length, goneRow && `${goneRow.dish}/${goneRow.msg}`, freshRow && `${freshRow.dish}/${freshRow.msg}`, fresh[0] > Math.max(...oldIds)],
    [1, 1, 95, `${BP}/dana bacon`, `${BP}/domuz bacon`, true])
}
const kinds37 = await q(d37, `SELECT kind, count(*)::int n, count(DISTINCT item_id)::int dishes FROM public.eatery_item_options GROUP BY kind ORDER BY kind DESC`)
t('counts unchanged: 77 removals on 19 dishes, 19 extras on 9 dishes (96 rows)', kinds37, [{ kind: 'remove', n: 77, dishes: 19 }, { kind: 'extra', n: 19, dishes: 9 }])
t('dana bacon 90 extra on exactly the other four smash burgers; domuz bacon on Big Pork only',
  [(await q(d37, `SELECT i.name FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id WHERE o.kind = 'extra' AND o.message_tr = 'dana bacon' AND o.price = 90 ORDER BY i.name COLLATE "C"`)).map(r => r.name),
   (await q(d37, `SELECT i.name FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id WHERE o.message_tr = 'domuz bacon'`)).map(r => r.name)],
  [['BBQ Smash Burger', 'Express Smash Burger', 'Jalapeño Drip Smash Burger', 'Trüf Smash Burger'], [BP]])
t('every other option row identical (id, label, price, qty, order): 95 rows',
  JSON.stringify(b1.filter(r => !(r.dish === BP && r.kind === 'extra' && r.msg === 'domuz bacon'))) === JSON.stringify(b0.filter(r => !(r.dish === BP && r.kind === 'extra' && r.msg === 'dana bacon'))), true)
t('menu untouched, sequence advanced by exactly 1 (one insert)', [s1b.items, s1b.opts, s1b.menu_md5 === s0b.menu_md5, s1b.seq - s0b.seq], [46, 96, true, 1])
t('every label still valid (nine full-English-name keys, none "tr"/"en")',
  (await q(d37, `SELECT count(*)::int n FROM public.eatery_item_options WHERE NOT public.eatery_option_label_valid(label_i18n) OR label_i18n ? 'tr' OR label_i18n ? 'en'`))[0].n, 0)
{
  const anon = await asRole(d37, 'anon', null, `SELECT o.message_tr, o.price::float8 price FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id WHERE i.name = '${BP}' AND o.kind = 'extra' ORDER BY o.sort_order`)
  t('anon reads Big Pork\'s 3 extras incl. domuz bacon 90', anon.rows, [{ message_tr: 'köfte', price: 250 }, { message_tr: 'domuz bacon', price: 90 }, { message_tr: 'hellim', price: 85 }])
  const w = await asRole(d37, 'anon', null, `UPDATE public.eatery_item_options SET price = 1`)
  t('anon cannot write (positive control: the SELECT above worked)', w.ok, false)
}
t('verify_schema 1137 token AFTER apply: green; 1136 and 1135 tokens (ledger only) still green', [await tok37(d37), (await q(d37, globalThis.TOK36)).map(r => r.ok), (await q(d37, globalThis.TOK)).map(r => r.ok)], [[true], [true], [true]])
{
  const stA = await state(d37)
  t('1137 applies a SECOND time (noop)', await applyFile(d37, F1137), { ok: true, msg: null })
  const stB = await state(d37)
  t('re-apply wrote nothing: rows, ids, identity sequence, menu all identical', [stB.opts, stB.opts_md5, stB.seq, stB.menu_md5], [stA.opts, stA.opts_md5, stA.seq, stA.menu_md5])
}

{
  const d = await after1136()
  await d.exec(`DELETE FROM public.schema_migrations_applied WHERE filename = '${NAME37}'`)
  t('token 1137 is red on the 1136 state even though no row drift exists (ledger half)', await tok37(d), [false])
}

console.log('red-first mutants of 20261137 (each makes the apply FAIL, readable message):')
await refused37('1136 not in the ledger', F1137, 'are not all in the ledger',
  async (d) => { await d.exec(`DELETE FROM public.schema_migrations_applied WHERE filename = '20261136_crunchy_express_options_owner_answers.sql'`) })
await refused37('(b) Big Pork dana bacon price hand-edited to 95', F1137, 'are neither the 20261136 state nor the 20261137 state',
  async (d) => { await d.exec(`UPDATE public.eatery_item_options SET price = 95 WHERE message_tr = 'dana bacon' AND item_id = (SELECT id FROM public.eatery_menu_items WHERE name = '${BP}')`) })
await refused37('(b) Big Pork dana bacon hand-disabled (is_available false)', F1137, 'are neither the 20261136 state nor the 20261137 state',
  async (d) => { await d.exec(`UPDATE public.eatery_item_options SET is_available = false WHERE message_tr = 'dana bacon' AND item_id = (SELECT id FROM public.eatery_menu_items WHERE name = '${BP}')`) })
await refused37('(b) Big Pork hellim hand-disabled', F1137, 'are neither the 20261136 state nor the 20261137 state',
  async (d) => { await d.exec(`UPDATE public.eatery_item_options SET is_available = false WHERE message_tr = 'hellim' AND item_id = (SELECT id FROM public.eatery_menu_items WHERE name = '${BP}')`) })
await refused37('Big Pork dana bacon label hand-edited', F1137, 'are neither the 20261136 state nor the 20261137 state',
  async (d) => { await d.exec(`UPDATE public.eatery_item_options SET label_i18n = jsonb_set(label_i18n, '{English}', '"Bacon"') WHERE message_tr = 'dana bacon' AND item_id = (SELECT id FROM public.eatery_menu_items WHERE name = '${BP}')`) })
await refused37('a foreign extra on Big Pork (the 96-row guard fires first)', F1137, 'expected 96 (77 + 19)',
  async (d) => { await d.exec(`INSERT INTO public.eatery_item_options (item_id, kind, label_i18n, message_tr, price, sort_order) SELECT id, 'extra', (SELECT label_i18n FROM public.eatery_item_options LIMIT 1), 'sucuk', 10, 4 FROM public.eatery_menu_items WHERE name = '${BP}'`) })
await refused37('a mixed Big Pork state (domuz bacon AND dana bacon rows, hellim gone)', F1137, 'are neither the 20261136 state nor the 20261137 state',
  async (d) => { await d.exec(`UPDATE public.eatery_item_options SET message_tr = 'domuz bacon', label_i18n = (SELECT label_i18n FROM public.eatery_item_options WHERE message_tr = 'hellim' LIMIT 1) WHERE message_tr = 'hellim' AND item_id = (SELECT id FROM public.eatery_menu_items WHERE name = '${BP}')`) })
await refused37('another dish\'s option row missing (95 rows)', F1137, 'expected 96 (77 + 19)',
  async (d) => { await d.exec(`DELETE FROM public.eatery_item_options WHERE id = (SELECT min(id) FROM public.eatery_item_options WHERE kind = 'remove')`) })
await refused37('partner not live', F1137, 'missing or not active',
  async (d) => { await d.exec(`UPDATE public.eatery_partners SET is_active = false WHERE id = '${CID}'`) })
await refused37('Big Pork removed from the menu', F1137, 'matches 0 menu items',
  async (d) => { await d.exec(`DELETE FROM public.eatery_menu_items WHERE partner_id = '${CID}' AND name = '${BP}'`) })
await refused37('a dictionary label with 8 languages', mutant37('r37lang', [['"Persian":"بیکن گوشت خوک"', '"Farsi":"بیکن گوشت خوک"']]), 'is not nine full-English-name languages')
await refused37('a dictionary label with an ISO code key', mutant37('r37iso', [['"English":"Pork bacon"', '"en":"Pork bacon"']]), 'is not nine full-English-name languages')
await refused37('successor key equals the replaced key (Big Pork keeps dana_bacon in the target)',
  mutant37('r37same', [['["kofte", 250, 2], ["domuz_bacon", 90, 1]', '["kofte", 250, 2], ["dana_bacon", 90, 1]']]), 'the replaced extra and its successor are the same key')
await refused37('a zero price in the target', mutant37('r37zero', [['["domuz_bacon", 90, 1]', '["domuz_bacon", 0, 1]']]), 'an extra without a dictionary entry, a positive price')
await refused37('(a) the INSERT writes the dana bacon message (Big Pork keeps dana bacon): the in-file post-state raises',
  mutant37('r37keep', [["v_lab -> (v_e_new ->> 0) -> 'l', v_lab -> (v_e_new ->> 0) ->> 'ex',", "v_lab -> (v_e_new ->> 0) -> 'l', v_lab -> (v_e_old ->> 0) ->> 'ex',"]]), 'after: ')
await refused37('(a) the INSERT writes the dana_bacon label and message',
  mutant37('r37keep2', [["VALUES (v_bp, 'extra', v_lab -> (v_e_new ->> 0) -> 'l', v_lab -> (v_e_new ->> 0) ->> 'ex',", "VALUES (v_bp, 'extra', v_lab -> (v_e_old ->> 0) -> 'l', v_lab -> (v_e_old ->> 0) ->> 'ex',"]]), 'after: ')
await refused37('the write counts notice a DELETE that did not happen (AND false)',
  mutant37('r37nodel', [["WHERE o.item_id = v_bp AND o.kind = 'extra' AND o.message_tr = v_lab -> (v_e_old ->> 0) ->> 'ex'\n    RETURNING", "WHERE o.item_id = v_bp AND o.kind = 'extra' AND o.message_tr = v_lab -> (v_e_old ->> 0) ->> 'ex' AND false\n    RETURNING"]]), 'deleted 0 rows, expected 1')

console.log('\n20261226_crunchy_express_hotdog_sausage_extras — on the 1137 state + the 20261224 dishes + the 20261150 price CHECK')
const F1225 = M('20261226_crunchy_express_hotdog_sausage_extras.sql')
const SQL25 = readFileSync(F1225, 'utf8')
const NAME25 = '20261226_crunchy_express_hotdog_sausage_extras.sql'
const DOGS = ['Hot Dog Bacon Wrapped', 'Trüf Mayonezli Hot Dog', 'Barbekü Soslu Hot Dog']
const CY0 = 'Özel çörek ekmeği arasına; smash burger köftesi, hellim peyniri, soğan, salatalık turşusu'
const BW0 = 'Domuz bacona sarılmış sosis, hardal sos, ketçap, turşu, çiğ soğan, kaşar peyniri, patates kızartması'
const CY1 = CY0 + ', crunchy bikla mayo sosu. Seçeceğiniz sos ile', BW1 = BW0 + ' (Domuz eti içerir.)'
const P1150 = readFileSync(M('20261150_bidda_badadez_free_options.sql'), 'utf8')
const ck0 = P1150.indexOf('ALTER TABLE public.eatery_item_options DROP CONSTRAINT IF EXISTS eatery_item_options_price_check;'), ck1 = P1150.indexOf('CHECK (price IS NULL OR price >= 0);', ck0)
if (ck0 < 0 || ck1 < ck0) throw new Error('1150 price CHECK anchors missing')
const CHECK1150 = P1150.slice(ck0, ck1 + 'CHECK (price IS NULL OR price >= 0);'.length)
const lit = (v) => `'${v.replace(/'/g, "''")}'`
const after1137 = async () => { const d = await after1136(); const r = await applyFile(d, F1137); if (!r.ok) throw new Error('1137: ' + r.msg)
  await d.exec(CHECK1150)
  await d.exec(`INSERT INTO public.eatery_menu_items (partner_id, section, section_order, name, description, price, currency, sort_order) VALUES
    ('${CID}', 'Beef Burgers', 2, 'Cypriot Smash Burger', ${lit(CY0)}, 850, 'TRY', 6),
    ('${CID}', 'Vejetaryen Burgerler', 4, 'Vegan Semi Smash Burger', 'Vegan burger köftesi, vegan ekmek, turşu, hardal, ketçap', 750, 'TRY', 2),
    ('${CID}', 'Hot Dogs', 6, 'Hot Dog Bacon Wrapped', ${lit(BW0)}, 490, 'TRY', 1),
    ('${CID}', 'Hot Dogs', 6, 'Trüf Mayonezli Hot Dog', 'Eritilmiş peynir, trüf mayonez, parmesan peyniri, dana bacon, soğan. Patates kızartması ile', 490, 'TRY', 2),
    ('${CID}', 'Hot Dogs', 6, 'Barbekü Soslu Hot Dog', 'Çıtır soğan, turşu, eritilmiş peynir, barbekü sos. Patates kızartması ile', 490, 'TRY', 3);
    INSERT INTO public.schema_migrations_applied (filename, checksum) VALUES ('20261150_bidda_badadez_free_options.sql', 'x'), ('20261224_crunchy_express_menu_1122.sql', 'x')`)
  return d }
const after1225 = async () => { const d = await after1137(); const r = await applyFile(d, F1225); if (!r.ok) throw new Error('1226: ' + r.msg); return d }
const tok25 = async (d) => { try { return (await q(d, globalThis.TOK25)).map(r => r.ok) } catch (e) { return String(e.message).split('\n')[0] } }
const led25 = async (d) => (await q(d, `SELECT count(*)::int n FROM public.schema_migrations_applied WHERE filename = '${NAME25}'`))[0].n
const descs = async (d) => (await q(d, `SELECT name, description FROM public.eatery_menu_items WHERE name IN ('Cypriot Smash Burger', 'Hot Dog Bacon Wrapped') ORDER BY name`)).map(r => r.description)
const dogRows = async (d) => (await q(d, `SELECT i.name, o.kind, o.message_tr, o.price::float8 p, o.max_qty, o.sort_order, o.is_available, o.label_i18n ->> 'Turkish' tr, o.label_i18n ->> 'English' en
  FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id WHERE i.name IN (${DOGS.map(lit).join(', ')}) ORDER BY i.id, o.sort_order`)).map(r => `${r.name} ${r.kind} "${r.message_tr}" ${r.p} x${r.max_qty} #${r.sort_order} ${r.is_available} ${r.tr} / ${r.en}`)
const mutant25 = (name, pairs) => {
  let text = SQL25
  for (const [from, to] of pairs) {
    const n = text.split(from).length - 1
    if (n !== 1) { bad++; console.log(`  ✗ ${name}: anchor ${JSON.stringify(from.slice(0, 70))} found ${n}x`); return null }
    text = text.replace(from, () => to)
  }
  const p = join(dir, name.replace(/\W+/g, '_') + '.sql'); writeFileSync(p, text); return p
}
const refused25 = async (name, file, wantMsg, prep = async () => {}) => {
  if (!file) return
  const d = await after1137(); await prep(d)
  const before = await state(d)
  const r = await applyFile(d, file)
  t(`${name}: apply FAILS with "${wantMsg}"`, [r.ok, (r.msg || '').includes(wantMsg)], [false, true])
  console.log(`      ${r.ok ? '(applied!)' : r.msg}`)
  await d.exec('ROLLBACK').catch(() => {}); await d.exec('RESET ROLE').catch(() => {})
  const after = await state(d)
  t(`${name}: nothing written (options and menu md5 equal), no ledger row`, [after.opts_md5, after.menu_md5, await led25(d)], [before.opts_md5, before.menu_md5, 0])
}

const d25 = await after1137()
const s25a = await state(d25)
t('1137 state + stand-ins: 96 option rows, 0 on the hot dogs, 20261224 descriptions', [s25a.opts, (await dogRows(d25)).length, await descs(d25)], [96, 0, [CY0, BW0]])
t('verify_schema 1226 token BEFORE apply: no error, red', await tok25(d25), [false])
t('verify_schema 1226 token with the table MISSING (prod before 1134): no error, red', await (async () => { const d = await freshDb(FIXTURE); return tok25(d) })(), [false])
const r25 = await applyFile(d25, F1225)
console.log('  apply:', r25.ok ? 'ok' : r25.msg)
t('1226 applies cleanly (in-file asserts green)', r25, { ok: true, msg: null })
if (!r25.ok) process.exit(1)
const rows25 = await dogRows(d25)
for (const x of rows25) console.log('    ' + x)
t('hot dogs: Sosis: Domuz #1 / Sosis: Normal #2, free extras, max 1, available, on each of the 3',
  rows25, DOGS.flatMap(n => [`${n} extra "sosis tercihi: domuz" 0 x1 #1 true Sosis: Domuz / Sausage: Pork`, `${n} extra "sosis tercihi: normal" 0 x1 #2 true Sosis: Normal / Sausage: Regular`]))
t('descriptions complete', await descs(d25), [CY1, BW1])
const s25b = await state(d25)
t('102 option rows, partner live, ledger row', [s25b.opts, s25b.active, await led25(d25)], [102, true, 1])
t('verify_schema 1226 token AFTER apply: green; 1137 token (ledger only) still green', [await tok25(d25), await tok37(d25)], [[true], [true]])
t('anon reads the 6 sausage rows (app shows them as free extras)', (await asRole(d25, 'anon', null, `SELECT count(*)::int n FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id WHERE i.name IN (${DOGS.map(lit).join(', ')}) AND o.price = 0`)).rows?.[0]?.n, 6)
t('1226 applies a SECOND time, writes nothing', [await applyFile(d25, F1225), (await state(d25)).opts_md5, (await state(d25)).menu_md5, (await state(d25)).seq], [{ ok: true, msg: null }, s25b.opts_md5, s25b.menu_md5, s25b.seq])
{
  const d = await after1137(); await d.exec(`UPDATE public.eatery_menu_items SET description = ${lit(CY1)} WHERE name = 'Cypriot Smash Burger'`)
  t('applies when one description is already the new text', [await applyFile(d, F1225), await descs(d)], [{ ok: true, msg: null }, [CY1, BW1]])
}

// The option rows 1226 once pinned live in the 1320 token now, the two texts in 1296: probed on those states, bottom of the file.
const probes20 = async () => {
  const probe25 = async (name, sql) => {
    const d = await after1320()
    const green = await tok20(d)
    await d.exec(sql)
    t(`token 1320 turns red on: ${name} (green before: ${green})`, [green, await tok20(d)], [[true], [false]])
  }
  await probe25('(c) the inserted domuz bacon row priced 95', `UPDATE public.eatery_item_options SET price = 95 WHERE message_tr = 'domuz bacon'`)
  await probe25('köfte max_qty 1 on one dish', `UPDATE public.eatery_item_options SET max_qty = 1 WHERE id = (SELECT min(id) FROM public.eatery_item_options WHERE message_tr = 'köfte')`)
  await probe25('hellim price 80 on one dish', `UPDATE public.eatery_item_options SET price = 80 WHERE id = (SELECT min(id) FROM public.eatery_item_options WHERE message_tr = 'hellim')`)
  await probe25('an extra disabled by hand', `UPDATE public.eatery_item_options SET is_available = false WHERE id = (SELECT min(id) FROM public.eatery_item_options WHERE kind = 'extra')`)
  await probe25('a refused extra (cheddar) back', `INSERT INTO public.eatery_item_options (item_id, kind, label_i18n, message_tr, price) SELECT item_id, 'extra', label_i18n, 'cheddar', 10 FROM public.eatery_item_options WHERE message_tr = 'hellim' LIMIT 1`)
  await probe25('dana bacon back on Big Pork (5 dana bacon extras)', `INSERT INTO public.eatery_item_options (item_id, kind, label_i18n, message_tr, price, sort_order) SELECT i.id, 'extra', (SELECT label_i18n FROM public.eatery_item_options WHERE message_tr = 'dana bacon' LIMIT 1), 'dana bacon', 90, 4 FROM public.eatery_menu_items i WHERE i.name = '${BP}'`)
  await probe25('domuz bacon on a second dish (2 domuz bacon extras)', `UPDATE public.eatery_item_options SET message_tr = 'domuz bacon' WHERE id = (SELECT o.id FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id WHERE i.name = 'BBQ Smash Burger' AND o.message_tr = 'dana bacon')`)
  await probe25('a removal deleted (76 removals)', `DELETE FROM public.eatery_item_options WHERE id = (SELECT min(id) FROM public.eatery_item_options WHERE kind = 'remove')`)
  await probe25('a sausage row priced 10', `UPDATE public.eatery_item_options SET price = 10 WHERE id = (SELECT min(id) FROM public.eatery_item_options WHERE message_tr = 'sosis tercihi: domuz')`)
  await probe25('a sausage row missing (5 free extras)', `DELETE FROM public.eatery_item_options WHERE id = (SELECT min(id) FROM public.eatery_item_options WHERE message_tr = 'sosis tercihi: normal')`)
  await probe25('a sausage label swapped (Domuz label on the normal row)', `UPDATE public.eatery_item_options SET label_i18n = (SELECT label_i18n FROM public.eatery_item_options WHERE message_tr = 'sosis tercihi: domuz' LIMIT 1) WHERE id = (SELECT min(id) FROM public.eatery_item_options WHERE message_tr = 'sosis tercihi: normal')`)
  await probe25('a removal added on a hot dog', `INSERT INTO public.eatery_item_options (item_id, kind, label_i18n, message_tr, price, max_qty) SELECT id, 'remove', (SELECT label_i18n FROM public.eatery_item_options WHERE kind = 'remove' LIMIT 1), 'turşusuz', NULL, 1 FROM public.eatery_menu_items WHERE name = 'Barbekü Soslu Hot Dog'`)
}
{
  const d = await after1225()
  await d.exec(`DELETE FROM public.schema_migrations_applied WHERE filename = '${NAME25}'`)
  t('token 1226 is red without its ledger row even though no row drift exists', await tok25(d), [false])
}

console.log('red-first refusals and mutants of 20261226 (each makes the apply FAIL, readable message):')
await refused25('20261224 not in the ledger', F1225, 'are not all in the ledger',
  async (d) => { await d.exec(`DELETE FROM public.schema_migrations_applied WHERE filename = '20261224_crunchy_express_menu_1122.sql'`) })
await refused25('partner not live', F1225, 'missing or not live',
  async (d) => { await d.exec(`UPDATE public.eatery_partners SET is_active = false WHERE id = '${CID}'`) })
await refused25('a hot dog missing', F1225, 'Trüf Mayonezli Hot Dog (0)',
  async (d) => { await d.exec(`DELETE FROM public.eatery_menu_items WHERE name = 'Trüf Mayonezli Hot Dog'`) })
await refused25('a description hand-edited', F1225, 'neither the 20261224 text nor the new one: Hot Dog Bacon Wrapped',
  async (d) => { await d.exec(`UPDATE public.eatery_menu_items SET description = 'x' WHERE name = 'Hot Dog Bacon Wrapped'`) })
await refused25('a hand-made priced sausage row on a hot dog', F1225, 'Barbekü Soslu Hot Dog has 1 option rows',
  async (d) => { await d.exec(`INSERT INTO public.eatery_item_options (item_id, kind, label_i18n, message_tr, price) SELECT id, 'extra', (SELECT label_i18n FROM public.eatery_item_options LIMIT 1), 'domuz sosis', 20 FROM public.eatery_menu_items WHERE name = 'Barbekü Soslu Hot Dog'`) })
await refused25('another dish lost an option (95 outside the hot dogs)', F1225, 'expected 96',
  async (d) => { await d.exec(`DELETE FROM public.eatery_item_options WHERE id = (SELECT min(id) FROM public.eatery_item_options WHERE kind = 'remove')`) })
await refused25('a label with 8 languages (eatery_option_label_valid / CHECK)', mutant25('r25lang', [['"Persian":"سوسیس: معمولی"', '"Farsi":"سوسیس: معمولی"']]), 'eatery_item_options_label_check')
await refused25('RED-FIRST: the INSERT writes price 5: the post-state raises', mutant25('r25price', [["SELECT v_item, 'extra', t->2, t->>0, 0, 1,", "SELECT v_item, 'extra', t->2, t->>0, 5, 1,"]]), 'after: sausage rows not matched exactly once')
await refused25('RED-FIRST: the UPDATE also touches another dish: the menu md5 raises', mutant25('r25menu', [["WHERE i.partner_id = c_id AND i.name = d->>0 AND i.description IS DISTINCT FROM d->>2;", "WHERE i.partner_id = c_id AND (i.name = d->>0 OR i.name = 'Vegan Semi Smash Burger') AND i.description IS DISTINCT FROM d->>2;"]]), 'after: the menu changed beyond the 2 descriptions')


console.log('\n20261296_crunchy_express_menu_site_1216 — on the 1226 state + the 20261224 prices + the 20261147 description')
const F96 = M('20261296_crunchy_express_menu_site_1216.sql')
const SQL96 = readFileSync(F96, 'utf8')
const NAME96 = '20261296_crunchy_express_menu_site_1216.sql'
const KIDS = 'Crunchy Kids Box'
const PORK = ['Big Pork Smash Burger', 'Hot Dog Bacon Wrapped']
// [dish, price before, price after, text before, text after]
const MENU96 = (() => { const a = SQL96.indexOf('$m$'), b = SQL96.indexOf('$m$', a + 3); if (a < 0 || b < 0) throw new Error('1296 menu literal missing'); return JSON.parse(SQL96.slice(a + 3, b)) })()
const row96 = (n) => { const r = MENU96.find(x => x[0] === n); if (!r) throw new Error('1296 row missing: ' + n); return r }
// The live menu before this file: 20261147's description and 20261224's 3 prices on top of the 1226 state.
const before96 = async () => { const d = await after1225()
  await d.exec(`UPDATE public.eatery_menu_items SET price = CASE name WHEN 'Acılı Soğan Halkası (8 Adet)' THEN 200 WHEN 'Acılı Soğan Halkası (12 Adet)' THEN 280 ELSE 250 END
      WHERE name IN ('Acılı Soğan Halkası (8 Adet)', 'Acılı Soğan Halkası (12 Adet)', 'Nutella Smash');
    UPDATE public.eatery_menu_items SET description = ${lit(row96('Crunchy Burger')[3])} WHERE name = 'Crunchy Burger';
    UPDATE public.eatery_partners SET menu_verified_on = DATE '2026-11-22' WHERE id = '${CID}';
    INSERT INTO public.schema_migrations_applied (filename, checksum) VALUES ('20261147_crunchy_burger_description_tr.sql', 'x') ON CONFLICT DO NOTHING;`)
  return d }
const after1296 = async () => { const d = await before96(); const r = await applyFile(d, F96); if (!r.ok) throw new Error('1296: ' + r.msg); return d }
const tok96 = async (d) => { try { return (await q(d, globalThis.TOK96)).map(r => r.ok) } catch (e) { return String(e.message).split('\n')[0] } }
const led96 = async (d) => (await q(d, `SELECT count(*)::int n FROM public.schema_migrations_applied WHERE filename = '${NAME96}'`))[0].n
const vdate = async (d) => (await q(d, `SELECT menu_verified_on::text v FROM public.eatery_partners WHERE id = '${CID}'`))[0].v
const items96 = (d) => q(d, `SELECT id::int id, name, description, price::float8 price, is_available av FROM public.eatery_menu_items WHERE partner_id = '${CID}' ORDER BY id`)
const opts96 = (d) => q(d, `SELECT to_jsonb(o)::text j, o.is_available av FROM public.eatery_item_options o ORDER BY o.id`)

const d96 = await before96()
const i0 = await items96(d96), o0 = await opts96(d96)
t('before: 51 dishes shown, 102 options shown, token red', [i0.filter(x => x.av).length, o0.filter(x => x.av).length, await tok96(d96)], [51, 102, [false]])
t('the "before" prices and texts are the ones the earlier migrations left', MENU96.map(x => { const i = i0.find(y => y.name === x[0]); return [x[0], i?.price, i?.description] }), MENU96.map(x => [x[0], x[1], x[3]]))
t('50 dishes in the file, 32 prices change, every one down', [new Set(MENU96.map(x => x[0])).size, MENU96.filter(x => x[1] !== x[2]).length, MENU96.filter(x => x[2] > x[1]).length], [50, 32, 0])
t('verify_schema 1296 token with the table MISSING: no error, red', await (async () => { const d = await freshDb(FIXTURE); return tok96(d) })(), [false])
const r96 = await applyFile(d96, F96)
console.log('  apply:', r96.ok ? 'ok' : r96.msg)
t('1296 applies cleanly', r96, { ok: true, msg: null })
const i1 = await items96(d96), o1 = await opts96(d96)
t('hidden = Kids Box only, row kept at its price', [i1.filter(x => !x.av).map(x => [x.name, x.price]), i1.length], [[[KIDS, 450]], 51])
t('BBQ Smash and Trüf Smash shown at 820 / 850', i1.filter(x => ['BBQ Smash Burger', 'Trüf Smash Burger'].includes(x.name)).map(x => [x.name, x.price, x.av]), [['BBQ Smash Burger', 820, true], ['Trüf Smash Burger', 850, true]])
t('all 50 hold the site price and text', MENU96.map(x => { const i = i1.find(y => y.name === x[0]); return [x[0], i.price, i.description] }), MENU96.map(x => [x[0], x[2], x[4]]))
t('the pork note stays on exactly the 2 pork dishes', i1.filter(x => /\(Domuz eti içerir\.\)$/.test(x.description || '')).map(x => x.name).sort(), PORK)
t('no id or name changed; no option changed in any column', [i1.map(x => [x.id, x.name]), o1], [i0.map(x => [x.id, x.name]), o0])
t('date, ledger, tokens 1226 + 1296', [await vdate(d96), await led96(d96), await tok25(d96), await tok96(d96)], ['2026-12-21', 1, [true], [true]])
const s96 = await state(d96)
t('1296 applies a SECOND time, writes nothing', [await applyFile(d96, F96), (await state(d96)).opts_md5, (await state(d96)).menu_md5], [{ ok: true, msg: null }, s96.opts_md5, s96.menu_md5])
// Every OTHER crunchy row of verify_schema keeps its verdict: a data change must not turn an older file's row red (1224 pinned Nutella 250).
const OTHER96 = VS37.split(/^    UNION ALL SELECT (?='2026)/m).slice(1).map(x => x.split(/^    -- /m)[0])
  .filter(x => /^'\d{8}_crunchy_/.test(x) && !/^'(20261296|20261320)_/.test(x))
const verdicts96 = async (d) => Object.fromEntries(await Promise.all(OTHER96.map(async x => {
  const name = x.slice(1, x.indexOf("'", 1))
  return [name, (await q(d, `SELECT z.ok FROM (SELECT ${x}) z(migration, object, ok)`))[0].ok]
})))
{
  const d = await before96()
  // the 1224 row counts sections and tags the stand-in lacks: give the fixture dishes them, as 20261124 / 20261224 did on production
  await d.exec(`ALTER TABLE public.eatery_menu_items ADD COLUMN IF NOT EXISTS role text, ADD COLUMN IF NOT EXISTS protein text, ADD COLUMN IF NOT EXISTS spicy boolean;
    ALTER TABLE public.eatery_partners ADD COLUMN IF NOT EXISTS order_status_enabled boolean DEFAULT true;
    INSERT INTO public.schema_migrations_applied (filename, checksum) VALUES ('20261224_crunchy_express_menu_1122.sql', 'x') ON CONFLICT DO NOTHING;
    UPDATE public.eatery_menu_items SET role = CASE WHEN n <= 29 THEN 'main' ELSE 'side' END, protein = 'chicken', spicy = false
      FROM (SELECT id nid, row_number() OVER (ORDER BY name IN ('Trüf Mayonezli Hot Dog', 'Barbekü Soslu Hot Dog'), id) n FROM public.eatery_menu_items) k WHERE nid = id AND n <= 49`)
  const v0 = await verdicts96(d), r = await applyFile(d, F96), v1 = await verdicts96(d)
  console.log('  older crunchy rows:', JSON.stringify(v0))
  t('the 1224 row is green before 1296 (positive control)', v0['20261224_crunchy_express_menu_1122'], true)
  t(`none of the ${OTHER96.length} older crunchy rows changes its verdict`, [r.ok, v1], [true, v0])
}
for (const [name, sql] of [
  ['Kids Box shown again', `UPDATE public.eatery_menu_items SET is_available = true WHERE name = '${KIDS}'`],
  ['BBQ Smash hidden', `UPDATE public.eatery_menu_items SET is_available = false WHERE name = 'BBQ Smash Burger'`],
  ['an old price back', `UPDATE public.eatery_menu_items SET price = 620 WHERE name = 'Crunchy Burger'`],
  ['an old text back', `UPDATE public.eatery_menu_items SET description = ${lit(row96('Cheeseme Chicken Burger')[3])} WHERE name = 'Cheeseme Chicken Burger'`],
  ['the pork note gone from Big Pork', `UPDATE public.eatery_menu_items SET description = replace(description, ' (Domuz eti içerir.)', '') WHERE name = 'Big Pork Smash Burger'`],
  ['the Cypriot text cut back', `UPDATE public.eatery_menu_items SET description = ${lit(CY0)} WHERE name = 'Cypriot Smash Burger'`],
  ['the pork note gone from Bacon Wrapped', `UPDATE public.eatery_menu_items SET description = ${lit(BW0)} WHERE name = 'Hot Dog Bacon Wrapped'`],
  ['the date moved back', `UPDATE public.eatery_partners SET menu_verified_on = DATE '2026-12-16' WHERE id = '${CID}'`],
]) { const d = await after1296(); const g = await tok96(d); await d.exec(sql); t(`token 1296 turns red on: ${name}`, [g, await tok96(d)], [[true], [false]]) }
const mutant96 = (name, pairs) => { let x = SQL96
  for (const [from, to] of pairs) { const n = x.split(from).length - 1; if (n !== 1) { bad++; console.log(`  ✗ ${name}: anchor ${JSON.stringify(from.slice(0, 70))} found ${n}x`); return null } x = x.replace(from, () => to) }
  const p = join(dir, name + '.sql'); writeFileSync(p, x); return p }
const refused96 = async (name, file, want, prep = '') => { if (!file) return
  const d = await before96(); if (prep) await d.exec(prep)
  const b = await state(d), v = await vdate(d), r = await applyFile(d, file)
  await d.exec('ROLLBACK').catch(() => {}); await d.exec('RESET ROLE').catch(() => {})
  const a = await state(d)
  t(`${name}: FAILS with "${want}", nothing written`, [r.ok, (r.msg || '').includes(want), a.opts_md5 === b.opts_md5, a.menu_md5 === b.menu_md5, await vdate(d) === v, await led96(d)], [false, true, true, true, true, 0])
  if (!(r.msg || '').includes(want)) console.log('      ' + r.msg) }
await refused96('20261226 not in the ledger', F96, 'not all in the ledger', `DELETE FROM public.schema_migrations_applied WHERE filename = '${NAME25}'`)
await refused96('partner not live', F96, 'missing or not live', `UPDATE public.eatery_partners SET is_active = false WHERE id = '${CID}'`)
await refused96('a later menu read', F96, 'later than this file', `UPDATE public.eatery_partners SET menu_verified_on = DATE '2026-12-22' WHERE id = '${CID}'`)
await refused96('Kids Box at another price', F96, 'Kids Box does not have the price', `UPDATE public.eatery_menu_items SET price = 460 WHERE name = '${KIDS}'`)
await refused96('a hand-set price', F96, 'neither the old one nor the new one: Patates Kızartması (180.00)', `UPDATE public.eatery_menu_items SET price = 180 WHERE name = 'Patates Kızartması'`)
await refused96('a dish the site does not list', F96, 'not in this file: Sufle', `INSERT INTO public.eatery_menu_items (partner_id, section, name, price) VALUES ('${CID}', 'Tatlılar', 'Sufle', 200)`)
await refused96('a dish already hidden', F96, 'hidden or not in this file: Crunchy Box', `UPDATE public.eatery_menu_items SET is_available = false WHERE name = 'Crunchy Box'`)
await refused96('a text hand-edited', F96, 'neither the old text nor the new one: Cheeseme', `UPDATE public.eatery_menu_items SET description = 'x' WHERE name = 'Cheeseme Chicken Burger'`)
await refused96('an option hidden', F96, 'exactly 102 shown options', `UPDATE public.eatery_item_options SET is_available = false WHERE id = (SELECT min(id) FROM public.eatery_item_options)`)
await refused96('RED-FIRST the pork note missing from the file', mutant96('r96pork', [[JSON.stringify(row96('Big Pork Smash Burger')[4]), JSON.stringify(row96('Big Pork Smash Burger')[4].replace(' (Domuz eti içerir.)', ''))]]), '1 with the pork note')
await refused96('RED-FIRST the hide also takes Express Smash', mutant96('r96hide', [['WHERE partner_id = c_id AND name = c_hidden AND is_available;', "WHERE partner_id = c_id AND name IN (c_hidden, 'Express Smash Burger') AND is_available;"]]), "after: the menu is not today's menu")
await refused96('RED-FIRST the prices are not written', mutant96('r96price', [['SET price = (d->>2)::numeric, description', 'SET price = i.price, description']]), "after: the menu is not today's menu")
{
  const d = await before96(); await d.exec(`UPDATE public.eatery_menu_items SET price = 600 WHERE name = 'Crunchy Burger'`)
  t('applies when one price is already the new one', [await applyFile(d, F96), await tok96(d)], [{ ok: true, msg: null }, [true]])
}

console.log('\n20261320_crunchy_express_options_site_1221 — on the 1296 state')
const F20 = M('20261320_crunchy_express_options_site_1221.sql')
const SQL20 = readFileSync(F20, 'utf8')
const NAME20 = '20261320_crunchy_express_options_site_1221.sql'
const NINE = ['Arabic', 'English', 'French', 'German', 'Greek', 'Persian', 'Russian', 'Spanish', 'Turkish']
const after1320 = async () => { const d = await after1296(); const r = await applyFile(d, F20); if (!r.ok) throw new Error('1320: ' + r.msg); return d }
const tok20 = async (d) => { try { return (await q(d, globalThis.TOK20)).map(r => r.ok) } catch (e) { return String(e.message).split('\n')[0] } }
const led20 = async (d) => (await q(d, `SELECT count(*)::int n FROM public.schema_migrations_applied WHERE filename = '${NAME20}'`))[0].n
const rows20 = (d) => q(d, `SELECT o.id::int id, i.name dish, o.kind, o.message_tr msg, o.price::float8 price, o.max_qty qty, o.sort_order ord, o.is_available av, o.label_i18n lab FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id ORDER BY o.id`)
const show20 = (x) => `${x.dish} ${x.kind} "${x.msg}" ${x.price ?? '-'} ${x.av ? 'shown' : 'hidden'}`

const d20 = await after1296()
const p0 = await rows20(d20), m20 = (await state(d20)).menu_md5
t('before: token red, 1296 token green', [await tok20(d20), await tok96(d20)], [[false], [true]])
t('verify_schema 1320 token with the table MISSING: no error, red', await (async () => { const d = await freshDb(FIXTURE); return tok20(d) })(), [false])
const r20 = await applyFile(d20, F20)
console.log('  apply:', r20.ok ? 'ok' : r20.msg)
t('1320 applies cleanly', r20, { ok: true, msg: null })
const p1 = await rows20(d20)
console.log('  row md5:', (await q(d20, `SELECT md5(string_agg(concat_ws('|', i.name, o.kind, o.message_tr, o.price::float8, o.max_qty, o.sort_order, o.is_available, o.label_i18n::text), chr(10) ORDER BY i.name COLLATE "C", o.kind COLLATE "C", o.message_tr COLLATE "C")) m FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id`))[0].m)
const chg = p1.filter(x => JSON.stringify(x) !== JSON.stringify(p0.find(y => y.id === x.id)))
for (const x of chg) { const y = p0.find(z => z.id === x.id); console.log(`    ${y ? show20(y) : '(new)'}  →  ${show20(x)}`) }
t('exactly the 7 rows Berke listed', chg.map(show20).sort(), [
  'Buffalo Nachos extra "eritilmiş peynir sos" 100 shown', 'Cheeseme Chicken Burger remove "peynir sossuz" - shown', 'Crunchy BBQ Chicken Burger remove "ranch sossuz" - shown',
  'Crunchy Classic Nachos extra "eritilmiş peynir sos" 100 shown', 'Hot Honey Nachos extra "eritilmiş peynir sos" 100 shown', 'TNT Chicken Burger remove "peynirsiz" - hidden',
  'Truffle Chicken Burger remove "frenk soğansız" - hidden'].sort())
t('no row deleted, one row new, ids kept', [p1.length, p0.every(x => p1.some(y => y.id === x.id && y.dish === x.dish))], [103, true])
t('new and reworded labels: nine languages; ranch label = Buffalo\'s', [chg.filter(x => /sossuz/.test(x.msg)).map(x => Object.keys(x.lab).sort()), p1.find(x => x.dish === 'Crunchy BBQ Chicken Burger' && x.msg === 'ranch sossuz').lab],
  [[NINE, NINE], p0.find(x => x.dish === 'Buffalo Chicken Burger' && x.msg === 'ranch sossuz').lab])
t('Crunchy BBQ removals in order', p1.filter(x => x.dish === 'Crunchy BBQ Chicken Burger').sort((x, y) => x.ord - y.ord).map(x => x.msg), ['peynirsiz', 'çıtır soğansız', 'barbekü sossuz', 'turşusuz', 'ranch sossuz'])
t('no dish changed, ledger row, tokens 1226 + 1296 + 1320 green', [(await state(d20)).menu_md5 === m20, await led20(d20), await tok25(d20), await tok96(d20), await tok20(d20)], [true, 1, [true], [true], [true]])
const s20 = await state(d20)
t('1320 applies a SECOND time, writes nothing', [await applyFile(d20, F20), (await state(d20)).opts_md5, (await state(d20)).seq], [{ ok: true, msg: null }, s20.opts_md5, s20.seq])
await probes20()
for (const [name, sql] of [
  ['the nachos extra back at 110', `UPDATE public.eatery_item_options SET price = 110 WHERE id = (SELECT min(id) FROM public.eatery_item_options WHERE message_tr = 'eritilmiş peynir sos')`],
  ['"frenk soğansız" shown again', `UPDATE public.eatery_item_options SET is_available = true WHERE message_tr = 'frenk soğansız'`],
  ['one language of a label changed', `UPDATE public.eatery_item_options SET label_i18n = label_i18n || '{"German":"Kaese"}' WHERE message_tr = 'peynir sossuz'`],
]) { const d = await after1320(); const g = await tok20(d); await d.exec(sql); t(`token 1320 turns red on: ${name}`, [g, await tok20(d)], [[true], [false]]) }
const mutant20 = (name, from, to) => { const n = SQL20.split(from).length - 1; if (n !== 1) { bad++; console.log(`  ✗ ${name}: anchor found ${n}x`); return null }
  const p = join(dir, name + '.sql'); writeFileSync(p, SQL20.replace(from, () => to)); return p }
const refused20 = async (name, file, want, prep = '') => { if (!file) return
  const d = await after1296(); if (prep) await d.exec(prep)
  const b = await state(d), r = await applyFile(d, file)
  await d.exec('ROLLBACK').catch(() => {}); await d.exec('RESET ROLE').catch(() => {})
  const a = await state(d)
  t(`${name}: FAILS with "${want}", nothing written`, [r.ok, (r.msg || '').includes(want), a.opts_md5 === b.opts_md5, a.menu_md5 === b.menu_md5, await led20(d)], [false, true, true, true, 0])
  if (!(r.msg || '').includes(want)) console.log('      ' + r.msg) }
await refused20('20261296 not applied', F20, 'not in the ledger', `DELETE FROM public.schema_migrations_applied WHERE filename = '${NAME96}'`)
await refused20('the menu sauce at another price', F20, 'is not 100', `UPDATE public.eatery_menu_items SET price = 110 WHERE name = 'Eritilmiş Peynir Sos'`)
await refused20('a nachos extra at an unknown price', F20, 'found 2 times, expected 3', `UPDATE public.eatery_item_options SET price = 120 WHERE id = (SELECT min(id) FROM public.eatery_item_options WHERE message_tr = 'eritilmiş peynir sos')`)
await refused20('TNT without its smoke cheese removal', F20, 'füme peynirsiz', `UPDATE public.eatery_item_options SET is_available = false WHERE message_tr = 'füme peynirsiz'`)
await refused20('RED-FIRST the hide takes every "peynirsiz"', mutant20('r20hide', 'SET is_available = false WHERE id = ANY (v_hide) AND is_available;', "SET is_available = false WHERE (id = ANY (v_hide) OR message_tr = 'peynirsiz') AND is_available;"), "after: the options are not today's options")
await refused20('RED-FIRST a label with 8 languages', mutant20('r20lang', '"Persian":"سس پنیر"', '"Farsi":"سس پنیر"'), 'eatery_item_options_label_check')
await refused20('RED-FIRST the new row is not written', mutant20('r20add', "WHERE NOT EXISTS (SELECT 1 FROM public.eatery_item_options WHERE item_id = v_bbq", "WHERE false AND NOT EXISTS (SELECT 1 FROM public.eatery_item_options WHERE item_id = v_bbq"), 'anon reads 100 shown options')

console.log(bad ? `\n${bad} FAILED` : '\nall green')
process.exit(bad ? 1 : 0)
