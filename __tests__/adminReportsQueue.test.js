// The Reports tab (components/admin/ReportsQueue.js), rendered with a table-driven supabase mock and fake timers: the 5 s Undo hold,
// what Keep/Remove/Remove-and-block send, when the push goes, refusals, pills, the Open view and its Back.
jest.mock('@expo/vector-icons', () => {
  const { Text } = require('react-native')
  return { Ionicons: ({ name, accessibilityLabel }) => <Text accessibilityLabel={accessibilityLabel}>{`icon:${name}`}</Text> }
})
const mockTables = {}
const mockRpcCalls = []
let mockModerate = { data: { notify: null, author_id: null, ban_duration: null }, error: null }
jest.mock('../lib/supabase', () => {
  const chain = (table, calls) => new Proxy({}, {
    get: (_, k) => {
      if (k === 'then') {
        return res => {
          const key = table === 'content_reports' && calls.includes('neq') ? 'decided' : table
          const r = mockTables[key] ?? {}
          return res({ data: r.data ?? [], count: r.count ?? (r.data ?? []).length, error: r.error ?? null })
        }
      }
      return () => chain(table, [...calls, k])
    },
  })
  return {
    supabase: {
      from: jest.fn(table => chain(table, [])),
      rpc: jest.fn(async (name, args) => {
        if (name === 'admin_content_author') return { data: 'author-1', error: null }
        mockRpcCalls.push([name, args])
        return mockModerate
      }),
    },
  }
})
const mockNotify = jest.fn(async () => {})
jest.mock('../utils/adminNotify', () => ({ notifyUser: (...a) => mockNotify(...a) }))

import { AppState, Alert } from 'react-native'
import { render, screen, fireEvent, act } from '@testing-library/react-native'
import { StyleSheet } from 'react-native'
import { colors } from '../constants/theme'
const ReportsQueue = require('../components/admin/ReportsQueue').default
const { flushDecision } = require('../utils/adminReports')

const flush = () => act(async () => { for (let i = 0; i < 12; i++) await Promise.resolve() })
const tick = ms => act(async () => { jest.advanceTimersByTime(ms); for (let i = 0; i < 12; i++) await Promise.resolve() })
const rep = (id, type, cid, at) => ({ id, content_type: type, content_id: cid, reason: 'spam', details: null, created_at: at, reporter_id: 'rep1' })
const labels = l => screen.queryAllByLabelText(l)
const calls = () => mockRpcCalls.map(c => c[1])

let onCount, backRef, appStateHandler
const mount = async () => {
  const r = await render(<ReportsQueue onReportsCount={onCount} backRef={backRef} />)
  await flush()
  return r
}

beforeEach(() => {
  jest.useFakeTimers()
  for (const k of Object.keys(mockTables)) delete mockTables[k]
  mockRpcCalls.length = 0
  mockNotify.mockClear()
  mockModerate = { data: { notify: null, author_id: null, ban_duration: null }, error: null }
  onCount = jest.fn()
  backRef = { current: null }
  appStateHandler = null
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_, h) => { appStateHandler = h; return { remove: () => {} } })
  mockTables.content_reports = { data: [
    rep('a1', 'review', 'c1', '2026-12-10T01:00:00Z'),
    rep('a2', 'review', 'c1', '2026-12-10T01:30:00Z'),
    rep('b1', 'listing', 'L1', '2026-12-10T02:00:00Z'),
    rep('c1', 'message', 'm1', '2026-12-10T03:00:00Z'),
    rep('d1', 'facility', 'f1', '2026-12-10T04:00:00Z'),
  ] }
  mockTables.decided = { data: [
    { ...rep('x', 'review', 'z1', 'x'), status: 'dismissed', resolved_at: '2026-12-10T05:00:00Z' },
    { ...rep('y', 'review', 'z1', 'y'), status: 'dismissed', resolved_at: '2026-12-10T05:00:00Z' },
    { ...rep('w', 'message', 'z2', 'w'), status: 'actioned', resolved_at: '2026-12-10T06:00:00Z' },
  ] }
  mockTables.profiles = { data: [{ id: 'rep1', full_name: 'Reporter One', display_name: null }, { id: 'u9', full_name: 'Ayse Demir', display_name: 'ay' }, { id: 'seller-1', full_name: null, display_name: 'sofa_seller' }] }
  mockTables.reviews = { data: [{ id: 'c1', comment: 'Rude review', customer_id: null, hidden_at: null, hidden_reason: null }] }
  mockTables.marketplace_listings = { data: [{ id: 'L1', title: 'Old sofa', description: 'Nice', owner_id: 'seller-1', hidden_at: 't', hidden_reason: 'auto_reports', deleted_at: null, status: 'active' }] }
  mockTables.messages = { data: [{ id: 'm1', body: 'the one message', sender_id: 'u9', hidden_at: null, hidden_reason: null, deleted_at: null }] }
  mockTables.facilities = { data: [{ id: 'f1', name: 'Some Clinic', provider_id: 'p1', hidden_at: null, hidden_reason: null }] }
})
afterEach(async () => { await act(async () => { await flushDecision() }); jest.useRealTimers(); jest.restoreAllMocks() })

