// QA #848: read orders the author's tests skip, and the sweep after a sheet closes.
let mockClient
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null, Feather: () => null }))
jest.mock('../lib/supabase', () => ({ supabase: new Proxy({}, { get: (_, k) => mockClient?.[k] }) }))
jest.mock('../utils/adminNotify', () => ({ notifyUser: jest.fn(async () => true) }))
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default)
jest.mock('../components/SplashStatusBar', () => ({ __esModule: true, default: () => null }))
const { makeFake } = require('./helpers/organiserFake')
const item = { id: '11111111-1111-4111-8111-111111111111', kind: 'new', version: 2, title: 'Jazz Night', start_date: '2099-12-26T19:00:00Z', venue_name: 'Sahne Bar',
  organizer_name: 'Sahne Bar', submitted_at: '2026-12-20T10:00:00Z', starts_within_24h: false, resent: false, prev_fix_items: [], photos: [], private_object_etags: [] }
const settle = async act => { for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve() }) }
const mountList = async (rpc, props = {}) => {
  const React = require('react'); const TR = require('react-test-renderer'); const { act } = TR
  mockClient = makeFake({ rpc })
  const Review = require('../components/admin/OrganiserReviewList').default
  let r
  await act(async () => { r = TR.create(React.createElement(Review, props)) })
  const update = async p => { await act(async () => { r.update(React.createElement(Review, p)) }); await settle(act) }
  const has = s => r.root.findAll(n => n.type === 'Text' && [].concat(n.props.children).join('').includes(s)).length > 0
  return { r, act, update, has }
}
const hidden = { admin_hidden_events: async () => ({ data: [], error: null }) }
test('old read fails late, newest succeeded: list shows, no error, not loading', async () => {
  const w = []
  const x = await mountList({ admin_event_review_queue: () => new Promise(res => w.push(res)), ...hidden })
  await x.update({ reloadKey: 1 })
  await x.act(async () => { w[1]({ data: [item], error: null }) }); await settle(x.act)
  await x.act(async () => { w[0]({ data: null, error: { message: 'x' } }) }); await settle(x.act)
  expect([x.has('Jazz Night'), x.has('Couldn’t load')]).toEqual([true, false])
  await x.act(async () => { x.r.unmount() })
})
test('old read drops out late (network), newest succeeded: list shows, no error', async () => {
  const w = []
  const x = await mountList({ admin_event_review_queue: () => new Promise(res => w.push(res)), ...hidden })
  await x.update({ reloadKey: 1 })
  await x.act(async () => { w[1]({ data: [item], error: null }) }); await settle(x.act)
  await x.act(async () => { w[0](Promise.reject(new Error('network'))) }); await settle(x.act)
  expect([x.has('Jazz Night'), x.has('Couldn’t load')]).toEqual([true, false])
  await x.act(async () => { x.r.unmount() })
})
test('newest fails, old succeeds late: error stays, old list never shown', async () => {
  const w = []
  const x = await mountList({ admin_event_review_queue: () => new Promise(res => w.push(res)), ...hidden })
  await x.update({ reloadKey: 1 })
  await x.act(async () => { w[1]({ data: null, error: { message: 'x' } }) }); await settle(x.act)
  await x.act(async () => { w[0]({ data: [item], error: null }) }); await settle(x.act)
  expect([x.has('Jazz Night'), x.has('Couldn’t load')]).toEqual([false, true])
  await x.act(async () => { x.r.unmount() })
})
test('old succeeds first, newest fails later: error shows', async () => {
  const w = []
  const x = await mountList({ admin_event_review_queue: () => new Promise(res => w.push(res)), ...hidden })
  await x.update({ reloadKey: 1 })
  await x.act(async () => { w[0]({ data: [item], error: null }) }); await settle(x.act)
  await x.act(async () => { w[1]({ data: null, error: { message: 'x' } }) }); await settle(x.act)
  expect(x.has('Couldn’t load')).toBe(true)
  await x.act(async () => { x.r.unmount() })
})
test('sweep after the sheet closes: with a reload, and with NO reload (plain cancel)', async () => {
  const photos = require('../utils/organiserReviewPhotos')
  const sweep = jest.spyOn(photos, 'sweepLeftovers').mockResolvedValue({ status: 'done' })
  jest.spyOn(photos, 'findHiddenLive').mockResolvedValue([])
  const rpc = { admin_event_review_queue: async () => ({ data: [], error: null }), ...hidden }
  const x = await mountList(rpc, { parentBusy: true, reloadKey: 0 }); await settle(x.act)
  expect(sweep).toHaveBeenCalledTimes(0)
  await x.update({ parentBusy: false, reloadKey: 0 })
  expect(sweep).toHaveBeenCalledTimes(1)   // the skipped one runs as soon as the sheet is closed
  await x.update({ parentBusy: false, reloadKey: 1 })
  expect(sweep).toHaveBeenCalledTimes(2)
  await x.act(async () => { x.r.unmount() })
  jest.restoreAllMocks()
})
