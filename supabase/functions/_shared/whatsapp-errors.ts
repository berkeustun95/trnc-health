// What a WhatsApp Cloud API error code means for an automatic order, in ONE table (used by eatery-order-send for a send
// that Meta refused and by whatsapp-webhook for a "failed" delivery status).
//   recipient: the restaurant's number cannot receive this message. Counts toward the 3-in-a-row that switches the restaurant's
//              automatic orders off (eatery_order_send_result p_recipient_side = true).
//   ours:      our token, account, quota, template or request. Never counts against the restaurant.
//   retry:     Meta says "something went wrong on our side": the send's outcome is not known, so it is recorded 'unknown' and the
//              database resends once after 90 seconds with the same code.
// sure=true: the code and its meaning are in Meta's published error-code list (re-read 2026-12-22). sure=false: inferred from the code's family or from the order brief; confirm against
// developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes at deploy time.
// An unknown code is 'ours' (never switches a restaurant off by mistake).
export type CodeKind = 'recipient' | 'ours' | 'retry'
export interface CodeInfo { kind: CodeKind; sure: boolean; meaning: string }

export const META_CODES: Readonly<Record<string, CodeInfo>> = {
  // recipient side
  '130403': { kind: 'ours', sure: true, meaning: 'this business has blocked the recipient on WhatsApp (do not retry)' },
  '131026': { kind: 'recipient', sure: true, meaning: 'message undeliverable (not on WhatsApp, old app, or terms not accepted)' },
  '131021': { kind: 'recipient', sure: true, meaning: 'recipient is the sender number (a wrong recipient number)' },
  '131030': { kind: 'recipient', sure: true, meaning: 'recipient not in the allowed list (test-mode number list)' },
  '131047': { kind: 'recipient', sure: true, meaning: 're-engagement: more than 24 h since the recipient last wrote (should not happen for a template)' },
  '131049': { kind: 'recipient', sure: true, meaning: 'Meta chose not to deliver to this recipient (ecosystem engagement)' },
  '131050': { kind: 'recipient', sure: true, meaning: 'recipient opted out of this kind of message' },
  '130472': { kind: 'recipient', sure: true, meaning: "recipient's number is part of a Meta experiment" },
  // Meta-side transient: outcome unknown, resend once
  '1': { kind: 'retry', sure: true, meaning: 'unknown API error' },
  '2': { kind: 'retry', sure: true, meaning: 'API service temporarily unavailable' },
  '131000': { kind: 'retry', sure: true, meaning: 'something went wrong' },
  '131016': { kind: 'retry', sure: true, meaning: 'service temporarily unavailable' },
  // ours: auth, permission, account, quota, rate
  '190': { kind: 'ours', sure: true, meaning: 'access token expired or invalid' },
  '10': { kind: 'ours', sure: true, meaning: 'permission denied' },
  '100': { kind: 'ours', sure: true, meaning: 'invalid parameter (request shape)' },
  '4': { kind: 'ours', sure: true, meaning: 'API too many calls' },
  '17': { kind: 'ours', sure: true, meaning: 'API user too many calls' },
  '32': { kind: 'ours', sure: false, meaning: 'page-level throttle' },
  '613': { kind: 'ours', sure: false, meaning: 'calls to this API exceed the rate limit' },
  '368': { kind: 'ours', sure: true, meaning: 'temporarily blocked for policy violations' },
  '80007': { kind: 'ours', sure: true, meaning: 'WhatsApp Business Account rate limit reached' },
  '130429': { kind: 'ours', sure: true, meaning: 'Cloud API throughput limit reached' },
  '131005': { kind: 'ours', sure: true, meaning: 'access denied' },
  '131008': { kind: 'ours', sure: true, meaning: 'required parameter missing' },
  '131009': { kind: 'ours', sure: true, meaning: 'parameter value invalid' },
  '131031': { kind: 'ours', sure: true, meaning: 'business account locked' },
  '131042': { kind: 'ours', sure: true, meaning: 'business eligibility: payment issue' },
  '131045': { kind: 'ours', sure: true, meaning: 'sender number not registered' },
  '131048': { kind: 'ours', sure: true, meaning: 'spam rate limit hit (sender quality)' },
  '131051': { kind: 'ours', sure: true, meaning: 'unsupported message type' },
  '131056': { kind: 'ours', sure: true, meaning: 'pair rate limit: too many messages from this number to this recipient' },
  '131057': { kind: 'ours', sure: true, meaning: 'account in maintenance mode' },
  // ours: template (132xxx family; the three below are the ones read from the docs, the rest of the family is covered by the range rule)
  '132000': { kind: 'ours', sure: true, meaning: 'template parameter count does not match' },
  '132001': { kind: 'ours', sure: true, meaning: 'template does not exist in this language' },
  '132005': { kind: 'ours', sure: true, meaning: 'translated text too long' },
  '132007': { kind: 'ours', sure: true, meaning: 'template format character policy violated' },
  '132012': { kind: 'ours', sure: true, meaning: 'template parameter format does not match' },
  '132015': { kind: 'ours', sure: true, meaning: 'template is paused' },
  '132016': { kind: 'ours', sure: true, meaning: 'template is disabled' },
}

export interface MetaVerdict {
  result: 'failed' | 'unknown'
  recipientSide: boolean
  errorCode: string
}

const SAFE_CODE = /^[A-Za-z0-9_.:-]{1,40}$/

// httpStatus: the HTTP status of the Graph answer, or null for a webhook status (no HTTP request of ours).
// code: error.code of the Meta error body (a number or a numeric string), or anything else when there is none.
export function classifyMetaError(httpStatus: number | null, code: unknown): MetaVerdict {
  const n = typeof code === 'number' ? code : typeof code === 'string' && /^\d{1,9}$/.test(code) ? Number(code) : NaN
  const key = Number.isSafeInteger(n) && n >= 0 ? String(n) : null
  const errorCode = key ?? (httpStatus !== null && httpStatus > 0 ? `http_${httpStatus}` : 'unknown')
  const safe = SAFE_CODE.test(errorCode) ? errorCode : 'unknown'
  const info = key !== null ? META_CODES[key] : undefined
  if (info?.kind === 'recipient') return { result: 'failed', recipientSide: true, errorCode: safe }
  if (info?.kind === 'retry') return { result: 'unknown', recipientSide: false, errorCode: safe }
  if (info === undefined && httpStatus !== null && httpStatus >= 500) return { result: 'unknown', recipientSide: false, errorCode: safe }
  return { result: 'failed', recipientSide: false, errorCode: safe }
}
