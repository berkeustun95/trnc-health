import { useState, useEffect, useRef, useCallback } from 'react'
import { View, Text, Pressable, AppState, Linking, Platform, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import * as Notifications from 'expo-notifications'
import * as Device from 'expo-device'
import { t, dateLocale } from '../constants/i18n'
import { colors, type, scale, font, space, radii, press } from '../constants/theme'
import { headingFace } from '../utils/headingFace'
import { Card, Button } from './ui'
import { supabase, isGuest } from '../lib/supabase'
import { registeredPushToken } from '../utils/signOut'
import { REDESIGN } from '../constants/redesign'
import { requestWithPrimer } from '../utils/permissionPrimer'
import { requestNotifications } from '../utils/notifPermission'
import { orderStatusShown, orderTimeline, formatOrderCode, shouldPollOrders, orderPushCovered, orderNotifyView, ORDER_POLL_MS,
  orderTimelineShown, autoSendView, autoCardPhase, autoBodyKey, autoFastPoll, AUTO_POLL_MS, buildOrderMessage, serverOrderLines, orderWhatsAppUrl } from '../constants/eatery'
import { autoOrderCopy, pendingAutoOrders, markWhatsAppOpened, autoOrderHidden } from '../utils/eateryAutoOrders'
import { watchSender } from '../utils/eateryAddress'

// ─── Yeme-İçme: "Siparişin" — where the customer's recent orders stand (20261193/94) ──────────────────────
// Approved mock-up (dev page v27, item 6): a "Siparişin" card on the restaurant page for 24 h after sending, and a one-line strip
// on the Yeme & İçme list. my_eatery_orders() returns the caller's own orders of the last 24 h; a card shows only where status
// is in use (the verify page's rule, orderStatusShown). Polls every 30 s while on screen, the app is in front and an order can
// still move. Words are the customer's side in "sen" (the reasons = eatery_order_push_text, 20261194).
// "Durum değişince haber ver" attaches this phone's Expo token + the app language to that ONE order (guests too): no profile
// write. Not offered where status pushes already reach this phone: 20261194 falls back to a signed-in customer's profile token.

const EXPO_PROJECT_ID = '704d192a-1a80-41f8-ab98-cb3c8f078d7c'
// Read the caller's own recent orders (the list, and the push tap that opens the order's restaurant). null on any failure.
export async function fetchMyOrders() {
  try {
    const { data, error } = await supabase.rpc('my_eatery_orders')
    return !error && Array.isArray(data) ? data : null
  } catch { return null }
}

// true = eatery_order_set_status already pushes to THIS phone: a signed-in (not guest) account whose profile push_token is the
// token this phone registered, with notifications allowed. Guests and every other case get the button.
async function profilePushReachesThisPhone() {
  try {
    const { data: { session } } = await supabase.auth.getSession()
    if (!session || isGuest(session)) return false
    const [mine, perm] = await Promise.all([registeredPushToken(), Notifications.getPermissionsAsync()])
    if (!mine || perm.status !== 'granted') return false
    const { data } = await supabase.from('profiles').select('push_token').eq('id', session.user.id).maybeSingle()
    return orderPushCovered({ guest: false, permGranted: true, profileToken: data?.push_token, deviceToken: mine })
  } catch { return false }
}

const STEP_KEY = { sent: 'eateryOsSent', received: 'eateryOsReceived', preparing: 'eateryOsPreparing', on_the_way: 'eateryOsOnTheWay', ready: 'eateryOsReady', either: 'eateryOsEither' }
const REASON_KEY = { closed: 'eateryOsReasonClosed', busy: 'eateryOsReasonBusy', item_out: 'eateryOsReasonItemOut', no_delivery_there: 'eateryOsReasonNoDelivery', unreachable: 'eateryOsReasonUnreachable', other: 'eateryOsReasonOther' }

// HH:MM in Cyprus time (the restaurant's clock), in the app language's digits.
function timeText(iso, lang) {
  const d = iso ? new Date(iso) : null
  if (!d || Number.isNaN(d.getTime())) return ''
  try {
    return new Intl.DateTimeFormat(dateLocale(lang), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Europe/Nicosia' }).format(d)
  } catch {
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  }
}

// Permission (with the ADA explanation first where the redesign is on), then the token, then the order-scoped subscribe.
// -> 'on' | 'off' (the OS will not ask again: settings) | 'later' ("Şimdi değil" or a first OS "No": back to the button, no message)
//    | 'closed' (the order became final meanwhile) | 'fail'
// Every 'fail' logs its step and error (logcat ReactNativeJS), never the token or the order code.
function notifyFail(step, e) {
  console.warn(`[order-notify] fail step=${step} code=${e?.code ?? '-'} msg=${String(e?.message ?? e ?? '-').slice(0, 200)}`)
  return 'fail'
}

async function subscribeOrder(code, lang) {
  let step = 'device'
  try {
    if (!Device.isDevice) return notifyFail(step, 'not a device')
    step = 'permission'
    const perm = REDESIGN ? await requestWithPrimer('notifications', { auto: false }) : await requestNotifications()
    if (perm.status !== 'granted') return perm.canAskAgain === false ? 'off' : 'later'
    if (Platform.OS === 'android') {
      step = 'channel'
      await Notifications.setNotificationChannelAsync('default', { name: 'default', importance: Notifications.AndroidImportance.MAX })
    }
    step = 'token'
    const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId: EXPO_PROJECT_ID })
    if (!token) return notifyFail(step, 'empty token')
    step = 'server'
    const { error } = await supabase.rpc('eatery_order_subscribe', { p_code: code, p_token: token, p_lang: lang })
    if (error) return error.message === 'closed' ? 'closed' : notifyFail(step, error)
    return 'on'
  } catch (e) {
    return notifyFail(step, e)
  }
}

