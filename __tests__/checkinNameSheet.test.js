// The first-check-in name sheet (follow-up to #885). Jest has no layout and no real keyboard: these prove the wiring (what scrolls,
// what stays under it, which keyboard events move the sheet), not what a phone shows.
jest.mock('@expo/vector-icons', () => new Proxy({}, { get: () => () => null }))
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 20, bottom: 0, left: 0, right: 0 }) }))
jest.mock('expo-location', () => ({ Accuracy: { Highest: 6 } }))
let mockSave = { error: null }
jest.mock('../lib/supabase', () => ({ supabase: { from: () => ({ update: () => ({ eq: async () => mockSave }) }) } }))
jest.mock('../utils/locationServices', () => ({ askedFix: jest.fn() }))
jest.mock('../utils/permissionPrimer', () => ({ requestWithPrimer: jest.fn() }))
jest.mock('../utils/checkins', () => ({ CHECKIN_ACCURACY_M: 50 }))
let mockName = null
jest.mock('../components/DisplayNameCheck', () => ({ useDisplayNameCheck: () => { const [saved, set] = require('react').useState(null); return [saved ?? mockName, set] }, displayNameSaveError: jest.fn(), NameFeedback: () => null }))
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
import { NameFeedback, displayNameSaveError } from '../components/DisplayNameCheck'
import { t, LANGUAGES } from '../constants/i18n'

