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

import { render, screen, fireEvent, act } from '@testing-library/react-native'
import { supabase } from '../lib/supabase'
import { signOutThisDevice } from '../utils/signOut'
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
  await fireEvent.press(last('Keep editing'))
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

// The ways out that would unmount the page: [name, how to tap it, the function that must then run].
const previews = { onShowExplore: jest.fn(), onShowExploreReview: jest.fn(), onShowStudentHub: jest.fn(), onShowDovec: jest.fn() }
const preview = label => async () => {
  if (!screen.queryByText(label)) await fireEvent.press(screen.getByRole('button', { name: 'Previews & developer' }))
  await fireEvent.press(screen.getByText(label))
}
const exits = [
  ['Sign out', () => fireEvent.press(screen.getByText('Sign out')), signOutThisDevice],
  ['Explore', preview('Open Explore (preview)'), previews.onShowExplore],
  ['Explore review', preview('Keşfet map (review mode)'), previews.onShowExploreReview],
  ['Student Hub', preview('Open Student Hub (preview)'), previews.onShowStudentHub],
  ['Döveç', preview('Open Döveç projects (preview)'), previews.onShowDovec],
]
const admin = props => <AdminScreen session={{ user: { id: 'admin-1' } }} lang="Turkish" {...previews} {...props} />
const openTool = async () => {
  jest.clearAllMocks()
  const view = await render(admin())
  await fireEvent.press(await screen.findByLabelText('More'))
  await fireEvent.press(screen.getByText('History questions'))
  return view
}
const typeUnsaved = async () => {
  await fireEvent.press(await screen.findByLabelText('Import questions and stories'))
  await fireEvent.changeText(screen.getByLabelText('Block to import'), 'invented unsaved text')
}

test.each(exits)('unsaved text is asked about before %s', async (_, tap, go) => {
  await openTool()
  await typeUnsaved()
  await tap()
  expect(screen.getByText('Discard your text?')).toBeTruthy()
  expect(go).not.toHaveBeenCalled()
  await fireEvent.press(last('Keep editing'))
  expect(go).not.toHaveBeenCalled()
  await tap()
  await fireEvent.press(last('Discard'))
  expect(go).toHaveBeenCalledTimes(1)
})

test.each(exits)('with nothing typed, %s goes at once', async (_, tap, go) => {
  await openTool()
  await tap()
  expect(screen.queryByText('Discard your text?')).toBeNull()
  expect(go).toHaveBeenCalledTimes(1)
})

test('while something is being written, Sign out and the previews stay, and the page says why', async () => {
  const original = supabase.rpc.getMockImplementation()
  const stored = { id: 'q1', place_id: '11111111-1111-4111-8111-111111111111', place_name: 'Invented Tower', kind: 'look', source_note: '9.1 · invented', is_active: true }
  let land
  supabase.rpc.mockImplementation(async name => {
    if (name === 'admin_list_checkin_questions') return { data: { questions: [stored], stories: [] }, error: null, status: 200 }
    if (name === 'admin_set_question_active') return new Promise(resolve => { land = () => resolve({ data: null, error: null, status: 200 }) })
    return original(name)
  })
  try {
    await openTool()
    await fireEvent.press(await screen.findByLabelText(/^Invented Tower\./))
    await fireEvent.press(screen.getByLabelText('Switch off the question 9.1, Invented Tower'))
    for (const [, tap, go] of exits) {
      await tap()
      expect(go).not.toHaveBeenCalled()
    }
    expect(screen.getByText('Still saving. Wait for it to finish, then tap again.')).toBeTruthy()
    await act(async () => { land() })
    expect(screen.queryByText('Still saving. Wait for it to finish, then tap again.')).toBeNull()
  } finally {
    supabase.rpc.mockImplementation(original)
  }
})

test('an open request from a notification asks about unsaved text first', async () => {
  const handled = jest.fn()
  const view = await openTool()
  await typeUnsaved()
  await view.rerender(admin({ openRequest: { tab: 'Changes', at: 1 }, onOpenRequestHandled: handled }))
  expect(screen.getByText('Discard your text?')).toBeTruthy()
  expect(screen.getByLabelText('Block to import')).toBeTruthy()
  expect(handled).toHaveBeenCalledTimes(1)
  await fireEvent.press(last('Discard'))
  expect(screen.queryByLabelText('Block to import')).toBeNull()
  expect(screen.queryByLabelText('Import questions and stories')).toBeNull()
})
