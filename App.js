import { Component, Fragment, useEffect, useState, useRef, useCallback, useMemo, useSyncExternalStore } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { View, Text, Image, FlatList, StyleSheet, ActivityIndicator, TouchableOpacity, Pressable, Platform, TextInput, ScrollView, Linking, Animated, Share, Alert, Modal, Dimensions, AppState } from 'react-native'
import { addBackListener } from './utils/backHandler'
import EdgeSwipeStrip from './components/EdgeSwipeStrip'
import { BlurView } from 'expo-blur'
import * as Notifications from 'expo-notifications'
import * as Device from 'expo-device'
import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import * as Location from 'expo-location'
import { passiveFix, askedFix } from './utils/locationServices'
import { requestWithPrimer, askPrimer, primerStore } from './utils/permissionPrimer'
import PermissionPrimer from './components/PermissionPrimer'
// Deep imports, never the barrels: '@expo-google-fonts/inter' (and the Playfair one) is a barrel
// of top-level requires, so importing ANY name from it bundles every face it has. These six
// are the faces that are registered and rendered; see the note at useFonts below.
import { useFonts } from 'expo-font'
import { Inter_400Regular } from '@expo-google-fonts/inter/400Regular'
import { Inter_500Medium } from '@expo-google-fonts/inter/500Medium'
import { Inter_600SemiBold } from '@expo-google-fonts/inter/600SemiBold'
import { Inter_700Bold } from '@expo-google-fonts/inter/700Bold'
import { PlayfairDisplay_400Regular } from '@expo-google-fonts/playfair-display/400Regular'
import { PlayfairDisplay_700Bold } from '@expo-google-fonts/playfair-display/700Bold'
import { Feather, Ionicons, MaterialCommunityIcons } from '@expo/vector-icons'
import * as Haptics from 'expo-haptics'
import Constants from 'expo-constants'
import { supabase, isGuest } from './lib/supabase'
import { fetchNotifications, notificationRoute, marketplaceListingTarget, createListingTap, adminPushRequest } from './utils/notificationRoute'
import { pushRoute, pushIntake } from './utils/pushRoute'
import { PENDING_GOING_KEY, parsePendingGoing, holdGoingReads } from './utils/eventGoing'
import { parseDuyuruDeepLink } from './constants/duyuruShare'
import { bumpAnnouncementStat } from './utils/duyuruStats'
import { parseEventDeepLink, isEventsListDeepLink } from './constants/eventShare'
import { parseLinkPlaceDeepLink } from './utils/placeLink'
import { bumpEventStat } from './utils/eventStats'
import { getListing as getMarketplaceListing } from './utils/marketplaceApi'
import AccountRequiredSheet from './components/AccountRequiredSheet'
import { colors, typeColors, shadow } from './constants/theme'
import { t, LANGUAGES } from './constants/i18n'
import { SPECIALTIES_BY_TYPE } from './constants/specialties'
import { claimPendingMedals } from './utils/routeMedals'
import { registerFollowPushToken, syncFollowTokenForAccount, canGetMatchPush, LEGACY_GUEST_KEY } from './utils/ktffFollow'
import { askMatchPushOnly, offerHold, clearOldAddress } from './utils/matchPushPrompt'
import { forgetScroll } from './utils/scrollMemory'
import { MODULE_FLAGS, EXPLORE_MAP_LIVE, PROFILE_GATE_LIVE, HOME_V2_LIVE, HS_SELF_REGISTRATION, CONNECTIVITY_LIVE, PET_HOTEL_LIVE , PETS_TIMELINE_LIVE, ROUTE_MEDALS_LIVE, EXPLORE_ROUTES_LIVE, HOTELS_LIVE, LIVE_SCORES_LIVE, GARAGES_LIVE, WELCOME_VIDEO_LIVE } from './constants/flags'
import { REDESIGN, CHECKINS, EVENTS_SOCIAL, EVENT_REMINDER_ASK, EVENTS_ORGANISER, KTFF_FOLLOW, DUYURULAR, EHLIYET, EATERY, OLI_CHAT, CARS, MARKETPLACE } from './constants/redesign'
import { pushCarsLayer, layerKey, RENTAL_ONLY } from './constants/cars'
import { isAdultForOrder, orderPushCode } from './constants/eatery'
import { viewerIsAdult } from './utils/eventViews'
import { FloatingTabBar, PageCanvas } from './components/ui'
import { font, type as typeTokens } from './constants/theme'
import BootSplash, { SPLASH_AVAILABLE, SPLASH_ON, SPLASH_LAUNCH_BAR, claimSplash, applySplashPreviewLink } from './components/BootSplash'
import { REGION_TO_DUTY } from './constants/regions'
import { EXPLORE_REVIEW } from './utils/exploreReview'
import ScreenHeader from './components/ScreenHeader'
import { promosAllowed } from './constants/homeStrip'
import {
  CURRENT_PROFILE_SCHEMA_VERSION, GATE_EXEMPT_MODULES,
} from './constants/profileGate'
import { REGIONS, weatherPointFor } from './constants/regions'
import { LEGAL_VERSION, needsStudentHubTerms } from './constants/legal'
import StudentHubTermsGate from './screens/StudentHubTermsGate'
import { shouldShowPolicyNotice } from './utils/policyNoticeRules'
import { readPendingConsent, clearPendingConsent } from './utils/pendingConsent'
import { decidePendingConsent } from './utils/pendingConsentRules'
import { resolveRegion } from './utils/resolveRegion'
import AuthScreen from './screens/AuthScreen'
import FacilityProfileScreen from './screens/FacilityProfileScreen'
import ProviderScreen from './screens/ProviderScreen'
import ProviderOnboardingScreen from './screens/ProviderOnboardingScreen'
import MapScreen from './screens/MapScreen'
import ExploreMapScreen from './screens/ExploreMapScreen'
import { dutyWindowsFor } from './utils/dutyFacilityMatch'
import AdminScreen from './screens/AdminScreen'
import ProfileScreen from './screens/ProfileScreen'
import ProfileSetupScreen from './screens/ProfileSetupScreen'
import AgeIneligibleScreen from './screens/AgeIneligibleScreen'
import DutyListScreen from './screens/DutyListScreen'
import EventsScreen from './screens/EventsScreen'
import OrganizerScreen from './screens/OrganizerScreen'
import AccommodationScreen from './screens/AccommodationScreen'
import HotelsScreen from './screens/HotelsScreen'
import EstateAgentOnboardingScreen from './screens/EstateAgentOnboardingScreen'
import EstateAgentDashboardScreen from './screens/EstateAgentDashboardScreen'
import HomeServiceDashboardScreen from './screens/HomeServiceDashboardScreen'
import Avatar from './components/Avatar'
import HomeServicesScreen from './screens/HomeServicesScreen'
import JobPostingsScreen from './screens/JobPostingsScreen'
import TransportScreen from './screens/TransportScreen'
import DuyurularScreen from './screens/DuyurularScreen'
import InsuranceScreen from './screens/InsuranceScreen'
import GroomingScreen from './screens/GroomingScreen'
import GaragesScreen from './screens/GaragesScreen'
import TowingScreen from './screens/TowingScreen'
import EhliyetScreen from './screens/EhliyetScreen'
import CarsScreen from './screens/CarsScreen'
import CarDetailScreen from './screens/CarDetailScreen'
import CarPostScreen from './screens/CarPostScreen'
import MyCarsScreen from './screens/MyCarsScreen'
import MyEventsScreen from './screens/MyEventsScreen'
import EventFormScreen from './screens/EventFormScreen'
import { clearLocalEventDrafts } from './utils/eventDraft'
import OrganiserAgeSheet from './components/events/OrganiserAgeSheet'
import { onAgeSheetRequest } from './utils/orgAgePreview'
import OrganiserHubScreen from './screens/OrganiserHubScreen'
import LinkPlaceScreen from './screens/LinkPlaceScreen'
import DealerScreen from './screens/DealerScreen'
import RentalFirmScreen from './screens/RentalFirmScreen'
import MarketplaceScreen from './screens/MarketplaceScreen'
import EateryScreen from './screens/EateryScreen'
import EsimScreen from './screens/EsimScreen'
import ConnectivityLandingScreen from './screens/ConnectivityLandingScreen'
import ConnectivityOperatorScreen from './screens/ConnectivityOperatorScreen'
import ConnectivityPackageScreen from './screens/ConnectivityPackageScreen'
import ConnectivityStoresScreen from './screens/ConnectivityStoresScreen'
import InsuranceDashboardScreen from './screens/InsuranceDashboardScreen'
import ExploreScreen from './screens/ExploreScreen'
import CheckinFeedScreen from './screens/CheckinFeedScreen'
import ExploreProfileScreen from './screens/ExploreProfileScreen'
import { PET_PARTNERS } from './constants/petPartners'
import PetsHomeScreen from './screens/pets/PetsHomeScreen'
import BringingPetScreen from './screens/pets/BringingPetScreen'
import TimelineCalculatorScreen from './screens/pets/TimelineCalculatorScreen'
import VetDirectoryScreen from './screens/pets/VetDirectoryScreen'
import TravelWithPetScreen from './screens/pets/TravelWithPetScreen'
import OwningPetScreen from './screens/pets/OwningPetScreen'
import PetHotelPartnerScreen from './screens/pets/PetHotelPartnerScreen'
import TutorialCoachMarks from './screens/TutorialCoachMarks'
import PolicyUpdateNotice from './components/PolicyUpdateNotice'
import AppUpdateNotice from './components/AppUpdateNotice'
import { evaluateAppUpdate, snoozeSoftUpdate, openStore, FOREGROUND_RECHECK_MS } from './utils/appUpdate'
import NotificationsScreen from './screens/NotificationsScreen'
import ResetPasswordScreen from './screens/ResetPasswordScreen'
import StartScreen from './screens/StartScreen'
import DutyAlertsScreen from './screens/DutyAlertsScreen'
import DutyReofferSheet from './components/DutyReofferSheet'
import {
  KEY_ONBOARDED, KEY_LANG, KEY_POLICY_SEEN, KEY_PENDING, KEY_DUTY_OFFER, KEY_REOFFER, KEY_TOUR_CHIP, KEY_DIRECT,
  asksDirectly, parseDirect,
  PENDING_SIGNUP, PENDING_DUTY, PENDING_SIGNIN, TOUR_CHIP_ON, OFFER_GRANTED, OFFER_LATER, REOFFER_SHOWN, REOFFER_EVENTS,
  decideOnboardingStep, shouldArmPending, pendingAfterWizard, launchMayRegisterPush, decideReoffer, reofferNoCity,
} from './utils/onboardingState'
import { createDirectPushAsk } from './utils/directPushAsk'
import { requestNotifications, wasDeniedOnce, markDeniedOnce, KEY_NOTIF_DENIED_ONCE } from './utils/notifPermission'
import { KEY_HOME as KEY_CITY_HOME } from './utils/cityWelcomeRules'
import { logOnboardingEvent, isTestDeviceLink, markTestDevice } from './utils/onboardingEvents'
import { loadWithRetry, isNetworkError } from './utils/profileLoad'
import { createProfileRecovery, PROFILE_SCREEN_RETRY_MS } from './utils/profileRecovery'
import { withTimeout } from './utils/withTimeout'
import { CAN_RESET_ONBOARDING, confirmResetOnboarding } from './utils/previewTools'
import { signOutGoogle } from './utils/socialAuth'
import { askEventReminders, resaveEventAddress, resumeEventSettings, eventOnlyHolds, eventAskBlocked, makeClearOld, whenClear, KEY_EVENT_PUSH_ON, KEY_EVENT_SETTINGS_PENDING, KEY_EVENT_ASK_PENDING } from './utils/eventAsk'
import { signOutThisDevice, signOutEverywhere, saveEventPushToken, retryEventForget, reconcileEventOwner, savePushToken, saveGuestPushToken, saveGuestPushLang, saveFollowPushToken, saveFollowPushLang, clearPartnerFollowToken, keepMatchPushOnly, registeredPushToken, endGuestSessionThen } from './utils/signOut'
import HomeScreen, { PLACE_COLS } from './screens/HomeScreen'
import LegalScreen from './screens/LegalScreen'
import NewcomerEssentialsScreen from './screens/NewcomerEssentialsScreen'
import StudentHubScreen from './screens/StudentHubScreen'
import ExchangeRatesScreen from './screens/ExchangeRatesScreen'
import LiveScoresScreen from './screens/LiveScoresScreen'
import DovecProjectsScreen from './screens/DovecProjectsScreen'
import GamesHubScreen from './screens/games/GamesHubScreen'
import XoxGameScreen from './screens/games/XoxGameScreen'
import MemoryMatchScreen from './screens/games/MemoryMatchScreen'
import Game2048Screen from './screens/games/Game2048Screen'
import SudokuScreen from './screens/games/SudokuScreen'
import { haversineKm, parseIsOpen } from './utils/facilityUtils'
import { dutyStatus, localDateKey, DUTY_FRESH } from './utils/dutyStatus'
import {
  evaluateCityWelcome, markWelcomeShown, setCityWelcomeEnabled,
  loadCityWelcomeState, setHomeCity,
} from './utils/cityWelcome'
import CityWelcomeCard from './components/CityWelcomeCard'
import HomeCitySheet from './components/HomeCitySheet'
import CityWelcomeSettings from './components/CityWelcomeSettings'
import { FacilityCardSkeleton, Skeleton } from './components/Skeleton'
import OliGuide from './components/OliGuide'
import OliSearchSheet from './components/OliSearchSheet'
import OliChatSheet, { OliErrorBoundary } from './components/OliChatSheet'
import { EmergencySheet, MunicipalSheet, LanguageSheet, AboutSheet } from './components/shell/Sheets'
import { SettingsGroups, GuestProfile } from './components/shell/Settings'
import { openWorkWithAda } from './utils/workWithAda'
import { ConfirmDialog, ErrorState, BottomSheet, Button } from './components/ui'
import ComingSoonScreen from './components/ComingSoonScreen'
import * as Updates from 'expo-updates'
import BackButton from './components/BackButton'
import SplashStatusBar, { SplashUpContext } from './components/SplashStatusBar'
import { withReadableTitle } from './utils/readableTitle'
import { otaApplyBlocker, openedByPush, OTA_APPLIED_KEY } from './utils/otaLaunchApply'
import { BOOT_SPLASH_KEY, localDay, splashRecord } from './utils/bootSplashDay'

const LAUNCHED_AT = Date.now()
const PUSH_PROJECT_ID = '704d192a-1a80-41f8-ab98-cb3c8f078d7c'
// Screen 2 "Bildirimleri aç": how long Home waits for the token + save after the OS grant.
const DUTY_PUSH_WAIT_MS = 4000
// The second duty-alert offer waits this long after the list closes: the screen beneath renders first,
// and anything it raises (policy notice, city welcome) is then seen and wins.
const REOFFER_SETTLE_MS = 700

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
})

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

// The columns every profile read needs. ONE list: the gate compares
// profile_completed_at and profile_schema_version, so a column present in the initial
// load but missing from the post-wizard refetch would leave the gate reading `undefined`
// and firing forever.
//
// ⚠ THIS LIST IS A HARD DEPENDENCY ON THE MIGRATIONS BEING APPLIED, AND IT IS NOT GATED
//   BY ANY FLAG. A column named here that does not exist in the database makes the whole
//   select return 42703, `data` null, and profile loading broken for EVERY user on the
//   bundle — not just the feature the column belongs to. The four consent columns arrive
//   with 20261016, so that migration must be applied BEFORE the OTA that carries this
//   line, never after. A select list is not a feature and TERMS_CHECKBOX_LIVE does not
//   protect it. The four study columns arrive with 20261024 (applied 2026-09-15; an anon
//   select naming them returned 200 through PostgREST the same day). The wizard needs
//   study_end_year even with the module dark: it is what keeps a graduate's institution
//   through a re-gate.
//
// terms_locale is read by nothing today. It is here so the loaded row carries the whole
// consent record rather than three quarters of it — the flush compares terms_version, the
// toggle reads marketing_opt_in_at, and a future re-acceptance round needs all four
// without a second query. scripts/check-privacy-parity.mjs derives its field list from
// this constant, so each of the four also had to be justified there.
// ► THE FIVE AFFILIATION COLUMNS ARE NOT SELECTED, and removing them was the last thing
//   standing between this build and 20261027. This string feeds BOTH profile loads
//   (below and in the auth listener), so naming a dropped column here is not a degraded
//   screen — it is a 42703 on the only read that produces `profile`, for every user, on
//   every launch. The app would not get past the loading frame.
//
//   Nothing downstream consumed them: grepping the whole client for
//   profile.institution_id / study_start_year / study_end_year / subject_id /
//   student_listing_opt_in found no reader outside the wizard's own seed, which now reads
//   the enrolment instead. student_level STAYS — it is not one of the five, 20261027 does
//   not drop it, and the profile gate still asks for it.
const PROFILE_COLUMNS = 'role, preferred_language, avatar_url, first_name, last_name, display_name, date_of_birth, age_confirmed_at, region, resident_status, student_level, phone, nationality, nationality_code, profile_completed_at, profile_schema_version, age_ineligible, terms_version, terms_accepted_at, terms_locale, marketing_opt_in_at'


// ─── The signup tick, written now that there is a session to write it with ──
//
// utils/pendingConsent.js owns the DECISION — identity, expiry, document version — as a
// pure function with no storage and no clock in it. This owns the WRITE.
//
// ⚠ DELIBERATELY NOT GATED ON TERMS_CHECKBOX_LIVE. It acts on evidence that a tick
//   happened, and a tick can only exist if the flag was true when it was given. Gating
//   the flush would strand a real acceptance on the device the moment the flag went back
//   to false, which is precisely when the record would matter most.
//
// ⚠ error === null IS NOT PROOF THE WRITE LANDED. An update that RLS filters to zero rows
//   comes back without an error, so clearing the entry on `!error` would throw away a tick
//   that was never recorded — this repo has shipped that family of bug before. The write
//   asks for the row back and the entry is cleared only when the returned version is the
//   one we sent. The `owner read` policy is what makes that read-back legitimate.
//
// terms_accepted_at is never sent. Branch (g) of check_profile_name_content would
// overwrite it anyway; not sending it is what makes that impossible to get wrong here.
async function flushPendingConsent(session, profile) {
  const decision = decidePendingConsent({
    pending:         await readPendingConsent(),
    email:           session.user.email,
    currentVersion:  LEGAL_VERSION,
    recordedVersion: profile?.terms_version ?? null,
    now:             Date.now(),
  })
  if (decision.clear) await clearPendingConsent()
  if (!decision.write) return null

  const { data, error } = await supabase.from('profiles')
    .update({ terms_version: decision.version, terms_locale: decision.locale })
    .eq('id', session.user.id)
    .select('terms_version, terms_locale, terms_accepted_at')
    .single()
  if (error || data?.terms_version !== decision.version) return null
  await clearPendingConsent()
  return data
}


// The `map` tab's identity follows EXPLORE_MAP_LIVE, label AND icon together. A tab
// reading "Keşfet" under a folded-map icon is half-swapped, and half-swapped reads as a
// bug rather than a feature. Evaluated once at module load — the flag is a build-time
// constant, so there is nothing to re-render.
const TAB_ITEMS = [
  { key: 'home',       iconOff: 'home-outline',   iconOn: 'home',    labelKey: 'tabHome' },
  {
    key:      'map',
    iconOff:  EXPLORE_MAP_LIVE ? 'compass-outline' : 'map-outline',
    iconOn:   EXPLORE_MAP_LIVE ? 'compass'         : 'map',
    labelKey: EXPLORE_MAP_LIVE ? 'menuExplore'     : 'map',
  },
  { key: 'profile',    iconOff: 'person-outline',  iconOn: 'person',  labelKey: 'tabProfile' },
]

// ─── THREE TABS, THE MIDDLE ONE RAISED ──────────────────────────────────────
//
// Home (flat) · Keşfet (raised) · Profil (flat).
//
// ⚠ THE RAISED BUTTON MUST NOT MAKE THE BAR TALLER. The fold model has been wrong twice in
//   this project, both times on inset handling, and the whole Home layout is measured
//   against `tabBarHeight = 51.2 + max(insets.bottom, 8)`. So the disc OVERHANGS UPWARD out
//   of the bar's box — a negative marginTop on an item whose parent does not clip — and the
//   bar's own height is byte-identical to the four-tab version. Nothing about the fold
//   table changes.
//
// ⚠ AND IT NEVER REACHES DOWN INTO insets.bottom. The overhang is upward only; the bar
//   keeps its `paddingBottom: max(insets.bottom, 8)` untouched, so on three-button
//   navigation (48dp inset) the disc sits exactly as far above the nav bar as the flat
//   labels do. Reaching downward is how a raised button ends up under the gesture pill.
//
// ⚠ IT KEEPS ITS LABEL. An unlabelled compass is less discoverable than the flat tab it
//   replaces, which would defeat the point of raising it.
//
// ⚠ ACTIVE STATE IS NOT CARRIED BY THE DISC ALONE. A raised button usually loses its
//   selected state because the disc looks "on" all the time. Three things change here, the
//   same discipline the grid's tints and the duty card's alert state follow: the disc fills
//   with primary (inactive: cardBg with a primary ring), the glyph inverts to white
//   (inactive: primary), and the label goes primary + Bold (inactive: textSecondary +
//   Regular) — identical to how the flat tabs mark themselves.
//   Measured: white on primary #0E7C7B is 5.01:1; primary on cardBg is 4.85:1; the label's
//   primary on cardBg is the same 4.85:1. All clear their floors.
const RAISED_TAB = 'map'
const RAISE_BY   = 18      // how far the disc's top rises above the bar's own top edge
const DISC       = 52

function BottomTabBar({ activeTab, onTabPress, mapTabRef, lang }) {
  const insets = useSafeAreaInsets()
  return (
    // overflow 'visible' is what lets the disc leave the bar's box on Android. A child that
    // overflows a view carrying `elevation` gets clipped — the OliRow lesson — so the bar
    // keeps its border and background but no elevation, and the disc is a normal child.
    <View style={[tabBar.bar, { paddingBottom: Math.max(insets.bottom, 8) }]}>
      {TAB_ITEMS.map(tab => {
        const active = activeTab === tab.key
        const raised = tab.key === RAISED_TAB
        if (raised) {
          return (
            <TouchableOpacity
              key={tab.key}
              ref={mapTabRef}
              style={tabBar.raisedBtn}
              onPress={() => onTabPress(tab.key)}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              accessibilityLabel={t(tab.labelKey, lang)}
            >
              <View style={[tabBar.disc, active ? tabBar.discActive : tabBar.discIdle]}>
                <Ionicons
                  name={active ? tab.iconOn : tab.iconOff}
                  size={26}
                  color={active ? '#fff' : colors.primary}
                />
              </View>
              <Text style={[tabBar.label, tabBar.raisedLabel, active && tabBar.labelActive]}>
                {t(tab.labelKey, lang)}
              </Text>
            </TouchableOpacity>
          )
        }
        return (
          <TouchableOpacity
            key={tab.key}
            style={tabBar.btn}
            onPress={() => onTabPress(tab.key)}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
          >
            <Ionicons
              name={active ? tab.iconOn : tab.iconOff}
              size={24}
              color={active ? colors.primary : colors.textSecondary}
            />
            <Text style={[tabBar.label, active && tabBar.labelActive]}>{t(tab.labelKey, lang)}</Text>
          </TouchableOpacity>
        )
      })}
    </View>
  )
}

const tabBar = StyleSheet.create({
  // overflow visible so the raised disc can leave the box. No elevation on the bar: an
  // elevated view CLIPS an overflowing child on Android, which is the OliRow lesson.
  bar:        { flexDirection: 'row', backgroundColor: colors.cardBg, borderTopWidth: 1,
                borderTopColor: colors.border, paddingTop: 10, overflow: 'visible' },
  btn:        { flex: 1, alignItems: 'center', gap: 3 },
  // The raised item occupies the SAME flex slot as a flat tab, so the bar's layout and
  // height are unchanged; only its content is lifted. marginTop is negative by exactly
  // RAISE_BY, and marginBottom gives that height back so the row does not grow.
  raisedBtn:  { flex: 1, alignItems: 'center', gap: 3, marginTop: -RAISE_BY - 10,
                marginBottom: -0 },
  disc:       { width: DISC, height: DISC, borderRadius: DISC / 2,
                justifyContent: 'center', alignItems: 'center' },
  // Inactive: a ring, so the button reads as a target rather than as "on". Active: filled.
  discIdle:   { backgroundColor: colors.cardBg, borderWidth: 2, borderColor: colors.primary },
  discActive: { backgroundColor: colors.primary },
  raisedLabel:{ marginTop: 1 },
  label:      { fontSize: 11, fontFamily: 'Inter_400Regular', color: colors.textSecondary },
  labelActive:{ fontFamily: 'Inter_700Bold', color: colors.primary },
})

// Gate the Welcome Video drawer row until a real video (and its playback tech)
// exists. Kept false so the row does not render — flip to true once wired.
// ─── Redesign helpers (module scope, so nothing here can meet the TDZ rule) ───
// The floating bar covers content; Keşfet and Profil keep their docked-bar layout by
// padding for it. Home scrolls under the bar and pads its own content.
// The closing time of the user's own duty district, else the most common one today.
// open_until varies by district (00:00 in the four big towns, 22:00 Lefke/İskele, 20:00
// Karpaz, 19:00 Mesarya — scripts/gen-duty-roster-sql.mjs), so one island-wide "until"
// would be wrong somewhere.
function dutyUntilFor(rows, region) {
  if (!rows?.length) return null
  const own = (REGION_TO_DUTY[region] ?? [])[0]
  const mine = own && rows.find(r => r.region === own)?.open_until
  const pick = mine || (() => {
    const n = {}
    for (const r of rows) if (r.open_until) n[r.open_until] = (n[r.open_until] || 0) + 1
    return Object.entries(n).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
  })()
  return pick ? String(pick).slice(0, 5) : null
}

// One repeatable drawer row. Defined at module level so it never remounts with
// the parent. Each item: { key, iconSet, icon, labelKey, onPress, danger? }.
function DrawerRow({ item, lang }) {
  const Icon = item.iconSet === 'feather' ? Feather : Ionicons
  const color = item.danger ? colors.danger : colors.textPrimary
  return (
    <TouchableOpacity style={styles.menuItem} onPress={item.onPress}>
      <Icon name={item.icon} size={20} color={color} />
      <Text style={[styles.menuItemText, item.danger && { color: colors.danger }]}>{t(item.labelKey, lang)}</Text>
    </TouchableOpacity>
  )
}

// Centered sheet rendered as a root-level absolute overlay, NOT a <Modal>.
// A native Modal opens its own window above the whole React root, so the Ask Oli
// floating button can never be drawn or tapped over one — no zIndex reaches it.
// Anything Oli must stay reachable from (Emergency, Municipalities) belongs here
// instead, in the same hierarchy as the FAB, where stacking is ours to control.
// Same pattern as CityWelcomeCard / HomeCitySheet.
function SheetOverlay({ onDismiss, children }) {
  const fade = useRef(new Animated.Value(0)).current

  useEffect(() => {
    Animated.timing(fade, { toValue: 1, duration: 180, useNativeDriver: true }).start()
  }, [fade])

  return (
    <Animated.View style={[styles.sheetOverlay, { opacity: fade }]} pointerEvents="box-none">
      <Pressable style={StyleSheet.absoluteFill} onPress={onDismiss} />
      {children}
    </Animated.View>
  )
}

class BLErrorBoundary extends Component {
  state = { hasError: false }
  static getDerivedStateFromError() { return { hasError: true } }
  render() {
    if (this.state.hasError) {
      return (
        REDESIGN ? (
          <PageCanvas>
          <View style={{ flex: 1, padding: 24, alignItems: 'center', justifyContent: 'center' }}>
            <SplashStatusBar style="dark" />
            <Text style={{ fontSize: 17, lineHeight: 22, fontFamily: font.bold, color: colors.textPrimary, marginBottom: 8, textAlign: 'center' }}>
              {t('hrCrashTitle', this.props.lang)}
            </Text>
            <Text style={{ fontSize: 14, lineHeight: 20, fontFamily: font.regular, color: colors.textSecondaryOnPage, textAlign: 'center', marginBottom: 24 }}>
              {t('hrCrashBody', this.props.lang)}
            </Text>
            <TouchableOpacity onPress={() => this.setState({ hasError: false })} accessibilityRole="button"
              style={{ minHeight: 48, paddingHorizontal: 20, justifyContent: 'center', backgroundColor: colors.primary, borderRadius: 12 }}>
              <Text style={{ color: colors.onPrimary, fontFamily: font.semibold, fontSize: 15 }}>{t('back', this.props.lang)}</Text>
            </TouchableOpacity>
          </View>
          </PageCanvas>
        ) : (
        <View style={{ flex: 1, padding: 24, backgroundColor: '#F7F8FA', alignItems: 'center', justifyContent: 'center' }}>
          <Text style={{ fontSize: 16, fontFamily: 'Inter_700Bold', color: colors.textPrimary, marginBottom: 8 }}>Something went wrong</Text>
          <Text style={{ fontSize: 14, color: colors.textSecondary, textAlign: 'center', marginBottom: 24 }}>Please go back and try again.</Text>
          <TouchableOpacity onPress={() => this.setState({ hasError: false })} style={{ padding: 14, backgroundColor: '#0E7C7B', borderRadius: 12 }}>
            <Text style={{ color: '#fff', fontFamily: 'Inter_700Bold' }}>Go Back</Text>
          </TouchableOpacity>
        </View>
        )
      )
    }
    return this.props.children
  }
}

const WX_COACH_WAIT_MS = 3000
const WX_COACH_PENDING = '@trnc_coach_wx_pending'

// A place hidden as a duplicate of another (20261155, Güzelyurt): a heart saved on the
// hidden row follows the kept one, since favourites live only on the device.
const MERGED_PLACE_IDS = {
  '613c310f-c118-4668-9ea1-e5b4494164e9': '9f14da0c-e9a2-4489-81e2-20973b662942',
}

// The profile read failed every retry (a network blip right after sign-in): a Retry, never a spinner for good.
// offline: the failure was a timeout or a failed fetch, shown from the FIRST failed attempt while the retries
// continue behind it; the screen leaves on its own when one succeeds or the app comes back to the foreground.
function ProfileLoadFailedScreen({ lang, onRetry, offline }) {
  return (
    <PageCanvas>
      <SplashStatusBar style="dark" />
      <SafeAreaView style={{ flex: 1, justifyContent: 'center' }} edges={['top', 'bottom']}>
        <ErrorState lang={lang} message={t(offline ? 'profileLoadOffline' : 'profileLoadFailed', lang)} onRetry={onRetry} />
      </SafeAreaView>
    </PageCanvas>
  )
}

