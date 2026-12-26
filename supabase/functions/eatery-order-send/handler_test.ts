// deno test --allow-read supabase/functions/eatery-order-send/handler_test.ts
// The whole function with a FAKE fetch: nothing here reaches Meta or Supabase. Fake numbers and ids only.
import { assert, assertEquals } from 'https://deno.land/std@0.177.0/testing/asserts.ts'
import { DELIVERY, FAKE_CUSTOMER, FAKE_TO, job, template } from './fixtures.ts'
import { handleSend, type Deps } from './handler.ts'
import { buildSendPayload, sendTemplate } from './meta.ts'
import { buildParams } from './template.ts'

const ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-'
const rand = (n: number) => [...crypto.getRandomValues(new Uint8Array(n))].map(b => ALPHA[b % ALPHA.length]).join('')
const b64url = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')
const jwt = (role: string) => `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url({ role })}.${rand(43)}`
const SERVICE = jwt('service_role')

interface Call { url: string; method: string; body: any }
interface Rig { calls: Call[]; logs: string[]; deps: Deps; rpc: (fn: string) => Call[]; graphPosts: () => Call[] }
type Opts = {
  gate?: unknown; claim?: unknown; templates?: unknown; templatesStatus?: number; send?: () => Response | Promise<Response>
  resultOk?: boolean; env?: Record<string, string | undefined>; sleeps?: number[]
}
const FAKE_ENV = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: SERVICE, WHATSAPP_TOKEN: 'FAKE_TOKEN', WHATSAPP_PHONE_NUMBER_ID: '000000000000000', WHATSAPP_WABA_ID: '111111111111111' }

function rig(o: Opts = {}): Rig {
  const calls: Call[] = [], logs: string[] = []
  const env = { ...FAKE_ENV, ...(o.env ?? {}) }
  const fetchFn = (async (url: string, init: RequestInit = {}) => {
    const body = init.body ? JSON.parse(String(init.body)) : null
    calls.push({ url, method: init.method ?? 'GET', body })
    const j = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status })
    if (url.includes('/rpc/data_job_gate')) return j(o.gate === undefined ? 'run' : o.gate)
    if (url.includes('/rpc/eatery_order_send_claim')) return j(o.claim === undefined ? job(2) : o.claim)
    if (url.includes('/rpc/eatery_order_send_result')) return j({ state: 'x' }, o.resultOk === false ? 500 : 200)
    if (url.includes('/rpc/eatery_order_template_refused')) return j({ state: 'fallback' })
    if (url.startsWith('https://graph.facebook.com') && url.includes('/message_templates')) return j(o.templates ?? { data: [template(2)] }, o.templatesStatus ?? 200)
    if (url.startsWith('https://graph.facebook.com') && url.endsWith('/messages')) return o.send ? await o.send() : j({ messages: [{ id: 'wamid.FAKE123=' }] })
    throw new Error(`unexpected fetch ${url}`)
  }) as unknown as typeof fetch
  const deps: Deps = { env: n => env[n as keyof typeof env], fetchFn, log: m => logs.push(m), sleep: async ms => { o.sleeps?.push(ms) } }
  return { calls, logs, deps, rpc: fn => calls.filter(c => c.url.includes(`/rpc/${fn}`)), graphPosts: () => calls.filter(c => c.url.endsWith('/messages')) }
}
const req = (body: unknown = { send_id: 41 }, auth: string | null = `Bearer ${SERVICE}`) =>
  new Request('https://x/functions/v1/eatery-order-send', { method: 'POST', headers: auth ? { Authorization: auth, 'Content-Type': 'application/json' } : {}, body: typeof body === 'string' ? body : JSON.stringify(body) })
const run = async (o: Opts = {}, r: Request = req()) => { const g = rig(o); const res = await handleSend(r, g.deps); return { g, res, body: await res.json() } }

