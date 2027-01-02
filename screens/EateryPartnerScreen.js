import { Fragment, useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback, memo } from 'react'
import { StatusBar } from 'expo-status-bar'
import { View, Text, ScrollView, Animated, Linking, Modal, Pressable, AppState, StyleSheet, useWindowDimensions } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { t } from '../constants/i18n'
import { REGION_LABEL_KEY } from '../constants/regions'
import {
  EATERY_CATEGORY_KEY, eateryContacts, eateryMenuUrl, eateryMenuSections, eateryPhotos, eateryWeek,
  eateryOpenStatus, eateryOpenState, eateryReopenText, eateryOrderClosed, formatPrice, eateryOrderable, eateryOrderDigits, eateryOrdersByWhatsapp, eateryListMode, buildOrderMessage, orderWhatsAppUrl, orderTotal, serverOrderLines, orderCheck, orderErrorKind, autoErrorKind, autoOrderBlocked, autoOrderUnplaced, orderAgeGate, eateryAdultItemsOk, orderRpcArgs, placeOrderArgs, orderExpected, normalizeOrderPhone, formatPhone, orderMode, basketLines, eateryItemOptions, deliveryReady, eateryPartnerBack, editorStartStep, deliveryFromEntry, EMPTY_DELIVERY_ADDRESS, BANNER_BAR_ROW, bannerContentPad, eateryBannerOn,
} from '../constants/eatery'
import { colors, font, type, radii, space, motion, listBottomPad, withAlpha, press } from '../constants/theme'
import { ScreenHeader, Card, Button, RemoteImage, PageCanvas } from '../components/ui'
import { EateryLogo, PlaceholderTag, PlaceholderFrame, PhotoPager, OpenChip, eateryImageUrl, useReduceMotion } from '../components/EateryBits'
import { logContactEvent, newId } from '../utils/logContactEvent'
import { openEaterySite } from '../utils/eaterySite'
import { supabase, isGuest } from '../lib/supabase'
import { sendAs } from '../utils/sendAs'
import { IS_PREVIEW, EATERY_DEMO, CONTACT_LOGGING, partnerContactNumbers, effectiveWhatsapp, useBasket, changeQty, setLine, lineKey, dishQty, dishUsesSheet, clearAll, undo, dropSnapshot } from '../utils/eateryBasket'
import { loadBook, setLastUsed, loadPickupPhone, savePickupPhone, clearPickupPhone, watchSender } from '../utils/eateryAddress'
import { basketPhoneText } from '../utils/eateryAddressCore'
import { QtyStepper, DishAddButton, DishOptionsSheet, OrderBar, BasketPage, SiteHandoff } from '../components/EateryOrder'
import AddressEditor from '../components/AddressEditor'
import EateryOrderStatusList from '../components/EateryOrderStatus'
import { rememberAutoOrder, hideAutoOrder, autoRequestId, autoAnswerWasLost, settleAutoAttempt } from '../utils/eateryAutoOrders'
import { QuizPage, PartnerQuizBanner } from '../components/EateryQuiz'
import { quizHasMains, partnerQuizConfig } from '../constants/eateryQuiz'
import { haptic } from '../components/ui'
import Snackbar from '../components/Snackbar'
import { BannerPhoto, BannerBar, BannerHead, BAR_SOLID_AT } from '../components/EateryBanner'

// ─── Yeme-İçme: one partner, in full ────────────────────────────────────────
// Contact buttons are stacked full width: Button truncates its label to one line, and a two-column
// grid leaves "Web sitesi" / "Wegbeschreibung" ~68pt at 320dp.
// Everything comes from the row (constants/eatery.js decides what is empty): a section with
// nothing behind it is absent, never degraded. Fixture partners (partner.placeholder) are labelled
// and NEVER log a contact tap or take an order. Order via WhatsApp: a dish with a price gets a quantity control, the
// basket (in memory, utils/eateryBasket.js) becomes ONE Turkish wa.me message; ADA takes no payment and keeps nothing.

const HANDOFF_MS = 2800   // owner-demo hand-off screen: long enough to read the lines, short enough not to feel stuck
const HANDOFF_FADE_MS = 400

const CONTACT_UI = {
  call:     { icon: 'call-outline',      labelKey: 'petHotelCall',       variant: 'primary' },
  whatsapp: { icon: 'logo-whatsapp',     labelKey: 'petHotelWhatsApp',   variant: 'secondary' },
  website:  { icon: 'globe-outline',     labelKey: 'petHotelWebsite',    variant: 'secondary' },
  maps:     { icon: 'navigate-outline',  labelKey: 'petHotelDirections', variant: 'secondary' },
}

function HoursBlock({ week, lang }) {
  return (
    <View>
      {week.map(d => (
        <View key={d.day} style={s.hourRow} {...(d.oneOff ? { accessible: true, accessibilityLabel: `${t(d.labelKey, lang)}, ${t('eateryClosedOneOff', lang)}` } : null)}>
          <View style={s.hourDayBox}>
            <Text style={[s.hourDay, d.today && s.hourToday]}>{t(d.labelKey, lang)}</Text>
            {d.today && !d.oneOff && <View style={s.todayTag}><Text style={s.todayTagText}>{t('dateToday', lang)}</Text></View>}
          </View>
          {d.oneOff ? (
            <Text style={[s.hourVal, s.hourValWrap]}>
              <Text style={s.oneOffText}>{t('eateryClosedOneOff', lang)}</Text>
              {!!d.text && <Text style={s.struck}>{'  '}{d.text}</Text>}
            </Text>
          ) : (
            <Text style={[s.hourVal, d.today && s.hourToday]}>{d.text || t('towingClosed', lang)}</Text>
          )}
        </View>
      ))}
    </View>
  )
}

// The quiz hand-off cue: a primaryLight wash that fades in, holds, fades out (1.2 s in all). Reduced motion keeps the cue
// but drops the fade: a static wash for the same 1.2 s. Mounted only while marked, behind the row.
const MARK_MS = 1200
function FocusMark({ reduce }) {
  const op = useRef(new Animated.Value(reduce ? 1 : 0)).current
  useEffect(() => {
    if (reduce) return
    const a = Animated.sequence([
      Animated.timing(op, { toValue: 1, duration: motion.fast, useNativeDriver: true }),
      Animated.delay(MARK_MS - motion.fast - motion.base),
      Animated.timing(op, { toValue: 0, duration: motion.base, useNativeDriver: true }),
    ])
    a.start()
    return () => a.stop()
  }, [])
  return <Animated.View pointerEvents="none" style={[s.focusMark, { opacity: op }]} />
}

