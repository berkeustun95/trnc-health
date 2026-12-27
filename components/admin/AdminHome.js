import { useState, useEffect, useCallback, useRef } from 'react'
import { View, Text, Image, ScrollView, TouchableOpacity, ActivityIndicator, RefreshControl, Linking, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { supabase } from '../../lib/supabase'
import { colors, elevation, radii, press } from '../../constants/theme'
import { MARKETPLACE, EVENTS_ORGANISER } from '../../constants/redesign'
import { adminPendingPhotoSummary, photoWait } from '../../utils/marketplaceApi'
import { loadDataJobs } from '../AdminDataJobs'
import { ageParts } from '../../utils/dataJobs'
import { loadPendingItems, nextReadSeq } from '../../utils/adminReports'
import { homeHeadline, homeSummary, jumpTiles, quietFooter, waitingOrders, isMissingRpc, githubWorkflowUrl, errorClassWords, nextRunText } from '../../utils/adminHome'

const MAX_JOB_ROWS = 5
const MAX_ORDER_ROWS = 5
const JOB_STATE_WORDS = { failed: 'Failed', stale: 'Overdue, no recent run', inactive: 'Switched off' }

const safe = async fn => { try { return await fn() } catch { return null } }

function waitingText(iso) {
  const p = ageParts(iso)
  if (!p) return null
  if (p.key === 'AgoNow') return 'under a minute'
  if (p.key === 'AgoMin') return `${p.n} min`
  if (p.key === 'AgoHour') return `${p.n} h`
  return `${p.n} days`
}

// One tappable row of the "Needs you" list. children render under the title/sub (inside the tap target).
// label = what a screen reader says when the title alone does not tell two rows apart.
function NeedRow({ title, sub, label, count, danger = false, flat = false, onPress, children }) {
  return (
    <TouchableOpacity style={flat ? s.rowFlat : s.row} onPress={onPress} activeOpacity={press.card} accessibilityRole="button"
      accessibilityLabel={label ?? `${title}${count != null ? `, ${count}` : ''}`}>
      <View style={[s.dot, { backgroundColor: danger ? colors.dangerInkOnPage : colors.textSecondary }]} />
      <View style={{ flex: 1 }}>
        <Text style={s.rowTitle}>{title}</Text>
        {sub ? <Text style={s.rowSub}>{sub}</Text> : null}
        {children}
      </View>
      {count != null && (
        <View style={s.badge}><Text style={s.badgeText}>{count}</Text></View>
      )}
      <Ionicons name="chevron-forward" size={16} color={colors.textSecondary} />
    </TouchableOpacity>
  )
}

// Restaurant, code and age only: never who ordered.
function OrderRow({ order, onPress }) {
  const age = waitingText(order.createdAt)
  const sub = [order.restaurant, order.code, age && `${age} ago`, order.test && 'Test'].filter(Boolean).join(' \u00B7 ')
  return <NeedRow title={order.status} sub={sub} label={`${order.status}, ${sub.split(' \u00B7 ').join(', ')}`} danger={order.stuck} onPress={onPress} />
}

function JobRow({ job, onPress }) {
  const run = job.last_run
  const words = errorClassWords(run?.error_class)
  const next = nextRunText(job.schedule)
  const url = githubWorkflowUrl(job.key)
  return (
    <View style={s.jobCard}>
      <NeedRow flat title={job.key} sub={JOB_STATE_WORDS[job.state] ?? job.state} danger onPress={onPress}>
        {words ? <Text style={s.rowSub}>{words}</Text> : null}
        {next ? <Text style={s.rowSub}>Next run {next}</Text> : null}
        {job.runner === 'github' ? <Text style={s.rowSub}>GitHub often starts it late</Text> : null}
      </NeedRow>
      {url ? (
        <TouchableOpacity style={s.ghBtn} onPress={() => Linking.openURL(url)} activeOpacity={press.small} accessibilityRole="link"
          accessibilityLabel={`Open ${job.key} in GitHub`}>
          <Ionicons name="open-outline" size={16} color={colors.primaryDark} />
          <Text style={s.ghText}>Open in GitHub</Text>
        </TouchableOpacity>
      ) : null}
    </View>
  )
}

// The teal Home header: emblem + "Admin", the live headline and one summary line. Outside the ScrollView, so it stays put.
// Loading: headline "Checking…", no summary, and not a screen-reader header yet (the real headline is).
function HomeHeader({ headline, summary, loading }) {
  return (
    <View style={s.hdr}>
      <View style={s.hdrTop}>
        <View style={s.hdrEmblem}><Image source={require('../../assets/brand/v2/ada-emblem.webp')} style={s.hdrIcon} resizeMode="contain" /></View>
        <Text style={s.hdrApp}>Admin</Text>
      </View>
      <Text style={s.hdrHead} accessibilityRole={loading ? undefined : 'header'}>{headline}</Text>
      {summary ? <Text style={s.hdrSum}>{summary}</Text> : null}
    </View>
  )
}

function JumpTile({ tile, onPress }) {
  return (
    <TouchableOpacity style={s.tile} onPress={onPress} activeOpacity={press.card} accessibilityRole="button"
      accessibilityLabel={`${tile.title}, ${tile.status}`}>
      <Ionicons name={tile.icon} size={24} color={colors.primary} />
      <View>
        <Text style={s.tileTitle}>{tile.title}</Text>
        <Text style={[s.tileStatus, tile.danger && { color: colors.dangerInkOnPage }]}>{tile.status}</Text>
      </View>
    </TouchableOpacity>
  )
}

// Looks like a search field, opens the full-screen search. Read-only: nothing is typed here.
function SearchField({ onPress }) {
  return (
    <TouchableOpacity style={s.search} onPress={onPress} activeOpacity={press.card} accessibilityRole="button" accessibilityLabel="Search users, partners, reports">
      <Ionicons name="search" size={18} color={colors.textSecondary} />
      <Text style={s.searchText}>Search users, partners, reports</Text>
    </TouchableOpacity>
  )
}

function SummaryCard({ title, sub, onPress, tone }) {
  return (
    <TouchableOpacity style={s.card} onPress={onPress} activeOpacity={press.card} accessibilityRole="button" accessibilityLabel={`${title}. ${sub}`}>
      <View style={{ flex: 1 }}>
        <Text style={s.cardTitle}>{title}</Text>
        <Text style={[s.rowSub, tone === 'danger' && { color: colors.dangerInkOnPage }]}>{sub}</Text>
      </View>
      <Ionicons name="chevron-forward" size={16} color={colors.textSecondary} />
    </TouchableOpacity>
  )
}

// Admin Home. Every read keeps null = could not be read: a silent zero would hide a queue.
// onOpenMore(tab) opens the More tab on a tool; onOpenOrders(view) opens its Orders tool on 'auto' or 'summary'; onReportsCount(n|null) feeds the tab-bar badge. reportsCount = the shell's live
// badge count (undefined = not read yet): Home's Reports figures follow it, so a decision made on the tab shows here at once.
// partnersOff works the same way for the Partners tile: the shell's ticketed count (a switch made on the Partners tab) beats the cache.
export default function AdminHome({ onOpenSearch, onOpenStats, onOpenReports, onOpenMore, onOpenOrders, onOpenPartners, onOpenUsers, onReportsCount, reportsCount, onPartnersOff, partnersOff, cached, onLoaded }) {
  // cached = the last read, kept by the shell: coming back shows it at once and refreshes quietly underneath.
  const [data, setData] = useState(cached ?? null)
  const [refreshing, setRefreshing] = useState(false)
  const countRef = useRef(onReportsCount)
  countRef.current = onReportsCount
  const partnersCbRef = useRef(onPartnersOff)
  partnersCbRef.current = onPartnersOff
  const loadedRef = useRef(onLoaded)
  loadedRef.current = onLoaded

  const load = useCallback(async () => {
    const seq = nextReadSeq()
    const [pendingRes, carsRes, mk, eventsRes, jobs, partnersRes, ordersRes] = await Promise.all([
      loadPendingItems(),
      safe(() => supabase.from('vehicles').select('id', { count: 'exact', head: true }).eq('status', 'pending')),
      MARKETPLACE ? safe(() => adminPendingPhotoSummary()) : Promise.resolve(undefined),
      EVENTS_ORGANISER ? safe(() => supabase.from('event_submissions').select('submitted_at', { count: 'exact' }).eq('state', 'pending')
        .order('submitted_at', { ascending: true }).limit(1)) : Promise.resolve(undefined),
      safe(() => loadDataJobs()),
      safe(() => supabase.rpc('admin_partner_directory')),
      safe(() => supabase.rpc('admin_eatery_auto_order_people')),
    ])
    const reports = pendingRes ? pendingRes.count : null
    const cars = !carsRes || carsRes.error ? null : carsRes.count
    let partners
    if (!partnersRes) partners = { failed: true }
    else if (partnersRes.error) partners = isMissingRpc(partnersRes.error) ? { missing: true } : { failed: true }
    else if (!Array.isArray(partnersRes.data)) partners = { failed: true }
    else partners = { off: partnersRes.data.filter(p => p?.off === true).length }
    const next = {
      reports, cars,
      oldestAt: pendingRes?.oldestAt ?? null,
      mkPhotos: mk === undefined ? undefined : mk ? mk.count : null,
      mkOldestAt: mk?.oldestAt ?? null,
      events: eventsRes === undefined ? undefined : !eventsRes || eventsRes.error ? null : eventsRes.count ?? null,
      eventsOldestAt: eventsRes?.data?.[0]?.submitted_at ?? null,
      jobs,
      partners,
      orders: !ordersRes ? null : ordersRes.error ? (isMissingRpc(ordersRes.error) ? undefined : null) : waitingOrders(ordersRes.data),
      at: Date.now(),
    }
    setData(next)
    loadedRef.current?.(next)
    countRef.current?.(reports, seq)
    if (partners.failed) partnersCbRef.current?.(null, seq)
    else if (!partners.missing) partnersCbRef.current?.(partners.off, seq)
  }, [])

  useEffect(() => { load() }, [load])

  const refresh = async () => {
    setRefreshing(true)
    await load()
    setRefreshing(false)
  }

  if (!data) {
    return (
      <View style={s.root}>
        <HomeHeader headline="Checking…" loading />
        <View style={s.center}><ActivityIndicator color={colors.primary} /></View>
      </View>
    )
  }

  const reports = reportsCount !== undefined ? reportsCount : data.reports
  const partners = partnersOff === null ? { failed: true } : typeof partnersOff === 'number' ? { off: partnersOff } : data.partners
  const jobsAttention = data.jobs ? data.jobs.filter(j => j.attention === true) : null
  const inputs = {
    reports, cars: data.cars, mkPhotos: data.mkPhotos, events: data.events, orders: data.orders ? data.orders.length : data.orders,
    jobsAttention: jobsAttention ? jobsAttention.length : null, partnersFailed: !!partners.failed,
  }
  const headline = homeHeadline(inputs)
  const headText = headline.kind === 'error' ? 'Some checks could not be read'
    : headline.kind === 'needs' ? `${headline.count} ${headline.count === 1 ? 'thing needs' : 'things need'} you`
    : 'All clear'
  const wait = reports > 0 ? waitingText(data.oldestAt) : null
  const eventsWait = data.events > 0 ? waitingText(data.eventsOldestAt) : null
  const shownJobs = jobsAttention ? jobsAttention.slice(0, MAX_JOB_ROWS) : []
  const moreJobs = jobsAttention ? jobsAttention.length - shownJobs.length : 0
  const shownOrders = data.orders ? data.orders.slice(0, MAX_ORDER_ROWS) : []
  const moreOrders = data.orders ? data.orders.length - shownOrders.length : 0
  const tiles = jumpTiles({ reports, partners, jobs: data.jobs, orders: data.orders })
  const go = { reports: onOpenReports, partners: onOpenPartners, users: onOpenUsers, jobs: () => onOpenMore('DataJobs'), orders: () => onOpenOrders(data.orders?.length ? 'summary' : 'auto') }

  return (
    <View style={s.root}>
      <HomeHeader headline={headText} summary={homeSummary({ ...inputs, nowMs: data.at })} />
      <ScrollView
        contentContainerStyle={s.content}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.primary} />}
      >
        <SearchField onPress={onOpenSearch} />
        <SummaryCard title="Statistics" sub="Users, sign-ups and platforms" onPress={onOpenStats} />

        <Text style={[s.section, { marginTop: 20 }]}>Needs you</Text>
        {headline.kind === 'clear' && (
          <View style={s.calm} accessible accessibilityLabel="Nothing needs you right now">
            <Ionicons name="checkmark-circle-outline" size={22} color={colors.primary} />
            <Text style={s.calmText}>Nothing needs you right now</Text>
          </View>
        )}
        {reports === null && <NeedRow title="Reports queue could not be checked" danger onPress={onOpenReports} />}
        {reports > 0 && (
          <NeedRow title="Reported content" count={reports} danger onPress={onOpenReports}
            sub={`${wait ? `Oldest waiting ${wait} · ` : ''}24h SLA`} />
        )}
        {data.orders === null && <NeedRow title="WhatsApp orders could not be checked" danger onPress={() => onOpenOrders('summary')} />}
        {shownOrders.map(o => <OrderRow key={`${o.code}-${o.createdAt}`} order={o} onPress={() => onOpenOrders('summary')} />)}
        {moreOrders > 0 && <NeedRow title={`and ${moreOrders} more ${moreOrders === 1 ? 'order' : 'orders'}`} danger={data.orders[MAX_ORDER_ROWS].stuck} onPress={() => onOpenOrders('summary')} />}
        {partners.failed && <NeedRow title="Partner list could not be checked" danger onPress={onOpenPartners} />}
        {data.cars === null && <NeedRow title="Car listings queue could not be checked" danger onPress={() => onOpenMore('Cars')} />}
        {data.cars > 0 && <NeedRow title="Car listings to approve" count={data.cars} danger onPress={() => onOpenMore('Cars')} />}
        {data.mkPhotos === null && <NeedRow title="Bandabuliya photo queue could not be checked" danger onPress={() => onOpenMore('Bandabuliya')} />}
        {data.mkPhotos > 0 && (
          <NeedRow title="Bandabuliya photos to review" count={data.mkPhotos} danger onPress={() => onOpenMore('Bandabuliya')}
            sub={data.mkOldestAt ? `Oldest waiting ${photoWait(data.mkOldestAt)}` : null} />
        )}
        {data.events === null && <NeedRow title="Organiser events queue could not be checked" danger onPress={() => onOpenMore('Events')} />}
        {data.events > 0 && (
          <NeedRow title="Organiser events to review" count={data.events} danger onPress={() => onOpenMore('Events')}
            sub={eventsWait ? `Oldest waiting ${eventsWait}` : null} />
        )}
        {data.jobs === null && <NeedRow title="Data jobs could not be read" danger onPress={() => onOpenMore('DataJobs')} />}
        {shownJobs.map(j => <JobRow key={j.key} job={j} onPress={() => onOpenMore('DataJobs')} />)}
        {moreJobs > 0 && <NeedRow title={`and ${moreJobs} more`} onPress={() => onOpenMore('DataJobs')} />}

        <Text style={[s.section, { marginTop: 16 }]}>Jump to</Text>
        <View style={s.grid}>
          <View style={s.gridRow}>{tiles.slice(0, 2).map(t => <JumpTile key={t.key} tile={t} onPress={go[t.key]} />)}</View>
          <View style={s.gridRow}>{tiles.slice(2, 4).map(t => <JumpTile key={t.key} tile={t} onPress={go[t.key]} />)}</View>
          <View style={s.gridRow}>{tiles.slice(4).map(t => <JumpTile key={t.key} tile={t} onPress={go[t.key]} />)}</View>
        </View>

        {quietFooter({ ...data, partners, reports, headlineKind: headline.kind }) && <Text style={s.footer}>Partners and users: nothing waiting</Text>}
      </ScrollView>
    </View>
  )
}

