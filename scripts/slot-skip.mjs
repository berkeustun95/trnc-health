#!/usr/bin/env node
// ─── slot-skip — has this slot already been served? (first job `slot` of the four timer-backed workflows) ───
//
//   node scripts/slot-skip.mjs               (Actions only: GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_RUN_ID,
//                                             GITHUB_EVENT_NAME, SLOT_WORKFLOW, TIMER_SLOT, GITHUB_OUTPUT)
//   node scripts/slot-skip.mjs --selftest    (offline)
//
// Writes `run=true|false` to GITHUB_OUTPUT. The working jobs run unless the output is exactly `false`.
//   * Checked only for `schedule` runs and timer-slot runs (workflow_dispatch + TIMER_SLOT=true). A hand dispatch writes
//     run=true without any API call.
//   * `false` iff a run of the SAME workflow on main, either a schedule run or a timer-slot run, created at/after the
//     latest slot start <= now (slots.json), not this run, concluded `success` (daily-health: any completed run that is
//     not cancelled/skipped) already exists. See scripts/lib/slot-timer.mjs `slotDone`.
//   * FAIL-OPEN: any error (API, parse, missing slots, missing env) writes run=true and ONE ::warning:: from the fixed
//     vocabulary in slot-timer.mjs. Never a body, never an error text.
//   * Reads the UNFILTERED runs list and filters here (GitHub's status=/event=/branch=/created= filters left out
//     finished runs for hours, PR #666). Prints run ids, conclusions and the slot time only.
// A skipped run records no heartbeat row (the record step lives in the job that this output skips).
// Read-only: `actions: read` token, no secrets.

import { appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { KNOWN_WORKFLOWS, WARN, SKEW_MS, loadSlots, parseSlots, latestSlotStart, slotDone, runsSince } from './lib/slot-timer.mjs'

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/

// -> { run, lines }. `getJson(path)` is injected; `slots` is a parsed result (parseSlots/loadSlots).
export async function decide({ env, getJson, slots, nowMs }) {
  const open = (warn) => ({ run: true, lines: [`::warning::slot-skip: ${warn}`] })
  const workflow = env.SLOT_WORKFLOW
  if (!KNOWN_WORKFLOWS.includes(workflow)) return open(WARN.env)
  const ev = env.GITHUB_EVENT_NAME
  const timer = ev === 'workflow_dispatch' && env.TIMER_SLOT === 'true'
  if (ev !== 'schedule' && !timer) return { run: true, lines: [`slot-skip: ${ev === 'workflow_dispatch' ? 'dispatched by hand' : 'not a slot run'}, not checked`] }
  if (!REPO_RE.test(env.GITHUB_REPOSITORY ?? '') || !/^\d+$/.test(env.GITHUB_RUN_ID ?? '')) return open(WARN.env)
  if (!slots?.ok) return open(WARN.slots)
  const slotStartMs = latestSlotStart(slots.slots, workflow, nowMs)
  if (slotStartMs === null) return open(WARN.slots)
  let runs
  try { runs = await runsSince(getJson, env.GITHUB_REPOSITORY, workflow, slotStartMs - SKEW_MS) } catch (e) { return open(e?.message === 'bad runs list' ? WARN.parse : WARN.api) }
  const slotAt = new Date(slotStartMs).toISOString().slice(0, 16) + 'Z'
  const done = slotDone({ runs, workflow, slotStartMs, currentRunId: env.GITHUB_RUN_ID })
  if (!done) return { run: true, lines: [`slot-skip: ${workflow} slot ${slotAt} not served yet, running`] }
  return { run: false, lines: [`::notice::slot-skip: ${workflow} slot ${slotAt} already served by run ${done.id} (${done.event}, ${done.conclusion}), skipping`] }
}

async function main() {
  const env = process.env
  const out = (o) => {
    for (const l of o.lines) console.log(l)
    try { if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `run=${o.run ? 'true' : 'false'}\n`) } catch { /* the job then reads an empty output = run */ }
    process.exit(0)
  }
  if (env.GITHUB_ACTIONS !== 'true') { console.error('slot-skip: REFUSED: this runs only inside the workflows.  Offline check: node scripts/slot-skip.mjs --selftest'); process.exit(1) }
  try {
    const token = (env.GITHUB_TOKEN || '').trim()
    if (!token) out({ run: true, lines: [`::warning::slot-skip: ${WARN.env}`] })
    const getJson = async (path) => {
      const res = await fetch(`https://api.github.com/${path}`, { redirect: 'error', signal: AbortSignal.timeout(15_000),
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' } })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return res.json()
    }
    out(await decide({ env, getJson, slots: loadSlots(), nowMs: Date.now() }))
  } catch { out({ run: true, lines: [`::warning::slot-skip: ${WARN.api}`] }) }
}

// ─── Self-test (offline) ─────────────────────────────────────────────────────
export async function selftest() {
  let bad = 0
  const t = (label, got, want) => { const g = JSON.stringify(got), w = JSON.stringify(want), ok = g === w; if (!ok) bad++; console.log(`  ${ok ? '✓' : '✗'} ${label.padEnd(70)} ${g}${ok ? '' : `  wanted ${w}`}`) }
  const slots = parseSlots(JSON.stringify({ active: false, slots: [
    { workflow: 'gisekibris-feed', utc: '04:15', timer: 'ada-slot-gisekibris-feed' },
    { workflow: 'daily-health', utc: '05:07', timer: 'ada-slot-daily-health' },
    { workflow: 'novest-images', utc: '05:20', timer: 'ada-slot-novest-images-am' },
    { workflow: 'novest-images', utc: '15:20', timer: 'ada-slot-novest-images-pm' }] }))
  const nowMs = Date.parse('2026-12-03T12:00:00Z')
  const base = { GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'o/r', GITHUB_RUN_ID: '500', GITHUB_EVENT_NAME: 'schedule', SLOT_WORKFLOW: 'gisekibris-feed', TIMER_SLOT: 'false' }
  const run = (id, extra) => ({ id, status: 'completed', conclusion: 'success', event: 'schedule', head_branch: 'main', display_title: 'gisekibris-feed', created_at: '2026-12-03T04:15:30Z', ...extra })
  const timer = (id, extra) => run(id, { event: 'workflow_dispatch', display_title: 'gisekibris-feed (timer slot)', ...extra })
  const list = (runs) => async () => ({ workflow_runs: runs })
  const d = async (label, runs, want, env = {}, getJson = list(runs), at = nowMs) => { const r = await decide({ env: { ...base, ...env }, getJson, slots, nowMs: at }); t(label, [r.run, r.lines.map(l => l.replace(/^::(\w+)::/, '$1: '))], want) }

  await d('schedule run, a green schedule run already served the slot', [run(1)], [false, ['notice: slot-skip: gisekibris-feed slot 2026-12-03T04:15Z already served by run 1 (schedule, success), skipping']])
  await d('timer run served the slot -> a late cron run skips', [timer(1)], [false, ['notice: slot-skip: gisekibris-feed slot 2026-12-03T04:15Z already served by run 1 (workflow_dispatch, success), skipping']])
  await d('a red timer run does not serve it', [timer(1, { conclusion: 'failure' })], [true, ['slot-skip: gisekibris-feed slot 2026-12-03T04:15Z not served yet, running']])
  await d('a run still going does not serve it', [timer(1, { status: 'in_progress', conclusion: null })], [true, ['slot-skip: gisekibris-feed slot 2026-12-03T04:15Z not served yet, running']])
  await d('a cancelled run does not serve it', [timer(1, { conclusion: 'cancelled' })], [true, ['slot-skip: gisekibris-feed slot 2026-12-03T04:15Z not served yet, running']])
  await d('yesterday\'s green run does not serve today\'s slot', [run(1, { created_at: '2026-12-02T04:15:30Z' })], [true, ['slot-skip: gisekibris-feed slot 2026-12-03T04:15Z not served yet, running']])
  await d('created 30 s BEFORE the slot (clock skew) still serves it', [timer(1, { created_at: '2026-12-03T04:14:30Z' })], [false, ['notice: slot-skip: gisekibris-feed slot 2026-12-03T04:15Z already served by run 1 (workflow_dispatch, success), skipping']])
  await d('created 2 min before the slot does not', [timer(1, { created_at: '2026-12-03T04:13:00Z' })], [true, ['slot-skip: gisekibris-feed slot 2026-12-03T04:15Z not served yet, running']])
  await d('this run itself is never its own proof', [run(500)], [true, ['slot-skip: gisekibris-feed slot 2026-12-03T04:15Z not served yet, running']])
  await d('a hand dispatch (other title) does not serve it', [run(1, { event: 'workflow_dispatch' })], [true, ['slot-skip: gisekibris-feed slot 2026-12-03T04:15Z not served yet, running']])
  await d('a timer-titled run on a feature branch does not', [timer(1, { head_branch: 'feat/x' })], [true, ['slot-skip: gisekibris-feed slot 2026-12-03T04:15Z not served yet, running']])
  await d('a title with the words mid-string does not', [timer(1, { display_title: 'x gisekibris-feed (timer slot) y' })], [true, ['slot-skip: gisekibris-feed slot 2026-12-03T04:15Z not served yet, running']])
  await d('another workflow\'s timer title does not', [timer(1, { display_title: 'novest-images (timer slot)' })], [true, ['slot-skip: gisekibris-feed slot 2026-12-03T04:15Z not served yet, running']])
  await d('a timer run itself checks too (the cron ran on time)', [run(1)], [false, ['notice: slot-skip: gisekibris-feed slot 2026-12-03T04:15Z already served by run 1 (schedule, success), skipping']], { GITHUB_EVENT_NAME: 'workflow_dispatch', TIMER_SLOT: 'true' })
  const dh = { SLOT_WORKFLOW: 'daily-health' }
  await d('daily-health: a RED finished run counts', [run(1, { conclusion: 'failure', display_title: 'daily-health', created_at: '2026-12-03T05:07:30Z' })], [false, ['notice: slot-skip: daily-health slot 2026-12-03T05:07Z already served by run 1 (schedule, failure), skipping']], dh)
  await d('daily-health: a cancelled run does not', [run(1, { conclusion: 'cancelled', created_at: '2026-12-03T05:07:30Z' })], [true, ['slot-skip: daily-health slot 2026-12-03T05:07Z not served yet, running']], dh)
  await d('daily-health: a skipped run does not', [run(1, { conclusion: 'skipped', created_at: '2026-12-03T05:07:30Z' })], [true, ['slot-skip: daily-health slot 2026-12-03T05:07Z not served yet, running']], dh)
  const nv = { SLOT_WORKFLOW: 'novest-images' }
  await d('novest: the 05:20 run serves the 05:20 slot', [run(1, { created_at: '2026-12-03T05:20:30Z' })], [false, ['notice: slot-skip: novest-images slot 2026-12-03T05:20Z already served by run 1 (schedule, success), skipping']], nv)
  await d('novest: at 16:00 the 05:20 run does not serve the 15:20 slot', [run(1, { created_at: '2026-12-03T05:20:30Z' })], [true, ['slot-skip: novest-images slot 2026-12-03T15:20Z not served yet, running']], nv, undefined, Date.parse('2026-12-03T16:00:00Z'))
  await d('hand dispatch: run, and the API is never called', [], [true, ['slot-skip: dispatched by hand, not checked']], { GITHUB_EVENT_NAME: 'workflow_dispatch' }, async () => { throw new Error('API CALLED') })
  await d('dispatch with timer_slot=false is a hand run', [], [true, ['slot-skip: dispatched by hand, not checked']], { GITHUB_EVENT_NAME: 'workflow_dispatch', TIMER_SLOT: 'false' }, async () => { throw new Error('API CALLED') })
  await d('FAIL-OPEN: the API throws -> run + one api warning', [], [true, ['warning: slot-skip: slot check not done, running (api)']], {}, async () => { throw new Error('HTTP 502 hostile body') })
  await d('FAIL-OPEN: the list has the wrong shape -> parse warning', [], [true, ['warning: slot-skip: slot check not done, running (parse)']], {}, async () => ({ workflow_runs: 'x' }))
  await d('FAIL-OPEN: an unknown workflow -> env warning', [], [true, ['warning: slot-skip: slot check not done, running (env)']], { SLOT_WORKFLOW: 'supabase-migrate' })
  await d('FAIL-OPEN: a bad repository -> env warning', [], [true, ['warning: slot-skip: slot check not done, running (env)']], { GITHUB_REPOSITORY: 'x y' })
  { const r = await decide({ env: base, getJson: list([]), slots: { ok: false }, nowMs }); t('FAIL-OPEN: no slots -> slots warning', [r.run, r.lines], [true, ['::warning::slot-skip: slot check not done, running (slots)']]) }
  { const r = await decide({ env: { ...base, SLOT_WORKFLOW: 'araclar-photo-cleanup' }, getJson: list([]), slots, nowMs }); t('FAIL-OPEN: a workflow with no slot -> slots warning', [r.run, r.lines], [true, ['::warning::slot-skip: slot check not done, running (slots)']]) }
  // Paging: the unfiltered list is read page by page until a page reaches back before the slot.
  { const asked = []
    const page = (n) => Array.from({ length: 100 }, (_, i) => run(1000 + n * 100 + i, { created_at: n === 1 ? '2026-12-03T10:00:00Z' : '2026-12-03T03:00:00Z', conclusion: 'failure' }))
    const getJson = async (p) => { asked.push(/[?&]page=(\d+)/.exec(p)[1]); return { workflow_runs: asked.length === 1 ? page(1) : asked.length === 2 ? [...page(2).slice(0, 99), run(7)] : page(9) } }
    const r = await decide({ env: base, getJson, slots, nowMs })
    t('paging: stops at the page that reaches back before the slot; finds the green run on it', [asked, r.run], [['1', '2'], false]) }
  t('the runs URL carries no GitHub-side filter', await (async () => { let u = ''; await decide({ env: base, getJson: async (p) => { u = p; return { workflow_runs: [] } }, slots, nowMs }); return /[?&](status|event|branch|created)=/.test(u) })(), false)

  console.log(bad ? `\n  ${bad} self-test failure(s).` : '\n  Self-test clean.')
  return bad ? 1 : 0
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  if (process.argv.includes('--selftest')) process.exit(await selftest())
  await main()
}
