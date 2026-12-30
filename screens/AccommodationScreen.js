import { useState, useEffect, useCallback, useRef } from 'react'
import {
  View, Text, FlatList, TouchableOpacity, StyleSheet, ActivityIndicator,
  TextInput, ScrollView, Dimensions, Modal, Pressable, Platform, Animated, Easing, useWindowDimensions,
} from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import KeyboardAwareForm from '../components/KeyboardAwareForm'
import { Ionicons, Feather } from '@expo/vector-icons'
import { supabase } from '../lib/supabase'
import PageBackground from '../components/PageBackground'
import AccommodationListTopSlot from '../components/ads/AccommodationListTopSlot'
import AccommodationListInlineSlot from '../components/ads/AccommodationListInlineSlot'
import AccommodationListBottomSlot from '../components/ads/AccommodationListBottomSlot'
import PropertyDetailScreen, { INTENT_ICON } from './PropertyDetailScreen'
import DormPartnerScreen from './DormPartnerScreen'
import NorthHousesTab from './NorthHousesTab'
import NorthHousesApartmentScreen from './NorthHousesApartmentScreen'
import ScreenHeader from '../components/ScreenHeader'
import PartnerLogoStrip from '../components/PartnerLogoStrip'
import DovecEntryCard from '../components/dovec/DovecEntryCard'
import DovecProjectsScreen from './DovecProjectsScreen'
import { loadDovec } from '../utils/loadDovec'
import { dovecShown } from '../constants/dovec'
import { colors, shadow, radii, type, scale, elevation, category, TAP, listBottomPad, motion, space, ellipsizeSlack } from '../constants/theme'
import { headingFace } from '../utils/headingFace'
import useReduceMotion from '../utils/useReduceMotion'
import { REDESIGN, DOVEC_PREVIEW } from '../constants/redesign'
import { OnPhotoContext } from '../components/ui/onPhoto'
import {
  ScreenHeader as RScreenHeader, CardSkeleton, EmptyState, ErrorState, ModuleScreen,
  RemoteImage,
} from '../components/ui'
import { t } from '../constants/i18n'
import FilterDropdown, { FilterPill } from '../components/FilterDropdown'
import BottomSheet from '../components/ui/BottomSheet'
import { REGIONS, REGION_LABEL_KEY } from '../constants/regions'
import { areaOptions, areaName } from '../constants/areas'
import { DORMS_LIVE, DOVEC_PARTNER_LIVE } from '../constants/flags'
import { NORTH_HOUSES } from '../constants/redesign'
import { usePartnerSwitches } from '../utils/partnerSwitches'
import { accomTabs, accomLandingTab, ACCOM_SEGMENTS, ACCOM_LANDING, DORM_PARTNERS } from '../constants/dorms'
import { partnerLogo } from '../constants/partnerAssets'

const { width: SCREEN_W } = Dimensions.get('window')
const CARD_W  = SCREEN_W - 32
// 2:1, not 16:9. At 16:9 on a 390pt-wide device the image alone is ~201pt and the whole
// card ~387pt, so only 1.7 fit on screen — confirmed on device. The photo's job on a LIST
// card is to convey property type and condition, which 2:1 still does; the extra 22pt of
// height was not buying recognition. Paired with moving the price onto the image (below),
// this brings the card to ~310pt and just over 2 per screen, with the third peeking so
// the list still reads as scrollable.
const CARD_IMAGE_H = Math.round(CARD_W / 2)

// The partner logo strip on a dorm card. Same 140x40 the Ev Hizmetleri partner card uses,
// so one logo file serves both surfaces and a partner never has to supply two crops.
// PartnerLogoStrip fits INSIDE this box and left-aligns, so a square mark lands as a
// 40x40 square with the remaining width unused rather than being blown up.
const DORM_LOGO = { width: 140, height: 40 }

// ─── THE IN-CARD PAGER IS BOUNDED AT 5, AND THE BOUND IS THE POINT ──────────
//
// Listings carry a median of 8 images and a maximum of 28. Paging all of them would make
// each card's memory ceiling depend on that outlier, and the mirrored images decode to
// 3.1-4.1 MB EACH (1200x675 / 1200x900, ARGB8888) — the 83-181 KB on the wire is not the
// number that matters.
//
// A horizontal FlatList defaults to initialNumToRender: 10. Naively nested inside the
// outer list on ITS defaults (windowSize 21, ~45 cards retained), a 28-image listing
// would have put 45 x 10 x ~3.5 MB in play. That is not slow scrolling, it is an OOM on a
// mid-range Android — and it would never reproduce on a recent test device.
//
// Five is a FIXED ceiling: a listing with 28 images costs exactly what one with 6 costs.
// The alternative was tuning windowing props precisely enough to survive the outlier,
// where being wrong crashes rather than janks. Nobody pages 28 photos in a list view;
// they page two or three and either tap in or scroll on.
//
// The counter still shows the REAL total ("3 / 28") — capping what is pageable must not
// hide how many exist, because that count is what makes the tap worth making.
const CARD_PAGER_MAX = 5

// Mirrors ReviewsScreen's PAGE. One pagination idiom in this repo, not two.
const PAGE = 20

// ─── TOP TABS, EMLAK CHIP ROW, LANDING ───────────────────────────────────────
// All config, in constants/dorms.js. Tabs are derived from the flags AND the admin partner switches, never read
// straight off the config, so a dark or switched-off tab can neither render nor be landed on. Derived inside the
// component (liveTabs): a switch can flip while the screen is open.
// The Yurtlar tab is the Alasia partner and the only dorm in DORM_PARTNERS, so the alasia_dorm switch hides the whole tab.
function liveTabs(sw) {
  return { dorm: DORMS_LIVE && sw.alasia_dorm !== false, daily_rental: NORTH_HOUSES && sw.north_houses !== false }
}
const SEGMENTS       = ACCOM_SEGMENTS
const LANDING_INTENT = ACCOM_LANDING
const PROP_TYPES = ['apartment', 'villa', 'studio', 'house', 'land', 'commercial']
const BED_OPTS   = [1, 2, 3, 4]
const PERIODS    = ['monthly', 'weekly', 'yearly', 'nightly']

// Slice 1 widened properties_currency_check to exactly these four — the currencies
// actually transacted in North Cyprus. A code with no symbol here renders raw
// ("USD450,000"), which is the bug this map exists to prevent.
const CURRENCIES = { GBP: '£', EUR: '€', USD: '$', TRY: '₺' }
const CURRENCY_CODES = ['GBP', 'EUR', 'USD', 'TRY']

// 'total' deliberately has no suffix. Every other period must have one, or a yearly
// rent renders as a bare number and reads as a sale price.
const PERIOD_SUFFIX_KEY = {
  monthly: 'accomPerMonth',
  weekly:  'accomPerWeek',
  yearly:  'accomPerYear',
  nightly: 'accomPerNight',
}

// ─── formatting ──────────────────────────────────────────────────────────────

function priceDisplay(price, currency, period, lang) {
  if (price == null) return null
  const sym = CURRENCIES[currency] || currency
  const formatted = Number(price).toLocaleString('en-GB', { maximumFractionDigits: 0 })
  const key = PERIOD_SUFFIX_KEY[period]
  return `${sym}${formatted}${key ? t(key, lang) : ''}`
}

// The Fiyat pill: symbol and range ("£500–1500", "£150K–250K", "£1.2M+", "≤ £1500") so the row fills up less
// often (Berke, 23 Dec). Screen readers get the words: currency, minimum, maximum.
// From 10,000 up: K / M (each language's own short form), one decimal at most. A value one decimal
// cannot show exactly stays in full, so the pill never reads differently from what was set.
const RTL_LANGS = ['Arabic', 'Persian']

const GROUP_SEP = { French: '\u202F', Russian: '\u00A0' }
function groupDigits(n, lang, dec) {
  const sep = GROUP_SEP[lang] ?? (dec === ',' ? '.' : ',')
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, sep)
}

function shortPrice(v, lang) {
  const n = Number(v)
  if (!Number.isFinite(n) || n < 10000) return String(v)
  // Millions keep two decimals (£1.25M), thousands one (£125.5K); a value neither can show exactly stays in
  // full, grouped the way the language groups (Turkish 125.550), so a real difference is never rounded away.
  const [div, key, dp] = n >= 1e6 ? [1e6, 'accomNumMillion', 2] : [1e3, 'accomNumThousand', 1]
  const r = Math.round(n / div * 10 ** dp) / 10 ** dp
  const dec = t('accomDecimalSep', lang)
  if (Math.round(r * div) !== n) return Number.isInteger(n) ? groupDigits(n, lang, dec) : String(v)
  const num = String(r).replace('.', dec)
  return t(key, lang).replace('{n}', num)
}

function pricePillText(currency, min, max, lang) {
  const sym = currency ? CURRENCIES[currency] : ''
  const lo = min ? shortPrice(min, lang) : null
  const hi = max ? shortPrice(max, lang) : null
  // Arabic / Persian: right-to-left marks make the whole label one RTL line and pin the dash between the two
  // values, so it reads minimum – maximum with each thousand/million word beside its own number.
  const m = RTL_LANGS.includes(lang) ? '\u200F' : ''
  if (lo && hi) return `${m}${sym}${lo}${m}–${m}${hi}`
  if (lo)       return `${m}${sym}${lo}+`
  if (hi)       return `${m}≤ ${sym}${hi}`
  return `${sym} ${currency}`
}

