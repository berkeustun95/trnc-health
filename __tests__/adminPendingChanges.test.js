// The admin "Pending changes" tab: a waiting request draws its fields (the label list was once deleted and the tab crashed).
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default)
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null, Feather: () => null }))
jest.mock('../screens/GaragesScreen', () => ({ __esModule: true, default: () => null }))
jest.mock('../utils/signOut', () => ({ signOutThisDevice: jest.fn() }))

const mockTables = { facility_change_requests: [], profiles: [] }
// A write answers with the row it changed unless mockWrites / mockReads says otherwise; every write is kept in mockLog.
const mockWrites = {}
const mockReads = {}
const mockLog = []
const mockRpc = jest.fn(async () => ({ data: [], error: null }))
jest.mock('../lib/supabase', () => {
  const chain = table => {
    let write = null
    let returnsRows = false
    const answer = () => {
      if (!write) return (mockReads[table] ?? (() => ({ data: mockTables[table] ?? [], error: null })))()
      mockLog.push({ table, patch: write })
      const res = (mockWrites[table] ?? (() => ({ data: [{ id: 'x' }], error: null })))()
      return returnsRows ? res : { ...res, data: null }   // no .select() on a write: no rows come back
    }
    const c = new Proxy({}, {
      get: (_, k) => {
        if (k === 'then') return (res, rej) => Promise.resolve().then(answer).then(res, rej)
        if (k === 'update') return patch => { write = patch; return c }
        if (k === 'select') return () => { returnsRows = true; return c }
        return () => c
      },
    })
    return c
  }
  return { supabase: { from: jest.fn(chain), rpc: (...a) => mockRpc(...a) } }
})

import { readFileSync } from 'fs'
import { join } from 'path'
import { Alert } from 'react-native'
import { render, screen, fireEvent, waitFor } from '@testing-library/react-native'
const { ChangesTab } = require('../screens/AdminScreen')

const facility = { name: 'Test Clinic', phone: '111', address: 'Old Street', opening_hours: '09-17', description: 'Old text', languages: ['Turkish'] }
const request = proposed => ({ id: 'r1', facility_id: 1, provider_id: 'p1', created_at: '2026-12-30T10:00:00Z', facilities: facility, proposed_changes: proposed })

beforeEach(() => {
  mockTables.facility_change_requests = []
  for (const o of [mockWrites, mockReads]) for (const k of Object.keys(o)) delete o[k]
  mockLog.length = 0
  mockRpc.mockClear()
  jest.spyOn(Alert, 'alert').mockImplementation(() => {})
})
afterEach(() => jest.restoreAllMocks())

test('no waiting request: the empty line', async () => {
  mockTables.facility_change_requests = []
  await render(<ChangesTab />)
  expect(await screen.findByText('No pending change requests.')).toBeTruthy()
})

test('a waiting request shows every changed field, old and new, and no unchanged one', async () => {
  mockTables.facility_change_requests = [request({ ...facility, name: undefined, phone: '222', address: 'New Street', opening_hours: '10-18', languages: 'Turkish, English' })]
  await render(<ChangesTab />)
  expect(await screen.findByText('Test Clinic')).toBeTruthy()
  for (const text of ['Phone', '111', '222', 'Address', 'Old Street', 'New Street', 'Opening Hours', '09-17', '10-18', 'Languages', 'Turkish, English', 'Approve & go live', 'Reject']) {
    expect(screen.getByText(text)).toBeTruthy()
  }
  expect(screen.queryByText('About')).toBeNull()
})

test('every field a provider can send has a label, so none is approved unseen', () => {
  const read = f => readFileSync(join(__dirname, '..', f), 'utf8')
  const sent = read('screens/ProviderScreen.js').match(/proposed_changes: \{([\s\S]*?)\n\s*\},?\n/)[1]
  const fields = [...sent.matchAll(/^\s*(\w+)\s*(?::|,)/gm)].map(m => m[1])
  const labels = read('screens/AdminScreen.js').match(/^const CHANGE_FIELD_LABELS = \{([\s\S]*?)^\}/m)?.[1] ?? ''
  expect(fields.length).toBeGreaterThan(0)
  expect([...labels.matchAll(/(\w+):/g)].map(m => m[1]).sort()).toEqual([...fields].sort())
})

// ─── Saving: a decision that did not save warns, tells the provider nothing, and leaves the request in the list ─────────
const refused = () => ({ data: null, error: { message: 'permission denied' } })
const noRows = () => ({ data: [], error: null })
const dropped = () => { throw new Error('Network request failed') }
// postgrest-js answers a non-2xx with an empty body as { error: { message: '' } }.
const noText = () => ({ data: null, error: { message: '' } })
const FAILURES = [['the server refuses it', refused], ['it changes no row', noRows], ['the connection drops', dropped], ['the error has no text', noText]]

// What supabase-js really hands back offline: the fetch error as text, not a throw.
const offline = () => ({ data: null, error: { message: 'TypeError: Network request failed' } })

const openRequest = async () => {
  mockTables.facility_change_requests = [request({ phone: '222' })]
  await render(<ChangesTab />)
  await screen.findByText('Test Clinic')
}
const approve = async () => { await fireEvent.press(screen.getByText('Approve & go live')) }
const reject = async () => {
  await fireEvent.press(screen.getByText('Reject'))
  const buttons = await screen.findAllByText('Reject')
  await fireEvent.press(buttons[buttons.length - 1])
}
const warned = async title => {
  await waitFor(() => expect(Alert.alert).toHaveBeenCalledTimes(1))
  expect(Alert.alert.mock.calls[0][0]).toBe(title)
  return Alert.alert.mock.calls[0][1]
}
const stillWaitingAndUntold = async () => {
  expect(mockRpc).not.toHaveBeenCalled()
  expect(await screen.findByText('Test Clinic')).toBeTruthy()
  expect(await screen.findByText('Approve & go live')).toBeTruthy()   // the button is back, not a spinner
}

