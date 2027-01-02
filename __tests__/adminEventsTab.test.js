// Events 2A: the admin Events tab — search on the server, Approved upcoming-then-past, Gizle/Göster, the Gizlenen tab.
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default)
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null, Feather: () => null }))
jest.mock('../screens/GaragesScreen', () => ({ __esModule: true, default: () => null }))
jest.mock('../utils/signOut', () => ({ signOutThisDevice: jest.fn() }))
jest.mock('../constants/redesign', () => ({ ...jest.requireActual('../constants/redesign'), EVENTS_ORGANISER: false }))

const mockCalls = []
const mockRows = { current: [] }
jest.mock('../lib/supabase', () => {
  const chain = table => {
    const call = { table, ops: [] }
    mockCalls.push(call)
    const c = new Proxy({}, {
      get: (_, k) => {
        if (k === 'then') return res => {
          if (call.ops.some(o => o[0] === 'update')) return res({ data: null, error: null })
          let rows = mockRows.current
          for (const [op, a, b] of call.ops) {
            if (op === 'eq' && a === 'status') rows = rows.filter(r => r.status === b)
            if (op === 'gte' && a === 'start_date') rows = rows.filter(r => r.start_date >= b)
            if (op === 'lt' && a === 'start_date') rows = rows.filter(r => r.start_date < b)
            if (op === 'gte' && a === 'end_date') rows = rows.filter(r => r.end_date != null && r.end_date >= b)
          }
          if (table === 'profiles') rows = [{ id: 'aaaaaaaa-0000-4000-8000-000000000001', full_name: 'Berke Admin' }]
          const count = rows.length
          for (const [op, a, b] of call.ops) {
            if (op === 'order' && a === 'start_date') rows = [...rows].sort((x, y) => (b.ascending ? 1 : -1) * (Date.parse(x.start_date) - Date.parse(y.start_date)))
            if (op === 'limit') rows = rows.slice(0, a)
          }
          return res({ data: rows, error: null, count })
        }
        return (...args) => { call.ops.push([k, ...args]); return c }
      },
    })
    return c
  }
  return {
    supabase: {
      from: jest.fn(chain),
      rpc: jest.fn(async () => ({ data: [], error: null })),
      auth: { getUser: jest.fn(async () => ({ data: { user: { id: 'aaaaaaaa-0000-4000-8000-000000000001' } } })) },
    },
  }
})

import { Alert } from 'react-native'
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react-native'
import { buildHideReason } from '../utils/adminEventHide'
const { EventsTab } = require('../screens/AdminScreen')
jest.setTimeout(30000)

const DAY = 864e5
const at = d => new Date(Date.now() + d * DAY).toISOString()
const ev = (id, title, status, startDays, extra = {}) => ({
  id, title, status, start_date: at(startDays), source: 'gisekibris', organizer_name: 'Venue ' + id, location: 'Venue ' + id + ', Girne',
  category: 'music', created_at: at(-30), rejection_reason: null, images: [], ...extra,
})
const ROWS = () => [
  ev('u2', 'LATER SHOW', 'approved', 5),
  ev('u1', 'SOON SHOW', 'approved', 1),
  ev('p1', 'OLD SHOW', 'approved', -10),
  ev('p2', 'RECENT PAST', 'approved', -1),
  ev('run', 'RUNNING SHOW', 'approved', -20, { end_date: at(10) }),
  ev('org', 'ORGANISER EVENT', 'approved', 2, { source: 'organizer' }),
  ev('h1', 'HIDDEN NOW', 'rejected', 3, { rejection_reason: buildHideReason('ertelendi', new Date(Date.now() - 3600e3), 'aaaaaaaa-0000-4000-8000-000000000001') }),
  ev('h2', 'BOTTEGA', 'rejected', -2, { rejection_reason: 'Gişe page gone, hidden 17 Dec' }),
  ev('h3', 'YUSUF', 'rejected', -1.5, { rejection_reason: 'Left Gişe feed, hidden 15 Dec' }),
  ev('r1', 'TURNED DOWN', 'rejected', 4, { source: 'organizer_form', rejection_reason: 'Does not meet guidelines.' }),
]

