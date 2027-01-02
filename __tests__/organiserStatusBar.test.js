// The organiser form and its fix request / sent layers show dark status bar icons; the dark crop screen (its ScreenHeader) still gets light ones,
// and the rules page over it dark ones. RN's StatusBar is a stack where the last mounted entry wins: the mock keeps that stack.
let mockStack = []
const mockClient = {
  from: () => { const c = new Proxy({}, { get: (_, k) => (k === 'then' ? res => res({ data: null, error: null }) : () => c) }); return c },
  rpc: async () => ({ data: null, error: null }),
}
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null, Feather: () => null }))
jest.mock('../lib/supabase', () => ({ supabase: mockClient }))
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default)
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'))
jest.mock('@react-native-community/datetimepicker', () => ({ __esModule: true, default: () => null, DateTimePickerAndroid: { open: jest.fn() } }))
jest.mock('../components/events/VenuePage', () => ({ __esModule: true, default: () => null }))
jest.mock('../utils/eventPhotoUpload', () => ({
  pickEventPhoto: jest.fn(async () => ({ ok: true, asset: { uri: 'file:///p.jpg', width: 900, height: 1200, mime: 'image/jpeg' } })),
  uploadEventPhoto: jest.fn(() => ({ promise: new Promise(() => {}), abort() {} })), removeEventPhoto: jest.fn(async () => true), signEventPhotos: jest.fn(async () => ({})),
}))
jest.mock('../components/SplashStatusBar', () => {
  const { useEffect } = require('react')
  return { __esModule: true, default: ({ style }) => {
    useEffect(() => { const e = { style }; mockStack.push(e); return () => { mockStack = mockStack.filter(x => x !== e) } }, [style])
    return null
  } }
})

const React = require('react')
const TestRenderer = require('react-test-renderer')
const { act } = TestRenderer
const EventFormScreen = require('../screens/EventFormScreen').default
const OrganiserFixView = require('../components/events/OrganiserFixView').default
const OrganiserSentView = require('../components/events/OrganiserSentView').default
const PosterCropScreen = require('../screens/PosterCropScreen').default
const { default: PosterRulesPage } = require('../components/events/PosterRules')

const bar = () => mockStack[mockStack.length - 1]?.style
const settle = async () => { for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve() }) }
let r
const open = async state => {
  const draft = state && { id: '11111111-1111-4111-8111-111111111111', kind: 'new', state, version: 1, title: 'Jazz Night', category: 'music', photos: [],
    start_date: '2099-12-26T19:00:00Z', fix_items: state === 'needs_fix' ? [{ field: 'title', reason_key: null, note: 'x' }] : [] }
  await act(async () => {
    r = TestRenderer.create(React.createElement(EventFormScreen, { session: { user: { id: 'u' } }, lang: 'Turkish', profile: { date_of_birth: '1990-01-01' }, draft, backRef: { current: null }, onBack() {} }))
  })
  await settle()
}
afterEach(async () => { await act(async () => { r.unmount() }); expect(mockStack).toEqual([]) })

test('fix request: dark icons, and still dark on the form behind it', async () => {
  await open('needs_fix')
  expect(r.root.findAllByType(OrganiserFixView)).toHaveLength(1)
  expect(bar()).toBe('dark')
  await act(async () => { r.root.findByType(OrganiserFixView).props.onJump({ field: 'title' }) })
  expect(r.root.findAllByType(OrganiserFixView)).toHaveLength(0)
  expect(bar()).toBe('dark')
})

test('sent: dark icons', async () => {
  await open('pending')
  expect(r.root.findAllByType(OrganiserSentView)).toHaveLength(1)
  expect(bar()).toBe('dark')
})

test('crop is light on its dark ground, the rules page over it is dark, and each gives the bar back', async () => {
  await open(null)
  expect(bar()).toBe('dark')
  const add = r.root.findAll(n => n.props.onPress && n.props.accessibilityLabel === require('../constants/i18n').t('evOrgPosterAdd', 'Turkish'))[0]
  await act(async () => { add.props.onPress() })
  await settle()
  expect(r.root.findAllByType(PosterCropScreen)).toHaveLength(1)
  expect(bar()).toBe('light')
  await act(async () => { r.root.findByType(PosterCropScreen).props.onOpenRules() })
  expect(r.root.findAllByType(PosterRulesPage)).toHaveLength(1)
  expect(bar()).toBe('dark')
  await act(async () => { r.root.findByType(PosterRulesPage).props.onBack() })
  expect(bar()).toBe('light')
  await act(async () => { r.root.findByType(PosterCropScreen).props.onBack() })
  expect(bar()).toBe('dark')
})
