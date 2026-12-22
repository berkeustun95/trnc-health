// POST /{phone-number-id}/messages for one template send, and what its answer means for the send ledger.
import { classifyMetaError } from '../_shared/whatsapp-errors.ts'
import { WAMID_RE } from '../_shared/whatsapp-db.ts'
import { GRAPH_BASE, GRAPH_VERSION, type MetaCfg, type Plan } from './gate.ts'
import { TEMPLATE_LANG, type Built } from './template.ts'

const SEND_TIMEOUT_MS = 20_000

export type SendOutcome =
  | { kind: 'accepted'; wamid: string | null }
  | { kind: 'unknown'; code: string }
  | { kind: 'failed'; code: string; recipientSide: boolean }

export function buildSendPayload(to: string, sendId: number, built: Built, plan: Plan) {
  return {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: to.replace(/\D/g, ''),
    type: 'template',
    template: {
      name: built.template,
      language: { code: TEMPLATE_LANG },
      components: [
        { type: 'body', parameters: built.params.map(text => ({ type: 'text', text })) },
        { type: 'button', sub_type: 'quick_reply', index: String(plan.quickReplyIndex), parameters: [{ type: 'payload', payload: built.payload }] },
        { type: 'button', sub_type: 'url', index: String(plan.urlIndex), parameters: [{ type: 'text', text: built.code }] },
      ],
    },
    biz_opaque_callback_data: String(sendId),
  }
}

// Timeout, no answer, an HTTP 5xx, or a 2xx without a message id = 'unknown' (the database resends once after 90 s with the same code).
export async function sendTemplate(cfg: MetaCfg, payload: unknown): Promise<SendOutcome> {
  let res: Response
  try {
    res = await cfg.fetchFn(`${GRAPH_BASE}/${GRAPH_VERSION}/${encodeURIComponent(cfg.phoneNumberId)}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    })
  } catch {
    return { kind: 'unknown', code: 'no_answer' }
  }
  let body: unknown = null
  try { body = await res.json() } catch { /* not JSON */ }
  if (res.ok) {
    const id = (body as { messages?: { id?: unknown }[] } | null)?.messages?.[0]?.id
    if (typeof id !== 'string' || id === '') return { kind: 'unknown', code: 'no_id' }
    return { kind: 'accepted', wamid: WAMID_RE.test(id) ? id : null }
  }
  const v = classifyMetaError(res.status, (body as { error?: { code?: unknown } } | null)?.error?.code)
  return v.result === 'unknown' ? { kind: 'unknown', code: v.errorCode } : { kind: 'failed', code: v.errorCode, recipientSide: v.recipientSide }
}
