import { useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef } from 'react'
import { useScrollMemory, forgetScroll } from '../utils/scrollMemory'
import FilterDropdown from '../components/FilterDropdown'
import { searchMatch } from '../utils/searchFold'
import {
  View, Text, Image, ImageBackground, FlatList, StyleSheet,
  TouchableOpacity, TextInput, ScrollView, Linking, ActivityIndicator,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { BlurView } from 'expo-blur'
import { Feather, Ionicons, MaterialCommunityIcons } from '@expo/vector-icons'
import { supabase } from '../lib/supabase'
import PageBackground from '../components/PageBackground'
import MascotIntroCard from '../components/MascotIntroCard'
import { colors, typeColors, shadow } from '../constants/theme'
import { t } from '../constants/i18n'
// Constants, not string literals: a typo'd literal silently never matches and the
// banner would quietly stay green on a broken roster.
import { DUTY_FRESH, DUTY_PARTIAL } from '../utils/dutyStatus'
import { MODULE_FLAGS, HOME_V2_LIVE } from '../constants/flags'
import { REDESIGN, HOME_LAYOUT, HOME_LANDMARK, DUYURULAR, EHLIYET, EATERY, MARKETPLACE, VELES, CHECKIN_DRAW } from '../constants/redesign'
import { loadEateryPartners, EATERY_GATES } from '../utils/loadEateryPartners'
import HomeTopBar from '../components/home/HomeTopBar'
import HomeHero from '../components/home/HomeHero'
import WeatherSheet, { WeatherCredit } from '../components/home/WeatherSheet'
import OliRow from '../components/home/OliRow'
import ModuleGrid from '../components/home/ModuleGrid'
import LiveStrip from '../components/home/LiveStrip'
import FavouritesRow from '../components/home/FavouritesRow'
import DrawWinnerCard from '../components/checkins/DrawWinnerCard'
import FavouritesEditSheet from '../components/home/FavouritesEditSheet'
import HomeListBottomSlot from '../components/ads/HomeListBottomSlot'
import { HOME_MODULES } from '../constants/homeModules'
import { resolveStripItem, resolveStripSlides, genericEventsItem } from '../utils/homeStripResolver'
import { withTimeout } from '../utils/withTimeout'
import { nextStripRotation } from '../utils/stripSlides'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { readStripDismissals, addStripDismissal } from '../utils/stripDismissals'
import { resolveFavourites, resolveThirdTile } from '../constants/homeFavourites'
import { loadUsage, loadPins, savePins, loadThirdTile, saveThirdTile, recordModuleOpen, loadCustomiseCardDone, markCustomiseCardDone } from '../utils/moduleUsage'
import { SPECIALTIES_BY_TYPE } from '../constants/specialties'
import {
  haversineKm, isOpenNow, uvLevel, weatherIcon, weatherLabelKey, isAvailableToday, coarseCoord,
} from '../utils/facilityUtils'
import BackButton from '../components/BackButton'
import LocationOffRow from '../components/LocationOffRow'
import RedesignHero, { heroHeight, heroNeedsCompact } from '../components/home/redesign/RedesignHero'
import HomeTopRow from '../components/home/redesign/HomeTopRow'
import { LandmarkPhoto, LandmarkStrip, LANDMARK_STRIP_AFTER } from '../components/home/redesign/HomeLandmark'
import { resolveLandmark } from '../constants/homeLandmark'
import CityLine from '../components/home/redesign/CityLine'
import OliBar, { OLI_BAR_H } from '../components/home/redesign/OliBar'
import { weatherPhoto, isNightNow } from '../constants/weatherPhotos'
import SplashStatusBar from '../components/SplashStatusBar'
import { useSafeAreaInsets, useSafeAreaFrame } from 'react-native-safe-area-context'
import { DutyTile, EmergencyTile, StripSlider, dutyTileNeedsRoom, trioMetrics, TILE_H, TILE_H_ALERT, TRIO_H_ALERT, GAP as WIDGET_GAP } from '../components/home/redesign/Widgets'
import ThirdTile from '../components/home/redesign/ThirdTile'
import ServicePanels, { FavouritePanel, PAGE_INSET } from '../components/home/redesign/ServicePanels'
import { CustomiseCard, ServicesHeader, AllServicesButton } from '../components/home/redesign/HomeServices'
import DuyurularBanner from '../components/home/redesign/DuyurularBanner'
import VelesBanner, { VELES_BANNER_BLOCK_H, VELES_BANNER_GAP } from '../components/home/redesign/VelesBanner'
import { openVeles } from '../utils/velesLink'
import { usePartnerSwitches } from '../utils/partnerSwitches'
import TourChip from '../components/home/redesign/TourChip'
import { useTabBarFootprint, RemoteImage, PageCanvas, ScreenHeader } from '../components/ui'
import { FADE_H } from '../components/ui/FloatingTabBar'
import { unplacedLiveModules, duplicatePlacements, visibleServiceIds, moduleById, ON_HOME_TOP } from '../constants/homeGroups'
// Facility-list redesign (S3) — renderFacilityList() only.
import { ListCard, ContactBar, ErrorState, EmptyState, InlineAlert, IconButton, Button, FilterBar, ModuleIcon, ModuleScreen, OnPhotoLabel } from '../components/ui'
import { CARD_BG } from '../components/ui/ModuleScreen'
import { category as CAT, type as TYPE, radii, elevation } from '../constants/theme'
import { headingFace } from '../utils/headingFace'

const TYPE_ICON_MAP = {
  pharmacy: { lib: 'ion', name: 'medkit' },
  clinic:   { lib: 'ion', name: 'medical' },
  hospital: { lib: 'ion', name: 'business' },
  dentist:  { lib: 'mci', name: 'tooth' },
}

function TypeSVGIcon({ type, size, color }) {
  const cfg = TYPE_ICON_MAP[type] || TYPE_ICON_MAP.clinic
  if (cfg.lib === 'mci') return <MaterialCommunityIcons name={cfg.name} size={size} color={color} />
  return <Ionicons name={cfg.name} size={size} color={color} />
}

const LANG_LOCALE = {
  English: 'en', Turkish: 'tr', Arabic: 'ar', Russian: 'ru',
  Greek: 'el', French: 'fr', Spanish: 'es', German: 'de', Persian: 'fa',
}

const CODE_TO_NAME = {
  en: 'english', tr: 'turkish', ar: 'arabic', ru: 'russian',
  el: 'greek', fr: 'french', es: 'spanish', de: 'german', fa: 'persian',
}

// Icon tint by module category: urgent (health / emergency), service (everyday
// admin), lifestyle (leisure). Pairs live in theme.js.
const TINTS = {
  urgent:    { bg: colors.tintUrgentBg,    fg: colors.tintUrgentFg    },
  service:   { bg: colors.tintServiceBg,   fg: colors.tintServiceFg   },
  lifestyle: { bg: colors.tintLifestyleBg, fg: colors.tintLifestyleFg },
}

// The home facility list + map show only health facilities. Other facility types
// (vet has its own directory; grooming has its own module) are gated out so they
// never leak into the health "All" view.
const HEALTH_TYPES = ['pharmacy', 'clinic', 'hospital', 'dentist']

// Explore place columns for a lookup-by-id. Module scope, not component scope: it is a
// constant and does not want re-allocating on every render.
//
// Mirrors ExploreScreen's BROWSE_COLS rather than importing it — reaching for a string
// is not worth pulling that screen's module graph into Home, and this list was already
// inline in this file before HOME_V2 gave it a second caller.
//
// photo_attribution is INCLUDED and must stay: ExploreProfileScreen renders the credit
// line and source link from it, and both callers here are production routes to that
// screen.
export const PLACE_COLS = 'id, category, name, name_i18n, description_i18n, region, latitude, longitude, cover_image_url, photos, photo_credits, photo_attribution, blue_flag, access_type, amenities, provider_id, featured_until, source, official_visit'

// ⚠ V1's TILE LIST. It uses this file's OWN three-value tint vocabulary (urgent /
//   service / lifestyle, TINTS above); constants/homeModules.js uses V2's two-value one
//   (urgent / standard). The two arrays therefore DISAGREE on some tints — pets is
//   'lifestyle' here and 'standard' there — and that is NOT drift. They are two design
//   systems, each self-consistent, each rendered by its own hub. The two-family rewrite
//   deliberately removed 'lifestyle' because the category split "said nothing"; V1 predates
//   that decision and still renders correctly under it.
//
// ⚠ DO NOT DELETE ENTRIES FROM HERE AS DEAD CODE. renderHub() is unreachable only while
//   HOME_V2_LIVE is true, and flags.js frames that as a one-boolean rollback. Removing a
//   tile would make it vanish from Home on the revert path — and TINTS[mod.tint] below has
//   NO fallback, unlike ModuleTile's `|| TINTS.standard`, so an unknown tint here crashes
//   rather than degrades.
const MODULES = [
  { id: 'exchangeRates',      icon: 'trending-up-outline', tint: 'service',   labelKey: 'menuExchangeRates'      },
  { id: 'newcomerEssentials', icon: 'compass-outline',     tint: 'service',   labelKey: 'menuNewcomerEssentials' },
  { id: 'studentHub',         icon: 'school-outline',      tint: 'service',   labelKey: 'menuStudentHub' },
  { id: 'accommodation', icon: 'home-outline',      tint: 'lifestyle', labelKey: 'menuAccomTile' },
  { id: 'pets',          icon: 'paw-outline',       tint: 'lifestyle', labelKey: 'menuPets' },   // V1 vocabulary — see the note above MODULES
  { id: 'games',         icon: 'game-controller-outline', tint: 'lifestyle', labelKey: 'menuGames' },
  { id: 'homeServices',  icon: 'hammer-outline',    tint: 'service',   labelKey: 'menuHomeServices' },
  { id: 'jobPostings',  icon: 'briefcase-outline', tint: 'service',   labelKey: 'menuJobPostings' },
  { id: 'beaches',       icon: 'umbrella-outline',  tint: 'lifestyle', labelKey: 'menuBeaches' },
  // menuPlaces, NOT menuExplore: the bottom-nav tab owns 'Keşfet' once EXPLORE_MAP_LIVE
  // is true. This tile opens the browsable DIRECTORY (group tiles → list), the one
  // thing the map tab does not offer.
  // ⚠ Icon must not be compass-outline either — that is the tab's icon when live.
  //   albums-outline reads as a collection, which is what this is.
  { id: 'explore',       icon: 'albums-outline',    tint: 'lifestyle', labelKey: 'menuPlaces' },
  { id: 'transport',     icon: 'car-outline',       tint: 'service',   labelKey: 'menuTransportation' },
  { id: 'insurance',     icon: 'shield-checkmark-outline', tint: 'service', labelKey: 'menuInsurance' },
  { id: 'grooming',      icon: 'cut-outline',       tint: 'lifestyle', labelKey: 'menuGrooming' },
  { id: 'garages',       icon: 'car-sport-outline', tint: 'service',   labelKey: 'menuGarages' },
  { id: 'towing',        icon: 'car-outline',       tint: 'urgent',    labelKey: 'menuTowing' },
  { id: 'esim',          icon: 'cellular-outline',  tint: 'service',   labelKey: 'menuEsim' },
  { id: 'municipal',     icon: 'business-outline',  tint: 'service',   labelKey: 'menuMunicipalities' },
]

const RESULT_META = {
  medical:      { icon: 'medkit-outline',    tint: 'urgent'    },
  events:       { icon: 'calendar-outline',  tint: 'lifestyle' },
  beach:        { icon: 'umbrella-outline',  tint: 'lifestyle' },
  landmark:     { icon: 'flag-outline',      tint: 'lifestyle' },
  homeServices: { icon: 'hammer-outline',    tint: 'service'   },
  transport:    { icon: 'car-outline',       tint: 'service'   },
  jobPostings:  { icon: 'briefcase-outline', tint: 'service'   },
  towing:       { icon: 'car-outline',       tint: 'urgent'    },
}

// Opening any module swaps Home out of App.js's content (the tab shell unmounts; keeping it
// mounted under pushed screens is what froze touch in slice 2). So Home's place is SAVED
// here on every render and read once on the next mount: the Health directory with its search
// and filters, and search with its query and results. Scroll comes back via scroll memory.
// Only the tab-shell Home (the one given a backRef) uses it; the gate's directory does not.
let homeState = null

// The one module a score editor may see before LIVE_SCORES_LIVE flips. Module scope: one Set, not one per render.
const TESTER_UNLOCK = new Set(['liveScores'])
// Ehliyet (MODULE_FLAGS.ehliyet, live since 2026-10-14): when off, dev and ADA Preview still see its tile through this Set (constants/redesign.js EHLIYET).
const EHLIYET_UNLOCK = new Set(['ehliyet'])
const TESTER_EHLIYET_UNLOCK = new Set(['liveScores', 'ehliyet'])
// Bandabuliya (MODULE_FLAGS.marketplace): added wherever MARKETPLACE is true (constants/redesign.js: flag, dev, or Preview if MARKETPLACE_PREVIEW).
const withMarketplace = set => (MARKETPLACE ? new Set([...(set || []), 'marketplace']) : set)
const HOME_UNLOCK = withMarketplace(EHLIYET ? EHLIYET_UNLOCK : undefined)
const HOME_TESTER_UNLOCK = withMarketplace(EHLIYET ? TESTER_EHLIYET_UNLOCK : TESTER_UNLOCK)

// Fair rotation of the eatery slides: one stored integer (AsyncStorage), read once per app session so the order
// does not reshuffle on a dismissal or a Home remount, and advanced once so the NEXT launch leads with the next
// partner. Any storage failure counts as rotation 0.
const STRIP_ROTATION_KEY = 'ada.stripRotation'
const STRIP_LINE_AFTER = 4   // new Home layout: scroll past this and the status strip shows its hairline
let rotationRead = null
function sessionRotation() {
  if (!rotationRead) {
    rotationRead = AsyncStorage.getItem(STRIP_ROTATION_KEY)
      .then(v => { const n = parseInt(v, 10); return Number.isInteger(n) && n >= 0 ? n : 0 })
      .catch(() => 0)
  }
  return rotationRead
}
let rotationStored = false
function storeNextRotation(rotation, partnerCount) {
  if (rotationStored) return
  rotationStored = true
  AsyncStorage.setItem(STRIP_ROTATION_KEY, String(nextStripRotation(rotation, partnerCount))).catch(() => {})
}

export default function HomeScreen({
  // ─── Profile-gate props (Slice 2). All three DEFAULT to today's behaviour, so the
  //     normal render path is byte-identical and this screen has one code path, not two.
  //
  //     Why reuse this screen at all: the facility directory is already a MODE of it
  //     (showFacilityList), separate from the tile hub. A gated user must reach the
  //     directory WITHOUT the hub, because the hub carries a tile for every marketplace
  //     module — granting "the health module" would grant the whole app. The alternative
  //     was a second directory screen duplicating this one's search, distance sort,
  //     ratings and duty badge, which would drift.
  forceFacilityList = false,   // start in, and stay in, facility-list mode
  // Set to this screen's own back step, for App's hardware-back chain: search, then the
  // Health directory. Only the tab-shell Home passes it; the gate's directory has its own line.
  backRef = null,
  tabResetRef = null,          // App calls it when the Ana Sayfa tab is tapped while Home is showing
  hideHeaderActions = false,   // no menu / notifications while gated
  retryCount = 0,              // App's Home retry/recovery counter: re-runs the strip only after it fell back
  onExitFacilityList,          // back leaves the screen instead of revealing the hub
  lang,
  facilities,
  dutyFacilityId,
  dutyWindows = null,     // today's duty windows by facility id: a pharmacy on duty is open
  dutyRosterStatus = 'fresh',
  userLocation,
  facilityRatings,
  favorites,
  notifications,
  facilityLoadError,
  locationDenied,
  locationCanAsk = true,
  onEnableLocation,
  weatherData,
  hamburgerRef,
  searchRef,
  dutyBannerRef,
  weatherRef,     // redesign: the hero weather chip (coach mark)
  onOpenMenu,
  onShowNotifs,
  onShowDutyList,
  openFacilityList = false,    // Oli's clinic card: open the facility list once, then report back
  onFacilityListOpened,
  onSelectFacility,
  onUnclaimedFacility,
  onToggleFavorite,
  onRetry,
  onShowEvents,
  onOpenEvent,
  onShowAccommodation,
  onShowHotels,
  onShowPets,
  onShowHomeServices,
  onShowJobPostings,
  onShowExploreBeach,
  onShowExplore,
  onShowTransport,
  onShowDuyurular,
  onShowInsurance,
  onShowGrooming,
  onShowGarages,
  garagesTileVisible,
  onShowTowing,
  onShowEhliyet,
  onShowCars,
  onShowMarketplace,
  onShowEatery,
  menuOpen = false,      // App's side menu, light and drawn over Home: the clock icons go dark
  overlayOpen = false,   // App-level sheets over Home (Oli, language, about, tutorial, city ask): the strip slider holds still
  onOpenEateryPartner,
  onShowEsim,
  onShowEmergency,
  onShowMunicipal,
  onSelectExplorePlace,
  onShowNewcomerEssentials,
  onShowExchangeRates,
  onShowGames,
  onShowStudentHub,
  // ─── HOME_V2 props ────────────────────────────────────────────────────────
  // Both optional, and both unused while HOME_V2_LIVE is false — the V1 render path
  // never reads them, so old Home behaves identically whether App.js passes them or not.
  region,      // hero district slug: live GPS district → profile.region → City Welcome home → GPS, or null
  onOpenOli,   // opens the Ask Oli sheet — OliGuide's own openSheet, reached through a ref
  // ─── Bugün ADA'da (Slice 2) ───────────────────────────────────────────────
  // Whether this user may be shown paid placement. COMPUTED IN App.js, from
  // promosAllowed() in constants/homeStrip.js — that function is the single statement of
  // the rule (guest / null DOB / under 18), and passing the ANSWER rather than the
  // profile keeps this screen from acquiring a second opinion about it. Defaults to
  // false, so every caller that has not thought about it gets the safe branch.
  promosEligible = false,
  // ─── Redesign (feat/redesign) ───────────────────────────────────────────────
  dutySummary = null,     // { loaded, error, status, count, until } from App.js's roster read
  onRetryDuty,
  session,                 // with onOpenDraw: the weekly draw winner card
  onOpenDraw,
  onOpenExploreTab,       // the Keşfet tile switches to the Keşfet tab
  onShowWalkingRoutes,    // Keşfet tab, opened in routes mode
  onShowLiveScores,       // Canlı Skor (LIVE_SCORES_LIVE gates the tile in constants/homeGroups.js)
  followUserId = null,      // the signed-in user whose Canlı Skor follows fill the third tile; null for a guest
  liveScoresTester = false, // a score editor sees the tile before the flag flips (App.js asks is_score_editor)
  tourChip = false,       // Onboarding v2 "Tura başla": App.js decides (new users, no other prompt up)
  tourChipArmed = false,  // @trnc_tour_chip is set (even while the chip waits behind another prompt)
  onStartTour,
  onDismissTourChip,
  liveRegion,          // region of a really live location, else null/undefined (city line)
  onHubShown,          // App floats the Oli bubble and narrows the tab bar only while the hub itself shows
}) {
  const tabFootprint = useTabBarFootprint()
  const insets = useSafeAreaInsets()
  const frame = useSafeAreaFrame()
  // Status bar over the redesigned hero: LIGHT icons on the photo, then a solid pageTop strip
  // with DARK icons once the photo has scrolled out from under it. State flips only when the
  // threshold is crossed, not on every scroll frame. RN's StatusBar is a stack, so leaving
  // Home unmounts this entry and the app default comes back by itself.
  const switches = usePartnerSwitches()   // admin partner switch: velesbit off hides the Home banner (unknown = shown)
  const [overCanvas, setOverCanvas] = useState(false)
  const [oliOnScreen, setOliOnScreen] = useState(true)   // Oli bar carousel pauses when scrolled away
  const [snap] = useState(() => (backRef ? homeState : null))
  const [showFacilityList, setShowFacilityList] = useState(snap?.showFacilityList ?? forceFacilityList)
  const [searchText, setSearchText]             = useState(snap?.searchText ?? '')
  const [activeType, setActiveType]             = useState(snap?.activeType ?? null)
  const [activeSpecialty, setActiveSpecialty]   = useState(snap?.activeSpecialty ?? null)
  const [openOnly, setOpenOnly]                 = useState(snap?.openOnly ?? false)
  const [langFilter, setLangFilter]             = useState(snap?.langFilter ?? false)
  const [showFilters, setShowFilters]           = useState(false)
  const [weatherExpanded, setWeatherExpanded]   = useState(false)

  // HOME_V2 only. Declared unconditionally — hooks cannot sit behind a flag — and inert
  // while HOME_V2_LIVE is false: nothing in the V1 path reads either one.
  const [searchOpen, setSearchOpen]             = useState(snap?.searchOpen ?? false)
  const [allServicesOpen, setAllServicesOpen]   = useState(snap?.allServicesOpen ?? false)   // Tüm hizmetler page
  const [weatherOpen, setWeatherOpen]           = useState(false)

  // The live strip. `stripLoading` starts TRUE so the first paint is the fixed-height
  // skeleton rather than a collapsed row that grows when the resolver returns.
  const [stripItem, setStripItem]       = useState(null)
  const [stripSlides, setStripSlides]   = useState([])   // redesign slider: slide 1 = the ladder's lead, 2..n = eatery partners
  // Bumped by a dismissal so the resolve effect re-runs. A counter rather than a boolean:
  // two dismissals in one session must both trigger, and a boolean can only flip once.
  const [stripDismissTick, setStripDismissTick] = useState(0)
  const [stripLoading, setStripLoading] = useState(true)
  // The strip's last run ended on the timeout/error fallback card; a retry re-resolves only then.
  const stripFellBack = useRef(false)
  const stripRun = useRef(0)
  const lastRetry = useRef(retryCount)
  const [stripReload, setStripReload] = useState(0)
  useEffect(() => {
    if (lastRetry.current === retryCount) return
    lastRetry.current = retryCount
    if (stripFellBack.current) setStripReload(n => n + 1)
  }, [retryCount])

  // ─── Sık kullandıkların ───────────────────────────────────────────────────
  // `favIds` is the RESOLVED row and is written in exactly two places: once when this
  // screen mounts, and again when the user presses Bitti in the edit sheet. Nothing else
  // may set it — see the resolve effect below for why.
  const [favIds, setFavIds]           = useState([])
  const [favPins, setFavPins]         = useState([])
  const [favUsage, setFavUsage]       = useState({})
  const [thirdId, setThirdId]         = useState(null)   // HOME_LAYOUT: the resolved third tile, null until read
  const [favEditOpen, setFavEditOpen] = useState(false)
  // null until the disk read resolves, so the card never flashes in after first paint.
  const [customiseDone, setCustomiseDone] = useState(null)
  const stripPaused = weatherOpen || favEditOpen || searchOpen || overlayOpen === true   // Home's own overlays: the slider holds still under them
  const hubShown = !showFacilityList && !allServicesOpen && !searchOpen
  useLayoutEffect(() => {
    onHubShown?.(hubShown)
    return () => onHubShown?.(true)
  }, [hubShown])

  // Global hub search
  const [globalQuery, setGlobalQuery]       = useState(snap?.globalQuery ?? '')
  const [globalResults, setGlobalResults]   = useState(snap?.globalResults ?? [])
  const hubMem = useScrollMemory('home:hub')
  const searchMem = useScrollMemory('home:search')
  const allMem = useScrollMemory('home:all')
  const listMem = useScrollMemory('home:facilities')
  useEffect(() => {
    if (!backRef) return
    homeState = { showFacilityList, searchText, activeType, activeSpecialty, openOnly, langFilter,
                  searchOpen, allServicesOpen, globalQuery, globalResults }
  })
  // Leaving the directory / search ON PURPOSE starts them fresh next time.
  const closeFacilityList = () => { setShowFacilityList(false); forgetScroll('home:facilities') }
  useEffect(() => {
    if (!openFacilityList) return
    setShowFacilityList(true)
    onFacilityListOpened?.()
  }, [openFacilityList])
  const closeAllServices = () => { setAllServicesOpen(false); forgetScroll('home:all') }
  const closeSearch = () => { setSearchOpen(false); setGlobalQuery(''); setGlobalResults([]); forgetScroll('home:search') }
  const [isSearching, setIsSearching]       = useState(false)

  const runSearch = useCallback(async (q) => {
    if (!q.trim()) { setGlobalResults([]); setIsSearching(false); return }
    setIsSearching(true)
    const { data } = await supabase.rpc('search_content', {
      query:    q.trim(),
      user_lat: coarseCoord(userLocation?.latitude  ?? null),
      user_lon: coarseCoord(userLocation?.longitude ?? null),
    })
    setGlobalResults(data ?? [])
    setIsSearching(false)
  }, [userLocation])

  useEffect(() => {
    if (!globalQuery.trim()) { setGlobalResults([]); return }
    const timer = setTimeout(() => runSearch(globalQuery), 300)
    return () => clearTimeout(timer)
  }, [globalQuery, runSearch])

  // ─── ONE PLACE-LOOKUP, TWO CALLERS ──────────────────────────────────────────
  // Global search resolves a beach/landmark hit by id, and the V2 hero resolves its
  // district's place by id. Same table, same status filter, same columns (PLACE_COLS at
  // module scope) — one function rather than two selects that would drift the day
  // somebody adds a column to only one of them.
  //
  // A miss is a graceful no-op, never a crash: .maybeSingle() returns
  // {data: null, error: null} on zero rows — it does NOT throw — so a hero pointing at a
  // place that has since been un-published simply does nothing when tapped.
  async function openPlaceById(id, stillWanted = null) {
    if (!id) return
    const { data } = await supabase.from('places')
      .select(PLACE_COLS).eq('id', id).eq('status', 'active').maybeSingle()
    if (stillWanted && !stillWanted()) return false   // the user closed the sheet while it loaded
    if (data) onSelectExplorePlace(data)
    return !!data
  }

  // ─── Bugün ADA'da — resolve once per mount ────────────────────────────────
  //
  // ⚠ GATED ON HOME_V2_LIVE, WHICH IS NOT DECORATION. The V1 hub never renders the strip,
  //   so running the ladder there would be network traffic and battery spent on a card
  //   nobody can see — and it would make the V1 path observably different from today,
  //   which is the one thing this flag promises it is not.
  //
  // Also skipped in facility-list mode: that is what the profile gate renders, and a
  // gated user must not have Home's content resolved on their behalf.
  //
  // The ladder's ranks never reject, but its READS can hang (RN's OkHttp has no timeout), so the whole
  // chain runs under a 10 s withTimeout and ends on the generic card on a timeout or error. A hung read
  // that lands later is still applied (real content beats the fallback) unless a newer run started or
  // the screen unmounted; `stripRun` tells the runs apart.
  useEffect(() => {
    if (!HOME_V2_LIVE || showFacilityList) return
    let alive = true
    const run = ++stripRun.current
    const current = () => alive && run === stripRun.current
    // A re-fetch after a fallback keeps the generic card up and swaps in place: the Bone is only for a load with nothing to show yet.
    if (!stripFellBack.current) setStripLoading(true)
    // Dismissals are read on EVERY resolve rather than once per mount: dismissing writes
    // the key and bumps `stripDismissTick`, and the ladder then re-runs and lands on
    // whatever rank comes next. That is what makes the slot fill again instead of going
    // blank — the card is not hidden, the item is re-resolved without it.
    withTimeout(() => readStripDismissals()
      .then(async dismissedIds => {
        if (!REDESIGN) return { item: await resolveStripItem({ lang, promosEligible, dismissedIds }) }
        // Partner slides are editorial: read for EVERY user on a build that has Yeme-İçme (EATERY); slim columns plus ONE embed, the
        // menu items' photo_path (the hero is the first dish photo; RLS scopes it to the partner). adult_only is selected so an adult partner keeps the 18+ gate in assembleStripSlides (fail closed).
        let partners = []
        if (EATERY === true) {
          try { partners = (await loadEateryPartners('slug, name, logo_path, sort_order, adult_only, opening_hours, closed_on, eatery_menu_items(photo_path, section_order, sort_order, id, is_available, adult_only)')).rows } catch { partners = [] }
        }
        const rotation = await sessionRotation()
        const slides = await resolveStripSlides({ lang, promosEligible, dismissedIds, partners, gates: EATERY_GATES, rotation })
        const count = slides.filter(x => x.eaterySlug).length
        if (count > 0) storeNextRotation(rotation, count)
        return { slides }
      })
      .then(r => {
        if (!current()) return
        stripFellBack.current = false
        if (r.slides) { setStripSlides(r.slides); setStripItem(r.slides[0] ?? null) } else setStripItem(r.item)
        setStripLoading(false)
      }), 10000)
      .catch(() => {
        if (!current()) return
        const item = genericEventsItem()
        stripFellBack.current = true
        if (REDESIGN) setStripSlides([item])
        setStripItem(item)
        setStripLoading(false)
      })
    return () => { alive = false }
  }, [lang, promosEligible, showFacilityList, stripDismissTick, stripReload])

  // ─── Sık kullandıkların — resolved ONCE per mount ─────────────────────────
  //
  // ⚠ THE RE-SORT TRIGGER IS "ON MOUNT", AND THE ALTERNATIVES WERE REJECTED FOR A REASON.
  //
  //   • ON TAP — immediately. Rejected outright: the row reorders under the finger that
  //     is still touching it, so the tile you meant to press has moved by the time you
  //     press it again. It also makes the row's order a function of the last thing you
  //     did rather than of what you usually do.
  //   • ON FOREGROUND (an AppState listener). Rejected, and it is the tempting one: it
  //     sounds like "between sessions". It is not. Coming back from the background leaves
  //     you looking at the screen you left, so the re-sort happens WHILE THE ROW IS
  //     VISIBLE — the same shuffle as on-tap, just delayed and less explicable.
  //   • ON MOUNT. Chosen. HomeScreen is a conditional render (`activeTab === 'home' &&`),
  //     so it remounts on every return to the tab: the order is fresh every time you
  //     arrive at Home and frozen for as long as you are looking at it.
  //
  // Which is why `favUsage` is NOT in this dependency array and why the tap handler does
  // not write it into state. A tap records to disk and is picked up next mount. Adding
  // favUsage here would silently turn this into the on-tap design.
  //
  // Gated on HOME_V2_LIVE for the same reason the strip is: the V1 hub renders no
  // favourites row, so this would be two disk reads for a row nobody can see, and it
  // would make the V1 path observably different from today.
  // One unlock set and one visible-id list for the whole screen: the favourites resolver, the
  // picker and "Tüm hizmetler" all read the same answer. Memoised so the resolve effect does not
  // re-run on every render.
  const homeUnlocked = useMemo(() => (liveScoresTester ? HOME_TESTER_UNLOCK : HOME_UNLOCK), [liveScoresTester])
  const visibleIds = useMemo(() => visibleServiceIds(homeUnlocked), [homeUnlocked])

  useEffect(() => {
    if (!HOME_V2_LIVE || showFacilityList) return
    let alive = true
    Promise.all([loadUsage(), loadPins(), loadCustomiseCardDone(), HOME_LAYOUT ? loadThirdTile() : null]).then(([usage, pins, done, stored]) => {
      if (!alive) return
      setCustomiseDone(done)
      setFavUsage(usage)
      setFavPins(pins)
      const third = HOME_LAYOUT ? resolveThirdTile({ id: stored, visible: visibleIds }) : null
      setThirdId(third)
      setFavIds(resolveFavourites({ pins, usage, visible: visibleIds, exclude: third }))
    })
    return () => { alive = false }
  }, [showFacilityList, visibleIds])

  // Every V2 tile tap, from the grid AND from the favourites row. recordModuleOpen is
  // fire-and-forget by design — awaiting it would put a disk write between the finger and
  // the screen opening, for a counter that only affects the NEXT mount.
  //
  // ⚠ ONLY V2 TILES COUNT. This wrapper is called from renderHubV2 and nowhere else, so
  //   V1 records nothing and the whole feature is inherently flag-gated. Strip taps
  //   deliberately do not count either: the question the row answers is "which module
  //   TILES do you reach for", and a strip tap is a response to a card we chose to show,
  //   not a choice the user navigated to.
  function openModule(mod) {
    recordModuleOpen(mod.id)
    moduleHandlers[mod.id]?.()
  }

  function saveFavourites(pins, third = null, thirdTouched = false) {
    setFavEditOpen(false)
    setFavPins(pins)
    savePins(pins)
    if (HOME_LAYOUT) {
      setThirdId(third)
      if (thirdTouched) saveThirdTile(third)
    }
    // Re-resolve immediately. This is NOT the shuffle the mount-only rule forbids — it is
    // the direct result of the user pressing Bitti, and a row that ignored an edit until
    // the next launch would read as the edit having failed.
    setFavIds(resolveFavourites({ pins, usage: favUsage, visible: visibleIds, exclude: third }))
  }

  // The strip's `action` is a plain descriptor, never a closure — the resolver has no
  // navigation in it, and this is the one place that turns a kind into a destination.
  // ─── DISMISSAL IS PER-ID AND PER-DEVICE ───────────────────────────────────
  // Keyed on the row id, not on "the notice", so a future second notice is not silently
  // pre-dismissed by somebody having closed the first one. AsyncStorage, so it survives
  // relaunch; there is no server-side record and none is wanted — this is a UI
  // preference, not consent, and it must not become a per-user row somebody could read.
  async function dismissStripItem(item) {
    if (!item?.id) return
    try { await addStripDismissal(item.id) } catch { /* a failed write just means it returns */ }
    setStripDismissTick(n => n + 1)
  }

  function handleStripPress(item) {
    const a = item?.action
    if (!a) return
    switch (a.type) {
      // Events has no initialEventId prop today, so a tapped event opens the LIST rather
      // than that event. Deliberate and recorded: adding a deep-link means threading an id
      // through EventsScreen's own selection state, which is its own change. The list is
      // date-ordered and the strip only ever surfaces something starting today, so the
      // event is at the top of it.
      // Redesign: the banner names ONE event, so a tap opens that event (App fetches the row;
      // Back returns here). The generic card has no id and still opens the list.
      case 'events':    if (REDESIGN && a.id && onOpenEvent) onOpenEvent(a.id); else onShowEvents?.(); break
      // A PINNED place is still reachable — home_strip_pin accepts kind 'place', which is
      // an editorial act rather than a ranked one. The unranked place rank is gone; this
      // branch is not it.
      case 'place':     openPlaceById(a.id); break
      // 'oli', 'duty', 'explore' and 'emergency' were removed with the tip pool. Nothing
      // produces them any more, and a switch arm for an action no source emits is a
      // branch that can only ever be wrong about why it exists.
      // Promos are the only outbound link on this screen. openURL can reject on a
      // malformed href, and an unhandled rejection here would be a red box over Home.
      // A NOTICE routes IN-APP through moduleHandlers — the SAME map the tile grid uses,
      // so a notice can only reach somewhere a tile could already reach, and a route that
      // is not wired does nothing rather than crashing. The DB vocabulary is ad_banners'
      // 18 values and every one of them is a key in that map; `moduleHandlers` is
      // declared below this function but hoisting makes it available at call time, which
      // is the same way the 'events' arm above already works.
      case 'route':     moduleHandlers[a.route]?.(); break
      // The sponsored Yeme-İçme card: opens that partner's page (back returns here in one press, like an event).
      case 'eatery':    if (a.slug) onOpenEateryPartner?.(a.slug); break
      case 'link':      if (a.url) Linking.openURL(a.url).catch(() => {}); break
    }
  }

  // ─── An ad's in-app destination ─────────────────────────────────────────────
  //
  // Reuses moduleHandlers, which is the same map the tile grid and the favourites row go
  // through — so an ad routed to a DARK module lands on Coming Soon via the App.js gate,
  // exactly as tapping its tile would. That is correct: a banner must not be a back door
  // into a gated screen.
  //
  // The vocabulary is AD_ROUTES in constants/ads.js, enforced at INSERT by
  // ad_banners_route_check and re-checked client-side by isRenderable — an ad whose route
  // this bundle has no handler for is dropped rather than drawn, because a paid banner
  // that does nothing when tapped reads to the advertiser as the app being broken.
  // scripts/check-ad-placement.mjs asserts every AD_ROUTES id resolves in the map below.
  //
  // ⚠ recordModuleOpen IS DELIBERATELY NOT CALLED. The favourites row answers "which module
  //   TILES do you reach for"; an ad tap is a response to something we were paid to show,
  //   not a choice the user navigated to. Letting it feed the shortcut row would let an
  //   advertiser buy a permanent place on somebody's Home. Strip taps are excluded from
  //   that counter for the same reason.
  function openAdRoute(route) {
    moduleHandlers[route]?.()
  }

  // The exact steps the on-screen controls take (the search close button, the directory's
  // BackButton), so Android back and the buttons cannot disagree. Without this the chain
  // fell through to `return false` and back EXITED THE APP from either layer.
  useEffect(() => {
    if (!backRef) return
    backRef.current = () => {
      // Topmost layer first. The facility list CAN open over Tüm hizmetler (the health tile in its grid,
      // an App deep link) and is drawn above it (render gate !showFacilityList), so it closes first.
      if (searchOpen) { closeSearch(); return true }
      if (showFacilityList && !forceFacilityList) { closeFacilityList(); return true }
      if (allServicesOpen) { closeAllServices(); return true }
      return false
    }
    return () => { backRef.current = null }
  }, [backRef, searchOpen, allServicesOpen, showFacilityList, forceFacilityList])

  // Re-tapping the Ana Sayfa tab returns to the Home top: Tüm hizmetler and the directory close and
  // the hub's remembered offset is dropped, so the remounted ScrollView (keyed, below) starts at 0.
  // No scroll event fires on that mount, so the status-strip and Oli state are reset by hand.
  useEffect(() => {
    if (!tabResetRef) return
    tabResetRef.current = () => {
      if (!allServicesOpen && !(showFacilityList && !forceFacilityList)) return
      forgetScroll('home:hub')
      setOverCanvas(false)
      setOliOnScreen(true)
      if (showFacilityList && !forceFacilityList) closeFacilityList()
      if (allServicesOpen) closeAllServices()
    }
    return () => { tabResetRef.current = null }
  }, [tabResetRef, allServicesOpen, showFacilityList, forceFacilityList])

  async function handleResultPress(result) {
    // The query and results are KEPT (they used to be cleared here): back from the item
    // returns to these results, restored with Home's snapshot (slice 9).
    switch (result.module) {
      case 'medical': {
        const fac = facilities.find(f => f.id === result.id)
        if (fac) fac.provider_id ? onSelectFacility(fac) : onUnclaimedFacility(fac)
        break
      }
      case 'events':       onShowEvents(); break
      case 'homeServices': onShowHomeServices(); break
      case 'transport':    onShowTransport(); break
      case 'jobPostings':  onShowJobPostings(); break
      // Routes through the App.js gate like every other module, so while
      // MODULE_FLAGS.towing is false this lands on Coming Soon rather than the list —
      // the same behaviour job_postings has had since it became searchable.
      case 'towing':       onShowTowing(); break
      case 'beach':
      case 'landmark': {
        // search_content still returns 'beach'/'landmark' (its arms are deferred to the DROP
        // migration), but both resolve against `places` by their preserved UUID → ExploreProfileScreen.
        // A miss (id not an active/visible place) is a graceful no-op, never a crash.
        await openPlaceById(result.id)
        break
      }
    }
  }

  const moduleHandlers = {
    exchangeRates:      onShowExchangeRates,
    newcomerEssentials: onShowNewcomerEssentials,
    games:              onShowGames,
    accommodation:      onShowAccommodation,
    hotels:             onShowHotels,
    pets:               onShowPets,
    homeServices:       onShowHomeServices,
    jobPostings:        onShowJobPostings,
    beaches:            onShowExploreBeach,
    explore:            onShowExplore,
    transport:          onShowTransport,
    insurance:          onShowInsurance,
    grooming:           onShowGrooming,
    garages:            onShowGarages,
    towing:             onShowTowing,
    ehliyet:            onShowEhliyet,
    cars:               onShowCars,
    marketplace:        onShowMarketplace,
    eatery:             onShowEatery,
    esim:               onShowEsim,
    municipal:          onShowMunicipal,
    studentHub:         onShowStudentHub,
    // ─── Added for the V2 grid ────────────────────────────────────────────────
    // V1 reached these three from the quick-button row rather than the tile grid, so
    // they were never in this map. V2 has one grid and no quick row, so they join it.
    // `beaches` stays above and stays wired even though the V2 grid dropped its tile:
    // Ask Oli still routes to it, and the entry is one line.
    events:             onShowEvents,
    emergency:          onShowEmergency,
    health:             () => setShowFacilityList(true),
    // Redesign-only tiles (constants/homeGroups.js EXTRA): not HOME_MODULES entries.
    duty:               onShowDutyList,
    exploreTab:         onOpenExploreTab,
    walkingRoutes:      onShowWalkingRoutes,
    liveScores:         onShowLiveScores,
  }

  if (__DEV__ && REDESIGN) {
    const unplaced = unplacedLiveModules(), dup = duplicatePlacements()
    if (unplaced.length) console.warn(`Home redesign: live modules not placed in any panel: ${unplaced.join(', ')}`)
    if (dup.length) console.warn(`Home redesign: modules placed twice: ${dup.join(', ')}`)
  }

  // Every configured tile must resolve to a handler. A missing wire would otherwise be a
  // tile that silently does nothing when tapped — the failure looks like a frozen app,
  // not like a bug in a config file, and it would ship. __DEV__ only: this is a
  // developer's mistake to catch at edit time, not a crash to hand a user.
  if (__DEV__ && HOME_V2_LIVE) {
    for (const m of HOME_MODULES) {
      if (typeof moduleHandlers[m.id] !== 'function') {
        console.warn(`HomeScreen: HOME_MODULES tile '${m.id}' has no handler in moduleHandlers`)
      }
    }
  }

  const listed = facilities
    .filter(f => HEALTH_TYPES.includes(f.type))
    // Defense-in-depth for moderation (the RLS gate in 20260820 is the real fix):
    // keep suspended/pending/hidden listings out of the browse list, incl. own.
    .filter(f => (f.status === 'active' || f.status === 'trial') && !f.hidden_at)
    // ── UNCLAIMED PHARMACIES ARE NOT DIRECTORY CONTENT (2026-08-28) ───────────
    //
    // 387 of the 394 visible rows are pharmacies with no provider_id — the whole KTEB
    // list, none of which has any relationship with ADA. Listing them is free promotion
    // for businesses that never joined, and it buries the 7 rows that ARE the product.
    // A pharmacy WITH a provider_id is a subscriber and keeps full visibility; a state
    // facility (sector='public') keeps it too. Only the unclaimed-pharmacy pair goes.
    //
    // ⚠ THIS MUST STAY ITS OWN .filter(), ABOVE the default-view clause below. That
    //   clause short-circuits on `searchText.trim()`, so folding this predicate into it
    //   would re-admit all 387 on the first keystroke — visible in the list the moment
    //   somebody types, which is the exact thing this removes.
    //
    // ADA still serves pharmacies, through the ONE surface where the data is real and
    // actionable: the duty roster. DutyListScreen reads duty_list, which has no join to
    // facilities and no facility_id, so it is untouched by this and by anything downstream.
    .filter(f => !(f.type === 'pharmacy' && !f.provider_id))
    .map(f => ({
      ...f,
      _dist: userLocation && f.latitude != null && f.longitude != null
        ? haversineKm(userLocation.latitude, userLocation.longitude, f.latitude, f.longitude)
        : null,
    }))
    .sort((a, b) => {
      if (a.id === dutyFacilityId) return -1
      if (b.id === dutyFacilityId) return 1
      const aFav = favorites.has(a.id), bFav = favorites.has(b.id)
      if (aFav && !bFav) return -1
      if (!aFav && bFav) return 1
      if (a._dist == null && b._dist == null) return 0
      if (a._dist == null) return 1
      if (b._dist == null) return -1
      return a._dist - b._dist
    })
    // Default view = ADA members PLUS public infrastructure.
    //
    // provider_id alone conflated "has a commercial relationship with ADA" with "should
    // be listed by default". For a private pharmacy that is the right distinction. For a
    // state hospital it is a category error: claim_requests_guard_insert() refuses
    // public-sector claims outright, so it can NEVER hold a provider_id and could never
    // appear by default, no matter what anyone did.
    //
    // ⚠ THIS IS DOWNSTREAM OF MODERATION, WHICH IS WHAT MAKES IT SAFE. status/hidden_at
    //   are filtered ABOVE, so this clause cannot resurrect a draft or a hidden row —
    //   including the Girne duplicate (91338177…), which 20260911 set to status='draft'
    //   deliberately and which must stay invisible until the merge slice.
    //
    // ⚠ NOT hospital-scoped. sector='public' covers hospital, health_centre, polyclinic
    //   and health_room. Six rows today; ~36 more are seeded draft, so activating them
    //   grows this list by roughly 7x. That is a monetisation-visible change and wants a
    //   conversation BEFORE those drafts go active — not a reason to scope this narrower,
    //   because narrowing it would just hide the same question behind a type check.
    .filter(f => searchText.trim() || !!f.provider_id || f.sector === 'public')
    // Units inside another facility (Thalassaemia, Radyasyon Onkoloji inside BNDH) are
    // not separate destinations. 20260911 already decided this for the map — "two more
    // markers on one roof is noise, not precision" — and a list row is the same argument.
    // Zero rows today, which is exactly why it is decided now rather than when three
    // hospitals suddenly appear in Lefkoşa.
    .filter(f => !f.parent_facility_id)
    .filter(f => !activeType || f.type === activeType)
    .filter(f => !openOnly || isOpenNow(f, dutyWindows) === true)
    .filter(f => !activeSpecialty || (Array.isArray(f.specialty) ? f.specialty.includes(activeSpecialty) : f.specialty === activeSpecialty))
    .filter(f => {
      if (!langFilter) return true
      const target = (CODE_TO_NAME[lang] || lang).toLowerCase()
      if (!target) return true
      return Array.isArray(f.languages) && f.languages.some(l => l.toLowerCase() === target)
    })
    .filter(f => {
      const q = searchText.trim().toLowerCase()
      if (!q) return true
      return searchMatch(f.name, q) || (f.address && searchMatch(f.address, q))
    })

  const locale = LANG_LOCALE[lang] || 'en'

  function renderWeather() {
    if (!weatherData) return null
    const cur   = weatherData.current
    const daily = weatherData.daily
    const uv    = uvLevel(cur.uv_index)
    const days  = (daily?.time ?? []).slice(0, 4)
    return (
      <TouchableOpacity style={s.weatherCard} onPress={() => setWeatherExpanded(v => !v)} activeOpacity={0.85}>
        <View style={s.weatherRow}>
          <Text style={s.weatherEmoji}>{weatherIcon(cur.symbol)}</Text>
          <Text style={s.weatherTemp}>{Math.round(cur.temperature_2m)}°C</Text>
          <Text style={s.weatherDescInline} numberOfLines={1}>{t(weatherLabelKey(cur.symbol), lang)}</Text>
          <View style={{ flex: 1 }} />
          {uv && (
            <View style={[s.uvBadge, { backgroundColor: uv.color }]}>
              <Text style={s.uvBadgeText}>UV {Math.round(cur.uv_index)}</Text>
            </View>
          )}
          <Feather name={weatherExpanded ? 'chevron-up' : 'chevron-down'} size={14} color={colors.textSecondary} />
        </View>
        {weatherExpanded && (
          <>
            <View style={s.weatherExpandStats}>
              <Text style={s.weatherStat}>💧 {cur.relative_humidity_2m}%</Text>
              <Text style={s.weatherStat}>💨 {Math.round(cur.wind_speed_10m)} km/h</Text>
              <Text style={s.weatherStat}>{t('feelsLike', lang)} {Math.round(cur.apparent_temperature)}°C</Text>
              {uv && <Text style={s.weatherStat}>{t(uv.key, lang)}</Text>}
            </View>
            {uv?.warn && <Text style={s.uvWarnText}>🧴 {t('uvSunscreen', lang)}</Text>}
            {days.length > 0 && (
              <View style={s.forecastRow}>
                {days.map((date, i) => {
                  const label = i === 0
                    ? t('todayLabel', lang)
                    : new Date(date + 'T12:00:00').toLocaleDateString(locale, { weekday: 'short' })
                  return (
                    <View key={date} style={s.forecastDay}>
                      <Text style={s.forecastLabel}>{label}</Text>
                      <Text style={s.forecastIcon}>{weatherIcon(daily.symbol[i])}</Text>
                      <Text style={s.forecastMax}>{Math.round(daily.temperature_2m_max[i])}°</Text>
                      <Text style={s.forecastMin}>{Math.round(daily.temperature_2m_min[i])}°</Text>
                    </View>
                  )
                })}
              </View>
            )}
            <WeatherCredit lang={lang} style={{ marginTop: 10 }} />
          </>
        )}
      </TouchableOpacity>
    )
  }

  // ─── HOME_V2 hub ────────────────────────────────────────────────────────────
  //
  // The V2 anatomy, top to bottom: top bar · half-height district hero · Oli row ·
  // Bugün ADA'da (event card + duty card) · Sık kullandıkların · Tüm modüller ·
  // home_footer. Nöbetçi is no longer a row of its own — it is the right-hand card.
  //
  // ⚠ THIS FUNCTION IS THE ENTIRE SCOPE OF HOME_V2_LIVE. It replaces renderHub() and
  //   nothing else. HomeScreen's facility-list mode is load-bearing for the profile
  //   gate — constants/profileGate.js names this screen in GATE_EXEMPT_SCREENS.health,
  //   and App.js renders it with forceFacilityList / hideHeaderActions /
  //   onExitFacilityList to hand an incomplete profile a READ-ONLY directory WITHOUT the
  //   hub. The hub carries a tile for every module, so if the V2 branch ever reached the
  //   gated path it would grant the whole app to a profile that has not been completed.
  //   HOME_V2_LIVE must never appear anywhere near renderFacilityList(). (REDESIGN does
  //   appear inside it, since S3, and only RESTYLES the list: same shell, same gate props,
  //   no new navigation — the hub is never reachable from the gated path.)
  //
  // ─── WHAT SLICE 1 DELIBERATELY DOES NOT RENDER ─────────────────────────────
  // The "Bugün ADA'da" live strip is Slice 2 and the "Sık kullandıkların" favourites row
  // is Slice 3. Neither is stubbed here: an empty section header with nothing under it
  // reads as a broken screen, and a placeholder card is fake content that outlives the
  // session it was written for. Both landed in Slices 2 and 3, and the Nöbetçi row was
  // moved back above the strip on 2026-09-06 so it clears the fold on the cheapest
  // device — see the note at its render site.
  function renderHubV2() {
    // hideHeaderActions is honoured here as well as in the V1 header, and that is defence
    // rather than decoration. It is UNREACHABLE today — the gate sets forceFacilityList,
    // showFacilityList starts true, and the back handler calls onExitFacilityList instead
    // of clearing it, so a gated user never reaches this hub. But "unreachable" is a
    // property of three separate conditions in two files, and the thing on the other side
    // of it is a bell and a drawer for a profile the gate has not let through.
    const topBar = (
      <HomeTopBar
        lang={lang}
        hideActions={hideHeaderActions}
        hasUnread={notifications.some(n => !n.read)}
        searchOpen={searchOpen}
        query={globalQuery}
        onQueryChange={setGlobalQuery}
        onOpenSearch={() => setSearchOpen(true)}
        onCloseSearch={closeSearch}
        onShowNotifs={onShowNotifs}
        onOpenMenu={onOpenMenu}
        hamburgerRef={hamburgerRef}
      />
    )

    // ─── SEARCH REPLACES THE HERO, IT DOES NOT SIT UNDER IT ───────────────────
    // With search open the results ARE the screen: the bar moves onto the canvas and the
    // hero unmounts. Leaving a 300pt photograph above a result list would mean scrolling
    // past the picture to read your own search. Same behaviour V1 had — results replaced
    // the hub — with the bar in its new home.
    if (searchOpen) {
      return (
        <>
          {topBar}
          <ScrollView
            {...searchMem}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={s.v2SearchContent}
            keyboardShouldPersistTaps="handled"
          >
            {renderSearchResults()}
          </ScrollView>
          <WeatherSheet
            visible={weatherOpen}
            weatherData={weatherData}
            lang={lang}
            locale={locale}
            onClose={() => setWeatherOpen(false)}
          />
        </>
      )
    }

    return (
      <>
        <ScrollView
          {...hubMem}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={s.v2Content}
          keyboardShouldPersistTaps="handled"
        >
          {/* Full-bleed: the hero is the ONLY thing outside v2Below's horizontal inset,
              and it runs to the top of the screen under the status bar. HomeTopBar pads
              itself by the safe-area inset from inside the photo, which is why this
              screen's V2 path does not wrap anything in a top-edge SafeAreaView. */}
          <HomeHero
            region={region}
            weatherData={weatherData}
            lang={lang}
            onOpenPlace={openPlaceById}
            onOpenWeather={() => setWeatherOpen(true)}
            topControls={topBar}
            // Search moved out of the top bar and into the hero in round 7. searchRef
            // moved with it — App.js measures that exact ref for the coach mark, and a
            // ref that measures null silently drops the step.
            onOpenSearch={() => setSearchOpen(true)}
            searchRef={searchRef}
            showSearch={!hideHeaderActions}
          />

          <View style={s.v2Below}>
            <OliRow lang={lang} onPress={onOpenOli} />

            {/* ─── Bugün ADA'da — TWO CARDS, AND THE DUTY ROW IS INSIDE ONE ─────
                The standalone Nöbetçi row is gone. Its job moved into the right-hand
                card, which renders unconditionally and opens the same DutyListScreen.

                ⚠ THAT IS A STRONGER GUARANTEE THAN THE ROW HAD, NOT A WEAKER ONE. The row
                  could be outranked by nothing, but it could be scrolled past, and it sat
                  below a 150pt strip that put it exactly on the fold at 360x640. A fixed
                  slot in a 134pt two-up cannot be lost and cannot be pushed down.

                The heading lives HERE rather than inside LiveStrip so it uses the same
                v2SectionTitle token as the two below it. Safe because LiveStrip has no
                branch that renders fewer than two cards — both fall back to a require()d
                image compiled into the bundle — so this heading can never stand over
                nothing.

                dutyBannerRef is passed THROUGH to the duty card. App.js measures that
                exact ref for the coach mark, and a ref that measures null drops the step
                silently. V1's own attachment further down this file is untouched. */}
            <Text style={s.v2SectionTitle}>{t('stripSectionTitle', lang)}</Text>
            <LiveStrip
              item={stripItem}
              loading={stripLoading}
              lang={lang}
              dutyStatus={dutyRosterStatus}
              onPressEvent={handleStripPress}
              onDismiss={dismissStripItem}
              onPressDuty={onShowDutyList}
              dutyRef={dutyBannerRef}
            />

            {/* ─── Sık kullandıkların ──────────────────────────────────────
                The heading sits here rather than inside FavouritesRow so all three
                section headings on this screen share ONE type token and cannot drift.
                Safe for the same reason it was safe for the strip: the row has no empty
                branch — the auto-fill pool is every visible tile (visibleServiceIds), far more
                than eight, so this heading can never be left standing over nothing.

                ⚠ THESE EIGHT TILES ALSO REMAIN IN THE GRID BELOW, AND THAT DUPLICATION IS
                  THE DESIGN. The grid is the app's navigation and must be complete and
                  identical for every user; this row is a per-device shortcut. Removing a
                  favourite from the grid would make the grid's contents depend on
                  behaviour, so two people comparing phones would see different apps. */}
            <View style={s.v2SectionRow}>
              <Text style={[s.v2SectionTitle, s.v2SectionTitleInRow]}>{t('favSectionTitle', lang)}</Text>
              <TouchableOpacity
                onPress={() => setFavEditOpen(true)}
                hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                accessibilityRole="button"
              >
                <Text style={s.v2SectionAction}>{t('favEdit', lang)}</Text>
              </TouchableOpacity>
            </View>
            <FavouritesRow ids={favIds} lang={lang} onPress={openModule} />

            <Text style={s.v2SectionTitle}>{t('homeAllModules', lang)}</Text>
            <ModuleGrid lang={lang} onPress={openModule} />
          </View>
        </ScrollView>

        <WeatherSheet
          visible={weatherOpen}
          weatherData={weatherData}
          lang={lang}
          locale={locale}
          onClose={() => setWeatherOpen(false)}
        />

        <FavouritesEditSheet
          visible={favEditOpen}
          pins={favPins}
          usage={favUsage}
          visibleIds={visibleIds}
          lang={lang}
          onSave={saveFavourites}
          onClose={() => setFavEditOpen(false)}
        />
      </>
    )
  }

  // ─── The redesigned hub (feat/redesign, Home v3) ───────────────────────────
  // Top → bottom: hero (district chip + weather chip, bell) · Oli bar (opens the Oli sheet,
  // which is also the search) · Nöbetçi Eczaneler | Acil Numaralar · tonight banner ·
  // favourites · "Tüm hizmetler". Everything below the hero scrolls under the floating tab
  // bar, so the content pads by its footprint. Coach-mark refs: searchRef → the Oli bar,
  // dutyBannerRef → the tiles row, weatherRef → the weather chip.
  // Tüm hizmetler: every visible module in its category panels, one page deep from Home.
  // The footer ad slot stays on the hub (check-ad-placement.mjs asserts it is not here).
  function renderAllServices() {
    return (
      <>
        <ScreenHeader inset lang={lang} onBack={closeAllServices} title={t('hrAllServices', lang)} adaHeading />
        <ScrollView key="all" {...allMem} showsVerticalScrollIndicator={false}
          contentContainerStyle={{ paddingHorizontal: PAGE_INSET, paddingTop: 8, paddingBottom: tabFootprint + FADE_H + 8 }}>
          <ServicePanels lang={lang} onPress={openModule} unlocked={homeUnlocked} />
        </ScrollView>
      </>
    )
  }

  function renderHubRedesign() {
    const hasUnread = notifications.some(n => !n.read)
    const byId = new Map(visibleIds.map(id => [id, moduleById(id)]))
    const showVeles = VELES && !hideHeaderActions && switches.velesbit !== false
    const compact = showVeles && heroNeedsCompact(frame.height, insets.bottom)
    const heroH = heroHeight(insets.top, compact)
    const tileH = dutyTileNeedsRoom(dutySummary) ? (HOME_LAYOUT ? TRIO_H_ALERT : TILE_H_ALERT) : TILE_H
    const trio = HOME_LAYOUT ? trioMetrics(frame.width) : null
    const cur = weatherData?.current
    const wxPhoto = cur ? weatherPhoto(cur.symbol, isNightNow(weatherData)) : null
    const landmark = HOME_LANDMARK ? resolveLandmark(region, isNightNow(weatherData)) : null
    // Blocks the two layouts show in different places, each written once.
    const veles = showVeles && (
      <View style={{ marginTop: VELES_BANNER_GAP }}>
        <VelesBanner lang={lang} onPress={() => openVeles(lang)} />
      </View>
    )
    // Duyurular: no tile, a banner (Berke 2026-10-11). Nothing at all for production users
    // until the flag flips; dev and ADA Preview show it (constants/redesign.js DUYURULAR).
    const duyurular = DUYURULAR && (
      <View style={{ marginTop: WIDGET_GAP }}>
        <DuyurularBanner lang={lang} onPress={onShowDuyurular} />
      </View>
    )
    const strip = (
      <View style={{ marginTop: WIDGET_GAP }}>
        <StripSlider slides={stripSlides} loading={stripLoading} lang={lang}
          paused={stripPaused} onPress={handleStripPress} onDismiss={dismissStripItem} />
      </View>
    )
    // One prompt at a time: hidden while the tour chip is armed (@trnc_tour_chip).
    const customise = (
      <>
        {customiseDone === false && !tourChipArmed && (
          <CustomiseCard lang={lang}
            onOpen={() => { markCustomiseCardDone(); setCustomiseDone(true); setFavEditOpen(true) }}
            onDismiss={() => { markCustomiseCardDone(); setCustomiseDone(true) }} />
        )}
      </>
    )
    return (
      <>
        <SplashStatusBar style={landmark && !overCanvas && !menuOpen ? landmark.bar : HOME_LAYOUT || overCanvas ? 'dark' : 'light'} />
        {/* keyed: Tüm hizmetler swaps in at the same tree position, and an unkeyed ScrollView would be
            reused with that page's offset */}
        <ScrollView key="hub" {...hubMem} bounces={!landmark} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled"
          scrollEventThrottle={32}
          onScroll={e => {
            hubMem.onScroll(e)
            const y = e.nativeEvent.contentOffset.y
            // New layout without a photo: "over" only means something has scrolled under the status strip.
            const over = y > (landmark ? LANDMARK_STRIP_AFTER : HOME_LAYOUT ? STRIP_LINE_AFTER : heroH - 12)
            if (over !== overCanvas) setOverCanvas(over)
            if (HOME_LAYOUT) return   // no Oli bar to pause
            const oli = y < heroH + (showVeles ? VELES_BANNER_BLOCK_H : 0) + 16 + OLI_BAR_H
            if (oli !== oliOnScreen) setOliOnScreen(oli)
          }}
          contentContainerStyle={{ paddingBottom: tabFootprint + FADE_H + 8 }}>
          {!!landmark && <LandmarkPhoto landmark={landmark} />}
          {HOME_LAYOUT ? (
            <HomeTopRow lang={lang} hasUnread={hasUnread} hideActions={hideHeaderActions}
              onShowNotifs={onShowNotifs} onOpenMenu={onOpenMenu} hamburgerRef={hamburgerRef}
              landmark={landmark} onOpenPlace={openPlaceById} />
          ) : (
            <RedesignHero region={region} lang={lang} hasUnread={hasUnread} hideActions={hideHeaderActions}
              onShowNotifs={onShowNotifs} onOpenMenu={onOpenMenu} hamburgerRef={hamburgerRef}
              onOpenPlace={openPlaceById} weatherData={weatherData} onOpenWeather={() => setWeatherOpen(true)}
              weatherRef={weatherRef} compact={compact} />
          )}
          <View style={s.rBelow}>
            {HOME_LAYOUT ? (
              <>
                {strip}
                <View style={{ marginTop: WIDGET_GAP }}>
                  <CityLine lang={lang} region={region} liveRegion={liveRegion} locationDenied={locationDenied}
                    onEnableLocation={onEnableLocation} weatherData={weatherData}
                    onOpenWeather={() => setWeatherOpen(true)} weatherRef={weatherRef} />
                </View>
              </>
            ) : (
              <>
                {veles}
                {!hideHeaderActions && (
                  <View style={{ marginTop: 16 }}>
                    <OliBar lang={lang} onPress={onOpenOli} active={oliOnScreen} barRef={searchRef} />
                  </View>
                )}
              </>
            )}
            <View ref={dutyBannerRef} collapsable={false} style={[s.rWidgets, trio && { gap: trio.gap }]}>
              <View style={s.rCol}>
                <DutyTile summary={dutySummary} lang={lang} onPress={onShowDutyList} onRetry={onRetryDuty} height={tileH} trio={trio} />
              </View>
              <View style={s.rCol}>
                <EmergencyTile lang={lang} onPress={onShowEmergency} height={tileH} trio={trio} />
              </View>
              {!!trio && (
                <View style={s.rCol}>
                  <ThirdTile mod={byId.get(thirdId)} lang={lang} onPress={openModule} height={tileH} trio={trio} userId={followUserId} />
                </View>
              )}
            </View>
            {CHECKIN_DRAW && !!onOpenDraw && <DrawWinnerCard session={session} lang={lang} onOpen={onOpenDraw} />}

            {/* Onboarding v2: below the Nöbetçi/Acil tiles (Berke: nothing pushes them down), gone after
                one tap (either target). */}
            {tourChip && !hideHeaderActions && (
              <View style={{ marginTop: WIDGET_GAP }}>
                <TourChip lang={lang} onStart={onStartTour} onDismiss={onDismissTourChip} />
              </View>
            )}

            {HOME_LAYOUT ? <>{customise}{duyurular}{veles}</> : <>{duyurular}{strip}{customise}</>}
            <ServicesHeader lang={lang} onEdit={() => setFavEditOpen(true)} onSeeAll={() => setAllServicesOpen(true)} />
            <FavouritePanel ids={favIds} modules={byId} lang={lang} onPress={openModule} />
            <AllServicesButton lang={lang} count={visibleIds.filter(id => !ON_HOME_TOP.has(id)).length} onPress={() => setAllServicesOpen(true)} />

            {/* The Home footer slot (list_bottom, home): moved here from renderHubV2 at go-live
                (1.3.0). check-ad-placement.mjs pins it inside renderHubRedesign, after the AllServicesButton. */}
            <HomeListBottomSlot lang={lang} onNavigate={openAdRoute} />
          </View>
        </ScrollView>

        {/* The solid strip under the status bar once the photo is gone. The new layout without a landmark
            photo: the strip is always there, and its hairline shows only once content is under it. With one: it fades in on scroll. */}
        {landmark ? (
          <LandmarkStrip key="landmark" shown={overCanvas} style={[s.rStatusStrip, { height: insets.top }]} />
        ) : (HOME_LAYOUT || overCanvas) && (
          <View testID="home-status-strip" pointerEvents="none"
            style={[s.rStatusStrip, !overCanvas && s.rStatusStripRest, { height: insets.top }]} />
        )}

        <WeatherSheet visible={weatherOpen} weatherData={weatherData} lang={lang} locale={locale}
          photo={wxPhoto?.source} onClose={() => setWeatherOpen(false)} />
        <FavouritesEditSheet visible={favEditOpen} pins={favPins} usage={favUsage} visibleIds={visibleIds}
          third={HOME_LAYOUT ? thirdId : undefined}
          lang={lang} onSave={saveFavourites} onClose={() => setFavEditOpen(false)} />
      </>
    )
  }

  function renderSearchResults() {
    if (!globalQuery.trim()) return null
    // (Redesigned Home searches in OliSearchSheet, which has its own error state.)
    if (isSearching) {
      return (
        <View style={s.searchResultsWrap}>
          <ActivityIndicator size="small" color={colors.primary} style={{ paddingVertical: 20 }} />
        </View>
      )
    }
    if (globalResults.length === 0) {
      return (
        <View style={s.searchResultsWrap}>
          <Text style={s.searchNoResults}>{t('noResultsTitle', lang)}</Text>
        </View>
      )
    }
    return (
      <View style={s.searchResultsWrap}>
        {globalResults.map((item, idx) => {
          const meta = RESULT_META[item.module] ?? { icon: 'search-outline', tint: 'service' }
          const tint = TINTS[meta.tint]
          return (
            <TouchableOpacity key={item.id + idx} style={s.searchResultRow} onPress={() => handleResultPress(item)} activeOpacity={0.75}>
              <View style={[s.searchResultIcon, { backgroundColor: tint.bg }]}>
                <Ionicons name={meta.icon} size={18} color={tint.fg} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={s.searchResultTitle} numberOfLines={1}>{item.title}</Text>
                {!!item.subtitle && <Text style={s.searchResultSub} numberOfLines={1}>{item.subtitle}</Text>}
              </View>
              <Ionicons name="chevron-forward" size={14} color={colors.textSecondary} />
            </TouchableOpacity>
          )
        })}
      </View>
    )
  }

  function renderHub() {
    return (
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={s.hubContent} keyboardShouldPersistTaps="handled">
        {renderWeather()}

        <View ref={searchRef} style={s.hubSearchBar}>
          <Feather name="search" size={16} color={colors.textSecondary} />
          <TextInput
            style={s.searchInput}
            value={globalQuery}
            onChangeText={setGlobalQuery}
            placeholder={t('hubSearchPlaceholder', lang)}
            placeholderTextColor={colors.textSecondary}
            returnKeyType="search"
            clearButtonMode="while-editing"
          />
          {globalQuery.length > 0 && (
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('uiClearSearch', lang)} onPress={() => { setGlobalQuery(''); setGlobalResults([]) }}>
              <Feather name="x" size={15} color={colors.textSecondary} />
            </TouchableOpacity>
          )}
        </View>

        {renderSearchResults()}

        {!globalQuery.trim() && <>
          <TouchableOpacity ref={dutyBannerRef} style={s.medicalTile} onPress={onShowDutyList} activeOpacity={0.85}>
            <View style={s.medicalTileLeft}>
              <View style={[s.medicalTileIcon, { backgroundColor: TINTS.urgent.bg }]}>
                <Ionicons name="medical-outline" size={26} color={TINTS.urgent.fg} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={s.medicalTileTitle}>{t('tonightDuty', lang)}</Text>
                <Text style={s.medicalTileSub} numberOfLines={1}>{t('hubDutySub', lang)}</Text>
              </View>
            </View>
            <Ionicons name="chevron-forward" size={18} color={TINTS.urgent.fg} />
          </TouchableOpacity>

          <View style={s.quickRow}>
            <TouchableOpacity style={s.quickBtn} onPress={() => setShowFacilityList(true)} activeOpacity={0.8}>
              <View style={[s.quickIcon, { backgroundColor: TINTS.urgent.bg }]}>
                <Ionicons name="medkit-outline" size={22} color={TINTS.urgent.fg} />
              </View>
              <Text style={s.quickLabel} numberOfLines={2}>{t('hubMedicalTitle', lang)}</Text>
            </TouchableOpacity>

            <TouchableOpacity style={s.quickBtn} onPress={onShowEmergency} activeOpacity={0.8}>
              <View style={[s.quickIcon, { backgroundColor: TINTS.urgent.bg }]}>
                <Ionicons name="call-outline" size={22} color={TINTS.urgent.fg} />
              </View>
              <Text style={s.quickLabel} numberOfLines={2}>{t('menuEmergency', lang)}</Text>
            </TouchableOpacity>

            <TouchableOpacity style={s.quickBtn} onPress={onShowEvents} activeOpacity={0.8}>
              <View style={[s.quickIcon, { backgroundColor: TINTS.lifestyle.bg }]}>
                <Ionicons name="calendar-outline" size={22} color={TINTS.lifestyle.fg} />
              </View>
              <Text style={s.quickLabel} numberOfLines={2}>{t('menuEvents', lang)}</Text>
            </TouchableOpacity>
          </View>

          <View style={s.moduleGrid}>
            {MODULES.filter(mod => (mod.id !== 'garages' || garagesTileVisible)
                                && (mod.id !== 'towing'  || MODULE_FLAGS.towing)).map(mod => (
              <TouchableOpacity
                key={mod.id}
                style={s.moduleCard}
                onPress={moduleHandlers[mod.id]}
                activeOpacity={0.8}
              >
                <View style={[s.moduleIcon, { backgroundColor: TINTS[mod.tint].bg }]}>
                  <Ionicons name={mod.icon} size={24} color={TINTS[mod.tint].fg} />
                </View>
                <Text style={s.moduleLabel} numberOfLines={2}>{t(mod.labelKey, lang)}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </>}
      </ScrollView>
    )
  }

  function renderFacilityList() {
    const specList = activeType
      ? (SPECIALTIES_BY_TYPE[activeType] || []).filter(sp =>
          facilities.some(f => Array.isArray(f.specialty) ? f.specialty.includes(sp) : f.specialty === sp)
        )
      : []

    // ─── Redesign (S3) — the LIST only ──────────────────────────────────────────
    // The gate's safety lives in the shell (BackButton / hideHeaderActions / no hub), which
    // this branch does not touch: it renders inside the same shell, under the same header.
    // Same data (`listed`), same filters with the same meaning, same handlers and URLs.
    if (REDESIGN) {
      const rosterOk = dutyRosterStatus === DUTY_FRESH
      const rosterPartial = dutyRosterStatus === DUTY_PARTIAL
      const filtered = !!(searchText || activeType || activeSpecialty)
      return (
        <View style={fr.sheet}>
          <View style={fr.top}>
            <OnPhotoLabel style={fr.titlePill} textStyle={[fr.title, headingFace(lang)]} numberOfLines={0} maxFontSizeMultiplier={1.25} accessibilityRole="header">{t('medIntroTitle', lang)}</OnPhotoLabel>
            <OnPhotoLabel style={fr.sub} numberOfLines={0}>{t('medIntroSub', lang)}</OnPhotoLabel>
            <View style={fr.search}>
              <Feather name="search" size={18} color={colors.textSecondary} />
              <TextInput
                style={fr.searchInput}
                value={searchText}
                onChangeText={setSearchText}
                placeholder={t('searchPlaceholder', lang)}
                placeholderTextColor={colors.textSecondary}
                returnKeyType="search"
                clearButtonMode="while-editing"
              />
              {searchText.length > 0 && (
                <IconButton icon="close" iconSize={18} color={colors.textSecondary} onPress={() => setSearchText('')} accessibilityLabel={t('accomClear', lang)} />
              )}
            </View>
          </View>

          {/* The pharmacy chip NAVIGATES to the roster (never a selected look); open and
              my-language stay on/off chips (2026-09-28). Type + specialty are the dropdowns. */}
          <FilterBar>
            <TouchableOpacity style={[fr.chip, openOnly && fr.chipOn]} onPress={() => setOpenOnly(v => !v)}
              accessibilityRole="switch" accessibilityState={{ checked: openOnly }}>
              <Feather name="clock" size={14} color={openOnly ? colors.primaryDark : colors.textSecondary} />
              <Text style={[fr.chipText, openOnly && fr.chipTextOn]}>{t('open', lang)}</Text>
            </TouchableOpacity>
            <FilterDropdown
              label={t('ddType', lang)}
              lang={lang}
              options={['clinic', 'hospital', 'dentist'].map(type => ({
                value: type, label: t({ clinic: 'clinics', hospital: 'hospitals', dentist: 'dentists' }[type], lang),
              }))}
              value={activeType}
              onChange={v => { setActiveType(v); setActiveSpecialty(null) }}
            />
            {specList.length > 0 && (
              <FilterDropdown
                label={t('ddSpecialty', lang)}
                lang={lang}
                options={specList.map(sp => ({ value: sp, label: t(sp, lang) }))}
                value={activeSpecialty}
                onChange={setActiveSpecialty}
              />
            )}
            <TouchableOpacity style={[fr.chip, langFilter && fr.chipOn]} onPress={() => setLangFilter(v => !v)}
              accessibilityRole="switch" accessibilityState={{ checked: langFilter }}>
              <Ionicons name="language-outline" size={14} color={langFilter ? colors.primaryDark : colors.textSecondary} />
              <Text style={[fr.chipText, langFilter && fr.chipTextOn]}>{t('myLang', lang)}</Text>
            </TouchableOpacity>
            <TouchableOpacity style={fr.chip} onPress={() => onShowDutyList?.()} accessibilityRole="button">
              <ModuleIcon mod={moduleById('duty')} size={14} color={colors.textSecondary} />
              <Text style={fr.chipText}>{t('chipDutyPharmacies', lang)}</Text>
              <Ionicons name="chevron-forward" size={14} color={colors.textSecondary} />
            </TouchableOpacity>
          </FilterBar>

          <FlatList
            {...listMem}
            data={listed}
            keyExtractor={item => item.id}
            showsVerticalScrollIndicator={false}
            style={{ flex: 1 }}
            contentContainerStyle={fr.list}
            keyboardShouldPersistTaps="handled"
            ListHeaderComponent={(
              <>
                {/* Same three titles / two subs as legacy. A roster that is not fresh must
                    never read as healthy, so it gets the alert ink and border. */}
                <TouchableOpacity
                  style={[fr.duty, !rosterOk && fr.dutyAlert]}
                  onPress={onShowDutyList}
                  activeOpacity={0.85}
                  accessibilityRole="button"
                >
                  <View style={[fr.dutyIcon, rosterOk && { backgroundColor: CAT.health.bg }]}>
                    {rosterOk
                      ? <ModuleIcon mod={moduleById('duty')} size={20} color={CAT.health.ink} />
                      : <Ionicons name="alert-circle-outline" size={20} color={CAT.health.ink} />}
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={[fr.dutyTitle, !rosterOk && { color: colors.dangerInk }]}>
                      {t(rosterOk ? 'tonightDuty' : rosterPartial ? 'dutyBannerPartialTitle' : 'dutyBannerStaleTitle', lang)}
                    </Text>
                    <Text style={fr.dutySub}>{t(rosterOk ? 'allRegions' : 'dutyBannerStaleSub', lang)}</Text>
                  </View>
                  <Ionicons name="chevron-forward" size={18} color={rosterOk ? colors.textSecondary : colors.dangerInk} />
                </TouchableOpacity>
                {/* A failed refresh over rows we still hold: say so, keep the rows. */}
                {facilityLoadError && facilities.length > 0 && (
                  <View style={fr.inlineErr}>
                    <InlineAlert message={t('facilityLoadError', lang)} />
                    <Button variant="text" icon="refresh" title={t('uiRetry', lang)} onPress={onRetry} />
                  </View>
                )}
                {locationDenied && (onEnableLocation
                  ? <LocationOffRow lang={lang} canAsk={locationCanAsk} onEnable={onEnableLocation} style={fr.locRow} />
                  : <OnPhotoLabel style={fr.note} numberOfLines={0}>{t('enableLocation', lang)}</OnPhotoLabel>)}
              </>
            )}
            ListEmptyComponent={facilityLoadError && facilities.length === 0 ? (
              <ErrorState message={t('facilityLoadError', lang)} onRetry={onRetry} lang={lang} />
            ) : (
              <EmptyState
                icon={filtered ? 'search-outline' : 'medical-outline'}
                category="health"
                title={t(filtered ? 'noResultsTitle' : 'noFacilitiesTitle', lang)}
                message={t(filtered ? 'noResultsBody' : 'noFacilitiesBody', lang)}
              />
            )}
            renderItem={({ item }) => {
              const isOpen = isOpenNow(item, dutyWindows)
              const isDuty = item.id === dutyFacilityId
              const isFav  = favorites.has(item.id)
              const rating = facilityRatings[item.id]
              const spec = item.specialty?.length
                ? (Array.isArray(item.specialty) ? item.specialty.map(sp => t(sp, lang)).join(' · ') : t(item.specialty, lang))
                : null
              const actions = [
                item.phone ? {
                  kind: 'call',
                  onPress: () => Linking.openURL(`tel:${item.phone.replace(/\s+/g, '')}`),
                  accessibilityLabel: `${t('call', lang)} ${item.phone}`,
                } : null,
                {
                  kind: 'directions',
                  onPress: () => Linking.openURL(
                    item.latitude != null
                      ? `https://maps.google.com/?q=${item.latitude},${item.longitude}`
                      : item.address
                        ? `https://maps.google.com/?q=${encodeURIComponent(item.address)}`
                        : `https://maps.google.com/?q=${encodeURIComponent(item.name)}`
                  ),
                },
              ].filter(Boolean)
              // No "Bookable" badge: it was hardcoded English and claimed a booking flow
              // that 20261003 removed. Verified stays — it is the admin-set flag.
              return (
                <ListCard
                  title={item.name}
                  subtitle={[t(item.type, lang), spec].filter(Boolean).join(' · ')}
                  leading={item.cover_image_url ? { uri: item.cover_image_url }
                    : item.logo_url ? { uri: item.logo_url }
                    : { icon: TYPE_ION_R[item.type] || 'medical-outline', category: 'health' }}
                  badge={isDuty ? t('onDuty', lang) : null}
                  meta={[
                    item._dist != null ? { icon: 'navigate-outline', text: `${item._dist.toFixed(1)} km` } : null,
                    isOpen != null ? { icon: 'time-outline', text: t(isOpen ? 'open' : 'closed', lang), tone: isOpen ? 'ok' : 'warn' } : null,
                    rating ? { icon: 'star', text: `${rating.avg} (${rating.count})` } : null,
                    item.verified ? { icon: 'shield-checkmark', text: t('verified', lang), tone: 'ok' } : null,
                    item.address ? { icon: 'location-outline', text: item.address } : null,
                  ]}
                  onPress={() => item.provider_id ? onSelectFacility(item) : onUnclaimedFacility(item)}
                  lang={lang}
                  style={fr.card}
                >
                  <View style={fr.actions}>
                    <ContactBar actions={actions} lang={lang} style={{ flex: 1 }} />
                    <IconButton
                      icon={isFav ? 'heart' : 'heart-outline'}
                      color={isFav ? colors.danger : colors.textSecondary}
                      onPress={() => onToggleFavorite(item.id)}
                      accessibilityLabel={t('favourites', lang)}
                    />
                  </View>
                </ListCard>
              )
            }}
          />
        </View>
      )
    }

    return (
      <View style={{ flex: 1 }}>
        <MascotIntroCard
          module="health_facilities"
          title={t('medIntroTitle', lang)}
          subtitle={t('medIntroSub', lang)}
          style={s.medIntroCard}
        />
        <View style={s.searchBar}>
          <Feather name="search" size={16} color={colors.textSecondary} />
          <TextInput
            style={s.searchInput}
            value={searchText}
            onChangeText={setSearchText}
            placeholder={t('searchPlaceholder', lang)}
            placeholderTextColor={colors.textSecondary}
            returnKeyType="search"
            clearButtonMode="while-editing"
          />
          {searchText.length > 0 && (
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('uiClearSearch', lang)} onPress={() => setSearchText('')}>
              <Feather name="x" size={15} color={colors.textSecondary} />
            </TouchableOpacity>
          )}
        </View>

        <View style={s.filterBar}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.filterBarContent}>
            <TouchableOpacity
              style={[s.toggleChip, openOnly && s.toggleChipOpen]}
              onPress={() => setOpenOnly(v => !v)}
            >
              <Feather name="clock" size={12} color={openOnly ? colors.success : colors.textSecondary} />
              <Text style={[s.toggleChipText, openOnly && { color: colors.success }]}>{t('open', lang)}</Text>
            </TouchableOpacity>
            {activeType && (
              <TouchableOpacity style={s.activeFilterPill} onPress={() => { setActiveType(null); setActiveSpecialty(null) }}>
                <TypeSVGIcon type={activeType} size={11} color={colors.primary} />
                <Text style={s.activeFilterPillText}>{t(activeType, lang)}</Text>
                <Feather name="x" size={10} color={colors.primary} />
              </TouchableOpacity>
            )}
            {activeSpecialty && (
              <TouchableOpacity style={s.activeFilterPill} onPress={() => setActiveSpecialty(null)}>
                <Text style={s.activeFilterPillText}>{t(activeSpecialty, lang)}</Text>
                <Feather name="x" size={10} color={colors.primary} />
              </TouchableOpacity>
            )}
            {langFilter && (
              <TouchableOpacity style={s.activeFilterPill} onPress={() => setLangFilter(false)}>
                <Ionicons name="language-outline" size={11} color={colors.primary} />
                <Text style={s.activeFilterPillText}>{t('myLang', lang)}</Text>
                <Feather name="x" size={10} color={colors.primary} />
              </TouchableOpacity>
            )}
          </ScrollView>
          <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('uiFilters', lang)} accessibilityState={{ expanded: !!showFilters }}
            style={[s.filterToggleBtn, showFilters && s.filterToggleBtnActive]}
            onPress={() => setShowFilters(v => !v)}
          >
            <Feather name="sliders" size={14} color={showFilters ? colors.primary : colors.textSecondary} />
          </TouchableOpacity>
        </View>

        {showFilters && (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={s.typeRow}
            contentContainerStyle={s.typeRowContent}
          >
            {/* The pharmacy chip NAVIGATES; every other chip FILTERS (2026-08-28).
                Unclaimed pharmacies left the directory, so filtering by 'pharmacy' would
                now match 0 rows — an empty list under a chip the user just deliberately
                tapped, which reads as broken. ADA's pharmacy offering IS the duty roster,
                so the chip goes there and is labelled for what it opens rather than what
                it would have filtered. It never takes the active/selected style: it is
                not a filter state, so it must not look like one. */}
            {/* Tür + Uzmanlık are dropdowns (chip rows → dropdowns). The pharmacy chip still
                NAVIGATES to the duty roster and "my language" is an on/off toggle, so both
                stay chips (Berke, 2026-09-28). */}
            <FilterDropdown
              label={t('ddType', lang)}
              lang={lang}
              options={['clinic', 'hospital', 'dentist'].map(type => ({
                value: type, label: t({ clinic: 'clinics', hospital: 'hospitals', dentist: 'dentists' }[type], lang),
              }))}
              value={activeType}
              onChange={v => { setActiveType(v); setActiveSpecialty(null) }}
              style={{ marginRight: 8 }}
            />
            {specList.length > 0 && (
              <FilterDropdown
                label={t('ddSpecialty', lang)}
                lang={lang}
                options={specList.map(sp => ({ value: sp, label: t(sp, lang) }))}
                value={activeSpecialty}
                onChange={setActiveSpecialty}
                style={{ marginRight: 8 }}
              />
            )}
            <TouchableOpacity
              style={s.typeChip}
              onPress={() => onShowDutyList?.()}
            >
              <TypeSVGIcon type="pharmacy" size={14} color={colors.textSecondary} />
              <Text style={s.typeChipText}>{t('chipDutyPharmacies', lang)}</Text>
              <Ionicons name="chevron-forward" size={12} color={colors.textSecondary} />
            </TouchableOpacity>
            <View style={s.chipDivider} />
            <TouchableOpacity
              style={[s.toggleChip, langFilter && s.toggleChipLang]}
              onPress={() => setLangFilter(v => !v)}
            >
              <Ionicons name="language-outline" size={12} color={langFilter ? colors.accent : colors.textSecondary} />
              <Text style={[s.toggleChipText, langFilter && { color: colors.accent }]}>{t('myLang', lang)}</Text>
            </TouchableOpacity>
          </ScrollView>
        )}

        {/* The banner was UNCONDITIONAL, which was worse than silence: with an empty
            roster it invited the user in and the next screen denied them. It now tells
            the truth up front and still opens the list, where the KTEB fallback lives. */}
        {(() => {
          const rosterOk = dutyRosterStatus === DUTY_FRESH
          // THIN, NOT STALE. 'Duty list isn't current' is false on a partial day — the
          // list IS current, it just does not cover the country — and a user who taps
          // through to a notice saying something different trusts neither. Styling stays
          // the alert variant (the point is that it must not read as healthy); only the
          // title changes. The sub, 'Tap for the current list', is a call to action
          // rather than a claim about staleness, so it still reads correctly.
          const rosterPartial = dutyRosterStatus === DUTY_PARTIAL
          return (
            <TouchableOpacity
              style={[s.dutyBanner, !rosterOk && s.dutyBannerStale]}
              onPress={onShowDutyList}
              activeOpacity={0.8}
            >
              <View style={s.dutyBannerLeft}>
                <View style={[s.dutyBannerIconWrap, !rosterOk && s.dutyBannerIconWrapStale]}>
                  <Ionicons
                    name={rosterOk ? 'medical-outline' : 'alert-circle-outline'}
                    size={20}
                    color={rosterOk ? colors.accent : colors.danger}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[s.dutyBannerTitle, !rosterOk && { color: colors.danger }]}>
                    {t(rosterOk ? 'tonightDuty'
                      : rosterPartial ? 'dutyBannerPartialTitle'
                      : 'dutyBannerStaleTitle', lang)}
                  </Text>
                  <Text style={s.dutyBannerSub}>
                    {t(rosterOk ? 'allRegions' : 'dutyBannerStaleSub', lang)}
                  </Text>
                </View>
              </View>
              <Ionicons name="chevron-forward" size={18} color={rosterOk ? colors.accent : colors.danger} />
            </TouchableOpacity>
          )
        })()}

        {facilityLoadError && facilities.length > 0 && (
          <View style={s.errorRow}>
            <Text style={s.locationNote}>{t('facilityLoadError', lang)}</Text>
            <TouchableOpacity onPress={onRetry} style={s.retryBtn}>
              <Text style={s.retryBtnText}>{t('tryAgain', lang)}</Text>
            </TouchableOpacity>
          </View>
        )}
        {locationDenied && <Text style={s.locationNote}>{t('enableLocation', lang)}</Text>}

        <FlatList
          {...listMem}
          data={listed}
          keyExtractor={item => item.id}
          showsVerticalScrollIndicator={false}
          style={{ flex: 1 }}
          contentContainerStyle={s.listContent}
          ListEmptyComponent={(
            <View style={s.emptyWrap}>
              <View style={s.emptyBlurBubble}>
                <BlurView intensity={85} tint="light" style={StyleSheet.absoluteFill} />
                {/* A failed load is never "no facilities" — say it failed and offer retry. */}
                {facilityLoadError && facilities.length === 0 ? (
                  <ErrorState message={t('facilityLoadError', lang)} onRetry={onRetry} lang={lang} style={{ paddingVertical: 0 }} />
                ) : searchText || activeType || activeSpecialty ? (
                  <>
                    <Ionicons name="search-outline" size={44} color={colors.border} style={{ marginBottom: 16 }} />
                    <Text style={s.emptyTitle}>{t('noResultsTitle', lang)}</Text>
                    <Text style={s.emptyBody}>{t('noResultsBody', lang)}</Text>
                  </>
                ) : (
                  <>
                    <Text style={s.emptyIcon}>🏥</Text>
                    <Text style={s.emptyTitle}>{t('noFacilitiesTitle', lang)}</Text>
                    <Text style={s.emptyBody}>{t('noFacilitiesBody', lang)}</Text>
                  </>
                )}
              </View>
            </View>
          )}
          renderItem={({ item }) => {
            const isOpen = isOpenNow(item, dutyWindows)
            const tc     = typeColors[item.type] || typeColors.clinic
            const isDuty = item.id === dutyFacilityId
            const isFav  = favorites.has(item.id)
            return (
              <TouchableOpacity
                activeOpacity={0.75}
                style={[s.card, isDuty && s.dutyCard, !item.provider_id && s.cardUnclaimed]}
                onPress={() => item.provider_id ? onSelectFacility(item) : onUnclaimedFacility(item)}
              >
                {item.cover_image_url
                  ? <RemoteImage source={{ uri: item.cover_image_url }} style={s.cardCover} resizeMode="cover" />
                  : null
                }
                <View style={s.cardBody}>
                  {isDuty && (
                    <View style={s.dutyCardBadge}>
                      <Text style={s.dutyLabel}>{t('onDuty', lang)}</Text>
                    </View>
                  )}
                  <View style={s.cardMain}>
                    <View style={[s.typeIcon, { backgroundColor: tc.bg }]}>
                      {item.logo_url
                        ? <RemoteImage placeholderColor="transparent" source={{ uri: item.logo_url }} style={{ width: 36, height: 36, borderRadius: 8 }} resizeMode="contain" />
                        : <TypeSVGIcon type={item.type} size={22} color={tc.text} />
                      }
                    </View>
                    <View style={s.cardContent}>
                      <View style={s.cardTop}>
                        <View style={s.cardNameRow}>
                          <Text style={s.facilityName} numberOfLines={1}>{item.name}</Text>
                        </View>
                        {item._dist != null && <Text style={s.distanceText}>{item._dist.toFixed(1)} km</Text>}
                      </View>
                      <View style={s.badgeRow}>
                        <View style={[s.typeBadge, { backgroundColor: tc.bg }]}>
                          <Text style={[s.typeBadgeText, { color: tc.text }]}>{t(item.type, lang)}</Text>
                        </View>
                        {item.verified && (
                          <View style={s.verifiedBadge}>
                            <Ionicons name="shield-checkmark" size={10} color="#fff" />
                            <Text style={s.verifiedBadgeText}>{t('verified', lang)}</Text>
                          </View>
                        )}
                        {/* "Not yet on ADA" retired 2026-08-28. Every row that still
                            reaches this list is a subscriber (provider_id) or a state
                            facility (sector='public'), so the badge described nothing.
                            A public hospital simply shows no badge — it has no
                            opening_hours, so isOpen is null. */}
                        {isOpen != null && (
                          <View style={[s.statusBadge, isOpen ? s.openBadge : s.closedBadge]}>
                            <Text style={[s.statusText, isOpen ? s.openText : s.closedText]}>
                              {isOpen ? t('open', lang) : t('closed', lang)}
                            </Text>
                          </View>
                        )}
                        {isAvailableToday(item.availability) && (
                          <View style={s.bookableBadge}>
                            <Feather name="calendar" size={10} color={colors.primary} />
                            <Text style={s.bookableBadgeText}>Bookable</Text>
                          </View>
                        )}
                      </View>
                      {item.specialty?.length ? (
                        <Text style={s.specialtyText} numberOfLines={1}>
                          {Array.isArray(item.specialty)
                            ? item.specialty.map(sp => t(sp, lang)).join(' · ')
                            : t(item.specialty, lang)
                          }
                        </Text>
                      ) : null}
                      {item.address ? <Text style={s.addressText} numberOfLines={1}>{item.address}</Text> : null}
                      {facilityRatings[item.id] && (
                        <View style={s.ratingRow}>
                          <Ionicons name="star" size={11} color="#F5A623" />
                          <Text style={s.ratingText}> {facilityRatings[item.id].avg} ({facilityRatings[item.id].count})</Text>
                        </View>
                      )}
                      {item.phone ? (
                        <TouchableOpacity
                          style={s.callPill}
                          onPress={() => Linking.openURL(`tel:${item.phone.replace(/\s+/g, '')}`)}
                          activeOpacity={0.7}
                        >
                          <Feather name="phone" size={11} color={colors.accent} />
                          <Text style={s.callPillText}>{item.phone}</Text>
                        </TouchableOpacity>
                      ) : null}
                      {isDuty ? (
                        <TouchableOpacity
                          style={s.directionsPill}
                          onPress={() => Linking.openURL(
                            item.latitude != null
                              ? `https://maps.google.com/?q=${item.latitude},${item.longitude}`
                              : item.address
                                ? `https://maps.google.com/?q=${encodeURIComponent(item.address)}`
                                : `https://maps.google.com/?q=${encodeURIComponent(item.name)}`
                          )}
                          activeOpacity={0.7}
                        >
                          <Feather name="navigation" size={11} color={colors.primary} />
                          <Text style={s.directionsPillText}>{t('getDirections', lang)}</Text>
                        </TouchableOpacity>
                      ) : null}
                    </View>
                    <View style={s.cardActions}>
                      <TouchableOpacity accessibilityRole="button" accessibilityLabel={t(isFav ? 'uiFavRemove' : 'uiFavAdd', lang)} onPress={() => onToggleFavorite(item.id)} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                        <Ionicons name={isFav ? 'heart' : 'heart-outline'} size={18} color={isFav ? colors.danger : colors.border} />
                      </TouchableOpacity>
                      <Ionicons name="chevron-forward" size={16} color={colors.border} />
                    </View>
                  </View>
                </View>
              </TouchableOpacity>
            )
          }}
        />
      </View>
    )
  }

  // ─── THE V2 HUB HAS A SOLID CANVAS; EVERYTHING ELSE KEEPS THE PHOTO ────────
  //
  // V1 and facility-list mode render inside a full-bleed <ImageBackground>. That was
  // fine when the page was white cards on a photo, and it is NOT fine for a bare-icon
  // grid: the lower rows' labels landed over the sea in auth-bg.png and became
  // unreadable — eSIM, Öğrenci Merkezi and Belediyeler worst of all. Photo-behind-text
  // fails hardest in bright outdoor light, which is exactly when somebody is standing in
  // the street looking for the duty pharmacy tile.
  //
  // So under V2 the photograph is confined to the hero band, which owns its own scrim,
  // and the page below it is a solid warm cream (colors.bgWarm). Grid labels are
  // textPrimary on that: 13.56:1, measured.
  //
  // ⚠ THE BRANCH IS ON THE HUB ONLY. `showFacilityList` keeps the ImageBackground in
  //   BOTH flag states, so the profile gate's read-only directory — which is what that
  //   mode renders — is byte-identical to today whatever HOME_V2_LIVE says.
  // The redesign replaces the HUB here. Facility-list mode — the profile gate's read-only
  // directory — keeps its shell (header, back, hideHeaderActions) in both states; since S3
  // REDESIGN restyles the list INSIDE renderFacilityList() and adds no navigation.
  if (REDESIGN && !showFacilityList) {
    return <PageCanvas>{allServicesOpen ? renderAllServices() : renderHubRedesign()}</PageCanvas>
  }

  const v2Hub = HOME_V2_LIVE && !showFacilityList

  // ─── V2's HUB IS ITS OWN TREE, AND IT HAS TO BE ────────────────────────────
  // The other paths wrap their content in a top-edge SafeAreaView and a horizontally
  // padded container. V2's hero must escape BOTH: it runs under the status bar and to
  // the screen edges, and HomeTopBar applies the safe-area inset itself from inside the
  // photograph. A top-edge SafeAreaView here would leave a strip of canvas above the
  // photo — exactly the separate top bar this pass removed.
  //
  // ⚠ THIS IS THE ONLY PLACE THE TWO TREES DIVERGE. Everything else — V1 hub, facility
  //   list, the profile gate's read-only directory — goes through `shell` below and is
  //   untouched whatever the flag says.
  if (v2Hub) {
    return (
      <View style={s.v2Canvas}>
        {renderHubV2()}
      </View>
    )
  }

  const shellBody = (
      <SafeAreaView style={[s.safe, { backgroundColor: 'transparent' }]} edges={['top']}>
        <View style={s.container}>
          {/* ─── THE HEADER IS V1's, UNCONDITIONALLY ──────────────────────────
              It used to be guarded by `showFacilityList || !HOME_V2_LIVE`. The V2 hub now
              returns before this tree is built, so that condition is true on every path
              that reaches here and the guard only made the invariant harder to see. The
              invariant itself is unchanged and is the safety property of this slice: in
              facility-list mode — which is what the profile gate renders, with the
              BackButton and hideHeaderActions — this header is EXACTLY today's whatever
              the flag says. */}
          <View style={[s.header, showFacilityList && { justifyContent: 'space-between' }]}>
            {showFacilityList ? (
              <BackButton lang={lang} onImage onPress={() => {
                // Under the gate there is no hub to go back TO — revealing it would be
                // the leak this whole arrangement exists to prevent.
                if (forceFacilityList) onExitFacilityList?.()
                else closeFacilityList()
              }} />
            ) : (
              <View style={s.headerLogoWrap} pointerEvents="none">
                <Image source={require('../assets/brand/v2/ada-logo-full.webp')} style={s.headerIcon} resizeMode="contain" />
              </View>
            )}
            {hideHeaderActions ? <View /> : (
              <View style={s.headerRight}>
                <TouchableOpacity style={s.notifBtn} onPress={onShowNotifs}>
                  <Ionicons name="notifications-outline" size={18} color={colors.textSecondary} />
                  {notifications.some(n => !n.read) && <View style={s.notifDot} />}
                </TouchableOpacity>
                <TouchableOpacity ref={hamburgerRef} style={s.hamburgerBtn} onPress={onOpenMenu} accessibilityRole="button" accessibilityLabel={t('uiMenu', lang)}>
                  <Feather name="menu" size={20} color={colors.textPrimary} />
                </TouchableOpacity>
              </View>
            )}
          </View>

          {/* v2Hub returned above, so this is V1's hub or the facility list — never V2. */}
          {showFacilityList ? renderFacilityList() : renderHub()}
        </View>
      </SafeAreaView>
  )

  const shell = (
    <>
      {/* Facility-list mode swaps the hub's sky for the medical-facilities art (full-bleed).
          Redesign: the same SafeAreaView inside ModuleScreen (option B); legacy keeps
          PageBackground. The HEADER is unchanged either way (the gate's safety property). */}
      {showFacilityList && !REDESIGN && <PageBackground topic="medical_facilities" />}
      {showFacilityList && REDESIGN ? <ModuleScreen topic="medical" fullBleed>{shellBody}</ModuleScreen> : shellBody}
    </>
  )

  return (
    <ImageBackground source={require('../assets/auth-bg.png')} style={{ flex: 1 }} resizeMode="cover">
      {shell}
    </ImageBackground>
  )
}