const SNACK_ABOVE_BAR = 150   // clears the pinned order bar / Sepetim footer (stacked bar at font scale 1.3 is the tallest)
const THUMB = 64
const SHOW_SECTION_COUNT = false  // "Nachos · 3": muted dish count beside a section title
const TAB_SCROLL_OFFSET = 8       // a section is "current" once its top is within this of the pinned tab row

// A dish photo is partner content: shown as sent (contain), never cropped. A file that fails to load
// calls onFail and the row drops back to text-only. A Preview fixture dish draws the labelled frame.
function DishThumb({ item, name, lang, reduce, onOpen, onFail }) {
  const uri = eateryImageUrl(item.photoPath)
  const [loaded, setLoaded] = useState(false)
  const ready = !uri || loaded   // opens only once the image is on screen: the viewer never starts on an unloaded file
  return (
    <Pressable style={({ pressed }) => [s.thumb, pressed && { opacity: press.small }]} onPress={ready ? onOpen : undefined}
      accessibilityRole="button" accessibilityState={{ disabled: !ready }}
      accessibilityLabel={t('eateryDishPhotoOpen', lang).replace('{name}', () => name)}>
      {uri
        ? <RemoteImage source={{ uri }} resizeMode="contain" style={s.fill} placeholderColor={colors.card}
            onLoad={() => setLoaded(true)} onError={onFail} transition={reduce ? 0 : 200} accessibilityIgnoresInvertColors />
        : <PlaceholderFrame lang={lang} compact style={s.fill} />}
    </Pressable>
  )
}

// Name and price keep their places in every row (name left, price on the right edge); a row with a
// photo only gains a leading thumbnail, a row without one is exactly the text-only row.
const MenuItemRow = memo(function MenuItemRow({ item, lang, reduce, failed, onFail, onOpenPhoto, ordering, qty, sheet, onQty, onOptions, phone }) {
  const price = formatPrice(item.price, item.currency, lang)
  const hasPhoto = !failed && (!!item.photoPath || item.photoPlaceholder)
  const row = (
    <View style={s.itemRow}>
      {hasPhoto && <DishThumb item={item} name={item.name} lang={lang} reduce={reduce} onOpen={() => onOpenPhoto(item)} onFail={() => onFail(item.id)} />}
      <View style={s.itemText}>
        <Text style={s.itemName}>{item.name}</Text>
        {!!item.description && <Text style={s.itemDesc}>{item.description}</Text>}
      </View>
      {price ? <Text style={s.itemPrice}>{price}</Text> : <Text style={s.itemPricePending}>{t('eateryPricePending', lang)}</Text>}
    </View>
  )
  if (!ordering || !eateryOrderable(item)) return row
  return (
    <View>
      {row}
      <View style={s.itemOrder}>
        {sheet
          ? <DishAddButton name={item.name} count={qty} onPress={() => onOptions(item)} lang={lang} mode={phone ? 'phone' : undefined} />
          : <QtyStepper id={item.id} name={item.name} qty={qty} onQty={onQty} lang={lang} mode={phone ? 'phone' : undefined} />}
      </View>
    </View>
  )
})

