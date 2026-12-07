#!/usr/bin/env node
// ─── Every scheduled workflow records its run (data jobs, slice 2) ───────────
//
// DERIVED, not a list. Reads three things and makes them agree:
//   1. .github/workflows/*.yml   every file with a `schedule:` trigger (read from the PARSED yaml)
//   2. supabase/migrations/20261205_data_jobs.sql   the seed rows with runner 'github' (the registry)
//   3. scripts/record-data-job-run.mjs   its JOBS allowlist
//
// Rules (WIRING, not presence; the workflows are parsed with js-yaml), per scheduled workflow:
//   * exactly one line in the whole file runs scripts/record-data-job-run.mjs (a --selftest line does not count),
//     exactly one such STEP, in the expected job (never gisekibris-feed's weekly-heartbeat);
//   * the step's `run` is exactly `node scripts/record-data-job-run.mjs --status="$X" --real-run="$Y"` (an echo
//     line does not count, no `${{` inside run); X and Y come from the step's own env: X is the job status
//     (`job.status`, or needs.<job>.result in the split recheck workflow), Y is set and never the literal false;
//   * its `if` contains always() and is not a constant false (absent is red too, except on the recheck's
//     record step, whose JOB carries the always() `if`); no continue-on-error on the step; timeout-minutes set;
//   * it is the LAST step of its job (duyurular-fetch: before the chain step);
//   * duyurular-paused-recheck: the record job `needs` the working job, has environment: production, no job-level
//     continue-on-error and an `if` of the canonical actor rule wrapping an always() condition; the working job has no
//     environment and no `secrets.`;
//   * cancel-in-progress, at workflow or job level, is literally false or absent;
//   * the record step sets no working-directory or shell, and neither the job nor the workflow sets defaults.run (they
//     could point `node scripts/record-data-job-run.mjs` at another file or another interpreter);
//   * duyurular-fetch: the record step is IMMEDIATELY before the chain step (nothing slips in between);
//   * SWITCHABLE workflows (gisekibris-feed, duyurular-fetch, novest-images; data jobs slice 3) carry a `gate` job:
//     its `if` is exactly the canonical actor rule (scripts/check-dispatcher-actor.mjs), no job-level continue-on-error
//     but continue-on-error: true on EVERY step (so a failing step still leaves the job green and the feed runs), environment production, permissions exactly contents: read, outputs.run from its gate step, a
//     checkout with persist-credentials: false, exactly one step running `node scripts/data-job-gate.mjs` with no
//     argument, no working-directory / shell / defaults.run, the service key only on that step and only for the runs
//     that are gated (a pinned expression, so a dry dispatch never reads it), GATE_CHAIN only on duyurular-fetch;
//     and the working job `needs: gate` with EXACTLY the `if` below, inside the actor rule (only the exact output `false` stops it; a failed
//     gate job lets the feed run: fail-open);
//   * TIMER-BACKED workflows (gisekibris-feed, novest-images, araclar-photo-cleanup, daily-health; Hermes timer backstop) carry a
//     first job `slot` (scripts/slot-skip.mjs): permissions exactly contents+actions read, no environment, no secrets, every
//     step continue-on-error: true (fail-open), the one script step with the exact env, outputs.run; every working job
//     `needs` it with the exact `if` (`!cancelled() && needs.slot.outputs.run != 'false'`, plus the gate output where
//     there is a gate: the gate then needs slot too and takes GATE_SLOT and the timer key); the workflow has a boolean
//     timer_slot input (default false) and the run-name; and every condition in the working job that names the schedule
//     also names `inputs.timer_slot == true` (a timer run behaves as a scheduled one: WRITE, REAL_RUN, the record step);
//   * the allowlist equals the seed's github keys, and every github key has a scheduled workflow with that name.
// Prints what it found, so a workflow the patterns MISSED is a visible absence, not a silent one.
// Every problem line starts with the red cross, so a blocked push shows it.
//
//   node scripts/check-data-job-heartbeats.mjs
//   node scripts/check-data-job-heartbeats.mjs --selftest

