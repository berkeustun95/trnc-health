import { View, Text, TouchableOpacity, StyleSheet } from 'react-native'
import { colors, radii, elevation, press } from '../../constants/theme'
import { TYPE_LABELS, REASON_LABELS, itemText, itemChips, isAutoHidden, canRemove } from '../../utils/adminReports'

function ageText(iso) {
  const mins = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60000))
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  return `${Math.floor(hrs / 24)}d ago`
}

export function reasonSummary(item) {
  const count = item.reports.reduce((acc, r) => ({ ...acc, [r.reason]: (acc[r.reason] ?? 0) + 1 }), {})
  const n = item.reports.length
  return `${n} report${n !== 1 ? 's' : ''} · ${Object.entries(count).map(([k, c]) => `${REASON_LABELS[k] ?? k}${c > 1 ? ` ×${c}` : ''}`).join(', ')}`
}

export function Chips({ item }) {
  return (
    <View style={s.chipRow}>
      <View style={s.chip}><Text style={s.chipText}>{(TYPE_LABELS[item.contentType] ?? item.contentType).toUpperCase()}</Text></View>
      {itemChips(item).map(c => (
        <View key={c.label} style={[s.chip, c.tone === 'danger' && s.chipDanger]}>
          <Text style={[s.chipText, c.tone === 'danger' && s.chipTextDanger]}>{c.label.toUpperCase()}</Text>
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
        <Chips item={item} />
        <Text style={s.age}>{ageText(item.reports[0].created_at)}</Text>
      </View>
      {!item.content
        ? <Text style={s.muted}>This content no longer exists, probably because its author deleted their account. Keep clears the report.</Text>
        : <Text style={text ? s.body : s.muted} numberOfLines={3}>{text || '(no text)'}</Text>}
      <Text style={s.meta}>{reasonSummary(item)}</Text>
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
  head:     { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8, marginBottom: 10 },
  chipRow:  { flex: 1, flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip:     { backgroundColor: colors.primaryLight, borderRadius: radii.xs, paddingHorizontal: 8, paddingVertical: 3 },
  chipDanger:     { backgroundColor: colors.dangerLight },
  chipText:       { fontSize: 11, lineHeight: 15, fontFamily: 'Inter_700Bold', color: colors.primaryDark, letterSpacing: 0.4 },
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
