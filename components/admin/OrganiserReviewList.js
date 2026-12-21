// A1 + A5: the admin's list of organiser events (slice 4): "Waiting for review" (admin_event_review_queue) and "Hidden by reports" (admin_hidden_events).
// Server order is kept. Gişe Kıbrıs and admin-added events are not in it (they stay in Events › All). English only, like the rest of AdminScreen.
import { useState, useEffect, useCallback, useRef } from 'react'
import { View, Text, TouchableOpacity, ActivityIndicator, Linking, Switch, StyleSheet, Platform } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { supabase } from '../../lib/supabase'
import { colors, type, radii, font, press, TAP } from '../../constants/theme'
import { eventIcon } from '../../constants/mapEvents'
import Button from '../ui/Button'
import SplashStatusBar from '../SplashStatusBar'
import OrganiserReviewDetail from './OrganiserReviewDetail'
import OrganiserRemoveSheet from './OrganiserRemoveSheet'
import { StuckBar, ReviewTag, UrgentTag } from './OrganiserNotice'
import useOrganiserSheetBack from './useOrganiserSheetBack'
import { restoreEvent, bringPhotosBack, closeAnywayNotice, STUCK_TEXT, PHOTOS_BACK_TEXT } from '../../utils/organiserReviewActions'
import { sweepLeftovers, findHiddenLive } from '../../utils/organiserReviewPhotos'
import { HIDDEN_LIVE_PREVIEW_ENABLED, sampleHiddenLive } from '../../utils/hiddenLivePreview'
import { cardTags, cardLines, startsLabel, whenLine, sentAgainText, reportReason } from '../../utils/organiserReviewText'

// Android copies the status bar style into a Modal's window once, when it opens. The Review screen is light and the admin header is teal (light icons), so the
// dark icons are asked for first and the Modal opens just after. iOS shows it as a page sheet under the bar: no wait there.
const BAR_LEAD_MS = Platform.OS === 'android' ? 80 : 0

const TABS = [{ key: 'queue', label: 'Waiting for review' }, { key: 'hidden', label: 'Hidden by reports' }]

// the 64 x 80 icon box of a card: an icon, never a photo
function IconTile({ category }) {
  return <View style={s.tile}><Ionicons name={eventIcon(category)} size={24} color={colors.primaryDark} /></View>
}

function QueueCard({ item, onPress }) {
  const lines = cardLines(item)
  const urgent = item.starts_within_24h === true ? startsLabel(item.start_date) : null
  return (
    <TouchableOpacity style={s.item} onPress={onPress} activeOpacity={press.card} accessibilityRole="button" accessibilityLabel={`${cardTags(item).join(', ')}. ${lines.join('. ')}`}>
      <IconTile category={item.category} />
      <View style={s.itemBody}>
        <View style={s.tagRow}>
          {urgent != null && <UrgentTag text={urgent} />}
          {cardTags(item).map(x => <ReviewTag key={x} text={x} />)}
        </View>
        <Text style={s.itemTitle} numberOfLines={2}>{lines[0]}</Text>
        <Text style={s.line} numberOfLines={1}>{lines[1]}</Text>
        <Text style={s.line} numberOfLines={2}>{lines[2]}</Text>
      </View>
    </TouchableOpacity>
  )
}

