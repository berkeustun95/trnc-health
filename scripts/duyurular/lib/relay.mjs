// Duyurular Hermes relay, runner side (slice B). Node built-ins only.
// Hermes (ops/hermes/duyurular-relay/relay.mjs) is a CONNECT tunnel: the runner opens a pinned TLS 1.3 connection to it,
// sends `CONNECT <host>:443`, and on 200 runs the SITE's TLS over that socket with the default CA store, so certificate
// verification is unchanged and stays in Actions. Hermes never sees a path, header or body.
//
// ⚠ THE REPO AND ITS ACTION LOGS ARE PUBLIC. A relay failure is reduced HERE to one code from CODES; nothing else about it
//   (message, address, port, URL, relay text) is ever returned, logged, put in r.errors or written to the report.
//
// A failed relay attempt never fails a source: http.mjs retries the same request DIRECT, in the same queue slot.

import tls from 'node:tls'
import net from 'node:net'
import https from 'node:https'
import zlib from 'node:zlib'
import { X509Certificate } from 'node:crypto'
import { readFileSync } from 'node:fs'

export const RELAY_HOSTS = Object.freeze(JSON.parse(readFileSync(new URL('../../../ops/hermes/duyurular-relay/allowed-hosts.json', import.meta.url), 'utf8')))
export const CODES = Object.freeze(['unreachable', 'timeout', 'auth', 'refused', 'tls', 'challenge', 'status', 'redirect', 'config'])
// A transport failure says the relay itself is not usable: every host goes direct for the rest of the run.
export const TRANSPORT_CODES = Object.freeze(['unreachable', 'timeout', 'auth', 'config'])
export const LIMITS = Object.freeze({ connectMs: 5_000, totalMs: 15_000, maxRedirects: 5 })
export const ROUTES = Object.freeze(['direct', 'relay-dry', 'relay'])

export class RelayError extends Error {
  constructor(code) { super(code); this.relayCode = code }
}
const codeOf = e => (e instanceof RelayError && CODES.includes(e.relayCode) ? e.relayCode : null)

// ─── configuration ──────────────────────────────────────────────────────────
export function parseRelayConfig(env) {
  let u
  try { u = new URL(String(env.DUYURULAR_RELAY_URL || '')) } catch { return null }
  if (u.protocol !== 'https:' || u.pathname !== '/' || u.search !== '' || u.hash !== '' || u.username !== '' || u.password !== '' || !u.hostname) return null
  const key = String(env.DUYURULAR_RELAY_KEY || '')
  if (!key || /\s/.test(key)) return null
  const ca = String(env.DUYURULAR_RELAY_CA || '')
  try { new X509Certificate(ca) } catch { return null }
  return { host: u.hostname.replace(/^\[|\]$/g, ''), port: u.port ? Number(u.port) : 443, key, ca }
}

// DUYURULAR_ROUTE: unset/direct = today. relay-dry = relay only on a run that does not write. relay = every run.
// Anything else, or a relay value without a usable URL/KEY/CA, runs DIRECT and records reason `config`.
export function resolveRoute(env, { write = false } = {}) {
  const raw = env.DUYURULAR_ROUTE ?? ''
  if (raw === '' || raw === 'direct') return { name: 'direct', active: false, configError: false, config: null }
  if (raw !== 'relay' && raw !== 'relay-dry') return { name: 'invalid', active: false, configError: true, config: null }
  if (raw === 'relay-dry' && write) return { name: raw, active: false, configError: false, config: null }
  const config = parseRelayConfig(env)
  return config ? { name: raw, active: true, configError: false, config } : { name: raw, active: false, configError: true, config: null }
}

// ─── what counts as a good relay answer ─────────────────────────────────────
const CHALLENGE_TITLE = /Bir dakika l[uü]tfen/i
const titleOf = text => (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(text.slice(0, 16384)) || [])[1] || ''

