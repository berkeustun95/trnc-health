// The SQL copy of the daily-health vocabulary (20261250) must equal scripts/lib/health-verdict.mjs.
// One fact, one owner: the JS file owns CODES / CHECK_KEYS; the migration carries a generated copy
// (spec literal between the health-codes markers, plus the label rows). Pre-push; offline; no DB.
// `--selftest` proves each comparison can go red.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { CODES, CHECK_KEYS } from './lib/health-verdict.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const MIG = join(ROOT, 'supabase/migrations/20261250_daily_health_checks.sql')
const BEGIN = '-- health-codes:begin', END = '-- health-codes:end'

export function problems(sql, codes = CODES, keys = CHECK_KEYS) {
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
    const want = { kinds: s.kinds, n: !!s.allowsN, at: !!s.allowsAt, old: !!s.allowsOld }
    if (!(c in sc)) out.push(`spec lacks code ${c}`)
    else if (JSON.stringify(sc[c]) !== JSON.stringify(want)) out.push(`spec ${c}: ${JSON.stringify(sc[c])} != ${JSON.stringify(want)}`)
  }
  for (const c of Object.keys(sc)) if (!(c in codes)) out.push(`spec has code ${c} that health-verdict.mjs lacks`)
  const ins = sql.match(/INSERT INTO public\.data_job_check_labels \(code, label\) VALUES([\s\S]*?);\s*\n/)
  if (!ins) return [...out, 'label INSERT not found']
  const rows = [...ins[1].matchAll(/\(\s*'([^']+)'\s*,\s*'((?:[^']|'')*)'\s*\)/g)].map(r => [r[1], r[2].replace(/''/g, "'")])
  const seen = new Map(rows)
  if (seen.size !== rows.length) out.push('duplicate label code in the INSERT')
  for (const [c, s] of Object.entries(codes)) {
    if (!seen.has(c)) out.push(`no label row for ${c}`)
    else if (seen.get(c) !== s.label) out.push(`label ${c}: ${JSON.stringify(seen.get(c))} != ${JSON.stringify(s.label)}`)
  }
  for (const c of seen.keys()) if (!(c in codes)) out.push(`label row for unknown code ${c}`)
  return out
}

function selftest() {
  const sql = readFileSync(MIG, 'utf8')
  let bad = 0
  const expect = (name, p, red) => { const r = problems(...p); const ok = red ? r.length > 0 : r.length === 0; if (!ok) bad++; console.log(`${ok ? '✓' : '✗'} ${name}${r.length ? '  -> ' + r[0] : ''}`) }
  expect('real file is clean', [sql], false)
  const cut = (from, to) => { assert(sql.includes(from), 'anchor ' + from); return sql.replace(from, to) }
  const assert = (c, m) => { if (!c) throw new Error('selftest anchor missing: ' + m) }
  expect('a label changed', [cut("'Novest: sync stale'", "'Novest: sync old'")], true)
  expect('a label row dropped', [cut("  ('novest_sync_stale', 'Novest: sync stale'),\n", '')], true)
  expect('a kind changed in the spec', [cut('"hotels_list_old": {"kinds":["ada"]', '"hotels_list_old": {"kinds":["outside"]')], true)
  expect('a flag flipped in the spec', [cut('"hotels_list_old": {"kinds":["ada"],"n":false', '"hotels_list_old": {"kinds":["ada"],"n":true')], true)
  expect('a code removed from the spec', [cut('    "hotels_list_old": {"kinds":["ada"],"n":false,"at":false,"old":false},\n', '')], true)
  expect('a code added in JS only', [sql, { ...CODES, brand_new_code: { label: 'x', kinds: ['ada'] } }], true)
  expect('a check key added in JS only', [sql, CODES, { ...CHECK_KEYS, brand_new_check: 'X' }], true)
  expect('markers removed', [sql.replace(BEGIN, '-- gone')], true)
  if (bad) { console.error(`selftest FAIL (${bad})`); process.exit(1) }
  console.log('selftest ok')
}

if (process.argv.includes('--selftest')) selftest()
else {
  const p = problems(readFileSync(MIG, 'utf8'))
  if (p.length) { console.error('health-codes: SQL copy differs from scripts/lib/health-verdict.mjs:\n  ' + p.join('\n  ')); process.exit(1) }
  console.log(`health-codes ok: ${Object.keys(CODES).length} codes, ${Object.keys(CHECK_KEYS).length} check keys match 20261250`)
}
