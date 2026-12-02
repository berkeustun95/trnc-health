#!/usr/bin/env node
// Duyurular CONNECT tunnel (Hermes, `<HERMES_IP>:8444`). Four announcement hosts serve a JS bot-check page to a share of
// GitHub runner IPs; Hermes (fixed IP) gets the real feeds. This is a TUNNEL, not a terminating relay: TLS to the site stays
// end to end between the Actions runner and the site, Hermes only carries bytes (no plaintext, no paths, no bodies, and
// no header can be added toward the site). GitHub Actions keeps robots, parsing, dedupe, certificate checks and all DB writes.
// The relay can enforce only host + port, so it enforces those strictly (allowed-hosts.json next to this file, port 443)
// plus caps. A client names `host:443` in CONNECT with `Proxy-Authorization: Bearer <key>`; any other method is 405.
// Order of checks: auth, target, caps, DNS. The key is compared by sha256 + timingSafeEqual BEFORE any lockout (a valid key is
// never refused by one); 10 failed auths/min per IP lock that IP for 10 min; a global window (120/min, all IPs) of
// requests WITHOUT a valid key; over it they get 429, a valid key is never counted or refused by it.
// DNS answers in private, loopback, link-local, CGNAT, multicast, ULA, 6to4, Teredo and IPv4-mapped-private space are refused,
// and the relay connects to the RESOLVED, validated address (never re-resolves the name).
// Refusals: `HTTP/1.1 <status> <reason>`, `x-relay-error: <code>`, `connection: close`; never upstream text, never an address.
// Logs: one line per CONNECT on close; never headers, key or payload.
// Secrets and the cert arrive as systemd credentials ($CREDENTIALS_DIRECTORY/tls.key, tls.crt, key.sha256).

import https from 'node:https'
import crypto from 'node:crypto'
import dns from 'node:dns'
import net from 'node:net'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

export const DEFAULT_LIMITS = Object.freeze({
  connectMs: 10_000,
  lifetimeMs: 60_000,
  idleMs: 20_000,
  maxUpBytes: 64 * 1024,
  maxDownBytes: 16 * 1024 * 1024,
  maxConcurrent: 8,
  hostGapMs: 1000,
  gapWaitMaxMs: 5000,
  rateMax: 90,
  rateWindowMs: 60_000,
  dailyCap: 4000,
  authFails: 10,
  authWindowMs: 60_000,
  authBlockMs: 10 * 60_000,
  unauthMax: 120,
  unauthWindowMs: 60_000,
})
export const PORT = 8444
export const ERROR_CODES = Object.freeze(['unauthorized', 'rate_limited', 'forbidden_host', 'busy', 'rate_cap', 'daily_cap', 'address_refused', 'upstream_connect', 'upstream_timeout', 'internal'])
const REASONS = { 405: 'Method Not Allowed', 407: 'Proxy Authentication Required', 403: 'Forbidden', 429: 'Too Many Requests', 502: 'Bad Gateway', 504: 'Gateway Timeout', 500: 'Internal Server Error' }
const HOST_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/
const TARGET_RE = /^([a-z0-9.-]{1,253}):443$/

export function validateAllowedHosts(list) {
  if (!Array.isArray(list) || list.length < 1 || list.length > 20) throw new Error('allowed hosts must be an array of 1-20 hostnames')
  const seen = new Set()
  for (const h of list) {
    if (typeof h !== 'string' || h.length > 253 || !HOST_RE.test(h)) throw new Error('allowed hosts: an entry is not a lowercase hostname')
    if (seen.has(h)) throw new Error('allowed hosts: duplicate entry')
    seen.add(h)
  }
  return Object.freeze([...list])
}

export function loadAllowedHosts(file) {
  let parsed
  try { parsed = JSON.parse(fs.readFileSync(file, 'utf8')) } catch { throw new Error('allowed-hosts.json is missing or not valid JSON') }
  return validateAllowedHosts(parsed)
}

function v4Bytes(s) {
  const p = s.split('.')
  if (p.length !== 4) return null
  const b = p.map(x => (/^\d{1,3}$/.test(x) ? Number(x) : NaN))
  return b.every(n => n >= 0 && n <= 255) ? b : null
}

