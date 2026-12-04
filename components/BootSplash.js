import React, { useEffect, useMemo, useRef, useState } from 'react'
import { View, Text, Image, Animated, Easing, StyleSheet, Platform, AccessibilityInfo, Dimensions, useWindowDimensions } from 'react-native'
import { requireOptionalNativeModule } from 'expo'
import Constants from 'expo-constants'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { StatusBar } from 'expo-status-bar'
import { font, colors, motion } from '../constants/theme'
import { t } from '../constants/i18n'
import { BOOT_SPLASH_LIVE } from '../constants/flags'
import AsyncStorage from '@react-native-async-storage/async-storage'
import * as Updates from 'expo-updates'
import { BOOT_SPLASH_KEY, localDay, shouldPlaySplash, splashRecord } from '../utils/bootSplashDay'
import {
  ORIGINAL_TIMINGS, CHRISTMAS_TIMINGS, CHRISTMAS_BRIDGE_MS, PREVIEW_CLIP_KEY,
  seasonForRuntime, pickClip, parseSplashPreviewLink, bridgeGeometry,
} from '../utils/splashSeason'
import { CAN_RESET_ONBOARDING as PREVIEW_BINARY } from '../utils/previewTools'

// ─── Boot splash: the Oli & Maki gate clip, played ONCE ───────────────────────
//
// Berke's white clip (splash-white-final.mp4, 2026-10-27), 3.33 s at 1080x2560: 1.0 s of the v2
// logo turning into the gate, then his Oli & Maki clip recoloured from mint to white; logo and
// gate at the vertical centre. Two paths:
// - VIDEO_PATH (a binary with expo-splash-screen + expo-video, 1.4.2+): the native splash (the v2
//   logo on white) is held until this component's first still has drawn, then the mp4 plays
//   through expo-video. Every way out of the native splash is bounded, see hideNativeSplash().
// - Otherwise (every shipped binary before 1.4.2): the same clip as an animated WebP through
//   expo-image, native in every binary that receives an OTA, behind a "morph" frame.
// Vault 2026-10-24_boot-splash.md.

// The clip's own background, baked into its pixels: a literal, not a theme token that could drift from it.
const BG = '#FFFFFF'
const CLIP = require('../assets/splash/gate-video.webp')
const VIDEO = require('../assets/splash/gate-video.mp4')
const FIRST = require('../assets/splash/gate-video-first.jpg')
const LAST = require('../assets/splash/gate-video-last.jpg')
const WORDMARK = require('../assets/splash/wordmark.png')
const CLIP_W = 1080
const CLIP_H = 2560

// ─── Christmas 2026 (store build 1.4.4, Berke 2026-12-04) ───────────────────────────────
// The binary's season is its runtime version (utils/splashSeason.js): read from the NATIVE side, so it
// always matches the launch art the installed binary has. A dev bundle has no runtime: its config version.
// Only a Christmas binary has the teal launch screen; every other binary runs the code below as before.
const TEAL = '#094546'
const XMAS_VIDEO = require('../assets/brand/xmas-2026/splash-christmas.mp4')
const XMAS_FIRST = require('../assets/brand/xmas-2026/splash-christmas-first.jpg')
const XMAS_LAST = require('../assets/brand/xmas-2026/splash-christmas-last.jpg')
const XMAS_MORPH = require('../assets/brand/xmas-2026/morph-android.png')
const RUNTIME = typeof Updates.runtimeVersion === 'string'
  ? Updates.runtimeVersion
  : __DEV__ ? Constants.expoConfig?.version : null
// The clip this launch plays, finalised in claimSplash() (reads the date + the Preview override).
let launchClip = 'original'
// Where Oli & Maki's last frame stops being solid art, as a share of the clip's height (measured on
// splash-christmas-last.jpg: solid to 0.82, a faint shadow to 0.84, clean white below).
const XMAS_ART_END = 0.84
// The status-bar icons go from light to dark once the top of the clip is white: the mean luminance of
// the top 120 px of the 1088x2560 video (ffmpeg crop, gray, per frame) first passes mid-grey (128) at
// frame 8 (132), i.e. 8 / 24 s = 333 ms into the clip, and is 255 from frame 12 (500 ms).
const XMAS_BAR_DARK_AT = 333

