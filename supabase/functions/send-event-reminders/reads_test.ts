import { assertEquals } from 'https://deno.land/std@0.177.0/testing/asserts.ts'
import { fakeClient } from './fake_client.ts'
import { buildReads, readFeedStats } from './reads.ts'
import { hiddenToEvents, markNoticesSent, readGiseState } from './gise.ts'
import { plan } from './window.ts'
import { weekendEventsQuery } from '../send-weekend-digest/digest.ts'

const now = new Date('2026-12-20T10:00:00Z')
const ev = (id: string, o: Record<string, unknown> = {}) => ({
  id, title: id, start_date: '2026-12-21T10:00:00Z', end_date: null, location: null, status: 'approved', source: 'gisekibris',
  last_seen_at: '2026-12-20T04:00:00Z', latitude: null, longitude: null, hidden_at: null, hidden_reason: null, ...o,
})
const rows = [ev('visible'), ev('hidden', { hidden_at: '2026-12-19T09:00:00Z', hidden_reason: 'ADA-GIZLE|iptal|2026-12-19T09:00:00.000Z|auto' })]

Deno.test('every approved / stale read drops a hidden approved row, switch on or off', async () => {
  for (const live of [false, true]) {
    const c = fakeClient({ events: rows })
    const reads = buildReads(c, {
      cols: '*', now, live, newestSeen: '2026-12-20T04:00:00Z',
      range: { after: now, upTo: now }, slot: { startFrom: now, startTo: now },
    })
    assertEquals(reads.length, live ? 3 : 4)
    const done = await Promise.all(reads)
    for (const r of done) assertEquals(r.rows.map((e: any) => e.id).includes('hidden'), false)
    assertEquals(done[0].rows.map((e: any) => e.id), ['visible'])
  }
})

Deno.test('the cancelled read still returns a hidden CANCELLED organiser row (#842 exception), and no hidden approved row', async () => {
  const orgHidden = ev('org-hidden-cancelled', { source: 'organizer', status: 'cancelled', hidden_at: '2026-12-19T09:00:00Z' })
  const orgVisible = ev('org-visible-cancelled', { source: 'organizer', status: 'cancelled' })
  for (const live of [false, true]) {
    const c = fakeClient({ events: [...rows, orgHidden, orgVisible] })
    const reads = buildReads(c, { cols: '*', now, live, newestSeen: '2026-12-20T04:00:00Z', range: { after: now, upTo: now }, slot: null })
    const ids = (await Promise.all(reads)).flatMap(r => r.rows.map((e: any) => e.id))
    assertEquals(ids.includes('org-hidden-cancelled'), true)
    assertEquals(ids.includes('org-visible-cancelled'), true)
    assertEquals(ids.includes('hidden'), false)   // switch on or off, a hidden approved Gişe row never comes from a DB read
  }
})

Deno.test('newest sighting and upcoming count ignore a hidden row', async () => {
  const f = await readFeedStats(fakeClient({ events: [rows[1]] }), now)
  assertEquals([f.error, f.newestSeen, f.upcoming], [false, null, 0])
  assertEquals((await readFeedStats(fakeClient({ events: rows }), now)).upcoming, 1)
})

Deno.test('digest query: a hidden approved event never reaches the digest', async () => {
  const { data } = await weekendEventsQuery(fakeClient({ events: rows }), { from: now, to: now })
  assertEquals(data.map((e: any) => e.id), ['visible'])
})

Deno.test('state: missing function (PGRST202 / 42883) = not live, not failed; other error = failed; switch off = not live', async () => {
  for (const code of ['PGRST202', '42883']) {
    const r = await readGiseState(fakeClient({}, { event_reminder_gise_state: () => ({ error: { code } }) }))
    assertEquals([r.failed, r.sw.live, r.hidden.length], [false, false, 0])
  }
  assertEquals((await readGiseState(fakeClient({}, { event_reminder_gise_state: () => ({ error: { code: '57014' } }) }))).failed, true)
  const off = await readGiseState(fakeClient({}, { event_reminder_gise_state: () => ({ data: { live: false, live_since: null, notices: [], hidden: [] } }) }))
  assertEquals([off.failed, off.sw.live], [false, false])
})

Deno.test('state: live returns notices and hidden rows; hidden become approved + hidden_at events with the kind', async () => {
  const data = { live: true, live_since: '2026-12-20T00:00:00Z', notices: [{ id: 'n1', kind: 'back', event_id: null, title: null, start_date: null, page_url: null, page_up: null }],
    hidden: [{ event_id: 'h1', title: 'T', start_date: '2026-12-22T10:00:00Z', ends_at: '2026-12-22T14:00:00Z', hidden_at: '2026-12-20T05:00:00.000Z', kind: 'iptal', auto: true, cancelled: true, is_test: false, is_nightlife: true },
             { event_id: 'h2', title: 'U', start_date: '2026-12-22T10:00:00Z', ends_at: null, hidden_at: '2026-12-20T05:00:00.000Z', kind: null, auto: false, cancelled: false, is_test: true, is_nightlife: false }] }
  const r = await readGiseState(fakeClient({}, { event_reminder_gise_state: () => ({ data }) }))
  assertEquals([r.failed, r.sw.live, r.sw.liveSince, r.notices.length], [false, true, '2026-12-20T00:00:00Z', 1])
  const evs = hiddenToEvents(r.hidden)
  assertEquals(evs.map(e => [e.status, e.hidden_reason]), [['approved', 'ADA-GIZLE|iptal|2026-12-20T05:00:00.000Z|auto'], ['approved', null]])
  assertEquals(evs.map(e => [e.is_test, e.is_nightlife]), [[false, true], [true, false]])
  const p = plan({ now, events: evs, going: [{ user_id: 'u', event_id: 'h1', created_at: '2026-12-19T00:00:00Z' }, { user_id: 'u', event_id: 'h2', created_at: '2026-12-19T00:00:00Z' }],
    newestGisekibrisSeen: null, upcomingGisekibris: 10, gise: r.sw })
  assertEquals(p.sends.map(s => [s.eventId, s.kind]).sort(), [['h1', 'off_sale'], ['h2', 'plan_check']])
})

Deno.test('mark_sent: empty list = true; rpc ok = true; rpc error = false', async () => {
  assertEquals(await markNoticesSent(fakeClient({}), []), true)
  assertEquals(await markNoticesSent(fakeClient({}, { event_reminder_gise_mark_sent: () => ({ data: 1 }) }), ['n1']), true)
  assertEquals(await markNoticesSent(fakeClient({}, { event_reminder_gise_mark_sent: () => ({ error: { code: 'x' } }) }), ['n1']), false)
})
