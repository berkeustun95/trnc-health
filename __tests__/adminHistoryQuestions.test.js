// Admin → More → "History questions" (components/admin/HistoryQuestions.js). The server is mocked at supabase; everything is invented.
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null, Feather: () => null }))

const mockRpc = {}
const mockDialog = {}
// The real dialog; only its latest onConfirm is kept, to replay a second tap that lands after the first.
jest.mock('../components/ui/ConfirmDialog', () => {
  const Real = jest.requireActual('../components/ui/ConfirmDialog').default
  const { createElement } = require('react')
  return { __esModule: true, default: props => { mockDialog.onConfirm = props.onConfirm; return createElement(Real, props) } }
})
jest.mock('../lib/supabase', () => ({
  supabase: {
    rpc: jest.fn(async (name, args) => {
      const a = mockRpc[name]
      if (a === undefined) return { data: null, error: { code: 'PGRST202', message: 'missing' }, status: 404 }
      return typeof a === 'function' ? a(args) : a
    }),
    from: () => ({ select: () => ({ in: async () => ({ data: [{ id: '11111111-1111-4111-8111-111111111111', name: 'Invented Tower' }], error: null, status: 200 }) }) }),
  },
}))

import { StyleSheet } from 'react-native'
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react-native'
import { supabase } from '../lib/supabase'
import HistoryQuestions from '../components/admin/HistoryQuestions'
import { LANGS, CALL_TIMEOUT_MS, IMPORT_BUSY } from '../utils/adminQuestions'
jest.setTimeout(30000)

const PLACE = '11111111-1111-4111-8111-111111111111'
const data = d => ({ data: d, error: null, status: 200 })
const refusal = message => ({ data: null, error: { code: 'P0001', message }, status: 400 })
const offline = { data: null, error: { message: 'Network request failed' }, status: 0 }
const langs = t => Object.fromEntries(LANGS.map(l => [l, `${t} ${l}`]))
const base = { place_id: PLACE, place_name: 'Invented Tower', verified_at: '2026-06-01T09:15:00+00:00' }
const question = (ref, is_active) => ({
  ...base, id: `id-${ref}`, kind: 'look', question_i18n: langs(`invented question ${ref}`),
  options_i18n: [langs('red'), langs('green'), langs('blue')], correct_index: 1, source_note: `${ref} · invented source`, is_active,
})
const story = is_active => ({ ...base, story_i18n: langs('invented story'), source_note: '9.S · invented source', is_active })

let questions, stories, mode, consoleSpies, onBusyChange, backRef
const calls = name => supabase.rpc.mock.calls.filter(c => c[0] === name)
const writes = () => supabase.rpc.mock.calls.filter(c => /save|active|delete/.test(c[0]))

beforeEach(() => {
  supabase.rpc.mockClear()
  for (const k of Object.keys(mockRpc)) delete mockRpc[k]
  questions = [question('9.10', false), question('9.2', true), question('9.1', true)]
  stories = [story(true)]
  mode = 'off'
  mockRpc.admin_get_checkin_parts = () => data({ parts: [{ part: 'questions', mode }], testers: [] })
  mockRpc.admin_list_checkin_questions = () => data({ questions, stories })
  onBusyChange = jest.fn()
  backRef = { current: null }
  consoleSpies = ['log', 'info', 'warn', 'error', 'debug'].map(k => jest.spyOn(console, k))
})
afterEach(() => {
  const printed = JSON.stringify(consoleSpies.flatMap(s => s.mock.calls))
  consoleSpies.forEach(s => s.mockRestore())
  expect(printed).not.toMatch(/invented/i)
})

const mount = async () => {
  await render(<HistoryQuestions backRef={backRef} onBusyChange={onBusyChange} />)
  await screen.findByText('Invented Tower')
}
const openPlace = () => fireEvent.press(screen.getByLabelText(/^Invented Tower\./))
const pressLabel = label => fireEvent.press(screen.getByLabelText(label))
const confirm = async label => { const all = screen.getAllByText(label); await fireEvent.press(all[all.length - 1]) }
const type = (label, value) => fireEvent.changeText(screen.getByLabelText(label), value)
const back = () => act(async () => { backRef.current() })

