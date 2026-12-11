// Admin shell (slice 1): the Home headline and tab-bar badge never call a failed read "clear", the missing-RPC fallback is
// not an error, the role write alerts on an error AND on zero rows, openRequest routing, and the back listener.
// AdminScreen is rendered whole with a table-driven supabase mock, so a regression in the wiring (not just the helper) flips a test.
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default)
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null, Feather: () => null }))
jest.mock('../utils/useKeyboardTop', () => ({ __esModule: true, default: () => null }))
jest.mock('../screens/GaragesScreen', () => ({ __esModule: true, default: () => null }))
jest.mock('../utils/signOut', () => ({ signOutThisDevice: jest.fn() }))
jest.mock('../utils/loadEateryPartners', () => ({ loadEateryPartners: jest.fn(async () => ({ rows: [{ id: '11111111-1111-4111-8111-111111111111', name: 'Test Diner', slug: 'test-diner' }], error: null })) }))

const mockBack = []
jest.mock('../utils/backHandler', () => ({
  addBackListener: h => { mockBack.push(h); return { remove: () => { const i = mockBack.indexOf(h); if (i !== -1) mockBack.splice(i, 1) } } },
}))

// table -> { data, count, error }; a missing table answers empty and ok. profilesUpdate = the answer to profiles.update().eq().select().
const mockTables = {}
const mockRpc = {}
const mockNever = { current: false, release: null }
let mockProfilesUpdate = { data: [{ id: 'u1' }], error: null }
const mockUpdateCalls = []
jest.mock('../lib/supabase', () => {
  const chain = (table, calls) => new Proxy({}, {
    get: (_, k) => {
      if (k === 'then') {
        return res => {
          if (calls.includes('update')) return res(mockProfilesUpdate)
          const r = mockTables[table] ?? {}
          return res({ data: r.data ?? [], count: r.count ?? 0, error: r.error ?? null })
        }
      }
      return (...args) => { if (k === 'update') mockUpdateCalls.push(args[0]); return chain(table, [...calls, k]) }
    },
  })
  return {
    supabase: {
      from: jest.fn(table => chain(table, [])),
      rpc: jest.fn(name => {
        if (mockNever.current && name === 'admin_set_eatery_partner_pin') return new Promise(r => { mockNever.release = () => r({ data: null, error: { message: 'x' } }) })
        return Promise.resolve(name in mockRpc ? mockRpc[name] : { data: null, error: { code: 'PGRST202', message: 'missing' } })
      }),
      functions: { invoke: jest.fn(async () => ({ data: null, error: null })) },
      auth: { signOut: jest.fn() },
    },
  }
})

import { Alert, StyleSheet } from 'react-native'
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react-native'
const AdminScreen = require('../screens/AdminScreen').default
jest.setTimeout(30000)

// n pending report rows on n different items: the badge and Home count ITEMS, from the rows received.
const pending = n => ({ count: n, data: Array.from({ length: n }, (_, i) => ({ content_type: 'review', content_id: `c${i}`, created_at: `2026-12-10T0${i % 10}:00:00Z` })) })
const okJob = key => ({ key, runner: 'github', kind: 'sync', switchable: true, paused: false, state: 'ok', attention: false, schedule: 'daily', last_run: null })
const badJob = key => ({ ...okJob(key), state: 'failed', attention: true })
const DIR_OK = { data: [{ off: false }, { off: false }], error: null }
const EATERY_DIR = { data: [{ kind: 'eatery', ref: 'e1', name: 'Test Diner', live: true, locked: false, off: false, off_since: null, can_undo: false, undo_until: null }], error: null }

const lastBack = () => mockBack[mockBack.length - 1]

const mount = async (props = {}) => {
  await render(<AdminScreen session={{ user: { id: 'admin-1' } }} lang="Turkish" {...props} />)
  await waitFor(() => expect(screen.queryByRole('header')).not.toBeNull())
}
const headline = () => screen.getByRole('header').props.children
const text = () => {
  const out = []
  const walk = n => {
    if (n == null) return
    if (typeof n === 'string') { out.push(n); return }
    if (Array.isArray(n)) { n.forEach(walk); return }
    walk(n.children)
  }
  walk(screen.toJSON())
  return out.join('\n')
}
const reportsBadge = () => {
  const tab = screen.getAllByRole('tab').find(n => String(n.props.accessibilityLabel).startsWith('Reports'))
  return tab.props.accessibilityLabel
}
const styleOf = node => StyleSheet.flatten(node.props.style) ?? {}
const activeToolTab = label => styleOf(screen.getAllByText(label)[0]).color === '#fff'

