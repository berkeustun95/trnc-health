// Duty tab swap: the picker lists roster candidates, Confirm goes through the admin_swap_duty RPC, and admin-push is
// invoked only after the RPC says ok:true. Refusals keep the sheet open with a mapped message and never push.
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default)
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null, Feather: () => null }))
jest.mock('../utils/useKeyboardTop', () => ({ __esModule: true, default: () => null }))

const mockTables = {}
const mockTableError = {}
const mockRpc = {}
const mockInvoke = jest.fn()
const mockRpcCalls = []
const mockSignals = []
jest.mock('../lib/supabase', () => {
  const chain = table => {
    const c = new Proxy({}, { get: (_, k) => (k === 'then' ? res => res(mockTableError[table] ? { data: null, error: { message: 'read failed' } } : { data: mockTables[table] ?? [], error: null, count: 0 }) : () => c) })
    return c
  }
  return {
    supabase: {
      from: jest.fn(chain),
      rpc: jest.fn((name, args) => {
        mockRpcCalls.push([name, args])
        const p = Promise.resolve(name in mockRpc ? mockRpc[name] : { data: null, error: { code: 'PGRST202', message: 'missing' } })
        return Object.assign(p, { abortSignal: signal => { mockSignals.push(signal); return p } })
      }),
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
  for (const k of Object.keys(mockTableError)) delete mockTableError[k]
  mockRpcCalls.length = 0
  mockSignals.length = 0
  mockInvoke.mockReset()
  mockInvoke.mockResolvedValue({ data: { ok: true, outcome: 'sent', recipients: 3, pushed: 2, test: true }, error: null })
  mockTables.duty_list = [{ id: 'd1', duty_date: famagustaDate(), name: 'Alpha Pharmacy', address: 'Main St', phone: null, region: 'Famagusta', open_from: '09:00', open_until: '18:00' }]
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

const LOST = { data: null, error: { message: 'Network request failed', code: '' } }
const HTTP = (error) => ({ data: null, error: { name: 'FunctionsHttpError', context: { json: async () => ({ ok: false, error }) } } })
const DUP = previous => ({ data: { ok: true, outcome: 'duplicate', test: true, previous }, error: null })
const successText = E('adminSwapSuccess').replace('{old}', 'Alpha Pharmacy').replace('{new}', 'Beta Pharmacy')

test('a lost answer that DID save: success line and exactly one admin-push', async () => {
  mockRpc.admin_swap_duty = LOST
  await openSheet()
  mockTables.duty_list = [{ ...mockTables.duty_list[0], name: 'Beta Pharmacy' }]
  await pickAndConfirm()
  await screen.findByText(successText.replace('{date}', famagustaDate()))
  await waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(1))
  expect(mockInvoke.mock.calls[0][1].body).toMatchObject({ kind: 'duty_swap', duty_list_id: 'd1' })
})

test('a lost answer and a failed re-read: unconfirmed, no push; Confirm again answering same_pharmacy counts as saved', async () => {
  mockRpc.admin_swap_duty = LOST
  await openSheet()
  mockTableError.duty_list = true
  await pickAndConfirm()
  await screen.findByText(E('adminSwapUnconfirmed'))
  expect(mockInvoke).not.toHaveBeenCalled()
  mockRpc.admin_swap_duty = { data: { ok: false, error: 'same_pharmacy' }, error: null }
  await fireEvent.press(screen.getByText('Confirm'))
  await screen.findByText(successText.replace('{date}', famagustaDate()))
  await waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(1))
})

test('same_pharmacy with no lost answer before it is a refusal, no push', async () => {
  mockRpc.admin_swap_duty = { data: { ok: false, error: 'same_pharmacy' }, error: null }
  await openSheet()
  await pickAndConfirm()
  await screen.findByText(E('adminSwapErrSame'))
  expect(mockInvoke).not.toHaveBeenCalled()
})

test.each(['duty_read_failed', 'swap_read_failed', 'profiles_query_failed'])('spent id, nothing was sent (%s): the retry re-sends under a NEW id', async previous => {
  mockRpc.admin_swap_duty = OK(false)
  mockInvoke.mockResolvedValueOnce(HTTP('server_error')).mockResolvedValueOnce(DUP(previous))
  await openSheet()
  await pickAndConfirm()
  await fireEvent.press(await screen.findByText(E('adminSwapPushRetry')))
  await waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(3))
  const ids = mockInvoke.mock.calls.map(c => c[1].body.request_id)
  expect(ids[1]).toBe(ids[0])
  expect(ids[2]).not.toBe(ids[0])
  await waitFor(() => expect(screen.queryByText(E('adminSwapPushRetry'))).toBeNull())
  expect(screen.queryByText(E('adminPushDuplicate'))).toBeNull()
})

test.each([['push_failed', false], ['server_error', false], ['running', true]])('spent id, some may have been told (%s): says so, never a new id', async (previous, retry) => {
  mockRpc.admin_swap_duty = OK(false)
  mockInvoke.mockResolvedValueOnce(HTTP('server_error')).mockResolvedValueOnce(DUP(previous))
  await openSheet()
  await pickAndConfirm()
  await fireEvent.press(await screen.findByText(E('adminSwapPushRetry')))
  await waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(2))
  await screen.findByText(E('adminSwapPushUnsure').replace('{error}', previous))
  expect(screen.queryByText(E('adminPushDuplicate'))).toBeNull()
  expect(!!screen.queryByText(E('adminSwapPushRetry'))).toBe(retry)
})

