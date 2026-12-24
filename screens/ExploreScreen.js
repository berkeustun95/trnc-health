import ExploreListTopSlot from '../components/ads/ExploreListTopSlot'
import ExploreListInlineSlot from '../components/ads/ExploreListInlineSlot'
import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import {
  View, Text, FlatList, TouchableOpacity, StyleSheet,
  ActivityIndicator, ScrollView, Linking,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import MapView, { Marker } from 'react-native-maps'
import { supabase } from '../lib/supabase'
import ExploreSubmitScreen from './ExploreSubmitScreen'
import ExploreMySubmissionsScreen from './ExploreMySubmissionsScreen'
import ExploreSections from '../components/ExploreSections'
import PageBackground from '../components/PageBackground'
import ScreenHeader from '../components/ScreenHeader'
import FeaturedBadge from '../components/FeaturedBadge'
import { EXPLORE_FEATURED_LIVE } from '../constants/flags'
import { partitionFeatured, isFeatured } from '../utils/featured'
import { colors, placeColors, shadow, radius } from '../constants/theme'
import { t, LANG_CODES } from '../constants/i18n'
import { REGIONS, REGION_LABEL_KEY } from '../constants/regions'
import {
  EXPLORE_GROUPS, GROUP_ORDER, GROUP_META, CATEGORY_LABEL_KEY, OFFICIAL_SITE_FILTER,
  categoryToGroup, groupVisible,
} from '../constants/exploreCategories'
import { TRNC_CENTER } from '../constants/mapSources'
import { useScrollMemory, forgetScroll } from '../utils/scrollMemory'
import FilterDropdown from '../components/FilterDropdown'
import { EXPLORE_REVIEW, reviewStatuses } from '../utils/exploreReview'
import { withSignedPhotos } from '../utils/submissionPhotos'
import { REDESIGN } from '../constants/redesign'
import HeroCreditSheet from '../components/home/HeroCreditSheet'
import { EXPLORE_PHOTO_CREDIT } from '../constants/exploreCover'
import {
  ScreenHeader as KitHeader, FilterBar, ListCard, EmptyState, ErrorState, PlaceCardSkeleton, SurfaceBone, LOADING_A11Y, TileRowsSkeleton,
  CategoryIcon, IconButton, ModuleScreen,
  RemoteImage,
} from '../components/ui'
import { colors as C, type, elevation, press } from '../constants/theme'

// name_i18n[lang] if present, else fall through to the plain `name` column (never '').
function extractI18n(obj, lang) {
  if (!obj) return ''
  if (typeof obj !== 'object') return String(obj)
  const code = LANG_CODES[lang] ?? lang
  let result = obj[code] ?? obj.en ?? Object.values(obj)[0]
  if (result != null && typeof result === 'object') {
    result = result[code] ?? result.en ?? Object.values(result)[0]
  }
  return result != null ? String(result) : ''
}
export function placeName(p, lang) { return extractI18n(p.name_i18n, lang) || p.name || '' }
function placeDesc(p, lang) { return extractI18n(p.description_i18n, lang) }

function regionLabel(region, lang) {
  return REGION_LABEL_KEY[region] ? t(REGION_LABEL_KEY[region], lang) : (region || '')
}
function categoryLabel(category, lang) {
  if (category === OFFICIAL_SITE_FILTER) return t('ovFilter', lang)
  const key = CATEGORY_LABEL_KEY[category]
  return key ? t(key, lang) : category   // keyless categories → raw slug (admin-only today)
}
// The category dropdown's value is a category, or OFFICIAL_SITE_FILTER (EEMD data, any category).
function matchesCat(p, cat) {
  if (!cat) return true
  return cat === OFFICIAL_SITE_FILTER ? !!p.official_visit : p.category === cat
}
function groupLabel(group, lang) {
  const key = GROUP_META[group]?.labelKey
  return key ? t(key, lang) : group      // keyless groups → raw slug (admin-only today)
}
function groupEmoji(group) {
  if (group === 'nature')   return '🏖️'
  if (group === 'heritage') return '🏛️'
  return '📍'
}

// ─── Place card (list view) ───────────────────────────────────────────────────

function PlaceCard({ item, lang, onPress, showFeatured, isSaved, onToggleSave }) {
  const group   = categoryToGroup(item.category)
  const pc      = GROUP_META[group]?.colorToken || placeColors.landmark
  const isBeach = item.category === 'beach'
  const photo   = item.cover_image_url || item.photos?.[0]

  return (
    <TouchableOpacity style={s.card} onPress={onPress} activeOpacity={0.88}>
      <View style={s.photoWrap}>
        {photo
          ? <RemoteImage source={{ uri: photo }} style={s.photo} resizeMode="cover" />
          : <View style={[s.photoPlaceholder, { backgroundColor: pc.bg }]}>
              <Text style={s.photoEmoji}>{groupEmoji(group)}</Text>
            </View>
        }
        <View style={[s.typePill, { backgroundColor: pc.bg }]}>
          <Text style={[s.typePillText, { color: pc.text }]}>
            {categoryLabel(item.category, lang)}
          </Text>
        </View>
        {onToggleSave && (
          <TouchableOpacity
            style={s.heartBtn}
            onPress={onToggleSave}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            activeOpacity={0.8}
            accessibilityRole="button" accessibilityState={{ selected: !!isSaved }}
            accessibilityLabel={t(isSaved ? 'uiFavRemove' : 'uiFavAdd', lang)}
          >
            <Ionicons name={isSaved ? 'heart' : 'heart-outline'} size={19} color={isSaved ? colors.danger : '#fff'} />
          </TouchableOpacity>
        )}
      </View>

      <View style={s.cardBody}>
        {showFeatured && isFeatured(item) && <FeaturedBadge lang={lang} style={{ marginBottom: 8 }} />}
        {/* `status` is only SELECTED in dev review mode, so this cannot render in production. */}
        {item.status === 'pending' && <Text style={s.reviewPending}>PENDING · review mode</Text>}
        <View style={s.nameRow}>
          <Text style={s.name} numberOfLines={1}>{placeName(item, lang)}</Text>
          <View style={s.districtBadge}>
            <Text style={s.districtText}>{regionLabel(item.region, lang)}</Text>
          </View>
        </View>

        {(isBeach && (item.blue_flag || item.access_type)) && (
          <View style={s.badgeRow}>
            {isBeach && item.blue_flag && (
              <View style={s.blueFlagBadge}>
                <Ionicons name="flag" size={11} color={colors.primary} />
                <Text style={s.blueFlagText}>{t('blBlueFlagLabel', lang)}</Text>
              </View>
            )}
            {isBeach && item.access_type && (
              <View style={s.accessBadge}>
                <Text style={s.accessText}>
                  {item.access_type === 'public' ? t('blAccessPublic', lang) : t('blAccessPrivate', lang)}
                </Text>
              </View>
            )}
          </View>
        )}

        {!!placeDesc(item, lang) && (
          <Text style={s.desc} numberOfLines={2}>{placeDesc(item, lang)}</Text>
        )}
      </View>
    </TouchableOpacity>
  )
}

// Redesign list card (S3): the equal ListCard. Same facts as PlaceCard — photo, category,
// region, blue flag / access, description — plus the save heart, the gated featured badge
// and the dev-only review marker. Directions opens the same URL as the place profile's.
function PlaceListCard({ item, lang, onPress, showFeatured, isSaved, onToggleSave }) {
  const group = categoryToGroup(item.category)
  const photo = item.cover_image_url || item.photos?.[0]
  const isBeach = item.category === 'beach'
  const hasCoords = item.latitude != null && item.longitude != null
  const featured = showFeatured && isFeatured(item)
  return (
    <ListCard
      title={placeName(item, lang)}
      subtitle={placeDesc(item, lang)}
      leading={photo ? { uri: photo } : { icon: GROUP_META[group]?.icon || 'location-outline', category: 'explore' }}
      badge={categoryLabel(item.category, lang)}
      meta={[
        { icon: 'location-outline', text: regionLabel(item.region, lang) },
        isBeach && item.blue_flag ? { icon: 'flag', text: t('blBlueFlagLabel', lang), tone: 'ok' } : null,
        isBeach && item.access_type ? { text: item.access_type === 'public' ? t('blAccessPublic', lang) : t('blAccessPrivate', lang) } : null,
        item.official_visit?.status === 'closed' ? { icon: 'lock-closed-outline', text: t('ovClosed', lang), tone: 'warn' } : null,
      ]}
      onPress={onPress}
      lang={lang}
      actions={hasCoords
        ? [{ kind: 'directions', onPress: () => Linking.openURL(`https://maps.google.com/?q=${item.latitude},${item.longitude}`) }]
        : undefined}
    >
      {(featured || item.status === 'pending' || onToggleSave) && (
        <View style={r.cardFoot}>
          <View style={r.cardFootLeft}>
            {featured && <FeaturedBadge lang={lang} />}
            {item.status === 'pending' && <Text style={s.reviewPending}>PENDING · review mode</Text>}
          </View>
          {onToggleSave && (
            <IconButton icon={isSaved ? 'heart' : 'heart-outline'} color={isSaved ? C.dangerInk : C.textSecondary}
              onPress={onToggleSave} accessibilityLabel={t('save', lang)} />
          )}
        </View>
      )}
    </ListCard>
  )
}

// ─── Map pin bottom card ───────────────────────────────────────────────────────

function BottomPinCard({ item, lang, onClose, onViewProfile }) {
  const group = categoryToGroup(item.category)
  const pc    = GROUP_META[group]?.colorToken || placeColors.landmark
  const photo = item.cover_image_url || item.photos?.[0]

  return (
    <View style={pm.card}>
      <View style={pm.row}>
        {photo
          ? <RemoteImage source={{ uri: photo }} style={pm.thumb} resizeMode="cover" />
          : <View style={[pm.thumb, pm.thumbFallback, { backgroundColor: pc.bg }]}>
              <Text style={pm.thumbEmoji}>{groupEmoji(group)}</Text>
            </View>
        }
        <View style={{ flex: 1 }}>
          <View style={[pm.typeBadge, { backgroundColor: pc.bg }]}>
            <Text style={[pm.typeBadgeText, { color: pc.text }]}>
              {categoryLabel(item.category, lang)}
            </Text>
          </View>
          <Text style={pm.name} numberOfLines={1}>{placeName(item, lang)}</Text>
          <Text style={pm.district}>{regionLabel(item.region, lang)}</Text>
        </View>
        <TouchableOpacity onPress={onClose} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          accessibilityRole="button" accessibilityLabel={t('uiClose', lang)}>
          <Ionicons name="close-circle" size={22} color={colors.textSecondary} />
        </TouchableOpacity>
      </View>
      {!!placeDesc(item, lang) && (
        <Text style={pm.desc} numberOfLines={2}>{placeDesc(item, lang)}</Text>
      )}
      <TouchableOpacity style={pm.viewBtn} onPress={onViewProfile} activeOpacity={0.85}>
        <Text style={pm.viewBtnText}>{t('viewProfile', lang)}</Text>
        <Ionicons name="chevron-forward" size={14} color="#fff" />
      </TouchableOpacity>
    </View>
  )
}

// ─── Map view ─────────────────────────────────────────────────────────────────
//
// ⚠ THIS IS NOT A DUPLICATE OF ExploreMapScreen, AND THE DIFFERENCE IS THE POINT.
//
// It maps `filtered` — the CURRENT drill-down: activeGroup, optionally narrowed to one
// category and one region. So it answers "museums in Girne, on a map". The Keşfet tab
// cannot: its chips are GROUP-level (Kültürel Miras, not Müze) and it has no region
// filter at all. One is a map of what you are browsing; the other is the map of
// everything, and they are different questions.
//
// It also deliberately lacks what the tab has: clustering (unnecessary on a filtered
// subset) and health facilities (not what you came here for).
//
// KEEP OR REMOVE DELIBERATELY, NOT BY ACCIDENT. The honest long-term answer is that the
// tab absorbs region + category chips and this toggle then becomes genuinely redundant —
// at which point delete it on purpose. Until then, deleting it as "duplicate map code"
// silently removes the only way to filter a map by category or region.

function PlacesMapView({ places, userLocation, lang, onSelectPlace, savedRegion = null, onRegionSaved }) {
  const [selectedPin, setSelectedPin] = useState(null)

  // Back from list mode lands where the map was left (region kept by ExploreScreen).
  const initialRegion = savedRegion || (userLocation
    ? { latitude: userLocation.latitude, longitude: userLocation.longitude,
        latitudeDelta: 0.5, longitudeDelta: 0.5 }
    : TRNC_CENTER)

  const pinnable = places.filter(p => p.latitude != null && p.longitude != null)

  return (
    <View style={{ flex: 1 }}>
      <MapView
        style={{ flex: 1 }}
        initialRegion={initialRegion}
        showsUserLocation={!!userLocation}
        onRegionChangeComplete={r => onRegionSaved?.(r)}
        onPress={() => setSelectedPin(null)}
      >
        {pinnable.map(p => {
          const group = categoryToGroup(p.category)
          const pc    = GROUP_META[group]?.colorToken || placeColors.landmark
          return (
            <Marker
              key={p.id}
              coordinate={{ latitude: p.latitude, longitude: p.longitude }}
              pinColor={pc.text}
              tracksViewChanges={false}
              onPress={e => { e.stopPropagation(); setSelectedPin(p) }}
            />
          )
        })}
      </MapView>

      {selectedPin && (
        <BottomPinCard
          item={selectedPin}
          lang={lang}
          onClose={() => setSelectedPin(null)}
          onViewProfile={() => { setSelectedPin(null); onSelectPlace?.(selectedPin) }}
        />
      )}
    </View>
  )
}

// ─── Group-tile landing ────────────────────────────────────────────────────────

function GroupTiles({ counts, visibleGroups, lang, onSelectGroup, embedded = false }) {
  const tilesMem = useScrollMemory('explore:tiles')
  if (REDESIGN) {
    const Wrap = embedded ? View : ScrollView
    return (
      <Wrap {...(embedded ? { style: [r.tilesWrap, { paddingTop: 0 }] } : { ...tilesMem, contentContainerStyle: r.tilesWrap, showsVerticalScrollIndicator: false })}>
        {visibleGroups.map(g => (
          <TouchableOpacity key={g} style={r.tile} onPress={() => onSelectGroup(g)} activeOpacity={press.card}
            accessibilityRole="button" accessibilityLabel={`${groupLabel(g, lang)}, ${counts[g] || 0}`}>
            <CategoryIcon icon={GROUP_META[g]?.icon || 'ellipse-outline'} category="explore" size={48} />
            <Text style={r.tileLabel} numberOfLines={2}>{groupLabel(g, lang)}</Text>
            <Text style={r.tileCount}>{counts[g] || 0}</Text>
          </TouchableOpacity>
        ))}
      </Wrap>
    )
  }
  return (
    <ScrollView {...tilesMem} contentContainerStyle={s.tilesWrap} showsVerticalScrollIndicator={false}>
      {visibleGroups.map(g => {
        const meta = GROUP_META[g] || {}
        const pc   = meta.colorToken || placeColors.landmark
        return (
          <TouchableOpacity
            key={g}
            style={s.tile}
            onPress={() => onSelectGroup(g)}
            activeOpacity={0.85}
          >
            <View style={[s.tileIcon, { backgroundColor: pc.bg }]}>
              <Ionicons name={meta.icon || 'ellipse-outline'} size={26} color={pc.text} />
            </View>
            <Text style={s.tileLabel} numberOfLines={1}>{groupLabel(g, lang)}</Text>
            <Text style={s.tileCount}>{counts[g] || 0}</Text>
          </TouchableOpacity>
        )
      })}
    </ScrollView>
  )
}

// Redesign: the Keşfet list surfaces sit on the module photo (option B). The place overlay,
// the submit form and My Submissions render outside this frame.
function ModuleFrame({ children }) {
  return REDESIGN ? <ModuleScreen topic="explore">{children}</ModuleScreen> : children
}

// ─── Main screen ──────────────────────────────────────────────────────────────

// Explicit browse columns — NOT select('*'). Anti-steering (iOS 3.1.1): featured_requested_at
// (and the moderation backend columns) never reach the client. featured_until IS included:
// the derived isFeatured() pin/badge needs it. Covers PlaceCard, the map card, and the
// passed-through ExploreProfileScreen. (area re-enters when the Slice-5 area filter ships.)
// photo_attribution is HERE, not only in a detail-screen query, because there is no
// detail-screen query: ExploreProfileScreen receives `place` as a prop and never
// re-fetches. A column missing from this list is a column the attribution renderer can
// never see — it would silently fall back to parsing photo_credits and drop the source
// link, with nothing on screen to say why. That is the PropertyDetailScreen contact-bar
// bug exactly (its populated branch was built, shipped and verified while the embed
// feeding it selected none of the columns it needed).
// `source` is here for the same reason: ExploreProfileScreen's Visit NCY credit reads it, and
// `official_visit` for its EEMD visiting card (and the "Müze & Ören Yeri" filter below).
export const BROWSE_COLS =
  'id, category, name, name_i18n, description_i18n, region, latitude, longitude, ' +
  'cover_image_url, photos, photo_credits, photo_attribution, blue_flag, access_type, amenities, provider_id, featured_until, source, official_visit'

export default function ExploreScreen({ lang, onBack, onSelectPlace, onSelectEvent, onOpenMapEvents, onOpenRoutes, userLocation, session, onRequireAccount, placeFavorites, onTogglePlaceFavorite, isAdmin = false, initialCategory = null, initialRegion = null, onAdNavigate, placeOverlay = null, backRef = null }) {
  // Dark launch: featured pinning + badge show only once live, or to an admin previewing.
  // Mirrors the GaragesScreen showFeatured gate. The owner "request featured" CTA lands in Slice 5.
  const showFeatured = EXPLORE_FEATURED_LIVE || isAdmin
  const review = EXPLORE_REVIEW && isAdmin   // dev-only: pending places join the list (utils/exploreReview.js)
  // "Rooted" entry: opened pre-filtered to one category (the Beaches tile → category='beach').
  // Lands directly on that category's list, and its back button exits to onBack (Home) instead of
  // the group-tile landing — preserving the old Beaches-tile behavior (swap the engine, keep the nav).
  const rooted = initialCategory != null
  const [places,      setPlaces]      = useState([])
  const [coverCreditOpen, setCoverCreditOpen] = useState(false)
  const [loading,     setLoading]     = useState(true)
  const [loadError,   setLoadError]   = useState(false)   // places fetch failed → ErrorState, never "no places"
  const [activeGroup, setActiveGroup] = useState(initialCategory ? categoryToGroup(initialCategory) : null)   // null = group-tile landing
  const [activeCat,   setActiveCat]   = useState(initialCategory)   // null = all categories in group
  const [region,      setRegion]      = useState(initialRegion)     // null = all regions
  const [view,        setView]        = useState('list') // 'list' | 'map'
  const [showSubmit,  setShowSubmit]  = useState(false)
  const [showMySubs,  setShowMySubs]  = useState(false)
  const [showSaved,   setShowSaved]   = useState(false)
  const [hasSubs,     setHasSubs]     = useState(false)   // ≥1 own submission → show the "My submissions" affordance
  const [rpcCatCounts, setRpcCatCounts] = useState(null)  // per-category counts (active incl. hidden) from the RPC; null → fall back to visible-set count

  const load = useCallback(async () => {
    setLoading(true)
    try {
      // Visible rows for the list (RLS-filtered — hidden rows drop out) + the tile-gating
      // counts from the RPC (active INCLUDING hidden). If the RPC isn't there yet (OTA
      // before 20260824 is applied), fall back to counting the visible set.
      const uid = session?.user?.id
      const [placesRes, countsRes, subsRes] = await Promise.all([
        supabase.from('places').select(review ? `${BROWSE_COLS}, status` : BROWSE_COLS).in('status', reviewStatuses(review)),
        supabase.rpc('explore_category_counts'),
        // ≥1-submission gate for the "My submissions" affordance — a COUNT, never a row fetch.
        uid ? supabase.from('places').select('id', { head: true, count: 'exact' }).eq('submitted_by', uid)
            : Promise.resolve({ count: 0 }),
      ])
      // supabase-js resolves with { error } instead of throwing: without this a failed load
      // became an empty list ("no places") and an empty tile landing.
      if (placesRes.error) throw placesRes.error
      // The sort KEY stays the English name deliberately: it keeps the order identical
      // in all nine locales, so a place does not move when the user switches language.
      // The COLLATOR is 'tr' because those English-field names are still Turkish proper
      // nouns (Çatalköy, Gönyeli) and the default collator misorders ü/ö and ı/İ. Stable
      // key, correct collation — the two are separate decisions.
      const rows = review ? await withSignedPhotos(placesRes.data || []) : (placesRes.data || [])
      const sorted = rows.sort((a, b) =>
        placeName(a, 'en').localeCompare(placeName(b, 'en'), 'tr')
      )
      // Pin actively-featured places to the top (fair per-load shuffle among themselves),
      // gated on showFeatured. Filtering by group/category preserves the featured-first
      // order within each subset. Only shuffle once here — never in render.
      setPlaces(showFeatured ? partitionFeatured(sorted) : sorted)
      setRpcCatCounts(countsRes.error ? null : (countsRes.data || []))
      setHasSubs((subsRes.count || 0) > 0)
      setLoadError(false)
    } catch (err) {
      console.error('Explore load error:', err)
      setPlaces([])
      setRpcCatCounts(null)
      setLoadError(true)
    } finally {
      setLoading(false)
    }
  }, [showFeatured, session?.user?.id, review])

  useEffect(() => { load() }, [load])

  // Group counts for the tile threshold. Prefer the RPC (active INCLUDING hidden) so an
  // auto-hidden/reported place still counts toward its group's tile — otherwise 3 reporters
  // could push a group below 8 and vanish its tile for everyone. Falls back to the visible
  // set if the RPC is unavailable (pre-migration OTA).
  const counts = useMemo(() => {
    const c = {}
    if (rpcCatCounts) {
      for (const { category, n } of rpcCatCounts) {
        const g = categoryToGroup(category)
        if (g) c[g] = (c[g] || 0) + Number(n)
      }
    } else {
      for (const p of places) {
        const g = categoryToGroup(p.category)
        if (g) c[g] = (c[g] || 0) + 1
      }
    }
    return c
  }, [rpcCatCounts, places])

  const visibleGroups = useMemo(
    () => GROUP_ORDER.filter(g => groupVisible(g, counts[g] || 0, isAdmin)),
    [counts, isAdmin]
  )

  // Any loaded (active) place saved? → gates the "Saved" header affordance (landing only).
  const hasSavedVisible = useMemo(
    () => places.some(p => placeFavorites?.has(p.id)),
    [places, placeFavorites]
  )

  // Categories inside the active group that have VISIBLE rows (for the sub-filter chips).
  // Deliberately over the visible set, NOT the RPC counts (which include hidden): a chip
  // must only appear for a category the user can actually see rows in — a category whose
  // only rows are hidden would filter to an empty list.
  const groupCats = useMemo(() => {
    if (!activeGroup) return []
    const inGroup = places.filter(p => categoryToGroup(p.category) === activeGroup)
    const present = new Set(inGroup.map(p => p.category))
    const cats = EXPLORE_GROUPS[activeGroup].filter(c => present.has(c))
    return inGroup.some(p => p.official_visit) ? [OFFICIAL_SITE_FILTER, ...cats] : cats
  }, [activeGroup, places])

  // Filtered list for the active group.
  // AREA RULE: no area filter exists yet (backfilled rows are area=NULL, and the area
  // UI needs Slice-5 i18n). When one is added it must exclude area=NULL ONLY while a
  // specific area is selected — region-level and unfiltered views always include them.
  const filtered = useMemo(() => {
    if (!activeGroup) return []
    return places.filter(p =>
      categoryToGroup(p.category) === activeGroup
      && matchesCat(p, activeCat)
      && (!region || p.region === region)
    )
  }, [places, activeGroup, activeCat, region])

  // İlçe lists only districts that have places in this group (and the chosen category),
  // with counts — the Events rule; the selected district stays listed even at 0.
  const regionOptions = useMemo(() => {
    const n = {}
    for (const p of places) {
      if (categoryToGroup(p.category) !== activeGroup || !matchesCat(p, activeCat)) continue
      if (p.region) n[p.region] = (n[p.region] ?? 0) + 1
    }
    return REGIONS.filter(r => n[r] || r === region).map(r => ({ value: r, label: regionLabel(r, lang), count: n[r] ?? 0 }))
  }, [places, activeGroup, activeCat, region, lang])

  // List ↔ map toggle keeps both places: the list's offset (restored once it has laid out,
  // clamped to the new height) and the map's region. A new group starts fresh.
  const listRef = useRef(null)
  const listOffset = useRef(0)
  const restoreList = useRef(false)
  const mapRegion = useRef(null)
  const mySubsBackRef = useRef(null)
  // The body (tiles or list) unmounts under Saved / My submissions / Submit: coming back,
  // the list restores its offset (listOffset, as for the map toggle) and the tiles use scroll
  // memory. Forgotten when the module closes.
  useEffect(() => { if (!showSaved && !showMySubs && !showSubmit) restoreList.current = true }, [showSaved, showMySubs, showSubmit])
  useEffect(() => () => forgetScroll('explore:'), [])
  function openGroup(g) { setActiveGroup(g); setActiveCat(null); setRegion(null); setView('list'); listOffset.current = 0; mapRegion.current = null }
  function leaveGroup()  { setActiveGroup(null); setActiveCat(null); setRegion(null) }
  function toggleView()  {
    if (view === 'map') restoreList.current = true
    setView(view === 'list' ? 'map' : 'list')
  }

  // App's hardware-back chain asks this before closing the module: the SAME steps as the
  // on-screen backs below, topmost layer first. (The place overlay is App state and is
  // closed by the chain before it gets here.)
  useEffect(() => {
    if (!backRef) return
    backRef.current = () => {
      if (showSubmit) { setShowSubmit(false); return true }
      if (showMySubs) {
        if (mySubsBackRef.current?.()) return true
        setShowMySubs(false); load(); return true
      }
      if (showSaved) { setShowSaved(false); return true }
      if (activeGroup && !rooted) { leaveGroup(); return true }
      return false
    }
    return () => { backRef.current = null }
  })

  // ONE mount each: the ad guard counts exactly one <ExploreListTopSlot> / <ExploreListInlineSlot>
  // in this file, so both layouts reference these elements.
  const listTopSlot = filtered.length > 0
    ? <ExploreListTopSlot lang={lang} onNavigate={onAdNavigate} />
    : null
  const listInlineSlot = <ExploreListInlineSlot lang={lang} onNavigate={onAdNavigate} />
  const cardProps = item => ({
    item, lang, showFeatured,
    isSaved: placeFavorites?.has(item.id),
    onToggleSave: () => onTogglePlaceFavorite?.(item.id),
    onPress: () => onSelectPlace?.(item),
  })
  const Card = REDESIGN ? PlaceListCard : PlaceCard

  let body
  if (showSaved && REDESIGN) {
    const saved = places.filter(p => placeFavorites?.has(p.id))
    body = (
      <ModuleScreen topic="explore">
      <SafeAreaView style={s.safe} edges={['top']}>
        <KitHeader onBack={() => setShowSaved(false)} title={t('exploreSavedTitle', lang)} lang={lang} />
        <FlatList
          data={saved}
          keyExtractor={item => item.id}
          contentContainerStyle={r.listContent}
          showsVerticalScrollIndicator={false}
          ListEmptyComponent={<EmptyState icon="heart-outline" category="explore" title={t('blNoPlaces', lang)} />}
          renderItem={({ item }) => <PlaceListCard {...cardProps(item)} />}
        />
      </SafeAreaView>
      </ModuleScreen>
    )
  } else if (showSaved) {
    const saved = places.filter(p => placeFavorites?.has(p.id))
    body = (
      <SafeAreaView style={s.safe} edges={['top']}>
        <PageBackground topic="beaches_landmarks" />
        <ScreenHeader onBack={() => setShowSaved(false)} title={t('exploreSavedTitle', lang)} lang={lang} />
        <FlatList
          data={saved}
          keyExtractor={item => item.id}
          contentContainerStyle={s.listContent}
          showsVerticalScrollIndicator={false}
          ListEmptyComponent={
            <View style={s.emptyWrap}>
              <View style={s.emptyCard}>
                <Ionicons name="heart-outline" size={44} color={colors.border} style={{ marginBottom: 10 }} />
                <Text style={s.emptyText}>{t('blNoPlaces', lang)}</Text>
              </View>
            </View>
          }
          renderItem={({ item }) => (
            <PlaceCard
              item={item}
              lang={lang}
              showFeatured={showFeatured}
              isSaved={placeFavorites?.has(item.id)}
              onToggleSave={() => onTogglePlaceFavorite?.(item.id)}
              onPress={() => onSelectPlace?.(item)}
            />
          )}
        />
      </SafeAreaView>
    )
  } else if (showMySubs) {
    body = (
      <ExploreMySubmissionsScreen
        session={session}
        lang={lang}
        onBack={() => { setShowMySubs(false); load() }}
        backRef={mySubsBackRef}
      />
    )
  } else if (showSubmit) {
    body = (
      <ExploreSubmitScreen
        session={session}
        lang={lang}
        onBack={() => setShowSubmit(false)}
        onSubmitted={() => { setShowSubmit(false); load() }}
      />
    )
  } else body = (
    <ModuleFrame>
    <SafeAreaView style={s.safe} edges={['top']}>
      {REDESIGN ? (
        <KitHeader
          onBack={activeGroup && !rooted ? leaveGroup : onBack}
          title={rooted ? categoryLabel(initialCategory, lang) : (activeGroup ? groupLabel(activeGroup, lang) : t('exploreTitle', lang))}
          lang={lang}
          actions={activeGroup
            ? [{ icon: view === 'list' ? 'map-outline' : 'list-outline', onPress: toggleView,
                 accessibilityLabel: t(view === 'list' ? 'map' : 'list', lang) }]
            : [
                hasSavedVisible && { icon: 'heart-outline', onPress: () => setShowSaved(true), accessibilityLabel: t('exploreSavedTitle', lang) },
                hasSubs && { icon: 'document-text-outline', onPress: () => setShowMySubs(true), accessibilityLabel: t('exploreMySubmissions', lang) },
                { icon: 'information-circle-outline', onPress: () => setCoverCreditOpen(true), accessibilityLabel: t('heroCreditTitle', lang) },
              ].filter(Boolean)}
        />
      ) : (<>
      <PageBackground topic="beaches_landmarks" />
      <ScreenHeader
        onBack={activeGroup && !rooted ? leaveGroup : onBack}
        title={rooted ? categoryLabel(initialCategory, lang) : (activeGroup ? groupLabel(activeGroup, lang) : t('exploreTitle', lang))}
        lang={lang}
        rightElement={activeGroup ? (
          <TouchableOpacity
            style={s.viewToggle}
            onPress={toggleView}
            activeOpacity={0.75}
            accessibilityRole="button"
            accessibilityLabel={t(view === 'list' ? 'uiShowMap' : 'uiShowList', lang)}
          >
            <Ionicons
              name={view === 'list' ? 'map-outline' : 'list-outline'}
              size={20}
              color={colors.primary}
            />
          </TouchableOpacity>
        ) : ((hasSubs || hasSavedVisible) ? (
          <View style={s.headerActions}>
            {hasSavedVisible && (
              <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('exploreSavedTitle', lang)} style={s.headerIconBtn} onPress={() => setShowSaved(true)} activeOpacity={0.75}>
                <Ionicons name="heart-outline" size={20} color={colors.primary} />
              </TouchableOpacity>
            )}
            {hasSubs && (
              <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('exploreMySubmissions', lang)} style={s.headerIconBtn} onPress={() => setShowMySubs(true)} activeOpacity={0.75}>
                <Ionicons name="document-text-outline" size={20} color={colors.primary} />
              </TouchableOpacity>
            )}
          </View>
        ) : null)}
      />
      </>)}

      {loading ? (
        REDESIGN
          ? (rooted || activeGroup
            ? <View style={r.loadingList} {...LOADING_A11Y}>
                <FilterBar>{[92, 78].map(w => <SurfaceBone key={w} width={w} height={38} />)}</FilterBar>
                <View style={r.listContent}>{[0, 1, 2, 3].map(i => <PlaceCardSkeleton key={i} />)}</View>
              </View>
            : <TileRowsSkeleton />)
          : <ActivityIndicator size="large" color={colors.primary} style={{ marginTop: 60 }} />
      ) : loadError ? (
        <ErrorState lang={lang} onRetry={load} />
      ) : !activeGroup && REDESIGN && !rooted ? (
        <ExploreSections
          places={places}
          userLocation={userLocation}
          lang={lang}
          placeName={placeName}
          categoryLabel={categoryLabel}
          onSelectPlace={onSelectPlace}
          onSelectEvent={onSelectEvent}
          onOpenMapEvents={onOpenMapEvents}
          onOpenRoutes={onOpenRoutes}
          onOpenOfficial={visibleGroups.includes('heritage') ? () => { openGroup('heritage'); setActiveCat(OFFICIAL_SITE_FILTER) } : undefined}
          onOpenGroup={g => visibleGroups.includes(g) && openGroup(g)}
        >
          <GroupTiles counts={counts} visibleGroups={visibleGroups} lang={lang} onSelectGroup={openGroup} embedded />
        </ExploreSections>
      ) : !activeGroup ? (
        <GroupTiles
          counts={counts}
          visibleGroups={visibleGroups}
          lang={lang}
          onSelectGroup={openGroup}
        />
      ) : view === 'map' ? (
        <PlacesMapView
          places={filtered}
          userLocation={userLocation}
          lang={lang}
          onSelectPlace={onSelectPlace}
          savedRegion={mapRegion.current}
          onRegionSaved={r => { mapRegion.current = r }}
        />
      ) : (
        <View style={{ flex: 1 }}>
          {/* Dropdowns (replacing the category and region chip rows). flexShrink 0: a fixed
              row above a scrolling list must not be squeezed (CLAUDE.md). Selections are
              screen state, so they survive a place opened over the list and closed again. */}
          {REDESIGN ? (
            <FilterBar>
              {groupCats.length > 1 && (
                <FilterDropdown
                  label={t('ddCategory', lang)}
                  lang={lang}
                  options={groupCats.map(c => ({ value: c, label: categoryLabel(c, lang) }))}
                  value={activeCat}
                  onChange={setActiveCat}
                />
              )}
              <FilterDropdown
                label={t('ddDistrict', lang)}
                lang={lang}
                options={regionOptions}
                value={region}
                onChange={setRegion}
              />
            </FilterBar>
          ) : (
          <View style={s.ddRow}>
            {groupCats.length > 1 && (
              <FilterDropdown
                style={s.ddItem}
                label={t('ddCategory', lang)}
                lang={lang}
                options={groupCats.map(c => ({ value: c, label: categoryLabel(c, lang) }))}
                value={activeCat}
                onChange={setActiveCat}
              />
            )}
            <FilterDropdown
              style={s.ddItem}
              label={t('ddDistrict', lang)}
              lang={lang}
              options={regionOptions}
              value={region}
              onChange={setRegion}
            />
          </View>
          )}

          {/* List */}
          <FlatList
            ref={listRef}
            data={filtered}
            keyExtractor={item => item.id}
            contentContainerStyle={REDESIGN ? r.listContent : s.listContent}
            showsVerticalScrollIndicator={false}
            onScroll={e => { listOffset.current = e.nativeEvent.contentOffset.y }}
            scrollEventThrottle={64}
            onContentSizeChange={(w, h) => {
              if (!restoreList.current) return
              restoreList.current = false
              listRef.current?.scrollToOffset({ offset: Math.min(listOffset.current, Math.max(0, h - 1)), animated: false })
            }}
            ListHeaderComponent={
              // list_top on THE DRILLED-IN CATEGORY LIST ONLY — this FlatList and nothing
              // else on this screen. Not the group-tile landing, not the saved list, and
              // NEVER the map: ExploreMapScreen draws health pins and is two taps from
              // FacilityProfileScreen, so it is a named excluded surface.
              //
              // ⚠ THERE IS NO list_bottom HERE, DELIBERATELY. A 52x52 FAB sits at
              //   bottom:24/right:16 over every branch of this screen and listContent's
              //   paddingBottom is 40 — less than the FAB's footprint — so a banner at the
              //   end of the list renders underneath it. Raising the inset to make room
              //   would degrade the module to sell a placement nobody asked for.
              listTopSlot
            }
            ListEmptyComponent={REDESIGN ? <EmptyState icon="map-outline" category="explore" title={t('blNoPlaces', lang)} /> :
              <View style={s.emptyWrap}>
                <View style={s.emptyCard}>
                  <Ionicons name="map-outline" size={44} color={colors.border} style={{ marginBottom: 10 }} />
                  <Text style={s.emptyText}>{t('blNoPlaces', lang)}</Text>
                </View>
              </View>
            }
            renderItem={({ item, index }) => (
              // list_inline — ONCE, after the 8th card. A point, not a modulus.
              <>
                <Card {...cardProps(item)} />
                {index === 7 && listInlineSlot}
              </>
            )}
          />
        </View>
      )}

      {/* FAB — authenticated users only; real-account gate before the submit form */}
      {!!session && (
        <TouchableOpacity
          style={s.fab}
          onPress={() => { if (onRequireAccount?.('gatePlaceSubmit')) return; setShowSubmit(true) }}
          activeOpacity={0.85}
          accessibilityRole="button"
          accessibilityLabel={t('blSubmitTitle', lang)}
        >
          <Ionicons name="add" size={26} color="#fff" />
        </TouchableOpacity>
      )}
    </SafeAreaView>
    </ModuleFrame>
  )

  // The place profile (App state) sits OVER whichever view is showing — list, map, saved —
  // so closing it lands on exactly that view, scrolled where it was. A sibling of the body,
  // with elevation, so no card's own elevation can punch through on Android.
  return (
    <View style={s.root}>
      {body}
      {placeOverlay && <View style={s.placeOverlay}>{placeOverlay}</View>}
      <HeroCreditSheet visible={coverCreditOpen} credit={EXPLORE_PHOTO_CREDIT} lang={lang} onClose={() => setCoverCreditOpen(false)} />
    </View>
  )
}

