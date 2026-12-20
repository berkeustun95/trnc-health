// Events 1C: the Keşfet "Şimdi" rules (utils/eventNow.js) in plain Node, plus a small source check that the screen is wired to them.
//   node scripts/test-event-now.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { opensAtStart, liveWhen, startedToday, fallbackRange, backAction, fellBackFromNow, sheetAfterAdultChange, nowEntryStep, sameCompose, stripTags, liveWindow, isLiveNow, liveEvents, composeMapNow, venueCards, venueKeyOf, effectiveRange, nowChipShown, sameVenues, sameCards, NOW_RANGE_KEY, MAX_LIVE_MS } from '../utils/eventNow.js'
import { offFeedIds } from '../utils/eventViews.js'
import { venueGroups, eventsInRange, DEFAULT_EVENT_RANGE } from '../constants/mapEvents.js'
import { markerBox, LIVE_LABEL_W } from '../utils/partnerClearance.js'
import { isFreeEvent } from '../utils/eventSearch.js'
import { t, LANG_CODES } from '../constants/i18n.js'
import { colors } from '../constants/theme.js'
import { existsSync, statSync } from 'node:fs'

let n = 0
const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8')
const ok = (name, fn) => { fn(); n++; console.log('ok  ' + name) }
const H = 3600 * 1000, MIN = 60 * 1000
const Z = s => Date.parse(s)
const iso = ms => new Date(ms).toISOString()
// Winter Cyprus = UTC+2 (20:00 local = 18:00Z). 18 Dec 2026 is a Friday.
const T0 = Z('2026-12-18T18:00:00Z')
const mk = (id, o = {}) => ({ id, title: `Show ${id}`, location: `Hall ${id}, Girne`, category: 'music', source: 'manual', latitude: 35.3 + Number(String(id).replace(/\D/g, '') || 0) * 0.01, longitude: 33.3,
  start_date: iso(T0), end_date: null, price_from: null, last_seen_at: null, ...o })
const live = (e, nowMs, adult = true, rows = [e]) => isLiveNow(e, new Date(nowMs), { off: offFeedIds(rows), adult })

// ── time rules ──
ok('with an end: live from the start to the end, half-open (both edges)', () => {
  const e = mk('a', { start_date: iso(T0), end_date: iso(T0 + 2 * H) })
  assert.equal(live(e, T0 - 1), false)
  assert.equal(live(e, T0), true)
  assert.equal(live(e, T0 + 2 * H - 1), true)
  assert.equal(live(e, T0 + 2 * H), false)
})
ok('no end: 3 hours, half-open; an end set explicitly beats the 3 h', () => {
  const e = mk('a')
  assert.equal(live(e, T0 + 3 * H - 1), true)
  assert.equal(live(e, T0 + 3 * H), false)
  const long = mk('b', { end_date: iso(T0 + 5 * H) })
  assert.equal(live(long, T0 + 4 * H), true)
})
ok('over 12 h long (end - start) is never live; exactly 12 h is', () => {
  const twelve = mk('a', { end_date: iso(T0 + MAX_LIVE_MS) })
  const over = mk('b', { end_date: iso(T0 + MAX_LIVE_MS + 1) })
  assert.equal(live(twelve, T0 + 11 * H), true)
  assert.equal(live(over, T0 + 11 * H), false)
  assert.equal(liveWindow(over), null)
})
ok('nightlife with no end runs to the next 05:00 Cyprus after the start', () => {
  const e = mk('a', { category: 'nightlife', start_date: '2026-12-18T20:00:00Z' })   // 22:00 local
  assert.equal(live(e, Z('2026-12-19T02:59:59Z')), true)
  assert.equal(live(e, Z('2026-12-19T03:00:00Z')), false)                            // 05:00 local
  const early = mk('b', { category: 'nightlife', start_date: '2026-12-19T00:30:00Z' })  // 02:30 local: same morning's 05:00
  assert.equal(liveWindow(early).end, Z('2026-12-19T03:00:00Z'))
  // exactly 05:00 local: the NEXT 05:00 is 24 h away, so the 12 h cap decides
  const late = mk('c', { category: 'nightlife', start_date: '2026-12-19T03:00:00Z' })
  assert.equal(liveWindow(late).end, Z('2026-12-19T15:00:00Z'))
})
ok('nightlife with no end: the earlier of the next 05:00 Cyprus and start + 12 h', () => {
  const dayParty = mk('a', { category: 'nightlife', start_date: '2026-12-19T09:00:00Z' })   // 11:00 local: 05:00 is 18 h away, the cap is 12 h
  assert.equal(liveWindow(dayParty).end, Z('2026-12-19T21:00:00Z'))
  assert.equal(live(dayParty, Z('2026-12-19T20:59:59Z')), true)
  assert.equal(live(dayParty, Z('2026-12-19T21:00:00Z')), false)
  const eve = mk('b', { category: 'nightlife', start_date: '2026-12-18T20:00:00Z' })        // 22:00 local: 05:00 is 7 h away, 05:00 wins
  assert.equal(liveWindow(eve).end, Z('2026-12-19T03:00:00Z'))
  const edge = mk('c', { category: 'nightlife', start_date: '2026-12-18T15:00:00Z' })       // 17:00 local: 05:00 is exactly 12 h away
  assert.equal(liveWindow(edge).end, Z('2026-12-19T03:00:00Z'))
})
ok('05:00 across both DST switches (spring 29 Mar and autumn 25 Oct 2026)', () => {
  // Spring: the night of Sat 28 -> Sun 29 Mar. 05:00 on the Sunday is +3 (EEST) = 02:00Z.
  const spring = mk('a', { category: 'nightlife', start_date: '2026-03-28T20:00:00Z' })
  assert.equal(liveWindow(spring).end, Z('2026-03-29T02:00:00Z'))
  assert.equal(live(spring, Z('2026-03-29T01:59:59Z')), true)
  assert.equal(live(spring, Z('2026-03-29T02:00:00Z')), false)
  // Autumn: the night of Sat 24 -> Sun 25 Oct. 05:00 on the Sunday is +2 (EET) = 03:00Z, an hour after the clocks went back.
  const autumn = mk('b', { category: 'nightlife', start_date: '2026-10-24T19:00:00Z' })
  assert.equal(liveWindow(autumn).end, Z('2026-10-25T03:00:00Z'))
  assert.equal(live(autumn, Z('2026-10-25T02:59:59Z')), true)
  assert.equal(live(autumn, Z('2026-10-25T03:00:00Z')), false)
  // A start inside the repeated autumn hour still ends at that same 05:00.
  assert.equal(liveWindow(mk('c', { category: 'nightlife', start_date: '2026-10-24T22:30:00Z' })).end, Z('2026-10-25T03:00:00Z'))
})
ok('00:00 Cyprus: with an end it is allowed, a date only (no end) is never live', () => {
  const midnight = '2026-12-17T22:00:00Z'   // 00:00 on the 18th, local
  const withEnd = mk('a', { start_date: midnight, end_date: iso(Z(midnight) + 6 * H) })
  const dateOnly = mk('b', { start_date: midnight })
  const nightDateOnly = mk('c', { start_date: midnight, category: 'nightlife' })
  assert.equal(live(withEnd, Z(midnight) + H), true)
  assert.equal(live(dateOnly, Z(midnight) + H), false)
  assert.equal(live(nightDateOnly, Z(midnight) + H), false)
  assert.equal(live(mk('d', { start_date: '2026-12-17T22:01:00Z' }), Z('2026-12-17T22:30:00Z')), true)   // 00:01 is a real start
})
ok('unreadable dates are never live', () => {
  for (const o of [{ start_date: 'soon' }, { start_date: null }, { end_date: 'later', start_date: iso(T0) }, { start_date: iso(T0), end_date: iso(T0 - H) }, { start_date: iso(T0), end_date: iso(T0) }]) {
    assert.equal(live(mk('x', o), T0 + MIN), false, JSON.stringify(o))
  }
})

