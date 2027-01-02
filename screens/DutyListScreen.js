import { useState, useEffect, useMemo, useRef } from 'react'
import LocationOffRow from '../components/LocationOffRow'
import { View, Text, TouchableOpacity, StyleSheet, ActivityIndicator, AppState, Linking, SectionList, FlatList, ScrollView, Animated, useWindowDimensions } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { Feather, Ionicons } from '@expo/vector-icons'
import { supabase } from '../lib/supabase'
import PageBackground from '../components/PageBackground'
import ScreenHeader from '../components/ScreenHeader'
import { colors, shadow } from '../constants/theme'
import { t, dateLocale } from '../constants/i18n'
import { intlTrusted, monthNames } from '../constants/months'
import { REGION_TO_DUTY } from '../constants/regions'
import { dutyStatus, localDateKey, DUTY_FRESH, DUTY_PARTIAL } from '../utils/dutyStatus'
import { peekList, readList, saveList } from '../utils/listCache'
import { withTimeout } from '../utils/withTimeout'
import { buildFacilityIndex, buildCoordsIndex, dutyRowCoords } from '../utils/dutyFacilityMatch'
import { REDESIGN } from '../constants/redesign'
import { ScreenHeader as KitHeader, InlineAlert, ContactBar, Button, DutyCardSkeleton, UpdatedLabel, ModuleScreen, BottomSheet, EmptyState, FilterBar } from '../components/ui'
import { colors as C, type, scale, radii, motion, space, withAlpha } from '../constants/theme'
import { headingFace } from '../utils/headingFace'
import { HEADER_BAND } from '../components/ui/ModuleScreen'
import useReduceMotion from '../utils/useReduceMotion'
import { dutyActionsStacked, CALL_SHARE, BTN_PAD } from '../utils/dutyActions'

// KTEB publish the roster and are the fallback we send people to. Their number is the
// office line; the page shows TODAY's list for every region.
// ⚠ Not a decoration — at 2am a phone number that works beats a message that does not.
const KTEB_TEL = '+903922280622'
const KTEB_URL = 'https://www.kteb.org/dp/?lang=tr'


const REGION_TO_BL_KEY = {
  'Lefkoşa':    'blDistrictNicosia',
  'Girne':      'blDistrictKyrenia',
  'Gazimağusa': 'blDistrictFamagusta',
  'Güzelyurt':  'blDistrictMorphou',
  'İskele':     'blDistrictIskele',
  'Lefke':      'blDistrictLefke',
  'Karpaz':     'blDistrictKarpaz',
  'Üst Mesarya': 'dutyRegionUstMesarya',
  'Alt Mesarya': 'dutyRegionAltMesarya',
}

// KTEB's nine duty regions, in display order.
const DISTRICT_ORDER = ['Lefkoşa', 'Gazimağusa', 'Girne', 'Güzelyurt', 'İskele', 'Lefke', 'Karpaz', 'Üst Mesarya', 'Alt Mesarya']

// The only regions where NO duty row is a normal state: KTEB rota Mesarya on weekends and
// holidays only, because on weekdays every pharmacy there is open 08:00–19:00. Everywhere
// else an empty region is our missing data, and stays an error.
const MESARYA_REGIONS = ['Üst Mesarya', 'Alt Mesarya']

function regionBLKey(region) {
  if (!region) return null
  // strip regular and non-breaking spaces
  const trimmed = region.trim().replace(/ /g, ' ').trim()
  if (REGION_TO_BL_KEY[trimmed]) return REGION_TO_BL_KEY[trimmed]
  // case-insensitive fallback (handles GİRNE, LEFKOŞA, etc.)
  const lowerInput = trimmed.toLocaleLowerCase('tr')
  for (const [key, val] of Object.entries(REGION_TO_BL_KEY)) {
    if (key.toLocaleLowerCase('tr') === lowerInput) return val
  }
  return null
}

function regionLabel(region, lang) {
  const key = regionBLKey(region)
  return key ? t(key, lang) : (region ?? '')
}

// The DISTRICT_ORDER entry a roster region belongs to, normalised the same way as regionBLKey
// so "GİRNE" or a stray NBSP still matches. For FILTERING only; display goes through regionLabel.
function canonicalRegion(region) {
  if (!region) return null
  const trimmed = region.replace(/\u00a0/g, ' ').trim()
  const lower = trimmed.toLocaleLowerCase('tr')
  return DISTRICT_ORDER.find(d => d.toLocaleLowerCase('tr') === lower) ?? trimmed
}

// Restored verbatim from ee28b42, which a76ee97 removed on 2026-06-29. a76ee97's objection
// was NOT to this function — it was that duty_list has no per-pharmacy coordinates, so the
// old caller measured to a district CENTROID and produced the same distance for every
// pharmacy in a region. Its commit message set the condition for bringing it back: "once a
// roster-keyed coords lookup table is available". facilities is that lookup, joined by name.
//
// ⚠ NO CENTROID FALLBACK, EVER. A row with no matched facility, or a matched facility with
//   no coordinates, gets _dist = null and renders exactly as it does today. A plausible
//   wrong number is worse than no number: it is the lie a76ee97 deleted.
function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371
  const dLat = (lat2 - lat1) * Math.PI / 180
  const dLon = (lon2 - lon1) * Math.PI / 180
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLon / 2) ** 2
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}


function MesaryaNote({ lang }) {
  return (
    <View style={s.mesaryaNote}>
      <Ionicons name="information-circle-outline" size={18} color={colors.primary} />
      <Text style={s.mesaryaNoteText}>{t('dutyMesaryaWeekdayNote', lang)}</Text>
    </View>
  )
}

