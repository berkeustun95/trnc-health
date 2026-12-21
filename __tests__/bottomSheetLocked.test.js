// BottomSheet `locked` (opt-in): the X is dimmed and disabled, and a sheet that is dragged while it becomes locked, or let go while locked, springs back.
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }))
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }))

import React from 'react'
import { Animated, PanResponder, Text } from 'react-native'
import TestRenderer, { act } from 'react-test-renderer'
import BottomSheet from '../components/ui/BottomSheet'

const realCreate = PanResponder.create
const closeBtn = r => r.root.findAll(n => n.props.accessibilityLabel === 'Close' && n.props.accessibilityState && n.props.accessibilityState.disabled !== undefined)[0]

function mount(locked) {
  let config
  jest.restoreAllMocks()
  jest.spyOn(PanResponder, 'create').mockImplementation(c => { config = c; return realCreate(c) })
  const spring = jest.spyOn(Animated, 'spring')
  let r
  act(() => { r = TestRenderer.create(<BottomSheet visible title="T" lang="English" locked={locked} onClose={() => {}}><Text>x</Text></BottomSheet>) })
  return { r, config: () => config, spring }
}
afterEach(() => jest.restoreAllMocks())

test('locked: the X is disabled (dimmed); unlocked sheets keep a live X', () => {
  const a = mount(true)
  expect(closeBtn(a.r).props.accessibilityState.disabled).toBe(true)
  const b = mount(false)
  expect(closeBtn(b.r).props.accessibilityState.disabled).toBe(false)
})

test('a sheet that becomes locked while it is being dragged springs back, and one let go while locked springs back', () => {
  const { r, config, spring } = mount(false)
  const c = config()
  act(() => { c.onPanResponderMove({}, { dy: 60 }) })
  expect(spring).not.toHaveBeenCalled()
  act(() => { r.update(<BottomSheet visible title="T" lang="English" locked onClose={() => {}}><Text>x</Text></BottomSheet>) })
  act(() => { c.onPanResponderMove({}, { dy: 90 }) })
  expect(spring).toHaveBeenCalledTimes(1)
  act(() => { c.onPanResponderRelease({}, { dy: 200, vy: 2 }) })
  expect(spring).toHaveBeenCalledTimes(2)
})

test('an unlocked sheet is unchanged: a short drag springs back on release, terminate does nothing', () => {
  const { config, spring } = mount(false)
  const c = config()
  act(() => { c.onPanResponderRelease({}, { dy: 20, vy: 0.1 }) })
  expect(spring).toHaveBeenCalledTimes(1)
  act(() => { c.onPanResponderTerminate({}, {}) })
  expect(spring).toHaveBeenCalledTimes(1)
})
