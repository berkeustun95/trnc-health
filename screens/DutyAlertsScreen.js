import { useEffect, useRef, useState } from 'react'
import { View, Text, Image, StyleSheet, ScrollView, Linking, Pressable, ActivityIndicator, useWindowDimensions, AppState } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import * as Location from 'expo-location'
import { colors, type, radii, font, press } from '../constants/theme'
import { t } from '../constants/i18n'
import { Button, PageCanvas } from '../components/ui'
import CityPicker from '../components/CityPicker'
import SplashStatusBar from '../components/SplashStatusBar'
import { askedFix } from '../utils/locationServices'
import { resolveRegion } from '../utils/resolveRegion'
import { logOnboardingEvent } from '../utils/onboardingEvents'
import { dutyTickKey } from '../utils/dutyAlertsTick'
import { createAskGate, createStuckWatch } from '../utils/directAskGate'
import { refreshAnswer } from '../utils/directPushAsk'
import { OFFER_EVENTS, OFFER_GRANTED, OFFER_DENIED, OFFER_LATER } from '../utils/onboardingState'

const LOCKSCREEN = require('../assets/page-canvas/lockscreen.png')
const SAMPLE_COUNT = '13'   // Western digits in every language, like the push body

function Tick({ text }) {
  return (
    <View style={s.tick}>
      <Ionicons name="checkmark" size={18} color={colors.primaryDark} />
      <Text style={s.tickText}>{text}</Text>
    </View>
  )
}

// A static lock screen with the push exactly as send-duty-notification sends it (strings are
// parity-tested against the function). No date line: it would be a fixed date on every day.
function SampleLockScreen({ lang, compact }) {
  const title = t('dutyAlertsSampleTitle', lang)
  const body = t('dutyAlertsSampleBody', lang).replace('{count}', SAMPLE_COUNT)
  const label = t('dutyAlertsSampleLabel', lang)
  return (
    <View style={s.lock} accessible accessibilityLabel={`${label}. ${title}. ${body}`}>
      <View style={s.lockBgWrap} pointerEvents="none">
        <Image source={LOCKSCREEN} resizeMode="stretch" style={s.lockBg} />
      </View>
      <Text style={[s.clock, compact && s.clockCompact]} maxFontSizeMultiplier={1.2}>16:57</Text>
      <View style={s.notif}>
        <View style={s.appIcon}><Text style={s.appIconText} maxFontSizeMultiplier={1.2}>ADA</Text></View>
        <View style={s.notifText}>
          <View style={s.notifHead}>
            <Text style={s.notifMeta} maxFontSizeMultiplier={1.2}>ADA</Text>
            <Text style={s.notifMeta} maxFontSizeMultiplier={1.2}>{t('dutyAlertsSampleNow', lang)}</Text>
          </View>
          <Text style={s.notifTitle} maxFontSizeMultiplier={1.2}>{title}</Text>
          <Text style={s.notifBody} maxFontSizeMultiplier={1.2}>{body}</Text>
        </View>
      </View>
      <Text style={s.sampleLabel} maxFontSizeMultiplier={1.2}>{label}</Text>
    </View>
  )
}

