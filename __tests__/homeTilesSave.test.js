// What Bitti stores for Home's third tile, read back from storage through the rendered Home.
jest.mock('../utils/useReduceMotion', () => () => true)
jest.mock('../utils/partnerSwitches', () => ({ usePartnerSwitches: () => ({ north_houses: true, alasia_dorm: true, velesbit: true }) }))
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default)
jest.mock('@expo/vector-icons', () => new Proxy({}, { get: () => () => null }))
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'))
jest.mock('expo-status-bar', () => ({ StatusBar: () => null }))
jest.mock('expo-blur', () => ({ BlurView: ({ children }) => children ?? null }))
jest.mock('../components/home/redesign/Widgets', () => {
  const { Text } = require('react-native')
  return { ...jest.requireActual('../components/home/redesign/Widgets'), StripSlider: () => <Text>strip-slider</Text> }
})
jest.mock('../lib/supabase', () => {
  const q = {}
  const done = { data: [], error: null, count: 0 }
  for (const m of ['select', 'eq', 'neq', 'in', 'is', 'lte', 'gte', 'gt', 'lt', 'or', 'order', 'limit', 'range', 'not', 'ilike', 'contains']) q[m] = () => q
  q.maybeSingle = () => Promise.resolve({ data: null, error: null })
  q.single = q.maybeSingle
  q.then = (res, rej) => Promise.resolve(done).then(res, rej)
  return { supabase: { from: () => q, rpc: () => Promise.resolve(done), auth: { getSession: () => Promise.resolve({ data: {} }) },
    channel: () => ({ on() { return this }, subscribe() { return this } }), removeChannel: () => {} } }
})
jest.mock('../utils/homeStripResolver', () => ({
  ...jest.requireActual('../utils/homeStripResolver'),
  resolveStripSlides: () => new Promise(() => {}),
  resolveStripItem: () => new Promise(() => {}),
  rememberStripKind: jest.fn(),
}))
jest.mock('../utils/stripDismissals', () => ({ readStripDismissals: () => Promise.resolve(new Set()), addStripDismissal: jest.fn() }))

import { render, screen, act, fireEvent } from '@testing-library/react-native'
import { t } from '../constants/i18n'

import AsyncStorage from '@react-native-async-storage/async-storage'
import { moduleById } from '../constants/homeGroups'
const HomeScreen = require('../screens/HomeScreen').default
const L = 'Turkish', KEY = '@trnc_home_third_tile', PINS = '@trnc_module_pins'
const flush = async () => { await act(async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }) }
const props = { lang: L, region: 'kyrenia', facilities: [], dutyFacilityId: null, userLocation: null, facilityRatings: {}, favorites: [],
  notifications: [], weatherData: null, onSelectFacility: () => {}, onOpenMenu: () => {}, onShowNotifs: () => {} }
const name = id => t(moduleById(id).labelKey, L)
const open = async stored => {
  await AsyncStorage.clear()
  if (stored) await AsyncStorage.setItem(KEY, stored)
  await render(<HomeScreen {...props} />); await flush()
}
const press = async el => { await act(async () => { fireEvent.press(el) }); await flush() }
const sheet = () => press(screen.getByLabelText(`${t('favEdit', L)}, ${t('homeServicesTitle', L)}`))
const boxes = () => screen.queryAllByLabelText(new RegExp(`, ${t('favTileThird', L)}$`))
const third = () => boxes()[0]
const thirdName = () => third().props.accessibilityLabel.split(', ')[0]
const pick = id => press(screen.getAllByLabelText(name(id)).at(-1))
const done = () => press(screen.getByText(t('favDone', L)))
const stored = () => AsyncStorage.getItem(KEY)
const slot = n => screen.getByLabelText(new RegExp(`^${n}\\. `))
const slotName = n => slot(n).props.accessibilityLabel.replace(/^\d\. /, '')

test('hidden stored choice: untouched Bitti and a favourite-only edit keep it', async () => {
  await open('zz_hidden'); await sheet()
  await done(); expect(await stored()).toBe('zz_hidden')
  await sheet(); await press(slot(2)); await pick('municipal'); await done()
  expect(await stored()).toBe('zz_hidden')
  expect(await AsyncStorage.getItem(PINS)).toContain('municipal')
})
test('nothing stored: untouched Bitti writes nothing', async () => {
  await open(null); await sheet(); await done(); expect(await stored()).toBeNull()
})
test('picked writes; box stays selected; second tap changes the box, not slot 1', async () => {
  await open('zz_hidden'); await sheet(); const s1 = slotName(1)
  await press(third()); await pick('pets')
  expect(third().props.accessibilityState.selected).toBe(true)
  expect(slot(1).props.accessibilityState.selected).toBe(false)
  await pick('eatery')
  expect(thirdName()).toBe(name('eatery')); expect(slotName(1)).toBe(s1)
  await done(); expect(await stored()).toBe('eatery')
})
test('swap writes the box content of the favourite', async () => {
  await open('pets'); await sheet(); const s1 = slotName(1)
  await press(slot(1)); await pick('pets')
  expect(slotName(1)).toBe(name('pets')); expect(thirdName()).toBe(s1)
  await done()
  expect(name(await stored())).toBe(s1)
})
test('a swap that cannot go up (Nöbetçi) never takes a module pinned in another box', async () => {
  await AsyncStorage.clear()
  await AsyncStorage.setItem(PINS, JSON.stringify(['duty', 'events', null, null, null, null, null, null]))
  await render(<HomeScreen {...props} />); await flush()
  await sheet()
  expect(slotName(1)).toBe(name('duty'))
  await pick('liveScores')
  expect(slotName(1)).toBe(name('liveScores')); expect(slotName(2)).toBe(name('events'))
  expect(thirdName()).not.toBe(name('events'))
})
test('clear writes the default', async () => {
  await open('pets'); await sheet(); await press(third()); await press(screen.getByText(t('favClearSlot', L))); await done()
  expect(await stored()).toBe('liveScores')
})
test('reset writes the default, also over a hidden choice', async () => {
  await open('zz_hidden'); await sheet(); await press(screen.getByText(t('favReset', L))); await done()
  expect(await stored()).toBe('liveScores')
})
test('closed without Bitti (back) after a pick: nothing kept, reopen is fresh', async () => {
  await open('zz_hidden'); await sheet(); const was = thirdName()
  await press(third()); await pick('pets')
  const modal = () => { let n = screen.getByText(t('favDone', L)); while (n && !n.props.onRequestClose) n = n.parent; return n }
  await act(async () => { modal().props.onRequestClose() }); await flush()
  expect(screen.queryByText(t('favDone', L))).toBeNull()
  await sheet()
  expect(thirdName()).toBe(was)
  expect(third().props.accessibilityState.selected).toBe(false)
  expect(slot(1).props.accessibilityState.selected).toBe(true)
  await done(); expect(await stored()).toBe('zz_hidden')
})
