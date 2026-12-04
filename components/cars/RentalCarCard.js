import { View, Text, TouchableOpacity, StyleSheet, useWindowDimensions } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { fuelLabel, gearboxLabel } from './VehicleCard'
import { CarPhoto, NoPhoto, isLargeText, SHOWROOM_TEAL, SHOWROOM_TEAL_LIGHT, COVER_SIZE, FIRM_SIZE, FIRM_PAGE_TRANSFORMS } from './showroom'
import { colors, category, radii, press, type, ellipsizeSlack } from '../../constants/theme'
import { t } from '../../constants/i18n'
import { carPrice, sortedImages } from '../../constants/cars'
import { firmText, seasonRatesOf } from '../../utils/rentalFirm'

// One rental car, Showroom look (Araç Kiralama only): a photo cover, a dark-teal body, a white price tag straddling the
// seam, make + model (year), gearbox / fuel / seats, and the firm's name. The price is in the firm's own currency (or the
// "call" label: an empty price is on purpose, 2026-11-10). Used by the list (tap = the firm page) and by the firm page
// (tap = the request for this car).
export function rentalPriceLabel(car, lang) {
  const p = carPrice({ ...car, intent: 'rent' })
  return p ? `${p}${t('carsPerDay', lang)}` : null
}

export default function RentalCarCard({ car, lang, onPress, showFirm = true, hint }) {
  const { width, fontScale } = useWindowDimensions()
  const big = isLargeText(fontScale)
  const photoH = Math.round((width - 32) * 208 / 358)
  const images = sortedImages(car.vehicle_images)
  const path = images[0]?.storage_path
  const title = `${car.make} ${car.model}`
  const specs = [
    car.gearbox ? { icon: 'cog-outline', text: gearboxLabel(car.gearbox, lang) } : null,
    car.fuel ? { icon: 'water-outline', text: fuelLabel(car.fuel, lang) } : null,
    car.seats != null ? { icon: 'people-outline', text: t('carsRentalSeats', lang).replace('{n}', String(car.seats)) } : null,
  ].filter(Boolean)
  const amount = carPrice({ ...car, intent: 'rent' })
  const per = t('carsPerDay', lang)
  const priceText = amount ? `${amount}${per}` : t('carsRentalAskPrice', lang)
  const firm = showFirm ? car.firm : null
  const adaOffer = !!firm && !!firmText(firm, 'ada_offer', lang)
  const student = !!firm && !!firmText(firm, 'student_note', lang)
  const size = showFirm ? COVER_SIZE : (FIRM_PAGE_TRANSFORMS ? FIRM_SIZE : null)
  return (
    <TouchableOpacity style={s.card} onPress={onPress} activeOpacity={press.card} accessibilityRole="button"
      accessibilityHint={hint}
      accessibilityLabel={[title, car.year != null ? String(car.year) : null, priceText, specs.map(x => x.text).join(' · '), firm?.name,
        adaOffer ? t('carsRentalAdaOffer', lang) : null, student ? t('carsRentalStudent', lang) : null].filter(Boolean).join(', ')}>
      <View style={{ height: photoH }}>
        {path ? <CarPhoto path={path} size={size} style={StyleSheet.absoluteFill} /> : <NoPhoto />}
        {(adaOffer || student) && (
          <View pointerEvents="none" style={[s.badges, { right: images.length > 1 ? 64 : 12 }]}>
            {adaOffer && <View style={[s.badge, s.badgeOffer]}><Text style={s.badgeText} numberOfLines={1}>{t('carsRentalAdaOffer', lang)}</Text></View>}
            {student && <View style={[s.badge, s.badgeStudent]}><Text style={s.badgeText} numberOfLines={1}>{t('carsRentalStudent', lang)}</Text></View>}
          </View>
        )}
        {images.length > 1 && (
          <View pointerEvents="none" style={s.count}>
            <Ionicons name="images-outline" size={12} color="#fff" />
            <Text style={s.countText}>{images.length}</Text>
          </View>
        )}
      </View>
      <View style={s.tagRow} pointerEvents="none">
        <View style={s.tag}>
          {amount
            ? <Text style={s.tagMoney} numberOfLines={1}><Text style={s.tagPrice}>{amount}</Text><Text style={s.tagPer}>{per}</Text></Text>
            : (
              <>
                <Ionicons name="call" size={16} color={colors.primaryDark} />
                <Text style={s.tagAsk} numberOfLines={2}>{t('carsRentalAskPrice', lang)}</Text>
              </>
            )}
        </View>
      </View>
      <View style={s.body}>
        <View style={big ? s.titleStack : s.titleRow}>
          <Text style={s.title} numberOfLines={big ? 3 : 2}>{title}</Text>
          {car.year != null && <Text style={s.year}>{car.year}</Text>}
        </View>
        {specs.length > 0 && (
          <View style={s.specs}>
            {specs.map(x => (
              <View key={x.icon} style={s.spec}>
                <Ionicons name={x.icon} size={14} color={SHOWROOM_TEAL_LIGHT} />
                <Text style={s.specText} numberOfLines={1}>{x.text}</Text>
              </View>
            ))}
          </View>
        )}
        {!showFirm && seasonRatesOf(car).map(r => (
          <Text key={r.range} style={s.season} numberOfLines={1}>{`${r.range} · ${r.price}${per}`}</Text>
        ))}
        {!!firm?.name && (
          <View style={s.firmRow}>
            <Ionicons name="key-outline" size={15} color={SHOWROOM_TEAL_LIGHT} />
            <Text style={s.firm} numberOfLines={big ? 2 : 1}>{firm.name}</Text>
            <Ionicons name="chevron-forward" size={16} color={SHOWROOM_TEAL_LIGHT} />
          </View>
        )}
      </View>
    </TouchableOpacity>
  )
}

