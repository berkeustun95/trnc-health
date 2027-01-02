const fs = require('fs')
const path = require('path')
const E = require('../constants/eatery')

const src = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8')
const store = require('../utils/eateryAutoOrders')

describe('normalizeOrderPhone', () => {
  const ok = value => ({ ok: true, value })
  test.each([
    ['0533 123 45 67', '+905331234567'],
    ['5331234567', '+905331234567'],
    ['+90 533 123 45 67', '+905331234567'],
    ['0090 533 123 45 67', '+905331234567'],
    ['392 123 45 67', '+903921234567'],
    ['۰۵۳۳۱۲۳۴۵۶۷', '+905331234567'],
    ['+44 7911 123456', '+447911123456'],
    ['0044 7911 123456', '+447911123456'],
    ['+44 (0) 7911 123456', '+447911123456'],
    ['+90 212 123 45 67', '+902121234567'],
  ])('%s', (input, value) => expect(E.normalizeOrderPhone(input)).toEqual(ok(value)))

  test.each(['', '   ', null, undefined, 12, 'abc', '+44 79x1', '123', '+1234567', '+1234567890123456', '+0441234567', '447911123456',
    '+90 533 123 45', '+90 0533 123 45 67'])('refused: %p', input => expect(E.normalizeOrderPhone(input).ok).toBe(false))

  test('every accepted value passes the server check', () => {
    for (const s of ['05331234567', '+12345678', '+123456789012345']) expect(E.normalizeOrderPhone(s).value).toMatch(/^\+[1-9][0-9]{7,14}$/)
  })
})

describe('autoSendView', () => {
  const T0 = Date.parse('2026-12-27T10:00:00Z')
  const o = x => ({ code: 'AB23CD45', created_at: '2026-12-27T10:00:00Z', send_state: 'sending', delivered_at: null, confirmed_at: null, order_status: 'sent', status_open: true, ...x })
  const at = (x, s) => E.autoSendView(o(x), T0 + s * 1000)

  test('not an automatic order', () => {
    expect(at({ send_state: null }, 0)).toBeNull()
    expect(E.autoSendView({ code: 'X' }, T0)).toBeNull()
  })
  test('sending: the steps appear at 60 s, 2 min and stay', () => {
    expect(at({}, 0)).toEqual({ phase: 'sending', offerSend: false, call: null })
    expect(at({}, 59)).toEqual({ phase: 'sending', offerSend: false, call: null })
    expect(at({}, 61)).toEqual({ phase: 'sending', offerSend: true, call: null })
    expect(at({}, 120)).toEqual({ phase: 'sending', offerSend: true, call: 'not_delivered' })
    expect(at({}, 300)).toEqual({ phase: 'sending', offerSend: true, call: 'not_delivered' })
    expect(at({ send_state: 'unknown' }, 61).offerSend).toBe(true)
  })
  test('accepted / sent: WhatsApp is not offered, the call at 2 min is', () => {
    for (const send_state of ['accepted', 'sent']) {
      expect(at({ send_state }, 61)).toEqual({ phase: 'sending', offerSend: false, call: null })
      expect(at({ send_state }, 120)).toEqual({ phase: 'sending', offerSend: false, call: 'not_delivered' })
    }
  })
  test('reached: by delivered_at or state; call at 5 min without confirmation', () => {
    for (const x of [{ send_state: 'delivered' }, { send_state: 'read' }, { send_state: 'accepted', delivered_at: '2026-12-27T10:00:05Z' }]) {
      expect(at(x, 120)).toEqual({ phase: 'reached', offerSend: false, call: null })
      expect(at(x, 300)).toEqual({ phase: 'reached', offerSend: false, call: 'not_confirmed' })
    }
  })
  test('confirmed wins over everything; a status from the restaurant counts', () => {
    const done = { phase: 'confirmed', offerSend: false, call: null }
    expect(at({ confirmed_at: '2026-12-27T10:01:00Z', send_state: 'failed' }, 400)).toEqual(done)
    expect(at({ order_status: 'preparing' }, 400)).toEqual(done)
    expect(at({ order_status: 'cancelled' }, 400)).toBeNull()
  })
  test('failed / fallback / expired offer WhatsApp at once', () => {
    for (const send_state of ['failed', 'fallback', 'expired']) expect(at({ send_state }, 0)).toEqual({ phase: 'fallback', offerSend: true, call: null })
  })
  test('a closed order (12 h) gets no prompts; a clock behind the server reads as 0 s', () => {
    expect(at({ status_open: false }, 50000)).toEqual({ phase: 'sending', offerSend: false, call: null })
    expect(at({ send_state: 'failed', status_open: false }, 50000).offerSend).toBe(false)
    expect(at({}, -500)).toEqual({ phase: 'sending', offerSend: false, call: null })
  })
  test('fast poll: only in the first 5 minutes while unconfirmed', () => {
    const fast = (x, s) => E.autoFastPoll(o(x), T0 + s * 1000)
    expect([fast({}, 0), fast({}, 299), fast({}, 300), fast({ confirmed_at: 'x' }, 10), fast({ send_state: 'failed' }, 10), fast({ send_state: null }, 10)])
      .toEqual([true, true, false, false, false, false])
  })
  test('the card shows for an automatic order even with restaurant status off, without a timeline', () => {
    const x = o({ is_test: false, status_enabled: false })
    expect(E.orderStatusShown(x)).toBe(true)
    expect(E.orderTimelineShown(x)).toBe(false)
  })
})

