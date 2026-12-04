import { readFileSync, existsSync } from 'fs'
import { join } from 'path'

// Google's iOS URL scheme is the iOS client ID reversed, and constants/auth.js is the one
// place that ID lives. It cannot be imported here: only THIS file is transpiled when the
// config is evaluated, and constants/ is ESM. A scheme that disagrees with the ID does not
// fail the build — GoogleSignIn throws at the first tap on iOS — so it fails HERE instead.
const iosClientId = readFileSync(join(__dirname, 'constants/auth.js'), 'utf8')
  .match(/export const GOOGLE_IOS_CLIENT_ID = '([^']+)'/)?.[1]
if (!iosClientId?.endsWith('.apps.googleusercontent.com')) {
  throw new Error('app.config.js: GOOGLE_IOS_CLIENT_ID not found in constants/auth.js')
}
const googleIosUrlScheme = iosClientId.split('.').reverse().join('.')

// ─── ADA Preview: the pre-production lane (installs NEXT TO the Play Store ADA) ──────
// Set ONLY by eas.json's `preview` profile (env APP_VARIANT=preview). Unset — every
// production build, every `npm run ota`, every local run — this file resolves exactly as
// before; the redesign branch proved that by diffing `npx expo config --json` against the
// pre-change output. It is NOT an EAS_BUILD conditional (see CLAUDE.md), and nothing here
// touches `updates`: checkAutomatically stays 'ON_LOAD' in both variants.
//
// Its own applicationId/bundle id means its own Firebase app, Maps key entry and Google
// OAuth client — see vault 10-ada/redesign-plan.md, "Preview variant: console checklist".
// google-services.preview.json is used when present; without it the preview builds with
// no push at all — never with production's push identity.
const IS_PREVIEW = process.env.APP_VARIANT === 'preview'
const APP_ID = IS_PREVIEW ? 'com.berkeustun95.ada.preview' : 'com.berkeustun95.ada'

// ─── Google Maps on iOS (Keşfet map, check-ins 20261093) ─────────────────────────────
// Set => Expo's withMaps adds the react-native-google-maps pod + GMSServices.provideAPIKey, and
// the Keşfet map renders with PROVIDER_GOOGLE (utils/googleMap.js tests for the native view, so
// a build WITHOUT it simply stays on Apple Maps). Unset — every build and OTA before the iOS
// Google build — this file resolves exactly as before (no `ios.config` key at all).
// An EAS env var per environment (eas env:create), never in the repo: an iOS key restricted to
// the two bundle ids and to "Maps SDK for iOS". A change needs a native build.
const IOS_GOOGLE_MAPS_KEY = process.env.GOOGLE_MAPS_IOS_API_KEY

// ─── Season: the ONE switch between the Christmas 2026 look and today's (Berke 2026-12-04) ────
// 'christmas' = store build 1.4.4 (launch screen, icon, splash clip), 'original' = today's files,
// byte for byte (1.4.5 flips it back). It must agree with SEASON_BY_RUNTIME in utils/splashSeason.js,
// which the app reads from the binary's runtime version: scripts/check-splash-season.mjs (in both
// `ota` chains) and scripts/test-season-config.mjs fail on a mismatch. Keep the literal on one
// line: those scripts regex it.
const SEASON = 'christmas'
const SEASONS = {
  original: {
    icon: './assets/brand/v2/icon.png',
    adaptiveFg: './assets/brand/v2/adaptive-icon.png',
    adaptiveBg: undefined,
    adaptiveBgColor: '#FFFFFF',
    splashImage: './assets/brand/v2/splash-icon.png',
    splashIos: './assets/brand/v2/splash-icon.png',
    splashIosResize: 'contain',
    splashColor: '#FFFFFF',
  },
  christmas: {
    icon: './assets/brand/xmas-2026/icon.png',
    adaptiveFg: './assets/brand/xmas-2026/adaptive-icon.png',
    adaptiveBg: './assets/brand/xmas-2026/adaptive-background.png',
    adaptiveBgColor: '#094546',
    splashImage: './assets/brand/xmas-2026/splash-transparent.png',
    splashIos: './assets/brand/xmas-2026/splash-christmas-ios.png',
    splashIosResize: 'cover',
    splashColor: '#094546',
  },
}
const SZ = SEASONS[SEASON]
// Preview keeps its PREVIEW-banner icons in the original season only; in a seasonal build it shows the
// seasonal icon so the icon can be checked on the Preview build before the store build (plan §6).
const PREVIEW_ICONS = IS_PREVIEW && SEASON === 'original'

