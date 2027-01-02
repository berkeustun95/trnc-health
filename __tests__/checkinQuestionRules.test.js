// History question: the pure window rules, the reply readers and the two opt-in BottomSheet props. Made-up content.
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }))
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }))
jest.mock('../components/ui/haptics', () => ({ haptic: () => {} }))

import React from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { render, screen, fireEvent, act } from '@testing-library/react-native'
import BottomSheet from '../components/ui/BottomSheet'
import { windowKind, becameSmallWindow } from '../utils/appWindow'
import { questionState, startQuestion, answerQuestion } from '../utils/checkinQuestions'
import { t } from '../constants/i18n'

const L = 'English'
beforeEach(() => jest.useFakeTimers())
afterEach(() => jest.useRealTimers())
// One row per case: [name, expected, window, screen, over]. Add measured rows here.
const PHONE = [384, 853]
const TABLET = [1280, 800]
const NONE = { top: 0, bottom: 0 }
const BARS = { top: 30, bottom: 44 }
const size = ([width, height]) => ({ width, height })
const reading = (win, screenSize = PHONE, over = {}) =>
  ({ win: size(win), screen: size(screenSize), insets: NONE, os: 'android', keyboard: false, ...over })

test.each([
  ['measured full screen', null, [384, 853], PHONE],
  ['measured full screen without the bars', null, [384, 779], PHONE],
  ['bars read as insets', null, [384, 779], PHONE, { insets: BARS }],
  ['measured split', 'split', [384, 412], PHONE],
  ['measured floating window', 'floating', [326, 418], PHONE],
  ['50/50 split with insets', 'split', [384, 385], PHONE, { insets: { top: 30, bottom: 0 } }],
  ['70/30 split, large part', 'split', [384, 590], PHONE],
  ['70/30 split, small part', 'split', [384, 250], PHONE],
  ['tall narrow floating window', 'floating', [200, 600], PHONE],
  ['one-handed mode, scaled evenly', null, [290, 645], PHONE],
  ['smaller evenly scaled window', null, [230, 512], PHONE],
  ['letterboxed portrait app on a landscape tablet', null, [500, 800], TABLET],
  ['left/right split on a wide screen', null, [636, 800], TABLET],
  ['screen still portrait after a rotation', null, [853, 384], PHONE],
  ['screen still landscape after a rotation', null, [384, 853], [853, 384]],
  ['screen still folded after unfolding', null, [673, 780], PHONE],
  ['screen still unfolded after folding', null, [384, 780], [673, 841]],
  ['zero window', null, [0, 0], PHONE],
  ['zero height', null, [384, 0], PHONE],
  ['zero screen', null, [384, 412], [0, 0]],
  ['NaN window', null, [NaN, 412], PHONE],
  ['no window yet', null, [384, 412], PHONE, { win: null }],
  ['no insets', null, [384, 412], PHONE, { insets: undefined }],
  ['keyboard open', null, [384, 412], PHONE, { keyboard: true }],
  ['iOS', null, [384, 412], PHONE, { os: 'ios' }],
  ['a tall window that is only short of the screen by its bars', null, [384, 610], PHONE, { insets: BARS }],
  // Measured on emulators (dp): root, screen, insets.
  ['emulator fold, open', null, [852, 883], [852, 883], { insets: { top: 56, bottom: 32 } }],
  ['emulator folded while running, stale screen', null, [443, 994], [852, 883], { insets: { top: 62, bottom: 24 } }],
  ['emulator unfolded while running, stale screen', null, [852, 883], [443, 994], { insets: { top: 56, bottom: 32 } }],
  ['emulator folded split', 'split', [443, 448], [443, 994], { insets: { top: 0, bottom: 2 } }],
  ['emulator tablet landscape', null, [1280, 800], TABLET, { insets: { top: 24, bottom: 32 } }],
  ['emulator tablet side-by-side split', null, [635, 800], TABLET, { insets: { top: 24, bottom: 32 } }],
  ['emulator tablet upright', null, [800, 1280], [800, 1280], { insets: { top: 24, bottom: 32 } }],
  ['emulator tablet rotating, root late', null, [1280, 800], [800, 1280], { insets: { top: 24, bottom: 32 } }],
  ['emulator tablet upright split', 'split', [800, 635], [800, 1280], { insets: { top: 0, bottom: 32 } }],
])('window: %s -> %s', (_, kind, win, screenSize, over = {}) => {  // a default: a 5th parameter would be jest's done()
  expect(windowKind(reading(win, screenSize, over))).toBe(kind)
})

test('becoming small: a recognised window, clearly smaller than a start that was not one', () => {
  const start = { win: size(PHONE), kind: null }
  expect(becameSmallWindow(start, reading([384, 412]))).toBe(true)
  expect(becameSmallWindow(start, reading([853, 384], [853, 384]))).toBe(false)
  expect(becameSmallWindow(start, reading([290, 645]))).toBe(false)
  expect(becameSmallWindow({ win: size([384, 420]), kind: null }, reading([384, 412]))).toBe(false)
  expect(becameSmallWindow({ win: size(PHONE), kind: 'split' }, reading([384, 412]))).toBe(false)
  expect(becameSmallWindow({ win: null, kind: null }, reading([384, 412]))).toBe(false)
  expect(becameSmallWindow(null, reading([384, 412]))).toBe(false)
})