// Onboarding v2, Screen 2: the duty-pharmacy alert offer, right after "Hemen başla" (or the signup
// wizard). It IS the explanation, so both permissions go straight to the OS, and only on a tap.
// App owns the writes: onEnableNotifications asks + registers and resolves to true when granted;
// onResolve({ outcome, city }) saves and goes Home; onLocation hands a fix back so Home needs no relaunch.
// direct (Android 13+, the asker from utils/directPushAsk.js): the screen asks the phone's own question itself, with no
// ADA buttons and no offer_* events; "Devam" then goes on by the answer. Without it, the two buttons below.
// hasLocation: App already holds a fix (Home hoists nothing then); a fix got here sets it too.
// initialCity (a region slug or null) pre-selects the chip: the profile's city after Giriş yap.
export default function DutyAlertsScreen({ lang, onEnableNotifications, onResolve, onLocation, hasLocation = false, initialCity = null, direct, covered = false }) {
  const [city, setCity] = useState(initialCity)
  const [outside, setOutside] = useState(false)
  const [locating, setLocating] = useState(false)
  const [busy, setBusy] = useState(null)   // 'enable' | 'later' while resolving
  // 'fail' (denied, no fix) | 'settings' (blocked: the next tap opens Settings, never a silent jump)
  const [locHint, setLocHint] = useState(null)
  const [locatedHere, setLocatedHere] = useState(false)
  const compact = useWindowDimensions().height < 700
  const { fontScale } = useWindowDimensions()
  // direct mode: the phone's answer ('granted' | 'already' | 'denied' | 'dismissed' | 'blocked'; null = not yet) and
  // whether its question is pending or up. The refs are what the timers and listeners read.
  const [dAnswer, setDAnswer] = useState(null)
  const [dAsking, setDAsking] = useState(false)
  const aliveRef = useRef(true)
  const locatingRef = useRef(false)
  const answerRef = useRef(null)
  const openRef = useRef(null)
  const askRef = useRef(null)
  const gateRef = useRef(null)
  const stuckRef = useRef(null)
  const coveredRef = useRef(covered)
  locatingRef.current = locating
  coveredRef.current = covered

  useEffect(() => { if (!direct) logOnboardingEvent(OFFER_EVENTS.shown) }, [])

  function giveAnswer(a) {
    answerRef.current = a
    if (aliveRef.current) setDAnswer(a)
  }
  function runAsk() {
    if (answerRef.current) return Promise.resolve(answerRef.current)
    if (askRef.current) return askRef.current
    gateRef.current?.stop()
    setDAsking(true)
    stuckRef.current?.start()
    askRef.current = direct.ask().catch(() => 'blocked').then(a => {
      askRef.current = null
      stuckRef.current?.stop()
      if (aliveRef.current) setDAsking(false)
      giveAnswer(a)
      return a
    })
    return askRef.current
  }
  // Back from Settings: the note (and Devam) follow what the phone says now. Nothing is counted here.
  function rereadAnswer() {
    if (!answerRef.current) return
    direct.read().then(perm => {
      const next = refreshAnswer(answerRef.current, perm)
      if (next !== answerRef.current) giveAnswer(next)
    }).catch(() => {})
  }

  useEffect(() => {
    aliveRef.current = true
    if (!direct) return () => { aliveRef.current = false }
    const open = direct.open().catch(() => 'blocked')
    openRef.current = open
    open.then(r => {
      if (!aliveRef.current) return
      if (r === 'running') runAsk()
      else if (r !== 'ask') { gateRef.current?.stop(); giveAnswer(r) }
    })
    const gate = createAskGate({
      isActive: () => AppState.currentState === 'active',
      isLocating: () => locatingRef.current,
      isCovered: () => coveredRef.current,
      fire: () => { open.then(r => { if (aliveRef.current && r === 'ask') runAsk() }) },
    })
    gateRef.current = gate
    // The app has been in front 3 s with the question still open: its answer was lost, so read the phone once.
    const stuck = createStuckWatch({ onStuck: () => { direct.recover().catch(() => {}) } })
    stuckRef.current = stuck
    if (!coveredRef.current) gate.poke()
    const sub = AppState.addEventListener('change', next => {
      stuck.setActive(next === 'active')
      if (next === 'active') { gate.poke(); rereadAnswer() } else gate.cancel()
    })
    return () => { aliveRef.current = false; gate.stop(); stuck.stop(); sub.remove() }
  }, [])
  // The boot splash ended: the 500 ms starts now. Covered again (never in practice) drops the wait.
  useEffect(() => { if (covered) gateRef.current?.cancel(); else gateRef.current?.poke() }, [covered])
  // The location flow ended: the question may come now.
  useEffect(() => { if (!locating) gateRef.current?.poke() }, [locating])

  async function useLocation() {
    if (locating || busy || askRef.current) return
    if (locHint === 'settings') {
      setLocHint(null)
      Linking.openSettings().catch(() => {})
      return
    }
    setLocating(true)
    try {
      const perm = await Location.requestForegroundPermissionsAsync()
      if (perm.status !== 'granted') {
        onLocation?.({ canAskAgain: perm.canAskAgain !== false })
        setOutside(false)
        setLocHint(perm.canAskAgain === false ? 'settings' : 'fail')
        return
      }
      const loc = await askedFix(Location.Accuracy.Balanced)   // a tap: may ask to turn device location on
      if (!loc) { setOutside(false); setLocHint('fail'); return }
      onLocation?.({ canAskAgain: true, coords: loc.coords })
      setLocatedHere(true)
      const region = resolveRegion(loc.coords.latitude, loc.coords.longitude)
      setLocHint(null)
      setOutside(!region)
      if (region) setCity(region)
    } catch {
      // No fix (services off, timeout): say so; the picker is still there.
      setOutside(false)
      setLocHint('fail')
    } finally {
      setLocating(false)
    }
  }

  async function finish(kind) {
    if (busy) return
    setBusy(kind)
    let outcome = OFFER_LATER
    if (kind === 'enable') {
      let granted = false
      try { granted = (await onEnableNotifications()) === true } catch {}
      outcome = granted ? OFFER_GRANTED : OFFER_DENIED
    }
    logOnboardingEvent(OFFER_EVENTS[outcome])
    await onResolve({ outcome, city })
  }

  // Devam in direct mode: the answer (asking now if the question has not come yet), then on.
  async function finishDirect() {
    if (busy) return
    setBusy('enable')
    let answer = answerRef.current
    if (!answer) {
      const r = await openRef.current
      answer = answerRef.current || (r === 'ask' || r === 'running' ? await runAsk() : r)
    }
    const granted = answer === 'granted' || answer === 'already'
    await onResolve({ outcome: granted ? OFFER_GRANTED : OFFER_DENIED, city })
  }

  const noteKey = dAnswer === 'granted' || dAnswer === 'already' ? 'dutyAlertsSettingsNote' : dAnswer ? 'dutyAlertsSettingsNoteOff' : null

  return (
    <PageCanvas>
      <SplashStatusBar style="dark" />
      <SafeAreaView style={s.root} edges={['top', 'bottom']}>
        <ScrollView style={s.scrollView} contentContainerStyle={[s.scroll, compact && s.scrollCompact]}>
          <Text style={s.title} accessibilityRole="header">{t('dutyAlertsV2Title', lang)}</Text>
          <Text style={s.body}>{t('dutyAlertsV2Body', lang)}</Text>

          <SampleLockScreen lang={lang} compact={compact} />
          <View style={s.ticks}>
            <Tick text={t('dutyAlertsTickDaily', lang)} />
            <Tick text={t(dutyTickKey({ city, located: locatedHere || hasLocation === true }), lang)} />
          </View>

          <Text style={s.label}>{t('dutyAlertsPickCity', lang)}</Text>
          <CityPicker value={city} lang={lang} onSelect={r => { setCity(r); setOutside(false); setLocHint(null) }} />
          <Button variant="text" icon="locate-outline" title={t('dutyAlertsUseLocation', lang)} wrap
            onPress={useLocation} loading={locating} disabled={!!busy || dAsking} style={s.locate} />
          {outside && <Text style={s.hint}>{t('dutyAlertsOutsideTrnc', lang)}</Text>}
          {!outside && !!locHint && (
            <Text style={s.hint} accessibilityLiveRegion="polite">
              {t(locHint === 'settings' ? 'dutyAlertsLocationSettings' : 'dutyAlertsLocationHint', lang)}
            </Text>
          )}
        </ScrollView>

        {direct ? (
          <View style={s.footer}>
            <Button size="lg" title={t('pgContinue', lang)} wrap onPress={finishDirect} loading={busy === 'enable'} fullWidth />
            {/* two lines (three when the text is scaled up) stay reserved (scaled like the capped text)
                so Devam never jumps when the note appears */}
            <Text style={[s.note, { minHeight: (fontScale > 1.15 ? 3 : 2) * s.note.lineHeight * Math.min(fontScale, 1.3) }]} maxFontSizeMultiplier={1.3} accessibilityLiveRegion="polite">
              {noteKey ? t(noteKey, lang) : ''}
            </Text>
          </View>
        ) : (
        <View style={s.footer}>
          <Button size="lg" title={t('dutyAlertsEnable', lang)} wrap onPress={() => finish('enable')}
            loading={busy === 'enable'} disabled={!!busy && busy !== 'enable'} fullWidth />
          {/* capped at 1.3 so the pinned footer stays within 320x533 dp */}
          <Text style={s.note} maxFontSizeMultiplier={1.3}>{t('dutyAlertsSettingsNote', lang)}</Text>
          <Pressable style={({ pressed }) => [s.later, pressed && { opacity: press.small }, busy && busy !== 'later' && s.laterOff]} onPress={() => finish('later')} disabled={!!busy}
            accessibilityRole="button" accessibilityState={{ disabled: !!busy, busy: busy === 'later' }}>
            {busy === 'later'
              ? <ActivityIndicator size="small" color={colors.textSecondaryOnPage} />
              : <Text style={s.laterText} maxFontSizeMultiplier={1.3}>{t('dutyAlertsNotNow', lang)}</Text>}
          </Pressable>
        </View>
        )}
      </SafeAreaView>
    </PageCanvas>
  )
}

