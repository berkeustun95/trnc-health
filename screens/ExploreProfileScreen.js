import ExploreDetailBottomSlot from '../components/ads/ExploreDetailBottomSlot'
import { useState, useEffect } from 'react'
import {
  View, Text, ScrollView, TouchableOpacity, StyleSheet,
  FlatList, Dimensions, Linking, Modal, TextInput, ActivityIndicator,
} from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { supabase } from '../lib/supabase'
import { colors, placeColors, shadow, radius } from '../constants/theme'
import { t, LANG_CODES } from '../constants/i18n'
import { REGION_LABEL_KEY } from '../constants/regions'
import { categoryToGroup, GROUP_META, CATEGORY_LABEL_KEY, isClaimableCategory } from '../constants/exploreCategories'
import { EXPLORE_FEATURED_LIVE } from '../constants/flags'
import { isFeatured } from '../utils/featured'
import { resolveAttribution } from '../utils/photoAttribution'
import PhotoCredit from '../components/PhotoCredit'
import OsmAttribution from '../components/OsmAttribution'
import { VISITNCY_BEACHES_SOURCE, isMinistrySource, creditUrl, creditBrand } from '../constants/walkingRoutes'
import { logCreditTap } from '../components/WalkingRoutes'
import { officialVisitView, officialFeeText } from '../utils/officialVisit'
import { monthNames } from '../constants/months'
import ContentReportMenu from '../components/ContentReportMenu'
import BackButton from '../components/BackButton'
import ComingSoonScreen from '../components/ComingSoonScreen'
import { useScrollMemory, forgetScroll } from '../utils/scrollMemory'
import { REDESIGN, CHECKINS, EVENTS_FIND } from '../constants/redesign'
import PlaceUpcomingEvents from '../components/events/PlaceUpcomingEvents'
import CheckinAction from '../components/checkins/CheckinAction'
import { PlaceCheckins } from '../components/checkins/CheckinFeed'
import { DetailScaffold, IconButton, Button, RemoteImage } from '../components/ui'
import { colors as C, category as CAT, type, radii, press } from '../constants/theme'

const { width: W } = Dimensions.get('window')
const GALLERY_H    = 280

// name_i18n[lang] if present, else fall through to the plain `name` column. NEVER an
// empty string when name_i18n is NULL — café rows have name only.
// amenities holds raw keys ('toilets', 'food_bar'); an unknown key reads as words, never as a code.
const AMENITY_KEY = { parking: 'amenityParking', toilets: 'amenityToilets', sunbeds: 'amenitySunbeds', food_bar: 'amenityFoodBar', lifeguard: 'amenityLifeguard' }
function amenityLabel(f, lang) {
  return AMENITY_KEY[f] ? t(AMENITY_KEY[f], lang) : String(f).replace(/_/g, ' ')
}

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
// OSM (ODbL) credit: free OSM listings, and ministry beach rows whose pin is derived from OSM beach geometry.
const hasOsmPin = place => place.source === 'osm'
  || (place.source === VISITNCY_BEACHES_SOURCE && place.latitude != null && place.longitude != null)
function placeName(place, lang) { return extractI18n(place.name_i18n, lang) || place.name || '' }
function placeDesc(place, lang) { return extractI18n(place.description_i18n, lang) }

function groupEmoji(group) {
  if (group === 'nature')   return '🏖️'
  if (group === 'heritage') return '🏛️'
  return '📍'
}
function regionLabel(region, lang) {
  return REGION_LABEL_KEY[region] ? t(REGION_LABEL_KEY[region], lang) : (region || '')
}
function categoryLabel(category, lang) {
  const key = CATEGORY_LABEL_KEY[category]
  return key ? t(key, lang) : category   // keyless categories: raw slug (admin-only today)
}

// Platform names are proper nouns — not translated. 'own' is the one source whose label
// is a real phrase, so it comes from i18n. An unknown source renders no source line at
// all rather than the raw slug: "partner" under a photo means nothing to a reader.
// PhotoAttribution now delegates its BODY to components/PhotoCredit.js so the Home hero
// renders the identical credit. What stays here is this screen's own wiring: resolving
// the attribution for the photo currently in view, and the container that positions it
// under the gallery.
//
// Defined at module level, NOT inside ExploreProfileScreen — a component re-created on
// each render remounts its subtree and the link presses land on a stale closure
// (house rule).
//
// The layout notes that used to live here moved with the markup, into PhotoCredit.js.
function PhotoAttribution({ place, url, index, lang, style }) {
  const a = resolveAttribution(place, url, index)
  if (!a) return null   // legacy row with nothing to say — render nothing, never a blank line
  return <PhotoCredit a={a} lang={lang} style={style || s.creditWrap} />
}

