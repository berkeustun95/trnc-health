import { makeDb, WAMID_RE, type Db, type FetchFn } from '../_shared/whatsapp-db.ts'
import { classifyMetaError } from '../_shared/whatsapp-errors.ts'
import { parseWebhook } from './events.ts'
import { sameSecret, verifySignature } from './signature.ts'

const MAX_BODY = 2_000_000
const CHALLENGE = /^[A-Za-z0-9_-]{1,100}$/

export interface Deps {
  env: (name: string) => string | undefined
  fetchFn: FetchFn
  log: (msg: string) => void
}

const text = (status: number, body: string) => new Response(body, { status, headers: { 'Content-Type': 'text/plain' } })

export async function handleWebhook(req: Request, deps: Deps): Promise<Response> {
  if (req.method === 'GET') return await verifyRequest(req, deps)
  if (req.method !== 'POST') return text(405, 'method not allowed')

  const appSecret = deps.env('WHATSAPP_APP_SECRET')
  if (!appSecret) { deps.log('missing secret: WHATSAPP_APP_SECRET'); return text(500, 'not configured') }
  const raw = new Uint8Array(await req.arrayBuffer())
  if (raw.length > MAX_BODY) return text(413, 'too large')
  if (!(await verifySignature(raw, req.headers.get('X-Hub-Signature-256'), appSecret))) {
    deps.log('signature refused')
    return text(401, 'unauthorized')
  }

  const phoneId = deps.env('WHATSAPP_PHONE_NUMBER_ID'), url = deps.env('SUPABASE_URL'), key = deps.env('SUPABASE_SERVICE_ROLE_KEY')
  if (!phoneId || !url || !key) {
    for (const [n, v] of [['WHATSAPP_PHONE_NUMBER_ID', phoneId], ['SUPABASE_URL', url], ['SUPABASE_SERVICE_ROLE_KEY', key]]) if (!v) deps.log(`missing secret: ${n}`)
    return text(500, 'not configured')
  }
  let body: unknown
  try { body = JSON.parse(new TextDecoder().decode(raw)) } catch { deps.log('signed body is not JSON'); return text(200, 'ok') }

  const ev = parseWebhook(body, phoneId)
  const db = makeDb({ url, key, fetchFn: deps.fetchFn })
  let applied = 0, unknownSend = 0, confirmed = 0, ignored = 0, rpcErrors = 0
  for (const s of ev.statuses) {
    const sendId = s.sendId ?? (s.wamid ? await db.sendIdByWamid(s.wamid) : null)
    if (sendId === 'error') { rpcErrors++; continue }
    if (sendId === null) { unknownSend++; continue }
    const failed = s.state === 'failed'
    const verdict = failed ? classifyMetaError(null, s.errorCode) : null
    const r = await db.rpc('eatery_order_send_result', {
      p_send_id: sendId, p_state: s.state, p_error_code: verdict?.errorCode ?? null, p_recipient_side: verdict?.recipientSide ?? false,
      p_wamid: s.wamid !== null && WAMID_RE.test(s.wamid) ? s.wamid : null,
    })
    if (r.ok) applied++; else rpcErrors++
  }
  for (const b of ev.buttons) {
    const r = await db.rpc('eatery_order_confirm', b.sendId !== null ? { p_send_id: b.sendId, p_sender: b.from } : { p_wamid: b.wamid, p_sender: b.from })
    if (!r.ok) rpcErrors++
    else if ((r.body as { status?: unknown } | null)?.status === 'ok') confirmed++
    else ignored++
  }
  const dropped = Object.entries(ev.dropped).map(([t, c]) => `${t}:${c}`).join(',')
  deps.log(`statuses=${ev.statuses.length} applied=${applied} unknown_send=${unknownSend} buttons=${ev.buttons.length} confirmed=${confirmed} ignored=${ignored} dropped=${dropped || 'none'} foreign=${ev.foreign} rpc_errors=${rpcErrors}`)
  // A failed database call means Meta must redeliver the whole payload. Replays are harmless: eatery_order_send_result is forward-only
  // and terminal states never move; eatery_order_confirm moves the order and pushes once (20261321, covered by the SQL harness).
  return rpcErrors > 0 ? text(503, 'retry') : text(200, 'ok')
}

async function verifyRequest(req: Request, deps: Deps): Promise<Response> {
  const expected = deps.env('WHATSAPP_VERIFY_TOKEN')
  if (!expected) { deps.log('missing secret: WHATSAPP_VERIFY_TOKEN'); return text(500, 'not configured') }
  const q = new URL(req.url).searchParams
  const challenge = q.get('hub.challenge') ?? ''
  const ok = q.get('hub.mode') === 'subscribe' && await sameSecret(q.get('hub.verify_token') ?? '', expected)
  if (!ok) { deps.log('verification refused'); return text(403, 'forbidden') }
  if (!CHALLENGE.test(challenge)) return text(400, 'bad challenge')
  return text(200, challenge)
}