beforeEach(() => {
  for (const k of Object.keys(mockTables)) delete mockTables[k]
  for (const k of Object.keys(mockRpc)) delete mockRpc[k]
  mockBack.length = 0
  mockUpdateCalls.length = 0
  mockNever.current = false
  mockProfilesUpdate = { data: [{ id: 'u1' }], error: null }
  mockRpc.admin_data_jobs = { data: [okJob('job_ok')], error: null }
  mockRpc.admin_partner_directory = DIR_OK
  mockRpc.admin_user_counts = { data: { total: 1, new_today: 0, new_week: 0, new_month: 0, daily: [{ day: '2026-11-16', n: 1 }, { day: '2026-11-17', n: 2 }], accounts: 1, guests: 0, platform_ios: 0, platform_android: 0, platform_unknown: 1 }, error: null }
  mockTables.content_reports = { count: 0 }
  mockTables.vehicles = { count: 0 }
  mockTables.marketplace_photos = { count: 0 }
})
afterEach(() => jest.restoreAllMocks())

describe('3a. Home headline is never "All clear" when a read failed', () => {
  test('positive control: every read ok -> All clear', async () => {
    await mount()
    expect(headline()).toBe('All clear')
  })
  test.each([
    ['reports', () => { mockTables.content_reports = { error: { message: 'boom' } } }],
    ['cars', () => { mockTables.vehicles = { error: { message: 'boom' } } }],
    ['Bandabuliya photos', () => { mockTables.marketplace_photos = { error: { message: 'boom' } } }],
    ['data jobs', () => { mockRpc.admin_data_jobs = { data: null, error: { message: 'boom' } } }],
    ['partner directory, permission denied', () => { mockRpc.admin_partner_directory = { data: null, error: { code: '42501', message: 'NOT_ADMIN' } } }],
  ])('%s read fails -> error headline, never All clear', async (_name, breakIt) => {
    breakIt()
    await mount()
    expect(headline()).toBe('Some checks could not be read')
    expect(text()).not.toContain('All clear')
  })
})

describe('3b. tab-bar badge on Reports', () => {
  test('hidden at 0', async () => {
    await mount()
    expect(reportsBadge()).toBe('Reports')
  })
  test('shows the number', async () => {
    mockTables.content_reports = pending(7)
    await mount()
    expect(reportsBadge()).toBe('Reports, 7 waiting')
  })
  test('99+ above 99', async () => {
    mockTables.content_reports = pending(150)
    await mount()
    expect(reportsBadge()).toBe('Reports, 99+ waiting')
  })
  test('! when the read fails', async () => {
    mockTables.content_reports = { error: { message: 'boom' } }
    await mount()
    expect(reportsBadge()).toBe('Reports, Reports count could not be checked')
  })
})

describe('3b2. the badge follows the shell, not only Home', () => {
  test('a failed read stays "!" after moving to another tab (Home unmounted)', async () => {
    mockTables.content_reports = { error: { message: 'boom' } }
    await mount()
    expect(reportsBadge()).toBe('Reports, Reports count could not be checked')
    await fireEvent.press(screen.getAllByRole('tab').find(n => n.props.accessibilityLabel === 'Users'))
    await waitFor(() => expect(screen.queryByRole('header')).toBeNull())
    await act(async () => {})
    expect(reportsBadge()).toBe('Reports, Reports count could not be checked')
  })
})

describe('3c. missing-RPC fallback on the Partners tile', () => {
  test('PGRST202: "not available yet", headline NOT an error', async () => {
    mockRpc.admin_partner_directory = { data: null, error: { code: 'PGRST202', message: 'missing' } }
    await mount()
    expect(text()).toContain('Not available yet')
    expect(headline()).toBe('All clear')
  })
  test('42501: "could not be read" and the headline IS an error', async () => {
    mockRpc.admin_partner_directory = { data: null, error: { code: '42501', message: 'NOT_ADMIN' } }
    await mount()
    expect(text()).toContain('Could not be read')
    expect(text()).not.toContain('Not available yet')
    expect(headline()).toBe('Some checks could not be read')
  })
})

