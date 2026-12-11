// The Users tab, rendered: newest sign-ups and their error state, out-of-order search replies, the card and its locked panels,
// the 5 s Undo on a block (Permanent asks first), the role confirm, refusals, and the back ref. rpc is a small held-reply server.
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }))

jest.mock('../utils/adminNotify', () => ({ notifyUser: jest.fn() }))

const mockCalls = []
const mockServer = { recent: [], cards: {}, finds: {}, recentError: null, cardError: null, setBlockedError: null, setRoleError: null, holdRole: null }
const mockHeld = []   // find replies held by hand: { q, release }
jest.mock('../lib/supabase', () => ({
  supabase: {
    rpc: (name, args) => {
      mockCalls.push([name, args])
      if (name === 'admin_recent_signups') return Promise.resolve(mockServer.recentError ? { data: null, error: mockServer.recentError } : { data: mockServer.recent, error: null })
      if (name === 'admin_find_users') return new Promise(res => { mockHeld.push({ q: args.p_q, release: () => res({ data: mockServer.finds[args.p_q] ?? [], error: null }) }) })
      if (name === 'admin_user_card') { if (mockServer.cardError) return Promise.resolve({ data: null, error: mockServer.cardError }); const c = mockServer.cards[args.p_user_id]; return Promise.resolve(c ? { data: c, error: null } : { data: null, error: { message: 'NOT_FOUND' } }) }
      if (name === 'admin_set_user_blocked') {
        if (mockServer.setBlockedError) return Promise.resolve({ data: null, error: mockServer.setBlockedError })
        const c = mockServer.cards[args.p_user_id]
        c.blocked = args.p_duration !== 'none'; c.ugc_banned_until = args.p_duration === 'permanent' ? '2999-12-31T00:00:00Z' : c.blocked ? '2026-12-18T10:00:00Z' : null
        return Promise.resolve({ data: {}, error: null })
      }
      if (name === 'admin_set_user_role') {
        if (mockServer.holdRole) return new Promise(res => { mockServer.holdRole.release = () => res({ data: null, error: mockServer.setRoleError }) })
        if (mockServer.setRoleError) return Promise.resolve({ data: null, error: mockServer.setRoleError })
        mockServer.cards[args.p_user_id].role = args.p_new_role
        return Promise.resolve({ data: { role: args.p_new_role, changed: true }, error: null })
      }
      return Promise.resolve({ data: null, error: { message: 'unexpected' } })
    },
  },
}))

import { createRef } from 'react'
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react-native'
const UsersPanel = require('../components/admin/UsersPanel').default
const { flushBlock, undoBlock } = require('../utils/adminUsers')

const A = '00000000-0000-0000-0000-00000000000a'
const B = '00000000-0000-0000-0000-00000000000b'
const ME = '00000000-0000-0000-0000-0000000000ee'
const user = (id, o = {}) => ({ id, display_name: 'Test Person', email: 'user-a@example.test', role: 'customer', is_guest: false, ugc_banned_until: null, blocked: false, created_at: '2026-12-11T09:00:00Z', ...o })
const card = (id, o = {}) => ({ ...user(id), platform: 'android', last_sign_in_at: '2026-12-10T08:00:00Z', reports_against: { total: 3, pending: 1 }, reports_filed: { total: 2, pending: 0 }, ...o })

const backRef = createRef()
const mount = async () => {
  backRef.current = null
  await render(<UsersPanel selfId={ME} backRef={backRef} />)
}
const rpcNames = () => mockCalls.map(c => c[0])
const openCard = async (name = 'Test Person') => { await fireEvent.press(await screen.findByLabelText(new RegExp(`^${name},`))); await screen.findByLabelText('Back to the list') }

beforeEach(() => {
  mockCalls.length = 0; mockHeld.length = 0
  Object.assign(mockServer, { recent: [user(A)], cards: { [A]: card(A), [B]: card(B, { display_name: null, email: 'user-b@example.test' }) }, finds: {}, recentError: null, cardError: null, setBlockedError: null, setRoleError: null, holdRole: null })
})
afterEach(async () => { undoBlock(); await flushBlock(); jest.useRealTimers() })

