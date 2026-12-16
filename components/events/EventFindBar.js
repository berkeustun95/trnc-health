// Etkinlikler search box (events round 2, EVENTS_FIND) and the Ücretsiz toggle that sits beside the dropdowns. Module-level:
// the box re-renders on every keystroke and must not remount (and drop the keyboard) with its parent.
import { useState } from 'react'
import { View, Text, TextInput, TouchableOpacity, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { colors, type, TAP, spacing } from '../../constants/theme'
import { t } from '../../constants/i18n'

const CLEAR_SLOP = { top: 13, bottom: 13, left: 13, right: 13 }   // 18pt icon + 26 = 44
const PILL_SLOP = { top: 5, bottom: 5, left: 4, right: 4 }         // a ~35 dp pill reaches 44 dp tall

// Same pill as FilterDropdown's trigger (no chevron: it toggles, it does not open a sheet). flexShrink 0 keeps it whole.
export function FreeFilterPill({ on, onPress, lang, style }) {
  return (
    <TouchableOpacity style={[s.pill, on && s.pillOn, style]} onPress={onPress} activeOpacity={0.8} hitSlop={PILL_SLOP}
      accessibilityRole="checkbox" accessibilityState={{ checked: on }} accessibilityLabel={t('evFree', lang)}>
      {on && <Ionicons name="checkmark" size={14} color={colors.primaryDark} />}
      <Text style={[s.pillText, on && s.pillTextOn]} numberOfLines={1}>{t('evFree', lang)}</Text>
    </TouchableOpacity>
  )
}

export default function EventFindBar({ query, onQuery, lang, style }) {
  const [focused, setFocused] = useState(false)
  return (
    <View style={[s.wrap, style]}>
      <View style={[s.field, focused && s.fieldFocus]}>
        <Ionicons name="search" size={17} color={colors.textSecondary} />
        <TextInput
          style={s.input}
          value={query}
          onChangeText={onQuery}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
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
  field:      { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, backgroundColor: colors.cardBg, borderWidth: 1.5,
                borderColor: colors.fieldBorder, borderRadius: 20, paddingHorizontal: 14, minHeight: TAP },
  fieldFocus: { borderColor: colors.primary },
  input:      { flex: 1, paddingVertical: 9, ...type.small, color: colors.textPrimary },
  pill:       { flexShrink: 0, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.xs, paddingHorizontal: 12,
                paddingVertical: 8, borderRadius: 20, borderWidth: 1.5, borderColor: colors.border, backgroundColor: colors.cardBg },
  pillOn:     { borderColor: colors.primary, backgroundColor: colors.primaryLight },
  pillText:   { fontSize: 13, fontFamily: 'Inter_600SemiBold', color: colors.textPrimary },
  pillTextOn: { color: colors.primaryDark },
})
