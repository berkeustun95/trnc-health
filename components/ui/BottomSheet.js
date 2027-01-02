import { useEffect, useRef, useState } from 'react'
import {
  Modal, View, Text, Animated, PanResponder, Pressable, StyleSheet, useWindowDimensions, Platform, AccessibilityInfo, Keyboard, Dimensions,
} from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { colors, type, scale, radii, motion } from '../../constants/theme'
import { headingFace } from '../../utils/headingFace'
import { t } from '../../constants/i18n'
import IconButton from './IconButton'

// White, radius 28, grabber, drag-to-close, bottom safe-area padding. ALWAYS slides.
//
// Built on RN Modal + Animated + PanResponder: no gesture-handler or Reanimated (both are
// native modules). Android back arrives as the Modal's onRequestClose, which closes only
// this sheet. `visible === true`, never truthiness: RN Modal treats `undefined` as SHOWN
// (the 2026-09-24 policy-notice incident).
//
// The Modal stays mounted through the exit animation, then onClose fires.
// `overlay`: a node rendered as the Modal's last child (a root overlay draws under a Modal), e.g. a
// permission primer hosted by the sheet. `onBackFirst`: called on Android back before the sheet closes;
// returning true means it handled the press and the sheet stays.
// `liftForKeyboard`: Android only. The Modal is statusBarTranslucent, so the keyboard does not resize it and a
// sheet with a text field stays behind the keyboard (organiser form, 19 Dec). Opt-in, so other sheets keep their look.
// `liftForKeyboard="all"`: iPhone too. KeyboardAvoidingView cannot do it here: it compares its frame inside the sheet with the
// keyboard's place on the screen, so in a bottom sheet it pads by nothing.
// `titleMaxScale`: opt-in cap on the title's text scaling, for a sheet that must also fit a keyboard.
// `titleLabel`: opt-in spoken label when the visible title is shortened.
// `adaHeading`: the title is one of ADA's own headings (never a name or partner text).
// `locked`: opt-in. While true the backdrop, the X (shown dimmed), the drag and Android back do nothing (a decision is running and must not be walked away
// from). A sheet that becomes locked while it is being dragged, or is let go while locked, springs back to its place.
// `onLockedClose`: opt-in. While locked the X stays live and calls this instead; the sheet never closes itself. The
// backdrop then does nothing, so the screen reader is not offered it.
// `onCloseStart`: opt-in. Called once when the X, backdrop, drag or back starts the slide-out (`onClose` comes after it).
// `overlayModal`: opt-in. While there is an `overlay`, the sheet and backdrop are hidden from the screen reader.
export default function BottomSheet({ visible, onClose, title, lang, children, maxHeight = 0.88, overlay = null, onBackFirst, liftForKeyboard = false, locked = false, titleLabel, titleMaxScale, adaHeading = false, onLockedClose, overlayModal = false, onCloseStart }) {
  const insets = useSafeAreaInsets()
  const { height: winH } = useWindowDimensions()
  const shown = visible === true
  const [mounted, setMounted] = useState(shown)
  const y = useRef(new Animated.Value(winH)).current
  const fade = useRef(new Animated.Value(0)).current
  const closing = useRef(false)
  const lockedRef = useRef(false)
  lockedRef.current = locked === true
  // Through a ref: the PanResponder keeps the first render's requestClose.
  const closeStartRef = useRef(onCloseStart)
  closeStartRef.current = onCloseStart
  const rootRef = useRef(null)
  const [lift, setLift] = useState(0)
  const [layoutTick, setLayoutTick] = useState(0)
  const liftY = useRef(new Animated.Value(0)).current
  const lifting = liftForKeyboard === 'all' || (liftForKeyboard && Platform.OS === 'android')
  const shiftY = useRef(Animated.add(y, liftY)).current
  useEffect(() => { if (!mounted) liftY.setValue(0) }, [mounted])
  useEffect(() => {
    if (!lifting) return
    let live = true
    AccessibilityInfo.isReduceMotionEnabled().then(reduce => {
      if (!live) return
      if (reduce) liftY.setValue(-lift)
      else Animated.timing(liftY, { toValue: -lift, duration: motion.fast, useNativeDriver: true }).start()
    }).catch(() => liftY.setValue(-lift))
    return () => { live = false }
  }, [lift])

  useEffect(() => {
    if (shown) {
      closing.current = false
      setMounted(true)
      y.setValue(winH)
      Animated.parallel([
        Animated.timing(y, { toValue: 0, duration: motion.sheetIn, useNativeDriver: true }),
        Animated.timing(fade, { toValue: 1, duration: motion.sheetIn, useNativeDriver: true }),
      ]).start()
    } else if (mounted) {
      animateOut(() => setMounted(false))
    }
  }, [shown])

  function animateOut(done) {
    Animated.parallel([
      Animated.timing(y, { toValue: winH, duration: motion.sheetOut, useNativeDriver: true }),
      Animated.timing(fade, { toValue: 0, duration: motion.sheetOut, useNativeDriver: true }),
    ]).start(done)
  }

  function requestClose() {
    if (closing.current || lockedRef.current) return
    closing.current = true
    closeStartRef.current?.()
    animateOut(() => { setMounted(false); onClose?.() })
  }

  const snapBack = () => Animated.spring(y, { toValue: 0, ...motion.spring, useNativeDriver: true }).start()
  const snapped = useRef(false)
  const pan = useRef(PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => !lockedRef.current && g.dy > 6 && Math.abs(g.dy) > Math.abs(g.dx),
    onPanResponderGrant: () => { snapped.current = false },
    onPanResponderMove: (_, g) => {
      if (lockedRef.current) { if (!snapped.current) { snapped.current = true; snapBack() } return }
      if (g.dy > 0) y.setValue(g.dy)
    },
    onPanResponderRelease: (_, g) => {
      if (lockedRef.current) { snapBack(); return }
      if (g.dy > 110 || g.vy > 0.9) requestClose()
      else snapBack()
    },
    onPanResponderTerminate: () => { if (lockedRef.current) snapBack() },
  })).current

  if (!mounted) return null
  const covered = overlayModal && !!overlay
  const behind = overlayModal
    ? { accessibilityElementsHidden: covered, importantForAccessibility: covered ? 'no-hide-descendants' : 'auto' }
    : null
  const deadBackdrop = locked === true && onLockedClose
    ? { accessible: false, accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' }
    : null
  return (
    <Modal visible transparent animationType="none" statusBarTranslucent onRequestClose={() => { if (onBackFirst?.()) return; requestClose() }}>
      <Animated.View ref={rootRef} collapsable={false} onLayout={lifting ? () => setLayoutTick(n => n + 1) : undefined} style={[StyleSheet.absoluteFill, s.backdrop, { opacity: fade }]} {...behind}>
        <Pressable style={StyleSheet.absoluteFill} onPress={requestClose}
          accessibilityRole="button" accessibilityLabel={t('uiClose', lang)} {...deadBackdrop} />
      </Animated.View>
      <Animated.View
        style={[s.sheet, { maxHeight: lift > 0 ? Math.min(winH * maxHeight, winH - lift - insets.top - 8) : winH * maxHeight,
          paddingBottom: lift > 0 ? 16 : Math.max(insets.bottom, 16),
          transform: [{ translateY: lifting ? shiftY : y }] }]}
        accessibilityViewIsModal={!covered}
        {...behind}
      >
        <View {...pan.panHandlers} style={s.handleZone}>
          <View style={s.grabber} />
          {!!title && (
            <View style={s.header}>
              <Text style={adaHeading ? [s.title, scale.heading, headingFace(lang)] : s.title} accessibilityRole="header" accessibilityLabel={titleLabel} maxFontSizeMultiplier={titleMaxScale}>{title}</Text>
              <IconButton icon="close" onPress={locked === true && onLockedClose ? onLockedClose : requestClose} disabled={locked === true && !onLockedClose} accessibilityLabel={t('uiClose', lang)} />
            </View>
          )}
        </View>
        {children}
      </Animated.View>
      {lifting && <KeyboardLift rootRef={rootRef} tick={layoutTick} onLift={setLift} />}
      {overlay}
    </Modal>
  )
}

