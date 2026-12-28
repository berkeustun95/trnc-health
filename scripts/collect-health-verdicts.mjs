#!/usr/bin/env node
// ─── collect-health-verdicts — daily-health names WHAT failed ────────────────
//
//   node scripts/collect-health-verdicts.mjs            # the workflow step (needs GH_TOKEN, run context)
//   node scripts/collect-health-verdicts.mjs --selftest # offline; also proves every check step has a mapping
//
// Runs after every check and before "Alert Berke". Reads this run's job steps, and for every FAILED step:
//   * a check step with a verdict file holding items  -> those items (each re-validated; unknown code -> unlisted_check)
//   * a check step with no / empty / unreadable file  -> <check>_could_not_run (ada)
//   * any other failed step (npm ci, Secrets present) -> health_setup_failed (ada)
// Items of a step that did not fail are never read (the issue lists the failed steps).
//
// Outside items carry their `since` forward: a check only knows today, so an outside item that the previous
// SCHEDULED run's artifact (health-verdicts / verdicts.json) already held under the same code keeps the older
// date. Nothing to read there (first run, expired) is silent; a read that fails keeps today's date with one
// fixed ::warning::.
//
// Writes $HEALTH_VERDICT_DIR/verdicts.json  { date, items: [{ check, ...item }] }   (uploaded as the artifact)
//        $HEALTH_VERDICT_DIR/what-failed.txt  the rendered "• " lines for the #634 body (never "- ": the Alert
//        step's change-detection reads `^- ` lines)
// Always exits 0. Public logs: codes, kinds and dates only.