// ── who sees what ──
ok('nightlife only for adults; is_nightlife counts too; other events for everyone', () => {
  const rows = [mk('a'), mk('b', { category: 'nightlife' }), mk('c', { is_nightlife: true })]
  const ids = adult => liveEvents(rows, new Date(T0 + MIN), { adult }).map(e => e.id)
  assert.deepEqual(ids(true), ['a', 'b', 'c'])
  assert.deepEqual(ids(false), ['a'])
})
ok('missing from Gişe feed: never live, judged over ALL loaded rows; a whole stale feed leaves nothing out', () => {
  const rows = [mk('fresh', { source: 'gisekibris', last_seen_at: iso(T0) }), mk('gone', { source: 'gisekibris', last_seen_at: iso(T0 - 20 * H - 1000) }),
    mk('edge', { source: 'gisekibris', last_seen_at: iso(T0 - 20 * H) }), mk('manual', { last_seen_at: iso(T0 - 90 * 24 * H) }),
    // an event that is not live still counts as the newest sighting
    mk('future', { source: 'gisekibris', last_seen_at: iso(T0 + H), start_date: iso(T0 + 48 * H) })]
  // 'future' (not live itself) is the newest sighting, so 'edge' is 21 h behind it and out; 'gone' is out; 'manual' is never judged
  assert.deepEqual(liveEvents(rows, new Date(T0 + MIN)).map(e => e.id).sort(), ['fresh', 'manual'])
  assert.deepEqual(liveEvents(rows.filter(e => e.id !== 'future'), new Date(T0 + MIN)).map(e => e.id).sort(), ['edge', 'fresh', 'manual'])   // exactly 20 h behind is still in
  const stale = [mk('a', { source: 'gisekibris', last_seen_at: iso(T0 - 5 * 24 * H) }), mk('b', { source: 'gisekibris', last_seen_at: iso(T0 - 5 * 24 * H - 3 * H) })]
  assert.equal(liveEvents(stale, new Date(T0 + MIN)).length, 2)
})
ok('Events 2C: gisehide — a Gişe event that left the feed is still live, still pinned and still on the venue card; off = today', () => {
  const rows = [mk('fresh', { source: 'gisekibris', last_seen_at: iso(T0) }), mk('gone', { source: 'gisekibris', last_seen_at: iso(T0 - 20 * H - 1000) })]
  const at = new Date(T0 + MIN)
  assert.deepEqual(liveEvents(rows, at).map(e => e.id), ['fresh'])
  assert.deepEqual(liveEvents(rows, at, { gisehide: false }).map(e => e.id), ['fresh'])
  assert.deepEqual(liveEvents(rows, at, { gisehide: true }).map(e => e.id).sort(), ['fresh', 'gone'])
  const base = { rows, now: at, range: 'week', rangeEvents: [], fallback: 'week' }
  assert.equal(composeMapNow(base).live.length, 1)
  assert.equal(composeMapNow({ ...base, gisehide: true }).live.length, 2)
  assert.equal(composeMapNow({ ...base, gisehide: true }).chip.count, 2)
  const key = venueKeyOf(rows[1])
  assert.equal(venueCards({ rows, venueKey: key, now: at }).some(c => c.event.id === 'gone'), false)
  assert.equal(venueCards({ rows, venueKey: key, now: at, gisehide: true }).some(c => c.event.id === 'gone'), true)
})
ok('a row without coordinates cannot be a pin', () => {
  assert.deepEqual(liveEvents([mk('a', { latitude: null })], new Date(T0 + MIN)), [])
})