describe('3d. old UsersTab role write (admin_set_user_role)', () => {
  const openUsers = async () => {
    await render(<AdminScreen session={{ user: { id: 'admin-1' } }} lang="Turkish" openRequest={{ tab: 'Users', at: 1 }} onOpenRequestHandled={() => {}} />)
    await screen.findByText('Test Person')
  }
  // The Alert is the confirm: press its second button, as the user would.
  const confirmPress = alert => act(async () => { alert.mock.calls[0][2][1].onPress() })
  beforeEach(() => { mockTables.profiles = { data: [{ id: 'u1', role: 'customer', full_name: 'Test Person', preferred_language: 'Turkish' }] } })
  test('promote asks first, then calls the RPC and writes nothing to profiles', async () => {
    mockRpc.admin_set_user_role = { data: { role: 'admin', changed: true }, error: null }
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {})
    await openUsers()
    expect(screen.queryByText('provider')).toBeNull()
    await fireEvent.press(screen.getByText('admin'))
    expect(alert.mock.calls[0][0]).toBe('Make Test Person an admin?')
    expect(require('../lib/supabase').supabase.rpc).not.toHaveBeenCalledWith('admin_set_user_role', expect.anything())
    await confirmPress(alert)
    await waitFor(() => expect(require('../lib/supabase').supabase.rpc).toHaveBeenCalledWith('admin_set_user_role', { p_user_id: 'u1', p_new_role: 'admin' }))
    expect(mockUpdateCalls).toEqual([])
    await act(async () => {})
    expect(alert).toHaveBeenCalledTimes(1)
  })
  test('a refusal -> a plain sentence, never the raw message', async () => {
    mockRpc.admin_set_user_role = { data: null, error: { message: 'P0001: LAST_ADMIN raw server text' } }
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {})
    await openUsers()
    await fireEvent.press(screen.getByText('admin'))
    await confirmPress(alert)
    await waitFor(() => expect(alert).toHaveBeenCalledTimes(2))
    expect(alert.mock.calls[1]).toEqual(['Role not changed', 'This is the last admin. Make someone else an admin first.'])
  })
  test('an unknown error -> the generic sentence', async () => {
    mockRpc.admin_set_user_role = { data: null, error: { message: 'rls says no' } }
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {})
    await openUsers()
    await fireEvent.press(screen.getByText('admin'))
    await confirmPress(alert)
    await waitFor(() => expect(alert).toHaveBeenCalledTimes(2))
    expect(alert.mock.calls[1][1]).toBe('Could not be saved. Showing what the server has now.')
  })
  test('a provider row shows the locked sentence instead of chips', async () => {
    mockTables.profiles = { data: [{ id: 'u2', role: 'provider', full_name: 'Test Business', preferred_language: 'English' }] }
    await render(<AdminScreen session={{ user: { id: 'admin-1' } }} lang="Turkish" openRequest={{ tab: 'Users', at: 1 }} onOpenRequestHandled={() => {}} />)
    await screen.findByText('Test Business')
    expect(screen.getByText("Provider account. Its role and block can't be changed here.")).toBeTruthy()
    expect(screen.queryByText('customer')).toBeNull()
  })
})

describe('3e. openRequest routing', () => {
  const moreOpen = () => screen.getAllByText('More').length === 2 // tab-bar label + the More page title
  test.each([
    ['DataJobs', 'Data jobs'],
    ['Rental', 'Rental'],
  ])('%s lands on More with that tool active, and the request is reported handled', async (tab, label) => {
    const handled = jest.fn()
    await render(<AdminScreen session={{ user: { id: 'admin-1' } }} lang="Turkish" openRequest={{ tab, at: 1 }} onOpenRequestHandled={handled} />)
    await waitFor(() => expect(moreOpen()).toBe(true))
    expect(handled).toHaveBeenCalledTimes(1)
    expect(activeToolTab(label)).toBe(true)
  })
  test('Bandabuliya + view: More, Bandabuliya active, the requested view chip is the active one', async () => {
    const handled = jest.fn()
    await render(<AdminScreen session={{ user: { id: 'admin-1' } }} lang="Turkish" openRequest={{ tab: 'Bandabuliya', view: 'Hidden', at: 5 }} onOpenRequestHandled={handled} />)
    await waitFor(() => expect(moreOpen()).toBe(true))
    expect(handled).toHaveBeenCalledTimes(1)
    expect(activeToolTab('Bandabuliya')).toBe(true)
    const colour = label => styleOf(screen.getByText(label)).color
    await screen.findByText('No hidden listings.')
    expect(colour('Hidden')).not.toBe(colour('Photos'))
    expect(colour('Hidden')).not.toBe(colour('Recent'))
  })
  test('a new nonce on an open Bandabuliya remounts it on the new view', async () => {
    const { rerender } = await render(<AdminScreen session={{ user: { id: 'admin-1' } }} lang="Turkish" openRequest={{ tab: 'Bandabuliya', view: 'Hidden', at: 5 }} onOpenRequestHandled={() => {}} />)
    await screen.findByText('No hidden listings.')
    await rerender(<AdminScreen session={{ user: { id: 'admin-1' } }} lang="Turkish" openRequest={{ tab: 'Bandabuliya', view: 'Photos', at: 6 }} onOpenRequestHandled={() => {}} />)
    await screen.findByText('No photos waiting.')
  })
  test('while pinBusy the request is NOT consumed; it runs once the lock clears', async () => {
    const handled = jest.fn()
    await mount()
    mockRpc.admin_partner_directory = EATERY_DIR
    await fireEvent.press(screen.getByLabelText('Partners'))
    await fireEvent.press(await screen.findByLabelText('Eateries: PINs'))
    await screen.findByText('Test Diner')
    await fireEvent.press(screen.getByText('Test Diner'))
    mockNever.current = true
    await fireEvent.press(screen.getByLabelText('Issue new PIN'))
    await fireEvent.press(await screen.findByText('Issue PIN'))
    await waitFor(() => expect(screen.getAllByRole('tab')[0].props.accessibilityState.disabled).toBe(true))
    const el = <AdminScreen session={{ user: { id: 'admin-1' } }} lang="Turkish" openRequest={{ tab: 'DataJobs', at: 9 }} onOpenRequestHandled={handled} />
    await screen.rerender(el)
    expect(handled).not.toHaveBeenCalled()
    expect(activeToolTab('Data jobs')).toBe(false)
    mockNever.release()
    await waitFor(() => expect(handled).toHaveBeenCalledTimes(1))
    expect(activeToolTab('Data jobs')).toBe(true)
  })
})