const L = 'Turkish'
const realOS = Platform.OS
let r, heard
const mount = el => { act(() => { r = TestRenderer.create(el) }); return r }
const sheet = (over = {}) => mount(<CheckinNoticeSheet visible uid="u" currentName={null} lang={L} onClose={() => {}} onAccepted={() => {}} {...over} />)
const inside = (node, Type) => { for (let p = node.parent; p; p = p.parent) if (p.type === Type) return true; return false }
beforeEach(() => {
  mockName = null; mockSave = { error: null }; heard = {}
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

const layout = (y, height = 0) => ({ nativeEvent: { layout: { y, height } } })
// Fakes one measured sheet: view 300 high, content 600 high, name block at 380, input 24 into it, feedback at 80.
function measured(over) {
  sheet(over)
  const sv = () => r.root.findByType(ScrollView), input = () => r.root.findByType(TextInput)
  const calls = { scrollTo: jest.fn(), flashScrollIndicators: jest.fn() }
  const ref = sv()._fiber.ref ?? sv()._fiber.memoizedProps.ref
  expect(ref).toBeTruthy()
  ref.current = calls
  const wrap = node => { let p = node.parent; while (!(p.type === View && p.props.onLayout)) p = p.parent; return p }
  act(() => {
    wrap(input()).props.onLayout(layout(380)); input().props.onLayout(layout(24))
    wrap(r.root.findByType(NameFeedback)).props.onLayout(layout(80))
    sv().props.onLayout(layout(0, 300)); sv().props.onContentSizeChange(0, 600)
  })
  return { sv, input, ...calls }
}

test('opening flashes the scroll bar once and does not scroll', () => {
  const m = measured()
  act(() => m.sv().props.onContentSizeChange(0, 610))
  expect(m.flashScrollIndicators).toHaveBeenCalledTimes(1)
  expect(m.scrollTo).not.toHaveBeenCalled()
})

test('while typing: a shrinking sheet scrolls to the field, never past the end; a growing one is left alone', () => {
  const m = measured()
  act(() => { m.input().props.onFocus(); m.sv().props.onLayout(layout(0, 120)) })
  expect(m.scrollTo).toHaveBeenLastCalledWith({ y: 404, animated: true })
  act(() => m.sv().props.onLayout(layout(0, 300)))
  expect(m.scrollTo).toHaveBeenCalledTimes(1)
  act(() => m.sv().props.onContentSizeChange(0, 610))
  expect(m.scrollTo).toHaveBeenLastCalledWith({ y: 310, animated: true })
  act(() => { m.input().props.onBlur(); m.sv().props.onContentSizeChange(0, 620) })
  expect(m.scrollTo).toHaveBeenCalledTimes(2)
})

test('a refused name: the reason is shown when field and reason do not fit together', () => {
  mockName = { status: 'taken', suggestions: [] }
  const m = measured()
  act(() => { m.input().props.onFocus(); m.sv().props.onLayout(layout(0, 120)) })
  expect(m.scrollTo).toHaveBeenLastCalledWith({ y: 460, animated: true })
})

test('a name still too short keeps the field in view', () => {
  mockName = { status: 'short' }
  const m = measured()
  act(() => { m.input().props.onFocus(); m.sv().props.onLayout(layout(0, 120)) })
  expect(m.scrollTo).toHaveBeenLastCalledWith({ y: 404, animated: true })
})

test('no connection at confirm: the error scrolls, only the button is under it, and typing or closing clears it', async () => {
  mockName = { status: 'available' }
  mockSave = { error: { message: 'x' }, status: 0 }
  const m = measured()
  const err = () => r.root.findAll(n => n.type === Text && n.props.children === t('checkinOffline', L))[0]
  const press = () => act(async () => { await r.root.findAllByType(Button).find(b => b.props.title === t('checkinNoticeConfirm', L)).props.onPress() })
  await press()
  expect(inside(err(), ScrollView)).toBe(true)
  expect(err().props.accessibilityLiveRegion).toBe('polite')
  act(() => { m.sv().props.onContentSizeChange(0, 700); err().props.onLayout(layout(620)) })
  expect(m.scrollTo).toHaveBeenLastCalledWith({ y: 400, animated: true })
  act(() => { m.input().props.onFocus(); m.sv().props.onLayout(layout(0, 120)) })
  expect(m.scrollTo).toHaveBeenLastCalledWith({ y: 404, animated: true })
  act(() => m.input().props.onChangeText('b'))
  expect(err()).toBeUndefined()
  await press()
  expect(err()).toBeTruthy()
  const props = r.root.findByType(CheckinNoticeSheet).props
  const late = r.root.findAllByType(Button).find(b => b.props.title === t('checkinNoticeConfirm', L)).props.onPress
  const press2 = () => act(async () => { await late() })   // a save that fails after the sheet was closed
  act(() => r.update(<CheckinNoticeSheet {...props} visible={false} />))
  await press2()
  await act(async () => { await new Promise(res => setTimeout(res, 600)) })   // the sheet has finished closing
  act(() => r.update(<CheckinNoticeSheet {...props} visible />))
  expect(r.root.findAllByType(TextInput).length).toBe(1)
  expect(err()).toBeUndefined()
})

test('picking a suggested name clears the error', async () => {
  mockName = { status: 'available' }
  mockSave = { error: { message: 'x' }, status: 0 }
  sheet()
  const err = () => r.root.findAll(n => n.type === Text && n.props.children === t('checkinOffline', L))[0]
  await act(async () => { await r.root.findAllByType(Button).find(b => b.props.title === t('checkinNoticeConfirm', L)).props.onPress() })
  expect(err()).toBeTruthy()
  act(() => r.root.findByType(NameFeedback).props.onPick('ada_2'))
  expect(err()).toBeUndefined()
  expect(r.root.findByType(TextInput).props.value).toBe('ada_2')
})

test('a name taken at the very moment of saving, keyboard closed: the reason comes into view, until the name changes', async () => {
  mockName = { status: 'available' }
  mockSave = { error: { code: '23505' }, status: 409 }
  displayNameSaveError.mockImplementation(async () => ({ status: 'race', suggestions: [] }))
  const m = measured()
  act(() => m.sv().props.onLayout(layout(0, 120)))
  expect(m.scrollTo).not.toHaveBeenCalled()
  await act(async () => { await r.root.findAllByType(Button).find(b => b.props.title === t('checkinNoticeConfirm', L)).props.onPress() })
  expect(m.scrollTo).toHaveBeenLastCalledWith({ y: 460, animated: true })
  act(() => m.sv().props.onContentSizeChange(0, 640))
  expect(m.scrollTo).toHaveBeenLastCalledWith({ y: 460, animated: true })
  m.scrollTo.mockClear()
  act(() => { m.input().props.onChangeText('b'); m.sv().props.onContentSizeChange(0, 610) })
  expect(m.scrollTo).not.toHaveBeenCalled()
})

test('the button row is never squeezed by the scroll area', () => {
  sheet()
  const btn = r.root.findAllByType(Button).find(b => b.props.title === t('checkinNoticeConfirm', L))
  expect(StyleSheet.flatten(btn.parent.props.style).flexShrink ?? 0).toBe(0)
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
