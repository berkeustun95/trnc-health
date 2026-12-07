// Etkinlikler search box + quick chips (events round 2, EVENTS_FIND). Module-level: it re-renders on every keystroke and
// must not remount (and drop the keyboard) with its parent. The chips mirror the Tarih dropdown (same keys) and the free flag.
import { View, Text, TextInput, TouchableOpacity, ScrollView, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { colors, type, ellipsizeSlack, TAP } from '../../constants/theme'
import { t } from '../../constants/i18n'

const CHIP_SLOP = { top: 4, bottom: 4, left: 4, right: 4 }
const CLEAR_SLOP = { top: 13, bottom: 13, left: 13, right: 13 }   // 18pt icon + 26 = 44

function QuickChip({ label, on, onPress }) {
  return (
    <TouchableOpacity style={[s.chip, on && s.chipOn]} onPress={onPress} activeOpacity={0.85} hitSlop={CHIP_SLOP}
      accessibilityRole="button" accessibilityState={{ selected: on }}>
      <Text style={[s.chipText, on && s.chipTextOn]} numberOfLines={1}>{label}</Text>
    </TouchableOpacity>
  )
}

export default function EventFindBar({ query, onQuery, dateFilter, onDate, freeOn, showFree, onFree, lang, style }) {
  return (
    <View style={[s.wrap, style]}>
      <View style={s.field}>
        <Ionicons name="search" size={17} color={colors.textSecondary} />
        <TextInput
          style={s.input}
          value={query}
          onChangeText={onQuery}
          placeholder={t('evSearchPlaceholder', lang)}
          placeholderTextColor={colors.textSecondary}
          returnKeyType="search"
          autoCorrect={false}
          autoCapitalize="none"
          maxLength={80}
          accessibilityLabel={t('evSearchPlaceholder', lang)}
        />
        {query.length > 0 && (
          <TouchableOpacity onPress={() => onQuery('')} hitSlop={CLEAR_SLOP}
            accessibilityRole="button" accessibilityLabel={t('uiClearSearch', lang)}>
            <Ionicons name="close-circle" size={18} color={colors.textSecondary} />
          </TouchableOpacity>
        )}
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={s.chips}
        style={s.chipScroll}>
        <QuickChip label={t('dateTonight', lang)} on={dateFilter === 'tonight'} onPress={() => onDate('tonight')} />
        <QuickChip label={t('dateThisWeek', lang)} on={dateFilter === 'week'} onPress={() => onDate('week')} />
        {(showFree || freeOn) && <QuickChip label={t('evFree', lang)} on={freeOn} onPress={onFree} />}
      </ScrollView>
    </View>
  )
}

const s = StyleSheet.create({
  // flexShrink 0: fixed block above the scrolling list in a flex:1 column.
  wrap:       { flexShrink: 0, paddingHorizontal: 16, paddingTop: 2, paddingBottom: 4 },
  field:      { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: colors.cardBg, borderWidth: 1,
                borderColor: colors.fieldBorder, borderRadius: 20, paddingHorizontal: 14, minHeight: TAP },
  input:      { flex: 1, paddingVertical: 9, ...type.small, color: colors.textPrimary },
  chipScroll: { flexGrow: 0, marginHorizontal: -16 },
  chips:      { flexDirection: 'row', gap: 8, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 2 },
  chip:       { paddingHorizontal: 14, minHeight: TAP, borderRadius: 20, borderWidth: 1.5, borderColor: colors.border,
                backgroundColor: colors.cardBg, justifyContent: 'center' },
  chipOn:     { borderColor: colors.primary, backgroundColor: colors.primaryLight },
  chipText:   { ...ellipsizeSlack, ...type.small, fontFamily: 'Inter_600SemiBold', color: colors.textPrimary },
  chipTextOn: { color: colors.primaryDark },
})