function NotifyRow({ order, lang, onDone }) {
  const [state, setState] = useState('idle')   // idle | busy | later | off | fail
  const busy = state === 'busy'
  const mounted = useRef(true)
  useEffect(() => () => { mounted.current = false }, [])
  // Back from the phone's settings with notifications now allowed: offer the button again (no automatic ask).
  useEffect(() => {
    if (state !== 'off') return
    const sub = AppState.addEventListener('change', st => {
      if (st !== 'active') return
      Notifications.getPermissionsAsync().then(p => { if (mounted.current && p.status === 'granted') setState('idle') }).catch(() => {})
    })
    return () => sub.remove()
  }, [state])
  const onPress = async () => {
    if (busy) return
    setState('busy')
    const r = await subscribeOrder(order.code, lang)
    if (!mounted.current) return
    if (r === 'on' || r === 'closed') { setState('idle'); onDone(); return }
    setState(r)
  }
  if (state === 'off') {
    return (
      <View style={s.note}>
        <Ionicons name="notifications-off-outline" size={18} color={colors.textSecondary} />
        <Text style={s.noteText}>{t('eateryOsNotifyOff', lang)}</Text>
        <Pressable onPress={() => Linking.openSettings().catch(() => {})} hitSlop={8} accessibilityRole="button"
          style={({ pressed }) => [s.link, pressed && { opacity: press.small }]}>
          <Text style={s.linkText}>{t('openSettings', lang)}</Text>
        </Pressable>
      </View>
    )
  }
  return (
    <View>
      <Pressable onPress={onPress} disabled={busy} accessibilityRole="button" accessibilityState={{ busy, disabled: busy }}
        style={({ pressed }) => [s.notify, (pressed || busy) && { opacity: press.small }]}>
        <Ionicons name="notifications-outline" size={18} color={colors.primaryDark} />
        <Text style={s.notifyText}>{t('eateryOsNotify', lang)}</Text>
      </Pressable>
      {state === 'fail' && <Text style={s.failText} accessibilityLiveRegion="polite">{t('eateryOsNotifyFail', lang)}</Text>}
      {state === 'later' && <Text style={s.laterText}>{t('eateryOsNotifyLater', lang)}</Text>}
    </View>
  )
}

// One step: done = solid primary dot; current = primary dot inside a primaryLight ring (never primary vs primaryDark alone);
// upcoming = a fieldBorder ring. The rail is decoration; the step reads as "<label>, completed / current step / upcoming[, time]".
// Only the current step's text is a live region, so an unchanged row is never re-announced.
function Step({ label, at, done, current, last, lang }) {
  const a11y = t(current ? 'eateryOsStepNowA11y' : done ? 'eateryOsStepDoneA11y' : 'eateryOsStepNextA11y', lang).replace('{label}', () => label) + (at ? `, ${at}` : '')
  return (
    <View style={s.step} accessible accessibilityLabel={a11y}>
      <View style={s.rail} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        <View style={[s.ring, current && s.ringCur]}>
          <View style={[s.dot, done && s.dotDone]} />
        </View>
        {!last && <View style={[s.bar, done && !current && s.barDone]} />}
      </View>
      <Text style={[s.stepText, done && s.stepDone, current && s.stepCur]} accessibilityLiveRegion={current ? 'polite' : 'none'}>
        {label}{at ? <Text style={s.stepTime}>{'  ' + at}</Text> : null}
      </Text>
    </View>
  )
}