export default function App() {
  // ─── FOUR INTER WEIGHTS, AND TWO OF THEM ARE A BUG FIX ────────────────────
  //
  // 500Medium and 600SemiBold were added for the Home V2 type scale (grid labels 500;
  // chip / Oli / duty titles 600). Registering them ALSO repairs sixteen references that
  // were already in the codebase and had never once rendered:
  // screens/games/* and HomeScreen's `searchResultTitle` all name Inter_600SemiBold, and
  // React Native cannot find an unregistered family — it silently substitutes the
  // platform default (Roboto on Android) with no error anywhere. So those surfaces have
  // been drawing in the wrong TYPEFACE, not merely the wrong weight, since they were
  // written. They now draw in real Inter SemiBold.
  //
  // ⚠ A FAMILY NAME THAT IS NOT LOADED FAILS SILENTLY. It is the same class of defect as
  //   the missing `s.mascot` style and the wordmark's `contain` box — a value that is not
  //   what anyone thinks it is, with nothing to say so. If a new weight is used anywhere,
  //   it must be added HERE in the same commit. `npm run home:check` asserts that for the
  //   components/home files.
  //
  // ─── COST: 40 BYTES. MEASURED, AND NOT WHAT IT LOOKS LIKE ─────────────────
  //
  // The obvious estimate is 342,892 + 343,632 = ~0.67 MB of TTF added to every user's
  // next OTA download. It is wrong, and only an export says so: two `npx expo export
  // --platform android` runs across this exact change gave 40,846,810 B before and
  // 40,846,850 B after — a 40-byte difference, all of it in the JS bundle, with the
  // 90-file asset set BYTE-IDENTICAL between the two.
  //
  // Because `@expo-google-fonts/inter`'s index.js is a barrel of eighteen top-level
  // `require('./400Regular/Inter_400Regular.ttf')` statements. Importing ANY name from it
  // pulls in ALL of them at bundle time, whatever useFonts is handed. So every Inter and
  // Playfair weight has been shipping since the first build; registering two more only
  // added them to a JS object that already had the files behind it.
  //
  // ⚠ WHICH MEANS THE REAL NUMBER IS THE ONE NOBODY WAS LOOKING FOR: 30 font faces are
  //   bundled, 8.45 MB in total, and 24 of them — 6.69 MB — are never registered and can
  //   never render. That is dead weight in every install and every OTA.
  //   FIXED in redesign S6 (2026-10-01) with deep imports at the top of this file. Measured
  //   by two `expo export --platform android` runs from clean copies of the same commit:
  //   47,844 KB → 41,244 KB, 51 → 27 .ttf assets (the 24 unregistered faces; the 27 left
  //   are the six registered faces, Manrope, Roboto and the icon fonts). App.js was the
  //   only import site of either barrel.
  //
  // Do not restate these figures from memory — re-export and diff. The reason this
  // comment is right is that somebody ran the two exports, not that the arithmetic looked
  // convincing; the arithmetic looked convincing and was off by four orders of magnitude.
  const [fontsLoaded] = useFonts({
    Inter_400Regular, Inter_500Medium, Inter_600SemiBold, Inter_700Bold,
    PlayfairDisplay_400Regular, PlayfairDisplay_700Bold,
    // ─── Manrope, for the tile-label comparison behind TILE_FONT_MANROPE ─────
    // A DIRECT require of one file in assets/fonts — NOT an @expo-google-fonts barrel.
    // That is deliberate: the barrel is why registering two Inter weights cost 40 bytes
    // while 6.69 MB of unrenderable faces were already in the bundle. This adds exactly
    // one file, and its size is the whole delta.
    //
    // It is loaded whatever the flag says, because useFonts cannot be called
    // conditionally — a hook may not sit behind a boolean. The flag chooses which family
    // ModuleTile NAMES, not which files exist.
    Manrope_500Medium: require('./assets/fonts/Manrope-Medium.ttf'),
    // Google's sign-in button guideline names Roboto Medium. Same single-file pattern as
    // Manrope, not a barrel; Android OEM system fonts are not reliably Roboto.
    Roboto_500Medium: require('./assets/fonts/Roboto-Medium.ttf'),
  })
  const [session, setSession] = useState(undefined)
  const [facilities, setFacilities] = useState([])
  const [loading, setLoading] = useState(true)
  const [userLocation, setUserLocation] = useState(null)
  const [locationDenied, setLocationDenied] = useState(false)
  // Redesign: can the OS still ask? false = permanently denied → the screens offer "Ayarları aç";
  // true (never asked, or "Şimdi değil") → they offer the explanation + OS pop-up again.
  const [locationCanAsk, setLocationCanAsk] = useState(true)
  // Bumped by the notifications inbox's "Bildirimleri aç" (a tap → the explanation shows again).
  const [pushRetry, setPushRetry] = useState(0)
  const pushPrimerVariant = useRef(null)
  const pushRetryRef = useRef(0)
  pushRetryRef.current = pushRetry
  const matchOnlyAtRetry = useRef(null)   // the pushRetry value at which Canlı Skor's question was asked: no general registration until a new tap
  const enableLocation = useCallback(async () => {
    if (!locationCanAsk) { Linking.openSettings().catch(() => {}); return }
    const r = await requestWithPrimer('location')
    setLocationCanAsk(r.canAskAgain)
    if (r.status !== 'granted') return
    const loc = await askedFix(Location.Accuracy.Balanced)   // a tap: may ask to turn device location on
    if (loc) { setUserLocation(loc.coords); setLocationDenied(false) }
  }, [locationCanAsk])
  // Back from Settings with location now allowed: pick it up without a relaunch.
  useEffect(() => {
    if (!REDESIGN || !locationDenied) return
    const sub = AppState.addEventListener('change', async st => {
      if (st !== 'active') return
      try {
        const { status, canAskAgain } = await Location.getForegroundPermissionsAsync()
        setLocationCanAsk(canAskAgain !== false)
        if (status !== 'granted') return
        const loc = await passiveFix(Location.Accuracy.Balanced)
        if (loc) { setUserLocation(loc.coords); setLocationDenied(false) }
      } catch {}
    })
    return () => sub.remove()
  }, [locationDenied])
  const [dutyFacilityId, setDutyFacilityId] = useState(null)
  // Roster health for the Home banner. Read from duty_list — the table DutyListScreen
  // already depends on — so the banner can stop promising a list that is not there.
  // This does NOT settle which table is authoritative; that decision is still open.
  const [dutyRosterStatus, setDutyRosterStatus] = useState(DUTY_FRESH)
  // ─── Redesign: the duty tile's own view of the same read ────────────────────
  // `loaded` is what the old default could not say: dutyRosterStatus STARTS as fresh, so
  // until the query answers every consumer is told the roster is healthy. The tile shows
  // bones until loaded, and a real error (not "0 pharmacies") when the fetch fails.
  // Rows are today's { region, open_until } — ~13 a day — so the tile can name the closing
  // time of the user's own district. `date` lets a foreground after midnight re-read.
  const [dutyToday, setDutyToday] = useState({ loaded: false, error: false, rows: [], date: null })
  // Today's duty windows by facility id: during its window a duty pharmacy counts as OPEN for
  // Şimdi açık and the Home open badge/filter, whatever its regular hours say (isOpenNow).
  const dutyWindows = useMemo(() => dutyWindowsFor(dutyToday.rows, facilities, dutyToday.date),
    [dutyToday.rows, dutyToday.date, facilities])
  const [dutyRetry, setDutyRetry] = useState(0)
  // Home's "Yürüyüş Rotaları" tile opens the Keşfet tab straight into routes mode. Cleared
  // whenever the tab bar is used, so a later plain visit opens the map as usual.
  const [mapRoutesMode, setMapRoutesMode] = useState(false)
  // Same for events mode (the Explore landing's "Bu hafta" section), cleared with it.
  const [mapEventsMode, setMapEventsMode] = useState(false)
  const [mapEventRange, setMapEventRange] = useState(null)   // the weekend push: events mode on 'Bu hafta sonu'
  // City welcome: the pending decision, plus the region each deep-linked screen
  // should open pre-filtered to. Cleared on that screen's back, so a later manual
  // open is not still filtered to a city the user has since left.
  const [cityWelcome, setCityWelcome] = useState(null)
  const [exploreBeachRegion, setExploreBeachRegion] = useState(null)
  const [eventsDistrict, setEventsDistrict] = useState(null)
  const [dutyRegion, setDutyRegion] = useState(null)
  const [detectedRegion, setDetectedRegion] = useState(null)
  const [showHomeCityAsk, setShowHomeCityAsk] = useState(false)
  const [showCitySettings, setShowCitySettings] = useState(false)
  const [selectedFacility, setSelectedFacility] = useState(null)
  const [profile, setProfile] = useState(null)
  const [activeTab, setActiveTab] = useState('home')
  const [showDutyList, setShowDutyList] = useState(false)
  // Onboarding v2 S4, the one-time second offer: 'later' | 'existing' while the sheet is up, else null.
  // dutyFromPushRef: the open list came from a push tap (never offered then). reofferBlockedRef: anything
  // that rules the sheet out right now, recomputed every render and read after the async checks.
  const [dutyReoffer, setDutyReoffer] = useState(null)
  const [reofferNoCityCopy, setReofferNoCityCopy] = useState(false)   // fixed when the sheet is decided, so the copy never changes mid-read
  const dutyFromPushRef = useRef(false)
  const reofferBlockedRef = useRef(true)
  const reofferCheckingRef = useRef(false)
  const reofferBusyRef = useRef(false)
  const eventAskBlockedRef = useRef(true)
  const reofferResolvedRef = useRef(false)
  // Closers that bypass closeDutyList (Oli, city links) must not leave a push mark for the next visit.
  useEffect(() => { if (!showDutyList) dutyFromPushRef.current = false }, [showDutyList])
  // One-shot: Oli's clinic card asks Home to open its facility list (Home-local state). Home
  // opens it and clears this, so a later return to the Home tab does not reopen the list.
  const [openFacilityList, setOpenFacilityList] = useState(false)
  const [onboarded, setOnboarded] = useState(null)
  // Onboarding v2 (utils/onboardingState.js): KEY_PENDING as read at mount, then kept in step with storage.
  // undefined = not read yet (boot waits for it); null = none.
  const [onbPending, setOnbPending] = useState(undefined)
  // This device's notification permission, read once per session while 'signin' is pending (null = not yet).
  // Never refreshed while Screen 2 is up: its own OS prompt would flip the decision under it.
  const [signinPerm, setSigninPerm] = useState(null)
  // KEY_DIRECT parsed (Android 13+ asks the phone's own question on Screen 2): a started question keeps Screen 2 up after a kill.
  const [dutyDirect, setDutyDirect] = useState(null)
  const directAskRef = useRef(null)
  // profiles.region when it is a region: the weather fallback reads it from inside load()'s closure.
  const profileRegionRef = useRef(null)
  // Screen 2's stored outcome (KEY_DUTY_OFFER), read with KEY_PENDING and kept in step on every write: the
  // launch push registration reads it, and only ever after onbPending is set.
  const dutyOfferRef = useRef(null)
  // The same value as state, for the inbox's "Bildirimleri aç" row (OS granted but 'later' still stored).
  const [dutyOffer, setDutyOffer] = useState(null)
  function rememberDutyOffer(value) {
    if (value === OFFER_GRANTED) matchOnlyAtRetry.current = null   // duty alerts turned on: the match-only hold is over
    // a general yes wins over event-only: the stored yes and every pending step go, or a later return from Settings / a launch would turn the general
    // yes into event-only and a silent re-save would take the profile address away
    if (value === OFFER_GRANTED && EVENT_REMINDER_ASK) {
      for (const k of [KEY_EVENT_PUSH_ON, KEY_EVENT_SETTINGS_PENDING, KEY_EVENT_ASK_PENDING]) AsyncStorage.removeItem(k).catch(() => {})
    }
    dutyOfferRef.current = value; setDutyOffer(value)
  }
  // Whose row `profile` is: on a session switch without a sign-out the previous row is still held until the
  // new one loads, and Screen 2's routing must not decide on it.
  const [profileUid, setProfileUid] = useState(null)
  const [profileLoadFailedUid, setProfileLoadFailedUid] = useState(null)   // uid whose profile read failed every retry
  const [bootSplashDone, setBootSplashDone] = useState(false)
  // While the boot splash is up, nothing may open over it: an RN Modal is its own native
  // window and draws above any View, so each launch-time sheet/notice below waits for this.
  // null until claimSplash() answers: the clip plays on the first cold start of the local day and
  // after a new build or OTA; any other cold start skips it (false) and launches as before.
  const [splashPlay, setSplashPlay] = useState(SPLASH_ON && SPLASH_AVAILABLE ? null : false)
  useEffect(() => {
    if (splashPlay !== null) return
    // An embedded launch carries its build's own update id too: a new store build with the same
    // version still counts as new.
    const build = Updates.isEmbeddedLaunch ? `embedded-${Updates.runtimeVersion}-${Updates.updateId ?? ''}` : Updates.updateId
    claimSplash(build).then(setSplashPlay)
  }, [])
  const splashUp = splashPlay !== false && !bootSplashDone
  // The bar style the splash wants ('light' on the Christmas teal), reported by BootSplash; SplashStatusBar follows it.
  const [splashBarStyle, setSplashBarStyle] = useState(SPLASH_LAUNCH_BAR)
  // Read by the launch OTA apply below (utils/otaLaunchApply.js).
  const touchedRef = useRef(false)
  const sheetUpRef = useRef(false)
  const splashPlayRef = useRef(splashPlay)
  splashPlayRef.current = splashPlay
  const splashUpRef = useRef(splashUp)
  splashUpRef.current = splashUp
  // Policy-update notice (utils/policyNoticeRules.js). `policySeen` is undefined until read.
  const [policySeen, setPolicySeen] = useState(undefined)
  const [returningDevice, setReturningDevice] = useState(false)
  const [pendingLang, setPendingLang] = useState('English')
  const [facilityRatings, setFacilityRatings] = useState({})
  const [notifications, setNotifications] = useState([])
  const [showNotifs, setShowNotifs] = useState(false)
  // Pending Bandabuliya listing tap from Bildirimler; cancelled whenever Bildirimler closes, however that happens.
  const listingTapRef = useRef(createListingTap())
  useEffect(() => { if (!showNotifs) listingTapRef.current.cancel() }, [showNotifs])
  const [providerFacility, setProviderFacility] = useState(undefined)
  const [pendingClaim, setPendingClaim] = useState(undefined)
  const [ownsGarage, setOwnsGarage] = useState(false) // drives the dark-launched garages tile for owners (see gate)
  const [unclaimedFacility, setUnclaimedFacility] = useState(null)
  const [favorites, setFavorites] = useState(new Set())
  const [placeFavorites, setPlaceFavorites] = useState(new Set())   // Explore places — SEPARATE from `favorites` (ada_fav_places), no type discriminator to corrupt the facility Saved tab
  const [showPasswordReset, setShowPasswordReset] = useState(false)
  const [showWelcome, setShowWelcome] = useState(true)
  const [authMode, setAuthMode] = useState('login')
  const [gateKey, setGateKey] = useState(null)
  // Profile completion gate. `gateHealthList` is the read-only health directory reached
  // from the wizard's emergency button; `profileGateKey` drives the sheet shown when a
  // gated user taps a write action on one of the exempt screens.
  const [gateHealthList, setGateHealthList] = useState(false)
  const [profileGateKey, setProfileGateKey] = useState(null)
  const [deviceRegion, setDeviceRegion] = useState(null)
  // Where the device IS, re-read on cold start and every background -> active (the City
  // Welcome check). Separate from detectedRegion because a check that gets NO fix must
  // keep the last known district, while detectedRegion collapses "no fix" to null.
  const [liveRegion, setLiveRegion] = useState(null)
  const [facilityLoadError, setFacilityLoadError] = useState(false)
  const [notifsLoading, setNotifsLoading] = useState(false)
  const [retryCount, setRetryCount] = useState(0)
  const [loadStalledUid, setLoadStalledUid] = useState(null)   // uid whose loading/profile state held for 45 s
  const [profileLoadOffline, setProfileLoadOffline] = useState(false)   // the failed read was a network failure
  const [weatherData, setWeatherData] = useState(null)
  const weatherKeyRef = useRef(null)
  const [showMenu, setShowMenu] = useState(false)
  const [showEmergencyModal, setShowEmergencyModal] = useState(false)
  // Store-update popup. DECLARED HERE, with the other useState calls, because the content
  // selector reads updateTier — and a const declared BELOW the selector reads `undefined`
  // inside it under Hermes, with no error. See the Android gotcha in CLAUDE.md.
  const [updateTier, setUpdateTier] = useState(null)
  const [updateLatestVersion, setUpdateLatestVersion] = useState(null)
  const [showMunicipalModal, setShowMunicipalModal] = useState(false)
  const [expandedMuni, setExpandedMuni] = useState(null)
  const [showEvents, setShowEvents] = useState(false)
  const [showAccommodation, setShowAccommodation] = useState(false)
  const [showHotels, setShowHotels] = useState(false)
  const [hotelsQuery, setHotelsQuery] = useState('')   // set by a Keşfet hotel pin: Oteller opens searched to it
  const [showPets, setShowPets] = useState(false)
  const [showHomeServices, setShowHomeServices] = useState(false)
  const [showJobPostings,  setShowJobPostings]  = useState(false)
  const [showExploreBeach, setShowExploreBeach] = useState(false)
  const [showExplore, setShowExplore] = useState(false)   // the full Explore module tile (dark until MODULE_FLAGS.explore)
  const [showCheckinFeed, setShowCheckinFeed] = useState(false)   // Keşfet tab → Check-in'ler (CHECKINS)
  // Set by the wizard's Google/Apple under-13 branch AFTER delete_own_account succeeded and
  // before it signs out, so the notice replaces the welcome screen that SIGNED_OUT would show.
  // Session state is right here, unlike the flag path: the account no longer exists, so
  // there is nothing a relaunch could escape back into.
  const [ageDeletedNotice, setAgeDeletedNotice] = useState(false)
  const [adminPreview, setAdminPreview] = useState(null)                 // null | 'explore' | 'exploreMap' (dev review) | 'studentHub' | 'dovec'. Admins never reach HomeScreen /
                                                                         // the customer module chain (role-first branch below), so any admin preview
                                                                         // surface is entered from AdminScreen via this single gate — one condition,
                                                                         // not a per-surface boolean.
  // Döveç admin preview only: null = follow the app language. Preview-local (never written to a profile, storage or the DB); reset when the preview closes.
  const [dovecPreviewLang, setDovecPreviewLang] = useState(null)
  const prevAdminPreview = useRef(null)
  useEffect(() => {
    if (prevAdminPreview.current === 'dovec' && adminPreview !== 'dovec') setDovecPreviewLang(null)
    prevAdminPreview.current = adminPreview
  }, [adminPreview])
  const [adminOpen, setAdminOpen] = useState(null)                       // admin push → AdminScreen tab/view; `at` makes a repeat tap re-fire
  const [selectedExplorePlace, setSelectedExplorePlace] = useState(null) // Explore profile drill-down — sole place-profile state (frozen beaches flow removed in Slice 5 pt B)
  const [showTransport, setShowTransport] = useState(false)
  const [showDuyurular, setShowDuyurular] = useState(false)
  const [duyuruOpenId, setDuyuruOpenId] = useState(null)   // ada://duyuru/<id> → DuyurularScreen opens that card; cleared once it has
  const [showInsurance, setShowInsurance] = useState(false)
  const [showLegal, setShowLegal] = useState(false)
  const [showGrooming, setShowGrooming] = useState(false)
  const [showGarages, setShowGarages] = useState(false)
  const [showTowing, setShowTowing] = useState(false)
  const [showEhliyet, setShowEhliyet] = useState(false)
  // Araçlar: the list, plus the detail / dealer pages stacked over it (constants/cars.js pushCarsLayer).
  const [showCars, setShowCars] = useState(false)
  const [carsStack, setCarsStack] = useState([])
  useEffect(() => { if (!showCars) setCarsStack([]) }, [showCars])
  const openCarsLayer = layer => setCarsStack(st => pushCarsLayer(st, layer))
  const closeCarsLayer = () => setCarsStack(st => st.slice(0, -1))
  const [carsMineReload, setCarsMineReload] = useState(0)
  // İlan ver / edit: signed-in adults only. The server refuses the rest too (vehicles_guard: NO_DOB / UNDER_18 /
  // UGC_BANNED); checking here first spares somebody a long form that cannot be sent. ADULT_AGE via isAdultForOrder.
  function openCarPost(car = null) {
    if (requireAccount('carsPostAccount')) return
    if (!profile?.date_of_birth) { requireProfileCompletion('carsPostNeedsDob'); return }
    if (!isAdultForOrder(profile.date_of_birth)) { Alert.alert(t('carsPostTitle', lang), t('carsErrUnder18', lang)); return }
    openCarsLayer({ kind: 'post', car })
  }
  function openMyCars() {
    if (requireAccount('carsMineAccount')) return
    openCarsLayer({ kind: 'mine' })
  }
  // After a save: the form closes and İlanlarım is where the listing's status lives, so it opens (or reloads) there.
  function carSaved({ created, photoFailures }) {
    setCarsStack(st => pushCarsLayer(st.filter(l => l.kind !== 'post'), { kind: 'mine' }))
    setCarsMineReload(n => n + 1)
    const body = t(created ? 'carsPostSentBody' : 'carsPostUpdatedBody', lang)
    Alert.alert(t(created ? 'carsPostSentTitle' : 'carsPostUpdatedTitle', lang),
      photoFailures ? `${body}\n\n${t('carsPostPhotoFailed', lang)}` : body)
  }
  // Bandabuliya: null | 'browse' | 'mine' (Profil's İlanlarım row opens straight into the seller's list).
  const [showMarketplace, setShowMarketplace] = useState(null)
  // Profil → Etkinliklerim (events organiser, slice 1). Only reachable while EVENTS_ORGANISER is on.
  const [showMyEvents, setShowMyEvents] = useState(false)
  // Profil → İşletmem (the hub of a linked place: { place_id, name }) and İşletmeni bağla ({ code } prefilled from a link, '' otherwise).
  const [orgHub, setOrgHub] = useState(null)
  const [orgLink, setOrgLink] = useState(null)
  // The add form (events organiser, slice 2): { draft, ownerPlace } | null. It takes the whole screen, above the Events tab, Etkinliklerim and the hub.
  const [eventForm, setEventForm] = useState(null)
  const [orgFormSheet, setOrgFormSheet] = useState(null)   // why the form did not open: 'closed' | 'nodob' | 'adult' | 'banned' | 'net'
  const [orgAccess, setOrgAccess] = useState(false)        // my_event_access() = 'open' for this signed-in account (Events tab button)
  const eventFormBackRef = useRef(null)                    // the form's own back step (an open sheet closes first)
  const lastOrgSheetRef = useRef('closed')
  const orgIntentRef = useRef(null)            // { ownerPlace, draft } of the "Etkinlik ekle" the gate last stopped (taken over by dobIntentRef on "Doğum tarihini ekle")
  const dobIntentRef = useRef(null)            // { at, ownerPlace, draft }: waiting for the date of birth to be saved in Profil (30 min); then the form opens through openEventForm
  const [dobFocusAt, setDobFocusAt] = useState(null)   // a timestamp: asks ProfileScreen to open Kişisel bilgiler on the date-of-birth row
  const [showEatery, setShowEatery] = useState(false)
  const [eateryPartner, setEateryPartner] = useState(null)   // the partner row open inside Yeme-İçme
  // Explore map pin -> partner page. The pin hands a slug (its row has no menu / contacts); EateryScreen
  // resolves it against the full rows. eateryFromMap (map pin OR the Home strip card) makes back leave the module in ONE press,
  // to where the user came from; same shape as eventFromHome for an event opened from the Home banner.
  const [eateryOpenSlug, setEateryOpenSlug] = useState(null)
  const [eateryFromMap, setEateryFromMap] = useState(false)
  // An order-status push tap (20261194: data { screen: 'eatery_order', code }) opens the order's restaurant page and its card.
  const [eateryOrderTap, setEateryOrderTap] = useState(null)   // { code, at }: `at` makes a second tap for the same order re-read
  const oliNavigateRef = useRef(null)   // set beside oliNavigate (defined further down); read only from a push tap
  useEffect(() => { if (!showEatery) { setEateryOpenSlug(null); setEateryFromMap(false); setEateryOrderTap(null) } }, [showEatery])
  const closeEateryPartner = () => { if (eateryFromMap) setShowEatery(false); setEateryPartner(null) }
  const [showStudentHub, setShowStudentHub] = useState(false)
  // The conversation a push asked for, held until StudentHubScreen has opened it. Cleared
  // by the screen rather than here, so a tap that arrives before the hub mounts is not lost.
  const [pendingConvId, setPendingConvId] = useState(null)
  const [showEsim, setShowEsim] = useState(false)
  // Sub-screen within Bağlantı & eSIM: null = landing, 'operator' = package list,
  // { pkg } = package detail. Mirrors petsSubScreen / gamesSubScreen.
  const [connectivitySub, setConnectivitySub] = useState(null)
  // The operator row, lifted out of the landing screen so screen 2 does not re-query for a
  // row screen 1 has already loaded. Cleared with the module, not with the sub-screen.
  const [connectivityOperator, setConnectivityOperator] = useState(null)
  const [showNewcomerEssentials, setShowNewcomerEssentials] = useState(false)
  const [newcomerCard, setNewcomerCard] = useState(null)   // a Welcome Guide card to open on entry (Ask Oli routes)
  useEffect(() => { if (!showNewcomerEssentials) setNewcomerCard(null) }, [showNewcomerEssentials])
  const [showExchangeRates, setShowExchangeRates] = useState(false)
  const [showLiveScores, setShowLiveScores] = useState(false)
  const [liveScoresOpenAt, setLiveScoresOpenAt] = useState(null)   // { leagueId, week, at }: a follow push opens that league + week
  // A score editor (live_score_editors) sees the Live Scores tile while LIVE_SCORES_LIVE is false,
  // so the module can be tested on a production build. The database answers; guests never ask.
  const [liveScoresTester, setLiveScoresTester] = useState(false)
  const [petsSubScreen, setPetsSubScreen] = useState(null)
  // True only while PetHotelPartnerScreen was opened from the Explore map pin, so back
  // returns to the map in one press instead of stopping on Pets home. Cleared whenever the
  // pets module closes, so a stale true can never make a later card-opened visit exit pets.
  const [petHotelFromMap, setPetHotelFromMap] = useState(false)
  // Which pets page opened the current one (Owning → vet directory / pet hotel, Bringing →
  // timeline, Travel → pet hotel), so back returns THERE instead of always to Pets home.
  // Pages go at most two deep, so one slot is the whole stack (slice 5, 2026-09-28).
  const [petsFrom, setPetsFrom] = useState(null)
  useEffect(() => { if (!showPets) { setPetHotelFromMap(false); setPetsFrom(null); forgetScroll('pets:') } }, [showPets])
  useEffect(() => {
    if (LIVE_SCORES_LIVE || !session?.user?.id || isGuest(session)) { setLiveScoresTester(false); return }
    let alive = true
    supabase.rpc('is_score_editor').then(({ data, error }) => { if (alive) setLiveScoresTester(!error && data === true) })
    return () => { alive = false }
  }, [session?.user?.id])
  const petsSubBack = () => { setPetsSubScreen(petsFrom); setPetsFrom(null) }
  const petsNavFrom = from => dest => { setPetsFrom(from); setPetsSubScreen(dest) }
  const closePetHotel = () => {
    if (petHotelFromMap) { setShowPets(false); setPetsSubScreen(null) }
    else petsSubBack()
  }
  const [showGames, setShowGames] = useState(false)
  const [gamesSubScreen, setGamesSubScreen] = useState(null)
  const [openedProperty, setOpenedProperty] = useState(null)
  // Events detail overlay — hoisted like openedProperty so the Android back chain closes the
  // DETAIL (list stays mounted underneath, scroll + filters intact) instead of the module.
  const [openedEvent, setOpenedEvent] = useState(null)
  // Redesign Home banner → one event's detail. Back from that detail returns to Home, not to the
  // Events list the user never opened.
  const [eventFromHome, setEventFromHome] = useState(false)
  // The dorm showcase overlay. State lives HERE and not in AccommodationScreen for one
  // reason: the Android back chain below. If it were local to that screen, hardware back
  // would fall through to `showAccommodation` and close the whole module instead of the
  // overlay — the same shape as the events-detail back bug that is still open.
  const [openedDorm, setOpenedDorm] = useState(null)
  // A North Houses apartment (Günlük Kiralık tab): the same overlay, the same reason it lives here.
  const [openedRental, setOpenedRental] = useState(null)
  // Döveç projects (Emlak): overlay over Konaklama; its layers (project, form, thank-you) step back through dovecBackRef.
  const [openedDovec, setOpenedDovec] = useState(false)
  const dovecBackRef = useRef(null)
  const [showAgentOnboarding, setShowAgentOnboarding] = useState(false)
  const [showLangModal, setShowLangModal] = useState(false)
  // ─── Redesign Slice 2 (shell) ───────────────────────────────────────────────
  const [showAboutSheet, setShowAboutSheet] = useState(false)
  const [signOutAsk, setSignOutAsk] = useState(null)       // null | 'guest' | 'user'
  const [notifClearAsk, setNotifClearAsk] = useState(false)
  const [notifClearError, setNotifClearError] = useState(null)
  // Ask Oli's sheet is a root overlay now, not a <Modal>: the root has to know it is
  // up (to hide the app content from the a11y tree) and how to close it (hardware back).
  const [oliSheetOpen, setOliSheetOpen] = useState(false)
  const primerUp = useSyncExternalStore(primerStore.subscribe, primerStore.isUp, primerStore.isUp)
  const oliCloseRef = useRef(null)
  // Tab-shell back hooks (see the hardware-back chain): Home's directory/search, Profile's
  // Legal view + unsaved-changes guard. Set by the screens, null while they are unmounted.
  const homeBackRef = useRef(null)
  const homeTabResetRef = useRef(null)
  // Explore module + place profile back steps (slice 2), asked by the chain like homeBackRef.
  const exploreBackRef = useRef(null)
  const checkinFeedBackRef = useRef(null)
  const placeBackRef = useRef(null)
  const homeServicesBackRef = useRef(null)
  const studentHubBackRef = useRef(null)
  const guideBackRef = useRef(null)
  // Slice 10: the rest of the modules' inner layers, asked the same way.
  const jobsBackRef = useRef(null)
  const transportBackRef = useRef(null)
  const duyurularBackRef = useRef(null)
  const marketplaceBackRef = useRef(null)
  const eateryPartnerBackRef = useRef(null)
  const eateryListBackRef = useRef(null)     // the "Ne yesem?" quiz page (a layer above the Yeme-İçme list)
  const insuranceBackRef = useRef(null)
  const groomingBackRef = useRef(null)
  const garagesBackRef = useRef(null)
  const facilityBackRef = useRef(null)
  const towingBackRef = useRef(null)
  const carPostBackRef = useRef(null)
  const profileGuardRef = useRef(null)
  // HOME_V2: the Oli ROW on Home opens the sheet, so the open call has to come from
  // outside OliGuide. Same ref idiom as oliCloseRef directly above, pointed the other
  // way — the sheet, its chips, its matching and its keyboard handling are untouched;
  // only the thing that presses the button moved.
  const oliOpenRef = useRef(null)
  const [showCoachMarks, setShowCoachMarks] = useState(false)
  const [coachSteps, setCoachSteps]         = useState([])
  // Onboarding v2: the "Tura başla" chip on Home, armed by Screen 2 (@trnc_tour_chip); read at mount.
  const [tourChip, setTourChip] = useState(false)
  useEffect(() => {
    AsyncStorage.getItem(KEY_TOUR_CHIP).then(v => { if (v === TOUR_CHIP_ON) setTourChip(true) }).catch(() => {})
  }, [])
  function retireTourChip() {
    setTourChip(false)
    AsyncStorage.removeItem(KEY_TOUR_CHIP).catch(() => {})
  }
  const hamburgerRef       = useRef(null)
  const searchRef          = useRef(null)
  const filterBarRef       = useRef(null)
  const dutyBannerRef      = useRef(null)
  const mapTabRef          = useRef(null)
  const profileTabRef      = useRef(null)   // redesign: coach mark on the Profil tab
  const weatherChipRef     = useRef(null)   // redesign: coach mark on the hero weather chip
  const wxCoachTriedRef    = useRef(false)  // the deferred weather coach mark: once per launch
  const menuAnim = useRef(new Animated.Value(260)).current
  const sessionRef = useRef(null)
  const profileLoadSeqRef = useRef(0)
  const heldProfileUidRef = useRef(null)
  const profileRecoveryRef = useRef(null)
  const loadProfileRef = useRef(null)
  const offlineShownRef = useRef(false)   // the offline screen was up for this load: reload Home's data when it recovers
  const toSignUpRef = useRef(false)
  const gateSigningUpRef = useRef(false)
  const gateLiveScoresRef = useRef(null)   // { leagueId, week, tab }: the Canlı Skor place a guest's star or bell gate came from; sign-up unmounts the screen
  const gateMapEventsRef = useRef(null)   // { range, event }: the Keşfet events range and the sheet's event row a guest's "Gidiyorum" gate came from; sign-up unmounts the map
  const openedEventRef = useRef(null)
  // The onboarding step as last rendered (the back chain reads it; it is derived below that hook), and the
  // DEVICE language for guest push saves: the device copy, not the server-first `lang`, so a failed
  // language re-save heals on the next registration instead of re-sending the old server value.
  const onbStepRef = useRef(null)
  const deviceLangRef = useRef('English')
  const handledColdStartRef = useRef(false)
  // A push tap navigated in this runtime: the launch-time OTA reload must not throw that screen away.
  const pushRoutedRef = useRef(false)
  const pendingDuyuruRef = useRef(null)        // an ada://duyuru/<id> link that arrived before the user reached the app; drained once they do
  const duyuruReadyRef = useRef(false)         // true while the app is showing (session, onboarding done); read by the link handler
  const openDuyuruRef = useRef(null)           // set beside oliNavigate
  const pendingEventLinkRef = useRef(null)     // an ada://etkinlik/<uuid> (the id) or ada://etkinlikler (true) link parked the same way
  const openEventLinkRef = useRef(null)        // set beside oliNavigate
  const pendingOrgLinkRef = useRef(null)       // an ada://isletme-bagla/<code> link ({ code, at }): kept in memory only, through the guest sign-in gate, and dropped after 30 min
  const orgLinkGatedRef = useRef(false)        // the guest gate was shown for the parked link
  const pendingEventFormRef = useRef(null)     // { at }: a guest tapped "Etkinlik ekle" and met the sign-up gate; the form opens after sign-up (30 min)
  const runEventFormRef = useRef(null)         // set beside runOrgLinkRef
  const runOrgLinkRef = useRef(null)           // set beside oliNavigate
  const pendingPushRef = useRef(null)          // a tap that arrived before the session restored; drained by the cold-start effect
  const handledPushIdsRef = useRef(new Set())  // notification ids already routed this runtime
  const prevUidRef = useRef(undefined)

  function openMenu() {
    setShowMenu(true)
    Animated.timing(menuAnim, { toValue: 0, duration: 250, useNativeDriver: true }).start()
  }
  function closeMenu() {
    Animated.timing(menuAnim, { toValue: 260, duration: 200, useNativeDriver: true }).start(() => { setShowMenu(false) })
  }

  function measureRef(ref) {
    return new Promise(resolve => {
      if (!ref?.current) { resolve(null); return }
      ref.current.measure((_x, _y, w, h, pageX, pageY) => {
        resolve(w > 0 && h > 0 ? { x: pageX, y: pageY, w, h } : null)
      })
    })
  }

  async function startCoachMarks() {
    // Any tour start (the chip, Profile, the menu) retires the chip, before the 400 ms wait so the
    // marks measure Home without it.
    if (tourChip) retireTourChip()
    setActiveTab('home')
    setShowNotifs(false)
    await new Promise(r => setTimeout(r, 400))

    // On-screen basics only. The drawer is now settings, not navigation, so the
    // menu step just highlights the button — it never opens the drawer.
    // Redesign: no drawer, so no menu step; the Profil tab (where settings now live) gets one.
    // Home v3: the weather chip only exists once weather has loaded. Wait for it briefly;
    // if it never comes, the tour runs without it and the chip gets its own one-step mark on
    // a later launch (WX_COACH_PENDING), so the skip holds for this run only.
    if (REDESIGN) {
      wxCoachTriedRef.current = true   // a skipped weather step waits for the NEXT launch
      for (let waited = 0; !weatherChipRef.current && waited < WX_COACH_WAIT_MS; waited += 150) {
        await new Promise(r => setTimeout(r, 150))
      }
    }
    const [menuBtn, search, duty, map, profileTab, weatherChip] = await Promise.all([
      REDESIGN ? null : measureRef(hamburgerRef),
      measureRef(searchRef),
      measureRef(dutyBannerRef),
      measureRef(mapTabRef),
      REDESIGN ? measureRef(profileTabRef) : null,
      REDESIGN ? measureRef(weatherChipRef) : null,
    ])

    const steps = []
    // Home v3: searchRef is the Oli bar, dutyBannerRef the duty | emergency row, and the
    // weather chip is new. A chip that is not rendered (no weather yet) measures null and
    // its step is skipped, like every other step here.
    if (REDESIGN) {
      if (search)      steps.push({ ...search,      title: t('homeOliTitle', lang),      body: t('hrCoachOliBody', lang) })
      if (weatherChip) steps.push({ ...weatherChip, title: t('homeWeatherTitle', lang),  body: t('hrCoachWeatherBody', lang) })
      if (duty)        steps.push({ ...duty,        title: t('hrCoachTilesTitle', lang), body: t('hrCoachTilesBody', lang) })
      if (map)         steps.push({ ...map,         title: t(EXPLORE_MAP_LIVE ? 'coachExploreTitle' : 'coachMapTitle', lang),
                                                    body:  t(EXPLORE_MAP_LIVE ? 'coachExploreBody'  : 'coachMapBody',  lang) })
      if (profileTab)  steps.push({ ...profileTab,  title: t('hrCoachProfileTitle', lang), body: t('hrCoachProfileBody', lang) })
      if (!weatherChip) AsyncStorage.setItem(WX_COACH_PENDING, '1').catch(() => {})
      if (steps.length) { setCoachSteps(steps); setShowCoachMarks(true) }
      return
    }
    if (menuBtn) steps.push({ ...menuBtn, title: t('coachMenuTitle', lang), body: t('coachMenuBody', lang) })
    // Copy follows HOME_V2_LIVE, same reason the map step follows EXPLORE_MAP_LIVE below:
    // under V2 this ref is on a search ICON in the top bar, and V1's body describes a
    // search BAR that finds facilities by name or address. Pointing at an icon while
    // describing a bar is half-swapped, and half-swapped reads as a bug.
    if (search)  steps.push({ ...search,  title: t('coachSearchTitle', lang),
                                          body:  t(HOME_V2_LIVE ? 'coachSearchBodyV2' : 'coachSearchBody', lang) })
    if (duty)    steps.push({ ...duty,    title: t('coachDutyTitle', lang),    body: t('coachDutyBody', lang) })
    // Copy follows EXPLORE_MAP_LIVE with the tab label and icon. The coach mark points
    // AT that tab; describing health facilities while it reads Keşfet is half-swapped.
    if (map)     steps.push({ ...map,     title: t(EXPLORE_MAP_LIVE ? 'coachExploreTitle' : 'coachMapTitle', lang),
                                          body:  t(EXPLORE_MAP_LIVE ? 'coachExploreBody'  : 'coachMapBody',  lang) })
    if (profileTab) steps.push({ ...profileTab, title: t('hrCoachProfileTitle', lang), body: t('hrCoachProfileBody', lang) })
    if (steps.length) { setCoachSteps(steps); setShowCoachMarks(true) }
  }

  // The weather step a first run had to skip (weather not loaded in time): shown alone, once,
  // the next time Home has weather and nothing else is on screen.
  useEffect(() => {
    if (!REDESIGN || wxCoachTriedRef.current || !weatherData || activeTab !== 'home'
      || showCoachMarks || showNotifs || showHomeCityAsk) return
    wxCoachTriedRef.current = true
    AsyncStorage.getItem(WX_COACH_PENDING).then(async pending => {
      if (pending !== '1') return
      await new Promise(r => setTimeout(r, 400))
      const chip = await measureRef(weatherChipRef)
      if (!chip) { wxCoachTriedRef.current = false; return }
      AsyncStorage.removeItem(WX_COACH_PENDING).catch(() => {})
      setCoachSteps([{ ...chip, title: t('homeWeatherTitle', lang), body: t('hrCoachWeatherBody', lang) }])
      setShowCoachMarks(true)
    }).catch(() => {})
  }, [weatherData, activeTab, showCoachMarks, showNotifs, showHomeCityAsk])

  function handleCoachFinish() {
    setShowCoachMarks(false)
    closeMenu()
  }

  function shareApp() {
    const link = Platform.OS === 'ios'
      ? 'https://apps.apple.com/app/id6783996527'
      : 'https://play.google.com/store/apps/details?id=com.berkeustun95.ada'
    Share.share({ message: `${t('shareAppMessage', lang)}\n${link}` })
  }
  function rateApp() {
    const url = Platform.OS === 'ios'
      ? 'https://apps.apple.com/app/id6783996527?action=write-review'
      : 'market://details?id=com.berkeustun95.ada'
    Linking.openURL(url).catch(() =>
      Linking.openURL('https://play.google.com/store/apps/details?id=com.berkeustun95.ada')
    )
  }
  // ONE close function per layer, called by the screen's own back button AND by the Android
  // back chain, so the two can never drift apart again (2026-09-27: the chain forgot the
  // duty region, the events district, the beach region and the mark-all-read).
  function closeNotifs() {
    listingTapRef.current.cancel()
    setShowNotifs(false)
    forgetScroll('notifs')
    const uid = sessionRef.current?.user?.id
    if (!uid) return
    supabase.from('notifications').update({ read: true }).eq('user_id', uid)
      .then(() => setNotifications(prev => prev.map(n => ({ ...n, read: true }))))
  }
  function closeDutyList() {
    console.log('[push-route] reset closeDutyList')
    const fromPush = dutyFromPushRef.current
    dutyFromPushRef.current = false
    setShowDutyList(false); setDutyRegion(null)
    maybeOfferDutyAgain(fromPush)
  }
  // Onboarding v2 S4 (rules: decideReoffer). Eligibility is decided in full, then KEY_REOFFER is written,
  // then the sheet shows: a failed write shows nothing, so the offer can never repeat.
  async function maybeOfferDutyAgain(fromPush) {
    if (fromPush || reofferCheckingRef.current) return
    reofferCheckingRef.current = true
    try {
      const [[, offer], [, reoffer], [, onboardedVal], [, homeCity], [, directRaw], [, deniedOnceRaw]] = await AsyncStorage.multiGet([KEY_DUTY_OFFER, KEY_REOFFER, KEY_ONBOARDED, KEY_CITY_HOME, KEY_DIRECT, KEY_NOTIF_DENIED_ONCE])
      if (reoffer === REOFFER_SHOWN) return
      const perm = await Notifications.getPermissionsAsync()
      await new Promise(r => setTimeout(r, REOFFER_SETTLE_MS))
      const canRender = !reofferBlockedRef.current && AppState.currentState === 'active'
      const variant = decideReoffer({ offer, reoffer, onboarded: onboardedVal, fromPush, canRender, perm, direct: parseDirect(directRaw), now: Date.now(), deniedOnce: deniedOnceRaw === 'true' })
      if (!variant) return
      await AsyncStorage.setItem(KEY_REOFFER, REOFFER_SHOWN)
      reofferResolvedRef.current = false
      const reofferHomeRegion = homeCity ?? (REGIONS.includes(profile?.region) ? profile.region : null)
      setReofferNoCityCopy(reofferNoCity({ home: reofferHomeRegion, hasFix: !!userLocation }))
      setDutyReoffer(variant)
      logOnboardingEvent(REOFFER_EVENTS[variant].shown)
    } catch {} finally {
      reofferCheckingRef.current = false
    }
  }
  // "Bildirimleri aç": straight to the OS (the sheet is the explanation), through Screen 2's own path.
  async function acceptDutyReoffer() {
    const variant = dutyReoffer
    if (!variant || reofferResolvedRef.current || reofferBusyRef.current) return
    reofferBusyRef.current = true
    let granted = false
    try { granted = (await enableDutyPush()) === true } catch {}
    reofferBusyRef.current = false
    reofferResolvedRef.current = true
    if (granted) {
      rememberDutyOffer(OFFER_GRANTED)
      AsyncStorage.setItem(KEY_DUTY_OFFER, OFFER_GRANTED).catch(() => {})
    }
    logOnboardingEvent(REOFFER_EVENTS[variant][granted ? 'granted' : 'declined'])
    setDutyReoffer(null)
  }
  // "Şimdi değil", backdrop, drag, Android back. Once per sheet; ignored while the OS ask is running.
  function closeDutyReoffer() {
    if (!dutyReoffer || reofferResolvedRef.current || reofferBusyRef.current) return
    reofferResolvedRef.current = true
    logOnboardingEvent(REOFFER_EVENTS[dutyReoffer].declined)
    setDutyReoffer(null)
  }
  function closeEvents()       { setShowEvents(false); setEventsDistrict(null); setOpenedEvent(null); setEventFromHome(false) }
  // Same columns as EventsScreen's list query, so EventDetailScreen gets the row it expects.
  // Not found (unapproved since, offline) → the list, which is where the generic card goes.
  async function openEventFromHome(id) {
    try {
      const { data } = await supabase.from('events')
        .select('id, title, description, images, start_date, end_date, location, location_url, organizer_name, category, ticket_url, latitude, longitude, price_from, price_text')
        .eq('id', id).eq('status', 'approved').maybeSingle()
      if (data) { setOpenedEvent(withReadableTitle(data)); setEventFromHome(true) }
    } catch {}
    setShowEvents(true)
  }
  // First star or bell in Canlı Skor: the reminder and result pushes need notifications, so ask once if they are not on yet.
  // A yes is for match notifications only (utils/matchPushPrompt.js), so this never touches pushRetry, whose effect registers the
  // phone for every ADA push. A denial leaves the follow saved. true = allowed just now.
  async function askPushAfterFollow() {
    const holdOffer = offerHold(AsyncStorage, { get: () => dutyOfferRef.current, set: rememberDutyOffer })
    return askMatchPushOnly({
      getStatus: async () => (await Notifications.getPermissionsAsync()).status,
      hold: async () => {
        const before = matchOnlyAtRetry.current
        const undoOffer = await holdOffer()
        matchOnlyAtRetry.current = pushRetryRef.current
        return async () => { matchOnlyAtRetry.current = before; await undoOffer() }
      },
      clearOld: async () => {
        const userId = sessionRef.current?.user?.id
        if (!userId) return false
        if (!Device.isDevice) return true   // a simulator never has an address
        return clearOldAddress({
          readProfile: async () => {
            const { data, error } = await supabase.from('profiles').select('push_token').eq('id', userId).maybeSingle()
            if (error) throw error
            return data?.push_token
          },
          remembered: registeredPushToken,
          real: async () => (await Notifications.getExpoPushTokenAsync({ projectId: PUSH_PROJECT_ID })).data,
          clear: token => keepMatchPushOnly(token, userId),
        })
      },
      request: () => requestWithPrimer('notifications', { variant: 'ktffFollow' }),
      register: async () => {
        const sess = sessionRef.current
        if (!sess || !Device.isDevice) return
        await registerFollowPushToken(sess.user.id, deviceLangRef.current, {
          Notifications, Platform, projectId: PUSH_PROJECT_ID,
          save: async (token, userId, language) => {
            await keepMatchPushOnly(token, userId).catch(() => {})   // again: a registration still running when the phone asked may have put it back
            return saveFollowPushToken(token, userId, language)
          },
        })
      },
    })
  }
  // Canlı Skor, notifications allowed but no push token on file: the follow-only token goes to ktff_follow_settings. A follow is
  // consent for match notifications only, so this never touches the profile, KEY_DUTY_OFFER or "Şimdi değil". Not allowed =
  // nothing here (the screen's ask / Settings button). The screen re-reads afterwards, so a failed save is never taken for done.
  async function ensureFollowPush() {
    const sess = sessionRef.current
    if (!sess || !Device.isDevice) return 'unsupported'   // a simulator can never hold a token: unknown to the screen, not "missing"
    await registerFollowPushToken(sess.user.id, deviceLangRef.current, { Notifications, Platform, projectId: PUSH_PROJECT_ID, save: saveFollowPushToken })
  }
  // First "Gidiyorum": reminders are pushes, so ask once if notifications are not on yet. A tap on pushRetry re-runs the
  // existing registration effect (primer, permission, token); a denial leaves the going row saved.
  async function askPushAfterGoing(startDate) {
    if (EVENT_REMINDER_ASK) return askEventRemindersAfterGoing(startDate)
    try {
      const { status } = await Notifications.getPermissionsAsync()
      if (status !== 'granted') { pushPrimerVariant.current = 'eventGoing'; setPushRetry(n => n + 1) }
    } catch {}
  }
  // "Gidiyorum" with EVENT_REMINDER_ASK: ask for event reminders only (utils/eventAsk.js). A yes never reaches profiles.push_token: before the phone's
  // question the offer is stored as "later" with the match-only marker and this phone's old profile address comes off (as Canlı Skor's question does),
  // so no launch or registration effect registers the phone for every push. The address goes to save_event_push only.
  async function registerEventAddress() {
    const sess = sessionRef.current
    if (!sess || isGuest(sess) || !Device.isDevice) return false
    try {
      return await withTimeout(async () => {
        if (Platform.OS === 'android') {
          await Notifications.setNotificationChannelAsync('default', { name: 'default', importance: Notifications.AndroidImportance.MAX }).catch(() => {})
        }
        const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId: PUSH_PROJECT_ID })
        if (!token || !(await eventOnlyHolds({ storage: AsyncStorage, offer: { get: () => dutyOfferRef.current } }))) return false
        return await saveEventPushToken(token, sess.user.id, deviceLangRef.current)
      }, 10000)
    } catch { return false }
  }
  function eventAskDeps() {
    const offer = { get: () => dutyOfferRef.current, set: rememberDutyOffer }
    const holdOffer = offerHold(AsyncStorage, offer)
    return {
      storage: AsyncStorage, now: Date.now, log: logOnboardingEvent, offer, os: Platform.OS, osVersion: Platform.Version, uid: () => sessionRef.current?.user?.id ?? null,
      deniedOnce: wasDeniedOnce,
      failed: () => Alert.alert('ADA', t('checkinOffline', deviceLangRef.current)),
      getPerm: () => Notifications.getPermissionsAsync(),
      getOffer: () => AsyncStorage.getItem(KEY_DUTY_OFFER),
      hasGeneralToken: async () => {
        const userId = sessionRef.current?.user?.id
        if (!userId) return null
        try {
          const { data, error } = await supabase.from('profiles').select('push_token').eq('id', userId).maybeSingle()
          if (error) return null
          return !!data?.push_token && data.push_token === await registeredPushToken()
        } catch { return null }
      },
      show: variant => askPrimer('notifications', variant),
      hold: async () => {
        const before = matchOnlyAtRetry.current
        const undoOffer = await holdOffer()
        matchOnlyAtRetry.current = pushRetryRef.current
        return async () => { matchOnlyAtRetry.current = before; await undoOffer() }
      },
      clearOld: makeClearOld({
        userId: () => sessionRef.current?.user?.id, isDevice: Device.isDevice,
        readProfile: async userId => {
          const { data, error } = await supabase.from('profiles').select('push_token').eq('id', userId).maybeSingle()
          if (error) throw error
          return data?.push_token
        },
        remembered: registeredPushToken,
        real: async () => (await Notifications.getExpoPushTokenAsync({ projectId: PUSH_PROJECT_ID })).data,
        clear: (token, userId) => keepMatchPushOnly(token, userId),
      }),
      request: () => requestNotifications(),
      save: registerEventAddress,
      openSettings: () => Linking.openSettings(),
      canSave: () => true,
    }
  }
  async function askEventRemindersAfterGoing(startDate) {
    const sess = sessionRef.current
    if (!sess || isGuest(sess) || eventAskBlockedRef.current || AppState.currentState !== 'active') return
    await askEventReminders(eventAskDeps(), { startDate })
  }
  // The guest who signed up from "Gidiyorum": the going row is in, the ask follows once the event's start is known.
  async function askEventAfterSignUp(eventId) {
    const uid = sessionRef.current?.user?.id
    try {
      const { data } = await supabase.from('events').select('start_date').eq('id', eventId).maybeSingle()
      if (!data) return
      // A dialog up right now (policy notice, update sheet, ...) holds the ask back for up to a minute; a sign-out or another account ends it.
      await whenClear({
        blocked: () => eventAskBlockedRef.current || AppState.currentState !== 'active',
        gone: () => sessionRef.current?.user?.id !== uid || isGuest(sessionRef.current),
        act: () => askEventReminders(eventAskDeps(), { startDate: data.start_date }),
      })
    } catch {}
  }
  // The Friday digest (push tap or its Bildirimler row): Keşfet, events mode, Bu hafta sonu. Every
  // layer above the tabs closes, as the tab bar would.
  function openWeekendOnMap() {
    setShowNotifs(false); setShowExplore(false); setShowEvents(false)
    setMapRoutesMode(false); setMapEventsMode(true); setMapEventRange('weekend'); setActiveTab('map')
  }
  function closeExploreBeach() { setShowExploreBeach(false); setExploreBeachRegion(null) }

  // Returns true if the action was gated (caller should stop). Guests only.
  function requireAccount(messageKey, mapEvents) {
    if (!isGuest(session)) return false
    // For the Canlı Skor gate the second argument is its { leagueId, week, tab } place, not a Keşfet events range.
    const live = messageKey === 'lsFollowGuestGate'
    gateLiveScoresRef.current = live ? (mapEvents ?? null) : null
    gateMapEventsRef.current = live ? null : (mapEvents ?? null)
    setGateKey(messageKey)
    return true
  }

  // "Etkinlik ekle" from every entry point (Events tab, Etkinliklerim, a hub, a draft row). The gate, in this order: guest -> sign-up gate (the
  // intent is kept and resumes after sign-up); the server switch closed for this account; no date of birth; known under 18; banned. Only then the form opens.
  async function openEventForm({ ownerPlace = null, draft = null } = {}) {
    if (!EVENTS_ORGANISER) return
    orgIntentRef.current = { ownerPlace, draft }
    if (isGuest(session)) {
      pendingEventFormRef.current = { at: Date.now() }
      requireAccount('evOrgAddGuest')
      return
    }
    try {
      const [acc, ban] = await Promise.all([
        supabase.rpc('my_event_access'),
        supabase.from('profiles').select('ugc_banned_until').eq('id', session.user.id).maybeSingle(),
      ])
      if (acc.error) throw acc.error
      if (acc.data !== 'open') { setOrgFormSheet('closed'); return }
      const dob = profile?.date_of_birth
      if (!dob) { setOrgFormSheet('nodob'); return }
      if (!isAdultForOrder(dob)) { setOrgFormSheet('adult'); return }
      const until = ban.error ? null : ban.data?.ugc_banned_until
      if (until && Date.parse(until) > Date.now()) { setOrgFormSheet('banned'); return }
      setEventForm({ draft, ownerPlace, uid: session.user.id, at: Date.now() })
    } catch { setOrgFormSheet('net') }
  }

  // The profile-gate twin of requireAccount above, with the SAME SIGNATURE so it can be
  // dropped straight into FacilityProfileScreen's onRequireAccount prop. That screen
  // already routes ask-a-question, write-a-review and report-content through that one
  // prop, so swapping the handler makes the exempt directory read-only with no change to
  // it at all. Since 20261004 that prop covers EVERY write the screen has — booking was
  // the one path that bypassed it, and it no longer exists.

  // Targeted refetch after the wizard completes. Deliberately NOT a re-run of the session
  // effect: that effect also starts coach marks and decides the home-city question,
  // neither of which should fire again because somebody finished a form.
  async function reloadProfile() {
    if (!session) return
    const { data } = await supabase.from('profiles').select(PROFILE_COLUMNS).eq('id', session.user.id).single()
    if (data) setProfile(data)
  }

  function requireProfileCompletion(messageKey) {
    setProfileGateKey(messageKey || 'pgReadOnlyNotice')
    return true
  }

  // We dropped upgrade-in-place, so the guest session is discarded and the user
  // goes through the normal signup. Favourites live in AsyncStorage and survive.
  async function gateSignUp() {
    if (gateSigningUpRef.current) return
    gateSigningUpRef.current = true
    // The gate sheet stays up until the sign-out lands: closing it first showed the guest shell (Keşfet) for the
    // push-token clear + sign-out round trip before Auth replaced it.
    setAuthMode('signup')
    toSignUpRef.current = true
    setShowWelcome(false)
    // The Auth screen replaces the whole tab shell, so Keşfet remounts after sign-in with its local layer state gone:
    // hand the events layer back through the initial props the remount reads.
    // The shell comes back already on the event detail (the sheet's row has EventsScreen's columns), so no map frame
    // shows between sign-in and the detail; Geri (eventFromHome) lands on Keşfet with the layer on.
    const gm = gateMapEventsRef.current
    gateMapEventsRef.current = null
    const gl = gateLiveScoresRef.current
    gateLiveScoresRef.current = null
    try { await signOutThisDevice() } finally { gateSigningUpRef.current = false; setGateKey(null) }
    // After the sign-out, so the detail never shows over the still-signed-in guest shell; App never unmounts, so this survives to the post-sign-in shell.
    if (gm?.range) {
      setMapRoutesMode(false); setMapEventsMode(true); setMapEventRange(gm.range); setActiveTab('map')
      if (gm.event) { setOpenedEvent(withReadableTitle(gm.event)); setEventFromHome(true); setShowEvents(true) }
    }
    // Canlı Skor comes back on the same league, week and tab; nothing is followed for them.
    if (gl) { setShowLiveScores(true); setLiveScoresOpenAt({ ...gl, at: Date.now() }) }
  }

  async function selectLang(langKey) {
    setProfile(prev => ({ ...prev, preferred_language: langKey }))
    setPendingLang(langKey)
    setShowLangModal(false)
    AsyncStorage.setItem('@trnc_lang', langKey).catch(() => {})
    // Guests cannot update their row; the device copy above is their store, and a registered push token is
    // re-sent with the new language (set_guest_push also sets preferred_language, which the duty push reads).
    if (KTFF_FOLLOW && !isGuest(session)) saveFollowPushLang(session.user.id, langKey).catch(() => {})
    if (isGuest(session)) { await saveGuestPushLang(session.user.id, langKey).catch(() => {}); return }
    await supabase.from('profiles').update({ preferred_language: langKey }).eq('id', session.user.id)
  }
  // The first 8 characters of the OTA this launch is running, so "did the phone take the
  // update?" is answered on the device instead of guessed. Nothing is shown on the embedded
  // bundle — that is the answer "no OTA yet". Compare with `eas update:list`.
  function showAbout() {
    const ota = !Updates.isEmbeddedLaunch && Updates.updateId ? ` · ${Updates.updateId.slice(0, 8)}` : ''
    Alert.alert('ADA', `Version ${Constants.expoConfig?.version ?? '1.1.0'}${ota}\n\n${t('aboutDescription', lang)}`, [{ text: 'OK' }])
  }

  function toggleFavorite(id) {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
    setFavorites(prev => {
      const next = new Set(prev)
      if (next.has(id)) { next.delete(id) } else { next.add(id) }
      AsyncStorage.setItem('ada_favorites', JSON.stringify([...next]))
      return next
    })
  }

  function togglePlaceFavorite(id) {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
    setPlaceFavorites(prev => {
      const next = new Set(prev)
      if (next.has(id)) { next.delete(id) } else { next.add(id) }
      AsyncStorage.setItem('ada_fav_places', JSON.stringify([...next]))
      return next
    })
  }

  // utils/otaLaunchApply.js: reload into a just-downloaded OTA only while nothing can be lost.
  // An unconditional reload here once threw away wherever the user already was (a duty push
  // opened Nöbetçi Eczane, then the reload dropped it on Home), hence every guard.
  useEffect(() => {
    if (__DEV__) return
    Updates.checkForUpdateAsync()
      // The check's id, not fetch's isNew: the native ON_LOAD check may have downloaded it first.
      .then(check => (check.isAvailable ? Updates.fetchUpdateAsync().then(() => check.manifest?.id ?? null) : null))
      .then(async fetchedId => {
        if (!fetchedId) return
        const [tap, url, lastAppliedId] = await Promise.all([
          Notifications.getLastNotificationResponseAsync().catch(() => null),
          Linking.getInitialURL().catch(() => null),
          AsyncStorage.getItem(OTA_APPLIED_KEY).catch(() => null),
        ])
        const blocker = otaApplyBlocker({
          fetchedId, runningId: Updates.updateId, emergency: Updates.isEmergencyLaunch,
          elapsedMs: Date.now() - LAUNCHED_AT, touched: touchedRef.current || sheetUpRef.current, appState: AppState.currentState,
          launchedByTap: openedByPush(tap, pushRoutedRef.current), launchedByLink: !!url, lastAppliedId,
        })
        console.log(`[ota-apply] ${blocker ?? 'reloading'} ${fetchedId.slice(0, 8)} after ${Date.now() - LAUNCHED_AT} ms`)
        if (blocker) return
        await AsyncStorage.setItem(OTA_APPLIED_KEY, fetchedId)
        // The clip already played to the end on this launch: don't play it again for the new
        // build right after. Mid-clip, it restarts with the reload, which reads as one splash.
        if (splashPlayRef.current === true && !splashUpRef.current) {
          await AsyncStorage.setItem(BOOT_SPLASH_KEY, splashRecord(localDay(), fetchedId)).catch(() => {})
        }
        if (touchedRef.current || sheetUpRef.current || pushRoutedRef.current || AppState.currentState !== 'active') return
        console.log('[push-route] reset ota-reload')
        await Updates.reloadAsync()
      }).catch(() => {})
  }, [])

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      setSession(session)
    })
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      setSession(session)
      if (event === 'SIGNED_IN' || event === 'SIGNED_OUT') { menuAnim.setValue(260); setShowMenu(false) }
      // A normal sign-out returns to the entry screen; a gate-driven one is on its way
      // to the sign-up form, so don't bounce it back to the entry screen.
      if (event === 'SIGNED_OUT') {
        // Every sign-out path in the app lands here, so this one line covers them all.
        signOutGoogle()
        setAdminOpen(null)
        setAdminPreview(null)
        // A sign-out ends any onboarding hand-off: Screen 2 belongs to the session that armed it.
        setOnbPending(null)
        setSigninPerm(null)
        AsyncStorage.removeItem(KEY_PENDING).catch(() => {})
        if (toSignUpRef.current) { toSignUpRef.current = false; setShowWelcome(false) }
        else setShowWelcome(true)
      }
      if (event === 'PASSWORD_RECOVERY') setShowPasswordReset(true)
      if (event === 'SIGNED_OUT') reconcileEventOwner(null, { signedOut: true }).catch(() => {})
    })
    return () => subscription.unsubscribe()
  }, [])

  // Supabase RN token auto-refresh: complement to autoRefreshToken:true in
  // lib/supabase.js. Keep the refresh ticker running only while foregrounded
  // (RN throttles JS timers in the background). Start once on mount because the
  // app launches 'active' and the 'change' event won't fire for that initial state.
  useEffect(() => {
    supabase.auth.startAutoRefresh()
    const sub = AppState.addEventListener('change', nextState => {
      if (nextState === 'active') supabase.auth.startAutoRefresh()
      else supabase.auth.stopAutoRefresh()
    })
    return () => sub.remove()
  }, [])

  useEffect(() => {
    async function handleDeepLink(url) {
      if (!url?.startsWith('ada://')) return
      if (isTestDeviceLink(url)) {
        await markTestDevice()
        Alert.alert(t('testDeviceTitle', deviceLangRef.current), t('testDeviceBody', deviceLangRef.current))
        return
      }
      // ADA Preview only (the function checks the binary): picks the splash clip for the next cold start.
      if (await applySplashPreviewLink(url)) return
      // Before the auth branch: a share link carries no tokens. Parked until the user is in the app.
      const duyId = parseDuyuruDeepLink(url)
      if (duyId) {
        bumpAnnouncementStat(duyId, 'app_link_open')
        if (duyuruReadyRef.current && openDuyuruRef.current) openDuyuruRef.current(duyId)
        else pendingDuyuruRef.current = duyId
        return
      }
      const evId = EVENTS_SOCIAL ? parseEventDeepLink(url) : null
      if (EVENTS_SOCIAL && (evId || isEventsListDeepLink(url))) {
        if (evId) bumpEventStat(evId, 'app_link_open')
        const target = evId || true
        if (duyuruReadyRef.current && openEventLinkRef.current) openEventLinkRef.current(target)
        else pendingEventLinkRef.current = target
        return
      }
      // ada://isletme-bagla/<code>: the link screen with the code filled in. The code is never logged.
      const orgLinkTarget = EVENTS_ORGANISER ? parseLinkPlaceDeepLink(url) : null
      if (orgLinkTarget) {
        pendingOrgLinkRef.current = { code: orgLinkTarget.code, at: Date.now() }
        if (duyuruReadyRef.current && runOrgLinkRef.current) runOrgLinkRef.current()
        return
      }
      try {
        const parsed     = new URL(url.replace('ada://', 'https://x/'))
        const qp         = parsed.searchParams
        const hp         = new URLSearchParams(parsed.hash.replace(/^#/, ''))
        const tokenHash  = qp.get('token_hash')  || hp.get('token_hash')
        const type       = qp.get('type')         || hp.get('type')
        const code       = qp.get('code')         || hp.get('code')
        const accessToken  = qp.get('access_token')  || hp.get('access_token')
        const refreshToken = qp.get('refresh_token') || hp.get('refresh_token')
        if (accessToken && refreshToken) {
          // A link opened while a guest replaces that session without a sign-out: clear its push token first.
          await endGuestSessionThen(() => supabase.auth.setSession({ access_token: accessToken, refresh_token: refreshToken }))
          if (type === 'recovery') setShowPasswordReset(true)
        } else if (tokenHash && type) {
          await endGuestSessionThen(() => supabase.auth.verifyOtp({ token_hash: tokenHash, type }))
          if (type === 'recovery') setShowPasswordReset(true)
        } else if (code) {
          await endGuestSessionThen(() => supabase.auth.exchangeCodeForSession(url))
          if (url.includes('recovery')) setShowPasswordReset(true)
        }
      } catch {}
    }
    Linking.getInitialURL().then(url => { if (url) handleDeepLink(url) })
    const sub = Linking.addEventListener('url', ({ url }) => handleDeepLink(url))
    return () => sub.remove()
  }, [])

  useEffect(() => {
    const sub = addBackListener(() => {
      // FIRST, above everything: a force-update block. Back must never reach the app from
      // here. From either escape screen it returns to the modal (the state it clears is what
      // forceBlocking is derived from, so the modal comes back on its own); on the modal
      // itself it is swallowed. The Modal's own onRequestClose is also a no-op — both exist
      // because which of the two wins the event is not worth depending on.
      if (updateTier === 'force') {
        if (showEmergencyModal) { setShowEmergencyModal(false); return true }
        if (showDutyList) { console.log('[push-route] reset backchain'); closeDutyList(); return true }
        return true
      }
      // The second duty-alert offer (Onboarding v2 S4). A Modal, whose onRequestClose takes Android back
      // first; this covers any dispatch that still reaches the chain. Topmost, so above the root overlays.
      if (dutyReoffer) { closeDutyReoffer(); return true }
      // These are root overlays, not <Modal>s, so there is no onRequestClose to catch
      // the hardware back button. They are topmost, so they go first — Oli's sheet above
      // the other two. OliGuide registers its own handler while open (which wins, being
      // the newest), but this effect re-registers on any of its 30+ deps and would then
      // fall through to `return false` and EXIT THE APP with the sheet still up.
      if (oliSheetOpen) { oliCloseRef.current?.(); return true }
      if (showMunicipalModal) { setShowMunicipalModal(false); return true }
      if (showEmergencyModal) { setShowEmergencyModal(false); return true }
      if (showMenu) { closeMenu(); return true }
      if (showPasswordReset) { setShowPasswordReset(false); return true }
      // Onboarding v2 roots. With no session only Start or Auth is on screen (nothing behind them renders):
      // back from Auth returns to Start, back on Start exits as Welcome did. Screen 2 never decides on back
      // (that would be a silent "Şimdi değil"): it exits, the pending key survives, and Screen 2 is back next
      // launch, as the wizard does.
      if (!sessionRef.current) { if (!showWelcome) { setShowWelcome(true); return true } return false }
      if (onbStepRef.current === 'duty') return false
      // The add form (events organiser) sits above everything the content selector shows after the provider screens: its own sheet first, then it saves and closes.
      if (eventForm) { if (eventFormBackRef.current?.()) return true; setEventForm(null); return true }
      // Duty first: a notification opens the duty list ON TOP of Notifications (slice 10).
      if (showDutyList) { console.log('[push-route] reset backchain'); closeDutyList(); return true }
      if (showNotifs) { closeNotifs(); return true }
      // Gated read-only directory. Sits with the other exempt surfaces so back returns to
      // the wizard; on the wizard itself nothing here matches and the chain falls through
      // to `return false`, which closes the app. That is deliberate and is NOT a skip —
      // the profile is still incomplete and the gate is there again next launch. A back
      // button that does nothing at all reads as a frozen screen.
      if (gateHealthList) { setGateHealthList(false); return true }
      if (openedEvent) { if (eventFromHome) closeEvents(); else setOpenedEvent(null); return true }
      if (showEvents) { closeEvents(); return true }
      if (openedDovec) { if (dovecBackRef.current?.()) return true; setOpenedDovec(false); return true }
      if (openedDorm) { setOpenedDorm(null); return true }
      if (openedRental) { setOpenedRental(null); return true }
      if (openedProperty) { setOpenedProperty(null); return true }
      if (showAgentOnboarding) { setShowAgentOnboarding(false); return true }
      if (showAccommodation) { setShowAccommodation(false); return true }
      if (showHotels) { setShowHotels(false); setHotelsQuery(''); return true }
      if (unclaimedFacility) { setUnclaimedFacility(null); return true }
      if (selectedFacility) { if (facilityBackRef.current?.()) return true; setSelectedFacility(null); return true }
      if (petsSubScreen === 'pethotel') { closePetHotel(); return true }
      if (petsSubScreen) { petsSubBack(); return true }
      if (showPets) { setShowPets(false); return true }
      if (showHomeServices) { if (homeServicesBackRef.current?.()) return true; setShowHomeServices(false); return true }
      if (showJobPostings)  { if (jobsBackRef.current?.()) return true; setShowJobPostings(false);  return true }
      if (showTransport) { if (transportBackRef.current?.()) return true; setShowTransport(false); return true }
      if (showDuyurular) { if (duyurularBackRef.current?.()) return true; setShowDuyurular(false); return true }
      if (showInsurance) { if (insuranceBackRef.current?.()) return true; setShowInsurance(false); return true }
      if (showGrooming) { if (groomingBackRef.current?.()) return true; setShowGrooming(false); return true }
      // Towing before Garages: Garages opens it on top of itself (slice 10).
      if (showTowing) { if (towingBackRef.current?.()) return true; setShowTowing(false); return true }
      if (showEhliyet) { setShowEhliyet(false); return true }
      // Top layer first (car or dealer page), then the list: back walks the way the user came.
      if (carsStack.length > 0) {
        if (carsStack[carsStack.length - 1].kind === 'post' && carPostBackRef.current) carPostBackRef.current()
        else closeCarsLayer()
        return true
      }
      if (showCars) { setShowCars(false); return true }
      if (showMyEvents) { setShowMyEvents(false); return true }
      if (showMarketplace) { if (marketplaceBackRef.current?.()) return true; setShowMarketplace(null); return true }
      // Partner page before the list: back steps partner -> list -> Home.
      if (eateryPartner) { if (eateryPartnerBackRef.current?.()) return true; if (eateryFromMap) setShowEatery(false); setEateryPartner(null); return true }
      if (showEatery) { if (eateryListBackRef.current?.()) return true; setShowEatery(false); return true }
      if (showGarages) { if (garagesBackRef.current?.()) return true; setShowGarages(false); return true }
      // Walks the module one level at a time: package -> package list -> landing. A bare
      // pop to null would skip the list entirely and read as the app losing its place.
      if (connectivitySub?.view === 'package' || connectivitySub === 'stores') { setConnectivitySub('operator'); return true }
      if (connectivitySub) { setConnectivitySub(null); return true }
      if (showEsim) { setShowEsim(false); setConnectivityOperator(null); return true }
      if (showLegal) { setShowLegal(false); return true }
      // The place profile first asks its own layer (the check-in page), then closes. Then the
      // Explore module's layers — submit, my submissions (+ its edit form), saved, group —
      // exactly as their buttons do, before the module itself closes.
      if (selectedExplorePlace) { if (placeBackRef.current?.()) return true; setSelectedExplorePlace(null); return true }
      // İşletmem / İşletmeni bağla sit under the Keşfet place page they can open ("Keşfet sayfanı gör").
      if (orgLink) { setOrgLink(null); return true }
      if (orgHub) { setOrgHub(null); return true }
      if ((showExploreBeach || showExplore) && exploreBackRef.current?.()) return true
      if (showExploreBeach)     { closeExploreBeach(); return true }
      if (showExplore)          { setShowExplore(false); return true }
      if (showCheckinFeed)      { if (checkinFeedBackRef.current?.()) return true; setShowCheckinFeed(false); return true }
      if (showExchangeRates) { setShowExchangeRates(false); return true }
      if (showLiveScores) { setShowLiveScores(false); return true }
      if (showNewcomerEssentials) { if (guideBackRef.current?.()) return true; setShowNewcomerEssentials(false); return true }
      // Below eSIM, Welcome Guide and Exchange Rates: Student Hub opens those ON TOP of itself
      // (they render earlier in the content chain), so Back must pop them before the hub.
      if (showStudentHub) { if (studentHubBackRef.current?.()) return true; setShowStudentHub(false); return true }
      if (adminPreview === 'dovec' && dovecBackRef.current?.()) return true
      if (adminPreview)         { setAdminPreview(null); return true }
      if (gamesSubScreen) { setGamesSubScreen(null); return true }
      if (showGames) { setShowGames(false); return true }
      // In-screen layers of the two tab-shell screens, asked through the same refs their own
      // buttons use: Home's Health directory and search, Profile's Legal view and its unsaved-
      // changes guard. Without these, back from the directory or search fell through to
      // `return false` and EXITED THE APP, and back from Profile threw unsaved edits away.
      if (activeTab === 'home' && homeBackRef.current?.()) return true
      if (activeTab === 'profile' && profileGuardRef.current?.back()) return true
      if (activeTab !== 'home') { setActiveTab('home'); return true }
      return false
    })
    return () => sub.remove()
  }, [updateTier, showMenu, showPasswordReset, showNotifs, showDutyList, showEvents, openedEvent, eventFromHome, unclaimedFacility, selectedFacility, activeTab, showAccommodation, showHotels, openedProperty, openedDorm, openedRental, openedDovec, showAgentOnboarding, showPets, petsSubScreen, petHotelFromMap, petsFrom, showHomeServices, showJobPostings, showTransport, showDuyurular, showInsurance, showGrooming, showGarages, showTowing, showEhliyet, showCars, carsStack, showMyEvents, eventForm, orgHub, orgLink, showMarketplace, showEatery, eateryPartner, eateryFromMap, gateHealthList, showStudentHub, showEsim, connectivitySub, showLegal, showExploreBeach, showExplore, showCheckinFeed, adminPreview, selectedExplorePlace, showNewcomerEssentials, showExchangeRates, showLiveScores, showGames, gamesSubScreen, showWelcome, showEmergencyModal, showMunicipalModal, oliSheetOpen, dutyReoffer])

  useEffect(() => {
    Promise.all([
      AsyncStorage.getItem('@trnc_onboarded'),
      AsyncStorage.getItem('@trnc_lang'),
      AsyncStorage.getItem('@trnc_policy_seen'),
      AsyncStorage.getItem(KEY_PENDING),
      AsyncStorage.getItem(KEY_DUTY_OFFER),
      AsyncStorage.getItem(KEY_DIRECT),
    ]).then(([onboardedVal, langVal, policySeenVal, pendingVal, dutyOfferVal, directVal]) => {
      rememberDutyOffer(dutyOfferVal)
      setDutyDirect(parseDirect(directVal))
      if (langVal) setPendingLang(langVal)
      setOnboarded(onboardedVal === 'true')
      setReturningDevice(onboardedVal === 'true')
      setPolicySeen(policySeenVal ?? null)
      setOnbPending(pendingVal ?? null)
    })
  }, [])

  async function markAllNotifsRead() {
    const unreadIds = notifications.filter(n => !n.read).map(n => n.id)
    if (!unreadIds.length) return
    await supabase.from('notifications').update({ read: true }).in('id', unreadIds)
    setNotifications(prev => prev.map(n => ({ ...n, read: true })))
  }

  async function clearAllNotifs() {
    const { error } = await supabase.from('notifications').delete().eq('user_id', session.user.id)
    if (error) throw error
    setNotifications([])
  }
  // Redesign: "Clear all" asks first and reports a failure instead of pretending.
  async function confirmClearAllNotifs() {
    setNotifClearError(null)
    try { await clearAllNotifs(); setNotifClearAsk(false) }
    catch { setNotifClearError(t('hrClearFailed', lang)) }
  }

  async function markNotifRead(item) {
    if (item.read) return
    await supabase.from('notifications').update({ read: true }).eq('id', item.id)
    setNotifications(prev => prev.map(n => n.id === item.id ? { ...n, read: true } : n))
  }

  // ─── Onboarding v2: Start -> (guest | Auth) -> [wizard] -> Screen 2 -> Home ────────────────
  // The rules are utils/onboardingState.js; these are only the storage writes, in the spec's order.

  // The first Start action on a device not yet onboarded: a new install meets the CURRENT policy at
  // signup and must never be told it "changed" (what completeOnboarding did).
  async function startFirstAction() {
    if (onboarded === true) return
    setPolicySeen(LEGAL_VERSION)
    try { await AsyncStorage.multiSet([[KEY_LANG, lang], [KEY_POLICY_SEEN, LEGAL_VERSION]]) } catch {}
  }
  async function setPending(value) {
    setOnbPending(value)
    try {
      if (value) await AsyncStorage.setItem(KEY_PENDING, value)
      else await AsyncStorage.removeItem(KEY_PENDING)
    } catch {}
  }
  const armPending = () => shouldArmPending({ onboarded: onboarded === true ? 'true' : null })

  // "Hemen başla": pending is on disk BEFORE the sign-in, so a kill in between still lands on Screen 2.
  async function startAsGuest() {
    await startFirstAction()
    if (armPending()) await setPending(PENDING_DUTY)
    return supabase.auth.signInAnonymously()
  }
  // "Giriş yap": 'signin' replaces whatever an abandoned Hemen başla / Kayıt ol left behind; after the sign-in
  // (and the wizard, if it runs) this device's notification permission decides Screen 2 or Home.
  async function startLogin() {
    await startFirstAction()
    setAuthMode('login'); setShowWelcome(false)
    await setPending(armPending() ? PENDING_SIGNIN : null)
  }
  async function startSignUp() {
    await startFirstAction()
    setAuthMode('signup'); setShowWelcome(false)
    if (armPending()) await setPending(PENDING_SIGNUP)
  }
  // AuthScreen's login/signup tabs (a user toggle only; the post-signup "log in" step keeps 'signup').
  function authModeChanged(mode) {
    if (mode === 'login') setPending(armPending() ? PENDING_SIGNIN : null)
    else if (mode === 'signup' && armPending()) setPending(PENDING_SIGNUP)
  }

  // Android 13 shows the permission prompt only once a channel exists.
  async function prepareDutyChannel() {
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('default', {
        name: 'default',
        importance: Notifications.AndroidImportance.MAX,
      }).catch(() => {})
    }
  }
  // Time-boxed: on a poor connection the token fetch can hang, and Home must not wait on it. Whatever
  // does not finish here is redone by the registration effect once pending clears.
  async function registerDutyPush() {
    const register = (async () => {
      const sess = sessionRef.current
      if (!Device.isDevice || !sess) return
      const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId: PUSH_PROJECT_ID })
      if (token && isGuest(sess)) await saveGuestPushToken(token, sess.user.id, deviceLangRef.current)
      else if (token) await savePushToken(token, sess.user.id)
    })().catch(e => { if (__DEV__) console.log('Push registration skipped:', e.message) })
    let timer
    await Promise.race([register, new Promise(r => { timer = setTimeout(r, DUTY_PUSH_WAIT_MS) })])
    clearTimeout(timer)
  }
  // Screen 2 and the second offer's "Bildirimleri aç": the screen IS the explanation, so straight to the OS
  // (no primer); already granted (Android <= 12 by default) skips the ask. Android channel first. Resolves true
  // when granted; a token or save failure never blocks Home (the next launch's silent registration retries).
  async function enableDutyPush() {
    await prepareDutyChannel()
    const current = await Notifications.getPermissionsAsync().catch(() => null)
    const { status } = current?.status === 'granted' ? current : await requestNotifications()
    if (status !== 'granted') return false
    await registerDutyPush()
    return true
  }
  // Screen 2 on Android 13+ (utils/directPushAsk.js): one asker per process, so a remount joins a running question.
  function directAsker() {
    if (!directAskRef.current) {
      directAskRef.current = createDirectPushAsk({
        storage: AsyncStorage,
        getPerm: () => Notifications.getPermissionsAsync(),
        prepare: prepareDutyChannel,
        request: requestNotifications,
        deniedOnce: wasDeniedOnce,
        markDenied: markDeniedOnce,
        register: registerDutyPush,
        onMarker: setDutyDirect,
        onOffer: rememberDutyOffer,
        log: logOnboardingEvent,
        now: Date.now,
      })
    }
    return directAskRef.current
  }
  // A fix from Screen 2's "Konumumu kullan": Home picks it up without a relaunch.
  function dutyLocation({ canAskAgain, coords }) {
    setLocationCanAsk(canAskAgain)
    if (!coords) return
    setUserLocation(coords)
    setLocationDenied(false)
    fetchWeather(coords)
  }
  // The home city just changed (Screen 2, Profile's city settings): Home follows without a relaunch.
  // `home` is the value just chosen (the storage write may still be in flight). Not a region
  // ('visiting', removed) → back to the GPS district, or none: Lefkoşa is a read fallback only.
  function homeCityChanged(home) {
    const isRegion = REGIONS.includes(home)
    const gps = userLocation ? resolveRegion(userLocation.latitude, userLocation.longitude) : null
    setDeviceRegion(isRegion ? home : gps)
    if (!userLocation) fetchWeather(weatherPointFor(isRegion ? home : profileRegionRef.current))
  }
  // Screen 2 resolves: city, outcome, tour chip, pending removed, THEN onboarded (so a kill in between
  // re-shows Screen 2 rather than skipping it), then Home.
  async function resolveDutyOffer({ outcome, city }) {
    if (city) { await setHomeCity(city); homeCityChanged(city) }
    rememberDutyOffer(outcome)   // before setPending(null) re-runs the registration effect
    try { await AsyncStorage.multiSet([[KEY_DUTY_OFFER, outcome], [KEY_TOUR_CHIP, TOUR_CHIP_ON]]) } catch {}
    setTourChip(true)
    await setPending(null)
    try { await AsyncStorage.setItem(KEY_ONBOARDED, 'true') } catch {}
    setOnboarded(true)
  }

  async function reloadFacilities() {
    const { data } = await supabase.from('facilities').select('*').order('name')
    if (data) setFacilities(data)
  }

  async function loadProviderFacility() {
    const { data: fac } = await supabase
      .from('facilities')
      .select('id, name, type, status, hidden_at, hidden_reason, membership_tier, trial_ends_at, phone, address, opening_hours, cover_image_url, logo_url, availability, description, languages, specialty, latitude, longitude, photos')
      .eq('provider_id', session?.user.id)
      .maybeSingle()
    setProviderFacility(fac ?? null)
    if (!fac) {
      const { data: claim } = await supabase
        .from('claim_requests')
        .select('id, requested_tier, facilities(name, type)')
        .eq('requester_id', session?.user.id)
        .eq('status', 'pending')
        .maybeSingle()
      setPendingClaim(claim ?? null)
    } else {
      setPendingClaim(null)
    }
  }

  // The profile read for one session, with bounded retries. A result for a session that is no longer the
  // current one is dropped; a final failure is keyed to that uid so App shows a Retry screen, not a spinner.
  async function loadProfile(session) {
    const uid = session.user.id
    const isCurrent = () => sessionRef.current?.user?.id === uid
    // Every TOKEN_REFRESHED re-runs this for the same uid; only the newest call may apply a result.
    const seq = ++profileLoadSeqRef.current
    const showFailed = err => {
      setProfileLoadOffline(isNetworkError(err))
      setProfileLoadFailedUid(uid)
    }
    const fetchProfile = signal => supabase.from('profiles').select(PROFILE_COLUMNS).eq('id', uid).abortSignal(signal).single()
    const { data, error } = await loadWithRetry(
      fetchProfile,
      {
        isCurrent,
        // No network: say so at once instead of ~40 s of grey cards; the retries go on behind the screen.
        onAttemptFailed: err => {
          if (!isNetworkError(err) || !isCurrent() || seq !== profileLoadSeqRef.current) return
          if (heldProfileUidRef.current === uid) return
          offlineShownRef.current = true
          showFailed(err)
        },
      },
    )
    const superseded = seq !== profileLoadSeqRef.current
    if (!isCurrent()) return
    // A failure from a superseded load is dropped. A SUCCESS from one is still applied while no profile is held
    // for this uid (a tick may supersede a load that is only retrying normally); heldProfileUidRef is set below with no await before it.
    if (error || !data) {
      if (superseded) return
      // A failed refresh-time reload must not replace a working app: keep the row already held for this uid.
      if (heldProfileUidRef.current !== uid) showFailed(error)
      return
    }
    if (superseded && heldProfileUidRef.current === uid) return
    setProfileLoadFailedUid(null)
    setLoadStalledUid(null)
    // Recovered behind the offline screen: Home's own reads (facilities, duty, ratings) failed too, so run them again.
    if (offlineShownRef.current) { offlineShownRef.current = false; setRetryCount(c => c + 1) }
    setProfile(data ?? null)
    setProfileUid(session.user.id)
    heldProfileUidRef.current = session.user.id

    // Language self-heal (SERVER column only — in-app already resolves a NULL
    // column via pendingLang since the L1 migration). A pre-auth/onboarding
    // language pick lives solely in AsyncStorage (@trnc_lang) because no session
    // exists at onboarding; persist it to the server the FIRST time the column is
    // still unset, so cross-user notifications and the duty-push edge function use
    // the right language. Reads @trnc_lang directly (not the possibly-stale
    // pendingLang state) to avoid a mount-effect race. Runs on every session load,
    // but writes at most once: the `== null` guard means an existing value is
    // never overwritten, and guests are excluded EXPLICITLY (they cannot write the
    // row — not left to the RLS block to fail silently).
    const storedLang = await AsyncStorage.getItem('@trnc_lang')
    const effectiveLang = data?.preferred_language || storedLang || 'English'
    if (data && data.preferred_language == null && !isGuest(session) && storedLang) {
      const { error: syncErr } = await supabase.from('profiles')
        .update({ preferred_language: storedLang }).eq('id', session.user.id)
      if (!syncErr) setProfile(prev => (prev ? { ...prev, preferred_language: storedLang } : prev))
    }

    // The signup tick, if one is waiting. Guests are excluded EXPLICITLY rather than
    // left to the RESTRICTIVE no_anon_update_profiles policy to reject silently —
    // same reasoning as the language self-heal above. `data` must exist: without the
    // row there is no recorded version to compare against, and the decision would be
    // made against `undefined`.
    if (data && !isGuest(session)) {
      const consent = await flushPendingConsent(session, data)
      if (consent) setProfile(prev => (prev ? { ...prev, ...consent } : prev))
    }

    // Onboarding v2: no automatic tour and no home-city question here any more. Screen 2 asks the
    // city; the tour is offered from Home (S3) and stays in Profile / the menu.
    if (data?.role === 'provider') {
      loadProviderFacility()
    }
  }

  loadProfileRef.current = loadProfile
  if (!profileRecoveryRef.current) {
    profileRecoveryRef.current = createProfileRecovery({
      loadOnce: s => loadProfileRef.current(s),
      isMissing: () => !!sessionRef.current && heldProfileUidRef.current !== sessionRef.current.user.id,
      current: () => sessionRef.current,
    })
  }

  useEffect(() => {
    sessionRef.current = session
    // Reset the UI only when the USER changes. Every TOKEN_REFRESHED is a new session object,
    // and the refresh that follows foregrounding closed Notifications under the user.
    const uid = session?.user?.id ?? null
    if (uid !== prevUidRef.current) {
      // The add form, its sheets and the draft row they hold belong to the account that opened them; this phone's copies of its drafts go at sign-out / deletion.
      // pendingEventFormRef stays: it holds only a guest's timestamp and has to outlive the guest's sign-out on the way to the sign-up form.
      if (prevUidRef.current) clearLocalEventDrafts(prevUidRef.current)
      setEventForm(null); setOrgFormSheet(null); dobIntentRef.current = null; orgIntentRef.current = null
      prevUidRef.current = uid
      menuAnim.setValue(260)
      setShowMenu(false)
      setShowNotifs(false)
    }
    if (!session) {
      dobIntentRef.current = null; orgIntentRef.current = null; setProfile(null); setProfileUid(null); heldProfileUidRef.current = null; setNotifications([]); setProviderFacility(undefined); setPendingClaim(undefined); setOwnsGarage(false); return
    }
    setProfileLoadFailedUid(null)
    profileRecoveryRef.current.load(session)
    setNotifsLoading(true)
    fetchNotifications(supabase, session.user.id, { guest: isGuest(session) })
      .then(({ data }) => { if (data) setNotifications(data); setNotifsLoading(false) })

    // Owns a garage? Drives the dark-launched garages tile for owners onboarded
    // before GARAGES_LIVE flips public. Guests can't own one — skip the query.
    if (!isGuest(session)) {
      supabase.from('facilities').select('id')
        .eq('provider_id', session.user.id).eq('type', 'garage').limit(1)
        .then(({ data }) => setOwnsGarage((data?.length ?? 0) > 0))
    } else {
      setOwnsGarage(false)
    }
  }, [session])

  // MET Norway, through OUR Edge Function (supabase/functions/weather): the phone never
  // talks to a weather provider and MET only ever sees our server. Rounded to 0.1°
  // (~10 km) here as well as on the server — our server never needs better, and the
  // privacy policy's Location section states this figure (check-privacy-parity ties the
  // two). POST body, never a query string: invocation logs record URLs.
  //
  // Called from load() AND from the City Welcome check, so the hero's temperature follows
  // a district change on resume. The key is claimed BEFORE the await: the cold-start
  // check and load() race, and an unchanged 0.1° cell is not worth a second request.
  // A failed fetch releases it so the next trigger can retry.
  async function fetchWeather(coords) {
    const wLat = Math.round(coords.latitude * 10) / 10
    const wLon = Math.round(coords.longitude * 10) / 10
    const key = `${wLat},${wLon}`
    if (weatherKeyRef.current === key) return
    weatherKeyRef.current = key
    try {
      const { data: weatherJson, error: wErr } = await supabase.functions.invoke('weather', { body: { lat: wLat, lon: wLon }, timeout: 8000 })
      // Latest request wins: a home-city change can overtake a slower earlier fetch.
      if (weatherKeyRef.current !== key) return
      if (weatherJson?.current) setWeatherData(weatherJson)
      else weatherKeyRef.current = null
    } catch { if (weatherKeyRef.current === key) weatherKeyRef.current = null }
  }

  // Which district is this device in, as far as the DEVICE knows.
  //
  // Slice 1's backfill deliberately left profiles.region NULL for everyone: the City
  // Welcome home city is DEVICE-LOCAL AsyncStorage and SQL cannot read it. This runs
  // where that data actually lives, and falls back to classifying the GPS fix.
  //
  // ⚠ RENAMED FROM gatePrefillRegion, AND THE GUARD WIDENED, IN THE HOME_V2 SLICE.
  //   It had exactly one consumer — the profile wizard's region prefill — so it was
  //   named for that consumer and skipped entirely when PROFILE_GATE_LIVE was false.
  //   The V2 hero is a second consumer, and under the old guard the hero would have
  //   silently shown its country-level fallback forever the day the gate flag went
  //   false: no error, no empty state, just a permanently generic hero and nothing
  //   pointing at the flag that caused it. A value two features read is not "the gate's
  //   prefill", so it stopped being called that.
  //
  //   'visiting' is a legitimate City Welcome answer and is NOT a region — the
  //   REGIONS.includes() test is what keeps it out, and it must stay.
  useEffect(() => {
    if (!PROFILE_GATE_LIVE && !HOME_V2_LIVE) return
    let cancelled = false
    loadCityWelcomeState().then(st => {
      if (cancelled) return
      if (st?.home && REGIONS.includes(st.home)) { setDeviceRegion(st.home); return }
      if (userLocation) {
        const r = resolveRegion(userLocation.latitude, userLocation.longitude)
        if (r) setDeviceRegion(r)
      }
    }).catch(() => {})
    return () => { cancelled = true }
  }, [userLocation])

  // Onboarding v2 "Giriş yap": the permission read that decides Screen 2 or Home (decideOnboardingStep).
  // A failed read must not hold the spinner: it counts as "the OS cannot ask", i.e. Home.
  useEffect(() => {
    if (!session || onbPending !== PENDING_SIGNIN || signinPerm) return
    let cancelled = false
    Notifications.getPermissionsAsync()
      .then(p => { if (!cancelled) setSigninPerm(p) })
      .catch(() => { if (!cancelled) setSigninPerm({ status: 'unavailable', canAskAgain: false }) })
    return () => { cancelled = true }
  }, [session?.user?.id, onbPending, signinPerm])

  // The profile's city is the weather fallback before Lefkoşa (load() reads the ref). It usually arrives
  // after load() has fetched, so with no fix and no device home city the weather follows it here.
  useEffect(() => {
    const region = REGIONS.includes(profile?.region) ? profile.region : null
    profileRegionRef.current = region
    if (!region || userLocation) return
    let cancelled = false
    loadCityWelcomeState().then(st => {
      if (!cancelled && !REGIONS.includes(st?.home)) fetchWeather(weatherPointFor(region))
    }).catch(() => {})
    return () => { cancelled = true }
  }, [profile?.region, userLocation])

  // Route medals earned as a guest (or whose award failed offline) land on the account at
  // the first signed-in session. Keyed on the user id: the session object churns on refresh.
  useEffect(() => {
    if (!ROUTE_MEDALS_LIVE || !session || isGuest(session)) return
    claimPendingMedals(session.user.id).catch(() => {})
  }, [session?.user?.id])

  // Following needs an account. The old guest mirror key goes once on a signed-in launch. Sign-out clears the match-only token
  // and keeps the follows, so a returning account registers it again here, without opening Canlı Skor (permission already
  // granted only, never a prompt; failures are silent). A partner account registers nothing and a saved token is cleared.
  useEffect(() => {
    if (!KTFF_FOLLOW || !session || isGuest(session)) return
    AsyncStorage.removeItem(LEGACY_GUEST_KEY).catch(() => {})
    if (!Device.isDevice) return
    // Language read when the token is saved: on a cold start the session can beat the @trnc_lang read into deviceLangRef.
    const savedLang = async () => (await AsyncStorage.getItem('@trnc_lang').catch(() => null)) || deviceLangRef.current
    syncFollowTokenForAccount(supabase, session.user.id, savedLang,
      { Notifications, Platform, projectId: PUSH_PROJECT_ID, save: saveFollowPushToken, clear: clearPartnerFollowToken }).catch(() => {})
  }, [session?.user?.id])

  // A sign-out that could not reach forget_event_push left its token to forget: retried at every launch, signed in or not, before anything
  // can use that token. Nothing stored = nothing happens.
  useEffect(() => { retryEventForget().catch(() => {}) }, [])
  // A session that ended or changed on its own (global sign-out elsewhere, dead refresh token, recovery link): the stored event yes belongs to the account
  // that gave it, so it is forgotten and dropped when another account (or none) is signed in. Does nothing without a stored event token or yes.
  // No session alone is NOT enough (an offline launch reports null while the stored session is kept): only a real SIGNED_OUT (listener above) or another signed-in user.
  useEffect(() => { if (session?.user?.id) reconcileEventOwner(session.user.id).catch(() => {}) }, [session?.user?.id])
  // EVENT_REMINDER_ASK: a phone that said yes to event reminders saves its address again at launch and on a language change (token rotation, an
  // earlier failed save); back from Settings with notifications allowed saves it too. Customer and admin accounts only.
  useEffect(() => {
    if (!EVENT_REMINDER_ASK || !session || isGuest(session) || profileUid !== session.user.id || !canGetMatchPush(profile?.role)) return
    let gone = false
    const run = async (resave) => {
      const deps = eventAskDeps()
      try { await resumeEventSettings(deps) } catch {}
      if (resave && !gone) { try { await resaveEventAddress(deps) } catch {} }
    }
    run(true)
    const sub = AppState.addEventListener('change', st => { if (st === 'active') run(false) })
    return () => { gone = true; sub.remove() }
  }, [session?.user?.id, profileUid, profile?.role, pendingLang])

  useEffect(() => {
    // Guests hold a token too since Onboarding v2 (set_guest_push, utils/signOut.js). A launch (pushRetry 0)
    // never prompts: it only picks up a permission already granted, and waits while an onboarding hand-off is
    // pending (unread, or Screen 2 still ahead: that screen asks). A tap (pushRetry > 0, the inbox's
    // "Bildirimleri aç") keeps its primer.
    if (!session) return
    if (pushRetry === 0 && onbPending !== null) return
    // Allowed through Canlı Skor's question: match notifications only, until a new tap asks for the rest.
    if (matchOnlyAtRetry.current === pushRetry) return
    // "Şimdi değil" on Screen 2: a launch never registers (Android <= 12 reports granted by default); the way
    // back is a tap (the second offer, the inbox row). 'denied' + granted = allowed later in Settings: registers.
    if (pushRetry === 0 && !launchMayRegisterPush(dutyOfferRef.current)) return
    async function registerPushToken() {
      try {
        if (!Device.isDevice) return
        const primerVariant = pushPrimerVariant.current ?? undefined
        pushPrimerVariant.current = null
        const { status } = pushRetry === 0
          ? await Notifications.getPermissionsAsync()
          : REDESIGN
            ? await requestWithPrimer('notifications', { variant: primerVariant })
            : await requestNotifications()
        if (status !== 'granted') return
        if (pushRetry > 0 && dutyOfferRef.current !== OFFER_GRANTED) {
          // A tap that ends granted lifts a Screen 2 "later"/"denied", so later launches register again.
          rememberDutyOffer(OFFER_GRANTED)
          AsyncStorage.setItem(KEY_DUTY_OFFER, OFFER_GRANTED).catch(() => {})
        }
        if (Platform.OS === 'android') {
          await Notifications.setNotificationChannelAsync('default', {
            name: 'default',
            importance: Notifications.AndroidImportance.MAX,
          })
        }
        const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId: PUSH_PROJECT_ID })
        if (token && isGuest(session)) {
          await saveGuestPushToken(token, session.user.id, deviceLangRef.current)
        } else if (token) {
          await savePushToken(token, session.user.id)
        }
      } catch (e) {
        if (__DEV__) console.log('Push registration skipped:', e.message)
      }
    }
    registerPushToken()
  }, [session, pushRetry, onbPending])

  // Bandabuliya pushes: a listing chat (20261184) opens the thread; a photo decision (marketplace-photo-review) opens
  // the listing. Gated like Student Hub: on a bundle where the module is dark the tap does nothing.
  const openMarketplacePush = data => {
    if (!MARKETPLACE) return false
    if (data.screen === 'marketplace_conversation') { setShowMarketplace({ view: 'inbox', conversationId: data.conversation_id ?? null }); return true }
    if (data.screen === 'marketplace') { setShowMarketplace({ view: 'listing', listingId: data.listing_id ?? null }); return true }
    return false
  }
  // Yeme-İçme order status: close whatever is open the way oliNavigate('eatery') does (plus the screens it leaves open that sit
  // above Yeme-İçme in the selector), then EateryScreen opens the order's restaurant, whose page carries the card.
  // Dark bundle: the tap does nothing. oliNavigate is read through its ref (set on every render beside its definition), so a
  // cold-start tap can never reach an unset binding; without it the module still opens.
  const openEateryOrderPush = data => {
    const code = orderPushCode(data)
    if (!EATERY || !code) return false
    setShowGames(false); setGamesSubScreen(null); setShowLegal(false); setShowGrooming(false); setShowGarages(false)
    setSelectedFacility(null); setUnclaimedFacility(null)
    if (oliNavigateRef.current) oliNavigateRef.current('eatery')
    else { setEateryPartner(null); setShowEatery(true) }
    setEateryFromMap(false)
    setEateryOrderTap({ code, at: Date.now() })
    return true
  }
  // A Canlı Skor follow push (reminder or result): close the layers that sit above Live Scores in the content selector and the
  // inbox, then open it on that match's league and week. Both must be positive integers or the tap does nothing.
  const openLiveScoresPush = data => {
    const leagueId = Number(data?.league_id), week = Number(data?.week)
    if (!KTFF_FOLLOW || !Number.isInteger(leagueId) || leagueId < 1 || !Number.isInteger(week) || week < 1) return false
    setShowNotifs(false); setShowDutyList(false); setShowEvents(false); setShowAgentOnboarding(false); setShowAccommodation(false)
    setShowHotels(false); setShowHomeServices(false); setShowJobPostings(false); setShowTransport(false); setShowDuyurular(false)
    setShowInsurance(false); setShowEsim(false); setConnectivitySub(null); setShowLegal(false); setShowExploreBeach(false)
    setShowExplore(false); setShowCheckinFeed(false); setSelectedExplorePlace(null)
    setShowLiveScores(true)
    setLiveScoresOpenAt({ leagueId, week, at: Date.now() })
    return true
  }
  // The photo-review reminder (20261196): close any preview so the role-first selector lands on AdminScreen.
  const openAdminPush = data => {
    const req = adminPushRequest(data)
    if (!req) return false
    setAdminPreview(null)
    setAdminOpen({ ...req, at: Date.now() })
    return true
  }

  // One place that acts on a push tap. The warm listener, the cold-start read and a tap parked before the session restored
  // all come through takePushResponse; utils/pushRoute.js decides, and the notification id stops one tap routing twice.
  // Breadcrumbs are plain console.log (read from logcat on a Preview build) and never carry ids, codes or text.
  const routePush = data => {
    switch (pushRoute(data, { studentHub: MODULE_FLAGS.studentHub, ktffFollow: KTFF_FOLLOW })) {
      case 'duty': dutyFromPushRef.current = true; setShowDutyList(true); break
      case 'weekend': openWeekendOnMap(); break
      case 'profile': setActiveTab('profile'); break
      case 'notifications': setShowNotifs(true); break
      case 'conversation': setPendingConvId(data.conversation_id ?? null); setShowStudentHub(true); break
      case 'eatery_order': openEateryOrderPush(data); break
      case 'live_scores': openLiveScoresPush(data); break
      case 'admin': openAdminPush(data); break
      case 'marketplace': openMarketplacePush(data); break
      case 'event': if (EVENTS_SOCIAL && data.event_id) openEventFromHome(data.event_id); break
      case 'event_directions': {
        if (!EVENTS_SOCIAL) break
        const lat = Number(data.lat), lng = Number(data.lng)
        if (data.lat != null && data.lng != null && Number.isFinite(lat) && Number.isFinite(lng)) {
          Linking.openURL(`https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`).catch(() => {})
        } else if (data.event_id) openEventFromHome(data.event_id)
        break
      }
    }
  }
  const takePushResponse = (response, source) => {
    const { action, id, data } = pushIntake(response, { hasSession: !!sessionRef.current, handled: handledPushIdsRef.current })
    const kind = action === 'none' ? null : pushRoute(data, { studentHub: MODULE_FLAGS.studentHub, ktffFollow: KTFF_FOLLOW })
    console.log(`[push-route] ${source} ${action} ${kind ?? '-'}`)
    if (action === 'park') { pendingPushRef.current = response; pushRoutedRef.current = true; return }
    if (action !== 'route') return
    if (id != null) handledPushIdsRef.current.add(id)
    pushRoutedRef.current = true
    routePush(data)
    // Handled once: cleared, so nothing in this runtime reads the same tap again.
    try { Notifications.clearLastNotificationResponse() } catch {}
  }

  useEffect(() => {
    const sub = Notifications.addNotificationResponseReceivedListener(response => takePushResponse(response, 'warm'))
    return () => sub.remove()
  }, [])

  // Cold-start tap (app killed, tapped, opened): first any tap parked while there was no session, then the last response.
  useEffect(() => {
    if (!session || handledColdStartRef.current) return
    handledColdStartRef.current = true
    const parked = pendingPushRef.current
    pendingPushRef.current = null
    if (parked) takePushResponse(parked, 'parked')
    Notifications.getLastNotificationResponseAsync().then(r => takePushResponse(r, 'cold')).catch(() => {})
  }, [session])

  useEffect(() => {
    setFacilityLoadError(false)
    async function load() {
      try {
      const favVal = await AsyncStorage.getItem('ada_favorites')
      if (favVal) setFavorites(new Set(JSON.parse(favVal)))
      const placeFavVal = await AsyncStorage.getItem('ada_fav_places')
      if (placeFavVal) setPlaceFavorites(new Set(JSON.parse(placeFavVal).map(id => MERGED_PLACE_IDS[id] || id)))

      // A hung request never settles on RN (no OkHttp timeout): every read is bounded, a timeout counts as an error.
      const { data, error } = await withTimeout(s => supabase.from('facilities').select('*').order('name').abortSignal(s), 10000)
        .catch(e => ({ data: null, error: e }))
      if (error) setFacilityLoadError(true)
      else { setFacilities(data ?? []); profileRecoveryRef.current.homeReadOk(sessionRef.current) }

      // localDateKey(), not toISOString(): TRNC is UTC+2/+3, so between local midnight
      // and 03:00 the UTC date is still YESTERDAY — exactly the hours someone needs this.
      const today = localDateKey()
      const { data: duty, error: dutyErr } = await withTimeout(s => supabase
        .from('duty_schedule').select('facility_id').eq('date', today).abortSignal(s).maybeSingle(), 10000)
        .catch(e => ({ data: null, error: e }))
      if (duty) setDutyFacilityId(duty.facility_id)
      if (!dutyErr) profileRecoveryRef.current.homeReadOk(sessionRef.current)


      // TODO: replace with a computed avg_rating + review_count column on facilities
      // once review volume grows, to avoid fetching every row on startup.
      const { data: reviewsData, error: revErr } = await withTimeout(s => supabase.from('reviews').select('facility_id, rating').limit(2000).abortSignal(s), 10000)
        .catch(e => ({ data: null, error: e }))
      if (!revErr) profileRecoveryRef.current.homeReadOk(sessionRef.current)
      if (reviewsData?.length) {
        const map = {}
        for (const r of reviewsData) {
          if (!map[r.facility_id]) map[r.facility_id] = { sum: 0, count: 0 }
          map[r.facility_id].sum += r.rating
          map[r.facility_id].count++
        }
        const ratings = {}
        for (const [id, v] of Object.entries(map)) {
          ratings[id] = { avg: (v.sum / v.count).toFixed(1), count: v.count }
        }
        setFacilityRatings(ratings)
      }

      let resolvedCoords = null
      // Onboarding v2: launch never asks. Location is asked in context only (Screen 2's "Konumumu kullan",
      // "near me", the map); a permission already granted is still read silently. locationDenied /
      // locationCanAsk are set as before, so distance sort and the "turn on location" offers still work.
      try {
        // Raced at 8 s: a timeout throws into the catch below, the same as no fix.
        await withTimeout(async () => {
          const perm = await Location.getForegroundPermissionsAsync()
          setLocationCanAsk(perm.canAskAgain !== false)
          if (perm.status !== 'granted') {
            setLocationDenied(true)
          } else {
            // Startup is not a tap: never the "turn on location" dialog (utils/locationServices.js).
            // Device location off → treated like denied; the app works without it.
            const loc = await passiveFix(Location.Accuracy.Balanced)
            if (!loc) setLocationDenied(true)
            else { setUserLocation(loc.coords); setLocationDenied(false); resolvedCoords = loc.coords }
          }
        }, 8000)
      } catch {
        setLocationDenied(true)
      }

      // No fix: the home city's weather point, else the profile's city, else Lefkoşa's (a read fallback, never stored).
      if (!resolvedCoords) {
        const st = await loadCityWelcomeState().catch(() => null)
        resolvedCoords = weatherPointFor(REGIONS.includes(st?.home) ? st.home : profileRegionRef.current)
      }
      // Home does not wait for the weather: loading ends first, the hero's temperature fills in when it lands.
      setLoading(false)
      await fetchWeather(resolvedCoords)
      } finally {
        // A throw anywhere above (e.g. JSON.parse of a corrupt favourites value) must not leave the skeleton up.
        setLoading(false)
      }
    }
    load()
  }, [retryCount])

  // Safety net: a session whose profile has not arrived after 45 s gets the Retry screen, not a skeleton forever.
  useEffect(() => {
    const uid = session?.user?.id
    if (!uid || !(loading || !profile)) { setLoadStalledUid(null); return }
    const timer = setTimeout(() => setLoadStalledUid(uid), 45000)
    return () => clearTimeout(timer)
  }, [session?.user?.id, loading, profile, retryCount])

  function retryProfileLoad() {
    const sess = sessionRef.current
    if (!sess) return
    offlineShownRef.current = false
    setProfileLoadFailedUid(null)
    setLoadStalledUid(null)
    setLoading(true)
    setRetryCount(c => c + 1)
    profileRecoveryRef.current.load(sess)
  }

  // On the failed/offline screen, coming back to the app retries by itself (the network is often back by then).
  const profileFailedHere = !!session && (profileLoadFailedUid === session.user.id || loadStalledUid === session.user.id)
  useEffect(() => {
    if (!profileFailedHere) return
    const sub = AppState.addEventListener('change', next => { if (next === 'active') retryProfileLoad() })
    return () => sub.remove()
  }, [profileFailedHere])

  // JS timers pause with the screen off and a hung fetch never fails, so the automatic retries can give up with nothing
  // left to ask again. While the screen is up, ask every 15 s when the profile is missing (the screen stays until it loads, no flicker to the skeleton).
  // A load still running after 10 s counts as hung and the tick supersedes it; a younger one is left alone. With the profile
  // already held (Home's own load stuck) the tick does nothing; Retry and foregrounding still work.
  useEffect(() => {
    if (!profileFailedHere) return
    const id = setInterval(() => {
      profileRecoveryRef.current.screenTick(sessionRef.current, () => { offlineShownRef.current = true })
    }, PROFILE_SCREEN_RETRY_MS)
    return () => clearInterval(id)
  }, [profileFailedHere])

  // ─── Roster health — SESSION-GATED, and that is the whole point ────────────
  //
  // Split out of the effect above on 2026-09-01. duty_list's read policy is
  // `FOR SELECT TO authenticated` — its NAME is "Anyone can read duty_list", its GRANT
  // is not — so a read that beats sign-in returns zero rows, and an RLS-blinded read is
  // indistinguishable from an empty table. Measured that day: anon 0, authenticated 1653.
  //
  // In the ungated effect this was not a race but a CERTAINTY on a first-ever launch:
  // no stored session exists, the read resolves 'absent', and because the deps were
  // [retryCount] it never re-ran when the guest session arrived — so the Home banner
  // claimed the roster was missing for the entire app session, against a full table.
  //
  // Deliberately NOT merged back into the effect above: that one loads favourites and
  // facilities, which work fine without a session and must not wait for sign-in.
  //
  // Keyed on session?.user?.id rather than session, so it re-runs when the guest session
  // lands and when a guest later signs in, but not on every token refresh — a refresh
  // yields a new session object carrying the same user id.
  useEffect(() => {
    if (!session) return
    let cancelled = false
    async function loadRosterHealth() {
      const today = localDateKey()
      // `region`, not head:true+count. The coverage check needs the DISTRICTS, and a
      // head request returns no rows to count them from. It is ~13 rows a day.
      const [{ data: dutyToday, error: todayErr }, { data: dutyNewest, error: newestErr }] = await Promise.all([
        // name + open_from too: dutyWindows matches each row to its facility (Şimdi açık).
        withTimeout(s => supabase.from('duty_list').select('name, region, open_from, open_until').eq('duty_date', today).abortSignal(s), 10000)
          .catch(e => ({ data: null, error: e })),
        withTimeout(s => supabase.from('duty_list').select('duty_date').order('duty_date', { ascending: false }).limit(1).abortSignal(s), 10000)
          .catch(e => ({ data: null, error: e })),
      ])
      if (cancelled) return
      // A failed read is NOT an empty roster. Before this, an error left both arrays null,
      // which scored as ABSENT and blamed the roster for a network problem.
      if (todayErr || newestErr) {
        setDutyToday({ loaded: true, error: true, rows: [], date: today })
        return
      }
      profileRecoveryRef.current.homeReadOk(sessionRef.current)
      setDutyToday({ loaded: true, error: false, rows: dutyToday ?? [], date: today })
      setDutyRosterStatus(dutyStatus({
        todayCount: dutyToday?.length ?? 0,
        todayDistricts: new Set((dutyToday ?? []).map(r => r.region)).size,
        maxDate: dutyNewest?.[0]?.duty_date ?? null,
      }))
    }
    loadRosterHealth()
    return () => { cancelled = true }
  }, [retryCount, dutyRetry, session?.user?.id])

  // "Bugün {n} eczane nöbette" must not survive midnight: on foreground, re-read when the
  // local date has changed since the last read. Same-day foregrounds cost nothing.
  useEffect(() => {
    const sub = AppState.addEventListener('change', next => {
      if (next === 'active' && dutyToday.date && dutyToday.date !== localDateKey()) setDutyRetry(n => n + 1)
    })
    return () => sub.remove()
  }, [dutyToday.date])

  // Store-update check — cold start, and foreground after >30 min away.
  //
  // Mirrors the city-welcome trigger below, with one difference that matters: that one has
  // to tell a REAL background -> active apart from an iOS control-centre pull-down, because
  // a stray 'active' would burn a 30-day cooldown. Here the elapsed-time gate does that work
  // — a pull-down is seconds, never 30 minutes — so the clock is the guard rather than the
  // state machine.
  //
  // A re-check that comes back null CLEARS a force block. That is the fail-open requirement,
  // not an oversight: if the server is unreachable on the second look, the user gets their
  // app back. A client-side force-update is a prompt, never a security boundary.
  useEffect(() => {
    let cancelled = false
    const prevState = { current: AppState.currentState }
    const backgroundedAt = { current: null }

    const check = async () => {
      const { tier, latestVersion } = await evaluateAppUpdate()
      if (cancelled) return
      setUpdateTier(tier)
      setUpdateLatestVersion(latestVersion)
    }

    check()

    const sub = AppState.addEventListener('change', next => {
      const wasAway = prevState.current.match(/inactive|background/)
      if (next.match(/inactive|background/) && backgroundedAt.current === null) {
        backgroundedAt.current = Date.now()
      }
      prevState.current = next
      if (wasAway && next === 'active') {
        const awayFor = backgroundedAt.current === null ? 0 : Date.now() - backgroundedAt.current
        backgroundedAt.current = null
        if (awayFor > FOREGROUND_RECHECK_MS) check()
      }
    })

    return () => { cancelled = true; sub.remove() }
  }, [])

  // City welcome — foreground trigger.
  //
  // Fires on cold start and on every background -> active transition. iOS also
  // emits 'active' when a transient overlay (notification centre, control
  // centre) is dismissed, so the previous state is tracked and only a real
  // background -> active counts — otherwise a pull-down would burn the city's
  // 30-day cooldown.
  useEffect(() => {
    let cancelled = false
    const prevState = { current: AppState.currentState }

    const check = async trigger => {
      const decision = await evaluateCityWelcome(trigger)
      if (cancelled) return
      // Kept even when the card is suppressed: the home-city question uses it to
      // say "Looks like you're in Kyrenia" as a HINT. It never pre-selects.
      setDetectedRegion(decision?.region ?? null)
      // No fix and no forced region: keep the last live district rather than dropping the
      // hero back to the home city. A fix OUTSIDE the TRNC does set null, and falls back.
      if (decision?.coords || decision?.region) setLiveRegion(decision.region ?? null)
      if (decision?.coords) fetchWeather(decision.coords)
      if (!decision?.show) return
      setCityWelcome(decision)
    }

    check('cold-start')

    const sub = AppState.addEventListener('change', next => {
      const wasBackgrounded = prevState.current.match(/inactive|background/)
      prevState.current = next
      if (wasBackgrounded && next === 'active') check('foreground')
    })

    return () => { cancelled = true; sub.remove() }
  }, [])

  // The customer hub: signed in (guest or not), on a customer role, with no
  // drawer, coach marks or facility sheet covering the screen. Gates both the
  // Ask Oli button and the city-welcome card — neither may appear over an auth
  // screen or a provider dashboard.
  const inCustomerHub =
    !!session && !!profile &&
    !['admin', 'provider', 'estate_agent', 'organizer', 'home_service_provider', 'insurance_provider'].includes(profile.role) &&
    !showMenu && !showCoachMarks &&
    !selectedFacility

  // The question outranks the card: if we do not yet know where they live, we
  // must not be welcoming them anywhere. (decideWelcome already guarantees this
  // — asked=false suppresses the card — but the two overlays share a slot, so
  // this makes the precedence explicit rather than incidental.)
  const homeCityAskVisible = showHomeCityAsk && inCustomerHub && !splashUp
  const cityWelcomeVisible = !!cityWelcome && inCustomerHub && !homeCityAskVisible && !splashUp
  // The policy notice's own rule, read HERE because the content selector below needs it and
  // policyNoticeVisible is assigned after the selector (Hermes: no TDZ, it would read undefined).
  const policyNoticeDue = policySeen !== undefined && (!session || profile !== null) &&
    shouldShowPolicyNotice({ seen: policySeen, termsVersion: profile?.terms_version ?? null,
                             current: LEGAL_VERSION, returning: returningDevice })
  // Onboarding v2 tour chip: customer/guest Home only, never alongside another prompt.
  const tourChipVisible = tourChip && inCustomerHub && !splashUp &&
    !policyNoticeDue && !cityWelcomeVisible && !homeCityAskVisible
  // Duty list opened with no GPS fix: the home city's pharmacies on top (Home, push taps, every
  // opener). An explicit dutyRegion (city-welcome link) wins; with a fix the list sorts by distance.
  const dutyHomeRegion = deviceRegion || (REGIONS.includes(profile?.region) ? profile.region : null)
  const dutyInitialRegion = dutyRegion ?? (userLocation ? null : dutyHomeRegion)

  // Burn the city's 30-day cooldown only once the card is actually on screen.
  // Marking it at decision time would spend the cooldown on a card the user
  // never saw — e.g. one decided while they were still on the auth screen.
  useEffect(() => {
    if (cityWelcomeVisible) markWelcomeShown(cityWelcome.region)
  }, [cityWelcomeVisible, cityWelcome?.region])

  const lang = profile?.preferred_language || pendingLang
  deviceLangRef.current = pendingLang

  // ─── AGE INELIGIBILITY IS TERMINAL, AND IS READ FROM THE ROW ──────────────
  //
  // Until 2026-09-13 this was session state inside the wizard, and the flag therefore
  // gated NOTHING: an account that declared an under-13 date of birth got the block
  // until it force-quit, then came back with age_ineligible = true — which made
  // gateActive read FALSE, because gateActive REQUIRED !age_ineligible — and fell
  // through to the customer tab shell. On an app that declares 13-15 / 16-17 / 18+ to
  // Google Play. Deriving it from the row is what makes relaunching not an escape.
  //
  // ⚠ DELIBERATELY NOT GATED ON PROFILE_GATE_LIVE. That flag is the emergency lever for
  //   the WIZARD — flipping it false unblocks every customer stuck at the door — and it
  //   must not also re-admit under-13 accounts as a side effect. A compliance control
  //   and a product kill-switch are different things and are not wired to each other.
  //
  // Scoped to `customer` for the same reason the wizard is: this flag has exactly one
  // writer in the app (ProfileSetupScreen's under-13 branch) and it only ever runs on a
  // customer. An admin is never locked out of the console by it.
  const ageIneligible =
    !!session && !isGuest(session) && !!profile &&
    profile.role === 'customer' && !!profile.age_ineligible

  // The `!profile.age_ineligible` clause below is now REDUNDANT — the branch above
  // short-circuits first — and it stays on purpose. It is the second of two independent
  // reasons the wizard cannot render for an ineligible account, so reordering the
  // content chain cannot quietly undo this fix.
  const gateActive =
    PROFILE_GATE_LIVE &&
    !!session && !isGuest(session) && !!profile &&
    profile.role === 'customer' &&
    !profile.age_ineligible &&
    (profile.profile_completed_at == null ||
     (profile.profile_schema_version ?? 0) < CURRENT_PROFILE_SCHEMA_VERSION)

  // ─── Onboarding v2 routing (utils/onboardingState.js) ──────────────────────
  // Above the password-reset return because the effect applying its writes is a hook. 'duty' renders
  // Screen 2 (after the wizard in the flow), 'wait' holds a spinner until the profile says whether it applies.
  const onbDecision = decideOnboardingStep({
    onboarded: onboarded === true ? 'true' : null,
    pending: onbPending,
    hasSession: !!session,
    isGuest: isGuest(session),
    role: profile?.role,
    ageIneligible,
    gateActive,
    profileLoaded: !!session && !!profile && profileUid === session.user.id,
    perm: signinPerm,
    directStarted: dutyDirect != null,
  })
  const onbReady = session !== undefined && onboarded !== null && onbPending !== undefined
  const onbStep = onbReady ? onbDecision.step : null
  onbStepRef.current = onbStep
  const onbWriteOnboarded = onbReady && onbDecision.writeOnboarded
  const onbClearPending = onbReady && onbDecision.clearPending
  useEffect(() => {
    if (onbWriteOnboarded) { setOnboarded(true); AsyncStorage.setItem(KEY_ONBOARDED, 'true').catch(() => {}) }
    if (onbClearPending) { setOnbPending(null); AsyncStorage.removeItem(KEY_PENDING).catch(() => {}) }
  }, [onbWriteOnboarded, onbClearPending])

  // A parked ada://duyuru/<id> link opens once the user is really in the app (not Start, Auth, Screen 2, the profile
  // gate or a force block). Same shape as the parked push tap above.
  const duyuruReady = onbStep === 'app' && !!session && !!profile && !loading && !gateActive && updateTier !== 'force'
  duyuruReadyRef.current = duyuruReady
  useEffect(() => {
    if (!duyuruReady || pendingDuyuruRef.current == null || !openDuyuruRef.current) return
    const id = pendingDuyuruRef.current
    pendingDuyuruRef.current = null
    openDuyuruRef.current(id)
  }, [duyuruReady])
  openedEventRef.current = openedEvent
  // A "Gidiyorum" tap parked by a guest (GoingToggle) lands here once a real account is in the app: the going row is
  // written first, then the event opens with the toggle on. Never on a guest session; older than 24 h is dropped.
  useEffect(() => {
    if (!EVENTS_SOCIAL || !duyuruReady || !session || isGuest(session)) return
    // Registered synchronously, before the storage read: a GoingToggle mounted on this commit holds its read for it.
    holdGoingReads((async () => {
      try {
        const raw = await AsyncStorage.getItem(PENDING_GOING_KEY)
        if (raw == null) return
        await AsyncStorage.removeItem(PENDING_GOING_KEY)
        const id = parsePendingGoing(raw)
        if (!id) return
        const ins = await supabase.from('event_going').insert({ user_id: session.user.id, event_id: id })
        if (openedEventRef.current?.id !== id) openEventFromHome(id)
        // Only a going that was really saved asks (23505 = it already was).
        return EVENT_REMINDER_ASK && (!ins?.error || ins.error.code === '23505') ? id : null
      } catch {}
    })()).then(id => { if (id) askEventAfterSignUp(id) })
  }, [duyuruReady, session?.user?.id])
  // A parked ada://isletme-bagla link opens the link screen once the user is in the app as a real account; a guest meets the
  // sign-in gate first and the link resumes after sign-up (App never unmounts, so the ref survives). Closing the gate drops it.
  useEffect(() => { if (duyuruReady && pendingOrgLinkRef.current != null) runOrgLinkRef.current?.() }, [duyuruReady, session?.user?.id])
  // A parked "Etkinlik ekle" from the guest gate runs once the account is real and its profile has loaded.
  useEffect(() => { if (duyuruReady && pendingEventFormRef.current != null) runEventFormRef.current?.() }, [duyuruReady, session?.user?.id, profileUid])
  // "Doğum tarihini ekle" (E2) took the person to Profil: once the date of birth is saved and `profile` has it, 18+ goes on to the form (every gate runs
  // again through openEventForm), under 18 gets E1. Leaving Profil without saving drops nothing: the intent just expires (30 min) or is cleared on sign-out.
  useEffect(() => {
    const it = dobIntentRef.current
    const dob = profile?.date_of_birth
    if (!it || !dob || !EVENTS_ORGANISER || profileUid !== session?.user?.id) return
    dobIntentRef.current = null
    setDobFocusAt(null)
    if (Date.now() - it.at > 30 * 60 * 1000) return
    if (!isAdultForOrder(dob)) { setOrgFormSheet('adult'); return }
    openEventForm({ ownerPlace: it.ownerPlace ?? null, draft: it.draft ?? null })
  }, [profile?.date_of_birth, profileUid])
  // ADA Preview only: Hakkında's E1 / E2 test buttons open the age sheet without touching the account (utils/orgAgePreview.js).
  useEffect(() => onAgeSheetRequest(kind => setOrgFormSheet(kind)), [])
  // The Events tab shows "Etkinlik ekle" to a signed-in account only while the server switch is open for it; asked again each time Events opens.
  useEffect(() => {
    const uid = session?.user?.id
    if (!EVENTS_ORGANISER || !uid || isGuest(session)) { setOrgAccess(false); return }
    let gone = false
    ;(async () => {
      try {
        const { data, error } = await supabase.rpc('my_event_access')
        if (!gone) setOrgAccess(!error && data === 'open')
      } catch { if (!gone) setOrgAccess(false) }
    })()
    return () => { gone = true }
  }, [session?.user?.id, showEvents])
  useEffect(() => {
    if (!duyuruReady || pendingEventLinkRef.current == null || !openEventLinkRef.current) return
    const target = pendingEventLinkRef.current
    pendingEventLinkRef.current = null
    openEventLinkRef.current(target)
  }, [duyuruReady])

  if (showPasswordReset) {
    return (
      <SafeAreaProvider>
        <ResetPasswordScreen onDone={() => setShowPasswordReset(false)} lang={profile?.preferred_language || pendingLang} />
      </SafeAreaProvider>
    )
  }

  // The Explore place profile. Inside the Explore module it renders as an OVERLAY over the
  // still-mounted list (Events/Accommodation pattern — module-internal only; never over the
  // tab shell, see slice2-diagnostic-record.md), so back keeps the list, its scroll, its
  // chips and the Saved view. From the map tab it is still a standalone screen, whose
  // place is kept by ExploreMapScreen's returnSnapshot.
  // The facility profile, built once: a standalone screen in its own branch, and an overlay
  // over the Pets vet directory (slice 5).
  const facilityProfileEl = selectedFacility ? (
    <FacilityProfileScreen
      facility={selectedFacility}
      lang={lang}
      session={session}
      isFavorite={favorites.has(selectedFacility.id)}
      onToggleFavorite={() => toggleFavorite(selectedFacility.id)}
      onRequireAccount={requireAccount}
      onBack={() => setSelectedFacility(null)}
      backRef={facilityBackRef}
    />
  ) : null
  const explorePlaceEl = selectedExplorePlace ? (
    <ExploreProfileScreen place={selectedExplorePlace} lang={lang} session={session} onBack={() => setSelectedExplorePlace(null)} onRequireAccount={requireAccount} isFavorite={placeFavorites.has(selectedExplorePlace.id)} onToggleFavorite={() => togglePlaceFavorite(selectedExplorePlace.id)} onAdNavigate={openAdRoute} backRef={placeBackRef} />
  ) : null
  let content
  // True only when the tab shell (the final else of the chain below) renders.
  // Every pushed module screen short-circuits earlier in that same chain, so this
  // IS "no pushed screen open" — derived from the chain itself rather than by
  // restating its ~25 flags, which would drift the moment a module is added.
  let inTabShell = false

  // Admins bypass the marketplace module gate to preview a "Coming soon" module.
  // (Mirrors the existing garagesTileVisible admin check.) Admins normally render
  // AdminScreen and don't reach the module chain, so in practice previewing a
  // gated module is done by flipping its MODULE_FLAGS entry, but the bypass is
  // kept for parity and any path that does reach these screens as admin.
  const isAdmin = profile?.role === 'admin'

  // ─── PROFILE COMPLETION GATE ────────────────────────────────────────────────
  // CUSTOMER-ONLY. "authenticated and not anonymous" would trap every admin, provider,
  // estate_agent, organizer, home_service_provider and insurance_provider behind a
  // wizard asking which university they attend — none of them has a display_name, so the
  // incomplete test is permanently true for them and the flip would lock you out of
  // AdminScreen. profiles.role is NOT NULL DEFAULT 'customer', so there is no null case.
  // ─── An ad's in-app destination, for every ad-bearing module screen ────────
  //
  // ONE map, here, rather than one per screen. HomeScreen already has moduleHandlers for
  // its tiles and reuses it for the Home slot; the module screens have no such map, and
  // giving each of them a partial copy is how they drift.
  //
  // The vocabulary is AD_ROUTES (constants/ads.js), enforced at INSERT by
  // ad_banners_route_check and re-checked client-side by isRenderable — an ad whose route
  // this bundle cannot resolve is DROPPED rather than drawn, because a paid banner that
  // does nothing when tapped reads to the advertiser as the app being broken.
  // scripts/check-ad-placement.mjs asserts every AD_ROUTES id appears below.
  //
  // ⚠ health, emergency and duty are deliberately NOT reachable. They are on the permanent
  //   exclusion list, and routing a paid banner INTO one monetises it at one remove.
  //
  // Opening a module from another module STACKS, exactly as a Home tile tap does — the
  // hardware-back chain pops them in order. That is existing behaviour, not new.
  function openAdRoute(route) {
    switch (route) {
      case 'accommodation':      setShowAccommodation(true); break
      case 'beaches':            setShowExploreBeach(true); break
      case 'esim':               setShowEsim(true); break
      case 'events':             setShowEvents(true); break
      case 'exchangeRates':      setShowExchangeRates(true); break
      case 'explore':            setShowExplore(true); break
      case 'games':              setShowGames(true); break
      case 'garages':            setShowGarages(true); break
      case 'grooming':           setShowGrooming(true); break
      case 'homeServices':       setShowHomeServices(true); break
      case 'insurance':          setShowInsurance(true); break
      case 'jobPostings':        setShowJobPostings(true); break
      case 'municipal':          setShowMunicipalModal(true); break
      case 'newcomerEssentials': setShowNewcomerEssentials(true); break
      case 'pets':               setShowPets(true); break
      case 'studentHub':         setShowStudentHub(true); break
      case 'towing':             setShowTowing(true); break
      case 'transport':          setShowTransport(true); break
    }
  }

  // ─── The store-update force block ──────────────────────────────────────────
  //
  // DERIVED from the two flags that already exist, NOT stored. A third `updateEscape` state
  // was the first design and it dead-ends iOS: tapping the emergency sheet's BACKDROP fires
  // SheetOverlay.onDismiss -> setShowEmergencyModal(false), while the separate escape state
  // stays 'emergency' — so the modal stays hidden, the selector renders the neutral backdrop,
  // and the user is on a blank screen. Android back rescues it; iOS has no hardware back.
  // Derived, every close path (backdrop, X, onBack, hardware back) re-shows the modal for
  // free, because visibility is computed from the flags those paths already set.
  //
  // Note it is `updateTier === 'force'` that gates the SELECTOR block below, not this — when
  // the escape is open we must still be inside that block, rendering the duty screen, rather
  // than falling through to the rest of the app. This gates only the MODAL.
  const forceBlocking = updateTier === 'force' && !showEmergencyModal && !showDutyList

  const bootReady = !(session === undefined || !fontsLoaded || onboarded === null || onbPending === undefined)
  if (!bootReady) {
    content = <View style={styles.center}><ActivityIndicator size="large" color={colors.primary} /></View>
  // ─── FORCE UPDATE: position 2, and the position is the design ──────────────
  //
  // Below the splash (nothing renders before fonts are ready), and ABOVE EVERYTHING ELSE —
  // including Start (Onboarding v2: a new install on a blocked binary meets the block, not
  // Start) and the auth branches. That last part is not a preference: a signed-out user tapping
  // the emergency escape would otherwise land on StartScreen behind a hidden modal.
  //
  // ONE READABLE ALLOW-LIST, exactly like the gateActive block below, for the reason its
  // comment gives: if this fell through to the ~25-branch chain, "what is reachable while
  // force-blocked" would be an emergent property of 25 conditions spread over 350 lines, and
  // a module added later could widen it by accident. Nothing not named here is reachable —
  // tabs, deep links and every module are simply not rendered. A duty push deep link while
  // blocked lands on the roster, which is the exempt screen anyway.
  //
  // The emergency numbers are NOT here: they are a root overlay in the final return
  // (showEmergencyModal) and render over whatever this produces, so they need no branch.
  //
  // The neutral backdrop is deliberate. The modal's scrim is translucent, and rendering the
  // real app underneath would show a user their tabs through a block they cannot dismiss.
  //
  // inTabShell is only set in the final else, so short-circuiting here also keeps the Ask Oli
  // FAB and PolicyUpdateNotice off the screen — the force modal can never collide with them.
  } else if (updateTier === 'force') {
    content = showDutyList
      ? <DutyListScreen onBack={closeDutyList} lang={lang} userLocation={userLocation} locationDenied={locationDenied} locationCanAsk={locationCanAsk} onEnableLocation={enableLocation} initialRegion={dutyInitialRegion} />
      : <View style={styles.center} />
  } else if (ageDeletedNotice) {
    // A sign-out that failed offline would leave a session for a deleted user; retry it here.
    content = <AgeIneligibleScreen lang={lang} onDone={() => {
      setAgeDeletedNotice(false)
      // Safety sign-out (under-13): every device. The Google/Apple account is already deleted (no row, no token to clear).
      if (sessionRef.current) signOutEverywhere({ clearToken: false })
    }} />
  } else if (!session && showWelcome) {
    // Onboarding v2: Start replaces Welcome (and the 4-page intro) and is where sign-out lands.
    content = (
      <StartScreen
        lang={lang}
        onLangChange={l => { setPendingLang(l); AsyncStorage.setItem('@trnc_lang', l).catch(() => {}) }}
        onStart={startAsGuest}
        onLogin={startLogin}
        onSignUp={startSignUp}
        // start_choice_* = first-time phones only (the ones that get Screen 2); a returning phone's taps are
        // deliberately not counted, they would inflate the Screen 2 reach denominator.
        logChoices={armPending()}
      />
    )
  } else if (!session) {
    content = <AuthScreen lang={lang} initialMode={authMode} onBack={() => { setMapEventsMode(false); setOpenedEvent(null); setEventFromHome(false); setShowEvents(false); setShowWelcome(true) }} onModeChange={authModeChanged} onLangChange={l => { setPendingLang(l); AsyncStorage.setItem('@trnc_lang', l).catch(() => {}) }} />
  } else if (profileLoadFailedUid === session.user.id || loadStalledUid === session.user.id) {
    content = <ProfileLoadFailedScreen lang={lang} offline={profileLoadOffline && profileLoadFailedUid === session.user.id} onRetry={retryProfileLoad} />
  } else if ((loading || !profile) && (onbPending === PENDING_DUTY || onbPending === PENDING_SIGNIN)) {
    // Onboarding v2: Screen 2 comes next (or may, after Giriş yap), so a Home-shaped skeleton here would flash
    // a screen the user is not going to.
    content = <PageCanvas><SplashStatusBar style="dark" /><View style={styles.centerOnPage}><ActivityIndicator size="large" color={colors.primary} /></View></PageCanvas>
  } else if (loading || !profile) {
    content = (
      <PageCanvas>
      <SafeAreaView style={styles.rootFill} edges={['top']}>
        <SplashStatusBar style="dark" />
        <View style={styles.container}>
          {/* Mimics HomeScreen's real top bar, which is a CENTRED logo (absolutely
              positioned) plus a right-hand pair. The old version was three flat children
              in a flex-end row, so all three bunched against the right edge and none of
              them matched the thing they stand in for — wrong sizes, wrong places. Here
              flex-end is CORRECT, exactly as it is on HomeScreen: the logo is absolute,
              so the only child in the flow is the right-hand group. */}
          <View style={styles.skeletonHeader}>
            <View style={styles.skeletonLogoWrap} pointerEvents="none">
              <Skeleton width={110} height={54} borderRadius={10} style={styles.boneOnPage} />
            </View>
            <View style={styles.skeletonHeaderRight}>
              <Skeleton width={34} height={34} borderRadius={17} style={styles.boneOnPage} />
              <Skeleton width={34} height={34} borderRadius={10} style={styles.boneOnPage} />
            </View>
          </View>
          <Skeleton width="100%" height={44} borderRadius={12} style={[styles.boneOnPage, { marginBottom: 10 }]} />
          <View style={{ flexDirection: 'row', gap: 8, marginBottom: 10 }}>
            <Skeleton width={72} height={30} borderRadius={20} style={styles.boneOnPage} />
            <Skeleton width={80} height={30} borderRadius={20} style={styles.boneOnPage} />
            <Skeleton width={64} height={30} borderRadius={20} style={styles.boneOnPage} />
          </View>
          <View style={{ flex: 1 }}>
            {[0, 1, 2, 3, 4].map(i => <FacilityCardSkeleton key={i} />)}
          </View>
        </View>
      </SafeAreaView>
      </PageCanvas>
    )
  } else if (ageIneligible) {
    // BEFORE the gate, and before every exempt screen it renders. An ineligible account
    // reaches nothing else: no duty roster, no health directory, no facility profile.
    // That is a change from the old in-session block only in that it now survives a
    // relaunch — the old screen returned early inside the wizard and reached none of
    // them either.
    //
    // ⚠ ONE EXCEPTION, ADDED DELIBERATELY 2026-09-25: the force-update block sits ABOVE
    // this branch, so an ineligible account on an unsupported binary DOES reach the
    // emergency numbers and the duty roster — through the force modal's escape link, on
    // the same terms as everybody else. "Reaches nothing else" is therefore true of this
    // branch and no longer true of the app as a whole.
    // Berke's call, and the reasoning is that an emergency number is not a feature you
    // withhold from a 12-year-old: age eligibility governs holding an ACCOUNT, not seeing
    // a phone number for an ambulance. The exception is scoped to the force-blocked case
    // only — nothing about the ordinary ineligible path changed.
    content = <AgeIneligibleScreen lang={lang} />
  } else if (onbStep === 'wait') {
    // Onboarding v2: the held profile is not this session's yet; Screen 2 or Home is decided once it is.
    content = <PageCanvas><SplashStatusBar style="dark" /><View style={styles.centerOnPage}><ActivityIndicator size="large" color={colors.primary} /></View></PageCanvas>
  } else if (onbStep === 'duty') {
    // Onboarding v2 Screen 2. After the wizard in the FLOW although above it here: decideOnboardingStep never
    // returns 'duty' while gateActive or ageIneligible holds (the wizard runs first and hands 'signup' on as
    // 'duty'), nor for any role but customer / guest. It sits above the gate block because check-profile-gate
    // pins that block's end to the admin branch.
    content = <DutyAlertsScreen lang={lang} onEnableNotifications={enableDutyPush} onResolve={resolveDutyOffer} onLocation={dutyLocation} hasLocation={!!userLocation}
      direct={asksDirectly({ os: Platform.OS, version: Platform.Version }) ? directAsker() : undefined}
      covered={splashUp}
      initialCity={REGIONS.includes(profile?.region) ? profile.region : null} />
  } else if (gateActive) {
    // ONE READABLE ALLOW-LIST of what a gated user may reach. This block renders the
    // exempt screens ITSELF rather than falling through to the ~25-branch chain below:
    // if it fell through, "what is reachable while gated" would be an emergent property
    // of 25 conditions spread over 350 lines, and adding a module later could widen the
    // gate by accident. Nothing not named here is reachable — see GATE_EXEMPT_MODULES
    // (${GATE_EXEMPT_MODULES.join(', ')}), whose real contract is GATE_EXEMPT_SCREENS.
    //
    // showDutyList is FIRST so a push-notification deep link (`data.screen === 'duty'`,
    // the listener above) lands on the roster and not on the wizard — by construction
    // rather than by a special case. Back from any of these returns to the wizard.
    //
    // All READ-ONLY: requireProfileCompletion replaces the guest sheet on the one prop
    // FacilityProfileScreen routes every write through — questions, reports and, since
    // 20261004, reviews. There is no second path to close: booking was the only write
    // that did not go through onRequireAccount, and it is gone.
    if (showDutyList) {
      content = <DutyListScreen onBack={closeDutyList} lang={lang} userLocation={userLocation} locationDenied={locationDenied} locationCanAsk={locationCanAsk} onEnableLocation={enableLocation} initialRegion={dutyInitialRegion} />
    } else if (showTowing) {
      content = <TowingScreen lang={lang} userLocation={userLocation} onBack={() => setShowTowing(false)} backRef={towingBackRef} />
    } else if (selectedFacility) {
      content = <FacilityProfileScreen
        facility={selectedFacility}
        lang={lang}
        session={session}
        isFavorite={favorites.has(selectedFacility.id)}
        onToggleFavorite={() => toggleFavorite(selectedFacility.id)}
        onBack={() => setSelectedFacility(null)}
        onRequireAccount={requireProfileCompletion}
      />
    } else if (gateHealthList) {
      content = <HomeScreen
            dutyWindows={dutyWindows}
        lang={lang}
        facilities={facilities}
        dutyFacilityId={dutyFacilityId}
        dutyRosterStatus={dutyRosterStatus}
        userLocation={userLocation}
        facilityRatings={facilityRatings}
        favorites={favorites}
        notifications={notifications}
        facilityLoadError={facilityLoadError}
        locationDenied={locationDenied} locationCanAsk={locationCanAsk} onEnableLocation={enableLocation}
        weatherData={weatherData}
        forceFacilityList
        hideHeaderActions
        onExitFacilityList={() => setGateHealthList(false)}
        onSelectFacility={setSelectedFacility}
        onUnclaimedFacility={setUnclaimedFacility}
        onToggleFavorite={toggleFavorite}
        onShowDutyList={() => setShowDutyList(true)}
        onRetry={() => { setLoading(true); setRetryCount(c => c + 1) }}
      />
    } else {
      content = <ProfileSetupScreen
        session={session}
        lang={lang}
        profile={profile}
        prefillRegion={deviceRegion}
        onDone={() => {
          setGateHealthList(false)
          // Onboarding v2: a signup's wizard hands on to Screen 2. Set BEFORE the reload, synchronously: the
          // decision after it would otherwise see 'signup' on a complete profile and clear it.
          const next = pendingAfterWizard(onbPending)
          if (next !== onbPending) { setOnbPending(next); AsyncStorage.setItem(KEY_PENDING, next).catch(() => {}) }
          reloadProfile()
        }}
        /* The under-13 branch writes the flag and then hands over HERE rather than
           rendering its own screen. Updating the row we already hold is enough — the
           write has already succeeded by this point, and the branch above re-derives
           from it on this render and on every launch after. No second code path, and
           no network call standing between the flag and the block it causes. */
        onAgeIneligible={() => setProfile(p => (p ? { ...p, age_ineligible: true } : p))}
        onAgeIneligibleDeleted={() => setAgeDeletedNotice(true)}
        onEmergencyNumbers={() => setShowEmergencyModal(true)}
        onDutyList={() => setShowDutyList(true)}
        onHealthDirectory={() => setGateHealthList(true)}
        /* selectLang, not a bespoke handler: it writes profiles.preferred_language,
           updates the device copy AND the in-memory profile, so the wizard re-renders in
           the new language without being remounted — the field values the user has
           already typed are component state and survive. The global language modal at the
           bottom of this file is NOT reachable while gated (it lives inside the tab-shell
           return), which is why the wizard carries its own picker. */
        onLangChange={selectLang}
      />
    }
  } else if (profile.role === 'admin' && !adminPreview) {
    content = <AdminScreen session={session} lang={lang} onShowExplore={() => setAdminPreview('explore')} onShowStudentHub={() => setAdminPreview('studentHub')}
      onShowDovec={() => setAdminPreview('dovec')} dovecPreviewLang={dovecPreviewLang} onDovecPreviewLang={setDovecPreviewLang}
      onShowExploreReview={EXPLORE_REVIEW ? () => setAdminPreview('exploreMap') : undefined}
      openRequest={adminOpen} onOpenRequestHandled={() => setAdminOpen(null)} />
  } else if (profile.role === 'provider') {
    if (providerFacility === undefined || (providerFacility === null && pendingClaim === undefined)) {
      content = <View style={styles.center}><ActivityIndicator size="large" color={colors.primary} /></View>
    } else if (providerFacility === null && pendingClaim) {
      content = (
        <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
          <View style={styles.center}>
            <Text style={{ fontSize: 48, marginBottom: 20 }}>⏳</Text>
            <Text style={styles.wordmark}>{t('claimPending', lang)}</Text>
            <Text style={[styles.subText, { marginTop: 12, marginBottom: 24 }]}>
              {t('claimPendingSub', lang).replace('{name}', pendingClaim.facilities?.name ?? 'your facility')}
            </Text>
            <Text style={styles.memberIdLabel}>{t('membershipId', lang)}</Text>
            <Text style={styles.memberIdValue}>{session.user.id.replace(/-/g, '').slice(0, 12).toUpperCase()}</Text>
            <TouchableOpacity onPress={() => supabase.auth.signOut()} style={{ marginTop: 32 }}>
              <Text style={styles.signOutLink}>{t('signOut', lang)}</Text>
            </TouchableOpacity>
          </View>
        </SafeAreaView>
      )
    } else if (providerFacility === null) {
      content = <ProviderOnboardingScreen session={session} lang={lang} onDone={loadProviderFacility} />
    } else if (providerFacility.status === 'pending') {
      content = (
        <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
          <View style={styles.center}>
            <Text style={{ fontSize: 48, marginBottom: 20 }}>⏳</Text>
            <Text style={styles.wordmark}>{t('pendingVerification', lang)}</Text>
            <Text style={[styles.subText, { marginTop: 12, marginBottom: 24 }]}>
              {t('pendingVerificationSub', lang)}
            </Text>
            <Text style={styles.memberIdLabel}>{t('membershipId', lang)}</Text>
            <Text style={styles.memberIdValue}>{session.user.id.replace(/-/g, '').slice(0, 12).toUpperCase()}</Text>
            <TouchableOpacity onPress={() => supabase.auth.signOut()} style={{ marginTop: 32 }}>
              <Text style={styles.signOutLink}>{t('signOut', lang)}</Text>
            </TouchableOpacity>
          </View>
        </SafeAreaView>
      )
    } else if (providerFacility.status === 'suspended') {
      content = (
        <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
          <View style={styles.center}>
            <Text style={{ fontSize: 48, marginBottom: 20 }}>🔒</Text>
            <Text style={styles.wordmark}>{t('accountSuspended', lang)}</Text>
            <Text style={[styles.subText, { marginTop: 12, marginBottom: 24 }]}>
              {t('accountSuspendedSub', lang)}
            </Text>
            <Text style={styles.memberIdLabel}>{t('membershipId', lang)}</Text>
            <Text style={styles.memberIdValue}>{session.user.id.replace(/-/g, '').slice(0, 12).toUpperCase()}</Text>
            <TouchableOpacity onPress={() => supabase.auth.signOut()} style={{ marginTop: 32 }}>
              <Text style={styles.signOutLink}>{t('signOut', lang)}</Text>
            </TouchableOpacity>
          </View>
        </SafeAreaView>
      )
    } else if (providerFacility.status === 'trial' && providerFacility.trial_ends_at && new Date() > new Date(providerFacility.trial_ends_at)) {
      content = (
        <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
          <View style={styles.center}>
            <Text style={{ fontSize: 48, marginBottom: 20 }}>⌛</Text>
            <Text style={styles.wordmark}>{t('trialEnded', lang)}</Text>
            <Text style={[styles.subText, { marginTop: 12, marginBottom: 24 }]}>
              {t('trialEndedSub', lang).replace('{tier}', providerFacility.membership_tier === 'pro' ? 'Pro' : 'Basic')}
            </Text>
            <Text style={styles.memberIdLabel}>{t('membershipId', lang)}</Text>
            <Text style={styles.memberIdValue}>{session.user.id.replace(/-/g, '').slice(0, 12).toUpperCase()}</Text>
            <TouchableOpacity onPress={() => supabase.auth.signOut()} style={{ marginTop: 32 }}>
              <Text style={styles.signOutLink}>{t('signOut', lang)}</Text>
            </TouchableOpacity>
          </View>
        </SafeAreaView>
      )
    } else {
      const trialDaysLeft = providerFacility.status === 'trial' && providerFacility.trial_ends_at
        ? Math.max(0, Math.ceil((new Date(providerFacility.trial_ends_at) - new Date()) / 86400000))
        : null
      content = <ProviderScreen session={session} lang={lang} facility={providerFacility} trialDaysLeft={trialDaysLeft} onFacilityUpdated={() => { loadProviderFacility(); reloadFacilities() }} />
    }
  } else if (profile.role === 'estate_agent') {
    content = <EstateAgentDashboardScreen session={session} lang={lang} />
  } else if (profile.role === 'organizer') {
    content = <OrganizerScreen session={session} lang={lang} />
  // Gated with the rest of self-registration. Nothing is stranded: confirmed 2026-09-09
  // that no account anywhere holds this role. If one ever does while the flag is false it
  // falls through to the ordinary customer hub, which is the right landing for someone
  // who cannot have a listing — a dashboard for a listing that cannot exist is the broken
  // outcome, not the safe one.
  } else if (HS_SELF_REGISTRATION && profile.role === 'home_service_provider') {
    content = <HomeServiceDashboardScreen session={session} lang={lang} />
  } else if (profile.role === 'insurance_provider') {
    content = <InsuranceDashboardScreen session={session} lang={lang} />
  // Duty list ABOVE Notifications: a notification opens it on top, and back returns to the
  // notifications at the same scroll (slice 10).
  } else if (eventForm && EVENTS_ORGANISER && session?.user?.id === eventForm.uid) {
    content = <EventFormScreen key={`${eventForm.draft?.id ?? 'new'}:${eventForm.at ?? 0}`} session={session} lang={lang} profile={profile} draft={eventForm.draft} ownerPlace={eventForm.ownerPlace} userLocation={userLocation}
      backRef={eventFormBackRef} onBack={() => setEventForm(null)} onAddAnother={() => openEventForm({ ownerPlace: eventForm.ownerPlace })} />
  } else if (showDutyList) {
    content = <DutyListScreen onBack={closeDutyList} lang={lang} userLocation={userLocation} locationDenied={locationDenied} locationCanAsk={locationCanAsk} onEnableLocation={enableLocation} initialRegion={dutyInitialRegion} />
  } else if (showNotifs) {
    content = <NotificationsScreen
      notifications={notifications}
      loading={notifsLoading}
      lang={lang}
      onBack={closeNotifs}
      onMarkAllRead={markAllNotifsRead}
      onClearAll={REDESIGN ? () => { setNotifClearError(null); setNotifClearAsk(true) } : () => clearAllNotifs().catch(() => {})}
      onMarkRead={markNotifRead}
      onNotifPress={item => {
        const route = notificationRoute(item)
        if (route !== 'marketplace_listing') listingTapRef.current.cancel()
        if (route === 'weekend') openWeekendOnMap()
        else if (route === 'marketplace') { closeNotifs(); setShowMarketplace('mine') }
        else if (route === 'marketplace_listing') listingTapRef.current.run(() => marketplaceListingTarget(item.listing_id, getMarketplaceListing), target => { closeNotifs(); setShowMarketplace(target) })
        else if (route === 'marketplace_conversation') { closeNotifs(); setShowMarketplace({ view: 'inbox', conversationId: item.conversation_id }) }
        else setShowDutyList(true)
      }}
      onEnablePush={() => setPushRetry(n => n + 1)}
      offerLater={dutyOffer === OFFER_LATER}
      uid={session?.user?.id}
    />
  } else if (showEvents) {
    content = (MODULE_FLAGS.events || isAdmin)
      ? <EventsScreen lang={lang} onBack={closeEvents} initialDistrict={eventsDistrict} onAdNavigate={openAdRoute}
          session={session} onRequireAccount={requireAccount} onGoingAdded={askPushAfterGoing}
          selectedEvent={openedEvent} onOpenEvent={setOpenedEvent} onCloseEvent={() => (eventFromHome ? closeEvents() : setOpenedEvent(null))}
          adult={viewerIsAdult(session, profileUid, profile?.date_of_birth, isAdultForOrder)}
          onAddEvent={EVENTS_ORGANISER && (isGuest(session) || (orgAccess && !(profile?.date_of_birth && !isAdultForOrder(profile.date_of_birth)))) ? () => openEventForm({}) : null} />
      : <ComingSoonScreen lang={lang} moduleKey="events" titleKey="menuEvents" session={session} onBack={closeEvents} />
  // PARKED, NOT DEAD. `showAgentOnboarding` is never set to true any more: the only
  // caller was the "become an agent" CTA on AccommodationScreen, removed in Slice 3c
  // because the self-serve marketplace is parked in favour of the partner feed.
  //
  // This branch is kept intact ON PURPOSE so reviving the flow is ONE line — restore
  // the prop on <AccommodationScreen> above:
  //     onBecomeAgent={() => { if (requireAccount('gateEstateAgent')) return
  //                            setShowAccommodation(false); setShowAgentOnboarding(true) }}
  // and re-add the footer CTA in AccommodationScreen. Do not "clean up" the state, the
  // import, the back-handler line or this branch — deleting them turns a one-line
  // revival into a ten-line archaeology exercise.
  } else if (showAgentOnboarding) {
    content = (
      <EstateAgentOnboardingScreen
        session={session}
        lang={lang}
        onClose={() => setShowAgentOnboarding(false)}
        onSubmitted={() => setShowAgentOnboarding(false)}
      />
    )
  } else if (showAccommodation) {
    content = (MODULE_FLAGS.accommodation || isAdmin) ? (
      <AccommodationScreen
        onAdNavigate={openAdRoute}
        lang={lang}
        onClose={() => setShowAccommodation(false)}
        onOpenProperty={prop => setOpenedProperty(prop)}
        selectedProperty={openedProperty}
        onCloseProperty={() => setOpenedProperty(null)}
        onOpenDorm={d => setOpenedDorm(d)}
        selectedDorm={openedDorm}
        onCloseDorm={() => setOpenedDorm(null)}
        onOpenRental={a => setOpenedRental(a)}
        selectedRental={openedRental}
        onCloseRental={() => setOpenedRental(null)}
        dovecOpen={openedDovec}
        onOpenDovec={() => setOpenedDovec(true)}
        onCloseDovec={() => setOpenedDovec(false)}
        dovecBackRef={dovecBackRef}
        onRequireAccount={requireAccount}
      />
    ) : (
      <ComingSoonScreen lang={lang} moduleKey="accommodation" titleKey="menuAccomTile" session={session} onBack={() => setShowAccommodation(false)} />
    )
  } else if (showHotels) {
    content = <HotelsScreen lang={lang} initialQuery={hotelsQuery} onClose={() => { setShowHotels(false); setHotelsQuery('') }} />
  } else if (showHomeServices) {
    content = (MODULE_FLAGS.homeServices || isAdmin)
      ? <HomeServicesScreen lang={lang} session={session} onRequireAccount={requireAccount} onBack={() => setShowHomeServices(false)} backRef={homeServicesBackRef} />
      : <ComingSoonScreen lang={lang} moduleKey="homeServices" titleKey="menuHomeServices" session={session} onBack={() => setShowHomeServices(false)} />
  } else if (showJobPostings) {
    content = (MODULE_FLAGS.jobs || isAdmin)
      ? <JobPostingsScreen lang={lang} session={session} onRequireAccount={requireAccount} onBack={() => setShowJobPostings(false)} backRef={jobsBackRef} />
      : <ComingSoonScreen lang={lang} moduleKey="jobs" titleKey="menuJobPostings" session={session} onBack={() => setShowJobPostings(false)} />
  } else if (showTransport) {
    content = (MODULE_FLAGS.transport || isAdmin)
      ? <TransportScreen lang={lang} session={session} onRequireAccount={requireAccount} onBack={() => setShowTransport(false)}  backRef={transportBackRef} />
      : <ComingSoonScreen lang={lang} moduleKey="transport" titleKey="menuTransportation" session={session} onBack={() => setShowTransport(false)} />
  } else if (showDuyurular) {
    content = (DUYURULAR || isAdmin)
      ? <DuyurularScreen lang={lang} onBack={() => setShowDuyurular(false)} backRef={duyurularBackRef} openId={duyuruOpenId} onOpenIdConsumed={() => setDuyuruOpenId(null)} />
      : <ComingSoonScreen lang={lang} moduleKey="duyurular" titleKey="menuDuyurular" session={session} onBack={() => setShowDuyurular(false)} />
  } else if (showInsurance) {
    content = (MODULE_FLAGS.insurance || isAdmin)
      ? <InsuranceScreen lang={lang} session={session} onRequireAccount={requireAccount} onBack={() => setShowInsurance(false)}  backRef={insuranceBackRef} />
      : <ComingSoonScreen lang={lang} moduleKey="insurance" titleKey="menuInsurance" session={session} onBack={() => setShowInsurance(false)} />
  } else if (showEsim) {
    // The Home "esim" tile is UNGATED and has opened EsimScreen (waitlist) since 20260725.
    // CONNECTIVITY_LIVE swaps that same tile to the KKTCELL partner module — the tile, the
    // route case, the back handler and both closeAll sites are reused unchanged.
    content = !CONNECTIVITY_LIVE
      ? <EsimScreen lang={lang} session={session} onRequireAccount={requireAccount} onBack={() => setShowEsim(false)} />
      : connectivitySub === 'stores'
        ? <ConnectivityStoresScreen
            operator={connectivityOperator}
            lang={lang}
            userLocation={userLocation}
            locationDenied={locationDenied} locationCanAsk={locationCanAsk} onEnableLocation={enableLocation}
            onBack={() => setConnectivitySub('operator')}
          />
      : connectivitySub?.view === 'package'
        ? <ConnectivityPackageScreen
            pkg={connectivitySub.pkg}
            operator={connectivityOperator}
            lang={lang}
            onBack={() => setConnectivitySub('operator')}
          />
      : connectivitySub === 'operator'
        ? <ConnectivityOperatorScreen
            operator={connectivityOperator}
            lang={lang}
            userLocation={userLocation}
            locationDenied={locationDenied} locationCanAsk={locationCanAsk} onEnableLocation={enableLocation}
            onBack={() => setConnectivitySub(null)}
            onOpenPackage={pkg => setConnectivitySub({ view: 'package', pkg })}
            onOpenStores={() => setConnectivitySub('stores')}
          />
        : <ConnectivityLandingScreen
            lang={lang}
            onBack={() => { setConnectivitySub(null); setConnectivityOperator(null); setShowEsim(false) }}
            onOperatorLoaded={setConnectivityOperator}
            onOpenOperator={() => setConnectivitySub('operator')}
          />
  } else if (showLegal) {
    content = <LegalScreen lang={lang} onBack={() => setShowLegal(false)} />
  } else if (showExploreBeach) {
    content = (
      <BLErrorBoundary lang={lang}>
        <ExploreScreen lang={lang} onBack={closeExploreBeach} userLocation={userLocation} onSelectPlace={setSelectedExplorePlace} session={session} onRequireAccount={requireAccount} placeFavorites={placeFavorites} onTogglePlaceFavorite={togglePlaceFavorite} initialCategory="beach" initialRegion={exploreBeachRegion} onAdNavigate={openAdRoute} placeOverlay={explorePlaceEl} backRef={exploreBackRef} />
      </BLErrorBoundary>
    )
  } else if (showExplore) {
    // Public Explore tile — gated on MODULE_FLAGS.explore (|| isAdmin, house pattern; admins
    // never reach HomeScreen so it's moot for the tile path). Dark today → Coming Soon, whose
    // Notify-me upserts module='explore' into module_waitlist (shape-guard accepts it now).
    content = (MODULE_FLAGS.explore || isAdmin) ? (
      <BLErrorBoundary lang={lang}>
        <ExploreScreen lang={lang} onBack={() => setShowExplore(false)} userLocation={userLocation} onSelectPlace={setSelectedExplorePlace}
          // Stage 3 sections: events open their detail (back returns here); "Harita" opens the Keşfet tab in that mode.
          onSelectEvent={MODULE_FLAGS.events ? row => { setOpenedEvent(row); setEventFromHome(true); setShowEvents(true) } : undefined}
          onOpenMapEvents={MODULE_FLAGS.events ? () => { setShowExplore(false); setMapRoutesMode(false); setMapEventsMode(true); if (EVENTS_SOCIAL) setMapEventRange('week'); setActiveTab('map') } : undefined}
          onOpenRoutes={EXPLORE_ROUTES_LIVE ? () => { setShowExplore(false); setMapEventsMode(false); setMapRoutesMode(true); setActiveTab('map') } : undefined} session={session} onRequireAccount={requireAccount} placeFavorites={placeFavorites} onTogglePlaceFavorite={togglePlaceFavorite} isAdmin={isAdmin} onAdNavigate={openAdRoute} placeOverlay={explorePlaceEl} backRef={exploreBackRef} />
      </BLErrorBoundary>
    ) : (
      <ComingSoonScreen lang={lang} moduleKey="explore" titleKey="menuExplore" session={session} onBack={() => setShowExplore(false)} />
    )
  } else if (showCheckinFeed) {
    content = (
      <BLErrorBoundary lang={lang}>
        <CheckinFeedScreen session={session} lang={lang} onBack={() => setShowCheckinFeed(false)} onRequireAccount={requireAccount}
          onSelectPlace={setSelectedExplorePlace} placeOverlay={explorePlaceEl} backRef={checkinFeedBackRef} />
      </BLErrorBoundary>
    )
  } else if (selectedExplorePlace) {
    // Map tab (and anything else outside the Explore module): standalone, as before.
    content = explorePlaceEl
  } else if (adminPreview === 'exploreMap') {
    // Dev-only Visit NCY review (utils/exploreReview.js): the Keşfet map with pending places
    // and the routes layer, for an admin — who otherwise never reaches the tab shell. Only
    // AdminScreen's review button sets this, and App passes that button only when
    // EXPLORE_REVIEW — which compiles to a constant `false` in a release bundle (measured
    // 2026-09-23 on `expo export` WITH the env var set: `var t=!1`).
    content = (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <ScreenHeader onBack={() => setAdminPreview(null)} title="Keşfet · review mode" lang={lang} />
        <ExploreMapScreen
          onShowList={() => setAdminPreview('explore')}
          facilities={facilities}
          dutyFacilityId={dutyFacilityId}
          userLocation={userLocation}
          isAdmin={isAdmin}
          onSelectFacility={setSelectedFacility}
          onSelectUnclaimed={setUnclaimedFacility}
          onSelectPlace={setSelectedExplorePlace}
          lang={lang}
        />
      </SafeAreaView>
    )
  } else if (adminPreview === 'explore') {
    content = (
      <BLErrorBoundary lang={lang}>
        <ExploreScreen lang={lang} onBack={() => setAdminPreview(null)} userLocation={userLocation} onSelectPlace={setSelectedExplorePlace} session={session} onRequireAccount={requireAccount} placeFavorites={placeFavorites} onTogglePlaceFavorite={togglePlaceFavorite} isAdmin={isAdmin} />
      </BLErrorBoundary>
    )
  } else if (adminPreview === 'dovec') {
    // Döveç projects, as a customer sees them (feed, project, enquiry form). Only AdminScreen's button sets this; it skips the Emlak
    // entry gate (flag + published) and nothing else: the rows come from RLS, which lets an admin read them while published = false.
    // No admin chrome here on purpose. Lead sending is still mocked server-side (dovec-lead locks).
    content = <DovecProjectsScreen lang={dovecPreviewLang || lang} onClose={() => setAdminPreview(null)} onRequireAccount={requireAccount} backRef={dovecBackRef} isAdmin={isAdmin} />
  } else if (showLiveScores) {
    content = <LiveScoresScreen lang={lang} onBack={() => setShowLiveScores(false)} session={session} openAt={liveScoresOpenAt} onOpenAtConsumed={() => setLiveScoresOpenAt(null)}
      onAskPush={KTFF_FOLLOW ? askPushAfterFollow : undefined} onEnsurePush={KTFF_FOLLOW ? ensureFollowPush : undefined} onRequireAccount={requireAccount} />
  // Exchange Rates ABOVE the Welcome Guide: the guide's Currency card opens it on top, and
  // back returns to the guide (slice 8). Opened alone (Home), it is unaffected.
  } else if (showExchangeRates) {
    content = <ExchangeRatesScreen lang={lang} onBack={() => setShowExchangeRates(false)} />
  } else if (showNewcomerEssentials) {
    content = (
      <NewcomerEssentialsScreen
        lang={lang}
        initialCard={newcomerCard}
        onBack={() => { setShowNewcomerEssentials(false); setNewcomerCard(null) }}
        onShowExchangeRates={() => setShowExchangeRates(true)}
        backRef={guideBackRef}
      />
    )
  } else if (showGames) {
    if (gamesSubScreen === 'xox') {
      content = <XoxGameScreen lang={lang} onBack={() => setGamesSubScreen(null)} />
    } else if (gamesSubScreen === 'memory') {
      content = <MemoryMatchScreen lang={lang} onBack={() => setGamesSubScreen(null)} />
    } else if (gamesSubScreen === '2048') {
      content = <Game2048Screen lang={lang} onBack={() => setGamesSubScreen(null)} />
    } else if (gamesSubScreen === 'sudoku') {
      content = <SudokuScreen lang={lang} onBack={() => setGamesSubScreen(null)} />
    } else {
      content = <GamesHubScreen lang={lang} onBack={() => setShowGames(false)} onNavigate={setGamesSubScreen} />
    }
  // Facility branches sit ABOVE Pets: the Vet Directory opens a vet with setSelectedFacility,
  // and below Pets the profile never rendered — the tap looked dead (2026-09-27, slice 0).
  } else if (unclaimedFacility) {
    content = (
      <PageCanvas>
      <SafeAreaView style={styles.rootFill} edges={['top']}>
        <SplashStatusBar style="dark" />
        {/* NOT styles.header — that one is justifyContent:'flex-end' (it dresses the
            HomeScreen top bar, whose children ARE right-aligned). With a lone BackButton
            it pushed the control to the top-RIGHT, flush against the screen edge with no
            horizontal padding at all. Every other back header in the app is left-aligned
            and shares its screen's content inset: LegalScreen 16, FacilityProfile 16,
            Notifications 20. 24 here matches unclaimedWrap directly below, so the chevron
            lines up with the facility name instead of floating opposite it. */}
        <View style={styles.unclaimedHeader}>
          <BackButton lang={lang} onPress={() => setUnclaimedFacility(null)} />
        </View>
        <View style={styles.unclaimedWrap}>
          <View style={styles.unclaimedIconWrap}>
            <TypeSVGIcon type={unclaimedFacility.type} size={36} color={colors.primary} />
          </View>
          <Text style={styles.unclaimedName}>{unclaimedFacility.name}</Text>
          <View style={styles.unclaimedBadgeRow}>
            <View style={[styles.typeBadge, { backgroundColor: (typeColors[unclaimedFacility.type] || typeColors.clinic).bg }]}>
              <Text style={[styles.typeBadgeText, { color: (typeColors[unclaimedFacility.type] || typeColors.clinic).text }]}>
                {t(unclaimedFacility.type, lang)}
              </Text>
            </View>
            {/* UNCONDITIONAL as of 2026-08-28. This screen used to be reached by 393
                unowned facilities — 387 private pharmacies plus 6 public hospitals — so
                the badge had to choose between "hasn't joined ADA yet" and "State
                facility". The 387 no longer reach any surface that leads here: the browse
                list, search, map pins and favourites all exclude them. Every remaining
                visitor is sector='public', so the choice is gone.
                ⚠ The favourites filter in this file is what guarantees that. If it is
                ever removed, restore the ternary in the same change, or an unclaimed
                pharmacy will be labelled "State facility". */}
            <View style={styles.notOnAdaBadge}>
              <Text style={styles.notOnAdaBadgeText}>
                {t('publicFacilityBadge', lang)}
              </Text>
            </View>
          </View>
          {unclaimedFacility.address ? (
            <View style={styles.unclaimedRow}>
              <Feather name="map-pin" size={14} color={colors.textSecondary} />
              <Text style={styles.unclaimedRowText}>{unclaimedFacility.address}</Text>
            </View>
          ) : null}
          {unclaimedFacility.phone ? (
            <View style={styles.unclaimedRow}>
              <Feather name="phone" size={14} color={colors.textSecondary} />
              <Text style={styles.unclaimedRowText}>{unclaimedFacility.phone}</Text>
            </View>
          ) : null}
          <View style={styles.unclaimedNotice}>
            <Ionicons name="information-circle-outline" size={18} color={colors.textSecondary} />
            <Text style={styles.unclaimedNoticeText}>
              {t('publicFacilityDesc', lang)}
            </Text>
          </View>
          <View style={styles.unclaimedActions}>
            {unclaimedFacility.phone ? (
              <TouchableOpacity
                style={[styles.actionBtn, { flex: 1 }]}
                onPress={() => Linking.openURL(`tel:${unclaimedFacility.phone.replace(/\s+/g, '')}`)}
              >
                <Feather name="phone" size={16} color={colors.primaryDark} />
                <Text style={styles.actionBtnText}>{t('call', lang)}</Text>
              </TouchableOpacity>
            ) : null}
            {unclaimedFacility.latitude != null && unclaimedFacility.longitude != null ? (
              <TouchableOpacity
                style={[styles.actionBtn, { flex: 1 }]}
                onPress={() => Linking.openURL(`https://maps.google.com/?q=${unclaimedFacility.latitude},${unclaimedFacility.longitude}`)}
              >
                <Feather name="navigation" size={16} color={colors.primaryDark} />
                <Text style={styles.actionBtnText}>{t('getDirections', lang)}</Text>
              </TouchableOpacity>
            ) : null}
            {unclaimedFacility.website ? (
              <TouchableOpacity
                style={[styles.actionBtn, { flex: 1 }]}
                onPress={() => Linking.openURL(unclaimedFacility.website)}
              >
                <Feather name="globe" size={16} color={colors.primaryDark} />
                <Text style={styles.actionBtnText}>{t('visitWebsite', lang)}</Text>
              </TouchableOpacity>
            ) : null}
          </View>
          <TouchableOpacity
            style={styles.reportBtn}
            onPress={() => Linking.openURL(
              `mailto:getadaapp@gmail.com?subject=${encodeURIComponent(`ADA – Correction: ${unclaimedFacility.name}`)}&body=${encodeURIComponent(`Hi,\n\nI'd like to suggest a correction for: ${unclaimedFacility.name}\n\n`)}`
            )}
          >
            <Feather name="flag" size={13} color={colors.textSecondary} />
            <Text style={styles.reportBtnText}>{t('reportProblem', lang)}</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
      </PageCanvas>
    )
  } else if (selectedFacility && !(showPets && petsSubScreen === 'vetdirectory') && !showGrooming && !showGarages) {
    content = facilityProfileEl
  } else if (showPets) {
    if (!MODULE_FLAGS.pets && !isAdmin) {
      content = <ComingSoonScreen lang={lang} moduleKey="pets" titleKey="menuPets" session={session} onBack={() => setShowPets(false)} />
    } else if (petsSubScreen === 'bringing') {
      content = (
        <BringingPetScreen
          lang={lang}
          onBack={petsSubBack}
          onNavigate={petsNavFrom('bringing')}
        />
      )
    } else if (petsSubScreen === 'timeline' && PETS_TIMELINE_LIVE) {
      // ⚠ THE FLAG IS IN THE CONDITION, not only on the entry point — the same belt-to-
      //   braces the pet hotel route carries. Dark, this branch is skipped and the state
      //   falls through to PetsHomeScreen rather than rendering a blank screen.
      //
      //   Until 2026-09-14 this branch existed with NO WAY TO REACH IT: nothing anywhere
      //   set petsSubScreen = 'timeline'. The screen and its ~24 i18n keys were dead code.
      content = <TimelineCalculatorScreen lang={lang} onBack={petsSubBack} />
    } else if (petsSubScreen === 'vetdirectory') {
      // A vet opens as an overlay over the still-mounted directory (module-internal), so
      // back lands on the same scroll with no refetch. The facility branch above skips
      // itself for exactly this case; the back chain already pops the facility first.
      content = (
        <View style={{ flex: 1 }}>
          <VetDirectoryScreen
            lang={lang}
            onBack={petsSubBack}
            onOpenVet={fac => setSelectedFacility(fac)}
          />
          {facilityProfileEl && <View style={styles.moduleOverlay}>{facilityProfileEl}</View>}
        </View>
      )
    } else if (petsSubScreen === 'travel') {
      content = (
        <TravelWithPetScreen
          lang={lang}
          onBack={petsSubBack}
          onNavigate={petsNavFrom('travel')}
        />
      )
    } else if (petsSubScreen === 'pethotel' && PET_HOTEL_LIVE) {
      // ⚠ THE FLAG IS IN THE CONDITION, not only on the entry points. Every way IN is
      //   already gated, so this looks redundant — it is the belt to that braces. A route
      //   reachable by state alone is one restored-navigation-state or one future deep
      //   link away from rendering a dark partner surface, and the failure would be
      //   silent. Dark, this branch is skipped and the state falls through to
      //   PetsHomeScreen, which is the correct destination rather than a blank screen.
      content = (
        <PetHotelPartnerScreen
          partner={PET_PARTNERS[0]}
          lang={lang}
          region={null}
          onBack={closePetHotel}
        />
      )
    } else if (petsSubScreen === 'owning') {
      content = (
        <OwningPetScreen
          lang={lang}
          onBack={petsSubBack}
          onNavigate={petsNavFrom('owning')}
        />
      )
    } else {
      content = (
        <PetsHomeScreen
          lang={lang}
          onBack={() => setShowPets(false)}
          onNavigate={petsNavFrom(null)}
        />
      )
    }
  } else if (showGrooming) {
    content = (MODULE_FLAGS.grooming || isAdmin)
      ? (
        // A facility opens OVER the still-mounted list (filters, scroll kept; slice 10).
        <View style={{ flex: 1 }}>
          <GroomingScreen lang={lang} session={session} onRequireAccount={requireAccount} onBack={() => setShowGrooming(false)} onOpenFacility={setSelectedFacility} backRef={groomingBackRef} />
          {facilityProfileEl && <View style={styles.moduleOverlay}>{facilityProfileEl}</View>}
        </View>
      )
      : <ComingSoonScreen lang={lang} moduleKey="grooming" titleKey="menuGrooming" session={session} onBack={() => setShowGrooming(false)} />
  } else if (showGarages) {
    content = (MODULE_FLAGS.garages || isAdmin || ownsGarage)
      ? (
        // A facility and Towing open OVER the still-mounted garages list — filters, scroll and
        // the Compare view survive, and back from Towing returns here, not Home (slice 10).
        <View style={{ flex: 1 }}>
          <GaragesScreen lang={lang} session={session} onRequireAccount={requireAccount} onBack={() => setShowGarages(false)} onOpenFacility={setSelectedFacility} onShowTowing={() => setShowTowing(true)} isAdmin={profile?.role === 'admin'} backRef={garagesBackRef} />
          {facilityProfileEl && <View style={styles.moduleOverlay}>{facilityProfileEl}</View>}
          {showTowing && (
            <View style={styles.moduleOverlay}>
              {(MODULE_FLAGS.towing || isAdmin)
                ? <TowingScreen lang={lang} userLocation={userLocation} onBack={() => setShowTowing(false)} backRef={towingBackRef} />
                : <ComingSoonScreen lang={lang} moduleKey="towing" titleKey="menuTowing" session={session} onBack={() => setShowTowing(false)} />}
            </View>
          )}
        </View>
      )
      : <ComingSoonScreen lang={lang} moduleKey="garages" titleKey="menuGarages" session={session} onBack={() => setShowGarages(false)} />
  } else if (showTowing) {
    content = (MODULE_FLAGS.towing || isAdmin)
      ? <TowingScreen lang={lang} userLocation={userLocation} onBack={() => setShowTowing(false)} backRef={towingBackRef} />
      : <ComingSoonScreen lang={lang} moduleKey="towing" titleKey="menuTowing" session={session} onBack={() => setShowTowing(false)} />
  } else if (showEhliyet && EHLIYET) {
    // Dark module: no ComingSoon fallback (no waitlist). EHLIYET is true only when the flag is live or on dev / ADA Preview.
    content = <EhliyetScreen lang={lang} onBack={() => setShowEhliyet(false)} />
  } else if (showCars && CARS) {
    // Dark module: no ComingSoon fallback. CARS is true only when the flag is live or on dev / ADA Preview.
    // Each layer is an overlay over the still-mounted list (filters, pages, scroll kept).
    content = (
      <View style={{ flex: 1 }}>
        <CarsScreen lang={lang} onBack={() => setShowCars(false)} onOpenFirm={dealer => openCarsLayer({ kind: 'dealer', dealer })} />
        {carsStack.map(layer => (
          <View key={layerKey(layer)} style={styles.moduleOverlay}>
            {layer.kind === 'car'
              ? <CarDetailScreen car={layer.car} lang={lang} onBack={closeCarsLayer} onOpenDealer={dealer => openCarsLayer({ kind: 'dealer', dealer })} onRequireAccount={requireAccount} />
              : layer.kind === 'dealer'
                ? (RENTAL_ONLY
                  ? <RentalFirmScreen dealer={layer.dealer} lang={lang} onBack={closeCarsLayer} />
                  : <DealerScreen dealer={layer.dealer} lang={lang} onBack={closeCarsLayer} onOpenCar={car => openCarsLayer({ kind: 'car', car })} />)
                : layer.kind === 'mine'
                  ? <MyCarsScreen lang={lang} reloadKey={carsMineReload} onBack={closeCarsLayer} onPost={() => openCarPost()}
                      onEdit={car => openCarPost(car)} onOpenCar={car => openCarsLayer({ kind: 'car', car })} />
                  : <CarPostScreen session={session} lang={lang} car={layer.car} profilePhone={profile?.phone ?? null}
                      backRef={carPostBackRef} onBack={closeCarsLayer} onSaved={carSaved} />}
          </View>
        ))}
      </View>
    )
  } else if (showMyEvents && EVENTS_ORGANISER) {
    content = <MyEventsScreen session={session} lang={lang} onBack={() => setShowMyEvents(false)} onAddEvent={() => openEventForm({})} onOpenDraft={raw => openEventForm({ draft: raw })} />
  } else if (orgLink && EVENTS_ORGANISER) {
    content = <LinkPlaceScreen session={session} lang={lang} initialCode={orgLink.code} onBack={() => setOrgLink(null)}
      onLinked={p => { setOrgLink(null); setOrgHub({ place_id: p.place_id, name: p.name }) }} />
  } else if (orgHub && EVENTS_ORGANISER) {
    content = <OrganiserHubScreen session={session} lang={lang} place={orgHub} onBack={() => setOrgHub(null)} onUnlinked={() => setOrgHub(null)}
      onAddEvent={p => openEventForm({ ownerPlace: p })} onOpenDraft={(raw, p) => openEventForm({ draft: raw, ownerPlace: p })}
      onOpenPlacePage={async id => {
        try {
          const { data, error } = await supabase.from('places').select(PLACE_COLS).eq('id', id).eq('status', 'active').maybeSingle()
          if (error || !data) return false
          setSelectedExplorePlace(data)
          return true
        } catch { return false }
      }} />
  } else if (showMarketplace && MARKETPLACE) {
    // Bandabuliya. Dark module: no ComingSoon fallback (NO_WAITLIST). MARKETPLACE is true only when live or on dev / ADA Preview.
    content = <MarketplaceScreen lang={lang} session={session} profile={profile} backRef={marketplaceBackRef}
      onTermsAccepted={d => setProfile(p => (p ? { ...p, ...d } : p))}
      initialView={showMarketplace === 'mine' ? 'mine' : null} target={typeof showMarketplace === 'object' ? showMarketplace : null}
      onSignIn={key => requireAccount(key || 'mkGatePost')}
      onBack={() => setShowMarketplace(null)} />
  } else if (showEatery && EATERY) {
    // Dark section: no ComingSoon fallback (no waitlist). EATERY is true only when live or on dev / ADA Preview.
    content = <EateryScreen lang={lang} session={session} dateOfBirth={profile?.date_of_birth ?? null} onRequireAccount={requireAccount} partner={eateryPartner} onOpenPartner={setEateryPartner}
      onClosePartner={closeEateryPartner} partnerBackRef={eateryPartnerBackRef} listBackRef={eateryListBackRef} onBack={() => setShowEatery(false)}
      openSlug={eateryOpenSlug} onOpenSlugDone={opened => { setEateryOpenSlug(null); if (!opened) setEateryFromMap(false) }} orderTap={eateryOrderTap} />
  } else if (showStudentHub) {
    // eSIM and the Welcome Guide open ON TOP of the hub rather than closing it: both render
    // earlier in this chain, so Back returns here.
    // Terms re-ask (SOP step 6, 2026-10-02): a signed-in, non-guest account on terms older than
    // STUDENT_HUB_TERMS_MIN sees the current terms here first; Vazgeç / back closes the hub.
    // Inline on purpose: content may only read values defined above the selector (Hermes).
    content = (MODULE_FLAGS.studentHub || isAdmin)
      ? (session && !isGuest(session) && profile && needsStudentHubTerms(profile.terms_version))
        ? <StudentHubTermsGate lang={lang} userId={session.user.id} onCancel={() => setShowStudentHub(false)}
            onAccepted={d => setProfile(p => ({ ...p, ...d }))} />
        : <StudentHubScreen lang={lang} onBack={() => setShowStudentHub(false)} onShowEsim={() => setShowEsim(true)} onShowNewcomerEssentials={() => setShowNewcomerEssentials(true)}
          isGuest={isGuest(session)}
          // CLOSES the hub on the way to the profile, deliberately. The student list's
          // one action is "turn on the listing setting", and the hub would otherwise stay
          // mounted holding the opt-in value it read before the user changed it — showing
          // the reciprocity copy again at the exact moment the setting started working.
          // Re-entering the hub re-mounts it and re-reads the row.
          initialConversationId={pendingConvId}
          onConversationOpened={() => setPendingConvId(null)}
          onGoToProfile={() => { setShowStudentHub(false); setActiveTab('profile') }}
          backRef={studentHubBackRef} />
      : <ComingSoonScreen lang={lang} moduleKey="studentHub" titleKey="menuStudentHub" session={session} onBack={() => setShowStudentHub(false)} />
  } else if (adminPreview === 'studentHub') {
    // After showEsim and showNewcomerEssentials, not beside the Explore preview — the
    // cross-links only stack if their targets render first. Never clear adminPreview to
    // open them: an admin with no preview set short-circuits to AdminScreen.
    // An admin previewing has no customer profile tab to send anyone to — the content
    // selector is role-first and short-circuits to AdminScreen — so the reciprocity CTA
    // just closes the preview rather than routing into a tab that does not exist here.
    content = <StudentHubScreen lang={lang} onBack={() => setAdminPreview(null)} onShowEsim={() => setShowEsim(true)} onShowNewcomerEssentials={() => setShowNewcomerEssentials(true)}
      isGuest={false} onGoToProfile={() => setAdminPreview(null)} />
  } else {
    inTabShell = true
    // Utility-only drawer. Home's module grid is the app's navigation now, so the
    // drawer holds settings & app options. `dividerBefore` opens a visual group.
    const drawerItems = [
      { key: 'language',     iconSet: 'ionicons', icon: 'globe-outline',             labelKey: 'menuLanguage',     dividerBefore: true, onPress: () => { closeMenu(); setShowLangModal(true) } },
      { key: 'cityWelcome',  iconSet: 'ionicons', icon: 'location-outline',          labelKey: 'cwMenuCityWelcome', onPress: () => { closeMenu(); setShowCitySettings(true) } },
      { key: 'legal',        iconSet: 'ionicons', icon: 'document-text-outline',     labelKey: 'menuLegal',        onPress: () => { closeMenu(); setShowLegal(true) } },
      { key: 'contact',      iconSet: 'ionicons', icon: 'mail-outline',              labelKey: 'menuContact',      onPress: () => { closeMenu(); Linking.openURL(`mailto:getadaapp@gmail.com?subject=${encodeURIComponent('ADA Feedback')}`) } },
      { key: 'welcomeVideo', iconSet: 'ionicons', icon: 'play-circle-outline',       labelKey: 'menuWelcomeVideo', visible: WELCOME_VIDEO_LIVE, onPress: () => {} },
      { key: 'rate',         iconSet: 'ionicons', icon: 'star-outline',              labelKey: 'menuRateApp',      dividerBefore: true, onPress: rateApp },
      { key: 'share',        iconSet: 'feather',  icon: 'share-2',                   labelKey: 'menuShareApp',     onPress: shareApp },
      { key: 'about',        iconSet: 'ionicons', icon: 'information-circle-outline', labelKey: 'menuAbout',        onPress: showAbout },
      { key: 'tutorial',     iconSet: 'ionicons', icon: 'compass-outline',           labelKey: 'menuTutorial',     dividerBefore: true, onPress: () => { closeMenu(); startCoachMarks() } },
      { key: 'signOut',      iconSet: 'feather',  icon: 'log-out',                   labelKey: 'signOut',          danger: true, onPress: () => signOutThisDevice() },
    ].filter(i => i.visible !== false)
    // Profil's settings rows (redesign). Every handler is App's own, so a setting behaves
    // the same wherever it is reached; the drawer that used to hold them is not rendered.
    const settingsActions = {
      onLanguage:      () => setShowLangModal(true),
      onCityWelcome:   () => setShowCitySettings(true),
      onNotifications: () => { if (requireAccount('gateNotifications')) return; setShowNotifs(true) },
      onContact:       () => Linking.openURL(`mailto:getadaapp@gmail.com?subject=${encodeURIComponent('ADA Feedback')}`).catch(() => {}),
      onRate:          rateApp,
      onShare:         shareApp,
      onTutorial:      () => startCoachMarks(),
      onWorkWithAda:   () => openWorkWithAda(lang),
      onLegal:         () => setShowLegal(true),
      onAbout:         () => setShowAboutSheet(true),
      onSignOut:       () => setSignOutAsk(isGuest(session) ? 'guest' : 'user'),
      onResetOnboarding: CAN_RESET_ONBOARDING ? () => confirmResetOnboarding(lang) : null,
    }
    content = (
      <View style={{ flex: 1 }}>

        {activeTab === 'home' && (
          <HomeScreen
            retryCount={retryCount}
            dutyWindows={dutyWindows}
            backRef={homeBackRef}
            tabResetRef={homeTabResetRef}
            lang={lang}
            facilities={facilities}
            dutyFacilityId={dutyFacilityId}
            dutyRosterStatus={dutyRosterStatus}
            userLocation={userLocation}
            facilityRatings={facilityRatings}
            favorites={favorites}
            notifications={notifications}
            facilityLoadError={facilityLoadError}
            locationDenied={locationDenied} locationCanAsk={locationCanAsk} onEnableLocation={enableLocation}
            weatherData={weatherData}
            hamburgerRef={hamburgerRef}
            searchRef={searchRef}

            dutyBannerRef={dutyBannerRef}
            weatherRef={weatherChipRef}
            onOpenMenu={REDESIGN ? undefined : openMenu}
            onShowNotifs={() => { if (requireAccount('gateNotifications')) return; setShowNotifs(true) }}
            onShowDutyList={() => setShowDutyList(true)}
            openFacilityList={openFacilityList}
            onFacilityListOpened={() => setOpenFacilityList(false)}
            onSelectFacility={setSelectedFacility}
            onUnclaimedFacility={setUnclaimedFacility}
            onToggleFavorite={toggleFavorite}
            onRetry={() => { setLoading(true); setRetryCount(c => c + 1) }}
            onShowEvents={() => setShowEvents(true)}
            onOpenEvent={openEventFromHome}
            onShowAccommodation={() => setShowAccommodation(true)}
            onShowHotels={() => setShowHotels(true)}
            onShowPets={() => setShowPets(true)}
            onShowHomeServices={() => setShowHomeServices(true)}
            onShowJobPostings={() => setShowJobPostings(true)}
            onShowExploreBeach={() => setShowExploreBeach(true)}
            onShowExplore={() => setShowExplore(true)}
            onShowTransport={() => setShowTransport(true)}
            onShowDuyurular={() => setShowDuyurular(true)}
            onShowInsurance={() => setShowInsurance(true)}
            onShowGrooming={() => setShowGrooming(true)}
            onShowGarages={() => setShowGarages(true)}
            onShowTowing={() => setShowTowing(true)}
            onShowEhliyet={() => setShowEhliyet(true)}
            onShowCars={() => setShowCars(true)}
            onShowMarketplace={() => setShowMarketplace('browse')}
            onShowEatery={() => setShowEatery(true)}
            overlayOpen={oliSheetOpen || showLangModal || showAboutSheet || showCoachMarks || showHomeCityAsk}
            onOpenEateryPartner={slug => { setShowEatery(true); setEateryOpenSlug(slug); setEateryFromMap(true) }}
            garagesTileVisible={GARAGES_LIVE || profile?.role === 'admin' || ownsGarage}
            onShowStudentHub={() => setShowStudentHub(true)}
            onShowEsim={() => setShowEsim(true)}
            onShowEmergency={() => setShowEmergencyModal(true)}
            onShowMunicipal={() => setShowMunicipalModal(true)}
            onSelectExplorePlace={setSelectedExplorePlace}
            onShowNewcomerEssentials={() => setShowNewcomerEssentials(true)}
            onShowExchangeRates={() => setShowExchangeRates(true)}
            onShowGames={() => setShowGames(true)}
            // ─── HOME_V2 ────────────────────────────────────────────────────
            // The hero's district: where the device IS (liveRegion, re-read on cold
            // start and every resume), then the home city / GPS classification
            // (deviceRegion; follows Screen 2 and Profile's city settings live), then
            // the profile's own answer, then Lefkoşa.
            // ⚠ LIVE FIRST, DELIBERATELY (2026-09-27). It was home-first, which pinned
            //   the hero to Lefkoşa for a user standing in Girne while the rest of Home
            //   moved — and only a storage wipe unstuck it. The home values are now just
            //   the placeholder until the first fix lands.
            // Onboarding v2: 'nicosia' is a READ fallback here and in the duty "until" line
            // only — never stored, never setDeviceRegion, never the wizard's prefill.
            region={liveRegion || deviceRegion || profile?.region || 'nicosia'}
            onOpenOli={() => oliOpenRef.current?.()}
            /* ─── Bugün ADA'da: may this user be shown paid placement? ──────
               The ANSWER is computed here and the rule lives in one function
               (constants/homeStrip.js). Passing `profile` instead would let HomeScreen
               form its own opinion about a rule that is partly a Play policy obligation:
               ADA is a declared mixed-audience app, so a user whose date_of_birth
               indicates under 18 is in scope for the non-personalized-ads requirement,
               and promosAllowed() is where that reading is written down and argued. */
            promosEligible={promosAllowed({
              isGuest: isGuest(session),
              dateOfBirth: profile?.date_of_birth,
            })}
            // ─── Redesign (dev bundles only until REDESIGN_LIVE) ─────────────────
            dutySummary={{
              loaded: dutyToday.loaded, error: dutyToday.error, status: dutyRosterStatus,
              count: dutyToday.rows.length,
              until: dutyUntilFor(dutyToday.rows, liveRegion || deviceRegion || profile?.region || 'nicosia'),
            }}
            onRetryDuty={() => { setDutyToday(d => ({ ...d, loaded: false })); setDutyRetry(n => n + 1) }}
            onOpenExploreTab={() => setActiveTab('map')}
            onShowWalkingRoutes={() => { setMapRoutesMode(true); setActiveTab('map') }}
            onShowLiveScores={() => setShowLiveScores(true)}
            liveScoresTester={liveScoresTester}
            tourChip={tourChipVisible}
            tourChipArmed={tourChip}
            onStartTour={startCoachMarks}
            onDismissTourChip={retireTourChip}
          />
        )}


        {activeTab === 'map' && (
          <>
          <SafeAreaView style={styles.safe} edges={['top']}>
            {/* MapScreen is NOT dead code and must not be deleted — it is the committed
                behaviour of this tab and the thing users have today. EXPLORE_MAP_LIVE
                chooses between the two; both branches ship in every bundle. */}
            {/* Boundary: a render throw here once unmounted the whole root — a black screen
                with nothing to tap (walk-mode crash, 2026-09). Go Back remounts the map. */}
            {EXPLORE_MAP_LIVE ? (
              <BLErrorBoundary lang={lang}>
              <ExploreMapScreen
                // The weekend push may arrive while Keşfet is already open: initial props are read once, so remount.
                key={mapEventRange ? `map:${mapEventRange}` : 'map'}
                // The directory's second entrance — see the prop's note in that file. It
                // opens the SAME ExploreScreen the Home tile opens, so the tile can be
                // hidden once this has been checked on device.
                onShowList={() => setShowExplore(true)}
                onShowCheckins={CHECKINS ? () => setShowCheckinFeed(true) : undefined}
                // The map runs full height behind the floating tab bar; the screen lifts its own
                // bottom panels, credits and the Google logo above it (no TabBarPad here).
                underTabBar={REDESIGN}
                dutyWindows={dutyWindows}
                facilities={facilities}
                dutyFacilityId={dutyFacilityId}
                userLocation={userLocation}
                // Structurally FALSE here: the content selector is role-first, so an admin
                // short-circuits to AdminScreen and never reaches the tab shell. Passed
                // anyway so the component needs no change if an AdminScreen preview entry
                // is ever added, and so its Explore gate reads one variable, not two.
                isAdmin={isAdmin}
                onSelectFacility={setSelectedFacility}
                onSelectUnclaimed={setUnclaimedFacility}
                onSelectPlace={setSelectedExplorePlace}
                // Same route the pets cards use, flag re-checked there. petHotelFromMap
                // makes back return here in one press (closePetHotel).
                onSelectPetHotel={() => { setShowPets(true); setPetsSubScreen('pethotel'); setPetHotelFromMap(true) }}
                // EATERY re-checked at the render site; eateryFromMap makes back return here in one press.
                onSelectEatery={row => { setShowEatery(true); setEateryOpenSlug(row.slug); setEateryFromMap(true) }}
                // The row the map already holds (EventsScreen's columns); eventFromHome makes back
                // close Etkinlikler and land on the map again, as it lands on Home from the strip.
                onSelectEvent={MODULE_FLAGS.events ? row => { setOpenedEvent(row); setEventFromHome(true); setShowEvents(true) } : undefined}
                onOpenHotel={HOTELS_LIVE ? h => { setHotelsQuery(h.name); setShowHotels(true) } : undefined}
                lang={lang}
                session={session}
                onRequireAccount={requireAccount}
                onGoingAdded={EVENTS_SOCIAL ? askPushAfterGoing : undefined}
                initialRoutesMode={mapRoutesMode}
                initialEventsMode={mapEventsMode}
                initialEventRange={mapEventRange}
                // `=== true` keeps this a different string from EventsScreen's mount: scripts/test-event-views.mjs counts that one.
                adult={viewerIsAdult(session, profileUid, profile?.date_of_birth, isAdultForOrder) === true}
              />
              </BLErrorBoundary>
            ) : (
              <MapScreen
                facilities={facilities}
                dutyFacilityId={dutyFacilityId}
                userLocation={userLocation}
                onSelectFacility={setSelectedFacility}
                onSelectUnclaimed={setUnclaimedFacility}
                lang={lang}
              />
            )}
          </SafeAreaView>
          </>
        )}

        {/* The Kaydedilenler tab was removed on 2026-09-11 with its branch. `favorites` and
            toggleFavorite REMAIN — the heart on a facility profile still writes ada_favorites,
            so the data model is intact and a future entry point needs no migration. What went
            is the LIST, which was this tab's whole content. Accepted cost, stated by Berke: a
            small number of the 208 users lose a saved list silently, and no query exists that
            could have told us whether anyone used it. */}

        {activeTab === 'profile' && REDESIGN && isGuest(session) && (
          <GuestProfile lang={lang} a={settingsActions} onCreateAccount={gateSignUp} />
        )}
        {activeTab === 'profile' && !(REDESIGN && isGuest(session)) && (
          <ProfileScreen
            // Full height behind the floating tab bar, like Home and Keşfet: the screen pads
            // its own scroll and lifts its Save button above the bar (no TabBarPad here).
            underTabBar={REDESIGN}
            settingsSlot={REDESIGN ? (({ onDeleteAccount }) => (
              <SettingsGroups lang={lang} a={{ ...settingsActions, onDeleteAccount }} />
            )) : null}
            session={session}
            lang={lang}
            onBack={() => setActiveTab('home')}
            guardRef={profileGuardRef}
            onLangChange={newLang => setProfile(prev => ({ ...prev, preferred_language: newLang }))}
            onAvatarChange={url => setProfile(prev => ({ ...prev, avatar_url: url }))}
            onOpenMyListings={MARKETPLACE ? () => setShowMarketplace('mine') : null}
            onOpenMyEvents={EVENTS_ORGANISER ? () => setShowMyEvents(true) : null}
            onOpenOrgHub={EVENTS_ORGANISER ? p => setOrgHub({ place_id: p.place_id, name: p.name }) : null}
            onOpenOrgLink={EVENTS_ORGANISER ? () => setOrgLink({ code: '' }) : null}
            onOpenEvent={EVENTS_SOCIAL ? openEventFromHome : null}
            dobFocusAt={EVENTS_ORGANISER ? dobFocusAt : null}
            onDobFocusDone={() => setDobFocusAt(null)}
            onDobSaved={EVENTS_ORGANISER ? reloadProfile : null}
          />
        )}

        {(() => {
          const onTabPress = tab => {
            if (!REDESIGN && tab === 'profile' && requireAccount('gateProfile')) return
            // Leaving Profile with unsaved edits asks first — the same guard as its back button.
            if (activeTab === 'profile' && tab !== 'profile' && profileGuardRef.current) {
              profileGuardRef.current.leave(() => { setMapRoutesMode(false); setMapEventsMode(false); setMapEventRange(null); setActiveTab(tab) }); return
            }
            if (tab === 'home' && activeTab === 'home') homeTabResetRef.current?.()
            setMapRoutesMode(false)
            setMapEventsMode(false)
            setMapEventRange(null)
            setActiveTab(tab)
          }
          return REDESIGN
            ? <FloatingTabBar tabs={TAB_ITEMS} activeTab={activeTab} onTabPress={onTabPress}
                refs={{ map: mapTabRef, profile: profileTabRef }} lang={lang} />
            : <BottomTabBar activeTab={activeTab} onTabPress={onTabPress} mapTabRef={mapTabRef} lang={lang} />
        })()}

        {showMenu && (
          <TouchableOpacity style={styles.menuBackdrop} activeOpacity={1} onPress={closeMenu} />
        )}
        {showMenu && (
        <Animated.View style={[styles.menuDrawer, { transform: [{ translateX: menuAnim }] }]}>
          <SafeAreaView style={{ flex: 1 }} edges={['top', 'bottom']}>
          <View style={styles.menuUserRow}>
            <Avatar
              avatarUrl={profile?.avatar_url}
              initials={session.user.email?.[0]?.toUpperCase() ?? t('guestLabel', lang)[0].toUpperCase()}
              size={44}
              textSize={18}
            />
            <Text style={styles.menuEmail} numberOfLines={1}>{session.user.email ?? t('guestLabel', lang)}</Text>
            <TouchableOpacity onPress={closeMenu} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }} style={{ flexShrink: 0 }}
              accessibilityRole="button" accessibilityLabel={t('uiClose', lang)}>
              <Ionicons name="close" size={24} color={colors.textPrimary} />
            </TouchableOpacity>
          </View>

          <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 24 }} showsVerticalScrollIndicator={false}>
            {drawerItems.map(item => (
              <Fragment key={item.key}>
                {item.dividerBefore && <View style={styles.menuDivider} />}
                <DrawerRow item={item} lang={lang} />
              </Fragment>
            ))}
          </ScrollView>
          </SafeAreaView>
        </Animated.View>
        )}

        {REDESIGN && <LanguageSheet visible={showLangModal} onClose={() => setShowLangModal(false)} lang={lang} onSelect={selectLang} />}
        <Modal visible={!REDESIGN && showLangModal} transparent animationType="fade" onRequestClose={() => setShowLangModal(false)}>
          <TouchableOpacity style={styles.emergencyBackdrop} activeOpacity={1} onPress={() => setShowLangModal(false)}>
            <View style={styles.emergencySheet} onStartShouldSetResponder={() => true}>
              <View style={styles.emergencyHeader}>
                <Text style={styles.emergencyTitle}>{t('menuLanguage', lang)}</Text>
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('uiClose', lang)} onPress={() => setShowLangModal(false)} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
                  <Ionicons name="close" size={22} color={colors.textSecondary} />
                </TouchableOpacity>
              </View>
              {LANGUAGES.map(({ key, label }) => {
                // Compare against the RESOLVED language (profile?.preferred_language ||
                // pendingLang), not the raw column — so a NULL-column user who picked
                // Turkish at onboarding sees Turkish highlighted, not English.
                const active = lang === key
                return (
                  <TouchableOpacity key={key} style={styles.langRow} onPress={() => selectLang(key)}>
                    <Text style={[styles.langRowLabel, active && styles.langRowLabelActive]}>{label}</Text>
                    {active && <Ionicons name="checkmark" size={20} color={colors.primary} />}
                  </TouchableOpacity>
                )
              })}
            </View>
          </TouchableOpacity>
        </Modal>

        <TutorialCoachMarks
          steps={coachSteps}
          visible={showCoachMarks}
          onFinish={handleCoachFinish}
          lang={lang}
        />

      </View>
    )
  }

  // Ask Oli routing: map an intent target → the app's navigation state setters.
  // Close any open module sub-screen first so only the target renders.
  // Redesign: a search_content row tapped in the Oli sheet. Same reset-then-open shape as
  // oliNavigate below; the per-module routing mirrors HomeScreen's handleResultPress.
  const openSearchResult = async (r) => {
    oliNavigate(null)
    switch (r?.module) {
      case 'medical': {
        const fac = facilities.find(f => f.id === r.id)
        if (fac) { setActiveTab('home'); fac.provider_id ? setSelectedFacility(fac) : setUnclaimedFacility(fac) }
        break
      }
      case 'events':       setShowEvents(true); break
      case 'homeServices': setShowHomeServices(true); break
      case 'transport':    setShowTransport(true); break
      case 'jobPostings':  setShowJobPostings(true); break
      case 'towing':       setShowTowing(true); break
      case 'beach':
      case 'landmark': {
        const { data } = await supabase.from('places').select(PLACE_COLS).eq('id', r.id).eq('status', 'active').maybeSingle()
        if (data) setSelectedExplorePlace(data)
        break
      }
    }
  }

  const oliNavigate = (target) => {
    console.log(`[push-route] reset oliNavigate ${target}`)
    setShowDutyList(false); setShowEvents(false); setShowAccommodation(false); setShowHotels(false)
    setShowPets(false); setPetsSubScreen(null); setShowHomeServices(false)
    setShowJobPostings(false); setShowExploreBeach(false); setShowExplore(false); setShowCheckinFeed(false); setShowTransport(false); setShowDuyurular(false); setShowEhliyet(false); setShowCars(false); setShowMarketplace(null); setShowEatery(false); setEateryPartner(null); setShowMyEvents(false); setOrgHub(null); setOrgLink(null); setEventForm(null)
    dobIntentRef.current = null
    setShowInsurance(false); setShowEsim(false); setConnectivitySub(null); setConnectivityOperator(null); setShowTowing(false)
    setShowNewcomerEssentials(false); setShowStudentHub(false); setShowExchangeRates(false); setShowLiveScores(false)
    setSelectedExplorePlace(null); setShowNotifs(false)
    switch (target) {
      case 'pharmacy':      setActiveTab('home'); setShowDutyList(true); break
      case 'clinic':        setActiveTab('home'); setOpenFacilityList(true); break
      case 'events':        setShowEvents(true); break
      case 'homeServices':  setShowHomeServices(true); break
      case 'jobs':          setShowJobPostings(true); break
      case 'accommodation': setShowAccommodation(true); break
      case 'pets':          setShowPets(true); break
      case 'transport':     setShowTransport(true); break
      case 'beaches':       setShowExploreBeach(true); break
      case 'exchange':      setShowExchangeRates(true); break
      case 'newcomer':      setShowNewcomerEssentials(true); break
      case 'municipal':     setShowMunicipalModal(true); break
      case 'emergency':     setShowEmergencyModal(true); break
      case 'towing':        setShowTowing(true); break
      // Reached only from the guided chat (OLI_CHAT): neither id is in OLI_INTENTS, which the search sheet uses.
      case 'nearby':        setShowExplore(true); break
      case 'eatery':        setShowEatery(true); break
      // Guided chat routes to the exact page (constants/oliIntents.js CHAT_ROUTES).
      case 'borders': case 'ports': case 'embassies': case 'holidays': case 'driving': case 'living':
        setNewcomerCard(target); setShowNewcomerEssentials(true); break
      case 'esim':          setShowEsim(true); break
      case 'ehliyet':       setShowEhliyet(true); break
      case 'hotels':        setShowHotels(true); break
      case 'studentHub':    setShowStudentHub(true); break
      case 'duyurular':     setShowDuyurular(true); break
      case 'insurance':     setShowInsurance(true); break
    }
  }
  oliNavigateRef.current = oliNavigate
  openDuyuruRef.current = id => { oliNavigate('duyurular'); setDuyuruOpenId(id) }
  runOrgLinkRef.current = () => {
    const link = pendingOrgLinkRef.current
    if (!link || !EVENTS_ORGANISER) return
    if (Date.now() - link.at > 30 * 60 * 1000) { pendingOrgLinkRef.current = null; orgLinkGatedRef.current = false; return }
    if (isAdmin) { pendingOrgLinkRef.current = null; orgLinkGatedRef.current = false; return }
    if (isGuest(session)) {
      if (!orgLinkGatedRef.current) { orgLinkGatedRef.current = true; requireAccount('evOrgLinkGuest') }
      return
    }
    pendingOrgLinkRef.current = null
    orgLinkGatedRef.current = false
    oliNavigate(null); setShowMyEvents(false); setOrgHub(null); setOrgLink({ code: link.code })
  }
  runEventFormRef.current = () => {
    const pending = pendingEventFormRef.current
    if (!pending || !EVENTS_ORGANISER) return
    if (Date.now() - pending.at > 30 * 60 * 1000 || isAdmin) { pendingEventFormRef.current = null; return }
    // Still a guest, or the new account's profile has not loaded yet: keep it parked.
    if (isGuest(session) || profileUid !== session.user.id) return
    pendingEventFormRef.current = null
    openEventForm({})
  }
  openEventLinkRef.current = target => { if (target === true) { oliNavigate('events'); setOpenedEvent(null); setEventFromHome(false) } else { oliNavigate(null); openEventFromHome(target) } }

  // City-welcome routing: same reset-then-open shape as oliNavigate, but it also
  // carries the region so the target screen opens filtered to that city.
  const cityNavigate = (target) => {
    const region = cityWelcome?.region
    console.log(`[push-route] reset cityNavigate ${target}`)
    setCityWelcome(null)
    setShowDutyList(false); setShowEvents(false); setShowAccommodation(false); setShowHotels(false)
    setShowPets(false); setPetsSubScreen(null); setShowHomeServices(false)
    setShowJobPostings(false); setShowExploreBeach(false); setShowExplore(false); setShowCheckinFeed(false); setShowTransport(false); setShowDuyurular(false); setShowEhliyet(false); setShowCars(false); setShowMarketplace(null); setShowEatery(false); setEateryPartner(null)
    setShowInsurance(false); setShowEsim(false); setConnectivitySub(null); setConnectivityOperator(null); setShowTowing(false)
    setShowNewcomerEssentials(false); setShowStudentHub(false); setShowExchangeRates(false); setShowLiveScores(false)
    setSelectedExplorePlace(null); setShowNotifs(false)
    switch (target) {
      case 'beaches': setExploreBeachRegion(region); setShowExploreBeach(true); break
      case 'events':  setEventsDistrict(region);  setShowEvents(true); break
      case 'duty':    setActiveTab('home'); setDutyRegion(region); setShowDutyList(true); break
    }
  }

  // Oli is hidden under either sheet (same reason it hides for the drawer and
  // coach marks — they are root overlays and would cover the floating button).
  //
  // HOME ONLY: `inTabShell` rules out every pushed module screen, `activeTab` rules
  // out the Map / Saved / Profile tabs. Testers read a chatbot that follows you into
  // every screen as clutter, and on Map it sat over the pan surface.
  // Drag, edge-snap and @trnc_oli_pos persistence are untouched: bounds in
  // OliGuide.js come from useWindowDimensions + safe-area insets, never from a
  // screen's own layout, so a position saved elsewhere still clamps correctly here.
  //
  // ⚠ UNDER HOME_V2 THE FAB IS SUPPRESSED, NOT THE COMPONENT. OliGuide still mounts —
  //   it owns the sheet — but renders no floating button, because Home's Oli ROW is the
  //   entry point and two buttons for one sheet on the only screen either appears on is
  //   not a choice, it is a duplicate. `hideFab` is what draws that line; the drag,
  //   edge-snap and @trnc_oli_pos code stays in OliGuide.js, dormant, because
  //   HOME_V2_LIVE can be false and V1 still shows the FAB. It is deletable the day old
  //   Home is deleted, and not one day before.
  const oliVisible =
    inTabShell && activeTab === 'home' &&
    inCustomerHub && !cityWelcomeVisible && !homeCityAskVisible

  // The policy promises to tell users in the app when it changes. On Home only, never on
  // top of the tutorial or a city prompt, and only once the profile has loaded (an account
  // that already accepted this version must not see it flash).
  const policyNoticeVisible =
    !splashUp && inTabShell && activeTab === 'home' &&
    !showCoachMarks && !cityWelcomeVisible && !homeCityAskVisible && policyNoticeDue
  // Force: from boot on, Start included (the selector renders the force block above Start). Soft: only on an
  // onboarded device, as before.
  const appUpdateVisible = !splashUp && session !== undefined && fontsLoaded && onboarded !== null &&
    (forceBlocking || (updateTier === 'soft' && onboarded === true && !policyNoticeVisible && !showCoachMarks))
  // A launch sheet may be a Modal, whose touches the root never sees: one on screen counts as in use.
  sheetUpRef.current = policyNoticeVisible || appUpdateVisible || homeCityAskVisible || cityWelcomeVisible || showCoachMarks || oliSheetOpen || dutyReoffer !== null
  // Onboarding v2 S4: the second offer opens only for a guest or a customer, past every gate, with
  // nothing else up (sheetUpRef: policy notice, app update, city ask/welcome, coach marks, Oli).
  reofferBlockedRef.current = !(
    !!session && (isGuest(session) || (profileUid === session.user.id && profile?.role === 'customer')) &&
    updateTier !== 'force' && !gateActive && !ageIneligible && !ageDeletedNotice && onbPending === null &&
    !splashUp && !showDutyList && !sheetUpRef.current &&
    !showEmergencyModal && !showMunicipalModal && !showMenu && !showPasswordReset && !showCitySettings &&
    !showLangModal && !showAboutSheet && !signOutAsk && !notifClearAsk && !gateKey && !profileGateKey
  )
  // The event-reminder ask: a customer or admin past every gate, with no launch sheet or other dialog up (never stacked on the onboarding).
  eventAskBlockedRef.current = eventAskBlocked({
    signedIn: !!session, guest: !!session && isGuest(session), profileMatches: !!session && profileUid === session.user.id, role: profile?.role,
    forceUpdate: updateTier === 'force', gateActive, ageIneligible, ageDeletedNotice, onbPending, splashUp, sheetUp: sheetUpRef.current,
    dialogUp: !!(showEmergencyModal || showMunicipalModal || showMenu || showPasswordReset || showLangModal || showAboutSheet || signOutAsk || notifClearAsk),
    gateUp: !!(gateKey || profileGateKey),
  })
  // Seen, NOT accepted: nothing is written to profiles.
  // The notice closes on the STATE change, before and regardless of the storage write — a
  // failed write can never keep it on screen. The write is retried so it also stays closed
  // on the next launch; if every attempt fails it could return once after a relaunch, and
  // closes again the same way.
  const dismissPolicyNotice = (openPolicy) => {
    setPolicySeen(LEGAL_VERSION)
    if (openPolicy) setShowLegal(true)
    const save = (left) => AsyncStorage.setItem('@trnc_policy_seen', LEGAL_VERSION)
      .catch(() => { if (left > 0) setTimeout(() => save(left - 1), 1500) })
    save(3)
  }

  // Explicit answer -> asked=true, and city welcome goes live. 'visiting' is a
  // real answer, not an absence of one: it means every city is welcome-eligible.
  const resolveHomeCity = (value) => {
    setHomeCity(value)
    setShowHomeCityAsk(false)
  }

  // Soft dismiss. Deliberately resolves to NOTHING: `asked` stays false, so we
  // re-ask on a later cold start (bounded to daily by shouldAskHomeCity). It must
  // never silently fall through to "visitor".
  const dismissHomeCityAsk = () => setShowHomeCityAsk(false)

  return (
    <SafeAreaProvider onTouchStart={() => { touchedRef.current = true }}>
     <SplashUpContext.Provider value={splashUp ? splashBarStyle : false}>
      <View style={styles.rootFill} importantForAccessibility={oliSheetOpen || primerUp ? 'no-hide-descendants' : 'auto'}>
        {content}
      </View>
      {/* ⚠ RENDERED HERE, in the final return, never inside `content`. The content selector
          runs BEFORE policyNoticeVisible / dismissPolicyNotice are assigned below it; Hermes
          does not enforce the temporal dead zone, so inside `content` they read UNDEFINED —
          and a Modal with visible={undefined} is SHOWN (RN defaults visible to true). That
          shipped on 2026-09-24 as a notice every user saw and nobody could close. */}
      <PolicyUpdateNotice
        visible={policyNoticeVisible}
        lang={lang}
        onRead={() => dismissPolicyNotice(true)}
        onDismiss={() => dismissPolicyNotice(false)}
      />
      {oliVisible && (
        REDESIGN
          ? OLI_CHAT
            // If the chat itself throws, the app keeps running and the Oli bar opens the search sheet instead.
            ? <OliErrorBoundary fallback={<OliSearchSheet lang={lang} userLocation={userLocation} onNavigate={oliNavigate}
                onOpenResult={openSearchResult} onOpenChange={setOliSheetOpen} closeRef={oliCloseRef} openRef={oliOpenRef} />}>
                <OliChatSheet lang={lang} userLocation={userLocation} userId={session?.user?.id ?? null} isGuest={!session || isGuest(session)}
                  onNavigate={oliNavigate} onOpenResult={openSearchResult} onOpenEvent={id => { oliNavigate(null); openEventFromHome(id) }}
                  onOpenChange={setOliSheetOpen} closeRef={oliCloseRef} openRef={oliOpenRef} />
              </OliErrorBoundary>
            : <OliSearchSheet lang={lang} userLocation={userLocation} onNavigate={oliNavigate} onOpenResult={openSearchResult}
                onOpenChange={setOliSheetOpen} closeRef={oliCloseRef} openRef={oliOpenRef} />
          : <OliGuide lang={lang} onNavigate={oliNavigate} onOpenChange={setOliSheetOpen} closeRef={oliCloseRef} openRef={oliOpenRef} hideFab={HOME_V2_LIVE} />
      )}

      {REDESIGN && (
        <EmergencySheet visible={showEmergencyModal} onClose={() => setShowEmergencyModal(false)} lang={lang}
          onShowTowing={() => setShowTowing(true)} />
      )}
      {!REDESIGN && showEmergencyModal && (
        <SheetOverlay onDismiss={() => setShowEmergencyModal(false)}>
          <View style={styles.emergencySheet}>
            <View style={styles.emergencyHeader}>
              <Text style={styles.emergencyTitle}>{t('menuEmergency', lang)}</Text>
              <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('uiClose', lang)} onPress={() => setShowEmergencyModal(false)} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
                <Ionicons name="close" size={22} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>
            <Text style={styles.emergencySubtitle}>{t('emergencySubtitle', lang)}</Text>
            {[
              { label: t('menuPolice', lang), number: '155', icon: 'shield-outline' },
              { label: t('menuAmbulance', lang), number: '112', icon: 'medkit-outline' },
              { label: t('menuFire', lang), number: '199', icon: 'flame-outline' },
              { label: t('menuCoastGuard', lang), number: '158', icon: 'boat-outline' },
              { label: t('menuCWRI', lang), number: '+905488111190', icon: 'paw-outline', subtitle: t('menuCWRISubtitle', lang) },
            ].map(({ label, number, icon, subtitle }) => (
              <TouchableOpacity key={number} style={styles.emergencyRow} onPress={() => { setShowEmergencyModal(false); Linking.openURL(`tel:${number}`) }}>
                <View style={styles.emergencyIconWrap}>
                  <Ionicons name={icon} size={20} color={colors.danger} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.emergencyEntryLabel}>{label}</Text>
                  {subtitle ? <Text style={styles.emergencySubLabel}>{subtitle}</Text> : null}
                </View>
                <Text style={styles.emergencyNumber}>{number}</Text>
                <Ionicons name="call" size={18} color={colors.danger} />
              </TouchableOpacity>
            ))}

            {/* Towing sits AFTER the state emergency numbers, never among them: 155 /
                112 / 199 / 158 are life-safety lines and nothing commercial may appear
                above them. Flag-gated like the other two entry points. */}
            {MODULE_FLAGS.towing && (
              <TouchableOpacity
                style={[styles.emergencyRow, { marginTop: 8 }]}
                onPress={() => { setShowEmergencyModal(false); setShowTowing(true) }}
              >
                <View style={styles.emergencyIconWrap}>
                  <Ionicons name="car-outline" size={20} color={colors.danger} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.emergencyEntryLabel}>{t('menuTowing', lang)}</Text>
                  <Text style={styles.emergencySubLabel}>{t('towingFromEmergencySub', lang)}</Text>
                </View>
                <Ionicons name="chevron-forward" size={18} color={colors.textSecondary} />
              </TouchableOpacity>
            )}
          </View>
        </SheetOverlay>
      )}

      {/* Gated on the force tier, unlike the emergency sheet above, which is the ESCAPE and
          is meant to be reachable. The menu drawer, coach marks and Oli's sheet all sit
          behind `inTabShell` (or a derived form of it) and so are already excluded by the
          force block short-circuiting the selector — this one is not, so it says so itself.
          Closing the hole by construction rather than by reasoning about which deep links
          can still fire, which is the same argument the force allow-list is built on. */}
      {REDESIGN && (
        <MunicipalSheet visible={showMunicipalModal && updateTier !== 'force'} onClose={() => setShowMunicipalModal(false)} lang={lang} />
      )}
      {!REDESIGN && showMunicipalModal && updateTier !== 'force' && (
        <SheetOverlay onDismiss={() => setShowMunicipalModal(false)}>
          <View style={[styles.emergencySheet, { maxHeight: Dimensions.get('window').height * 0.75 }]}>
            <View style={styles.emergencyHeader}>
              <Text style={styles.emergencyTitle}>{t('menuMunicipalities', lang)}</Text>
              <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('uiClose', lang)} onPress={() => setShowMunicipalModal(false)} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
                <Ionicons name="close" size={22} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>
            <Text style={styles.emergencySubtitle}>Kıbrıs Türk Belediyeler Birliği</Text>
            <ScrollView showsVerticalScrollIndicator={false} nestedScrollEnabled>
              {[
                { name: 'Lefkoşa',                  phone: '03922285221', mapQuery: 'Lefkoşa Türk Belediyesi' },
                { name: 'Gazimağusa',                phone: '03923665332', mapQuery: 'Gazimağusa Belediyesi Fazıl Polatpaşa Bulvarı Gazimağusa KKTC' },
                { name: 'Girne',                     phone: '03928152118', mapQuery: 'Girne Belediyesi Ecevit Caddesi 68 Girne KKTC' },
                { name: 'Gönyeli-Alayköy',           phone: '03922231901', mapQuery: 'Gönyeli Belediyesi Belediye Bulvarı 30 Yenikent Gönyeli KKTC' },
                { name: 'Lapta-Alsancak-Çamlıbel',  phone: '03928228623', mapQuery: 'Lapta Belediyesi Lapta Girne KKTC' },
                { name: 'Güzelyurt',                 phone: '03927142813', mapQuery: 'Güzelyurt Belediyesi Alemdar Sokak 14 Güzelyurt KKTC' },
                { name: 'Değirmenlik-Akıncılar',     phone: '03922323322', mapQuery: 'Değirmenlik Belediyesi Başpınar Yolu Sokak 27 Değirmenlik KKTC' },
                { name: 'Dikmen',                    phone: '03922372863', mapQuery: 'Dikmen Belediyesi 20 Temmuz Caddesi Dikmen Girne KKTC' },
                { name: 'Lefke',                     phone: '03927287347', mapQuery: 'Lefke Belediyesi Tahir Efendi Sokak 1 Lefke KKTC' },
                { name: 'Mesarya',                   phone: '03923777459', mapQuery: 'Mesarya Belediyesi Ulus Ülfet Sokak 6 Akdoğan KKTC' },
                { name: 'Çatalköy-Esentepe',         phone: '03928244068', mapQuery: 'Çatalköy Belediyesi Mücahit Sokak 10 Çatalköy Girne KKTC' },
                { name: 'İskele',                    phone: '03923712521', mapQuery: 'İskele Belediyesi Bozdağ Sokak 4 İskele KKTC' },
                { name: 'Erenköy-Karpaz',            phone: '03923744350', mapQuery: 'Yeni Erenköy Belediyesi İstiklal Caddesi Yeni Erenköy İskele KKTC' },
                { name: 'Yeni Boğaziçi',             phone: '03923788145', mapQuery: 'Yeniboğaziçi Belediyesi İstiklal Caddesi Yeniboğaziçi Gazimağusa KKTC' },
                { name: 'Geçitkale-Serdarlı',        phone: '03923733147', mapQuery: 'Geçitkale Belediyesi Ecevit Caddesi 70 Geçitkale Gazimağusa KKTC' },
                { name: 'Mehmetçik-Büyükkonuk',      phone: '03923755090', mapQuery: 'Mehmetçik Belediyesi Atatürk Meydanı 3 Mehmetçik İskele KKTC' },
                { name: 'Beyarmudu',                 phone: '03923799401', mapQuery: 'Beyarmudu Belediyesi Hüseyin Kafa Caddesi 68 Beyarmudu Gazimağusa KKTC' },
                { name: 'Tatlısu',                   phone: '03923892026', mapQuery: 'Tatlısu Belediyesi Cumhuriyet Sokak 9 Tatlısu Gazimağusa KKTC' },
              ].map(({ name, phone, mapQuery }) => {
                const isExpanded = expandedMuni === name
                return (
                  <View key={name}>
                    <View style={styles.emergencyRow}>
                      <View style={styles.emergencyIconWrap}>
                        <Ionicons name="business-outline" size={18} color={colors.textSecondary} />
                      </View>
                      <TouchableOpacity style={{ flex: 1 }} onPress={() => setExpandedMuni(isExpanded ? null : name)}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                          <Text style={[styles.emergencyLabel, { flex: 0 }]}>{name}</Text>
                          <Ionicons name={isExpanded ? 'chevron-up' : 'chevron-down'} size={13} color={colors.textSecondary} />
                        </View>
                      </TouchableOpacity>
                      <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('hrMuniMapA11y', lang).replace('{name}', name)} onPress={() => Linking.openURL(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(mapQuery)}`)} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }} style={{ marginRight: 14 }}>
                        <Ionicons name="map-outline" size={18} color={colors.textSecondary} />
                      </TouchableOpacity>
                      <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('hrMuniCallA11y', lang).replace('{name}', name)} onPress={() => { setShowMunicipalModal(false); Linking.openURL(`tel:${phone}`) }} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                        <Ionicons name="call" size={18} color={colors.primary} />
                      </TouchableOpacity>
                    </View>
                    {isExpanded && (
                      <View style={styles.muniHoursBubble}>
                        <Ionicons name="time-outline" size={13} color={colors.primary} style={{ marginTop: 1 }} />
                        <View>
                          <Text style={styles.muniHoursText}>Mon – Wed, Fri{'  '}08:00 – 15:30</Text>
                          <Text style={styles.muniHoursText}>Thu{'  '}08:00 – 12:30 / 13:00 – 17:30</Text>
                          <Text style={styles.muniHoursText}>Sat – Sun{'  '}Closed</Text>
                        </View>
                      </View>
                    )}
                  </View>
                )
              })}
            </ScrollView>
          </View>
        </SheetOverlay>
      )}

      {cityWelcomeVisible && (
        <CityWelcomeCard
          region={cityWelcome.region}
          variant={cityWelcome.variant}
          lang={lang}
          onNavigate={cityNavigate}
          onDismiss={() => setCityWelcome(null)}
          onTurnOff={() => { setCityWelcomeEnabled(false); setCityWelcome(null) }}
        />
      )}
      <DutyReofferSheet visible={dutyReoffer !== null} lang={lang} onEnable={acceptDutyReoffer} onDecline={closeDutyReoffer}
        noCity={reofferNoCityCopy} />
      {homeCityAskVisible && (
        <HomeCitySheet
          detectedRegion={detectedRegion}
          lang={lang}
          onResolve={resolveHomeCity}
          onDismiss={dismissHomeCityAsk}
        />
      )}
      <CityWelcomeSettings
        visible={showCitySettings}
        lang={lang}
        onClose={() => setShowCitySettings(false)}
        onChange={homeCityChanged}
      />
      {/* Same component, different refusal: a signed-in user with an incomplete profile
          browsing the read-only emergency directory. Telling them to "sign up" when they
          already have an account is how copy makes an app look broken. */}
      <AccountRequiredSheet
        visible={!!profileGateKey}
        messageKey={profileGateKey}
        titleKey="pgReadOnlyTitle"
        ctaKey="pgFinishProfile"
        icon="person-circle-outline"
        lang={lang}
        onSignUp={() => { setProfileGateKey(null); setSelectedFacility(null); setGateHealthList(false) }}
        onClose={() => setProfileGateKey(null)}
      />

      {REDESIGN && (
        <>
          <AboutSheet visible={showAboutSheet} onClose={() => setShowAboutSheet(false)} lang={lang} />
          {/* Sign-out asks first. A GUEST loses the anonymous account for good, so the guest
              version leads with "Hesap oluştur" and names the loss. */}
          <ConfirmDialog
            visible={signOutAsk === 'guest'}
            title={t('hrSignOutGuestTitle', lang)}
            message={t('hrSignOutGuestBody', lang)}
            cancelLabel={t('uiNevermind', lang)}
            actions={[
              { label: t('hrGuestTitle', lang), variant: 'primary', onPress: () => { setSignOutAsk(null); gateSignUp() } },
              { label: t('hrSignOutAnyway', lang), variant: 'danger', onPress: () => { setSignOutAsk(null); signOutThisDevice() } },
            ]}
            onCancel={() => setSignOutAsk(null)}
            lang={lang}
          />
          <ConfirmDialog
            visible={signOutAsk === 'user'}
            title={t('hrSignOutTitle', lang)}
            confirmLabel={t('signOut', lang)}
            destructive
            onConfirm={() => { setSignOutAsk(null); signOutThisDevice() }}
            onCancel={() => setSignOutAsk(null)}
            lang={lang}
          />
          <ConfirmDialog
            visible={notifClearAsk}
            title={t('hrClearAllTitle', lang)}
            message={t('hrClearAllBody', lang)}
            error={notifClearError}
            confirmLabel={t('clearAll', lang)}
            destructive
            onConfirm={confirmClearAllNotifs}
            onCancel={() => setNotifClearAsk(false)}
            lang={lang}
          />
        </>
      )}

      <AccountRequiredSheet
        visible={!!gateKey}
        messageKey={gateKey}
        ctaKey={gateKey === 'dovecGateAccount' ? 'dovecGateSignup' : gateKey === 'lsFollowGuestGate' ? 'lsFollowGuestCta' : undefined}
        lang={lang}
        onSignUp={gateSignUp}
        onClose={() => {
          if (gateKey === 'evOrgLinkGuest') { pendingOrgLinkRef.current = null; orgLinkGatedRef.current = false }
          if (gateKey === 'evOrgAddGuest') pendingEventFormRef.current = null
          gateMapEventsRef.current = null; gateLiveScoresRef.current = null; setGateKey(null)
        }}
      />

      {/* Why "Etkinlik ekle" did not open (events organiser). E1 / E2 are the shared age sheet (also Profil's row); closed / banned / net stay plain. In the final return, never in the selector. */}
      <OrganiserAgeSheet kind={orgFormSheet === 'adult' || orgFormSheet === 'nodob' ? orgFormSheet : null} lang={lang}
        onClose={() => setOrgFormSheet(null)}
        onAddDob={() => {
          // The intent (place / draft) waits up to 30 min for the date of birth; saving it in Profil resumes through openEventForm (the effect below).
          dobIntentRef.current = { at: Date.now(), ...(orgIntentRef.current ?? {}) }
          setOrgFormSheet(null); closeEvents(); setActiveTab('profile'); setDobFocusAt(Date.now())
        }} />
      <BottomSheet visible={orgFormSheet === 'closed' || orgFormSheet === 'banned' || orgFormSheet === 'net'} onClose={() => setOrgFormSheet(null)} title={t('evOrgRow', lang)} lang={lang}>
        {(() => {
          if (orgFormSheet === 'closed' || orgFormSheet === 'banned' || orgFormSheet === 'net') lastOrgSheetRef.current = orgFormSheet
          const kind = lastOrgSheetRef.current
          const text = kind === 'closed' ? 'evOrgErrClosed' : kind === 'banned' ? 'contentBannedUser' : 'evOrgConnErr'
          return (
            <>
              <Text style={{ ...typeTokens.body, color: colors.textPrimary, marginTop: 4 }}>{t(text, lang)}</Text>
              <Button title={t('done', lang)} onPress={() => setOrgFormSheet(null)} fullWidth style={{ marginTop: 16 }} />
            </>
          )
        })()}
      </BottomSheet>

      {/* In the FINAL return, next to PolicyUpdateNotice — never in the content selector.
          `visible` repeats the splash/carousel conditions of selector branches 1 and 2 on
          purpose: the SELECTOR cannot render the force block over the carousel (branch 2 is
          above it), but this Modal lives out here and knows nothing about onboarding, so
          without the repeat it would cover the carousel a new user is still reading. */}
      <AppUpdateNotice
        visible={appUpdateVisible}
        tier={updateTier}
        lang={lang}
        onUpdate={openStore}
        onLater={() => { snoozeSoftUpdate(updateLatestVersion); setUpdateTier(null) }}
        onEmergency={() => setShowEmergencyModal(true)}
        onDuty={() => setShowDutyList(true)}
      />
      <EdgeSwipeStrip />
      {REDESIGN && fontsLoaded && <PermissionPrimer lang={lang} />}
      {/* Last in the final return so it covers everything until it fades out. */}
      {splashUp && (
        <BootSplash play={splashPlay} ready={bootReady} lang={lang} fontsLoaded={fontsLoaded} onDone={() => setBootSplashDone(true)} onBarStyle={setSplashBarStyle} />
      )}
     </SplashUpContext.Provider>
    </SafeAreaProvider>
  )
}

const styles = StyleSheet.create({
  safe:             { flex: 1, backgroundColor: colors.bg },
  // A detail drawn over a still-mounted module list (vet directory → facility).
  moduleOverlay:    { ...StyleSheet.absoluteFillObject, zIndex: 10, elevation: 10, backgroundColor: colors.bg },
  rootFill:         { flex: 1 },
  boneOnPage:       { backgroundColor: colors.card },   // a bare bone (colors.border) vanishes on PageCanvas
  container:        { flex: 1, paddingHorizontal: 16 },
  center:           { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: colors.bg },
  centerOnPage:     { flex: 1, justifyContent: 'center', alignItems: 'center' },
  header:           { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', paddingTop: 16, paddingBottom: 12, position: 'relative' },
  headerLogoWrap:   { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, justifyContent: 'center', alignItems: 'center' },
  wordmark:         { fontSize: 20, fontFamily: 'Inter_700Bold', color: colors.textPrimary, letterSpacing: -0.5 },
  headerIcon:       { width: 110, height: 54 },
  subText:          { fontSize: 14, fontFamily: 'Inter_400Regular', color: colors.textSecondary, textAlign: 'center', lineHeight: 20, paddingHorizontal: 32 },
  signOutLink:      { fontSize: 14, fontFamily: 'Inter_700Bold', color: colors.textSecondary },
  memberIdLabel:    { fontSize: 11, fontFamily: 'Inter_700Bold', color: colors.textSecondary, letterSpacing: 0.2 },
  memberIdValue:    { fontSize: 18, fontFamily: 'Inter_700Bold', color: colors.textPrimary, letterSpacing: 2, marginTop: 6 },
  headerRight:      { flexDirection: 'row', alignItems: 'center', gap: 8 },
  viewToggle:       { flexDirection: 'row', backgroundColor: colors.border, borderRadius: 8, padding: 2, gap: 2 },
  viewBtn:          { width: 32, height: 32, borderRadius: 6, justifyContent: 'center', alignItems: 'center' },
  viewBtnActive:    { backgroundColor: colors.surface },
  notifBtn:         { width: 34, height: 34, borderRadius: 17, backgroundColor: colors.cardBg, justifyContent: 'center', alignItems: 'center' },
  notifDot:         { position: 'absolute', top: 4, right: 4, width: 7, height: 7, borderRadius: 3.5, backgroundColor: colors.danger, borderWidth: 1.5, borderColor: colors.bg },
  errorRow:         { alignItems: 'center', marginBottom: 10 },
  locationNote:     { fontSize: 13, fontFamily: 'Inter_400Regular', color: colors.textSecondary, textAlign: 'center' },
  hiddenFacHint:     { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 5, marginHorizontal: 6, borderRadius: 8, backgroundColor: 'rgba(0,0,0,0.05)', flexShrink: 1, maxWidth: 180 },
  hiddenFacHintText: { fontSize: 10, fontFamily: 'Inter_400Regular', color: colors.textSecondary, flexShrink: 1 },
  retryBtn:         { marginTop: 8, paddingHorizontal: 18, paddingVertical: 8, backgroundColor: colors.primary, borderRadius: 10 },
  retryBtnText:     { fontSize: 13, fontFamily: 'Inter_700Bold', color: '#fff' },
  searchBar:        { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.cardBg, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 11, marginBottom: 10, gap: 10, borderWidth: 1, borderColor: colors.border },
  searchInput:      { flex: 1, fontSize: 14, fontFamily: 'Inter_400Regular', color: colors.textPrimary, padding: 0 },
  filterBar:        { flexDirection: 'row', alignItems: 'center', marginBottom: 10 },
  filterBarContent: { gap: 6, alignItems: 'center', paddingRight: 8 },
  activeFilterPill: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 20, borderWidth: 1.5, borderColor: colors.primary, backgroundColor: colors.primaryLight },
  activeFilterPillText: { fontSize: 12, fontFamily: 'Inter_700Bold', color: colors.primary },
  filterToggleBtn:  { width: 34, height: 34, borderRadius: 17, borderWidth: 1.5, borderColor: colors.border, backgroundColor: colors.cardBg, justifyContent: 'center', alignItems: 'center', marginLeft: 6, flexShrink: 0 },
  filterToggleBtnActive: { borderColor: colors.primary, backgroundColor: colors.primaryLight },
  filterToggles:    { flexDirection: 'row', gap: 8, marginBottom: 8 },
  toggleChip:       { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 11, paddingVertical: 6, borderRadius: 20, borderWidth: 1.5, borderColor: colors.border, backgroundColor: colors.cardBg },
  toggleChipText:   { fontSize: 12, fontFamily: 'Inter_700Bold', color: colors.textSecondary },
  toggleChipOpen:   { borderColor: colors.success, backgroundColor: colors.successLight },
  toggleChipShowAll:{ borderColor: colors.primary, backgroundColor: colors.primaryLight },
  toggleChipLang:   { borderColor: colors.accent, backgroundColor: colors.accentLight },
  typeRow:          { flexGrow: 0, marginBottom: 10 },
  typeRowContent:   { gap: 6, paddingRight: 4, alignItems: 'center' },
  chipDivider:      { width: 1, height: 22, backgroundColor: colors.border, marginHorizontal: 2, alignSelf: 'center' },
  typeChip:         { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 11, paddingVertical: 6, borderRadius: 20, borderWidth: 1.5, borderColor: colors.border, backgroundColor: colors.cardBg },
  typeChipActive:   { borderColor: colors.primary, backgroundColor: colors.primary },
  typeChipEmoji:    { fontSize: 13 },
  typeChipText:     { fontSize: 12, fontFamily: 'Inter_700Bold', color: colors.textSecondary },
  typeChipTextActive: { color: '#fff' },
  filterRow:        { marginBottom: 8, flexGrow: 0 },
  filterContent:    { gap: 8, paddingRight: 4, alignItems: 'center' },
  filterChip:       { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 20, borderWidth: 1.5, borderColor: '#C8D3DC', backgroundColor: colors.cardBg, alignSelf: 'flex-start' },
  filterChipActive: { borderColor: colors.primary, backgroundColor: colors.primary },
  filterChipText:   { fontSize: 12, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
  filterChipTextActive: { fontFamily: 'Inter_700Bold', color: '#FFFFFF' },
  favScreenTitle:   { fontSize: 17, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
  noFavText:        { fontSize: 15, fontFamily: 'Inter_400Regular', color: colors.textSecondary, textAlign: 'center', paddingHorizontal: 32, marginTop: 8 },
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
  typeIconText:     { fontSize: 22 },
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
  notOnAdaBadge:    { borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3, backgroundColor: colors.border },
  notOnAdaBadgeText:{ fontSize: 11, fontFamily: 'Inter_700Bold', color: colors.textSecondary },
  verifiedBadge:    { flexDirection: 'row', alignItems: 'center', gap: 3, borderRadius: 6, paddingHorizontal: 7, paddingVertical: 3, backgroundColor: colors.primary },
  verifiedBadgeText:{ fontSize: 10, fontFamily: 'Inter_700Bold', color: '#fff' },
  bookableBadge:    { flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3, backgroundColor: colors.primaryLight },
  bookableBadgeText:{ fontSize: 11, fontFamily: 'Inter_700Bold', color: colors.primary },
  // paddingHorizontal matches unclaimedWrap so the back chevron aligns with the content
  // it heads. justifyContent is the default flex-start — stated explicitly because the
  // bug this replaces was an inherited flex-end nobody meant to apply here.
  unclaimedHeader:  { flexDirection: 'row', justifyContent: 'flex-start', alignItems: 'center', paddingHorizontal: 24, paddingTop: 16, paddingBottom: 12 },
  // Screen titles are left-aligned everywhere else in the app; this one inherited
  // styles.header's flex-end and was the only right-aligned title.
  favHeader:        { flexDirection: 'row', justifyContent: 'flex-start', alignItems: 'center', paddingHorizontal: 16, paddingTop: 16, paddingBottom: 16 },
  // Traced from HomeScreen: container inset 16, logo 110x54 absolutely CENTRED,
  // right pair 34x34 (circle r17 = notifications, r10 = hamburger) with gap 8.
  // A skeleton that does not match the shape it replaces produces a visible jump on
  // first paint, which is the one moment every new user sees.
  skeletonHeader:      { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', paddingTop: 16, paddingBottom: 12, position: 'relative' },
  skeletonLogoWrap:    { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, justifyContent: 'center', alignItems: 'center' },
  skeletonHeaderRight: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  unclaimedWrap:    { flex: 1, paddingHorizontal: 24, paddingTop: 24 },
  unclaimedIconWrap:{ width: 72, height: 72, borderRadius: 22, backgroundColor: colors.cardBg, justifyContent: 'center', alignItems: 'center', marginBottom: 16, ...shadow },
  unclaimedEmoji:   { fontSize: 36 },
  unclaimedName:    { fontSize: 22, fontFamily: 'Inter_700Bold', color: colors.textPrimary, marginBottom: 10 },
  unclaimedBadgeRow:{ flexDirection: 'row', gap: 8, marginBottom: 20 },
  unclaimedRow:     { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 12 },
  unclaimedRowText: { fontSize: 15, fontFamily: 'Inter_400Regular', color: colors.textPrimary },
  unclaimedNotice:  { flexDirection: 'row', alignItems: 'flex-start', gap: 10, backgroundColor: colors.cardBg, borderRadius: 14, padding: 14, marginTop: 12, marginBottom: 24 },
  unclaimedNoticeText: { flex: 1, fontSize: 14, fontFamily: 'Inter_400Regular', color: colors.textSecondary, lineHeight: 20 },
  unclaimedActions: { flexDirection: 'row', gap: 12 },
  reportBtn:        { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 20, alignSelf: 'center' },
  reportBtnText:    { fontSize: 13, fontFamily: 'Inter_400Regular', color: colors.textSecondaryOnPage, textDecorationLine: 'underline' },
  actionBtn:        { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, borderRadius: 14, padding: 14 },
  actionBtnText:    { fontSize: 15, fontFamily: 'Inter_700Bold', color: colors.primaryDark },
  dutyBanner:       { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: colors.accentLight, borderRadius: 16, padding: 14, marginBottom: 12, borderWidth: 1, borderColor: colors.accent + '30' },
  dutyBannerLeft:   { flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1 },
  dutyBannerIconWrap: { width: 38, height: 38, borderRadius: 11, backgroundColor: colors.accent + '20', justifyContent: 'center', alignItems: 'center' },
  dutyBannerTitle:  { fontSize: 14, fontFamily: 'Inter_700Bold', color: colors.accent, marginBottom: 2 },
  dutyBannerSub:    { fontSize: 12, fontFamily: 'Inter_400Regular', color: colors.accent + 'AA' },
  weatherCard:        { backgroundColor: colors.cardBg, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 10, marginBottom: 10, ...shadow },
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
  emptyWrap:        { flex: 1, alignItems: 'center', justifyContent: 'center', paddingTop: 60, paddingHorizontal: 32 },
  emptyBlurBubble:  { alignItems: 'center', paddingVertical: 32, paddingHorizontal: 28, borderRadius: 24, overflow: 'hidden', position: 'relative' },
  emptyIcon:        { fontSize: 48, marginBottom: 16 },
  emptyTitle:       { fontSize: 17, fontFamily: 'Inter_700Bold', color: colors.textPrimary, textAlign: 'center', marginBottom: 8 },
  emptyBody:        { fontSize: 14, fontFamily: 'Inter_400Regular', color: colors.textSecondary, textAlign: 'center', lineHeight: 21 },
  hamburgerBtn:     { width: 34, height: 34, borderRadius: 10, backgroundColor: colors.cardBg, justifyContent: 'center', alignItems: 'center' },
  menuBackdrop:     { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.35)', zIndex: 10 },
  menuDrawer:       { position: 'absolute', top: 0, right: 0, bottom: 0, width: 260, backgroundColor: colors.bg, zIndex: 11, paddingHorizontal: 20, shadowColor: '#000', shadowOpacity: 0.2, shadowRadius: 20, shadowOffset: { width: -4, height: 0 }, elevation: 20 },
  menuUserRow:      { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 4 },
  menuEmail:        { flex: 1, minWidth: 0, fontSize: 13, fontFamily: 'Inter_400Regular', color: colors.textSecondary },
  menuDivider:      { height: 1, backgroundColor: colors.border, marginVertical: 8 },
  menuItem:         { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 13 },
  menuItemText:     { flex: 1, fontSize: 15, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
  soonBadge:        { backgroundColor: colors.border, borderRadius: 6, paddingHorizontal: 7, paddingVertical: 2 },
  soonBadgeText:    { fontSize: 10, fontFamily: 'Inter_700Bold', color: colors.textSecondary },
  langRow:            { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 13, borderTopWidth: 1, borderTopColor: colors.border },
  langRowLabel:       { fontSize: 15, fontFamily: 'Inter_400Regular', color: colors.textPrimary },
  langRowLabelActive: { fontFamily: 'Inter_700Bold', color: colors.primary },
  emergencyBackdrop:  { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', alignItems: 'center', padding: 24 },
  // Root overlay for the Emergency / Municipalities sheets. zIndex 100 puts them
  // over the screen; the Ask Oli FAB sits at 200 so it stays tappable on top of
  // them, and TutorialCoachMarks stays above everything at 9999. elevation is
  // raised in step with zIndex because on Android it can override draw order.
  sheetOverlay:       { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', alignItems: 'center', padding: 24, zIndex: 100, elevation: 12 },
  emergencySheet:     { width: '100%', backgroundColor: colors.bg, borderRadius: 18, padding: 20, ...shadow },
  emergencyHeader:    { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 },
  emergencyTitle:     { fontSize: 17, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
  emergencySubtitle:  { fontSize: 13, fontFamily: 'Inter_400Regular', color: colors.textSecondary, marginBottom: 16 },
  emergencyRow:       { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 13, borderTopWidth: 1, borderTopColor: colors.border },
  emergencyIconWrap:  { width: 34, height: 34, borderRadius: 10, backgroundColor: 'rgba(220,38,38,0.1)', justifyContent: 'center', alignItems: 'center' },
  emergencyLabel:     { flex: 1, fontSize: 15, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
  emergencyEntryLabel: { fontSize: 15, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
  emergencySubLabel:  { fontSize: 11, fontFamily: 'Inter_400Regular', color: colors.textSecondary, marginTop: 2, lineHeight: 15 },
  emergencyNumber:    { fontSize: 15, fontFamily: 'Inter_400Regular', color: colors.textSecondary, marginRight: 4 },
  muniHoursBubble:    { flexDirection: 'row', alignItems: 'flex-start', gap: 7, backgroundColor: colors.primaryLight, borderRadius: 10, paddingVertical: 10, paddingHorizontal: 12, marginBottom: 6, marginLeft: 46 },
  muniHoursText:      { fontSize: 12, fontFamily: 'Inter_400Regular', color: colors.primary, lineHeight: 19 },
})
