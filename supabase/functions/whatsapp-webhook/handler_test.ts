// deno test supabase/functions/whatsapp-webhook/handler_test.ts
// The webhook end to end with a FAKE fetch (no network). Fake numbers and ids only.
import { assert, assertEquals } from 'https://deno.land/std@0.177.0/testing/asserts.ts'
import { handleWebhook, type Deps } from './handler.ts'
import { signatureHeader } from './signature.ts'

const enc = new TextEncoder()
const APP = 'fake-app-secret-0123456789', VERIFY = 'fake-verify-token', PID = '000000000000000'
const ENV: Record<string, string | undefined> = { WHATSAPP_APP_SECRET: APP, WHATSAPP_VERIFY_TOKEN: VERIFY, WHATSAPP_PHONE_NUMBER_ID: PID, SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'FAKE_SERVICE_KEY' }

interface Call { url: string; body: any }
function rig(env: Record<string, string | undefined> = {}, rpcAnswer: (fn: string, body: any) => unknown = () => ({ state: 'x' }), lookup: (u: string) => unknown[] = () => []) {
  const calls: Call[] = [], logs: string[] = []
  const e = { ...ENV, ...env }
  const fetchFn = (async (url: string, init: RequestInit = {}) => {
    const body = init.body ? JSON.parse(String(init.body)) : null
    calls.push({ url, body })
    if (url.includes('/rpc/')) return new Response(JSON.stringify(rpcAnswer(url.split('/rpc/')[1], body)))
    if (url.includes('/rest/v1/eatery_order_sends')) return new Response(JSON.stringify(lookup(url)))
    throw new Error('unexpected ' + url)
  }) as unknown as typeof fetch
  const deps: Deps = { env: n => e[n], fetchFn, log: m => logs.push(m) }
  return { calls, logs, deps, rpc: (fn: string) => calls.filter(c => c.url.endsWith(`/rpc/${fn}`)) }
}
const value = (o: Record<string, unknown>, pid = PID) => ({ object: 'whatsapp_business_account', entry: [{ id: '1', changes: [{ field: 'messages', value: { metadata: { phone_number_id: pid }, ...o } }] }] })
const post = async (payload: unknown, sig: 'good' | string | null = 'good', secret = APP) => {
  const raw = typeof payload === 'string' ? enc.encode(payload) : enc.encode(JSON.stringify(payload))
  const headers: Record<string, string> = {}
  if (sig === 'good') headers['X-Hub-Signature-256'] = await signatureHeader(raw, secret); else if (sig) headers['X-Hub-Signature-256'] = sig
  return new Request('https://x/functions/v1/whatsapp-webhook', { method: 'POST', headers, body: raw })
}
const st = (o: Record<string, unknown> = {}) => ({ id: 'wamid.AAA=', status: 'delivered', biz_opaque_callback_data: '41', recipient_id: '905480000000', ...o })

Deno.test('GET verification: right token echoes the challenge as plain text', async () => {
  const g = rig()
  const res = await handleWebhook(new Request(`https://x/?hub.mode=subscribe&hub.verify_token=${VERIFY}&hub.challenge=1158201444`), g.deps)
  assertEquals(res.status, 200); assertEquals(await res.text(), '1158201444'); assertEquals(res.headers.get('Content-Type'), 'text/plain')
})

Deno.test('GET verification: wrong / missing token, wrong mode, hostile challenge, missing secret -> refused', async () => {
  const cases: [string, number, Record<string, string | undefined>?][] = [
    ['hub.mode=subscribe&hub.verify_token=nope&hub.challenge=1', 403], ['hub.mode=subscribe&hub.challenge=1', 403], ['hub.mode=unsubscribe&hub.verify_token=' + VERIFY + '&hub.challenge=1', 403],
    ['hub.mode=subscribe&hub.verify_token=' + VERIFY + '&hub.challenge=%3Cscript%3E', 400], ['hub.mode=subscribe&hub.verify_token=' + VERIFY, 400],
    ['hub.mode=subscribe&hub.verify_token=' + VERIFY + '&hub.challenge=1', 500, { WHATSAPP_VERIFY_TOKEN: undefined }], ['hub.mode=subscribe&hub.verify_token=&hub.challenge=1', 500, { WHATSAPP_VERIFY_TOKEN: undefined }],
  ]
  for (const [q, want, env] of cases) assertEquals((await handleWebhook(new Request(`https://x/?${q}`), rig(env).deps)).status, want, q)
})

