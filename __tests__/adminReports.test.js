// Admin Reports helpers (utils/adminReports.js): grouping, pills, item counts (truncation = null), Cyprus midnight, texts, Keep, the Undo hold.
const mockTables = {}
const mockRpcCalls = []
let mockRpcAnswer = { data: { notify: null, author_id: null }, error: null }
jest.mock('../lib/supabase', () => {
  const chain = (table, calls) => new Proxy({}, {
    get: (_, k) => {
      if (k === 'then') return res => { const r = mockTables[table] ?? {}; return res({ data: r.data ?? [], count: r.count ?? 0, error: r.error ?? null }) }
      return (...args) => { if (k === 'neq' || k === 'gte') mockTables.__calls.push([table, k, ...args]); return chain(table, [...calls, k]) }
    },
  })
  return {
    supabase: {
      from: jest.fn(table => chain(table, [])),
      rpc: jest.fn(async (name, args) => { mockRpcCalls.push([name, args]); return mockRpcAnswer }),
    },
  }
})
const mockNotify = jest.fn(async () => {})
jest.mock('../utils/adminNotify', () => ({ notifyUser: (...a) => mockNotify(...a) }))

const R = require('../utils/adminReports')

const row = (type, id, at, extra = {}) => ({ id: `r-${type}-${id}-${at}`, content_type: type, content_id: id, created_at: at, reason: 'spam', ...extra })

beforeEach(() => {
  for (const k of Object.keys(mockTables)) delete mockTables[k]
  mockTables.__calls = []
  mockRpcCalls.length = 0
  mockRpcAnswer = { data: { notify: null, author_id: null }, error: null }
  mockNotify.mockClear()
  jest.useFakeTimers()
})
afterEach(async () => { await R.flushDecision(); jest.useRealTimers() })

describe('grouping and pills', () => {
  const rows = [row('message', 'm1', '2026-12-10T03:00:00Z'), row('review', 'a', '2026-12-10T01:00:00Z'), row('review', 'a', '2026-12-10T02:00:00Z'),
    row('listing', 'l1', '2026-12-10T00:30:00Z'), row('facility', 'f1', '2026-12-10T04:00:00Z'), row('profile', 'p1', '2026-12-10T05:00:00Z'), row('vehicle', 'v1', '2026-12-10T06:00:00Z')]
  const items = R.groupReports(rows)
  test('one item per content, oldest first', () => {
    expect(items.map(i => i.key)).toEqual(['listing:l1', 'review:a', 'message:m1', 'facility:f1', 'profile:p1', 'vehicle:v1'])
    expect(items.find(i => i.key === 'review:a').reports).toHaveLength(2)
  })
  test('pills: Review = review/question/answer, Ad = listing/vehicle, Message = message, facility/place/profile only under All', () => {
    expect(R.filterItems(items, 'all')).toHaveLength(6)
    expect(R.filterItems(items, 'review').map(i => i.key)).toEqual(['review:a'])
    expect(R.filterItems(items, 'ad').map(i => i.key)).toEqual(['listing:l1', 'vehicle:v1'])
    expect(R.filterItems(items, 'message').map(i => i.key)).toEqual(['message:m1'])
    expect(R.pillCounts(items)).toEqual({ all: 6, review: 1, ad: 2, message: 1 })
  })
})