import { readFileSync, writeFileSync, mkdirSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { CODES, CHECK_KEYS, validateItem, isDate, renderItems, readNames, today as todayOf } from './lib/health-verdict.mjs'
import { isSlotRun } from './lib/slot-timer.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const WORKFLOW = resolve(ROOT, '.github/workflows/daily-health.yml')

// Step name (exactly as the workflow names it) -> check key. null = a step that runs under
// `success() || failure()` but is not a red/green check of its own (continue-on-error, a notice).
export const STEP_CHECK = {
  'hotels:health': 'hotels',
  'novest:health': 'novest_health',
  'novest:photos (live listings with no photo; fails above 10%)': 'novest_photos',
  'novest:text (no phone / e-mail / WhatsApp in stored listing text; any status)': 'novest_text',
  'Novest unknown listing status (warning, not red)': null,
  'duty push sent recently': 'duty_push',
  'duty push send-once watch': 'duty_send_once',
  'notify:health': 'notify',
  'cars:health': 'cars_health',
  'cars:photo-metadata': 'cars_photo_meta',
  'duyurular:health': 'duyurular_health',
  'Duyurular sources down (warning, not red)': null,
  'Duyurular relay down (warning, not red)': null,
  'Hermes timer missed (warning, not red)': null,
  'Hermes watcher heartbeat (warning, not red)': null,
  'duyurular:staleness': 'duyurular_staleness',
  'eatery:menu-staleness': 'eatery_menu',
  'eatery:partner-ids': 'eatery_partner_ids',
  'Eatery site unreadable, partner not live (warning, not red)': null,
  // no verdict codes: a new CHECK_KEYS key needs the SQL spec migration (check-health-codes-sql); this step still shows in "Failing checks" by name
  'eatery:auto-orders (contact rows erased on time; sends needing a look)': null,
  'ktff:scores (kicked off 6+ h ago, no score)': 'ktff_scores',
  'feeds:freshness (every feed synced in 48 h)': 'feeds_freshness',
  'data-jobs watchdog ran in the last 3 h': 'watchdog',
}

// Names of the steps the workflow runs under `success() || failure()` (the check steps).
export function checkStepNames(workflowText) {
  const names = []
  let cur = null
  const flush = () => { if (cur?.name && cur.check) names.push(cur.name) }
  for (const line of workflowText.split('\n')) {
    if (/^      - /.test(line)) {
      flush()
      cur = { name: null, check: false }
      const inline = /^      - name:\s*(.*?)\s*$/.exec(line)
      if (inline) cur.name = inline[1].replace(/^(['"])(.*)\1$/, '$2')
      continue
    }
    if (!cur) continue
    const n = /^        name:\s*(.*?)\s*$/.exec(line)
    if (n) cur.name = n[1].replace(/^(['"])(.*)\1$/, '$2')
    if (/^        if:.*success\(\) \|\| failure\(\)/.test(line)) cur.check = true
  }
  flush()
  return names
}

const ada = code => ({ code, kind: 'ada' })

// steps: [{ name, conclusion }]; readFile(check) -> file text | null.  -> { items, notes }
export function collectItems({ steps, readFile }) {
  const items = []
  const notes = []
  const add = (check, it) => { const o = { check, ...it }; if (!items.some(x => JSON.stringify(x) === JSON.stringify(o))) items.push(o) }
  for (const s of steps) {
    if (s.conclusion !== 'failure') continue
    const known = Object.hasOwn(STEP_CHECK, s.name)
    const check = known ? STEP_CHECK[s.name] : undefined
    if (known && check === null) continue
    if (!check) { add('setup', ada('health_setup_failed')); continue }
    let file = null
    try { file = JSON.parse(readFile(check) ?? 'null') } catch { file = null }
    const list = file && file.check === check && Array.isArray(file.items) ? file.items : []
    if (!list.length) { add(check, ada(`${check}_could_not_run`)); notes.push(`${check}: no verdict, could not run`); continue }
    for (const it of list) add(check, validateItem(it).length ? ada('unlisted_check') : it)
  }
  return { items, notes }
}

// An outside item that was already outside yesterday under the same code keeps the older date. Only the DATE is carried:
// today's item keeps today's `item`, and a previous item's partner never lands on one. Two named items of one code (two
// partners) only borrow from each other's history when the previous one has no partner or the same partner.
export function carryForward(items, previous) {
  return items.map(it => {
    if (it.kind !== 'outside') return it
    const old = previous.filter(p => p.code === it.code && p.kind === 'outside' && isDate(p.since) && !(p.item !== undefined && it.item !== undefined && p.item !== it.item)).map(p => p.since).sort()[0]
    return old && old < it.since ? { ...it, since: old } : it
  })
}

const API = 'https://api.github.com'
const gh = (token, fetchImpl) => async path => {
  const r = await fetchImpl(`${API}${path}`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' } })
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return r
}

export function unzipVerdicts(bytes) {
  const dir = mkdtempSync(join(tmpdir(), 'hv-'))
  try {
    const f = join(dir, 'a.zip')
    writeFileSync(f, bytes)
    const r = spawnSync('unzip', ['-p', f, 'verdicts.json'], { encoding: 'utf8' })
    if (r.status !== 0) throw new Error('unzip failed')
    return r.stdout
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

// How many earlier runs are looked at for the artifact: a slot-skipped run (the Hermes timer backstop) has none.
export const PREVIOUS_CANDIDATES = 5

// -> { items } | { absent: true }; throws on any read failure.
export async function loadPrevious({ repo, runId, token, fetchImpl = fetch, unzip = unzipVerdicts }) {
  const get = gh(token, fetchImpl)
  // Unfiltered list, picked here: GitHub's `status=` filter left out a finished run for hours (2026-12-02).
  const runs = (await (await get(`/repos/${repo}/actions/workflows/daily-health.yml/runs?per_page=30`)).json()).workflow_runs ?? []
  // A scheduled run, or the Hermes timer's run of the slot; newest first, never this run. The newest may have been
  // skipped (its slot was already done) and so carries no artifact: take the first candidate that has one.
  const candidates = runs
    .filter(r => isSlotRun(r, 'daily-health') && r.status === 'completed' && String(r.id) !== String(runId))
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
    .slice(0, PREVIOUS_CANDIDATES)
  for (const prev of candidates) {
    const arts = (await (await get(`/repos/${repo}/actions/runs/${prev.id}/artifacts?name=health-verdicts`)).json()).artifacts ?? []
    const art = arts.find(a => !a.expired)
    if (!art) continue
    const zip = Buffer.from(await (await get(`/repos/${repo}/actions/artifacts/${art.id}/zip`)).arrayBuffer())
    const parsed = JSON.parse(unzip(zip))
    if (!parsed || !Array.isArray(parsed.items)) throw new Error('bad verdicts.json')
    return { items: parsed.items }
  }
  return { absent: true }
}

export async function run({ env = process.env, fetchImpl = fetch, unzip, now = Date.now(), log = console.log } = {}) {
  const dir = env.HEALTH_VERDICT_DIR
  if (!dir) { log('collect-health-verdicts: HEALTH_VERDICT_DIR not set, nothing collected'); return null }
  const today = todayOf(now)
  let steps = []
  try {
    const get = gh(env.GH_TOKEN || env.GITHUB_TOKEN, fetchImpl)
    const jobs = (await (await get(`/repos/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}/jobs`)).json()).jobs ?? []
    steps = jobs.flatMap(j => j.steps ?? [])
  } catch {
    log('::warning title=health verdicts::this run\'s steps were not read, no named alerts')
    return null
  }
  const { items: found, notes } = collectItems({ steps, readFile: c => { const p = join(dir, `${c}.json`); return existsSync(p) ? readFileSync(p, 'utf8') : null } })
  // Partner names come from TODAY's names.json only (written by the checks, public partners only). An item whose partner has no name
  // there is not public (or not nameable): it loses `item`, so it reads generic here and in the artifact. Equal results fold into one.
  const names = readNames(env)
  const seen = new Set()
  let items = found.map(({ item, ...rest }) => (item !== undefined && Object.hasOwn(names, item) ? { ...rest, item } : rest))
    .filter(i => { const k = JSON.stringify(i); return !seen.has(k) && seen.add(k) })
  if (items.some(i => i.kind === 'outside')) {
    try {
      const prev = await loadPrevious({ repo: env.GITHUB_REPOSITORY, runId: env.GITHUB_RUN_ID, token: env.GH_TOKEN || env.GITHUB_TOKEN, fetchImpl, unzip })
      items = prev.absent ? items : carryForward(items, prev.items)
      if (prev.absent) log('collect-health-verdicts: no previous scheduled verdicts to carry since dates from')
    } catch {
      log('::warning title=health verdicts::previous verdicts not read, outside since dates restart today')
    }
  }
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'verdicts.json'), JSON.stringify({ date: today, items }, null, 2) + '\n')
  const lines = renderItems(items, today, names).map(l => `• ${l}`)
  writeFileSync(join(dir, 'what-failed.txt'), lines.join('\n') + (lines.length ? '\n' : ''))
  for (const n of notes) log(n)
  for (const i of items) log(`verdict: ${i.check} ${i.code} ${i.kind}${i.since ? ` since ${i.since}` : ''}${i.n ? ` n=${i.n}` : ''}`)
  log(`collect-health-verdicts: ${items.length} item(s)`)
  return { items, lines }
}

export async function selftest() {
  let bad = 0
  const t = (label, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) bad++; console.log(`  ${ok ? '✓' : '✗'} ${label.padEnd(58)} ${JSON.stringify(got)}${ok ? '' : `  wanted ${JSON.stringify(want)}`}`) }
  const wf = readFileSync(WORKFLOW, 'utf8')
  const names = checkStepNames(wf)
  t('the workflow has check steps', names.length >= 15, true)
  t('every check step has a mapping', names.filter(n => !Object.hasOwn(STEP_CHECK, n)), [])
  t('no mapping names a step the workflow lacks', Object.keys(STEP_CHECK).filter(n => !names.includes(n)), [])
  t('every mapped key is a CHECK_KEYS key', Object.values(STEP_CHECK).filter(k => k !== null && !Object.hasOwn(CHECK_KEYS, k)), [])
  t('every CHECK_KEYS key is mapped by a step', Object.keys(CHECK_KEYS).filter(k => !Object.values(STEP_CHECK).includes(k)), [])
  t('a step without a mapping is caught', checkStepNames(wf + '\n      - name: brand new check\n        if: success() || failure()\n        run: true\n').filter(n => !Object.hasOwn(STEP_CHECK, n)), ['brand new check'])
  const file = (check, items) => JSON.stringify({ check, items })
  const fail = name => ({ name, conclusion: 'failure' })
  const r = (steps, files) => collectItems({ steps, readFile: c => files[c] ?? null }).items.map(i => `${i.check}:${i.code}`)
  t('failed step with items -> its items', r([fail('hotels:health')], { hotels: file('hotels', [ada('hotels_list_old')]) }), ['hotels:hotels_list_old'])
  t('failed step, no file -> could_not_run', r([fail('hotels:health')], {}), ['hotels:hotels_could_not_run'])
  t('failed step, empty items -> could_not_run', r([fail('notify:health')], { notify: file('notify', []) }), ['notify:notify_could_not_run'])
  t('failed step, unreadable file -> could_not_run', r([fail('notify:health')], { notify: '{nope' }), ['notify:notify_could_not_run'])
  t('unknown code -> unlisted_check', r([fail('hotels:health')], { hotels: file('hotels', [ada('made_up')]) }), ['hotels:unlisted_check'])
  t('setup failure -> health_setup_failed', r([fail('Run npm ci')], {}), ['setup:health_setup_failed'])
  t('a green step with a file is not read', r([{ name: 'hotels:health', conclusion: 'success' }], { hotels: file('hotels', [ada('hotels_list_old')]) }), [])
  t('a continue-on-error notice step is skipped', r([fail('Duyurular sources down (warning, not red)')], {}), [])
  t('the relay notice step is skipped too', r([fail('Duyurular relay down (warning, not red)')], {}), [])
  const out = { code: 'eatery_site_down', kind: 'outside', since: '2026-11-29' }
  const carried = since => carryForward([out], [{ ...out, since }])[0].since
  t('carry: a real older date is carried', carried('2026-11-20'), '2026-11-20')
  t('carry: an impossible date 2026-99-99 is rejected', carried('2026-99-99'), '2026-11-29')
  t('carry: 2026-02-30 is rejected', carried('2026-02-30'), '2026-11-29')
  const bid = { code: 'eatery_menu_old', kind: 'ada', item: 'bidda-badadez', at: '2026-10-30' }
  const nm = { 'bidda-badadez': 'Bidda Badadez' }
  t('named: Bidda line', renderItems([bid], '2026-12-01', nm), ['ADA: Eatery: Bidda Badadez menu 32 days old'])
  t('named: no name -> generic, as today', renderItems([bid], '2026-12-01', {}), ['ADA: Eatery: menu check overdue'])
  t('named: no names at all -> generic', renderItems([bid], '2026-12-01'), ['ADA: Eatery: menu check overdue'])
  t('named: a non-public partner stays generic even with other names', renderItems([{ ...bid, item: 'shut-partner' }], '2026-12-01', nm), ['ADA: Eatery: menu check overdue'])
  const od = { code: 'eatery_site_down', kind: 'outside', since: '2026-11-29', item: 'bidda-badadez' }
  const cf = prevItem => { const r = carryForward([od], [{ code: 'eatery_site_down', kind: 'outside', since: '2026-11-20', ...(prevItem ? { item: prevItem } : {}) }])[0]; return [r.item, r.since] }
  t('carry: a previous item without a partner lends its date, today keeps its own item', cf(null), ['bidda-badadez', '2026-11-20'])
  t('carry: the same partner lends its date', cf('bidda-badadez'), ['bidda-badadez', '2026-11-20'])
  t('carry: another partner\'s history is not borrowed, its name never arrives', cf('gone-partner'), ['bidda-badadez', '2026-11-29'])
  // loadPrevious: which earlier run's artifact is read (a stub fetch; nothing leaves the process).
  const mkRun = (id, extra) => ({ id, status: 'completed', event: 'schedule', head_branch: 'main', display_title: 'daily-health', created_at: `2026-12-0${10 - id}T05:07:00Z`, ...extra })
  const prevOf = async (runs, withArtifact) => {
    const asked = []
    const fetchImpl = async url => {
      asked.push(url.replace('https://api.github.com', ''))
      const json = body => ({ ok: true, json: async () => body, arrayBuffer: async () => new ArrayBuffer(0) })
      if (url.includes('/workflows/daily-health.yml/runs')) return json({ workflow_runs: runs })
      const m = /\/runs\/(\d+)\/artifacts/.exec(url)
      if (m) return json({ artifacts: withArtifact.includes(Number(m[1])) ? [{ id: 900 + Number(m[1]), expired: false }] : [] })
      return json({})
    }
    const r = await loadPrevious({ repo: 'o/r', runId: '99', token: 't', fetchImpl, unzip: () => JSON.stringify({ items: [{ check: 'x' }] }) })
    return { got: r.absent ? 'absent' : 'items', zipFrom: asked.find(u => u.includes('/artifacts/') && u.endsWith('/zip'))?.match(/artifacts\/(\d+)/)?.[1] ?? null }
  }
  const timerRun = (id, extra) => mkRun(id, { event: 'workflow_dispatch', display_title: 'daily-health (timer slot)', ...extra })
  t('previous: the newest scheduled run with an artifact', await prevOf([mkRun(1), mkRun(2)], [1, 2]), { got: 'items', zipFrom: '901' })
  t('previous: a timer-slot run counts as a candidate', await prevOf([timerRun(1), mkRun(2)], [1, 2]), { got: 'items', zipFrom: '901' })
  t('previous: a skipped run without an artifact is passed over', await prevOf([mkRun(1), mkRun(2)], [2]), { got: 'items', zipFrom: '902' })
  t('previous: this run is never its own previous', await prevOf([mkRun(99, { created_at: '2026-12-09T05:07:00Z' }), mkRun(2)], [99, 2]), { got: 'items', zipFrom: '902' })
  t('previous: a hand dispatch is not a candidate', await prevOf([mkRun(1, { event: 'workflow_dispatch', display_title: 'daily-health' }), mkRun(2)], [1, 2]), { got: 'items', zipFrom: '902' })
  t('previous: a timer-titled run on a feature branch is not a candidate', await prevOf([timerRun(1, { head_branch: 'feat/x' }), mkRun(2)], [1, 2]), { got: 'items', zipFrom: '902' })
  t('previous: a run still going is not a candidate', await prevOf([mkRun(1, { status: 'in_progress' }), mkRun(2)], [1, 2]), { got: 'items', zipFrom: '902' })
  t('previous: newest by created_at, not list order', await prevOf([mkRun(2), mkRun(1)], [1, 2]), { got: 'items', zipFrom: '901' })
  t('previous: only the newest 5 candidates are tried', await prevOf([1, 2, 3, 4, 5, 6].map(i => mkRun(i)), [6]), { got: 'absent', zipFrom: null })
  t('previous: none with an artifact -> absent', await prevOf([mkRun(1)], []), { got: 'absent', zipFrom: null })
  console.log(bad ? `\n  ${bad} self-test failure(s).` : '\n  Self-test clean.')
  return bad ? 1 : 0
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  if (process.argv.includes('--selftest')) process.exit(await selftest())
  try { await run() } catch { console.log('::warning title=health verdicts::collector failed, no named alerts') }
  process.exit(0)
}
