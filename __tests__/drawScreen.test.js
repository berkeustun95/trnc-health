/* eslint-env jest */
import React from 'react'
import { AppState, Linking, BackHandler } from 'react-native'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react-native'

jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }))
jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native')
  return { SafeAreaView: View, useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }
})
jest.mock('../lib/supabase', () => ({ supabase: { rpc: jest.fn() } }))

import DrawScreen from '../screens/DrawScreen'
import { DRAW_VIEWS } from '../components/checkins/draw/views'
import { supabase } from '../lib/supabase'
import { t } from '../constants/i18n'
import { DRAW_RULES_VERSION } from '../constants/checkinDraw'

const EN = 'English'
const me = { user: { id: 'u1' } }
const guest = { user: { id: 'g1', is_anonymous: true } }
const row = (over = {}) => ({
  week_start: '2099-01-05', prize: 'Dinner for two', partner_name: null, award_on: '2099-01-14',
  tickets: 7, eligibility: 'ok_self', paused_until: null, ...over,
})

let answers
function serve(over = {}) {
  answers = {
    get_draw_status: { data: [row()] },
    get_my_checkin_parts: { data: [{ draw: true, questions: false }] },
    get_draw_rules: { data: { rules_version: DRAW_RULES_VERSION, consent_version: 'c' } },
    join_draw: { data: null },
    get_my_prize: { data: [] },
    get_my_guardian_links: { data: [] },
    ...over,
  }
}
const calls = name => supabase.rpc.mock.calls.filter(c => c[0] === name).length

beforeEach(() => {
  serve()
  supabase.rpc.mockReset()
  supabase.rpc.mockImplementation(async name => {
    const a = typeof answers[name] === 'function' ? await answers[name]() : answers[name]
    return { data: null, error: null, status: 200, ...a }
  })
})

const props = () => ({
  session: me, lang: EN, onBack: jest.fn(), backRef: { current: null }, onCreateAccount: jest.fn(),
  onAddBirthDate: jest.fn(), onOpenMap: jest.fn(), onOpenPrivacy: jest.fn(),
})
async function open(over = {}) {
  const p = { ...props(), ...over }
  const view = await render(<DrawScreen {...p} />)
  await waitFor(() => expect(calls('get_draw_status')).toBeGreaterThan(0))
  await act(async () => {})
  return { p, view }
}
const text = key => t(key, EN)

test('loading: a skeleton, no number', async () => {
  answers.get_draw_status = () => new Promise(() => {})
  await render(<DrawScreen {...props()} />)
  expect(screen.queryByText('0')).toBeNull()
  expect(screen.queryByText(text('drawJoin'))).toBeNull()
})

test('unreadable: retry, and no 0', async () => {
  answers.get_draw_status = { error: { message: 'boom' }, status: 0 }
  await open()
  expect(screen.getByText(text('drawErrNetwork'))).toBeTruthy()
  expect(screen.queryByText('0')).toBeNull()
  serve()
  await fireEvent.press(screen.getByText(text('uiRetry')))
  await waitFor(() => expect(screen.getByText('7')).toBeTruthy())
})

test.each([
  ['missing function', { get_draw_status: { error: { code: 'PGRST202', message: 'x' }, status: 404 } }],
  ['part off', { get_my_checkin_parts: { data: [{ draw: false }] } }],
  ['rules say off', { get_draw_rules: { data: null } }],
])('%s: neutral, no count', async (_, over) => {
  serve(over)
  await open()
  expect(screen.getByText(text('drawUnavailable'))).toBeTruthy()
  expect(screen.queryByText('7')).toBeNull()
  expect(screen.queryByText(text('drawJoin'))).toBeNull()
})

test('no prize this week: its own line, no count', async () => {
  serve({ get_draw_status: { data: [] } })
  await open()
  expect(screen.getByText(text('drawNoPrizeWeek'))).toBeTruthy()
  expect(screen.queryByText(text('drawUnavailable'))).toBeNull()
  expect(screen.queryByText('7')).toBeNull()
  expect(screen.queryByText(text('drawJoin'))).toBeNull()
})

test('a failed refresh keeps what is loaded; a server answer replaces it', async () => {
  let fire
  const spy = jest.spyOn(AppState, 'addEventListener').mockImplementation((_, fn) => { fire = fn; return { remove: jest.fn() } })
  await open()
  for (const name of ['get_draw_status', 'get_my_checkin_parts', 'get_draw_rules']) answers[name] = { error: { message: '' }, status: 0 }
  await act(async () => { fire('active') })
  expect(screen.getByText('7')).toBeTruthy()
  expect(screen.getByText('Dinner for two')).toBeTruthy()
  serve({ get_draw_status: { data: [] } })
  await act(async () => { fire('active') })
  expect(screen.queryByText('7')).toBeNull()
  expect(screen.getByText(text('drawNoPrizeWeek'))).toBeTruthy()
  spy.mockRestore()
})