// ── the one calculation ──
const ctx = (rows, o = {}) => {
  const now = o.now ?? new Date(T0 + 30 * MIN)
  const range = o.range ?? 'week'
  const rangeEvents = eventsInRange(rows, range === NOW_RANGE_KEY ? DEFAULT_EVENT_RANGE : range, now, true)
  return composeMapNow({ rows, now, adult: true, range, rangeEvents, isFree: isFreeEvent, ...o })
}
const A = mk('1'), B = mk('2'), C = mk('3', { start_date: iso(T0 + 2 * 24 * H), end_date: iso(T0 + 2 * 24 * H + 2 * H) })   // C: Sunday, not live
const D = mk('4', { start_date: iso(T0 + 20 * 24 * H) })                                                                   // D: far outside any range
ok('layer off: only the live venues are pins, one per venue, each marked live', () => {
  const c = ctx([A, B, C, D])
  assert.deepEqual(c.pinVenues.map(v => v.key).sort(), [venueKeyOf(A), venueKeyOf(B)].sort())
  assert.ok(c.pinVenues.every(v => v.live === true))
  assert.equal(c.chip.show, true); assert.equal(c.chip.count, 2)
})
ok('two live events at one venue = one pin carrying both', () => {
  const same = mk('5', { latitude: A.latitude, longitude: A.longitude, location: 'Hall 1, Girne' })
  const c = ctx([A, same])
  assert.equal(c.pinVenues.length, 1)
  assert.equal(c.pinVenues[0].events.length, 2)
})
ok('layer on: the range\'s venues plus live venues outside the range, never two pins for one venue', () => {
  const rows = [A, B, C, D]
  const c = ctx(rows, { layer: true, range: 'tonight' })
  const keys = c.pinVenues.map(v => v.key)
  assert.equal(new Set(keys).size, keys.length)
  assert.ok(keys.includes(venueKeyOf(A)) && keys.includes(venueKeyOf(B)))      // both live, tonight
  // weekend range: Saturday's show is a plain pin; Friday's live event is outside the range and still shows, labelled
  const sat = mk('9', { start_date: iso(T0 + 24 * H), end_date: iso(T0 + 26 * H) })
  const fri = mk('10', { start_date: iso(T0), end_date: iso(T0 + 3 * H) })          // Fri 20:00-23:00 local: live now, ends before Saturday
  assert.equal(eventsInRange([fri], 'weekend', new Date(T0 + 30 * MIN), true).length, 0)
  const far = ctx([fri, sat], { layer: true, range: 'weekend' })
  assert.deepEqual(far.pinVenues.map(v => [v.key, v.live]).sort(), [[venueKeyOf(fri), true], [venueKeyOf(sat), false]].sort())
  assert.deepEqual(far.rangedVenues.map(v => v.key), [venueKeyOf(sat)])             // the camera frames only the range's own venue
  // a venue that is both in range and live is one pin, marked live
  const both = ctx([A], { layer: true, range: 'today' })
  assert.equal(both.pinVenues.length, 1); assert.equal(both.pinVenues[0].live, true)
})
ok('range "now": the strip shows exactly the live events, and the chip number = pins = cards', () => {
  const c = ctx([A, B, C, D], { layer: true, range: NOW_RANGE_KEY })
  assert.equal(c.range, NOW_RANGE_KEY)
  assert.deepEqual(c.ranged.map(e => e.id), ['1', '2'])
  assert.equal(c.chip.count, c.ranged.length)
  assert.equal(c.pinVenues.filter(v => v.live).reduce((s, v) => s + v.events.length, 0), c.chip.count)
  assert.deepEqual(c.rangedVenues.map(v => v.key).sort(), c.pinVenues.map(v => v.key).sort())
})
ok('Ücretsiz: the chip stays while anything is live, its number follows; pins and cards follow in the layer', () => {
  const free = mk('6', { price_from: 0 })
  const rows = [A, free]
  const off = ctx(rows, { layer: true, range: NOW_RANGE_KEY, free: false })
  const on = ctx(rows, { layer: true, range: NOW_RANGE_KEY, free: true })
  assert.equal(off.chip.count, 2); assert.equal(on.chip.count, 1)
  assert.deepEqual(on.ranged.map(e => e.id), ['6'])
  assert.deepEqual(on.pinVenues.map(v => v.key), [venueKeyOf(free)])
  const none = ctx([A], { layer: true, range: NOW_RANGE_KEY, free: true })
  assert.equal(none.chip.show, true); assert.equal(none.chip.count, 0)       // not hidden: something is live
  assert.equal(none.range, NOW_RANGE_KEY)                                    // and a selected Şimdi stays selected
  assert.equal(ctx([A], { layer: false, free: true }).pinVenues.length, 1)   // layer off: Ücretsiz belongs to the layer, pins are unchanged
})
ok('nothing live: no chip, no pins, and a selected Şimdi falls back to the default range', () => {
  const c = ctx([C, D], { layer: true, range: NOW_RANGE_KEY })
  assert.equal(c.chip.show, false); assert.equal(c.pinVenues.length, 0 + c.rangedVenues.length)
  assert.equal(c.range, DEFAULT_EVENT_RANGE)
  assert.equal(effectiveRange(NOW_RANGE_KEY, 0, 'week'), 'week'); assert.equal(effectiveRange(NOW_RANGE_KEY, 2, 'week'), NOW_RANGE_KEY); assert.equal(effectiveRange('today', 0, 'week'), 'today')
  assert.equal(nowChipShown([]), false)
})
ok('guest: nightlife is not on the pins, the chip or the cards', () => {
  const night = mk('7', { category: 'nightlife' })
  const g = ctx([A, night], { adult: false, layer: true, range: NOW_RANGE_KEY })
  assert.equal(g.chip.count, 1); assert.deepEqual(g.ranged.map(e => e.id), ['1'])
  assert.equal(ctx([A, night], { adult: true }).chip.count, 2)
})
ok('a minute tick that changes nothing keeps the same pins and cards (no redraw)', () => {
  const rows = [A, B, C, D]
  const one = ctx(rows, { layer: true, now: new Date(T0 + 30 * MIN) }), two = ctx(rows, { layer: true, now: new Date(T0 + 31 * MIN) })
  assert.ok(sameVenues(one.pinVenues, two.pinVenues)); assert.ok(sameCards(venueCards({ rows, venueKey: venueKeyOf(A), now: new Date(T0 + 30 * MIN), ranged: one.ranged }), venueCards({ rows, venueKey: venueKeyOf(A), now: new Date(T0 + 31 * MIN), ranged: two.ranged })))
  const later = ctx(rows, { layer: true, now: new Date(T0 + 3 * H + MIN) })     // the 3 h are over
  assert.ok(!sameVenues(one.pinVenues, later.pinVenues))
  assert.equal(later.chip.show, false)
})
ok('start and end are caught as they pass (the label appears and goes)', () => {
  const e = mk('8', { start_date: iso(T0 + 10 * MIN), end_date: iso(T0 + 70 * MIN) })
  const at = m => ctx([e], { layer: true, range: 'week', now: new Date(T0 + m * MIN) }).pinVenues[0]?.live === true
  assert.equal(at(9), false); assert.equal(at(10), true); assert.equal(at(69), true); assert.equal(at(70), false)
})

