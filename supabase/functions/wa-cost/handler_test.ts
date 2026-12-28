// deno test --allow-read supabase/functions/wa-cost/
import { handleCost, type Deps } from './handler.ts'
import { famagustaDay, monthWindow, parsePricing } from './pricing.ts'

const eq = (a: unknown, b: unknown, m = '') => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`) }
const ok = (c: unknown, m: string) => { if (!c) throw new Error(m) }

const ADMIN = '99999999-9999-4999-8999-999999999999'
const JWT = 'Bearer aaa.bbb.ccc'
const TOKEN = 'zz-secret-token', WABA = '000111222333'
const NOW = Date.parse('2026-12-27T10:00:00Z')
const at = (iso: string) => Date.parse(iso) / 1000

interface Rig { d: Deps; log: string[]; calls: { url: string; auth: string }[]; reads: string[] }
function rig(o: {
  user?: Record<string, unknown> | null; userError?: { status: number }; role?: string | null; roleError?: boolean
  meta?: () => Response | Promise<Response>; env?: Record<string, string>
} = {}): Rig {
  const r: Rig = { d: null as unknown as Deps, log: [], calls: [], reads: [] }
  const env = o.env ?? { WHATSAPP_TOKEN: TOKEN, WHATSAPP_WABA_ID: WABA }
  r.d = {
    getUser: () => { r.reads.push('user'); return Promise.resolve({ data: { user: o.user === undefined ? { id: ADMIN } : o.user }, error: o.userError ?? null }) },
    getRole: () => { r.reads.push('role'); return Promise.resolve({ data: { role: o.role === undefined ? 'admin' : o.role }, error: o.roleError ? { message: 'x' } : null }) },
    env: (n) => { r.reads.push(n); return env[n] },
    fetchFn: ((url: string, init: RequestInit) => {
      r.calls.push({ url, auth: (init.headers as Record<string, string>).Authorization })
      return Promise.resolve(o.meta ? o.meta() : new Response(JSON.stringify({ id: WABA })))
    }) as unknown as typeof fetch,
    now: () => NOW,
    log: (l) => r.log.push(l),
  }
  return r
}
const call = async (r: Rig, month: unknown = '2026-12', auth: string | null = JWT, method = 'POST') => {
  const res = await handleCost(new Request('http://x/wa-cost', {
    method, headers: auth ? { Authorization: auth } : {}, body: method === 'POST' ? JSON.stringify({ month }) : undefined,
  }), r.d)
  return { status: res.status, body: await res.json() }
}

Deno.test('gate: no JWT, odd header, guest, bad token, customer are refused with a fixed body and Meta is never called', async () => {
  const cases: [string, Parameters<typeof rig>[0], string | null, number, string][] = [
    ['no header', {}, null, 401, 'unauthorized'],
    ['not a JWT', {}, 'Bearer sb_publishable_x', 401, 'unauthorized'],
    ['guest', { user: { id: ADMIN, is_anonymous: true } }, JWT, 401, 'unauthorized'],
    ['bad token', { user: null, userError: { status: 403 } }, JWT, 401, 'unauthorized'],
    ['customer', { role: 'customer' }, JWT, 403, 'forbidden'],
    ['no profile role', { role: null }, JWT, 403, 'forbidden'],
    ['profiles read down', { roleError: true }, JWT, 503, 'auth_unavailable'],
  ]
  for (const [name, o, auth, status, error] of cases) {
    const r = rig(o)
    eq(await call(r, '2026-12', auth), { status, body: { error } }, name)
    eq(r.calls.length, 0, `${name}: Meta called`)
    ok(!r.reads.some((x) => x.startsWith('WHATSAPP')), `${name}: a secret was read`)
  }
})

Deno.test('gate positive control: an admin gets an answer, with the token in the header only', async () => {
  const r = rig()
  const res = await call(r)
  eq(res.status, 200)
  eq(res.body, { currency: null, days: [], total_cost: 0, fetched_at: '2026-12-27T10:00:00.000Z' })
  eq(r.calls.length, 1)
  eq(r.calls[0].auth, `Bearer ${TOKEN}`)
  eq(r.calls[0].url, `https://graph.facebook.com/v24.0/${WABA}?fields=currency,pricing_analytics.start(${at('2026-11-30T22:00:00Z')}).end(${NOW / 1000}).granularity(DAILY).dimensions(PRICING_CATEGORY,COUNTRY)`)
})

Deno.test('month window: Famagusta midnight in winter and summer; a past month ends at the next one', () => {
  eq(monthWindow('2026-11', NOW), { start: at('2026-10-31T22:00:00Z'), end: at('2026-11-30T22:00:00Z') })
  eq(monthWindow('2026-07', NOW), { start: at('2026-06-30T21:00:00Z'), end: at('2026-07-31T21:00:00Z') })
  eq(monthWindow('2026-10', NOW), { start: at('2026-09-30T21:00:00Z'), end: at('2026-10-31T22:00:00Z') }, 'the clock change month')
  eq(monthWindow('2025-12', NOW)!.end, at('2025-12-31T22:00:00Z'), 'December rolls into January')
  ok(monthWindow('2024-12', NOW), '24 months back is allowed')
  for (const bad of ['2024-11', '2027-01', '2026-13', '2026-00', '2026-1', '2026-12-01', '', null, 202612]) eq(monthWindow(bad, NOW), null, String(bad))
  eq(famagustaDay(Date.parse('2026-12-01T22:30:00Z')), '2026-12-02')
  ok(monthWindow('2027-01', Date.parse('2026-12-31T22:30:00Z')), 'the month is the Famagusta one, not the UTC one')
})

