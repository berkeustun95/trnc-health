import { useCallback, useEffect, useRef, useState } from 'react'
import { View, Text, Pressable, ScrollView, TextInput, AccessibilityInfo, Animated, Easing, PixelRatio, findNodeHandle, Platform, Modal, StyleSheet, useWindowDimensions } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { t, tCount } from '../constants/i18n'
import { ORDER_NOTE_MAX, PHONE_INPUT_MAX, normalizeOrderPhone, deliveryReady, cardState, shortAddress, deliveryFromEntry, orderCallOffered, eateryItemOptions, sheetFadeVisible, eateryOptionLabel, resolveLineOptions, isFreeExtra, optionDetail, formatPrice, eaterySiteHost } from '../constants/eatery'
import MapView from 'react-native-maps'
import { MAP_PROVIDER } from '../utils/googleMap'
import { loadBook, setLastUsed } from '../utils/eateryAddress'
import AddressBookSheet, { KindWell, addressLabel } from './AddressBookSheet'
import useKeyboardTop from '../utils/useKeyboardTop'
import { colors, font, type, scale, radii, space, press, motion, TAP, withAlpha } from '../constants/theme'
import { headingFace } from '../utils/headingFace'
import { ScreenHeader, Card, Button, RemoteImage, BottomSheet, PageCanvas } from './ui'
import { EateryLogo, eateryImageUrl } from './EateryBits'

// ─── Yeme-İçme: order via WhatsApp (the basket is utils/eateryBasket.js, the message constants/eatery.js) ───
// The menu has the quantity stepper and a bar; "Sepetim" (BasketPage) is a full page layered over the partner page.
// Defined outside the screen: these re-render on every tap and must not remount.

const MAX_QTY = 99
// What the Sepetim footer says under the send button (null = nothing). Set by EateryPartnerScreen's sendOrder.
const ORDER_ERR_KEY = { adult: 'eateryOrderAdultOnly', generic: 'eateryOrderErrGeneric', lost: 'eateryAutoErrLost', waiting: 'eateryAutoWaiting', rate: 'eateryOrderErrRate', account: 'eateryOrderErrAccount', prices: 'eateryOrderErrPrices', items: 'eateryOrderErrItems', closed: 'eateryOrderErrClosed' }

// 0 = a single "Ekle" pill; 1+ = [−] n [+]. Every target is 44pt.
// min / max: the options sheet's own bounds. Without min (every menu and basket row) nothing changes: the pill at 0 and the bin at 1.
// With min it is always [−] n [+], the minus dimmed at min.
export function QtyStepper({ id, name, qty, onQty, lang, min, max = MAX_QTY, mode }) {
  const bare = min == null
  const sub = key => t(key, lang).replace('{name}', () => name).replace('{qty}', () => String(qty))
  if (bare && qty < 1) {
    return (
      <Pressable onPress={() => onQty(id, 1)} style={({ pressed }) => [st.add, pressed && { opacity: press.small }]}
        accessibilityRole="button" accessibilityLabel={sub(mode === 'phone' ? 'eateryListAddA11y' : 'eateryOrderAddA11y')}>
        <Ionicons name="add" size={18} color={colors.primaryDark} />
        <Text style={st.addText} numberOfLines={1}>{t('eateryOrderAdd', lang)}</Text>
      </Pressable>
    )
  }
  return (
    <View style={st.row}>
      <Pressable onPress={() => onQty(id, -1)} disabled={!bare && qty <= min} style={({ pressed }) => [st.round, st.minus, !bare && qty <= min && st.dim, pressed && { opacity: press.small }]}
        accessibilityRole="button" accessibilityState={bare ? undefined : { disabled: qty <= min }} accessibilityLabel={sub(bare && qty === 1 ? 'eateryOrderRemove' : 'eateryOrderLess')}>
        <Ionicons name={bare && qty === 1 ? 'trash-outline' : 'remove'} size={18} color={colors.primaryDark} />
      </Pressable>
      <Text style={st.qty} accessible accessibilityLiveRegion="polite" accessibilityLabel={sub('eateryOrderQty')}>{qty}</Text>
      <Pressable onPress={() => onQty(id, 1)} disabled={qty >= max} style={({ pressed }) => [st.round, st.plus, !bare && qty >= max && st.dim, pressed && { opacity: press.small }]}
        accessibilityRole="button" accessibilityState={{ disabled: qty >= max }} accessibilityLabel={sub('eateryOrderMore')}>
        <Ionicons name="add" size={18} color={colors.onPrimary} />
      </Pressable>
    </View>
  )
}

// Pinned under the scroll view. Wide enough: "Sepete git · 3 ürün · 1.890,00 TL" on one button; on a narrow phone
// or a large font the count and total move to a line above instead of truncating.
export function OrderBar({ count, totalText, lang, onOpen, partnerName, mode = 'whatsapp', closed = false }) {
  const insets = useSafeAreaInsets()
  const { width } = useWindowDimensions()
  const stacked = width < 380 || PixelRatio.getFontScale() > 1.15
  const summary = tCount('eateryOrderCount', count, lang).replace('{total}', () => totalText)
  const go = t(mode === 'phone' ? 'eateryListGo' : 'eateryBasketGo', lang)
  return (
    <View style={[st.bar, { paddingBottom: insets.bottom + space[12] }]}>
      {closed && mode === 'whatsapp' && <View style={st.barClosed}><Text style={st.barClosedText}>{t('eateryStripClosed', lang)}</Text></View>}
      {stacked && <Text style={st.barSummary}>{summary}</Text>}
      <Button fullWidth icon={mode === 'phone' ? 'list-outline' : 'basket-outline'} title={stacked ? go : `${go} · ${summary}`} onPress={onOpen}
        accessibilityLabel={`${partnerName ? partnerName + '. ' : ''}${go}, ${summary}`} />
    </View>
  )
}

// A dish photo is partner content, shown as sent (contain) in the menu's white frame. Always a 56 box so names
// align: a dish with no photo, or one that failed to load, gets a soft tile with an icon.
function LineThumb({ photoPath }) {
  const [failed, setFailed] = useState(false)
  const uri = eateryImageUrl(photoPath)
  const photo = !!uri && !failed
  return (
    <View style={[st.thumb, !photo && st.thumbEmpty]} accessible={false} importantForAccessibility="no-hide-descendants">
      {photo
        ? <RemoteImage source={{ uri }} resizeMode="contain" style={st.fill} placeholderColor={colors.card}
            onError={() => setFailed(true)} accessibilityIgnoresInvertColors />
        : <Ionicons name="restaurant-outline" size={22} color={colors.textSecondary} />}
    </View>
  )
}

