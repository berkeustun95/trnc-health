/* eslint-env jest */
// The two ways into the draw outside its own screen: the Home winner card and the (unmounted) Profil rows.
import fs from 'fs'
import path from 'path'
import React from 'react'
import { AccessibilityInfo, AppState, View } from 'react-native'
import { render, screen, fireEvent, act } from '@testing-library/react-native'

jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }))
jest.mock('../lib/supabase', () => ({
  supabase: { rpc: jest.fn() },
  isGuest: s => !!s?.user?.is_anonymous,
}))

import DrawWinnerCard from '../components/checkins/DrawWinnerCard'
import DrawProfileRow from '../components/checkins/DrawProfileRow'
import { supabase } from '../lib/supabase'
import { t } from '../constants/i18n'

const EN = 'English'
const ADULT = '1990-05-01'
const MINOR = `${new Date().getFullYear() - 15}-01-01`
const me = { user: { id: 'u1' } }
const guest = { user: { id: 'g1', is_anonymous: true } }
const text = key => t(key, EN)
const prize = (over = {}) => ({
  week_id: 'w1', role: 'winner', prize: 'Dinner for two', partner_name: null, award_on: '2099-01-14',
  code: 'K7M42QXD', expires_at: '2099-01-25T08:00:00Z', state: 'active', seen: false, ...over,
})
const status = (over = {}) => ({
  week_start: '2099-01-05', prize: 'Dinner for two', partner_name: null, award_on: '2099-01-14',
  tickets: 7, eligibility: 'ok_self', paused_until: null, ...over,
})
const link = kind => ({ kind, link_id: 'l1', other_name: 'Zed', code: null, expires_at: null, since: null })

let answers
function serve(over = {}) {
  answers = {
    get_my_prize: { data: [] },
    get_draw_status: { data: [status()] },
    get_my_checkin_parts: { data: [{ draw: true, questions: false }] },
    get_my_guardian_links: { data: [] },
    ...over,
  }
}
const calls = () => supabase.rpc.mock.calls.length
const failed = { error: { message: 'boom' }, status: 500 }

beforeEach(() => {
  serve()
  supabase.rpc.mockReset()
  supabase.rpc.mockImplementation(async name => {
    const a = typeof answers[name] === 'function' ? await answers[name]() : answers[name]
    return { data: null, error: null, status: 200, ...a }
  })
})

describe('Home winner card', () => {
  async function card(session = me) {
    const onOpen = jest.fn()
    const view = await render(<View testID="host"><DrawWinnerCard session={session} lang={EN} onOpen={onOpen} /></View>)
    await act(async () => {})
    return { view, onOpen }
  }
  const empty = () => expect(screen.getByTestId('host').children).toHaveLength(0)

  test.each([['winner', 'drawWon'], ['guardian', 'drawWonChild']])('%s: shows while active, never the code, opens the prize', async (role, key) => {
    serve({ get_my_prize: { data: [prize({ role, seen: true })] } })
    const { onOpen } = await card()
    expect(screen.getByText(text(key))).toBeTruthy()
    expect(JSON.stringify(screen.toJSON())).not.toMatch(/K7M4|2QXD/)
    await fireEvent.press(screen.getByRole('button'))
    expect(onOpen).toHaveBeenCalledWith('prize')
  })

  test('a child sees it until seen', async () => {
    serve({ get_my_prize: { data: [prize({ role: 'child', code: null })] } })
    await card()
    expect(screen.getByText(text('drawWon'))).toBeTruthy()
  })

  test.each([
    ['a child who saw it', { get_my_prize: { data: [prize({ role: 'child', seen: true })] } }],
    ['used', { get_my_prize: { data: [prize({ state: 'used' })] } }],
    ['expired', { get_my_prize: { data: [prize({ state: 'expired' })] } }],
    ['none', {}],
    ['error', { get_my_prize: failed }],
    ['missing function', { get_my_prize: { error: { code: 'PGRST202', message: 'x' }, status: 404 } }],
  ])('%s: nothing, and no gap', async (_, over) => {
    serve(over)
    await card()
    empty()
  })

  test('a guest: nothing and no call', async () => {
    await card(guest)
    empty()
    expect(calls()).toBe(0)
  })

  test('read again on foreground', async () => {
    const fire = []
    const spy = jest.spyOn(AppState, 'addEventListener').mockImplementation((_, fn) => { fire.push(fn); return { remove: jest.fn() } })
    await card()
    empty()
    serve({ get_my_prize: { data: [prize()] } })
    await act(async () => { fire.forEach(fn => fn('active')) })
    expect(screen.getByText(text('drawWon'))).toBeTruthy()
    spy.mockRestore()
  })

  test('another account never sees the first one’s card', async () => {
    serve({ get_my_prize: { data: [prize()] } })
    const { view } = await card()
    answers.get_my_prize = () => new Promise(() => {})
    await view.rerender(<View testID="host"><DrawWinnerCard session={{ user: { id: 'u2' } }} lang={EN} onOpen={() => {}} /></View>)
    empty()
  })
})