Deno.test('approved template, pickup order: one POST to Meta, the answer recorded as accepted with its wamid', async () => {
  const { g, res, body } = await run()
  assertEquals(res.status, 200); assertEquals(body.outcome, 'accepted')
  const posts = g.graphPosts()
  assertEquals(posts.length, 1)
  assertEquals(posts[0].url, 'https://graph.facebook.com/v24.0/000000000000000/messages')
  const p = posts[0].body
  assertEquals(p.to, '905480000000'); assertEquals(p.biz_opaque_callback_data, '41'); assertEquals(p.template.name, 'ada_siparis_2'); assertEquals(p.template.language.code, 'tr')
  const [bodyC, qr, url] = p.template.components
  assertEquals(bodyC.parameters.length, 7)
  assertEquals(qr, { type: 'button', sub_type: 'quick_reply', index: '0', parameters: [{ type: 'payload', payload: 's:41' }] })
  assertEquals(url, { type: 'button', sub_type: 'url', index: '1', parameters: [{ type: 'text', text: 'K7QM-2XPA' }] })
  assertEquals(g.rpc('eatery_order_send_result')[0].body, { p_send_id: 41, p_template: 'ada_siparis_2', p_state: 'accepted', p_wamid: 'wamid.FAKE123=' })
  assertEquals(g.rpc('eatery_order_template_refused').length, 0)
})

Deno.test('the template is read from Meta BEFORE the send, on every call (no cache)', async () => {
  const g = rig()
  await handleSend(req(), g.deps); await handleSend(req(), g.deps)
  const order = g.calls.filter(c => c.url.includes('graph.facebook.com')).map(c => c.url.includes('message_templates') ? 'read' : 'send')
  assertEquals(order, ['read', 'send', 'read', 'send'])
})

Deno.test('RED-FIRST gate: not APPROVED / not UTILITY / missing / wrong shape / unreadable -> NO send, template_refused with the reason', async () => {
  const cases: [string, Opts, string][] = [
    ['PENDING', { templates: { data: [template(2, { status: 'PENDING' })] } }, 'status_pending'],
    ['REJECTED', { templates: { data: [template(2, { status: 'REJECTED' })] } }, 'status_rejected'],
    ['PAUSED', { templates: { data: [template(2, { status: 'PAUSED' })] } }, 'status_paused'],
    ['MARKETING', { templates: { data: [template(2, { category: 'MARKETING' })] } }, 'category_marketing'],
    ['missing', { templates: { data: [] } }, 'template_missing'],
    ['wrong shape', { templates: { data: [template(3, { name: 'ada_siparis_2' })] } }, 'shape_body'],
    ['HTTP error', { templatesStatus: 500, templates: { error: { code: 1 } } }, 'read_error'],
  ]
  for (const [name, o, why] of cases) {
    const { g, body } = await run(o)
    assertEquals(g.graphPosts().length, 0, `${name}: something was sent`)
    assertEquals(g.rpc('eatery_order_template_refused')[0]?.body, { p_send_id: 41, p_reason: why, p_template: 'ada_siparis_2' }, name)
    assertEquals(g.rpc('eatery_order_send_result').length, 0, name)
    assertEquals(body.outcome, 'template_refused', name)
  }
  // positive control: the same rig with an APPROVED template DOES send
  assertEquals((await run()).g.graphPosts().length, 1)
})

Deno.test('caller: no header, anon key, user key, garbage -> 401 and nothing is read or called', async () => {
  for (const auth of [null, `Bearer ${jwt('anon')}`, `Bearer ${jwt('authenticated')}`, 'Bearer nonsense', `bearer ${SERVICE}`]) {
    const g = rig(); const res = await handleSend(req({ send_id: 41 }, auth), g.deps)
    assertEquals(res.status, 401, String(auth)); assertEquals(g.calls.length, 0)
  }
  assertEquals((await run()).res.status, 200)
})

Deno.test('body: only a positive integer send_id is accepted', async () => {
  for (const b of [{}, { send_id: '41' }, { send_id: 0 }, { send_id: -1 }, { send_id: 1.5 }, { send_id: null }, 'not json', []]) {
    const g = rig(); const res = await handleSend(req(b), g.deps)
    assertEquals(res.status, 400, JSON.stringify(b)); assertEquals(g.calls.length, 0)
  }
})