// EEMD visiting info (places.official_visit, 20261155). Closed: the badge alone. Open: fee with
// the month it was read, the schedule only while its season runs (else "check the official
// page"), the Sunday note only where the schedule opens on Sundays, and the official page.
// Module level, like PhotoAttribution (house rule).
function OfficialVisitCard({ data, lang }) {
  const v = officialVisitView(data)
  if (!v) return null
  const [y, mo] = v.updated ? v.updated.split('-').map(Number) : []
  return (
    <View style={r.ovCard}>
      <Text style={r.sectionTitle}>{t('ovTitle', lang)}</Text>
      {v.closed ? (
        <View style={r.ovClosed}>
          <Ionicons name="lock-closed" size={13} color={C.dangerInk} />
          <Text style={r.ovClosedText}>{t('ovClosed', lang)}</Text>
        </View>
      ) : (
        <>
          {v.fee && (
            <View style={r.ovRow}>
              <Ionicons name="ticket-outline" size={16} color={C.textSecondary} />
              <View style={r.ovRowBody}>
                <Text style={r.ovText}>{officialFeeText(v.fee, k => t(k, lang))}</Text>
                {!!y && <Text style={r.ovMeta}>{t('ovUpdated', lang).replace('{date}', `${monthNames(lang)[mo - 1]} ${y}`)}</Text>}
              </View>
            </View>
          )}
          <View style={r.ovRow}>
            <Ionicons name="time-outline" size={16} color={C.textSecondary} />
            <View style={r.ovRowBody}>
              {v.hours ? (
                <>
                  <Text style={r.ovText}>
                    {t('ovHours', lang).replace('{open}', v.hours.open).replace('{close}', v.hours.close).replace('{last}', v.hours.last_entry)}
                  </Text>
                  {!v.hours.weekends && <Text style={r.ovMeta}>{t('ovWeekdaysOnly', lang)}</Text>}
                </>
              ) : (
                <Text style={r.ovText}>{t('ovCheckHours', lang)}</Text>
              )}
            </View>
          </View>
          {v.sundayFree && (
            <View style={r.ovRow}>
              <Ionicons name="calendar-outline" size={16} color={C.textSecondary} />
              <Text style={[r.ovRowBody, r.ovMeta]}>{t('ovSundayFree', lang)}</Text>
            </View>
          )}
        </>
      )}
      {/* hitSlop, not partnerCredit's minHeight 44: inside this card's gap the min height stacked
          ~30 pt of empty space above the link. The touch target stays 44 pt. */}
      {!!v.sourceUrl && (
        <TouchableOpacity style={r.ovLink} activeOpacity={0.7} accessibilityRole="link"
          hitSlop={{ top: 13, bottom: 13 }}
          onPress={() => Linking.openURL(v.sourceUrl).catch(() => {})}>
          <Ionicons name="globe-outline" size={14} color={C.primaryDark} />
          <Text style={r.partnerCreditText}>{t('ovSource', lang)}</Text>
          <Ionicons name="open-outline" size={13} color={C.primaryDark} />
        </TouchableOpacity>
      )}
    </View>
  )
}