// What a line says under the dish name. Turkish shows the exact text the restaurant will read (the contract's detail); any
// other language shows its own labels in the same order. '' for a plain line. mode 'phone' (Listem): a free add reads "+maydanoz".
export function lineDetailText(line, lang, mode) {
  const bare = mode === 'phone' && line.extras.some(e => isFreeExtra(e.opt))
  if (lang === 'Turkish') return bare ? optionDetail(line.removals, line.extras, true) : line.detail || ''
  const fill = (key, vars) => Object.keys(vars).reduce((txt, k) => txt.replace('{' + k + '}', () => vars[k]), t(key, lang))
  return [
    ...line.removals.map(o => fill('eateryOptWithout', { name: eateryOptionLabel(o, lang) })),
    ...line.extras.map(({ opt, qty }) => (mode === 'phone' && isFreeExtra(opt) ? `+ ${eateryOptionLabel(opt, lang)}` : qty > 1 ? fill('eateryOptExtraLineN', { n: String(qty), name: eateryOptionLabel(opt, lang) }) : fill('eateryOptExtraLine', { name: eateryOptionLabel(opt, lang) }))),
  ].join(', ')
}

function BasketLine({ line, onQty, onEdit, formatMoney, lang, mode }) {
  const detail = line.stale ? t('eateryOptStale', lang) : lineDetailText(line, lang, mode)
  const canEdit = eateryItemOptions(line.item).length > 0
  return (
    <View style={st.line}>
      <LineThumb photoPath={line.photoPath} />
      <View style={st.lineMain}>
        <Text style={st.lineName}>{line.name}</Text>
        {!!detail && <Text style={[st.lineDetail, line.stale && st.lineStale]}>{detail}</Text>}
        <Text style={st.linePrice}>{formatMoney(line.price)}</Text>
        {canEdit && (
          <Pressable onPress={() => onEdit(line)} hitSlop={{ top: 6, bottom: 6 }} style={({ pressed }) => [st.lineEdit, pressed && { opacity: press.small }]}
            accessibilityRole="button" accessibilityLabel={t('eateryOptEditA11y', lang).replace('{name}', () => line.name)}>
            <Ionicons name="create-outline" size={16} color={colors.primaryDark} />
            <Text style={st.lineEditText}>{t('eateryOptEdit', lang)}</Text>
          </Pressable>
        )}
        <View style={st.lineFoot}>
          <QtyStepper id={line.key} name={line.name} qty={line.qty} onQty={onQty} lang={lang} />
          <Text style={st.lineTotal}>{formatMoney(line.qty * line.price)}</Text>
        </View>
      </View>
    </View>
  )
}

// ─── Per-dish options (eatery_item_options): the "Ekle" of a dish that has some, and the sheet behind it ───
// A dish with options never gets the in-row stepper: every add goes through the sheet, which builds the line (dish + options).
export function DishAddButton({ name, count, onPress, lang, mode }) {
  return (
    <View style={st.row}>
      {count > 0 && <Text style={st.inBasket} accessibilityLiveRegion="polite">{t(mode === 'phone' ? 'eateryListInList' : 'eateryOptInBasket', lang).replace('{n}', () => String(count))}</Text>}
      <Pressable onPress={onPress} style={({ pressed }) => [st.add, pressed && { opacity: press.small }]}
        accessibilityRole="button" accessibilityLabel={t(mode === 'phone' ? 'eateryListAddA11y' : 'eateryOrderAddA11y', lang).replace('{name}', () => name)}>
        <Ionicons name="add" size={18} color={colors.primaryDark} />
        <Text style={st.addText} numberOfLines={1}>{t('eateryOrderAdd', lang)}</Text>
      </Pressable>
    </View>
  )
}

// Ticked = included (the default), unticked = removed. The label says which, for screen readers too.
function RemoveRow({ label, included, onToggle, lang }) {
  return (
    <Pressable onPress={onToggle} style={({ pressed }) => [st.optRow, pressed && { opacity: press.small }]}
      accessibilityRole="checkbox" accessibilityState={{ checked: included }}
      accessibilityLabel={included ? label : `${label}, ${t('eateryOptRemoved', lang)}`}>
      <Ionicons name={included ? 'checkbox' : 'square-outline'} size={24} color={included ? colors.primaryDark : colors.textSecondary} />
      <Text style={[st.optLabel, !included && st.optLabelOff]}>{label}</Text>
    </Pressable>
  )
}

// A free add: unticked by default, ticked = one. Same look as RemoveRow, but the dim label is for "removed" only.
function FreeRow({ label, checked, onToggle }) {
  return (
    <Pressable onPress={onToggle} style={({ pressed }) => [st.optRow, pressed && { opacity: press.small }]}
      accessibilityRole="checkbox" accessibilityState={{ checked }} accessibilityLabel={label}>
      <Ionicons name={checked ? 'checkbox' : 'square-outline'} size={24} color={checked ? colors.primaryDark : colors.textSecondary} />
      <Text style={st.optLabel}>{label}</Text>
    </Pressable>
  )
}

function ExtraRow({ label, priceText, qty, max, onChange, lang }) {
  return (
    <View style={st.optRow}>
      <View style={st.extraText}>
        <Text style={st.optLabel}>{label}</Text>
        {!!priceText && <Text style={st.extraPrice}>+{priceText}</Text>}
      </View>
      <QtyStepper id={label} name={label} qty={qty} min={0} max={max} onQty={(_, d) => onChange(qty + d)} lang={lang} />
    </View>
  )
}

// Bottom fade of the options list: stacked bands of the sheet colour (BottomSheet is colors.card), alpha rising toward the footer.
const FADE_ALPHAS = [0.06, 0.14, 0.24, 0.35, 0.47, 0.59, 0.71, 0.82, 0.91, 0.97]
const FADE_BAND = space[4]
const FADE_HEIGHT = FADE_ALPHAS.length * FADE_BAND
function ScrollFade() {
  return (
    <View pointerEvents="none" importantForAccessibility="no-hide-descendants" accessibilityElementsHidden style={st.fade}>
      {FADE_ALPHAS.map((a, i) => <View key={i} style={{ height: FADE_BAND, backgroundColor: withAlpha(colors.card, a) }} />)}
    </View>
  )
}