describe('newest sign-ups', () => {
  test('asks for 20, shows name, email, role', async () => {
    await mount()
    await screen.findByText('Test Person')
    expect(mockCalls[0]).toEqual(['admin_recent_signups', { p_limit: 20 }])
    expect(screen.getByText('user-a@example.test')).toBeTruthy()
    expect(screen.getByText('Customer')).toBeTruthy()
  })
  test('a failed read is an error with retry, never an empty list', async () => {
    mockServer.recentError = { message: 'boom' }
    await mount()
    await screen.findByText('Users could not be loaded')
    expect(screen.queryByText('No sign-ups yet')).toBeNull()
    mockServer.recentError = null
    await fireEvent.press(screen.getByLabelText('Try again'))
    await screen.findByText('Test Person')
  })
  test('no name -> the muted fallback; blocked pill', async () => {
    mockServer.recent = [user(B, { display_name: null, blocked: true, ugc_banned_until: '2026-12-18T10:00:00Z' })]
    await mount()
    await screen.findByText('No name set')
    expect(screen.getByText('Blocked')).toBeTruthy()
  })
})

describe('search', () => {
  test('under 2 characters never searches; the newest list stays', async () => {
    await mount()
    await screen.findByText('Test Person')
    await fireEvent.changeText(screen.getByLabelText(/^Search users/), 'a ')
    await act(async () => { await new Promise(r => setTimeout(r, 400)) })
    expect(rpcNames()).not.toContain('admin_find_users')
    expect(screen.getByText('Newest sign-ups')).toBeTruthy()
  })
  test('a slower older reply never overwrites a newer one', async () => {
    mockServer.finds = { ab: [user(A, { display_name: 'Old Answer' })], abc: [user(B, { display_name: 'New Answer' })] }
    await mount()
    await screen.findByText('Test Person')
    const input = screen.getByLabelText(/^Search users/)
    await fireEvent.changeText(input, 'ab')
    await waitFor(() => expect(mockHeld.length).toBe(1))
    await fireEvent.changeText(input, 'abc')
    await waitFor(() => expect(mockHeld.length).toBe(2))
    await act(async () => { mockHeld[1].release() })
    await screen.findByText('New Answer')
    await act(async () => { mockHeld[0].release() })
    expect(screen.queryByText('Old Answer')).toBeNull()
    expect(screen.getByText('New Answer')).toBeTruthy()
  })
})

