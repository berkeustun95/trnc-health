// Admin → More → "Weekly draw" (components/admin/WeeklyDraw.js). The server is mocked at supabase.rpc; every name is invented.
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default)
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null, Feather: () => null }))

const mockRpc = {}
jest.mock('../lib/supabase', () => ({
  supabase: { rpc: jest.fn(async (name, args) => {
    const a = mockRpc[name]
    if (a === undefined) return { data: null, error: { code: 'PGRST202', message: 'missing' }, status: 404 }
    return typeof a === 'function' ? a(args) : a
  }) },
}))

import { render, screen, fireEvent, act, waitFor } from '@testing-library/react-native'
import { supabase } from '../lib/supabase'
import { weekChoices, weekLabel, addDays } from '../utils/adminDraw'
import { StyleSheet } from 'react-native'
import { Segmented } from '../components/admin/EventsOrganiserSettings'
import WeeklyDraw from '../components/admin/WeeklyDraw'
jest.setTimeout(30000)

const data = d => ({ data: d, error: null, status: 200 })
const refusal = message => ({ data: null, error: { code: 'P0001', message }, status: 400 })
const offline = { data: null, error: { message: 'Network request failed' }, status: 0 }

const TEST_WEEK = weekChoices(true)[0]
const REAL_WEEK = weekChoices(false)[0]
const EMAIL = 'invented.person@example.test'
const row = (extra = {}) => ({ week_start: TEST_WEEK, is_test: true, prize: { Turkish: 'Ornek odul', English: 'Example prize' }, partner_name: null,
  award_on: addDays(TEST_WEEK, 7), published_at: null, outcome: null, cancel_reason: null, fault_code: null, waiting: false, tickets: 2, tickets_in_draw: null, winner_left: false, winner: null, ...extra })
const published = extra => row({ published_at: '2030-01-01T08:00:00Z', ...extra })
const winner = extra => ({ name: 'Invented Winner', needs_guardian: false, has_guardian: false, banned: false, family_warning: false, code_state: 'active', expires_at: '2031-01-20T08:00:00Z', used_at: null, ...extra })

let weeks, mode, testers, flags, misses, consoleSpies
const calls = name => supabase.rpc.mock.calls.filter(c => c[0] === name)
beforeEach(() => {
  supabase.rpc.mockClear()
  for (const k of Object.keys(mockRpc)) delete mockRpc[k]
  weeks = []; mode = 'testers'; testers = []; flags = []; misses = []
  mockRpc.admin_get_checkin_parts = () => data({ parts: [{ part: 'draw', mode, live_from: null }], testers })
  mockRpc.admin_list_prize_weeks = () => data(weeks)
  mockRpc.admin_list_draw_flags = () => data(flags)
  mockRpc.admin_list_draw_misses = () => data(misses)
  consoleSpies = ['log', 'info', 'warn', 'error', 'debug'].map(k => jest.spyOn(console, k))
})
afterEach(() => {
  const printed = JSON.stringify(consoleSpies.flatMap(s => s.mock.calls))
  consoleSpies.forEach(s => s.mockRestore())
  expect(printed).not.toMatch(/ABCD|invented\.person/i)
})

const mount = async () => {
  await render(<WeeklyDraw />)
  await screen.findByText('Next prize')
}
const press = text => fireEvent.press(screen.getByText(text))
const pressLabel = label => fireEvent.press(screen.getByLabelText(label))
const confirm = async label => { const all = screen.getAllByText(label); await fireEvent.press(all[all.length - 1]) }
const type = (label, value) => fireEvent.changeText(screen.getByLabelText(label), value)
const shows = text => screen.findByText(text)

test('functions missing: says the database part is not installed, and retry reads again', async () => {
  for (const k of Object.keys(mockRpc)) delete mockRpc[k]
  await render(<WeeklyDraw />)
  await shows(/database part of the weekly draw is not installed yet/)
  expect(screen.queryByText('Next prize')).toBeNull()
  mockRpc.admin_get_checkin_parts = data({ parts: [{ part: 'draw', mode: 'off' }], testers: [] })
  mockRpc.admin_list_prize_weeks = data([])
  await press('Try again')
  await shows('Next prize')
})

