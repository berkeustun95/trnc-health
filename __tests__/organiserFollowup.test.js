// Slice 4 follow-up: the result line sits above the scrolling list, the Review screen asks for dark status bar icons before it opens (Android),
// and no Arabic / Persian organiser text ends in a left-to-right arrow.
let mockClient
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null, Feather: () => null }))
jest.mock('../lib/supabase', () => ({ supabase: new Proxy({}, { get: (_, k) => mockClient?.[k] }) }))
jest.mock('../utils/adminNotify', () => ({ notifyUser: jest.fn(async () => true) }))
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default)
jest.mock('../utils/signOut', () => ({ signOutThisDevice: jest.fn() }))
jest.mock('../screens/GaragesScreen', () => ({ __esModule: true, default: () => null }))
jest.mock('../components/SplashStatusBar', () => ({ __esModule: true, default: ({ style }) => require('react').createElement('Bar', { barStyle: style }) }))

const { t } = require('../constants/i18n')
const { makeFake } = require('./helpers/organiserFake')

const item = { id: '11111111-1111-4111-8111-111111111111', kind: 'new', version: 2, title: 'Jazz Night', start_date: '2099-12-26T19:00:00Z', venue_name: 'Sahne Bar',
  organizer_name: 'Sahne Bar', submitted_at: '2026-12-20T10:00:00Z', starts_within_24h: false, resent: false, prev_fix_items: [], photos: [], private_object_etags: [] }
const settle = async act => { for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve() }) }

describe('EventsTab: the result line is pinned above the list', () => {
  test('a message from the review list renders outside the FlatList, so scrolling cannot hide it', async () => {
    const React = require('react')
    const { FlatList } = require('react-native')
    const TestRenderer = require('react-test-renderer')
    const { act } = TestRenderer
    const list = { data: [], count: 0, error: null }
    const chain = () => new Proxy({}, { get: (_, k) => (k === 'then' ? res => res(list) : () => chain()) })
    mockClient = { from: () => chain(), rpc: async name => ({ data: name === 'admin_event_review_queue' || name === 'admin_hidden_events' ? [] : null, error: null }) }
    const { EventsTab } = require('../screens/AdminScreen')
    const Review = require('../components/admin/OrganiserReviewList').default
    let r
    await act(async () => { r = TestRenderer.create(React.createElement(EventsTab)) })
    await settle(act)
    await act(async () => { r.root.findByType(Review).props.onNotice({ message: 'Sent to the organiser.', sticky: true }) })
    const has = root => root.findAll(n => n.type === 'Text' && [].concat(n.props.children).join('') === 'Sent to the organiser.').length
    expect(has(r.root)).toBe(1)
    expect(has(r.root.findByType(FlatList))).toBe(0)
    await act(async () => { r.unmount() })
  })
})

