// Runs the screen's own sendOrder (cut out of EateryPartnerScreen.js) against a stubbed server, with the real helpers and store.
const fs = require('fs')
const path = require('path')
const E = require('../constants/eatery')
const store = require('../utils/eateryAutoOrders')
jest.mock('@react-native-async-storage/async-storage', () => ({ getItem: async () => null, setItem: async () => {}, removeItem: async () => {} }))
const mockAuth = { getSession: null }
jest.mock('../lib/supabase', () => ({ supabase: { auth: { getSession: () => mockAuth.getSession() } } }))
const { watchSender, setPickupPhoneUser } = require('../utils/eateryAddress')
const { sendAs } = require('../utils/sendAs')

const screen = fs.readFileSync(path.join(__dirname, '..', 'screens/EateryPartnerScreen.js'), 'utf8')
const from = screen.indexOf('  const sendOrder = async () => {')
const to = screen.indexOf('  const openBasket', from)
const body = screen.slice(from, to)

const lines = [{ key: 'a', id: 'item-1', name: 'Dish', qty: 1, price: 100 }]
const plain = { code: 'AB23CD45', lines: [{ item_id: 'item-1', name: 'Dish', qty: 1, unit_price: 100 }], total: 100 }
const older = { ...plain, auto: false, reason: 'unconfirmed_open', replay: false }
const newer = { code: null, lines: null, total: null, currency: null, expires_at: null, auto: false, reason: 'unconfirmed_open', send_state: null, replay: false }
const refusal = message => ({ data: null, error: { code: 'P0001', message } })
const noAnswer = { data: null, error: { code: '', message: 'TypeError: Network request failed' } }
const ok = data => ({ data, error: null })

const DELIVERY = { mode: 'delivery', addressId: 'ad1', kind: 'home', street: 'Test Street', building: '1', district: 'Test' }

let n = 0
// replies: what the server answers, in call order; an Error instance is thrown.
async function send(replies, { user = 'u1', phone = '0533 123 45 67', auto = true, mode = 'pickup', keeps = true, known = user, switchAt = 0, to: next = 'u2', logins = [] } = {}) {
  setPickupPhoneUser(known)
  // logins: whose login the phone holds at each request, in order (the sender's when left out); an Error is thrown.
  let asked = 0
  mockAuth.getSession = async () => {
    const who = asked < logins.length ? logins[asked] : user
    asked++
    if (who instanceof Error) throw who
    if (who !== user) setPickupPhoneUser(who)
    return { data: { session: who ? { access_token: `token-${who}`, user: { id: who } } : null } }
  }
  const calls = [], seen = { error: [], whatsapp: [], tick: 0, hidden: [], cleared: 0, remembered: 0, lastUsed: 0, saved: [], shownPhone: [] }
  const env = {
    ...E, ...store, watchSender, sendAs,
    whatsappOrdering: true, lines, sendingRef: { current: false }, ageGate: null, delivery: mode === 'pickup' ? { mode } : DELIVERY, autoOrder: auto,
    phoneText: phone, note: '', partner: { id: 'p1', name: 'P' }, session: { user: { id: user } }, orderDigits: '900000000000',
    armedRef: { current: null }, newId: () => `rid${++n}`, eateryOrderClosed: () => false, isGuest: () => false,
    // like the library: nothing leaves before the request is awaited
    supabase: { rpc: (name, args) => {
      const headers = {}
      const go = async () => {
        calls.push({ name, args, login: headers.Authorization })
        const r = replies[calls.length - 1]
        if (calls.length === switchAt) setPickupPhoneUser(next)
        if (r instanceof Error) throw r
        return r
      }
      const request = { setHeader: (k, v) => { headers[k] = v; return request }, then: (a, b) => go().then(a, b) }
      return request
    } },
    hideAutoOrder: code => seen.hidden.push(code), rememberAutoOrder: () => { seen.remembered++ },
    setNow: () => {}, setSending: () => {}, setOrderError: e => seen.error.push(e), setStatusTick: () => { seen.tick++ },
    onRefresh: () => {}, clearBasket: () => { seen.cleared++ }, setBasketOpen: () => {}, setLastUsed: () => { seen.lastUsed++ }, setDelivery: () => {},
    savePickupPhone: async (v, uid) => { seen.saved.push([v, uid]); return keeps }, setSavedPhone: v => { seen.shownPhone.push(v) },
    go: (_action, url) => seen.whatsapp.push(url),
  }
  await new Function(...Object.keys(env), `${body}\nreturn sendOrder`)(...Object.values(env))()
  return { calls: calls.map(c => c.name), args: calls.map(c => c.args), logins: calls.map(c => c.login), shown: seen.error[seen.error.length - 1], lost: store.autoAnswerWasLost(user, 'p1'), ...seen }
}
const PLACE = 'place_eatery_order', CREATE = 'create_eatery_order'