test('the first tap acts while the number pad is up', async () => {
  await open()
  const find = node => node?.props?.keyboardShouldPersistTaps ?? [].concat(node?.children ?? []).map(find).find(Boolean)
  expect(find(screen.toJSON())).toBe('handled')
})

test('guest: prize, rules before any entry, free account', async () => {
  serve({ get_draw_status: { data: [row({ tickets: null, eligibility: null })] } })
  const { p } = await open({ session: guest })
  expect(screen.getByText('Dinner for two')).toBeTruthy()
  expect(screen.queryByText(text('drawJoin'))).toBeNull()
  await fireEvent.press(screen.getByText(text('drawCreateAccount')))
  expect(p.onCreateAccount).toHaveBeenCalled()
  await fireEvent.press(screen.getByText(text('drawRules')))
  expect(screen.getByText(text('drawRuleStores'))).toBeTruthy()
})

test('not joined: join once on a double tap, then the status is read again', async () => {
  serve({ get_draw_status: { data: [row({ tickets: 0, eligibility: 'not_joined' })] } })
  let finish
  answers.join_draw = () => new Promise(r => { finish = r })
  await open()
  const button = screen.getByText(text('drawJoin'))
  expect(screen.getByText(text('drawConsent'))).toBeTruthy()
  await fireEvent.press(button)
  await fireEvent.press(button)
  expect(calls('join_draw')).toBe(1)
  expect(screen.getByText(text('drawJoining'))).toBeTruthy()
  answers.get_draw_status = { data: [row({ tickets: 0 })] }
  await act(async () => { finish({ data: null }) })
  await waitFor(() => expect(screen.getByText(text('drawZero'))).toBeTruthy())
  expect(calls('get_draw_status')).toBe(2)
})

test.each([
  ['OLD_RULES', 'drawErrUpdate'],
  ['BANNED', 'drawNotOpen'],
  ['AUTH_REQUIRED', 'drawErrAuth'],
  ['NOT_OPEN', 'drawNotOpen'],
  ['something else', 'drawErrGeneric'],
])('join refused %s: kind text', async (message, key) => {
  serve({ get_draw_status: { data: [row({ eligibility: 'not_joined' })] }, join_draw: { error: { message }, status: 400 } })
  await open()
  await fireEvent.press(screen.getByText(text('drawJoin')))
  await waitFor(() => expect(screen.getByText(text(key))).toBeTruthy())
  expect(screen.queryByText('7')).toBeNull()
  if (message === 'OLD_RULES') expect(screen.queryByText(text('drawJoin'))).toBeNull()
})

test('join refused PART_OFF: neutral state from the next read', async () => {
  serve({ get_draw_status: { data: [row({ eligibility: 'not_joined' })] }, join_draw: { error: { message: 'PART_OFF' }, status: 400 } })
  await open()
  answers.get_draw_status = { data: [] }
  answers.get_my_checkin_parts = { data: [{ draw: false }] }
  await fireEvent.press(screen.getByText(text('drawJoin')))
  await waitFor(() => expect(screen.getByText(text('drawUnavailable'))).toBeTruthy())
})

test('no network on join', async () => {
  serve({ get_draw_status: { data: [row({ eligibility: 'not_joined' })] }, join_draw: { error: { message: '' }, status: 0 } })
  await open()
  await fireEvent.press(screen.getByText(text('drawJoin')))
  await waitFor(() => expect(screen.getByText(text('drawErrNetwork'))).toBeTruthy())
})

test('other rules version on the server: no join button, update message', async () => {
  serve({ get_draw_status: { data: [row({ eligibility: 'not_joined' })] }, get_draw_rules: { data: { rules_version: 'new', consent_version: 'c' } } })
  await open()
  expect(screen.getByText(text('drawErrUpdate'))).toBeTruthy()
  expect(screen.queryByText(text('drawJoin'))).toBeNull()
})

test.each(['ok_self', 'ok_guardian'])('%s: count, time left, map', async eligibility => {
  serve({ get_draw_status: { data: [row({ eligibility })] } })
  const { p } = await open()
  expect(screen.getByText('7')).toBeTruthy()
  expect(screen.getByLabelText('7 tickets this week')).toBeTruthy()
  expect(screen.getByText(/^Time left: /)).toBeTruthy()
  await fireEvent.press(screen.getByText(text('drawFindPlace')))
  expect(p.onOpenMap).toHaveBeenCalled()
})

