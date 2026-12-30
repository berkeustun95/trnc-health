import EventsListTopSlot from '../components/ads/EventsListTopSlot'
import EventsListInlineSlot from '../components/ads/EventsListInlineSlot'
import EventsListBottomSlot from '../components/ads/EventsListBottomSlot'
import EventsDetailBottomSlot from '../components/ads/EventsDetailBottomSlot'
import { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import {
  View, Text, FlatList, TouchableOpacity, StyleSheet, ScrollView,
  Image, Dimensions, ActivityIndicator, RefreshControl, Linking,
  Modal, Platform, Animated, PanResponder,
} from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { Ionicons, Feather } from '@expo/vector-icons'
import DateTimePicker, { DateTimePickerAndroid } from '@react-native-community/datetimepicker'
import { supabase } from '../lib/supabase'
import PageBackground from '../components/PageBackground'
import ScreenHeader from '../components/ScreenHeader'
import MascotIntroCard from '../components/MascotIntroCard'
import { colors, shadow, ellipsizeSlack, space } from '../constants/theme'
import { t, tCount, tCity, dateLocale } from '../constants/i18n'
import { eventRegion } from '../utils/regionFromText'
import FilterDropdown from '../components/FilterDropdown'
import { REGIONS, REGION_LABEL_KEY } from '../constants/regions'
import { openTicketUrl } from '../utils/events'
import BackButton from '../components/BackButton'
import { REDESIGN, EVENTS_SOCIAL, EVENTS_FIND, EVENTS_VIEWS } from '../constants/redesign'
import EventViewRow from '../components/events/EventViewRow'
import EventDatesSheet from '../components/events/EventDatesSheet'
import { useRowMore, RowMoreArrow } from '../components/events/RowMore'
import { baseSet, loadGoingCounts, popularAvailable, newShows, composeView, openDateIds, availableViews, effectiveView } from '../utils/eventViews'
import EventFindBar, { FreeFilterPill } from '../components/events/EventFindBar'
import { indexEvents, searchIndex, hasSearch, isFreeEvent } from '../utils/eventSearch'
import useEventsNow, { useStable, sameJson } from '../utils/useEventsNow'
import ShareSheet from '../components/duyurular/ShareSheet'
import GoingToggle from '../components/events/GoingToggle'
import { eventShareUrl } from '../constants/eventShare'
import { bumpEventStat } from '../utils/eventStats'
import SplashStatusBar from '../components/SplashStatusBar'
import { formatPetDate } from '../constants/petsContent'
import { maybeListedFilter, isEventOver, eventOverlaps, isRunningFromEarlierDay, ongoingEndLabel, dateRange, dateWindows, eventInWindows, wayOutDateFilter, startOfDay } from '../utils/eventVisibility'
import {
  ScreenHeader as KitHeader, FilterBar, InfoBanner, EmptyState, ErrorState, CardSkeleton, InfoRow, Button, ModuleScreen,
  RemoteImage, PageCanvas,
} from '../components/ui'
import { colors as C, category as CAT, type, scale, radii, elevation, listBottomPad } from '../constants/theme'
import { headingFace } from '../utils/headingFace'
import useNarrowLayout from '../utils/useNarrowLayout'
import { withReadableTitle } from '../utils/readableTitle'
import { feedAdsAllowed } from '../constants/ads'

const { width: SCREEN_W, height: SCREEN_H } = Dimensions.get('window')

// Card height AND thumbnail edge — one number, because the thumbnail is a true
// square driven by the card height rather than by a width percentage. A percentage
// resolves against the card (SCREEN_W - 32), so `width: '42%'` + aspectRatio: 1
// yields a ~151pt square inside a ~158pt content column and leaves a white band
// under the image. Sizing from the height instead means the square always fills the
// card exactly. 160 lands at ~45% of the card on a 390pt screen and ~40% on a 430pt
// one. The content column below is tuned to sit just inside it (158pt).
const CARD_H = 160

// The square is a fixed 160pt, but the card is not — on a 375pt screen (iPhone SE)
// that is 47% of the card and on a 320pt one it would eat the title column alive.
// Cap it at 45% of the card width: mainstream devices (>= 390pt) are unaffected and
// stay exactly square, while narrow ones give up a few points of squareness instead
// of the text.
const THUMB_W = Math.min(CARD_H, (SCREEN_W - 32) * 0.45)

// Consumer-grade filters. One label key per category — the chip and the card
// badge share it.
const CATEGORIES = [
  { key: 'all',       labelKey: 'filterAll' },
  { key: 'music',     labelKey: 'catMusic' },
  { key: 'nightlife', labelKey: 'catNightlife' },
  { key: 'sports',    labelKey: 'catSports' },
  { key: 'arts',      labelKey: 'catArts' },
  { key: 'family',    labelKey: 'catFamily' },
  { key: 'other',     labelKey: 'catOther' },
]

// The retired keys still exist in the DB until the narrow migration runs, so
// Music matches them too. Dead once 20260724_events_category_narrow.sql is applied.
const LEGACY_MUSIC = ['concert', 'festival']

function matchesCategory(event, category) {
  if (category === 'all') return true
  if (category === 'music') return event.category === 'music' || LEGACY_MUSIC.includes(event.category)
  return event.category === category
}

function categoryLabel(category, lang) {
  const map = {
    music: 'catMusic', nightlife: 'catNightlife', sports: 'catSports',
    arts: 'catArts', family: 'catFamily', other: 'catOther',
    concert: 'catMusic', festival: 'catMusic',
  }
  return t(map[category] || 'catOther', lang)
}

// ─── Date filters ────────────────────────────────────────────────────────────

const DATE_FILTERS = [
  { key: 'all',     labelKey: 'filterAll' },
  { key: 'today',   labelKey: 'dateToday' },
  { key: 'weekend', labelKey: 'dateThisWeekend' },
  { key: 'week',    labelKey: 'dateThisWeek' },
  { key: 'month',   labelKey: 'dateThisMonth' },
]
// EVENTS_SOCIAL: "Bu akşam" after "Bugün". The constant above is what production runs.
const DATE_FILTERS_SOCIAL = [
  { key: 'all',     labelKey: 'filterAll' },
  { key: 'today',   labelKey: 'dateToday' },
  { key: 'tonight', labelKey: 'dateTonight' },
  { key: 'weekend', labelKey: 'dateThisWeekend' },
  { key: 'week',    labelKey: 'dateThisWeek' },
  { key: 'month',   labelKey: 'dateThisMonth' },
]


function matchesDate(event, key, pickedDate, windows, now) {
  // EVENTS_FIND: every choice runs to 05:00 Cyprus time (utils/eventVisibility.js); `windows` is computed once per pass, and
  // the counts below use this same function.
  if (EVENTS_FIND) return !windows || eventInWindows(event, windows, now)
  const range = dateRange(key, pickedDate)
  if (!range) return true
  // Listed at some point inside the range, not only STARTING in it: a festival running today
  // is in "Bugün" (utils/eventVisibility.js, the same rule as the list itself).
  return eventOverlaps(event, range.from, range.to)
}

// Card-level time. Deliberately no all-day heuristic: a 00:00 start is real for
// nightlife, and blanking it would hide the time on exactly the events where it
// matters most. A bare timestamp in admin SQL is a data-entry bug, not a case to
// paper over here — write '2026-08-01 21:00+03', not '2026-08-01 21:00'.
function formatEventTime(start, end) {
  if (!start) return ''
  const opts = { hour: '2-digit', minute: '2-digit' }
  const s = new Date(start)
  const startStr = s.toLocaleTimeString('en-GB', opts)
  if (!end) return startStr
  const e = new Date(end)
  if (s.toDateString() !== e.toDateString()) return startStr
  return `${startStr} – ${e.toLocaleTimeString('en-GB', opts)}`
}

const EVENT_COLUMNS = 'id, title, description, images, start_date, end_date, location, location_url, organizer_name, category, ticket_url, latitude, longitude, price_from, price_text'

function priceLabel(event, lang) {
  if (event.price_text) return event.price_text
  if (EVENTS_FIND && isFreeEvent(event)) return t('evFree', lang)   // a recorded 0 reads "Ücretsiz", not "from ₺0"
  if (event.price_from != null) return `${t('eventPriceFrom', lang)} ₺${event.price_from}`
  return null
}

// Detail date in the APP language (was hardcoded 'en-GB': English month names on every
// locale). formatPetDate is the app's Gregorian-pinned, Intl-checked date formatter; times are
// plain 24h HH:MM, which reads the same in all nine locales.
const hhmm = d => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
function formatEventDate(start, end, lang) {
  if (!start) return ''
  const s = new Date(start)
  const startStr = `${formatPetDate(s, lang)} · ${hhmm(s)}`
  if (!end) return startStr
  const e = new Date(end)
  if (s.toDateString() === e.toDateString()) return `${startStr} – ${hhmm(e)}`
  return `${startStr} – ${formatPetDate(e, lang)} · ${hhmm(e)}`
}

function venueCityLabel(location) {
  if (!location) return ''
  const i = location.lastIndexOf(', ')
  return i === -1 ? location : `${location.slice(0, i)} / ${location.slice(i + 2)}`
}

// Long-form card date, e.g. "22 Ağustos 2026". Locale comes from the app language
// (British order for English) — the month name is spelled out here, so an
// English month on a Turkish screen would read as a bug.
function formatCardDate(start, lang) {
  if (!start) return ''
  return new Date(start).toLocaleDateString(dateLocale(lang),
    { day: 'numeric', month: 'long', year: 'numeric' })
}

function EventCard({ event, lang, onPress, more = 0, onDates }) {
  const img = event.images?.[0]
  const venue = venueCityLabel(event.location)

  return (
    <TouchableOpacity style={s.card} onPress={onPress} activeOpacity={0.88}
      // A screen reader sees the card as one element, so the date list is also an action on it.
      {...(more > 0 && { accessibilityActions: [{ name: 'dates', label: tCount('evMoreDates', more, lang) }], onAccessibilityAction: e => { if (e.nativeEvent.actionName === 'dates') onDates() } })}>
      {img
        // Keyed by card height: Android's expo-image goes blank when a mounted image is resized,
        // which is what switching views does to a card that gains the "+N dates" line.
        ? <RemoteImage key={more > 0 ? 'tall' : 'base'} source={{ uri: img }} style={s.thumb} resizeMode="cover" />
        : <View style={[s.thumb, s.thumbFallback]}>
            <Ionicons name="calendar-outline" size={32} color={colors.border} />
          </View>
      }
      <View style={s.cardBody}>
        {event.category ? (
          <>
            <Text style={s.catLabel} numberOfLines={1}>{categoryLabel(event.category, lang)}</Text>
            <View style={s.divider} />
          </>
        ) : null}
        <Text style={s.cardTitle} numberOfLines={2}>{event.title}</Text>
        <View style={s.divider} />
        {venue ? (
          <View style={s.infoRow}>
            <Ionicons name="location-outline" size={12} color={colors.textSecondary} />
            <Text style={s.infoText} numberOfLines={1}>{venue}</Text>
          </View>
        ) : null}
        <View style={s.infoRow}>
          <Ionicons name="calendar-outline" size={12} color={colors.textSecondary} />
          <Text style={s.infoText} numberOfLines={1}>{formatCardDate(event.start_date, lang)}</Text>
        </View>
        {more > 0 && (
          <TouchableOpacity style={find.moreTag} onPress={onDates} activeOpacity={0.7} hitSlop={find.moreTagSlop}
            accessibilityRole="button" accessibilityLabel={tCount('evMoreDates', more, lang)}>
            <Text style={find.moreTagText} numberOfLines={1}>{tCount('evMoreDates', more, lang)}</Text>
            <Ionicons name="chevron-down" size={12} color={C.primaryDark} />
          </TouchableOpacity>
        )}
        <View style={s.infoRow}>
          <Ionicons name="time-outline" size={12} color={colors.textSecondary} />
          <Text style={s.infoText} numberOfLines={1}>
            {isRunningFromEarlierDay(event)
              ? t('eventOngoingUntil', lang).replace('{date}', ongoingEndLabel(event.end_date, dateLocale(lang)))
              : formatEventTime(event.start_date, event.end_date)}
          </Text>
        </View>
      </View>
    </TouchableOpacity>
  )
}

// ─── Fullscreen image viewer ─────────────────────────────────────────────────

// No pinch-zoom: react-native-gesture-handler is not a dependency of this app and
// adding it would force a native build. Tap / swipe-down / Android back all close.
// PanResponder is core RN, so this whole viewer ships over the air.
function ImageViewer({ images, startIndex, onClose, lang }) {
  const insets = useSafeAreaInsets()
  const [page, setPage] = useState(startIndex)
  const dragY = useRef(new Animated.Value(0)).current

  // The PanResponder is built once, so it would capture the first onClose forever.
  // A ref keeps it pointed at the current one.
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  const responder = useRef(
    PanResponder.create({
      // Axis lock: only claim a clearly vertical drag, so a horizontal swipe still
      // reaches the pager underneath on multi-image events.
      onMoveShouldSetPanResponder: (_, g) =>
        Math.abs(g.dy) > Math.abs(g.dx) * 1.5 && Math.abs(g.dy) > 10,
      onPanResponderMove: (_, g) => { if (g.dy > 0) dragY.setValue(g.dy) },
      onPanResponderRelease: (_, g) => {
        if (g.dy > 120 || g.vy > 0.8) { closeRef.current(); return }
        Animated.spring(dragY, { toValue: 0, useNativeDriver: true }).start()
      },
      onPanResponderTerminate: () => {
        Animated.spring(dragY, { toValue: 0, useNativeDriver: true }).start()
      },
    })
  ).current

  // Backdrop thins out as the poster is dragged away, so the dismiss reads as a
  // gesture rather than a jump cut.
  const backdropOpacity = dragY.interpolate({
    inputRange: [0, 250], outputRange: [1, 0.2], extrapolate: 'clamp',
  })

  return (
    <Modal visible transparent statusBarTranslucent animationType="fade" onRequestClose={onClose}>
      <Animated.View style={[s.viewerBackdrop, { opacity: backdropOpacity }]} />

      <Animated.View
        style={[s.viewerStage, { transform: [{ translateY: dragY }] }]}
        {...responder.panHandlers}
      >
        {images.length > 1 ? (
          <FlatList
            data={images}
            horizontal
            pagingEnabled
            showsHorizontalScrollIndicator={false}
            keyExtractor={(_, i) => String(i)}
            initialScrollIndex={startIndex}
            getItemLayout={(_, i) => ({ length: SCREEN_W, offset: SCREEN_W * i, index: i })}
            onMomentumScrollEnd={e => setPage(Math.round(e.nativeEvent.contentOffset.x / SCREEN_W))}
            renderItem={({ item }) => (
              <TouchableOpacity activeOpacity={1} onPress={onClose}>
                <RemoteImage placeholderColor="transparent" source={{ uri: item }} style={s.viewerImage} resizeMode="contain" />
              </TouchableOpacity>
            )}
          />
        ) : (
          <TouchableOpacity activeOpacity={1} onPress={onClose}>
            <RemoteImage placeholderColor="transparent" source={{ uri: images[0] }} style={s.viewerImage} resizeMode="contain" />
          </TouchableOpacity>
        )}
      </Animated.View>

      <TouchableOpacity
        style={[s.viewerClose, { top: insets.top + 8 }]}
        onPress={onClose}
        hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
        accessibilityRole="button"
        accessibilityLabel={t('uiClose', lang)}
      >
        <Ionicons name="close" size={24} color="#fff" />
      </TouchableOpacity>

      {images.length > 1 && (
        <View style={[s.viewerCounter, { bottom: insets.bottom + 24 }]}>
          <Text style={s.viewerCounterText}>{page + 1} / {images.length}</Text>
        </View>
      )}
    </Modal>
  )
}

// ─── Event Detail ────────────────────────────────────────────────────────────

// Hero aspect clamp. 3:4 stops a very tall poster from eating the whole screen
// before the title is reachable; 16/9 stops a panorama from becoming a letterbox
// strip. Real content sits at 1:1 (66 of the 68 measured partner posters), which is
// also the default below — so the adaptive resize is invisible on almost everything
// and only moves for organizer uploads.
const HERO_MIN_RATIO = 3 / 4
const HERO_MAX_RATIO = 16 / 9

function EventDetailScreen({ event, lang, onBack, onAdNavigate, session, onRequireAccount, onGoingAdded }) {
  const [imgIndex, setImgIndex] = useState(0)
  const [viewerIndex, setViewerIndex] = useState(null)
  const [heroRatio, setHeroRatio] = useState(1)
  const [sharing, setSharing] = useState(false)
  const images = event.images ?? []
  const insets = useSafeAreaInsets()

  // Size the hero to the images themselves so nothing crops AND nothing pillarboxes.
  // The pager is one height, so with several images the container takes the TALLEST
  // (smallest ratio) and the wider ones letterbox inside it — unavoidable with a
  // single-height pager, and moot for partner events, which carry exactly one image.
  // Starting at 1 means the ~97% of events that are square never visibly resize.
  useEffect(() => {
    const urls = event.images ?? []
    if (!urls.length) return
    let cancelled = false
    let smallest = Infinity
    let done = 0
    const settle = () => {
      if (cancelled || ++done < urls.length || !Number.isFinite(smallest)) return
      setHeroRatio(Math.min(HERO_MAX_RATIO, Math.max(HERO_MIN_RATIO, smallest)))
    }
    urls.forEach(uri => {
      Image.getSize(
        uri,
        (w, h) => { if (h > 0) smallest = Math.min(smallest, w / h); settle() },
        settle,   // unreachable image keeps the 1:1 default rather than blocking
      )
    })
    return () => { cancelled = true }
  }, [event.id])

  const hasCoords = event.latitude != null && event.longitude != null
  const price = priceLabel(event, lang)

  function openMaps() {
    if (hasCoords) {
      Linking.openURL(`https://www.google.com/maps/dir/?api=1&destination=${event.latitude},${event.longitude}`)
      return
    }
    if (event.location_url) { Linking.openURL(event.location_url); return }
    if (event.location) Linking.openURL(`https://maps.google.com/?q=${encodeURIComponent(event.location)}`)
  }

  // detail_bottom. A FOOTER on the single-item list rather than an extra child
  // inside the detail body — the body is one long JSX block whose last element is
  // conditional (Buy Ticket, else description, else price row), so appending
  // inside it would mean picking one of those branches to sit under. This seam
  // does not care which branch rendered.
  //
  // EventDetailScreen is defined INSIDE EventsScreen.js, so a file-level allowlist
  // cannot tell this mount from the list's three. The guard pins this wrapper to
  // this function's span; that is why the wrapper exists as its own file. ONE mount,
  // shared by both layouts (the guard counts exactly one).
  const adSlot = (
          <EventsDetailBottomSlot lang={lang} onNavigate={onAdNavigate} />
  )

  // The poster pager, identical in both layouts: measured ratio, contain, never cropped
  // (Gişe Kıbrıs artwork runs edge to edge — see HERO_MIN_RATIO and the thumb note).
  const posterPager = images.length > 0 ? (
              <View>
                <FlatList
                  data={images}
                  horizontal
                  pagingEnabled
                  showsHorizontalScrollIndicator={false}
                  keyExtractor={(_, i) => String(i)}
                  onMomentumScrollEnd={e => {
                    setImgIndex(Math.round(e.nativeEvent.contentOffset.x / SCREEN_W))
                  }}
                  renderItem={({ item, index }) => (
                    <TouchableOpacity
                      activeOpacity={0.9}
                      onPress={() => setViewerIndex(index)}
                      accessibilityRole="imagebutton"
                      accessibilityLabel={images.length > 1 ? `${event.title}, ${index + 1}/${images.length}` : event.title}
                    >
                      <RemoteImage
                        source={{ uri: item }}
                        style={[s.detailImage, { aspectRatio: heroRatio }]}
                        resizeMode="contain"
                      />
                    </TouchableOpacity>
                  )}
                />
                {images.length > 1 && (
                  <View style={s.dotRow}>
                    {images.map((_, i) => (
                      <View key={i} style={[s.dot, i === imgIndex && s.dotActive]} />
                    ))}
                  </View>
                )}
              </View>
  ) : null

  const viewer = viewerIndex != null && (
        <ImageViewer
          lang={lang}
          images={images}
          startIndex={viewerIndex}
          onClose={() => setViewerIndex(null)}
        />
  )

  // Redesign (S4): ADA header above the poster (the poster is partner artwork and keeps its
  // measured, uncropped frame — DetailScaffold's fixed cover photo would crop it), then the
  // white sheet with the category tag, title and InfoRows. Buy Ticket stays where it was,
  // at the end of the body, with the same label and the same openTicketUrl().
  if (REDESIGN) {
    return (
      <PageCanvas>
      <SafeAreaView style={rd.detailSafe} edges={['top']}>
        <KitHeader onBack={onBack} lang={lang}
          actions={EVENTS_SOCIAL ? [{ icon: 'share-outline', onPress: () => setSharing(true), accessibilityLabel: t('evShareA11y', lang) }] : []} />
        <FlatList
          data={[{ key: 'detail' }]}
          keyExtractor={i => i.key}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{ paddingBottom: listBottomPad(insets) }}
          ListFooterComponent={adSlot}
          renderItem={() => (
            <View>
              {posterPager || (
                <View style={rd.posterFallback}>
                  <Ionicons name="calendar-outline" size={56} color={CAT.explore.ink} />
                </View>
              )}
              <View style={rd.sheet}>
                {!!event.category && (
                  <View style={rd.tag}>
                    <Ionicons name="calendar-outline" size={13} color={CAT.explore.ink} />
                    <Text style={rd.tagText} numberOfLines={1}>{categoryLabel(event.category, lang)}</Text>
                  </View>
                )}
                <Text style={rd.title} accessibilityRole="header">{event.title}</Text>
                <View style={rd.rows}>
                  <InfoRow bare icon="business-outline" category="explore" label={t('eventOrganiser', lang)} value={event.organizer_name} />
                  <InfoRow bare icon="calendar-outline" category="explore" label={t('eventDate', lang)} value={formatEventDate(event.start_date, event.end_date, lang)} />
                  <InfoRow bare icon="location-outline" category="explore" label={t('eventLocation', lang)} value={event.location} onPress={openMaps} />
                  <InfoRow bare icon="pricetag-outline" category="explore" label={t('eventPrice', lang)} value={price} divider={false} />
                </View>
                {EVENTS_SOCIAL && (
                  <GoingToggle eventId={event.id} startDate={event.start_date} lang={lang} session={session}
                    onRequireAccount={onRequireAccount} onGoingAdded={onGoingAdded} />
                )}
                {event.description ? (
                  <View style={rd.descBlock}>
                    <Text style={[rd.descTitle, headingFace(lang)]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.5} maxFontSizeMultiplier={2}>{t('aboutThisEvent', lang)}</Text>
                    <Text style={rd.descText}>{event.description}</Text>
                  </View>
                ) : null}
                {event.ticket_url ? (
                  <Button icon="ticket-outline" title={t('eventBuyTicket', lang)} onPress={() => openTicketUrl(event)}
                    fullWidth style={rd.buyBtn} />
                ) : null}
                {EVENTS_SOCIAL && (
                  <Button icon="share-outline" title={t('duyShare', lang)} variant="text" onPress={() => setSharing(true)}
                    fullWidth style={rd.shareBtn} accessibilityLabel={t('evShareA11y', lang)} />
                )}
              </View>
            </View>
          )}
        />
        {viewer}
        {EVENTS_SOCIAL && <ShareSheet item={sharing ? event : null} lang={lang} onClose={() => setSharing(false)} buildUrl={eventShareUrl} bump={bumpEventStat} />}
      </SafeAreaView>
      </PageCanvas>
    )
  }

  return (
    <SafeAreaView style={s.safe} edges={['top']}>
      <View style={s.detailHeader}>
        <BackButton lang={lang} onPress={onBack} />
      </View>

      <FlatList
        data={[{ key: 'detail' }]}
        keyExtractor={i => i.key}
        showsVerticalScrollIndicator={false}
        ListFooterComponent={adSlot}
        renderItem={() => (
          <View>
            {posterPager ? posterPager : (
              <View style={s.detailImageFallback}>
                <Ionicons name="calendar-outline" size={56} color={colors.border} />
              </View>
            )}

            <View style={s.detailBody}>
              <Text style={s.detailTitle}>{event.title}</Text>

              {event.organizer_name ? (
                <View style={s.detailRow}>
                  <View style={s.detailIconWrap}>
                    <Ionicons name="business-outline" size={18} color={colors.primary} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={s.detailRowLabel}>{t('eventOrganiser', lang)}</Text>
                    <Text style={s.detailRowValue}>{event.organizer_name}</Text>
                  </View>
                </View>
              ) : null}

              <View style={s.detailRow}>
                <View style={s.detailIconWrap}>
                  <Ionicons name="calendar-outline" size={18} color={colors.primary} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={s.detailRowLabel}>{t('eventDate', lang)}</Text>
                  <Text style={s.detailRowValue}>{formatEventDate(event.start_date, event.end_date, lang)}</Text>
                </View>
              </View>

              {event.location ? (
                <TouchableOpacity style={s.detailRow} onPress={openMaps} activeOpacity={0.75}>
                  <View style={s.detailIconWrap}>
                    <Feather name="map-pin" size={18} color={colors.primary} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={s.detailRowLabel}>{t('eventLocation', lang)}</Text>
                    <Text style={[s.detailRowValue, { color: colors.primary }]}>{event.location}</Text>
                  </View>
                  <Feather name="external-link" size={14} color={colors.textSecondary} />
                </TouchableOpacity>
              ) : null}

              {price ? (
                <View style={s.detailRow}>
                  <View style={s.detailIconWrap}>
                    <Ionicons name="pricetag-outline" size={18} color={colors.primary} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={s.detailRowLabel}>{t('eventPrice', lang)}</Text>
                    <Text style={s.detailRowValue}>{price}</Text>
                  </View>
                </View>
              ) : null}

              {event.description ? (
                <View style={s.descBlock}>
                  <Text style={s.descTitle}>{t('aboutThisEvent', lang)}</Text>
                  <Text style={s.descText}>{event.description}</Text>
                </View>
              ) : null}

              {event.ticket_url ? (
                <TouchableOpacity style={s.buyBtn} onPress={() => openTicketUrl(event)} activeOpacity={0.85}>
                  <Ionicons name="ticket-outline" size={18} color="#fff" />
                  <Text style={s.buyBtnText}>{t('eventBuyTicket', lang)}</Text>
                  <Feather name="external-link" size={15} color="#fff" />
                </TouchableOpacity>
              ) : null}
            </View>
          </View>
        )}
      />

      {viewer}
    </SafeAreaView>
  )
}