function PharmacyCard({ item, showRegionBadge, lang }) {
  return (
    <View style={s.card}>
      <View style={s.cardTop}>
        <Text style={s.pharmacyName}>{item.name}</Text>
        <View style={s.hoursBadge}>
          <Text style={s.hoursText}>{item.open_from}–{item.open_until}</Text>
        </View>
      </View>
      {(showRegionBadge && item.region) || item._dist != null ? (
        <View style={s.metaRow}>
          {showRegionBadge && item.region ? (
            <View style={s.regionInlineBadge}>
              <Text style={s.regionInlineText}>{regionLabel(item.region, lang)}</Text>
            </View>
          ) : null}
          {/* Labelled STRAIGHT-LINE, in every language. Haversine is not a driving
              distance and must never be read as one — 3 km across the Girne range is a
              half-hour drive. Rendered only when _dist is non-null; a row without a
              matched coordinate shows nothing at all, no placeholder and no zero. */}
          {item._dist != null ? (
            <Text style={s.distanceText}>
              {item._dist.toFixed(1)} km · {t('dutyStraightLine', lang)}
            </Text>
          ) : null}
        </View>
      ) : null}
      {item.address ? (
        <View style={s.addressRow}>
          <Feather name="map-pin" size={12} color={colors.textSecondary} />
          <Text style={s.addressText} numberOfLines={2}>{item.address}</Text>
        </View>
      ) : null}
      <View style={s.cardActions}>
        {item.phone ? (
          <TouchableOpacity
            style={s.callBtn}
            onPress={() => Linking.openURL(`tel:${item.phone.replace(/\s+/g, '')}`)}
            activeOpacity={0.7}
          >
            <Feather name="phone" size={13} color={colors.accent} />
            <Text style={s.callBtnText}>{item.phone}</Text>
          </TouchableOpacity>
        ) : null}
        {/* NAME + ADDRESS + country, not name alone. "HAZAL REİS ECZANESİ" on its own is
            unscoped — not even constrained to Cyprus. duty_list carries an address on
            100% of rows, so this costs nothing and is markedly more precise. Same
            fallback shape as HomeScreen.js:739-742.

            ⚠ AND THIS IS WHY IT NEEDS NO COORDINATES. A stored wrong pin is SILENT —
            the user drives to it. A search result is visible at the moment of
            navigating, so a bad match is something they can see and correct before
            setting off. It also hands the geocoding to a far better geocoder than the
            one that produced 142 distinct points for 387 pharmacies. */}
        <TouchableOpacity
          style={s.directionsBtn}
          onPress={() => Linking.openURL(
            `https://maps.google.com/?q=${encodeURIComponent(
              [item.name, item.address, 'Kuzey Kıbrıs'].filter(Boolean).join(', ')
            )}`
          )}
          activeOpacity={0.7}
        >
          <Feather name="navigation" size={13} color={colors.primary} />
          <Text style={s.directionsBtnText}>{t('getDirections', lang)}</Text>
        </TouchableOpacity>
      </View>
    </View>
  )
}

// Redesign: the equal list card. Same URLs as PharmacyCard, byte for byte; no ranking of
// any kind — the order is the list's own (district, then name; or nearest-first).
// Redesign duty card: the LIVE app's layout (Berke, 2026-10-01: "cards are too tall") in the new
// card style — a row of one solid white panel (elegance pass c), kit type tokens. No icon well. Equal for every
// pharmacy. Row 1 name + hours · row 2 region + straight-line distance · row 3 address
// (one line; the whole info block is one screen-reader stop) · row 4 the NUMBER on a solid teal
// button + Yol Tarifi outlined, 44pt. Directions URL unchanged (name + address + country search).
// Side by side only where both texts fit at full size (360dp and up at normal text; Spanish from about 390dp).
// On a smaller phone or with larger system text the two buttons stack (utils/dutyActions.js).
//
// Feel pass D (Berke, 2026-12-22, option A): a tap on the info block opens the full address in the same card and dims
// the other cards slightly. No height animation; the dim fades (off with reduce motion). Only the card's contents fade:
// fading the whole card let the page photo show through it and muddied the text (seen on the test phone). The call and directions
// buttons stay outside the tappable block and work the same, open or not. The block's label already reads the full
// address, so a screen reader only hears the new expanded state: no new text.
const DIM = 0.55
// Elegance pass c (2026-12-25): one solid white panel per region, rows split by hairlines. `top`/`bottom` round the
// panel's ends; the hairline sits outside the fading part, so dimming never fades it.
function PharmacyCardRedesign({ item, showRegionBadge, lang, open = false, dim = false, onToggle, top = false, bottom = false, line = false }) {
  const region = showRegionBadge && item.region ? regionLabel(item.region, lang) : null
  const dist = item._dist != null ? `${item._dist.toFixed(1)} km ${t('dutyStraightLine', lang)}` : null
  const infoLabel = [item.name, `${item.open_from}–${item.open_until}`, region, dist, item.address].filter(Boolean).join(', ')
  const reduce = useReduceMotion()
  const { width, fontScale } = useWindowDimensions()
  const stacked = dutyActionsStacked({ width, fontScale, lang, phone: item.phone })
  const fade = useRef(new Animated.Value(dim ? DIM : 1)).current
  useEffect(() => {
    if (reduce) { fade.setValue(dim ? DIM : 1); return }
    Animated.timing(fade, { toValue: dim ? DIM : 1, duration: motion.fast, useNativeDriver: true }).start()
  }, [dim, reduce, fade])
  return (
    <View style={[r.pRow, top ? r.panelTop : r.pJoin, bottom && r.panelBottom]}>
      {line ? <View style={r.line} /> : null}
      <Animated.View style={[r.pBody, { opacity: fade }]}>
      {/* The slop keeps a one-line row (42pt) as tall to tap as the two-line rows the old hours pill caused (62pt). */}
      <TouchableOpacity activeOpacity={0.7} onPress={() => onToggle?.(item.id)} disabled={!onToggle} hitSlop={{ top: 12, bottom: 8 }}
        accessible accessibilityLabel={infoLabel} accessibilityRole="button" accessibilityState={{ expanded: open }}>
      <View style={r.pTop}>
        <Text style={r.pName} numberOfLines={2}>{item.name}</Text>
        <Text style={r.pHours} numberOfLines={1}>{item.open_from}–{item.open_until}</Text>
      </View>
      {region || dist ? (
        <View style={r.pMeta}>
          {region ? <Text style={r.pRegionText} numberOfLines={1}>{region}</Text> : null}
          {region && dist ? <Text style={r.pMetaText}>·</Text> : null}
          {dist ? <Text style={[r.pMetaText, { flexShrink: 1 }]} numberOfLines={1}>{dist}</Text> : null}
        </View>
      ) : null}
      {item.address ? (
        <Text style={r.pAddress} numberOfLines={open ? undefined : 1}>{item.address}</Text>
      ) : null}
      </TouchableOpacity>
      <View style={[r.pActions, stacked && r.pActionsStacked]}>
        {item.phone ? (
          <TouchableOpacity style={[r.pBtn, r.pCall, stacked && r.pBtnStacked]} activeOpacity={0.8}
            onPress={() => Linking.openURL(`tel:${item.phone.replace(/\s+/g, '')}`)}
            accessibilityRole="button" accessibilityLabel={`${t('call', lang)} ${item.phone}`}>
            <Ionicons name="call" size={15} color="#FFFFFF" />
            <Text style={r.pCallText} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>{item.phone}</Text>
          </TouchableOpacity>
        ) : null}
        <TouchableOpacity style={[r.pBtn, r.pDir, stacked && r.pBtnStacked]} activeOpacity={0.8}
          onPress={() => Linking.openURL(
            `https://maps.google.com/?q=${encodeURIComponent(
              [item.name, item.address, 'Kuzey Kıbrıs'].filter(Boolean).join(', ')
            )}`
          )}
          accessibilityRole="button" accessibilityLabel={`${t('getDirections', lang)}: ${item.name}`}>
          <Ionicons name="navigate-outline" size={15} color={C.primaryDark} />
          <Text style={r.pDirText} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>{t('dutyDirections', lang)}</Text>
        </TouchableOpacity>
      </View>
      </Animated.View>
    </View>
  )
}