function v6Bytes(s) {
  s = s.split('%')[0].toLowerCase()
  let tail = null
  const lastColon = s.lastIndexOf(':')
  if (s.includes('.')) {
    tail = v4Bytes(s.slice(lastColon + 1))
    if (!tail) return null
    s = s.slice(0, lastColon + 1) + '0:0'
  }
  const halves = s.split('::')
  if (halves.length > 2) return null
  const grp = h => (h === '' ? [] : h.split(':'))
  const head = grp(halves[0])
  const rest = halves.length === 2 ? grp(halves[1]) : []
  if (halves.length === 1 ? head.length !== 8 : head.length + rest.length > 7) return null
  const groups = halves.length === 1 ? head : [...head, ...Array(8 - head.length - rest.length).fill('0'), ...rest]
  const out = []
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null
    const n = parseInt(g, 16)
    out.push(n >> 8, n & 255)
  }
  if (tail) { out[12] = tail[0]; out[13] = tail[1]; out[14] = tail[2]; out[15] = tail[3] }
  return out
}

function blockedV4([a, b, c]) {
  return a === 0 || a === 10 || a === 127 || a >= 224
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 192 && b === 0 && c === 0)
    || (a === 198 && (b === 18 || b === 19))
}

export function isBlockedAddress(addr) {
  if (typeof addr !== 'string') return true
  if (net.isIPv4(addr)) return blockedV4(v4Bytes(addr))
  if (!net.isIPv6(addr)) return true
  const b = v6Bytes(addr)
  if (!b) return true
  if (b.slice(0, 12).every(x => x === 0)) return true
  if (b.slice(0, 10).every(x => x === 0) && b[10] === 0xff && b[11] === 0xff) return blockedV4(b.slice(12))
  if (b[0] === 0 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && b.slice(4, 12).every(x => x === 0)) return blockedV4(b.slice(12))
  if ((b[0] & 0xfe) === 0xfc) return true
  if (b[0] === 0x20 && b[1] === 0x02) return true
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0 && b[3] === 0) return true
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0x80) return true
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0xc0) return true
  if (b[0] === 0xff) return true
  return false
}

export function createSafeLookup(resolve = dns.lookup) {
  return (hostname, options, cb) => {
    if (typeof options === 'function') { cb = options; options = {} }
    resolve(hostname, { ...options, all: true }, (err, addrs) => {
      if (err) return cb(err)
      if (!Array.isArray(addrs) || addrs.length === 0) return cb(Object.assign(new Error('no address'), { code: 'ENOTFOUND' }))
      if (addrs.some(a => isBlockedAddress(a.address))) return cb(Object.assign(new Error('address refused'), { code: 'EBLOCKED' }))
      if (options.all) return cb(null, addrs)
      cb(null, addrs[0].address, addrs[0].family)
    })
  }
}

function cleanIp(ip) {
  const s = String(ip ?? '?').replace(/^::ffff:/i, '')
  return /^[0-9a-fA-F:.]{1,45}$/.test(s) ? s : '?'
}

const sleep = ms => new Promise(r => setTimeout(r, ms))