Deno.test('a bad month is a 400 and Meta is never called', async () => {
  const r = rig()
  eq(await call(r, '2027-01'), { status: 400, body: { error: 'bad_month' } })
  eq(r.calls.length, 0)
  eq((await call(rig(), '2026-12', JWT, 'GET')).status, 405)
})

const point = (start: string, category: string, country: string, cost: unknown, volume: unknown) => ({ start: at(start), end: at(start) + 86400, pricing_category: category, country, cost, volume })
const answer = (points: unknown[], extra: Record<string, unknown> = {}) => ({ id: WABA, pricing_analytics: { data: [{ data_points: points }] }, ...extra })

Deno.test('parsing: categories and countries add up per day, newest first, currency passed through', () => {
  eq(parsePricing(answer([
    point('2026-12-01T00:00:00Z', 'UTILITY', 'TR', 0.0009, 1),
    point('2026-12-01T00:00:00Z', 'UTILITY', 'GB', 0.02, 2),
    point('2026-12-01T00:00:00Z', 'MARKETING', 'TR', 0.0109, 1),
    point('2026-12-02T00:00:00Z', 'SERVICE', 'TR', 0, 4),
  ], { currency: 'USD' })), {
    currency: 'USD',
    days: [
      { day: '2026-12-02', cost: 0, volume: 4, utility_cost: 0, utility_volume: 0, tr_utility_cost: 0, tr_utility_volume: 0 },
      { day: '2026-12-01', cost: 0.0318, volume: 4, utility_cost: 0.0209, utility_volume: 3, tr_utility_cost: 0.0009, tr_utility_volume: 1 },
    ],
    total_cost: 0.0318,
  })
})

Deno.test('parsing: nothing yet, a missing cost, and things that are not an answer', () => {
  const empty = { currency: null, days: [], total_cost: 0 }
  eq(parsePricing({ id: WABA }), empty)
  eq(parsePricing(answer([])), empty)
  eq(parsePricing({ id: WABA, pricing_analytics: { data: [] } }), empty)
  const missing = parsePricing(answer([point('2026-12-01T00:00:00Z', 'UTILITY', 'TR', undefined, 1), point('2026-12-01T00:00:00Z', 'UTILITY', 'TR', 0.0009, 1)]))!
  eq([missing.days[0].cost, missing.days[0].utility_cost, missing.days[0].tr_utility_cost, missing.days[0].volume, missing.total_cost], [null, null, null, 2, null], 'unknown is never 0')
  for (const bad of [null, 'x', {}, { error: { code: 1 } }, { id: WABA, pricing_analytics: {} }, { id: WABA, pricing_analytics: { data: [{ data_points: 'x' }] } }, answer([{ cost: 1 }])]) {
    eq(parsePricing(bad), null, JSON.stringify(bad))
  }
})

Deno.test('Meta down or erroring: 502 meta_unavailable, and no log line holds the token, the account id or the body', async () => {
  const SECRET_TEXT = `Unsupported get request on ${WABA} with ${TOKEN}`
  const metas: [string, () => Response | Promise<Response>, string][] = [
    ['error body', () => new Response(JSON.stringify({ error: { message: SECRET_TEXT, code: 100, error_subcode: 33, fbtrace_id: 'zztrace' } }), { status: 400 }), 'meta error status=400 code=100 subcode=33'],
    ['error with string codes', () => new Response(JSON.stringify({ error: { code: SECRET_TEXT } }), { status: 500 }), 'meta error status=500 code=- subcode=-'],
    ['not JSON', () => new Response(SECRET_TEXT, { status: 200 }), 'meta error status=200 code=- subcode=-'],
    ['a 200 that is not an answer', () => new Response(JSON.stringify({ zz: SECRET_TEXT })), 'meta error status=200 code=- subcode=-'],
    ['network', () => Promise.reject(new Error(SECRET_TEXT)), 'meta fetch failed'],
  ]
  for (const [name, meta, line] of metas) {
    const r = rig({ meta })
    eq(await call(r), { status: 502, body: { error: 'meta_unavailable' } }, name)
    eq(r.log, [line], name)
  }
  const none = rig({ env: {} })
  eq((await call(none)).status, 502)
  eq([none.calls.length, none.log], [0, ['secrets missing']])
})

Deno.test('the source writes no other log: one console call, through deps.log', async () => {
  for (const f of ['handler.ts', 'pricing.ts']) ok(!/console\./.test(await Deno.readTextFile(new URL(f, import.meta.url))), `${f} logs directly`)
  eq((await Deno.readTextFile(new URL('index.ts', import.meta.url))).match(/console\.\w+\(/g), ['console.error('])
})
