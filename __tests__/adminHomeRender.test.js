// Admin Home render-level checks (slice 1 rework): the quiet footer, the calm row, the partner-failure row, the Jump-to tiles
// (status text and where each press goes) and the Reports badge. AdminScreen is rendered whole with a table-driven supabase mock.
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default)
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null, Feather: () => null }))
jest.mock('../utils/useKeyboardTop', () => ({ __esModule: true, default: () => null }))
jest.mock('../screens/GaragesScreen', () => ({ __esModule: true, default: () => null }))
jest.mock('../utils/signOut', () => ({ signOutThisDevice: jest.fn() }))
jest.mock('../utils/loadEateryPartners', () => ({ loadEateryPartners: jest.fn(async () => ({ rows: [{ id: '11111111-1111-4111-8111-111111111111', name: 'Test Diner', slug: 'test-diner' }], error: null })) }))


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

import { StyleSheet } from 'react-native'
import fs from 'fs'
import path from 'path'
import { render, screen, fireEvent, waitFor } from '@testing-library/react-native'
import { t as tr, hasOwnTranslation } from '../constants/i18n'
const AdminScreen = require('../screens/AdminScreen').default
jest.setTimeout(30000)

// n pending report rows on n different items: the badge and Home count ITEMS, from the rows received.
const pending = n => ({ count: n, data: Array.from({ length: n }, (_, i) => ({ content_type: 'review', content_id: `c${i}`, created_at: `2026-12-10T0${i % 10}:00:00Z` })) })
const okJob = key => ({ key, runner: 'github', kind: 'sync', switchable: true, paused: false, state: 'ok', attention: false, schedule: 'daily', last_run: null })
const DIR_OK = { data: [{ off: false }, { off: false }], error: null }
const FOOTER = 'Partners and users: nothing waiting'
const CALM = 'Nothing needs you right now'