test('offline: the error is shown with retry, never an empty page', async () => {
  for (const k of Object.keys(mockRpc)) mockRpc[k] = offline
  await render(<WeeklyDraw />)
  await shows(/No connection/)
  expect(screen.getByText('Try again')).toBeTruthy()
})

test('its own switches are 44 pt and the shared organiser one is left as it was', async () => {
  await mount()
  const height = node => StyleSheet.flatten(node.props.style).minHeight
  for (const label of ['Week type: Test week', 'Draw switch: Off']) expect(height(screen.getByLabelText(label))).toBeGreaterThanOrEqual(44)
  await render(<Segmented options={[{ value: 'a', label: 'A' }]} value="a" onChange={() => {}} label="Shared" />)
  expect(height(screen.getByLabelText('Shared: A'))).toBe(40)
})

test('empty lists', async () => {
  await mount()
  expect(screen.getByText('No prize saved = no draw, and ticket counts stay hidden.')).toBeTruthy()
  for (const t of ['No prize has been saved yet.', 'No testers.', 'No open age flags.', 'No missed tickets.']) expect(screen.getByText(t)).toBeTruthy()
  expect(screen.getByText(/On for everyone: not available here/)).toBeTruthy()
})

test('Save needs Turkish and English, sends the week shown, and is a separate step from Publish', async () => {
  mockRpc.admin_save_prize_week = () => { weeks = [row()]; return data('id') }
  await mount()
  await type('Prize in English (required)', 'Example prize')
  expect(screen.getByLabelText('Save prize').props.accessibilityState.disabled).toBe(true)
  await type('Prize in Turkish (required)', 'Ornek odul')
  await pressLabel('Save prize')
  await shows('Saved, not published yet.')
  expect(calls('admin_save_prize_week')[0][1]).toEqual({ p_week: TEST_WEEK, p_is_test: true, p_prize: { Turkish: 'Ornek odul', English: 'Example prize' }, p_partner: null, p_award_on: addDays(TEST_WEEK, 7) })
  expect(calls('admin_publish_prize_week')).toHaveLength(0)
  expect(screen.getByText('Saved, not published. Nobody sees it and it earns no tickets.')).toBeTruthy()
})

test('a real week starts next Monday and is labelled apart from a test week', async () => {
  mockRpc.admin_save_prize_week = data('id')
  await mount()
  expect(screen.getByText(`TEST · Week ${weekLabel(TEST_WEEK)}`)).toBeTruthy()
  await pressLabel('Week type: Real week')
  expect(screen.getByText(`REAL · Week ${weekLabel(REAL_WEEK)}`)).toBeTruthy()
  await type('Prize in English (required)', 'P')
  await type('Prize in Turkish (required)', 'O')
  await pressLabel('Save prize')
  await waitFor(() => expect(calls('admin_save_prize_week')[0][1]).toMatchObject({ p_week: REAL_WEEK, p_is_test: false }))
})

test.each([
  ['BAD_WEEK', /week must start on a Monday/], ['BAD_DATE', /award date must be after the Sunday/], ['WEEK_STARTED', /already started/],
  ['LOCKED', /already drawn or cancelled/], ['BAD_PRIZE', /refused the prize text/], ['ADMIN_ONLY', /Admin access is required/],
])('save refused with %s says so and keeps the typed text', async (code, text) => {
  mockRpc.admin_save_prize_week = refusal(code)
  await mount()
  await type('Prize in English (required)', 'Kept text')
  await type('Prize in Turkish (required)', 'Ornek')
  await pressLabel('Save prize')
  await shows(text)
  expect(screen.getByLabelText('Prize in English (required)').props.value).toBe('Kept text')
})

