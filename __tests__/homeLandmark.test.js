// The landmark photo at the top of Home. Jest is a dev bundle, so HOME_LANDMARK is on unless mockOn says otherwise.
let mockOn = true, mockNight = false
jest.mock('../constants/redesign', () => {
  const real = jest.requireActual('../constants/redesign')
  return Object.defineProperty({ ...real }, 'HOME_LANDMARK', { get: () => mockOn && real.HOME_LANDMARK })
})
jest.mock('../constants/weatherPhotos', () => ({ ...jest.requireActual('../constants/weatherPhotos'), isNightNow: () => mockNight }))
jest.mock('../utils/partnerSwitches', () => ({ usePartnerSwitches: () => ({ north_houses: true, alasia_dorm: true, velesbit: true }) }))
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default)
jest.mock('@expo/vector-icons', () => new Proxy({}, { get: () => () => null }))
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'))
const mockBar = jest.fn()
jest.mock('expo-status-bar', () => ({ StatusBar: p => { mockBar(p.style); return null } }))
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
import { StyleSheet } from 'react-native'
import { t } from '../constants/i18n'
import { resolveLandmark } from '../constants/homeLandmark'
import { landmarkFrame, LANDMARK_LOOK, LANDMARK_END, LANDMARK_ASPECT } from '../utils/landmarkFrame'
import HeroCreditSheet from '../components/home/HeroCreditSheet'
import { LandmarkChip } from '../components/home/redesign/HomeLandmark'
import { ROW_H, DISC } from '../components/home/redesign/HomeTopRow'

const HomeScreen = require('../screens/HomeScreen').default
const scroller = () => {
  let n = screen.getByText(t('homeServicesTitle', 'English'))
  while (n && !n.props.onScroll) n = n.parent
  return n
}
const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve() }) }
const props = {
  lang: 'English', facilities: [], dutyFacilityId: null, userLocation: null, facilityRatings: {}, favorites: [],
  notifications: [], weatherData: null, onSelectFacility: () => {}, onOpenMenu: () => {}, onShowNotifs: () => {},
}
const open = async (region, more) => { mockBar.mockClear(); await render(<HomeScreen {...props} {...more} region={region} />); await flush() }
const bar = () => mockBar.mock.calls.at(-1)[0]
const photo = () => screen.queryByTestId('home-landmark', { includeHiddenElements: true })
const strip = () => screen.getByTestId('home-status-strip')
const scrollTo = async y => act(async () => { fireEvent.scroll(scroller(), { nativeEvent: { contentOffset: { y } } }) })
const ALL = ['English', 'Turkish', 'Arabic', 'Russian', 'Greek', 'French', 'Spanish', 'German', 'Persian']
const PHOTO = ['nicosia', 'kyrenia', 'famagusta', 'iskele', 'karpaz']

beforeEach(() => { mockOn = true; mockNight = false })