// ─── Events Feed ─────────────────────────────────────────────────────────────

export { EventDetailScreen }

// Redesign: the list sits on the Etkinlikler photo (option B). The detail overlay is rendered
// OUTSIDE this frame, so it keeps its own canvas look and kit colours.
function ListFrame({ children }) {
  return REDESIGN ? <ModuleScreen topic="events">{children}</ModuleScreen> : children
}

// `initialDistrict` is a canonical region slug, set when the user arrives from a
// city-welcome card; it pre-selects the İlçe dropdown. The events table has no district
// column: an event's district is eventRegion() — its coordinates (resolveRegion), else the
// town at the end of its location text (utils/regionFromText.js), so imports without
// coordinates are placed too (36/36 upcoming events resolved on 2026-09-28).
// selectedEvent / onOpenEvent / onCloseEvent are App.js state (openedEvent), like Accommodation's
// openedProperty: the detail is an overlay over the still-mounted list, and App's hardware-back
// chain closes the overlay first — one close function for the button and Android back.
export default function EventsScreen({ onAdNavigate, session, onRequireAccount, onGoingAdded, lang, onBack, initialDistrict = null, selectedEvent = null, onOpenEvent, onCloseEvent, adult = false, onAddEvent = null }) {
  const narrow = useNarrowLayout()
  const [events, setEvents] = useState([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [category, setCategory] = useState('all')
  const [dateFilter, setDateFilter] = useState('all')
  const [pickedDate, setPickedDate] = useState(null)
  const [showDatePicker, setShowDatePicker] = useState(false)
  const [district, setDistrict] = useState(initialDistrict)
  const [query, setQuery] = useState('')          // EVENTS_FIND: search box
  const [freeOnly, setFreeOnly] = useState(false) // EVENTS_FIND: Ücretsiz
  const [viewKey, setViewKey] = useState('all')   // EVENTS_VIEWS: the open view (Tümü / Popüler / Yeni eklenenler); survives opening an event
  const [goingCounts, setGoingCounts] = useState(null)   // EVENTS_VIEWS: Map(event id -> 3 or more going), null = unknown or the read failed
  const [countsEpoch, setCountsEpoch] = useState(0)
  const listRef = useRef(null)
  const [loadError, setLoadError] = useState(false)   // fetch failed → ErrorState, never "no upcoming events"
  const insets = useSafeAreaInsets()
  const now = useEventsNow(EVENTS_FIND)   // EVENTS_FIND: one clock for the whole screen, moved at 00:00 / 05:00 Cyprus time and on return to the app

  const load = useCallback(async () => {
    // Listed until end_date, or 06:00 Cyprus the morning after for events with no end — the
    // same rule as the Home strip (utils/eventVisibility.js).
    const now = new Date()
    const { data, error } = await supabase
      .from('events')
      // EVENTS_FIND: the search reads the translated description. EVENTS_VIEWS: the feed views read created_at, source and last_seen_at.
      .select(EVENTS_FIND ? `${EVENT_COLUMNS}, description_i18n${EVENTS_VIEWS ? ', created_at, source, last_seen_at, is_nightlife' : ''}` : EVENT_COLUMNS)
      .eq('status', 'approved')
      .or(maybeListedFilter(now))
      .order('start_date', { ascending: true })
    setLoadError(!!error)
    setEvents(error ? [] : (data ?? []).filter(e => !isEventOver(e, now)).map(withReadableTitle))
    setLoading(false)
    if (EVENTS_VIEWS) setCountsEpoch(n => n + 1)   // a refresh asks for the going counts again
  }, [])
  const retry = () => { setLoading(true); load() }

  // EVENTS_FIND: ended events drop out as the clock moves; the folded search texts are built once per (events, language); the
  // date windows once per pass. Off: everything below is computed per render exactly as before.
  // A minute tick must not rebuild the folded texts or redraw the list: `live`, `filtered` and the counts keep their previous
  // reference while they hold the same things (useStable).
  const live = useStable(useMemo(() => (EVENTS_FIND ? events.filter(e => !isEventOver(e, now)) : events), [events, now]))
  const index = useMemo(() => (EVENTS_FIND ? indexEvents(live, eventRegion, lang) : null), [live, lang])
  const searched = useMemo(() => (EVENTS_FIND ? searchIndex(index, query) : events), [index, query, events])
  const dateWins = useMemo(() => (EVENTS_FIND ? dateWindows(dateFilter, pickedDate, now) : null), [dateFilter, pickedDate, now])
  // EVENTS_VIEWS: the base set (utils/eventViews.js) and which views exist. Availability comes from the base set alone, so a search
  // or a filter can never make a view disappear. The counts are read once per set of ids (and on refresh); a failed first read hides Popüler.
  const base = useStable(useMemo(() => (EVENTS_VIEWS ? baseSet(events, { now, adult }) : []), [events, now, adult]))
  const fetchCounts = EVENTS_VIEWS ? ids => loadGoingCounts(ids, chunk => supabase.rpc('event_going_counts', { p_ids: chunk })) : null
  const baseIdsKey = useMemo(() => base.map(e => e.id).join(','), [base])
  useEffect(() => {
    if (!EVENTS_VIEWS) return undefined
    if (!baseIdsKey) { setGoingCounts(null); return undefined }
    let active = true
    fetchCounts(baseIdsKey.split(',')).then(c => { if (active && c) setGoingCounts(c) })   // a failed re-read keeps the last good counts
    return () => { active = false }
  }, [baseIdsKey, countsEpoch])
  const newIdx = useMemo(() => (EVENTS_VIEWS ? newShows(base, now) : null), [base, now])
  const views = EVENTS_VIEWS ? availableViews({ popular: popularAvailable(base, goingCounts), fresh: newIdx.keys.size > 0 }) : ['all']
  const activeView = effectiveView(viewKey, views)
  useEffect(() => { if (EVENTS_VIEWS && viewKey !== activeView) setViewKey(activeView) }, [viewKey, activeView])
  const compute = () => {
    const v = composeView({
      searched, view: activeView, base, counts: goingCounts, idx: newIdx, district, regionOf: eventRegion,
      categoryOk: e => matchesCategory(e, category), dateOk: e => matchesDate(e, dateFilter, pickedDate, dateWins, now),
      freeOnly: EVENTS_FIND && freeOnly, isFree: isFreeEvent,
    })
    // İlçe lists only districts that have events; a selected district stays listed even at 0. eventRegion: coordinates first, else
    // the town at the end of the location text. The Ücretsiz chip shows only when something in view is free (it stays while it is on).
    return { ...v, freeAvailable: EVENTS_FIND && v.freeAvailable }
  }
  const memoView = useMemo(() => (EVENTS_FIND ? compute() : null), [searched, activeView, base, goingCounts, newIdx, category, dateWins, now, district, freeOnly, dateFilter, pickedDate])
  const view = EVENTS_FIND ? memoView : compute()
  const filtered = useStable(view.filtered)
  const districtCounts = useStable(view.districtCounts, sameJson)
  const datesById = useStable(view.datesById ?? null, sameJson)
  const [datesOf, setDatesOf] = useState(null)   // EVENTS_VIEWS: the dates (ids) the open "+N tarih" list was opened with
  const openDates = EVENTS_VIEWS ? openDateIds(datesById, datesOf).map(id => events.find(e => e.id === id)).filter(Boolean) : []
  const datesGone = !!datesOf && openDates.length === 0
  useEffect(() => { if (datesGone) setDatesOf(null) }, [datesGone])   // or the list would open by itself when the dates come back
  const freeAvailable = view.freeAvailable

  useEffect(() => { load() }, [load])

  const districtOptions = REGIONS
    .filter(r => districtCounts[r] || r === district)
    .map(r => ({ value: r, label: t(REGION_LABEL_KEY[r], lang), count: districtCounts[r] ?? 0 }))

  // Single date step only — unlike the organizer form, filtering to a day has no
  // time component, so there is no date→time chain here. Android keeps the
  // imperative DateTimePickerAndroid.open call; iOS gets the inline sheet.
  function openDatePicker() {
    if (Platform.OS !== 'android') { setShowDatePicker(true); return }
    DateTimePickerAndroid.open({
      value: pickedDate ?? new Date(),
      mode: 'date',
      display: 'spinner',
      minimumDate: startOfDay(new Date()),
      onChange: (_, selected) => {
        if (!selected) return
        setPickedDate(selected)
        setDateFilter('picked')
      },
    })
  }

  // EVENTS_FIND: when a filter value changes, the chosen pill is scrolled into view once if the row cuts it off. Positions are the
  // pills' own latest layout inside the scroll content (refreshed on every layout), the row's width and offset come from the scroll view.
  const pillPos = useRef({})
  // True while at least 12pt of the dropdown row is hidden behind its right edge: shows the arrow (components/events/RowMore.js).
  const rowMoreState = useRowMore()
  const { ref: rowScroll, view: rowView, more: rowMore } = rowMoreState
  // The row is gone while loading or failed and comes back at its start.
  useEffect(() => { if (loading || loadError) rowView.current.x = 0 }, [loading, loadError])
  const lastFilters = useRef({ category, date: dateFilter + String(pickedDate), district })
  useEffect(() => {
    if (!EVENTS_FIND) return undefined
    const cur = { category, date: dateFilter + String(pickedDate), district }
    const changed = ['category', 'date', 'district'].find(k => cur[k] !== lastFilters.current[k])
    lastFilters.current = cur
    if (!changed) return undefined
    // After the new text has laid out.
    const id = requestAnimationFrame(() => requestAnimationFrame(() => {
      const pos = pillPos.current[changed]
      const { x, w } = rowView.current
      if (pos && w > 0 && (pos.x < x || pos.x + pos.width > x + w)) rowScroll.current?.scrollTo({ x: Math.max(0, pos.x - 16), animated: true })
    }))
    return () => cancelAnimationFrame(id)
  }, [category, dateFilter, pickedDate, district])

  // The three filters, shared by both layouts (legacy: equal-width row; redesign: FilterBar).
  const renderDropdowns = baseItemStyle => {
    // EVENTS_FIND: the pills keep their natural width inside a scrolling row (see findRow); a chosen value stays readable.
    const itemStyle = EVENTS_FIND ? [baseItemStyle, find.item] : baseItemStyle
    const slop = EVENTS_FIND ? find.slop : undefined
    return (<>
                <PillSlot k="category" pos={EVENTS_FIND ? pillPos : null}>
                <FilterDropdown
                  style={itemStyle}
                  hitSlop={slop}
                  label={t('ddCategory', lang)}
                  lang={lang}
                  options={CATEGORIES.filter(c => c.key !== 'all').map(c => ({ value: c.key, label: t(c.labelKey, lang) }))}
                  value={category === 'all' ? null : category}
                  onChange={v => setCategory(v ?? 'all')}
                />
                </PillSlot>
                <PillSlot k="date" pos={EVENTS_FIND ? pillPos : null}>
                <FilterDropdown
                  style={itemStyle}
                  hitSlop={slop}
                  label={t('ddDate', lang)}
                  lang={lang}
                  options={(EVENTS_SOCIAL || EVENTS_FIND ? DATE_FILTERS_SOCIAL : DATE_FILTERS).filter(d => d.key !== 'all').map(d => ({ value: d.key, label: t(d.labelKey, lang) }))}
                  value={dateFilter === 'all' || dateFilter === 'picked' ? null : dateFilter}
                  selectedLabel={dateFilter === 'picked' && pickedDate
                    ? formatPetDate(pickedDate, lang) : null}
                  onChange={v => { setDateFilter(v ?? 'all'); if (v == null) setPickedDate(null) }}
                  extraAction={{ label: t('datePickDate', lang), icon: 'calendar', onPress: openDatePicker }}
                />
                </PillSlot>
                <PillSlot k="district" pos={EVENTS_FIND ? pillPos : null}>
                <FilterDropdown
                  style={itemStyle}
                  hitSlop={slop}
                  label={t('ddDistrict', lang)}
                  lang={lang}
                  options={districtOptions}
                  value={district}
                  onChange={setDistrict}
                />
                </PillSlot>
    </>)
  }

  // EVENTS_FIND: the three dropdowns scroll sideways at their natural width; Ücretsiz stays fixed beside them, same row.
  const findRow = EVENTS_FIND ? (
    <View style={[find.row, !REDESIGN && find.rowLegacy]}>
      <View style={find.scroll}>
        <ScrollView ref={rowScroll} horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
          contentContainerStyle={find.scrollContent} {...rowMoreState.props}>
          {renderDropdowns()}
        </ScrollView>
        {rowMore && <RowMoreArrow onPress={() => rowScroll.current?.scrollToEnd({ animated: true })} lang={lang} />}
      </View>
      {(freeAvailable || freeOnly) && <FreeFilterPill on={freeOnly} onPress={() => setFreeOnly(f => !f)} lang={lang} style={find.free} />}
    </View>
  ) : null

  // EVENTS_VIEWS: Tümü · Popüler · Yeni eklenenler, directly above the dropdown row; no row when there is nothing to switch to.
  const openView = k => { setViewKey(k); listRef.current?.scrollToOffset({ offset: 0, animated: false }) }
  const viewLabel = k => t(k === 'all' ? 'filterAll' : k === 'popular' ? 'evViewPopular' : 'evViewNew', lang)
  const viewRow = EVENTS_VIEWS && views.length > 1
    ? <EventViewRow views={views.map(k => ({ key: k, label: viewLabel(k) }))} active={activeView} onChange={openView} lang={lang} />
    : null

  const findBar = EVENTS_FIND
    ? <EventFindBar query={query} onQuery={setQuery} lang={lang} style={REDESIGN ? undefined : { paddingHorizontal: 0, marginBottom: 12 }} />
    : null
  // Any active search or filter that finds nothing gets the way out; with no upcoming events at all it stays the plain empty state.
  const filtersActive = EVENTS_FIND && (hasSearch(query) || freeOnly || category !== 'all' || !!district || dateFilter !== 'all' || activeView !== 'all')
  const searchEmpty = EVENTS_FIND && !loadError && filtered.length === 0 && filtersActive && live.length > 0
  const wayOut = () => {
    setQuery(''); setFreeOnly(false); setCategory('all'); setDistrict(null); setPickedDate(null); setViewKey('all')
    setDateFilter(wayOutDateFilter(live, now))   // this week, or everything upcoming when this week is empty
  }

  // list_top / list_bottom / list_inline: ONE mount each (the guard counts exactly one per
  // wrapper in this file), shared by both layouts.
  // ⚠ top and bottom are GATED ON A NON-EMPTY FEED, and that is not a nicety. `filtered` goes
  //   to zero two ways here — a category/date filter that matches nothing, and a feed with
  //   no approved rows at all. An ad sitting above "no upcoming events" is worse than no ad:
  //   it is the only content on the screen, so the screen becomes an advert with an apology under it.
  const topSlot = feedAdsAllowed(filtered.length)
    ? <EventsListTopSlot lang={lang} onNavigate={onAdNavigate} />
    : null
  // The list already reserves insets+96 below its content for a FAB that is not visible on
  // this screen, so the space exists without retuning it.
  const bottomSlot = filtered.length > 0
    ? <EventsListBottomSlot lang={lang} onNavigate={onAdNavigate} />
    : null
  const inlineSlot = <EventsListInlineSlot lang={lang} onNavigate={onAdNavigate} />

  async function onRefresh() {
    setRefreshing(true)
    await load()
    setRefreshing(false)
  }

  return (
    <View style={s.root}>
    <ListFrame>
    <SafeAreaView style={s.safe} edges={['top']}>
      {REDESIGN ? (
        <View>
          <KitHeader onBack={onBack} title={t('eventsTitle', lang)} lang={lang} adaHeading />
          {/* Events organiser (EVENTS_ORGANISER): a quiet text button, never a floating one. App passes null when this account must not see it. */}
          {!!onAddEvent && (
            <TouchableOpacity style={[find.addEvent, narrow && find.addEventBelow]} onPress={onAddEvent} activeOpacity={0.7} accessibilityRole="button" accessibilityLabel={t('evOrgAddEvent', lang)}>
              <Text style={find.addEventText} numberOfLines={2}>{t('evOrgAddEvent', lang)}</Text>
            </TouchableOpacity>
          )}
        </View>
      ) : (<>
      <PageBackground topic="events" />
      <ScreenHeader onBack={onBack} title={t('eventsTitle', lang)} lang={lang} />
      </>)}
      {/* Fixed above the list (FilterBar is flexShrink 0); same three filters, same meaning. */}
      {REDESIGN && !loading && !loadError && (EVENTS_FIND ? <>{viewRow}{findRow}</> : <FilterBar>{renderDropdowns()}</FilterBar>)}
      {REDESIGN && !loading && !loadError && findBar}

      {loading ? (
        REDESIGN
          ? <View style={rd.skeletons}>{[0, 1, 2].map(i => <CardSkeleton key={i} height={CARD_H} />)}</View>
          : <View style={s.center}><ActivityIndicator color={colors.primary} size="large" /></View>
      ) : (
        <FlatList
          ref={listRef}
          data={filtered}
          keyExtractor={e => e.id}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps={EVENTS_FIND ? 'handled' : undefined}
          keyboardDismissMode={EVENTS_FIND ? 'on-drag' : undefined}
          contentContainerStyle={[s.listContent, { paddingBottom: insets.bottom + 96 }]}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />}
          ListHeaderComponent={REDESIGN ? (
            <View>
              <InfoBanner icon="calendar-outline" category="explore" message={t('eventsSubtitle', lang)} style={rd.banner} />
              {topSlot}
            </View>
          ) : (
            <View>
              <MascotIntroCard
                module="events"
                subtitle={t('eventsSubtitle', lang)}
                style={s.introCard}
              />
              {/* Three dropdowns side by side (replacing the chip rows and the City Welcome
                  district pill — that entry now simply pre-selects İlçe). Selections are screen
                  state, so they survive opening an event and coming back (overlay). */}
              {EVENTS_FIND ? <>{viewRow}{findRow}</> : (
                <View style={s.ddRow}>
                  {renderDropdowns(s.ddItem)}
                </View>
              )}
              {findBar}
              {/* list_top, INSIDE the existing header so it scrolls with the chips. */}
              {topSlot}
            </View>
          )}
          ListFooterComponent={bottomSlot}
          ListEmptyComponent={
            loadError ? <ErrorState lang={lang} onRetry={retry} />
            : searchEmpty ? (
              <EmptyState icon="search-outline" category="explore" title={t('evSearchEmpty', lang)}
                action={{ label: t('evSearchEmptyTap', lang), onPress: wayOut, wrap: true }} />
            )
            : REDESIGN ? <EmptyState icon="calendar-outline" category="explore" title={t('noUpcomingEvents', lang)} />
            : <View style={s.emptyWrap}>
              <View style={s.emptyCard}>
                <Ionicons name="calendar-outline" size={48} color={colors.border} style={{ marginBottom: 12 }} />
                <Text style={s.emptyText}>{t('noUpcomingEvents', lang)}</Text>
              </View>
            </View>
          }
          renderItem={({ item, index }) => (
            // list_inline — ONCE, after the 8th card. A point, not a modulus.
            <>
              <EventCard event={item} lang={lang} onPress={() => onOpenEvent?.(item)} more={EVENTS_VIEWS ? (datesById?.[item.id]?.length ?? 1) - 1 : 0}
                onDates={() => setDatesOf(datesById?.[item.id] ?? null)} />
              {index === 7 && inlineSlot}
            </>
          )}
        />
      )}

      {/* iOS gets an inline sheet; Android is handled imperatively in
          openDatePicker. This Modal covers the Ask Oli FAB while open, which is
          the accepted trade for a picker (see the SheetOverlay convention). */}
      {showDatePicker && Platform.OS === 'ios' && (
        <Modal transparent animationType="fade" onRequestClose={() => setShowDatePicker(false)}>
          <TouchableOpacity style={s.pickerBackdrop} activeOpacity={1} onPress={() => setShowDatePicker(false)} />
          <View style={s.pickerSheet}>
            <View style={s.pickerSheetHeader}>
              <Text style={s.pickerSheetTitle}>{t('datePickDate', lang)}</Text>
              <TouchableOpacity onPress={() => setShowDatePicker(false)}>
                <Text style={s.pickerDoneText}>{t('done', lang)}</Text>
              </TouchableOpacity>
            </View>
            <DateTimePicker
              value={pickedDate ?? new Date()}
              mode="date"
              display="spinner"
              minimumDate={startOfDay(new Date())}
              onChange={(_, date) => {
                if (!date) return
                setPickedDate(date)
                setDateFilter('picked')
              }}
              style={{ alignSelf: 'stretch' }}
            />
          </View>
        </Modal>
      )}
    </SafeAreaView>
    </ListFrame>

    {/* Sibling of the SafeAreaView, not a child: absolute children offset from the
        parent's PADDING box, so nesting this inside edges={['top']} would apply the
        top inset here and again in EventDetailScreen's own SafeAreaView. Rendering
        the detail over the list instead of in place of it is the whole fix for the
        lost scroll position — the FlatList is never unmounted, so its native scroll
        offset survives the round trip. */}
    {EVENTS_VIEWS && (
      <EventDatesSheet dates={openDates} lang={lang} timeLabel={e => formatEventTime(e.start_date, e.end_date)}
        onClose={() => setDatesOf(null)} onPick={e => { setDatesOf(null); onOpenEvent?.(e) }} />
    )}
    {selectedEvent && (
      <View style={s.detailOverlay}>
        {REDESIGN && <SplashStatusBar style="dark" />}
        <EventDetailScreen event={selectedEvent} lang={lang} onBack={() => onCloseEvent?.()} onAdNavigate={onAdNavigate}
          session={session} onRequireAccount={onRequireAccount} onGoingAdded={onGoingAdded} />
      </View>
    )}
    </View>
  )
}

// EVENTS_FIND: each pill reports where it sits in the scrolling row, so a chosen value can be brought into view. Module-level: a
// component defined inside the screen would remount its dropdown (and close its sheet) on every render.
function PillSlot({ k, pos, children }) {
  // The vertical room (padding, cancelled by the negative margin) is on the wrapper: on Android a child's hitSlop is cut off at its
  // parent's edge, so the 44 dp target needs the parent to be that tall. The row looks the same.
  return pos ? <View style={{ paddingVertical: 5, marginVertical: -5 }} onLayout={ev => { pos.current[k] = ev.nativeEvent.layout }}>{children}</View> : children
}

// EVENTS_FIND: the dropdown row. The pills scroll (natural width, never squeezed); Ücretsiz is fixed at the right.
const find = StyleSheet.create({
  row:        { flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: space[8] },
  rowLegacy:  { marginBottom: 4 },
  scroll:     { flex: 1 },
  scrollContent: { flexDirection: 'row', alignItems: 'center', gap: space[8], paddingLeft: 16, paddingRight: 8, paddingVertical: 8 },
  item:       { flexShrink: 0 },
  slop:       { top: 5, bottom: 5, left: 0, right: 0 },
  free:       { marginRight: 16 },
  // The header's frosted pill (IconButton 'frosted'): readable over a module photo scrim as well as on the canvas.
  addEvent:   { position: 'absolute', right: 12, top: 6, maxWidth: '32%', minHeight: 44, paddingHorizontal: 14, justifyContent: 'center', alignItems: 'center', borderRadius: radii.pill, backgroundColor: 'rgba(255,255,255,0.94)' },
  // Beside the title there is no room for both on a narrow screen (German, 320dp): the pill takes the next line.
  addEventBelow: { position: 'relative', right: 0, top: 0, maxWidth: '80%', alignSelf: 'flex-end', marginRight: 12, marginBottom: 4 },
  addEventText: { ...scale.chip, color: C.primaryDark, textAlign: 'center' },
  // Its own line under the date (indent = icon 12 + gap 5), so a long month is never cut off. 28 high + 8 above and below = 44.
  moreTag:    { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 3, marginLeft: 17, marginTop: 4, marginBottom: 2,
                paddingHorizontal: 10, paddingVertical: 5, borderRadius: 14, maxWidth: '100%', backgroundColor: colors.primaryLight },
  moreTagText: { flexShrink: 1, fontSize: 12, lineHeight: 18, fontFamily: 'Inter_600SemiBold', color: C.primaryDark },
  moreTagSlop: { top: 8, bottom: 8, left: 10, right: 16 },
})

const legacy = StyleSheet.create({
  root:               { flex: 1, backgroundColor: colors.bg },
  safe:               { flex: 1, backgroundColor: colors.bg },
  // zIndex AND elevation: Android can draw by elevation instead of paint order, and
  // the list underneath is full of elevation-3 cards that would punch through.
  detailOverlay:      { ...StyleSheet.absoluteFillObject, backgroundColor: colors.bg,
                        zIndex: 10, elevation: 10 },
  center:             { flex: 1, justifyContent: 'center', alignItems: 'center' },
  // paddingBottom is applied inline from the safe-area inset — see the FlatList.
  listContent:        { paddingHorizontal: 16, gap: space[12] },

  // Filter chips
  introCard:          { marginBottom: 16 },
  ddRow:              { flexDirection: 'row', gap: 8, paddingHorizontal: 16, marginBottom: 12 },
  ddItem:             { flex: 1 },
  districtPill:       { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start',
                        backgroundColor: colors.primaryLight, borderRadius: 20,
                        paddingHorizontal: 12, paddingVertical: 7, marginBottom: 10 },
  districtPillText:   { fontSize: 12, fontFamily: 'Inter_700Bold', color: colors.primary },
  districtPillClear:  { fontSize: 12, fontFamily: 'Inter_400Regular', color: colors.textSecondary },
  // Negative margin cancels listContent's 16pt inset so the row bleeds to the
  // screen edge — the half-cut chip is what signals there is more to scroll.
  filterScroll:       { flexGrow: 0, flexShrink: 0, marginHorizontal: -16 },
  filterScrollSecond: { flexGrow: 0, flexShrink: 0, marginHorizontal: -16, marginTop: 8 },
  filterRow:          { flexDirection: 'row', gap: 8, paddingTop: 4, paddingHorizontal: 16 },
  chip:               { paddingHorizontal: 14, paddingVertical: 7, borderRadius: 20,
                        backgroundColor: colors.cardBg, borderWidth: 1.5, borderColor: colors.border },
  chipWithIcon:       { flexDirection: 'row', alignItems: 'center', gap: 5 },
  chipActive:         { backgroundColor: colors.primaryLight, borderColor: colors.primary },
  // ...ellipsizeSlack: RN cuts a single-line Text whose string fits its box exactly, and
  // five of these chips did — catSports, catFamily, catOther, catNightlife, dateThisWeek,
  // all measured needs == box to the decimal. constants/theme.js carries the measurement.
  // One edit covers all five: every chip renders [s.chipText, active && s.chipTextActive],
  // so chipText is always applied, and chipTextActive sets no padding to override it.
  chipText:           { ...ellipsizeSlack, fontSize: 13, fontFamily: 'Inter_400Regular', color: colors.textSecondary },
  chipTextActive:     { fontFamily: 'Inter_700Bold', color: colors.primary },

  // Date picker sheet (iOS) — mirrors the OrganizerScreen picker.
  pickerBackdrop:     { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.4)' },
  pickerSheet:        { position: 'absolute', bottom: 0, left: 0, right: 0, backgroundColor: colors.cardBg,
                        borderTopLeftRadius: 20, borderTopRightRadius: 20, paddingBottom: 32 },
  pickerSheetHeader:  { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
                        paddingHorizontal: 16, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: colors.border },
  pickerSheetTitle:   { fontSize: 15, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
  pickerDoneText:     { fontSize: 15, fontFamily: 'Inter_700Bold', color: colors.primary },

  // Card — horizontal: square poster flush left, content column right.
  // minHeight keeps every card the same height in the list even when a row is
  // missing its category or location, so the thumbnail column stays even and
  // square. Content sums to 158 (20 padding + 16 label + 11 rule + 40 title
  // + 11 rule + 60 rows), 2pt inside CARD_H.
  card:               { flexDirection: 'row', backgroundColor: colors.cardBg, borderRadius: 20,
                        overflow: 'hidden', minHeight: CARD_H, ...shadow },
  // Square container to match the sources. MEASURED, not assumed: 66 of the 68
  // readable Gişe Kıbrıs posters are exactly 1:1, two are 3:4 — none are portrait,
  // so a stretched non-square container would cover-crop ~15% off each side of
  // almost every poster, and poster text runs edge to edge.
  // alignSelf: 'stretch' rather than a fixed height, so if accessibility font
  // scaling pushes the content past CARD_H the thumbnail grows with the card and
  // crops slightly instead of leaving a white gap under itself.
  thumb:              { width: THUMB_W, alignSelf: 'stretch' },
  thumbFallback:      { backgroundColor: colors.bg, justifyContent: 'center', alignItems: 'center' },
  cardBody:           { flex: 1, paddingHorizontal: 13, paddingVertical: 10, justifyContent: 'center' },
  // No textTransform: 'uppercase' — it mangles Turkish ("Diğer" → "DIĞER", not
  // "DİĞER") and Greek accents. letterSpacing carries the same small-label read
  // across all nine locales.
  catLabel:           { fontSize: 11, lineHeight: 16, fontFamily: 'Inter_700Bold',
                        color: colors.primary, letterSpacing: 0.6 },
  divider:            { height: 1, backgroundColor: colors.border, marginVertical: 5 },
  // minHeight reserves both lines so a one-line title does not shorten the card.
  cardTitle:          { fontSize: 14, lineHeight: 20, minHeight: 40,
                        fontFamily: 'Inter_700Bold', color: colors.textPrimary },
  infoRow:            { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 3 },
  infoText:           { fontSize: 11.5, lineHeight: 17, fontFamily: 'Inter_400Regular',
                        color: colors.textSecondary, flex: 1 },

  // Detail
  detailHeader:       { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingTop: 8, paddingBottom: 8 },
  // No fixed height — aspectRatio is set inline from the measured image, and
  // resizeMode is contain, so the poster is never cropped. backgroundColor is the
  // ground for the residual letterbox when a pager holds mixed ratios.
  detailImage:        { width: SCREEN_W, backgroundColor: colors.bg },
  detailImageFallback:{ height: 200, backgroundColor: colors.bg, justifyContent: 'center', alignItems: 'center' },
  dotRow:             { flexDirection: 'row', justifyContent: 'center', gap: 6, paddingVertical: 10 },
  dot:                { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.fieldBorder },
  dotActive:          { backgroundColor: colors.primary, width: 18 },
  detailBody:         { padding: 20 },
  detailTitle:        { fontSize: 24, fontFamily: 'Inter_700Bold', color: colors.textPrimary, letterSpacing: -0.5, marginBottom: 20, lineHeight: 30 },
  detailRow:          { flexDirection: 'row', alignItems: 'flex-start', gap: 12, marginBottom: 16 },
  detailIconWrap:     { width: 36, height: 36, borderRadius: 10, backgroundColor: colors.primaryLight, justifyContent: 'center', alignItems: 'center' },
  detailRowLabel:     { fontSize: 11, fontFamily: 'Inter_700Bold', color: colors.textSecondary, letterSpacing: 0.4, marginBottom: 2 },
  detailRowValue:     { fontSize: 14, fontFamily: 'Inter_400Regular', color: colors.textPrimary, lineHeight: 20 },
  descBlock:          { marginTop: 8, padding: 16, backgroundColor: colors.bg, borderRadius: 14 },
  descTitle:          { fontSize: 13, fontFamily: 'Inter_700Bold', color: colors.textSecondary, letterSpacing: 0.4, marginBottom: 8 },
  descText:           { fontSize: 15, fontFamily: 'Inter_400Regular', color: colors.textPrimary, lineHeight: 22 },

  // Fullscreen viewer
  viewerBackdrop:     { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.94)' },
  viewerStage:        { flex: 1, justifyContent: 'center' },
  viewerImage:        { width: SCREEN_W, height: SCREEN_H },
  viewerClose:        { position: 'absolute', right: 16, width: 40, height: 40, borderRadius: 20,
                        backgroundColor: 'rgba(255,255,255,0.16)', justifyContent: 'center', alignItems: 'center' },
  viewerCounter:      { position: 'absolute', alignSelf: 'center', backgroundColor: 'rgba(0,0,0,0.55)',
                        borderRadius: 14, paddingHorizontal: 12, paddingVertical: 6 },
  viewerCounterText:  { fontSize: 13, lineHeight: 19, fontFamily: 'Inter_700Bold', color: '#fff' },

  // Buy Ticket CTA
  buyBtn:             { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
                        backgroundColor: colors.primary, borderRadius: 14, paddingVertical: 15, marginTop: 20, ...shadow },
  buyBtnText:         { fontSize: 16, fontFamily: 'Inter_700Bold', color: '#fff', letterSpacing: 0.2 },

  // Empty
  emptyWrap:          { flex: 1, justifyContent: 'center', alignItems: 'center', paddingTop: 80 },
  emptyCard:          { backgroundColor: colors.cardBg, borderRadius: 16, paddingHorizontal: 24, paddingVertical: 20, alignItems: 'center', ...shadow },
  emptyText:          { fontSize: 15, fontFamily: 'Inter_400Regular', color: colors.textSecondary, textAlign: 'center' },
})

// Redesign. Card GEOMETRY is unchanged (CARD_H, the square poster THUMB_W): the poster is
// partner artwork, so only ADA chrome — surface, radius, type, label colour — moves to tokens.
const rd = StyleSheet.create({
  root:          { flex: 1, backgroundColor: C.canvas },
  safe:          { flex: 1, backgroundColor: 'transparent' },
  detailOverlay: { ...StyleSheet.absoluteFillObject, backgroundColor: C.pageBase, zIndex: 10, elevation: 10 },
  card:          { flexDirection: 'row', backgroundColor: 'rgba(255,255,255,0.93)', borderRadius: 20,
                   overflow: 'hidden', minHeight: CARD_H, ...elevation.card },
  thumbFallback: { backgroundColor: CAT.explore.bg, justifyContent: 'center', alignItems: 'center' },
  catLabel:      { ...type.caption, fontFamily: 'Inter_600SemiBold', lineHeight: 16, color: CAT.explore.ink, letterSpacing: 0.4 },
  divider:       { height: 1, backgroundColor: C.divider, marginVertical: 5 },
  cardTitle:     { ...type.rowTitle, minHeight: 40, color: C.textPrimary },
  infoText:      { ...type.meta, lineHeight: 17, color: C.textSecondary, flex: 1 },
  detailImage:   { width: SCREEN_W, backgroundColor: 'transparent' },
  dotActive:     { backgroundColor: C.primary, width: 18 },

  skeletons:     { paddingHorizontal: space[16], paddingTop: space[8], gap: space[12] },
  // One-line strip, not a card: 12/8 keeps the first event higher on the screen.
  banner:        { marginBottom: 0, paddingHorizontal: space[12], paddingVertical: space[8] },
  detailSafe:    { flex: 1 },
  posterFallback:{ height: 200, backgroundColor: 'transparent', justifyContent: 'center', alignItems: 'center' },
  sheet:         { backgroundColor: C.card, borderTopLeftRadius: radii.sheet, borderTopRightRadius: radii.sheet,
                   paddingHorizontal: 20, paddingTop: 20, paddingBottom: 24, minHeight: 300 },
  tag:           { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 5, borderRadius: radii.pill,
                   paddingHorizontal: 10, paddingVertical: 4, marginBottom: 8, backgroundColor: CAT.explore.bg },
  tagText:       { ...type.meta, fontFamily: 'Inter_600SemiBold', color: CAT.explore.ink },
  title:         { ...type.detailTitle, color: C.textPrimary },
  rows:          { marginTop: 12 },
  // No box, but the box's exact height and text width: "Bilet al" below must not move (Berke, 2026-12-25).
  // 12 above + 4 under the 26pt title add up to the same height as the old 16 + 20 + 6. The title shrinks to stay
  // on one line: a second line (German, Greek, French at larger text) would push the button down.
  descBlock:     { marginTop: 16 - StyleSheet.hairlineWidth, paddingTop: 12, paddingBottom: 16,
                   borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: C.divider },
  descTitle:     { ...scale.heading, color: C.textPrimary, marginBottom: 4 },
  descText:      { ...type.body, color: C.textPrimary, paddingRight: 32 },
  buyBtn:        { marginTop: 20 },
  shareBtn:      { marginTop: 12 },
})

const s = REDESIGN
  ? { ...legacy, root: rd.root, safe: rd.safe, detailOverlay: rd.detailOverlay, card: rd.card,
      thumbFallback: rd.thumbFallback, catLabel: rd.catLabel, divider: rd.divider, cardTitle: rd.cardTitle,
      infoText: rd.infoText, detailImage: rd.detailImage, dotActive: rd.dotActive }
  : legacy
