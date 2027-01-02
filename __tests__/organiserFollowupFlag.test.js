// QA probe for PR 848 (read-only checks on the follow-up): flag off = no organiser request; admin Home read failures; crafted push payloads;
// the alert while a decision runs. Each test prints the raw values it compares.
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default)
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null, Feather: () => null }))
jest.mock('../utils/useKeyboardTop', () => ({ __esModule: true, default: () => null }))
jest.mock('../screens/GaragesScreen', () => ({ __esModule: true, default: () => null }))
jest.mock('../utils/signOut', () => ({ signOutThisDevice: jest.fn() }))
jest.mock('../utils/loadEateryPartners', () => ({ loadEateryPartners: jest.fn(async () => ({ rows: [], error: null })) }))
jest.mock('../constants/redesign', () => {
  const real = jest.requireActual('../constants/redesign')
  const m = { ...real, __esModule: true }
  Object.defineProperty(m, 'EVENTS_ORGANISER', { get: () => global.__orgFlag !== false })
  return m
})

const mockTables = {}
const mockRpc = {}
const mockFromCalls = []
const mockRpcCalls = []
jest.mock('../lib/supabase', () => {
  const chain = table => new Proxy({}, {
    get: (_, k) => {
      if (k === 'then') return res => {
        const r = mockTables[table] ?? {}
        if (r.throws) throw new Error('network down')
        return res({ data: r.data ?? [], count: r.count ?? 0, error: r.error ?? null })
      }
      return () => chain(table)
    },
  })
  return { supabase: {
    from: jest.fn(table => { mockFromCalls.push(table); return chain(table) }),
    rpc: jest.fn(name => { mockRpcCalls.push(name); return Promise.resolve(name in mockRpc ? mockRpc[name] : { data: null, error: { code: 'PGRST202', message: 'missing' } }) }),
    functions: { invoke: jest.fn(async () => ({ data: null, error: null })) },
    auth: { signOut: jest.fn() },
  } }
})

import { render, screen, waitFor } from '@testing-library/react-native'
const AdminScreen = require('../screens/AdminScreen').default
jest.setTimeout(30000)

const okJob = key => ({ key, runner: 'github', kind: 'sync', switchable: true, paused: false, state: 'ok', attention: false, schedule: 'daily', last_run: null })
const mount = async () => {
  await render(<AdminScreen session={{ user: { id: 'admin-1' } }} lang="Turkish" />)
  await waitFor(() => expect(screen.queryByRole('header')).not.toBeNull())
}
const headline = () => screen.getByRole('header').props.children
const text = () => { const out = []; const walk = n => { if (n == null) return; if (typeof n === 'string') { out.push(n); return } if (Array.isArray(n)) { n.forEach(walk); return } walk(n.children) }; walk(screen.toJSON()); return out.join('\n') }

beforeEach(() => {
  global.__orgFlag = true
  for (const k of Object.keys(mockTables)) delete mockTables[k]
  for (const k of Object.keys(mockRpc)) delete mockRpc[k]
  mockFromCalls.length = 0; mockRpcCalls.length = 0
  mockRpc.admin_data_jobs = { data: [okJob('j')], error: null }
  mockRpc.admin_partner_directory = { data: [{ off: false }], error: null }
  mockRpc.admin_user_counts = { data: { total: 1, new_today: 0, new_week: 0, new_month: 0, daily: [], accounts: 1, guests: 0, platform_ios: 0, platform_android: 0, platform_unknown: 1 }, error: null }
  mockTables.content_reports = { count: 0 }; mockTables.vehicles = { count: 0 }; mockTables.marketplace_photos = { count: 0 }
})

describe('flag off: no organiser request, Home unchanged for admins', () => {
  test('EVENTS_ORGANISER false: admin Home never reads event_submissions, even with rows waiting; headline stays All clear', async () => {
    global.__orgFlag = false
    mockTables.event_submissions = { count: 7, data: [{ submitted_at: '2026-12-01T00:00:00Z' }] }
    await mount()
    console.log('flag off: from() tables =', JSON.stringify([...new Set(mockFromCalls)]), 'headline =', headline())
    expect(mockFromCalls).not.toContain('event_submissions')
    expect(headline()).toBe('All clear')
    expect(text()).not.toMatch(/Organiser events/)
  })
  test('control: flag on reads event_submissions and shows the row (so the flag-off assertion can go red)', async () => {
    mockTables.event_submissions = { count: 7, data: [{ submitted_at: '2026-12-01T00:00:00Z' }] }
    await mount()
    console.log('flag on: from() tables =', JSON.stringify([...new Set(mockFromCalls)]), 'headline =', headline())
    expect(mockFromCalls).toContain('event_submissions')
    expect(text()).toContain('Organiser events to review')
  })
})

describe('admin Home with the organiser read failing is an error, never All clear', () => {
  test.each([
    ['PostgREST error', { error: { message: 'boom' } }],
    ['thrown (offline)', { throws: true }],
  ])('%s', async (_n, tbl) => {
    mockTables.event_submissions = tbl
    await mount()
    console.log('events read =', _n, '| headline =', headline())
    expect(headline()).not.toBe('All clear')
    expect(text()).toContain('Organiser events queue could not be checked')
    expect(text()).toContain('Pull down to try again')
  })
  test('zero waiting: All clear and no organiser row', async () => {
    mockTables.event_submissions = { count: 0, data: [] }
    await mount()
    expect(headline()).toBe('All clear')
    expect(text()).not.toMatch(/Organiser events/)
  })
})

