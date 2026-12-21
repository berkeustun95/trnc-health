#!/usr/bin/env node
// ─── feeds:freshness — has every feed synced in the last 48 h? ───────────────
//
//   node scripts/check-feed-freshness.mjs                exit 1 when any feed is stale or unreadable
//                                                        (unreadable = the CHECK failed, reported apart from stale)
//   node scripts/check-feed-freshness.mjs --json <file>  also write the result as JSON (Mac alert job)
//   node scripts/check-feed-freshness.mjs --self         offline boundary test
//
// Berke, 2026-11-14: "alert me when any feed hasn't synced for 48h". The Gişe Kıbrıs sync was red
// for six days and nothing said "events are getting stale". Measured from each workflow's last
// SUCCESSFUL run, never from row timestamps: an unchanged feed writes nothing, so updated_at
// would read stale on a healthy day. daily-health itself is on the list by its last COMPLETED
// run (red or green): it carries the Novest sync and duty-push checks, so if it stops running,
// this is what notices (from the Hermes watcher; daily-health cannot report its own absence).
//
// Runs in daily-health (GITHUB_TOKEN, actions: read) and in the Hermes watcher (ops/hermes/auto-repair, its
// root-held GitHub token). Read-only. Prints workflow names and ages only (public log).

import { writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { writeVerdict, validateItem, isOutsideError, today } from './lib/health-verdict.mjs'
import { isTimerSlotRun, runsPath } from './lib/slot-timer.mjs'

export const MAX_AGE_H = 48
// Which runs count, decided HERE from the unfiltered runs list (pickLast). Never by GitHub's own
// `status=` / `event=` / `branch=` query filters: on 2026-12-02 `status=completed` left out a finished
// manual daily-health run (46863371016) hours after it ended, and with the 12 Nov-1 Dec runs deleted the
// check read "504 h ago" and sent a false Telegram alert.
//   gisekibris-feed: a manual dispatch may be DRY (input `dry`), so only scheduled runs count, and only green ones
//     (plus the Hermes timer's own run of the slot, title "<workflow> (timer slot)": it syncs for real).
//     Events 2C: only the MORNING run (04:15 UTC cron, or the timer's run of that slot) counts. The 16:15 run is
//     absence-only (no import), so its green must never read as "the feed synced". Told apart as the workflow
//     itself does (gisekibris-feed.yml "Which run is this?"): created_at at UTC 12 or later = evening.
//     Limit: a morning cron GitHub delivers after 12:00 UTC reads as evening here (the timer exists to prevent that).
//   duyurular-fetch: the chain re-dispatches itself (workflow_dispatch), so any event; green only.
//     duyurular:health question 1 (a successful fetch < 2 h, from the DB) is the real guard.
//   novest-images: a manual dispatch is DRY by default, so only scheduled green runs count.
//   daily-health: "stale" = it has not RUN. Any finished run counts, red or green (a red run is already
//     reported by daily-health itself); a cancelled or skipped run did not run its checks.
export const FEEDS = [
  { name: 'Gişe Kıbrıs events', workflow: 'gisekibris-feed.yml', status: 'success',   events: ['schedule'], morningOnly: true },
  { name: 'Duyurular',          workflow: 'duyurular-fetch.yml', status: 'success',   events: null },
  { name: 'Novest photos',      workflow: 'novest-images.yml',   status: 'success',   events: ['schedule'] },
  { name: 'daily-health ran',   workflow: 'daily-health.yml',    status: 'completed', events: null },
]
const NOT_RUN = ['cancelled', 'skipped']
// A feed that counts `schedule` runs also counts the Hermes timer's run of the same slot (event workflow_dispatch,
// title exactly "<workflow> (timer slot)", main): see scripts/lib/slot-timer.mjs.
export const isMorningRun = run => new Date(run.created_at).getUTCHours() < 12
export function qualifies(run, { workflow, status, events, morningOnly }) {
  if (run?.head_branch !== 'main' || run.status !== 'completed') return false
  if (events && !events.includes(run.event) && !(events.includes('schedule') && isTimerSlotRun(run, workflow.replace(/\.yml$/, '')))) return false
  if (morningOnly && !isMorningRun(run)) return false
  return status === 'success' ? run.conclusion === 'success' : !NOT_RUN.includes(run.conclusion)
}
// Newest qualifying run by created_at (the list is newest-first, but never trust order).
export function pickLast(runs, feed) {
  return (runs ?? []).filter(r => qualifies(r, feed)).sort((a, b) => b.created_at.localeCompare(a.created_at))[0] ?? null
}
export { runsPath }
export const MAX_PAGES = 5
const H = 36e5

// One readable line from a failure. A crashing child (the gh wrapper's token mint) prints Node's banner
// `node:internal/modules/run_main:107` first, which was all the 2026-11-27 01:43 alerts showed.
const NOISE = [/^node:internal\//, /^at /, /^\^+$/, /triggerUncaughtException/, /^Node\.js v/, /^throw /, /^[{}\]]+$/, /^\w+: ['"\d[-]/]
export function describeError(e) {
  if (e?.cause) return `${e.message}: ${e.cause.code || e.cause.message}`
  const lines = (e?.stderr?.toString() || e?.message || String(e)).split('\n').map(l => l.trim())
    .filter(l => l && !NOISE.some(re => re.test(l)))
    .map(l => l.replace(/^\[cause\]:\s*/, '').replace(/\s*\{$/, '').replace(/^\[(.*)\]$/, '$1'))
  return [...new Set(lines)].join(' · ').slice(0, 300) || 'unknown error'
}
// Retry what a sleeping/waking Mac or a GitHub blip produces; an HTTP 4xx answer is final.
export const transient = msg => !/HTTP 4\d\d/.test(msg)

// lastAt: ISO time of the last qualifying run, null = none on record, undefined = unreadable.
// Unreadable is neither fresh nor stale: the check itself failed, and the Hermes watcher alerts on it once, not per feed.
export function assess(results, now = Date.now()) {
  return results.map(r => {
    if (r.error) return { ...r, stale: false, unreadable: true, why: `unreadable: ${r.error}` }
    if (!r.lastAt) return { ...r, stale: true, why: 'no qualifying run on record' }
    const ageH = (now - Date.parse(r.lastAt)) / H
    return { ...r, ageH: Math.round(ageH * 10) / 10, stale: ageH > MAX_AGE_H, why: ageH > MAX_AGE_H ? `last ${r.status} run ${Math.round(ageH)} h ago` : null }
  })
}

// The same red states as assess(), as named items for the daily-health issue (additive; the Hermes watcher
// never sets HEALTH_VERDICT_DIR, so it writes none). One feed_unreadable item for all unreadable feeds:
// outside only when EVERY unreadable feed failed the world's way (HTTP 5xx / network), else ours.
export const STALE_CODE = {
  'gisekibris-feed.yml': 'feed_stale_gise', 'duyurular-fetch.yml': 'feed_stale_duyurular',
  'novest-images.yml': 'feed_stale_novest', 'daily-health.yml': 'feed_stale_daily_health',
}
export function feedItems(assessed, now = Date.now()) {
  const items = assessed.filter(r => r.stale).map(r => ({ code: STALE_CODE[r.workflow] ?? 'unlisted_check', kind: 'ada' }))
  const unreadable = assessed.filter(r => r.unreadable)
  if (unreadable.length) items.push(unreadable.every(r => isOutsideError(r.error)) ? { code: 'feed_unreadable', kind: 'outside', since: today(now) } : { code: 'feed_unreadable', kind: 'ada' })
  return items
}

if (process.argv.includes('--self')) {
  const now = Date.parse('2026-11-14T12:00:00Z')
  let bad = 0
  const t = (label, got, want) => { if (got !== want) bad++; console.log(`  ${got === want ? '✓' : '✗'} ${label} -> ${got} (want ${want})`) }
  const one = lastAt => assess([{ name: 'x', status: 'success', lastAt }], now)[0]
  console.log('\n── feed freshness self-test ──')
  t('synced 47h59m ago → fresh    ', one('2026-11-12T12:01:00Z').stale, false)
  t('synced 48h01m ago → stale    ', one('2026-11-12T11:59:00Z').stale, true)
  t('Gişe 2026-11-07 (7 days) → stale', one('2026-11-07T12:30:00Z').stale, true)
  t('never ran → stale            ', one(null).stale, true)
  const u = assess([{ name: 'x', status: 'success', error: 'HTTP 403' }], now)[0]
  t('unreadable → not fresh, not stale', `${u.unreadable}/${u.stale}`, 'true/false')
  t('unreadable keeps the error text', u.why, 'unreadable: HTTP 403')
  const crash = { stderr: 'node:internal/modules/run_main:107\n    triggerUncaughtException(\n    ^\n\n[TypeError: fetch failed] {\n  [cause]: Error: getaddrinfo ENOTFOUND api.github.com\n      at GetAddrInfoReqWrap.onlookupall (node:dns:122:26) {\n    errno: -3008,\n    code: \'ENOTFOUND\',\n  }\n}\n\nNode.js v24.15.0\ngh wrapper: could not mint the ada-claude-code App token\n' }
  t('node crash → the real error, not the banner', describeError(crash),
    'TypeError: fetch failed · Error: getaddrinfo ENOTFOUND api.github.com · gh wrapper: could not mint the ada-claude-code App token')
  t('Bad CPU type → the whole line', describeError({ stderr: '/Users/x/.local/bin/gh: line 6: /usr/local/bin/gh: Bad CPU type in executable\n' }),
    '/Users/x/.local/bin/gh: line 6: /usr/local/bin/gh: Bad CPU type in executable')
  t('fetch error → message + cause code', describeError(Object.assign(new Error('fetch failed'), { cause: { code: 'ENOTFOUND' } })), 'fetch failed: ENOTFOUND')
  t('HTTP 403 is not retried', transient('HTTP 403'), false)
  t('network error is retried', transient('fetch failed: ENOTFOUND'), true)
  const feed = w => FEEDS.find(f => f.workflow === w)
  const run = (id, extra) => ({ id, head_branch: 'main', status: 'completed', conclusion: 'success', event: 'schedule', created_at: '2026-11-14T05:00:00Z', ...extra })
  // The 2026-12-02 shape: newest is a finished manual red run, the next one is weeks old.
  const dec2 = [run(46863371016, { event: 'workflow_dispatch', conclusion: 'failure', created_at: '2026-11-14T10:39:26Z' }), run(43019268965, { conclusion: 'failure', created_at: '2026-10-24T12:18:59Z' })]
  t('daily-health: a finished manual red run counts', pickLast(dec2, feed('daily-health.yml'))?.id, 46863371016)
  t('daily-health: a cancelled run does not count', pickLast([run(1, { conclusion: 'cancelled', created_at: '2026-11-14T11:00:00Z' }), run(2)], feed('daily-health.yml'))?.id, 2)
  t('daily-health: a run still going does not count', pickLast([run(1, { status: 'in_progress', conclusion: null, created_at: '2026-11-14T11:00:00Z' }), run(2)], feed('daily-health.yml'))?.id, 2)
  t('Gişe Kıbrıs: a dry manual dispatch does not count', pickLast([run(1, { event: 'workflow_dispatch', created_at: '2026-11-14T11:00:00Z' }), run(2)], feed('gisekibris-feed.yml'))?.id, 2)
  t('Gişe Kıbrıs: a red scheduled run does not count', pickLast([run(1, { conclusion: 'failure', created_at: '2026-11-14T11:00:00Z' }), run(2)], feed('gisekibris-feed.yml'))?.id, 2)
  t('Novest: a dry manual dispatch does not count', pickLast([run(1, { event: 'workflow_dispatch', created_at: '2026-11-14T11:00:00Z' })], feed('novest-images.yml')), null)
  t('Duyurular: the chain\'s own dispatches count', pickLast([run(1, { event: 'workflow_dispatch' })], feed('duyurular-fetch.yml'))?.id, 1)
  // Hermes timer backstop: a timer-slot run (workflow_dispatch titled "<workflow> (timer slot)") stands for the cron run.
  const timer = (wfName, extra) => run(1, { event: 'workflow_dispatch', display_title: `${wfName} (timer slot)`, created_at: '2026-11-14T11:00:00Z', ...extra })
  t('Gişe: a green timer-slot run counts', pickLast([timer('gisekibris-feed'), run(2)], feed('gisekibris-feed.yml'))?.id, 1)
  t('Novest: a green timer-slot run counts', pickLast([timer('novest-images')], feed('novest-images.yml'))?.id, 1)
  t('Gişe: a red timer-slot run does not count', pickLast([timer('gisekibris-feed', { conclusion: 'failure' }), run(2)], feed('gisekibris-feed.yml'))?.id, 2)
  t('Gişe: a hand dispatch with another title does not count', pickLast([timer('gisekibris-feed', { display_title: 'gisekibris-feed' }), run(2)], feed('gisekibris-feed.yml'))?.id, 2)
  t('Gişe: a timer-titled run on a feature branch does not count', pickLast([timer('gisekibris-feed', { head_branch: 'feat/x' })], feed('gisekibris-feed.yml')), null)
  t('Gişe: the title only containing the words mid-string does not count', pickLast([timer('gisekibris-feed', { display_title: 'x gisekibris-feed (timer slot) y' })], feed('gisekibris-feed.yml')), null)
  t('Gişe: another workflow\'s timer title does not count', pickLast([timer('novest-images')], feed('gisekibris-feed.yml')), null)
  t('Gişe: a timer-titled SCHEDULE-less push event does not count', pickLast([timer('gisekibris-feed', { event: 'push' })], feed('gisekibris-feed.yml')), null)
  // Events 2C: the 16:15 run is absence-only; its green is not the feed syncing.
  const eve = (id, extra) => run(id, { created_at: '2026-11-14T16:20:00Z', ...extra })
  t('Gişe: an evening-only green history reads NO run', pickLast([eve(1), eve(2, { created_at: '2026-11-13T16:20:00Z' })], feed('gisekibris-feed.yml')), null)
  t('Gişe: evening-only history reads stale', assess([{ name: 'x', status: 'success', lastAt: pickLast([eve(1), eve(2, { created_at: '2026-11-13T16:20:00Z' })], feed('gisekibris-feed.yml'))?.updated_at ?? null }], now)[0].stale, true)
  t('Gişe: morning red + evening green → the older morning green counts', pickLast([eve(1), run(2, { conclusion: 'failure', created_at: '2026-11-14T04:20:00Z' }), run(3, { created_at: '2026-11-11T04:20:00Z' })], feed('gisekibris-feed.yml'))?.id, 3)
  t('Gişe: a morning timer-slot run counts', pickLast([timer('gisekibris-feed', { created_at: '2026-11-14T04:16:00Z' })], feed('gisekibris-feed.yml'))?.id, 1)
  t('Gişe: an evening timer-slot run does not count', pickLast([timer('gisekibris-feed', { created_at: '2026-11-14T16:16:00Z' })], feed('gisekibris-feed.yml')), null)
  t('Novest: not morning-only (an evening-hour green counts)', pickLast([eve(1)], feed('novest-images.yml'))?.id, 1)
  t('Duyurular: unchanged (any event already counts)', pickLast([timer('duyurular-fetch')], feed('duyurular-fetch.yml'))?.id, 1)
  t('every feed is read from main only', FEEDS.every(f => pickLast([run(1, { head_branch: 'feat/x' })], f) === null), true)
  t('newest by created_at, not list order', pickLast([run(1), run(2, { created_at: '2026-11-14T06:00:00Z' })], feed('duyurular-fetch.yml'))?.id, 2)
  t('the runs URL carries no GitHub-side filter', /[?&](status|event|branch)=/.test(runsPath('o/r', 'x.yml', 1)), false)
  const wf = (workflow, extra) => ({ name: workflow, workflow, status: 'success', ...extra })
  const feedCase = (label, rows, want) => { const items = feedItems(assess(rows, now), now); t(`items: ${label} → ${items.map(i => `${i.code}/${i.kind}`).join(',') || 'none'}`, `${items.map(i => i.code + '/' + i.kind).join(',')}|${items.flatMap(validateItem).length}`, `${want}|0`) }
  feedCase('all fresh', FEEDS.map(f => wf(f.workflow, { lastAt: '2026-11-14T10:00:00Z' })), '')
  feedCase('Gişe stale', [wf('gisekibris-feed.yml', { lastAt: '2026-11-07T12:30:00Z' })], 'feed_stale_gise/ada')
  feedCase('duyurular never ran', [wf('duyurular-fetch.yml', { lastAt: null })], 'feed_stale_duyurular/ada')
  feedCase('novest stale', [wf('novest-images.yml', { lastAt: '2026-11-01T00:00:00Z' })], 'feed_stale_novest/ada')
  feedCase('daily-health stale', [wf('daily-health.yml', { lastAt: '2026-11-01T00:00:00Z' })], 'feed_stale_daily_health/ada')
  feedCase('unreadable 502 → outside', [wf('novest-images.yml', { error: 'HTTP 502' })], 'feed_unreadable/outside')
  feedCase('unreadable network → outside', [wf('novest-images.yml', { error: 'fetch failed: ENOTFOUND' })], 'feed_unreadable/outside')
  feedCase('unreadable 403 → ada', [wf('novest-images.yml', { error: 'HTTP 403' })], 'feed_unreadable/ada')
  feedCase('two unreadable, one 403 → one ada item', [wf('novest-images.yml', { error: 'HTTP 502' }), wf('duyurular-fetch.yml', { error: 'HTTP 403' })], 'feed_unreadable/ada')
  feedCase('stale + unreadable', [wf('gisekibris-feed.yml', { lastAt: null }), wf('novest-images.yml', { error: 'HTTP 502' })], 'feed_stale_gise/ada,feed_unreadable/outside')
  t('every FEEDS workflow has a stale code', FEEDS.every(f => STALE_CODE[f.workflow]), true)
  console.log(bad ? `\nSELF-TEST FAILED (${bad})\n` : '\nself-test clean\n')
  process.exit(bad ? 1 : 0)
}

const repo = process.env.GITHUB_REPOSITORY || 'berkeustun95/trnc-health'
const RETRY_WAIT_S = [5, 10, 20]   // ~35 s in all, well inside the watcher's check time limit
async function lastRun(feed) {
  let r
  for (let i = 0; ; i++) {
    r = await lastRunOnce(feed)
    if (!r.error || !transient(r.error) || i >= RETRY_WAIT_S.length) return r
    await new Promise(ok => setTimeout(ok, RETRY_WAIT_S[i] * 1000))
  }
}
async function getJson(path) {
  if (process.env.GITHUB_TOKEN) {
    const res = await fetch(`https://api.github.com/${path}`, { headers: {
      Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
      signal: AbortSignal.timeout(20000) })   // one hung feed becomes "unreadable", not a frozen run
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return res.json()
  }
  return JSON.parse(execFileSync('gh', ['api', path], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000, maxBuffer: 64 * 2 ** 20 }))
}
// Pages newest-first until a qualifying run turns up or the list ends; past MAX_PAGES (500 runs, ~10 days of
// the Duyurular chain) the newest qualifying run is older than anything that could be fresh, so "none" is stale.
async function lastRunOnce(feed) {
  try {
    for (let page = 1; page <= MAX_PAGES; page++) {
      const runs = (await getJson(runsPath(repo, feed.workflow, page))).workflow_runs ?? []
      const run = pickLast(runs, feed)
      if (run) return { lastAt: run.updated_at, runId: run.id }
      if (runs.length < 100) break
    }
    return { lastAt: null, runId: null }
  } catch (e) {
    return { error: describeError(e) }
  }
}

const results = assess(await Promise.all(FEEDS.map(async f => ({ ...f, ...(await lastRun(f)) }))))
console.log(`\n── Feed freshness (limit ${MAX_AGE_H} h) ──`)
for (const r of results) {
  console.log(`  ${r.stale || r.unreadable ? '✗' : '✓'} ${r.name.padEnd(20)} ${r.lastAt ? `${r.lastAt} (${r.ageH} h ago)` : '—'}${r.why ? `  ${r.why}` : ''}`)
}
const stale = results.filter(r => r.stale)
const unreadable = results.filter(r => r.unreadable)
const verdict = [
  unreadable.length && `CHECK FAILED — could not read ${unreadable.map(r => r.name).join(', ')}`,
  stale.length && `STALE — ${stale.map(r => r.name).join(', ')}`,
].filter(Boolean).join('; ') || 'ok'
console.log(`  verdict: ${verdict}\n`)
const jsonAt = process.argv.indexOf('--json')
if (jsonAt !== -1) writeFileSync(process.argv[jsonAt + 1], JSON.stringify({ checked_at: new Date().toISOString(), max_age_h: MAX_AGE_H, feeds: results }, null, 2) + '\n')
writeVerdict('feeds_freshness', feedItems(results))
process.exit(stale.length || unreadable.length ? 1 : 0)