const stepLabel = (order, lang) => {
  const tl = orderTimeline(order)
  return tl.cancelled ? t('eateryOsCancelled', lang) : t(STEP_KEY[tl.steps.find(x => x.current)?.key || 'sent'], lang)
}

// The clock an order is measured against: for one sent from this app run, its own start plus the time passed here (the
// phone's clock may be off); else the phone's clock.
const nowFor = (order, userId) => {
  const sentAt = autoOrderCopy(order.code, userId)?.sentAt
  return sentAt ? Date.parse(order.created_at) + (Date.now() - sentAt) : Date.now()
}

const AUTO_PHASE = {
  sending:   { title: 'eateryAutoSending', icon: 'time-outline' },
  reached:   { title: 'eateryAutoReached', icon: 'phone-portrait-outline' },
  confirmed: { title: 'eateryAutoConfirmed', icon: 'checkmark-circle' },
  fallback:  { title: 'eateryAutoFailed', icon: 'alert-circle-outline' },
  opened:    { title: 'eateryAutoWaOpened', icon: 'logo-whatsapp' },
}

// An automatic order until the restaurant's own status takes over: how the sending went and what to do if it is slow.
// actions = { orderDigits, onWhatsApp(url) -> Promise<opened>, onCall | null }.
function AutoRow({ order, view, lang, userId, actions, onChanged }) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState(null)   // null | 'eateryAutoTooLate' | 'eateryAutoErr'
  const [, redraw] = useState(0)   // the copy is not state
  const mounted = useRef(true)
  useEffect(() => () => { mounted.current = false }, [])
  const copy = autoOrderCopy(order.code, userId)
  const phase = autoCardPhase(view, copy)
  const opened = phase === 'opened'
  const canSend = view.offerSend && !!copy && !!actions?.orderDigits
  const lost = view.offerSend && !canSend && !opened
  // The server is asked FIRST: it cancels the automatic send, so the restaurant never gets the order twice.
  const sendByWhatsApp = async () => {
    if (busy) return
    const stillSender = watchSender(userId)   // the message carries the sender's address: never opened for the next person
    if (!stillSender()) { onChanged(); return }
    setBusy(true)
    setProblem(null)
    let status = null
    try {
      const { data, error } = await supabase.rpc('eatery_order_fallback', { p_code: order.code })
      if (!error) status = data?.status
    } catch { /* status stays null: an error text, no WhatsApp */ }
    if (!mounted.current) return
    setBusy(false)
    if (!stillSender()) { onChanged(); return }
    if (status === 'fallback') {
      actions.onWhatsApp(orderWhatsAppUrl(actions.orderDigits, buildOrderMessage(serverOrderLines(copy), copy.note, order.code, copy.delivery))).then(ok => {
        if (!ok) return
        markWhatsAppOpened(order.code, userId)
        if (mounted.current) redraw(n => n + 1)
      })
    } else setProblem(status === 'too_late' ? 'eateryAutoTooLate' : 'eateryAutoErr')
    onChanged()
  }
  const call = !opened && (view.call || lost) && !!actions?.onCall
  const body = autoBodyKey(view, { phase, canSend, canCall: !!actions?.onCall })
  const bad = phase === 'fallback'
  return (
    <View style={s.auto}>
      <View style={s.autoHead} accessibilityLiveRegion="polite">
        <Ionicons name={AUTO_PHASE[phase].icon} size={20} color={bad ? colors.dangerInk : colors.primaryDark} />
        <Text style={[s.autoTitle, bad && s.autoBad]}>{t(AUTO_PHASE[phase].title, lang)}</Text>
      </View>
      {!!body && <Text style={s.autoBody} accessibilityLiveRegion="polite">{t(body, lang)}</Text>}
      {!!call && <Button fullWidth wrap icon="call-outline" title={t('eateryAutoCall', lang)} onPress={actions.onCall} />}
      {canSend && <Button fullWidth wrap variant={call || opened ? 'secondary' : 'primary'} icon="logo-whatsapp" title={t(opened ? 'eateryAutoWaAgain' : 'eateryOrderSend', lang)} onPress={sendByWhatsApp} loading={busy} />}
      {!!problem && <Text style={s.autoBody} accessibilityLiveRegion="polite">{t(problem, lang)}</Text>}
    </View>
  )
}