describe('order arguments', () => {
  const lines = [
    { id: 1, name: 'A', qty: 2, price: 100.1 + 0.2, opts: [{ id: 7, qty: 1 }], detail: 'x' },
    { id: 2, name: 'B', qty: 1, price: 50, opts: [], detail: '' },
  ]
  const delivery = { mode: 'delivery', addressId: 'a1', kind: 'home', name: '', street: ' Atatürk\nCd. ', building: '4', district: 'Karakol', floor: '', flat: '', directions: 'blue\u0007 door', callPhone: '+905331234567', coords: { lat: 35.1, lng: 33.3 } }
  const expected = E.orderExpected(lines)
  const args = E.placeOrderArgs('p', lines, 'delivery', 'rid', expected, { phone: '+905330000000', note: 'no\u0001 onion', delivery, extra: 'x' })

  test('expected = the basket as seen, two decimals', () => {
    expect(expected).toEqual({ total: 250.6, lines: [{ item_id: 1, qty: 2, unit_price: 100.3 }, { item_id: 2, qty: 1, unit_price: 50 }] })
  })
  test('place_eatery_order gets exactly these keys', () => {
    expect(Object.keys(args)).toEqual(['p_partner', 'p_items', 'p_mode', 'p_request_id', 'p_expected', 'p_contact'])
    expect(args.p_items).toEqual(E.orderRpcArgs('p', lines).p_items)
    expect(Object.keys(args.p_contact)).toEqual(['phone', 'note', 'delivery'])
    expect(args.p_contact.note).toBe('no onion')
    expect(args.p_contact.delivery).toEqual({ kind: 'home', name: '', street: 'Atatürk Cd.', building: '4', district: 'Karakol', floor: '', flat: '', directions: 'blue door', call_phone: '', lat: 35.1, lng: 33.3 })
  })
  test('pick-up carries no delivery; an empty note is left out; half a pin or a bad courier number is dropped', () => {
    expect(E.placeOrderArgs('p', lines, 'pickup', 'r', expected, { phone: '+905330000000', note: ' ', delivery }).p_contact).toEqual({ phone: '+905330000000' })
    const d = E.placeOrderArgs('p', lines, 'delivery', 'r', expected, { phone: '+905330000000', delivery: { ...delivery, coords: { lat: 35.1 }, callPhone: 'x' } }).p_contact.delivery
    expect([d.lat, d.lng, d.call_phone]).toEqual([undefined, undefined, ''])
  })
  test('the address courier number never leaves the phone on the automatic path (only the number typed at sending)', () => {
    expect(JSON.stringify(args.p_contact)).not.toContain('905331234567')
    expect(args.p_contact.phone).toBe('+905330000000')
  })
  test('server length limits', () => {
    const long = 'a'.repeat(300)
    const d = E.placeOrderArgs('p', lines, 'delivery', 'r', expected, { phone: '+905330000000', note: long, delivery: { ...delivery, kind: 'other', name: long, street: long, floor: long, flat: long, directions: long } }).p_contact
    expect([d.note.length, d.delivery.name.length, d.delivery.street.length, d.delivery.floor.length, d.delivery.flat.length, d.delivery.directions.length]).toEqual([200, 30, 100, 10, 10, 140])
  })
  test('create_eatery_order never receives contact data', () => {
    const json = JSON.stringify(E.orderRpcArgs('p', lines, 'delivery'))
    expect(json).not.toMatch(/contact|phone|address|note|delivery"\s*:|Karakol/)
  })
  test('new server errors', () => {
    expect(E.orderErrorKind({ message: 'prices_changed' })).toBe('prices')
    for (const message of ['invalid_expected', 'invalid_request_id', 'invalid_mode', 'order_not_supported', 'partner_unavailable']) expect(E.orderErrorKind({ message })).toBe('generic')
  })
})

describe('call sites', () => {
  const screen = src('screens/EateryPartnerScreen.js')
  test('each order RPC is called once, only with its own argument builder', () => {
    expect(screen.split("rpc('create_eatery_order'").length - 1).toBe(1)
    expect(screen).toContain("sendAs(userId, supabase.rpc('create_eatery_order', orderRpcArgs(partner.id, sent, mode)))")
    expect(screen.split("rpc('place_eatery_order'").length - 1).toBe(1)
    expect(screen).toContain("await sendAs(userId, supabase.rpc('place_eatery_order', placeOrderArgs(")
  })
  test('who gets the automatic path, and the column is loaded', () => {
    expect(screen).toContain('const autoOrder = whatsappOrdering && !isGuest(session) && partner.auto_order_enabled === true')
    expect(src('screens/EateryScreen.js').match(/const COLS = [^\n]*/)[0]).toContain('auto_order_enabled')
  })
  test('an automatic order empties the basket as soon as the server answers', () => {
    const start = screen.indexOf('if (res.auto === true) {')
    const branch = screen.slice(start, screen.indexOf('armedRef.current = { left: false }', start))
    expect(branch).toContain('rememberAutoOrder(')
    expect(branch).toContain('clearBasket()')
    expect(branch.indexOf('rememberAutoOrder(')).toBeLessThan(branch.indexOf('clearBasket()'))
  })
  test('the fallback asks the server before WhatsApp', () => {
    const card = src('components/EateryOrderStatus.js')
    expect(card).toContain("supabase.rpc('eatery_order_fallback', { p_code: order.code })")
    expect(card).toMatch(/status === 'fallback'/)
    expect(card).not.toMatch(/AsyncStorage/)
  })
})

describe('one unconfirmed automatic order at a time', () => {
  const data = { auto: false, reason: 'unconfirmed_open' }
  test('after a lost answer on this screen: stopped, only on the automatic path and only for that reason', () => {
    expect(E.autoOrderBlocked({ ok: true }, data, true)).toBe(true)
    expect(E.autoOrderBlocked(null, data, true)).toBe(false)
    expect(E.autoOrderBlocked({ ok: true }, { auto: false, reason: 'auto_limit' }, true)).toBe(false)
    expect(E.autoOrderBlocked({ ok: true }, { auto: true, reason: null }, true)).toBe(false)
  })
  test('a deliberate second order takes the WhatsApp path', () => {
    expect(E.autoOrderBlocked({ ok: true }, data, false)).toBe(false)
  })
  test('the screen keeps no per-mount copy: id and lost flag come from the module store, per user and restaurant', () => {
    const screen = src('screens/EateryPartnerScreen.js')
    expect(screen).not.toMatch(/lostRef|attemptRef/)
    expect(screen).toContain('requestId = autoRequestId(userId, partner.id, key, newId)')
    expect(screen).toContain('if (own) settleAutoAttempt(userId, partner.id, answered, kind)')
    expect(screen).toContain('if (error || !data) kind = own ? autoErrorKind(error) : orderErrorKind(error)')
    expect(screen.split('answered = true').length - 1).toBe(1)
    // read for the decision before this reply resets it
    const read = screen.indexOf('autoOrderBlocked(own, data, autoAnswerWasLost(userId, partner.id))')
    expect(read).toBeGreaterThan(-1)
    expect(read).toBeLessThan(screen.indexOf('settleAutoAttempt(userId, partner.id'))
  })
  test('the screen stops before WhatsApp and hides the order that never went out', () => {
    const screen = src('screens/EateryPartnerScreen.js')
    const at = screen.indexOf("if (autoOrderBlocked(own, data, autoAnswerWasLost(userId, partner.id))) { kind = 'waiting'; if (data.code) hideAutoOrder(data.code) }")
    expect(at).toBeGreaterThan(-1)
    const stop = screen.indexOf('if (!res) {', at)
    expect(stop).toBeGreaterThan(at)
    expect(screen.indexOf("go('order_whatsapp'", at)).toBeGreaterThan(screen.indexOf('return', stop))
  })
})

describe('a second order the server did not create (unconfirmed_open without a code)', () => {
  const older = { auto: false, reason: 'unconfirmed_open', code: 'AB23CD45', lines: [{}], total: 1 }
  const newer = { code: null, lines: null, total: null, currency: null, expires_at: null, auto: false, reason: 'unconfirmed_open', send_state: null, replay: false }
  test('only the code-less answer needs a plain order, and only on the automatic path', () => {
    expect(E.autoOrderUnplaced({ ok: true }, newer)).toBe(true)
    expect(E.autoOrderUnplaced({ ok: true }, older)).toBe(false)
    expect(E.autoOrderUnplaced(null, newer)).toBe(false)
    expect(E.autoOrderUnplaced({ ok: true }, { ...newer, reason: 'auto_limit' })).toBe(false)
    expect(E.autoOrderUnplaced({ ok: true }, { ...newer, auto: true })).toBe(false)
  })
  test('after a lost answer both server shapes are stopped before any second call', () => {
    for (const data of [older, newer]) expect(E.autoOrderBlocked({ ok: true }, data, true)).toBe(true)
  })
  test('the screen then places the plain order, after the stop, and reads that answer like the WhatsApp path', () => {
    const screen = src('screens/EateryPartnerScreen.js')
    expect(screen).toContain("const plainOrder = () => sendAs(userId, supabase.rpc('create_eatery_order', orderRpcArgs(partner.id, sent, mode)))")
    const stop = screen.indexOf('if (autoOrderBlocked(own, data,')
    const again = screen.indexOf('if (autoOrderUnplaced(own, data)) ({ data, error } = stillSender() ? await plainOrder() : { data: null, error: null })', stop)
    expect(again).toBeGreaterThan(stop)
    const failed = screen.indexOf('if (error || !data) kind = orderErrorKind(error)', again)
    expect(failed).toBeGreaterThan(again)
    expect(screen.indexOf('orderCheck(sent, data)', failed)).toBeGreaterThan(failed)
  })
  test('that plain call failing is not a lost automatic order: the automatic call had answered', () => {
    const screen = src('screens/EateryPartnerScreen.js')
    expect(screen.indexOf('answered = true')).toBeLessThan(screen.indexOf('stillSender() ? await plainOrder()'))
    expect(screen).toContain("} catch { kind = own && !answered ? 'lost' : 'generic' }")
  })
})

describe('a server refusal is an answer, not a lost one', () => {
  const refusal = message => ({ code: 'P0001', message })
  test('place_eatery_order\'s refusals keep their own text, never \'lost\'', () => {
    for (const message of ['partner_unavailable', 'order_not_supported', 'invalid_mode', 'invalid_expected', 'invalid_request_id', 'code_generation_failed', 'not_authenticated']) {
      expect(E.autoErrorKind(refusal(message))).toBe('generic')
    }
    expect(E.autoErrorKind(refusal('prices_changed'))).toBe('prices')
    expect(E.autoErrorKind(refusal('eatery_closed'))).toBe('closed')
    expect(E.autoErrorKind(refusal('rate_limited'))).toBe('rate')
  })
  test('no answer is \'lost\': network, nothing at all, or an error the function did not raise', () => {
    for (const err of [{ message: 'TypeError: Network request failed', code: '' }, null, undefined, { code: '57014', message: 'canceling statement due to statement timeout' }, { message: 'Bad gateway' }]) {
      expect(E.autoErrorKind(err)).toBe('lost')
    }
  })
  test('a refusal neither sets the lost flag nor clears one; a lost answer sets it', () => {
    store.clearAutoOrders()
    const settle = err => store.settleAutoAttempt('u1', 'p', false, E.autoErrorKind(err), 1000)
    const lost = () => store.autoAnswerWasLost('u1', 'p', 1000)
    settle(refusal('partner_unavailable'))
    expect(lost()).toBe(false)
    settle({ message: 'TypeError: Network request failed' })
    expect(lost()).toBe(true)
    settle(refusal('partner_unavailable'))
    expect(lost()).toBe(true)
    store.clearAutoOrders()
  })
  test('the screen reads it on the automatic path only, a throw included', () => {
    const screen = src('screens/EateryPartnerScreen.js')
    expect(screen).toContain('if (error || !data) kind = own ? autoErrorKind(error) : orderErrorKind(error)')
    expect(screen).toContain("} catch { kind = own && !answered ? 'lost' : 'generic' }")
    expect(screen).toContain('setOrderError(kind)')
    expect(screen).toContain("if (kind === 'lost' || kind === 'waiting') setStatusTick(n => n + 1)")
  })
})

describe('a blocked second order offers the call', () => {
  test('only under the waiting message, and only where the restaurant has a phone', () => {
    expect(E.orderCallOffered('eateryAutoWaiting', true)).toBe(true)
    expect(E.orderCallOffered('eateryAutoWaiting', false)).toBe(false)
    expect(E.orderCallOffered('eateryAutoWaiting', undefined)).toBe(false)
    // a stale line or the age gate takes the message's place: no call button under those
    for (const key of ['eateryOptStaleBlock', 'eateryOrderAdultOnly', 'eateryAutoErrLost', 'eateryOrderErrGeneric', null]) expect(E.orderCallOffered(key, true)).toBe(false)
  })
  test('not while the keyboard is open', () => {
    expect(E.orderCallOffered('eateryAutoWaiting', true, true)).toBe(false)
    expect(E.orderCallOffered('eateryAutoWaiting', true, false)).toBe(true)
  })
  test('Sepetim draws the call button under the message, on the screen\'s own call path', () => {
    const basket = src('components/EateryOrder.js')
    const message = basket.indexOf('<Text style={[st.errText, tone')
    expect(message).toBeGreaterThan(-1)
    expect(basket).toContain('const callShown = orderCallOffered(msgKey, canCall, kbTop != null)')
    expect(basket.indexOf('{callShown && (', message)).toBeGreaterThan(message)
    expect(basket).toContain("<Button fullWidth wrap icon=\"call-outline\" title={t('eateryAutoCall', lang)} onPress={onCall} style={st.errBtn} />")
    const screen = src('screens/EateryPartnerScreen.js')
    expect(screen).toContain('canCall={!!callUrl}')
    expect(screen).toContain("onCall={() => { if (callUrl) go('call', callUrl) }}")
  })
  test('the send button steps down to outline while the call button shows', () => {
    expect(src('components/EateryOrder.js')).toContain("<Button fullWidth variant={callShown ? 'outline' : 'primary'} icon={auto ? 'send' : 'logo-whatsapp'}")
  })
})

describe('a lost answer outlives the restaurant page', () => {
  const MIN = 60 * 1000
  const T = 1000000
  let n = 0
  const id = () => `rid${++n}`
  const send = (key = 'k', now = T, user = 'u1', partner = 'p') => store.autoRequestId(user, partner, key, id, now)
  const lost = (now = T, user = 'u1', partner = 'p') => store.autoAnswerWasLost(user, partner, now)
  beforeEach(() => { store.clearAutoOrders(); n = 0 })

  test('the same order for the same person and restaurant reuses its request id; anything else gets a new one', () => {
    expect([send(), send('k', T + MIN)]).toEqual(['rid1', 'rid1'])
    expect(send('other', T)).toBe('rid2')
    expect(send('other', T, 'u2')).toBe('rid3')
    expect(send('other', T, 'u1', 'p2')).toBe('rid4')
    expect(send('other', T)).toBe('rid2')
  })
  test('a lost answer is remembered for that person and restaurant only', () => {
    store.settleAutoAttempt('u1', 'p', false, 'lost', T)
    expect([lost(), lost(T, 'u2'), lost(T, 'u1', 'p2')]).toEqual([true, false, false])
  })
  test('both expire after 30 minutes', () => {
    send()
    store.settleAutoAttempt('u1', 'p', false, 'lost', T)
    expect(lost(T + 30 * MIN - 1)).toBe(true)
    expect(lost(T + 30 * MIN)).toBe(false)
    expect(send('k', T + 30 * MIN)).toBe('rid2')
  })
  test('a thrown refusal clears neither', () => {
    send()
    store.settleAutoAttempt('u1', 'p', false, 'lost', T)
    for (const kind of ['generic', 'prices', 'items', 'rate', 'closed', 'account', 'adult']) store.settleAutoAttempt('u1', 'p', false, kind, T)
    expect(lost()).toBe(true)
    expect(send()).toBe('rid1')
  })
  test('a refusal alone is not a lost answer', () => {
    store.settleAutoAttempt('u1', 'p', false, 'prices', T)
    expect(lost()).toBe(false)
  })
  test('a reply that was not blocked clears both, whatever else it says', () => {
    for (const kind of [null, 'prices']) {
      const first = send()
      store.settleAutoAttempt('u1', 'p', false, 'lost', T)
      store.settleAutoAttempt('u1', 'p', true, kind, T)
      expect(lost()).toBe(false)
      expect(send()).not.toBe(first)
      store.clearAutoOrders()
    }
  })
  // One tap as the screen runs it: decide on the reply, then settle. null kind = auto:true or a plain reply that goes on.
  const reply = (data, now) => {
    const blocked = E.autoOrderBlocked({ ok: true }, data, lost(now))
    store.settleAutoAttempt('u1', 'p', true, blocked ? 'waiting' : null, now)
    return blocked
  }
  const waiting = { auto: false, reason: 'unconfirmed_open' }
  test('a blocked reply keeps the flag: the next tap is blocked too', () => {
    store.settleAutoAttempt('u1', 'p', false, 'lost', T)
    expect([reply(waiting, T + MIN), reply(waiting, T + 2 * MIN)]).toEqual([true, true])
    expect(lost(T + 2 * MIN)).toBe(true)
  })
  test('a blocked reply does not extend the 30 minutes', () => {
    store.settleAutoAttempt('u1', 'p', false, 'lost', T)
    expect(reply(waiting, T + 29 * MIN)).toBe(true)
    expect(reply(waiting, T + 30 * MIN)).toBe(false)
  })
  test('an automatic reply clears the flag', () => {
    store.settleAutoAttempt('u1', 'p', false, 'lost', T)
    expect(reply(waiting, T + MIN)).toBe(true)
    expect(reply({ auto: true, reason: null }, T + 2 * MIN)).toBe(false)
    expect(lost(T + 2 * MIN)).toBe(false)
    expect(reply(waiting, T + 3 * MIN)).toBe(false)
  })
  test('clearAutoOrders (sign-out) wipes both', () => {
    send()
    store.settleAutoAttempt('u1', 'p', false, 'lost', T)
    store.clearAutoOrders()
    expect(lost()).toBe(false)
    expect(send()).toBe('rid2')
  })
})

describe('order copies never cross accounts', () => {
  const copy = x => ({ code: 'AB23CD45', userId: 'u1', partnerId: 'p', partnerName: 'P', lines: [], fulfilment: 'pickup', sentAt: 1000, ...x })
  beforeEach(() => store.clearAutoOrders())

  test('read back and listed only for the account that sent it', () => {
    store.rememberAutoOrder(copy())
    expect(store.autoOrderCopy('AB23CD45', 'u1')?.code).toBe('AB23CD45')
    expect(store.pendingAutoOrders([], 'p', 2000, 'u1')).toHaveLength(1)
    for (const other of ['u2', null, undefined]) {
      expect(store.autoOrderCopy('AB23CD45', other)).toBeNull()
      expect(store.pendingAutoOrders([], 'p', 2000, other)).toEqual([])
    }
  })
  test('a copy without an account is nobody\'s', () => {
    store.rememberAutoOrder(copy({ userId: undefined }))
    expect(store.autoOrderCopy('AB23CD45', undefined)).toBeNull()
  })
  test('clearAutoOrders forgets copies and hidden codes', () => {
    store.rememberAutoOrder(copy())
    store.hideAutoOrder('ZZ23CD45')
    expect(store.autoOrderHidden('ZZ23CD45')).toBe(true)
    store.clearAutoOrders()
    expect(store.autoOrderCopy('AB23CD45', 'u1')).toBeNull()
    expect(store.autoOrderHidden('ZZ23CD45')).toBe(false)
  })
  test('sign-out clears them once the session has ended', () => {
    const signOut = src('utils/signOut.js')
    const finish = signOut.slice(signOut.indexOf('async function finish('), signOut.indexOf('export async function signOutThisDevice'))
    expect(finish).toMatch(/if \(!result\?\.error\) \{[^}]*clearAutoOrders\(\)/)
  })
  test('WhatsApp opened is remembered on the copy, for its own account only', () => {
    store.rememberAutoOrder(copy())
    store.markWhatsAppOpened('AB23CD45', 'u2')
    expect(store.autoOrderCopy('AB23CD45', 'u1').whatsappOpenedAt).toBeUndefined()
    store.markWhatsAppOpened('AB23CD45', 'u1')
    expect(store.autoOrderCopy('AB23CD45', 'u1').whatsappOpenedAt).toBeGreaterThan(0)
  })
})

describe('what the automatic order card says', () => {
  const view = x => ({ phase: 'sending', offerSend: false, call: null, ...x })
  const key = (v, x) => E.autoBodyKey(v, { phase: v.phase, canSend: false, canCall: false, ...x })

  test('after WhatsApp was opened: calm, and nothing is claimed; the restaurant\'s own news still wins', () => {
    const opened = { whatsappOpenedAt: 1 }
    expect(E.autoCardPhase(view({ phase: 'fallback' }), opened)).toBe('opened')
    expect(E.autoCardPhase(view(), opened)).toBe('opened')
    expect(E.autoCardPhase(view({ phase: 'reached' }), opened)).toBe('reached')
    expect(E.autoCardPhase(view({ phase: 'confirmed' }), opened)).toBe('confirmed')
    expect(E.autoCardPhase(view({ phase: 'fallback' }), null)).toBe('fallback')
    expect(E.autoBodyKey(view({ phase: 'fallback', offerSend: true }), { phase: 'opened', canSend: true, canCall: true })).toBe('eateryAutoWaOpenedBody')
  })
  test('never tells the person to tap a button that is not there', () => {
    expect(key(view({ phase: 'fallback', offerSend: true }), { canSend: true })).toBe('eateryAutoFallbackBody')
    expect(key(view({ phase: 'fallback' }))).toBe('eateryAutoFailedBody')
    expect(key(view({ offerSend: true }), { canCall: true })).toBe('eateryAutoNoCopy')
    expect(key(view({ offerSend: true }))).toBe('eateryAutoNoCopyNoCall')
    expect(key(view({ call: 'not_delivered' }), { canCall: true })).toBe('eateryAutoCallFirst')
    expect(key(view({ call: 'not_delivered' }))).toBe('eateryAutoCallFirstNoCall')
    expect(key(view({ phase: 'reached', call: 'not_confirmed' }), { canCall: true })).toBe('eateryAutoCallConfirm')
    expect(key(view({ phase: 'reached', call: 'not_confirmed' }))).toBe('eateryAutoCallConfirmNoCall')
  })
  test('reached shows the next step; a quiet first minute says nothing', () => {
    expect(key(view({ phase: 'reached' }))).toBe('eateryAutoReachedNext')
    expect(key(view())).toBeNull()
    expect(key(view({ offerSend: true }), { canSend: true })).toBe('eateryAutoSlow')
  })
})