// Mounted only by lifting sheets, so the other sheets never subscribe to the keyboard. Re-measures on the backdrop's
// layout too: a sheet opened while the keyboard is already up gets no new keyboard event.
function KeyboardLift({ rootRef, tick, onLift }) {
  // Own listeners, not useKeyboardTop: a sheet opened over an open keyboard starts from Keyboard.metrics(), and the
  // hide must still clear it (useKeyboardTop's null -> null on hide would not re-render).
  const [kbTop, setKbTop] = useState(() => {
    const m = Keyboard.isVisible?.() ? Keyboard.metrics?.() : null
    return m && m.screenY > 0 ? Math.round(m.screenY) : null
  })
  useEffect(() => {
    const ios = Platform.OS === 'ios'
    const show = Keyboard.addListener(ios ? 'keyboardWillChangeFrame' : 'keyboardDidShow', e => {
      const { height, screenY } = e.endCoordinates
      setKbTop(screenY > 0 ? Math.round(screenY) : Math.round(Dimensions.get('screen').height - height))
    })
    const hide = Keyboard.addListener(ios ? 'keyboardWillHide' : 'keyboardDidHide', () => setKbTop(null))
    return () => { show.remove(); hide.remove(); onLift(0) }
  }, [])
  useEffect(() => {
    if (kbTop == null) { onLift(0); return }
    rootRef.current?.measureInWindow((x, y, w, h) => onLift(Math.max(0, Math.round(y + h - kbTop))))
  }, [kbTop, tick])
  return null
}

const s = StyleSheet.create({
  backdrop:   { backgroundColor: 'rgba(0,0,0,0.45)' },
  sheet:      { position: 'absolute', left: 0, right: 0, bottom: 0, backgroundColor: colors.card,
                borderTopLeftRadius: radii.sheet, borderTopRightRadius: radii.sheet,
                paddingHorizontal: 20 },
  handleZone: { paddingTop: 10 },
  grabber:    { alignSelf: 'center', width: 40, height: 5, borderRadius: 3, backgroundColor: colors.border,
                marginBottom: 6 },
  header:     { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
  title:      { ...type.sheetTitle, color: colors.textPrimary, flex: 1 },
})
