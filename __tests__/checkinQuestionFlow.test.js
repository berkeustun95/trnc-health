// History question from both check-in entry points: the real screens and the real hook, with only the client and the
// native edges mocked. All places, questions and stories are made up.
const mockFlags = { questions: true, draw: true }
jest.mock('../constants/redesign', () => Object.defineProperties({ ...jest.requireActual('../constants/redesign') }, {
  CHECKIN_QUESTIONS: { get: () => mockFlags.questions },
  CHECKIN_DRAW: { get: () => mockFlags.draw },
}))
jest.mock('@expo/vector-icons', () => new Proxy({}, { get: () => () => null }))
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }))
jest.mock('expo-location', () => ({ Accuracy: { Highest: 6 } }))
jest.mock('../utils/locationServices', () => ({ askedFix: async () => ({ coords: { latitude: 35.1, longitude: 33.3, accuracy: 10 } }) }))
const mockPerm = jest.fn()
jest.mock('../utils/permissionPrimer', () => ({ requestWithPrimer: (...args) => mockPerm(...args) }))
let mockId = 0
jest.mock('../utils/logContactEvent', () => ({ newId: () => `req-${++mockId}` }))
jest.mock('../components/DisplayNameCheck', () => ({ useDisplayNameCheck: () => [null, () => {}], displayNameSaveError: jest.fn(), NameFeedback: () => null }))
jest.mock('../components/ui', () => ({
  Button: require('../components/ui/Button').default, BottomSheet: require('../components/ui/BottomSheet').default,
  CategoryIcon: () => null, Card: () => null, ConfirmDialog: () => null,
}))
const mockAwake = { on: new Set(), log: [], missing: false }
jest.mock('expo', () => ({
  requireOptionalNativeModule: name => (name !== 'ExpoKeepAwake' || mockAwake.missing ? null : {
    activate: async tag => { mockAwake.on.add(tag); mockAwake.log.push('on') },
    deactivate: async tag => { mockAwake.on.delete(tag); mockAwake.log.push('off') },
  }),
}))
jest.mock('../components/ui/haptics', () => ({ haptic: () => {} }))
jest.mock('../components/checkins/question/focus', () => ({ focusOn: () => () => {} }))
const mockRpc = jest.fn()
jest.mock('../lib/supabase', () => {
  const chain = data => {
    const q = new Proxy({}, {
      get: (_, name) => (name === 'then' ? (ok, no) => Promise.resolve({ data, error: null, status: 200 }).then(ok, no) : () => q),
    })
    return q
  }
  return {
    supabase: {
      rpc: (...args) => mockRpc(...args),
      from: table => chain(table === 'profiles'
        ? { display_name: 'made-up', checkins_notice_at: '2027-01-01' }
        : [{ id: 'p1', name: 'Made-up Tower', category: 'landmark', latitude: 35.1, longitude: 33.3 }]),
      functions: {
        invoke: async (_, { body }) => ({
          data: body.action === 'nearby' ? { places: [{ id: 'g1', name: 'Made-up Cafe', lat: 35.1, lng: 33.3 }] } : { id: 'gc1' },
          error: null,
        }),
      },
    },
  }
})

import React from 'react'
import { AccessibilityInfo, AppState, Dimensions, Platform } from 'react-native'
import { render, screen, fireEvent, act } from '@testing-library/react-native'
import CheckinAction from '../components/checkins/CheckinAction'
import NearbyCheckin from '../components/checkins/NearbyCheckin'
import { noteAppWindow } from '../utils/appWindow'
import { t, tCount, LANGUAGES } from '../constants/i18n'

const L = 'Turkish'
const SESSION = { user: { id: 'u1' } }
const PLACE = { id: 'p1', latitude: 35.1, longitude: 33.3 }
const Q = { attempt_id: 'a1', question: 'Made-up question?', options: ['Red', 'Green', 'Blue'], seconds: 20 }
const STORY = 'A made-up story about a tower.'
const ok = data => ({ data, error: null, status: 200 })
const refused = (message, status = 400) => ({ data: null, error: { message }, status })
const lost = () => refused('failed to fetch', 0)
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r }); return { promise, resolve } }

