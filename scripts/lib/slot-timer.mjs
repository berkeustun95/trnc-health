// ─── The Hermes timer backstop: shared pure logic ────────────────────────────
//
// GitHub runs our cron schedules hours late (or drops them). A systemd timer on Hermes dispatches the same four
// workflows on time (`timer_slot=true`); the GitHub cron stays as the backup. This module is the one place that knows:
//   * the slots (ops/hermes/slot-timer/slots.json, UTC),
//   * what a "timer-slot run" is (workflow_dispatch whose run title is exactly "<workflow> (timer slot)"),
//   * when a slot is DONE (a late cron run skips itself),
//   * when a slot was MISSED (the timer did not fire: Hermes watcher alert + daily-health warning).
// Used by scripts/slot-skip.mjs, check-feed-freshness.mjs, collect-health-verdicts.mjs, scripts/slot-missed.mjs,
// the Hermes watcher (ops/hermes/auto-repair) and scripts/check-slot-timers.mjs. No network here except through the
// injected `getJson`. Public repo: nothing printed from here carries a body, an id of a user or a host.

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

export const TIMER_SUFFIX = ' (timer slot)'
export const timerTitle = (workflow) => `${workflow}${TIMER_SUFFIX}`
export const KNOWN_WORKFLOWS = Object.freeze(['araclar-photo-cleanup', 'daily-health', 'gisekibris-feed', 'novest-images'])
// created_at is GitHub's clock, the timer is Hermes's: a run stamped a few seconds BEFORE the slot is still that slot's.
export const SKEW_MS = 60_000
export const GRACE_MS = 15 * 60_000          // a slot counts as missed only after this long without a timer run
export const WINDOW_MS = 24 * 3_600_000      // the missed check looks back this far
export const MAX_PAGES = 5
const DAY_MS = 86_400_000

export const SLOTS_FILE = resolve(dirname(fileURLToPath(import.meta.url)), '../../ops/hermes/slot-timer/slots.json')

// The fixed vocabulary of ::warning:: texts (never an error message, a body or a host).
export const WARN = Object.freeze({
  api: 'slot check not done, running (api)',
  parse: 'slot check not done, running (parse)',
  slots: 'slot check not done, running (slots)',
  env: 'slot check not done, running (env)',
})

// ─── slots.json ──────────────────────────────────────────────────────────────
// -> { ok: true, active, slots: [{ workflow, utc, timer, minutes }] } | { ok: false, error }   (error from a fixed set)
export function parseSlots(text) {
  let j
  try { j = JSON.parse(text) } catch { return { ok: false, error: 'slots.json is not JSON' } }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return { ok: false, error: 'slots.json is not an object' }
  if (typeof j.active !== 'boolean') return { ok: false, error: 'active must be true or false' }
  if (!Array.isArray(j.slots) || j.slots.length === 0) return { ok: false, error: 'slots must be a non-empty array' }
  const seen = new Set(), seenTimer = new Set(), slots = []
  for (const s of j.slots) {
    if (!s || typeof s !== 'object') return { ok: false, error: 'a slot is not an object' }
    if (!KNOWN_WORKFLOWS.includes(s.workflow)) return { ok: false, error: 'a slot names an unknown workflow' }
    const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(s.utc))
    if (!m) return { ok: false, error: 'a slot time is not HH:MM (UTC)' }
    if (typeof s.timer !== 'string' || !/^ada-slot-[a-z0-9-]+$/.test(s.timer)) return { ok: false, error: 'a slot has no valid timer name' }
    const key = `${s.workflow}@${s.utc}`
    if (seen.has(key)) return { ok: false, error: 'a slot is listed twice' }
    if (seenTimer.has(s.timer)) return { ok: false, error: 'a timer name is used twice' }
    seen.add(key); seenTimer.add(s.timer)
    slots.push({ workflow: s.workflow, utc: s.utc, timer: s.timer, minutes: Number(m[1]) * 60 + Number(m[2]) })
  }
  return { ok: true, active: j.active, slots }
}
export function loadSlots(file = SLOTS_FILE) {
  try { return parseSlots(readFileSync(file, 'utf8')) } catch { return { ok: false, error: 'slots.json is not readable' } }
}

// ─── occurrences ─────────────────────────────────────────────────────────────
const dayStart = (ms) => ms - (((ms % DAY_MS) + DAY_MS) % DAY_MS)
// Every occurrence { workflow, utc, startMs } with fromMs <= start <= toMs, oldest first. `workflow` null = all.
export function occurrences(slots, fromMs, toMs, workflow = null) {
  const out = []
  for (let d = dayStart(fromMs); d <= toMs; d += DAY_MS) {
    for (const s of slots) {
      if (workflow && s.workflow !== workflow) continue
      const startMs = d + s.minutes * 60_000
      if (startMs >= fromMs && startMs <= toMs) out.push({ workflow: s.workflow, utc: s.utc, startMs })
    }
  }
  return out.sort((a, b) => a.startMs - b.startMs || a.workflow.localeCompare(b.workflow))
}
// The newest slot start <= now for that workflow (null when the workflow has no slot).
export function latestSlotStart(slots, workflow, nowMs) {
  const o = occurrences(slots, nowMs - 2 * DAY_MS, nowMs, workflow)
  return o.length ? o[o.length - 1].startMs : null
}