beforeEach(() => store.clearAutoOrders())

test('the slice is the whole send function', () => {
  expect(from).toBeGreaterThan(-1)
  expect(to).toBeGreaterThan(from)
  for (const part of [PLACE, CREATE, 'settleAutoAttempt', "go('order_whatsapp'"]) expect(body).toContain(part)
})

test.each([
  ['partner_unavailable', 'generic'], ['order_not_supported', 'generic'], ['code_generation_failed', 'generic'],
  ['eatery_closed', 'closed'], ['rate_limited', 'rate'], ['prices_changed', 'prices'], ['item_unavailable', 'items'],
  ['order_requires_account', 'account'], ['adult_only', 'adult'],
])('refusal %s shows %s, sends nothing and marks nothing lost', async (message, kind) => {
  const r = await send([refusal(message)])
  expect([r.shown, r.lost, r.calls, r.whatsapp]).toEqual([kind, false, [PLACE], []])
})

test.each([
  ['a network error', noAnswer], ['an empty reply', { data: null, error: null }], ['a thrown request', new Error('offline')],
  ['a statement timeout', { data: null, error: { code: '57014', message: 'canceling statement' } }],
])('%s is lost: no WhatsApp, and the same tap reuses the request id', async (_label, reply) => {
  const first = await send([reply])
  expect([first.shown, first.lost, first.calls, first.whatsapp, first.tick]).toEqual(['lost', true, [PLACE], [], 1])
  const again = await send([refusal('partner_unavailable')])
  expect(again.args[0].p_request_id).toBe(first.args[0].p_request_id)
  expect([again.shown, again.lost]).toEqual(['generic', true])
})

test.each([['older', older], ['newer', newer]])('%s server: after a lost answer it waits, with no second call', async (label, data) => {
  await send([noAnswer])
  for (let tap = 0; tap < 2; tap++) {
    const r = await send([ok(data)])
    expect([r.shown, r.lost, r.calls, r.whatsapp, r.tick]).toEqual(['waiting', true, [PLACE], [], 1])
    expect(r.hidden).toEqual(label === 'older' ? ['AB23CD45'] : [])
  }
})

test('older server, nothing lost: its own order goes to WhatsApp, one call', async () => {
  const r = await send([ok(older)])
  expect([r.calls, r.whatsapp.length, r.lost]).toEqual([[PLACE], 1, false])
})

test('newer server, nothing lost: the plain order, without contact details, then WhatsApp', async () => {
  const r = await send([ok(newer), ok(plain)])
  expect([r.calls, r.whatsapp.length, r.lost, r.remembered]).toEqual([[PLACE, CREATE], 1, false, 0])
  expect(Object.keys(r.args[1]).sort()).toEqual(Object.keys(E.orderRpcArgs('p1', lines, 'pickup')).sort())
  expect(JSON.stringify(r.args[1])).not.toContain('5331234567')
  expect(decodeURIComponent(r.whatsapp[0])).toContain('AB23-CD45')
})

test.each([
  ['a network error', noAnswer, 'generic'], ['a throw', new Error('offline'), 'generic'], ['an empty reply', { data: null, error: null }, 'generic'],
  ['a rate refusal', refusal('rate_limited'), 'rate'], ['a closed refusal', refusal('eatery_closed'), 'closed'],
  ['changed prices', ok({ ...plain, total: 120, lines: [{ ...plain.lines[0], unit_price: 120 }] }), 'prices'],
])('newer server, the plain order ends in %s: shown, never lost, no WhatsApp', async (_label, reply, kind) => {
  const r = await send([ok(newer), reply])
  expect([r.shown, r.lost, r.calls, r.whatsapp]).toEqual([kind, false, [PLACE, CREATE], []])
})

