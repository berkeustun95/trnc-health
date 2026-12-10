// The race behind "All clear, then 6 s later 1 thing needs you again": a count read that STARTED while a decision was held or in flight
// (so it saw the item pending) resolved after the decision settled and pushed the stale 1 into Home and the badge. AdminScreen is
// rendered whole; content_reports pending reads are GATED (each answers what was true when it started, released by hand), and the
// admin_moderate_report call is a deferred promise.
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default)
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null, Feather: () => null }))
jest.mock('../utils/useKeyboardTop', () => ({ __esModule: true, default: () => null }))
jest.mock('../screens/GaragesScreen', () => ({ __esModule: true, default: () => null }))
jest.mock('../utils/signOut', () => ({ signOutThisDevice: jest.fn() }))
jest.mock('../utils/loadEateryPartners', () => ({ loadEateryPartners: jest.fn(async () => ({ rows: [], error: null })) }))

const mockTables = {}
const mockRpc = {}
const mockGate = { on: false, pending: [] }
const mockModerate = { settle: null }
jest.mock('../lib/supabase', () => {
  const chain = (table, calls) => new Proxy({}, {
    get: (_, k) => {
      if (k === 'then') {
        return res => {
          const r = mockTables[table] ?? {}
          const answer = { data: r.data ?? [], count: r.count ?? 0, error: r.error ?? null }
          if (table === 'content_reports' && !calls.includes('neq') && mockGate.on) { mockGate.pending.push(() => res(answer)); return undefined }
          return res(answer)
        }
      }
      return () => chain(table, [...calls, k])
    },
  })
  return {
    supabase: {
      from: jest.fn(table => chain(table, [])),
      rpc: jest.fn(name => {
        if (name === 'admin_moderate_report') return new Promise(r => { mockModerate.settle = r })
        return Promise.resolve(name in mockRpc ? mockRpc[name] : { data: null, error: { code: 'PGRST202', message: 'missing' } })
      }),
      functions: { invoke: jest.fn(async () => ({ data: null, error: null })) },
      auth: { signOut: jest.fn() },
    },
  }
})
jest.mock('../utils/adminNotify', () => ({ notifyUser: jest.fn(async () => {}) }))

import { render, screen, fireEvent, waitFor, act } from '@testing-library/react-native'
const AdminScreen = require('../screens/AdminScreen').default
const R = require('../utils/adminReports')
jest.setTimeout(30000)

const pending = n => ({ count: n, data: Array.from({ length: n }, (_, i) => ({ content_type: 'review', content_id: `c${i}`, created_at: `2026-12-10T0${i % 10}:00:00Z` })) })
const okJob = key => ({ key, runner: 'github', kind: 'sync', switchable: true, paused: false, state: 'ok', attention: false, schedule: 'daily', last_run: null })
const MODERATE_OK = { data: { notify: null, author_id: null, ban_duration: null }, error: null }
const settle = async () => { await act(async () => { for (let i = 0; i < 30; i++) await Promise.resolve() }) }
const tick = async ms => { await act(async () => { jest.advanceTimersByTime(ms) }); await settle() }
const releaseReads = async () => { const fns = mockGate.pending.splice(0); await act(async () => { fns.forEach(f => f()) }); await settle() }
const tab = label => screen.getAllByRole('tab').find(n => String(n.props.accessibilityLabel).startsWith(label))
const selectedTab = () => screen.getAllByRole('tab').filter(n => n.props.accessibilityState.selected).map(n => String(n.props.accessibilityLabel).split(',')[0])
const headline = () => screen.getByRole('header').props.children
const badge = () => String(tab('Reports').props.accessibilityLabel)

const mount = async () => {
  await render(<AdminScreen session={{ user: { id: 'admin-1' } }} lang="Turkish" />)
  await waitFor(() => expect(screen.queryByRole('header')).not.toBeNull())
}
// Home shows 1, Reports -> Keep (held), leave the tab (commit starts, RPC pending), Home's read and the badge read start and resolve
const holdThenLeave = async () => {
  mockTables.content_reports = pending(1)
  await mount()
  expect(headline()).toBe('1 thing needs you')
  await fireEvent.press(tab('Reports'))
  await waitFor(() => expect(selectedTab()).toEqual(['Reports']))
  await waitFor(() => expect(screen.queryAllByLabelText('Keep').length).toBeGreaterThan(0))
  await fireEvent.press(screen.getAllByLabelText('Keep')[0])
  mockGate.on = true
  await fireEvent.press(tab('Home'))
  await waitFor(() => expect(selectedTab()).toEqual(['Home']))
  await settle()
  expect(mockGate.pending.length).toBeGreaterThan(0)
  await releaseReads()
}

