// A1 + A5: the admin's list of organiser events (slice 4): "Waiting for review" (admin_event_review_queue) and "Hidden by reports" (admin_hidden_events).
// Server order is kept. Gişe Kıbrıs and admin-added events are not in it (they stay in Events › All). English only, like the rest of AdminScreen.
import { useState, useEffect, useCallback, useRef } from 'react'
import { View, Text, TouchableOpacity, ActivityIndicator, Linking, StyleSheet } from 'react-native'
import { supabase } from '../../lib/supabase'
import { colors, type, radii, font, elevation, press, TAP } from '../../constants/theme'
import Button from '../ui/Button'
import OrganiserReviewDetail from './OrganiserReviewDetail'
import OrganiserRemoveSheet from './OrganiserRemoveSheet'
import OrganiserNotice, { StuckBar } from './OrganiserNotice'
import useOrganiserSheetBack from './useOrganiserSheetBack'
import { restoreEvent, STUCK_TEXT } from '../../utils/organiserReviewActions'
import { sweepLeftovers } from '../../utils/organiserReviewPhotos'
import { cardTags, cardLines, startsLabel, whenLine, sentAgainText, reportReason } from '../../utils/organiserReviewText'

const TABS = [{ key: 'queue', label: 'Waiting for review' }, { key: 'hidden', label: 'Hidden by reports' }]

function QueueCard({ item, onPress }) {
  const lines = cardLines(item)
  const urgent = item.starts_within_24h === true ? startsLabel(item.start_date) : null
  return (
    <TouchableOpacity style={s.item} onPress={onPress} activeOpacity={press.card} accessibilityRole="button" accessibilityLabel={`${cardTags(item).join(', ')}. ${lines.join('. ')}`}>
      <View style={s.tagRow}>
        {cardTags(item).map(x => <View key={x} style={s.tag}><Text style={s.tagText}>{x}</Text></View>)}
        {urgent != null && <Text style={s.urgent}>{urgent}</Text>}
      </View>
      <Text style={s.itemTitle} numberOfLines={2}>{lines[0]}</Text>
      <Text style={s.line} numberOfLines={1}>{lines[1]}</Text>
      <Text style={s.line} numberOfLines={2}>{lines[2]}</Text>
    </TouchableOpacity>
  )
}

function HiddenCard({ item, busy, error, stuck, onRestore, onTryAgain, onRemove }) {
  const reasons = Object.entries(item.reasons ?? {}).sort((a, b) => b[1] - a[1])
  const who = item.owner_place_name || item.organizer_name || ''
  const hide = Number(item.hide_count) || 0
  const rest = Number(item.restore_count) || 0
  return (
    <View style={s.item}>
      <Text style={s.hiddenSince}>{`Hidden since ${sentAgainText(item.hidden_at)}`}</Text>
      <Text style={s.itemTitle} numberOfLines={2}>{item.title}</Text>
      <Text style={s.line} numberOfLines={1}>{whenLine(item.start_date, item.location)}</Text>
      <Text style={s.line} numberOfLines={1}>{[who, item.owner_place_name ? 'linked place' : 'not linked', `${Number(item.going) || 0} going`].filter(Boolean).join(' · ')}</Text>
      <View style={s.reports}>
        <Text style={s.reportsHead}>{`REPORTS · ${Number(item.report_count) || 0} ${Number(item.report_count) === 1 ? 'account' : 'accounts'}`}</Text>
        {reasons.map(([k, n]) => (
          <View key={k} style={s.reportRow}><Text style={s.reportText}>{reportReason(k)}</Text><Text style={s.reportN}>{n}</Text></View>
        ))}
        <Text style={s.meta}>Who reported is never shown.</Text>
      </View>
      <Text style={s.meta}>{`Hidden ${hide} ${hide === 1 ? 'time' : 'times'} · restored ${rest} ${rest === 1 ? 'time' : 'times'}`}</Text>
      <Text style={s.meta}>Organiser was not told yet</Text>
      <View style={s.buttons}>
        <Button title="Restore" onPress={onRestore} loading={busy} disabled={stuck} style={s.half} />
        <Button title="Remove" variant="secondary" onPress={onRemove} disabled={busy || stuck} style={s.half} />
      </View>
      <StuckBar error={error} stuck={stuck} busy={busy} onTryAgain={onTryAgain} />
      <Text style={s.meta}>Restore: back live at once, the report count starts again, the organiser gets “Your event is live again”.</Text>
      <TouchableOpacity style={s.openBtn} onPress={() => Linking.openURL(`ada://etkinlik/${item.event_id}`).catch(() => {})} accessibilityRole="link">
        <Text style={s.openText}>Open the event as people see it</Text>
      </TouchableOpacity>
    </View>
  )
}

