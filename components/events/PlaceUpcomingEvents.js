// "Burada yaklaşan etkinlikler" on an Explore place (events round 2, EVENTS_FIND): the place's upcoming approved events, through the
// curated venue links (event_venue_places). Renders nothing when there are none or the reads fail. Module-level.
import { useEffect, useState } from 'react'
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { colors } from '../../constants/theme'
import { t, dateLocale } from '../../constants/i18n'
import { fetchPlaceVenues, fetchUpcomingAtVenues } from '../../utils/eventFindData'

export default function PlaceUpcomingEvents({ placeId, lang, onOpenEvent, style }) {
  const [rows, setRows] = useState([])
  useEffect(() => {
    let gone = false
    setRows([])
    ;(async () => {
      const venues = await fetchPlaceVenues(placeId)
      const events = await fetchUpcomingAtVenues(venues)
      if (!gone) setRows(events)
    })()
    return () => { gone = true }
  }, [placeId])
  if (!rows.length || !onOpenEvent) return null
  return (
    <View style={[s.wrap, style]}>
      <Text style={s.title} accessibilityRole="header">{t('evPlaceUpcoming', lang)}</Text>
      {rows.map(e => (
        <TouchableOpacity key={e.id} style={s.row} onPress={() => onOpenEvent(e)} activeOpacity={0.8} accessibilityRole="button"
          accessibilityLabel={e.title}>
          <Ionicons name="calendar-outline" size={18} color={colors.primary} />
          <View style={{ flex: 1 }}>
            <Text style={s.name} numberOfLines={2}>{e.title}</Text>
            <Text style={s.when} numberOfLines={1}>
              {new Date(e.start_date).toLocaleDateString(dateLocale(lang), { weekday: 'short', day: 'numeric', month: 'long' })}
            </Text>
          </View>
          <Ionicons name="chevron-forward" size={16} color={colors.textSecondary} />
        </TouchableOpacity>
      ))}
    </View>
  )
}

const s = StyleSheet.create({
  wrap:  { marginTop: 20 },
  title: { fontSize: 15, fontFamily: 'Inter_700Bold', color: colors.textPrimary, marginBottom: 6 },
  row:   { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52, paddingVertical: 8,
           borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  name:  { fontSize: 14, lineHeight: 20, fontFamily: 'Inter_600SemiBold', color: colors.textPrimary },
  when:  { fontSize: 12, lineHeight: 17, fontFamily: 'Inter_400Regular', color: colors.textSecondary },
})
