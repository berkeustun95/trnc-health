// The first-check-in name sheet (follow-up to #885). Jest has no layout and no real keyboard: these prove the wiring (what scrolls,
// what stays under it, which keyboard events move the sheet), not what a phone shows.
jest.mock('@expo/vector-icons', () => new Proxy({}, { get: () => () => null }))
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 20, bottom: 0, left: 0, right: 0 }) }))
jest.mock('expo-location', () => ({ Accuracy: { Highest: 6 } }))
jest.mock('../lib/supabase', () => ({ supabase: {} }))
jest.mock('../utils/locationServices', () => ({ askedFix: jest.fn() }))
jest.mock('../utils/permissionPrimer', () => ({ requestWithPrimer: jest.fn() }))
jest.mock('../utils/checkins', () => ({ CHECKIN_ACCURACY_M: 50 }))
let mockName = null
jest.mock('../components/DisplayNameCheck', () => ({ useDisplayNameCheck: () => [mockName, () => {}], displayNameSaveError: jest.fn(), NameFeedback: () => null }))
jest.mock('../components/ui', () => ({ Button: require('../components/ui/Button').default, BottomSheet: require('../components/ui/BottomSheet').default }))
jest.mock('../components/ui/haptics', () => ({ haptic: () => {} }))

import React from 'react'
import fs from 'fs'
import path from 'path'
import { Keyboard, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import TestRenderer, { act } from 'react-test-renderer'
import { CheckinNoticeSheet } from '../components/checkins/CheckinAction'
import BottomSheet from '../components/ui/BottomSheet'
import Button from '../components/ui/Button'
import { t, LANGUAGES } from '../constants/i18n'

const L = 'Turkish'
const realOS = Platform.OS
let r, heard
const mount = el => { act(() => { r = TestRenderer.create(el) }); return r }
const sheet = (over = {}) => mount(<CheckinNoticeSheet visible uid="u" currentName={null} lang={L} onClose={() => {}} onAccepted={() => {}} {...over} />)
const inside = (node, Type) => { for (let p = node.parent; p; p = p.parent) if (p.type === Type) return true; return false }
beforeEach(() => {
  mockName = null; heard = {}
  jest.spyOn(Keyboard, 'addListener').mockImplementation((ev, fn) => { heard[ev] = fn; return { remove() {} } })
})
afterEach(() => { act(() => r?.unmount()); r = null; Platform.OS = realOS; jest.restoreAllMocks() })

test('the notice and the field scroll; the confirm button stays under the scroll area', () => {
  sheet()
  expect(inside(r.root.findByType(TextInput), ScrollView)).toBe(true)
  expect(inside(r.root.findAll(n => n.type === Text && n.props.children === t('checkinNoticeBody', L))[0], ScrollView)).toBe(true)
  const btn = r.root.findAllByType(Button).find(b => b.props.title === t('checkinNoticeConfirm', L))
  expect(inside(btn, ScrollView)).toBe(false)
  expect(StyleSheet.flatten(r.root.findByType(ScrollView).props.style).flexShrink).toBe(1)
})

test('the first tap reaches the button: the sheet and the place page both keep taps', () => {
  sheet()
  expect(r.root.findByType(ScrollView).props.keyboardShouldPersistTaps).toBe('handled')
  const page = fs.readFileSync(path.join(__dirname, '../screens/ExploreProfileScreen.js'), 'utf8')
  expect(page).toMatch(/KEEP_TAPS = \{ keyboardShouldPersistTaps: 'handled' \}/)
  const scaffold = page.slice(page.indexOf('<DetailScaffold'), page.indexOf('</DetailScaffold>'))
  expect(scaffold).toContain('scrollProps={KEEP_TAPS}')
  expect(scaffold).toContain('<CheckinAction')
})

test.each([['ios', 'keyboardWillChangeFrame', 'keyboardWillHide'], ['android', 'keyboardDidShow', 'keyboardDidHide']])('%s: the sheet follows the keyboard', (os, show, hide) => {
  Platform.OS = os
  sheet()
  expect(Object.keys(heard)).toEqual(expect.arrayContaining([show, hide]))
})

test('a sheet with the plain liftForKeyboard still does nothing on iPhone', () => {
  Platform.OS = 'ios'
  mount(<BottomSheet visible title="T" lang={L} liftForKeyboard onClose={() => {}}><Text>x</Text></BottomSheet>)
  expect(heard).toEqual({})
})

test('while typing, a shrinking sheet or new feedback scrolls to the field; otherwise it leaves the scroll alone', () => {
  sheet()
  const sv = r.root.findByType(ScrollView), input = r.root.findByType(TextInput)
  const block = r.root.findAll(n => n.type === View && n.props.onLayout && n.findAllByType(TextInput).length === 1 && inside(n, ScrollView) && !n.findAllByType(ScrollView).length).pop()
  const scrollTo = jest.fn()
  const ref = sv._fiber.ref ?? sv._fiber.memoizedProps.ref
  expect(ref).toBeTruthy()
  ref.current = { scrollTo }
  act(() => { block.props.onLayout({ nativeEvent: { layout: { y: 300 } } }); input.props.onLayout({ nativeEvent: { layout: { y: 24 } } }) })
  act(() => { sv.props.onLayout() })
  expect(scrollTo).not.toHaveBeenCalled()
  act(() => { input.props.onFocus(); sv.props.onLayout(); sv.props.onContentSizeChange() })
  expect(scrollTo).toHaveBeenCalledTimes(2)
  expect(scrollTo.mock.calls[0][0].y).toBe(324)
  act(() => { input.props.onBlur(); sv.props.onContentSizeChange() })
  expect(scrollTo).toHaveBeenCalledTimes(2)
})

test('large text: title and button are capped, the button may take two lines, the notice is not capped', () => {
  sheet()
  const text = s => r.root.findAll(n => n.type === Text && n.props.children === s)[0].props
  expect(text(t('checkinNoticeTitle', L)).maxFontSizeMultiplier).toBe(1.3)
  expect(text(t('checkinNoticeConfirm', L))).toMatchObject({ maxFontSizeMultiplier: 1.3, numberOfLines: 2 })
  expect(text(t('checkinNoticeBody', L)).maxFontSizeMultiplier).toBeUndefined()
})

test('there are nine languages, and each has its own notice text', () => {
  expect(new Set(LANGUAGES.map(l => t('checkinNoticeBody', l.key))).size).toBe(9)
})

test.each(LANGUAGES.map(l => l.key))('%s: title, notice, label and button all show', lang => {
  sheet({ lang })
  for (const k of ['checkinNoticeTitle', 'checkinNoticeBody', 'checkinNameLabel', 'checkinNoticeConfirm']) {
    expect(r.root.findAll(n => n.type === Text && n.props.children === t(k, lang)).length).toBeGreaterThan(0)
  }
})