export default function OrganiserReviewList() {
  const [tab, setTab] = useState('queue')
  const [queue, setQueue] = useState([])
  const [hidden, setHidden] = useState([])
  const [loading, setLoading] = useState(true)
  const [loaded, setLoaded] = useState(false)
  const [loadTick, setLoadTick] = useState(0)
  const [error, setError] = useState(null)
  const [notice, setNotice] = useState(null)
  const [detail, setDetail] = useState(null)
  const [removeTarget, setRemoveTarget] = useState(null)
  const [removeBusy, setRemoveBusy] = useState(false)
  const [busyId, setBusyId] = useState(null)
  const [rowError, setRowError] = useState({})
  const [pending, setPending] = useState(null)   // a restore that is stuck or unsure: { id, title, message, resume }, kept here because the card may leave the list
  const [sweepStuck, setSweepStuck] = useState(false)
  const sweeping = useRef(false)
  const idle = useRef(true)
  idle.current = !busyId && !detail && !removeTarget && !pending

  const load = useCallback(async () => {
    setLoading(true); setError(null)
    try {
      const [q, h] = await Promise.all([supabase.rpc('admin_event_review_queue'), supabase.rpc('admin_hidden_events')])
      if (q.error || h.error) throw new Error('load')
      setQueue(Array.isArray(q.data) ? q.data : [])
      setHidden(Array.isArray(h.data) ? h.data : [])
      setLoaded(true)
      setLoadTick(n => n + 1)
    } catch { setError('Couldn’t load the list. Try again.'); setLoaded(false) }
    setLoading(false)
  }, [])

  useEffect(() => { load() }, [load])

  // Once per successful load, in the background: public photos of an item that is no longer waiting (a move that was cut short, then a withdraw) go private.
  const sweep = useCallback(async () => {
    if (sweeping.current) return
    sweeping.current = true
    let r
    try { r = await sweepLeftovers(supabase) } catch { r = { status: 'stuck' } }
    sweeping.current = false
    setSweepStuck(r.status === 'stuck')
  }, [])
  useEffect(() => { if (loadTick > 0 && idle.current) sweep() }, [loadTick])

  useOrganiserSheetBack(!!removeTarget, removeBusy, () => setRemoveTarget(null))

  function changed(message, opts) { setDetail(null); setRemoveTarget(null); if (message) setNotice({ message, sticky: opts?.sticky === true }); load() }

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

  const list = tab === 'queue' ? queue : hidden
  return (
    <View style={s.card}>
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
      <OrganiserNotice notice={notice} onDismiss={() => setNotice(null)} />
      {!!pending && !(tab === 'hidden' && hidden.some(h => h.event_id === pending.id)) && (
        <View style={s.listBar}>
          <StuckBar error={pending.message} stuck busy={busyId === pending.id} onTryAgain={tryAgain} />
        </View>
      )}
      {sweepStuck && (
        <View style={s.listBar}>
          <StuckBar error={STUCK_TEXT} stuck onTryAgain={sweep} />
        </View>
      )}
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
      <Text style={s.foot}>Gişe Kıbrıs and events you add yourself are not in this list. They stay in Events › All.</Text>

      <OrganiserReviewDetail key={detail?.id ?? 'none'} item={detail} visible={!!detail} onClose={() => { setDetail(null); sweep() }} onChanged={changed} />
      <OrganiserRemoveSheet visible={!!removeTarget} target={removeTarget} onClose={() => setRemoveTarget(null)} onBusy={setRemoveBusy} onDone={changed} />
    </View>
  )
}

const s = StyleSheet.create({
  card:      { backgroundColor: colors.card, borderRadius: radii.card, marginBottom: 12, padding: 16, ...elevation.card },
  title:     { ...type.rowTitle, color: colors.textPrimary, marginBottom: 10 },
  tabs:      { flexDirection: 'row', backgroundColor: colors.soft, borderRadius: radii.md, padding: 3 },
  tab:       { flex: 1, minHeight: TAP, borderRadius: radii.sm, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 },
  tabOn:     { backgroundColor: colors.card, ...elevation.card },
  tabText:   { ...type.meta, fontFamily: font.medium, color: colors.textSecondary, textAlign: 'center' },
  tabTextOn: { fontFamily: font.semibold, color: colors.primaryDark },
  listBar:   { marginTop: 10 },
  meta:      { ...type.meta, color: colors.textSecondary, marginTop: 8 },
  pad:       { paddingVertical: 16, alignItems: 'center' },
  empty:     { textAlign: 'center', paddingVertical: 16 },
  error:     { ...type.small, color: colors.dangerInk, marginTop: 8 },
  item:      { marginTop: 12, padding: 12, borderRadius: radii.tile, borderWidth: 1, borderColor: colors.border, backgroundColor: 'transparent', minHeight: TAP },
  tagRow:    { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginBottom: 6 },
  tag:       { paddingHorizontal: 10, paddingVertical: 3, borderRadius: radii.pill, backgroundColor: colors.primaryLight },
  tagText:   { ...type.meta, fontFamily: font.semibold, color: colors.primaryDark },
  urgent:    { ...type.meta, fontFamily: font.bold, color: colors.dangerInk },
  itemTitle: { ...type.rowTitle, color: colors.textPrimary },
  line:      { ...type.small, color: colors.textSecondary, marginTop: 2 },
  hiddenSince:{ ...type.meta, fontFamily: font.semibold, color: colors.dangerInk, marginBottom: 4 },
  reports:   { marginTop: 10, padding: 10, borderRadius: radii.md, backgroundColor: colors.soft },
  reportsHead:{ ...type.caption, fontFamily: font.bold, color: colors.textSecondary, letterSpacing: 0.5, marginBottom: 4 },
  reportRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 2 },
  reportText:{ ...type.small, color: colors.textPrimary },
  reportN:   { ...type.small, fontFamily: font.bold, color: colors.textPrimary },
  buttons:   { flexDirection: 'row', gap: 10, marginTop: 12 },
  half:      { flex: 1 },
  openBtn:   { minHeight: TAP, justifyContent: 'center' },
  openText:  { ...type.small, fontFamily: font.semibold, color: colors.primaryDark },
  foot:      { ...type.meta, color: colors.textSecondary, marginTop: 14 },
})