describe('Profil rows', () => {
  async function rows(session = me, birthDate = ADULT) {
    const onOpen = jest.fn()
    await render(<View testID="host"><DrawProfileRow session={session} lang={EN} birthDate={birthDate} onOpen={onOpen} /></View>)
    await act(async () => {})
    return onOpen
  }
  const press = key => fireEvent.press(screen.getByText(text(key)))
  const empty = () => expect(screen.getByTestId('host').children).toHaveLength(0)

  test.each([
    ['guest', {}, guest],
    ['missing', { get_draw_status: { error: { code: 'PGRST202', message: 'x' }, status: 404 } }, me],
    ['no switches on the server', { get_my_checkin_parts: { error: { code: 'PGRST202', message: 'x' }, status: 404 } }, me],
    ['no prize this week and nothing of mine', { get_draw_status: { data: [] } }, me],
  ])('%s: nothing', async (_, over, session) => {
    serve(over)
    await rows(session)
    empty()
  })

  test('an account the draw is not for, with nothing of its own: nothing', async () => {
    serve({ get_draw_status: { data: [status({ eligibility: 'not_open', tickets: null })] } })
    await rows()
    empty()
  })

  test('count, child code and rules, each to its view', async () => {
    const onOpen = await rows()
    expect(screen.getByText('7')).toBeTruthy()
    await fireEvent.press(screen.getByText('7'))
    await press('drawHaveChildCode')
    await press('drawRules')
    expect(onOpen.mock.calls).toEqual([['main'], ['teen'], ['rules']])
    expect(screen.queryByText(/Zed/)).toBeNull()
  })

  test('an unreadable count: no number, and never 0', async () => {
    serve({ get_draw_status: { data: [status({ tickets: null })] } })
    await rows()
    expect(screen.queryByText('0')).toBeNull()
    expect(screen.queryByText(/ticket/)).toBeNull()
    expect(screen.getByText(text('drawRules'))).toBeTruthy()
  })

  test.each([
    ['not_joined', 'drawJoin'], ['needs_guardian', 'drawPillStep'], ['won_recently', 'drawPauseTitle'], ['age_check', 'drawAgeTitle'],
  ])('%s says %s', async (eligibility, key) => {
    serve({ get_draw_status: { data: [status({ eligibility, tickets: null })] } })
    await rows()
    expect(screen.getByText(text(key))).toBeTruthy()
  })

  test.each([
    ['guardian', 'drawRowGuardianLinked'], ['waiting', 'drawRowGuardianAsk'], ['code', 'drawRowGuardianWait'],
  ])('%s link: the guardian line', async (kind, key) => {
    serve({ get_my_guardian_links: { data: [link(kind)] } })
    const onOpen = await rows()
    await press(key)
    expect(onOpen).toHaveBeenCalledWith('guardian')
  })

  test('needed and none yet', async () => {
    serve({ get_draw_status: { data: [status({ eligibility: 'needs_guardian', tickets: 0 })] } })
    await rows()
    expect(screen.getByText(text('drawRowGuardianNone'))).toBeTruthy()
    expect(screen.queryByText(text('drawHaveChildCode'))).toBeNull()
  })

  test.each(['needs_guardian', 'needs_birthdate_or_guardian'])('%s with a listed guardian: not called linked', async eligibility => {
    serve({ get_draw_status: { data: [status({ eligibility, tickets: 0 })] }, get_my_guardian_links: { data: [link('guardian')] } })
    await rows()
    expect(screen.getByText(text('drawRowGuardianChange'))).toBeTruthy()
    expect(screen.queryByText(text('drawRowGuardianLinked'))).toBeNull()
  })

  test('a winner whose guardian cannot see the prize: not called linked', async () => {
    serve({ get_draw_status: { data: [status({ eligibility: 'won_recently', tickets: 0 })] }, get_my_guardian_links: { data: [link('guardian')] },
      get_my_prize: { data: [prize({ role: 'child', code: null, guardian_ready: false })] } })
    await rows()
    expect(screen.getByText(text('drawRowGuardianChange'))).toBeTruthy()
    expect(screen.queryByText(text('drawRowGuardianLinked'))).toBeNull()
  })

  test('a waiting question wins over an old guardian link', async () => {
    serve({ get_draw_status: { data: [status({ eligibility: 'needs_guardian', tickets: 0 })] }, get_my_guardian_links: { data: [link('guardian'), link('waiting')] } })
    await rows()
    expect(screen.getByText(text('drawRowGuardianAsk'))).toBeTruthy()
    expect(screen.queryByText(text('drawRowGuardianLinked'))).toBeNull()
    expect(screen.queryByText(text('drawRowGuardianNone'))).toBeNull()
  })

  test.each([['guardian', 'drawRowGuardianLinked'], ['teen', 'drawHaveChildCode']])(
    'no prize this week with a %s link: still reachable, no count', async (kind, key) => {
      serve({ get_draw_status: { data: [] }, get_my_guardian_links: { data: [link(kind)] } })
      await rows()
      expect(screen.getByText(text(key))).toBeTruthy()
      expect(screen.queryByText('7')).toBeNull()
    })

  test('a waiting prize', async () => {
    serve({ get_my_prize: { data: [prize()] } })
    const onOpen = await rows()
    await press('drawSeePrize')
    expect(onOpen).toHaveBeenCalledWith('prize')
    expect(JSON.stringify(screen.toJSON())).not.toMatch(/K7M4/)
  })
})