const pressIn = async (label, i = 0) => { await fireEvent.press(labels(label)[i]); await flush() }

describe('the queue', () => {
  test('one card per item, oldest first, progress counts decided items today and waiting items', async () => {
    await mount()
    expect(screen.getByText('1 kept · 1 removed · 4 left')).toBeTruthy()
    expect(screen.getAllByText('Spam')).toHaveLength(4)
    expect(screen.getByText('“Rude review”')).toBeTruthy()
    expect(labels('Keep')).toHaveLength(4)
  })
  test('pills filter: Review, Ad, Message; facility only under All', async () => {
    await mount()
    await pressIn('Review, 1')
    expect(screen.getByText('“Rude review”')).toBeTruthy()
    expect(screen.queryByText('“the one message”')).toBeNull()
    await pressIn('Ad, 1')
    expect(screen.getByText('“Old sofa — Nice”')).toBeTruthy()
    await pressIn('Message, 1')
    expect(screen.getByText('“the one message”')).toBeTruthy()
    expect(screen.queryByText('“Some Clinic”')).toBeNull()
    await pressIn('All, 4')
    expect(screen.getByText('“Some Clinic”')).toBeTruthy()
  })
  test('an empty queue says "All clear"', async () => {
    mockTables.content_reports = { data: [] }
    await mount()
    expect(screen.getByText('All clear')).toBeTruthy()
    expect(screen.queryByText('Nothing to review')).toBeNull()
  })
  test('a filter with no items says so; the whole queue empty says All clear', async () => {
    mockTables.content_reports = { data: [rep('a1', 'review', 'c1', 't')] }
    await mount()
    await pressIn('Message, 0')
    expect(screen.getByText('Nothing in this filter')).toBeTruthy()
    expect(screen.queryByText('All clear')).toBeNull()
  })
  test('a failed read is an error state with Try again, not an empty list', async () => {
    mockTables.content_reports = { error: { message: 'boom' } }
    await mount()
    expect(screen.getByText('Reports could not be loaded')).toBeTruthy()
    expect(screen.getByText('Check your connection and try again.')).toBeTruthy()
    expect(screen.queryByText('All clear')).toBeNull()
  })
  test('a failed content read is the error state, never "no longer exists"', async () => {
    mockTables.reviews = { error: { message: 'boom' } }
    await mount()
    expect(screen.getByText('Reports could not be loaded')).toBeTruthy()
    expect(screen.queryByText(/no longer exists/)).toBeNull()
  })
  test('a truncated read is the error state too', async () => {
    mockTables.content_reports = { data: [rep('a1', 'review', 'c1', 't')], count: 1500 }
    await mount()
    expect(screen.getByText('Reports could not be loaded')).toBeTruthy()
  })
})