// null = accepted; else the closed code. `validate` is the caller's parser check (listings only), may be async.
export async function acceptRelay(res, { kind = 'listing', validate } = {}) {
  const s = res.status
  if (!(s === 200 || s === 304 || (kind === 'robots' && (s === 404 || s === 410)))) return 'status'
  if (s !== 200) return null
  if (kind === 'robots') return /<html|<!doctype/i.test(res.text.slice(0, 512)) ? 'challenge' : null
  if (kind === 'pdf') return res.isPdf ? null : 'challenge'
  if (!res.isPdf && CHALLENGE_TITLE.test(titleOf(res.text))) return 'challenge'
  if (kind === 'listing' && validate) {
    try { if (!(await validate(res))) return 'challenge' } catch { return 'challenge' }
  }
  return null
}

// ─── the route: counters, breakers, one attempt ─────────────────────────────
export function createRelayRoute(resolution, { transport = relayTransport, limits = {}, hosts = RELAY_HOSTS } = {}) {
  const L = { ...LIMITS, ...limits }
  const hostSet = new Set(hosts)
  const failedHosts = new Set()
  let allDown = false
  const totals = { ok: 0, fallback: 0, reasons: {} }
  const tags = new Map()
  const tagOf = tag => { if (!tags.has(tag)) tags.set(tag, { ok: 0, fallback: 0, reasons: {} }); return tags.get(tag) }
  const reasons = (o, code) => { o.reasons[code] = (o.reasons[code] || 0) + 1 }
  const calls = { wants: 0, attempts: 0 }
  if (resolution.configError) reasons(totals, 'config')

  const route = {
    name: resolution.name,
    active: resolution.active,
    configError: resolution.configError,
    calls,
    hasHost: host => hostSet.has(host),
    wants(host) {
      calls.wants++
      return resolution.active && !allDown && hostSet.has(host) && !failedHosts.has(host)
    },
    async attempt(url, headers, cap, { kind = 'listing', validate, tag = '-', build }) {
      calls.attempts++
      const host = new URL(url).host
      let code = null, res = null
      try {
        const raw = await transport(url, headers, cap, { config: resolution.config, limits: L })
        try {
          res = build(raw)
          code = await acceptRelay(res, { kind, validate })
        } catch { code = 'status' }
      } catch (e) { code = codeOf(e) || 'unreachable' }
      const t = tagOf(tag)
      if (!code) { totals.ok++; t.ok++; res.route = 'relay'; return { res } }
      totals.fallback++; t.fallback++; reasons(totals, code); reasons(t, code)
      failedHosts.add(host)
      if (TRANSPORT_CODES.includes(code)) allDown = true
      return { code }
    },
    tagStats: tag => tags.get(tag) || { ok: 0, fallback: 0, reasons: {} },
    summary: () => ({ route: resolution.name, active: resolution.active, ok: totals.ok, fallback: totals.fallback, reasons: { ...totals.reasons } }),
  }
  return route
}

export const reasonsText = r => Object.entries(r).map(([c, n]) => `${c}:${n}`).join(',') || 'none'

// ─── transport: pinned TLS to the relay → CONNECT → site TLS → one GET ──────
const REDIRECTS = [301, 302, 303, 307, 308]
const SITE_TLS = /^(UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT(_LOCALLY)?|SELF_SIGNED_CERT_IN_CHAIN|DEPTH_ZERO_SELF_SIGNED_CERT|CERT_[A-Z_]+|ERR_TLS_[A-Z_]+|ERR_SSL_[A-Z0-9_]+|EPROTO|ECONNRESET|EPIPE)$/
const siteError = (e, gotResponse) => (e instanceof RelayError ? e : new RelayError(!gotResponse && SITE_TLS.test(String(e?.code || '')) ? 'tls' : 'status'))

function decode(bytes, enc, cap) {
  const e = String(enc || '').toLowerCase().trim()
  const opts = { maxOutputLength: cap }
  try {
    if (e === '' || e === 'identity') return bytes
    if (e === 'gzip' || e === 'x-gzip') return zlib.gunzipSync(bytes, opts)
    if (e === 'br') return zlib.brotliDecompressSync(bytes, opts)
    if (e === 'deflate') return (bytes[0] & 0x0f) === 8 ? zlib.inflateSync(bytes, opts) : zlib.inflateRawSync(bytes, opts)
  } catch { /* falls through */ }
  throw new RelayError('status')
}

