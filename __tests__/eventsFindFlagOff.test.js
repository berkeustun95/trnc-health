// Events 1A flag-off parity (EVENTS_FIND). jest runs with __DEV__ true, so EVENTS_FIND is ON in every render test: the production
// path (flag off) is otherwise unexercised. These checks pin the switch and that each 1A entry point sits behind it.
// Source-level (no RN render), with a positive control that removing the gate is seen.
const fs = require('fs')
const path = require('path')
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8')

// Lines that use a 1A entry point without EVENTS_FIND on the same line or on the line before.
function ungated(src, needles) {
  const lines = src.split('\n')
  const bad = []
  lines.forEach((ln, i) => {
    if (/^\s*(import|\/\/)/.test(ln) || /^\s*(export\s+)?(default\s+)?function\s/.test(ln)) return
    if (!needles.some(n => ln.includes(n))) return
    const near = [ln, ...lines.slice(Math.max(0, i - 1), i)].join('\n')
    if (!/EVENTS_FIND|\bfind\b|searchEmpty/.test(near)) bad.push(`${i + 1}: ${ln.trim()}`)
  })
  return bad
}

const SITES = [
  ['screens/EventsScreen.js', ['<EventFindBar', '<FreeFilterPill', 'isFreeEvent(', 'searchIndex(', 'indexEvents(', 'dateWindows(', 'eventInWindows(', 'useEventsNow(', "title={t('evSearchEmpty'", 'description_i18n']],
  ['screens/ExploreMapScreen.js', ['useEventsNow(', 'isFreeEvent', 'eventRangeCounts(', 'eventsInRange(', 'onFree=']],
  ['components/ExploreSections.js', ['useEventsNow(', 'eventsInRange(']],
]

describe('Events 1A (EVENTS_FIND) flag-off parity', () => {
  test('flag is on (go-live 2026-12-18), mirrored in the flag guard, and the preview/dev switch derives from it', () => {
    expect(read('constants/flags.js')).toMatch(/^export const EVENTS_FIND_LIVE = true\s*$/m)
    expect(read('scripts/check-module-flags.mjs')).toMatch(/^\s*EVENTS_FIND_LIVE:\s+true,/m)
    expect(read('constants/redesign.js')).toMatch(/export const EVENTS_FIND = EVENTS_FIND_LIVE \|\| \(typeof __DEV__ !== 'undefined' && __DEV__\) \|\| IS_PREVIEW_BUILD\s*$/m)
  })

  test.each(SITES)('%s: every 1A entry point is behind EVENTS_FIND', (file, needles) => {
    const src = read(file)
    expect(needles.some(n => src.includes(n))).toBe(true)
    expect(ungated(src, needles)).toEqual([])
  })

  test('positive control: removing the gate is seen', () => {
    for (const [file, needles] of SITES) {
      const broken = read(file).replace(/EVENTS_FIND/g, 'true').replace(/\bfind\b/g, 'x').replace(/searchEmpty/g, 'sx')
      expect(ungated(broken, needles).length).toBeGreaterThan(0)
    }
  })

  test('the shared helpers keep the old behaviour when the caller passes no flag', () => {
    const { eventsInRange } = require('../constants/mapEvents.js')
    const { dateRange, eventOverlaps, isEventOver } = require('../utils/eventVisibility.js')
    const now = new Date('2026-12-18T21:30:00Z')   // Sat 23:30 Cyprus
    const ev = [
      { id: 'a', start_date: '2026-12-18T22:30:00Z', end_date: null, category: 'music', latitude: 35, longitude: 33 },   // Sun 00:30: not "today" in the old rule
      { id: 'b', start_date: '2026-12-18T19:00:00Z', end_date: '2026-12-19T01:00:00Z', category: 'music', latitude: 35, longitude: 33 },
    ]
    const range = dateRange('today', null, now)
    const old = ev.filter(e => !isEventOver(e, now)).filter(e => eventOverlaps(e, range.from, range.to)).map(e => e.id)
    expect(eventsInRange(ev, 'today', now).map(e => e.id)).toEqual(old)
    expect(eventsInRange(ev, 'today', now, false).map(e => e.id)).toEqual(old)
    // the new rule differs on this input, so the comparison above can go red
    expect(eventsInRange(ev, 'today', now, true).map(e => e.id)).not.toEqual(old)
  })
})