function pricePillA11y(currency, min, max, lang) {
  const parts = []
  if (min) parts.push(t('accomPriceAtLeast', lang).replace('{n}', min))
  if (max) parts.push(t('accomPriceAtMost', lang).replace('{n}', max))
  if (currency) parts.push(currency)
  return `${t('accomFilterPrice', lang)}: ${parts.join(', ')}`
}

function intentLabel(intent, lang) {
  if (intent === 'rent')       return t('accomRent', lang)
  if (intent === 'sale')       return t('accomSale', lang)
  if (intent === 'short_term') return t('accomShortTerm', lang)
  if (intent === 'all')        return t('accomAll', lang)
  return intent
}

export function IntentBadge({ intent, lang }) {
  if (!REDESIGN) {
    return (
      <View pointerEvents="none" style={[cs.intentBadge,
        intent === 'sale' && cs.intentBadgeSale,
        intent === 'short_term' && cs.intentBadgeShort]}>
        <Text style={cs.intentBadgeText}>{intentLabel(intent, lang)}</Text>
      </View>
    )
  }
  const icon = INTENT_ICON[intent]
  return (
    <View pointerEvents="none" style={cs.intentBadge}>
      {!!icon && <Ionicons name={icon} size={20} color={colors.primaryDark} />}
      <Text style={cs.intentBadgeText} numberOfLines={1}>{intentLabel(intent, lang)}</Text>
    </View>
  )
}

function tabLabel(tab, lang) {
  if (tab === 'dorm') return t('accomDorms', lang)
  if (tab === 'daily_rental') return t('nhTab', lang)
  return t('accomTabProperty', lang)
}

// The title names the tabs in their order ("Yurt · Emlak") — the same key the Home tile shows.
// No subtitle: it only repeated the tabs.
const TITLE_KEY = 'menuAccomTile'

// ─── THE TOP TABS ─────────────────────────────────────────────────────────────
// Equal-width segments on ONE line, so every tab is visible without scrolling in every
// locale; a long label shrinks (minimumFontScale) rather than wrapping or clipping.
// Rendered only when more than one tab is live — a single segment is not a choice.
function TabBar({ tab, tabs, onChange, lang }) {
  return (
    <View style={[cs.tabBar, tabs.length > 2 && cs.tabBarTight]} accessibilityRole="tablist">
      {tabs.map(item => {
        const active = tab === item.id
        return (
          <TouchableOpacity key={item.id} style={[cs.tabSeg, tabs.length > 2 && cs.tabSegTight, active && cs.tabSegActive]}
            onPress={() => onChange(item.id)} activeOpacity={0.85}
            accessibilityRole="tab" accessibilityState={{ selected: active }}>
            <Text style={[cs.tabSegText, active && cs.tabSegTextActive]}
              numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
              {tabLabel(item.id, lang)}
            </Text>
            {/* The promoted marker, moved here from the old Yurtlar chip. Absolutely
                positioned so it never changes the segment's size; state-aware colour for
                the same contrast reason the chip's was (see intentDot below). */}
            {item.promoted && (
              <View pointerEvents="none" style={[cs.intentDot, tabs.length > 2 && cs.tabDotTight, active && cs.intentDotOnActive]} />
            )}
          </TouchableOpacity>
        )
      })}
    </View>
  )
}

function typeLabel(type, lang) {
  const map = {
    apartment:  t('accomTypeApartment', lang), villa: t('accomTypeVilla', lang),
    studio:     t('accomTypeStudio', lang),    house: t('accomTypeHouse', lang),
    land:       t('accomTypeLand', lang),      commercial: t('accomTypeCommercial', lang),
  }
  return map[type] || type
}

function periodLabel(period, lang) {
  const map = {
    monthly: t('accomPropPeriodMonthly', lang), weekly: t('accomPropPeriodWeekly', lang),
    yearly:  t('accomPropPeriodYearly', lang),  nightly: t('accomPropPeriodNightly', lang),
    total:   t('accomPropPeriodTotal', lang),
  }
  return map[period] || period
}

// Districts reuse the canonical 7-region set and its blDistrict* keys, which already
// exist in all 9 locales. Slice 1 widened properties_district_check from 5 to these 7.
const districtLabel = (d, lang) => (REGION_LABEL_KEY[d] ? t(REGION_LABEL_KEY[d], lang) : d)

// "2+1" is how rooms are quoted in TRNC: bedrooms + living rooms. Fall back to a plain
// bed count when living_rooms is unknown rather than inventing a "+0".
function roomsLabel(beds, living, lang) {
  if (beds != null && living != null) return `${beds}+${living}`
  if (beds != null) return `${beds} ${t('accomBeds', lang)}`
  return null
}

// is_primary wins; otherwise lowest sort_order. Slice 2 sets primaries — until then
// every seeded/imported row falls through to the sort_order branch, so both paths
// must work.
// The first CARD_PAGER_MAX images, primary first then by sort_order.
//
// This REPLACES the old primaryImage(), which has been deleted rather than left beside
// it: two functions choosing "the first image" by two sorts is how the card's first frame
// and its counter drift apart. pages[0] is the primary, by construction.
//
// property_images_primary_unique guarantees at most one is_primary per property, and the
// mirror's repair pass guarantees at least one wherever images exist — so the comparator
// below never has to break a tie between two primaries.
function cardImages(images) {
  if (!images || images.length === 0) return []
  return [...images]
    .sort((a, b) => (a.is_primary === b.is_primary
      ? (a.sort_order ?? 0) - (b.sort_order ?? 0)
      : (a.is_primary ? -1 : 1)))
    .slice(0, CARD_PAGER_MAX)
}

// ─── Property card ───────────────────────────────────────────────────────────
// NO agent name, photo or phone anywhere — the product decision is that no
// per-property agent is surfaced. The agency name is the only attribution shown.

function PropertyCard({ item, lang, onPress }) {
  const pages   = cardImages(item.property_images)
  const count   = item.property_images?.length ?? 0
  const [imgIdx, setImgIdx] = useState(0)
  const agency  = item.estate_agencies?.name
  const rooms   = roomsLabel(item.bedrooms, item.living_rooms, lang)
  const place   = [districtLabel(item.district, lang), item.area ? areaName(item.area, item.district) : null]
                    .filter(Boolean).join(' · ')

  return (
    // NOT a TouchableOpacity wrapping everything any more. The whole card used to be one
    // press target; with a pager inside, the press and the pan compete for the same
    // gesture and "usually cancels on movement" is not good enough — a card that opens
    // when you meant to swipe is the failure. So: the image strip owns its own taps (one
    // per page), the body is its own press target, and neither contains the other.
    <View style={cs.card}>
      <View>
        {pages.length > 0 ? (
          <FlatList
            data={pages}
            horizontal
            pagingEnabled
            showsHorizontalScrollIndicator={false}
            // iOS: stops a mostly-vertical drag that begins on the image from being
            // claimed by this list instead of the outer one. Android resolves by dominant
            // axis already.
            directionalLockEnabled
            keyExtractor={i => i.id}
            // Every page is exactly CARD_W, so the list never has to measure.
            getItemLayout={(_, i) => ({ length: CARD_W, offset: CARD_W * i, index: i })}
            // At most ~2 images decoded per card at any moment. With the 5-page cap above,
            // this is what keeps a 28-image listing costing the same as a 6-image one.
            initialNumToRender={1}
            maxToRenderPerBatch={1}
            windowSize={2}
            // removeClippedSubviews is deliberately NOT set here, though it IS on the
            // outer list. With at most 5 items, windowSize={2} already caps what is
            // mounted, so it would buy almost nothing — and it has a history of blanking
            // cells in a paging horizontal list, which would show as an empty photo the
            // user has to swipe past twice. Not worth it for no measurable gain.
            onMomentumScrollEnd={e => setImgIdx(Math.round(e.nativeEvent.contentOffset.x / CARD_W))}
            renderItem={({ item: im }) => (
              <TouchableOpacity activeOpacity={0.92} onPress={onPress}>
                <RemoteImage source={{ uri: im.url }} style={cs.cardImage} resizeMode="cover" />
              </TouchableOpacity>
            )}
          />
        ) : (
          <TouchableOpacity activeOpacity={0.92} onPress={onPress} style={cs.imagePlaceholder}
            accessibilityRole="button" accessibilityLabel={item.title}>
            <Ionicons name="home-outline" size={44} color={REDESIGN ? category.ada.ink : colors.border} />
          </TouchableOpacity>
        )}

        {/* pointerEvents="none" ON EVERY OVERLAY. These sit on top of the pager, and an
            absolutely-positioned View with default pointerEvents swallows the pan that
            starts underneath it — the swipe would simply die wherever a badge happens to
            be. They were inert decoration before because the whole card was one press
            target; they are in the gesture path now. */}
        <IntentBadge intent={item.intent} lang={lang} />

        <View pointerEvents="none" style={cs.priceBadge}>
          <Text style={cs.priceBadgeText}>
            {priceDisplay(item.price, item.currency, item.price_period, lang)}
          </Text>
        </View>

        {/* The detail screen's counter idiom, not dots: the median listing has 8 images
            and the largest has 28, and 28 dots is noise. `count` is the REAL total, not
            pages.length — the pager stops at 5 but the card must still say how many exist,
            because that number is the reason to tap through. */}
        {count > 1 && (
          <View pointerEvents="none" style={cs.imgCount}>
            <Ionicons name="images-outline" size={12} color="#fff" />
            <Text style={cs.imgCountText}>{Math.min(imgIdx + 1, count)} / {count}</Text>
          </View>
        )}
      </View>

      <TouchableOpacity style={cs.cardBody} onPress={onPress} activeOpacity={0.92}>
        {/* 3, not 2 — and it costs nothing on the 86 cards that do not need it, because
            numberOfLines is a MAXIMUM and not a fixed height. Only the two titles that
            actually overflow two lines grow, by one 19pt line each.
            WHY IT WAS NEEDED: Turkish is head-final. English leads with the thing ("Corner
            shop for sale in Alayköy…"); Turkish stacks the modifiers and puts the noun
            LAST, so novest-19307 clamped to "…70 m2 Ofis Alanı v…" and dropped "Satılık
            Köşe Dükkan" — you could not tell what was for sale. A two-line clamp on a
            Turkish title keeps the adjectives and loses the noun, exactly reversed from
            English, and invisible if you only ever test in English. */}
        <Text style={cs.title} numberOfLines={3}>{item.title}</Text>

        {/* Place and agency share a row. Two separate rows cost ~23pt for content that
            reads fine side by side, and the agency is the only attribution shown. */}
        {(!!place || !!agency) && (
          <View style={cs.placeRow}>
            {!!place && <>
              <Ionicons name="location-outline" size={13} color={colors.textSecondary} />
              <Text style={cs.placeText} numberOfLines={1}>{place}</Text>
            </>}
            {!!agency && <Text style={cs.agencyName} numberOfLines={1}>{agency}</Text>}
          </View>
        )}

        {/* Every chip is `!= null`, never truthiness: floor 0 and bedrooms 0 are real
            values that a truthy check would silently drop. */}
        <View style={cs.specsRow}>
          <Text style={cs.propType}>{typeLabel(item.property_type, lang)}</Text>
          {rooms != null && <View style={cs.specChip}><Text style={cs.specText}>{rooms}</Text></View>}
          {item.bathrooms != null && (
            <View style={cs.specChip}><Text style={cs.specText}>{item.bathrooms} {t('accomBaths', lang)}</Text></View>
          )}
          {/* Built area if known; otherwise PLOT area. A land listing has area_sqm NULL
              and plot_sqm set, so without this its spec row renders empty and the one
              figure that matters for land is missing. Keyed on null-ness, not on
              property_type, so a commercial (or any) listing with only a plot figure is
              covered by the same branch. */}
          {item.area_sqm != null ? (
            <View style={cs.specChip}><Text style={cs.specText}>{item.area_sqm} m²</Text></View>
          ) : item.plot_sqm != null ? (
            <View style={cs.specChip}>
              <Text style={cs.specText}>
                {Number(item.plot_sqm).toLocaleString('en-GB')} m² {t('accomPlot', lang)}
              </Text>
            </View>
          ) : null}
          {item.furnished != null && (
            <View style={cs.specChip}>
              <Text style={cs.specText}>{item.furnished ? t('accomFurnished', lang) : t('accomUnfurnished', lang)}</Text>
            </View>
          )}
        </View>
      </TouchableOpacity>
    </View>
  )
}