// ─── Which first frame ──────────────────────────────────────────────────────
// No shipped binary has expo-splash-screen yet, so the native splash hides on the first JS
// frame and this one starts as a copy of it ("morph", Berke 2026-10-23). A binary that has the
// modules (1.4.2; Expo Go) draws the same copy over ITS native frame (the v2 logo on white). The
// clip's frame 0 is that logo, so the copy hands over to it with no fade (Berke 2026-10-27).
const devPath = __DEV__ ? process.env.EXPO_PUBLIC_SPLASH_PATH : undefined
const HAS_VIDEO_MODULES = !!requireOptionalNativeModule('ExpoSplashScreen') && !!requireOptionalNativeModule('ExpoVideo')
const VIDEO_PATH = devPath ? devPath === 'native' : HAS_VIDEO_MODULES
// WebP path: Android before 12 draws no icon splash, and the geometry below was measured on Android
// 13 only, so no morph there. VIDEO_PATH: the plugin's white + splash-icon.png frame is drawn on
// iOS and on every Android (androidx core-splashscreen draws the same icon below 12; unmeasured).
const MORPH = VIDEO_PATH || Platform.OS === 'ios' || Platform.Version >= 31
const IS_PREVIEW = Constants.expoConfig?.extra?.appVariant === 'preview'
// A Christmas binary with the video modules: teal launch copy, Christmas bridge/clip in the window.
const XMAS_LAUNCH = seasonForRuntime(RUNTIME) === 'christmas' && VIDEO_PATH

// 1.4.1 native frame. Android 12+: the v2 adaptive-icon foreground centred on white; it draws
// 288 dp wide, centred on the SCREEN (SM-G985F / Android 13, measured 2026-10-26; the OEM icon
// mask is not copied). The RN window is shorter than the screen there, hence `cy` below. iOS: the v2 splash-icon.png,
// `contain`, a screen-width square. Goes away with stage A.
// 1.4.2 (VIDEO_PATH): the plugin draws splash-icon.png on white on both platforms (iOS legacy full-screen
// image view, contain; Android 288 dp slot, centred on the screen), and morph-ios@3x.png is that
// file downscaled, so it serves both, Android just drawn 288 dp wide.
const MORPH_ANDROID_W = 288
const MORPH_IMAGE = VIDEO_PATH || Platform.OS === 'ios'
  ? require('../assets/splash/morph-ios.png')
  : IS_PREVIEW ? require('../assets/splash/morph-android-preview.png') : require('../assets/splash/morph-android.png')
// Logo width as a share of each morph image, and of the clip's frame 0 (measured from the files).
// The native logo has one size (288 dp slot on Android, a screen-width square on iOS) and the clip
// scales with the screen, so the clip starts scaled to the native logo and eases to its own size
// while the logo turns into the gate (×1.00 on the S20+'s 384 dp, ×1.33 on every iPhone).
const MORPH_LOGO = VIDEO_PATH || Platform.OS === 'ios' ? 0.4915 : IS_PREVIEW ? 0.5606 : 0.5884
const CLIP_LOGO = 398 / 1080
const LOGO_TO_GATE = 1000

