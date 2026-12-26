// Keşfet map events mode (2026-11-07): venue markers + a bottom strip of event cards with the
// Bugün / Bu hafta sonu / Bu hafta windows. Icon markers, not pinColor: Android keeps only a pin's
// hue and the wheel is full (constants/theme.js placeColors), the walking-route marker pattern.
import { useState, useEffect, useRef } from 'react'
import { View, Text, TouchableOpacity, ScrollView, StyleSheet, ActivityIndicator, Platform, PixelRatio } from 'react-native'
import { Marker } from 'react-native-maps'
import { markerFlowProps } from '../utils/mapChildOrder'
import { Ionicons } from '@expo/vector-icons'
import { colors, category as CAT, type, radii, elevation } from '../constants/theme'
import { t } from '../constants/i18n'
import { formatPetDate } from '../constants/petsContent'
import { MAP_EVENT_RANGES, eventIcon } from '../constants/mapEvents'
import CountBubble from './CountBubble'
import EventThumbImage from './events/EventThumbImage'
import { eventClusterSize, venuePinFit, LIVE_LABEL_H, LIVE_LABEL_W } from '../utils/partnerClearance'
import { opensAtStart, liveWhen } from '../utils/eventNow'
import { liveLabelImage } from '../constants/liveLabelImages'
import { eventShareDay } from '../constants/eventShare'

export const EVENT_INK = CAT.explore.ink
const EVENT_BG = CAT.explore.bg

const hhmm = d => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
export const whenLabel = (e, lang) => { const s = new Date(e.start_date); return `${formatPetDate(s, lang)} · ${hhmm(s)}` }
export const venueLabel = loc => (loc || '').split(',')[0].trim()

// Android snapshots a custom-child Marker on first layout: track briefly, then stop (ClusterMarker).
// fit (Android): badge and selected ring stay inside the disc's box, because Android cuts a marker at 100 px.
// liveLabel (MAP_NOW): the "Şimdi" label of a live venue; undefined = the pin exactly as it was.
export function EventVenueMarker({ venue, active, onPress, liveLabel, drawAt, fit = Platform.OS === 'android' }) {
  const [tracks, setTracks] = useState(true)
  useEffect(() => {
    setTracks(true)
    const id = setTimeout(() => setTracks(false), 300)
    return () => clearTimeout(id)
  }, [active, venue.events.length, liveLabel, fit, (liveLabel || fit) ? venue.events[0].category : null])
  const n = venue.events.length
  const f = fit ? venuePinFit(PixelRatio.get()) : null
  const pinBody = (
    <View style={f ? [m.wrapFit, { width: f.box, height: f.box }] : m.wrap} collapsable={false}>
      <View style={[m.pin, f && { width: f.disc, height: f.disc, borderRadius: f.disc / 2 }, active && (fit ? m.pinFitActive : m.pinActive)]}>
        <Ionicons name={eventIcon(venue.events[0].category)} size={active ? 17 : 15} color="#fff" />
      </View>
      {n > 1 && <View style={[m.badge, fit && m.badgeFit]}><Text style={m.badgeText} allowFontScaling={Platform.OS !== 'android'}>{n}</Text></View>}
    </View>
  )
  return (
    <Marker coordinate={drawAt ?? { latitude: venue.latitude, longitude: venue.longitude }} tracksViewChanges={tracks}
      anchor={{ x: 0.5, y: 0.5 }} zIndex={active ? 2 : 1} {...markerFlowProps()}
      onPress={e => { e.stopPropagation(); onPress(venue, e) }}>
      {/* Badge inside the wrapper's box (in the row, or in its corner with fit): Android snapshots the
          marker from that box and cuts anything outside it. collapsable={false} keeps the background-less wrapper from being
          flattened away, which cut the pin itself in half on device. */}
      {liveLabel ? (
        // The label sits INSIDE the wrapper's box (Android cuts anything outside it); the blank spacer below keeps the disc on its point.
        // utils/partnerClearance.js markerBox reads the same sizes. No animation: Android draws the marker as a still picture.
        <View style={[m.liveWrap, { width: Math.max(36 + (n < 2 ? 0 : (n < 10 ? 18 : 22) - 10), LIVE_LABEL_W) }]} collapsable={false}>
          <View style={m.liveLabel}><Text style={m.liveLabelText} numberOfLines={1}>{liveLabel}</Text></View>
          {pinBody}
          <View style={m.liveSpacer} />
        </View>
      ) : pinBody}
    </Marker>
  )
}