export default function ExploreProfileScreen({ place, lang, session, onBack, onRequireAccount, isFavorite, onToggleFavorite, onAdNavigate, backRef = null, onOpenEvent = null }) {
  const insets = useSafeAreaInsets()
  const [imgIdx, setImgIdx] = useState(0)

  const group   = categoryToGroup(place.category)
  const pc      = GROUP_META[group]?.colorToken || placeColors.landmark
  const isBeach = place.category === 'beach'
  const hasCoords = place.latitude != null && place.longitude != null
  const photos  = place.photos || []

  // Owner affordances. provider_id is threaded via BROWSE_COLS (D1). featured_requested_at is
  // deliberately NOT in the browse select (anti-steering), so "already requested" isn't shown —
  // request_featured_place is idempotent, so a repeat tap is a silent no-op server-side.
  const uid         = session?.user?.id
  const isOwner     = !!uid && place.provider_id === uid
  const isUnclaimed = place.provider_id == null
  const featuredNow = isFeatured(place)

  const [claimOpen, setClaimOpen] = useState(false)
  const [claimNote, setClaimNote] = useState('')
  const [claimBusy, setClaimBusy] = useState(false)
  const [claimErr,  setClaimErr]  = useState(null)
  const [claimed,   setClaimed]   = useState(false)   // local: submitted this session
  const [featBusy,  setFeatBusy]  = useState(false)
  const [featSent,  setFeatSent]  = useState(false)
  const [showCheckin, setShowCheckin] = useState(false)
  const [checkinTick, setCheckinTick] = useState(0)   // refreshes the place's feed after a check-in
  // The check-in page is an early return, so the profile's scroll view remounts behind it;
  // its offset comes back on return. Forgotten when the profile closes.
  const profileMem = useScrollMemory('place:' + place?.id)
  useEffect(() => () => forgetScroll('place:'), [])
  // App's hardware-back chain asks this before closing the profile: the check-in page closes
  // first, like its own back button (it used to close the whole profile — slice 2).
  useEffect(() => {
    if (!backRef) return
    backRef.current = () => { if (showCheckin) { setShowCheckin(false); return true } return false }
    return () => { backRef.current = null }
  }, [backRef, showCheckin])

  // ─── THE SCROLL RESERVE IS MEASURED, NOT TYPED ────────────────────────────
  //
  // It was a hardcoded `paddingBottom: 100` against a fixed footer whose real height is
  // 12 + 28 padding + a ~48pt button + a 1pt border + whatever the type metrics add — i.e.
  // right at 100 with no margin, and wrong the moment a locale wraps the button label to
  // two lines. Turkish and German are the ones that do that. Nothing looked broken because
  // the last element was an amenity block nobody scrolls to the very end of; putting an AD
  // there makes the last element something an advertiser paid for.
  //
  // So it is derived from the footer's own onLayout. A HEIGHT, not a position — CLAUDE.md
  // forbids caching a measured POSITION for later use because layout shifts; a height that
  // re-fires onLayout whenever it changes is the thing that does not go stale.
  //
  // Seeded at 100 so the first frame is never worse than what shipped before.
  const [footerH, setFooterH] = useState(100)

  // Category gate: a ruin, a monument or a beach has no owner who could produce
  // evidence, so the question is never askable there. Mirrors the sector branch that
  // already refuses public-hospital claims in claim_requests_guard_insert(), and is
  // backed by the same refusal at the database in place_claims_guard_insert() — this
  // hides the button, the trigger closes the path.
  const showClaim   = isUnclaimed && !claimed && isClaimableCategory(place.category)
  const showFeature = isOwner && EXPLORE_FEATURED_LIVE && !featuredNow && !featSent

  function openDirections() {
    Linking.openURL(`https://maps.google.com/?q=${place.latitude},${place.longitude}`)
  }

  function startClaim() {
    if (onRequireAccount?.('gatePlaceClaim')) return   // real account required (blocks guests)
    setClaimErr(null); setClaimNote(''); setClaimOpen(true)
  }

  async function submitClaim() {
    setClaimBusy(true); setClaimErr(null)
    const { error } = await supabase.from('place_claims').insert({
      place_id: place.id,
      requester_id: uid,
      evidence_note: claimNote.trim() || null,
    })
    setClaimBusy(false)
    if (error) { setClaimErr(t('exploreClaimErr', lang)); return }   // guard: already claimed / dup pending
    setClaimOpen(false); setClaimed(true)
  }

  async function requestFeatured() {
    setFeatBusy(true)
    const { error } = await supabase.rpc('request_featured_place', { p_place_id: place.id })
    setFeatBusy(false)
    if (!error) setFeatSent(true)
  }

  // Same shape as ExploreScreen's showSubmit branch: the sub-screen replaces this one
  // rather than stacking a modal, so it must sit AFTER every hook above.
  //
  // Android back closes only this page: App's chain asks backRef (above) before it pops
  // `selectedExplorePlace` (slice 2, 2026-09-28).
  if (showCheckin) {
    return (
      <ComingSoonScreen
        lang={lang}
        moduleKey="checkins"
        titleKey="checkinCta"
        session={session}
        onBack={() => setShowCheckin(false)}
      />
    )
  }

  // ONE mount for both layouts: the ad guard counts exactly one <ExploreDetailBottomSlot> here.
  const adSlot = <ExploreDetailBottomSlot lang={lang} onNavigate={onAdNavigate} />

  // Shared by both layouts so the claim flow is one piece of markup.
  const claimModal = (
      <Modal visible={claimOpen === true} transparent animationType="fade" onRequestClose={() => setClaimOpen(false)}>
        <View style={s.modalOverlay}>
          <View style={s.modalCard}>
            <Text style={s.modalTitle}>{t('exploreClaimCta', lang)}</Text>
            <Text style={s.modalLabel}>{t('exploreClaimNoteLabel', lang)}</Text>
            <TextInput
              style={s.modalInput}
              value={claimNote}
              onChangeText={setClaimNote}
              placeholder={t('exploreClaimNotePlaceholder', lang)}
              placeholderTextColor={colors.textSecondary}
              multiline
            />
            {claimErr && <Text style={s.modalErr}>{claimErr}</Text>}
            <View style={s.modalBtnRow}>
              <TouchableOpacity style={s.modalCancel} onPress={() => setClaimOpen(false)} disabled={claimBusy}>
                <Text style={s.modalCancelText}>{t('cancel', lang)}</Text>
              </TouchableOpacity>
              <TouchableOpacity style={s.modalSubmit} onPress={submitClaim} disabled={claimBusy} activeOpacity={0.85}>
                {claimBusy
                  ? <ActivityIndicator size="small" color="#fff" />
                  : <Text style={s.modalSubmitText}>{t('exploreClaimSubmit', lang)}</Text>}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
  )

  if (REDESIGN) {
    const desc = placeDesc(place, lang)
    return (
      <View style={{ flex: 1 }}>
        <DetailScaffold
          photo={photos.length > 0 ? { uri: photos[imgIdx] } : null}
          icon={GROUP_META[group]?.icon || 'location-outline'}
          tag={{ label: categoryLabel(place.category, lang), category: 'explore' }}
          title={placeName(place, lang)}
          subtitle={regionLabel(place.region, lang)}
          onBack={onBack}
          lang={lang}
          actions={hasCoords ? [{ kind: 'directions', onPress: openDirections }] : undefined}
          headerRight={
            <View style={r.headerRight}>
              {onToggleFavorite && (
                <IconButton variant="frosted" icon={isFavorite ? 'heart' : 'heart-outline'}
                  color={isFavorite ? C.dangerInk : C.textPrimary}
                  onPress={onToggleFavorite} accessibilityLabel={t('save', lang)} />
              )}
              <View style={r.frosted}>
                <ContentReportMenu contentType="place" contentId={place.id} lang={lang} onRequireAccount={onRequireAccount} />
              </View>
            </View>
          }
        >
          {/* CC BY-SA: the credit for the photo currently shown above, first thing in the sheet. */}
          {photos.length > 0 && (
            <PhotoAttribution place={place} url={photos[imgIdx]} index={imgIdx} lang={lang} style={r.creditWrap} />
          )}

          {/* The scaffold shows one photo; the rest of the gallery is a thumbnail strip that swaps it. */}
          {photos.length > 1 && (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={r.thumbStrip} contentContainerStyle={r.thumbRow}>
              {photos.map((u, i) => (
                <TouchableOpacity key={i} onPress={() => setImgIdx(i)} activeOpacity={press.small}
                  accessibilityRole="imagebutton" accessibilityState={{ selected: i === imgIdx }}
                  accessibilityLabel={`${i + 1} / ${photos.length}`}>
                  <RemoteImage source={{ uri: u }} style={[r.thumb, i === imgIdx && r.thumbActive]} resizeMode="cover" />
                </TouchableOpacity>
              ))}
            </ScrollView>
          )}

          {isBeach && (place.blue_flag || place.access_type) && (
            <View style={r.badgeRow}>
              {place.blue_flag && (
                <View style={r.chip}>
                  <Ionicons name="flag" size={13} color={CAT.explore.ink} />
                  <Text style={r.chipText}>{t('blBlueFlagLabel', lang)}</Text>
                </View>
              )}
              {!!place.access_type && (
                <View style={r.chip}>
                  <Text style={r.chipText}>
                    {place.access_type === 'public' ? t('blAccessPublic', lang) : t('blAccessPrivate', lang)}
                  </Text>
                </View>
              )}
            </View>
          )}

          {!!desc && <Text style={r.desc}>{desc}</Text>}

          <OfficialVisitCard data={place.official_visit} lang={lang} />

          {/* Visit NCY partner credit: handler, URL and strings unchanged from the legacy layout. */}
          {isMinistrySource(place.source) && (
            <TouchableOpacity style={r.partnerCredit} activeOpacity={0.7} accessibilityRole="link"
              onPress={() => {
                logCreditTap(place.id, place.region)
                Linking.openURL(creditUrl(lang)).catch(() => {})
              }}>
              <Ionicons name="ribbon-outline" size={14} color={C.primaryDark} />
              <Text style={r.partnerCreditText}>{t('routeCredit', lang).replace('{brand}', creditBrand(lang))}</Text>
              <Ionicons name="open-outline" size={13} color={C.primaryDark} />
            </TouchableOpacity>
          )}

          {/* Free OSM listing (20261179): basic info from OpenStreetMap, ODbL credit on the page. */}
          {hasOsmPin(place) && <OsmAttribution lang={lang} style={r.osmCredit} />}

          {/* Events round 2: this place's upcoming events (curated venue links). Nothing when none or the read fails. */}
          {EVENTS_FIND && !!onOpenEvent && <PlaceUpcomingEvents placeId={place.id} lang={lang} onOpenEvent={onOpenEvent} />}

          {place.amenities?.length > 0 && (
            <View style={r.section}>
              <Text style={r.sectionTitle}>{t('blFacilitiesTitle', lang)}</Text>
              <View style={r.badgeRow}>
                {place.amenities.map((f, i) => (
                  <View key={i} style={r.chip}><Text style={r.chipText}>{amenityLabel(f, lang)}</Text></View>
                ))}
              </View>
            </View>
          )}

          {/* Check-ins (20261092) where CHECKINS is on — dev + ADA Preview until go-live, redesign
              layout only. Otherwise Coming Soon + waitlist, same page as the legacy footer button. */}
          {CHECKINS ? (
            <>
              {hasCoords && (
                <CheckinAction place={place} session={session} lang={lang} onRequireAccount={onRequireAccount}
                  onCheckedIn={() => setCheckinTick(n => n + 1)} style={r.section} />
              )}
              <PlaceCheckins placeId={place.id} session={session} lang={lang} onRequireAccount={onRequireAccount}
                refreshKey={checkinTick} style={r.section} />
            </>
          ) : (
            <Button variant="secondary" icon="location-outline" title={t('checkinCta', lang)}
              onPress={() => setShowCheckin(true)} fullWidth style={r.section} />
          )}

          {showClaim && (
            <View style={r.ownerCard}>
              <Text style={r.ownerCardTitle}>{t('exploreClaimTitle', lang)}</Text>
              <Button variant="secondary" icon="ribbon-outline" title={t('exploreClaimCta', lang)} onPress={startClaim} fullWidth />
            </View>
          )}
          {claimed && (
            <View style={r.ownerNotice}>
              <Ionicons name="checkmark-circle" size={18} color={C.success} />
              <Text style={r.ownerNoticeText}>{t('exploreClaimDone', lang)}</Text>
            </View>
          )}
          {showFeature && (
            <View style={r.ownerCard}>
              <Text style={r.ownerCardTitle}>{t('exploreFeatureTitle', lang)}</Text>
              <Text style={r.ownerCardBody}>{t('exploreFeatureBody', lang)}</Text>
              <Button title={t('exploreFeatureCta', lang)} onPress={requestFeatured} loading={featBusy} fullWidth />
            </View>
          )}
          {featSent && (
            <View style={r.ownerNotice}>
              <Ionicons name="checkmark-circle" size={18} color={C.success} />
              <Text style={r.ownerNoticeText}>{t('exploreFeatureDone', lang)}</Text>
            </View>
          )}

          {adSlot}
        </DetailScaffold>
        {claimModal}
      </View>
    )
  }

  return (
    <SafeAreaView style={s.safe} edges={['top']}>
      {/* Back button — overlaid on gallery */}
      <BackButton variant="hero" lang={lang} onPress={onBack} style={[s.backBtn, { top: insets.top + 8 }]} />

      <ScrollView {...profileMem} showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: footerH + 16 }}>
        {/* Gallery */}
        {photos.length > 0 ? (
          <View>
            <FlatList
              data={photos}
              horizontal
              pagingEnabled
              showsHorizontalScrollIndicator={false}
              keyExtractor={(_, i) => String(i)}
              onMomentumScrollEnd={e =>
                setImgIdx(Math.round(e.nativeEvent.contentOffset.x / W))
              }
              renderItem={({ item }) => (
                <RemoteImage source={{ uri: item }} style={s.galleryImg} resizeMode="cover" />
              )}
            />
            {photos.length > 1 && (
              <View style={s.dotRow}>
                {photos.map((_, i) => (
                  <View key={i} style={[s.dot, i === imgIdx && s.dotActive]} />
                ))}
              </View>
            )}
          </View>
        ) : (
          <View style={[s.galleryPlaceholder, { backgroundColor: pc.bg }]}>
            <Text style={s.galleryEmoji}>{groupEmoji(group)}</Text>
          </View>
        )}

        {/* Attribution for the currently visible photo (CC BY-SA requires it). */}
        {photos.length > 0 && (
          <PhotoAttribution place={place} url={photos[imgIdx]} index={imgIdx} lang={lang} />
        )}

        <View style={s.body}>
          {/* Category + region row */}
          <View style={s.pillRow}>
            <View style={[s.typePill, { backgroundColor: pc.bg }]}>
              <Text style={[s.typePillText, { color: pc.text }]}>
                {categoryLabel(place.category, lang)}
              </Text>
            </View>
            <View style={s.districtPill}>
              <Ionicons name="location-outline" size={12} color={colors.primary} />
              <Text style={s.districtPillText}>{regionLabel(place.region, lang)}</Text>
            </View>
            <View style={s.pillActions}>
              {onToggleFavorite && (
                <TouchableOpacity onPress={onToggleFavorite} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }} activeOpacity={0.8}
                  accessibilityRole="button" accessibilityState={{ selected: !!isFavorite }}
                  accessibilityLabel={t(isFavorite ? 'uiFavRemove' : 'uiFavAdd', lang)}>
                  <Ionicons name={isFavorite ? 'heart' : 'heart-outline'} size={22} color={isFavorite ? colors.danger : colors.textSecondary} />
                </TouchableOpacity>
              )}
              <ContentReportMenu
                contentType="place"
                contentId={place.id}
                lang={lang}
                onRequireAccount={onRequireAccount}
              />
            </View>
          </View>

          {/* Name */}
          <Text style={s.name}>{placeName(place, lang)}</Text>

          {/* Attribute badges — beach-relevant fields only render for beaches */}
          <View style={s.badgeRow}>
            {isBeach && place.blue_flag && (
              <View style={s.blueFlagBadge}>
                <Ionicons name="flag" size={13} color={colors.primary} />
                <Text style={s.blueFlagText}>{t('blBlueFlagLabel', lang)}</Text>
              </View>
            )}
            {isBeach && place.access_type && (
              <View style={s.accessBadge}>
                <Text style={s.accessText}>
                  {place.access_type === 'public'
                    ? t('blAccessPublic', lang)
                    : t('blAccessPrivate', lang)}
                </Text>
              </View>
            )}
          </View>

          {/* Description */}
          {!!placeDesc(place, lang) && (
            <View style={s.section}>
              <Text style={s.desc}>{placeDesc(place, lang)}</Text>
            </View>
          )}
          <OfficialVisitCard data={place.official_visit} lang={lang} />

          {/* Partner credit for places imported from Visit NCY's city walking maps. Reads
              `source`, which reaches this screen only because BROWSE_COLS / PLACE_COLS
              select it — there is no re-fetch here. */}
          {isMinistrySource(place.source) && (
            <TouchableOpacity style={s.partnerCredit} activeOpacity={0.7} accessibilityRole="link"
              onPress={() => {
                logCreditTap(place.id, place.region)
                Linking.openURL(creditUrl(lang)).catch(() => {})
              }}>
              <Ionicons name="ribbon-outline" size={13} color={colors.primary} />
              <Text style={s.partnerCreditText}>{t('routeCredit', lang).replace('{brand}', creditBrand(lang))}</Text>
              <Ionicons name="open-outline" size={12} color={colors.primary} />
            </TouchableOpacity>
          )}

          {hasOsmPin(place) && <OsmAttribution lang={lang} style={s.osmCredit} />}

          {/* Amenities (any category, when non-empty) — was beach "facilities" */}
          {place.amenities?.length > 0 && (
            <View style={s.section}>
              <Text style={s.sectionTitle}>{t('blFacilitiesTitle', lang)}</Text>
              <View style={s.facilitiesWrap}>
                {place.amenities.map((f, i) => (
                  <View key={i} style={s.facilityChip}>
                    <Text style={s.facilityChipText}>{amenityLabel(f, lang)}</Text>
                  </View>
                ))}
              </View>
            </View>
          )}

          {/* Owner affordances — claim (unclaimed) / request featured (owner, dark) */}
          {showClaim && (
            <View style={s.ownerCard}>
              <Text style={s.ownerCardTitle}>{t('exploreClaimTitle', lang)}</Text>
              <TouchableOpacity style={s.claimBtn} onPress={startClaim} activeOpacity={0.85}>
                <Ionicons name="ribbon-outline" size={17} color={colors.primary} />
                <Text style={s.claimBtnText}>{t('exploreClaimCta', lang)}</Text>
              </TouchableOpacity>
            </View>
          )}
          {claimed && (
            <View style={s.ownerNotice}>
              <Ionicons name="checkmark-circle" size={18} color={colors.success} />
              <Text style={s.ownerNoticeText}>{t('exploreClaimDone', lang)}</Text>
            </View>
          )}

          {showFeature && (
            <View style={s.ownerCard}>
              <Text style={s.ownerCardTitle}>{t('exploreFeatureTitle', lang)}</Text>
              <Text style={s.ownerCardBody}>{t('exploreFeatureBody', lang)}</Text>
              <TouchableOpacity style={s.featBtn} onPress={requestFeatured} activeOpacity={0.85} disabled={featBusy}>
                {featBusy
                  ? <ActivityIndicator size="small" color="#fff" />
                  : <Text style={s.featBtnText}>{t('exploreFeatureCta', lang)}</Text>}
              </TouchableOpacity>
            </View>
          )}
          {featSent && (
            <View style={s.ownerNotice}>
              <Ionicons name="checkmark-circle" size={18} color={colors.success} />
              <Text style={s.ownerNoticeText}>{t('exploreFeatureDone', lang)}</Text>
            </View>
          )}

          {/* detail_bottom — the last child of the body, above the measured footer reserve.
              Safe on THIS screen specifically: ExploreProfileScreen cannot render a health
              facility. The Explore taxonomy has 16 categories and none is health; this
              screen takes `place` as a prop and never queries; all three feeders read
              `places` WHERE status='active'; HomeScreen's search routes `medical` hits to
              FacilityProfileScreen instead; and mapSources drops any row whose category has
              no group. The Explore-to-health path is ExploreMapScreen — a different file,
              and a named excluded surface. */}
          {adSlot}
        </View>
      </ScrollView>

      {/* Fixed footer. Check-in is ALWAYS offered; directions needs coordinates, so the
          footer itself is no longer gated on them and Check-in takes the full width when
          a place has none. (Every place has coordinates today — this is about the button
          not silently disappearing with the one next to it if that ever stops being true.) */}
      <View
        style={s.footer}
        onLayout={e => {
          const h = Math.round(e.nativeEvent.layout.height)
          setFooterH(prev => (prev === h ? prev : h))   // setState only on a real change
        }}
      >
        <View style={s.footerRow}>
          {hasCoords && (
            <TouchableOpacity style={[s.directionsBtn, { flex: 1 }]} onPress={openDirections} activeOpacity={0.85}>
              <Ionicons name="navigate-outline" size={18} color="#fff" />
              <Text style={s.directionsBtnText}>{t('getDirections', lang)}</Text>
            </TouchableOpacity>
          )}
          {/* Coming Soon + waitlist capture ONLY. No check-in row is written, no location
              is read, no user position is stored — and none of that may be added here
              without being its own decision. See MODULE_FLAGS.checkins. */}
          <TouchableOpacity
            style={[s.checkinBtn, !hasCoords && { flex: 1 }]}
            onPress={() => setShowCheckin(true)}
            activeOpacity={0.85}
          >
            <Ionicons name="location-outline" size={18} color={colors.primaryDark} />
            <Text style={s.checkinBtnText}>{t('checkinCta', lang)}</Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* Claim modal — optional evidence note → insert place_claims (guard: unclaimed + no dup) */}
      {claimModal}
    </SafeAreaView>
  )
}