test.each([
  [1, 'Would not open', /Still to switch on: 1 question\./],
  [2, 'Ready, but the questions switch is off', /switch is off, so nobody sees it/],
  [3, 'Ready, but the questions switch is off', /switch is off, so nobody sees it/],
])('%i switched-on questions', async (n, title, detail) => {
  questions = questions.map((q, i) => ({ ...q, is_active: i < n }))
  await mount()
  expect(screen.getByText(title)).toBeTruthy()
  expect(screen.getByText(detail)).toBeTruthy()
})

test.each([['off', 'Off'], ['testers', 'Testers only'], ['on', 'On for everyone']])('the switch is shown as %s, with no control', async (value, label) => {
  mode = value
  await mount()
  expect(screen.getByText(label)).toBeTruthy()
  expect(screen.getByText('It cannot be changed from this page.')).toBeTruthy()
  expect(supabase.rpc.mock.calls.some(c => /set_checkin/.test(c[0]))).toBe(false)
})

test('questions sort by ref, the right answer is named, other languages come on demand right to left', async () => {
  await mount()
  await openPlace()
  expect(screen.getAllByText(/^Question 9\./).map(n => n.props.children)).toEqual(['Question 9.1', 'Question 9.2', 'Question 9.10'])
  expect(screen.getAllByText('Right answer')).toHaveLength(3)
  expect(screen.queryByText('invented question 9.1 Arabic')).toBeNull()
  await pressLabel('Show the other languages of the question 9.1, Invented Tower')
  const arabic = StyleSheet.flatten(screen.getByText('invented question 9.1 Arabic').props.style)
  expect(arabic).toMatchObject({ textAlign: 'right', writingDirection: 'rtl' })
})

test('loading failures: offline with retry, and a failed reload keeps the list', async () => {
  mockRpc.admin_list_checkin_questions = offline
  await render(<HistoryQuestions backRef={backRef} />)
  await screen.findByText(/The questions could not be read\. No connection\./)
  mockRpc.admin_list_checkin_questions = () => data({ questions, stories })
  await pressLabel('Try reading the questions again')
  await screen.findByText('Invented Tower')
  mockRpc.admin_list_checkin_questions = offline
  await pressLabel('Read the questions again')
  await screen.findByText(/showing the last list/)
  expect(screen.getByText('Invented Tower')).toBeTruthy()
})

test('nothing stored, and a missing function', async () => {
  questions = []
  stories = []
  await render(<HistoryQuestions backRef={backRef} />)
  await screen.findByText(/No questions or stories are stored yet/)
  delete mockRpc.admin_list_checkin_questions
  await pressLabel('Read the questions again')
  await screen.findByText(/not installed/)
})

test('switching on asks first; switching off asks only when the place would close', async () => {
  mockRpc.admin_set_question_active = data(null)
  await mount()
  await openPlace()
  await pressLabel('Switch on the question 9.10, Invented Tower')
  expect(writes()).toEqual([])
  await confirm('Switch on')
  await waitFor(() => expect(writes()).toEqual([['admin_set_question_active', { p_id: 'id-9.10', p_active: true }]]))
  await screen.findByText(/^Switched on the question 9\.10/)

  supabase.rpc.mockClear()
  await pressLabel('Switch off the question 9.1, Invented Tower')
  expect(screen.getByText(/closes Invented Tower/)).toBeTruthy()
  expect(writes()).toEqual([])
  await confirm('Back')

  questions = [question('9.10', true), question('9.2', true), question('9.1', true)]
  await pressLabel('Read the questions again')
  await screen.findByText(/3 questions switched on/)
  await pressLabel('Switch off the question 9.1, Invented Tower')
  await waitFor(() => expect(writes()).toEqual([['admin_set_question_active', { p_id: 'id-9.1', p_active: false }]]))
})

