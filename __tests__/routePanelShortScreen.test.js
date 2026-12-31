/* eslint-env jest */
// Başla, the walk buttons and the panel height: nothing fixed may outgrow the card on a short screen or at large text.
import React from 'react'
import { StyleSheet } from 'react-native'
import { render, screen } from '@testing-library/react-native'

let mockWindow
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ __esModule: true, default: () => mockWindow }))
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }))
jest.mock('react-native-maps', () => ({ Marker: () => null, Polyline: () => null }))
jest.mock('expo-location', () => ({}))
jest.mock('@react-native-async-storage/async-storage', () => ({ getItem: jest.fn(), setItem: jest.fn() }))
jest.mock('../lib/supabase', () => ({ supabase: {} }))
jest.mock('../screens/ExploreScreen', () => ({ placeName: p => p.name }))
jest.mock('../components/ui', () => ({ IconButton: () => null }))
jest.mock('../utils/locationServices', () => ({ askedWatch: jest.fn() }))
jest.mock('../utils/permissionPrimer', () => ({ requestWithPrimer: jest.fn() }))
jest.mock('../utils/logContactEvent', () => ({ logContactEvent: jest.fn() }))

import { RoutePanel, WalkPanel } from '../components/WalkingRoutes'
import OsmAttribution from '../components/OsmAttribution'
import { t } from '../constants/i18n'

const TR = 'Turkish'
const route = {
  id: 'r1', region: 'Kyrenia', name_i18n: { tr: 'Örnek Yürüyüş', en: 'Example walk' }, estimate: { km: 2, min: 40 }, legs: [],
  stops: [0, 1, 2].map(i => ({ id: `p${i}`, name: `Yer ${i}`, category: 'museum', latitude: 35, longitude: 33 })),
}
const inScroll = text => {
  for (let n = screen.getByText(text); n; n = n.parent) if (/ScrollView/.test(n.type)) return true
  return false
}
const note = t('routeEstimateNote', TR)
const panel = () => render(<RoutePanel route={route} lang={TR} maxHeight={288} onClose={() => {}} onSelectStop={() => {}} onStart={() => {}} bottom={100} />)

test.each([
  ['tall, normal text', 853, 1, false, false],
  ['tall, 1.2', 853, 1.2, false, false],
  ['tall, largest text', 853, 2, true, false],
  ['short, normal text', 568, 1, true, false],
  ['short, 1.15', 568, 1.15, true, false],
  ['short, 1.2', 640, 1.2, true, false],
  ['short, largest text', 568, 2, true, true],
])('route panel, %s', async (_, height, fontScale, text, name) => {
  mockWindow = { width: 320, height, fontScale, scale: 2 }
  await panel()
  expect(screen.getByText(note)).toBeTruthy()
  expect(inScroll(note)).toBe(text)
  expect(screen.getAllByText('Örnek Yürüyüş')).toHaveLength(1)
  expect(inScroll('Örnek Yürüyüş')).toBe(name)
  expect(inScroll('Yer 0')).toBe(true)
  expect(inScroll(/^Turizm Bakanlığı/)).toBe(fontScale > 1.2)
  expect(screen.getByText(t('routeStart', TR))).toBeTruthy()
  expect(inScroll(t('routeStart', TR))).toBe(false)
})

test.each([['next stop', 0, 'walkDirections', 'walkNextStop'], ['done', 3, 'walkEnd', 'walkDone']])(
  'walk panel, %s: height limit, buttons fixed, text scrolls', async (_, next, button, body) => {
    mockWindow = { width: 320, height: 568, fontScale: 2, scale: 2 }
    const view = await render(<WalkPanel route={route} lang={TR} walk={{ next }} pos={null} status="denied" onPrev={() => {}} onNext={() => {}}
      onEnd={() => {}} onSelectStop={() => {}} bottom={100} maxHeight={300} />)
    expect(StyleSheet.flatten(view.toJSON().props.style).maxHeight).toBe(300)
    expect(inScroll(t(body, TR))).toBe(true)
    expect(screen.getByText(t(button, TR))).toBeTruthy()
    expect(inScroll(t(button, TR))).toBe(false)
  })

test('the map credit stops growing before it reaches the map logo; elsewhere it grows freely', async () => {
  await render(<><OsmAttribution lang={TR} overlay /><OsmAttribution lang={TR} /></>)
  expect(screen.getAllByText(t('osmAttribution', TR)).map(n => n.props.maxFontSizeMultiplier)).toEqual([1.3, undefined])
})
