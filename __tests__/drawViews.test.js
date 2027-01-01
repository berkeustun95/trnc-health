/* eslint-env jest */
// The guardian, teen and prize views, driven through DrawScreen by what the server answers.
import React from 'react'
import { AppState, Share } from 'react-native'
import { render, screen, fireEvent, act } from '@testing-library/react-native'

jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }))
jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native')
  return { SafeAreaView: View, useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }
})
jest.mock('../lib/supabase', () => ({ supabase: { rpc: jest.fn() } }))

import DrawScreen from '../screens/DrawScreen'
import PrizeView from '../components/checkins/draw/PrizeView'
import { supabase } from '../lib/supabase'
import { LANGUAGES, t } from '../constants/i18n'
import { DRAW_RULES_VERSION, DRAW_CONSENT_VERSION } from '../constants/checkinDraw'

const EN = 'English'
const ADULT = '1990-05-01'
const MINOR = `${new Date().getFullYear() - 15}-01-01`
const me = { user: { id: 'u1' } }
const soon = new Date(Date.now() + 23 * 3600e3).toISOString()
const past = new Date(Date.now() - 3600e3).toISOString()
const status = (over = {}) => ({
  week_start: '2099-01-05', prize: 'Dinner for two', partner_name: null, award_on: '2099-01-14',
  tickets: 7, eligibility: 'needs_guardian', paused_until: null, ...over,
})
const link = (kind, over = {}) => ({ kind, link_id: 'l1', other_name: 'Zed', code: null, expires_at: null, since: '2026-12-30T10:00:00Z', ...over })
const prize = (over = {}) => ({
  week_id: 'w1', role: 'winner', prize: 'Dinner for two', partner_name: 'Example partner', award_on: '2099-01-14',
  code: 'K7M42QXD', expires_at: '2099-01-25T08:00:00Z', state: 'active', seen: false, ...over,
})

let answers
function serve(over = {}) {
  answers = {
    get_draw_status: { data: [status()] },
    get_my_checkin_parts: { data: [{ draw: true, questions: false }] },
    get_draw_rules: { data: { rules_version: DRAW_RULES_VERSION, consent_version: 'c' } },
    get_my_guardian_links: { data: [] },
    get_my_prize: { data: [] },
    mark_draw_prize_seen: { data: null },
    ...over,
  }
}
const links = (...rows) => { answers.get_my_guardian_links = { data: rows } }
const calls = name => supabase.rpc.mock.calls.filter(c => c[0] === name)

beforeEach(() => {
  serve()
  supabase.rpc.mockReset()
  supabase.rpc.mockImplementation(async (name, args) => {
    const a = typeof answers[name] === 'function' ? await answers[name](args) : answers[name]
    return { data: null, error: null, status: 200, ...a }
  })
})

const text = key => t(key, EN)
const filled = (key, values) => Object.entries(values).reduce((o, [k, v]) => o.replace(`{${k}}`, v), text(key))
const press = key => fireEvent.press(screen.getByText(text(key)))
const shown = key => expect(screen.getByText(text(key))).toBeTruthy()
const gone = key => expect(screen.queryByText(text(key))).toBeNull()
// The page title says it once; the view's own heading makes two.
const titles = () => screen.getAllByText(text('drawGuardianTitle')).length
const refuse = (message, status = 400) => ({ error: { message }, status })
// The remove question: the name (when the sentence does not carry it) and the sentence.
const asks = (name, sentence) => {
  if (name) expect(screen.getByTestId('confirm-name').props.children).toBe(name)
  else expect(screen.queryByTestId('confirm-name')).toBeNull()
  expect(screen.getByTestId('confirm-message').props.children).toBe(sentence)
}
const confirmRemove = async () => {
  await fireEvent.press(screen.getAllByText(text('drawRemove')).at(-1))
  await act(async () => {})
}

async function open(initialView, over = {}) {
  const p = {
    session: me, lang: EN, initialView, onBack: jest.fn(), backRef: { current: null }, onCreateAccount: jest.fn(),
    onAddBirthDate: jest.fn(), onOpenMap: jest.fn(), onOpenPrivacy: jest.fn(), ...over,
  }
  const view = await render(<DrawScreen {...p} />)
  await act(async () => {})
  return { p, view }
}