const s = StyleSheet.create({
  root:       { flex: 1, backgroundColor: 'transparent' },
  scrollView: { flex: 1 },
  scroll:     { paddingHorizontal: 24, paddingTop: 32, paddingBottom: 16, width: '100%', maxWidth: 560, alignSelf: 'center' },
  scrollCompact: { paddingTop: 16 },
  title:      { ...type.pageTitle, color: colors.textPrimary },
  body:       { ...type.body, color: colors.textSecondaryOnPage, marginTop: 8 },
  lock:       { marginTop: 18, borderRadius: radii.widget, overflow: 'hidden', alignItems: 'center',
                paddingTop: 16, paddingBottom: 12, paddingHorizontal: 14, backgroundColor: colors.primaryDark },
  // The wrapper has no padding, so its '100%' child spans the whole box; percentages directly on an
  // absolute child of s.lock resolve against the content box on Android (28dp short, or a sliver).
  lockBgWrap: { ...StyleSheet.absoluteFillObject },
  lockBg:     { width: '100%', height: '100%' },
  clock:      { fontFamily: font.semibold, fontSize: 44, lineHeight: 50, letterSpacing: -1, color: '#FFFFFF' },
  clockCompact:{ fontSize: 36, lineHeight: 42 },
  notif:      { alignSelf: 'stretch', flexDirection: 'row', gap: 10, marginTop: 10, padding: 12,
                // mirrors CARD_BG / CARD_ALPHA in screens/ModuleScreen.js
                borderRadius: radii.tile, backgroundColor: 'rgba(255,255,255,0.93)' },
  appIcon:    { width: 30, height: 30, borderRadius: 8, backgroundColor: colors.primary,
                alignItems: 'center', justifyContent: 'center' },
  appIconText:{ fontFamily: font.bold, fontSize: 10, color: '#FFFFFF' },
  notifText:  { flex: 1, minWidth: 0 },
  notifHead:  { flexDirection: 'row', justifyContent: 'space-between' },
  notifMeta:  { ...type.caption, color: colors.textSecondary },
  notifTitle: { fontFamily: font.semibold, fontSize: 13, lineHeight: 18, color: colors.textPrimary, marginTop: 1 },
  notifBody:  { fontFamily: font.regular, fontSize: 12, lineHeight: 16, color: colors.textPrimary },
  sampleLabel:{ marginTop: 8, fontFamily: font.semibold, fontSize: 10, lineHeight: 14, letterSpacing: 0.4,
                color: 'rgba(255,255,255,0.85)' },
  ticks:      { marginTop: 14, gap: 6 },
  tick:       { flexDirection: 'row', alignItems: 'center', gap: 10 },
  tickText:   { flex: 1, ...type.body, fontFamily: font.medium, color: colors.textPrimary },
  label:      { ...type.rowTitle, color: colors.textPrimary, marginTop: 16, marginBottom: 12 },
  locate:     { alignSelf: 'flex-start', marginTop: 8, marginLeft: -8 },
  hint:       { ...type.small, color: colors.textSecondaryOnPage, marginTop: 2 },
  // Fixed under the scrolling copy in a flex:1 column.
  footer:     { flexShrink: 0, paddingHorizontal: 24, paddingTop: 6, paddingBottom: 8,
                width: '100%', maxWidth: 560, alignSelf: 'center' },
  note:       { ...type.small, fontSize: 12, lineHeight: 16, color: colors.textSecondaryOnPage, textAlign: 'center', marginTop: 8 },
  later:      { alignSelf: 'center', minHeight: 44, paddingHorizontal: 16, justifyContent: 'center' },
  laterOff:   { opacity: 0.5 },
  laterText:  { ...type.body, fontFamily: font.medium, color: colors.textSecondaryOnPage, textDecorationLine: 'underline' },
})