// The copy of the native launch frame. Christmas binary: teal, and on Android the emblem in a white disc
// (morph-android, 288 dp), on iOS the clip's first frame edge to edge. `bridge` (Android Christmas clip
// only) grows the emblem into the clip's frame 0 while `first` fades in over it (see XMAS bridge below).
function MorphFrame({ opacity, W, cx, cy, ch, onLoad, xmas, bridge }) {
  const bg = xmas ? TEAL : colors.card
  const ios = Platform.OS === 'ios'
  return (
    <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: bg, opacity }]}>
      {ios && xmas
        // The launch image is 1080x2560 on a full-screen view with scaleAspectFill: scale W / 1080, centred
        // vertically. iPhone 14 (390x844): 0.3611, 390x924, top -40 = cy - ch / 2 (cy = 422), the clip's own box.
        ? <Image source={XMAS_FIRST} fadeDuration={0} onLoad={onLoad} onError={onLoad} style={{ position: 'absolute', left: 0, top: cy - ch / 2, width: W, height: ch }} />
        : ios
          ? <Image source={MORPH_IMAGE} fadeDuration={0} onLoad={onLoad} onError={onLoad} resizeMode="contain" style={{ position: 'absolute', left: 0, top: cy - W / 2, width: W, height: W }} />
          : bridge
            ? <>
                <Animated.Image source={XMAS_FIRST} fadeDuration={0} style={{ position: 'absolute', left: 0, top: cy - ch / 2, width: W, height: ch, opacity: bridge.firstOpacity, transform: bridge.first }} />
                <Animated.Image source={XMAS_MORPH} fadeDuration={0} onLoad={onLoad} onError={onLoad} style={{ position: 'absolute', left: cx - MORPH_ANDROID_W / 2, top: cy - MORPH_ANDROID_W / 2, width: MORPH_ANDROID_W, height: MORPH_ANDROID_W, opacity: bridge.morphOpacity, transform: bridge.morph }} />
              </>
            : <Image source={xmas ? XMAS_MORPH : MORPH_IMAGE} fadeDuration={0} onLoad={onLoad} onError={onLoad} style={{ position: 'absolute', left: cx - MORPH_ANDROID_W / 2, top: cy - MORPH_ANDROID_W / 2, width: MORPH_ANDROID_W, height: MORPH_ANDROID_W }} />}
    </Animated.View>
  )
}

function useReduceMotion() {
  const [on, setOn] = useState(null)
  useEffect(() => {
    let alive = true
    // Undecided after 100 ms = animate; never start animating and then snap.
    const timer = setTimeout(() => { if (alive) setOn(v => v ?? false) }, 100)
    AccessibilityInfo.isReduceMotionEnabled().then(v => { if (alive) setOn(prev => prev ?? v) }).catch(() => {})
    return () => { alive = false; clearTimeout(timer) }
  }, [])
  return on
}

// expo-image is native from 1.3.0; requiring its entry where it is missing kills the app at
// launch, so App.js renders this only when the module exists, and the entry is require()d
// inside a function, never at module scope (check-native-import-safety). The video path needs
// expo-video and expo-splash-screen instead, not expo-image.
const HAS_IMAGE = !!requireOptionalNativeModule('ExpoImage')
export const SPLASH_AVAILABLE = VIDEO_PATH || HAS_IMAGE
// On in ADA Preview before it is on for everyone: the Previewed code is then main itself, so the
// "Nothing Previewed stays off main" lineage never waits on a flag commit (Berke 2026-10-25).
export const SPLASH_ON = BOOT_SPLASH_LIVE || IS_PREVIEW

// ─── Native splash hold (VIDEO_PATH only) ───────────────────────────────────
// Held from module eval until this component has drawn its own first frame (the MorphFrame copy of
// the native frame, so the swap is invisible). A held native
// splash covers every touch, so every way out is bounded: the first still drawn, finish() (itself
// capped by HARD_CAP once mounted), a skipped launch (claimSplash false), and SAFETY_MS from module
// eval for the cases where nothing mounts (claimSplash hangs, play never resolves).
const HOLD_NATIVE = SPLASH_ON && VIDEO_PATH
const SAFETY_MS = XMAS_LAUNCH ? CHRISTMAS_TIMINGS.SAFETY_MS : ORIGINAL_TIMINGS.SAFETY_MS
let nativeHidden = false
function hideNativeSplash() {
  if (nativeHidden) return
  nativeHidden = true
  try { Promise.resolve(require('expo-splash-screen').hideAsync()).catch(() => {}) } catch {}
}
function holdNativeSplash() {
  try {
    const SplashScreen = require('expo-splash-screen')
    SplashScreen.setOptions({ fade: true, duration: 200 })
    Promise.resolve(SplashScreen.preventAutoHideAsync()).catch(() => {})
  } catch {}
}
if (HOLD_NATIVE) {
  holdNativeSplash()
  setTimeout(hideNativeSplash, SAFETY_MS)
} else if (VIDEO_PATH) {
  // Flag off: iOS re-shows the native splash on an RN reload and a prior preventAutoHide persists.
  hideNativeSplash()
}

// Christmas binary: the Christmas clip inside the window, the original outside it; ADA Preview can force
// either (ada://splash-preview/...). Any failure is the original clip.
async function chooseClip(day) {
  try {
    if (!XMAS_LAUNCH) return 'original'
    const previewClip = PREVIEW_BINARY ? await AsyncStorage.getItem(PREVIEW_CLIP_KEY) : null
    return pickClip({ runtime: RUNTIME, day, previewBinary: PREVIEW_BINARY, previewClip })
  } catch {
    return 'original'
  }
}