const s = StyleSheet.create({
  root:      { flex: 1 },
  center:    { flex: 1, justifyContent: 'center', alignItems: 'center' },
  content:   { paddingTop: 20, paddingBottom: 24, paddingHorizontal: 16 },
  hdr:       { backgroundColor: colors.primaryDark, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 20, flexShrink: 0 },
  hdrTop:    { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 },
  hdrEmblem: { backgroundColor: colors.card, padding: 4, borderRadius: radii.sm },
  hdrIcon:   { width: 36, height: 36, borderRadius: 8 },
  hdrApp:    { fontSize: 15, lineHeight: 20, fontFamily: 'Inter_600SemiBold', color: '#FFFFFF' },
  hdrHead:   { fontSize: 24, lineHeight: 30, fontFamily: 'Inter_700Bold', color: '#FFFFFF', marginTop: 14 },
  hdrSum:    { fontSize: 14, lineHeight: 20, fontFamily: 'Inter_400Regular', color: '#FFFFFF', marginTop: 4 },
  section:   { fontSize: 16, lineHeight: 22, fontFamily: 'Inter_700Bold', color: colors.textPrimary, marginBottom: 10 },
  calm:      { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 56, paddingVertical: 12, paddingHorizontal: 14, marginBottom: 8 },
  calmText:  { fontSize: 15, lineHeight: 20, fontFamily: 'Inter_400Regular', color: colors.textSecondaryOnPage },
  grid:      { gap: 12 },
  gridRow:   { flexDirection: 'row', gap: 12 },
  tile:      { flex: 1, minHeight: 96, padding: 14, justifyContent: 'space-between', backgroundColor: colors.card, borderRadius: radii.tile, ...elevation.card },
  tileTitle: { fontSize: 15, lineHeight: 20, fontFamily: 'Inter_600SemiBold', color: colors.textPrimary },
  tileStatus:{ fontSize: 13, lineHeight: 18, fontFamily: 'Inter_400Regular', color: colors.textSecondary, marginTop: 2 },
  footer:    { fontSize: 13, lineHeight: 18, fontFamily: 'Inter_400Regular', color: colors.textSecondaryOnPage, textAlign: 'center', marginTop: 20 },
  row:       { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 56, backgroundColor: colors.card, borderRadius: radii.tile, paddingVertical: 12, paddingHorizontal: 14, marginBottom: 8, ...elevation.card },
  dot:       { width: 8, height: 8, borderRadius: 4 },
  rowTitle:  { fontSize: 15, lineHeight: 20, fontFamily: 'Inter_600SemiBold', color: colors.textPrimary },
  rowSub:    { fontSize: 13, lineHeight: 18, fontFamily: 'Inter_400Regular', color: colors.textSecondary, marginTop: 2 },
  badge:     { minWidth: 26, height: 26, borderRadius: 13, paddingHorizontal: 7, backgroundColor: colors.dangerInkOnPage, alignItems: 'center', justifyContent: 'center' },
  badgeText: { fontSize: 13, fontFamily: 'Inter_700Bold', color: '#FFFFFF' },
  rowFlat:   { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 56, paddingVertical: 12, paddingHorizontal: 14 },
  jobCard:   { backgroundColor: colors.card, borderRadius: radii.tile, marginBottom: 8, paddingBottom: 4, ...elevation.card },
  ghBtn:     { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', minHeight: 44, paddingHorizontal: 12, marginLeft: 20 },
  ghText:    { fontSize: 14, fontFamily: 'Inter_600SemiBold', color: colors.primaryDark },
  search:    { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 48, backgroundColor: colors.card, borderRadius: radii.md, borderWidth: 1, borderColor: colors.fieldBorder, paddingHorizontal: 12 },
  searchText:{ flex: 1, fontSize: 16, lineHeight: 22, fontFamily: 'Inter_400Regular', color: colors.textSecondary },
  card:      { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 64, backgroundColor: colors.card, borderRadius: radii.tile, padding: 16, marginTop: 8, ...elevation.card },
  cardTitle: { fontSize: 16, lineHeight: 22, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
})
