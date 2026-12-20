import { HIDE_TAG, buildHideReason, parseHide, hideOf, isHiddenEvent, canHide, canShow, searchPattern, searchOr, splitByDate, sortHidden } from '../utils/adminEventHide'
import { searchMatch } from '../utils/searchFold'

const ADMIN = '11111111-1111-4111-8111-111111111111'
const AT = new Date('2026-12-20T09:41:00Z')

describe('hide reason', () => {
  test('round-trips kind, time and admin', () => {
    const r = buildHideReason('ertelendi', AT, ADMIN)
    expect(r).toBe(`${HIDE_TAG}|ertelendi|2026-12-20T09:41:00.000Z|${ADMIN}`)
    expect(parseHide(r)).toEqual({ kind: 'ertelendi', label: 'Ertelendi', at: AT, by: ADMIN, legacy: false, text: 'Ertelendi' })
  })
  test('refuses an unknown kind, a bad time or no admin', () => {
    expect(() => buildHideReason('sold_out', AT, ADMIN)).toThrow()
    expect(() => buildHideReason('iptal', new Date('x'), ADMIN)).toThrow()
    expect(() => buildHideReason('iptal', AT, null)).toThrow()
  })
  // The four rows the 15/18 Dec migrations hid (20261292 x3, 20261301 x1) carry exactly these texts.
  test.each([
    ['Left Gişe feed, hidden 15 Dec', 'Left Gişe feed', '2026-12-15'],
    ['Gişe page gone, hidden 17 Dec', 'Gişe page gone', '2026-12-17'],
  ])('legacy reason %s is a hide', (reason, label, day) => {
    const h = parseHide(reason)
    expect(h).toMatchObject({ legacy: true, label, by: null, text: reason })
    expect(h.at.toISOString().slice(0, 10)).toBe(day)
  })
  test.each([
    null, '', 'Does not meet guidelines.', 'Wrong venue', `${HIDE_TAG}|sold_out|2026-12-20T09:41:00Z|x`,
    `${HIDE_TAG}|iptal|not-a-date|x`, `${HIDE_TAG}|iptal|2026-12-20T09:41:00Z`, 'Left Gişe feed, hidden soon', 'left gişe feed, hidden 15 Dec',
  ])('not a hide: %p', reason => {
    expect(parseHide(reason)).toBeNull()
  })
})

describe('who gets which button', () => {
  const hidden = { status: 'rejected', source: 'gisekibris', rejection_reason: buildHideReason('iptal', AT, ADMIN) }
  test('approved Gişe or admin event can be hidden', () => {
    expect(canHide({ status: 'approved', source: 'gisekibris' })).toBe(true)
    expect(canHide({ status: 'approved', source: null })).toBe(true)
  })
  test('organiser events never get the switch (ev_guard_write refuses an admin status write on them)', () => {
    expect(canHide({ status: 'approved', source: 'organizer' })).toBe(false)
    expect(canHide({ status: 'approved', source: 'gisekibris', sample: true })).toBe(false)
    expect(canShow({ ...hidden, source: 'organizer' })).toBe(false)
  })
  test('pending, rejected and hidden events cannot be hidden again', () => {
    for (const status of ['pending', 'rejected', 'cancelled']) expect(canHide({ status, source: 'gisekibris' })).toBe(false)
  })
  test('a hidden event is shown again; a turned-down one is not', () => {
    expect(isHiddenEvent(hidden)).toBe(true)
    expect(canShow(hidden)).toBe(true)
    const turnedDown = { status: 'rejected', source: 'organizer_form', rejection_reason: 'Does not meet guidelines.' }
    expect(isHiddenEvent(turnedDown)).toBe(false)
    expect(canShow(turnedDown)).toBe(false)
    expect(isHiddenEvent({ ...hidden, status: 'approved' })).toBe(false)
  })
})

