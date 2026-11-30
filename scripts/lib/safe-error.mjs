// What a health check may print about a failed request: a status or a short fixed code, never
// Supabase's reply text and never e.message from fetch or JSON.parse (they can echo the body, the URL
// or a header). A message this repo wrote itself is marked `safe` and printed as is.
export class SafeError extends Error {
  constructor(message) { super(message); this.safe = true }
}

export function safeErr(e) {
  if (e?.safe) return e.message
  if (e instanceof SyntaxError) return 'unreadable body: not JSON'
  const c = e?.cause?.code
  if (c || e?.message === 'fetch failed') return `network error: ${/^[A-Z0-9_]{2,40}$/.test(c || '') ? c : 'fetch failed'}`
  return e?.name || 'Error'
}
