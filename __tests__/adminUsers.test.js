// utils/adminUsers.js: refusals (never the raw message), names, Famagusta dates, permanent blocks, the lock rules, the
// newest-reply-wins ticket, the card normaliser (no last sign-in), and the 5 s Undo hold.
const mockRpc = jest.fn()
jest.mock('../lib/supabase', () => ({ supabase: { rpc: (...a) => mockRpc(...a) } }))

const mockNotify = jest.fn()
jest.mock('../utils/adminNotify', () => ({ notifyUser: (...a) => mockNotify(...a) }))

const U = require('../utils/adminUsers')

const A = '00000000-0000-0000-0000-00000000000a'
const B = '00000000-0000-0000-0000-00000000000b'
const row = (o = {}) => ({ id: A, display_name: 'Test Person', email: 'user-a@example.test', role: 'customer', is_guest: false, ugc_banned_until: null, blocked: false, created_at: '2026-12-11T09:00:00Z', ...o })

beforeEach(() => { mockRpc.mockReset(); mockNotify.mockReset(); jest.useRealTimers() })
afterEach(async () => { jest.useRealTimers(); U.undoBlock() })

describe('refusals', () => {
  test.each([
    ['SELF_DEMOTE', "You can't remove your own admin role."],
    ['LAST_ADMIN', 'This is the last admin. Make someone else an admin first.'],
    ['PROVIDER_LOCKED', "Provider account. Its role and block can't be changed here."],
    ['PROVIDER', "Provider account. Its role and block can't be changed here."],
    ['GUEST_TARGET', "Guests can't be changed."],
    ['NOT_FOUND', 'This account no longer exists.'],
    ['NOT_ADMIN', 'Admin access removed.'],
    ['ADMIN', "Admins can't be blocked. Make them a customer first."],
    ['SELF', "You can't block yourself."],
    ['BAD_ROLE', 'Could not be saved. Showing what the server has now.'],
    ['BAD_DURATION', 'Could not be saved. Showing what the server has now.'],
  ])('%s -> a plain sentence, no raw text', (code, text) => {
    const raw = `P0001: ${code} (secret raw detail 42)`
    expect(U.refusalCode({ message: raw })).toBe(code)
    expect(U.errorMessage({ message: raw })).toBe(text)
    expect(U.errorMessage({ message: raw })).not.toMatch(/secret|P0001/)
  })
  test('word boundaries: NOT_ADMIN is not ADMIN, PROVIDER_LOCKED is not PROVIDER, SELF_DEMOTE is not SELF', () => {
    expect(U.refusalCode({ message: 'NOT_ADMIN' })).toBe('NOT_ADMIN')
    expect(U.refusalCode({ message: 'PROVIDER_LOCKED' })).toBe('PROVIDER_LOCKED')
    expect(U.refusalCode({ message: 'SELF_DEMOTE' })).toBe('SELF_DEMOTE')
    expect(U.refusalCode({ message: 'ADMINISTRATOR' })).toBeNull()
  })
  test('network, unknown, null -> the generic sentence', () => {
    for (const e of [{ message: 'Network request failed' }, null, undefined, 'boom']) expect(U.errorMessage(e)).toBe('Could not be saved. Showing what the server has now.')
  })
  test('an RPC refusal and a thrown call both come back as { ok: false, message } with no raw text', async () => {
    mockRpc.mockResolvedValueOnce({ data: null, error: { message: 'LAST_ADMIN raw' } })
    expect(await U.setUserRole(A, 'customer')).toEqual({ ok: false, code: 'LAST_ADMIN', message: 'This is the last admin. Make someone else an admin first.' })
    mockRpc.mockRejectedValueOnce(new Error('Network request failed'))
    const r = await U.setUserBlocked(A, '7d')
    expect(r.ok).toBe(false)
    expect(r.message).toBe('Could not be saved. Showing what the server has now.')
  })
})

describe('names', () => {
  test('display_name first, then full_name, then the muted fallback', () => {
    expect(U.nameLabel(row())).toBe('Test Person')
    expect(U.nameLabel(row({ display_name: null, full_name: 'Full Name' }))).toBe('Full Name')
    expect(U.nameLabel(row({ display_name: '  ', full_name: undefined }))).toBe('No name set')
    expect(U.userName(row({ display_name: null }))).toBeNull()
  })
  test('works with and without full_name in the response', () => {
    expect(U.normalizeUser(row()).full_name).toBeNull()
    expect(U.normalizeUser(row({ full_name: 'Full Name' })).full_name).toBe('Full Name')
  })
})

