import { assert, assertEquals, assertNotEquals } from 'https://deno.land/std@0.177.0/testing/asserts.ts'
import { famagustaToday, isAdultOn, isKnownMinor, toGate } from '../_shared/nightlife-rules.ts'
import { onePerToken } from '../send-duty-notification/push.ts'
import { LANGS, reminderMessage } from './messages.ts'
import { buildReminderMessages, filterSends, organiserCancelMessage, readRules, type OrganiserEventRow, type Recipient, type Rules } from './organiser.ts'
import { hhmm, plan, type EventRow, type Planned } from './window.ts'

const TODAY = '2026-12-10'
const ev = (id: string, o: Partial<OrganiserEventRow> = {}): OrganiserEventRow => ({
  id, title: 'Murda Konseri', start_date: '2026-12-11T18:00:00Z', end_date: null, location: 'Escape Beach Club', status: 'approved', source: 'organizer',
  last_seen_at: null, latitude: 35.1, longitude: 33.3, hidden_at: null, is_test: false, is_nightlife: false, ...o,
})
const person = (id: string, dob: string | null, o: Partial<Recipient> = {}): Recipient => ({ id, push_token: `tok-${id}`, preferred_language: 'English', date_of_birth: dob, ...o })
const rules = (gate: Rules['gate'], testers: string[] = []): Rules => ({ gate, testers: new Set(testers), today: TODAY })
const run = (sends: Planned[], events: OrganiserEventRow[], people: Recipient[], r: Rules) =>
  filterSends(sends, new Map(events.map(e => [e.id, e])), new Map(people.map(p => [p.id, p])), r)
const send = (userId: string, eventId: string, kind: Planned['kind'] = 'day_before'): Planned => ({ userId, eventId, kind })
const ids = (s: Planned[]) => s.map(x => x.userId)

Deno.test('isAdultOn: the 18th birthday on or before today, Feb 29 as Postgres clamps it', () => {
  assertEquals([isAdultOn('2008-12-10', TODAY), isAdultOn('2008-12-11', TODAY), isAdultOn('1990-01-01', TODAY)], [true, false, true])
  assertEquals([isAdultOn('2008-02-29', '2026-02-28'), isAdultOn('2008-02-29', '2026-03-01'), isAdultOn('2008-02-28', '2026-02-28')], [false, true, true])
  assertEquals([isKnownMinor(null, TODAY), isKnownMinor('2012-05-05', TODAY), isKnownMinor('1990-05-05', TODAY), isKnownMinor('garbage', TODAY)], [false, true, false, true])
  assertEquals(toGate('on') + toGate('testers') + toGate('off') + toGate(null) + toGate('zzz'), 'ontestersoffoffoff')
})

Deno.test('famagustaToday reads the Famagusta date, not UTC', () => {
  assertEquals(famagustaToday(new Date('2026-12-10T22:30:00Z')), '2026-12-11')
  assertEquals(famagustaToday(new Date('2026-12-10T21:30:00Z')), '2026-12-10')
})

Deno.test('test event: dropped for a non-tester, kept for a tester (positive control)', () => {
  const e = ev('t', { is_test: true })
  const r = run([send('tester', 't'), send('plain', 't')], [e], [person('tester', '1990-01-01'), person('plain', '1990-01-01')], rules('off', ['tester']))
  assertEquals(ids(r.sends), ['tester'])
  assertEquals(r.counts.skipped_test, 1)
})

Deno.test('hidden event: day_before and three_hours dropped, a non-test event is untouched (positive control)', () => {
  const h = ev('h', { hidden_at: '2026-12-01T00:00:00Z' }), v = ev('v')
  const r = run([send('a', 'h'), send('a', 'h', 'three_hours'), send('a', 'v')], [h, v], [person('a', null)], rules('off'))
  assertEquals(r.sends, [send('a', 'v')])
  assertEquals(r.counts.skipped_hidden, 2)
})

