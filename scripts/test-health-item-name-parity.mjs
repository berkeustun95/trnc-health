// Parity + red-first for the partner-name sanitizer: JS cleanItemName (scripts/lib/health-item-name.mjs) vs SQL
// public.data_job_item_name (20261253), on a literal fixture table and a seeded fuzz, plus mutants of BOTH sides that must be noticed.
// By hand: node scripts/test-health-item-name-parity.mjs   (npm run daily-health:checks:sql:test runs it too). Offline; PGlite (PG 18).
// Evidence of: the two implementations agree on every input tried and each guard below was seen red. NOT evidence of: PG < 18 rendering
// (integer comparisons only, so none is expected), or the real partner rows.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { read, run, build, E } from './lib/daily-health-chain.mjs'
import { cleanItemName, NAME_MAX, RAW_MAX } from './lib/health-item-name.mjs'

const JS_PATH = fileURLToPath(new URL('./lib/health-item-name.mjs', import.meta.url))
const strip = s => s.replace(/^NOTIFY pgrst.*$/m, '')
const S = (...cps) => String.fromCodePoint(...cps)
let fail = 0
const t = (name, ok, extra = '') => { if (!ok) fail++; console.log(`  ${ok ? '✓' : '✗'} ${name}${extra ? `: ${extra}` : ''}`) }

assert.equal(NAME_MAX, 30); assert.equal(RAW_MAX, 200)

// raw -> expected (hand-written, never derived from either implementation)
const FIX = [
  ['Cafe @x', 'Cafe x'], ['@@@', null], ['Visit https://evil.example/y now', 'Visit https evil example y now'], ['www.evil.com', 'www evil com'],
  ['[a](http://x)', 'a http x'], ['![i](x)', 'i x'], ['`code`', 'code'], ['#123 Grill', '123 Grill'], ['GH-123 Bar', 'GH 123 Bar'],
  ['7-Eleven', '7-Eleven'], ['Food-24', 'Food 24'], ['St. Hilarion', 'St Hilarion'], ['A{days}B{item}C', 'A days B item C'],
  ['Tom & Jerry\'s, Bar-B', "Tom & Jerry's, Bar-B"], ['a--5', 'a- 5'], ['trailing-', 'trailing-'],
  [`a${S(0x202e)}b`, 'a b'], [`a${S(0x2066)}b${S(0x2069)}`, 'a b'], [`a${S(0x2028)}b`, 'a b'], [`a${S(0x2029)}b`, 'a b'], [`a${S(0x200b)}b`, 'a b'],
  [`a${S(0xfeff)}b`, 'a b'], [`${S(0xff20)}x`, 'x'], [`a${S(0xa0)}b`, 'a b'], [`a${S(0xad)}b`, 'a b'], [`a${S(0x3000)}b`, 'a b'],
  [`a${S(0xe0041)}b`, 'a b'], [`a${S(0xfe0f)}b`, 'a b'], [`a${S(0xe000)}b`, 'a b'], [`a${S(0xf0000)}b`, 'a b'],
  ['Line\nBreak\r\x01X', 'Line Break X'], ['Şişli Çorbacı Ğıda', 'Şişli Çorbacı Ğıda'], [`S${S(0x327)}ule`, `S${S(0x327)}ule`],
  ['Pizza 🍕 Place', 'Pizza 🍕 Place'], ['  padded   name  ', 'padded name'], ['', null], ['   ', null],
  ['b'.repeat(30), 'b'.repeat(30)], ['c'.repeat(31), `${'c'.repeat(29)}…`],
  [`${'a'.repeat(28)} dd`, `${'a'.repeat(28)}…`], [`${'a'.repeat(27)}  ${'d'.repeat(4)}`, `${'a'.repeat(27)} d…`],
  ['z'.repeat(250), `${'z'.repeat(29)}…`], [`${' '.repeat(200)}abc`, null], [`${'.'.repeat(199)}-5x`, '-'],
  ['ş'.repeat(31), `${'ş'.repeat(29)}…`], ['🍕'.repeat(31), `${'🍕'.repeat(29)}…`],
]