describe('guardian, the teen side', () => {
  test('loading: no button and no state', async () => {
    answers.get_my_guardian_links = () => new Promise(() => {})
    await open('guardian')
    gone('drawGetCode')
    gone('drawEndedHead')
  })

  test('unreadable: retry, then the state', async () => {
    answers.get_my_guardian_links = refuse('boom', 0)
    await open('guardian')
    shown('drawLoadError')
    gone('drawGetCode')
    links()
    await press('uiRetry')
    shown('drawGetCode')
  })

  test.each([
    ['part off', { get_my_checkin_parts: { data: [{ draw: false }] } }],
    ['missing function', { get_my_guardian_links: { error: { code: 'PGRST202', message: 'x' }, status: 404 } }],
  ])('%s: neutral', async (_, over) => {
    serve(over)
    await open('guardian')
    shown('drawUnavailable')
    gone('drawGetCode')
  })

  test('works with no prize this week', async () => {
    serve({ get_draw_status: { data: [] } })
    await open('guardian')
    shown('drawGetCode')
  })

  test('no link: explains, and a double tap asks for one code', async () => {
    let finish
    answers.create_guardian_code = () => new Promise(r => { finish = r })
    await open('guardian')
    shown('drawGuardNoSee')
    await press('drawGetCode')
    const busy = screen.getByRole('button', { name: text('drawGetCode') })
    expect(busy.props.accessibilityState).toMatchObject({ disabled: true, busy: true })
    await fireEvent.press(busy)
    expect(calls('create_guardian_code')).toHaveLength(1)
    links(link('code', { code: '482913', expires_at: soon }))
    await act(async () => finish({ data: { ok: true, code: '482913', expires_at: soon } }))
    expect(screen.getByText('482 913')).toBeTruthy()
    expect(screen.getByLabelText('4 8 2 9 1 3')).toBeTruthy()
    expect(screen.getByText(/^Valid until .*\(Cyprus time\)$/)).toBeTruthy()
    shown('drawNewCodeHint')
    gone('cancel')
  })

  test('share carries the code and nothing personal', async () => {
    const spy = jest.spyOn(Share, 'share').mockResolvedValue({})
    links(link('code', { code: '482913', expires_at: soon }))
    await open('guardian')
    await press('drawShare')
    const { message } = spy.mock.calls[0][0]
    expect(message).toContain('482 913')
    expect(message).toContain(text('drawHaveChildCode'))
    expect(message).not.toContain('Zed')
    expect(message).not.toContain('u1')
    spy.mockRestore()
  })

  test('a new code is shown even when the list cannot be read again', async () => {
    links(link('code', { code: '111111', expires_at: soon }))
    await open('guardian')
    answers.create_guardian_code = { data: { ok: true, code: '222222', expires_at: soon } }
    answers.get_my_guardian_links = refuse('', 0)
    await press('drawNewCode')
    expect(screen.getByText('222 222')).toBeTruthy()
    expect(screen.queryByText('111 111')).toBeNull()
  })

  test('a code already past its time: says so, offers a new one, shows no old code', async () => {
    links(link('code', { code: '482913', expires_at: past }))
    await open('guardian')
    shown('drawCodeExpired')
    expect(screen.queryByText('482 913')).toBeNull()
    shown('drawNewCode')
  })

  test.each([
    ['NOT_NEEDED', 'drawErrNotNeeded'], ['TOO_MANY', 'drawErrTooManyCodes'], ['ALREADY_LINKED', 'drawErrAlreadyLinked'],
    ['BANNED', 'drawNotOpen'], ['NOT_OPEN', 'drawNotOpen'], ['AUTH_REQUIRED', 'drawErrAuth'],
    ['PART_OFF', 'drawOffTeen'], ['anything', 'drawErrGeneric'],
  ])('create refused %s', async (code, key) => {
    answers.create_guardian_code = refuse(code)
    await open('guardian')
    await press('drawGetCode')
    shown(key)
  })

  test('waiting: the question by name, yes links', async () => {
    links(link('waiting', { expires_at: soon }))
    answers.confirm_guardian = () => {
      links(link('guardian'))
      answers.get_draw_status = { data: [status({ eligibility: 'ok_guardian' })] }
      return { data: { ok: true, linked: true } }
    }
    await open('guardian')
    expect(screen.getByText(filled('drawAskName', { name: 'Zed' }))).toBeTruthy()
    shown('drawAskSafe')
    await press('drawYes')
    expect(calls('confirm_guardian')[0][1]).toEqual({ p_yes: true })
    shown('drawLinkedHead')
    expect(screen.getByText(filled('drawGuardianSince', { date: '30 December' }))).toBeTruthy()
  })

  test('waiting with no name: no empty hole; no ends the request; busy blocks the other answer', async () => {
    let finish
    links(link('waiting', { other_name: '', expires_at: soon }))
    answers.confirm_guardian = () => new Promise(r => { finish = r })
    await open('guardian')
    shown('drawAskNoName')
    await press('drawNo')
    await press('drawYes')
    expect(screen.getByRole('button', { name: text('drawNo') }).props.accessibilityState.busy).toBe(true)
    expect(calls('confirm_guardian').map(c => c[1])).toEqual([{ p_yes: false }])
    links()
    await act(async () => finish({ data: { ok: true, linked: false } }))
    shown('drawGetCode')
  })

  test.each([
    ['NOTHING_WAITING', 'drawErrNothingWaiting'], ['EXPIRED', 'drawErrCodeExpired'], ['NOT_NEEDED', 'drawErrNotNeeded'],
    ['ALREADY_LINKED', 'drawErrAlreadyLinked'], ['GUARDIAN_NOT_ELIGIBLE', 'drawErrGuardianNotEligible'],
    ['BANNED', 'drawNotOpen'],
  ])('confirm refused %s: said, and the list is read again', async (code, key) => {
    links(link('waiting', { expires_at: soon }))
    answers.confirm_guardian = () => { links(); return refuse(code) }
    await open('guardian')
    const before = calls('get_my_guardian_links').length
    await press('drawYes')
    shown(key)
    expect(calls('get_my_guardian_links').length).toBeGreaterThan(before)
  })

  test('linked: remove asks first, names the link, lands on the ended state', async () => {
    serve({ get_draw_status: { data: [status({ eligibility: 'ok_guardian' })] } })
    links(link('guardian'))
    answers.end_guardian_link = () => { links(); return { data: null } }
    await open('guardian')
    await press('drawRemove')
    shown('drawRemoveTeenBody')
    expect(calls('end_guardian_link')).toHaveLength(0)
    await fireEvent.press(screen.getAllByText(text('drawRemove')).at(-1))
    expect(calls('end_guardian_link')[0][1]).toEqual({ p_link: 'l1' })
    shown('drawEndedHead')
    shown('drawAddNewGuardian')
  })

  test('arriving from the ended notification shows the ended state', async () => {
    await open('guardian', { ended: true })
    shown('drawEndedHead')
  })

  test('the poll runs only while a code waits, and stops with the view', async () => {
    jest.useFakeTimers()
    links(link('code', { code: '482913', expires_at: soon }))
    const { view } = await open('guardian')
    const reads = () => calls('get_my_guardian_links').length
    let before = reads()
    await act(async () => { jest.advanceTimersByTime(30000) })
    expect(reads()).toBe(before + 1)
    await view.unmount()
    before = reads()
    await act(async () => { jest.advanceTimersByTime(120000) })
    expect(reads()).toBe(before)
    jest.useRealTimers()
  })

  test('no poll without a code', async () => {
    jest.useFakeTimers()
    await open('guardian')
    const before = calls('get_my_guardian_links').length
    await act(async () => { jest.advanceTimersByTime(120000) })
    expect(calls('get_my_guardian_links')).toHaveLength(before)
    jest.useRealTimers()
  })

  test('another account: the first account’s code is gone', async () => {
    links(link('code', { code: '482913', expires_at: soon }))
    const { p, view } = await open('guardian')
    answers.get_my_guardian_links = () => new Promise(() => {})
    await view.rerender(<DrawScreen {...p} session={{ user: { id: 'u2' } }} />)
    expect(screen.queryByText('482 913')).toBeNull()
  })
})

describe('guardian link against what the server says about the account', () => {
  const eligibility = value => ({ get_draw_status: { data: [status({ eligibility: value })] } })

  test.each(['needs_guardian', 'needs_birthdate_or_guardian'])('%s: a waiting question wins over the old link', async value => {
    serve(eligibility(value))
    links(link('guardian', { other_name: 'Old' }), link('waiting', { other_name: 'New', expires_at: soon }))
    await open('guardian')
    expect(screen.getByText(filled('drawAskName', { name: 'New' }))).toBeTruthy()
    gone('drawLinkedHead')
  })

  test.each(['needs_guardian', 'needs_birthdate_or_guardian'])('%s: a listed guardian who no longer qualifies earns nothing', async value => {
    serve(eligibility(value))
    links(link('guardian'))
    answers.end_guardian_link = () => { links(); return { data: null } }
    await open('guardian')
    shown('drawErrGuardianNotEligible')
    gone('drawLinkedBody')
    gone('drawLinkedHead')
    await press('drawRemove')
    await fireEvent.press(screen.getAllByText(text('drawRemove')).at(-1))
    shown('drawAddNewGuardian')
  })

  test.each([['no prize this week', { get_draw_status: { data: [] } }], ['age_check', eligibility('age_check')]])(
    '%s: still shown as linked', async (_, over) => {
      serve(over)
      links(link('guardian'))
      await open('guardian')
      shown('drawLinkedHead')
      gone('drawErrGuardianNotEligible')
    })

  test('right after yes, the old status never calls the new guardian ineligible', async () => {
    let finish
    links(link('waiting', { expires_at: soon }))
    await open('guardian')
    answers.confirm_guardian = () => {
      links(link('guardian'))
      answers.get_draw_status = () => new Promise(r => { finish = r })
      return { data: { ok: true, linked: true } }
    }
    await press('drawYes')
    await act(async () => {})
    gone('drawErrGuardianNotEligible')
    await act(async () => finish({ data: [status({ eligibility: 'ok_guardian' })] }))
    shown('drawLinkedHead')
    gone('drawErrGuardianNotEligible')
  })
})

test('an answered question forgets the old code: no “expired” a day later', async () => {
  jest.useFakeTimers()
  links(link('code', { code: '482913', expires_at: soon }))
  await open('guardian')
  links(link('waiting', { expires_at: soon }))
  await act(async () => { jest.advanceTimersByTime(30000) })
  answers.confirm_guardian = () => { links(); return { data: { ok: true, linked: false } } }
  await press('drawNo')
  await act(async () => { jest.setSystemTime(Date.now() + 25 * 3600e3); jest.advanceTimersByTime(30000) })
  gone('drawCodeExpired')
  shown('drawGetCode')
  jest.useRealTimers()
})

describe('the adult’s waiting message ends with the request', () => {
  const claim = async after => {
    answers.claim_guardian_code = () => { after(); return { data: { ok: true, child_initial: 'Q' } } }
    await open('teen')
    await fireEvent.changeText(screen.getByLabelText(text('drawCodeLabel')), '482913')
    await fireEvent.press(screen.getByRole('checkbox'))
    await fireEvent.press(screen.getByRole('button', { name: text('drawApprove') }))
  }
  const waiting = () => screen.queryByText(filled('drawTeenWaiting', { name: 'Q…' }))

  test('the teen answers: the links and the entry form come back', async () => {
    jest.useFakeTimers()
    await claim(() => links(link('claimed', { other_name: 'Q', expires_at: soon })))
    expect(waiting()).toBeTruthy()
    links(link('teen'))
    await act(async () => { jest.advanceTimersByTime(30000) })
    expect(waiting()).toBeNull()
    expect(screen.getByLabelText(text('drawCodeLabel')).props.value).toBe('')
    shown('drawMyLinks')
    jest.useRealTimers()
  })

  test('refused or expired: the form comes back', async () => {
    jest.useFakeTimers()
    await claim(() => links(link('claimed', { other_name: 'Q', expires_at: soon })))
    links()
    await act(async () => { jest.advanceTimersByTime(30000) })
    expect(waiting()).toBeNull()
    expect(screen.getByLabelText(text('drawCodeLabel'))).toBeTruthy()
    jest.useRealTimers()
  })

  test('a failed read after the claim keeps the message', async () => {
    await claim(() => { answers.get_my_guardian_links = refuse('boom', 0) })
    expect(waiting()).toBeTruthy()
  })

  test('a failed later read keeps it too', async () => {
    jest.useFakeTimers()
    await claim(() => links(link('claimed', { other_name: 'Q', expires_at: soon })))
    answers.get_my_guardian_links = refuse('boom', 0)
    await act(async () => { jest.advanceTimersByTime(30000) })
    expect(waiting()).toBeTruthy()
    jest.useRealTimers()
  })
})

