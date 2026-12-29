// The whole request, dependencies injected (handler_test.ts). The admin gate runs before anything else is read.
import { adminCaller } from '../_shared/caller-auth.mjs'
import { monthWindow, parsePricing } from './pricing.ts'

const GRAPH = 'https://graph.facebook.com/v24.0'

export interface Deps {
  getUser: (jwt: string) => PromiseLike<unknown>
  getRole: (id: string) => PromiseLike<unknown>
  env: (name: string) => string | undefined
  fetchFn: typeof fetch
  now: () => number
  log: (line: string) => void
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

export async function handleCost(req: Request, deps: Deps): Promise<Response> {
  const caller = await adminCaller(req.headers.get('Authorization'), { getUser: deps.getUser, getRole: deps.getRole })
  if (!('id' in caller)) {
    deps.log(`caller refused ${caller.status}`)
    return json(caller.status!, { error: caller.error })
  }
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' })
  const input = await req.json().catch(() => null)
  const now = deps.now()
  const window = monthWindow(input?.month, now)
  if (!window) return json(400, { error: 'bad_month' })

  const unavailable = () => json(502, { error: 'meta_unavailable' })
  const token = deps.env('WHATSAPP_TOKEN'), waba = deps.env('WHATSAPP_WABA_ID')
  if (!token || !waba) { deps.log('secrets missing'); return unavailable() }

  const fields = `currency,pricing_analytics.start(${window.start}).end(${window.end}).granularity(DAILY).dimensions(PRICING_CATEGORY,COUNTRY)`
  let res: Response, body: unknown
  try {
    res = await deps.fetchFn(`${GRAPH}/${encodeURIComponent(waba)}?fields=${fields}`, {
      headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000),
    })
    body = await res.json().catch(() => null)
  } catch {
    // never the error itself: its text can carry the request URL, and with it the account id
    deps.log('meta fetch failed')
    return unavailable()
  }
  const cost = res.ok ? parsePricing(body) : null
  if (!cost) {
    const e = (body as { error?: { code?: unknown; error_subcode?: unknown } } | null)?.error
    const num = (v: unknown) => typeof v === 'number' ? v : '-'
    deps.log(`meta error status=${res.status} code=${num(e?.code)} subcode=${num(e?.error_subcode)}`)
    return unavailable()
  }
  return json(200, { ...cost, fetched_at: new Date(now).toISOString() })
}
