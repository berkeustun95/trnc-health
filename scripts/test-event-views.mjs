// Events 1B: the Popüler / Yeni eklenenler rules (utils/eventViews.js), in plain Node.
//   node scripts/test-event-views.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { baseSet, offFeedIds, isNightlifeEvent, chunkIds, loadGoingCounts, popularCandidates, popularAvailable, orderPopular, newShows, newAvailable, newCandidates, groupNew, countByDistrict, composeView, openDateIds, availableViews, effectiveView, viewerIsAdult, COUNT_CHUNK } from '../utils/eventViews.js'
import { isAdultForOrder } from '../constants/eatery.js'
import { searchEvents } from '../utils/eventSearch.js'

let n = 0
const ok = (name, fn) => { fn(); n++; console.log('ok  ' + name) }
const H = 3600 * 1000, D = 24 * H
const now = new Date('2026-12-18T10:00:00Z')
const iso = ms => new Date(ms).toISOString()
const mk = (id, o = {}) => ({ id, title: `Show ${id}`, location: `Hall ${id}, Girne`, category: 'music', source: 'manual', start_date: iso(now.getTime() + 2 * D), end_date: iso(now.getTime() + 2 * D + 2 * H), created_at: iso(now.getTime() - 30 * D), last_seen_at: null, ...o })

// ── 18+ ──
ok('guest, adult, minor and no-DOB differ by exactly the nightlife events', () => {
  const ev = [mk('a'), mk('b', { category: 'nightlife' }), mk('c'), mk('d', { category: 'nightlife' })]
  const adultSession = { user: { id: 'u', is_anonymous: false } }, guest = { user: { id: 'g', is_anonymous: true } }
  const who = {
    adult: viewerIsAdult(adultSession, 'u', '1990-01-01', isAdultForOrder),
    guest: viewerIsAdult(guest, 'g', '1990-01-01', isAdultForOrder),          // a guest with a birth date on record is still a guest
    minor: viewerIsAdult(adultSession, 'u', '2015-01-01', isAdultForOrder),
    noDob: viewerIsAdult(adultSession, 'u', null, isAdultForOrder),
    signedOut: viewerIsAdult(null, null, '1990-01-01', isAdultForOrder),
    switched: viewerIsAdult(adultSession, 'previous', '1990-01-01', isAdultForOrder),   // the previous account's profile is still in memory
  }
  assert.deepEqual(who, { adult: true, guest: false, minor: false, noDob: false, signedOut: false, switched: false })
  const ids = a => baseSet(ev, { now, adult: a }).map(e => e.id)
  assert.deepEqual(ids(who.adult), ['a', 'b', 'c', 'd'])
  for (const k of ['guest', 'minor', 'noDob', 'signedOut', 'switched']) assert.deepEqual(ids(who[k]), ['a', 'c'], k)
  assert.deepEqual(ev.filter(e => isNightlifeEvent(e)).map(e => e.id), ['b', 'd'])
  assert.equal(isNightlifeEvent(mk('m', { is_nightlife: true })), true)   // 20261290's mark on another category
})

ok('İlçe numbers: one per event, in Yeni one per show', () => {
  const ev = [mk('1', { title: 'S', location: 'H, Girne' }), mk('2', { title: 'S', location: 'H, Girne' }), mk('3', { title: 'T', location: 'H, Girne' }), mk('4', { location: 'nowhere' })]
  const region = e => (e.location.endsWith('Girne') ? 'kyrenia' : null)
  assert.deepEqual(countByDistrict(ev, region), { kyrenia: 3 })
  assert.deepEqual(countByDistrict(ev, region, newShows(ev, now)), { kyrenia: 2 })
})

