#!/usr/bin/env node
// Bakes the landmark photos at the top of Home (constants/homeLandmark.js) and measures the clock on them.
//
//   node scripts/bake-home-landmarks.mjs <folder with the originals>   bake, then measure
//   npm run landmark:check                                            measure the committed files only
//
// Originals (Wikimedia Commons, credits in constants/homeLandmark.js): han.jpg, window.jpg, salamis.jpg, kantara.jpg, golden.jpg
import { existsSync, readFileSync, statSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import { landmarkFrame, LANDMARK_ASPECT, LANDMARK_FADE, LANDMARK_LOOK, SHADE_BELOW, SHADE_SOLID } from '../utils/landmarkFrame.js'

const OUT = resolve(dirname(fileURLToPath(import.meta.url)), '../assets/landmark')
const W = 1080, H = W * LANDMARK_ASPECT
// left, top, width in the original; height = width * LANDMARK_ASPECT
const CROPS = {
  nicosia:   ['han.jpg', 1798, 0, 4527],
  kyrenia:   ['window.jpg', 0, 180, 2448],
  famagusta: ['salamis.jpg', 400, 0, 2600],
  iskele:    ['kantara.jpg', 750, 360, 2900],
  karpaz:    ['golden.jpg', 0, 480, 1408],
}
const file = (r, night) => join(OUT, `${r}-${night ? 'night' : 'day'}.webp`)

const src = process.argv[2]
if (src) {
  const alpha = Buffer.alloc(W * H)
  const from = H - LANDMARK_FADE * W
  for (let y = 0; y < H; y++) alpha.fill(Math.round(255 * Math.min(1, Math.max(0, (H - 1 - y) / (H - 1 - from)))), y * W, (y + 1) * W)
  for (const [r, [name, left, top, width]] of Object.entries(CROPS)) for (const night of [false, true]) {
    let im = sharp(join(src, name), { limitInputPixels: false }).rotate()
      .extract({ left, top, width, height: Math.floor(width * LANDMARK_ASPECT) }).resize(W, H, { fit: 'fill' }).removeAlpha()
    if (night) im = sharp(await im.png().toBuffer()).modulate({ saturation: 0.75 }).linear(0.42, 0)
    await sharp(await im.png().toBuffer()).joinChannel(alpha, { raw: { width: W, height: H, channels: 1 } })
      .webp({ quality: 62, alphaQuality: 90, effort: 6 }).toFile(file(r, night))
  }
  const sh = 64, px = Buffer.alloc(sh * 4)
  for (let y = 0; y < sh; y++) px[y * 4 + 3] = Math.round(255 * Math.min(1, (1 - (y + 0.5) / sh) / (1 - SHADE_SOLID)))
  await sharp(px, { raw: { width: 1, height: sh, channels: 4 } }).resize(4, sh, { kernel: 'nearest', fit: 'fill' }).png().toFile(join(OUT, 'clock-shade.png'))
}

const lin = c => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }
const lum = (r, g, b) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
const INK = { light: 1, dark: 0 }
const FLOOR = 3   // status-bar icons are large bold glyphs and symbols

const SIZES = [[320, 20], [320, 24], [360, 24], [360, 32], [360, 52], [375, 20], [375, 50], [384, 36], [390, 47], [393, 59], [412, 24], [412, 48], [430, 59], [440, 62]]
let bad = 0, bytes = 0
for (const [r, look] of Object.entries(LANDMARK_LOOK)) for (const night of [false, true]) {
  if (!existsSync(file(r, night))) { console.error(`missing ${file(r, night)}`); process.exit(1) }
  bytes += statSync(file(r, night)).size
  const { data, info } = await sharp(readFileSync(file(r, night))).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const ink = INK[night ? 'light' : look.dayBar], out = []
  for (const [w, inset] of SIZES) {
    const f = landmarkFrame(w, inset)
    if (f.imageH < f.height - 0.01 || f.imageW < w - 0.01) { bad++; console.error(`${r} ${w}/${inset}: photo does not cover the top`) }
    const k = info.width / f.imageW, shadeH = inset + SHADE_BELOW, ls = []
    // The clock and icon row: a 16pt band ending 4pt above the bottom of the status bar, left and right thirds.
    for (let y = Math.max(2, inset - 20); y < inset - 4; y++) for (let x = 14; x < w - 14; x++) {
      if (x > w * 0.36 && x < w * 0.68) continue
      const px = Math.min(info.width - 1, Math.floor((x - f.imageLeft) * k)), py = Math.min(info.height - 1, Math.floor((f.imageH - f.height + y) * k))
      const i = (py * info.width + px) * 3
      const a = night ? 0 : look.shade * Math.min(1, (1 - y / shadeH) / (1 - SHADE_SOLID))
      ls.push(lum(data[i] * (1 - a), data[i + 1] * (1 - a), data[i + 2] * (1 - a)))
    }
    // The hardest 5% of the row for this ink.
    ls.sort((a, b) => a - b)
    const c = ratio(ink, ls[Math.floor(ls.length * (ink ? 0.95 : 0.05))])
    if (c < FLOOR) bad++
    out.push(`${w}/${inset} ${c.toFixed(1)}${c < FLOOR ? '!' : ''}`)
  }
  console.log(`${r} ${night ? 'night' : 'day'} (${night ? 'white' : look.dayBar === 'light' ? 'white' : 'dark'} icons, ${Math.round(statSync(file(r, night)).size / 1024)} KB): ${out.join('  ')}`)
}
console.log(`${Object.keys(LANDMARK_LOOK).length * 2} photos, ${Math.round(bytes / 1024)} KB; clock contrast floor ${FLOOR}:1 (width/status bar)`)
if (bad) { console.error(`${bad} problem(s)`); process.exit(1) }
