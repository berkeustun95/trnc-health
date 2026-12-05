#!/usr/bin/env node
// Local test for worker/index.js (/r/<code> scan counter + redirect, /r/<code>.png QR) and worker/qr.js + worker/png.js.
// Run: npm run web:test
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { inflateSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const workerMod = await import(join(ROOT, 'worker', 'index.js'))
const worker = workerMod.default
const { limiterIpKey } = workerMod
const qrmod = await import(join(ROOT, 'worker', 'qr.js'))
const { encode, formatBits, rsRemainder } = qrmod

const realFetch = globalThis.fetch
let rpcCalls = []
let rpcImpl
globalThis.fetch = async (url, init) => { rpcCalls.push({ url, init }); return rpcImpl(url, init) }
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } })

const KEY = 'k'.repeat(40)
const assetHits = []
const limiterKeys = []
let limitOk = true
let pinCalls = 0
const mkEnv = (over = {}) => ({
  SUPABASE_URL: 'https://x.test', SUPABASE_ANON_KEY: 'anon-key', ADA_WORKER_KEY: KEY,
  ASSETS: { fetch: async req => { assetHits.push(req); return new Response('ASSET', { status: 200 }) } },
  QR_RATE_LIMITER: { limit: async ({ key }) => { limiterKeys.push(key); return { success: limitOk } } },
  PIN_RATE_LIMITER: { limit: async () => { pinCalls++; return { success: true } } },
  ...over,
})
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1'
const IPAD = 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1'
const IPOD = 'Mozilla/5.0 (iPod touch; CPU iPhone OS 15_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148'
const CRIOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 CriOS/120.0 Mobile/15E148 Safari/604.1'
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; SM-G985F) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36'
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15'
const IPADOS_DESKTOP = MAC // iPadOS desktop-mode Safari is indistinguishable from this on the server
const WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36'
const BOTS = ['WhatsApp/2.23.20 A', 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)', 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', 'TelegramBot (like TwitterBot)', 'Slackbot-LinkExpanding 1.0']
const APPSTORE = 'https://apps.apple.com/app/id6783996527'
const PLAY = 'https://play.google.com/store/apps/details?id=com.berkeustun95.ada'
const SITE = 'https://getadaapp.com/'
const CODE = 'ABCD2345XY'

// Runs the Worker with a ctx that records waitUntil, then settles it, so a counted scan has finished before we look.
async function run(path, { method = 'GET', ua = IPHONE, ip, env = mkEnv(), ctx = true, extra = {} } = {}) {
  const pending = []
  const c = ctx ? { waitUntil: p => { pending.push(p) } } : undefined
  const headers = { ...(ua ? { 'user-agent': ua } : {}), ...(ip ? { 'cf-connecting-ip': ip } : {}), ...extra }
  const res = await worker.fetch(new Request('https://getadaapp.com' + path, { method, headers }), env, c)
  await Promise.all(pending)
  return res
}
const shape = async res => JSON.stringify([res.status, [...res.headers].sort(), await res.text()])

let n = 0
const test = async (name, fn) => {
  rpcCalls = []; assetHits.length = 0; limiterKeys.length = 0; limitOk = true; pinCalls = 0
  rpcImpl = () => json({ status: 'ok' })
  await fn(); n++; console.log('  ✓ ' + name)
}

// ─── routing + counting ──────────────────────────────────────────────────────
await test('valid code, real GET: counted exactly once, RPC URL + body + worker key header, 302 to App Store', async () => {
  const res = await run('/r/' + CODE, { ip: '203.0.113.7' })
  assert.equal(res.status, 302)
  assert.equal(res.headers.get('location'), APPSTORE)
  assert.equal(rpcCalls.length, 1)
  assert.equal(rpcCalls[0].url, 'https://x.test/rest/v1/rpc/rental_qr_scan')
  assert.equal(rpcCalls[0].init.method, 'POST')
  assert.deepEqual(JSON.parse(rpcCalls[0].init.body), { p_code: CODE })
  assert.equal(rpcCalls[0].init.headers['x-ada-worker-key'], KEY)
  assert.equal(rpcCalls[0].init.headers.apikey, 'anon-key')
  assert.deepEqual(limiterKeys, ['qr:' + CODE + ':203.0.113.7'])
  assert.equal(pinCalls, 0, 'scans must not touch the PIN limiter')
  assert.equal(assetHits.length, 0)
})

