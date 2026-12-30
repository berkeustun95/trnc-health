// Renders the towing list path: no towing company without a logo exists in today's data, so this is the only
// place the drawing is ever seen (PR #906).
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default)
jest.mock('@expo/vector-icons', () => {
  const React = require('react')
  const Ionicons = ({ name }) => React.createElement('Ionicon', { name })
  return new Proxy({}, { get: (_, key) => (key === 'Ionicons' ? Ionicons : () => null) })
})
jest.mock('../utils/pictureIntact', () => ({ pictureIntact: () => Promise.resolve(true) }))
jest.mock('../utils/logContactEvent', () => ({ logContactEvent: () => {} }))
jest.mock('../lib/supabase', () => {
  const q = { select: () => q, eq: () => Promise.resolve({ data: global.__towing, error: null }) }
  return { supabase: { from: () => q } }
})

const React = require('react')
const rtl = require('@testing-library/react-native')
const images = require('../constants/moduleIconImages').default
const { moduleById } = require('../constants/homeGroups')
const { ListCard, EmptyState } = require('../components/ui')
const TowingScreen = require('../screens/TowingScreen').default

const h = React.createElement
const walk = (n, out = []) => {
  if (Array.isArray(n)) n.forEach(c => walk(c, out))
  else if (n && typeof n === 'object') { out.push(n); walk(n.children || [], out) }
  return out
}
let view
const render = async el => { view = await rtl.render(el) }
const nodes = () => walk(view.toJSON())
const drawings = () => nodes().filter(n => n.type === 'Image' && n.props.source === images.towing)
const icons = () => nodes().filter(n => n.type === 'Ionicon').map(n => n.props.name)

test('a ListCard with the towing module and no logo draws the towing picture', async () => {
  expect(images.towing).toBeDefined()
  await render(h(ListCard, { title: 'Firm', leading: { mod: moduleById('towing'), category: 'homeLife' }, lang: 'Turkish' }))
  expect(view.getByText('Firm')).toBeTruthy()
  expect(drawings()).toHaveLength(1)
  expect(icons()).not.toContain('car-outline')
})

test('the towing EmptyState draws the towing picture', async () => {
  await render(h(EmptyState, { mod: moduleById('towing'), category: 'homeLife', title: 'Empty' }))
  expect(drawings()).toHaveLength(1)
  expect(icons()).toEqual([])
})

test('the towing screen lists a company without a logo with the drawing', async () => {
  global.__towing = [{ id: '1', name: 'No Logo Towing', logo_url: null, phone: '+90 533 000 00 00', phone_secondary: null,
    whatsapp: null, vehicle_classes: ['car'], coverage_regions: [], is_24_7: true, starting_price: null }]
  const { DEFAULT_VEHICLE_CLASS } = require('../constants/towing')
  global.__towing[0].vehicle_classes = [DEFAULT_VEHICLE_CLASS]
  await render(h(TowingScreen, { lang: 'Turkish', userLocation: null, onBack: () => {} }))
  expect(await view.findByText('No Logo Towing')).toBeTruthy()
  expect(drawings()).toHaveLength(1)
})

test('the towing screen with no companies draws the picture in the empty state', async () => {
  global.__towing = []
  const { t } = require('../constants/i18n')
  await render(h(TowingScreen, { lang: 'Turkish', userLocation: null, onBack: () => {} }))
  expect(await view.findByText(t('towingEmpty', 'Turkish'))).toBeTruthy()
  expect(drawings()).toHaveLength(1)
})
