// Duty tab swap: the picker lists roster candidates, Confirm goes through the admin_swap_duty RPC, and admin-push is
// invoked only after the RPC says ok:true. Refusals keep the sheet open with a mapped message and never push.
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default)
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null, Feather: () => null }))
jest.mock('../utils/useKeyboardTop', () => ({ __esModule: true, default: () => null }))

const mockTables = {}
const mockRpc = {}
const mockInvoke = jest.fn()
const mockRpcCalls = []
jest.mock('../lib/supabase', () => {
  const chain = table => {
    const c = new Proxy({}, { get: (_, k) => (k === 'then' ? res => res({ data: mockTables[table] ?? [], error: null, count: 0 }) : () => c) })
    return c
  }
  return {
    supabase: {
      from: jest.fn(chain),
      rpc: jest.fn(async (name, args) => { mockRpcCalls.push([name, args]); return name in mockRpc ? mockRpc[name] : { data: null, error: { code: 'PGRST202', message: 'missing' } } }),
      functions: { invoke: (...a) => mockInvoke(...a) },
      auth: { signOut: jest.fn() },
    },
  }
})
jest.mock('../screens/GaragesScreen', () => ({ __esModule: true, default: () => null }))
jest.mock('../utils/signOut', () => ({ signOutThisDevice: jest.fn() }))
jest.mock('../utils/loadEateryPartners', () => ({ loadEateryPartners: jest.fn(async () => ({ rows: [], error: null })) }))

import { render, screen, fireEvent, waitFor } from '@testing-library/react-native'
import { t } from '../constants/i18n'
import { famagustaDate } from '../utils/famagustaDate'
const AdminScreen = require('../screens/AdminScreen').default
jest.setTimeout(30000)

const E = k => t(k, 'English')
const CAND = { name: 'Beta Pharmacy', address: 'Side St', phone: '0392 000 00 00', last_duty_date: null, has_coords: true }
const OK = coordsMissing => ({ data: { ok: true, swap_id: 's1', old_name: 'Alpha Pharmacy', coords_missing: coordsMissing, row: { id: 'd1', duty_date: '2026-12-14', region: 'Famagusta', name: 'Beta Pharmacy', address: 'Side St', phone: '0392 000 00 00', open_from: '09:00', open_until: '18:00' } }, error: null })

const openSheet = async () => {
  await render(<AdminScreen session={{ user: { id: 'admin-1' } }} lang="English" />)
  await fireEvent.press(await screen.findByLabelText('More'))
  await fireEvent.press(screen.getByText('Duty'))
  await fireEvent.press(await screen.findByText('Swap'))
  await screen.findByText('Replace pharmacy')
}
const pickAndConfirm = async () => {
  await fireEvent.press(await screen.findByText('Beta Pharmacy'))
  await fireEvent.press(screen.getByText('Confirm'))
}

beforeEach(() => {
  for (const k of Object.keys(mockTables)) delete mockTables[k]
  for (const k of Object.keys(mockRpc)) delete mockRpc[k]
  mockRpcCalls.length = 0
  mockInvoke.mockReset()
  mockInvoke.mockResolvedValue({ data: { ok: true, outcome: 'sent', recipients: 3, pushed: 2, test: true }, error: null })
  mockTables.duty_list = [{ id: 'd1', name: 'Alpha Pharmacy', address: 'Main St', phone: null, region: 'Famagusta', open_from: '09:00', open_until: '18:00' }]
  mockRpc.admin_duty_swap_candidates = { data: [CAND], error: null }
  mockRpc.admin_data_jobs = { data: [], error: null }
  mockRpc.admin_user_counts = { data: { total: 0, new_today: 0, new_week: 0, new_month: 0, daily: [], accounts: 0, guests: 0, platform_ios: 0, platform_android: 0, platform_unknown: 0 }, error: null }
})

test('RPC ok: admin-push is invoked once with the duty_list_id, success line names old and new', async () => {
  mockRpc.admin_swap_duty = OK(false)
  await openSheet()
  expect(mockRpcCalls.find(c => c[0] === 'admin_duty_swap_candidates')[1]).toEqual({ p_duty_list_id: 'd1' })
  await pickAndConfirm()
  await screen.findByText(E('adminSwapSuccess').replace('{old}', 'Alpha Pharmacy').replace('{new}', 'Beta Pharmacy').replace('{date}', '2026-12-14'))
  await waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(1))
  expect(mockRpcCalls.find(c => c[0] === 'admin_swap_duty')[1]).toEqual({ p_duty_list_id: 'd1', p_new_name: 'Beta Pharmacy' })
  const [fn, { body }] = mockInvoke.mock.calls[0]
  expect(fn).toBe('admin-push')
  expect(body).toMatchObject({ kind: 'duty_swap', duty_list_id: 'd1' })
  expect(screen.queryByText(E('adminSwapPushRetry'))).toBeNull()
})

