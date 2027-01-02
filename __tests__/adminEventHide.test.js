import { HIDE_TAG, buildHideReason, parseHide, isHiddenEvent, canHide, canShow, searchPattern, searchOr, splitByDate } from '../utils/adminEventHide'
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
  test('an event that started but has not ended counts as upcoming; one that ended does not', () => {
    const rows = [
      { id: 'ended', start_date: '2026-12-10T18:00:00Z', end_date: '2026-12-19T22:00:00Z' },
      { id: 'running', start_date: '2026-12-01T09:00:00Z', end_date: '2027-01-10T17:00:00Z' },
      { id: 'next', start_date: '2026-12-22T18:00:00Z', end_date: null },
      { id: 'noEnd', start_date: '2026-12-18T18:00:00Z', end_date: null },
    ]
    const { up, past } = splitByDate(rows, now)
    expect(up.map(e => e.id)).toEqual(['running', 'next'])
    expect(past.map(e => e.id)).toEqual(['noEnd', 'ended'])
  })
})
