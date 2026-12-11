import { View, Text, ScrollView, TouchableOpacity, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { colors, radii, elevation, press } from '../../constants/theme'
import {
  BLOCK_DURATIONS, LOCK_TEXT, ADMIN_BLOCK_TEXT, userName, nameLabel, roleLabel, platformText, famagustaDate, blockedText, lockKind,
} from '../../utils/adminUsers'

export function RolePill({ role }) {
  return (
    <View style={[s.pill, role === 'admin' && s.pillAdmin]}>
      <Text style={[s.pillText, role === 'admin' && s.pillTextAdmin]}>{roleLabel(role)}</Text>
    </View>
  )
}
export function BlockedPill() {
  return <View style={[s.pill, s.pillBlocked]}><Text style={[s.pillText, s.pillTextBlocked]}>Blocked</Text></View>
}

function Count({ title, c }) {
  return (
    <View style={s.count}>
      <Text style={s.countTitle}>{title}</Text>
      <Text style={s.countNum}>{c ? c.total : '—'}</Text>
      <Text style={s.countSub}>{c ? `${c.pending} pending` : 'Not available'}</Text>
    </View>
  )
}

function Row({ label, value }) {
  return (
    <View style={s.row}>
      <Text style={s.rowLabel}>{label}</Text>
      <Text style={s.rowValue} selectable>{value}</Text>
    </View>
  )
}

// The user card: facts first, then the actions the account allows. Presentational: UsersPanel owns the reads, the hold and the dialogs.
// pending = a block is on hold for this user (the Undo bar is up); busy = a call is in flight.
export default function UserCard({ card, selfId, notice, busy, pending, onBack, onBlock, onUnblock, onRole, onDismissNotice }) {
  const lock = lockKind(card, selfId)
  const blocked = blockedText(card)
  const isAdmin = card.role === 'admin'
  const off = busy || pending
  const name = userName(card)
  return (
    <View style={s.root}>
      <TouchableOpacity style={s.back} onPress={onBack} activeOpacity={press.small} accessibilityRole="button" accessibilityLabel="Back to the list">
        <Ionicons name="chevron-back" size={20} color={colors.primaryDark} />
        <Text style={s.backText}>Users</Text>
      </TouchableOpacity>
      {!!notice && (
        <TouchableOpacity style={s.notice} onPress={onDismissNotice} activeOpacity={press.small} accessibilityRole="button" accessibilityLiveRegion="polite" accessibilityLabel={`${notice} Tap to dismiss.`}>
          <Text style={s.noticeText}>{notice}</Text>
          <Ionicons name="close" size={18} color={colors.dangerInkOnPage} />
        </TouchableOpacity>
      )}
      <ScrollView contentContainerStyle={s.content} showsVerticalScrollIndicator={false}>
        <View style={s.card}>
          <Text style={[s.name, !name && s.nameMuted]} selectable>{nameLabel(card)}</Text>
          <Text style={s.email} selectable>{card.email ?? 'No email'}</Text>
          <View style={s.pills}>
            <RolePill role={card.role} />
            {card.is_guest && <View style={s.pill}><Text style={s.pillText}>Guest</Text></View>}
            {!!blocked && <BlockedPill />}
          </View>
          {!!blocked && <Text style={s.blockedLine}>{blocked}</Text>}
          <View style={s.divider} />
          <Row label="Platform" value={platformText(card.platform)} />
          <Row label="Joined" value={famagustaDate(card.created_at) || 'Unknown'} />
        </View>

        <View style={s.counts}>
          <Count title="Reports against" c={card.reports_against} />
          <Count title="Reports filed" c={card.reports_filed} />
        </View>

        {lock ? (
          <View style={s.locked}><Text style={s.lockedText}>{LOCK_TEXT[lock]}</Text></View>
        ) : (
          <>
            <Text style={s.section}>Role</Text>
            <TouchableOpacity style={[s.btn, isAdmin ? s.btnOutline : s.btnSolid, off && s.off]} disabled={off} onPress={() => onRole(isAdmin ? 'customer' : 'admin')}
              activeOpacity={press.small} accessibilityRole="button" accessibilityState={{ disabled: off }} accessibilityLabel={isAdmin ? 'Make customer' : 'Make admin'}>
              <Text style={isAdmin ? s.btnOutlineText : s.btnSolidText}>{isAdmin ? 'Make customer' : 'Make admin'}</Text>
            </TouchableOpacity>

            <Text style={s.section}>Block</Text>
            {isAdmin ? (
              <View style={s.locked}><Text style={s.lockedText}>{ADMIN_BLOCK_TEXT}</Text></View>
            ) : card.blocked ? (
              <TouchableOpacity style={[s.btn, s.btnSolid, off && s.off]} disabled={off} onPress={onUnblock} activeOpacity={press.small}
                accessibilityRole="button" accessibilityState={{ disabled: off }} accessibilityLabel="Unblock">
                <Text style={s.btnSolidText}>Unblock</Text>
              </TouchableOpacity>
            ) : (
              <>
                <Text style={s.hint}>Stops them posting or sending messages. For how long?</Text>
                <View style={s.durRow}>
                  {BLOCK_DURATIONS.map(d => (
                    <TouchableOpacity key={d.key} style={[s.dur, d.key === 'permanent' && s.durSolid, off && s.off]} disabled={off} onPress={() => onBlock(d.key)}
                      activeOpacity={press.small} accessibilityRole="button" accessibilityState={{ disabled: off }} accessibilityLabel={`Block for ${d.label}`}>
                      <Text style={[s.durText, d.key === 'permanent' && s.durTextSolid]}>{d.label}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </>
            )}
          </>
        )}
      </ScrollView>
    </View>
  )
}

const s = StyleSheet.create({
  root:     { flex: 1 },
  back:     { flexShrink: 0, flexDirection: 'row', alignItems: 'center', minHeight: 44, alignSelf: 'flex-start', paddingRight: 12 },
  backText: { fontSize: 15, fontFamily: 'Inter_600SemiBold', color: colors.primaryDark },
  content:  { paddingBottom: 96 },
  notice:   { flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, backgroundColor: colors.dangerLight, borderRadius: radii.md, paddingVertical: 10, paddingHorizontal: 14, marginBottom: 12 },
  noticeText:{ flex: 1, fontSize: 14, lineHeight: 20, fontFamily: 'Inter_400Regular', color: colors.textPrimary },
  card:     { backgroundColor: colors.card, borderRadius: radii.tile, padding: 16, ...elevation.card },
  name:     { fontSize: 20, lineHeight: 26, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
  nameMuted:{ fontFamily: 'Inter_400Regular', color: colors.textSecondaryOnPage },
  email:    { fontSize: 15, lineHeight: 21, fontFamily: 'Inter_400Regular', color: colors.textSecondaryOnPage, marginTop: 2 },
  pills:    { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  pill:     { paddingHorizontal: 10, minHeight: 26, borderRadius: radii.pill, backgroundColor: colors.primaryLight, justifyContent: 'center' },
  pillText: { fontSize: 13, lineHeight: 18, fontFamily: 'Inter_600SemiBold', color: colors.primaryDark },
  pillAdmin:{ backgroundColor: colors.primaryDark },
  pillTextAdmin: { color: colors.card },
  pillBlocked: { backgroundColor: colors.dangerLight },
  pillTextBlocked: { color: colors.dangerInkOnPage },
  blockedLine: { fontSize: 14, lineHeight: 20, fontFamily: 'Inter_600SemiBold', color: colors.dangerInkOnPage, marginTop: 10 },
  divider:  { height: 1, backgroundColor: colors.primaryLight, marginVertical: 14 },
  row:      { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', minHeight: 32, gap: 12 },
  rowLabel: { fontSize: 14, lineHeight: 20, fontFamily: 'Inter_400Regular', color: colors.textSecondaryOnPage },
  rowValue: { fontSize: 15, lineHeight: 20, fontFamily: 'Inter_600SemiBold', color: colors.textPrimary, flexShrink: 1, textAlign: 'right' },
  counts:   { flexDirection: 'row', gap: 10, marginTop: 12 },
  count:    { flex: 1, backgroundColor: colors.card, borderRadius: radii.md, padding: 14, ...elevation.card },
  countTitle:{ fontSize: 13, lineHeight: 18, fontFamily: 'Inter_600SemiBold', color: colors.textSecondaryOnPage },
  countNum: { fontSize: 24, lineHeight: 30, fontFamily: 'Inter_700Bold', color: colors.textPrimary, marginTop: 4 },
  countSub: { fontSize: 13, lineHeight: 18, fontFamily: 'Inter_400Regular', color: colors.textSecondaryOnPage },
  section:  { fontSize: 16, lineHeight: 22, fontFamily: 'Inter_700Bold', color: colors.textPrimary, marginTop: 20, marginBottom: 10 },
  hint:     { fontSize: 14, lineHeight: 20, fontFamily: 'Inter_400Regular', color: colors.textSecondaryOnPage, marginBottom: 10 },
  locked:   { backgroundColor: colors.card, borderRadius: radii.md, padding: 14, marginTop: 16 },
  lockedText:{ fontSize: 14, lineHeight: 20, fontFamily: 'Inter_400Regular', color: colors.textPrimary },
  btn:      { minHeight: 48, borderRadius: radii.md, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
  btnSolid: { backgroundColor: colors.primary },
  btnSolidText: { fontSize: 15, fontFamily: 'Inter_700Bold', color: colors.card },
  btnOutline: { borderWidth: 1.5, borderColor: colors.dangerInkOnPage, backgroundColor: 'transparent' },
  btnOutlineText: { fontSize: 15, fontFamily: 'Inter_700Bold', color: colors.dangerInkOnPage },
  off:      { opacity: 0.5 },
  durRow:   { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  dur:      { flex: 1, minWidth: 96, minHeight: 48, borderRadius: radii.md, borderWidth: 1.5, borderColor: colors.dangerInkOnPage, backgroundColor: 'transparent', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8 },
  durSolid: { backgroundColor: colors.dangerInkOnPage },
  durText:  { fontSize: 14, fontFamily: 'Inter_700Bold', color: colors.dangerInkOnPage },
  durTextSolid: { color: colors.card },
})