describe('crafted push payloads', () => {
  const load = () => { let m; jest.isolateModules(() => { m = require('../utils/notificationRoute') }); return m.adminPushRequest }
  test.each([
    [{ screen: 'admin', tab: 'Events' }], [{ screen: 'admin', tab: 'EVENTS' }], [{ screen: 'admin', tab: ' events' }], [{ screen: 'admin', tab: 'events ' }],
    [{ screen: 'admin', tab: ['events'] }], [{ screen: 'admin', tab: { x: 1 } }], [{ screen: 'admin', tab: 1 }], [{ screen: 'admin' }], [{ screen: 'Admin', tab: 'events' }],
    [{ screen: ['admin'], tab: 'events' }], [{ tab: 'events' }], [null], [undefined], ['admin'], [42],
  ])('%j opens nothing', data => { const got = load()(data); console.log(JSON.stringify(data), '->', JSON.stringify(got)); expect(got).toBeNull() })
  test('exact payload, extra keys ignored, no prototype keys leak', () => {
    expect(load()({ screen: 'admin', tab: 'events', at: 'x', view: '__proto__' })).toEqual({ tab: 'Events' })
    expect(load()({ screen: 'admin', tab: '__proto__' })).toBeNull()
  })
})

describe('App.js: a non-admin never sees the Events tab from the push', () => {
  test('the request is only consumed inside AdminScreen (App passes openRequest to AdminScreen only)', () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'App.js'), 'utf8')
    const uses = src.split('\n').map((l, i) => [i + 1, l]).filter(([, l]) => /openRequest=\{adminOpen\}/.test(l))
    console.log('openRequest={adminOpen} at App.js lines', uses.map(u => u[0]).join(','))
    expect(uses.length).toBe(1)
  })
})

describe('Events tab', () => {
  const React = require('react')
  const TestRenderer = require('react-test-renderer')
  const { act } = TestRenderer
  const settle = async () => { for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve() }) }
  const mountTab = async props => {
    const { EventsTab } = require('../screens/AdminScreen')
    mockRpc.admin_event_review_queue = { data: [item], error: null }
    mockRpc.admin_hidden_events = { data: [], error: null }
    let r
    await act(async () => { r = TestRenderer.create(React.createElement(EventsTab, props)) })
    await settle()
    return r
  }
  const item = { id: '11111111-1111-4111-8111-111111111111', kind: 'new', version: 2, title: 'Jazz Night', start_date: '2099-12-26T19:00:00Z', venue_name: 'Sahne Bar',
    organizer_name: 'Sahne Bar', submitted_at: '2026-12-20T10:00:00Z', starts_within_24h: false, resent: false, prev_fix_items: [], photos: [], private_object_etags: [] }

  test('flag off: the Events tab asks for no organiser data, and an alert (openAt) changes nothing visible or requested', async () => {
    global.__orgFlag = false
    const r = await mountTab({})
    const before = mockRpcCalls.filter(c => /event_review|hidden_events/.test(c)).length
    const fromBefore = mockFromCalls.filter(c => c === 'event_submissions').length
    await act(async () => { r.update(React.createElement(require('../screens/AdminScreen').EventsTab, { openAt: 99 })) })
    await settle()
    const after = mockRpcCalls.filter(c => /event_review|hidden_events/.test(c)).length
    console.log('flag off: organiser rpc calls before/after alert =', before, after, '| event_submissions reads =', fromBefore, mockFromCalls.filter(c => c === 'event_submissions').length)
    expect([before, after]).toEqual([0, 0])
    expect(mockFromCalls).not.toContain('event_submissions')
    await act(async () => { r.unmount() })
  })

  test('alert tapped while the Review screen is open: the screen stays open and is not remounted; the list is read again', async () => {
    const r = await mountTab({})
    const Review = require('../components/admin/OrganiserReviewList').default
    const Detail = require('../components/admin/OrganiserReviewDetail').default
    const card = r.root.findAll(n => String(n.props.accessibilityLabel).includes('Jazz Night') && n.props.onPress)[0]
    await act(async () => { card.props.onPress() })
    await settle()
    const detail = () => r.root.findByType(Detail)
    const inst = detail()
    const reads = () => mockRpcCalls.filter(c => c === 'admin_event_review_queue').length
    const r0 = reads()
    expect(detail().props.visible).toBe(true)
    await act(async () => { r.update(React.createElement(require('../screens/AdminScreen').EventsTab, { openAt: 7 })) })
    await settle()
    console.log('queue reads before/after alert =', r0, reads(), '| Review screen visible =', detail().props.visible, '| same item =', detail().props.item?.id === item.id)
    expect(reads()).toBe(r0 + 1)
    expect(detail().props.visible).toBe(true)
    expect(detail().props.item?.id).toBe(item.id)
    expect(r.root.findAllByType(Review).length).toBe(1)
    expect(inst).toBeTruthy()
    await act(async () => { r.unmount() })
  })
})
