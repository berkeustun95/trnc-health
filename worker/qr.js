// Minimal QR Code encoder for the getadaapp.com Worker: byte mode, versions 1-6, error correction M or Q.
// Pure ESM, no imports, no dependencies (Cloudflare Workers + node). Used only by worker/index.js (/r/<code>.png).
// Validated in scripts/test-web-rental-qr.mjs against a published RS vector, the BCH format-bit table and an
// independent encoder (all 8 masks) so it is not checked against itself only.

const EC_BITS = { M: 0, Q: 3 } // format-info error correction bits (L=1, M=0, Q=3, H=2)

// [EC codewords per block, [[block count, data codewords per block], ...]] — ISO/IEC 18004 table 9.
const BLOCKS = {
  M: { 1: [10, [[1, 16]]], 2: [16, [[1, 28]]], 3: [26, [[1, 44]]], 4: [18, [[2, 32]]], 5: [24, [[2, 43]]], 6: [16, [[4, 27]]] },
  Q: { 1: [13, [[1, 13]]], 2: [22, [[1, 22]]], 3: [18, [[2, 17]]], 4: [26, [[2, 24]]], 5: [18, [[2, 15], [2, 16]]], 6: [24, [[4, 19]]] },
}
const ALIGN = { 1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34] }
const MAX_VERSION = 6

// ─── Reed-Solomon over GF(256), primitive polynomial 0x11D ──────────────────
const EXP = new Uint8Array(512)
const LOG = new Uint8Array(256)
{
  let x = 1
  for (let i = 0; i < 255; i++) {
    EXP[i] = x
    LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11d
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]
}
const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]])

// Generator polynomial (x - a^0)(x - a^1)...(x - a^(n-1)), coefficients from the highest power down, leading 1 omitted.
function rsGenerator(n) {
  const g = new Array(n).fill(0)
  g[n - 1] = 1
  let root = 1
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      g[j] = gfMul(g[j], root)
      if (j + 1 < n) g[j] ^= g[j + 1]
    }
    root = gfMul(root, 2)
  }
  return g
}

export function rsRemainder(data, n) {
  const g = rsGenerator(n)
  const rem = new Array(n).fill(0)
  for (const b of data) {
    const f = b ^ rem.shift()
    rem.push(0)
    for (let i = 0; i < n; i++) rem[i] ^= gfMul(g[i], f)
  }
  return rem
}

// ─── format information: BCH(15,5), generator 0x537, mask 0x5412 ───────────
export function formatBits(ecl, mask) {
  const data = (EC_BITS[ecl] << 3) | mask
  let rem = data
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537)
  return ((data << 10) | rem) ^ 0x5412
}

const MASKS = [
  (i, j) => (i + j) % 2 === 0,
  (i) => i % 2 === 0,
  (i, j) => j % 3 === 0,
  (i, j) => (i + j) % 3 === 0,
  (i, j) => (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0,
  (i, j) => ((i * j) % 2) + ((i * j) % 3) === 0,
  (i, j) => (((i * j) % 2) + ((i * j) % 3)) % 2 === 0,
  (i, j) => (((i + j) % 2) + ((i * j) % 3)) % 2 === 0,
]

// ─── data codewords ─────────────────────────────────────────────────────────
function dataCapacity(version, ecl) {
  return BLOCKS[ecl][version][1].reduce((s, [n, d]) => s + n * d, 0)
}

export function dataCodewords(bytes, version, ecl) {
  const cap = dataCapacity(version, ecl) * 8
  const bits = []
  const put = (v, len) => { for (let i = len - 1; i >= 0; i--) bits.push((v >>> i) & 1) }
  put(0b0100, 4)
  put(bytes.length, 8)
  for (const b of bytes) put(b, 8)
  put(0, Math.min(4, cap - bits.length))
  while (bits.length % 8) bits.push(0)
  const out = []
  for (let i = 0; i < bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8).join(''), 2))
  for (let pad = 0xec; out.length < cap / 8; pad ^= 0xec ^ 0x11) out.push(pad)
  return out
}

// Split into blocks, add EC per block, interleave data then EC codewords.
export function interleave(data, version, ecl) {
  const [ecLen, groups] = BLOCKS[ecl][version]
  const blocks = []
  let pos = 0
  for (const [count, len] of groups) {
    for (let i = 0; i < count; i++) {
      const d = data.slice(pos, pos + len)
      pos += len
      blocks.push({ d, e: rsRemainder(d, ecLen) })
    }
  }
  const out = []
  const maxLen = Math.max(...blocks.map(b => b.d.length))
  for (let i = 0; i < maxLen; i++) for (const b of blocks) if (i < b.d.length) out.push(b.d[i])
  for (let i = 0; i < ecLen; i++) for (const b of blocks) out.push(b.e[i])
  return out
}