Deno.test('RED-FIRST POST: missing / bad / wrong-length / altered signature -> 401 BEFORE the body is parsed; nothing reaches the database', async () => {
  const payload = value({ statuses: [st()] })
  const good = await signatureHeader(enc.encode(JSON.stringify(payload)), APP)
  const bad: [string, Request][] = [
    ['missing', await post(payload, null)], ['garbage', await post(payload, 'sha256=abc')], ['wrong secret', await post(payload, 'good', 'other')],
    ['wrong length', await post(payload, good + '00')], ['no prefix', await post(payload, good.slice(7))],
    ['altered body', new Request('https://x/', { method: 'POST', headers: { 'X-Hub-Signature-256': good }, body: JSON.stringify(value({ statuses: [st({ status: 'read' })] })) })],
    ['unsigned non-JSON', await post('this is not json', null)],
  ]
  for (const [name, r] of bad) {
    const g = rig(); const res = await handleWebhook(r, g.deps)
    assertEquals(res.status, 401, name); assertEquals(g.calls.length, 0, name)
  }
  // positive control: the correctly signed one is processed
  const g = rig(); assertEquals((await handleWebhook(await post(payload), g.deps)).status, 200); assertEquals(g.rpc('eatery_order_send_result').length, 1)
})

Deno.test('missing WHATSAPP_APP_SECRET -> 500, nothing processed, the name (only) is logged', async () => {
  const g = rig({ WHATSAPP_APP_SECRET: undefined }); const res = await handleWebhook(await post(value({ statuses: [st()] })), g.deps)
  assertEquals(res.status, 500); assertEquals(g.calls.length, 0); assertEquals(g.logs, ['missing secret: WHATSAPP_APP_SECRET'])
})

Deno.test('a signed body that is not JSON is answered 200 (Meta must not retry it) and processes nothing', async () => {
  const g = rig(); const res = await handleWebhook(await post('not json'), g.deps)
  assertEquals(res.status, 200); assertEquals(g.calls.length, 0)
})

Deno.test('statuses reach eatery_order_send_result with the send id, the state and the wamid', async () => {
  const g = rig()
  await handleWebhook(await post(value({ statuses: [st({ status: 'sent' }), st({ status: 'delivered' }), st({ status: 'read' })] })), g.deps)
  assertEquals(g.rpc('eatery_order_send_result').map(c => c.body), ['sent', 'delivered', 'read'].map(s => ({ p_send_id: 41, p_state: s, p_error_code: null, p_recipient_side: false, p_wamid: 'wamid.AAA=' })))
})

Deno.test('OUT OF ORDER: read before sent / delivered is forwarded as it came; the database (not this function) refuses to move backwards', async () => {
  // The monotonic rule is in eatery_order_send_result (20261321, covered by scripts/test-eatery-auto-orders-sql.mjs). Here: no reordering, no invention.
  const g = rig()
  await handleWebhook(await post(value({ statuses: [st({ status: 'read' }), st({ status: 'sent' })] })), g.deps)
  assertEquals(g.rpc('eatery_order_send_result').map(c => c.body.p_state), ['read', 'sent'])
})

Deno.test('failed: recipient-side code counts, our code does not, unknown code does not', async () => {
  const g = rig()
  await handleWebhook(await post(value({ statuses: [st({ status: 'failed', errors: [{ code: 131026 }] }), st({ status: 'failed', errors: [{ code: 190 }] }), st({ status: 'failed' })] })), g.deps)
  assertEquals(g.rpc('eatery_order_send_result').map(c => [c.body.p_error_code, c.body.p_recipient_side]), [['131026', true], ['190', false], ['unknown', false]])
})

Deno.test('a status with only a wamid is looked up; an unknown wamid is ignored (no result call)', async () => {
  const known = rig({}, undefined, () => [{ id: 77 }])
  await handleWebhook(await post(value({ statuses: [st({ biz_opaque_callback_data: undefined })] })), known.deps)
  assertEquals(known.rpc('eatery_order_send_result')[0].body.p_send_id, 77)
  const unknown = rig({}, undefined, () => [])
  await handleWebhook(await post(value({ statuses: [st({ biz_opaque_callback_data: undefined })] })), unknown.deps)
  assertEquals(unknown.rpc('eatery_order_send_result').length, 0)
  assert(unknown.logs[0].includes('unknown_send=1'))
})

