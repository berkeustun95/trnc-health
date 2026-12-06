import { assertEquals } from 'https://deno.land/std@0.177.0/testing/asserts.ts'
import {
  addDays, dayBeforeSlot, eveningDate, hhmm, offSale, offSaleCapped, plan, threeHoursStartRange, zonedInstant,
  type EventRow, type GoingRow,
} from './window.ts'

const iso = (d: Date | null) => d ? d.toISOString() : null

Deno.test('zonedInstant: local 18:00 in winter (UTC+2) and summer (UTC+3)', () => {
  assertEquals(iso(zonedInstant(2026, 12, 10, 18)), '2026-12-10T16:00:00.000Z')
  assertEquals(iso(zonedInstant(2027, 7, 10, 18)), '2027-07-10T15:00:00.000Z')
  assertEquals(iso(zonedInstant(2026, 12, 11, 5)), '2026-12-11T03:00:00.000Z')
})

Deno.test('addDays crosses a month and a year', () => {
  assertEquals(addDays(2026, 12, 31, 1), { y: 2027, m: 1, d: 1 })
  assertEquals(addDays(2026, 3, 1, -1), { y: 2026, m: 2, d: 28 })
})

Deno.test('eveningDate: 00:00-04:59 local counts as the previous evening, 05:00 as its own day', () => {
  assertEquals(eveningDate(new Date('2026-12-11T00:00:00Z')), '2026-12-10')   // 02:00 local
  assertEquals(eveningDate(new Date('2026-12-10T22:00:00Z')), '2026-12-10')   // 00:00 local on the 11th
  assertEquals(eveningDate(new Date('2026-12-11T02:59:00Z')), '2026-12-10')   // 04:59 local
  assertEquals(eveningDate(new Date('2026-12-11T03:00:00Z')), '2026-12-11')   // 05:00 local
  assertEquals(eveningDate(new Date('2026-12-11T18:00:00Z')), '2026-12-11')   // 20:00 local
  assertEquals(eveningDate(new Date('2027-07-11T01:00:00Z')), '2027-07-10')   // 04:00 local, summer
})

Deno.test('dayBeforeSlot: only 18:00-21:59 local, winter and summer', () => {
  assertEquals(dayBeforeSlot(new Date('2026-12-10T15:59:00Z')), null)   // 17:59
  const s = dayBeforeSlot(new Date('2026-12-10T16:01:00Z'))!             // 18:01
  assertEquals([s.tomorrow, iso(s.reminderAt), iso(s.startFrom), iso(s.startTo)],
    ['2026-12-11', '2026-12-10T16:00:00.000Z', '2026-12-11T03:00:00.000Z', '2026-12-12T03:00:00.000Z'])
  assertEquals(dayBeforeSlot(new Date('2026-12-10T19:59:00Z'))?.tomorrow, '2026-12-11')   // 21:59
  assertEquals(dayBeforeSlot(new Date('2026-12-10T20:00:00Z')), null)   // 22:00
  const su = dayBeforeSlot(new Date('2027-07-10T15:01:00Z'))!            // 18:01 summer
  assertEquals([su.tomorrow, iso(su.reminderAt), iso(su.startFrom)], ['2027-07-11', '2027-07-10T15:00:00.000Z', '2027-07-11T02:00:00.000Z'])
  assertEquals(dayBeforeSlot(new Date('2027-07-10T14:59:00Z')), null)   // 17:59 summer
})

Deno.test('dayBeforeSlot: the last day of the month and a DST change night', () => {
  assertEquals(dayBeforeSlot(new Date('2026-12-31T16:30:00Z'))?.tomorrow, '2027-01-01')
  // Cyprus springs forward on the last Sunday of March (2027-03-28 03:00 -> 04:00): the evening of the 27th is still UTC+2.
  const s = dayBeforeSlot(new Date('2027-03-27T16:30:00Z'))!
  assertEquals([s.tomorrow, iso(s.reminderAt), iso(s.startFrom), iso(s.startTo)],
    ['2027-03-28', '2027-03-27T16:00:00.000Z', '2027-03-28T02:00:00.000Z', '2027-03-29T02:00:00.000Z'])
})

Deno.test('threeHoursStartRange: start in (now+1h, now+3h]', () => {
  const r = threeHoursStartRange(new Date('2026-12-10T10:00:00Z'))
  assertEquals([iso(r.after), iso(r.upTo)], ['2026-12-10T11:00:00.000Z', '2026-12-10T13:00:00.000Z'])
})

Deno.test('hhmm is local time', () => {
  assertEquals(hhmm(new Date('2026-12-10T18:00:00Z')), '20:00')
  assertEquals(hhmm(new Date('2027-07-10T17:30:00Z')), '20:30')
  assertEquals(hhmm(new Date('2026-12-10T22:00:00Z')), '00:00')
})

