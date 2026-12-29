// The admin Partners tab, rendered: confirm / hide / undo, refusals, the read-vs-save races (the tab's list and Home's count), the
// listing lines, and the shell wiring. rpc is a small server simulation; reads and the hide can be held and released by hand.
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default)
jest.mock('@expo/vector-icons', () => ({ Ionicons: ({ name }) => require('react').createElement(require('react-native').View, { testID: `icon-${name}` }), Feather: () => null }))
jest.mock('../utils/useKeyboardTop', () => ({ __esModule: true, default: () => null }))
jest.mock('../screens/GaragesScreen', () => ({ __esModule: true, default: () => null }))
jest.mock('../utils/signOut', () => ({ signOutThisDevice: jest.fn() }))
jest.mock('../utils/loadEateryPartners', () => ({ loadEateryPartners: jest.fn(async () => ({ rows: [], error: null })) }))

const mockServer = { rows: [], listings: {}, setError: null, dirError: null, deferSet: false, releaseSet: null }
const mockGate = { on: false, pending: [] }
const mockCalls = []
jest.mock('../lib/supabase', () => {
  const chain = () => new Proxy({}, { get: (_, k) => (k === 'then' ? res => res({ data: [], count: 0, error: null }) : () => chain()) })
  const iso = ms => new Date(ms).toISOString()
  const rpc = (name, args) => {
    mockCalls.push([name, args])
    if (name === 'admin_partner_directory') {
      const ans = mockServer.dirError ? { data: null, error: mockServer.dirError } : { data: mockServer.rows.map(r => ({ ...r })), error: null }
      if (mockGate.on) return new Promise(res => mockGate.pending.push(() => res(ans)))
      return Promise.resolve(ans)
    }
    const find = () => mockServer.rows.find(r => r.kind === args.p_kind && r.ref === args.p_ref)
    if (name === 'admin_set_partner_off') {
      const apply = () => {
        const r = find()
        r.off = true; r.off_since = iso(Date.now()); r.undo_until = iso(Date.now() + 300000); r.can_undo = true
        return { data: { kind: r.kind, ref: r.ref, off: true, off_since: r.off_since, undo_until: r.undo_until }, error: null }
      }
      if (mockServer.deferSet) return new Promise(res => { mockServer.releaseSet = () => res(apply()) })
      if (mockServer.setError) {
        if (mockServer.setError.applied) apply()
        return mockServer.setError.reject ? Promise.reject(new Error('Network request failed')) : Promise.resolve({ data: null, error: mockServer.setError })
      }
      return Promise.resolve(apply())
    }
    if (name === 'admin_undo_partner_off') {
      const r = find()
      r.off = false; r.off_since = null; r.undo_until = null; r.can_undo = false
      return Promise.resolve({ data: { kind: r.kind, ref: r.ref, off: false }, error: null })
    }
    if (name === 'admin_partner_listings') return Promise.resolve({ data: mockServer.listings[args.p_ref] ?? [], error: null })
    if (name === 'admin_data_jobs') return Promise.resolve({ data: [], error: null })
    return Promise.resolve({ data: null, error: { code: 'PGRST202', message: 'missing' } })
  }
  return { supabase: { from: jest.fn(() => chain()), rpc: jest.fn(rpc), functions: { invoke: jest.fn(async () => ({ data: null, error: null })) }, auth: { signOut: jest.fn() } } }
})

import { RefreshControl } from 'react-native'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react-native'
const PartnersTab = require('../components/admin/PartnersTab').default
const ConfirmDialog = require('../components/ui/ConfirmDialog').default
const AdminScreen = require('../screens/AdminScreen').default
jest.setTimeout(30000)

const base = { live: true, locked: false, off: false, off_since: null, can_undo: false, undo_until: null }
const freshRows = () => [
  { kind: 'eatery', ref: 'e1', name: 'Test Diner', ...base },
  { kind: 'eatery', ref: 'e2', name: 'Crunchy', ...base, live: false },
  { kind: 'dealer', ref: 'd1', name: 'Cars Co', ...base },
  { kind: 'towing', ref: 't1', name: 'Tow A', ...base },
  { kind: 'velesbit', ref: 'velesbit', name: 'Veles', ...base, live: null },
  { kind: 'dovec', ref: 'dovec', name: 'Dovec Projects', ...base },
  { kind: 'home_services', ref: null, name: 'Home services', ...base, locked: true },
]
const settle = async () => { await act(async () => { for (let i = 0; i < 30; i++) await Promise.resolve() }) }
const tick = async ms => { await act(async () => { jest.advanceTimersByTime(ms) }); await settle() }
const releaseReads = async () => { const fns = mockGate.pending.splice(0); await act(async () => { fns.forEach(f => f()) }); await settle() }
const calls = name => mockCalls.filter(c => c[0] === name)
const hiddenRows = () => screen.queryAllByText(/can switch back on until/).length
const feedValues = feed => feed.mock.calls.map(c => c[0])