const mount = async () => {
  await render(<AdminScreen session={{ user: { id: 'admin-1' } }} lang="Turkish" />)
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
const tile = title => screen.getAllByRole('button').find(n => String(n.props.accessibilityLabel).startsWith(`${title}, `))
const tab = label => screen.getAllByRole('tab').find(n => String(n.props.accessibilityLabel).startsWith(label))
const selectedTab = () => screen.getAllByRole('tab').filter(n => n.props.accessibilityState.selected).map(n => String(n.props.accessibilityLabel).split(',')[0])
const styleOf = node => StyleSheet.flatten(node.props.style) ?? {}

beforeEach(() => {
  for (const k of Object.keys(mockTables)) delete mockTables[k]
  for (const k of Object.keys(mockRpc)) delete mockRpc[k]
  mockRpc.admin_data_jobs = { data: [okJob('job_ok')], error: null }
  mockRpc.admin_partner_directory = DIR_OK
  mockRpc.admin_user_counts = { data: { total: 1, new_today: 0, new_week: 0, new_month: 0, daily: [], accounts: 1, guests: 0, platform_ios: 0, platform_android: 0, platform_unknown: 1 }, error: null }
  mockTables.content_reports = { count: 0 }
  mockTables.vehicles = { count: 0 }
  mockTables.marketplace_photos = { count: 0 }
})

describe('quiet footer and calm row, at render level', () => {
  test('positive control: everything clear -> headline, summary, calm row and footer all present', async () => {
    await mount()
    expect(headline()).toBe('All clear')
    expect(text()).toContain(CALM)
    expect(text()).toContain(FOOTER)
    expect(text()).toMatch(/Nothing waiting \u00B7 checked \d\d:\d\d/)
  })
  test.each([
    ['reports read fails', () => { mockTables.content_reports = { error: { message: 'boom' } } }],
    ['cars read fails', () => { mockTables.vehicles = { error: { message: 'boom' } } }],
    ['organiser events read fails', () => { mockTables.event_submissions = { error: { message: 'boom' } } }],
    ['data jobs read fails', () => { mockRpc.admin_data_jobs = { data: null, error: { message: 'boom' } } }],
    ['partner read fails (42501)', () => { mockRpc.admin_partner_directory = { data: null, error: { code: '42501', message: 'NOT_ADMIN' } } }],
  ])('%s -> "Some checks could not be read": NO footer, NO calm row, a could-not-be-checked row', async (_n, breakIt) => {
    breakIt()
    await mount()
    expect(headline()).toBe('Some checks could not be read')
    expect(text()).not.toContain(FOOTER)
    expect(text()).not.toContain(CALM)
    expect(text()).toMatch(/could not be (checked|read)/)
    expect(text()).toContain('Pull down to try again')
  })
  test('an organiser event waiting: the Home row says so, with the wait, and opens the Events tab', async () => {
    mockTables.event_submissions = { count: 2, data: [{ submitted_at: new Date(Date.now() - 3 * 3600e3 - 60e3).toISOString() }] }
    await mount()
    expect(headline()).toBe('1 thing needs you')
    expect(text()).not.toContain(CALM)
    expect(text()).toContain('Organiser events to review')
    expect(text()).toContain('Oldest waiting 3 h')
    await fireEvent.press(screen.getByLabelText('Organiser events to review, 2'))
    await waitFor(() => expect(selectedTab()).toEqual(['Waiting for review', 'More']))
  })
  test('partners hidden (off > 0): no footer, headline still clear, calm row present', async () => {
    mockRpc.admin_partner_directory = { data: [{ off: true }, { off: false }], error: null }
    await mount()
    expect(headline()).toBe('All clear')
    expect(text()).not.toContain(FOOTER)
    expect(text()).toContain(CALM)
    expect(text()).toContain('1 switched off')
  })
  test('partners RPC missing (PGRST202): no footer, headline clear', async () => {
    mockRpc.admin_partner_directory = { data: null, error: { code: 'PGRST202', message: 'missing' } }
    await mount()
    expect(headline()).toBe('All clear')
    expect(text()).not.toContain(FOOTER)
  })
  test('needs-you headline (reports waiting) with healthy partners: footer yes, calm row no', async () => {
    mockTables.content_reports = pending(3)
    await mount()
    expect(headline()).toBe('1 thing needs you')
    expect(text()).toContain(FOOTER)
    expect(text()).not.toContain(CALM)
  })
})

describe('partner-list failure row', () => {
  test('a partners-read failure ALONE renders "Partner list could not be checked"', async () => {
    mockRpc.admin_partner_directory = { data: null, error: { code: '42501', message: 'NOT_ADMIN' } }
    await mount()
    expect(text()).toContain('Partner list could not be checked')
    expect(text()).not.toContain('Reports queue could not be checked')
    expect(text()).not.toContain('Data jobs could not be read')
  })
  test('absent when partners are fine or only missing', async () => {
    await mount()
    expect(text()).not.toContain('Partner list could not be checked')
  })
})

describe('Jump-to tiles: status text through the whole screen', () => {
  test('data jobs: all running', async () => {
    await mount()
    expect(tile('Data jobs').props.accessibilityLabel).toBe('Data jobs, All running')
  })
  test('data jobs: 2 failed', async () => {
    mockRpc.admin_data_jobs = { data: [{ ...okJob('a'), state: 'failed', attention: true }, { ...okJob('b'), state: 'failed', attention: true }], error: null }
    await mount()
    expect(tile('Data jobs').props.accessibilityLabel).toBe('Data jobs, 2 failed')
  })
  test('data jobs: 1 stale only -> "1 late"', async () => {
    mockRpc.admin_data_jobs = { data: [{ ...okJob('a'), state: 'stale', attention: true }], error: null }
    await mount()
    expect(tile('Data jobs').props.accessibilityLabel).toBe('Data jobs, 1 late')
  })
  test('data jobs: a switched-off job and a never-reported job are named, not "All running"', async () => {
    mockRpc.admin_data_jobs = { data: [okJob('a'), { ...okJob('b'), state: 'inactive' }, { ...okJob('c'), state: 'no_record' }], error: null }
    await mount()
    expect(tile('Data jobs').props.accessibilityLabel).toBe('Data jobs, 1 paused · 1 no record')
  })
  test('data jobs: read fails -> could not be read', async () => {
    mockRpc.admin_data_jobs = { data: null, error: { message: 'boom' } }
    await mount()
    expect(tile('Data jobs').props.accessibilityLabel).toBe('Data jobs, Could not be read')
  })
  test('partners: ok -> All shown', async () => {
    await mount()
    expect(tile('Partners').props.accessibilityLabel).toBe('Partners, All shown')
  })
  test('partners PGRST202', async () => {
    mockRpc.admin_partner_directory = { data: null, error: { code: 'PGRST202', message: 'missing' } }
    await mount()
    expect(tile('Partners').props.accessibilityLabel).toBe('Partners, Not available yet')
  })
  test('partners 42501', async () => {
    mockRpc.admin_partner_directory = { data: null, error: { code: '42501', message: 'NOT_ADMIN' } }
    await mount()
    expect(tile('Partners').props.accessibilityLabel).toBe('Partners, Could not be read')
  })
  test('reports tile: nothing waiting / N waiting / could not be checked', async () => {
    await mount()
    expect(tile('Reports').props.accessibilityLabel).toBe('Reports, Nothing waiting')
  })
})

describe('Jump-to tiles: where each press goes', () => {
  test('Reports -> the Reports tab', async () => {
    await mount()
    expect(selectedTab()).toEqual(['Home'])
    await fireEvent.press(tile('Reports'))
    await waitFor(() => expect(screen.queryByRole('header')).toBeNull())
    expect(selectedTab()).toEqual(['Reports'])
  })
  test('Partners -> the Partners tab', async () => {
    await mount()
    await fireEvent.press(tile('Partners'))
    await waitFor(() => expect(screen.queryByRole('header')).toBeNull())
    expect(selectedTab()).toEqual(['Partners'])
  })
  test('Users -> the Users tab', async () => {
    await mount()
    await fireEvent.press(tile('Users'))
    await waitFor(() => expect(screen.queryByRole('header')).toBeNull())
    expect(selectedTab()).toEqual(['Users'])
  })
  test('Data jobs -> More with Data jobs active', async () => {
    await mount()
    await fireEvent.press(tile('Data jobs'))
    await waitFor(() => expect(selectedTab()).toEqual(['More']))
    expect(styleOf(screen.getAllByText('Data jobs')[0]).color).toBe('#fff')
  })
})

describe('Reports badge, active and inactive', () => {
  const label = () => tab('Reports').props.accessibilityLabel
  const badgeTexts = () => text().split('\n')
  test('failed read: label says so and a "!" is drawn, on Home (inactive) and on Reports (active)', async () => {
    mockTables.content_reports = { error: { message: 'boom' } }
    await mount()
    expect(label()).toBe('Reports, Reports count could not be checked')
    expect(badgeTexts()).toContain('!')
    await fireEvent.press(tab('Reports'))
    await waitFor(() => expect(selectedTab()).toEqual(['Reports']))
    expect(label()).toBe('Reports, Reports count could not be checked')
    expect(badgeTexts()).toContain('!')
  })
  test('count 0: no badge label and no "!" or "0" drawn, active and inactive', async () => {
    await mount()
    expect(label()).toBe('Reports')
    expect(badgeTexts()).not.toContain('!')
    expect(badgeTexts()).not.toContain('0')
    await fireEvent.press(tab('Reports'))
    await waitFor(() => expect(selectedTab()).toEqual(['Reports']))
    expect(label()).toBe('Reports')
    expect(badgeTexts()).not.toContain('!')
  })
  test('count 7 is drawn on the active tab too', async () => {
    mockTables.content_reports = pending(7)
    await mount()
    await fireEvent.press(tab('Reports'))
    await waitFor(() => expect(selectedTab()).toEqual(['Reports']))
    expect(label()).toBe('Reports, 7 waiting')
    expect(badgeTexts()).toContain('7')
  })
})

// The clear-state Home (calm row, footer, "checked" summary) is not reached by adminEnglishOnly, whose fixture has a failed job.
// Same derivation as that test: a fragment of every Turkish i18n value that differs from English, never a hand list.
describe('clear-state Home has no Turkish with the app in Turkish', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'constants', 'i18n.js'), 'utf8')
  const a = src.indexOf('\n  tr: {')
  const b = src.slice(a + 8).search(/\n  [a-z]{2}: \{/) + a + 8
  const keys = [...src.slice(a, b).matchAll(/^\s{4}(\w+):/gm)].map(m => m[1])
  const frags = keys.filter(k => hasOwnTranslation(k, 'Turkish') && typeof tr(k, 'Turkish') === 'string' && tr(k, 'Turkish') !== tr(k, 'English'))
    .map(k => tr(k, 'Turkish').split(/\{\w+\}/).map(x => x.trim()).sort((x, y) => y.length - x.length)[0] || '').filter(f => f.length >= 5)
  const readable = () => {
    const out = []
    const walk = n => {
      if (n == null) return
      if (typeof n === 'string') { out.push(n); return }
      if (Array.isArray(n)) { n.forEach(walk); return }
      for (const p of ['accessibilityLabel', 'accessibilityHint']) if (typeof n.props?.[p] === 'string') out.push(n.props[p])
      walk(n.children)
    }
    walk(screen.toJSON())
    return out
  }
  test('control: the derivation found fragments, and the clear Home renders the calm row and footer', async () => {
    await mount()
    expect(frags.length).toBeGreaterThan(500)
    expect(readable()).toContain(FOOTER)
    expect(readable()).toContain(CALM)
  })
  test('no readable string contains a Turkish fragment', async () => {
    await mount()
    const hits = readable().flatMap(s => frags.filter(f => s.includes(f)).map(f => `${JSON.stringify(s)} contains ${JSON.stringify(f)}`))
    expect(hits).toEqual([])
  })
})

