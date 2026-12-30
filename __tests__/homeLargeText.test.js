// Home and Düzenle with the phone's biggest text: no word lost, growth limited, normal size untouched.
const mockWin = { width: 360, height: 640, scale: 3, fontScale: 1 }
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ __esModule: true, default: () => mockWin }))
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null, Feather: () => null, MaterialCommunityIcons: () => null }))
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default)
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'))
jest.mock('../utils/useReduceMotion', () => () => true)
jest.mock('../lib/supabase', () => ({ supabase: {} }))

import { readFileSync } from 'fs'
import { render, screen } from '@testing-library/react-native'
import { Platform, StyleSheet } from 'react-native'
import { t } from '../constants/i18n'
import { moduleById, categoryOf, HOME_GROUPS } from '../constants/homeGroups'
import ScaledText, { HOME_TEXT_CAP } from '../components/ui/ScaledText'
import { ServiceTile } from '../components/home/redesign/ServicePanels'
import { EmergencyTile, trioMetrics } from '../components/home/redesign/Widgets'
import { AllServicesButton, CustomiseCard, ServicesHeader } from '../components/home/redesign/HomeServices'
import ModuleTile from '../components/home/ModuleTile'
import { tileLabel } from '../constants/homeModules'
import FavouritesEditSheet from '../components/home/FavouritesEditSheet'

const osBefore = Platform.OS
beforeEach(() => { Platform.OS = 'android'; mockWin.fontScale = 1 })
afterAll(() => { Platform.OS = osBefore })
const lineOf = el => StyleSheet.flatten(el.props.style).lineHeight
const drawn = el => lineOf(el) * mockWin.fontScale   // what Android makes of it: the uncapped system scale

describe('line height follows the text cap on Android', () => {
  const show = async (cap = 1.15) => { await render(<ScaledText style={{ lineHeight: 16 }} maxFontSizeMultiplier={cap}>x</ScaledText>); return screen.getByText('x') }
  test('at 2x it stops at the cap', async () => { mockWin.fontScale = 2; expect(drawn(await show())).toBeCloseTo(16 * 1.15) })
  test.each([0.85, 1, 1.15])('at %s nothing changes', async f => { mockWin.fontScale = f; expect(lineOf(await show())).toBe(16) })
  test('no cap: left alone', async () => { mockWin.fontScale = 2; expect(lineOf(await show(null))).toBe(16) })
  test('iPhone already caps it', async () => { Platform.OS = 'ios'; mockWin.fontScale = 2; expect(lineOf(await show())).toBe(16) })
})

describe.each([['Home', p => <ServiceTile {...p} cat="homeLife" />], ['Düzenle', p => <ModuleTile {...p} labelOverride={tileLabel(p.mod, 'Turkish')} />]])('a long module name in %s', (_, tile) => {
  const show = async () => {
    await render(tile({ mod: moduleById('homeServices'), lang: 'Turkish', onPress: () => {} }))
    const label = screen.getByText(/Onarım/)
    return [label.props.numberOfLines, StyleSheet.flatten(label.parent.props.style).height]
  }
  test('at 2x it has a spare line and a box that can grow', async () => { mockWin.fontScale = 2; expect(await show()).toEqual([3, 'auto']) })
  test('at normal size: two lines, fixed box', async () => { const [n, h] = await show(); expect(n).toBe(2); expect(h).toBeGreaterThanOrEqual(32) })
})

test('a module name keeps both lines inside its normal box at 2x', async () => {
  mockWin.fontScale = 2
  await render(<ServiceTile mod={moduleById('homeServices')} cat="homeLife" lang="Turkish" onPress={() => {}} />)
  const label = screen.getByText(/Onarım/)
  expect(label).toBeTruthy()
  expect(drawn(label) * 2).toBeLessThanOrEqual(38)
})

test('"Acil" keeps its line on the emergency tile at 2x', async () => {
  mockWin.fontScale = 2
  const trio = trioMetrics(360)
  await render(<EmergencyTile lang="Turkish" onPress={() => {}} height={112} trio={trio} />)
  const title = screen.getAllByText(/Acil/)[0]
  expect(drawn(title)).toBeCloseTo(trio.line * trio.cap)
})

