import { View, Text, Image, Modal, TouchableOpacity, StyleSheet, Linking } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { colors, radius, scale } from '../../constants/theme'
import { t } from '../../constants/i18n'
import { headingFace } from '../../utils/headingFace'
import { nightWeatherIcon } from './redesign/weatherChip'
import { uvLevel, weatherIcon, weatherLabelKey } from '../../utils/facilityUtils'

// Everything the V1 weather card showed when expanded, moved behind the hero's
// temperature pill.
//
// ─── WHY THIS EXISTS AT ALL ─────────────────────────────────────────────────
// The V2 anatomy has no weather row. Left at that, the redesign would silently drop the
// UV index, the sunscreen warning and the four-day forecast — a real loss on an island
// where the summer UV index reaches 11, dressed up as a layout decision. So the hero
// shows the one number people glance at and this carries the rest. Nothing from the old
// card is gone; it moved one tap away.
//
// The 4-day slice, the UV thresholds and the icon/description mapping are the SAME
// helpers the old card used (utils/facilityUtils.js) — this is a re-housing, not a
// reimplementation, so there is no second copy of the UV bands to drift.
// `photo` (redesign only): the current weather's photo from constants/weatherPhotos.js, same
// mapping and night variants as the Home v2 tile had. No text sits on it. V2 passes none.
export default function WeatherSheet({ visible, weatherData, lang, locale, onClose, photo }) {
  const cur = weatherData?.current
  const daily = weatherData?.daily
  const uv = cur ? uvLevel(cur.uv_index) : null
  const days = (daily?.time ?? []).slice(0, 4)
  const nightIcon = nightWeatherIcon(weatherData)

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <TouchableOpacity style={s.backdrop} activeOpacity={1} onPress={onClose}>
        <View style={s.sheet} onStartShouldSetResponder={() => true}>
          <View style={s.header}>
            <Text style={[s.title, scale.heading, headingFace(lang)]}>{t('homeWeatherTitle', lang)}</Text>
            <TouchableOpacity onPress={onClose} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }} accessibilityRole="button" accessibilityLabel={t('uiClose', lang)} >
              <Ionicons name="close" size={22} color={colors.textSecondary} />
            </TouchableOpacity>
          </View>

          {/* No `cur` is a normal state, not an error: App.js swallows a failed
              weather call and leaves weatherData null. The hero hides its
              temperature pill in that case, so this sheet is unreachable — but it
              renders a truthful empty rather than crashing if it is ever opened
              another way. */}
          {!!photo && !!cur && (
            <Image source={photo} style={s.photo} resizeMode="cover" accessibilityIgnoresInvertColors />
          )}

          {!cur ? (
            <Text style={s.empty}>{t('noResultsTitle', lang)}</Text>
          ) : (
            <>
              <View style={s.nowRow}>
                {nightIcon
                  ? <Ionicons name={nightIcon} size={26} color={colors.primaryDark} />
                  : <Text style={s.nowEmoji}>{weatherIcon(cur.symbol)}</Text>}
                <Text style={s.nowTemp}>{Math.round(cur.temperature_2m)}°C</Text>
                <Text style={s.nowDesc} numberOfLines={1}>{t(weatherLabelKey(cur.symbol), lang)}</Text>
                <View style={{ flex: 1 }} />
                {uv && (
                  <View style={[s.uvBadge, { backgroundColor: uv.color }]}>
                    <Text style={s.uvBadgeText}>UV {Math.round(cur.uv_index)}</Text>
                  </View>
                )}
              </View>

              <View style={s.stats}>
                <Text style={s.stat}>💧 {cur.relative_humidity_2m}%</Text>
                <Text style={s.stat}>💨 {Math.round(cur.wind_speed_10m)} km/h</Text>
                <Text style={s.stat}>{t('feelsLike', lang)} {Math.round(cur.apparent_temperature)}°C</Text>
                {uv && <Text style={s.stat}>{t(uv.key, lang)}</Text>}
              </View>

              {uv?.warn && <Text style={s.warn}>🧴 {t('uvSunscreen', lang)}</Text>}

              {days.length > 0 && (
                <View style={s.forecast}>
                  {days.map((date, i) => {
                    const label = i === 0
                      ? t('todayLabel', lang)
                      : new Date(date + 'T12:00:00').toLocaleDateString(locale, { weekday: 'short' })
                    return (
                      <View key={date} style={s.day}>
                        <Text style={s.dayLabel}>{label}</Text>
                        <Text style={s.dayIcon}>{weatherIcon(daily.symbol[i])}</Text>
                        <Text style={s.dayMax}>{Math.round(daily.temperature_2m_max[i])}°</Text>
                        <Text style={s.dayMin}>{Math.round(daily.temperature_2m_min[i])}°</Text>
                      </View>
                    )
                  })}
                </View>
              )}
              <WeatherCredit lang={lang} style={{ marginTop: 16 }} />
            </>
          )}
        </View>
      </TouchableOpacity>
    </Modal>
  )
}