describe('item counts', () => {
  test('counts items, not rows, and reports the oldest', async () => {
    mockTables.content_reports = { count: 3, data: [row('review', 'a', '2026-12-10T02:00:00Z'), row('review', 'a', '2026-12-10T01:00:00Z'), row('message', 'm', '2026-12-10T03:00:00Z')] }
    expect(await R.loadPendingItems()).toEqual({ count: 2, oldestAt: '2026-12-10T01:00:00Z' })
  })
  test('an empty queue is 0, not null', async () => {
    mockTables.content_reports = { count: 0, data: [] }
    expect(await R.loadPendingItems()).toEqual({ count: 0, oldestAt: null })
  })
  test('a failed read is null', async () => {
    mockTables.content_reports = { error: { message: 'boom' } }
    expect(await R.loadPendingItems()).toBeNull()
  })
  test('truncation (fewer rows than the exact count) is null, never a wrong number', async () => {
    mockTables.content_reports = { count: 1500, data: [row('review', 'a', '2026-12-10T01:00:00Z')] }
    expect(await R.loadPendingItems()).toBeNull()
  })
  test('decided today: distinct items, resolved since midnight, not pending; truncation is null', async () => {
    mockTables.content_reports = { count: 3, data: [row('review', 'a', 'x'), row('review', 'a', 'y'), row('message', 'm', 'z')] }
    expect(await R.loadDecidedToday(new Date('2026-12-10T10:00:00Z'))).toBe(2)
    expect(mockTables.__calls).toEqual([['content_reports', 'neq', 'status', 'pending'], ['content_reports', 'gte', 'resolved_at', '2026-12-09T22:00:00.000Z']])
    mockTables.content_reports = { count: 5, data: [row('review', 'a', 'x')] }
    expect(await R.loadDecidedToday()).toBeNull()
  })
})

describe('Cyprus midnight', () => {
  test('winter (UTC+2): 00:00 local is 22:00 UTC the day before', () => {
    expect(R.cyprusMidnight(new Date('2026-12-10T10:00:00Z')).toISOString()).toBe('2026-12-09T22:00:00.000Z')
  })
  test('summer (UTC+3)', () => {
    expect(R.cyprusMidnight(new Date('2026-07-10T10:00:00Z')).toISOString()).toBe('2026-07-09T21:00:00.000Z')
  })
  test('21:30 UTC in winter is already tomorrow in Cyprus', () => {
    expect(R.cyprusMidnight(new Date('2026-12-10T22:30:00Z')).toISOString()).toBe('2026-12-10T22:00:00.000Z')
  })
  test('the day summer time ends (2026-10-25, 04:00 local -> 03:00): midnight was still UTC+3, before and after the change', () => {
    expect(R.cyprusMidnight(new Date('2026-10-25T12:00:00Z')).toISOString()).toBe('2026-10-24T21:00:00.000Z')
    expect(R.cyprusMidnight(new Date('2026-10-25T00:30:00Z')).toISOString()).toBe('2026-10-24T21:00:00.000Z')
    expect(R.cyprusMidnight(new Date('2026-10-25T21:30:00Z')).toISOString()).toBe('2026-10-24T21:00:00.000Z')
    expect(R.cyprusMidnight(new Date('2026-10-25T22:30:00Z')).toISOString()).toBe('2026-10-25T22:00:00.000Z')
  })
  test('the day summer time starts: just before and just after the 03:00 jump', () => {
    expect(R.cyprusMidnight(new Date('2026-03-29T00:30:00Z')).toISOString()).toBe('2026-03-28T22:00:00.000Z')
    expect(R.cyprusMidnight(new Date('2026-03-29T01:30:00Z')).toISOString()).toBe('2026-03-28T22:00:00.000Z')
    expect(R.cyprusMidnight(new Date('2026-03-29T21:30:00Z')).toISOString()).toBe('2026-03-29T21:00:00.000Z')
  })
  test('the day summer time starts (2026-03-29): midnight is still UTC+2', () => {
    expect(R.cyprusMidnight(new Date('2026-03-29T12:00:00Z')).toISOString()).toBe('2026-03-28T22:00:00.000Z')
  })
})