import { readFileSync, readdirSync } from 'node:fs'
import { resolve, dirname, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { JOBS } from './record-data-job-run.mjs'
import { GATE_JOBS } from './data-job-gate.mjs'
import { actorOk, buildIf, splitIf, DENY } from './check-dispatcher-actor.mjs'

const require = createRequire(import.meta.url)
let yaml
try { yaml = require('js-yaml') } catch { console.error('✗ js-yaml is not installed (npm ci)'); process.exit(1) }

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SEED = 'supabase/migrations/20261205_data_jobs.sql'
const CALL = 'scripts/record-data-job-run.mjs'
const EXACT = /^node scripts\/record-data-job-run\.mjs --status="\$([A-Z][A-Z0-9_]*)" --real-run="\$([A-Z][A-Z0-9_]*)"\s*$/
const JOB_STATUS = '${{ job.status }}'
const GATE_CALL = 'scripts/data-job-gate.mjs'
const GATE_OLD = "!cancelled() && needs.gate.outputs.run != 'false'"
const GATE_IF = `\${{ ACTOR_OK && (${GATE_OLD}) }}`
const KEY_SCHEDULE = "${{ github.event_name == 'schedule' && secrets.SUPABASE_SERVICE_ROLE_KEY || '' }}"
const SLOT_CALL = 'scripts/slot-skip.mjs'
const SLOT_OLD = "!cancelled() && needs.slot.outputs.run != 'false'"
const SLOT_GATE_OLD = "!cancelled() && needs.slot.outputs.run != 'false' && needs.gate.outputs.run != 'false'"
const KEY_SLOT = "${{ (github.event_name == 'schedule' || inputs.timer_slot == true) && secrets.SUPABASE_SERVICE_ROLE_KEY || '' }}"
const TIMER_PIN = "${{ inputs.timer_slot == true && 'true' || 'false' }}"
const KEY_CHAIN = "${{ (github.event_name == 'schedule' || inputs.chain == true) && secrets.SUPABASE_SERVICE_ROLE_KEY || '' }}"

// Where each scheduled workflow's record step must be: the one place a table is unavoidable ("the expected job").
export const EXPECT = Object.freeze({
  'gisekibris-feed': { job: 'sync', slot: true, gate: { key: KEY_SLOT, slot: true } },
  'duyurular-fetch': { job: 'fetch', before: 'Chain the next run', gate: { key: KEY_CHAIN, chain: true } },
  'novest-images': { job: 'run', slot: true, gate: { key: KEY_SLOT, slot: true } },
  'araclar-photo-cleanup': { job: 'run', slot: true },
  'daily-health': { job: 'health', slot: true },
  'duyurular-paused-recheck': { job: 'record', work: 'recheck' },
})

const live = (src) => src.split('\n').filter(l => !/^\s*#/.test(l))
const asArr = (v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v])

export function registryKeys(sql) {
  const keys = []
  for (const m of sql.matchAll(/^\s*\('([a-z0-9-]+)',\s*'github',/gm)) keys.push(m[1])
  return keys
}

export const isScheduled = (doc) => {
  const on = doc?.on
  if (typeof on === 'string') return on === 'schedule'
  if (Array.isArray(on)) return on.includes('schedule')
  return !!on && typeof on === 'object' && Object.prototype.hasOwnProperty.call(on, 'schedule')
}

// An `if` that can never be true: a bare false/0, or a false/0 literal outside quotes.
const constantFalse = (v) => {
  if (v === false || v === 0) return true
  if (typeof v !== 'string') return false
  const e = v.replace(/^\s*\$\{\{|\}\}\s*$/g, '').replace(/'[^']*'|"[^"]*"/g, "''")
  return /(^|[^.\w])(false|0)([^.\w]|$)/.test(e)
}
const hasAlways = (v) => typeof v === 'string' && /\balways\(\)/.test(v) && !constantFalse(v)

function concurrencyProblems(doc) {
  const out = []
  const one = (where, c) => {
    if (c && typeof c === 'object' && 'cancel-in-progress' in c && c['cancel-in-progress'] !== false)
      out.push(`${where} cancel-in-progress must be literally false or absent, found ${JSON.stringify(c['cancel-in-progress'])} (the script records a cancelled run; change its rule first)`)
  }
  one('workflow', doc.concurrency)
  for (const [jn, j] of Object.entries(doc.jobs ?? {})) one(`job ${jn}`, j?.concurrency)
  return out
}

const normIf = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : v)

function defaultsProblems(doc, jobNames) {
  const out = []
  if (doc.defaults && 'run' in doc.defaults) out.push('the workflow sets defaults.run (working-directory / shell could redirect the scripts)')
  for (const jn of jobNames) if (doc.jobs?.[jn]?.defaults && 'run' in doc.jobs[jn].defaults) out.push(`job ${jn} sets defaults.run`)
  return out
}

export function gateProblems(doc, ex, ok) {
  const out = [], jobs = doc.jobs ?? {}
  const g = jobs.gate, w = jobs[ex.job]
  if (!g) { out.push("no job 'gate'"); return out }
  const steps = asArr(g.steps)
  const calls = []
  for (const [jn, j] of Object.entries(jobs)) asArr(j?.steps).forEach((s) => { if (typeof s?.run === 'string' && s.run.includes(GATE_CALL) && !s.run.includes('--selftest')) calls.push({ jn, s }) })
  if (calls.length !== 1) out.push(`${calls.length} steps run the gate script, exactly 1 required`)
  const c = calls[0]
  if (c) {
    if (c.jn !== 'gate') out.push(`the gate script runs in job '${c.jn}', expected 'gate'`)
    if (c.s.run.trim() !== `node ${GATE_CALL}`) out.push(`the gate step's run must be exactly: node ${GATE_CALL} (no argument; found ${JSON.stringify(c.s.run.trim().slice(0, 120))})`)
    if (c.s.id !== 'gate') out.push(`the gate step must have id: gate, found ${JSON.stringify(c.s.id)}`)
    if ('working-directory' in c.s || 'shell' in c.s) out.push('the gate step must not set working-directory or shell')
    if ('if' in c.s) out.push('the gate step must have no if (it must always answer)')
    const env = c.s.env && typeof c.s.env === 'object' ? c.s.env : {}
    if (env.SUPABASE_SERVICE_ROLE_KEY !== ex.gate.key) out.push(`the gate step's SUPABASE_SERVICE_ROLE_KEY must be exactly ${ex.gate.key}, found ${JSON.stringify(env.SUPABASE_SERVICE_ROLE_KEY)} (a dry or hand dispatch must not get the key)`)
    const want = ['EXPO_PUBLIC_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', ...(ex.gate.chain ? ['GATE_CHAIN'] : []), ...(ex.gate.slot ? ['GATE_SLOT'] : [])].sort()
    if (JSON.stringify(Object.keys(env).sort()) !== JSON.stringify(want)) out.push(`the gate step's env must be exactly [${want}], found [${Object.keys(env).sort()}]`)
    if (ex.gate.slot && env.GATE_SLOT !== TIMER_PIN) out.push(`GATE_SLOT must be ${TIMER_PIN}, found ${JSON.stringify(env.GATE_SLOT)}`)
    if (ex.gate.chain && env.GATE_CHAIN !== '${{ inputs.chain == true }}') out.push(`GATE_CHAIN must be \${{ inputs.chain == true }}, found ${JSON.stringify(env.GATE_CHAIN)}`)
  }
  const gateIf = ex.slot ? buildIf(ok, SLOT_OLD) : buildIf(ok)
  if (normIf(g.if) !== gateIf) out.push(`job gate: if must be exactly ${gateIf} (${ex.slot ? 'the actor rule and the slot output' : 'the actor rule alone: it must run on every other event'}), found ${JSON.stringify(g.if)}`)
  if (g['continue-on-error'] !== undefined && g['continue-on-error'] !== false) out.push('job gate must not set job-level continue-on-error (put it on every step instead)')
  for (const s of steps) if (s?.['continue-on-error'] !== true) out.push(`job gate: step '${s?.name ?? s?.uses ?? s?.id}' must set continue-on-error: true (a failing gate step must leave the job green so the feed runs)`)
  if (ex.slot) { if (JSON.stringify(asArr(g.needs)) !== '["slot"]') out.push(`job gate must need exactly slot, found ${JSON.stringify(asArr(g.needs))}`) }
  else if (asArr(g.needs).length) out.push('job gate must not need another job')
  const envName = typeof g.environment === 'string' ? g.environment : g.environment?.name
  if (envName !== 'production') out.push('job gate must have environment: production (the key lives there)')
  if (JSON.stringify(g.permissions) !== JSON.stringify({ contents: 'read' })) out.push(`job gate permissions must be exactly {contents: read}, found ${JSON.stringify(g.permissions)}`)
  if (g.outputs?.run !== '${{ steps.gate.outputs.run }}') out.push(`job gate outputs.run must be \${{ steps.gate.outputs.run }}, found ${JSON.stringify(g.outputs?.run)}`)
  const co = steps.filter(s => typeof s?.uses === 'string' && s.uses.startsWith('actions/checkout@'))
  if (co.length !== 1 || co[0].with?.['persist-credentials'] !== false) out.push('job gate must check out once with persist-credentials: false')
  if (g.env && JSON.stringify(g.env).includes('secrets.')) out.push('job gate: the secrets belong on the gate step only, not the job')
  for (const s of steps) if (s !== c?.s && JSON.stringify(s).includes('secrets.')) out.push(`job gate: step '${s.name ?? s.uses}' mentions secrets.`)
  if (!w) out.push(`no job '${ex.job}'`)
  else {
    if (!asArr(w.needs).includes('gate')) out.push(`job ${ex.job} must need gate`)
    const wantIf = buildIf(ok, ex.slot ? SLOT_GATE_OLD : GATE_OLD)
    if (ex.slot && !asArr(w.needs).includes('slot')) out.push(`job ${ex.job} must need slot`)
    if (normIf(w.if) !== wantIf) out.push(`job ${ex.job}: if must be exactly ${wantIf}, found ${JSON.stringify(w.if)}`)
  }
  return out
}

export function slotProblems(doc, ex, ok, name) {
  const out = [], jobs = doc.jobs ?? {}
  const sj = jobs.slot, w = jobs[ex.job]
  const ti = doc?.on && typeof doc.on === 'object' ? doc.on.workflow_dispatch?.inputs?.timer_slot : undefined
  if (!ti || ti.type !== 'boolean' || ti.default !== false) out.push('workflow_dispatch needs a timer_slot input: type boolean, default false')
  const rn = `\${{ inputs.timer_slot && '${name} (timer slot)' || '${name}' }}`
  if (doc['run-name'] !== rn) out.push(`run-name must be exactly ${rn} (the freshness check and slot-skip read the title), found ${JSON.stringify(doc['run-name'])}`)
  if (!sj) { out.push("no job 'slot'"); return out }
  const calls = []
  for (const [jn, j] of Object.entries(jobs)) asArr(j?.steps).forEach((st) => { if (typeof st?.run === 'string' && st.run.includes(SLOT_CALL)) calls.push({ jn, st }) })
  if (calls.length !== 1) out.push(`${calls.length} steps run the slot script, exactly 1 required`)
  const c = calls[0]
  if (c) {
    if (c.jn !== 'slot') out.push(`the slot script runs in job '${c.jn}', expected 'slot'`)
    if (c.st.run.trim() !== `node ${SLOT_CALL}`) out.push(`the slot step's run must be exactly: node ${SLOT_CALL} (found ${JSON.stringify(c.st.run.trim().slice(0, 120))})`)
    if (c.st.id !== 'slot') out.push(`the slot step must have id: slot, found ${JSON.stringify(c.st.id)}`)
    if ('working-directory' in c.st || 'shell' in c.st) out.push('the slot step must not set working-directory or shell')
    if ('if' in c.st) out.push('the slot step must have no if (it must always answer)')
    const want = { GITHUB_TOKEN: '${{ github.token }}', SLOT_WORKFLOW: name, TIMER_SLOT: TIMER_PIN }
    if (JSON.stringify(c.st.env && Object.fromEntries(Object.entries(c.st.env).sort())) !== JSON.stringify(Object.fromEntries(Object.entries(want).sort()))) out.push(`the slot step's env must be exactly ${JSON.stringify(want)}, found ${JSON.stringify(c.st.env)}`)
  }
  for (const st of asArr(sj.steps)) if (st?.['continue-on-error'] !== true) out.push(`job slot: step '${st?.name ?? st?.uses ?? st?.id}' must set continue-on-error: true (fail-open: a failing step must leave the run going)`)
  if (JSON.stringify(sj.permissions) !== JSON.stringify({ contents: 'read', actions: 'read' })) out.push(`job slot permissions must be exactly {contents: read, actions: read}, found ${JSON.stringify(sj.permissions)}`)
  if ('environment' in sj) out.push('job slot must have no environment')
  if (JSON.stringify(sj).includes('secrets.')) out.push('job slot must not mention secrets.')
  if ('if' in sj) out.push('job slot must have no if')
  if (asArr(sj.needs).length) out.push('job slot must not need another job')
  if (sj['continue-on-error'] !== undefined && sj['continue-on-error'] !== false) out.push('job slot must not set job-level continue-on-error (put it on every step)')
  if (sj.outputs?.run !== '${{ steps.slot.outputs.run }}') out.push(`job slot outputs.run must be \${{ steps.slot.outputs.run }}, found ${JSON.stringify(sj.outputs?.run)}`)
  const co = asArr(sj.steps).filter(st => typeof st?.uses === 'string' && st.uses.startsWith('actions/checkout@'))
  if (co.length !== 1 || co[0].with?.['persist-credentials'] !== false) out.push('job slot must check out once with persist-credentials: false')
  if (!w) return out
  if (!asArr(w.needs).includes('slot')) out.push(`job ${ex.job} must need slot`)
  if (!ex.gate && normIf(w.if) !== buildIf(ok, SLOT_OLD)) out.push(`job ${ex.job}: if must be exactly ${buildIf(ok, SLOT_OLD)}, found ${JSON.stringify(w.if)}`)
  // A timer run stands in for the schedule: every condition of the working job that names the schedule names the timer too.
  const SCH = "github.event_name == 'schedule'", TIM = 'inputs.timer_slot == true'
  const strs = []
  for (const [k, v] of Object.entries(w.env ?? {})) strs.push([`env ${k}`, v])
  for (const st of asArr(w.steps)) {
    if ('if' in st) strs.push([`step '${st.name ?? st.id ?? st.uses}' if`, st.if])
    for (const [k, v] of Object.entries(st.env ?? {})) strs.push([`step '${st.name ?? st.id}' env ${k}`, v])
  }
  for (const [where, v] of strs) if (typeof v === 'string' && v.includes(SCH) && !v.includes(TIM)) out.push(`job ${ex.job}: ${where} names the schedule but not ${TIM} (a timer-slot run must behave as a scheduled one)`)
  return out
}

export function inspectWorkflow(src, expect = EXPECT, file = '') {
  const problems = []
  let doc
  try { doc = yaml.load(src) } catch (e) { return { name: null, scheduled: false, parseError: true, problems: [`yaml does not parse (${e.reason ?? 'error'})`] } }
  const name = typeof doc?.name === 'string' ? doc.name : null
  const scheduled = isScheduled(doc)
  const calls = live(src).filter(l => l.includes(CALL) && !l.includes('--selftest')).length
  const out = { name, scheduled, calls, problems, step: null }
  if (!scheduled) return out
  const ex = expect[name]
  const jobs = doc.jobs ?? {}
  if (!ex) { problems.push(`no wiring expectation for '${name}' (add it to EXPECT in this script)`); return out }
  problems.push(...concurrencyProblems(doc))
  const a = actorOk(basename(file), doc)
  if (!a.expr) { problems.push(...a.problems); return out }
  const ok = a.expr
  if (ex.gate) problems.push(...gateProblems(doc, ex, ok))
  if (ex.slot) problems.push(...slotProblems(doc, ex, ok, name))
  problems.push(...defaultsProblems(doc, Object.keys(jobs).filter(j => j === ex.job || j === 'gate' || j === 'slot')))

  const rec = []
  for (const [jn, j] of Object.entries(jobs))
    asArr(j?.steps).forEach((st, i) => { if (typeof st?.run === 'string' && st.run.includes(CALL) && !st.run.includes('--selftest')) rec.push({ jn, i, st }) })
  if (calls !== 1) problems.push(`${calls} lines run the record script, exactly 1 required`)
  if (rec.length !== 1) problems.push(`${rec.length} record steps, exactly 1 required`)
  const r = rec[0]
  if (!r) return out
  const { jn, i, st } = r
  out.step = { job: jn, index: i, of: asArr(jobs[jn].steps).length, if: st.if, timeout: st['timeout-minutes'], env: st.env }
  if (jn === 'weekly-heartbeat') problems.push('the record step is in weekly-heartbeat')
  if (jn !== ex.job) problems.push(`the record step is in job '${jn}', expected '${ex.job}'`)
  const m = EXACT.exec(st.run.trim())
  if (!m) problems.push(`the record step's run must be exactly: node ${CALL} --status="$X" --real-run="$Y" (found ${JSON.stringify(st.run.trim().slice(0, 120))})`)
  if (st.run.includes('${{')) problems.push("the record step's run contains a ${{ }} expression (put it in env)")
  const env = st.env && typeof st.env === 'object' ? st.env : {}
  if (m) {
    const wantStatus = ex.work ? '${{ needs.' + ex.work + '.result }}' : JOB_STATUS
    if (env[m[1]] !== wantStatus) problems.push(`--status="$${m[1]}": env ${m[1]} must be ${wantStatus}, found ${JSON.stringify(env[m[1]])}`)
    const rr = env[m[2]]
    if (rr === undefined || rr === '' || constantFalse(rr) || (typeof rr === 'string' && rr.trim().toLowerCase() === 'false'))
      problems.push(`--real-run="$${m[2]}": env ${m[2]} must be set and not the literal false, found ${JSON.stringify(rr)}`)
  }
  if (!('if' in st)) { if (!ex.work) problems.push('the record step has no if: always() (it would be skipped after a failure)') }
  else if (!hasAlways(st.if)) problems.push(`the record step's if must contain always() and not be constant false, found ${JSON.stringify(st.if)}`)
  if ('continue-on-error' in st) problems.push('the record step must not set continue-on-error')
  if ('working-directory' in st || 'shell' in st) problems.push('the record step must not set working-directory or shell')
  if (!(Number(st['timeout-minutes']) > 0)) problems.push('the record step has no timeout-minutes')

  const steps = asArr(jobs[jn].steps)
  if (ex.before) {
    const c = steps.findIndex(s => typeof s?.name === 'string' && s.name.startsWith(ex.before))
    if (c < 0) problems.push(`no step named '${ex.before}...' found`)
    else if (i !== c - 1) problems.push(`the record step (#${i + 1}) must be IMMEDIATELY before the '${ex.before}' step (#${c + 1})`)
  } else if (i !== steps.length - 1) problems.push(`the record step is #${i + 1} of ${steps.length}; it must be the last step of its job`)

  if (ex.work) {
    const rj = jobs[jn], wj = jobs[ex.work]
    if (!asArr(rj.needs).includes(ex.work)) problems.push(`job ${jn} must need ${ex.work}`)
    const envName = typeof rj.environment === 'string' ? rj.environment : rj.environment?.name
    if (envName !== 'production') problems.push(`job ${jn} must have environment: production`)
    if (rj['continue-on-error'] !== undefined && rj['continue-on-error'] !== false) problems.push(`job ${jn} must not set job-level continue-on-error (a failed record turns the run red; the actor rule forbids it)`)
    const si = splitIf(rj.if, ok)
    if (si.problems.length) problems.push(...si.problems.map(x => `job ${jn}: ${x}`))
    else if (si.bare || !hasAlways(si.old)) problems.push(`job ${jn}: if must be the actor rule wrapping an always() condition (not constant false), found ${JSON.stringify(rj.if)}`)
    if (!wj) problems.push(`no job '${ex.work}'`)
    else {
      if ('environment' in wj) problems.push(`job ${ex.work} must have no environment`)
      if (JSON.stringify(wj).includes('secrets.')) problems.push(`job ${ex.work} must not mention secrets.`)
    }
  }
  return out
}

// Scheduled workflows whose own red run is the alert and that read one table: no heartbeat record, no registry row.
// events-official: its scheduled job is a read-only fetch of five public sites (no database, no secrets); writes are dispatch-only.
export const UNRECORDED = new Set(['dovec-health', 'events-official'])

export function check({ workflows, seedSql, allowlist, expect = EXPECT }) {
  const problems = [], found = []
  const reg = registryKeys(seedSql)
  if (reg.length === 0) problems.push(`no github rows parsed from ${SEED}`)
  const scheduledNames = []
  for (const [file, src] of Object.entries(workflows)) {
    const w = inspectWorkflow(src, expect, file)
    if (w.parseError) { problems.push(`${file}: ${w.problems[0]}`); continue }
    if (!w.scheduled) {
      if (w.calls) problems.push(`${file}: calls the record script but has no schedule:`)
      continue
    }
    if (UNRECORDED.has(w.name)) {
      if (w.calls) problems.push(`${file}: '${w.name}' is exempt from the heartbeat record but calls the record script`)
      found.push({ file, name: w.name, registered: false, calls: w.calls, step: null, nProblems: 0, exempt: true })
      continue
    }
    scheduledNames.push(w.name)
    found.push({ file, name: w.name, registered: reg.includes(w.name), calls: w.calls, step: w.step, nProblems: w.problems.length })
    if (!reg.includes(w.name)) problems.push(`${file}: name '${w.name}' is not a github key in the seed`)
    for (const p of w.problems) problems.push(`${file}: ${p}`)
  }
  const al = [...allowlist].sort(), rg = [...reg].sort()
  if (JSON.stringify(al) !== JSON.stringify(rg)) problems.push(`record script allowlist [${al}] != seeded github keys [${rg}]`)
  for (const k of reg) if (!scheduledNames.includes(k)) problems.push(`seeded github job '${k}' has no scheduled workflow with that name`)
  return { problems, found, reg }
}

if (process.argv.includes('--selftest')) {
  let bad = 0
  const t = (label, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) bad++; console.log(`  ${ok ? '✓' : '✗'} ${label.padEnd(72)}  ${JSON.stringify(got)}${ok ? '' : `  wanted ${JSON.stringify(want)}`}`) }
  const sql = "  ('job-a', 'github',    'feed', '{}', 'x', interval '1 hour', 1),\n  ('job-f', 'github',    'feed', '{}', 'x', interval '1 hour', 2),\n  ('job-r', 'github',    'feed', '{}', 'x', interval '1 hour', 3),\n  ('job-s', 'github',    'feed', '{}', 'x', interval '1 hour', 5),\n  ('job-n', 'github',    'feed', '{}', 'x', interval '1 hour', 6),\n  ('cron-c', 'cron_http', 'feed', ARRAY['c'], NULL, interval '1 hour', 4),\n"
  const ex = { 'job-a': { job: 'x', gate: { key: KEY_SCHEDULE } }, 'job-f': { job: 'x', before: 'Chain', gate: { key: KEY_CHAIN, chain: true } }, 'job-r': { job: 'rec', work: 'work' }, 'job-s': { job: 'x', slot: true, gate: { key: KEY_SLOT, slot: true } }, 'job-n': { job: 'x', slot: true } }
  const OK = `!${DENY}`
  const gateJob = (chain, slot) => ({
    ...(slot ? { needs: 'slot' } : {}), if: slot ? buildIf(OK, SLOT_OLD) : buildIf(OK), environment: 'production', permissions: { contents: 'read' }, outputs: { run: '${{ steps.gate.outputs.run }}' },
    steps: [{ uses: 'actions/checkout@abc', with: { 'persist-credentials': false }, 'continue-on-error': true }, { uses: 'actions/setup-node@abc', 'continue-on-error': true },
      { name: 'Pause switch', id: 'gate', 'continue-on-error': true, env: { SUPABASE_SERVICE_ROLE_KEY: chain ? KEY_CHAIN : slot ? KEY_SLOT : KEY_SCHEDULE, EXPO_PUBLIC_SUPABASE_URL: '${{ secrets.EXPO_PUBLIC_SUPABASE_URL }}', ...(chain ? { GATE_CHAIN: '${{ inputs.chain == true }}' } : {}), ...(slot ? { GATE_SLOT: TIMER_PIN } : {}) }, run: `node ${GATE_CALL}` }],
  })
  const gated = (o, chain) => { o.jobs.gate = gateJob(chain); o.jobs.x.needs = 'gate'; o.jobs.x.if = buildIf(OK, GATE_OLD) }
  const slotJob = (name) => ({
    'runs-on': 'u', permissions: { contents: 'read', actions: 'read' }, outputs: { run: '${{ steps.slot.outputs.run }}' },
    steps: [{ uses: 'actions/checkout@abc', with: { 'persist-credentials': false }, 'continue-on-error': true }, { uses: 'actions/setup-node@abc', 'continue-on-error': true },
      { name: 'Slot', id: 'slot', 'continue-on-error': true, env: { GITHUB_TOKEN: '${{ github.token }}', SLOT_WORKFLOW: name, TIMER_SLOT: TIMER_PIN }, run: `node ${SLOT_CALL}` }],
  })
  const slotted = (o, name, withGate) => {
    o.on.workflow_dispatch = { inputs: { timer_slot: { type: 'boolean', default: false } } }
    o['run-name'] = `\${{ inputs.timer_slot && '${name} (timer slot)' || '${name}' }}`
    o.jobs = { slot: slotJob(name), ...o.jobs }
    if (withGate) { o.jobs.gate = gateJob(false, true); o.jobs.x.needs = ['slot', 'gate']; o.jobs.x.if = buildIf(OK, SLOT_GATE_OLD) }
    else { o.jobs.x.needs = 'slot'; o.jobs.x.if = buildIf(OK, SLOT_OLD) }
  }
  const RUN = `node ${CALL} --status="$S" --real-run="$RR"`
  const SCHED_OLD = "always() && github.event_name == 'schedule'"
  const SCHED_IF = buildIf(OK, SCHED_OLD)
  const recStep = (status = JOB_STATUS, timer = false) => ({ name: 'Record', if: timer ? "${{ always() && (github.event_name == 'schedule' || inputs.timer_slot == true) }}" : `\${{ ${SCHED_OLD} }}`, 'timeout-minutes': 2, env: { S: status, RR: timer ? "${{ github.event_name == 'schedule' || inputs.timer_slot == true }}" : "${{ github.event_name == 'schedule' }}" }, run: RUN })
  const base = (name) => {
    const o = { name, on: { schedule: [{ cron: '1 * * * *' }], workflow_dispatch: {} }, concurrency: { group: 'g', 'cancel-in-progress': false } }
    if (name === 'job-r') o.jobs = {
      work: { 'runs-on': 'u', steps: [{ run: 'echo hi' }] },
      rec: { needs: ['work'], if: SCHED_IF, environment: 'production', 'runs-on': 'u', steps: [{ uses: 'a/b@1' }, recStep('${{ needs.work.result }}')] },
    }
    else if (name === 'job-s' || name === 'job-n') {
      o.jobs = { x: { steps: [{ run: 'echo hi' }, recStep(JOB_STATUS, true)] } }
      slotted(o, name, name === 'job-s')
    }
    else if (name === 'job-f') { o.jobs = { x: { steps: [{ run: 'echo hi' }, recStep(), { name: 'Chain the next run', run: 'echo chain' }] } }; gated(o, true) }
    else { o.jobs = { x: { steps: [{ run: 'echo hi' }, recStep()] }, other: { steps: [{ run: 'echo o' }] } }; gated(o, false) }
    return o
  }
  const mk = (name, mut) => { const o = base(name); if (mut) mut(o); return yaml.dump(o, { lineWidth: -1 }) }
  const good = () => ({ 'a.yml': mk('job-a'), 'f.yml': mk('job-f'), 'r.yml': mk('job-r'), 's.yml': mk('job-s'), 'n.yml': mk('job-n') })
  const run = (w) => check({ workflows: w, seedSql: sql, allowlist: ['job-a', 'job-f', 'job-n', 'job-r', 'job-s'], expect: ex }).problems
  // A red case: one broken workflow must produce a problem that names its rule.
  const red = (label, replace, needle) => { const hit = run({ ...good(), ...replace }).find(x => x.includes(needle)); t(`red: ${label}`, hit ? hit.slice(0, 110) : null, hit ? hit.slice(0, 110) : '(a problem containing ' + JSON.stringify(needle) + ')') }
  const redA = (label, mut, needle) => red(label, { 'a.yml': mk('job-a', mut) }, needle)
  const redF = (label, mut, needle) => red(label, { 'f.yml': mk('job-f', mut) }, needle)
  const redR = (label, mut, needle) => red(label, { 'r.yml': mk('job-r', mut) }, needle)
  const redS = (label, mut, needle) => red(label, { 's.yml': mk('job-s', mut) }, needle)
  const redN = (label, mut, needle) => red(label, { 'n.yml': mk('job-n', mut) }, needle)
  const rs = (o, job = 'x') => o.jobs[job].steps.find(s => s.name === 'Record')

  t('EXPECT: exactly the three switchable workflows carry a gate', Object.entries(EXPECT).filter(([, v]) => v.gate).map(([k]) => k).sort(), ['duyurular-fetch', 'gisekibris-feed', 'novest-images'])
  t('EXPECT: gate script allowlist equals the gated workflows', [...GATE_JOBS].sort(), Object.entries(EXPECT).filter(([, v]) => v.gate).map(([k]) => k).sort())
  t('registry parse: github rows only', registryKeys(sql), ['job-a', 'job-f', 'job-r', 'job-s', 'job-n'])
  t('a correct set is clean', run(good()), [])
  t('EXPECT covers exactly the six jobs of the allowlist', Object.keys(EXPECT).sort(), [...JOBS].sort())

  redA('no record step', o => { o.jobs.x.steps.pop() }, 'record steps, exactly 1')
  redA('two record steps', o => { o.jobs.x.steps.push({ ...recStep(), name: 'Record 2' }) }, 'record steps, exactly 1')
  redA('the record step in weekly-heartbeat', o => { o.jobs['weekly-heartbeat'] = { steps: [rs(o)] }; o.jobs.x.steps.pop() }, 'in weekly-heartbeat')
  redA('the record step in another job', o => { o.jobs.other.steps.push(o.jobs.x.steps.pop()) }, "expected 'x'")
  redA('an echo line instead of the call', o => { rs(o).run = `echo node ${CALL} --status="$S" --real-run="$RR"` }, 'must be exactly')
  redA('an echo line besides the real step', o => { o.jobs.x.steps.unshift({ run: `echo ${CALL}` }) }, 'exactly 1')
  redA('a ${{ }} inside run', o => { rs(o).run = `node ${CALL} --status="$S" --real-run="` + '${{ github.event_name }}' + '"' }, '${{ }} expression')
  redA('--real-run missing from the call', o => { rs(o).run = `node ${CALL} --status="$S"` }, 'must be exactly')
  redA('status env is not job.status', o => { rs(o).env.S = 'success' }, 'must be ${{ job.status }}')
  redA('step if without always()', o => { rs(o).if = "${{ github.event_name == 'schedule' }}" }, 'always()')
  redA('step if absent', o => { delete rs(o).if }, 'no if: always()')
  redA('step if constant false', o => { rs(o).if = '${{ always() && false }}' }, 'always()')
  redA('step if boolean false', o => { rs(o).if = false }, 'always()')
  redA('continue-on-error on the step', o => { rs(o)['continue-on-error'] = true }, 'must not set continue-on-error')
  redA('no timeout-minutes', o => { delete rs(o)['timeout-minutes'] }, 'timeout-minutes')
  redA('REAL_RUN is the literal string false', o => { rs(o).env.RR = 'false' }, 'literal false')
  redA('REAL_RUN is the boolean false', o => { rs(o).env.RR = false }, 'literal false')
  redA('REAL_RUN is not set', o => { delete rs(o).env.RR }, 'literal false')
  t('a REAL_RUN expression is fine (positive control)', run({ ...good(), 'a.yml': mk('job-a', o => { rs(o).env.RR = "${{ env.WRITE == 'true' && !inputs.limit }}" }) }), [])
  t('a constant REAL_RUN of true is fine (positive control)', run({ ...good(), 'a.yml': mk('job-a', o => { rs(o).env.RR = 'true' }) }), [])
  redA('not the last step of its job', o => { o.jobs.x.steps.push({ run: 'echo after' }) }, 'must be the last step')
  redF('fetch: the record step after the chain step', o => { o.jobs.x.steps.push(o.jobs.x.steps.splice(1, 1)[0]) }, "IMMEDIATELY before the 'Chain")
  redF('fetch: a step between the record step and the chain step', o => { o.jobs.x.steps.splice(2, 0, { name: 'Sneak', run: 'echo sneak' }) }, "IMMEDIATELY before the 'Chain")
  t('fetch: the record step right before the chain step is fine (positive control)', run(good()), [])
  redA('record step with working-directory', o => { rs(o)['working-directory'] = 'evil' }, 'working-directory or shell')
  redA('record step with shell', o => { rs(o).shell = 'python {0}' }, 'working-directory or shell')
  redA('defaults.run at workflow level', o => { o.defaults = { run: { 'working-directory': 'evil' } } }, 'defaults.run')
  redA('defaults.run on the working job', o => { o.jobs.x.defaults = { run: { shell: 'python {0}' } } }, 'sets defaults.run')
  redA('defaults.run on the gate job', o => { o.jobs.gate.defaults = { run: { shell: 'python {0}' } } }, 'job gate sets defaults.run')
  t('defaults without run is fine (positive control)', run({ ...good(), 'a.yml': mk('job-a', o => { o.defaults = { } }) }), [])
  const gs = (o) => o.jobs.gate.steps.find(s => s.id === 'gate')
  redA('no gate job', o => { delete o.jobs.gate }, "no job 'gate'")
  redA('working job does not need gate', o => { delete o.jobs.x.needs }, 'must need gate')
  redA('working job needs another job instead of gate', o => { o.jobs.x.needs = 'other' }, 'must need gate')
  redA('working job if absent', o => { delete o.jobs.x.if }, 'if must be exactly')
  redA('working job if is the bare == true form (fail-closed)', o => { o.jobs.x.if = "${{ needs.gate.outputs.run == 'true' }}" }, 'if must be exactly')
  redA('working job if uses always() (cancel would not halt it)', o => { o.jobs.x.if = "${{ always() && needs.gate.outputs.run != 'false' }}" }, 'if must be exactly')
  redA('working job if drops !cancelled()', o => { o.jobs.x.if = "${{ needs.gate.outputs.run != 'false' }}" }, 'if must be exactly')
  redA('gate job has an extra condition besides the actor rule', o => { o.jobs.gate.if = buildIf(OK, "github.event_name == 'schedule'") }, 'job gate: if must be exactly')
  redA('gate job has no if (no actor rule)', o => { delete o.jobs.gate.if }, 'job gate: if must be exactly')
  redA('gate job with a job-level continue-on-error', o => { o.jobs.gate['continue-on-error'] = true }, 'must not set job-level continue-on-error')
  redA('gate checkout step without continue-on-error', o => { delete o.jobs.gate.steps[0]['continue-on-error'] }, "must set continue-on-error: true")
  redA('gate setup-node step without continue-on-error', o => { delete o.jobs.gate.steps[1]['continue-on-error'] }, "must set continue-on-error: true")
  redA('gate script step without continue-on-error', o => { delete gs(o)['continue-on-error'] }, "must set continue-on-error: true")
  redA('gate step with continue-on-error false', o => { gs(o)['continue-on-error'] = false }, "must set continue-on-error: true")
  redA('working job if without the actor rule (the old exact condition)', o => { o.jobs.x.if = '${{ ' + GATE_OLD + ' }}' }, 'if must be exactly')
  redA('working job if with the paren escape', o => { o.jobs.x.if = buildIf(OK, GATE_OLD + ') || (true') }, 'if must be exactly')
  redA('gate job without environment', o => { delete o.jobs.gate.environment }, 'environment: production')
  redA('gate job with wider permissions', o => { o.jobs.gate.permissions = { contents: 'read', issues: 'write' } }, 'permissions must be exactly')
  redA('gate job without permissions', o => { delete o.jobs.gate.permissions }, 'permissions must be exactly')
  redA('gate job outputs.run missing', o => { delete o.jobs.gate.outputs }, 'outputs.run must be')
  redA('checkout keeps credentials', o => { o.jobs.gate.steps[0].with['persist-credentials'] = true }, 'persist-credentials: false')
  redA('checkout without persist-credentials', o => { delete o.jobs.gate.steps[0].with }, 'persist-credentials: false')
  redA('gate script with an argument', o => { gs(o).run = `node ${GATE_CALL} --run=true` }, 'no argument')
  redA('gate script behind an echo', o => { gs(o).run = `echo node ${GATE_CALL}` }, 'no argument')
  redA('gate script not run at all', o => { gs(o).run = 'echo nothing' }, 'exactly 1 required')
  redA('gate script run twice', o => { o.jobs.gate.steps.push({ run: `node ${GATE_CALL}` }) }, 'exactly 1 required')
  redA('gate script run in the working job', o => { o.jobs.x.steps.unshift({ run: `node ${GATE_CALL}` }) }, 'exactly 1 required')
  redA('gate step with working-directory', o => { gs(o)['working-directory'] = 'evil' }, 'working-directory or shell')
  redA('gate step with shell', o => { gs(o).shell = 'python {0}' }, 'working-directory or shell')
  redA('gate step with an if', o => { gs(o).if = "${{ github.event_name == 'schedule' }}" }, 'must have no if')
  redA('gate step key always set (a dry dispatch would get it)', o => { gs(o).env.SUPABASE_SERVICE_ROLE_KEY = '${{ secrets.SUPABASE_SERVICE_ROLE_KEY }}' }, 'must be exactly')
  redA('gate step key also for dispatches', o => { gs(o).env.SUPABASE_SERVICE_ROLE_KEY = "${{ github.event_name != 'x' && secrets.SUPABASE_SERVICE_ROLE_KEY || '' }}" }, 'must be exactly')
  redA('gate step gets an extra env var', o => { gs(o).env.EXTRA = '1' }, 'env must be exactly')
  redA('gate step gets GATE_CHAIN where it must not', o => { gs(o).env.GATE_CHAIN = 'true' }, 'env must be exactly')
  redA('secrets on the gate JOB env', o => { o.jobs.gate.env = { K: '${{ secrets.K }}' } }, 'secrets belong on the gate step only')
  redA('secrets on another gate step', o => { o.jobs.gate.steps[1].env = { K: '${{ secrets.K }}' } }, 'mentions secrets.')
  redF('fetch: GATE_CHAIN missing', o => { delete o.jobs.gate.steps.find(s => s.id === 'gate').env.GATE_CHAIN }, 'env must be exactly')
  redF('fetch: GATE_CHAIN hard-wired true', o => { o.jobs.gate.steps.find(s => s.id === 'gate').env.GATE_CHAIN = 'true' }, 'GATE_CHAIN must be')
  redF('fetch: key only for schedule (a chain run would not be gated)', o => { o.jobs.gate.steps.find(s => s.id === 'gate').env.SUPABASE_SERVICE_ROLE_KEY = KEY_SCHEDULE }, 'must be exactly')
  redF('fetch: no chain step', o => { o.jobs.x.steps.pop() }, "no step named 'Chain")
  t('fetch: a step after the chain is fine (positive control)', run({ ...good(), 'f.yml': mk('job-f', o => { o.jobs.x.steps.push({ run: 'echo tail' }) }) }), [])
  // ─── Hermes timer backstop: the slot job, its wiring, and the timer-as-schedule rule ───
  const ss = (o) => o.jobs.slot.steps.find(x => x.id === 'slot')
  t('slot: a correct gated + a correct ungated workflow are clean (positive control)', [run(good()).length, Object.keys(EXPECT).filter(k => EXPECT[k].slot).sort()], [0, ['araclar-photo-cleanup', 'daily-health', 'gisekibris-feed', 'novest-images']])
  redS('slot: no slot job', o => { delete o.jobs.slot }, "no job 'slot'")
  redN('slot: no slot job (ungated)', o => { delete o.jobs.slot }, "no job 'slot'")
  redS('slot: the working job does not need slot', o => { o.jobs.x.needs = ['gate'] }, 'must need slot')
  redN('slot: the working job does not need slot (ungated)', o => { delete o.jobs.x.needs }, 'must need slot')
  redS('slot: the gate does not need slot', o => { delete o.jobs.gate.needs }, 'must need exactly slot')
  redS('slot: the gate needs slot and something else', o => { o.jobs.gate.needs = ['slot', 'x'] }, 'must need exactly slot')
  redS('slot: working job if forgets the slot output', o => { o.jobs.x.if = buildIf(OK, GATE_OLD) }, 'if must be exactly')
  redS('slot: working job if forgets the gate output', o => { o.jobs.x.if = buildIf(OK, SLOT_OLD) }, 'if must be exactly')
  redS('slot: gate if forgets the slot output', o => { o.jobs.gate.if = buildIf(OK) }, 'job gate: if must be exactly')
  redS('slot: a skipped slot cannot stop the gate if it is == true (fail-closed form)', o => { o.jobs.x.if = buildIf(OK, "!cancelled() && needs.slot.outputs.run == 'true' && needs.gate.outputs.run != 'false'") }, 'if must be exactly')
  redN('slot: ungated working job if forgets the slot output', o => { o.jobs.x.if = buildIf(OK) }, 'if must be exactly')
  redN('slot: ungated working job if with always() (cancel would not halt it)', o => { o.jobs.x.if = buildIf(OK, "always() && needs.slot.outputs.run != 'false'") }, 'if must be exactly')
  redS('slot: the gate does not get GATE_SLOT', o => { delete o.jobs.gate.steps.find(x => x.id === 'gate').env.GATE_SLOT }, 'env must be exactly')
  redS('slot: GATE_SLOT hard-wired true', o => { o.jobs.gate.steps.find(x => x.id === 'gate').env.GATE_SLOT = 'true' }, 'GATE_SLOT must be')
  redS('slot: the gate key only for schedule (a timer run would not be gated)', o => { o.jobs.gate.steps.find(x => x.id === 'gate').env.SUPABASE_SERVICE_ROLE_KEY = KEY_SCHEDULE }, 'must be exactly')
  redN('slot: slot job with an environment', o => { o.jobs.slot.environment = 'production' }, 'no environment')
  redN('slot: slot job with write permission', o => { o.jobs.slot.permissions = { contents: 'read', actions: 'read', issues: 'write' } }, 'permissions must be exactly')
  redN('slot: slot job without actions: read', o => { o.jobs.slot.permissions = { contents: 'read' } }, 'permissions must be exactly')
  redN('slot: slot job without a permissions block', o => { delete o.jobs.slot.permissions }, 'permissions must be exactly')
  redN('slot: secrets on the slot job', o => { ss(o).env.K = '${{ secrets.K }}' }, 'must not mention secrets.')
  redN('slot: slot job with an if', o => { o.jobs.slot.if = "${{ github.event_name == 'schedule' }}" }, 'job slot must have no if')
  redN('slot: slot job needing another job', o => { o.jobs.slot.needs = 'x' }, 'must not need another job')
  redN('slot: slot job with a job-level continue-on-error', o => { o.jobs.slot['continue-on-error'] = true }, 'job-level continue-on-error')
  redN('slot: slot script step without continue-on-error (fail-closed)', o => { delete ss(o)['continue-on-error'] }, 'must set continue-on-error: true')
  redN('slot: slot checkout without continue-on-error', o => { delete o.jobs.slot.steps[0]['continue-on-error'] }, 'must set continue-on-error: true')
  redN('slot: slot script step with an if', o => { ss(o).if = '${{ success() }}' }, 'must have no if')
  redN('slot: slot script with an argument', o => { ss(o).run = `node ${SLOT_CALL} --x` }, 'must be exactly')
  redN('slot: slot script behind an echo', o => { ss(o).run = `echo node ${SLOT_CALL}` }, 'must be exactly')
  redN('slot: slot script run twice', o => { o.jobs.slot.steps.push({ run: `node ${SLOT_CALL}`, 'continue-on-error': true }) }, 'exactly 1 required')
  redN('slot: slot script run in the working job', o => { o.jobs.x.steps.unshift({ run: `node ${SLOT_CALL}` }) }, 'exactly 1 required')
  redN('slot: SLOT_WORKFLOW names another workflow', o => { ss(o).env.SLOT_WORKFLOW = 'other' }, 'env must be exactly')
  redN('slot: TIMER_SLOT hard-wired false', o => { ss(o).env.TIMER_SLOT = 'false' }, 'env must be exactly')
  redN('slot: an extra env var on the slot step', o => { ss(o).env.EXTRA = '1' }, 'env must be exactly')
  redN('slot: slot step with working-directory', o => { ss(o)['working-directory'] = 'evil' }, 'working-directory or shell')
  redN('slot: slot step id is not slot', o => { ss(o).id = 'x' }, 'must have id: slot')
  redN('slot: outputs.run missing', o => { delete o.jobs.slot.outputs }, 'outputs.run must be')
  redN('slot: checkout keeps credentials', o => { o.jobs.slot.steps[0].with['persist-credentials'] = true }, 'persist-credentials: false')
  redN('slot: no timer_slot input', o => { o.on.workflow_dispatch = {} }, 'timer_slot input')
  redN('slot: timer_slot input defaults true', o => { o.on.workflow_dispatch.inputs.timer_slot.default = true }, 'timer_slot input')
  redN('slot: timer_slot input is a string', o => { o.on.workflow_dispatch.inputs.timer_slot.type = 'string' }, 'timer_slot input')
  redN('slot: run-name missing', o => { delete o['run-name'] }, 'run-name must be exactly')
  redN('slot: run-name names the wrong workflow', o => { o['run-name'] = "${{ inputs.timer_slot && 'other (timer slot)' || 'other' }}" }, 'run-name must be exactly')
  redN('slot: record step if names the schedule but not the timer', o => { rs(o).if = `\${{ ${SCHED_OLD} }}` }, 'names the schedule but not inputs.timer_slot == true')
  redN('slot: REAL_RUN names the schedule but not the timer', o => { rs(o).env.RR = "${{ github.event_name == 'schedule' }}" }, 'names the schedule but not inputs.timer_slot == true')
  redN('slot: a job-env WRITE gate names the schedule but not the timer', o => { o.jobs.x.env = { WRITE: "${{ github.event_name == 'schedule' || inputs.apply == true }}" } }, 'env WRITE names the schedule but not')
  redN('slot: another step condition names the schedule but not the timer', o => { o.jobs.x.steps.unshift({ name: 'Watchdog', if: "${{ github.event_name == 'schedule' }}", run: 'echo w' }) }, "step 'Watchdog' if names the schedule")
  t('slot: a step condition naming both is fine (positive control)', run({ ...good(), 'n.yml': mk('job-n', o => { o.jobs.x.steps.unshift({ name: 'Watchdog', if: "${{ github.event_name == 'schedule' || inputs.timer_slot == true }}", run: 'echo w' }) }) }), [])
  t('slot: a schedule mention OUTSIDE the working job (weekly-heartbeat style) is fine (positive control)', run({ ...good(), 'n.yml': mk('job-n', o => { o.jobs.weekly = { if: "${{ github.event_name == 'schedule' }}", steps: [{ run: 'echo w' }] } }) }), [])
  redR('recheck: the record job does not need the working job', o => { o.jobs.rec.needs = [] }, 'must need work')
  redR('recheck: the record job has no environment production', o => { delete o.jobs.rec.environment }, 'environment: production')
  redR('recheck: the record job has a job-level continue-on-error', o => { o.jobs.rec['continue-on-error'] = true }, 'must not set job-level continue-on-error')
  redR('recheck: the record job if has no always()', o => { o.jobs.rec.if = buildIf(OK, "github.event_name == 'schedule'") }, 'always()')
  redR('recheck: the record job if has no actor rule', o => { o.jobs.rec.if = '${{ ' + SCHED_OLD + ' }}' }, 'job rec: if is not the canonical')
  redR('recheck: the record job if is the bare actor rule (no always())', o => { o.jobs.rec.if = buildIf(OK) }, 'always()')
  redR('recheck: the record job if has the paren escape', o => { o.jobs.rec.if = buildIf(OK, SCHED_OLD + ') || (true') }, 'closes the wrapper early')
  redR('recheck: the working job has an environment', o => { o.jobs.work.environment = 'production' }, 'must have no environment')
  redR('recheck: the working job mentions secrets.', o => { o.jobs.work.steps[0].env = { K: '${{ secrets.K }}' } }, 'must not mention secrets.')
  redR('recheck: status is not needs.<work>.result', o => { rs(o, 'rec').env.S = JOB_STATUS }, 'needs.work.result')
  redR('recheck: continue-on-error on the record STEP', o => { rs(o, 'rec')['continue-on-error'] = true }, 'must not set continue-on-error')
  redA('cancel-in-progress: true', o => { o.concurrency['cancel-in-progress'] = true }, 'cancel-in-progress')
  redA('cancel-in-progress as an expression', o => { o.concurrency['cancel-in-progress'] = "${{ github.event_name == 'push' }}" }, 'cancel-in-progress')
  redA('cancel-in-progress: true on a job', o => { o.jobs.x.concurrency = { group: 'j', 'cancel-in-progress': true } }, 'cancel-in-progress')
  t('cancel-in-progress absent is fine (positive control)', run({ ...good(), 'a.yml': mk('job-a', o => { o.concurrency = 'plain-group' }) }), [])
  const flow = mk('job-a', o => { o.jobs.x.steps.pop() }).replace(/^on:[\s\S]*?^concurrency:/m, "on: { schedule: [ { cron: '1 * * * *' } ] }\nconcurrency:")
  t('flow-style on.schedule is detected (its missing step is red)', run({ ...good(), 'a.yml': flow }).some(x => x.includes('record steps, exactly 1')), true)
  t('on: "schedule" as a bare string is scheduled', isScheduled({ on: 'schedule' }), true)
  t('a dispatch-only workflow is not scheduled', isScheduled({ on: { workflow_dispatch: {} } }), false)
  red('a scheduled workflow with no EXPECT entry', { 'c.yml': mk('other', o => { o.jobs.x.steps.pop() }) }, 'no wiring expectation')
  red('a name not in the registry', { 'z.yml': mk('job-z') }, 'is not a github key')
  t('red: a seeded job with no workflow', check({ workflows: { 'a.yml': mk('job-a') }, seedSql: sql, allowlist: ['job-a', 'job-f', 'job-n', 'job-r', 'job-s'], expect: ex }).problems.some(p => p.includes("seeded github job 'job-f'")), true)
  t('red: an allowlist that differs', check({ workflows: good(), seedSql: sql, allowlist: ['job-a', 'job-f', 'job-r', 'job-x'], expect: ex }).problems.some(p => p.includes('allowlist')), true)
  red('an unparsable workflow', { 'bad.yml': 'name: [unclosed\non: {' }, 'does not parse')
  red('an unscheduled workflow calling the script', { 'c.yml': `name: job-a\non:\n  workflow_dispatch:\njobs:\n  x:\n    steps:\n      - run: node ${CALL}\n` }, 'has no schedule')
  t('an unscheduled workflow is ignored', run({ ...good(), 'c.yml': 'name: other\non:\n  workflow_dispatch:\n' }), [])
  t('a --selftest line is not a record step', run({ ...good(), 'a.yml': mk('job-a', o => { o.jobs.other.steps.push({ run: `node ${CALL} --selftest` }) }) }), [])
  t('a commented-out call does not count', run({ ...good(), 'a.yml': mk('job-a') + `# node ${CALL}\n` }), [])
  console.log(bad ? `\n  ${bad} self-test failure(s).` : '\n  Self-test clean.')
  process.exit(bad ? 1 : 0)
}