// ─── matrix ─────────────────────────────────────────────────────────────────
function buildFunctionPatterns(version) {
  const size = version * 4 + 17
  const mod = Array.from({ length: size }, () => new Array(size).fill(false))
  const fn = Array.from({ length: size }, () => new Array(size).fill(false))
  const set = (x, y, dark) => { mod[y][x] = dark; fn[y][x] = true }
  for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0) }
  const finder = (cx, cy) => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx, y = cy + dy
        if (x < 0 || y < 0 || x >= size || y >= size) continue
        set(x, y, Math.max(Math.abs(dx), Math.abs(dy)) !== 2 && Math.max(Math.abs(dx), Math.abs(dy)) !== 4)
      }
    }
  }
  finder(3, 3); finder(size - 4, 3); finder(3, size - 4)
  const pos = ALIGN[version]
  for (const cy of pos) {
    for (const cx of pos) {
      if ((cx === 6 && cy === 6) || (cx === 6 && cy === pos[pos.length - 1]) || (cx === pos[pos.length - 1] && cy === 6)) continue
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1)
    }
  }
  return { size, mod, fn, set }
}

function drawFormat(p, ecl, mask) {
  const bits = formatBits(ecl, mask)
  const bit = i => ((bits >>> i) & 1) === 1
  const { size, set } = p
  for (let i = 0; i <= 5; i++) set(8, i, bit(i))
  set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8))
  for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i))
  for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i))
  for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i))
  set(8, size - 8, true)
}

function penalty(m) {
  const n = m.length
  let score = 0
  const lines = []
  for (let i = 0; i < n; i++) {
    lines.push(m[i].slice())
    lines.push(m.map(r => r[i]))
  }
  for (const line of lines) {
    let run = 1
    for (let i = 1; i <= n; i++) {
      if (i < n && line[i] === line[i - 1]) run++
      else { if (run >= 5) score += 3 + (run - 5); run = 1 }
    }
    const s = line.map(b => (b ? '1' : '0')).join('')
    for (const pat of ['10111010000', '00001011101']) {
      for (let i = s.indexOf(pat); i >= 0; i = s.indexOf(pat, i + 1)) score += 40
    }
  }
  for (let y = 0; y < n - 1; y++) for (let x = 0; x < n - 1; x++) {
    if (m[y][x] === m[y][x + 1] && m[y][x] === m[y + 1][x] && m[y][x] === m[y + 1][x + 1]) score += 3
  }
  let dark = 0
  for (const r of m) for (const b of r) if (b) dark++
  const total = n * n
  score += (Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * 10
  return score
}

// encode(text, { ecl: 'Q' | 'M', mask?: 0-7 }) -> { version, ecl, mask, size, modules: boolean[][] } (modules[row][col], true = dark).
// `mask` forces a mask (tests); otherwise the lowest-penalty mask wins (first on a tie). Picks the smallest version that fits.
export function encode(text, { ecl = 'Q', mask } = {}) {
  if (!BLOCKS[ecl]) throw new Error('ecl must be M or Q')
  const bytes = new TextEncoder().encode(text)
  let version = 1
  while (version <= MAX_VERSION && bytes.length > dataCapacity(version, ecl) - 2) version++
  if (version > MAX_VERSION) throw new Error('text too long for versions 1-' + MAX_VERSION)
  const codewords = interleave(dataCodewords(bytes, version, ecl), version, ecl)

  const base = buildFunctionPatterns(version)
  const { size, fn } = base
  // reserve the format areas so the data walk skips them (real bits are drawn per mask below)
  drawFormat(base, ecl, 0)
  const data = base.mod.map(r => r.slice())
  let i = 0
  const total = codewords.length * 8
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j
        const upward = ((right + 1) & 2) === 0
        const y = upward ? size - 1 - vert : vert
        if (!fn[y][x] && i < total) {
          data[y][x] = ((codewords[i >>> 3] >>> (7 - (i & 7))) & 1) === 1
          i++
        }
      }
    }
  }

  const build = m => {
    const out = data.map(r => r.slice())
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (!fn[y][x] && MASKS[m](y, x)) out[y][x] = !out[y][x]
    const p = { size, set: (x, y, d) => { out[y][x] = d } }
    drawFormat(p, ecl, m)
    return out
  }
  let best = mask, modules
  if (mask === undefined) {
    let bestScore = Infinity
    for (let m = 0; m < 8; m++) {
      const cand = build(m)
      const s = penalty(cand)
      if (s < bestScore) { bestScore = s; best = m; modules = cand }
    }
  } else {
    modules = build(mask)
  }
  return { version, ecl, mask: best, size, modules }
}

// Pixel rows for the PNG: quiet zone (4 modules) all round, each module `scale` pixels square, 1 = black.
export function toPixelRows(qr, scale, quiet = 4) {
  const w = (qr.size + quiet * 2) * scale
  const rows = []
  for (let y = 0; y < w; y++) {
    const row = new Uint8Array(w)
    const my = Math.floor(y / scale) - quiet
    if (my >= 0 && my < qr.size) {
      for (let x = 0; x < w; x++) {
        const mx = Math.floor(x / scale) - quiet
        if (mx >= 0 && mx < qr.size && qr.modules[my][mx]) row[x] = 1
      }
    }
    rows.push(row)
  }
  return { width: w, height: w, rows }
}