describe('3f. back listener', () => {
  test('Home returns false (the exit chain continues)', async () => {
    await mount()
    expect(lastBack()()).toBe(false)
  })
  test('a non-home tab goes to Home and swallows back', async () => {
    await mount()
    await fireEvent.press(screen.getByLabelText('Users'))
    await waitFor(() => expect(screen.queryByRole('header')).toBeNull())
    let r
    await act(async () => { r = lastBack()() })
    expect(r).toBe(true)
    await waitFor(() => expect(screen.queryByRole('header')).not.toBeNull())
    expect(lastBack()()).toBe(false)
  })
  test('Statistics closes on back, then Home returns false', async () => {
    await mount()
    await fireEvent.press(screen.getByLabelText(/^Statistics/))
    await screen.findByLabelText('Back to Home')
    let r
    await act(async () => { r = lastBack()() })
    expect(r).toBe(true)
    await waitFor(() => expect(screen.queryByLabelText('Back to Home')).toBeNull())
    expect(lastBack()()).toBe(false)
  })
  test('Reports: with the Open view open, back closes it (true); the next back goes Home (true); then false', async () => {
    mockTables.content_reports = { count: 1, data: [{ id: 'r1', content_type: 'review', content_id: 'c0', reason: 'spam', details: null, created_at: '2026-12-10T01:00:00Z', reporter_id: 'u2' }] }
    mockTables.reviews = { data: [{ id: 'c0', comment: 'Open view marker', hidden_at: null, hidden_reason: null }] }
    await mount()
    await fireEvent.press(screen.getAllByLabelText(/^Reports/)[0])
    await screen.findByText(/Open view marker/)
    await fireEvent.press(screen.getAllByLabelText('Open')[0])
    await waitFor(() => expect(screen.queryAllByLabelText('Open').length).toBe(0))
    let r
    await act(async () => { r = lastBack()() })
    expect(r).toBe(true)
    await screen.findByText(/Open view marker/)
    expect(screen.queryByRole('header')).toBeNull()
    await act(async () => { r = lastBack()() })
    expect(r).toBe(true)
    await waitFor(() => expect(screen.queryByRole('header')).not.toBeNull())
    expect(lastBack()()).toBe(false)
  })
  test('pinBusy swallows back and stays put', async () => {
    await mount()
    mockRpc.admin_partner_directory = EATERY_DIR
    await fireEvent.press(screen.getByLabelText('Partners'))
    await fireEvent.press(await screen.findByLabelText('Eateries: PINs'))
    await screen.findByText('Test Diner')
    await fireEvent.press(screen.getByText('Test Diner'))
    mockNever.current = true
    await fireEvent.press(screen.getByLabelText('Issue new PIN'))
    await fireEvent.press(await screen.findByText('Issue PIN'))
    await waitFor(() => expect(screen.getAllByRole('tab')[0].props.accessibilityState.disabled).toBe(true))
    let r
    await act(async () => { r = lastBack()() })
    expect(r).toBe(true)
    expect(screen.getAllByText('More').length).toBe(2)
  })
})