test('a saved week is preloaded; a reload never overwrites edits; unsaved edits block Publish', async () => {
  weeks = [row()]
  await mount()
  expect(screen.getByLabelText('Prize in English (required)').props.value).toBe('Example prize')
  await type('Prize in English (required)', 'My edit')
  expect(screen.getByLabelText('Publish').props.accessibilityState.disabled).toBe(true)
  weeks = [row({ prize: { Turkish: 'Baska', English: 'Changed on the server' } })]
  await press('Refresh')
  await waitFor(() => expect(calls('admin_list_prize_weeks')).toHaveLength(2))
  await act(async () => {})
  expect(screen.getByLabelText('Prize in English (required)').props.value).toBe('My edit')
})

test('a slower earlier read never replaces a newer one', async () => {
  let release
  weeks = [row()]
  await mount()
  mockRpc.admin_list_prize_weeks = () => new Promise(r => { release = () => r(data([row({ prize: { English: 'Old answer' } })])) })
  await press('Refresh')
  const releaseOld = release
  mockRpc.admin_list_prize_weeks = () => data([row({ prize: { English: 'New answer' } })])
  // Refresh is busy while loading, so the newer read comes from a write.
  mockRpc.admin_mark_prize_used = data(null)
  await type('Prize code', 'ABCD-EF23')
  await press('Mark code as used')
  await confirm('Mark used')
  await waitFor(() => expect(screen.getByLabelText('Prize in English (required)').props.value).toBe('New answer'))
  await act(async () => { releaseOld() })
  expect(screen.getByLabelText('Prize in English (required)').props.value).toBe('New answer')
})

test('Publish asks first; a double tap on the confirm sends it once', async () => {
  weeks = [row()]
  let release
  mockRpc.admin_publish_prize_week = () => new Promise(r => { release = () => r(data(null)) })
  await mount()
  await pressLabel('Publish')
  expect(calls('admin_publish_prize_week')).toHaveLength(0)
  const all = screen.getAllByText('Publish')
  const button = all[all.length - 1]
  await act(async () => { fireEvent.press(button); fireEvent.press(button) })
  expect(calls('admin_publish_prize_week')).toEqual([['admin_publish_prize_week', { p_week: TEST_WEEK, p_is_test: true }]])
  await act(async () => { release() })
  await shows('Published.')
})

test.each([['NOT_FOUND', /Save it first/], ['LOCKED', /already drawn or cancelled/], ['WEEK_STARTED', /can only be cancelled/]])('publish refused with %s', async (code, text) => {
  weeks = [row()]
  mockRpc.admin_publish_prize_week = refusal(code)
  await mount()
  await pressLabel('Publish')
  await confirm('Publish')
  await shows(text)
})

test('saving over a published week asks first', async () => {
  weeks = [published()]
  mockRpc.admin_save_prize_week = data('id')
  await mount()
  await type('Prize in English (required)', 'Changed')
  await pressLabel('Save prize')
  await shows('Change a published prize?')
  expect(calls('admin_save_prize_week')).toHaveLength(0)
  await confirm('Save')
  await waitFor(() => expect(calls('admin_save_prize_week')).toHaveLength(1))
})

test('results in plain English, with the winner name and the code state', async () => {
  weeks = [
    published({ week_start: '2030-01-07', outcome: 'drawn', tickets_in_draw: 1, winner: winner({ needs_guardian: true, family_warning: true }) }),
    published({ week_start: '2029-12-31', outcome: 'drawn', winner: winner({ code_state: 'used', used_at: '2030-01-08T08:00:00Z' }) }),
    published({ week_start: '2029-12-24', outcome: 'drawn', winner: winner({ code_state: 'expired' }) }),
    published({ week_start: '2029-12-17', outcome: 'no_tickets' }),
    published({ week_start: '2029-12-10', outcome: 'cancelled', cancel_reason: 'Invented reason' }),
    published({ week_start: '2029-12-03', waiting: true, fault_code: 'XX000' }),
    published({ week_start: '2029-11-26', outcome: 'drawn', winner_left: true }),
  ]
  await mount()
  for (const t of [/Code not used yet, valid until/, /Code used Tue 8 Jan 2030, 10:00/, /without being used/, 'No tickets, no winner', 'Cancelled: Invented reason',
    'Week over, waiting for the draw', /code XX000/, /account was since deleted/, /no valid guardian/, /linked family accounts/, /2 tickets, 1 in the draw/]) {
    expect(screen.getByText(t)).toBeTruthy()
  }
  expect(screen.getAllByText('Winner: Invented Winner')).toHaveLength(3)
})