test('delete is offered only when off, asks, and explains each refusal', async () => {
  await mount()
  await openPlace()
  expect(screen.queryByLabelText('Delete the question 9.1, Invented Tower')).toBeNull()
  expect(screen.queryByLabelText('Delete the story of Invented Tower')).toBeNull()
  for (const [code, words] of [['HAS_ATTEMPTS', /can only stay off/], ['STILL_ACTIVE', /Switch it off before deleting/], ['NOT_FOUND', /no longer there/], ['ADMIN_ONLY', /Admin access is required/]]) {
    mockRpc.admin_delete_question = refusal(code)
    await pressLabel('Delete the question 9.10, Invented Tower')
    await confirm('Delete')
    await screen.findByText(words)
  }
})

test('editing a switched-on question warns, sends the stored checked date, and keeps the text when it fails', async () => {
  mockRpc.admin_save_question = offline
  await mount()
  await openPlace()
  await pressLabel('Edit the question 9.1, Invented Tower')
  await type('Question (Turkish)', 'changed invented text')
  await pressLabel('Save question 9.1 of Invented Tower')
  expect(screen.getByText(/Saving switches it off[\s\S]*closes Invented Tower/)).toBeTruthy()
  expect(writes()).toEqual([])
  await confirm('Save')
  await screen.findByText(/Your text is still here/)
  expect(screen.getByLabelText('Question (Turkish)').props.value).toBe('changed invented text')
  expect(calls('admin_save_question')[0][1].p_question).toMatchObject({ id: 'id-9.1', verified_at: base.verified_at, correct_index: 1 })
})

test('a changed ref is warned about, and an unusable text cannot be saved', async () => {
  mockRpc.admin_save_question = data('id-9.10')
  await mount()
  await openPlace()
  await pressLabel('Edit the question 9.10, Invented Tower')
  await type('Question (English)', '   ')
  expect(screen.getByText(/Fix: question in English is blank/)).toBeTruthy()
  await pressLabel('Save question 9.10 of Invented Tower')
  expect(writes()).toEqual([])
  await type('Question (English)', 'fine')
  await type('Source note', 'no ref any more')
  await type('Checked date (YYYY-MM-DD)', '2026-07-02')
  await pressLabel('Save question 9.10 of Invented Tower')
  expect(screen.getAllByText(/add a second copy/).length).toBeGreaterThan(0)
  await confirm('Save')
  await screen.findByText(/Saved question 9\.10 of Invented Tower\. It is switched off\./)
  expect(calls('admin_save_question')[0][1].p_question.verified_at).toBe('2026-07-02T00:00:00Z')
})

test('a story is edited in all nine languages and saved without an id', async () => {
  mockRpc.admin_save_place_story = data(null)
  stories = [story(false)]
  await mount()
  await openPlace()
  await pressLabel('Edit the story of Invented Tower')
  await pressLabel('Show the other languages in the editor')
  for (const lang of LANGS) expect(screen.getByLabelText(`Story (${lang})`)).toBeTruthy()
  await type('Story (German)', 'changed invented story')
  await pressLabel('Save the story of Invented Tower')
  await waitFor(() => expect(calls('admin_save_place_story')).toHaveLength(1))
  expect(calls('admin_save_place_story')[0][1].p_story).toMatchObject({ place_id: PLACE, verified_at: base.verified_at })
})

test('Android back asks before unsaved text is dropped, then returns to the list', async () => {
  await mount()
  await openPlace()
  await pressLabel('Edit the question 9.1, Invented Tower')
  await type('Question (Turkish)', 'unsaved invented text')
  await back()
  expect(screen.getByText('Discard your text?')).toBeTruthy()
  expect(screen.getByText('Keep editing')).toBeTruthy()
  await back()
  expect(screen.getByLabelText('Question (Turkish)').props.value).toBe('unsaved invented text')
  await back()
  await confirm('Discard')
  expect(screen.queryByLabelText('Question (Turkish)')).toBeNull()
  expect(backRef.current()).toBe(false)
})

const pasted = JSON.stringify({
  version: 1,
  places: [{
    place_id: PLACE, place_name: 'Invented Tower',
    story: { ref: '9.S', story_i18n: langs('invented story'), source_note: '9.S · invented source', verified_at: '2026-06-01T09:15:00+00:00' },
    questions: [{ ref: '9.3', kind: 'history', question_i18n: langs('invented new'), options_i18n: [langs('a'), langs('b'), langs('c')], correct_index: 2, source_note: '9.3 · invented source', verified_at: '2026-06-01' }],
  }],
})

