// Etkinlikler search box (events round 2, EVENTS_FIND) and the Ücretsiz toggle that sits beside the dropdowns. Module-level:
// the box re-renders on every keystroke and must not remount (and drop the keyboard) with its parent.
import { View, Text, TextInput, TouchableOpacity, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { colors, type, TAP } from '../../constants/theme'
import { t } from '../../constants/i18n'

const CLEAR_SLOP = { top: 13, bottom: 13, left: 13, right: 13 }   // 18pt icon + 26 = 44

// Same pill as FilterDropdown's trigger (no chevron: it toggles, it does not open a sheet). flexShrink 0 keeps it whole
// when the dropdowns beside it give way on a 360 dp phone.
export function FreeFilterPill({ on, onPress, lang }) {
  return (
    <TouchableOpacity style={[s.pill, on && s.pillOn]} onPress={onPress} activeOpacity={0.8}
      accessibilityRole="button" accessibilityState={{ selected: on }}>
      <Text style={[s.pillText, on && s.pillTextOn]} numberOfLines={1}>{t('evFree', lang)}</Text>
    </TouchableOpacity>
  )
}

export default function EventFindBar({ query, onQuery, lang, style }) {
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
    </View>
  )
}

const s = StyleSheet.create({
  // flexShrink 0: fixed block above the scrolling list in a flex:1 column.
  wrap:       { flexShrink: 0, paddingHorizontal: 16, paddingTop: 2, paddingBottom: 4 },
  field:      { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: colors.cardBg, borderWidth: 1,
                borderColor: colors.fieldBorder, borderRadius: 20, paddingHorizontal: 14, minHeight: TAP },
  input:      { flex: 1, paddingVertical: 9, ...type.small, color: colors.textPrimary },
  pill:       { flexShrink: 0, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 10, paddingVertical: 8,
                borderRadius: 20, borderWidth: 1.5, borderColor: colors.border, backgroundColor: colors.cardBg },
  pillOn:     { borderColor: colors.primary, backgroundColor: colors.primaryLight },
  pillText:   { fontSize: 13, fontFamily: 'Inter_600SemiBold', color: colors.textPrimary },
  pillTextOn: { color: colors.primary },
})