function MesaryaNoteRedesign({ lang, style }) {
  return <Text style={[r.note, style]}>{t('dutyMesaryaWeekdayNote', lang)}</Text>
}

function DutyChip({ text, active, chevron, onPress }) {
  return (
    <TouchableOpacity style={[r.chip, active && r.chipOn]} onPress={onPress} activeOpacity={0.8} hitSlop={{ top: 4, bottom: 4 }}
      accessibilityRole="button" accessibilityState={{ selected: active }}>
      <Text style={[r.chipText, active && r.chipTextOn]} numberOfLines={1}>{text}</Text>
      {chevron ? <Feather name="chevron-down" size={14} color={active ? C.primaryDark : C.textSecondary} /> : null}
    </TouchableOpacity>
  )
}

// The nine KTEB regions; "Tümü" is the other chip, so the sheet has no reset row.
function RegionSheet({ visible, selected, onPick, onClose, lang }) {
  return (
    <BottomSheet visible={visible === true} onClose={onClose} title={t('dutyRegionSheetTitle', lang)} lang={lang} adaHeading>
      <ScrollView>
        {DISTRICT_ORDER.map(name => {
          const on = name === selected
          return (
            <TouchableOpacity key={name} style={r.sheetRow} onPress={() => onPick(name)} activeOpacity={0.7}
              accessibilityRole="button" accessibilityState={{ selected: on }}>
              <Text style={[r.sheetRowText, on && r.sheetRowTextOn]} numberOfLines={1}>{regionLabel(name, lang)}</Text>
              {on ? <Ionicons name="checkmark" size={20} color={C.primary} /> : null}
            </TouchableOpacity>
          )
        })}
      </ScrollView>
    </BottomSheet>
  )
}

// The saved list is valid for its own calendar day only: yesterday's pharmacies shown as today's would send someone to a
// closed door, so another day's copy is never read (utils/listCache.js scope).
const SAVED_KEY = 'duty'
const savedOpts = day => ({ scope: day, maxAgeMs: 26 * 3600e3, valid: d => Array.isArray(d?.rows) && d.rows.length > 0 })
const LOAD_TIMEOUT_MS = 20000
const DAY_CHECK_MS = 20000