test.each(PHOTO)('%s: a photo by day and another by night, full credit, a place to open', region => {
  const day = resolveLandmark(region, false), night = resolveLandmark(region, true)
  expect(day.source).toBeTruthy(); expect(night.source).toBeTruthy()
  expect(day.bar).toBe(LANDMARK_LOOK[region].dayBar)
  expect([night.bar, night.shade]).toEqual(['light', 0])
  for (const f of [day.name, day.placeId, day.credit.credit, day.credit.license, day.credit.licenseUrl, day.credit.sourceUrl]) expect(f).toBeTruthy()
})
test('Girne credits the Queen\'s Window photo, not the old hero\'s', () => {
  expect(resolveLandmark('kyrenia', false).credit.credit).toBe('Maris Teteris')
})
test.each(['morphou', 'lefke', null, undefined, 'somewhere'])('%s: plain Home', async region => {
  expect(resolveLandmark(region, false)).toBeNull()
  await open(region)
  expect(photo()).toBeNull()
  expect(bar()).toBe('dark')
  expect(StyleSheet.flatten(strip().props.style)).toMatchObject({ borderBottomWidth: 0 })
  expect(StyleSheet.flatten(strip().props.style).opacity).toBeUndefined()
})
test('switch off: a district with a photo renders exactly what a render without the feature does', async () => {
  mockOn = false
  await open('kyrenia')
  expect(photo()).toBeNull()
  expect(bar()).toBe('dark')
  expect(screen.queryAllByText('Aziz Hilarion Kalesi')).toHaveLength(0)
  expect(StyleSheet.flatten(screen.getByLabelText('ADA').props.style).height).toBe(ROW_H)
})
test('the photo takes no space and no touches, and the logo row keeps its height', async () => {
  await open('kyrenia')
  expect(StyleSheet.flatten(photo().props.style)).toMatchObject({ position: 'absolute', top: 0 })
  expect(photo().props.pointerEvents).toBe('none')
  expect(DISC).toBe(ROW_H)
})
test('clock icons: per district by day, white at night, dark once the strip is in; back at the top they return', async () => {
  await open('nicosia'); expect(bar()).toBe('dark')
  await open('kyrenia'); expect(bar()).toBe('light')
  await scrollTo(3); expect(bar()).toBe('light')
  await scrollTo(7); expect(bar()).toBe('dark')   // before the white disc reaches the clock
  await scrollTo(40); expect(bar()).toBe('dark')
  await scrollTo(0); expect(bar()).toBe('light')
  mockNight = true
  await open('nicosia'); expect(bar()).toBe('light')
})
test('the side menu is light: dark clock icons while it is open over a photo', async () => {
  await open('kyrenia', { menuOpen: true }); expect(bar()).toBe('dark')
  await open('kyrenia', { menuOpen: false }); expect(bar()).toBe('light')
})
test('closing the sheet while the place loads cancels the jump', async () => {
  let wanted
  await render(<LandmarkChip landmark={resolveLandmark('kyrenia', false)} lang="English" onOpenPlace={(id, w) => { wanted = w; return new Promise(() => {}) }} />)
  await act(async () => { fireEvent.press(screen.getByLabelText(`Aziz Hilarion Kalesi, ${t('heroCreditTitle', 'English')}`)) })
  await act(async () => { fireEvent.press(screen.getByText(t('homeLandmarkOpen', 'English'))) })
  expect(wanted()).toBe(true)
  await act(async () => { fireEvent.press(screen.getByLabelText(t('uiClose', 'English'))) })
  expect(wanted()).toBe(false)
})
test('the landmark name opens the credit and the place', async () => {
  const onOpenPlace = jest.fn().mockResolvedValueOnce(false).mockResolvedValue(true)
  const landmark = resolveLandmark('kyrenia', false)
  await render(<LandmarkChip landmark={landmark} lang="Turkish" onOpenPlace={onOpenPlace} />)
  expect(screen.queryAllByText('Maris Teteris', { exact: false })).toHaveLength(0)
  await act(async () => { fireEvent.press(screen.getByLabelText(`Aziz Hilarion Kalesi, ${t('heroCreditTitle', 'Turkish')}`)) })
  expect(screen.queryAllByText('Maris Teteris', { exact: false }).length).toBeGreaterThan(0)
  expect(screen.queryAllByText(t('homeLandmarkNote', 'Turkish'))).toHaveLength(1)
  await act(async () => { fireEvent.press(screen.getByText(t('homeLandmarkOpen', 'Turkish'))) })
  expect(onOpenPlace).toHaveBeenCalledWith(landmark.placeId, expect.any(Function))
  expect(screen.queryAllByText(t('uiLoadFailed', 'Turkish'))).toHaveLength(1)
  // the place did not load: the sheet stays, and a second tap works
  expect(screen.queryAllByText(t('homeLandmarkNote', 'Turkish'))).toHaveLength(1)
  await act(async () => { fireEvent.press(screen.getByText(t('homeLandmarkOpen', 'Turkish'))) })
  expect(onOpenPlace).toHaveBeenCalledTimes(2)
  expect(screen.queryAllByText(t('homeLandmarkNote', 'Turkish'))).toHaveLength(0)
})
test('the old hero\'s credit sheet is unchanged: its own title and note, no Keşfet button', async () => {
  await render(<HeroCreditSheet visible credit={resolveLandmark('nicosia', false).credit} lang="English" onClose={() => {}} />)
  expect(screen.queryAllByText(t('heroCreditTitle', 'English'))).toHaveLength(1)
  expect(screen.queryAllByText(t('heroCreditNote', 'English'))).toHaveLength(1)
  expect(screen.queryAllByText(t('homeLandmarkOpen', 'English'))).toHaveLength(0)
})
test('every language has its own words for the button and the note', () => {
  for (const k of ['homeLandmarkOpen', 'homeLandmarkNote']) expect(new Set(ALL.map(l => t(k, l))).size).toBe(9)
})
// Anchored by the bottom: the fade must end in the same place on every phone, with no gap at the sides or the top.
test.each([[320, 0], [320, 24], [360, 24], [360, 52], [384, 36], [390, 47], [393, 59], [412, 48], [430, 59], [440, 62], [768, 24]])(
  'frame %i wide, %i status bar: fills the box, bottom edge fixed', (w, inset) => {
    const f = landmarkFrame(w, inset)
    expect(f.height).toBe(inset + LANDMARK_END)
    expect(f.imageH).toBeGreaterThanOrEqual(f.height - 0.001)
    expect(f.imageW).toBeGreaterThanOrEqual(w)
    expect(f.imageLeft + f.imageW).toBeGreaterThanOrEqual(w - 0.001)
    expect(f.imageLeft).toBeLessThanOrEqual(0)
    expect(f.imageH / f.imageW).toBeCloseTo(LANDMARK_ASPECT)
  })
