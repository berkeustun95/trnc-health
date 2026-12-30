// On a 360x640 phone the nine language rows are taller than the sheet: without a list that shrinks and scrolls, German
// and Persian sit below the screen and cannot be chosen (found on the test phone, 29 Dec 2026).
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }))
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }))
jest.mock('expo-updates', () => ({}))

import React from 'react'
import { ScrollView, StyleSheet } from 'react-native'
import TestRenderer, { act } from 'react-test-renderer'
import { LanguageSheet } from '../components/shell/Sheets'
import { LANGUAGES } from '../constants/i18n'

test('every language row is inside a list that shrinks to the sheet and scrolls', () => {
  const onSelect = jest.fn()
  let r
  act(() => { r = TestRenderer.create(<LanguageSheet visible lang="Turkish" onClose={() => {}} onSelect={onSelect} />) })
  const lists = r.root.findAllByType(ScrollView)
  expect(lists).toHaveLength(1)
  expect(StyleSheet.flatten(lists[0].props.style).flexShrink).toBe(1)
  const rows = lists[0].findAll(n => n.props.accessibilityRole === 'radio' && typeof n.props.onPress === 'function' && n.props.activeOpacity !== undefined && typeof n.type !== 'string')
  const picked = new Set()
  rows.forEach(n => { act(() => n.props.onPress()); picked.add(onSelect.mock.calls.at(-1)[0]) })
  expect([...picked]).toEqual(LANGUAGES.map(l => l.key))
})
