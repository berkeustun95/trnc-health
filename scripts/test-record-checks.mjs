// Offline self-test: daily-health's record step sends p_checks (B2). No network, no key, no database write.
//   node scripts/test-record-checks.mjs            (RECORD_SCRIPT=<path> points it at another recorder: the red-first run)
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildChecks, sendWithFallback } from './lib/health-checks-payload.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SCRIPT = process.env.RECORD_SCRIPT ? resolve(process.env.RECORD_SCRIPT) : join(ROOT, 'scripts/record-data-job-run.mjs')
let bad = 0
const t = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) bad++
  console.log(`  ${ok ? '✓' : '✗'} ${label.padEnd(66)} ${JSON.stringify(got)}${ok ? '' : `  wanted ${JSON.stringify(want)}`}`)
}
const file = items => JSON.stringify({ date: '2026-12-01', items })
const good = [
  { check: 'hotels', code: 'hotels_list_old', kind: 'ada' },
  { check: 'duyurular_health', code: 'duyurular_cert', kind: 'outside', since: '2026-11-29' },
  { check: 'duyurular_health', code: 'duyurular_many_down', kind: 'outside', n: 7, since: '2026-11-29' },
  { check: 'duyurular_staleness', code: 'duyurular_no_new', kind: 'ada', at: '2026-11-28' },
]

// ── the payload builder
t('builder: valid items pass through unchanged', buildChecks(file(good)), { checks: good, reason: 'ok' })
t('builder: no file -> null', buildChecks(null).checks, null)
t('builder: unreadable -> null', buildChecks('{nope'), { checks: null, reason: 'unreadable' })
t('builder: not an object with items -> null', buildChecks('[1]').reason, 'invalid')
t('builder: empty items -> null', buildChecks(file([])), { checks: null, reason: 'empty' })
t('builder: unknown code -> null (all or nothing)', buildChecks(file([...good, { check: 'hotels', code: 'made_up', kind: 'ada' }])), { checks: null, reason: 'invalid' })
t('builder: unknown check key -> null', buildChecks(file([{ check: 'nope', code: 'hotels_list_old', kind: 'ada' }])).checks, null)
t('builder: missing check key -> null', buildChecks(file([{ code: 'hotels_list_old', kind: 'ada' }])).checks, null)
t('builder: extra field -> null', buildChecks(file([{ ...good[0], user: 'x' }])).checks, null)
t('builder: outside without since -> null', buildChecks(file([{ check: 'duyurular_health', code: good[1].code, kind: 'outside' }])).checks, null)
t('builder: impossible date -> null', buildChecks(file([{ ...good[1], since: '2026-02-30' }])).checks, null)
t('builder: 51 items -> null', buildChecks(file(Array.from({ length: 51 }, () => good[0]))).reason, 'too_many')
t('builder: setup + unlisted_check are valid', buildChecks(file([{ check: 'setup', code: 'health_setup_failed', kind: 'ada' }, { check: 'hotels', code: 'unlisted_check', kind: 'ada' }])).reason, 'ok')

// ── partner items (20261253): the slug and the menu date go through; a name never does
const named = [
  { check: 'eatery_menu', code: 'eatery_menu_old', kind: 'ada', item: 'bidda-badadez', at: '2026-10-30' },
  { check: 'eatery_partner_ids', code: 'eatery_site_down', kind: 'outside', since: '2026-11-29', item: 'some-partner' },
  { check: 'eatery_partner_ids', code: 'eatery_id_gone', kind: 'ada', item: 'some-partner' },
]
t('builder: item (+ at on eatery_menu_old) passes through unchanged', buildChecks(file(named)), { checks: named, reason: 'ok' })
t('builder: item on a code that cannot carry one -> null', buildChecks(file([{ ...good[0], item: 'bidda-badadez' }])).checks, null)
t('builder: a display name in item (not a slug) -> null', buildChecks(file([{ ...named[0], item: 'Bidda Badadez' }])).checks, null)
t('builder: item over 64 chars -> null', buildChecks(file([{ ...named[0], item: 'a'.repeat(65) }])).checks, null)
t('builder: a name key is not a field -> null', buildChecks(file([{ ...named[0], name: 'Bidda Badadez' }])).checks, null)
t('builder: at on eatery_site_down (no {at}) -> null', buildChecks(file([{ ...named[1], at: '2026-10-30' }])).checks, null)
for (const code of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
  let out, threw = false
  try { out = buildChecks(file([{ check: 'hotels', code, kind: 'ada' }])) } catch { threw = true }
  t(`builder: code "${code}" is rejected cleanly (no throw)`, [threw, out?.reason, out?.checks], [false, 'invalid', null])
}
{
  let out, threw = false
  try { out = buildChecks(file([{ check: '__proto__', code: 'hotels_list_old', kind: 'ada' }])) } catch { threw = true }
  t('builder: check key "__proto__" is rejected cleanly', [threw, out?.reason], [false, 'invalid'])
}