Deno.test('Data jobs switch fails CLOSED: paused, missing job (RPC error), garbage, unreachable -> nothing claimed, nothing sent', async () => {
  for (const gate of ['paused', null, 'RUN', 7, { x: 1 }]) {
    const { g, body } = await run({ gate })
    assertEquals(body.outcome, 'paused', String(gate)); assertEquals(g.rpc('eatery_order_send_claim').length, 0); assertEquals(g.calls.filter(c => c.url.includes('graph')).length, 0)
  }
  const g = rig()
  const f = g.deps.fetchFn
  g.deps.fetchFn = (async (url: string, init?: RequestInit) => { if (String(url).includes('data_job_gate')) throw new Error('down'); return await f(url, init) }) as typeof fetch
  const res = await handleSend(req(), g.deps)
  assertEquals((await res.json()).outcome, 'paused')
  assertEquals(g.rpc('eatery_order_send_claim').length, 0)
})

Deno.test('claim returns NULL (already claimed / not due): 200 no-op, nothing sent', async () => {
  const { g, res, body } = await run({ claim: null })
  assertEquals(res.status, 200); assertEquals(body.outcome, 'nothing_to_do'); assertEquals(g.calls.filter(c => c.url.includes('graph')).length, 0)
})

Deno.test('a failing claim call answers 502 and sends nothing', async () => {
  const g = rig()
  const f = g.deps.fetchFn
  g.deps.fetchFn = (async (url: string, init?: RequestInit) => String(url).includes('send_claim') ? new Response('{}', { status: 500 }) : await f(url, init)) as typeof fetch
  const res = await handleSend(req(), g.deps)
  assertEquals(res.status, 502); assertEquals(g.graphPosts().length, 0)
})

Deno.test('missing secrets: nothing sent, failed (not recipient side), only the NAME of each missing secret is logged', async () => {
  for (const name of ['WHATSAPP_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_WABA_ID']) {
    const { g, body } = await run({ env: { [name]: undefined } })
    assertEquals(g.calls.filter(c => c.url.includes('graph')).length, 0, name)
    assertEquals(g.rpc('eatery_order_send_result')[0].body, { p_send_id: 41, p_state: 'failed', p_error_code: 'secret_missing', p_recipient_side: false })
    assert(g.logs.includes(`missing secret: ${name}`), g.logs.join('|'))
    assertEquals(body.outcome, 'failed')
  }
})

Deno.test('Meta errors: recipient side counts, ours does not, 5xx / no answer / no id are unknown', async () => {
  const err = (status: number, code?: number) => () => new Response(JSON.stringify(code === undefined ? {} : { error: { code, message: 'Fake text with +905480000000' } }), { status })
  const cases: [string, Opts['send'], unknown][] = [
    ['131026', err(400, 131026), { p_state: 'failed', p_error_code: '131026', p_recipient_side: true }],
    ['131049', err(400, 131049), { p_state: 'failed', p_error_code: '131049', p_recipient_side: true }],
    ['190', err(401, 190), { p_state: 'failed', p_error_code: '190', p_recipient_side: false }],
    ['80007', err(400, 80007), { p_state: 'failed', p_error_code: '80007', p_recipient_side: false }],
    ['131056', err(400, 131056), { p_state: 'failed', p_error_code: '131056', p_recipient_side: false }],
    ['132012', err(400, 132012), { p_state: 'failed', p_error_code: '132012', p_recipient_side: false }],
    ['503', err(503), { p_state: 'unknown', p_error_code: 'http_503' }],
    ['131016', err(400, 131016), { p_state: 'unknown', p_error_code: '131016' }],
    ['no answer', async () => { throw new Error('timeout') }, { p_state: 'unknown', p_error_code: 'no_answer' }],
    ['2xx without id', () => new Response(JSON.stringify({ messages: [] })), { p_state: 'unknown', p_error_code: 'no_id' }],
  ]
  for (const [name, send, want] of cases) {
    const { g } = await run({ send })
    assertEquals(g.rpc('eatery_order_send_result')[0].body, { p_send_id: 41, p_template: 'ada_siparis_2', ...(want as object) }, name)
    assertEquals(g.rpc('eatery_order_template_refused').length, 0, name)
  }
})

Deno.test('a wamid the database would refuse is not passed on (the send still counts as accepted)', async () => {
  const { g } = await run({ send: () => new Response(JSON.stringify({ messages: [{ id: 'bad id with spaces' }] })) })
  assertEquals(g.rpc('eatery_order_send_result')[0].body, { p_send_id: 41, p_template: 'ada_siparis_2', p_state: 'accepted', p_wamid: null })
})

