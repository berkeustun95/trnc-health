// 20261159 (eatery_menu_items.partner_item_id) and the verify_schema tokens of 20261157 / 20261159, on the PGlite harness
// (PostgreSQL 18; prod is older — see supabase/CLAUDE.md). No partner seed: the chain holds Crunchy only.
// Red-first mutants assert their anchor exactly once. Run by hand:
//
//   node scripts/test-eatery-partner-item-id-sql.mjs
import { fileURLToPath } from 'node:url'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, basename } from 'node:path'
import { applyFile } from './migration-harness.mjs'
import { eateryChain, activateCrunchy, migration, apply, read } from './lib/eatery-sql-chain.mjs'

let bad = 0
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) bad++
  console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : `  — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`)
}
const q = async (d, sql) => (await d.query(sql)).rows
const dir = mkdtempSync(join(tmpdir(), 'pi-'))
// 20261159 wants 20261158 (a data seed it does not depend on for its schema work) in the ledger: recorded, not applied.
const ready = async (opts) => {
  const d = await eateryChain(opts)
  await activateCrunchy(d)
  await d.exec(`INSERT INTO public.schema_migrations_applied (filename, checksum) VALUES ('${basename(migration('20261158'))}', 'fixture')`)
  return d
}

console.log('20261159 — real file after the 1115 → 1157 chain')
const db = await ready()
t('applies cleanly (probes green)', await applyFile(db, migration('20261159')), { ok: true, msg: null })
await db.exec(`DELETE FROM public.schema_migrations_applied WHERE filename LIKE '20261159\\_%'`)
t('re-apply is clean', await applyFile(db, migration('20261159')), { ok: true, msg: null })

console.log('verify_schema.sql 1157 / 1159 tokens (sliced from the file, not retyped)')
const VS = readFileSync(fileURLToPath(new URL('../supabase/verify_schema.sql', import.meta.url)), 'utf8')
const start = VS.indexOf('    -- ── 1157: order_method'), end = VS.indexOf('    -- ── 1144: eatery_partners.order_method', start)
if (start < 0 || end < start) { bad++; console.log('  ✗ token anchors missing') }
// Only these two files' rows: later migrations' tokens sit inside the same span.
const own = VS.slice(start, end).split(/\n(?=    (?:UNION ALL SELECT '|-- ── ))/)
  .filter(p => /^    UNION ALL SELECT '(20261157|20261159)_/.test(p))
const TOK = `SELECT x.ok FROM (SELECT ''::text, ''::text, true WHERE false\n${own.join('\n')}\n) x(t, c, ok)`
const tok = async d => (await q(d, TOK)).map(r => r.ok)
t('the slice holds four 1157 tokens and one 1159 token', [own.filter(p => p.includes("'20261157_")).length, own.filter(p => p.includes("'20261159_")).length], [4, 1])
t('before 1157: all vacuously true', await tok(await ready({ with1157: false })), [true, true, true, true, true])
{
  const d = await ready()
  await apply(d, '20261159')
  t('after 1157 + 1159: all true', await tok(d), [true, true, true, true, true])
  await d.exec(`ALTER TABLE public.contact_events DROP CONSTRAINT contact_events_action_check;
    ALTER TABLE public.contact_events ADD CONSTRAINT contact_events_action_check CHECK (action IN ('call','order_website'));
    REVOKE INSERT (item_id) ON public.contact_events FROM anon;
    INSERT INTO public.eatery_menu_items (partner_id, section, name, adult_only) SELECT id, 'Drinks', 'Beer', true FROM public.eatery_partners WHERE slug = 'crunchy-express';
    DROP INDEX public.eatery_menu_items_partner_item_id_uniq;`)
  const rows = await tok(d)
  t('broken action set / grant / adult item / unique index: exactly four tokens go RED', [rows.filter(x => x === false).length, rows.length], [4, 5])
}

console.log('MUTANTS of 20261159 (each must be refused)')
const F1159 = read('20261159')
const refused = async (name, from, to, want) => {
  const n = F1159.split(from).length - 1
  if (n !== 1) { bad++; console.log(`  ✗ ${name}: anchor found ${n}x`); return }
  const p = join(dir, name.replace(/\W+/g, '_') + '.sql'); writeFileSync(p, F1159.replace(from, () => to))
  const r = await applyFile(await ready(), p)
  t(`${name}: FAILS with "${want}"`, [r.ok, (r.msg || '').includes(want)], [false, true])
  console.log(`      ${r.ok ? '(applied!)' : r.msg}`)
}
await refused('a URL-unsafe id allowed', `partner_item_id ~ '^[A-Za-z0-9_-]{1,64}$'`, `partner_item_id ~ '^.{1,64}$'`, 'a URL-unsafe partner_item_id was ACCEPTED')
await refused('index not unique', 'CREATE UNIQUE INDEX IF NOT EXISTS eatery_menu_items_partner_item_id_uniq', 'CREATE INDEX IF NOT EXISTS eatery_menu_items_partner_item_id_uniq', 'not a partial UNIQUE index')

if (bad) { console.log(`\n${bad} FAILED`); process.exit(1) }
console.log('\nall green')
