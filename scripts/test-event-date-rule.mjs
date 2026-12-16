// Events 1A: the 05:00 date rule (utils/eventVisibility.js dateWindows / eventInDate) and its use by the Keşfet map.
//   node scripts/test-event-date-rule.mjs                      (run it under several phone timezones, e.g. TZ=America/New_York)
// The Intl.DateTimeFormat constructions are counted from before the modules load (the count is printed below).
let formatters = 0
const RealDTF = Intl.DateTimeFormat
Intl.DateTimeFormat = new Proxy(RealDTF, { construct(target, args, nt) { formatters++; return Reflect.construct(target, args, nt) } })
const { dateWindows, eventInDate, eventInWindows, isOwnDayEvent, dateRange, eventOverlaps, isEventOver, tonightEnd, nextDateBoundary, wayOutDateFilter, keepIfSame, sameList, msToNextMinute } = await import('../utils/eventVisibility.js')
const { eventsInRange, eventRangeCounts, eventChipCount, shouldReframe, liveVenueKey, venueGroups, MAP_EVENT_RANGES_SOCIAL } = await import('../constants/mapEvents.js')
const { nearNow } = await import('../constants/nearNow.js')
const { isFreeEvent } = await import('../utils/eventSearch.js')

let bad = 0
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) bad++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `\n     got  ${JSON.stringify(got)}\n     want ${JSON.stringify(want)}`}`)
}
const wins = (key, nowIso, picked = null) => (dateWindows(key, picked, new Date(nowIso)) || []).map(w => [w.from.toISOString(), w.to.toISOString()])
console.log(`phone timezone: ${process.env.TZ || '(system)'}  offset now ${new Date().getTimezoneOffset()} min`)

// Winter, Cyprus = UTC+2. Dec 2026: Fri 18, Sat 19, Sun 20, Mon 21; Jan 1 2027 is a Friday.
t('Fri 23:00: Bugün = Fri 00:00 to Sat 05:00', wins('today', '2026-12-18T21:00:00Z'), [['2026-12-17T22:00:00.000Z', '2026-12-19T03:00:00.000Z']])
t('Sat 02:00: Bugün = rest of Fri night + Sat + Sat night to Sun 05:00', wins('today', '2026-12-19T00:00:00Z'), [['2026-12-18T22:00:00.000Z', '2026-12-20T03:00:00.000Z']])
t('Sun 02:00: Bu hafta sonu = Sun 00:00 to Mon 05:00, one window', wins('weekend', '2026-12-20T00:00:00Z'), [['2026-12-19T22:00:00.000Z', '2026-12-21T03:00:00.000Z']])
t('Mon 02:00: Bu hafta sonu = TWO windows (Sunday night tail, then the coming Sat-Sun)', wins('weekend', '2026-12-21T00:00:00Z'),
  [['2026-12-20T22:00:00.000Z', '2026-12-21T03:00:00.000Z'], ['2026-12-25T22:00:00.000Z', '2026-12-28T03:00:00.000Z']])
t('Mon 06:00: Bu hafta sonu is one window again', wins('weekend', '2026-12-21T04:00:00Z'), [['2026-12-25T22:00:00.000Z', '2026-12-28T03:00:00.000Z']])
t('Wed: Bu hafta sonu = Sat 00:00 to Mon 05:00', wins('weekend', '2026-12-16T10:00:00Z'), [['2026-12-18T22:00:00.000Z', '2026-12-21T03:00:00.000Z']])
t('Mon 02:00: Bu hafta = Mon 00:00 to next Mon 05:00', wins('week', '2026-12-21T00:00:00Z'), [['2026-12-20T22:00:00.000Z', '2026-12-28T03:00:00.000Z']])
t('Sun 14:00: Bu hafta = Sun 00:00 to Mon 05:00', wins('week', '2026-12-20T12:00:00Z'), [['2026-12-19T22:00:00.000Z', '2026-12-21T03:00:00.000Z']])
t('the 1st at 02:00: Bu ay = 1 Jan 00:00 to 1 Feb 05:00', wins('month', '2027-01-01T00:00:00Z'), [['2026-12-31T22:00:00.000Z', '2027-02-01T03:00:00.000Z']])
t('Dec 16: Bu ay runs to 1 Jan 05:00', wins('month', '2026-12-16T10:00:00Z'), [['2026-12-15T22:00:00.000Z', '2027-01-01T03:00:00.000Z']])
t('picked Sat 19 Dec (phone-local day): Sat 00:00 to Sun 05:00', wins('picked', '2026-12-16T10:00:00Z', new Date(2026, 11, 19, 12)), [['2026-12-18T22:00:00.000Z', '2026-12-20T03:00:00.000Z']])
t('picking today = Bugün', wins('picked', '2026-12-16T10:00:00Z', new Date(2026, 11, 16, 12)), wins('today', '2026-12-16T10:00:00Z'))
t('Bu akşam at 23:00 = now to next 05:00', wins('tonight', '2026-12-18T21:00:00Z'), [['2026-12-18T21:00:00.000Z', '2026-12-19T03:00:00.000Z']])
t('Bu akşam at 02:00 = the rest of this night', wins('tonight', '2026-12-19T00:00:00Z'), [['2026-12-19T00:00:00.000Z', '2026-12-19T03:00:00.000Z']])
t('no filter / unknown key: no windows', dateWindows('all', null, new Date('2026-12-16T10:00:00Z')), null)

// Clock changes. Spring: Sun 29 Mar 2026 03:00 -> 04:00 (01:00Z). Autumn: Sun 25 Oct 2026 04:00 -> 03:00 (01:00Z).
t('spring: Bugün on Sat 28 Mar ends Sun 05:00 at +03:00 (02:00Z)', wins('today', '2026-03-28T10:00:00Z'), [['2026-03-27T22:00:00.000Z', '2026-03-29T02:00:00.000Z']])
t('spring: Bugün on Sun 29 Mar starts 00:00 at +02:00 (Sat 22:00Z), ends Mon 05:00 at +03:00', wins('today', '2026-03-29T10:00:00Z'), [['2026-03-28T22:00:00.000Z', '2026-03-30T02:00:00.000Z']])
t('spring: Bu ay on 10 Mar ends 1 Apr 05:00 at +03:00', wins('month', '2026-03-10T10:00:00Z'), [['2026-03-09T22:00:00.000Z', '2026-04-01T02:00:00.000Z']])
t('autumn: Bugün on Sat 24 Oct ends Sun 05:00 at +02:00 (03:00Z)', wins('today', '2026-10-24T09:00:00Z'), [['2026-10-23T21:00:00.000Z', '2026-10-25T03:00:00.000Z']])
t('autumn: Bugün on Sun 25 Oct starts 00:00 at +03:00, ends Mon 05:00 at +02:00', wins('today', '2026-10-25T10:00:00Z'), [['2026-10-24T21:00:00.000Z', '2026-10-26T03:00:00.000Z']])
t('autumn: Bu hafta sonu on Fri 23 Oct = Sat 00:00 (+03:00) to Mon 05:00 (+02:00)', wins('weekend', '2026-10-23T09:00:00Z'), [['2026-10-23T21:00:00.000Z', '2026-10-26T03:00:00.000Z']])
t('autumn: Bu ay on 12 Oct ends 1 Nov 05:00 at +02:00', wins('month', '2026-10-12T09:00:00Z'), [['2026-10-11T21:00:00.000Z', '2026-11-01T03:00:00.000Z']])
// Events around the autumn change: Sun 25 Oct 04:30 local (+02:00 after the change) = 02:30Z is in Sat's Bugün; 05:00 local (03:00Z) is not.
const A = (start, end = null, category = 'music') => ({ start_date: start, end_date: end, category })
const satNow = new Date('2026-10-24T09:00:00Z')
t('autumn: Sun 04:30 is in Saturday\'s Bugün', eventInDate(A('2026-10-25T02:30:00Z', '2026-10-25T05:00:00Z'), 'today', null, satNow), true)
t('autumn: Sun 05:00 sharp is not', eventInDate(A('2026-10-25T03:00:00Z', '2026-10-25T05:00:00Z'), 'today', null, satNow), false)
const springNow = new Date('2026-03-28T10:00:00Z')
t('spring: Sun 04:59 local (01:59Z, +03:00) is in Saturday\'s Bugün', eventInDate(A('2026-03-29T01:59:00Z', '2026-03-29T05:00:00Z'), 'today', null, springNow), true)
t('spring: Sun 05:00 local (02:00Z) is not', eventInDate(A('2026-03-29T02:00:00Z', '2026-03-29T05:00:00Z'), 'today', null, springNow), false)

// Event rules (winter). Fri 18 Dec, now Fri 20:00 local (18:00Z).
const friNow = new Date('2026-12-18T18:00:00Z')
const fri = new Date(2026, 11, 18, 12), sat = new Date(2026, 11, 19, 12)
const show1am = A('2026-12-18T23:00:00Z', '2026-12-19T01:00:00Z', 'nightlife')           // Sat 01:00 - 03:00 local
t('Sat 01:00 show is under Friday (picked)', eventInDate(show1am, 'picked', fri, friNow), true)
t('Sat 01:00 show is under Saturday (picked)', eventInDate(show1am, 'picked', sat, friNow), true)
t('Sat 01:00 show is in Bu akşam on Friday evening', eventInDate(show1am, 'tonight', null, friNow), true)
const festival = A('2026-12-18T22:00:00Z', '2026-12-19T21:59:00Z')                         // Sat 00:00 - 23:59 local
t('Sat all-day festival is NOT under Friday (picked)', eventInDate(festival, 'picked', fri, friNow), false)
t('Sat all-day festival is NOT in Friday\'s Bugün', eventInDate(festival, 'today', null, friNow), false)
t('Sat all-day festival is NOT in Bu akşam on Friday evening', eventInDate(festival, 'tonight', null, friNow), false)
t('Sat all-day festival is under Saturday (picked)', eventInDate(festival, 'picked', sat, friNow), true)
t('Sat all-day festival is in Bu hafta sonu', eventInDate(festival, 'weekend', null, friNow), true)
const satTwoAm = new Date('2026-12-19T00:00:00Z')
t('at Sat 02:00 the running festival is in Bu akşam and Bugün', [eventInDate(festival, 'tonight', null, satTwoAm), eventInDate(festival, 'today', null, satTwoAm)], [true, true])
const dateOnly = A('2026-12-18T22:00:00Z')                                                 // Sat 00:00, no end, no time known
t('date-only Sat event is NOT under Friday', eventInDate(dateOnly, 'picked', fri, friNow), false)
t('date-only Sat event is under Saturday', eventInDate(dateOnly, 'picked', sat, friNow), true)
t('00:00 nightlife with no end is a real 00:00 start: under Friday', eventInDate(A('2026-12-18T22:00:00Z', null, 'nightlife'), 'picked', fri, friNow), true)
t('00:00 start lasting 10 h is not own-day: under Friday', eventInDate(A('2026-12-18T22:00:00Z', '2026-12-19T08:00:00Z'), 'picked', fri, friNow), true)
t('00:00 start lasting exactly 12 h is not own-day (over 12 h only)', isOwnDayEvent(A('2026-12-18T22:00:00Z', '2026-12-19T10:00:00Z')), false)
t('own-day flag', [isOwnDayEvent(festival), isOwnDayEvent(dateOnly), isOwnDayEvent(A('2026-12-18T22:30:00Z')), isOwnDayEvent(A('x'))], [true, true, false, false])
t('04:59 show is under Friday', eventInDate(A('2026-12-19T02:59:00Z', '2026-12-19T04:00:00Z'), 'picked', fri, friNow), true)
const five = A('2026-12-19T03:00:00Z', '2026-12-19T06:00:00Z')                              // Sat 05:00 sharp
t('05:00 sharp belongs to the new day only', [eventInDate(five, 'picked', fri, friNow), eventInDate(five, 'picked', sat, friNow), eventInDate(five, 'tonight', null, friNow)], [false, true, false])
t('ended events are never in', eventInDate(A('2026-12-18T08:00:00Z', '2026-12-18T10:00:00Z'), 'today', null, friNow), false)
t('unreadable start is never in', eventInDate(A('x', null), 'today', null, friNow), false)
t('no filter keeps everything', eventInDate(A('2026-12-18T08:00:00Z', '2026-12-18T10:00:00Z'), 'all', null, friNow), true)
// Monday 02:00
const monNow = new Date('2026-12-21T00:00:00Z')
t('Mon 02:00 Bu hafta sonu: Sunday-night party (Sun 23:00 - Mon 04:00) is in', eventInDate(A('2026-12-20T21:00:00Z', '2026-12-21T02:00:00Z', 'nightlife'), 'weekend', null, monNow), true)
t('Mon 02:00 Bu hafta sonu: a Monday-only festival (00:00 - 20:00) is NOT', eventInDate(A('2026-12-20T22:00:00Z', '2026-12-21T18:00:00Z'), 'weekend', null, monNow), false)
t('Mon 02:00 Bu hafta sonu: next Saturday is in', eventInDate(A('2026-12-26T18:00:00Z', '2026-12-26T21:00:00Z'), 'weekend', null, monNow), true)
t('Mon 02:00 Bu hafta sonu: next Tuesday is not', eventInDate(A('2026-12-29T18:00:00Z', '2026-12-29T21:00:00Z'), 'weekend', null, monNow), false)
t('Mon 02:00 Bu hafta: the Monday festival is in', eventInDate(A('2026-12-20T22:00:00Z', '2026-12-21T18:00:00Z'), 'week', null, monNow), true)
t('Mon 02:00 Bu hafta: next Mon 04:00 is in, next Mon 05:00 is not',
  [eventInDate(A('2026-12-28T02:00:00Z', '2026-12-28T05:00:00Z'), 'week', null, monNow), eventInDate(A('2026-12-28T03:00:00Z', '2026-12-28T05:00:00Z'), 'week', null, monNow)], [true, false])
// the 1st at 02:00
const firstNow = new Date('2027-01-01T00:00:00Z')
t('1 Jan 02:00 Bu ay: Dec 31 night party is in, the New Year\'s Day festival is in', [
  eventInDate(A('2026-12-31T21:00:00Z', '2027-01-01T02:00:00Z', 'nightlife'), 'month', null, firstNow),
  eventInDate(A('2026-12-31T22:00:00Z', '2027-01-01T21:59:00Z'), 'month', null, firstNow)], [true, true])
t('1 Jan 02:00 Bu ay: a 1 Feb 04:00 show is in, 1 Feb 05:00 is not', [
  eventInDate(A('2027-02-01T02:00:00Z', '2027-02-01T05:00:00Z'), 'month', null, firstNow), eventInDate(A('2027-02-01T03:00:00Z', '2027-02-01T05:00:00Z'), 'month', null, firstNow)], [true, false])

// The Keşfet map uses the same matcher; with the switch off it is the old window.
const mk = (id, start, end, cat = 'music') => ({ id, start_date: start, end_date: end, category: cat, latitude: 35.1, longitude: 33.3 })
const mapEvents = [mk('a', '2026-12-18T23:00:00Z', '2026-12-19T01:00:00Z', 'nightlife'), mk('b', '2026-12-18T22:00:00Z', '2026-12-19T21:59:00Z'), mk('c', '2026-12-19T03:00:00Z', '2026-12-19T06:00:00Z')]
t('map, switch on, Fri evening, Bugün: the 01:00 show only', eventsInRange(mapEvents, 'today', friNow, true).map(e => e.id), ['a'])
t('map, switch on, Fri evening, Bu hafta sonu: all three', eventsInRange(mapEvents, 'weekend', friNow, true).map(e => e.id), ['b', 'a', 'c'].sort((x, y) => mapEvents.find(e => e.id === x).start_date < mapEvents.find(e => e.id === y).start_date ? -1 : 1))
const oldMap = (events, key, now) => { const range = dateRange(key, null, now); return events.filter(e => !isEventOver(e, now)).filter(e => !range || eventOverlaps(e, range.from, range.to)).sort((a, b) => new Date(a.start_date) - new Date(b.start_date)).map(e => e.id) }
{
  let same = 0, diff = 0
  for (const key of ['today', 'tonight', 'weekend', 'week']) for (let n = Date.parse('2026-12-16T00:00:00Z'); n < Date.parse('2026-12-24T00:00:00Z'); n += 3 * 3600000) {
    const now = new Date(n)
    const a = JSON.stringify(eventsInRange(mapEvents, key, now).map(e => e.id)), b = JSON.stringify(oldMap(mapEvents, key, now))
    a === b ? same++ : diff++
  }
  t(`map, switch off: the old window on ${same + diff} key/time pairs (both argument forms)`, diff, 0)
}

// 3: the way out of an empty result: this week when it has events, else everything upcoming
t('way out: an event this week -> week', wayOutDateFilter([A('2026-12-19T17:00:00Z', '2026-12-19T20:00:00Z')], new Date('2026-12-18T10:00:00Z')), 'week')
t('way out: nothing this week, one next month -> all', wayOutDateFilter([A('2027-02-10T17:00:00Z', '2027-02-10T20:00:00Z')], new Date('2026-12-18T10:00:00Z')), 'all')
t('way out: no events at all -> all (the screen then keeps the plain empty state)', wayOutDateFilter([], new Date('2026-12-18T10:00:00Z')), 'all')
t('way out: Mon 02:00, a Sunday-night show counts as this week', wayOutDateFilter([A('2026-12-20T21:00:00Z', '2026-12-21T02:00:00Z', 'nightlife')], new Date('2026-12-21T00:00:00Z')), 'week')

// 6: chip counts follow Ücretsiz (the strip's date chips and the top Etkinlikler chip read the same call)
const mk2 = (id, price) => ({ ...mk(id, '2026-12-19T17:00:00Z', '2026-12-19T20:00:00Z'), price_from: price })
const priced = [mk2('f1', 0), mk2('f2', 0), mk2('p', 90), mk2('u', null)]
const all6 = eventRangeCounts(priced, MAP_EVENT_RANGES_SOCIAL, friNow, true), free6 = eventRangeCounts(priced, MAP_EVENT_RANGES_SOCIAL, friNow, true, isFreeEvent)
t('chip counts: all / free for the weekend', [all6.weekend, free6.weekend], [4, 2])
t('top chip with Ücretsiz off reads the all count, on reads the free count', [eventChipCount(all6, free6, false, 'weekend'), eventChipCount(all6, free6, true, 'weekend')], [4, 2])
t('free count never counts an unknown price', free6.week, 2)

// 10: "Yakınımda şimdi" and Keşfet "this week" follow the same rule
const here = { latitude: 35.1, longitude: 33.3 }
const lateShow = mk('late', '2026-12-18T23:00:00Z', '2026-12-19T01:00:00Z', 'nightlife')     // Sat 01:00 local
const nn = (find, at) => nearNow({ pins: [], events: [lateShow], pos: here, now: at, find }).map(x => x.event.id)
t('near now, Fri 22:00, rule off: exactly the old window (the phone\'s clock; in Cyprus the Sat 01:00 show is not "today")', nn(false, new Date('2026-12-18T20:00:00Z')), eventsInRange([lateShow], 'today', new Date('2026-12-18T20:00:00Z'), false).map(e => e.id))
t('near now, Fri 22:00, rule on: it is', nn(true, new Date('2026-12-18T20:00:00Z')), ['late'])
t('near now with the switch left out = the old call', JSON.stringify(nearNow({ pins: [], events: [lateShow], pos: here, now: new Date('2026-12-18T20:00:00Z') })), JSON.stringify(nearNow({ pins: [], events: [lateShow], pos: here, now: new Date('2026-12-18T20:00:00Z'), find: false })))
t('this week (Keşfet row) at Sun 02:00: a show that ended at 01:00 is gone, one running to 03:30 still counts when the rule is on',
  [eventsInRange([mk('s1', '2026-12-19T20:00:00Z', '2026-12-19T23:00:00Z')], 'week', new Date('2026-12-20T00:00:00Z'), true).length,
   eventsInRange([mk('s2', '2026-12-19T23:30:00Z', '2026-12-20T01:30:00Z')], 'week', new Date('2026-12-20T00:00:00Z'), true).length], [0, 1])

// 11: an own-day event with no end time is on its own Cyprus day only
const satDateOnly = A('2026-12-18T22:00:00Z')                                                 // Sat 00:00, date-only
const sunNow = new Date('2026-12-19T22:30:00Z')                                                // Sun 00:30
t('date-only Sat event is not under Sunday (Bugün at Sun 00:30)', eventInDate(satDateOnly, 'today', null, sunNow), false)
t('...but is still under Saturday', eventInDate(satDateOnly, 'picked', sat, new Date('2026-12-19T10:00:00Z')), true)
t('...and still in the list until 06:00 Sunday (listing is as on main): Sat 12:00 is under Bugün', eventInDate(satDateOnly, 'today', null, new Date('2026-12-19T10:00:00Z')), true)
t('an own-day event WITH an end keeps its end: Sat 00:00 to Sun 23:59 is under Sunday', eventInDate(A('2026-12-18T22:00:00Z', '2026-12-20T21:59:00Z'), 'picked', new Date(2026, 11, 20, 12), friNow), true)

// 5: the next 00:00 / 05:00 Cyprus boundary
const nb = iso => nextDateBoundary(new Date(iso)).toISOString()
t('boundary: Fri 23:00 -> Sat 00:00', nb('2026-12-18T21:00:00Z'), '2026-12-18T22:00:00.000Z')
t('boundary: Sat 00:00 sharp -> Sat 05:00 (strictly later)', nb('2026-12-18T22:00:00Z'), '2026-12-19T03:00:00.000Z')
t('boundary: Sat 02:00 -> Sat 05:00', nb('2026-12-19T00:00:00Z'), '2026-12-19T03:00:00.000Z')
t('boundary: Sat 05:00 sharp -> Sun 00:00', nb('2026-12-19T03:00:00Z'), '2026-12-19T22:00:00.000Z')
t('boundary: Sat 12:00 -> Sun 00:00', nb('2026-12-19T10:00:00Z'), '2026-12-19T22:00:00.000Z')
t('boundary spring: Sat 28 Mar 23:00 (+02:00) -> Sun 00:00 (+02:00)', nb('2026-03-28T21:00:00Z'), '2026-03-28T22:00:00.000Z')
t('boundary spring: Sun 29 Mar 00:00 -> Sun 05:00 at +03:00 (02:00Z)', nb('2026-03-28T22:00:00Z'), '2026-03-29T02:00:00.000Z')
t('boundary spring: Sun 29 Mar 12:00 (+03:00) -> Mon 00:00 at +03:00', nb('2026-03-29T09:00:00Z'), '2026-03-29T21:00:00.000Z')
t('boundary autumn: Sat 24 Oct 23:30 (+03:00) -> Sun 00:00 at +03:00', nb('2026-10-24T20:30:00Z'), '2026-10-24T21:00:00.000Z')
t('boundary autumn: Sun 25 Oct 00:00 -> Sun 05:00 at +02:00 (03:00Z)', nb('2026-10-24T21:00:00Z'), '2026-10-25T03:00:00.000Z')
t('boundary autumn: Sun 25 Oct 12:00 (+02:00) -> Mon 00:00 at +02:00', nb('2026-10-25T10:00:00Z'), '2026-10-25T22:00:00.000Z')
{
  // every boundary is a real Cyprus 00:00 or 05:00, and nothing between consecutive boundaries is skipped, across a year
  let at = new Date('2026-01-01T12:00:00Z'), count = 0, bad2 = 0
  const fmt = new RealDTF('en-GB', { timeZone: 'Europe/Nicosia', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  while (at < new Date('2027-01-01T00:00:00Z')) {
    const next = nextDateBoundary(at)
    const hhmm = fmt.format(next)
    if (!(hhmm === '00:00' || hhmm === '05:00') || next <= at || next - at > 24 * 3600000) bad2++
    at = next; count++
  }
  t(`boundary sweep over 2026: ${count} boundaries, all 00:00 or 05:00 Cyprus time, none skipped`, bad2, 0)
}

// 4: Intl.DateTimeFormat constructions for one render pass of 56 events (counts + the list filter for 6 choices)
{
  const evs = Array.from({ length: 56 }, (_, i) => A(new Date(Date.parse('2026-12-18T10:00:00Z') + i * 5 * 3600000).toISOString(), i % 3 ? null : new Date(Date.parse('2026-12-18T12:00:00Z') + i * 5 * 3600000).toISOString(), i % 5 ? 'music' : 'nightlife'))
  const before = formatters
  for (const key of ['today', 'tonight', 'weekend', 'week', 'month', 'picked']) { const w = dateWindows(key, sat, friNow); evs.forEach(e => eventInWindows(e, w, friNow)) }
  console.log(`Intl.DateTimeFormat constructions: ${formatters - before} in one pass (56 events x 6 choices); ${formatters} since the modules loaded`)
  t('no formatter built per event or per call', formatters - before, 0)
}

// A: "Yakınımda şimdi" passes the switch only; `now` stays the real current time, so opening hours are judged on today's clock
{
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(new URL('../screens/ExploreMapScreen.js', import.meta.url), 'utf8')
  const call = src.split('\n').find(l => l.includes('nearNow({'))
  t('map: the nearNow call passes the switch and no `now`', [/find: true/.test(call), /now:/.test(call)], [true, false])
}

// B: the minute tick. It lands on the minute (so on the 00:00 / 05:00 boundaries), and while the visible events are the same it
// hands back the SAME array, so the list, the folded search texts and the map markers are not rebuilt or redrawn.
{
  t('tick lands just after the minute', [msToNextMinute(0), msToNextMinute(59999), msToNextMinute(30000)], [60250, 251, 30250])
  const evs = Array.from({ length: 56 }, (_, i) => A(new Date(Date.parse('2026-12-18T08:00:00Z') + i * 40 * 60000).toISOString(), new Date(Date.parse('2026-12-18T09:30:00Z') + i * 40 * 60000).toISOString()))
  let live = null, changes = 0, ticks = 0
  const visible = new Map()
  for (let n = Date.parse('2026-12-18T08:00:00Z'); n < Date.parse('2026-12-19T12:00:00Z'); n += 60000) {
    const nowT = new Date(n)
    const next = evs.filter(e => !isEventOver(e, nowT))
    const kept = keepIfSame(live, next)
    ticks++
    if (kept !== live) changes++
    live = kept
    visible.set(live.length, true)
  }
  // an event leaves the list when it ends, so the array changes once per leaving event (56) plus the first fill; never per tick
  t(`minute ticks over 28 h (${ticks}): the list array changed only when an event left`, changes <= evs.length + 1 && changes < ticks / 10, true)
  const steady = evs.filter(e => !isEventOver(e, new Date('2026-12-18T09:00:00Z')))
  t('same events -> the previous array is kept (identity)', keepIfSame(steady, steady.slice()) === steady, true)
  t('one fewer event -> the new array', keepIfSame(steady, steady.slice(1)) !== steady, true)
  t('same ids but a reloaded object -> the new array (content may have changed)', keepIfSame(steady, steady.map(e => ({ ...e }))) !== steady, true)
  t('sameList order matters', sameList([evs[0], evs[1]], [evs[1], evs[0]]), false)
}

// E: the camera re-frames on entry, a date or Ücretsiz change, or newly loaded events - never on the clock's tick
{
  const rows = [mk('a', '2026-12-19T17:00:00Z', '2026-12-19T20:00:00Z')]
  const cur = { eventRange: 'week', eventFree: false, rows }
  t('reframe: on entry', shouldReframe(null, cur), true)
  t('reframe: a minute tick (same rows, same range) does not', shouldReframe(cur, { ...cur }), false)
  t('reframe: a date change does', shouldReframe(cur, { ...cur, eventRange: 'today' }), true)
  t('reframe: an Ücretsiz change does', shouldReframe(cur, { ...cur, eventFree: true }), true)
  t('reframe: newly loaded events do', shouldReframe(cur, { ...cur, rows: rows.slice() }), true)
}

// F: the selected venue goes when its last event has ended
{
  const venueEvents = [mk('v1', '2026-12-18T10:00:00Z', '2026-12-18T20:00:00Z'), mk('v2', '2026-12-18T10:00:00Z', '2026-12-19T20:00:00Z')]
  venueEvents[1].latitude = 35.2
  const key = venueGroups([venueEvents[0]])[0].key
  const at = iso => venueGroups(eventsInRange(venueEvents, 'week', new Date(iso), true))
  t('selected venue stays while it has an event', liveVenueKey(key, at('2026-12-18T18:00:00Z')), key)
  t('selected venue is cleared when its last event has ended', liveVenueKey(key, at('2026-12-18T20:01:00Z')), null)
  t('no selection stays none', liveVenueKey(null, at('2026-12-18T18:00:00Z')), null)
}

// Everything the old rule shows is still shown, except what the rules explain. Run under Europe/Nicosia (the old rule used the
// phone's clock, so only there are the two comparable); under other phone timezones the count of old-only cases is printed.
{
  const durations = [null, 3, 13, 30, 80].map(h => (h == null ? null : h * 3600000))
  const events = []
  for (let s = Date.parse('2026-12-13T00:00:00Z'); s < Date.parse('2026-12-25T00:00:00Z'); s += 3600000) for (const cat of ['music', 'nightlife']) for (const d of durations)
    events.push({ start_date: new Date(s).toISOString(), end_date: d == null ? null : new Date(s + d).toISOString(), category: cat })
  // openings on each of six days: 23:00, 02:00, 04:30 and 12:00 Cyprus time (Fri 23:00, Sat 02:00, Sun 02:00, Mon 02:00 among them)
  const nows = []
  for (let day = 17; day <= 22; day++) for (const hhmm of ['00:00', '02:30', '10:00', '21:00']) nows.push(new Date(`2026-12-${day}T${hhmm}:00Z`))
  const picks = [new Date(2026, 11, 19, 12), new Date(2026, 11, 20, 12), new Date(2026, 11, 21, 12)]
  let checked = 0, oldShown = 0, oldOnly = { own: 0, five: 0, other: 0 }, newOnly = 0
  const printed = []
  for (const now of nows) for (const key of ['today', 'tonight', 'weekend', 'week', 'month', 'picked']) for (const pick of key === 'picked' ? picks : [null]) {
    const range = dateRange(key, pick, now), windows = dateWindows(key, pick, now)
    for (const e of events) {
      checked++
      const was = !isEventOver(e, now) && eventOverlaps(e, range.from, range.to)
      const is = eventInWindows(e, windows, now)
      if (was) oldShown++
      if (!was && is) newOnly++
      if (was && !is) {
        const s = new Date(e.start_date).getTime()
        // own-day: only Bu akşam ever showed such an event under the evening before (the other old windows ended at 23:59)
        const why = isOwnDayEvent(e) && ((key === 'tonight' && s >= windows[0].dayEnd.getTime()) || !e.end_date) ? 'own' : windows.some(w => w.to.getTime() === s) ? 'five' : 'other'
        oldOnly[why]++
        if (why !== 'own' && printed.filter(l => l.endsWith(why)).length < 2) printed.push(`${key} now=${now.toISOString()} start=${e.start_date} end=${e.end_date} -> ${why}`)
      }
    }
  }
  console.log(`superset sweep: ${checked} event/opening/choice triples, old rule showed ${oldShown}, new-only ${newOnly}, old-only: own-day ${oldOnly.own}, exactly-05:00 ${oldOnly.five}, other ${oldOnly.other}`)
  printed.forEach(l => console.log('     old-only: ' + l))
  const nicosia = Intl.DateTimeFormat().resolvedOptions().timeZone === 'Europe/Nicosia'
  t(nicosia ? 'superset: nothing the old rule shows is lost except own-day / exactly-05:00' : 'superset (phone not in Cyprus: old-only "other" cases are the phone-clock difference, informational)', nicosia ? oldOnly.other : 0, 0)
}

if (bad) { console.log(`\n${bad} FAILED`); process.exit(1) }
console.log('\nevent date rule: OK')