// seeded fuzz: an interesting pool incl. both sides of every range boundary
const B = [0x80, 0xa0, 0xad, 0x34f, 0x61c, 0x115f, 0x1160, 0x17b4, 0x17b5, 0x180b, 0x180f, 0x2000, 0x200f, 0x2028, 0x202f, 0x205f, 0x206f, 0x3000, 0x3164,
  0xfe00, 0xfe0f, 0xfe50, 0xfe6f, 0xfeff, 0xff00, 0xffef, 0xfff0, 0xffff, 0xe000, 0xf8ff, 0x1d173, 0x1d17a, 0xe0000, 0xe0fff, 0xf0000, 0x10ffff]
const POOL = [
  ...B.flatMap(b => [b - 1, b, b + 1]).filter(c => c >= 1 && c <= 0x10ffff && !(c >= 0xd800 && c <= 0xdfff)),
  ...Array.from({ length: 127 }, (_, i) => i + 1), 0x7f, 0xff, 0x100, 0x131, 0x15e, 0x15f, 0x11e, 0x11f, 0x327, 0x1f600, 0x1f355, 0x10000, 0xd7ff, 0xfffd, 0x2026, 0x1d172, 0x1d17b,
  ...[32, 32, 32, 45, 45, 45, 49, 50, 57, 48, 64, 35, 46, 58, 47, 65, 97, 90, 122, 38, 39, 44],
]
const rng = seed => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let x = Math.imul(seed ^ (seed >>> 15), 1 | seed); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296 }
const FUZZ_N = 3000
const mkFuzz = () => {
  const r = rng(20261253)
  return Array.from({ length: FUZZ_N }, () => {
    const p = r()
    const len = p < 0.4 ? 1 + Math.floor(r() * 12) : p < 0.8 ? 12 + Math.floor(r() * 34) : Math.floor(r() * 260)
    let s = ''
    for (let i = 0; i < len; i++) s += String.fromCodePoint(POOL[Math.floor(r() * POOL.length)])
    return s
  })
}
const FUZZ = mkFuzz()

const sqlAll = async (db, inputs) => {
  const rows = (await db.query('SELECT u.i, public.data_job_item_name(u.t) AS r FROM unnest($1::text[]) WITH ORDINALITY u(t, i) ORDER BY u.i', [inputs])).rows
  assert.equal(rows.length, inputs.length)
  return rows.map(x => x.r)
}
// returns the first problems: fixture misses for the given side, and the first JS-vs-SQL fuzz mismatch
const measure = async (db, js) => {
  const out = { fixSql: null, fixJs: null, fuzz: null }
  const fs = await sqlAll(db, FIX.map(f => f[0]))
  const bad = (got, i) => got[i] !== FIX[i][1]
  out.fixSql = FIX.findIndex((_, i) => bad(fs, i))
  out.fixJs = FIX.findIndex((f, i) => js(f[0]) !== f[1])
  const fz = await sqlAll(db, FUZZ)
  const i = FUZZ.findIndex((s, k) => js(s) !== fz[k])
  out.fuzz = i < 0 ? null : { i, raw: [...FUZZ[i]].map(c => c.codePointAt(0).toString(16)).join(' '), js: js(FUZZ[i]), sql: fz[i] }
  return out
}
const verdict = m => [m.fixSql >= 0 ? `SQL fixture #${m.fixSql} (${JSON.stringify(FIX[m.fixSql][0])})` : null, m.fixJs >= 0 ? `JS fixture #${m.fixJs} (${JSON.stringify(FIX[m.fixJs][0])})` : null, m.fuzz ? `fuzz mismatch #${m.fuzz.i} cps[${m.fuzz.raw.slice(0, 60)}] js=${JSON.stringify(m.fuzz.js)} sql=${JSON.stringify(m.fuzz.sql)}` : null].filter(Boolean)

console.log('── JS-only edges (not representable in SQL text)')
t('non-string -> null', [undefined, null, 5, {}, ['a']].every(v => cleanItemName(v) === null))
t('NUL is a space', cleanItemName('a\u0000b') === 'a b')