Deno.test('hidden organiser event that was cancelled or removed: the off_sale news is still sent', () => {
  const h = ev('h', { hidden_at: '2026-12-01T00:00:00Z', status: 'cancelled' })
  const r = run([send('a', 'h', 'off_sale'), send('a', 'h', 'day_before')], [h], [person('a', null)], rules('off'))
  assertEquals(r.sends, [send('a', 'h', 'off_sale')])
})

Deno.test('hidden non-organiser event: everything dropped, even off_sale', () => {
  for (const source of ['gisekibris', null]) {
    const h = ev('h', { hidden_at: '2026-12-01T00:00:00Z', status: 'cancelled', source })
    assertEquals(run([send('a', 'h', 'off_sale')], [h], [person('a', null)], rules('off')).sends, [])
  }
})

Deno.test('hidden + test + cancelled: still a test event, so a non-tester gets nothing', () => {
  const h = ev('h', { hidden_at: '2026-12-01T00:00:00Z', status: 'cancelled', is_test: true })
  assertEquals(ids(run([send('t', 'h', 'off_sale'), send('p', 'h', 'off_sale')], [h], [person('t', null), person('p', null)], rules('off', ['t'])).sends), ['t'])
})

Deno.test('nightlife, gate on: a known minor is skipped for every kind; adult, no-DOB and guest-like accounts keep it', () => {
  const n = ev('n', { is_nightlife: true })
  const people = [person('minor', '2012-05-05'), person('adult', '1990-05-05'), person('nodob', null)]
  const sends = people.flatMap(p => (['day_before', 'three_hours', 'off_sale'] as const).map(k => send(p.id, 'n', k)))
  const r = run(sends, [n], people, rules('on'))
  assertEquals(r.counts.skipped_nightlife, 3)
  assertEquals([...new Set(ids(r.sends))], ['adult', 'nodob'])
  assertEquals(r.sends.length, 6)
})

Deno.test('nightlife, gate on: a non-nightlife event is not touched for a minor (positive control)', () => {
  const calm = ev('c')
  assertEquals(ids(run([send('minor', 'c')], [calm], [person('minor', '2012-05-05')], rules('on')).sends), ['minor'])
})

Deno.test('nightlife, gate off: a known minor keeps it', () => {
  const n = ev('n', { is_nightlife: true })
  assertEquals(ids(run([send('minor', 'n')], [n], [person('minor', '2012-05-05')], rules('off')).sends), ['minor'])
})

Deno.test("nightlife, gate 'testers': only a tester minor is skipped", () => {
  const n = ev('n', { is_nightlife: true })
  const people = [person('tminor', '2012-05-05'), person('minor', '2012-05-05')]
  const r = run([send('tminor', 'n'), send('minor', 'n')], [n], people, rules('testers', ['tminor']))
  assertEquals(ids(r.sends), ['minor'])
})

Deno.test('a send whose event is missing from the map is kept (the message step drops it, as before)', () => {
  assertEquals(run([send('a', 'gone')], [], [person('a', null)], rules('on')).sends.length, 1)
})

Deno.test('cancel text: TR and EN exact, all nine languages, readable title, plans screen', () => {
  assertEquals(organiserCancelMessage('Turkish', 'Murda Konseri'), { title: 'Etkinlik iptal edildi', body: 'Murda Konseri iptal edildi. Gitmeyi planladığın için haber vermek istedik.' })
  assertEquals(organiserCancelMessage('English', 'Murda Konseri'),
    { title: 'Event cancelled', body: 'Murda Konseri has been cancelled. You were planning to go, so we wanted to let you know.' })
  const seen = new Set<string>()
  for (const l of LANGS) {
    const m = organiserCancelMessage(l, 'X Show')
    assert(m.title && m.body.includes('X Show'), l)
    seen.add(m.title)
  }
  assertEquals(seen.size, 9)
  assertEquals(organiserCancelMessage(null, 'x').title, 'Event cancelled')
  assertEquals(organiserCancelMessage('Klingon', 'x').title, 'Event cancelled')
  assert(organiserCancelMessage('English', 'KIBRIS FESTİVALİ GECESİ').body.startsWith('Kıbrıs'))
})