// MET Norway's data is CC BY 4.0 / NLOD: credit, a link to the licence, and a note that we
// changed it (the timeseries is aggregated into "now" and four days). Wherever weather is
// shown in full; the hero's temperature pill opens this sheet, so it is one tap from there.
const MET_LICENCE_URL = 'https://api.met.no/doc/License'
export function WeatherCredit({ lang, style }) {
  return (
    <TouchableOpacity onPress={() => Linking.openURL(MET_LICENCE_URL).catch(() => {})}
      activeOpacity={0.7} accessibilityRole="link" style={[s.credit, style]}>
      <Text style={s.creditText}>{t('weatherCredit', lang)}</Text>
      <Ionicons name="open-outline" size={11} color={colors.textSecondary} />
    </TouchableOpacity>
  )
}

const s = StyleSheet.create({
  credit:     { flexDirection: 'row', alignItems: 'center', gap: 4 },
  creditText: { flexShrink: 1, fontSize: 11, fontFamily: 'Inter_400Regular', color: colors.textSecondary },
  backdrop:   { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  sheet:      { backgroundColor: colors.cardBg, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, padding: 20, paddingBottom: 34 },
  photo:      { width: '100%', height: 132, borderRadius: radius.lg, marginBottom: 16, backgroundColor: colors.border },
  header:     { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 16 },
  title:      { flexShrink: 1, fontSize: 17, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
  empty:      { fontSize: 14, fontFamily: 'Inter_400Regular', color: colors.textSecondary, textAlign: 'center', paddingVertical: 24 },
  nowRow:     { flexDirection: 'row', alignItems: 'center', gap: 8 },
  nowEmoji:   { fontSize: 26 },
  nowTemp:    { fontSize: 22, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
  nowDesc:    { fontSize: 13, fontFamily: 'Inter_400Regular', color: colors.textSecondary, flexShrink: 1 },
  uvBadge:    { borderRadius: 6, paddingHorizontal: 8, paddingVertical: 4 },
  uvBadgeText:{ fontSize: 11, fontFamily: 'Inter_700Bold', color: '#fff' },
  stats:      { flexDirection: 'row', flexWrap: 'wrap', gap: 12, paddingTop: 14, marginTop: 14, borderTopWidth: 1, borderTopColor: colors.border },
  stat:       { fontSize: 13, fontFamily: 'Inter_400Regular', color: colors.textSecondary },
  warn:       { fontSize: 13, fontFamily: 'Inter_400Regular', color: colors.textSecondary, paddingTop: 10 },
  forecast:   { flexDirection: 'row', justifyContent: 'space-between', paddingTop: 14, marginTop: 14, borderTopWidth: 1, borderTopColor: colors.border },
  day:        { flex: 1, alignItems: 'center', gap: 4 },
  dayLabel:   { fontSize: 12, fontFamily: 'Inter_700Bold', color: colors.textSecondary },
  dayIcon:    { fontSize: 18 },
  dayMax:     { fontSize: 14, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
  dayMin:     { fontSize: 13, fontFamily: 'Inter_400Regular', color: colors.textSecondary },
})