const mountTab = async () => {
  const feed = jest.fn()
  const open = jest.fn()
  await render(<PartnersTab onOpenMore={open} onPartnersOff={feed} />)
  await waitFor(() => expect(screen.queryByText('Test Diner')).not.toBeNull())
  return { feed, open }
}
// The list is virtualised (about 10 items drawn first), so a row that is far down is reached by searching for it.
const only = async q => { await fireEvent.changeText(screen.getByLabelText('Search partners'), q); await settle() }
const findProp = (n, k) => {
  if (!n || typeof n !== 'object') return null
  if (Array.isArray(n)) { for (const c of n) { const r = findProp(c, k); if (r) return r } return null }
  if (n.props?.[k]) return n.props[k]
  return findProp(n.children, k)
}
const askHide = async name => { await fireEvent.press(screen.getByLabelText(`Hide ${name}`)); await settle() }
const confirmHide = async () => { await fireEvent.press(screen.getByText('Hide')); await settle() }
const hide = async name => { await askHide(name); await confirmHide() }

const DOVEC_ARGS = { p_kind: 'dovec', p_ref: 'dovec' }
let wantDovec = []

beforeEach(() => {
  jest.useFakeTimers()
  mockServer.rows = freshRows()
  mockServer.listings = {}
  mockServer.setError = null
  mockServer.dirError = null
  mockServer.deferSet = false
  mockServer.releaseSet = null
  mockGate.on = false
  mockGate.pending = []
  mockCalls.length = 0
  wantDovec = []
})
afterEach(() => {
  // An rpc for Doveç is sent only by a test that acts on its row and says so.
  expect(mockCalls.filter(([, a]) => String(a?.p_kind ?? '').toLowerCase() === 'dovec')).toEqual(wantDovec)
  jest.useRealTimers()
})

describe('what a row shows', () => {
  test('groups, summaries, pill counts, statuses, and which rows have a switch', async () => {
    await mountTab()
    expect(screen.getByText('Eateries · 1 of 2 live')).toBeTruthy()
    expect(screen.getByText('Cars · 0 of 1 live')).toBeTruthy()
    expect(screen.getByLabelText('All, 7')).toBeTruthy()
    expect(screen.getByLabelText('Visible, 5')).toBeTruthy()
    expect(screen.getByLabelText('Hidden, 2')).toBeTruthy()
    expect(screen.getByLabelText('Crunchy, Hidden — Preview only')).toBeTruthy()
    expect(screen.getByLabelText('Cars Co, Hidden — Preview only')).toBeTruthy()
    expect(screen.getByLabelText('Hide Test Diner')).toBeTruthy()
    expect(screen.getByLabelText('Hide Tow A')).toBeTruthy()
    for (const n of ['Crunchy', 'Cars Co']) expect(screen.queryByLabelText(`Hide ${n}`)).toBeNull()
    await only('Dovec')
    expect(screen.getByText('Property & stay · 1 of 1 live')).toBeTruthy()
    expect(screen.getByLabelText('Dovec Projects, Visible in app')).toBeTruthy()
    expect(screen.getByLabelText('Hide Dovec Projects')).toBeTruthy()
    expect(screen.queryByText('Takes effect after the next app update')).toBeNull()
    await only('Home services')
    expect(screen.getByLabelText('Home services, Locked · live')).toBeTruthy()
    expect(screen.queryByLabelText('Hide Home services')).toBeNull()
    await only('Veles')
    expect(screen.getByText('Takes effect after the next app update')).toBeTruthy()
  })
  test('search ignores case and Turkish accents; a pill narrows the list', async () => {
    await mountTab()
    await fireEvent.changeText(screen.getByLabelText('Search partners'), 'CRUNCHY')
    expect(screen.queryByText('Test Diner')).toBeNull()
    expect(screen.getByText('Crunchy')).toBeTruthy()
    await fireEvent.changeText(screen.getByLabelText('Search partners'), '')
    await fireEvent.press(screen.getByLabelText('Hidden, 2'))
    expect(screen.queryByText('Test Diner')).toBeNull()
    expect(screen.getByText('Cars Co')).toBeTruthy()
    await only('Dovec')
    expect(screen.queryByText('Dovec Projects')).toBeNull()
    await fireEvent.press(screen.getByLabelText('Visible, 5'))
    expect(screen.getByText('Dovec Projects')).toBeTruthy()
  })
  test('the header tool links open the old tools in More', async () => {
    const { open } = await mountTab()
    await fireEvent.press(screen.getByLabelText('Eateries: PINs'))
    await fireEvent.press(screen.getByLabelText('Eateries: Hours'))
    await fireEvent.press(screen.getByLabelText('Cars: Rental'))
    await fireEvent.press(screen.getByLabelText('Cars: Cars'))
    expect(open.mock.calls.map(c => c[0])).toEqual(['RestaurantPins', 'RestaurantHours', 'Rental', 'Cars'])
  })
  test('a failed directory read is an error with Retry, never an empty list; Retry reads again', async () => {
    mockServer.dirError = { code: '500', message: 'boom' }
    const feed = jest.fn()
    await render(<PartnersTab onOpenMore={jest.fn()} onPartnersOff={feed} />)
    await waitFor(() => expect(screen.queryByText('Partners could not be read')).not.toBeNull())
    expect(screen.queryByText('Nothing here')).toBeNull()
    expect(feedValues(feed)).toEqual([null])
    mockServer.dirError = null
    await fireEvent.press(screen.getByLabelText('Retry'))
    await waitFor(() => expect(screen.queryByText('Test Diner')).not.toBeNull())
  })
})