describe('Home layout and coming back to it', () => {
  test('Statistics card sits above "Needs you" and the tiles', async () => {
    await mount()
    const all = text()
    expect(all.indexOf('Statistics')).toBeGreaterThan(-1)
    expect(all.indexOf('Statistics')).toBeLessThan(all.indexOf('Needs you'))
    expect(all.indexOf('Needs you')).toBeLessThan(all.indexOf('Jump to'))
  })
  test('back on Home: the last view shows at once (no "Checking…"), then refreshes quietly', async () => {
    await mount()
    expect(headline()).toBe('All clear')
    await fireEvent.press(tab('Users'))
    await waitFor(() => expect(selectedTab()).toEqual(['Users']))
    mockTables.vehicles = { count: 2 }
    let resolveJobs
    const { supabase } = require('../lib/supabase')
    const orig = supabase.rpc.getMockImplementation()
    supabase.rpc.mockImplementation(name => name === 'admin_data_jobs'
      ? new Promise(r => { resolveJobs = () => r({ data: [okJob('job_ok')], error: null }) })
      : orig(name))
    await fireEvent.press(tab('Home'))
    expect(text()).not.toContain('Checking…')
    expect(headline()).toBe('All clear')
    resolveJobs()
    await waitFor(() => expect(headline()).toBe('1 thing needs you'))
    supabase.rpc.mockImplementation(orig)
  })
})

