// Events 1C flag-off parity (MAP_NOW). jest runs with __DEV__ true, so MAP_NOW is ON in every render test: the production path (flag
// off) is otherwise unexercised. Source-level (no RN render): the switch, and that each 1C entry point sits behind it, with a positive
// control that removing the gate is seen.
const fs = require('fs')
const path = require('path')
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8')

// Lines that use a 1C entry point without MAP_NOW on the same line or the line before.
function ungated(src, needles) {
  const lines = src.split('\n')
  const bad = []
  lines.forEach((ln, i) => {
    if (/^\s*(import|\/\/)/.test(ln) || /^\s*(export\s+)?(default\s+)?function\s/.test(ln)) return
    if (!needles.some(n => ln.includes(n))) return
    const near = [ln, ...lines.slice(Math.max(0, i - 1), i)].join('\n')
    if (!/MAP_NOW/.test(near)) bad.push(`${i + 1}: ${ln.trim()}`)
  })
  return bad
}

const NEEDLES = ['composeMapNow(', 'venueCards(', 'stripTags(', ', source, last_seen_at', 'liveLabel=', 'live={', 'tags={stripTagMap}', 'mapNow.']

describe('Events 1C (MAP_NOW) flag-off parity', () => {
  test('flag is false, mirrored in the flag guard, and the switch needs EVENTS_FIND and EVENTS_SOCIAL too', () => {
    expect(read('constants/flags.js')).toMatch(/^export const MAP_NOW_LIVE = false\s*$/m)
    expect(read('scripts/check-module-flags.mjs')).toMatch(/^\s*MAP_NOW_LIVE:\s+false,/m)
    expect(read('constants/redesign.js')).toMatch(/export const MAP_NOW = EVENTS_FIND && EVENTS_SOCIAL && \(MAP_NOW_LIVE \|\| \(typeof __DEV__ !== 'undefined' && __DEV__\) \|\| IS_PREVIEW_BUILD\)\s*$/m)
  })

  test('ExploreMapScreen: every 1C entry point (extra columns, calculation, pins, tags, labels) is behind MAP_NOW', () => {
    const src = read('screens/ExploreMapScreen.js')
    expect(NEEDLES.some(n => src.includes(n))).toBe(true)
    expect(ungated(src, NEEDLES)).toEqual([])
  })

  test('the extra columns are selected only with the flag on, and never is_nightlife', () => {
    const src = read('screens/ExploreMapScreen.js')
    expect(src).toMatch(/\$\{MAP_NOW \? ', source, last_seen_at' : ''\}/)
    expect(src.replace(/\/\/.*$/gm, '')).not.toMatch(/is_nightlife/)
  })

  test('positive control: removing the gate is seen', () => {
    const broken = read('screens/ExploreMapScreen.js').replace(/MAP_NOW/g, 'true')
    expect(ungated(broken, NEEDLES).length).toBeGreaterThan(0)
  })

  test('with the switch off the range list is the old one and nothing is live', () => {
    const { effectiveRange, nowChipShown } = require('../utils/eventNow.js')
    expect(effectiveRange('week', 0, 'week')).toBe('week')
    expect(nowChipShown([])).toBe(false)
  })

  test('a plain venue pin (no label, flag off) keeps the old box', () => {
    const { markerBox } = require('../utils/partnerClearance.js')
    expect(markerBox({ properties: { venue: { events: [{}] } } })).toEqual({ l: -18, r: 18, t: -18, b: 18 })
  })
})