describe('the 5 s hold', () => {
  test('Remove: the card goes at once, no call before 5 s, the call at 5 s', async () => {
    await mount()
    await pressIn('Remove')
    expect(screen.queryByText('“Rude review”')).toBeNull()
    expect(screen.getByText('Removed')).toBeTruthy()
    await tick(4999)
    expect(mockRpcCalls).toHaveLength(0)
    await tick(1)
    expect(calls()).toEqual([{ p_report_id: 'a1', p_action: 'hide', p_ban_duration: null }])
    expect(screen.queryByText('Removed')).toBeNull()
  })
  test('Undo after the commit started says it is too late, not nothing', async () => {
    await mount()
    await pressIn('Remove')
    const R = require('../utils/adminReports')
    jest.spyOn(R, 'undoDecision').mockReturnValueOnce(null)
    await pressIn('Undo')
    expect(screen.getByText('Too late to undo. It is being saved.')).toBeTruthy()
  })
  test('card actions are ignored for 400 ms after a decision', async () => {
    await mount()
    await pressIn('Remove', 0)
    await pressIn('Keep', 0)
    await pressIn('Open', 0)
    expect(screen.getByText('Removed')).toBeTruthy()
    expect(screen.queryByText('Kept and shown again')).toBeNull()
    expect(screen.queryByLabelText('Back to the list')).toBeNull()
    expect(mockRpcCalls).toHaveLength(0)
    await tick(400)
    await pressIn('Keep', 0)
    expect(screen.getByText('Kept and shown again')).toBeTruthy()
  })
  test('Undo within 5 s: the card is back and nothing is sent', async () => {
    await mount()
    await pressIn('Remove')
    await pressIn('Undo')
    expect(screen.getByText('“Rude review”')).toBeTruthy()
    await tick(10000)
    expect(mockRpcCalls).toHaveLength(0)
  })
  test('a new decision commits the pending one at once; one toast at a time', async () => {
    await mount()
    await pressIn('Remove', 0)
    await tick(400)
    await pressIn('Keep', 0)
    expect(calls().map(c => c.p_action)).toEqual(['hide'])
    expect(screen.queryByText('Removed')).toBeNull()
    expect(screen.getByText('Kept and shown again')).toBeTruthy()
  })
  test('leaving the tab commits at once, and the push still goes', async () => {
    mockModerate = { data: { notify: 'removed', author_id: 'author-7', ban_duration: null }, error: null }
    const r = await mount()
    await pressIn('Remove')
    await act(async () => { r.unmount(); for (let i = 0; i < 12; i++) await Promise.resolve() })
    expect(calls()).toHaveLength(1)
    expect(mockNotify).toHaveBeenCalledWith('author-7', 'notifContentRemovedTitle', 'notifContentRemovedBody')
  })
  test('the app going to background commits at once', async () => {
    await mount()
    await pressIn('Remove')
    await act(async () => { appStateHandler('background'); for (let i = 0; i < 12; i++) await Promise.resolve() })
    expect(calls()).toHaveLength(1)
  })
  test('the app coming back to active commits nothing', async () => {
    await mount()
    await pressIn('Remove')
    await act(async () => { appStateHandler('active') })
    expect(mockRpcCalls).toHaveLength(0)
  })
})

