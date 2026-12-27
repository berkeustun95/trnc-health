import { isWheelHomeDay, wheelVisible, shouldAskOptIn } from '../utils/partnerPromo'

const at = iso => new Date(iso)

describe('isWheelHomeDay: Monday to Wednesday in North Cyprus', () => {
  it('turns on at Monday 00:00 Famagusta, not at Monday 00:00 UTC (winter, UTC+2)', () => {
    expect(isWheelHomeDay(at('2026-12-27T21:59:00Z'))).toBe(false)   // Sunday 23:59
    expect(isWheelHomeDay(at('2026-12-27T22:00:00Z'))).toBe(true)    // Monday 00:00
  })
  it('turns off at Thursday 00:00 Famagusta (winter)', () => {
    expect(isWheelHomeDay(at('2026-12-30T21:59:00Z'))).toBe(true)    // Wednesday 23:59
    expect(isWheelHomeDay(at('2026-12-30T22:00:00Z'))).toBe(false)   // Thursday 00:00
  })
  it('follows summer time (UTC+3)', () => {
    expect(isWheelHomeDay(at('2027-06-06T20:59:00Z'))).toBe(false)   // Sunday 23:59
    expect(isWheelHomeDay(at('2027-06-06T21:00:00Z'))).toBe(true)    // Monday 00:00
  })
  it('is off from Friday to Sunday', () => {
    for (const d of ['2027-01-01', '2027-01-02', '2027-01-03']) expect(isWheelHomeDay(at(`${d}T10:00:00Z`))).toBe(false)
  })
})

describe('wheelVisible', () => {
  const ok = { active: true, eligible: true, url: 'https://example.com/w', eatery_id: 'x' }
  it('needs active, eligible and an https url', () => {
    expect(wheelVisible(ok)).toBe(true)
    for (const bad of [null, {}, { ...ok, active: false }, { ...ok, eligible: false }, { ...ok, url: null }, { ...ok, url: 'http://example.com' }]) {
      expect(wheelVisible(bad)).toBe(false)
    }
  })
})

describe('shouldAskOptIn', () => {
  it('asks an eligible account that was never asked and has not opted in', () => {
    expect(shouldAskOptIn({ eligible: true, asked: false, opted_in: false })).toBe(true)
  })
  it('never asks otherwise', () => {
    for (const o of [null, { eligible: false, asked: false, opted_in: false }, { eligible: true, asked: true, opted_in: false }, { eligible: true, asked: false, opted_in: true }]) {
      expect(shouldAskOptIn(o)).toBe(false)
    }
  })
})
