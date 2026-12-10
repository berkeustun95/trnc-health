import { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import { View, Text, TextInput, SectionList, TouchableOpacity, ActivityIndicator, RefreshControl, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { colors, radii, elevation, press } from '../../constants/theme'
import ConfirmDialog from '../ui/ConfirmDialog'
import { nextReadSeq } from '../../utils/adminReports'
import {
  MODULE_LIVE, LISTING_CAP, partnerStatus, pillCounts, buildSections, homeSwitchedOff, refusalCode, refusalMessage, confirmBody,
  listingLine, loadDirectory, loadListings, setPartnerOff, undoPartnerOff, confirmedRow, rowKey, isDovecKind,
  mutationEpoch, mutationBusy, beginMutation, endMutation, whenIdle,
} from '../../utils/adminPartners'

const TAP_GUARD_MS = 400
const MAX_READS = 4
const PILLS = [{ key: 'all', label: 'All' }, { key: 'visible', label: 'Visible' }, { key: 'hidden', label: 'Hidden' }]
const GOLIVE_HELP = 'Switching a hidden partner back on is a go-live step: Preview, a video, Berke’s go, then a migration.'
// The server owns the undo window; the device clock only decides when the switch is swapped for the label.
const UNDO_MARGIN_MS = 10000

function Pill({ pill, count, on, onPress }) {
  return (
    <TouchableOpacity style={[s.pill, on && s.pillOn]} onPress={onPress} activeOpacity={press.small} accessibilityRole="button"
      accessibilityLabel={`${pill.label}, ${count}`} accessibilityState={{ selected: on }}>
      <Text style={[s.pillText, on && s.pillTextOn]}>{pill.label} {count}</Text>
    </TouchableOpacity>
  )
}

// A 44 pt target around a 52 x 30 track. Off track = fieldBorder (3.66:1 on white), on track = primary.
function SwitchControl({ on, label, onPress }) {
  return (
    <TouchableOpacity style={s.switchHit} onPress={onPress} activeOpacity={press.small} accessibilityRole="switch"
      accessibilityLabel={label} accessibilityState={{ checked: on }}>
      <View style={[s.track, on ? s.trackOn : s.trackOff]}>
        <View style={[s.knob, on ? s.knobOn : s.knobOff]} />
      </View>
    </TouchableOpacity>
  )
}

function GoLiveLabel({ onPress }) {
  return (
    <TouchableOpacity style={s.goLive} onPress={onPress} activeOpacity={press.small} accessibilityRole="button"
      accessibilityLabel="Go-live only. Tap to see why.">
      <Ionicons name="lock-closed-outline" size={14} color={colors.textSecondary} />
      <Text style={s.goLiveText}>Go-live only</Text>
    </TouchableOpacity>
  )
}

function Control({ row, st, busy, onHide, onUndo, onGoLive }) {
  if (busy) return <View style={s.switchHit}><ActivityIndicator color={colors.primary} /></View>
  if (st.control === 'switch-on') return <SwitchControl on label={`Hide ${row.name}`} onPress={onHide} />
  if (st.control === 'switch-undo') return <SwitchControl on={false} label={`Switch ${row.name} back on`} onPress={onUndo} />
  if (st.control === 'golive') return <GoLiveLabel onPress={onGoLive} />
  return null
}

function ListingRow({ kind, item, off }) {
  const l = listingLine(kind, item)
  const state = off ? 'Hidden with partner' : l.state
  return (
    <View style={s.listingRow}>
      <Text style={s.listingTitle} numberOfLines={2}>{l.title}</Text>
      {!!state && <Text style={s.listingState}>{state}</Text>}
    </View>
  )
}

// The expanded part of a row: read-only. Eatery = one count line (menu items follow the partner); others list what the server returned.
function Expanded({ row, off, listing }) {
  if (!listing || listing.state === 'loading') return <View style={s.expanded}><ActivityIndicator color={colors.primary} /></View>
  if (listing.state === 'error') return <View style={s.expanded}><Text style={s.expandedText}>{listing.message}</Text></View>
  const items = listing.items
  if (row.kind === 'eatery') {
    const n = items.length >= LISTING_CAP ? `${LISTING_CAP}+` : String(items.length)
    return <View style={s.expanded}><Text style={s.expandedText}>{n} menu items {'·'} follow the partner</Text></View>
  }
  if (items.length === 0) return <View style={s.expanded}><Text style={s.expandedText}>One entry, no separate listings</Text></View>
  return (
    <View style={s.expanded}>
      {items.map((it, i) => <ListingRow key={it?.id ?? i} kind={row.kind} item={it ?? {}} off={off} />)}
      {items.length >= LISTING_CAP && <Text style={s.expandedText}>First {LISTING_CAP} shown</Text>}
    </View>
  )
}

function PartnerRow({ row, st, busy, expanded, listing, onToggle, onHide, onUndo, onGoLive }) {
  const canExpand = st.control !== 'locked' && st.control !== 'onhold' && !isDovecKind(row.kind)
  const initial = String(row.name ?? '?').trim().charAt(0).toUpperCase() || '?'
  const text = (
    <>
      <View style={s.avatar}><Text style={s.avatarText}>{initial}</Text></View>
      <View style={s.rowText}>
        <Text style={s.rowName} numberOfLines={2}>{row.name}</Text>
        <Text style={s.rowStatus}>{st.status}</Text>
        {!!st.note && <Text style={s.rowNote}>{st.note}</Text>}
      </View>
    </>
  )
  return (
    <View style={s.rowCard}>
      <View style={s.rowTop}>
        {canExpand ? (
          <TouchableOpacity style={s.rowMain} onPress={onToggle} activeOpacity={press.card} accessibilityRole="button"
            accessibilityLabel={`${row.name}, ${st.status}`} accessibilityState={{ expanded }}>
            {text}
          </TouchableOpacity>
        ) : (
          <View style={s.rowMain} accessible accessibilityLabel={`${row.name}, ${st.status}`}>{text}</View>
        )}
        <Control row={row} st={st} busy={busy} onHide={onHide} onUndo={onUndo} onGoLive={onGoLive} />
      </View>
      {expanded && <Expanded row={row} off={row.off === true} listing={listing} />}
    </View>
  )
}

function SectionHeader({ section, onOpenMore }) {
  return (
    <View style={s.sectionHead}>
      <Text style={s.sectionTitle} accessibilityRole="header">{section.title}  {'·'}  {section.summary}</Text>
      <View style={s.tools}>
        {section.tools.map(t => (
          <TouchableOpacity key={t.tab} style={s.tool} onPress={() => onOpenMore(t.tab)} activeOpacity={press.small} accessibilityRole="button"
            accessibilityLabel={`${section.title}: ${t.label}`}>
            <Text style={s.toolText}>{t.label}</Text>
          </TouchableOpacity>
        ))}
      </View>
    </View>
  )
}

// The admin Partners tab. onOpenMore(tab) opens a tool in More; onPartnersOff(count|null, seq) feeds the shell (Home's tile).
export default function PartnersTab({ onOpenMore, onPartnersOff }) {
  const [rows, setRows] = useState(null)
  const [state, setState] = useState('loading')   // 'loading' | 'ready' | 'error' | 'missing'
  const [pill, setPill] = useState('all')
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState({})            // key -> true
  const [listings, setListings] = useState({})    // key -> { state: 'loading' | 'ok' | 'error', items?, message? }
  const [busy, setBusy] = useState({})
  const [confirmRow, setConfirmRow] = useState(null)
  const [notice, setNotice] = useState(null)
  const [refreshing, setRefreshing] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const mounted = useRef(true)
  const rowsRef = useRef(null)
  const loadId = useRef(0)
  const tapAt = useRef({})
  const feedRef = useRef(onPartnersOff)
  feedRef.current = onPartnersOff

  const applyRows = useCallback(next => {
    rowsRef.current = next
    if (mounted.current) { setRows(next); setNow(Date.now()) }
  }, [])

  // Every read takes a ticket when it STARTS. A read that overlapped a set/undo (open, or opened or settled meanwhile) is discarded and
  // repeated once nothing is in flight: it may have seen the state before the change, and applying it would flip the row back.
  const load = useCallback(async () => {
    const mine = ++loadId.current
    for (let i = 0; i < MAX_READS; i++) {
      const seq = nextReadSeq()
      const epoch = mutationEpoch()
      const res = await loadDirectory()
      if (mine !== loadId.current) return
      if (mutationBusy() || mutationEpoch() !== epoch) { await whenIdle(); if (mine !== loadId.current) return; continue }
      if (res.rows) {
        applyRows(res.rows)
        if (mounted.current) setState('ready')
        feedRef.current?.(homeSwitchedOff(res.rows), seq)
      } else {
        rowsRef.current = null
        if (mounted.current) { setRows(null); setState(res.missing ? 'missing' : 'error') }
        if (!res.missing) feedRef.current?.(null, seq)
      }
      return
    }
    if (mounted.current && !rowsRef.current) setState('error')
  }, [applyRows])

  useEffect(() => {
    mounted.current = true
    load()
    return () => { mounted.current = false; loadId.current++ }
  }, [load])

  // One timer, aimed at the nearest undo deadline: the switch then becomes "Go-live only" without a re-read.
  useEffect(() => {
    if (!rows) return undefined
    const cuts = rows.filter(r => r.off === true && r.can_undo !== false).map(r => Date.parse(r.undo_until) - UNDO_MARGIN_MS).filter(ms => Number.isFinite(ms) && ms > now)
    if (cuts.length === 0) return undefined
    const id = setTimeout(() => setNow(Date.now()), Math.min(...cuts) - now + 50)
    return () => clearTimeout(id)
  }, [rows, now])

  const refresh = async () => {
    setRefreshing(true)
    await load()
    if (mounted.current) setRefreshing(false)
  }

  // A set or undo. Confirmed = the server's own answer is applied and Home gets the new count with a fresh ticket. Anything else
  // (error, lost reply, refusal) says so and re-reads: neither outcome is assumed.
  const run = async (row, op) => {
    const key = rowKey(row)
    const last = tapAt.current[`${key}|${op}`]
    const t = Date.now()
    if (busy[key] || (last && t - last < TAP_GUARD_MS)) return
    tapAt.current[`${key}|${op}`] = t
    setBusy(b => ({ ...b, [key]: true }))
    setNotice(null)
    beginMutation()
    let reply = null
    let err = null
    try {
      const res = await (op === 'off' ? setPartnerOff : undoPartnerOff)(row.kind, row.ref)
      const ok = res && !res.error && res.data && (op === 'off' ? res.data.off === true : res.data.off === false)
      if (ok) reply = res.data
      else err = res?.error ?? { message: 'NO_REPLY' }
    } catch (e) {
      err = e
    }
    if (reply) {
      const next = (rowsRef.current ?? []).map(r => (rowKey(r) === key ? confirmedRow(r, reply) : r))
      applyRows(next)
      feedRef.current?.(homeSwitchedOff(next), nextReadSeq())
      endMutation()
    } else {
      endMutation()
    }
    if (mounted.current) setBusy(b => { const n = { ...b }; delete n[key]; return n })
    if (!reply) {
      if (mounted.current) setNotice(refusalMessage(refusalCode(err)))
      await load()
    }
  }

  const toggle = async row => {
    const key = rowKey(row)
    if (isDovecKind(row.kind) || row.locked === true) return
    if (open[key]) { setOpen(o => ({ ...o, [key]: false })); return }
    setOpen(o => ({ ...o, [key]: true }))
    setListings(l => ({ ...l, [key]: { state: 'loading' } }))
    let res
    try { res = await loadListings(row.kind, row.ref) } catch { res = { error: { message: 'NETWORK' } } }
    if (!mounted.current) return
    const next = !res?.error && Array.isArray(res?.data)
      ? { state: 'ok', items: res.data }
      : { state: 'error', message: res?.error ? refusalMessage(refusalCode(res.error)).replace('Could not be saved. Showing what the server has now.', 'Could not be read') : 'Could not be read' }
    setListings(l => ({ ...l, [key]: next }))
  }

  const sections = useMemo(() => (rows ? buildSections(rows, { pill, query, flags: MODULE_LIVE, nowMs: now }) : []), [rows, pill, query, now])
  const counts = useMemo(() => (rows ? pillCounts(rows, MODULE_LIVE, now) : { all: 0, visible: 0, hidden: 0 }), [rows, now])

  if (state === 'loading') return <View style={s.center}><ActivityIndicator color={colors.primary} /></View>
  if (state === 'error' || state === 'missing' || !rows) {
    return (
      <View style={s.center}>
        <Text style={s.errTitle}>{state === 'missing' ? 'Partners are not available yet' : 'Partners could not be read'}</Text>
        <Text style={s.errSub}>{state === 'missing' ? 'The server update is not live yet.' : 'Nothing is shown until the list has been read.'}</Text>
        <TouchableOpacity style={s.retry} onPress={() => { setState('loading'); load() }} activeOpacity={press.small} accessibilityRole="button" accessibilityLabel="Retry">
          <Text style={s.retryText}>Retry</Text>
        </TouchableOpacity>
      </View>
    )
  }

  return (
    <View style={s.root}>
      <View style={s.searchWrap}>
        <Ionicons name="search-outline" size={18} color={colors.textSecondary} />
        <TextInput style={s.search} value={query} onChangeText={setQuery} placeholder="Search partners" placeholderTextColor={colors.textSecondary}
          accessibilityLabel="Search partners" autoCorrect={false} autoCapitalize="none" returnKeyType="search" />
        {query !== '' && (
          <TouchableOpacity style={s.clear} onPress={() => setQuery('')} accessibilityRole="button" accessibilityLabel="Clear search">
            <Ionicons name="close-circle" size={20} color={colors.textSecondary} />
          </TouchableOpacity>
        )}
      </View>
      <View style={s.pillRow}>
        {PILLS.map(p => <Pill key={p.key} pill={p} count={counts[p.key]} on={pill === p.key} onPress={() => setPill(p.key)} />)}
      </View>
      {!!notice && (
        <TouchableOpacity style={s.notice} onPress={() => setNotice(null)} activeOpacity={press.small} accessibilityRole="button" accessibilityLabel={`${notice} Tap to dismiss.`}>
          <Text style={s.noticeText}>{notice}</Text>
          <Ionicons name="close" size={18} color={colors.dangerInkOnPage} />
        </TouchableOpacity>
      )}
      <SectionList
        sections={sections}
        keyExtractor={r => rowKey(r)}
        stickySectionHeadersEnabled={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={s.list}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.primary} />}
        renderSectionHeader={({ section }) => <SectionHeader section={section} onOpenMore={onOpenMore} />}
        renderItem={({ item }) => {
          const key = rowKey(item)
          return (
            <PartnerRow row={item} st={partnerStatus(item, MODULE_LIVE, now)} busy={!!busy[key]} expanded={!!open[key]} listing={listings[key]}
              onToggle={() => toggle(item)} onHide={() => setConfirmRow(item)} onUndo={() => run(item, 'undo')}
              onGoLive={() => setNotice(GOLIVE_HELP)} />
          )
        }}
        ListEmptyComponent={<View style={s.empty}><Text style={s.emptyTitle}>{query !== '' ? 'No partner matches' : 'Nothing here'}</Text></View>}
      />
      <ConfirmDialog visible={confirmRow !== null} title={`Hide ${confirmRow?.name ?? ''}?`} message={confirmRow ? confirmBody(confirmRow) : ''}
        confirmLabel="Hide" cancelLabel="Cancel" destructive lang="English"
        onConfirm={() => { const r = confirmRow; setConfirmRow(null); if (r) run(r, 'off') }} onCancel={() => setConfirmRow(null)} />
    </View>
  )
}

const s = StyleSheet.create({
  root:      { flex: 1 },
  center:    { flex: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 24 },
  searchWrap:{ flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, backgroundColor: colors.card, borderRadius: radii.md, borderWidth: 1, borderColor: colors.fieldBorder, paddingLeft: 12, marginBottom: 12 },
  search:    { flex: 1, minHeight: 44, fontSize: 15, fontFamily: 'Inter_400Regular', color: colors.textPrimary },
  clear:     { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  pillRow:   { flexShrink: 0, flexDirection: 'row', flexWrap: 'wrap', gap: 8, rowGap: 8, marginBottom: 12 },
  pill:      { minHeight: 44, paddingHorizontal: 12, borderRadius: radii.pill, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.fieldBorder, justifyContent: 'center' },
  pillOn:    { backgroundColor: colors.primary, borderColor: colors.primary },
  pillText:  { fontSize: 14, lineHeight: 18, fontFamily: 'Inter_600SemiBold', color: colors.textPrimary },
  pillTextOn:{ color: colors.card },
  notice:    { flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, backgroundColor: colors.dangerLight, borderRadius: radii.md, paddingVertical: 10, paddingHorizontal: 14, marginBottom: 12 },
  noticeText:{ flex: 1, fontSize: 14, lineHeight: 20, fontFamily: 'Inter_400Regular', color: colors.textPrimary },
  list:      { paddingBottom: 96 },
  sectionHead:{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', minHeight: 44, marginTop: 8 },
  sectionTitle:{ flexShrink: 1, fontSize: 15, lineHeight: 20, fontFamily: 'Inter_700Bold', color: colors.textPrimary, paddingVertical: 8 },
  tools:     { flexDirection: 'row', gap: 4 },
  tool:      { minHeight: 44, minWidth: 44, paddingHorizontal: 8, alignItems: 'center', justifyContent: 'center' },
  toolText:  { fontSize: 14, fontFamily: 'Inter_600SemiBold', color: colors.primaryDark },
  rowCard:   { backgroundColor: colors.card, borderRadius: radii.tile, marginBottom: 8, ...elevation.card },
  rowTop:    { flexDirection: 'row', alignItems: 'center', paddingRight: 8 },
  rowMain:   { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 64, paddingVertical: 10, paddingLeft: 14, paddingRight: 8 },
  avatar:    { width: 36, height: 36, borderRadius: 18, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center' },
  avatarText:{ fontSize: 15, fontFamily: 'Inter_700Bold', color: colors.primaryDark },
  rowText:   { flex: 1 },
  rowName:   { fontSize: 15, lineHeight: 20, fontFamily: 'Inter_600SemiBold', color: colors.textPrimary },
  rowStatus: { fontSize: 13, lineHeight: 18, fontFamily: 'Inter_400Regular', color: colors.textSecondary, marginTop: 2 },
  rowNote:   { fontSize: 12, lineHeight: 17, fontFamily: 'Inter_400Regular', color: colors.textSecondary, marginTop: 2 },
  switchHit: { minWidth: 64, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  track:     { width: 52, height: 30, borderRadius: 15, justifyContent: 'center', paddingHorizontal: 3 },
  trackOn:   { backgroundColor: colors.primary },
  trackOff:  { backgroundColor: colors.fieldBorder },
  knob:      { width: 24, height: 24, borderRadius: 12, backgroundColor: '#FFFFFF' },
  knobOn:    { alignSelf: 'flex-end' },
  knobOff:   { alignSelf: 'flex-start' },
  goLive:    { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 44, paddingHorizontal: 10, borderRadius: radii.pill, borderWidth: 1, borderColor: colors.fieldBorder, backgroundColor: 'transparent', alignSelf: 'center' },
  goLiveText:{ fontSize: 13, fontFamily: 'Inter_600SemiBold', color: colors.textSecondary },
  expanded:  { borderTopWidth: 1, borderTopColor: colors.border, paddingVertical: 10, paddingHorizontal: 14, gap: 8 },
  expandedText:{ fontSize: 14, lineHeight: 20, fontFamily: 'Inter_400Regular', color: colors.textSecondary },
  listingRow:{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, minHeight: 32 },
  listingTitle:{ flex: 1, fontSize: 14, lineHeight: 20, fontFamily: 'Inter_400Regular', color: colors.textPrimary },
  listingState:{ flexShrink: 0, maxWidth: '45%', fontSize: 13, lineHeight: 18, fontFamily: 'Inter_400Regular', color: colors.textSecondary, textAlign: 'right' },
  empty:     { alignItems: 'center', paddingVertical: 48 },
  emptyTitle:{ fontSize: 16, lineHeight: 22, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
  errTitle:  { fontSize: 16, lineHeight: 22, fontFamily: 'Inter_700Bold', color: colors.textPrimary, textAlign: 'center' },
  errSub:    { fontSize: 14, lineHeight: 20, fontFamily: 'Inter_400Regular', color: colors.textSecondaryOnPage, textAlign: 'center', marginTop: 4 },
  retry:     { minHeight: 44, paddingHorizontal: 20, borderRadius: radii.md, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center', marginTop: 16 },
  retryText: { fontSize: 15, fontFamily: 'Inter_700Bold', color: colors.card },
})
