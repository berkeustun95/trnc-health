#!/usr/bin/env node
// ─── Offline proofs for scripts/supabase-migrate.mjs (the list mode) ─────────
//
//   node scripts/test-supabase-migrate.mjs
//
// Runs the REAL script against a stubbed fetch (preloaded with --import), on two real stamped
// files, and asserts what reaches the Management API and in which order: each file alone, its
// ledger row after it, QUERY 1 once after the LAST file; a failing file stops the run and
// nothing after it is sent; every refusal fires before anything is sent.
// The companion count (scripts/lib/migration-precount.mjs) runs in a throwaway copy of the engine under the temp folder, with
// fixture files made there: the engine reads only files of its own commit, so there is no switch a workflow could set.

import { writeFileSync, readFileSync, mkdtempSync, mkdirSync, copyFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'

const HERE = dirname(fileURLToPath(import.meta.url))
const SCRIPT = resolve(HERE, 'supabase-migrate.mjs')
const A = '20261144_eatery_order_method.sql', B = '20261151_eatery_partners_banner_path.sql'
const dir = mkdtempSync(join(tmpdir(), 'migrate-test-'))

// Ledger: MOCK_APPLIED (comma list) is recorded up front; a stamped file that is sent records itself.
// MOCK_FAIL = a file whose apply returns HTTP 400. Every call is logged as one line: apply:<file> | ledger:<file> | q1 | precount.
// MOCK_PRECOUNT = JSON list of answers for the count, used in order, the last one repeating: { status, body (raw text), throws }.
const MOCK = join(dir, 'mock-fetch.mjs')
writeFileSync(MOCK, `
import { appendFileSync } from 'node:fs'
const applied = new Map((process.env.MOCK_APPLIED || '').split(',').filter(Boolean).map(f => [f, 'x'.repeat(64)]))
const log = l => appendFileSync(process.env.MOCK_LOG, l + '\\n')
const res = (status, body) => ({ ok: status < 300, status, text: async () => JSON.stringify(body) })
const counts = JSON.parse(process.env.MOCK_PRECOUNT || '[]')
let counted = 0
globalThis.fetch = async (_url, init) => {
  const q = JSON.parse(init.body).query
  // QUERY 1 itself reads schema_migrations_applied by filename, so it is classified first.
  if (q.includes('Z-VERDICT')) { log('q1'); return res(200, [{ section: 'Z-VERDICT', status: 'OK', object: 'ALL PASS' }]) }
  if (q.startsWith('SET TRANSACTION READ ONLY;')) {
    log('precount')
    const a = counts[Math.min(counted++, counts.length - 1)]
    if (a.throws) throw new Error(a.throws)
    return { ok: a.status < 300, status: a.status, text: async () => a.body }
  }
  const stamp = /VALUES \\('([^']+)', '([0-9a-f]{64})'\\)/.exec(q)
  if (q.includes('ledger:stamp:begin') && stamp) {
    log('apply:' + stamp[1])
    if (stamp[1] === process.env.MOCK_FAIL) return res(400, { message: 'boom' })
    applied.set(stamp[1], stamp[2]); return res(201, [])
  }
  const lf = /schema_migrations_applied WHERE filename = '([^']+)'/.exec(q)
  if (lf) { log('ledger:' + lf[1]); const c = applied.get(lf[1]); return res(200, c ? [{ filename: lf[1], checksum: c, applied_at: 't', applied_by: 'u' }] : []) }
  log('unknown'); return res(500, {})
}
`)

let n = 0, bad = 0
function run(name, argv, env = {}, script = SCRIPT) {
  const logFile = join(dir, `log-${++n}.txt`)
  writeFileSync(logFile, '')
  const r = spawnSync(process.execPath, ['--import', pathToFileURL(MOCK).href, script, ...argv], {
    encoding: 'utf8',
    env: { ...process.env, GITHUB_ACTIONS: 'true', SUPABASE_ACCESS_TOKEN: 't', SUPABASE_URL: 'https://abcdefghijklmnopqrst.supabase.co', MOCK_LOG: logFile, ...env },
  })
  return { name, status: r.status, out: r.stdout + r.stderr, calls: readFileSync(logFile, 'utf8').split('\n').filter(Boolean) }
}
function expect(r, status, calls, needle, absent = []) {
  const okCalls = JSON.stringify(r.calls) === JSON.stringify(calls)
  const okNeedle = !needle || r.out.includes(needle)
  const shown = absent.filter(a => r.out.includes(a))
  const ok = r.status === status && okCalls && okNeedle && !shown.length
  if (!ok) bad++
  console.log(`${ok ? '✓' : '✗'} ${r.name}`)
  if (shown.length) console.log(`    output must not contain: ${shown.join(' | ')}`)
  if (!ok) console.log(`    exit ${r.status} (want ${status})\n    calls ${JSON.stringify(r.calls)}\n    want  ${JSON.stringify(calls)}${okNeedle ? '' : `\n    output lacks: ${needle}\n${r.out}`}`)
}

for (const f of [A, B]) if (!existsSync(resolve(HERE, '../supabase/migrations', f))) { console.error(`fixture ${f} is missing`); process.exit(1) }

expect(run('two files apply in order; QUERY 1 once, after the last', [A, B, '--apply']), 0,
  [`ledger:${A}`, `ledger:${B}`, `apply:${A}`, `ledger:${A}`, `apply:${B}`, `ledger:${B}`, 'q1'], `${A}, ${B} applied`)
expect(run('one file still works', [A, '--apply']), 0, [`ledger:${A}`, `apply:${A}`, `ledger:${A}`, 'q1'])
expect(run('dry sends no SQL', [A, B]), 0, [`ledger:${A}`, `ledger:${B}`], `${A} → ${B}`)
expect(run('a failing file stops the run; nothing after it is sent; no QUERY 1', [A, B, '--apply'], { MOCK_FAIL: A }), 1,
  [`ledger:${A}`, `ledger:${B}`, `apply:${A}`], `never sent: ${B}`)
expect(run('failure in the second names the first as committed', [A, B, '--apply'], { MOCK_FAIL: B }), 1,
  [`ledger:${A}`, `ledger:${B}`, `apply:${A}`, `ledger:${A}`, `apply:${B}`], `committed before it: ${A}`)
expect(run('a recorded file refuses the whole list before anything is sent', [A, B, '--apply'], { MOCK_APPLIED: B }), 1,
  [`ledger:${A}`, `ledger:${B}`], `ledger already records ${B}`)
expect(run('non-ascending list refused', [B, A, '--apply']), 1, [], 'not ascending')
expect(run('duplicate refused', [A, A, '--apply']), 1, [], 'more than once')
expect(run('bad name refused', [A, 'x.sql', '--apply']), 1, [], 'Not a migration file name')
expect(run('missing file refused', [A, '29991231_nope.sql', '--apply']), 1, [], 'is not in this commit')
expect(run('no file refused', ['--apply']), 1, [], 'No migration file given')
// The dry job's shape is `--dry <list>`; a list carrying "--apply" must not become an apply.
expect(run('--apply smuggled into the dry job\'s list refused, nothing sent', ['--dry', '--apply', A]), 1, [], '--dry and --apply together')
expect(run('--apply twice refused', [A, '--apply', '--apply']), 1, [], 'more than once')
expect(run('explicit --dry sends no SQL', ['--dry', A, B]), 0, [`ledger:${A}`, `ledger:${B}`], `${A} → ${B}`)

// ─── Companion count ───
{
  const F = '29990101_fixture_one.sql', G = '29990102_fixture_two.sql'
  const GOOD = 'WITH m AS (SELECT 1) SELECT 1::int AS matches, 0::int AS orders, 0::int AS tap_counters, 0::int AS admin_audit_rows, 0::int AS partner_off_rows;\n'
  const row = (over = {}) => ({ matches: 1, orders: 0, tap_counters: 3, admin_audit_rows: 2, partner_off_rows: 1, precount_read_only: 'on', ...over })
  const answer = (rows, status = 200) => ({ status, body: JSON.stringify(rows) })
  const ok = (over) => answer([row(over)])
  let roots = 0
  // files: { name: { marker, companion } }
  function root(files) {
    const r = join(dir, `root-${++roots}`)
    for (const d of ['scripts/lib', 'supabase/migrations', 'supabase/migration_precounts']) mkdirSync(join(r, d), { recursive: true })
    for (const f of ['supabase-migrate.mjs', 'migration-ledger.mjs', 'lib/prod-write-guard.mjs', 'lib/undo-directive.mjs', 'lib/q1-read-only.mjs', 'lib/migration-precount.mjs']) {
      copyFileSync(resolve(HERE, f), join(r, 'scripts', f))
    }
    writeFileSync(join(r, 'supabase/verify_schema.sql'), "--\n-- ═══ QUERY 1 / 5\nSELECT 'Z-VERDICT';\n\n-- ═══ QUERY 2 / 5\n")
    for (const [name, { marker, companion }] of Object.entries(files)) {
      writeFileSync(join(r, 'supabase/migrations', name), `${marker ? '-- precount: required\n' : ''}BEGIN;\nSELECT 'body of ${name}';\nCOMMIT;\n`)
      if (companion) writeFileSync(join(r, 'supabase/migration_precounts', name), companion)
      const st = spawnSync(process.execPath, [join(r, 'scripts/migration-ledger.mjs'), '--stamp', name], { encoding: 'utf8' })
      if (st.status !== 0) { console.error(`fixture could not be stamped: ${st.stderr}`); process.exit(1) }
    }
    return join(r, 'scripts/supabase-migrate.mjs')
  }
  const one = root({ [F]: { marker: true, companion: GOOD } })
  const two = root({ [F]: { marker: true, companion: GOOD }, [G]: { marker: true, companion: GOOD } })
  const go = (name, script, argv, answers) => run(name, argv, { MOCK_PRECOUNT: JSON.stringify(answers) }, script)
  const LINE = 'partner #1: orders 0, tap counters 3, admin_audit rows 2, partner_off rows 1'
  const SENT = `body of ${F}`

  expect(go('count: dry prints the labelled line, then the SQL', one, [F], [ok()]), 0, [`ledger:${F}`, 'precount'], LINE)
  expect(go('count: apply counts before it sends', one, [F, '--apply'], [ok()]), 0, [`ledger:${F}`, 'precount', `apply:${F}`, `ledger:${F}`, 'q1'], LINE)
  expect(go('count: one-array-per-statement answer is read from the last one', one, [F], [answer([[], [], [row()]])]), 0, [`ledger:${F}`, 'precount'], LINE)
  expect(go('count: a later file is counted again right before it is sent', two, [F, G, '--apply'], [ok()]), 0,
    [`ledger:${F}`, `ledger:${G}`, 'precount', 'precount', `apply:${F}`, `ledger:${F}`, 'precount', `apply:${G}`, `ledger:${G}`, 'q1'])
  expect(go('count: the second count failing names what committed and sends nothing more', two, [F, G, '--apply'], [ok(), ok(), ok({ orders: 1 })]), 1,
    [`ledger:${F}`, `ledger:${G}`, 'precount', 'precount', `apply:${F}`, `ledger:${F}`, 'precount'], `Committed before it: ${F}; never sent: ${G}`)
  for (const mode of [[], ['--apply']]) {
    expect(go(`count: an order stops the run ${mode[0] || 'dry'}, after the line`, one, [F, ...mode], [ok({ orders: 2 })]), 1,
      [`ledger:${F}`, 'precount'], 'partner #1: orders 2, tap counters 3', [SENT, 'DRY RUN'])
  }
  for (const m of [0, 2, 7]) {
    expect(go(`count: ${m} matches stops the run and prints no number`, one, [F, '--apply'], [ok({ matches: m })]), 1,
      [`ledger:${F}`, 'precount'], 'does not match exactly one partner', ['partner #1', 'tap counters', SENT, `${m} match`])
  }

  const MARK = 'ZZSENTINEL', NUM = '987654321'
  const without = k => { const r = row({ tap_counters: 987654321 }); delete r[k]; return r }
  for (const [name, a] of [
    ['a missing column', answer([without('orders')])],
    ['an extra column', answer([row({ tap_counters: 987654321, [MARK]: MARK })])],
    ['another column name', answer([{ ...without('orders'), [MARK]: 0 }])],
    ['no row', answer([])],
    ['two rows', answer([row({ tap_counters: 987654321 }), row()])],
    ['a string', answer([row({ tap_counters: MARK })])],
    ['a numeric string', answer([row({ tap_counters: NUM })])],
    ['a negative number', answer([row({ tap_counters: -987654321 })])],
    ['a fraction', answer([row({ tap_counters: 987654321.5 })])],
    ['an unsafe integer', { status: 200, body: JSON.stringify([row({ tap_counters: 0 })]).replace('"tap_counters":0', '"tap_counters":98765432100000000000') }],
    ['null', answer([row({ tap_counters: null, admin_audit_rows: 987654321 })])],
    ['a boolean', answer([row({ tap_counters: true, admin_audit_rows: 987654321 })])],
    ['not proven read-only', answer([row({ tap_counters: 987654321, precount_read_only: 'off' })])],
    ['an object instead of rows', answer({ message: MARK })],
    ['an empty last statement', answer([[row({ tap_counters: 987654321 })], []])],
    ['a null row', answer([null])],
  ]) {
    expect(go(`count: ${name} is refused, nothing from the answer printed`, one, [F, '--apply'], [a]), 1,
      [`ledger:${F}`, 'precount'], 'companion count for', [MARK, NUM, '98765432', 'partner #1', SENT])
  }
  expect(go('count: an HTTP error prints the status only, never the body', one, [F, '--apply'], [{ status: 400, body: `{"message":"invalid input syntax: ${MARK}"}` }]), 1,
    [`ledger:${F}`, 'precount'], 'HTTP 400', [MARK, 'invalid input'])
  expect(go('count: an unparseable answer is not quoted', one, [F], [{ status: 200, body: `<html>${MARK}` }]), 1,
    [`ledger:${F}`, 'precount'], 'unparseable response', [MARK])
  expect(go('count: a failed request is not quoted', one, [F], [{ throws: MARK }]), 1,
    [`ledger:${F}`, 'precount'], 'the request failed', [MARK])

  for (const [name, companion, why] of [
    ['a second statement', `${GOOD}COMMIT; DELETE FROM public.x;\n`, 'not one statement'],
    ['a COMMIT after a literal holding a semicolon', "SELECT ';' AS a; COMMIT", 'not one statement'],
    ['a write instead of a SELECT', 'DELETE FROM public.x;\n', 'does not start with SELECT or WITH'],
    ['a SELECT only inside a comment', '-- SELECT\nUPDATE public.x SET a = 1;\n', 'does not start with SELECT or WITH'],
    ['the proof column named by the file', "SELECT 'on' AS precount_read_only", 'names the proof column'],
  ]) {
    expect(go(`count: a companion with ${name} is refused before anything is sent`, root({ [F]: { marker: true, companion } }), [F], [ok()]), 1, [], why, [SENT])
  }
  expect(go('count: the marker without a companion is refused before anything is sent', root({ [F]: { marker: true } }), [F, '--apply'], [ok()]), 1,
    [], 'requires a companion count')
  expect(go('count: no marker and no companion behaves as before', root({ [F]: {} }), [F, '--apply'], [ok()]), 0,
    [`ledger:${F}`, `apply:${F}`, `ledger:${F}`, 'q1'], undefined, ['partner #1'])
  expect(go('count: a companion without the marker is still run', root({ [F]: { companion: GOOD } }), [F], [ok({ orders: 1 })]), 1,
    [`ledger:${F}`, 'precount'], 'at least one order')
}

// Every refusal must stop the engine: fail() only schedules the exit after a flush, so an un-awaited call would
// let the next line run (and an `await sql(...)` send SQL). Static, because no mock can reach every fail() path.
{
  const src = readFileSync(resolve(HERE, 'supabase-migrate.mjs'), 'utf8')
  const loose = src.split('\n').map((l, i) => [i + 1, l]).filter(([, l]) => !/^\s*\/\//.test(l) && /(?<![\w.])fail\(/.test(l) && !/await fail\(|const fail = /.test(l))
  const exits = src.split('\n').map((l, i) => [i + 1, l]).filter(([, l]) => !/^\s*\/\//.test(l) && /process\.exit\(/.test(l) && !/process\.exit\(code\)/.test(l))
  if (loose.length || exits.length) { bad++; console.log(`✗ engine: un-awaited fail() or bare process.exit() at ${[...loose, ...exits].map(([n]) => n).join(', ')}`) }
  else console.log('✓ engine: every fail() is awaited, no bare process.exit()')
}

console.log(bad ? `\n${bad} FAILED` : '\nall passed')
process.exit(bad ? 1 : 0)