// ── missing from Gişe's feed ──
ok('an event 20 h+ behind the newest Gişe sighting is left out; exactly 20 h is not; manual events never are', () => {
  const t0 = now.getTime()
  const ev = [mk('fresh', { source: 'gisekibris', last_seen_at: iso(t0) }), mk('edge', { source: 'gisekibris', last_seen_at: iso(t0 - 20 * H) }),
    mk('gone', { source: 'gisekibris', last_seen_at: iso(t0 - 20 * H - 1000) }), mk('unseen', { source: 'gisekibris', last_seen_at: null }), mk('manual', { last_seen_at: iso(t0 - 90 * D) })]
  assert.deepEqual([...offFeedIds(ev)], ['gone'])
  assert.deepEqual(baseSet(ev, { now, adult: true }).map(e => e.id), ['fresh', 'edge', 'unseen', 'manual'])
})
ok('when the whole feed is stale nothing is left out', () => {
  const old = now.getTime() - 5 * D
  const ev = [mk('a', { source: 'gisekibris', last_seen_at: iso(old) }), mk('b', { source: 'gisekibris', last_seen_at: iso(old - 3 * H) }), mk('c', { source: 'gisekibris', last_seen_at: iso(old - 19 * H) })]
  assert.equal(offFeedIds(ev).size, 0)
  assert.equal(baseSet(ev, { now, adult: true }).length, 3)
})
ok('ended events are not in the base set', () => {
  const ev = [mk('live'), mk('over', { start_date: iso(now.getTime() - 3 * D), end_date: iso(now.getTime() - 2 * D) })]
  assert.deepEqual(baseSet(ev, { now, adult: true }).map(e => e.id), ['live'])
})

// ── Popüler ──
const loadWith = (table, calls = []) => loadGoingCounts(table.ids, async chunk => { calls.push(chunk.length); if (table.fail) return { data: null, error: { message: 'x' } }; return { data: chunk.filter(id => table.counts[id] != null).map(id => ({ event_id: id, n: table.counts[id] })), error: null } })
{
  const base = ['a', 'b', 'c', 'd'].map(id => mk(id))
  const two = new Map([['a', 5], ['b', 3]]), three = new Map([['a', 5], ['b', 3], ['c', 9]])
  assert.equal(popularAvailable(base, two), false)
  assert.equal(popularAvailable(base, three), true)
  assert.equal(popularAvailable(base, null), false)
  assert.deepEqual(popularCandidates(base, three).map(e => e.id), ['a', 'b', 'c'])
  n++; console.log('ok  popular: 2 events with a count = hidden, 3 = shown, unknown = hidden')
}
ok('order: highest count first, ties by start date (then id)', () => {
  const t0 = now.getTime()
  const ev = [mk('late', { start_date: iso(t0 + 5 * D) }), mk('early', { start_date: iso(t0 + 1 * D) }), mk('top', { start_date: iso(t0 + 9 * D) }), mk('mid', { start_date: iso(t0 + 3 * D) })]
  const counts = new Map([['late', 4], ['early', 4], ['top', 12], ['mid', 4]])
  assert.deepEqual(orderPopular(ev, counts).map(e => e.id), ['top', 'early', 'mid', 'late'])
})
{
  const ids = Array.from({ length: 201 }, (_, i) => `id${i}`)
  const calls = []
  const counts = await loadWith({ ids, counts: { id0: 3, id200: 7, id5: 2 } }, calls)
  ok('201 ids go out in chunks of 200 + 1 and nothing is lost', () => {
    assert.deepEqual(calls, [200, 1]); assert.equal(COUNT_CHUNK, 200)
    assert.deepEqual(chunkIds(ids).map(c => c.length), [200, 1]); assert.deepEqual(chunkIds(ids.slice(0, 200)).map(c => c.length), [200]); assert.deepEqual(chunkIds([]), [])
    assert.equal(counts.get('id200'), 7); assert.equal(counts.get('id0'), 3)
  })
  ok('a count below 3 is ignored even if it comes back', () => { assert.equal(counts.has('id5'), false) })
  const failed = await loadWith({ ids, counts: {}, fail: true })
  const thrown = await loadGoingCounts(['x'], async () => { throw new Error('offline') })
  ok('an rpc error (or a throw) = no counts = the view hidden, never an error', () => { assert.equal(failed, null); assert.equal(thrown, null); assert.equal(popularAvailable([mk('a')], failed), false) })
}