let answers, listeners
const emit = async state => { AppState.currentState = state; await act(async () => { [...listeners].forEach(f => f(state)) }); await flush() }
const flush = (ms = 20) => act(() => jest.advanceTimersByTimeAsync(ms))
const calls = fn => mockRpc.mock.calls.filter(c => c[0] === fn).map(c => c[1])
const press = async text => { await fireEvent.press(screen.getByText(text)); await flush() }
const has = key => screen.queryByText(t(key, L))
const x = async () => { await fireEvent.press(screen.getAllByLabelText(t('uiClose', L)).at(-1)); await flush(600) }
const modals = () => screen.container.queryAll(e => e.type === 'Modal')
const back = async () => { await act(async () => { modals()[0].props.onRequestClose() }); await flush(600) }
const size = (width, height) => act(async () => { noteAppWindow({ nativeEvent: { layout: { width, height } } }) })
const tree = () => JSON.stringify(screen.toJSON())

const realOS = Platform.OS
const realGet = Dimensions.get.bind(Dimensions)

beforeEach(async () => {
  jest.useFakeTimers()
  Object.assign(mockFlags, { questions: true, draw: true })
  listeners = new Set(); mockId = 0
  mockAwake.on.clear(); mockAwake.log = []; mockAwake.missing = false
  AppState.currentState = 'active'
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_, f) => { listeners.add(f); return { remove: () => listeners.delete(f) } })
  jest.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockResolvedValue(false)
  jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {})
  jest.spyOn(Dimensions, 'get').mockImplementation(name => (name === 'screen' ? { width: 384, height: 853, scale: 2, fontScale: 1 } : realGet(name)))
  await size(384, 853)
  answers = {
    check_in: () => ok([{ checkin_id: 'c1', already: false }]),
    question_state: () => ok('ready'),
    question_start: () => ok(Q),
    question_answer: () => ok({ result: 'right', correct: 'SECRET-POSITION', story: STORY, tickets_added: 2 }),
    question_close: () => ok(null),
    get_draw_status: () => ok([]),
  }
  mockPerm.mockReset()
  mockPerm.mockResolvedValue({ status: 'granted' })
  mockRpc.mockReset()
  mockRpc.mockImplementation(async (fn, args) => answers[fn](args))
})
afterEach(() => { Platform.OS = realOS; jest.restoreAllMocks(); jest.useRealTimers() })

const ENTRIES = {
  place: {
    mount: props => render(<CheckinAction place={PLACE} session={SESSION} lang={L} {...props} />),
    checkIn: () => press(t('checkinCta', L)),
  },
  nearby: {
    mount: props => render(<NearbyCheckin session={SESSION} lang={L} {...props} />),
    checkIn: async () => { await press(t('checkinCta', L)); await press('Made-up Tower') },
  },
}
const BOTH = Object.keys(ENTRIES)
const run = async (entry, props) => {
  await ENTRIES[entry].mount(props)
  await ENTRIES[entry].checkIn()
  await flush(600)
}
const toQuestion = async (entry = 'place') => { await run(entry); await press(t('checkinQStart', L)) }
const noQuestion = () => { expect(has('checkinQHere')).toBeNull(); expect(has('checkinQHave')).toBeNull() }

describe.each(BOTH)('%s: silent cases are exactly the flag-off screen', entry => {
  const baseline = async () => {
    mockFlags.questions = false
    await run(entry)
    await flush(4000)
    const out = tree()
    expect(calls('question_state')).toHaveLength(0)
    await screen.unmount()
    mockFlags.questions = true
    return out
  }

  test.each([
    ['none', () => ok('none')],
    ['failed', () => lost()],
    ['slow', () => new Promise(() => {})],
  ])('%s', async (_, reply) => {
    const off = await baseline()
    answers.question_state = reply
    await run(entry)
    await flush(4000)
    expect(screen.getByText(t('checkinDone', L))).toBeTruthy()
    expect(tree()).toBe(off)
  })

  test('the done state is on screen before the state reply', async () => {
    const wait = deferred()
    answers.question_state = () => wait.promise
    await run(entry)
    expect(screen.getByText(t('checkinDone', L))).toBeTruthy()
    noQuestion()
    await act(async () => wait.resolve(ok('ready')))
    await flush(600)
    expect(has('checkinQHere')).toBeTruthy()
    expect(modals()).toHaveLength(1)
  })
})

