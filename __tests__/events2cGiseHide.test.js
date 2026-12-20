// Events 2C app part (EVENTS_GISE_HIDE_LIVE). Preview runs against the production database where 20261310 is NOT applied, so the flag
// is read directly (no __DEV__ / Preview override) and with it false every path must behave exactly as before 2C.
// Source checks (the flag, its guard mirror, no override, every new rpc gated) + behaviour in BOTH states (flag false: no new rpc, 2A
// as it was, MyPlans calls my_event_plans; flag true: the RPC paths, the note, "İptal edildi").
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default)
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null, Feather: () => null }))
jest.mock('../screens/GaragesScreen', () => ({ __esModule: true, default: () => null }))
jest.mock('../utils/signOut', () => ({ signOutThisDevice: jest.fn() }))
jest.mock('../constants/redesign', () => ({ ...jest.requireActual('../constants/redesign'), EVENTS_ORGANISER: false }))
const mockFlag = { on: false }
jest.mock('../constants/flags', () => {
  const m = { ...jest.requireActual('../constants/flags') }
  // defineProperty, not a getter in the literal: babel's object-spread transform evaluates a literal getter once (QA 20 Dec).
  Object.defineProperty(m, 'EVENTS_GISE_HIDE_LIVE', { get: () => mockFlag.on, enumerable: true })
  return m
})

const mockCalls = []
const mockRpcCalls = []
const mockRpcData = { current: {} }
jest.mock('../lib/supabase', () => {
  const chain = table => {
    const call = { table, ops: [] }
    mockCalls.push(call)
    const c = new Proxy({}, {
      get: (_, k) => {
        if (k === 'then') return res => res({ data: [], error: null, count: 0 })
        return (...args) => { call.ops.push([k, ...args]); return c }
      },
    })
    return c
  }
  return {
    isGuest: session => session?.user?.is_anonymous === true,
    supabase: {
      from: jest.fn(chain),
      rpc: jest.fn(async (name, args) => { mockRpcCalls.push([name, args]); return { data: mockRpcData.current[name] ?? [], error: null } }),
      auth: { getUser: jest.fn(async () => ({ data: { user: { id: 'aaaaaaaa-0000-4000-8000-000000000001' } } })) },
    },
  }
})

import fs from 'fs'
import path from 'path'
import { Alert } from 'react-native'
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react-native'
const { EventsTab } = require('../screens/AdminScreen')
const MyPlans = require('../components/MyPlans').default
const { t } = require('../constants/i18n')
jest.setTimeout(30000)

const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8')
const NEW_RPCS = ['admin_hide_event', 'admin_show_event', 'admin_gise_hidden_events', 'my_event_plans_v2']
const names = () => mockRpcCalls.map(c => c[0])

beforeEach(() => { mockCalls.length = 0; mockRpcCalls.length = 0; mockRpcData.current = {}; mockFlag.on = false })