const PHOTO_H = 160

const legacy = StyleSheet.create({
  ddRow:  { flexDirection: 'row', gap: 8, paddingHorizontal: 16, paddingBottom: 10, flexShrink: 0 },
  ddItem: { flex: 1 },
  root:   { flex: 1, backgroundColor: colors.bg },
  placeOverlay: { ...StyleSheet.absoluteFillObject, zIndex: 10, elevation: 10, backgroundColor: colors.bg },
  safe:   { flex: 1, backgroundColor: colors.bg },

  viewToggle:   { minWidth: 70, alignItems: 'flex-end',
                  padding: 6, borderRadius: radius.sm,
                  backgroundColor: colors.primaryLight },
  headerActions:{ flexDirection: 'row', alignItems: 'center', gap: 6 },
  headerIconBtn:{ padding: 6, borderRadius: radius.sm, backgroundColor: colors.primaryLight },

  // Group tiles
  tilesWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, padding: 16 },
  tile:      { width: '47%', backgroundColor: colors.cardBg, borderRadius: radius.card,
               borderWidth: 1, borderColor: colors.border, padding: 16, ...shadow },
  tileIcon:  { width: 48, height: 48, borderRadius: 14, alignItems: 'center',
               justifyContent: 'center', marginBottom: 12 },
  tileLabel: { fontSize: 15, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
  tileCount: { fontSize: 12, fontFamily: 'Inter_400Regular', color: colors.textSecondary, marginTop: 2 },

  // Filter rows (category sub-filter + region) — horizontal ScrollViews, shipped pattern.
  filterRow:      { paddingHorizontal: 16, paddingVertical: 10, gap: 8, alignItems: 'center' },
  chip:           { paddingHorizontal: 14, paddingVertical: 7, borderRadius: 20, minHeight: 35,  // minHeight = measured natural height; defensive floor vs sibling compression
                    backgroundColor: colors.cardBg, borderWidth: 1.5, borderColor: colors.border },
  chipActive:     { backgroundColor: colors.primaryLight, borderColor: colors.primary },
  chipText:       { fontSize: 13, fontFamily: 'Inter_400Regular', color: colors.textSecondary },
  chipTextActive: { fontFamily: 'Inter_700Bold', color: colors.primary },

  // List
  listContent: { paddingHorizontal: 16, paddingBottom: 40, gap: 16 },
  emptyWrap:   { alignItems: 'center', paddingTop: 60, paddingHorizontal: 32 },
  emptyCard:   { backgroundColor: colors.cardBg, borderRadius: 16, paddingHorizontal: 24,
                 paddingVertical: 20, alignItems: 'center', ...shadow },
  emptyText:   { fontSize: 15, fontFamily: 'Inter_400Regular', color: colors.textSecondary, textAlign: 'center' },

  // Card
  card:             { backgroundColor: colors.cardBg, borderRadius: radius.card, overflow: 'hidden',
                      borderWidth: 1, borderColor: colors.border, ...shadow },
  photoWrap:        { height: PHOTO_H, position: 'relative' },
  photo:            { width: '100%', height: PHOTO_H },
  photoPlaceholder: { width: '100%', height: PHOTO_H, alignItems: 'center', justifyContent: 'center' },
  photoEmoji:       { fontSize: 52 },
  typePill:         { position: 'absolute', top: 10, right: 10,
                      paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12 },
  typePillText:     { fontSize: 11, fontFamily: 'Inter_700Bold' },
  heartBtn:         { position: 'absolute', top: 10, left: 10,
                      width: 32, height: 32, borderRadius: 16,
                      backgroundColor: 'rgba(0,0,0,0.35)',
                      alignItems: 'center', justifyContent: 'center' },

  cardBody:     { padding: 14 },
  nameRow:      { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between',
                  gap: 8, marginBottom: 8 },
  name:         { flex: 1, fontSize: 16, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
  districtBadge:{ backgroundColor: colors.primaryLight, paddingHorizontal: 8, paddingVertical: 3,
                  borderRadius: 10, flexShrink: 0 },
  districtText: { fontSize: 12, fontFamily: 'Inter_400Regular', color: colors.primary },

  badgeRow:     { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 },
  blueFlagBadge:{ flexDirection: 'row', alignItems: 'center', gap: 4,
                  backgroundColor: colors.primaryLight, paddingHorizontal: 8, paddingVertical: 3,
                  borderRadius: 10 },
  blueFlagText: { fontSize: 11, fontFamily: 'Inter_700Bold', color: colors.primary },
  accessBadge:  { backgroundColor: colors.bg, paddingHorizontal: 8, paddingVertical: 3,
                  borderRadius: 10, borderWidth: 1, borderColor: colors.border },
  accessText:   { fontSize: 11, fontFamily: 'Inter_400Regular', color: colors.textSecondary },

  reviewPending: { alignSelf: 'flex-start', marginBottom: 8, fontSize: 11, fontFamily: 'Inter_700Bold',
                   color: '#8A5A00', backgroundColor: '#FFF3D6', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8 },

  desc: { fontSize: 13, fontFamily: 'Inter_400Regular', color: colors.textSecondary, lineHeight: 19 },

  fab: { position: 'absolute', bottom: 24, right: 16,
         width: 52, height: 52, borderRadius: 26,
         backgroundColor: colors.primary,
         alignItems: 'center', justifyContent: 'center', ...shadow },
})

// Redesign styles. listContent keeps paddingHorizontal 16 = AD_PAGE_INSET (the inline ad's bleed).
const r = StyleSheet.create({
  root:         { flex: 1, backgroundColor: C.canvas },
  safe:         { flex: 1, backgroundColor: 'transparent' },
  placeOverlay: { ...StyleSheet.absoluteFillObject, zIndex: 10, elevation: 10, backgroundColor: C.canvas },
  listContent:  { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 96, gap: 12 },
  loadingList:  { flex: 1, overflow: 'hidden' },
  cardFoot:     { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 4, marginBottom: -8 },
  cardFootLeft: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1 },
  tilesWrap:    { flexDirection: 'row', flexWrap: 'wrap', gap: 12, padding: 16 },
  tile:         { width: '47%', backgroundColor: 'rgba(255,255,255,0.93)', borderRadius: 20, padding: 16, gap: 10, ...elevation.card },
  tileLabel:    { ...type.rowTitle, color: C.textPrimary },
  tileCount:    { ...type.meta, color: C.textSecondary, marginTop: -6 },
  fab:          { position: 'absolute', bottom: 24, right: 16, width: 56, height: 56, borderRadius: 28,
                  backgroundColor: C.primary, alignItems: 'center', justifyContent: 'center', ...elevation.floating },
})

