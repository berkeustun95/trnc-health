// Etkinlikler view switch (events 1B, EVENTS_VIEWS): Tümü · Popüler · Yeni eklenenler, one choice, above the filter pills. List-driven:
// `views` is [{ key, label }]; a later slice adds a view by adding an entry. Module-level (re-renders with the screen, must not remount).
// Same look as Keşfet's Harita / Liste switch: one white pill holding the names, the chosen one teal. The screen sits on a dark photo,
// so the names need that white ground.
import { View, Text, TouchableOpacity, ScrollView, StyleSheet } from 'react-native'
import { colors, type, TAP } from '../../constants/theme'
import { useRowMore, RowMoreArrow } from './RowMore'

const SLOP = { top: 4, bottom: 4, left: 0, right: 0 }   // 36 + the pill's 4 dp inset on each side = 44

export default function EventViewRow({ views, active, onChange, lang }) {
  const more = useRowMore()
  return (
    <View style={s.wrap}>
    <View style={s.pill}>
      <ScrollView ref={more.ref} horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={s.scroll}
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
    </View>
  )
}

const s = StyleSheet.create({
  // flexShrink 0: fixed block above the dropdown row and the list. As wide as its names, never wider than the screen.
  wrap:   { flexShrink: 0, alignSelf: 'flex-start', maxWidth: '100%', paddingHorizontal: 16, paddingTop: 4 },
  pill:   { backgroundColor: colors.cardBg, borderRadius: 22, overflow: 'hidden' },
  scroll: { flexGrow: 0 },
  row:    { flexDirection: 'row', alignItems: 'center', padding: 4 },
  tab:    { minHeight: TAP - 8, paddingHorizontal: 14, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  tabOn:  { backgroundColor: colors.primary },
  text:   { ...type.small, fontFamily: 'Inter_600SemiBold', color: colors.textPrimary },
  textOn: { color: '#FFFFFF' },
})