// initial: { opts: [{ id, qty }], qty } of the line being edited (ids that no longer exist are ignored), or null for a new add.
function SheetBody({ item, lang, initial, editing, onConfirm, mode }) {
  const options = eateryItemOptions(item)
  const removals = options.filter(o => o.kind === 'remove')
  const freeExtras = options.filter(isFreeExtra)
  const extras = options.filter(o => o.kind === 'extra' && !isFreeExtra(o))
  const known = new Set(options.map(o => Number(o.id)))
  const [removed, setRemoved] = useState(() => new Set((initial?.opts || []).filter(o => known.has(o.id) && options.find(x => Number(x.id) === o.id)?.kind === 'remove').map(o => o.id)))
  const [extraQty, setExtraQty] = useState(() => Object.fromEntries((initial?.opts || []).filter(o => known.has(o.id) && options.find(x => Number(x.id) === o.id)?.kind === 'extra').map(o => [o.id, isFreeExtra(options.find(x => Number(x.id) === o.id)) ? 1 : o.qty])))
  const [qty, setQty] = useState(initial?.qty || 1)
  const opts = [...removed].map(id => ({ id, qty: 1 })).concat(Object.entries(extraQty).filter(([, q]) => q > 0).map(([id, q]) => ({ id: Number(id), qty: q })))
  const unit = resolveLineOptions(item, opts).unit
  const price = formatPrice(Math.round(unit * qty * 100) / 100, item.currency, lang)
  const { width } = useWindowDimensions()
  const stacked = width < 380 || PixelRatio.getFontScale() > 1.15   // as OrderBar: the price moves to its own line instead of truncating
  const addCta = editing ? 'eateryOptUpdateCta' : mode === 'phone' ? 'eateryListOptAddCta' : 'eateryOptAddCta'
  const [scrollM, setScrollM] = useState({ contentH: 0, viewH: 0, offsetY: 0 })
  const setM = patch => setScrollM(m => Object.keys(patch).every(k => m[k] === patch[k]) ? m : { ...m, ...patch })
  const overflows = scrollM.viewH > 0 && scrollM.contentH > scrollM.viewH
  const toggleFree = id => setExtraQty(e => ({ ...e, [id]: e[id] ? 0 : 1 }))
  const toggle = id => setRemoved(r => { const n = new Set(r); if (n.has(id)) n.delete(id); else n.add(id); return n })
  return (
    <>
      <View style={st.sheetScrollWrap}>
      <ScrollView style={st.sheetScroll} contentContainerStyle={[st.sheetContent, overflows && st.sheetContentFade]} showsVerticalScrollIndicator={false}
        scrollEventThrottle={16} onLayout={e => setM({ viewH: e.nativeEvent.layout.height })} onContentSizeChange={(_, h) => setM({ contentH: h })}
        onScroll={e => setM({ offsetY: e.nativeEvent.contentOffset.y })}>
        {removals.length > 0 && (
          <View>
            <Text style={[st.secHead, scale.name, headingFace(lang)]} accessibilityRole="header">{t('eateryOptRemoveTitle', lang)}</Text>
            <Text style={st.secHint}>{t('eateryOptRemoveHint', lang)}</Text>
            {removals.map(o => <RemoveRow key={o.id} label={eateryOptionLabel(o, lang)} included={!removed.has(Number(o.id))} onToggle={() => toggle(Number(o.id))} lang={lang} />)}
          </View>
        )}
        {freeExtras.length > 0 && (
          <View>
            <Text style={[st.secHead, scale.name, headingFace(lang)]} accessibilityRole="header">{t('eateryOptFreeTitle', lang)}</Text>
            <Text style={st.secHint}>{t('eateryOptFreeHint', lang)}</Text>
            {freeExtras.map(o => <FreeRow key={o.id} label={eateryOptionLabel(o, lang)} checked={(extraQty[o.id] || 0) > 0} onToggle={() => toggleFree(o.id)} />)}
          </View>
        )}
        {extras.length > 0 && (
          <View>
            <Text style={[st.secHead, scale.name, headingFace(lang)]} accessibilityRole="header">{t('eateryOptExtraTitle', lang)}</Text>
            {extras.map(o => (
              <ExtraRow key={o.id} label={eateryOptionLabel(o, lang)} priceText={Number(o.price) > 0 ? formatPrice(o.price, item.currency, lang) : ''} qty={extraQty[o.id] || 0}
                max={Math.max(1, Number(o.max_qty) || 1)} onChange={q => setExtraQty(e => ({ ...e, [o.id]: q }))} lang={lang} />
            ))}
          </View>
        )}
      </ScrollView>
      {sheetFadeVisible(scrollM) && <ScrollFade />}
      </View>
      <View style={st.sheetFoot}>
        <View style={st.footQtyGroup}>
          <View style={st.footQty}>
            <Text style={st.optLabel}>{t('eateryOptQtyLabel', lang)}</Text>
            <QtyStepper id={item.id} name={item.name} qty={qty} min={1} onQty={(_, d) => setQty(q => Math.min(MAX_QTY, Math.max(1, q + d)))} lang={lang} />
          </View>
          <Text style={st.footSub}>{t('eateryOptSeparateHint', lang)}</Text>
        </View>
        <View style={st.footHint}>
          <Ionicons name="information-circle-outline" size={16} color={colors.textSecondary} />
          <Text style={st.footHintText}>{t('eateryOptAllergy', lang)}</Text>
        </View>
        {stacked && <Text style={st.barSummary}>{price}</Text>}
        <Button fullWidth icon={mode === 'phone' ? 'list-outline' : 'basket-outline'} title={stacked ? t(editing ? 'updateCta' : 'eateryOrderAdd', lang) : t(addCta, lang).replace('{price}', () => price)}
          accessibilityLabel={t(addCta, lang).replace('{price}', () => price)}
          onPress={() => onConfirm({ opts, qty })} />
      </View>
    </>
  )
}