describe('the card', () => {
  test('shows the facts, never the last sign-in', async () => {
    await mount()
    await openCard()
    await screen.findByText('Android')
    expect(screen.getByText('11 Dec 2026')).toBeTruthy()
    expect(screen.getByText('Reports against')).toBeTruthy()
    expect(screen.getByText('1 pending')).toBeTruthy()
    expect(screen.queryByText(/sign-in|2026-12-10|10 Dec/i)).toBeNull()
  })
  test.each([
    ['guest', { is_guest: true }, 'Guest. Nothing to change.'],
    ['organiser', { role: 'organizer' }, "Organiser account. Its role and block can't be changed here."],
    ['provider', { role: 'estate_agent' }, "Provider account. Its role and block can't be changed here."],
  ])('%s -> its locked panel, no actions', async (_, o, text) => {
    mockServer.cards[A] = card(A, o)
    await mount()
    await openCard()
    await screen.findByText(text)
    expect(screen.queryByLabelText('Make admin')).toBeNull()
    expect(screen.queryByLabelText('Block for 7 days')).toBeNull()
  })
  test('the signed-in admin sees "This is you"', async () => {
    mockServer.recent = [user(ME, { role: 'admin' })]
    mockServer.cards[ME] = card(ME, { role: 'admin' })
    await mount()
    await openCard()
    await screen.findByText("This is you. You can't change your own role or block yourself.")
    expect(screen.queryByLabelText('Make customer')).toBeNull()
  })
  test('another admin: Make customer offered, block replaced by the sentence', async () => {
    mockServer.cards[A] = card(A, { role: 'admin' })
    await mount()
    await openCard()
    await screen.findByLabelText('Make customer')
    expect(screen.getByText("Admins can't be blocked. Make them a customer first.")).toBeTruthy()
    expect(screen.queryByLabelText('Block for 7 days')).toBeNull()
  })
  test('a failed first read -> the error sentence with retry', async () => {
    mockServer.cardError = { message: 'network down' }
    await mount()
    await fireEvent.press(await screen.findByLabelText(/^Test Person,/))
    await screen.findByText('This account could not be loaded. Check your connection and try again.')
    expect(screen.getByLabelText('Try again')).toBeTruthy()
  })
  test('a failed refresh with a card shown keeps the card and says so', async () => {
    mockServer.setBlockedError = { message: 'PROVIDER raw' }
    await mount()
    await openCard()
    await screen.findByText('Android')
    mockServer.cardError = { message: 'network down' }
    await fireEvent.press(await screen.findByLabelText('Block for 7 days'))
    await act(async () => { await flushBlock() })
    await screen.findByText('Could not refresh this account. Showing the last read.')
    expect(screen.getByText('Android')).toBeTruthy()
    expect(screen.queryByText('This account could not be loaded. Check your connection and try again.')).toBeNull()
  })
  test('a deleted account -> the sentence, no retry', async () => {
    delete mockServer.cards[A]
    await mount()
    await openCard()
    await screen.findByText('This account no longer exists.')
    expect(screen.queryByLabelText('Try again')).toBeNull()
  })
  test('the back ref closes the card first, then lets the shell go Home', async () => {
    await mount()
    await openCard()
    let r
    await act(async () => { r = backRef.current() })
    expect(r).toBe(true)
    await screen.findByText('Newest sign-ups')
    expect(backRef.current()).toBe(false)
  })
})

describe('block with Undo', () => {
  test('7 days: no confirm, an Undo bar, the call only after 5 s', async () => {
    await mount()
    await openCard()
    await fireEvent.press(await screen.findByLabelText('Block for 7 days'))
    await screen.findByText('Blocked Test Person (7 days)')
    expect(rpcNames()).not.toContain('admin_set_user_blocked')
    await act(async () => { await flushBlock() })
    expect(mockCalls.filter(c => c[0] === 'admin_set_user_blocked')).toEqual([['admin_set_user_blocked', { p_user_id: A, p_duration: '7d' }]])
    await screen.findByText(/^Blocked until 18 Dec 2026/)
  })
  test('Undo sends nothing', async () => {
    await mount()
    await openCard()
    await fireEvent.press(await screen.findByLabelText('Block for 30 days'))
    await fireEvent.press(await screen.findByLabelText('Undo'))
    await act(async () => { await flushBlock() })
    expect(rpcNames()).not.toContain('admin_set_user_blocked')
    expect(screen.queryByText(/^Blocked Test Person/)).toBeNull()
  })
  test('Permanent asks first; Cancel sends nothing; Block then holds', async () => {
    await mount()
    await openCard()
    await fireEvent.press(await screen.findByLabelText('Block for Permanent'))
    await screen.findByText('Block Test Person permanently?')
    expect(screen.getByText("They won't be able to post or send messages until an admin unblocks them.")).toBeTruthy()
    await fireEvent.press(screen.getByText('Cancel'))
    await act(async () => { await flushBlock() })
    expect(rpcNames()).not.toContain('admin_set_user_blocked')
    await act(async () => { await new Promise(r => setTimeout(r, 450)) })   // past the double-tap guard
    await fireEvent.press(screen.getByLabelText('Block for Permanent'))
    await screen.findByText('Block Test Person permanently?')
    await fireEvent.press(screen.getAllByText('Block').pop())
    await screen.findByText('Blocked Test Person (permanent)')
    expect(rpcNames()).not.toContain('admin_set_user_blocked')
    await act(async () => { await flushBlock() })
    await screen.findByText('Blocked permanently', {}, { timeout: 2000 })
  })
  test('a refused block shows the plain sentence and re-reads', async () => {
    mockServer.setBlockedError = { message: 'PROVIDER raw' }
    await mount()
    await openCard()
    await fireEvent.press(await screen.findByLabelText('Block for 7 days'))
    await act(async () => { await flushBlock() })
    await screen.findByText("Provider account. Its role and block can't be changed here.")
    expect(screen.queryByText(/raw/)).toBeNull()
  })
  test('leaving the tab commits the held block (unmount)', async () => {
    await mount()
    await openCard()
    await fireEvent.press(await screen.findByLabelText('Block for 7 days'))
    await screen.unmount()
    await act(async () => { await Promise.resolve() })
    expect(rpcNames()).toContain('admin_set_user_blocked')
  })
  test('Unblock: no confirm, saves at once', async () => {
    mockServer.cards[A] = card(A, { blocked: true, ugc_banned_until: '2026-12-18T10:00:00Z' })
    await mount()
    await openCard()
    await fireEvent.press(await screen.findByLabelText('Unblock'))
    await waitFor(() => expect(mockCalls).toContainEqual(['admin_set_user_blocked', { p_user_id: A, p_duration: 'none' }]))
    await screen.findByLabelText('Block for 7 days')
  })
})