// ── Yeni eklenenler ──
const created = d => iso(now.getTime() - d * D)
ok('14-day edge: exactly 14 days is new, 14 days and a second is not', () => {
  const edge = now.getTime() - 14 * D
  assert.equal(newAvailable([mk('a', { created_at: iso(edge) })], now), true)
  assert.equal(newAvailable([mk('a', { created_at: iso(edge - 1000) })], now), false)
  assert.equal(newAvailable([mk('a', { created_at: 'x' }), mk('b', { created_at: null })], now), false)
})
ok('an old show with a new date comes back, with all its dates', () => {
  const t0 = now.getTime()
  const ev = [
    mk('old1', { title: 'Jazz Night', location: 'Pera, Girne', created_at: created(60), start_date: iso(t0 + 1 * D) }),
    mk('old2', { title: 'Jazz Night', location: 'Pera, Girne', created_at: created(60), start_date: iso(t0 + 8 * D) }),
    mk('new3', { title: 'jazz  night', location: 'Pera,  Girne', created_at: created(2), start_date: iso(t0 + 15 * D) }),   // folded: same show
    mk('other', { title: 'Rock', location: 'Club, Girne', created_at: created(40) }),
  ]
  const idx = newShows(ev, now)
  assert.deepEqual(newCandidates(ev, idx).map(e => e.id), ['old1', 'old2', 'new3'])
  const cards = groupNew(newCandidates(ev, idx), idx)
  assert.equal(cards.length, 1)
  assert.deepEqual([cards[0].event.id, cards[0].more], ['old1', 2])      // the soonest date, "+2"
})
ok('same title in another place is another show', () => {
  const ev = [mk('a', { title: 'Jazz', location: 'Pera, Girne', created_at: created(1) }), mk('b', { title: 'Jazz', location: 'Dome, Girne', created_at: created(50) })]
  assert.deepEqual(newCandidates(ev, newShows(ev, now)).map(e => e.id), ['a'])
})
ok('filter first, then group: the card is the soonest MATCHING date and "+n" counts only matching dates', () => {
  const t0 = now.getTime()
  const ev = [mk('s1', { title: 'Show', location: 'Hall, Girne', created_at: created(1), start_date: iso(t0 + 1 * D) }),
    mk('s2', { title: 'Show', location: 'Hall, Girne', created_at: created(1), start_date: iso(t0 + 2 * D) }),
    mk('s3', { title: 'Show', location: 'Hall, Girne', created_at: created(1), start_date: iso(t0 + 3 * D) })]
  const idx = newShows(ev, now)
  const all = groupNew(newCandidates(ev, idx), idx)
  assert.deepEqual([all[0].event.id, all[0].more], ['s1', 2])
  const filtered = groupNew(newCandidates(ev, idx).filter(e => e.id !== 's1'), idx)      // e.g. a date filter dropped the first date
  assert.deepEqual([filtered[0].event.id, filtered[0].more], ['s2', 1])
  const one = groupNew(newCandidates(ev, idx).filter(e => e.id === 's3'), idx)
  assert.deepEqual([one[0].event.id, one[0].more], ['s3', 0])                              // no tag
  assert.deepEqual(groupNew([], idx), [])                                                   // every date filtered out: no card
  // search narrows the same way
  const searched = searchEvents(newCandidates(ev, idx), 'zzz', () => null, 'English')
  assert.deepEqual(groupNew(searched, idx), [])
})
ok('shows are ordered by their newest created_at, ties by start date', () => {
  const t0 = now.getTime()
  const ev = [mk('x', { title: 'X', created_at: created(5), start_date: iso(t0 + 9 * D) }), mk('y', { title: 'Y', created_at: created(1) }), mk('z', { title: 'Z', created_at: created(5), start_date: iso(t0 + 2 * D) })]
  const idx = newShows(ev, now)
  assert.deepEqual(groupNew(newCandidates(ev, idx), idx).map(c => c.event.id), ['y', 'z', 'x'])
})

