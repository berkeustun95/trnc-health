import { useState, useEffect, useRef } from 'react'
import { View, Text, ScrollView, TouchableOpacity, TextInput, KeyboardAvoidingView, Platform, ActivityIndicator, StyleSheet } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import MapView from 'react-native-maps'
import { supabase } from '../../lib/supabase'
import { PageCanvas, IconButton, Button } from '../ui'
import { colors, type, radii, font, elevation, press, TAP } from '../../constants/theme'
import { t } from '../../constants/i18n'
import { MAP_PROVIDER } from '../../utils/googleMap'
import { resolveRegion } from '../../utils/resolveRegion'
import { REGION_LABEL_KEY } from '../../constants/regions'
import { TRNC_CENTER } from '../../constants/mapSources'
import { hintHasContact } from '../../utils/eventDraft'

// ─── Yer (events organiser, slice 2, screen B) ───────────────────────────────────────────────────────
// A full-page layer the form owns (its back step closes it). Two ways to say where: search ADA's own Keşfet places by name, or drop a pin
// on the map. Nothing from Google, and no "nearby" list: Keşfet rows appear only for what the person types.
//   current          { place_id, venue_name, latitude, longitude, venue_hint } as on the form
//   currentName      the name the form shows for a Keşfet venue (the draft only stores the place id)
//   userLocation     { latitude, longitude } only when App already holds a fix; this page never asks for permission
//   onApply(v)       v = the five venue fields; the form writes them and closes the page. A Keşfet pick clears the pin, a pin clears the place id.
// The page scrolls as one; the map has a fixed height and freezes the page scroll while a finger is dragging it.

const SEARCH_MIN = 2
const SEARCH_MS = 300
const NAME_MIN = 2
const NAME_MAX = 120
const HINT_MAX = 80
const MAP_H = 300
const PIN_H = 44
const POINT_DELTA = 0.01

const sanitiseLike = q => q.replace(/[\\%_]/g, m => '\\' + m)
const round6 = n => Number(n.toFixed(6))

function startRegion(current, userLocation) {
  if (current?.latitude != null && current?.longitude != null && !current?.place_id) {
    return { latitude: Number(current.latitude), longitude: Number(current.longitude), latitudeDelta: POINT_DELTA, longitudeDelta: POINT_DELTA }
  }
  if (userLocation && Number.isFinite(userLocation.latitude) && Number.isFinite(userLocation.longitude)) {
    return { latitude: userLocation.latitude, longitude: userLocation.longitude, latitudeDelta: POINT_DELTA, longitudeDelta: POINT_DELTA }
  }
  return { ...TRNC_CENTER }
}

function Segment({ label, on, onPress }) {
  return (
    <TouchableOpacity style={[s.seg, on && s.segOn]} onPress={onPress} activeOpacity={press.small} accessibilityRole="tab" accessibilityState={{ selected: on }}>
      <Text style={[s.segText, on && s.segTextOn]} numberOfLines={2}>{label}</Text>
    </TouchableOpacity>
  )
}

function PlaceRow({ name, sub, selected, onPress, last, selectedLabel }) {
  return (
    <TouchableOpacity style={[s.row, !last && s.rowDivider]} onPress={onPress} activeOpacity={press.small} accessibilityRole="button"
      accessibilityLabel={[name, sub, selected ? selectedLabel : null].filter(Boolean).join(', ')} accessibilityState={{ selected }}>
      <View style={s.well}><Ionicons name="location-outline" size={20} color={colors.primaryDark} /></View>
      <View style={s.rowBody}>
        <Text style={s.rowName} numberOfLines={2}>{name}</Text>
        {!!sub && <Text style={s.rowSub} numberOfLines={2}>{sub}</Text>}
      </View>
      {selected && <Ionicons name="checkmark-circle" size={22} color={colors.primary} />}
    </TouchableOpacity>
  )
}