const s = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },

  // Gallery
  galleryImg:         { width: W, height: GALLERY_H },

  // The credit's POSITION on this page. Everything about how a credit is composed —
  // the rows, the flexShrink that wraps long photographer names, the no-numberOfLines
  // rule — moved to components/PhotoCredit.js with the markup.
  creditWrap:         { paddingHorizontal: 16, paddingTop: 8, gap: 2 },
  galleryPlaceholder: { width: W, height: GALLERY_H, alignItems: 'center', justifyContent: 'center' },
  galleryEmoji:       { fontSize: 80 },
  dotRow:             { flexDirection: 'row', justifyContent: 'center', gap: 6,
                        position: 'absolute', bottom: 12, left: 0, right: 0 },
  dot:                { width: 6, height: 6, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.5)' },
  dotActive:          { backgroundColor: '#fff', width: 18 },

  // Back button (overlaid)
  backBtn: { position: 'absolute', left: 16, zIndex: 10 },

  // Body
  body:    { padding: 20, gap: 0 },

  pillRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10 },
  pillActions: { flexDirection: 'row', alignItems: 'center', gap: 10, marginLeft: 'auto' },
  typePill:     { paddingHorizontal: 12, paddingVertical: 5, borderRadius: 12 },
  typePillText: { fontSize: 12, fontFamily: 'Inter_700Bold' },
  districtPill: { flexDirection: 'row', alignItems: 'center', gap: 4,
                  backgroundColor: colors.primaryLight,
                  paddingHorizontal: 10, paddingVertical: 5, borderRadius: 12 },
  districtPillText: { fontSize: 12, fontFamily: 'Inter_400Regular', color: colors.primary },

  name: { fontSize: 24, fontFamily: 'Inter_700Bold', color: colors.textPrimary,
          letterSpacing: -0.4, marginBottom: 12 },

  badgeRow:     { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 16 },
  blueFlagBadge:{ flexDirection: 'row', alignItems: 'center', gap: 5,
                  backgroundColor: colors.primaryLight,
                  paddingHorizontal: 12, paddingVertical: 6, borderRadius: 20 },
  blueFlagText: { fontSize: 13, fontFamily: 'Inter_700Bold', color: colors.primary },
  accessBadge:  { backgroundColor: colors.bg, paddingHorizontal: 12, paddingVertical: 6,
                  borderRadius: 20, borderWidth: 1.5, borderColor: colors.border },
  accessText:   { fontSize: 13, fontFamily: 'Inter_400Regular', color: colors.textSecondary },

  section:      { marginBottom: 20 },
  partnerCredit:     { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 20 },
  osmCredit:         { alignSelf: 'flex-start', marginBottom: 20 },
  partnerCreditText: { flexShrink: 1, fontSize: 12, fontFamily: 'Inter_600SemiBold', color: colors.primary },
  sectionTitle: { fontSize: 15, fontFamily: 'Inter_700Bold', color: colors.textPrimary, marginBottom: 10 },

  desc: { fontSize: 15, fontFamily: 'Inter_400Regular', color: colors.textSecondary,
          lineHeight: 23 },

  facilitiesWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  facilityChip:   { backgroundColor: placeColors.beach.bg,
                    paddingHorizontal: 14, paddingVertical: 7, borderRadius: 20 },
  facilityChipText: { fontSize: 13, fontFamily: 'Inter_400Regular', color: placeColors.beach.text },

  // Footer
  footer:        { position: 'absolute', bottom: 0, left: 0, right: 0,
                   backgroundColor: colors.cardBg,
                   borderTopWidth: 1, borderTopColor: colors.border,
                   paddingHorizontal: 20, paddingTop: 12, paddingBottom: 28 },
  directionsBtn: { backgroundColor: colors.primary, borderRadius: radius.md,
                   paddingVertical: 15, flexDirection: 'row',
                   alignItems: 'center', justifyContent: 'center', gap: 8 },
  directionsBtnText: { fontSize: 15, fontFamily: 'Inter_700Bold', color: '#fff' },
  footerRow:     { flexDirection: 'row', gap: 10 },
  checkinBtn:    { backgroundColor: colors.primaryLight, borderRadius: radius.md,
                   borderWidth: 1.5, borderColor: colors.primary,
                   paddingVertical: 15, paddingHorizontal: 18, flexDirection: 'row',
                   alignItems: 'center', justifyContent: 'center', gap: 8 },
  // primaryDark, not primary: primary on primaryLight is only 4.44:1 (see theme.js).
  checkinBtnText: { fontSize: 15, fontFamily: 'Inter_700Bold', color: colors.primaryDark },

  // Owner affordances (claim / featured)
  ownerCard:      { backgroundColor: colors.cardBg, borderRadius: radius.card, borderWidth: 1,
                    borderColor: colors.border, padding: 16, marginBottom: 16, ...shadow },
  ownerCardTitle: { fontSize: 15, fontFamily: 'Inter_700Bold', color: colors.textPrimary, marginBottom: 10 },
  ownerCardBody:  { fontSize: 13, fontFamily: 'Inter_400Regular', color: colors.textSecondary,
                    lineHeight: 19, marginBottom: 12 },
  claimBtn:       { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
                    backgroundColor: colors.primaryLight, borderRadius: radius.md, paddingVertical: 13 },
  claimBtnText:   { fontSize: 14, fontFamily: 'Inter_700Bold', color: colors.primary },
  featBtn:        { backgroundColor: colors.primary, borderRadius: radius.md, paddingVertical: 13,
                    alignItems: 'center', justifyContent: 'center' },
  featBtnText:    { fontSize: 14, fontFamily: 'Inter_700Bold', color: '#fff' },
  ownerNotice:    { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: colors.bg,
                    borderRadius: radius.md, padding: 14, marginBottom: 16 },
  ownerNoticeText:{ flex: 1, fontSize: 13, fontFamily: 'Inter_700Bold', color: colors.textPrimary },

  // Claim modal
  modalOverlay:   { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', padding: 24 },
  modalCard:      { backgroundColor: colors.cardBg, borderRadius: 20, padding: 20, ...shadow },
  modalTitle:     { fontSize: 18, fontFamily: 'Inter_700Bold', color: colors.textPrimary, marginBottom: 12 },
  modalLabel:     { fontSize: 13, fontFamily: 'Inter_400Regular', color: colors.textSecondary, marginBottom: 8 },
  modalInput:     { borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, padding: 12,
                    fontSize: 14, fontFamily: 'Inter_400Regular', color: colors.textPrimary,
                    minHeight: 72, textAlignVertical: 'top', backgroundColor: colors.bg },
  modalErr:       { fontSize: 13, fontFamily: 'Inter_400Regular', color: colors.danger, marginTop: 10 },
  modalBtnRow:    { flexDirection: 'row', gap: 10, marginTop: 16 },
  modalCancel:    { flex: 1, borderRadius: radius.md, paddingVertical: 13, alignItems: 'center',
                    borderWidth: 1.5, borderColor: colors.border },
  modalCancelText:{ fontSize: 14, fontFamily: 'Inter_700Bold', color: colors.textSecondary },
  modalSubmit:    { flex: 1.4, borderRadius: radius.md, paddingVertical: 13, alignItems: 'center',
                    justifyContent: 'center', backgroundColor: colors.primary },
  modalSubmitText:{ fontSize: 14, fontFamily: 'Inter_700Bold', color: '#fff' },
})