const s = REDESIGN ? { ...legacy, root: r.root, safe: r.safe, placeOverlay: r.placeOverlay, fab: r.fab } : legacy

// ─── Map pin card styles ───────────────────────────────────────────────────────

const pm = StyleSheet.create({
  card:         { position: 'absolute', bottom: 24, left: 16, right: 16,
                  backgroundColor: colors.cardBg, borderRadius: 20, padding: 16, ...shadow },
  row:          { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 10 },
  thumb:        { width: 56, height: 56, borderRadius: 12, flexShrink: 0 },
  thumbFallback:{ justifyContent: 'center', alignItems: 'center' },
  thumbEmoji:   { fontSize: 24 },
  typeBadge:    { alignSelf: 'flex-start', borderRadius: 6, paddingHorizontal: 8, paddingVertical: 2, marginBottom: 3 },
  typeBadgeText:{ fontSize: 10, fontFamily: 'Inter_700Bold' },
  name:         { fontSize: 16, fontFamily: 'Inter_700Bold', color: colors.textPrimary, letterSpacing: -0.2 },
  district:     { fontSize: 12, fontFamily: 'Inter_400Regular', color: colors.textSecondary, marginTop: 2 },
  desc:         { fontSize: 13, fontFamily: 'Inter_400Regular', color: colors.textSecondary,
                  lineHeight: 18, marginBottom: 12 },
  viewBtn:      { backgroundColor: colors.primary, borderRadius: 12, paddingVertical: 13,
                  flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4 },
  viewBtnText:  { fontSize: 14, fontFamily: 'Inter_700Bold', color: '#fff' },
})