// ── OLD vs NEW ───────────────────────────────────────────────────────────────────────────────────────────────
// FROZEN COPY of the "claimed sends → messages" step of supabase/functions/send-event-reminders/index.ts at main 2dbb653f, lines 175-198 (the
// onePerToken grouping and message build), made a function of its inputs and otherwise verbatim. Do not edit it: it is the reference.
function oldMessages(claimed: Planned[], profiles: Map<string, Recipient>, eventsById: Map<string, EventRow>, signIns: Map<string, number>): unknown[] {
  const groups = new Map<string, { kind: Planned['kind']; eventId: string; people: Recipient[] }>()
  for (const c of claimed) {
    const k = `${c.kind}|${c.eventId}`
    const g = groups.get(k) ?? { kind: c.kind, eventId: c.eventId, people: [] }
    g.people.push(profiles.get(c.userId)!)
    groups.set(k, g)
  }
  const messages: unknown[] = []
  for (const g of groups.values()) {
    const e = eventsById.get(g.eventId)
    if (!e) continue
    const time = hhmm(new Date(e.start_date))
    const lat = e.latitude == null ? NaN : Number(e.latitude), lng = e.longitude == null ? NaN : Number(e.longitude)
    const data: Record<string, unknown> = g.kind === 'three_hours'
      ? { screen: 'event_directions', event_id: e.id, ...(Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : {}) }
      : { screen: 'event', event_id: e.id }
    for (const p of onePerToken(g.people as { id: string; push_token: string | null; preferred_language: string | null }[], signIns)) {
      messages.push({ to: p.push_token, ...reminderMessage(g.kind, p.preferred_language, e, time), data, sound: 'default', channelId: 'default' })
    }
  }
  return messages
}

const NOW = new Date('2026-12-10T16:30:00Z')   // 18:30 Famagusta: day_before and three_hours both open
const NEWEST = '2026-12-10T10:00:00Z'
const OLD_SEEN = '2026-12-08T10:00:00Z'
function fixture() {
  const gk = (id: string, o: Partial<OrganiserEventRow>) => ev(id, { source: 'gisekibris', last_seen_at: NEWEST, title: `GISE ${id}`, ...o })
  const events: OrganiserEventRow[] = [
    gk('g-day', {}),
    gk('g-three', { start_date: '2026-12-10T18:30:00Z' }),
    gk('g-off', { last_seen_at: OLD_SEEN, start_date: '2026-12-14T18:00:00Z' }),
    gk('g-cancelled', { status: 'cancelled', start_date: '2026-12-15T18:00:00Z' }),
    ev('legacy', { source: null, title: 'Legacy Show' }),
    ev('o-day', { title: 'Org Show' }),
    ev('o-test', { title: 'Test Show', is_test: true }),
    ev('o-hidden', { title: 'Hidden Show', hidden_at: '2026-12-02T00:00:00Z', start_date: '2026-12-10T18:30:00Z' }),
    ev('o-night', { title: 'Night Show', is_nightlife: true }),
    ev('o-cancelled', { title: 'KIBRIS GECESİ', status: 'cancelled', start_date: '2026-12-16T18:00:00Z' }),
  ]
  const people = [
    person('adult', '1990-01-01', { preferred_language: 'Turkish' }), person('minor', '2012-05-05', { preferred_language: 'German' }),
    person('nodob', null, { preferred_language: 'French' }), person('tester', '1985-01-01', { preferred_language: 'Persian' }),
    person('shared1', '1990-01-01', { push_token: 'tok-shared', preferred_language: 'Spanish' }),
    person('shared2', '1991-01-01', { push_token: 'tok-shared', preferred_language: 'Greek' }),
    person('ru', '1992-01-01', { preferred_language: 'Russian' }), person('ar', '1993-01-01', { preferred_language: 'Arabic' }),
    person('en', '1994-01-01', { preferred_language: null }),
  ]
  const going = events.flatMap(e => people.map(p => ({ user_id: p.id, event_id: e.id, created_at: '2026-12-01T00:00:00Z' })))
  return { events, people, going }
}