test('an automatic reply is done in one call and clears the basket', async () => {
  const r = await send([ok({ ...plain, auto: true, reason: null })])
  expect([r.calls, r.whatsapp, r.cleared, r.remembered]).toEqual([[PLACE], [], 1, 1])
  expect(r.saved).toEqual([['+905331234567', 'u1']])
  await new Promise(done => setImmediate(done))
  expect(r.shownPhone).toEqual(['+905331234567'])
})

test('a number that was not kept (the sender signed out meanwhile) is not shown either', async () => {
  const r = await send([ok({ ...plain, auto: true, reason: null })], { keeps: false })
  await new Promise(done => setImmediate(done))
  expect(r.shownPhone).toEqual([])
})

test('the WhatsApp path (no automatic order) never touches the lost flag', async () => {
  const r = await send([noAnswer], { auto: false })
  expect([r.shown, r.lost, r.calls]).toEqual(['generic', false, [CREATE]])
})

const sent = ok({ ...plain, auto: true, reason: null })
test('a sent pick-up order remembers its phone number once, in the stored form', async () => {
  const r = await send([sent])
  expect([r.saved, r.shownPhone]).toEqual([[['+905331234567', 'u1']], ['+905331234567']])
})

test('a sent delivery order does not touch the remembered pick-up number', async () => {
  const r = await send([sent], { mode: 'delivery' })
  expect([r.calls, r.cleared, r.saved, r.shownPhone]).toEqual([[PLACE], 1, [], []])
})

test.each([
  ['a refusal', [refusal('eatery_closed')], {}], ['a lost answer', [noAnswer], {}], ['the older server on WhatsApp', [ok(older)], {}],
  ['the newer server on WhatsApp', [ok(newer), ok(plain)], {}], ['the WhatsApp path', [ok(plain)], { auto: false }],
])('%s does not remember the number', async (_label, replies, opts) => {
  const r = await send(replies, opts)
  expect([r.saved, r.shownPhone]).toEqual([[], []])
})

describe('the account changes while the order is being sent', () => {
  const quiet = r => [r.whatsapp, r.lastUsed, r.shown, r.cleared]
  const nothing = [[], 0, null, 0]   // null: only the reset at the tap

  test.each([['another account', 'u2'], ['nobody (signed out)', null]])('to %s: no WhatsApp on any path', async (_label, to) => {
    const o = { mode: 'delivery', switchAt: 1, to }
    expect(quiet(await send([ok(plain)], { ...o, auto: false }))).toEqual(nothing)
    store.clearAutoOrders()
    const old = await send([ok(older)], o)
    expect([quiet(old), old.hidden]).toEqual([nothing, ['AB23CD45']])
    store.clearAutoOrders()
    const r = await send([ok(newer), ok(plain)], o)
    expect([quiet(r), r.calls]).toEqual([nothing, [PLACE]])   // no second order in the new account's name
  })

  test('during the second call: no WhatsApp either', async () => {
    const r = await send([ok(newer), ok(plain)], { mode: 'delivery', switchAt: 2 })
    expect([quiet(r), r.calls]).toEqual([nothing, [PLACE, CREATE]])
  })

  test.each([['a refusal', refusal('eatery_closed')], ['no answer', noAnswer]])('%s is not shown to the next person', async (_label, reply) => {
    expect(quiet(await send([reply], { switchAt: 1 }))).toEqual(nothing)
  })

  test('an order ADA already sent still empties the basket', async () => {
    const r = await send([sent], { switchAt: 1 })
    expect([r.whatsapp, r.cleared, r.remembered]).toEqual([[], 1, 1])
  })

  test('the same person throughout, a token refresh included: WhatsApp opens', async () => {
    const r = await send([ok(plain)], { auto: false, mode: 'delivery', switchAt: 1, to: 'u1' })
    expect([r.whatsapp.length, r.lastUsed]).toEqual([1, 1])
  })

  test('nobody was reported (a start offline), before or after: WhatsApp opens; someone else since: it does not', async () => {
    expect((await send([ok(plain)], { auto: false, known: null })).whatsapp).toHaveLength(1)
    expect((await send([ok(plain)], { auto: false, known: null, switchAt: 1, to: 'u1' })).whatsapp).toHaveLength(1)
    expect((await send([ok(plain)], { auto: false, known: null, switchAt: 1 })).whatsapp).toHaveLength(0)
  })
})

