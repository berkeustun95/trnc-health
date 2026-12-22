// deno test supabase/functions/whatsapp-webhook/events_test.ts
import { assertEquals } from 'https://deno.land/std@0.177.0/testing/asserts.ts'
import { MAX_EVENTS, parseWebhook } from './events.ts'

const PID = '000000000000000'
const wrap = (value: Record<string, unknown>, pid: unknown = PID) => ({
  object: 'whatsapp_business_account', entry: [{ id: '111111111111111', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { display_phone_number: '905480000000', phone_number_id: pid }, ...value } }] }],
})
const status = (o: Record<string, unknown> = {}) => ({ id: 'wamid.AAA=', status: 'delivered', timestamp: '1', recipient_id: '905480000000', biz_opaque_callback_data: '41', ...o })
const button = (o: Record<string, unknown> = {}) => ({ from: '905480000000', id: 'wamid.IN', timestamp: '1', type: 'button', button: { payload: 's:41', text: 'Siparişi aldık' }, context: { from: '35795000000', id: 'wamid.AAA=' }, ...o })

Deno.test('a delivered status maps to its send id (callback data) and wamid', () => {
  assertEquals(parseWebhook(wrap({ statuses: [status()] }), PID).statuses, [{ sendId: 41, wamid: 'wamid.AAA=', state: 'delivered', errorCode: null }])
})

Deno.test('sent / delivered / read / failed are kept in the order Meta gave them (out of order stays out of order: the database moves forward only)', () => {
  const p = parseWebhook(wrap({ statuses: [status({ status: 'read' }), status({ status: 'sent' }), status({ status: 'delivered' })] }), PID)
  assertEquals(p.statuses.map(s => s.state), ['read', 'sent', 'delivered'])
})

Deno.test('a failed status carries errors[0].code; no code -> "unknown"; non-failed statuses never carry one', () => {
  const f = parseWebhook(wrap({ statuses: [status({ status: 'failed', errors: [{ code: 131026, title: 'x' }] }), status({ status: 'failed' }), status({ status: 'read', errors: [{ code: 5 }] })] }), PID)
  assertEquals(f.statuses.map(s => s.errorCode), ['131026', 'unknown', null])
})

Deno.test('a status without callback data falls back to the wamid; with neither it is dropped', () => {
  const p = parseWebhook(wrap({ statuses: [status({ biz_opaque_callback_data: undefined }), status({ biz_opaque_callback_data: undefined, id: undefined }), status({ biz_opaque_callback_data: 'abc', id: 'bad id' })] }), PID)
  assertEquals(p.statuses, [{ sendId: null, wamid: 'wamid.AAA=', state: 'delivered', errorCode: null }])
})

Deno.test('unknown statuses (deleted, warning) and garbage entries are ignored', () => {
  const p = parseWebhook(wrap({ statuses: [status({ status: 'deleted' }), null, 'x', 5, {}] }), PID)
  assertEquals(p.statuses, [])
})

Deno.test('only the configured phone number id: another or missing id counts as foreign and yields nothing', () => {
  assertEquals(parseWebhook(wrap({ statuses: [status()] }, '999'), PID).foreign, 1)
  assertEquals(parseWebhook(wrap({ statuses: [status()] }, '999'), PID).statuses, [])
  assertEquals(parseWebhook(wrap({ statuses: [status()] }, null), PID).statuses, [])
  assertEquals(parseWebhook(wrap({ statuses: [status()] }), '').statuses, [])
})

Deno.test('the quick-reply button maps to its send id from the payload and the sender; the context wamid is only a fallback', () => {
  assertEquals(parseWebhook(wrap({ messages: [button()] }), PID).buttons, [{ sendId: 41, wamid: null, from: '905480000000' }])
  const noPayload = parseWebhook(wrap({ messages: [button({ button: { payload: 'hello', text: 'x' } })] }), PID)
  assertEquals(noPayload.buttons, [{ sendId: null, wamid: 'wamid.AAA=', from: '905480000000' }])
})

Deno.test('a button with no usable id, or no sender, is dropped (and counted as a dropped button)', () => {
  const p = parseWebhook(wrap({ messages: [button({ button: { payload: 'x' }, context: {} }), button({ from: undefined }), button({ from: '+90548' })] }), PID)
  assertEquals(p.buttons, [])
  assertEquals(p.dropped, { button: 3 })
})

Deno.test('every other inbound message is DROPPED: text, media, reactions, strangers; only a count by type remains', () => {
  const msgs = [
    { from: '905550000000', id: 'wamid.X1', type: 'text', text: { body: 'Merhaba 0533 secret' } },
    { from: '905550000001', id: 'wamid.X2', type: 'image', image: { id: 'm1' } },
    { from: '905550000002', id: 'wamid.X3', type: 'interactive', interactive: { type: 'button_reply' } },
    { from: '905550000003', id: 'wamid.X4', type: 'reaction' }, { from: '905550000003', id: 'wamid.X5', type: 'brand-new-type' }, null,
  ]
  const p = parseWebhook(wrap({ messages: msgs }), PID)
  assertEquals(p.buttons, []); assertEquals(p.statuses, [])
  assertEquals(p.dropped, { text: 1, image: 1, interactive: 1, reaction: 1, other: 2 })
  assertEquals(JSON.stringify(p).includes('905550'), false)
  assertEquals(JSON.stringify(p).includes('secret'), false)
})

Deno.test('a flood is capped', () => {
  const p = parseWebhook(wrap({ statuses: Array.from({ length: MAX_EVENTS + 50 }, () => status()) }), PID)
  assertEquals(p.statuses.length, MAX_EVENTS)
})

Deno.test('non-object bodies yield nothing', () => {
  for (const b of [null, 'x', 5, [], {}, { entry: 'x' }, { entry: [null] }, { entry: [{ changes: [{ value: null }] }] }]) assertEquals(parseWebhook(b, PID).statuses, [])
})
