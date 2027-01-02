import { buildLists, groupByMonth, eventDay, monthKey, draftDeleteInfo, missingCount, repeatCandidate, initialsOf, metaLine } from '../utils/myEvents'

// Famagusta is UTC+2 in winter. Instants below are given in UTC with the Famagusta wall clock beside them.
describe('myEvents: the Famagusta day an event belongs to', () => {
  test('00:00-04:59 counts as the night before, 05:00 starts the new day', () => {
    expect(eventDay('2026-12-10T22:30:00Z')).toEqual({ y: 2026, m: 12, d: 10 }) // 00:30 on 11 Dec
    expect(eventDay('2026-12-11T02:59:00Z')).toEqual({ y: 2026, m: 12, d: 10 }) // 04:59
    expect(eventDay('2026-12-11T03:00:00Z')).toEqual({ y: 2026, m: 12, d: 11 }) // 05:00
    expect(eventDay('not a date')).toBeNull()
  })
  test('month boundary: after midnight on 1 Jan is still December, 05:00 is January', () => {
    expect(monthKey('2026-12-31T22:30:00Z')).toBe('2026-12') // 00:30 on 1 Jan
    expect(monthKey('2026-12-31T23:30:00Z')).toBe('2026-12') // 01:30 on 1 Jan
    expect(monthKey('2027-01-01T03:00:00Z')).toBe('2027-01') // 05:00 on 1 Jan
    expect(monthKey('2026-11-30T22:30:00Z')).toBe('2026-11') // 00:30 on 1 Dec
  })
})

describe('myEvents: draft deletion line (30 days from last touch, Famagusta days)', () => {
  const touched = '2026-11-17T10:00:00Z' // goes on 17 Dec
  test('8 days left says nothing, 7 days left names the date', () => {
    expect(draftDeleteInfo(touched, 'English', new Date('2026-12-09T10:00:00Z'))).toBeNull()
    const seven = draftDeleteInfo(touched, 'English', new Date('2026-12-10T10:00:00Z'))
    expect(seven.date).toMatch(/17/)
    expect(seven.date).toMatch(/Dec/)
  })
  test('the last day and after read as today; the Famagusta midnight decides, not UTC', () => {
    expect(draftDeleteInfo(touched, 'English', new Date('2026-12-16T10:00:00Z'))).toMatchObject({ date: expect.any(String) }) // 1 day left
    expect(draftDeleteInfo(touched, 'English', new Date('2026-12-16T22:30:00Z'))).toEqual({ today: true }) // 00:30 on 17 Dec
    expect(draftDeleteInfo(touched, 'English', new Date('2026-12-17T10:00:00Z'))).toEqual({ today: true })
    expect(draftDeleteInfo(touched, 'English', new Date('2026-12-30T10:00:00Z'))).toEqual({ today: true })
  })
  test('an unreadable timestamp says nothing', () => {
    expect(draftDeleteInfo(null, 'English')).toBeNull()
    expect(draftDeleteInfo('x', 'English')).toBeNull()
  })
})

describe('myEvents: lists', () => {
  const now = new Date('2026-12-17T12:00:00Z')
  test('empty or broken input gives three empty lists and no month groups', () => {
    for (const bad of [[], null, undefined, 'x', {}]) expect(buildLists(bad, now)).toEqual({ upcoming: [], drafts: [], past: [] })
    expect(groupByMonth([])).toEqual([])
  })
  test('a draft without a date lands in drafts, first, and in the leading null month group', () => {
    const rows = [
      { type: 'submission', id: 1, kind: 'new', state: 'draft', title: 'Dated', start_date: '2026-12-20T18:00:00Z' },
      { type: 'submission', id: 2, kind: 'new', state: 'draft', title: 'Undated', start_date: null },
      { type: 'submission', id: 3, kind: 'new', state: 'draft', title: 'Missing key' },
    ]
    const { drafts, upcoming } = buildLists(rows, now)
    expect(upcoming).toEqual([])
    expect(drafts.map(r => r.raw.id)).toEqual([2, 3, 1])
    const g = groupByMonth(drafts)
    expect(g.map(x => x.key)).toEqual([null, '2026-12'])
  })
  test('edit submissions are never rows; pending and needs_fix are upcoming; removed submissions are past', () => {
    const rows = [
      { type: 'event', id: 9, status: 'live', title: 'Live', start_date: '2026-12-18T18:00:00Z', edit_submission_id: 5 },
      { type: 'submission', id: 5, kind: 'edit', state: 'needs_fix', fix_items: [{ note: 'photo' }] },
      { type: 'submission', id: 6, kind: 'new', state: 'pending', start_date: '2026-12-19T18:00:00Z' },
      { type: 'submission', id: 7, kind: 'new', state: 'removed' },
      { type: 'garbage' }, null,
    ]
    const { upcoming, past } = buildLists(rows, now)
    expect(upcoming.map(r => r.key)).toEqual(['e:9', 's:6'])
    expect(upcoming[0].edit.id).toBe(5)
    expect(past.map(r => r.key)).toEqual(['s:7'])
  })
  test('a hidden event is upcoming only while it would still be listed', () => {
    const rows = [
      { type: 'event', id: 1, status: 'hidden', start_date: '2026-12-18T18:00:00Z' },
      { type: 'event', id: 2, status: 'hidden', start_date: '2026-12-10T18:00:00Z' },
    ]
    const { upcoming, past } = buildLists(rows, now)
    expect(upcoming.map(r => r.raw.id)).toEqual([1])
    expect(past.map(r => r.raw.id)).toEqual([2])
  })
  test('repeat candidate: none when there is no past event, the title is already taken, or it ended over 8 days ago', () => {
    const empty = buildLists([], now)
    expect(repeatCandidate(empty, now)).toBeNull()
    const past = { type: 'event', id: 3, status: 'past', title: 'Jam', start_date: '2026-12-14T18:00:00Z' }
    expect(repeatCandidate(buildLists([past], now), now)?.raw.id).toBe(3)
    const taken = { type: 'submission', id: 8, kind: 'new', state: 'draft', title: ' jam ' }
    expect(repeatCandidate(buildLists([past, taken], now), now)).toBeNull()
    const old = { ...past, start_date: '2026-12-01T18:00:00Z' }
    expect(repeatCandidate(buildLists([old], now), now)).toBeNull()
  })
})

describe('myEvents: small facts', () => {
  test('missingCount: an empty draft lacks all five, a complete one none; free needs no price', () => {
    expect(missingCount({})).toBe(5)
    expect(missingCount(null)).toBe(5)
    expect(missingCount({ title: 'x', category: 'music', start_date: '2026-12-20T18:00:00Z', venue_name: 'v', is_free: true })).toBe(0)
    expect(missingCount({ title: 'x', category: 'music', start_date: 'd', place_id: 4, is_free: false, price_amount: null })).toBe(1)
  })
  test('initials and meta line survive empty values', () => {
    expect(initialsOf('')).toBe('')
    expect(initialsOf('  ayşe  yılmaz kaya')).toBe('AY')
    expect(metaLine({ raw: {}, startIso: null })).toBe('')
    expect(metaLine({ raw: { venue_name: ' Bar ' }, startIso: '2026-12-20T18:00:00Z' })).toBe('20:00 · Bar')
  })
})
