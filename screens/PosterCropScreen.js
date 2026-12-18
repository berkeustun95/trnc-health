import { useState, useEffect, useRef } from 'react'
import { View, Text, ScrollView, Image, ActivityIndicator, PanResponder, Dimensions, useWindowDimensions, StyleSheet } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { Button, IconButton, RemoteImage } from '../components/ui'
import { PosterRulesLine } from '../components/events/PosterRules'
import { BG_DARK } from '../components/home/redesign/OliBar'
import { colors, category as CAT, type, radii, font, elevation } from '../constants/theme'
import { t } from '../constants/i18n'
import { defaultCrop, normalizeCrop, panCrop, zoomCrop, rotateCrop, setFit, aspectKind, thumbStyleFor } from '../utils/posterCrop'

// ─── Afişi yerleştir (events organiser, slice 2, screen A) ───────────────────────────────────────────
// Dark teal ground (the Oli ground, BG_DARK from OliBar). The poster is dragged and pinched under a fixed square frame; outside the frame is
// dimmed. The file is never cropped: "Bu haliyle kullan" hands the numbers (utils/posterCrop.js) to the form, which saves them as poster_crop.
// Pure JS: PanResponder + RN transforms.
//   uri, width, height   the poster (a local file after a pick, a signed link for a saved one: the size is then read with Image.getSize)
//   initialCrop          the saved poster_crop, or null (the centred square)
//   onUse(crop)          "Bu haliyle kullan"; onBack() closes without saving

const DIM = 'rgba(8,75,74,0.74)'
const FRAME_PAD = 28
const FRAME_MAX = 320

// The events-list card is a fixed 160 high with a thumb of THUMB_W (screens/EventsScreen.js CARD_H / THUMB_W; the thumb is capped at 45% of the
// card, so it is a little taller than wide on narrow phones). Same numbers here so the preview crops exactly like the list.
const CARD_H = 160
const THUMB_W = Math.min(CARD_H, (Dimensions.get('window').width - 32) * 0.45)

// One or two fingers → { n, x, y, dist } (x / y = their middle), or null.
function snapshot(touches) {
  const n = touches?.length ?? 0
  if (!n) return null
  const a = touches[0]
  if (n === 1) return { n, x: a.pageX, y: a.pageY, dist: 0 }
  const b = touches[1]
  return { n: 2, x: (a.pageX + b.pageX) / 2, y: (a.pageY + b.pageY) / 2, dist: Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY) }
}

// A faithful small copy of the list card (EventsScreen EventCard): square thumb on the left, category / title / venue / date on the right.
function ListCardPreview({ crop, size, uri, category, title, venue, dateText }) {
  const st = thumbStyleFor(crop, THUMB_W, CARD_H, size)
  return (
    <View style={s.card} accessible accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <View style={s.thumb}>{!!st && <RemoteImage source={{ uri }} style={st} resizeMode="stretch" accessibilityIgnoresInvertColors />}</View>
      <View style={s.cardBody}>
        {!!category && (
          <>
            <Text style={s.catLabel} numberOfLines={1}>{category}</Text>
            <View style={s.divider} />
          </>
        )}
        <Text style={s.cardTitle} numberOfLines={2}>{title}</Text>
        <View style={s.divider} />
        {!!venue && (
          <View style={s.infoRow}>
            <Ionicons name="location-outline" size={12} color={colors.textSecondary} />
            <Text style={s.infoText} numberOfLines={1}>{venue}</Text>
          </View>
        )}
        {!!dateText && (
          <View style={s.infoRow}>
            <Ionicons name="calendar-outline" size={12} color={colors.textSecondary} />
            <Text style={s.infoText} numberOfLines={1}>{dateText}</Text>
          </View>
        )}
      </View>
    </View>
  )
}

