// Events 1C (MAP_NOW): the Android "Şimdi" pin labels as ready-made PNGs, one per app language.
//   node scripts/gen-live-labels.mjs          (writes assets/map/live-labels/, needs headless Chrome on this Mac; downloads nothing)
//
// Why pictures: react-native-maps 1.20.1 draws every custom-child marker into a fixed 100x100 PIXEL bitmap on the new architecture
// (MapMarker.java createDrawable never gets its size), which cut the label. A Marker with the `image` prop is loaded at its natural pixel
// size, so on Android the label is a second marker (components/LiveLabelMarker.js) drawn from these files. iOS keeps the one-marker version.
//
// Look = components/MapEvents.js m.liveLabelText: Inter Bold 11, white on colors.dangerInk, 1 px white border, radius 8, 6 px side padding.
// Inter has no Arabic glyphs: Arabic and Persian use the system Arabic face (Geeza Pro on this Mac; Android falls back to Noto Sans Arabic
// for the same text), shaped by Chrome.
// Each image is as wide as its pill (measured in Chrome, see `width` in the manifest) x 36 dp: the pill at the top, 19 dp of transparent space below it, so with anchor (0.5, 1) on the venue's coordinate the
// pill sits just above the 36 dp disc. Files: now-<language>.png (1x) and @2x @3x @4x. manifest.json records the text, so
// scripts/test-event-now.mjs goes red when the i18n text changes without new pictures.
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync, readFileSync, statSync, rmSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { t, LANG_CODES } from '../constants/i18n.js'
import { colors } from '../constants/theme.js'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT = path.join(root, 'assets/map/live-labels')
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const INTER = path.join(root, 'node_modules/@expo-google-fonts/inter/700Bold/Inter_700Bold.ttf')
export const SIZE = { h: 36, top: 1, pill: 16 }   // dp; bottom space = h - top - pill = 19; the width follows each text (nothing is truncated)
const SCALES = [1, 2, 3, 4]
const ink = colors.dangerInk   // the red of the "Şimdi" tag on cards and the sheet

const slug = lang => lang.toLowerCase()
const rtl = lang => lang === 'Arabic' || lang === 'Persian'

mkdirSync(OUT, { recursive: true })
const tmp = path.join(tmpdir(), `live-labels-${process.pid}`)
mkdirSync(tmp, { recursive: true })
const manifest = { generator: 'scripts/gen-live-labels.mjs', ink, height: SIZE.h, top: SIZE.top, pill: SIZE.pill, font: 11, scales: SCALES, languages: {} }

for (const lang of Object.keys(LANG_CODES)) {
  const text = t('mapNow', lang)
  const css = `@font-face { font-family: InterBold; src: url("${pathToFileURL(INTER).href}"); font-weight: 700 }
html, body { margin: 0; background: transparent; overflow: hidden }
.pill { box-sizing: border-box; display: inline-block; height: ${SIZE.pill}px; padding: 0 6px; border: 1px solid #fff; border-radius: 8px; background: ${ink}; color: #fff;
  font: 700 11px/14px InterBold, "Geeza Pro", "Noto Sans Arabic", sans-serif; white-space: nowrap; direction: ${rtl(lang) ? 'rtl' : 'ltr'} }`
  // Pass 1: the pill's real width (fonts loaded), read back from the DOM.
  const probe = path.join(tmp, `${slug(lang)}-probe.html`)
  writeFileSync(probe, `<!doctype html><meta charset="utf-8"><style>${css}</style><div class="pill" id="p">${text}</div>
<script>document.fonts.load('700 11px InterBold').then(() => document.fonts.ready).then(() => { document.body.setAttribute('data-w', document.getElementById('p').getBoundingClientRect().width) })</script>`)
  const dom = execFileSync(CHROME, ['--headless=new', '--disable-gpu', '--virtual-time-budget=3000', '--dump-dom', pathToFileURL(probe).href], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  const w = Math.ceil(Number(/data-w="([\d.]+)"/.exec(dom)?.[1]))
  if (!Number.isFinite(w) || w < 20) throw new Error(`could not measure the label for ${lang}`)
  const html = `<!doctype html><meta charset="utf-8"><style>${css}
html, body { width: ${w}px; height: ${SIZE.h}px }
.row { position: absolute; top: ${SIZE.top}px; left: 0; width: ${w}px; display: flex; justify-content: center } </style><div class="row"><div class="pill">${text}</div></div>`
  const page = path.join(tmp, `${slug(lang)}.html`)
  writeFileSync(page, html)
  const files = {}
  for (const k of SCALES) {
    const file = `now-${slug(lang)}${k === 1 ? '' : `@${k}x`}.png`
    execFileSync(CHROME, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--default-background-color=00000000', `--force-device-scale-factor=${k}`,
      `--window-size=${w},${SIZE.h}`, `--screenshot=${path.join(OUT, file)}`, pathToFileURL(page).href], { stdio: 'ignore' })
    files[`${k}x`] = { file, bytes: statSync(path.join(OUT, file)).size }
  }
  manifest.languages[lang] = { text, slug: slug(lang), width: w, files }
  console.log(`${lang.padEnd(8)} "${text}"  ${w}dp  ${Object.values(files).map(f => f.bytes).join(' / ')} bytes`)
}
writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
rmSync(tmp, { recursive: true, force: true })
console.log('manifest written; files in', path.relative(root, OUT))