test('tickets unreadable: no number, a retry', async () => {
  serve({ get_draw_status: { data: [row({ tickets: null })] } })
  await open()
  expect(screen.getByText(text('drawTicketsUnreadable'))).toBeTruthy()
  expect(screen.queryByText('0')).toBeNull()
  answers.get_draw_status = { data: [row()] }
  await fireEvent.press(screen.getByText(text('uiRetry')))
  await waitFor(() => expect(screen.getByText('7')).toBeTruthy())
})

test('needs a birth date or a guardian: both ways are offered', async () => {
  serve({ get_draw_status: { data: [row({ eligibility: 'needs_birthdate_or_guardian', tickets: 0 })] } })
  const { p } = await open()
  expect(screen.getByText(text('drawStepStillOpen'))).toBeTruthy()
  await fireEvent.press(screen.getByText(text('drawAddBirthDate')))
  expect(p.onAddBirthDate).toHaveBeenCalled()
  await fireEvent.press(screen.getByText(text('drawUnder18')))
  await waitFor(() => expect(screen.getByText(text('drawGetCode'))).toBeTruthy())
})

test('needs a guardian: the guardian view, then back to main', async () => {
  serve({ get_draw_status: { data: [row({ eligibility: 'needs_guardian' })] } })
  const { p } = await open()
  expect(screen.queryByText(text('drawAddBirthDate'))).toBeNull()
  await fireEvent.press(screen.getByText(text('drawAddGuardian')))
  await waitFor(() => expect(screen.getByText(text('drawGetCode'))).toBeTruthy())
  await act(async () => { expect(p.backRef.current()).toBe(true) })
  expect(screen.getByText(text('drawStepTitle'))).toBeTruthy()
  expect(p.backRef.current()).toBe(false)
})

test('a view that does not exist opens the main one', async () => {
  await open({ initialView: 'nonsense' })
  expect(screen.getByText('7')).toBeTruthy()
})

test.each(['guardian', 'teen', 'prize'])('a guest asking for %s gets the main view, with no account call', async initialView => {
  serve({ get_draw_status: { data: [row({ tickets: null, eligibility: null })] } })
  await open({ initialView, session: guest })
  expect(screen.getByText(text('drawCreateAccount'))).toBeTruthy()
  expect(calls('get_my_prize') + calls('get_my_guardian_links')).toBe(0)
})

test('won recently: neutral wording with the date', async () => {
  serve({ get_draw_status: { data: [row({ eligibility: 'won_recently', paused_until: '2099-02-08' })] } })
  await open()
  expect(screen.getByText(text('drawPauseBody').replace('{date}', '8 February'))).toBeTruthy()
  expect(screen.queryByText('7')).toBeNull()
})

test('age check: write to us, and the address when no mail app answers', async () => {
  serve({ get_draw_status: { data: [row({ eligibility: 'age_check' })] } })
  const spy = jest.spyOn(Linking, 'openURL').mockRejectedValue(new Error('no mail'))
  await open()
  await fireEvent.press(screen.getByText(text('drawWriteUs')))
  expect(spy.mock.calls[0][0]).toMatch(/^mailto:getadaapp@gmail\.com\?subject=/)
  expect(screen.getByText('Write to getadaapp@gmail.com')).toBeTruthy()
  spy.mockRestore()
})

test.each([['not_open', 'drawNotOpen'], ['a_new_word', 'drawUnavailable']])('%s: neutral', async (eligibility, key) => {
  serve({ get_draw_status: { data: [row({ eligibility })] } })
  await open()
  expect(screen.getByText(text(key))).toBeTruthy()
  expect(screen.queryByText('7')).toBeNull()
})

test.each([{}, { get_draw_status: { data: [] } }])('ended: the notice sits over whatever the status says', async over => {
  serve(over)
  await open({ ended: true })
  expect(screen.getByText(text('drawEnded'))).toBeTruthy()
})

test('back: rules closes to main first', async () => {
  const { p } = await open()
  expect(p.backRef.current()).toBe(false)
  await fireEvent.press(screen.getByText(text('drawRules')))
  let took
  await act(async () => { took = p.backRef.current() })
  expect(took).toBe(true)
  expect(screen.getByText('7')).toBeTruthy()
  await fireEvent.press(screen.getByLabelText(text('back')))
  expect(p.onBack).toHaveBeenCalled()
})

