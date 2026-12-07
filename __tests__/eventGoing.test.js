import { parsePendingGoing, pendingGoingValue, sortPlans, PENDING_GOING_TTL_MS } from '../utils/eventGoing'

describe('parsePendingGoing', () => {
  const now = 1_000_000_000_000
  test('fresh value returns the id', () => {
    expect(parsePendingGoing(pendingGoingValue('abc', now - 1000), now)).toBe('abc')
  })
  test('exactly 24 h is still fresh, past it is not', () => {
    expect(parsePendingGoing(pendingGoingValue('abc', now - PENDING_GOING_TTL_MS), now)).toBe('abc')
    expect(parsePendingGoing(pendingGoingValue('abc', now - PENDING_GOING_TTL_MS - 1), now)).toBeNull()
  })
  test('future, missing, garbage and malformed values are null', () => {
    expect(parsePendingGoing(pendingGoingValue('abc', now + 5000), now)).toBeNull()
    expect(parsePendingGoing(null, now)).toBeNull()
    expect(parsePendingGoing('not json', now)).toBeNull()
    expect(parsePendingGoing('{"event_id":5,"at":1}', now)).toBeNull()
    expect(parsePendingGoing('{"event_id":"x"}', now)).toBeNull()
  })
})

describe('sortPlans', () => {
  const r = (id, start, ended) => ({ event_id: id, start_date: start, ended })
  test('upcoming ascending, then past descending', () => {
    const out = sortPlans([
      r('p1', '2026-01-01T10:00:00Z', true), r('u2', '2026-12-20T10:00:00Z', false),
      r('p2', '2026-03-01T10:00:00Z', true), r('u1', '2026-12-10T10:00:00Z', false),
    ])
    expect(out.map(x => x.event_id)).toEqual(['u1', 'u2', 'p2', 'p1'])
  })
  test('null input gives []', () => { expect(sortPlans(null)).toEqual([]) })
})

describe('holdGoingReads', () => {
  const { holdGoingReads, parkedGoingSettled } = require('../utils/eventGoing')
  test('a read waits for the parked write, and a rejected write still settles', async () => {
    let done
    const order = []
    holdGoingReads(new Promise((_, rej) => { done = rej }))
    const waiter = parkedGoingSettled().then(() => order.push('read'))
    order.push('write')
    done(new Error('x'))
    await waiter
    expect(order).toEqual(['write', 'read'])
  })
  test('nothing parked resolves at once', async () => {
    await parkedGoingSettled()
    await expect(parkedGoingSettled()).resolves.toBeUndefined()
  })
})
