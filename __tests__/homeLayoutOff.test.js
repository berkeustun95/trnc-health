// HOME_LAYOUT off (what production runs): today's Home, in today's order. Jest is a dev bundle, so
// without the mock below every other test sees the new layout.
jest.mock('../constants/redesign', () => ({ ...jest.requireActual('../constants/redesign'), HOME_LAYOUT: false, HOME_LANDMARK: false }))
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
import { StyleSheet } from 'react-native'
import { t } from '../constants/i18n'

const HomeScreen = require('../screens/HomeScreen').default
// "scroll" does not bubble: fire it on the ScrollView holding the services header.
const scroller = () => {
  let n = screen.getByText(t('homeServicesTitle', 'English'))
  while (n && !n.props.onScroll) n = n.parent
  return n
}
const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve() }) }
const props = {
  lang: 'English', region: 'kyrenia', facilities: [], dutyFacilityId: null, userLocation: null, facilityRatings: {}, favorites: [],
  notifications: [], weatherData: null, onSelectFacility: () => {}, onOpenMenu: () => {}, onShowNotifs: () => {},
}
const open = async extra => { await render(<HomeScreen {...props} {...extra} />); await flush() }

test('order: Velesbit, Oli bar, tiles, Duyurular, slider, services', async () => {
  await open()
  const tree = JSON.stringify(screen.toJSON())
  const at = ['Velesbit Postası', t('hrOliBarTitle', 'English'), t('menuEmergency', 'English'), t('menuDuyurular', 'English'),
    'strip-slider', t('homeServicesTitle', 'English')].map(x => tree.indexOf(JSON.stringify(x).slice(1, -1)))
  expect(at.every(i => i >= 0)).toBe(true)
  expect([...at].sort((a, b) => a - b)).toEqual(at)
  expect(screen.queryAllByLabelText('ADA')).toHaveLength(0)
})

test('two tiles, each with its arrow and corner numbers: no third tile, no match read', async () => {
  await open({ followUserId: 'someone' })
  const tree = JSON.stringify(screen.toJSON())
  expect(tree).toContain('112 · 155 · 199')
  expect(tree).not.toContain(t('homeTileRepairs', 'English'))
  expect(screen.queryAllByLabelText(t('menuLiveScores', 'English')).length).toBeLessThanOrEqual(1)   // the eight may hold it, once
  expect(StyleSheet.flatten(screen.getByText(t('menuEmergency', 'English')).props.style).fontSize).toBe(13)
  expect(screen.getByText(t('menuEmergency', 'English')).props.numberOfLines).toBe(2)
})

test('location off: no "Turn on location" button on today\'s Home', async () => {
  await open({ locationDenied: true, onEnableLocation: () => {} })
  expect(screen.queryAllByText(t('hrOliBarTitle', 'English'))).not.toHaveLength(0)
  expect(screen.queryAllByText(t('homeTurnOnLocation', 'English'))).toHaveLength(0)
})

test('status strip: none at rest, hairline once the hero has scrolled away', async () => {
  await open()
  const strip = () => screen.queryByTestId('home-status-strip')
  expect(strip()).toBeNull()
  await act(async () => { fireEvent.scroll(scroller(), { nativeEvent: { contentOffset: { y: 40 } } }) })
  expect(strip()).toBeNull()
  await act(async () => { fireEvent.scroll(scroller(), { nativeEvent: { contentOffset: { y: 600 } } }) })
  expect(StyleSheet.flatten(strip().props.style).borderBottomWidth).toBeGreaterThan(0)
})
