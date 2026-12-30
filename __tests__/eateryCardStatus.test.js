// Yeme & İçme list card: the open/closed line has its own full-width row under the logo row, 14 semibold,
// same wording and colours as before; a partner without opening hours gets no line at all.
// Layout is not measured here (jest has no text metrics): wrapping and RTL drawing are device checks.
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default)
jest.mock('@expo/vector-icons', () => new Proxy({}, { get: () => () => null }))
jest.mock('../lib/supabase', () => ({ supabase: {} }))
jest.mock('../utils/loadEateryPartners', () => ({ loadEateryPartners: jest.fn() }))
jest.mock('../components/EateryOrderStatus', () => ({ __esModule: true, default: () => null, fetchMyOrders: jest.fn() }))
jest.mock('../components/EateryQuiz', () => ({ QuizEntryCard: () => null, QuizPage: () => null }))
jest.mock('../screens/EateryPartnerScreen', () => () => null)
jest.mock('../components/EateryBits', () => {
  const { Text } = require('react-native')
  return {
    EateryLogo: () => null,
    useReduceMotion: () => false,
    PlaceholderTag: ({ labelKey = 'placeholder' }) => <Text>{`tag:${labelKey}`}</Text>,
  }
})
jest.mock('../components/ui', () => {
  const { View } = require('react-native')
  return {
    Card: jest.requireActual('../components/ui/Card').default,
    ModuleScreen: ({ children }) => <View>{children}</View>,
    ScreenHeader: () => null,
    ErrorState: () => null,
    CardSkeleton: () => null,
  }
})

const { StyleSheet } = require('react-native')
const { render, act } = require('@testing-library/react-native')
const { loadEateryPartners } = require('../utils/loadEateryPartners')
const EateryScreen = require('../screens/EateryScreen').default
const { t } = require('../constants/i18n')
const { EATERY_DAYS } = require('../constants/eatery')
const { colors } = require('../constants/theme')

// Wednesday 2026-12-30, 12:00 in Cyprus (UTC+2 in winter).
const NOW = new Date('2026-12-30T10:00:00Z')
const week = w => Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map(d => [d, w]))
const partner = (id, extra) => ({ id, slug: `p${id}`, name: `Place ${id}`, category: 'restaurant', region: 'girne', eatery_menu_items: [], eatery_photos: [], ...extra })

const OPEN = partner(1, { opening_hours: week({ open: '09:00', close: '23:00' }) })
const ONE_OFF = partner(2, { opening_hours: week({ open: '09:00', close: '23:00' }), closed_on: '2026-12-30' })
const LATER = partner(3, { opening_hours: week({ open: '18:00', close: '23:00' }) })
const NEVER = partner(4, { opening_hours: week(null) })
const NO_HOURS = partner(5, { opening_hours: null })
// One-off closure today and nothing again until Saturday: the longest line the card can carry.
const LONGEST = partner(6, { opening_hours: { ...week(null), sat: { open: '10:00', close: '22:00' } }, closed_on: '2026-12-30' })

const oneOffTomorrow = lang => `${t('eateryClosedOneOff', lang)} · ${t('eateryReopensTomorrow', lang).replace('{time}', '09:00')}`
const oneOffSaturday = lang => `${t('eateryClosedOneOff', lang)} · ${t('eateryReopensOnDay', lang).replace('{day}', t(EATERY_DAYS.find(([k]) => k === 'sat')[1], lang)).replace('{time}', '10:00')}`

beforeEach(() => jest.useFakeTimers({ now: NOW }))
afterEach(() => jest.useRealTimers())

async function list(rows, lang = 'English') {
  loadEateryPartners.mockResolvedValue({ rows, error: null })
  const view = await render(<EateryScreen lang={lang} onBack={() => {}} onOpenPartner={() => {}} />)
  await act(async () => {})
  return view
}

const flat = el => StyleSheet.flatten(el.props.style) ?? {}
const kids = el => el.children.filter(c => typeof c !== 'string')
const cardOf = (view, name) => {
  let el = view.getByText(name)
  while (el && el.props.accessibilityRole !== 'button' && !String(el.props.accessibilityLabel ?? '').startsWith(name)) el = el.parent
  return el
}

function expectStatusLine(view, name, text, color) {
  const card = cardOf(view, name)
  const line = view.getByText(text)
  // Its own row of the card, directly under the logo row, never inside it.
  expect(line.parent).toBe(card)
  expect(flat(kids(card)[0]).flexDirection).toBe('row')
  expect(kids(card)[1]).toBe(line)
  const style = flat(line)
  expect(style).toMatchObject({ fontSize: 14, fontFamily: 'Inter_600SemiBold', color })
  // Full width and free to wrap: nothing truncates it, shrinks it or pins it to one side.
  expect(line.props.numberOfLines).toBeUndefined()
  expect(line.props.adjustsFontSizeToFit).toBeUndefined()
  for (const key of ['width', 'maxWidth', 'height', 'flex', 'alignSelf', 'textAlign', 'writingDirection', 'marginLeft', 'marginRight', 'paddingLeft', 'paddingRight']) {
    expect([key, style[key]]).toEqual([key, undefined])
  }
  expect(card.props.accessibilityLabel).toContain(text)
}

test('open: "open until" in the open colour', async () => {
  const view = await list([OPEN])
  expectStatusLine(view, 'Place 1', t('eateryOpenUntil', 'English').replace('{time}', '23:00'), colors.primaryDark)
})

test('closed for one day: the closure and the reopening in the warning colour', async () => {
  const view = await list([ONE_OFF])
  expectStatusLine(view, 'Place 2', oneOffTomorrow('English'), colors.dangerInk)
})

test('opens later today: neutral colour', async () => {
  const view = await list([LATER])
  expectStatusLine(view, 'Place 3', t('eateryOpensToday', 'English').replace('{time}', '18:00'), colors.textSecondary)
})

test('no opening in the coming week: closed, in the warning colour', async () => {
  const view = await list([NEVER])
  expectStatusLine(view, 'Place 4', t('towingClosedToday', 'English'), colors.dangerInk)
})

test('no opening hours: no status line, and the label claims nothing', async () => {
  const view = await list([NO_HOURS])
  const card = cardOf(view, 'Place 5')
  expect(kids(card)).toHaveLength(1)
  expect(card.props.accessibilityLabel).toBe(`Place 5, ${t('eateryCatRestaurant', 'English')}`)
})

test('the line stays in place without a region, and above the unpublished tag', async () => {
  const view = await list([{ ...OPEN, region: null, is_active: false }])
  const text = t('eateryOpenUntil', 'English').replace('{time}', '23:00')
  expectStatusLine(view, 'Place 1', text, colors.primaryDark)
  const card = cardOf(view, 'Place 1')
  expect(kids(card).indexOf(view.getByText('tag:eateryUnpublishedTag'))).toBeGreaterThan(1)
})

test.each(['German', 'Greek', 'Russian', 'Arabic', 'Persian'])('the longest line is shown whole in %s', async lang => {
  const view = await list([LONGEST], lang)
  const text = oneOffSaturday(lang)
  // Guards the fixture: a missing translation would render English and prove nothing about length or script.
  expect(text).not.toBe(oneOffSaturday('English'))
  expectStatusLine(view, 'Place 6', text, colors.dangerInk)
})