export function relayTransport(url, headers, cap, { config, limits }) {
  return new Promise((resolve, reject) => {
    const live = new Set()
    let settled = false
    const finish = (fn, v) => { if (settled) return; settled = true; clearTimeout(total); for (const s of live) { try { s.destroy() } catch { /* gone */ } } fn(v) }
    const total = setTimeout(() => finish(reject, new RelayError('timeout')), limits.totalMs)

    const openTunnel = host => new Promise((res, rej) => {
      const s = tls.connect({ host: config.host, port: config.port, ca: config.ca, minVersion: 'TLSv1.3', ...(net.isIP(config.host) ? {} : { servername: config.host }) })
      live.add(s)
      let done = false, buf = Buffer.alloc(0)
      const fail = code => { if (done) return; done = true; clearTimeout(timer); rej(new RelayError(code)) }
      const timer = setTimeout(() => fail('timeout'), limits.connectMs)
      s.on('error', () => fail('unreachable'))
      s.on('close', () => fail('unreachable'))
      s.once('secureConnect', () => s.write(`CONNECT ${host}:443 HTTP/1.1\r\nHost: ${host}:443\r\nProxy-Authorization: Bearer ${config.key}\r\n\r\n`))
      const onData = c => {
        if (done) return
        buf = Buffer.concat([buf, c])
        const i = buf.indexOf('\r\n\r\n')
        if (i === -1) { if (buf.length > 8192) fail('refused'); return }
        const lines = buf.subarray(0, i).toString('latin1').split('\r\n')
        const status = Number(/^HTTP\/1\.1 (\d{3})/.exec(lines[0])?.[1] ?? 0)
        const h = {}
        for (const l of lines.slice(1)) { const k = l.indexOf(':'); if (k > 0) h[l.slice(0, k).trim().toLowerCase()] = l.slice(k + 1).trim() }
        if (status === 407) return fail('auth')
        if (status !== 200 || h['x-relay-error'] !== undefined || h['x-relay'] !== 'duyurular') return fail('refused')
        done = true
        clearTimeout(timer)
        s.removeListener('data', onData)
        const rest = buf.subarray(i + 4)
        if (rest.length) s.unshift(rest)
        res(s)
      }
      s.on('data', onData)
    })

    const siteGet = (tunnel, u) => new Promise((res, rej) => {
      const site = tls.connect({ socket: tunnel, servername: u.hostname })
      live.add(site)
      site.on('error', () => {})
      const agent = new https.Agent({ keepAlive: false, maxSockets: 1 })
      agent.createConnection = () => site
      let gotResponse = false
      const req = https.request({
        host: u.hostname, port: 443, path: u.pathname + u.search, method: 'GET', agent,
        headers: { ...headers, 'Accept-Encoding': 'gzip, deflate, br', Connection: 'close' },
      })
      req.on('error', e => rej(siteError(e, gotResponse)))
      req.on('response', r => {
        gotResponse = true
        if (Number(r.headers['content-length'] || 0) > cap) return rej(new RelayError('status'))
        const chunks = []
        let n = 0
        r.on('error', () => rej(new RelayError('status')))
        r.on('aborted', () => rej(new RelayError('status')))
        r.on('data', c => { n += c.length; if (n > cap) return rej(new RelayError('status')); chunks.push(c) })
        r.on('end', () => {
          try { res({ status: r.statusCode, headers: r.headers, bytes: decode(Buffer.concat(chunks), r.headers['content-encoding'], cap), site }) } catch (e) { rej(e) }
        })
      })
      req.end()
    })

    const hop = async (u, n) => {
      const tunnel = await openTunnel(u.hostname)
      const r = await siteGet(tunnel, u)
      if (REDIRECTS.includes(r.status)) {
        for (const s of [r.site, tunnel]) { try { s.destroy() } catch { /* gone */ } }
        live.delete(r.site); live.delete(tunnel)
        let next
        try { next = new URL(String(r.headers.location || ''), u) } catch { throw new RelayError('status') }
        if (next.protocol !== 'https:' || next.hostname !== u.hostname || (next.port && next.port !== '443') || n + 1 > limits.maxRedirects) throw new RelayError('redirect')
        return hop(next, n + 1)
      }
      return { status: r.status, url: u.href, headers: r.headers, bytes: r.bytes }
    }
    hop(new URL(url), 0).then(r => finish(resolve, r), e => finish(reject, e instanceof RelayError ? e : new RelayError('unreachable')))
  })
}