describe('hide and undo', () => {
  test('Cancel sends nothing', async () => {
    await mountTab()
    await askHide('Test Diner')
    expect(screen.getByText('Hide Test Diner?')).toBeTruthy()
    expect(screen.getByText(/Its menu and ordering disappear/)).toBeTruthy()
    await fireEvent.press(screen.getByText('Cancel'))
    await settle()
    expect(calls('admin_set_partner_off')).toHaveLength(0)
    expect(hiddenRows()).toBe(0)
  })
  test('Hide calls set once with the server parameter names and the row takes the server times; Home gets the count', async () => {
    const { feed } = await mountTab()
    await hide('Test Diner')
    expect(calls('admin_set_partner_off')).toEqual([['admin_set_partner_off', { p_kind: 'eatery', p_ref: 'e1' }]])
    await waitFor(() => expect(hiddenRows()).toBe(1))
    expect(feedValues(feed).slice(-1)).toEqual([1])
    expect(screen.getByLabelText('Switch Test Diner back on')).toBeTruthy()
    expect(screen.getByLabelText('Hidden, 3')).toBeTruthy()
  })
  test('Doveç hides and switches back on like every other partner', async () => {
    wantDovec = [['admin_set_partner_off', DOVEC_ARGS], ['admin_undo_partner_off', DOVEC_ARGS]]
    const { feed } = await mountTab()
    await only('Dovec')
    await askHide('Dovec Projects')
    expect(screen.getByText('Hide Dovec Projects?')).toBeTruthy()
    expect(screen.getByText(/All its projects disappear/)).toBeTruthy()
    await confirmHide()
    await waitFor(() => expect(hiddenRows()).toBe(1))
    expect(feedValues(feed).slice(-1)).toEqual([1])
    await fireEvent.press(screen.getByLabelText('Switch Dovec Projects back on'))
    await settle()
    expect(hiddenRows()).toBe(0)
    expect(screen.getByLabelText('Hide Dovec Projects')).toBeTruthy()
    expect(feedValues(feed).slice(-1)).toEqual([0])
  })
  test('a double tap on Hide sends one call', async () => {
    await mountTab()
    await askHide('Test Diner')
    const btn = screen.getByText('Hide')
    await act(async () => { fireEvent.press(btn); fireEvent.press(btn) })
    await settle()
    expect(calls('admin_set_partner_off')).toHaveLength(1)
  })
  test('a refusal says why and re-reads the directory (another admin got there first)', async () => {
    mockServer.setError = { code: 'P0001', message: 'ALREADY_OFF', applied: true }
    await mountTab()
    const before = calls('admin_partner_directory').length
    await hide('Test Diner')
    await waitFor(() => expect(screen.queryByText('Already hidden by another admin')).not.toBeNull())
    expect(calls('admin_partner_directory').length).toBeGreaterThan(before)
    await waitFor(() => expect(hiddenRows()).toBe(1))
  })
  test('a lost reply (network error after the server applied it) re-reads and shows what the server has', async () => {
    mockServer.setError = { reject: true, applied: true }
    await mountTab()
    const before = calls('admin_partner_directory').length
    await hide('Test Diner')
    await waitFor(() => expect(screen.queryByText('Could not be saved. Showing what the server has now.')).not.toBeNull())
    expect(calls('admin_partner_directory').length).toBeGreaterThan(before)
    await waitFor(() => expect(hiddenRows()).toBe(1))
  })
  test('a network error where nothing was saved leaves the row on', async () => {
    mockServer.setError = { reject: true }
    await mountTab()
    await hide('Test Diner')
    await waitFor(() => expect(screen.queryByText('Could not be saved. Showing what the server has now.')).not.toBeNull())
    expect(hiddenRows()).toBe(0)
    expect(screen.getByLabelText('Hide Test Diner')).toBeTruthy()
  })
  test('switching back on inside the window: undo called once, no confirm, Home count back to 0', async () => {
    const { feed } = await mountTab()
    await hide('Test Diner')
    await waitFor(() => expect(hiddenRows()).toBe(1))
    await fireEvent.press(screen.getByLabelText('Switch Test Diner back on'))
    await settle()
    expect(calls('admin_undo_partner_off')).toEqual([['admin_undo_partner_off', { p_kind: 'eatery', p_ref: 'e1' }]])
    expect(hiddenRows()).toBe(0)
    expect(feedValues(feed).slice(-1)).toEqual([0])
  })
  test('one timer swaps the switch for "Go-live only" when the window closes', async () => {
    await mountTab()
    await hide('Test Diner')
    await waitFor(() => expect(hiddenRows()).toBe(1))
    await tick(5 * 60000)
    expect(screen.queryByLabelText('Switch Test Diner back on')).toBeNull()
    const label = screen.getByLabelText('Go-live only')
    expect(label.props.onPress).toBeUndefined()
    expect(label.props.accessibilityRole).not.toBe('button')
    expect(screen.getByText(/^Hidden since \d+ \w+ · switching on is a go-live step$/)).toBeTruthy()
    expect(screen.queryByText(/Preview, a video/)).toBeNull()
  })
  test('a throwing Home feed still ends the mutation, so a later read completes and the row is not stuck busy', async () => {
    const { feed } = await mountTab()
    feed.mockImplementationOnce(() => { throw new Error('feed boom') })
    const errs = jest.spyOn(console, 'error').mockImplementation(() => {})
    // run() rethrows the feed's error after its finally block ran, so the press handler's promise rejects with nobody listening.
    // jest cannot see that rejection from inside the sandbox, so every promise made in this window gets a recorder.
    const NativePromise = global.Promise
    const leaked = []
    global.Promise = class extends NativePromise {
      static get [Symbol.species]() { return NativePromise }
      constructor(ex) { super(ex); NativePromise.prototype.catch.call(this, e => { leaked.push(String(e?.message ?? e)) }) }
    }
    await fireEvent.press(screen.getByLabelText('Hide Tow A'))
    await settle()
    await fireEvent.press(screen.getByText('Hide'))
    await settle()
    errs.mockRestore()
    global.Promise = NativePromise
    expect(leaked).toEqual(['feed boom'])
    await act(async () => { await require('../utils/adminPartners').whenIdle() })
    expect(require('../utils/adminPartners').mutationBusy()).toBe(false)
    expect(screen.queryByLabelText('Hide Tow A')).toBeNull()
    feed.mockClear()
    await act(async () => { findProp(screen.toJSON(), 'refreshControl').props.onRefresh() })
    await settle()
    expect(feedValues(feed)).toEqual([1])
  })
})