const r = StyleSheet.create({
  creditWrap:    { paddingTop: 8, gap: 2 },
  headerRight:   { flexDirection: 'row', gap: 8 },
  frosted:       { width: 44, height: 44, borderRadius: 22, backgroundColor: 'rgba(255,255,255,0.94)',
                   alignItems: 'center', justifyContent: 'center' },
  thumbStrip:    { marginTop: 12, marginHorizontal: -20, flexGrow: 0 },
  thumbRow:      { gap: 8, paddingHorizontal: 20 },
  thumb:         { width: 64, height: 48, borderRadius: radii.sm, backgroundColor: C.soft, opacity: 0.7 },
  thumbActive:   { opacity: 1, borderWidth: 2, borderColor: C.primary },
  badgeRow:      { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  chip:          { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: CAT.explore.bg,
                   borderRadius: radii.pill, paddingHorizontal: 12, paddingVertical: 6 },
  chipText:      { ...type.meta, color: CAT.explore.ink },
  desc:          { ...type.body, color: C.textPrimary, marginTop: 16 },
  partnerCredit:     { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, marginTop: 8 },
  osmCredit:         { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', marginTop: 8 },
  partnerCreditText: { flexShrink: 1, ...type.meta, fontFamily: 'Inter_600SemiBold', color: C.primaryDark },
  section:       { marginTop: 20 },
  sectionTitle:  { ...type.sectionHeading, color: C.textPrimary, marginBottom: -4 },
  ovCard:        { marginTop: 20, gap: 12 },
  ovClosed:      { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', marginTop: 8,
                   backgroundColor: C.dangerLight, borderRadius: radii.pill, paddingHorizontal: 12, paddingVertical: 6 },
  ovClosedText:  { ...type.meta, fontFamily: 'Inter_600SemiBold', color: C.dangerInk },
  ovRow:         { flexDirection: 'row', alignItems: 'flex-start', gap: 10, marginTop: 4 },
  ovRowBody:     { flex: 1, gap: 2 },
  ovText:        { ...type.body, color: C.textPrimary },
  ovMeta:        { ...type.small, color: C.textSecondary },
  ovLink:        { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', marginTop: 4 },
  ownerCard:     { backgroundColor: C.soft, borderRadius: radii.card, padding: 16, marginTop: 16, gap: 10 },
  ownerCardTitle:{ ...type.rowTitle, color: C.textPrimary },
  ownerCardBody: { ...type.small, color: C.textSecondary },
  ownerNotice:   { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: C.soft,
                   borderRadius: radii.md, padding: 14, marginTop: 16 },
  ownerNoticeText:{ flex: 1, ...type.small, fontFamily: 'Inter_600SemiBold', color: C.textPrimary },
})