// ── the row ──
ok('views are list-driven, Tümü first; fewer than two = no row; an unavailable open view falls back to Tümü', () => {
  assert.deepEqual(availableViews({ popular: false, fresh: false }), ['all'])
  assert.deepEqual(availableViews({ popular: true, fresh: false }), ['all', 'popular'])
  assert.deepEqual(availableViews({ popular: true, fresh: true }), ['all', 'popular', 'new'])
  assert.equal(effectiveView('popular', ['all', 'new']), 'all')
  assert.equal(effectiveView('new', ['all', 'new']), 'new')
  assert.equal(effectiveView('all', ['all']), 'all')
})
ok('availability does not depend on filters: it reads the base set only', () => {
  const ev = [mk('a', { created_at: created(1) })]
  const base = baseSet(ev, { now, adult: false })
  assert.equal(newAvailable(base, now), true)
  assert.equal(newAvailable(baseSet([mk('n', { category: 'nightlife', created_at: created(1) })], { now, adult: false }), now), false)   // nightlife-only: hidden for a non-adult
})

ok('the screen step: view, then filters, then order or grouping; İlçe numbers follow the open view', () => {
  const old = iso(now.getTime() - 40 * D), fresh = iso(now.getTime() - D), at = d => ({ start_date: iso(now.getTime() + d * D), end_date: iso(now.getTime() + d * D + H) })
  const ev = [mk('s1', { title: 'S', location: 'H, Girne', created_at: old, ...at(1) }), mk('s2', { title: 'S', location: 'H, Girne', created_at: fresh, ...at(5) }),
    mk('s3', { title: 'S', location: 'H, Girne', created_at: old, ...at(6) }), mk('p1', { location: 'P, Girne', ...at(2) }), mk('p2', { location: 'P, Lefke', ...at(3) }), mk('p3', { location: 'Q, Lefke', ...at(4) })]
  const region = e => (e.location.endsWith('Girne') ? 'kyrenia' : 'lefke')
  const base = baseSet(ev, { now }), idx = newShows(base, now), counts = new Map([['p1', 3], ['p2', 9], ['p3', 5]])
  const run = o => composeView({ searched: ev, base, idx, counts, categoryOk: () => true, dateOk: () => true, regionOf: region, isFree: e => e.id === 'p2', ...o })
  const ids = r => r.filtered.map(e => e.id)
  assert.deepEqual(ids(run({})), ev.map(e => e.id))                              // Tümü: same events, same order
  assert.deepEqual(run({}).districtCounts, { kyrenia: 4, lefke: 2 })
  assert.deepEqual(ids(run({ view: 'popular' })), ['p2', 'p3', 'p1'])
  assert.deepEqual(run({ view: 'popular' }).districtCounts, { kyrenia: 1, lefke: 2 })
  assert.deepEqual(ids(run({ view: 'new' })), ['s1']); assert.deepEqual(run({ view: 'new' }).datesById, { s1: ['s1', 's2', 's3'] })   // the "+2 tarih" list: every date, soonest first
  assert.deepEqual(run({ view: 'new' }).districtCounts, { kyrenia: 1 })
  const later = run({ view: 'new', dateOk: e => e.id !== 's1' })                 // s1 filtered out: the card is the soonest date left
  assert.deepEqual(ids(later), ['s2']); assert.deepEqual(later.datesById, { s2: ['s2', 's3'] })
  assert.deepEqual(ids(run({ view: 'popular', searched: ev.filter(e => e.id !== 'p2') })), ['p3', 'p1'])
  assert.deepEqual(ids(run({ district: 'lefke' })), ['p2', 'p3']); assert.deepEqual(run({ district: 'lefke' }).districtCounts, { kyrenia: 4, lefke: 2 })
  assert.deepEqual(ids(run({ freeOnly: true })), ['p2']); assert.deepEqual(run({ freeOnly: true }).districtCounts, { lefke: 1 })
  assert.equal(run({ view: 'popular' }).datesById, null); assert.equal(run({}).datesById, null)
  // the date list obeys the view's rules: an ended date, one gone from the feed and (for a non-adult) nightlife are not in it
  const g = (id, d, o = {}) => mk(id, { title: 'R', location: 'R, Girne', created_at: fresh, source: 'gisekibris', last_seen_at: iso(now.getTime()), ...at(d), ...o })
  const rules = [g('r1', 1), g('r2', 2), g('over', -1), g('gone', 3, { last_seen_at: iso(now.getTime() - 21 * H) }), g('night', 4, { category: 'nightlife' })]
  const list = adult => { const b = baseSet(rules, { now, adult }); return run({ view: 'new', searched: rules, base: b, idx: newShows(b, now) }).datesById }
  assert.deepEqual(openDateIds({ r2: ['r2', 'r3'] }, ['r1', 'r2', 'r3']), ['r2', 'r3'])   // first date over: the open list keeps the rest
  assert.deepEqual(openDateIds({ x1: ['x1', 'x2'] }, ['r1', 'r2']), []); assert.deepEqual(openDateIds(null, ['r1']), []); assert.deepEqual(openDateIds({ r1: ['r1', 'r2'] }, null), [])
  assert.deepEqual(list(false), { r1: ['r1', 'r2'] }); assert.deepEqual(list(true), { r1: ['r1', 'r2', 'night'] })
  assert.equal(run({ view: 'new' }).freeAvailable, false); assert.equal(run({}).freeAvailable, true)
})