const s = StyleSheet.create({
  card:         { backgroundColor: SHOWROOM_TEAL, borderRadius: radii.widget, marginBottom: 14, overflow: 'hidden',
                  shadowColor: '#000', shadowOpacity: 0.18, shadowRadius: 12, shadowOffset: { width: 0, height: 8 }, elevation: 6 },
  badges:       { position: 'absolute', top: 12, left: 12, flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  badge:        { paddingHorizontal: 10, paddingVertical: 4, borderRadius: radii.pill, maxWidth: '100%' },
  badgeOffer:   { backgroundColor: colors.primary },
  badgeStudent: { backgroundColor: category.explore.ink },
  badgeText:    { ...type.meta, fontFamily: 'Inter_700Bold', color: '#fff' },
  count:        { position: 'absolute', right: 12, top: 12, flexDirection: 'row', alignItems: 'center', gap: 4,
                  paddingHorizontal: 9, paddingVertical: 4, borderRadius: radii.pill, backgroundColor: 'rgba(0,0,0,0.6)' },
  countText:    { ...type.meta, fontFamily: 'Inter_700Bold', color: '#fff' },
  // Raw sizes below (price 23/28, title 20/26) follow the Showroom mockup, no type token matches.
  tagRow:       { marginTop: -20, paddingHorizontal: 14, alignItems: 'flex-end' },
  tag:          { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 40, maxWidth: '75%', paddingHorizontal: 14, paddingVertical: 6,
                  borderRadius: 16, backgroundColor: '#fff',
                  shadowColor: '#000', shadowOpacity: 0.2, shadowRadius: 6, shadowOffset: { width: 0, height: 4 }, elevation: 4 },
  tagMoney:     { flexShrink: 1, ...ellipsizeSlack },
  tagPrice:     { fontSize: 23, lineHeight: 28, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
  tagPer:       { fontSize: 12, lineHeight: 16, fontFamily: 'Inter_500Medium', color: colors.textSecondary },
  tagAsk:       { flexShrink: 1, fontSize: 14, lineHeight: 18, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
  body:         { paddingHorizontal: 16, paddingTop: 10, paddingBottom: 14, gap: 3 },
  titleRow:     { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  titleStack:   { alignItems: 'flex-start' },   // large text: the year goes under the name, which gets the full width
  title:        { flexShrink: 1, fontSize: 20, lineHeight: 26, fontFamily: 'Inter_700Bold', color: '#fff' },
  year:         { fontSize: 14, lineHeight: 20, fontFamily: 'Inter_600SemiBold', color: SHOWROOM_TEAL_LIGHT },
  specs:        { flexDirection: 'row', flexWrap: 'wrap', columnGap: 14, rowGap: 2 },
  spec:         { flexDirection: 'row', alignItems: 'center', gap: 5, flexShrink: 1 },
  specText:     { flexShrink: 1, fontSize: 13, lineHeight: 18, fontFamily: 'Inter_500Medium', color: 'rgba(255,255,255,0.86)' },
  season:       { fontSize: 12, lineHeight: 16, fontFamily: 'Inter_500Medium', color: 'rgba(255,255,255,0.8)' },
  firmRow:      { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 8, minHeight: 24 },
  firm:         { flex: 1, fontSize: 14, lineHeight: 20, fontFamily: 'Inter_600SemiBold', color: '#fff' },
})
