#!/usr/bin/env node
// The season switch in app.config.js (Christmas 2026), resolved the way EAS resolves it (no APP_VARIANT).
//   node scripts/test-season-config.mjs
// SEASON 'christmas': icon, adaptive foreground/background, splash plugin options, the top-level splash and
//   the version point at the Christmas files, which exist; the themed monochrome icon is today's.
// SEASON 'original': the seasonal part of the config deep-equals scripts/fixtures/splash-original-season.json
//   (captured from main at 831a90de), every file it names is byte-identical to the originals list, the
//   BootSplash original-clip requires equal the captured ones, and ORIGINAL_TIMINGS equals the captured literals.
// The last two also run under 'christmas': the original path must stay what it was.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, existsSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deepStrictEqual } from 'node:assert'
import { ORIGINAL_TIMINGS } from '../utils/splashSeason.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const fixture = JSON.parse(readFileSync(join(ROOT, 'scripts/fixtures/splash-original-season.json'), 'utf8'))
const originals = new Map(readFileSync(join(ROOT, 'scripts/fixtures/splash-originals-sha256.txt'), 'utf8').trim().split('\n').map(l => {
  const [sha, ...rest] = l.trim().split(/\s+/)
  return ['./' + rest.join(' '), sha]
}))

let failed = 0
const check = (name, fn) => {
  try { fn(); console.log(`  ✓ ${name}`) } catch (e) { failed++; {
    // node's deep-equal diff marks only the differing lines with '+ ' (actual) / '- ' (expected): name those.
    const msg = String(e.message).split('\n')
    const diff = msg.filter(l => /^\s*[+-] (?!actual)/.test(l))
    console.log(`  ✗ ${name}\n      ${(diff.length ? diff : msg).slice(0, 8).join('\n      ')}`)
  } }
}
const eq = (got, want) => deepStrictEqual(got, want)

const season = readFileSync(join(ROOT, 'app.config.js'), 'utf8').match(/^const SEASON = '([^']+)'$/m)?.[1]
const env = { ...process.env }
delete env.APP_VARIANT
const out = execFileSync('npx', ['expo', 'config', '--type', 'public', '--json'], { cwd: ROOT, env, encoding: 'utf8', maxBuffer: 1 << 24 })
const c = JSON.parse(out.slice(out.indexOf('{')))
const plugin = c.plugins.find(p => Array.isArray(p) && p[0] === 'expo-splash-screen')
const seasonal = {
  icon: c.icon, splash: c.splash, backgroundColor: c.backgroundColor, androidStatusBar: c.androidStatusBar,
  androidAdaptiveIcon: c.android.adaptiveIcon, splashPlugin: plugin,
}
const sha = f => createHash('sha256').update(readFileSync(join(ROOT, f))).digest('hex')
const X = './assets/brand/xmas-2026/'

console.log(`\nseason config (SEASON '${season}')`)
check("SEASON is 'christmas' or 'original'", () => eq(['christmas', 'original'].includes(season), true))
check('the monochrome (themed) icon is today\'s file', () => {
  eq(c.android.adaptiveIcon.monochromeImage, './assets/brand/v2/monochrome-icon.png')
  eq(sha('assets/brand/v2/monochrome-icon.png'), originals.get('./assets/brand/v2/monochrome-icon.png'))
})
check('no APP_VARIANT: not the Preview variant', () => eq(c.extra?.appVariant, undefined))

if (season === 'christmas') {
  check('version 1.4.4', () => eq(c.version, '1.4.4'))
  check('icon', () => eq(c.icon, X + 'icon.png'))
  check('adaptive icon: foreground, background image + colour, monochrome', () => eq(c.android.adaptiveIcon, {
    foregroundImage: X + 'adaptive-icon.png', backgroundImage: X + 'adaptive-background.png', backgroundColor: '#094546',
    monochromeImage: './assets/brand/v2/monochrome-icon.png',
  }))
  check('expo-splash-screen plugin options, both platforms', () => eq(plugin, ['expo-splash-screen', {
    backgroundColor: '#094546',
    android: { image: X + 'splash-icon.png', imageWidth: 288, backgroundColor: '#094546' },
    ios: { image: X + 'splash-christmas-ios.png', resizeMode: 'cover', enableFullScreenImage_legacy: true, backgroundColor: '#094546' },
  }]))
  check('top-level splash (Expo Go manifest)', () => eq(c.splash, { image: X + 'splash-icon.png', resizeMode: 'contain', backgroundColor: '#094546' }))
  check('app canvas colour and status bar stay today\'s (no teal under screens)', () => {
    eq(c.backgroundColor, fixture.seasonal.backgroundColor); eq(c.androidStatusBar, fixture.seasonal.androidStatusBar)
  })
  check('every Christmas file exists', () => {
    const files = [c.icon, c.android.adaptiveIcon.foregroundImage, c.android.adaptiveIcon.backgroundImage, c.splash.image, plugin[1].android.image, plugin[1].ios.image,
      X + 'splash-christmas.mp4', X + 'splash-christmas-first.jpg', X + 'splash-christmas-last.jpg', X + 'morph-android@3x.png']
    const missing = files.filter(f => !existsSync(join(ROOT, f)))
    eq(missing, [])
  })
} else {
  check('seasonal config deep-equals the 831a90de snapshot', () => eq(seasonal, fixture.seasonal))
  check('every file the seasonal config names is byte-identical to the originals', () => {
    const names = [c.icon, c.splash.image, c.android.adaptiveIcon.foregroundImage, plugin[1].android.image, plugin[1].ios.image]
    const bad = names.filter(f => sha(f.slice(2)) !== originals.get(f))
    eq(bad, [])
  })
}

console.log('\noriginal path (both seasons)')
const splash = readFileSync(join(ROOT, 'components/BootSplash.js'), 'utf8')
check('BootSplash original-clip requires equal the 831a90de ones', () => {
  const req = Object.fromEntries([...splash.matchAll(/^const (CLIP|VIDEO|FIRST|LAST|WORDMARK) = (require\('[^']+'\))/gm)].map(m => [m[1], m[2]]))
  eq(req, fixture.bootSplashRequires)
  const morph = [...splash.matchAll(/require\('(\.\.\/assets\/splash\/morph[^']+)'\)/g)].map(m => m[1])
  eq(morph, fixture.morphRequires)
})
check('ORIGINAL_TIMINGS equal the captured 831a90de literals', () => eq(ORIGINAL_TIMINGS, fixture.originalTimings))

if (failed) { console.error(`\nseason config: ${failed} FAILED`); process.exit(1) }
console.log('\nseason config: OK')