ok('wiring: App passes the real 18+ answer, the base set comes from the loaded events (not the search), the list uses the open view', () => {
  const app = readFileSync(new URL('../App.js', import.meta.url), 'utf8'), scr = readFileSync(new URL('../screens/EventsScreen.js', import.meta.url), 'utf8')
  assert.equal(app.split('adult={viewerIsAdult(session, profileUid, profile?.date_of_birth, isAdultForOrder)}').length, 2)
  assert.equal(scr.split('baseSet(events, { now, adult, gisehide: EVENTS_GISE_HIDE_LIVE })').length, 2)
  assert.equal(scr.split('searched, view: activeView, base, counts: goingCounts, idx: newIdx').length, 2)
  assert.equal(scr.split('<EventDatesSheet dates={openDates}').length, 2); assert.equal(scr.split('openDateIds(datesById, datesOf).map(').length, 2); assert.equal(scr.split('if (datesGone) setDatesOf(null)').length, 2)   // the list shows only composeView's dates
  assert.equal(scr.split("<RemoteImage key={more > 0 ? 'tall' : 'base'}").length, 2)   // a resized poster goes blank on Android
  const sheet = readFileSync(new URL('../components/events/EventDatesSheet.js', import.meta.url), 'utf8')
  for (const [file, pin] of [
    [scr, "<EventCard event={item} lang={lang} onPress={() => onOpenEvent?.(item)}"],
    [scr, "onDates={() => setDatesOf(datesById?.[item.id] ?? null)}"],
    [scr, "onPick={e => { setDatesOf(null); onOpenEvent?.(e) }}"],
    [scr, "if (e.nativeEvent.actionName === 'dates') onDates()"],
    [scr, "{EVENTS_VIEWS && (\n      <EventDatesSheet"],
    [sheet, "onPress={() => open && onPick(e)}"],
  ]) assert.equal(file.split(pin).length, 2, pin)   // card tap, tag tap, pick closes the list, screen-reader action, flag gate, closing sheet
  assert.equal(scr.split('fetchCounts = EVENTS_VIEWS ? ids => loadGoingCounts(ids, chunk => supabase.rpc(').length, 2)   // and no test counts left behind
})

ok('Events 2C: gisehide (EVENTS_GISE_HIDE_LIVE) — leaving the feed hides nothing; off = exactly the 20 h rule', () => {
  const ev = [mk('fresh', { source: 'gisekibris', last_seen_at: iso(now.getTime()) }), mk('gone', { source: 'gisekibris', last_seen_at: iso(now.getTime() - 20 * 3600e3 - 1000) })]
  assert.deepEqual([...offFeedIds(ev)], ['gone'])
  assert.deepEqual([...offFeedIds(ev, { gisehide: false })], ['gone'])
  assert.equal(offFeedIds(ev, { gisehide: true }).size, 0)
  assert.deepEqual(baseSet(ev, { now, adult: true }).map(e => e.id), ['fresh'])
  assert.deepEqual(baseSet(ev, { now, adult: true, gisehide: false }).map(e => e.id), ['fresh'])
  assert.deepEqual(baseSet(ev, { now, adult: true, gisehide: true }).map(e => e.id), ['fresh', 'gone'])
})

console.log(`\nevent views: OK (${n} checks)`)
