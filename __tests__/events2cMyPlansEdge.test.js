// QA edge cases for Events 2C MyPlans with the server switch on: empty list, RPC error + retry, hidden+cancelled precedence, long text.
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null, Feather: () => null }))
const mockFlag = { on: true }
jest.mock('../constants/flags', () => {
  const m = { ...jest.requireActual('../constants/flags') }
  Object.defineProperty(m, 'EVENTS_GISE_HIDE_LIVE', { get: () => mockFlag.on, enumerable: true })
  return m
})
const mockRpc = jest.fn()
jest.mock('../lib/supabase', () => ({ isGuest: () => false, supabase: { rpc: (...a) => mockRpc(...a), from: jest.fn() } }))

import { render, screen, fireEvent, act } from '@testing-library/react-native'
const MyPlans = require('../components/MyPlans').default
const { t } = require('../constants/i18n')
const session = { user: { id: 'u1' } }
const row = (extra = {}) => ({ event_id: 'e1', title: 'T', start_date: new Date(Date.now() + 864e5).toISOString(), location: 'L', ended: false, off_sale: false, source: 'gisekibris', ticket_url: null, hidden: false, cancelled: false, ...extra })
beforeEach(() => { mockRpc.mockReset(); mockFlag.on = true })

test('empty list (v2 returns []): the empty text, no note, no crash; null data too', async () => {
  mockRpc.mockResolvedValue({ data: [], error: null })
  await render(<MyPlans session={session} lang="Turkish" />)
  await screen.findByText(t('myPlansEmpty', 'Turkish'))
  expect(mockRpc.mock.calls[0][0]).toBe('my_event_plans_v2')
  mockRpc.mockResolvedValue({ data: null, error: null })
  await render(<MyPlans session={session} lang="Turkish" />)
  expect((await screen.findAllByText(t('myPlansEmpty', 'Turkish'))).length).toBeGreaterThan(0)
})

test('RPC error: the retry state, and pressing it calls the RPC again and recovers', async () => {
  mockRpc.mockResolvedValueOnce({ data: null, error: { message: 'boom' } })
  await render(<MyPlans session={session} lang="Turkish" />)
  const retry = await screen.findByText(t('myPlansLoadFailed', 'Turkish'))
  mockRpc.mockResolvedValue({ data: [row({ title: 'Back again' })], error: null })
  await act(async () => { fireEvent.press(retry) })
  await screen.findByText('Back again')
  expect(mockRpc).toHaveBeenCalledTimes(2)
})

test('RPC throws: retry state too', async () => {
  mockRpc.mockRejectedValueOnce(new Error('offline'))
  await render(<MyPlans session={session} lang="Turkish" />)
  await screen.findByText(t('myPlansLoadFailed', 'Turkish'))
})

test('hidden AND cancelled: cancelled label only, never the hidden note, never opens; long title and German note render', async () => {
  const long = 'Çok uzun bir etkinlik başlığı '.repeat(8)
  mockRpc.mockResolvedValue({ data: [row({ title: long, hidden: true, cancelled: true, ended: true })], error: null })
  const opened = jest.fn()
  await render(<MyPlans session={session} lang="Turkish" onOpenEvent={opened} />)
  await screen.findByText('İptal edildi')
  expect(screen.queryByText(t('myPlansHidden', 'Turkish'))).toBeNull()
  await act(async () => { fireEvent.press(screen.getByLabelText(long.trim())) })
  expect(opened).not.toHaveBeenCalled()
  mockRpc.mockResolvedValue({ data: [row({ title: 'X', hidden: true })], error: null })
  await render(<MyPlans session={session} lang="German" />)
  await screen.findByText(t('myPlansHidden', 'German'))
  expect(t('myPlansHidden', 'German').length).toBeGreaterThan(30)
})
