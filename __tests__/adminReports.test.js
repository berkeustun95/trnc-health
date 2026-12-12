// Admin Reports helpers (utils/adminReports.js): grouping, pills, item counts (truncation = null), Cyprus midnight, texts, Keep, the Undo hold.
const mockTables = {}
const mockRpcCalls = []
let mockRpcAnswer = { data: { notify: null, author_id: null }, error: null }
jest.mock('../lib/supabase', () => {
  const chain = (table, calls) => new Proxy({}, {
    get: (_, k) => {
      if (k === 'then') return res => { const r = mockTables[table] ?? {}; return res({ data: r.data ?? [], count: r.count ?? 0, error: r.error ?? null }) }
      return (...args) => { if (k === 'neq' || k === 'gte' || k === 'select') mockTables.__calls.push([table, k, ...args]); return chain(table, [...calls, k]) }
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
  const dec = (type, id, status, at) => ({ ...row(type, id, 'x'), status, resolved_at: at })
  test('decided today: kept / removed by item, the latest resolution wins; reads status + resolved_at; truncation is null', async () => {
    mockTables.content_reports = { count: 5, data: [
      dec('review', 'a', 'dismissed', '2026-12-10T05:00:00Z'), dec('review', 'a', 'actioned', '2026-12-10T07:00:00Z'),
      dec('message', 'm', 'dismissed', '2026-12-10T06:00:00Z'), dec('message', 'm', 'dismissed', '2026-12-10T06:00:00Z'),
      dec('listing', 'l', 'actioned', '2026-12-10T08:00:00Z')] }
    expect(await R.loadDecidedToday(new Date('2026-12-10T10:00:00Z'))).toEqual({ kept: 1, removed: 2 })
    const sel = mockTables.__calls.find(c => c[1] === 'select')
    expect(sel[2]).toMatch(/status/); expect(sel[2]).toMatch(/resolved_at/)
    expect(mockTables.__calls.filter(c => c[1] !== 'select')).toEqual([['content_reports', 'neq', 'status', 'pending'], ['content_reports', 'gte', 'resolved_at', '2026-12-09T22:00:00.000Z']])
    mockTables.content_reports = { count: 5, data: [dec('review', 'a', 'dismissed', 'x')] }
    expect(await R.loadDecidedToday()).toBeNull()
    mockTables.content_reports = { error: { message: 'boom' } }
    expect(await R.loadDecidedToday()).toBeNull()
  })
  test('decided today: an empty day is {0, 0}, not null', async () => {
    mockTables.content_reports = { count: 0, data: [] }
    expect(await R.loadDecidedToday()).toEqual({ kept: 0, removed: 0 })
  })
})

describe('author label and reason pill', () => {
  const it = (contentType, content, extra = {}) => ({ contentType, contentId: 'id1', content, reports: [], ...extra })
  const names = new Map([['u1', { full_name: 'Full Name', display_name: 'nick' }], ['u2', { full_name: null, display_name: 'nick2' }], ['u3', { full_name: null, display_name: null }]])
  test.each([
    ['full_name first', it('message', { sender_id: 'u1' }), names, 'Full Name'],
    ['display_name when no full_name', it('message', { sender_id: 'u2' }), names, 'nick2'],
    ['a named read that found nothing', it('message', { sender_id: 'gone' }), names, 'Deleted account'],
    ['a row with no name at all', it('message', { sender_id: 'u3' }), names, 'No name set'],
    ['a failed name read', it('message', { sender_id: 'u1' }), null, 'Name unavailable'],
    ['vehicle with no owner', it('vehicle', { owner_id: null }), names, 'Dealer listing'],
    ['unresolved seller', it('vehicle', { owner_id: null, authorUnresolved: true }), names, 'Seller unknown'],
    ['facility with no provider', it('facility', { provider_id: null }), names, 'No owner on record'],
    ['place with no submitter', it('place', { submitted_by: null }), names, 'No owner on record'],
    ['deleted account (SET NULL)', it('message', { sender_id: null }), names, 'Deleted account'],
    ['content gone', it('review', null), names, 'Deleted account'],
    ['a profile report: its own name', it('profile', { id: 'u1', display_name: 'nick' }, { contentId: 'u1' }), names, 'Full Name'],
    ['a profile report, name read failed: the display name it carries', it('profile', { id: 'u1', display_name: 'nick' }, { contentId: 'u1' }), null, 'nick'],
  ])('%s', (_, item, map, want) => { expect(R.authorLabel(item, map).text).toBe(want) })

  test('authorLabel flags a stand-in, not a real name', () => {
    expect(R.authorLabel(it('message', { sender_id: 'u1' }), names).fallback).toBe(false)
    expect(R.authorLabel(it('message', { sender_id: 'gone' }), names).fallback).toBe(true)
    expect(R.authorLabel(it('message', { sender_id: 'u1' }), null).fallback).toBe(true)
  })
  test('waitText: minutes under an hour, hours up to 47, then days', () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-10T12:00:00Z'))
    const ago = m => new Date(Date.now() - m * 60000).toISOString()
    expect([ago(40), ago(60), ago(26 * 60), ago(47 * 60 + 59), ago(48 * 60), ago(3 * 24 * 60 + 100)].map(R.waitText)).toEqual(['40 min', '1 h', '26 h', '47 h', '2 d', '3 d'])
    jest.useRealTimers()
  })
  const rs = reasons => ({ reports: reasons.map(reason => ({ reason })) })
  test('reasonPill: most reported, ties by first seen, +N for the other reasons', () => {
    expect(R.reasonPill(rs(['spam']))).toBe('Spam')
    expect(R.reasonPill(rs(['spam', 'offensive', 'offensive', 'other']))).toBe('Offensive +2')
    expect(R.reasonPill(rs(['spam', 'other']))).toBe('Spam +1')
    expect(R.reasonPill(rs(['spam', 'spam']))).toBe('Spam')
  })
  test('TYPE_ICONS: one Ionicons name per type', () => {
    expect(R.TYPE_ICONS).toEqual({ review: 'star-outline', question: 'help-circle-outline', answer: 'chatbubble-ellipses-outline', message: 'mail-outline', listing: 'pricetag-outline', vehicle: 'car-outline', facility: 'business-outline', place: 'location-outline', profile: 'person-outline' })
  })
})

describe('the queue read names authors', () => {
  test('one profiles read for the authors; a failed one is soft', async () => {
    mockTables.content_reports = { count: 1, data: [{ id: 'r1', content_type: 'message', content_id: 'm1', reason: 'spam', details: null, created_at: '2026-12-10T01:00:00Z', reporter_id: 'rep' }] }
    mockTables.messages = { data: [{ id: 'm1', body: 'hi', sender_id: 'u1', hidden_at: null, hidden_reason: null, deleted_at: null }] }
    mockTables.profiles = { data: [{ id: 'u1', full_name: 'Full Name', display_name: 'nick' }] }
    expect((await R.loadReportItems())[0].authorName).toBe('Full Name')
    mockTables.profiles = { error: { message: 'boom' } }
    expect((await R.loadReportItems())[0].authorName).toBe('Name unavailable')
  })
})

describe('the review and vehicle author comes only through admin_content_author', () => {
  test('the content select never names customer_id / owner_id (unreadable: one such column fails the whole select); the RPC answer is the author', async () => {
    mockTables.content_reports = { count: 2, data: [
      { id: 'r1', content_type: 'review', content_id: 'rv1', reason: 'spam', details: null, created_at: '2026-12-10T01:00:00Z', reporter_id: 'rep' },
      { id: 'r2', content_type: 'vehicle', content_id: 'vh1', reason: 'spam', details: null, created_at: '2026-12-10T02:00:00Z', reporter_id: 'rep' },
    ] }
    mockTables.reviews = { data: [{ id: 'rv1', comment: 'c', hidden_at: null, hidden_reason: null }] }
    mockTables.vehicles = { data: [{ id: 'vh1', description: 'd', make: 'A', model: 'B', year: 2018, status: 'active', hidden_at: null, hidden_reason: null }] }
    mockTables.profiles = { data: [{ id: 'u-auth', full_name: 'Rpc Author', display_name: null }] }
    mockRpcAnswer = { data: 'u-auth', error: null }
    const items = await R.loadReportItems()
    const selects = mockTables.__calls.filter(c => c[1] === 'select')
    const rev = selects.find(c => c[0] === 'reviews')
    const veh = selects.find(c => c[0] === 'vehicles')
    expect({ reviews: rev?.[2], vehicles: veh?.[2] }).toEqual({ reviews: expect.not.stringContaining('customer_id'), vehicles: expect.not.stringContaining('owner_id') })
    expect(mockRpcCalls).toEqual(expect.arrayContaining([
      ['admin_content_author', { p_content_type: 'review', p_content_id: 'rv1' }],
      ['admin_content_author', { p_content_type: 'vehicle', p_content_id: 'vh1' }],
    ]))
    expect(items.map(i => [i.contentType, i.authorName])).toEqual([['review', 'Rpc Author'], ['vehicle', 'Rpc Author']])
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
    expect(R.pushFor('banned', 'review', '7d')).toEqual({ title: 'Posting suspended', body: 'Your review was removed and you cannot post or send messages for 7 days. If you think this is a mistake, email info@getadaapp.com.' })
    expect(R.pushFor('banned', 'message', '30d').body).toContain('for 30 days')
    expect(R.pushFor('banned', 'message', 'permanent').body).toBe('Your message was removed and you can no longer post or send messages. If you think this is a mistake, email info@getadaapp.com.')
    expect(R.pushFor(null, 'review')).toBeNull()
    expect(R.pushFor('banned', 'review', '7d')).toEqual({ title: 'Posting suspended', body: 'Your review was removed and you cannot post or send messages for 7 days. If you think this is a mistake, email info@getadaapp.com.' })
    expect(R.pushFor('banned', 'review', '30d')).toEqual({ title: 'Posting suspended', body: 'Your review was removed and you cannot post or send messages for 30 days. If you think this is a mistake, email info@getadaapp.com.' })
    expect(R.pushFor('banned', 'review', 'permanent')).toEqual({ title: 'Posting suspended', body: 'Your review was removed and you can no longer post or send messages. If you think this is a mistake, email info@getadaapp.com.' })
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
    expect(mockNotify).toHaveBeenCalledWith('author-9', 'Posting suspended', 'Your review was removed and you cannot post or send messages for 7 days. If you think this is a mistake, email info@getadaapp.com.')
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

describe('decideFromReport remove_ban (old Reports tab Ban author)', () => {
  const { supabase } = require('../lib/supabase')
  const NOTICE_END = 'If you think this is a mistake, email info@getadaapp.com.'
  test.each([[7, '7d'], [30, '30d'], [null, 'permanent']])('days %p sends exactly one remove_ban rpc with %p', async (days, duration) => {
    mockRpcAnswer = { data: { notify: 'banned', author_id: 'author-9', ban_duration: duration }, error: null }
    expect(await R.decideFromReport('rep-1', 'remove_ban', 'review', days)).toEqual({ ok: true })
    expect(mockRpcCalls).toEqual([['admin_moderate_report', { p_report_id: 'rep-1', p_action: 'remove_ban', p_ban_duration: duration }]])
  })
  test('one notice to the author the server returned, with the support line', async () => {
    mockRpcAnswer = { data: { notify: 'banned', author_id: 'author-9', ban_duration: '7d' }, error: null }
    await R.decideFromReport('rep-1', 'remove_ban', 'review', 7)
    expect(mockNotify).toHaveBeenCalledTimes(1)
    const [to, title, body] = mockNotify.mock.calls[0]
    expect(to).toBe('author-9')
    expect(title).toBe('Posting suspended')
    expect(body.endsWith(NOTICE_END)).toBe(true)
  })
  test('a refusal returns the server sentence, sends nothing and writes nothing to profiles', async () => {
    supabase.from.mockClear()
    mockRpcAnswer = { data: null, error: { message: 'ADMIN' } }
    const res = await R.decideFromReport('rep-1', 'remove_ban', 'review', 30)
    expect(res).toEqual({ ok: false, message: R.errorText('ADMIN') })
    expect(res.message.endsWith('Nothing was changed.')).toBe(true)
    expect(mockNotify).not.toHaveBeenCalled()
    expect(supabase.from).not.toHaveBeenCalled()
  })
  const OLD_TAB = {
    UNSUPPORTED_TYPE: 'This kind of content cannot be removed here. Choose Dismiss to clear the report. Nothing was changed.',
    CONTENT_GONE: 'The content no longer exists, so it cannot be removed. Choose Dismiss to clear the report. Nothing was changed.',
    NOT_FOUND: 'This report no longer exists. Nothing was changed. The list has been reloaded.',
  }
  test.each(Object.keys(OLD_TAB))('%s gives the old tab its own instruction', async code => {
    mockRpcAnswer = { data: null, error: { message: code } }
    expect(await R.decideFromReport('rep-1', 'remove_ban', 'review', 7)).toEqual({ ok: false, message: OLD_TAB[code] })
  })
  test('an unconfirmed answer (no code) says the list reloaded', async () => {
    mockRpcAnswer = { data: null, error: null }
    expect(await R.decideFromReport('rep-1', 'remove_ban', 'review', 7)).toEqual({ ok: false, message: 'Could not confirm the ban was saved. The list has been reloaded: if the report is gone, the ban was saved.' })
  })
  test('no refusal for any code, or an unconfirmed answer, mentions Keep or pull-to-refresh', async () => {
    const codes = ['NOT_ADMIN', 'BAD_ACTION', 'BAD_DURATION', 'NOT_FOUND', 'ALREADY_RESOLVED', 'UNSUPPORTED_TYPE', 'CONTENT_GONE', 'NO_AUTHOR', 'SELF', 'ADMIN', 'GUEST_TARGET', 'PROVIDER_LOCKED', null]
    for (const code of codes) {
      mockRpcAnswer = { data: null, error: code ? { message: code } : null }
      const res = await R.decideFromReport('rep-1', 'remove_ban', 'review', 7)
      expect(res.ok).toBe(false)
      expect(res.message).not.toMatch(/Keep|Pull down/)
    }
  })
  test('a notice failure still returns ok', async () => {
    mockRpcAnswer = { data: { notify: 'banned', author_id: 'author-9', ban_duration: 'permanent' }, error: null }
    mockNotify.mockRejectedValueOnce(new Error('push down'))
    expect(await R.decideFromReport('rep-1', 'remove_ban', 'listing', null)).toEqual({ ok: true })
  })
})

describe('decideFromReport hide / restore / dismiss (old Reports tab)', () => {
  const { supabase } = require('../lib/supabase')
  test.each([['hide'], ['restore'], ['dismiss']])('%s sends exactly one admin_moderate_report rpc with no duration', async action => {
    mockRpcAnswer = { data: { notify: null, author_id: null }, error: null }
    expect(await R.decideFromReport('rep-1', action, 'review', null)).toEqual({ ok: true })
    expect(mockRpcCalls).toEqual([['admin_moderate_report', { p_report_id: 'rep-1', p_action: action, p_ban_duration: null }]])
  })
  test('a days value is ignored for non-ban actions', async () => {
    mockRpcAnswer = { data: { notify: null, author_id: null }, error: null }
    await R.decideFromReport('rep-1', 'hide', 'review', 7)
    expect(mockRpcCalls[0][1].p_ban_duration).toBe(null)
  })
  test.each([['facility'], ['place'], ['vehicle'], ['listing']])('hide on %s sends the translated hidden notice once', async type => {
    mockRpcAnswer = { data: { notify: 'hidden', author_id: 'author-9' }, error: null }
    await R.decideFromReport('rep-1', 'hide', type, null)
    expect(mockNotify.mock.calls).toEqual([['author-9', 'notifListingHiddenTitle', 'notifListingHiddenBody']])
  })
  test.each([['review'], ['question'], ['answer'], ['message']])('hide on %s sends the removed notice once', async type => {
    mockRpcAnswer = { data: { notify: 'removed', author_id: 'author-9' }, error: null }
    await R.decideFromReport('rep-1', 'hide', type, null)
    expect(mockNotify.mock.calls).toEqual([['author-9', 'notifContentRemovedTitle', 'notifContentRemovedBody']])
  })
  test('restore on a facility sends the visible-again notice; on a review the server says none and nothing is sent', async () => {
    mockRpcAnswer = { data: { notify: 'restored', author_id: 'author-9' }, error: null }
    await R.decideFromReport('rep-1', 'restore', 'facility', null)
    expect(mockNotify.mock.calls).toEqual([['author-9', 'notifListingVisibleTitle', 'notifListingVisibleBody']])
    mockNotify.mockClear()
    mockRpcAnswer = { data: { notify: null, author_id: 'author-9' }, error: null }
    await R.decideFromReport('rep-1', 'restore', 'review', null)
    expect(mockNotify).not.toHaveBeenCalled()
  })
  test('dismiss sends no notice', async () => {
    mockRpcAnswer = { data: { notify: null, author_id: 'author-9' }, error: null }
    await R.decideFromReport('rep-1', 'dismiss', 'review', null)
    expect(mockNotify).not.toHaveBeenCalled()
  })
  test('a notice failure still returns ok', async () => {
    mockRpcAnswer = { data: { notify: 'hidden', author_id: 'author-9' }, error: null }
    mockNotify.mockRejectedValueOnce(new Error('push down'))
    expect(await R.decideFromReport('rep-1', 'hide', 'listing', null)).toEqual({ ok: true })
  })
  const OLD_TAB_ACTION = {
    UNSUPPORTED_TYPE: 'This kind of content cannot be removed or shown again here. Choose Dismiss to clear the report. Nothing was changed.',
    CONTENT_GONE: 'The content no longer exists, so it cannot be removed or shown again. Choose Dismiss to clear the report. Nothing was changed.',
    NOT_FOUND: 'This report no longer exists. Nothing was changed. The list has been reloaded.',
    ALREADY_RESOLVED: 'Another admin already decided this one. The list has been reloaded.',
  }
  test.each(Object.keys(OLD_TAB_ACTION))('%s refusal gives the old-tab sentence, no notice, no direct write', async code => {
    supabase.from.mockClear()
    mockRpcAnswer = { data: null, error: { message: code } }
    expect(await R.decideFromReport('rep-1', 'hide', 'review', null)).toEqual({ ok: false, message: OLD_TAB_ACTION[code] })
    expect(mockNotify).not.toHaveBeenCalled()
    expect(supabase.from).not.toHaveBeenCalled()
  })
  test('no refusal or unconfirmed answer mentions Keep or pull-to-refresh, for any action', async () => {
    const codes = ['NOT_ADMIN', 'BAD_ACTION', 'BAD_DURATION', 'NOT_FOUND', 'ALREADY_RESOLVED', 'UNSUPPORTED_TYPE', 'CONTENT_GONE', null]
    for (const action of ['hide', 'restore', 'dismiss']) for (const code of codes) {
      mockRpcAnswer = { data: null, error: code ? { message: code } : null }
      const res = await R.decideFromReport('rep-1', action, 'review', null)
      expect(res.ok).toBe(false)
      expect(res.message).not.toMatch(/Keep|Pull down/)
    }
  })
  test('an unconfirmed answer or a network throw says the list reloaded, sends no notice', async () => {
    const msg = 'Could not confirm this was saved. The list has been reloaded: if the report is gone, it was saved.'
    mockRpcAnswer = { data: null, error: null }
    expect(await R.decideFromReport('rep-1', 'dismiss', 'review', null)).toEqual({ ok: false, message: msg })
    supabase.rpc.mockImplementationOnce(async () => { throw new Error('network') })
    expect(await R.decideFromReport('rep-1', 'hide', 'review', null)).toEqual({ ok: false, message: msg })
    expect(mockNotify).not.toHaveBeenCalled()
  })
})