await test('query string is ignored: /r/<code>?x=1 still counts once', async () => {
  const res = await run('/r/' + CODE + '?utm=1&x=%00')
  assert.equal(res.status, 302)
  assert.equal(rpcCalls.length, 1)
  assert.deepEqual(JSON.parse(rpcCalls[0].init.body), { p_code: CODE })
})

await test('works without ctx.waitUntil (awaits the RPC), still exactly once', async () => {
  const res = await run('/r/' + CODE, { ctx: false })
  assert.equal(res.status, 302)
  assert.equal(rpcCalls.length, 1)
})

const NEVER = [
  ['HEAD', '/r/' + CODE, { method: 'HEAD' }],
  ...BOTS.map(b => ['bot ' + b.slice(0, 18), '/r/' + CODE, { ua: b }]),
  ['no User-Agent', '/r/' + CODE, { ua: '' }],
  ['9 chars', '/r/ABCD2345X', {}],
  ['11 chars', '/r/ABCD2345XYZ', {}],
  ['lowercase', '/r/abcd2345xy', {}],
  ['mixed case', '/r/ABCD2345xY', {}],
  ['ambiguous 0', '/r/ABCD2345X0', {}],
  ['ambiguous 1', '/r/ABCD2345X1', {}],
  ['ambiguous I', '/r/ABCD2345XI', {}],
  ['ambiguous O', '/r/ABCD2345XO', {}],
  ['percent-encoded letter', '/r/%41BCD2345XY', {}],
  ['extra path', '/r/' + CODE + '/extra', {}],
  ['trailing slash', '/r/' + CODE + '/', {}],
  ['empty code', '/r/', {}],
  ['.png path', '/r/' + CODE + '.png', {}],
  ['.png HEAD', '/r/' + CODE + '.png', { method: 'HEAD' }],
  ['.PNG upper', '/r/' + CODE + '.PNG', {}],
  ['code.png/extra', '/r/' + CODE + '.png/x', {}],
  ['POST', '/r/' + CODE, { method: 'POST' }],
  ['PUT', '/r/' + CODE, { method: 'PUT' }],
  ['OPTIONS', '/r/' + CODE, { method: 'OPTIONS' }],
]
for (const [name, path, opts] of NEVER) {
  await test('never counted: ' + name, async () => {
    await run(path, opts)
    assert.equal(rpcCalls.length, 0)
    assert.equal(limiterKeys.length, 0, 'the limiter is not even asked')
  })
}

await test('never counted: rate limited (limiter asked once, still 302)', async () => {
  limitOk = false
  const res = await run('/r/' + CODE, { ip: '198.51.100.1' })
  assert.equal(res.status, 302)
  assert.equal(limiterKeys.length, 1)
  assert.equal(rpcCalls.length, 0)
})

await test('never counted: Worker key missing or too short (still 302, limiter untouched)', async () => {
  for (const e of [mkEnv({ ADA_WORKER_KEY: undefined }), mkEnv({ ADA_WORKER_KEY: 'short' })]) {
    const res = await run('/r/' + CODE, { env: e })
    assert.equal(res.status, 302)
  }
  assert.equal(rpcCalls.length, 0)
  assert.equal(limiterKeys.length, 0)
})

await test('no rate-limit binding = counts (no-op like PIN_RATE_LIMITER); a throwing limiter does not block', async () => {
  await run('/r/' + CODE, { env: mkEnv({ QR_RATE_LIMITER: undefined }) })
  await run('/r/' + CODE, { env: mkEnv({ QR_RATE_LIMITER: { limit: async () => { throw new Error('x') } } }) })
  assert.equal(rpcCalls.length, 2)
})