// ─── DORM PARTNER CARD ───────────────────────────────────────────────────────
//
// Defined at module scope like PropertyCard, not inline in the screen — a component
// declared inside its parent is a new type on every render and remounts its subtree.
//
// TAPPABLE AS OF SLICE 2, and not before: it became a TouchableOpacity in the same commit
// that gave it somewhere to go (DormPartnerScreen). A card styled as a press target that
// does nothing reads as broken rather than as unfinished.
//
// No image, no price. The "From €2490" anchor is held back until Özok says what a dönem
// is — see the priceFrom comment in constants/dorms.js.
//
// THE CARD'S HEIGHT IS ITS CONTENT, with nothing reserved. PartnerLogoStrip returns null
// when no asset is wired (it used to draw an initials monogram — see the note there for
// why that had to go), and returning null takes its margin with it. So today, with every
// Alasia asset still owed, the card is a compact two-line block rather than a full-size
// one with an empty band across the top. Nothing here sets a height, a minHeight or an
// aspect: each absent field simply costs its own rows.
function DormCard({ item, lang, onPress }) {
  const districtName = REGION_LABEL_KEY[item.district] ? t(REGION_LABEL_KEY[item.district], lang) : item.district
  // Area is a proper noun and untranslated (constants/areas.js states the rule); the
  // district is translated. Either half may be absent without leaving a stray separator.
  const place = [item.area, districtName].filter(Boolean).join(' · ')

  return (
    <TouchableOpacity style={[cs.card, cs.dormCard]} onPress={onPress} activeOpacity={0.9}>
      {/* partnerLogo(), never partnerAsset(item.logo) directly. The variant seam is the one
          place the light/dark choice lives, and partnerAssets.js says why: the day a dark
          surface appears is not the day anyone will remember that a partner's mark is pure
          black. This card sits on colors.cardBg so it resolves to 'light' today — the point
          is that a second call site does not bypass the seam. */}
      <PartnerLogoStrip
        source={partnerLogo(item)}
        name={item.name}
        width={DORM_LOGO.width}
        height={DORM_LOGO.height}
        style={{ marginBottom: 10 }}
      />
      <Text style={cs.dormName} numberOfLines={2}>{item.name}</Text>
      {!!place && (
        <View style={cs.dormMetaRow}>
          <Ionicons name="location-outline" size={14} color={colors.textSecondary} />
          <Text style={cs.dormMetaText} numberOfLines={1}>{place}</Text>
        </View>
      )}
    </TouchableOpacity>
  )
}

// ─── Main screen ─────────────────────────────────────────────────────────────