describe('the account changes between the tap and the order leaving the phone', () => {
  const quiet = r => [r.whatsapp, r.lastUsed, r.cleared, r.remembered, r.saved, r.lost]
  const nothing = [[], 0, 0, 0, [], false]

  test.each([['another account', 'u2'], ['nobody (signed out)', null]])('%s now: neither order is sent, nothing is shown or marked lost', async (_label, who) => {
    for (const auto of [true, false]) {
      const r = await send([sent], { auto, mode: 'delivery', logins: [who] })
      expect([r.calls, quiet(r), r.shown]).toEqual([[], nothing, null])
    }
  })

  test('before the second, plain order: only the first one left', async () => {
    const r = await send([ok(newer), ok(plain)], { mode: 'delivery', logins: ['u1', 'u2'] })
    expect([r.calls, quiet(r), r.shown]).toEqual([[PLACE], nothing, null])
  })

  test("every order carries its sender's own login", async () => {
    expect((await send([ok(newer), ok(plain)])).logins).toEqual(['Bearer token-u1', 'Bearer token-u1'])
    expect((await send([ok(plain)], { auto: false })).logins).toEqual(['Bearer token-u1'])
  })

  test('the login cannot be read: an error, not a lost order, and the next tap goes through', async () => {
    const r = await send([sent], { logins: [new Error('storage')] })
    expect([r.calls, quiet(r), r.shown]).toEqual([[], nothing, 'generic'])
    expect((await send([sent])).cleared).toBe(1)
  })
})

// The order card's own WhatsApp button, cut out of EateryOrderStatus.js the same way.
describe('the order card, when the account changes while the server is asked', () => {
  const card = fs.readFileSync(path.join(__dirname, '..', 'components/EateryOrderStatus.js'), 'utf8')
  const parts = card.split('\n  const sendByWhatsApp = async () => {\n')
  const handler = `const sendByWhatsApp = async () => {\n${parts[1]?.slice(0, parts[1].indexOf('\n  }\n'))}\n}`
  const tap = async (reply, { known = 'u1', to: next } = {}) => {
    setPickupPhoneUser(known)
    const seen = { asked: 0, whatsapp: [], problem: [], busy: [], reads: 0 }
    const env = {
      ...E, watchSender, userId: 'u1', busy: false, mounted: { current: true }, order: { code: 'AB23CD45' },
      copy: { ...plain, note: 'third floor', delivery: DELIVERY }, markWhatsAppOpened: () => {}, redraw: () => {},
      setBusy: b => seen.busy.push(b), setProblem: p => { if (p) seen.problem.push(p) }, onChanged: () => { seen.reads++ },
      actions: { orderDigits: '900000000000', onWhatsApp: async url => { seen.whatsapp.push(decodeURIComponent(url)); return true } },
      supabase: { rpc: async () => { seen.asked++; if (next !== undefined) setPickupPhoneUser(next); return reply } },
    }
    await new Function(...Object.keys(env), `${handler}\nreturn sendByWhatsApp`)(...Object.values(env))()
    return seen
  }
  const fallback = ok({ status: 'fallback' })

  test('the same person: WhatsApp opens with the order', async () => {
    expect(parts).toHaveLength(2)
    const r = await tap(fallback)
    expect([r.whatsapp.length, r.problem, r.reads]).toEqual([1, [], 1])
    expect(r.whatsapp[0]).toContain('Test Street')
  })
  test.each([['another account', 'u2'], ['nobody', null]])('%s now: no WhatsApp, no message, the card is read again', async (_label, next) => {
    for (const reply of [fallback, ok({ status: 'too_late' }), noAnswer]) {
      const r = await tap(reply, { to: next })
      expect([r.whatsapp, r.problem, r.busy, r.reads]).toEqual([[], [], [true, false], 1])
    }
  })
  test('the card still on screen after its sender left: the tap asks nothing', async () => {
    const r = await tap(fallback, { known: 'u2' })
    expect([r.asked, r.whatsapp, r.problem, r.reads]).toEqual([0, [], [], 1])
  })
  test('the same person still sees why it failed', async () => {
    expect((await tap(ok({ status: 'too_late' }))).problem).toEqual(['eateryAutoTooLate'])
  })
})