describe('dates', () => {
  test('Famagusta day, short month, year', () => {
    expect(U.famagustaDate('2026-12-11T09:00:00Z')).toBe('11 Dec 2026')
    expect(U.famagustaDate('2026-09-03T08:00:00Z')).toBe('3 Sep 2026')
  })
  test('uses Famagusta, not UTC: 22:30 UTC in winter is already the next day', () => {
    expect(U.famagustaDate('2026-12-11T22:30:00Z')).toBe('12 Dec 2026')
  })
  test('unreadable -> empty', () => { expect(U.famagustaDate('nope')).toBe('') })
})

describe('blocked text', () => {
  test('a dated block, the 2999 sentinel and year >= 2999 are told apart', () => {
    expect(U.blockedText(row({ blocked: true, ugc_banned_until: '2026-12-18T10:00:00Z' }))).toBe('Blocked until 18 Dec 2026')
    expect(U.blockedText(row({ blocked: true, ugc_banned_until: '2999-12-31T00:00:00Z' }))).toBe('Blocked permanently')
    expect(U.blockedText(row({ blocked: true, ugc_banned_until: '3000-01-01T00:00:00Z' }))).toBe('Blocked permanently')
    expect(U.isPermanentBlock('2998-12-31T00:00:00Z')).toBe(false)
  })
  test('not blocked -> null, even with a stale date', () => {
    expect(U.blockedText(row({ ugc_banned_until: '2026-12-18T10:00:00Z' }))).toBeNull()
  })
})

describe('lock rules', () => {
  const kind = (o, self = B) => U.lockKind(row(o), self)
  test('customer and another admin are open', () => {
    expect(kind({})).toBeNull()
    expect(kind({ role: 'admin' })).toBeNull()
  })
  test('self, guest, organiser, provider and anything else', () => {
    expect(kind({}, A)).toBe('self')
    expect(kind({ role: 'admin' }, A)).toBe('self')
    expect(kind({ is_guest: true })).toBe('guest')
    expect(kind({ role: 'organizer' })).toBe('organizer')
    for (const role of ['provider', 'home_service_provider', 'estate_agent', 'something_new', null]) expect(kind({ role })).toBe('provider')
  })
  test('texts', () => {
    expect(U.LOCK_TEXT.organizer).toBe("Organiser account. Its role and block can't be changed here.")
    expect(U.LOCK_TEXT.provider).toBe("Provider account. Its role and block can't be changed here.")
    expect(U.LOCK_TEXT.guest).toBe('Guest. Nothing to change.')
    expect(U.LOCK_TEXT.self).toBe("This is you. You can't change your own role or block yourself.")
  })
})

describe('card', () => {
  test('last_sign_in_at never survives normalising', () => {
    const c = U.normalizeCard({ ...row(), last_sign_in_at: '2026-12-10T08:00:00Z', platform: 'ios', reports_against: { total: 3, pending: 1 }, reports_filed: { total: 0, pending: 0 } })
    expect(JSON.stringify(c)).not.toMatch(/last_sign_in|2026-12-10T08/)
    expect(c.platform).toBe('ios')
    expect(c.reports_against).toEqual({ total: 3, pending: 1 })
  })
  test('platform words', () => {
    expect([U.platformText('android'), U.platformText('ios'), U.platformText('web'), U.platformText(null), U.platformText('x')]).toEqual(['Android', 'iOS', 'Web', 'Unknown', 'Unknown'])
  })
  test('loadUserCard: a non-object answer is a failure, not an empty card', async () => {
    mockRpc.mockResolvedValueOnce({ data: null, error: null })
    expect((await U.loadUserCard(A)).ok).toBe(false)
  })
})

describe('search order', () => {
  test('only the newest ticket is current', () => {
    const l = U.createLatest()
    const t1 = l.begin()
    const t2 = l.begin()
    expect(l.isCurrent(t1)).toBe(false)
    expect(l.isCurrent(t2)).toBe(true)
  })
})