export function createRelay({ keyHash, allowedHosts, lookup = createSafeLookup(), connect = opts => net.connect(opts), now = Date.now, log = line => console.log(line), limits = {} } = {}) {
  if (typeof keyHash !== 'string' || !/^[0-9a-f]{64}$/.test(keyHash)) throw new Error('keyHash must be 64 hex chars')
  const allowed = new Set(validateAllowedHosts(allowedHosts))
  const L = { ...DEFAULT_LIMITS, ...limits }
  const stored = Buffer.from(keyHash, 'hex')
  const authState = new Map()
  const hostActive = new Set()
  const hostNext = new Map()
  let active = 0
  let opens = []
  let day = ''
  let dayOpens = 0
  let unauthStart = 0
  let unauthCount = 0

  function pruneAuth(t) {
    for (const [ip, e] of authState) if (e.until <= t && !e.fails.some(x => t - x < L.authWindowMs)) authState.delete(ip)
    if (authState.size > 50_000) {
      let drop = authState.size - 25_000
      for (const ip of authState.keys()) { if (drop-- <= 0) break; authState.delete(ip) }
    }
  }

  function recordFail(ip, t) {
    const e = authState.get(ip) ?? { fails: [], until: 0 }
    e.fails = e.fails.filter(x => t - x < L.authWindowMs)
    e.fails.push(t)
    if (e.fails.length >= L.authFails) { e.until = t + L.authBlockMs; e.fails = [] }
    authState.set(ip, e)
    if (authState.size > 5000) pruneAuth(t)
  }

  function handler(req, res) {
    req.resume?.()
    const body = Buffer.from(JSON.stringify({ error: 'method_not_allowed' }))
    res.writeHead(405, { 'content-type': 'application/json', 'x-relay-error': 'method_not_allowed', 'content-length': String(body.length), 'cache-control': 'no-store', connection: 'close' })
    res.end(body)
  }

  function onConnect(req, socket, head) {
    const t0 = Date.now()
    const ip = cleanIp(socket.remoteAddress)
    const rec = { host: '-', status: 0, up: 0, down: 0, err: '-' }
    let done = false
    let reserved = false
    let established = false
    let upstream = null
    let lifeTimer = null
    let idleTimer = null
    let connectTimer = null

    const finish = (refusal, err) => {
      if (done) return
      done = true
      clearTimeout(lifeTimer); clearTimeout(idleTimer); clearTimeout(connectTimer)
      if (reserved) { reserved = false; hostActive.delete(rec.host); active-- }
      if (refusal) {
        rec.status = refusal.status
        rec.err = refusal.code
        if (socket.writable) {
          socket.end(`HTTP/1.1 ${refusal.status} ${REASONS[refusal.status]}\r\nx-relay-error: ${refusal.code}\r\nconnection: close\r\n\r\n`)
          setTimeout(() => socket.destroy(), 2000).unref()
        } else socket.destroy()
      } else {
        if (rec.err === '-') rec.err = err ?? '-'
        socket.destroy()
      }
      try { upstream?.destroy() } catch {}
      try {
        log(`${new Date(now()).toISOString()} ${ip} CONNECT ${rec.host} ${rec.status} up=${rec.up} down=${rec.down} ${Date.now() - t0}ms err=${rec.err}`)
      } catch {}
    }
    const refuse = (status, code) => finish({ status, code })

    socket.on('error', () => {})
    socket.on('close', () => finish(null, 'client_closed'))

    try {
      const t = now()
      const m = /^Bearer (\S+)$/.exec(String(req.headers['proxy-authorization'] ?? ''))
      const presented = crypto.createHash('sha256').update(m ? m[1] : '').digest()
      const ok = crypto.timingSafeEqual(presented, stored) && m !== null
      if (!ok) {
        const st = authState.get(ip)
        if (st && st.until > t) return refuse(429, 'rate_limited')
        recordFail(ip, t)
        if (t - unauthStart >= L.unauthWindowMs || t < unauthStart) { unauthStart = t; unauthCount = 0 }
        if (unauthCount >= L.unauthMax) return refuse(429, 'rate_limited')
        unauthCount++
        return refuse(407, 'unauthorized')
      }

      const tm = TARGET_RE.exec(String(req.url ?? ''))
      if (!tm || !allowed.has(tm[1])) return refuse(403, 'forbidden_host')
      const host = tm[1]
      rec.host = host

      if (active >= L.maxConcurrent || hostActive.has(host)) return refuse(429, 'busy')
      opens = opens.filter(x => t - x < L.rateWindowMs)
      if (opens.length >= L.rateMax) return refuse(429, 'rate_cap')
      const d = new Date(t).toISOString().slice(0, 10)
      if (d !== day) { day = d; dayOpens = 0 }
      if (dayOpens >= L.dailyCap) return refuse(429, 'daily_cap')
      const tw = Date.now()
      const at = Math.max(tw, hostNext.get(host) ?? 0)
      if (at - tw > L.gapWaitMaxMs) return refuse(429, 'busy')
      opens.push(t)
      dayOpens++
      hostNext.set(host, at + L.hostGapMs)
      hostActive.add(host)
      active++
      reserved = true

      const start = async () => {
        if (at > tw) await sleep(at - tw)
        if (done) return
        connectTimer = setTimeout(() => refuse(504, 'upstream_timeout'), L.connectMs)
        const addrs = await new Promise((resolve, reject) => lookup(host, { all: true }, (e, a) => (e ? reject(e) : resolve(a))))
        if (done) return
        if (!Array.isArray(addrs) || addrs.length === 0) return refuse(502, 'upstream_connect')
        const ordered = [...addrs.filter(a => a.family === 4), ...addrs.filter(a => a.family !== 4)]
        const attempt = i => {
          const target = ordered[i]
          const up = connect({ host: target.address, port: 443, family: target.family })
          upstream = up
          up.on('error', () => {
            if (upstream !== up || done) return
            if (!established && i + 1 < ordered.length) { try { up.destroy() } catch { /* gone */ } return attempt(i + 1) }
            finish(established ? null : { status: 502, code: 'upstream_connect' }, 'upstream_error')
          })
          up.on('close', () => { if (upstream === up) finish(null, 'upstream_closed') })
          up.once('connect', () => onUpstream(up))
        }
        const onUpstream = upstream => {
          if (done) return
          clearTimeout(connectTimer)
          established = true
          rec.status = 200
          const bump = () => { clearTimeout(idleTimer); idleTimer = setTimeout(() => finish(null, 'idle'), L.idleMs) }
          lifeTimer = setTimeout(() => finish(null, 'lifetime'), L.lifetimeMs)
          bump()
          socket.on('data', c => { rec.up += c.length; bump(); if (rec.up > L.maxUpBytes) finish(null, 'up_cap') })
          upstream.on('data', c => { rec.down += c.length; bump(); if (rec.down > L.maxDownBytes) finish(null, 'down_cap') })
          socket.write('HTTP/1.1 200 Connection Established\r\nx-relay: duyurular\r\n\r\n')
          if (head && head.length > 0) {
            rec.up += head.length
            if (rec.up > L.maxUpBytes) return finish(null, 'up_cap')
            upstream.write(head)
          }
          socket.pipe(upstream)
          upstream.pipe(socket)
        }
        attempt(0)
      }
      start().catch(e => refuse(502, e?.code === 'EBLOCKED' ? 'address_refused' : 'upstream_connect'))
    } catch {
      refuse(500, 'internal')
    }
  }

  const stats = () => ({ active, hostsBusy: [...hostActive], opensInWindow: opens.length, dayOpens })
  return { handler, onConnect, stats }
}