// visible: the sheet is open (the body unmounts, and so resets, when it closes). onConfirm({ opts, qty }); onClose = dismissed.
export function DishOptionsSheet({ visible, lang, item, initial = null, editing = false, onClose, onConfirm, mode }) {
  if (!item) return null
  return (
    <BottomSheet visible={visible === true} onClose={onClose} title={item.name} lang={lang}>
      <SheetBody item={item} lang={lang} initial={initial} editing={editing} onConfirm={onConfirm} mode={mode} />
    </BottomSheet>
  )
}

// "Teslimat": pick-up or delivery is REQUIRED before sending. The address comes from the address book on this phone (components/AddressEditor.js
// adds and edits it); it and its optional map pin go into the WhatsApp text only (constants/eatery.js deliveryLine). Nothing here touches the
// server. Defined outside BasketPage so it never remounts.
function DeliveryOption({ checked, label, onPress }) {
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [st.opt, checked && st.optOn, pressed && { opacity: press.small }]}
      accessibilityRole="radio" accessibilityState={{ checked }}>
      <Ionicons name={checked ? 'radio-button-on' : 'radio-button-off'} size={22} color={checked ? colors.primaryDark : colors.textSecondary} />
      <Text style={[st.optText, checked && st.optTextOn]}>{label}</Text>
    </Pressable>
  )
}

const PIN = 32
// The card's map strip: full card width. 112 is no token: tall enough that Google's logo / Apple's "Legal" label are never clipped, short
// enough to leave the basket page light. A picture only (liteMode on Android = a static image, no gestures); the pin is an overlay at its centre.
const MAP_H = 112
const MAP_DELTA = 0.004
function PinMap({ lat, lng, live }) {
  return (
    <View style={st.map} pointerEvents="none" importantForAccessibility="no-hide-descendants" accessibilityElementsHidden accessible={false}>
      {live && (
        <MapView key={`${lat},${lng}`} style={StyleSheet.absoluteFill} provider={MAP_PROVIDER} liteMode={Platform.OS === 'android'}
          initialRegion={{ latitude: lat, longitude: lng, latitudeDelta: MAP_DELTA, longitudeDelta: MAP_DELTA }}
          scrollEnabled={false} zoomEnabled={false} rotateEnabled={false} pitchEnabled={false} toolbarEnabled={false} zoomControlEnabled={false}
          showsUserLocation={false} />
      )}
      {live && <View style={st.mapPin}><Ionicons name="location" size={PIN} color={colors.primary} style={st.mapPinIcon} /></View>}
    </View>
  )
}

// open: the basket page is on screen; the map view mounts only then (delivery mode, with a pin), its empty frame stays through the slide-out.
function DeliveryCard({ lang, userId, delivery, onDelivery, onAddress, open, auto = false }) {
  const isHome = delivery.mode === 'delivery'
  const state = cardState(delivery.addressId ? delivery : null)
  const has = state !== 'none'
  const label = has ? addressLabel(delivery, lang) : ''
  const text = has ? shortAddress(delivery) : ''
  const alive = useRef(true)
  const timer = useRef(null)
  useEffect(() => () => { alive.current = false; clearTimeout(timer.current) }, [])
  const [sheet, setSheet] = useState({ open: false, book: null })
  const openSheet = async () => {
    const book = await loadBook(userId)   // read again each time: no stale list after an edit or a delete
    if (alive.current) setSheet({ open: true, book })
  }
  // BottomSheet's onClose fires only for the user's own dismissal; a close we ask for slides out unannounced. So anything that opens the
  // editor waits out the slide: the editor is an overlay of the partner page, and a Modal still on screen would cover it.
  const closeThen = fn => {
    if (timer.current) return
    setSheet(sh => ({ ...sh, open: false }))
    if (!fn) return
    timer.current = setTimeout(() => { timer.current = null; if (alive.current) fn() }, motion.sheetOut + 60)
  }
  const choose = e => { setLastUsed(userId, e.id); onDelivery(deliveryFromEntry(e)); closeThen() }
  const pickHome = async () => {
    onDelivery({ mode: 'delivery' })
    if (delivery.addressId || isHome) return
    const book = await loadBook(userId)
    const a = book.items.find(i => i.id === book.lastUsedId)
    if (!alive.current) return
    if (a) onDelivery(deliveryFromEntry(a)); else onAddress(null)   // an empty book goes straight into the editor
  }
  const a11y = `${label}. ${state === 'incomplete' ? t('eateryAddrIncomplete', lang) : text}${state === 'pin' ? `. ${t('eateryAddrPinSet', lang)}` : ''}`
  return (
    <Card>
      <Text style={st.noteLabel} accessibilityRole="header">{t('eateryDeliveryTitle', lang)}</Text>
      <View accessibilityRole="radiogroup" style={st.opts}>
        <DeliveryOption checked={delivery.mode === 'pickup'} label={t('eateryDeliveryPickup', lang)} onPress={() => onDelivery({ mode: 'pickup' })} />
        <DeliveryOption checked={isHome} label={t('eateryDeliveryHome', lang)} onPress={pickHome} />
      </View>
      {isHome && (
        <View style={st.addr}>
          {has && (
            <View style={st.sum}>
              <View style={st.sumHead} accessible accessibilityLabel={a11y}>
                <KindWell kind={delivery.kind} onTint />
                <View style={st.sumMain}>
                  <Text style={st.sumLabel} numberOfLines={1}>{label}</Text>
                  <Text style={st.sumText} numberOfLines={2}>{state === 'incomplete' ? t('eateryAddrIncomplete', lang) : text}</Text>
                </View>
              </View>
              {state === 'pin' && <PinMap lat={delivery.coords.lat} lng={delivery.coords.lng} live={open === true} />}
              {state === 'noPin' && (
                <Button variant="secondary" fullWidth icon="map-outline" title={t('eateryAddrMarkOnMap', lang)} onPress={() => onAddress(delivery, 2)} />
              )}
            </View>
          )}
          {state === 'none' && <Button variant="secondary" fullWidth icon="add" title={t('eateryAddrAdd', lang)} onPress={() => onAddress(null)} />}
          {state === 'incomplete' && <Button fullWidth icon="alert-circle-outline" title={t('eateryAddrComplete', lang)} onPress={() => onAddress(delivery)} />}
          {has && <Button variant="secondary" fullWidth icon="swap-horizontal" title={t('eateryAddrChange', lang)} onPress={openSheet} />}
          <Text style={st.hint}>{t(auto ? 'eateryAutoPrivacy' : 'eateryDeliveryPrivacy', lang)}</Text>
        </View>
      )}
      <AddressBookSheet visible={sheet.open === true} lang={lang} book={sheet.book} selectedId={delivery.addressId}
        onClose={() => setSheet(sh => ({ ...sh, open: false }))} onChoose={choose}
        onEdit={e => closeThen(() => onAddress(deliveryFromEntry(e)))} onNew={() => closeThen(() => onAddress(null))} />
    </Card>
  )
}