test.each(FAILURES)('approve, the facility does not save because %s: a warning, and the request is not closed', async (_, answer) => {
  await openRequest()
  mockWrites.facilities = answer
  await approve()
  expect(await warned('Approval not saved')).toMatch(/still in the list/)
  expect(mockLog.map(w => w.table)).toEqual(['facilities'])
  await stillWaitingAndUntold()
})

test.each(FAILURES)('approve, the facility saves but the request does not because %s: the warning says the changes are live', async (_, answer) => {
  await openRequest()
  mockWrites.facility_change_requests = answer
  await approve()
  expect(await warned('Approval only half saved')).toMatch(/are live/)
  expect(mockLog.map(w => w.table)).toEqual(['facilities', 'facility_change_requests'])
  await stillWaitingAndUntold()
})

test.each([['returned', offline], ['thrown', dropped]])('offline (%s): the warning says so in plain words', async (_, answer) => {
  await openRequest()
  mockWrites.facilities = answer
  await approve()
  const shown = await warned('Approval not saved')
  expect(shown).toMatch(/No connection to the server/)
  expect(shown).not.toMatch(/TypeError|Network request failed/)
})

test.each(FAILURES)('reject does not save because %s: a warning, and no "not approved" message to the provider', async (_, answer) => {
  await openRequest()
  mockWrites.facility_change_requests = answer
  await reject()
  expect(await warned('Rejection not saved')).toMatch(/still in the list/)
  await stillWaitingAndUntold()
})

test('a blocked word is named in plain words, never as the raw code', async () => {
  await openRequest()
  mockWrites.facility_change_requests = () => ({ data: null, error: { message: 'BLOCKED_TERM' } })
  await reject()
  const text = await warned('Rejection not saved')
  expect(text).toMatch(/word filter/)
  expect(text).not.toMatch(/BLOCKED_TERM/)
})

test.each([['approve', approve, 'approved', 'Changes approved'], ['reject', reject, 'rejected', 'Changes not approved']])('%s that saves: no warning, the provider is told once', async (_, act, status, title) => {
  await openRequest()
  await act()
  await waitFor(() => expect(mockRpc).toHaveBeenCalledTimes(1))
  expect(mockRpc.mock.calls[0][1]).toMatchObject({ p_user_id: 'p1', p_title: title })
  expect(mockLog.at(-1)).toMatchObject({ table: 'facility_change_requests', patch: { status } })
  expect(Alert.alert).not.toHaveBeenCalled()
})

// ─── Loading ────────────────────────────────────────────────────────────────
test.each([['an error', refused], ['a dropped connection', dropped]])('loading fails with %s: an error with a retry, not an empty list; the retry loads it', async (_, answer) => {
  mockTables.facility_change_requests = [request({ phone: '222' })]
  mockReads.facility_change_requests = answer
  await render(<ChangesTab />)
  expect(await screen.findByText('Pending changes could not be loaded')).toBeTruthy()
  expect(screen.queryByText('No pending change requests.')).toBeNull()
  expect(screen.queryByText(/Pending changes \(/)).toBeNull()
  delete mockReads.facility_change_requests
  await fireEvent.press(screen.getByText('Try again'))
  expect(await screen.findByText('Test Clinic')).toBeTruthy()
  expect(screen.queryByText('Pending changes could not be loaded')).toBeNull()
})

test('only the provider name fails to load: the request still shows', async () => {
  mockTables.facility_change_requests = [request({ phone: '222' })]
  mockReads.profiles = dropped
  await render(<ChangesTab />)
  expect(await screen.findByText('Test Clinic')).toBeTruthy()
})

// ─── Same old and new value ─────────────────────────────────────────────────
test.each([
  ['one language, list against text', { languages: ['Turkish'] }, { languages: 'Turkish' }, 'Languages'],
  ['the same languages in another order', { languages: ['Turkish', 'English'] }, { languages: 'English, Turkish' }, 'Languages'],
  ['no language, empty list against nothing', { languages: [] }, { languages: null }, 'Languages'],
  ['an empty text against nothing', { description: '' }, { description: null }, 'About'],
  ['only spaces around it', { address: 'Old Street ' }, { address: 'Old Street' }, 'Address'],
  ['a field the request does not carry', { description: 'Old text' }, {}, 'About'],
])('not shown as a change: %s', async (_, live, proposed, label) => {
  mockTables.facility_change_requests = [{ ...request({ phone: '222', ...proposed }), facilities: { ...facility, ...live } }]
  await render(<ChangesTab />)
  expect(await screen.findByText('222')).toBeTruthy()   // the real change in the same request still shows
  expect(screen.queryByText(label)).toBeNull()
})

test('a language really added or removed still shows', async () => {
  mockTables.facility_change_requests = [{ ...request({ languages: 'Turkish' }), facilities: { ...facility, languages: ['Turkish', 'English'] } }]
  await render(<ChangesTab />)
  expect(await screen.findByText('Languages')).toBeTruthy()
  expect(screen.getByText('Turkish, English')).toBeTruthy()
})

test('a request where nothing differs says so and can still be closed', async () => {
  mockTables.facility_change_requests = [request({ ...facility, name: undefined, languages: 'Turkish' })]
  await render(<ChangesTab />)
  expect(await screen.findByText('Nothing is different from what is live now.')).toBeTruthy()
  expect(screen.getByText('Reject')).toBeTruthy()
})