describe('EventsTab: result lines and the alert', () => {
  const mount = async props => {
    const React = require('react')
    const TestRenderer = require('react-test-renderer')
    const { act } = TestRenderer
    const calls = []
    const list = { data: [], count: 0, error: null }
    const chain = () => new Proxy({}, { get: (_, k) => (k === 'then' ? res => res(list) : () => chain()) })
    mockClient = { from: () => chain(), rpc: async name => { calls.push(name); return { data: /queue|hidden_events/.test(name) ? [] : null, error: null } } }
    const { EventsTab } = require('../screens/AdminScreen')
    const Review = require('../components/admin/OrganiserReviewList').default
    let r
    await act(async () => { r = TestRenderer.create(React.createElement(EventsTab, props)) })
    await settle(act)
    return { r, act, review: () => r.root.findByType(Review), reads: () => calls.filter(c => c === 'admin_event_review_queue').length,
      update: async p => { await act(async () => { r.update(React.createElement(EventsTab, p)) }); await settle(act) } }
  }
  const alerts = root => root.findAll(n => n.type === 'Text' && n.props.accessibilityRole === 'alert')
  const lines = r => alerts(r.root).filter(n => !alerts(r.root.findByType(require('react-native').FlatList)).includes(n)).map(n => [].concat(n.props.children).join(''))

  test('a warning survives later lines until dismissed; a normal line replaces only a normal one', async () => {
    const { r, act, review } = await mount({})
    const say = async (message, sticky) => { await act(async () => { review().props.onNotice({ message, sticky }) }) }
    await say('warning one', true)
    await say('done one', false)
    expect(lines(r)).toEqual(['done one', 'warning one'])
    await say('done two', false)
    expect(lines(r)).toEqual(['done two', 'warning one'])
    await say('warning two', true)
    expect(lines(r)).toEqual(['warning two', 'warning one'])
    const count = () => r.root.findAll(n => n.type === 'Text' && n.props.children === '2 warnings').length
    expect(count()).toBe(1)
    const dismiss = r.root.findAll(n => n.props.accessibilityLabel === 'Dismiss: warning one' && n.props.onPress)
    await act(async () => { dismiss[0].props.onPress() })
    expect(count()).toBe(0)
    expect(lines(r)).toEqual(['warning two'])
    await act(async () => { r.unmount() })
  })
  test('the alert tapped with the tab already open reads the list again without remounting it', async () => {
    const { r, act, reads, update } = await mount({})
    expect(reads()).toBe(1)
    const tabs = () => r.root.findAll(n => n.props.accessibilityRole === 'tab' && n.props.onPress && /Hidden by reports/.test(n.props.accessibilityLabel))[0]
    await act(async () => { tabs().props.onPress() })
    await update({ openAt: 5 })
    expect(reads()).toBe(2)
    await update({ openAt: 5 })
    expect(reads()).toBe(2)
    expect(tabs().props.accessibilityState).toEqual({ selected: true })   // its own state is kept
    await act(async () => { r.unmount() })
  })
  test('the alert that opens the tab reads the list once', async () => {
    const { r, act, reads } = await mount({ openAt: 5 })
    expect(reads()).toBe(1)
    await act(async () => { r.unmount() })
  })
  test('AdminScreen hands the alert time to the Events tab', () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'screens', 'AdminScreen.js'), 'utf8')
    expect(src).toContain("if (openRequest.tab === 'Events') setEventsOpenAt(openRequest.at)")
    expect(src).toContain('<EventsTab openAt={eventsOpenAt} />')
  })
})

describe('Review list: overlapping reads, a stuck restore, the tab busy', () => {
  const item1 = { ...item, title: 'Old list' }, item2 = { ...item, id: '22222222-2222-4222-8222-222222222222', title: 'New list' }
  const mountList = async (rpc, props = {}) => {
    const React = require('react')
    const TestRenderer = require('react-test-renderer')
    const { act } = TestRenderer
    mockClient = makeFake({ rpc })
    const Review = require('../components/admin/OrganiserReviewList').default
    let r
    await act(async () => { r = TestRenderer.create(React.createElement(Review, props)) })
    const update = async p => { await act(async () => { r.update(React.createElement(Review, p)) }); await settle(act) }
    const has = s => r.root.findAll(n => n.type === 'Text' && [].concat(n.props.children).join('').includes(s)).length > 0
    return { r, act, update, has }
  }
  test('an older, slower read never puts the old list back', async () => {
    const waits = []
    const x = await mountList({ admin_event_review_queue: () => new Promise(res => waits.push(res)), admin_hidden_events: async () => ({ data: [], error: null }) })
    await x.update({ reloadKey: 1 })
    expect(waits.length).toBe(2)
    await x.act(async () => { waits[1]({ data: [item2], error: null }) }); await settle(x.act)
    await x.act(async () => { waits[0]({ data: [item1], error: null }) }); await settle(x.act)
    expect([x.has('New list'), x.has('Old list')]).toEqual([true, false])
    await x.act(async () => { x.r.unmount() })
  })
  test('the background clean-up does not start while the Events tab has its own sheet open', async () => {
    const photos = require('../utils/organiserReviewPhotos')
    const sweep = jest.spyOn(photos, 'sweepLeftovers').mockResolvedValue({ status: 'done' })
    jest.spyOn(photos, 'findHiddenLive').mockResolvedValue([])
    const rpc = { admin_event_review_queue: async () => ({ data: [], error: null }), admin_hidden_events: async () => ({ data: [], error: null }) }
    const busy = await mountList(rpc, { parentBusy: true }); await settle(busy.act)
    expect(sweep).toHaveBeenCalledTimes(0)
    await busy.act(async () => { busy.r.unmount() })
    const free = await mountList(rpc, {}); await settle(free.act)
    expect(sweep).toHaveBeenCalledTimes(1)
    await free.act(async () => { free.r.unmount() })
    jest.restoreAllMocks()
  })
  test('a stuck restore keeps its "Try again" when the next read fails', async () => {
    const actions = require('../utils/organiserReviewActions')
    jest.spyOn(actions, 'restoreEvent').mockResolvedValue({ status: 'stuck', message: 'Still stuck.', resume: async () => ({ status: 'stuck', message: 'Still stuck.' }) })
    let fail = false
    const row = { event_id: '33333333-3333-4333-8333-333333333333', title: 'Hidden one', start_date: item.start_date, hidden_at: item.submitted_at, report_count: 1, reasons: {} }
    const x = await mountList({ admin_event_review_queue: async () => ({ data: [], error: null }), admin_hidden_events: async () => (fail ? { data: null, error: { message: 'x' } } : { data: [row], error: null }) })
    await settle(x.act)
    await x.act(async () => { x.r.root.findAll(n => n.props.accessibilityRole === 'tab' && n.props.onPress && /Hidden/.test(n.props.accessibilityLabel))[0].props.onPress() })
    await x.act(async () => { x.r.root.findAll(n => n.props.title === 'Restore' && n.props.onPress)[0].props.onPress() }); await settle(x.act)
    expect(x.has('Still stuck.')).toBe(true)
    fail = true
    await x.update({ reloadKey: 1 })
    expect([x.has('Couldn’t load the list'), x.has('Still stuck.')]).toEqual([true, true])
    await x.act(async () => { x.r.unmount() })
    jest.restoreAllMocks()
  })
})