await test('other methods: 405 + Allow, never counted', async () => {
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS']) {
    const res = await run('/r/' + CODE, { method })
    assert.equal(res.status, 405, method)
    assert.equal(res.headers.get('allow'), 'GET, HEAD')
    assert.equal(res.headers.get('cache-control'), 'no-store')
  }
  assert.equal(rpcCalls.length, 0)
})

await test('route table: /r and /ru/<x>, /ro/x are NOT the rental handler (fall through to ASSETS); /o is unchanged', async () => {
  for (const p of ['/r', '/ru/ABCD2345XY', '/ro/x', '/rental/ABCD2345XY']) {
    const res = await run(p)
    assert.equal(await res.text(), 'ASSET', p)
  }
  assert.equal(assetHits.length, 4)
  assert.equal(rpcCalls.length, 0)
  const o = await run('/o/7k3q-x9mp')
  assert.equal(o.status, 200)
  assert.match(await o.text(), /ADA sipariş doğrulama/)
  assert.equal(rpcCalls.length, 0)
})

// ─── no oracle: every outcome has the same shape ─────────────────────────────
for (const [label, ua, loc] of [['iPhone', IPHONE, APPSTORE], ['Android', ANDROID, PLAY], ['desktop', WIN, SITE]]) {
  await test(`no oracle (${label}): valid / unknown / invalid / RPC failure / bot / HEAD / limited / no key are indistinguishable`, async () => {
    const variants = []
    const add = async (name, path, opts, impl) => { rpcImpl = impl ?? (() => json({ status: 'ok' })); variants.push([name, await run(path, { ua, ...opts })]) }
    await add('valid ok', '/r/' + CODE, {}, () => json({ status: 'ok' }))
    await add('valid not_found', '/r/' + CODE, {}, () => json({ status: 'not_found' }))
    await add('valid forbidden', '/r/' + CODE, {}, () => json({ status: 'forbidden' }))
    await add('rpc throws', '/r/' + CODE, {}, () => { throw new Error('boom') })
    await add('rpc 500', '/r/' + CODE, {}, () => new Response('nope', { status: 500 }))
    await add('rpc garbage', '/r/' + CODE, {}, () => new Response('<html>', { status: 200 }))
    await add('invalid', '/r/ABCD2345X0', {})
    await add('lowercase', '/r/abcd2345xy', {})
    await add('extra path', '/r/' + CODE + '/x', {})
    await add('empty', '/r/', {})
    await add('HEAD', '/r/' + CODE, { method: 'HEAD' })
    await add('no key', '/r/' + CODE, { env: mkEnv({ ADA_WORKER_KEY: undefined }) })
    limitOk = false
    await add('rate limited', '/r/' + CODE, {})
    limitOk = true
    const ref = await shape(variants[0][1])
    for (const [name, res] of variants) assert.equal(await shape(res), ref, name + ' differs from the valid scan')
    const first = variants[0][1]
    assert.equal(first.status, 302)
    assert.equal(first.headers.get('location'), loc)
    assert.equal(first.headers.get('cache-control'), 'no-store')
    assert.equal(first.headers.get('x-robots-tag'), 'noindex, nofollow')
    assert.equal(first.headers.get('referrer-policy'), 'no-referrer')
    assert.equal(JSON.parse(ref)[2], '', 'no body')
    assert.ok(!first.headers.has('set-cookie'))
  })
}
// the bot variant uses its own UA so its Location follows that UA; same shape otherwise
await test('bot: same status and header names as a real scan; Location depends on the UA only', async () => {
  const real = await run('/r/' + CODE, { ua: WIN })
  const bot = await run('/r/' + CODE, { ua: BOTS[0] })
  assert.equal(rpcCalls.length, 1)
  assert.equal(await shape(bot), await shape(real))
})