test('refused push (409): not sent, no retry', async () => {
  mockRpc.admin_swap_duty = OK(false)
  mockInvoke.mockResolvedValueOnce(HTTP('duty_swap_not_verified'))
  await openSheet()
  await pickAndConfirm()
  await screen.findByText(E('adminPushSwapError').replace('{error}', 'duty_swap_not_verified'))
  expect(screen.queryByText(E('adminSwapPushRetry'))).toBeNull()
})

test('an unsent notification blocks the next swap until it is sent or skipped', async () => {
  mockRpc.admin_swap_duty = OK(false)
  mockInvoke.mockResolvedValueOnce({ data: null, error: { name: 'FunctionsFetchError' } })
  await openSheet()
  await pickAndConfirm()
  await screen.findByText(E('adminSwapPushRetry'))
  expect(screen.getByLabelText('Swap Alpha Pharmacy').props.accessibilityState.disabled).toBe(true)
  await fireEvent.press(screen.getByText(E('adminSwapPushSkip')))
  expect(screen.getByLabelText('Swap Alpha Pharmacy').props.accessibilityState.disabled).toBe(false)
  expect(mockInvoke).toHaveBeenCalledTimes(1)
})

test.each(['auth_unavailable', 'unauthorized'])('refused before the id was claimed (%s): retry re-sends the same id', async code => {
  mockRpc.admin_swap_duty = OK(false)
  mockInvoke.mockResolvedValueOnce(HTTP(code))
  await openSheet()
  await pickAndConfirm()
  await screen.findByText(E('adminPushSwapError').replace('{error}', code))
  await fireEvent.press(screen.getByText(E('adminSwapPushRetry')))
  await waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(2))
  expect(mockInvoke.mock.calls[1][1].body.request_id).toBe(mockInvoke.mock.calls[0][1].body.request_id)
})

const unchecked = E('adminSwapUnchecked').replace('{old}', 'Alpha Pharmacy').replace('{new}', 'Beta Pharmacy').replace('{date}', famagustaDate())
const notSaved = E('adminSwapNotSaved').replace('{name}', 'Alpha Pharmacy').replace('{date}', famagustaDate())

test('lost answer, unreadable roster, Cancel: says so outside the sheet; a later check that finds it saved announces it once', async () => {
  mockRpc.admin_swap_duty = LOST
  await openSheet()
  mockTableError.duty_list = true
  await pickAndConfirm()
  await screen.findByText(E('adminSwapUnconfirmed'))
  await fireEvent.press(screen.getByText('Cancel'))
  await screen.findByText(unchecked)
  expect(mockInvoke).not.toHaveBeenCalled()
  delete mockTableError.duty_list
  mockTables.duty_list = [{ ...mockTables.duty_list[0], name: 'Beta Pharmacy' }]
  await fireEvent.press(screen.getByText(E('adminSwapRetry')))
  await screen.findByText(successText.replace('{date}', famagustaDate()))
  await waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(1))
  expect(mockInvoke.mock.calls[0][1].body).toMatchObject({ kind: 'duty_swap', duty_list_id: 'd1' })
  expect(screen.queryByText(unchecked)).toBeNull()
})