Deno.test('offSale: cancelled; stale gisekibris by more than 20 h; never a manual event; null is not off sale', () => {
  const newest = '2026-12-10T12:00:00Z'
  const e = (o: Partial<EventRow>) => ({ status: 'approved', source: 'gisekibris', last_seen_at: newest, ...o })
  assertEquals(offSale(e({ status: 'cancelled', source: 'manual', last_seen_at: null }), newest), true)
  assertEquals(offSale(e({ last_seen_at: '2026-12-09T15:00:00Z' }), newest), true)    // 21 h behind
  assertEquals(offSale(e({ last_seen_at: '2026-12-09T17:00:00Z' }), newest), false)   // 19 h behind
  assertEquals(offSale(e({ last_seen_at: '2026-12-09T16:00:00Z' }), newest), false)   // exactly 20 h is not "more than"
  assertEquals(offSale(e({ source: 'manual', last_seen_at: '2026-11-01T00:00:00Z' }), newest), false)
  assertEquals(offSale(e({ last_seen_at: null }), newest), false)
  assertEquals(offSale(e({}), null), false)
})

Deno.test('offSaleCapped: more than 5 events or more than 25% of upcoming gisekibris events', () => {
  assertEquals(offSaleCapped(5, 100), false)
  assertEquals(offSaleCapped(6, 100), true)
  assertEquals(offSaleCapped(2, 10), false)   // 20%
  assertEquals(offSaleCapped(3, 10), true)    // 30%
  assertEquals(offSaleCapped(5, 20), false)   // exactly 25% is not "more than"
  assertEquals(offSaleCapped(1, 0), false)    // nothing to take a share of: only the count rule speaks
  assertEquals(offSaleCapped(0, 0), false)
})

// ── plan ────────────────────────────────────────────────────────────────────────────────────────────────────
const ev = (id: string, start: string, o: Partial<EventRow> = {}): EventRow => ({
  id, title: id, start_date: start, end_date: null, location: null, status: 'approved', source: 'manual',
  last_seen_at: null, latitude: null, longitude: null, ...o,
})
const go = (user: string, event: string, at: string): GoingRow => ({ user_id: user, event_id: event, created_at: at })
const run = (now: string, events: EventRow[], going: GoingRow[], newest: string | null = null, upcomingGk = 100) =>
  plan({ now: new Date(now), events, going, newestGisekibrisSeen: newest, upcomingGisekibris: upcomingGk })
const key = (p: { sends: { userId: string; eventId: string; kind: string }[] }) => p.sends.map(s => `${s.kind}:${s.eventId}:${s.userId}`).sort()

Deno.test('plan day_before: a plan made before 18:00 gets it, one made after does not', () => {
  const now = '2026-12-10T16:01:00Z'   // 18:01 local on the 10th
  const events = [ev('E', '2026-12-11T18:00:00Z')]   // 20:00 local on the 11th
  const going = [go('early', 'E', '2026-12-10T12:00:00Z'), go('edge', 'E', '2026-12-10T16:00:00Z'), go('late', 'E', '2026-12-10T16:00:30Z')]
  assertEquals(key(run(now, events, going)), ['day_before:E:early', 'day_before:E:edge'])
})

Deno.test('plan day_before: outside 18:00-21:59 nothing; a 01:00 event belongs to the previous evening; 05:00 to its own', () => {
  const events = [ev('night', '2026-12-11T23:00:00Z'),   // 01:00 local on the 12th -> evening of the 11th
                  ev('dawn', '2026-12-12T03:00:00Z'),    // 05:00 local on the 12th -> evening of the 12th
                  ev('late', '2026-12-11T02:30:00Z')]    // 04:30 local on the 11th -> evening of the 10th (tonight, not tomorrow)
  const going = ['night', 'dawn', 'late'].map(e => go('u', e, '2026-12-01T10:00:00Z'))
  assertEquals(key(run('2026-12-10T15:00:00Z', events, going)), [])               // 17:00 local
  assertEquals(key(run('2026-12-10T16:01:00Z', events, going)), ['day_before:night:u'])
  assertEquals(key(run('2026-12-10T20:30:00Z', events, going)), [])               // 22:30 local
})

