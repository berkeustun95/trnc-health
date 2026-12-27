// The template gate (Berke's condition): before EVERY send the template is read live from Meta, and nothing is sent unless it is
// exactly one 'tr' template that is APPROVED and UTILITY and has the shape we fill. Nothing is cached between requests.
// A refusal carries a short reason (letters, digits, underscore: it is stored as the send's error_code and shown to admins).
import type { FetchFn } from '../_shared/whatsapp-db.ts'
import { TEMPLATE_LANG } from './template.ts'

export const GRAPH_VERSION = 'v24.0'   // confirm at deploy: the current Graph version Meta supports for this app
export const GRAPH_BASE = 'https://graph.facebook.com'
const READ_TIMEOUT_MS = 8000

export interface Plan { bodyText: string; quickReplyIndex: number; urlIndex: number }
export type GateResult = ({ ok: true } & Plan) | { ok: false; reason: string }

const slug = (v: unknown) => String(v ?? 'none').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24) || 'none'
const refuse = (reason: string): GateResult => ({ ok: false, reason })

interface Component { type?: string; text?: string; format?: string; buttons?: { type?: string; url?: string }[] }

// payload = the parsed body of GET /{waba}/message_templates?name=…; n = how many item lines we fill.
export function judgeTemplate(payload: unknown, name: string, n: number): GateResult {
  const data = (payload as { data?: unknown } | null)?.data
  if (!Array.isArray(data)) return refuse('read_error')
  const found = data.filter(t => t && typeof t === 'object' && (t as { name?: unknown }).name === name && (t as { language?: unknown }).language === TEMPLATE_LANG)
  if (found.length === 0) return refuse('template_missing')
  if (found.length > 1) return refuse('template_ambiguous')
  const t = found[0] as { status?: unknown; category?: unknown; components?: unknown }
  if (t.status !== 'APPROVED') return refuse(`status_${slug(t.status)}`)
  if (t.category !== 'UTILITY') return refuse(`category_${slug(t.category)}`)
  const comps = Array.isArray(t.components) ? (t.components as Component[]) : []
  const body = comps.find(c => c?.type === 'BODY')
  if (!body || typeof body.text !== 'string') return refuse('shape_body')
  const vars = new Set([...body.text.matchAll(/\{\{(\d+)\}\}/g)].map(m => Number(m[1])))
  const want = n + 5
  if (vars.size !== want || [...Array(want)].some((_, i) => !vars.has(i + 1))) return refuse('shape_body')
  const header = comps.find(c => c?.type === 'HEADER')
  if (header && (header.format !== 'TEXT' || /\{\{/.test(header.text ?? ''))) return refuse('shape_header')
  const btnComp = comps.find(c => c?.type === 'BUTTONS')
  const buttons = Array.isArray(btnComp?.buttons) ? btnComp!.buttons! : []
  if (buttons.length !== 2) return refuse('shape_buttons')
  const quickReplyIndex = buttons.findIndex(b => b?.type === 'QUICK_REPLY')
  const urlIndex = buttons.findIndex(b => b?.type === 'URL')
  if (quickReplyIndex < 0 || urlIndex < 0 || quickReplyIndex === urlIndex || !/\{\{1\}\}/.test(buttons[urlIndex].url ?? '')) return refuse('shape_buttons')
  return { ok: true, bodyText: body.text, quickReplyIndex, urlIndex }
}

export interface MetaCfg { token: string; phoneNumberId: string; wabaId: string; fetchFn: FetchFn; log: (m: string) => void }

export async function readTemplate(cfg: MetaCfg, name: string, n: number): Promise<GateResult> {
  const url = `${GRAPH_BASE}/${GRAPH_VERSION}/${encodeURIComponent(cfg.wabaId)}/message_templates?name=${encodeURIComponent(name)}&fields=name,status,category,language,components&limit=25`
  try {
    const res = await cfg.fetchFn(url, { headers: { Authorization: `Bearer ${cfg.token}` }, signal: AbortSignal.timeout(READ_TIMEOUT_MS) })
    let body: unknown = null
    try { body = await res.json() } catch { /* not JSON */ }
    if (!res.ok) {
      const code = (body as { error?: { code?: unknown } } | null)?.error?.code
      cfg.log(`template read failed: http ${res.status}${Number.isSafeInteger(code) ? ` meta ${code}` : ''}`)
      return refuse('read_error')
    }
    return judgeTemplate(body, name, n)
  } catch {
    cfg.log('template read failed: no answer')
    return refuse('read_error')
  }
}
