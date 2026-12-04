#!/usr/bin/env node
// The boot splash's status-bar decision (utils/splashSeason.js splashBar) and what SplashStatusBar renders from it
// (statusBarFor). Root cause this guards: SplashStatusBar used to return 'dark' whenever the splash was up, and
// screens mounting under the splash after it beat the splash's own 'light' (RN's StatusBar: last mounted wins).
//   node scripts/test-splash-bar.mjs
import { readFileSync } from 'node:fs'
import { splashBar, statusBarFor } from '../utils/splashSeason.js'

let failed = 0
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : ' ' + detail}`) }
const AT = 333
const base = { xmasLaunch: true, clip: 'christmas', playing: true, reduce: false, clipMs: 0, barDarkAt: AT, crossingDark: false, leaving: false }
const bar = o => splashBar({ ...base, ...o })

console.log('\nChristmas binary')
check('undecided launch copy -> light', bar({ playing: false, clip: 'original' }) === 'light')
check('bridge (clip 0 ms, not started) -> light', bar({ clipMs: 0 }) === 'light')
check('clip < 333 ms -> light', bar({ clipMs: AT - 1 }) === 'light')
check('clip >= 333 ms -> dark', bar({ clipMs: AT }) === 'dark' && bar({ clipMs: 4000 }) === 'dark')
check('leaving -> dark', bar({ leaving: true }) === 'dark')
check('Reduce Motion: light throughout, also while leaving (the picture is teal)', bar({ reduce: true, clipMs: 9999 }) === 'light' && bar({ reduce: true, leaving: true }) === 'light')
check('out-of-window (original clip): light before the crossfade midpoint, dark after',
  bar({ clip: 'original' }) === 'light' && bar({ clip: 'original', crossingDark: true }) === 'dark')

console.log('\noriginal season: dark everywhere (identical to today)')
let allDark = true
for (const clip of ['original', 'christmas']) for (const playing of [false, true]) for (const reduce of [null, false, true])
  for (const clipMs of [0, 400]) for (const crossingDark of [false, true]) for (const leaving of [false, true])
    if (splashBar({ ...base, xmasLaunch: false, clip, playing, reduce, clipMs, crossingDark, leaving }) !== 'dark') allDark = false
check('xmasLaunch false -> dark for every input', allDark)

console.log('\nSplashStatusBar mapping')
check("splash up 'light' -> light whatever the screen asks", statusBarFor('light', 'dark') === 'light' && statusBarFor('light', 'light') === 'light')
check("splash up 'dark' -> dark whatever the screen asks", statusBarFor('dark', 'light') === 'dark' && statusBarFor('dark', 'dark') === 'dark')
check("a plain `true` (old context value) stays dark", statusBarFor(true, 'light') === 'dark')
check('splash gone (false) -> the screen\'s own style', statusBarFor(false, 'light') === 'light' && statusBarFor(false, 'dark') === 'dark')

console.log('\nwiring (source)')
const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8')
const sb = read('components/SplashStatusBar.js')
const app = read('App.js')
const boot = read('components/BootSplash.js')
check('SplashStatusBar renders statusBarFor(splashUp, style) and no hard-coded dark', /statusBarFor\(splashUp, style\)/.test(sb) && !/splashUp \? 'dark'/.test(sb))
check('App.js: state starts from SPLASH_LAUNCH_BAR, provider carries it only while the splash is up',
  /useState\(SPLASH_LAUNCH_BAR\)/.test(app) && /Provider value=\{splashUp \? splashBarStyle : false\}/.test(app) && /onBarStyle=\{setSplashBarStyle\}/.test(app))
check('BootSplash: SPLASH_LAUNCH_BAR decided at module eval, bar from splashBar(), both StatusBars use it, reported via onBarStyle',
  /export const SPLASH_LAUNCH_BAR = XMAS_LAUNCH \? 'light' : 'dark'/.test(boot) && /const bar = splashBar\(/.test(boot)
  && (boot.match(/<StatusBar style=\{bar\} \/>/g) || []).length === 2 && /onBarStyle\?\.\(bar\)/.test(boot))

if (failed) { console.error(`\nsplash bar: ${failed} FAILED`); process.exit(1) }
console.log('\nsplash bar: OK')
