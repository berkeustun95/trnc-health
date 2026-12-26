// Keşfet map (EVENTS_SOCIAL overlay): one event, opened from a venue pin or a strip card. Poster, when, the
// Gidiyorum toggle, the ticket button (utils/events.js, URL unchanged) and a link to the full EventDetailScreen.
import { useEffect, useRef, useSyncExternalStore } from 'react'
import { View, Text, ScrollView, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { BottomSheet, Button, RemoteImage } from '../ui'
import PermissionPrimer from '../PermissionPrimer'
import { dismissPrimer, primerStore } from '../../utils/permissionPrimer'
import { REDESIGN } from '../../constants/redesign'
import GoingToggle from './GoingToggle'
import { EVENT_INK, venueLabel } from '../MapEvents'
import { eventIcon } from '../../constants/mapEvents'
import { openTicketUrl } from '../../utils/events'
import { addBackListener } from '../../utils/backHandler'
import { colors, type, radii, category } from '../../constants/theme'
import { t } from '../../constants/i18n'
import { liveWhen } from '../../utils/eventNow'
import { eventShareDay } from '../../constants/eventShare'

// event = the row the map holds (EventsScreen's columns), or null. onOpenDetails(event) = App's onSelectEvent via handOff.
export default function EventMapSheet({ event, lang, session, onRequireAccount, onGoingAdded, onClose, onOpenDetails, live = false, now = null }) {
  // Keep the last event while the sheet slides out, so the content does not blank mid-animation.
  const last = useRef(null)
  if (event) last.current = event
  const e = event || last.current
  const open = !!event
  const primerUp = useSyncExternalStore(primerStore.subscribe, primerStore.isUp, primerStore.isUp)

  // iOS edge swipe skips the Modal's onRequestClose: close through the back stack as every layer does.
  useEffect(() => {
    if (!open) return
    const sub = addBackListener(() => { onClose(); return true })
    return () => sub.remove()
  }, [open, onClose])

  return (
    <BottomSheet visible={open} onClose={onClose} lang={lang}
      covered={primerUp}
      overlay={REDESIGN ? <PermissionPrimer lang={lang} /> : null}
      onBackFirst={REDESIGN ? dismissPrimer : undefined}>
      {!!e && (
        <ScrollView style={s.scroll} contentContainerStyle={s.body} showsVerticalScrollIndicator={false}>
          {e.images?.[0]
            ? <RemoteImage source={{ uri: e.images[0] }} style={s.poster} resizeMode="contain" accessibilityIgnoresInvertColors />
            : <View style={[s.poster, s.posterIcon]}><Ionicons name={eventIcon(e.category)} size={40} color={EVENT_INK} /></View>}
          <Text style={s.title} accessibilityRole="header">{e.title}</Text>
          <Text style={s.when}>
            {live ? <Text style={s.nowTag}>{t('mapNow', lang)}{' · '}</Text> : null}
            {live ? liveWhen(e, now ?? new Date(), d => eventShareDay(d, lang)) : eventShareDay(e.start_date, lang)}
          </Text>
          {!!e.location && <Text style={s.where} numberOfLines={2}>{venueLabel(e.location)}</Text>}
          {/* The Preview-only sample event (utils/sampleLiveEvent.js) is not in the database: no Gidiyorum, no details page. */}
          {e.sample !== true && (
          <GoingToggle eventId={e.id} startDate={e.start_date} lang={lang} session={session}
            onRequireAccount={key => { onClose(); return onRequireAccount?.(key) }} onGoingAdded={onGoingAdded} />
          )}
          {e.ticket_url ? (
            <Button icon="ticket-outline" title={t('eventBuyTicket', lang)} onPress={() => openTicketUrl(e)} fullWidth style={s.gap} />
          ) : null}
          {e.sample !== true && <Button variant="text" icon="chevron-forward" title={t('evDetails', lang)} onPress={() => onOpenDetails(e)} fullWidth style={s.gap} />}
        </ScrollView>
      )}
    </BottomSheet>
  )
}

const s = StyleSheet.create({
  scroll:     { flexGrow: 0 },
  body:       { paddingBottom: 8 },
  poster:     { width: '100%', height: 168, borderRadius: radii.card, backgroundColor: category.explore.bg, marginBottom: 12 },
  posterIcon: { alignItems: 'center', justifyContent: 'center', backgroundColor: category.explore.bg },
  title:      { ...type.sheetTitle, color: colors.textPrimary },
  when:       { ...type.small, color: EVENT_INK, fontFamily: 'Inter_600SemiBold', marginTop: 4 },
  nowTag:     { fontFamily: 'Inter_700Bold', color: colors.dangerInk },
  where:      { ...type.small, color: colors.textSecondary, marginTop: 2 },
  gap:        { marginTop: 10 },
})
