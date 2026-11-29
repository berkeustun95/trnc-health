#!/usr/bin/env node
// Integration proof of the Duyurular relay CLIENT (scripts/duyurular/lib/relay.mjs + http.mjs): slice A's real createRelay
// on 127.0.0.1 (TLS 1.3, throwaway cert), a fake upstream TLS site, and a stubbed global fetch for the DIRECT leg. The test CA is
// added to the default store only in this process. No network, no keys (certs come from openssl into a temp dir).
//
//   node scripts/check-duyurular-relay-client.mjs
//   node scripts/check-duyurular-relay-client.mjs --root <dir>   # red-first: a tree holding a broken copy of scripts/duyurular/lib

import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import tls from 'node:tls'
import net from 'node:net'
import https from 'node:https'
import zlib from 'node:zlib'

const HERE = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ri = process.argv.indexOf('--root')
const ROOT = ri !== -1 ? resolve(process.argv[ri + 1]) : HERE
const LIB = join(ROOT, 'scripts/duyurular/lib')
const relayMod = await import(pathToFileURL(join(HERE, 'ops/hermes/duyurular-relay/relay.mjs')).href)
const http = await import(pathToFileURL(join(LIB, 'http.mjs')).href)
const R = await import(pathToFileURL(join(LIB, 'relay.mjs')).href)

let bad = 0
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) bad++
  console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : `\n      got    ${JSON.stringify(got)}\n      wanted ${JSON.stringify(want)}`}`)
}

const KEY = 'k-' + 'a1b2c3d4e5f60718293a4b5c6d7e8f90'.repeat(2)
const KEY_HASH = createHash('sha256').update(KEY).digest('hex')
const HOSTS = JSON.parse(readFileSync(join(HERE, 'ops/hermes/duyurular-relay/allowed-hosts.json'), 'utf8'))
const [H1, H2, H3, H4] = ['www.euburs.eu', 'www.gazimagusabelediyesi.org', 'adakent.edu.tr', 'www.degirmenlikakincilar.org']
const ADDR = { [H1]: '93.184.216.34', [H2]: '93.184.216.35', [H3]: '93.184.216.36', [H4]: '93.184.216.37' }

const tmp = mkdtempSync(join(tmpdir(), 'duyurular-relay-client-'))
const mkCert = (name, san) => {
  const k = join(tmp, name + '.key'), c = join(tmp, name + '.crt')
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', k, '-out', c, '-days', '2', '-subj', '/CN=t', '-addext', `subjectAltName=${san}`], { stdio: 'ignore' })
  return { key: readFileSync(k), cert: readFileSync(c) }
}
const RELAY_TLS = mkCert('relay', 'IP:127.0.0.1')
const OTHER_RELAY_TLS = mkCert('other', 'IP:127.0.0.1')
const SITE_TLS = mkCert('site', HOSTS.concat('other.example').map(h => `DNS:${h}`).join(','))
const BAD_SITE_TLS = mkCert('badsite', HOSTS.map(h => `DNS:${h}`).join(','))
tls.setDefaultCACertificates([...tls.getCACertificates('default'), SITE_TLS.cert.toString()])

const RSS = '<?xml version="1.0"?><rss version="2.0"><channel><title>t</title><item><title>one</title><link>https://x/1</link></item></channel></rss>'
const seen = []
const siteHandler = (req, res) => {
  seen.push({ path: req.url, headers: req.headers })
  const send = (code, body, h = {}) => { res.writeHead(code, { connection: 'close', ...h }); res.end(body) }
  const u = req.url
  if (u === '/robots.txt') return send(200, 'User-agent: *\nAllow: /\n', { 'content-type': 'text/plain' })
  if (u === '/feed') {
    if (req.headers['if-none-match'] === '"v1"') return send(304, '', { etag: '"v1"' })
    return send(200, RSS, { 'content-type': 'application/rss+xml; charset=utf-8', etag: '"v1"', 'last-modified': 'Mon, 01 Jan 2026 00:00:00 GMT' })
  }
  if (u === '/gz') return send(200, zlib.gzipSync(RSS), { 'content-type': 'application/rss+xml', 'content-encoding': 'gzip' })
  if (u === '/br') return send(200, zlib.brotliCompressSync(RSS), { 'content-type': 'application/rss+xml', 'content-encoding': 'br' })
  if (u === '/challenge') return send(200, '<html><head><title>Bir dakika lütfen...</title></head><body>js</body></html>', { 'content-type': 'text/html' })
  if (u === '/robots-html') return send(200, '<!DOCTYPE html><html></html>', { 'content-type': 'text/html' })
  if (u === '/redir-same') return send(302, '', { location: '/feed' })
  if (u === '/redir-x') return send(302, '', { location: 'https://other.example/feed' })
  if (u === '/redir-http') return send(302, '', { location: `http://${req.headers.host}/feed` })
  if (u === '/loop') return send(302, '', { location: '/loop' })
  if (u === '/big') return send(200, Buffer.alloc(5000, 65), { 'content-type': 'text/plain' })
  if (u === '/pdf') return send(200, Buffer.from('%PDF-1.4 x'), { 'content-type': 'application/pdf' })
  if (u === '/hang') return
  return send(404, 'nope', { 'content-type': 'text/plain' })
}
const goodSite = https.createServer(SITE_TLS, siteHandler)
const badSite = https.createServer(BAD_SITE_TLS, siteHandler)
for (const s of [goodSite, badSite]) { s.on('tlsClientError', () => {}); await new Promise(r => s.listen(0, '127.0.0.1', r)) }
const sitePortFor = addr => (addr === ADDR[H4] ? badSite : goodSite).address().port