console.log(`── parity: ${FIX.length} fixtures + ${FUZZ_N} seeded fuzz strings, JS vs SQL (applied 20261253 in PGlite)`)
const db = await build(5)
const base = await measure(db, cleanItemName)
t(`every fixture, SQL (${FIX.length})`, base.fixSql < 0, base.fixSql >= 0 ? `first miss #${base.fixSql} ${JSON.stringify(FIX[base.fixSql])}` : '')
t(`every fixture, JS (${FIX.length})`, base.fixJs < 0, base.fixJs >= 0 ? `first miss #${base.fixJs} ${JSON.stringify(FIX[base.fixJs])}` : '')
t(`fuzz JS == SQL (${FUZZ_N} strings)`, !base.fuzz, base.fuzz ? JSON.stringify(base.fuzz) : '')
const distinctOut = new Set((await sqlAll(db, FUZZ)).map(x => x === null ? '<null>' : x)).size
t('the fuzz is not trivial (many distinct outputs)', distinctOut > 1500, `${distinctOut} distinct outputs`)
console.log('  fixture table (raw -> output, from SQL):')
const fixOut = await sqlAll(db, FIX.map(f => f[0]))
FIX.forEach((f, i) => console.log(`    ${JSON.stringify(f[0].length > 40 ? `${f[0].slice(0, 12)}…(${[...f[0]].length} cp)` : f[0])} -> ${JSON.stringify(fixOut[i])}`))

console.log('── red-first: break ONE guard on each side; the fixtures or the fuzz must notice')
const sqlSrc = read(E)
const jsSrc = readFileSync(JS_PATH, 'utf8')
const once = (text, from, label) => assert.ok(text.split(from).length === 2, `${label}: anchor must occur exactly once: ${from}`)
const jsOf = async src => (await import(`data:text/javascript;base64,${Buffer.from(src).toString('base64')}`)).cleanItemName
const MUT = [
  ['"@" is no longer removed', "v_c IN (32, 38, 39, 44) THEN", "v_c IN (32, 38, 39, 44, 64) THEN", 'c === 44\n', 'c === 44 || c === 64\n'],
  ['the bidi / separator range 2028..202F is dropped', 'OR (v_c BETWEEN 8232 AND 8239) ', '', '[0x2028, 0x202f], ', ''],
  ['a hyphen before a digit is kept', 'v_sp := (v_nx BETWEEN 48 AND 57);', 'v_sp := false;', 'return next !== undefined && isDigit(next)', 'return false'],
  ['the cut keeps 30, not 29', 'left(v_out, 29)', 'left(v_out, 30)', 'cp.slice(0, NAME_MAX - 1)', 'cp.slice(0, NAME_MAX)'],
  ['the 200 code point input cap is gone', 'left(p_raw, 200)', 'left(p_raw, 2000)', '.slice(0, RAW_MAX)', '.slice(0, 2000)'],
  ['the fullwidth range FF00..FFEF is dropped', '(v_c BETWEEN 65280 AND 65535)', '(v_c BETWEEN 65520 AND 65535)', '[0xff00, 0xffef], ', ''],
  ['spaces no longer collapse', 'IF NOT v_last THEN v_out := v_out', 'IF true THEN v_out := v_out', 'if (!last) { out', 'if (true) { out'],
  ['the range 17B4..17B5 loses its upper boundary (only the fuzz can see this one)', '(v_c BETWEEN 6068 AND 6069)', '(v_c BETWEEN 6068 AND 6068)', '[0x17b4, 0x17b5], ', '[0x17b4, 0x17b4], '],
  ['the astral tag range E0000..E0FFF is dropped', 'OR (v_c BETWEEN 917504 AND 921599)', '', '[0xe0000, 0xe0fff], ', ''],
]
for (const [label, sFrom, sTo, jFrom, jTo] of MUT) {
  once(sqlSrc, sFrom, `SQL ${label}`); once(jsSrc, jFrom, `JS ${label}`)
  const d = await build(4)
  const r = await run(d, strip(sqlSrc.replace(sFrom, () => sTo)))
  const ms = r.ok ? verdict(await measure(d, cleanItemName)) : [`the migration refuses: ${r.msg.slice(0, 80)}`]
  t(`SQL mutant: ${label}`, ms.length > 0, ms.length ? `caught by ${ms[0]}` : 'NOT caught')
  const mj = await jsOf(jsSrc.replace(jFrom, () => jTo))
  const mm = verdict(await measure(db, mj))
  t(`JS mutant:  ${label}`, mm.length > 0, mm.length ? `caught by ${mm[0]}` : 'NOT caught')
}

console.log(fail ? `FAIL (${fail})` : `ALL PASS (${FIX.length} fixtures, ${FUZZ_N} fuzz strings, ${MUT.length * 2} mutants caught)`)
process.exit(fail ? 1 : 0)