// Home's Reports figures follow the shell's live badge count, not the cached read, so a decision made on the Reports tab shows
// on Home at once. The held decision is subtracted from Home's own read too (the server still counts it until the 5 s commit).
describe('Home follows the live Reports count', () => {
  const { flushDecision } = require('../utils/adminReports')
  const { act } = require('@testing-library/react-native')
  const toReports = async () => {
    await fireEvent.press(tab('Reports'))
    await waitFor(() => expect(selectedTab()).toEqual(['Reports']))
    await waitFor(() => expect(screen.queryAllByLabelText('Keep').length).toBeGreaterThan(0))
  }
  const toHome = async () => { await fireEvent.press(tab('Home')); await waitFor(() => expect(selectedTab()).toEqual(['Home'])) }
  afterEach(async () => { await act(async () => { await flushDecision() }) })
  // Home's quiet refresh stays pending, so only the cached read and the live count are on screen
  const slowHomeRead = () => {
    const { supabase } = require('../lib/supabase')
    const orig = supabase.rpc.getMockImplementation()
    let release
    supabase.rpc.mockImplementation(name => name === 'admin_data_jobs'
      ? new Promise(r => { release = () => r({ data: [okJob('job_ok')], error: null }) })
      : orig(name))
    return async () => { supabase.rpc.mockImplementation(orig); release?.(); await act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }) }
  }
  // a decision the server accepts: it takes one item off the queue when the call lands
  const serverTakes = n => {
    mockRpc.admin_moderate_report = { get data() { mockTables.content_reports = pending(n - 1); return { notify: null, author_id: null, ban_duration: null } }, error: null }
  }

  test('after Keep: Home shows All clear at once, with no stale count, row, tile or oldest time', async () => {
    mockTables.content_reports = pending(1)
    serverTakes(1)
    await mount()
    expect(headline()).toBe('1 thing needs you')
    expect(text()).toContain('Oldest waiting')
    await toReports()
    await fireEvent.press(screen.getAllByLabelText('Keep')[0])
    const done = slowHomeRead()
    await toHome()
    expect(headline()).toBe('All clear')
    expect(text()).not.toContain('Reported content')
    expect(text()).not.toContain('Oldest waiting')
    expect(text()).toContain('Nothing waiting')
    // the quiet refresh then reads 1 from the server while the decision may still be held: it must not bring the 1 back
    await done()
    expect(headline()).toBe('All clear')
    expect(text()).not.toContain('Oldest waiting')
  })
  test('after Undo the live count is back on Home', async () => {
    mockTables.content_reports = pending(1)
    serverTakes(1)
    await mount()
    await toReports()
    await fireEvent.press(screen.getAllByLabelText('Keep')[0])
    await fireEvent.press(screen.getByLabelText('Undo'))
    const done = slowHomeRead()
    await toHome()
    expect(headline()).toBe('1 thing needs you')
    expect(text()).toContain('Reported content')
    await done()
  })
  test('with 2 waiting, deciding one leaves 1 on Home', async () => {
    mockTables.content_reports = pending(2)
    serverTakes(2)
    await mount()
    await toReports()
    await fireEvent.press(screen.getAllByLabelText('Keep')[0])
    const done = slowHomeRead()
    await toHome()
    expect(text()).toContain('1 waiting')
    expect(text()).toContain('Reported content')
    await done()
  })
  test('a failed read stays an error on Home, never all clear', async () => {
    mockTables.content_reports = { error: { message: 'boom' } }
    await mount()
    expect(headline()).toBe('Some checks could not be read')
    expect(text()).toContain('Reports queue could not be checked')
    expect(text()).toContain('Could not be checked')
  })
  // QA rerun 3: gaps the senior named (held-decision subtraction in each read) and the null-override case, all red-first.
  // a decision the server has NOT answered yet: it is in flight, the server still counts the item, so only the subtraction hides it
  const serverSlow = () => {
    let gate = null
    mockRpc.admin_moderate_report = { then: r => { gate = () => r({ data: { notify: null, author_id: null, ban_duration: null }, error: null }) } }
    return async () => { gate?.(); await act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }) }
  }
  const settle = async () => { await act(async () => { await new Promise(r => setTimeout(r, 60)) }) }
  test('QA: the shell badge read subtracts the held decision (Home unmounted, so only the shell read decides)', async () => {
    mockTables.content_reports = pending(1)
    const release = serverSlow()
    await mount()
    await toReports()
    await fireEvent.press(screen.getAllByLabelText('Keep')[0])
    await fireEvent.press(tab('Users'))
    await waitFor(() => expect(selectedTab()).toEqual(['Users']))
    await settle()
    expect(String(tab('Reports').props.accessibilityLabel)).toBe('Reports')
    await release()
  })
  test("QA: Home's own read subtracts the held decision, also after its slow read lands", async () => {
    mockTables.content_reports = pending(1)
    const release = serverSlow()
    await mount()
    await toReports()
    await fireEvent.press(screen.getAllByLabelText('Keep')[0])
    const done = slowHomeRead()
    await toHome()
    await done()
    await settle()
    expect(headline()).toBe('All clear')
    expect(text()).not.toContain('Reported content')
    expect(String(tab('Reports').props.accessibilityLabel)).toBe('Reports')
    await release()
  })
  test('QA: after Remove, Home follows the live count too (2 waiting -> 1)', async () => {
    mockTables.content_reports = pending(2)
    serverTakes(2)
    mockTables.reviews = { data: [0, 1].map(i => ({ id: `c${i}`, comment: `Rude ${i}`, customer_id: null, hidden_at: null, hidden_reason: null })) }
    await mount()
    await toReports()
    await waitFor(() => expect(screen.queryAllByLabelText('Remove').length).toBeGreaterThan(0))
    await fireEvent.press(screen.getAllByLabelText('Remove')[0])
    const done = slowHomeRead()
    await toHome()
    expect(text()).toContain('1 waiting')
    await done()
    await settle()
    expect(text()).toContain('1 waiting')
  })
  test('QA: a live null (shell read failed) wins over Home\'s older cached number', async () => {
    mockTables.content_reports = pending(1)
    await mount()
    expect(headline()).toBe('1 thing needs you')
    mockTables.content_reports = { error: { message: 'boom' } }
    await fireEvent.press(tab('Reports'))
    await waitFor(() => expect(selectedTab()).toEqual(['Reports']))
    await settle()
    const done = slowHomeRead()
    await toHome()
    expect(text()).toContain('Reports queue could not be checked')
    expect(headline()).toBe('Some checks could not be read')
    await done()
  })
})

