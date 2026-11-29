// Eatery opening hours (20261247-49): the JS reading of the hours must agree with the server on EVERY shared fixture
// (__tests__/fixtures/eatery-hours-cases.json, also run through eatery_open_at by scripts/test-eatery-hours-sql.mjs),
// the Cyprus clock must survive an engine without Intl, the status wording is suffix-free, and only WhatsApp partners are blocked.
const cases = require('./fixtures/eatery-hours-cases.json')
const { eateryOpenState, eateryOpenStatus, eateryCyprusNow, eateryWeek, eateryOrderClosed, orderErrorKind } = require('../constants/eatery')
const { openState, cyprusNow } = require('../utils/towingHours')

const DAY = (open, close) => Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map(d => [d, { open, close }]))
const P = (hours, extra = {}) => ({ opening_hours: hours, closed_on: null, ...extra })

describe('shared fixtures', () => {
  test('the fixture file is the 81-case set', () => { expect(cases.length).toBe(81) })
  test.each(cases.map(c => [c.name, c]))('%s', (_n, c) => {
    const st = eateryOpenState({ opening_hours: c.hours, closed_on: c.closed_on }, new Date(c.now))
    if (c.open === null) expect(st).toBeNull()
    else if (c.open === true) expect(st && st.state).toBe('open')
    else { expect(st).not.toBeNull(); expect(st.state).not.toBe('open') }
  })
})

describe('eateryCyprusNow without Intl (EU summer-time rule, not a fixed +03:00)', () => {
  const real = Intl.DateTimeFormat
  beforeEach(() => { Intl.DateTimeFormat = function () { throw new Error('no ICU') } })
  afterEach(() => { Intl.DateTimeFormat = real })
  const at = iso => eateryCyprusNow(new Date(iso))
  test('winter instant is UTC+2', () => { expect(at('2026-01-15T10:30:00Z')).toEqual({ day: 'thu', minutes: 12 * 60 + 30, date: '2026-01-15' }) })
  test('summer instant is UTC+3', () => { expect(at('2026-07-15T10:30:00Z')).toEqual({ day: 'wed', minutes: 13 * 60 + 30, date: '2026-07-15' }) })
  test('winter evening rolls the date at 22:00 UTC (UTC+2), where +03:00 would have rolled at 21:00', () => {
    expect(at('2026-01-15T21:30:00Z')).toEqual({ day: 'thu', minutes: 23 * 60 + 30, date: '2026-01-15' })
    expect(at('2026-01-15T22:00:00Z')).toEqual({ day: 'fri', minutes: 0, date: '2026-01-16' })
  })
  test('spring edge: last Sunday of March 2026 is the 29th, switch at 01:00 UTC', () => {
    expect(at('2026-03-29T00:59:00Z').minutes).toBe(2 * 60 + 59)   // still UTC+2
    expect(at('2026-03-29T01:00:00Z').minutes).toBe(4 * 60)        // UTC+3
  })
  test('autumn edge: last Sunday of October 2026 is the 25th, switch back at 01:00 UTC', () => {
    expect(at('2026-10-25T00:59:00Z').minutes).toBe(3 * 60 + 59)   // still UTC+3
    expect(at('2026-10-25T01:00:00Z').minutes).toBe(3 * 60)        // UTC+2
  })
  test('garbage from Intl (no parts) takes the same fallback', () => {
    Intl.DateTimeFormat = function () { return { formatToParts: () => [] } }
    expect(at('2026-07-15T10:30:00Z')).toEqual({ day: 'wed', minutes: 13 * 60 + 30, date: '2026-07-15' })
  })
})

describe('eateryCyprusNow with Intl', () => {
  test('matches the fallback on a winter and a summer instant', () => {
    expect(eateryCyprusNow(new Date('2026-01-15T22:00:00Z'))).toEqual({ day: 'fri', minutes: 0, date: '2026-01-16' })
    expect(eateryCyprusNow(new Date('2026-07-15T21:00:00Z'))).toEqual({ day: 'thu', minutes: 0, date: '2026-07-16' })
  })
})

