// Live bug, 26 Dec 2026: with location off, the "turn on location" box filled Nöbetçi and hid every pharmacy.
import React from 'react'
import renderer, { act } from 'react-test-renderer'

const mockStore = new Map()
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async k => mockStore.get(k) ?? null),
    setItem: jest.fn(async (k, v) => { mockStore.set(k, v) }),
    removeItem: jest.fn(async k => { mockStore.delete(k) }),
  },
}))
// Every query chain resolves to mockAnswer(table, day); a pending promise = a slow network.
let mockAnswer
jest.mock('../lib/supabase', () => ({
  supabase: {
    from: table => {
      const q = { day: null }
      const p = new Proxy(q, {
        get(_, k) {
          if (k === 'then') return (ok, bad) => Promise.resolve(mockAnswer(table, q.day)).then(ok, bad)
          return (...a) => { if (k === 'eq' && a[0] === 'duty_date') q.day = a[1]; return p }
        },
      })
      return p
    },
  },
}))
jest.mock('../components/ui/ModuleScreen', () => {
  const { View, Text } = require('react-native')
  return { __esModule: true, CARD_BG: '#fff', default: ({ children }) => <View>{children}</View>, OnPhotoLabel: ({ children }) => <Text>{children}</Text> }
})
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null, Feather: () => null, MaterialCommunityIcons: () => null }))
jest.mock('../components/SplashStatusBar', () => () => null)
jest.mock('../components/PageBackground', () => () => null)
jest.mock('../components/home/HeroCreditSheet', () => () => null)
jest.mock('../components/duyurular/ShareSheet', () => () => null)
jest.mock('../screens/DuyuruDetailScreen', () => {
  const { Text } = require('react-native')
  return ({ item }) => <Text>{`DETAIL ${item.title}`}</Text>
})
jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native')
  return { SafeAreaView: View, useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }
})


jest.mock('../utils/useReduceMotion', () => jest.fn(() => true))
const useReduceMotion = require('../utils/useReduceMotion')
const { FlatList, SectionList, StyleSheet, Text } = require('react-native')
const { LANGUAGES, t } = require('../constants/i18n')
const LocationOffRow = require('../components/LocationOffRow').default

const NOW = new Date(2026, 11, 21, 14, 5)
const row = (id, name) => ({ id, name, address: `${name} Sokak No ${id}, çok uzun bir adres satırı, Girne`, phone: `0392 81${id}`,
  open_from: '08:00', open_until: '00:00', region: 'Girne' })
const ROWS = [row(1, 'ALFA'), row(2, 'BETA'), row(3, 'GAMA')]

let tree
beforeEach(() => {
  jest.useFakeTimers({ now: NOW })
  mockStore.clear(); require('../utils/listCache').forgetMemory()
  useReduceMotion.mockReturnValue(true)
  mockAnswer = (table, day) => (table === 'duty_list' ? (day ? { data: ROWS, error: null } : { data: [{ duty_date: '2027-01-01' }], error: null }) : { data: [], count: 0, error: null })
})
afterEach(() => { act(() => tree?.unmount()); tree = null; jest.useRealTimers(); jest.restoreAllMocks() })
const flush = async () => { for (let i = 0; i < 12; i++) await act(async () => { await Promise.resolve() }) }
const mount = async (props = {}) => {
  const Duty = require('../screens/DutyListScreen').default
  await act(async () => { tree = renderer.create(
    <Duty lang="Russian" onBack={() => {}} userLocation={null} locationDenied onEnableLocation={() => {}} {...props} />) })
  await flush()
}
const inside = (list, type) => list.findAll(n => n.type === type)

test('the location offer is the first row of the scrolling list, never a fixed block above it', async () => {
  await mount()
  const lists = tree.root.findAll(n => n.type === SectionList)
  expect(lists).toHaveLength(1)
  expect(tree.root.findAll(n => n.type === LocationOffRow)).toHaveLength(1)
  expect(inside(lists[0], LocationOffRow)).toHaveLength(1)
})

test('the same in the nearest-first list, when location is switched off after it was sorted', async () => {
  const userLocation = { latitude: 35.33, longitude: 33.32 }
  await mount({ userLocation, locationDenied: false })
  const Duty = require('../screens/DutyListScreen').default
  await act(async () => { tree.update(<Duty lang="Russian" onBack={() => {}} userLocation={userLocation} locationDenied onEnableLocation={() => {}} />) })
  await flush()
  expect(tree.root.findAll(n => n.type === SectionList)).toHaveLength(0)
  const lists = tree.root.findAll(n => n.type === FlatList)
  expect(lists).toHaveLength(1)
  expect(tree.root.findAll(n => n.type === LocationOffRow)).toHaveLength(1)
  expect(inside(lists[0], LocationOffRow)).toHaveLength(1)
})

test('no offer when location is allowed, and none on the error card, whose KTEB buttons need the space', async () => {
  await mount({ locationDenied: false })
  expect(tree.root.findAll(n => n.type === LocationOffRow)).toHaveLength(0)
  await act(async () => tree.unmount())
  require('../utils/listCache').forgetMemory(); mockStore.clear()
  mockAnswer = () => ({ data: [], count: 0, error: null })
  await mount()
  expect(tree.root.findAll(n => n.type === Text && n.props.children === t('dutyUnavailableTitle', 'Russian'))).toHaveLength(1)
  expect(tree.root.findAll(n => n.type === LocationOffRow)).toHaveLength(0)
})

test('in every language the text keeps its width and the button can drop to its own line', () => {
  const langs = Object.keys(LANGUAGES)
  expect(langs).toHaveLength(9)
  for (const lang of langs) for (const canAsk of [true, false]) {
    let row
    act(() => { row = renderer.create(<LocationOffRow lang={lang} canAsk={canAsk} onEnable={() => {}} />) })
    expect(StyleSheet.flatten(row.toJSON().props.style).flexWrap).toBe('wrap')
    const text = row.root.findAll(n => n.type === Text && n.props.children === t('enableLocation', lang))[0]
    expect(StyleSheet.flatten(text.props.style).minWidth).toBeGreaterThanOrEqual(120)
    const label = row.root.findAll(n => n.type === Text && n.props.children === t(canAsk ? 'permUseLocation' : 'openSettings', lang))[0]
    expect(label.props.numberOfLines).toBe(2)
    act(() => row.unmount())
  }
})