export default function VenuePage({ lang, current, currentName = '', userLocation = null, onApply, onBack }) {
  const insets = useSafeAreaInsets()
  const hasPin = current?.latitude != null && current?.longitude != null && !current?.place_id
  const [seg, setSeg] = useState(hasPin ? 'pin' : 'explore')
  const scrollRef = useRef(null)

  // Keşfet search
  const [query, setQuery] = useState('')
  const [results, setResults] = useState(null)   // null = nothing searched yet
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const seq = useRef(0)

  useEffect(() => {
    const q = query.trim()
    const id = ++seq.current
    if (q.length < SEARCH_MIN) { setResults(null); setLoading(false); setFailed(false); return }
    setLoading(true)
    const timer = setTimeout(async () => {
      let rows = null
      try {
        // ADA's own places only: active and not hidden (RLS drops the rest for readers too), the columns this list shows, a short page.
        const { data, error } = await supabase.from('places')
          .select('id, name, region')
          .eq('status', 'active').is('hidden_at', null)
          .ilike('name', `%${sanitiseLike(q)}%`)
          .order('name').limit(20)
        if (!error) rows = data ?? []
      } catch { /* shown as the connection line */ }
      if (id !== seq.current) return
      setLoading(false)
      setFailed(rows == null)
      setResults(rows ?? [])
    }, SEARCH_MS)
    return () => clearTimeout(timer)
  }, [query])

  function pickPlace(p) {
    onApply({ place_id: p.id, venue_name: p.name, latitude: null, longitude: null, venue_hint: null })
  }

  // Pin mode
  const initial = useRef(startRegion(current, userLocation)).current
  const [centre, setCentre] = useState({ latitude: initial.latitude, longitude: initial.longitude })
  const centreRef = useRef(centre)
  const [scrollOn, setScrollOn] = useState(true)
  const [name, setName] = useState(hasPin ? current?.venue_name ?? '' : '')
  const [hint, setHint] = useState(hasPin ? current?.venue_hint ?? '' : '')
  const regionSlug = resolveRegion(centre.latitude, centre.longitude)
  const regionText = regionSlug && REGION_LABEL_KEY[regionSlug] ? t(REGION_LABEL_KEY[regionSlug], lang) : ''
  const cleanName = name.trim()
  const nameOk = cleanName.length >= NAME_MIN && cleanName.length <= NAME_MAX
  const hintBad = hintHasContact(hint)
  const canUse = nameOk && !hintBad

  function usePin() {
    if (!canUse) return
    const c = centreRef.current
    onApply({ place_id: null, venue_name: cleanName, latitude: round6(c.latitude), longitude: round6(c.longitude), venue_hint: hint.trim() || null })
  }

  const showCurrent = !!current?.place_id && !query.trim()
  const q = query.trim()

  return (
    <PageCanvas style={s.layer}>
      <View style={[s.head, { paddingTop: insets.top + 8 }]}>
        <IconButton icon="chevron-back" iconSize={24} variant="frosted" onPress={onBack} accessibilityLabel={t('back', lang)} style={s.round} />
        <Text style={s.title} numberOfLines={2} accessibilityRole="header">{t('evOrgFVenue', lang)}</Text>
      </View>
      <KeyboardAvoidingView style={s.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView ref={scrollRef} style={s.fill} scrollEnabled={scrollOn} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}
          contentContainerStyle={[s.body, { paddingBottom: seg === 'pin' ? 24 : Math.max(insets.bottom, 12) + 24 }]}>
          <View style={s.segs} accessibilityRole="tablist">
            <Segment label={t('evOrgVSegExplore', lang)} on={seg === 'explore'} onPress={() => setSeg('explore')} />
            <Segment label={t('evOrgVSegPin', lang)} on={seg === 'pin'} onPress={() => setSeg('pin')} />
          </View>

          {seg === 'explore' && (
            <>
              <View style={s.search}>
                <Ionicons name="search" size={18} color={colors.textSecondary} />
                <TextInput style={s.searchInput} value={query} onChangeText={setQuery} maxLength={60} placeholder={t('evOrgVSearch', lang)}
                  placeholderTextColor={colors.textSecondary} accessibilityLabel={t('evOrgVSearch', lang)} autoCorrect={false} autoComplete="off"
                  importantForAutofill="no" textContentType="none" returnKeyType="search" />
                {loading
                  ? <ActivityIndicator size="small" color={colors.primary} style={s.searchEnd} />
                  : !!query && (
                    <TouchableOpacity onPress={() => setQuery('')} style={s.searchEnd} accessibilityRole="button" accessibilityLabel={t('eateryPinClearSearch', lang)}>
                      <Ionicons name="close-circle" size={20} color={colors.textSecondary} />
                    </TouchableOpacity>
                  )}
              </View>

              {showCurrent && (
                <View style={s.card}>
                  <PlaceRow name={currentName || t('evOrgVenueChosen', lang)} sub={t('evOrgVCurrent', lang)} selected last selectedLabel={t('evOrgVCurrent', lang)}
                    onPress={onBack} />
                </View>
              )}

              {q.length < SEARCH_MIN && <Text style={s.help}>{t('evOrgVSearchHint', lang)}</Text>}

              {failed && q.length >= SEARCH_MIN && <Text style={s.help} accessibilityLiveRegion="polite">{t('evOrgErrNet', lang)}</Text>}
              {!failed && results && q.length >= SEARCH_MIN && results.length === 0 && !loading && (
                <Text style={s.help} accessibilityLiveRegion="polite">{t('evOrgVNone', lang)}</Text>
              )}
              {!failed && results && q.length >= SEARCH_MIN && results.length > 0 && (
                <View style={s.card}>
                  {results.map((p, i) => {
                    const region = REGION_LABEL_KEY[p.region] ? t(REGION_LABEL_KEY[p.region], lang) : ''
                    return (
                      <PlaceRow key={p.id} name={p.name} sub={[region, t('evOrgVListed', lang)].filter(Boolean).join(' · ')}
                        selected={current?.place_id === p.id} selectedLabel={t('evOrgVCurrent', lang)} last={i === results.length - 1} onPress={() => pickPlace(p)} />
                    )
                  })}
                </View>
              )}
            </>
          )}

          {seg === 'pin' && (
            <>
              <Text style={s.pinQ}>{t('evOrgVPinQ', lang)}</Text>
              <Text style={s.pinHelp}>{t('evOrgVPinHelp', lang)}</Text>
              <View style={s.mapWrap}>
                <View style={StyleSheet.absoluteFill} accessible accessibilityLabel={t('evOrgVMapA11y', lang)}>
                  <MapView style={StyleSheet.absoluteFill} provider={MAP_PROVIDER} initialRegion={initial}
                    onPanDrag={() => setScrollOn(false)}
                    onRegionChangeComplete={r => {
                      const c = { latitude: r.latitude, longitude: r.longitude }
                      centreRef.current = c
                      setCentre(c)
                      setScrollOn(true)
                    }}
                    toolbarEnabled={false} rotateEnabled={false} pitchEnabled={false} showsUserLocation={false} />
                </View>
                <View pointerEvents="none" style={[StyleSheet.absoluteFill, s.pinWrap]} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
                  <Ionicons name="location" size={PIN_H} color={colors.primary} style={s.pin} />
                  <View style={s.dot} />
                </View>
              </View>
              {!!regionText && (
                <View style={s.regionLine} accessibilityLiveRegion="polite">
                  <Ionicons name="navigate-outline" size={16} color={colors.textSecondary} />
                  <Text style={s.regionText}>{regionText}</Text>
                </View>
              )}

              <View style={s.card}>
                <View style={s.field}>
                  <Text style={s.label}>{t('evOrgVName', lang)}</Text>
                  <TextInput style={s.input} value={name} onChangeText={setName} maxLength={NAME_MAX} accessibilityLabel={t('evOrgVName', lang)}
                    onFocus={() => setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 250)} returnKeyType="next" />
                </View>
                <View style={[s.field, s.fieldLast]}>
                  <View style={s.labelRow}>
                    <Text style={s.label}>{t('evOrgVHint', lang)}</Text>
                    <Text style={s.counter} accessibilityElementsHidden importantForAccessibility="no">{hint.length}/{HINT_MAX}</Text>
                  </View>
                  <TextInput style={[s.input, hintBad && s.inputBad]} value={hint} onChangeText={setHint} maxLength={HINT_MAX}
                    placeholder={t('evOrgVHintPh', lang)} placeholderTextColor={colors.textSecondary} accessibilityLabel={t('evOrgVHint', lang)}
                    onFocus={() => setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 250)} />
                  {hintBad && <Text style={s.error} accessibilityLiveRegion="polite">{t('evOrgVHintContact', lang)}</Text>}
                </View>
              </View>
              <Text style={s.note}>{t('evOrgVNote', lang)}</Text>
            </>
          )}
        </ScrollView>

        {seg === 'pin' && (
          <View style={[s.bar, { paddingBottom: Math.max(insets.bottom, 12) }]}>
            <Button fullWidth icon="checkmark" title={t('evOrgVUse', lang)} onPress={usePin} disabled={!canUse}
              disabledHint={!nameOk ? t('evOrgVNameNeeded', lang) : undefined} />
          </View>
        )}
      </KeyboardAvoidingView>
    </PageCanvas>
  )
}