// ── the real SQL judge: every payload the builder accepts passes data_job_checks_valid() from the migration (PGlite, pure functions)
{
  const { PGlite } = await import('@electric-sql/pglite')
  const sql = readFileSync(join(ROOT, 'supabase/migrations/20261250_daily_health_checks.sql'), 'utf8')
  const grab = name => { const i = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}`); const j = sql.indexOf('$function$;', sql.indexOf('AS $function$', i)); return sql.slice(i, j + '$function$;'.length) }
  const db = new PGlite()
  // the CURRENT vocabulary (20261274 added the KTFF codes) judged by the 20261250 validator: "every code" must name today's list
  const sqlSpec = readFileSync(join(ROOT, 'supabase/migrations/20261274_daily_health_ktff_scores.sql'), 'utf8')
  const i = sqlSpec.indexOf('CREATE OR REPLACE FUNCTION public.data_job_check_spec'), j = sqlSpec.indexOf('$function$;', sqlSpec.indexOf('AS $function$', i))
  await db.exec(`${sqlSpec.slice(i, j + '$function$;'.length)}\n${grab('data_job_checks_valid(')}`)
  const valid = async v => (await db.query('SELECT public.data_job_checks_valid($1::jsonb) ok', [JSON.stringify(v)])).rows[0].ok
  const every = Object.entries((await import('./lib/health-verdict.mjs')).CODES).map(([code, s]) => ({ check: 'setup', code, kind: s.kinds[0], ...(s.allowsN ? { n: 3 } : {}), ...(s.kinds[0] === 'outside' ? { since: '2026-11-29' } : {}) }))
  const res = []
  for (let i = 0; i < every.length; i += 40) { const b = buildChecks(file(every.slice(i, i + 40))); res.push([b.reason, b.checks ? await valid(b.checks) : null]) }
  t('sql: every code, as the builder shapes it, passes the real data_job_checks_valid', res.every(r => r[0] === 'ok' && r[1] === true), true)
  t('sql: the fixture list passes too', await valid(buildChecks(file(good)).checks), true)
  t('sql positive control: the real function rejects an unknown code', await valid([{ check: 'hotels', code: 'made_up', kind: 'ada' }]), false)
  await db.close()
}

// ── the same payloads against the 20261253 judge (the one that accepts item)
{
  const { PGlite } = await import('@electric-sql/pglite')
  const sql = readFileSync(join(ROOT, 'supabase/migrations/20261253_daily_health_item_names.sql'), 'utf8')
  const grab = name => { const i = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}`); const j = sql.indexOf('$function$;', sql.indexOf('AS $function$', i)); return sql.slice(i, j + '$function$;'.length) }
  const db = new PGlite()
  await db.exec(`${grab('data_job_check_spec(')}\n${grab('data_job_checks_valid(')}`)
  const valid = async v => (await db.query('SELECT public.data_job_checks_valid($1::jsonb) ok', [JSON.stringify(v)])).rows[0].ok
  t('sql 20261253: the named list the builder shapes passes data_job_checks_valid', await valid(buildChecks(file(named)).checks), true)
  t('sql 20261253: every eatery code with item passes', await valid(['eatery_menu_old', 'eatery_site_read', 'eatery_id_gone', 'eatery_no_id', 'eatery_no_reader'].map(code => ({ check: 'setup', code, kind: 'ada', item: 'a-b-1' }))), true)
  t('sql positive control: item on a code without item is refused by the real function', await valid([{ check: 'hotels', code: 'hotels_list_old', kind: 'ada', item: 'bidda-badadez' }]), false)
  t('sql positive control: an uppercase / spaced name is refused', [await valid([{ ...named[0], item: 'Bidda Badadez' }]), await valid([{ ...named[0], item: 'BIDDA' }])], [false, false])
  await db.close()
}

// ── retry once without p_checks
const fake = answers => { const sent = []; return { sent, post: async b => { sent.push(b); const a = answers[sent.length - 1]; if (a === 'net') throw new Error('x'); return a } } }
{ const f = fake([{ ok: false, status: 400 }, { ok: true, status: 200 }]); const r = await sendWithFallback(f.post, { p_job: 'j', p_checks: good })
  t('retry: a 400 with checks -> second call without p_checks', [r.retried, f.sent.length, 'p_checks' in f.sent[1], r.res.ok], [true, 2, false, true]) }
{ const f = fake([{ ok: false, status: 502 }]); const r = await sendWithFallback(f.post, { p_job: 'j', p_checks: good })
  t('retry: a 5xx is NOT retried (could double-insert)', [r.retried, f.sent.length], [false, 1]) }
{ const f = fake(['net']); let threw = false; try { await sendWithFallback(f.post, { p_job: 'j', p_checks: good }) } catch { threw = true }
  t('retry: a network error is NOT retried', [threw, f.sent.length], [true, 1]) }
{ const f = fake([{ ok: false, status: 400 }]); const r = await sendWithFallback(f.post, { p_job: 'j' })
  t('retry: no checks sent -> no retry', [r.retried, f.sent.length], [false, 1]) }

