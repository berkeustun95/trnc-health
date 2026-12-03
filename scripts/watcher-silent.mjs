#!/usr/bin/env node
// ─── Is the Hermes watcher silent? (daily-health warning input) ──────────────────────────────────────────────
// The watcher (ops/hermes/auto-repair) dispatches .github/workflows/hermes-watch-heartbeat.yml after a good hourly pass, at most
// once per 6 h. This reads that workflow's UNFILTERED run list (read-only token) and decides HERE whether a successful run on main
// exists in the last 13 h (two missed beats of margin). Writes a verdict file, never exits non-zero for a silent watcher:
//   line 1: off (watch.json active:false) | unknown (list unreadable, warning only) | ok | silent
//   then, for silent: "- last successful heartbeat: <UTC time | none in the last 20 runs>"
// Fixed vocabulary, no bodies, no ids, no host.
//   node scripts/watcher-silent.mjs --out <file>      (env GITHUB_TOKEN, GITHUB_REPOSITORY)
//   node scripts/watcher-silent.mjs --self
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

export const WORKFLOW_FILE = 'hermes-watch-heartbeat.yml'
export const MAX_AGE_MS = 13 * 3_600_000
const HERE = dirname(fileURLToPath(import.meta.url))
export const FLAG_FILE = resolve(HERE, '../ops/hermes/auto-repair/watch.json')

// -> { ok: true, active } | { ok: false }
export function parseFlag(text) {
  try { const j = JSON.parse(text); return j && typeof j === 'object' && !Array.isArray(j) && typeof j.active === 'boolean' ? { ok: true, active: j.active } : { ok: false } } catch { return { ok: false } }
}
export function loadFlag(file = FLAG_FILE) { try { return parseFlag(readFileSync(file, 'utf8')) } catch { return { ok: false } } }

// A heartbeat that counts: completed + success, on main, a manual dispatch (the only way the watcher starts it), created inside the window.
export const counts = (r, nowMs) => r?.head_branch === 'main' && r.event === 'workflow_dispatch' && r.status === 'completed' && r.conclusion === 'success' &&
  Number.isFinite(Date.parse(r.created_at)) && nowMs - Date.parse(r.created_at) <= MAX_AGE_MS && Date.parse(r.created_at) <= nowMs + 5 * 60_000

// getJson(path) -> parsed JSON (throws). One page, no GitHub-side filters (the 2026-12-02 note in check-feed-freshness.mjs).
export async function verdict({ flag, getJson, repo, nowMs }) {
  if (!flag.ok) return { state: 'unknown', lines: [] }
  if (!flag.active) return { state: 'off', lines: [] }
  let runs
  try { runs = (await getJson(`repos/${repo}/actions/workflows/${WORKFLOW_FILE}/runs?per_page=20&page=1`)).workflow_runs } catch { return { state: 'unknown', lines: [] } }
  if (!Array.isArray(runs)) return { state: 'unknown', lines: [] }
  if (runs.some(r => counts(r, nowMs))) return { state: 'ok', lines: [] }
  const good = runs.filter(r => r?.head_branch === 'main' && r.event === 'workflow_dispatch' && r.status === 'completed' && r.conclusion === 'success' && Number.isFinite(Date.parse(r.created_at)))
    .sort((a, b) => b.created_at.localeCompare(a.created_at))[0]
  return { state: 'silent', lines: [`- last successful heartbeat: ${good ? new Date(good.created_at).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : 'none in the last 20 runs'}`] }
}