describe('eateryOpenStatus wording', () => {
  const WED_NOON = new Date('2026-07-15T09:00:00Z')   // wed 12:00 Cyprus
  const WED_EVE = new Date('2026-07-15T19:30:00Z')    // wed 22:30 Cyprus
  const open = DAY('09:00', '22:00')
  test('open, Turkish and English', () => {
    expect(eateryOpenStatus(P(open), 'Turkish', WED_NOON)).toEqual({ text: 'Açık · Kapanış 22:00', tone: 'ok' })
    expect(eateryOpenStatus(P(open), 'English', WED_NOON)).toEqual({ text: 'Open · closes 22:00', tone: 'ok' })
  })
  test('all day', () => {
    expect(eateryOpenStatus(P(DAY('00:00', '00:00')), 'Turkish', WED_NOON)).toEqual({ text: 'Açık · 24 saat', tone: 'ok' })
    expect(eateryOpenStatus(P(DAY('00:00', '00:00')), 'English', WED_NOON)).toEqual({ text: 'Open · 24 hours', tone: 'ok' })
  })
  test('opens later today', () => {
    expect(eateryOpenStatus(P(DAY('20:00', '23:00')), 'Turkish', WED_NOON)).toEqual({ text: 'Kapalı · Açılış 20:00', tone: 'neutral' })
    expect(eateryOpenStatus(P(DAY('20:00', '23:00')), 'English', WED_NOON)).toEqual({ text: 'Closed · opens 20:00', tone: 'neutral' })
  })
  test('opens tomorrow', () => {
    expect(eateryOpenStatus(P(open), 'Turkish', WED_EVE)).toEqual({ text: 'Kapalı · Yarın açılış 09:00', tone: 'neutral' })
    expect(eateryOpenStatus(P(open), 'English', WED_EVE)).toEqual({ text: 'Closed · opens tomorrow 09:00', tone: 'neutral' })
  })
  test('opens on a later day', () => {
    const h = { mon: { open: '09:00', close: '22:00' } }
    expect(eateryOpenStatus(P(h), 'Turkish', WED_NOON)).toEqual({ text: 'Kapalı · Pazartesi açılış 09:00', tone: 'neutral' })
    expect(eateryOpenStatus(P(h), 'English', WED_NOON)).toEqual({ text: 'Closed · opens Monday 09:00', tone: 'neutral' })
  })
  test('one-off closure: today closed, then the next opening (tomorrow, a later day, none)', () => {
    expect(eateryOpenStatus(P(open, { closed_on: '2026-07-15' }), 'Turkish', WED_NOON)).toEqual({ text: 'Bugün kapalı · Yarın açılış 09:00', tone: 'warn' })
    expect(eateryOpenStatus(P(open, { closed_on: '2026-07-15' }), 'English', WED_NOON)).toEqual({ text: 'Closed today · Opens tomorrow 09:00', tone: 'warn' })
    const mon = { mon: { open: '09:00', close: '22:00' }, wed: { open: '09:00', close: '22:00' } }
    expect(eateryOpenStatus(P(mon, { closed_on: '2026-07-15' }), 'English', WED_NOON)).toEqual({ text: 'Closed today · Opens Monday 09:00', tone: 'warn' })
    expect(eateryOpenStatus(P({ wed: { open: '09:00', close: '22:00' } }, { closed_on: '2026-07-15' }), 'English', WED_NOON).text).toBe('Closed today · Opens Wednesday 09:00')
  })
  test('the closure date is skipped when looking ahead', () => {
    expect(eateryOpenState(P(open, { closed_on: '2026-07-16' }), WED_EVE)).toMatchObject({ state: 'opens', days: 2 })
  })
  test('nothing in a week and no hours', () => {
    expect(eateryOpenStatus(P({}), 'Turkish', WED_NOON)).toEqual({ text: 'Bugün kapalı', tone: 'warn' })
    expect(eateryOpenStatus(P(null), 'Turkish', WED_NOON)).toBeNull()
  })
})

describe('eateryWeek', () => {
  test('a 00:00-00:00 day reads as 24 hours, today and one-off flags', () => {
    const h = { ...DAY('09:00', '22:00'), thu: { open: '00:00', close: '00:00' } }
    const wk = eateryWeek(P(h, { closed_on: '2026-07-15' }), 'English', new Date('2026-07-15T09:00:00Z'))
    expect(wk.map(r => r.day)).toEqual(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'])
    expect(wk.find(r => r.day === 'thu').text).toBe('Open 24 hours')
    expect(wk.find(r => r.day === 'wed')).toMatchObject({ today: true, oneOff: true, text: '09:00 – 22:00' })
    expect(wk.filter(r => r.today).length).toBe(1)
    expect(wk.filter(r => r.oneOff).length).toBe(1)
    expect(eateryWeek(P(null), 'English')).toBeNull()
  })
})

describe('ordering', () => {
  const NOW_CLOSED = new Date('2026-07-15T23:30:00Z')   // thu 02:30 Cyprus, 09-22 window: closed
  const NOW_OPEN = new Date('2026-07-15T09:00:00Z')
  const hrs = DAY('09:00', '22:00')
  test("orderErrorKind('eatery_closed') is 'closed'", () => {
    expect(orderErrorKind({ message: 'eatery_closed' })).toBe('closed')
    expect(orderErrorKind({ message: 'rate_limited' })).toBe('rate')
  })
  test('only WhatsApp partners are blocked', () => {
    expect(eateryOrderClosed(P(hrs, { order_method: 'whatsapp' }), NOW_CLOSED)).toBe(true)
    expect(eateryOrderClosed(P(hrs, { order_method: 'phone' }), NOW_CLOSED)).toBe(false)
    expect(eateryOrderClosed(P(hrs, { order_method: 'website', website_url: 'https://x.example' }), NOW_CLOSED)).toBe(false)
  })
  test('open or no-claim WhatsApp partners are not blocked', () => {
    expect(eateryOrderClosed(P(hrs, { order_method: 'whatsapp' }), NOW_OPEN)).toBe(false)
    expect(eateryOrderClosed(P(null, { order_method: 'whatsapp' }), NOW_CLOSED)).toBe(false)
  })
})

describe('towing openState is unchanged', () => {
  test('the default clock is cyprusNow', () => {
    const co = { opening_hours: { wed: { open: '09:00', close: '22:00' } } }
    const now = new Date('2026-07-15T09:00:00Z')
    expect(openState(co, now)).toEqual({ state: 'open', until: '22:00' })
    expect(openState(co, now, cyprusNow)).toEqual(openState(co, now))
    expect(openState(co, now, () => ({ day: 'tue', minutes: 600 }))).toMatchObject({ state: 'opens', at: '09:00', tomorrow: true })
  })
})