test.each([
  ['place unmounted', 'place', () => screen.unmount()],
  ['place changed', 'place', () => screen.rerender(<CheckinAction place={{ ...PLACE, id: 'p2' }} session={SESSION} lang={L} />)],
  ['signed-in user changed', 'place', () => screen.rerender(<CheckinAction place={PLACE} session={{ user: { id: 'u2' } }} lang={L} />)],
  ['another Modal opened', 'place', () => screen.rerender(<CheckinAction place={PLACE} session={SESSION} lang={L} questionBlocked />)],
  ['nearby sheet closed', 'nearby', () => x()],
  ['a Google row pressed', 'nearby', () => press('Made-up Cafe')],
  ['app not active', 'place', () => emit('background')],
])('a late state reply after %s opens nothing', async (_, entry, move) => {
  const wait = deferred()
  answers.question_state = () => wait.promise
  await run(entry)
  await move()
  await act(async () => wait.resolve(ok('ready')))
  await flush(600)
  expect(screen.queryByText(t('checkinQHere', L))).toBeNull()
})

test('a Google row never asks', async () => {
  await ENTRIES.nearby.mount()
  await press(t('checkinCta', L))
  await press('Made-up Cafe')
  expect(screen.getByText(t('checkinDone', L))).toBeTruthy()
  expect(calls('question_state')).toHaveLength(0)
})

describe.each(BOTH)('%s: playing', entry => {
  test('a right answer with the draw: one Modal, ticket row, story, never the position', async () => {
    answers.get_draw_status = () => ok([{ week_start: '2027-01-04', prize: 'Made-up prize', eligibility: 'ok_self' }])
    await toQuestion(entry)
    expect(screen.getByText(Q.question)).toBeTruthy()
    expect(screen.getByText(t('checkinQPill', L).replace('{tickets}', tCount('drawTickets', 2, L)))).toBeTruthy()
    expect(modals()).toHaveLength(1)
    await press('Green')
    expect(calls('question_answer')).toEqual([{ p_attempt_id: 'a1', p_choice: 1, p_lang: L }])
    expect(has('checkinQRightDraw')).toBeTruthy()
    expect(screen.getByText(`+${tCount('drawTickets', 2, L)}`)).toBeTruthy()
    expect(screen.getByText(STORY)).toBeTruthy()
    expect(tree()).not.toContain('SECRET-POSITION')
    await press(t('checkinQDone', L))
    await flush(600)
    expect(modals()).toHaveLength(0)
    expect(screen.getByText(t('checkinCta', L))).toBeTruthy()
  })

  test('Later closes the sheet and starts nothing', async () => {
    await run(entry)
    await press(t('checkinQLater', L))
    await flush(600)
    expect(modals()).toHaveLength(0)
    expect(calls('question_start')).toHaveLength(0)
  })

  test('X and back open the confirm, back again keeps going, Close closes the attempt', async () => {
    await toQuestion(entry)
    await x()
    expect(has('checkinQCloseAsk')).toBeTruthy()
    await back()
    expect(has('checkinQCloseAsk')).toBeNull()
    expect(screen.getByText(Q.question)).toBeTruthy()
    await back()
    await press(t('checkinQCloseYes', L))
    expect(has('checkinQClosed')).toBeTruthy()
    expect(calls('question_close')).toEqual([{ p_attempt_id: 'a1' }])
    expect(modals()).toHaveLength(1)
  })
})

test('without the draw the right answer has no ticket word', async () => {
  mockFlags.draw = false
  await toQuestion()
  await press('Green')
  expect(has('checkinQRight')).toBeTruthy()
  expect(screen.queryByText(`+${tCount('drawTickets', 2, L)}`)).toBeNull()
  expect(calls('get_draw_status')).toHaveLength(0)
})

test('tried: the line and one button', async () => {
  answers.question_state = () => ok('tried')
  await run('place')
  expect(has('checkinQTried')).toBeTruthy()
  expect(has('checkinQStart')).toBeNull()
})