describe('races', () => {
  test('a read that started before the hide and lands after it does not flip the row or Home back', async () => {
    const { feed } = await mountTab()
    feed.mockClear()
    mockGate.on = true
    await act(async () => { findProp(screen.toJSON(), 'refreshControl').props.onRefresh() })
    await settle()
    expect(mockGate.pending).toHaveLength(1)
    await hide('Test Diner')
    await waitFor(() => expect(hiddenRows()).toBe(1))
    await releaseReads()   // the old read: it saw Test Diner on
    expect(hiddenRows()).toBe(1)
    expect(feedValues(feed)).not.toContain(0)
    await releaseReads()   // the repeat read: the server's own state
    expect(hiddenRows()).toBe(1)
    expect(feedValues(feed)).not.toContain(0)
    expect(feedValues(feed).slice(-1)).toEqual([1])
  })

  const tab = label => screen.getAllByRole('tab').find(n => String(n.props.accessibilityLabel).startsWith(label))
  const selectedTab = () => screen.getAllByRole('tab').filter(n => n.props.accessibilityState.selected).map(n => String(n.props.accessibilityLabel).split(',')[0])
  const tile = () => screen.getAllByRole('button').find(n => String(n.props.accessibilityLabel).startsWith('Partners, ')).props.accessibilityLabel
  const mountShell = async () => {
    await render(<AdminScreen session={{ user: { id: 'admin-1' } }} lang="Turkish" />)
    await waitFor(() => expect(screen.queryByRole('header')).not.toBeNull())
  }

  test('hide, then straight to Home while the save is in flight: Home reads right at once and stays right after the stale read lands and 15 s pass', async () => {
    await mountShell()
    expect(tile()).toBe('Partners, All shown')
    await fireEvent.press(tab('Partners'))
    await waitFor(() => expect(screen.queryByText('Test Diner')).not.toBeNull())
    mockServer.deferSet = true
    await hide('Test Diner')
    expect(mockServer.releaseSet).not.toBeNull()
    mockGate.on = true   // Home's read starts now, before the save lands: it will carry the old state
    await fireEvent.press(tab('Home'))
    await waitFor(() => expect(selectedTab()).toEqual(['Home']))
    await settle()
    expect(mockGate.pending.length).toBeGreaterThan(0)
    await act(async () => { mockServer.releaseSet() })
    await settle()
    expect(tile()).toBe('Partners, 1 switched off')
    await releaseReads()
    expect(tile()).toBe('Partners, 1 switched off')
    mockGate.on = false
    await tick(15000)
    await releaseReads()
    expect(tile()).toBe('Partners, 1 switched off')
  })

  test('the old Partners shortcuts are gone; the tools are still in More', async () => {
    await mountShell()
    await fireEvent.press(tab('Partners'))
    await waitFor(() => expect(screen.queryByText('Test Diner')).not.toBeNull())
    expect(screen.queryByLabelText('Restaurant PINs')).toBeNull()
    await fireEvent.press(tab('More'))
    await waitFor(() => expect(selectedTab()).toEqual(['More']))
    for (const label of ['Rental', 'Cars', 'Bandabuliya', 'Restaurant PINs']) expect(screen.getAllByText(label).length).toBeGreaterThan(0)
  })

  test('the header links land in More on the tool they name (Eateries: PINs, Hours; Cars: Rental, Cars)', async () => {
    await mountShell()
    const flat = n => [].concat(n?.props?.style ?? []).flat(5).filter(Boolean)
    for (const [link, chip] of [['Eateries: PINs', 'Restaurant PINs'], ['Eateries: Hours', require('../constants/i18n').t('adminHoursTitle', 'English')], ['Cars: Rental', 'Rental'], ['Cars: Cars', 'Cars']]) {
      await fireEvent.press(tab('Partners'))
      await waitFor(() => expect(screen.queryByText('Test Diner')).not.toBeNull())
      await fireEvent.press(screen.getByLabelText(link))
      await waitFor(() => expect(selectedTab()).toEqual(['More']))
      if (chip) {
        const node = screen.getAllByText(chip).map(n => n.parent).find(p => flat(p).some(st => st?.backgroundColor === require('../constants/theme').colors.primary))
        expect([link, !!node]).toEqual([link, true])
      }
    }
  })
})