describe('Profil rows, the draw on: who sees the child’s code row', () => {
  const child = () => screen.queryByText(text('drawHaveChildCode'))
  async function rows(eligibility, birthDate, links = []) {
    serve({ get_draw_status: { data: [status({ eligibility })] }, get_my_guardian_links: { data: links } })
    await render(<DrawProfileRow session={me} lang={EN} birthDate={birthDate} onOpen={jest.fn()} />)
    await act(async () => {})
  }

  test.each([
    ['ok_self', ADULT], ['not_joined', ADULT], ['not_joined', null], ['needs_birthdate_or_guardian', null],
  ])('%s with %s: shown', async (eligibility, birthDate) => {
    await rows(eligibility, birthDate)
    expect(child()).toBeTruthy()
  })

  test.each(['not_joined', 'needs_guardian', 'ok_guardian'])('%s, under 18: hidden', async eligibility => {
    await rows(eligibility, MINOR)
    expect(child()).toBeNull()
    expect(screen.getByText(text('drawRules'))).toBeTruthy()
  })

  test('a birth date not read yet: hidden, then there once it is read', async () => {
    serve({ get_draw_status: { data: [status({ eligibility: 'not_joined' })] } })
    const view = await render(<DrawProfileRow session={me} lang={EN} birthDate={undefined} onOpen={jest.fn()} />)
    await act(async () => {})
    expect(screen.getByText(text('drawRules'))).toBeTruthy()
    expect(child()).toBeNull()
    await view.rerender(<DrawProfileRow session={me} lang={EN} birthDate={ADULT} onOpen={jest.fn()} />)
    expect(child()).toBeTruthy()
  })

  test('under 18 with a child linked: the link can still be reached, under its own name', async () => {
    await rows('needs_guardian', MINOR, [link('teen')])
    expect(child()).toBeNull()
    expect(screen.getByText(text('drawMyLinks'))).toBeTruthy()
  })
})

