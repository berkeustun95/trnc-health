import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import { View, Text, ScrollView, Image, Linking, StyleSheet } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { ScreenHeader, Button, InfoRow, RemoteImage, PageCanvas, CardSkeleton, ErrorState } from '../components/ui'
import RentalCarCard from '../components/cars/RentalCarCard'
import { CarPhoto, NoPhoto, SHOWROOM_TEAL, SHOWROOM_TEAL_LIGHT, FIRM_SIZE, FIRM_PAGE_TRANSFORMS } from '../components/cars/showroom'
import { OnPhotoContext } from '../components/ui/onPhoto'
import RentalRequestSheet from '../components/cars/RentalRequestSheet'
import DeskLanguages from '../components/cars/DeskLanguages'
import { photoUrl, placeLabel } from '../components/cars/VehicleCard'
import { loadFirmCars } from '../utils/rentalData'
import { logRentalEvent } from '../utils/rentalEvents'
import { telUrl } from '../utils/rentalRequest'
import { firmText, firmFacts, deskLanguageList, moneyLabel, hasValue } from '../utils/rentalFirm'
import { colors, category as CAT, type, radii, elevation, listBottomPad } from '../constants/theme'
import { t } from '../constants/i18n'
import { PAYMENT_LABEL_KEY, sortedImages } from '../constants/cars'

// A rental firm's page: who they are, the facts a renter needs first (age, licence, airport delivery, deposit), the ADA
// offer, then everything else the firm filled in, then its cars. An empty field is hidden (never a "—" row): partners
// leave fields empty on purpose. Free text comes in the reader's language, else the firm's Turkish (firmText).
// Opens over the list from App.js (carsStack); a car tap opens the request sheet with that car chosen.

const LOGO = 72
// Neutral stand-in for the firm's own colour (the logo ring): one constant, so a per-firm colour can replace it later.
const FIRM_RING = '#DCE3E6'
const DARK_FADE = require('../assets/oli-scenes/dark-fade.png')   // black 0.6 -> 0, flipped here so it darkens the photo's lower part
const HERO_TINT = 0.45   // flat scrim over the whole hero photo; with the fade, white text stays >= 4.5:1 even over a white photo
const HERO_BAR = 56      // the floating back-button row under the status bar
const c = CAT.city

// One card of InfoRows; rows with no value are dropped before rendering, and a card with none renders nothing.
function Rows({ rows }) {
  const shown = rows.filter(r => !!r.value)
  if (!shown.length) return null
  return (
    <View style={s.card}>
      {shown.map((r, i) => (
        <InfoRow key={r.label} icon={r.icon} label={r.label} value={r.value} category="city" divider={i < shown.length - 1} />
      ))}
    </View>
  )
}

// Photo hero: the firm's first car photo under a scrim, the logo in a ring, name and place on the photo. The description
// sits in a white card that overlaps the hero's lower edge.
function FirmHeader({ firm, lang, photoPath, carsLoaded, top, onHeroLayout }) {
  const logo = photoUrl(firm.logo_path)
  const place = placeLabel(firm.region, firm.area, lang)
  const description = firmText(firm, 'description', lang)
  return (
    <>
      <View onLayout={onHeroLayout} style={[s.hero, { paddingTop: top + HERO_BAR + 28, paddingBottom: description ? 44 : 16, marginBottom: description ? -28 : 12 }]}>
        <View style={StyleSheet.absoluteFill} pointerEvents="none">
          {photoPath
            ? <CarPhoto path={photoPath} size={FIRM_PAGE_TRANSFORMS ? FIRM_SIZE : null} style={StyleSheet.absoluteFill} />
            : carsLoaded ? <NoPhoto size={96} /> : null}
          <View style={[StyleSheet.absoluteFill, { backgroundColor: `rgba(0,0,0,${HERO_TINT})` }]} />
          <Image source={DARK_FADE} resizeMode="stretch" style={s.heroFade} accessibilityIgnoresInvertColors />
        </View>
        <View style={s.head}>
          <View style={s.ring}>
            {logo
              ? <RemoteImage source={{ uri: logo }} style={s.logo} resizeMode="contain" placeholderColor={colors.card} accessibilityIgnoresInvertColors />
              : (
                <View style={[s.logo, s.initial]} accessible={false}>
                  <Text style={s.initialText}>{(firm.name || '?').trim().charAt(0).toLocaleUpperCase('tr')}</Text>
                </View>
              )}
          </View>
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={s.name} numberOfLines={3} accessibilityRole="header">{firm.name}</Text>
            {!!place && (
              <View style={s.placeRow}>
                <Ionicons name="location-outline" size={14} color="#fff" />
                <Text style={s.place} numberOfLines={1}>{place}</Text>
              </View>
            )}
          </View>
        </View>
      </View>
      {!!description && (
        <View style={[s.card, s.descCard]}>
          <Text style={s.description}>{description}</Text>
        </View>
      )}
    </>
  )
}

