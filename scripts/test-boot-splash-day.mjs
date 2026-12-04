#!/usr/bin/env node
// When does the boot splash play? utils/bootSplashDay.js, asserted case by case.
//   node scripts/test-boot-splash-day.mjs
import { localDay, shouldPlaySplash, splashRecord } from '../utils/bootSplashDay.js'
import {
  pickClip, clipTimings, seasonForRuntime, ORIGINAL_TIMINGS, CHRISTMAS_TIMINGS, parseSplashPreviewLink,
} from '../utils/splashSeason.js'

let failed = 0
const check = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) failed++
  console.log(`  ${ok ? '✓' : '✗'} ${name.padEnd(58)} got ${JSON.stringify(got)}${ok ? '' : `, want ${JSON.stringify(want)}`}`)
}

const day = '2026-10-25'
const build = 'ota-01a17326'
console.log('\nboot splash: when it plays')
check('fresh install (nothing stored)', shouldPlaySplash(null, day, build), true)
check('already played today, same build', shouldPlaySplash(splashRecord(day, build), day, build), false)
check('played yesterday', shouldPlaySplash(splashRecord('2026-10-24', build), day, build), true)
check('played today, but a new OTA since', shouldPlaySplash(splashRecord(day, 'ota-01a10000'), day, build), true)
check('played today, but a new store build since', shouldPlaySplash(splashRecord(day, 'embedded-1.4.1'), day, 'embedded-1.4.2'), true)
check('stored value is garbage', shouldPlaySplash('not json', day, build), true)
check('stored value is JSON null', shouldPlaySplash('null', day, build), true)

// The day is the device's LOCAL date: 23:30 and 00:30 local are different days even when the
// UTC date is the same, which a toISOString() slice would get wrong.
check('local day of 2026-10-25 23:30 local', localDay(new Date(2026, 9, 25, 23, 30)), '2026-10-25')
check('local day of 2026-10-26 00:30 local', localDay(new Date(2026, 9, 26, 0, 30)), '2026-10-26')
check('single-digit month and day are zero-padded', localDay(new Date(2026, 0, 5, 12)), '2026-01-05')

// ─── Christmas 2026: which clip plays (utils/splashSeason.js) ───────────────────────────
console.log('\nchristmas splash: which clip')
const X = '1.4.4'
const clip = (day, extra = {}) => pickClip({ runtime: X, day, previewBinary: false, previewClip: null, ...extra })
check('2026-12-04, the day a 1.4.4 binary can first exist -> christmas', clip('2026-12-04'), 'christmas')
check('2026-12-14, no start date -> christmas', clip('2026-12-14'), 'christmas')
check('2026-12-15 -> christmas', clip('2026-12-15'), 'christmas')
check('2026-12-25 -> christmas', clip('2026-12-25'), 'christmas')
check('2027-01-06, last day (inclusive) -> christmas', clip('2027-01-06'), 'christmas')
check('2027-01-07, the day after -> original', clip('2027-01-07'), 'original')
check('2027-06-01 -> original', clip('2027-06-01'), 'original')
check('same dates next year (2027-12-25) -> original', clip('2027-12-25'), 'original')
check('1970-01-01 (bad clock, before any 1.4.4 binary) -> original', clip('1970-01-01'), 'original')
check('2026-11-30 (still before any 1.4.4 binary) -> original', clip('2026-11-30'), 'original')
check('season original (runtime 1.4.5) on 12-25 -> original', pickClip({ runtime: '1.4.5', day: '2026-12-25' }), 'original')
check('season original (runtime 1.4.3) on 12-25 -> original', pickClip({ runtime: '1.4.3', day: '2026-12-25' }), 'original')
check('no runtime (dev bundle) -> original', pickClip({ runtime: null, day: '2026-12-25' }), 'original')
check('null day -> original', clip(null), 'original')
check('garbage day -> original', clip('garbage'), 'original')
check('bad clock string (NaN-NaN-NaN) -> original', clip(localDay(new Date(NaN))), 'original')
check('a Date object instead of a string -> original', clip(new Date(2026, 11, 25)), 'original')
check('preview binary on 2026-12-10, no override -> christmas', clip('2026-12-10', { previewBinary: true }), 'christmas')
check('preview binary, override original -> original', clip('2026-12-25', { previewBinary: true, previewClip: 'original' }), 'original')
check('preview binary, override christmas after 6 Jan -> christmas', clip('2027-02-01', { previewBinary: true, previewClip: 'christmas' }), 'christmas')
check('preview binary, unknown override -> christmas', clip('2026-12-10', { previewBinary: true, previewClip: 'xx' }), 'christmas')
check('production binary ignores an override (original after 6 Jan)', clip('2027-02-01', { previewClip: 'christmas' }), 'original')
check('production binary ignores an override (christmas before 6 Jan)', clip('2026-12-25', { previewClip: 'original' }), 'christmas')
check('preview binary on season original -> original', pickClip({ runtime: '1.4.5', day: '2026-12-25', previewBinary: true, previewClip: 'christmas' }), 'original')
check('a throw inside -> original', pickClip({ runtime: X, get day() { throw new Error('boom') } }), 'original')
check('no argument at all -> original', pickClip(), 'original')
check('seasonForRuntime 1.4.4 / 1.4.5 / undefined', [seasonForRuntime('1.4.4'), seasonForRuntime('1.4.5'), seasonForRuntime(undefined)], ['christmas', 'original', 'original'])

console.log('\nchristmas splash: timings')
check('clipTimings(3333, 0) equals the original literals', clipTimings(3333, 0), ORIGINAL_TIMINGS)
check('original literals are the approved values', ORIGINAL_TIMINGS, { WORD_IN: 2560, EXIT_MIN: 3360, EXIT_MAX: 3610, EXIT_FADE: 250, REDUCED_MIN: 1200, HARD_CAP: 5000, CLIP_WATCHDOG: 1200, SAFETY_MS: 5000 })
check('christmas table (5208 ms clip, 300 ms bridge)', CHRISTMAS_TIMINGS, { WORD_IN: 4435, EXIT_MIN: 5235, EXIT_MAX: 5485, EXIT_FADE: 250, REDUCED_MIN: 1200, HARD_CAP: 7175, CLIP_WATCHDOG: 1200, SAFETY_MS: 7175 })

console.log('\nsplash preview link')
check('original / christmas / clear parse', ['original', 'christmas', 'clear'].map(c => parseSplashPreviewLink(`ada://splash-preview/${c}`)), ['original', 'christmas', 'clear'])
check('anything else is null', [parseSplashPreviewLink('ada://splash-preview/'), parseSplashPreviewLink('ada://splash-preview/xx'), parseSplashPreviewLink('ada://test-device'), parseSplashPreviewLink(null)], [null, null, null, null])

if (failed) { console.error(`\nboot splash: ${failed} FAILED`); process.exit(1) }
console.log('\nboot splash: OK')