describe('Profil rows, the draw switched off on the server', () => {
  const off = { get_my_checkin_parts: { data: [{ draw: false }] }, get_draw_status: { data: [] } }
  async function rows(session = me, ...rest) {
    const birthDate = rest.length ? rest[0] : ADULT
    const onOpen = jest.fn()
    await render(<View testID="host"><DrawProfileRow session={session} lang={EN} birthDate={birthDate} onOpen={onOpen} /></View>)
    await act(async () => {})
    return onOpen
  }
  const empty = () => expect(screen.getByTestId('host').children).toHaveLength(0)
  const press = key => fireEvent.press(screen.getByText(text(key)))
  const names = () => screen.queryAllByRole('button').map(b => b.props.accessibilityLabel)
  const child = text('drawHaveChildCode')

  test.each([['guardian', 'drawRowGuardianLinked', 'guardian'], ['teen', 'drawMyLinks', 'main']])(
    'a %s link keeps its row, beside the child code row only', async (kind, key, view) => {
      serve({ ...off, get_my_guardian_links: { data: [link(kind)] } })
      const onOpen = await rows()
      expect(names()).toEqual([text(key), child])
      await press(key)
      expect(onOpen.mock.calls).toEqual([[view]])
    })

  test.each([
    ['no link', { data: [] }], ['an invite only', { data: [link('code')] }],
  ])('%s: only the way to type a child’s code', async (_, answer) => {
    serve({ ...off, get_my_guardian_links: answer })
    const onOpen = await rows()
    expect(names()).toEqual([child])
    await press('drawHaveChildCode')
    expect(onOpen.mock.calls).toEqual([['teen']])
  })

  test.each([['an adult', ADULT], ['no birth date', null]])(
    '%s: the child’s code row is there', async (_, birthDate) => {
      serve(off)
      const onOpen = await rows(me, birthDate)
      await press('drawHaveChildCode')
      expect(onOpen.mock.calls).toEqual([['teen']])
    })

  test('a birth date not read yet: nothing flashes up', async () => {
    serve(off)
    await rows(me, undefined)
    empty()
  })

  test('a birth date under 18: no row for a child’s code, and no empty section', async () => {
    serve(off)
    await rows(me, MINOR)
    empty()
  })

  test('a birth date under 18 with a guardian and a prize: those rows stay, the child’s code does not', async () => {
    serve({ ...off, get_my_guardian_links: { data: [link('guardian')] }, get_my_prize: { data: [prize({ role: 'child', code: null, guardian_ready: true })] } })
    await rows(me, MINOR)
    expect(names()).toEqual([text('drawSeePrize'), text('drawRowGuardianLinked')])
  })

  test.each(['get_my_guardian_links', 'get_my_prize'])('%s unreadable: it says so, and a child’s code can still be typed', async rpc => {
    serve({ ...off, [rpc]: failed })
    await rows()
    expect(screen.getByText(text('drawLoadError'))).toBeTruthy()
    expect(names()).toEqual([text('uiRetry'), child])
  })

  test.each([['an adult', ADULT], ['under 18', MINOR], ['a birth date not read yet', undefined]])(
    '%s, switches unreadable: the section says so', async (_, birthDate) => {
      serve({ ...off, get_my_checkin_parts: failed })
      await rows(me, birthDate)
      expect(screen.getByText(text('drawTitle'))).toBeTruthy()
      expect(screen.getByText(text('drawLoadError'))).toBeTruthy()
      expect(names()).toEqual([text('uiRetry')])
    })

  test('under 18 with prizes unreadable: the section says so instead of vanishing', async () => {
    serve({ ...off, get_my_prize: failed })
    await rows(me, MINOR)
    expect(names()).toEqual([text('uiRetry')])
  })

  test('a guest: nothing and no call', async () => {
    serve(off)
    await rows(guest)
    empty()
    expect(calls()).toBe(0)
  })

  test.each(['winner', 'guardian', 'child'])('%s with an open prize: a row to it, and no ticket or join row', async role => {
    serve({ ...off, get_my_prize: { data: [prize({ role, code: role === 'child' ? null : 'K7M42QXD' })] } })
    const onOpen = await rows()
    expect(names()).toEqual([text('drawSeePrize'), child])
    await press('drawSeePrize')
    expect(onOpen.mock.calls).toEqual([['prize']])
  })

  test('a settled prize: no row to it', async () => {
    serve({ ...off, get_my_prize: { data: [prize({ state: 'used' })] } })
    await rows()
    expect(names()).toEqual([child])
  })

  test('an unfit guardian and an open prize: needs changing', async () => {
    serve({ ...off, get_my_guardian_links: { data: [link('guardian')] }, get_my_prize: { data: [prize({ role: 'child', code: null, guardian_ready: false })] } })
    await rows()
    expect(screen.getByText(text('drawRowGuardianChange'))).toBeTruthy()
    expect(screen.queryByText(text('drawRowGuardianLinked'))).toBeNull()
  })

  test('later failed links and prize reads keep both rows', async () => {
    const fire = []
    const spy = jest.spyOn(AppState, 'addEventListener').mockImplementation((_, fn) => { fire.push(fn); return { remove: jest.fn() } })
    serve({ ...off, get_my_guardian_links: { data: [link('guardian')] }, get_my_prize: { data: [prize({ role: 'winner' })] } })
    await rows()
    const before = names()
    expect(before).toHaveLength(3)
    answers.get_my_guardian_links = failed
    answers.get_my_prize = failed
    await act(async () => { fire.forEach(fn => fn('active')) })
    expect(names()).toEqual(before)
    spy.mockRestore()
  })
})

