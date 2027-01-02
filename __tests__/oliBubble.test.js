// Home's floating Oli: where it rests, what a saved spot may do, tap versus drag, and the tutorial states.
// PanResponder's callbacks are captured and called directly; the gesture system itself is not exercised.
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }))
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 40, bottom: 0, left: 0, right: 0 }) }))
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'))
jest.mock('../utils/useReduceMotion', () => () => true)   // no springs: every move lands at once

import { render, screen, act, fireEvent } from '@testing-library/react-native'
import { PanResponder, StyleSheet } from 'react-native'
import AsyncStorage from '@react-native-async-storage/async-storage'
import OliBubble, { OLI_BUBBLE_POS_KEY } from '../components/home/redesign/OliBubble'
import { t } from '../constants/i18n'

// Layer 400 x 800, top inset 40, 44pt top row, 56pt bubble, 16 from the edge, 8 gap, bar 64 high sitting 20 up.
const REST = { x: 328, y: 720 }
const MIN_Y = 92
const LEFT_X = 16

let gesture
beforeEach(async () => {
  await AsyncStorage.clear()
  jest.clearAllMocks()
  jest.spyOn(PanResponder, 'create').mockImplementation(config => { gesture = config; return { panHandlers: {} } })
})

const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() }) }
const bubble = () => screen.getByLabelText(t('homeOliTitle', 'English'), { includeHiddenElements: true })
const layer = () => {
  let n = bubble().parent
  while (n && !n.props.onLayout) n = n.parent
  return n
}
const measure = async () => act(async () => { fireEvent(layer(), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 800 } } }) })
const element = extra => <OliBubble lang="English" onPress={() => {}} {...extra} />
// The animated transform is read on render, so render again before looking.
const open = async (extra, { saved, measured = true } = {}) => {
  if (saved !== undefined) await AsyncStorage.setItem(OLI_BUBBLE_POS_KEY, saved)
  AsyncStorage.setItem.mockClear()
  const view = await render(element(extra))
  await flush()
  if (measured) await measure()
  const redraw = () => view.rerender(element(extra))
  await redraw()
  return redraw
}
const style = () => StyleSheet.flatten(bubble().props.style)
const at = () => {
  const tr = Object.assign({}, ...style().transform)
  return { x: tr.translateX, y: tr.translateY }
}

test('invisible until the layer is measured, then visible at the resting place of the real size', async () => {
  const redraw = await open({}, { measured: false })
  expect(style().opacity).toBe(0)
  await measure(); await redraw()
  expect(style().opacity).toBe(1)
  expect(at()).toEqual(REST)
})

test('a corrupt saved value falls back to the resting place', async () => {
  await open({}, { saved: '{not json' })
  expect(style().opacity).toBe(1)
  expect(at()).toEqual(REST)
})

test('a saved y outside the screen is clamped, on either edge', async () => {
  await open({}, { saved: JSON.stringify({ edge: 'right', y: 5000 }) })
  expect(at()).toEqual(REST)
  await screen.unmount()
  await open({}, { saved: JSON.stringify({ edge: 'left', y: -300 }) })
  expect(at()).toEqual({ x: LEFT_X, y: MIN_Y })
})

test('a spot saved over the top row (bell, menu) comes down below it, and a drag stops there', async () => {
  await open({}, { saved: JSON.stringify({ edge: 'right', y: 48 }) })
  expect(at()).toEqual({ x: REST.x, y: MIN_Y })
  await screen.unmount()
  await AsyncStorage.clear()
  const redraw = await open({})
  await act(async () => { gesture.onPanResponderGrant(); gesture.onPanResponderRelease(null, { dx: 0, dy: -2000 }) })
  await redraw()
  expect(at()).toEqual({ x: REST.x, y: MIN_Y })
  expect(JSON.parse(AsyncStorage.setItem.mock.calls[0][1])).toEqual({ edge: 'right', y: MIN_Y })
})

test('with reduce motion a press dims the bubble, and release or a lost gesture restores it', async () => {
  await open({})
  for (const end of [() => gesture.onPanResponderRelease(null, { dx: 0, dy: 0 }), () => gesture.onPanResponderTerminate()]) {
    await act(async () => { gesture.onPanResponderGrant() })
    expect(style().opacity).toBe(0.7)
    await act(async () => { end() })
    expect(style().opacity).toBe(1)
  }
})

test('a release within the slop presses and saves nothing', async () => {
  const onPress = jest.fn()
  const redraw = await open({ onPress })
  await act(async () => { gesture.onPanResponderGrant(); gesture.onPanResponderRelease(null, { dx: 8, dy: -8 }) })
  await redraw()
  expect(onPress).toHaveBeenCalledTimes(1)
  expect(AsyncStorage.setItem).not.toHaveBeenCalled()
  expect(at()).toEqual(REST)
})

test('a real drag saves edge and y, and does not press', async () => {
  const onPress = jest.fn()
  const redraw = await open({ onPress })
  await act(async () => { gesture.onPanResponderGrant(); gesture.onPanResponderRelease(null, { dx: -300, dy: -100 }) })
  await redraw()
  expect(onPress).not.toHaveBeenCalled()
  expect(AsyncStorage.setItem).toHaveBeenCalledTimes(1)
  expect(AsyncStorage.setItem.mock.calls[0][0]).toBe(OLI_BUBBLE_POS_KEY)
  expect(JSON.parse(AsyncStorage.setItem.mock.calls[0][1])).toEqual({ edge: 'left', y: 620 })
  expect(at()).toEqual({ x: LEFT_X, y: 620 })
})

test('dropped just above the resting place it settles into it; further up it stays', async () => {
  const redraw = await open()
  await act(async () => { gesture.onPanResponderGrant(); gesture.onPanResponderRelease(null, { dx: -12, dy: -20 }) })
  await redraw()
  expect(at()).toEqual(REST)
  await act(async () => { gesture.onPanResponderGrant(); gesture.onPanResponderRelease(null, { dx: 0, dy: -40 }) })
  await redraw()
  expect(at()).toEqual({ x: REST.x, y: REST.y - 40 })
})

test('dropped into place it follows the bar when the phone\'s navigation bar changes, also after a restart', async () => {
  const redraw = await open()
  await act(async () => { gesture.onPanResponderGrant(); gesture.onPanResponderRelease(null, { dx: -12, dy: -20 }) })
  const saved = AsyncStorage.setItem.mock.calls[0][1]
  expect(JSON.parse(saved)).toEqual({ edge: 'right', y: null })
  await act(async () => { fireEvent(layer(), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 840 } } }) })
  await redraw()
  expect(at()).toEqual({ x: REST.x, y: REST.y + 40 })
  await screen.unmount()
  await open({}, { saved })
  expect(at()).toEqual(REST)
})

test("coach 'hide' is invisible and takes no touches", async () => {
  await open({ coach: 'hide' })
  expect(style().opacity).toBe(0)
  expect(layer().props.pointerEvents).toBe('none')
})

test("coach 'show' is visible and still takes no touches", async () => {
  await open({ coach: 'show' })
  expect(style().opacity).toBe(1)
  expect(layer().props.pointerEvents).toBe('none')
})
