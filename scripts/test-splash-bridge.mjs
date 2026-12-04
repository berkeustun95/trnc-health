#!/usr/bin/env node
// The Android Christmas bridge geometry (utils/splashSeason.js bridgeGeometry): at every progress p the launch
// image's emblem and the clip copy's emblem must coincide (centre and radius), start on the launch emblem
// (r 76.8 dp at the box centre) and end at frame 0's (574, 1100, r 360 canvas px) with the identity transform.
//   node scripts/test-splash-bridge.mjs
import { bridgeGeometry } from '../utils/splashSeason.js'

let failed = 0
const near = (a, b) => Math.abs(a - b) < 1e-9
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : ' ' + detail}`) }
const lerp = (a, b, p) => a + (b - a) * p
// RN: transform [translateX, translateY, scale] about the view centre c: q -> T + scale * (q - c) + c,
// the same as T(S(q)) with S about c (the first listed item is applied last).
const apply = (q, c, T, sc) => [T[0] + sc * (q[0] - c[0]) + c[0], T[1] + sc * (q[1] - c[1]) + c[1]]

console.log('\nsplash bridge geometry')
for (const W of [360, 384, 390, 412, 430]) {
  const { k, ox, oy, s0 } = bridgeGeometry(W)
  const c = [W / 2, 500]                                   // box centre = launch emblem centre (cy arbitrary)
  const emblem0 = [c[0] + ox, c[1] + oy]                   // frame 0's emblem centre at identity: (574 k, cy - 180 k)
  check(`W ${W}: frame-0 emblem x is 574 k`, near(emblem0[0], 574 * k))
  let ok = true, detail = ''
  for (const p of [0, 0.1, 0.25, 0.5, 0.75, 1]) {
    const sc = lerp(s0, 1, p)
    const T = [lerp(-s0 * ox, 0, p), lerp(-s0 * oy, 0, p)]
    const first = apply(emblem0, c, T, sc)                 // clip copy's emblem centre
    const firstR = 360 * k * sc
    const m = lerp(1, 1 / s0, p)                           // morph image: emblem at its own centre c, r 76.8
    const morphC = [c[0] + lerp(0, ox, p), c[1] + lerp(0, oy, p)]
    const morphR = 76.8 * m
    const want = p === 0 ? [c[0], c[1]] : null
    if (!near(first[0], morphC[0]) || !near(first[1], morphC[1]) || !near(firstR, morphR)) { ok = false; detail += ` p=${p}` }
    if (want && (!near(first[0], want[0]) || !near(first[1], want[1]) || !near(firstR, 76.8))) { ok = false; detail += ' start' }
    if (p === 1 && (!near(T[0], 0) || !near(T[1], 0) || !near(sc, 1) || !near(firstR, 360 * k))) { ok = false; detail += ' end' }
  }
  check(`W ${W}: emblems coincide at every p, start r 76.8 at centre, end identity`, ok, detail)
}
if (failed) { console.error(`\nsplash bridge: ${failed} FAILED`); process.exit(1) }
console.log('\nsplash bridge: OK')
