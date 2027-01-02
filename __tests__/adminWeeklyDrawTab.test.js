// The "Weekly draw" tool in AdminScreen: present with CHECKIN_DRAW (true under jest), and nothing is read until it is opened.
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

const reads = () => supabase.rpc.mock.calls.filter(c => /checkin|prize|draw/.test(c[0]))

test('Weekly draw is listed under More and loads only when opened', async () => {
  await render(<AdminScreen session={{ user: { id: 'admin-1' } }} lang="Turkish" />)
  await fireEvent.press(await screen.findByLabelText('More'))
  expect(reads()).toEqual([])
  await fireEvent.press(screen.getByText('Weekly draw'))
  await screen.findByText(/database part of the weekly draw is not installed yet/)
  expect(reads().map(c => c[0]).sort()).toEqual(['admin_get_checkin_parts', 'admin_list_draw_flags', 'admin_list_draw_misses', 'admin_list_prize_weeks'])
})
