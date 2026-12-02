#!/usr/bin/env node
// ─── Did the Hermes timer miss a slot in the last 24 h? (daily-health warning input) ─────────────────────────
// Reads each slot workflow's UNFILTERED run list (GitHub API, read-only token) and writes a small verdict file:
//   line 1: off (slots.json active:false) | unknown (list unreadable, warning only) | ok | missed
//   then, for missed: "- <workflow> HH:MM UTC YYYY-MM-DD" per missed occurrence.
// Never exits non-zero for a missed slot: it is a warning, not red. Fixed vocabulary, no bodies, no ids, no host.
//   node scripts/slot-missed.mjs --out <file>      (env GITHUB_TOKEN, GITHUB_REPOSITORY)
//   node scripts/slot-missed.mjs --self
import { writeFileSync } from 'node:fs'
import { loadSlots, missedSlots, runsSince, slotLabel, KNOWN_WORKFLOWS, WINDOW_MS, dedupeMissed, timerTitle } from './lib/slot-timer.mjs'

// -> { state, lines[] }
export async function verdict({ slots, getJson, repo, nowMs }) {
  if (!slots.ok) return { state: 'unknown', lines: [] }
  if (!slots.active) return { state: 'off', lines: [] }
  const runsByWorkflow = {}
  for (const wf of new Set(slots.slots.map(s => s.workflow))) {
    try { runsByWorkflow[wf] = await runsSince(getJson, repo, wf, nowMs - WINDOW_MS - 3_600_000) } catch { return { state: 'unknown', lines: [] } }
  }
  const missed = missedSlots({ slots: slots.slots, runsByWorkflow, nowMs })
  return missed.length ? { state: 'missed', lines: missed.map(o => `- ${slotLabel(o)}`) } : { state: 'ok', lines: [] }
}

function selftest() {
  let bad = 0
  const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) bad++; console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ` got ${JSON.stringify(got)} want ${JSON.stringify(want)}`}`) }
  const mk = (active) => ({ ok: true, active, slots: [
    { workflow: 'daily-health', utc: '05:07', timer: 'ada-slot-daily-health', minutes: 307 },
    { workflow: 'gisekibris-feed', utc: '04:15', timer: 'ada-slot-gisekibris-feed', minutes: 255 }] })
  const now = Date.parse('2026-12-03T06:00:00Z')
  const run = (wf, at) => ({ id: 1, head_branch: 'main', event: 'workflow_dispatch', display_title: timerTitle(wf), created_at: at, status: 'completed', conclusion: 'success' })
  const feed = (byWf) => async (path) => {
    const wf = /workflows\/([a-z-]+)\.yml/.exec(path)[1]
    return { workflow_runs: byWf[wf] ?? [] }
  }
  const all = { 'daily-health': [run('daily-health', '2026-12-03T05:07:02Z'), run('daily-health', '2026-12-02T05:07:01Z')],
    'gisekibris-feed': [run('gisekibris-feed', '2026-12-03T04:15:03Z'), run('gisekibris-feed', '2026-12-02T04:15:00Z')] }
  const go = (slots, byWf) => verdict({ slots, getJson: feed(byWf), repo: 'o/r', nowMs: now })
  return (async () => {
    t('inactive -> off, nothing read', (await go(mk(false), all)).state, 'off')
    t('all served -> ok', (await go(mk(true), all)).state, 'ok')
    const miss = await go(mk(true), { ...all, 'daily-health': [run('daily-health', '2026-12-02T05:07:01Z')] })
    t('one missed -> missed + its label', miss, { state: 'missed', lines: ['- daily-health 05:07 UTC 2026-12-03'] })
    t('a cron run is NOT a timer run -> missed', (await go(mk(true), { ...all, 'daily-health': [{ ...run('daily-health', '2026-12-03T05:30:00Z'), event: 'schedule', display_title: 'daily-health' }, run('daily-health', '2026-12-02T05:07:01Z')] })).state, 'missed')
    t('a hand dispatch (plain title) is NOT a timer run -> missed', (await go(mk(true), { ...all, 'daily-health': [{ ...run('daily-health', '2026-12-03T05:07:05Z'), display_title: 'daily-health' }, run('daily-health', '2026-12-02T05:07:01Z')] })).state, 'missed')
    t('a timer run 20 min late is still missed', (await go(mk(true), { ...all, 'daily-health': [run('daily-health', '2026-12-03T05:27:00Z'), run('daily-health', '2026-12-02T05:07:01Z')] })).state, 'missed')
    t('slot younger than 15 min is not missed yet', (await verdict({ slots: mk(true), getJson: feed({ ...all, 'daily-health': [run('daily-health', '2026-12-02T05:07:01Z')] }), repo: 'o/r', nowMs: Date.parse('2026-12-03T05:20:00Z') })).state, 'ok')
    t('API error -> unknown, not missed', (await verdict({ slots: mk(true), getJson: async () => { throw new Error('x') }, repo: 'o/r', nowMs: now })).state, 'unknown')
    t('bad slots.json -> unknown', (await go({ ok: false, error: 'x' }, all)).state, 'unknown')
    // dedupe
    const o1 = { workflow: 'daily-health', utc: '05:07', startMs: Date.parse('2026-12-03T05:07:00Z') }
    const d1 = dedupeMissed([o1], {}, now)
    t('first sight is fresh', d1.fresh.length, 1)
    t('second sight is not', dedupeMissed([o1], d1.notified, now + 3_600_000).fresh.length, 0)
    t('old keys are pruned', Object.keys(dedupeMissed([], d1.notified, now + 3 * 86_400_000).notified).length, 0)
    t('the other workflow at the same time is fresh', dedupeMissed([{ ...o1, workflow: 'gisekibris-feed' }], d1.notified, now).fresh.length, 1)
    t('known workflows are the four', KNOWN_WORKFLOWS.length, 4)
    console.log(bad ? `✗ ${bad} problem(s)` : '✓ slot-missed selftest')
    process.exit(bad ? 1 : 0)
  })()
}

if (process.argv[1]?.endsWith('slot-missed.mjs')) {
  if (process.argv.includes('--self')) await selftest()
  const i = process.argv.indexOf('--out'); const out = i > 0 ? process.argv[i + 1] : null
  if (!out) { console.error('usage: slot-missed.mjs --out <file> | --self'); process.exit(2) }
  const token = process.env.GITHUB_TOKEN, repo = process.env.GITHUB_REPOSITORY
  const getJson = async (path) => {
    const r = await fetch(`https://api.github.com/${path}`, { headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' }, signal: AbortSignal.timeout(20000) })
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    return r.json()
  }
  const v = !token || !repo ? { state: 'unknown', lines: [] } : await verdict({ slots: loadSlots(), getJson, repo, nowMs: Date.now() })
  writeFileSync(out, [v.state, ...v.lines].join('\n') + '\n')
  console.log(`Hermes timer check: ${v.state}${v.lines.length ? ` (${v.lines.length} slot(s) listed in the issue)` : ''}`)
}