test('import: check, preview, save once on a double tap, never switch on; a changed text drops the preview', async () => {
  let release
  mockRpc.admin_save_question = args => new Promise(resolve => {
    release = () => { questions = [...questions, { ...base, ...args.p_question, id: 'id-9.3', is_active: false }]; resolve(data('id-9.3')) }
  })
  await mount()
  await pressLabel('Import questions and stories')
  await type('Block to import', pasted)
  await pressLabel('Check the block')
  await screen.findByText('Preview. Nothing is saved yet')
  expect(screen.getByText('1 new · 0 will change · 1 identical · 0 switched on, left alone · 0 refused')).toBeTruthy()
  expect(screen.getByText('Places (1)')).toBeTruthy()
  expect(screen.getByText('Items (2)')).toBeTruthy()
  expect(screen.getByText('Save 1')).toBeTruthy()

  await type('Block to import', `${pasted} `)
  expect(screen.queryByText('Preview. Nothing is saved yet')).toBeNull()
  expect(screen.queryByLabelText('Save 1 imported item')).toBeNull()
  await pressLabel('Check the block')
  await screen.findByText('Preview. Nothing is saved yet')

  await pressLabel('Save 1 imported item')
  await pressLabel('Save 1 imported item')
  expect(onBusyChange).toHaveBeenLastCalledWith(true)
  expect(backRef.current()).toBe(true)
  await waitFor(() => expect(calls('admin_save_question')).toHaveLength(1))
  await act(async () => { release() })
  await screen.findByText('Questions found on the server: 1 of 1 expected')
  expect(calls('admin_save_question')).toHaveLength(1)
  expect(supabase.rpc.mock.calls.some(c => /active/.test(c[0]))).toBe(false)
  expect(onBusyChange).toHaveBeenLastCalledWith(false)
  await back()
  expect(screen.queryByLabelText('Block to import')).toBeNull()
})

test('import: a bad block lists its problems and offers no save', async () => {
  await mount()
  await pressLabel('Import questions and stories')
  await type('Block to import', '{"version":1')
  await pressLabel('Check the block')
  await screen.findByText(/Nothing can be saved: 1 problem/)
  expect(screen.queryByLabelText(/^Save \d+ imported/)).toBeNull()
})

const emptyPlaceBlock = questions => JSON.stringify({
  version: 1,
  places: [{ ...JSON.parse(pasted).places[0], questions }],
})

test.each([
  ['a story and no question', [], 1,
    '0 questions stored after this import. Will not open yet. Missing: 2 questions.',
    '0 questions stored. Will not open yet. Missing: 2 questions.',
    'Still to add: 2 questions. Still to switch on: the story.'],
  ['a single question', JSON.parse(pasted).places[0].questions, 2,
    '1 question stored after this import. Will not open yet. Missing: 1 more question.',
    '1 question stored. Will not open yet. Missing: 1 more question.',
    'Still to add: 1 more question. Still to switch on: the story and 1 question.'],
])('import of %s: preview, save and the list say what is missing', async (_, list, count, before, after, detail) => {
  questions = []
  stories = []
  mockRpc.admin_save_place_story = args => { stories = [{ ...base, ...args.p_story, is_active: false }]; return data(null) }
  mockRpc.admin_save_question = args => { questions = [{ ...base, ...args.p_question, id: 'id-9.3', is_active: false }]; return data('id-9.3') }
  await render(<HistoryQuestions backRef={backRef} />)
  await screen.findByText(/No questions or stories are stored yet/)
  await pressLabel('Import questions and stories')
  await type('Block to import', emptyPlaceBlock(list))
  await pressLabel('Check the block')
  await screen.findByText(before)
  await pressLabel(`Save ${count} imported ${count === 1 ? 'item' : 'items'}`)
  await screen.findByText(after)
  await pressLabel('Back to the list')
  expect(screen.queryByText('Discard your text?')).toBeNull()
  expect(screen.getByText(detail)).toBeTruthy()
})

