import { serviceCaller } from '../_shared/caller-auth.mjs'
import { makeDb, type Db, type FetchFn } from '../_shared/whatsapp-db.ts'
import { readTemplate, type MetaCfg } from './gate.ts'
import { buildSendPayload, sendTemplate } from './meta.ts'
import { buildParams, MAX_TEMPLATE_ITEMS, templateName, type Job } from './template.ts'

export const JOB = 'eatery-order-send'
const SECRETS = ['WHATSAPP_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_WABA_ID'] as const

export interface Deps {
  env: (name: string) => string | undefined
  fetchFn: FetchFn
  log: (msg: string) => void
  sleep?: (ms: number) => Promise<void>
}

const json = (status: number, body: Record<string, unknown>) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

// Fail CLOSED (unlike _shared/data-jobs.mjs): anything but an explicit 'run' means do nothing. A missing job row makes the RPC raise,
// which is not 'run' either.
export async function switchIsOn(db: Db): Promise<boolean> {
  const r = await db.rpc('data_job_gate', { p_job: JOB, p_source: 'edge', p_run_ref: null })
  return r.ok && r.body === 'run'
}

// The send is already out when this runs: a lost record would let the sweep send the same order again, so try three times.
async function record(db: Db, deps: Deps, args: Record<string, unknown>): Promise<boolean> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)))
  for (let i = 0; i < 3; i++) {
    if (i > 0) await sleep(300 * i)
    const r = await db.rpc('eatery_order_send_result', args)
    if (r.ok) return true
  }
  deps.log(`send ${args.p_send_id}: result not recorded`)
  return false
}

export async function handleSend(req: Request, deps: Deps): Promise<Response> {
  const caller = await serviceCaller(req.headers.get('Authorization'), deps.env('SUPABASE_SERVICE_ROLE_KEY'))
  if (!caller) {
    deps.log('caller refused')
    return json(401, { ok: false, error: 'unauthorized' })
  }
  let sendId: unknown = null
  try { sendId = (await req.json())?.send_id } catch { /* handled below */ }
  if (typeof sendId !== 'number' || !Number.isSafeInteger(sendId) || sendId <= 0) return json(400, { ok: false, error: 'bad_request' })

  const url = deps.env('SUPABASE_URL'), key = deps.env('SUPABASE_SERVICE_ROLE_KEY')
  if (!url || !key) { deps.log('missing SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY'); return json(500, { ok: false, error: 'not_configured' }) }
  const db = makeDb({ url, key, fetchFn: deps.fetchFn })

  if (!(await switchIsOn(db))) return json(200, { ok: true, outcome: 'paused' })

  const claim = await db.rpc('eatery_order_send_claim', { p_send_id: sendId })
  if (!claim.ok) { deps.log(`send ${sendId}: claim failed http ${claim.status}`); return json(502, { ok: false, outcome: 'claim_error' }) }
  if (claim.body === null || typeof claim.body !== 'object') return json(200, { ok: true, outcome: 'nothing_to_do' })
  const job = claim.body as Job

  const fail = async (code: string, outcome: string) => {
    await record(db, deps, { p_send_id: sendId, p_state: 'failed', p_error_code: code, p_recipient_side: false })
    deps.log(`send ${sendId}: failed ${code}`)
    return json(200, { ok: true, outcome })
  }

  const missing = SECRETS.filter(s => !deps.env(s))
  if (missing.length) {
    for (const name of missing) deps.log(`missing secret: ${name}`)
    return fail('secret_missing', 'failed')
  }
  const cfg: MetaCfg = {
    token: deps.env('WHATSAPP_TOKEN')!, phoneNumberId: deps.env('WHATSAPP_PHONE_NUMBER_ID')!, wabaId: deps.env('WHATSAPP_WABA_ID')!,
    fetchFn: deps.fetchFn, log: m => deps.log(`send ${sendId}: ${m}`),
  }

  if (!Array.isArray(job.lines) || job.lines.length === 0) return fail('bad_job', 'failed')
  const n = Math.min(job.lines.length, MAX_TEMPLATE_ITEMS)
  const name = templateName(n)

  const gate = await readTemplate(cfg, name, n)
  if ('reason' in gate) {
    await db.rpc('eatery_order_template_refused', { p_send_id: sendId, p_reason: gate.reason, p_template: name })
    deps.log(`send ${sendId}: template refused ${name} ${gate.reason}`)
    return json(200, { ok: true, outcome: 'template_refused' })
  }

  const built = buildParams(job, gate.bodyText)
  if ('reason' in built) return fail(built.reason, 'failed')
  if (built.value.template !== name) return fail('bad_job', 'failed')

  const outcome = await sendTemplate(cfg, buildSendPayload(job.to, sendId, built.value, gate))
  const common = { p_send_id: sendId, p_template: name }
  if (outcome.kind === 'accepted') {
    await record(db, deps, { ...common, p_state: 'accepted', p_wamid: outcome.wamid })
    deps.log(`send ${sendId}: accepted`)
    return json(200, { ok: true, outcome: 'accepted' })
  }
  if (outcome.kind === 'unknown') {
    await record(db, deps, { ...common, p_state: 'unknown', p_error_code: outcome.code })
    deps.log(`send ${sendId}: unknown ${outcome.code}`)
    return json(200, { ok: true, outcome: 'unknown' })
  }
  await record(db, deps, { ...common, p_state: 'failed', p_error_code: outcome.code, p_recipient_side: outcome.recipientSide })
  deps.log(`send ${sendId}: failed ${outcome.code}${outcome.recipientSide ? ' recipient' : ''}`)
  return json(200, { ok: true, outcome: 'failed' })
}