// ada://splash-preview/original | christmas | clear, ADA Preview only: sets the clip override and re-arms
// today's play, so the next cold start shows it. A production binary ignores the link.
export async function applySplashPreviewLink(url) {
  const clip = parseSplashPreviewLink(url)
  if (!clip || !PREVIEW_BINARY) return false
  try {
    if (clip === 'clear') await AsyncStorage.removeItem(PREVIEW_CLIP_KEY)
    else await AsyncStorage.setItem(PREVIEW_CLIP_KEY, clip)
    await AsyncStorage.removeItem(BOOT_SPLASH_KEY)
  } catch {}
  return true
}

// Should this cold start play the clip? Records the play at once, so a launch killed mid-clip
// does not replay it the same day. A storage failure skips: the launch is then exactly as before.
export async function claimSplash(build) {
  try {
    const day = localDay()
    if (!shouldPlaySplash(await AsyncStorage.getItem(BOOT_SPLASH_KEY), day, build)) {
      // BootSplash is never mounted for a skipped launch, so release the native splash here.
      if (HOLD_NATIVE) hideNativeSplash()
      return false
    }
    await AsyncStorage.setItem(BOOT_SPLASH_KEY, splashRecord(day, build))
    launchClip = await chooseClip(day)
    return true
  } catch {
    if (HOLD_NATIVE) hideNativeSplash()
    return false
  }
}
let ExpoImage
function loadExpoImage() {
  if (ExpoImage === undefined) ExpoImage = !VIDEO_PATH && HAS_IMAGE ? require('expo-image').Image : null
  return ExpoImage
}
let ExpoVideo
function loadExpoVideo() {
  if (ExpoVideo === undefined) ExpoVideo = require('expo-video')
  return ExpoVideo
}

// Defined outside BootSplash so a re-render never remounts the player. Created only for a
// playing, non-Reduce-Motion launch. The player and view hold the last frame after the end.
// Reports the clip's own position and end, so the wordmark and exit follow what is on screen
// rather than the wall clock (a 1.4.1 iPhone played the clip slower than real time and the exit
// cut Oli mid-pop, Berke 2026-10-28). `onFail` hands timing back to the wall-clock fallback.
function ClipVideo({ source, top, cw, ch, startPaused, go, onShown, onProgress, onEnd, onFail }) {
  const { useVideoPlayer, VideoView } = loadExpoVideo()
  const player = useVideoPlayer(source, p => {
    p.muted = true
    p.loop = false
    p.audioMixingMode = 'mixWithOthers'
    p.showNowPlayingNotification = false
    p.staysActiveInBackground = false
    p.timeUpdateEventInterval = 0.1
    if (!startPaused) p.play()
  })
  // The Android Christmas bridge decodes the clip first and starts it when the bridge ends.
  useEffect(() => { if (startPaused && go) player.play() }, [go, player])
  useEffect(() => {
    const subs = [
      player.addListener('statusChange', ({ status }) => { if (status === 'error') onFail() }),
      player.addListener('timeUpdate', ({ currentTime }) => onProgress(currentTime)),
      player.addListener('playToEnd', onEnd),
    ]
    return () => subs.forEach(s => s.remove())
  }, [player])
  return (
    <VideoView
      player={player}
      contentFit="cover"
      nativeControls={false}
      allowsPictureInPicture={false}
      allowsFullscreen={false}
      surfaceType="textureView"
      onFirstFrameRender={onShown}
      pointerEvents="none"
      style={{ position: 'absolute', left: 0, top, width: cw, height: ch }}
    />
  )
}