// ── end to end: the real script, fetch replaced by a stub that records the request body
const dir = mkdtempSync(join(tmpdir(), 'rc-'))
const CI = { GITHUB_ACTIONS: 'true', GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'schedule', GITHUB_WORKFLOW: 'daily-health', GITHUB_RUN_ID: '123456',
  SUPABASE_SERVICE_ROLE_KEY: 'dummy-key', EXPO_PUBLIC_SUPABASE_URL: 'https://abcdefgh.supabase.co' }
const e2e = ({ status = 'failure', verdicts, rpcStatuses = [200], env = {} }) => {
  const d = mkdtempSync(join(dir, 'v-'))
  if (verdicts !== undefined) writeFileSync(join(d, 'verdicts.json'), verdicts)
  const log = join(d, 'bodies.jsonl')
  const stub = `data:text/javascript,import{appendFileSync}from"node:fs";let n=0;const st=${JSON.stringify(rpcStatuses)};globalThis.fetch=async(u,o)=>{appendFileSync(${JSON.stringify(log)},o.body+"\\n");const s=st[Math.min(n++,st.length-1)];return new Response(s<300?"77":JSON.stringify({code:"23514",message:"SECRET-REPLY"}),{status:s})}`
  const r = spawnSync(process.execPath, ['--import', stub, SCRIPT, `--status=${status}`, '--real-run=true'], { env: { PATH: process.env.PATH, ...CI, HEALTH_VERDICT_DIR: d, ...env }, encoding: 'utf8' })
  let bodies = []
  try { bodies = readFileSync(log, 'utf8').split('\n').filter(Boolean).map(JSON.parse) } catch { /* none sent */ }
  return { r, bodies, out: r.stdout.split('\n').filter(Boolean) }
}
{ const x = e2e({ verdicts: file(good) })
  t('e2e: red run sends p_checks (the failed checks)', [x.bodies.length, x.bodies[0]?.p_outcome, x.bodies[0]?.p_checks], [1, 'failed', good])
  t('e2e: exit 0, log has only a count, no code names', [x.r.status, x.out.every(l => !/hotels_list_old|since|2026/.test(l))], [0, true]) }
{ const x = e2e({ verdicts: file(named) })
  t('e2e: the partner slug and menu date reach p_checks, no name anywhere in the body', [x.bodies[0]?.p_checks, JSON.stringify(x.bodies[0]).includes('Bidda')], [named, false]) }
{ const x = e2e({ verdicts: file(good), status: 'success' })
  t('e2e: green run sends NO p_checks (null)', [x.bodies.length, 'p_checks' in (x.bodies[0] ?? {})], [1, false]) }
{ const x = e2e({ verdicts: file(good), env: { GITHUB_WORKFLOW: 'novest-images' } })
  t('e2e: another job never sends p_checks', [x.bodies.length, 'p_checks' in (x.bodies[0] ?? {})], [1, false]) }
{ const x = e2e({ verdicts: undefined })
  t('e2e: missing file -> recorded failed WITHOUT checks + one warning', [x.bodies.length, x.bodies[0]?.p_outcome, 'p_checks' in (x.bodies[0] ?? {}), x.out.filter(l => l.startsWith('::warning::')).length], [1, 'failed', false, 1]) }
{ const x = e2e({ verdicts: '{nope' })
  t('e2e: unreadable -> recorded without checks, fixed warning', [x.bodies.length, 'p_checks' in (x.bodies[0] ?? {}), x.out.some(l => l === '::warning::data_job_runs: checks not sent (unreadable); run recorded as failed')], [1, false, true]) }
{ const x = e2e({ verdicts: file([{ check: 'hotels', code: 'made_up', kind: 'ada' }]) })
  t('e2e: unknown code -> recorded without checks', [x.bodies.length, x.bodies[0]?.p_outcome, 'p_checks' in (x.bodies[0] ?? {})], [1, 'failed', false]) }
{ const x = e2e({ verdicts: file([{ check: 'hotels', code: 'constructor', kind: 'ada' }]) })
  t('e2e: prototype-name code (builder throws) -> still recorded failed without checks', [x.bodies.length, x.bodies[0]?.p_outcome, 'p_checks' in (x.bodies[0] ?? {}), x.out.some(l => l === '::warning::data_job_runs: checks not sent (invalid); run recorded as failed')], [1, 'failed', false, true]) }
{ const x = e2e({ verdicts: file(good), rpcStatuses: [400, 200] })
  t('e2e: RPC rejects -> retried once without p_checks', [x.bodies.length, 'p_checks' in x.bodies[0], 'p_checks' in x.bodies[1]], [2, true, false])
  t('e2e: retry log never echoes the server reply', [x.r.stdout.includes('SECRET-REPLY'), x.r.stderr.includes('SECRET-REPLY'), x.r.status], [false, false, 0]) }
{ const x = e2e({ verdicts: file(good), rpcStatuses: [400, 400] })
  t('e2e: both rejected -> exactly 2 calls, status code only, exit 0', [x.bodies.length, x.out.filter(l => l.startsWith('::warning::')).every(l => !l.includes('SECRET')), x.r.status], [2, true, 0]) }
rmSync(dir, { recursive: true, force: true })

console.log(bad ? `\n  ${bad} test failure(s).` : '\n  Record-checks self-test clean.')
process.exit(bad ? 1 : 0)