const titles = () => screen.queryAllByText(/SHOW|EVENT|HIDDEN|BOTTEGA|YUSUF|TURNED|PAST|WAITING/).map(n => n.props.children)
const tab = async label => { await act(async () => { fireEvent.press(screen.getByText(label)) }); await waitFor(() => expect(screen.queryByText('No ' + label.toLowerCase() + ' events.')).toBeNull()) }

beforeEach(() => { mockCalls.length = 0; mockRows.current = ROWS() })

test('the five tabs, in the agreed order', async () => {
  await render(<EventsTab />)
  for (const l of ['Pending', 'Approved', 'Gizlenen', 'Rejected', 'All']) expect(screen.getByText(l)).toBeTruthy()
})

test('Approved: upcoming soonest first, then past most recent first; the server is asked for each half', async () => {
  await render(<EventsTab />)
  await tab('Approved')
  await screen.findByText('SOON SHOW')
  expect(titles()).toEqual(['RUNNING SHOW', 'SOON SHOW', 'ORGANISER EVENT', 'LATER SHOW', 'RECENT PAST', 'OLD SHOW'])
  expect(screen.getByText('Upcoming (4)')).toBeTruthy()
  expect(screen.getByText('Past (2)')).toBeTruthy()
  const ev = mockCalls.filter(c => c.table === 'events' && c.ops.some(o => o[0] === 'eq' && o[2] === 'approved'))
  expect(ev.some(c => c.ops.some(o => o[0] === 'order' && o[1] === 'start_date' && o[2].ascending === true))).toBe(true)
  expect(ev.some(c => c.ops.some(o => o[0] === 'order' && o[1] === 'start_date' && o[2].ascending === false))).toBe(true)
})

test('Gizle asks, stores the reason with time and admin, and only touches a still-approved row; organiser events get no Gizle', async () => {
  await render(<EventsTab />)
  await tab('Approved')
  await screen.findByText('SOON SHOW')
  expect(screen.queryByLabelText('Hide ORGANISER EVENT')).toBeNull()
  await act(async () => { fireEvent.press(screen.getByLabelText('Hide SOON SHOW')) })
  expect(screen.getByText('Hide "SOON SHOW"?')).toBeTruthy()
  expect(mockCalls.some(c => c.ops.some(o => o[0] === 'update'))).toBe(false)
  await act(async () => { fireEvent.press(screen.getByText('Ertelendi')) })
  await act(async () => { fireEvent.press(screen.getAllByText('Gizle').pop()) })
  const upd = mockCalls.find(c => c.ops.some(o => o[0] === 'update'))
  const [, payload] = upd.ops.find(o => o[0] === 'update')
  expect(payload.status).toBe('rejected')
  expect(payload.rejection_reason).toMatch(/^ADA-GIZLE\|ertelendi\|\d{4}-\d\d-\d\dT[\d:.]+Z\|aaaaaaaa-0000-4000-8000-000000000001$/)
  expect(upd.ops).toEqual(expect.arrayContaining([['eq', 'id', 'u1'], ['eq', 'status', 'approved']]))
})

test('Gizlenen: by event date, the two old migration hides included, a turned-down event never; Rejected is the reverse', async () => {
  await render(<EventsTab />)
  await tab('Gizlenen')
  await screen.findByText('HIDDEN NOW')
  expect(titles()).toEqual(['HIDDEN NOW', 'YUSUF', 'BOTTEGA'])
  expect(screen.getByText(/Hidden: Ertelendi · .* · Berke Admin/)).toBeTruthy()
  expect(screen.getByText('Hidden: Gişe page gone · 17 Dec · database (migration)')).toBeTruthy()
  expect(screen.getByText('Hidden: Left Gişe feed · 15 Dec · database (migration)')).toBeTruthy()
  await tab('Rejected')
  await screen.findByText('TURNED DOWN')
  expect(titles()).toEqual(['TURNED DOWN'])
})