test('a swap that commits after Cancel is announced the next time Swap is tapped', async () => {
  mockRpc.admin_swap_duty = LOST
  await openSheet()
  await pickAndConfirm()
  await screen.findByText(E('adminSwapUnconfirmed'))
  await fireEvent.press(screen.getByText('Cancel'))
  await screen.findByText(notSaved)
  await waitFor(() => expect(screen.getByLabelText('Swap Alpha Pharmacy').props.accessibilityState.disabled).toBe(false))
  expect(mockInvoke).not.toHaveBeenCalled()
  mockTables.duty_list = [{ ...mockTables.duty_list[0], name: 'Beta Pharmacy' }]
  await fireEvent.press(screen.getByText('Swap'))
  await screen.findByText(successText.replace('{date}', famagustaDate()))
  await waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(1))
})

test('after a lost answer only the same pharmacy can be confirmed again, until the app knows', async () => {
  mockRpc.admin_duty_swap_candidates = { data: [CAND, { ...CAND, name: 'Gamma Pharmacy' }], error: null }
  mockRpc.admin_swap_duty = LOST
  await openSheet()
  await pickAndConfirm()
  await screen.findByText(E('adminSwapUnconfirmed'))
  await fireEvent.press(screen.getByText('Gamma Pharmacy'))
  await fireEvent.press(screen.getByText('Confirm'))
  await waitFor(() => expect(mockRpcCalls.filter(c => c[0] === 'admin_swap_duty')).toHaveLength(2))
  expect(mockRpcCalls.filter(c => c[0] === 'admin_swap_duty').map(c => c[1].p_new_name)).toEqual(['Beta Pharmacy', 'Beta Pharmacy'])
  mockRpc.admin_swap_duty = { data: { ok: false, error: 'already_on_duty' }, error: null }
  await waitFor(() => expect(screen.getByText('Confirm')).toBeTruthy())
  await fireEvent.press(screen.getByText('Confirm'))
  await screen.findByText(E('adminSwapErrOnDuty'))
  await fireEvent.press(screen.getByText('Gamma Pharmacy'))
  await screen.findByText('→ Gamma Pharmacy')
})

test('a swap we could not check is still checked and announced after leaving the Duty tab and coming back', async () => {
  mockRpc.admin_swap_duty = LOST
  await openSheet()
  mockTableError.duty_list = true
  await pickAndConfirm()
  await screen.findByText(E('adminSwapUnconfirmed'))
  await fireEvent.press(screen.getByText('Cancel'))
  await screen.findByText(unchecked)
  await fireEvent.press(screen.getByText('Changes'))
  await waitFor(() => expect(screen.queryByText(unchecked)).toBeNull())
  delete mockTableError.duty_list
  mockTables.duty_list = [{ ...mockTables.duty_list[0], name: 'Beta Pharmacy' }]
  await fireEvent.press(screen.getByText('Duty'))
  await screen.findByText(successText.replace('{date}', famagustaDate()))
  await waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(1))
})

test('a first check that finds the swap not saved shows that before the sheet can open again', async () => {
  mockRpc.admin_swap_duty = LOST
  await openSheet()
  mockTableError.duty_list = true
  await pickAndConfirm()
  await screen.findByText(E('adminSwapUnconfirmed'))
  await fireEvent.press(screen.getByText('Cancel'))
  await screen.findByText(unchecked)
  delete mockTableError.duty_list
  await waitFor(() => expect(screen.getByLabelText('Swap Alpha Pharmacy').props.accessibilityState.disabled).toBe(false))
  await fireEvent.press(screen.getByText('Swap'))
  await screen.findByText(notSaved)
  await waitFor(() => expect(screen.getByLabelText('Swap Alpha Pharmacy').props.accessibilityState.disabled).toBe(false))
  expect(screen.queryByText('Replace pharmacy')).toBeNull()
  await fireEvent.press(screen.getByText('Swap'))
  await screen.findByText('Replace pharmacy')
})

