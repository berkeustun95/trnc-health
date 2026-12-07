// The venue page behind an event's location row (events round 2, EVENTS_FIND): venue name, address, directions and the venue's
// upcoming events. Rendered by EventsScreen as an overlay over the event detail; back is EventsScreen's (backRef + onBack).
import { useEffect, useState } from 'react'
import { View, Text, FlatList, TouchableOpacity, Linking, StyleSheet } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { PageCanvas, ScreenHeader as KitHeader, InfoRow, Button } from '../components/ui'
import { colors as C, type, listBottomPad } from '../constants/theme'
import { t, dateLocale } from '../constants/i18n'
import { eventVenueKey } from '../utils/eventFind'
import { isEventOver } from '../utils/eventVisibility'
import { fetchVenuePlace, fetchPlaceAddress } from '../utils/eventFindData'

const whenLabel = (e, lang) => new Date(e.start_date).toLocaleDateString(dateLocale(lang),
  { weekday: 'short', day: 'numeric', month: 'long' })

export default function EventVenueScreen({ venue, event, events, lang, onBack, onOpenEvent }) {
  const insets = useSafeAreaInsets()
  const [place, setPlace] = useState(null)   // { address, latitude, longitude } of the linked Explore place, if any

  useEffect(() => {
    let gone = false
    setPlace(null)
    ;(async () => {
      const link = await fetchVenuePlace(venue)
      const p = link?.place_id ? await fetchPlaceAddress(link.place_id) : null
      if (!gone) setPlace(p)
    })()
    return () => { gone = true }
  }, [venue])

  const now = new Date()
  const upcoming = events.filter(e => eventVenueKey(e) === venue && !isEventOver(e, now))
    .sort((a, b) => new Date(a.start_date) - new Date(b.start_date))

  // The event's own pin first, else the linked place's.
  const lat = event.latitude ?? place?.latitude
  const lng = event.longitude ?? place?.longitude
  const canDirect = (lat != null && lng != null) || !!event.location_url || !!event.location
  function openDirections() {
    if (lat != null && lng != null) { Linking.openURL(`https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`); return }
    if (event.location_url) { Linking.openURL(event.location_url); return }
    if (event.location) Linking.openURL(`https://maps.google.com/?q=${encodeURIComponent(event.location)}`)
  }

  const header = (
    <View>
      <Text style={s.title} accessibilityRole="header">{venue}</Text>
      <View style={s.rows}>
        <InfoRow icon="location-outline" category="explore" label={t('labelAddress', lang)} value={event.location}
          divider={!!place?.address} />
        {!!place?.address && <InfoRow icon="map-outline" category="explore" label={t('labelAddress', lang)} value={place.address} divider={false} />}
      </View>
      {canDirect && <Button icon="navigate-outline" title={t('getDirections', lang)} onPress={openDirections} fullWidth style={s.directions} />}
      {upcoming.length > 0 && <Text style={s.section} accessibilityRole="header">{t('evVenueUpcoming', lang)}</Text>}
    </View>
  )

  return (
    <PageCanvas>
      <SafeAreaView style={s.safe} edges={['top']}>
        <KitHeader onBack={onBack} lang={lang} />
        <FlatList
          data={upcoming}
          keyExtractor={e => e.id}
          ListHeaderComponent={header}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={[s.content, { paddingBottom: listBottomPad(insets) }]}
          renderItem={({ item }) => (
            <TouchableOpacity style={s.row} onPress={() => onOpenEvent(item)} activeOpacity={0.8} accessibilityRole="button"
              accessibilityLabel={item.title}>
              <Ionicons name="calendar-outline" size={18} color={C.primary} />
              <View style={{ flex: 1 }}>
                <Text style={s.name} numberOfLines={2}>{item.title}</Text>
                <Text style={s.when} numberOfLines={1}>{whenLabel(item, lang)}</Text>
              </View>
              <Ionicons name="chevron-forward" size={16} color={C.textSecondary} />
            </TouchableOpacity>
          )}
        />
      </SafeAreaView>
    </PageCanvas>
  )
}

const s = StyleSheet.create({
  safe:       { flex: 1 },
  content:    { paddingHorizontal: 20, paddingTop: 8 },
  title:      { ...type.detailTitle, color: C.textPrimary },
  rows:       { marginTop: 12 },
  directions: { marginTop: 12 },
  section:    { ...type.rowTitle, color: C.textPrimary, marginTop: 24, marginBottom: 4 },
  row:        { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: C.divider },
  name:       { ...type.rowTitle, color: C.textPrimary },
  when:       { ...type.meta, color: C.textSecondary },
})