// The restaurant page's card: "Siparişin" + the code, the timeline (or the cancel reason), the hint and the notify row.
export function OrderStatusCard({ order, lang, userId = null, onChanged, pushCovered = false, stale = false, actions = null }) {
  const tl = orderTimeline(order)
  const code = formatOrderCode(order.code)
  const view = autoSendView(order, nowFor(order, userId))
  // The restaurant's own timeline (and its notify row) once it has confirmed, where status is in use.
  const auto = !!view && !(view.phase === 'confirmed' && orderTimelineShown(order))
  const notify = orderNotifyView(order, pushCovered)
  const showNotify = !auto && notify !== 'none'
  return (
    <Card>
      <View style={s.head}>
        <Text style={[s.title, scale.heading, headingFace(lang)]} accessibilityRole="header">{t('eateryOsTitle', lang)}</Text>
        {order.is_test === true && <View style={s.test}><Text style={s.testText}>{t('eateryOsTest', lang)}</Text></View>}
        {!!code && <View style={s.code} accessible accessibilityLabel={t('eateryOsCode', lang).replace('{code}', () => code)}><Text style={s.codeText}>{code}</Text></View>}
      </View>
      {auto ? (
        <AutoRow order={order} view={view} lang={lang} userId={userId} actions={actions} onChanged={onChanged} />
      ) : tl.cancelled ? (
        <View style={s.cancel}>
          <Text accessibilityLiveRegion="polite">
            <Text style={s.cancelTitle}>{t('eateryOsCancelled', lang)}{tl.at ? '  ' + timeText(tl.at, lang) : ''}</Text>
            {'\n'}
            <Text style={s.cancelReason}>{t(REASON_KEY[tl.reason], lang)}</Text>
          </Text>
        </View>
      ) : (
        <View style={s.steps}>
          {tl.steps.map((st, i) => (
            <Step key={st.key} label={t(STEP_KEY[st.key], lang)} at={timeText(st.at, lang)} done={st.done} current={st.current} last={i === tl.steps.length - 1} lang={lang} />
          ))}
        </View>
      )}
      {stale && <Text style={s.stale}>{t('eateryOsStale', lang)}</Text>}
      {showNotify && <Text style={s.hint}>{t('eateryOsHint', lang)}</Text>}
      {showNotify && (notify === 'on'
        ? (
          <View style={s.note}>
            <Ionicons name="notifications" size={18} color={colors.primaryDark} />
            <Text style={s.noteText}>{t('eateryOsNotifyOn', lang)}</Text>
          </View>
        )
        : <NotifyRow order={order} lang={lang} onDone={onChanged} />)}
    </Card>
  )
}

// The list's one-line strip: <restaurant> (shrinks first) · [TEST] · <status> (never pushed off) -> that restaurant's page, where
// the card is. "Siparişin" is spoken, not shown.
// An automatic order stacks the name over the status (both are long); a real failure is red.
function OrderStrip({ order, lang, userId, onOpen }) {
  const view = autoSendView(order, nowFor(order, userId))
  const auto = !!view && !(view.phase === 'confirmed' && orderTimelineShown(order))
  const phase = auto ? autoCardPhase(view, autoOrderCopy(order.code, userId)) : null
  const status = auto ? t(AUTO_PHASE[phase].title, lang) : stepLabel(order, lang)
  const bad = phase === 'fallback'
  const ink = bad ? colors.dangerInk : colors.primaryDark
  const label = [t('eateryOsTitle', lang), order.partner_name, order.is_test === true && t('eateryOsTest', lang), status].filter(Boolean).join(', ')
  return (
    <Pressable onPress={() => onOpen(order)} accessibilityRole="button" accessibilityLabel={label}
      style={({ pressed }) => [s.strip, bad && s.stripBad, pressed && { opacity: press.small }]}>
      <Ionicons name="receipt-outline" size={18} color={ink} />
      {auto ? (
        <View style={s.stripStack}>
          <Text style={[s.stripNameStacked, { color: ink }]} numberOfLines={1}>{order.partner_name}</Text>
          <Text style={[s.stripStatusStacked, { color: ink }]} numberOfLines={2}>{status}</Text>
        </View>
      ) : <Text style={s.stripName} numberOfLines={1}>{order.partner_name}</Text>}
      {order.is_test === true && <View style={[s.testSm, bad && s.testOnBad]}><Text style={s.testText}>{t('eateryOsTest', lang)}</Text></View>}
      {!auto && <Text style={s.stripStatus} numberOfLines={1}>{status}</Text>}
      <Ionicons name="chevron-forward" size={18} color={ink} />
    </Pressable>
  )
}