await test('User-Agent targets: iPhone/iPad/iPod/CriOS-on-iPhone -> App Store; Android -> Play; Mac, iPadOS desktop mode, Windows, other -> website', async () => {
  const got = {}
  for (const [k, ua] of Object.entries({ IPHONE, IPAD, IPOD, CRIOS, ANDROID, MAC, IPADOS_DESKTOP, WIN, other: 'curl/8.0' })) got[k] = (await run('/r/' + CODE, { ua })).headers.get('location')
  assert.deepEqual(got, { IPHONE: APPSTORE, IPAD: APPSTORE, IPOD: APPSTORE, CRIOS: APPSTORE, ANDROID: PLAY, MAC: SITE, IPADOS_DESKTOP: SITE, WIN: SITE, other: SITE })
})

// ─── the printable QR ────────────────────────────────────────────────────────
function readPng(bytes) {
  assert.deepEqual([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'PNG signature')
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const crcTable = []
  for (let k = 0; k < 256; k++) { let c = k; for (let i = 0; i < 8; i++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcTable.push(c >>> 0) }
  const crc = b => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
  let pos = 8, ihdr, idat = [], types = []
  while (pos < bytes.length) {
    const len = dv.getUint32(pos), type = String.fromCharCode(...bytes.subarray(pos + 4, pos + 8))
    const body = bytes.subarray(pos + 8, pos + 8 + len)
    assert.equal(dv.getUint32(pos + 8 + len), crc(bytes.subarray(pos + 4, pos + 8 + len)), type + ' CRC')
    types.push(type)
    if (type === 'IHDR') ihdr = body
    if (type === 'IDAT') idat.push(body)
    pos += 12 + len
  }
  assert.equal(pos, bytes.length)
  assert.deepEqual(types, ['IHDR', 'IDAT', 'IEND'])
  const w = new DataView(ihdr.buffer, ihdr.byteOffset).getUint32(0), h = new DataView(ihdr.buffer, ihdr.byteOffset).getUint32(4)
  assert.deepEqual([...ihdr.subarray(8)], [1, 0, 0, 0, 0], 'bit depth 1, grayscale, deflate, filter 0, no interlace')
  const raw = inflateSync(Buffer.concat(idat))
  const stride = Math.ceil(w / 8)
  assert.equal(raw.length, (stride + 1) * h)
  const black = (x, y) => { assert.equal(raw[y * (stride + 1)], 0, 'filter byte'); return ((raw[y * (stride + 1) + 1 + (x >> 3)] >> (7 - (x & 7))) & 1) === 0 }
  return { w, h, black }
}
const REF_URL = c => `https://getadaapp.com/r/${c}`

await test('PNG: headers, signature, CRCs, square >= 1000 px, integer module scale, never an RPC', async () => {
  const res = await run('/r/' + CODE + '.png')
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-type'), 'image/png')
  assert.equal(res.headers.get('content-disposition'), `attachment; filename="ada-qr-${CODE}.png"`)
  assert.equal(res.headers.get('cache-control'), 'public, max-age=31536000, immutable')
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
  const png = readPng(new Uint8Array(await res.arrayBuffer()))
  assert.equal(png.w, png.h)
  assert.ok(png.w >= 1000, 'width ' + png.w)
  const qr = encode(REF_URL(CODE), { ecl: 'Q' })
  assert.equal(png.w % (qr.size + 8), 0, `width ${png.w} is an integer multiple of ${qr.size + 8} modules`)
  assert.equal(rpcCalls.length, 0)
  assert.equal(limiterKeys.length, 0)
  console.log(`      (version ${qr.version}, EC Q, mask ${qr.mask}, ${qr.size} modules, ${png.w} px, scale ${png.w / (qr.size + 8)})`)
})

await test('PNG: pixel grid == the encoder matrix; quiet zone and finder patterns are as drawn', async () => {
  const res = await run('/r/' + CODE + '.png')
  const png = readPng(new Uint8Array(await res.arrayBuffer()))
  const qr = encode(REF_URL(CODE), { ecl: 'Q' })
  const scale = png.w / (qr.size + 8)
  for (let y = 0; y < png.h; y++) for (let x = 0; x < png.w; x++) {
    const mx = Math.floor(x / scale) - 4, my = Math.floor(y / scale) - 4
    const want = mx >= 0 && my >= 0 && mx < qr.size && my < qr.size && qr.modules[my][mx]
    if (png.black(x, y) !== want) assert.fail(`pixel ${x},${y} black=${png.black(x, y)} want ${want}`)
  }
  const mod = (mx, my) => png.black((mx + 4) * scale + (scale >> 1), (my + 4) * scale + (scale >> 1))
  for (let i = -4; i < qr.size + 4; i++) for (let q = 0; q < 4; q++) {
    assert.equal(mod(i, -1 - q), false); assert.equal(mod(i, qr.size + q), false)
    assert.equal(mod(-1 - q, i), false); assert.equal(mod(qr.size + q, i), false)
  }
  const FINDER = ['1111111', '1000001', '1011101', '1011101', '1011101', '1000001', '1111111']
  for (const [ox, oy] of [[0, 0], [qr.size - 7, 0], [0, qr.size - 7]]) {
    for (let y = 0; y < 7; y++) assert.equal(FINDER[y], [0, 1, 2, 3, 4, 5, 6].map(x => (mod(ox + x, oy + y) ? '1' : '0')).join(''), `finder at ${ox},${oy} row ${y}`)
  }
  assert.equal(mod(8, qr.size - 8), true, 'dark module')
})

await test('PNG: invalid code -> 404 no-store (no PNG), never an RPC; HEAD has headers and no body', async () => {
  for (const c of ['abcd2345xy', 'ABCD2345X0', 'ABCD2345X', 'ABCD2345XYZ', '']) {
    const res = await run('/r/' + c + '.png')
    assert.equal(res.status, 404, c)
    assert.equal(res.headers.get('cache-control'), 'no-store')
    assert.notEqual(res.headers.get('content-type'), 'image/png')
  }
  const head = await run('/r/' + CODE + '.png', { method: 'HEAD' })
  assert.equal(head.status, 200)
  assert.equal(head.headers.get('content-type'), 'image/png')
  assert.equal((await head.arrayBuffer()).byteLength, 0)
  assert.equal(rpcCalls.length, 0)
})

await test('PNG: same code -> byte-identical file; different code -> different image', async () => {
  const a = new Uint8Array(await (await run('/r/' + CODE + '.png')).arrayBuffer())
  const b = new Uint8Array(await (await run('/r/' + CODE + '.png')).arrayBuffer())
  const c = new Uint8Array(await (await run('/r/ABCD2345XZ.png')).arrayBuffer())
  assert.deepEqual(a, b)
  assert.notDeepEqual(a, c)
})

// ─── the encoder, against things that are not itself ─────────────────────────
await test('encoder: Reed-Solomon vs the published "HELLO WORLD" 1-M vector', () => {
  const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17]
  assert.deepEqual(rsRemainder(data, 10), [196, 35, 39, 119, 235, 215, 231, 226, 93, 23])
})

await test('encoder: format bits vs the published table (L/M/Q/H mask 0, M/Q mask 1)', () => {
  const bin = v => v.toString(2).padStart(15, '0')
  assert.equal(bin(formatBits('M', 0)), '101010000010010')
  assert.equal(bin(formatBits('M', 1)), '101000100100101')
  assert.equal(bin(formatBits('Q', 0)), '011010101011111')
  assert.equal(bin(formatBits('Q', 1)), '011000001101000')
})

const refRequire = createRequire(join(ROOT, 'package.json'))
let RefQR, RefEC
try {
  RefQR = refRequire('qrcode-terminal/vendor/QRCode')
  RefEC = refRequire('qrcode-terminal/vendor/QRCode/QRErrorCorrectLevel')
} catch (e) {
  console.error('  ✗ the independent reference encoder (node_modules/qrcode-terminal, an Expo dependency) is missing: ' + e.message)
  process.exit(1)
}
const refMatrix = (text, version, ecl, mask) => {
  const q = new RefQR(version, RefEC[ecl])
  q.addData(text)
  q.makeImpl(false, mask)
  const size = q.getModuleCount()
  return Array.from({ length: size }, (_, r) => Array.from({ length: size }, (_, c) => !!q.isDark(r, c)))
}
const texts = [REF_URL(CODE), REF_URL('23456789ZZ'), REF_URL('KMNPQRSTUV'), 'HELLO WORLD', 'a', 'https://getadaapp.com/r/' + 'Z'.repeat(10) + '?'.repeat(8)]
await test('encoder: every mask, M and Q, several texts == an independent encoder (qrcode-terminal), module for module', () => {
  let compared = 0
  for (const text of texts) for (const ecl of ['M', 'Q']) for (let mask = 0; mask < 8; mask++) {
    const mine = encode(text, { ecl, mask })
    const ref = refMatrix(text, mine.version, ecl, mask)
    assert.equal(mine.size, ref.length)
    for (let y = 0; y < mine.size; y++) for (let x = 0; x < mine.size; x++) {
      if (mine.modules[y][x] !== ref[y][x]) assert.fail(`${JSON.stringify(text)} ${ecl} v${mine.version} mask ${mask}: module ${x},${y} mine=${mine.modules[y][x]} ref=${ref[y][x]}`)
    }
    compared++
  }
  console.log(`      (${compared} matrices compared)`)
})

await test('encoder: the URL needs v4 at Q (v3 only fits 32 bytes) and v3 at M; the auto mask is the lowest-penalty one', () => {
  assert.equal(REF_URL(CODE).length, 34)
  assert.equal(encode(REF_URL(CODE), { ecl: 'Q' }).version, 4)
  assert.equal(encode(REF_URL(CODE), { ecl: 'M' }).version, 3)
  const auto = encode(REF_URL(CODE), { ecl: 'Q' })
  assert.deepEqual(auto.modules, encode(REF_URL(CODE), { ecl: 'Q', mask: auto.mask }).modules)
  assert.throws(() => encode('x'.repeat(200)), /too long/)
})

// ─── review follow-ups: IPv6 /64 key, prefetch, PNG cache ────────────────────
await test('limiter key: IPv6 callers key on their /64 (expanded, compressed forms), IPv4 and missing IP untouched', async () => {
  const k = limiterIpKey
  assert.equal(k('2001:db8:1:2:aaaa:bbbb:cccc:dddd'), k('2001:db8:1:2:1:2:3:4'), 'same /64, same key')
  assert.notEqual(k('2001:db8:1:2::1'), k('2001:db8:1:3::1'), 'different /64, different key')
  assert.equal(k('2001:db8::1'), '2001:db8:0:0::/64')
  assert.equal(k('2001:db8::1'), k('2001:0db8:0000:0000:ffff::9'))
  assert.equal(k('::1'), '0:0:0:0::/64')
  assert.equal(k('::'), '0:0:0:0::/64')
  assert.equal(k('2001:DB8:0:0:0:0:0:1'), k('2001:db8::2'))
  assert.equal(k('2001:db8:5::'), '2001:db8:5:0::/64')
  assert.equal(k('1:2:3:4:5:6:7::'), '1:2:3:4::/64')
  assert.equal(k('::ffff:203.0.113.7'), '0:0:0:0::/64')
  assert.equal(k('203.0.113.7'), '203.0.113.7')
  assert.equal(k(null), 'unknown')
  assert.equal(k(''), 'unknown')
  await run('/r/' + CODE, { ip: '2001:db8:1:2::abcd' })
  await run('/r/' + CODE, { ip: '2001:db8:1:2:ffff::1' })
  assert.equal(limiterKeys[0], limiterKeys[1], 'two addresses in one /64 hit one limiter key')
  assert.equal(limiterKeys[0], 'qr:' + CODE + ':2001:db8:1:2::/64')
  await run('/r/' + CODE, { ip: '2001:db8:1:3::1' })
  assert.notEqual(limiterKeys[2], limiterKeys[0])
})

await test('prefetch GET (Sec-Purpose / Purpose: prefetch) is never counted and gives the identical response', async () => {
  const normal = await shape(await run('/r/' + CODE, { ip: '203.0.113.7' }))
  rpcCalls.length = 0; limiterKeys.length = 0
  for (const extra of [{ 'sec-purpose': 'prefetch' }, { 'sec-purpose': 'prefetch;prerender' }, { purpose: 'prefetch' }, { purpose: 'Prefetch' }]) {
    assert.equal(await shape(await run('/r/' + CODE, { ip: '203.0.113.7', extra })), normal, JSON.stringify(extra))
  }
  assert.equal(rpcCalls.length, 0)
  assert.equal(limiterKeys.length, 0, 'a prefetch does not even spend limiter budget')
  await run('/r/' + CODE, { ip: '203.0.113.7', extra: { purpose: 'preview' } })
  assert.equal(rpcCalls.length, 1, 'positive control: a non-prefetch Purpose still counts')
})

const mkCache = () => {
  const store = new Map(); const c = { puts: 0, matches: 0 }
  c.match = async req => { c.matches++; const r = store.get(req.url); return r ? r.clone() : undefined }
  c.put = async (req, res) => { c.puts++; store.set(req.url, res) }
  c.store = store
  return c
}
const withCaches = async (cache, fn) => {
  globalThis.caches = { default: cache }
  try { await fn() } finally { delete globalThis.caches }
}

await test('PNG cache: miss renders and puts under the canonical URL, hit is served from cache without re-render, never calls rpc', async () => {
  const cache = mkCache()
  await withCaches(cache, async () => {
    const a = await run('/r/' + CODE + '.png?x=1')
    assert.equal(a.status, 200)
    const bytesA = new Uint8Array(await a.arrayBuffer())
    assert.equal(cache.puts, 1)
    assert.deepEqual([...cache.store.keys()], ['https://getadaapp.com/r/' + CODE + '.png'])
    const marker = new Response('CACHED', { status: 200, headers: { 'Content-Type': 'image/png' } })
    cache.store.set('https://getadaapp.com/r/' + CODE + '.png', marker)
    const b = await run('/r/' + CODE + '.png')
    assert.equal(await b.text(), 'CACHED', 'hit comes from the cache, not a re-render')
    assert.equal(cache.puts, 1, 'a hit does not put again')
    assert.ok(bytesA.length > 100)
  })
  assert.equal(rpcCalls.length, 0)
  assert.equal(limiterKeys.length, 0)
})

await test('PNG cache: HEAD never touches the cache; no `caches` (node) just renders; a throwing cache still serves', async () => {
  const cache = mkCache()
  await withCaches(cache, async () => {
    const h = await run('/r/' + CODE + '.png', { method: 'HEAD' })
    assert.equal(h.status, 200)
    assert.equal(cache.matches + cache.puts, 0)
    const res = await run('/r/' + CODE + '.png', { ctx: false })
    assert.equal(res.status, 200, 'works without ctx.waitUntil too')
  })
  assert.equal(typeof globalThis.caches, 'undefined')
  const plain = await run('/r/' + CODE + '.png')
  assert.equal(plain.status, 200)
  assert.equal(plain.headers.get('content-type'), 'image/png')
  assert.ok((await plain.arrayBuffer()).byteLength > 100)
  const bad = { match: async () => { throw new Error('x') }, put: async () => { throw new Error('y') } }
  await withCaches(bad, async () => { assert.equal((await run('/r/' + CODE + '.png')).status, 200) })
})

// ─── hygiene ─────────────────────────────────────────────────────────────────
await test('worker modules: ESM only, no node: imports, no console, no logging of IP/UA/code', () => {
  const dir = join(ROOT, 'worker')
  for (const f of readdirSync(dir).filter(x => x.endsWith('.js'))) {
    const src = readFileSync(join(dir, f), 'utf8')
    assert.doesNotMatch(src, /from\s+['"]node:|require\(|process\.|\bBuffer\b/, f + ' must be Workers-compatible')
    assert.doesNotMatch(src, /console\./, f + ' must not log')
    for (const m of src.matchAll(/^import .* from '([^']+)'/gm)) assert.match(m[1], /^\.\/(qr|png)\.js$/, f + ' imports ' + m[1])
  }
})

globalThis.fetch = realFetch
console.log(`\n  ${n} rental-QR checks passed`)