// ─── WHY THE DETAIL IS AN OVERLAY, AND WHY ITS STATE LIVES IN App.js ─────────
//
// The detail used to render INSTEAD of this screen, from its own `else if` branch in
// App.js's content chain. That unmounts the list: scroll position, page number, loaded
// items and every filter were destroyed on open and rebuilt from page 0 on close.
// Rendering it as an overlay INSIDE this screen keeps the FlatList mounted, so all of
// that survives the round trip for free.
//
// The state (`selectedProperty`) deliberately stays in App.js rather than moving in here,
// and that is the part that protects Android back. A child-registered BackHandler looks
// like the obvious move but is racy: RN invokes handlers in REVERSE registration order,
// React runs child effects BEFORE parent effects, and App.js re-registers its handler
// whenever any of its ~35 dependencies change. So a parent re-render while the overlay is
// open silently promotes App's handler above this screen's, and back closes the whole
// module instead of the overlay — which is exactly the EventsScreen defect, reached by a
// different route.
//
// Keeping the state where the back handler already lives removes the race entirely.
// App.js:490 already reads `if (openedProperty) { setOpenedProperty(null); return true }`
// BEFORE its showAccommodation line, so the correct two-step back — detail, then module —
// is preserved by construction rather than by winning a registration race.
export default function AccommodationScreen({
  onAdNavigate, lang, onClose,
  onOpenProperty, selectedProperty, onCloseProperty,
  onOpenDorm, selectedDorm, onCloseDorm,
  onOpenRental, selectedRental, onCloseRental,
  dovecOpen, onOpenDovec, onCloseDovec, dovecBackRef, onRequireAccount,
}) {
  const [items, setItems]           = useState([])
  const [loading, setLoading]       = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [page, setPage]             = useState(0)
  const [done, setDone]             = useState(false)
  const [total, setTotal]           = useState(0)
  // A failed fetch is NOT an empty result. It used to fall through to "no results, widen
  // your filters", with no way to retry. `loadError` = the first page failed (the list is
  // replaced by ErrorState); `moreError` = a later page failed (the footer offers a retry).
  const [loadError, setLoadError]   = useState(false)
  const [moreError, setMoreError]   = useState(false)

  const sw = usePartnerSwitches()
  const live = liveTabs(sw)
  const tabs = accomTabs(live)
  const [openTab, setTab]       = useState(() => accomLandingTab(live))
  // The open tab was switched off while the screen is open: fall back to the landing tab.
  const tab = tabs.some(x => x.id === openTab) ? openTab : accomLandingTab(live)
  // A detail opened before its partner was switched off closes instead of lingering (App.js still holds its state).
  const dormOn = live.dorm === true
  const rentalOn = live.daily_rental === true
  useEffect(() => { if (selectedDorm && !dormOn) onCloseDorm?.() }, [selectedDorm, dormOn])
  useEffect(() => { if (selectedRental && !rentalOn) onCloseRental?.() }, [selectedRental, rentalOn])
  const [intent, setIntent]     = useState(LANDING_INTENT)
  const [district, setDistrict] = useState(null)
  const [area, setArea]         = useState(null)
  const [propType, setPropType] = useState(null)
  const [beds, setBeds]         = useState(null)
  const [priceMin, setPriceMin] = useState('')
  const [priceMax, setPriceMax] = useState('')
  const [currency, setCurrency] = useState(null)
  const [plotMin, setPlotMin]   = useState('')       // sale only
  const [furnished, setFurnished] = useState(null)   // rent only
  const [period, setPeriod]     = useState(null)     // rent only

  const [sheet, setSheet] = useState(null)           // which picker is open
  const [filtersOpen, setFiltersOpen] = useState(false) // the Filtreler sheet: its own flag, since its pickers use `sheet`'s names inside it
  // Döveç projects: the entry card shows only when the module is visible (flag + published, or dev/Preview) AND projects exist.
  // Until published, RLS returns 0 rows to non-admins, so the card stays hidden for them even in Preview.
  const [dovecReady, setDovecReady] = useState(false)
  useEffect(() => {
    if (!DOVEC_PARTNER_LIVE && !DOVEC_PREVIEW) return undefined
    let on = true
    loadDovec().then(d => {
      if (on && dovecShown({ published: d.settings.published === true, preview: DOVEC_PREVIEW }) && d.projects.length > 0) setDovecReady(true)
    }, () => {})
    return () => { on = false }
  }, [])
  // The overlay state lives in App.js (back chain); leaving Konaklama by another route must not leave it open.
  useEffect(() => () => onCloseDovec?.(), [])

  const isSale = intent === 'sale'
  const isRent = intent === 'rent' || intent === 'short_term'
  // The Yurtlar tab is not a properties view at all: no query, no filters, no sort, no
  // pagination. Switching tabs never touches Emlak's intent or filters, so coming back to
  // Emlak finds the list exactly as it was left.
  const isDorm = tab === 'dorm'
  // Günlük Kiralık is config too (constants/dailyRentals.js): its body is NorthHousesTab, and like
  // Yurtlar it never queries `properties`.
  const isRental = tab === 'daily_rental'
  // Bottom inset for the Emlak/Yurtlar list: the SafeAreaView pads only the top (edge-to-edge).
  const insets = useSafeAreaInsets()
  // At large text the four currency chips go two per row, so none is left alone on a full-width row.
  const largeText = useWindowDimensions().fontScale > 1.3

  // 'all' mixes intents, currencies and rent periods, so a price sort there is
  // meaningless. Offer it only on a single-intent tab.
  const sortOpts = intent === 'all' ? ['updated'] : ['price_asc', 'price_desc', 'updated']
  const [sort, setSort] = useState('price_asc')
  const effectiveSort = sortOpts.includes(sort) ? sort : 'updated'

  const buildQuery = useCallback(() => {
    // THE C2 FIX. The agency is embedded DIRECTLY via properties.agency_id. It used to
    // hang off estate_agents(...), and a partner listing has agent_id NULL — so that
    // embed returned null and the agency name, the one attribution the product requires,
    // never rendered on a single feed row.
    let q = supabase
      .from('properties')
      .select(
        // contact_name / contact_phone / contact_whatsapp ARE NOT OPTIONAL HERE.
        // PropertyDetailScreen takes `property` as a prop and never re-queries, so this
        // embed is the ONLY source of the contact bar's data. They were missing for the
        // whole of Slice 3 and nobody noticed, because the columns were NULL the entire
        // time — the empty state was built, shipped and verified on device, and the
        // populated state had never once run. See the note in the slice-2 log.
        // agencies_select_public already exposes these to anon for an active agency;
        // Slice 1 signed that widening off knowingly. Three short strings per page.
        '*, estate_agencies(id, name, logo_url, contact_name, contact_phone, contact_whatsapp), property_images(id, url, sort_order, is_primary)',
        { count: 'exact' },
      )
      .eq('status', 'active')

    if (intent !== 'all') q = q.eq('intent', intent)
    if (district)         q = q.eq('district', district)
    if (area)             q = q.eq('area', area)
    if (propType)         q = q.eq('property_type', propType)
    if (beds != null)     q = beds >= 4 ? q.gte('bedrooms', 4) : q.eq('bedrooms', beds)
    if (currency)         q = q.eq('currency', currency)
    if (priceMin !== '')  q = q.gte('price', Number(priceMin))
    if (priceMax !== '')  q = q.lte('price', Number(priceMax))
    if (isSale && plotMin !== '') q = q.gte('plot_sqm', Number(plotMin))
    if (isRent && furnished != null) q = q.eq('furnished', furnished)
    if (isRent && period)            q = q.eq('price_period', period)

    // id is the tiebreaker on every sort: without it, rows sharing a price can shuffle
    // between pages and pagination duplicates or drops them.
    if (effectiveSort === 'price_asc')  q = q.order('price', { ascending: true }).order('id', { ascending: true })
    if (effectiveSort === 'price_desc') q = q.order('price', { ascending: false }).order('id', { ascending: true })
    if (effectiveSort === 'updated')    q = q.order('updated_at', { ascending: false, nullsFirst: false }).order('id', { ascending: true })
    return q
  }, [intent, district, area, propType, beds, currency, priceMin, priceMax,
      plotMin, furnished, period, effectiveSort, isSale, isRent])

  // Counts entries to Yurtlar. An Emlak answer asked for before the latest one is dropped: it would replace the partner list.
  const dormVisits = useRef(0)
  const load = useCallback(async (pageNum = 0) => {
    // ─── THE DORM SEGMENT NEVER TOUCHES SUPABASE ──────────────────────────────
    // Partners are config, so there is no fetch, no error path and no second page. This
    // returning BEFORE buildQuery() is also what guarantees a pseudo-intent can never
    // reach .eq('intent', 'dorm') against a CHECK constraint that has never heard of it —
    // the guarantee is structural rather than a filter somebody has to remember.
    // `done` is set so onEndReached cannot start a page that does not exist.
    if (isRental) {
      setLoading(false); setLoadingMore(false); setLoadError(false); setMoreError(false); setDone(true)
      return
    }
    if (isDorm) {
      dormVisits.current += 1
      setItems(DORM_PARTNERS)
      setTotal(DORM_PARTNERS.length)
      setDone(true)
      setLoading(false)
      setLoadingMore(false)
      setLoadError(false)
      setMoreError(false)
      return
    }
    if (pageNum === 0) { setLoading(true); setLoadError(false) } else setLoadingMore(true)
    setMoreError(false)
    const from = pageNum * PAGE
    const visit = dormVisits.current
    const { data, count, error } = await buildQuery().range(from, from + PAGE - 1)
    if (visit !== dormVisits.current) return
    if (!error && data) {
      setItems(prev => (pageNum === 0 ? data : [...prev, ...data]))
      setTotal(count ?? 0)
      if (data.length < PAGE) setDone(true)
    } else if (pageNum === 0) {
      setItems([])
      setLoadError(true)
    } else {
      setMoreError(true)
    }
    if (pageNum === 0) setLoading(false); else setLoadingMore(false)
  }, [buildQuery, isDorm, isRental])

  // Any filter or sort change resets to page 0 and fetches ONE page — not the whole
  // table, which is what this screen used to do on every keystroke.
  useEffect(() => { setPage(0); setDone(false); load(0) }, [load])

  function loadMore() {
    if (loadingMore || done || loading || moreError) return
    const next = page + 1
    setPage(next)
    load(next)
  }

  // Leaving an intent clears the filters that no longer apply, so a stale rent filter
  // cannot silently narrow a sale list.
  function changeIntent(next) {
    setIntent(next)
    if (next !== 'sale') setPlotMin('')
    if (next === 'sale' || next === 'all') { setFurnished(null); setPeriod(null) }
    if (next === 'all' && sort !== 'updated') setSort('updated')
    if (next !== 'all' && sort === 'updated') setSort('price_asc')
  }

  function clearAll() {
    setDistrict(null); setArea(null); setPropType(null); setBeds(null)
    setPriceMin(''); setPriceMax(''); setCurrency(null)
    setPlotMin(''); setFurnished(null); setPeriod(null)
    setSort(intent === 'all' ? 'updated' : 'price_asc')
  }

  // `furnished` can legitimately be false, so this counts on presence, not truthiness —
  // the same trap as floor 0 on the card.
  const activeCount = [
    district, area, propType, beds, currency,
    (priceMin || priceMax) || null, plotMin || null, furnished, period,
  ].filter(v => v !== null && v !== undefined && v !== '').length

  // What the Filtreler pill counts: only what lives in its sheet, read from the APPLIED state (never a draft),
  // and only what applies to this segment. changeIntent already clears plot / furnished / period on a switch,
  // so the count follows the segment by itself. The default sort is not a filter; a changed one is.
  const sortDefault = intent === 'all' ? 'updated' : 'price_asc'
  const sortChanged = effectiveSort !== sortDefault
  const sheetCount = [area, propType, beds, isSale ? (plotMin || null) : null, isRent ? furnished : null, isRent ? period : null]
    .filter(v => v !== null && v !== undefined && v !== '').length + (sortChanged ? 1 : 0)
  function applySheet(d) {
    if (d.district !== district) setDistrict(d.district)
    setArea(d.area); setPropType(d.propType); setBeds(d.beds)
    if (isSale) setPlotMin(d.plotMin)
    if (isRent) { setFurnished(d.furnished); setPeriod(d.period) }
    setSort(d.sort)
    setFiltersOpen(false)
  }


  function sortLabel(s) {
    if (s === 'price_asc')  return t('accomSortPriceLow', lang)
    if (s === 'price_desc') return t('accomSortPriceHigh', lang)
    return t('accomSortUpdated', lang)
  }

  return (
    <Root>
    <SafeAreaView style={cs.safe} edges={['top']}>
      {REDESIGN ? (
        <RScreenHeader onBack={onClose} title={t(TITLE_KEY, lang)} lang={lang} adaHeading />
      ) : (
        <>
          <PageBackground topic="accommodation" />
          <ScreenHeader onBack={onClose} title={t(TITLE_KEY, lang)} lang={lang} />
        </>
      )}

      {tabs.length > 1 && <TabBar tab={tab} tabs={tabs} onChange={setTab} lang={lang} />}

      {/* ─── EMLAK'S INTENT CHIPS: A WRAPPING ROW, NOT A HORIZONTAL SCROLL ─────
          Four chips did not fit on one line in ar/ru/el/fr, and a horizontal ScrollView
          hid the last chip in the GAP between chips (measured 0% visible in seven of nine
          locales when Yurtlar was a fifth chip). Wrapping shows every chip in every locale.
          Only on the Emlak tab: nothing on Yurtlar is a `properties` intent.

          flexShrink:0 — a fixed-height row above a scrolling list gets vertically
          compressed once the list overflows, cropping its text top and bottom. */}
      {tab === 'property' && (
      <View style={cs.intentBar}>
        {SEGMENTS.map(seg => (
          <TouchableOpacity key={seg.id} style={[cs.intentTab, intent === seg.id && cs.intentTabActive]}
            onPress={() => changeIntent(seg.id)}>
            <Text style={[cs.intentTabText, intent === seg.id && cs.intentTabTextActive]}>
              {intentLabel(seg.id, lang)}
            </Text>
          </TouchableOpacity>
        ))}
      </View>
      )}

      {/* HIDDEN ENTIRELY ON YURTLAR, not disabled. Every pill here filters or sorts a
          `properties` query the Yurtlar tab does not run — district, bedrooms, m², price
          period. A greyed-out bar reads as broken (the same reasoning the area pill's own
          comment gives for never being disabled), and sorting one partner is not a
          feature. */}
      {tab === 'property' && (
      <PillRow>
        <FilterDropdown label={t('accomFilterDistrict', lang)} lang={lang}
          options={REGIONS.map(d => ({ value: d, label: districtLabel(d, lang) }))}
          value={district}
          onChange={v => { if (v !== district) { setDistrict(v); setArea(null) } }} />
        <FilterPill
          label={t('accomFilterPrice', lang)}
          text={(priceMin || priceMax || currency) ? pricePillText(currency, priceMin, priceMax, lang) : t('accomFilterPrice', lang)}
          a11yLabel={(priceMin || priceMax || currency) ? pricePillA11y(currency, priceMin, priceMax, lang) : undefined}
          active={!!(priceMin || priceMax || currency)} onPress={() => setSheet('price')} />
        {/* Feel pass audit fix (Berke, 22 Dec): Bölge, Tür, Yatak odası, Min. arsa, Eşyalı, Kira dönemi and Sırala
            live in one sheet. The count is what keeps a hidden filter from being forgotten. */}
        <FiltersPill lang={lang} count={sheetCount} onPress={() => setFiltersOpen(true)} />
        {(activeCount > 0 || sortChanged) && (
          <TouchableOpacity style={cs.clearIcon} onPress={clearAll}
            hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
            accessibilityRole="button" accessibilityLabel={t('accomClear', lang)}>
            <Feather name="x" size={18} color={REDESIGN ? colors.textSecondary : colors.danger} />
          </TouchableOpacity>
        )}
      </PillRow>
      )}

      {/* The pane FILLS its container (absoluteFill), so its size never depends on how the
          column shares space with the header and tabs. */}
      <View style={cs.panes}>
      <View style={StyleSheet.absoluteFill}>
      {isRental ? (
        <NorthHousesTab lang={lang} onOpenApartment={onOpenRental} bottomPad={listBottomPad(insets)} />
      ) : loading ? (
        REDESIGN
          ? <View style={cs.listContent}>{[0, 1, 2].map(i => <CardSkeleton key={i} height={280} style={{ marginBottom: 12 }} />)}</View>
          : <ActivityIndicator style={{ marginTop: 60 }} size="large" color={colors.primary} />
      ) : loadError ? (
        <ErrorState lang={lang} onRetry={() => load(0)} style={{ marginTop: 40 }} />
      ) : (
        <FlatList
          data={items}
          keyExtractor={i => i.id}
          contentContainerStyle={[cs.listContent, { paddingBottom: listBottomPad(insets) }]}
          ListHeaderComponent={
            // list_top — a HEADER, so it scrolls away. Mounting it above the FlatList
            // would make it sticky, and a permanently visible ad is a different product.
            // GATED ON A NON-EMPTY LIST: an ad above "no results" is worse than no ad,
            // and this list's filters intersect to zero routinely.
            <>
              {dovecReady && !isDorm && (intent === 'sale' || intent === 'all') && <DovecEntryCard lang={lang} onPress={onOpenDovec} />}
              {items.length > 0 ? <AccommodationListTopSlot lang={lang} onNavigate={onAdNavigate} /> : null}
            </>
          }
          showsVerticalScrollIndicator={false}
          onEndReached={loadMore}
          onEndReachedThreshold={0.3}
          // ─── WINDOWING, SET EXPLICITLY ──────────────────────────────────────
          // This list ran on defaults: windowSize 21, initialNumToRender 10, no
          // removeClippedSubviews. At ~2.1 cards per screen that retains roughly 45
          // cards — loose already at one image each, and untenable once each card can
          // hold a pager.
          //
          // windowSize 5 -> ~11 cards retained. With the inner pager capped at 5 pages
          // and windowed to ~2 decoded, that is ~22 images in play against ~45 before.
          // The pager makes the list cheaper than it was, not dearer, which is the only
          // reason it is safe to add one.
          //
          // No getItemLayout: card height varies (282-320pt, and now a little more where
          // a Turkish title takes a third line), so any fixed estimate would be wrong and
          // wrong scroll offsets are worse than unmeasured ones.
          windowSize={5}
          initialNumToRender={4}
          maxToRenderPerBatch={4}
          removeClippedSubviews
          ListEmptyComponent={
            // NOTHING ON YURTLAR, by instruction: no empty-state text and no placeholder
            // rows. The property empty state is "no results, try widening your filters",
            // which is the wrong sentence entirely for a curated partner list — there are
            // no filters to widen, and the honest reading of an empty one is that ADA has
            // not signed a dorm yet. It is also unreachable today (DORM_PARTNERS holds
            // one entry and the list is not a query), so this is what the list does at
            // N=0, not something a user can currently see.
            isDorm ? null : REDESIGN ? (
              <EmptyState icon="home-outline" category="ada"
                title={t('accomNoResults', lang)} message={t('accomNoResultsSub', lang)} style={{ marginTop: 28 }} />
            ) : (
              <View style={cs.emptyWrap}>
                <View style={cs.emptyCard}>
                  <Ionicons name="home-outline" size={44} color={colors.border} style={{ marginBottom: 10 }} />
                  <Text style={cs.emptyTitle}>{t('accomNoResults', lang)}</Text>
                  <Text style={cs.emptySub}>{t('accomNoResultsSub', lang)}</Text>
                </View>
              </View>
            )
          }
          ListFooterComponent={
            loadingMore
              ? <ActivityIndicator style={{ marginVertical: 20 }} color={colors.primary} />
              : moreError
                ? <ErrorState lang={lang} compact onRetry={() => load(page)} style={{ marginVertical: 16 }} />
              : items.length > 0
                ? <>
                    {/* list_bottom. LOW-VALUE INVENTORY BY CONSTRUCTION: this list
                        paginates, so the footer is only reached after every page has
                        loaded. Shipped, but do not price it like list_top. */}
                    <AccommodationListBottomSlot lang={lang} onNavigate={onAdNavigate} />
                    <View style={{ height: 24 }} />
                  </>
                : <View style={{ height: 24 }} />
          }
          renderItem={({ item, index }) => (
            // list_inline — ONCE, after the 8th card, never repeated however far the user
            // paginates. `index === 7` is a point, not a modulus: an every-Nth rule would
            // turn a directory into an ad feed. Below 8 results it never renders, which is
            // correct on a heavily filtered list.
            <>
              {/* Only the CARD branches. The inline slot's rule is shared deliberately,
                  so "banners render on partner showcases exactly as anywhere else in the
                  module" stays true by construction rather than by being re-implemented.
                  At today's N=1 it never fires; it starts working at the ninth partner
                  without anyone remembering to wire it. */}
              {isDorm
                ? <DormCard item={item} lang={lang} onPress={() => onOpenDorm(item)} />
                : <PropertyCard item={item} lang={lang} onPress={() => onOpenProperty(item)} />}
              {index === 7 && <AccommodationListInlineSlot lang={lang} onNavigate={onAdNavigate} />}
            </>
          )}
        />
      )}
      </View>
      </View>

      {/* Price range + currency. Currency matters here beyond filtering: a price sort
          across currencies is not a comparison, so narrowing to one makes it real. */}
      <Modal visible={sheet === 'price'} transparent animationType="slide" onRequestClose={() => setSheet(null)}>
        <KeyboardAwareForm>
        <Pressable style={cs.overlay} onPress={() => setSheet(null)}>
          <Pressable style={[cs.sheet, cs.priceSheet, { paddingBottom: space[16] + insets.bottom }]}>
            {/* Scrolls at large text sizes so Uygula always stays reachable above the system bar. */}
            <ScrollView bounces={false} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            <Text style={[cs.sheetTitle, REDESIGN && headingFace(lang)]}>{t('accomFilterPriceRange', lang)}</Text>
            <View style={cs.currencyChips}>
              {CURRENCY_CODES.map(c => (
                <TouchableOpacity key={c}
                  style={[cs.currencyChip, largeText && cs.currencyChipHalf, currency === c && cs.currencyChipActive]}
                  onPress={() => setCurrency(currency === c ? null : c)}>
                  <Text numberOfLines={1} style={[cs.currencyChipText, currency === c && cs.currencyChipTextActive]}>
                    {CURRENCIES[c]} {c}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
            <View style={cs.priceRow}>
              <TextInput style={[cs.input, { flex: 1 }]} placeholder={t('accomMin', lang)}
                placeholderTextColor={colors.textSecondary} keyboardType="numeric"
                value={priceMin} onChangeText={setPriceMin} />
              <Text style={cs.priceDash}>–</Text>
              <TextInput style={[cs.input, { flex: 1 }]} placeholder={t('accomMax', lang)}
                placeholderTextColor={colors.textSecondary} keyboardType="numeric"
                value={priceMax} onChangeText={setPriceMax} />
            </View>
            <TouchableOpacity style={cs.applyBtn} onPress={() => setSheet(null)}>
              <Text style={cs.applyBtnText}>{t('accomApply', lang)}</Text>
            </TouchableOpacity>
            </ScrollView>
          </Pressable>
        </Pressable>
        </KeyboardAwareForm>
      </Modal>

      {/* Above everything, and the list beneath it is never unmounted. Both overlays take
          their open state from App.js rather than from local state, so Android hardware
          back closes the OVERLAY and not the whole module — App.js's back chain checks
          openedDorm/openedProperty before showAccommodation, which makes the two-step back
          correct by construction rather than by winning a registration race. */}
      {selectedDorm && dormOn && (
        <View style={cs.detailOverlay}>
          <OffPhoto>
            <DormPartnerScreen partner={selectedDorm} lang={lang} region={null}
              onBack={onCloseDorm} onAdNavigate={onAdNavigate} />
          </OffPhoto>
        </View>
      )}

      {selectedRental && rentalOn && (
        <View style={cs.detailOverlay}>
          <OffPhoto>
            <NorthHousesApartmentScreen apartment={selectedRental} lang={lang} onBack={onCloseRental} />
          </OffPhoto>
        </View>
      )}

      {dovecOpen === true && (
        <View style={cs.detailOverlay}>
          <OffPhoto>
            <DovecProjectsScreen lang={lang} onClose={onCloseDovec} onRequireAccount={onRequireAccount} backRef={dovecBackRef} />
          </OffPhoto>
        </View>
      )}

      {selectedProperty && (
        <View style={cs.detailOverlay}>
          <OffPhoto>
            <PropertyDetailScreen property={selectedProperty} lang={lang} onBack={onCloseProperty} onAdNavigate={onAdNavigate} />
          </OffPhoto>
        </View>
      )}


      <EmlakFiltersSheet visible={filtersOpen && tab === 'property'} onClose={() => setFiltersOpen(false)} onApply={applySheet}
        lang={lang} isSale={isSale} isRent={isRent}
        applied={{ district, area, propType, beds, plotMin, furnished, period, sort: effectiveSort }}
        sortOpts={sortOpts} sortLabel={sortLabel} sortDefault={sortDefault} />
    </SafeAreaView>
    </Root>
  )
}

// Redesign: Konaklama's photo full-screen behind the module (option B, ModuleScreen).
function Root({ children }) {
  if (REDESIGN) return <ModuleScreen topic="accommodation">{children}</ModuleScreen>
  return <View style={{ flex: 1 }}>{children}</View>
}

// The detail overlays are opaque full screens of their own, not content on the photo: they
// leave the on-photo context so their kit headers and cards keep their normal colours.
function OffPhoto({ children }) {
  return <OnPhotoContext.Provider value={false}>{children}</OnPhotoContext.Provider>
}

// A wrapping row, not a horizontal scroll: with three filters left nothing may hide off the edge, and at large text
// or in a long language the last pill drops to a second line instead. flexShrink:0 as every fixed row above the list.
// When the row wraps to a second line (or back), its height eases over motion.fast so the list
// below slides instead of jumping (Berke, 23 Dec). Reduce motion: the height changes at once.
function PillRow({ children }) {
  const reduce = useReduceMotion()
  const height = useRef(new Animated.Value(0)).current
  const last = useRef(null)
  const [measured, setMeasured] = useState(false)
  function onLayout(e) {
    const h = e.nativeEvent.layout.height
    if (last.current === h) return
    const first = last.current === null
    last.current = h
    height.stopAnimation()
    if (first || reduce) { height.setValue(h); if (first) setMeasured(true); return }
    Animated.timing(height, { toValue: h, duration: motion.fast, easing: Easing.out(Easing.quad), useNativeDriver: false }).start()
  }
  return (
    <Animated.View style={[filterRow.clip, measured && { height }]}>
      <View style={filterRow.row} onLayout={onLayout}>{children}</View>
    </Animated.View>
  )
}

const filterRow = StyleSheet.create({
  clip: { overflow: 'hidden', flexShrink: 0 },
  row:  { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-start', gap: 8,
          paddingHorizontal: 16, paddingVertical: 8, flexShrink: 0 },
})

function FiltersPill({ lang, count, onPress }) {
  const on = count > 0
  const text = on ? `${t('accomFilters', lang)} (${count})` : t('accomFilters', lang)
  return (
    <TouchableOpacity style={[fp.pill, on && fp.pillOn]} onPress={onPress} activeOpacity={0.8}
      hitSlop={{ top: 3, bottom: 3 }} accessibilityRole="button" accessibilityLabel={text}>
      <Feather name="sliders" size={14} color={on ? colors.primary : colors.textSecondary} />
      <Text style={[fp.text, on && fp.textOn]} numberOfLines={1}>{text}</Text>
    </TouchableOpacity>
  )
}

// The same pill as FilterDropdown's, with a sliders icon in place of the chevron.
const fp = StyleSheet.create({
  pill:   { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 20,
            borderWidth: 1.5, borderColor: colors.border, backgroundColor: colors.cardBg },
  pillOn: { borderColor: colors.primary, backgroundColor: colors.primaryLight },
  text:   { fontSize: 13, fontFamily: 'Inter_600SemiBold', color: colors.textPrimary },
  textOn: { color: colors.primary },
})

// The Filtreler sheet. It edits a DRAFT seeded from the applied filters each time it opens, and only Uygula hands
// it back: X, back and a tap outside drop the draft, so the next open shows what is really active. Temizle empties
// the draft (İlçe and Fiyat stay; they live in the row) and still waits for Uygula. Bölge keeps today's chain:
// with no İlçe it asks for İlçe first, and that İlçe is part of the draft too, so an abandoned sheet changes nothing.
function EmlakFiltersSheet({ visible, onClose, onApply, lang, isSale, isRent, applied, sortOpts, sortLabel, sortDefault }) {
  const [d, setD] = useState(applied)
  const [pick, setPick] = useState(null)          // 'district' | 'area': the list open over the sheet
  const [chain, setChain] = useState(false)       // came from Bölge with no İlçe
  useEffect(() => { if (visible) { setD(applied); setPick(null); setChain(false) } }, [visible])
  const set = (k, v) => setD(x => ({ ...x, [k]: v }))
  const toggle = (k, v) => setD(x => ({ ...x, [k]: x[k] === v ? null : v }))
  const areaChoices = d.district ? areaOptions(d.district) : []
  const clear = () => setD(x => ({ ...x, area: null, propType: null, beds: null, plotMin: '', furnished: null, period: null, sort: sortDefault }))

  return (
    <BottomSheet visible={visible} onClose={onClose} title={t('accomFilters', lang)} lang={lang} liftForKeyboard adaHeading>
      {/* liftForKeyboard is Android-only; on iOS the scroll view insets itself above the keyboard so Min. arsa can be
          scrolled into view, and a drag puts the keyboard away to reach Uygula. */}
      <ScrollView style={fs.scroll} contentContainerStyle={fs.content} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}
        automaticallyAdjustKeyboardInsets keyboardDismissMode="on-drag">
        <Text style={fs.label}>{t('accomFilterArea', lang)}</Text>
        <TouchableOpacity style={[fs.field, d.area && fs.fieldOn]} activeOpacity={0.8} accessibilityRole="button"
          accessibilityLabel={`${t('accomFilterArea', lang)}: ${d.area ? areaName(d.area, d.district) : t('filterAll', lang)}`}
          onPress={() => { if (d.district) setPick('area'); else { setChain(true); setPick('district') } }}>
          <Text style={[fs.fieldText, d.area && fs.fieldTextOn]} numberOfLines={1}>
            {d.area ? areaName(d.area, d.district) : t('filterAll', lang)}
          </Text>
          <Feather name="chevron-right" size={18} color={d.area ? colors.primary : colors.textSecondary} />
        </TouchableOpacity>
        <FilterDropdown label={t('accomFilterDistrict', lang)} lang={lang} style={fs.hidden}
          options={REGIONS.map(x => ({ value: x, label: districtLabel(x, lang) }))}
          value={d.district}
          onChange={v => {
            if (v !== d.district) setD(x => ({ ...x, district: v, area: null }))
            // iOS cannot present the area list while the İlçe list is still dismissing (FilterDropdown's note), and here both
            // sit inside the sheet's own Modal: wait for the slide-out there.
            if (chain && v) { if (Platform.OS === 'ios') setTimeout(() => setPick('area'), 450); else setPick('area') }
          }}
          open={pick === 'district'}
          onOpenChange={o => { if (!o) { setChain(false); setPick(cur => (cur === 'district' ? null : cur)) } }} />
        <FilterDropdown label={t('accomFilterArea', lang)} lang={lang} style={fs.hidden}
          options={areaChoices.map(a => ({ value: a.value, label: areaName(a.value, d.district) }))}
          value={d.area} onChange={v => set('area', v)}
          open={pick === 'area'}
          onOpenChange={o => { if (!o) setPick(cur => (cur === 'area' ? null : cur)) }} />

        <Text style={fs.label}>{t('accomFilterType', lang)}</Text>
        <View style={fs.chips}>
          {PROP_TYPES.map(tp => <Chip key={tp} text={typeLabel(tp, lang)} on={d.propType === tp} onPress={() => toggle('propType', tp)} />)}
        </View>

        <Text style={fs.label}>{t('accomFilterBeds', lang)}</Text>
        <View style={fs.chips}>
          {BED_OPTS.map(n => <Chip key={n} text={n >= 4 ? '4+' : String(n)} on={d.beds === n} onPress={() => toggle('beds', n)} />)}
        </View>

        {isSale && (
          <>
            <Text style={fs.label}>{t('accomFilterPlotMin', lang)}</Text>
            <TextInput style={[fs.input, !!d.plotMin && fs.fieldOn]} placeholder={t('accomMin', lang)}
              placeholderTextColor={colors.textSecondary} keyboardType="numeric"
              value={d.plotMin} onChangeText={v => set('plotMin', v)} accessibilityLabel={t('accomFilterPlotMin', lang)} />
          </>
        )}
        {isRent && (
          <>
            <Text style={fs.label}>{t('accomFilterFurnished', lang)}</Text>
            <View style={fs.chips}>
              <Chip text={t('accomFurnished', lang)} on={d.furnished === true} onPress={() => toggle('furnished', true)} />
              <Chip text={t('accomUnfurnished', lang)} on={d.furnished === false} onPress={() => toggle('furnished', false)} />
            </View>
            <Text style={fs.label}>{t('accomFilterPeriod', lang)}</Text>
            <View style={fs.chips}>
              {PERIODS.map(pd => <Chip key={pd} text={periodLabel(pd, lang)} on={d.period === pd} onPress={() => toggle('period', pd)} />)}
            </View>
          </>
        )}

        {/* Tümü has one sort only: a one-option choice is not shown. */}
        {sortOpts.length > 1 && (
          <>
            <Text style={fs.label}>{t('accomFilterSort', lang)}</Text>
            <View style={fs.chips}>
              {sortOpts.map(o => <Chip key={o} text={sortLabel(o)} on={d.sort === o} onPress={() => set('sort', o)} />)}
            </View>
          </>
        )}
      </ScrollView>
      <View style={fs.footer}>
        <TouchableOpacity style={[fs.btn, fs.btnQuiet]} onPress={clear} activeOpacity={0.8} accessibilityRole="button">
          <Text style={fs.btnQuietText}>{t('accomClear', lang)}</Text>
        </TouchableOpacity>
        <TouchableOpacity style={[fs.btn, fs.btnMain]} onPress={() => onApply(d)} activeOpacity={0.85} accessibilityRole="button">
          <Text style={fs.btnMainText}>{t('accomApply', lang)}</Text>
        </TouchableOpacity>
      </View>
    </BottomSheet>
  )
}

function Chip({ text, on, onPress }) {
  return (
    <TouchableOpacity style={[fs.chip, on && fs.chipOn]} onPress={onPress} activeOpacity={0.8}
      accessibilityRole="button" accessibilityState={{ selected: on }}>
      <Text style={[fs.chipText, on && fs.chipTextOn]}>{text}</Text>
    </TouchableOpacity>
  )
}

const fs = StyleSheet.create({
  scroll:       { flexShrink: 1 },
  content:      { paddingBottom: 8 },
  hidden:       { display: 'none' },
  label:        { ...type.body, fontFamily: 'Inter_600SemiBold', color: colors.textPrimary, marginTop: space[16], marginBottom: space[8] },
  chips:        { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip:         { minHeight: TAP, justifyContent: 'center', paddingHorizontal: 16, borderRadius: radii.pill,
                  borderWidth: 1.5, borderColor: colors.border, backgroundColor: colors.cardBg },
  chipOn:       { borderColor: colors.primary, backgroundColor: colors.primaryLight },
  chipText:     { ...type.small, fontFamily: 'Inter_500Medium', color: colors.textPrimary },
  chipTextOn:   { fontFamily: 'Inter_700Bold', color: colors.primary },
  field:        { minHeight: TAP + 4, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14,
                  borderRadius: radii.md, borderWidth: 1.5, borderColor: colors.border, backgroundColor: colors.cardBg },
  fieldOn:      { borderColor: colors.primary, backgroundColor: colors.primaryLight },
  fieldText:    { flex: 1, ...type.body, color: colors.textPrimary },
  fieldTextOn:  { fontFamily: 'Inter_600SemiBold', color: colors.primary },
  input:        { minHeight: TAP + 4, borderWidth: 1.5, borderColor: colors.border, borderRadius: radii.md, paddingHorizontal: 14,
                  ...type.body, color: colors.textPrimary, backgroundColor: colors.cardBg },
  // Side by side while both labels fit; when they do not (2x text, Greek: "Καθαρισμός" / "Εφαρμογή" were cut, test
  // phone 23 Dec) each takes its content width as its basis, the row wraps and both go full width. Never truncated.
  footer:       { flexDirection: 'row', flexWrap: 'wrap', gap: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: colors.border },
  btn:          { flexGrow: 1, flexBasis: 'auto', minWidth: '40%', minHeight: 48, borderRadius: radii.pill, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
  btnQuiet:     { backgroundColor: 'transparent', borderWidth: 1.5, borderColor: colors.border },
  btnQuietText: { ...type.body, fontFamily: 'Inter_600SemiBold', color: colors.textSecondary },
  btnMain:      { backgroundColor: colors.primary },
  btnMainText:  { ...type.body, fontFamily: 'Inter_700Bold', color: colors.onPrimary || '#fff' },
})

const legacyCs = StyleSheet.create({
  safe:                { flex: 1, backgroundColor: colors.bg },
  // elevation as well as zIndex: on Android a card's own elevation (shadow, 3) can draw ABOVE
  // a sibling that has only zIndex — Events carries elevation for this reason (slice 3).
  detailOverlay:       { ...StyleSheet.absoluteFillObject, backgroundColor: colors.bg, zIndex: 20, elevation: 20 },

  // ONE style now, not a style + contentContainerStyle pair: this is a plain wrapping View
  // rather than a ScrollView, so there is no inner content container to configure.
  // `gap` supplies BOTH the column gap between chips and the row gap between wrapped
  // lines, which is why one wrapped line costs 32.9pt (chip) + 8pt (gap) = 40.9pt.
  // flexShrink:0 is load-bearing and more so than before — see the comment at the markup.
  intentBar:           { flexDirection: 'row', flexWrap: 'wrap', flexGrow: 0, flexShrink: 0,
                         paddingHorizontal: 16, gap: 8, paddingBottom: space[12] },
  intentTab:           { paddingHorizontal: 16, paddingVertical: 8, borderRadius: 20, backgroundColor: colors.cardBg },
  intentTabActive:     { backgroundColor: colors.primary },
  intentTabText:       { fontSize: 14, fontFamily: 'Inter_400Regular', color: colors.textSecondary },
  intentTabTextActive: { fontFamily: 'Inter_700Bold', color: '#fff' },
  // Top tabs. Unselected segments sit on cardBg and the selected one on primary — the
  // same two backgrounds the intent chips use, so intentDot's two measured colours hold.
  tabBar:              { flexDirection: 'row', flexGrow: 0, flexShrink: 0, marginHorizontal: 16, marginBottom: 10,
                         padding: 3, borderRadius: 14, backgroundColor: colors.cardBg, borderWidth: 1, borderColor: colors.border },
  tabSeg:              { flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 9, paddingHorizontal: 12, borderRadius: 11 },
  tabSegActive:        { backgroundColor: colors.primary },
  // Three tabs (Günlük Kiralık live): each segment is a third wide, so the label gets the padding back.
  tabSegTight:         { paddingHorizontal: 4 },
  // With three segments they touch, and Yurtlar's dot (right: 7) sat against the next tab's
  // active pill. A gap between segments and the dot pulled inward; two-tab layout untouched.
  tabBarTight:         { gap: 4 },
  tabDotTight:         { right: 12 },
  tabSegText:          { fontSize: 14, fontFamily: 'Inter_500Medium', color: colors.textSecondary },
  tabSegTextActive:    { fontFamily: 'Inter_700Bold', color: '#fff' },
  // The promoted marker. `position: 'absolute'` is the requirement, not the styling
  // choice: it takes the dot out of the chip's layout so the chip measures exactly as it
  // did before, which is what "same shape and size as the other chips" means. RN views
  // are position:'relative' by default, so this anchors to the chip with no other change.
  // 7px, not 6: at 6 the dot reads as a rendering artefact rather than a mark. Still well
  // inside the chip's 8pt horizontal / 8pt vertical padding, so it cannot touch the label.
  intentDot:           { position: 'absolute', top: 6, right: 7, width: 7, height: 7, borderRadius: 3.5, backgroundColor: colors.tintLifestyleFg },
  intentDotOnActive:   { backgroundColor: '#FFFFFF' },

  pillBar:             { flexGrow: 0, flexShrink: 0 },
  panes:               { flex: 1 },
  hidden:              { display: 'none' },
  pillBarContent:      { paddingHorizontal: 16, gap: 8, paddingBottom: 12 },
  clearIcon:           { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.dangerLight },

  listContent:         { paddingHorizontal: 16, paddingBottom: 24 },

  card:                { backgroundColor: colors.cardBg, borderRadius: 20, marginBottom: 16, overflow: 'hidden', ...shadow },
  // A dorm card carries no edge-to-edge image, so unlike a property card it needs its own
  // padding — `card` has none because its image is meant to bleed to the corners.
  dormCard:            { padding: 16 },
  dormName:            { fontSize: 17, fontFamily: 'Inter_700Bold', color: colors.textPrimary, lineHeight: 22 },
  dormMetaRow:         { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 6 },
  // flex:1 so a long Turkish area/district pair truncates inside the row instead of
  // pushing the icon off the card.
  dormMetaText:        { flex: 1, fontSize: 13, fontFamily: 'Inter_400Regular', color: colors.textSecondary },
  cardImage:           { width: CARD_W, height: CARD_IMAGE_H },
  imagePlaceholder:    { width: CARD_W, height: CARD_IMAGE_H, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center' },

  intentBadge:         { position: 'absolute', top: 12, left: 12, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 10, backgroundColor: colors.primary },
  intentBadgeSale:     { backgroundColor: colors.success },
  intentBadgeShort:    { backgroundColor: colors.accent },
  intentBadgeText:     { fontSize: 11, fontFamily: 'Inter_700Bold', color: '#fff', letterSpacing: 0.2 },

  imgCount:            { position: 'absolute', bottom: 12, right: 12, flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 10, backgroundColor: 'rgba(0,0,0,0.6)' },
  imgCountText:        { fontSize: 11, fontFamily: 'Inter_700Bold', color: '#fff' },

  cardBody:            { paddingHorizontal: 14, paddingTop: 10, paddingBottom: 12, gap: 5 },
  title:               { fontSize: 14, fontFamily: 'Inter_700Bold', color: colors.textPrimary, lineHeight: 19 },
  placeRow:            { flexDirection: 'row', alignItems: 'center', gap: 4 },
  placeText:           { flex: 1, fontSize: 12, fontFamily: 'Inter_400Regular', color: colors.textSecondary },
  priceBadge:          { position: 'absolute', bottom: 10, left: 12, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 12, backgroundColor: 'rgba(0,0,0,0.68)' },
  priceBadgeText:      { fontSize: 16, fontFamily: 'Inter_700Bold', color: '#fff' },

  specsRow:            { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  propType:            { fontSize: 12, fontFamily: 'Inter_700Bold', color: colors.primary, letterSpacing: 0.3 },
  specChip:            { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, backgroundColor: colors.surface },
  specText:            { fontSize: 12, fontFamily: 'Inter_400Regular', color: colors.textSecondary },

  agencyName:          { fontSize: 11, fontFamily: 'Inter_700Bold', color: colors.primary, maxWidth: '45%' },

  emptyWrap:           { alignItems: 'center', paddingTop: 60, paddingHorizontal: 32 },
  emptyCard:           { backgroundColor: colors.cardBg, borderRadius: 16, paddingHorizontal: 24, paddingVertical: 20, alignItems: 'center', ...shadow },
  emptyTitle:          { fontSize: 16, fontFamily: 'Inter_700Bold', color: colors.textPrimary, marginBottom: 4 },
  emptySub:            { fontSize: 14, fontFamily: 'Inter_400Regular', color: colors.textSecondary, textAlign: 'center' },

  overlay:             { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  sheet:               { backgroundColor: colors.bg, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 20, paddingBottom: 40 },
  sheetTitle:          { fontSize: 14, fontFamily: 'Inter_700Bold', color: colors.textSecondary, letterSpacing: 0.2, marginBottom: 14 },

  priceSheet:          { maxHeight: '90%' },
  currencyChipHalf:    { flexBasis: '45%' },
  // Chips grow to share the row; at large text they keep their one-line label and wrap to a second row.
  currencyChips:       { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 16 },
  currencyChip:        { flexGrow: 1, flexShrink: 0, flexBasis: 'auto', minWidth: '21%', paddingHorizontal: 10, paddingVertical: 11, borderRadius: 12, borderWidth: 1.5, borderColor: colors.border, backgroundColor: colors.surface, alignItems: 'center' },
  currencyChipActive:  { borderColor: colors.primary, backgroundColor: colors.primaryLight },
  currencyChipText:    { fontSize: 13, fontFamily: 'Inter_700Bold', color: colors.textSecondary },
  currencyChipTextActive: { color: colors.primary },
  priceRow:            { flexDirection: 'row', alignItems: 'center', gap: space[8], marginBottom: 16 },
  priceDash:           { fontSize: 18, color: colors.textSecondary },
  input:               { borderWidth: 1.5, borderColor: colors.border, borderRadius: 12, padding: 12, fontSize: 15, fontFamily: 'Inter_400Regular', color: colors.textPrimary, backgroundColor: colors.surface },
  applyBtn:            { backgroundColor: colors.primary, borderRadius: 14, padding: 14, alignItems: 'center' },
  applyBtnText:        { fontSize: 15, fontFamily: 'Inter_700Bold', color: '#fff' },
})

// REDESIGN: the same layout on the new tokens — on the module photo (ModuleScreen), Inter roles, 44pt targets.
// The photo pager, the price/intent overlays and the dorm card's content are unchanged: the
// property card stays photo-led (a 64pt ListCard thumb would hide what the listing is), and
// the dorm card is a partner surface (logo strip, order, accent dot untouched).
const redesignCs = StyleSheet.create({
  safe:                { flex: 1, backgroundColor: 'transparent' },
  detailOverlay:       { ...StyleSheet.absoluteFillObject, backgroundColor: colors.pageBase, zIndex: 20, elevation: 20 },
  intentTab:           { minHeight: TAP, justifyContent: 'center', paddingHorizontal: 16, borderRadius: radii.pill,
                         backgroundColor: colors.card, borderWidth: 1, borderColor: colors.fieldBorder },
  intentTabActive:     { backgroundColor: colors.primary, borderColor: colors.primary },
  intentTabText:       { ...scale.chip, color: colors.textPrimary },
  intentTabTextActive: { fontFamily: 'Inter_600SemiBold', color: colors.onPrimary },
  tabBar:              { flexDirection: 'row', flexGrow: 0, flexShrink: 0, marginHorizontal: 16, marginBottom: space[12],
                         padding: 3, borderRadius: radii.tile, backgroundColor: colors.card, ...elevation.card },
  tabSeg:              { flex: 1, minHeight: TAP - 4, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12, borderRadius: radii.md },
  tabSegText:          { ...type.body, fontFamily: 'Inter_500Medium', color: colors.textSecondary },
  clearIcon:           { width: 36, height: 36, borderRadius: radii.pill, alignItems: 'center', justifyContent: 'center',
                         backgroundColor: colors.card, borderWidth: 1.5, borderColor: colors.border },
  intentDot:           { ...legacyCs.intentDot, backgroundColor: colors.primary },
  // One look for every type (Berke, 2026-12-25): the icon tells sale, rent and short term apart, not the colour.
  // Solid white, so 7.58 holds over any photo.
  intentBadge:         { position: 'absolute', top: 12, left: 12, maxWidth: CARD_W - 24, flexDirection: 'row', alignItems: 'center', gap: 5,
                         paddingHorizontal: 10, paddingVertical: 5, borderRadius: radii.pill, backgroundColor: colors.card },
  intentBadgeText:     { ...type.small, ...ellipsizeSlack, flexShrink: 1, fontFamily: 'Inter_700Bold', color: colors.primaryDark },
  listContent:         { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 24 },
  card:                { backgroundColor: 'rgba(255,255,255,0.93)', borderRadius: 20, marginBottom: 12, overflow: 'hidden', ...elevation.card },
  dormName:            { ...type.sheetTitle, color: colors.textPrimary },
  dormMetaText:        { flex: 1, ...type.small, color: colors.textSecondary },
  cardBody:            { paddingHorizontal: space[16], paddingTop: space[12], paddingBottom: space[16], gap: space[8] },
  title:               { ...type.rowTitle, color: colors.textPrimary },
  placeText:           { flex: 1, ...scale.meta, color: colors.textSecondary },
  propType:            { ...scale.meta, fontFamily: 'Inter_600SemiBold', color: colors.primaryDark, letterSpacing: 0.3 },
  specChip:            { paddingHorizontal: 8, paddingVertical: 3, borderRadius: radii.xs, backgroundColor: colors.soft },
  specText:            { ...scale.meta, color: colors.textSecondary },
  agencyName:          { ...type.caption, fontFamily: 'Inter_700Bold', color: colors.primaryDark, maxWidth: '45%' },
  imagePlaceholder:    { width: CARD_W, height: CARD_IMAGE_H, backgroundColor: category.ada.bg, alignItems: 'center', justifyContent: 'center' },
  sheet:               { backgroundColor: colors.card, borderTopLeftRadius: radii.sheet, borderTopRightRadius: radii.sheet, padding: space[16], paddingBottom: space[32] },
  sheetTitle:          { ...scale.heading, color: colors.textPrimary, marginBottom: space[16] },
  currencyChip:        { flexGrow: 1, flexShrink: 0, flexBasis: 'auto', minWidth: '21%', paddingHorizontal: 10, minHeight: TAP, justifyContent: 'center', borderRadius: radii.md, borderWidth: 1, borderColor: colors.fieldBorder, backgroundColor: colors.card, alignItems: 'center' },
  currencyChipActive:  { borderColor: colors.primary, backgroundColor: colors.primaryLight },
  currencyChipTextActive: { color: colors.primaryDark },
  input:               { borderWidth: 1, borderColor: colors.fieldBorder, borderRadius: radii.md, minHeight: 48, paddingHorizontal: 12, ...type.body, fontSize: 15, color: colors.textPrimary, backgroundColor: colors.card },
  applyBtn:            { backgroundColor: colors.primary, borderRadius: radii.md, minHeight: 48, justifyContent: 'center', alignItems: 'center' },
})
const cs = REDESIGN ? { ...legacyCs, ...redesignCs } : legacyCs