// ms into the clip. The clip runs 3.33 s and holds its last frame. The logo-to-gate second puts
// the old clip 958 ms later, so its approved beats move by that much. VIDEO_PATH reads them off the
// player's position and end; the WebP path, Reduce Motion and a clip that never reports a frame
// fall back to the wall clock from `shownAt`.
// The values live in utils/splashSeason.js: ORIGINAL_TIMINGS (literals, WORD_IN 2560, EXIT_MIN 3360, EXIT_MAX 3610,
// EXIT_FADE 250, REDUCED_MIN 1200, HARD_CAP 5000, CLIP_WATCHDOG 1200) and CHRISTMAS_TIMINGS, derived from the
// 5.21 s clip. The exit starts once the clip has landed on its end (EXIT_MIN) plus up to EXIT_MAX - EXIT_MIN
// for the app to be ready. Whatever happens (the clip never decodes, onDisplay never fires), the splash is gone
// HARD_CAP after it mounts: while it is up it takes every touch and holds back the force-update notice.
// Durations here are Berke's approved timings (original 2026-10-24, moved +958 ms for the white clip, approved
// on device 2026-10-27; the 300 ms Christmas bridge from the plan 2026-12-04), not motion tokens.
const HARD_CAP_MOUNT = XMAS_LAUNCH ? CHRISTMAS_TIMINGS.HARD_CAP : ORIGINAL_TIMINGS.HARD_CAP

