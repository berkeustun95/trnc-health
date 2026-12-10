import { useState } from 'react'
import { View, Text, ScrollView, TouchableOpacity, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { colors, radii, elevation, press } from '../../constants/theme'
import { REASON_LABELS, BAN_DURATIONS, itemText, isAutoHidden, canRemove, canBlock } from '../../utils/adminReports'
import { Chips, TypeAuthor } from './ReportCard'

const stamp = iso => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('en-GB', { timeZone: 'Europe/Nicosia', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
}

// The Open view: the reported content in full and every report on it. A message report shows that one message only, never its thread.
export default function ReportDetail({ item, onBack, onKeep, onRemove, onBlock }) {
  const [blockOpen, setBlockOpen] = useState(false)
  const text = itemText(item)
  const profile = item.contentType === 'profile'
  return (
    <View style={s.root}>
      <TouchableOpacity style={s.back} onPress={onBack} activeOpacity={press.small} accessibilityRole="button" accessibilityLabel="Back to the list">
        <Ionicons name="chevron-back" size={20} color={colors.primaryDark} />
        <Text style={s.backText}>Reports</Text>
      </TouchableOpacity>
      <ScrollView contentContainerStyle={s.content} showsVerticalScrollIndicator={false}>
        <View style={s.card}>
          <TypeAuthor item={item} big />
          <View style={{ marginTop: 10 }}><Chips item={item} /></View>
          {!item.content
            ? <Text style={s.muted}>This content no longer exists, probably because its author deleted their account. Keep clears the reports.</Text>
            : <Text style={[text ? s.body : s.muted, { marginTop: 12 }]} selectable>{text || '(no text)'}</Text>}
          {profile && !!item.content && (
            <Text style={s.muted}>This is a reported display name. Profiles have no hidden state, so Keep is the only action here. Act on the user directly if needed.</Text>
          )}
          {item.content?.authorUnresolved && (
            <Text style={s.muted}>The seller could not be resolved, so blocking is not offered. Reload, or act from the Cars tool in More.</Text>
          )}
          {isAutoHidden(item) && <Text style={s.muted}>Hidden automatically after reports. Keep shows it again.</Text>}
        </View>

        <Text style={s.section}>{item.reports.length} report{item.reports.length !== 1 ? 's' : ''}</Text>
        {item.reports.map(r => (
          <View key={r.id} style={s.report}>
            <Text style={s.reason}>{REASON_LABELS[r.reason] ?? r.reason}</Text>
            {!!r.details && <Text style={s.details}>“{r.details}”</Text>}
            <Text style={s.who}>{r.reporterName ?? 'Unknown'} · {stamp(r.created_at)}</Text>
          </View>
        ))}

        <View style={s.actions}>
          <TouchableOpacity style={s.keep} onPress={onKeep} activeOpacity={press.small} accessibilityRole="button" accessibilityLabel="Keep">
            <Text style={s.keepText}>Keep</Text>
          </TouchableOpacity>
          {canRemove(item) && (
            <TouchableOpacity style={s.remove} onPress={onRemove} activeOpacity={press.small} accessibilityRole="button" accessibilityLabel="Remove">
              <Text style={s.removeText}>Remove</Text>
            </TouchableOpacity>
          )}
          {canBlock(item) && (
            <TouchableOpacity style={[s.remove, s.blockBtn]} onPress={() => setBlockOpen(o => !o)} activeOpacity={press.small} accessibilityRole="button"
              accessibilityLabel="Remove and block author" accessibilityState={{ expanded: blockOpen }}>
              <Text style={s.removeText}>Remove and block author</Text>
            </TouchableOpacity>
          )}
          {blockOpen && canBlock(item) && (
            <View style={s.blockBox}>
              <Text style={s.blockHint}>Removes this content and stops the author posting or sending messages. For how long?</Text>
              <View style={s.durRow}>
                {BAN_DURATIONS.map(d => (
                  <TouchableOpacity key={d.key} style={[s.dur, d.key === 'permanent' && s.durSolid]} onPress={() => onBlock(d.key)} activeOpacity={press.small} accessibilityRole="button"
                    accessibilityLabel={`Remove and block author for ${d.label}`}>
                    <Text style={[s.durText, d.key === 'permanent' && s.durTextSolid]}>{d.label}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>
          )}
        </View>
      </ScrollView>
    </View>
  )
}

const s = StyleSheet.create({
  root:     { flex: 1 },
  back:     { flexDirection: 'row', alignItems: 'center', minHeight: 44, alignSelf: 'flex-start', paddingRight: 12 },
  backText: { fontSize: 15, fontFamily: 'Inter_600SemiBold', color: colors.primaryDark },
  content:  { paddingBottom: 96 },
  card:     { backgroundColor: colors.card, borderRadius: radii.tile, padding: 16, ...elevation.card },
  body:     { fontSize: 16, lineHeight: 24, fontFamily: 'Inter_400Regular', color: colors.textPrimary },
  muted:    { fontSize: 14, lineHeight: 20, fontFamily: 'Inter_400Regular', color: colors.textSecondary, marginTop: 12 },
  section:  { fontSize: 16, lineHeight: 22, fontFamily: 'Inter_700Bold', color: colors.textPrimary, marginTop: 20, marginBottom: 10 },
  report:   { backgroundColor: colors.card, borderRadius: radii.md, padding: 14, marginBottom: 8 },
  reason:   { fontSize: 15, lineHeight: 20, fontFamily: 'Inter_600SemiBold', color: colors.textPrimary },
  details:  { fontSize: 14, lineHeight: 20, fontFamily: 'Inter_400Regular', color: colors.textPrimary, marginTop: 4 },
  who:      { fontSize: 13, lineHeight: 18, fontFamily: 'Inter_400Regular', color: colors.textSecondary, marginTop: 6 },
  actions:  { marginTop: 16, gap: 10 },
  keep:     { minHeight: 48, borderRadius: radii.md, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  keepText: { fontSize: 15, fontFamily: 'Inter_700Bold', color: colors.card },
  remove:   { minHeight: 48, borderRadius: radii.md, borderWidth: 1.5, borderColor: colors.dangerInkOnPage, backgroundColor: 'transparent', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
  removeText: { fontSize: 15, fontFamily: 'Inter_700Bold', color: colors.dangerInkOnPage },
  blockBox: { backgroundColor: colors.dangerLight, borderRadius: radii.md, padding: 12 },
  blockHint:{ fontSize: 14, lineHeight: 20, fontFamily: 'Inter_400Regular', color: colors.textPrimary, marginBottom: 10 },
  blockBtn: { marginTop: 14 },
  durRow:   { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  dur:      { flex: 1, minWidth: 96, minHeight: 48, borderRadius: radii.md, borderWidth: 1.5, borderColor: colors.dangerInkOnPage, backgroundColor: 'transparent', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8 },
  durSolid: { backgroundColor: colors.dangerInkOnPage },
  durText:  { fontSize: 14, fontFamily: 'Inter_700Bold', color: colors.dangerInkOnPage },
  durTextSolid: { color: colors.card },
})