const sockets = new Set()
async function startRelay({ allowed = HOSTS } = {}) {
  const logs = []
  const relay = relayMod.createRelay({
    keyHash: KEY_HASH, allowedHosts: allowed, log: l => logs.push(l), limits: { hostGapMs: 0, rateMax: 1000, dailyCap: 100000 },
    lookup: (h, o, cb) => cb(null, [{ address: ADDR[h] || '93.184.216.99', family: 4 }]),
    connect: o => { const s = net.connect({ host: '127.0.0.1', port: sitePortFor(o.host) }); sockets.add(s); s.on('error', () => {}); return s },
  })
  const server = relayMod.createServer(relay, RELAY_TLS)
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  return { port: server.address().port, logs, close: () => { server.close(); server.closeAllConnections?.() } }
}
const cfgFor = (port, over = {}) => ({ host: '127.0.0.1', port, key: KEY, ca: RELAY_TLS.cert.toString(), ...over })
const envFor = port => ({ DUYURULAR_ROUTE: 'relay', DUYURULAR_RELAY_URL: `https://127.0.0.1:${port}`, DUYURULAR_RELAY_KEY: KEY, DUYURULAR_RELAY_CA: RELAY_TLS.cert.toString() })
const FAST = { connectMs: 400, totalMs: 1500 }
const build = raw => ({ status: raw.status, url: raw.url, contentType: String(raw.headers['content-type'] || ''), isPdf: /pdf/.test(String(raw.headers['content-type'] || '')), bytes: raw.bytes, text: raw.bytes.toString('utf8'), etag: raw.headers.etag ?? null, lastModified: raw.headers['last-modified'] ?? null })
const feedOk = res => res.status === 304 || /<rss/i.test(res.text)

// A route-level attempt: no queue, no delays.
async function attempt(port, path, { kind = 'listing', host = H1, cfg, limits = FAST, hosts = HOSTS, headers = {}, cap = 1 << 20, validate = feedOk } = {}) {
  const route = R.createRelayRoute({ name: 'relay', active: true, configError: false, config: cfg ?? cfgFor(port) }, { limits, hosts })
  const out = await route.attempt(`https://${host}${path}`, { 'User-Agent': 'ADA-Duyurular/1.0', ...headers }, cap, { kind, validate, tag: 't', build })
  return { out, route, summary: route.summary() }
}

const realFetch = globalThis.fetch
let directCalls = []
const directBody = '<?xml version="1.0"?><rss version="2.0"><channel><item><title>d</title><link>https://x/d</link></item></channel></rss>'
globalThis.fetch = async (url, init) => {
  directCalls.push(String(url))
  if (String(url).endsWith('/robots.txt')) return new Response('User-agent: *\nAllow: /\n', { status: 200 })
  if (globalThis.__directError) { const e = new TypeError('fetch failed'); e.cause = Object.assign(new Error('x'), { code: globalThis.__directError }); throw e }
  return new Response(directBody, { status: 200, headers: { 'content-type': 'application/rss+xml', etag: '"direct"' } })
}

