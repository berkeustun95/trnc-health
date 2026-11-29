#!/usr/bin/env node
// ─── Duty push send-once watch (Round 5, 2026-11-16; daily-health step until the 503 work closes) ─────────
//
//   node scripts/check-duty-push-send-once.mjs          # exit 1 if a duty run since WATCH_FROM went wrong
//   node scripts/check-duty-push-send-once.mjs --self   # verdict self-test, offline
//
// #479 made every Expo batch go out once (a re-send after 503/429 double-pushed real users). Red when any duty run
// since WATCH_FROM re-sent a batch (push_retries > 0: old code ran), had a failed batch (outcome partial /
// push_failed) or was cut off ('running' over 15 min). Prints PASS/FAIL only, never a count: Actions logs are public.
// WATCH_FROM is 20 Nov, after the 3-minute shift (#519): the known 503 batches of 17–19 Nov stay out (Berke, 2026-11-22).
// No end date: remove the daily-health step when the duty-push 503 work is closed.
import { prodWriteGuard, serviceRoleKey } from './lib/prod-write-guard.mjs'
import { writeVerdict, validateItem, isOldEvent, oldStamp } from './lib/health-verdict.mjs'

export const WATCH_FROM = '2026-11-20T00:00:00Z'
const STUCK_MS = 15 * 60_000

export const badRuns = (rows, nowMs) => rows.filter((r) => Date.parse(r.started_at) > Date.parse(WATCH_FROM) && ((r.push_retries ?? 0) > 0
    || r.outcome === 'partial' || r.outcome === 'push_failed'
    || (r.outcome === 'running' && nowMs - Date.parse(r.started_at) > STUCK_MS)))

export function verdict(rows, nowMs) {
  return badRuns(rows, nowMs).length ? 'FAIL' : 'PASS'
}

// One item. When every bad run is over 24 h old the event is over, but nothing clears it by itself:
// old_from = the newest bad run's date, clears_on 'by_hand' (the watch has no end date).
export function sendOnceItems(rows, nowMs) {
  const bad = badRuns(rows, nowMs)
  if (!bad.length) return []
  const newest = bad.map((r) => r.started_at).sort().at(-1)
  const old = isOldEvent(bad.map((r) => r.started_at), nowMs)
  return [{ code: 'duty_send_once', kind: 'ada', ...(old ? oldStamp(newest, null) : {}) }]
}

if (process.argv.includes('--self')) {
  const now = Date.parse('2026-11-23T18:00:00Z')
  const ok = { started_at: '2026-11-23T14:57:00Z', outcome: 'sent', push_retries: 0 }
  const cases = [
    [[], 'PASS'], [[ok], 'PASS'], [[{ ...ok, outcome: 'no_duties' }], 'PASS'],
    [[ok, { ...ok, push_retries: 1 }], 'FAIL'],
    [[{ ...ok, outcome: 'partial' }], 'FAIL'], [[{ ...ok, outcome: 'push_failed' }], 'FAIL'],
    [[{ ...ok, outcome: 'running', started_at: '2026-11-23T17:50:00Z' }], 'PASS'],
    [[{ ...ok, outcome: 'running' }], 'FAIL'],
    [[ok, { ...ok, outcome: 'partial', started_at: '2026-11-19T15:00:04Z' }], 'PASS'],
    [[{ ...ok, outcome: 'partial', started_at: '2026-11-20T14:57:01Z' }], 'FAIL'],
  ]
  for (const [rows, want] of cases) {
    const got = verdict(rows, now)
    if (got !== want) { console.error(`✗ self-test: ${JSON.stringify(rows)} → ${got}, want ${want}`); process.exit(1) }
  }
  const itemCases = [
    [[ok], '', 0], [[{ ...ok, outcome: 'partial' }], 'duty_send_once', 0],
    [[{ ...ok, outcome: 'partial', started_at: '2026-11-21T14:57:00Z' }], 'duty_send_once old 2026-11-21 by_hand', 1],
    [[{ ...ok, push_retries: 1, started_at: '2026-11-21T14:57:00Z' }, { ...ok, outcome: 'push_failed', started_at: '2026-11-22T14:57:00Z' }], 'duty_send_once old 2026-11-22 by_hand', 1],
    [[{ ...ok, outcome: 'partial', started_at: '2026-11-21T14:57:00Z' }, { ...ok, outcome: 'partial' }], 'duty_send_once', 0],
  ]
  for (const [rows, want] of itemCases) {
    const items = sendOnceItems(rows, now)
    const got = items.map((i) => i.code + (i.old_from ? ` old ${i.old_from} ${i.clears_on}` : '')).join()
    if (got !== want || items.flatMap(validateItem).length) { console.error(`✗ self-test items: ${JSON.stringify(rows)} → ${got}, want ${want}`); process.exit(1) }
  }
  console.log(`✓ self-test: ${cases.length} cases, ${itemCases.length} item cases`)
  process.exit(0)
}

prodWriteGuard({ wouldWrite: false, workflow: 'daily-health' })
console.log('\n── duty push send-once watch ──')
const { createClient } = await import('@supabase/supabase-js')
const url = process.env.EXPO_PUBLIC_SUPABASE_URL
if (!url) { console.error('EXPO_PUBLIC_SUPABASE_URL missing'); process.exit(2) }
const sb = createClient(url, serviceRoleKey(), { auth: { persistSession: false, autoRefreshToken: false } })
const { data, error } = await sb.from('duty_push_runs').select('started_at, outcome, push_retries')
  .gt('started_at', WATCH_FROM).limit(1000)
if (error) { console.error('read failed:', error.message); process.exit(2) }
const nowMs = Date.now()
const v = verdict(data ?? [], nowMs)
writeVerdict('duty_send_once', sendOnceItems(data ?? [], nowMs))
console.log(`  ${v}\n`)
if (v === 'FAIL') {
  console.error(`::error::Duty push since ${WATCH_FROM.slice(0, 10)}: a re-sent batch, a failed batch or a cut-off run. Open supabase/probe_duty_push_retries.sql (sealed) for details.`)
  process.exit(1)
}
