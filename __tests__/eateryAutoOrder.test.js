const fs = require('fs')
const path = require('path')
const E = require('../constants/eatery')

const src = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8')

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
    expect(args.p_contact.delivery).toEqual({ kind: 'home', name: '', street: 'Atatürk Cd.', building: '4', district: 'Karakol', floor: '', flat: '', directions: 'blue door', call_phone: '+905331234567', lat: 35.1, lng: 33.3 })
  })
  test('pick-up carries no delivery; an empty note is left out; half a pin or a bad courier number is dropped', () => {
    expect(E.placeOrderArgs('p', lines, 'pickup', 'r', expected, { phone: '+905330000000', note: ' ', delivery }).p_contact).toEqual({ phone: '+905330000000' })
    const d = E.placeOrderArgs('p', lines, 'delivery', 'r', expected, { phone: '+905330000000', delivery: { ...delivery, coords: { lat: 35.1 }, callPhone: 'x' } }).p_contact.delivery
    expect([d.lat, d.lng, d.call_phone]).toEqual([undefined, undefined, ''])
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
    expect(screen).toContain("supabase.rpc('create_eatery_order', orderRpcArgs(partner.id, sent, mode))")
    expect(screen.split("rpc('place_eatery_order'").length - 1).toBe(1)
    expect(screen).toContain("supabase.rpc('place_eatery_order', placeOrderArgs(")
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