describe('role', () => {
  test('Make admin asks first, then saves and re-reads', async () => {
    await mount()
    await openCard()
    await fireEvent.press(await screen.findByLabelText('Make admin'))
    await screen.findByText('Make Test Person an admin?')
    expect(rpcNames()).not.toContain('admin_set_user_role')
    await fireEvent.press(screen.getAllByText('Make admin').pop())
    await waitFor(() => expect(mockCalls).toContainEqual(['admin_set_user_role', { p_user_id: A, p_new_role: 'admin' }]))
    await screen.findByLabelText('Make customer')
  })
  test('Make customer: its own confirm text', async () => {
    mockServer.cards[A] = card(A, { role: 'admin' })
    await mount()
    await openCard()
    await fireEvent.press(await screen.findByLabelText('Make customer'))
    await screen.findByText('Make Test Person a customer?')
    expect(screen.getByText('They lose admin access at once.')).toBeTruthy()
  })
  test('a refusal -> the plain sentence', async () => {
    mockServer.cards[A] = card(A, { role: 'admin' })
    mockServer.setRoleError = { message: 'LAST_ADMIN: raw detail' }
    await mount()
    await openCard()
    await fireEvent.press(await screen.findByLabelText('Make customer'))
    await fireEvent.press(await screen.findByText('Make Test Person a customer?').then(() => screen.getAllByText('Make customer').pop()))
    await screen.findByText('This is the last admin. Make someone else an admin first.')
    expect(screen.queryByText(/raw detail/)).toBeNull()
  })
  test("a refusal that lands after the admin opened another card is not shown on that card", async () => {
    mockServer.recent = [user(A), user(B, { display_name: 'Other Person', email: 'user-b@example.test' })]
    mockServer.cards[A] = card(A, { role: 'admin' })
    mockServer.cards[B] = card(B, { display_name: 'Other Person', email: 'user-b@example.test' })
    mockServer.setRoleError = { message: 'LAST_ADMIN: raw detail' }
    mockServer.holdRole = {}
    await mount()
    await openCard()
    await fireEvent.press(await screen.findByLabelText('Make customer'))
    await fireEvent.press(await screen.findByText('Make Test Person a customer?').then(() => screen.getAllByText('Make customer').pop()))
    await waitFor(() => expect(mockServer.holdRole.release).toBeDefined())
    await fireEvent.press(screen.getByLabelText('Back to the list'))
    await act(async () => { await new Promise(r => setTimeout(r, 450)) })
    await openCard('Other Person')
    await act(async () => { mockServer.holdRole.release() })
    await act(async () => {})
    expect(screen.queryByText('This is the last admin. Make someone else an admin first.')).toBeNull()
    expect(screen.getByLabelText('Make admin').props.accessibilityState.disabled).toBe(false)
  })
})