describe('the Undo hold', () => {
  const dec = (userId, duration = '7d') => ({ key: userId, userId, name: 'Test Person', duration })
  test('commits after 5 s, once', async () => {
    jest.useFakeTimers()
    mockRpc.mockResolvedValue({ data: {}, error: null })
    const onDone = jest.fn(), onSettled = jest.fn()
    U.holdBlock(dec(A), { onDone, onSettled })
    expect(U.isBlockHeld(A)).toBe(true)
    jest.advanceTimersByTime(4999)
    expect(mockRpc).not.toHaveBeenCalled()
    jest.advanceTimersByTime(1)
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    expect(mockRpc).toHaveBeenCalledTimes(1)
    expect(mockRpc).toHaveBeenCalledWith('admin_set_user_blocked', { p_user_id: A, p_duration: '7d' })
    expect(U.isBlockHeld(A)).toBe(false)
    expect(onDone).toHaveBeenCalled()
    jest.advanceTimersByTime(10000)
    expect(mockRpc).toHaveBeenCalledTimes(1)
  })
  test('undo inside the window sends nothing and hands the decision back', () => {
    jest.useFakeTimers()
    U.holdBlock(dec(A), {})
    expect(U.undoBlock()).toMatchObject({ userId: A })
    jest.advanceTimersByTime(6000)
    expect(mockRpc).not.toHaveBeenCalled()
    expect(U.undoBlock()).toBeNull()
  })
  test('a new decision commits the held one at once; flush commits the current one', async () => {
    jest.useFakeTimers()
    mockRpc.mockResolvedValue({ data: {}, error: null })
    U.holdBlock(dec(A, '7d'), {})
    U.holdBlock(dec(B, 'permanent'), {})
    expect(mockRpc).toHaveBeenCalledTimes(1)
    expect(mockRpc).toHaveBeenLastCalledWith('admin_set_user_blocked', { p_user_id: A, p_duration: '7d' })
    await U.flushBlock()
    expect(mockRpc).toHaveBeenCalledTimes(2)
    expect(mockRpc).toHaveBeenLastCalledWith('admin_set_user_blocked', { p_user_id: B, p_duration: 'permanent' })
    await U.flushBlock()
    expect(mockRpc).toHaveBeenCalledTimes(2)
  })
  test('a refusal reaches onFail with the plain sentence, and onSettled still runs', async () => {
    mockRpc.mockResolvedValue({ data: null, error: { message: 'ADMIN raw' } })
    const onFail = jest.fn(), onSettled = jest.fn()
    U.holdBlock(dec(A), { onFail, onSettled })
    await U.flushBlock()
    expect(onFail).toHaveBeenCalledWith(expect.objectContaining({ code: 'ADMIN', message: "Admins can't be blocked. Make them a customer first." }))
    expect(onSettled).toHaveBeenCalled()
  })
  test.each([
    ['7d', 'You cannot post or send messages for 7 days. If you think this is a mistake, email info@getadaapp.com.'],
    ['30d', 'You cannot post or send messages for 30 days. If you think this is a mistake, email info@getadaapp.com.'],
    ['permanent', 'You can no longer post or send messages. If you think this is a mistake, email info@getadaapp.com.'],
  ])('%s: one notice, only after the 5 s and the RPC', async (duration, body) => {
    jest.useFakeTimers()
    mockRpc.mockResolvedValue({ data: {}, error: null })
    const onDone = jest.fn()
    U.holdBlock(dec(A, duration), { onDone })
    jest.advanceTimersByTime(4999)
    expect(mockNotify).not.toHaveBeenCalled()
    jest.advanceTimersByTime(1)
    for (let i = 0; i < 10; i++) await Promise.resolve()
    expect(mockNotify).toHaveBeenCalledTimes(1)
    expect(mockNotify).toHaveBeenCalledWith(A, 'Posting suspended', body)
    expect(onDone).toHaveBeenCalled()
    jest.advanceTimersByTime(10000)
    expect(mockNotify).toHaveBeenCalledTimes(1)
  })
  test('undo sends no notice', () => {
    jest.useFakeTimers()
    U.holdBlock(dec(A), {})
    U.undoBlock()
    jest.advanceTimersByTime(6000)
    expect(mockNotify).not.toHaveBeenCalled()
  })
  test('a failed RPC sends no notice', async () => {
    mockRpc.mockResolvedValue({ data: null, error: { message: 'ADMIN raw' } })
    U.holdBlock(dec(A), { onFail: jest.fn() })
    await U.flushBlock()
    expect(mockNotify).not.toHaveBeenCalled()
  })
  test('unblock sends no notice', async () => {
    mockRpc.mockResolvedValue({ data: {}, error: null })
    expect((await U.setUserBlocked(A, 'none')).ok).toBe(true)
    expect(mockNotify).not.toHaveBeenCalled()
    expect(U.blockNoticeFor('none')).toBeNull()
    expect(U.blockNoticeFor(undefined)).toBeNull()
    expect(U.blockNoticeFor('7d')).toEqual({ title: 'Posting suspended', body: 'You cannot post or send messages for 7 days. If you think this is a mistake, email info@getadaapp.com.' })
  })
  test('a notice that rejects still ends in onDone, not onFail', async () => {
    mockRpc.mockResolvedValue({ data: {}, error: null })
    mockNotify.mockRejectedValue(new Error('push down'))
    const onDone = jest.fn(), onFail = jest.fn(), onSettled = jest.fn()
    U.holdBlock(dec(A), { onDone, onFail, onSettled })
    await U.flushBlock()
    expect(onDone).toHaveBeenCalled()
    expect(onFail).not.toHaveBeenCalled()
    expect(onSettled).toHaveBeenCalled()
  })
  test('toast text', () => {
    expect(U.blockToast('Test Person', '30d')).toBe('Blocked Test Person (30 days)')
    expect(U.blockToast(null, 'permanent')).toBe('Blocked this user (permanent)')
  })
})
