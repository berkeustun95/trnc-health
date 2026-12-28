// BottomSheet `covered` (opt-in): default sheets keep the modal flag and stay readable; a covered sheet hides itself from screen readers.
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }))
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }))

import React from 'react'
import { Text } from 'react-native'
import TestRenderer, { act } from 'react-test-renderer'
import BottomSheet from '../components/ui/BottomSheet'

function mount(extra) {
  let r
  act(() => { r = TestRenderer.create(<BottomSheet visible title="T" lang="English" onClose={() => {}} {...extra}><Text>x</Text></BottomSheet>) })
  return r
}
const modalNode = r => r.root.findAll(n => typeof n.type === 'string' && n.props.accessibilityViewIsModal !== undefined)[0]
const hidden = r => r.root.findAll(n => typeof n.type === 'string' && n.props.importantForAccessibility === 'no-hide-descendants').length

test('default (covered not passed): modal, nothing hidden', () => {
  const r = mount({})
  expect(modalNode(r).props.accessibilityViewIsModal).toBe(true)
  expect(hidden(r)).toBe(0)
})
test('covered: not modal, backdrop and sheet both hidden from screen readers', () => {
  const r = mount({ covered: true })
  expect(modalNode(r).props.accessibilityViewIsModal).toBe(false)
  expect(hidden(r)).toBe(2)
})