test.each([
  ['drawn', /A winner was picked/], ['no_tickets', /no winner, and this week cannot be drawn again/], ['waiting', /not on Testers only/],
  ['no_prize', /no published prize/], ['already', /already drawn\./], ['not_over', /not over yet/],
])('test draw outcome %s', async (outcome, text) => {
  weeks = [published()]
  mockRpc.admin_run_test_draw = data(outcome)
  await mount()
  await press('Run test draw')
  expect(calls('admin_run_test_draw')).toHaveLength(0)
  await confirm('Run draw')
  await shows(text)
  expect(calls('admin_run_test_draw')[0][1]).toEqual({ p_week: TEST_WEEK })
})

test('test draw: NOT_TESTING is explained; the button is off unless testing; never on a real week', async () => {
  weeks = [published()]
  mockRpc.admin_run_test_draw = refusal('NOT_TESTING')
  await mount()
  await press('Run test draw')
  await confirm('Run draw')
  await shows('Set the switch to Testers only first.')
  mode = 'off'
  await press('Refresh')
  await shows('Set the switch to Testers only to run it.')
  weeks = [published({ is_test: false })]
  await press('Refresh')
  await waitFor(() => expect(screen.queryByText('Run test draw')).toBeNull())
})

test('cancel a week: a reason is required, then a confirm', async () => {
  weeks = [published()]
  mockRpc.admin_cancel_prize_week = data(null)
  await mount()
  await press('Cancel this week')
  expect(screen.getByLabelText(`Cancel week, test week ${weekLabel(TEST_WEEK)}`).props.accessibilityState.disabled).toBe(true)
  await type(`Reason for cancelling the test week ${weekLabel(TEST_WEEK)}`, 'Invented reason')
  await press('Cancel week')
  expect(calls('admin_cancel_prize_week')).toHaveLength(0)
  await confirm('Cancel week')
  await shows('Week cancelled.')
  expect(calls('admin_cancel_prize_week')[0][1]).toEqual({ p_week: TEST_WEEK, p_is_test: true, p_reason: 'Invented reason' })
})

test.each([['REASON_NEEDED', 'Write a reason first.'], ['NOT_FOUND', 'That week no longer exists.'], ['LOCKED', 'That week is already drawn or cancelled.']])('cancel week refused with %s', async (code, text) => {
  weeks = [published()]
  mockRpc.admin_cancel_prize_week = refusal(code)
  await mount()
  await press('Cancel this week')
  await type(`Reason for cancelling the test week ${weekLabel(TEST_WEEK)}`, 'r')
  await press('Cancel week')
  await confirm('Cancel week')
  await shows(text)
})

test('mark a code used: confirm, tolerant typing, field cleared on success', async () => {
  mockRpc.admin_mark_prize_used = data(null)
  await mount()
  await type('Prize code', ' abcd ef-23 ')
  await press('Mark code as used')
  expect(calls('admin_mark_prize_used')).toHaveLength(0)
  expect(screen.getByText(/^ABCD-EF23\./)).toBeTruthy()
  await confirm('Mark used')
  await shows('Code marked as used.')
  expect(calls('admin_mark_prize_used')[0][1]).toEqual({ p_code: 'ABCDEF23' })
  expect(screen.getByLabelText('Prize code').props.value).toBe('')
})

