#!/usr/bin/env node
// Offline proof of the Duyurular CONNECT tunnel (ops/hermes/duyurular-relay/relay.mjs): a real TLS 1.3 relay on 127.0.0.1
// with a throwaway cert, injected lookup/connect/clock/log, plain-TCP fake upstreams for the caps, and one fake TLS site
// for the end-to-end round trip. No network, no keys (certs are generated with openssl into a temp dir).
//
//   node scripts/check-duyurular-relay.mjs
//   node scripts/check-duyurular-relay.mjs --relay <alt.mjs>   # red-first: run against a broken copy of the relay

import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync, copyFileSync } from 'node:fs'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import tls from 'node:tls'
import net from 'node:net'
import https from 'node:https'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DIR = join(ROOT, 'ops/hermes/duyurular-relay')
const ri = process.argv.indexOf('--relay')
const relayPath = ri !== -1 ? resolve(process.argv[ri + 1]) : join(DIR, 'relay.mjs')
const R = await import(pathToFileURL(relayPath).href)

let bad = 0
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) bad++
  console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : `\n      got    ${JSON.stringify(got)}\n      wanted ${JSON.stringify(want)}`}`)
}
const sleep = ms => new Promise(r => setTimeout(r, ms))
async function waitFor(cond, ms = 3000) {
  const end = Date.now() + ms
  while (Date.now() < end) { if (cond()) return true; await sleep(10) }
  return cond()
}

const KEY = 'k-' + 'a1b2c3d4e5f60718293a4b5c6d7e8f90'.repeat(2)
const KEY_HASH = createHash('sha256').update(KEY).digest('hex')
const HOSTS = JSON.parse(readFileSync(join(DIR, 'allowed-hosts.json'), 'utf8'))
const H1 = 'www.euburs.eu', H2 = 'adakent.edu.tr', H3 = 'www.gazimagusabelediyesi.org', H4 = 'www.degirmenlikakincilar.org'
const PUBLIC = [{ address: '93.184.216.34', family: 4 }]

const tmp = mkdtempSync(join(tmpdir(), 'duyurular-relay-test-'))
const mkCert = (name, san) => {
  const k = join(tmp, name + '.key'), c = join(tmp, name + '.crt')
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', k, '-out', c, '-days', '2', '-subj', '/CN=t', '-addext', `subjectAltName=${san}`], { stdio: 'ignore' })
  return { key: readFileSync(k), cert: readFileSync(c) }
}
const RELAY_TLS = mkCert('relay', 'IP:127.0.0.1')
const SITE_TLS = mkCert('site', `DNS:${H1}`)

const sockets = new Set()
const track = s => { sockets.add(s); s.on('error', () => {}); s.on('close', () => sockets.delete(s)); return s }

function plainUpstream(onConn = () => {}) {
  const conns = []
  const server = net.createServer(s => { track(s); s.recvBytes = 0; s.on('data', c => { s.recvBytes += c.length }); conns.push(s); onConn(s) })
  return new Promise(res => server.listen(0, '127.0.0.1', () => res({ port: server.address().port, conns, close: () => { for (const s of conns) s.destroy(); server.close() } })))
}

async function startRelay({ limits = {}, lookup, connect, now, mod = R, upstream, serverOpts } = {}) {
  const logs = [], calls = { lookup: [], connect: [] }
  const up = upstream ?? (await plainUpstream())
  const relay = mod.createRelay({
    keyHash: KEY_HASH,
    allowedHosts: HOSTS,
    lookup: (h, o, cb) => { calls.lookup.push(h); (lookup ?? ((_h, _o, c) => c(null, PUBLIC)))(h, o, cb) },
    connect: o => { calls.connect.push(o); return track((connect ?? (() => net.connect({ host: '127.0.0.1', port: up.port })))(o)) },
    now, log: l => logs.push(l), limits: { hostGapMs: 0, ...limits },
  })
  const server = mod.createServer(relay, RELAY_TLS, serverOpts)
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  return { relay, port: server.address().port, logs, calls, up, close: () => { server.close(); server.closeAllConnections?.(); if (!upstream) up.close() } }
}

function rawRequest(port, text) {
  return new Promise(resolveP => {
    const s = track(tls.connect({ host: '127.0.0.1', port, ca: RELAY_TLS.cert, minVersion: 'TLSv1.3' }))
    let buf = Buffer.alloc(0), settled = false
    const closed = new Promise(r => s.on('close', r))
    const done = (extra = {}) => {
      if (settled) return
      settled = true
      const i = buf.indexOf('\r\n\r\n')
      const raw = i === -1 ? buf.toString('latin1') : buf.subarray(0, i + 4).toString('latin1')
      const lines = raw.split('\r\n')
      const status = Number(/^HTTP\/1\.1 (\d{3})/.exec(lines[0])?.[1] ?? 0)
      const err = /x-relay-error: (\S+)/.exec(raw)?.[1] ?? null
      const rest = i === -1 ? Buffer.alloc(0) : buf.subarray(i + 4)
      s.removeListener('data', onData)
      if (rest.length) s.unshift(rest)
      resolveP({ socket: s, raw, status, err, closed, ...extra })
    }
    const onData = c => { buf = Buffer.concat([buf, c]); if (buf.includes('\r\n\r\n')) done() }
    s.on('data', onData)
    s.on('secureConnect', () => s.write(text))
    s.on('close', () => done())
    s.on('error', () => done())
  })
}
const connectText = (target, key = KEY, extra = '') => `CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${key ? `Proxy-Authorization: Bearer ${key}\r\n` : ''}${extra}\r\n`
const open = (port, target = `${H1}:443`, key = KEY) => rawRequest(port, connectText(target, key))
const idle = rl => rl.stats().active === 0 && rl.stats().hostsBusy.length === 0
const errOf = r => [r.status, r.err]

try {
  console.log('constants, closed code set, allowed-hosts.json')
  {
    t('the shipped allowlist is exactly the five hosts, in order', HOSTS, ['www.euburs.eu', 'www.gazimagusabelediyesi.org', 'adakent.edu.tr', 'www.degirmenlikakincilar.org', 'ktezo.org'])
    t('ktezo.org is on it (approved 2026-12-01)', HOSTS.includes('ktezo.org'), true)
    t('production limits', R.DEFAULT_LIMITS, { connectMs: 10000, lifetimeMs: 60000, idleMs: 20000, maxUpBytes: 65536, maxDownBytes: 16 * 1024 * 1024, maxConcurrent: 8, hostGapMs: 1000, gapWaitMaxMs: 5000, rateMax: 30, rateWindowMs: 60000, dailyCap: 1500, authFails: 10, authWindowMs: 60000, authBlockMs: 600000, unauthMax: 120, unauthWindowMs: 60000 })
    t('limits are frozen; port; error codes', [Object.isFrozen(R.DEFAULT_LIMITS), R.PORT, [...R.ERROR_CODES]], [true, 8444, ['unauthorized', 'rate_limited', 'forbidden_host', 'busy', 'rate_cap', 'daily_cap', 'address_refused', 'upstream_connect', 'upstream_timeout', 'internal']])
    t('the shipped file validates', R.validateAllowedHosts(HOSTS).length, 5)
    const bads = {
      'not an array': 'x.example.com', 'empty array': [], '21 entries': Array.from({ length: 21 }, (_, i) => `h${i}.example.com`),
      'uppercase': ['WWW.euburs.eu'], 'duplicate': [H1, H1], 'single label': ['localhost'], 'trailing dot': ['www.euburs.eu.'],
      'underscore': ['a_b.example.com'], 'leading hyphen': ['-a.example.com'], 'port in entry': ['www.euburs.eu:443'], 'wildcard': ['*.euburs.eu'],
      'path': ['www.euburs.eu/x'], 'non-string': [42], 'empty string': [''], 'space': ['a b.example.com'],
    }
    for (const [name, v] of Object.entries(bads)) {
      let threw = false
      try { R.validateAllowedHosts(v) } catch { threw = true }
      t(`validation rejects: ${name}`, threw, true)
    }
    t('validation accepts 20 distinct entries (positive control)', R.validateAllowedHosts(Array.from({ length: 20 }, (_, i) => `h${i}.example.com`)).length, 20)
    let threw = false
    try { R.createRelay({ keyHash: KEY_HASH, allowedHosts: ['Bad'] }) } catch { threw = true }
    t('createRelay refuses a bad allowlist', threw, true)
    threw = false
    try { R.createRelay({ keyHash: 'nothex', allowedHosts: HOSTS }) } catch { threw = true }
    t('createRelay refuses a keyHash that is not 64 hex', threw, true)
    const d = join(tmp, 'main'); mkdirSync(d)
    copyFileSync(relayPath, join(d, 'relay.mjs'))
    const run = hosts => {
      writeFileSync(join(d, 'allowed-hosts.json'), hosts)
      return spawnSync(process.execPath, [join(d, 'relay.mjs')], { env: { PATH: process.env.PATH, CREDENTIALS_DIRECTORY: join(d, 'nocreds') }, encoding: 'utf8', timeout: 10000 })
    }
    for (const [name, text] of [['empty array', '[]'], ['not JSON', 'nope'], ['uppercase', '["WWW.euburs.eu"]'], ['duplicate', '["a.example.com","a.example.com"]']]) {
      const r = run(text)
      t(`starting with allowed-hosts.json = ${name} exits 1 naming the file problem`, [r.status, /allowed hosts|allowed-hosts\.json/.test(r.stderr)], [1, true])
    }
    const ok = run('["a.example.com"]')
    t('positive control: a valid file passes that check (it then stops on the missing credential)', [ok.status, ok.stderr.includes('credential tls.key is missing')], [1, true])
  }

  console.log('block list')
  {
    const blocked = ['0.0.0.0', '10.1.2.3', '127.0.0.1', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.168.1.1', '100.64.0.1', '100.127.255.255', '198.18.0.1', '224.0.0.1', '255.255.255.255', '::', '::1', 'fe80::1', 'fec0::1', 'fc00::1', 'fd12::1', 'ff02::1', '2002:0a00:0001::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2', '::ffff:10.0.0.1', '::ffff:127.0.0.1', '64:ff9b::a00:1', 'not-an-ip', '']
    t('private, loopback, link-local, CGNAT, multicast, ULA, 6to4, Teredo, IPv4-mapped and junk are all blocked', blocked.filter(a => !R.isBlockedAddress(a)), [])
    t('positive control: public addresses are not blocked', ['93.184.216.34', '172.32.0.1', '100.128.0.1', '2606:4700::1111', '::ffff:93.184.216.34'].filter(a => R.isBlockedAddress(a)), [])
  }

  console.log('plain requests are never tunnels')
  {
    const r = await startRelay()
    for (const method of ['GET', 'POST', 'PUT', 'HEAD', 'DELETE', 'OPTIONS']) {
      for (const withKey of [true, false]) {
        const res = await new Promise(resolveP => {
          const q = https.request({ host: '127.0.0.1', port: r.port, method, path: `/${H1}`, ca: RELAY_TLS.cert, headers: withKey ? { 'proxy-authorization': `Bearer ${KEY}`, authorization: `Bearer ${KEY}` } : {}, agent: false }, x => { let b = ''; x.on('data', c => { b += c }); x.on('end', () => resolveP({ status: x.statusCode, err: x.headers['x-relay-error'], b })) })
          q.on('error', e => resolveP({ status: 0, err: String(e.code) }))
          q.end()
        })
        t(`${method} ${withKey ? 'with' : 'without'} key: 405 method_not_allowed${method === 'HEAD' ? '' : ' with a JSON body'}`, [res.status, res.err, method === 'HEAD' ? '' : res.b], [405, 'method_not_allowed', method === 'HEAD' ? '' : '{"error":"method_not_allowed"}'])
      }
    }
    t('no lookup, no upstream connection, nothing logged', [r.calls.lookup.length, r.calls.connect.length, r.logs.length], [0, 0, 0])
    r.close()
  }

  console.log('auth (407), exact refusal bytes, lockouts')
  {
    const r = await startRelay()
    const none = await open(r.port, `${H1}:443`, null)
    t('no key: exact refusal reply', none.raw, 'HTTP/1.1 407 Proxy Authentication Required\r\nx-relay-error: unauthorized\r\nconnection: close\r\n\r\n')
    t('wrong key', errOf(await open(r.port, `${H1}:443`, 'wrong-key')), [407, 'unauthorized'])
    t('Basic scheme is not Bearer', errOf(await rawRequest(r.port, connectText(`${H1}:443`, null, `Proxy-Authorization: Basic ${KEY}\r\n`))), [407, 'unauthorized'])
    t('wrong key on a forbidden host is 407, not 403 (auth before target)', errOf(await open(r.port, 'example.com:443', 'wrong')), [407, 'unauthorized'])
    t('the connection is closed after a refusal', await Promise.race([none.closed.then(() => true), sleep(3000).then(() => false)]), true)
    t('no lookup or upstream connection was made by any of those', [r.calls.lookup.length, r.calls.connect.length], [0, 0])
    const good = await open(r.port)
    t('positive control: the right key opens a tunnel', [good.status, good.raw], [200, 'HTTP/1.1 200 Connection Established\r\nx-relay: duyurular\r\n\r\n'])
    good.socket.destroy()
    r.close()
  }
  {
    const r = await startRelay({ limits: { hostGapMs: 0 } })
    const seen = []
    for (let i = 0; i < 10; i++) seen.push((await open(r.port, `${H1}:443`, 'wrong')).status)
    t('10 failed auths from one IP: all 407', seen, Array(10).fill(407))
    t('the 11th wrong key is locked out: 429 rate_limited', errOf(await open(r.port, `${H1}:443`, 'wrong')), [429, 'rate_limited'])
    t('a MISSING key from that IP is locked out too', errOf(await open(r.port, `${H1}:443`, null)), [429, 'rate_limited'])
    const good = await open(r.port)
    t('positive control: the valid key still passes while the IP is locked', good.status, 200)
    good.socket.destroy()
    r.close()
  }
  {
    const clock = { v: Date.parse('2026-12-01T10:00:00Z') }
    const r = await startRelay({ now: () => clock.v, limits: { authFails: 1000, unauthMax: 3 } })
    const seen = []
    for (let i = 0; i < 5; i++) seen.push((await open(r.port, `${H1}:443`, 'wrong')).status)
    t('global window of 3: 407 x3 then 429', seen, [407, 407, 407, 429, 429])
    const good = await open(r.port)
    t('a valid key is never refused by the global window', good.status, 200)
    good.socket.destroy()
    clock.v += 61_000
    t('the window rolls over after 60 s', (await open(r.port, `${H1}:443`, 'wrong')).status, 407)
    r.close()
  }
  {
    const r = await startRelay({ limits: { authFails: 1000, unauthMax: 3, rateMax: 1000 } })
    for (let i = 0; i < 8; i++) { const g = await open(r.port); g.socket.destroy(); await waitFor(() => idle(r.relay)) }
    const seen = []
    for (let i = 0; i < 4; i++) seen.push((await open(r.port, `${H1}:443`, 'wrong')).status)
    t('valid opens are not counted in the unauthenticated window (still 407 x3 then 429)', seen, [407, 407, 407, 429])
    r.close()
  }

  console.log('target: host + port 443 only')
  {
    const r = await startRelay()
    const refused = [
      ['example.com:443', 'a host not on the list'], ['ktezo.com:443', 'a lookalike of an allowed host'], [`${H1}:80`, 'port 80'], [`${H1}:8443`, 'port 8443'], [`${H1}:4430`, 'port 4430'], [`${H1}:0443`, 'port 0443'], [H1, 'no port'],
      ['WWW.EUBURS.EU:443', 'uppercase'], [`Www.euburs.eu:443`, 'mixed case'], ['93.184.216.34:443', 'IP literal'], ['127.0.0.1:443', 'loopback literal'], ['[::1]:443', 'IPv6 literal'],
      [`evil.${H1}:443`, 'a subdomain of an allowed host'], [`${H1}.evil.com:443`, 'an allowed host as a prefix'], [`${H1}.:443`, 'trailing dot'], [`a@${H1}:443`, 'userinfo'], ['adakent.edu.tr:443:443', 'two ports'], [':443', 'empty host'], ['/robots.txt', 'a path'], ['http://adakent.edu.tr:443/', 'an absolute URL'],
    ]
    for (const [target, why] of refused) {
      const x = await open(r.port, target)
      t(`refused: ${why} (${JSON.stringify(target)})`, [x.status === 403 && x.err === 'forbidden_host' || x.status === 400, x.status === 200], [true, false])
    }
    const exact = await open(r.port, 'example.com:443')
    t('exact refusal reply for a host not on the list', exact.raw, 'HTTP/1.1 403 Forbidden\r\nx-relay-error: forbidden_host\r\nconnection: close\r\n\r\n')
    const ws = await rawRequest(r.port, `CONNECT ${H1} :443 HTTP/1.1\r\nHost: x\r\nProxy-Authorization: Bearer ${KEY}\r\n\r\n`)
    t('whitespace inside the target is refused (400 from the parser or 403)', [[400, 403].includes(ws.status), ws.status === 200], [true, false])
    t('no DNS lookup and no upstream connection for any refused target', [r.calls.lookup.length, r.calls.connect.length], [0, 0])
    for (const h of HOSTS) {
      const ok = await open(r.port, `${h}:443`)
      t(`positive control: ${h}:443 opens`, ok.status, 200)
      ok.socket.destroy()
      await waitFor(() => idle(r.relay))
    }
    t('every allowed host was looked up by its exact name', r.calls.lookup, HOSTS)
    r.close()
  }

  console.log('DNS: blocked answers refused, the resolved address is what is connected')
  {
    const answers = {
      private10: [{ address: '10.0.0.5', family: 4 }], loopback: [{ address: '127.0.0.1', family: 4 }], linkLocal: [{ address: '169.254.169.254', family: 4 }], cgnat: [{ address: '100.64.0.9', family: 4 }],
      ula: [{ address: 'fd00::1', family: 6 }], v4mapped: [{ address: '::ffff:192.168.1.1', family: 6 }], sixToFour: [{ address: '2002:0808:0808::1', family: 6 }], teredo: [{ address: '2001:0:4136:e378:8000:63bf:3fff:fdd2', family: 6 }],
      mixed: [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.5', family: 4 }],
    }
    for (const [name, list] of Object.entries(answers)) {
      const r = await startRelay({ lookup: R.createSafeLookup((_h, _o, cb) => cb(null, list)) })
      const x = await open(r.port)
      t(`default safe lookup, answer ${name}: 502 address_refused, nothing connected, slot released`, [errOf(x), r.calls.connect.length, await waitFor(() => idle(r.relay))], [[502, 'address_refused'], 0, true])
      r.close()
    }
    {
      const r = await startRelay({ lookup: R.createSafeLookup((_h, _o, cb) => cb(null, PUBLIC)) })
      const x = await open(r.port)
      t('positive control: the same safe lookup with a public answer opens', x.status, 200)
      t('connect was given the RESOLVED address and port 443, and was called once', [r.calls.connect.map(c => [c.host, c.port]), r.calls.lookup], [[['93.184.216.34', 443]], [H1]])
      x.socket.destroy(); r.close()
    }
    {
      const r = await startRelay({ lookup: R.createSafeLookup((_h, _o, cb) => cb(Object.assign(new Error('nx'), { code: 'ENOTFOUND' }))) })
      t('a failed lookup is 502 upstream_connect', errOf(await open(r.port)), [502, 'upstream_connect'])
      t('  slot released', await waitFor(() => idle(r.relay)), true)
      r.close()
    }
  }

  console.log('end-to-end TLS: the relay only carries bytes')
  {
    const seenUp = [], seenDown = []
    const tapped = []
    const site = tls.createServer(SITE_TLS, s => {
      s.on('error', () => {})
      let req = ''
      s.on('data', c => { req += c; if (req.includes('\r\n\r\n')) s.end('HTTP/1.1 200 OK\r\ncontent-length: 17\r\nconnection: close\r\n\r\nBODY-MARK-FROM-WS') })
    })
    await new Promise(r => site.listen(0, '127.0.0.1', r))
    const tap = o => {
      const s = net.connect({ host: '127.0.0.1', port: site.address().port })
      s.on('data', c => seenDown.push(c))
      const w = s.write.bind(s)
      s.write = (c, ...a) => { seenUp.push(Buffer.from(c)); return w(c, ...a) }
      s.on('pipe', () => {})
      tapped.push(s)
      return s
    }
    const r = await startRelay({ connect: tap })
    const x = await open(r.port)
    t('the relay answers 200 and sends nothing else before the client speaks', [x.status, x.raw], [200, 'HTTP/1.1 200 Connection Established\r\nx-relay: duyurular\r\n\r\n'])
    const inner = tls.connect({ socket: x.socket, servername: H1, ca: SITE_TLS.cert, minVersion: 'TLSv1.2' })
    inner.on('error', () => {})
    await new Promise((res, rej) => { inner.once('secureConnect', res); inner.once('error', rej) })
    t('the client verified the SITE certificate through the tunnel (name and chain)', [inner.authorized, inner.getPeerCertificate().subject.CN], [true, 't'])
    let got = ''
    inner.write('GET /PATH-MARK/robots.txt HTTP/1.1\r\nhost: www.euburs.eu\r\nx-secret: SECRET-HEADER\r\n\r\n')
    await new Promise(res => { inner.on('data', c => { got += c }); inner.on('end', res); inner.on('close', res) })
    t('the response came through end to end', got.endsWith('BODY-MARK-FROM-WS'), true)
    const up = Buffer.concat(seenUp), down = Buffer.concat(seenDown)
    t('what the relay forwarded upstream is TLS ciphertext: starts with a handshake record, no plaintext request', [up[0], up.includes('PATH-MARK'), up.includes('SECRET-HEADER'), up.includes('GET /'), up.includes('CONNECT')], [0x16, false, false, false, false])
    t('what came back is ciphertext too (no plaintext body or status line)', [down.includes('BODY-MARK'), down.includes('HTTP/1.1 200 OK')], [false, false])
    t('the upstream socket the relay used is a plain TCP socket (no TLS on the relay side), opened once', [tapped.length, tapped.every(s => s instanceof net.Socket && !(s instanceof tls.TLSSocket)), tapped[0]?.encrypted === undefined], [1, true, true])
    const src = readFileSync(relayPath, 'utf8')
    t('relay source: no tls module, no secure context, no https.request/get, no Host/Via/Forwarded handling', [/node:tls|tls\.connect|createSecureContext|https\.(request|get)|x-forwarded|via:/i.test(src)], [false])
    await waitFor(() => idle(r.relay))
    t('counters released after a normal close', [r.relay.stats().active, r.relay.stats().hostsBusy], [0, []])
    r.close(); site.close()
  }

  console.log('caps: one tunnel per host, concurrency, gap, rate, daily')
  {
    const r = await startRelay()
    const a = await open(r.port, `${H1}:443`)
    const b = await open(r.port, `${H1}:443`)
    t('a second tunnel to the same host while one is open: 429 busy (exact reply)', [a.status, b.raw], [200, 'HTTP/1.1 429 Too Many Requests\r\nx-relay-error: busy\r\nconnection: close\r\n\r\n'])
    const c = await open(r.port, `${H2}:443`)
    t('a different host works at the same time', c.status, 200)
    t('stats show exactly the two open hosts', [r.relay.stats().active, r.relay.stats().hostsBusy.sort()], [2, [H2, H1].sort()])
    a.socket.destroy()
    t('closing the first releases the host slot', await waitFor(() => !r.relay.stats().hostsBusy.includes(H1)), true)
    const d = await open(r.port, `${H1}:443`)
    t('the same host opens again after the release', d.status, 200)
    d.socket.destroy(); c.socket.destroy()
    t('everything released exactly once (active is 0, never negative)', await waitFor(() => idle(r.relay)), true)
    await sleep(50)
    t('  and still 0 a moment later', r.relay.stats().active, 0)
    r.close()
  }
  {
    const r = await startRelay({ limits: { maxConcurrent: 2 } })
    const a = await open(r.port, `${H1}:443`), b = await open(r.port, `${H2}:443`)
    t('max concurrent: the third (another host) is 429 busy', [a.status, b.status, errOf(await open(r.port, `${H3}:443`))], [200, 200, [429, 'busy']])
    a.socket.destroy(); b.socket.destroy()
    await waitFor(() => idle(r.relay))
    const again = await open(r.port, `${H3}:443`)
    t('positive control: after the release a new tunnel opens', again.status, 200)
    again.socket.destroy(); r.close()
  }
  {
    const r = await startRelay({ limits: { hostGapMs: 400 } })
    const a = await open(r.port); a.socket.destroy()
    await waitFor(() => idle(r.relay))
    const t0 = Date.now()
    const b = await open(r.port)
    const waited = Date.now() - t0
    t('min gap between opens to one host: the second open waits (>= ~350 ms) and then succeeds', [b.status, waited >= 350 && waited < 3000], [200, true])
    t('a different host is not delayed by that gap', await (async () => { const s = Date.now(); const c = await open(r.port, `${H2}:443`); c.socket.destroy(); return [c.status, Date.now() - s < 300] })(), [200, true])
    b.socket.destroy(); r.close()
  }
  {
    const r = await startRelay({ limits: { hostGapMs: 2000, gapWaitMaxMs: 100 } })
    const a = await open(r.port); a.socket.destroy()
    await waitFor(() => idle(r.relay))
    t('a gap longer than the wait ceiling: 429 busy, no leaked slot, not counted as an open', [errOf(await open(r.port)), await waitFor(() => idle(r.relay)), r.relay.stats().dayOpens], [[429, 'busy'], true, 1])
    r.close()
  }
  {
    const clock = { v: Date.parse('2026-12-01T10:00:00Z') }
    const r = await startRelay({ now: () => clock.v, limits: { rateMax: 3 } })
    for (let i = 0; i < 3; i++) { const x = await open(r.port); t(`rate cap: open ${i + 1} of 3`, x.status, 200); x.socket.destroy(); await waitFor(() => idle(r.relay)) }
    const over = await open(r.port)
    t('the 4th open inside the window: 429 rate_cap (exact reply)', over.raw, 'HTTP/1.1 429 Too Many Requests\r\nx-relay-error: rate_cap\r\nconnection: close\r\n\r\n')
    t('  refusal leaks no slot', await waitFor(() => idle(r.relay)), true)
    clock.v += 61_000
    const back = await open(r.port)
    t('after the window rolls over it opens again', back.status, 200)
    back.socket.destroy(); r.close()
  }
  {
    const clock = { v: Date.parse('2026-12-01T10:00:00Z') }
    const r = await startRelay({ now: () => clock.v, limits: { dailyCap: 2, rateMax: 1000 } })
    for (let i = 0; i < 2; i++) { const x = await open(r.port); x.socket.destroy(); await waitFor(() => idle(r.relay)) }
    const over = await open(r.port)
    t('daily cap: the 3rd open of the day is 429 daily_cap (exact reply)', over.raw, 'HTTP/1.1 429 Too Many Requests\r\nx-relay-error: daily_cap\r\nconnection: close\r\n\r\n')
    clock.v += 24 * 3600_000
    const next = await open(r.port)
    t('the next day it opens again', next.status, 200)
    next.socket.destroy(); r.close()
  }

  console.log('per-tunnel caps and timeouts release the counters')
  {
    const r = await startRelay({ limits: { maxUpBytes: 1000 } })
    const a = await open(r.port)
    a.socket.write(Buffer.alloc(900, 1))
    await sleep(150)
    t('900 bytes up (under the 1000 cap): tunnel stays open', [a.socket.destroyed, r.relay.stats().active], [false, 1])
    a.socket.write(Buffer.alloc(300, 1))
    t('the upload cap destroys the client side', await Promise.race([a.closed.then(() => true), sleep(3000).then(() => false)]), true)
    t('  and the upstream side, and releases the counters', [await waitFor(() => r.up.conns.every(s => s.destroyed)), await waitFor(() => idle(r.relay))], [true, true])
    t('  the log names up_cap', r.logs.some(l => /err=up_cap/.test(l)), true)
    const again = await open(r.port)
    t('  the host slot is free again', again.status, 200)
    again.socket.destroy(); r.close()
  }
  {
    const r = await startRelay({ limits: { maxUpBytes: 1000 } })
    const x = await rawRequest(r.port, connectText(`${H1}:443`) + 'x'.repeat(2000))
    t('bytes that arrive together with CONNECT (head) count toward the upload cap', [await Promise.race([x.closed.then(() => true), sleep(3000).then(() => false)]), await waitFor(() => idle(r.relay)), r.logs.some(l => /err=up_cap/.test(l))], [true, true, true])
    r.close()
  }
  {
    const up = await plainUpstream(s => { s.write(Buffer.alloc(600, 2)); setTimeout(() => s.write(Buffer.alloc(600, 2)), 100) })
    const r = await startRelay({ limits: { maxDownBytes: 1000 }, upstream: up })
    const x = await open(r.port)
    t('the download cap destroys both sides', [await Promise.race([x.closed.then(() => true), sleep(3000).then(() => false)]), await waitFor(() => up.conns.every(s => s.destroyed))], [true, true])
    t('  counters released, the log names down_cap', [await waitFor(() => idle(r.relay)), r.logs.some(l => /err=down_cap/.test(l))], [true, true])
    r.close(); up.close()
  }
  {
    const r = await startRelay({ limits: { lifetimeMs: 400, idleMs: 5000 } })
    const x = await open(r.port)
    const iv = setInterval(() => { if (!x.socket.destroyed) x.socket.write('a') }, 50)
    t('hard lifetime closes a tunnel even when traffic keeps it busy', await Promise.race([x.closed.then(() => true), sleep(3000).then(() => false)]), true)
    clearInterval(iv)
    t('  counters released, the log names lifetime', [await waitFor(() => idle(r.relay)), r.logs.some(l => /err=lifetime/.test(l))], [true, true])
    r.close()
  }
  {
    const r = await startRelay({ limits: { lifetimeMs: 5000, idleMs: 250 } })
    const x = await open(r.port)
    const t0 = Date.now()
    t('idle timeout closes a silent tunnel', await Promise.race([x.closed.then(() => true), sleep(3000).then(() => false)]), true)
    t('  after about the idle time', Date.now() - t0 >= 200 && Date.now() - t0 < 2500, true)
    t('  counters released, the log names idle', [await waitFor(() => idle(r.relay)), r.logs.some(l => /err=idle/.test(l))], [true, true])
    r.close()
  }
  {
    const r = await startRelay({ connect: () => new net.Socket(), limits: { connectMs: 250 } })
    const x = await open(r.port)
    t('an upstream that never connects: 504 upstream_timeout (exact reply)', x.raw, 'HTTP/1.1 504 Gateway Timeout\r\nx-relay-error: upstream_timeout\r\nconnection: close\r\n\r\n')
    t('  slot released', await waitFor(() => idle(r.relay)), true)
    r.close()
  }
  {
    const dead = net.createServer(); await new Promise(r => dead.listen(0, '127.0.0.1', r)); const port = dead.address().port; await new Promise(r => dead.close(r))
    const r = await startRelay({ connect: () => net.connect({ host: '127.0.0.1', port }) })
    const x = await open(r.port)
    t('a refused upstream connection: 502 upstream_connect (exact reply, no upstream text, no address)', x.raw, 'HTTP/1.1 502 Bad Gateway\r\nx-relay-error: upstream_connect\r\nconnection: close\r\n\r\n')
    t('  slot released', await waitFor(() => idle(r.relay)), true)
    r.close()
  }
  {
    const r = await startRelay({ connect: () => new net.Socket(), limits: { connectMs: 5000 } })
    const s = track(tls.connect({ host: '127.0.0.1', port: r.port, ca: RELAY_TLS.cert }))
    await new Promise(res => s.once('secureConnect', res))
    s.write(connectText(`${H1}:443`))
    await waitFor(() => r.relay.stats().active === 1)
    s.destroy()
    t('client gone mid-connect: counters released', [await waitFor(() => idle(r.relay)), r.logs.some(l => /err=client_closed/.test(l))], [true, true])
    r.close()
  }
  {
    const r = await startRelay()
    const xs = []
    for (const h of HOSTS) xs.push(await open(r.port, `${h}:443`))
    xs[0].socket.destroy(); xs[1].socket.end(); r.up.conns[2].destroy(); xs[3].socket.write(Buffer.alloc(70_000, 1))
    for (const x of xs.slice(4)) x.socket.destroy()
    t('mixed close paths (client destroy, client end, upstream destroy, cap): all released, none twice', [await waitFor(() => idle(r.relay)), (await sleep(100), r.relay.stats().active)], [true, 0])
    t('  exactly one log line per CONNECT', r.logs.length, HOSTS.length)
    r.close()
  }

  console.log('TLS and logs')
  {
    const r = await startRelay()
    const old = await new Promise(res => { const s = tls.connect({ host: '127.0.0.1', port: r.port, ca: RELAY_TLS.cert, maxVersion: 'TLSv1.2' }); s.on('error', () => res('refused')); s.on('secureConnect', () => { s.destroy(); res('connected') }) })
    t('TLS 1.2 is refused (TLS 1.3 minimum)', old, 'refused')
    const pinned = await new Promise(res => { const s = tls.connect({ host: '127.0.0.1', port: r.port, ca: SITE_TLS.cert }); s.on('error', () => res('refused')); s.on('secureConnect', () => { s.destroy(); res('connected') }) })
    t('a client pinning another certificate is refused (the pin is what proves the relay)', pinned, 'refused')
    const big = await rawRequest(r.port, `CONNECT ${H1}:443 HTTP/1.1\r\nHost: x\r\nX-Pad: ${'a'.repeat(9000)}\r\n\r\n`)
    t('a header block over 8192 bytes is not accepted as a tunnel', big.status === 200, false)
    r.close()
  }
  console.log('connections that never send a CONNECT are closed')
  {
    const r = await startRelay({ serverOpts: { handshakeMs: 300, preConnectMs: 600 } })
    const closedWithin = (s, ms) => Promise.race([new Promise(res => { s.on('close', () => res(true)); s.on('error', () => {}) }), sleep(ms).then(() => false)])
    const raw = track(net.connect({ host: '127.0.0.1', port: r.port }))
    t('a TCP connection that never starts TLS is closed within the handshake bound', await closedWithin(raw, 1500), true)
    const idleTls = track(tls.connect({ host: '127.0.0.1', port: r.port, ca: RELAY_TLS.cert, minVersion: 'TLSv1.3' }))
    t('a TLS connection that never sends a request is closed within the pre-CONNECT bound', await closedWithin(idleTls, 2000), true)
    const good = await open(r.port)
    t('positive control: a real CONNECT still opens a tunnel', good.status, 200)
    await sleep(900)
    t('  and the pre-CONNECT timer does not cut an established tunnel', good.socket.destroyed, false)
    r.close()
  }
  console.log('upstream addresses: IPv4 first, then the next on a connect error')
  {
    const two = [{ address: '2606:4700::1111', family: 6 }, { address: '93.184.216.34', family: 4 }, { address: '93.184.216.35', family: 4 }]
    const tried = []
    const r = await startRelay({ lookup: (_h, _o, c) => c(null, two), connect: o => { tried.push(o.host); return o.host === '93.184.216.34' ? net.connect({ host: '127.0.0.1', port: 1 }) : net.connect({ host: '127.0.0.1', port: r.up.port }) } })
    const x = await open(r.port)
    t('first address refused: the next one is tried, IPv4 before IPv6', [x.status, tried], [200, ['93.184.216.34', '93.184.216.35']])
    r.close()
    const tried2 = []
    const r2 = await startRelay({ lookup: (_h, _o, c) => c(null, two), connect: o => { tried2.push(o.host); return net.connect({ host: '127.0.0.1', port: 1 }) } })
    const y = await open(r2.port)
    t('every address failing: 502 upstream_connect after trying all', [y.status, y.err, tried2.length], [502, 'upstream_connect', 3])
    t('  slot released', await waitFor(() => idle(r2.relay)), true)
    r2.close()
  }
  {
    const r = await startRelay()
    const good = await open(r.port)
    good.socket.write('PAYLOAD-MARK-' + 'z'.repeat(100))
    await sleep(100)
    good.socket.destroy()
    await open(r.port, 'example.com:443'); await open(r.port, `${H1}:443`, 'wrong-key-value')
    await waitFor(() => r.logs.length === 3)
    const all = r.logs.join('\n')
    t('one log line per CONNECT (tunnel, refused host, refused auth)', r.logs.length, 3)
    t('log line shape: ISO time, client IP, CONNECT, host or -, status, up, down, ms, err', r.logs.map(l => /^\d{4}-\d\d-\d\dT[\d:.]+Z 127\.0\.0\.1 CONNECT (www\.euburs\.eu|-) \d{3} up=\d+ down=\d+ \d+ms err=\S+$/.test(l)), [true, true, true])
    t('the tunnel line: host, 200, up >= the payload', [/CONNECT www\.euburs\.eu 200 up=(\d+)/.exec(r.logs[0])?.[1] >= 113, / err=client_closed$/.test(r.logs[0])], [true, true])
    t('refusals log "-" for the host and the closed code', [r.logs[1].includes('CONNECT - 403') && r.logs[1].endsWith('err=forbidden_host'), r.logs[2].includes('CONNECT - 407') && r.logs[2].endsWith('err=unauthorized')], [true, true])
    t('no log line contains the key, the wrong key, a header name, the payload or an upstream address', [all.includes(KEY), all.includes('wrong-key-value'), /proxy-authorization/i.test(all), all.includes('PAYLOAD-MARK'), all.includes('93.184.216.34')], [false, false, false, false, false])
    r.close()
  }

  console.log('red-first: break the code in memory and watch the probes fail')
  {
    const src = readFileSync(relayPath, 'utf8')
    const broken = (name, anchor, replacement) => {
      if (!src.includes(anchor)) throw new Error(`red-first anchor missing for ${name}`)
      const p = join(tmp, `broken-${name}.mjs`)
      writeFileSync(p, src.split(anchor).join(replacement))
      return import(pathToFileURL(p).href)
    }
    const probeAllowlist = async mod => {
      const r = await startRelay({ mod })
      const x = await open(r.port, 'example.com:443')
      const ok = x.status === 403 && x.err === 'forbidden_host' && r.calls.connect.length === 0
      x.socket.destroy(); r.close()
      return ok
    }
    const probeUpCap = async mod => {
      const r = await startRelay({ mod, limits: { maxUpBytes: 1000 } })
      const a = await open(r.port)
      a.socket.write(Buffer.alloc(1500, 1))
      const capped = await Promise.race([a.closed.then(() => true), sleep(600).then(() => false)])
      a.socket.destroy(); r.close()
      return capped
    }
    const probeRelease = async mod => {
      const r = await startRelay({ mod, limits: { maxUpBytes: 100 } })
      const a = await open(r.port); a.socket.write(Buffer.alloc(500, 1)); await a.closed
      const ok = await waitFor(() => idle(r.relay), 800)
      r.close()
      return ok
    }
    t('allowlist probe: passes on the real relay', await probeAllowlist(R), true)
    t('allowlist probe: FAILS when the host check is removed (it noticed)', await probeAllowlist(await broken('allow', ' || !allowed.has(tm[1])', '')), false)
    t('upload-cap probe: passes on the real relay', await probeUpCap(R), true)
    t('upload-cap probe: FAILS when the cap is removed (it noticed)', await probeUpCap(await broken('upcap', 'rec.up > L.maxUpBytes', 'rec.up > Infinity')), false)
    t('release probe: passes on the real relay', await probeRelease(R), true)
    t('release probe: FAILS when the slot is not released (it noticed)', await probeRelease(await broken('release', "if (reserved) { reserved = false; hostActive.delete(rec.host); active-- }", '')), false)
  }
} finally {
  for (const s of sockets) s.destroy()
  rmSync(tmp, { recursive: true, force: true })
}

console.log(bad ? `\n${bad} check(s) FAILED` : '\nall checks passed')
process.exit(bad ? 1 : 0)