beforeEach(() => {
  jest.useFakeTimers()
  for (const k of Object.keys(mockTables)) delete mockTables[k]
  for (const k of Object.keys(mockRpc)) delete mockRpc[k]
  mockGate.on = false
  mockGate.pending = []
  mockModerate.settle = null
  mockRpc.admin_data_jobs = { data: [okJob('job_ok')], error: null }
  mockRpc.admin_partner_directory = { data: [{ off: false }], error: null }
  mockRpc.admin_user_counts = { data: { total: 1, new_today: 0, new_week: 0, new_month: 0, daily: [], accounts: 1, guests: 0, platform_ios: 0, platform_android: 0, platform_unknown: 1 }, error: null }
  mockTables.content_reports = { count: 0 }
  mockTables.vehicles = { count: 0 }
  mockTables.marketplace_photos = { count: 0 }
})
afterEach(async () => { await act(async () => { await R.flushDecision() }); jest.useRealTimers() })

describe('a read that started while the decision was open', () => {
  test('Keep, leave the tab, reads resolve with the item still pending, RPC OK: Home and the badge stay at 0', async () => {
    await holdThenLeave()
    expect(headline()).toBe('All clear')
    expect(badge()).toBe('Reports')
    mockTables.content_reports = pending(0)
    await act(async () => { mockModerate.settle(MODERATE_OK) })
    await settle()
    await releaseReads()
    expect(headline()).toBe('All clear')
    expect(badge()).toBe('Reports')
    await tick(10000)
    await releaseReads()
    expect(headline()).toBe('All clear')
    expect(badge()).toBe('Reports')
  })

  test('the RPC resolves first, then the stale reads land: still 0', async () => {
    mockTables.content_reports = pending(1)
    await mount()
    await fireEvent.press(tab('Reports'))
    await waitFor(() => expect(screen.queryAllByLabelText('Keep').length).toBeGreaterThan(0))
    await fireEvent.press(screen.getAllByLabelText('Keep')[0])
    mockGate.on = true
    await fireEvent.press(tab('Home'))
    await waitFor(() => expect(selectedTab()).toEqual(['Home']))
    await settle()
    mockTables.content_reports = pending(0)
    await act(async () => { mockModerate.settle(MODERATE_OK) })
    await settle()
    await releaseReads()
    await tick(10000)
    await releaseReads()
    expect(headline()).toBe('All clear')
    expect(badge()).toBe('Reports')
  })

  test('a FAILED commit in the same order brings the count back to 1', async () => {
    await holdThenLeave()
    await act(async () => { mockModerate.settle({ data: null, error: { message: 'boom' } }) })
    await settle()
    await releaseReads()
    await tick(10000)
    await releaseReads()
    expect(headline()).toBe('1 thing needs you')
    expect(badge()).toBe('Reports, 1 waiting')
  })

  test('a new report on the same content, read AFTER the commit, is counted', async () => {
    await holdThenLeave()
    mockTables.content_reports = pending(0)
    await act(async () => { mockModerate.settle(MODERATE_OK) })
    await settle()
    await releaseReads()
    expect(headline()).toBe('All clear')
    mockTables.content_reports = pending(1)
    await fireEvent.press(tab('Users'))
    await fireEvent.press(tab('Home'))
    await settle()
    await releaseReads()
    expect(headline()).toBe('1 thing needs you')
    expect(badge()).toBe('Reports, 1 waiting')
  })
})

describe('the queue reload', () => {
  const item = { key: 'review:c0', contentType: 'review', contentId: 'c0', content: {}, reports: [{ id: 'r1' }] }
  test('a reload that started while the decision was in flight does not bring the card back', async () => {
    mockTables.content_reports = { count: 1, data: [{ id: 'r1', content_type: 'review', content_id: 'c0', reason: 'spam', details: null, created_at: '2026-12-10T01:00:00Z', reporter_id: 'p1' }] }
    R.holdDecision({ key: item.key, item, action: 'dismiss', banDuration: null }, {})
    mockGate.on = true
    const flushing = R.flushDecision()
    const reload = R.loadReportItems()
    await settle()
    mockTables.content_reports = { count: 0, data: [] }
    await act(async () => { mockModerate.settle(MODERATE_OK) })
    await flushing
    await releaseReads()
    expect(await reload).toEqual([])
  })
  test('a FAILED commit: the card is not excluded by a read that starts after it', async () => {
    mockTables.content_reports = { count: 1, data: [{ id: 'r1', content_type: 'review', content_id: 'c0', reason: 'spam', details: null, created_at: '2026-12-10T01:00:00Z', reporter_id: 'p1' }] }
    R.holdDecision({ key: item.key, item, action: 'dismiss', banDuration: null }, {})
    mockGate.on = true
    const flushing = R.flushDecision()
    await settle()
    await act(async () => { mockModerate.settle({ data: null, error: { message: 'boom' } }) })
    await flushing
    const reload = R.loadReportItems()
    await settle()
    await releaseReads()
    expect((await reload).map(i => i.key)).toEqual(['review:c0'])
  })
})