describe('Hizmetler header, button and card', () => {
  const show = () => render(<>
    <ServicesHeader lang="Turkish" onEdit={() => {}} onSeeAll={() => {}} />
    <AllServicesButton lang="Turkish" count={18} onPress={() => {}} />
    <CustomiseCard lang="Turkish" onOpen={() => {}} onDismiss={() => {}} />
  </>)
  const title = () => screen.getByText(t('homeServicesTitle', 'Turkish'))
  test('growth is limited, and large text is never cut', async () => {
    mockWin.fontScale = 2
    await show()
    for (const el of screen.getAllByText(/./)) expect(el.props.maxFontSizeMultiplier).toBe(HOME_TEXT_CAP)
    for (const el of [title(), screen.getByText(t('homeCustomiseBody', 'Turkish')), screen.getByText(/18/)]) expect(el.props.numberOfLines).toBeUndefined()
    let pill = screen.getByText(/18/)
    while (!StyleSheet.flatten(pill.props.style)?.borderWidth) pill = pill.parent
    expect(StyleSheet.flatten(pill.props.style)).toMatchObject({ height: 'auto', minHeight: 48 })
  })
  test('large text: the links sit under the title, which has the whole row width', async () => {
    mockWin.fontScale = 2
    await show()
    const wrap = StyleSheet.flatten(title().parent.props.style)
    expect(wrap.flex).toBeUndefined()
    expect(StyleSheet.flatten(title().parent.parent.props.style)).toMatchObject({ flexDirection: 'column', alignItems: 'stretch' })
  })
  test('normal size keeps its line limits', async () => {
    await show()
    expect(title().props.numberOfLines).toBe(1)
    expect(screen.getByText(t('homeCustomiseTitle', 'Turkish')).props.numberOfLines).toBe(2)
  })
})

describe('Düzenle', () => {
  const show = () => render(<FavouritesEditSheet visible pins={new Array(8).fill(null)} usage={{}}
    visibleIds={['duty', 'emergency', 'liveScores', 'events', 'pets', 'hotels']} third="liveScores" lang="Turkish" onSave={() => {}} onClose={() => {}} />)
  const scrolls = text => {
    let el = screen.getAllByText(text)[0]
    while (el && !/ScrollView/.test(el.type)) el = el.parent
    return !!el
  }
  const hint = t('favEditHint', 'Turkish')
  const listHeading = t(HOME_GROUPS.find(g => g.key === categoryOf('pets')).titleKey, 'Turkish')
  test('large text: everything under the title scrolls together', async () => {
    mockWin.fontScale = 2
    await show()
    expect(scrolls(hint)).toBe(true)
    expect(scrolls(listHeading)).toBe(true)
    expect(scrolls(t('favDone', 'Turkish'))).toBe(false)
  })
  test('normal size: only the module list scrolls, as before', async () => {
    await show()
    expect(scrolls(hint)).toBe(false)
    expect(scrolls(listHeading)).toBe(true)
  })
  test('all its text has a limit', async () => {
    mockWin.fontScale = 2
    await show()
    for (const el of screen.getAllByText(/./)) expect(el.props.maxFontSizeMultiplier).toBeLessThanOrEqual(HOME_TEXT_CAP)
  })
})

// A raw RN Text here would bring the lost second line back.
test.each(['ModuleTile', 'FavouritesEditSheet', 'redesign/Widgets', 'redesign/ServicePanels', 'redesign/ThirdTile', 'redesign/CityLine',
  'redesign/VelesBanner', 'redesign/HomeServices', 'redesign/DuyurularBanner', 'redesign/TourChip'])('%s draws its text with ScaledText, capped', f => {
  const src = readFileSync(`${__dirname}/../components/home/${f}.js`, 'utf8')
  expect(src).toMatch(/import Text(, \{[^}]*\})? from '[./]+ui\/ScaledText'/)
  const tags = src.match(/<Text\b[\s\S]*?>(?=[^=])/g)
  expect(tags.length).toBeGreaterThan(0)
  expect(tags.filter(x => !x.includes('maxFontSizeMultiplier'))).toEqual([])
})

test.each(['redesign/DuyurularBanner', 'redesign/TourChip', 'redesign/HomeServices'])('%s lifts its line limits with large text', f => {
  const src = readFileSync(`${__dirname}/../components/home/${f}.js`, 'utf8')
  const fixed = (src.match(/<Text\b[\s\S]*?>(?=[^=])/g)).filter(x => /numberOfLines=\{\d/.test(x))
  expect(fixed.filter(x => !x.includes('s.linkText'))).toEqual([])
})
