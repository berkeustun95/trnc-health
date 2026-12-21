import { useEffect, useRef, useSyncExternalStore } from 'react'
import { View, Text, StyleSheet, AccessibilityInfo, findNodeHandle } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import PhotoFade, { CONTENT_MAX_W } from './ui/PhotoFade'
import Button from './ui/Button'
import { t } from '../constants/i18n'
import { colors, radii } from '../constants/theme'
import { addBackListener } from '../utils/backHandler'
import { primerStore, registerHost, answerPrimer } from '../utils/permissionPrimer'

// The permission explanation screen (utils/permissionPrimer.js), in the Welcome/onboarding
// style: photo, Oli & Maki on the line, white text on solid teal (12.54:1). Mounted in App's
// final return and inside any RN Modal that asks (MapPinPicker); the newest host draws it.
// Back = "Şimdi değil".
const KIND = {
  location: {
    // The Kyrenia photo, like Welcome — but the bougainvillea and boats, not Welcome's castle.
    photo: require('../assets/backgrounds/ada-bg-accommodation.jpg'),
    focus: { x: 0.1, y: 0.58, zoom: 1.8 },
    scene: require('../assets/oli-scenes/health.png'),
    title: 'permLocationTitle', body: 'permLocationBody',
  },
  notifications: {
    photo: require('../assets/backgrounds/ada-bg-transportation.jpg'),
    focus: { x: 0.5, y: 0.64, zoom: 1.25 },
    scene: require('../assets/oli-scenes/emergency.png'),
    title: 'permNotifTitle', body: 'permNotifBody',
    variants: {
      eventGoing: { title: 'permNotifGoingTitle', body: 'permNotifGoingBody' },
      ktffFollow: { title: 'permNotifFollowTitle', body: 'permNotifFollowBody' },
      // "Gidiyorum" asks for event reminders only: the events photo and Oli & Maki's calendar scene.
      eventAsk: {
        title: 'eventAskTitle', body: 'eventAskBody',
        photo: require('../assets/backgrounds/ada-bg-events.jpg'),
        scene: require('../assets/oli-scenes/events.png'),
      },
      // The phone's notifications are off: a light sheet over the screen, "Ayarları aç" / "Şimdi değil".
      eventSettings: { title: 'eventAskOffTitle', body: 'eventAskOffBody', sheet: true, go: 'openSettings' },
    },
  },
}

// Nothing here scrolls: past these the title runs over Oli & Maki, or the sheet off a small phone (2x text, 21 Dec).
const TITLE_CAP = 1.3, BODY_CAP = 1.6, SHEET_CAP = 1.7

let nextId = 1

export default function PermissionPrimer({ lang }) {
  const id = useRef(nextId++).current
  useEffect(() => registerHost(id), [id])
  const { request, top } = useSyncExternalStore(primerStore.subscribe, primerStore.get, primerStore.get)
  const visible = !!request && top === id
  const insets = useSafeAreaInsets()
  const titleRef = useRef(null)

  useEffect(() => {
    if (!visible) return
    const sub = addBackListener(() => { answerPrimer('later'); return true })
    // Android ignores accessibilityViewIsModal: without this TalkBack stays on the page behind the question.
    const focus = setTimeout(() => {
      const tag = findNodeHandle(titleRef.current)
      if (tag) AccessibilityInfo.setAccessibilityFocus(tag)
    }, 300)
    return () => { sub.remove(); clearTimeout(focus) }
  }, [visible])

  if (!visible) return null
  const k = KIND[request.kind]
  const copy = k.variants?.[request.variant] ?? k
  if (copy.sheet) {
    return (
      <View style={[s.root, s.dim]} accessibilityViewIsModal>
        <View style={[s.sheet, { paddingBottom: insets.bottom + 16 }]}>
          <View style={s.sheetIcon} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"><Ionicons name="notifications-off-outline" size={28} color={colors.primaryDark} /></View>
          <Text ref={titleRef} maxFontSizeMultiplier={SHEET_CAP} style={s.sheetTitle} accessibilityRole="header">{t(copy.title, lang)}</Text>
          <Text maxFontSizeMultiplier={SHEET_CAP} style={s.sheetBody}>{t(copy.body, lang)}</Text>
          <Button size="lg" fullWidth style={s.go} title={t(copy.go, lang)} onPress={() => answerPrimer('continue')} />
          <Button variant="text" fullWidth style={s.later} title={t('permPrimerNotNow', lang)} onPress={() => answerPrimer('later')} />
        </View>
      </View>
    )
  }
  return (
    <View style={s.root} accessibilityViewIsModal>
      <PhotoFade photo={copy.photo ?? k.photo} focus={copy.focus ?? k.focus} mascot={copy.scene ?? k.scene}>
        <View style={[s.content, { paddingBottom: insets.bottom + 16 }]}>
          <Text ref={titleRef} maxFontSizeMultiplier={TITLE_CAP} style={s.title} accessibilityRole="header">{t(copy.title, lang)}</Text>
          <Text maxFontSizeMultiplier={BODY_CAP} style={s.body}>{t(copy.body, lang)}</Text>
          <Button size="lg" variant="inverse" fullWidth style={s.go}
            title={t('permPrimerContinue', lang)} onPress={() => answerPrimer('continue')} />
          <Button variant="onDarkText" fullWidth style={s.later}
            title={t('permPrimerNotNow', lang)} onPress={() => answerPrimer('later')} />
        </View>
      </PhotoFade>
    </View>
  )
}

const s = StyleSheet.create({
  root:    { ...StyleSheet.absoluteFillObject, zIndex: 10000, elevation: 10000 },
  content: { paddingHorizontal: 24, paddingTop: 4, width: '100%', maxWidth: CONTENT_MAX_W, alignSelf: 'center' },
  title:   { fontSize: 26, lineHeight: 32, fontFamily: 'Inter_700Bold', color: '#FFFFFF', marginBottom: 8, textAlign: 'center' },
  body:    { fontSize: 16, lineHeight: 23, fontFamily: 'Inter_400Regular', color: '#FFFFFF', textAlign: 'center' },
  go:      { marginTop: 24 },
  later:   { marginTop: 8 },
  dim:     { backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  sheet:   { backgroundColor: colors.card, borderTopLeftRadius: radii.sheet, borderTopRightRadius: radii.sheet, paddingHorizontal: 24, paddingTop: 24, alignItems: 'center', width: '100%', maxWidth: CONTENT_MAX_W, alignSelf: 'center' },
  sheetIcon: { width: 56, height: 56, borderRadius: radii.pill, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center', marginBottom: 12 },
  sheetTitle: { fontSize: 20, lineHeight: 26, fontFamily: 'Inter_700Bold', color: colors.textPrimary, textAlign: 'center', marginBottom: 6 },
  sheetBody:  { fontSize: 15, lineHeight: 22, fontFamily: 'Inter_400Regular', color: colors.textSecondary, textAlign: 'center' },
})
