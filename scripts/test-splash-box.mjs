#!/usr/bin/env node
// The Christmas clip's box and the transform-free Christmas path (replaces the retired bridge-geometry test):
// (i) every layer that draws Christmas art takes its box from the ONE pure clipBox(); (ii) the Christmas path
// has no `transform` (the bridge is opacity only, and the original clip's zoom is guarded by `X ? {} : ...`).
//   node scripts/test-splash-box.mjs
import { readFileSync } from 'node:fs'
import { clipBox } from '../utils/splashSeason.js'

let failed = 0
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : ' ' + detail}`) }
const src = readFileSync(new URL('../components/BootSplash.js', import.meta.url), 'utf8')
const count = (re, text = src) => (text.match(re) || []).length

console.log('\nclipBox (pure)')
for (const [W, cy] of [[360, 400], [390, 422], [384, 426.5], [412, 450]]) {
  const b = clipBox(W, cy)
  check(`W ${W}, cy ${cy}: left 0, width W, height W*2560/1080, centred on cy`,
    b.left === 0 && b.width === W && b.height === W * 2560 / 1080 && Math.abs(b.top + b.height / 2 - cy) < 1e-9, JSON.stringify(b))
}

console.log('\nevery Christmas layer uses the one box (BootSplash.js)')
check('clipBox(W, cy) is computed exactly once', count(/clipBox\(/g) === 2 /* import + call */ && count(/= clipBox\(W, cy\)/g) === 1)
check('the clip container spreads the box', count(/position: 'absolute', \.\.\.box/g) >= 2, 'container + iOS launch copy')
check('both MorphFrame copies (undecided + playing) receive the box', count(/<MorphFrame [^>]*box=\{box\}/g) === 2)
check('first / last / reduce-motion stills and the WebP fill the box through `layer`', count(/style=\{layer\}/g) >= 4)
check('layer is built from box.width / box.height', /const layer = \{[^}]*width: box\.width, height: box\.height/.test(src))
check('the video gets box.width / box.height', /<ClipVideo [^>]*cw=\{box\.width\} ch=\{box\.height\}/.test(src))
check('no second hand-rolled box (no `cy - ch / 2`, no `W * CLIP_H`)', !/cy - ch \/ 2|W \* CLIP_H|CLIP_H/.test(src))

console.log('\nno transform on the Christmas path')
const ZOOM = "...(X ? {} : { transform: [{ scale: zoom }] })"
check('the only `transform` in BootSplash is the original clip zoom, guarded by `X ? {} : …`', count(/transform/g) === 1 && src.includes(ZOOM), `found ${count(/transform/g)}`)
check('no translateX / translateY / bridge geometry left', !/translate[XY]|bridgeGeometry|bridgeP/.test(src))
check('the bridge animates the teal copy`s opacity (morph) with the native driver',
  /Animated\.timing\(morph, \{ toValue: 0, duration: CHRISTMAS_BRIDGE_MS, easing: Easing\.out\(Easing\.cubic\), useNativeDriver: true \}\)/.test(src))

if (failed) { console.error(`\nsplash box: ${failed} FAILED`); process.exit(1) }
console.log('\nsplash box: OK')