describe('Keep, Remove, block availability', () => {
  const mk = (contentType, content) => ({ key: `${contentType}:1`, contentType, contentId: '1', content, reports: [row(contentType, '1', 'a')] })
  test('Keep restores an auto-hidden item, otherwise dismisses', () => {
    expect(R.keepAction(mk('listing', { hidden_at: 't', hidden_reason: 'auto_reports' }))).toBe('restore')
    expect(R.keepAction(mk('listing', { hidden_at: 't', hidden_reason: 'admin_removed' }))).toBe('dismiss')
    expect(R.keepAction(mk('listing', { hidden_at: null, hidden_reason: null }))).toBe('dismiss')
    expect(R.keepAction(mk('review', null))).toBe('dismiss')
  })
  test('Remove not offered for profile, missing, hidden or withdrawn content', () => {
    expect(R.canRemove(mk('review', { hidden_at: null }))).toBe(true)
    expect(R.canRemove(mk('profile', { display_name: 'x' }))).toBe(false)
    expect(R.canRemove(mk('review', null))).toBe(false)
    expect(R.canRemove(mk('review', { hidden_at: 't' }))).toBe(false)
    expect(R.canRemove(mk('review', { hidden_at: 't', hidden_reason: 'admin_removed' }))).toBe(false)
    expect(R.canRemove(mk('review', { hidden_at: 't', hidden_reason: 'auto_reports' }))).toBe(true)
    expect(R.canRemove(mk('message', { hidden_at: 't', hidden_reason: 'auto_reports', deleted_at: 't' }))).toBe(false)
    expect(R.canRemove(mk('message', { deleted_at: 't' }))).toBe(false)
  })
  test('block not offered for facility, place, profile, missing, no owner, unresolved seller', () => {
    expect(R.canBlock(mk('review', { customer_id: 'u' }))).toBe(true)
    expect(R.canBlock(mk('listing', { owner_id: 'u' }))).toBe(true)
    expect(R.canBlock(mk('facility', { provider_id: 'u' }))).toBe(false)
    expect(R.canBlock(mk('place', { submitted_by: 'u' }))).toBe(false)
    expect(R.canBlock(mk('profile', { id: 'u' }))).toBe(false)
    expect(R.canBlock(mk('vehicle', { owner_id: null }))).toBe(false)
    expect(R.canBlock(mk('vehicle', { authorUnresolved: true }))).toBe(false)
    expect(R.canBlock(mk('message', { sender_id: null }))).toBe(false)
    expect(R.canBlock(mk('review', null))).toBe(false)
  })
})

describe('error texts and push texts', () => {
  test('every refusal code has its own plain text; ADMIN is not mistaken for NOT_ADMIN', () => {
    const codes = ['NOT_ADMIN', 'BAD_ACTION', 'BAD_DURATION', 'NOT_FOUND', 'ALREADY_RESOLVED', 'UNSUPPORTED_TYPE', 'CONTENT_GONE', 'NO_AUTHOR', 'SELF', 'ADMIN', 'GUEST_TARGET', 'PROVIDER_LOCKED']
    const texts = codes.map(c => { expect(R.refusalCode({ message: c })).toBe(c); return R.errorText(c) })
    expect(new Set(texts).size).toBeGreaterThanOrEqual(9)
    expect(R.refusalCode({ message: 'NOT_ADMIN' })).toBe('NOT_ADMIN')
    expect(R.errorText('PROVIDER_LOCKED')).toBe('This author is a business account (provider or organiser). Blocking is locked for these accounts. Nothing was changed.')
    expect(R.errorText('ALREADY_RESOLVED')).toMatch(/another admin already decided/i)
  })
  test('a network or unknown error says it could not be confirmed', () => {
    expect(R.refusalCode({ message: 'Network request failed' })).toBeNull()
    expect(R.errorText(null)).toMatch(/could not confirm/i)
    expect(R.errorText(null)).toMatch(/pull down to refresh/i)
  })
  test('pushFor: hidden / removed / restored use the existing keys, banned the old text, null nothing', () => {
    expect(R.pushFor('hidden', 'listing')).toEqual({ title: 'notifListingHiddenTitle', body: 'notifListingHiddenBody' })
    expect(R.pushFor('removed', 'review')).toEqual({ title: 'notifContentRemovedTitle', body: 'notifContentRemovedBody' })
    expect(R.pushFor('restored', 'listing')).toEqual({ title: 'notifListingVisibleTitle', body: 'notifListingVisibleBody' })
    expect(R.pushFor('banned', 'review', '7d')).toEqual({ title: 'Posting suspended', body: 'Your review was removed and you cannot post or send messages for 7 days.' })
    expect(R.pushFor('banned', 'message', '30d').body).toContain('for 30 days')
    expect(R.pushFor('banned', 'message', 'permanent').body).toBe('Your message was removed and you can no longer post or send messages.')
    expect(R.pushFor(null, 'review')).toBeNull()
  })
})