describe('what is sent', () => {
  test('Keep on an auto-hidden listing = restore; the seller gets the "visible again" push', async () => {
    mockModerate = { data: { notify: 'restored', author_id: 'seller-1', ban_duration: null }, error: null }
    await mount()
    await pressIn('Ad, 1')
    await pressIn('Keep')
    await tick(5000)
    expect(calls()).toEqual([{ p_report_id: 'b1', p_action: 'restore', p_ban_duration: null }])
    expect(mockNotify).toHaveBeenCalledWith('seller-1', 'notifListingVisibleTitle', 'notifListingVisibleBody')
  })
  test('Keep otherwise = dismiss, and no push', async () => {
    await mount()
    await pressIn('Review, 1')
    await pressIn('Keep')
    await tick(5000)
    expect(calls()).toEqual([{ p_report_id: 'a1', p_action: 'dismiss', p_ban_duration: null }])
    expect(mockNotify).not.toHaveBeenCalled()
  })
  test('an auto-hidden listing offers Remove, which sends hide and the removed push', async () => {
    mockModerate = { data: { notify: 'removed', author_id: 'seller-1', ban_duration: null }, error: null }
    await mount()
    await pressIn('Ad, 1')
    expect(labels('Remove')).toHaveLength(1)
    await pressIn('Remove')
    await tick(5000)
    expect(calls()).toEqual([{ p_report_id: 'b1', p_action: 'hide', p_ban_duration: null }])
    expect(mockNotify).toHaveBeenCalledWith('seller-1', 'notifContentRemovedTitle', 'notifContentRemovedBody')
  })
  test('a listing hidden by an admin offers no Remove', async () => {
    mockTables.marketplace_listings = { data: [{ id: 'L1', title: 'Old sofa', description: 'Nice', owner_id: 'seller-1', hidden_at: 't', hidden_reason: 'admin_removed', deleted_at: null, status: 'active' }] }
    await mount()
    await pressIn('Ad, 1')
    expect(labels('Remove')).toHaveLength(0)
  })
  test('a refusal after leaving the tab is told in an Alert, with no push', async () => {
    mockModerate = { data: null, error: { message: 'PROVIDER_LOCKED' } }
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {})
    const r = await mount()
    await pressIn('Remove')
    await act(async () => { r.unmount(); for (let i = 0; i < 12; i++) await Promise.resolve() })
    expect(calls()).toHaveLength(1)
    expect(mockNotify).not.toHaveBeenCalled()
    expect(alertSpy).toHaveBeenCalledWith('Not saved', 'This author is a business account (provider or organiser). Blocking is locked for these accounts. Nothing was changed.')
  })
  test('a refusal while the tab is open uses the notice, not an Alert', async () => {
    mockModerate = { data: null, error: { message: 'PROVIDER_LOCKED' } }
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {})
    await mount()
    await pressIn('Remove', 0)
    await tick(5000)
    expect(alertSpy).not.toHaveBeenCalled()
  })
  test('a refusal sends no push and brings the card back with its plain message (PROVIDER_LOCKED)', async () => {
    mockModerate = { data: null, error: { message: 'PROVIDER_LOCKED' } }
    await mount()
    await pressIn('Review, 1')
    await pressIn('Open')
    await pressIn('Remove and block author')
    await pressIn('Remove and block author for 7 days')
    await tick(5000)
    expect(calls()).toEqual([{ p_report_id: 'a1', p_action: 'remove_ban', p_ban_duration: '7d' }])
    expect(mockNotify).not.toHaveBeenCalled()
    expect(screen.getByText('“Rude review”')).toBeTruthy()
    expect(screen.getByText('This author is a business account (provider or organiser). Blocking is locked for these accounts. Nothing was changed.')).toBeTruthy()
  })
  test('an unknown/network error: could not be confirmed, card back', async () => {
    mockModerate = { data: null, error: { message: 'Network request failed' } }
    await mount()
    await pressIn('Remove', 0)
    await tick(5000)
    expect(screen.getByText('“Rude review”')).toBeTruthy()
    expect(screen.getByText(/Could not confirm this was saved/)).toBeTruthy()
  })
  test('ALREADY_RESOLVED: the other admin message, list reloaded', async () => {
    mockModerate = { data: null, error: { message: 'ALREADY_RESOLVED' } }
    await mount()
    await pressIn('Remove', 0)
    mockTables.content_reports = { data: [rep('b1', 'listing', 'L1', '2026-12-10T02:00:00Z')] }
    await tick(5000)
    expect(screen.getByText(/Another admin already decided this one/)).toBeTruthy()
    expect(screen.queryByText('“Rude review”')).toBeNull()
  })
  test('the badge is refreshed with the ITEM count after a commit', async () => {
    await mount()
    mockTables.content_reports = { data: [rep('b1', 'listing', 'L1', '2026-12-10T02:00:00Z'), rep('b2', 'listing', 'L1', '2026-12-10T02:10:00Z')] }
    await pressIn('Keep', 0)
    await tick(5000)
    expect(onCount).toHaveBeenLastCalledWith(1, expect.any(Number))
  })
})

describe('progress line', () => {
  test('a failed decided read shows "N left" alone, never a fake 0', async () => {
    mockTables.decided = { error: { message: 'boom' } }
    await mount()
    expect(screen.getByText('4 left')).toBeTruthy()
    expect(screen.queryByText(/kept/)).toBeNull()
  })
  test('Oldest waiting reads in hours against the 24 h SLA; red past 24 h, secondary before', async () => {
    jest.setSystemTime(new Date('2026-12-10T12:00:00Z'))
    await mount()
    const old = screen.getByText('Oldest waiting 11 h')
    expect(screen.getByLabelText(/Oldest waiting 11 h/)).toBeTruthy()
    expect(StyleSheet.flatten(old.props.style).color).toBe(colors.textSecondaryOnPage)
    jest.setSystemTime(new Date('2026-12-11T03:00:00Z'))
    const r = await mount()
    expect(StyleSheet.flatten(screen.getAllByText('Oldest waiting 26 h')[0].props.style).color).toBe(colors.dangerInkOnPage)
  })
  test('nothing left: no Oldest waiting line', async () => {
    mockTables.content_reports = { data: [] }
    await mount()
    expect(screen.queryByText(/Oldest waiting/)).toBeNull()
    expect(screen.getByText('1 kept · 1 removed · 0 left')).toBeTruthy()
  })
})

