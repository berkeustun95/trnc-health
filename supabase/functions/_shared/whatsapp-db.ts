// The service-role database calls of the two WhatsApp order functions, over PostgREST with an injected fetch.
// Never logs a body, a URL or a key: callers get { ok, status, body } and decide what to print (ids, states and codes only).
export type FetchFn = typeof fetch
export interface Db {
  rpc(fn: string, args: Record<string, unknown>): Promise<{ ok: boolean; status: number; body: unknown }>
  // 'error' = the lookup itself failed (network error, 5xx, 401, 403, 408 or 429: a bad key, a lock-out or a throttle is ours to retry): not the same as null (no such send), so a caller can ask for a retry. Any other 4xx counts as not found: a malformed lookup must never loop Meta's redelivery.
  sendIdByWamid(wamid: string): Promise<number | null | 'error'>
}

export const WAMID_RE = /^[A-Za-z0-9._=+/-]{1,200}$/
const TIMEOUT_MS = 10_000

export function makeDb(cfg: { url: string; key: string; fetchFn: FetchFn }): Db {
  const base = cfg.url.replace(/\/+$/, '')
  const headers = { apikey: cfg.key, Authorization: `Bearer ${cfg.key}` }
  return {
    async rpc(fn, args) {
      try {
        const res = await cfg.fetchFn(`${base}/rest/v1/rpc/${fn}`, {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify(args),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        })
        let body: unknown = null
        try { body = await res.json() } catch { /* no body */ }
        return { ok: res.ok, status: res.status, body }
      } catch {
        return { ok: false, status: 0, body: null }
      }
    },
    async sendIdByWamid(wamid) {
      if (!WAMID_RE.test(wamid)) return null
      // PostgREST needs a double-quoted value inside or=(...) when it holds '.', ',' or similar; WAMID_RE already excludes '"' and '\\'.
      const v = encodeURIComponent(`"${wamid}"`)
      try {
        const res = await cfg.fetchFn(`${base}/rest/v1/eatery_order_sends?select=id&or=(wamid.eq.${v},wamid_first.eq.${v})&limit=1`, {
          headers, signal: AbortSignal.timeout(TIMEOUT_MS),
        })
        if (res.status >= 500 || [401, 403, 408, 429].includes(res.status)) return 'error'
        if (!res.ok) return null
        const rows = await res.json()
        const id = Array.isArray(rows) && rows.length === 1 ? rows[0]?.id : null
        return Number.isSafeInteger(id) && id > 0 ? id : null
      } catch {
        return 'error'
      }
    },
  }
}
