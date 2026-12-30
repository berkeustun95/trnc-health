// ADA's one map: every pinnable content type on a single surface, clustered.
//
// PIN SOURCES ARE NOT DECIDED HERE. constants/mapSources.js derives them at runtime from
// MODULE_FLAGS + the Explore taxonomy; this file only draws what it is handed. That is
// deliberate — the gate is the security-relevant part and it belongs in one testable
// place, not spread through a render tree.
//
// NO LOCATION PERMISSION IS REQUESTED, EVER. `userLocation` arrives as a prop that App.js
// already holds; when it is null the map simply frames the island and draws no blue dot.
// This screen must never call expo-location, and must never write a user position anywhere.
//
// Clustering is supercluster — pure JS, one pure-JS dependency (kdbush), no native module,
// so it ships over OTA and needs no rebuild.

import { withSignedPhotos } from '../utils/submissionPhotos'
import SplashStatusBar from '../components/SplashStatusBar'
import { REDESIGN, CHECKINS, EATERY, EVENTS_SOCIAL, EVENTS_FIND, MAP_NOW, CHECKIN_DRAW } from '../constants/redesign'
import { isFreeEvent } from '../utils/eventSearch'
import useEventsNow, { useStable, sameJson } from '../utils/useEventsNow'
import { MAP_PROVIDER, NO_POI_STYLE, GOOGLE_MAP_OK } from '../utils/googleMap'
import { loadGooglePins, onCheckinsChanged } from '../utils/googlePlaces'
import GooglePlaceSheet from '../components/checkins/GooglePlaceSheet'
import DrawMapEntry from '../components/checkins/DrawMapEntry'
import { requestWithPrimer } from '../utils/permissionPrimer'
import { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import FilterDropdown from '../components/FilterDropdown'
import CountBubble from '../components/CountBubble'
import {
  View, Text, TouchableOpacity, StyleSheet, Image, Platform,
  ActivityIndicator, ScrollView, useWindowDimensions, Alert, Linking,
  PixelRatio,
} from 'react-native'
import * as Location from 'expo-location'
import { askedFix } from '../utils/locationServices'
import MapView, { Marker } from 'react-native-maps'
import { Ionicons, Feather } from '@expo/vector-icons'
import Supercluster from 'supercluster'
import { supabase, isGuest } from '../lib/supabase'
import { BROWSE_COLS, placeName } from './ExploreScreen'
import {
  buildMapSources, mapFetchCategories, selectedPins, applyOpenNow, openNowApplicable,
  officialVisitApplicable, applyOfficialVisit, TRNC_CENTER, inTrncFrame, NEAR_ME_DELTA,
} from '../constants/mapSources'
import { CATEGORY_LABEL_KEY, GROUP_META, categoryToGroup, ICON_PIN, CATEGORY_ICON_PIN } from '../constants/exploreCategories'
import { REGION_LABEL_KEY } from '../constants/regions'
import { partnerAsset } from '../constants/partnerAssets'
import { PlaceIconMarker, PartnerMarker } from '../components/MapIconPins'
import { clearOfPartners, liveLabelScale, tapTarget } from '../utils/partnerClearance'
import { liveLabelWidth } from '../constants/liveLabelImages'
import { markerSlots, markerFlowProps } from '../utils/mapChildOrder'
import { colors, shadow, ellipsizeSlack, type, radii, elevation, placeColors } from '../constants/theme'
import { Button, IconButton, CategoryIcon, RemoteImage, useTabBarFootprint } from '../components/ui'
import { t } from '../constants/i18n'
import { EXPLORE_ROUTES_LIVE, ROUTE_MEDALS_LIVE } from '../constants/flags'
import { useRouteMedal } from '../utils/routeMedals'
import { EXPLORE_REVIEW, reviewStatuses } from '../utils/exploreReview'
import { routesLayerVisible, resolveRoutes, ROUTE_COLOR, walkStep, walkAdvance, legKey } from '../constants/walkingRoutes'
import { EventVenueMarker, EventClusterMarker, EventStrip, LiveLabelMarker, EVENT_INK } from '../components/MapEvents'
import EventMapSheet from '../components/events/EventMapSheet'
import { HotelMarker, HotelCard, HOTEL_INK, HOTEL_COLUMNS } from '../components/MapHotels'
import { NearNowPill, NearNowPanel } from '../components/MapNearNow'
import { nearNow } from '../constants/nearNow'
import { eventsInRange, eventRangeCounts, eventChipCount, shouldReframe, liveVenueKey, venueGroups, MAP_EVENT_RANGES, MAP_EVENT_RANGES_SOCIAL, DEFAULT_EVENT_RANGE } from '../constants/mapEvents'
import { maybeListedFilter } from '../utils/eventVisibility'
import { composeMapNow, venueCards, stripTags, sameCompose, sameCards, fellBackFromNow, sheetAfterAdultChange, nowEntryStep, fallbackRange, backAction, NOW_RANGE, NOW_RANGE_KEY } from '../utils/eventNow'
import { addBackListener } from '../utils/backHandler'
import { RouteOverlay, RoutePicker, RoutePanel, WalkPanel, useWalkPosition, useLocationGranted, useHeading, fitRoute } from '../components/WalkingRoutes'
import OsmAttribution from '../components/OsmAttribution'
import { EateryLogo, PlaceholderTag } from '../components/EateryBits'
import { EATERY_CATEGORY_KEY, eateryOpenStatus } from '../constants/eatery'
import { loadEateryPartners, EATERY_GATES } from '../utils/loadEateryPartners'
import { CHIP_CAP, CHIP_CAP_NARROW } from '../components/home/redesign/RedesignHero'
import { officialVisitView, officialFeeText } from '../utils/officialVisit'
import { withReadableTitle } from '../utils/readableTitle'
import { SAMPLE_ENABLED, useSampleLive, withSample } from '../utils/sampleLiveEvent'

const TYPE_EMOJI = { pharmacy: '💊', clinic: '🩺', hospital: '🏥', dentist: '🦷' }
const TYPE_ION = { pharmacy: 'medkit-outline', clinic: 'medical-outline', hospital: 'business-outline', dentist: 'medical-outline' }

// ─── RETURN-TO-MAP MEMORY ───────────────────────────────────────────────────
// Opening a place or facility from this map UNMOUNTS it: App.js's content selector renders
// the profile INSTEAD of the tab shell (and instead of the admin review preview). So on back
// — the in-screen button or Android back, both of which just clear App state — the map
// mounted fresh: chips reset, route closed, camera back at the island.
//
// The view is written here at the moment of HANDOFF and read ONCE on the next mount. Ids,
// never objects: routes and pins are rebuilt from fresh fetches after the remount. Written
// only on handoff, so switching tabs still starts the map fresh, exactly as before.
// Module-level on purpose: it has to outlive the component.
let returnSnapshot = null

// NO LOCATION PERMISSION IS REQUESTED ON OPEN — still true. With EXPLORE_ROUTES_LIVE the map
// shows the dot when permission is ALREADY granted, and asks only when the user taps
// "locate me" (or starts a walk). Every watch is foreground-only and ends with the screen.
const FOLLOW_ZOOM = 17, FOLLOW_ALTITUDE = 600   // zoom for Google, altitude (m) for Apple (iOS before 1.4.0)

// ─── GOOGLE LAYER (check-ins, 20261093) ─────────────────────────────────────
// With CHECKINS on, the map is Google on both platforms where the binary can draw it
// (utils/googleMap.js: Android always, iOS when the binary carries the Google Maps SDK), Google's own business/POI labels are
// styled off, and Google places with a visible ADA check-in appear as pins. Those pins MUST
// NOT appear on an Apple map (Maps Platform SST §14.2), hence GOOGLE_MAP_OK in the gate. No
// Google API call happens while browsing: pins come from our own get_google_place_pins();
// and a tapped pin shows NO Google name (EEA SST §15.1: nothing but lat/lng/place_id with a map).
const GOOGLE_LAYER = CHECKINS && GOOGLE_MAP_OK
const GOOGLE_PIN_COLOR = placeColors.googlePlace.text

// Supercluster's radius/extent are tile-space pixels; the zoom we feed it is computed
// below at Google's 256px tile scale. minPoints 3 keeps a lone pair of neighbours as two
// real pins — at this dataset size a bubble reading "2" is noise, not a summary.
const CLUSTER_OPTS = { radius: 48, extent: 512, minZoom: 0, maxZoom: 17, minPoints: 3 }
// EVENTS_SOCIAL overlay: event venues cluster on their OWN index, and its clusters carry `eventCluster` so
// partnerClearance sizes them as event bubbles (a place cluster has a different size).
const EVENT_CLUSTER_OPTS = { ...CLUSTER_OPTS, map: () => ({ eventCluster: true }), reduce: (acc) => { acc.eventCluster = true } }
// The range chips: the flagged list adds "Bu akşam". With the flag off this IS MAP_EVENT_RANGES.
const EVENT_RANGES = EVENTS_SOCIAL ? MAP_EVENT_RANGES_SOCIAL : MAP_EVENT_RANGES
// A restored / pushed range that the list no longer has falls back to the default.
const pickEventRange = k => (!EVENTS_SOCIAL || EVENT_RANGES.some(r => r.key === k) || (MAP_NOW && k === NOW_RANGE_KEY) ? k : DEFAULT_EVENT_RANGE)

// Region -> Google zoom level. The (width / 256) term is not optional: without it the
// zoom is only right on a 256pt-wide viewport and every cluster radius drifts with
// screen size.
function regionToZoom(region, width) {
  return Math.round(Math.log2((360 * (width / 256)) / region.longitudeDelta))
}

function regionToBBox(region) {
  return [
    region.longitude - region.longitudeDelta / 2,
    region.latitude  - region.latitudeDelta  / 2,
    region.longitude + region.longitudeDelta / 2,
    region.latitude  + region.latitudeDelta  / 2,
  ]
}

// Android renders a custom-child Marker from a snapshot taken on first layout. With
// tracksViewChanges false from the very first frame that snapshot can be empty, and the
// bubble ships blank; leaving it true forever re-snapshots on every frame and stutters
// the map. Track briefly, then stop. Module-level so it never remounts with the parent.
function ClusterMarker({ cluster, drawAt, onPress }) {
  const [tracks, setTracks] = useState(true)
  const count = cluster.properties.point_count

  useEffect(() => {
    const id = setTimeout(() => setTracks(false), 300)
    return () => clearTimeout(id)
  }, [count])

  const [lng, lat] = cluster.geometry.coordinates
  const size = count < 10 ? 38 : count < 100 ? 46 : 54

  return (
    <Marker
      coordinate={drawAt ?? { latitude: lat, longitude: lng }}
      tracksViewChanges={tracks}
      // MAP_NOW: the tap must not reach the map's own onPress (it closes an open venue and the layer behind it).
      onPress={e => { if (MAP_NOW) e?.stopPropagation?.(); onPress(cluster, e) }}
      anchor={{ x: 0.5, y: 0.5 }}
      {...markerFlowProps()}
    >
      <CountBubble count={count} size={size} fontSize={14} style={cl.bubble} textStyle={cl.count} />
    </Marker>
  )
}

// ─── Filter chips ─────────────────────────────────────────────────────────────
//
// The chips RENDER buildMapSources()'s output; they do not decide it. A dark module has
// no source, so it can draw no chip and contribute no pin — there is no chip-level gate
// to keep in sync with the pin-level one, because there is only one gate.
//
// Every chip carries a dot in its pin's colour so the legend and the map read as one
// thing. Counts are shown because "Kültürel Miras 38" is the single most useful fact on
// this screen for someone deciding where to look.

function Chip({ label, count, color, colorBg, active, icon, ionicon, onPress }) {
  return (
    <TouchableOpacity
      style={[REDESIGN ? rc.chip : ch.chip, active && { backgroundColor: colorBg, borderColor: color }]}
      onPress={onPress}
      activeOpacity={0.8}
      accessibilityRole="button"
      accessibilityState={{ selected: !!active }}
    >
      {ionicon
        ? <Ionicons name={ionicon} size={14} color={active ? color : colors.textSecondary} />
        : icon
        ? <Feather name={icon} size={13} color={active ? color : colors.textSecondary} />
        : color ? <View style={[ch.dot, { backgroundColor: color }]} /> : null}
      <Text style={[REDESIGN ? rc.label : ch.label, active && { color }]} numberOfLines={1}>{label}</Text>
      {count != null && (
        <Text style={[ch.count, active && { color }]}>{count}</Text>
      )}
    </TouchableOpacity>
  )
}

function ChipRow({ sources, selectedKeys, onSetKeys, onToggleKey, servicesOn, onServices, openNow, canOpenNow, onOpenNow, officialOnly, canOfficial, onOfficial, showRoutes, routesMode, onRoutes, showEvents, eventsMode, eventsOn, eventsCount, onEvents, showHotels, hotelsMode, onHotels, lang }) {
  const layerMode = routesMode || eventsMode || hotelsMode
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={ch.bar}
      contentContainerStyle={ch.barContent}
    >
      {/* The pin sources as ONE multi-select dropdown (chip rows → dropdowns): colour dot
          and pin count per source, "Tümü" first. Routes and Open now stay chips — a mode
          and a toggle, not a choice from a list (Berke, 2026-09-28). */}
      <FilterDropdown
        label={t('ddCategory', lang)}
        lang={lang}
        multi
        options={sources.map(src => ({ value: src.key, label: t(src.labelKey, lang), count: src.pins.length, color: src.color }))}
        values={layerMode ? [] : [...selectedKeys]}
        onChange={onSetKeys}
      />
      {/* Plajlar: a quick toggle of the explore:beach source, on the same selectedKeys as the dropdown. */}
      {!layerMode && sources.some(src => src.key === 'explore:beach') && (
        <Chip
          label={t('blFilterBeaches', lang)}
          ionicon={CATEGORY_ICON_PIN.beach.icon}
          active={selectedKeys.has('explore:beach')}
          color={GROUP_META.nature.colorToken.text}
          colorBg={GROUP_META.nature.colorToken.bg}
          onPress={() => onToggleKey('explore:beach')}
        />
      )}
      {/* Before Rotalar: the row scrolls, and the chip must be visible without a swipe (Berke, 2026-11-01).
          Services follow it so Müze & Ören Yeri stays on screen at 360dp in Turkish. */}
      {canOfficial && (
        <Chip
          label={t('ovFilter', lang)}
          ionicon={GROUP_META.heritage.icon}
          active={!layerMode && officialOnly}
          color={GROUP_META.heritage.colorToken.text}
          colorBg={GROUP_META.heritage.colorToken.bg}
          onPress={onOfficial}
        />
      )}
      {/* Services start OFF on the map (DEFAULT_OFF_KEYS, Berke 2026-11-08): this chip adds them. */}
      {!layerMode && sources.some(src => src.key === 'explore:services') && (
        <Chip
          label={t(GROUP_META.services.labelKey, lang)}
          ionicon={ICON_PIN.services.icon}
          active={servicesOn}
          color={GROUP_META.services.colorToken.text}
          colorBg={GROUP_META.services.colorToken.bg}
          onPress={onServices}
        />
      )}
      {/* Events: a MODE like routes — venue markers replace the pins (2026-11-07). Before Yürüyüş:
          this week's events are the freshest thing on the map. Under EVENTS_SOCIAL a LAYER instead: on top
          of the normal map, nothing hides (eventsMode here is the mode flag; eventsOn the chip state). */}
      {showEvents && (
        <Chip
          label={t('menuEvents', lang)}
          ionicon="calendar"
          count={eventsCount}
          active={eventsOn}
          color={EVENT_INK}
          colorBg="#F1EAFB"
          onPress={onEvents}
        />
      )}
      {/* KITOB hotels: their own layer, a mode like events (Berke 2026-11-07). */}
      {showHotels && (
        <Chip
          label={t('accomTabHotels', lang)}
          ionicon="bed"
          active={hotelsMode}
          color={HOTEL_INK}
          colorBg="#FBF0E0"
          onPress={onHotels}
        />
      )}
      {/* A MODE, not a filter: routes replace the pins while it is on, and any other chip
          leaves it. Numbered stops under a layer of clustered pins would be unreadable. */}
      {showRoutes && (
        <Chip
          label={t('routesChip', lang)}
          ionicon="walk"
          active={routesMode}
          color={ROUTE_COLOR}
          colorBg="#E0F2F1"
          onPress={onRoutes}
        />
      )}
      {/* Hidden while no pin can answer (no hours anywhere) — see openNowApplicable(). */}
      {canOpenNow && (
        <Chip
          label={t('openNow', lang)}
          icon="clock"
          active={!layerMode && openNow}
          color={colors.success}
          colorBg={colors.successLight}
          onPress={onOpenNow}
        />
      )}
    </ScrollView>
  )
}