describe('a child winner and the guardian who collects', () => {
  const child = (over = {}) => ({ get_my_prize: { data: [prize({ role: 'child', code: null, ...over })] } })

  test('no guardian: says so and leads to adding one', async () => {
    serve(child())
    await open('prize')
    shown('drawChildNoGuardian')
    gone('drawChildCode')
    await press('drawAddGuardian')
    shown('drawGetCode')
  })

  test('with a guardian: they have the code', async () => {
    serve({ ...child(), get_draw_status: { data: [status({ eligibility: 'won_recently' })] } })
    links(link('guardian'))
    await open('prize')
    shown('drawChildCode')
    gone('drawChildNoGuardian')
    gone('drawAddGuardian')
  })

  test.each(['needs_guardian', 'needs_birthdate_or_guardian'])('%s with a listed guardian: says why, and leads to the link', async eligibility => {
    serve({ ...child(), get_draw_status: { data: [status({ eligibility })] } })
    links(link('guardian'))
    await open('prize')
    shown('drawGuardianUnfit')
    gone('drawChildNoGuardian')
    gone('drawChildCode')
    gone('drawAddGuardian')
    await press('drawChangeGuardian')
    shown('drawGuardianUnfit')
  })

  test.each([
    ['unreadable', refuse('boom', 0)], ['no prize this week', { data: [] }],
  ])('status %s: a listed guardian is never called unfit', async (_, answer) => {
    serve({ ...child(), get_draw_status: answer })
    links(link('guardian'))
    await open('prize')
    shown('drawChildCode')
    gone('drawChildNoGuardian')
  })

  test('links unreadable: nothing is claimed about a missing guardian', async () => {
    serve({ ...child(), get_my_guardian_links: refuse('boom', 0) })
    await open('prize')
    shown('drawChildCode')
    gone('drawChildNoGuardian')
  })

  test.each(['used', 'expired'])('%s: nobody will collect', async state => {
    for (const rows of [[], [link('guardian')]]) {
      serve(child({ state }))
      links(...rows)
      const { view } = await open('prize')
      gone('drawChildCode')
      gone('drawChildNoGuardian')
      await view.unmount()
    }
  })
})

test('no new string assumes a gender where a neutral wording is easy', () => {
  expect(t('drawGuardConsent', 'Russian')).toBe('Я опекун этого пользователя. Я даю согласие на участие ребёнка в розыгрыше и принимаю официальные правила.')
  expect(t('drawAgreeWin', 'French')).toMatch(/^Si votre enfant gagne/)
  expect(t('drawGuardConsent', 'French')).not.toMatch(/cet utilisateur/)
  expect(t('drawGuardConsent', 'Spanish')).not.toMatch(/este usuario/)
  for (const key of ['drawHaveChildCode', 'drawTeenSub', 'drawTeenWaitingNoName', 'drawChildAccount']) {
    expect(t(key, 'Spanish')).toMatch(/hijo o hija/)
  }
})