// active: on screen (false while something covers it). partnerId set = the restaurant page: that restaurant's cards; unset = the
// list: one strip per order, onOpen(order) opens its restaurant. refreshKey: bump to re-read (back from the WhatsApp hand-off,
// a push tap); onReveal runs once per bump when that read has a card to show (the restaurant page scrolls up to it).
export default function EateryOrderStatusList({ lang, active = true, partnerId = null, refreshKey = 0, onReveal = null, onOpen = null, auto = null }) {
  const [orders, setOrders] = useState([])
  const [userId, setUserId] = useState(null)   // order copies are read only for the account that sent them
  const [appActive, setAppActive] = useState(AppState.currentState === 'active')
  const alive = useRef(true)
  const loadedKey = useRef(0)   // the refreshKey the rows on screen were read for
  useEffect(() => () => { alive.current = false }, [])

  const keyRef = useRef(refreshKey)
  keyRef.current = refreshKey
  const [stale, setStale] = useState(false)   // the last read failed: what is on screen may be old
  const load = useCallback(async () => {
    const key = keyRef.current
    const { data: { session } } = await supabase.auth.getSession()
    if (!alive.current) return
    setUserId(session?.user?.id ?? null)
    const data = await fetchMyOrders()
    if (!alive.current) return
    if (!data) { setStale(true); return }   // offline: keep what is on screen, and say so
    loadedKey.current = key
    setStale(false)
    setOrders(data)
  }, [])
  const [pushCovered, setPushCovered] = useState(false)
  useEffect(() => {
    if (!partnerId) return
    profilePushReachesThisPhone().then(v => { if (alive.current) setPushCovered(v) })
  }, [partnerId])

  useEffect(() => {
    const sub = AppState.addEventListener('change', st => setAppActive(st === 'active'))
    return () => sub.remove()
  }, [])
  useEffect(() => { if (active && appActive) load() }, [active, appActive, refreshKey, load])

  const [, setTick] = useState(0)
  const pending = pendingAutoOrders(orders, partnerId, Date.now(), userId)   // just sent, not in the server's list yet
  const shown = [...pending, ...orders].filter(o => orderStatusShown(o) && !autoOrderHidden(o.code) && (!partnerId || o.partner_id === partnerId))
  const poll = shouldPollOrders({ active, appActive, orders: shown })
  const revealed = useRef(0)
  useEffect(() => {
    if (!onReveal || refreshKey === 0 || revealed.current === refreshKey || (loadedKey.current !== refreshKey && pending.length === 0) || shown.length === 0) return
    revealed.current = refreshKey
    onReveal()
  })
  useEffect(() => {
    if (!poll) return
    const id = setInterval(load, ORDER_POLL_MS)
    return () => clearInterval(id)
  }, [poll, load])

  // The first five minutes of an automatic order: read every few seconds, and re-render so the timed prompts appear.
  const fast = active && appActive && shown.some(o => autoFastPoll(o, nowFor(o, userId)))
  useEffect(() => {
    if (!fast) return
    const id = setInterval(() => { setTick(n => n + 1); load() }, AUTO_POLL_MS)
    return () => clearInterval(id)
  }, [fast, load])

  if (shown.length === 0) return null
  return (
    <View style={s.list}>
      {shown.map(o => (partnerId
        ? <OrderStatusCard key={o.code} order={o} lang={lang} userId={userId} onChanged={load} pushCovered={pushCovered} stale={stale} actions={auto} />
        : <OrderStrip key={o.code} order={o} lang={lang} userId={userId} onOpen={onOpen} />))}
    </View>
  )
}