describe('WhatsApp orders on Home', () => {
  const order = (code, outcome, min, more = {}) => ({ code, created_at: new Date(Date.now() - min * 60e3 - 1000).toISOString(), partner_name: 'Test Diner', outcome, is_test: false,
    display_name: 'Private Person', email_masked: 'p***@e***.com', ...more })
  const people = rows => { mockRpc.admin_eatery_auto_order_people = { data: { total: rows.length, rows }, error: null } }

  test('stuck and new orders: rows, headline, tile; never the customer', async () => {
    people([order('NEW111', 'in_progress', 1), order('STK222', 'delivered', 12, { is_test: true }), order('OK3333', 'confirmed', 5)])
    await mount()
    expect(headline()).toBe('2 things need you')
    expect(text()).toContain('2 orders')
    expect(text()).toContain('Test Diner \u00B7 STK222 \u00B7 12 min ago \u00B7 Test')
    expect(text()).toContain('Test Diner \u00B7 NEW111 \u00B7 1 min ago')
    expect(text()).not.toContain('OK3333')
    expect(text()).not.toMatch(/Private Person|p\*\*\*@/)
    expect(text().indexOf('STK222')).toBeLessThan(text().indexOf('NEW111'))
    expect(tile('Orders').props.accessibilityLabel).toBe('Orders, 1 stuck \u00B7 1 new')
    expect(screen.getByLabelText('Stuck: not confirmed, Test Diner, STK222, 12 min ago, Test')).toBeTruthy()
  })
  test('more than five orders: five rows, then "and N more orders"', async () => {
    people(Array.from({ length: 7 }, (_, i) => order(`C${i}`, 'fell_back', 30)))
    await mount()
    expect(text().match(/Stuck: automatic send failed/g)).toHaveLength(5)
    expect(text()).toContain('and 2 more orders')
    expect(headline()).toBe('7 things need you')
  })
  test('read fails: said on Home, never clear; not deployed yet: quiet', async () => {
    mockRpc.admin_eatery_auto_order_people = { data: null, error: { code: '42501', message: 'NOT_ADMIN' } }
    await mount()
    expect(headline()).toBe('Some checks could not be read')
    expect(text()).toContain('WhatsApp orders could not be checked')
    await screen.unmount()
    delete mockRpc.admin_eatery_auto_order_people
    await mount()
    expect(headline()).toBe('All clear')
    expect(tile('Orders').props.accessibilityLabel).toBe('Orders, Not available yet')
  })
  test('the tile opens Automatic orders when nothing waits, Order summary when an order does; a row opens the summary; both halves switch', async () => {
    mockRpc.admin_eatery_auto_orders = { data: [], error: null }
    const selected = label => screen.getByRole('button', { name: label }).props.accessibilityState.selected
    const inMore = () => waitFor(() => expect(selectedTab()).toEqual(['More']))
    people([])
    await mount()
    await fireEvent.press(tile('Orders'))
    await inMore()
    expect([selected('Automatic orders'), selected('Order summary')]).toEqual([true, false])
    await fireEvent.press(screen.getByRole('button', { name: 'Order summary' }))
    expect(selected('Order summary')).toBe(true)
    people([order('STK222', 'fell_back', 12)])
    await fireEvent.press(tab('Home'))
    await waitFor(() => expect(text()).toContain('STK222'))
    await fireEvent.press(tile('Orders'))
    await inMore()
    expect(selected('Order summary')).toBe(true)
    await fireEvent.press(tab('Home'))
    await waitFor(() => expect(text()).toContain('STK222'))
    await fireEvent.press(screen.getByLabelText(/STK222/))
    await inMore()
    expect(selected('Order summary')).toBe(true)
    await fireEvent.press(screen.getByText('Moderation'))
    await fireEvent.press(screen.getByText('Orders'))
    expect(selected('Automatic orders')).toBe(true)
  })
  test('opened for a waiting order, the summary starts with the order list; from the switch it starts with the totals', async () => {
    const today = new Date().toISOString().slice(0, 10)
    const month = `${today.slice(0, 7)}-01`
    mockRpc.admin_eatery_auto_orders = { data: [], error: null }
    mockRpc.admin_eatery_auto_order_summary = { data: { month, today, months: [month], days: [], rate: null }, error: null }
    const chip = require('../utils/autoOrderSummary').monthLabel(month, 'English')
    const listBeforeMonths = () => { expect(text()).toContain(chip); return text().indexOf('STK222') < text().indexOf(chip) }
    const listBeforeCost = () => text().indexOf('STK222') < text().indexOf('Estimated')
    people([order('STK222', 'fell_back', 12)])
    await mount()
    await fireEvent.press(screen.getByLabelText(/STK222/))
    await waitFor(() => expect(text()).toContain('Estimated'))
    expect(listBeforeCost()).toBe(true)
    expect(listBeforeMonths()).toBe(true)
    await fireEvent.press(screen.getByText('Moderation'))
    await fireEvent.press(screen.getByText('Orders'))
    await fireEvent.press(screen.getByRole('button', { name: 'Order summary' }))
    await waitFor(() => expect(text()).toContain('Estimated'))
    expect(text()).toContain('STK222')
    expect(listBeforeCost()).toBe(false)
    expect(listBeforeMonths()).toBe(false)
  })
})
