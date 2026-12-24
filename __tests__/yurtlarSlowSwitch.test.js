// Emlak & Konaklama on a slow connection: an Emlak answer that lands after the user is back on Yurtlar must not
// touch the Yurtlar list. Every properties read here answers after its own delay, so the order of taps is real.
let mockAnswers = []   // one per properties read, in order: { after: ms, res }
let mockReads = 0
jest.mock('../lib/supabase', () => {
  const make = table => {
    const q = {}
    for (const m of ['select', 'eq', 'neq', 'in', 'is', 'lte', 'gte', 'gt', 'lt', 'or', 'order', 'limit', 'range', 'not', 'ilike', 'contains']) q[m] = () => q
    q.maybeSingle = () => Promise.resolve({ data: null, error: null })
    q.single = q.maybeSingle
    q.then = (ok, bad) => {
      if (table !== 'properties') return Promise.resolve({ data: [], error: null, count: 0 }).then(ok, bad)
      const a = mockAnswers[mockReads++]
      if (!a) throw new Error(`unexpected properties read #${mockReads}`)
      return new Promise(r => { setTimeout(() => r(a.res), a.after) }).then(ok, bad)
    }
    return q
  }
  return { supabase: { from: make, rpc: () => Promise.resolve({ data: [], error: null }), auth: { getSession: () => Promise.resolve({ data: {} }) },
    channel: () => ({ on() { return this }, subscribe() { return this } }), removeChannel: () => {} } }
})
jest.mock('../utils/partnerSwitches', () => ({ usePartnerSwitches: () => ({ north_houses: true, alasia_dorm: true, velesbit: true }) }))
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default)
jest.mock('@expo/vector-icons', () => new Proxy({}, { get: () => () => null }))
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'))
jest.mock('expo-status-bar', () => ({ StatusBar: () => null }))
jest.mock('expo-blur', () => ({ BlurView: ({ children }) => children ?? null }))
jest.mock('../components/ads/AccommodationListTopSlot', () => () => null)
jest.mock('../components/ads/AccommodationListInlineSlot', () => () => null)
jest.mock('../components/ads/AccommodationListBottomSlot', () => () => null)
jest.mock('../components/dovec/DovecEntryCard', () => () => null)
jest.mock('../utils/loadDovec', () => ({ loadDovec: () => Promise.resolve({ settings: { published: false }, projects: [] }) }))
jest.mock('../screens/NorthHousesTab', () => () => require('react').createElement(require('react-native').Text, null, 'NH_TAB_BODY'))

import { render, screen, act, fireEvent } from '@testing-library/react-native'
import { t } from '../constants/i18n'
import { DORM_PARTNERS } from '../constants/dorms'

const AccommodationScreen = require('../screens/AccommodationScreen').default
const L = 'Turkish'
const noop = () => {}
const props = { lang: L, onClose: noop, onAdNavigate: noop, onOpenProperty: noop, onOpenDorm: noop, onOpenRental: noop,
  onCloseProperty: noop, onCloseDorm: noop, onCloseRental: noop, onOpenDovec: noop, onCloseDovec: noop }
const TAB = { yurtlar: 'accomDorms', emlak: 'accomTabProperty', gunluk: 'nhTab' }
const SLOW = 8000

const wait = async ms => { await act(async () => { await jest.advanceTimersByTimeAsync(ms) }) }
const tap = async id => { await act(async () => { fireEvent.press(screen.getAllByText(t(TAB[id], L))[0]) }); await wait(100) }
const has = txt => screen.queryAllByText(txt).length > 0
// The list as rendered: the host scroll view carries FlatList's own props. null while a placeholder or an error is up.
const list = () => {
  let found = null
  const walk = x => {
    if (!x || typeof x !== 'object') return
    if (Array.isArray(x)) { x.forEach(walk); return }
    if (Array.isArray(x.props?.data) && x.props.onEndReached) found = x.props
    walk(x.children)
  }
  walk(screen.toJSON())
  return found
}
const listIds = () => list()?.data.map(i => i.id) ?? null
const rows = (n, from = 0) => Array.from({ length: n }, (_, i) => ({ id: `p${from + i}`, title: `EV ${from + i}`, price: 1, currency: 'GBP', intent: 'sale', property_images: [] }))
const ok = (data, count = data.length) => ({ data, error: null, count })
const failed = { data: null, error: { message: 'Network request failed' }, count: null }

function expectOnlyDorms() {
  for (const d of DORM_PARTNERS) expect(has(d.name)).toBe(true)
  expect(has(t('uiRetry', L))).toBe(false)
  expect(listIds()).toEqual(DORM_PARTNERS.map(d => d.id))
}

beforeEach(() => { mockAnswers = []; mockReads = 0; jest.useFakeTimers() })
afterEach(() => { jest.useRealTimers() })

describe('Yurtlar keeps its partner card on a slow connection', () => {
  test('there is a partner card to lose (positive control)', () => { expect(DORM_PARTNERS.length).toBeGreaterThan(0) })

  test.each([['listings', ok(rows(3))], ['an empty list', ok([])], ['an error', failed]])(
    'Yurtlar -> Emlak -> Yurtlar, then Emlak answers with %s', async (_, res) => {
      mockAnswers = [{ after: SLOW, res }]
      await render(<AccommodationScreen {...props} />); await wait(100)
      expectOnlyDorms()
      await tap('emlak'); expect(mockReads).toBe(1)
      await tap('yurtlar'); expectOnlyDorms()
      await wait(SLOW + 1000)
      expectOnlyDorms()
    })

  test.each([
    [['emlak', 'gunluk', 'yurtlar']],
    [['gunluk', 'emlak', 'yurtlar']],
    [['emlak', 'yurtlar', 'emlak', 'yurtlar']],
    [['emlak', 'yurtlar', 'gunluk', 'yurtlar', 'emlak', 'gunluk', 'yurtlar']],
  ])('tap order %j', async order => {
    mockAnswers = [{ after: SLOW, res: ok(rows(3)) }, { after: SLOW / 2, res: failed }]
    await render(<AccommodationScreen {...props} />); await wait(100)
    for (const id of order) await tap(id)
    expect(mockReads).toBe(order.filter(x => x === 'emlak').length)
    expectOnlyDorms()
    await wait(SLOW + 1000)
    expectOnlyDorms()
  })

  test('a late SECOND page does not add rows to Yurtlar', async () => {
    const page = rows(20)
    mockAnswers = [{ after: 10, res: ok(page, 40) }, { after: SLOW, res: ok(rows(20, 20), 40) }]
    await render(<AccommodationScreen {...props} />); await wait(100)
    await tap('emlak'); await wait(100)
    expect(listIds().length).toBe(20)
    await act(async () => { list().onEndReached() }); await wait(10)
    expect(mockReads).toBe(2)
    await tap('yurtlar')
    await wait(SLOW + 1000)
    expectOnlyDorms()
  })

  test('back on Emlak, the abandoned read neither shows its rows nor ends the new loading; the new one lands', async () => {
    mockAnswers = [{ after: 3000, res: ok(rows(1)) }, { after: SLOW, res: ok(rows(1, 50)) }]
    await render(<AccommodationScreen {...props} />); await wait(100)
    await tap('emlak'); await tap('yurtlar'); await tap('emlak')
    await wait(3500)
    expect(has('EV 0')).toBe(false)
    expect(list()).toBe(null)
    await wait(SLOW)
    expect(listIds()).toEqual(['p50'])
  })
})