async function selftest() {
  let bad = 0
  const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) bad++; console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ` got ${JSON.stringify(got)} want ${JSON.stringify(want)}`}`) }
  const now = Date.parse('2026-12-03T20:00:00Z')
  const run = (at, extra) => ({ id: 1, head_branch: 'main', event: 'workflow_dispatch', status: 'completed', conclusion: 'success', created_at: at, ...extra })
  const on = { ok: true, active: true }
  const go = (flag, runs) => verdict({ flag, getJson: async () => ({ workflow_runs: runs }), repo: 'o/r', nowMs: now })
  t('inactive flag -> off, nothing read', (await verdict({ flag: { ok: true, active: false }, getJson: async () => { throw new Error('must not be called') }, repo: 'o/r', nowMs: now })).state, 'off')
  t('a heartbeat 2 h old -> ok', (await go(on, [run('2026-12-03T18:00:00Z')])).state, 'ok')
  t('a heartbeat 12 h 59 min old -> ok', (await go(on, [run('2026-12-03T07:01:00Z')])).state, 'ok')
  t('a heartbeat 13 h 01 min old -> silent', (await go(on, [run('2026-12-03T06:59:00Z')])).state, 'silent')
  t('no runs at all -> silent', await go(on, []), { state: 'silent', lines: ['- last successful heartbeat: none in the last 20 runs'] })
  t('silent names the last good one', (await go(on, [run('2026-12-02T01:00:00Z')])).lines, ['- last successful heartbeat: 2026-12-02 01:00 UTC'])
  t('a red run does not count', (await go(on, [run('2026-12-03T18:00:00Z', { conclusion: 'failure' })])).state, 'silent')
  t('a cancelled run does not count', (await go(on, [run('2026-12-03T18:00:00Z', { conclusion: 'cancelled' })])).state, 'silent')
  t('a run still going does not count', (await go(on, [run('2026-12-03T18:00:00Z', { status: 'in_progress', conclusion: null })])).state, 'silent')
  t('a run on another branch does not count', (await go(on, [run('2026-12-03T18:00:00Z', { head_branch: 'feat/x' })])).state, 'silent')
  t('a scheduled/push event does not count', (await go(on, [run('2026-12-03T18:00:00Z', { event: 'schedule' }), run('2026-12-03T18:00:00Z', { event: 'push' })])).state, 'silent')
  t('a run dated in the future does not count', (await go(on, [run('2026-12-04T18:00:00Z')])).state, 'silent')
  t('an old one after a fresh one in list order -> ok (decided in code, not by order)', (await go(on, [run('2026-12-01T00:00:00Z'), run('2026-12-03T19:00:00Z')])).state, 'ok')
  t('API error -> unknown, not silent', (await verdict({ flag: on, getJson: async () => { throw new Error('x') }, repo: 'o/r', nowMs: now })).state, 'unknown')
  t('a body without a list -> unknown', (await verdict({ flag: on, getJson: async () => ({}), repo: 'o/r', nowMs: now })).state, 'unknown')
  t('unreadable flag -> unknown', (await go({ ok: false }, [])).state, 'unknown')
  t('flag parse: active must be a boolean', [parseFlag('{"active":true}').active, parseFlag('{"active":"yes"}').ok, parseFlag('nope').ok, parseFlag('[]').ok], [true, false, false, false])
  const real = loadFlag()
  t('the committed watch.json parses', real.ok, true)
  const url = []; await verdict({ flag: on, getJson: async (p) => { url.push(p); return { workflow_runs: [] } }, repo: 'o/r', nowMs: now })
  t('the runs URL carries no GitHub-side filter', /[?&](status|event|branch|created)=/.test(url[0]), false)
  console.log(bad ? `✗ ${bad} problem(s)` : '✓ watcher-silent selftest')
  process.exit(bad ? 1 : 0)
}

if (process.argv[1]?.endsWith('watcher-silent.mjs')) {
  if (process.argv.includes('--self')) await selftest()
  const i = process.argv.indexOf('--out'); const out = i > 0 ? process.argv[i + 1] : null
  if (!out) { console.error('usage: watcher-silent.mjs --out <file> | --self'); process.exit(2) }
  const token = process.env.GITHUB_TOKEN, repo = process.env.GITHUB_REPOSITORY
  const getJson = async (path) => {
    const r = await fetch(`https://api.github.com/${path}`, { headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' }, signal: AbortSignal.timeout(20000) })
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    return r.json()
  }
  const v = !token || !repo ? { state: 'unknown', lines: [] } : await verdict({ flag: loadFlag(), getJson, repo, nowMs: Date.now() })
  writeFileSync(out, [v.state, ...v.lines].join('\n') + '\n')
  console.log(`Hermes watcher heartbeat check: ${v.state}`)
}
