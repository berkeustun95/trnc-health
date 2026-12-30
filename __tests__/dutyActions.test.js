// The duty card's call and directions buttons: text at full size, side by side where it fits, stacked where it does not.
import React from 'react'
import renderer, { act } from 'react-test-renderer'
import { readFileSync } from 'fs'
import { join } from 'path'
import { dutyActionsStacked, CALL_SHARE, BTN_PAD, numberWidth, LABEL_W } from '../utils/dutyActions'
import { isNarrowLayout } from '../utils/useNarrowLayout'
import { t } from '../constants/i18n'

const PHONE = '(0544) 444 44 44'   // the standard format at its widest

const mockRow = { id: 1, name: 'ALFA', address: 'Sokak', phone: '(0548) 888 88 88', open_from: '08:00', open_until: '00:00', region: 'Girne' }
jest.mock('../lib/supabase', () => ({
  supabase: {
    from: table => {
      const p = new Proxy({}, {
        get: (_, k) => k === 'then'
          ? (ok, bad) => Promise.resolve({ data: table === 'duty_list' ? [mockRow] : [], count: 0, error: null }).then(ok, bad)
          : () => p,
      })
      return p
    },
  },
}))
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true, default: { getItem: jest.fn(async () => null), setItem: jest.fn(async () => {}), removeItem: jest.fn(async () => {}) },
}))
jest.mock('../components/ui/ModuleScreen', () => {
  const { View, Text } = require('react-native')
  return { __esModule: true, CARD_BG: '#fff', default: ({ children }) => <View>{children}</View>, OnPhotoLabel: ({ children }) => <Text>{children}</Text> }
})
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null, Feather: () => null, MaterialCommunityIcons: () => null }))
jest.mock('../components/SplashStatusBar', () => () => null)
jest.mock('../components/PageBackground', () => () => null)
jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native')
  return { SafeAreaView: View, useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }
})
let mockWindow = { width: 360, height: 800, scale: 3, fontScale: 1 }
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ __esModule: true, default: () => mockWindow }))

const LATIN_ETC = ['Turkish', 'English', 'Russian', 'Greek', 'German', 'French', 'Spanish']

// Text width at 16pt from the font file itself (cmap format 4 + hmtx).
function measurer() {
  const b = readFileSync(join(__dirname, '../node_modules/@expo-google-fonts/inter/600SemiBold/Inter_600SemiBold.ttf'))
  const tab = {}
  for (let i = 0; i < b.readUInt16BE(4); i++) tab[b.toString('ascii', 12 + i * 16, 16 + i * 16)] = b.readUInt32BE(20 + i * 16)
  const glyph = {}
  for (let i = 0; i < b.readUInt16BE(tab.cmap + 2); i++) {
    const o = tab.cmap + b.readUInt32BE(tab.cmap + 8 + i * 8)
    if (b.readUInt16BE(o) !== 4) continue
    const n = b.readUInt16BE(o + 6) / 2
    for (let s = 0; s < n; s++) {
      const end = b.readUInt16BE(o + 14 + s * 2), from = b.readUInt16BE(o + 16 + n * 2 + s * 2)
      const delta = b.readInt16BE(o + 16 + n * 4 + s * 2), at = o + 16 + n * 6 + s * 2, range = b.readUInt16BE(at)
      for (let c = from; c <= end && c !== 0xFFFF; c++) glyph[c] = range ? b.readUInt16BE(at + range + (c - from) * 2) : (c + delta) & 0xFFFF
    }
  }
  const metrics = b.readUInt16BE(tab.hhea + 34), em = b.readUInt16BE(tab.head + 18)
  return text => [...text].reduce((sum, ch) => {
    const g = glyph[ch.codePointAt(0)]
    if (!g) throw new Error(`no glyph for ${ch}`)
    return sum + b.readUInt16BE(tab.hmtx + Math.min(g, metrics - 1) * 4)
  }, 0) * 16 / em
}

test('the stored widths cover the real texts in the font', () => {
  const w = measurer()
  for (const n of ['(0392) 888 88 88', PHONE, '0444 444 44 44', '+90 (444) 444 44 44', '+90-444-444/44/44']) {
    expect([n, w(n) <= numberWidth(n)]).toEqual([n, true])
  }
  for (const lang of LATIN_ETC) expect([lang, w(t('dutyDirections', lang)) <= (LABEL_W[lang] || LABEL_W.default)]).toEqual([lang, true])
})

test('a 360pt phone at normal text size keeps them side by side; 320pt, large text and long Spanish stack', () => {
  for (const lang of [...LATIN_ETC, 'Arabic', 'Persian']) {
    expect([lang, dutyActionsStacked({ width: 360, fontScale: 1, lang, phone: PHONE })]).toEqual([lang, lang === 'Spanish'])
    expect(dutyActionsStacked({ width: 411, fontScale: 1, lang, phone: PHONE })).toBe(false)
    expect(dutyActionsStacked({ width: 320, fontScale: 1, lang, phone: PHONE })).toBe(true)
    expect(dutyActionsStacked({ width: 360, fontScale: 1.1, lang, phone: PHONE })).toBe(true)
    expect(dutyActionsStacked({ width: 411, fontScale: 1.5, lang, phone: PHONE })).toBe(true)
  }
})