describe('guardian, the adult side', () => {
  const input = () => screen.getByLabelText(text('drawCodeLabel'))
  const box = () => screen.getByRole('checkbox')
  const approve = () => screen.getByRole('button', { name: text('drawApprove') })
  const ready = async (value = '482913') => {
    await fireEvent.changeText(input(), value)
    await fireEvent.press(box())
  }

  test('approve needs six digits and an unticked box ticked', async () => {
    await open('teen')
    expect(box().props.accessibilityState.checked).toBe(false)
    expect(approve().props.accessibilityState.disabled).toBe(true)
    await fireEvent.changeText(input(), '482913')
    expect(approve().props.accessibilityState.disabled).toBe(true)
    await fireEvent.press(box())
    expect(approve().props.accessibilityState.disabled).toBe(false)
    expect(calls('claim_guardian_code')).toHaveLength(0)
  })

  test.each([['482 913', '482913'], ['٤٨٢٩١٣', '482913'], ['۴۸۲۹۱۳', '482913'], ['48-29-13-77', '482913']])(
    'typed or pasted %s', async (typed, digits) => {
      await open('teen')
      await fireEvent.changeText(input(), typed)
      expect(input().props.value).toBe(digits)
    })

  test('a lost answer after an accepted claim shows the waiting state, not the error', async () => {
    answers.claim_guardian_code = () => {
      links(link('claimed', { other_name: 'Q', expires_at: soon }))
      return refuse('', 0)
    }
    await open('teen')
    await ready()
    await fireEvent.press(approve())
    await act(async () => {})
    expect(screen.getByText(filled('drawTeenWaiting', { name: 'Q…' }))).toBeTruthy()
    gone('drawErrNetwork')
  })

  test.each([
    ['a wrong code', { data: { ok: false, code: 'INVALID' } }, 'drawErrInvalid'],
    ['a lost answer', refuse('', 0), 'drawErrNetwork'],
  ])('the links could not be read first, then %s: an older claim is not taken for this one', async (_, answer, message) => {
    answers.get_my_guardian_links = refuse('', 0)
    answers.claim_guardian_code = () => { links(link('claimed', { other_name: 'Q', expires_at: soon })); return answer }
    await open('teen')
    await ready()
    await fireEvent.press(approve())
    await act(async () => {})
    shown(message)
    expect(screen.queryByText(filled('drawTeenWaiting', { name: 'Q…' }))).toBeNull()
    expect(input().props.value).toBe('482913')
  })

  test('a clear no is never read as an accepted claim, even with a new waiting link', async () => {
    answers.claim_guardian_code = () => { links(link('claimed', { other_name: 'Q', expires_at: soon })); return { data: { ok: false, code: 'INVALID' } } }
    await open('teen')
    await ready()
    await fireEvent.press(approve())
    await act(async () => {})
    shown('drawErrInvalid')
    expect(screen.queryByText(filled('drawTeenWaiting', { name: 'Q…' }))).toBeNull()
  })

  test('sends once with the consent version, then waits for the child', async () => {
    let finish
    answers.claim_guardian_code = () => new Promise(r => { finish = r })
    await open('teen')
    await ready()
    await fireEvent.press(approve())
    await fireEvent.press(approve())
    expect(calls('claim_guardian_code')).toHaveLength(1)
    expect(calls('claim_guardian_code')[0][1]).toEqual({ p_code: '482913', p_consent_version: DRAW_CONSENT_VERSION })
    links(link('claimed', { other_name: 'Q', expires_at: soon }))
    await act(async () => finish({ data: { ok: true, child_initial: 'Q' } }))
    expect(screen.getByText(filled('drawTeenWaiting', { name: 'Q…' }))).toBeTruthy()
    expect(screen.getByText(/this request expires by itself/)).toBeTruthy()
    gone('drawRemove')
  })

  test('no initial: the sentence without a name', async () => {
    answers.claim_guardian_code = () => { links(link('claimed', { other_name: '', expires_at: soon })); return { data: { ok: true, child_initial: '' } } }
    await open('teen')
    await ready()
    await fireEvent.press(approve())
    expect(screen.getByRole('header', { name: text('drawTeenWaitingNoName') })).toBeTruthy()
  })

  test.each([
    ['INVALID', { data: { ok: false, code: 'INVALID' } }, text('drawErrInvalid')],
    ['TOO_MANY', { data: { ok: false, code: 'TOO_MANY' } }, text('drawErrTooManyTries')],
    ['BIRTHDATE_NEEDED', refuse('BIRTHDATE_NEEDED'), text('drawErrBirthDate')],
    ['ADULT_ONLY', refuse('ADULT_ONLY'), text('drawErrAdultOnly')],
    ['AGE_CHECK', refuse('AGE_CHECK'), text('drawErrAgeCheck')],
    ['CHILD_LIMIT', refuse('CHILD_LIMIT'), 'You can be guardian of up to 3 children. A removed link still counts for 30 days.'],
    ['CONSENT_NEEDED', refuse('CONSENT_NEEDED'), text('drawErrUpdateApp')],
    ['PART_OFF', refuse('PART_OFF'), text('drawOffGuardian')],
    ['NETWORK', refuse('', 0), text('drawErrNetwork')],
  ])('claim refused %s: said, cleared by typing', async (_, answer, message) => {
    answers.claim_guardian_code = answer
    await open('teen')
    await ready()
    await fireEvent.press(approve())
    expect(screen.getByText(message)).toBeTruthy()
    await fireEvent.changeText(input(), '48291')
    expect(screen.queryByText(message)).toBeNull()
  })

  test('the birth date and write-to-us actions come with their refusals only', async () => {
    answers.claim_guardian_code = refuse('BIRTHDATE_NEEDED')
    const { p } = await open('teen')
    gone('drawAddBirthDate')
    await ready()
    await fireEvent.press(approve())
    await press('drawAddBirthDate')
    expect(p.onAddBirthDate).toHaveBeenCalled()
    gone('drawWriteUs')
  })

  test('the typed code survives reading the rules; rules go back to the code', async () => {
    const { p } = await open('teen')
    await fireEvent.changeText(input(), '4829')
    await press('drawRules')
    shown('drawRuleStores')
    await press('privacyPolicy')
    expect(p.onOpenPrivacy).toHaveBeenCalledWith('teen')
    await act(async () => { p.backRef.current() })
    expect(input().props.value).toBe('4829')
  })

  test('back from the privacy page: rules still return to the code', async () => {
    const { p } = await open('rules', { from: 'teen' })
    await act(async () => { p.backRef.current() })
    expect(input()).toBeTruthy()
  })

  test('remove a child link, by its id', async () => {
    links(link('teen', { link_id: 'L9' }))
    answers.end_guardian_link = () => { links(); return { data: null } }
    await open('teen')
    await press('drawRemove')
    shown('drawRemoveAdultBody')
    await fireEvent.press(screen.getAllByText(text('drawRemove')).at(-1))
    expect(calls('end_guardian_link')[0][1]).toEqual({ p_link: 'L9' })
    gone('drawMyLinks')
  })

  test('a link with no id can never be removed (null would remove the adult’s own guardian)', async () => {
    links(link('teen', { link_id: null }))
    await open('teen')
    shown('drawMyLinks')
    gone('drawRemove')
  })

  test('main offers the child’s code to an adult, and not to a linked teen', async () => {
    serve({ get_draw_status: { data: [status({ eligibility: 'ok_self' })] } })
    await open('main', { birthDate: ADULT })
    await press('drawHaveChildCode')
    expect(input()).toBeTruthy()
  })

  test('main holds the child’s code back until the birth date is read', async () => {
    serve({ get_draw_status: { data: [status({ eligibility: 'ok_self' })] } })
    await open('main', { birthDate: undefined })
    gone('drawHaveChildCode')
  })

  test('main never offers the child’s code to a birth date under 18', async () => {
    serve({ get_draw_status: { data: [status({ eligibility: 'not_joined' })] } })
    await open('main', { birthDate: MINOR })
    gone('drawHaveChildCode')
  })

  test('no birth date: asked for it first, before any code can be typed', async () => {
    const { p } = await open('teen', { birthDate: null })
    shown('drawErrBirthDate')
    expect(screen.queryByLabelText(text('drawCodeLabel'))).toBeNull()
    gone('drawApprove')
    await press('drawAddBirthDate')
    expect(p.onAddBirthDate).toHaveBeenCalledTimes(1)
  })

  test('an adult birth date: straight to the code', async () => {
    await open('teen', { birthDate: ADULT })
    expect(input()).toBeTruthy()
    gone('drawAddBirthDate')
  })

  test('under 18: no code form, told why', async () => {
    await open('teen', { birthDate: MINOR })
    shown('drawErrAdultOnly')
    expect(screen.queryByLabelText(text('drawCodeLabel'))).toBeNull()
  })

  test('under 18 with a child linked: only the link', async () => {
    links(link('teen', { link_id: 'L9' }))
    await open('teen', { birthDate: MINOR })
    shown('drawMyLinks')
    shown('drawRemove')
    gone('drawErrAdultOnly')
    gone('drawTeenTitle')
    expect(screen.queryByLabelText(text('drawCodeLabel'))).toBeNull()
  })

  test('under 18, the links not read: waiting, then unavailable, never an empty page', async () => {
    serve({ get_my_guardian_links: refuse('PGRST202') })
    answers.get_my_guardian_links.error.code = 'PGRST202'
    await open('teen', { birthDate: MINOR })
    shown('drawUnavailable')
    gone('drawErrAdultOnly')
  })

  test('ok_guardian: no child code, a way to the guardian link instead', async () => {
    serve({ get_draw_status: { data: [status({ eligibility: 'ok_guardian' })] } })
    links(link('guardian'))
    await open('main')
    gone('drawHaveChildCode')
    await press('drawGuardianTitle')
    shown('drawLinkedHead')
  })

  test('no prize this week: a link can still be reached', async () => {
    serve({ get_draw_status: { data: [] } })
    links(link('teen'))
    await open('main')
    shown('drawNoPrizeWeek')
    await press('drawMyLinks')
    shown('drawRemove')
  })

  test('a waiting question opens itself once from a draw push', async () => {
    links(link('waiting', { expires_at: soon }))
    const { p } = await open('main')
    shown('drawAskSafe')
    await act(async () => { p.backRef.current() })
    gone('drawAskSafe')
    shown('drawRowGuardianAsk')
  })
})