describe('the card', () => {
  test('type icon with the type name, author name, reason pill and a one-line quote', async () => {
    await mount()
    expect(screen.getByLabelText('Message by Ayse Demir')).toBeTruthy()
    expect(screen.getAllByLabelText('Spam').length).toBeGreaterThan(0)
    expect(screen.getByText('icon:star-outline')).toBeTruthy()
    expect(screen.getByText('icon:pricetag-outline')).toBeTruthy()
    expect(screen.getByText('icon:mail-outline')).toBeTruthy()
    expect(screen.getByText('icon:business-outline')).toBeTruthy()
    expect(screen.getByText('Ayse Demir')).toBeTruthy()
    expect(screen.getByText('sofa_seller')).toBeTruthy()
    expect(screen.getByText('“Rude review”').props.numberOfLines).toBe(1)
    expect(screen.queryByText('MESSAGE')).toBeNull()
  })
  test('a reason pill names the most-reported reason and +N for the rest', async () => {
    mockTables.content_reports = { data: [
      { ...rep('a1', 'review', 'c1', '2026-12-10T01:00:00Z'), reason: 'spam' },
      { ...rep('a2', 'review', 'c1', '2026-12-10T01:10:00Z'), reason: 'offensive' },
      { ...rep('a3', 'review', 'c1', '2026-12-10T01:20:00Z'), reason: 'offensive' },
      { ...rep('a4', 'review', 'c1', '2026-12-10T01:30:00Z'), reason: 'other' },
    ] }
    await mount()
    expect(screen.getByText('Offensive +2')).toBeTruthy()
  })
  test('empty content reads "(no text)"; gone content keeps its line; status chips stay as pills', async () => {
    mockTables.messages = { data: [{ id: 'm1', body: '', sender_id: null, hidden_at: 't', hidden_reason: 'auto_reports', deleted_at: null }] }
    mockTables.facilities = { data: [] }
    await mount()
    expect(screen.getByText('(no text)')).toBeTruthy()
    expect(screen.getByText(/This content no longer exists/)).toBeTruthy()
    expect(screen.getAllByText('Auto-hidden').length).toBeGreaterThan(0)
  })
  test('no author: Deleted account (SET NULL), No owner on record (facility)', async () => {
    mockTables.messages = { data: [{ id: 'm1', body: 'x', sender_id: null, hidden_at: null, hidden_reason: null, deleted_at: null }] }
    mockTables.facilities = { data: [{ id: 'f1', name: 'Some Clinic', provider_id: null, hidden_at: null, hidden_reason: null }] }
    await mount()
    expect(screen.getAllByText('Deleted account').length).toBeGreaterThan(1)
    expect(screen.getByText('No owner on record')).toBeTruthy()
  })
  test('a stand-in author name is quieter than a real one', async () => {
    mockTables.messages = { data: [{ id: 'm1', body: 'x', sender_id: null, hidden_at: null, hidden_reason: null, deleted_at: null }] }
    await mount()
    const real = StyleSheet.flatten(screen.getByText('sofa_seller').props.style)
    const stand = StyleSheet.flatten(screen.getAllByText('Deleted account')[0].props.style)
    expect(real.fontFamily).toBe('Inter_600SemiBold')
    expect(stand.fontFamily).toBe('Inter_400Regular')
    expect(stand.color).toBe(colors.textSecondary)
  })
  test('the reason pill is spoken in words; the card has no Profile chip, Open keeps it', async () => {
    mockTables.content_reports = { data: [
      { ...rep('a1', 'review', 'c1', '2026-12-10T01:00:00Z'), reason: 'spam' },
      { ...rep('a2', 'review', 'c1', '2026-12-10T01:10:00Z'), reason: 'offensive' },
      { ...rep('a3', 'review', 'c1', '2026-12-10T01:20:00Z'), reason: 'other' },
      rep('p1', 'profile', 'u9', '2026-12-10T02:00:00Z'),
    ] }
    mockTables.profiles = { data: [{ id: 'rep1', full_name: 'Reporter One', display_name: null }, { id: 'u9', full_name: 'Ayse Demir', display_name: 'ay' }] }
    await mount()
    expect(screen.getByLabelText('Spam and 2 other reasons')).toBeTruthy()
    expect(screen.queryByText('Profile')).toBeNull()
    await pressIn('Open', 1)
    expect(screen.getByText('Profile')).toBeTruthy()
  })
  test('a failed name read is soft: Name unavailable, the list still loads', async () => {
    mockTables.profiles = { error: { message: 'boom' } }
    await mount()
    expect(screen.getAllByText('Name unavailable').length).toBeGreaterThan(0)
    expect(screen.getByText('“Rude review”')).toBeTruthy()
  })
  test('the Open view carries the same icon and author header', async () => {
    await mount()
    await pressIn('Message, 1')
    await pressIn('Open')
    expect(screen.getByText('icon:mail-outline')).toBeTruthy()
    expect(screen.getByText('Ayse Demir')).toBeTruthy()
  })
})