Deno.test('OLD vs NEW (gate off): identical messages except test/hidden sends gone and the organiser cancel text', () => {
  const { events, people, going } = fixture()
  const planned = plan({ now: NOW, events, going, newestGisekibrisSeen: NEWEST, upcomingGisekibris: 40 })
  assertEquals(planned.offSaleCapped, false)
  const kinds = new Set(planned.sends.map(s => s.kind))
  assertEquals([...kinds].sort(), ['day_before', 'off_sale', 'three_hours'])
  const eventsById = new Map(events.map(e => [e.id, e]))
  const profiles = new Map(people.map(p => [p.id, p]))
  const signIns = new Map([['shared2', 2000], ['shared1', 1000]])
  const r = rules('off', ['tester'])

  const filtered = filterSends(planned.sends, eventsById, profiles, r)
  const reachable = (s: Planned[]) => s.filter(x => profiles.get(x.userId)?.push_token)
  const newMsgs = buildReminderMessages(reachable(filtered.sends), profiles, eventsById, signIns) as any[]

  // independent expectation: the old message list over the sends that SHOULD survive, with the cancel text swapped in
  const survive = planned.sends.filter(s => {
    const e = eventsById.get(s.eventId)!
    if (e.hidden_at) return false
    if (e.is_test && s.userId !== 'tester') return false
    return true
  })
  assertEquals(survive.length < planned.sends.length, true)
  const oldAll = oldMessages(reachable(planned.sends), profiles, eventsById as Map<string, EventRow>, signIns) as any[]
  const oldKept = oldMessages(reachable(survive), profiles, eventsById as Map<string, EventRow>, signIns) as any[]
  const langByToken = new Map(people.map(p => [p.push_token, p.preferred_language]))
  const expected = oldKept.map(m => {
    if (m.data.event_id !== 'o-cancelled') return m
    const l = langByToken.get(m.to)
    const t = l === 'Turkish' ? { title: 'Etkinlik iptal edildi', body: 'Kıbrıs Gecesi iptal edildi. Gitmeyi planladığın için haber vermek istedik.' }
      : !l || l === 'English' ? { title: 'Event cancelled', body: 'Kıbrıs Gecesi has been cancelled. You were planning to go, so we wanted to let you know.' }
      : organiserCancelMessage(l, 'KIBRIS GECESİ')
    return { to: m.to, ...t, data: { screen: 'plans' }, sound: 'default', channelId: 'default' }
  })
  assertEquals(newMsgs, expected)

  // and the difference to the old list is exactly that, nothing else: Gişe and legacy messages are byte-identical
  const plain = (m: any) => ['g-day', 'g-three', 'g-off', 'g-cancelled', 'legacy', 'o-day', 'o-night'].includes(m.data.event_id)
  assertEquals(newMsgs.filter(plain), oldAll.filter(plain))
  assertEquals(newMsgs.filter(m => m.data.event_id === 'o-test').length, 1)   // only the tester's day_before; the old list had 8 accounts
  assertEquals(oldAll.filter(m => m.data.event_id === 'o-test').length, 8)   // one phone is shared by two accounts
  assertEquals(oldAll.length - newMsgs.length > 0, true)
  assert(newMsgs.some(m => m.data.screen === 'plans'))
  assert(!newMsgs.some(m => m.data.event_id === 'o-hidden'))
  assert(oldAll.some(m => m.data.event_id === 'o-hidden'))
  // Gişe cancel keeps the OFF_SALE wording
  assert(newMsgs.some(m => m.data.event_id === 'g-cancelled' && m.body.includes('Gişe Kıbrıs')))
  assertNotEquals(newMsgs.filter(m => m.data.event_id === 'o-night').length, 0)
})