// Owner-demo only (EATERY_DEMO, utils/eateryBasket.js): "your basket is being sent to <site>", the lines and the total, held
// briefly before the partner's site opens. Not dismissable (it closes itself); production never renders it.
export function SiteHandoff({ visible, partner, lines, totalText, lang }) {
  const host = eaterySiteHost(partner) || ''
  return (
    <Modal visible={visible === true} transparent animationType="fade" statusBarTranslucent onRequestClose={() => {}}>
      <View style={st.handoffScrim}>
        <View style={st.handoffCard} accessibilityLiveRegion="polite">
          <EateryLogo partner={partner} width={48} height={48} radius={radii.pill} decorative />
          <Text style={st.handoffTitle} accessibilityRole="header">{t('eateryHandoffTitle', lang).replace('{host}', () => host)}</Text>
          <View style={st.handoffLines}>
            {lines.map(l => (
              <View key={l.key} style={st.handoffLine}>
                <Text style={st.handoffQty}>{l.qty}×</Text>
                <Text style={st.handoffName} numberOfLines={2}>{l.name}</Text>
              </View>
            ))}
          </View>
          <View style={st.handoffTotalRow}>
            <Text style={st.totalLabel}>{t('eateryOrderTotal', lang)}</Text>
            <Text style={st.totalVal}>{totalText}</Text>
          </View>
          <Text style={st.handoffDemo}>{t('eateryDemoLabel', lang)}</Text>
        </View>
      </View>
    </Modal>
  )
}

// Fits "+90 533 000 00 00" at text size 1; at large text the clear button drops to its own line instead of cutting the number.
// A minWidth, not a flexBasis: with a flexBasis the row did not wrap on the phone once the saved number filled in.
// The page edge and the card's padding (16 each side) cap it at the card's inside.
const PHONE_FIELD_W = 160

