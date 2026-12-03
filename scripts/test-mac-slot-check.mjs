#!/usr/bin/env node
// Offline test of the Mac job's Hermes-timer check (ops/mac/feed-freshness/run.mjs) through its ADA_FF_* test hooks:
// no network, no Telegram (ADA_FF_DRY prints), a temp copy laid out like the installed job. Light.
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dir = mkdtempSync(join(tmpdir(), 'ada-ff-test-'))
mkdirSync(join(dir, 'lib'))
copyFileSync(join(ROOT, 'ops/mac/feed-freshness/run.mjs'), join(dir, 'run.mjs'))
copyFileSync(join(ROOT, 'scripts/lib/slot-timer.mjs'), join(dir, 'lib/slot-timer.mjs'))
const slotsText = readFileSync(join(ROOT, 'ops/hermes/slot-timer/slots.json'), 'utf8')
const result = { max_age_h: 48, feeds: [{ name: 'gise', lastAt: '2026-12-03T04:00:00.000Z', ageH: 2, stale: false, status: 'completed' }] }
writeFileSync(join(dir, 'result.json'), JSON.stringify(result))
const run = (id, wf, at) => ({ id, head_branch: 'main', event: 'workflow_dispatch', display_title: `${wf} (timer slot)`, created_at: at, status: 'completed', conclusion: 'success' })
const served = { 'daily-health': [run(1, 'daily-health', '2026-12-03T05:07:02Z')], 'gisekibris-feed': [run(2, 'gisekibris-feed', '2026-12-03T04:15:01Z')],
  'araclar-photo-cleanup': [run(3, 'araclar-photo-cleanup', '2026-12-03T03:10:01Z')], 'novest-images': [run(4, 'novest-images', '2026-12-03T05:20:01Z')] }
const NOW = '2026-12-03T05:50:00Z'   // the 15:20 slot of the day before is 14 h old; 05:20 novest is 30 min old

let bad = 0
const t = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ` ${extra}`}`) }
function go(label, { active, runs, now = NOW, keepState = false, first = 'result.json', second = null }) {
  writeFileSync(join(dir, 'slots.json'), slotsText.replace(/"active": (true|false)/, `"active": ${active}`))
  writeFileSync(join(dir, 'runs.json'), JSON.stringify(runs))
  if (!keepState) rmSync(join(dir, 'state.json'), { force: true })
  const out = execFileSync(process.execPath, [join(dir, 'run.mjs')], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir,
    ADA_FF_DRY: '1', ADA_FF_STATE: join(dir, 'state.json'), ADA_FF_NOTE: join(dir, 'note.md'), ADA_FF_RESULT: join(dir, first), ADA_FF_RECHECK_WAIT_S: '0', ...(second ? { ADA_FF_RESULT2: join(dir, second) } : {}),
    ADA_FF_SLOT_RUNS: join(dir, 'runs.json'), ADA_FF_NOW: now } })
  return { label, out, telegrams: out.split('\n').filter(l => l.startsWith('[dry telegram]')) }
}
// yesterday's slots: also served, so only the case under test is missing
const yesterday = { 'daily-health': [run(11, 'daily-health', '2026-12-02T05:07:01Z')], 'gisekibris-feed': [run(12, 'gisekibris-feed', '2026-12-02T04:15:00Z')],
  'araclar-photo-cleanup': [run(13, 'araclar-photo-cleanup', '2026-12-02T03:10:00Z')], 'novest-images': [run(16, 'novest-images', '2026-12-02T05:20:00Z'), run(14, 'novest-images', '2026-12-02T15:20:00Z'), run(15, 'novest-images', '2026-12-03T05:20:01Z')] }
const merge = (a, b) => Object.fromEntries(Object.keys(a).map(k => [k, [...a[k], ...(b[k] ?? [])]]))
const all = merge(served, yesterday)

let r = go('inactive', { active: false, runs: {} })
t('active:false -> no message even with no runs', r.telegrams.length === 0 && r.out.includes('slots=off'), r.out)
r = go('all served', { active: true, runs: all })
t('active, everything served -> no message', r.telegrams.length === 0 && r.out.includes('slots=0missed'), r.out)
const miss = { ...all, 'daily-health': all['daily-health'].filter(x => x.id !== 1) }
r = go('one missed', { active: true, runs: miss })
t('one missed -> exactly one message naming it', r.telegrams.length === 1 && r.telegrams[0].includes('daily-health 05:07 UTC 2026-12-03'), r.out)
r = go('again', { active: true, runs: miss, keepState: true, now: '2026-12-03T08:30:00Z' })
t('same occurrence next run -> no second message (deduped)', r.telegrams.length === 0, r.out)
const miss2 = { ...miss, 'gisekibris-feed': all['gisekibris-feed'].filter(x => x.id !== 2) }
r = go('second', { active: true, runs: miss2, keepState: true, now: '2026-12-03T08:30:00Z' })
t('a second missed occurrence -> one new message only', r.telegrams.length === 1 && r.telegrams[0].includes('gisekibris-feed'), r.out)
r = go('young', { active: true, runs: miss, now: '2026-12-03T05:20:00Z' })
t('a slot only 13 min old is not missed yet', r.telegrams.length === 0, r.out)
const cron = { ...all, 'daily-health': [{ ...run(1, 'daily-health', '2026-12-03T05:30:00Z'), event: 'schedule', display_title: 'daily-health' }, ...yesterday['daily-health']] }
r = go('cron only', { active: true, runs: cron })
t('a late cron run does not count as the timer', r.telegrams.length === 1, r.out)
const hand = { ...all, 'daily-health': [{ ...run(1, 'daily-health', '2026-12-03T05:07:05Z'), display_title: 'daily-health' }, ...yesterday['daily-health']] }
r = go('hand', { active: true, runs: hand })
t('a hand dispatch (plain title) does not count as the timer', r.telegrams.length === 1, r.out)
// One-off rule: a failure is checked once more; only the second result drives the alert.
const staleFeed = { ...result.feeds[0], name: 'Gişe Kıbrıs events', lastAt: '2026-11-30T04:00:00.000Z', ageH: 72, stale: true, status: 'success' }
writeFileSync(join(dir, 'stale.json'), JSON.stringify({ max_age_h: 48, feeds: [staleFeed] }))
r = go('stale then fresh', { active: false, runs: {}, first: 'stale.json', second: 'result.json' })
t('first result stale + second fresh -> no message', r.telegrams.length === 0 && r.out.includes('stale=0'), r.out)
r = go('stale twice', { active: false, runs: {}, first: 'stale.json', second: 'stale.json' })
t('both stale -> the stale message', r.telegrams.length === 1 && r.telegrams[0].includes('feed stale') && r.telegrams[0].includes('Gişe Kıbrıs events'), r.out)
r = go('fresh then stale', { active: false, runs: {}, first: 'result.json', second: 'stale.json' })
t('a fresh first result is not rechecked (second file unused) -> no message', r.telegrams.length === 0, r.out)
rmSync(dir, { recursive: true, force: true })
console.log(bad ? `✗ ${bad} problem(s)` : '✓ mac slot check: all cases')
process.exit(bad ? 1 : 0)
