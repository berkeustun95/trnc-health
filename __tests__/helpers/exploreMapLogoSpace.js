/* eslint-env jest */
// The Keşfet map, rendered: how far each bottom card or panel sits above the map's own bottom, where the map
// provider draws its logo. Both logo-space test files share this; whether the binary draws Google's map is read
// once when the screen is first required, so each answer needs a file of its own (global.__noGoogleLayer).
import React from 'react'
import { Platform, StyleSheet } from 'react-native'
import { render, screen, fireEvent, act } from '@testing-library/react-native'
import { t } from '../../constants/i18n'

jest.mock('react-native-maps', () => {
  const React = require('react')
  const { View } = require('react-native')
  const MapView = React.forwardRef((props, ref) => {
    React.useImperativeHandle(ref, () => ({
      animateToRegion() {}, animateCamera() {}, fitToCoordinates() {}, pointForCoordinate: () => Promise.resolve({ x: 0, y: 0 }),
    }))
    return React.createElement(View, { testID: 'map', ...props })
  })
  const Marker = ({ coordinate, onPress }) => React.createElement(View, { testID: `marker:${coordinate.latitude},${coordinate.longitude}`, onPress })
  return { __esModule: true, default: MapView, Marker, Polyline: () => null, PROVIDER_GOOGLE: 'google' }
})
jest.mock('supercluster', () => class {
  load(points) { this.points = points; return this }
  getClusters() { return this.points ?? [] }
  getClusterExpansionZoom() { return 14 }
})
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null, Feather: () => null }))
jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native')
  return { SafeAreaView: View, useSafeAreaInsets: () => ({ top: 0, bottom: 34, left: 0, right: 0 }) }
})
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'))
jest.mock('expo-location', () => ({
  Accuracy: { Balanced: 3, High: 4 },
  getForegroundPermissionsAsync: async () => ({ status: 'granted', canAskAgain: true }),
}))
jest.mock('../../lib/supabase', () => {
  const query = table => {
    const q = new Proxy({}, {
      get: (_, key) => (key === 'then'
        ? (ok, bad) => Promise.resolve({ data: global.__mapRows?.[table] ?? [], error: null }).then(ok, bad)
        : () => q),
    })
    return q
  }
  return { supabase: { from: query, rpc: jest.fn(async () => ({ data: null, error: null })) }, isGuest: () => false }
})
jest.mock('../../utils/googleMap', () => ({ MAP_PROVIDER: undefined, NO_POI_STYLE: [], get GOOGLE_MAP_OK() { return !global.__noGoogleLayer } }))
jest.mock('../../utils/loadEateryPartners', () => ({ EATERY_GATES: {}, loadEateryPartners: async () => ({ rows: [], error: null }) }))
jest.mock('../../utils/permissionPrimer', () => ({ requestWithPrimer: jest.fn() }))
jest.mock('../../utils/locationServices', () => ({ askedFix: async () => null, askedWatch: async () => null }))
jest.mock('../../utils/logContactEvent', () => ({ logContactEvent: jest.fn() }))
jest.mock('../../screens/ExploreScreen', () => ({ BROWSE_COLS: 'id', placeName: p => p.name }))
jest.mock('../../components/home/redesign/RedesignHero', () => ({ CHIP_CAP: 1.2, CHIP_CAP_NARROW: 1 }))
jest.mock('../../components/checkins/GooglePlaceSheet', () => () => null)
jest.mock('../../components/events/EventMapSheet', () => () => null)

const EN = 'English'
const text = key => t(key, EN)
const settle = () => act(async () => {})
const press = async node => { await fireEvent.press(node, { stopPropagation() {} }); await settle() }

const clinic = { id: 'f1', type: 'clinic', name: 'Invented Clinic', address: 'Invented Street', provider_id: 'p1', latitude: 35.2, longitude: 33.4, status: 'active' }
const hotel = { id: 'h1', name: 'Invented Hotel', region: 'girne', kitob_class: null, lat: 35.3, lng: 33.5 }
const stop = (id, latitude) => ({ id, name: `Invented stop ${id}`, category: 'museum', region: 'girne', latitude, longitude: 33.3 })
const routes = {
  places: [stop('s1', 35.34), stop('s2', 35.341)],
  walking_routes: [{ id: 'r1', region: 'girne', name_i18n: { en: 'Invented walk' }, sort_order: 1, is_active: true,
    walking_route_stops: [{ position: 1, place_id: 's1' }, { position: 2, place_id: 's2' }] }],
}

const openRoute = () => press(screen.getByLabelText('Invented walk'))

// [what, rows the server answers with, screen props, how to get there, a node inside it]
const SURFACES = [
  ['the Near me pill', {}, {}, null, () => screen.getByText(text('nearNowTitle'))],
  ['the Near me panel', {}, {}, () => press(screen.getByText(text('nearNowTitle'))), () => screen.getByText(text('nearNowNeedLocation'))],
  ['a pin card', {}, { facilities: [clinic] }, () => press(screen.getByTestId('marker:35.2,33.4')), () => screen.getByText('Invented Clinic')],
  ['the routes notice', {}, { initialRoutesMode: true }, null, () => screen.getByText(text('routesEmpty'))],
  ['the route picker', routes, { initialRoutesMode: true }, null, () => screen.getByText('Invented walk')],
  ['the route panel', routes, { initialRoutesMode: true }, openRoute, () => screen.getByText(text('routeEstimateNote'))],
  ['the walk panel', routes, { initialRoutesMode: true }, async () => { await openRoute(); await press(screen.getByText(text('routeStart'))) },
    () => screen.getByText(text('walkNextStop'))],
  ['the events strip', {}, { initialEventsMode: true, onSelectEvent: () => {} }, null, () => screen.getByText(text('mapEventsEmpty'))],
  ['a hotel card', { hotels: [hotel] }, { onOpenHotel: () => {} },
    async () => { await press(screen.getByText(text('accomTabHotels'))); await press(screen.getByTestId('marker:35.3,33.5')) },
    () => screen.getByText('Invented Hotel')],
]

// The offset of the first box around the node that sets one: the card or panel itself.
const bottomOf = node => {
  for (let n = node; n; n = n.parent) {
    const bottom = StyleSheet.flatten(n.props.style)?.bottom
    if (bottom !== undefined) return bottom
  }
  return null
}

export function describeLogoSpace(os, clear) {
  describe(`${os}: bottom cards and panels leave ${clear} for the map logo`, () => {
    const realOS = Platform.OS
    beforeEach(() => { Platform.OS = os })
    afterEach(() => { Platform.OS = realOS; delete global.__mapRows })

    describe.each([false, true])('under the tab bar: %s', underTabBar => {
      test.each(SURFACES)('%s', async (_, rows, props, go, find) => {
        global.__mapRows = rows
        const ExploreMapScreen = require('../../screens/ExploreMapScreen').default
        await render(<ExploreMapScreen facilities={[]} lang={EN} underTabBar={underTabBar} {...props} />)
        await settle()
        if (go) await go()
        const map = screen.getByTestId('map')
        const mapBottom = map.props.mapPadding.bottom
        if (underTabBar) expect(mapBottom).toBeGreaterThan(0)
        else expect(mapBottom).toBe(0)
        expect(map.props.toolbarEnabled).toBe(false)
        expect(bottomOf(find())).toBe(mapBottom + clear)
      })
    })
  })
}
