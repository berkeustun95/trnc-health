import { assert, assertEquals, assertNotEquals } from 'https://deno.land/std@0.177.0/testing/asserts.ts'
import { inWindow, digestMessage, weekendEventsQuery, weekendWindow, type DigestEvent } from './digest.ts'
import { fakeClient } from '../send-event-reminders/fake_client.ts'
import { onePerToken } from '../send-duty-notification/push.ts'
import { digestEvents, nightlifeFreeIds, planDigest, pushPlan, type Candidate, type RuleEvent } from './rules.ts'

const W = weekendWindow(new Date('2026-12-04T15:00:00Z'))   // Sat 5 - Mon 7 Dec
const TODAY = '2026-12-04'
const e = (title: string, o: Partial<RuleEvent> = {}): RuleEvent => ({ title, start_date: '2026-12-05T18:00:00Z', end_date: null, is_test: false, hidden_at: null, is_nightlife: false, ...o })
const c = (id: string, dob: string | null, confirmed: string | null = null, lang: string | null = 'English'): Candidate =>
  ({ id, push_token: `tok-${id}`, preferred_language: lang, date_of_birth: dob, nightlife_confirmed_at: confirmed })
const noGuest = async () => false
const none: ReadonlySet<string> = new Set()

Deno.test('digestEvents: test and hidden events are dropped, then the window as before', () => {
  const rows = [e('A'), e('Test', { is_test: true }), e('Hid', { hidden_at: '2026-12-01T00:00:00Z' }), e('Late', { start_date: '2026-12-20T18:00:00Z' }), e('Night', { is_nightlife: true })]
  assertEquals(digestEvents(rows, W).map(x => x.title), ['A', 'Night'])
})

Deno.test('gate off: nobody is nightlife-free and the guest lookup is never called (ZERO lookups)', async () => {
  let calls = 0
  const people = [c('minor', '2012-05-05'), c('nodob', null), c('adult', '1990-01-01'), c('adult2', '1990-01-01', '2026-11-01T00:00:00Z')]
  const r = await nightlifeFreeIds(people, { gate: 'off', testers: none, today: TODAY, isGuest: async () => { calls++; return true } })
  assertEquals([r.free.size, r.lookups, calls], [0, 0, 0])
})

Deno.test('gate on: minor and no-DOB-unconfirmed are free without a lookup; confirmed adult is full without a lookup', async () => {
  let calls = 0
  const people = [c('minor', '2012-05-05'), c('nodob', null), c('conf', '1990-01-01', '2026-11-01T00:00:00Z'), c('nodobconf', null, '2026-11-01T00:00:00Z')]
  const r = await nightlifeFreeIds(people, { gate: 'on', testers: none, today: TODAY, isGuest: async () => { calls++; return false } })
  assertEquals([[...r.free].sort(), r.lookups, calls], [['minor', 'nodob'], 0, 0])
})

Deno.test('gate on: an unconfirmed adult is looked up: guest = free, real account = full, lookup error = free', async () => {
  const people = [c('guest', '1990-01-01'), c('real', '1990-01-01'), c('err', '1990-01-01')]
  const r = await nightlifeFreeIds(people, {
    gate: 'on', testers: none, today: TODAY,
    isGuest: async (id) => { if (id === 'err') throw new Error('x'); return id === 'guest' },
  })
  assertEquals([[...r.free].sort(), r.lookups], [['err', 'guest'], 3])
})

Deno.test("gate 'testers': only testers are affected; others get the full list and no lookup", async () => {
  let calls = 0
  const people = [c('tminor', '2012-05-05'), c('minor', '2012-05-05'), c('nodob', null), c('tadult', '1990-01-01')]
  const r = await nightlifeFreeIds(people, { gate: 'testers', testers: new Set(['tminor', 'tadult']), today: TODAY, isGuest: async () => { calls++; return false } })
  assertEquals([[...r.free], calls], [['tminor'], 1])
})

Deno.test('lookups run at most 5 at a time and respect maxLookups (the rest fail closed)', async () => {
  let live = 0, peak = 0
  const people = Array.from({ length: 20 }, (_, i) => c(`u${i}`, '1990-01-01'))
  const slow = async () => { live++; peak = Math.max(peak, live); await new Promise(r => setTimeout(r, 2)); live--; return false }
  const r = await nightlifeFreeIds(people, { gate: 'on', testers: none, today: TODAY, isGuest: slow })
  assertEquals([r.lookups, r.free.size], [20, 0])
  assert(peak <= 5 && peak > 1, `peak ${peak}`)
  const capped = await nightlifeFreeIds(people, { gate: 'on', testers: none, today: TODAY, isGuest: noGuest, maxLookups: 8 })
  assertEquals([capped.lookups, capped.free.size], [8, 12])
})

Deno.test('planDigest: free recipients get the non-nightlife list; none left = null (no row, no push)', async () => {
  const events = [e('Calm'), e('Club', { is_nightlife: true })]
  const both = [c('minor', '2012-05-05', null, 'Turkish'), c('adult', '1990-01-01', '2026-11-01T00:00:00Z', 'Turkish')]
  const r = await planDigest({ events, people: both, place: null, gate: 'on', testers: none, today: TODAY, isGuest: noGuest })
  assertEquals(r.messages.get('minor'), digestMessage('Turkish', [events[0]], null))
  assertEquals(r.messages.get('adult'), digestMessage('Turkish', events, null))
  assertNotEquals(r.messages.get('minor')!.body, r.messages.get('adult')!.body)
  assertEquals([r.nightlifeFreeEvents, r.nightlifeFreeRecipients, r.guestLookups], [1, 1, 0])
  const onlyClub = await planDigest({ events: [events[1]], people: both, place: null, gate: 'on', testers: none, today: TODAY, isGuest: noGuest })
  assertEquals([onlyClub.messages.get('minor'), onlyClub.messages.get('adult') === null], [null, false])
})