const s = StyleSheet.create({
  layer:       { ...StyleSheet.absoluteFillObject, zIndex: 30, elevation: 30 },
  fill:        { flex: 1 },
  head:        { flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12, paddingBottom: 8 },
  round:       { width: 44, height: 44, borderRadius: 22 },
  title:       { flex: 1, ...type.sectionHeading, color: colors.textPrimary },
  body:        { paddingHorizontal: 16, paddingTop: 8, gap: 12 },

  segs:        { flexDirection: 'row', backgroundColor: colors.card, borderRadius: radii.md, padding: 4, gap: 4, ...elevation.card },
  seg:         { flex: 1, minHeight: TAP, borderRadius: radii.sm, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8, paddingVertical: 6 },
  segOn:       { backgroundColor: colors.primary },
  segText:     { ...type.rowTitle, color: colors.textPrimary, textAlign: 'center' },
  segTextOn:   { color: colors.onPrimary },

  search:      { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 14, minHeight: 52, borderRadius: radii.md, backgroundColor: colors.card, ...elevation.card },
  searchInput: { flex: 1, minHeight: 52, ...type.body, color: colors.textPrimary, paddingVertical: 8 },
  searchEnd:   { width: TAP, height: TAP, alignItems: 'center', justifyContent: 'center' },
  help:        { ...type.small, color: colors.textSecondary, paddingHorizontal: 4 },

  card:        { backgroundColor: colors.card, borderRadius: radii.card, paddingHorizontal: 14, ...elevation.card },
  row:         { minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12 },
  rowDivider:  { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  well:        { width: 40, height: 40, borderRadius: radii.md, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center' },
  rowBody:     { flex: 1, minWidth: 0 },
  rowName:     { ...type.rowTitle, color: colors.textPrimary },
  rowSub:      { ...type.small, color: colors.textSecondary, marginTop: 2 },

  pinQ:        { ...type.sheetTitle, color: colors.textPrimary, paddingHorizontal: 4 },
  pinHelp:     { ...type.body, color: colors.textSecondary, paddingHorizontal: 4, marginTop: -6 },
  mapWrap:     { height: MAP_H, borderRadius: radii.card, overflow: 'hidden', backgroundColor: colors.card, ...elevation.card },
  pinWrap:     { alignItems: 'center', justifyContent: 'center' },
  pin:         { marginBottom: PIN_H },
  dot:         { position: 'absolute', width: 8, height: 8, borderRadius: radii.pill, backgroundColor: colors.primaryDark, opacity: 0.5 },
  regionLine:  { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 4 },
  regionText:  { ...type.small, fontFamily: font.semibold, color: colors.textSecondary },

  field:       { paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  fieldLast:   { borderBottomWidth: 0 },
  labelRow:    { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  label:       { ...type.meta, color: colors.textSecondary, flexShrink: 1 },
  counter:     { ...type.meta, color: colors.textSecondary },
  input:       { minHeight: TAP, ...type.body, color: colors.textPrimary, paddingVertical: 8 },
  inputBad:    { color: colors.dangerInk },
  error:       { ...type.small, color: colors.dangerInk, marginTop: 4 },
  note:        { ...type.small, color: colors.textSecondary, paddingHorizontal: 4 },

  bar:         { flexShrink: 0, backgroundColor: colors.card, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, paddingHorizontal: 16, paddingTop: 12 },
})