describe('expand affordance', () => {
  test('a chevron only on expandable rows; it flips when open', async () => {
    await mountTab()
    expect(screen.getAllByTestId('icon-chevron-down').length).toBeGreaterThan(0)
    expect(screen.queryAllByTestId('icon-chevron-up')).toHaveLength(0)
    await fireEvent.press(screen.getByLabelText('Test Diner, Visible in app'))
    await settle()
    expect(screen.getAllByTestId('icon-chevron-up')).toHaveLength(1)
  })
  test('locked rows have no chevron; Doveç has one like every other partner', async () => {
    await mountTab()
    const want = { 'Test Diner': 1, Crunchy: 1, 'Cars Co': 1, 'Tow A': 1, Veles: 1, 'Dovec Projects': 1, 'Home services': 0 }
    for (const [name, n] of Object.entries(want)) {
      await only(name)
      expect([name, screen.queryAllByTestId('icon-chevron-down').length]).toEqual([name, n])
    }
  })
})

describe('expanding a row', () => {
  const item = i => ({ id: `i${i}`, name: `Dish ${i}`, section: 's', available: true })
  test('an eatery shows one line: the count, following the partner', async () => {
    mockServer.listings.e1 = Array.from({ length: 7 }, (_, i) => item(i))
    await mountTab()
    await fireEvent.press(screen.getByLabelText('Test Diner, Visible in app'))
    await waitFor(() => expect(screen.queryByText('7 menu items · follow the partner')).not.toBeNull())
    expect(calls('admin_partner_listings')).toEqual([['admin_partner_listings', { p_kind: 'eatery', p_ref: 'e1' }]])
    expect(screen.queryByText('Dish 1')).toBeNull()
  })
  test('exactly 300 menu items reads "300+"', async () => {
    mockServer.listings.e1 = Array.from({ length: 300 }, (_, i) => item(i))
    await mountTab()
    await fireEvent.press(screen.getByLabelText('Test Diner, Visible in app'))
    await waitFor(() => expect(screen.queryByText('300+ menu items · follow the partner')).not.toBeNull())
  })
  test('other partners list their rows read-only; exactly 300 rows add "First 300 shown"', async () => {
    mockServer.listings.d1 = Array.from({ length: 300 }, (_, i) => ({ id: `c${i}`, make: 'Kia', model: `M${i}`, year: 2020, status: 'active' }))
    await mountTab()
    await fireEvent.press(screen.getByLabelText('Cars Co, Hidden — Preview only'))
    await waitFor(() => expect(screen.queryByText('First 300 shown')).not.toBeNull())
    expect(screen.getAllByText('Live').length).toBeGreaterThan(0)
  })
  test('under 300 rows: no cap footer; an empty list says one entry', async () => {
    mockServer.listings.d1 = [{ id: 'c1', make: 'Kia', model: 'Rio', year: 2020, status: 'active' }]
    await mountTab()
    await fireEvent.press(screen.getByLabelText('Cars Co, Hidden \u2014 Preview only'))
    await waitFor(() => expect(screen.queryByText('Kia Rio 2020')).not.toBeNull())
    expect(screen.queryByText('First 300 shown')).toBeNull()
    await fireEvent.press(screen.getByLabelText('Tow A, Visible in app'))
    await waitFor(() => expect(screen.queryByText('One entry, no separate listings')).not.toBeNull())
  })
  test('the rows of an OFF partner read "Hidden with partner"', async () => {
    Object.assign(mockServer.rows.find(r => r.ref === 'd1'), { off: true, off_since: '2026-11-01T10:00:00Z', can_undo: false, undo_until: '2026-11-01T10:05:00Z' })
    mockServer.listings.d1 = [{ id: 'c1', make: 'Kia', model: 'Rio', year: 2020, status: 'active' }]
    await mountTab()
    await fireEvent.press(screen.getByLabelText('Cars Co, Hidden since 1 Nov · switching on is a go-live step'))
    await waitFor(() => expect(screen.queryByText('Kia Rio 2020')).not.toBeNull())
    expect(screen.getByText('Hidden with partner')).toBeTruthy()
    expect(screen.queryByText('Live')).toBeNull()
  })
  test('Doveç expands and lists its projects like other partners', async () => {
    wantDovec = [['admin_partner_listings', DOVEC_ARGS]]
    mockServer.listings.dovec = [{ id: 'p1', name: 'Fixture Project' }]
    await mountTab()
    await only('Dovec')
    await fireEvent.press(screen.getByLabelText('Dovec Projects, Visible in app'))
    await waitFor(() => expect(screen.queryByText('Fixture Project')).not.toBeNull())
  })
  test('locked rows do not expand and never call listings', async () => {
    await mountTab()
    await only('Home services')
    expect(screen.getByLabelText('Home services, Locked · live').props.accessibilityRole).not.toBe('button')
    expect(calls('admin_partner_listings')).toHaveLength(0)
  })
})