test.each([['NOT_FOUND', /No prize has that code/], ['ALREADY_USED', /already marked as used/], ['EXPIRED', /has expired/]])('mark used refused with %s keeps the field', async (code, text) => {
  mockRpc.admin_mark_prize_used = refusal(code)
  await mount()
  await type('Prize code', 'ABCDEF23')
  await press('Mark code as used')
  await confirm('Mark used')
  await shows(text)
  expect(screen.getByLabelText('Prize code').props.value).toBe('ABCDEF23')
})

test('a short code sends nothing', async () => {
  await mount()
  await type('Prize code', 'ABCD')
  await press('Mark code as used')
  await shows(/8 letters and numbers/)
  expect(calls('admin_mark_prize_used')).toHaveLength(0)
})

test('cancel a code: offered only for a banned winner, confirmed, refusals shown', async () => {
  weeks = [published({ outcome: 'drawn', winner: winner() })]
  await mount()
  expect(screen.queryByText('Cancel the code')).toBeNull()
  weeks = [published({ outcome: 'drawn', winner: winner({ banned: true }) })]
  await press('Refresh')
  for (const [answer, text] of [[refusal('NOT_BANNED'), /Only a banned/], [refusal('ALREADY_USED'), 'That code was already used.'], [refusal('NOT_FOUND'), /no code to cancel/], [data(null), 'Code cancelled.']]) {
    mockRpc.admin_cancel_prize_code = answer
    await fireEvent.press(await screen.findByText('Cancel the code'))
    await confirm('Cancel code')
    await shows(text)
  }
  expect(calls('admin_cancel_prize_code')[0][1]).toEqual({ p_week: TEST_WEEK, p_is_test: true })
})

test('switch: turning it off asks first, on again does not, On is not offered', async () => {
  mockRpc.admin_set_checkin_part = args => { mode = args.p_mode; return data(null) }
  await mount()
  expect(screen.queryByLabelText('Draw switch: On for everyone')).toBeNull()
  await pressLabel('Draw switch: Off')
  expect(calls('admin_set_checkin_part')).toHaveLength(0)
  await confirm('Turn off')
  await shows('Switch is now: Off.')
  await pressLabel('Draw switch: Testers only')
  await shows('Switch is now: Testers only.')
  expect(calls('admin_set_checkin_part').map(c => c[1])).toEqual([{ p_part: 'draw', p_mode: 'off' }, { p_part: 'draw', p_mode: 'testers' }])
})

test('a switch already On says so, and leaving it warns that it cannot be undone here', async () => {
  mode = 'on'
  mockRpc.admin_set_checkin_part = data(null)
  await mount()
  expect(screen.getByText('Now: On for everyone')).toBeTruthy()
  await pressLabel('Draw switch: Testers only')
  await shows(/switching it back on needs a database migration/)
  expect(calls('admin_set_checkin_part')).toHaveLength(0)
  await confirm('Testers only')
  await waitFor(() => expect(calls('admin_set_checkin_part')[0][1]).toEqual({ p_part: 'draw', p_mode: 'testers' }))
})

test.each([['NEEDS_MIGRATION', /^Switching on for everyone needs/], ['BAD_MODE', /refused that setting/], ['BAD_PART', /refused that part/]])('switch refused with %s', async (code, text) => {
  mode = 'off'
  mockRpc.admin_set_checkin_part = refusal(code)
  await mount()
  await pressLabel('Draw switch: Testers only')
  await shows(text)
})

test('testers: listed by name, added and removed by email, the field cleared', async () => {
  testers = [{ user_id: 'u-1', name: 'Invented Tester', added_at: null }]
  mockRpc.admin_add_checkin_tester = data(null)
  mockRpc.admin_remove_checkin_tester = data(null)
  await mount()
  expect(screen.getByText('Invented Tester')).toBeTruthy()
  await type('Tester email', EMAIL)
  await press('Add tester')
  await shows('Tester added.')
  expect(screen.getByLabelText('Tester email').props.value).toBe('')
  await type('Tester email', EMAIL)
  await press('Remove tester')
  expect(calls('admin_remove_checkin_tester')).toHaveLength(0)
  await confirm('Remove')
  await shows('Tester removed.')
  expect(screen.getByLabelText('Tester email').props.value).toBe('')
  expect(calls('admin_add_checkin_tester')[0][1]).toEqual({ p_email: EMAIL })
  expect(calls('admin_remove_checkin_tester')[0][1]).toEqual({ p_email: EMAIL })
})

