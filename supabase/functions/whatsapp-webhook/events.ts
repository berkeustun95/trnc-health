// What a WhatsApp webhook POST body is allowed to cause. Pure: the body in, a short list of actions out. Anything not named here
// (text, media, reactions, strangers, other phone numbers, malformed entries) becomes a COUNT by message type and nothing else:
// no sender, no text, no id leaves this file for a log or the database.
import { WAMID_RE } from '../_shared/whatsapp-db.ts'

export interface StatusEvent { sendId: number | null; wamid: string | null; state: 'sent' | 'delivered' | 'read' | 'failed'; errorCode: string | null }
export interface ButtonEvent { sendId: number | null; wamid: string | null; from: string }
export interface Parsed {
  statuses: StatusEvent[]
  buttons: ButtonEvent[]
  dropped: Record<string, number>   // message type -> count (whitelisted type names only)
  foreign: number                   // changes for another phone number id, or without one
}

const STATES = new Set(['sent', 'delivered', 'read', 'failed'])
const KNOWN_TYPES = new Set(['text', 'image', 'audio', 'video', 'document', 'sticker', 'location', 'contacts', 'interactive', 'reaction', 'order', 'system', 'unsupported', 'button'])
const SEND_ID = /^\d{1,15}$/
const PAYLOAD = /^s:(\d{1,15})$/
const FROM = /^\d{6,20}$/
export const MAX_EVENTS = 200

const obj = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null)
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

export function parseWebhook(body: unknown, phoneNumberId: string): Parsed {
  const out: Parsed = { statuses: [], buttons: [], dropped: {}, foreign: 0 }
  const drop = (type: unknown) => { const t = typeof type === 'string' && KNOWN_TYPES.has(type) ? type : 'other'; out.dropped[t] = (out.dropped[t] ?? 0) + 1 }
  for (const entry of arr(obj(body)?.entry)) {
    for (const change of arr(obj(entry)?.changes)) {
      const value = obj(obj(change)?.value)
      if (!value) continue
      if (obj(value.metadata)?.phone_number_id !== phoneNumberId || phoneNumberId === '') { out.foreign++; continue }
      for (const s of arr(value.statuses)) {
        const st = obj(s)
        if (!st || typeof st.status !== 'string' || !STATES.has(st.status)) continue
        const cb = typeof st.biz_opaque_callback_data === 'string' && SEND_ID.test(st.biz_opaque_callback_data) ? Number(st.biz_opaque_callback_data) : null
        const wamid = typeof st.id === 'string' && WAMID_RE.test(st.id) ? st.id : null
        if (cb === null && wamid === null) continue
        const code = obj(arr(st.errors)[0])?.code
        const errorCode = st.status === 'failed' ? (typeof code === 'number' && Number.isSafeInteger(code) && code >= 0 ? String(code) : 'unknown') : null
        out.statuses.push({ sendId: cb, wamid, state: st.status as StatusEvent['state'], errorCode })
      }
      for (const m of arr(value.messages)) {
        const msg = obj(m)
        if (!msg) { drop(null); continue }
        if (msg.type !== 'button') { drop(msg.type); continue }
        const payload = obj(msg.button)?.payload
        const fromPayload = typeof payload === 'string' ? PAYLOAD.exec(payload) : null
        const ctx = obj(msg.context)?.id
        const wamid = typeof ctx === 'string' && WAMID_RE.test(ctx) ? ctx : null
        const from = typeof msg.from === 'string' && FROM.test(msg.from) ? msg.from : null
        const sendId = fromPayload ? Number(fromPayload[1]) : null
        if (from === null || (sendId === null && wamid === null)) { drop('button'); continue }
        out.buttons.push({ sendId, wamid: sendId === null ? wamid : null, from })
      }
    }
  }
  out.statuses.length = Math.min(out.statuses.length, MAX_EVENTS)
  out.buttons.length = Math.min(out.buttons.length, MAX_EVENTS)
  return out
}