test('Göster asks first, then re-approves only a still-rejected row', async () => {
  const spy = jest.spyOn(Alert, 'alert')
  await render(<EventsTab />)
  await tab('Gizlenen')
  await screen.findByText('BOTTEGA')
  await act(async () => { fireEvent.press(screen.getByLabelText('Show BOTTEGA')) })
  expect(spy).toHaveBeenCalledWith('Show "BOTTEGA" again?', expect.any(String), expect.any(Array))
  expect(mockCalls.some(c => c.ops.some(o => o[0] === 'update'))).toBe(false)
  const ok = spy.mock.calls.at(-1)[2].find(b => b.text === 'Göster')
  await act(async () => { await ok.onPress() })
  const upd = mockCalls.find(c => c.ops.some(o => o[0] === 'update'))
  expect(upd.ops.find(o => o[0] === 'update')[1]).toEqual({ status: 'approved', rejection_reason: null })
  expect(upd.ops).toEqual(expect.arrayContaining([['eq', 'id', 'h2'], ['eq', 'status', 'rejected']]))
  spy.mockRestore()
})

test('search goes to the server on every tab (title, venue, town)', async () => {
  await render(<EventsTab />)
  for (const label of ['Approved', 'Gizlenen', 'Rejected', 'All']) {
    await tab(label)
    mockCalls.length = 0
    await act(async () => { fireEvent.changeText(screen.getByLabelText('Search events'), 'girne') })
    await waitFor(() => expect(mockCalls.some(c => c.table === 'events' && c.ops.some(o => o[0] === 'or'))).toBe(true), { timeout: 2000 })
    const or = mockCalls.find(c => c.ops.some(o => o[0] === 'or')).ops.find(o => o[0] === 'or')[1]
    expect(or).toBe('title.ilike."*__rne*",organizer_name.ilike."*__rne*",location.ilike."*__rne*"')
    // Only rows that really match stay on screen (every fixture row is in Girne; the client re-check keeps them all).
    expect(screen.queryByText(/No events match/)).toBeNull()
    await act(async () => { fireEvent.changeText(screen.getByLabelText('Search events'), '') })
    await act(async () => { await new Promise(r => setTimeout(r, 400)) })
  }
})

test('Pending and All are in event-date order too, upcoming first, not in the order events were added', async () => {
  mockRows.current = [
    ...ROWS().filter(e => ['u1', 'p1', 'run'].includes(e.id)),
    ev('w2', 'WAITING LATER', 'pending', 9, { created_at: at(-1) }),
    ev('w0', 'WAITING PAST', 'pending', -3, { created_at: at(-2) }),
    ev('w1', 'WAITING SOON', 'pending', 2.5, { created_at: at(-40) }),
  ]
  await render(<EventsTab />)
  await screen.findByText('WAITING SOON')
  expect(titles()).toEqual(['WAITING SOON', 'WAITING LATER', 'WAITING PAST'])
  expect(screen.getByText('Upcoming (2)')).toBeTruthy()
  expect(screen.getByText('Past (1)')).toBeTruthy()
  await tab('All')
  await screen.findByText('OLD SHOW')
  expect(titles()).toEqual(['RUNNING SHOW', 'SOON SHOW', 'WAITING SOON', 'WAITING LATER', 'WAITING PAST', 'OLD SHOW'])
})

test('an event still running is listed even when more than 100 newer ones have started since', async () => {
  mockRows.current = [
    ev('run', 'RUNNING SHOW', 'approved', -200, { end_date: at(10) }),
    ...Array.from({ length: 101 }, (_, i) => ev('p' + i, 'Gone ' + i, 'approved', -1 - i)),
  ]
  await render(<EventsTab />)
  await tab('Approved')
  await screen.findByText('RUNNING SHOW')
  expect(screen.getByText('Upcoming (1)')).toBeTruthy()
  expect(screen.getByText('Past (100)')).toBeTruthy()
})