test('a second tap on Start or on an option sends nothing more', async () => {
  const start = deferred(), answer = deferred()
  answers.question_start = () => start.promise
  answers.question_answer = () => answer.promise
  await run('place')
  const button = screen.getByText(t('checkinQStart', L))
  // The handler itself, twice inside one act: no redraw takes the button away in between.
  let pressable = button
  while (!pressable.props.onClick) pressable = pressable.parent
  const event = { persist: () => {}, currentTarget: 1, target: 1, nativeEvent: {}, stopPropagation: () => {} }
  await act(async () => { pressable.props.onClick(event); pressable.props.onClick(event) })
  await flush()
  expect(calls('question_start')).toHaveLength(1)
  await act(async () => start.resolve(ok(Q)))
  await flush()
  await press('Green')
  await press('Red')
  expect(calls('question_answer')).toHaveLength(1)
})

test('in split screen Start calls nothing; full screen clears the line', async () => {
  Platform.OS = 'android'
  await run('place')
  await size(384, 412)
  await press(t('checkinQStart', L))
  expect(calls('question_start')).toHaveLength(0)
  expect(has('checkinQFullScreen')).toBeTruthy()
  await size(384, 853)
  expect(has('checkinQFullScreen')).toBeNull()
  await press(t('checkinQStart', L))
  expect(calls('question_start')).toHaveLength(1)
})

test('splitting during the question is treated as leaving', async () => {
  Platform.OS = 'android'
  await toQuestion()
  await size(384, 412)
  await flush(300)
  expect(has('checkinQLeft')).toBeNull()
  await flush(200)
  expect(has('checkinQLeft')).toBeTruthy()
  expect(calls('question_close')).toHaveLength(1)
})

test('a small size for about 20 ms does not close, and the next split still gets the whole settle', async () => {
  Platform.OS = 'android'
  await toQuestion()
  await size(384, 412)
  await flush(20)
  await size(384, 853)
  await flush(300)
  expect(screen.getByText(Q.question)).toBeTruthy()
  expect(calls('question_close')).toHaveLength(0)
  await size(384, 412)
  await flush(300)
  expect(has('checkinQLeft')).toBeNull()
  await flush(200)
  expect(has('checkinQLeft')).toBeTruthy()
  expect(calls('question_close')).toHaveLength(1)
})

test('a split entered through an intermediate size closes once, only after the settle', async () => {
  Platform.OS = 'android'
  await toQuestion()
  await size(384, 590)
  await flush(20)
  await size(384, 412)
  await flush(350)
  expect(has('checkinQLeft')).toBeNull()
  expect(calls('question_close')).toHaveLength(0)
  await flush(50)
  expect(has('checkinQLeft')).toBeTruthy()
  await flush(600)
  expect(calls('question_close')).toHaveLength(1)
})

test('a retried start is not sent into a split window', async () => {
  Platform.OS = 'android'
  answers.question_start = () => lost()
  await toQuestion()
  await size(384, 412)
  await press(t('uiRetry', L))
  expect(calls('question_start')).toHaveLength(1)
  expect(has('checkinQFullScreen')).toBeTruthy()
})

test.each([
  ['a passing size', [[384, 412], [384, 853]]],
  ['an unrecognised change', [[290, 645]]],
])('%s during the question does nothing', async (_, sizes) => {
  Platform.OS = 'android'
  await toQuestion()
  for (const s of sizes) { await size(...s); await flush(200) }
  await flush(600)
  expect(screen.getByText(Q.question)).toBeTruthy()
  expect(calls('question_close')).toHaveLength(0)
})

test.each([
  ['background then size', async () => { await emit('background'); await size(384, 412) }],
  ['size then background', async () => { await size(384, 412); await flush(100); await emit('background') }],
  ['both at once', async () => {
    await act(async () => {
      noteAppWindow({ nativeEvent: { layout: { width: 384, height: 412 } } })
      AppState.currentState = 'background'
      ;[...listeners].forEach(f => f('background'))
    })
  }],
])('leaving by %s ends once', async (_, move) => {
  Platform.OS = 'android'
  await toQuestion()
  await move()
  await flush(600)
  expect(has('checkinQLeft')).toBeTruthy()
  expect(calls('question_close')).toHaveLength(1)
})

describe.each(BOTH)('%s: closing the offer', entry => {
  test('Start during the slide-out starts nothing', async () => {
    await run(entry)
    const start = screen.getByText(t('checkinQStart', L))
    await fireEvent.press(screen.getAllByLabelText(t('uiClose', L)).at(-1))
    await fireEvent.press(start)
    await flush(600)
    expect(calls('question_start')).toHaveLength(0)
    expect(modals()).toHaveLength(0)
  })
})