// Own memo component: an active-tab change re-renders this row only, never the 46 dish rows.
// Tab positions inside the row are measured with measureLayout when the active tab changes.
const SectionTabs = memo(function SectionTabs({ titles, active, onSelect, onMeasure, reduce }) {
  const scrollRef = useRef(null)
  const tabRefs = useRef([])
  const tabsViewW = useRef(0)
  useEffect(() => {
    const tab = tabRefs.current[active]
    const inner = scrollRef.current?.getInnerViewRef?.()
    if (!tab || !inner || tabsViewW.current === 0) return
    tab.measureLayout(inner, (x, _y, w) => {
      scrollRef.current?.scrollTo({ x: Math.max(0, x + w / 2 - tabsViewW.current / 2), animated: !reduce })
    }, () => {})
  }, [active, reduce])
  return (
    <View style={s.tabsWrap} onLayout={e => onMeasure(e.nativeEvent.layout.height)}>
      <ScrollView ref={scrollRef} horizontal showsHorizontalScrollIndicator={false} accessibilityRole="tablist"
        onLayout={e => { tabsViewW.current = e.nativeEvent.layout.width }} contentContainerStyle={s.tabsContent}>
        {titles.map((title, i) => (
          <Pressable key={title} ref={r => { tabRefs.current[i] = r }} onPress={() => onSelect(i)}
            style={({ pressed }) => [s.tab, i === active && s.tabOn, pressed && { opacity: press.small }]} accessibilityRole="tab" accessibilityLabel={title}
            accessibilityState={{ selected: i === active }}>
            <Text style={[s.tabText, i === active && s.tabTextOn]}>{title}</Text>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  )
})

function DishPhotoViewer({ item, lang, reduce, onClose, onFail }) {
  const insets = useSafeAreaInsets()
  const { width: winW } = useWindowDimensions()
  const uri = item ? eateryImageUrl(item.photoPath) : null
  const price = item ? formatPrice(item.price, item.currency, lang) : ''
  return (
    <Modal visible={!!item === true} transparent animationType={reduce ? 'none' : 'fade'} onRequestClose={onClose}
      statusBarTranslucent supportedOrientations={['portrait']}>
      {!!item && (
        <Pressable style={[s.viewer, { paddingTop: insets.top + space[8], paddingBottom: insets.bottom + space[16] }]}
          onPress={onClose} accessible={false}>
          <StatusBar style="light" />
          <View style={s.viewerBar}>
            <Pressable style={s.closeBtn} onPress={onClose} accessibilityRole="button" accessibilityLabel={t('uiClose', lang)}>
              <Ionicons name="close" size={20} color={colors.onPrimary} />
              <Text style={s.closeText}>{t('uiClose', lang)}</Text>
            </Pressable>
          </View>
          <View style={s.viewerImg}>
            {uri
              ? <RemoteImage source={{ uri }} resizeMode="contain" style={s.fill} placeholderColor="transparent" onError={() => { onFail(item.id); onClose() }} transition={reduce ? 0 : 200} accessibilityIgnoresInvertColors />
              : <PlaceholderFrame lang={lang} style={{ width: winW - 32, aspectRatio: item.aspect || 4 / 3, borderRadius: radii.card }} />}
          </View>
          <View style={s.caption}>
            <Text style={s.capName}>{item.name}</Text>
            {price ? <Text style={s.capPrice}>{price}</Text> : <Text style={s.capPricePending}>{t('eateryPricePending', lang)}</Text>}
          </View>
        </Pressable>
      )}
    </Modal>
  )
}

// focusItemId: the "Ne yesem?" quiz opens the page at one dish; see the focus effect below. openBasket: ... or straight into
// Sepetim (its Back lands on this menu). Initial state only: the page remounts for every partner opened.
export default function EateryPartnerScreen({ partner, lang, onBack, backRef = null, focusItemId = null, openBasket: startInBasket = false, session = null, dateOfBirth = null, onRequireAccount = null, onRefresh = null }) {
  const [viewing, setViewing] = useState(null)
  const [failedDishes, setFailedDishes] = useState({})
  const failDish = useCallback(id => setFailedDishes(f => ({ ...f, [id]: true })), [])
  const reduce = useReduceMotion()
  const insets = useSafeAreaInsets()
  const { width: winW } = useWindowDimensions()
  const W = winW - 32

  const nums = partnerContactNumbers(partner)
  const contacts = eateryContacts(partner, nums)
  const menuUrl = eateryMenuUrl(partner)
  const adultOk = eateryAdultItemsOk({ guest: isGuest(session), dob: dateOfBirth })
  const sections = useMemo(() => eateryMenuSections(partner, { adultOk }), [partner, adultOk])
  const gallery = eateryPhotos(partner, 'gallery')
  const menuPhotos = eateryPhotos(partner, 'menu')
  // The clock the hours are read against: re-read every 30 s while mounted and when the app comes back to the front, so a
  // restaurant that just opened or closed changes the chip, the week and the basket without leaving the screen.
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const tick = () => setNow(new Date())
    const id = setInterval(tick, 30000)
    const sub = AppState.addEventListener('change', st => { if (st === 'active') tick() })
    return () => { clearInterval(id); sub?.remove?.() }
  }, [])
  const week = eateryWeek(partner, lang, now)
  const open = eateryOpenStatus(partner, lang, now)
  const orderClosed = eateryOrderClosed(partner, now)
  const opensText = eateryReopenText(eateryOpenState(partner, now), lang)
  const regionKey = REGION_LABEL_KEY[partner.region]
  const hasMenu = sections.length > 0 || menuPhotos.length > 0 || !!menuUrl

  // Order via WhatsApp. The basket (per partner, in memory) holds quantities only; names and prices are read from the
  // menu rows here. No number behind it (and never a fixture partner) = no basket at all.
  const orderDigits = eateryOrderDigits(effectiveWhatsapp(partner))
  const whatsappOrdering = eateryOrdersByWhatsapp(partner) && !!orderDigits
  // "Listem" (phone partners): the same basket store and controls, but the list is read out on the call: nothing is sent or recorded.
  const listMode = eateryListMode(partner, nums)
  const ordering = listMode != null
  const orderByPhone = partner.order_method === 'phone'
  const callUrl = contacts.find(c => c.action === 'call')?.url
  // Website partner: "Sipariş ver — <site>" hands the visible basket off to the partner's site (utils/eaterySite.js). The owner-demo
  // build first shows the hand-off screen for HANDOFF_MS (EATERY_DEMO, Preview only).
  const [handoff, setHandoff] = useState(false)
  const basket = useBasket(partner.id)
  const lines = useMemo(() => {
    if (!ordering) return []
    return basketLines(sections.flatMap(sec => sec.items).filter(eateryOrderable), basket)
  }, [ordering, sections, basket])
  const orderCurrency = sections.flatMap(sec => sec.items).find(eateryOrderable)?.currency
  const formatMoney = useCallback(n => formatPrice(n, orderCurrency, lang), [orderCurrency, lang])
  const orderCount = lines.reduce((n, l) => n + l.qty, 0)
  const orderTotalText = formatMoney(orderTotal(lines))
  const handoffTimer = useRef(null)
  const openingRef = useRef(false)   // one hand-off at a time: a fast double tap must not open the site twice or log twice
  useEffect(() => () => clearTimeout(handoffTimer.current), [])
  const siteOrder = useCallback(() => {
    if (openingRef.current || listMode !== 'website' || lines.length === 0 || lines.some(l => l.stale)) return
    if (orderAgeGate({ adultOnly: partner.adult_only, guest: isGuest(session), dob: dateOfBirth })) return   // second guard (BasketPage hides it)
    openingRef.current = true
    const open = () => openEaterySite(partner, lines).finally(() => { openingRef.current = false })
    if (!EATERY_DEMO) { open(); return }
    setHandoff(true)
    clearTimeout(handoffTimer.current)
    // The Modal fades out first: iOS refuses to present the browser over a Modal that is still on screen.
    handoffTimer.current = setTimeout(() => { setHandoff(false); handoffTimer.current = setTimeout(open, HANDOFF_FADE_MS) }, HANDOFF_MS)
  }, [listMode, lines, partner, session, dateOfBirth])
  const [basketOpen, setBasketOpen] = useState(false)     // the target; basketShown keeps the page mounted through its slide-out
  const [basketShown, setBasketShown] = useState(false)
  // "Ne yesem?" scoped to this partner: a layer over the page (rows = just this partner), closed by Back first.
  const showQuizBanner = !partner.placeholder && quizHasMains([partner])
  const [quizOpen, setQuizOpen] = useState(false)
  const [quizShown, setQuizShown] = useState(false)
  const quizBackRef = useRef(null)
  const quizRows = useMemo(() => [partner], [partner])
  const quizConfig = partnerQuizConfig(partner.slug)   // Bidda has its own questions, every other partner the general set over its own menu
  const [focusReq, setFocusReq] = useState(null)   // { id, n }: a dish picked on the quiz results; n lets the same dish be picked twice
  const focusId = focusReq ? focusReq.id : focusItemId
  const [note, setNote] = useState('')
  // Signed-in customers of an automatic partner: ADA sends the order itself (20261321). Everyone else: WhatsApp, as before.
  const autoOrder = whatsappOrdering && !isGuest(session) && partner.auto_order_enabled === true
  const [typedPhone, setTypedPhone] = useState(null)   // null = not typed: basketPhoneText picks the remembered pick-up number or the address's
  const [savedPhone, setSavedPhone] = useState(null)   // the last pick-up phone, kept on this phone only (utils/eateryAddress.js)
  // Teslimat: mode is null until chosen (required). The address is one entry of the signed-in account's book on this phone (utils/eateryAddress.js):
  // the last used one is selected on open; components/AddressEditor.js adds, edits and deletes. coords = its optional map pin.
  const [delivery, setDelivery] = useState({ mode: null, ...EMPTY_DELIVERY_ADDRESS })
  const onDelivery = useCallback(patch => { setOrderError(null); setDelivery(d => ({ ...d, ...patch })) }, [])
  useEffect(() => {
    let live = true
    setSavedPhone(null)   // another account on this phone starts without the last one's number
    setTypedPhone(null)
    loadPickupPhone(session?.user?.id).then(p => { if (live && p) setSavedPhone(s => s ?? p) })
    return () => { live = false }
  }, [session?.user?.id])
  // The address editor: a page over Sepetim. shown keeps it mounted through its slide-out; step / picker live here so Back and the header
  // arrow share one code path (editorBackTo); the draft lives in the editor.
  const [editor, setEditor] = useState({ shown: false, open: false, seed: null, step: 1, picker: false, key: 0 })
  const openEditor = (seed, step) => setEditor(e => ({ shown: true, open: true, seed, step: step || editorStartStep(seed), picker: false, key: e.key + 1 }))
  const closeEditor = () => setEditor(e => ({ ...e, open: false }))
  const userId = session?.user?.id
  useLayoutEffect(() => {   // before paint: the last person's address is never shown for a frame
    let live = true
    // Another person on this phone: nothing of the last one's address or order note stays on screen, in the editor or behind "Geri al".
    setNote('')
    setSnack(null)
    dropSnapshot(partner.id)
    setDelivery(d => ({ mode: d.mode, ...EMPTY_DELIVERY_ADDRESS }))
    setEditor(e => ({ ...e, shown: false, open: false, seed: null, step: 1, picker: false }))
    loadBook(userId).then(book => {
      const a = book.items.find(i => i.id === book.lastUsedId)
      if (live && a) setDelivery(d => (d.addressId ? d : { ...d, ...deliveryFromEntry(a) }))
    })
    return () => { live = false }
  }, [userId])
  const editorBackTo = r => { if (r.close) closeEditor(); else setEditor(e => ({ ...e, step: r.step, picker: r.picker })) }
  const onAddressSaved = item => { setOrderError(null); setDelivery(d => ({ ...d, ...deliveryFromEntry(item) })); closeEditor() }
  // Deleting an entry that is not the selected one leaves the selection alone.
  const onAddressDeleted = next => { setOrderError(null); setDelivery(d => (d.addressId && d.addressId !== editor.seed?.addressId ? d : { ...d, ...(next ? deliveryFromEntry(next) : EMPTY_DELIVERY_ADDRESS) })); closeEditor() }
  // Per-dish options: one sheet for the whole screen. fromKey = the Sepetim line being edited (null = a fresh add); the item stays
  // set while the sheet slides out.
  const [optSheet, setOptSheet] = useState({ open: false, item: null, fromKey: null, initial: null })
  const openOptions = useCallback(item => setOptSheet({ open: true, item, fromKey: null, initial: null }), [])
  const editLine = line => setOptSheet({ open: true, item: line.item, fromKey: line.key, initial: { opts: line.opts, qty: line.qty } })
  const confirmOptions = ({ opts, qty }) => {
    setLine(partner.id, optSheet.fromKey, lineKey(optSheet.item.id, opts), qty)
    setOrderError(null)
    setSnack(null)
    setOptSheet(o => ({ ...o, open: false }))
  }
  const noteRef = useRef('')
  noteRef.current = note
  const armedRef = useRef(null)     // set when the WhatsApp link was opened; { left } turns true once the app really left
  const [statusTick, setStatusTick] = useState(0)
  const [snack, setSnack] = useState(null)   // 'eateryBasketCleared' | 'eateryBasketItemRemoved' while its "Geri al" is offered
  // Empties the basket but keeps it and the note for the snackbar's "Geri al" (no confirm dialog); see eateryBasketCore.js.
  const clearBasket = () => {
    if (!clearAll(partner.id, noteRef.current)) return
    setNote('')
    setSnack(listMode === 'phone' ? 'eateryListCleared' : 'eateryBasketCleared')
  }
  // Any real edit drops the old snapshot inside the store; taking the last unit off a dish (the bin) offers its own undo.
  const onQty = useCallback((id, delta) => {
    const r = changeQty(partner.id, id, delta)
    setOrderError(null)
    if (r) setSnack(r === 'removed' ? 'eateryBasketItemRemoved' : null)
  }, [partner.id])
  useEffect(() => {
    const sub = AppState.addEventListener('change', st => {
      const a = armedRef.current
      if (!a) return
      if (st !== 'active') { a.left = true; return }
      if (!a.left) return
      armedRef.current = null
      clearBasket()
      setStatusTick(n => n + 1)   // back from WhatsApp: read "Siparişin" again and scroll up to it if it shows
    })
    return () => sub.remove()
  }, [partner.id])
  const undoClear = () => {
    try { haptic() } catch { /* never blocks the undo */ }
    setSnack(null)
    const u = undo(partner.id)
    if (u && u.kind === 'all') setNote(u.note)
  }

  // Section tabs: tab row pins (sticky) above the menu; scroll position picks the active section.
  const showTabs = sections.length >= 2
  const tabsIndex = 2 + (showQuizBanner ? 1 : 0) + (gallery.length > 0 ? 1 : 0)   // children of the ScrollView: head Card, order status (always a child, may draw nothing), [pager], [quiz banner], tabs
  const scrollRef = useRef(null)
  const secRefs = useRef([])
  const tops = useRef([])          // section tops in scroll-content coordinates, refreshed by measureTops()
  const tabsH = useRef(0)
  const activeRef = useRef(0)
  const lockRef = useRef(false)    // true while a tab tap is scrolling: scroll-sync stays quiet
  const lockTimer = useRef(null)
  const [activeSec, setActiveSec] = useState(0)

  const measureTops = useCallback(() => new Promise(resolve => {
    const inner = scrollRef.current?.getInnerViewRef?.()
    if (!inner) { resolve(); return }
    Promise.all(secRefs.current.map((r, i) => new Promise(res => {
      if (!r) { res(); return }
      r.measureLayout(inner, (_x, y) => { tops.current[i] = y; res() }, () => res())
    }))).then(resolve)
  }), [])
  const measureTimer = useRef(null)
  const scheduleMeasure = useCallback(() => {
    clearTimeout(measureTimer.current)
    measureTimer.current = setTimeout(measureTops, 50)
  }, [measureTops])
  useEffect(() => () => { clearTimeout(lockTimer.current); clearTimeout(measureTimer.current) }, [])

  const releaseLock = useCallback(() => { lockRef.current = false }, [])
  const onScroll = useCallback(e => {
    if (lockRef.current) return
    const { contentOffset, layoutMeasurement, contentSize } = e.nativeEvent
    const edge = contentOffset.y + tabsH.current + TAB_SCROLL_OFFSET
    let idx = 0
    for (let i = 0; i < tops.current.length; i++) if (tops.current[i] != null && tops.current[i] <= edge) idx = i
    if (contentOffset.y + layoutMeasurement.height >= contentSize.height - 2 && tops.current.length) idx = tops.current.length - 1
    if (idx !== activeRef.current) { activeRef.current = idx; setActiveSec(idx) }
  }, [])

  const selectSection = useCallback(async i => {
    await measureTops()
    if (tops.current[i] == null) return
    lockRef.current = true
    activeRef.current = i
    setActiveSec(i)
    scrollRef.current?.scrollTo({ y: Math.max(0, tops.current[i] - tabsH.current), animated: !reduce })
    clearTimeout(lockTimer.current)
    lockTimer.current = setTimeout(() => { lockRef.current = false }, reduce ? 80 : 1200)
  }, [measureTops, reduce])
  const setTabsH = useCallback(h => { tabsH.current = h }, [])

  // Photo banner (banner_path, optional): Animated.ScrollView forwards its ref to the underlying ScrollView instance
  // (createAnimatedComponent merges forwardedRef onto it), so getInnerViewRef / scrollTo above keep working. y drives the
  // photo and the bar on the native driver; the JS listener only runs the tab logic and flips the status bar once per crossing.
  const y = useRef(new Animated.Value(0)).current
  const [bannerFailed, setBannerFailed] = useState(false)
  const bannerUri = eateryImageUrl(partner.banner_path ?? null)
  const showBanner = eateryBannerOn(bannerUri, bannerFailed)
  const [barSolid, setBarSolid] = useState(false)
  const barSolidRef = useRef(false)
  const scrollJs = useRef(null)
  scrollJs.current = e => {
    const solid = e.nativeEvent.contentOffset.y >= BAR_SOLID_AT
    if (solid !== barSolidRef.current) { barSolidRef.current = solid; setBarSolid(solid) }
    if (showTabs) onScroll(e)
  }
  const onScrollBanner = useMemo(() => Animated.event([{ nativeEvent: { contentOffset: { y } } }],
    { useNativeDriver: true, listener: e => scrollJs.current(e) }), [y])

  // Quiz hand-off: scroll so the dish row sits just under the pinned tabs, then mark it for 1.2 s (no mark with reduced
  // motion). One shot per open. The row is measured against the scroll content (no cached onLayout); a measure that
  // fails because the row has not mounted yet is retried a few times.
  const focusRef = useRef(null)
  const reduceRef = useRef(reduce)
  reduceRef.current = reduce
  const [marked, setMarked] = useState(null)
  const sectionsRef = useRef(sections)
  sectionsRef.current = sections
  const focusDone = useRef(null)
  const focusKey = focusReq ? 'r' + focusReq.n : 'p' + focusItemId
  useEffect(() => {
    if (focusId == null || focusDone.current === focusKey) return   // once per request: a new partner object never re-scrolls
    const si = sectionsRef.current.findIndex(sec => sec.items.some(i => i.id === focusId))
    if (si < 0) return
    const timers = []
    const attempt = n => {
      const inner = scrollRef.current?.getInnerViewRef?.()
      const node = focusRef.current
      const retry = () => { if (n < 5) timers.push(setTimeout(() => attempt(n + 1), 200)) }
      if (!inner || !node) { retry(); return }
      node.measureLayout(inner, (_x, y) => {
        focusDone.current = focusKey
        lockRef.current = true
        activeRef.current = si
        setActiveSec(si)
        scrollRef.current?.scrollTo({ y: Math.max(0, y - tabsH.current - 8), animated: !reduceRef.current })
        timers.push(setTimeout(() => { lockRef.current = false }, reduceRef.current ? 80 : 1200))
        setMarked(focusId)
        timers.push(setTimeout(() => setMarked(null), MARK_MS))
      }, retry)
    }
    timers.push(setTimeout(() => attempt(0), 350))
    return () => timers.forEach(clearTimeout)
  }, [focusId, focusReq])
  const sectionTitles = useMemo(() => sections.map(sec => sec.title), [sections])

  // App's single back handler asks here first (the dish photo viewer is a layer above the partner page).
  useEffect(() => {
    if (!backRef) return
    backRef.current = () => {
      const r = eateryPartnerBack({ editorOpen: editor.open === true, editorStep: editor.step, pickerOpen: editor.picker === true,
        quizBack: () => quizBackRef.current?.(), basketOpen, viewing: !!viewing })
      if (!r) return false
      if (r.layer === 'editor') editorBackTo(r)
      else if (r.layer === 'basket') setBasketOpen(false)
      else if (r.layer === 'viewing') setViewing(null)
      return true
    }
    return () => { backRef.current = null }
  })

  // The tap is logged on the line BEFORE the link opens (utils/logContactEvent: it never throws);
  // a placeholder partner has no real id and an inactive (previewer-only) row is not live: both log nothing.
  const go = (action, url, onFail) => {
    if (CONTACT_LOGGING && !partner.placeholder && partner.is_active !== false) logContactEvent('eatery', partner.id, action)
    return Linking.openURL(url).then(() => true, () => { onFail?.(); return false })
  }
  // Closes the basket page and opens WhatsApp. Only the tap is logged (action 'order_whatsapp'): never the basket or the note.
  // The server records the order FIRST (create_eatery_order, 20261125) and the WhatsApp text is built from its answer
  // (database prices + a verifiable code). Any refusal, a changed price or a network failure sends nothing.
  const [sending, setSending] = useState(false)
  const sendingRef = useRef(false)
  const [orderError, setOrderError] = useState(null)   // null | 'generic' | 'lost' | 'waiting' | 'rate' | 'account' | 'prices' | 'items' | 'closed'
  const phoneText = basketPhoneText({ typed: typedPhone, mode: delivery.mode, saved: savedPhone, addressPhone: delivery.callPhone })
  const onTypedPhone = v => { setOrderError(null); setTypedPhone(v) }
  const forgetPhone = async () => {
    if (!(await clearPickupPhone())) return false
    setOrderError(null); setSavedPhone(null); setTypedPhone('')
    return true
  }
  // An emptied field counts for the way it was emptied on: after the switch to delivery the address's own number fills in again.
  useEffect(() => { setTypedPhone(v => (v === '' ? null : v)) }, [delivery.mode])
  // 18+ partners: guests, accounts without a date of birth and under-18 accounts browse and fill the basket but cannot send.
  const ageGate = orderAgeGate({ adultOnly: partner.adult_only, guest: isGuest(session), dob: dateOfBirth })
  const sendOrder = async () => {
    if (!whatsappOrdering || lines.length === 0 || sendingRef.current || ageGate || !deliveryReady(delivery) || lines.some(l => l.stale)) return
    const own = autoOrder ? normalizeOrderPhone(phoneText) : null
    if (own && !own.ok) return
    const at = new Date()
    setNow(at)
    if (eateryOrderClosed(partner, at)) { setOrderError('closed'); return }   // closed since the page was opened: nothing is sent, the basket stays
    if (partner.order_requires_account === true && isGuest(session)) { setOrderError('account'); return }
    sendingRef.current = true
    setSending(true)
    setOrderError(null)
    const sent = lines
    const mode = orderMode(delivery)   // 'pickup' | 'delivery' only for create_eatery_order: there the address stays in the WhatsApp text
    const contact = own ? { phone: own.value, note, delivery } : null
    const expected = own ? orderExpected(sent) : null
    const userId = session?.user?.id
    const stillSender = watchSender(userId)
    let requestId = null
    if (own) {
      const key = JSON.stringify(placeOrderArgs(partner.id, sent, mode, null, expected, contact))
      requestId = autoRequestId(userId, partner.id, key, newId)
    }
    let res = null, kind = null, answered = false
    const plainOrder = () => sendAs(userId, supabase.rpc('create_eatery_order', orderRpcArgs(partner.id, sent, mode)))
    try {
      let { data, error } = own
        ? await sendAs(userId, supabase.rpc('place_eatery_order', placeOrderArgs(partner.id, sent, mode, requestId, expected, contact)))
        : await plainOrder()
      if (error || !data) kind = own ? autoErrorKind(error) : orderErrorKind(error)
      else {
        answered = true
        if (autoOrderBlocked(own, data, autoAnswerWasLost(userId, partner.id))) { kind = 'waiting'; if (data.code) hideAutoOrder(data.code) }
        else {
          if (autoOrderUnplaced(own, data)) ({ data, error } = stillSender() ? await plainOrder() : { data: null, error: null })
          if (error || !data) kind = orderErrorKind(error)
          // auto: the server already matched the prices and is sending, so it is placed whatever the client check says.
          else { kind = data.auto === true ? null : orderCheck(sent, data); if (!kind) res = data }
        }
      }
    } catch { kind = own && !answered ? 'lost' : 'generic' }
    if (own) settleAutoAttempt(userId, partner.id, answered, kind)
    sendingRef.current = false
    setSending(false)
    // The account changed while the server answered: WhatsApp would open with the last person's address, in front of the next one.
    if (res?.auto !== true && !stillSender()) {
      if (res?.code) hideAutoOrder(res.code)
      return
    }
    if (!res) {
      // 'lost': the order may have landed. The same tap again reuses its request id.
      setOrderError(kind)
      if (kind === 'lost' || kind === 'waiting') setStatusTick(n => n + 1)   // "Siparişin" shows what did land
      if (kind === 'closed') setNow(new Date())   // the server read the clock first: show the closed state
      if (kind === 'prices' || kind === 'items') onRefresh?.()   // reload the menu rows so Sepetim shows the new prices
      return
    }
    if (res.auto === true) {
      rememberAutoOrder({ code: res.code, userId, partnerId: partner.id, partnerName: partner.name, lines: res.lines, note, delivery, fulfilment: mode,
        sentAt: res.replay === true ? null : Date.now() })
      if (own && mode === 'pickup') savePickupPhone(own.value, userId).then(kept => { if (kept) setSavedPhone(own.value) })
      clearBasket()   // already sent: there is no return from WhatsApp to clear it on
      setBasketOpen(false)
      if (delivery.mode === 'delivery' && delivery.addressId) setLastUsed(userId, delivery.addressId)
      setDelivery(d => ({ ...d, mode: null }))
      setStatusTick(n => n + 1)   // read "Siparişin" and scroll up to it
      return
    }
    armedRef.current = { left: false }
    setBasketOpen(false)
    if (delivery.mode === 'delivery' && delivery.addressId) setLastUsed(userId, delivery.addressId)
    const text = buildOrderMessage(serverOrderLines(res), note, res.code, delivery)
    setDelivery(d => ({ ...d, mode: null }))
    go('order_whatsapp', orderWhatsAppUrl(orderDigits, text), () => { armedRef.current = null })
  }
  const openBasket = () => { armedRef.current = null; setOrderError(null); setBasketShown(true); setBasketOpen(true) }
  // From the quiz bar: Sepetim opens once, and only when its lines exist (never an empty page).
  const autoOpened = useRef(false)
  useEffect(() => {
    if (!startInBasket || autoOpened.current || !ordering || lines.length === 0) return
    autoOpened.current = true
    openBasket()
  }, [startInBasket, ordering, lines.length])

  return (
    <PageCanvas flat>
    <SafeAreaView style={s.safe} edges={showBanner ? [] : ['top']}>
      <View style={s.under} {...(basketOpen || quizOpen ? { importantForAccessibility: 'no-hide-descendants', accessibilityElementsHidden: true } : null)}>
      {showBanner
        ? <BannerPhoto y={y} uri={bannerUri} reduce={reduce} onError={() => setBannerFailed(true)} />
        : <ScreenHeader lang={lang} title={t('menuEatery', lang)} onBack={onBack} />}
      {showBanner && <BannerBar lang={lang} onBack={onBack} solid={barSolid} reduce={reduce} />}
      <Animated.ScrollView ref={scrollRef} style={showBanner ? { marginTop: insets.top + BANNER_BAR_ROW } : undefined}
        contentContainerStyle={[s.content, showBanner && { paddingTop: bannerContentPad() }, { paddingBottom: lines.length > 0 ? space[20] : listBottomPad(insets) }]} showsVerticalScrollIndicator={false}
        stickyHeaderIndices={showTabs ? [tabsIndex] : undefined} onScroll={showBanner ? onScrollBanner : showTabs ? onScroll : undefined} scrollEventThrottle={16}
        onContentSizeChange={showTabs ? scheduleMeasure : undefined}
        onMomentumScrollEnd={showTabs ? releaseLock : undefined} onScrollEndDrag={showTabs ? releaseLock : undefined}>
        {showBanner ? <BannerHead partner={partner} lang={lang} open={open} /> : <Card>
          <View style={s.head}>
            <EateryLogo partner={partner} width={72} height={72} decorative />
            <View style={s.headText}>
              <Text style={s.name}>{partner.name}</Text>
              <Text style={s.sub}>{t(EATERY_CATEGORY_KEY[partner.category] || 'eateryCatRestaurant', lang)}</Text>
              {!!regionKey && (
                <View style={s.region}>
                  <Ionicons name="location-outline" size={13} color={colors.textSecondary} />
                  <Text style={s.regionText}>{t(regionKey, lang)}</Text>
                </View>
              )}
              <OpenChip open={open} style={s.headChip} />
            </View>
          </View>
          {!!partner.placeholder && <PlaceholderTag lang={lang} style={s.tag} />}
          {partner.is_active === false && <PlaceholderTag lang={lang} labelKey="eateryUnpublishedTag" style={s.tag} />}
        </Card>}

        <EateryOrderStatusList lang={lang} partnerId={partner.id} active={basketOpen !== true && quizOpen !== true} refreshKey={statusTick}
          auto={{ orderDigits, onWhatsApp: url => go('order_whatsapp', url), onCall: callUrl ? () => go('call', callUrl) : null }}
          onReveal={() => scrollRef.current?.scrollTo({ y: 0, animated: !reduce })} />

        {gallery.length > 0 && <PhotoPager photos={gallery} width={W} ratio={4 / 3} fit="contain" lang={lang} />}

        {showQuizBanner && <PartnerQuizBanner lang={lang} partnerName={partner.name} onPress={() => { setQuizShown(true); setQuizOpen(true) }} />}

        {showTabs && <SectionTabs titles={sectionTitles} active={activeSec} onSelect={selectSection} onMeasure={setTabsH} reduce={reduce} />}

        {hasMenu && (
          <Card>
            <Text style={s.h}>{t('eateryMenu', lang)}</Text>
            {!!partner.placeholder && <PlaceholderTag lang={lang} style={s.tagGap} />}
            {sections.map((sec, si) => (
              <View key={sec.title} ref={r => { secRefs.current[si] = r }} collapsable={false} onLayout={showTabs ? scheduleMeasure : undefined}
                style={[s.menuSec, si > 0 && s.menuSecNext]}>
                <Text style={s.secTitle} accessibilityRole="header">
                  {sec.title}
                  {SHOW_SECTION_COUNT && <Text style={s.secCount}>{' · ' + sec.items.length}</Text>}
                </Text>
                {sec.items.map(i => {
                  const row = <MenuItemRow item={i} lang={lang} reduce={reduce} failed={!!failedDishes[i.id]} onFail={failDish} onOpenPhoto={setViewing}
                    ordering={ordering} qty={dishQty(basket, i.id)} sheet={dishUsesSheet(basket, i.id, eateryItemOptions(i).length > 0)} onQty={onQty} onOptions={openOptions} phone={listMode === 'phone'} />
                  return i.id === focusId
                    ? <View key={i.id} ref={focusRef} collapsable={false} style={s.focusRow}>{marked === i.id && <FocusMark reduce={reduce} />}{row}</View>
                    : <Fragment key={i.id}>{row}</Fragment>
                })}
              </View>
            ))}
            {menuPhotos.length > 0 && (
              <View style={s.menuSec}>
                <PhotoPager photos={menuPhotos} width={W - 32} ratio={3 / 4} fit="contain" lang={lang} radius={radii.md} />
              </View>
            )}
            {!!menuUrl && (
              <Button style={s.menuBtn} variant="secondary" icon="restaurant-outline"
                title={t('eateryViewMenu', lang)} onPress={() => go('menu', menuUrl)} />
            )}
          </Card>
        )}

        {(!!week || !!partner.address) && (
          <Card>
            {!!week && (
              <>
                <Text style={s.h}>{t('eateryHours', lang)}</Text>
                <HoursBlock week={week} lang={lang} />
              </>
            )}
            {!!partner.address && (
              <View style={!!week && s.addrGap}>
                <Text style={s.h}>{t('eateryAddress', lang)}</Text>
                <Text style={s.body}>{partner.address}</Text>
              </View>
            )}
          </Card>
        )}

        {contacts.length > 0 && (
          <View style={s.actions}>
            {contacts.map(c => (
              <Button key={c.action} fullWidth variant={CONTACT_UI[c.action].variant}
                icon={CONTACT_UI[c.action].icon} title={t(c.action === 'call' && orderByPhone ? 'eateryOrderByPhone' : CONTACT_UI[c.action].labelKey, lang)}
                onPress={() => go(c.action, c.url)} />
            ))}
            {IS_PREVIEW && !EATERY_DEMO && contacts.some(c => c.action === 'call' || c.action === 'whatsapp') && <Text style={s.previewHint}>{t('eateryTestNumberHint', lang)}</Text>}
          </View>
        )}

      </Animated.ScrollView>
      {lines.length > 0 && <OrderBar count={orderCount} totalText={orderTotalText} lang={lang} onOpen={openBasket} mode={listMode} closed={orderClosed} />}
      </View>
      {ordering && basketShown === true && (
        <BasketPage partner={partner} lang={lang} userId={userId} mode={listMode} onCall={() => { if (callUrl) go('call', callUrl) }} canCall={!!callUrl} onSiteOrder={siteOrder} open={basketOpen === true} onClosed={() => setBasketShown(false)} lines={lines} onQty={onQty} onEditLine={editLine} formatMoney={formatMoney} totalText={orderTotalText}
          note={note} onNote={setNote} delivery={delivery} onDelivery={onDelivery} onAddress={openEditor} covered={editor.open === true} onClear={clearBasket} onSend={sendOrder} sending={sending} closed={orderClosed} opensText={opensText} orderError={orderError} ageGate={ageGate} onSignIn={() => onRequireAccount?.('gateEateryOrder')} onClose={() => setBasketOpen(false)} reduce={reduce}
          auto={autoOrder ? { value: phoneText, onChange: onTypedPhone, onForget: savedPhone && delivery.mode === 'pickup' ? forgetPhone : null } : null} />
      )}
      <SiteHandoff visible={handoff === true} partner={partner} lines={lines} totalText={orderTotalText} lang={lang} />
      {whatsappOrdering && editor.shown === true && (
        <AddressEditor key={`${userId}:${editor.key}`} userId={userId} lang={lang} auto={autoOrder} open={editor.open === true} step={editor.step} pickerOpen={editor.picker === true} seed={editor.seed} reduce={reduce}
          onStep={n => setEditor(e => ({ ...e, step: n }))} onPicker={v => setEditor(e => ({ ...e, picker: v }))}
          onBack={() => editorBackTo(eateryPartnerBack({ editorOpen: true, editorStep: editor.step, pickerOpen: editor.picker === true }))}
          onClosed={() => setEditor(e => (e.open ? e : { ...e, shown: false }))} onSaved={onAddressSaved} onDeleted={onAddressDeleted} />
      )}
      {quizShown === true && (
        <QuizPage lang={lang} open={quizOpen === true} rows={quizRows} reduce={reduce} scoped config={quizConfig} backRef={quizBackRef}
          onClose={() => setQuizOpen(false)} onClosed={() => setQuizShown(false)}
          onOpenDish={(_p, id) => { setQuizOpen(false); setFocusReq({ id, n: Date.now() }) }}
          onOpenMenu={() => setQuizOpen(false)} onOpenBasket={() => { setQuizOpen(false); openBasket() }} />
      )}
      {ordering && !!optSheet.item && (
        <DishOptionsSheet visible={optSheet.open === true} lang={lang} item={optSheet.item} initial={optSheet.initial} editing={optSheet.fromKey != null} mode={listMode}
          onClose={() => setOptSheet(o => ({ ...o, open: false }))} onConfirm={confirmOptions} />
      )}
      <Snackbar visible={snack !== null} message={snack ? t(snack, lang) : ''} actionLabel={t('eateryOrderUndo', lang)}
        onAction={undoClear} onTimeout={() => { setSnack(null); dropSnapshot(partner.id) }} reduce={reduce}
        bottom={insets.bottom + (lines.length > 0 ? SNACK_ABOVE_BAR : space[16])} />
      <DishPhotoViewer item={viewing} lang={lang} reduce={reduce} onFail={failDish} onClose={() => setViewing(null)} />
    </SafeAreaView>
    </PageCanvas>
  )
}

const s = StyleSheet.create({
  safe:      { flex: 1 },
  under:     { flex: 1 },
  content:   { paddingHorizontal: 16, paddingTop: space[8], gap: 14 },
  head:      { flexDirection: 'row', alignItems: 'center', gap: space[16] },
  headText:  { flex: 1 },
  name:      { ...type.detailTitle, color: colors.textPrimary },
  sub:       { ...type.small, color: colors.textSecondary, marginTop: 2 },
  region:    { flexDirection: 'row', alignItems: 'center', gap: 3, marginTop: 6 },
  regionText:{ ...type.meta, color: colors.textSecondary },
  tag:       { marginTop: space[12] },
  tagGap:    { marginBottom: space[8] },
  h:         { ...type.sectionHeading, color: colors.textPrimary, marginBottom: space[8] },
  body:      { ...type.body, color: colors.textPrimary },
  addrGap:   { marginTop: space[20] },
  headChip:  { marginTop: space[8] },
  hourRow:   { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: space[12], minHeight: 28 },
  hourDayBox: { flexDirection: 'row', alignItems: 'center', gap: space[8], flexShrink: 1 },
  hourDay:   { ...type.body, color: colors.textSecondary, flexShrink: 1 },
  hourToday: { fontFamily: font.bold, color: colors.textPrimary },
  todayTag:  { backgroundColor: colors.primaryLight, borderRadius: radii.pill, paddingHorizontal: 8, paddingVertical: 1 },
  todayTagText: { ...type.caption, color: colors.primaryDark },
  oneOffText: { color: colors.dangerInk, fontFamily: font.bold },
  struck:    { color: colors.textSecondary, textDecorationLine: 'line-through' },
  hourVal:   { ...type.body, color: colors.textPrimary, flexShrink: 0 },
  hourValWrap: { flexShrink: 1, textAlign: 'right' },
  actions:   { gap: space[8] },
  previewHint: { ...type.small, color: colors.textSecondary, textAlign: 'center' },
  menuSec:   { marginTop: space[12] },
  menuSecNext: { marginTop: space[20] },
  secTitle:  { ...type.sectionHeading, color: colors.primaryDark, backgroundColor: colors.primaryLight, borderRadius: radii.sm, paddingVertical: space[8], paddingHorizontal: space[12], marginBottom: space[4] },
  secCount:  { fontFamily: font.regular, color: colors.textSecondary },
  tabsWrap:  { marginHorizontal: -16, backgroundColor: colors.pageBase, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  tabsContent: { paddingHorizontal: 16 },
  tab:       { minHeight: 44, paddingHorizontal: space[12], justifyContent: 'center', borderBottomWidth: 3, borderBottomColor: 'transparent' },
  tabOn:     { borderBottomColor: colors.primary },
  tabText:   { ...type.body, fontFamily: font.semibold, color: colors.textSecondary },
  tabTextOn: { color: colors.primary },
  itemRow:   { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: space[12], paddingVertical: space[8] },
  itemText:  { flex: 1, minWidth: 0 },
  itemName:  { ...type.rowTitle, color: colors.textPrimary },
  itemDesc:  { ...type.meta, fontFamily: font.regular, color: colors.textSecondary, marginTop: space[4] },
  itemPrice: { ...type.rowTitle, fontVariant: ['tabular-nums'], color: colors.textPrimary, flexShrink: 0 },
  itemPricePending: { ...type.small, color: colors.textSecondary, flexShrink: 0 },
  itemOrder: { alignItems: 'flex-end', marginBottom: space[4] },
  focusRow:  { marginHorizontal: -space[8], paddingHorizontal: space[8], borderRadius: radii.sm },
  focusMark: { ...StyleSheet.absoluteFillObject, borderRadius: radii.sm, backgroundColor: colors.primaryLight },
  menuBtn:   { marginTop: space[16] },
  fill:      { width: '100%', height: '100%' },
  thumb:     { width: THUMB, height: THUMB, borderRadius: radii.md, overflow: 'hidden', backgroundColor: colors.card, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  // Neutral black scrim = photo treatment (ada-style §6), not a brand colour: never tint partner food photos.
  viewer:    { flex: 1, backgroundColor: 'rgba(0,0,0,0.94)' },
  viewerBar: { flexDirection: 'row', justifyContent: 'flex-end', paddingHorizontal: space[16], flexShrink: 0 },
  closeBtn:  { minHeight: 44, minWidth: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space[4], paddingHorizontal: space[16], borderRadius: radii.pill, backgroundColor: withAlpha(colors.onPrimary, 0.18) },
  closeText: { ...type.body, fontFamily: font.semibold, color: colors.onPrimary },
  viewerImg: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: space[12], paddingHorizontal: space[8] },
  caption:   { paddingHorizontal: space[20], gap: space[4], alignItems: 'center', flexShrink: 0 },
  capName:   { ...type.rowTitle, color: colors.onPrimary, textAlign: 'center' },
  capPrice:  { ...type.body, fontFamily: font.semibold, fontVariant: ['tabular-nums'], color: colors.onPrimary },
  capPricePending: { ...type.small, color: colors.onPrimary, opacity: 0.75 },
})