test('tester refusals', async () => {
  mockRpc.admin_add_checkin_tester = refusal('NOT_FOUND')
  mockRpc.admin_remove_checkin_tester = refusal('NOT_FOUND')
  await mount()
  await type('Tester email', EMAIL)
  await press('Add tester')
  await shows('No signed-up account has that email.')
  await press('Remove tester')
  await confirm('Remove')
  await shows('No tester has that email.')
})

test('age flags clear after a confirm; misses show time and code only', async () => {
  flags = [{ user_id: 'u-9', name: 'Invented Flagged', flagged_at: '2030-01-08T08:00:00Z' }]
  misses = [{ checkin_id: 'c-hidden', error_code: '23505', at: '2030-01-08T08:00:00Z' }]
  mockRpc.admin_clear_draw_flag = refusal('NOT_FOUND')
  await mount()
  expect(screen.getByText('Tue 8 Jan 2030, 10:00 · code 23505')).toBeTruthy()
  expect(JSON.stringify(screen.toJSON())).not.toMatch(/c-hidden|u-9/)
  await pressLabel('Clear the age flag of Invented Flagged')
  expect(calls('admin_clear_draw_flag')).toHaveLength(0)
  await confirm('Clear flag')
  await shows('That flag is already cleared.')
  mockRpc.admin_clear_draw_flag = data(null)
  await pressLabel('Clear the age flag of Invented Flagged')
  await confirm('Clear flag')
  await shows('Flag cleared.')
  expect(calls('admin_clear_draw_flag')[1][1]).toEqual({ p_user_id: 'u-9' })
})

test('each age flag says whether it was made with the draw on, off or not recorded', async () => {
  // The last two are an older server (no key) and a value that is not a boolean.
  flags = [{ draw_on: true }, { draw_on: false }, { draw_on: null }, {}, { draw_on: 'true' }]
    .map((over, i) => ({ user_id: `u-${i}`, name: `Invented ${i}`, flagged_at: '2030-01-08T08:00:00Z', ...over }))
  await mount()
  expect(screen.getAllByText(/^(Made with the draw|Draw on or off)/).map(n => n.props.children)).toEqual([
    'Made with the draw on', 'Made with the draw off',
    'Draw on or off: not recorded', 'Draw on or off: not recorded', 'Draw on or off: not recorded',
  ])
})

test('one list failing shows its own error and leaves the rest usable', async () => {
  mockRpc.admin_list_draw_flags = offline
  await mount()
  expect(screen.getByText(/^Age flags: No connection/)).toBeTruthy()
  expect(screen.getByLabelText('Try again: Age flags')).toBeTruthy()
  expect(screen.getByText('No missed tickets.')).toBeTruthy()
})

const MISSING_LINE = 'Winner has no guardian right now. The code is safe and appears once a new guardian is linked.'

test.each([false, true])('guardian_missing: one line, in place of the other guardian line (has_guardian %s)', async has => {
  weeks = [published({ outcome: 'drawn', winner: winner({ needs_guardian: true, has_guardian: has, guardian_missing: true }) })]
  await mount()
  expect(screen.getByText(MISSING_LINE)).toBeTruthy()
  expect(screen.queryByText(/no valid guardian/)).toBeNull()
  expect(screen.queryByText(/the guardian collects/)).toBeNull()
})

test('guardian_missing absent: nothing new', async () => {
  weeks = [published({ outcome: 'drawn', winner: winner({ needs_guardian: true, has_guardian: true }) })]
  await mount()
  expect(screen.getByText(/the guardian collects/)).toBeTruthy()
  expect(screen.queryByText(MISSING_LINE)).toBeNull()
})