test('import: a switched-on row left alone does not count as unsaved text', async () => {
  mockRpc.admin_save_question = args => { questions = [...questions, { ...base, ...args.p_question, id: 'id-9.3', is_active: false }]; return data('id-9.3') }
  const place = JSON.parse(pasted).places[0]
  const live = { ...place.questions[0], ref: '9.1', source_note: '9.1 · invented source' }
  await mount()
  await pressLabel('Import questions and stories')
  await type('Block to import', emptyPlaceBlock([...place.questions, live]))
  await pressLabel('Check the block')
  await screen.findByText(/1 switched on, left alone/)
  await pressLabel('Save 1 imported item')
  await screen.findByText('Questions found on the server: 1 of 1 expected')
  await back()
  expect(screen.queryByText('Discard your text?')).toBeNull()
  expect(screen.queryByLabelText('Block to import')).toBeNull()
})

test.each([['testers', 'Open to testers'], ['on', 'Open to everyone']])('with the switch %s an open place says "%s"', async (value, title) => {
  mode = value
  await mount()
  expect(screen.getByText(title)).toBeTruthy()
})

test('the switch-on dialog says when this opens the place', async () => {
  mode = 'on'
  questions = [question('9.10', false), question('9.1', true)]
  await mount()
  await openPlace()
  await pressLabel('Switch on the question 9.10, Invented Tower')
  const message = screen.getByTestId('confirm-message').props.children
  expect(message).toMatch(/This opens Invented Tower: its story and at least 2 questions will be switched on\./)
  expect(message).toMatch(/The questions switch is on for everyone\./)
  expect(message).not.toMatch(/Questions switch:/)
})

test('a second confirm tap that lands after the dialog closed does nothing', async () => {
  mockRpc.admin_set_question_active = data(null)
  await mount()
  await openPlace()
  await pressLabel('Switch on the question 9.10, Invented Tower')
  await confirm('Switch on')
  await act(async () => { mockDialog.onConfirm() })
  await screen.findByText(/^Switched on the question 9\.10/)
  expect(writes()).toHaveLength(1)
})

test('a write whose list cannot be read again says the screen still shows the old state', async () => {
  mockRpc.admin_set_question_active = () => { mockRpc.admin_list_checkin_questions = offline; return data(null) }
  await mount()
  await openPlace()
  await pressLabel('Switch on the question 9.10, Invented Tower')
  await confirm('Switch on')
  await screen.findByText('Switched on the question 9.10, Invented Tower. The list could not be read again, so it still shows the old state.')
})

test('a switch that never answers unlocks the page as "not known"', async () => {
  mockRpc.admin_set_question_active = () => new Promise(() => {})
  await mount()
  await openPlace()
  jest.useFakeTimers()
  try {
    await pressLabel('Switch on the question 9.10, Invented Tower')
    await confirm('Switch on')
    expect(onBusyChange).toHaveBeenLastCalledWith(true)
    await act(() => jest.advanceTimersByTimeAsync(CALL_TIMEOUT_MS))
    expect(screen.getByText('No connection. It is not known whether the change was saved.')).toBeTruthy()
    expect(onBusyChange).toHaveBeenLastCalledWith(false)
  } finally {
    jest.useRealTimers()
  }
})

test('with all languages shown, each option line is named', async () => {
  await mount()
  await openPlace()
  expect(screen.queryByText('Arabic')).toBeNull()
  await pressLabel('Show the other languages of the question 9.1, Invented Tower')
  expect(screen.getAllByText('Arabic')).toHaveLength(4)
})

test('a problem in a folded language opens it, and says where it is once folded again', async () => {
  questions = [{ ...question('9.1', false), question_i18n: { ...langs('q'), German: '' } }]
  await mount()
  await openPlace()
  await pressLabel('Edit the question 9.1, Invented Tower')
  expect(await screen.findByLabelText('Question (German)')).toBeTruthy()
  await pressLabel('Hide the other languages in the editor')
  expect(screen.getByText('Fix: question in German is blank (under the other seven languages)')).toBeTruthy()
})

