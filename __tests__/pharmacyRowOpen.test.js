// Feel pass D: a tap on a duty pharmacy card opens its full address; the other cards dim; Ara and Yol tarifi stay put.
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
const { Linking, Animated, Text, TouchableOpacity } = require('react-native')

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
const mount = async () => {
  const Duty = require('../screens/DutyListScreen').default
  await act(async () => { tree = renderer.create(<Duty lang="Turkish" onBack={() => {}} userLocation={null} locationDenied={false} />) })
  await flush()
}
const info = name => tree.root.findAll(n => n.type === TouchableOpacity && n.props.accessibilityState && 'expanded' in n.props.accessibilityState
  && String(n.props.accessibilityLabel).startsWith(name))[0]
const address = name => tree.root.findAll(n => n.type === Text && String(n.props.children).startsWith(`${name} Sokak`))[0]
const card = name => { let n = info(name); while (n && !(n.type === Animated.View || n.type?.displayName === 'Animated(View)' || String(n.type?.name).includes('Animated'))) n = n.parent; return n }
const opacityOf = name => { const o = [].concat(card(name).props.style).find(x => x && x.opacity != null).opacity; return typeof o === 'number' ? o : o.__getValue() }

test('a tap opens the full address in the same card and dims the others; a second tap closes it', async () => {
  await mount()
  expect(address('ALFA').props.numberOfLines).toBe(1)
  await act(async () => { info('ALFA').props.onPress() })
  expect(address('ALFA').props.numberOfLines).toBeUndefined()
  expect(info('ALFA').props.accessibilityState.expanded).toBe(true)
  expect(opacityOf('ALFA')).toBe(1)
  expect(opacityOf('BETA')).toBeLessThan(1)
  expect(opacityOf('GAMA')).toBeLessThan(1)
  expect(address('BETA').props.numberOfLines).toBe(1)
  // Only the contents fade: a faded card let the page photo show through and muddied the text (test phone, 22 Dec).
  let shell = card('BETA').parent; while (shell && !(shell.type === 'View' || shell.type?.displayName === 'View') ) shell = shell.parent
  const { StyleSheet } = require('react-native')
  expect(StyleSheet.flatten(shell.props.style).backgroundColor).toBe(require('../constants/theme').colors.card)   // opaque: one panel in pieces
  expect(StyleSheet.flatten(shell.props.style).opacity).toBeUndefined()
  await act(async () => { info('BETA').props.onPress() })            // another card: the open one moves
  expect(address('ALFA').props.numberOfLines).toBe(1)
  expect(address('BETA').props.numberOfLines).toBeUndefined()
  expect(opacityOf('ALFA')).toBeLessThan(1)
  await act(async () => { info('BETA').props.onPress() })            // same card again: closed, nothing dimmed
  for (const n of ['ALFA', 'BETA', 'GAMA']) expect(opacityOf(n)).toBe(1)
})

test('Ara and Yol tarifi sit outside the tappable block and work the same on a dimmed card', async () => {
  const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(true)
  await mount()
  await act(async () => { info('ALFA').props.onPress() })
  const inBlock = info('BETA').findAll(n => n.type === TouchableOpacity && n !== info('BETA'))
  expect(inBlock).toHaveLength(0)
  const buttons = card('BETA').findAll(n => n.type === TouchableOpacity && n !== info('BETA') && n.props.onPress)
  const call = buttons.find(b => String(b.props.accessibilityLabel).includes('0392 812'))
  const dir = buttons.find(b => String(b.props.accessibilityLabel).endsWith(': BETA'))
  await act(async () => { call.props.onPress(); dir.props.onPress() })
  expect(open).toHaveBeenCalledWith('tel:039281' + '2')
  expect(open.mock.calls[1][0]).toMatch(/^https:\/\/maps\.google\.com\/\?q=BETA/)
  expect(address('ALFA').props.numberOfLines).toBeUndefined()    // pressing them does not close or move the open card
})

test('with reduce motion off the dim fades instead of jumping', async () => {
  useReduceMotion.mockReturnValue(false)
  const timing = jest.spyOn(Animated, 'timing')
  await mount()
  const before = timing.mock.calls.length
  await act(async () => { info('ALFA').props.onPress() })
  expect(timing.mock.calls.length).toBeGreaterThan(before)
})

test('a one-line row keeps a tap area of 62pt for opening the address', async () => {
  await mount()
  const slop = info('ALFA').props.hitSlop
  // 20 name line + 4 gap + 18 address line, the smallest the row can be.
  expect(42 + (slop?.top ?? 0) + (slop?.bottom ?? 0)).toBeGreaterThanOrEqual(62)
})