const DOT = 12
const RING = DOT + 6
const s = StyleSheet.create({
  list:        { gap: space[8] },
  head:        { flexDirection: 'row', alignItems: 'center', gap: space[8] },
  title:       { ...type.sectionHeading, color: colors.textPrimary, flex: 1 },
  test:        { borderRadius: radii.pill, backgroundColor: colors.dangerLight, paddingHorizontal: space[8], paddingVertical: 2 },
  testSm:      { borderRadius: radii.pill, backgroundColor: colors.dangerLight, paddingHorizontal: 6, paddingVertical: 1, flexShrink: 0 },
  testOnBad:   { backgroundColor: colors.surface },
  testText:    { ...type.meta, fontFamily: font.semibold, color: colors.dangerInk },
  code:        { borderRadius: radii.pill, backgroundColor: colors.soft, paddingHorizontal: space[8], paddingVertical: 2, flexShrink: 0 },
  codeText:    { ...type.meta, fontFamily: font.semibold, color: colors.textPrimary, fontVariant: ['tabular-nums'], letterSpacing: 0.5 },
  hint:        { ...type.small, color: colors.textSecondary, marginTop: space[4] },
  strip:       { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: space[8], borderRadius: radii.md, backgroundColor: colors.primaryLight, paddingHorizontal: space[12], paddingVertical: space[8] },
  stripName:   { ...type.body, fontFamily: font.semibold, color: colors.primaryDark, flex: 1, minWidth: 0 },
  stripStatus: { ...type.small, fontFamily: font.semibold, color: colors.primaryDark, flexShrink: 0, maxWidth: '60%' },
  stripBad:    { backgroundColor: colors.dangerLight },
  stripStack:  { flex: 1, minWidth: 0 },
  stripNameStacked:   { ...type.body, fontFamily: font.semibold },
  stripStatusStacked: { ...type.small },
  steps:       { marginTop: space[12] },
  auto:        { marginTop: space[12], gap: space[8] },
  autoHead:    { flexDirection: 'row', alignItems: 'center', gap: space[8] },
  autoTitle:   { ...type.body, fontFamily: font.semibold, color: colors.primaryDark, flex: 1 },
  autoBad:     { color: colors.dangerInk },
  autoBody:    { ...type.small, color: colors.textPrimary },
  step:        { flexDirection: 'row', gap: space[12], minHeight: 32 },
  rail:        { width: RING, alignItems: 'center' },
  ring:        { width: RING, height: RING, borderRadius: RING / 2, marginTop: 1, alignItems: 'center', justifyContent: 'center' },
  ringCur:     { backgroundColor: colors.primaryLight },
  dot:         { width: DOT, height: DOT, borderRadius: DOT / 2, borderWidth: 2, borderColor: colors.fieldBorder, backgroundColor: 'transparent' },
  dotDone:     { borderColor: colors.primary, backgroundColor: colors.primary },
  bar:         { flex: 1, width: 2, minHeight: 12, backgroundColor: colors.fieldBorder },
  barDone:     { backgroundColor: colors.primary },
  stepText:    { ...type.body, color: colors.textSecondary, flex: 1, paddingBottom: space[8] },
  stepDone:    { color: colors.textPrimary },
  stepCur:     { fontFamily: font.semibold, color: colors.primaryDark },
  stepTime:    { ...type.small, fontFamily: font.regular, color: colors.textSecondary, fontVariant: ['tabular-nums'] },
  cancel:      { marginTop: space[12], borderRadius: radii.md, backgroundColor: colors.dangerLight, padding: space[12], gap: space[4] },
  cancelTitle: { ...type.rowTitle, color: colors.dangerInk },
  cancelReason:{ ...type.body, color: colors.textPrimary },
  notify:      { marginTop: space[12], minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: space[8], borderRadius: radii.md, backgroundColor: colors.primaryLight, paddingHorizontal: space[12], paddingVertical: space[8] },
  notifyText:  { ...type.body, fontFamily: font.semibold, color: colors.primaryDark, flex: 1 },
  failText:    { ...type.small, color: colors.dangerInk, marginTop: space[4] },
  laterText:   { ...type.small, color: colors.textSecondary, marginTop: space[4] },
  stale:       { ...type.meta, color: colors.textSecondary, marginTop: space[4] },
  note:        { marginTop: space[12], flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: space[8], rowGap: space[4] },
  noteText:    { ...type.small, color: colors.textSecondary, flexShrink: 1, flexGrow: 1, flexBasis: 200 },
  link:        { minHeight: 44, justifyContent: 'center' },
  linkText:    { ...type.small, fontFamily: font.semibold, color: colors.primary },
})