test('an entry that left the duty list: says it could not check, and does not block the next swap', async () => {
  mockRpc.admin_swap_duty = LOST
  await openSheet()
  await pickAndConfirm()
  await screen.findByText(E('adminSwapUnconfirmed'))
  mockTables.duty_list = [{ ...mockTables.duty_list[0], id: 'other-row' }]
  await fireEvent.press(screen.getByText('Cancel'))
  await screen.findByText(unchecked)
  expect(screen.queryByText(E('adminSwapRetry'))).toBeNull()
  await waitFor(() => expect(screen.getByLabelText('Swap Alpha Pharmacy').props.accessibilityState.disabled).toBe(false))
  await fireEvent.press(screen.getByText('Swap'))
  await screen.findByText('Replace pharmacy')
})

test.each([true, false])('a swap found later is sent the way it was confirmed (test %s), not by the switch as it is now', async test => {
  mockRpc.admin_swap_duty = LOST
  await openSheet()
  const toggle = screen.getByRole('switch')
  if (toggle.props.value !== test) await fireEvent(toggle, 'valueChange', test)
  mockTableError.duty_list = true
  await pickAndConfirm()
  await screen.findByText(E('adminSwapUnconfirmed'))
  await fireEvent(screen.getByRole('switch'), 'valueChange', !test)
  delete mockTableError.duty_list
  mockTables.duty_list = [{ ...mockTables.duty_list[0], name: 'Beta Pharmacy' }]
  await fireEvent.press(screen.getByText('Cancel'))
  await waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(1))
  expect(mockInvoke.mock.calls[0][1].body.test).toBe(test)
})

test('a send that may have gone out, then a refused retry: still says it may have gone out', async () => {
  mockRpc.admin_swap_duty = OK(false)
  mockInvoke.mockResolvedValueOnce({ data: null, error: { name: 'FunctionsFetchError' } }).mockResolvedValueOnce(HTTP('unauthorized'))
  await openSheet()
  await pickAndConfirm()
  await fireEvent.press(await screen.findByText(E('adminSwapPushRetry')))
  await screen.findByText(E('adminSwapPushUnsure').replace('{error}', 'unauthorized'))
})

test('an unreadable duty list says so and can be reloaded', async () => {
  mockTableError.duty_list = true
  await render(<AdminScreen session={{ user: { id: 'admin-1' } }} lang="English" />)
  await fireEvent.press(await screen.findByLabelText('More'))
  await fireEvent.press(screen.getByText('Duty'))
  await screen.findByText(/Couldn't load the duty list/)
  expect(screen.queryByText('No duty entries for this date.')).toBeNull()
  delete mockTableError.duty_list
  await fireEvent.press(screen.getByText(E('adminSwapRetry')))
  await screen.findByText('Alpha Pharmacy')
})

test('a save that never answers: the sheet stops waiting and can be closed', async () => {
  const real = global.setTimeout
  const spy = jest.spyOn(global, 'setTimeout').mockImplementation((fn, ms, ...a) => real(fn, ms === 20000 ? 50 : ms, ...a))
  try {
    mockRpc.admin_swap_duty = new Promise(() => {})
    await openSheet()
    await pickAndConfirm()
    await screen.findByText(E('adminSwapUnconfirmed'))
    expect(mockSignals[0].aborted).toBe(true)
    await fireEvent.press(screen.getByText('Cancel'))
    await waitFor(() => expect(screen.queryByText('Replace pharmacy')).toBeNull())
    expect(mockInvoke).not.toHaveBeenCalled()
  } finally { spy.mockRestore() }
})

test('the sheet names the day of the row itself, not the typed date', async () => {
  mockTables.duty_list = [{ ...mockTables.duty_list[0], duty_date: '2026-12-02' }]
  await openSheet()
  await screen.findByText('Replacing · 2026-12-02')
})

test('a long server message is cut', async () => {
  mockRpc.admin_swap_duty = { data: null, error: { code: '500', message: 'x'.repeat(5000) } }
  await openSheet()
  await pickAndConfirm()
  await screen.findByText(E('adminSwapErrGeneric').replace('{error}', 'x'.repeat(120)))
})

test('a search with no match says so', async () => {
  await openSheet()
  await screen.findByText('Beta Pharmacy')
  await fireEvent.changeText(screen.getAllByPlaceholderText('Search pharmacies…').pop(), 'zzzz')
  await screen.findByText(E('adminSwapNoMatch'))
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
  await screen.findByText(E('adminSwapUnconfirmed'))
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
  await screen.findByText(E('adminSwapPushUnsure').replace('{error}', 'network'))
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
