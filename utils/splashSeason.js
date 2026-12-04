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

// NOT a start date (Berke 2026-12-04): the Christmas clip plays on any local day up to and including `to`
// (inclusive; localDay() strings, 'YYYY-MM-DD' compares lexically); from the day after, the original clip plays
// (a Christmas binary keeps the Christmas launch screen and icon). `floor` is only a sanity check for a wrong
// clock: no 1.4.4 binary can exist before it, so an earlier day (1970 after a dead battery) counts as a bad
// clock and plays the original.
export const CHRISTMAS_WINDOW = { floor: '2026-12-01', to: '2027-01-06' }

// ADA Preview only: ada://splash-preview/<original|christmas|clear> sets this, so the out-of-window
// clip can be checked on the test phone. Honoured only through the preview-binary check.
export const PREVIEW_CLIP_KEY = '@ada_splash_preview_clip'

export function seasonForRuntime(runtime) {
  return (typeof runtime === 'string' && SEASON_BY_RUNTIME[runtime]) || 'original'
}

export function inChristmasWindow(day) {
  return typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) &&
    day >= CHRISTMAS_WINDOW.floor && day <= CHRISTMAS_WINDOW.to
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

// splash-christmas.mp4: 125 frames at 24 fps. The Android bridge (the plain teal launch copy fades out over
// frame 0) is 300 ms, a duration from the approved plan.
export const CHRISTMAS_DURATION_MS = 5208
export const CHRISTMAS_BRIDGE_MS = 300
export const CHRISTMAS_TIMINGS = clipTimings(CHRISTMAS_DURATION_MS, CHRISTMAS_BRIDGE_MS)

// ada://splash-preview/original | christmas | clear -> 'original' | 'christmas' | 'clear', else null.
export function parseSplashPreviewLink(url) {
  const m = typeof url === 'string' && /^ada:\/\/splash-preview\/(original|christmas|clear)\/?(\?.*)?(#.*)?$/.exec(url)
  return m ? m[1] : null
}

// The clip's box on a screen W dp wide whose splash centre is at cy: edge to edge, 1080x2560 scaled to W, centred
// vertically on cy. ONE function for every layer that draws Christmas art (the first still, the video, the last
// still, the iOS launch copy and the Android bridge), so they can never disagree by a pixel and nothing needs a
// transform to line up.
export const CLIP_CANVAS = { w: 1080, h: 2560 }
export function clipBox(W, cy) {
  const height = W * CLIP_CANVAS.h / CLIP_CANVAS.w
  return { left: 0, top: cy - height / 2, width: W, height }
}

// The status-bar icon style the boot splash wants ('light' | 'dark') for one moment of its life. The original
// season is dark everywhere. A Christmas binary: light on the teal launch copy, the bridge and the first
// `barDarkAt` ms of the Christmas clip (its top is teal), dark from then on and while leaving; Reduce Motion's
// still is teal until it leaves; an original clip on a Christmas binary is light until the teal copy's
// crossfade passes its midpoint (`crossingDark`).
export function splashBar({ xmasLaunch, clip, playing, reduce, clipMs, barDarkAt, crossingDark, leaving }) {
  if (!xmasLaunch) return 'dark'
  if (!playing) return 'light'
  if (clip === 'christmas') {
    if (reduce === true) return 'light'
    return leaving || clipMs >= barDarkAt ? 'dark' : 'light'
  }
  return crossingDark ? 'dark' : 'light'
}

// What SplashStatusBar renders: while the splash is up (`splashUp` is its wanted style, 'light' | 'dark'; false
// when it is not) every screen under it shows the SPLASH's style, then its own. Any truthy value that is not
// 'light' stays dark, which is exactly how a plain `true` behaved before the context carried a style.
export function statusBarFor(splashUp, style) {
  return splashUp ? (splashUp === 'light' ? 'light' : 'dark') : style
}
