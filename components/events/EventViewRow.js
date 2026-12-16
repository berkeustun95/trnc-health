// Etkinlikler view switch (events 1B, EVENTS_VIEWS): Tümü · Popüler · Yeni eklenenler, one choice, above the filter pills. List-driven:
// `views` is [{ key, label }]; a later slice adds a view by adding an entry. Module-level (re-renders with the screen, must not remount).
// It reads as a switch, not a filter: filled when chosen, plain text when not, no outline (the dropdown pills below are outlined).
import { View, Text, TouchableOpacity, ScrollView, StyleSheet } from 'react-native'
import { colors, type, TAP, space } from '../../constants/theme'
import { useRowMore, RowMoreArrow } from './RowMore'

const SLOP = { top: 0, bottom: 0, left: 4, right: 4 }

export default function EventViewRow({ views, active, onChange, lang }) {
  const more = useRowMore()
  return (
    <View style={s.wrap}>
      <ScrollView ref={more.ref} horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
        contentContainerStyle={s.row} accessibilityRole="tablist" {...more.props}>
        {views.map(v => {
          const on = v.key === active
          return (
            <TouchableOpacity key={v.key} style={[s.tab, on && s.tabOn]} onPress={() => onChange(v.key)} activeOpacity={0.8} hitSlop={SLOP}
              accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={v.label}>
              <Text style={[s.text, on && s.textOn]} numberOfLines={1}>{v.label}</Text>
            </TouchableOpacity>
          )
        })}
      </ScrollView>
      {more.more && <RowMoreArrow onPress={() => more.ref.current?.scrollToEnd({ animated: true })} lang={lang} />}
    </View>
  )
}

const s = StyleSheet.create({
  // flexShrink 0: fixed block above the dropdown row and the list.
  wrap:   { flexShrink: 0 },
  row:    { flexDirection: 'row', alignItems: 'center', gap: space[8], paddingHorizontal: 16, paddingTop: 4 },
  tab:    { minHeight: TAP, paddingHorizontal: 16, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: 'transparent' },
  tabOn:  { backgroundColor: colors.primaryDark },
  text:   { ...type.small, fontFamily: 'Inter_600SemiBold', color: colors.textSecondary },
  textOn: { color: '#FFFFFF' },
})
