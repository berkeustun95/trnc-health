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
  test('flag is on (go-live 2026-12-18), mirrored in the flag guard, and the switch needs EVENTS_FIND and EVENTS_SOCIAL too', () => {
    expect(read('constants/flags.js')).toMatch(/^export const MAP_NOW_LIVE = true\s*$/m)
    expect(read('scripts/check-module-flags.mjs')).toMatch(/^\s*MAP_NOW_LIVE:\s+true,/m)
    expect(read('constants/redesign.js')).toMatch(/export const MAP_NOW = EVENTS_FIND && EVENTS_SOCIAL && \(MAP_NOW_LIVE \|\| \(typeof __DEV__ !== 'undefined' && __DEV__\) \|\| IS_PREVIEW_BUILD\)\s*$/m)
  })

  test('ExploreMapScreen: every 1C entry point (extra columns, calculation, pins, tags, labels) is behind MAP_NOW', () => {
    const src = read('screens/ExploreMapScreen.js')
    expect(NEEDLES.some(n => src.includes(n))).toBe(true)
    expect(ungated(src, NEEDLES)).toEqual([])
  })

  test('the tap rule (what the finger was on) does nothing with the flag off, and every marker goes through it with it on', () => {
    const src = read('screens/ExploreMapScreen.js')
    expect(src).toMatch(/onTouchStart=\{MAP_NOW && liveFeatures\.length \? onMapTouchStart : undefined\}/)
    expect(src).toMatch(/const pressedOn = e => \{\n\s*if \(!MAP_NOW \|\| !tapLive\.length\) return null\n/)
    expect(src).toMatch(/onPress=\{MAP_NOW \? e => aimed\(e, tapEmptyMap\) : \(\) => \{ setSelected\(null\); setEventVenue\(null\); setHotel\(null\) \}\}/)
    expect(src).toMatch(/for \(const \{ to \} of \[\.\.\.tapLive, \.\.\.tapPartners\]\) mapRef\.current\?\.pointForCoordinate\(to\)/)
    expect(src).toMatch(/const pressLive = \(v, e\) => \{ const on = pressedOn\(e\); if \(on\?\.partner\) setSelected\(on\.partner\); else pickLiveVenue\(on\?\.live \?\? v\) \}/)
    // every marker hands its press event on: without it the rule cannot run
    const pins = read('components/MapIconPins.js'), ev = read('components/MapEvents.js')
    expect(pins.match(/e\.stopPropagation\(\); onPress\(e\) \}/g)).toHaveLength(2)
    expect(ev.match(/e\.stopPropagation\(\); onPress\((venue|cluster), e\) \}/g)).toHaveLength(3)
    const markers = src.slice(src.indexOf('const googleMarkers ='), src.indexOf('const markerSlot ='))
    const presses = markers.match(/onPress=\{.*/g)
    expect(presses.length).toBe(10)
    expect(presses.filter(l => !/aimed\(e|onPress=\{pressLive\}/.test(l))).toEqual([])
  })

  test('the extra columns, is_nightlife included (20261290 is live), are selected only with the flag on', () => {
    const src = read('screens/ExploreMapScreen.js')
    expect(src).toMatch(/\$\{MAP_NOW \? ', source, last_seen_at, is_nightlife' : ''\}/)
    expect(src.replace(/\/\/.*$/gm, '').match(/is_nightlife/g)).toHaveLength(1)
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
