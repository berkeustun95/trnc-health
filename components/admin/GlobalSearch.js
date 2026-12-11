import { useEffect, useRef } from 'react'
import { View, Text, TextInput, ScrollView, TouchableOpacity, ActivityIndicator, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { colors, radii, elevation, press } from '../../constants/theme'
import { createLatest, MIN_QUERY } from '../../utils/adminUsers'
import { itemKey } from '../../utils/adminReports'
import { GROUP_MAX, searchQuery, runSearch, userRow, partnerVisibleText } from '../../utils/adminSearch'
import { RolePill, BlockedPill } from './UserCard'

const SEARCH_MS = 300
const HINT = `Type at least ${MIN_QUERY} characters`

function UserResult({ user, onPress }) {
  const r = userRow(user)
  return (
    <TouchableOpacity style={s.row} onPress={onPress} activeOpacity={press.card} accessibilityRole="button"
      accessibilityLabel={`${r.name}, ${r.email ?? 'no email'}, ${r.role}${r.blocked ? ', Blocked' : ''}`}>
      <View style={s.rowMain}>
        <Text style={[s.rowName, !r.named && s.rowNameMuted]} numberOfLines={1}>{r.name}</Text>
        <Text style={s.rowSub} numberOfLines={2}>{r.email ?? 'No email'}</Text>
      </View>
      <View style={s.pills}>
        <RolePill role={user.role} />
        {r.blocked && <BlockedPill />}
      </View>
    </TouchableOpacity>
  )
}

function PartnerResult({ row, onPress }) {
  const status = partnerVisibleText(row.visible)
  return (
    <TouchableOpacity style={s.row} onPress={onPress} activeOpacity={press.card} accessibilityRole="button" accessibilityLabel={`${row.name}, ${row.type}, ${status}`}>
      <View style={s.rowMain}>
        <Text style={s.rowName} numberOfLines={2}>{row.name}</Text>
        <Text style={s.rowSub}>{row.type}</Text>
      </View>
      <Text style={[s.status, !row.visible && s.statusHidden]}>{status}</Text>
    </TouchableOpacity>
  )
}

// A pending report opens in the Reports tab; a decided one is a plain card (a View: no button role, no chevron).
function ReportResult({ row, onPress }) {
  const body = (
    <>
      <View style={s.rowMain}>
        <View style={s.titleLine}>
          <Text style={s.rowName} numberOfLines={1}>{row.type}</Text>
          {!!row.status && <View style={[s.badge, row.pending && s.badgePending]}><Text style={[s.badgeText, row.pending && s.badgeTextPending]}>{row.status}</Text></View>}
        </View>
        <Text style={s.rowSub} numberOfLines={1}>{[row.reason, row.date].filter(Boolean).join(' · ')}</Text>
        {!!row.details && <Text style={s.detail} numberOfLines={1}>{row.details}</Text>}
      </View>
      {row.pending && <Ionicons name="chevron-forward" size={16} color={colors.textSecondary} />}
    </>
  )
  const label = [row.type, row.reason, row.status, row.date, row.details].filter(Boolean).join(', ')
  return row.pending ? (
    <TouchableOpacity style={s.row} onPress={onPress} activeOpacity={press.card} accessibilityRole="button" accessibilityLabel={label}>{body}</TouchableOpacity>
  ) : (
    <View style={s.row} accessible accessibilityLabel={label}>{body}</View>
  )
}

function MoreLink({ text, onPress }) {
  return (
    <TouchableOpacity style={s.more} onPress={onPress} activeOpacity={press.small} accessibilityRole="link" accessibilityLabel={text}>
      <Text style={s.moreText}>{text}</Text>
      <Ionicons name="chevron-forward" size={16} color={colors.primaryDark} />
    </TouchableOpacity>
  )
}

// One group: header, then failed (danger ink, never "no match") | empty | rows, then the optional note or link.
function Group({ title, noun, res, children, footer }) {
  return (
    <View style={s.group}>
      <Text style={s.groupTitle} accessibilityRole="header">{title}</Text>
      {!res.ok ? <Text style={s.failed} accessibilityLiveRegion="polite">{`${title} couldn't be checked`}</Text>
        : res.rows.length === 0 ? <Text style={s.empty}>{`No ${noun} match`}</Text>
        : children}
      {res.ok && footer}
    </View>
  )
}

// The full-screen, read-only search. Controlled by AdminScreen (query/results live there, so Back from an opened result lands on the same
// list without a re-read). results.q = the trimmed query the results answer; they are used only while it equals the field's.
export default function GlobalSearch({ query, results, onQueryChange, onResults, onOpenUser, onOpenUsersQuery, onOpenPartners, onOpenReport }) {
  const latest = useRef(createLatest())
  const resultsRef = useRef(results)
  resultsRef.current = results
  const onResultsRef = useRef(onResults)
  onResultsRef.current = onResults
  const q = searchQuery(query)

  useEffect(() => {
    const ticket = latest.current.begin()
    if (!q || resultsRef.current?.q === q) return undefined
    const timer = setTimeout(async () => {
      const res = await runSearch(q)
      if (latest.current.isCurrent(ticket)) onResultsRef.current(res)
    }, SEARCH_MS)
    return () => clearTimeout(timer)
  }, [q])

  useEffect(() => { const l = latest.current; return () => { l.begin() } }, [])

  const fresh = q && results?.q === q ? results : null
  return (
    <View style={s.root}>
      <View style={s.field}>
        <Ionicons name="search" size={18} color={colors.textSecondary} />
        <TextInput style={s.input} value={query} onChangeText={onQueryChange} placeholder="Search users, partners, reports" placeholderTextColor={colors.textSecondary}
          autoFocus={!query} autoCapitalize="none" autoCorrect={false} returnKeyType="search" accessibilityLabel="Search users, partners, reports" />
        {query.length > 0 && (
          <TouchableOpacity style={s.clear} onPress={() => onQueryChange('')} accessibilityRole="button" accessibilityLabel="Clear search">
            <Ionicons name="close-circle" size={20} color={colors.textSecondary} />
          </TouchableOpacity>
        )}
      </View>
      <ScrollView style={s.scroll} contentContainerStyle={s.list} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
        {!q && <Text style={s.hint}>{HINT}</Text>}
        {!!q && !fresh && <View style={s.loading}><ActivityIndicator color={colors.primary} /></View>}
        {!!fresh && (
          <>
            <Group title="Users" noun="users" res={fresh.users}
              footer={fresh.users.ok && fresh.users.more ? <MoreLink text="See more in Users" onPress={() => onOpenUsersQuery(fresh.q)} /> : null}>
              {fresh.users.ok && fresh.users.rows.map(u => <UserResult key={u.id} user={u} onPress={() => onOpenUser(u.id)} />)}
            </Group>
            <Group title="Partners" noun="partners" res={fresh.partners}
              footer={fresh.partners.ok && fresh.partners.total > fresh.partners.rows.length ? <MoreLink text={`See all ${fresh.partners.total} in Partners`} onPress={() => onOpenPartners(fresh.q)} /> : null}>
              {fresh.partners.ok && fresh.partners.rows.map(p => <PartnerResult key={p.key} row={p} onPress={() => onOpenPartners(p.name)} />)}
            </Group>
            <Group title="Reports" noun="reports" res={fresh.reports}
              footer={fresh.reports.ok && fresh.reports.more ? <Text style={s.note}>{`Showing the ${GROUP_MAX} newest matches`}</Text> : null}>
              {fresh.reports.ok && fresh.reports.rows.map(r => <ReportResult key={r.id} row={r} onPress={() => onOpenReport(itemKey({ content_type: r.contentType, content_id: r.contentId }))} />)}
            </Group>
          </>
        )}
      </ScrollView>
    </View>
  )
}

const s = StyleSheet.create({
  root:      { flex: 1 },
  field:     { flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 48, backgroundColor: colors.card, borderRadius: radii.md, borderWidth: 1, borderColor: colors.fieldBorder, paddingLeft: 12, marginBottom: 12 },
  input:     { flex: 1, minHeight: 44, fontSize: 16, fontFamily: 'Inter_400Regular', color: colors.textPrimary },
  clear:     { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  scroll:    { flex: 1 },
  list:      { paddingBottom: 96 },
  hint:      { fontSize: 14, lineHeight: 20, fontFamily: 'Inter_400Regular', color: colors.textSecondaryOnPage, paddingVertical: 8 },
  loading:   { paddingVertical: 32, alignItems: 'center' },
  group:     { marginBottom: 12 },
  groupTitle:{ fontSize: 16, lineHeight: 22, fontFamily: 'Inter_700Bold', color: colors.textPrimary, marginTop: 8, marginBottom: 8 },
  failed:    { fontSize: 14, lineHeight: 20, fontFamily: 'Inter_600SemiBold', color: colors.dangerInkOnPage, paddingVertical: 6 },
  empty:     { fontSize: 14, lineHeight: 20, fontFamily: 'Inter_400Regular', color: colors.textSecondaryOnPage, paddingVertical: 6 },
  note:      { fontSize: 13, lineHeight: 18, fontFamily: 'Inter_400Regular', color: colors.textSecondaryOnPage, paddingVertical: 6 },
  row:       { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 64, backgroundColor: colors.card, borderRadius: radii.md, paddingVertical: 10, paddingHorizontal: 14, marginBottom: 8, ...elevation.card },
  rowMain:   { flex: 1 },
  rowName:   { flexShrink: 1, fontSize: 16, lineHeight: 22, fontFamily: 'Inter_600SemiBold', color: colors.textPrimary },
  rowNameMuted: { fontFamily: 'Inter_400Regular', color: colors.textSecondary },
  rowSub:    { fontSize: 14, lineHeight: 20, fontFamily: 'Inter_400Regular', color: colors.textSecondary },
  detail:    { fontSize: 13, lineHeight: 18, fontFamily: 'Inter_400Regular', color: colors.textSecondary, marginTop: 2 },
  pills:     { alignItems: 'flex-end', gap: 4, flexShrink: 0 },
  status:    { flexShrink: 0, fontSize: 13, lineHeight: 18, fontFamily: 'Inter_600SemiBold', color: colors.primaryDark },
  statusHidden: { color: colors.textSecondary },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  badge:     { paddingHorizontal: 8, minHeight: 22, borderRadius: radii.pill, backgroundColor: colors.primaryLight, justifyContent: 'center' },
  badgePending: { backgroundColor: colors.dangerLight },
  badgeText: { fontSize: 12, lineHeight: 16, fontFamily: 'Inter_600SemiBold', color: colors.primaryDark },
  badgeTextPending: { color: colors.dangerInkOnPage },
  more:      { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 4, minHeight: 44 },
  moreText:  { fontSize: 14, fontFamily: 'Inter_600SemiBold', color: colors.primaryDark },
})