function HiddenCard({ item, busy, error, stuck, onRestore, onTryAgain, onRemove }) {
  const reasons = Object.entries(item.reasons ?? {}).sort((a, b) => b[1] - a[1])
  const who = item.owner_place_name || item.organizer_name || ''
  const hide = Number(item.hide_count) || 0
  const rest = Number(item.restore_count) || 0
  return (
    <View style={s.itemCol}>
      <View style={s.itemRow}>
        <IconTile category={item.category} />
        <View style={s.itemBody}>
          <View style={s.hiddenPill}>
            <Ionicons name="eye-off-outline" size={14} color={colors.textSecondary} />
            <Text style={s.hiddenSince}>{`Hidden since ${sentAgainText(item.hidden_at)}`}</Text>
          </View>
          <Text style={s.itemTitle} numberOfLines={2}>{item.title}</Text>
          <Text style={s.line} numberOfLines={1}>{whenLine(item.start_date, item.location)}</Text>
          <Text style={s.line} numberOfLines={1}>{[who, item.owner_place_name ? 'linked place' : 'not linked', `${Number(item.going) || 0} going`].filter(Boolean).join(' · ')}</Text>
        </View>
      </View>
      <View style={s.reports}>
        <Text style={s.reportsHead}>{`REPORTS · ${Number(item.report_count) || 0} ${Number(item.report_count) === 1 ? 'account' : 'accounts'}`}</Text>
        {reasons.map(([k, n]) => (
          <View key={k} style={s.reportRow}><Text style={s.reportText}>{reportReason(k)}</Text><Text style={s.reportN}>{n}</Text></View>
        ))}
        <Text style={s.meta}>Who reported is never shown.</Text>
      </View>
      <Text style={s.metaCard}>{`Hidden ${hide} ${hide === 1 ? 'time' : 'times'} · restored ${rest} ${rest === 1 ? 'time' : 'times'}`}</Text>
      <Text style={s.metaCard}>Organiser was not told yet</Text>
      <View style={s.buttons}>
        <Button title="Restore" onPress={onRestore} loading={busy} disabled={stuck} style={s.half} />
        <Button title="Remove" variant="secondary" onPress={onRemove} disabled={busy || stuck} style={s.half} />
      </View>
      <StuckBar error={error} stuck={stuck} busy={busy} onTryAgain={onTryAgain} />
      <Text style={s.metaCard}>Restore: back live at once, the report count starts again, the organiser gets “Your event is live again”.</Text>
      <TouchableOpacity style={s.openBtn} onPress={() => Linking.openURL(`ada://etkinlik/${item.event_id}`).catch(() => {})} accessibilityRole="link">
        <Text style={s.openText}>Open the event as people see it</Text>
      </TouchableOpacity>
    </View>
  )
}

// bar C: a live event whose photos are hidden. Never fixed by itself: the admin taps it.
function HiddenLiveBar({ item, busy, message, onBring }) {
  return (
    <View style={s.liveBar}>
      <View style={s.liveHead}>
        <Ionicons name="eye-off-outline" size={20} color={colors.dangerInk} />
        <Text style={s.liveText}>{`“${item.title}” is live, but its photos are hidden.`}</Text>
      </View>
      {!!message && <Text style={s.liveMsg} accessibilityRole="alert">{message}</Text>}
      <Button title="Bring photos back" onPress={onBring} loading={busy} />
    </View>
  )
}