const s = StyleSheet.create({
  safe:      { flex: 1, backgroundColor: colors.bg },
  container: { flex: 1, paddingHorizontal: 16 },
  header:    { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', paddingTop: 16, paddingBottom: 12, position: 'relative' },
  headerLogoWrap: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, justifyContent: 'center', alignItems: 'center' },
  headerIcon:     { width: 110, height: 54 },
  headerRight:    { flexDirection: 'row', alignItems: 'center', gap: 8 },
  notifBtn:       { width: 34, height: 34, borderRadius: 17, backgroundColor: colors.cardBg, justifyContent: 'center', alignItems: 'center' },
  notifDot:       { position: 'absolute', top: 4, right: 4, width: 7, height: 7, borderRadius: 3.5, backgroundColor: colors.danger, borderWidth: 1.5, borderColor: colors.bg },
  hamburgerBtn:   { width: 34, height: 34, borderRadius: 10, backgroundColor: colors.cardBg, justifyContent: 'center', alignItems: 'center' },

  // The V2 page canvas. ONE background surface — cards on top of it are cardBg, as
  // everywhere else in the app. Do not add a second.
  v2Canvas:         { flex: 1, backgroundColor: colors.bgWarm },

  // ─── Redesign (feat/redesign) ───
  // pageTop: PageCanvas's gradient is fixed to the screen and starts at exactly this colour at 0pt,
  // so the strip sits on it with no band; only the hairline marks where content scrolls under.
  rStatusStrip: { position: 'absolute', top: 0, left: 0, right: 0, backgroundColor: colors.pageTop,
                  borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.divider },
  rStatusStripRest: { borderBottomWidth: 0 },
  rBelow:       { paddingHorizontal: PAGE_INSET },
  rWidgets:     { flexDirection: 'row', gap: 12, marginTop: 12 },
  rCol:         { flex: 1 },

  // Hub V2 (HOME_V2_LIVE)
  // No `gap` and no horizontal padding: the hero is full-bleed and the Oli row overlaps
  // it with a negative margin of its own, so a container gap would fight both. Horizontal
  // inset belongs to v2Below; spacing between rows is owned by the rows.
  v2Content:        { paddingBottom: 32 },
  // Everything BELOW the hero. This is where the page's horizontal inset lives, because
  // the hero is the one section that must escape it.
  v2Below:          { paddingHorizontal: 16 },
  v2SearchContent:  { paddingHorizontal: 16, paddingBottom: 32 },
  // ─── THE SECTION HEADING, AND THE SCALE IT SITS IN ────────────────────────
  // 17/700, up from 16/700. The row titles below it (Oli, live strip, Nöbetçi) are all
  // 16/600 now, so at 16/700 a heading and the thing it introduced were the same SIZE and
  // differed only by weight — a distinction too fine to lead a section. The screen's type
  // scale is now four clean steps:
  //
  //     17/700  section heading        Bugün ADA'da · Sık kullandıkların · Tüm modüller
  //     17/600  hero district          the one thing above all sections
  //     16/600  row title              Oli · strip · Nöbetçi
  //     12/400  row subtitle           all three
  //     11/500  grid + shortcut label
  //
  // marginBottom 8, up from 4. Four points under a 17pt bold heading reads as the heading
  // touching its content; the gap above is 24, so 4 made the pair look bottom-heavy.
  v2SectionTitle:   { fontSize: 17, fontFamily: 'Inter_700Bold', color: colors.textPrimary, marginTop: 24, marginBottom: 8 },
  // A heading that carries an action. The MARGINS move to the row so the title and the
  // button share a centre line; the type spec stays in v2SectionTitle and is reused
  // rather than restated, so all three headings on this screen are one definition.
  v2SectionRow:     { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
                      marginTop: 24, marginBottom: 8 },
  v2SectionTitleInRow: { marginTop: 0, marginBottom: 0 },
  // primaryDark rather than primary: this is 13pt text on the warm canvas and primary
  // measures 4.44:1 there, under the 4.5 floor. primaryDark is 6.71:1.
  v2SectionAction:  { fontSize: 13, fontFamily: 'Inter_600SemiBold', color: colors.primaryDark },

  // Hub
  hubContent:       { paddingBottom: 32, gap: 12 },
  quickRow:         { flexDirection: 'row', gap: 10 },
  quickBtn:         { flex: 1, alignItems: 'center', backgroundColor: colors.cardBg, borderRadius: 16, paddingVertical: 14, paddingHorizontal: 8, gap: 8, ...shadow },
  quickIcon:        { width: 46, height: 46, borderRadius: 14, justifyContent: 'center', alignItems: 'center' },
  quickLabel:       { fontSize: 11, fontFamily: 'Inter_700Bold', color: colors.textPrimary, textAlign: 'center' },
  medicalTile:      { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: colors.cardBg, borderRadius: 16, padding: 16, borderWidth: 1, borderColor: colors.primary + '25', ...shadow },
  medicalTileLeft:  { flexDirection: 'row', alignItems: 'center', gap: 14, flex: 1 },
  medicalTileIcon:  { width: 46, height: 46, borderRadius: 14, backgroundColor: colors.primaryLight, justifyContent: 'center', alignItems: 'center', flexShrink: 0 },
  medicalTileTitle: { fontSize: 15, fontFamily: 'Inter_700Bold', color: colors.textPrimary, marginBottom: 2 },
  medicalTileSub:   { fontSize: 12, fontFamily: 'Inter_400Regular', color: colors.textSecondary },
  moduleGrid:       { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  moduleCard:       { width: '47.5%', backgroundColor: colors.cardBg, borderRadius: 16, padding: 14, gap: 10, alignItems: 'center', ...shadow },
  moduleIcon:       { width: 44, height: 44, borderRadius: 13, justifyContent: 'center', alignItems: 'center' },
  moduleLabel:      { fontSize: 13, fontFamily: 'Inter_700Bold', color: colors.textPrimary, textAlign: 'center' },

  // Weather
  weatherCard:        { backgroundColor: colors.cardBg, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 10, ...shadow },
  weatherRow:         { flexDirection: 'row', alignItems: 'center', gap: 8 },
  weatherEmoji:       { fontSize: 20 },
  weatherTemp:        { fontSize: 16, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
  weatherDescInline:  { fontSize: 13, fontFamily: 'Inter_400Regular', color: colors.textSecondary },
  weatherExpandStats: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: colors.border, marginTop: 10 },
  weatherStat:        { fontSize: 12, fontFamily: 'Inter_400Regular', color: colors.textSecondary },
  uvBadge:            { borderRadius: 6, paddingHorizontal: 7, paddingVertical: 3 },
  uvBadgeText:        { fontSize: 11, fontFamily: 'Inter_700Bold', color: '#fff' },
  uvWarnText:         { fontSize: 12, fontFamily: 'Inter_400Regular', color: colors.textSecondary, paddingTop: 8 },
  forecastRow:        { flexDirection: 'row', justifyContent: 'space-between', paddingTop: 10, borderTopWidth: 1, borderTopColor: colors.border, marginTop: 10 },
  forecastDay:        { flex: 1, alignItems: 'center', gap: 3 },
  forecastLabel:      { fontSize: 11, fontFamily: 'Inter_700Bold', color: colors.textSecondary },
  forecastIcon:       { fontSize: 16 },
  forecastMax:        { fontSize: 13, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
  forecastMin:        { fontSize: 12, fontFamily: 'Inter_400Regular', color: colors.textSecondary },

  // Hub global search
  hubSearchBar:       { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.cardBg, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 11, marginBottom: 10, gap: 10, borderWidth: 1, borderColor: colors.border },
  searchResultsWrap:  { backgroundColor: colors.cardBg, borderRadius: 12, marginBottom: 12, borderWidth: 1, borderColor: colors.border, overflow: 'hidden' },
  searchResultRow:    { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.border },
  searchResultIcon:   { width: 34, height: 34, borderRadius: 10, justifyContent: 'center', alignItems: 'center', flexShrink: 0 },
  searchResultTitle:  { fontSize: 14, fontFamily: 'Inter_600SemiBold', color: colors.textPrimary },
  searchResultSub:    { fontSize: 12, fontFamily: 'Inter_400Regular', color: colors.textSecondary, marginTop: 1 },
  searchNoResults:    { fontSize: 14, fontFamily: 'Inter_400Regular', color: colors.textSecondary, textAlign: 'center', paddingVertical: 20 },

  // Facility list controls
  medIntroCard:       { marginBottom: 12 },
  searchBar:          { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.cardBg, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 11, marginBottom: 10, gap: 10, borderWidth: 1, borderColor: colors.border },
  searchInput:        { flex: 1, fontSize: 14, fontFamily: 'Inter_400Regular', color: colors.textPrimary, padding: 0 },
  filterBar:          { flexDirection: 'row', alignItems: 'center', marginBottom: 10 },
  filterBarContent:   { gap: 6, alignItems: 'center', paddingRight: 8 },
  activeFilterPill:   { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 20, borderWidth: 1.5, borderColor: colors.primary, backgroundColor: colors.primaryLight },
  activeFilterPillText: { fontSize: 12, fontFamily: 'Inter_700Bold', color: colors.primary },
  filterToggleBtn:    { width: 34, height: 34, borderRadius: 17, borderWidth: 1.5, borderColor: colors.border, backgroundColor: colors.cardBg, justifyContent: 'center', alignItems: 'center', marginLeft: 6, flexShrink: 0 },
  filterToggleBtnActive: { borderColor: colors.primary, backgroundColor: colors.primaryLight },
  toggleChip:         { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 11, paddingVertical: 6, borderRadius: 20, borderWidth: 1.5, borderColor: colors.border, backgroundColor: colors.cardBg },
  toggleChipText:     { fontSize: 12, fontFamily: 'Inter_700Bold', color: colors.textSecondary },
  toggleChipOpen:     { borderColor: colors.success, backgroundColor: colors.successLight },
  toggleChipLang:     { borderColor: colors.accent, backgroundColor: colors.accentLight },
  typeRow:            { flexGrow: 0, marginBottom: 10 },
  typeRowContent:     { gap: 6, paddingRight: 4, alignItems: 'center' },
  chipDivider:        { width: 1, height: 22, backgroundColor: colors.border, marginHorizontal: 2, alignSelf: 'center' },
  typeChip:           { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 11, paddingVertical: 6, borderRadius: 20, borderWidth: 1.5, borderColor: colors.border, backgroundColor: colors.cardBg },
  typeChipActive:     { borderColor: colors.primary, backgroundColor: colors.primary },
  typeChipText:       { fontSize: 12, fontFamily: 'Inter_700Bold', color: colors.textSecondary },
  typeChipTextActive: { color: '#fff' },
  filterRow:          { marginBottom: 8, flexGrow: 0 },
  filterContent:      { gap: 8, paddingRight: 4, alignItems: 'center' },
  filterChip:         { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 20, borderWidth: 1.5, borderColor: '#C8D3DC', backgroundColor: colors.cardBg },
  filterChipActive:   { borderColor: colors.primary, backgroundColor: colors.primary },
  filterChipText:     { fontSize: 12, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
  filterChipTextActive: { color: '#FFFFFF' },

  // Duty banner (in facility list view)
  dutyBanner:       { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: colors.accentLight, borderRadius: 16, padding: 14, marginBottom: 12, borderWidth: 1, borderColor: colors.accent + '30' },
  dutyBannerStale: { borderColor: colors.danger, backgroundColor: colors.dangerLight },
  dutyBannerIconWrapStale: { backgroundColor: '#fff' },
  dutyBannerLeft:   { flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1 },
  dutyBannerIconWrap: { width: 38, height: 38, borderRadius: 11, backgroundColor: colors.accent + '20', justifyContent: 'center', alignItems: 'center' },
  dutyBannerTitle:  { fontSize: 14, fontFamily: 'Inter_700Bold', color: colors.accent, marginBottom: 2 },
  dutyBannerSub:    { fontSize: 12, fontFamily: 'Inter_400Regular', color: colors.accent + 'AA' },

  // Error / location
  errorRow:     { alignItems: 'center', marginBottom: 10 },
  locationNote: { fontSize: 13, fontFamily: 'Inter_400Regular', color: colors.textSecondary, textAlign: 'center' },
  retryBtn:     { marginTop: 8, paddingHorizontal: 18, paddingVertical: 8, backgroundColor: colors.primary, borderRadius: 10 },
  retryBtnText: { fontSize: 13, fontFamily: 'Inter_700Bold', color: '#fff' },

  // Facility cards
  listContent:      { paddingBottom: 32 },
  card:             { backgroundColor: colors.cardBg, borderRadius: 16, overflow: 'hidden', marginBottom: 10, shadowColor: '#1A2B33', shadowOpacity: 0.18, shadowRadius: 16, shadowOffset: { width: 0, height: 4 }, elevation: 8 },
  cardCover:        { width: '100%', height: 120 },
  cardBody:         { padding: 16 },
  dutyCard:         { borderWidth: 1.5, borderColor: colors.accent },
  dutyCardBadge:    { backgroundColor: colors.accentLight, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3, alignSelf: 'flex-start', marginBottom: 10 },
  dutyLabel:        { fontSize: 11, fontFamily: 'Inter_700Bold', color: colors.accent, letterSpacing: 0.2 },
  cardMain:         { flexDirection: 'row', alignItems: 'center' },
  cardNameRow:      { flexDirection: 'row', alignItems: 'center', gap: 4, flex: 1 },
  cardActions:      { flexDirection: 'column', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginLeft: 6, alignSelf: 'stretch', paddingVertical: 2 },
  callPill:         { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 8, backgroundColor: colors.accentLight, borderRadius: 8, paddingVertical: 5, paddingHorizontal: 10, alignSelf: 'flex-start' },
  callPillText:     { fontSize: 12, fontFamily: 'Inter_700Bold', color: colors.accent },
  directionsPill:   { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 6, backgroundColor: colors.primaryLight, borderRadius: 8, paddingVertical: 5, paddingHorizontal: 10, alignSelf: 'flex-start' },
  directionsPillText: { fontSize: 12, fontFamily: 'Inter_700Bold', color: colors.primary },
  typeIcon:         { width: 46, height: 46, borderRadius: 14, justifyContent: 'center', alignItems: 'center', marginRight: 12, flexShrink: 0 },
  cardContent:      { flex: 1 },
  cardTop:          { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 6 },
  facilityName:     { fontSize: 15, fontFamily: 'Inter_700Bold', color: colors.textPrimary, flex: 1 },
  distanceText:     { fontSize: 12, fontFamily: 'Inter_700Bold', color: colors.primary },
  badgeRow:         { flexDirection: 'row', gap: 6, marginBottom: 6, flexWrap: 'wrap' },
  typeBadge:        { borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3 },
  typeBadgeText:    { fontSize: 11, fontFamily: 'Inter_700Bold', textTransform: 'capitalize' },
  statusBadge:      { borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3 },
  openBadge:        { backgroundColor: colors.successLight },
  closedBadge:      { backgroundColor: colors.dangerLight },
  statusText:       { fontSize: 11, fontFamily: 'Inter_700Bold' },
  openText:         { color: colors.success },
  closedText:       { color: colors.danger },
  specialtyText:    { fontSize: 12, fontFamily: 'Inter_700Bold', color: colors.primary, marginBottom: 3 },
  addressText:      { fontSize: 12, fontFamily: 'Inter_400Regular', color: colors.textSecondary, marginBottom: 4 },
  ratingRow:        { flexDirection: 'row', alignItems: 'center', marginTop: 2 },
  ratingText:       { fontSize: 12, fontFamily: 'Inter_700Bold', color: colors.textSecondary },
  cardUnclaimed:    { opacity: 1 },
  verifiedBadge:    { flexDirection: 'row', alignItems: 'center', gap: 3, borderRadius: 6, paddingHorizontal: 7, paddingVertical: 3, backgroundColor: colors.primary },
  verifiedBadgeText: { fontSize: 10, fontFamily: 'Inter_700Bold', color: '#fff' },
  bookableBadge:    { flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3, backgroundColor: colors.primaryLight },
  bookableBadgeText: { fontSize: 11, fontFamily: 'Inter_700Bold', color: colors.primary },
  emptyWrap:        { flex: 1, alignItems: 'center', justifyContent: 'center', paddingTop: 60, paddingHorizontal: 32 },
  emptyBlurBubble:  { alignItems: 'center', paddingVertical: 32, paddingHorizontal: 28, borderRadius: 24, overflow: 'hidden', position: 'relative' },
  emptyIcon:        { fontSize: 48, marginBottom: 16 },
  emptyTitle:       { fontSize: 17, fontFamily: 'Inter_700Bold', color: colors.textPrimary, textAlign: 'center', marginBottom: 8 },
  emptyBody:        { fontSize: 14, fontFamily: 'Inter_400Regular', color: colors.textSecondary, textAlign: 'center', lineHeight: 21 },
})

// Facility-list redesign (renderFacilityList only).
const TYPE_ION_R = { pharmacy: 'medkit-outline', clinic: 'medical-outline', hospital: 'business-outline', dentist: 'medical-outline' }
const fr = StyleSheet.create({
  // A transparent sheet over the ModuleScreen photo, under the shell's header. The negative margin
  // cancels the shell's 16pt container padding; the cards bring their own gutter.
  sheet:      { flex: 1, marginHorizontal: -16 },
  top:        { flexShrink: 0, paddingHorizontal: 16, paddingTop: 20 },
  title:      { ...TYPE.pageTitle, color: '#FFFFFF' },
  // Russian takes two lines on a 360pt phone; full pill ends would clip its second line.
  titlePill:  { borderRadius: radii.card },
  sub:        { marginTop: 6 },
  search:     { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 14, minHeight: 48, paddingLeft: 14, paddingRight: 2,
                backgroundColor: colors.card, borderRadius: radii.md, borderWidth: 1, borderColor: colors.fieldBorder },
  searchInput:{ flex: 1, ...TYPE.body, color: colors.textPrimary, paddingVertical: 10 },
  chip:       { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: 14, borderRadius: radii.pill,
                borderWidth: 1, borderColor: colors.fieldBorder, backgroundColor: colors.card },
  chipOn:     { borderColor: colors.primary, backgroundColor: colors.primaryLight },
  chipText:   { ...TYPE.small, fontFamily: 'Inter_600SemiBold', color: colors.textPrimary },
  chipTextOn: { color: colors.primaryDark },
  list:       { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 40 },
  duty:       { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 64, padding: 14, marginBottom: 12,
                backgroundColor: CARD_BG, borderRadius: 20, ...elevation.card },
  dutyAlert:  { backgroundColor: CAT.health.bg, borderWidth: 1, borderColor: colors.dangerInk },
  dutyIcon:   { width: 40, height: 40, borderRadius: radii.sm, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.card },
  dutyTitle:  { ...TYPE.rowTitle, color: colors.textPrimary },
  dutySub:    { ...TYPE.small, color: colors.textSecondary },
  inlineErr:  { marginBottom: 12, alignItems: 'flex-start' },
  note:       { alignSelf: 'center', marginBottom: 12 },
  locRow:     { marginBottom: 12 },
  card:       { marginBottom: 10 },
  actions:    { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 12 },
})