// "Sepetim": slides in over the partner page and slides out again (reduced motion: no slide either way). The parent
// keeps it mounted until onClosed, so Android back / the iOS edge swipe (EateryPartnerScreen's backRef flips `open`)
// animate out too. The scroll area holds everything but the footer, which stays pinned above the nav bar / keyboard.
export function BasketPage({ partner, lang, userId, open, mode = 'whatsapp', onCall, canCall = false, onSiteOrder, lines, onQty, onEditLine, formatMoney, totalText, note, onNote, delivery, onDelivery, onAddress, covered = false, onClear, onSend, onClose, onClosed, reduce, sending = false, orderError = null, ageGate = null, onSignIn, closed = false, opensText = null, auto = null }) {
  const insets = useSafeAreaInsets()
  const { width: winW, fontScale } = useWindowDimensions()
  const kbTop = useKeyboardTop()
  const footerRef = useRef(null)
  const rootRef = useRef(null)
  const noteInput = useRef(null)
  const phoneInput = useRef(null)
  const phoneBox = useRef(null)
  // The clear button goes away with the number, so a screen reader is moved to the now empty field.
  const forgetPhone = async () => {
    if (!(await auto.onForget())) return
    const h = findNodeHandle(phoneInput.current)
    if (h) AccessibilityInfo.setAccessibilityFocus(h)
  }
  const [typing, setTyping] = useState(false)   // the phone field has focus: no error yet
  const focused = useRef(null)   // the input the keyboard is for (the note or the phone)
  const scrollY = useRef(0)
  const hadKb = useRef(false)
  // Back closes the keyboard but leaves the field focused, and the next tap elsewhere is then swallowed: blur with it.
  useEffect(() => {
    if (kbTop == null && hadKb.current) { noteInput.current?.blur(); phoneInput.current?.blur() }
    hadKb.current = kbTop != null
  }, [kbTop])
  const onFocusInput = useCallback(ref => { focused.current = ref }, [])
  const onBlurInput = useCallback(ref => { if (focused.current === ref) focused.current = null }, [])
  const [lift, setLift] = useState(0)
  const measureFooter = useCallback(() => {
    if (kbTop == null) { setLift(0); return }
    // measureInWindow is window-relative and the window can start below the screen top (translucent status bar), while
    // the keyboard's screenY is screen-relative: the page root's own y gives the offset (device-diagnosed).
    const root = rootRef.current, footer = footerRef.current
    if (!root || !footer) return
    root.measureInWindow((_rx, ry) => footer.measureInWindow((_x, y, _w, h) => setLift(Math.max(0, Math.round(y + h - ry - kbTop)))))
  }, [kbTop])
  useEffect(() => { measureFooter(); const id = setTimeout(measureFooter, 250); return () => clearTimeout(id) }, [measureFooter])
  const slide = useRef(new Animated.Value(reduce ? 0 : winW)).current
  const scrollRef = useRef(null)
  const first = useRef(true)
  useEffect(() => {
    const to = open ? 0 : winW
    const done = () => { if (!open) onClosed?.() }
    if (reduce) { slide.setValue(to); done(); return }
    if (first.current && open) slide.setValue(winW)
    first.current = false
    Animated.timing(slide, { toValue: to, duration: open ? motion.sheetIn : motion.sheetOut,
      easing: open ? Easing.out(Easing.cubic) : Easing.in(Easing.cubic), useNativeDriver: true }).start(done)
  }, [open])
  // Keeps the field above the pinned footer. The note is last: scroll to the end (its counter and hint show). The phone card sits
  // above it, so it is measured.
  const reveal = useCallback(() => {
    const scroll = scrollRef.current, field = focused.current
    if (!field || !scroll) return
    if (field !== phoneBox) { scroll.scrollToEnd({ animated: !reduce }); return }
    scroll.getNativeScrollRef?.()?.measureInWindow((_x, top, _w, height) => field.current?.measureInWindow((_fx, y, _fw, h) => {
      const by = y + h > top + height ? y + h - top - height : y < top ? y - top : 0
      if (by) scroll.scrollTo({ y: Math.max(0, scrollY.current + by), animated: !reduce })
    }))
  }, [reduce])
  useEffect(() => {
    if (kbTop == null) return
    const ids = [setTimeout(reveal, 60), setTimeout(reveal, 320)]   // again once the footer lift has settled
    return () => ids.forEach(clearTimeout)
  }, [kbTop, reveal])
  const focusReveal = useCallback(ref => { onFocusInput(ref); if (hadKb.current) { setTimeout(reveal, 60) } }, [onFocusInput, reveal])
  const empty = lines.length === 0
  const phone = mode === 'phone'   // "Listem": the same lines, read out on the call; no delivery, note or send
  const site = mode === 'website'  // website partner: the basket hands off to the partner's own site, which handles checkout
  const stale = lines.some(l => l.stale)   // an option that no longer exists: nothing is sent until that line is edited or removed
  const shut = closed === true && !phone && !site   // a closed WhatsApp partner: the basket stays, only the send is off
  const msgKey = phone ? (stale ? 'eateryListStaleBlock' : null) : ageGate ? 'eateryOrderAdultOnly' : stale ? 'eateryOptStaleBlock' : orderError && !(shut && orderError === 'closed') ? ORDER_ERR_KEY[orderError] : null
  const tone = !ageGate && (stale || ['generic', 'lost', 'rate', 'account'].includes(orderError)) ? 'bad' : 'calm'   // a state or a refreshed basket is not an alarm
  const ready = deliveryReady(delivery)
  const phoneOk = !auto || normalizeOrderPhone(auto.value).ok
  const phoneBad = !phoneOk && !!auto.value.trim() && !typing
  const deliveryKey = !ready ? (delivery.mode === 'delivery' ? 'eateryDeliveryNeedAddress' : 'eateryDeliveryNeedChoose') : phoneOk || phoneBad ? null : 'eateryAutoPhoneNeed'
  const callShown = orderCallOffered(msgKey, canCall, kbTop != null)   // while it shows, the send steps down
  const showSignIn = !phone && (ageGate === 'guest' || (!ageGate && orderError === 'account'))
  useEffect(() => {
    if (msgKey) AccessibilityInfo.announceForAccessibility?.(t(msgKey, lang))   // iOS does not always speak a live region
  }, [msgKey])
  return (
    <Animated.View ref={rootRef} collapsable={false} style={[StyleSheet.absoluteFill, { transform: [{ translateX: slide }] }]} accessibilityViewIsModal>
      <PageCanvas flat>
      <SafeAreaView style={st.page} edges={['top']} {...(covered ? { importantForAccessibility: 'no-hide-descendants', accessibilityElementsHidden: true } : null)}>
        <ScreenHeader lang={lang} title={t(phone ? 'eateryListTitle' : 'eateryBasketTitle', lang)} onBack={onClose} adaHeading />
        <ScrollView ref={scrollRef} style={st.scroll} contentContainerStyle={[st.content, empty && { paddingBottom: insets.bottom + space[16] }]}
          keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}
          onScroll={e => { scrollY.current = e.nativeEvent.contentOffset.y }} scrollEventThrottle={16}>
          <View style={st.who}>
            <EateryLogo partner={partner} width={36} height={36} radius={radii.pill} decorative />
            <Text style={st.whoName}>{partner.name}</Text>
          </View>
          {empty ? (
            <View style={st.empty}>
              <Ionicons name={phone ? 'list-outline' : 'basket-outline'} size={44} color={colors.textSecondary} />
              <Text style={[st.emptyTitle, scale.heading, headingFace(lang)]} accessibilityRole="header">{t(phone ? 'eateryListEmpty' : 'eateryBasketEmpty', lang)}</Text>
              <Text style={st.emptyBody}>{t(phone ? 'eateryListEmptyBody' : 'eateryBasketEmptyBody', lang)}</Text>
              <Button variant="secondary" title={t('eateryBasketBackToMenu', lang)} onPress={onClose} style={st.emptyBtn} />
            </View>
          ) : (
            <>
              <Card padding={space[12]}>
                {lines.map((l, i) => (
                  <View key={l.key} style={i > 0 && st.lineSep}>
                    <BasketLine line={l} onQty={onQty} onEdit={onEditLine} formatMoney={formatMoney} lang={lang} mode={mode} />
                  </View>
                ))}
              </Card>
              <Button variant="text" icon="trash-outline" title={t(phone ? 'eateryListClear' : 'eateryBasketClear', lang)} onPress={onClear} style={st.clear} />
              {!phone && !site && <DeliveryCard key={userId || ''} userId={userId} lang={lang} delivery={delivery} onDelivery={onDelivery} onAddress={onAddress} open={open === true} auto={!!auto} />}
              {!phone && !site && !!auto && (
                <View ref={phoneBox} collapsable={false}>
                  <Card>
                    <Text style={st.noteLabel}>{t('eateryAutoPhoneLabel', lang)}</Text>
                    <View style={st.phoneRow}>
                      <TextInput ref={phoneInput} style={[st.phoneInput, st.phoneField, { minWidth: Math.min(PHONE_FIELD_W * fontScale, winW - 4 * space[16]) }, phoneBad && st.inputBad]} value={auto.value} onChangeText={auto.onChange} maxLength={PHONE_INPUT_MAX}
                        keyboardType="phone-pad" autoComplete="tel" textContentType="telephoneNumber" placeholder="05__ ___ __ __" placeholderTextColor={colors.textSecondary}
                        accessibilityLabel={t('eateryAutoPhoneLabel', lang)}
                        onFocus={() => { setTyping(true); focusReveal(phoneBox) }} onBlur={() => { setTyping(false); onBlurInput(phoneBox) }} />
                      {!!auto.onForget && <Button variant="text" title={t('uiClear', lang)} accessibilityLabel={`${t('uiClear', lang)}: ${t('eateryAutoPhoneLabel', lang)}`} onPress={forgetPhone} disabled={sending} style={st.phoneClear} />}
                    </View>
                    <Text style={[st.hint, phoneBad && st.errBad]} accessibilityLiveRegion="polite">{t(phoneBad ? 'eateryAutoPhoneError' : 'eateryAutoPhoneHint', lang)}</Text>
                  </Card>
                </View>
              )}
              {site && <Text style={st.listHint}>{t('eateryOrderOnSiteHint', lang).replace('{host}', () => eaterySiteHost(partner) || '')}</Text>}
              {!phone && !site && (
                <Card>
                  <Text style={st.noteLabel}>{t('eateryOrderNote', lang)}</Text>
                  <TextInput ref={noteInput} style={st.input} value={note} onChangeText={onNote} maxLength={ORDER_NOTE_MAX} multiline
                    placeholder={t('eateryOrderNotePlaceholder', lang)} placeholderTextColor={colors.textSecondary}
                    accessibilityLabel={t('eateryOrderNote', lang)} textAlignVertical="top"
                    onFocus={() => focusReveal(noteInput)} onBlur={() => onBlurInput(noteInput)} />
                  <Text style={st.counter} accessibilityElementsHidden importantForAccessibility="no">{note.length}/{ORDER_NOTE_MAX}</Text>
                  <Text style={st.hint}>{t('eateryOrderHint', lang)}</Text>
                </Card>
              )}
            </>
          )}
        </ScrollView>
        {!empty && (
          <View ref={footerRef} collapsable={false} onLayout={measureFooter} style={[st.footer, { paddingBottom: (kbTop != null ? lift : insets.bottom) + space[12] }]}>
            <View style={st.totalRow}>
              <Text style={st.totalLabel}>{t('eateryOrderTotal', lang)}</Text>
              <Text style={st.totalVal}>{totalText}</Text>
            </View>
            {phone ? (
              <>
                <Text style={st.listHint}>{t('eateryListHint', lang)}</Text>
                <Button fullWidth icon="call-outline" title={t('eateryOrderByPhone', lang)} onPress={onCall} disabled={stale} />
              </>
            ) : ageGate ? null : site ? (
              <Button fullWidth icon="open-outline" title={t('eateryOrderOnSite', lang).replace('{host}', () => eaterySiteHost(partner) || '')} onPress={onSiteOrder} disabled={stale} />
            ) : <>
              {shut && <Text accessibilityLiveRegion="polite" style={[st.errText, st.errInfo, st.closedNote]}>{t('eateryClosedNoOrder', lang)}{opensText ? ` · ${opensText}` : ''}</Text>}
              <Button fullWidth variant={callShown ? 'outline' : 'primary'} icon={auto ? 'send' : 'logo-whatsapp'} title={t(auto ? 'eateryAutoSend' : 'eateryOrderSend', lang)} loadingTitle={t('eateryOrderSending', lang)} onPress={onSend} loading={sending}
              disabled={!ready || !phoneOk || stale || shut} disabledHint={!shut && !orderError && !stale && deliveryKey && kbTop == null ? t(deliveryKey, lang) : undefined} />
            </>}
            <View accessibilityLiveRegion="polite">
              {!!msgKey && msgKey !== 'eateryOrderErrAccount' && <Text style={[st.errText, tone === 'bad' ? st.errBad : ageGate ? st.errCalm : st.errInfo]}>{t(msgKey, lang)}</Text>}
            </View>
            {callShown && (
              <Button fullWidth wrap icon="call-outline" title={t('eateryAutoCall', lang)} onPress={onCall} style={st.errBtn} />
            )}
            {showSignIn && (
              <Button variant="secondary" fullWidth title={t('eateryOrderErrAccount', lang)} onPress={onSignIn} style={st.errBtn} />
            )}
          </View>
        )}
      </SafeAreaView>
      </PageCanvas>
    </Animated.View>
  )
}