export default function RentalFirmScreen({ dealer: firm, lang, onBack }) {
  const insets = useSafeAreaInsets()
  const [cars, setCars] = useState(null)
  const [carsError, setCarsError] = useState(false)
  const [sheet, setSheet] = useState({ open: false, carId: null })
  const firmId = firm?.id
  // The floating header is photo-styled only while the hero is under it; past the hero it turns into a plain bar.
  const heroH = useRef(0)
  const [pastHero, setPastHero] = useState(false)
  const onHeroLayout = useCallback(e => { heroH.current = e.nativeEvent.layout.height }, [])
  const onScroll = useCallback(e => {
    const past = heroH.current > 0 && e.nativeEvent.contentOffset.y > heroH.current - insets.top - HERO_BAR
    setPastHero(p => (p === past ? p : past))
  }, [insets.top])

  const loadCars = useCallback(() => {
    if (!firm) return
    setCars(null); setCarsError(false)
    loadFirmCars(firm).then(setCars, e => { if (__DEV__) console.warn('RentalFirmScreen:', e?.message || e); setCars([]); setCarsError(true) })
  }, [firm])
  useEffect(() => { loadCars() }, [firmId]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { logRentalEvent(firm, 'page_view') }, [firmId]) // eslint-disable-line react-hooks/exhaustive-deps

  const closeSheet = useCallback(() => setSheet(sh => ({ ...sh, open: false })), [])
  const deskLangs = useMemo(() => deskLanguageList(firm), [firm])
  if (!firm) return null

  const tx = f => firmText(firm, f, lang)
  const facts = firmFacts(firm)
  const factRows = facts.map(f => {
    if (f.kind === 'driver') {
      return { icon: 'id-card-outline', label: t('carsRentalDriver', lang), value: [
        f.minAge != null ? t('carsRentalMinAge', lang).replace('{n}', String(f.minAge)) : null,
        f.licenceYears ? t('carsRentalLicence', lang).replace('{n}', String(f.licenceYears)) : null,
      ].filter(Boolean).join(' · ') }
    }
    if (f.kind === 'airport') {
      return { icon: 'airplane-outline', label: t('carsRentalAirport', lang), value: f.free ? t('carsRentalFree', lang) : (f.fee || t('carsRentalYes', lang)) }
    }
    return { icon: 'wallet-outline', label: t('carsRentalDeposit', lang), value: [f.amount, tx('deposit_note')].filter(Boolean).join('\n') }
  })
  // A deposit note with no amount is still a fact the firm wrote.
  if (!facts.some(f => f.kind === 'deposit') && tx('deposit_note')) {
    factRows.push({ icon: 'wallet-outline', label: t('carsRentalDeposit', lang), value: tx('deposit_note') })
  }
  const heroPath = sortedImages((cars || []).find(car => sortedImages(car.vehicle_images)[0]?.storage_path)?.vehicle_images)[0]?.storage_path || null
  const offer = tx('ada_offer')
  const claim = tx('ada_offer_claim')
  const payments = (Array.isArray(firm.payment_methods) ? firm.payment_methods : []).map(m => PAYMENT_LABEL_KEY[m]).filter(Boolean)
    .map(k => t(k, lang)).join(' · ')

  const wa = !!firm.whatsapp
  const phone = firm.phone || null
  const callNow = () => { logRentalEvent(firm, 'call'); Linking.openURL(telUrl(phone)).catch(() => {}) }

  return (
    <PageCanvas flat>
      <View style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ paddingBottom: listBottomPad(insets) }} showsVerticalScrollIndicator={false}
          onScroll={onScroll} scrollEventThrottle={16}>
          <FirmHeader firm={firm} lang={lang} photoPath={heroPath} carsLoaded={cars !== null} top={insets.top} onHeroLayout={onHeroLayout} />
          <View style={s.content}>

          {(wa || !!phone) && (
            <View style={s.actions}>
              <Button title={wa ? t('carsRentalRequestCta', lang) : t('call', lang)} icon={wa ? 'logo-whatsapp' : 'call'} fullWidth wrap
                onPress={wa ? () => setSheet({ open: true, carId: null }) : callNow}
                accessibilityLabel={wa ? undefined : `${t('call', lang)} ${phone}`} />
              {wa && !!phone && (
                <Button title={t('call', lang)} icon="call" variant="secondary" fullWidth wrap onPress={callNow}
                  accessibilityLabel={`${t('call', lang)} ${phone}`} />
              )}
            </View>
          )}

          <Rows rows={factRows} />

          {!!offer && (
            <View style={s.offer}>
              <View style={s.offerHead}>
                <Ionicons name="sparkles-outline" size={16} color={SHOWROOM_TEAL_LIGHT} />
                <Text style={s.offerTitle}>{t('carsRentalOffer', lang)}</Text>
              </View>
              <Text style={s.offerText}>{offer}</Text>
              {!!claim && <Text style={s.offerClaim}><Text style={{ fontFamily: 'Inter_700Bold' }}>{`${t('carsRentalOfferClaim', lang)}: `}</Text>{claim}</Text>}
            </View>
          )}

          <Rows rows={[
            { icon: 'location-outline', label: t('carsRentalPickup', lang), value: tx('pickup_points') },
            { icon: 'time-outline', label: t('carsRentalHours', lang), value: tx('hours') },
          ]} />
          {deskLangs.length > 0 && (
            <View style={s.card}>
              <View style={s.langRow}>
                <View style={[s.langIcon, { backgroundColor: c.bg }]}><Ionicons name="chatbubbles-outline" size={17} color={c.ink} /></View>
                <View style={{ flex: 1, gap: 6 }}>
                  <Text style={s.langLabel}>{t('carsRentalLanguages', lang)}</Text>
                  <DeskLanguages languages={deskLangs} />
                </View>
              </View>
            </View>
          )}

          <Text style={s.section}>{t('carsRentalFirmCars', lang)}{cars && cars.length > 0 ? ` · ${cars.length}` : ''}</Text>
          {cars === null
            ? <CardSkeleton height={260} />
            : carsError
              ? <ErrorState lang={lang} compact onRetry={loadCars} />
              : cars.length === 0
                ? <Text style={s.none}>{t('carsDealerEmpty', lang)}</Text>
                : cars.map(car => (
                  <RentalCarCard key={car.id} car={car} lang={lang} showFirm={false} hint={t('carsRentalRequestThis', lang)}
                    onPress={() => setSheet({ open: true, carId: car.id })} />
                ))}

          <Rows rows={[
            { icon: 'calendar-outline', label: t('carsRentalMinDays', lang), value: hasValue(firm.min_days) ? String(firm.min_days) : null },
            { icon: 'repeat-outline', label: t('carsRentalLongTerm', lang), value: tx('long_term_note') },
            { icon: 'school-outline', label: t('carsRentalStudentTitle', lang), value: tx('student_note') },
            { icon: 'shield-checkmark-outline', label: t('carsRentalInsurance', lang), value: tx('insurance_note') },
            { icon: 'alert-circle-outline', label: t('carsRentalExcess', lang), value: moneyLabel(firm.excess_amount, firm.currency) },
            { icon: 'add-circle-outline', label: t('carsRentalExtras', lang), value: tx('extras') },
            { icon: 'map-outline', label: t('carsRentalDriveArea', lang), value: tx('drive_area') },
            { icon: 'card-outline', label: t('carsRentalPayment', lang), value: payments },
          ]} />
          </View>
        </ScrollView>
        <View pointerEvents="box-none" style={[s.bar, { paddingTop: insets.top }, pastHero && s.barSolid]}>
          <OnPhotoContext.Provider value={!pastHero}>
            <ScreenHeader onBack={onBack} title={null} lang={lang} />
          </OnPhotoContext.Provider>
        </View>
        <RentalRequestSheet visible={sheet.open === true} firm={firm} cars={cars || []} initialCarId={sheet.carId} lang={lang} onClose={closeSheet} />
      </View>
    </PageCanvas>
  )
}

