#!/usr/bin/env node
// Christmas-splash season guard (Berke 2026-12-04), in both `ota` chains.
//   node scripts/check-splash-season.mjs [--production]
// (a) app.config.js SEASON equals what the app derives from the version (utils/splashSeason.js
//     SEASON_BY_RUNTIME[version] ?? 'original'): a config/JS mismatch would give a binary with one season's
//     launch art and the other season's clip.
// (b) --production (the `ota` chain): refuse when APP_VARIANT=preview is in the environment, so a Preview-flavoured
//     bundle is never published to production.
// (c) the Preview-only clip override is gated ONLY through the channel + appVariant check
//     (utils/previewTools.js CAN_RESET_ONBOARDING, imported as PREVIEW_BINARY), so it cannot ride a
//     production OTA onto a production binary.
// SPLASH_SEASON_ROOT points the reads at a scratch copy (red-first checks).
import { readFileSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = process.env.SPLASH_SEASON_ROOT || resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = rel => readFileSync(join(ROOT, rel), 'utf8')
const production = process.argv.includes('--production')
const problems = []

const config = read('app.config.js')
const season = config.match(/^const SEASON = '([^']+)'$/m)?.[1]
const version = config.match(/^    version: '([^']+)',$/m)?.[1]
const bySrc = read('utils/splashSeason.js').match(/SEASON_BY_RUNTIME = (\{[^}]*\})/)?.[1]
let byRuntime = null
try { byRuntime = bySrc ? JSON.parse(bySrc.replace(/'/g, '"')) : null } catch {}
if (!season || !version || !byRuntime) {
  problems.push(`(a) could not read SEASON (${season}), version (${version}) or SEASON_BY_RUNTIME (${bySrc})`)
} else {
  const want = byRuntime[version] ?? 'original'
  if (season !== want) problems.push(`(a) app.config.js SEASON '${season}' but version ${version} maps to '${want}' in utils/splashSeason.js SEASON_BY_RUNTIME`)
}

if (production && process.env.APP_VARIANT === 'preview') {
  problems.push('(b) APP_VARIANT=preview is set: a production OTA must not be published from a Preview-flavoured environment')
}

const splash = read('components/BootSplash.js')
const tools = read('utils/previewTools.js')
const gate = /export const CAN_RESET_ONBOARDING = Updates\.channel === 'preview' && Constants\.expoConfig\?\.extra\?\.appVariant === 'preview'/
if (!gate.test(tools)) problems.push("(c) utils/previewTools.js: CAN_RESET_ONBOARDING is no longer the channel === 'preview' && appVariant === 'preview' check")
if (!/import \{ CAN_RESET_ONBOARDING as PREVIEW_BINARY \} from '\.\.\/utils\/previewTools'/.test(splash)) {
  problems.push('(c) components/BootSplash.js must import CAN_RESET_ONBOARDING as PREVIEW_BINARY')
}
for (const m of splash.matchAll(/previewBinary\s*:\s*([^,\s}]+)/g)) {
  if (m[1] !== 'PREVIEW_BINARY') problems.push(`(c) BootSplash.js passes previewBinary: ${m[1]} (only PREVIEW_BINARY is allowed)`)
}
for (const fn of ['chooseClip', 'applySplashPreviewLink']) {
  const i = splash.search(new RegExp(`(async )?function ${fn}\\(`))
  if (i < 0) { problems.push(`(c) BootSplash.js: ${fn} not found`); continue }
  const body = splash.slice(i, i + 700)
  const keyAt = body.indexOf('PREVIEW_CLIP_KEY')
  const gateAt = body.indexOf('PREVIEW_BINARY')
  if (keyAt >= 0 && (gateAt < 0 || (fn === 'applySplashPreviewLink' && gateAt > keyAt))) {
    problems.push(`(c) BootSplash.js ${fn} reads/writes PREVIEW_CLIP_KEY without PREVIEW_BINARY gating it first`)
  }
  if (fn === 'chooseClip' && !/PREVIEW_BINARY\s*\?\s*await AsyncStorage\.getItem\(PREVIEW_CLIP_KEY\)/.test(body)) {
    problems.push('(c) BootSplash.js chooseClip must read PREVIEW_CLIP_KEY only as PREVIEW_BINARY ? await AsyncStorage.getItem(...)')
  }
}
// Every other mention of the key sits in one of those two functions (or the import).
const ranges = ['chooseClip', 'applySplashPreviewLink'].map(fn => {
  const i = splash.search(new RegExp(`(async )?function ${fn}\\(`))
  return [i, i + 700]
})
for (const m of splash.matchAll(/PREVIEW_CLIP_KEY/g)) {
  const line = splash.slice(splash.lastIndexOf('\n', m.index) + 1, splash.indexOf('\n', m.index))
  if (/^\s*ORIGINAL_TIMINGS/.test(line)) continue
  if (!ranges.some(([from, to]) => m.index >= from && m.index < to)) problems.push('(c) BootSplash.js uses PREVIEW_CLIP_KEY outside chooseClip / applySplashPreviewLink: ' + line.trim())
}

if (problems.length) {
  console.error('check-splash-season: REFUSED\n' + problems.map(p => '  - ' + p).join('\n'))
  process.exit(1)
}
console.log(`check-splash-season: OK (SEASON ${season}, version ${version}${production ? ', production' : ''})`)