// Four pin kinds, four row shapes. A pet hotel pin carries a CONFIG entry
// (constants/petPartners.js), not a places row: its photo is a bundled asset rather than a
// URL, it has no `category`, and its region is `district`. Read as a place, it would render
// a broken image, an undefined badge and a blank subtitle.
function pinCardContent(pin, lang) {
  const row = pin.row
  if (pin.kind === 'health') return {
    image: row.logo_url ? { uri: row.logo_url } : null,
    title: row.name,
    badge: t(row.type, lang),
    sub:   row.address,
  }
  if (pin.kind === 'pethotel') return {
    // The 192x192 card thumb, not a 900 px gallery frame, for a 56pt box.
    image: partnerAsset(row.thumb) || null,
    title: row.name,
    badge: t('petHotelDogBoarding', lang),
    sub:   REGION_LABEL_KEY[row.district] ? t(REGION_LABEL_KEY[row.district], lang) : null,
  }
  if (pin.kind === 'eatery') {
    // Partner data (eatery_partners), never a Google place name. The logo is drawn by EateryLogo.
    const open = eateryOpenStatus(row, lang)
    return {
      image: null,
      title: row.name,
      badge: t('menuEatery', lang),
      sub:   [t(EATERY_CATEGORY_KEY[row.category] || 'eateryCatRestaurant', lang),
              REGION_LABEL_KEY[row.region] ? t(REGION_LABEL_KEY[row.region], lang) : null].filter(Boolean).join(' · '),
      open,
      placeholder: !!row.placeholder,
      unpublished: row.is_active === false,
    }
  }
  const photo = row.cover_image_url || row.photos?.[0]
  // EEMD, as on the place page: the closed badge, or the fee for an open site (fee only — a
  // seasonal schedule needs the page's "check the official page" context).
  const ov = officialVisitView(row.official_visit)
  return {
    visit: ov?.closed ? { closed: true, text: t('ovClosed', lang) }
      : ov?.fee ? { closed: false, text: officialFeeText(ov.fee, k => t(k, lang)) }
      : null,
    image: photo ? { uri: photo } : null,
    title: placeName(row, lang),
    // The badge speaks the Kategori filter's vocabulary — the GROUP the pin is filtered by
    // (Kültürel Miras), not the specific category (Dini Mekan), which moves to the subtitle.
    // Health and dog-boarding badges already equal their filter label.
    badge: row.category === 'beach' ? t('blFilterBeaches', lang)
      : GROUP_META[categoryToGroup(row.category)]?.labelKey
      ? t(GROUP_META[categoryToGroup(row.category)].labelKey, lang)
      : (CATEGORY_LABEL_KEY[row.category] ? t(CATEGORY_LABEL_KEY[row.category], lang) : row.category),
    sub:   [row.category !== 'beach' && CATEGORY_LABEL_KEY[row.category] ? t(CATEGORY_LABEL_KEY[row.category], lang) : null,
            REGION_LABEL_KEY[row.region] ? t(REGION_LABEL_KEY[row.region], lang) : row.region]
             .filter(Boolean).join(' · '),
  }
}

function PinCard({ pin, lang, onClose, onViewProfile, bottom }) {
  const isHealth = pin.kind === 'health'
  const row      = pin.row

  const tc = { bg: pin.colorBg, text: pin.color }

  const { image, title, badge, sub, open, visit, placeholder, unpublished } = pinCardContent(pin, lang)
  const isEatery = pin.kind === 'eatery'

  if (REDESIGN) {
    const icon = isHealth ? (TYPE_ION[row.type] || 'medical-outline')
      : pin.kind === 'place' ? (GROUP_META[categoryToGroup(row.category)]?.icon || 'location-outline')
      : 'paw-outline'
    return (
      <View style={[r.card, bottom != null && { bottom }]}>
        <View style={r.cardRow}>
          {isEatery
            ? <EateryLogo partner={row} width={56} height={56} lang={lang} decorative />
            : image
            ? <RemoteImage source={image} style={r.thumb} resizeMode={isHealth ? 'contain' : 'cover'} accessibilityIgnoresInvertColors />
            : <CategoryIcon icon={icon} category={isHealth ? 'health' : 'explore'} size={56} />}
          <View style={{ flex: 1, gap: 2 }}>
            <View style={[r.badge, { backgroundColor: tc.bg }]}>
              <Text style={[r.badgeText, { color: tc.text }]} numberOfLines={1}>{badge}</Text>
            </View>
            <Text style={r.name} numberOfLines={2}>{title}</Text>
            {sub ? <Text style={r.sub} numberOfLines={1}>{sub}</Text> : null}
            {open ? <Text style={[r.sub, open.tone === 'ok' ? r.subOk : open.tone === 'warn' ? r.subWarn : null]} numberOfLines={2}>{open.text}</Text> : null}
            {visit?.closed ? (
              <View style={r.closed}>
                <Ionicons name="lock-closed" size={12} color={colors.dangerInk} />
                <Text style={r.closedText} numberOfLines={1}>{visit.text}</Text>
              </View>
            ) : visit ? (
              <View style={r.fee}>
                <Ionicons name="ticket-outline" size={14} color={colors.textSecondary} />
                <Text style={r.sub} numberOfLines={1}>{visit.text}</Text>
              </View>
            ) : null}
          </View>
          <IconButton icon="close" onPress={onClose} accessibilityLabel={t('uiClose', lang)} color={colors.textSecondary} style={r.close} />
        </View>
        {placeholder ? <PlaceholderTag lang={lang} /> : null}
        {unpublished ? <PlaceholderTag lang={lang} labelKey="eateryUnpublishedTag" /> : null}
        <Button title={t('viewProfile', lang)} onPress={onViewProfile} fullWidth />
      </View>
    )
  }

  return (
    <View style={s.card}>
      <View style={s.cardRow}>
        {isEatery
          ? <EateryLogo partner={row} width={52} height={52} lang={lang} decorative />
          : image
          ? <Image source={image} style={s.thumb} resizeMode={isHealth ? 'contain' : 'cover'} />
          : <View style={[s.thumb, s.thumbFallback, { backgroundColor: tc.bg }]}>
              <Text style={{ fontSize: 20 }}>{isHealth ? (TYPE_EMOJI[row.type] || '🏥') : '📍'}</Text>
            </View>
        }
        <View style={{ flex: 1 }}>
          <View style={[s.typeBadge, { backgroundColor: tc.bg }]}>
            <Text style={[s.typeBadgeText, { color: tc.text }]}>{badge}</Text>
          </View>
          <Text style={s.name} numberOfLines={1}>{title}</Text>
          {sub ? <Text style={s.sub} numberOfLines={1}>{sub}</Text> : null}
          {open ? <Text style={s.sub} numberOfLines={1}>{open.text}</Text> : null}
          {visit ? <Text style={[s.sub, visit.closed && { color: colors.dangerInk }]} numberOfLines={1}>{visit.text}</Text> : null}
        </View>
        <TouchableOpacity onPress={onClose} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }} accessibilityRole="button" accessibilityLabel={t('uiClose', lang)} >
          <Ionicons name="close-circle" size={22} color={colors.textSecondary} />
        </TouchableOpacity>
      </View>
      {placeholder ? <PlaceholderTag lang={lang} style={{ marginTop: 8 }} /> : null}
      {unpublished ? <PlaceholderTag lang={lang} labelKey="eateryUnpublishedTag" style={{ marginTop: 8 }} /> : null}
      <TouchableOpacity style={s.viewBtn} onPress={onViewProfile} activeOpacity={0.85}>
        <Text style={s.viewBtnText}>{t('viewProfile', lang)}</Text>
        <Ionicons name="chevron-forward" size={14} color="#fff" />
      </TouchableOpacity>
    </View>
  )
}

