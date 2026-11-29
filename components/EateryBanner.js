import { useRef, useEffect } from 'react'
import { View, Text, Animated, Image, StyleSheet } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { t } from '../constants/i18n'
import { REGION_LABEL_KEY } from '../constants/regions'
import { EATERY_CATEGORY_KEY, EATERY_BANNER_H, BANNER_BAR_ROW } from '../constants/eatery'
import { colors, type, space, elevation, motion } from '../constants/theme'
import { Card, IconButton, RemoteImage } from './ui'
import { SCRIM_FADE } from './ui/ModuleScreen'
import SplashStatusBar from './SplashStatusBar'
import { EateryLogo, PlaceholderTag, OpenChip } from './EateryBits'

// Darker than ModuleScreen's HEADER_SCRIM (0.5): there is no module tint under it, so white over a white
// photo pixel was 3.95; 0.55 is 4.74.
const BANNER_SCRIM = 0.55

// Partner page photo banner: the photo sits behind the scroll (BannerPhoto), the head card overlaps its bottom edge
// (BannerHead), and a fixed bar (BannerBar) switches from white-on-scrim to a canvas bar at BAR_SOLID_AT (a threshold, not a scroll
// crossfade: a linear one passes through glyph == background mid-ramp).
// All three are defined here, outside the screen, so a scroll-driven re-render never remounts the photo.
export const BANNER_COLLAPSE = EATERY_BANNER_H - BANNER_BAR_ROW   // scroll offset at which the photo is fully behind the bar
export const BAR_SOLID_AT = BANNER_COLLAPSE - 8                   // below BANNER_COLLAPSE: scrim only over the photo; 8 keeps the photo strip beside the card hidden
const BANNER_TINT = 0.22   // bottom tint over the photo so a white photo edge still separates from the white head card
const BANNER_TINT_H = 96
const DARK_FADE = require('../assets/oli-scenes/dark-fade.png')   // black 0.6 -> 0, the same strip ModuleScreen uses

export function BannerPhoto({ y, uri, reduce, onError }) {
  const insets = useSafeAreaInsets()
  const translateY = y.interpolate({ inputRange: [0, 1], outputRange: [0, -1], extrapolateLeft: 'clamp' })
  return (
    <Animated.View pointerEvents="none" importantForAccessibility="no-hide-descendants" accessibilityElementsHidden
      style={[s.photo, { height: EATERY_BANNER_H + insets.top, transform: [{ translateY }] }]}>
      <RemoteImage source={{ uri }} resizeMode="cover" style={s.fill} placeholderColor={colors.primaryDark}
        transition={reduce ? 0 : 200} onError={onError} accessibilityIgnoresInvertColors />
      <Image source={DARK_FADE} resizeMode="stretch" pointerEvents="none" importantForAccessibility="no" accessibilityElementsHidden style={s.tint} />
    </Animated.View>
  )
}

export function BannerBar({ lang, onBack, solid, reduce }) {
  const insets = useSafeAreaInsets()
  const solidV = useRef(new Animated.Value(solid ? 1 : 0)).current
  useEffect(() => {
    Animated.timing(solidV, { toValue: solid ? 1 : 0, duration: reduce ? 0 : motion.fast, useNativeDriver: true }).start()
  }, [solid, reduce, solidV])
  const canvasOp = solidV
  const whiteOp = solidV.interpolate({ inputRange: [0, 1], outputRange: [1, 0] })
  const title = t('menuEatery', lang)
  return (
    <View pointerEvents="box-none" style={[s.bar, { height: insets.top + BANNER_BAR_ROW, paddingTop: insets.top }]}>
      <SplashStatusBar style={solid ? 'dark' : 'light'} />
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { opacity: whiteOp }]}>
        <View style={[s.band, { height: insets.top + BANNER_BAR_ROW, backgroundColor: `rgba(0,0,0,${BANNER_SCRIM})` }]} />
        <Image source={DARK_FADE} resizeMode="stretch"
          style={[s.band, { top: insets.top + BANNER_BAR_ROW, height: SCRIM_FADE, opacity: BANNER_SCRIM / 0.6 }]} />
      </Animated.View>
      <Animated.View pointerEvents="none" style={[s.canvas, { opacity: canvasOp }]} />
      <View style={s.row}>
        <IconButton icon="chevron-back" iconSize={24} onPress={onBack} accessibilityLabel={t('back', lang)}
          style={[s.back, elevation.card]} />
        <View style={s.titleBox}>
          <Animated.View pointerEvents="none" style={[s.titleLayer, { opacity: whiteOp }]}
            importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
            <Text style={[s.title, { color: colors.onPrimary }]} numberOfLines={1}>{title}</Text>
          </Animated.View>
          <Animated.View style={[s.titleLayer, { opacity: canvasOp }]}>
            <Text style={[s.title, { color: colors.textPrimary }]} numberOfLines={1} accessibilityRole="header">{title}</Text>
          </Animated.View>
        </View>
      </View>
    </View>
  )
}

export function BannerHead({ partner, lang, open = null }) {
  const regionKey = REGION_LABEL_KEY[partner.region]
  const category = t(EATERY_CATEGORY_KEY[partner.category] || 'eateryCatRestaurant', lang)
  const sub = regionKey ? `${category} · ${t(regionKey, lang)}` : category
  return (
    <Card style={elevation.floating}>
      <View style={s.head}>
        <EateryLogo partner={partner} width={96} height={72} decorative />
        <View style={s.headText}>
          <Text style={s.name} numberOfLines={2}>{partner.name}</Text>
          <Text style={s.sub}>{sub}</Text>
          <OpenChip open={open} style={s.openChip} />
        </View>
      </View>
      {!!partner.placeholder && <PlaceholderTag lang={lang} style={s.tag} />}
      {partner.is_active === false && <PlaceholderTag lang={lang} labelKey="eateryUnpublishedTag" style={s.tag} />}
    </Card>
  )
}

const s = StyleSheet.create({
  photo:      { position: 'absolute', top: 0, left: 0, right: 0, backgroundColor: colors.primaryDark, overflow: 'hidden' },
  fill:       { width: '100%', height: '100%' },
  tint:       { position: 'absolute', left: 0, right: 0, width: '100%', bottom: 0, height: BANNER_TINT_H, opacity: BANNER_TINT, transform: [{ scaleY: -1 }] },
  band:       { position: 'absolute', top: 0, left: 0, right: 0, width: '100%' },
  bar:        { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 10 },
  canvas:     { ...StyleSheet.absoluteFillObject, backgroundColor: colors.pageBase,
                borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.divider },
  row:        { height: BANNER_BAR_ROW, flexDirection: 'row', alignItems: 'center', paddingHorizontal: space[16], gap: space[12] },
  back:       { backgroundColor: colors.card },
  titleBox:   { flex: 1, height: BANNER_BAR_ROW },
  titleLayer: { ...StyleSheet.absoluteFillObject, justifyContent: 'center' },
  title:      { ...type.sectionHeading },
  openChip:   { marginTop: space[8] },
  head:       { flexDirection: 'row', alignItems: 'center', gap: space[16] },
  headText:   { flex: 1 },
  name:       { ...type.detailTitle, color: colors.textPrimary },
  sub:        { ...type.body, color: colors.textSecondary, marginTop: space[4] },
  tag:        { marginTop: space[12] },
})
