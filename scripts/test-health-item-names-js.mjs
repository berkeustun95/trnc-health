// The JS renderer (scripts/lib/health-verdict.mjs, which writes the GitHub issue line) and the SQL renderer (data_job_checks_text of
// 20261253, which writes the push) must print the SAME line for the same item. Same fixtures through both, on PGlite (PostgreSQL 18).
//   node scripts/test-health-item-names-js.mjs
import { cleanItemName as cleanName } from './lib/health-item-name.mjs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from './lib/daily-health-chain.mjs'
import { renderItems, readNames, writeNames } from './lib/health-verdict.mjs'

let fail = 0
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  ${ok ? '✓' : '✗'} ${name}: ${JSON.stringify(got)}${ok ? '' : `  WANT ${JSON.stringify(want)}`}`)
}
const db = await build(5)
await db.exec(`INSERT INTO public.eatery_partners (slug, name, is_active) VALUES
  ('name-30', repeat('b', 30), true), ('name-31', repeat('c', 31), true), ('name-long', repeat('Abcdefghij', 4), true),
  ('name-uni', repeat('ş', 31), true), ('nl-name', E'Line\\nBreak\\r\\x01X', true), ('pad-nl', E'\\n Pad \\n', true),
  ('blank-name', E' \\n ', true), ('hostile', 'Cafe @x https://evil.example/y', true), ('bidi', E'Ca\\u202Efe\\u2028X', true), ('brace-name', 'A{days}B{item}C{n}', true)`)
const partners = (await db.query('SELECT slug, name, is_active FROM public.eatery_partners')).rows
// what the check scripts write: only an ACTIVE partner, cleaned
const names = {}
for (const p of partners) if (p.is_active) { const n = cleanName(p.name); if (n) names[p.slug] = n }

const NOW = '2026-12-01 05:07:00+00'
const TODAY = '2026-12-01'
const sqlText = async item => (await db.query(`SELECT public.data_job_checks_text($1::jsonb, $2::timestamptz) t`, [JSON.stringify([{ check: 'eatery_menu', ...item }]), NOW])).rows[0].t
const m = (slug, at = '2026-10-30') => ({ code: 'eatery_menu_old', kind: 'ada', item: slug, ...(at ? { at } : {}) })
const cases = [
  ['Bidda, 32 days', m('bidda-badadez')],
  ['inactive partner', m('shut-partner')],
  ['slug that is not in the table', m('zz-nobody')],
  ['no item (as before)', { code: 'eatery_menu_old', kind: 'ada', at: '2026-10-30' }],
  ['item without a date', m('bidda-badadez', null)],
  ['future date', m('bidda-badadez', '2026-12-05')],
  ['same day', m('bidda-badadez', '2026-12-01')],
  ['name of exactly 30', m('name-30')],
  ['name of 31 is cut', m('name-31')],
  ['long name is cut', m('name-long')],
  ['unicode name is cut by characters', m('name-uni')],
  ['control characters become spaces', m('nl-name')],
  ['surrounding newlines are trimmed', m('pad-nl')],
  ['blank name', m('blank-name')],
  ['hostile name: @ and a link', m('hostile')],
  ['hostile name: bidi override and line separator', m('bidi')],
  ['a name that looks like placeholders', m('brace-name')],
  ['site unreadable (outside)', { code: 'eatery_site_down', kind: 'outside', since: '2026-11-29', item: 'bidda-badadez' }],
  ['site unreadable, 3+ days', { code: 'eatery_site_down', kind: 'outside', since: '2026-11-20', item: 'bidda-badadez' }],
  ['site read broken', { code: 'eatery_site_read', kind: 'ada', item: 'bidda-badadez' }],
  ['cart id gone', { code: 'eatery_id_gone', kind: 'ada', item: 'bidda-badadez' }],
  ['item has no id', { code: 'eatery_no_id', kind: 'ada', item: 'bidda-badadez' }],
  ['no site reader', { code: 'eatery_no_reader', kind: 'ada', item: 'bidda-badadez' }],
]
for (const [name, it] of cases) t(name, renderItems([it], TODAY, names)[0], await sqlText(it))
t('Bidda line is the one in the brief', renderItems([m('bidda-badadez')], TODAY, names)[0], 'ADA: Eatery: Bidda Badadez menu 32 days old')
// the issue line itself (what GitHub shows), pinned to the exact text, with no mention or link left in it
const hostile = renderItems([m('hostile')], TODAY, names)[0]
t('issue line: hostile name is sanitised', hostile, 'ADA: Eatery: Cafe x https evil example y menu 32 days old')
t('issue line: no @ and no ://', /@|:\/\//.test(hostile), false)
t('issue line: U+202E / U+2028 are stripped', /[\u202e\u2028]/.test(renderItems([m('bidi')], TODAY, names)[0]), false)
// names.json round trip: write hostile, read back sanitised; a hand-edited file with a raw hostile name is refused (generic wording)
{
  const dir = mkdtempSync(join(tmpdir(), 'hn-')); const env = { HEALTH_VERDICT_DIR: dir }
  writeNames({ hostile: 'Cafe @x https://evil.example/y' }, { env })
  t('names.json: stored sanitised', readNames(env).hostile, 'Cafe x https evil example y')
  const { writeFileSync } = await import('node:fs'); writeFileSync(join(dir, 'names.json'), JSON.stringify({ hostile: 'Cafe @x' }))
  t('names.json: a raw name in the file is refused', Object.keys(readNames(env)), [])
  rmSync(dir, { recursive: true, force: true })
}
// positive control: the comparison can fail (a deliberately different JS name must differ from SQL's)
t('control: a wrong name is detected', renderItems([m('bidda-badadez')], TODAY, { 'bidda-badadez': 'Other' })[0] === await sqlText(m('bidda-badadez')), false)
await db.close()
console.log(fail ? `\n  ${fail} failure(s).` : '\n  JS and SQL renderers agree.')
process.exit(fail ? 1 : 0)