Deno.test('another phone number id is ignored entirely', async () => {
  const g = rig(); await handleWebhook(await post(value({ statuses: [st()] }, '999')), g.deps)
  assertEquals(g.calls.length, 0); assert(g.logs[0].includes('foreign=1'))
})

Deno.test('the button goes to eatery_order_confirm with the send id and the SENDER (the database compares it with the restaurant number)', async () => {
  const g = rig({}, () => ({ status: 'ok', confirmed: true }))
  await handleWebhook(await post(value({ messages: [{ from: '905480000000', id: 'wamid.IN', type: 'button', button: { payload: 's:41', text: 'Siparişi aldık' }, context: { id: 'wamid.AAA=' } }] })), g.deps)
  assertEquals(g.rpc('eatery_order_confirm').map(c => c.body), [{ p_send_id: 41, p_sender: '905480000000' }])
  assert(g.logs[0].includes('confirmed=1'))
})

Deno.test('a button from a stranger: still forwarded (the database decides) but answered "ignored" and counted so; nothing else happens', async () => {
  const g = rig({}, () => ({ status: 'ignored' }))
  const res = await handleWebhook(await post(value({ messages: [{ from: '905550000000', id: 'wamid.IN', type: 'button', button: { payload: 's:41' } }] })), g.deps)
  assertEquals(res.status, 200); assert(g.logs[0].includes('confirmed=0') && g.logs[0].includes('ignored=1'))
})

Deno.test('text, images and every other inbound message cause NO database call and are never logged beyond a type count', async () => {
  const g = rig()
  const res = await handleWebhook(await post(value({ messages: [
    { from: '905550000000', id: 'wamid.T', type: 'text', text: { body: 'merhaba, adresim Örnek Sokak 5' } },
    { from: '905550000001', id: 'wamid.I', type: 'image', image: { id: 'm' } }] })), g.deps)
  assertEquals(res.status, 200); assertEquals(g.calls.length, 0)
  assertEquals(g.logs, ['statuses=0 applied=0 unknown_send=0 buttons=0 confirmed=0 ignored=0 dropped=text:1,image:1 foreign=0 rpc_errors=0'])
})

const withFetch = (g: ReturnType<typeof rig>, bad: (u: string) => 'status' | 'throw' | null) => {
  const f = g.deps.fetchFn
  g.deps.fetchFn = (async (u: string, i?: RequestInit) => {
    const m = bad(String(u))
    if (m === 'throw') throw new Error('network')
    if (m === 'status') return new Response('{}', { status: 500 })
    return await f(u, i)
  }) as typeof fetch
}
const tap = { from: '905480000000', id: 'w', type: 'button', button: { payload: 's:41' } }

Deno.test('RED-FIRST: a failed database call (RPC non-2xx, network error, wamid lookup) is answered 503 with no detail so Meta redelivers; the other events are still processed', async () => {
  const cases: [string, Record<string, unknown>, (u: string) => 'status' | 'throw' | null][] = [
    ['status rpc 500', { statuses: [st()] }, u => u.includes('/rpc/') ? 'status' : null],
    ['status rpc network error', { statuses: [st()] }, u => u.includes('/rpc/') ? 'throw' : null],
    ['button rpc 500', { messages: [tap] }, u => u.includes('/rpc/') ? 'status' : null],
    ['button rpc network error', { messages: [tap] }, u => u.includes('/rpc/') ? 'throw' : null],
    ['wamid lookup 500', { statuses: [st({ biz_opaque_callback_data: undefined })] }, u => u.includes('/rest/v1/eatery_order_sends') ? 'status' : null],
    ['wamid lookup network error', { statuses: [st({ biz_opaque_callback_data: undefined })] }, u => u.includes('/rest/v1/eatery_order_sends') ? 'throw' : null],
  ]
  for (const [name, o, bad] of cases) {
    const g = rig({}, undefined, () => [{ id: 77 }]); withFetch(g, bad)
    const res = await handleWebhook(await post(value(o)), g.deps)
    assertEquals(res.status, 503, name); assertEquals(await res.text(), 'retry', name); assert(g.logs[0].includes('rpc_errors=1'), name)
  }
  const g = rig(); withFetch(g, u => u.endsWith('/rpc/eatery_order_send_result') ? 'status' : null)
  const res = await handleWebhook(await post(value({ statuses: [st()], messages: [tap] })), g.deps)
  assertEquals(res.status, 503); assertEquals(g.rpc('eatery_order_confirm').length, 1)
})

