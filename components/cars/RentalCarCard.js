import { View, Text, TouchableOpacity, StyleSheet, useWindowDimensions } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { RemoteImage } from '../ui'
import { CARD_BG } from '../ui/ModuleScreen'
import { photoUrl, fuelLabel, gearboxLabel } from './VehicleCard'
import { colors, category, type, radii, elevation, press } from '../../constants/theme'
import { t } from '../../constants/i18n'
import { carPrice, sortedImages } from '../../constants/cars'
import { firmText, seasonRatesOf } from '../../utils/rentalFirm'

// One rental car: photo, make + model (year), gearbox · fuel · seats, the price per day in the firm's own currency
// (or the "call" label: an empty price is on purpose, 2026-11-10), the firm's name and its badges. Used by the list
// (tap = the firm page) and by the firm page (tap = the request for this car).
export function rentalPriceLabel(car, lang) {
  const p = carPrice({ ...car, intent: 'rent' })
  return p ? `${p}${t('carsPerDay', lang)}` : null
}

export default function RentalCarCard({ car, lang, onPress, showFirm = true, hint, solid = false }) {
  const { width } = useWindowDimensions()
  const photoH = Math.round((width - 32) * 0.56)
  const images = sortedImages(car.vehicle_images)
  const uri = photoUrl(images[0]?.storage_path)
  const title = `${car.make} ${car.model}`
  const specs = [
    car.gearbox ? gearboxLabel(car.gearbox, lang) : null,
    car.fuel ? fuelLabel(car.fuel, lang) : null,
    car.seats != null ? t('carsRentalSeats', lang).replace('{n}', String(car.seats)) : null,
  ].filter(Boolean).join(' · ')
  const price = rentalPriceLabel(car, lang)
  const priceText = price || t('carsRentalAskPrice', lang)
  const firm = showFirm ? car.firm : null
  const adaOffer = !!firm && !!firmText(firm, 'ada_offer', lang)
  const student = !!firm && !!firmText(firm, 'student_note', lang)
  return (
    <TouchableOpacity style={[s.card, solid && s.cardSolid]} onPress={onPress} activeOpacity={press.card} accessibilityRole="button"
      accessibilityHint={hint}
      accessibilityLabel={[title, car.year != null ? String(car.year) : null, priceText, specs, firm?.name,
        adaOffer ? t('carsRentalAdaOffer', lang) : null, student ? t('carsRentalStudent', lang) : null].filter(Boolean).join(', ')}>
      <View style={{ height: photoH }}>
        {uri
          ? <RemoteImage source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" accessibilityIgnoresInvertColors />
          : <View style={[StyleSheet.absoluteFill, s.noPhoto]}><Ionicons name="car-outline" size={44} color={category.city.ink} /></View>}
        {(adaOffer || student) && (
          <View pointerEvents="none" style={s.badges}>
            {adaOffer && <View style={[s.badge, s.badgeOffer]}><Text style={s.badgeText} numberOfLines={1}>{t('carsRentalAdaOffer', lang)}</Text></View>}
            {student && <View style={[s.badge, s.badgeStudent]}><Text style={s.badgeText} numberOfLines={1}>{t('carsRentalStudent', lang)}</Text></View>}
          </View>
        )}
        <View pointerEvents="none" style={s.price}>
          <Text style={s.priceText} numberOfLines={1}>{priceText}</Text>
        </View>
        {images.length > 1 && (
          <View pointerEvents="none" style={s.count}>
            <Ionicons name="images-outline" size={12} color="#fff" />
            <Text style={s.countText}>{images.length}</Text>
          </View>
        )}
      </View>
      <View style={s.body}>
        <View style={s.titleRow}>
          <Text style={s.title} numberOfLines={1}>{title}</Text>
          {car.year != null && <Text style={s.year}>{car.year}</Text>}
        </View>
        {!!specs && <Text style={s.specs} numberOfLines={1}>{specs}</Text>}
        {!showFirm && seasonRatesOf(car).map(r => (
          <Text key={r.range} style={s.season} numberOfLines={1}>{`${r.range} · ${r.price}${t('carsPerDay', lang)}`}</Text>
        ))}
        {!!firm?.name && (
          <View style={s.firmRow}>
            <Ionicons name="key-outline" size={13} color={colors.primaryDark} />
            <Text style={s.firm} numberOfLines={1}>{firm.name}</Text>
            <Ionicons name="chevron-forward" size={14} color={colors.primaryDark} />
          </View>
        )}
      </View>
    </TouchableOpacity>
  )
}

const s = StyleSheet.create({
  card:         { backgroundColor: CARD_BG, borderRadius: radii.card, marginBottom: 12, overflow: 'hidden', ...elevation.card },
  cardSolid:    { backgroundColor: colors.card },
  noPhoto:      { backgroundColor: category.city.bg, alignItems: 'center', justifyContent: 'center' },
  badges:       { position: 'absolute', top: 12, left: 12, right: 12, flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  badge:        { paddingHorizontal: 10, paddingVertical: 4, borderRadius: radii.pill, maxWidth: '100%' },
  badgeOffer:   { backgroundColor: colors.primary },
  badgeStudent: { backgroundColor: category.explore.ink },
  badgeText:    { ...type.meta, fontFamily: 'Inter_700Bold', color: '#fff' },
  price:        { position: 'absolute', left: 12, bottom: 12, maxWidth: '70%', paddingHorizontal: 12, paddingVertical: 6,
                  borderRadius: radii.pill, backgroundColor: 'rgba(0,0,0,0.68)' },
  priceText:    { ...type.rowTitle, fontFamily: 'Inter_700Bold', color: '#fff' },
  count:        { position: 'absolute', right: 12, bottom: 12, flexDirection: 'row', alignItems: 'center', gap: 4,
                  paddingHorizontal: 9, paddingVertical: 4, borderRadius: radii.pill, backgroundColor: 'rgba(0,0,0,0.6)' },
  countText:    { ...type.meta, fontFamily: 'Inter_700Bold', color: '#fff' },
  body:         { paddingHorizontal: 14, paddingTop: 12, paddingBottom: 14, gap: 4 },
  titleRow:     { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  title:        { flex: 1, ...type.rowTitle, fontSize: 16, color: colors.textPrimary },
  year:         { ...type.small, fontFamily: 'Inter_700Bold', color: colors.primaryDark },
  specs:        { ...type.small, color: colors.textSecondary },
  season:       { ...type.meta, color: colors.textSecondary },
  firmRow:      { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 2 },
  firm:         { flex: 1, ...type.meta, fontFamily: 'Inter_700Bold', color: colors.primaryDark },
})
