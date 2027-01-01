// The "History questions" tool in AdminScreen: present with CHECKIN_QUESTIONS (true under jest), and nothing is read until it is opened.
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default)
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null, Feather: () => null }))
jest.mock('../lib/supabase', () => {
  const chain = () => { const c = new Proxy({}, { get: (_, k) => (k === 'then' ? res => res({ data: [], error: null, count: 0 }) : () => c) }); return c }
  return { supabase: {
    from: jest.fn(chain),
    rpc: jest.fn(async () => ({ data: null, error: { code: 'PGRST202', message: 'missing' }, status: 404 })),
    functions: { invoke: jest.fn(async () => ({ data: null, error: null })) },
    auth: { signOut: jest.fn() },
  } }
})
jest.mock('../screens/GaragesScreen', () => ({ __esModule: true, default: () => null }))
jest.mock('../utils/signOut', () => ({ signOutThisDevice: jest.fn() }))

import { render, screen, fireEvent } from '@testing-library/react-native'
import { supabase } from '../lib/supabase'
import AdminScreen from '../screens/AdminScreen'
jest.setTimeout(30000)

const reads = () => supabase.rpc.mock.calls.map(c => c[0]).filter(n => /checkin/.test(n)).sort()

test('History questions is listed under More and loads only when opened', async () => {
  await render(<AdminScreen session={{ user: { id: 'admin-1' } }} lang="Turkish" />)
  await fireEvent.press(await screen.findByLabelText('More'))
  expect(reads()).toEqual([])
  await fireEvent.press(screen.getByText('History questions'))
  await screen.findByText(/questions could not be read/)
  expect(reads()).toEqual(['admin_get_checkin_parts', 'admin_list_checkin_questions'])
})

const openImport = async typed => {
  await render(<AdminScreen session={{ user: { id: 'admin-1' } }} lang="Turkish" />)
  await fireEvent.press(await screen.findByLabelText('More'))
  await fireEvent.press(screen.getByText('History questions'))
  await fireEvent.press(await screen.findByLabelText('Import questions and stories'))
  if (typed) await fireEvent.changeText(screen.getByLabelText('Block to import'), typed)
}
const last = label => { const all = screen.getAllByText(label); return all[all.length - 1] }
const bars = [
  ['another tool', () => screen.getByText('Changes')],
  ['another bottom tab', () => screen.getByLabelText('Home')],
]

test.each(bars)('unsaved text is asked about before %s leaves the page', async (_, target) => {
  await openImport('invented unsaved text')
  await fireEvent.press(target())
  expect(screen.getByText('Discard your text?')).toBeTruthy()
  await fireEvent.press(last('Back'))
  expect(screen.queryByText('Discard your text?')).toBeNull()
  expect(screen.getByLabelText('Block to import')).toBeTruthy()

  await fireEvent.press(target())
  await fireEvent.press(last('Discard'))
  expect(screen.queryByLabelText('Block to import')).toBeNull()
  expect(screen.queryByLabelText('Import questions and stories')).toBeNull()
})

test.each(bars)('with nothing typed, %s is opened at once', async (_, target) => {
  await openImport()
  await fireEvent.press(target())
  expect(screen.queryByText('Discard your text?')).toBeNull()
  expect(screen.queryByLabelText('Block to import')).toBeNull()
})

test('tapping the tool or the tab already open asks nothing and keeps the text', async () => {
  await openImport('invented unsaved text')
  await fireEvent.press(screen.getByText('History questions'))
  await fireEvent.press(screen.getByLabelText('More'))
  expect(screen.queryByText('Discard your text?')).toBeNull()
  expect(screen.getByLabelText('Block to import')).toBeTruthy()
})