// MAP_NOW, Android: the "Şimdi" label of a live venue as its OWN marker. react-native-maps draws a custom-child marker into a fixed 100 x 100
// pixel bitmap on the new architecture (so a label inside the disc's marker was cut); an `image` marker is loaded at its natural pixel size.
// The picture (assets/map/live-labels, 36 dp tall) has 19 dp of transparent space under the pill, so with anchor (0.5, 1) on the venue's
// coordinate the pill sits just above the disc. Pressing it does what pressing the disc does.
export function LiveLabelMarker({ venue, lang, active, onPress, drawAt }) {
  return (
    <Marker coordinate={drawAt ?? { latitude: venue.latitude, longitude: venue.longitude }} image={liveLabelImage(lang)} anchor={{ x: 0.5, y: 1 }}
      zIndex={active ? 2 : 1} {...markerFlowProps()}
      onPress={e => { e.stopPropagation(); onPress(venue, e) }} />
  )
}

// EVENTS_SOCIAL overlay: a cluster of event venues, drawn in the event colour so it never reads as a place cluster.
// iOS zIndex 1 = with the venue markers (iOS layers by zIndex, not draw order). Tracks briefly, then stops (ClusterMarker). `drawAt` = clearOfPartners moved it below a partner logo.
export function EventClusterMarker({ cluster, drawAt, onPress }) {
  const [tracks, setTracks] = useState(true)
  const count = cluster.properties.point_count
  useEffect(() => {
    setTracks(true)
    const id = setTimeout(() => setTracks(false), 300)
    return () => clearTimeout(id)
  }, [count, !!drawAt])
  const [lng, lat] = cluster.geometry.coordinates
  const size = eventClusterSize(count)
  return (
    <Marker coordinate={drawAt ?? { latitude: lat, longitude: lng }} tracksViewChanges={tracks}
      anchor={{ x: 0.5, y: 0.5 }} {...(Platform.OS === 'ios' ? { zIndex: 1 } : null)} {...markerFlowProps()}
      onPress={e => { e.stopPropagation(); onPress(cluster, e) }}>
      <CountBubble count={count} size={size} fontSize={14} style={m.bubble} textStyle={m.bubbleCount}
        icon={<Ionicons name="calendar" size={12} color="#fff" />} />
    </Marker>
  )
}

const CHIP_SLOP = { top: 7, bottom: 7, left: 4, right: 4 }