describe('the tab-bar badge counts live', () => {
  test('after the first load, then down at once on a decision and up again on Undo', async () => {
    await mount()
    expect(onCount).toHaveBeenLastCalledWith(4, expect.any(Number))
    await pressIn('Remove')
    expect(onCount).toHaveBeenLastCalledWith(3, expect.any(Number))
    await pressIn('Undo')
    expect(onCount).toHaveBeenLastCalledWith(4, expect.any(Number))
  })
  test('the post-settle re-read stays the source of truth, minus the decision still held', async () => {
    await mount()
    mockTables.content_reports = { data: mockTables.content_reports.data.filter(r => r.content_id !== 'c1') }
    await pressIn('Remove', 0)
    await tick(400)
    await pressIn('Keep', 0)
    expect(onCount).toHaveBeenLastCalledWith(2, expect.any(Number))
    await tick(0)
    expect(onCount).toHaveBeenLastCalledWith(2, expect.any(Number))
  })
})

describe('the "!" badge sticks', () => {
  test('after a failed settle read, a later local change keeps "!" until a server read succeeds', async () => {
    await mount()
    const real = mockTables.content_reports
    mockTables.content_reports = { error: { message: 'down' } }
    await pressIn('Remove', 0)
    await tick(5000)
    expect(onCount).toHaveBeenLastCalledWith(null, expect.any(Number))
    await pressIn('Keep', 0)
    expect(onCount).toHaveBeenLastCalledWith(null, expect.any(Number))
    await pressIn('Undo')
    expect(onCount).toHaveBeenLastCalledWith(null, expect.any(Number))
    mockTables.content_reports = real
    await tick(400)
    await pressIn('Keep', 0)
    await tick(5000)
    expect(onCount).not.toHaveBeenLastCalledWith(null)
  })
})

const findProp = (n, k) => {
  if (!n || typeof n !== 'object') return null
  if (Array.isArray(n)) { for (const c of n) { const r = findProp(c, k); if (r) return r } return null }
  if (n.props?.[k]) return n.props[k]
  return findProp(n.children, k)
}
describe('QA additions: badge edges', () => {
  test('the badge never goes negative: the server read says 0 while another decision is still held', async () => {
    await mount()
    mockTables.content_reports = { data: [] }
    await pressIn('Remove', 0)
    await tick(400)
    await pressIn('Keep', 0)
    await tick(0)
    const sent = onCount.mock.calls.map(c => c[0])
    expect(sent.filter(n => typeof n === 'number' && n < 0)).toEqual([])
    expect(sent.filter(n => typeof n === 'number').length).toBeGreaterThan(0)
  })
  test('a successful pull-to-refresh clears a stuck "!" with the real count', async () => {
    await mount()
    const real = mockTables.content_reports
    mockTables.content_reports = { error: { message: 'down' } }
    await pressIn('Remove', 0)
    await tick(5000)
    expect(onCount).toHaveBeenLastCalledWith(null, expect.any(Number))
    mockTables.content_reports = real
    await act(async () => { await findProp(screen.toJSON(), 'refreshControl').props.onRefresh() })
    await flush()
    const last = onCount.mock.calls[onCount.mock.calls.length - 1][0]
    expect(typeof last).toBe('number')
  })
})

