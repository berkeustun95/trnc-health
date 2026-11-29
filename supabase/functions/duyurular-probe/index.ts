// duyurular-probe — TEMPORARY (Berke's go, 2026-11-29). Removed by its own removal PR once the test ends.
// Do the Duyurular sites that answer some GitHub runners with a "Bir dakika lütfen…" bot-check page
// give Supabase's egress the real feeds? One GET per site per call, ADA's fetcher User-Agent, a pause
// between sites. The raw answers go back to the caller (the Mac), which judges them with the real
// parsers (scripts/duyurular/lib/parsers.mjs); nothing is stored.
//
// Not an open proxy: the URLs are fixed below and the only input is `r` (0/1: which Gazimağusa feed).
// Gate: header x-probe-key, whose sha256 must equal the secret PROBE_KEY_SHA256 (only the hash is on the
// server). verify_jwt is false because every guest session holds a JWT, so it would gate nothing here.
// Logs: no body, no IP, no key — errors log a short code only.
const UA = 'ADA-Duyurular/1.0 (+https://getadaapp.com/support)'
const SITES: [string, string[]][] = [
  ['euburs', ['https://www.euburs.eu/announcements']],
  ['gazimagusa', ['https://www.gazimagusabelediyesi.org/kat/ihaleler/feed/', 'https://www.gazimagusabelediyesi.org/kat/duyurular/feed/']],
  ['adakent', ['https://adakent.edu.tr/category/duyurular/feed/']],
  ['degirmenlik-ihaleler', ['https://www.degirmenlikakincilar.org/ihaleler/']],
]
const MAX_BODY = 400_000
const GAP_MS = 8_000

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('')
function sameText(a: string, b: string) {
  if (a.length !== b.length) return false
  let d = 0
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return d === 0
}

Deno.serve(async req => {
  const want = Deno.env.get('PROBE_KEY_SHA256') ?? ''
  const key = req.headers.get('x-probe-key') ?? ''
  const got = hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)))
  if (!/^[0-9a-f]{64}$/.test(want) || !key || !sameText(got, want)) return new Response('forbidden', { status: 403 })

  const r = new URL(req.url).searchParams.get('r') === '1' ? 1 : 0
  const out: Record<string, unknown> = {}
  let ip: string | null = null
  try { ip = (await (await fetch('https://api.ipify.org', { signal: AbortSignal.timeout(5_000) })).text()).trim().slice(0, 64) } catch { /* optional */ }
  for (const [i, [k, urls]] of SITES.entries()) {
    const url = urls[r % urls.length]
    try {
      const res = await fetch(url, { headers: { 'user-agent': UA, accept: '*/*' }, redirect: 'follow', signal: AbortSignal.timeout(20_000) })
      const text = (await res.text()).slice(0, MAX_BODY)
      out[k] = { url, status: res.status, final_url: res.url, contentType: res.headers.get('content-type') ?? '', text }
    } catch (e) {
      const code = String((e as { name?: string })?.name ?? 'error').slice(0, 60)
      console.error(`duyurular-probe ${k}: ${code}`)
      out[k] = { url, error: `${code}: ${String((e as Error)?.message ?? '').slice(0, 160)}` }
    }
    if (i < SITES.length - 1) await new Promise(res => setTimeout(res, GAP_MS))   // worst case ~5 + 4×20 + 3×8 = 109 s < 150 s limit
  }
  return new Response(JSON.stringify({ at: new Date().toISOString(), ip, region: Deno.env.get('SB_REGION') ?? null, results: out }),
    { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })
})
