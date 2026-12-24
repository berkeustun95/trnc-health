global.__accomCalls = []
// Feel pass audit fix (Berke, 22 Dec): Emlak keeps İlçe + Fiyat in the row; the rest live in the Filtreler sheet, which
// edits a draft and applies only on Uygula. The pill counts what is set in the sheet, per segment.
let mockSw = { north_houses: false, alasia_dorm: false, velesbit: true }
jest.mock('../utils/partnerSwitches', () => ({ usePartnerSwitches: () => mockSw }))
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default)
jest.mock('@expo/vector-icons', () => new Proxy({}, { get: () => () => null }))
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'))
jest.mock('expo-status-bar', () => ({ StatusBar: () => null }))
jest.mock('expo-blur', () => ({ BlurView: ({ children }) => children ?? null }))
jest.mock('../lib/supabase', () => {
  const q = {}
  const done = { data: [], error: null, count: 0 }
  for (const m of ['select', 'eq', 'neq', 'in', 'is', 'lte', 'gte', 'gt', 'lt', 'or', 'order', 'limit', 'range', 'not', 'ilike', 'contains']) q[m] = (...a) => { global.__accomCalls.push([m, ...a]); return q }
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


import { render, screen, act, fireEvent } from '@testing-library/react-native'
import { t } from '../constants/i18n'

const L = 'English'
// Fake timers: the sheet hands back its close only after its slide-out animation.
const flush = async () => { await act(async () => { jest.advanceTimersByTime(600); await Promise.resolve(); await Promise.resolve() }) }
const AccommodationScreen = require('../screens/AccommodationScreen').default
const props = () => ({
  lang: L, onClose: jest.fn(), onAdNavigate: jest.fn(), onOpenProperty: jest.fn(), onOpenDorm: jest.fn(), onOpenRental: jest.fn(),
  onCloseProperty: jest.fn(), onCloseDorm: jest.fn(), onCloseRental: jest.fn(), onOpenDovec: jest.fn(), onCloseDovec: jest.fn(),
})
const F = t('accomFilters', L)
const has = txt => screen.queryAllByText(txt).length > 0
const press = async txt => { const n = screen.getAllByText(txt); await act(async () => { fireEvent.press(n[n.length - 1]) }); await flush() }
const pill = () => screen.getAllByText(new RegExp(`^${F}( \\(\\d+\\))?$`))[0].props.children
const selected = txt => { let n = screen.getAllByText(txt).pop(); while (n && n.props.accessibilityState == null) n = n.parent; return n?.props.accessibilityState?.selected === true }
const close = async () => { const n = screen.getAllByLabelText(t('uiClose', L)); await act(async () => { fireEvent.press(n[n.length - 1]) }); await flush() }
const openSheet = async () => press(pill())
const lastEq = col => global.__accomCalls.filter(c => c[0] === 'eq' && c[1] === col).pop()

async function open() { await render(<AccommodationScreen {...props()} />); await flush() }

describe('Emlak filters: row + Filtreler sheet', () => {
  beforeEach(() => { global.__accomCalls = []; jest.useFakeTimers() })
  afterEach(() => { jest.useRealTimers() })

  test('the row keeps District and Price; Area, Type, Bedrooms and Sort are not in the row', async () => {
    await open()
    expect(has(t('accomFilterDistrict', L))).toBe(true)
    expect(has(t('accomFilterPrice', L))).toBe(true)
    expect(pill()).toBe(F)
    for (const k of ['accomFilterArea', 'accomFilterType', 'accomFilterBeds']) expect(has(t(k, L))).toBe(false)
  })

  test('picks without Apply change nothing, and the sheet reopens showing what is really active', async () => {
    await open()
    await openSheet()
    expect(has(t('accomFilterType', L))).toBe(true)      // sheet is open
    await press(t('accomTypeVilla', L))
    expect(selected(t('accomTypeVilla', L))).toBe(true)
    await close()                        // X, no Apply
    expect(pill()).toBe(F)
    expect(lastEq('property_type')).toBeUndefined()
    await openSheet()
    expect(selected(t('accomTypeVilla', L))).toBe(false)
  })

  test('Apply applies the draft, the count shows it, and the query uses it', async () => {
    await open()
    await openSheet()
    await press(t('accomTypeVilla', L))
    await press('2')
    await press(t('accomApply', L))
    expect(pill()).toBe(`${F} (2)`)
    expect(lastEq('property_type')).toEqual(['eq', 'property_type', 'villa'])
    expect(lastEq('bedrooms')).toEqual(['eq', 'bedrooms', 2])
    expect(screen.getAllByLabelText(t('accomClear', L))).toHaveLength(1)   // the row's clear: icon only
    expect(has(t('accomClear', L))).toBe(false)
    const before = global.__accomCalls.length
    await act(async () => { fireEvent.press(screen.getByLabelText(t('accomClear', L))) }); await flush()
    expect(pill()).toBe(F)
    const after = global.__accomCalls.slice(before)
    expect(after.some(c => c[0] === 'eq' && c[1] === 'bedrooms')).toBe(false)
    expect(after.some(c => c[0] === 'eq' && c[1] === 'property_type')).toBe(false)
    expect(after.length).toBeGreaterThan(0)                // it did re-query
    expect(screen.queryAllByLabelText(t('accomClear', L))).toHaveLength(0)
  })

  test('Clear in the sheet empties the draft only; it lands on Apply', async () => {
    await open()
    await openSheet(); await press(t('accomTypeVilla', L)); await press(t('accomApply', L))
    expect(pill()).toBe(`${F} (1)`)
    await openSheet(); await press(t('accomClear', L))
    expect(selected(t('accomTypeVilla', L))).toBe(false)
    await close()
    expect(pill()).toBe(`${F} (1)`)                      // abandoned: still applied
    await openSheet(); await press(t('accomClear', L)); await press(t('accomApply', L))
    expect(pill()).toBe(F)
  })

  test('a changed sort counts; the default does not', async () => {
    await open()
    await openSheet()
    await press(t('accomSortPriceHigh', L)); await press(t('accomApply', L))
    expect(pill()).toBe(`${F} (1)`)
    await openSheet(); await press(t('accomSortPriceLow', L)); await press(t('accomApply', L))
    expect(pill()).toBe(F)
  })

  test('segments: Rent shows Furnished + Rent period; switching to Sale drops them from the count and shows Min plot', async () => {
    await open()
    await press(t('accomRent', L))
    await openSheet()
    expect(has(t('accomFilterPeriod', L))).toBe(true)
    expect(has(t('accomFilterPlotMin', L))).toBe(false)
    await press(t('accomFurnished', L)); await press(t('accomPropPeriodMonthly', L)); await press(t('accomTypeVilla', L))
    await press(t('accomApply', L))
    expect(pill()).toBe(`${F} (3)`)
    await press(t('accomSale', L))
    expect(pill()).toBe(`${F} (1)`)                      // only Type survives the switch
    await openSheet()
    expect(has(t('accomFilterPlotMin', L))).toBe(true)
    expect(has(t('accomFilterPeriod', L))).toBe(false)
    await close()
    await press(t('accomAll', L))
    await openSheet()
    expect(has(t('accomFilterSort', L))).toBe(false)     // one sort only on All: no choice shown
  })

  test('the Fiyat pill shows a short range; screen readers hear currency, minimum and maximum', async () => {
    await open()
    const P = t('accomFilterPrice', L)
    await press(P)
    await press('£ GBP')
    await act(async () => { fireEvent.changeText(screen.getByPlaceholderText(t('accomMin', L)), '500') })
    await act(async () => { fireEvent.changeText(screen.getByPlaceholderText(t('accomMax', L)), '1500') })
    expect(has('£500–1500')).toBe(true)
    expect(screen.getByLabelText(`${P}: at least 500, at most 1500, GBP`)).toBeTruthy()
    await act(async () => { fireEvent.changeText(screen.getByPlaceholderText(t('accomMax', L)), '') })
    expect(has('£500+')).toBe(true)
    expect(screen.getByLabelText(`${P}: at least 500, GBP`)).toBeTruthy()
    await act(async () => { fireEvent.changeText(screen.getByPlaceholderText(t('accomMin', L)), '') })
    await act(async () => { fireEvent.changeText(screen.getByPlaceholderText(t('accomMax', L)), '1500') })
    expect(has('≤ £1500')).toBe(true)
    expect(screen.getByLabelText(`${P}: at most 1500, GBP`)).toBeTruthy()
    expect(has('GBP >500 <1500')).toBe(false)
  })

  test('from 10,000 the Fiyat pill shortens to K / M; anything one decimal cannot show stays in full', async () => {
    await open()
    const P = t('accomFilterPrice', L)
    await press(P)
    await press('£ GBP')
    const min = v => act(async () => { fireEvent.changeText(screen.getByPlaceholderText(t('accomMin', L)), v) })
    const max = v => act(async () => { fireEvent.changeText(screen.getByPlaceholderText(t('accomMax', L)), v) })
    await min('150000'); await max('250000')
    expect(has('£150K–250K')).toBe(true)
    expect(screen.getByLabelText(`${P}: at least 150000, at most 250000, GBP`)).toBeTruthy()   // readers: full numbers
    await min('1200000'); await max('')
    expect(has('£1.2M+')).toBe(true)
    await min(''); await max('250000')
    expect(has('≤ £250K')).toBe(true)
    await max('125500')
    expect(has('≤ £125.5K')).toBe(true)
    await max('125550')                                   // 125.6K would hide a real difference: full, grouped
    expect(has('≤ £125,550')).toBe(true)
    await max('9999')
    expect(has('≤ £9999')).toBe(true)
    await max('1250000')                                  // millions keep two decimals
    expect(has('≤ £1.25M')).toBe(true)
    await max('1230000')
    expect(has('≤ £1.23M')).toBe(true)
    await max('1234567')                                  // two decimals cannot show it: full, grouped like the cards
    expect(has('≤ £1,234,567')).toBe(true)
    expect(screen.getByLabelText(`${P}: at most 1234567, GBP`)).toBeTruthy()   // readers: full number, unchanged
  })

  test('the Fiyat aralığı sheet scrolls, keeps Uygula above the system bar, and its currency labels never break', async () => {
    await open()
    await press(t('accomFilterPrice', L))
    const apply = screen.getAllByText(t('accomApply', L)).pop()
    let n = apply, inScroll = false
    while (n) { if (n.type === 'RCTScrollView') { inScroll = true; break } n = n.parent }
    expect(inScroll).toBe(true)
    for (const c of ['£ GBP', '€ EUR', '$ USD', '₺ TRY']) expect(screen.getByText(c).props.numberOfLines).toBe(1)
  })

  test('at large text the currency chips go two per row; at normal text they share one row', async () => {
    const { Dimensions, StyleSheet } = require('react-native')
    const basis = () => {
      let n = screen.getByText('₺ TRY')
      while (n && StyleSheet.flatten(n.props.style)?.minWidth !== '21%') n = n.parent
      return StyleSheet.flatten(n.props.style).flexBasis
    }
    const win = Dimensions.get('window')
    try {
      await open()
      await press(t('accomFilterPrice', L))
      for (const [fontScale, want] of [[2, '45%'], [1, 'auto'], [1.3, 'auto']]) {
        await act(async () => { Dimensions.set({ window: { ...win, fontScale }, screen: { ...win, fontScale } }) })
        expect([fontScale, basis()]).toEqual([fontScale, want])
      }
    } finally { Dimensions.set({ window: win, screen: win }) }
  })

  test.each([['Turkish', '125,5K–1,2M'], ['Russian', '125,5 тыс.–1,2 млн'], ['German', '125,5 Tsd.–1,2 Mio.'], ['Greek', '125,5 χιλ.–1,2 εκατ.'],
    ['Arabic', '\u200F125.5 ألف\u200F–\u200F1.2 مليون'], ['Persian', '\u200F125.5 هزار\u200F–\u200F1.2 میلیون']])(
    'the short forms follow the language (%s)', async (lang, want) => {
      await render(<AccommodationScreen {...props()} lang={lang} />); await flush()
      const pills = screen.getAllByLabelText(t('accomFilterPrice', lang))
      await act(async () => { fireEvent.press(pills[0]) }); await flush()
      await act(async () => { fireEvent.changeText(screen.getByPlaceholderText(t('accomMin', lang)), '125500') })
      await act(async () => { fireEvent.changeText(screen.getByPlaceholderText(t('accomMax', lang)), '1200000') })
      expect(screen.queryAllByText(want)).toHaveLength(1)
    })

  test.each([['English', '£125,550–1,234,567'], ['Turkish', '£125.550–1.234.567'], ['German', '£125.550–1.234.567'],
    ['Spanish', '£125.550–1.234.567'], ['Greek', '£125.550–1.234.567'],
    ['Russian', '£125\u00A0550–1\u00A0234\u00A0567'], ['French', '£125\u202F550–1\u202F234\u202F567'],
    ['Arabic', '\u200F£125,550\u200F–\u200F1,234,567'], ['Persian', '\u200F£125,550\u200F–\u200F1,234,567']])(
    'a full value is grouped the way the language groups (%s)', async (lang, want) => {
      await render(<AccommodationScreen {...props()} lang={lang} />); await flush()
      const pills = screen.getAllByLabelText(t('accomFilterPrice', lang))
      await act(async () => { fireEvent.press(pills[0]) }); await flush()
      await act(async () => { fireEvent.press(screen.getByText('£ GBP')) })
      await act(async () => { fireEvent.changeText(screen.getByPlaceholderText(t('accomMin', lang)), '125550') })
      await act(async () => { fireEvent.changeText(screen.getByPlaceholderText(t('accomMax', lang)), '1234567') })
      expect(screen.queryAllByText(want)).toHaveLength(1)
      expect(screen.getByLabelText(`${t('accomFilterPrice', lang)}: ${t('accomPriceAtLeast', lang).replace('{n}', '125550')}, `
        + `${t('accomPriceAtMost', lang).replace('{n}', '1234567')}, GBP`)).toBeTruthy()   // readers: full numbers, ungrouped
    })

  test('Turkish: a full value reads with Turkish grouping, never as a decimal', async () => {
    await render(<AccommodationScreen {...props()} lang="Turkish" />); await flush()
    await act(async () => { fireEvent.press(screen.getAllByLabelText(t('accomFilterPrice', 'Turkish'))[0]) }); await flush()
    await act(async () => { fireEvent.press(screen.getByText('£ GBP')) })
    await act(async () => { fireEvent.changeText(screen.getByPlaceholderText(t('accomMax', 'Turkish')), '125550') })
    expect(screen.queryAllByText('≤ £125.550')).toHaveLength(1)
    expect(screen.queryAllByText('≤ £125,550')).toHaveLength(0)
  })
})