describe('a decision that was UNDONE or FAILED while a read was running', () => {
  const row = { id: 'r1', content_type: 'review', content_id: 'c0', reason: 'spam', details: null, created_at: '2026-12-10T01:00:00Z', reporter_id: 'p1' }
  const item = { key: 'review:c0', contentType: 'review', contentId: 'c0', content: {}, reports: [{ id: 'r1' }] }
  const findProp = (n, k) => {
    if (!n || typeof n !== 'object') return null
    if (Array.isArray(n)) { for (const c of n) { const r = findProp(c, k); if (r) return r } return null }
    if (n.props?.[k]) return n.props[k]
    return findProp(n.children, k)
  }
  test('held, reads start, Undo, reads land: the item is in both results', async () => {
    mockTables.content_reports = { count: 1, data: [row] }
    R.holdDecision({ key: item.key, item, action: 'hide', banDuration: null }, {})
    mockGate.on = true
    const pendingRead = R.loadPendingItems()
    const itemsRead = R.loadReportItems()
    await settle()
    R.undoDecision()
    await releaseReads()
    expect((await pendingRead).count).toBe(1)
    expect((await itemsRead).map(i => i.key)).toEqual(['review:c0'])
  })
  test('in flight, reads start, the RPC fails, reads land: the item is in both results', async () => {
    mockTables.content_reports = { count: 1, data: [row] }
    R.holdDecision({ key: item.key, item, action: 'hide', banDuration: null }, {})
    const flushing = R.flushDecision()
    mockGate.on = true
    const pendingRead = R.loadPendingItems()
    const itemsRead = R.loadReportItems()
    await settle()
    await act(async () => { mockModerate.settle({ data: null, error: { message: 'boom' } }) })
    await flushing
    await releaseReads()
    expect((await pendingRead).count).toBe(1)
    expect((await itemsRead).map(i => i.key)).toEqual(['review:c0'])
  })
  test('rendered: Keep, pull to refresh, Undo, the refresh lands: the card is back and stays', async () => {
    mockTables.content_reports = pending(1)
    await mount()
    await fireEvent.press(tab('Reports'))
    await waitFor(() => expect(screen.queryAllByLabelText('Keep').length).toBeGreaterThan(0))
    await fireEvent.press(screen.getAllByLabelText('Keep')[0])
    mockGate.on = true
    await act(async () => { findProp(screen.toJSON(), 'refreshControl').props.onRefresh() })
    await settle()
    await fireEvent.press(screen.getAllByLabelText('Undo')[0])
    await settle()
    await releaseReads()
    expect(screen.queryAllByLabelText('Keep').length).toBeGreaterThan(0)
    expect(badge()).toBe('Reports, 1 waiting')
  })
  test('rendered: Keep, leave the tab, reads start, the RPC fails, reads land: Home shows 1', async () => {
    mockTables.content_reports = pending(1)
    await mount()
    await fireEvent.press(tab('Reports'))
    await waitFor(() => expect(screen.queryAllByLabelText('Keep').length).toBeGreaterThan(0))
    await fireEvent.press(screen.getAllByLabelText('Keep')[0])
    mockGate.on = true
    await fireEvent.press(tab('Home'))
    await waitFor(() => expect(selectedTab()).toEqual(['Home']))
    await settle()
    expect(mockGate.pending.length).toBeGreaterThan(0)
    await act(async () => { mockModerate.settle({ data: null, error: { message: 'boom' } }) })
    await settle()
    await releaseReads()
    expect(headline()).toBe('1 thing needs you')
    expect(badge()).toBe('Reports, 1 waiting')
  })
})

describe('read tickets', () => {
  test('an older read never overwrites a newer count', () => {
    const set = jest.fn()
    const apply = R.countApplier(set)
    const older = R.nextReadSeq()
    const live = R.nextReadSeq()
    apply(0, live)
    apply(1, older)
    expect(set.mock.calls).toEqual([[0]])
    apply(2, R.nextReadSeq())
    expect(set).toHaveBeenLastCalledWith(2)
  })
})

describe('the confirmed-key memory is bounded to 2 minutes', () => {
  const mk = id => ({ key: `review:${id}`, contentType: 'review', contentId: id, content: {}, reports: [{ id: `r-${id}` }] })
  const rows = ['p0', 'p1'].map(id => ({ id: `r-${id}`, content_type: 'review', content_id: id, reason: 'spam', details: null, created_at: '2026-12-10T01:00:00Z', reporter_id: 'p1' }))
  const confirm = async id => {
    R.holdDecision({ key: `review:${id}`, item: mk(id), action: 'dismiss', banDuration: null }, {})
    const flushing = R.flushDecision()
    await settle()
    await act(async () => { mockModerate.settle(MODERATE_OK) })
    await flushing
  }
  // read R starts while both are pending (gated); p0 is confirmed, `gapMs` passes, p1 is confirmed, then R lands
  const run = async gapMs => {
    mockTables.content_reports = { count: 2, data: rows }
    mockGate.on = true
    const read = R.loadPendingItems()
    await settle()
    await confirm('p0')
    await tick(gapMs)
    await confirm('p1')
    await releaseReads()
    return (await read).count
  }
  test('within 2 minutes a confirmed key still excludes a read that started before it', async () => {
    expect(await run(60000)).toBe(0)
  })
  test('after 2 minutes the next commit prunes it (memory stays bounded)', async () => {
    expect(await run(180000)).toBe(1)
  })
})
