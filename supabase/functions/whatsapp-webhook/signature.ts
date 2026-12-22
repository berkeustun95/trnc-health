// Meta signs every webhook POST: X-Hub-Signature-256 = "sha256=" + hex(HMAC-SHA256(RAW request bytes, app secret)).
// The check runs on the raw bytes BEFORE anything is parsed. Comparison is constant-time (WebCrypto verify), and a header that
// is not exactly "sha256=" + 64 hex digits is refused without computing anything.
const enc = new TextEncoder()
const HEADER_RE = /^sha256=([0-9a-fA-F]{64})$/

function hexBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return out
}

export async function verifySignature(raw: Uint8Array, header: string | null, appSecret: string): Promise<boolean> {
  if (!appSecret || !header) return false
  const m = HEADER_RE.exec(header)
  if (!m) return false
  const key = await crypto.subtle.importKey('raw', enc.encode(appSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify'])
  return await crypto.subtle.verify('HMAC', key, hexBytes(m[1]) as BufferSource, raw as BufferSource)
}

// Test helper and nothing else: what Meta would send for these bytes.
export async function signatureHeader(raw: Uint8Array, appSecret: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(appSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, raw as BufferSource))
  return 'sha256=' + [...sig].map(b => b.toString(16).padStart(2, '0')).join('')
}

// Constant-time string equality over SHA-256 digests (the verify-token check); different lengths cost the same.
export async function sameSecret(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([a, b].map(async s => new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)))))
  let diff = 0
  for (let i = 0; i < 32; i++) diff |= x[i] ^ y[i]
  return diff === 0
}
