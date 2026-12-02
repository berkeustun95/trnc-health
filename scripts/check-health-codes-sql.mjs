// The SQL copy of the daily-health vocabulary must equal scripts/lib/health-verdict.mjs.
// One fact, one owner: the JS file owns CODES / CHECK_KEYS; the migrations carry a generated copy: the CURRENT spec literal
// (between the health-codes markers) is in 20261253 (it replaced 20261250's, adding the `item` flag), the generic label rows
// are 20261250's INSERT, the named label_item rows are 20261253's UPDATE. Pre-push; offline; no DB.
// `--selftest` proves each comparison can go red.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { CODES, CHECK_KEYS } from './lib/health-verdict.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const MIG = join(ROOT, 'supabase/migrations/20261253_daily_health_item_names.sql')
const MIG_LABELS = join(ROOT, 'supabase/migrations/20261250_daily_health_checks.sql')
const BEGIN = '-- health-codes:begin', END = '-- health-codes:end'

export function problems(sql, codes = CODES, keys = CHECK_KEYS, labelsSql = readFileSync(MIG_LABELS, 'utf8')) {
  const out = []
  const a = sql.indexOf(BEGIN), b = sql.indexOf(END)
  if (a < 0 || b < a) return ['health-codes markers missing or out of order']
  const m = sql.slice(a + BEGIN.length, b).match(/'(\{[\s\S]*\})'::jsonb/)
  if (!m) return ['spec literal not found between the markers']
  let spec
  try { spec = JSON.parse(m[1]) } catch (e) { return ['spec literal is not valid JSON: ' + e.message] }
  const wantChecks = [...Object.keys(keys), 'setup']
  if (JSON.stringify(spec.checks) !== JSON.stringify(wantChecks)) out.push(`spec checks ${JSON.stringify(spec.checks)} != ${JSON.stringify(wantChecks)}`)
  const sc = spec.codes || {}
  for (const [c, s] of Object.entries(codes)) {
    const want = { kinds: s.kinds, n: !!s.allowsN, at: !!s.allowsAt, old: !!s.allowsOld, item: !!s.allowsItem }
    if (!(c in sc)) out.push(`spec lacks code ${c}`)
    else if (JSON.stringify(sc[c]) !== JSON.stringify(want)) out.push(`spec ${c}: ${JSON.stringify(sc[c])} != ${JSON.stringify(want)}`)
  }
  for (const c of Object.keys(sc)) if (!(c in codes)) out.push(`spec has code ${c} that health-verdict.mjs lacks`)
  const ins = labelsSql.match(/INSERT INTO public\.data_job_check_labels \(code, label\) VALUES([\s\S]*?);\s*\n/)
  if (!ins) return [...out, 'label INSERT not found']
  const rows = [...ins[1].matchAll(/\(\s*'([^']+)'\s*,\s*'((?:[^']|'')*)'\s*\)/g)].map(r => [r[1], r[2].replace(/''/g, "'")])
  const seen = new Map(rows)
  if (seen.size !== rows.length) out.push('duplicate label code in the INSERT')
  for (const [c, s] of Object.entries(codes)) {
    if (!seen.has(c)) out.push(`no label row for ${c}`)
    else if (seen.get(c) !== s.label) out.push(`label ${c}: ${JSON.stringify(seen.get(c))} != ${JSON.stringify(s.label)}`)
  }
  for (const c of seen.keys()) if (!(c in codes)) out.push(`label row for unknown code ${c}`)
  const upd = sql.match(/UPDATE public\.data_job_check_labels l SET label_item = v\.label_item\s+FROM \(VALUES([\s\S]*?)\) AS v\(code, label_item\)/)
  if (!upd) return [...out, 'label_item UPDATE not found']
  const named = [...upd[1].matchAll(/\(\s*'([^']+)'\s*,\s*'((?:[^']|'')*)'\s*\)/g)].map(r => [r[1], r[2].replace(/''/g, "'")])
  const nm = new Map(named)
  if (nm.size !== named.length) out.push('duplicate code in the label_item UPDATE')
  for (const [c, s] of Object.entries(codes)) {
    if (s.labelItem === undefined) { if (nm.has(c)) out.push(`label_item set for ${c}, which has no labelItem in JS`) }
    else if (!nm.has(c)) out.push(`no label_item row for ${c}`)
    else if (nm.get(c) !== s.labelItem) out.push(`label_item ${c}: ${JSON.stringify(nm.get(c))} != ${JSON.stringify(s.labelItem)}`)
    if ((s.labelItem !== undefined) !== !!s.allowsItem) out.push(`${c}: labelItem and allowsItem disagree in JS`)
  }
  for (const c of nm.keys()) if (!(c in codes)) out.push(`label_item row for unknown code ${c}`)
  return out
}

function selftest() {
  const sql = readFileSync(MIG, 'utf8')
  const lsql = readFileSync(MIG_LABELS, 'utf8')
  let bad = 0
  const expect = (name, p, red) => { const r = problems(...p); const ok = red ? r.length > 0 : r.length === 0; if (!ok) bad++; console.log(`${ok ? '✓' : '✗'} ${name}${r.length ? '  -> ' + r[0] : ''}`) }
  const assert = (c, m) => { if (!c) throw new Error('selftest anchor missing: ' + m) }
  const cut = (from, to) => { assert(sql.includes(from), 'anchor ' + from); return sql.replace(from, to) }
  const cutL = (from, to) => { assert(lsql.includes(from), 'anchor ' + from); return lsql.replace(from, to) }
  expect('real files are clean', [sql], false)
  expect('a label changed', [sql, CODES, CHECK_KEYS, cutL("'Novest: sync stale'", "'Novest: sync old'")], true)
  expect('a label row dropped', [sql, CODES, CHECK_KEYS, cutL("  ('novest_sync_stale', 'Novest: sync stale'),\n", '')], true)
  expect('a kind changed in the spec', [cut('"hotels_list_old": {"kinds":["ada"]', '"hotels_list_old": {"kinds":["outside"]')], true)
  expect('a flag flipped in the spec', [cut('"hotels_list_old": {"kinds":["ada"],"n":false', '"hotels_list_old": {"kinds":["ada"],"n":true')], true)
  expect('a code removed from the spec', [cut('    "hotels_list_old": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},\n', '')], true)
  expect('the item flag flipped on in the spec (a code JS does not name)', [cut('"hotels_list_old": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false}', '"hotels_list_old": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":true}')], true)
  expect('the item flag flipped off in the spec (a code JS names)', [cut('"eatery_no_id": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":true}', '"eatery_no_id": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false}')], true)
  expect('the item flag missing in the spec', [cut('"eatery_no_id": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":true}', '"eatery_no_id": {"kinds":["ada"],"n":false,"at":false,"old":false}')], true)
  expect('at dropped from eatery_menu_old in the spec', [cut('"eatery_menu_old": {"kinds":["ada"],"n":false,"at":true', '"eatery_menu_old": {"kinds":["ada"],"n":false,"at":false')], true)
  expect('a named label changed', [cut("'Eatery: {item} site unreadable'", "'Eatery: {item} site down'")], true)
  expect('a named label row dropped', [cut("    ('eatery_no_id', 'Eatery: {item} item has no id'),\n", '')], true)
  expect('a named label row added for a code JS does not name', [cut("    ('eatery_no_id', 'Eatery: {item} item has no id'),\n", "    ('eatery_no_id', 'Eatery: {item} item has no id'),\n    ('hotels_list_old', 'Hotels: {item} old'),\n")], true)
  expect('the label_item UPDATE removed', [cut('UPDATE public.data_job_check_labels l SET label_item', 'SELECT 1 -- label_item')], true)
  expect('a code added in JS only', [sql, { ...CODES, brand_new_code: { label: 'x', kinds: ['ada'] } }], true)
  expect('a named code whose JS flag allowsItem is missing', [sql, { ...CODES, eatery_no_id: { ...CODES.eatery_no_id, allowsItem: false } }], true)
  expect('a check key added in JS only', [sql, CODES, { ...CHECK_KEYS, brand_new_check: 'X' }], true)
  expect('markers removed', [sql.replace(BEGIN, '-- gone')], true)
  if (bad) { console.error(`selftest FAIL (${bad})`); process.exit(1) }
  console.log('selftest ok')
}

if (process.argv.includes('--selftest')) selftest()
else {
  const p = problems(readFileSync(MIG, 'utf8'))
  if (p.length) { console.error('health-codes: SQL copy differs from scripts/lib/health-verdict.mjs:\n  ' + p.join('\n  ')); process.exit(1) }
  console.log(`health-codes ok: ${Object.keys(CODES).length} codes, ${Object.keys(CHECK_KEYS).length} check keys match 20261250 + 20261253`)
}