export default function PosterCropScreen({ lang, uri, width = null, height = null, initialCrop = null, category = '', title = '', venue = '', dateText = '', onUse, onBack, onOpenRules }) {
  const insets = useSafeAreaInsets()
  const { width: winW } = useWindowDimensions()
  const [size, setSize] = useState(width > 0 && height > 0 ? { iw: width, ih: height } : null)
  const [sizeErr, setSizeErr] = useState(false)
  const [crop, setCrop] = useState(null)
  const cropRef = useRef(null)
  const lastRef = useRef(null)
  const frameRef = useRef(1)

  const frame = Math.min(winW - 48, FRAME_MAX)
  frameRef.current = frame
  const fx = (winW - frame) / 2

  useEffect(() => {
    if (size) return
    let gone = false
    Image.getSize(uri, (w, h) => { if (!gone) { if (w > 0 && h > 0) setSize({ iw: w, ih: h }); else setSizeErr(true) } }, () => { if (!gone) setSizeErr(true) })
    return () => { gone = true }
  }, [])

  useEffect(() => {
    if (!size || cropRef.current) return
    const first = normalizeCrop(initialCrop, size.iw, size.ih) ?? defaultCrop(size.iw, size.ih)
    cropRef.current = first
    setCrop(first)
  }, [size])

  const put = c => { cropRef.current = c; setCrop(c) }

  // Built once; it reads the live crop and frame through refs. A finger drags, two fingers also zoom; a gesture on a fitted poster leaves fit first.
  const responder = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: e => { lastRef.current = snapshot(e.nativeEvent.touches) },
    onPanResponderMove: e => {
      const cur = snapshot(e.nativeEvent.touches)
      const prev = lastRef.current
      lastRef.current = cur
      let c = cropRef.current
      if (!c || !cur || !prev || cur.n !== prev.n) return
      const dx = cur.x - prev.x
      const dy = cur.y - prev.y
      const zoom = cur.n === 2 && prev.dist > 0 ? cur.dist / prev.dist : 1
      if (!dx && !dy && zoom === 1) return
      if (c.fit) c = setFit(c, false)
      c = panCrop(c, dx, dy, frameRef.current)
      if (zoom !== 1) c = zoomCrop(c, zoom)
      put(c)
    },
    onPanResponderRelease: () => { lastRef.current = null },
    onPanResponderTerminate: () => { lastRef.current = null },
  })).current

  const kind = crop ? aspectKind(crop.iw, crop.ih, crop.rot) : null
  const nonSquare = kind === 'landscape' || kind === 'portrait'
  const img = crop ? thumbStyleFor(crop, frame) : null
  const stageH = frame + FRAME_PAD * 2

  return (
    <View style={s.layer}>
      <View style={[s.head, { paddingTop: insets.top + 8 }]}>
        <IconButton icon="chevron-back" iconSize={24} variant="frosted" onPress={onBack} accessibilityLabel={t('back', lang)} style={s.round} />
        <Text style={s.title} numberOfLines={2} accessibilityRole="header">{t('evOrgCropTitle', lang)}</Text>
      </View>

      <ScrollView style={s.fill} contentContainerStyle={s.scroll} showsVerticalScrollIndicator={false}>
        <Text style={s.lead}>{t('evOrgCropLead', lang)}</Text>

        <View style={[s.stage, { width: winW, height: stageH }]} {...(crop ? responder.panHandlers : {})}
          accessible accessibilityLabel={t('evOrgCropLead', lang)}>
          {img && <RemoteImage source={{ uri }} style={{ ...img, left: img.left + fx, top: img.top + FRAME_PAD }} resizeMode="stretch" placeholderColor="transparent" accessibilityIgnoresInvertColors />}
          {!crop && !sizeErr && <ActivityIndicator color="#FFFFFF" style={s.center} />}
          {!crop && sizeErr && <Text style={[s.error, s.center]} accessibilityRole="alert">{t('evOrgErrNet', lang)}</Text>}
          {!!crop && (
            <>
              <View pointerEvents="none" style={[s.dim, { left: 0, top: 0, width: winW, height: FRAME_PAD }]} />
              <View pointerEvents="none" style={[s.dim, { left: 0, top: FRAME_PAD + frame, width: winW, height: FRAME_PAD }]} />
              <View pointerEvents="none" style={[s.dim, { left: 0, top: FRAME_PAD, width: fx, height: frame }]} />
              <View pointerEvents="none" style={[s.dim, { left: fx + frame, top: FRAME_PAD, width: fx, height: frame }]} />
              <View pointerEvents="none" style={[s.frame, { left: fx, top: FRAME_PAD, width: frame, height: frame }]}>
                {[1, 2].map(i => <View key={`v${i}`} style={[s.gridV, { left: (frame * i) / 3 - 0.5 }]} />)}
                {[1, 2].map(i => <View key={`h${i}`} style={[s.gridH, { top: (frame * i) / 3 - 0.5 }]} />)}
              </View>
            </>
          )}
        </View>

        <View style={s.tools}>
          <IconButton icon="refresh-outline" variant="frosted" onPress={() => crop && put(rotateCrop(crop))} disabled={!crop} accessibilityLabel={t('evOrgCropRotate', lang)} style={s.round} />
          {nonSquare || crop?.fit
            ? <Button title={t(crop?.fit ? 'evOrgCropFill' : 'evOrgCropFit', lang)} variant="onDark" onPress={() => crop && put(setFit(crop, !crop.fit))} wrap style={s.fitBtn} />
            : null}
        </View>

        <View style={s.notes}>
          {nonSquare && !crop?.fit && <Text style={s.warn}>{t(kind === 'landscape' ? 'evOrgCropLandscape' : 'evOrgCropPortrait', lang)}</Text>}
          <Text style={s.note}>{t('evOrgCropNote', lang)}</Text>
        </View>

        <Text style={s.previewLabel}>{t('evOrgCropPreview', lang)}</Text>
        <View style={s.previewWrap}>
          {!!crop && <ListCardPreview crop={crop} size={size} uri={uri} category={category} title={title || t('evOrgTitlePh', lang)} venue={venue} dateText={dateText} />}
        </View>

        <View style={s.rules}><PosterRulesLine lang={lang} onOpen={onOpenRules} onDark /></View>
      </ScrollView>

      <View style={[s.bar, { paddingBottom: Math.max(insets.bottom, 12) + 4 }]}>
        <Button title={t('evOrgCropUse', lang)} variant="inverse" onPress={() => crop && onUse(crop)} disabled={!crop} fullWidth style={s.useBtn} />
      </View>
    </View>
  )
}