Deno.test('two accounts on one phone still get ONE cancel push, in the language of the account that signed in last', () => {
  const { events, people, going } = fixture()
  const planned = plan({ now: NOW, events, going, newestGisekibrisSeen: NEWEST, upcomingGisekibris: 40 })
  const eventsById = new Map(events.map(e => [e.id, e]))
  const profiles = new Map(people.map(p => [p.id, p]))
  const mine = planned.sends.filter(s => s.eventId === 'o-cancelled' && (s.userId === 'shared1' || s.userId === 'shared2'))
  const out = buildReminderMessages(mine, profiles, eventsById, new Map([['shared1', 5], ['shared2', 9]])) as any[]
  assertEquals(out.length, 1)
  assertEquals(out[0].title, 'Η εκδήλωση ακυρώθηκε')
})

Deno.test('readRules: settings + testers; missing row = off; failed or short reads = error', async () => {
  const fake = (settings: any, testers: any) => ({
    from: (t: string) => t === 'event_admin_settings'
      ? { select: () => ({ eq: () => ({ maybeSingle: async () => settings }) }) }
      : { select: () => ({ order: () => ({ limit: async () => testers }) }) },
  })
  const ok = await readRules(fake({ data: { nightlife_gate: 'testers' }, error: null }, { data: [{ user_id: 'a' }], error: null, count: 1 }), TODAY)
  assertEquals([ok.error, ok.rules?.gate, [...ok.rules!.testers]], [null, 'testers', ['a']])
  assertEquals((await readRules(fake({ data: null, error: null }, { data: [], error: null, count: 0 }), TODAY)).rules?.gate, 'off')
  assert((await readRules(fake({ data: null, error: { message: 'x' } }, { data: [], error: null, count: 0 }), TODAY)).error)
  assert((await readRules(fake({ data: null, error: null }, { data: null, error: { message: 'y' }, count: null }), TODAY)).error)
  assert((await readRules(fake({ data: null, error: null }, { data: [{ user_id: 'a' }], error: null, count: 5 }), TODAY)).error)
})

// ── Events 2C on top of #842: a hidden Gişe event (server switch live) ─────────────────────────────────────────
const LIVE_SINCE = '2026-12-15T00:00:00Z'
const hideReason = (kind: string) => `ADA-GIZLE|${kind}|2026-12-18T09:00:00.000Z|auto`
const giseHidden = (id: string, kind: string, o: Partial<OrganiserEventRow> = {}) => ev(id, {
  source: 'gisekibris', hidden_at: '2026-12-18T09:00:00.000Z', hidden_reason: hideReason(kind), start_date: '2026-12-21T18:00:00Z', ...o,
})
const liveRules = (testers: string[] = []): Rules => ({ ...rules('off', testers), giseLive: true, giseLiveSince: LIVE_SINCE })
const LIVE_NOW = new Date('2026-12-20T10:00:00Z')
const planLive = (events: OrganiserEventRow[], going: string[]) => plan({
  now: LIVE_NOW, events, going: going.flatMap(id => ['u'].map(u => ({ user_id: u, event_id: id, created_at: '2026-12-01T00:00:00Z' }))),
  newestGisekibrisSeen: null, upcomingGisekibris: 10, gise: { live: true, liveSince: LIVE_SINCE },
}).sends

Deno.test('2C: plan_check still goes out for a hidden Gişe event (live), not with the switch off', () => {
  const h = giseHidden('g', 'ertelendi')
  const sends = planLive([h], ['g'])
  assertEquals(sends, [send('u', 'g', 'plan_check')])
  assertEquals(run(sends, [h], [person('u', null)], liveRules()).sends, sends)
  assertEquals(run(sends, [h], [person('u', null)], rules('off')).sends, [])
})

