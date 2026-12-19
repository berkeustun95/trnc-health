// Events 1B flag-off parity (EVENTS_VIEWS). jest runs with __DEV__ true, so EVENTS_VIEWS is ON in every render test: the production
// path (flag off) is otherwise unexercised. Source-level (no RN render): the switch, and that each 1B entry point sits behind it, with
// a positive control that removing the gate is seen.
const fs = require('fs')
const path = require('path')
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8')

// Lines that use a 1B entry point without EVENTS_VIEWS (or the views-only names) on the same line or the line before.
function ungated(src, needles) {
  const lines = src.split('\n')
  const bad = []
  lines.forEach((ln, i) => {
    if (/^\s*(import|\/\/)/.test(ln) || /^\s*(export\s+)?(default\s+)?function\s/.test(ln)) return
    if (!needles.some(n => ln.includes(n))) return
    const near = [ln, ...lines.slice(Math.max(0, i - 1), i)].join('\n')
    if (!/EVENTS_VIEWS|viewIds|viewRow/.test(near)) bad.push(`${i + 1}: ${ln.trim()}`)
  })
  return bad
}

const NEEDLES = ['baseSet(', 'loadGoingCounts(', "rpc('event_going_counts'", 'newShows(', 'created_at, source, last_seen_at', '<EventViewRow', 'groupNew(', 'orderPopular(', 'setCountsEpoch(']

describe('Events 1B (EVENTS_VIEWS) flag-off parity', () => {
  test('flag is on (go-live 2026-12-18), mirrored in the flag guard, and the switch needs EVENTS_FIND too', () => {
    expect(read('constants/flags.js')).toMatch(/^export const EVENTS_VIEWS_LIVE = true\s*$/m)
    expect(read('scripts/check-module-flags.mjs')).toMatch(/^\s*EVENTS_VIEWS_LIVE:\s+true,/m)
    expect(read('constants/redesign.js')).toMatch(/export const EVENTS_VIEWS = EVENTS_FIND && \(EVENTS_VIEWS_LIVE \|\| \(typeof __DEV__ !== 'undefined' && __DEV__\) \|\| IS_PREVIEW_BUILD\)\s*$/m)
  })

  test('EventsScreen: every 1B entry point (extra columns, rpc, row, grouping) is behind EVENTS_VIEWS', () => {
    const src = read('screens/EventsScreen.js')
    expect(NEEDLES.some(n => src.includes(n))).toBe(true)
    expect(ungated(src, NEEDLES)).toEqual([])
  })

  test('the extra columns are selected only with the flag on', () => {
    expect(read('screens/EventsScreen.js')).toMatch(/\$\{EVENTS_VIEWS \? ', created_at, source, last_seen_at, is_nightlife' : ''\}/)
  })

  test('positive control: removing the gate is seen', () => {
    const broken = read('screens/EventsScreen.js').replace(/EVENTS_VIEWS/g, 'true').replace(/viewIds/g, 'vx').replace(/viewRow/g, 'vr')
    expect(ungated(broken, NEEDLES).length).toBeGreaterThan(0)
  })

  test('with the switch off nothing is available: views = Tümü only, no row', () => {
    const { availableViews, effectiveView } = require('../utils/eventViews.js')
    expect(availableViews({ popular: false, fresh: false })).toEqual(['all'])
    expect(effectiveView('popular', ['all'])).toBe('all')
  })
})