const wfDir = resolve(ROOT, '.github/workflows')
const workflows = Object.fromEntries(readdirSync(wfDir).filter(f => /\.ya?ml$/.test(f)).sort().map(f => [`.github/workflows/${f}`, readFileSync(resolve(wfDir, f), 'utf8')]))
const { problems, found, reg } = check({ workflows, seedSql: readFileSync(resolve(ROOT, SEED), 'utf8'), allowlist: JOBS })

const gatedNames = Object.entries(EXPECT).filter(([, v]) => v.gate).map(([k]) => k).sort()
if (JSON.stringify(gatedNames) !== JSON.stringify([...GATE_JOBS].sort())) problems.push(`gate script allowlist [${[...GATE_JOBS]}] != workflows expected to carry a gate [${gatedNames}]`)
console.log(`\nSeeded github jobs (${reg.length}): ${reg.join(', ')}`)
console.log(`Record-script allowlist (${JOBS.length}): ${[...JOBS].join(', ')}`)
console.log(`\nScheduled workflows that record (${found.length}):`)
for (const f of found) {
  const st = f.step
  console.log(`  ${f.registered && f.nProblems === 0 ? '✓' : '✗'} ${f.file}  name=${f.name}  record lines=${f.calls}`)
  if (EXPECT[f.name]?.gate) console.log(`      gate: job 'gate' (if = the actor rule, every step continue-on-error) -> job ${EXPECT[f.name].job} needs it, if ${GATE_IF}${f.nProblems === 0 ? '' : '  (see problems)'}`)
  if (st) {
    const rr = Object.entries(st.env ?? {}).find(([k]) => /REAL_RUN/.test(k))
    console.log(`      step: job=${st.job} #${st.index + 1} of ${st.of}  if=${JSON.stringify(st.if ?? null)}  timeout=${st.timeout}  ${rr ? rr[0] + '=' + JSON.stringify(rr[1]) : 'no REAL_RUN env'}`)
  }
}
if (problems.length) {
  console.error(`\n✗ ${problems.length} problem(s):`)
  for (const p of problems) console.error(`  ✗ ${p}`)
  process.exit(1)
}
console.log('\n✓ every scheduled data job records its run, and the registry, the allowlist and the workflows agree.')
