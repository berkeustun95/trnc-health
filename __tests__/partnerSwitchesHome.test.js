// Partner switches, Home: the Velesbit banner follows the velesbit switch (unknown = shown); the hero's compact layout follows showVeles.
let mockSw = { north_houses: true, alasia_dorm: true, velesbit: true }
jest.mock('../utils/partnerSwitches', () => ({ usePartnerSwitches: () => mockSw }))
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default)
jest.mock('@expo/vector-icons', () => new Proxy({}, { get: () => () => null }))
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'))
jest.mock('expo-status-bar', () => ({ StatusBar: () => null }))
jest.mock('expo-blur', () => ({ BlurView: ({ children }) => children ?? null }))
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
import { StyleSheet } from 'react-native'
import { PAGE_INSET } from '../components/home/redesign/ServicePanels'

// "scroll" does not bubble: fire it on the ScrollView holding the services header.
const scroller = () => {
  let n = screen.getByText(t('homeServicesTitle', 'English'))
  while (n && !n.props.onScroll) n = n.parent
  return n
}
const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve() }) }
const HomeScreen = require('../screens/HomeScreen').default
const props = {
  lang: 'English', facilities: [], dutyFacilityId: null, userLocation: null, facilityRatings: {}, favorites: [],
  notifications: [], weatherData: null, onSelectFacility: () => {}, onOpenMenu: () => {}, onShowNotifs: () => {},
}
const banner = () => screen.queryAllByText('Velesbit Postası').length

describe('Home: Velesbit banner', () => {
  test('velesbit on: the banner shows (positive control)', async () => {
    mockSw = { north_houses: true, alasia_dorm: true, velesbit: true }
    await render(<HomeScreen {...props} />); await flush()
    expect(banner()).toBe(1)
  })
  test('velesbit off: no banner', async () => {
    mockSw = { north_houses: true, alasia_dorm: true, velesbit: false }
    await render(<HomeScreen {...props} />); await flush()
    expect(banner()).toBe(0)
  })
})

// Jest is a dev bundle, so HOME_LAYOUT is on here.
describe('Home: new layout', () => {
  const on = { north_houses: true, alasia_dorm: true, velesbit: true }
  const tree = () => JSON.stringify(screen.toJSON())
  test('order: top row, city line, tiles, Duyurular, Velesbit, services; no Oli bar, no hero', async () => {
    mockSw = on
    await render(<HomeScreen {...props} region="kyrenia" />); await flush()
    const s = tree()
    const order = [t('notifications', 'English'), t('blDistrictKyrenia', 'English'), t('menuEmergency', 'English'),
      t('menuDuyurular', 'English'), 'Velesbit Postası', t('homeServicesTitle', 'English')].map(x => s.indexOf(JSON.stringify(x).slice(1, -1)))
    expect(order.every(i => i >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect(screen.queryAllByText(t('hrOliBarTitle', 'English'))).toHaveLength(0)
  })
  test('the top row keeps the page inset, so logo and bell stay off the screen edges', async () => {
    mockSw = on
    await render(<HomeScreen {...props} />); await flush()
    let row = screen.getByLabelText('ADA').parent
    while (row && StyleSheet.flatten(row.props.style)?.flexDirection !== 'row') row = row.parent
    expect(StyleSheet.flatten(row.props.style).paddingHorizontal).toBe(PAGE_INSET)
  })
  test('status strip: there at rest without a hairline, the hairline only with content scrolled under it', async () => {
    mockSw = on
    await render(<HomeScreen {...props} />); await flush()
    const line = () => StyleSheet.flatten(screen.getByTestId('home-status-strip').props.style).borderBottomWidth
    const scrollTo = async y => act(async () => { fireEvent.scroll(scroller(), { nativeEvent: { contentOffset: { y } } }) })
    expect(line()).toBe(0)
    await scrollTo(40)
    expect(line()).toBeGreaterThan(0)
    await scrollTo(0)
    expect(line()).toBe(0)
  })
  test('live location: "You\'re in X", no button', async () => {
    mockSw = on
    await render(<HomeScreen {...props} region="nicosia" liveRegion="kyrenia" />); await flush()
    expect(screen.queryAllByText(t('homeInKyrenia', 'English'))).toHaveLength(1)
    expect(screen.queryAllByText(t('homeTurnOnLocation', 'English'))).toHaveLength(0)
  })
  test('location off: the bare town and a button that turns it on', async () => {
    mockSw = on
    const enable = jest.fn()
    await render(<HomeScreen {...props} region="kyrenia" liveRegion="kyrenia" locationDenied onEnableLocation={enable} />); await flush()
    expect(screen.queryAllByText(t('homeInKyrenia', 'English'))).toHaveLength(0)
    expect(screen.queryAllByText(t('blDistrictKyrenia', 'English'))).toHaveLength(1)
    await act(async () => { fireEvent.press(screen.getByText(t('homeTurnOnLocation', 'English'))) })
    expect(enable).toHaveBeenCalledTimes(1)
  })
  test('tells App the hub is on screen', async () => {
    mockSw = on
    const shown = jest.fn()
    await render(<HomeScreen {...props} onHubShown={shown} />); await flush()
    expect(shown).toHaveBeenLastCalledWith(true)
    await act(async () => { fireEvent.press(screen.getByText(t('homeServicesSeeAll', 'English'))) })
    expect(shown).toHaveBeenLastCalledWith(false)
  })
})
