// Partner switches, Accommodation: Yurtlar / Günlük Kiralık tabs follow the switches; an open tab that disappears falls back
// to the landing tab; an open detail of a switched-off partner closes.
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

jest.mock('../components/ui', () => {
  const P = ({ children }) => children ?? null
  return { ScreenHeader: () => null, FilterBar: P, CardSkeleton: () => null, PropertyCardSkeleton: () => null, HotelCardSkeleton: () => null, SurfaceBone: () => null, EmptyState: () => null, ErrorState: () => null, ModuleScreen: P, RemoteImage: () => null }
})
jest.mock('../components/ScreenHeader', () => () => null)
jest.mock('../components/PageBackground', () => () => null)
jest.mock('../components/KeyboardAwareForm', () => ({ children }) => children ?? null)
jest.mock('../components/ads/AccommodationListTopSlot', () => () => null)
jest.mock('../components/ads/AccommodationListInlineSlot', () => () => null)
jest.mock('../components/ads/AccommodationListBottomSlot', () => () => null)
jest.mock('../components/dovec/DovecEntryCard', () => () => null)
jest.mock('../screens/DovecProjectsScreen', () => () => null)
jest.mock('../utils/loadDovec', () => ({ loadDovec: () => Promise.resolve({ settings: { published: false }, projects: [], error: null }) }))
jest.mock('../screens/PropertyDetailScreen', () => () => null)
jest.mock('../screens/DormPartnerScreen', () => () => require('react').createElement(require('react-native').Text, null, 'DORM_DETAIL'))
jest.mock('../screens/NorthHousesApartmentScreen', () => () => require('react').createElement(require('react-native').Text, null, 'NH_DETAIL'))
jest.mock('../screens/NorthHousesTab', () => () => require('react').createElement(require('react-native').Text, null, 'NH_TAB_BODY'))

import { render, screen, act } from '@testing-library/react-native'
import { t } from '../constants/i18n'

const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve() }) }
const AccommodationScreen = require('../screens/AccommodationScreen').default
const DORMS = t('accomDorms', 'English')
const NH = t('nhTab', 'English')
const baseProps = () => ({
  lang: 'English', onClose: jest.fn(), onAdNavigate: jest.fn(), onOpenProperty: jest.fn(), onOpenDorm: jest.fn(), onOpenRental: jest.fn(),
  onCloseProperty: jest.fn(), onCloseDorm: jest.fn(), onCloseRental: jest.fn(), onOpenDovec: jest.fn(), onCloseDovec: jest.fn(),
})
const hasText = txt => screen.queryAllByText(txt).length > 0

describe('Accommodation: tabs and details', () => {
  test('all on: Yurtlar and Günlük Kiralık tabs exist, the module opens on Yurtlar (positive control)', async () => {
    mockSw = { north_houses: true, alasia_dorm: true, velesbit: true }
    await render(<AccommodationScreen {...baseProps()} />); await flush()
    expect(hasText(DORMS)).toBe(true)
    expect(hasText(NH)).toBe(true)
    expect(hasText('NH_TAB_BODY')).toBe(false)
  })

  test('alasia_dorm off: no Yurtlar tab, the module opens on Günlük Kiralık', async () => {
    mockSw = { north_houses: true, alasia_dorm: false, velesbit: true }
    await render(<AccommodationScreen {...baseProps()} />); await flush()
    expect(hasText(DORMS)).toBe(false)
    expect(hasText(NH)).toBe(true)
    expect(hasText('NH_TAB_BODY')).toBe(true)
  })

  test('north_houses off: no Günlük Kiralık tab', async () => {
    mockSw = { north_houses: false, alasia_dorm: true, velesbit: true }
    await render(<AccommodationScreen {...baseProps()} />); await flush()
    expect(hasText(NH)).toBe(false)
    expect(hasText(DORMS)).toBe(true)
  })

  test('both off: no tab bar, Emlak only', async () => {
    mockSw = { north_houses: false, alasia_dorm: false, velesbit: true }
    await render(<AccommodationScreen {...baseProps()} />); await flush()
    expect(screen.queryAllByRole('tab').length).toBe(0)
    expect(hasText('NH_TAB_BODY')).toBe(false)
  })

  test('the open tab disappears while the screen is open: back to the landing tab', async () => {
    mockSw = { north_houses: true, alasia_dorm: true, velesbit: true }
    const props = baseProps()
    const view = await render(<AccommodationScreen {...props} />); await flush()
    expect(hasText('NH_TAB_BODY')).toBe(false)   // opened on Yurtlar
    mockSw = { north_houses: true, alasia_dorm: false, velesbit: true }
    await view.rerender(<AccommodationScreen {...props} />); await flush()
    expect(hasText(DORMS)).toBe(false)
    expect(hasText('NH_TAB_BODY')).toBe(true)    // landing tab is now Günlük Kiralık
  })

  test('a dorm detail open when alasia_dorm goes off closes and is told to close', async () => {
    mockSw = { north_houses: true, alasia_dorm: true, velesbit: true }
    const props = { ...baseProps(), selectedDorm: { id: 'x' } }
    const view = await render(<AccommodationScreen {...props} />); await flush()
    expect(hasText('DORM_DETAIL')).toBe(true)
    expect(props.onCloseDorm).not.toHaveBeenCalled()
    mockSw = { north_houses: true, alasia_dorm: false, velesbit: true }
    await view.rerender(<AccommodationScreen {...props} />); await flush()
    expect(hasText('DORM_DETAIL')).toBe(false)
    expect(props.onCloseDorm).toHaveBeenCalled()
  })

  test('an apartment detail open when north_houses goes off closes and is told to close', async () => {
    mockSw = { north_houses: true, alasia_dorm: true, velesbit: true }
    const props = { ...baseProps(), selectedRental: { slug: 'x' } }
    const view = await render(<AccommodationScreen {...props} />); await flush()
    expect(hasText('NH_DETAIL')).toBe(true)
    mockSw = { north_houses: false, alasia_dorm: true, velesbit: true }
    await view.rerender(<AccommodationScreen {...props} />); await flush()
    expect(hasText('NH_DETAIL')).toBe(false)
    expect(props.onCloseRental).toHaveBeenCalled()
  })
})
