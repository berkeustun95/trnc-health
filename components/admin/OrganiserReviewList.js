// A1 + A5: the admin's list of organiser events (slice 4): "Waiting for review" (admin_event_review_queue) and "Hidden by reports" (admin_hidden_events).
// Server order is kept. Gişe Kıbrıs and admin-added events are not in it (they stay in Events › All). English only, like the rest of AdminScreen.
import { useState, useEffect, useCallback } from 'react'
import { View, Text, TouchableOpacity, ActivityIndicator, Linking, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { supabase } from '../../lib/supabase'
import { colors, type, radii, font, elevation, press, TAP } from '../../constants/theme'
import Button from '../ui/Button'
import OrganiserReviewDetail from './OrganiserReviewDetail'
import OrganiserRemoveSheet from './OrganiserRemoveSheet'
import { restoreEvent } from '../../utils/organiserReviewActions'
import { cardTags, cardLines, startsInHours, whenLine, sentAgainText, reportReason } from '../../utils/organiserReviewText'

const TABS = [{ key: 'queue', label: 'Waiting for review' }, { key: 'hidden', label: 'Hidden by reports' }]

function QueueCard({ item, onPress }) {
  const lines = cardLines(item)
  const h = item.starts_within_24h === true ? startsInHours(item.start_date) : null
  return (
    <TouchableOpacity style={s.item} onPress={onPress} activeOpacity={press.card} accessibilityRole="button" accessibilityLabel={`${cardTags(item).join(', ')}. ${lines.join('. ')}`}>
      <View style={s.tagRow}>
        {cardTags(item).map(x => <View key={x} style={s.tag}><Text style={s.tagText}>{x}</Text></View>)}
        {h != null && <Text style={s.urgent}>{`Starts in ${h} h`}</Text>}
      </View>
      <Text style={s.itemTitle} numberOfLines={2}>{lines[0]}</Text>
      <Text style={s.line} numberOfLines={1}>{lines[1]}</Text>
      <Text style={s.line} numberOfLines={2}>{lines[2]}</Text>
    </TouchableOpacity>
  )
}

function HiddenCard({ item, busy, error, onRestore, onRemove }) {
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
        <Button title="Restore" onPress={onRestore} loading={busy} style={s.half} />
        <Button title="Remove" variant="secondary" onPress={onRemove} disabled={busy} style={s.half} />
      </View>
      {!!error && <Text style={s.error} accessibilityRole="alert">{error}</Text>}
      <Text style={s.meta}>Restore: back live at once, the report count starts again, the organiser gets “Your event is live again”. Remove: the Remove sheet.</Text>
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
  const [error, setError] = useState(null)
  const [notice, setNotice] = useState(null)
  const [detail, setDetail] = useState(null)
  const [removeTarget, setRemoveTarget] = useState(null)
  const [busyId, setBusyId] = useState(null)
  const [rowError, setRowError] = useState({})

  const load = useCallback(async () => {
    setLoading(true); setError(null)
    try {
      const [q, h] = await Promise.all([supabase.rpc('admin_event_review_queue'), supabase.rpc('admin_hidden_events')])
      if (q.error || h.error) throw new Error('load')
      setQueue(Array.isArray(q.data) ? q.data : [])
      setHidden(Array.isArray(h.data) ? h.data : [])
    } catch { setError('Couldn’t load the list. Try again.') }
    setLoading(false)
  }, [])

  useEffect(() => { load() }, [load])
  useEffect(() => {
    if (!notice) return
    const id = setTimeout(() => setNotice(null), 4000)
    return () => clearTimeout(id)
  }, [notice])

  function changed(message) { setDetail(null); setRemoveTarget(null); if (message) setNotice(message); load() }

  async function restore(item) {
    setBusyId(item.event_id); setRowError(e => ({ ...e, [item.event_id]: null }))
    const r = await restoreEvent(supabase, item.event_id)
    setBusyId(null)
    if (r.status === 'done') { setNotice(r.message); load(); return }
    setRowError(e => ({ ...e, [item.event_id]: r.message }))
  }

  const list = tab === 'queue' ? queue : hidden
  return (
    <View style={s.card}>
      <Text style={s.title}>Organiser events</Text>
      <View style={s.tabs} accessibilityRole="tablist">
        {TABS.map(t => {
          const on = tab === t.key
          const n = t.key === 'queue' ? queue.length : hidden.length
          return (
            <TouchableOpacity key={t.key} style={[s.tab, on && s.tabOn]} onPress={() => setTab(t.key)} activeOpacity={press.small}
              accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={`${t.label} · ${n}`}>
              <Text style={[s.tabText, on && s.tabTextOn]} numberOfLines={1}>{`${t.label} · ${n}`}</Text>
            </TouchableOpacity>
          )
        })}
      </View>
      {!!notice && <Text style={s.notice} accessibilityRole="alert">{notice}</Text>}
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
            <HiddenCard key={item.event_id} item={item} busy={busyId === item.event_id} error={rowError[item.event_id]}
              onRestore={() => restore(item)} onRemove={() => setRemoveTarget({ live: true, id: item.event_id, title: item.title })} />
          ))}
      <Text style={s.foot}>Gişe Kıbrıs and events you add yourself are not in this list. They stay in Events › All.</Text>

      <OrganiserReviewDetail item={detail} visible={!!detail} onClose={() => setDetail(null)} onChanged={changed} />
      <OrganiserRemoveSheet visible={!!removeTarget} target={removeTarget} onClose={() => setRemoveTarget(null)} onDone={changed} />
    </View>
  )
}

const s = StyleSheet.create({
  card:      { backgroundColor: colors.card, borderRadius: radii.card, marginBottom: 12, padding: 16, ...elevation.card },
  title:     { ...type.rowTitle, color: colors.textPrimary, marginBottom: 10 },
  tabs:      { flexDirection: 'row', backgroundColor: colors.soft, borderRadius: radii.md, padding: 3 },
  tab:       { flex: 1, minHeight: 40, borderRadius: radii.sm, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 },
  tabOn:     { backgroundColor: colors.card, ...elevation.card },
  tabText:   { ...type.meta, fontFamily: font.medium, color: colors.textSecondary },
  tabTextOn: { fontFamily: font.semibold, color: colors.primaryDark },
  notice:    { ...type.small, fontFamily: font.semibold, color: colors.successInk, marginTop: 10 },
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
