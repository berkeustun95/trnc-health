import { isValidElement } from 'react'
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { colors, category as CAT, type, press, TAP, withAlpha } from '../../constants/theme'
import CategoryIcon from './CategoryIcon'

// Leading icon well · title / subtitle · trailing value or chevron. 52pt minimum row.
// `onPage`: the row sits straight on PageCanvas, not in a card: icon without its well (same 36pt slot, so the row keeps its height), on-page inks, a hairline that shows there.
// `leading` accepts either { icon, category } (rendered as a CategoryIcon) or any node.
export default function ListRow({
  title, subtitle, leading, value, onPress, chevron = !!onPress, divider = false,
  destructive = false, accessibilityLabel, style, onPage = false,
}) {
  const lead = leading && !isValidElement(leading) && leading.icon
    ? onPage
      ? (
        <View style={s.bareIcon} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <Ionicons name={leading.icon} size={22} color={(CAT[leading.category] || CAT.city).ink} />
        </View>
      )
      : <CategoryIcon icon={leading.icon} category={leading.category} size={36} />
    : leading
  const body = (
    <View style={[s.row, divider && s.divider, divider && onPage && s.pageDivider, style]}>
      {lead}
      <View style={s.text}>
        <Text style={[s.title, destructive && { color: onPage ? colors.dangerInkOnPage : colors.dangerInk }]}>{title}</Text>
        {!!subtitle && <Text style={[s.sub, onPage && s.pageInk]}>{subtitle}</Text>}
      </View>
      {value != null && <Text style={[s.value, onPage && s.pageInk]} numberOfLines={1}>{value}</Text>}
      {chevron && <Ionicons name="chevron-forward" size={18} color={onPage ? colors.textSecondaryOnPage : colors.textSecondary} />}
    </View>
  )
  if (!onPress) return body
  return (
    <TouchableOpacity
      onPress={onPress}
      activeOpacity={press.small}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel || [title, subtitle, value].filter(Boolean).join(', ')}
    >
      {body}
    </TouchableOpacity>
  )
}

const s = StyleSheet.create({
  row:     { minHeight: TAP + 8, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10 },
  divider: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.divider },
  pageDivider: { borderBottomColor: withAlpha(colors.textPrimary, 0.16) },
  pageInk: { color: colors.textSecondaryOnPage },
  bareIcon:{ width: 24, height: 36, alignItems: 'center', justifyContent: 'center' },
  text:    { flex: 1 },
  title:   { ...type.rowTitle, color: colors.textPrimary },
  sub:     { ...type.small, color: colors.textSecondary, marginTop: 2 },
  value:   { ...type.body, color: colors.textSecondary, maxWidth: '45%' },
})