describe('prize', () => {
  const win = (...rows) => { answers.get_my_prize = { data: rows } }

  test('winner: code spelled out, counter line, last day in Cyprus, seen once', async () => {
    win(prize({ expires_at: '2099-01-24T23:00:00Z' }))
    await open('prize')
    shown('drawWon')
    expect(screen.getByText('K7M4-2QXD')).toBeTruthy()
    expect(screen.getByLabelText('K 7 M 4 2 Q X D')).toBeTruthy()
    shown('drawShowCode')
    expect(screen.getByText(filled('drawLastDay', { date: '25 January' }))).toBeTruthy()
    expect(calls('mark_draw_prize_seen').map(c => c[1])).toEqual([{ p_week_id: 'w1' }])
  })

  test('guardian: neutral heading, you collect, the code, no name', async () => {
    links(link('teen'))
    win(prize({ role: 'guardian' }))
    await open('prize')
    shown('drawWonChild')
    shown('drawYouCollect')
    expect(screen.getByText('K7M4-2QXD')).toBeTruthy()
    expect(screen.queryByText(/Zed/)).toBeNull()
    // No child_name in the answer: no line at all.
    gone('drawChildAccount')
  })

  test('guardian, a child with no name: the same words as the guardian’s list', async () => {
    win(prize({ role: 'guardian', child_name: '' }))
    await open('prize')
    shown('drawChildAccount')
  })

  test('two guardian prizes: each card carries its own child’s name, under the heading, uncut', async () => {
    win(prize({ role: 'guardian', child_name: 'Invented Child One' }), prize({ week_id: 'w2', role: 'guardian', code: 'ABCD2345', child_name: 'Invented Child Two' }))
    await open('prize')
    const tree = JSON.stringify(screen.toJSON())
    const order = [text('drawWonChild'), 'Invented Child One', text('drawYouCollect'), 'K7M4-2QXD', text('drawWonChild'), 'Invented Child Two', text('drawYouCollect'), 'ABCD-2345']
    let from = 0
    for (const part of order) {
      const at = tree.indexOf(JSON.stringify(part), from)
      expect([part, at >= from]).toEqual([part, true])
      from = at + 1
    }
    for (const name of ['Invented Child One', 'Invented Child Two']) {
      expect(screen.getAllByText(name)).toHaveLength(1)
      expect(screen.getByText(name).props.numberOfLines).toBeUndefined()
      expect(screen.getByText(name).props.maxFontSizeMultiplier).toBeUndefined()
    }
  })

  // Past the loader, which already drops it: the view alone must not name anyone on these cards.
  test.each(['child', 'winner'])('%s: no name, even with one in the answer', async role => {
    const util = require('../utils/checkinDraw')
    const spy = jest.spyOn(util, 'loadMyPrizes').mockResolvedValue({ ok: true, prizes: [prize({ role, child_name: 'Invented Child One' }), prize({ week_id: 'w2', role, child_name: '' })] })
    await render(<PrizeView session={me} lang={EN} />)
    await act(async () => {})
    expect(screen.getAllByText(text('drawWon'))).toHaveLength(2)
    expect(screen.queryByText('Invented Child One')).toBeNull()
    gone('drawChildAccount')
    spy.mockRestore()
  })

  test('child: no code, even when the server sends one', async () => {
    answers.get_draw_status = { data: [status({ eligibility: 'won_recently' })] }
    win(prize({ role: 'child' }))
    links(link('guardian'))
    await open('prize')
    shown('drawChildCode')
    expect(screen.queryByText(/K7M4/)).toBeNull()
    expect(screen.queryByLabelText('K 7 M 4 2 Q X D')).toBeNull()
  })

  // Past the loader, which already drops it: the view alone must not draw a code for a child.
  test('child, straight to the view with a code in the answer', async () => {
    const util = require('../utils/checkinDraw')
    const spy = jest.spyOn(util, 'loadMyPrizes').mockResolvedValue({ ok: true, prizes: [prize({ role: 'child' })] })
    await render(<PrizeView session={me} lang={EN} />)
    await act(async () => {})
    shown('drawChildCode')
    expect(screen.queryByText(/K7M4/)).toBeNull()
    spy.mockRestore()
  })

  test.each([['used', 'drawCodeUsed'], ['expired', 'drawCodeOver']])('%s: struck through and said in words', async (state, key) => {
    win(prize({ state }))
    await open('prize')
    shown(key)
    expect(screen.getByText('K7M4-2QXD').props.style).toEqual(expect.arrayContaining([expect.objectContaining({ textDecorationLine: 'line-through' })]))
    gone('drawShowCode')
    if (state === 'expired') shown('drawProblem')
  })

  test('active first, the rest in the server’s order', async () => {
    win(prize({ week_id: 'a', state: 'used', prize: 'First' }), prize({ week_id: 'b', state: 'expired', prize: 'Second' }), prize({ week_id: 'c', prize: 'Third' }))
    await open('prize')
    expect(screen.getAllByText(/^(First|Second|Third)$/).map(n => n.props.children)).toEqual(['Third', 'First', 'Second'])
  })

  test('none, unreadable, loading', async () => {
    await open('prize')
    shown('drawNoPrize')
  })

  test('unreadable: retry', async () => {
    answers.get_my_prize = refuse('boom', 0)
    await open('prize')
    shown('drawLoadError')
    gone('drawNoPrize')
    win(prize())
    await press('uiRetry')
    shown('drawWon')
  })

  test('works with no prize status this week', async () => {
    serve({ get_draw_status: { data: [] }, get_my_prize: { data: [prize()] } })
    await open('prize')
    shown('drawWon')
  })

  test('a draw push lands on main: the unseen prize opens itself, back returns, it does not reopen', async () => {
    win(prize())
    const fire = []
    const spy = jest.spyOn(AppState, 'addEventListener').mockImplementation((_, fn) => { fire.push(fn); return { remove: jest.fn() } })
    const { p } = await open('main')
    shown('drawWon')
    await act(async () => { p.backRef.current() })
    gone('drawWon')
    shown('drawSeePrize')
    const before = calls('get_my_prize').length
    await act(async () => { fire.forEach(fn => fn('active')) })
    expect(calls('get_my_prize').length).toBeGreaterThan(before)
    gone('drawWon')
    spy.mockRestore()
  })

  test('a seen live prize does not jump; a button leads to it', async () => {
    win(prize({ seen: true }))
    await open('main')
    gone('drawWon')
    await press('drawSeePrize')
    shown('drawWon')
  })

  test('a child who has seen it: no pointer', async () => {
    win(prize({ role: 'child', seen: true, code: null }))
    await open('main')
    gone('drawSeePrize')
  })
})

test('rules: a partner name with $ signs is shown as it is', async () => {
  const name = 'A$$B $& C'
  answers.get_draw_status = { data: [status({ partner_name: name })] }
  await open('rules')
  expect(screen.getByText(text('drawFromPartner').replace('{partner}', () => name))).toBeTruthy()
})

describe('guardian_ready: the server says whether a guardian can see the prize', () => {
  const child = over => ({ get_my_prize: { data: [prize({ role: 'child', code: null, ...over })] } })
  const won = { get_draw_status: { data: [status({ eligibility: 'won_recently' })] } }

  test('false with a listed guardian: never said to have the code, and the guardian view does not call them linked', async () => {
    serve({ ...child({ guardian_ready: false }), ...won })
    links(link('guardian'))
    await open('prize')
    shown('drawGuardianUnfit')
    gone('drawChildNoGuardian')
    gone('drawChildCode')
    gone('drawAddGuardian')
    await press('drawChangeGuardian')
    shown('drawGuardianUnfit')
    gone('drawLinkedHead')
    gone('drawLinkedBody')
  })

  test('false while the links cannot be read: still says so', async () => {
    serve({ ...child({ guardian_ready: false }), ...won, get_my_guardian_links: refuse('boom', 0) })
    await open('prize')
    shown('drawChildNoGuardian')
    gone('drawChildCode')
  })

  test('true wins over the links', async () => {
    serve({ ...child({ guardian_ready: true }), ...won })
    await open('prize')
    shown('drawChildCode')
    gone('drawChildNoGuardian')
    gone('drawAddGuardian')
  })

  test('a winner who links a guardian hears about the prize, not about tickets they will not earn', async () => {
    serve({ ...child({ guardian_ready: true }), ...won })
    links(link('guardian'))
    await open('guardian')
    shown('drawLinkedHead')
    shown('drawChildCode')
    gone('drawLinkedBody')
  })

  test('a winner who removes their guardian is told what a new one is for', async () => {
    serve({ ...child({ guardian_ready: false }), ...won })
    links(link('guardian'))
    answers.end_guardian_link = () => { links(); return { data: null } }
    await open('guardian')
    await press('drawRemove')
    asks(null, filled('drawRemoveWinner', { name: 'Zed', date: '25 January' }))
    gone('drawRemoveTeenBody')
    await fireEvent.press(screen.getAllByText(text('drawRemove')).at(-1))
    shown('drawEndedHead')
    shown('drawChildNoGuardian')
    gone('drawEndedBody')
  })

  test('a recent winner whose prize is settled is promised no tickets, linked or not', async () => {
    serve({ ...child({ state: 'used', guardian_ready: null }), ...won })
    links(link('guardian'))
    answers.end_guardian_link = () => { links(); return { data: null } }
    await open('guardian')
    shown('drawLinkedHead')
    for (const key of ['drawLinkedBody', 'drawChildCode']) gone(key)
    await press('drawRemove')
    await fireEvent.press(screen.getAllByText(text('drawRemove')).at(-1))
    shown('drawEndedHead')
    for (const key of ['drawEndedBody', 'drawChildNoGuardian']) gone(key)
  })

  test.each([
    ['no prize this week', { data: [] }],
    ['a failed status read', refuse('boom', 0)],
  ])('%s: nobody is promised tickets, since a winner may still be resting', async (_, answer) => {
    serve({ ...child({ state: 'used', guardian_ready: null }), get_draw_status: answer })
    links(link('guardian'))
    answers.end_guardian_link = () => { links(); return { data: null } }
    await open('guardian')
    shown('drawLinkedHead')
    gone('drawLinkedBody')
    await press('drawRemove')
    await fireEvent.press(screen.getAllByText(text('drawRemove')).at(-1))
    shown('drawEndedHead')
    gone('drawEndedBody')
  })

  test('everyone else still reads about tickets', async () => {
    serve({ get_draw_status: { data: [status({ eligibility: 'ok_guardian' })] } })
    links(link('guardian'))
    answers.end_guardian_link = () => { links(); return { data: null } }
    await open('guardian')
    shown('drawLinkedBody')
    await press('drawRemove')
    await fireEvent.press(screen.getAllByText(text('drawRemove')).at(-1))
    shown('drawEndedBody')
  })

  test('each prize decides for itself', async () => {
    serve({ get_my_prize: { data: [
      prize({ role: 'child', code: null, guardian_ready: true }),
      prize({ week_id: 'w2', role: 'child', code: null, guardian_ready: false }),
    ] }, ...won })
    links(link('guardian'))
    await open('prize')
    expect(screen.getAllByText(text('drawChildCode'))).toHaveLength(1)
    expect(screen.getAllByText(text('drawGuardianUnfit'))).toHaveLength(1)
  })

  test.each([['absent', {}], ['null', { guardian_ready: null }]])('%s: the links decide, as before', async (_, over) => {
    serve({ ...child(over), ...won })
    links(link('guardian'))
    await open('prize')
    shown('drawChildCode')
    gone('drawChildNoGuardian')
  })
})

