// With CHECKIN_QUESTIONS false the "History questions" tool is not listed at all.
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default)
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null, Feather: () => null }))
jest.mock('../constants/redesign', () => ({ ...jest.requireActual('../constants/redesign'), CHECKIN_QUESTIONS: false }))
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

test('no History questions tool and no question reads', async () => {
  await render(<AdminScreen session={{ user: { id: 'admin-1' } }} lang="English" />)
  await fireEvent.press(await screen.findByLabelText('More'))
  expect(screen.getByText('Broadcast')).toBeTruthy()
  expect(screen.queryByText('History questions')).toBeNull()
  expect(supabase.rpc.mock.calls.filter(c => /checkin_questions/.test(c[0]))).toEqual([])
})