// ─── which runs count ────────────────────────────────────────────────────────
// A timer-slot run: workflow_dispatch, on main, whose run title (the workflow's `run-name`) is exactly
// "<workflow> (timer slot)". Title and event are both fixed by the workflow file, so only `timer_slot=true` produces it.
export const isTimerSlotRun = (run, workflow) =>
  run?.head_branch === 'main' && run.event === 'workflow_dispatch' && run.display_title === timerTitle(workflow)
export const isScheduleRun = (run) => run?.head_branch === 'main' && run.event === 'schedule'
// A run that stands for a slot: the GitHub cron, or the Hermes timer.
export const isSlotRun = (run, workflow) => isScheduleRun(run) || isTimerSlotRun(run, workflow)

const NOT_RUN = ['cancelled', 'skipped']
// Is the slot that started at slotStartMs already served? (a late cron run skips when true)
// Same workflow only (the list is per workflow); never the current run. daily-health: any finished run that is not
// cancelled/skipped counts (a red run already raised its own alert); the others need `success`.
export function slotDone({ runs, workflow, slotStartMs, currentRunId }) {
  return (runs ?? []).find(r =>
    isSlotRun(r, workflow) && r.status === 'completed' && String(r.id) !== String(currentRunId) &&
    Date.parse(r.created_at) >= slotStartMs - SKEW_MS &&
    (workflow === 'daily-health' ? !NOT_RUN.includes(r.conclusion) : r.conclusion === 'success')) ?? null
}

// Occurrences in the last WINDOW_MS that ended >= GRACE_MS ago and have no timer-slot run created in
// [slot - skew, slot + grace]. `runsByWorkflow`: { workflow: runs[] } (unfiltered lists). A workflow whose list is
// absent (unreadable) is skipped, never reported missed.
export function missedSlots({ slots, runsByWorkflow, nowMs }) {
  const missed = []
  for (const o of occurrences(slots, nowMs - WINDOW_MS, nowMs - GRACE_MS)) {
    const runs = runsByWorkflow[o.workflow]
    if (!Array.isArray(runs)) continue
    const hit = runs.some(r => isTimerSlotRun(r, o.workflow) &&
      Date.parse(r.created_at) >= o.startMs - SKEW_MS && Date.parse(r.created_at) <= o.startMs + GRACE_MS)
    if (!hit) missed.push(o)
  }
  return missed
}
export const slotLabel = (o) => `${o.workflow} ${new Date(o.startMs).toISOString().slice(11, 16)} UTC ${new Date(o.startMs).toISOString().slice(0, 10)}`
export const slotKey = (o) => `${o.workflow}@${new Date(o.startMs).toISOString().slice(0, 16)}Z`

// ─── reading runs ────────────────────────────────────────────────────────────
// The UNFILTERED list, filtered on our side: GitHub's status= / event= / branch= / created= filters left out finished
// runs for hours (2026-12-02, PR #666).
// `file` is the workflow FILE name (gisekibris-feed.yml).
export const runsPath = (repo, file, page) => `repos/${repo}/actions/workflows/${file}/runs?per_page=100&page=${page}`
// getJson(path) -> parsed JSON (throws on failure). Pages newest-first until a page reaches back before sinceMs.
export async function runsSince(getJson, repo, workflow, sinceMs, maxPages = MAX_PAGES) {
  const all = []
  for (let page = 1; page <= maxPages; page++) {
    const runs = (await getJson(runsPath(repo, `${workflow}.yml`, page))).workflow_runs
    if (!Array.isArray(runs)) throw new Error('bad runs list')
    all.push(...runs)
    if (runs.length < 100) break
    if (runs.some(r => Date.parse(r.created_at) < sinceMs)) break
  }
  return all
}

// ─── alert dedupe (the Hermes watcher) ──────────────────────────────────────────────
// `notified`: { slotKey: ISO } of occurrences already alerted. -> { fresh: occurrences not alerted yet, notified: next map }.
// One message per missed occurrence; keys older than the look-back window plus a day are dropped.
export function dedupeMissed(missed, notified, nowMs) {
  const next = {}
  for (const [k, at] of Object.entries(notified ?? {})) if (nowMs - Date.parse(at) < WINDOW_MS + DAY_MS) next[k] = at
  const fresh = []
  for (const o of missed) {
    const k = slotKey(o)
    if (Object.hasOwn(next, k)) continue
    fresh.push(o); next[k] = new Date(nowMs).toISOString()
  }
  return { fresh, notified: next }
}