test('each button alone is enough to stack them', () => {
  expect(dutyActionsStacked({ width: 359, fontScale: 1, lang: 'Turkish', phone: PHONE })).toBe(false)
  const long = '+90 (392) 444 44 44'
  expect(dutyActionsStacked({ width: 390, fontScale: 1, lang: 'Turkish', phone: PHONE })).toBe(false)
  expect(dutyActionsStacked({ width: 390, fontScale: 1, lang: 'Turkish', phone: long })).toBe(true)    // only the longer number does not fit
  expect(dutyActionsStacked({ width: 411, fontScale: 1, lang: 'Turkish', phone: long })).toBe(false)
  expect(dutyActionsStacked({ width: 384, fontScale: 1, lang: 'Spanish', phone: PHONE })).toBe(true)    // only the label does not fit
})

test('the add-event pill drops to its own line only on a narrow screen', () => {
  expect(isNarrowLayout({ width: 360, fontScale: 1 })).toBe(false)
  expect(isNarrowLayout({ width: 375, fontScale: 1.1 })).toBe(true)
  expect(isNarrowLayout({ width: 341, fontScale: 1 })).toBe(true)   // German overlapped the title here
  expect(isNarrowLayout({ width: 360, fontScale: 1.3 })).toBe(true)
})

const { StyleSheet, TouchableOpacity } = require('react-native')
let tree
beforeEach(() => jest.useFakeTimers({ now: new Date(2026, 11, 21, 14, 5) }))
afterEach(() => { act(() => tree?.unmount()); tree = null; jest.useRealTimers() })
async function buttons(window, number = '(0548)', lang = 'Turkish') {
  mockWindow = { height: 800, scale: 3, ...window }
  const Duty = require('../screens/DutyListScreen').default
  await act(async () => { tree = renderer.create(<Duty lang={lang} onBack={() => {}} userLocation={null} locationDenied={false} />) })
  for (let i = 0; i < 12; i++) await act(async () => { await Promise.resolve() })
  const find = part => tree.root.findAll(n => n.type === TouchableOpacity && String(n.props.accessibilityLabel).includes(part))[0]
  const call = find(number), dir = find(': ALFA')
  let row = call.parent
  while (row && StyleSheet.flatten(row.props.style)?.marginTop !== 12) row = row.parent
  const flat = n => StyleSheet.flatten(n.props.style)
  return { row: flat(row), call: flat(call), dir: flat(dir) }
}

test('a longer number stacks its own card instead of shrinking', async () => {
  const usual = mockRow.phone
  mockRow.phone = '+90 (392) 444 44 44'
  try { expect((await buttons({ width: 360, fontScale: 1 }, '(392)')).row.flexDirection).toBe('column') } finally { mockRow.phone = usual }
})

test('the card follows the rule, and both buttons stay at least 44 high', async () => {
  const side = await buttons({ width: 360, fontScale: 1 })
  expect(side.row.flexDirection).toBe('row')
  expect([side.call.flex, side.dir.flex, side.call.paddingHorizontal]).toEqual([CALL_SHARE, 1, BTN_PAD])
  act(() => tree.unmount())
  const stacked = await buttons({ width: 360, fontScale: 1.3 })
  expect(stacked.row.flexDirection).toBe('column')
  for (const b of [stacked.call, stacked.dir]) expect(b).toMatchObject({ flex: 0, alignSelf: 'stretch' })
  for (const b of [side.call, side.dir, stacked.call, stacked.dir]) expect(b.minHeight).toBeGreaterThanOrEqual(44)
})

test('the card asks the rule in its own language', async () => {
  expect((await buttons({ width: 360, fontScale: 1 }, '(0548)', 'German')).row.flexDirection).toBe('row')
  act(() => tree.unmount())
  expect((await buttons({ width: 360, fontScale: 1 }, '(0548)', 'Spanish')).row.flexDirection).toBe('column')
})

// "Εξερεύνηση & διασκέδαση" is 209pt at 16pt Literata; a 320pt phone gives it 240, so larger text still needs the second line.
test('a service panel title may use two lines and shrinks to its row instead of being cut', () => {
  const src = readFileSync(join(__dirname, '../components/home/redesign/ServicePanels.js'), 'utf8')
  const title = src.match(/<Text style=\{\[s\.title,[^>]*>/)[0]
  expect(title).toContain('numberOfLines={2}')
  expect(src).toMatch(/title:\s+\{ \.\.\.scale\.name,[^}]*flexShrink: 1/)
})