describe('the Open view', () => {
  test('a message report shows only that message, every reason, the reporter, and the status chips', async () => {
    await mount()
    await pressIn('Message, 1')
    await pressIn('Open')
    expect(screen.getByText('the one message')).toBeTruthy()
    expect(screen.getByText(/Reporter One/)).toBeTruthy()
    expect(screen.getByText('Spam')).toBeTruthy()
  })
  test('Back: closes the Open view and says so; with nothing open it says false', async () => {
    await mount()
    await pressIn('Open', 0)
    expect(screen.getByLabelText('Back to the list')).toBeTruthy()
    let r
    await act(async () => { r = backRef.current() })
    expect(r).toBe(true)
    expect(screen.queryByLabelText('Back to the list')).toBeNull()
    expect(backRef.current()).toBe(false)
  })
  test('block is not offered for a facility', async () => {
    await mount()
    await pressIn('All, 4')
    await pressIn('Open', 3)
    expect(labels('Remove and block author')).toHaveLength(0)
    expect(labels('Keep')).toHaveLength(1)
  })
})

describe('QA additions: hold edges', () => {
  test('the app going to inactive commits at once, and the 5 s timer does not commit it a second time', async () => {
    await mount()
    await pressIn('Remove')
    await act(async () => { appStateHandler('inactive'); for (let i = 0; i < 12; i++) await Promise.resolve() })
    expect(calls()).toHaveLength(1)
    await tick(10000)
    expect(calls()).toHaveLength(1)
  })
  test('background then unmount is still one call', async () => {
    const r = await mount()
    await pressIn('Remove')
    await act(async () => { appStateHandler('background'); for (let i = 0; i < 12; i++) await Promise.resolve() })
    await act(async () => { r.unmount(); for (let i = 0; i < 12; i++) await Promise.resolve() })
    await tick(10000)
    expect(calls()).toHaveLength(1)
  })
  test('Undo, then a new decision: the first (cancelled) timer must not commit the second one early', async () => {
    await mount()
    await pressIn('Remove', 0)
    await pressIn('Undo')
    await tick(2000)
    await pressIn('Keep', 0)
    await tick(3500)
    expect(mockRpcCalls).toHaveLength(0)
    await tick(1500)
    expect(mockRpcCalls).toHaveLength(1)
  })
})

describe('QA additions: block durations and pill members through the UI', () => {
  test.each([['7 days', '7d'], ['30 days', '30d'], ['Permanent', 'permanent']])('Remove and block for %s sends remove_ban with %s', async (label, key) => {
    await mount()
    await pressIn('Review, 1')
    await pressIn('Open')
    await pressIn('Remove and block author')
    await pressIn(`Remove and block author for ${label}`)
    if (key === 'permanent') await pressIn('Block')
    await tick(5000)
    expect(calls()).toEqual([{ p_report_id: 'a1', p_action: 'remove_ban', p_ban_duration: key }])
  })
  test('the permanent-block dialog does not outlive the open item (reload removes it), the next card opens without it', async () => {
    mockModerate = { data: null, error: { message: 'ALREADY_RESOLVED' } }
    await mount()
    await pressIn('Remove', 1)
    await tick(400)
    await pressIn('Open')
    await pressIn('Remove and block author')
    await pressIn('Remove and block author for Permanent')
    expect(screen.queryByText(/permanently\?/)).toBeTruthy()
    mockTables.content_reports = { data: [rep('c1', 'message', 'm1', '2026-12-10T03:00:00Z'), rep('d1', 'facility', 'f1', '2026-12-10T04:00:00Z')] }
    await tick(5000)
    await pressIn('Open')
    expect(screen.queryByText(/permanently\?/)).toBeNull()
  })
  test('a double tap on the permanent Block sends one hold and one remove_ban', async () => {
    await mount()
    await pressIn('Review, 1')
    await pressIn('Open')
    await pressIn('Remove and block author')
    await pressIn('Remove and block author for Permanent')
    const btn = labels('Block')[0]
    await act(async () => { fireEvent.press(btn); fireEvent.press(btn) })
    await flush()
    await tick(5000)
    expect(calls()).toEqual([{ p_report_id: 'a1', p_action: 'remove_ban', p_ban_duration: 'permanent' }])
  })
  test('the Review pill also holds a question and an answer; Ad holds a vehicle', async () => {
    mockTables.content_reports = { data: [
      rep('q1', 'question', 'q', '2026-12-10T01:00:00Z'), rep('n1', 'answer', 'a', '2026-12-10T02:00:00Z'),
      rep('v1', 'vehicle', 'v', '2026-12-10T03:00:00Z'), rep('p1', 'profile', 'pr', '2026-12-10T04:00:00Z'),
    ] }
    await mount()
    expect(screen.getByLabelText('All, 4')).toBeTruthy()
    expect(screen.getByLabelText('Review, 2')).toBeTruthy()
    expect(screen.getByLabelText('Ad, 1')).toBeTruthy()
    expect(screen.getByLabelText('Message, 0')).toBeTruthy()
  })
})