const s = StyleSheet.create({
  content:     { paddingHorizontal: 16, gap: 12 },
  bar:         { position: 'absolute', top: 0, left: 0, right: 0 },
  barSolid:    { backgroundColor: colors.pageBase, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  hero:        { paddingHorizontal: 16, justifyContent: 'flex-end', overflow: 'hidden', backgroundColor: SHOWROOM_TEAL },
  heroFade:    { position: 'absolute', left: 0, right: 0, bottom: 0, height: '80%', transform: [{ scaleY: -1 }] },
  ring:        { padding: 3, borderRadius: radii.tile + 3, backgroundColor: FIRM_RING },
  card:        { backgroundColor: colors.card, borderRadius: radii.card, paddingHorizontal: 16, paddingVertical: 8, ...elevation.card },
  head:        { flexDirection: 'row', alignItems: 'center', gap: 14 },
  descCard:    { marginHorizontal: 16, marginBottom: 12, paddingVertical: 12 },
  logo:        { width: LOGO, height: LOGO, borderRadius: radii.tile, backgroundColor: colors.card },
  initial:     { alignItems: 'center', justifyContent: 'center', backgroundColor: c.bg },
  initialText: { fontSize: 30, lineHeight: 36, fontFamily: 'Inter_700Bold', color: c.ink },
  // Raw sizes here and on RentalCarCard (title 20/26, price 23/28, firm name 22/28) follow the Showroom mockup, no type token matches.
  name:        { ...type.sheetTitle, fontSize: 22, lineHeight: 28, color: '#fff' },
  placeRow:    { flexDirection: 'row', alignItems: 'center', gap: 4 },
  place:       { flex: 1, ...type.small, color: '#fff' },
  description: { ...type.body, color: colors.textPrimary },
  actions:     { gap: 8 },
  offer:       { padding: 16, borderRadius: radii.card, backgroundColor: SHOWROOM_TEAL, gap: 6 },
  offerHead:   { flexDirection: 'row', alignItems: 'center', gap: 6 },
  offerTitle:  { ...type.meta, fontFamily: 'Inter_700Bold', color: SHOWROOM_TEAL_LIGHT },
  offerText:   { ...type.rowTitle, color: '#fff' },
  offerClaim:  { ...type.small, color: 'rgba(255,255,255,0.86)' },
  langRow:     { flexDirection: 'row', gap: 12, paddingVertical: 8 },
  langIcon:    { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  langLabel:   { ...type.meta, color: colors.textSecondary },
  section:     { ...type.sectionHeading, color: colors.textPrimary, marginTop: 10 },
  none:        { ...type.body, color: colors.textSecondary },
})
