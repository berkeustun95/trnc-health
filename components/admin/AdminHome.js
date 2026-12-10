import { useState, useEffect, useCallback, useRef } from 'react'
import { View, Text, ScrollView, TouchableOpacity, ActivityIndicator, RefreshControl, Linking, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { supabase } from '../../lib/supabase'
import { colors, elevation, radii, press } from '../../constants/theme'
import { MARKETPLACE } from '../../constants/redesign'
import { adminPendingPhotoSummary, photoWait } from '../../utils/marketplaceApi'
import { loadDataJobs } from '../AdminDataJobs'
import { ageParts } from '../../utils/dataJobs'
import { homeHeadline, isMissingRpc, githubWorkflowUrl, errorClassWords, nextRunText } from '../../utils/adminHome'

const MAX_JOB_ROWS = 5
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
function NeedRow({ title, sub, count, danger = false, flat = false, onPress, children }) {
  return (
    <TouchableOpacity style={flat ? s.rowFlat : s.row} onPress={onPress} activeOpacity={press.card} accessibilityRole="button"
      accessibilityLabel={`${title}${count != null ? `, ${count}` : ''}`}>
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
// onOpenMore(tab) opens the More tab on a tool; onReportsCount(n|null) feeds the tab-bar badge.
export default function AdminHome({ onOpenStats, onOpenReports, onOpenMore, onOpenPartners, onReportsCount }) {
  const [data, setData] = useState(null)
  const [refreshing, setRefreshing] = useState(false)
  const countRef = useRef(onReportsCount)
  countRef.current = onReportsCount

  const load = useCallback(async () => {
    const [reportsRes, oldestRes, carsRes, mk, jobs, partnersRes] = await Promise.all([
      safe(() => supabase.from('content_reports').select('*', { count: 'exact', head: true }).eq('status', 'pending')),
      safe(() => supabase.from('content_reports').select('created_at').eq('status', 'pending').order('created_at', { ascending: true }).limit(1)),
      safe(() => supabase.from('vehicles').select('id', { count: 'exact', head: true }).eq('status', 'pending')),
      MARKETPLACE ? safe(() => adminPendingPhotoSummary()) : Promise.resolve(undefined),
      safe(() => loadDataJobs()),
      safe(() => supabase.rpc('admin_partner_directory')),
    ])
    const reports = !reportsRes || reportsRes.error ? null : reportsRes.count
    const cars = !carsRes || carsRes.error ? null : carsRes.count
    let partners
    if (!partnersRes) partners = { failed: true }
    else if (partnersRes.error) partners = isMissingRpc(partnersRes.error) ? { missing: true } : { failed: true }
    else if (!Array.isArray(partnersRes.data)) partners = { failed: true }
    else partners = { off: partnersRes.data.filter(p => p?.off === true).length }
    setData({
      reports, cars,
      oldestAt: oldestRes?.data?.[0]?.created_at ?? null,
      mkPhotos: mk === undefined ? undefined : mk ? mk.count : null,
      mkOldestAt: mk?.oldestAt ?? null,
      jobs,
      partners,
    })
    countRef.current?.(reports)
  }, [])

  useEffect(() => { load() }, [load])

  const refresh = async () => {
    setRefreshing(true)
    await load()
    setRefreshing(false)
  }

  if (!data) return <View style={s.center}><ActivityIndicator color={colors.primary} /></View>

  const jobsAttention = data.jobs ? data.jobs.filter(j => j.attention === true) : null
  const headline = homeHeadline({
    reports: data.reports, cars: data.cars, mkPhotos: data.mkPhotos,
    jobsAttention: jobsAttention ? jobsAttention.length : null, partnersFailed: !!data.partners.failed,
  })
  const headText = headline.kind === 'error' ? 'Some checks could not be read'
    : headline.kind === 'needs' ? `${headline.count} ${headline.count === 1 ? 'thing needs' : 'things need'} you`
    : 'All clear'
  const wait = waitingText(data.oldestAt)
  const shownJobs = jobsAttention ? jobsAttention.slice(0, MAX_JOB_ROWS) : []
  const moreJobs = jobsAttention ? jobsAttention.length - shownJobs.length : 0

  return (
    <ScrollView
      contentContainerStyle={s.content}
      showsVerticalScrollIndicator={false}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.primary} />}
    >
      <Text style={[s.headline, headline.kind === 'error' && { color: colors.dangerInkOnPage }]} accessibilityRole="header">{headText}</Text>

      {data.reports === null && <NeedRow title="Reports queue could not be checked" danger onPress={onOpenReports} />}
      {data.reports > 0 && (
        <NeedRow title="Reported content" count={data.reports} danger onPress={onOpenReports}
          sub={`${wait ? `Oldest waiting ${wait} · ` : ''}24h SLA`} />
      )}
      {data.cars === null && <NeedRow title="Car listings queue could not be checked" danger onPress={() => onOpenMore('Cars')} />}
      {data.cars > 0 && <NeedRow title="Car listings to approve" count={data.cars} danger onPress={() => onOpenMore('Cars')} />}
      {data.mkPhotos === null && <NeedRow title="Bandabuliya photo queue could not be checked" danger onPress={() => onOpenMore('Bandabuliya')} />}
      {data.mkPhotos > 0 && (
        <NeedRow title="Bandabuliya photos to review" count={data.mkPhotos} danger onPress={() => onOpenMore('Bandabuliya')}
          sub={data.mkOldestAt ? `Oldest waiting ${photoWait(data.mkOldestAt)}` : null} />
      )}
      {data.jobs === null && <NeedRow title="Data jobs could not be read" danger onPress={() => onOpenMore('DataJobs')} />}
      {shownJobs.map(j => <JobRow key={j.key} job={j} onPress={() => onOpenMore('DataJobs')} />)}
      {moreJobs > 0 && <NeedRow title={`and ${moreJobs} more`} onPress={() => onOpenMore('DataJobs')} />}

      <SummaryCard title="Statistics" sub="Users, sign-ups and platforms" onPress={onOpenStats} />
      <SummaryCard
        title="Partners"
        onPress={onOpenPartners}
        tone={data.partners.failed ? 'danger' : undefined}
        sub={data.partners.missing ? 'Partner switches not available yet'
          : data.partners.failed ? 'Partner list could not be read'
          : data.partners.off > 0 ? `${data.partners.off} ${data.partners.off === 1 ? 'partner' : 'partners'} switched off`
          : 'All partners shown'}
      />
    </ScrollView>
  )
}

const s = StyleSheet.create({
  center:    { flex: 1, justifyContent: 'center', alignItems: 'center' },
  content:   { paddingTop: 16, paddingBottom: 24 },
  headline:  { fontSize: 22, lineHeight: 28, fontFamily: 'Inter_700Bold', color: colors.textPrimary, marginBottom: 14 },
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
  card:      { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 64, backgroundColor: colors.card, borderRadius: radii.tile, padding: 16, marginTop: 8, ...elevation.card },
  cardTitle: { fontSize: 16, lineHeight: 22, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
})