export default {
  expo: {
    name: IS_PREVIEW ? 'ADA Preview' : 'ADA',
    slug: 'trnc-health',
    version: '1.4.4',
    orientation: 'portrait',
    // ADA Preview keeps its own launcher icons in both seasons, so it stays tellable from production.
    icon: PREVIEW_ICONS ? './assets/brand/v2/preview-icon.png' : SZ.icon,
    splash: {
      image: SZ.splashImage,
      resizeMode: 'contain',
      // Expo Go / manifest only; the native splash colour is the expo-splash-screen plugin below.
      backgroundColor: SZ.splashColor,
    },
    // expo-system-ui: the window background under the JS root. Equals colors.bg, the App.js boot
    // loader, so there is no #303030 dark-mode flash between the Android launch screen and the loader.
    backgroundColor: '#F7F8FA',
    // Android derives the status-bar colour from the splash plugin's colour; pin the 1.4.1 value.
    androidStatusBar: { backgroundColor: '#FFFFFF' },
    scheme: 'ada',
    updates: {
      url: 'https://u.expo.dev/704d192a-1a80-41f8-ab98-cb3c8f078d7c',
      checkAutomatically: 'ON_LOAD',
    },
    runtimeVersion: {
      policy: 'appVersion',
    },
    userInterfaceStyle: 'light',
    // Live with the redesign from 1.3.0 (a store release, never by OTA alone — it is a native theme
    // item). false drops the grey scrim Android paints behind 3-button nav under edge-to-edge
    // (expo-modules-core re-reads this theme item after RN forces it true). Only the redesign
    // is safe without it: its FloatingTabBar lays a canvas band behind the buttons, while the
    // legacy screens would put dark nav icons straight over scrolling content — so a visual
    // rollback (REDESIGN_LIVE off by OTA on 1.3.0) shows legacy screens without that scrim.
    androidNavigationBar: { enforceContrast: false },
    ios: {
      supportsTablet: false,
      bundleIdentifier: APP_ID,
      usesAppleSignIn: true,
      minimumOsVersion: '14.0',
      ...(IOS_GOOGLE_MAPS_KEY ? { config: { googleMapsApiKey: IOS_GOOGLE_MAPS_KEY } } : {}),
      // Usage descriptions are NOT set here. Each has ONE source, its plugin option below:
      // applyPermissions resolves `plugin option || ios.infoPlist || plugin default`, so a
      // copy here is inert while it matches and silently ignored the moment it doesn't.
      // Verify with `npx expo config --type introspect`, never by reading this file.
      infoPlist: {
        ITSAppUsesNonExemptEncryption: false,
        CFBundleDisplayName: IS_PREVIEW ? 'ADA Preview' : 'ADA - North Cyprus Assistant',
        CFBundleName: 'ADANorthCyprus',
      },
    },
    android: {
      package: APP_ID,
      // Preview: its own Firebase file once it exists (vault redesign-plan.md, console checklist).
      // Until then the preview builds WITHOUT one, which only means no push in that APK —
      // registration is try/caught in App.js. Production always gets its own file.
      googleServicesFile: IS_PREVIEW
        ? (existsSync(join(__dirname, 'google-services.preview.json')) ? './google-services.preview.json' : undefined)
        : './google-services.json',
      config: {
        googleMaps: {
          apiKey: process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY,
        },
      },
      adaptiveIcon: {
        foregroundImage: PREVIEW_ICONS ? './assets/brand/v2/preview-adaptive-icon.png' : SZ.adaptiveFg,
        ...(SZ.adaptiveBg && !PREVIEW_ICONS ? { backgroundImage: SZ.adaptiveBg } : {}),
        backgroundColor: PREVIEW_ICONS ? '#FFFFFF' : SZ.adaptiveBgColor,
        monochromeImage: './assets/brand/v2/monochrome-icon.png',
      },
      minSdkVersion: 24,
      permissions: [
        'android.permission.ACCESS_COARSE_LOCATION',
        'android.permission.ACCESS_FINE_LOCATION',
        'android.permission.RECEIVE_BOOT_COMPLETED',
        'android.permission.VIBRATE',
      ],
      blockedPermissions: [
        'android.permission.READ_MEDIA_IMAGES',
        'android.permission.READ_MEDIA_VIDEO',
      ],
    },
    web: {
      favicon: './assets/favicon.png',
    },
    plugins: [
      '@react-native-community/datetimepicker',
      // Season 'christmas': teal #094546; Android = PLAIN teal (a fully transparent 288 dp icon, so no emblem, disc or app-icon fallback),
      // iOS = the clip's first frame edge to edge ('cover' + the full-screen image view; BootSplash.js draws
      // the same geometry). The text below describes the 'original' season.
      // Native splash = the 1.4.1 look: the v2 logo on white. BootSplash.js draws an identical frame
      // (MorphFrame) and cross-fades it into the clip's first still. Every value is set: the props
      // path defaults differ from the legacy one (imageWidth 100, no fullscreen).
      // iOS: legacy launch screen, a full-screen image view with scaleAspectFit (a screen-width square).
      // Android 12+: splash-icon.png in a 288 dp slot, masked to a 192 dp circle (no icon background);
      // its logo reaches 0.3256 of the canvas (93.8 dp), inside the 96 dp mask (the adaptive foreground
      // reaches 0.3904 = 112 dp and would lose the tail).
      // No dark variant: userInterfaceStyle is light. No expo-video entry: its props would add
      // UIBackgroundModes audio / a mediaPlayback service.
      [
        'expo-splash-screen',
        {
          backgroundColor: SZ.splashColor,
          android: {
            image: SZ.splashImage,
            imageWidth: 288,
            backgroundColor: SZ.splashColor,
          },
          ios: {
            image: SZ.splashIos,
            resizeMode: SZ.splashIosResize,
            enableFullScreenImage_legacy: true,
            backgroundColor: SZ.splashColor,
          },
        },
      ],
      'expo-font',
      'expo-apple-authentication',
      ['@react-native-google-signin/google-signin', { iosUrlScheme: googleIosUrlScheme }],
      [
        'expo-image-picker',
        {
          photosPermission:
            'ADA uses your photo library so you can add photos to your profile and messages, and to the listings, events, places and business pages you share.',
          // Names MESSAGES ONLY, deliberately: no screen in this build calls launchCameraAsync
          // (profile and business photos are library-only), and a purpose string may not claim
          // a flow the reviewer cannot open. Messages stays because photo sending will arrive
          // by OTA onto this binary, and these strings only change with a native build. Add
          // profile / business page back in the build that gives those flows a camera.
          // If image messaging is dropped, set this to false. See
          // ~/ObsidianVault/10-ada/2026-09-20_native-permission-strings-PARKED.md
          cameraPermission: 'ADA uses your camera so you can take photos for your messages.',
          // microphonePermission deliberately UNSET: expo-speech-recognition below owns the
          // mic string (one source). `false` here would block RECORD_AUDIO and delete it.
        },
      ],
      [
        'expo-speech-recognition',
        {
          // Ask Oli voice input (VOICE_INPUT). ADA keeps no audio (no recordingOptions.persist);
          // the OS speech service may process it off-device where on-device is unavailable.
          microphonePermission:
            'ADA uses your microphone only when you tap the mic in Ask Oli, to turn what you say into text. ADA never records or stores audio.',
          speechRecognitionPermission:
            'ADA uses speech recognition to turn what you say into text in Ask Oli. Apple may process your speech to do this; ADA never records or stores audio.',
        },
      ],
      [
        'expo-notifications',
        {
          icon: './assets/brand/v2/notification-icon.png',
          color: '#0E7C7B',
          defaultChannel: 'default',
          sounds: [],
        },
      ],
      [
        'expo-location',
        {
          locationWhenInUsePermission:
            'ADA uses your location to show nearby places, services and duty pharmacies.',
          // Foreground only: nothing calls requestBackgroundPermissionsAsync.
          locationAlwaysPermission: false,
          locationAlwaysAndWhenInUsePermission: false,
        },
      ],
    ],
    // iOS permission-dialog translations. SEVEN left-to-right languages ONLY — never add
    // ar or fa here. Each entry becomes an <lang>.lproj in the bundle, and a bundle with an
    // Arabic/Persian localization is exactly what makes React Native mirror the whole
    // layout for a device in that language (RCTI18nUtil: allowRTL defaults YES). RTL
    // support is a separate, app-wide decision. Without an entry those users get the
    // English strings above, as everyone did before this.
    locales: {
      en: './locales/en.json',
      tr: './locales/tr.json',
      ru: './locales/ru.json',
      el: './locales/el.json',
      fr: './locales/fr.json',
      es: './locales/es.json',
      de: './locales/de.json',
    },
    extra: {
      // Preview only — the key does not exist in the production config (diffed).
      // constants/redesign.js reads it to turn the redesign on in ADA Preview builds.
      ...(IS_PREVIEW ? { appVariant: 'preview' } : {}),
      eas: {
        projectId: '704d192a-1a80-41f8-ab98-cb3c8f078d7c',
      },
    },
    owner: 'berkeustun95',
  },
}