ok('the minute tick: the same result is "same" (kept, nothing redrawn); a real change is not', () => {
  const rows = [A, B, C, D]
  const mk2 = m => ctx(rows, { layer: true, now: new Date(T0 + m * MIN) })
  assert.ok(sameCompose(mk2(30), mk2(31)))
  assert.ok(!sameCompose(mk2(30), mk2(3 * 60 + 1)))                                   // the 3 h are over: the pins and the chip changed
  assert.ok(!sameCompose(mk2(30), ctx(rows, { layer: true, now: new Date(T0 + 30 * MIN), free: true })))
  const e = mk('8', { start_date: iso(T0 + 10 * MIN), end_date: iso(T0 + 70 * MIN) })
  assert.ok(!sameCompose(ctx([e], { now: new Date(T0 + 9 * MIN) }), ctx([e], { now: new Date(T0 + 10 * MIN) })))   // it went live
})
ok('strip tags: a venue lists its lead tags; elsewhere live cards say Şimdi, but not in the Şimdi range', () => {
  const liveIds = new Set(['1', '2'])
  assert.deepEqual(stripTags({ cards: [{ event: A, tag: 'now' }, { event: C, tag: null }, { event: D, tag: 'next' }], liveIds, range: 'week' }), { 1: 'now', 4: 'next' })
  assert.deepEqual(stripTags({ cards: null, liveIds, range: 'week' }), { 1: 'now', 2: 'now' })
  assert.deepEqual(stripTags({ cards: null, liveIds, range: NOW_RANGE_KEY }), {})
})

