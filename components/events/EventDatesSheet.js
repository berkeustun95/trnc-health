// Yeni eklenenler (EVENTS_VIEWS): the dates behind a card's "+3 tarih". Same bottom sheet look as FilterDropdown. The screen passes the
// dates of the open card from composeView, so an ended date, one gone from the feed or nightlife for a non-adult never gets here.
import { useRef } from 'react'
import { Modal, View, Text, TouchableOpacity, ScrollView, StyleSheet } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Feather } from '@expo/vector-icons'
import { colors, TAP } from '../../constants/theme'
import { t, dateLocale } from '../../constants/i18n'

const dayLabel = (start, lang) => new Date(start).toLocaleDateString(dateLocale(lang), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })

export default function EventDatesSheet({ dates, timeLabel, onPick, onClose, lang }) {
  const insets = useSafeAreaInsets()
  const open = dates.length > 0
  const last = useRef([])   // keeps the rows on screen while the sheet slides away
  if (open) last.current = dates
  const shown = last.current
  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={onClose}>
      <TouchableOpacity style={s.backdrop} activeOpacity={1} onPress={onClose} accessibilityRole="button" accessibilityLabel={t('uiClose', lang)} />
      <View style={[s.sheet, { paddingBottom: insets.bottom + 12 }]}>
        <View style={s.handle} />
        <Text style={s.title} numberOfLines={2} accessibilityRole="header">{shown[0]?.title ?? ''}</Text>
        <ScrollView style={s.list}>
          {shown.map(e => (
            <TouchableOpacity key={e.id} style={s.row} onPress={() => open && onPick(e)} activeOpacity={0.7} accessibilityRole="button"
              accessibilityLabel={`${dayLabel(e.start_date, lang)}, ${timeLabel(e)}`}>
              <View style={s.body}>
                <Text style={s.day}>{dayLabel(e.start_date, lang)}</Text>
                <Text style={s.time}>{timeLabel(e)}</Text>
              </View>
              <Feather name="chevron-right" size={18} color={colors.textSecondary} />
            </TouchableOpacity>
          ))}
        </ScrollView>
      </View>
    </Modal>
  )
}

const s = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' },
  sheet:    { backgroundColor: colors.cardBg, borderTopLeftRadius: 20, borderTopRightRadius: 20, paddingHorizontal: 16, paddingTop: 8, maxHeight: '75%' },
  handle:   { alignSelf: 'center', width: 36, height: 4, borderRadius: 2, backgroundColor: colors.border, marginBottom: 10 },
  title:    { fontSize: 16, fontFamily: 'Inter_700Bold', color: colors.textPrimary, marginBottom: 8 },
  list:     { flexGrow: 0 },
  row:      { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: TAP, paddingVertical: 11,
              borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  body:     { flex: 1, gap: 1 },
  day:      { fontSize: 15, fontFamily: 'Inter_600SemiBold', color: colors.textPrimary },
  time:     { fontSize: 13, fontFamily: 'Inter_400Regular', color: colors.textSecondary },
})