test('a state reply during the slide-out of the nearby list opens nothing', async () => {
  const wait = deferred()
  answers.question_state = () => wait.promise
  await run('nearby')
  await fireEvent.press(screen.getAllByLabelText(t('uiClose', L)).at(-1))
  await act(async () => wait.resolve(ok('ready')))
  expect(screen.queryByText(t('checkinQHere', L))).toBeNull()
  await flush(600)
  expect(modals()).toHaveLength(0)
})

test('the offer is headed and announced', async () => {
  await run('nearby')
  expect(has('checkinQHave')).toBeTruthy()
  expect(AccessibilityInfo.announceForAccessibility).toHaveBeenCalledWith(
    `${t('checkinQHere', L)} ${t('checkinQHave', L)}. ${tCount('checkinQHow', 20, L)} ${t('checkinQLeave', L)}`)
})

test('the leaving warning is on the first card, while it loads and while the clock runs', async () => {
  const wait = deferred()
  answers.question_start = () => wait.promise
  await run('place')
  expect(has('checkinQLeave')).toBeTruthy()
  await press(t('checkinQStart', L))
  expect(has('checkinQLoading')).toBeTruthy()
  expect(has('checkinQLeave')).toBeTruthy()
  await act(async () => wait.resolve(ok(Q)))
  await flush()
  expect(has('checkinQLook')).toBeTruthy()
})

test('the warning says the same on both cards in all nine languages', () => {
  const langs = LANGUAGES.map(l => l.key)
  expect(new Set(langs.map(l => t('checkinQLeave', l))).size).toBe(9)
  for (const lang of langs) {
    expect(t('checkinQLook', lang).endsWith(`. ${t('checkinQLeave', lang)}`)).toBe(true)
    expect(t('checkinQLeave', lang).length).toBeGreaterThan(20)
  }
})

describe('the screen stays on only while the question runs', () => {
  const awake = () => mockAwake.on.size === 1

  test('off on the first card, on from Start', async () => {
    const wait = deferred()
    answers.question_start = () => wait.promise
    await run('place')
    expect(mockAwake.log).toEqual([])
    await press(t('checkinQStart', L))
    expect(awake()).toBe(true)
    await act(async () => wait.resolve(ok(Q)))
    await flush()
    expect(mockAwake.log).toEqual(['on'])
  })

  test('still on behind the close confirm', async () => {
    await toQuestion()
    await x()
    expect(has('checkinQCloseYes')).toBeTruthy()
    expect(awake()).toBe(true)
  })

  test.each([
    ['an answer', () => press('Red')],
    ['time up', () => flush(21000)],
    ['confirming Close', async () => { await x(); await press(t('checkinQCloseYes', L)) }],
    ['leaving the app', () => emit('background')],
    ['the screen going away', () => screen.unmount()],
  ])('released by %s', async (_, end) => {
    await toQuestion()
    expect(awake()).toBe(true)
    await end()
    await flush()
    expect(mockAwake.log).toEqual(['on', 'off'])
  })

  test('released by a failed start, on again for the retry', async () => {
    answers.question_start = lost
    await toQuestion()
    await flush(20000)
    expect(has('checkinQNoSignal')).toBeTruthy()
    expect(awake()).toBe(false)
    answers.question_start = () => ok(Q)
    await press(t('uiRetry', L))
    expect(awake()).toBe(true)
  })

  test('a build without the native part still runs the question', async () => {
    mockAwake.missing = true
    await toQuestion()
    expect(screen.getByText(Q.question)).toBeTruthy()
    expect(mockAwake.log).toEqual([])
  })
})

test('inactive never closes; background closes once', async () => {
  await toQuestion()
  await emit('inactive')
  expect(screen.getByText(Q.question)).toBeTruthy()
  expect(calls('question_close')).toHaveLength(0)
  await emit('background')
  await emit('background')
  await emit('active')
  expect(has('checkinQLeft')).toBeTruthy()
  expect(calls('question_close')).toHaveLength(1)
  expect(calls('question_answer')).toHaveLength(0)
})