describe('Profil rows with no connection', () => {
  const failedLine = () => screen.queryByText(text('drawLoadError'))
  async function rows() {
    await render(<DrawProfileRow session={me} lang={EN} birthDate={ADULT} onOpen={jest.fn()} />)
    await act(async () => {})
  }

  test('nothing readable: the line, and trying again brings the prize back', async () => {
    serve({ get_my_prize: failed, get_draw_status: failed, get_my_checkin_parts: failed, get_my_guardian_links: failed })
    await rows()
    expect(failedLine()).toBeTruthy()
    serve({ get_my_prize: { data: [prize()] } })
    await fireEvent.press(screen.getByRole('button', { name: text('uiRetry') }))
    await act(async () => {})
    expect(failedLine()).toBeNull()
    expect(screen.getByText(text('drawSeePrize'))).toBeTruthy()
  })

  test.each(['get_draw_status', 'get_my_checkin_parts'])('%s unreadable: a prize that did load keeps its row', async name => {
    serve({ get_my_prize: { data: [prize()] }, [name]: failed })
    await rows()
    expect(failedLine()).toBeTruthy()
    expect(screen.getByText(text('drawSeePrize'))).toBeTruthy()
  })

  test('trying again and still failing is said aloud, trying again and working is not', async () => {
    const say = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {})
    say.mockClear()
    serve({ get_draw_status: failed })
    await rows()
    expect(say).not.toHaveBeenCalled()
    const again = async () => { await fireEvent.press(screen.getByRole('button', { name: text('uiRetry') })); await act(async () => {}) }
    await again()
    expect(say.mock.calls).toEqual([[text('drawLoadError')]])
    serve({ get_my_prize: { data: [prize()] } })
    await again()
    expect(say).toHaveBeenCalledTimes(1)
    say.mockRestore()
  })

  test('trying again that only partly works is said aloud, a full one is not', async () => {
    const say = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {})
    say.mockClear()
    serve({ get_my_prize: failed, get_draw_status: failed, get_my_checkin_parts: failed, get_my_guardian_links: failed })
    await rows()
    expect(screen.queryByText('7')).toBeNull()
    const again = async () => { await fireEvent.press(screen.getByRole('button', { name: text('uiRetry') })); await act(async () => {}) }
    serve({ get_my_prize: failed })
    await again()
    expect(screen.getByText('7')).toBeTruthy()
    expect(failedLine()).toBeTruthy()
    expect(say.mock.calls).toEqual([[text('drawLoadError')]])
    serve()
    await again()
    expect(failedLine()).toBeNull()
    expect(say).toHaveBeenCalledTimes(1)
    say.mockRestore()
  })

  test('while trying again the button keeps its label', async () => {
    serve({ get_draw_status: failed })
    await rows()
    let release
    answers.get_draw_status = () => new Promise(done => { release = () => done(failed) })
    const button = () => screen.getByRole('button', { name: text('uiRetry') })
    await fireEvent.press(button())
    expect(button().props.accessibilityState).toMatchObject({ busy: true })
    expect(screen.getByText(text('uiRetry'))).toBeTruthy()
    await act(async () => { release() })
  })

  test('while trying again the button is busy, and still failing leaves it usable', async () => {
    serve({ get_draw_status: failed })
    await rows()
    let release
    answers.get_draw_status = () => new Promise(done => { release = () => done(failed) })
    const button = () => screen.getByRole('button', { name: text('uiRetry') })
    await fireEvent.press(button())
    expect(button().props.accessibilityState).toMatchObject({ busy: true, disabled: true })
    await act(async () => { release() })
    expect(button().props.accessibilityState).toMatchObject({ busy: false, disabled: false })
    expect(failedLine()).toBeTruthy()
  })

  test('the draw on, prizes unreadable: the other rows and the line', async () => {
    serve({ get_my_prize: failed })
    await rows()
    expect(failedLine()).toBeTruthy()
    expect(screen.getByText('7')).toBeTruthy()
  })

  test('no prize this week and prizes unreadable: the line', async () => {
    serve({ get_draw_status: { data: [] }, get_my_prize: failed })
    await rows()
    expect(failedLine()).toBeTruthy()
  })

  test('no answer at all: nothing at first, the line after 10 seconds', async () => {
    jest.useFakeTimers()
    try {
      answers.get_my_checkin_parts = () => new Promise(() => {})
      await rows()
      await act(async () => { jest.advanceTimersByTime(9900) })
      expect(failedLine()).toBeNull()
      await act(async () => { jest.advanceTimersByTime(200) })
      expect(failedLine()).toBeTruthy()
    } finally { jest.useRealTimers() }
  })

  test('one read never answers: the prize that did load is there after 10 seconds', async () => {
    jest.useFakeTimers()
    try {
      serve({ get_my_prize: { data: [prize()] } })
      answers.get_draw_status = () => new Promise(() => {})
      await rows()
      await act(async () => { jest.advanceTimersByTime(10100) })
      expect(failedLine()).toBeTruthy()
      expect(screen.getByText(text('drawSeePrize'))).toBeTruthy()
    } finally { jest.useRealTimers() }
  })
})