describe('Review screen: status bar icons', () => {
  const open = async os => {
    jest.resetModules()
    const RN = require('react-native')
    RN.Platform.OS = os
    const React = require('react')
    const TestRenderer = require('react-test-renderer')
    const { act } = TestRenderer
    mockClient = makeFake({ rpc: { admin_event_review_queue: async () => ({ data: [item], error: null }), admin_hidden_events: async () => ({ data: [], error: null }) } })
    const Review = require('../components/admin/OrganiserReviewList').default
    const Detail = require('../components/admin/OrganiserReviewDetail').default
    let r
    await act(async () => { r = TestRenderer.create(React.createElement(Review)) })
    await settle(act)
    const bars = () => r.root.findAll(n => n.type === 'Bar').map(n => n.props.barStyle)
    const shown = () => r.root.findByType(Detail).props.visible
    expect([bars(), shown()]).toEqual([[], false])
    const card = r.root.findAll(n => String(n.props.accessibilityLabel).includes('Jazz Night') && n.props.onPress)[0]
    await act(async () => { card.props.onPress() })
    return { r, act, bars, shown, Detail }
  }
  afterEach(() => { require('react-native').Platform.OS = 'ios'; jest.useRealTimers() })

  test('Android: dark icons first, the screen just after; closing gives the light icons back', async () => {
    const x = await open('android')
    expect([x.bars(), x.shown()]).toEqual([['dark'], false])
    await x.act(async () => { await new Promise(res => setTimeout(res, 120)) })
    expect([x.bars(), x.shown()]).toEqual([['dark'], true])
    await x.act(async () => { x.r.root.findByType(x.Detail).props.onClose() })
    expect([x.bars(), x.shown()]).toEqual([[], false])
    await x.act(async () => { x.r.unmount() })
  })
  test('iOS: opens at once, the bar is left alone', async () => {
    const x = await open('ios')
    expect([x.bars(), x.shown()]).toEqual([[], true])
    await x.act(async () => { x.r.unmount() })
  })
})

test('Arabic and Persian: the "Fix" arrow points left, the reading direction; Turkish and English keep the right arrow', () => {
  for (const lang of ['Arabic', 'Persian']) { expect(t('evOrgFixCta', lang)).toMatch(/ ←$/); expect(t('evOrgFixCta', lang)).not.toContain('→') }
  for (const lang of ['English', 'Turkish']) expect(t('evOrgFixCta', lang)).toMatch(/ →$/)
})
test('no organiser text (evOrg*) uses the right arrow in Arabic or Persian', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'constants', 'i18n.js'), 'utf8')
  const keys = [...new Set([...src.matchAll(/^\s+(evOrg\w+):/gm)].map(m => m[1]))]
  expect(keys.length).toBeGreaterThan(100)
  expect(keys.filter(k => ['Arabic', 'Persian'].some(l => String(t(k, l)).includes('→')))).toEqual([])
})