const st = StyleSheet.create({
  handoffScrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center', padding: space[24] },
  handoffCard: { alignSelf: 'stretch', backgroundColor: colors.card, borderRadius: radii.lg, padding: space[24], alignItems: 'center', gap: space[12] },
  handoffTitle: { ...type.sectionHeading, color: colors.textPrimary, textAlign: 'center' },
  handoffLines: { alignSelf: 'stretch', gap: space[8] },
  handoffLine: { flexDirection: 'row', gap: space[8] },
  handoffQty: { ...type.rowTitle, color: colors.primaryDark, minWidth: 32 },
  handoffName: { ...type.body, color: colors.textPrimary, flex: 1 },
  handoffTotalRow: { alignSelf: 'stretch', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, paddingTop: space[12] },
  handoffDemo: { ...type.meta, color: colors.textSecondary },
  add:       { minHeight: TAP, paddingHorizontal: space[16], flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space[4], borderRadius: radii.pill, borderWidth: 1.5, borderColor: colors.primary, backgroundColor: 'transparent' },
  addText:   { ...type.body, fontFamily: font.semibold, color: colors.primaryDark },
  row:       { flexDirection: 'row', alignItems: 'center', gap: space[4] },
  round:     { width: TAP, height: TAP, borderRadius: radii.pill, alignItems: 'center', justifyContent: 'center' },
  minus:     { borderWidth: 1.5, borderColor: colors.primary, backgroundColor: 'transparent' },
  plus:      { backgroundColor: colors.primary },
  qty:       { minWidth: 28, textAlign: 'center', ...type.rowTitle, fontVariant: ['tabular-nums'], color: colors.textPrimary },
  dim:       { opacity: 0.4 },
  inBasket:  { ...type.small, fontFamily: font.semibold, color: colors.primaryDark, marginRight: space[8], flexShrink: 1 },
  sheetScrollWrap:{ flexGrow: 0, flexShrink: 1 },
  sheetScroll:{ flexGrow: 0, flexShrink: 1 },
  sheetContentFade:{ paddingBottom: FADE_HEIGHT },
  fade:      { position: 'absolute', left: 0, right: 0, bottom: 0 },
  sheetContent:{ gap: space[16], paddingBottom: space[12] },
  sheetFoot: { flexShrink: 0, gap: space[8], paddingTop: space[8], borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  footQty:   { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space[12] },
  secHead:   { ...type.rowTitle, color: colors.textPrimary },
  secHint:   { ...type.small, color: colors.textSecondary, marginTop: 2 },
  footHint:  { flexDirection: 'row', alignItems: 'flex-start', gap: space[8], marginTop: space[4] },
  footQtyGroup: { gap: space[4] },
  footSub:   { ...type.small, color: colors.textSecondary },
  footHintText:{ ...type.small, color: colors.textSecondary, flex: 1 },
  optRow:    { minHeight: TAP, flexDirection: 'row', alignItems: 'center', gap: space[12], paddingVertical: space[4] },
  optLabel:  { flex: 1, ...type.body, color: colors.textPrimary },
  optLabelOff:{ color: colors.textSecondary, textDecorationLine: 'line-through' },
  extraText: { flex: 1 },
  extraPrice:{ ...type.small, fontVariant: ['tabular-nums'], color: colors.textSecondary },
  bar:       { flexShrink: 0, backgroundColor: colors.card, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, paddingHorizontal: space[16], paddingTop: space[12], gap: space[8] },
  barSummary:{ ...type.rowTitle, color: colors.textPrimary, fontVariant: ['tabular-nums'] },
  page:      { flex: 1 },
  scroll:    { flex: 1 },
  content:   { paddingHorizontal: space[16], paddingTop: space[8], paddingBottom: space[16], gap: space[12] },
  footer:    { flexShrink: 0, backgroundColor: colors.card, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, paddingHorizontal: space[16], paddingTop: space[12], gap: space[8] },
  who:       { flexDirection: 'row', alignItems: 'center', gap: space[12] },
  whoName:   { flex: 1, ...type.rowTitle, color: colors.textPrimary },
  line:      { flexDirection: 'row', alignItems: 'flex-start', gap: space[12], paddingVertical: space[8] },
  lineSep:   { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  lineMain:  { flex: 1 },
  lineDetail:{ ...type.small, color: colors.textPrimary, marginTop: 2 },
  lineStale: { color: colors.dangerInk },
  lineEdit:  { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: space[4], minHeight: 32 },
  lineEditText:{ ...type.small, fontFamily: font.semibold, color: colors.primaryDark },
  lineName:  { ...type.body, fontFamily: font.semibold, color: colors.textPrimary },
  linePrice: { ...type.small, fontVariant: ['tabular-nums'], color: colors.textSecondary, marginTop: 2 },
  lineFoot:  { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', columnGap: space[12], marginTop: space[8] },
  lineTotal: { ...type.rowTitle, fontVariant: ['tabular-nums'], color: colors.textPrimary, marginLeft: 'auto' },
  thumb:     { width: 56, height: 56, borderRadius: radii.md, overflow: 'hidden', backgroundColor: colors.card, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  thumbEmpty:{ backgroundColor: colors.soft, borderWidth: 0 },
  fill:      { width: '100%', height: '100%' },
  closedNote: { marginBottom: space[8] },
  barClosed: { alignSelf: 'center', backgroundColor: colors.soft, borderRadius: radii.pill, paddingHorizontal: 10, paddingVertical: 2, marginBottom: space[8] },
  barClosedText: { ...type.caption, color: colors.textPrimary },
  errText:   { ...type.small, textAlign: 'center' },
  errBad:    { color: colors.dangerInk },
  errCalm:   { color: colors.textSecondary },
  errInfo:   { color: colors.textPrimary },
  errBtn:    { marginTop: space[8] },
  opts:      { gap: space[8] },
  opt:       { minHeight: TAP, flexDirection: 'row', alignItems: 'center', gap: space[12], paddingHorizontal: space[12], paddingVertical: space[8], borderRadius: radii.md, borderWidth: 1, borderColor: colors.fieldBorder, backgroundColor: 'transparent' },
  optOn:     { borderColor: colors.primary, backgroundColor: colors.primaryLight },
  optText:   { flex: 1, ...type.body, color: colors.textPrimary },
  optTextOn: { fontFamily: font.semibold, color: colors.primaryDark },
  addr:      { marginTop: space[12], gap: space[8] },
  sum:       { padding: space[12], gap: space[12], borderRadius: radii.card, backgroundColor: colors.soft, overflow: 'hidden' },   // the map inside keeps radii.md: the strip's own corners sit 12pt (the padding) away from it, so the clip never reaches the map's attribution
  sumHead:   { flexDirection: 'row', alignItems: 'center', gap: space[12] },
  sumMain:   { flex: 1, gap: 2 },   // label and address read as one pair: closer than space[4]
  sumLabel:  { ...type.rowTitle, color: colors.textPrimary },
  sumText:   { ...type.body, color: colors.textPrimary },
  map:       { height: MAP_H, borderRadius: radii.md, overflow: 'hidden', backgroundColor: colors.border },
  mapPin:    { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  mapPinIcon:{ marginBottom: PIN },
  clear:     { alignSelf: 'flex-start', marginTop: -space[8] },
  totalRow:  { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space[12] },
  totalLabel:{ ...type.sectionHeading, color: colors.textPrimary },
  totalVal:  { ...type.sectionHeading, fontVariant: ['tabular-nums'], color: colors.textPrimary },
  noteLabel: { ...type.rowTitle, color: colors.textPrimary, marginBottom: space[8] },
  input:     { minHeight: 72, maxHeight: 140, ...type.body, color: colors.textPrimary, borderWidth: 1, borderColor: colors.fieldBorder, borderRadius: radii.md, backgroundColor: 'transparent', paddingHorizontal: space[12], paddingVertical: space[8] },
  phoneInput:{ minHeight: TAP, ...type.body, color: colors.textPrimary, borderWidth: 1, borderColor: colors.fieldBorder, borderRadius: radii.md, backgroundColor: 'transparent', paddingHorizontal: space[12], paddingVertical: space[8] },
  phoneRow:  { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', gap: space[8] },
  phoneField:{ flex: 1 },
  phoneClear:{ marginEnd: -space[8] },
  inputBad:  { borderColor: colors.dangerInk },
  counter:   { ...type.meta, color: colors.textSecondary, alignSelf: 'flex-end', marginTop: space[4] },
  hint:      { ...type.small, color: colors.textSecondary, marginTop: space[8] },
  listHint:  { ...type.small, color: colors.textSecondary, textAlign: 'center' },
  empty:     { alignItems: 'center', paddingVertical: space[24] * 2, paddingHorizontal: space[16], gap: space[8] },
  emptyTitle:{ ...type.sectionHeading, color: colors.textPrimary, textAlign: 'center', marginTop: space[8] },
  emptyBody: { ...type.body, color: colors.textSecondary, textAlign: 'center' },
  emptyBtn:  { marginTop: space[12], alignSelf: 'stretch' },
})