describe('mounting', () => {
  const root = path.join(__dirname, '..')
  const read = f => fs.readFileSync(path.join(root, f), 'utf8')
  const sources = dir => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? sources(`${dir}/${e.name}`) : /\.js$/.test(e.name) ? [`${dir}/${e.name}`] : [])

  test('Profil alone mounts the rows, after my check-ins, only when App hands it an opener', () => {
    const users = ['App.js', ...['screens', 'components', 'utils', 'constants'].flatMap(sources)]
      .filter(f => f !== 'components/checkins/DrawProfileRow.js' && /DrawProfileRow/.test(read(f)))
    expect(users).toEqual(['screens/ProfileScreen.js'])
    expect(read('screens/ProfileScreen.js')).toMatch(/<MyCheckins [^>]*\/>\n\s*\)\}\n\n\s*\{!!onOpenDraw && !!drop && <DrawProfileRow [^\n]*drop=\{drop\}/)
    // `drop` exists for customers only, so no provider role ever sees the rows.
    expect(read('screens/ProfileScreen.js')).toMatch(/const elegant = profile\?\.role === 'customer'\n[^]*?const drop = elegant \? \{[^\n]*\} : null/)
  })

  test('Home mounts the card once, under the duty and emergency tiles, outside the layout switch, only when on', () => {
    const home = read('screens/HomeScreen.js')
    expect(home.match(/<DrawWinnerCard/g)).toHaveLength(1)
    expect(home).toMatch(/<EmergencyTile [^\n]*\n\s*<\/View>\n\s*\{!!trio && \(\n\s*<View style=\{s\.rCol\}>\n\s*<ThirdTile [^\n]*\n\s*<\/View>\n\s*\)\}\n\s*<\/View>\n\s*\{CHECKIN_DRAW && !!onOpenDraw && <DrawWinnerCard /)
  })

  test('App hands out no opener when off, to a provider or admin role, or in admin preview', () => {
    const app = read('App.js')
    expect(app).toContain('const openDrawView = CHECKIN_DRAW && !NO_DRAW_ROLES.includes(profile?.role) ? view => openDraw({ view }) : undefined')
    // Home and Profil both.
    expect(app.match(/onOpenDraw=\{adminPreview \? undefined : openDrawView\}/g)).toHaveLength(2)
  })
})