describe('the Undo hold', () => {
  const item = { key: 'review:1', contentType: 'review', contentId: '1', content: {}, reports: [{ id: 'rep-1' }] }
  const dec = (over = {}) => ({ key: item.key, item, action: 'hide', banDuration: null, ...over })

  test('no call before 5 s; the call at 5 s', async () => {
    R.holdDecision(dec(), {})
    jest.advanceTimersByTime(4999)
    expect(mockRpcCalls).toHaveLength(0)
    expect(R.isDecisionOpen('review:1')).toBe(true)
    jest.advanceTimersByTime(1)
    await R.flushDecision()
    await Promise.resolve()
    expect(mockRpcCalls).toEqual([['admin_moderate_report', { p_report_id: 'rep-1', p_action: 'hide', p_ban_duration: null }]])
  })
  test('undo cancels: no call, ever', async () => {
    R.holdDecision(dec(), {})
    expect(R.undoDecision().key).toBe('review:1')
    jest.advanceTimersByTime(10000)
    await Promise.resolve()
    expect(mockRpcCalls).toHaveLength(0)
    expect(R.isDecisionOpen('review:1')).toBe(false)
  })
  test('a second decision commits the first at once', async () => {
    R.holdDecision(dec(), {})
    R.holdDecision(dec({ key: 'review:2', item: { ...item, key: 'review:2', reports: [{ id: 'rep-2' }] }, action: 'dismiss' }), {})
    await Promise.resolve()
    expect(mockRpcCalls.map(c => c[1].p_report_id)).toEqual(['rep-1'])
    jest.advanceTimersByTime(5000)
    await Promise.resolve()
    expect(mockRpcCalls.map(c => c[1].p_report_id)).toEqual(['rep-1', 'rep-2'])
  })
  test('remove_ban sends the duration; other actions send none', async () => {
    R.holdDecision(dec({ action: 'remove_ban', banDuration: '30d' }), {})
    await R.flushDecision()
    expect(mockRpcCalls[0][1]).toEqual({ p_report_id: 'rep-1', p_action: 'remove_ban', p_ban_duration: '30d' })
  })
  test('push only after success, to the author the server named', async () => {
    mockRpcAnswer = { data: { notify: 'removed', author_id: 'author-9', ban_duration: null }, error: null }
    const done = jest.fn()
    R.holdDecision(dec(), { onDone: done })
    await R.flushDecision()
    expect(mockNotify).toHaveBeenCalledWith('author-9', 'notifContentRemovedTitle', 'notifContentRemovedBody')
    expect(done).toHaveBeenCalled()
  })
  test('banned push carries the duration text', async () => {
    mockRpcAnswer = { data: { notify: 'banned', author_id: 'author-9', ban_duration: '7d' }, error: null }
    R.holdDecision(dec({ action: 'remove_ban', banDuration: '7d' }), {})
    await R.flushDecision()
    expect(mockNotify).toHaveBeenCalledWith('author-9', 'Posting suspended', 'Your review was removed and you cannot post or send messages for 7 days.')
  })
  test('notify null sends nothing; a refusal sends nothing and calls onFail', async () => {
    R.holdDecision(dec({ action: 'dismiss' }), {})
    await R.flushDecision()
    expect(mockNotify).not.toHaveBeenCalled()
    mockRpcAnswer = { data: null, error: { message: 'PROVIDER_LOCKED' } }
    const fail = jest.fn()
    R.holdDecision(dec({ action: 'remove_ban', banDuration: '7d' }), { onFail: fail })
    await R.flushDecision()
    expect(mockNotify).not.toHaveBeenCalled()
    expect(fail).toHaveBeenCalledWith(expect.objectContaining({ code: 'PROVIDER_LOCKED' }))
  })
  test('a push failure never turns a committed decision into an error', async () => {
    mockRpcAnswer = { data: { notify: 'hidden', author_id: 'a', ban_duration: null }, error: null }
    mockNotify.mockRejectedValueOnce(new Error('push down'))
    const done = jest.fn(); const fail = jest.fn()
    R.holdDecision(dec(), { onDone: done, onFail: fail })
    await R.flushDecision()
    expect(done).toHaveBeenCalled()
    expect(fail).not.toHaveBeenCalled()
  })
})