export function EventStrip({ events, counts, range, onRange, venueKey, onClearVenue, onOpen, lang, bottom, loading = false, error = false, onRetry, ranges = MAP_EVENT_RANGES, onFree = null, freeOn = false, freeAvail = false, tags = null, now = null }) {
  const scrollRef = useRef(null)
  const rangeRef = useRef(null)
  const chipX = useRef({})
  // Only the events-social range bar (the `ranges` prop) follows the active chip; the live mode keeps its own bar as it was.
  const flagPath = ranges !== MAP_EVENT_RANGES
  useEffect(() => { scrollRef.current?.scrollTo({ x: 0, animated: false }) }, [range, venueKey])
  // MAP_NOW: when the layer opens with a Şimdi chip that is not the selected range, the row starts at x = 0 (no animation) so Şimdi is
  // seen; only this first pass (the effect and the chips' first layout). Without a Şimdi chip, or with the flag off, nothing differs.
  const firstPass = useRef(true)
  const startAtZero = useRef(flagPath && opensAtStart(ranges, range))
  const skipLayoutScroll = useRef(startAtZero.current)
  useEffect(() => {
    if (!flagPath || venueKey) return
    if (firstPass.current) {
      firstPass.current = false
      if (startAtZero.current) { rangeRef.current?.scrollTo({ x: 0, animated: false }); return }
    } else skipLayoutScroll.current = false
    const x = chipX.current[range]
    if (x != null) rangeRef.current?.scrollTo({ x: Math.max(0, x - 16), animated: true })
  }, [range, venueKey, flagPath])
  // EVENTS_FIND: the Ücretsiz chip is pinned at the right, outside the scrolling date chips; hidden when nothing in this view is
  // free, kept while selected.
  const freeChip = !venueKey && onFree && (freeAvail || freeOn) ? (
    <TouchableOpacity style={[s.range, freeOn && s.rangeOn, s.freePin]} onPress={onFree} activeOpacity={0.85} hitSlop={CHIP_SLOP}
      accessibilityRole="checkbox" accessibilityState={{ checked: freeOn }} accessibilityLabel={t('evFree', lang)}>
      <Text style={[s.rangeText, freeOn && s.rangeTextOn]} numberOfLines={1}>{t('evFree', lang)}</Text>
    </TouchableOpacity>
  ) : null
  const rangeBar = (
      <ScrollView ref={rangeRef} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.ranges} style={[s.rangeBar, freeChip && s.rangeBarPinned]}>
        {venueKey ? (
          <TouchableOpacity style={[s.range, s.rangeOn]} onPress={onClearVenue} activeOpacity={0.85} hitSlop={flagPath ? CHIP_SLOP : undefined}
            accessibilityRole="button" accessibilityLabel={t('uiClose', lang)}>
            <Text style={[s.rangeText, s.rangeTextOn]} numberOfLines={1}>{venueLabel(events[0]?.location) || t('menuEvents', lang)}</Text>
            <Ionicons name="close" size={14} color={EVENT_INK} />
          </TouchableOpacity>
        ) : ranges.map(r => {
          const on = r.key === range
          return (
            <TouchableOpacity key={r.key} style={[s.range, on && s.rangeOn]} onPress={() => onRange(r.key)} activeOpacity={0.85} hitSlop={flagPath ? CHIP_SLOP : undefined}
              onLayout={flagPath ? ev => {
                const x = ev.nativeEvent.layout.x
                chipX.current[r.key] = x
                if (on && !skipLayoutScroll.current) rangeRef.current?.scrollTo({ x: Math.max(0, x - 16), animated: false })
              } : undefined}
              accessibilityRole="button" accessibilityState={{ selected: on }}>
              <Text style={[s.rangeText, on && s.rangeTextOn]}>{t(r.labelKey, lang)}</Text>
              {!loading && !error && <Text style={[s.rangeCount, on && s.rangeTextOn]}>{counts[r.key] ?? 0}</Text>}
            </TouchableOpacity>
          )
        })}
      </ScrollView>
    )
    return (
      <View style={[s.wrap, bottom != null && { bottom }]} pointerEvents="box-none">
        {freeChip ? <View style={s.rangeRow} pointerEvents="box-none">{rangeBar}{freeChip}</View> : rangeBar}
      {events.length === 0 ? (
        <View style={[s.card, s.empty, (loading || error) && s.emptyLoading]}>
          {loading
            ? <ActivityIndicator size="small" color={EVENT_INK} />
            : error
            ? <>
                <Ionicons name="cloud-offline-outline" size={18} color={colors.textSecondary} />
                <Text style={s.emptyText}>{t('mapEventsLoadError', lang)}</Text>
                <TouchableOpacity style={s.retry} onPress={onRetry} activeOpacity={0.85} hitSlop={CHIP_SLOP}
                  accessibilityRole="button" accessibilityLabel={t('tryAgain', lang)}>
                  <Text style={s.retryText}>{t('tryAgain', lang)}</Text>
                </TouchableOpacity>
              </>
            : <>
                <Ionicons name="calendar-outline" size={18} color={colors.textSecondary} />
                <Text style={s.emptyText}>{t('mapEventsEmpty', lang)}</Text>
              </>}
        </View>
      ) : (
        <ScrollView ref={scrollRef} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.row}>
          {events.map(e => (
            <TouchableOpacity key={e.id} style={[s.card, s.pick]} onPress={() => onOpen(e)} activeOpacity={0.85}
              accessibilityRole="button" accessibilityLabel={e.title}>
              {e.images?.[0]
                ? <EventThumbImage poster={e.images[0]} style={s.thumb} resizeMode="cover" accessibilityIgnoresInvertColors />
                : <View style={[s.thumb, s.thumbIcon]}><Ionicons name={eventIcon(e.category)} size={22} color={EVENT_INK} /></View>}
              <View style={s.body}>
                <Text style={s.title} numberOfLines={2}>{e.title}</Text>
                {/* MAP_NOW: "Şimdi" / "Sıradaki" inline in the when line, so the card keeps its height. */}
                <Text style={s.when} numberOfLines={1}>
                  {tags?.[e.id] ? <Text style={tags[e.id] === 'now' ? s.tagNow : s.tagNext}>{t(tags[e.id] === 'now' ? 'mapNow' : 'mapNext', lang)}{' · '}</Text> : null}
                  {tags?.[e.id] ? (tags[e.id] === 'now' ? liveWhen(e, now ?? new Date(), d => eventShareDay(d, lang)) : eventShareDay(e.start_date, lang)) : whenLabel(e, lang)}
                </Text>
                {!!e.location && <Text style={s.where} numberOfLines={1}>{venueLabel(e.location)}</Text>}
              </View>
            </TouchableOpacity>
          ))}
        </ScrollView>
      )}
    </View>
  )
}