describe('search', () => {
  test('too short or only punctuation → no filter', () => {
    for (const q of ['', ' ', 'a', ',,', '()', '"']) expect(searchPattern(q)).toBeNull()
  })
  test('filter syntax characters never reach PostgREST', () => {
    const or = searchOr('a,b) or (status.eq."x"')
    expect(or.split(',').length).toBe(3)
    for (const part of or.split(',')) expect(part).toMatch(/^(title|organizer_name|location)\.ilike\."\*[^",()]*\*"$/)
  })
  test('Turkish letters become a one-character wildcard, so "vida" reaches "VİDA" and "girne" reaches "Girne"', () => {
    const like = p => new RegExp(`^${p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/_/g, '.')}$`, 'i')
    expect(like(searchPattern('vida')).test('PURA VİDA CANDLES')).toBe(true)
    expect(like(searchPattern('girne')).test('kolektif, Girne')).toBe(true)
    expect(like(searchPattern('lefkoşa')).test('KAPI Lefkoşa, Lefkoşa')).toBe(true)
    expect(like(searchPattern('lefkosa')).test('KAPI Lefkoşa, Lefkoşa')).toBe(true)
    expect(like(searchPattern('rocks lyra')).test('Rocks LYRA, Girne')).toBe(true)
    // The client re-check removes the wildcard's extra matches.
    expect(searchMatch('PURA VİDA CANDLES', 'vida')).toBe(true)
    expect(searchMatch('VODA', 'vida')).toBe(false)
  })
})

describe('order', () => {
  const now = Date.parse('2026-12-20T10:00:00Z')
  const ev = (id, iso) => ({ id, start_date: iso })
  test('upcoming soonest first, then past most recent first', () => {
    const rows = [ev('p1', '2026-12-01T18:00:00Z'), ev('u2', '2026-12-31T19:00:00Z'), ev('p2', '2026-12-19T19:30:00Z'), ev('u1', '2026-12-21T18:00:00Z'), ev('now', '2026-12-20T10:00:00Z')]
    const { up, past } = splitByDate(rows, now)
    expect(up.map(e => e.id)).toEqual(['now', 'u1', 'u2'])
    expect(past.map(e => e.id)).toEqual(['p2', 'p1'])
  })
  test('Gizlenen: newest hide first, legacy hides by their stored day', () => {
    const rows = [
      { status: 'rejected', id: 'a', rejection_reason: 'Left Gişe feed, hidden 15 Dec' },
      { status: 'rejected', id: 'b', rejection_reason: buildHideReason('iptal', new Date('2026-12-20T09:00:00Z'), ADMIN) },
      { status: 'rejected', id: 'c', rejection_reason: 'Gişe page gone, hidden 17 Dec' },
    ]
    expect(sortHidden(rows).map(e => e.id)).toEqual(['b', 'c', 'a'])
  })
})

describe('Events 2C: automatic hides and the hidden_at storage', () => {
  const auto = k => `${HIDE_TAG}|${k}|2026-12-20T09:41:00.000Z|auto`
  test('sayfa_yok and gise_iptal by auto read as "Gişe page gone" / "Gişe: cancelled", by auto', () => {
    expect(parseHide(auto('sayfa_yok'))).toEqual({ kind: 'sayfa_yok', label: 'Gişe page gone', at: AT, by: 'auto', legacy: false, text: 'Gişe page gone' })
    expect(parseHide(auto('gise_iptal'))).toMatchObject({ kind: 'gise_iptal', label: 'Gişe: cancelled', by: 'auto' })
  })
  test('the auto kinds are never accepted from an admin id, nor a hand kind from auto', () => {
    expect(parseHide(`${HIDE_TAG}|sayfa_yok|2026-12-20T09:41:00.000Z|${ADMIN}`)).toBeNull()
    expect(parseHide(`${HIDE_TAG}|iptal|2026-12-20T09:41:00.000Z|auto`)).toBeNull()
    expect(() => buildHideReason('sayfa_yok', AT, ADMIN)).toThrow()
  })
  test('hidden_reason / hide_reason (flag on) win over the 2A rejection_reason; a hidden_at row cannot be hidden again; samples cannot be shown', () => {
    const h = { status: 'approved', source: 'gisekibris', hidden_at: AT.toISOString(), hidden_reason: auto('sayfa_yok') }
    expect(hideOf(h).by).toBe('auto')
    expect(isHiddenEvent(h)).toBe(true)
    expect(isHiddenEvent({ status: 'approved', source: 'gisekibris', hide_reason: auto('gise_iptal') })).toBe(true)
    expect(canHide(h)).toBe(false)
    expect(canShow(h)).toBe(true)
    expect(canShow({ ...h, sample: true })).toBe(false)
    expect(isHiddenEvent({ status: 'approved', hidden_at: null, hidden_reason: null })).toBe(false)
  })
})