describe('the draw switched off on the server', () => {
  const offReads = {
    get_draw_status: { data: [] }, get_my_checkin_parts: { data: [{ draw: false }] }, get_draw_rules: { data: null },
  }
  const removeButton = () => screen.getByText(text('drawRemove'))
  const nothingElse = () => {
    for (const key of ['drawGetCode', 'drawNewCode', 'drawAddNewGuardian', 'drawAddGuardian', 'drawLinkedHead', 'drawLinkedBody',
      'drawFindPlace', 'drawApprove', 'drawCodeLabel', 'drawRules', 'drawSeePrize', 'drawJoin', 'drawYes', 'drawNoPrize']) gone(key)
  }

  test.each(['main', 'guardian', 'prize', 'rules'])('%s with my guardian: the link and how to end it, nothing else', async view => {
    serve(offReads)
    links(link('guardian'))
    const { p } = await open(view)
    expect(screen.getByText('Zed')).toBeTruthy()
    expect(removeButton()).toBeTruthy()
    nothingElse()
    await fireEvent.press(screen.getByLabelText('Back'))
    expect(p.onBack).toHaveBeenCalled()
    expect(p.backRef.current()).toBe(false)
  })

  test('my guardian: confirm, end, then nothing is left', async () => {
    serve({ ...offReads, end_guardian_link: () => { links(); return { data: null } } })
    links(link('guardian'))
    await open('main')
    await press('drawRemove')
    asks('Zed', text('drawOffTeen'))
    const buttons = screen.getAllByText(text('drawRemove'))
    await fireEvent.press(buttons[buttons.length - 1])
    await act(async () => {})
    expect(calls('end_guardian_link')).toEqual([['end_guardian_link', { p_link: 'l1' }]])
    shown('drawUnavailable')
    gone('drawRemove')
    gone('drawGetCode')
  })

  test('the teen I guard: listed, ended by its link id, invites are not shown', async () => {
    serve({ ...offReads, end_guardian_link: () => { links(); return { data: null } } })
    links(link('teen', { link_id: 'l9' }), link('claimed', { other_name: 'Q', link_id: null }), link('code', { code: '482913' }), link('waiting', { other_name: 'W' }))
    await open('main')
    shown('drawMyLinks')
    expect(screen.getByText('Zed')).toBeTruthy()
    expect(screen.queryByText(/^Q…?$|482|^W…?$/)).toBeNull()
    nothingElse()
    await press('drawRemove')
    asks('Zed', text('drawOffGuardian'))
    const buttons = screen.getAllByText(text('drawRemove'))
    await fireEvent.press(buttons[buttons.length - 1])
    await act(async () => {})
    expect(calls('end_guardian_link')).toEqual([['end_guardian_link', { p_link: 'l9' }]])
    shown('drawUnavailable')
  })

  test('two children: each button and the question say whose link it is', async () => {
    serve(offReads)
    links(link('teen', { link_id: 'l1', other_name: 'Ada' }), link('teen', { link_id: 'l2', other_name: 'Bo' }))
    await open('main')
    expect(screen.getByLabelText(`${text('drawRemove')}, Ada`)).toBeTruthy()
    await fireEvent.press(screen.getByLabelText(`${text('drawRemove')}, Bo`))
    asks('Bo', text('drawRemoveAnyPrize'))
  })

  test('ended, but the list cannot be read again: the ended one is gone, the other stays', async () => {
    serve({ ...offReads, end_guardian_link: () => { answers.get_my_guardian_links = refuse('boom', 0); return { data: null } } })
    links(link('teen', { link_id: 'l1', other_name: 'Ada' }), link('teen', { link_id: 'l2', other_name: 'Bo' }))
    await open('main')
    await fireEvent.press(screen.getByLabelText(`${text('drawRemove')}, Bo`))
    await fireEvent.press(screen.getAllByText(text('drawRemove')).at(-1))
    await act(async () => {})
    expect(screen.getByText('Ada')).toBeTruthy()
    expect(screen.queryByText('Bo')).toBeNull()
  })

  test('cancel while a removal is under way: the question stays until the answer', async () => {
    let finish
    serve({ ...offReads, end_guardian_link: () => new Promise(r => { finish = r }) })
    links(link('guardian'))
    await open('main')
    await press('drawRemove')
    await fireEvent.press(screen.getAllByText(text('drawRemove')).at(-1))
    await press('cancel')
    shown('drawRemoveTitle')
    await act(async () => finish(refuse('boom', 0)))
    shown('drawErrNetwork')
    await press('cancel')
    gone('drawRemoveTitle')
  })

  test.each([['nothing linked', { data: [] }], ['links unreadable', refuse('boom', 0)]])('%s: one press back leaves', async (_, answer) => {
    serve({ ...offReads, get_my_guardian_links: answer })
    const { p } = await open('guardian')
    gone('drawGuardianTitle')
    await fireEvent.press(screen.getByLabelText('Back'))
    expect(p.onBack).toHaveBeenCalled()
  })

  test('a failed removal keeps the link and says so', async () => {
    serve({ ...offReads, end_guardian_link: refuse('boom', 0) })
    links(link('guardian'))
    await open('main')
    await press('drawRemove')
    const buttons = screen.getAllByText(text('drawRemove'))
    await fireEvent.press(buttons[buttons.length - 1])
    await act(async () => {})
    shown('drawErrNetwork')
    expect(screen.getByLabelText(`${text('drawRemove')}, Zed`)).toBeTruthy()
    shown('drawUnavailable')
  })

  test.each([
    ['no link', { data: [] }],
    ['an invite only', { data: [link('code', { code: '482913' })] }],
  ])('%s: as before', async (_, answer) => {
    serve({ ...offReads, get_my_guardian_links: answer })
    await open('main')
    shown('drawUnavailable')
    gone('drawRemove')
    gone('drawLoadError')
  })

  test('links unreadable: retry, not a claim that there is nothing', async () => {
    serve({ ...offReads, get_my_guardian_links: refuse('boom', 0) })
    await open('main')
    shown('drawLoadError')
    gone('drawUnavailable')
    links(link('guardian'))
    await press('uiRetry')
    await act(async () => {})
    expect(screen.getByText('Zed')).toBeTruthy()
  })

  test('a guest: unavailable, never an error', async () => {
    serve(offReads)
    await open('main', { session: { user: { id: 'g1', is_anonymous: true } } })
    shown('drawUnavailable')
    gone('drawLoadError')
    expect(calls('get_my_guardian_links')).toHaveLength(0)
  })
})

const offParts = { get_my_checkin_parts: { data: [{ draw: false }] } }
const offAll = { ...offParts, get_draw_status: { data: [] }, get_draw_rules: { data: null } }
const asChild = (over = {}) => ({ get_my_prize: { data: [prize({ role: 'child', code: null, ...over })] } })
const asGuardian = (over = {}) => ({ get_my_prize: { data: [prize({ role: 'guardian', ...over })] } })
const won = { get_draw_status: { data: [status({ eligibility: 'won_recently' })] } }
const fine = { get_draw_status: { data: [status({ eligibility: 'ok_guardian' })] } }