test('two background events before a redraw close once', async () => {
  await toQuestion()
  await act(async () => { AppState.currentState = 'background'; [...listeners].forEach(f => { f('background'); f('background') }) })
  await flush()
  expect(calls('question_close')).toHaveLength(1)
})

test('another account signing in during a question closes it and takes the card away', async () => {
  await toQuestion()
  await screen.rerender(<CheckinAction place={PLACE} session={{ user: { id: 'u2' } }} lang={L} />)
  await flush(600)
  expect(screen.queryByText(Q.question)).toBeNull()
  expect(modals()).toHaveLength(0)
  expect(calls('question_close')).toEqual([{ p_attempt_id: 'a1' }])
})

test('a close that failed is tried once more on return', async () => {
  answers.question_close = () => lost()
  await toQuestion()
  await emit('background')
  await emit('active')
  await emit('background')
  await emit('active')
  expect(calls('question_close')).toHaveLength(2)
})

test.each([['leaving the app', () => emit('background')], ['confirming Close', async () => { await x(); await press(t('checkinQCloseYes', L)) }]])(
  '%s while the question is on its way closes the late attempt and never shows it', async (_, move) => {
    const wait = deferred()
    answers.question_start = () => wait.promise
    await toQuestion()
    await move()
    await act(async () => wait.resolve(ok(Q)))
    await flush()
    expect(calls('question_close')).toEqual([{ p_attempt_id: 'a1' }])
    expect(screen.queryByText(Q.question)).toBeNull()
  })

test.each(BOTH)('%s: unmounting during a question closes it', async entry => {
  await toQuestion(entry)
  await screen.unmount()
  await flush()
  expect(calls('question_close')).toHaveLength(1)
})

test('a lost start is retried with the same request id', async () => {
  answers.question_start = jest.fn().mockReturnValueOnce(lost()).mockReturnValue(ok(Q))
  await toQuestion()
  expect(has('checkinQNoSignal')).toBeTruthy()
  await press(t('uiRetry', L))
  expect(calls('question_start').map(a => a.p_request_id)).toEqual(['req-1', 'req-1'])
  expect(screen.getByText(Q.question)).toBeTruthy()
})

test.each([['NO_QUESTION', 'checkinQGone'], ['ALREADY_ASKED', 'checkinQTried'], ['BANNED', 'checkinNotAllowed'], ['AUTH_REQUIRED', 'drawSignInRetry']])(
  'a start refused with %s ends on one line', async (code, key) => {
    answers.question_start = () => refused(code)
    await toQuestion()
    expect(has(key)).toBeTruthy()
    expect(has('checkinQOk')).toBeTruthy()
  })

test('a lost answer is retried once, then by hand with the same choice; a late one says so', async () => {
  answers.question_answer = jest.fn()
    .mockReturnValueOnce(lost()).mockReturnValueOnce(lost())
    .mockReturnValue(ok({ result: 'timeout', story: null, tickets_added: 0 }))
  await toQuestion()
  await press('Blue')
  expect(calls('question_answer')).toHaveLength(2)
  expect(has('checkinQNotSent')).toBeTruthy()
  await press(t('uiRetry', L))
  expect(calls('question_answer').map(a => a.p_choice)).toEqual([2, 2, 2])
  expect(has('checkinQLate')).toBeTruthy()
})

test('time runs out: waits, asks with no choice, asks again after BAD_CHOICE', async () => {
  answers.question_answer = jest.fn().mockReturnValueOnce(refused('BAD_CHOICE')).mockReturnValue(ok({ result: 'timeout', story: STORY, tickets_added: 0 }))
  await toQuestion()
  await flush(20000)
  expect(has('checkinQStoryLoading')).toBeTruthy()
  expect(calls('question_answer')).toHaveLength(0)
  await flush(3500)
  expect(calls('question_answer')).toEqual([{ p_attempt_id: 'a1', p_choice: null, p_lang: L }])
  await flush(1100)
  expect(screen.getByText(STORY)).toBeTruthy()
  expect(has('checkinQTimeUp')).toBeTruthy()
  expect(has('checkinQLate')).toBeNull()
})

test('time runs out with no signal: settles without a story after three tries', async () => {
  answers.question_answer = () => lost()
  await toQuestion()
  await flush(40000)
  expect(calls('question_answer')).toHaveLength(3)
  expect(has('checkinQDone')).toBeTruthy()
  expect(has('checkinQStory')).toBeNull()
})