test('import: a ref stored under another place is pointed out on the item', async () => {
  questions = [...questions, { ...question('9.3', false), id: 'other', place_id: '22222222-2222-4222-8222-222222222222', place_name: 'Invented Gate' }]
  await mount()
  await pressLabel('Import questions and stories')
  await type('Block to import', pasted)
  await pressLabel('Check the block')
  await screen.findByText('This ref is already stored under Invented Gate')
  expect(screen.getByLabelText('Save 1 imported item')).toBeTruthy()
})

test('import: a check that could not read says so, not "1 problem"', async () => {
  await mount()
  await pressLabel('Import questions and stories')
  mockRpc.admin_list_checkin_questions = offline
  await type('Block to import', pasted)
  await pressLabel('Check the block')
  await screen.findByText('Could not check the block')
  expect(screen.queryByText(/1 problem/)).toBeNull()
})

const twoNew = () => {
  const one = JSON.parse(pasted).places[0].questions[0]
  return emptyPlaceBlock([one, { ...one, ref: '9.4', source_note: '9.4 · invented source', question_i18n: langs('invented second') }])
}
const landQuestion = args => {
  const id = `id-${args.p_question.source_note.split(' ')[0]}`
  questions = [...questions, { ...base, ...args.p_question, id, is_active: false }]
  return data(id)
}

test('import: in the result, what was not stored comes first', async () => {
  mockRpc.admin_save_question = args => (args.p_question.source_note.startsWith('9.4') ? refusal('BAD_SHAPE') : landQuestion(args))
  await mount()
  await pressLabel('Import questions and stories')
  await type('Block to import', twoNew())
  await pressLabel('Check the block')
  await screen.findByText('Save 2')
  await pressLabel('Save 2 imported items')
  await screen.findByText('Result')
  expect(screen.getAllByText(/^Invented Tower, /)[0].props.children).toBe('Invented Tower, question 9.4')
})

test('import: a run left behind writes no more, and a second one is refused until it is over', async () => {
  let land
  mockRpc.admin_save_question = args => (land ? landQuestion(args) : new Promise(resolve => { land = () => resolve(landQuestion(args)) }))
  const checkAndSave = async () => {
    await pressLabel('Import questions and stories')
    await type('Block to import', twoNew())
    await pressLabel('Check the block')
    await screen.findByText('Preview. Nothing is saved yet')
    await pressLabel('Save 2 imported items')
  }
  const first = await render(<HistoryQuestions backRef={backRef} />)
  await screen.findByText('Invented Tower')
  await checkAndSave()
  await waitFor(() => expect(calls('admin_save_question')).toHaveLength(1))
  await first.unmount()

  await mount()
  await checkAndSave()
  await screen.findByText(IMPORT_BUSY)
  expect(calls('admin_save_question')).toHaveLength(1)
  await act(async () => { land() })
  expect(calls('admin_save_question')).toHaveLength(1)

  await pressLabel('Check the block')
  await screen.findByText('Save 1')
  await pressLabel('Save 1 imported item')
  await screen.findByText('Questions found on the server: 2 of 2 expected')
  expect(calls('admin_save_question')).toHaveLength(2)
  expect(questions.filter(q => /^9\.3|^9\.4/.test(q.source_note))).toHaveLength(2)
})

test('import: while a save is still running, the save button never offers to save nothing', async () => {
  let release
  let reads = 0
  mockRpc.admin_save_question = args => {
    const res = landQuestion(args)
    // After the write: the run's own read-back answers, the page's reload is held.
    mockRpc.admin_list_checkin_questions = () => (++reads === 1 ? data({ questions, stories }) : new Promise(resolve => { release = () => resolve(data({ questions, stories })) }))
    return res
  }
  await mount()
  await pressLabel('Import questions and stories')
  await type('Block to import', pasted)
  await pressLabel('Check the block')
  await screen.findByText('Save 1')
  await pressLabel('Save 1 imported item')
  await screen.findByText('Result')
  await waitFor(() => expect(release).toBeDefined())
  expect(onBusyChange).toHaveBeenLastCalledWith(true)
  expect(screen.queryByLabelText(/^Save 0\b/)).toBeNull()
  expect(screen.getByLabelText('Saving')).toBeTruthy()
  await act(async () => { release() })
  expect(onBusyChange).toHaveBeenLastCalledWith(false)
  expect(screen.queryByLabelText('Saving')).toBeNull()
})