describe('the remove question says what ending the link costs', () => {
  const ask = async () => press('drawRemove')

  test('a child with an open prize: the guardian loses the code, with the last day', async () => {
    serve({ ...asChild(), ...won })
    links(link('guardian'))
    await open('guardian')
    await ask()
    asks(null, filled('drawRemoveWinner', { name: 'Zed', date: '25 January' }))
  })

  test('the same with no name, and with the draw off', async () => {
    serve({ ...asChild(), ...offAll })
    links(link('guardian', { other_name: '' }))
    await open('main')
    await ask()
    asks(null, filled('drawRemoveWinner', { name: text('drawGuardianName'), date: '25 January' }))
  })

  test.each([
    ['a past winner with no open prize', { ...won }, 'drawNeedGuardian'],
    ['a settled prize', { ...asChild({ state: 'used' }), ...won }, 'drawNeedGuardian'],
    ['anyone else', { ...fine }, 'drawRemoveTeenBody'],
  ])('%s: named', async (_, over, key) => {
    serve(over)
    links(link('guardian'))
    await open('guardian')
    await ask()
    asks('Zed', text(key))
  })

  test.each([['on', {}, 'teen'], ['off', offAll, 'main']])('draw %s: one child whose open prize I see: named in the sentence', async (_, off, view) => {
    serve({ ...off, ...asGuardian() })
    links(link('teen'))
    await open(view)
    await ask()
    asks(null, filled('drawRemoveGuardian', { name: 'Zed', date: '25 January' }))
  })

  test('the normal adult screen names the account too', async () => {
    links(link('teen'))
    await open('teen')
    await ask()
    asks('Zed', text('drawRemoveAdultBody'))
  })

  test.each([['on', {}, 'teen'], ['off', offAll, 'main']])('draw %s: two children: "if this account won"', async (_, off, view) => {
    serve({ ...off, ...asGuardian() })
    links(link('teen', { link_id: 'l1', other_name: 'Ada' }), link('teen', { link_id: 'l2', other_name: 'Bo' }))
    await open(view)
    await fireEvent.press(screen.getAllByText(text('drawRemove'))[1])
    asks('Bo', text('drawRemoveAnyPrize'))
  })
})

describe('ending a link', () => {
  const cases = [
    ['my guardian', 'guardian', link('guardian'), {}],
    ['a teen I guard', 'teen', link('teen'), {}],
    ['draw off', 'main', link('guardian'), offAll],
  ]
  const cancel = () => screen.getByRole('button', { name: text('cancel'), disabled: true })

  afterEach(() => jest.useRealTimers())

  test('names the link it shows', async () => {
    answers.end_guardian_link = { data: null }
    links(link('guardian', { link_id: 'l7' }))
    await open('guardian')
    await press('drawRemove')
    await confirmRemove()
    expect(calls('end_guardian_link')).toEqual([['end_guardian_link', { p_link: 'l7' }]])
  })

  test.each(cases)('%s, no answer: cancel and back are held for 10 seconds, then it says so', async (_, view, row, over) => {
    serve({ ...over, end_guardian_link: () => new Promise(() => {}) })
    links(row)
    await open(view)
    jest.useFakeTimers()
    await press('drawRemove')
    await fireEvent.press(screen.getAllByText(text('drawRemove')).at(-1))
    expect(cancel()).toBeTruthy()
    await fireEvent(screen.getByTestId('confirm-dialog'), 'requestClose')
    await fireEvent.press(cancel())
    shown('drawRemoveTitle')
    await act(async () => { jest.advanceTimersByTime(9999) })
    gone('drawRemoveNoAnswer')
    await act(async () => { jest.advanceTimersByTime(2) })
    shown('drawRemoveNoAnswer')
    if (screen.queryByText(text('drawRemoveTitle'))) {
      await press('cancel')
      gone('drawRemoveTitle')
    }
  })

  test('my guardian, a failure: said inside the open question, once, and gone when it is asked again', async () => {
    serve({ end_guardian_link: refuse('boom', 0) })
    links(link('guardian'))
    await open('guardian')
    await press('drawRemove')
    await confirmRemove()
    shown('drawRemoveTitle')
    expect(screen.getAllByText(text('drawErrNetwork'))).toHaveLength(1)
    await press('cancel')
    gone('drawRemoveTitle')
    gone('drawErrNetwork')
    await press('drawRemove')
    shown('drawRemoveTitle')
    gone('drawErrNetwork')
  })

  test('my guardian, removed: "ended" from the first moment, never the first-time screen', async () => {
    let answerLinks
    serve({ end_guardian_link: () => { answers.get_my_guardian_links = () => new Promise(r => { answerLinks = r }); return { data: null } } })
    links(link('guardian'))
    await open('guardian')
    await press('drawRemove')
    await confirmRemove()
    expect(titles()).toBe(1)
    await act(async () => answerLinks({ data: [] }))
    shown('drawEndedHead')
    expect(titles()).toBe(1)
  })

  test('my guardian, removed, but the re-read fails: the old guardian does not come back', async () => {
    serve({ end_guardian_link: () => { answers.get_my_guardian_links = refuse('boom', 0); return { data: null } } })
    links(link('guardian'))
    await open('guardian')
    await press('drawRemove')
    await confirmRemove()
    shown('drawEndedHead')
    gone('drawRemove')
    expect(screen.queryByText('Zed')).toBeNull()
  })

  test('my guardian, the answer was lost but the link is gone: the question closes and says so', async () => {
    serve({ end_guardian_link: () => { links(); return refuse('boom', 0) } })
    links(link('guardian'))
    await open('guardian')
    await press('drawRemove')
    await confirmRemove()
    gone('drawRemoveTitle')
    shown('drawEndedHead')
  })

  test('the link went, the re-read hangs: the question still closes', async () => {
    serve({ end_guardian_link: () => { answers.get_my_guardian_links = () => new Promise(() => {}); return { data: null } } })
    links(link('teen'))
    await open('teen')
    jest.useFakeTimers()
    await press('drawRemove')
    await fireEvent.press(screen.getAllByText(text('drawRemove')).at(-1))
    await act(async () => { jest.advanceTimersByTime(10001) })
    gone('drawRemoveTitle')
    gone('drawRemoveNoAnswer')
  })

  test.each(cases)('%s, signed out: asks to sign in again, not to join', async (_, view, row, over) => {
    serve({ ...over, end_guardian_link: refuse('AUTH_REQUIRED') })
    links(row)
    await open(view)
    await press('drawRemove')
    await confirmRemove()
    shown('drawSignInRetry')
    gone('drawErrAuth')
  })

  test('another account signs in while a removal runs: the old re-read does not eat the new account’s read', async () => {
    let finish, release
    serve({ ...offAll, end_guardian_link: () => new Promise(r => { finish = r }) })
    links(link('guardian'))
    const { p, view } = await open('main')
    await press('drawRemove')
    await fireEvent.press(screen.getAllByText(text('drawRemove')).at(-1))
    answers.get_my_guardian_links = () => new Promise(r => { release = r })
    await view.rerender(<DrawScreen {...p} session={{ user: { id: 'u2' } }} />)
    await act(async () => {})
    const asked = calls('get_my_guardian_links').length
    await act(async () => finish({ data: null }))
    expect(calls('get_my_guardian_links')).toHaveLength(asked)
    await act(async () => release({ data: [link('guardian', { other_name: 'Newer' })] }))
    expect(screen.getByText('Newer')).toBeTruthy()
  })
})