describe('Permanent block confirm', () => {
  const toPermanent = async (pill = 'Message, 1') => {
    await mount()
    await pressIn(pill)
    await pressIn('Open')
    await pressIn('Remove and block author')
    await pressIn('Remove and block author for Permanent')
  }
  test('Permanent asks first, with the author name; nothing is sent or toasted yet', async () => {
    await toPermanent()
    expect(screen.getByText('Block Ayse Demir permanently?')).toBeTruthy()
    expect(screen.getByText("They won't be able to post or send messages until an admin unblocks them.")).toBeTruthy()
    expect(labels('Cancel')).toHaveLength(1)
    expect(labels('Block')).toHaveLength(1)
    await tick(10000)
    expect(mockRpcCalls).toHaveLength(0)
    expect(screen.queryByText(/Removed and blocked/)).toBeNull()
  })
  test('a fallback author reads "this author"', async () => {
    await toPermanent('Review, 1')
    expect(screen.getByText('Block this author permanently?')).toBeTruthy()
  })
  test('Cancel: no call, no toast, the Open view stays', async () => {
    await toPermanent()
    await pressIn('Cancel')
    expect(screen.queryByText('Block Ayse Demir permanently?')).toBeNull()
    expect(screen.getByLabelText('Back to the list')).toBeTruthy()
    expect(screen.queryByText(/Removed and blocked/)).toBeNull()
    await tick(10000)
    expect(mockRpcCalls).toHaveLength(0)
  })
  test('Block: card leaves, 5 s Undo window, exactly one remove_ban permanent', async () => {
    await toPermanent()
    await pressIn('Block')
    expect(screen.getByText('Removed and blocked (permanent)')).toBeTruthy()
    expect(screen.queryByLabelText('Back to the list')).toBeNull()
    await tick(4999)
    expect(mockRpcCalls).toHaveLength(0)
    await tick(1)
    expect(calls()).toEqual([{ p_report_id: 'c1', p_action: 'remove_ban', p_ban_duration: 'permanent' }])
  })
  test('Undo inside the window makes no call', async () => {
    await toPermanent()
    await pressIn('Block')
    await tick(4000)
    await pressIn('Undo')
    await tick(10000)
    expect(mockRpcCalls).toHaveLength(0)
  })
  test('7 days and 30 days need no confirm', async () => {
    await mount()
    await pressIn('Message, 1')
    await pressIn('Open')
    await pressIn('Remove and block author')
    await pressIn('Remove and block author for 7 days')
    expect(labels('Block')).toHaveLength(0)
    expect(screen.getByText('Removed and blocked (7 days)')).toBeTruthy()
  })
  test('Back closes the dialog first, then the Open view', async () => {
    await toPermanent()
    let handled
    await act(async () => { handled = backRef.current() })
    expect(handled).toBe(true)
    expect(screen.queryByText('Block Ayse Demir permanently?')).toBeNull()
    expect(screen.getByLabelText('Back to the list')).toBeTruthy()
    await act(async () => { backRef.current() })
    expect(screen.queryByLabelText('Back to the list')).toBeNull()
  })
})
