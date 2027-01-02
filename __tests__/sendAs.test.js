// The real supabase-js client with a stubbed network: whose login does an order leave the phone with?
const { createClient } = jest.requireActual('@supabase/supabase-js')
jest.mock('../lib/supabase', () => ({ supabase: {} }))
const lib = require('../lib/supabase')
const { sendAs } = require('../utils/sendAs')
const { NOT_SENT, autoErrorKind, orderErrorKind } = require('../constants/eatery')

const session = id => ({ access_token: `token-${id}`, user: { id } })
let requests, holder, reads
beforeEach(() => {
  requests = []
  reads = 0
  holder = () => session('u1')
  const client = createClient('https://example.supabase.co', 'anon', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { 'x-ada-preview-key': 'k' }, fetch: async (url, init) => {
      requests.push({ url: String(url), login: new Headers(init.headers).get('Authorization'), preview: new Headers(init.headers).get('x-ada-preview-key'), body: init.body })
      return new Response('{"code":"AB"}', { status: 200, headers: { 'content-type': 'application/json' } })
    } },
  })
  client.auth.getSession = async () => { reads++; return { data: { session: holder() }, error: null } }
  lib.supabase = client
})
const order = () => lib.supabase.rpc('place_eatery_order', { p_partner: 'p1' })

test('the gap itself: without sendAs an order takes whatever login the phone holds when it leaves', async () => {
  const request = order()
  holder = () => session('u2')
  await request
  expect(requests.map(r => r.login)).toEqual(['Bearer token-u2'])
})

test("the sender's own login, with the order and the other headers untouched", async () => {
  const { data, error } = await sendAs('u1', order())
  expect([data, error]).toEqual([{ code: 'AB' }, null])
  expect(requests).toEqual([expect.objectContaining({ login: 'Bearer token-u1', preview: 'k', body: '{"p_partner":"p1"}' })])
})

test('the account changes after the check, while the library waits: still the login of the sender', async () => {
  holder = () => session(reads === 1 ? 'u1' : 'u2')
  await sendAs('u1', order())
  expect(reads).toBe(2)   // the library did read the new login, and did not use it
  expect(requests.map(r => r.login)).toEqual(['Bearer token-u1'])
})

test.each([
  ['another account', 'u1', () => session('u2')], ['nobody signed in', 'u1', () => null], ['nobody at the tap', undefined, () => session('u2')],
  ['nobody at all', undefined, () => null], ['a login that cannot be read', 'u1', () => { throw new Error('storage') }],
])('%s: nothing leaves the phone', async (_label, userId, now) => {
  holder = now
  const { data, error } = await sendAs(userId, order())
  expect([data, error.code, requests]).toEqual([null, NOT_SENT, []])
  expect([autoErrorKind(error), orderErrorKind(error)]).toEqual(['generic', 'generic'])
})
