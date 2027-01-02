import { View, TouchableOpacity, StyleSheet } from 'react-native'
import Text from '../../ui/ScaledText'
import { Ionicons } from '@expo/vector-icons'
import { colors, type, radii, press } from '../../../constants/theme'
import { t } from '../../../constants/i18n'
import { REGION_LABEL_KEY } from '../../../constants/regions'
import { weatherChip } from './weatherChip'

export const CITY_GAP = 8
export const CITY_BTN_PAD = 12
export const CITY_WX_PAD = 8
export const CITY_WX_ICON = 18
export const CITY_WX_GAP = 4
export const CITY_CAP = 1.3

// "You're in X" is said only about a live location; the grammar differs per town, so one key each.
const IN_KEY = {
  nicosia: 'homeInNicosia', kyrenia: 'homeInKyrenia', famagusta: 'homeInFamagusta', morphou: 'homeInMorphou',
  iskele: 'homeInIskele', lefke: 'homeInLefke', karpaz: 'homeInKarpaz',
}

export default function CityLine({ lang, region, liveRegion, locationDenied, onEnableLocation, weatherData, onOpenWeather, weatherRef }) {
  const live = !locationDenied && !!IN_KEY[liveRegion]
  const nameKey = live ? IN_KEY[liveRegion] : REGION_LABEL_KEY[region]
  const wx = weatherChip(weatherData, lang)
  return (
    <View style={s.row}>
      {/* The button drops under the name when the two do not fit side by side (320dp, long languages). */}
      <View style={s.place}>
        <Text style={s.city} numberOfLines={2} maxFontSizeMultiplier={CITY_CAP} accessibilityRole="header">
          {nameKey ? t(nameKey, lang) : ''}
        </Text>
        {locationDenied && (
          <TouchableOpacity style={s.locate} onPress={onEnableLocation} activeOpacity={press.small} accessibilityRole="button">
            <Text style={s.locateText} numberOfLines={2} maxFontSizeMultiplier={CITY_CAP}>{t('homeTurnOnLocation', lang)}</Text>
          </TouchableOpacity>
        )}
      </View>
      {!!wx.temp && (
        <TouchableOpacity ref={weatherRef} collapsable={false} style={s.wx} onPress={onOpenWeather}
          activeOpacity={press.small} accessibilityRole="button" accessibilityLabel={wx.label}>
          <Ionicons name={wx.icon} size={CITY_WX_ICON} color={colors.primaryDark} />
          <Text style={s.temp} maxFontSizeMultiplier={CITY_CAP}>{wx.temp}</Text>
        </TouchableOpacity>
      )}
    </View>
  )
}

const s = StyleSheet.create({
  row:        { flexDirection: 'row', alignItems: 'center', gap: CITY_GAP, minHeight: 44 },
  place:      { flex: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: CITY_GAP },
  city:       { ...type.rowTitle, color: colors.textPrimary, flexShrink: 1 },
  locate:     { minHeight: 44, minWidth: 44, maxWidth: '100%', alignItems: 'center', justifyContent: 'center',
                paddingHorizontal: CITY_BTN_PAD, borderRadius: radii.pill, backgroundColor: colors.primaryLight },
  locateText: { ...type.small, fontFamily: 'Inter_600SemiBold', color: colors.primaryDark, textAlign: 'center' },
  wx:         { minHeight: 44, minWidth: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
                gap: CITY_WX_GAP, paddingHorizontal: CITY_WX_PAD },
  temp:       { ...type.rowTitle, color: colors.textSecondaryOnPage },
})