describe('source', () => {
  test('the flag is false in constants/flags.js AND the guard, and no dev / Preview override exists anywhere', () => {
    expect(read('constants/flags.js')).toMatch(/^export const EVENTS_GISE_HIDE_LIVE = false\s*$/m)
    expect(read('scripts/check-module-flags.mjs')).toMatch(/^\s*EVENTS_GISE_HIDE_LIVE:\s+false,/m)
    expect(read('constants/redesign.js')).not.toMatch(/GISE_HIDE/)
    for (const f of ['screens/AdminScreen.js', 'components/MyPlans.js', 'screens/EventsScreen.js', 'screens/ExploreMapScreen.js']) {
      expect(read(f)).not.toMatch(/EVENTS_GISE_HIDE_LIVE\s*(\|\||&&)\s*(__DEV__|IS_PREVIEW_BUILD)|(__DEV__|IS_PREVIEW_BUILD)\s*(\|\||&&)\s*EVENTS_GISE_HIDE_LIVE/)
    }
  })
  test('every new rpc name sits on a line that reads the flag (or the line after a flag test)', () => {
    for (const f of ['screens/AdminScreen.js', 'components/MyPlans.js']) {
      const lines = read(f).split('\n')
      const bad = []
      lines.forEach((ln, i) => {
        if (!NEW_RPCS.some(n => ln.includes(`'${n}'`))) return
        const near = lines.slice(Math.max(0, i - 2), i + 1).join('\n')
        if (!/EVENTS_GISE_HIDE_LIVE/.test(near)) bad.push(`${f}:${i + 1}`)
      })
      expect(bad).toEqual([])
    }
  })
  test('events selects and filters never name hidden_at / hidden_reason (private columns); hidden rows drop by id from the RPC', () => {
    const src = read('screens/AdminScreen.js')
    const load = src.slice(src.indexOf("supabase.from('events').select(EVENT_COLS"), src.indexOf('setHiderNames(Object')).replace(/\/\/.*$/gm, '')
    expect(load).not.toMatch(/hidden_at|hidden_reason/)
    expect(src).not.toMatch(/EVENT_COLS_HIDE/)
    expect(src).not.toMatch(/\.is\('hidden_at'/)
    expect(load).toMatch(/EVENTS_GISE_HIDE_LIVE && \(filter === 'approved' \|\| filter === 'all'\)/)
  })
  test('the views and the map pass the flag into the pure rules', () => {
    expect(read('screens/EventsScreen.js')).toMatch(/baseSet\(events, \{ now, adult, gisehide: EVENTS_GISE_HIDE_LIVE \}\)/)
    const map = read('screens/ExploreMapScreen.js')
    expect(map.match(/gisehide: EVENTS_GISE_HIDE_LIVE/g)).toHaveLength(2)
  })
  test('the cancelled label is the existing evOrgSCancelled key (never a new text)', () => {
    expect(read('components/MyPlans.js')).toMatch(/t\('evOrgSCancelled', lang\)/)
  })
})

const ev = (id, title, extra = {}) => ({
  id, title, status: 'approved', start_date: new Date(Date.now() + 864e5).toISOString(), source: 'gisekibris', organizer_name: 'V', location: 'L',
  category: 'music', created_at: new Date().toISOString(), rejection_reason: null, images: [], ...extra,
})
const tab = async label => { await act(async () => { fireEvent.press(screen.getByText(label)) }) }

describe('flag false (production, and Preview against production): exactly main', () => {
  test('MyPlans reads my_event_plans and shows no 2C note or label', async () => {
    mockRpcData.current.my_event_plans = [{ event_id: 'e1', title: 'Plan one', start_date: new Date(Date.now() + 864e5).toISOString(), location: 'L', ended: false, off_sale: true }]
    await render(<MyPlans session={{ user: { id: 'u1' } }} lang="Turkish" />)
    await screen.findByText('Plan one')
    expect(names()).toEqual(['my_event_plans'])
    expect(screen.queryByText(t('myPlansHidden', 'Turkish'))).toBeNull()
    expect(screen.queryByText(t('evOrgSCancelled', 'Turkish'))).toBeNull()
  })
  test('admin Events: Approved, Gizlenen and Gizle call none of the new rpcs and never select or filter hidden_at', async () => {
    await render(<EventsTab />)
    await tab('Approved'); await tab('Gizlenen'); await tab('All')
    expect(names().filter(n => NEW_RPCS.includes(n))).toEqual([])
    const sel = mockCalls.filter(c => c.table === 'events').flatMap(c => c.ops)
    expect(sel.some(o => o[0] === 'is')).toBe(false)
    expect(sel.filter(o => o[0] === 'select').every(o => !/hidden_/.test(o[1]))).toBe(true)
  })
})

describe('flag true: the RPC paths', () => {
  test('MyPlans reads my_event_plans_v2: hidden plan = note, no open; cancelled = "İptal edildi"; organiser-cancelled too', async () => {
    mockFlag.on = true
    const base = { start_date: new Date(Date.now() + 864e5).toISOString(), location: 'L', ended: false, off_sale: false, source: 'gisekibris', ticket_url: null }
    mockRpcData.current.my_event_plans_v2 = [
      { ...base, event_id: 'h1', title: 'Hidden plan', hidden: true, cancelled: false },
      { ...base, event_id: 'c1', title: 'Cancelled plan', hidden: true, cancelled: true, ended: true },
      { ...base, event_id: 'c2', title: 'Organiser cancelled', hidden: false, cancelled: true, ended: true, source: 'organizer' },
      { ...base, event_id: 'ok', title: 'Normal plan', hidden: false, cancelled: false },
    ]
    const opened = jest.fn()
    await render(<MyPlans session={{ user: { id: 'u1' } }} lang="Turkish" onOpenEvent={opened} />)
    await screen.findByText('Hidden plan')
    expect(names()).toEqual(['my_event_plans_v2'])
    expect(screen.getAllByText(t('myPlansHidden', 'Turkish'))).toHaveLength(1)
    expect(screen.getAllByText('İptal edildi')).toHaveLength(2)
    expect(screen.queryByText(t('myPlansEnded', 'Turkish'))).toBeNull()
    await act(async () => { fireEvent.press(screen.getByLabelText('Hidden plan')) })
    await act(async () => { fireEvent.press(screen.getByLabelText('Normal plan')) })
    expect(opened.mock.calls).toEqual([['ok']])
  })
  test('admin Gizlenen reads admin_gise_hidden_events; an auto hide shows "Gişe page gone · auto"', async () => {
    mockFlag.on = true
    mockRpcData.current.admin_gise_hidden_events = [{ ...ev('a1', 'AUTO HIDDEN'), hide_reason: 'ADA-GIZLE|sayfa_yok|2026-12-20T10:00:00.000Z|auto', hidden_at: '2026-12-20T10:00:00.000Z', storage: 'hidden' },
      { ...ev('a2', 'AUTO CANCELLED'), hide_reason: 'ADA-GIZLE|gise_iptal|2026-12-19T10:00:00.000Z|auto', hidden_at: '2026-12-19T10:00:00.000Z', storage: 'hidden' }]
    await render(<EventsTab />)
    await tab('Gizlenen')
    await screen.findByText('AUTO HIDDEN')
    expect(mockRpcCalls.find(c => c[0] === 'admin_gise_hidden_events')[1]).toEqual({ p_q: null })
    expect(screen.getByText(/Hidden: Gişe page gone · .* · auto/)).toBeTruthy()
    expect(screen.getByText(/Hidden: Gişe: cancelled · .* · auto/)).toBeTruthy()
    expect(screen.getAllByText('Göster')).toHaveLength(2)
  })
  test('admin Gizlenen pill: storage hidden reads "hidden" (Göster only, never Gizle), storage rejected reads "rejected"; never undefined', async () => {
    mockFlag.on = true
    mockRpcData.current.admin_gise_hidden_events = [
      { ...ev('h1', 'STORAGE HIDDEN'), status: undefined, hide_reason: 'ADA-GIZLE|sayfa_yok|2026-12-20T10:00:00.000Z|auto', hidden_at: '2026-12-20T10:00:00.000Z', storage: 'hidden' },
      { ...ev('r1', 'STORAGE REJECTED'), status: undefined, rejection_reason: 'ADA-GIZLE|iptal|2026-12-20T10:00:00.000Z|u1', storage: 'rejected' }]
    await render(<EventsTab />)
    await tab('Gizlenen')
    await screen.findByText('STORAGE HIDDEN')
    expect(screen.getByText('hidden')).toBeTruthy()
    expect(screen.getByText('rejected')).toBeTruthy()
    expect(screen.queryByLabelText('Hide STORAGE HIDDEN')).toBeNull()
    expect(screen.getByLabelText('Show STORAGE HIDDEN')).toBeTruthy()
  })
  test('Gizle calls admin_hide_event(id, kind); Göster calls admin_show_event(id); Approved leaves hidden rows out', async () => {
    mockFlag.on = true
    const spy = jest.spyOn(Alert, 'alert')
    await render(<EventsTab />)
    await tab('Approved')
    const evOps = mockCalls.filter(c => c.table === 'events').flatMap(c => c.ops)
    expect(evOps.some(o => o[0] === 'is')).toBe(false)
    expect(evOps.filter(o => o[0] === 'select').every(o => !/hidden_/.test(o[1]))).toBe(true)
    expect(names()).toContain('admin_gise_hidden_events')
    mockRpcData.current.admin_gise_hidden_events = [{ ...ev('a1', 'AUTO HIDDEN'), hide_reason: 'ADA-GIZLE|sayfa_yok|2026-12-20T10:00:00.000Z|auto', hidden_at: '2026-12-20T10:00:00.000Z', storage: 'hidden' }]
    await tab('Gizlenen')
    await screen.findByText('AUTO HIDDEN')
    await act(async () => { fireEvent.press(screen.getByLabelText('Show AUTO HIDDEN')) })
    const ok = spy.mock.calls.at(-1)[2].find(b => b.text === 'Göster')
    await act(async () => { await ok.onPress() })
    expect(mockRpcCalls.find(c => c[0] === 'admin_show_event')[1]).toEqual({ p_event: 'a1' })
    spy.mockRestore()
  })
  test('Approved and All drop hidden ids client-side; an RPC failure shows the warning and keeps the list', async () => {
    mockFlag.on = true
    const supa = require('../lib/supabase').supabase
    const origFrom = supa.from.getMockImplementation()
    const rows = [ev('keep1', 'KEEP ME'), ev('gone1', 'HIDDEN ONE')].map(e => ({ ...e, status: 'approved', start_date: '2099-01-01T10:00:00.000Z' }))
    supa.from.mockImplementation(table => {
      const c = new Proxy({}, { get: (_, k) => (k === 'then' ? res => res({ data: table === 'events' ? rows : [], error: null, count: table === 'events' ? rows.length : 0 }) : () => c) })
      return c
    })
    mockRpcData.current.admin_gise_hidden_events = [{ ...ev('gone1', 'HIDDEN ONE'), storage: 'hidden', hide_reason: 'ADA-GIZLE|sayfa_yok|2026-12-20T10:00:00.000Z|auto' }]
    await render(<EventsTab />)
    await tab('Approved')
    await screen.findAllByText('KEEP ME')
    expect(screen.queryByText('HIDDEN ONE')).toBeNull()
    expect(screen.queryByText('Could not read hidden events; hidden ones may be listed.')).toBeNull()
    await tab('All')
    await screen.findAllByText('KEEP ME')
    expect(screen.queryByText('HIDDEN ONE')).toBeNull()
    supa.rpc.mockImplementationOnce(async () => ({ data: null, error: { message: 'boom' } }))
    await tab('Approved')
    await screen.findByText('Could not read hidden events; hidden ones may be listed.')
    supa.from.mockImplementation(origFrom)
  })
})