// ── review round: camera, entry, sheet, label width ──
ok('the automatic fall-back from a Şimdi that ran out is not a date change (the camera stays)', () => {
  const rows = []
  const prev = { eventRange: NOW_RANGE_KEY, eventFree: false, rows }
  assert.equal(fellBackFromNow(prev, { eventRange: 'week', eventFree: false, rows }, 0), true)
  assert.equal(fellBackFromNow(prev, { eventRange: 'week', eventFree: false, rows }, 2), false)         // the person picked a date while things are live
  assert.equal(fellBackFromNow(prev, { eventRange: 'week', eventFree: true, rows }, 0), false)           // Ücretsiz changed at the same time
  assert.equal(fellBackFromNow(prev, { eventRange: 'week', eventFree: false, rows: [] }, 0), false)      // new rows loaded
  assert.equal(fellBackFromNow({ ...prev, eventRange: 'today' }, { eventRange: 'week', eventFree: false, rows }, 0), false)
  assert.equal(fellBackFromNow(null, { eventRange: 'week', eventFree: false, rows }, 0), false)
  const s = read('screens/ExploreMapScreen.js')
  assert.match(s, /const quiet = MAP_NOW && fellBackFromNow\(fitPrev\.current, cur, mapNow\.live\.length\)\n\s*const go = shouldReframe\(fitPrev\.current, cur\) && !quiet\n\s*fitPrev\.current = cur\n\s*if \(quiet\) skipEventFit\.current = false/)
})
ok('the live-pin entry: every way out except a choice in the layer restores the saved range; a choice clears it and restores nothing', () => {
  const entry = { range: 'weekend' }
  assert.deepEqual(nowEntryStep(entry, 'exit'), { entry: null, restore: 'weekend' })
  assert.deepEqual(nowEntryStep(entry, 'choose'), { entry: null, restore: null })
  assert.deepEqual(nowEntryStep(null, 'exit'), { entry: null, restore: null })
  assert.deepEqual(nowEntryStep(null, 'choose'), { entry: null, restore: null })
  const s = read('screens/ExploreMapScreen.js')
  const calls = [...s.matchAll(/dropNowEntry\('(exit|choose)'\)/g)].map(m => m[1])
  assert.equal(calls.filter(c => c === 'exit').length, 4)      // enterRoutes, enterHotels, leaveEventsLayer, the venue running out (which keeps an open sheet)
  assert.equal(calls.filter(c => c === 'choose').length, 3)    // range chip, Ücretsiz chip, another venue
  assert.match(s, /const pickEventRangeChip = useCallback\(k => \{ dropNowEntry\('choose'\)/)
  assert.match(s, /const pickFreeChip = useCallback\(\(\) => \{ dropNowEntry\('choose'\)/)
  assert.match(s, /const pickEventVenue = useCallback\(v => \{\n\s*if \(MAP_NOW\) dropNowEntry\('choose'\)/)
  assert.match(s, /setEventsMode\(false\); setEventVenue\(null\); setEventSheet\(null\)\n\s*if \(MAP_NOW\) dropNowEntry\('exit'\)/)
  // X, back and the empty-map tap all close through the layer's own exit
  assert.match(s, /const clearEventVenue = useCallback\(\(\) => \{ if \(MAP_NOW && nowEntry\.current\) leaveEventsLayer\(\)/)
  assert.match(s, /const tapEmptyMap = useCallback\(\(\) => \{ setSelected\(null\); if \(MAP_NOW && nowEntry\.current && eventVenue\) leaveEventsLayer\(\)/)
  assert.match(s, /onPress=\{MAP_NOW \? e => aimed\(e, tapEmptyMap\) :/)
  assert.match(s, /const sub = addBackListener\(\(\) => \{\n\s*const act = backAction/)
  assert.match(s, /onFree=\{EVENTS_FIND \? \(MAP_NOW \? pickFreeChip/)
})
ok('an open nightlife sheet closes when the viewer stops being an adult; other sheets and adults are left alone', () => {
  const night = mk('n', { category: 'nightlife' }), plain = mk('p'), flagged = mk('f', { is_nightlife: true })
  assert.equal(sheetAfterAdultChange(night, false), null)
  assert.equal(sheetAfterAdultChange(flagged, false), null)
  assert.equal(sheetAfterAdultChange(night, true), night)
  assert.equal(sheetAfterAdultChange(plain, false), plain)
  assert.equal(sheetAfterAdultChange(null, false), null)
  assert.match(read('screens/ExploreMapScreen.js'), /useEffect\(\(\) => \{ if \(MAP_NOW\) setEventSheet\(cur => sheetAfterAdultChange\(cur, adult\)\) \}, \[adult\]\)/)
})
ok('the label is 64 wide, the clearance box uses the same width, and a redraw is keyed on the icon of a live pin only', () => {
  assert.equal(LIVE_LABEL_W, 64)
  const lit = markerBox({ properties: { venue: { events: [A], live: true } } })
  assert.equal(lit.r - lit.l, LIVE_LABEL_W)
  const many = markerBox({ properties: { venue: { events: Array(12).fill(A), live: true } } })
  assert.equal(many.r - many.l, LIVE_LABEL_W)                       // 36 + 12 = 48 < 64
  const wrap = read('components/MapEvents.js')
  assert.match(wrap, /\[active, venue\.events\.length, liveLabel, fit, \(liveLabel \|\| fit\) \? venue\.events\[0\]\.category : null\]/)   // Android pins get `fit`, not liveLabel
  assert.ok(readFileSync(new URL('../screens/ExploreMapScreen.js', import.meta.url), 'utf8').includes('partnerPins, region, width, height, LABEL_SCALE)'))
  assert.match(wrap, /maxWidth: LIVE_LABEL_W/)
})
ok('the tags never resize a mounted image: thumbs and the poster have fixed boxes, tags are inline text', () => {
  const strip = read('components/MapEvents.js'), sheet = read('components/events/EventMapSheet.js')
  assert.match(strip, /thumb:\s+\{ width: 64, height: 64,/)
  assert.match(sheet, /poster:\s+\{ width: '100%', height: 168,/)
  assert.match(strip, /<Text style=\{s\.when\} numberOfLines=\{1\}>\n\s*\{tags\?\.\[e\.id\] \? <Text style=/)
  assert.match(sheet, /<Text style=\{s\.when\}>\n\s*\{live \? <Text style=\{s\.nowTag\}>/)
  assert.ok(!/<EventThumbImage|RemoteImage/.test(read('components/MapNearNow.js')))   // near-me rows are icons, no image to resize
})

// ── second review round ──
ok('the entry venue running out = closing it: layer off, saved range back, no camera move; other venues keep a plain clear', () => {
  const s = read('screens/ExploreMapScreen.js')
  assert.match(s, /if \(MAP_NOW && nowEntry\.current\) \{ setEventsMode\(false\); dropNowEntry\('exit'\) \}\n\s*setEventVenue\(null\)\n\s*\}\n\s*\}, \[eventVenue, eventVenues, dropNowEntry\]\)/)
  // leaving the layer is what keeps the camera still: the fit effect returns at once when the layer is off
  assert.match(s, /if \(!eventsMode\) \{ fitPrev\.current = null; return \}/)
  assert.match(s, /const leaveEventsLayer = useCallback\(\(\) => \{\n\s*setEventsMode\(false\); setEventVenue\(null\); setEventSheet\(null\)/)
  assert.ok(s.indexOf('const leaveEventsLayer') < s.indexOf('liveVenueKey(eventVenue, eventVenues)'))   // declared before the effect that lists it
})
ok('the fall-back never overwrites a range an exit just restored (functional update)', () => {
  assert.equal(fallbackRange(NOW_RANGE_KEY, 'week'), 'week')
  assert.equal(fallbackRange('weekend', 'week'), 'weekend')
  assert.match(read('screens/ExploreMapScreen.js'), /setEventRange\(r => fallbackRange\(r, DEFAULT_EVENT_RANGE\)\)/)
})
ok('a place bubble tap stops at the bubble (MAP_NOW only), like every other marker', () => {
  const s = read('screens/ExploreMapScreen.js')
  const cl = s.slice(s.indexOf('function ClusterMarker'), s.indexOf('// ─── Filter chips'))
  assert.match(cl, /onPress=\{e => \{ if \(MAP_NOW\) e\?\.stopPropagation\?\.\(\); onPress\(cluster, e\) \}\}/)
})
ok('back with a place card open over the entry venue: the card first, then the venue; no entry = not ours', () => {
  assert.equal(backAction(null, false), 'pass'); assert.equal(backAction(null, true), 'pass')
  assert.equal(backAction({ range: 'week' }, true), 'closeCard'); assert.equal(backAction({ range: 'week' }, false), 'leave')
  const s = read('screens/ExploreMapScreen.js')
  assert.match(s, /const act = backAction\(nowEntry\.current, !!selected\)\n\s*if \(act === 'pass'\) return false\n\s*if \(act === 'closeCard'\) setSelected\(null\)\n\s*else leaveEventsLayer\(\)\n\s*return true/)
  assert.match(s, /\}, \[eventsMode, eventVenue, selected, leaveEventsLayer\]\)/)
})

// ── Android label pictures, colour, chip row, the time on a live card ──
const LABELS = JSON.parse(read('assets/map/live-labels/manifest.json'))
ok('every language has its label pictures, and the text baked in is the current mapNow (a text change without new pictures goes red)', () => {
  const langs = Object.keys(LANG_CODES)
  assert.equal(langs.length, 9)
  assert.deepEqual(Object.keys(LABELS.languages).sort(), langs.slice().sort())
  for (const lang of langs) {
    const L = LABELS.languages[lang]
    assert.equal(L.text, t('mapNow', lang), `${lang}: the pictures say "${L.text}" but mapNow is "${t('mapNow', lang)}" - run node scripts/gen-live-labels.mjs`)
    assert.equal(Object.keys(L.files).join(), '1x,2x,3x,4x')
    for (const [k, f] of Object.entries(L.files)) {
      const p = new URL('../assets/map/live-labels/' + f.file, import.meta.url)
      assert.ok(existsSync(p), f.file)
      const size = statSync(p).size
      assert.ok(size > 200 && size < 8000, `${f.file} is ${size} bytes`)
      const png = readFileSync(p), scale = Number(k[0])
      assert.equal(png.readUInt32BE(16), L.width * scale, `${f.file} width`)           // IHDR: real pixel size = dp x scale
      assert.equal(png.readUInt32BE(20), LABELS.height * scale, `${f.file} height`)
    }
  }
  assert.equal(LABELS.ink, colors.dangerInk)                                               // the picture's colour is the theme's red
  assert.equal(LABELS.font, 11)
})
ok('the picture map requires one file per language and falls back to English like t()', () => {
  const src = read('constants/liveLabelImages.js')
  for (const lang of Object.keys(LANG_CODES)) assert.ok(src.includes(`require('../assets/map/live-labels/now-${lang.toLowerCase()}.png')`), lang)
  assert.match(src, /IMAGES\[lang\] \?\? IMAGES\.English/)
})
ok('Android: the live disc is the plain marker plus a second image marker for the label; iOS keeps the one marker; the label stays in the clearance box', () => {
  const s = read('screens/ExploreMapScreen.js'), m = read('components/MapEvents.js')
  assert.match(s, /if \(Platform\.OS !== 'android'\) return \[<EventVenueMarker [^\n]*liveLabel=\{MAP_NOW \? t\('mapNow', lang\) : undefined\}/)
  assert.match(s, /return \[<EventVenueMarker key=\{`ev:\$\{v\.key\}`\} venue=\{v\} active=\{active\} onPress=\{pressLive\} drawAt=\{c\.drawAt\} fit \/>,\n\s*<LiveLabelMarker key=\{`evl:\$\{v\.key\}`\} venue=\{v\} lang=\{lang\}/)
  const lm = m.slice(m.indexOf('export function LiveLabelMarker'), m.indexOf('// EVENTS_SOCIAL overlay: a cluster'))
  assert.match(lm, /image=\{liveLabelImage\(lang\)\} anchor=\{\{ x: 0\.5, y: 1 \}\}/)
  assert.match(lm, /e\.stopPropagation\(\); onPress\(venue, e\)/)
  assert.match(lm, /zIndex=\{active \? 2 : 1\}/)
  const widest = Math.max(...Object.values(LABELS.languages).map(l => l.width))
  assert.ok(LIVE_LABEL_W >= widest, `LIVE_LABEL_W ${LIVE_LABEL_W} < widest label ${widest}`)
  const lit = markerBox({ properties: { venue: { events: [A], live: true } } })
  assert.ok(lit.b - lit.t >= 54 && lit.r - lit.l >= widest)                                // disc box (36) + the label's 18 dp above
})
ok('the pin label is the red of the Şimdi tag with white text, size 11, on iOS and in the pictures', () => {
  const m = read('components/MapEvents.js')
  assert.match(m, /liveLabelText: \{[^}]*backgroundColor: colors\.dangerInk,[^}]*fontSize: 11,/)
  assert.match(m, /tagNow:\s+\{ fontFamily: 'Inter_700Bold', color: colors\.dangerInk \}/)
})
ok('chip row: Şimdi exists and is not selected = the row starts at x = 0 on the first pass only; otherwise as today', () => {
  const ranges = [{ key: 'now' }, { key: 'today' }, { key: 'week' }], plain = [{ key: 'today' }, { key: 'week' }]
  assert.equal(opensAtStart(ranges, 'week'), true)
  assert.equal(opensAtStart(ranges, 'now'), false)         // Şimdi selected: scroll to it as any chip
  assert.equal(opensAtStart(plain, 'week'), false)         // no Şimdi chip: unchanged
  const m = read('components/MapEvents.js')
  assert.match(m, /const startAtZero = useRef\(flagPath && opensAtStart\(ranges, range\)\)\n\s*const skipLayoutScroll = useRef\(startAtZero\.current\)/)
  assert.match(m, /if \(startAtZero\.current\) \{ rangeRef\.current\?\.scrollTo\(\{ x: 0, animated: false \}\); return \}\n\s*\} else skipLayoutScroll\.current = false/)
  assert.match(m, /if \(on && !skipLayoutScroll\.current\) rangeRef\.current\?\.scrollTo\(\{ x: Math\.max\(0, x - 16\), animated: false \}\)/)
  assert.match(m, /if \(x != null\) rangeRef\.current\?\.scrollTo\(\{ x: Math\.max\(0, x - 16\), animated: true \}\)/)   // later taps keep today's scroll
})
ok('a live card says the time alone when it started today (Cyprus day), the short day + time when it started earlier', () => {
  const short = d => `D(${d})`
  const nowC = new Date('2026-12-18T22:10:00Z')                                              // 00:10 on the 19th, Cyprus
  const today = mk('a', { start_date: '2026-12-18T22:02:00Z' })                              // 00:02 on the 19th
  const yesterday = mk('b', { start_date: '2026-12-18T21:30:00Z' })                          // 23:30 on the 18th
  assert.equal(startedToday(today, nowC), true); assert.equal(startedToday(yesterday, nowC), false)
  assert.equal(liveWhen(today, nowC, short), '00:02')
  assert.equal(liveWhen(yesterday, nowC, short), 'D(2026-12-18T21:30:00Z)')
  assert.equal(liveWhen(mk('c', { start_date: iso(T0) }), new Date(T0 + MIN), short), '20:00')   // winter: 18:00Z is 20:00
  const m = read('components/MapEvents.js'), sh = read('components/events/EventMapSheet.js')
  assert.match(m, /tags\[e\.id\] === 'now' \? liveWhen\(e, now \?\? new Date\(\), d => eventShareDay\(d, lang\)\)/)
  assert.match(sh, /\{live \? liveWhen\(e, now \?\? new Date\(\), d => eventShareDay\(d, lang\)\) : eventShareDay\(e\.start_date, lang\)\}/)
  const scr = read('screens/ExploreMapScreen.js')
  assert.match(scr, /tags=\{stripTagMap\}\n\s*now=\{eventsNow\}/)
  assert.match(scr, /mapNow\.liveIds\.has\(eventSheet\.id\)\} now=\{eventsNow\} \/>/)
})

// ── a venue's cards ──
ok('a venue leads with what is on now, then its in-range events, none twice', () => {
  const k = venueKeyOf(A)
  const here2 = mk('1b', { latitude: A.latitude, longitude: A.longitude, start_date: iso(T0 + 24 * H), end_date: iso(T0 + 26 * H) })
  const rows = [A, here2, B]
  const ranged = eventsInRange(rows, 'weekend', new Date(T0 + 30 * MIN), true)
  const cards = venueCards({ rows, venueKey: k, now: new Date(T0 + 30 * MIN), adult: true, ranged: [...ranged, A] })
  assert.deepEqual(cards.map(c => [c.event.id, c.tag]), [['1', 'now'], ['1b', null]])
})
ok('no live event at the venue: it leads with its NEXT event, looking past the chosen date', () => {
  const k = venueKeyOf(D)
  const d2 = mk('4b', { latitude: D.latitude, longitude: D.longitude, start_date: iso(T0 + 30 * 24 * H) })
  const rows = [D, d2]
  const cards = venueCards({ rows, venueKey: k, now: new Date(T0 + 30 * MIN), adult: true, ranged: [] })
  assert.deepEqual(cards.map(c => [c.event.id, c.tag]), [['4', 'next']])
  const inRange = mk('4c', { latitude: D.latitude, longitude: D.longitude, start_date: iso(T0 + 24 * H) })
  const c2 = venueCards({ rows: [D, d2, inRange], venueKey: k, now: new Date(T0 + 30 * MIN), adult: true, ranged: [inRange] })
  assert.deepEqual(c2.map(c => [c.event.id, c.tag]), [['4c', 'next'], ])
})
ok('the lead follows the same rules: no off-feed event, no nightlife for a guest, no ended or already-started non-live event', () => {
  const k = venueKeyOf(mk('1'))
  const base = { latitude: A.latitude, longitude: A.longitude }
  const gone = mk('g', { ...base, source: 'gisekibris', last_seen_at: iso(T0 - 30 * H), start_date: iso(T0 + 2 * H) })
  const fresh = mk('f', { latitude: 40, longitude: 40, source: 'gisekibris', last_seen_at: iso(T0) })
  const night = mk('n', { ...base, category: 'nightlife', start_date: iso(T0 + 3 * H) })
  const okNext = mk('ok', { ...base, start_date: iso(T0 + 5 * H) })
  const longRunning = mk('lr', { ...base, start_date: iso(T0 - 2 * H), end_date: iso(T0 + 30 * H) })       // started, over 12 h: not live, not "next"
  const rows = [gone, fresh, night, okNext, longRunning]
  const guest = venueCards({ rows, venueKey: k, now: new Date(T0), adult: false, ranged: [] })
  assert.deepEqual(guest.map(c => [c.event.id, c.tag]), [['ok', 'next']])
  const adult = venueCards({ rows, venueKey: k, now: new Date(T0), adult: true, ranged: [] })
  assert.deepEqual(adult.map(c => [c.event.id, c.tag]), [['n', 'next']])
})
ok('a venue with two live events leads with both; Ücretsiz narrows the lead too', () => {
  const k = venueKeyOf(A)
  const free = mk('1f', { latitude: A.latitude, longitude: A.longitude, price_from: 0 })
  const cards = venueCards({ rows: [A, free], venueKey: k, now: new Date(T0 + MIN), adult: true, ranged: [] })
  assert.deepEqual(cards.map(c => c.tag), ['now', 'now'])
  assert.deepEqual(venueCards({ rows: [A, free], venueKey: k, now: new Date(T0 + MIN), adult: true, ranged: [], free: true, isFree: isFreeEvent }).map(c => c.event.id), ['1f'])
})
ok('venueKeyOf is the very key venueGroups uses', () => {
  const rows = [A, B, mk('5', { latitude: A.latitude + 0.00001, longitude: A.longitude })]
  assert.deepEqual(venueGroups(rows).map(v => v.key), [venueKeyOf(A), venueKeyOf(B)])
})

// ── partner clearance sees the label ──
ok('a live pin\'s box is taller than a plain pin\'s (label above, spacer below) and still centred on its point', () => {
  const plain = markerBox({ properties: { venue: { events: [A] } } })
  const lit = markerBox({ properties: { venue: { events: [A], live: true } } })
  assert.ok(lit.b - lit.t > plain.b - plain.t); assert.equal(lit.b, plain.b);   // the blank spacer below covers nothing
  assert.ok(lit.r >= plain.r)
})

// ── wiring (source) ──
ok('wiring: App passes the real adult answer to the real map mount, not to the admin preview', () => {
  const app = read('App.js')
  const mounts = [...app.matchAll(/<ExploreMapScreen\b[\s\S]*?\n\s*\/>/g)].map(m => m[0])
  assert.equal(mounts.length, 2)
  const real = mounts.filter(m => m.includes('underTabBar'))
  assert.equal(real.length, 1)
  assert.match(real[0], /adult=\{viewerIsAdult\(session, profileUid, profile\?\.date_of_birth, isAdultForOrder\) === true\}/)
  assert.ok(!mounts.find(m => !m.includes('underTabBar')).includes('adult='))
})
ok('wiring: the rule is fed the loaded rows, never a search or range result, and the sheet / near-me rows read the same live set', () => {
  const s = read('screens/ExploreMapScreen.js')
  assert.match(s, /composeMapNow\(\{\s*rows: eventRows,/)
  assert.match(s, /venueCards\(\{\s*rows: eventRows,/)
  assert.match(s, /, adult,/)                                             // the prop reaches the calculation
  assert.match(s, /live=\{MAP_NOW && eventSheet != null && mapNow\.liveIds\.has\(eventSheet\.id\)\}/)
  assert.match(s, /MAP_NOW \? ', source, last_seen_at, is_nightlife' : ''/)   // nightlife by venue (20261290 live), flag-gated
  assert.equal((s.replace(/\/\/.*$/gm, '').match(/is_nightlife/g) || []).length, 1)
})
ok('wiring: live pins are hidden in route and hotel modes, never clustered, and sit in the layer\'s marker group (partners stay on top)', () => {
  const s = read('screens/ExploreMapScreen.js')
  assert.match(s, /const liveMarkers = MAP_NOW && !routesMode && !hotelsMode && liveFeatures\.map\(c => \{/)
  assert.match(s, /MAP_NOW \? eventVenues\.filter\(v => !v\.live\) : eventVenues/)
  assert.match(s, /clearOfPartners\(eventVenues\.filter\(v => v\.live\)/)
  assert.match(s, /\[hotelMarkers, eventVenueMarkers, googleMarkers, placeMarkers, eventLayerMarkers, partnerMarkers\]/)
  assert.match(s, /eventLayerMarkers = MAP_NOW && liveMarkers \? \[\.\.\.\(eventLayerBase \|\| \[\]\), \.\.\.liveMarkers\]/)
})
ok('wiring: the camera frames the range\'s own venues, and the strip, sheet and near-me rows read the one result', () => {
  const s = read('screens/ExploreMapScreen.js')
  assert.match(s, /const fitVenues = MAP_NOW \? mapNow\.rangedVenues : eventVenues/)
  assert.match(s, /eventChipCount\(rangeCounts, freeRangeCounts, EVENTS_FIND && eventFree, EVENTS_SOCIAL \? effRange/)
  assert.match(s, /MAP_NOW \? items\.map\(it => \(it\.kind === 'event' && mapNow\.liveIds\.has\(it\.event\.id\)/)
  assert.match(read('components/MapNearNow.js'), /item\.live \? `\$\{t\('mapNow', lang\)\}/)
})
console.log(`\nevent-now: ${n} checks passed`)