// `initialRegion` is a canonical region slug (a city-welcome link, or the home city when
// App.js has no GPS fix). We hoist that
// region's sections to the top rather than scrolling to them: the list is short,
// and SectionList.scrollToLocation throws when the index is out of range — which
// it would be on any day that region has no duty pharmacy.
export default function DutyListScreen({ onBack, lang, userLocation, locationDenied, locationCanAsk = true, onEnableLocation, initialRegion = null }) {
  const insets = useSafeAreaInsets()
  // localDateKey(), not toISOString(): TRNC is UTC+2/+3, so between local midnight
  // and 03:00 the UTC date is still YESTERDAY — precisely the hours someone is
  // hunting for a duty pharmacy.
  const [day, setDay] = useState(() => localDateKey())
  const [first] = useState(() => peekList(SAVED_KEY, savedOpts(day)))
  const [rows, setRows] = useState(first?.data.rows ?? [])   // each row carries `pos`, its matched coordinates or null
  const [loading, setLoading] = useState(!first)             // nothing to show yet: placeholders
  const [refresh, setRefresh] = useState('updating')         // 'updating' | 'updated' | 'failed', with rows on screen
  const [updatedAt, setUpdatedAt] = useState(first?.at ?? null)
  const [scrolled, setScrolled] = useState(false)
  const [headerH, setHeaderH] = useState(0)
  const shownRef = useRef(!!first)                           // today's rows are on screen: a failed or empty read keeps them
  const loadSeq = useRef(0)
  // 'fresh' | 'stale' | 'absent' — see utils/dutyStatus.js. Only 'fresh' is a good state.
  const [status, setStatus] = useState(first?.data.status ?? DUTY_FRESH)
  // A failed READ, as opposed to a roster that is genuinely stale/absent. Both land on the
  // KTEB card; only this one is worth a retry.
  const [fetchError, setFetchError] = useState(false)
  // Redesign region filter. Plain state on purpose: the screen always reopens on "Tümü".
  const [region, setRegion] = useState(null)
  const [sheetOpen, setSheetOpen] = useState(false)
  // The one card showing its full address (feel pass D); a second tap on it, or on another card, moves or closes it.
  const [openId, setOpenId] = useState(null)
  const toggleOpen = id => setOpenId(o => (o === id ? null : id))
  // Never leave every card dimmed: a new region or a refresh that drops the open pharmacy closes it.
  useEffect(() => { setOpenId(null) }, [region])
  useEffect(() => { if (openId != null && !rows.some(x => x.id === openId)) setOpenId(null) }, [rows, openId])

  // ee28b42's condition, restored unchanged: distance sorting is on only when we actually
  // have a fix. locationDenied is checked separately from userLocation because a denied
  // permission leaves userLocation null too, and the two mean different things.
  const liveSortByDistance = !!userLocation && !locationDenied
  // Frozen once the list is on screen: a GPS fix that lands after the district-grouped list
  // is showing used to swap it for the nearest-first list under the user's thumb, throwing
  // their scroll away. Reopening the list picks up the fix (slice 4, 2026-09-28).
  const [lockedSort, setLockedSort] = useState(null)
  // The hoisted region freezes with the sort: App.js's home-city default goes null once a fix
  // lands, and the city on top must not drop back under the user's thumb. undefined = not yet
  // frozen (null is a real value: nothing hoisted).
  const [lockedHoist, setLockedHoist] = useState(undefined)
  // A saved list can paint before the GPS fix, so it does not freeze anything by itself: the refresh finishing or the
  // first scroll does, whichever comes first.
  const settled = !loading && (refresh !== 'updating' || scrolled)
  useEffect(() => {
    if (settled && lockedSort === null) { setLockedSort(liveSortByDistance); setLockedHoist(initialRegion) }
  }, [settled])
  const sortByDistance = lockedSort ?? liveSortByDistance
  const hoistRegion = lockedHoist === undefined ? initialRegion : lockedHoist

  async function load(today) {
    const seq = ++loadSeq.current
    setRefresh('updating')
    try {
      // The newest duty_date is what separates "we never had this" from "it ran out",
      // and the two need different words even though they share a card.
      // Pharmacies WITH coordinates only. A match to a coordinate-less facility yields no
      // distance anyway, so fetching them would cost bandwidth to change nothing. 315 of
      // 387 carry coordinates today; the count guard below is what notices when that
      // crosses PostgREST's max-rows cap, which a plain .limit() cannot.
      // pharmacy_coords FIRST (roster-keyed, Berke's on-the-ground pins; 20261079), facilities
      // as the per-row fallback — see dutyRowCoords. Pinned rows only, same count guard.
      const [{ data, error: dutyErr }, { data: newest, error: newestErr }, { data: facs, count: facCount }, { data: pins, count: pinCount }] = await withTimeout(signal => Promise.all([
        supabase.from('duty_list')
          .select('id, name, address, phone, open_from, open_until, region')
          .eq('duty_date', today).abortSignal(signal),
        supabase.from('duty_list').select('duty_date').order('duty_date', { ascending: false }).limit(1).abortSignal(signal),
        supabase.from('facilities')
          .select('name, latitude, longitude', { count: 'exact' })
          .eq('type', 'pharmacy')
          // Public rows only: an owner or admin also reads hidden ones, and the matched pin is saved on the phone.
          .is('hidden_at', null).in('status', ['active', 'trial'])
          .not('latitude', 'is', null).abortSignal(signal),
        supabase.from('pharmacy_coords')
          .select('name, region, lat, lng', { count: 'exact' })
          .not('lat', 'is', null).abortSignal(signal),
      ]), LOAD_TIMEOUT_MS)
      if (seq !== loadSeq.current) return
      // Zero rows is never the truth (utils/dutyStatus.js), so it never replaces rows already shown for today.
      if (!data?.length && shownRef.current) { setRefresh('failed'); return }
      setFetchError(!!(dutyErr || newestErr))
      // District coverage, not row count — see the threshold note in utils/dutyStatus.js.
      const nextStatus = dutyStatus({
        todayCount: data?.length ?? 0,
        todayDistricts: new Set((data ?? []).map(r => r.region)).size,
        maxDate: newest?.[0]?.duty_date ?? null,
      })
      setStatus(nextStatus)

      // A truncated read would silently drop distances for the pharmacies past the cap and
      // look completely normal — a short valid array, no error. Comparing the exact count
      // against what arrived is the only form of this check that works at any cap.
      if (facs && facCount != null && facs.length < facCount) {
        console.warn(`duty: facility coords truncated (${facs.length} of ${facCount}) — some distances will be missing`)
      }
      if (pins && pinCount != null && pins.length < pinCount) {
        console.warn(`duty: pharmacy_coords truncated (${pins.length} of ${pinCount}) — those rows fall back to facilities`)
      }
      const coordsIndex = buildCoordsIndex(pins)
      const facIndex = buildFacilityIndex(facs)
      const next = (data ?? []).map(row => ({ ...row, pos: dutyRowCoords(row, coordsIndex, facIndex) }))
      const at = Date.now()
      setRows(next); setUpdatedAt(at); setRefresh('updated'); setLoading(false)
      if (next.length) {
        shownRef.current = true
        // A failed coordinates read has no distances: shown, but not worth keeping for the rest of the day.
        if (facs && pins) saveList(SAVED_KEY, { rows: next, status: nextStatus }, { scope: today, at })
      }
    } catch {
      if (seq !== loadSeq.current) return
      if (!shownRef.current) setFetchError(true)
      setRefresh('failed'); setLoading(false)
    }
  }

  useEffect(() => {
    let gone = false
    load(day)
    if (!shownRef.current) {
      const seq = loadSeq.current
      readList(SAVED_KEY, savedOpts(day)).then(m => {
        if (!m || gone || shownRef.current || seq !== loadSeq.current) return
        shownRef.current = true
        setRows(m.data.rows); setStatus(m.data.status); setUpdatedAt(m.at); setFetchError(false); setLoading(false)
        setRefresh(r => (r === 'updating' ? r : 'failed'))   // the read already ended without rows
      })
    }
    return () => { gone = true }
  }, [day])

  // The screen can stay open, or come back from the background, past midnight: the rows are then another day's.
  useEffect(() => {
    const check = () => {
      const today = localDateKey()
      if (today === day) return
      shownRef.current = false
      loadSeq.current++
      setRows([]); setStatus(DUTY_FRESH); setUpdatedAt(null); setLoading(true); setDay(today)
    }
    const timer = setInterval(check, DAY_CHECK_MS)
    const sub = AppState.addEventListener('change', st => { if (st === 'active') check() })
    return () => { clearInterval(timer); sub.remove() }
  }, [day])

  function retry() {
    if (!shownRef.current) setLoading(true)
    load(day)
  }

  // Distances are DERIVED, not stored: userLocation resolves asynchronously in App.js and
  // can land after this screen mounts, so computing them in the fetch would leave a list
  // that never gains distances on a slow fix.
  const decorated = useMemo(() => rows.map(row => {
    const pos = sortByDistance ? row.pos : null
    const dist = pos
      ? haversineKm(userLocation.latitude, userLocation.longitude, pos.latitude, pos.longitude)
      : null
    return { ...row, _dist: dist }
  }), [rows, sortByDistance, userLocation?.latitude, userLocation?.longitude])

  // Filtered BEFORE both list shapes are built, so nearest-first and the district list both
  // honour the chip. Distance stays measured from the user, not from the region.
  const shown = useMemo(
    () => region ? decorated.filter(row => canonicalRegion(row.region) === region) : decorated,
    [decorated, region],
  )

  // District SectionList — the shape when location is unavailable, unchanged from today.
  const sections = useMemo(() => {
    if (!shown.length) return []
    const map = {}
    // 'tr' collator: these are Turkish pharmacy names, and the default one sorts
    // ü as u and ö as o — so "Gülhan" and "Gunay" come out in the wrong order, and
    // dotless ı interleaves with dotted İ instead of preceding it.
    for (const row of [...shown].sort((a, b) => a.name.localeCompare(b.name, 'tr'))) {
      if (!map[row.region]) map[row.region] = []
      map[row.region].push(row)
    }
    const knownSet = new Set(DISTRICT_ORDER)
    const sorted = [
      ...DISTRICT_ORDER.filter(d => map[d]).map(d => ({ title: d, data: map[d] })),
      ...Object.entries(map).filter(([k]) => !knownSet.has(k)).map(([k, v]) => ({ title: k, data: v })),
      // Empty Mesarya sections render the weekday note as their footer.
      ...(region ? [] : MESARYA_REGIONS.filter(d => !map[d]).map(d => ({ title: d, data: [] }))),
    ]
    // Arrived from a city-welcome card: float that city's sections to the top,
    // keeping DISTRICT_ORDER within each group so the rest of the list is
    // untouched.
    const hoist = new Set(REGION_TO_DUTY[hoistRegion] ?? [])
    return hoist.size
      ? [...sorted.filter(x => hoist.has(x.title)), ...sorted.filter(x => !hoist.has(x.title))]
      : sorted
  }, [shown, region, hoistRegion])

  // Flat nearest-first — ee28b42's shape, including its null-last tiebreak. Rows with no
  // matched coordinate keep their place at the END rather than being dropped: an unmatched
  // duty pharmacy is still a duty pharmacy, and at 2am it is still where someone can go.
  const nearest = useMemo(() => [...shown].sort((a, b) => {
    if (a._dist == null && b._dist == null) return a.name.localeCompare(b.name, 'tr')
    if (a._dist == null) return 1
    if (b._dist == null) return -1
    return a._dist - b._dist
  }), [shown])

  const mesaryaMissing = useMemo(
    () => MESARYA_REGIONS.some(r => !decorated.some(row => row.region === r)),
    [decorated],
  )

  const d = new Date(`${day}T12:00:00`)   // the rows' own day, never the clock's
  // The app language, not the phone's ([] printed "Sunday, 18 October 2026" on a Turkish UI).
  // -u-ca-gregory and the intlTrusted fallback: same reasons as formatPetDate (constants/petsContent.js).
  let dateLabel = `${d.getDate()} ${monthNames(lang)[d.getMonth()]} ${d.getFullYear()}`
  if (intlTrusted) {
    try {
      dateLabel = new Intl.DateTimeFormat(dateLocale(lang),
        { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(d)
    } catch { /* keep the composed form */ }
  }

  if (REDESIGN) {
    const ktebActions = [
      { kind: 'call', label: t('dutyCallKteb', lang), onPress: () => Linking.openURL(`tel:${KTEB_TEL}`) },
      { kind: 'web', label: t('dutyOpenKteb', lang), onPress: () => Linking.openURL(KTEB_URL) },
    ]
    // Nothing at all today is an ERROR (there is always a duty pharmacy); one region with no
    // row is not: Mesarya on weekdays is normal, elsewhere it gets a short state + KTEB.
    const empty = decorated.length === 0
    const regionEmpty = !!region && !empty && shown.length === 0
    const failed = refresh === 'failed'
    // In the panel the time is a plain line; a failed refresh stays above the list, where scrolling cannot hide it.
    const note = failed ? null : <UpdatedLabel plain state={refresh} at={updatedAt} lang={lang} style={r.noteTime} />
    // Nearest-first needs location: offer it once, quietly (App.js enableLocation). It is the first row INSIDE the list,
    // so it scrolls away and can never take the pharmacies' space, whatever the language or text size.
    const locationOffer = locationDenied && !!onEnableLocation ? (
      <>
        <LocationOffRow flat lang={lang} canAsk={locationCanAsk} onEnable={onEnableLocation} style={r.offer} />
        <View style={r.line} />
      </>
    ) : null
    return (
      <ModuleScreen topic="duty" headerBand={Math.max(HEADER_BAND, headerH)}>
      <SafeAreaView style={r.safe} edges={['top']}>
        {/* A two-line title plus the date is taller than the default scrim band: the band follows the header. */}
        <View onLayout={e => setHeaderH(e.nativeEvent.layout.height)}>
          <KitHeader onBack={onBack} title={t('dutyPharmacies', lang)} subtitle={dateLabel} lang={lang} adaHeading />
        </View>
        {loading || !empty ? (
          <FilterBar>
            <DutyChip text={t('filterAll', lang)} active={region == null} onPress={() => setRegion(null)} />
            <DutyChip text={region ? regionLabel(region, lang) : t('dutyPickRegion', lang)} active={region != null} chevron onPress={() => setSheetOpen(true)} />
          </FilterBar>
        ) : null}
        <RegionSheet visible={sheetOpen} selected={region} lang={lang}
          onPick={name => { setRegion(name); setSheetOpen(false) }} onClose={() => setSheetOpen(false)} />
        <View style={r.container}>
          {!empty && !loading && (failed || regionEmpty) ? <UpdatedLabel state={refresh} at={updatedAt} lang={lang} onRetry={retry} style={r.updated} /> : null}
          {/* PARTIAL keeps its rows and its KTEB escape; flexShrink 0 for the same reason as
              the legacy notice (cropped once the list scrolls). */}
          {!loading && status === DUTY_PARTIAL ? (
            <View style={r.partial}>
              <InlineAlert message={t('dutyIncompleteNotice', lang)} />
              <ContactBar actions={ktebActions} lang={lang} style={{ marginTop: space[12] }} />
            </View>
          ) : null}

          {loading ? (
            <View style={[r.panel, r.panelTop, r.panelBottom, { marginTop: space[4] }]} accessibilityState={{ busy: true }}>
              {note}
              {[0, 1, 2].map(i => <View key={i}>{i > 0 ? <View style={r.line} /> : null}<DutyCardSkeleton /></View>)}
            </View>
          ) : empty ? (
            /* An ERROR state, never an empty state: there is always a duty pharmacy in the
               TRNC. Same copy and both KTEB actions as the legacy card; retry only when the
               read itself failed. */
            <View style={r.center}>
              <View style={r.errorCard} accessibilityRole="alert">
                <View style={r.errorIcon}>
                  <Ionicons name="alert-circle-outline" size={30} color={C.dangerInk} />
                </View>
                <Text style={[r.errorTitle, headingFace(lang)]}>{t('dutyUnavailableTitle', lang)}</Text>
                <Text style={r.errorBody}>{t('dutyUnavailableBody', lang)}</Text>
                <ContactBar actions={ktebActions} lang={lang} style={{ marginTop: space[16], alignSelf: 'stretch' }} />
                {fetchError ? <Button variant="text" icon="refresh" title={t('uiRetry', lang)} onPress={retry} style={{ marginTop: space[8] }} /> : null}
                <Text style={r.attribution}>{t('dutyKtebAttribution', lang)}</Text>
              </View>
            </View>
          ) : regionEmpty ? (
            MESARYA_REGIONS.includes(region) ? (
              <View style={r.listContent}><View style={[r.panel, r.panelTop, r.panelBottom, r.panelPad]}><MesaryaNoteRedesign lang={lang} /></View></View>
            ) : (
              <EmptyState icon="medkit-outline" category="health" style={r.regionEmpty}
                title={t('dutyRegionEmpty', lang).replace('{region}', regionLabel(region, lang))}
                action={{ label: t('dutyCallKteb', lang), onPress: () => Linking.openURL(`tel:${KTEB_TEL}`) }} />
            )
          ) : sortByDistance ? (
            <FlatList
              data={nearest}
              keyExtractor={item => item.id}
              onScrollBeginDrag={() => setScrolled(true)}
              showsVerticalScrollIndicator={false}
              contentContainerStyle={[r.listContent, { paddingBottom: space[32] + insets.bottom }]}
              extraData={openId}
              ListHeaderComponent={locationOffer || note ? <View style={[r.panel, r.panelTop]}>{locationOffer}{note}</View> : null}
              renderItem={({ item, index }) => <PharmacyCardRedesign item={item} showRegionBadge={region == null} lang={lang}
                top={index === 0 && !note && !locationOffer} bottom={index === nearest.length - 1} line={index > 0}
                open={openId === item.id} dim={openId != null && openId !== item.id} onToggle={toggleOpen} />}
              ListFooterComponent={region == null && mesaryaMissing ? <View style={[r.panel, r.panelTop, r.panelBottom, r.panelPad, r.panelGap]}><MesaryaNoteRedesign lang={lang} /></View> : null}
            />
          ) : (
            <SectionList
              sections={sections}
              keyExtractor={item => item.id}
              onScrollBeginDrag={() => setScrolled(true)}
              showsVerticalScrollIndicator={false}
              contentContainerStyle={[r.listContent, { paddingBottom: space[32] + insets.bottom }]}
              stickySectionHeadersEnabled={false}
              renderSectionHeader={({ section }) => {
                const first = section.title === sections[0]?.title
                const none = section.data.length === 0
                return (
                  <View style={[r.panel, r.panelTop, !first && r.panelGap, none && r.panelBottom]}>
                    {first ? locationOffer : null}
                    {first ? note : null}
                    <View style={[r.regionHead, none && r.regionHeadNone]}>
                      <Text style={[r.regionTitle, headingFace(lang)]} accessibilityRole="header">
                        {none ? regionLabel(section.title, lang) : `${regionLabel(section.title, lang)} · ${section.data.length}`}
                      </Text>
                      {none ? <MesaryaNoteRedesign lang={lang} style={r.noteUnderHead} /> : null}
                    </View>
                  </View>
                )
              }}
              extraData={openId}
              renderItem={({ item, index, section }) => <PharmacyCardRedesign item={item} showRegionBadge={false} lang={lang}
                bottom={index === section.data.length - 1} line={index > 0}
                open={openId === item.id} dim={openId != null && openId !== item.id} onToggle={toggleOpen} />}
            />
          )}
        </View>
      </SafeAreaView>
      </ModuleScreen>
    )
  }

  return (
    <SafeAreaView style={s.safe} edges={['top']}>
      <PageBackground topic="duty_pharmacy" />
      <ScreenHeader onBack={onBack} title={t('dutyPharmacies', lang)} subtitle={dateLabel} lang={lang} />
      <View style={s.container}>

        {/* PARTIAL: rows exist but cover too few districts to be the whole roster.
            The rows STAY — one real pharmacy at 2am is worth having — but the list must
            not read as complete, which is exactly what it did on 28/29 Eylül 2026: a
            single Karpaz/İskele pharmacy under a green banner, so a user in Girne
            concluded that was the truth. Same KTEB escape as the zero-row card.

            ⚠ flexShrink: 0 on the notice. A fixed-height View above a scrollable list in
            a flex:1 column gets vertically compressed once the list overflows, cropping
            its text top and bottom — and it only reproduces with enough rows to scroll,
            so it is invisible on exactly the short lists this state produces. */}
        {!loading && status === DUTY_PARTIAL ? (
          <View style={s.partialNotice}>
            <View style={s.partialRow}>
              <Ionicons name="alert-circle-outline" size={18} color={colors.danger} />
              <Text style={s.partialText}>{t('dutyIncompleteNotice', lang)}</Text>
            </View>
            <View style={s.partialActions}>
              <TouchableOpacity
                style={s.partialCallBtn}
                onPress={() => Linking.openURL(`tel:${KTEB_TEL}`)}
                activeOpacity={0.85}
              >
                <Feather name="phone" size={13} color="#fff" />
                <Text style={s.partialCallText}>{t('dutyCallKteb', lang)}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={s.partialLinkBtn}
                onPress={() => Linking.openURL(KTEB_URL)}
                activeOpacity={0.85}
              >
                <Feather name="external-link" size={13} color={colors.primaryDark} />
                <Text style={s.partialLinkText}>{t('dutyOpenKteb', lang)}</Text>
              </TouchableOpacity>
            </View>
          </View>
        ) : null}

        {loading ? (
          <View style={s.center}><ActivityIndicator color={colors.primary} /></View>
        ) : (sortByDistance ? nearest : sections).length === 0 ? (
          /* NOT an empty state — an ERROR state. There is always a duty pharmacy in the
             TRNC, so zero rows never describes the world, only our missing data. 'stale'
             and 'absent' share this card deliberately: the user does not care which of
             our failures it was, they care where to go now. */
          <View style={s.center}>
            <View style={s.emptyCard}>
              <View style={s.errorIconWrap}>
                <Ionicons name="alert-circle-outline" size={32} color={colors.danger} />
              </View>
              <Text style={s.errorTitle}>{t('dutyUnavailableTitle', lang)}</Text>
              <Text style={s.emptyText}>{t('dutyUnavailableBody', lang)}</Text>

              <TouchableOpacity
                style={s.ktebCallBtn}
                onPress={() => Linking.openURL(`tel:${KTEB_TEL}`)}
                activeOpacity={0.85}
              >
                <Feather name="phone" size={16} color="#fff" />
                <Text style={s.ktebCallText}>{t('dutyCallKteb', lang)}</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={s.ktebLinkBtn}
                onPress={() => Linking.openURL(KTEB_URL)}
                activeOpacity={0.85}
              >
                <Feather name="external-link" size={15} color={colors.primaryDark} />
                <Text style={s.ktebLinkText}>{t('dutyOpenKteb', lang)}</Text>
              </TouchableOpacity>

              {fetchError ? (
                <TouchableOpacity style={s.retryBtn} onPress={retry} activeOpacity={0.7} accessibilityRole="button">
                  <Feather name="refresh-cw" size={14} color={colors.primaryDark} />
                  <Text style={s.retryText}>{t('tryAgain', lang)}</Text>
                </TouchableOpacity>
              ) : null}

              <Text style={s.ktebAttribution}>{t('dutyKtebAttribution', lang)}</Text>
            </View>
          </View>
        ) : sortByDistance ? (
          /* Located: one flat nearest-first list. The district grouping is dropped on
             purpose — when the question is "which is closest", section headers put a
             40 km Karpaz pharmacy above a 2 km one. The region badge moves onto the card
             so the district is still visible. */
          <FlatList
            data={nearest}
            keyExtractor={item => item.id}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={s.listContent}
            renderItem={({ item }) => (
              <PharmacyCard item={item} showRegionBadge lang={lang} />
            )}
            ListFooterComponent={mesaryaMissing ? <MesaryaNote lang={lang} /> : null}
          />
        ) : (
          <SectionList
            sections={sections}
            keyExtractor={item => item.id}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={s.listContent}
            stickySectionHeadersEnabled={false}
            renderSectionHeader={({ section }) => (
              <View style={s.regionHeader}>
                <Text style={s.regionName}>{regionLabel(section.title, lang)}</Text>
                {section.data.length > 0 ? (
                  <View style={s.regionBadge}>
                    <Text style={s.regionCount}>{section.data.length}</Text>
                  </View>
                ) : null}
              </View>
            )}
            renderSectionFooter={({ section }) => (
              section.data.length === 0 ? <MesaryaNote lang={lang} /> : null
            )}
            renderItem={({ item }) => (
              <PharmacyCard item={item} showRegionBadge={false} lang={lang} />
            )}
          />
        )}
      </View>
    </SafeAreaView>
  )
}

const s = StyleSheet.create({
  safe:         { flex: 1, backgroundColor: colors.bg },
  container:    { flex: 1, paddingHorizontal: 16 },
  center:       { flex: 1, justifyContent: 'center', alignItems: 'center' },
  emptyCard:    { backgroundColor: colors.cardBg, borderRadius: 16, padding: 24, alignItems: 'center', ...shadow },
  emptyIconWrap: { width: 64, height: 64, borderRadius: 20, backgroundColor: colors.primaryLight, justifyContent: 'center', alignItems: 'center', marginBottom: 12 },
  emptyText:    { fontSize: 15, fontFamily: 'Inter_400Regular', color: colors.textSecondary, textAlign: 'center' },
  errorIconWrap: { width: 64, height: 64, borderRadius: 20, backgroundColor: colors.dangerLight, justifyContent: 'center', alignItems: 'center', marginBottom: 12 },
  errorTitle:   { fontSize: 17, fontFamily: 'Inter_700Bold', color: colors.textPrimary, textAlign: 'center', marginBottom: 8 },
  ktebCallBtn:  { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, alignSelf: 'stretch', backgroundColor: colors.primary, borderRadius: 14, paddingVertical: 14, marginTop: 20 },
  ktebCallText: { fontSize: 15, fontFamily: 'Inter_700Bold', color: '#fff' },
  ktebLinkBtn:  { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, alignSelf: 'stretch', backgroundColor: colors.primaryLight, borderRadius: 14, borderWidth: 1.5, borderColor: colors.primary, paddingVertical: 13, marginTop: 10 },
  ktebLinkText: { fontSize: 15, fontFamily: 'Inter_700Bold', color: colors.primaryDark },
  ktebAttribution: { fontSize: 12, fontFamily: 'Inter_400Regular', color: colors.textSecondary, textAlign: 'center', marginTop: 16, lineHeight: 17 },
  listContent:  { paddingBottom: 40 },

  regionHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 20, marginBottom: 8, backgroundColor: colors.cardBg, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8 },
  regionName:   { fontSize: 11, fontFamily: 'Inter_700Bold', color: colors.textSecondary, letterSpacing: 0.2 },
  regionBadge:  { backgroundColor: colors.border, borderRadius: 10, paddingHorizontal: 7, paddingVertical: 2 },
  regionCount:  { fontSize: 11, fontFamily: 'Inter_700Bold', color: colors.textSecondary },

  mesaryaNote:       { flexDirection: 'row', alignItems: 'flex-start', gap: 8, backgroundColor: colors.primaryLight, borderRadius: 14, padding: 14, marginBottom: 8 },
  mesaryaNoteText:   { flex: 1, fontSize: 13, fontFamily: 'Inter_400Regular', color: colors.textPrimary, lineHeight: 18 },
  metaRow:           { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 6, flexWrap: 'wrap' },
  partialNotice:     { flexShrink: 0, backgroundColor: colors.dangerLight, borderRadius: 14, padding: 14, marginBottom: 12 },
  partialRow:        { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  partialText:       { flex: 1, fontSize: 13, fontFamily: 'Inter_400Regular', color: colors.textPrimary, lineHeight: 18 },
  partialActions:    { flexDirection: 'row', gap: 8, marginTop: 12 },
  partialCallBtn:    { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, flex: 1, backgroundColor: colors.primary, borderRadius: 10, paddingVertical: 10 },
  partialCallText:   { fontSize: 13, fontFamily: 'Inter_700Bold', color: '#fff' },
  partialLinkBtn:    { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, flex: 1, backgroundColor: 'transparent', borderWidth: 1, borderColor: colors.primaryDark, borderRadius: 10, paddingVertical: 10 },
  partialLinkText:   { fontSize: 13, fontFamily: 'Inter_700Bold', color: colors.primaryDark },
  distanceText:      { fontSize: 12, fontFamily: 'Inter_700Bold', color: colors.textSecondary },
  regionInlineBadge: { backgroundColor: colors.primaryLight, borderRadius: 6, paddingHorizontal: 7, paddingVertical: 3 },
  regionInlineText:  { fontSize: 11, fontFamily: 'Inter_700Bold', color: colors.primary },

  card:         { backgroundColor: colors.cardBg, borderRadius: 16, padding: 14, marginBottom: 8, ...shadow },
  cardTop:      { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 8, gap: 8 },
  pharmacyName: { flex: 1, fontSize: 14, fontFamily: 'Inter_700Bold', color: colors.textPrimary, lineHeight: 20 },
  hoursBadge:   { backgroundColor: colors.primaryLight, borderRadius: 6, paddingHorizontal: 7, paddingVertical: 3 },
  hoursText:    { fontSize: 11, fontFamily: 'Inter_700Bold', color: colors.primary },
  addressRow:   { flexDirection: 'row', alignItems: 'flex-start', gap: 6, marginBottom: 10 },
  addressText:  { flex: 1, fontSize: 12, fontFamily: 'Inter_400Regular', color: colors.textSecondary, lineHeight: 17 },
  cardActions:      { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  callBtn:          { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: colors.accentLight, borderRadius: 8, paddingVertical: 9, paddingHorizontal: 12 },
  callBtnText:      { fontSize: 13, fontFamily: 'Inter_700Bold', color: colors.accent },
  directionsBtn:    { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: colors.primaryLight, borderRadius: 8, paddingVertical: 9, paddingHorizontal: 12 },
  directionsBtnText:{ fontSize: 13, fontFamily: 'Inter_700Bold', color: colors.primary },
  retryBtn:         { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, alignSelf: 'stretch', minHeight: 44, marginTop: 6 },
  retryText:        { fontSize: 14, fontFamily: 'Inter_700Bold', color: colors.primaryDark },
})

const r = StyleSheet.create({
  safe:         { flex: 1 },
  container:    { flex: 1, paddingHorizontal: 16 },
  center:       { flex: 1, justifyContent: 'center' },
  listContent:  { paddingTop: space[4], paddingBottom: space[32] },
  // One panel is drawn in pieces (header, rows), so it is opaque and has no shadow: see-through or raised pieces show their seams.
  panel:        { backgroundColor: C.card },
  panelTop:     { borderTopLeftRadius: radii.card, borderTopRightRadius: radii.card },
  panelBottom:  { borderBottomLeftRadius: radii.card, borderBottomRightRadius: radii.card },
  panelPad:     { padding: space[16] },
  panelGap:     { marginTop: space[16] },
  line:         { height: StyleSheet.hairlineWidth, backgroundColor: withAlpha(C.textPrimary, 0.22), marginHorizontal: space[16] },
  offer:        { paddingLeft: space[16], paddingRight: space[8], paddingVertical: space[4] },
  noteTime:     { paddingHorizontal: space[16], paddingTop: space[12] },
  regionHead:   { paddingHorizontal: space[16], paddingTop: space[12] },
  regionHeadNone: { paddingBottom: space[16] },
  regionTitle:  { ...scale.heading, color: C.textPrimary },
  pRow:         { backgroundColor: C.card },
  // Rows can land on half pixels, which leaves a 1px gap with the photo in it: overlap the piece above.
  pJoin:        { marginTop: -StyleSheet.hairlineWidth },
  pBody:        { padding: space[16] },
  pTop:         { flexDirection: 'row', alignItems: 'flex-start', gap: space[8] },
  pName:        { ...scale.name, color: C.textPrimary, flex: 1 },
  pHours:       { ...type.small, lineHeight: 22, fontFamily: 'Inter_600SemiBold', color: C.primaryDark, flexShrink: 0 },
  pMeta:        { flexDirection: 'row', alignItems: 'center', gap: space[8], marginTop: space[8] },
  // The padding keeps the old pill's height: this line is part of the tap area that opens the address.
  pRegionText:  { ...type.meta, fontFamily: 'Inter_600SemiBold', color: C.textPrimary, flexShrink: 0, paddingVertical: 2 },
  pMetaText:    { ...scale.meta, color: C.textSecondary },
  pAddress:     { ...type.small, color: C.textSecondary, marginTop: space[4] },
  pActions:     { flexDirection: 'row', gap: 8, marginTop: 12 },
  pActionsStacked: { flexDirection: 'column' },
  pBtn:         { flex: 1, minHeight: 44, borderRadius: radii.md, paddingHorizontal: BTN_PAD, paddingVertical: 8,
                  flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  pBtnStacked:  { flex: 0, alignSelf: 'stretch' },
  pCall:        { flex: CALL_SHARE, backgroundColor: C.primary },   // the number is longer than "Yol Tarifi"
  pCallText:    { ...scale.name, color: '#FFFFFF', flexShrink: 1 },
  // backgroundColor explicit: borderRadius + borderWidth on Android renders opaque otherwise.
  pDir:         { backgroundColor: C.card, borderWidth: 1.5, borderColor: C.primary },
  pDirText:     { ...scale.name, color: C.primaryDark, flexShrink: 1 },
  note:         { ...type.small, color: C.textPrimary },
  noteUnderHead: { marginTop: space[4] },
  updated:      { marginBottom: 8 },
  partial:      { flexShrink: 0, marginBottom: 12 },
  errorCard:    { backgroundColor: C.card, borderRadius: radii.card, padding: space[16], alignItems: 'center' },
  errorIcon:    { marginBottom: space[8] },
  errorTitle:   { ...scale.heading, color: C.textPrimary, textAlign: 'center', marginBottom: space[8] },
  errorBody:    { ...scale.body, color: C.textSecondary, textAlign: 'center' },
  attribution:  { ...scale.meta, color: C.textSecondary, textAlign: 'center', marginTop: 12 },
  regionEmpty:  { marginHorizontal: 0, marginTop: 4 },
  // Same pill as FilterDropdown's trigger; text on primaryLight is primaryDark (contrast).
  chip:         { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 36, paddingHorizontal: 14,
                  borderRadius: radii.pill, borderWidth: 1.5, borderColor: C.border, backgroundColor: C.card },
  chipOn:       { borderColor: C.primary, backgroundColor: C.primaryLight },
  chipText:     { fontSize: 13, fontFamily: 'Inter_600SemiBold', color: C.textPrimary, flexShrink: 1 },
  chipTextOn:   { color: C.primaryDark },
  sheetRow:     { flexDirection: 'row', alignItems: 'center', minHeight: 48, borderBottomWidth: StyleSheet.hairlineWidth,
                  borderBottomColor: C.border },
  sheetRowText: { ...scale.body, color: C.textPrimary, flex: 1 },
  sheetRowTextOn: { fontFamily: 'Inter_600SemiBold', color: C.primaryDark },
})