// Everything printed or returned while `fn` runs, to prove no address/URL/key leaves the relay module.
async function capture(fn) {
  const out = []
  const ow = process.stdout.write.bind(process.stdout), ew = process.stderr.write.bind(process.stderr)
  const cl = console.log, ce = console.error
  process.stdout.write = (c, ...a) => { out.push(String(c)); return true }
  process.stderr.write = (c, ...a) => { out.push(String(c)); return true }
  console.log = (...a) => out.push(a.join(' ')); console.error = (...a) => out.push(a.join(' '))
  let value, err = null
  try { value = await fn() } catch (e) { err = e } finally { process.stdout.write = ow; process.stderr.write = ew; console.log = cl; console.error = ce }
  return { value, err, text: out.join('\n') }
}

const relay = await startRelay()
try {
  console.log('route level: the accepted paths')
  {
    const r = await attempt(relay.port, '/feed')
    t('feed 200 via the relay: accepted, shape and route marker', [r.out.res?.status, r.out.res?.route, r.out.res?.url, r.out.res?.etag, r.out.res?.lastModified, r.out.res?.contentType], [200, 'relay', `https://${H1}/feed`, '"v1"', 'Mon, 01 Jan 2026 00:00:00 GMT', 'application/rss+xml; charset=utf-8'])
    t('counted as ok, nothing failed', [r.summary.ok, r.summary.fallback, r.summary.reasons], [1, 0, {}])
    const c = await attempt(relay.port, '/feed', { headers: { 'If-None-Match': '"v1"', 'If-Modified-Since': 'Mon, 01 Jan 2026 00:00:00 GMT' } })
    t('conditional request passes through: 304 accepted, empty body', [c.out.res?.status, c.out.res?.bytes.length, c.out.res?.route], [304, 0, 'relay'])
    const h = seen.filter(x => x.path === '/feed').at(-1).headers
    t('the site saw the same headers rawFetch sends + conditional + Accept-Encoding, Connection: close', [h['user-agent'], h['if-none-match'], h['if-modified-since'], h['accept-encoding'], h.connection], ['ADA-Duyurular/1.0', '"v1"', 'Mon, 01 Jan 2026 00:00:00 GMT', 'gzip, deflate, br', 'close'])
    t('no relay-added or Proxy-* header reached the site', Object.keys(h).filter(k => /proxy|x-relay|authorization/i.test(k)), [])
    const g = await attempt(relay.port, '/gz'), b = await attempt(relay.port, '/br')
    t('gzip and brotli bodies are decoded', [g.out.res?.text.includes('<rss'), b.out.res?.text.includes('<rss')], [true, true])
    const s = await attempt(relay.port, '/redir-same')
    t('same-host https redirect is followed via the relay (final url = the site URL)', [s.out.res?.status, s.out.res?.url], [200, `https://${H1}/feed`])
    const p = await attempt(relay.port, '/pdf', { kind: 'pdf', validate: undefined })
    t('kind pdf with a real PDF: accepted', [p.out.res?.isPdf, p.summary.ok], [true, 1])
    const rb = await attempt(relay.port, '/robots.txt', { kind: 'robots' })
    t('robots 200 text: accepted', rb.out.res?.status, 200)
    const r404 = await attempt(relay.port, '/missing', { kind: 'robots' })
    t('robots 404 is accepted (no robots file)', [r404.out.res?.status, r404.summary.fallback], [404, 0])
    const l404 = await attempt(relay.port, '/missing')
    t('a listing 404 is a failed attempt (status)', [l404.out.code, l404.summary.reasons], ['status', { status: 1 }])
  }

  console.log('route level: failure codes (the ONLY thing recorded)')
  {
    const ch = await attempt(relay.port, '/challenge')
    t('challenge HTML on a listing → challenge', [ch.out.code, ch.summary.reasons], ['challenge', { challenge: 1 }])
    const rh = await attempt(relay.port, '/robots-html', { kind: 'robots' })
    t('HTML where robots.txt should be → challenge', rh.out.code, 'challenge')
    const np = await attempt(relay.port, '/feed', { kind: 'pdf' })
    t('kind pdf answered with non-PDF → challenge', np.out.code, 'challenge')
    const pg = await attempt(relay.port, '/challenge', { kind: 'page', validate: undefined })
    t('a page with the bot-check title → challenge', pg.out.code, 'challenge')
    const ok = await attempt(relay.port, '/feed', { kind: 'page', validate: undefined })
    t('a normal page is accepted (the check is the title, not the kind)', ok.out.res?.status, 200)
    const nf = await attempt(relay.port, '/feed', { validate: () => false })
    t('validate false → challenge', nf.out.code, 'challenge')
    const th = await attempt(relay.port, '/feed', { validate: () => { throw new Error('203.0.113.7:8444') } })
    t('validate throwing → challenge, no text kept', [th.out.code, JSON.stringify(th.summary).includes('203.0.113.7')], ['challenge', false])
    const x = await attempt(relay.port, '/redir-x')
    t('cross-host redirect → redirect', [x.out.code, x.summary.reasons], ['redirect', { redirect: 1 }])
    const hp = await attempt(relay.port, '/redir-http')
    t('same-host http (downgrade) redirect → redirect', hp.out.code, 'redirect')
    const lp = await attempt(relay.port, '/loop')
    t('a redirect loop stops at 5 hops → redirect', lp.out.code, 'redirect')
    const big = await attempt(relay.port, '/big', { cap: 1000, validate: undefined, kind: 'page' })
    t('over the size cap → status (direct retry then throws "too large" as today)', big.out.code, 'status')
    const bad407 = await attempt(relay.port, '/feed', { cfg: cfgFor(relay.port, { key: 'wrong-key' }) })
    t('wrong key → 407 → auth', [bad407.out.code, bad407.summary.reasons], ['auth', { auth: 1 }])
    const fh = await attempt(relay.port, '/feed', { host: 'blocked.example.com', hosts: [...HOSTS, 'blocked.example.com'] })
    t('host the relay does not allow → 403 → refused', [fh.out.code, fh.summary.reasons], ['refused', { refused: 1 }])
    const sc = await attempt(relay.port, '/feed', { host: H4 })
    t('a site certificate the runner does not trust, inside the tunnel → tls', [sc.out.code, sc.summary.reasons], ['tls', { tls: 1 }])
    const dead = net.createServer(); await new Promise(r => dead.listen(0, '127.0.0.1', r)); const deadPort = dead.address().port; await new Promise(r => dead.close(r))
    const un = await attempt(deadPort, '/feed')
    t('no listener → unreachable', [un.out.code, un.summary.reasons], ['unreachable', { unreachable: 1 }])
    const wrong = await attempt(relay.port, '/feed', { cfg: cfgFor(relay.port, { ca: OTHER_RELAY_TLS.cert.toString() }) })
    t('relay presents a cert that is not the pinned one → unreachable', wrong.out.code, 'unreachable')
    const nameMismatch = await attempt(relay.port, '/feed', { cfg: cfgFor(relay.port, { host: 'localhost' }) })
    t('pinned cert but another host name (identity check) → unreachable', nameMismatch.out.code, 'unreachable')
    const old = await new Promise(res => {
      const s = tls.createServer({ ...RELAY_TLS, maxVersion: 'TLSv1.2' }, c => c.on('error', () => {}))
      s.listen(0, '127.0.0.1', async () => { const r = await attempt(s.address().port, '/feed'); s.close(); res(r) })
    })
    t('a relay that only speaks TLS 1.2 → unreachable (TLS 1.3 minimum)', old.out.code, 'unreachable')
  }

  console.log('route level: time budgets (injected shorter limits for 5 s / 15 s)')
  {
    const silent = tls.createServer(RELAY_TLS, c => c.on('error', () => {}))
    await new Promise(r => silent.listen(0, '127.0.0.1', r))
    let t0 = Date.now()
    const a = await attempt(silent.address().port, '/feed')
    const dt = Date.now() - t0
    t('relay accepts TLS but never answers CONNECT → timeout within the connect budget', [a.out.code, dt >= 350, dt < 1300], ['timeout', true, true])
    silent.close()
    t0 = Date.now()
    const h = await attempt(relay.port, '/hang')
    const d2 = Date.now() - t0
    t('site that never answers inside the tunnel → timeout at the total budget', [h.out.code, d2 >= 1400, d2 < 2500], ['timeout', true, true])
    t('production budgets are 5 s and 15 s, 5 redirects', [R.LIMITS.connectMs, R.LIMITS.totalMs, R.LIMITS.maxRedirects], [5000, 15000, 5])
  }

  console.log('through politeFetch: direct is always the fallback')
  {
    // one host per scenario: robots.txt and the host queue are per host and per process
    directCalls = []
    const route1 = R.createRelayRoute(R.resolveRoute(envFor(relay.port), { write: false }), { limits: FAST })
    http.configureRelay(route1)
    const ok = await http.politeFetch(`https://${H1}/feed`, { kind: 'listing', tag: 'euburs', validate: feedOk })
    t('relay up: robots and listing both via the relay, direct fetch never called', [ok.route, ok.status, ok.url, directCalls.length, route1.summary().ok, route1.summary().fallback], ['relay', 200, `https://${H1}/feed`, 0, 2, 0])
    t('per-source counters follow the tag (robots counted for the first caller)', route1.tagStats('euburs').ok, 2)

    const down = net.createServer(); await new Promise(r => down.listen(0, '127.0.0.1', r)); const downPort = down.address().port; await new Promise(r => down.close(r))
    const route2 = R.createRelayRoute(R.resolveRoute(envFor(downPort), { write: false }), { limits: FAST })
    http.configureRelay(route2)
    directCalls = []
    const f = await http.politeFetch(`https://${H2}/feed`, { kind: 'listing', tag: 'gazi', validate: feedOk })
    t('relay down: the direct result is returned, reason unreachable', [f.route, f.status, f.etag, directCalls.length >= 2, route2.summary().reasons, route2.summary().ok], [undefined, 200, '"direct"', true, { unreachable: 1 }, 0])
    const before = directCalls.length
    const hn = await http.politeFetch(`https://${H2}/other`, { kind: 'page' })
    t('after a transport failure every later request (any host) goes direct without touching the relay', [directCalls.length - before, route2.calls.attempts, route2.wants(H3)], [1, 1, false])

    const route3 = R.createRelayRoute(R.resolveRoute(envFor(relay.port), { write: false }), { limits: FAST })
    http.configureRelay(route3)
    directCalls = []
    const c = await http.politeFetch(`https://${H3}/challenge`, { kind: 'listing', tag: 'adakent', validate: feedOk })
    t('challenge page on a listing: fallback to direct, reason challenge, host breaker only', [c.status, c.etag, route3.summary().reasons, route3.wants(H3), route3.wants(H1)], [200, '"direct"', { challenge: 1 }, false, true])

    const route4 = R.createRelayRoute(R.resolveRoute(envFor(relay.port), { write: false }), { limits: FAST })
    http.configureRelay(route4)
    globalThis.__directError = 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'
    let thrown = null
    try { await http.politeFetch(`https://${H4}/feed`, { kind: 'listing', tag: 'degirmenlik', validate: feedOk }) } catch (e) { thrown = e }
    globalThis.__directError = undefined
    t('site cert invalid inside the tunnel: relay reason tls, then the direct attempt reports the cert class as today', [route4.summary().reasons, thrown?.cause?.code], [{ tls: 1 }, 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'])
  }

  console.log('no address, URL or message of a relay failure is ever recorded')
  {
    const secret = `connect ECONNREFUSED 203.0.113.7:8444 https://203.0.113.7:8444/ Bearer ${KEY}`
    const leaky = async () => { throw new Error(secret) }
    const route = R.createRelayRoute({ name: 'relay', active: true, configError: false, config: cfgFor(relay.port) }, { transport: leaky })
    const cap = await capture(async () => {
      const out = await route.attempt(`https://${H1}/x`, {}, 1000, { kind: 'listing', tag: 't', build })
      console.log(JSON.stringify(route.summary()), JSON.stringify(out), JSON.stringify(route.tagStats('t')))
      return out
    })
    const everything = cap.text + JSON.stringify(route.summary()) + JSON.stringify(cap.value) + (cap.err ? String(cap.err.message) : '')
    t('the injected failure is reduced to a closed code', [cap.value?.code, cap.err], ['unreachable', null])
    t('203.0.113.7, :8444, the URL and the key appear nowhere (stdout, summary, result)', [/203\.0\.113\.7|8444|https:\/\/203|Bearer|ECONNREFUSED/.test(everything)], [false])
    http.configureRelay(R.createRelayRoute({ name: 'relay', active: true, configError: false, config: cfgFor(relay.port) }, { transport: leaky }))
    const t2 = await capture(async () => { try { return await http.politeFetch(`https://${H3}/leak`, { kind: 'page' }) } catch (e) { return e } })
    t('the same through politeFetch with the leaky route in place (no throw, nothing printed)', [t2.value?.status, /203\.0\.113\.7|8444/.test(t2.text)], [200, false])
  }
} finally {
  http.configureRelay(null)
  globalThis.fetch = realFetch
  relay.close(); goodSite.close(); badSite.close()
  for (const s of sockets) s.destroy()
  rmSync(tmp, { recursive: true, force: true })
}

console.log(bad ? `\n${bad} check(s) FAILED` : '\nall checks passed')
process.exit(bad ? 1 : 0)
