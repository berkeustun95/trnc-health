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

import { render, screen, act } from '@testing-library/react-native'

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
