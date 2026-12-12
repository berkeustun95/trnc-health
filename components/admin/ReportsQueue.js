import { useState, useEffect, useCallback, useRef } from 'react'
import { View, Text, ScrollView, TouchableOpacity, ActivityIndicator, RefreshControl, AppState, Alert, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { colors, radii, press } from '../../constants/theme'
import {
  PILLS, filterItems, pillCounts, keepAction, holdDecision, undoDecision, flushDecision,
  loadReportItems, loadDecidedToday, loadPendingItems, nextReadSeq, waitText, BAN_DURATIONS,
} from '../../utils/adminReports'
import ReportCard from './ReportCard'
import ReportDetail from './ReportDetail'
import UndoToast from './UndoToast'
import ConfirmDialog from '../ui/ConfirmDialog'

// A decision slides the next card under the thumb: card taps for this long afterwards are dropped, not decided.
const SETTLE_MS = 400
const DAY_MS = 24 * 3600 * 1000
const byOldest = (a, b) => String(a.reports[0].created_at).localeCompare(String(b.reports[0].created_at))

// "2 kept · 1 removed · 3 left" with a bar of what is done, and the age of the oldest item still waiting. decided null = the
// read failed: "3 left" alone, never a fake 0.
function ProgressLine({ decided, left, oldestAt }) {
  const done = decided ? decided.kept + decided.removed : 0
  const text = decided ? `${decided.kept} kept · ${decided.removed} removed · ${left} left` : `${left} left`
  const oldest = left > 0 && oldestAt ? `Oldest waiting ${waitText(oldestAt)}` : null
  const late = oldest && Date.now() - new Date(oldestAt).getTime() > DAY_MS
  return (
    <View style={s.progress} accessible accessibilityLabel={oldest ? `${text}. ${oldest}` : text}>
      <Text style={s.progressText}>{text}</Text>
      {!!decided && done + left > 0 && (
        <View style={s.track}><View style={[s.fill, { width: `${Math.round((done / (done + left)) * 100)}%` }]} /></View>
      )}
      {!!oldest && <Text style={[s.oldest, late && s.oldestLate]}>{oldest}</Text>}
    </View>
  )
}

function Pill({ pill, count, on, onPress }) {
  return (
    <TouchableOpacity style={[s.pill, on && s.pillOn]} onPress={onPress} activeOpacity={press.small} accessibilityRole="button"
      accessibilityLabel={`${pill.label}, ${count}`} accessibilityState={{ selected: on }}>
      <Text style={[s.pillText, on && s.pillTextOn]}>{pill.label} {count}</Text>
    </TouchableOpacity>
  )
}

// The admin Reports tab: one card per reported item, oldest first. A decision removes the card and holds the server call for 5 s
// (Undo); the hold itself lives in utils/adminReports.js so it survives this tab closing. backRef: the shell asks it first on Back.
// initialOpenKey (optional): opened from the global search on that item's detail. It closes with onEntryClosed (the shell goes back to
// the search). If the item is not in the loaded pending queue, the queue shows a short notice and stays.
export default function ReportsQueue({ onReportsCount, backRef, initialOpenKey, onEntryClosed }) {
  const [items, setItems] = useState(null)
  const [failed, setFailed] = useState(false)
  const [decided, setDecided] = useState(null)
  const [pill, setPill] = useState('all')
  const [openKey, setOpenKey] = useState(initialOpenKey ?? null)
  const [banConfirm, setBanConfirm] = useState(false)   // the Permanent block waits for a confirm
  const banSent = useRef(false)                      // one Block per dialog opening, whatever the taps
  useEffect(() => { setBanConfirm(false) }, [openKey])
  const [toast, setToast] = useState(null)
  const [notice, setNotice] = useState(null)
  const [refreshing, setRefreshing] = useState(false)
  const mounted = useRef(true)
  const lastDecidedAt = useRef(0)
  const badgeFailed = useRef(false)
  const countRef = useRef(onReportsCount)
  countRef.current = onReportsCount
  const entryKey = useRef(initialOpenKey ?? null)   // not yet checked against the loaded queue
  const entryOpen = useRef(!!initialOpenKey)
  const entryClosedRef = useRef(onEntryClosed)
  entryClosedRef.current = onEntryClosed
  const closeOpen = useCallback(() => {
    setOpenKey(null)
    if (entryOpen.current) { entryOpen.current = false; entryClosedRef.current?.() }
  }, [])

  useEffect(() => {
    if (!items || !entryKey.current) return
    const k = entryKey.current
    entryKey.current = null
    if (!items.some(i => i.key === k)) { entryOpen.current = false; setOpenKey(null); setNotice('This report is no longer waiting') }
  }, [items])

  const load = useCallback(async () => {
    try {
      const rows = await loadReportItems()
      if (!mounted.current) return
      badgeFailed.current = false
      setItems(rows)
      setFailed(false)
    } catch {
      if (!mounted.current) return
      setItems(prev => { if (prev === null) setFailed(true); else setNotice('Could not refresh the list. Showing the last one.'); return prev })
    }
    const d = await loadDecidedToday()
    if (mounted.current) setDecided(d)
  }, [])

  // The tab-bar badge follows the visible list at once (a decision, an Undo, a put-back); settled() re-reads the server after a commit.
  // A failed count read keeps its "!" until a later server read succeeds.
  useEffect(() => { if (items && !badgeFailed.current) countRef.current?.(items.length, nextReadSeq()) }, [items])

  useEffect(() => { mounted.current = true; load(); return () => { mounted.current = false; flushDecision() } }, [load])

  useEffect(() => {
    const sub = AppState.addEventListener('change', st => { if (st !== 'active') flushDecision() })
    return () => sub.remove()
  }, [])

  useEffect(() => {
    if (!backRef) return undefined
    backRef.current = () => {
      if (banConfirm) { setBanConfirm(false); return true }
      if (openKey) { closeOpen(); return true }
      return false
    }
    return () => { backRef.current = null }
  }, [backRef, openKey, banConfirm, closeOpen])

  const putBack = useCallback(item => {
    setItems(prev => (prev && !prev.some(i => i.key === item.key) ? [...prev, item].sort(byOldest) : prev))
  }, [])

  const settled = useCallback(async () => {
    const seq = nextReadSeq()
    const r = await loadPendingItems()
    badgeFailed.current = !r
    countRef.current?.(r ? r.count : null, seq)
    if (!mounted.current) return
    const d = await loadDecidedToday()
    if (mounted.current) setDecided(d)
  }, [])

  function decide(item, action, banDuration, message) {
    lastDecidedAt.current = Date.now()
    setItems(prev => (prev ? prev.filter(i => i.key !== item.key) : prev))
    entryOpen.current = false
    setOpenKey(null)
    setBanConfirm(false)
    setNotice(null)
    holdDecision({ key: item.key, item, action, banDuration }, {
      onStart: () => { if (mounted.current) setToast(null) },
      onFail: res => {
        if (!mounted.current) { Alert.alert('Not saved', res.message); return }
        setNotice(res.message)
        if (res.code === 'ALREADY_RESOLVED') load(); else putBack(item)
      },
      onSettled: settled,
    })
    setToast({ message })
  }

  function undo() {
    const d = undoDecision()
    setToast(null)
    if (d) putBack(d.item); else setNotice('Too late to undo. It is being saved.')
  }

  const settling = () => Date.now() - lastDecidedAt.current < SETTLE_MS
  const keep = item => decide(item, keepAction(item), null, keepAction(item) === 'restore' ? 'Kept and shown again' : 'Kept')
  const remove = item => decide(item, 'hide', null, 'Removed')
  const block = (item, dur) => decide(item, 'remove_ban', dur, `Removed and blocked (${BAN_DURATIONS.find(d => d.key === dur)?.label.toLowerCase()})`)

  const refresh = async () => { setRefreshing(true); await load(); setRefreshing(false) }

  if (items === null) {
    return failed
      ? (
        <View style={s.center}>
          <Text style={s.errTitle}>Reports could not be loaded</Text>
          <Text style={s.errSub}>Check your connection and try again.</Text>
          <TouchableOpacity style={s.retry} onPress={() => { setFailed(false); load() }} accessibilityRole="button" accessibilityLabel="Try again">
            <Text style={s.retryText}>Try again</Text>
          </TouchableOpacity>
        </View>
      )
      : <View style={s.center}><ActivityIndicator color={colors.primary} /></View>
  }

  const openItem = openKey ? items.find(i => i.key === openKey) : null
  if (openItem) {
    return (
      <View style={s.root}>
        <ReportDetail item={openItem} onBack={closeOpen} onKeep={() => keep(openItem)} onRemove={() => remove(openItem)} onBlock={d => (d === 'permanent' ? (banSent.current = false, setBanConfirm(true)) : block(openItem, d))} />
        <ConfirmDialog visible={banConfirm === true} title={`Block ${openItem.authorFallback || !openItem.authorName ? 'this author' : openItem.authorName} permanently?`}
          message="They won't be able to post or send messages until an admin unblocks them." confirmLabel="Block" cancelLabel="Cancel" destructive
          onConfirm={() => { if (banSent.current) return; banSent.current = true; block(openItem, 'permanent') }} onCancel={() => setBanConfirm(false)} lang="English" />
        {toast && <UndoToast message={toast.message} onUndo={undo} />}
      </View>
    )
  }

  const shown = filterItems(items, pill)
  const counts = pillCounts(items)
  return (
    <View style={s.root}>
      <ProgressLine decided={decided} left={items.length} oldestAt={items[0]?.reports[0].created_at ?? null} />
      <View style={s.pillRow}>
        {PILLS.map(p => <Pill key={p.key} pill={p} count={counts[p.key]} on={pill === p.key} onPress={() => setPill(p.key)} />)}
      </View>
      {!!notice && (
        <TouchableOpacity style={s.notice} onPress={() => setNotice(null)} activeOpacity={press.small} accessibilityRole="button" accessibilityLabel={`${notice} Tap to dismiss.`}>
          <Text style={s.noticeText}>{notice}</Text>
          <Ionicons name="close" size={18} color={colors.dangerInkOnPage} />
        </TouchableOpacity>
      )}
      <ScrollView contentContainerStyle={s.list} showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.primary} />}>
        {shown.length === 0 && (
          <View style={s.empty}>
            <Ionicons name="checkmark-circle-outline" size={28} color={colors.primary} />
            <Text style={s.emptyTitle}>{items.length > 0 ? 'Nothing in this filter' : 'All clear'}</Text>
            {items.length > 0 && <Text style={s.errSub}>Other filters still have reports waiting.</Text>}
          </View>
        )}
        {shown.map(it => (
          <ReportCard key={it.key} item={it} onKeep={() => { if (!settling()) keep(it) }} onRemove={() => { if (!settling()) remove(it) }} onOpen={() => { if (!settling()) setOpenKey(it.key) }} />
        ))}
      </ScrollView>
      {toast && <UndoToast message={toast.message} onUndo={undo} />}
    </View>
  )
}

