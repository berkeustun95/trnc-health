import { View, Text, TouchableOpacity, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { colors, radii, elevation, press } from '../../constants/theme'
import { TYPE_LABELS, TYPE_ICONS, ageText, reasonPill, reasonSpoken, itemText, itemChips, isAutoHidden, canRemove } from '../../utils/adminReports'

// The type icon (its name as the label) and the author, shared by the card and the Open view.
export function TypeAuthor({ item, big }) {
  const label = TYPE_LABELS[item.contentType] ?? item.contentType
  return (
    <View style={s.who} accessible accessibilityLabel={`${label} by ${item.authorName ?? ''}`}>
      <Ionicons name={TYPE_ICONS[item.contentType] ?? 'document-outline'} size={big ? 22 : 20} color={colors.primaryDark} />
      <Text style={[s.author, big && s.authorBig, item.authorFallback && s.authorFallback]} numberOfLines={1}>{item.authorName ?? ''}</Text>
    </View>
  )
}

// Status pills only (Auto-hidden / Hidden / Withdrawn / Content gone): small and secondary. The card leaves out the Profile
// type chip (the icon says it); Open keeps it.
export function Chips({ item, card }) {
  const chips = itemChips(item).filter(c => !(card && c.label === 'Profile'))
  if (!chips.length) return null
  return (
    <View style={s.chipRow}>
      {chips.map(c => (
        <View key={c.label} style={[s.chip, c.tone === 'danger' && s.chipDanger]}>
          <Text style={[s.chipText, c.tone === 'danger' && s.chipTextDanger]}>{c.label}</Text>
        </View>
      ))}
    </View>
  )
}

// One reported item. Keep and Remove decide at once (the Undo bar follows); Open shows everything first.
export default function ReportCard({ item, onKeep, onRemove, onOpen }) {
  const text = itemText(item)
  const auto = isAutoHidden(item)
  return (
    <View style={s.card}>
      <View style={s.head}>
        <TypeAuthor item={item} />
        <Text style={s.age}>{ageText(item.reports[0].created_at)}</Text>
      </View>
      <View style={s.pillRow}>
        <View style={s.reason} accessible accessibilityLabel={reasonSpoken(item)}><Text style={s.reasonText}>{reasonPill(item)}</Text></View>
        <Chips item={item} card />
      </View>
      {!item.content
        ? <Text style={s.muted}>This content no longer exists, probably because its author deleted their account. Keep clears the report.</Text>
        : <Text style={text ? s.body : s.muted} numberOfLines={1}>{text ? `“${text}”` : '(no text)'}</Text>}
      {auto && <Text style={s.meta}>Hidden automatically after reports. Keep shows it again.</Text>}
      <View style={s.actions}>
        <TouchableOpacity style={s.keep} onPress={onKeep} activeOpacity={press.small} accessibilityRole="button" accessibilityLabel="Keep">
          <Text style={s.keepText}>Keep</Text>
        </TouchableOpacity>
        {canRemove(item) && (
          <TouchableOpacity style={s.remove} onPress={onRemove} activeOpacity={press.small} accessibilityRole="button" accessibilityLabel="Remove">
            <Text style={s.removeText}>Remove</Text>
          </TouchableOpacity>
        )}
        <TouchableOpacity style={s.open} onPress={onOpen} activeOpacity={press.small} accessibilityRole="button" accessibilityLabel="Open">
          <Text style={s.openText}>Open</Text>
        </TouchableOpacity>
      </View>
    </View>
  )
}

const s = StyleSheet.create({
  card:     { backgroundColor: colors.card, borderRadius: radii.tile, padding: 16, marginBottom: 12, ...elevation.card },
  head:     { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 10 },
  who:      { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 },
  author:   { flex: 1, fontSize: 15, lineHeight: 20, fontFamily: 'Inter_600SemiBold', color: colors.textPrimary },
  authorFallback:{ fontFamily: 'Inter_400Regular', color: colors.textSecondary },
  authorBig:{ fontSize: 16, lineHeight: 22 },
  pillRow:  { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginBottom: 8 },
  reason:   { backgroundColor: colors.primaryLight, borderRadius: radii.pill, paddingHorizontal: 10, paddingVertical: 3 },
  reasonText:{ fontSize: 12, lineHeight: 16, fontFamily: 'Inter_700Bold', color: colors.primaryDark },
  chipRow:  { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip:     { backgroundColor: colors.border, borderRadius: radii.xs, paddingHorizontal: 8, paddingVertical: 3 },
  chipDanger:     { backgroundColor: colors.dangerLight },
  chipText:       { fontSize: 11, lineHeight: 15, fontFamily: 'Inter_700Bold', color: colors.primaryDark },
  chipTextDanger: { color: colors.dangerInkOnPage },
  age:      { fontSize: 13, lineHeight: 18, fontFamily: 'Inter_400Regular', color: colors.textSecondary },
  body:     { fontSize: 15, lineHeight: 22, fontFamily: 'Inter_400Regular', color: colors.textPrimary },
  muted:    { fontSize: 14, lineHeight: 20, fontFamily: 'Inter_400Regular', color: colors.textSecondary },
  meta:     { fontSize: 13, lineHeight: 18, fontFamily: 'Inter_400Regular', color: colors.textSecondary, marginTop: 8 },
  actions:  { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 14 },
  keep:     { flex: 1, minHeight: 44, borderRadius: radii.md, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  keepText: { fontSize: 15, fontFamily: 'Inter_700Bold', color: colors.card },
  remove:   { flex: 1, minHeight: 44, borderRadius: radii.md, borderWidth: 1.5, borderColor: colors.dangerInkOnPage, backgroundColor: 'transparent', alignItems: 'center', justifyContent: 'center' },
  removeText: { fontSize: 15, fontFamily: 'Inter_700Bold', color: colors.dangerInkOnPage },
  open:     { minHeight: 44, minWidth: 64, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8 },
  openText: { fontSize: 15, fontFamily: 'Inter_600SemiBold', color: colors.primaryDark },
})