Deno.test('2C: the cancelled push still goes out for a Gişe event hidden as iptal / gise_iptal (live)', () => {
  for (const kind of ['iptal', 'gise_iptal']) {
    const h = giseHidden('g', kind)
    const sends = planLive([h], ['g'])
    assertEquals(sends, [send('u', 'g', 'off_sale')])
    assertEquals(run(sends, [h], [person('u', null)], liveRules()).sends, sends)
    assertEquals(run(sends, [h], [person('u', null)], rules('off')).sends, [])
  }
})

Deno.test("2C: a Gişe event hidden as 'ertelendi' / 'diger' / legacy gets no off_sale, even if one is handed in", () => {
  for (const reason of [hideReason('ertelendi'), hideReason('diger'), hideReason('sayfa_yok'), 'Left Gişe feed, hidden 15 Dec', null]) {
    const h = giseHidden('g', 'x', { hidden_reason: reason })
    assertEquals(run([send('u', 'g', 'off_sale')], [h], [person('u', null)], liveRules()).sends, [])
  }
})

Deno.test('2C: day_before and three_hours for ANY hidden event are still skipped, switch live (positive control: visible event kept)', () => {
  const sends = [send('u', 'g', 'day_before'), send('u', 'g', 'three_hours'), send('u', 'o', 'day_before'), send('u', 'o', 'three_hours'), send('u', 'v')]
  const events = [giseHidden('g', 'iptal'), ev('o', { hidden_at: '2026-12-01T00:00:00Z' }), ev('v')]
  const r = run(sends, events, [person('u', null)], liveRules())
  assertEquals(r.sends, [send('u', 'v')])
  assertEquals(r.counts.skipped_hidden, 4)
})

Deno.test('2C: a hidden Gişe plan_check from a test or nightlife row is still filtered by the other rules', () => {
  const h = giseHidden('g', 'ertelendi', { is_test: true })
  assertEquals(run([send('u', 'g', 'plan_check')], [h], [person('u', null)], liveRules()).sends, [])
})

Deno.test('2C texts: organiser cancel keeps #842 text + plans screen; Gişe cancelled (live) gets "İptal edildi" + event screen; plan_check its own text', () => {
  const org = ev('o', { status: 'cancelled', hidden_at: '2026-12-01T00:00:00Z' })
  const gise = giseHidden('g', 'iptal')
  const chk = giseHidden('c', 'ertelendi')
  const people = new Map([['u', person('u', null, { preferred_language: 'Turkish' })], ['e', person('e', null)]])
  const byId = new Map([[org.id, org], [gise.id, gise], [chk.id, chk]])
  const build = (claimed: Planned[], live = true) =>
    buildReminderMessages(claimed, people, byId, new Map(), live) as { title: string; body: string; data: Record<string, unknown> }[]
  const [o] = build([send('u', 'o', 'off_sale')])
  assertEquals([o.title, o.body, o.data], ['Etkinlik iptal edildi', 'Murda Konseri iptal edildi. Gitmeyi planladığın için haber vermek istedik.', { screen: 'plans' }])
  const [g] = build([send('u', 'g', 'off_sale')])
  assertEquals([g.title, g.body, g.data], ['İptal edildi', 'Murda Konseri iptal edildi.', { screen: 'plans' }])
  const [ge] = build([send('e', 'g', 'off_sale')])
  assertEquals([ge.title, ge.body], ['Cancelled', 'Murda Konseri has been cancelled.'])
  const [oe] = build([send('e', 'o', 'off_sale')])
  assertEquals([oe.title, oe.body], ['Event cancelled', 'Murda Konseri has been cancelled. You were planning to go, so we wanted to let you know.'])
  const [c] = build([send('u', 'c', 'plan_check')])
  assertEquals([c.title, c.body, c.data], ['Planındaki etkinliği kontrol et', "Murda Konseri artık Gişe Kıbrıs'ta görünmüyor. Gitmeden önce kontrol et.", { screen: 'plans' }])
  // a visible Gişe event keeps the event screen (day_before, and off_sale with the switch off)
  const vis = ev('v', { source: 'gisekibris', title: 'Murda Konseri' })
  const byVis = new Map([[vis.id, vis]])
  const [vd] = buildReminderMessages([send('u', 'v', 'day_before')], people, byVis, new Map(), true) as { data: Record<string, unknown> }[]
  assertEquals(vd.data, { screen: 'event', event_id: 'v' })
  assertEquals(build([send('u', 'g', 'off_sale')], false)[0].data, { screen: 'event', event_id: 'g' })
  // switch off: the Gişe off_sale keeps the old "off sale" text (positive control that live is what switches it)
  assertEquals(build([send('u', 'g', 'off_sale')], false)[0].title, 'Bilet satışı durdu')
  // an organiser event is organiser text with the switch on or off: never the Gişe text, never both
  assertEquals(build([send('u', 'o', 'off_sale')], false)[0].title, 'Etkinlik iptal edildi')
})