const s = StyleSheet.create({
  layer:       { ...StyleSheet.absoluteFillObject, zIndex: 20, elevation: 20, backgroundColor: BG_DARK },
  fill:        { flex: 1 },
  head:        { flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12, paddingBottom: 8 },
  round:       { width: 44, height: 44, borderRadius: 22 },
  title:       { flex: 1, ...type.sectionHeading, color: '#FFFFFF' },
  scroll:      { paddingBottom: 24 },
  lead:        { ...type.body, color: 'rgba(255,255,255,0.92)', textAlign: 'center', paddingHorizontal: 24, marginTop: 4 },

  stage:       { marginTop: 8, overflow: 'hidden', backgroundColor: 'transparent' },
  center:      { position: 'absolute', alignSelf: 'center', top: '45%' },
  error:       { ...type.small, color: '#FFFFFF', textAlign: 'center', paddingHorizontal: 24 },
  dim:         { position: 'absolute', backgroundColor: DIM },
  frame:       { position: 'absolute', borderWidth: 2, borderColor: '#FFFFFF', backgroundColor: 'transparent' },
  gridV:       { position: 'absolute', top: 0, bottom: 0, width: 1, backgroundColor: 'rgba(255,255,255,0.5)' },
  gridH:       { position: 'absolute', left: 0, right: 0, height: 1, backgroundColor: 'rgba(255,255,255,0.5)' },

  tools:       { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 12, paddingHorizontal: 16, marginTop: 4 },
  fitBtn:      { flexShrink: 1 },
  notes:       { paddingHorizontal: 24, marginTop: 12, gap: 6 },
  warn:        { ...type.small, fontFamily: font.semibold, color: '#FFFFFF', textAlign: 'center' },
  note:        { ...type.small, color: 'rgba(255,255,255,0.8)', textAlign: 'center' },

  previewLabel: { ...type.rowTitle, color: '#FFFFFF', paddingHorizontal: 16, marginTop: 20, marginBottom: 8 },
  previewWrap: { paddingHorizontal: 16 },
  rules:       { paddingHorizontal: 16, marginTop: 16 },

  bar:         { flexShrink: 0, paddingHorizontal: 16, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: 'rgba(255,255,255,0.2)', backgroundColor: BG_DARK },
  useBtn:      { minHeight: 52, borderRadius: 14 },

  card:        { flexDirection: 'row', backgroundColor: 'rgba(255,255,255,0.93)', borderRadius: 20, overflow: 'hidden', minHeight: CARD_H, ...elevation.card },
  thumb:       { width: THUMB_W, height: CARD_H, overflow: 'hidden', backgroundColor: colors.soft },
  cardBody:    { flex: 1, paddingHorizontal: 13, paddingVertical: 10, justifyContent: 'center', minWidth: 0 },
  catLabel:    { ...type.caption, fontFamily: font.bold, lineHeight: 16, color: CAT.explore.ink, letterSpacing: 0.4 },
  divider:     { height: 1, backgroundColor: colors.divider, marginVertical: 5 },
  cardTitle:   { ...type.rowTitle, minHeight: 40, color: colors.textPrimary },
  infoRow:     { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 3 },
  infoText:    { ...type.meta, lineHeight: 17, color: colors.textSecondary, flex: 1 },
})