test('RPC refusal already_on_duty: no admin-push, mapped message, sheet stays open and clears on a new pick', async () => {
  mockRpc.admin_swap_duty = { data: { ok: false, error: 'already_on_duty' }, error: null }
  await openSheet()
  await pickAndConfirm()
  await screen.findByText(E('adminSwapErrOnDuty'))
  expect(mockInvoke).not.toHaveBeenCalled()
  expect(screen.getByText('Replace pharmacy')).toBeTruthy()
  await fireEvent.press(screen.getByText('Beta Pharmacy'))
  expect(screen.queryByText(E('adminSwapErrOnDuty'))).toBeNull()
})

test('RPC error 42501: not-admin message, no admin-push', async () => {
  mockRpc.admin_swap_duty = { data: null, error: { code: '42501', message: 'not_admin' } }
  await openSheet()
  await pickAndConfirm()
  await screen.findByText(E('adminSwapErrNotAdmin'))
  expect(mockInvoke).not.toHaveBeenCalled()
})

test('unknown refusal code falls back to the generic line with the code', async () => {
  mockRpc.admin_swap_duty = { data: { ok: false, error: 'weird' }, error: null }
  await openSheet()
  await pickAndConfirm()
  await screen.findByText(E('adminSwapErrGeneric').replace('{error}', 'weird'))
  expect(mockInvoke).not.toHaveBeenCalled()
})

test('a lost answer: error shown, no admin-push, and the list re-reads what the roster says now', async () => {
  mockRpc.admin_swap_duty = { data: null, error: { message: 'Network request failed' } }
  await openSheet()
  mockTables.duty_list = [{ ...mockTables.duty_list[0], name: 'Beta Pharmacy (saved)' }]
  await pickAndConfirm()
  await screen.findByText(E('adminSwapErrGeneric').replace('{error}', 'Network request failed'))
  expect(mockInvoke).not.toHaveBeenCalled()
  await screen.findByText('Beta Pharmacy (saved)')
})

test('coords_missing shows the no-pin warning', async () => {
  mockRpc.admin_swap_duty = OK(true)
  await openSheet()
  await pickAndConfirm()
  await screen.findByText(E('adminSwapCoordsMissing').replace('{name}', 'Beta Pharmacy'))
})

test('push failure shows the error and a retry that re-sends the SAME request id', async () => {
  mockRpc.admin_swap_duty = OK(false)
  mockInvoke.mockResolvedValueOnce({ data: null, error: { name: 'FunctionsFetchError' } })
  await openSheet()
  await pickAndConfirm()
  await screen.findByText(E('adminPushSwapError').replace('{error}', 'network'))
  await fireEvent.press(screen.getByText(E('adminSwapPushRetry')))
  await waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(2))
  expect(mockInvoke.mock.calls[1][1].body.request_id).toBe(mockInvoke.mock.calls[0][1].body.request_id)
  await waitFor(() => expect(screen.queryByText(E('adminSwapPushRetry'))).toBeNull())
})

test('candidate read error shows a retry; the phone input is gone', async () => {
  mockRpc.admin_duty_swap_candidates = { data: null, error: { code: 'x', message: 'boom' } }
  await openSheet()
  await screen.findByText(E('adminSwapLoadError'))
  mockRpc.admin_duty_swap_candidates = { data: [CAND], error: null }
  await fireEvent.press(screen.getByText(E('adminSwapRetry')))
  await screen.findByText('Beta Pharmacy')
  await fireEvent.press(screen.getByText('Beta Pharmacy'))
  expect(screen.queryByPlaceholderText('e.g. 0548 831 00 00')).toBeNull()
  expect(screen.queryByText('Phone number (optional)')).toBeNull()
})

test('famagustaDate: the calendar date in North Cyprus, not the device zone', () => {
  expect(famagustaDate(new Date('2026-12-14T22:30:00Z'))).toBe('2026-12-15')
  expect(famagustaDate(new Date('2026-12-14T21:30:00Z'))).toBe('2026-12-14')
  expect(famagustaDate(new Date('2026-07-14T21:30:00Z'))).toBe('2026-07-15')
})