Deno.test('POSITIVE CONTROL: database ok -> 200; unknown wamid, dropped messages and another phone number id stay 200', async () => {
  const ok = rig({}, () => ({ status: 'ok' }))
  assertEquals((await handleWebhook(await post(value({ statuses: [st()], messages: [tap] })), ok.deps)).status, 200)
  const unknown = rig({}, undefined, () => [])
  assertEquals((await handleWebhook(await post(value({ statuses: [st({ biz_opaque_callback_data: undefined })] })), unknown.deps)).status, 200)
  const dropped = rig(); withFetch(dropped, () => 'status')
  assertEquals((await handleWebhook(await post(value({ messages: [{ from: '905550000000', id: 'w', type: 'text', text: { body: 'x' } }] })), dropped.deps)).status, 200)
  const foreign = rig(); withFetch(foreign, () => 'status')
  assertEquals((await handleWebhook(await post(value({ statuses: [st()] }, '999')), foreign.deps)).status, 200)
})

Deno.test('REPLAY: the same payload twice sends the same calls twice (no hidden state here); the database makes it a no-op (SQL harness REPLAY cases)', async () => {
  const payload = value({ statuses: [st()], messages: [tap] })
  const g1 = rig(), g2 = rig()
  await handleWebhook(await post(payload), g1.deps); await handleWebhook(await post(payload), g2.deps)
  assertEquals(g1.calls, g2.calls); assertEquals(g1.calls.length, 2)
})

Deno.test('NO PERSONAL DATA in any log line, across every kind of request', async () => {
  const logs: string[] = []
  const reqs = [
    await post(value({ statuses: [st({ status: 'failed', errors: [{ code: 131026, message: 'Fake +905480000000 Örnek Sokak' }] })], messages: [
      { from: '905550000000', id: 'wamid.T', type: 'text', text: { body: 'Örnek Sokak 5, 905550000000' } },
      { from: '905480000000', id: 'w', type: 'button', button: { payload: 's:41', text: 'x' } }] })),
    await post(value({ statuses: [st()] }, '999')), await post('not json'), await post(value({}), null), await post(value({}), 'sha256=00'),
  ]
  for (const r of reqs) { const g = rig(); await handleWebhook(r, g.deps); logs.push(...g.logs) }
  assert(logs.length >= 4)
  const all = logs.join('\n')
  assert(!/\+?\d{9,}/.test(all), all)
  for (const s of ['Örnek', 'Sokak', '905', 'Fake', 'wamid', 'FAKE_SERVICE_KEY', APP, VERIFY]) assert(!all.includes(s), `${s} in logs`)
})

const noSendId = () => value({ statuses: [st({ id: 'wamid.HBg.NzA=+x/y-z_1', biz_opaque_callback_data: undefined })] })

Deno.test('RED-FIRST: the wamid lookup sends the value double-quoted (dots, "=", "+", "/" inside) and URL-encoded', async () => {
  const g = rig({}, undefined, () => [{ id: 77 }])
  const res = await handleWebhook(await post(noSendId()), g.deps)
  assertEquals(res.status, 200)
  const u = g.calls.find(c => c.url.includes('/rest/v1/eatery_order_sends'))!.url
  const q = encodeURIComponent('"wamid.HBg.NzA=+x/y-z_1"')
  assert(u.includes(`or=(wamid.eq.${q},wamid_first.eq.${q})`), u)
})

Deno.test('a lookup the database rejects with a 4xx is "not found" (200, ignored); a 5xx is a retry (503)', async () => {
  for (const [code, want] of [[400, 200], [404, 200], [500, 503], [503, 503]] as const) {
    const g = rig(); const f = g.deps.fetchFn
    g.deps.fetchFn = (async (u: string, i?: RequestInit) => String(u).includes('/rest/v1/eatery_order_sends') ? new Response('{}', { status: code }) : await f(u, i)) as typeof fetch
    const res = await handleWebhook(await post(noSendId()), g.deps)
    assertEquals(res.status, want, String(code))
    assertEquals(g.rpc('eatery_order_send_result').length, 0, String(code))
  }
})