// reloadKey: the Events tab bumps it when its own sheet finished or was closed anyway, so this list (and bar C) reads again.
// onNotice(notice): the result line after a decision. The parent shows it above its scrolling list, so it is seen wherever the admin has scrolled.
// parentBusy: the Events tab's own Remove / Delete sheet is open, so no background photo clean-up starts next to it.
export default function OrganiserReviewList({ reloadKey = 0, parentBusy = false, onNotice }) {
  const [tab, setTab] = useState('queue')
  const [queue, setQueue] = useState([])
  const [hidden, setHidden] = useState([])
  const [loading, setLoading] = useState(true)
  const [loaded, setLoaded] = useState(false)
  const [loadTick, setLoadTick] = useState(0)
  const [error, setError] = useState(null)
  const setNotice = n => onNotice?.(n)
  const [detail, setDetail] = useState(null)
  const [removeTarget, setRemoveTarget] = useState(null)
  const [removeBusy, setRemoveBusy] = useState(false)
  const [busyId, setBusyId] = useState(null)
  const [rowError, setRowError] = useState({})
  const [pending, setPending] = useState(null)   // a restore that is stuck or unsure: { id, title, message, resume }, kept here because the card may leave the list
  const [sweepStuck, setSweepStuck] = useState(false)
  const [hiddenLive, setHiddenLive] = useState([])
  const [bringBusy, setBringBusy] = useState(null)
  const [bringMsg, setBringMsg] = useState({})
  const [sampleOn, setSampleOn] = useState(false)   // Preview only: bar C with a made-up event; never reaches the server
  const [detailUp, setDetailUp] = useState(BAR_LEAD_MS === 0)
  const mounted = useRef(true)
  const sweeping = useRef(false)
  const idle = useRef(true)
  const loadSeq = useRef(0)
  const missed = useRef(false)
  const isIdle = !parentBusy && !busyId && !detail && !removeTarget && !pending && !bringBusy
  idle.current = isIdle

  const load = useCallback(async () => {
    const seq = ++loadSeq.current   // reads can overlap (the alert, a finished decision): only the newest one counts
    setLoading(true); setError(null)
    try {
      const [q, h] = await Promise.all([supabase.rpc('admin_event_review_queue'), supabase.rpc('admin_hidden_events')])
      if (seq !== loadSeq.current) return
      if (q.error || h.error) throw new Error('load')
      setQueue(Array.isArray(q.data) ? q.data : [])
      setHidden(Array.isArray(h.data) ? h.data : [])
      setLoaded(true)
      setLoadTick(n => n + 1)
    } catch {
      if (seq !== loadSeq.current) return
      setError('Couldn’t load the list. Try again.'); setLoaded(false)
    }
    setLoading(false)
  }, [])

  useEffect(() => { mounted.current = true; load(); return () => { mounted.current = false } }, [load])
  useEffect(() => { if (reloadKey > 0) load() }, [reloadKey])

  // Once per successful load, in the background: public photos of an item that is no longer waiting (a move that was cut short, then a withdraw) go private.
  const sweep = useCallback(async () => {
    if (sweeping.current) return
    sweeping.current = true
    let r
    try { r = await sweepLeftovers(supabase) } catch { r = { status: 'stuck' } }
    sweeping.current = false
    if (mounted.current) setSweepStuck(r.status === 'stuck')
  }, [])
  // bar C: after every successful load, after the sweep, only when nothing is running on this device
  const detect = useCallback(async () => {
    let r
    try { r = await findHiddenLive(supabase, new Date()) } catch { r = [] }
    if (mounted.current && idle.current) setHiddenLive(Array.isArray(r) ? r : [])
  }, [])
  useEffect(() => {
    if (loadTick === 0) return
    if (!idle.current) { missed.current = true; return }
    missed.current = false
    sweep().then(() => { if (idle.current) detect() })
  }, [loadTick])
  // a load that finished while a sheet or a decision was open skipped the two above: they run once it is closed, also on a plain Cancel
  useEffect(() => {
    if (!isIdle || !missed.current) return
    missed.current = false
    sweep().then(() => { if (idle.current) detect() })
  }, [isIdle])

  const detailOpen = !!detail
  useEffect(() => {
    if (!BAR_LEAD_MS) return
    if (!detailOpen) { setDetailUp(false); return }
    const id = setTimeout(() => setDetailUp(true), BAR_LEAD_MS)
    return () => clearTimeout(id)
  }, [detailOpen])

  useOrganiserSheetBack(!!removeTarget, removeBusy, () => setRemoveTarget(null))

  function changed(message, opts) { setDetail(null); setRemoveTarget(null); if (message) setNotice({ message, sticky: opts?.sticky === true }); load() }

  // "Close anyway": the sheet is already shut; reload at once, then a sticky line from a fresh read
  function closedAnyway(target) {
    load()
    closeAnywayNotice(supabase, target).then(r => { if (mounted.current) setNotice({ message: r.message, sticky: true }) })
  }

  async function bring(item) {
    if (bringBusy) return
    setBringBusy(item.id); setBringMsg(m => ({ ...m, [item.id]: null }))
    let r
    try { r = await bringPhotosBack(supabase, item.id) } catch { r = { status: 'error', message: 'Some photos are still hidden. Try again.' } }
    if (!mounted.current) return
    setBringBusy(null)
    if (r.status === 'done' || r.status === 'notLive') { setNotice({ message: r.message, sticky: false }); load(); return }
    setBringMsg(m => ({ ...m, [item.id]: r.message }))
  }

  function restoreResult(r, item) {
    setBusyId(null)
    const id = item.event_id
    if (r.status === 'done') {
      setPending(null); setRowError(e => ({ ...e, [id]: null }))
      setNotice({ message: r.message, sticky: r.sticky === true }); load(); return
    }
    setRowError(e => ({ ...e, [id]: r.message }))
    if ((r.status === 'stuck' || r.status === 'unsure') && r.resume) { setPending({ id, title: item.title, message: r.message, resume: r.resume }); load() } else setPending(null)
  }
  async function restore(item) {
    if (busyId) return
    setBusyId(item.event_id); setRowError(e => ({ ...e, [item.event_id]: null }))
    restoreResult(await restoreEvent(supabase, item.event_id, { title: item.title }), item)
  }
  async function tryAgain() {
    if (busyId || !pending) return
    const p = pending
    setBusyId(p.id)
    restoreResult(await p.resume(), { event_id: p.id, title: p.title })
  }

  const sample = sampleOn ? sampleHiddenLive() : null
  const sampleBack = () => { setNotice({ message: PHOTOS_BACK_TEXT, sticky: false }); setSampleOn(false) }
  const list = tab === 'queue' ? queue : hidden
  const running = new Set([busyId, pending?.id, removeTarget?.id, detail?.event_id].filter(Boolean))
  const liveBars = hiddenLive.filter(h => !running.has(h.id))
  return (
    <View style={s.wrap}>
      <Text style={s.title}>Organiser events</Text>
      <View style={s.tabs} accessibilityRole="tablist">
        {TABS.map(t => {
          const on = tab === t.key
          const label = loaded ? `${t.label} · ${t.key === 'queue' ? queue.length : hidden.length}` : t.label
          return (
            <TouchableOpacity key={t.key} style={[s.tab, on && s.tabOn]} onPress={() => setTab(t.key)} activeOpacity={press.small}
              accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={label}>
              <Text style={[s.tabText, on && s.tabTextOn]} numberOfLines={2}>{label}</Text>
            </TouchableOpacity>
          )
        })}
      </View>
      {!!pending && !(!error && tab === 'hidden' && hidden.some(h => h.event_id === pending.id)) && (
        <View style={s.listBar}>
          <StuckBar error={pending.message} stuck busy={busyId === pending.id} onTryAgain={tryAgain} onPage />
        </View>
      )}
      {sweepStuck && (
        <View style={s.listBar}>
          <StuckBar error={STUCK_TEXT} stuck onTryAgain={sweep} onPage />
        </View>
      )}
      {!!sample && <HiddenLiveBar item={sample} busy={false} message={null} onBring={sampleBack} />}
      {liveBars.map(h => <HiddenLiveBar key={h.id} item={h} busy={bringBusy === h.id} message={bringMsg[h.id]} onBring={() => bring(h)} />)}
      {tab === 'queue' && <Text style={s.meta}>Oldest first. Events that start within 24 hours go to the top.</Text>}

      {loading && !list.length ? <View style={s.pad}><ActivityIndicator color={colors.primary} /></View>
        : error ? (
          <View style={s.pad}>
            <Text style={s.error}>{error}</Text>
            <Button title="Try again" variant="secondary" onPress={load} style={{ marginTop: 10 }} />
          </View>
        ) : !list.length ? <Text style={[s.meta, s.empty]}>{tab === 'queue' ? 'Nothing is waiting for review.' : 'Nothing is hidden by reports.'}</Text>
        : tab === 'queue'
          ? queue.map(item => <QueueCard key={item.id} item={item} onPress={() => setDetail(item)} />)
          : hidden.map(item => (
            <HiddenCard key={item.event_id} item={item} busy={busyId === item.event_id} error={rowError[item.event_id]} stuck={pending?.id === item.event_id}
              onRestore={() => restore(item)} onTryAgain={tryAgain} onRemove={() => setRemoveTarget({ live: true, id: item.event_id, title: item.title })} />
          ))}
      <View style={s.foot}>
        <Ionicons name="information-circle-outline" size={18} color={colors.textSecondary} />
        <Text style={s.footText}>Gişe Kıbrıs and events you add yourself are not in this list. They stay in Events › All.</Text>
      </View>
      {HIDDEN_LIVE_PREVIEW_ENABLED && (
        <View style={s.testRow}>
          <View style={s.testText}>
            <Text style={s.testTitle}>Sample: hidden photos bar (test)</Text>
            <Text style={s.testSub}>Shows the bar with a made-up event. Sends nothing.</Text>
          </View>
          <Switch value={sampleOn} onValueChange={setSampleOn} accessibilityLabel="Sample: hidden photos bar (test)" />
        </View>
      )}

      {BAR_LEAD_MS > 0 && detailOpen && <SplashStatusBar style="dark" />}
      <OrganiserReviewDetail key={detail?.id ?? 'none'} item={detail} visible={detailOpen && detailUp} onClose={() => { setDetail(null); sweep() }} onChanged={changed} onClosedAnyway={closedAnyway} />
      <OrganiserRemoveSheet visible={!!removeTarget} target={removeTarget} onClose={() => setRemoveTarget(null)} onBusy={setRemoveBusy} onDone={changed} onClosedAnyway={closedAnyway} />
    </View>
  )
}