test('time runs out while the confirm is open: the confirm goes', async () => {
  await toQuestion()
  await x()
  await flush(21000)
  expect(has('checkinQCloseAsk')).toBeNull()
  expect(has('checkinQStoryLoading')).toBeTruthy()
  expect(calls('question_close')).toHaveLength(0)
})

test('with a screen reader: 40 seconds, said at 20', async () => {
  AccessibilityInfo.isScreenReaderEnabled.mockResolvedValue(true)
  answers.question_start = () => ok({ ...Q, seconds: 40 })
  await run('place')
  expect(screen.getByText(tCount('checkinQHow', 40, L))).toBeTruthy()
  await press(t('checkinQStart', L))
  expect(calls('question_start')[0].p_more_time).toBe(true)
  await flush(20000)
  expect(AccessibilityInfo.announceForAccessibility).toHaveBeenCalledWith(tCount('checkinQSecondsLeft', 20, L))
})

const secondsShown = n => screen.queryByLabelText(tCount('checkinQSecondsLeft', n, L))
const backdrop = async () => { await fireEvent.press(screen.getAllByLabelText(t('uiClose', L), { includeHiddenElements: true })[0]); await flush(600) }
const slowStart = async ms => {
  const wait = deferred()
  answers.question_start = () => wait.promise
  await toQuestion()
  await flush(ms)
  await act(async () => wait.resolve(ok(Q)))
  await flush()
}

test('a slow start reply shortens the shown time', async () => {
  await slowStart(6000)
  expect(secondsShown(16)).toBeTruthy()
  expect(secondsShown(20)).toBeNull()
})

test('time-up keeps asking until the server\'s time has surely passed', async () => {
  let serverEnd = Infinity
  answers.question_answer = () => (Date.now() < serverEnd ? refused('BAD_CHOICE') : ok({ result: 'timeout', story: STORY, tickets_added: 0 }))
  await slowStart(6000)
  serverEnd = Date.now() + 23000
  await flush(40000)
  expect(calls('question_answer').length).toBeGreaterThan(3)
  expect(screen.getByText(STORY)).toBeTruthy()
})

describe.each(BOTH)('%s: closing while the answer is on its way', entry => {
  const sending = async () => { answers.question_answer = () => new Promise(() => {}); await toQuestion(entry); await press('Green') }
  const notSent = async () => { answers.question_answer = () => lost(); await toQuestion(entry); await press('Green') }

  test.each([['sending, X', sending, x], ['sending, back', sending, back], ['not sent, X', notSent, x], ['not sent, back', notSent, back]])(
    '%s closes at once; the outside tap does not', async (_, reach, close) => {
      await reach()
      await backdrop()
      expect(modals()).toHaveLength(1)
      await close()
      expect(has('checkinQCloseAsk')).toBeNull()
      expect(modals()).toHaveLength(0)
      expect(calls('question_close')).toHaveLength(0)
    })
})

test('the dead backdrop is hidden from the screen reader only while the sheet is locked', async () => {
  // Read off the element: the testing library already counts the backdrop as hidden beside a modal view.
  const props = () => screen.getAllByLabelText(t('uiClose', L), { includeHiddenElements: true })[0].props
  await run('place')
  expect(props().accessibilityElementsHidden).toBeUndefined()
  expect(props().importantForAccessibility).toBeUndefined()
  await press(t('checkinQStart', L))
  expect(props().accessibilityElementsHidden).toBe(true)
  expect(props().importantForAccessibility).toBe('no-hide-descendants')
})

test('a late locate never brings an old card back on the next open', async () => {
  const first = deferred()
  mockPerm.mockReturnValueOnce(first.promise)
  await ENTRIES.nearby.mount()
  await press(t('checkinCta', L))
  await x()
  await press(t('checkinCta', L))
  await press('Made-up Tower')
  await flush(600)
  expect(has('checkinQHere')).toBeTruthy()
  await x()
  await act(async () => first.resolve({ status: 'granted' }))
  await flush(600)
  await press(t('checkinCta', L))
  expect(has('checkinQHere')).toBeNull()
  expect(screen.getByText('Made-up Tower')).toBeTruthy()
})