Deno.test('a lost record is retried (the send is already out) and a persistent failure is logged without any content', async () => {
  const sleeps: number[] = []
  const { g } = await run({ resultOk: false, sleeps })
  assertEquals(g.rpc('eatery_order_send_result').length, 3)
  assertEquals(sleeps, [300, 600])
  assert(g.logs.includes('send 41: result not recorded'))
})

Deno.test('6+ items: ada_siparis_5, five body lines + 5 fixed parameters (ada_siparis_6 is never asked for)', async () => {
  const { g } = await run({ claim: job(9), templates: { data: [template(5)] } })
  const p = g.graphPosts()[0].body
  assertEquals(p.template.name, 'ada_siparis_5')
  assertEquals(p.template.components[0].parameters.length, 10)
  assert(p.template.components[0].parameters[5].text.includes('+4 ürün daha'))
  assert(!g.calls.some(c => c.url.includes('ada_siparis_6')))
  assertEquals(g.rpc('eatery_order_template_refused').length, 0)
})

Deno.test('the template asked for follows the item count (1..5), never 6, 7 or 8', async () => {
  for (const [items, want] of [[1, 1], [4, 4], [5, 5], [6, 5], [7, 5], [30, 5]] as const) {
    const { g } = await run({ claim: job(items), templates: { data: [template(want)] } })
    assert(g.calls.some(c => c.url.includes(`name=ada_siparis_${want}&`)), `items ${items}`)
    assertEquals(g.graphPosts()[0].body.template.name, `ada_siparis_${want}`)
  }
})

Deno.test('NO PERSONAL DATA in any log line: phones, address, note, directions, item names, Meta error text', async () => {
  const logs: string[] = []
  const j = job(2, { fulfilment: 'delivery', delivery: DELIVERY, note: 'GIZLI-NOT-METNI', lines: [{ name: 'GIZLI-YEMEK', qty: 1, unit_price: 5 }, { name: 'B', qty: 1, unit_price: 5 }] })
  const scenarios: Opts[] = [
    { claim: j }, { claim: j, templates: { data: [template(2, { status: 'PENDING' })] } }, { claim: j, templatesStatus: 500 },
    { claim: j, send: () => new Response(JSON.stringify({ error: { code: 131026, message: `Fake ${FAKE_TO} ${FAKE_CUSTOMER} Örnek Sokak` } }), { status: 400 }) },
    { claim: j, send: async () => { throw new Error(`boom ${FAKE_TO}`) } }, { claim: j, resultOk: false }, { claim: j, env: { WHATSAPP_TOKEN: undefined } },
  ]
  for (const s of scenarios) { const g = rig(s); await handleSend(req(), g.deps); logs.push(...g.logs) }
  assert(logs.length > 5)
  const all = logs.join('\n')
  assert(!/\+?\d{9,}/.test(all), all)
  for (const secret of ['Örnek Sokak', 'Örnek Mahalle', 'GIZLI', 'Mavi kapı', 'FAKE_TOKEN', '905480000000', '447700900123', 'K7QM', 'maps', 'Fake']) assert(!all.includes(secret), `${secret} in logs`)
})

Deno.test('meta.ts: the send body matches what Meta expects, derived indexes included', () => {
  const b = buildParams(job(1), 'x {{1}} {{2}} {{3}} {{4}} {{5}} {{6}}')
  if ('reason' in b) throw new Error(b.reason)
  const p = buildSendPayload('+905480000000', 41, b.value, { bodyText: '', quickReplyIndex: 1, urlIndex: 0 })
  assertEquals(p.template.components[1].index, '1'); assertEquals(p.template.components[2].index, '0')
  assertEquals(p.messaging_product, 'whatsapp'); assertEquals(p.to, '905480000000')
})

Deno.test('meta.ts: a 2xx with an id is accepted (positive control for the unknown cases)', async () => {
  const cfg = { token: 'T', phoneNumberId: '0', wabaId: '1', fetchFn: (async () => new Response(JSON.stringify({ messages: [{ id: 'wamid.OK' }] }))) as unknown as typeof fetch, log: () => {} }
  assertEquals(await sendTemplate(cfg, {}), { kind: 'accepted', wamid: 'wamid.OK' })
})