describe('the draw switched off while a prize is still open', () => {
  const nothingNew = () => {
    for (const k of ['drawJoin', 'drawGetCode', 'drawHaveChildCode']) gone(k)
    expect(screen.queryByTestId('draw-footer')).toBeNull()
  }

  test.each([
    ['winner', { get_my_prize: { data: [prize()] } }],
    ['guardian', asGuardian()],
    ['child', asChild()],
  ])('%s: the prize card under the paused line', async (role, over) => {
    serve({ ...offAll, ...over })
    links(...(role === 'child' ? [link('guardian')] : []))
    await open('main')
    shown('drawPausedPrize')
    expect(screen.getByText('Dinner for two')).toBeTruthy()
    expect(screen.getByText(filled('drawLastDay', { date: '25 January' }))).toBeTruthy()
    gone('drawUnavailable')
    gone('drawAddGuardian')
    nothingNew()
  })

  test.each([['no row', { data: [] }], ['a used one', { data: [prize({ state: 'used' })] }]])('%s: as before', async (_, answer) => {
    serve({ ...offAll, get_my_prize: answer })
    await open('prize')
    shown('drawUnavailable')
    gone('drawPausedPrize')
  })

  test('child with no guardian: the date, and the whole code flow', async () => {
    serve({ ...offAll, ...asChild({ guardian_ready: false }) })
    links()
    await open('main')
    expect(screen.getByText(filled('drawAddGuardianBy', { date: '25 January' }))).toBeTruthy()
    gone('drawChildNoGuardian')
    answers.create_guardian_code = () => { links(link('code', { code: '482913', expires_at: soon })); return { data: { ok: true, code: '482913', expires_at: soon } } }
    await press('drawAddGuardian')
    await press('drawGetCode')
    expect(screen.getByText('482 913')).toBeTruthy()
    const spy = jest.spyOn(Share, 'share').mockResolvedValue({})
    await press('drawShare')
    const { message } = spy.mock.calls[0][0]
    expect(message).toContain(filled('drawShareTextOff', { code: '482 913', button: text('drawHaveChildCode') }))
    expect(message).toContain('Profil’i aç ve “Çocuğunun kodunu gir” düğmesine dokun.')
    expect(message).not.toMatch(/weekly draw|haftalık çekiliş/)
    spy.mockRestore()
    await fireEvent.press(screen.getByLabelText('Back'))
    shown('drawPausedPrize')
  })

  test('child with a waiting adult: it opens itself, names the won prize, and yes links', async () => {
    serve({ ...offAll, ...asChild({ guardian_ready: false }) })
    links(link('waiting', { expires_at: soon }))
    answers.confirm_guardian = () => {
      links(link('guardian'))
      answers.get_my_prize = asChild({ guardian_ready: true }).get_my_prize
      return { data: { ok: true, linked: true } }
    }
    await open('main')
    shown('drawAskPrizeWon')
    gone('drawAskPrize')
    await press('drawYes')
    shown('drawChildCode')
    gone('drawFindPlace')
  })

  test('the prize and the links are two separate blocks for React, so neither is lost or doubled', async () => {
    const warned = jest.spyOn(console, 'error').mockImplementation(() => {})
    serve({ ...offAll, ...asChild() })
    links(link('guardian'))
    await open('main')
    const keys = warned.mock.calls.filter(c => String(c[0]).includes('same key'))
    warned.mockRestore()
    expect(keys).toEqual([])
  })

  test('child with an unfit guardian: remove first, then add', async () => {
    serve({ ...offAll, ...asChild({ guardian_ready: false }) })
    links(link('guardian'))
    await open('main')
    shown('drawGuardianUnfit')
    expect(screen.queryByText(filled('drawAddGuardianBy', { date: '25 January' }))).toBeNull()
    gone('drawAddGuardian')
    await press('drawChangeGuardian')
    shown('drawGuardianUnfit')
    expect(titles()).toBe(2)
    gone('drawFindPlace')
    answers.end_guardian_link = () => { links(); return { data: null } }
    await press('drawRemove')
    await confirmRemove()
    shown('drawAddNewGuardian')
  })

  test.each([
    ['my code', 'create_guardian_code', [], 'drawGetCode'],
    ['my yes', 'confirm_guardian', [link('waiting', { expires_at: soon })], 'drawYes'],
  ])('refused because it is off (%s): says so and stays', async (_, rpc, rows, button) => {
    serve({ ...offAll, ...asChild({ guardian_ready: false }), [rpc]: refuse('PART_OFF') })
    links(...rows)
    await open('guardian')
    await press(button)
    shown('drawOffTeen')
  })
})

describe('an adult types a child’s code while the draw is off', () => {
  const type = async digits => {
    await fireEvent.changeText(screen.getByLabelText(text('drawCodeLabel')), digits)
    await fireEvent.press(screen.getByRole('checkbox'))
    await press('drawApprove')
    await act(async () => {})
  }

  test('no birth date: asked for it first', async () => {
    serve(offAll)
    const { p } = await open('teen', { birthDate: null })
    await press('drawAddBirthDate')
    expect(p.onAddBirthDate).toHaveBeenCalled()
    expect(screen.queryByLabelText(text('drawCodeLabel'))).toBeNull()
  })

  test('under 18: the switched-off screen, never the form', async () => {
    serve(offAll)
    await open('teen', { birthDate: MINOR })
    shown('drawUnavailable')
    expect(screen.queryByLabelText(text('drawCodeLabel'))).toBeNull()
  })

  test('a taken code waits for the child; back leaves the screen', async () => {
    serve({ ...offAll, claim_guardian_code: () => { links(link('claimed', { other_name: 'Q', link_id: null, expires_at: soon })); return { data: { ok: true, child_initial: 'Q' } } } })
    const { p } = await open('teen')
    gone('drawUnavailable')
    await type('482913')
    expect(calls('claim_guardian_code')).toHaveLength(1)
    expect(screen.getByText(filled('drawTeenWaiting', { name: 'Q…' }))).toBeTruthy()
    expect(p.backRef.current()).toBe(false)
    await fireEvent.press(screen.getByLabelText('Back'))
    expect(p.onBack).toHaveBeenCalledTimes(1)
  })

  test.each([
    ['INVALID', 'drawErrInvalid'], ['TOO_MANY', 'drawErrTooManyTries'], ['ADULT_ONLY', 'drawErrAdultOnly'],
    ['AGE_CHECK', 'drawErrAgeCheck'], ['PART_OFF', 'drawOffGuardian'],
  ])('refused with %s: its line, and the form stays', async (code, key) => {
    // These two come back as a result, the others as an error.
    serve({ ...offAll, claim_guardian_code: ['INVALID', 'TOO_MANY'].includes(code) ? { data: { ok: false, code } } : refuse(code) })
    await open('teen')
    await type('482913')
    shown(key)
    shown('drawApprove')
  })

  test('a fourth child is refused', async () => {
    serve({ ...offAll, claim_guardian_code: refuse('CHILD_LIMIT') })
    await open('teen')
    await type('482913')
    expect(screen.getByText(new RegExp(text('drawErrChildLimit').split('{')[0].trim()))).toBeTruthy()
  })

  test('the refusal of an unknown code names no child, prize or draw', () => {
    for (const lang of LANGUAGES.map(l => l.key)) expect(t('drawErrInvalid', lang)).not.toMatch(/\{/)
    expect(text('drawErrInvalid')).not.toMatch(/child|prize|draw/i)
  })

  test('the rules open from it and back returns to the typed code', async () => {
    serve(offAll)
    const { p } = await open('teen')
    await fireEvent.changeText(screen.getByLabelText(text('drawCodeLabel')), '482913')
    await press('drawRules')
    shown('drawRuleWinnersLabel')
    expect(await act(async () => p.backRef.current())).toBe(true)
    expect(screen.getByLabelText(text('drawCodeLabel')).props.value).toBe('482913')
  })

  test('a guest gets no form', async () => {
    serve(offAll)
    await open('teen', { session: { user: { id: 'g1', is_anonymous: true } } })
    gone('drawApprove')
    shown('drawUnavailable')
  })

  test('the message names the Profile tab as the tab bar does, in 9 languages', () => {
    const langs = LANGUAGES.map(l => l.key)
    expect(langs).toHaveLength(9)
    for (const lang of langs) {
      const line = t('drawShareTextOff', lang)
      expect(line).toContain(t('tabProfile', lang))
      expect(line).toContain('{code}')
      expect(line).toContain('{button}')
    }
  })
})

describe('words that depend on the account', () => {
  test('a winner asked to accept a guardian is told about the code they won', async () => {
    serve(won)
    links(link('waiting', { expires_at: soon }))
    await open('guardian')
    shown('drawAskPrizeWon')
    gone('drawAskPrize')
  })

  test('an unfit guardian and an open prize, draw on', async () => {
    serve({ ...asChild({ guardian_ready: false }), ...won })
    links(link('guardian'))
    await open('prize')
    shown('drawGuardianUnfit')
    gone('drawChildNoGuardian')
    await press('drawChangeGuardian')
    shown('drawGuardianUnfit')
  })
})