export function createServer(relay, { key, cert }, { handshakeMs = 10_000, preConnectMs = 15_000 } = {}) {
  const server = https.createServer({ key, cert, minVersion: 'TLSv1.3', maxHeaderSize: 8192, handshakeTimeout: handshakeMs }, relay.handler)
  server.headersTimeout = 15_000
  server.requestTimeout = 30_000
  server.keepAliveTimeout = 5_000
  server.maxConnections = 256
  server.on('secureConnection', s => s.setTimeout(preConnectMs, () => s.destroy()))
  server.on('connect', (req, socket, head) => { socket.setTimeout(0); relay.onConnect(req, socket, head) })
  server.on('tlsClientError', (_e, socket) => socket.destroy())
  server.on('clientError', (_e, socket) => { if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'); else socket.destroy() })
  return server
}

function main() {
  let allowedHosts
  try { allowedHosts = loadAllowedHosts(path.join(path.dirname(fileURLToPath(import.meta.url)), 'allowed-hosts.json')) } catch (e) { console.error(e.message); process.exit(1) }
  const dir = process.env.CREDENTIALS_DIRECTORY
  if (!dir) { console.error('CREDENTIALS_DIRECTORY is not set'); process.exit(1) }
  const read = n => {
    try { return fs.readFileSync(path.join(dir, n)) } catch { console.error(`credential ${n} is missing`); process.exit(1) }
  }
  const key = read('tls.key')
  const cert = read('tls.crt')
  const keyHash = read('key.sha256').toString('utf8').trim()
  if (!/^[0-9a-f]{64}$/.test(keyHash)) { console.error('key.sha256 is not 64 hex chars'); process.exit(1) }
  process.on('uncaughtException', e => { console.error(`fatal ${e?.code ?? e?.name}`); process.exit(1) })
  process.on('unhandledRejection', () => { console.error('fatal unhandled rejection'); process.exit(1) })
  const server = createServer(createRelay({ keyHash, allowedHosts }), { key, cert })
  server.listen(PORT, '0.0.0.0', () => console.log(`duyurular-relay listening on :${PORT}`))
}

const self = process.argv[1] ? (() => { try { return pathToFileURL(fs.realpathSync(process.argv[1])).href } catch { return '' } })() : ''
if (import.meta.url === self) main()