const s = StyleSheet.create({
  wrap:      { marginBottom: 12 },
  title:     { ...type.rowTitle, color: colors.textPrimary, marginBottom: 10 },
  tabs:      { flexDirection: 'row', gap: 4, backgroundColor: colors.card, borderRadius: radii.tile, padding: 4 },
  tab:       { flex: 1, minHeight: TAP, borderRadius: radii.md, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6, backgroundColor: 'transparent' },
  tabOn:     { backgroundColor: colors.primaryLight },
  tabText:   { ...type.meta, fontFamily: font.semibold, color: colors.textSecondary, textAlign: 'center' },
  tabTextOn: { fontFamily: font.bold, color: colors.primaryDark },
  listBar:   { marginTop: 10 },
  meta:      { ...type.meta, color: colors.textSecondaryOnPage, marginTop: 8 },
  metaCard:  { ...type.meta, color: colors.textSecondary, marginTop: 8 },
  pad:       { paddingVertical: 16, alignItems: 'center' },
  empty:     { textAlign: 'center', paddingVertical: 16 },
  error:     { ...type.small, color: colors.dangerInkOnPage, marginTop: 8 },
  item:      { flexDirection: 'row', gap: 12, marginTop: 12, padding: 14, borderRadius: radii.widget, backgroundColor: colors.card, minHeight: TAP },
  itemCol:   { marginTop: 12, padding: 14, borderRadius: radii.widget, backgroundColor: colors.card },
  itemRow:   { flexDirection: 'row', gap: 12 },
  itemBody:  { flex: 1, minWidth: 0 },
  tile:      { width: 64, height: 80, borderRadius: radii.md, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  tagRow:    { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginBottom: 6 },
  itemTitle: { ...type.rowTitle, color: colors.textPrimary },
  line:      { ...type.small, color: colors.textSecondary, marginTop: 2 },
  hiddenPill:{ alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 9, minHeight: 24, borderRadius: radii.md, backgroundColor: colors.soft, marginBottom: 6 },
  hiddenSince:{ ...type.meta, fontFamily: font.semibold, color: colors.textSecondary },
  reports:   { marginTop: 10, padding: 10, borderRadius: radii.md, backgroundColor: colors.soft },
  reportsHead:{ ...type.caption, fontFamily: font.bold, color: colors.textSecondary, letterSpacing: 0.5, marginBottom: 4 },
  reportRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 2 },
  reportText:{ ...type.small, color: colors.textPrimary },
  reportN:   { ...type.small, fontFamily: font.bold, color: colors.textPrimary },
  buttons:   { flexDirection: 'row', gap: 10, marginTop: 12 },
  half:      { flex: 1 },
  openBtn:   { minHeight: TAP, justifyContent: 'center' },
  openText:  { ...type.small, fontFamily: font.semibold, color: colors.primaryDark },
  liveBar:   { gap: 12, marginTop: 12, padding: 14, borderRadius: radii.tile, backgroundColor: colors.dangerLight },
  liveHead:  { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  liveText:  { flex: 1, ...type.small, fontFamily: font.semibold, color: colors.dangerInk },
  liveMsg:   { ...type.small, color: colors.dangerInk },
  foot:      { flexDirection: 'row', alignItems: 'flex-start', gap: 8, marginTop: 14, padding: 12, borderRadius: radii.tile, backgroundColor: colors.card },
  testRow:   { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 14, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.divider },
  testText:  { flex: 1 },
  testTitle: { ...type.body, color: colors.textSecondary },
  testSub:   { ...type.small, color: colors.textSecondary },
  footText:  { flex: 1, ...type.meta, color: colors.textSecondary },
})