Deno.test('2C: a hidden Gişe nightlife event: a known minor gets no plan_check / cancelled push, an adult does', () => {
  for (const [kind, sk] of [['ertelendi', 'plan_check'], ['iptal', 'off_sale']] as const) {
    const h = giseHidden('g', kind, { is_nightlife: true })
    const sends = [send('minor', 'g', sk), send('adult', 'g', sk)]
    const r = run(sends, [h], [person('minor', '2012-05-05'), person('adult', '1990-01-01')], { ...liveRules(), gate: 'on' })
    assertEquals(ids(r.sends), ['adult'])
    assertEquals(r.counts.skipped_nightlife, 1)
  }
})

Deno.test('2C: a hidden Gişe is_test event: a non-tester gets nothing, a tester does', () => {
  const h = giseHidden('g', 'iptal', { is_test: true })
  const r = run([send('tester', 'g', 'off_sale'), send('plain', 'g', 'off_sale')], [h], [person('tester', null), person('plain', null)], liveRules(['tester']))
  assertEquals(ids(r.sends), ['tester'])
  assertEquals(r.counts.skipped_test, 1)
})

Deno.test('2C: a hidden Gişe row with missing flags fails closed (counts as test and nightlife)', () => {
  const h = giseHidden('g', 'ertelendi', { is_test: null, is_nightlife: null })
  const sends = [send('minor', 'g', 'plan_check'), send('adult', 'g', 'plan_check'), send('tester', 'g', 'plan_check')]
  const people = [person('minor', '2012-05-05'), person('adult', '1990-01-01'), person('tester', '1990-01-01')]
  assertEquals(ids(run(sends, [h], people, { ...liveRules(['tester']), gate: 'on' }).sends), ['tester'])
  assertEquals(ids(run(sends, [{ ...h, is_test: false }], people, { ...liveRules(), gate: 'on' }).sends), ['adult', 'tester'])
})

Deno.test('2C: a Gişe hide from before live_since sends no plan_check / cancelled push; at or after it does', () => {
  for (const [kind, sk] of [['ertelendi', 'plan_check'], ['iptal', 'off_sale']] as const) {
    const before = giseHidden('g', kind, { hidden_at: '2026-12-14T23:59:59.000Z' })
    const after = giseHidden('g', kind, { hidden_at: '2026-12-15T00:00:00.000Z' })
    const s = [send('u', 'g', sk)]
    assertEquals(run(s, [before], [person('u', null)], liveRules()).sends, [])
    assertEquals(run(s, [after], [person('u', null)], liveRules()).sends, s)
    assertEquals(run(s, [after], [person('u', null)], { ...liveRules(), giseLiveSince: null }).sends, [])
  }
})
