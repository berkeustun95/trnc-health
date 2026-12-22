// Feel pass: the small controls measured under 44 dp on the test phone (22 Dec 2026) now take a 44 dp tap.
import React from 'react'
import renderer, { act } from 'react-test-renderer'
import { StyleSheet, TouchableOpacity } from 'react-native'

jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null, Feather: () => null, MaterialCommunityIcons: () => null }))
jest.mock('../components/home/ModuleTile', () => () => null)

const { TAP } = require('../constants/theme')
const { t } = require('../constants/i18n')

const pressableWith = (tree, text) => tree.root.findAll(n => n.type === TouchableOpacity && n.findAll(c => c.props.children === text).length > 0)[0]

test('favourites sheet: Bitti, Kutuyu temizle and Otomatik sırala are 44 tall on their own box', () => {
  const Sheet = require('../components/home/FavouritesEditSheet').default
  let tree
  act(() => { tree = renderer.create(<Sheet visible pins={new Array(8).fill(null)} usage={{}} visibleIds={[]} lang="Turkish" onSave={() => {}} onClose={() => {}} />) })
  for (const key of ['favDone', 'favClearSlot', 'favReset']) {
    const node = pressableWith(tree, t(key, 'Turkish'))
    expect([key, node && StyleSheet.flatten(node.props.style)?.minHeight]).toEqual([key, TAP])
    expect([key, node.props.hitSlop]).toEqual([key, undefined])   // a hitSlop cannot reach past the row on Android
  }
  expect(StyleSheet.flatten(pressableWith(tree, t('favDone', 'Turkish')).props.style).minWidth).toBe(TAP)
  // Wrapped (2x text, Spanish, on the phone): the two 44 dp boxes overlapped by 17 dp with rowGap 8.
  const clear = pressableWith(tree, t('favClearSlot', 'Turkish'))
  const row = StyleSheet.flatten(clear.parent.props.style)
  const box = StyleSheet.flatten(clear.props.style)
  expect(18 + row.rowGap).toBeGreaterThanOrEqual(box.minHeight)   // 18 = the row's layout height per button
  expect(box.minHeight + 2 * box.marginVertical).toBe(18)
})

test('a dropdown pill reaches 44 tall unless the screen gives its own touch area', () => {
  const { FilterPill } = require('../components/FilterDropdown')
  let tree
  act(() => { tree = renderer.create(<FilterPill label="Kategori" text="Kategori" onPress={() => {}} />) })
  const node = tree.root.findByType(TouchableOpacity)
  const DRAWN = 38   // the pill's height read off the test phone (uiautomator, 22 Dec 2026)
  expect(StyleSheet.flatten(node.props.style).paddingVertical).toBe(8)   // the pill measured with this padding
  expect(DRAWN + node.props.hitSlop.top + node.props.hitSlop.bottom).toBeGreaterThanOrEqual(TAP)
  const own = { top: 9, bottom: 9 }
  act(() => { tree.update(<FilterPill label="Kategori" text="Kategori" hitSlop={own} onPress={() => {}} />) })
  expect(tree.root.findByType(TouchableOpacity).props.hitSlop).toBe(own)
})

test('only the weekend picks row flips from its label; consent and privacy switches stay switch-only', () => {
  const fs = require('fs'), path = require('path')
  const profile = fs.readFileSync(path.join(__dirname, '../screens/ProfileScreen.js'), 'utf8')
  const badges = fs.readFileSync(path.join(__dirname, '../components/RouteBadges.js'), 'utf8')
  expect(profile).toContain('onPress={() => toggleWeekend(!weekendOn)}')
  // The row is the one switch screen readers see; the inner Switch would be a second, unlabelled one.
  const row = profile.slice(profile.indexOf('onPress={() => toggleWeekend(!weekendOn)}'), profile.indexOf('</TouchableOpacity>', profile.indexOf('toggleWeekend(!weekendOn)')))
  expect(row).toContain('importantForAccessibility="no-hide-descendants"')
  expect(row).toContain('accessibilityElementsHidden')
  // Berke, 22 Dec 2026 (option B): marketing, Student Hub listing and public badges keep switch-only taps.
  expect(profile).not.toMatch(/onPress=\{[^}]*toggleMarketing/)
  expect(profile).not.toMatch(/onPress=\{[^}]*toggleListing/)
  expect(badges).not.toMatch(/onPress=\{[^}]*toggle/)
})
