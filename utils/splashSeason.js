// Which boot-splash clip plays, and the timings that go with it (Christmas 2026, Berke 2026-12-04).
//
// The SEASON of a binary is its runtime version, read from the NATIVE side (Updates.runtimeVersion): an
// OTA can only reach the same runtime, and the runtime policy is appVersion, so runtime 1.4.4 means "a
// binary that carries the Christmas launch screen and icon". It is never read from an OTA manifest's
// `extra`, which could disagree with the launch art the installed binary really has. app.config.js's
// SEASON must agree with SEASON_BY_RUNTIME: scripts/check-splash-season.mjs (both `ota` chains) and
// scripts/test-season-config.mjs fail on a mismatch.
//
// Pure, no React Native imports, so scripts/test-boot-splash-day.mjs runs it under node.

export const SEASON_BY_RUNTIME = { '1.4.4': 'christmas' }

// Both days inclusive, as localDay() strings ('YYYY-MM-DD' compares lexically). Outside it a
// Christmas binary plays the original clip but keeps the Christmas launch screen and icon.
export const CHRISTMAS_WINDOW = { from: '2026-12-15', to: '2027-01-06' }

// ADA Preview only: ada://splash-preview/<original|christmas|clear> sets this, so the out-of-window
// clip can be checked on the test phone. Honoured only through the preview-binary check.
export const PREVIEW_CLIP_KEY = '@ada_splash_preview_clip'

export function seasonForRuntime(runtime) {
  return (typeof runtime === 'string' && SEASON_BY_RUNTIME[runtime]) || 'original'
}

export function inChristmasWindow(day) {
  return typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) &&
    day >= CHRISTMAS_WINDOW.from && day <= CHRISTMAS_WINDOW.to
}

// 'christmas' | 'original'. Anything unreadable (bad clock, thrown error) is the original clip.
export function pickClip(args) {
  try {
    const { runtime, day, previewBinary, previewClip } = args
    if (seasonForRuntime(runtime) !== 'christmas') return 'original'
    if (previewBinary) return previewClip === 'christmas' || previewClip === 'original' ? previewClip : 'christmas'
    return inChristmasWindow(day) ? 'christmas' : 'original'
  } catch {
    return 'original'
  }
}

// ms into the clip. The clip's own end `D` anchors everything: the wordmark lands 773 ms before it,
// the exit window opens 27 ms after it, HARD_CAP is the bridge + the latest exit + 1390 ms of slack.
export function clipTimings(durationMs, bridgeMs) {
  const EXIT_MAX = durationMs + 277
  const HARD_CAP = bridgeMs + EXIT_MAX + 1390
  return {
    WORD_IN: durationMs - 773,
    EXIT_MIN: durationMs + 27,
    EXIT_MAX,
    EXIT_FADE: 250,
    REDUCED_MIN: 1200,
    HARD_CAP,
    CLIP_WATCHDOG: 1200,
    SAFETY_MS: HARD_CAP,
  }
}

// The original clip's approved timings (Berke 2026-10-24, moved +958 ms for the white clip 2026-10-27),
// kept as literals: the derivation above must reproduce them exactly (test-boot-splash-day.mjs).
export const ORIGINAL_TIMINGS = {
  WORD_IN: 2560,
  EXIT_MIN: 3360,
  EXIT_MAX: 3610,
  EXIT_FADE: 250,
  REDUCED_MIN: 1200,
  HARD_CAP: 5000,
  CLIP_WATCHDOG: 1200,
  SAFETY_MS: 5000,
}

// splash-christmas.mp4: 125 frames at 24 fps. The Android bridge (launch emblem grows into frame 0)
// is 300 ms, a duration from the approved plan.
export const CHRISTMAS_DURATION_MS = 5208
export const CHRISTMAS_BRIDGE_MS = 300
export const CHRISTMAS_TIMINGS = clipTimings(CHRISTMAS_DURATION_MS, CHRISTMAS_BRIDGE_MS)

// ada://splash-preview/original | christmas | clear -> 'original' | 'christmas' | 'clear', else null.
export function parseSplashPreviewLink(url) {
  const m = typeof url === 'string' && /^ada:\/\/splash-preview\/(original|christmas|clear)\/?(\?.*)?(#.*)?$/.exec(url)
  return m ? m[1] : null
}

// The Android bridge's numbers for a screen W dp wide. Frame 0's emblem is the circle (574, 1100) r 360 on
// the 1080x2560 canvas: relative to the clip box's centre (540, 1280) it sits at o = (34, -180) canvas px
// (k = W / 1080 dp per canvas px). The launch emblem is r 76.8 dp at the screen centre = the box centre, so
// the clip's copy starts at scale s0 = 76.8 / (360 k), shifted by T0 = -s0 o. RN applies
// [translateX, translateY, scale] about the view's centre: a box point q lands at T + s (q - centre).
// Everything is linear in the eased progress p (0 = launch, 1 = identity).
export function bridgeGeometry(W) {
  const k = W / 1080
  const ox = 34 * k
  const oy = -180 * k
  const s0 = 76.8 / (360 * k)
  return { k, ox, oy, s0 }
}
