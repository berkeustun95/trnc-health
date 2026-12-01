// Pure logic of duty-push-receipts: no remote imports, so `deno test` runs offline.
//
// A receipt `ok` means Expo handed the message to FCM/APNs. It does NOT mean the phone showed it.
// Ticket ids are secrets (an error receipt's message/details can embed a push token): nothing here
// returns, logs or stores anything from a receipt except a status and a sanitized error kind.

export const RECEIPTS_URL = 'https://exp.host/--/api/v2/push/getReceipts'
export const CHUNK = 1000
export const MAX_ERROR_KINDS = 20
export const CALL_TIMEOUT_MS = 10_000

const KIND_RE = /^[A-Za-z0-9_]{1,64}$/

export type Tally = { tickets: number; ok: number; errors: number; missing: number; kinds: Record<string, number> }

export function errorKind(k: unknown): string {
  return typeof k === 'string' && KIND_RE.test(k) ? k : 'other'
}

export function chunk<T>(xs: T[], n = CHUNK): T[][] {
  const out: T[][] = []
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n))
  return out
}

// Counts per ticket id of `ids` (never per key of the answer), so ok + errors + missing = ids.length,
// the identity the table CHECK enforces. A status that is neither ok nor error counts as an 'other' error.
export function addReceipts(t: Tally, ids: string[], data: unknown): void {
  const d = data as Record<string, { status?: unknown; details?: { error?: unknown } } | null | undefined>
  for (const id of ids) {
    t.tickets++
    const r = Object.prototype.hasOwnProperty.call(d, id) ? d[id] : undefined
    if (r == null || typeof r !== 'object') { t.missing++; continue }
    if (r.status === 'ok') { t.ok++; continue }
    t.errors++
    const k = r.status === 'error' ? errorKind(r.details?.error) : 'other'
    t.kinds[k] = (t.kinds[k] ?? 0) + 1
  }
}

// At most MAX_ERROR_KINDS distinct keys: the rest fold into 'other' (foldKinds alone caps it at 20; no table CHECK does).
export function foldKinds(kinds: Record<string, number>): Record<string, number> {
  let other = kinds.other ?? 0
  const named = Object.entries(kinds).filter(([k]) => k !== 'other')
    .sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1))
  const keep = named.length + (other > 0 ? 1 : 0) > MAX_ERROR_KINDS ? MAX_ERROR_KINDS - 1 : named.length
  const out: Record<string, number> = {}
  named.forEach(([k, n], i) => { if (i < keep) out[k] = n; else other += n })
  if (other > 0) out.other = other
  return out
}

export type Fetch = (url: string, init: RequestInit) => Promise<Response>

// null = this row could not be read completely (any chunk failed, non-200, malformed): the caller writes nothing for it.
export async function checkRow(
  ids: string[],
  fetchImpl: Fetch,
  deadlineMs: number,
  now: () => number = Date.now,
): Promise<Tally | null> {
  const t: Tally = { tickets: 0, ok: 0, errors: 0, missing: 0, kinds: {} }
  for (const part of chunk(ids)) {
    const left = deadlineMs - now()
    if (left <= 0) return null
    try {
      const res = await fetchImpl(RECEIPTS_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ ids: part }),
        signal: AbortSignal.timeout(Math.min(CALL_TIMEOUT_MS, left)),
      })
      if (!res.ok) return null
      const body = await res.json()
      const data = body?.data
      if (data === null || typeof data !== 'object' || Array.isArray(data)) return null
      addReceipts(t, part, data)
    } catch {
      return null
    }
  }
  t.kinds = foldKinds(t.kinds)
  return t
}