// AccountRequiredSheet message for a guest's medal. A `…Key =` literal so the i18n coverage
// scan sees it (a function-call argument is invisible to it).
const medalGateKey = 'medalGuestGate'

const drawnAt = c => c.drawAt ?? { latitude: c.geometry.coordinates[1], longitude: c.geometry.coordinates[0] }
const LABEL_SCALE = Platform.OS === 'android' ? liveLabelScale(PixelRatio.get()) : 1

export default function ExploreMapScreen({
  facilities,
  dutyFacilityId,
  userLocation,
  isAdmin = false,
  lang = 'en',
  onSelectFacility,
  onSelectUnclaimed,
  onSelectPlace,
  // Opens PetHotelPartnerScreen. A pet hotel pin exists only while PET_HOTEL_LIVE is true
  // (constants/mapSources.js), and App.js's route re-checks the flag.
  onSelectPetHotel,
  // Opens EateryPartnerScreen (App.js). An eatery pin exists only while EATERY is true; App.js re-checks it.
  onSelectEatery,
  // ─── THE DIRECTORY'S SECOND ENTRANCE ──────────────────────────────────────
  // Until 2026-09-11 the browsable places directory had exactly ONE non-admin entrance:
  // the `explore` tile on Home. This tab showed the same content as a map and offered no
  // way to reach the list — so hiding that tile would have stranded the 2-level taxonomy,
  // the ownership guards, the claimed listings and the featured tier for every user.
  //
  // This is that second entrance, and it has to ship and be checked on device BEFORE the
  // tile is hidden. Optional so the screen still renders if a caller does not pass it.
  onShowList,
  // Keşfet → "Son Check-in'ler" (CHECKINS): a third segment, opening CheckinFeedScreen. Undefined = no segment.
  onShowCheckins,
  onOpenDraw,                  // CHECKIN_DRAW (App): the weekly draw card and pill; undefined = none
  // Route medals (ROUTE_MEDALS_LIVE): who is walking, and the guest sign-in gate.
  session = null,
  onRequireAccount,
  onGoingAdded,                // EVENTS_SOCIAL: App asks for push permission after a first "Gidiyorum" (askPushAfterGoing)
  // Opens EventDetailScreen (App.js openEventFromMap). Events mode exists only when it is passed.
  onSelectEvent,
  // Opens Oteller pre-searched to one hotel (its card + booking button). Hotels layer exists only when passed.
  onOpenHotel,
  initialEventsMode = false,
  initialEventRange = null,    // the weekend push opens events on 'weekend'   // the Explore landing's "Bu hafta" opens straight into events
  initialRoutesMode = false,   // Home's "Yürüyüş Rotaları" tile (redesign) opens straight into routes
  underTabBar = false,         // Keşfet tab (redesign): the floating tab bar covers the bottom of the map
  dutyWindows = null,          // today's duty windows by facility id (App, dutyWindowsFor): on duty = open
  adult = false,               // MAP_NOW: a signed-in 18+ viewer (App, viewerIsAdult): nightlife may be live for them only
}) {
  const { width, height, fontScale } = useWindowDimensions()
  // Under the floating tab bar the map is full height; every bottom-anchored surface sits
  // this far up instead (the bar's footprint), and the map's own padding keeps the Google
  // logo and legal link visible above it (Maps terms: they may not be covered).
  const tabFoot = useTabBarFootprint()
  const mapBottom = underTabBar ? tabFoot : 0
  // The map provider's logo (bottom-left) and the OSM credit (bottom-right) sit just above mapBottom and may not be
  // covered: every card, panel and pill starts above them. Apple's map has its "Legal" link under the credit.
  const LOGO_CLEAR = Platform.OS === 'ios' && !GOOGLE_LAYER ? 56 : 36
  const panelBottom = mapBottom + LOGO_CLEAR
  const panelMax = share => Math.round(height * share) - (LOGO_CLEAR - 12)   // raised from 12: the top edge stays where it was
  // Harita / Liste / Check-in'ler: the chip-row cap (large system text grows the labels at most
  // 1.2×, not at all below 350dp). Measured 2026-10-02 at 320dp, 1.0×: tr 277, ru 274, ar 275
  // (Noto Naskh Arabic UI Bold, HarfBuzz-shaped) of 320; uncapped 1.3× left tr/ru 3–6dp spare.
  const segCap = width < 350 ? CHIP_CAP_NARROW : CHIP_CAP
  const mapRef = useRef(null)
  // Consumed once per mount. Pending ids resolve in effects below, once routes/pins exist.
  const [snap] = useState(() => { const v = returnSnapshot; returnSnapshot = null; return v })
  const pendingRouteId = useRef(snap?.routeId ?? null)
  const pendingPinId   = useRef(snap?.pinId ?? null)
  const panelScrollY   = useRef(snap?.panelScrollY ?? 0)
  const pendingWalk    = useRef(snap?.walkNext ?? null)

  const [places, setPlaces]   = useState([])
  const [eateryRows, setEateryRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [selected, setSelected] = useState(null)
  // Empty set = "All". See selectedPins(): All is the UNION OF VISIBLE SOURCES, never a
  // bypass of the gate — the default path is the one nearly every user takes, so it is
  // the path that most needs the gate on it.
  const [selectedKeys, setSelectedKeys] = useState(() => new Set(snap?.selectedKeys ?? []))
  const [openNow, setOpenNow] = useState(snap?.openNow ?? false)
  const [officialOnly, setOfficialOnly] = useState(snap?.officialOnly ?? false)
  const [servicesOn, setServicesOn] = useState(snap?.servicesOn ?? false)   // DEFAULT_OFF_KEYS chip

  const review   = EXPLORE_REVIEW && isAdmin
  const routesOn = routesLayerVisible({ routesLive: EXPLORE_ROUTES_LIVE, review: EXPLORE_REVIEW, isAdmin })
  const [routeRows, setRouteRows]         = useState([])
  const [legRows, setLegRows]             = useState([])
  const [routesError, setRoutesError]     = useState(false)
  const [routesMode, setRoutesMode]       = useState(snap?.routesMode ?? initialRoutesMode)
  const [eventsMode, setEventsMode]       = useState(snap?.eventsMode ?? initialEventsMode)
  const [eventRange, setEventRange]       = useState(() => pickEventRange(snap?.eventRange ?? initialEventRange ?? DEFAULT_EVENT_RANGE))
  const [eventVenue, setEventVenue]       = useState(null)
  // MAP_NOW: set when a live-pin tap opened the layer on Şimdi ({ range } = the range to return to). Any other way out clears it
  // (an 'exit' also puts the saved range back); a deliberate choice in the layer clears it and the layer stays on.
  const nowEntry = useRef(null)
  const dropNowEntry = useCallback(action => {
    const r = nowEntryStep(nowEntry.current, action)
    nowEntry.current = r.entry
    if (MAP_NOW && r.restore != null) setEventRange(r.restore)
  }, [])
  const [eventFree, setEventFree]         = useState(snap?.eventFree ?? false)   // EVENTS_FIND: only events with a recorded price of 0
  const eventsNow = useEventsNow(EVENTS_FIND)   // EVENTS_FIND: one clock for pins, strip and chip counts
  const [eventSheet, setEventSheet]       = useState(null)   // EVENTS_SOCIAL: the event row in the pin sheet
  // The layer's own exit. MAP_NOW: a live-pin entry gives the saved range back with it; leaving the layer never moves the camera.
  const leaveEventsLayer = useCallback(() => {
    setEventsMode(false); setEventVenue(null); setEventSheet(null)
    if (MAP_NOW) dropNowEntry('exit')
  }, [dropNowEntry])
  // eventsMode is the one on/off state. The old path reads it as a MODE (it hides the pins); under
  // EVENTS_SOCIAL it is the overlay LAYER (nothing hides). Everything below branches on these two.
  const eventsAsMode = !EVENTS_SOCIAL && eventsMode
  const eventsLayer  = EVENTS_SOCIAL && eventsMode
  const [loadedEventRows, setEventRows]   = useState([])
  // ADA Preview only: the sample live event for the Şimdi tap test joins the loaded rows in memory (utils/sampleLiveEvent.js).
  const sampleOn = useSampleLive()
  const [samplePartners, setSamplePartners] = useState([])
  const eventRows = useMemo(() => (SAMPLE_ENABLED ? withSample(loadedEventRows, sampleOn, samplePartners) : loadedEventRows),
    [loadedEventRows, sampleOn, samplePartners])
  const [eventsLoading, setEventsLoading] = useState(!!onSelectEvent)   // true until the first read returns, so the strip shows a spinner, not "no events"
  const [eventsError, setEventsError] = useState(false)   // the read failed: the strip shows "couldn't load" + retry, never "no events"
  const [eventsReload, setEventsReload] = useState(0)
  const [hotelsMode, setHotelsMode]       = useState(snap?.hotelsMode ?? false)
  const [hotelRows, setHotelRows]         = useState([])
  const [hotel, setHotel]                 = useState(null)
  const [nearOpen, setNearOpen]           = useState(false)
  const [myFix, setMyFix]                 = useState(null)   // locate-me's fix, when App.js has no location
  const [selectedRoute, setSelectedRoute] = useState(null)
  // Walk mode ("Başla"): null, or { next, armed } — see walkAdvance() in constants/walkingRoutes.
  const [walk, setWalk] = useState(null)
  const { pos: walkPos, status: walkStatus, simulate: simulateFix } = useWalkPosition(!!walk && !!selectedRoute)

  // "My location" — gated with the routes layer, so production keeps today's behaviour
  // (dot only when App.js already holds a location) until the flag flips.
  const locateOn = routesOn
  const [locGranted, setLocGranted] = useLocationGranted(locateOn)
  const [locating, setLocating] = useState(false)
  // Follow mode (walk only): the camera tracks and turns with the walker; a pan pauses it.
  const [follow, setFollow] = useState(snap?.follow ?? true)
  const [followReady, setFollowReady] = useState(snap?.walkNext != null)
  const firstFollow = useRef(true)
  const followTimer = useRef(null)
  useEffect(() => () => clearTimeout(followTimer.current), [])
  const walking = !!walk

  // ─── The live leg: my position → the next stop, on OUR map ────────────────────
  // Fetched from the walk-leg Edge Function when a walk starts (first fix) and whenever the
  // next stop changes — never on every GPS fix: ORS allows 2,000 a day for the whole app.
  // A reply that lands after the target moved on is dropped (request counter). No path
  // (offline, quota, too far) → no line; Yol tarifi to Google Maps is still there.
  const [liveLeg, setLiveLeg] = useState(null)          // { toId, coords | null }
  const liveReq = useRef(0)
  const lastPos = useRef(null)
  useEffect(() => { lastPos.current = walkPos }, [walkPos])
  const liveTarget = walk && selectedRoute && walk.next < selectedRoute.stops.length
    ? selectedRoute.stops[walk.next] : null
  const havePos = !!walkPos
  useEffect(() => {
    if (!liveTarget || !havePos) { if (!liveTarget) setLiveLeg(null); return }
    const id = ++liveReq.current
    const from = lastPos.current
    supabase.functions.invoke('walk-leg', {
      body: { from: { lat: from.latitude, lon: from.longitude }, to_place_id: liveTarget.id },
    }).then(({ data }) => {
      if (id !== liveReq.current) return
      setLiveLeg({
        toId: liveTarget.id,
        coords: Array.isArray(data?.path) ? data.path.map(([lng, lat]) => ({ latitude: lat, longitude: lng })) : null,
      })
    }).catch(() => { if (id === liveReq.current) setLiveLeg({ toId: liveTarget.id, coords: null }) })
  }, [liveTarget?.id, havePos])
  const heading = useHeading(walking && follow && walkStatus === 'granted')
  const medal = useRouteMedal({
    enabled: ROUTE_MEDALS_LIVE, active: walking, route: selectedRoute, pos: walkPos,
    userId: session?.user?.id ?? null, guest: !session || isGuest(session),
  })

  const nearUser = userLocation && inTrncFrame(userLocation.latitude, userLocation.longitude)
  const initialRegion = useMemo(() => snap?.region ?? (
    nearUser
      ? { latitude: userLocation.latitude, longitude: userLocation.longitude,
          latitudeDelta: NEAR_ME_DELTA, longitudeDelta: NEAR_ME_DELTA }
      : TRNC_CENTER
  ), [nearUser, snap])

  const [region, setRegion] = useState(initialRegion)

  // App.js resolves userLocation after this map has usually mounted, and initialRegion is read once:
  // without this the map stayed on the whole-island frame. Only before the user has touched the map.
  const userMoved = useRef(!!snap?.region)
  useEffect(() => {
    if (!nearUser || userMoved.current) return
    userMoved.current = true
    mapRef.current?.animateToRegion({ latitude: userLocation.latitude, longitude: userLocation.longitude,
      latitudeDelta: NEAR_ME_DELTA, longitudeDelta: NEAR_ME_DELTA }, 500)
  }, [nearUser])

  const [googlePins, setGooglePins] = useState([])
  const [googlePlace, setGooglePlace] = useState(null)   // { id } → GooglePlaceSheet
  useEffect(() => {
    if (!GOOGLE_LAYER || !session) return
    let gone = false
    const load = () => loadGooglePins(supabase).then(rows => { if (!gone) setGooglePins(rows) })
    load()
    // A check-in deleted (or added) elsewhere while this map stays mounted: a pin that existed only
    // because of it must go now, not on the next remount.
    const off = onCheckinsChanged(load)
    return () => { gone = true; off() }
  }, [session?.user?.id])

  useEffect(() => {
    let active = true
    ;(async () => {
      // Explicit BROWSE_COLS, imported rather than re-typed. ExploreProfileScreen takes
      // `place` as a PROP and never re-fetches, so a column missing from this select is a
      // column its photo-attribution renderer can never see — it would silently fall back
      // to photo_credits and drop the licence link with nothing on screen to say why.
      //
      // `places` ONLY. beaches and landmarks are frozen legacy mirrors of these same 42
      // rows; querying them too would double every pin.
      let q = supabase.from('places').select(review ? `${BROWSE_COLS}, status` : BROWSE_COLS)
        .in('status', reviewStatuses(review))
      const cats = mapFetchCategories(isAdmin)
      if (cats) q = q.in('category', cats)
      const { data } = await q
      if (!active) return
      const rows = review ? await withSignedPhotos(data || []) : (data || [])
      if (!active) return
      setPlaces(rows)
      setLoading(false)
    })()
    return () => { active = false }
  }, [isAdmin, review])

  // Eatery pins: only the columns the pin and its card need (no menu / contact columns; the partner
  // page loads those itself). A failed read draws no eatery pin and touches nothing else.
  useEffect(() => {
    if (!EATERY) return
    let active = true
    loadEateryPartners('id, slug, name, category, region, lat, lng, logo_path, opening_hours, closed_on')
      .then(({ rows }) => { if (active) setEateryRows(rows) })
      .catch(() => {})
    return () => { active = false }
  }, [])

  // Five rows, fetched only when the layer is on — with EXPLORE_ROUTES_LIVE false and no
  // review mode this effect never queries. is_active is filtered HERE as well as by RLS,
  // because RLS opens inactive routes to admins and an admin in production is a user.
  useEffect(() => {
    if (!routesOn) return
    let active = true
    ;(async () => {
      let q = supabase.from('walking_routes')
        .select('id, region, name_i18n, sort_order, is_active, walking_route_stops(position, place_id)')
      if (!review) q = q.eq('is_active', true)
      // Real walking paths (walking_legs, 20261049). RLS shows a leg only while both of its
      // places are visible, so pending stops keep theirs dark. A failed read is not an error
      // state: every leg simply falls back to its straight connector.
      const [{ data, error }, legsRes] = await Promise.all([
        q,
        supabase.from('walking_legs').select('from_place_id, to_place_id, path, metres'),
      ])
      if (!active) return
      setRoutesError(!!error)
      setRouteRows(error ? [] : (data || []))
      setLegRows(legsRes.error ? [] : (legsRes.data || []))
    })()
    return () => { active = false }
  }, [routesOn, review])

  // Stops resolve against the places this screen ALREADY loaded — RLS- and status-filtered —
  // so a stop that is not live is skipped and the rest renumbered (resolveRoutes).
  const routes = useMemo(
    () => resolveRoutes(routeRows, new Map(places.map(p => [p.id, p])), {
      review, legsByPair: new Map(legRows.map(l => [legKey(l.from_place_id, l.to_place_id), l])),
    }),
    [routeRows, places, review, legRows]
  )
  const showRoutesChip = routesOn && (routeRows.length > 0 || routesError)

  // Events: same columns as EventsScreen's list (EventDetailScreen gets the row it expects), listed
  // events only. A failed read draws no chip; the rest of the map is untouched.
  useEffect(() => {
    if (!onSelectEvent) return
    let active = true
    supabase.from('events')
      .select(`id, title, description, images, start_date, end_date, location, location_url, organizer_name, category, ticket_url, latitude, longitude, price_from, price_text${MAP_NOW ? ', source, last_seen_at, is_nightlife' : ''}`)
      .eq('status', 'approved')
      .or(maybeListedFilter(new Date()))
      .not('latitude', 'is', null)
      .order('start_date', { ascending: true })
      .then(({ data, error }) => {
        if (!active) return
        if (error) setEventsError(true)
        else { setEventRows((data ?? []).map(withReadableTitle)); setEventsError(false) }
        setEventsLoading(false)
      }, () => {
        if (!active) return
        setEventsError(true)
        setEventsLoading(false)
      })
    return () => { active = false }
  }, [!!onSelectEvent, eventsReload])
  const retryEvents = useCallback(() => {
    setEventsError(false)
    setEventsLoading(true)
    setEventsReload(n => n + 1)
  }, [])
  // The minute tick moves eventsNow only: what is derived from it keeps its previous reference while it holds the same things, so
  // the pins, the strip and the chips are not redrawn for a tick that changed nothing (useStable).
  const eventCounts = useStable(useMemo(() => {
    const now = EVENTS_FIND ? eventsNow : new Date()
    return eventRangeCounts(eventRows, EVENT_RANGES, now, EVENTS_FIND)
  }, [eventRows, eventsNow]), sameJson)
  // The counts on the chips follow Ücretsiz, the same way the list's counts do.
  const freeEventCounts = useStable(useMemo(() => {
    const now = EVENTS_FIND ? eventsNow : new Date()
    return eventRangeCounts(eventRows, EVENT_RANGES, now, EVENTS_FIND, isFreeEvent)
  }, [eventRows, eventsNow]), sameJson)
  // MAP_NOW: the range list never sees 'now' (it has no date window); a selected Şimdi reads the live set instead.
  const listRange = MAP_NOW && eventRange === NOW_RANGE_KEY ? DEFAULT_EVENT_RANGE : eventRange
  const inRangeEvents = useStable(useMemo(() => eventsInRange(eventRows, listRange, EVENTS_FIND ? eventsNow : new Date(), EVENTS_FIND), [eventRows, listRange, eventsNow]))
  // MAP_NOW: ONE calculation for the live pins, the Şimdi chip, the strip's cards and the top Etkinlikler chip. It reads the loaded rows
  // (never a search or range result: the off-feed rule needs them all) and keeps its previous result while nothing in it changed.
  const freeTest = EVENTS_FIND ? isFreeEvent : undefined   // MAP_NOW needs EVENTS_FIND, so Ücretsiz is always the 1A test here
  const mapNow = useStable(useMemo(
    () => (MAP_NOW ? composeMapNow({ rows: eventRows, now: eventsNow, adult, range: eventRange, rangeEvents: inRangeEvents, free: eventFree, isFree: freeTest, layer: eventsLayer, fallback: DEFAULT_EVENT_RANGE }) : null),
    [eventRows, eventsNow, adult, eventRange, inRangeEvents, eventFree, eventsLayer]), sameCompose)
  const effRange = MAP_NOW ? mapNow.range : eventRange
  const rangedEvents = useMemo(() => (MAP_NOW ? mapNow.ranged : EVENTS_FIND && eventFree ? inRangeEvents.filter(isFreeEvent) : inRangeEvents), [inRangeEvents, eventFree, mapNow])
  const freeAvail = useMemo(() => (MAP_NOW ? mapNow.freeAvail : EVENTS_FIND && inRangeEvents.some(isFreeEvent)), [inRangeEvents, mapNow])
  const eventVenues  = useMemo(() => (MAP_NOW ? mapNow.pinVenues : venueGroups(rangedEvents)), [rangedEvents, mapNow])
  // The camera frames the range's own venues, never the live extras outside it.
  const fitVenues = MAP_NOW ? mapNow.rangedVenues : eventVenues
  // EVENTS_FIND: when the selected venue's last event has ended, the selection goes with it.
  useEffect(() => {
    if (EVENTS_FIND && eventVenue && liveVenueKey(eventVenue, eventVenues) == null) {
      // MAP_NOW: the venue a live-pin tap opened running out = closing it: layer off, saved range back, camera still.
      // An event sheet the person is reading stays open.
      if (MAP_NOW && nowEntry.current) { setEventsMode(false); dropNowEntry('exit') }
      setEventVenue(null)
    }
  }, [eventVenue, eventVenues, dropNowEntry])
  // MAP_NOW: an open nightlife sheet closes when the viewer stops being an adult.
  useEffect(() => { if (MAP_NOW) setEventSheet(cur => sheetAfterAdultChange(cur, adult)) }, [adult])
  // MAP_NOW: a selected Şimdi with nothing live any more is dropped for good (effRange already shows the default meanwhile).
  useEffect(() => {
    if (MAP_NOW && eventRange === NOW_RANGE_KEY && !eventsLoading && mapNow.live.length === 0) setEventRange(r => fallbackRange(r, DEFAULT_EVENT_RANGE))
  }, [eventRange, eventsLoading, mapNow])
  // A selected venue's cards lead with what is on now there, else its next event (MAP_NOW).
  const venueStrip = useStable(useMemo(
    () => (MAP_NOW && eventVenue ? venueCards({ rows: eventRows, venueKey: eventVenue, now: eventsNow, adult, ranged: mapNow.ranged, free: eventFree, isFree: freeTest }) : null),
    [eventVenue, eventRows, eventsNow, adult, mapNow, eventFree]), sameCards)
  const stripEvents  = useStable(useMemo(
    () => (venueStrip ? venueStrip.map(c => c.event) : eventVenue ? eventVenues.find(v => v.key === eventVenue)?.events ?? [] : rangedEvents),
    [venueStrip, eventVenue, eventVenues, rangedEvents]))
  const stripTagMap = useStable(useMemo(() => (MAP_NOW ? stripTags({ cards: venueStrip, liveIds: mapNow.liveIds, range: effRange }) : null), [venueStrip, mapNow, effRange]), sameJson)
  // The range chips: Şimdi first while anything is live, with its number (the number follows Ücretsiz like the others).
  const stripRanges = useMemo(() => (MAP_NOW && mapNow.chip.show ? [NOW_RANGE, ...EVENT_RANGES] : EVENT_RANGES), [mapNow])
  const rangeCounts = useMemo(() => (MAP_NOW ? { ...eventCounts, [NOW_RANGE_KEY]: mapNow.chip.all } : eventCounts), [eventCounts, mapNow])
  const freeRangeCounts = useMemo(() => (MAP_NOW ? { ...freeEventCounts, [NOW_RANGE_KEY]: mapNow.chip.free } : freeEventCounts), [freeEventCounts, mapNow])

  // Restore, NOT open: openRoute() would fitTo and fight the restored camera.
  useEffect(() => {
    const id = pendingRouteId.current
    if (!id || routes.length === 0) return
    pendingRouteId.current = null
    const r = routes.find(x => x.id === id)
    if (!r) return
    setSelectedRoute(r)
    if (pendingWalk.current != null) setWalk(walkStep(r.stops, pendingWalk.current, null))
    pendingWalk.current = null
  }, [routes])

  // Auto-advance on every fix. Functional update: the fix may land between renders.
  useEffect(() => {
    if (!walkPos || !selectedRoute) return
    setWalk(w => (w ? walkAdvance(selectedRoute.stops, w, walkPos) : w))
  }, [walkPos, selectedRoute])

  // Follow: centre on each fix and turn to the compass. Waits `followReady` (1.5 s after Başla)
  // so the route overview is seen first. Zoom is set only on the first move after (re)engaging,
  // so a pinch while following is kept. Only center/heading otherwise — a partial camera.
  useEffect(() => {
    if (!walking || !follow || !followReady || !walkPos) return
    const cam = { center: { latitude: walkPos.latitude, longitude: walkPos.longitude }, pitch: 0 }
    if (heading != null) cam.heading = heading
    if (firstFollow.current) { cam.zoom = FOLLOW_ZOOM; cam.altitude = FOLLOW_ALTITUDE; firstFollow.current = false }
    mapRef.current?.animateCamera(cam, { duration: 600 })
  }, [walking, follow, followReady, walkPos, heading])

  const recenter = useCallback(() => { firstFollow.current = true; setFollow(true); setFollowReady(true) }, [])

  const locateMe = useCallback(async () => {
    if (walking) { recenter(); return }
    if (locating) return
    setLocating(true)
    try {
      let status, canAskAgain, justAsked = false
      if (REDESIGN) {
        // The explanation first. "Şimdi değil" (OS can still ask) is no reason to point at Settings.
        const r = await requestWithPrimer('location')
        ;({ status, canAskAgain } = r)
        justAsked = r.asked || canAskAgain
      } else {
        ;({ status, canAskAgain } = await Location.getForegroundPermissionsAsync())
        if (status !== 'granted' && canAskAgain) {
          justAsked = true
          ;({ status } = await Location.requestForegroundPermissionsAsync())
        }
      }
      if (status !== 'granted') {
        // Only point at Settings when the OS will no longer ask — never right after a "No".
        if (!justAsked) Alert.alert(t('locationOffTitle', lang), t('locationOffBody', lang), [
          { text: t('cancel', lang), style: 'cancel' },
          { text: t('openSettings', lang), onPress: () => Linking.openSettings().catch(() => {}) },
        ])
        return
      }
      setLocGranted(true)
      const loc = (await Location.getLastKnownPositionAsync({ maxAge: 60000 }))
        ?? (await askedFix(Location.Accuracy.Balanced))
      if (loc) setMyFix({ latitude: loc.coords.latitude, longitude: loc.coords.longitude })
      if (loc) mapRef.current?.animateCamera(
        { center: { latitude: loc.coords.latitude, longitude: loc.coords.longitude }, zoom: 16, altitude: 1500 },
        { duration: 600 })
    } catch { /* no fix: the dot, if any, is still the answer */ } finally {
      setLocating(false)
    }
  }, [walking, recenter, locating, lang, setLocGranted])

  const endWalk  = useCallback(() => {
    setWalk(null)
    clearTimeout(followTimer.current)
    mapRef.current?.animateCamera({ heading: 0, pitch: 0 }, { duration: 400 })   // north-up again
  }, [])
  const stepWalk = useCallback(d => setWalk(w => w && walkStep(selectedRoute.stops, w.next + d, walkPos)),
    [selectedRoute, walkPos])

  const fitTo = useCallback((coords, bottomShare, top = 110) => {
    if (!coords.length) return
    mapRef.current?.fitToCoordinates(coords, {
      edgePadding: { top, right: 40, bottom: Math.round(height * bottomShare), left: 40 },
      animated: true,
    })
  }, [height])

  const enterRoutes = useCallback(() => {
    setHotelsMode(false)
    setHotel(null)
    setNearOpen(false)
    setEventsMode(false)
    setEventVenue(null)
    if (MAP_NOW) dropNowEntry('exit')
    setSelected(null)
    setSelectedRoute(null)
    setRoutesMode(true)
    fitTo(routes.flatMap(fitRoute), 0.3)
  }, [routes, fitTo, dropNowEntry])
  const enterEvents = useCallback(() => {
    setSelected(null)
    setRoutesMode(false)
    setSelectedRoute(null)
    setWalk(null)
    setEventVenue(null)
    setHotelsMode(false)
    setHotel(null)
    setNearOpen(false)
    setEventsMode(true)
  }, [])
  const enterHotels = useCallback(() => {
    setSelected(null)
    setRoutesMode(false)
    setSelectedRoute(null)
    setWalk(null)
    setEventsMode(false)
    setEventVenue(null)
    if (MAP_NOW) dropNowEntry('exit')
    setNearOpen(false)
    setHotelsMode(true)
  }, [dropNowEntry])
  // Frame the window's venues on entry and on every window change — not on a return from an event
  // page (the restored camera wins). One venue: a street-level view, not fitToCoordinates' max zoom.
  const skipEventFit = useRef(!!snap?.eventsMode)
  const fitPrev = useRef(null)
  useEffect(() => {
    if (!eventsMode) { fitPrev.current = null; return }
    if (EVENTS_FIND) {
      // The clock's minute tick can remove a venue: that must not pull the camera away from where the user is looking.
      const cur = { eventRange, eventFree, rows: eventRows }
      // MAP_NOW: the fall-back from a Şimdi that ran out (also after a return from an event page) moves nothing.
      const quiet = MAP_NOW && fellBackFromNow(fitPrev.current, cur, mapNow.live.length)
      const go = shouldReframe(fitPrev.current, cur) && !quiet
      fitPrev.current = cur
      if (quiet) skipEventFit.current = false
      if (!go) return
    }
    if (skipEventFit.current) { if (fitVenues.length) skipEventFit.current = false; return }
    const pts = fitVenues.map(v => ({ latitude: v.latitude, longitude: v.longitude }))
    if (pts.length === 1) {
      mapRef.current?.animateToRegion({ ...pts[0], latitudeDelta: 0.05, longitudeDelta: 0.05 }, 400)
    } else fitTo(pts, 0.35, MAP_NOW && eventRange === NOW_RANGE_KEY ? 190 : undefined)   // room for the "Şimdi" label under the view switch
  }, EVENTS_FIND ? [eventsMode, eventRange, eventFree, eventRows, fitVenues.length] : [eventsMode, eventRange, fitVenues.length])
  // Under EVENTS_SOCIAL the events layer survives every filter and chip (they all come through here); only its own chip,
  // Routes and Hotels turn it off.
  const leaveRoutes = useCallback(() => { setRoutesMode(false); setSelectedRoute(null); setWalk(null); if (!EVENTS_SOCIAL) { setEventsMode(false); setEventVenue(null) } setHotelsMode(false); setHotel(null) }, [])
  // MAP_NOW: a live pin with several events opens the layer on Şimdi; closing that venue (X, back, a tap on the empty map) or the layer
  // returns the map to how it was before the tap (layer off, saved range).
  const clearEventVenue = useCallback(() => { if (MAP_NOW && nowEntry.current) leaveEventsLayer(); else setEventVenue(null) }, [leaveEventsLayer])
  const pickEventRangeChip = useCallback(k => { dropNowEntry('choose'); setEventVenue(null); setEventRange(k) }, [dropNowEntry])
  const pickFreeChip = useCallback(() => { dropNowEntry('choose'); setEventVenue(null); setEventFree(f => !f) }, [dropNowEntry])
  const tapEmptyMap = useCallback(() => { setSelected(null); if (MAP_NOW && nowEntry.current && eventVenue) leaveEventsLayer(); else setEventVenue(null); setHotel(null) }, [eventVenue, leaveEventsLayer])
  useEffect(() => {
    if (!MAP_NOW || !eventsMode || !eventVenue) return undefined
    // An open place card is on top of the venue: the first back closes the card, the next one the venue.
    const sub = addBackListener(() => {
      const act = backAction(nowEntry.current, !!selected)
      if (act === 'pass') return false
      if (act === 'closeCard') setSelected(null)
      else leaveEventsLayer()
      return true
    })
    return () => sub.remove()
  }, [eventsMode, eventVenue, selected, leaveEventsLayer])

  const startWalk = useCallback(() => {
    if (!selectedRoute) return
    setWalk(walkStep(selectedRoute.stops, 0, walkPos))
    fitTo(fitRoute(selectedRoute), 0.42)
    firstFollow.current = true
    setFollow(true)
    setFollowReady(false)
    clearTimeout(followTimer.current)
    followTimer.current = setTimeout(() => setFollowReady(true), 1500)
  }, [selectedRoute, walkPos, fitTo])
  const openRoute = useCallback(r => {
    panelScrollY.current = 0
    setSelectedRoute(r)
    fitTo(fitRoute(r), 0.55)
  }, [fitTo])
  const closeRoute = useCallback(() => {
    setWalk(null)
    setSelectedRoute(null)
    fitTo(routes.flatMap(fitRoute), 0.3)
  }, [routes, fitTo])

  const sources = useMemo(
    () => buildMapSources({ facilities, places, dutyFacilityId, isAdmin,
      eateryLive: EATERY, eateryPartners: eateryRows, eateryGates: EATERY_GATES }),
    [facilities, places, dutyFacilityId, isAdmin, eateryRows]
  )

  // Applicability is computed over ALL pins, not the current selection, so the Open-now
  // chip does not appear and vanish as the user changes chips.
  const canOpenNow = useMemo(() => openNowApplicable(sources.flatMap(s => s.pins), dutyWindows), [sources, dutyWindows])

  // Filtering happens HERE, before the index is built — not on the rendered clusters.
  // Cluster a superset and the bubbles count content the user has filtered out, so a
  // cluster reading "12" opens onto 4 pins.
  const canOfficial = useMemo(() => officialVisitApplicable(sources.flatMap(s => s.pins)), [sources])
  const pins = useMemo(
    () => applyOfficialVisit(
      applyOpenNow(selectedPins(sources, selectedKeys, servicesOn), openNow && canOpenNow, dutyWindows),
      officialOnly && canOfficial),
    [sources, selectedKeys, servicesOn, openNow, canOpenNow, dutyWindows, officialOnly, canOfficial]
  )

  // Pin sources load at different times (facilities are a prop; places and eatery rows are
  // fetched), so the pending pin is kept until ITS source has arrived, not cleared on the
  // first non-empty render. A pin the user picks in the meantime wins.
  useEffect(() => {
    const id = pendingPinId.current
    if (!id || pins.length === 0) return
    const pin = pins.find(x => x.id === id)
    if (pin) { pendingPinId.current = null; setSelected(pin) }
  }, [pins])
  useEffect(() => {
    if (selected && pendingPinId.current && selected.id !== pendingPinId.current) pendingPinId.current = null
  }, [selected])

  // Every handoff off this map goes through here, so every one of them comes back to it.
  const handOff = useCallback((go, pinId = null) => {
    returnSnapshot = {
      region, selectedKeys: [...selectedKeys], servicesOn, openNow, officialOnly, routesMode, eventsMode, eventRange, eventFree, hotelsMode,
      routeId: selectedRoute?.id ?? null, panelScrollY: panelScrollY.current, pinId,
      walkNext: walk ? walk.next : null, follow,
    }
    go()
  }, [region, selectedKeys, servicesOn, openNow, officialOnly, routesMode, eventsMode, eventRange, eventFree, hotelsMode, selectedRoute, walk, follow])

  // Partner eateries never cluster: they are drawn after the cluster layer, on top (Berke 2026-11-08).
  const partnerPins = useMemo(() => pins.filter(p => p.kind === 'eatery'), [pins])
  useEffect(() => { if (SAMPLE_ENABLED && sampleOn) setSamplePartners(partnerPins) }, [sampleOn, partnerPins])
  const iosMarkerKeys = useRef([])
  const index = useMemo(() => {
    const idx = new Supercluster(CLUSTER_OPTS)
    idx.load(pins.filter(p => p.kind !== 'eatery').map(p => ({
      type: 'Feature',
      properties: { pin: p },
      geometry: { type: 'Point', coordinates: [p.lng, p.lat] },
    })))
    return idx
  }, [pins])

  const clusters = useMemo(
    () => clearOfPartners(index.getClusters(regionToBBox(region), regionToZoom(region, width)), partnerPins, region, width, height),
    [index, region, width, height, partnerPins]
  )

  // Hotels: read on first entry (102 rows, only the pin + card columns), clustered on their own index
  // so a hotel never merges with a place bubble. A failed read leaves the layer empty, nothing else.
  useEffect(() => {
    if (!hotelsMode || hotelRows.length) return
    supabase.from('hotels').select(HOTEL_COLUMNS).range(0, 999)
      .then(({ data, error }) => { if (!error) setHotelRows((data ?? []).filter(h => Number.isFinite(h.lat) && Number.isFinite(h.lng))) })
  }, [hotelsMode])
  const hotelIndex = useMemo(() => {
    const idx = new Supercluster(CLUSTER_OPTS)
    idx.load(hotelRows.map(h => ({ type: 'Feature', properties: { hotel: h }, geometry: { type: 'Point', coordinates: [h.lng, h.lat] } })))
    return idx
  }, [hotelRows])
  const hotelClusters = useMemo(
    () => (hotelsMode ? hotelIndex.getClusters(regionToBBox(region), regionToZoom(region, width)) : []),
    [hotelsMode, hotelIndex, region, width]
  )
  const hotelFitted = useRef(!!snap?.hotelsMode)
  useEffect(() => {
    if (!hotelsMode) { hotelFitted.current = false; return }
    if (hotelFitted.current || !hotelRows.length) return
    hotelFitted.current = true
    fitTo(hotelRows.map(h => ({ latitude: h.lat, longitude: h.lng })), 0.25)
  }, [hotelsMode, hotelRows.length])
  const expandHotelCluster = useCallback(c => {
    const [lng, lat] = c.geometry.coordinates
    const zoom = Math.min(hotelIndex.getClusterExpansionZoom(c.properties.cluster_id), CLUSTER_OPTS.maxZoom)
    const longitudeDelta = (360 * (width / 256)) / Math.pow(2, zoom)
    mapRef.current?.animateToRegion({ latitude: lat, longitude: lng, longitudeDelta, latitudeDelta: longitudeDelta * (height / width) }, 350)
  }, [hotelIndex, width, height])

  // Events overlay (EVENTS_SOCIAL): venues on their own index, like hotelIndex, so an event bubble never merges with
  // a place bubble. The output goes through clearOfPartners too: Android ignores zIndex, partner logos stay on top.
  const eventIndex = useMemo(() => {
    const idx = new Supercluster(EVENT_CLUSTER_OPTS)
    // MAP_NOW: live venues are never clustered (a bubble would swallow their label); they are drawn on their own below.
    idx.load(eventsLayer ? (MAP_NOW ? eventVenues.filter(v => !v.live) : eventVenues).map(v => ({ type: 'Feature', properties: { venue: v }, geometry: { type: 'Point', coordinates: [v.longitude, v.latitude] } })) : [])
    return idx
  }, [eventsLayer, eventVenues])
  const eventClusters = useMemo(
    () => (eventsLayer ? clearOfPartners(eventIndex.getClusters(regionToBBox(region), regionToZoom(region, width)), partnerPins, region, width, height) : []),
    [eventsLayer, eventIndex, region, width, height, partnerPins]
  )
  // MAP_NOW: the live venues as single features, moved clear of partner logos like the layer's own markers.
  const liveFeatures = useMemo(
    () => (MAP_NOW && !routesMode && !hotelsMode
      ? clearOfPartners(eventVenues.filter(v => v.live).map(v => ({ type: 'Feature', properties: { venue: v }, geometry: { type: 'Point', coordinates: [v.longitude, v.latitude] } })), partnerPins, region, width, height, LABEL_SCALE)
      : []),
    [eventVenues, routesMode, hotelsMode, partnerPins, region, width, height]
  )
  const expandEventCluster = useCallback(c => {
    const [lng, lat] = c.geometry.coordinates
    const zoom = Math.min(eventIndex.getClusterExpansionZoom(c.properties.cluster_id), CLUSTER_OPTS.maxZoom)
    const longitudeDelta = (360 * (width / 256)) / Math.pow(2, zoom)
    mapRef.current?.animateToRegion({ latitude: lat, longitude: lng, longitudeDelta, latitudeDelta: longitudeDelta * (height / width) }, 350)
  }, [eventIndex, width, height])
  // One event: its sheet. Several at one venue: the strip filters to the venue, a card tap then opens the sheet.
  const pickEventVenue = useCallback(v => {
    if (MAP_NOW) dropNowEntry('choose')
    if (v.events.length === 1) { setEventVenue(null); setEventSheet(v.events[0]) } else setEventVenue(v.key)
  }, [dropNowEntry])
  // MAP_NOW, layer off: one live event = its sheet; several at the venue = the layer opens on Şimdi with that venue selected.
  const pickLiveVenue = useCallback(v => {
    if (eventsMode) { pickEventVenue(v); return }
    if (v.events.length === 1) { setEventSheet(v.events[0]); return }
    nowEntry.current = { range: eventRange }
    skipEventFit.current = true
    enterEvents()
    setEventRange(NOW_RANGE_KEY)
    setEventVenue(v.key)
  }, [eventsMode, eventRange, pickEventVenue, enterEvents])
  // MAP_NOW: a tap on a live pin or its label opens the event, whichever marker the map reports (tapTarget says why). The touch comes from
  // the map's own touch start, and the map is asked then where the live pins and the logos are drawn.
  const tapLive = liveFeatures.map(c => ({ item: c, to: drawnAt(c) }))
  const tapPartners = tapLive.length ? partnerPins.map(pin => ({ item: pin, to: { latitude: pin.lat, longitude: pin.lng } })) : []
  const mapTouch = useRef(null)
  const onMapTouchStart = e => {
    const { pageX, pageY, locationX, locationY } = e.nativeEvent
    const touch = mapTouch.current = { x: locationX, y: locationY, t: Date.now(), points: [] }
    if (e.target !== e.currentTarget) {
      touch.x = null
      e.currentTarget?.measure?.((x, y, w, h, px, py) => { touch.x = pageX - px; touch.y = pageY - py })
    }
    for (const { to } of [...tapLive, ...tapPartners]) mapRef.current?.pointForCoordinate(to)?.then(p => { touch.points.push({ ...to, x: p.x, y: p.y }) }, () => {})
  }
  // What the finger was on, for a press event: { live: venue } / { partner } / null.
  const pressedOn = e => {
    if (!MAP_NOW || !tapLive.length) return null
    const on = tapTarget({ touch: mapTouch.current, live: tapLive, partners: tapPartners, event: e?.nativeEvent, scale: Platform.OS === 'android' ? PixelRatio.get() : 1,
      region, width, labelScale: LABEL_SCALE, labelW: Platform.OS === 'android' ? liveLabelWidth(lang) : undefined /* iOS: real text, grows with the text size: the full 64 dp */, now: Date.now() })
    return on?.live ? { live: on.live.properties.venue } : on
  }
  const aimed = (e, act) => { const on = pressedOn(e); if (on?.live) pickLiveVenue(on.live); else act() }
  // The same the other way round: a tap on a logo that the map gives to the live pin beside it.
  const pressLive = (v, e) => { const on = pressedOn(e); if (on?.partner) setSelected(on.partner); else pickLiveVenue(on?.live ?? v) }
  const closeEventSheet = useCallback(() => setEventSheet(null), [])
  // The Preview-only sample event has no page (it is not in the database): every way to an event page opens its sheet instead.
  const openEventPage = useCallback(e => (e?.sample === true ? setEventSheet(e) : onSelectEvent?.(e)), [onSelectEvent])
  const openEventDetails = useCallback(e => { setEventSheet(null); handOff(() => openEventPage(e)) }, [handOff, openEventPage])

  // Yakınımda şimdi: App's location, else the locate-me fix. Today's events come from the events read.
  const nearPos = nearUser ? userLocation : myFix
  const nearItems = useMemo(
    () => {
      if (!nearOpen) return []
      const items = nearNow({ pins: sources.flatMap(x => x.pins), events: eventRows, pos: nearPos, dutyWindows, ...(EVENTS_FIND && { find: true }) })
      // MAP_NOW: an event row says "Şimdi" once the event is live by the same rule as the pins.
      return MAP_NOW ? items.map(it => (it.kind === 'event' && mapNow.liveIds.has(it.event.id) ? { ...it, live: true } : it)) : items
    },
    [nearOpen, sources, eventRows, nearPos, dutyWindows, eventsNow, mapNow]
  )
  const closeNear = useCallback(() => setNearOpen(false), [])
  const openNear = useCallback(item => {
    setNearOpen(false)
    if (item.kind === 'event') { handOff(() => openEventPage(item.event)); return }
    const pin = item.pin
    if (pin.kind === 'place') { handOff(() => onSelectPlace?.(pin.row), pin.id); return }
    if (pin.kind === 'eatery') { handOff(() => onSelectEatery?.(pin.row), pin.id); return }
    if (pin.row.provider_id) handOff(() => onSelectFacility?.(pin.row), pin.id)
    else handOff(() => onSelectUnclaimed?.(pin.row), pin.id)
  }, [handOff, openEventPage, onSelectPlace, onSelectEatery, onSelectFacility, onSelectUnclaimed])

  const expandCluster = useCallback(cluster => {
    const [lng, lat] = cluster.geometry.coordinates
    const zoom = Math.min(
      index.getClusterExpansionZoom(cluster.properties.cluster_id),
      CLUSTER_OPTS.maxZoom
    )
    const longitudeDelta = (360 * (width / 256)) / Math.pow(2, zoom)
    mapRef.current?.animateToRegion({
      latitude: lat,
      longitude: lng,
      longitudeDelta,
      latitudeDelta: longitudeDelta * (height / width),
    }, 350)
  }, [index, width, height])

  const pickKeys = next => {
    setSelected(null); leaveRoutes()
    // Mirror of onOfficial: a pick with no EEMD site under "Müze & Ören Yeri" would blank the map.
    if (officialOnly && next.size > 0 && !officialVisitApplicable(selectedPins(sources, next, servicesOn))) setOfficialOnly(false)
    setSelectedKeys(next)
  }

  // Marker groups. On iOS they render as ONE append-only list (utils/mapChildOrder.js); Android keeps one slot per group.
  const hotelMarkers = hotelsMode && hotelClusters.map(c => (c.properties.cluster
    ? <HotelMarker key={`hc:${c.properties.cluster_id}`} count={c.properties.point_count}
        coordinate={{ latitude: c.geometry.coordinates[1], longitude: c.geometry.coordinates[0] }}
        onPress={() => expandHotelCluster(c)} />
    : <HotelMarker key={`h:${c.properties.hotel.id}`} hotel={c.properties.hotel}
        coordinate={{ latitude: c.properties.hotel.lat, longitude: c.properties.hotel.lng }}
        onPress={() => setHotel(c.properties.hotel)} />
  ))
  const eventVenueMarkers = eventsAsMode && eventVenues.map(v => (
    <EventVenueMarker key={`ev:${v.key}`} venue={v} active={v.key === eventVenue} onPress={vv => setEventVenue(vv.key)} />
  ))
  const googleMarkers = !routesMode && !eventsAsMode && !hotelsMode && GOOGLE_LAYER && !(officialOnly && canOfficial) && googlePins.map(g => (
    <Marker
      key={`g:${g.google_place_id}`}
      coordinate={{ latitude: g.latitude, longitude: g.longitude }}
      pinColor={GOOGLE_PIN_COLOR}
      tracksViewChanges={false}
      {...markerFlowProps()}
      onPress={e => { e.stopPropagation(); aimed(e, () => { setSelected(null); setGooglePlace({ id: g.google_place_id }) }) }}
    />
  ))
  const placeMarkers = !routesMode && !eventsAsMode && !hotelsMode && clusters.map(c => {
    if (c.properties.cluster) {
      return <ClusterMarker key={`c:${c.properties.cluster_id}`} cluster={c} drawAt={c.drawAt} onPress={(cc, e) => aimed(e, () => expandCluster(cc))} />
    }
    const pin = c.properties.pin
    if (pin.kind === 'place' && pin.iconPin) {
      return <PlaceIconMarker key={pin.id} pin={pin} onPress={e => aimed(e, () => setSelected(pin))} />
    }
    return (
      <Marker
        key={pin.id}
        coordinate={{ latitude: pin.lat, longitude: pin.lng }}
        pinColor={pin.isDuty ? colors.accent : pin.color}
        tracksViewChanges={false}
        {...markerFlowProps()}
        onPress={e => { e.stopPropagation(); aimed(e, () => setSelected(pin)) }}
      />
    )
  })
  const eventLayerBase = eventsLayer && !routesMode && !hotelsMode && eventClusters.map(c => (c.properties.cluster
    ? <EventClusterMarker key={`ec:${c.properties.cluster_id}`} cluster={c} drawAt={c.drawAt} onPress={(cc, e) => aimed(e, () => expandEventCluster(cc))} />
    : <EventVenueMarker key={`ev:${c.properties.venue.key}`} venue={c.properties.venue} active={c.properties.venue.key === eventVenue} onPress={(v, e) => aimed(e, () => pickEventVenue(v))} />
  ))
  // MAP_NOW: the live venues, one marker each with its "Şimdi" label, on the normal map and (unclustered) in the layer; hidden in the
  // route and hotel modes. Same group as the layer's markers, so they sit above the places and below the partner logos.
  // Android draws the label as a second marker (a custom-child marker is cut at 100 x 100 px there); iOS keeps the one marker with the label.
  const liveMarkers = MAP_NOW && !routesMode && !hotelsMode && liveFeatures.map(c => {
    const v = c.properties.venue, active = v.key === eventVenue
    if (Platform.OS !== 'android') return [<EventVenueMarker key={`ev:${v.key}`} venue={v} active={active} onPress={pressLive} drawAt={c.drawAt} liveLabel={MAP_NOW ? t('mapNow', lang) : undefined} />]
    return [<EventVenueMarker key={`ev:${v.key}`} venue={v} active={active} onPress={pressLive} drawAt={c.drawAt} fit />,
      <LiveLabelMarker key={`evl:${v.key}`} venue={v} lang={lang} active={active} onPress={pressLive} drawAt={c.drawAt} />]
  }).flat()
  const eventLayerMarkers = MAP_NOW && liveMarkers ? [...(eventLayerBase || []), ...liveMarkers] : eventLayerBase
  const partnerMarkers = !routesMode && !eventsAsMode && !hotelsMode && partnerPins.map(pin => (
    <PartnerMarker key={pin.id} pin={pin} onPress={e => aimed(e, () => setSelected(pin))} />
  ))
  const markerSlot = markerSlots(Platform.OS, [hotelMarkers, eventVenueMarkers, googleMarkers, placeMarkers, eventLayerMarkers, partnerMarkers], iosMarkerKeys.current)
  if (Platform.OS === 'ios') iosMarkerKeys.current = markerSlot[0].map(c => c.key)

  return (
    <View style={s.container}>
      {REDESIGN && <SplashStatusBar style="dark" />}
      {/* ─── MAP / LIST, AS A PAIR ────────────────────────────────────────────
          A segmented control rather than a lone "list" button: a pair states that there
          are two views of one thing, where a single button reads as an action leaving the
          screen. The map half is inert — it is the view you are already on — and carries
          the selected treatment so the control still says where you are.

          It floats over the map on its own surface rather than pushing the map down: the
          map is the content here, and a header bar would cost it the height for a control
          most sessions will not touch. */}
      {!!onShowList && (
        <View style={s.viewToggle} pointerEvents="box-none">
          <View style={[s.segment, REDESIGN && r.segment]}>
            <View style={[s.segItem, s.segItemActive, REDESIGN && r.segItem]}>
              <Ionicons name="map" size={15} color="#fff" />
              <Text style={[s.segText, s.segTextActive]} maxFontSizeMultiplier={segCap}>{t('exploreViewMap', lang)}</Text>
            </View>
            <TouchableOpacity
              style={[s.segItem, REDESIGN && r.segItem]}
              onPress={onShowList}
              activeOpacity={0.8}
              accessibilityRole="button"
              accessibilityLabel={t('exploreViewList', lang)}
            >
              <Ionicons name="list" size={15} color={colors.textPrimary} />
              <Text style={s.segText} maxFontSizeMultiplier={segCap}>{t('exploreViewList', lang)}</Text>
            </TouchableOpacity>
            {!!onShowCheckins && (
              <TouchableOpacity
                style={[s.segItem, REDESIGN && r.segItem]}
                onPress={onShowCheckins}
                activeOpacity={0.8}
                accessibilityRole="button"
                accessibilityLabel={t('checkinFeedTitle', lang)}
              >
                <Ionicons name="location" size={15} color={colors.textPrimary} />
                <Text style={s.segText} maxFontSizeMultiplier={segCap}>{t('checkinTab', lang)}</Text>
              </TouchableOpacity>
            )}
          </View>
        </View>
      )}

      <MapView
        ref={mapRef}
        style={s.map}
        provider={GOOGLE_LAYER ? MAP_PROVIDER : undefined}
        customMapStyle={GOOGLE_LAYER ? NO_POI_STYLE : undefined}
        initialRegion={initialRegion}
        // In walk mode the dot follows the walk's own permission, never asks for it: on iOS
        // showsUserLocation alone would raise the permission prompt.
        showsUserLocation={locateOn ? (locGranted || walkStatus === 'granted') : (!!userLocation || (!!walk && walkStatus === 'granted'))}
        showsMyLocationButton={false}
        // Google's Android shortcut buttons would stick out from under the bottom cards.
        toolbarEnabled={false}
        onPanDrag={() => { userMoved.current = true; if (walking && follow) setFollow(false) }}
        onRegionChangeComplete={setRegion}
        mapPadding={{ top: 0, right: 0, left: 0, bottom: mapBottom }}
        // mapBottom already holds the safe area; iOS Google Maps adds it again by default, lifting the logo under the pill.
        paddingAdjustmentBehavior={underTabBar && GOOGLE_LAYER ? 'never' : undefined}
        onTouchStart={MAP_NOW && liveFeatures.length ? onMapTouchStart : undefined}
        onPress={MAP_NOW ? e => aimed(e, tapEmptyMap) : () => { setSelected(null); setEventVenue(null); setHotel(null) }}
      >
        {routesMode && (
          <RouteOverlay
            routes={routes}
            selected={selectedRoute}
            lang={lang}
            walkNext={walk ? walk.next : null}
            // liveLeg is null once the walk is done (liveTarget null): `undefined === undefined`
            // would then read null.coords — the 2026-09 black screen at the last Sonraki.
            liveLeg={walk && liveLeg && liveLeg.toId === liveTarget?.id ? liveLeg.coords : null}
            onSelectRoute={openRoute}
            onSelectStop={p => handOff(() => onSelectPlace?.(p))}
          />
        )}
        {/* Not EEMD sites: hidden while "Müze & Ören Yeri" is on (Open now leaves them, a modifier). */}
        {markerSlot[0]}
        {markerSlot[1]}
        {markerSlot[2]}
        {markerSlot[3]}
        {/* Events overlay: above the place layer, below the partner logos (Android draw order; iOS zIndex; clearOfPartners keeps them apart). */}
        {markerSlot[4]}
        {markerSlot[5]}
      </MapView>
      {/* Facility pins are partly OSM-sourced (geocoding policy): ODbL credit. 26 clears Apple's "Legal" link; Google has none. */}
      <OsmAttribution lang={lang} overlay style={underTabBar ? { bottom: (Platform.OS === 'ios' && !GOOGLE_LAYER ? 26 : 6) + mapBottom } : undefined} />

      <ChipRow
        sources={sources}
        selectedKeys={selectedKeys}
        onSetKeys={keys => pickKeys(new Set(keys))}
        onToggleKey={key => {
          const next = new Set(selectedKeys)
          if (!next.delete(key)) next.add(key)
          pickKeys(next)
        }}
        servicesOn={servicesOn}
        onServices={() => { setSelected(null); leaveRoutes(); setServicesOn(v => !v) }}
        openNow={openNow}
        canOpenNow={canOpenNow}
        onOpenNow={() => { setSelected(null); leaveRoutes(); setOpenNow(v => !v) }}
        officialOnly={officialOnly}
        canOfficial={canOfficial}
        onOfficial={() => {
          setSelected(null); leaveRoutes()
          // Turning it on under a Kategori pick with no EEMD site (e.g. Sağlık alone) would blank
          // the map; widen the pick to Tümü instead.
          if (!officialOnly && !officialVisitApplicable(selectedPins(sources, selectedKeys, servicesOn))) setSelectedKeys(new Set())
          setOfficialOnly(v => !v)
        }}
        showRoutes={showRoutesChip}
        routesMode={routesMode}
        onRoutes={() => (routesMode ? leaveRoutes() : enterRoutes())}
        showEvents={eventRows.length > 0 || (eventsMode && (eventsLoading || eventsError))}
        eventsMode={eventsAsMode}
        eventsOn={eventsMode}
        eventsCount={eventsLoading || eventsError ? undefined : eventChipCount(rangeCounts, freeRangeCounts, EVENTS_FIND && eventFree, EVENTS_SOCIAL ? effRange : DEFAULT_EVENT_RANGE)}
        onEvents={() => (eventsMode ? (EVENTS_SOCIAL ? leaveEventsLayer() : leaveRoutes()) : enterEvents())}
        showHotels={!!onOpenHotel}
        hotelsMode={hotelsMode}
        onHotels={() => (hotelsMode ? leaveRoutes() : enterHotels())}
        lang={lang}
      />

      {locateOn && (
        <View style={s.locateWrap} pointerEvents="box-none">
          {walking && !follow && walkStatus === 'granted' && (
            <TouchableOpacity style={s.recenterPill} onPress={recenter} activeOpacity={0.85}>
              <Ionicons name="navigate" size={14} color="#fff" />
              <Text style={s.recenterText}>{t('locateRecenter', lang)}</Text>
            </TouchableOpacity>
          )}
          <TouchableOpacity style={[s.locateBtn, REDESIGN && r.locateBtn, walking && follow && s.locateBtnOn]} onPress={locateMe}
            activeOpacity={0.85} accessibilityRole="button"
            accessibilityLabel={walking ? t('locateRecenter', lang) : t('locateMe', lang)}>
            {locating
              ? <ActivityIndicator size="small" color={ROUTE_COLOR} />
              : <Ionicons name={walking ? 'navigate' : 'locate'} size={20} color={walking && follow ? '#fff' : ROUTE_COLOR} />}
          </TouchableOpacity>
        </View>
      )}

      {routesMode && (selectedRoute && walk
        ? <WalkPanel
            bottom={panelBottom}
            maxHeight={panelMax(0.55)}
            route={selectedRoute}
            lang={lang}
            walk={walk}
            pos={walkPos}
            status={walkStatus}
            onPrev={() => stepWalk(-1)}
            onNext={() => stepWalk(1)}
            onEnd={endWalk}
            onSelectStop={p => handOff(() => onSelectPlace?.(p))}
            medal={ROUTE_MEDALS_LIVE ? medal : null}
            onKeepMedal={() => onRequireAccount?.(medalGateKey)}
            onSimulate={simulateFix}
          />
        : selectedRoute
        ? <RoutePanel
            bottom={panelBottom}
            key={selectedRoute.id}
            route={selectedRoute}
            lang={lang}
            maxHeight={panelMax(0.55)}
            review={review}
            onClose={closeRoute}
            onSelectStop={p => handOff(() => onSelectPlace?.(p))}
            onStart={startWalk}
            initialScrollY={panelScrollY.current}
            onScrollY={y => { panelScrollY.current = y }}
          />
        : <RoutePicker routes={routes} lang={lang} error={routesError} onSelectRoute={openRoute} bottom={panelBottom} />
      )}

      {eventsAsMode && (
        <EventStrip
          bottom={panelBottom}
          events={stripEvents}
          loading={eventsLoading}
          error={eventsError}
          onRetry={retryEvents}
          counts={EVENTS_FIND && eventFree ? freeEventCounts : eventCounts}
          range={eventRange}
          onRange={k => { setEventVenue(null); setEventRange(k) }}
          venueKey={eventVenue}
          onClearVenue={() => setEventVenue(null)}
          onOpen={e => handOff(() => openEventPage(e))}
          onFree={EVENTS_FIND ? () => { setEventVenue(null); setEventFree(f => !f) } : null} freeOn={eventFree} freeAvail={freeAvail}
          lang={lang}
        />
      )}

      {/* Overlay strip: in place of the Yakınımda şimdi pill; a place card or Google sheet has the bottom to itself. */}
      {eventsLayer && !routesMode && !hotelsMode && !selected && !googlePlace && (
        <EventStrip
          bottom={panelBottom}
          events={stripEvents}
          loading={eventsLoading}
          error={eventsError}
          onRetry={retryEvents}
          counts={EVENTS_FIND && eventFree ? freeRangeCounts : rangeCounts}
          ranges={stripRanges}
          range={effRange}
          onRange={MAP_NOW ? pickEventRangeChip : k => { setEventVenue(null); setEventRange(k) }}
          venueKey={eventVenue}
          onClearVenue={MAP_NOW ? clearEventVenue : () => setEventVenue(null)}
          tags={stripTagMap}
          now={eventsNow}
          onOpen={setEventSheet}
          onFree={EVENTS_FIND ? (MAP_NOW ? pickFreeChip : () => { setEventVenue(null); setEventFree(f => !f) }) : null} freeOn={eventFree} freeAvail={freeAvail}
          lang={lang}
        />
      )}

      {hotelsMode && hotel && (
        <HotelCard hotel={hotel} lang={lang} bottom={panelBottom} onClose={() => setHotel(null)}
          onOpenHotels={() => { const h = hotel; setHotel(null); handOff(() => onOpenHotel?.(h)) }} />
      )}

      {/* Yakınımda şimdi: only on the plain map — every mode and pin card has the bottom to itself. */}
      {!routesMode && !eventsMode && !hotelsMode && !selected && !googlePlace && (nearOpen
        ? <NearNowPanel items={nearItems} hasPos={!!nearPos} locating={locating} onLocate={locateMe}
            onOpen={openNear} onClose={closeNear} nameOf={placeName} lang={lang}
            bottom={panelBottom} maxHeight={panelMax(0.5)} />
        : <NearNowPill lang={lang} bottom={panelBottom} onPress={() => setNearOpen(true)} />
      )}

      {/* Weekly draw: card above the Yakınımda şimdi pill, then a pill top left. Not over a mode or a sheet. */}
      {CHECKIN_DRAW && !!onOpenDraw && <DrawMapEntry session={session} lang={lang} onOpen={onOpenDraw} hidden={routesMode || eventsMode || hotelsMode || !!selected || !!googlePlace || !!eventSheet || nearOpen} bottom={mapBottom + LOGO_CLEAR + 34 + Math.round(18 * fontScale)} />}

      {loading && (
        <View style={[s.loading, REDESIGN && r.loading]} pointerEvents="none">
          <ActivityIndicator color={colors.primary} />
        </View>
      )}

      {selected && (
        <PinCard
          bottom={panelBottom}
          pin={selected}
          lang={lang}
          onClose={() => setSelected(null)}
          onViewProfile={() => {
            const pin = selected
            setSelected(null)
            if (pin.kind === 'place') { handOff(() => onSelectPlace?.(pin.row), pin.id); return }
            if (pin.kind === 'pethotel') { handOff(() => onSelectPetHotel?.(pin.row), pin.id); return }
            if (pin.kind === 'eatery') { handOff(() => onSelectEatery?.(pin.row), pin.id); return }
            // Health keeps the claimed / unclaimed split the tab has always had: an
            // unclaimed facility has no provider and opens the unclaimed sheet instead.
            if (pin.row.provider_id) handOff(() => onSelectFacility?.(pin.row), pin.id)
            else handOff(() => onSelectUnclaimed?.(pin.row), pin.id)
          }}
        />
      )}
      {EVENTS_SOCIAL && (
        <EventMapSheet event={eventSheet} lang={lang} session={session} onRequireAccount={key => onRequireAccount?.(key, { range: eventRange, event: eventSheet })}
          onGoingAdded={onGoingAdded} onClose={closeEventSheet} onOpenDetails={openEventDetails}
          live={MAP_NOW && eventSheet != null && mapNow.liveIds.has(eventSheet.id)} now={eventsNow} />
      )}
      {GOOGLE_LAYER && (
        // showName={false}: over a map, EEA SST §15.1 — see GooglePlaceSheet.
        <GooglePlaceSheet place={googlePlace} session={session} lang={lang} onRequireAccount={onRequireAccount}
          showName={false} onClose={() => setGooglePlace(null)} />
      )}
    </View>
  )
}

const ch = StyleSheet.create({
  bar:        { position: 'absolute', top: 12, left: 0, right: 0, zIndex: 10, maxHeight: 44 },
  barContent: { paddingHorizontal: 12, gap: 8, flexDirection: 'row', alignItems: 'center' },
  chip:       { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 13, paddingVertical: 8, borderRadius: 20, backgroundColor: '#fff', borderWidth: 1.5, borderColor: colors.border, ...shadow },
  dot:        { width: 8, height: 8, borderRadius: 4 },
  // ellipsizeSlack: RN ellipsizes on EQUALITY — 'Kültürel Miras' needed exactly its box
  // (89.6dp) and painted 'Kültürel Mir…' (dev text audit, 2026-09-24). See constants/theme.js.
  label:      { fontSize: 13, fontFamily: 'Inter_700Bold', color: colors.textSecondary, ...ellipsizeSlack },
  count:      { fontSize: 12, fontFamily: 'Inter_400Regular', color: colors.textSecondary },
})

// Redesign: the floating surfaces over the map take radius 20 + elevation.floating, on SOLID
// white — a map is busier than a module photo, and CARD_BG's 93% let labels and pins read
// through the text (device check, 2026-10-04). No module photo here; the map is the backdrop.
// The chips match FilterDropdown's pill beside them: one control row, one shape.
const rc = StyleSheet.create({
  chip:  { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 8, borderRadius: radii.pill,
           backgroundColor: colors.cardBg, borderWidth: 1.5, borderColor: colors.border },
  label: { fontSize: 13, fontFamily: 'Inter_600SemiBold', color: colors.textPrimary, ...ellipsizeSlack },
})

const r = StyleSheet.create({
  card:      { position: 'absolute', bottom: 24, left: 16, right: 16, backgroundColor: colors.cardBg, borderRadius: radii.card,
               padding: 14, gap: 12, ...elevation.floating },
  cardRow:   { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  thumb:     { width: 56, height: 56, borderRadius: radii.tile, backgroundColor: colors.border },
  badge:     { alignSelf: 'flex-start', borderRadius: radii.pill, paddingHorizontal: 9, paddingVertical: 3, maxWidth: '100%' },
  badgeText: { ...type.caption, fontFamily: 'Inter_700Bold' },
  name:      { ...type.rowTitle, color: colors.textPrimary },
  sub:       { ...type.small, color: colors.textSecondary },
  subOk:     { color: colors.primaryDark },
  subWarn:   { color: colors.dangerInk },
  fee:       { flexDirection: 'row', alignItems: 'center', gap: 5 },
  closed:    { flexDirection: 'row', alignItems: 'center', gap: 5, alignSelf: 'flex-start', marginTop: 2,
               paddingHorizontal: 8, paddingVertical: 3, borderRadius: radii.pill, backgroundColor: colors.dangerLight },
  closedText: { ...type.caption, fontFamily: 'Inter_600SemiBold', color: colors.dangerInk },
  close:     { marginTop: -10, marginRight: -10 },
  segment:   { backgroundColor: colors.cardBg, borderRadius: radii.pill, ...elevation.floating },
  segItem:   { borderRadius: radii.pill },
  locateBtn: { backgroundColor: colors.cardBg, ...elevation.floating },
  loading:   { backgroundColor: colors.cardBg, ...elevation.floating },
})

const cl = StyleSheet.create({
  bubble: { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primary, borderWidth: 2.5, borderColor: '#fff', ...shadow },
  count:  { fontSize: 14, fontFamily: 'Inter_700Bold', color: '#fff' },
})

const s = StyleSheet.create({
  // ─── The map/list segmented control ───────────────────────────────────────
  // Floats over the map, below the safe-area top. `pointerEvents: box-none` on the wrapper
  // so the empty space beside the control still pans the map — a full-width invisible bar
  // that ate gestures would be a worse bug than the one this fixes.
  viewToggle: { position: 'absolute', top: 54, left: 0, right: 0, alignItems: 'center', zIndex: 5 },
  segment:    { flexDirection: 'row', backgroundColor: colors.cardBg, borderRadius: 20,
                padding: 3, gap: 2, ...shadow },
  segItem:    { flexDirection: 'row', alignItems: 'center', gap: 5,
                paddingHorizontal: 12, paddingVertical: 7, borderRadius: 17 },
  // Selected is a filled pill, not a colour swap on the label: the same discipline the
  // grid's tints follow, so the state survives greyscale. White on primary is 5.01:1;
  // textPrimary on cardBg is 14.6:1.
  segItemActive: { backgroundColor: colors.primary },
  segText:    { fontSize: 12, fontFamily: 'Inter_600SemiBold', color: colors.textPrimary },
  segTextActive: { color: '#fff' },

  container:     { flex: 1 },
  // Below the chip bar and the map/list control, clear of every bottom panel.
  locateWrap:    { position: 'absolute', top: 100, right: 12, flexDirection: 'row', alignItems: 'center', gap: 8, zIndex: 6 },
  locateBtn:     { width: 44, height: 44, borderRadius: 22, backgroundColor: colors.cardBg,
                   alignItems: 'center', justifyContent: 'center', ...shadow },
  locateBtnOn:   { backgroundColor: ROUTE_COLOR },
  recenterPill:  { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, height: 36,
                   borderRadius: 18, backgroundColor: ROUTE_COLOR, ...shadow },
  recenterText:  { fontSize: 13, fontFamily: 'Inter_700Bold', color: '#fff' },
  map:           { flex: 1 },
  loading:       { position: 'absolute', top: 66, alignSelf: 'center', backgroundColor: colors.cardBg, borderRadius: 20, padding: 10, ...shadow },
  card:          { position: 'absolute', bottom: 24, left: 16, right: 16, backgroundColor: colors.cardBg, borderRadius: 20, padding: 16, ...shadow },
  cardRow:       { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 14 },
  thumb:         { width: 52, height: 52, borderRadius: 14, flexShrink: 0 },
  thumbFallback: { justifyContent: 'center', alignItems: 'center' },
  typeBadge:     { alignSelf: 'flex-start', borderRadius: 6, paddingHorizontal: 8, paddingVertical: 2, marginBottom: 4 },
  typeBadgeText: { fontSize: 10, fontFamily: 'Inter_700Bold', textTransform: 'capitalize' },
  name:          { fontSize: 16, fontFamily: 'Inter_700Bold', color: colors.textPrimary, letterSpacing: -0.2 },
  sub:           { fontSize: 12, fontFamily: 'Inter_400Regular', color: colors.textSecondary, marginTop: 2 },
  viewBtn:       { backgroundColor: colors.primary, borderRadius: 12, paddingVertical: 13, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4 },
  viewBtnText:   { fontSize: 14, fontFamily: 'Inter_700Bold', color: '#fff' },
})