Deno.test('plan day_before: skips an off-sale event, and a draft/pending one never arrives', () => {
  const now = '2026-12-10T16:01:00Z'
  const events = [ev('gone', '2026-12-11T18:00:00Z', { source: 'gisekibris', last_seen_at: '2026-12-08T00:00:00Z' }),
                  ev('ok', '2026-12-11T18:00:00Z', { source: 'gisekibris', last_seen_at: '2026-12-10T15:00:00Z' }),
                  ev('draft', '2026-12-11T18:00:00Z', { status: 'draft' })]
  const going = ['gone', 'ok', 'draft'].map(e => go('u', e, '2026-12-01T10:00:00Z'))
  const p = run(now, events, going, '2026-12-10T15:00:00Z')
  assertEquals(key(p), ['day_before:ok:u', 'off_sale:gone:u'])
})

Deno.test('plan three_hours: start in (now+1h, now+3h], and not for a plan made inside the last 3 hours', () => {
  const now = '2026-12-10T10:00:00Z'
  const events = [ev('in2h', '2026-12-10T12:00:00Z'), ev('exact1h', '2026-12-10T11:00:00Z'), ev('exact3h', '2026-12-10T13:00:00Z'),
                  ev('in4h', '2026-12-10T14:00:00Z'), ev('past', '2026-12-10T09:00:00Z')]
  const going = events.map(e => go('u', e.id, '2026-12-09T10:00:00Z'))
  assertEquals(key(run(now, events, going)), ['three_hours:exact3h:u', 'three_hours:in2h:u'])
  // a plan made at 10:00 for a 12:00 event (start-3h = 09:00) is "late": no reminder; one made at 08:59 is on time
  const g2 = [go('late', 'in2h', '2026-12-10T09:30:00Z'), go('ok', 'in2h', '2026-12-10T08:59:00Z')]
  assertEquals(key(run(now, [events[0]], g2)), ['three_hours:in2h:ok'])
})

Deno.test('plan off_sale: cancelled and stale feed events notify their people once per run; a past event does not', () => {
  const now = '2026-12-10T10:00:00Z'
  const events = [ev('cx', '2026-12-20T18:00:00Z', { status: 'cancelled' }),
                  ev('stale', '2026-12-21T18:00:00Z', { source: 'gisekibris', last_seen_at: '2026-12-08T00:00:00Z' }),
                  ev('past', '2026-12-09T18:00:00Z', { status: 'cancelled' })]
  const going = [go('a', 'cx', '2026-12-01T00:00:00Z'), go('b', 'stale', '2026-12-01T00:00:00Z'), go('c', 'past', '2026-12-01T00:00:00Z')]
  const p = run(now, events, going, '2026-12-10T09:00:00Z', 100)
  assertEquals(key(p), ['off_sale:cx:a', 'off_sale:stale:b'])
  assertEquals([p.offSaleEvents, p.offSaleCapped], [2, false])
})

Deno.test('plan off_sale: a broken feed (more than 25% of upcoming gisekibris events) sends nothing and says so', () => {
  const now = '2026-12-10T10:00:00Z'
  const events = [ev('a', '2026-12-20T18:00:00Z', { source: 'gisekibris', last_seen_at: '2026-12-01T00:00:00Z' }),
                  ev('b', '2026-12-21T18:00:00Z', { source: 'gisekibris', last_seen_at: '2026-12-01T00:00:00Z' }),
                  ev('c', '2026-12-22T18:00:00Z', { source: 'gisekibris', last_seen_at: '2026-12-01T00:00:00Z' })]
  const going = events.map(e => go('u', e.id, '2026-12-01T00:00:00Z'))
  const p = run(now, events, going, '2026-12-10T09:00:00Z', 10)
  assertEquals([key(p), p.offSaleEvents, p.offSaleCapped], [[], 3, true])
  // control: the same three events with a big enough feed are NOT capped and do notify
  const ok = run(now, events, going, '2026-12-10T09:00:00Z', 100)
  assertEquals([key(ok).length, ok.offSaleCapped], [3, false])
  // 6 distinct events trips the count rule whatever the feed size
  const six = Array.from({ length: 6 }, (_, i) => ev(`x${i}`, '2026-12-20T18:00:00Z', { status: 'cancelled' }))
  assertEquals(run(now, six, six.map(e => go('u', e.id, '2026-12-01T00:00:00Z')), null, 1000).offSaleCapped, true)
})

Deno.test('plan: a capped off_sale still lets the other reminders through', () => {
  const now = '2026-12-10T10:00:00Z'
  const six = Array.from({ length: 6 }, (_, i) => ev(`x${i}`, '2026-12-20T18:00:00Z', { status: 'cancelled' }))
  const soon = ev('soon', '2026-12-10T12:00:00Z')
  const p = run(now, [...six, soon], [go('u', 'soon', '2026-12-01T00:00:00Z'), go('u', 'x0', '2026-12-01T00:00:00Z')])
  assertEquals([key(p), p.offSaleCapped], [['three_hours:soon:u'], true])
})
