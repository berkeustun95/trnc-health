import { useEffect, useRef, useState } from 'react'
import { View, Image, Animated, TouchableOpacity, StyleSheet, useWindowDimensions } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { colors, type, font, motion, press } from '../../../constants/theme'
import { t } from '../../../constants/i18n'
import { landmarkFrame, SHADE_BELOW } from '../../../utils/landmarkFrame'
import { withTimeout } from '../../../utils/withTimeout'
import useReduceMotion from '../../../utils/useReduceMotion'
import ScaledText from '../../ui/ScaledText'
import HeroCreditSheet from '../HeroCreditSheet'
import { HERO_PILL_ALPHA, CHIP_CAP, CHIP_CAP_NARROW, CHIP_PAD, CHIP_GAP, INFO_ICON } from './RedesignHero'

const SHADE = require('../../../assets/landmark/clock-shade.png')
// Scroll past this and the status bar gets its solid strip: the logo is about to pass under the clock.
export const LANDMARK_STRIP_AFTER = 4

// Behind everything on Home, scrolling with it. Takes no space and no touches: nothing on Home moves.
export function LandmarkPhoto({ landmark }) {
  const insets = useSafeAreaInsets()
  const { width } = useWindowDimensions()
  const f = landmarkFrame(width, insets.top)
  return (
    <View testID="home-landmark" pointerEvents="none" style={[s.box, { height: f.height }]}
      accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Image source={landmark.source} fadeDuration={0}
        style={{ position: 'absolute', bottom: 0, left: f.imageLeft, width: f.imageW, height: f.imageH }} />
      {landmark.shade > 0 && (
        <Image source={SHADE} resizeMode="stretch" fadeDuration={0}
          style={[s.shade, { height: insets.top + SHADE_BELOW, opacity: landmark.shade }]} />
      )}
    </View>
  )
}

// The landmark's name: opens the photo credit and the place in Keşfet. Always there with the photo, because
// the licence asks for a visible way to the credit.
export function LandmarkChip({ landmark, lang, onOpenPlace }) {
  const [open, setOpen] = useState(false)
  const [state, setState] = useState(null)   // null | 'busy' | 'failed'
  const request = useRef(0)
  function close() { request.current++; setOpen(false); setState(null) }
  // The sheet stays until the place has loaded; closing it meanwhile cancels the jump.
  async function openPlace() {
    const mine = ++request.current
    const wanted = () => request.current === mine
    setState('busy')
    const ok = await withTimeout(() => onOpenPlace(landmark.placeId, wanted), 10000).catch(() => false)
    if (!wanted()) return
    if (ok) close()
    else { request.current++; setState('failed') }
  }
  const cap = useWindowDimensions().width < 350 ? CHIP_CAP_NARROW : CHIP_CAP
  return (
    <>
      <TouchableOpacity style={s.chip} activeOpacity={press.control} onPress={() => setOpen(true)} hitSlop={{ top: 9, bottom: 9 }}
        accessibilityRole="button" accessibilityLabel={`${landmark.name}, ${t('heroCreditTitle', lang)}`}>
        <ScaledText style={s.name} numberOfLines={1} ellipsizeMode="tail" maxFontSizeMultiplier={cap}>{landmark.name}</ScaledText>
        <Ionicons name="information-circle-outline" size={INFO_ICON} color={colors.onPrimary} />
      </TouchableOpacity>
      <HeroCreditSheet visible={open} credit={landmark.credit} lang={lang} onClose={close}
        title={landmark.name} noteKey="homeLandmarkNote"
        action={onOpenPlace && { label: t('homeLandmarkOpen', lang), onPress: openPlace, busy: state === 'busy', failed: state === 'failed' }} />
    </>
  )
}

export function LandmarkStrip({ shown, style }) {
  const reduce = useReduceMotion()
  const opacity = useRef(new Animated.Value(shown ? 1 : 0)).current
  useEffect(() => {
    if (reduce) { opacity.setValue(shown ? 1 : 0); return }
    const a = Animated.timing(opacity, { toValue: shown ? 1 : 0, duration: motion.fast, useNativeDriver: true })
    a.start()
    return () => a.stop()
  }, [shown, reduce, opacity])
  return <Animated.View testID="home-status-strip" pointerEvents="none" style={[style, { opacity }]} />
}

const s = StyleSheet.create({
  box:   { position: 'absolute', top: 0, left: 0, right: 0, overflow: 'hidden' },
  shade: { position: 'absolute', top: 0, left: 0, width: '100%' },
  chip:  { flexDirection: 'row', alignItems: 'center', gap: CHIP_GAP, flexShrink: 1, marginLeft: 'auto',
           backgroundColor: `rgba(0,0,0,${HERO_PILL_ALPHA})`, borderRadius: 999, paddingHorizontal: CHIP_PAD, paddingVertical: 6 },
  name:  { ...type.meta, fontFamily: font.semibold, color: colors.onPrimary, flexShrink: 1 },
})