test('a fold during a question, read with the screen from before it, is not becoming small', () => {
  const start = { win: size([852, 883]), kind: null }
  expect(becameSmallWindow(start, reading([443, 994], [852, 883], { insets: { top: 62, bottom: 24 } }))).toBe(false)
})

const client = (data, error = null, status = 200) => ({ rpc: async () => ({ data, error, status }) })

test('the answer reader drops the right position', async () => {
  const res = await answerQuestion(client({ result: 'wrong', correct: 2, story: 'Made-up story.', tickets_added: 0 }), 'a', 1, L)
  expect(res).toEqual({ ok: true, code: null, result: 'wrong', story: 'Made-up story.', tickets: 0 })
})

test('an unreadable question is UNREADABLE, a refusal keeps its name, nothing throws', async () => {
  const good = { attempt_id: 'a', question: 'Made-up?', options: ['one', 'two', 'three'], seconds: 0 }
  expect((await startQuestion(client(good), {})).ok).toBe(true)
  for (const bad of [null, { ...good, options: ['one', 'two'] }, { ...good, options: ['one', 'two', ''] }, { ...good, seconds: -1 }]) {
    expect((await startQuestion(client(bad), {})).code).toBe('UNREADABLE')
  }
  expect((await startQuestion(client(null, { message: 'ALREADY_ASKED' }, 400), {})).code).toBe('ALREADY_ASKED')
  expect((await startQuestion(client(null, { message: 'failed to fetch' }, 0), {})).code).toBe('NETWORK')
  expect((await questionState({}, 'c')).code).toBe('UNKNOWN')
})

const sheet = props => (
  <BottomSheet visible title="T" lang={L} onClose={jest.fn()} {...props}><Text>body</Text></BottomSheet>
)
const x = () => screen.getAllByLabelText(t('uiClose', L), { includeHiddenElements: true }).at(-1)

test('another locked sheet is unchanged: the X is disabled and nothing is hidden', async () => {
  const onClose = jest.fn()
  await render(sheet({ locked: true, onClose }))
  expect(x().props.accessibilityState).toMatchObject({ disabled: true })
  await fireEvent.press(x())
  expect(onClose).not.toHaveBeenCalled()
  expect(JSON.stringify(screen.toJSON())).not.toContain('no-hide-descendants')
})

test('onLockedClose makes the X live without closing the sheet', async () => {
  const onClose = jest.fn(), onLockedClose = jest.fn()
  await render(sheet({ locked: true, onClose, onLockedClose }))
  await fireEvent.press(x())
  expect(onLockedClose).toHaveBeenCalledTimes(1)
  expect(onClose).not.toHaveBeenCalled()
  expect(screen.getByText('body')).toBeTruthy()
})

test('Android back on another sheet is unchanged: locked stays, unlocked closes', async () => {
  const onClose = jest.fn()
  const back = () => act(async () => { screen.container.queryAll(e => e.type === 'Modal')[0].props.onRequestClose() })
  await render(sheet({ locked: true, onClose }))
  await back()
  await act(() => jest.advanceTimersByTimeAsync(600))
  expect(onClose).not.toHaveBeenCalled()
  await screen.rerender(sheet({ onClose }))
  await back()
  await act(() => jest.advanceTimersByTimeAsync(600))
  expect(onClose).toHaveBeenCalledTimes(1)
})

test('with overlayModal the sheet is hidden from the screen reader only while the overlay is up', async () => {
  await render(sheet({ overlayModal: true, overlay: <View /> }))
  expect(JSON.stringify(screen.toJSON())).toContain('no-hide-descendants')
  expect(screen.queryByText('body')).toBeNull()
  await screen.rerender(sheet({ overlayModal: true, overlay: null }))
  expect(screen.getByText('body')).toBeTruthy()
})

test('a plain sheet gets no new accessibility props', async () => {
  await render(sheet())
  const hosts = screen.container.queryAll(e => typeof e.props.accessibilityViewIsModal === 'boolean'
    || StyleSheet.flatten(e.props.style)?.backgroundColor === 'rgba(0,0,0,0.45)')
  expect(hosts).toHaveLength(2)
  for (const host of hosts) {
    expect(Object.keys(host.props)).not.toContain('accessibilityElementsHidden')
    expect(Object.keys(host.props)).not.toContain('importantForAccessibility')
  }
  expect(hosts.filter(h => h.props.accessibilityViewIsModal === true)).toHaveLength(1)
})

test('onCloseStart is called once, before onClose', async () => {
  const order = []
  await render(sheet({ onClose: () => order.push('closed'), onCloseStart: () => order.push('start') }))
  await fireEvent.press(x())
  await fireEvent.press(x())
  expect(order[0]).toBe('start')
  expect(order.filter(o => o === 'start')).toHaveLength(1)
})