const s = StyleSheet.create({
  root:      { flex: 1 },
  center:    { flex: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 24 },
  progress:  { flexShrink: 0, marginBottom: 12 },
  progressText: { fontSize: 15, lineHeight: 20, fontFamily: 'Inter_600SemiBold', color: colors.textPrimary },
  oldest:    { fontSize: 13, lineHeight: 18, fontFamily: 'Inter_400Regular', color: colors.textSecondaryOnPage, marginTop: 6 },
  oldestLate:{ color: colors.dangerInkOnPage },
  track:     { height: 6, borderRadius: 3, backgroundColor: colors.primaryLight, marginTop: 8, overflow: 'hidden' },
  fill:      { height: 6, borderRadius: 3, backgroundColor: colors.primary },
  pillRow:   { flexShrink: 0, flexDirection: 'row', flexWrap: 'wrap', gap: 8, rowGap: 8, marginBottom: 12 },
  pill:      { minHeight: 44, paddingHorizontal: 12, borderRadius: radii.pill, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.fieldBorder, justifyContent: 'center' },
  pillOn:    { backgroundColor: colors.primary, borderColor: colors.primary },
  pillText:  { fontSize: 14, lineHeight: 18, fontFamily: 'Inter_600SemiBold', color: colors.textPrimary },
  pillTextOn:{ color: colors.card },
  notice:    { flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, backgroundColor: colors.dangerLight, borderRadius: radii.md, paddingVertical: 10, paddingHorizontal: 14, marginBottom: 12 },
  noticeText:{ flex: 1, fontSize: 14, lineHeight: 20, fontFamily: 'Inter_400Regular', color: colors.textPrimary },
  list:      { paddingBottom: 96 },
  empty:     { alignItems: 'center', gap: 8, paddingVertical: 48 },
  emptyTitle:{ fontSize: 16, lineHeight: 22, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
  errTitle:  { fontSize: 16, lineHeight: 22, fontFamily: 'Inter_700Bold', color: colors.textPrimary, textAlign: 'center' },
  errSub:    { fontSize: 14, lineHeight: 20, fontFamily: 'Inter_400Regular', color: colors.textSecondaryOnPage, textAlign: 'center', marginTop: 4 },
  retry:     { minHeight: 44, paddingHorizontal: 20, borderRadius: radii.md, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center', marginTop: 16 },
  retryText: { fontSize: 15, fontFamily: 'Inter_700Bold', color: colors.card },
})