// ── OLD vs NEW ───────────────────────────────────────────────────────────────────────────────────────────────
// OLD = main 2dbb653f supabase/functions/send-weekend-digest/index.ts: events = rows.filter(inWindow); msgOf = digestMessage(lang || 'English', events, place).
const oldMsg = (rows: DigestEvent[], lang: string | null) => digestMessage(lang || 'English', rows.filter(r => inWindow(r, W)), null)
const PEOPLE = [c('a', '1990-01-01', null, 'Turkish'), c('b', '2012-05-05', null, 'German'), c('g', null, null, null), c('d', '1991-01-01', '2026-11-01T00:00:00Z', 'Arabic')]

Deno.test('OLD vs NEW (gate off), no test/hidden events: every recipient gets the identical title and body, nightlife included', async () => {
  const rows = [e('A'), e('B', { is_nightlife: true }), e('C'), e('D', { is_nightlife: true })]
  let calls = 0
  const r = await planDigest({ events: digestEvents(rows, W), people: PEOPLE, place: null, gate: 'off', testers: none, today: TODAY, isGuest: async () => { calls++; return true } })
  for (const p of PEOPLE) assertEquals(r.messages.get(p.id), oldMsg(rows, p.preferred_language), p.id)
  assertEquals(calls, 0)
  assertEquals(r.guestLookups, 0)
})

Deno.test('OLD vs NEW (gate off) with a test and a hidden event listed: differs exactly there, and only by dropping them', async () => {
  const rows = [e('A'), e('Test', { is_test: true }), e('Hid', { hidden_at: '2026-12-01T00:00:00Z' }), e('B')]
  const events = digestEvents(rows, W)
  assertEquals(events.map(x => x.title), ['A', 'B'])
  const r = await planDigest({ events, people: PEOPLE, place: null, gate: 'off', testers: none, today: TODAY, isGuest: noGuest })
  for (const p of PEOPLE) {
    assertNotEquals(r.messages.get(p.id), oldMsg(rows, p.preferred_language))
    assertEquals(r.messages.get(p.id), oldMsg([e('A'), e('B')], p.preferred_language))
  }
})

// ── shared phone (one push per token) ────────────────────────────────────────────────────────────────────────
const sp = (id: string, token: string | null, lang: string | null) => ({ id, push_token: token, preferred_language: lang })
const own = (id: string) => ({ title: `own-${id}`, body: 'full' })
const calmOf = (lang: string) => ({ title: `calm-${lang}`, body: 'free' })

Deno.test('pushPlan: shared token minor + adult gets the nightlife-free version, language from the account onePerToken picks (either order)', () => {
  const ps = [sp('adult', 'T', 'Turkish'), sp('minor', 'T', 'German')]
  const adultLast = pushPlan(ps, new Set(['minor']), new Map([['adult', 2], ['minor', 1]]), own, calmOf)
  assertEquals(adultLast, [{ to: 'T', title: 'calm-Turkish', body: 'free' }])
  const minorLast = pushPlan(ps, new Set(['minor']), new Map([['adult', 1], ['minor', 2]]), own, calmOf)
  assertEquals(minorLast, [{ to: 'T', title: 'calm-German', body: 'free' }])
})

Deno.test('pushPlan: nightlife-free list empty = no push for the shared phone, others unaffected', () => {
  const ps = [sp('adult', 'T', 'Turkish'), sp('minor', 'T', null), sp('other', 'U', 'Turkish')]
  const r = pushPlan(ps, new Set(['minor']), new Map(), own, () => null)
  assertEquals(r, [{ to: 'U', title: 'own-other', body: 'full' }])
})

Deno.test('pushPlan: shared token of two adults is unchanged from onePerToken', () => {
  const ps = [sp('a1', 'T', 'Turkish'), sp('a2', 'T', 'German'), sp('x', 'U', 'Arabic')]
  const si = new Map([['a1', 1], ['a2', 2]])
  const r = pushPlan(ps, new Set(), si, own, calmOf)
  assertEquals(r, onePerToken(ps, si).map(p => ({ to: p.push_token!, ...own(p.id) })))
  assertEquals(r.map(m => m.title), ['own-a2', 'own-x'])
})

Deno.test('pushPlan: gate off (free empty) is byte-identical to today onePerToken output, including no-token and unknown sign-ins', () => {
  const ps = [sp('a', 'T', 'Turkish'), sp('b', 'T', 'German'), sp('n', null, 'Turkish'), sp('c', 'V', null), sp('d', 'V', 'French')]
  for (const si of [new Map<string, number>(), new Map([['b', 5]]), new Map([['a', 9], ['b', 5], ['d', 1]])]) {
    const old = onePerToken(ps, si).map(p => ({ to: p.push_token, ...own(p.id) }))
    assertEquals(pushPlan(ps, new Set(), si, own, calmOf), old)
  }
})

Deno.test('digest: a hidden row never appears, through the real query and the code filter (positive control: visible row listed)', async () => {
  const mk = (id: string, hidden_at: string | null) => ({ title: id, start_date: '2026-12-05T18:00:00Z', end_date: null, status: 'approved', is_test: false, hidden_at, is_nightlife: false })
  const db = fakeClient({ events: [mk('Visible', null), mk('Hidden', '2026-12-01T00:00:00Z')] })
  const { data } = await weekendEventsQuery(db, W)
  assertEquals((data as RuleEvent[]).map(x => x.title), ['Visible'])
  assertEquals(digestEvents([mk('Visible', null), mk('Hidden', '2026-12-01T00:00:00Z')] as RuleEvent[], W).map(x => x.title), ['Visible'])
})