// `play` is null while App is still asking claimSplash(): only the copy of the native frame shows,
// so a skipped launch looks exactly like one without a splash.
export default function BootSplash({ play, ready, lang, fontsLoaded, onDone }) {
  const { width: W, height: H } = useWindowDimensions()
  const insets = useSafeAreaInsets()
  // Android's window height is shorter than the screen (779 vs 853 dp on the S20+) while the
  // root draws full-screen; the native frame is centred on the screen.
  const cy = Platform.OS === 'android' ? Dimensions.get('screen').height / 2 : H / 2
  const reduce = useReduceMotion()
  // The clip this launch plays (claimSplash has finalised it before play turns true).
  const X = !!play && launchClip === 'christmas'
  const T = X ? CHRISTMAS_TIMINGS : ORIGINAL_TIMINGS
  const androidBridge = X && Platform.OS === 'android' && reduce !== true
  const ExpoImage = loadExpoImage()
  const morph = useRef(new Animated.Value(1)).current
  const word = useRef(new Animated.Value(0)).current
  const exit = useRef(new Animated.Value(1)).current
  const startScale = MORPH ? (Platform.OS === 'ios' ? W : MORPH_ANDROID_W) * MORPH_LOGO / (CLIP_LOGO * W) : 1
  const zoom = useRef(new Animated.Value(startScale)).current
  const [shownAt, setShownAt] = useState(null)
  // True once the clip has drawn a real frame (not the watchdog): from then on its position times
  // the wordmark and its end times the exit.
  const [clipDriven, setClipDriven] = useState(false)
  const [clipEnded, setClipEnded] = useState(false)
  const clipFailed = useRef(false)
  const wordIn = useRef(false)
  const [firstShown, setFirstShown] = useState(false)
  const readyAt = useRef(null)
  const done = useRef(false)
  const [leaving, setLeaving] = useState(false)
  // Christmas Android bridge: one value p 0 -> 1 drives the grow; Christmas status bar and the crossfade
  // out of the Christmas launch copy (an original clip on a Christmas binary) use the two flags.
  const bridgeP = useRef(new Animated.Value(0)).current
  const bridgeStarted = useRef(false)
  const [bridgeDone, setBridgeDone] = useState(false)
  const [barDark, setBarDark] = useState(false)
  const [crossingDark, setCrossingDark] = useState(false)
  const crossStarted = useRef(false)
  const crossTimer = useRef(null)
  useEffect(() => () => clearTimeout(crossTimer.current), [])
  // The Android bridge: frame 0's emblem grows from the launch emblem (geometry and the transform-order
  // reasoning in bridgeGeometry, checked by scripts/test-splash-bridge.mjs). The morph image takes the
  // same path (its emblem is at its centre).
  const bridge = useMemo(() => {
    const { ox, oy, s0 } = bridgeGeometry(W)
    const lerp = (a, b) => bridgeP.interpolate({ inputRange: [0, 1], outputRange: [a, b] })
    return {
      first: [{ translateX: lerp(-s0 * ox, 0) }, { translateY: lerp(-s0 * oy, 0) }, { scale: lerp(s0, 1) }],
      firstOpacity: lerp(0, 1),
      morph: [{ translateX: lerp(0, ox) }, { translateY: lerp(0, oy) }, { scale: lerp(1, 1 / s0) }],
      morphOpacity: lerp(1, 0),
    }
  }, [W, bridgeP])

  const finish = () => {
    if (done.current) return
    done.current = true
    if (HOLD_NATIVE) hideNativeSplash()
    setLeaving(true)
    Animated.timing(exit, { toValue: 0, duration: T.EXIT_FADE, easing: Easing.in(Easing.cubic), useNativeDriver: true })
      .start(() => onDone?.())
  }

  const releaseNative = HOLD_NATIVE ? hideNativeSplash : undefined

  const showWord = () => {
    if (wordIn.current) return
    wordIn.current = true
    Animated.timing(word, { toValue: 1, duration: 300, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start()
  }
  const onClipShown = () => {
    if (!clipFailed.current) setClipDriven(true)
    // The bridge's end starts the clocks (the clip plays from then); a clip decoded during it must not.
    if (!androidBridge) setShownAt(t0 => t0 ?? Date.now())
    if (HOLD_NATIVE) hideNativeSplash()
  }
  const onClipFail = () => {
    clipFailed.current = true
    setClipDriven(false)
    setShownAt(t0 => t0 ?? Date.now())
    if (HOLD_NATIVE) hideNativeSplash()
  }
  const onClipProgress = s => {
    if (s * 1000 >= T.WORD_IN) showWord()
    if (X && s * 1000 >= XMAS_BAR_DARK_AT) setBarDark(true)
  }
  const onClipEnd = () => { showWord(); setClipEnded(true) }

  useEffect(() => {
    const timer = setTimeout(finish, HARD_CAP_MOUNT)
    return () => clearTimeout(timer)
  }, [])

  useEffect(() => {
    if (ready && readyAt.current == null) readyAt.current = Date.now()
  }, [ready])

  // Reduce Motion: no clip, the last frame + wordmark; the clock starts when that frame is up.
  useEffect(() => {
    if (reduce === true) { word.setValue(1); zoom.setValue(1) }
  }, [reduce])

  // The still under the morph copy is the clip's frame 0 at the native logo's size: swap, no fade.
  // A Christmas binary: iOS's launch copy IS frame 0 (swap); the Android Christmas clip hands over through
  // its bridge; an original clip (or Reduce Motion's picture) differs from the teal copy, so that one fades
  // out over motion.base (opacity only, safe under Reduce Motion) instead of a hard teal-to-white swap.
  useEffect(() => {
    if (!(firstShown || shownAt != null)) return
    if (androidBridge) return
    if (!XMAS_LAUNCH || (X && Platform.OS === 'ios' && reduce !== true)) { morph.setValue(0); return }
    if (crossStarted.current) return
    crossStarted.current = true
    // Status-bar icons flip to dark at the fade's midpoint, not its start.
    crossTimer.current = setTimeout(() => setCrossingDark(true), motion.base / 2)
    Animated.timing(morph, { toValue: 0, duration: motion.base, easing: Easing.in(Easing.cubic), useNativeDriver: true }).start()
  }, [firstShown, shownAt])

  // Android Christmas clip: once the first still is up the launch emblem grows into frame 0 (300 ms, plan-defined, deliberately not motion.base), then
  // the clip starts. Bounded: a still that never reports still starts it after 800 ms.
  const startBridge = () => {
    if (bridgeStarted.current) return
    bridgeStarted.current = true
    Animated.timing(bridgeP, { toValue: 1, duration: CHRISTMAS_BRIDGE_MS, easing: Easing.out(Easing.cubic), useNativeDriver: true })
      .start(() => { morph.setValue(0); setBridgeDone(true); setShownAt(t0 => t0 ?? Date.now()) })
  }
  useEffect(() => {
    if (androidBridge && reduce === false && firstShown) startBridge()
  }, [androidBridge, reduce, firstShown])
  useEffect(() => {
    if (!androidBridge || reduce !== false) return
    const timer = setTimeout(startBridge, 800)
    return () => clearTimeout(timer)
  }, [androidBridge, reduce])

  // VIDEO_PATH only (the WebP path's timing is live behaviour): the still is up but the clip never
  // reports a frame or an error, so start the clocks anyway.
  useEffect(() => {
    if (!VIDEO_PATH || !firstShown || shownAt != null || reduce !== false) return
    const timer = setTimeout(() => setShownAt(t0 => t0 ?? Date.now()), T.CLIP_WATCHDOG)
    return () => clearTimeout(timer)
  }, [firstShown, shownAt, reduce])

  useEffect(() => {
    if (shownAt == null || reduce || X) return
    Animated.timing(zoom, { toValue: 1, duration: LOGO_TO_GATE, easing: Easing.inOut(Easing.cubic), useNativeDriver: true }).start()
  }, [shownAt])

  // Wall-clock fallback; a clip that starts after the watchdog takes the timing over.
  useEffect(() => {
    if (shownAt == null || reduce || clipDriven) return
    const timer = setTimeout(showWord, Math.max(0, T.WORD_IN - (Date.now() - shownAt)))
    return () => clearTimeout(timer)
  }, [shownAt, clipDriven])

  // Christmas: the status-bar icons go dark once the top of the clip is white (wall-clock fallback).
  useEffect(() => {
    if (!X || shownAt == null || reduce || clipDriven) return
    const timer = setTimeout(() => setBarDark(true), Math.max(0, XMAS_BAR_DARK_AT - (Date.now() - shownAt)))
    return () => clearTimeout(timer)
  }, [X, shownAt, clipDriven])

  useEffect(() => {
    if (shownAt == null || clipDriven) return
    const min = reduce ? T.REDUCED_MIN : T.EXIT_MIN
    const sinceShown = readyAt.current == null ? Infinity : readyAt.current - shownAt
    const at = Math.min(T.EXIT_MAX, Math.max(min, sinceShown))
    const timer = setTimeout(finish, Math.max(0, at - (Date.now() - shownAt)))
    return () => clearTimeout(timer)
  }, [ready, shownAt, clipDriven])

  useEffect(() => {
    if (!clipDriven || !clipEnded) return
    if (ready) { finish(); return }
    const timer = setTimeout(finish, T.EXIT_MAX - T.EXIT_MIN)
    return () => clearTimeout(timer)
  }, [clipDriven, clipEnded, ready])

  // Cover the width (the arms run off the screen edge, as in the clip), gate at the
  // window's vertical centre.
  const cw = W
  const ch = W * CLIP_H / CLIP_W

  // Undecided: look exactly like the native splash. With no morph to draw (Android < 12, a
  // stage-A binary) that is its plain window colour, never the app underneath.
  // Dark status-bar icons on the white splash until it unmounts after the exit fade; the screen
  // underneath (Onboarding sets "light") is held dark through `splashUp` in App.js meanwhile.
  if (!play) {
    return (
      <>
        <StatusBar style={XMAS_LAUNCH ? 'light' : 'dark'} />
        {MORPH
          ? <MorphFrame opacity={1} W={W} cx={W / 2} cy={cy} ch={ch} xmas={XMAS_LAUNCH} onLoad={releaseNative} />
          : <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: colors.card }]} />}
      </>
    )
  }

  const top = cy - ch / 2
  // Below the gate: on the held frame Oli's ears fill the top of the screen.
  const s = Math.max(0.85, Math.min(1.1, W / 390))
  // Christmas: the ball hangs low, so the wordmark goes in the clean white band under it (its solid art
  // ends at XMAS_ART_END of the clip's height), scaled down to fit that band. One layout: wordmark only, no
  // tagline on the Christmas clip (the accessibility label keeps it).
  const artEnd = top + XMAS_ART_END * ch
  const room = 2 * cy - insets.bottom - 12 - artEnd
  // Wordmark height at scale 1 (190 wide, 184:570 aspect). Floor 0.55: on a very short band the wordmark may
  // overlap the faint shadow under the ball rather than shrink further.
  const WORD_H = 190 * 184 / 570
  const ws = X ? Math.max(0.55, Math.min(0.64, room / WORD_H)) : s
  const wordTop = X
    ? artEnd + Math.max(2, (room - WORD_H * ws) / 2)
    : Math.min(cy + 130 * (W / 390), 2 * cy - insets.bottom - 110)
  const showTagline = !X
  const bg = X ? TEAL : BG
  const barLight = X ? (reduce === true ? !leaving : !(barDark || leaving)) : XMAS_LAUNCH && !crossingDark

  return (
    <Animated.View
      style={[StyleSheet.absoluteFill, { backgroundColor: bg, opacity: exit }]}
      pointerEvents={leaving ? 'none' : 'auto'}
      accessible
      accessibilityRole="image"
      accessibilityLabel={`ADA, ${t('splashTagline', lang)}`}
      importantForAccessibility="yes"
    >
      <StatusBar style={barLight ? 'light' : 'dark'} />
      <View style={StyleSheet.absoluteFill} importantForAccessibility="no-hide-descendants">
        {/* Scaled about the clip's centre (= the native logo's centre) from startScale to 1; the Christmas clip starts at identity. */}
        <Animated.View style={{ position: 'absolute', left: 0, top, width: cw, height: ch, ...(X ? {} : { transform: [{ scale: zoom }] }) }}>
          {/* Decoding the clip takes ~0.6 s on the S20+; its first frames are this same still
              logo, so the still shows at once and the clip starts on top of it invisibly. */}
          {/* VIDEO_PATH: a TextureView inside a fading parent composites over black on Android
              (measured 2026-10-26). LAST sits under FIRST + the clip, decoded early; on exit they
              unmount so only LAST + wordmark + BG fade (the clip holds this frame once it ends). */}
          {VIDEO_PATH && reduce === false && (
            <Image source={X ? XMAS_LAST : LAST} fadeDuration={0} style={{ position: 'absolute', left: 0, top: 0, width: cw, height: ch }} />
          )}
          {reduce === false && !(VIDEO_PATH && leaving) && (
            <Image source={X ? XMAS_FIRST : FIRST} fadeDuration={0} onLoad={() => { setFirstShown(true); if (HOLD_NATIVE) hideNativeSplash() }} onError={() => { if (!VIDEO_PATH) return; setFirstShown(true); if (HOLD_NATIVE) hideNativeSplash() }} style={{ position: 'absolute', left: 0, top: 0, width: cw, height: ch }} />
          )}
          {reduce === false && VIDEO_PATH && !leaving && (
            <ClipVideo source={X ? XMAS_VIDEO : VIDEO} startPaused={androidBridge} go={bridgeDone} top={0} cw={cw} ch={ch} onShown={onClipShown} onProgress={onClipProgress} onEnd={onClipEnd} onFail={onClipFail} />
          )}
          {reduce === false && !VIDEO_PATH && (
            <ExpoImage
              source={CLIP}
              autoplay
              contentFit="cover"
              cachePolicy="none"
              onDisplay={() => setShownAt(t0 => t0 ?? Date.now())}
              onError={() => setShownAt(t0 => t0 ?? Date.now())}
              style={{ position: 'absolute', left: 0, top: 0, width: cw, height: ch }}
            />
          )}
          {reduce === true && (
            <Image source={X ? XMAS_FIRST : LAST} fadeDuration={0} onLoad={() => { setShownAt(t0 => t0 ?? Date.now()); if (HOLD_NATIVE) hideNativeSplash() }} onError={() => { setShownAt(t0 => t0 ?? Date.now()); if (HOLD_NATIVE) hideNativeSplash() }} style={{ position: 'absolute', left: 0, top: 0, width: cw, height: ch }} />
          )}
        </Animated.View>
        {!(X && reduce === true) && (
        <Animated.View style={{ position: 'absolute', left: 0, right: 0, top: wordTop, alignItems: 'center', opacity: word }}>
          <Image source={WORDMARK} fadeDuration={0} style={{ width: 190 * ws, height: 190 * ws * 184 / 570 }} resizeMode="contain" />
          {fontsLoaded && showTagline && (
            <Text style={[styles.tagline, { fontSize: 17 * ws }]} maxFontSizeMultiplier={1.15} numberOfLines={1}>
              {t('splashTagline', lang)}
            </Text>
          )}
        </Animated.View>
        )}
      </View>
      {MORPH && <MorphFrame opacity={morph} W={W} cx={W / 2} cy={cy} ch={ch} xmas={XMAS_LAUNCH} bridge={androidBridge && !bridgeDone ? bridge : null} onLoad={releaseNative} />}
    </Animated.View>
  )
}

const styles = StyleSheet.create({
  tagline: { marginTop: 8, color: colors.primaryDark, letterSpacing: 0.3, fontFamily: font.semibold },
})