const m = StyleSheet.create({
  // No elevation: it lifted the pin above the badge, and marker snapshots drop shadows anyway.
  pin:       { width: 32, height: 32, borderRadius: 16, backgroundColor: EVENT_INK, borderWidth: 2, borderColor: '#fff',
               alignItems: 'center', justifyContent: 'center' },
  pinActive: { width: 38, height: 38, borderRadius: 19 },
  pinFitActive: { borderWidth: 4 },
  wrapFit:   { alignItems: 'center', justifyContent: 'center' },
  badgeFit:  { position: 'absolute', top: 0, right: 0, marginLeft: 0, marginTop: 0 },
  wrap:      { flexDirection: 'row', alignItems: 'flex-start', padding: 2 },
  badge:     { marginLeft: -10, marginTop: -2, minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 4,
               backgroundColor: '#fff', borderWidth: 1.5, borderColor: EVENT_INK, alignItems: 'center', justifyContent: 'center' },
  bubble:    { alignItems: 'center', justifyContent: 'center', backgroundColor: EVENT_INK, borderWidth: 2.5, borderColor: '#fff' },
  bubbleCount: { fontSize: 14, fontFamily: 'Inter_700Bold', color: '#fff', marginTop: -1 },
  liveWrap:  { alignItems: 'center' },
  liveLabel: { height: LIVE_LABEL_H, justifyContent: 'center', alignItems: 'center' },
  liveLabelText: { overflow: 'hidden', maxWidth: LIVE_LABEL_W, paddingHorizontal: 6, paddingVertical: 1, borderRadius: 8, backgroundColor: colors.dangerInk,
                   borderWidth: 1, borderColor: '#fff', fontSize: 11, fontFamily: 'Inter_700Bold', color: '#fff' },
  liveSpacer: { height: LIVE_LABEL_H },
  badgeText: { fontSize: 11, fontFamily: 'Inter_700Bold', color: EVENT_INK },
})

const s = StyleSheet.create({
  wrap:        { position: 'absolute', left: 0, right: 0, bottom: 24, gap: 8 },
  rangeBar:    { flexGrow: 0 },
  rangeBarPinned: { flexGrow: 0, flexShrink: 1, minWidth: 0 },
  rangeRow:    { flexDirection: 'row', alignItems: 'center' },
  freePin:     { marginLeft: 4, marginRight: 16 },
  ranges:      { paddingHorizontal: 16, gap: 8 },
  range:       { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 7, borderRadius: radii.pill,
                 backgroundColor: colors.cardBg, borderWidth: 1.5, borderColor: colors.border, ...elevation.floating },
  rangeOn:     { backgroundColor: EVENT_BG, borderColor: EVENT_INK },
  rangeText:   { fontSize: 13, fontFamily: 'Inter_700Bold', color: colors.textSecondary, maxWidth: 220 },
  rangeTextOn: { color: EVENT_INK },
  rangeCount:  { fontSize: 12, fontFamily: 'Inter_400Regular', color: colors.textSecondary },
  row:         { paddingHorizontal: 16, gap: 10 },
  card:        { backgroundColor: colors.cardBg, borderRadius: radii.card, ...elevation.floating },
  pick:        { width: 260, flexDirection: 'row', gap: 10, padding: 10 },
  thumb:       { width: 64, height: 64, borderRadius: radii.tile, backgroundColor: colors.border },
  thumbIcon:   { backgroundColor: EVENT_BG, alignItems: 'center', justifyContent: 'center' },
  body:        { flex: 1, gap: 2 },
  title:       { ...type.rowTitle, fontSize: 14, color: colors.textPrimary },
  when:        { ...type.small, color: EVENT_INK, fontFamily: 'Inter_600SemiBold' },
  where:       { ...type.small, color: colors.textSecondary },
  tagNow:      { fontFamily: 'Inter_700Bold', color: colors.dangerInk },
  tagNext:     { fontFamily: 'Inter_700Bold', color: colors.textSecondary },
  empty:       { marginHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 8, padding: 16 },
  // 84 = thumb 64 + 2 x 10 padding (s.thumb / s.pick): the strip keeps its height when the cards arrive
  emptyLoading: { minHeight: 84, justifyContent: 'center' },
  emptyText:   { flex: 1, ...type.body, color: colors.textSecondary },
  retry:       { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, borderWidth: 1, backgroundColor: EVENT_BG, borderColor: EVENT_INK },
  retryText:   { fontSize: 13, fontFamily: 'Inter_700Bold', color: EVENT_INK },
})