test('rules: numbers from the constants, question line only with questions, privacy link', async () => {
  const { p } = await open({ initialView: 'rules' })
  expect(screen.getByText(/1 ticket per check-in.*At most 10 tickets/)).toBeTruthy()
  expect(screen.getByText(/valid for 14 days/)).toBeTruthy()
  expect(screen.getByText(/for 4 weeks/)).toBeTruthy()
  expect(screen.getByText(/up to 3 children.*24 hours/)).toBeTruthy()
  expect(screen.getByText(/aged 13 or over/)).toBeTruthy()
  expect(screen.getByText(/after 10:00/)).toBeTruthy()
  expect(screen.getByText('11 January, 23:59 (Cyprus time)')).toBeTruthy()
  expect(screen.queryByText(/correct answer/)).toBeNull()
  await fireEvent.press(screen.getByText(text('privacyPolicy')))
  expect(p.onOpenPrivacy).toHaveBeenCalled()
})

test('rules with questions on', async () => {
  serve({ get_my_checkin_parts: { data: [{ draw: true, questions: true }] } })
  await open({ initialView: 'rules' })
  expect(screen.getByText(/correct answer adds 2 tickets/)).toBeTruthy()
})

test('returning to the app reads again', async () => {
  let fire
  const spy = jest.spyOn(AppState, 'addEventListener').mockImplementation((_, fn) => { fire = fn; return { remove: jest.fn() } })
  await open()
  answers.get_draw_status = { data: [row({ tickets: 9 })] }
  await act(async () => { fire('active') })
  await waitFor(() => expect(screen.getByText('9')).toBeTruthy())
  spy.mockRestore()
})

test('another account: the old answer never lands, its count is gone at once', async () => {
  let slow
  answers.get_draw_status = () => new Promise(r => { slow = r })
  const p = props()
  const view = await render(<DrawScreen {...p} />)
  const first = slow
  await view.rerender(<DrawScreen {...p} session={{ user: { id: 'u2' } }} />)
  const second = slow
  await act(async () => { second({ data: [row({ tickets: 2 })] }) })
  await waitFor(() => expect(screen.getByText('2')).toBeTruthy())
  await act(async () => { first({ data: [row({ tickets: 99 })] }) })
  expect(screen.queryByText('99')).toBeNull()
  answers.get_draw_status = () => new Promise(() => {})
  await view.rerender(<DrawScreen {...p} session={{ user: { id: 'u3' } }} />)
  expect(screen.queryByText('2')).toBeNull()
})

test('an older answer for the same account never overwrites a newer one', async () => {
  let listener
  const spy = jest.spyOn(AppState, 'addEventListener').mockImplementation((_, fn) => { listener = fn; return { remove: jest.fn() } })
  await open()
  const waiting = []
  answers.get_draw_status = () => new Promise(r => waiting.push(r))
  await act(async () => { listener('active'); listener('active') })
  await act(async () => waiting[1]({ data: [row({ tickets: 9 })] }))
  await act(async () => waiting[0]({ data: [row({ tickets: 8 })] }))
  expect(screen.getByText('9')).toBeTruthy()
  expect(screen.queryByText('8')).toBeNull()
  spy.mockRestore()
})

test.each([
  ['tall window, normal text', { height: 800, fontScale: 1 }, true],
  ['large text', { height: 800, fontScale: 1.6 }, false],
  ['short window', { height: 568, fontScale: 1 }, false],
])('actions, %s: pinned or in the scroll, never twice', async (_, win, pinned) => {
  const RN = require('react-native')
  const spy = jest.spyOn(RN, 'useWindowDimensions').mockReturnValue({ width: 360, scale: 2, ...win })
  const { p } = await open()
  expect(!!screen.queryByTestId('draw-footer')).toBe(pinned)
  expect(screen.getAllByText(text('drawFindPlace'))).toHaveLength(1)
  await fireEvent.press(screen.getByText(text('drawFindPlace')))
  expect(p.onOpenMap).toHaveBeenCalled()
  spy.mockRestore()
})

test.each([
  ['needs_guardian', 'turtle'],
  ['won_recently', 'donkey'],
])('%s: the mascot is there and hidden from screen readers', async (eligibility, name) => {
  serve({ get_draw_status: { data: [row({ eligibility })] } })
  await open()
  const image = screen.getByTestId(`draw-mascot-${name}`, { includeHiddenElements: true })
  expect(image.props.accessibilityElementsHidden).toBe(true)
  expect(image.props.importantForAccessibility).toBe('no-hide-descendants')
})
