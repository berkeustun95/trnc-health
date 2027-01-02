import { useState, useEffect, useCallback, useRef } from 'react'
import { searchMatch } from '../utils/searchFold'
import { HIDE_KINDS, buildHideReason, parseHide, isHiddenEvent, canHide, canShow, searchOr, splitByDate } from '../utils/adminEventHide'
import {
  View, Text, Image, FlatList, TouchableOpacity, StyleSheet, ActivityIndicator,
  Modal, TextInput, Switch, ScrollView, Alert, Linking, RefreshControl, Keyboard,
} from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import SplashStatusBar from '../components/SplashStatusBar'
import KeyboardAwareForm from '../components/KeyboardAwareForm'
import { Feather, Ionicons } from '@expo/vector-icons'
import { supabase } from '../lib/supabase'
import { placePhotoPath, signedSubmissionUrls } from '../utils/submissionPhotos'
import { signOutThisDevice } from '../utils/signOut'
import { colors, placeColors, shadow, type as typeScale, radii, elevation, press, TAP } from '../constants/theme'
import { t, LANGUAGES, dateLocale } from '../constants/i18n'
import { ADMIN_LANG } from '../constants/adminLang'
import { storageObjectPath } from '../utils/facilityUtils'
import { addBackListener } from '../utils/backHandler'
import { invalidateBlockedTerms, moderationErrorKey } from '../utils/profanity'
import { normalizeForModeration } from '../utils/moderationNormalize'
import GaragesScreen from './GaragesScreen'
import { VEHICLE_BUCKET, REJECT_REASON_KEY, rejectionText, sortedImages } from '../constants/cars'
import { MARKETPLACE, EVENTS_ORGANISER, CHECKIN_DRAW, CHECKIN_QUESTIONS } from '../constants/redesign'
import { loadEateryPartners } from '../utils/loadEateryPartners'
import { EATERY_DAYS, HOURS_DEFAULT, hoursToForm, formToHours, hoursFormValid, hoursFormChanged, formatTimeInput, hoursDayHint, nicosiaDate } from '../constants/eatery'
import { ConfirmDialog } from '../components/ui'
import DataJobsTab, { loadDataJobs } from '../components/AdminDataJobs'
import RentalFirmsTab from '../components/AdminRentalFirms'
import OrdersTab from '../components/admin/OrdersTab'
import ToolTabs from '../components/admin/ToolTabs'
import AdminHome from '../components/admin/AdminHome'
import PreviewsSection from '../components/admin/PreviewsSection'
import { REASON_LABELS, CONTENT_TABLE, AUTHOR_COL, AUTHOR_VIA_RPC, TEXT_COL, EXTRA_COLS, READ_ONLY_REPORT_TYPES } from '../utils/reportContent'
import { sendPushNotification, recordNotification } from '../utils/adminNotify'
import { loadPendingItems, nextReadSeq, countApplier, decideFromReport } from '../utils/adminReports'
import ReportsQueue from '../components/admin/ReportsQueue'
import PartnersTab from '../components/admin/PartnersTab'
import EventsOrganiserSettings from '../components/admin/EventsOrganiserSettings'
import EventsPlaceTools from '../components/admin/EventsPlaceTools'
import WeeklyDraw from '../components/admin/WeeklyDraw'
import HistoryQuestions from '../components/admin/HistoryQuestions'
import OrganiserReviewList from '../components/admin/OrganiserReviewList'
import OrganiserAdminRowActions from '../components/admin/OrganiserAdminRowActions'
import OrganiserRemoveSheet from '../components/admin/OrganiserRemoveSheet'
import OrganiserDeleteSheet from '../components/admin/OrganiserDeleteSheet'
import OrganiserNotice from '../components/admin/OrganiserNotice'
import useOrganiserSheetBack from '../components/admin/useOrganiserSheetBack'
import { eventRowActions, closeAnywayNotice } from '../utils/organiserReviewActions'
import UsersPanel from '../components/admin/UsersPanel'
import GlobalSearch from '../components/admin/GlobalSearch'
import { errorMessage as userErrorMessage, isRoleLocked, LOCK_TEXT } from '../utils/adminUsers'
import AdminTabBar, { useAdminTabBarFootprint } from '../components/admin/AdminTabBar'
import { countAttention, countNoRecord } from '../utils/dataJobs'
import { famagustaDate } from '../utils/famagustaDate'
import { MK_REJECT_REASONS, adminPhotoQueue, adminReviewPhoto, adminListings, adminSetHidden, adminPendingPhotoSummary, photoWait, signedUrls } from '../utils/marketplaceApi'

// Mint a 60s signed URL on tap and open it. Never store the result — signed URLs
// expire. Requires an admin storage.objects SELECT policy on the bucket.
async function openSignedDoc(bucket, storedValue) {
  const path = storageObjectPath(storedValue, bucket)
  if (!path) { Alert.alert('Document unavailable', 'No document on file.'); return }
  const { data, error } = await supabase.storage.from(bucket).createSignedUrl(path, 60)
  if (error || !data?.signedUrl) {
    Alert.alert('Could not open document', 'The document link could not be generated. Please try again.')
    return
  }
  Linking.openURL(data.signedUrl)
}

// A PostgREST UPDATE that RLS filters out matches ZERO ROWS and returns NO ERROR:
// supabase-js `.update()` without `.select()` yields {data: null, error: null}, which is
// indistinguishable from success. That property hid a six-week outage — reviews,
// questions and answers had no permissive UPDATE policy at all, so admin Remove,
// Restore and Ban-and-hide were silent no-ops while the UI reported success and the
// Terms promised removal within 24 hours (fixed by 20260927).
//
// The policy restored the capability. This restores the REPORTING, which is the half
// that would have caught it: `.select('id')` forces the affected rows back, so zero rows
// becomes visible and can be raised. Every admin write whose success matters goes through
// here — a write that silently does nothing is worse than one that fails loudly, because
// the queue gets cleared either way and only one of them tells you.
async function updateOrAlert(table, patch, id, label) {
  const { data, error } = await supabase.from(table).update(patch).eq('id', id).select('id')
  if (error || !data?.length) {
    Alert.alert(
      `${label} failed`,
      error?.message ??
        'The database accepted the request but changed 0 rows — most likely an RLS policy. ' +
        'Nothing was changed and the report has been left open.',
    )
    return false
  }
  return true
}

const FACILITY_TYPES = ['pharmacy', 'clinic', 'hospital', 'dentist']
const TYPE_ICONS = { pharmacy: '💊', clinic: '🩺', hospital: '🏥', dentist: '🦷' }
const ROLES = ['customer', 'admin']
// ─── HomeServices is UNCONDITIONAL, and it was not always ──────────────────
//
// It used to be spread in behind HS_SELF_REGISTRATION, on the reasoning that an approval
// queue is pointless when nobody can submit — hs_insert_self has been WITH CHECK (false)
// since 20261012. True about SELF-registrations, and it missed that the same tab is the
// only surface that can take a PARTNER live.
//
// ⚠ THIS TAB IS THE GO-LIVE PATH FOR A home_services PARTNER, and for a while there was
//   no working one at all. hs_guard_owner_update raises 'no system-context updates
//   allowed' when auth.uid() IS NULL — which is always true in the SQL editor — and it
//   raises BEFORE its own is_admin check, so an admin could not promote a row from SQL
//   either. Approving from HERE works because the request carries a session: auth.uid()
//   is non-null, the guard reaches its is_admin branch, and returns NEW.
//
//   A SECURITY DEFINER RPC does NOT solve the SQL-editor case and was rejected for that
//   reason: DEFINER changes the ROLE a function runs as, it does not populate auth.uid(),
//   which reads request.jwt.claims and is null there whatever wraps the call.
//
// NO FLAG. AdminScreen is already reachable only by role='admin' (App.js selects it
// role-first), and there is no state in which an admin should be unable to approve a
// partner — so a scalar that must always be true is one more thing to baseline, keep in
// step and eventually get wrong. Every other entry in this array is listed plainly; this
// one now is too.
//
// Turning a partner OFF still needs no SQL at all: MODULE_FLAGS.homeServices over OTA.
const TABS = ['Dashboard', 'Reports', 'Changes', 'Claims', 'Providers', 'Credentials', 'Facilities', 'Duty', 'Users', 'Broadcast', 'Events', 'Properties', 'Agents',
  'HomeServices',
  'Transport', 'Insurance', 'Grooming', 'Garages', 'Featured', 'BusRoutes', 'Places', 'PlaceClaims', 'JobPostings', 'Cars', 'Rental', ...(MARKETPLACE ? ['Bandabuliya'] : []), 'RestaurantPins', 'RestaurantHours', 'Orders', ...(CHECKIN_DRAW ? ['WeeklyDraw'] : []), ...(CHECKIN_QUESTIONS ? ['HistoryQuestions'] : []), 'DataJobs', 'Moderation']

function newUuid() {
  try {
    const Crypto = require('expo-crypto')
    if (typeof Crypto?.randomUUID === 'function') return Crypto.randomUUID().toLowerCase()
  } catch { /* fall through */ }
  const h = '0123456789abcdef'
  let s = ''
  for (let i = 0; i < 36; i++) {
    if (i === 8 || i === 13 || i === 18 || i === 23) s += '-'
    else if (i === 14) s += '4'
    else if (i === 19) s += h[8 + Math.floor(Math.random() * 4)]
    else s += h[Math.floor(Math.random() * 16)]
  }
  return s
}

// Test sends default ON everywhere except the production channel.
function defaultTestSend() {
  try {
    const Updates = require('expo-updates')
    return Updates.channel !== 'production'
  } catch { return true }
}

// The many-recipient sends run server-side (admin-push). Returns { data } on a 200,
// { code } with the server's error code otherwise; never throws, never swallows.
async function invokeAdminPush(payload) {
  try {
    const { data, error } = await supabase.functions.invoke('admin-push', { body: payload })
    if (!error) return data?.ok === false ? { code: data.error || 'server_error' } : { data }
    if (error.name === 'FunctionsHttpError') {
      try { return { code: (await error.context.json())?.error || 'server_error' } } catch { return { code: 'server_error' } }
    }
    return { code: 'network' }
  } catch { return { code: 'network' } }
}

// { text, ok }: ok is true only for outcome 'sent' (test mode included).
function pushResultLine(data, lang) {
  if (data.outcome === 'duplicate') return { text: t('adminPushDuplicate', lang), ok: false }
  if (data.outcome === 'no_recipients') return { text: t('adminPushNoRecipients', lang), ok: false }
  let line = t('adminPushResult', lang).replace('{recipients}', data.recipients ?? 0).replace('{pushed}', data.pushed ?? 0)
  if (data.outcome === 'partial') line += ' · ' + t('adminPushPartial', lang)
  if (data.test) line += ' · ' + t('adminPushTestUsed', lang)
  return { text: line, ok: data.outcome === 'sent' }
}

function TestSendSwitch({ value, onChange, lang, disabled }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 48, marginBottom: 16 }}>
      <View style={{ flex: 1, marginRight: 12 }}>
        <Text style={[typeScale.rowTitle, { color: colors.textPrimary }]}>{t('adminPushTestSwitch', lang)}</Text>
        <Text style={value
          ? [typeScale.small, { color: colors.textSecondary, marginTop: 2 }]
          : [typeScale.small, { color: colors.dangerInk, fontFamily: 'Inter_600SemiBold', marginTop: 2 }]}>
          {t(value ? 'adminPushTestOnHint' : 'adminPushTestOffHint', lang)}
        </Text>
      </View>
      <Switch
        value={value}
        onValueChange={onChange}
        disabled={disabled}
        trackColor={{ false: colors.fieldBorder, true: colors.primary }}
        thumbColor={colors.card}
        accessibilityRole="switch"
        accessibilityLabel={t('adminPushTestSwitch', lang)}
      />
    </View>
  )
}

// ─── Shared ────────────────────────────────────────────────────────────────

function Field({ label, children }) {
  return (
    <View style={s.fieldGroup}>
      <Text style={s.fieldLabel}>{label}</Text>
      {children}
    </View>
  )
}

function StatCard({ label, value, color }) {
  return (
    <View style={s.statCard}>
      <Text style={[s.statValue, color && { color }]}>{value ?? '—'}</Text>
      <Text style={s.statLabel}>{label}</Text>
    </View>
  )
}

function SectionEmpty({ text }) {
  return <Text style={s.empty}>{text}</Text>
}

function RejectModal({ visible, entityName, onConfirm, onCancel }) {
  const [reason, setReason] = useState('')
  function handleConfirm() { onConfirm(reason.trim()); setReason('') }
  function handleCancel()  { onCancel(); setReason('') }
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={handleCancel}>
      <TouchableOpacity style={s.rejectOverlay} activeOpacity={1} onPress={handleCancel}>
        <TouchableOpacity style={s.rejectSheet} activeOpacity={1}>
          <Text style={s.rejectTitle}>Reject{entityName ? ` "${entityName}"` : ''}?</Text>
          <Text style={s.rejectSub}>Add a reason so the provider knows what to fix.</Text>
          <TextInput
            style={s.rejectInput}
            value={reason}
            onChangeText={setReason}
            placeholder="e.g. Could not verify registration number"
            placeholderTextColor={colors.textSecondary}
            multiline
            maxLength={300}
            textAlignVertical="top"
          />
          <View style={s.rejectBtnRow}>
            <TouchableOpacity style={s.rejectCancelBtn} onPress={handleCancel}>
              <Text style={s.rejectCancelText}>Cancel</Text>
            </TouchableOpacity>
            <TouchableOpacity style={s.rejectConfirmBtn} onPress={handleConfirm}>
              <Text style={s.rejectConfirmText}>Reject</Text>
            </TouchableOpacity>
          </View>
        </TouchableOpacity>
      </TouchableOpacity>
    </Modal>
  )
}

// Admin-only. Payment wording is fine HERE (internal panel) but must never
// appear in a consumer screen — see 20260722_job_postings_business_paid_tier.sql.
function ActivateJobModal({ visible, jobTitle, isRenew, onConfirm, onCancel }) {
  const [ref, setRef] = useState('')
  function handleConfirm() { onConfirm(ref.trim()); setRef('') }
  function handleCancel()  { onCancel(); setRef('') }
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={handleCancel}>
      <TouchableOpacity style={s.rejectOverlay} activeOpacity={1} onPress={handleCancel}>
        <TouchableOpacity style={s.rejectSheet} activeOpacity={1}>
          <Text style={s.rejectTitle}>{isRenew ? 'Renew' : 'Activate'}{jobTitle ? ` "${jobTitle}"` : ''}?</Text>
          <Text style={s.rejectSub}>
            Confirm the bank transfer has landed. This publishes the listing for 30 days.
          </Text>
          <TextInput
            style={[s.rejectInput, { minHeight: 40 }]}
            value={ref}
            onChangeText={setRef}
            placeholder="Bank reference (optional)"
            placeholderTextColor={colors.textSecondary}
            maxLength={120}
          />
          <View style={s.rejectBtnRow}>
            <TouchableOpacity style={s.rejectCancelBtn} onPress={handleCancel}>
              <Text style={s.rejectCancelText}>Cancel</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[s.rejectConfirmBtn, { backgroundColor: colors.primary }]} onPress={handleConfirm}>
              <Text style={s.rejectConfirmText}>{isRenew ? 'Renew' : 'Activate'}</Text>
            </TouchableOpacity>
          </View>
        </TouchableOpacity>
      </TouchableOpacity>
    </Modal>
  )
}

// Featured activation — admin picks how long to pin the listing. NO price shown
// (payment is arranged off-app; consumer/owner screens never see money either).
function FeatureFacilityModal({ visible, facilityName, isExtend, onConfirm, onCancel }) {
  const [days, setDays] = useState(30)
  const OPTIONS = [30, 90, 180, 365]
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <TouchableOpacity style={s.rejectOverlay} activeOpacity={1} onPress={onCancel}>
        <TouchableOpacity style={s.rejectSheet} activeOpacity={1}>
          <Text style={s.rejectTitle}>{isExtend ? 'Extend featured' : 'Feature'}{facilityName ? ` "${facilityName}"` : ''}?</Text>
          <Text style={s.rejectSub}>Pins this listing to the top of its directory for the selected period.</Text>
          <Text style={[s.rejectSub, { marginTop: 12, marginBottom: 8, fontFamily: 'Inter_700Bold', color: colors.textPrimary }]}>
            Duration
          </Text>
          <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap', marginBottom: 20 }}>
            {OPTIONS.map(d => (
              <TouchableOpacity
                key={d}
                onPress={() => setDays(d)}
                style={[s.chip, days === d && s.chipActive, { paddingHorizontal: 16, paddingVertical: 9 }]}
              >
                <Text style={[s.chipText, days === d && s.chipTextActive]}>
                  {d === 365 ? '1 year' : `${d} days`}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
          <View style={s.rejectBtnRow}>
            <TouchableOpacity style={s.rejectCancelBtn} onPress={onCancel}>
              <Text style={s.rejectCancelText}>Cancel</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[s.rejectConfirmBtn, { backgroundColor: colors.primary }]} onPress={() => onConfirm(days)}>
              <Text style={s.rejectConfirmText}>{isExtend ? 'Extend' : 'Feature'}</Text>
            </TouchableOpacity>
          </View>
        </TouchableOpacity>
      </TouchableOpacity>
    </Modal>
  )
}

function SubscribeModal({ visible, agentName, isExtend, onConfirm, onCancel }) {
  const [days, setDays] = useState(30)
  const OPTIONS = [30, 90, 180, 365]
  function handleConfirm() { onConfirm(days) }
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <TouchableOpacity style={s.rejectOverlay} activeOpacity={1} onPress={onCancel}>
        <TouchableOpacity style={s.rejectSheet} activeOpacity={1}>
          <Text style={s.rejectTitle}>{isExtend ? 'Extend Subscription' : 'Approve & Subscribe'}</Text>
          <Text style={s.rejectSub}>{agentName ? `Agent: ${agentName}` : ''}</Text>
          <Text style={[s.rejectSub, { marginTop: 12, marginBottom: 8, fontFamily: 'Inter_700Bold', color: colors.textPrimary }]}>
            Subscription duration
          </Text>
          <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap', marginBottom: 20 }}>
            {OPTIONS.map(d => (
              <TouchableOpacity
                key={d}
                onPress={() => setDays(d)}
                style={[
                  s.chip,
                  days === d && s.chipActive,
                  { paddingHorizontal: 16, paddingVertical: 9 },
                ]}
              >
                <Text style={[s.chipText, days === d && s.chipTextActive]}>
                  {d === 365 ? '1 year' : `${d} days`}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
          <View style={s.rejectBtnRow}>
            <TouchableOpacity style={s.rejectCancelBtn} onPress={onCancel}>
              <Text style={s.rejectCancelText}>Cancel</Text>
            </TouchableOpacity>
            <TouchableOpacity style={s.rejectConfirmBtn} onPress={handleConfirm}>
              <Text style={s.rejectConfirmText}>{isExtend ? 'Extend' : 'Approve'}</Text>
            </TouchableOpacity>
          </View>
        </TouchableOpacity>
      </TouchableOpacity>
    </Modal>
  )
}

function fmtExpiry(expiresAt) {
  if (!expiresAt) return { label: 'No subscription', color: colors.danger }
  const exp = new Date(expiresAt)
  const now = new Date()
  const dateStr = exp.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
  if (exp < now) return { label: `Expired ${dateStr}`, color: colors.danger }
  const daysLeft = Math.ceil((exp - now) / (1000 * 60 * 60 * 24))
  if (daysLeft <= 7) return { label: `Expires ${dateStr} (${daysLeft}d)`, color: colors.accent }
  return { label: `Active until ${dateStr}`, color: colors.success }
}

// ─── Partner-feed health ────────────────────────────────────────────────────
//
// THE ONLY ALARM THE NOVEST SYNC HAS, and it is deliberately the cheapest one that works.
//
// The failure that matters is not "the sync errored" — that leaves a 500 in the Edge
// Function logs and is easy to see. It is "THE CRON NEVER FIRED", which leaves nothing at
// all, and nothing is also what success looks like from the outside. net.http_post is
// fire-and-forget, so cron.job_run_details reports 'succeeded' for a queued request that
// never reached anything; it is the most misleading signal available and must not be read
// as health.
//
// last_seen_at is stamped on EVERY novest row on EVERY run, as the last write the sync
// makes. So one symptom — a stale maximum — covers every failure mode there is: cron
// disabled, URL wrong, key rotated, function crashed, their site down, mass-delist guard
// aborted. That is why it is the alarm and the 500 is not.
//
// 36h, against a twice-daily schedule: more than a full cycle of margin, so a single
// missed run does not raise it. A banner that cries wolf is a banner nobody reads.
const NOVEST_STALE_HOURS = 36

function FeedHealthBanner({ lastSeenAt }) {
  // Never synced at all => the module is not set up yet, which is not a failure.
  // Rows are never deleted (missing from the feed means status='delisted'), so the only
  // way to have zero rows is to have never run the import.
  if (!lastSeenAt) return null

  const hours = (Date.now() - new Date(lastSeenAt).getTime()) / 36e5
  if (hours < NOVEST_STALE_HOURS) return null

  const age = hours < 48 ? `${Math.floor(hours)} hours` : `${Math.floor(hours / 24)} days`
  return (
    <View style={s.feedAlarmBox}>
      <Ionicons name="warning" size={20} color={colors.danger} />
      <View style={{ flex: 1 }}>
        <Text style={s.feedAlarmTitle}>Novest sync is stale</Text>
        <Text style={s.feedAlarmBody}>
          Last successful run was {age} ago. Prices and availability shown to users may be
          out of date. Check the sync-novest cron and Edge Function logs.
        </Text>
      </View>
    </View>
  )
}

// ─── User counts (the admin home) ───────────────────────────────────────────
// Numbers come from admin_user_counts() (20261161): the client cannot read auth.users.

// Berke's own test accounts, all signed-up. A conservative estimate, taken off the totals only.
// Which platform each is on is unknown, so they come off Unknown for the three to add up to accounts.
// 11 since 2026-11-11: the second QA account (two-account tests) joined the 10.
const TEST_ACCOUNTS = 11

const formatCount = n => n.toLocaleString('en-US')

function DailyBars({ daily }) {
  const [selected, setSelected] = useState(null)
  const peak = Math.max(...daily.map(d => d.n))
  const shortDay = iso => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
  const picked = selected && daily.find(d => d.day === selected)

  return (
    <View style={s.trendCard}>
      <View style={s.trendHead}>
        <Text style={s.trendTitle}>Daily new users <Text style={s.statLabel}>· 30 days</Text></Text>
        <Text style={s.statLabel}>{picked ? `${shortDay(picked.day)}: ${picked.n}` : `peak ${peak}`}</Text>
      </View>
      <View style={s.trendBars}>
        {daily.map(d => (
          <TouchableOpacity
            key={d.day}
            style={s.trendSlot}
            activeOpacity={0.7}
            onPress={() => setSelected(selected === d.day ? null : d.day)}
            accessibilityLabel={`${shortDay(d.day)}: ${d.n}`}
          >
            <View style={[
              s.trendBar,
              { height: peak > 0 ? `${(d.n / peak) * 100}%` : 0 },
              selected === d.day && { backgroundColor: colors.primaryDark },
            ]} />
          </TouchableOpacity>
        ))}
      </View>
      <View style={s.trendAxis}>
        <Text style={s.statLabel}>{shortDay(daily[0].day)}</Text>
        <Text style={s.statLabel}>{shortDay(daily[daily.length - 1].day)}</Text>
      </View>
    </View>
  )
}

function UserCounts({ lang, onOpenTools, onOpenReports, onOpenCars, onOpenMarketplace, onOpenDataJobs }) {
  const [counts, setCounts] = useState(null)
  const [pendingReports, setPendingReports] = useState(0)
  const [pendingCars, setPendingCars] = useState(0)
  const [pendingMkPhotos, setPendingMkPhotos] = useState(0)
  const [mkOldestAt, setMkOldestAt] = useState(null)
  const [novestLastSeen, setNovestLastSeen] = useState(null)
  // undefined = loading, null = could not be read, { attention, noRecord } counts.
  const [jobsAttention, setJobsAttention] = useState(undefined)
  const [failed, setFailed] = useState(false)
  const [refreshing, setRefreshing] = useState(false)

  const load = useCallback(async () => {
    const [{ data, error }, { count, error: reportsError }, { data: novestSeen }, { count: carsCount, error: carsError }, jobs] = await Promise.all([
      supabase.rpc('admin_user_counts'),
      supabase.from('content_reports').select('*', { count: 'exact', head: true }).eq('status', 'pending'),
      supabase.from('properties').select('last_seen_at')
        .eq('source', 'novest').order('last_seen_at', { ascending: false }).limit(1),
      supabase.from('vehicles').select('id', { count: 'exact', head: true }).eq('status', 'pending'),
      loadDataJobs(),
    ])
    setPendingCars(carsError ? null : carsCount)
    if (MARKETPLACE) {
      const mk = await adminPendingPhotoSummary()
      setPendingMkPhotos(mk ? mk.count : null)
      setMkOldestAt(mk?.oldestAt ?? null)
    }
    setJobsAttention(jobs ? { attention: countAttention(jobs), noRecord: countNoRecord(jobs) } : null)
    setNovestLastSeen(novestSeen?.[0]?.last_seen_at ?? null)
    setFailed(!!error)
    if (!error) setCounts(data)
    setPendingReports(reportsError ? null : count)
  }, [])

  useEffect(() => { load() }, [load])

  const refresh = async () => {
    setRefreshing(true)
    await load()
    setRefreshing(false)
  }

  const toolsLink = (
    <TouchableOpacity style={s.toolsLink} onPress={onOpenTools} activeOpacity={0.7}>
      <Text style={s.toolsLinkText}>All admin tools</Text>
      <Ionicons name="chevron-forward" size={14} color={colors.primary} />
    </TouchableOpacity>
  )

  // null = the queue could not be read. That shows too: a silent zero would hide the 24h SLA.
  const reportsRow = pendingReports !== 0 && (
    <TouchableOpacity style={s.urgencyCard} onPress={onOpenReports} activeOpacity={0.75}>
      <View style={[s.urgencyDot, { backgroundColor: colors.danger }]} />
      <Text style={s.urgencyLabel}>{pendingReports === null ? 'Reports queue could not be checked' : 'Reported content — 24h SLA'}</Text>
      {pendingReports !== null && (
        <View style={[s.urgencyBadge, { backgroundColor: colors.danger }]}>
          <Text style={s.urgencyCount}>{pendingReports}</Text>
        </View>
      )}
      <Ionicons name="chevron-forward" size={16} color={colors.textSecondary} />
    </TouchableOpacity>
  )

  // Pending car listings (Araçlar): the same red row, the same null = could-not-check rule.
  const carsRow = pendingCars !== 0 && (
    <TouchableOpacity style={s.urgencyCard} onPress={onOpenCars} activeOpacity={0.75}>
      <View style={[s.urgencyDot, { backgroundColor: colors.danger }]} />
      <Text style={s.urgencyLabel}>{pendingCars === null ? 'Car listings queue could not be checked' : 'Car listings to approve'}</Text>
      {pendingCars !== null && (
        <View style={[s.urgencyBadge, { backgroundColor: colors.danger }]}>
          <Text style={s.urgencyCount}>{pendingCars}</Text>
        </View>
      )}
      <Ionicons name="chevron-forward" size={16} color={colors.textSecondary} />
    </TouchableOpacity>
  )

  // Bandabuliya photos waiting for review (only where the module is reachable). Same null rule.
  const mkRow = MARKETPLACE && pendingMkPhotos !== 0 && (
    <TouchableOpacity style={s.urgencyCard} onPress={onOpenMarketplace} activeOpacity={0.75}>
      <View style={[s.urgencyDot, { backgroundColor: colors.danger }]} />
      <View style={{ flex: 1 }}>
        <Text style={s.urgencyLabel}>{pendingMkPhotos === null ? 'Bandabuliya photo queue could not be checked' : 'Bandabuliya photos to review'}</Text>
        {pendingMkPhotos !== null && mkOldestAt ? <Text style={s.cardSub}>Oldest waiting {photoWait(mkOldestAt)}</Text> : null}
      </View>
      {pendingMkPhotos !== null && (
        <View style={[s.urgencyBadge, { backgroundColor: colors.danger }]}>
          <Text style={s.urgencyCount}>{pendingMkPhotos}</Text>
        </View>
      )}
      <Ionicons name="chevron-forward" size={16} color={colors.textSecondary} />
    </TouchableOpacity>
  )

  // Data jobs: always shown once read. null = could not be read; that shows too, a silent zero would hide a red job.
  const jobsAttn = jobsAttention?.attention ?? 0
  const jobsNoRec = jobsAttention?.noRecord ?? 0
  const jobsLabel = jobsAttention === null ? t('adminJobsUnread', lang) : jobsAttn > 0 ? t('adminJobsAttention', lang) : jobsNoRec > 0 ? t('adminJobsNoRecordCount', lang).replace('{count}', String(jobsNoRec)) : t('adminJobsAllClear', lang)
  const jobsRow = jobsAttention !== undefined && (
    <TouchableOpacity style={s.urgencyCard} onPress={onOpenDataJobs} activeOpacity={0.75} accessibilityRole="button" accessibilityLabel={jobsLabel + (jobsAttn > 0 ? `, ${jobsAttn}` : '')}>
      <View style={[s.urgencyDot, { backgroundColor: jobsAttention === null || jobsAttn > 0 ? colors.danger : jobsNoRec > 0 ? colors.textSecondary : colors.success }]} />
      <Text style={s.urgencyLabel}>
        {jobsLabel}
      </Text>
      {jobsAttn > 0 && (
        <View style={[s.urgencyBadge, { backgroundColor: colors.danger }]}>
          <Text style={s.urgencyCount}>{jobsAttn}</Text>
        </View>
      )}
      <Ionicons name="chevron-forward" size={16} color={colors.textSecondary} />
    </TouchableOpacity>
  )

  if (!counts) {
    if (!failed) return <View style={s.center}><ActivityIndicator color={colors.primary} /></View>
    return (
      <ScrollView contentContainerStyle={s.tabContent} showsVerticalScrollIndicator={false}>
        {reportsRow}
        {carsRow}
        {mkRow}
        {jobsRow}
        <FeedHealthBanner lastSeenAt={novestLastSeen} />
        <View style={s.allClearBox}>
          <Text style={s.allClearText}>User counts could not be loaded.</Text>
          <TouchableOpacity onPress={refresh} activeOpacity={0.7}>
            <Text style={s.toolsLinkText}>Try again</Text>
          </TouchableOpacity>
        </View>
        {toolsLink}
      </ScrollView>
    )
  }

  return (
    <ScrollView
      contentContainerStyle={s.tabContent}
      showsVerticalScrollIndicator={false}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.primary} />}
    >
      {reportsRow}
      {carsRow}
      {mkRow}
      {jobsRow}
      <FeedHealthBanner lastSeenAt={novestLastSeen} />
      <View style={s.totalCard}>
        <Text style={s.totalValue}>{formatCount(counts.total - TEST_ACCOUNTS)}</Text>
        <Text style={s.statLabel}>Total users (test accounts excluded)</Text>
      </View>

      <View style={s.newRow}>
        {[['Today', counts.new_today], ['This week', counts.new_week], ['This month', counts.new_month]].map(([label, value]) => (
          <View key={label} style={s.newCard}>
            <Text style={s.newValue}>{formatCount(value)}</Text>
            <Text style={s.statLabel}>{label}</Text>
          </View>
        ))}
      </View>

      <DailyBars daily={counts.daily} />

      <Text style={[s.sectionTitle, { marginTop: 20 }]}>Accounts vs guests</Text>
      <View style={s.statsGrid}>
        <StatCard label="Signed-up accounts" value={formatCount(counts.accounts - TEST_ACCOUNTS)} />
        <StatCard label="Guests" value={formatCount(counts.guests)} />
      </View>

      <Text style={[s.sectionTitle, { marginTop: 20 }]}>Platform · signed-up accounts</Text>
      <View style={[s.newRow, { marginBottom: 0 }]}>
        {[['iPhone', counts.platform_ios], ['Android', counts.platform_android], ['Unknown', counts.platform_unknown - TEST_ACCOUNTS]].map(([label, value]) => (
          <View key={label} style={s.newCard}>
            <Text style={s.newValue}>{formatCount(value)}</Text>
            <Text style={s.statLabel}>{label}</Text>
          </View>
        ))}
      </View>

      {toolsLink}
    </ScrollView>
  )
}

// ─── Dashboard Tab ──────────────────────────────────────────────────────────

function DashboardTab({ onNavigate }) {
  const [stats, setStats] = useState(null)

  useEffect(() => {
    async function load() {
      const [
        { count: facilities },
        { count: users },
        { count: pendingClaims },
        { count: pendingChanges },
        { count: pendingProviders },
        { count: pendingCredentials },
        { count: pendingDocs },
        { count: pendingEvents },
        { count: pendingProperties },
        { count: pendingAgents },
        { count: pendingHomeServices },
        { count: pendingTransport },
        { count: pendingInsurance },
        { count: pendingGrooming },
        { count: pendingPlacesCount },
        { count: pendingJobPostings },
        { count: pendingCars },
        { count: pendingReports },
        { count: esimTotal },
        { count: esimTourist },
        { count: esimStudent },
        { data: novestSeen },
      ] = await Promise.all([
        supabase.from('facilities').select('*', { count: 'exact', head: true }),
        supabase.from('profiles').select('*', { count: 'exact', head: true }),
        supabase.from('claim_requests').select('*', { count: 'exact', head: true }).eq('status', 'pending'),
        supabase.from('facility_change_requests').select('*', { count: 'exact', head: true }).eq('status', 'pending'),
        supabase.from('facilities').select('*', { count: 'exact', head: true }).eq('status', 'pending').neq('type', 'grooming'),
        supabase.from('provider_credentials').select('*', { count: 'exact', head: true }).eq('status', 'pending'),
        supabase.from('provider_documents').select('*', { count: 'exact', head: true }).eq('status', 'pending'),
        supabase.from('events').select('id', { count: 'exact', head: true }).eq('status', 'pending'),
        supabase.from('properties').select('*', { count: 'exact', head: true }).eq('status', 'pending'),
        supabase.from('estate_agents').select('*', { count: 'exact', head: true }).eq('status', 'pending'),
        supabase.from('home_services').select('*', { count: 'exact', head: true }).eq('status', 'pending'),
        supabase.from('transport_providers').select('*', { count: 'exact', head: true }).eq('status', 'pending'),
        supabase.from('insurance_companies').select('*', { count: 'exact', head: true }).eq('status', 'pending'),
        supabase.from('facilities').select('*', { count: 'exact', head: true }).eq('status', 'pending').eq('type', 'grooming'),
        supabase.from('places').select('*', { count: 'exact', head: true }).eq('status', 'pending'),
        supabase.from('job_postings').select('*', { count: 'exact', head: true }).eq('status', 'pending'),
        // select('id'), never '*': vehicles has a column grant without owner_id, and '*' would 42501.
        supabase.from('vehicles').select('id', { count: 'exact', head: true }).eq('status', 'pending'),
        supabase.from('content_reports').select('*', { count: 'exact', head: true }).eq('status', 'pending'),
        supabase.from('esim_waitlist').select('*', { count: 'exact', head: true }),
        supabase.from('esim_waitlist').select('*', { count: 'exact', head: true }).eq('audience', 'tourist'),
        supabase.from('esim_waitlist').select('*', { count: 'exact', head: true }).eq('audience', 'student'),
        // PostgREST exposes no max(), so: newest first, take one. head:false and a single
        // column keeps it to one small row.
        supabase.from('properties').select('last_seen_at')
          .eq('source', 'novest').order('last_seen_at', { ascending: false }).limit(1),
      ])
      const pendingPlaces = pendingPlacesCount ?? 0
      // Rental (20261256/57): firms near the end of their free period, and monthly messages not yet sent. A failed call (the
      // migration may not be applied) counts as nothing rather than breaking the dashboard.
      const [bill, mon] = await Promise.allSettled([supabase.rpc('admin_rental_billing'), supabase.rpc('admin_rental_monthly')])
      const billFirms = bill.status === 'fulfilled' ? bill.value?.data?.firms : null
      const monMonths = mon.status === 'fulfilled' ? mon.value?.data?.months : null
      const rentalWarn = Array.isArray(billFirms) ? billFirms.filter(f => f.warn === true).length : 0
      const rentalUnsent = Array.isArray(monMonths) ? monMonths.reduce((a, m) => a + (Number(m.unsent) || 0), 0) : 0
      const mk = MARKETPLACE ? await adminPendingPhotoSummary() : { count: 0, oldestAt: null }
      const pendingMkPhotos = mk ? mk.count : null
      setStats({ rentalWarn, rentalUnsent, pendingMkPhotos, mkOldestAt: mk?.oldestAt ?? null, novestLastSeen: novestSeen?.[0]?.last_seen_at ?? null, facilities, users, pendingClaims, pendingChanges, pendingProviders, pendingCredentials, pendingDocs, pendingEvents, pendingProperties, pendingAgents, pendingHomeServices, pendingTransport, pendingInsurance, pendingGrooming, pendingPlaces, pendingJobPostings, pendingCars, pendingReports, esimTotal, esimTourist, esimStudent })
    }
    load()
  }, [])

  if (!stats) return <View style={s.center}><ActivityIndicator color={colors.primary} /></View>

  const urgencies = [
    (stats.pendingReports ?? 0) > 0 && { label: 'Reported content — 24h SLA', count: stats.pendingReports, tab: 'Reports', color: colors.danger },
    stats.pendingChanges     > 0 && { label: 'Profile change requests',     count: stats.pendingChanges,     tab: 'Changes',     color: colors.accent },
    stats.pendingClaims      > 0 && { label: 'Pending facility claims',      count: stats.pendingClaims,      tab: 'Claims',      color: colors.danger },
    stats.pendingProviders   > 0 && { label: 'Providers awaiting approval',  count: stats.pendingProviders,   tab: 'Providers',   color: colors.danger },
    stats.pendingCredentials > 0 && { label: 'Credentials awaiting review',  count: stats.pendingCredentials, tab: 'Credentials', color: '#7C3AED' },
    (stats.pendingDocs ?? 0) > 0 && { label: 'ID documents to verify',       count: stats.pendingDocs,        tab: 'Claims',      color: colors.accent },
    (stats.pendingEvents ?? 0)   > 0 && { label: 'Events awaiting approval',      count: stats.pendingEvents,          tab: 'Events',      color: colors.primary },
    (stats.pendingProperties ?? 0) > 0 && { label: 'Property listings to review', count: stats.pendingProperties,      tab: 'Properties',  color: colors.primary },
    (stats.pendingAgents ?? 0)      > 0 && { label: 'Agent applications pending',       count: stats.pendingAgents,         tab: 'Agents',       color: '#7C3AED' },
    // Ungated with the tab. While the tab was hidden this row had to be suppressed or the
    // dashboard advertised a queue pointing nowhere; now it points at the tab that
    // actions it. A pending count here no longer means a self-registration waiting — it
    // means a PARTNER row seeded and not yet taken live, which is exactly the thing worth
    // surfacing on the dashboard.
    (stats.pendingHomeServices ?? 0) > 0 && { label: 'Home service providers pending',  count: stats.pendingHomeServices,   tab: 'HomeServices', color: colors.primary },
    (stats.pendingTransport ?? 0)    > 0 && { label: 'Transport providers pending',      count: stats.pendingTransport,       tab: 'Transport',    color: colors.primary },
    (stats.pendingInsurance ?? 0)    > 0 && { label: 'Insurance companies pending',      count: stats.pendingInsurance,       tab: 'Insurance',    color: colors.primary },
    (stats.pendingGrooming ?? 0)     > 0 && { label: 'Grooming providers pending',       count: stats.pendingGrooming,        tab: 'Grooming',     color: colors.primary },
    (stats.pendingPlaces ?? 0)       > 0 && { label: 'Places to review',                count: stats.pendingPlaces,          tab: 'Places',       color: placeColors.beach.text },
    (stats.pendingJobPostings ?? 0)  > 0 && { label: 'Job postings awaiting approval',  count: stats.pendingJobPostings,     tab: 'JobPostings',  color: colors.primary },
    (stats.pendingCars ?? 0)         > 0 && { label: 'Car listings to approve',          count: stats.pendingCars,            tab: 'Cars',         color: colors.danger },
    (stats.rentalWarn ?? 0) + (stats.rentalUnsent ?? 0) > 0 && { label: 'Rental firms', sub: [stats.rentalWarn > 0 && `${stats.rentalWarn} near the end of the free period`, stats.rentalUnsent > 0 && `${stats.rentalUnsent} monthly message(s) not sent`].filter(Boolean).join(' · '), count: stats.rentalWarn + stats.rentalUnsent, tab: 'Rental', color: colors.danger },
    stats.pendingMkPhotos !== 0 && stats.pendingMkPhotos !== undefined && { label: stats.pendingMkPhotos === null ? 'Bandabuliya photo queue could not be checked' : 'Bandabuliya photos to review', sub: stats.pendingMkPhotos !== null && stats.mkOldestAt ? `Oldest waiting ${photoWait(stats.mkOldestAt)}` : null, count: stats.pendingMkPhotos ?? '?', tab: 'Bandabuliya', color: colors.danger },
  ].filter(Boolean)

  return (
    <ScrollView contentContainerStyle={s.tabContent} showsVerticalScrollIndicator={false}>
      <FeedHealthBanner lastSeenAt={stats.novestLastSeen} />
      <View style={s.statsGrid}>
        <StatCard label="Facilities" value={stats.facilities} />
        {/* profiles has one row per auth user (handle_new_user), so this matches the admin home's total. */}
        <StatCard label="Users" value={stats.users == null ? null : formatCount(stats.users - TEST_ACCOUNTS)} />
      </View>

      <Text style={[s.sectionTitle, { marginTop: 24 }]}>eSIM waitlist</Text>
      <View style={s.statsGrid}>
        <StatCard label="Total" value={stats.esimTotal ?? 0} color={(stats.esimTotal ?? 0) > 0 ? colors.primary : undefined} />
        <StatCard label="Tourist" value={stats.esimTourist ?? 0} />
        <StatCard label="Student" value={stats.esimStudent ?? 0} />
      </View>

      {urgencies.length > 0 && (
        <>
          <Text style={[s.sectionTitle, { marginTop: 24 }]}>Needs attention</Text>
          {urgencies.map(u => (
            <TouchableOpacity key={u.tab} style={s.urgencyCard} onPress={() => onNavigate(u.tab)} activeOpacity={0.75}>
              <View style={[s.urgencyDot, { backgroundColor: u.color }]} />
              <View style={{ flex: 1 }}>
                <Text style={s.urgencyLabel}>{u.label}</Text>
                {u.sub ? <Text style={s.cardSub}>{u.sub}</Text> : null}
              </View>
              <View style={[s.urgencyBadge, { backgroundColor: u.color }]}>
                <Text style={s.urgencyCount}>{u.count}</Text>
              </View>
              <Ionicons name="chevron-forward" size={16} color={colors.textSecondary} />
            </TouchableOpacity>
          ))}
        </>
      )}

      {urgencies.length === 0 && (
        <View style={s.allClearBox}>
          <Ionicons name="checkmark-circle" size={32} color={colors.success} />
          <Text style={s.allClearText}>All clear — nothing needs attention.</Text>
        </View>
      )}
    </ScrollView>
  )
}

// ─── Reports Tab (UGC moderation — App Store Guideline 1.2) ─────────────────
// Reports are grouped by the content they point at, so N reports on one review
// are one triage decision, not N. Oldest first: the queue is SLA-bound (we
// publish a 24h removal commitment in the Terms).

// PlacesTab reviews THREE sources (beaches/landmarks frozen + the new places table). The
// WRITE path (approve/reject/delete) MUST switch on _type to the right table — a `place`
// row must never be written under a beaches column name. (Read-side normalization maps
// places INTO the beaches shape for render; this keeps the write side explicitly typed.)
const PLACE_TABLE = { beach: 'beaches', landmark: 'landmarks', place: 'places' }

// One name extractor for all three sources: places.name is plain text, beaches/landmarks
// name is jsonb. Used for the card title, the sort, AND RejectModal's entityName (which
// otherwise renders "[object Object]" for the jsonb rows).
const placeAdminName = (item) => {
  const n = item?.name
  if (!n) return ''
  if (typeof n !== 'object') return String(n)
  const r = n.en ?? n.tr ?? Object.values(n)[0]
  return typeof r === 'object' ? (r.en ?? r.tr ?? '') : String(r ?? '')
}

function timeAgo(iso) {
  const mins = Math.floor((Date.now() - new Date(iso).getTime()) / 60000)
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  return `${Math.floor(hrs / 24)}d ago`
}

function ReportsTab({ session }) {
  const [groups, setGroups] = useState(null)
  const [busy, setBusy]     = useState(null)
  const [banTarget, setBanTarget]       = useState(null)
  const [banChoice, setBanChoice]       = useState(false)
  const [banPermanent, setBanPermanent] = useState(false)
  const banSent = useRef(false)
  const banPicked = useRef(false)
  const [permTarget, setPermTarget] = useState(null)
  const banTimer = useRef(null)
  const inFlight = useRef(new Set())
  useEffect(() => () => clearTimeout(banTimer.current), [])

  const load = useCallback(async () => {
    const { data: reports } = await supabase
      .from('content_reports')
      .select('id, content_type, content_id, reason, details, created_at, reporter_id')
      .eq('status', 'pending')
      .order('created_at', { ascending: true })
    if (!reports?.length) { setGroups([]); return }

    const reporterIds = [...new Set(reports.map(r => r.reporter_id))]
    const { data: reporters } = await supabase.from('profiles').select('id, full_name').in('id', reporterIds)
    const nameById = new Map((reporters ?? []).map(p => [p.id, p.full_name]))

    // content_reports is polymorphic and has no FK, so the content is fetched per
    // type. It may be missing entirely — delete_own_account hard-deletes a user's
    // reviews, which leaves their reports dangling.
    const contentByKey = new Map()
    // ► THIS LIST IS SEPARATE FROM CONTENT_TABLE AND BOTH MUST BE EDITED. A type added to
    //   the maps but not here is silently never fetched: `g.content` stays null and the
    //   card renders "Content no longer exists — the author likely deleted their account",
    //   which is a lie an admin would act on by dismissing a real report.
    for (const type of ['review', 'question', 'answer', 'facility', 'place', 'profile', 'message', 'vehicle', 'listing']) {
      const ids = [...new Set(reports.filter(r => r.content_type === type).map(r => r.content_id))]
      if (!ids.length) continue
      // profiles has no hidden_at/hidden_reason — selecting them would 42703 the whole
      // read and empty the queue of every type, not just this one.
      // Deduped: for 'profile' both TEXT_COL and AUTHOR_COL resolve to columns that
      // overlap with `id`, and PostgREST is given the same name twice.
      // ► AUTHOR_COL IS OMITTED FOR THE TYPES IN AUTHOR_VIA_RPC, AND THAT IS LOAD-BEARING.
      //   20261033 revokes SELECT on reviews.customer_id. PostgREST fails the WHOLE select
      //   with 42501 if ONE named column is unreadable — so leaving it in here would empty
      //   contentByKey of every review row and render exactly the lie the note above warns
      //   about, on real reports, with Dismiss as the obvious action.
      const viaRpc = AUTHOR_VIA_RPC.has(type)
      const cols = [...new Set([
        'id', TEXT_COL[type],
        ...(viaRpc ? [] : [AUTHOR_COL[type]]),
        ...(READ_ONLY_REPORT_TYPES.includes(type)
          ? []
          : ['hidden_at', 'hidden_reason', ...(EXTRA_COLS[type] ?? [])]),
      ])].join(', ')
      const { data } = await supabase
        .from(CONTENT_TABLE[type])
        .select(cols)
        .in('id', ids)
      for (const row of data ?? []) contentByKey.set(`${type}:${row.id}`, row)

      // ─── The author, fetched separately, RPC first and column second ────────
      // Works on BOTH sides of 20261033: before it the function is absent (404) and the
      // column readable, after it the reverse. One always works — the same shape as
      // loadBlocks() in ProfileScreen. Without this, confirmBan has no author and refuses
      // with "This content no longer exists", which is the same lie by another route.
      if (viaRpc) {
        const col = AUTHOR_COL[type]
        const got = await Promise.all(ids.map(id =>
          supabase.rpc('admin_content_author', { p_content_type: type, p_content_id: id })))
        if (got.every(r => !r.error)) {
          ids.forEach((id, i) => {
            const row = contentByKey.get(`${type}:${id}`)
            if (row) row[col] = got[i].data ?? null
          })
        } else if (type === 'vehicle') {
          // No column fallback: vehicles.owner_id is unreadable to every client, so it would 42501 and say nothing.
          for (const id of ids) { const row = contentByKey.get(`${type}:${id}`); if (row) row.authorUnresolved = true }
        } else {
          const { data: authors } = await supabase
            .from(CONTENT_TABLE[type]).select(`id, ${col}`).in('id', ids)
          for (const a of authors ?? []) {
            const row = contentByKey.get(`${type}:${a.id}`)
            if (row) row[col] = a[col]
          }
        }
      }
    }

    const byKey = new Map()
    for (const r of reports) {
      const key = `${r.content_type}:${r.content_id}`
      if (!byKey.has(key)) {
        byKey.set(key, {
          key, contentType: r.content_type, contentId: r.content_id,
          content: contentByKey.get(key) ?? null,
          reports: [],
        })
      }
      byKey.get(key).reports.push({ ...r, reporterName: nameById.get(r.reporter_id) ?? 'Unknown' })
    }
    setGroups([...byKey.values()])
  }, [])

  useEffect(() => { load() }, [load])

  // Every decision is ONE server call (admin_moderate_report: content + every pending report on it + audit, in one
  // transaction), so a half-done decision cannot happen. The notice goes out inside the helper, to the author the server names.
  // A double tap (buttons stay tappable while a dialog fades) must send ONE call: the second would return
  // ALREADY_RESOLVED and show a false "another admin decided".
  async function decide(g, action, label, days) {
    if (inFlight.current.has(g.key)) return
    inFlight.current.add(g.key)
    try {
      setBusy(g.key)
      const res = await decideFromReport(g.reports[0].id, action, g.contentType, days)
      if (!res.ok) Alert.alert(`${label} not saved`, res.message)
    } finally {
      inFlight.current.delete(g.key)
    }
    setBusy(null); load()
  }
  const removeContent  = g => decide(g, 'hide', 'Remove')
  const restoreContent = g => decide(g, 'restore', 'Restore')
  const dismiss        = g => decide(g, 'dismiss', 'Dismiss')
  const applyBan       = (g, days) => decide(g, 'remove_ban', 'Ban', days)

  function confirmBan(g) {
    const authorId = g.content?.[AUTHOR_COL[g.contentType]]
    if (!authorId) { Alert.alert('Cannot ban', 'This content no longer exists, so its author cannot be identified.'); return }
    clearTimeout(banTimer.current)
    banPicked.current = false
    setBanTarget(g); setBanChoice(true)
  }
  const pickBan = days => {
    if (banPicked.current) return
    banPicked.current = true
    setBanChoice(false); applyBan(banTarget, days)
  }
  // iOS will not present a Modal while another is still fading out: the second opens after the first has gone.
  const pickPermanent = () => {
    if (banPicked.current) return
    banPicked.current = true
    setBanChoice(false)
    const g = banTarget
    banTimer.current = setTimeout(() => {
      if (inFlight.current.has(g.key)) return
      banSent.current = false; setPermTarget(g); setBanPermanent(true)
    }, 450)
  }

  if (!groups) return <View style={s.center}><ActivityIndicator color={colors.primary} /></View>
  if (!groups.length) return <SectionEmpty text="No pending reports. Nothing to moderate." />

  return (
    <ScrollView contentContainerStyle={s.tabContent} showsVerticalScrollIndicator={false}>
      <Text style={s.sectionTitle}>{groups.length} item{groups.length !== 1 ? 's' : ''} awaiting review · oldest first</Text>

      {groups.map(g => {
        const oldest      = g.reports[0]
        const missing     = !g.content
        const hidden      = !!g.content?.hidden_at
        const autoHidden  = g.content?.hidden_reason === 'auto_reports'
        // Only messages can be withdrawn by their author (sender-only soft delete). The
        // row and the text survive precisely so a report still has something to point at,
        // but neither participant can see it any more — and an admin judging it needs to
        // know that, both to read the exchange correctly and because Remove on something
        // already invisible to both people achieves nothing.
        const withdrawn   = !!g.content?.deleted_at
        // A car listing reads as "Toyota Corolla 2018 — <description>": the description alone may be empty.
        const text        = g.contentType === 'vehicle' && g.content
          ? [`${g.content.make} ${g.content.model} ${g.content.year}`, g.content.description].filter(Boolean).join(' — ')
          : g.contentType === 'listing' && g.content
          ? [g.content.title, g.content.description].filter(Boolean).join(' — ')
          : g.content?.[TEXT_COL[g.contentType]]
        const readOnly    = READ_ONLY_REPORT_TYPES.includes(g.contentType)
        const reasonCount = g.reports.reduce((acc, r) => ({ ...acc, [r.reason]: (acc[r.reason] ?? 0) + 1 }), {})
        const isBusy      = busy === g.key

        return (
          <View key={g.key} style={s.card}>
            <View style={s.reportHead}>
              <View style={s.reportBadge}>
                <Text style={s.reportBadgeText}>{g.contentType.toUpperCase()}</Text>
              </View>
              {hidden && (
                <View style={[s.reportBadge, { backgroundColor: colors.dangerLight }]}>
                  <Text style={[s.reportBadgeText, { color: colors.danger }]}>
                    {autoHidden ? 'AUTO-HIDDEN' : 'HIDDEN'}
                  </Text>
                </View>
              )}
              {withdrawn && (
                <View style={s.reportBadge}>
                  <Text style={s.reportBadgeText}>{g.contentType === 'listing' ? 'DELETED BY SELLER' : 'WITHDRAWN BY SENDER'}</Text>
                </View>
              )}
              <View style={{ flex: 1 }} />
              <Text style={s.cardSub}>{timeAgo(oldest.created_at)}</Text>
            </View>

            {missing
              ? <Text style={s.reportMissing}>Content no longer exists — the author likely deleted their account. Dismiss to clear.</Text>
              : <Text style={s.reportBody}>{text || <Text style={s.reportMissing}>(rating only, no text)</Text>}</Text>}

            {g.content?.authorUnresolved && (
              <Text style={s.reportMissing}>The seller could not be resolved (admin_content_author failed), so Ban is not offered. Reload, or act from the Cars tab.</Text>
            )}

            {readOnly && !missing && (
              <Text style={s.reportMissing}>
                Reported display name. No action is available here yet — profiles have no
                hidden state. Act on the user directly (clear the display name to force a
                new one, or set a UGC ban, which also removes them from every student
                list), then Dismiss.
              </Text>
            )}

            <Text style={s.reportMeta}>
              {g.reports.length} report{g.reports.length !== 1 ? 's' : ''} ·{' '}
              {Object.entries(reasonCount).map(([k, n]) => `${REASON_LABELS[k] ?? k}${n > 1 ? ` ×${n}` : ''}`).join(', ')}
            </Text>

            {g.reports.filter(r => r.details).map(r => (
              <Text key={r.id} style={s.reportDetail}>“{r.details}” — {r.reporterName}</Text>
            ))}

            <View style={s.reportActions}>
              {isBusy ? (
                <ActivityIndicator color={colors.primary} style={{ paddingVertical: 7 }} />
              ) : (
                <>
                  {!missing && !readOnly && (hidden
                    ? <TouchableOpacity style={s.ghostBtn} onPress={() => restoreContent(g)}>
                        <Text style={s.ghostBtnText}>Restore</Text>
                      </TouchableOpacity>
                    : <TouchableOpacity style={s.dangerGhostBtn} onPress={() => removeContent(g)}>
                        <Text style={s.dangerGhostText}>Remove</Text>
                      </TouchableOpacity>
                  )}
                  {!missing && !readOnly && g.contentType !== 'facility' && g.contentType !== 'place'
                    && !(g.contentType === 'vehicle' && !g.content?.owner_id) && (
                    <TouchableOpacity style={s.dangerGhostBtn} onPress={() => confirmBan(g)}>
                      <Text style={s.dangerGhostText}>Ban author</Text>
                    </TouchableOpacity>
                  )}
                  <TouchableOpacity style={s.ghostBtn} onPress={() => dismiss(g)}>
                    <Text style={s.ghostBtnText}>Dismiss</Text>
                  </TouchableOpacity>
                </>
              )}
            </View>
          </View>
        )
      })}
      <ConfirmDialog visible={banChoice === true} title="Remove content & ban author"
        message="Removes this content and blocks the author from posting reviews and questions."
        actions={[
          { label: '7 days', onPress: () => pickBan(7) },
          { label: '30 days', onPress: () => pickBan(30) },
          { label: 'Permanent', variant: 'danger', onPress: pickPermanent },
        ]}
        cancelLabel="Cancel" onCancel={() => setBanChoice(false)} lang="English" />
      <ConfirmDialog visible={banPermanent === true} title="Block permanently?"
        message="They won't be able to post or send messages until an admin unblocks them." confirmLabel="Block" cancelLabel="Cancel" destructive
        onConfirm={() => { if (banSent.current) return; banSent.current = true; setBanPermanent(false); applyBan(permTarget, null) }}
        onCancel={() => setBanPermanent(false)} lang="English" />
    </ScrollView>
  )
}

// ─── Facilities Tab ─────────────────────────────────────────────────────────

const BLANK = {
  name: '', type: 'pharmacy', address: '',
  latitude: '', longitude: '', opening_hours: '',
  languages: '', is_public: true, verified: false, provider_id: '',
}

function FacilityActivityModal({ facility, visible, onClose }) {
  const [data, setData] = useState(null)
  const [loadingActivity, setLoadingActivity] = useState(false)

  useEffect(() => {
    if (!visible || !facility) return
    let cancelled = false
    setData(null)
    setLoadingActivity(true)
    async function load() {
      const [
        { data: reviewRows },
        providerRes,
      ] = await Promise.all([
        supabase.from('reviews').select('rating').eq('facility_id', facility.id),
        facility.provider_id
          ? supabase.from('profiles').select('full_name').eq('id', facility.provider_id).single()
          : Promise.resolve({ data: null }),
      ])
      if (cancelled) return
      const avgRating = reviewRows?.length
        ? (reviewRows.reduce((sum, r) => sum + r.rating, 0) / reviewRows.length).toFixed(1)
        : null
      setData({ avgRating, reviewCount: reviewRows?.length ?? 0, providerName: providerRes.data?.full_name ?? null })
      setLoadingActivity(false)
    }
    load()
    return () => { cancelled = true }
  }, [visible, facility])

  if (!facility) return null

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
        <View style={s.modalHeader}>
          <TouchableOpacity onPress={onClose}>
            <Ionicons name="chevron-down" size={24} color={colors.textSecondary} />
          </TouchableOpacity>
          <Text style={s.modalTitle} numberOfLines={1}>{facility.name}</Text>
          <View style={{ width: 24 }} />
        </View>

        <ScrollView contentContainerStyle={[s.modalBody, { paddingTop: 16 }]} showsVerticalScrollIndicator={false}>
          <View style={[s.cardRow, { gap: 10, marginBottom: 20 }]}>
            <Text style={{ fontSize: 28 }}>{TYPE_ICONS[facility.type] ?? '🏥'}</Text>
            <View>
              <Text style={[s.cardSub, { textTransform: 'capitalize' }]}>{facility.type}</Text>
              <View style={[s.cardRow, { gap: 6, marginTop: 4 }]}>
                {facility.verified
                  ? <View style={s.pillGreen}><Text style={s.pillText}>Verified</Text></View>
                  : <View style={s.pillOrange}><Text style={s.pillText}>Unverified</Text></View>
                }
                {!facility.provider_id && <View style={s.pillGrey}><Text style={s.pillText}>Unclaimed</Text></View>}
              </View>
            </View>
          </View>

          {loadingActivity
            ? <ActivityIndicator color={colors.primary} style={{ marginTop: 40 }} />
            : data && (
              <>
                <Text style={[s.sectionTitle, { marginBottom: 10 }]}>Activity</Text>
                <View style={[s.statsGrid, { marginBottom: 20 }]}>
                  <StatCard label="Avg rating" value={data.avgRating ? `⭐ ${data.avgRating}` : '—'} />
                  <StatCard label="Reviews" value={data.reviewCount} />
                </View>

                {data.providerName && (
                  <>
                    <Text style={[s.sectionTitle, { marginBottom: 8 }]}>Provider</Text>
                    <View style={[s.card, { marginBottom: 20 }]}>
                      <Text style={s.cardTitle}>{data.providerName}</Text>
                      <Text style={s.cardSub}>{facility.verified ? 'Verified provider' : 'Pending verification'}</Text>
                    </View>
                  </>
                )}

              </>
            )
          }
        </ScrollView>
      </SafeAreaView>
    </Modal>
  )
}

function FacilitiesTab() {
  const [facilities, setFacilities] = useState([])
  const [loading, setLoading] = useState(true)
  const [modalVisible, setModalVisible] = useState(false)
  const [editingId, setEditingId] = useState(null)
  const [activityFacility, setActivityFacility] = useState(null)
  const [form, setForm] = useState(BLANK)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)

  const load = useCallback(async () => {
    setLoading(true)
    const { data } = await supabase.from('facilities').select('*').order('name')
    setFacilities(data ?? [])
    setLoading(false)
  }, [])

  useEffect(() => { load() }, [load])

  function openAdd() {
    setEditingId(null)
    setForm(BLANK)
    setError(null)
    setModalVisible(true)
  }

  function openEdit(f) {
    setEditingId(f.id)
    setForm({
      name: f.name ?? '',
      type: f.type ?? 'pharmacy',
      address: f.address ?? '',
      latitude: f.latitude?.toString() ?? '',
      longitude: f.longitude?.toString() ?? '',
      opening_hours: f.opening_hours ?? '',
      languages: f.languages ?? '',
      is_public: f.is_public ?? true,
      verified: f.verified ?? false,
      provider_id: f.provider_id ?? '',
    })
    setError(null)
    setModalVisible(true)
  }

  async function save() {
    if (!form.name.trim()) { setError('Name is required.'); return }
    setSaving(true)
    setError(null)
    const payload = {
      name: form.name.trim(),
      type: form.type,
      address: form.address.trim(),
      latitude: form.latitude ? parseFloat(form.latitude) : null,
      longitude: form.longitude ? parseFloat(form.longitude) : null,
      opening_hours: form.opening_hours.trim() || null,
      languages: form.languages.trim() || null,
      is_public: form.is_public,
      verified: form.verified,
      provider_id: form.provider_id.trim() || null,
    }
    const { error: err } = editingId
      ? await supabase.from('facilities').update(payload).eq('id', editingId)
      : await supabase.from('facilities').insert(payload)
    if (err) { setError(err.message); setSaving(false); return }
    setModalVisible(false)
    load()
    setSaving(false)
  }

  function confirmDelete(id, name) {
    Alert.alert('Delete facility', `Delete "${name}"? This cannot be undone.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: async () => { await supabase.from('facilities').delete().eq('id', id); load() } },
    ])
  }

  const set = key => val => setForm(f => ({ ...f, [key]: val }))

  if (loading) return <View style={s.center}><ActivityIndicator color={colors.primary} /></View>

  return (
    <View style={{ flex: 1 }}>
      <TouchableOpacity style={s.primaryBtn} onPress={openAdd}>
        <Text style={s.primaryBtnText}>+ Add facility</Text>
      </TouchableOpacity>

      <FlatList
        data={facilities}
        keyExtractor={f => f.id}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={s.listContent}
        ListEmptyComponent={<SectionEmpty text="No facilities yet." />}
        renderItem={({ item }) => (
          <View style={s.card}>
            <View style={s.cardRow}>
              <TouchableOpacity style={{ flex: 1 }} onPress={() => setActivityFacility(item)} activeOpacity={0.7}>
                <Text style={s.cardTitle} numberOfLines={1}>{item.name}</Text>
                <Text style={s.cardSub}>{item.type} · {item.address}</Text>
                <View style={[s.cardRow, { marginTop: 6, gap: 6 }]}>
                  {/* Draft first: this list is unfiltered (`select('*')`), so seeded
                      public-health rows sit in it looking exactly like live listings.
                      Without this pill the only way to tell a draft from an active
                      facility is to open the editor. */}
                  {item.status === 'draft' && <View style={s.pillGrey}><Text style={s.pillText}>Draft</Text></View>}
                  {item.sector === 'public' && <View style={s.pillPurple}><Text style={s.pillText}>State</Text></View>}
                  {item.verified && <View style={s.pillGreen}><Text style={s.pillText}>Verified</Text></View>}
                  {item.is_public && <View style={s.pillBlue}><Text style={s.pillText}>Listed</Text></View>}
                  {!item.verified && <View style={s.pillOrange}><Text style={s.pillText}>Unverified</Text></View>}
                </View>
              </TouchableOpacity>
              <View style={s.rowActions}>
                <TouchableOpacity style={s.ghostBtn} onPress={() => openEdit(item)}>
                  <Text style={s.ghostBtnText}>Edit</Text>
                </TouchableOpacity>
                <TouchableOpacity style={s.dangerGhostBtn} onPress={() => confirmDelete(item.id, item.name)}>
                  <Text style={s.dangerGhostText}>Del</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        )}
      />

      <FacilityActivityModal facility={activityFacility} visible={!!activityFacility} onClose={() => setActivityFacility(null)} />

      <Modal visible={modalVisible} animationType="slide" presentationStyle="pageSheet">
        <KeyboardAwareForm>
          <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
            <View style={s.modalHeader}>
              <TouchableOpacity onPress={() => setModalVisible(false)}>
                <Text style={s.modalCancel}>Cancel</Text>
              </TouchableOpacity>
              <Text style={s.modalTitle}>{editingId ? 'Edit facility' : 'Add facility'}</Text>
              <TouchableOpacity onPress={save} disabled={saving}>
                <Text style={[s.modalSave, saving && { opacity: 0.4 }]}>{saving ? 'Saving…' : 'Save'}</Text>
              </TouchableOpacity>
            </View>
            <ScrollView contentContainerStyle={s.modalBody} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
              <Field label="Name *">
                <TextInput style={s.input} value={form.name} onChangeText={set('name')} />
              </Field>

              <Text style={s.fieldLabel}>Type</Text>
              <View style={[s.chipRow, { marginBottom: 16 }]}>
                {FACILITY_TYPES.map(t => (
                  <TouchableOpacity key={t} style={[s.chip, form.type === t && s.chipActive]} onPress={() => set('type')(t)}>
                    <Text style={[s.chipText, form.type === t && s.chipTextActive]}>{t}</Text>
                  </TouchableOpacity>
                ))}
              </View>

              <Field label="Address">
                <TextInput style={s.input} value={form.address} onChangeText={set('address')} />
              </Field>
              <Field label="Latitude">
                <TextInput style={s.input} value={form.latitude} onChangeText={set('latitude')} keyboardType="decimal-pad" placeholder="e.g. 35.1856" placeholderTextColor={colors.textSecondary} />
              </Field>
              <Field label="Longitude">
                <TextInput style={s.input} value={form.longitude} onChangeText={set('longitude')} keyboardType="decimal-pad" placeholder="e.g. 33.3823" placeholderTextColor={colors.textSecondary} />
              </Field>
              <Field label="Opening hours">
                <TextInput style={s.input} value={form.opening_hours} onChangeText={set('opening_hours')} placeholder="Mon-Fri 08:00-18:00 or 24/7" placeholderTextColor={colors.textSecondary} />
              </Field>
              <Field label="Languages (comma-separated)">
                <TextInput style={s.input} value={form.languages} onChangeText={set('languages')} placeholder="English, Turkish" placeholderTextColor={colors.textSecondary} />
              </Field>
              <Field label="Provider ID (UUID)">
                <TextInput style={s.input} value={form.provider_id} onChangeText={set('provider_id')} autoCapitalize="none" placeholder="Leave blank if none" placeholderTextColor={colors.textSecondary} />
              </Field>

              {/* Was "Public facility", which collided with the new `sector` axis:
                  a state hospital is sector='public' AND is_public=false. This switch
                  has only ever meant directory visibility. */}
              <View style={s.switchRow}>
                <Text style={s.fieldLabel}>Listed in directory</Text>
                <Switch value={form.is_public} onValueChange={set('is_public')} trackColor={{ true: colors.primary }} thumbColor="#fff" />
              </View>
              <View style={s.switchRow}>
                <Text style={s.fieldLabel}>Verified</Text>
                <Switch value={form.verified} onValueChange={set('verified')} trackColor={{ true: colors.success }} thumbColor="#fff" />
              </View>

              {error && <Text style={s.errorText}>{error}</Text>}
            </ScrollView>
          </SafeAreaView>
        </KeyboardAwareForm>
      </Modal>
    </View>
  )
}

// ─── Duty Schedule Tab ──────────────────────────────────────────────────────

const SWAP_ERROR_KEYS = {
  bad_request: 'adminSwapErrBadRequest', not_found: 'adminSwapErrNotFound', same_pharmacy: 'adminSwapErrSame',
  already_on_duty: 'adminSwapErrOnDuty', wrong_region: 'adminSwapErrRegion', no_roster_phone: 'adminSwapErrNoPhone',
  unknown_pharmacy: 'adminSwapErrUnknown', not_admin: 'adminSwapErrNotAdmin',
}

// admin-push claims the request id before it works, so a repeat of a failed send answers 'duplicate' with the stored
// outcome (send.ts). UNSENT = it stopped before messaging anyone, so a new id is safe. REFUSED = it will refuse again.
// Anything else may have reached some people: never a new id.
const SWAP_PUSH_UNSENT = ['duty_read_failed', 'swap_read_failed', 'profiles_query_failed']
const SWAP_PUSH_REFUSED = ['swap_not_verified', 'duty_entry_not_found']
const SWAP_PUSH_RETRY = ['network', 'server_error', 'test_mode_unconfigured', 'auth_unavailable', 'unauthorized']
const SWAP_PUSH_UNSURE = ['network', 'server_error', 'push_failed']

// React Native on Android sets no request timeout: an answer later than this counts as lost.
const SWAP_SAVE_WAIT_MS = 20000
const SWAP_PUSH_WAIT_MS = 60000
function withTimeout(request, ms, late, onLate) {
  let timer
  const timeout = new Promise(resolve => { timer = setTimeout(() => { resolve(late); onLate?.() }, ms) })
  return Promise.race([request, timeout]).finally(() => clearTimeout(timer))
}

const swapPushPrevious = res => (res.data?.outcome === 'duplicate' ? res.data.previous || 'unknown' : null)

// { text, tone: 'ok' | 'plain' | 'bad', retry }. unsure: an earlier try under the same id may have reached people.
function swapPushNote(res, lang, unsure) {
  const fail = (key, code, retry) => ({ text: t(key, lang).replace('{error}', code), tone: 'bad', retry })
  if (res.code) return fail(unsure || SWAP_PUSH_UNSURE.includes(res.code) ? 'adminSwapPushUnsure' : 'adminPushSwapError', res.code, SWAP_PUSH_RETRY.includes(res.code))
  const previous = swapPushPrevious(res)
  if (previous === 'no_recipients') return { text: t('adminPushNoRecipients', lang), tone: 'bad', retry: false }
  if (SWAP_PUSH_REFUSED.includes(previous) || SWAP_PUSH_UNSENT.includes(previous)) return fail('adminPushSwapError', previous, SWAP_PUSH_UNSENT.includes(previous))
  if (previous && previous !== 'sent' && previous !== 'partial') return fail('adminSwapPushUnsure', previous, previous === 'running')
  const line = pushResultLine(res.data, lang)
  const text = previous === 'partial' ? `${line.text} · ${t('adminPushPartial', lang)}` : line.text
  return { text, tone: line.ok ? 'ok' : previous === 'sent' ? 'plain' : 'bad', retry: false }
}

function DutyTab({ lang, swapLost }) {
  const [pharmacies, setPharmacies] = useState([])
  const [date, setDate] = useState(() => {
    const d = new Date()
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  })
  const [selectedId, setSelectedId] = useState(null)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [upcoming, setUpcoming] = useState([])
  const [pharmacySearch, setPharmacySearch] = useState('')

  const [swapDate, setSwapDate] = useState(() => famagustaDate())
  const [dutyEntries, setDutyEntries] = useState([])
  const [loadingEntries, setLoadingEntries] = useState(false)
  const [entriesError, setEntriesError] = useState(false)
  const [entriesTry, setEntriesTry] = useState(0)
  const [swapTarget, setSwapTarget] = useState(null)
  const [swapModalVisible, setSwapModalVisible] = useState(false)
  const [swapSearch, setSwapSearch] = useState('')
  const [swapCandidates, setSwapCandidates] = useState([])
  const [swapCandLoading, setSwapCandLoading] = useState(false)
  const [swapCandError, setSwapCandError] = useState(false)
  const [swapSelectedName, setSwapSelectedName] = useState(null)
  const [swapError, setSwapError] = useState(null)
  const [swapping, setSwapping] = useState(false)
  const [swapDone, setSwapDone] = useState(false)
  const [swapNote, setSwapNote] = useState(null)
  const [swapTest, setSwapTest] = useState(defaultTestSend)
  const swapJob = useRef(null)
  const swapBusy = useRef(false)
  const [swapLocked, setSwapLocked] = useState(false)
  const swapCandFor = useRef(null)
  const swapDateNow = useRef(swapDate)
  swapDateNow.current = swapDate
  const scrollRef = useRef(null)
  const swapPushPending = swapNote?.retry === true

  useEffect(() => {
    supabase.from('facilities').select('id, name').eq('type', 'pharmacy').order('name')
      .then(({ data }) => {
        const unique = [...new Map((data ?? []).map(p => [p.id, p])).values()]
        setPharmacies(unique)
      })

    supabase.from('duty_schedule').select('date, facility_id, facilities(name)').gte('date', new Date().toISOString().slice(0, 10)).order('date').limit(10)
      .then(({ data }) => setUpcoming(data ?? []))
  }, [])

  useEffect(() => {
    supabase.from('duty_schedule').select('facility_id').eq('date', date).maybeSingle()
      .then(({ data }) => setSelectedId(data?.facility_id ?? null))
  }, [date])

  useEffect(() => {
    async function loadEntries() {
      setLoadingEntries(true)
      const rows = await readEntries(swapDate)
      if (swapDateNow.current !== swapDate) return
      setDutyEntries(rows ?? [])
      setEntriesError(!rows)
      setLoadingEntries(false)
    }
    loadEntries()
  }, [swapDate, entriesTry])

  useEffect(() => {
    if (swapLost.current && !swapLost.current.checked) recheckLostSwap()
  }, [])

  async function saveDuty() {
    if (!selectedId) return
    setSaving(true)
    const { error } = await supabase.from('duty_schedule').upsert({ date, facility_id: selectedId }, { onConflict: 'date' })
    setSaving(false)
    if (!error) {
      setSaved(true)
      setTimeout(() => setSaved(false), 2000)
      const { data } = await supabase.from('duty_schedule').select('date, facility_id, facilities(name)').gte('date', new Date().toISOString().slice(0, 10)).order('date').limit(10)
      setUpcoming(data ?? [])
    }
  }

  async function removeDuty(d) {
    await supabase.from('duty_schedule').delete().eq('date', d)
    const { data } = await supabase.from('duty_schedule').select('date, facility_id, facilities(name)').gte('date', new Date().toISOString().slice(0, 10)).order('date').limit(10)
    setUpcoming(data ?? [])
  }

  async function loadSwapCandidates(entryId) {
    swapCandFor.current = entryId
    setSwapCandLoading(true)
    setSwapCandError(false)
    const { data, error } = await supabase.rpc('admin_duty_swap_candidates', { p_duty_list_id: entryId })
    if (swapCandFor.current !== entryId) return
    setSwapCandidates(error ? [] : (data ?? []))
    setSwapCandError(!!error)
    setSwapCandLoading(false)
  }

  function swapStart() {
    if (swapBusy.current) return false
    swapBusy.current = true
    setSwapping(true)
    return true
  }

  function swapEnd() {
    swapBusy.current = false
    setSwapping(false)
  }

  async function openSwap(entry) {
    if (swapBusy.current) return
    if (swapLost.current) {
      const firstCheck = !swapLost.current.checked
      if (!(await recheckLostSwap()) || firstCheck) return
      swapLost.current = null
    }
    setSwapNote(null)
    setSwapLocked(false)
    setSwapDone(false)
    setSwapTarget(entry)
    setSwapSearch('')
    setSwapSelectedName(null)
    setSwapError(null)
    setSwapCandidates([])
    setSwapModalVisible(true)
    loadSwapCandidates(entry.id)
  }

  function closeSwap() {
    if (swapBusy.current) return
    setSwapModalVisible(false)
    if (swapLost.current && !swapLost.current.checked) recheckLostSwap()
  }

  // True when the roster shows that the lost swap did not save, so another swap may start.
  async function recheckLostSwap() {
    if (!swapStart()) return false
    try { return await settleLostSwap() } finally { swapEnd() }
  }

  async function settleLostSwap() {
    const lost = swapLost.current
    setSwapNote({ busy: t('adminSwapChecking', lang) })
    scrollRef.current?.scrollTo?.({ y: 0, animated: true })
    const rows = await reloadEntries(lost.date)
    // Leaving the Duty tab and coming back can start a second check; only one of them may announce the swap.
    if (swapLost.current !== lost) {
      setSwapNote(null)
      return false
    }
    const listed = rows?.find(row => row.id === lost.entryId)?.name
    if (listed === lost.newName) {
      await finishSwap(lost)
      return false
    }
    if (!listed) {
      // A list that was read but no longer has the entry can't answer, now or later, so it must not block the next swap.
      if (rows) swapLost.current = null
      setSwapNote({ text: t('adminSwapUnchecked', lang).replace('{old}', () => lost.oldName).replace('{new}', () => lost.newName).replace('{date}', lost.date), tone: 'bad', recheck: !rows })
      return false
    }
    lost.checked = true
    setSwapNote({ text: t('adminSwapNotSaved', lang).replace('{name}', () => listed).replace('{date}', lost.date), tone: 'bad' })
    return true
  }

  function changeSwapDate(v) {
    setSwapDate(v)
    if (swapping || swapPushPending || swapNote?.recheck) return
    setSwapDone(false)
    setSwapNote(null)
  }

  function pickSwapCandidate(name) {
    setSwapSelectedName(name)
    setSwapError(null)
  }

  // The rows as read from the server, or null when the read failed.
  async function readEntries(day) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return []
    const { data, error } = await withTimeout(supabase
      .from('duty_list')
      .select('id, duty_date, name, address, phone, region, open_from, open_until')
      .eq('duty_date', day)
      .order('region').order('name'), SWAP_SAVE_WAIT_MS, { error: { message: 'timeout' } })
    return error ? null : (data ?? [])
  }

  async function reloadEntries(day, saved) {
    const rows = await readEntries(day)
    if (swapDateNow.current === day) {
      if (rows) { setDutyEntries(rows); setEntriesError(false) }
      else if (saved) setDutyEntries(list => list.map(e => (e.id === saved.id ? { ...e, ...saved } : e)))
    }
    return rows
  }

  async function sendSwapPush() {
    const send = () => withTimeout(invokeAdminPush({ kind: 'duty_swap', request_id: swapJob.current.requestId, duty_list_id: swapJob.current.entryId, test: swapJob.current.test }), SWAP_PUSH_WAIT_MS, { code: 'network' })
    setSwapNote({ busy: t('adminSwapPushSending', lang) })
    let res = await send()
    if (SWAP_PUSH_UNSENT.includes(swapPushPrevious(res))) {
      swapJob.current.requestId = newUuid()
      swapJob.current.unsure = false
      res = await send()
    }
    if (SWAP_PUSH_UNSURE.includes(res.code)) swapJob.current.unsure = true
    setSwapNote({ ...swapPushNote(res, lang, swapJob.current.unsure), test: swapJob.current.test })
  }

  async function retrySwapPush() {
    if (!swapJob.current || !swapStart()) return
    try { await sendSwapPush() } finally { swapEnd() }
  }

  // The swap is in the roster: show it, then tell people.
  async function finishSwap(done) {
    const { entryId, oldName, newName, date: day, coordsMissing, row, test } = done
    swapLost.current = null
    swapJob.current = { entryId, requestId: newUuid(), test, unsure: false }
    setSwapModalVisible(false)
    setSwapDone({
      text: t('adminSwapSuccess', lang).replace('{old}', () => oldName).replace('{new}', () => newName).replace('{date}', day),
      warn: coordsMissing ? t('adminSwapCoordsMissing', lang).replace('{name}', () => newName) : null,
    })
    scrollRef.current?.scrollTo?.({ y: 0, animated: true })
    await Promise.all([reloadEntries(day, row), sendSwapPush()])
  }

  async function confirmSwap() {
    if (!swapSelectedName || !swapTarget || !swapStart()) return
    setSwapError(null)
    try { setSwapError(await saveSwap()) } finally { swapEnd() }
  }

  // The message to show in the sheet, or null when the swap is saved.
  async function saveSwap() {
    const asked = {
      entryId: swapTarget.id, oldName: swapTarget.name, newName: swapSelectedName, date: swapTarget.duty_date,
      coordsMissing: swapCandidates.find(c => c.name === swapSelectedName)?.has_coords === false,
      test: swapTest,
    }
    const abort = new AbortController()
    const { data, error } = await withTimeout(
      supabase.rpc('admin_swap_duty', { p_duty_list_id: asked.entryId, p_new_name: asked.newName }).abortSignal(abort.signal),
      SWAP_SAVE_WAIT_MS, { data: null, error: { message: 'timeout' } }, () => abort.abort())
    if (!error && data?.ok === true) {
      await finishSwap({
        ...asked, oldName: data.old_name ?? asked.oldName, newName: data.row?.name ?? asked.newName,
        date: data.row?.duty_date ?? asked.date, coordsMissing: data.coords_missing, row: data.row,
      })
      return null
    }
    // An error with no code is a lost answer: the swap may have saved. The roster decides; if it doesn't show it (yet), a
    // second Confirm that answers same_pharmacy does. admin-push still checks that the swap was this admin's.
    if (error && !error.code) {
      swapLost.current = asked
      const rows = await reloadEntries(asked.date)
      if (rows?.find(row => row.id === asked.entryId)?.name !== asked.newName) {
        setSwapLocked(true)
        return t('adminSwapUnconfirmed', lang)
      }
      await finishSwap(asked)
      return null
    }
    if (data?.error === 'same_pharmacy' && swapLost.current) {
      await finishSwap(asked)
      return null
    }
    // Any other refusal means the server has answered: the lost swap is not in the roster.
    if (!error) {
      swapLost.current = null
      setSwapLocked(false)
    }
    const code = error ? (error.code === '42501' ? 'not_admin' : null) : data?.error
    if (SWAP_ERROR_KEYS[code]) return t(SWAP_ERROR_KEYS[code], lang)
    const detail = error ? (error.message || error.code) : (code ?? 'unknown')
    return t('adminSwapErrGeneric', lang).replace('{error}', () => String(detail).slice(0, 120))
  }

  const shownCandidates = swapCandidates.filter(p => searchMatch(p.name, swapSearch))

  return (
    <View style={{ flex: 1 }}>
    <ScrollView ref={scrollRef} contentContainerStyle={s.tabContent} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
      <Text style={s.sectionTitle}>Swap duty list entry</Text>

        <Field label="Date (YYYY-MM-DD)">
          <TextInput style={s.input} value={swapDate} onChangeText={changeSwapDate} keyboardType="numbers-and-punctuation" />
        </Field>

        <View accessibilityLiveRegion="polite">
          {swapDone && (
            <View style={s.broadcastResult}>
              <Ionicons name="checkmark-circle" size={20} color={colors.successInk} />
              <Text style={[s.broadcastResultText, { color: colors.successInk }]}>{swapDone.text}</Text>
            </View>
          )}
          {swapDone && swapDone.warn && <Text style={[typeScale.small, { color: colors.dangerInkOnPage, marginBottom: 8 }]}>{swapDone.warn}</Text>}
          {swapNote?.busy && (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 12 }}>
              <ActivityIndicator color={colors.primary} />
              <Text style={[typeScale.small, { color: colors.textPrimary }]}>{swapNote.busy}</Text>
            </View>
          )}
          {swapNote?.text && (
            <View style={{ marginBottom: 12 }}>
              <Text style={[typeScale.small, { fontFamily: 'Inter_600SemiBold', color: swapNote.tone === 'bad' ? colors.dangerInkOnPage : colors.textPrimary }]}>{swapNote.text}</Text>
              {swapNote.test && <Text style={[typeScale.small, { color: colors.textPrimary, marginTop: 4 }]}>{t('adminSwapTestNote', lang)}</Text>}
              {swapNote.retry && (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
                  <TouchableOpacity style={[s.ghostBtn, { minHeight: TAP, justifyContent: 'center' }]} onPress={retrySwapPush} accessibilityRole="button">
                    <Text style={[s.ghostBtnText, { color: colors.primaryDark }]}>{t('adminSwapPushRetry', lang)}</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={{ minHeight: TAP, justifyContent: 'center', paddingHorizontal: 12 }} onPress={() => setSwapNote(n => ({ ...n, retry: false }))} accessibilityRole="button">
                    <Text style={[s.ghostBtnText, { color: colors.textPrimary }]}>{t('adminSwapPushSkip', lang)}</Text>
                  </TouchableOpacity>
                </View>
              )}
              {swapNote.recheck && (
                <TouchableOpacity style={[s.ghostBtn, { alignSelf: 'flex-start', marginTop: 8, minHeight: TAP, justifyContent: 'center' }]} onPress={recheckLostSwap} disabled={swapping} accessibilityRole="button" accessibilityState={{ disabled: swapping, busy: swapping }}>
                  <Text style={[s.ghostBtnText, { color: colors.primaryDark }]}>{t('adminSwapRetry', lang)}</Text>
                </TouchableOpacity>
              )}
            </View>
          )}
        </View>

        {loadingEntries
          ? <ActivityIndicator color={colors.primary} style={{ marginVertical: 12 }} />
          : entriesError
          ? (
            <View style={{ marginBottom: 12 }}>
              <Text accessibilityLiveRegion="polite" style={[typeScale.small, { color: colors.dangerInkOnPage }]}>Couldn't load the duty list. Check the date and your connection.</Text>
              <TouchableOpacity style={[s.ghostBtn, { alignSelf: 'flex-start', marginTop: 8, minHeight: TAP, justifyContent: 'center' }]} onPress={() => setEntriesTry(n => n + 1)} accessibilityRole="button">
                <Text style={[s.ghostBtnText, { color: colors.primaryDark }]}>{t('adminSwapRetry', lang)}</Text>
              </TouchableOpacity>
            </View>
          )
          : dutyEntries.length === 0
          ? <Text style={s.empty}>{/^\d{4}-\d{2}-\d{2}$/.test(swapDate) ? 'No duty entries for this date.' : 'Type the full date as YYYY-MM-DD.'}</Text>
          : dutyEntries.map(entry => (
            <View key={entry.id} style={[s.card, { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }]}>
              <View style={{ flex: 1 }}>
                <Text style={s.cardTitle} numberOfLines={2}>{entry.name}</Text>
                {(entry.region || entry.open_from) ? (
                  <Text style={s.cardSub}>
                    {[entry.region, entry.open_from && `${entry.open_from}–${entry.open_until}`].filter(Boolean).join(' · ')}
                  </Text>
                ) : null}
              </View>
              <TouchableOpacity
                style={[s.ghostBtn, { marginLeft: 8, minHeight: TAP, minWidth: TAP, justifyContent: 'center' }, (swapping || swapPushPending) && { opacity: 0.35 }]}
                onPress={() => openSwap(entry)}
                disabled={swapping || swapPushPending}
                accessibilityRole="button"
                accessibilityLabel={`Swap ${entry.name}`}
                accessibilityState={{ disabled: swapping || swapPushPending }}
              >
                <Text style={[s.ghostBtnText, { color: colors.primaryDark }]}>Swap</Text>
              </TouchableOpacity>
            </View>
          ))
        }

        <View style={s.divider} />
        <Text style={s.sectionTitle}>Set duty schedule</Text>

        <Field label="Date (YYYY-MM-DD)">
          <TextInput style={s.input} value={date} onChangeText={setDate} keyboardType="numbers-and-punctuation" />
        </Field>

        <Text style={[s.fieldLabel, { marginBottom: 8 }]}>Select pharmacy</Text>
        <TextInput
          style={[s.input, { marginBottom: 10 }]}
          value={pharmacySearch}
          onChangeText={setPharmacySearch}
          placeholder="Search pharmacies…"
          placeholderTextColor={colors.textSecondary}
        />
        {pharmacies.filter(p => searchMatch(p.name, pharmacySearch)).map(p => (
          <TouchableOpacity key={p.id} style={[s.card, selectedId === p.id && s.cardSelected]} onPress={() => setSelectedId(p.id)}>
            <Text style={[s.cardTitle, selectedId === p.id && { color: colors.primary }]}>{p.name}</Text>
          </TouchableOpacity>
        ))}

        <TouchableOpacity
          style={[s.primaryBtn, { marginTop: 16 }, (!selectedId || saving) && s.primaryBtnDisabled]}
          onPress={saveDuty}
          disabled={!selectedId || saving}
        >
          <Text style={s.primaryBtnText}>{saved ? 'Saved!' : saving ? 'Saving…' : 'Save duty schedule'}</Text>
        </TouchableOpacity>

        {upcoming.length > 0 && (
          <>
            <Text style={[s.sectionTitle, { marginTop: 28 }]}>Upcoming duty</Text>
            {upcoming.map(u => (
              <View key={u.date} style={[s.card, s.cardRow]}>
                <View style={{ flex: 1 }}>
                  <Text style={s.cardSub}>{u.date}</Text>
                  <Text style={s.cardTitle}>{u.facilities?.name ?? '—'}</Text>
                </View>
                <TouchableOpacity style={s.dangerGhostBtn} onPress={() => removeDuty(u.date)}>
                  <Text style={s.dangerGhostText}>Remove</Text>
                </TouchableOpacity>
              </View>
            ))}
          </>
        )}
      </ScrollView>

      <Modal visible={swapModalVisible} animationType="slide" presentationStyle="pageSheet" onRequestClose={closeSwap}>
        <KeyboardAwareForm>
          <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
            <View style={s.modalHeader}>
              <TouchableOpacity onPress={closeSwap} disabled={swapping} accessibilityRole="button">
                <Text style={[s.modalCancel, swapping && { opacity: 0.35 }]}>Cancel</Text>
              </TouchableOpacity>
              <Text style={s.modalTitle}>Replace pharmacy</Text>
              <TouchableOpacity onPress={confirmSwap} disabled={!swapSelectedName || swapping} accessibilityRole="button" accessibilityState={{ disabled: !swapSelectedName || swapping }}>
                <Text style={[s.modalSave, (!swapSelectedName || swapping) && { opacity: 0.35 }]}>
                  {swapping ? 'Saving…' : 'Confirm'}
                </Text>
              </TouchableOpacity>
            </View>

            {swapTarget && (
              <View style={s.swapFromBanner}>
                <Text style={s.swapFromLabel}>{`Replacing · ${swapTarget.duty_date}`}</Text>
                <Text style={s.swapFromName} numberOfLines={2}>{swapTarget.name}</Text>
                {swapSelectedName && <Text style={s.swapFromName} numberOfLines={2}>{`→ ${swapSelectedName}`}</Text>}
                <Text style={[typeScale.small, { marginTop: 4, color: swapTest ? colors.textPrimary : colors.dangerInk, fontFamily: 'Inter_600SemiBold' }]}>{t(swapTest ? 'adminPushTestOnHint' : 'adminPushTestOffHint', lang)}</Text>
              </View>
            )}

            <View style={{ paddingHorizontal: 16, flexShrink: 0 }} accessibilityLiveRegion="assertive">
              {swapError && <Text style={[typeScale.small, { color: colors.dangerInkOnPage, fontFamily: 'Inter_600SemiBold', marginTop: 12 }]} numberOfLines={4}>{swapError}</Text>}
            </View>

            <ScrollView contentContainerStyle={s.modalBody} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
              <TestSendSwitch value={swapTest} onChange={setSwapTest} lang={lang} disabled={swapping} />
              <Text style={[typeScale.small, { color: colors.textPrimary, marginBottom: 12 }]}>{t('adminSwapRealHint', lang)}</Text>
              <TextInput
                style={[s.input, { marginBottom: 10 }]}
                value={swapSearch}
                onChangeText={setSwapSearch}
                placeholder="Search pharmacies…"
                placeholderTextColor={colors.textSecondary}
              />
              {swapCandLoading
                ? (
                  <View style={{ alignItems: 'center', gap: 8, marginVertical: 12 }}>
                    <ActivityIndicator color={colors.primary} />
                    <Text style={[typeScale.small, { color: colors.textPrimary }]}>{t('adminSwapLoading', lang)}</Text>
                  </View>
                )
                : swapCandError
                ? (
                  <View>
                    <Text style={[s.errorText, { color: colors.dangerInk, textAlign: 'left', marginTop: 0 }]}>{t('adminSwapLoadError', lang)}</Text>
                    <TouchableOpacity style={[s.ghostBtn, { alignSelf: 'flex-start', marginTop: 8, minHeight: TAP, justifyContent: 'center' }]} onPress={() => swapTarget && loadSwapCandidates(swapTarget.id)} accessibilityRole="button">
                      <Text style={[s.ghostBtnText, { color: colors.primaryDark }]}>{t('adminSwapRetry', lang)}</Text>
                    </TouchableOpacity>
                  </View>
                )
                : swapCandidates.length === 0
                ? <Text style={s.empty}>{t('adminSwapEmpty', lang)}</Text>
                : shownCandidates.length === 0
                ? <Text style={[s.empty, { marginTop: 12 }]}>{t('adminSwapNoMatch', lang)}</Text>
                : shownCandidates.map(p => (
                    <TouchableOpacity
                      key={p.name}
                      style={[s.card, swapSelectedName === p.name ? s.cardSelected : swapLocked && { opacity: 0.35 }]}
                      onPress={() => pickSwapCandidate(p.name)}
                      disabled={swapping || swapLocked}
                      accessibilityRole="button"
                      accessibilityState={{ selected: swapSelectedName === p.name, disabled: swapping || swapLocked }}
                    >
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <Text style={[s.cardTitle, { flex: 1 }, swapSelectedName === p.name && { color: colors.primaryDark }]}>{p.name}</Text>
                        {swapSelectedName === p.name && <Ionicons name="checkmark-circle" size={20} color={colors.primaryDark} />}
                      </View>
                      {p.address ? <Text style={s.cardSub} numberOfLines={1}>{p.address}</Text> : null}
                      {p.phone ? <Text style={s.cardSub} numberOfLines={1}>{p.phone}</Text> : null}
                      {p.has_coords === false ? <Text style={[s.cardSub, { color: colors.dangerInk }]}>{t('adminSwapNoPin', lang)}</Text> : null}
                    </TouchableOpacity>
                  ))
              }
            </ScrollView>
          </SafeAreaView>
        </KeyboardAwareForm>
      </Modal>
    </View>
  )
}

// ─── Claims Tab ─────────────────────────────────────────────────────────────

function ClaimsTab({ session }) {
  const [claims, setClaims] = useState([])
  const [loading, setLoading] = useState(true)
  const [rejectTarget, setRejectTarget] = useState(null)

  const load = useCallback(async () => {
    setLoading(true)
    const { data } = await supabase
      .from('claim_requests')
      .select('id, requester_id, requested_tier, created_at, registration_number, tax_registration_no, facilities(id, name, type, address, phone)')
      .eq('status', 'pending')
      .order('created_at')
    const rows = data ?? []
    const providerIds = [...new Set(rows.map(r => r.requester_id).filter(Boolean))]
    const facilityIds = [...new Set(rows.map(r => r.facilities?.id).filter(Boolean))]

    const [{ data: profilesData }, { data: docsData }] = await Promise.all([
      providerIds.length ? supabase.from('profiles').select('id, full_name').in('id', providerIds) : { data: [] },
      facilityIds.length ? supabase.from('provider_documents').select('id, facility_id, doc_type, document_url, status').in('facility_id', facilityIds) : { data: [] },
    ])

    const pm  = Object.fromEntries((profilesData ?? []).map(p => [p.id, p]))
    const dm  = (docsData ?? []).reduce((acc, d) => {
      if (!acc[d.facility_id]) acc[d.facility_id] = []
      acc[d.facility_id].push(d)
      return acc
    }, {})
    setClaims(rows.map(r => ({ ...r, _profile: pm[r.requester_id], _docs: dm[r.facilities?.id] ?? [] })))
    setLoading(false)
  }, [])

  useEffect(() => { load() }, [load])

  async function approve(claim) {
    const trialEnd = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString()
    const { error: err } = await supabase.from('facilities').update({
      provider_id:     claim.requester_id,
      status:          'trial',
      membership_tier: claim.requested_tier,
      trial_ends_at:   trialEnd,
      is_public:       true,
      verified:        true,
    }).eq('id', claim.facilities.id)
    if (err) { Alert.alert('Error', err.message); return }
    await Promise.all([
      supabase.from('claim_requests').update({
        status:            'approved',
        business_verified: true,
        verified_by:       session.user.id,
        verified_at:       new Date().toISOString(),
      }).eq('id', claim.id),
      supabase.from('provider_documents').update({ status: 'approved' }).eq('facility_id', claim.facilities.id),
    ])
    const { data: p } = await supabase.from('profiles').select('push_token, preferred_language').eq('id', claim.requester_id).maybeSingle()
    const lang = p?.preferred_language || 'English'
    const facilityName = claim.facilities?.name ?? 'Your facility'
    const title = t('notifClaimApprovedTitle', lang)
    const body = t('notifClaimApprovedBody', lang).replace('{name}', facilityName)
    if (p?.push_token) await sendPushNotification(p.push_token, title, body)
    await recordNotification(claim.requester_id, title, body)
    load()
  }

  async function reject(claim, reason) {
    await supabase.from('claim_requests').update({ status: 'rejected', rejection_reason: reason || null }).eq('id', claim.id)
    const { data: p } = await supabase.from('profiles').select('push_token, preferred_language').eq('id', claim.requester_id).maybeSingle()
    const lang = p?.preferred_language || 'English'
    const facilityName = claim.facilities?.name ?? 'the facility'
    const title = t('notifClaimRejectedTitle', lang)
    const body = reason
      ? t('notifClaimRejectedBodyReason', lang).replace('{name}', facilityName).replace('{reason}', reason)
      : t('notifClaimRejectedBody', lang).replace('{name}', facilityName)
    if (p?.push_token) await sendPushNotification(p.push_token, title, body)
    await recordNotification(claim.requester_id, title, body)
    load()
  }

  const DOC_LABELS = { medical_license: 'Medical License', registration_cert: 'Registration Cert', business_license: 'Business License', national_id: 'National ID' }

  if (loading) return <View style={s.center}><ActivityIndicator color={colors.primary} /></View>

  return (
    <ScrollView contentContainerStyle={s.listContent} showsVerticalScrollIndicator={false}>
      <Text style={s.sectionTitle}>Pending claims ({claims.length})</Text>
      {claims.length === 0
        ? <SectionEmpty text="No pending claim requests." />
        : claims.map(c => (
          <View key={c.id} style={s.card}>
            <Text style={s.cardTitle} numberOfLines={1}>
              {TYPE_ICONS[c.facilities?.type] ?? '🏥'} {c.facilities?.name ?? '—'}
            </Text>
            <Text style={s.cardSub}>{c.facilities?.type} · {c.requested_tier === 'pro' ? 'Pro' : 'Basic'}</Text>
            <Text style={[s.cardSub, { marginTop: 4 }]} numberOfLines={1}>{c._profile?.full_name || c.requester_id.slice(0, 8).toUpperCase()}</Text>

            {/* Business identity — what the admin cross-checks before approving. */}
            <View style={s.claimIdentity}>
              <Text style={s.claimIdentityLabel}>BUSINESS IDENTITY — VERIFY BEFORE APPROVING</Text>
              <View style={s.claimDetailRow}>
                <Text style={s.claimDetailKey}>Tax Registration No.</Text>
                <Text style={[s.claimDetailVal, s.claimDetailKey_tax]} selectable>{c.tax_registration_no || '—'}</Text>
              </View>
              <View style={s.claimDetailRow}>
                <Text style={s.claimDetailKey}>Registration No.</Text>
                <Text style={s.claimDetailVal} selectable>{c.registration_number || '—'}</Text>
              </View>
              {c.facilities?.address ? (
                <View style={s.claimDetailRow}>
                  <Text style={s.claimDetailKey}>Address</Text>
                  <Text style={s.claimDetailVal} numberOfLines={2}>{c.facilities.address}</Text>
                </View>
              ) : null}
              {c.facilities?.phone ? (
                <View style={s.claimDetailRow}>
                  <Text style={s.claimDetailKey}>Phone</Text>
                  <Text style={s.claimDetailVal} selectable>{c.facilities.phone}</Text>
                </View>
              ) : null}
            </View>

            <Text style={[s.cardSub, { fontSize: 10, marginTop: 6 }]}>
              {new Date(c.created_at).toLocaleDateString()}
            </Text>

            {c._docs.length > 0 && (
              <View style={s.docsSection}>
                <Text style={s.docsSectionLabel}>ID DOCUMENTS ({c._docs.length})</Text>
                {c._docs.map(doc => (
                  <TouchableOpacity key={doc.id} style={s.docRow} onPress={() => openSignedDoc('provider-documents', doc.document_url)}>
                    <Feather name="file-text" size={13} color={colors.primary} />
                    <Text style={s.docRowText}>{DOC_LABELS[doc.doc_type] ?? doc.doc_type}</Text>
                    <Feather name="external-link" size={12} color={colors.primary} />
                  </TouchableOpacity>
                ))}
              </View>
            )}

            <View style={[s.cardRow, { marginTop: 10, gap: 8 }]}>
              <TouchableOpacity
                style={[s.ghostBtn, { backgroundColor: colors.successLight, flex: 1 }]}
                onPress={() => Alert.alert(
                  'Approve claim',
                  `Assign ${c.facilities?.name ?? 'this facility'} to this provider with a 5-day trial?`,
                  [
                    { text: 'Cancel', style: 'cancel' },
                    { text: 'Approve', onPress: () => approve(c) },
                  ]
                )}
              >
                <Text style={[s.ghostBtnText, { color: colors.success }]}>Approve (5-day trial)</Text>
              </TouchableOpacity>
              <TouchableOpacity style={s.dangerGhostBtn} onPress={() => setRejectTarget(c)}>
                <Text style={s.dangerGhostText}>Reject</Text>
              </TouchableOpacity>
            </View>
          </View>
        ))
      }
      <RejectModal
        visible={!!rejectTarget}
        entityName={rejectTarget?.facilities?.name}
        onConfirm={reason => { reject(rejectTarget, reason); setRejectTarget(null) }}
        onCancel={() => setRejectTarget(null)}
      />
    </ScrollView>
  )
}

// ─── Providers Tab ──────────────────────────────────────────────────────────

function ProvidersTab() {
  const [pending,      setPending]      = useState([])
  const [active,       setActive]       = useState([])
  const [loading,      setLoading]      = useState(true)
  const [rejectTarget, setRejectTarget] = useState(null)

  const load = useCallback(async () => {
    setLoading(true)
    const { data } = await supabase
      .from('facilities')
      .select('id, name, type, status, membership_tier, trial_ends_at, verified, provider_id, registration_number')
      .not('provider_id', 'is', null)
      .order('name')
    const rows = data ?? []
    const ids        = [...new Set(rows.map(r => r.provider_id).filter(Boolean))]
    const facilityIds = [...new Set(rows.map(r => r.id).filter(Boolean))]

    const [{ data: profilesData }, { data: docsData }] = await Promise.all([
      ids.length        ? supabase.from('profiles').select('id, full_name').in('id', ids) : { data: [] },
      facilityIds.length ? supabase.from('provider_documents').select('id, facility_id, doc_type, document_url').in('facility_id', facilityIds) : { data: [] },
    ])

    const pm = Object.fromEntries((profilesData ?? []).map(p => [p.id, p]))
    const dm = (docsData ?? []).reduce((acc, d) => { if (!acc[d.facility_id]) acc[d.facility_id] = []; acc[d.facility_id].push(d); return acc }, {})
    const enriched = rows.map(r => ({ ...r, _profile: pm[r.provider_id], _docs: dm[r.id] ?? [] }))
    setPending(enriched.filter(f => f.status === 'pending'))
    // WRITTEN BY EXCLUSION, AND ITS CORRECTNESS LIVES IN ANOTHER FILE.
    // `!== 'pending'` means a 'draft' row (20260911, public health facilities) counts as
    // ACTIVE here. That is currently harmless ONLY because the query above is scoped
    // `.not('provider_id','is',null)` and public rows are unclaimable — which is enforced
    // by the sector branch in claim_requests_guard_insert(), not by anything on this
    // screen. If that guard is ever relaxed, ~36 draft state facilities silently appear
    // in the admin's ACTIVE providers list and nothing here points back to why.
    // Change this to an inclusion list before touching that guard.
    setActive(enriched.filter(f => f.status !== 'pending'))
    setLoading(false)
  }, [])

  useEffect(() => { load() }, [load])

  async function approve(facilityId) {
    const facility = [...pending, ...active].find(f => f.id === facilityId)
    const trialEnd = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString()
    await supabase.from('facilities').update({
      status: 'trial',
      trial_ends_at: trialEnd,
      is_public: true,
      verified: true,
    }).eq('id', facilityId)
    if (facility?.provider_id) {
      const { data: p } = await supabase.from('profiles').select('push_token, preferred_language').eq('id', facility.provider_id).maybeSingle()
      const lang = p?.preferred_language || 'English'
      const title = t('notifAppApprovedTitle', lang)
      const body = t('notifAppApprovedBody', lang).replace('{name}', facility.name)
      if (p?.push_token) await sendPushNotification(p.push_token, title, body)
      await recordNotification(facility.provider_id, title, body)
    }
    load()
  }

  async function reject(facilityId, reason) {
    const facility = [...pending, ...active].find(f => f.id === facilityId)
    await supabase.from('facilities').update({ status: 'suspended' }).eq('id', facilityId)
    if (facility?.provider_id) {
      const { data: p } = await supabase.from('profiles').select('push_token, preferred_language').eq('id', facility.provider_id).maybeSingle()
      const lang = p?.preferred_language || 'English'
      const title = t('notifAppRejectedTitle', lang)
      const body = reason
        ? t('notifAppRejectedBodyReason', lang).replace('{name}', facility.name).replace('{reason}', reason)
        : t('notifAppRejectedBody', lang).replace('{name}', facility.name)
      if (p?.push_token) await sendPushNotification(p.push_token, title, body)
      await recordNotification(facility.provider_id, title, body)
    }
    load()
  }

  async function activate(facilityId) {
    const facility = active.find(f => f.id === facilityId)
    await supabase.from('facilities').update({ status: 'active', trial_ends_at: null }).eq('id', facilityId)
    if (facility?.provider_id) {
      const { data: p } = await supabase.from('profiles').select('push_token, preferred_language').eq('id', facility.provider_id).maybeSingle()
      const lang = p?.preferred_language || 'English'
      const title = t('notifActivatedTitle', lang)
      const body = t('notifActivatedBody', lang).replace('{name}', facility.name)
      if (p?.push_token) await sendPushNotification(p.push_token, title, body)
      await recordNotification(facility.provider_id, title, body)
    }
    load()
  }

  async function suspend(facilityId) {
    const facility = active.find(f => f.id === facilityId)
    await supabase.from('facilities').update({ status: 'suspended' }).eq('id', facilityId)
    if (facility?.provider_id) {
      const { data: p } = await supabase.from('profiles').select('push_token, preferred_language').eq('id', facility.provider_id).maybeSingle()
      const lang = p?.preferred_language || 'English'
      const title = t('notifSuspendedTitle', lang)
      const body = t('notifSuspendedBody', lang).replace('{name}', facility.name)
      if (p?.push_token) await sendPushNotification(p.push_token, title, body)
      await recordNotification(facility.provider_id, title, body)
    }
    load()
  }

  async function toggleTier(facilityId, currentTier) {
    const newTier = currentTier === 'pro' ? 'basic' : 'pro'
    await supabase.from('facilities').update({ membership_tier: newTier }).eq('id', facilityId)
    load()
  }

  if (loading) return <View style={s.center}><ActivityIndicator color={colors.primary} /></View>

  const trialDaysLeft = f => f.trial_ends_at
    ? Math.max(0, Math.ceil((new Date(f.trial_ends_at) - new Date()) / 86400000))
    : null

  return (
    <ScrollView contentContainerStyle={s.listContent} showsVerticalScrollIndicator={false}>
      <Text style={s.sectionTitle}>Pending approval ({pending.length})</Text>
      {pending.length === 0
        ? <SectionEmpty text="No pending applications." />
        : pending.map(f => (
          <View key={f.id} style={s.card}>
            <Text style={s.cardTitle}>{f.name}</Text>
            <Text style={s.cardSub}>{f.type} · {f.membership_tier === 'pro' ? 'Pro' : 'Basic'}</Text>
            <Text style={[s.cardSub, { marginTop: 4 }]} numberOfLines={1}>{f._profile?.full_name || f.provider_id.slice(0, 8).toUpperCase()}</Text>
            {f.registration_number ? <Text style={[s.cardSub, { fontSize: 11, marginTop: 2 }]} numberOfLines={1}>Reg: {f.registration_number}</Text> : null}

            {f._docs.length > 0 && (
              <View style={s.docsSection}>
                <Text style={s.docsSectionLabel}>ID DOCUMENTS ({f._docs.length})</Text>
                {f._docs.map(doc => (
                  <TouchableOpacity key={doc.id} style={s.docRow} onPress={() => openSignedDoc('provider-documents', doc.document_url)}>
                    <Feather name="file-text" size={13} color={colors.primary} />
                    <Text style={s.docRowText}>{{ medical_license: 'Medical License', registration_cert: 'Registration Cert', business_license: 'Business License', national_id: 'National ID' }[doc.doc_type] ?? doc.doc_type}</Text>
                    <Feather name="external-link" size={12} color={colors.primary} />
                  </TouchableOpacity>
                ))}
              </View>
            )}

            <View style={[s.cardRow, { marginTop: 10, gap: 8 }]}>
              <TouchableOpacity style={[s.ghostBtn, { backgroundColor: colors.successLight, flex: 1 }]} onPress={() => approve(f.id)}>
                <Text style={[s.ghostBtnText, { color: colors.success }]}>Approve (5-day trial)</Text>
              </TouchableOpacity>
              <TouchableOpacity style={s.dangerGhostBtn} onPress={() => setRejectTarget(f)}>
                <Text style={s.dangerGhostText}>Reject</Text>
              </TouchableOpacity>
            </View>
          </View>
        ))
      }

      <RejectModal
        visible={!!rejectTarget}
        entityName={rejectTarget?.name}
        onConfirm={reason => { reject(rejectTarget.id, reason); setRejectTarget(null) }}
        onCancel={() => setRejectTarget(null)}
      />

      <Text style={[s.sectionTitle, { marginTop: 24 }]}>Active providers ({active.length})</Text>
      {active.length === 0
        ? <SectionEmpty text="No active providers yet." />
        : active.map(f => {
          const days = trialDaysLeft(f)
          const isTrialExpired = f.status === 'trial' && days !== null && days <= 0
          const statusPill = f.status === 'active' ? s.pillGreen : f.status === 'trial' ? s.pillOrange : s.pillRed
          const statusLabel = f.status === 'active' ? 'Active'
            : f.status === 'trial' ? (isTrialExpired ? 'Trial expired' : `Trial · ${days}d left`)
            : 'Suspended'
          return (
            <View key={f.id} style={s.card}>
              <View style={[s.cardRow, { justifyContent: 'space-between' }]}>
                <View style={{ flex: 1 }}>
                  <Text style={s.cardTitle} numberOfLines={1}>{f.name}</Text>
                  <Text style={s.cardSub}>{f.type} · {f.membership_tier === 'pro' ? 'Pro' : 'Basic'}</Text>
                </View>
                <View style={statusPill}>
                  <Text style={s.pillText}>{statusLabel}</Text>
                </View>
              </View>
              <View style={[s.cardRow, { marginTop: 10, gap: 8, flexWrap: 'wrap' }]}>
                {(f.status === 'trial' || f.status === 'suspended') && (
                  <TouchableOpacity style={[s.ghostBtn, { backgroundColor: colors.successLight }]} onPress={() => activate(f.id)}>
                    <Text style={[s.ghostBtnText, { color: colors.success }]}>Mark as Paid</Text>
                  </TouchableOpacity>
                )}
                {f.status === 'active' && (
                  <TouchableOpacity style={s.dangerGhostBtn} onPress={() => suspend(f.id)}>
                    <Text style={s.dangerGhostText}>Suspend</Text>
                  </TouchableOpacity>
                )}
                <TouchableOpacity
                  style={[s.ghostBtn, { backgroundColor: f.membership_tier === 'pro' ? '#F3F0FF' : '#FFF8E1' }]}
                  onPress={() => toggleTier(f.id, f.membership_tier)}
                >
                  <Text style={[s.ghostBtnText, { color: f.membership_tier === 'pro' ? '#7C3AED' : '#B45309' }]}>
                    {f.membership_tier === 'pro' ? 'Downgrade to Basic' : 'Upgrade to Pro'}
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          )
        })
      }
    </ScrollView>
  )
}

// ─── Users Tab ──────────────────────────────────────────────────────────────

function UsersTab() {
  const [users, setUsers] = useState([])
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    setLoading(true)
    const { data } = await supabase.from('profiles').select('id, role, full_name, preferred_language').order('role')
    setUsers(data ?? [])
    setLoading(false)
  }, [])

  useEffect(() => { load() }, [load])

  // The server decides (admin_set_user_role); a refusal is shown as a plain sentence, never the raw message.
  async function writeRole(id, newRole) {
    try {
      const { error } = await supabase.rpc('admin_set_user_role', { p_user_id: id, p_new_role: newRole })
      if (error) Alert.alert('Role not changed', userErrorMessage(error))
    } catch { Alert.alert('Role not changed', userErrorMessage(null)) }
    load()
  }

  function setRole(item, newRole) {
    const who = item.full_name || 'this user'
    const promote = newRole === 'admin'
    Alert.alert(
      promote ? `Make ${who} an admin?` : `Make ${who} a customer?`,
      promote ? 'They get full admin access: reports, partners, users and every admin tool.' : 'They lose admin access at once.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: promote ? 'Make admin' : 'Make customer', style: 'destructive', onPress: () => writeRole(item.id, newRole) },
      ],
    )
  }

  if (loading) return <View style={s.center}><ActivityIndicator color={colors.primary} /></View>

  return (
    <FlatList
      data={users}
      keyExtractor={u => u.id}
      contentContainerStyle={s.listContent}
      showsVerticalScrollIndicator={false}
      ListEmptyComponent={<SectionEmpty text="No users yet." />}
      renderItem={({ item }) => (
        <View style={s.card}>
          <Text style={s.cardTitle} numberOfLines={1}>{item.full_name || 'Unnamed user'}</Text>
          <Text style={s.cardSub} numberOfLines={1}>ID: {item.id.slice(0, 8)}…  {item.preferred_language ? `· ${item.preferred_language}` : ''}</Text>
          <View style={[s.cardRow, { marginTop: 8, alignItems: 'center' }]}>
            <View style={
              item.role === 'admin' ? s.pillPurple
              : item.role === 'provider' ? s.pillBlue
              : s.pillGrey
            }>
              <Text style={s.pillText}>{item.role}</Text>
            </View>
          </View>
          {isRoleLocked(item.role)
            ? <Text style={[s.cardSub, { marginTop: 10 }]}>{LOCK_TEXT[item.role === 'organizer' ? 'organizer' : 'provider']}</Text>
            : (
              <View style={[s.chipRow, { marginTop: 10 }]}>
                {ROLES.map(r => (
                  <TouchableOpacity
                    key={r}
                    style={[s.chip, item.role === r && s.chipActive]}
                    onPress={() => r !== item.role && setRole(item, r)}
                  >
                    <Text style={[s.chipText, item.role === r && s.chipTextActive]}>{r}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            )}
        </View>
      )}
    />
  )
}

const CHANGE_FIELD_LABELS = {
  phone: 'Phone', address: 'Address', opening_hours: 'Opening Hours',
  description: 'About', languages: 'Languages',
}

function formatVal(val) {
  if (val == null || val === '') return '(empty)'
  if (Array.isArray(val)) return val.join(', ')
  return String(val)
}

// Live languages are a list and proposed ones a comma text, so both are compared as the same set of names.
function comparable(field, val) {
  if (field !== 'languages') return String(val ?? '').trim()
  return (Array.isArray(val) ? val : String(val ?? '').split(',')).map(l => l.trim()).filter(Boolean).sort().join(', ')
}

// A field the request does not carry is not touched by an approve, so it is not a change either.
const isChanged = (field, current, proposed) =>
  proposed?.[field] !== undefined && comparable(field, current?.[field]) !== comparable(field, proposed[field])

function DiffRow({ field, current, proposed }) {
  const cur = current?.[field]
  const prop = proposed?.[field]
  return (
    <View style={s.diffRow}>
      <Text style={s.diffField}>{CHANGE_FIELD_LABELS[field] ?? field}</Text>
      <Text style={s.diffCurrent} numberOfLines={2}>{formatVal(cur)}</Text>
      <Ionicons name="arrow-forward" size={12} color={colors.textSecondary} style={{ marginHorizontal: 4 }} />
      <Text style={s.diffProposed} numberOfLines={2}>{formatVal(prop)}</Text>
    </View>
  )
}

// null when the write changed a row, else why it did not, in a sentence an admin can read. Zero rows with no error is a
// failure too: that is what a write refused by RLS looks like (see updateOrAlert).
async function saveProblem(write) {
  const inWords = message => /network request failed/i.test(message) ? 'No connection to the server.' : message
  try {
    const { data, error } = await write()
    if (!error) return data?.length ? null : 'The database changed nothing.'
    if (moderationErrorKey(error)) return 'The word filter stopped it: the text in this request has a blocked word or payment details.'
    return inWords(error.message) || 'The server refused it without saying why.'
  } catch (e) { return inWords(e?.message) || 'No answer from the server.' }
}

// Names are a help only: without them a request still shows, with the start of the provider's id.
async function providerNames(ids) {
  if (!ids.length) return {}
  try {
    const { data } = await supabase.from('profiles').select('id, full_name').in('id', ids)
    return Object.fromEntries((data ?? []).map(p => [p.id, p]))
  } catch { return {} }
}

export function ChangesTab() {
  const [requests, setRequests] = useState([])
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [actionLoading, setActionLoading] = useState(null)
  const [rejectTarget, setRejectTarget] = useState(null)

  const load = useCallback(async () => {
    setLoading(true)
    setFailed(false)
    try {
      const { data, error } = await supabase
        .from('facility_change_requests')
        .select('id, facility_id, provider_id, proposed_changes, created_at, facilities(name, phone, address, opening_hours, description, languages)')
        .eq('status', 'pending')
        .order('created_at')
      if (error) throw error
      const rows = data ?? []
      const names = await providerNames([...new Set(rows.map(r => r.provider_id).filter(Boolean))])
      setRequests(rows.map(r => ({ ...r, _provider: names[r.provider_id] })))
    } catch { setFailed(true) }
    setLoading(false)
  }, [])

  useEffect(() => { load() }, [load])

  // The decision is already saved here, so a message that cannot be sent is not a failed save.
  async function tellProvider(req, title, body) {
    try {
      const { data: p } = await supabase.from('profiles').select('push_token').eq('id', req.provider_id).maybeSingle()
      if (p?.push_token) await sendPushNotification(p.push_token, title, body)
      await recordNotification(req.provider_id, title, body)
    } catch (e) { console.warn('tellProvider failed:', e?.message) }
  }

  async function approve(req) {
    setActionLoading(req.id)
    try {
      const changes = { ...req.proposed_changes }
      if (typeof changes.languages === 'string') {
        changes.languages = changes.languages.split(',').map(l => l.trim()).filter(Boolean)
      }
      const notLive = await saveProblem(() => supabase.from('facilities').update(changes).eq('id', req.facility_id).select('id'))
      if (notLive) {
        Alert.alert('Approval not saved', `${notLive}\n\nThe request is still in the list and the provider was not told. Try again.`)
        return
      }
      const notClosed = await saveProblem(() => supabase.from('facility_change_requests').update({ status: 'approved' }).eq('id', req.id).select('id'))
      if (notClosed) {
        Alert.alert('Approval only half saved', `${notClosed}\n\nThe new details are live, but the request is still in the list and the provider was not told. Approve it again to finish.`)
        load()
        return
      }
      await tellProvider(req, 'Changes approved', `Your updates to ${req.facilities?.name ?? 'your facility'} are now live.`)
      load()
    } finally { setActionLoading(null) }
  }

  async function reject(req, reason) {
    setActionLoading(req.id)
    try {
      const notSaved = await saveProblem(() => supabase.from('facility_change_requests').update({ status: 'rejected', rejection_reason: reason || null }).eq('id', req.id).select('id'))
      if (notSaved) {
        Alert.alert('Rejection not saved', `${notSaved}\n\nThe request is still in the list and the provider was not told. Try again.`)
        return
      }
      await tellProvider(req, 'Changes not approved', reason
        ? `Your updates to ${req.facilities?.name ?? 'your facility'} were not approved: ${reason}`
        : `Your updates to ${req.facilities?.name ?? 'your facility'} were not approved. Contact us for details.`)
      load()
    } finally { setActionLoading(null) }
  }

  if (loading) return <View style={s.center}><ActivityIndicator color={colors.primary} /></View>

  if (failed) {
    return (
      <View style={[s.center, { padding: 24 }]}>
        <Text style={[s.cardTitle, { textAlign: 'center' }]}>Pending changes could not be loaded</Text>
        <Text style={[s.cardSub, { textAlign: 'center', marginTop: 4, marginBottom: 16 }]}>Check your connection and try again.</Text>
        <TouchableOpacity style={[s.ghostBtn, { minHeight: TAP, justifyContent: 'center', paddingHorizontal: 20 }]} onPress={load} accessibilityRole="button">
          <Text style={s.ghostBtnText}>Try again</Text>
        </TouchableOpacity>
      </View>
    )
  }

  return (
    <ScrollView contentContainerStyle={s.listContent} showsVerticalScrollIndicator={false}>
      <Text style={s.sectionTitle}>Pending changes ({requests.length})</Text>
      {requests.length === 0
        ? <SectionEmpty text="No pending change requests." />
        : requests.map(req => {
          const facility = req.facilities ?? {}
          const isLoading = actionLoading === req.id
          const changed = Object.keys(CHANGE_FIELD_LABELS).filter(f => isChanged(f, facility, req.proposed_changes))
          return (
            <View key={req.id} style={s.card}>
              <View style={[s.cardRow, { justifyContent: 'space-between', marginBottom: 4 }]}>
                <Text style={s.cardTitle} numberOfLines={1}>{facility.name ?? '—'}</Text>
                <Text style={s.cardSub}>{new Date(req.created_at).toLocaleDateString()}</Text>
              </View>
              <Text style={[s.cardSub, { marginBottom: 12 }]}>
                by {req._provider?.full_name || req.provider_id?.slice(0, 8)}
              </Text>
              {changed.length === 0 && <Text style={s.cardSub}>Nothing is different from what is live now.</Text>}
              {changed.map(field => (
                <DiffRow key={field} field={field} current={facility} proposed={req.proposed_changes} />
              ))}
              <View style={[s.cardRow, { marginTop: 14, gap: 8 }]}>
                <TouchableOpacity
                  style={[s.ghostBtn, { backgroundColor: colors.successLight, flex: 1 }, isLoading && { opacity: 0.5 }]}
                  onPress={() => approve(req)}
                  disabled={isLoading}
                >
                  {isLoading
                    ? <ActivityIndicator size="small" color={colors.success} />
                    : <Text style={[s.ghostBtnText, { color: colors.success }]}>Approve & go live</Text>
                  }
                </TouchableOpacity>
                <TouchableOpacity
                  style={[s.dangerGhostBtn, isLoading && { opacity: 0.5 }]}
                  onPress={() => setRejectTarget(req)}
                  disabled={isLoading}
                >
                  <Text style={s.dangerGhostText}>Reject</Text>
                </TouchableOpacity>
              </View>
            </View>
          )
        })
      }
      <RejectModal
        visible={!!rejectTarget}
        entityName={rejectTarget?.facilities?.name}
        onConfirm={reason => { reject(rejectTarget, reason); setRejectTarget(null) }}
        onCancel={() => setRejectTarget(null)}
      />
    </ScrollView>
  )
}

// ─── Credentials Tab ─────────────────────────────────────────────────────────

const CRED_LABELS = { diploma: '🎓 Diploma', certificate: '📜 Certificate' }
const DOC_TYPE_LABELS = { medical_license: 'Medical License', registration_cert: 'Registration Cert', business_license: 'Business License', national_id: 'National ID' }

function CredentialsTab() {
  const [credentials, setCredentials]   = useState([])
  const [loading, setLoading]           = useState(true)
  const [actionLoading, setActionLoading] = useState(null)
  const [rejectTarget, setRejectTarget] = useState(null)

  const load = useCallback(async () => {
    setLoading(true)
    const { data } = await supabase
      .from('provider_credentials')
      .select('id, facility_id, provider_id, cred_type, title, institution, year, document_url, created_at, facilities(name, type)')
      .eq('status', 'pending')
      .order('created_at')
    const rows = data ?? []
    const ids = [...new Set(rows.map(r => r.provider_id).filter(Boolean))]
    const { data: profilesData } = ids.length
      ? await supabase.from('profiles').select('id, full_name').in('id', ids)
      : { data: [] }
    const pm = Object.fromEntries((profilesData ?? []).map(p => [p.id, p]))
    setCredentials(rows.map(r => ({ ...r, _provider: pm[r.provider_id] })))
    setLoading(false)
  }, [])

  useEffect(() => { load() }, [load])

  async function approve(cred) {
    setActionLoading(cred.id)
    await supabase.from('provider_credentials').update({ status: 'approved' }).eq('id', cred.id)
    const { data: p } = await supabase.from('profiles')
      .select('push_token, preferred_language').eq('id', cred.provider_id).maybeSingle()
    const lang  = p?.preferred_language || 'English'
    const title = t('notifCredApprovedTitle', lang)
    const body  = t('notifCredApprovedBody', lang).replace('{title}', cred.title || '')
    if (p?.push_token) await sendPushNotification(p.push_token, title, body)
    await recordNotification(cred.provider_id, title, body)
    setActionLoading(null)
    load()
  }

  async function reject(cred, reason) {
    setActionLoading(cred.id)
    await supabase.from('provider_credentials').update({ status: 'rejected', rejection_reason: reason || null }).eq('id', cred.id)
    const { data: p } = await supabase.from('profiles').select('push_token').eq('id', cred.provider_id).maybeSingle()
    const title = 'Credential not approved'
    const body = reason
      ? `Your ${cred.cred_type} "${cred.title}" was not approved: ${reason}`
      : `Your ${cred.cred_type} "${cred.title}" was not approved. Contact us for details.`
    if (p?.push_token) await sendPushNotification(p.push_token, title, body)
    await recordNotification(cred.provider_id, title, body)
    setActionLoading(null)
    load()
  }

  if (loading) return <View style={s.center}><ActivityIndicator color={colors.primary} /></View>

  return (
    <ScrollView contentContainerStyle={s.listContent} showsVerticalScrollIndicator={false}>
      <Text style={s.sectionTitle}>Pending credentials ({credentials.length})</Text>
      {credentials.length === 0
        ? <SectionEmpty text="No pending credentials." />
        : credentials.map(cred => {
          const isLoading = actionLoading === cred.id
          return (
            <View key={cred.id} style={s.card}>
              <View style={[s.cardRow, { justifyContent: 'space-between', marginBottom: 2 }]}>
                <Text style={s.cardTitle} numberOfLines={1}>{CRED_LABELS[cred.cred_type] ?? cred.cred_type} — {cred.title}</Text>
              </View>
              <Text style={s.cardSub}>{cred.institution}{cred.year ? ` · ${cred.year}` : ''}</Text>
              <Text style={[s.cardSub, { marginTop: 2 }]}>{TYPE_ICONS[cred.facilities?.type] ?? '🏥'} {cred.facilities?.name ?? '—'}</Text>
              <Text style={[s.cardSub, { marginTop: 2 }]}>Provider: {cred._provider?.full_name ?? cred.provider_id?.slice(0, 8)}</Text>
              <Text style={[s.cardSub, { fontSize: 10, marginTop: 2 }]}>{new Date(cred.created_at).toLocaleDateString()}</Text>

              {cred.document_url ? (
                <TouchableOpacity style={[s.docRow, { marginTop: 8 }]} onPress={() => openSignedDoc('provider-credentials', cred.document_url)}>
                  <Feather name="file-text" size={13} color={colors.primary} />
                  <Text style={s.docRowText}>View document</Text>
                  <Feather name="external-link" size={12} color={colors.primary} />
                </TouchableOpacity>
              ) : null}

              <View style={[s.cardRow, { marginTop: 12, gap: 8 }]}>
                <TouchableOpacity
                  style={[s.ghostBtn, { backgroundColor: colors.successLight, flex: 1 }, isLoading && { opacity: 0.5 }]}
                  onPress={() => approve(cred)}
                  disabled={isLoading}
                >
                  {isLoading
                    ? <ActivityIndicator size="small" color={colors.success} />
                    : <Text style={[s.ghostBtnText, { color: colors.success }]}>Approve</Text>
                  }
                </TouchableOpacity>
                <TouchableOpacity
                  style={[s.dangerGhostBtn, isLoading && { opacity: 0.5 }]}
                  onPress={() => setRejectTarget(cred)}
                  disabled={isLoading}
                >
                  <Text style={s.dangerGhostText}>Reject</Text>
                </TouchableOpacity>
              </View>
            </View>
          )
        })
      }
      <RejectModal
        visible={!!rejectTarget}
        entityName={rejectTarget?.title}
        onConfirm={reason => { reject(rejectTarget, reason); setRejectTarget(null) }}
        onCancel={() => setRejectTarget(null)}
      />
    </ScrollView>
  )
}

// ─── Broadcast Tab ──────────────────────────────────────────────────────────

function BroadcastTab({ lang }) {
  const [title, setTitle]   = useState('')
  const [body, setBody]     = useState('')
  const [target, setTarget] = useState('all')
  const [sending, setSending] = useState(false)
  const [result, setResult] = useState(null)
  const [error, setError]   = useState(null)
  const [test, setTest]     = useState(defaultTestSend)
  const reqId = useRef(null)

  async function send() {
    if (!title.trim() || !body.trim()) { setError('Title and message are required.'); return }
    setSending(true)
    setError(null)
    setResult(null)

    if (!reqId.current) reqId.current = newUuid()
    const res = await invokeAdminPush({ kind: 'broadcast', request_id: reqId.current, target, title: title.trim(), body: body.trim(), test })
    setSending(false)
    if (res.code) { setError(t('adminPushError', lang).replace('{error}', res.code)); return }
    reqId.current = null
    setResult(pushResultLine(res.data, lang))
  }

  return (
    <ScrollView contentContainerStyle={s.tabContent} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
      <Text style={s.sectionTitle}>Broadcast notification</Text>

      <Field label="Title">
        <TextInput
          style={s.input}
          value={title}
          onChangeText={v => { setTitle(v); setResult(null); reqId.current = null }}
          placeholder="e.g. Duty pharmacy update"
          placeholderTextColor={colors.textSecondary}
          maxLength={100}
        />
      </Field>

      <Field label="Message">
        <TextInput
          style={[s.input, { minHeight: 90, textAlignVertical: 'top' }]}
          value={body}
          onChangeText={v => { setBody(v); setResult(null); reqId.current = null }}
          placeholder="Enter your message…"
          placeholderTextColor={colors.textSecondary}
          multiline
          maxLength={300}
        />
      </Field>

      <Text style={[s.fieldLabel, { marginBottom: 8 }]}>Send to</Text>
      <View style={[s.chipRow, { marginBottom: 20 }]}>
        {[
          { key: 'all',       label: 'All users'  },
          { key: 'customers', label: 'Customers'  },
          { key: 'providers', label: 'Providers'  },
        ].map(opt => (
          <TouchableOpacity
            key={opt.key}
            style={[s.chip, target === opt.key && s.chipActive]}
            onPress={() => { setTarget(opt.key); setResult(null); reqId.current = null }}
          >
            <Text style={[s.chipText, target === opt.key && s.chipTextActive]}>{opt.label}</Text>
          </TouchableOpacity>
        ))}
      </View>

      <TestSendSwitch value={test} onChange={v => { setTest(v); setResult(null); reqId.current = null }} lang={lang} disabled={sending} />

      {error ? <Text style={[s.errorText, { color: colors.dangerInk, textAlign: 'left' }]}>{error}</Text> : null}

      {result ? (
        <View style={[s.broadcastResult, !result.ok && { backgroundColor: colors.accentLight }]}>
          <Ionicons name={result.ok ? 'checkmark-circle' : 'alert-circle'} size={20} color={result.ok ? colors.success : colors.accent} />
          <Text style={[s.broadcastResultText, !result.ok && { color: colors.textPrimary }]}>
            {result.text}
          </Text>
        </View>
      ) : null}

      <TouchableOpacity
        style={[s.primaryBtn, (!title.trim() || !body.trim() || sending) && s.primaryBtnDisabled]}
        onPress={send}
        disabled={!title.trim() || !body.trim() || sending}
      >
        {sending
          ? <ActivityIndicator color="#fff" />
          : <Text style={s.primaryBtnText}>Send broadcast</Text>
        }
      </TouchableOpacity>

      {!test && (
        <Text style={s.broadcastNote}>
          Sends an in-app notification to all matching users, plus a push notification to those with push enabled.
        </Text>
      )}
    </ScrollView>
  )
}

// ─── Events Tab ─────────────────────────────────────────────────────────────

function eventStatusColor(status) {
  if (status === 'approved') return colors.success
  if (status === 'rejected') return colors.danger
  if (status === 'pending')  return '#C2410C'
  return colors.textSecondary
}

// Admin UI is English-only throughout — no t() here.
const EVENT_CATEGORIES = [
  { key: 'music',     label: 'Music' },
  { key: 'nightlife', label: 'Nightlife' },
  { key: 'sports',    label: 'Sports' },
  { key: 'arts',      label: 'Arts' },
  { key: 'family',    label: 'Family' },
  { key: 'other',     label: 'Other' },
]

function eventCategoryLabel(key) {
  // 'concert'/'festival' linger until the narrow migration folds them into music.
  if (key === 'concert' || key === 'festival') return 'Music'
  return EVENT_CATEGORIES.find(c => c.key === key)?.label ?? 'Other'
}

// Events 2A: "Gizle" asks first and stores why. Defined outside EventsTab so typing in the list never remounts it.
function HideEventModal({ event, onConfirm, onCancel }) {
  const [kind, setKind] = useState('iptal')
  const [busy, setBusy] = useState(false)
  // The Modal draws under Android's navigation bar; without the inset Cancel and Gizle sit half behind it (seen on the S20, 20 Dec).
  const { bottom } = useSafeAreaInsets()
  useEffect(() => { if (event) { setKind('iptal'); setBusy(false) } }, [event])
  async function confirm() { setBusy(true); await onConfirm(event, kind); setBusy(false) }
  return (
    <Modal visible={event != null} transparent animationType="fade" onRequestClose={onCancel}>
      <TouchableOpacity style={s.rejectOverlay} activeOpacity={1} onPress={busy ? undefined : onCancel}>
        <TouchableOpacity style={[s.rejectSheet, { paddingBottom: 36 + bottom }]} activeOpacity={1}>
          <Text style={s.rejectTitle}>Hide "{event?.title}"?</Text>
          <Text style={s.rejectSub}>It stops showing in the app. You can show it again from Gizlenen. Why?</Text>
          {HIDE_KINDS.map(k => (
            <TouchableOpacity key={k.key} onPress={() => setKind(k.key)} style={[s.cardRow, { paddingVertical: 10 }]}
              accessibilityRole="radio" accessibilityState={{ checked: kind === k.key }}>
              <Ionicons name={kind === k.key ? 'radio-button-on' : 'radio-button-off'} size={22} color={kind === k.key ? colors.primary : colors.textSecondary} />
              <Text style={[s.cardTitle, { marginLeft: 10 }]}>{k.label}</Text>
            </TouchableOpacity>
          ))}
          <View style={s.rejectBtnRow}>
            <TouchableOpacity style={s.rejectCancelBtn} onPress={onCancel} disabled={busy}>
              <Text style={s.rejectCancelText}>Cancel</Text>
            </TouchableOpacity>
            <TouchableOpacity style={s.rejectConfirmBtn} onPress={confirm} disabled={busy}>
              <Text style={s.rejectConfirmText}>{busy ? 'Hiding…' : 'Gizle'}</Text>
            </TouchableOpacity>
          </View>
        </TouchableOpacity>
      </TouchableOpacity>
    </Modal>
  )
}

function HiddenLine({ hide, names }) {
  const who = hide.legacy ? 'database (migration)' : (names[hide.by] || 'admin')
  const when = hide.legacy ? hide.text.replace(/^.*hidden /, '') : eventWhen(hide.at.toISOString())
  return (
    <Text style={[s.cardSub, { color: colors.danger, marginTop: 6 }]}>
      Hidden: {hide.label} · {when} · {who}
    </Text>
  )
}

const EVENT_FILTERS = [
  { key: 'pending', label: 'Pending' },
  { key: 'approved', label: 'Approved' },
  { key: 'hidden', label: 'Gizlenen' },
  { key: 'rejected', label: 'Rejected' },
  { key: 'all', label: 'All' },
]
const EVENT_COLS = 'id, title, description, organizer_name, start_date, end_date, location, location_url, images, category, status, rejection_reason, created_at, source'
const UP_LIMIT = 300
const PAST_LIMIT = 100

function eventWhen(iso) {
  const d = new Date(iso)
  return `${d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })} ${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`
}

function EventDetailModal({ event, visible, onClose, onApprove, onReject, onDelete, onSetCategory, onRemove, onDeleteNow }) {
  if (!event) return null
  const act = eventRowActions(event)

  const fmt = (iso, withTime) => iso
    ? new Date(iso).toLocaleString('en-GB', {
        day: 'numeric', month: 'short', year: 'numeric',
        ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}),
      })
    : '—'

  const images = event.images || []

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
        <View style={s.modalHeader}>
          <TouchableOpacity onPress={onClose}>
            <Ionicons name="chevron-down" size={24} color={colors.textSecondary} />
          </TouchableOpacity>
          <Text style={s.modalTitle} numberOfLines={1}>Event review</Text>
          <View style={{ width: 24 }} />
        </View>

        <ScrollView contentContainerStyle={s.modalBody} showsVerticalScrollIndicator={false}>
          <View style={[s.pillGrey, { backgroundColor: eventStatusColor(event.status) + '20', marginBottom: 14 }]}>
            <Text style={[s.pillText, { color: eventStatusColor(event.status) }]}>{event.status}</Text>
          </View>

          <Text style={[s.cardTitle, { fontSize: 20, marginBottom: 18 }]}>{event.title}</Text>

          <Text style={s.sectionTitle}>Photos ({images.length})</Text>
          {images.length > 0 ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 20 }}>
              {images.map((uri, i) => (
                <TouchableOpacity key={i} activeOpacity={0.9} onPress={() => Linking.openURL(uri)}>
                  <Image
                    source={{ uri }}
                    style={{ width: 220, height: 150, borderRadius: 12, marginRight: 10, backgroundColor: colors.border }}
                    resizeMode="cover"
                  />
                </TouchableOpacity>
              ))}
            </ScrollView>
          ) : (
            <Text style={[s.cardSub, { marginBottom: 20 }]}>No images attached.</Text>
          )}

          <Text style={s.sectionTitle}>Organiser</Text>
          <View style={[s.card, { marginBottom: 20 }]}>
            <Text style={s.cardTitle}>{event.organizer_name || '—'}</Text>
            <Text style={s.cardSub}>Account: {event.profiles?.full_name || 'Unknown'}</Text>
            {event.profiles?.phone ? (
              <TouchableOpacity onPress={() => Linking.openURL(`tel:${event.profiles.phone}`)} style={{ marginTop: 6 }}>
                <Text style={[s.cardSub, { color: colors.primary }]}>📞 {event.profiles.phone}</Text>
              </TouchableOpacity>
            ) : null}
            <Text style={[s.cardSub, { marginTop: 6 }]}>Submitted: {fmt(event.created_at, true)}</Text>
          </View>

          <Text style={s.sectionTitle}>Category</Text>
          <View style={[s.chipRow, { marginBottom: 20 }]}>
            {EVENT_CATEGORIES.map(c => {
              const active = eventCategoryLabel(event.category) === c.label
              return (
                <TouchableOpacity
                  key={c.key}
                  style={[s.chip, active && s.chipActive]}
                  onPress={() => onSetCategory(event.id, c.key)}
                >
                  <Text style={[s.chipText, active && s.chipTextActive]}>{c.label}</Text>
                </TouchableOpacity>
              )
            })}
          </View>

          <Text style={s.sectionTitle}>When</Text>
          <View style={[s.card, { marginBottom: 20 }]}>
            <Text style={s.cardSub}>Starts: <Text style={{ color: colors.textPrimary }}>{fmt(event.start_date, true)}</Text></Text>
            <Text style={[s.cardSub, { marginTop: 6 }]}>Ends: <Text style={{ color: colors.textPrimary }}>{fmt(event.end_date, true)}</Text></Text>
          </View>

          <Text style={s.sectionTitle}>Where</Text>
          <View style={[s.card, { marginBottom: 20 }]}>
            <Text style={s.cardSub}>{event.location || 'No location given.'}</Text>
            {event.location_url ? (
              <TouchableOpacity onPress={() => Linking.openURL(event.location_url)} style={{ marginTop: 8 }}>
                <Text style={[s.cardSub, { color: colors.primary }]}>🗺️  Open in Maps</Text>
              </TouchableOpacity>
            ) : null}
          </View>

          <Text style={s.sectionTitle}>Description</Text>
          <View style={[s.card, { marginBottom: 20 }]}>
            <Text style={[s.cardSub, { lineHeight: 20 }]}>{event.description || '—'}</Text>
          </View>

          {event.status === 'rejected' && event.rejection_reason ? (
            <>
              <Text style={s.sectionTitle}>Rejection reason</Text>
              <View style={[s.card, { marginBottom: 20 }]}>
                <Text style={[s.cardSub, { color: colors.danger }]}>{event.rejection_reason}</Text>
              </View>
            </>
          ) : null}

          <View style={[s.rowActions, { marginLeft: 0, marginTop: 4 }]}>
            {act.approve && (
              <TouchableOpacity style={s.ghostBtn} onPress={() => onApprove(event.id)}>
                <Text style={s.ghostBtnText}>Approve</Text>
              </TouchableOpacity>
            )}
            {act.reject && (
              <TouchableOpacity style={s.dangerGhostBtn} onPress={() => onReject(event)}>
                <Text style={s.dangerGhostText}>Reject</Text>
              </TouchableOpacity>
            )}
            {act.directDelete && (
              <TouchableOpacity style={s.dangerGhostBtn} onPress={() => onDelete(event.id)}>
                <Text style={s.dangerGhostText}>Delete</Text>
              </TouchableOpacity>
            )}
            {act.organiser && <OrganiserAdminRowActions item={event} remove={act.remove} onRemove={onRemove} onDeleteNow={onDeleteNow} />}
          </View>
        </ScrollView>
      </SafeAreaView>
    </Modal>
  )
}

export function EventsTab({ openAt }) {
  const [events, setEvents] = useState([])
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState('pending')
  const [query, setQuery] = useState('')
  const [term, setTerm] = useState('')
  const [shown, setShown] = useState(null)
  const [hiderNames, setHiderNames] = useState({})
  const [rejectTarget, setRejectTarget] = useState(null)
  const [detailTarget, setDetailTarget] = useState(null)
  const [hideTarget, setHideTarget] = useState(null)
  const [removeT, setRemoveT] = useState(null)
  const [deleteT, setDeleteT] = useState(null)
  const [sheetBusy, setSheetBusy] = useState(false)
  const [notices, setNotices] = useState([])
  const noticeId = useRef(0)
  const listRef = useRef(null)
  const seenOpenAt = useRef(openAt)
  const [reviewKey, setReviewKey] = useState(0)   // bumped when this tab's own sheet finished or was closed anyway: the organiser list above reads again
  useOrganiserSheetBack(!!removeT || !!deleteT, sheetBusy, () => { setRemoveT(null); setDeleteT(null) })
  const rowActions = item => eventRowActions(item, { hideable: canHide(item), showable: canShow(item), hidden: isHiddenEvent(item) })
  const openRemove = ev => { setDetailTarget(null); setRemoveT({ live: true, id: ev.id, title: ev.title }) }
  const openDeleteNow = ev => { setDetailTarget(null); setDeleteT({ id: ev.id, title: ev.title }) }

  useEffect(() => {
    const id = setTimeout(() => setTerm(query.trim()), 300)
    return () => clearTimeout(id)
  }, [query])

  const load = useCallback(async () => {
    setLoading(true)
    const or = searchOr(term)
    const base = () => {
      let q = supabase.from('events').select(EVENT_COLS, { count: 'exact' })
      if (or) q = q.or(or)
      return q
    }
    const nowIso = new Date().toISOString()
    const scoped = () => {
      const q = base()
      if (filter === 'hidden' || filter === 'rejected') return q.eq('status', 'rejected')
      return filter === 'all' ? q : q.eq('status', filter)
    }
    // Three reads: not started yet, started but still running, started. The last two overlap; each row is kept once.
    const [up, running, past] = await Promise.all([
      scoped().gte('start_date', nowIso).order('start_date', { ascending: true }).limit(UP_LIMIT),
      scoped().lt('start_date', nowIso).gte('end_date', nowIso).order('start_date', { ascending: true }).limit(UP_LIMIT),
      scoped().lt('start_date', nowIso).order('start_date', { ascending: false }).limit(PAST_LIMIT),
    ])
    const seen = new Set()
    let rows = [...(up.data ?? []), ...(running.data ?? []), ...(past.data ?? [])].filter(e => !seen.has(e.id) && seen.add(e.id))
    const total = (up.count ?? 0) + (past.count ?? 0)
    const received = rows.length
    if (filter === 'hidden') rows = rows.filter(isHiddenEvent)
    if (filter === 'rejected') rows = rows.filter(e => !isHiddenEvent(e))
    // The server wildcard is loose on Turkish letters; this keeps only real matches.
    if (term) rows = rows.filter(e => searchMatch([e.title, e.organizer_name, e.location].filter(Boolean).join(' '), term))
    // organizer_id is private; admins get contact through the admin-only RPC
    let byEvent = {}
    if (rows.length) {
      const { data: orgs } = await supabase.rpc('admin_event_organizers', { p_ids: rows.map(e => e.id) })
      byEvent = Object.fromEntries((orgs ?? []).map(o => [o.event_id, { full_name: o.full_name, phone: o.phone }]))
    }
    const hiders = [...new Set(rows.map(e => parseHide(e.rejection_reason)?.by).filter(Boolean))]
    if (hiders.length) {
      const { data: ps } = await supabase.from('profiles').select('id, full_name').in('id', hiders)
      setHiderNames(Object.fromEntries((ps ?? []).map(p => [p.id, p.full_name])))
    }
    setEvents(rows.map(e => ({ ...e, profiles: byEvent[e.id] ?? null })))
    setShown(total > received ? { received, total } : null)
    setLoading(false)
  }, [filter, term])

  useEffect(() => { load() }, [load])

  // The alert was tapped while this tab was already open: nothing remounts (a running decision must survive), so read the organiser list again and show it.
  useEffect(() => {
    if (openAt === seenOpenAt.current) return
    seenOpenAt.current = openAt
    setReviewKey(k => k + 1)
    listRef.current?.scrollToOffset({ offset: 0, animated: false })
  }, [openAt])

  // Every result line of this tab goes through here: a sticky one (a warning) stays until dismissed, whatever comes after it; a normal one never removes a warning.
  const addNotice = useCallback(n => {
    const id = ++noticeId.current
    setNotices(list => [{ message: n.message, sticky: n.sticky === true, id }, ...list.filter(x => x.sticky)])
  }, [])

  // "Close anyway" on a stuck Remove / Delete: the sheet is shut, both lists read again, then a sticky line from a fresh read
  function closedAnyway(target) {
    load(); setReviewKey(k => k + 1)
    closeAnywayNotice(supabase, target).then(r => addNotice({ message: r.message, sticky: true }))
  }

  async function hideEvent(ev, kind) {
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) { Alert.alert('Could not hide', 'No signed-in session.'); return }
    const { error } = await supabase.from('events')
      .update({ status: 'rejected', rejection_reason: buildHideReason(kind, new Date(), user.id) })
      .eq('id', ev.id).eq('status', 'approved')
    if (error) { Alert.alert('Could not hide', error.message); return }
    setHideTarget(null)
    setDetailTarget(null)
    load()
  }

  function showEvent(ev) {
    Alert.alert(`Show "${ev.title}" again?`, 'It shows in the app again.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Göster', onPress: async () => {
        const { error } = await supabase.from('events').update({ status: 'approved', rejection_reason: null }).eq('id', ev.id).eq('status', 'rejected')
        if (error) { Alert.alert('Could not show', error.message); return }
        setDetailTarget(null)
        load()
      } },
    ])
  }

  async function approve(id) {
    await supabase.from('events').update({ status: 'approved', rejection_reason: null }).eq('id', id)
    setDetailTarget(null)
    load()
  }

  async function reject(id, reason) {
    await supabase.from('events').update({ status: 'rejected', rejection_reason: reason || 'Does not meet guidelines.' }).eq('id', id)
    setRejectTarget(null)
    load()
  }

  async function setCategory(id, category) {
    await supabase.from('events').update({ category }).eq('id', id)
    setDetailTarget(prev => (prev && prev.id === id ? { ...prev, category } : prev))
    load()
  }

  async function deleteEvent(id) {
    Alert.alert('Delete event?', 'This cannot be undone.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: async () => { await supabase.from('events').delete().eq('id', id); setDetailTarget(null); load() } },
    ])
  }

  const { up, past } = splitByDate(events, Date.now())
  const listData = [
    ...(up.length ? [{ _h: `Upcoming (${up.length})` }, ...up] : []),
    ...(past.length ? [{ _h: `Past (${past.length})` }, ...past] : []),
  ]

  return (
    <View style={{ flex: 1 }}>
          {notices.length > 0 && (
            <ScrollView style={{ flexGrow: 0, flexShrink: 0, maxHeight: 132 }} contentContainerStyle={{ paddingBottom: 8 }} persistentScrollbar keyboardShouldPersistTaps="handled">
              {notices.filter(n => n.sticky).length > 1 && <Text style={[s.cardSub, { marginTop: 8 }]}>{`${notices.filter(n => n.sticky).length} warnings`}</Text>}
              {notices.map(n => <OrganiserNotice key={n.id} notice={n} onDismiss={() => setNotices(list => list.filter(x => x.id !== n.id))} />)}
            </ScrollView>
          )}
          <FlatList
            ref={listRef}
            data={loading ? [] : listData}
            keyExtractor={e => e.id ?? e._h}
            contentContainerStyle={[s.listContent, EVENTS_ORGANISER && { paddingBottom: 120 }]}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            ListHeaderComponent={
              <>
                {EVENTS_ORGANISER && <EventsOrganiserSettings />}
                {EVENTS_ORGANISER && <OrganiserReviewList reloadKey={reviewKey} parentBusy={!!removeT || !!deleteT} onNotice={addNotice} />}
                {EVENTS_ORGANISER && <EventsPlaceTools />}
                <View style={[s.chipRow, { marginBottom: 10 }]}>
                  {EVENT_FILTERS.map(f => (
                    <TouchableOpacity key={f.key} style={[s.chip, filter === f.key && s.chipActive]} onPress={() => setFilter(f.key)}>
                      <Text style={[s.chipText, filter === f.key && s.chipTextActive]}>{f.label}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
                <TextInput
                  style={[s.input, { marginBottom: 12 }]}
                  value={query}
                  onChangeText={setQuery}
                  placeholder="Search: event, venue, town"
                  placeholderTextColor={colors.textSecondary}
                  returnKeyType="search"
                  autoCorrect={false}
                  clearButtonMode="while-editing"
                  accessibilityLabel="Search events"
                />
                {shown && (
                  <Text style={[s.cardSub, { marginBottom: 8 }]}>Showing {shown.received} of {shown.total}. Search to narrow.</Text>
                )}
              </>
            }
            ListEmptyComponent={loading
              ? <View style={s.center}><ActivityIndicator color={colors.primary} /></View>
              : <SectionEmpty text={term ? `No events match "${term}".` : filter === 'hidden' ? 'No hidden events.' : `No ${filter} events.`} />}
            renderItem={({ item }) => item._h ? (
              <Text style={[s.sectionTitle, { marginTop: 8 }]}>{item._h}</Text>
            ) : (
              <View style={s.card}>
                <TouchableOpacity
                  activeOpacity={0.7}
                  onPress={() => setDetailTarget(item)}
                  style={[s.cardRow, { justifyContent: 'space-between', alignItems: 'flex-start' }]}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={s.cardTitle} numberOfLines={2}>{item.title}</Text>
                    <Text style={s.cardSub}>{item.organizer_name || item.profiles?.full_name || 'Unknown organiser'}</Text>
                    {item.start_date && (
                      <Text style={[s.cardSub, { marginTop: 2 }]}>
                        {eventWhen(item.start_date)}
                        {' · '}{eventCategoryLabel(item.category)}
                      </Text>
                    )}
                    {item.location ? <Text style={[s.cardSub, { marginTop: 2 }]} numberOfLines={1}>{item.location}</Text> : null}
                    <Text style={[s.cardSub, { color: colors.primary, marginTop: 4 }]}>Tap to review details ›</Text>
                  </View>
                  <View style={[s.pillGrey, { backgroundColor: eventStatusColor(item.status) + '20', marginLeft: 8 }]}>
                    <Text style={[s.pillText, { color: eventStatusColor(item.status) }]}>{item.status}</Text>
                  </View>
                </TouchableOpacity>

                {isHiddenEvent(item) ? (
                  <HiddenLine hide={parseHide(item.rejection_reason)} names={hiderNames} />
                ) : item.status === 'rejected' && item.rejection_reason ? (
                  <Text style={[s.cardSub, { color: colors.danger, marginTop: 6 }]}>Reason: {item.rejection_reason}</Text>
                ) : null}

                <View style={[s.rowActions, { marginTop: 10, marginLeft: 0 }]}>
                  {rowActions(item).hide && (
                    <TouchableOpacity style={s.ghostBtn} onPress={() => setHideTarget(item)} accessibilityLabel={`Hide ${item.title}`}>
                      <Text style={s.ghostBtnText}>Gizle</Text>
                    </TouchableOpacity>
                  )}
                  {rowActions(item).show && (
                    <TouchableOpacity style={s.ghostBtn} onPress={() => showEvent(item)} accessibilityLabel={`Show ${item.title}`}>
                      <Text style={s.ghostBtnText}>Göster</Text>
                    </TouchableOpacity>
                  )}
                  {rowActions(item).approve && (
                    <TouchableOpacity style={s.ghostBtn} onPress={() => approve(item.id)}>
                      <Text style={s.ghostBtnText}>Approve</Text>
                    </TouchableOpacity>
                  )}
                  {rowActions(item).reject && (
                    <TouchableOpacity style={s.dangerGhostBtn} onPress={() => setRejectTarget(item)}>
                      <Text style={s.dangerGhostText}>Reject</Text>
                    </TouchableOpacity>
                  )}
                  {rowActions(item).directDelete && (
                    <TouchableOpacity style={s.dangerGhostBtn} onPress={() => deleteEvent(item.id)}>
                      <Text style={s.dangerGhostText}>Delete</Text>
                    </TouchableOpacity>
                  )}
                  {rowActions(item).organiser && <OrganiserAdminRowActions item={item} remove={rowActions(item).remove} onRemove={openRemove} onDeleteNow={openDeleteNow} />}
                </View>
              </View>
            )}
          />

      <EventDetailModal
        event={detailTarget}
        visible={!!detailTarget}
        onClose={() => setDetailTarget(null)}
        onApprove={approve}
        onReject={ev => { setDetailTarget(null); setRejectTarget(ev) }}
        onDelete={deleteEvent}
        onSetCategory={setCategory}
        onRemove={openRemove}
        onDeleteNow={openDeleteNow}
      />

      <OrganiserRemoveSheet visible={!!removeT} target={removeT} onClose={() => setRemoveT(null)} onBusy={setSheetBusy}
        onDone={(message, o) => { setRemoveT(null); addNotice({ message, sticky: o?.sticky === true }); load(); setReviewKey(k => k + 1) }} onClosedAnyway={closedAnyway} />
      <OrganiserDeleteSheet visible={!!deleteT} target={deleteT} onClose={() => setDeleteT(null)} onBusy={setSheetBusy}
        onDone={(message, o) => { setDeleteT(null); addNotice({ message, sticky: o?.sticky === true }); load(); setReviewKey(k => k + 1) }} onClosedAnyway={closedAnyway} />

      <HideEventModal event={hideTarget} onConfirm={hideEvent} onCancel={() => setHideTarget(null)} />

      <RejectModal
        visible={!!rejectTarget}
        entityName={rejectTarget?.title}
        onConfirm={reason => reject(rejectTarget.id, reason)}
        onCancel={() => setRejectTarget(null)}
      />
    </View>
  )
}

// ─── Properties Tab ─────────────────────────────────────────────────────────

function PropertiesTab() {
  const [properties, setProperties] = useState([])
  const [loading, setLoading]       = useState(true)
  const [filter, setFilter]         = useState('pending')
  const [rejectTarget, setRejectTarget] = useState(null)

  const load = useCallback(async () => {
    setLoading(true)
    const { data } = await supabase
      .from('properties')
      .select('*, estate_agents(full_name, phone)')
      .eq('status', filter)
      .order('created_at', { ascending: false })
    setProperties(data || [])
    setLoading(false)
  }, [filter])

  useEffect(() => { load() }, [load])

  async function approve(id) {
    await supabase.from('properties').update({ status: 'active', rejection_reason: null }).eq('id', id)
    load()
  }

  async function reject(id, reason) {
    await supabase.from('properties').update({ status: 'rejected', rejection_reason: reason }).eq('id', id)
    setRejectTarget(null)
    load()
  }

  const CURRENCIES = { GBP: '£', TRY: '₺', EUR: '€' }

  return (
    <View style={{ flex: 1 }}>
      <View style={s.chipRow}>
        {['pending', 'active', 'rejected', 'archived'].map(f => (
          <TouchableOpacity key={f} style={[s.chip, filter === f && s.chipActive]} onPress={() => setFilter(f)}>
            <Text style={[s.chipText, filter === f && s.chipTextActive]}>{f.charAt(0).toUpperCase() + f.slice(1)}</Text>
          </TouchableOpacity>
        ))}
      </View>
      {loading
        ? <ActivityIndicator size="large" color={colors.primary} style={{ marginTop: 40 }} />
        : (
          <FlatList
            data={properties}
            keyExtractor={i => i.id}
            contentContainerStyle={s.listContent}
            ListEmptyComponent={<SectionEmpty text={`No ${filter} listings.`} />}
            renderItem={({ item }) => {
              const sym = CURRENCIES[item.currency] || item.currency
              return (
                <View style={s.card}>
                  <Text style={s.cardTitle} numberOfLines={2}>{item.title}</Text>
                  <Text style={s.cardSub}>{item.property_type} · {item.intent} · {sym}{Number(item.price).toLocaleString()}</Text>
                  <Text style={s.cardSub}>Agent: {item.estate_agents?.full_name || '—'} · {item.district}</Text>
                  {item.rejection_reason && <Text style={[s.cardSub, { color: colors.danger }]}>Reason: {item.rejection_reason}</Text>}
                  {filter === 'pending' && (
                    <View style={s.rowActions}>
                      <TouchableOpacity style={s.ghostBtn} onPress={() => approve(item.id)}>
                        <Text style={s.ghostBtnText}>Approve</Text>
                      </TouchableOpacity>
                      <TouchableOpacity style={s.dangerGhostBtn} onPress={() => setRejectTarget(item)}>
                        <Text style={s.dangerGhostText}>Reject</Text>
                      </TouchableOpacity>
                    </View>
                  )}
                </View>
              )
            }}
          />
        )
      }
      <RejectModal
        visible={!!rejectTarget}
        entityName={rejectTarget?.title}
        onConfirm={reason => reject(rejectTarget.id, reason)}
        onCancel={() => setRejectTarget(null)}
      />
    </View>
  )
}

// ─── Agents Tab ──────────────────────────────────────────────────────────────

function AgentsTab() {
  const [agents, setAgents]       = useState([])
  const [agencies, setAgencies]   = useState([])
  const [loading, setLoading]     = useState(true)
  const [view, setView]           = useState('agents')  // 'agents' | 'agencies'
  const [filter, setFilter]       = useState('pending')
  const [rejectTarget, setRejectTarget]       = useState(null)
  const [subscribeTarget, setSubscribeTarget] = useState(null)  // { id, userId, isExtend, name, currentExpiry }

  const load = useCallback(async () => {
    setLoading(true)
    const [{ data: ag }, { data: acy }] = await Promise.all([
      supabase.from('estate_agents').select('*, profiles(push_token)').eq('status', filter).order('created_at', { ascending: false }),
      supabase.from('estate_agencies').select('*').eq('status', filter).order('created_at', { ascending: false }),
    ])
    setAgents(ag || [])
    setAgencies(acy || [])
    setLoading(false)
  }, [filter])

  useEffect(() => { load() }, [load])

  async function approveAgentWithSub(id, userId, days) {
    const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString()
    await supabase.from('estate_agents').update({ status: 'active', rejection_reason: null, subscription_expires_at: expiresAt }).eq('id', id)
    // Never demote an admin: estate_agent routes the account to the agent dashboard and it
    // loses AdminScreen. If the role cannot be read, leave it unchanged rather than guess.
    const { data: prof, error: profErr } = await supabase.from('profiles').select('role').eq('id', userId).maybeSingle()
    if (profErr || !prof) {
      Alert.alert('Role not changed', 'Could not read this account\'s role, so it was left unchanged.')
    } else if (prof.role === 'admin') {
      Alert.alert('Role not changed', 'This account is an admin. The agent is approved, but the role stays admin.')
    } else {
      await supabase.from('profiles').update({ role: 'estate_agent' }).eq('id', userId)
    }
    setSubscribeTarget(null)
    load()
  }

  async function extendSubscription(id, days, currentExpiry) {
    const base = currentExpiry && new Date(currentExpiry) > new Date() ? new Date(currentExpiry) : new Date()
    const expiresAt = new Date(base.getTime() + days * 24 * 60 * 60 * 1000).toISOString()
    await supabase.from('estate_agents').update({ subscription_expires_at: expiresAt }).eq('id', id)
    setSubscribeTarget(null)
    load()
  }

  async function rejectAgent(id, reason) {
    await supabase.from('estate_agents').update({ status: 'rejected', rejection_reason: reason }).eq('id', id)
    setRejectTarget(null)
    load()
  }

  async function approveAgency(id) {
    await supabase.from('estate_agencies').update({ status: 'active', rejection_reason: null }).eq('id', id)
    load()
  }

  async function rejectAgency(id, reason) {
    await supabase.from('estate_agencies').update({ status: 'rejected', rejection_reason: reason }).eq('id', id)
    setRejectTarget(null)
    load()
  }

  return (
    <View style={{ flex: 1 }}>
      {/* View toggle */}
      <View style={[s.chipRow, { marginBottom: 8 }]}>
        <TouchableOpacity style={[s.chip, view === 'agents' && s.chipActive]} onPress={() => setView('agents')}>
          <Text style={[s.chipText, view === 'agents' && s.chipTextActive]}>Agents</Text>
        </TouchableOpacity>
        <TouchableOpacity style={[s.chip, view === 'agencies' && s.chipActive]} onPress={() => setView('agencies')}>
          <Text style={[s.chipText, view === 'agencies' && s.chipTextActive]}>Agencies</Text>
        </TouchableOpacity>
      </View>
      {/* Status filter */}
      <View style={[s.chipRow, { marginBottom: 12 }]}>
        {['pending', 'active', 'rejected'].map(f => (
          <TouchableOpacity key={f} style={[s.chip, filter === f && s.chipActive]} onPress={() => setFilter(f)}>
            <Text style={[s.chipText, filter === f && s.chipTextActive]}>{f.charAt(0).toUpperCase() + f.slice(1)}</Text>
          </TouchableOpacity>
        ))}
      </View>

      {loading
        ? <ActivityIndicator size="large" color={colors.primary} style={{ marginTop: 40 }} />
        : view === 'agents'
          ? (
            <FlatList
              data={agents}
              keyExtractor={i => i.id}
              contentContainerStyle={s.listContent}
              ListEmptyComponent={<SectionEmpty text={`No ${filter} agents.`} />}
              renderItem={({ item }) => {
                const { label: subLabel, color: subColor } = fmtExpiry(item.subscription_expires_at)
                return (
                  <View style={s.card}>
                    <Text style={s.cardTitle}>{item.full_name}</Text>
                    <Text style={s.cardSub}>{item.phone}{item.email ? ` · ${item.email}` : ''}</Text>
                    {item.id_document_url && (
                      <TouchableOpacity onPress={() => openSignedDoc('estate-agent-documents', item.id_document_url)}>
                        <Text style={[s.cardSub, { color: colors.primary }]}>View ID document</Text>
                      </TouchableOpacity>
                    )}
                    {item.rejection_reason && <Text style={[s.cardSub, { color: colors.danger }]}>Reason: {item.rejection_reason}</Text>}
                    {filter === 'active' && (
                      <Text style={[s.cardSub, { color: subColor, marginTop: 2 }]}>{subLabel}</Text>
                    )}
                    <View style={s.rowActions}>
                      {filter === 'pending' && (
                        <TouchableOpacity style={s.ghostBtn} onPress={() => setSubscribeTarget({ id: item.id, userId: item.user_id, isExtend: false, name: item.full_name })}>
                          <Text style={s.ghostBtnText}>Approve</Text>
                        </TouchableOpacity>
                      )}
                      {filter === 'active' && (
                        <TouchableOpacity style={s.ghostBtn} onPress={() => setSubscribeTarget({ id: item.id, userId: item.user_id, isExtend: true, name: item.full_name, currentExpiry: item.subscription_expires_at })}>
                          <Text style={s.ghostBtnText}>Extend</Text>
                        </TouchableOpacity>
                      )}
                      {filter === 'pending' && (
                        <TouchableOpacity style={s.dangerGhostBtn} onPress={() => setRejectTarget({ ...item, _type: 'agent' })}>
                          <Text style={s.dangerGhostText}>Reject</Text>
                        </TouchableOpacity>
                      )}
                    </View>
                  </View>
                )
              }}
            />
          )
          : (
            <FlatList
              data={agencies}
              keyExtractor={i => i.id}
              contentContainerStyle={s.listContent}
              ListEmptyComponent={<SectionEmpty text={`No ${filter} agencies.`} />}
              renderItem={({ item }) => (
                <View style={s.card}>
                  <Text style={s.cardTitle}>{item.name}</Text>
                  <Text style={s.cardSub}>{item.address}</Text>
                  <Text style={s.cardSub}>{item.phone}{item.email ? ` · ${item.email}` : ''}</Text>
                  {item.rejection_reason && <Text style={[s.cardSub, { color: colors.danger }]}>Reason: {item.rejection_reason}</Text>}
                  {filter === 'pending' && (
                    <View style={s.rowActions}>
                      <TouchableOpacity style={s.ghostBtn} onPress={() => approveAgency(item.id)}>
                        <Text style={s.ghostBtnText}>Approve</Text>
                      </TouchableOpacity>
                      <TouchableOpacity style={s.dangerGhostBtn} onPress={() => setRejectTarget({ ...item, _type: 'agency' })}>
                        <Text style={s.dangerGhostText}>Reject</Text>
                      </TouchableOpacity>
                    </View>
                  )}
                </View>
              )}
            />
          )
      }
      <RejectModal
        visible={!!rejectTarget}
        entityName={rejectTarget?.full_name || rejectTarget?.name}
        onConfirm={reason => rejectTarget?._type === 'agency'
          ? rejectAgency(rejectTarget.id, reason)
          : rejectAgent(rejectTarget.id, reason)
        }
        onCancel={() => setRejectTarget(null)}
      />
      <SubscribeModal
        visible={!!subscribeTarget}
        agentName={subscribeTarget?.name}
        isExtend={subscribeTarget?.isExtend}
        onConfirm={days => subscribeTarget?.isExtend
          ? extendSubscription(subscribeTarget.id, days, subscribeTarget.currentExpiry)
          : approveAgentWithSub(subscribeTarget.id, subscribeTarget.userId, days)
        }
        onCancel={() => setSubscribeTarget(null)}
      />
    </View>
  )
}

// ─── Home Services Tab ────────────────────────────────────────────────────────

function HomeServicesTab() {
  const [providers, setProviders]           = useState([])
  const [loading, setLoading]               = useState(true)
  const [filter, setFilter]                 = useState('pending')
  const [rejectTarget, setRejectTarget]     = useState(null)

  const SERVICE_LABELS = {
    plumber: 'Plumber', electrician: 'Electrician', carpenter: 'Carpenter',
    painter: 'Painter', sewer: 'Sewer/Drain', ac_tech: 'AC Tech',
    locksmith: 'Locksmith', tiler: 'Tiler', handyman: 'Handyman',
  }

  const load = useCallback(async () => {
    setLoading(true)
    let query = supabase
      .from('home_services')
      .select('id, name, phone, whatsapp, contact_pref, district, service_types, status, rejection_reason, owner_id, verified')
      .order('created_at', { ascending: false })
    if (filter !== 'all') query = query.eq('status', filter)
    const { data } = await query
    setProviders(data ?? [])
    setLoading(false)
  }, [filter])

  useEffect(() => { load() }, [load])

  async function approve(item) {
    await supabase.from('home_services').update({ status: 'active', rejection_reason: null }).eq('id', item.id)
    if (item.owner_id) {
      await supabase.from('profiles').update({ role: 'home_service_provider' }).eq('id', item.owner_id)
    }
    load()
  }

  async function reject(id, reason) {
    await supabase.from('home_services').update({ status: 'rejected', rejection_reason: reason || 'Does not meet our guidelines.' }).eq('id', id)
    setRejectTarget(null)
    load()
  }

  async function deleteProvider(id) {
    Alert.alert('Delete listing?', 'This cannot be undone.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: async () => { await supabase.from('home_services').delete().eq('id', id); load() } },
    ])
  }

  function statusColor(status) {
    if (status === 'active')   return colors.success
    if (status === 'rejected') return colors.danger
    if (status === 'pending')  return '#C2410C'
    return colors.textSecondary
  }

  return (
    <View style={{ flex: 1 }}>
      <View style={[s.chipRow, { marginBottom: 12 }]}>
        {['pending', 'active', 'rejected', 'all'].map(f => (
          <TouchableOpacity key={f} style={[s.chip, filter === f && s.chipActive]} onPress={() => setFilter(f)}>
            <Text style={[s.chipText, filter === f && s.chipTextActive]}>{f.charAt(0).toUpperCase() + f.slice(1)}</Text>
          </TouchableOpacity>
        ))}
      </View>

      {loading
        ? <View style={s.center}><ActivityIndicator color={colors.primary} /></View>
        : (
          <FlatList
            data={providers}
            keyExtractor={p => p.id}
            contentContainerStyle={s.listContent}
            showsVerticalScrollIndicator={false}
            ListEmptyComponent={<SectionEmpty text={`No ${filter} home service providers.`} />}
            renderItem={({ item }) => (
              <View style={s.card}>
                <View style={[s.cardRow, { justifyContent: 'space-between', alignItems: 'flex-start' }]}>
                  <View style={{ flex: 1 }}>
                    <Text style={s.cardTitle} numberOfLines={1}>{item.name}</Text>
                    <Text style={s.cardSub}>{item.district} · {item.phone}</Text>
                    {item.service_types?.length > 0 && (
                      <Text style={s.cardSub}>{item.service_types.map(k => SERVICE_LABELS[k] || k).join(', ')}</Text>
                    )}
                    {item.owner_id
                      ? <Text style={[s.cardSub, { color: colors.textSecondary }]}>Self-registered</Text>
                      : <Text style={[s.cardSub, { color: colors.textSecondary }]}>Admin-seeded</Text>
                    }
                  </View>
                  <View style={[s.pillGrey, { backgroundColor: statusColor(item.status) + '20', marginLeft: 8 }]}>
                    <Text style={[s.pillText, { color: statusColor(item.status) }]}>{item.status}</Text>
                  </View>
                </View>

                {item.status === 'rejected' && item.rejection_reason && (
                  <Text style={[s.cardSub, { color: colors.danger, marginTop: 6 }]}>Reason: {item.rejection_reason}</Text>
                )}

                <View style={[s.rowActions, { marginTop: 10, marginLeft: 0 }]}>
                  {item.status !== 'active' && (
                    <TouchableOpacity style={s.ghostBtn} onPress={() => approve(item)}>
                      <Text style={s.ghostBtnText}>Approve</Text>
                    </TouchableOpacity>
                  )}
                  {item.status !== 'rejected' && (
                    <TouchableOpacity style={s.dangerGhostBtn} onPress={() => setRejectTarget(item)}>
                      <Text style={s.dangerGhostText}>Reject</Text>
                    </TouchableOpacity>
                  )}
                  <TouchableOpacity style={s.dangerGhostBtn} onPress={() => deleteProvider(item.id)}>
                    <Text style={s.dangerGhostText}>Delete</Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}
          />
        )
      }

      <RejectModal
        visible={!!rejectTarget}
        entityName={rejectTarget?.name}
        onConfirm={reason => reject(rejectTarget.id, reason)}
        onCancel={() => setRejectTarget(null)}
      />
    </View>
  )
}

// ─── Insurance Tab ────────────────────────────────────────────────────────────

function InsuranceTab() {
  const [companies, setCompanies]           = useState([])
  const [loading, setLoading]               = useState(true)
  const [filter, setFilter]                 = useState('pending')
  const [rejectTarget, setRejectTarget]     = useState(null)

  const TYPE_LABELS = { health: 'Health', car: 'Car', home: 'Home', travel: 'Travel' }

  const load = useCallback(async () => {
    setLoading(true)
    let query = supabase
      .from('insurance_companies')
      .select('id, name, phone, whatsapp, email, contact_pref, district, insurance_types, status, rejection_reason, owner_id, verified')
      .order('created_at', { ascending: false })
    if (filter !== 'all') query = query.eq('status', filter)
    const { data } = await query
    setCompanies(data ?? [])
    setLoading(false)
  }, [filter])

  useEffect(() => { load() }, [load])

  async function approve(item) {
    await supabase.from('insurance_companies').update({ status: 'active', rejection_reason: null }).eq('id', item.id)
    if (item.owner_id) {
      await supabase.from('profiles').update({ role: 'insurance_provider' }).eq('id', item.owner_id)
    }
    load()
  }

  async function reject(id, reason) {
    await supabase.from('insurance_companies').update({ status: 'rejected', rejection_reason: reason || 'Does not meet our guidelines.' }).eq('id', id)
    setRejectTarget(null)
    load()
  }

  async function deleteCompany(id) {
    Alert.alert('Delete listing?', 'This cannot be undone.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: async () => { await supabase.from('insurance_companies').delete().eq('id', id); load() } },
    ])
  }

  function statusColor(status) {
    if (status === 'active')   return colors.success
    if (status === 'rejected') return colors.danger
    if (status === 'pending')  return '#C2410C'
    return colors.textSecondary
  }

  return (
    <View style={{ flex: 1 }}>
      <View style={[s.chipRow, { marginBottom: 12 }]}>
        {['pending', 'active', 'rejected', 'all'].map(f => (
          <TouchableOpacity key={f} style={[s.chip, filter === f && s.chipActive]} onPress={() => setFilter(f)}>
            <Text style={[s.chipText, filter === f && s.chipTextActive]}>{f.charAt(0).toUpperCase() + f.slice(1)}</Text>
          </TouchableOpacity>
        ))}
      </View>

      {loading
        ? <View style={s.center}><ActivityIndicator color={colors.primary} /></View>
        : (
          <FlatList
            data={companies}
            keyExtractor={p => p.id}
            contentContainerStyle={s.listContent}
            showsVerticalScrollIndicator={false}
            ListEmptyComponent={<SectionEmpty text={`No ${filter} insurance companies.`} />}
            renderItem={({ item }) => (
              <View style={s.card}>
                <View style={[s.cardRow, { justifyContent: 'space-between', alignItems: 'flex-start' }]}>
                  <View style={{ flex: 1 }}>
                    <Text style={s.cardTitle} numberOfLines={1}>{item.name}</Text>
                    <Text style={s.cardSub}>{item.district} · {item.phone}</Text>
                    {item.insurance_types?.length > 0 && (
                      <Text style={s.cardSub}>{item.insurance_types.map(k => TYPE_LABELS[k] || k).join(', ')}</Text>
                    )}
                    {item.owner_id
                      ? <Text style={[s.cardSub, { color: colors.textSecondary }]}>Self-registered</Text>
                      : <Text style={[s.cardSub, { color: colors.textSecondary }]}>Admin-seeded</Text>
                    }
                  </View>
                  <View style={[s.pillGrey, { backgroundColor: statusColor(item.status) + '20', marginLeft: 8 }]}>
                    <Text style={[s.pillText, { color: statusColor(item.status) }]}>{item.status}</Text>
                  </View>
                </View>

                {item.status === 'rejected' && item.rejection_reason && (
                  <Text style={[s.cardSub, { color: colors.danger, marginTop: 6 }]}>Reason: {item.rejection_reason}</Text>
                )}

                <View style={[s.rowActions, { marginTop: 10, marginLeft: 0 }]}>
                  {item.status !== 'active' && (
                    <TouchableOpacity style={s.ghostBtn} onPress={() => approve(item)}>
                      <Text style={s.ghostBtnText}>Approve</Text>
                    </TouchableOpacity>
                  )}
                  {item.status !== 'rejected' && (
                    <TouchableOpacity style={s.dangerGhostBtn} onPress={() => setRejectTarget(item)}>
                      <Text style={s.dangerGhostText}>Reject</Text>
                    </TouchableOpacity>
                  )}
                  <TouchableOpacity style={s.dangerGhostBtn} onPress={() => deleteCompany(item.id)}>
                    <Text style={s.dangerGhostText}>Delete</Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}
          />
        )
      }

      <RejectModal
        visible={!!rejectTarget}
        entityName={rejectTarget?.name}
        onConfirm={reason => reject(rejectTarget.id, reason)}
        onCancel={() => setRejectTarget(null)}
      />
    </View>
  )
}

// ─── Grooming Tab ─────────────────────────────────────────────────────────────
// Beauty & Grooming providers are facilities rows (type='grooming'). Approve flips
// status→active + is_public→true (directory becomes visible). Reject→suspended
// (facilities has no rejection_reason column, so no reason is stored). Ownership
// (provider_id) is already set at signup, so NO role change here — that would trap
// the owner in the health provider dashboard (routing is role-based). Deferred to Slice 2.

function GroomingTab() {
  const [providers, setProviders]       = useState([])
  const [loading, setLoading]           = useState(true)
  const [filter, setFilter]             = useState('pending')

  const CAT_LABELS = { barber: 'Barber', hairdresser: 'Hairdresser', nails: 'Nails', beauty: 'Beauty' }
  const typesLabel = arr => (Array.isArray(arr) ? arr.map(st => CAT_LABELS[st] || st).join(', ') : '')

  const load = useCallback(async () => {
    setLoading(true)
    let query = supabase
      .from('facilities')
      .select('id, name, service_types, address, phone, status, provider_id')
      .eq('type', 'grooming')
      .order('created_at', { ascending: false })
    if (filter !== 'all') query = query.eq('status', filter)
    const { data } = await query
    setProviders(data ?? [])
    setLoading(false)
  }, [filter])

  useEffect(() => { load() }, [load])

  async function approve(item) {
    await supabase.from('facilities').update({ status: 'active', is_public: true }).eq('id', item.id)
    load()
  }

  function reject(item) {
    Alert.alert('Decline listing?', `"${item.name}" will be hidden from the directory.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Decline', style: 'destructive', onPress: async () => {
        await supabase.from('facilities').update({ status: 'suspended', is_public: false }).eq('id', item.id)
        load()
      } },
    ])
  }

  function deleteProvider(id) {
    Alert.alert('Delete listing?', 'This cannot be undone.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: async () => { await supabase.from('facilities').delete().eq('id', id); load() } },
    ])
  }

  function statusColor(status) {
    if (status === 'active')    return colors.success
    if (status === 'suspended') return colors.danger
    if (status === 'pending')   return '#C2410C'
    return colors.textSecondary
  }

  return (
    <View style={{ flex: 1 }}>
      <View style={[s.chipRow, { marginBottom: 12 }]}>
        {['pending', 'active', 'suspended', 'all'].map(f => (
          <TouchableOpacity key={f} style={[s.chip, filter === f && s.chipActive]} onPress={() => setFilter(f)}>
            <Text style={[s.chipText, filter === f && s.chipTextActive]}>{f.charAt(0).toUpperCase() + f.slice(1)}</Text>
          </TouchableOpacity>
        ))}
      </View>

      {loading
        ? <View style={s.center}><ActivityIndicator color={colors.primary} /></View>
        : (
          <FlatList
            data={providers}
            keyExtractor={p => p.id}
            contentContainerStyle={s.listContent}
            showsVerticalScrollIndicator={false}
            ListEmptyComponent={<SectionEmpty text={`No ${filter} grooming providers.`} />}
            renderItem={({ item }) => (
              <View style={s.card}>
                <View style={[s.cardRow, { justifyContent: 'space-between', alignItems: 'flex-start' }]}>
                  <View style={{ flex: 1 }}>
                    <Text style={s.cardTitle} numberOfLines={1}>{item.name}</Text>
                    <Text style={s.cardSub}>{typesLabel(item.service_types)}{item.address ? ` · ${item.address}` : ''}</Text>
                    {!!item.phone && <Text style={s.cardSub}>{item.phone}</Text>}
                  </View>
                  <View style={[s.pillGrey, { backgroundColor: statusColor(item.status) + '20', marginLeft: 8 }]}>
                    <Text style={[s.pillText, { color: statusColor(item.status) }]}>{item.status}</Text>
                  </View>
                </View>

                <View style={[s.rowActions, { marginTop: 10, marginLeft: 0 }]}>
                  {item.status !== 'active' && (
                    <TouchableOpacity style={s.ghostBtn} onPress={() => approve(item)}>
                      <Text style={s.ghostBtnText}>Approve</Text>
                    </TouchableOpacity>
                  )}
                  {item.status !== 'suspended' && (
                    <TouchableOpacity style={s.dangerGhostBtn} onPress={() => reject(item)}>
                      <Text style={s.dangerGhostText}>Decline</Text>
                    </TouchableOpacity>
                  )}
                  <TouchableOpacity style={s.dangerGhostBtn} onPress={() => deleteProvider(item.id)}>
                    <Text style={s.dangerGhostText}>Delete</Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}
          />
        )
      }
    </View>
  )
}

// ─── Garages Tab ──────────────────────────────────────────────────────────────

function GaragesTab({ lang, session }) {
  const [garages, setGarages]           = useState([])
  const [loading, setLoading]           = useState(true)
  const [filter, setFilter]             = useState('pending')
  const [preview, setPreview]           = useState(false)

  const CAT_LABELS = { muayene: 'Inspection', repair: 'Repair', tyres: 'Tyres', wash: 'Car Wash', parts: 'Parts', towing: 'Towing' }
  const typesLabel = arr => (Array.isArray(arr) ? arr.map(st => CAT_LABELS[st] || st).join(', ') : '')

  const load = useCallback(async () => {
    setLoading(true)
    let query = supabase
      .from('facilities')
      .select('id, name, service_types, address, phone, status, provider_id')
      .eq('type', 'garage')
      .order('created_at', { ascending: false })
    if (filter !== 'all') query = query.eq('status', filter)
    const { data } = await query
    setGarages(data ?? [])
    setLoading(false)
  }, [filter])

  useEffect(() => { load() }, [load])

  async function approve(item) {
    await supabase.from('facilities').update({ status: 'active', is_public: true }).eq('id', item.id)
    load()
  }

  function reject(item) {
    Alert.alert('Decline listing?', `"${item.name}" will be hidden from the directory.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Decline', style: 'destructive', onPress: async () => {
        await supabase.from('facilities').update({ status: 'suspended', is_public: false }).eq('id', item.id)
        load()
      } },
    ])
  }

  function deleteGarage(id) {
    Alert.alert('Delete listing?', 'This cannot be undone.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: async () => { await supabase.from('facilities').delete().eq('id', id); load() } },
    ])
  }

  function statusColor(status) {
    if (status === 'active')    return colors.success
    if (status === 'suspended') return colors.danger
    if (status === 'pending')   return '#C2410C'
    return colors.textSecondary
  }

  // Admin-only preview of the real consumer directory (the Home tile stays
  // GARAGES_LIVE-gated for everyone else). Admins never render HomeScreen, so
  // this is their way to see the module before public launch.
  if (preview) {
    return <GaragesScreen lang={lang} session={session} onBack={() => setPreview(false)} isAdmin />
  }

  return (
    <View style={{ flex: 1 }}>
      <TouchableOpacity
        onPress={() => setPreview(true)}
        style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
                 backgroundColor: colors.primaryLight, borderRadius: 10, paddingVertical: 10, marginBottom: 12 }}
      >
        <Ionicons name="eye-outline" size={16} color={colors.primary} />
        <Text style={{ fontSize: 13, fontFamily: 'Inter_700Bold', color: colors.primary }}>Preview directory ↗</Text>
      </TouchableOpacity>

      <View style={[s.chipRow, { marginBottom: 12 }]}>
        {['pending', 'active', 'suspended', 'all'].map(f => (
          <TouchableOpacity key={f} style={[s.chip, filter === f && s.chipActive]} onPress={() => setFilter(f)}>
            <Text style={[s.chipText, filter === f && s.chipTextActive]}>{f.charAt(0).toUpperCase() + f.slice(1)}</Text>
          </TouchableOpacity>
        ))}
      </View>

      {loading
        ? <View style={s.center}><ActivityIndicator color={colors.primary} /></View>
        : (
          <FlatList
            data={garages}
            keyExtractor={p => p.id}
            contentContainerStyle={s.listContent}
            showsVerticalScrollIndicator={false}
            ListEmptyComponent={<SectionEmpty text={`No ${filter} garages.`} />}
            renderItem={({ item }) => (
              <View style={s.card}>
                <View style={[s.cardRow, { justifyContent: 'space-between', alignItems: 'flex-start' }]}>
                  <View style={{ flex: 1 }}>
                    <Text style={s.cardTitle} numberOfLines={1}>{item.name}</Text>
                    <Text style={s.cardSub}>{typesLabel(item.service_types)}{item.address ? ` · ${item.address}` : ''}</Text>
                    {!!item.phone && <Text style={s.cardSub}>{item.phone}</Text>}
                  </View>
                  <View style={[s.pillGrey, { backgroundColor: statusColor(item.status) + '20', marginLeft: 8 }]}>
                    <Text style={[s.pillText, { color: statusColor(item.status) }]}>{item.status}</Text>
                  </View>
                </View>

                <View style={[s.rowActions, { marginTop: 10, marginLeft: 0 }]}>
                  {item.status !== 'active' && (
                    <TouchableOpacity style={s.ghostBtn} onPress={() => approve(item)}>
                      <Text style={s.ghostBtnText}>Approve</Text>
                    </TouchableOpacity>
                  )}
                  {item.status !== 'suspended' && (
                    <TouchableOpacity style={s.dangerGhostBtn} onPress={() => reject(item)}>
                      <Text style={s.dangerGhostText}>Decline</Text>
                    </TouchableOpacity>
                  )}
                  <TouchableOpacity style={s.dangerGhostBtn} onPress={() => deleteGarage(item.id)}>
                    <Text style={s.dangerGhostText}>Delete</Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}
          />
        )
      }
    </View>
  )
}

// ─── Transport Tab ────────────────────────────────────────────────────────────

function TransportTab() {
  const [providers,    setProviders]    = useState([])
  const [loading,      setLoading]      = useState(true)
  const [filter,       setFilter]       = useState('pending')
  const [rejectTarget, setRejectTarget] = useState(null)

  const TYPE_LABELS  = { taxi: 'Taxi', car_rental: 'Car Rental', airport_transfer: 'Airport Transfer' }
  const AIRPORT_LABELS = { ercan: 'Ercan', larnaca: 'Larnaca', both: 'Both' }

  const load = useCallback(async () => {
    setLoading(true)
    let query = supabase
      .from('transport_providers')
      .select('id, name, phone, type, airport, district, status, rejection_reason, owner_id, verified')
      .order('created_at', { ascending: false })
    if (filter !== 'all') query = query.eq('status', filter)
    const { data } = await query
    setProviders(data ?? [])
    setLoading(false)
  }, [filter])

  useEffect(() => { load() }, [load])

  async function approve(item) {
    await supabase.from('transport_providers').update({ status: 'active', rejection_reason: null }).eq('id', item.id)
    // No role change for transport providers (decision: no provider dashboard in v1)
    load()
  }

  async function reject(id, reason) {
    await supabase.from('transport_providers').update({ status: 'rejected', rejection_reason: reason || 'Does not meet our guidelines.' }).eq('id', id)
    setRejectTarget(null)
    load()
  }

  async function deleteProvider(id) {
    Alert.alert('Delete listing?', 'This cannot be undone.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: async () => { await supabase.from('transport_providers').delete().eq('id', id); load() } },
    ])
  }

  function statusColor(status) {
    if (status === 'active')   return colors.success
    if (status === 'rejected') return colors.danger
    if (status === 'pending')  return '#C2410C'
    return colors.textSecondary
  }

  return (
    <View style={{ flex: 1 }}>
      <View style={[s.chipRow, { marginBottom: 12 }]}>
        {['pending', 'active', 'rejected', 'all'].map(f => (
          <TouchableOpacity key={f} style={[s.chip, filter === f && s.chipActive]} onPress={() => setFilter(f)}>
            <Text style={[s.chipText, filter === f && s.chipTextActive]}>{f.charAt(0).toUpperCase() + f.slice(1)}</Text>
          </TouchableOpacity>
        ))}
      </View>

      {loading
        ? <View style={s.center}><ActivityIndicator color={colors.primary} /></View>
        : (
          <FlatList
            data={providers}
            keyExtractor={p => p.id}
            contentContainerStyle={s.listContent}
            showsVerticalScrollIndicator={false}
            ListEmptyComponent={<SectionEmpty text={`No ${filter} transport providers.`} />}
            renderItem={({ item }) => (
              <View style={s.card}>
                <View style={[s.cardRow, { justifyContent: 'space-between', alignItems: 'flex-start' }]}>
                  <View style={{ flex: 1 }}>
                    <Text style={s.cardTitle} numberOfLines={1}>{item.name}</Text>
                    <Text style={s.cardSub}>{TYPE_LABELS[item.type] || item.type} · {item.district} · {item.phone}</Text>
                    {item.type === 'airport_transfer' && item.airport && (
                      <Text style={s.cardSub}>Airport: {AIRPORT_LABELS[item.airport] || item.airport}</Text>
                    )}
                    {item.owner_id
                      ? <Text style={[s.cardSub, { color: colors.textSecondary }]}>Self-registered</Text>
                      : <Text style={[s.cardSub, { color: colors.textSecondary }]}>Admin-seeded</Text>
                    }
                  </View>
                  <View style={[s.pillGrey, { backgroundColor: statusColor(item.status) + '20', marginLeft: 8 }]}>
                    <Text style={[s.pillText, { color: statusColor(item.status) }]}>{item.status}</Text>
                  </View>
                </View>

                {item.status === 'rejected' && item.rejection_reason && (
                  <Text style={[s.cardSub, { color: colors.danger, marginTop: 6 }]}>Reason: {item.rejection_reason}</Text>
                )}

                <View style={[s.rowActions, { marginTop: 10, marginLeft: 0 }]}>
                  {item.status !== 'active' && (
                    <TouchableOpacity style={s.ghostBtn} onPress={() => approve(item)}>
                      <Text style={s.ghostBtnText}>Approve</Text>
                    </TouchableOpacity>
                  )}
                  {item.status !== 'rejected' && (
                    <TouchableOpacity style={s.dangerGhostBtn} onPress={() => setRejectTarget(item)}>
                      <Text style={s.dangerGhostText}>Reject</Text>
                    </TouchableOpacity>
                  )}
                  <TouchableOpacity style={s.dangerGhostBtn} onPress={() => deleteProvider(item.id)}>
                    <Text style={s.dangerGhostText}>Delete</Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}
          />
        )
      }

      <RejectModal
        visible={!!rejectTarget}
        entityName={rejectTarget?.name}
        onConfirm={reason => reject(rejectTarget.id, reason)}
        onCancel={() => setRejectTarget(null)}
      />
    </View>
  )
}

// ─── Bus Routes Tab ───────────────────────────────────────────────────────────

const DISTRICTS_ADMIN = ['nicosia', 'kyrenia', 'famagusta', 'morphou', 'iskele', 'lefke', 'karpaz']
const DISTRICT_LABELS_ADMIN = {
  nicosia: 'Nicosia', kyrenia: 'Kyrenia', famagusta: 'Famagusta',
  morphou: 'Morphou', iskele: 'İskele', lefke: 'Lefke', karpaz: 'Karpaz',
}

function BusRoutesTab() {
  const EMPTY_FORM = { origin_district: null, destination_district: null, terminal: '', frequency: '', fare_note: '', route_note: '' }

  const [routes,      setRoutes]      = useState([])
  const [loading,     setLoading]     = useState(true)
  const [editTarget,  setEditTarget]  = useState(null)   // null=list, {}=new, {id,...}=edit
  const [form,        setForm]        = useState(EMPTY_FORM)
  const [saving,      setSaving]      = useState(false)
  const [formError,   setFormError]   = useState(null)

  const load = useCallback(async () => {
    setLoading(true)
    const { data } = await supabase.from('bus_routes').select('*').order('origin_district').order('destination_district')
    setRoutes(data ?? [])
    setLoading(false)
  }, [])

  useEffect(() => { load() }, [load])

  function startNew() {
    setForm(EMPTY_FORM)
    setFormError(null)
    setEditTarget({})
  }

  function startEdit(item) {
    setForm({
      origin_district:      item.origin_district,
      destination_district: item.destination_district,
      terminal:   item.terminal   ?? '',
      frequency:  item.frequency  ?? '',
      fare_note:  item.fare_note  ?? '',
      route_note: item.route_note ?? '',
    })
    setFormError(null)
    setEditTarget(item)
  }

  async function saveRoute() {
    setFormError(null)
    if (!form.origin_district)      { setFormError('Origin district is required.'); return }
    if (!form.destination_district) { setFormError('Destination district is required.'); return }

    setSaving(true)
    const payload = {
      origin_district:      form.origin_district,
      destination_district: form.destination_district,
      terminal:   form.terminal.trim()   || null,
      frequency:  form.frequency.trim()  || null,
      fare_note:  form.fare_note.trim()  || null,
      route_note: form.route_note.trim() || null,
    }

    const { error } = editTarget?.id
      ? await supabase.from('bus_routes').update(payload).eq('id', editTarget.id)
      : await supabase.from('bus_routes').insert(payload)

    setSaving(false)
    if (error) { setFormError(error.message); return }
    setEditTarget(null)
    load()
  }

  async function deleteRoute(id) {
    Alert.alert('Delete route?', 'This cannot be undone.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: async () => { await supabase.from('bus_routes').delete().eq('id', id); load() } },
    ])
  }

  // ── Form view ──────────────────────────────────────────────────────────────

  if (editTarget !== null) {
    return (
      <ScrollView contentContainerStyle={s.listContent} keyboardShouldPersistTaps="handled">
        <Text style={[s.cardTitle, { marginBottom: 16 }]}>{editTarget.id ? 'Edit Route' : 'New Route'}</Text>

        <Text style={s.fieldLabel}>Origin district *</Text>
        <View style={[s.chipRow, { marginBottom: 16 }]}>
          {DISTRICTS_ADMIN.map(d => (
            <TouchableOpacity
              key={d}
              style={[s.chip, form.origin_district === d && s.chipActive]}
              onPress={() => setForm(f => ({ ...f, origin_district: d }))}
            >
              <Text style={[s.chipText, form.origin_district === d && s.chipTextActive]}>{DISTRICT_LABELS_ADMIN[d]}</Text>
            </TouchableOpacity>
          ))}
        </View>

        <Text style={s.fieldLabel}>Destination district *</Text>
        <View style={[s.chipRow, { marginBottom: 16 }]}>
          {DISTRICTS_ADMIN.map(d => (
            <TouchableOpacity
              key={d}
              style={[s.chip, form.destination_district === d && s.chipActive]}
              onPress={() => setForm(f => ({ ...f, destination_district: d }))}
            >
              <Text style={[s.chipText, form.destination_district === d && s.chipTextActive]}>{DISTRICT_LABELS_ADMIN[d]}</Text>
            </TouchableOpacity>
          ))}
        </View>

        {[
          { key: 'terminal',   label: 'Terminal / Pickup point',     placeholder: 'e.g. Lefkoşa Terminal, Bay 4' },
          { key: 'frequency',  label: 'Frequency',                   placeholder: 'e.g. Every 30 min, 07:00–22:00' },
          { key: 'fare_note',  label: 'Fare note',                   placeholder: 'e.g. ~40 TL' },
          { key: 'route_note', label: 'Notes (via points, context)', placeholder: 'e.g. Also serves Ercan Airport' },
        ].map(field => (
          <View key={field.key} style={{ marginBottom: 16 }}>
            <Text style={s.fieldLabel}>{field.label}</Text>
            <TextInput
              style={[s.rejectInput, { minHeight: 40 }]}
              value={form[field.key]}
              onChangeText={v => setForm(f => ({ ...f, [field.key]: v }))}
              placeholder={field.placeholder}
              placeholderTextColor={colors.textSecondary}
            />
          </View>
        ))}

        {!!formError && <Text style={[s.fieldLabel, { color: colors.danger, marginBottom: 12 }]}>{formError}</Text>}

        <View style={s.rejectBtnRow}>
          <TouchableOpacity style={s.rejectCancelBtn} onPress={() => setEditTarget(null)}>
            <Text style={s.rejectCancelText}>Cancel</Text>
          </TouchableOpacity>
          <TouchableOpacity style={[s.rejectConfirmBtn, saving && { opacity: 0.6 }]} onPress={saveRoute} disabled={saving}>
            <Text style={s.rejectConfirmText}>{saving ? 'Saving…' : 'Save'}</Text>
          </TouchableOpacity>
        </View>
      </ScrollView>
    )
  }

  // ── List view ──────────────────────────────────────────────────────────────

  return (
    <View style={{ flex: 1 }}>
      <TouchableOpacity style={[s.ghostBtn, { alignSelf: 'flex-start', marginBottom: 8 }]} onPress={startNew}>
        <Text style={s.ghostBtnText}>+ Add Route</Text>
      </TouchableOpacity>

      {loading
        ? <View style={s.center}><ActivityIndicator color={colors.primary} /></View>
        : (
          <FlatList
            data={routes}
            keyExtractor={r => r.id}
            contentContainerStyle={s.listContent}
            showsVerticalScrollIndicator={false}
            ListEmptyComponent={<SectionEmpty text="No bus routes yet." />}
            renderItem={({ item }) => (
              <View style={s.card}>
                <Text style={s.cardTitle}>
                  {DISTRICT_LABELS_ADMIN[item.origin_district]} → {DISTRICT_LABELS_ADMIN[item.destination_district]}
                </Text>
                {!!item.terminal  && <Text style={s.cardSub}>Terminal: {item.terminal}</Text>}
                {!!item.frequency && <Text style={s.cardSub}>Frequency: {item.frequency}</Text>}
                {!!item.fare_note && <Text style={s.cardSub}>Fare: {item.fare_note}</Text>}
                {!!item.route_note && <Text style={s.cardSub}>Note: {item.route_note}</Text>}
                <View style={[s.rowActions, { marginTop: 10, marginLeft: 0 }]}>
                  <TouchableOpacity style={s.ghostBtn} onPress={() => startEdit(item)}>
                    <Text style={s.ghostBtnText}>Edit</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={s.dangerGhostBtn} onPress={() => deleteRoute(item.id)}>
                    <Text style={s.dangerGhostText}>Delete</Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}
          />
        )
      }
    </View>
  )
}

// ─── Places Tab ─────────────────────────────────────────────────────────────

function PlacesTab() {
  const [places,       setPlaces]       = useState([])
  const [loading,      setLoading]      = useState(true)
  const [filter,       setFilter]       = useState('pending')
  const [rejectTarget, setRejectTarget] = useState(null)
  const [photoChanges, setPhotoChanges] = useState([])   // owner photo changes on live places, awaiting review
  const [changeSigned, setChangeSigned] = useState({})   // proposed url -> signed url (private bucket)
  const [changeBusy,   setChangeBusy]   = useState(null)

  const CATEGORY_LABELS = {
    beach: 'Beach',
    castle_fortress: 'Castle & Fortress', ancient_ruins: 'Ancient Ruins',
    museum: 'Museum', religious_site: 'Religious Site',
    monument: 'Monument', nature_scenic: 'Nature & Scenic',
  }

  const load = useCallback(async () => {
    setLoading(true)
    // Places only. Normalize INTO the beaches-shaped fields the render reads (district←region,
    // photo_urls←photos); the WRITE path stays typed via PLACE_TABLE. Slice 5 pt B dropped the
    // beaches/landmarks sources — they duplicated every backfilled row. The old tables still
    // exist (the DROP migration is separate/later); nothing writes to them anymore.
    let q = supabase.from('places')
      .select('id, name, region, status, rejection_reason, submitted_by, photos, cover_image_url, category, access_type, blue_flag, created_at')
      .order('created_at', { ascending: false })
    if (filter !== 'all') q = q.eq('status', filter)
    const { data } = await q
    const places = (data ?? []).map(r => ({ ...r, _type: 'place', district: r.region, photo_urls: r.photos }))
    // 'tr' collator — TRNC place names carry ü, ö, ç, ş, ğ and dotless ı, all of which
    // the default collator orders as their bare Latin equivalents.
    setPlaces(places.sort((a, b) => placeAdminName(a).localeCompare(placeAdminName(b), 'tr')))
    const { data: pc } = await supabase.from('place_photo_changes')
      .select('id, place_id, submitted_by, photos, new_paths, created_at, places(name, photos)')
      .order('created_at')
    setPhotoChanges(pc ?? [])
    setChangeSigned(await signedSubmissionUrls((pc ?? []).flatMap(c => c.photos || [])))
    setLoading(false)
  }, [filter])

  useEffect(() => { load() }, [load])

  async function approve(item) {
    const table = PLACE_TABLE[item._type]
    // Pending photos sit in the private place-submissions bucket; publish them (move, same path) first.
    // "Not found" = already published or legacy; any other error aborts the approve.
    const paths = [...new Set([item.cover_image_url, ...(item.photo_urls || [])].map(placePhotoPath).filter(Boolean))].filter(path => item.submitted_by && path.startsWith(`${item.submitted_by}/`))
    for (const path of paths) {
      const { error: mvErr } = await supabase.storage.from('place-submissions').move(path, path, { destinationBucket: 'place-photos' })
      if (mvErr && !/not.?found|does not exist/i.test(mvErr.message || '')) {
        Alert.alert('Photo publish failed', `${mvErr.message}\n\nThe place was NOT approved.`)
        return
      }
    }
    const { error } = await supabase.from(table).update({ status: 'active', rejection_reason: null }).eq('id', item.id)
    if (error) Alert.alert('Approve failed', error.message)
    load()
  }

  // Approve a photo change: publish each NEW photo (c.new_paths: move place-submissions -> place-photos, same
  // path; "not found" is fine, the server's same-storage-id check is the gate; kept photos need no move), then let the server swap the place's photos.
  function confirmApprovePhotoChange(c) {
    Alert.alert('Approve photo change?', `The proposed photos for "${c.places?.name ?? 'this place'}" go live.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Approve', onPress: () => approvePhotoChange(c) },
    ])
  }

  function confirmRejectPhotoChange(c) {
    Alert.alert('Reject photo change?', `The owner's uploaded files are deleted. "${c.places?.name ?? 'This place'}" keeps its current photos.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Reject', style: 'destructive', onPress: () => rejectPhotoChange(c) },
    ])
  }

  async function approvePhotoChange(c) {
    setChangeBusy(c.id)
    const paths = [...new Set(c.new_paths || [])].filter(path => path.startsWith(`${c.submitted_by}/`))
    for (const path of paths) {
      const { error: mvErr } = await supabase.storage.from('place-submissions').move(path, path, { destinationBucket: 'place-photos' })
      const notFound = /not.?found|does not exist/i.test(mvErr?.message || '')
      if (mvErr && !notFound) {
        Alert.alert('Photo publish failed', `${mvErr.message}\n\nThe change was NOT approved.`)
        setChangeBusy(null)
        return
      }
    }
    const { error } = await supabase.rpc('approve_place_photo_change', { p_change_id: c.id })
    if (error) Alert.alert('Approve failed', error.message)
    setChangeBusy(null)
    load()
  }

  async function rejectPhotoChange(c) {
    setChangeBusy(c.id)
    const { data: paths, error } = await supabase.rpc('reject_place_photo_change', { p_change_id: c.id })
    if (error) { Alert.alert('Reject failed', error.message); setChangeBusy(null); return }
    if (paths?.length) {
      const { error: rmErr } = await supabase.storage.from('place-submissions').remove(paths)
      if (rmErr) Alert.alert('Cleanup failed', `${rmErr.message}\n\nThe change was rejected.`)
    }
    const current = new Set((c.places?.photos ?? []).map(placePhotoPath).filter(Boolean))
    const published = [...new Set(c.new_paths || [])].filter(path => path.startsWith(`${c.submitted_by}/`) && !current.has(path))
    if (published.length) {
      const { error: pubErr } = await supabase.storage.from('place-photos').remove(published)
      if (pubErr) Alert.alert('Cleanup failed', `${pubErr.message}\n\nThe change was rejected.`)
    }
    setChangeBusy(null)
    load()
  }

  async function reject(item, reason) {
    const table = PLACE_TABLE[item._type]
    await supabase.from(table).update({ status: 'rejected', rejection_reason: reason || 'Does not meet our guidelines.' }).eq('id', item.id)
    setRejectTarget(null)
    load()
  }

  async function deletePlace(item) {
    const table = PLACE_TABLE[item._type]
    const nameStr = placeAdminName(item)
    Alert.alert('Delete place?', `"${nameStr}" will be permanently removed.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: async () => { await supabase.from(table).delete().eq('id', item.id); load() } },
    ])
  }

  function statusColor(status) {
    if (status === 'active')   return colors.success
    if (status === 'rejected') return colors.danger
    if (status === 'pending')  return '#C2410C'
    return colors.textSecondary
  }

  return (
    <View style={{ flex: 1 }}>
      <View style={[s.chipRow, { marginBottom: 12 }]}>
        {['pending', 'active', 'rejected', 'all'].map(f => (
          <TouchableOpacity key={f} style={[s.chip, filter === f && s.chipActive]} onPress={() => setFilter(f)}>
            <Text style={[s.chipText, filter === f && s.chipTextActive]}>{f.charAt(0).toUpperCase() + f.slice(1)}</Text>
          </TouchableOpacity>
        ))}
      </View>

      {loading
        ? <View style={s.center}><ActivityIndicator color={colors.primary} /></View>
        : (
          <FlatList
            data={places}
            keyExtractor={p => `${p._type}-${p.id}`}
            contentContainerStyle={s.listContent}
            showsVerticalScrollIndicator={false}
            ListHeaderComponent={photoChanges.length > 0 && (filter === 'pending' || filter === 'all') ? (
              <View>
                <Text style={[s.cardTitle, { marginBottom: 8 }]}>Photo changes ({photoChanges.length})</Text>
                {photoChanges.map(c => (
                  <View key={c.id} style={[s.card, { marginBottom: 10 }]}>
                    <Text style={s.cardTitle} numberOfLines={1}>{c.places?.name ?? 'Place'}</Text>
                    <Text style={s.cardSub}>Current</Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginVertical: 4 }}>
                      {(c.places?.photos ?? []).length === 0 && <Text style={s.cardSub}>No photos</Text>}
                      {(c.places?.photos ?? []).map((u, i) => <Image key={`cur-${i}`} source={{ uri: changeSigned[u] || u }} style={{ width: 64, height: 64, borderRadius: 8 }} />)}
                    </View>
                    <Text style={s.cardSub}>Proposed</Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginVertical: 4 }}>
                      {(c.photos ?? []).length === 0 && <Text style={s.cardSub}>All photos removed</Text>}
                      {(c.photos ?? []).map((u, i) => <Image key={`new-${i}`} source={{ uri: changeSigned[u] || u }} style={{ width: 64, height: 64, borderRadius: 8 }} />)}
                    </View>
                    <View style={[s.rowActions, { marginTop: 8, marginLeft: 0 }]}>
                      <TouchableOpacity style={[s.ghostBtn, changeBusy === c.id && { opacity: 0.5 }]} disabled={changeBusy === c.id} onPress={() => confirmApprovePhotoChange(c)}>
                        <Text style={s.ghostBtnText}>Approve</Text>
                      </TouchableOpacity>
                      <TouchableOpacity style={[s.dangerGhostBtn, changeBusy === c.id && { opacity: 0.5 }]} disabled={changeBusy === c.id} onPress={() => confirmRejectPhotoChange(c)}>
                        <Text style={s.dangerGhostText}>Reject</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                ))}
              </View>
            ) : null}
            ListEmptyComponent={<SectionEmpty text={`No ${filter} places.`} />}
            renderItem={({ item }) => {
              const isPlace = item._type === 'place'
              // Deliberate shortcut for this admin tool: a beach-CATEGORY place gets beach
              // styling/treatment; other places get the landmark palette.
              const isBeach = item._type === 'beach' || (isPlace && item.category === 'beach')
              const pc = isBeach ? placeColors.beach : placeColors.landmark
              const typeLabel = isPlace ? (CATEGORY_LABELS[item.category] ?? item.category) : (item._type === 'beach' ? 'Beach' : 'Landmark')
              return (
                <View style={s.card}>
                  <View style={[s.cardRow, { justifyContent: 'space-between', alignItems: 'flex-start' }]}>
                    <View style={{ flex: 1 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                        <View style={[s.pillGrey, { backgroundColor: pc.bg }]}>
                          <Text style={[s.pillText, { color: pc.text }]}>{typeLabel}</Text>
                        </View>
                      </View>
                      <Text style={s.cardTitle} numberOfLines={1}>{placeAdminName(item)}</Text>
                      <Text style={s.cardSub}>{item.district}{isBeach && item.access_type ? ` · ${item.access_type}` : ''}{!isBeach && !isPlace && item.category ? ` · ${CATEGORY_LABELS[item.category] ?? item.category}` : ''}</Text>
                      <Text style={s.cardSub}>
                        {item.submitted_by ? `User: ${item.submitted_by.slice(0, 8)}…` : 'Admin-seeded'}
                        {item.photo_urls?.length > 0 ? ` · ${item.photo_urls.length} photo${item.photo_urls.length > 1 ? 's' : ''}` : ' · No photos'}
                      </Text>
                    </View>
                    <View style={[s.pillGrey, { backgroundColor: statusColor(item.status) + '20', marginLeft: 8 }]}>
                      <Text style={[s.pillText, { color: statusColor(item.status) }]}>{item.status}</Text>
                    </View>
                  </View>

                  {item.status === 'rejected' && item.rejection_reason && (
                    <Text style={[s.cardSub, { color: colors.danger, marginTop: 6 }]}>Reason: {item.rejection_reason}</Text>
                  )}

                  <View style={[s.rowActions, { marginTop: 10, marginLeft: 0 }]}>
                    {item.status !== 'active' && (
                      <TouchableOpacity style={s.ghostBtn} onPress={() => approve(item)}>
                        <Text style={s.ghostBtnText}>Approve</Text>
                      </TouchableOpacity>
                    )}
                    {item.status !== 'rejected' && (
                      <TouchableOpacity style={s.dangerGhostBtn} onPress={() => setRejectTarget(item)}>
                        <Text style={s.dangerGhostText}>Reject</Text>
                      </TouchableOpacity>
                    )}
                    <TouchableOpacity style={s.dangerGhostBtn} onPress={() => deletePlace(item)}>
                      <Text style={s.dangerGhostText}>Delete</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              )
            }}
          />
        )
      }

      <RejectModal
        visible={!!rejectTarget}
        entityName={rejectTarget ? placeAdminName(rejectTarget) : ''}
        onConfirm={reason => reject(rejectTarget, reason)}
        onCancel={() => setRejectTarget(null)}
      />
    </View>
  )
}

// ─── Place Claims Tab (owner claims on places; separate from ClaimsTab/KTEB) ──

function PlaceClaimsTab({ session }) {
  const [claims,       setClaims]       = useState([])
  const [loading,      setLoading]      = useState(true)
  const [busy,         setBusy]         = useState(null)
  const [rejectTarget, setRejectTarget] = useState(null)

  const load = useCallback(async () => {
    setLoading(true)
    // FK-embed the place (place_id → places). The requester name needs a separate fetch:
    // requester_id FKs to auth.users, which PostgREST can't embed across to profiles.
    const { data } = await supabase
      .from('place_claims')
      .select('id, place_id, requester_id, evidence_note, created_at, places(id, name, region)')
      .eq('status', 'pending')
      .order('created_at')
    const rows = data ?? []
    const requesterIds = [...new Set(rows.map(r => r.requester_id).filter(Boolean))]
    const { data: profs } = requesterIds.length
      ? await supabase.from('profiles').select('id, full_name').in('id', requesterIds)
      : { data: [] }
    const nameById = new Map((profs ?? []).map(p => [p.id, p.full_name]))
    setClaims(rows.map(r => ({ ...r, _requester: nameById.get(r.requester_id) ?? 'Unknown' })))
    setLoading(false)
  }, [])

  useEffect(() => { load() }, [load])

  async function approve(claim) {
    setBusy(claim.id)
    const { error } = await supabase.rpc('approve_place_claim', { p_claim_id: claim.id })
    if (error) Alert.alert('Error', error.message)
    setBusy(null); load()
  }

  async function reject(claim, reason) {
    setBusy(claim.id)
    await supabase.from('place_claims').update({
      status:           'rejected',
      rejection_reason: reason || 'Does not meet our guidelines.',
      verified_by:      session.user.id,
      verified_at:      new Date().toISOString(),
    }).eq('id', claim.id)
    setRejectTarget(null); setBusy(null); load()
  }

  if (loading) return <View style={s.center}><ActivityIndicator color={colors.primary} /></View>

  return (
    <View style={{ flex: 1 }}>
      <FlatList
        data={claims}
        keyExtractor={c => c.id}
        contentContainerStyle={s.listContent}
        showsVerticalScrollIndicator={false}
        ListEmptyComponent={<SectionEmpty text="No pending claims." />}
        renderItem={({ item }) => (
          <View style={s.card}>
            <Text style={s.cardTitle} numberOfLines={1}>{placeAdminName(item.places)}</Text>
            <Text style={s.cardSub}>{item.places?.region ?? '—'} · Claimed by {item._requester}</Text>
            {!!item.evidence_note && <Text style={[s.cardSub, { marginTop: 4, fontStyle: 'italic' }]}>“{item.evidence_note}”</Text>}
            <Text style={[s.cardSub, { marginTop: 2 }]}>{new Date(item.created_at).toLocaleDateString('en-GB')}</Text>
            <View style={[s.rowActions, { marginTop: 10, marginLeft: 0 }]}>
              {busy === item.id
                ? <ActivityIndicator color={colors.primary} style={{ paddingVertical: 7 }} />
                : (
                  <>
                    <TouchableOpacity style={s.ghostBtn} onPress={() => approve(item)}>
                      <Text style={s.ghostBtnText}>Approve</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={s.dangerGhostBtn} onPress={() => setRejectTarget(item)}>
                      <Text style={s.dangerGhostText}>Reject</Text>
                    </TouchableOpacity>
                  </>
                )
              }
            </View>
          </View>
        )}
      />
      <RejectModal
        visible={!!rejectTarget}
        entityName={rejectTarget ? placeAdminName(rejectTarget.places) : ''}
        onConfirm={reason => reject(rejectTarget, reason)}
        onCancel={() => setRejectTarget(null)}
      />
    </View>
  )
}

// ─── Job Postings Tab ────────────────────────────────────────────────────────

// ─── Cars Tab (Araçlar private listings: approve / reject) ───────────────────
// Private listings arrive pending (20261165). Approve = status 'active': vehicles_guard stamps published_at and a
// 30-day expires_at. Reject = status 'rejected' + a reason the seller reads in İlanlarım (a REJECT_REASON_KEY code,
// shown in their language, or a typed note verbatim). The seller is resolved through admin_content_author (20261181):
// owner_id is not client-readable, so it is never in a select here (select('*') would 42501 the whole read).
// A listing with no photos is refused approval: vehicles_hide_photoless would keep it invisible to everyone anyway.
const ADMIN_CAR_COLS = [
  'id, intent, source, make, model, year, km, fuel, gearbox, body_type, colour, steering, price, currency, price_per_day',
  'region, area, description, contact_phone, whatsapp, status, rejection_reason, published_at, expires_at, hidden_at, created_at, updated_at',
  'dealers(name)', 'vehicle_images(id, storage_path, sort_order, is_primary)',
].join(', ')
const CAR_FILTERS = ['pending', 'active', 'rejected', 'expired', 'all']

function CarRejectModal({ car, onConfirm, onCancel }) {
  const [code, setCode] = useState(null)
  const [note, setNote] = useState('')
  const close = () => { setCode(null); setNote(''); onCancel() }
  const confirm = () => { const r = note.trim() || code; if (!r) return; setCode(null); setNote(''); onConfirm(r) }
  return (
    <Modal visible={!!car} transparent animationType="fade" onRequestClose={close}>
      <KeyboardAwareForm>
        <TouchableOpacity style={s.rejectOverlay} activeOpacity={1} onPress={close}>
          <TouchableOpacity style={s.rejectSheet} activeOpacity={1}>
            <Text style={s.rejectTitle}>Reject "{car ? `${car.make} ${car.model}` : ''}"?</Text>
            <Text style={s.rejectSub}>The seller sees the reason in İlanlarım, in their own language. A typed note replaces it and is shown as written.</Text>
            <View style={[s.chipRow, { flexWrap: 'wrap', marginBottom: 10 }]}>
              {Object.keys(REJECT_REASON_KEY).map(k => (
                <TouchableOpacity key={k} style={[s.chip, code === k && s.chipActive]} onPress={() => setCode(code === k ? null : k)}>
                  <Text style={[s.chipText, code === k && s.chipTextActive]}>{t(REJECT_REASON_KEY[k], 'English')}</Text>
                </TouchableOpacity>
              ))}
            </View>
            <TextInput style={s.rejectInput} value={note} onChangeText={setNote} placeholder="Optional note instead (e.g. the plate is readable in photo 3)"
              placeholderTextColor={colors.textSecondary} multiline maxLength={500} textAlignVertical="top" />
            <View style={s.rejectBtnRow}>
              <TouchableOpacity style={s.rejectCancelBtn} onPress={close}><Text style={s.rejectCancelText}>Cancel</Text></TouchableOpacity>
              <TouchableOpacity style={[s.rejectConfirmBtn, !(code || note.trim()) && { opacity: 0.45 }]} onPress={confirm} disabled={!(code || note.trim())}>
                <Text style={s.rejectConfirmText}>Reject</Text>
              </TouchableOpacity>
            </View>
          </TouchableOpacity>
        </TouchableOpacity>
      </KeyboardAwareForm>
    </Modal>
  )
}

function CarsTab() {
  const [cars, setCars] = useState(null)
  const [filter, setFilter] = useState('pending')
  const [busy, setBusy] = useState(null)
  const [rejectTarget, setRejectTarget] = useState(null)

  const load = useCallback(async () => {
    setCars(null)
    let q = supabase.from('vehicles').select(ADMIN_CAR_COLS)
    if (filter === 'expired') {
      q = q.or(`status.eq.expired,and(status.eq.active,expires_at.lt.${new Date().toISOString()})`)
    } else if (filter !== 'all') {
      q = q.eq('status', filter)
    }
    // The queue is oldest first (first come, first reviewed); every other view newest first.
    const { data, error } = await q.order('created_at', { ascending: filter === 'pending' }).limit(100)
    if (error) Alert.alert('Could not load car listings', error.message)
    setCars(data ?? [])
  }, [filter])
  useEffect(() => { load() }, [load])

  // In the SELLER's language, via the seller's preferred_language.
  async function notifySeller(car, titleKey, bodyKey, extra = '') {
    const { data: ownerId } = await supabase.rpc('admin_content_author', { p_content_type: 'vehicle', p_content_id: car.id })
    if (!ownerId) return
    const { data: p } = await supabase.from('profiles').select('push_token, preferred_language').eq('id', ownerId).maybeSingle()
    const lang = p?.preferred_language || 'English'
    const title = t(titleKey, lang)
    const body = t(bodyKey, lang).replace('{car}', `${car.make} ${car.model}`) + (extra ? `\n${extra(lang)}` : '')
    if (p?.push_token) await sendPushNotification(p.push_token, title, body)
    await recordNotification(ownerId, title, body)
  }

  // Only the version on screen: the seller can edit a pending listing (text or photos) while it is open here, and every
  // edit moves updated_at. Zero rows = it changed since it was loaded, so nothing is approved and the queue reloads.
  async function approve(car) {
    setBusy(car.id)
    const { data, error } = await supabase.from('vehicles').update({ status: 'active' })
      .eq('id', car.id).eq('updated_at', car.updated_at).select('id')
    if (error) Alert.alert('Approve failed', error.message)
    else if (!data?.length) Alert.alert('Listing changed', 'The seller edited this listing (or it was already handled) after it was loaded. Nothing was approved — check the new version.')
    else await notifySeller(car, 'carsNotifApprovedTitle', 'carsNotifApprovedBody')
    setBusy(null); load()
  }

  async function reject(car, reason) {
    setRejectTarget(null)
    setBusy(car.id)
    const ok = await updateOrAlert('vehicles', { status: 'rejected', rejection_reason: reason }, car.id, 'Reject')
    if (ok) await notifySeller(car, 'carsNotifRejectedTitle', 'carsNotifRejectedBody', lang => rejectionText(reason, k => t(k, lang)))
    setBusy(null); load()
  }

  return (
    <View style={{ flex: 1 }}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }}>
        <View style={[s.chipRow, { marginBottom: 12 }]}>
          {CAR_FILTERS.map(f => (
            <TouchableOpacity key={f} style={[s.chip, filter === f && s.chipActive]} onPress={() => setFilter(f)}>
              <Text style={[s.chipText, filter === f && s.chipTextActive]}>{f.charAt(0).toUpperCase() + f.slice(1)}</Text>
            </TouchableOpacity>
          ))}
        </View>
      </ScrollView>

      {!cars
        ? <View style={s.center}><ActivityIndicator color={colors.primary} /></View>
        : (
          <FlatList
            data={cars}
            keyExtractor={c => c.id}
            contentContainerStyle={s.listContent}
            showsVerticalScrollIndicator={false}
            ListEmptyComponent={<SectionEmpty text={`No ${filter} car listings.`} />}
            renderItem={({ item }) => {
              const photos = sortedImages(item.vehicle_images)
              const amount = item.intent === 'rent' ? item.price_per_day : item.price
              const pending = item.status === 'pending'
              return (
                <View style={s.card}>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 10 }}>
                    {photos.length === 0
                      ? <Text style={[s.cardSub, { color: colors.danger }]}>No photos — cannot be approved (it would stay invisible).</Text>
                      : photos.map(p => {
                          const url = supabase.storage.from(VEHICLE_BUCKET).getPublicUrl(p.storage_path).data.publicUrl
                          return (
                            <TouchableOpacity key={p.id} onPress={() => Linking.openURL(url)} style={{ marginRight: 8 }}>
                              <Image source={{ uri: url }} style={{ width: 120, height: 90, borderRadius: 8, backgroundColor: colors.border }} />
                            </TouchableOpacity>
                          )
                        })}
                  </ScrollView>
                  <View style={[s.cardRow, { justifyContent: 'space-between', alignItems: 'flex-start' }]}>
                    <View style={{ flex: 1 }}>
                      <Text style={s.cardTitle}>{item.make} {item.model} · {item.year}</Text>
                      <Text style={s.cardSub}>
                        {item.intent === 'rent' ? 'Rent' : 'Sale'} · {item.currency} {amount}{item.intent === 'rent' ? '/day' : ''} · {item.km} km
                      </Text>
                      <Text style={s.cardSub}>{item.fuel} · {item.gearbox} · {item.body_type} · {item.colour} · {item.steering}-hand drive</Text>
                      <Text style={s.cardSub}>{[item.region, item.area].filter(Boolean).join(' · ')}</Text>
                      <Text style={s.cardSub}>
                        {item.source === 'private' ? 'Private seller' : item.dealers?.name ?? item.source} · {[item.contact_phone && `tel ${item.contact_phone}`, item.whatsapp && `WA ${item.whatsapp}`].filter(Boolean).join(' · ') || 'no own number'}
                      </Text>
                      <Text style={s.cardSub}>Submitted {timeAgo(item.created_at)}{item.expires_at ? ` · expires ${new Date(item.expires_at).toLocaleDateString('en-GB')}` : ''}</Text>
                      {!!item.hidden_at && <Text style={[s.cardSub, { color: colors.danger }]}>Hidden by reports — see the Reports tab</Text>}
                      {item.status === 'rejected' && !!item.rejection_reason && (
                        <Text style={[s.cardSub, { color: colors.danger }]}>Rejected: {rejectionText(item.rejection_reason, k => t(k, 'English'))}</Text>
                      )}
                    </View>
                    <View style={[s.pillGrey, { backgroundColor: colors.border }]}>
                      <Text style={[s.pillText, { color: colors.textPrimary }]}>{item.status}</Text>
                    </View>
                  </View>
                  {!!item.description && <Text style={[s.reportBody, { marginTop: 8 }]}>{item.description}</Text>}
                  {busy === item.id
                    ? <ActivityIndicator color={colors.primary} style={{ paddingVertical: 10 }} />
                    : (pending || item.status === 'active') && (
                      <View style={s.reportActions}>
                        {pending && (
                          <TouchableOpacity style={[s.ghostBtn, photos.length === 0 && { opacity: 0.4 }]} disabled={photos.length === 0} onPress={() => approve(item)}>
                            <Text style={s.ghostBtnText}>Approve</Text>
                          </TouchableOpacity>
                        )}
                        <TouchableOpacity style={s.dangerGhostBtn} onPress={() => setRejectTarget(item)}>
                          <Text style={s.dangerGhostText}>{pending ? 'Reject' : 'Take down (reject)'}</Text>
                        </TouchableOpacity>
                      </View>
                    )}
                </View>
              )
            }}
          />
        )}
      <CarRejectModal car={rejectTarget} onCancel={() => setRejectTarget(null)} onConfirm={reason => reject(rejectTarget, reason)} />
    </View>
  )
}

// ─── Bandabuliya (slice 5) ──────────────────────────────────────────────────
// Photos: the pending queue, oldest first. Approve sends the photo through marketplace-photo-review (resize, metadata
// stripped and re-checked, then published); Reject asks for one of the six reasons the seller is shown.
// Hidden: listings hidden by a report (ONE report hides one, 20261183 — red, decide within the 24 h SLA) or by an
// admin; Restore / Hide go through admin_set_listing_hidden. Recent: the newest 100, to take one down by hand.
// Report triage itself stays in the Reports tab (type 'listing'), where Ban is.
const MK_ADMIN_VIEWS = ['Photos', 'Hidden', 'Recent']
const MK_REASON_LABEL = { not_item: 'Not the item', inappropriate: 'Inappropriate', prohibited: 'Prohibited item',
  contact_info: 'Contact info in photo', low_quality: 'Low quality', other: 'Other' }
const MK_REVIEW_ERROR = {
  ALREADY_REVIEWED: 'Someone already reviewed this photo, or the seller removed it.',
  TRANSFORM_FAILED: 'Storage could not resize the photo. Try again; if it repeats, reject it as low quality.',
  CORRUPT: 'The file is not a readable photo, or its metadata could not be removed. Reject it.',
  NOT_ADMIN: 'This account is not an admin.',
}

function MarketplaceTab({ initialView = 'Photos' }) {
  const [view, setView]       = useState(initialView)
  const [rows, setRows]       = useState(null)
  const [urls, setUrls]       = useState({})
  const [busy, setBusy]       = useState(null)
  const [rejectFor, setRejectFor] = useState(null)

  const load = useCallback(async () => {
    setRows(null); setRejectFor(null)
    try {
      if (view === 'Photos') {
        const q = await adminPhotoQueue()
        setUrls(await signedUrls(q.map(p => p.storage_path)))
        setRows(q)
      } else {
        setRows(await adminListings(view === 'Hidden' ? 'hidden' : 'recent'))
      }
    } catch (e) { Alert.alert('Could not load Bandabuliya', e?.message ?? 'Unknown error'); setRows([]) }
  }, [view])
  useEffect(() => { load() }, [load])

  async function review(photo, action, reason) {
    setBusy(photo.id)
    try { await adminReviewPhoto(photo.id, action, reason) }
    catch (e) { Alert.alert(action === 'approve' ? 'Approve failed' : 'Reject failed', MK_REVIEW_ERROR[e.message] ?? `${e.message}. Nothing was published.`) }
    setBusy(null); load()
  }
  async function setHidden(listing, hidden) {
    setBusy(listing.id)
    try { await adminSetHidden(listing.id, hidden) } catch (e) { Alert.alert(hidden ? 'Hide failed' : 'Restore failed', e?.message ?? 'Unknown error') }
    setBusy(null); load()
  }

  const renderPhoto = ({ item }) => {
    const url = urls[item.storage_path]
    const gone = !item.listing || item.listing.deleted_at
    return (
      <View style={s.card}>
        <View style={[s.cardRow, { alignItems: 'flex-start', gap: 12 }]}>
          <TouchableOpacity disabled={!url} onPress={() => url && Linking.openURL(url)}>
            {url
              ? <Image source={{ uri: url }} style={{ width: 120, height: 120, borderRadius: 8, backgroundColor: colors.border }} />
              : <View style={{ width: 120, height: 120, borderRadius: 8, backgroundColor: colors.border, alignItems: 'center', justifyContent: 'center' }}>
                  <Ionicons name="image-outline" size={28} color={colors.textSecondary} />
                </View>}
          </TouchableOpacity>
          <View style={{ flex: 1 }}>
            <Text style={s.cardTitle} numberOfLines={2}>{item.listing?.title ?? 'Listing not found'}</Text>
            <Text style={s.cardSub}>Photo {item.position + 1} · submitted {timeAgo(item.created_at)}</Text>
            {gone && <Text style={[s.cardSub, { color: colors.danger }]}>The listing was deleted — reject or leave it for the nightly sweep.</Text>}
            {!!item.listing?.hidden_at && <Text style={[s.cardSub, { color: colors.danger }]}>The listing is hidden (see Hidden).</Text>}
            <Text style={s.cardSub}>Approving publishes a resized copy with every bit of metadata removed (location included).</Text>
          </View>
        </View>
        {busy === item.id
          ? <ActivityIndicator color={colors.primary} style={{ paddingVertical: 10 }} />
          : rejectFor === item.id ? (
            <View style={[s.chipRow, { flexWrap: 'wrap', marginTop: 10 }]}>
              {MK_REJECT_REASONS.map(r => (
                <TouchableOpacity key={r} style={s.chip} onPress={() => review(item, 'reject', r)}>
                  <Text style={s.chipText}>{MK_REASON_LABEL[r]}</Text>
                </TouchableOpacity>
              ))}
              <TouchableOpacity style={s.chip} onPress={() => setRejectFor(null)}><Text style={s.chipText}>Cancel</Text></TouchableOpacity>
            </View>
          ) : (
            <View style={s.reportActions}>
              <TouchableOpacity style={[s.ghostBtn, gone && { opacity: 0.4 }]} disabled={!!gone} onPress={() => review(item, 'approve')}>
                <Text style={s.ghostBtnText}>Approve</Text>
              </TouchableOpacity>
              <TouchableOpacity style={s.dangerGhostBtn} onPress={() => setRejectFor(item.id)}>
                <Text style={s.dangerGhostText}>Reject…</Text>
              </TouchableOpacity>
            </View>
          )}
      </View>
    )
  }

  const renderListing = ({ item }) => {
    const reported = item.hidden_reason === 'auto_reports'
    return (
      <View style={[s.card, reported && { borderLeftWidth: 4, borderLeftColor: colors.danger }]}>
        <View style={[s.cardRow, { justifyContent: 'space-between', alignItems: 'flex-start' }]}>
          <View style={{ flex: 1 }}>
            <Text style={s.cardTitle}>{item.title}</Text>
            <Text style={s.cardSub}>{item.is_free ? 'Free' : `₺${item.price_tl}`} · {item.category} · posted {timeAgo(item.created_at)}</Text>
            {reported && <Text style={[s.cardSub, { color: colors.danger }]}>Hidden by a report {timeAgo(item.hidden_at)} — decide in the Reports tab (24h SLA), or restore here.</Text>}
            {item.hidden_reason === 'admin_removed' && <Text style={s.cardSub}>Hidden by an admin {timeAgo(item.hidden_at)}</Text>}
          </View>
          <View style={[s.pillGrey, { backgroundColor: colors.border }]}>
            <Text style={[s.pillText, { color: colors.textPrimary }]}>{item.hidden_at ? 'hidden' : item.status}</Text>
          </View>
        </View>
        {!!item.description && <Text style={[s.reportBody, { marginTop: 8 }]} numberOfLines={4}>{item.description}</Text>}
        {busy === item.id
          ? <ActivityIndicator color={colors.primary} style={{ paddingVertical: 10 }} />
          : (
            <View style={s.reportActions}>
              {item.hidden_at
                ? <TouchableOpacity style={s.ghostBtn} onPress={() => setHidden(item, false)}><Text style={s.ghostBtnText}>Restore</Text></TouchableOpacity>
                : <TouchableOpacity style={s.dangerGhostBtn} onPress={() => setHidden(item, true)}><Text style={s.dangerGhostText}>Hide</Text></TouchableOpacity>}
            </View>
          )}
      </View>
    )
  }

  return (
    <View style={{ flex: 1 }}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }}>
        <View style={[s.chipRow, { marginBottom: 12 }]}>
          {MK_ADMIN_VIEWS.map(v => (
            <TouchableOpacity key={v} style={[s.chip, view === v && s.chipActive]} onPress={() => setView(v)}>
              <Text style={[s.chipText, view === v && s.chipTextActive]}>{v}</Text>
            </TouchableOpacity>
          ))}
        </View>
      </ScrollView>
      {!rows
        ? <View style={s.center}><ActivityIndicator color={colors.primary} /></View>
        : (
          <FlatList
            data={rows}
            keyExtractor={r => r.id}
            contentContainerStyle={s.listContent}
            showsVerticalScrollIndicator={false}
            ListEmptyComponent={<SectionEmpty text={view === 'Photos' ? 'No photos waiting.' : view === 'Hidden' ? 'No hidden listings.' : 'No listings yet.'} />}
            renderItem={view === 'Photos' ? renderPhoto : renderListing}
          />
        )}
    </View>
  )
}

// ─── Restaurant PINs (getadaapp.com/o/<code>, 20261194) ─────────────────────
// The PIN lives only in this tab's state until the modal closes: never logged, stored, put in a URL or an Alert.
// Partners come through loadEateryPartners (the one reader). By design for now only active, ungated partners are listed:
// an admin's RLS returns active rows only, and EATERY_GATES apply.
const PIN_TEST = { scope: 'test', id: null }
const PIN_ERROR_KEY = { forbidden: 'adminPinsErrForbidden', invalid_partner: 'adminPinsErrPartner', invalid_scope: 'adminPinsErrScope', reset_limit: 'adminPinsErrResetLimit' }
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function PinShownModal({ shown, lang, onClose }) {
  return (
    // Android back must not discard a once-only PIN: only the button closes. No animation, so the digits never
    // outlive their state during a fade.
    <Modal visible={shown?.visible === true} transparent animationType="none" onRequestClose={() => {}}>
      <View style={s.pinOverlay}>
        <View style={[s.pinSheet, elevation.floating]} accessibilityViewIsModal>
          <Text style={s.pinTitle} accessibilityRole="header">{t('adminPinsShownTitle', lang).replace('{name}', shown?.name ?? '')}</Text>
          <Text numberOfLines={1} adjustsFontSizeToFit style={s.pinDigits}>{shown?.pin ?? ''}</Text>
          <View style={s.pinOnceRow}>
            <Ionicons name="alert-circle-outline" size={18} color={colors.dangerInk} />
            <Text style={s.pinOnceText}>{t('adminPinsShownOnce', lang)}</Text>
          </View>
          <TouchableOpacity style={s.primaryBtn} onPress={onClose} activeOpacity={0.85} accessibilityRole="button">
            <Text style={s.primaryBtnText}>{t('adminPinsClose', lang)}</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  )
}

function RestaurantPinsTab({ lang, onBusyChange }) {
  const [partners, setPartners] = useState(null)
  const [loadError, setLoadError] = useState(false)
  const [target, setTarget] = useState(null)
  const [busy, setBusy] = useState(null)
  const [shown, setShown] = useState(null)
  const [feedback, setFeedback] = useState(null)
  const [confirm, setConfirm] = useState(null)
  const inFlight = useRef(false)

  useEffect(() => {
    let alive = true
    loadEateryPartners('id, name, slug').then(({ rows, error }) => {
      if (!alive) return
      setLoadError(!!error)
      setPartners(rows.filter(r => UUID_RE.test(String(r.id))))
    })
    return () => { alive = false }
  }, [])

  // While a call runs the admin tab bar and the way back are locked, so a PIN issued mid-switch is never lost.
  useEffect(() => { onBusyChange?.(!!busy) }, [busy, onBusyChange])
  useEffect(() => () => onBusyChange?.(false), [onBusyChange])

  const targetName = tg => (tg?.scope === 'test' ? t('adminPinsTestName', lang) : tg?.name ?? '')
  const errorText = e => t(PIN_ERROR_KEY[e?.message] ?? 'adminPinsErrGeneric', lang)

  async function run(kind, tg) {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(kind); setFeedback(null)
    const startedAt = Date.now()
    try {
      const fn = kind === 'issue' ? 'admin_set_eatery_partner_pin' : 'admin_reset_eatery_pin_attempts'
      const { data, error } = await supabase.rpc(fn, { p_partner: tg.id, p_scope: tg.scope })
      if (error) setFeedback({ ok: false, text: errorText(error) })
      else if (kind === 'reset') setFeedback({ ok: true, text: t('adminPinsResetDone', lang).replace('{name}', targetName(tg)) })
      else if (typeof data?.pin === 'string' && /^\d{6}$/.test(data.pin)) {
        // iOS will not present a Modal while the ConfirmDialog is still fading out; a fast reply waits for it.
        const wait = 450 - (Date.now() - startedAt)
        if (wait > 0) await new Promise(r => setTimeout(r, wait))
        setShown({ visible: true, pin: data.pin, name: targetName(tg) })
      }
      else setFeedback({ ok: false, text: t('adminPinsErrGeneric', lang) })
    } catch {
      setFeedback({ ok: false, text: t('adminPinsErrGeneric', lang) })
    } finally {
      inFlight.current = false
      setBusy(null)
    }
  }

  const ask = kind => { if (target && !inFlight.current) setConfirm({ kind, tg: target }) }
  const onConfirm = () => { const c = confirm; setConfirm(null); if (c) run(c.kind, c.tg) }
  const confirmMessage = !confirm ? ''
    : confirm.kind === 'reset' ? t('adminPinsResetConfirmBody', lang).replace('{name}', targetName(confirm.tg))
    : confirm.tg.scope === 'test' ? t('adminPinsIssueConfirmBodyTest', lang)
    : t('adminPinsIssueConfirmBody', lang).replace('{name}', confirm.tg.name)

  const pick = tg => { if (!busy) { setTarget(tg); setFeedback(null) } }
  const isPicked = tg => target?.scope === tg.scope && target?.id === tg.id
  const disabled = !target || !!busy

  const renderChoice = (tg, label, sub) => {
    const on = isPicked(tg)
    return (
      <TouchableOpacity key={tg.id ?? 'test'} style={[s.pinChoice, on && s.pinChoiceOn]} onPress={() => pick(tg)} activeOpacity={0.8}
        accessibilityRole="radio" accessibilityState={{ selected: on, disabled: !!busy }}>
        <Ionicons name={on ? 'radio-button-on' : 'radio-button-off'} size={20} color={on ? colors.primary : colors.textSecondary} />
        <View style={{ flex: 1 }}>
          <Text style={s.cardTitle}>{label}</Text>
          {!!sub && <Text style={s.cardSub}>{sub}</Text>}
        </View>
      </TouchableOpacity>
    )
  }

  return (
    <View style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={s.tabContent} showsVerticalScrollIndicator={false}>
        <Text style={[s.cardSub, { marginBottom: 16, lineHeight: 18 }]}>{t('adminPinsIntro', lang)}</Text>
        <Text style={s.sectionTitle}>{t('adminPinsChoose', lang)}</Text>
        <View accessibilityRole="radiogroup" accessibilityLabel={t('adminPinsChoose', lang)}>
          {renderChoice(PIN_TEST, t('adminPinsTestOption', lang), t('adminPinsTestNote', lang))}
          {partners === null
            ? <ActivityIndicator color={colors.primary} style={{ paddingVertical: 16 }} />
            : loadError
              ? <Text style={[s.errorText, { marginBottom: 10 }]}>{t('adminPinsLoadError', lang)}</Text>
              : partners.length === 0
                ? <Text style={[s.cardSub, { marginBottom: 10 }]}>{t('adminPinsNoPartners', lang)}</Text>
                : partners.map(p => renderChoice({ scope: 'partner', id: p.id, name: p.name }, p.name, null))}
        </View>

        <View style={{ height: 8 }} />
        {!target && <Text style={[s.cardSub, { marginBottom: 10 }]}>{t('adminPinsPickFirst', lang)}</Text>}
        <TouchableOpacity style={[s.primaryBtn, disabled && s.primaryBtnDisabled]} onPress={() => ask('issue')} disabled={disabled} activeOpacity={0.85}
          accessibilityRole="button" accessibilityLabel={t('adminPinsIssue', lang)} accessibilityState={{ disabled, busy: busy === 'issue' }}>
          {busy === 'issue' ? <ActivityIndicator color="#fff" /> : <Text style={s.primaryBtnText}>{t('adminPinsIssue', lang)}</Text>}
        </TouchableOpacity>
        <TouchableOpacity style={[s.pinSecondaryBtn, disabled && s.primaryBtnDisabled]} onPress={() => ask('reset')} disabled={disabled} activeOpacity={0.85}
          accessibilityRole="button" accessibilityLabel={t('adminPinsReset', lang)} accessibilityState={{ disabled, busy: busy === 'reset' }}>
          {busy === 'reset' ? <ActivityIndicator color={colors.primary} /> : <Text style={s.ghostBtnText}>{t('adminPinsReset', lang)}</Text>}
        </TouchableOpacity>
        <Text style={s.broadcastNote}>{t('adminPinsResetHint', lang)}</Text>

        {!!feedback && (
          <View style={[s.pinFeedback, { backgroundColor: feedback.ok ? colors.primaryLight : colors.dangerLight }]}
            accessibilityLiveRegion="polite" accessibilityRole="alert">
            <Ionicons name={feedback.ok ? 'checkmark-circle' : 'alert-circle'} size={18} color={feedback.ok ? colors.primaryDark : colors.dangerInk} />
            <Text style={[s.pinFeedbackText, { color: feedback.ok ? colors.primaryDark : colors.dangerInk }]}>{feedback.text}</Text>
          </View>
        )}
      </ScrollView>
      <ConfirmDialog visible={!!confirm} lang={lang} destructive={confirm?.kind === 'issue'}
        title={t(confirm?.kind === 'reset' ? 'adminPinsResetConfirmTitle' : 'adminPinsIssueConfirmTitle', lang)}
        message={confirmMessage}
        confirmLabel={t(confirm?.kind === 'reset' ? 'adminPinsResetConfirmBtn' : 'adminPinsIssueConfirmBtn', lang)}
        onConfirm={onConfirm} onCancel={() => setConfirm(null)} />
      <PinShownModal shown={shown} lang={lang} onClose={() => setShown(null)} />
    </View>
  )
}

// ─── Restaurant hours (20261247): weekly hours + a one-off "closed today", both live without a release ───────
const HOURS_ERROR_KEY = { forbidden: 'adminHoursErrForbidden', invalid_partner: 'adminHoursErrGeneric', invalid_hours: 'adminHoursErrInvalid', all_closed: 'adminHoursErrAllClosed', same_time: 'adminHoursErrSameTime', invalid_date: 'adminHoursErrDate' }

function HoursTimeField({ label, value, onChange, disabled, lang }) {
  const [touched, setTouched] = useState(false)
  const bad = value.length > 0 && !/^([01]\d|2[0-3]):[0-5]\d$/.test(value) && (value.length === 5 || touched)
  return (
    <View style={{ flex: 1 }}>
      <Text style={s.hoursFieldLabel}>{label}</Text>
      <TextInput
        style={[s.input, s.hoursInput, bad && { borderColor: colors.danger }]}
        value={value} onChangeText={v => onChange(formatTimeInput(v))} editable={!disabled}
        keyboardType="number-pad" maxLength={5} placeholder="HH:MM" placeholderTextColor={colors.textSecondary}
        onBlur={() => setTouched(true)}
        accessibilityLabel={label} accessibilityHint={bad ? t('adminHoursErrInvalid', lang) : undefined} />
      {bad && <Text style={[s.cardSub, { color: colors.dangerInk, marginTop: 4 }]}>{t('adminHoursErrInvalid', lang)}</Text>}
    </View>
  )
}

function HoursDayRow({ label, day, lang, disabled, onChange }) {
  const hint = hoursDayHint(day)
  const allDay = hint === 'allDay'
  const setOn = on => onChange({ ...day, on, open: day.open || HOURS_DEFAULT.open, close: day.close || HOURS_DEFAULT.close })
  const toggleAllDay = () => onChange(allDay ? { ...day, ...HOURS_DEFAULT } : { ...day, open: '00:00', close: '00:00' })
  return (
    <View style={s.hoursDay}>
      <View style={s.hoursDayHead}>
        <Text style={[s.cardTitle, { flex: 1, marginBottom: 0 }]}>{label}</Text>
        <Text style={s.hoursSwitchLabel}>{t(day.on ? 'adminHoursDayOpen' : 'adminHoursDayClosed', lang)}</Text>
        <Switch value={day.on} onValueChange={setOn} disabled={disabled} trackColor={{ true: colors.primary }}
          accessibilityLabel={`${label}: ${t(day.on ? 'adminHoursDayOpen' : 'adminHoursDayClosed', lang)}`} />
      </View>
      {day.on && (
        <View>
          <View style={s.hoursTimes}>
            <HoursTimeField label={t('adminHoursOpen', lang)} value={day.open} onChange={v => onChange({ ...day, open: v })} disabled={disabled} lang={lang} />
            <HoursTimeField label={t('adminHoursClose', lang)} value={day.close} onChange={v => onChange({ ...day, close: v })} disabled={disabled} lang={lang} />
          </View>
          <View style={s.hoursDayFoot}>
            <TouchableOpacity style={[s.hoursChip, allDay && s.hoursChipOn]} onPress={toggleAllDay} disabled={disabled} activeOpacity={0.8}
              accessibilityRole="checkbox" accessibilityState={{ checked: allDay, disabled }}>
              <Text style={[s.hoursChipText, allDay && { color: colors.primaryDark }]}>{t('adminHoursAllDay', lang)}</Text>
            </TouchableOpacity>
            {hint === 'nextDay' && <Text style={s.cardSub}>{t('adminHoursNextDay', lang)}</Text>}
            {allDay && <Text style={s.cardSub}>{t('adminHoursAllDay', lang)}</Text>}
          </View>
        </View>
      )}
    </View>
  )
}

function RestaurantHoursTab({ lang, onBusyChange }) {
  const [partners, setPartners] = useState(null)
  const [loadError, setLoadError] = useState(false)
  const [target, setTarget] = useState(null)
  const [form, setForm] = useState(null)
  const [loaded, setLoaded] = useState(null)
  const [closedOn, setClosedOn] = useState(null)
  const [noHours, setNoHours] = useState(false)
  const [busy, setBusy] = useState(null)
  const [feedback, setFeedback] = useState(null)
  const [confirm, setConfirm] = useState(false)
  const inFlight = useRef(false)

  useEffect(() => {
    let alive = true
    loadEateryPartners('id, name, slug, opening_hours, closed_on').then(({ rows, error }) => {
      if (!alive) return
      setLoadError(!!error)
      setPartners(rows.filter(r => UUID_RE.test(String(r.id))))
    })
    return () => { alive = false }
  }, [])

  useEffect(() => { onBusyChange?.(!!busy) }, [busy, onBusyChange])
  useEffect(() => () => onBusyChange?.(false), [onBusyChange])

  const errorText = e => t(HOURS_ERROR_KEY[e?.message] ?? 'adminHoursErrGeneric', lang)
  const today = nicosiaDate()
  const closedToday = typeof closedOn === 'string' && closedOn.slice(0, 10) === today
  const todayLabel = new Date(`${today}T12:00:00Z`).toLocaleDateString(dateLocale(lang), { weekday: 'short', day: 'numeric', month: 'long', timeZone: 'UTC' })

  const [switchTo, setSwitchTo] = useState(null)
  const pick = (p, force) => {
    if (busy) return
    if (!force && form && loaded && target?.id !== p.id && hoursFormChanged(form, loaded)) { setSwitchTo(p); return }
    const f = hoursToForm(p.opening_hours)
    setTarget(p); setForm(f); setLoaded(f); setClosedOn(p.closed_on ?? null)
    setNoHours(!p.opening_hours || typeof p.opening_hours !== 'object'); setFeedback(null)
  }

  const applyResult = data => {
    const f = hoursToForm(data?.opening_hours)
    setLoaded(f); setClosedOn(data?.closed_on ?? null); setNoHours(!data?.opening_hours)
    return f
  }

  async function save() {
    if (inFlight.current || !target) return
    inFlight.current = true
    setBusy('save'); setFeedback(null)
    try {
      const { data, error } = await supabase.rpc('admin_set_eatery_hours', { p_partner: target.id, p_hours: formToHours(form) })
      if (error) setFeedback({ ok: false, text: errorText(error) })
      else if (data && typeof data === 'object') { setForm(applyResult(data)); setFeedback({ ok: true, text: t('adminHoursSaved', lang) }) }
      else setFeedback({ ok: false, text: t('adminHoursErrGeneric', lang) })
    } catch {
      setFeedback({ ok: false, text: t('adminHoursErrGeneric', lang) })
    } finally {
      inFlight.current = false
      setBusy(null)
    }
  }

  async function setClosedToday(date) {
    if (inFlight.current || !target) return
    inFlight.current = true
    setBusy('closed'); setFeedback(null)
    try {
      const { data, error } = await supabase.rpc('admin_set_eatery_closed_on', { p_partner: target.id, p_date: date })
      if (error) setFeedback({ ok: false, text: errorText(error) })
      else if (data && typeof data === 'object') setClosedOn(data.closed_on ?? null)
      else setFeedback({ ok: false, text: t('adminHoursErrGeneric', lang) })
    } catch {
      setFeedback({ ok: false, text: t('adminHoursErrGeneric', lang) })
    } finally {
      inFlight.current = false
      setBusy(null)
    }
  }

  const setDay = (k, v) => setForm(f => ({ ...f, [k]: v }))
  const copyMonday = () => setForm(f => Object.fromEntries(EATERY_DAYS.map(([k]) => [k, { ...f.mon }])))
  const canSave = !!form && !busy && hoursFormValid(form) && hoursFormChanged(form, loaded)

  return (
    <View style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={[s.tabContent, { paddingBottom: 16 }]} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
        <Text style={[s.cardSub, { marginBottom: 16, lineHeight: 18 }]}>{t('adminHoursIntro', lang)}</Text>
        <Text style={s.sectionTitle}>{t('adminHoursPick', lang)}</Text>
        <View accessibilityRole="radiogroup" accessibilityLabel={t('adminHoursPick', lang)}>
          {partners === null
            ? <ActivityIndicator color={colors.primary} style={{ paddingVertical: 16 }} />
            : loadError
              ? <Text style={[s.errorText, { marginBottom: 10 }]}>{t('adminHoursErrLoad', lang)}</Text>
              : partners.length === 0
                ? <Text style={[s.cardSub, { marginBottom: 10 }]}>{t('adminPinsNoPartners', lang)}</Text>
                : partners.map(p => {
                  const on = target?.id === p.id
                  return (
                    <TouchableOpacity key={p.id} style={[s.pinChoice, on && s.pinChoiceOn]} onPress={() => pick(p)} activeOpacity={0.8}
                      accessibilityRole="radio" accessibilityState={{ selected: on, disabled: !!busy }}>
                      <Ionicons name={on ? 'radio-button-on' : 'radio-button-off'} size={20} color={on ? colors.primary : colors.textSecondary} />
                      <Text style={[s.cardTitle, { flex: 1, marginBottom: 0 }]}>{p.name}</Text>
                    </TouchableOpacity>
                  )
                })}
        </View>

        {!!form && (
          <View style={{ marginTop: 12 }}>
            <View style={s.hoursDay}>
              <View style={s.hoursDayHead}>
                <View style={{ flex: 1 }}>
                  <Text style={s.cardTitle}>{t('adminHoursClosedTodayRow', lang)}</Text>
                  <Text style={s.cardSub}>{todayLabel}</Text>
                </View>
                {!closedToday && (
                  <TouchableOpacity style={s.pinSecondaryBtn} onPress={() => setConfirm(true)} disabled={!!busy} activeOpacity={0.85}
                    accessibilityRole="button" accessibilityState={{ disabled: !!busy, busy: busy === 'closed' }}>
                    {busy === 'closed' ? <ActivityIndicator color={colors.primary} /> : <Text style={s.ghostBtnText}>{t('adminHoursMarkClosedToday', lang)}</Text>}
                  </TouchableOpacity>
                )}
              </View>
              {closedToday && (
                <View style={[s.pinFeedback, { backgroundColor: colors.dangerLight, marginTop: 12 }]} accessibilityLiveRegion="polite">
                  <Ionicons name="alert-circle" size={18} color={colors.dangerInk} />
                  <Text style={[s.pinFeedbackText, { color: colors.dangerInk }]}>{t('adminHoursClosedTodayOn', lang)}</Text>
                  <TouchableOpacity onPress={() => setClosedToday(null)} disabled={!!busy} style={{ minHeight: TAP, justifyContent: 'center' }} accessibilityRole="button">
                    {busy === 'closed' ? <ActivityIndicator color={colors.dangerInk} /> : <Text style={[s.ghostBtnText, { color: colors.dangerInk }]}>{t('adminHoursUndo', lang)}</Text>}
                  </TouchableOpacity>
                </View>
              )}
            </View>

            {noHours && <Text style={[s.cardSub, { marginVertical: 10, lineHeight: 18 }]}>{t('adminHoursNoHours', lang)}</Text>}
            {EATERY_DAYS.map(([k, labelKey]) => (
              <HoursDayRow key={k} label={t(labelKey, lang)} day={form[k]} lang={lang} disabled={!!busy} onChange={v => setDay(k, v)} />
            ))}
            <TouchableOpacity onPress={copyMonday} disabled={!!busy} style={{ alignSelf: 'center', minHeight: TAP, justifyContent: 'center' }} accessibilityRole="button">
              <Text style={[s.ghostBtnText, { textDecorationLine: 'underline' }]}>{t('adminHoursCopyMonday', lang)}</Text>
            </TouchableOpacity>
          </View>
        )}
      </ScrollView>

      {!!form && (
        <View style={s.hoursBar}>
          {!!feedback && (
            <View style={[s.pinFeedback, { backgroundColor: feedback.ok ? colors.primaryLight : colors.dangerLight, marginTop: 0, marginBottom: 10 }]}
              accessibilityLiveRegion="polite" accessibilityRole="alert">
              <Ionicons name={feedback.ok ? 'checkmark-circle' : 'alert-circle'} size={18} color={feedback.ok ? colors.primaryDark : colors.dangerInk} />
              <Text style={[s.pinFeedbackText, { color: feedback.ok ? colors.primaryDark : colors.dangerInk }]}>{feedback.text}</Text>
            </View>
          )}
          <TouchableOpacity style={[s.primaryBtn, { marginBottom: 0 }, !canSave && s.primaryBtnDisabled]} onPress={save} disabled={!canSave} activeOpacity={0.85}
            accessibilityRole="button" accessibilityLabel={t('save', lang)} accessibilityState={{ disabled: !canSave, busy: busy === 'save' }}>
            {busy === 'save' ? <ActivityIndicator color="#fff" /> : <Text style={s.primaryBtnText}>{t('save', lang)}</Text>}
          </TouchableOpacity>
        </View>
      )}
      <ConfirmDialog visible={!!switchTo} lang={lang}
        title={t('adminHoursDiscardConfirm', lang)}
        confirmLabel={t('adminHoursDiscard', lang)}
        onConfirm={() => { const p = switchTo; setSwitchTo(null); pick(p, true) }} onCancel={() => setSwitchTo(null)} />
      <ConfirmDialog visible={confirm === true} lang={lang}
        title={t('adminHoursMarkClosedToday', lang)}
        message={t('adminHoursMarkClosedConfirm', lang).replace('{name}', target?.name ?? '')}
        confirmLabel={t('adminHoursMarkClosedToday', lang)} destructive
        onConfirm={() => { setConfirm(false); setClosedToday(nicosiaDate()) }} onCancel={() => setConfirm(false)} />
    </View>
  )
}

function JobPostingsTab() {
  const [jobs,           setJobs]           = useState([])
  const [loading,        setLoading]        = useState(true)
  const [filter,         setFilter]         = useState('pending')
  const [rejectTarget,   setRejectTarget]   = useState(null)
  const [activateTarget, setActivateTarget] = useState(null)  // { item, isRenew }

  const CATEGORY_LABELS = {
    hospitality: 'Hospitality', construction: 'Construction', retail: 'Retail',
    healthcare: 'Healthcare', admin_office: 'Admin/Office', education: 'Education',
    driving_logistics: 'Driving/Logistics', beauty_wellness: 'Beauty/Wellness',
    agriculture: 'Agriculture', domestic: 'Domestic', other: 'Other',
  }

  const load = useCallback(async () => {
    setLoading(true)
    let query = supabase
      .from('job_postings')
      .select('id, job_title, employer_name, category, employment_type, district, phone, status, rejection_reason, owner_id, created_at, expires_at, poster_type, payment_status, paid_at, payment_ref')
      .order('created_at', { ascending: false })
    if (filter === 'awaiting_payment') {
      query = query.eq('payment_status', 'awaiting_payment').eq('status', 'pending')
    } else if (filter === 'expired') {
      // Auto-expire flips active→expired hourly; also catch active rows already
      // past expiry but not yet swept by the cron.
      const nowIso = new Date().toISOString()
      query = query.or(`status.eq.expired,and(status.eq.active,expires_at.lt.${nowIso})`)
    } else if (filter !== 'all') {
      query = query.eq('status', filter)
    }
    const { data } = await query
    setJobs(data ?? [])
    setLoading(false)
  }, [filter])

  useEffect(() => { load() }, [load])

  // Uses the insert_notification RPC, not recordNotification(): the only INSERT
  // policy on notifications is WITH CHECK (false), so a direct client insert is
  // always rejected. The RPC is SECURITY DEFINER and bypasses it.
  // No payment wording — this reaches the consumer app.
  async function notifyJobLive(ownerId, jobTitle) {
    if (!ownerId) return
    const { data: p } = await supabase.from('profiles')
      .select('push_token, preferred_language').eq('id', ownerId).maybeSingle()
    const lang  = p?.preferred_language || 'English'
    const title = t('notifJobLiveTitle', lang)
    const body  = t('notifJobLiveBody', lang).replace('{title}', jobTitle || '')
    if (p?.push_token) await sendPushNotification(p.push_token, title, body)
    await supabase.rpc('insert_notification', { p_user_id: ownerId, p_title: title, p_body: body })
  }

  async function approve(item) {
    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString()
    await supabase.from('job_postings')
      .update({ status: 'active', expires_at: expiresAt, rejection_reason: null })
      .eq('id', item.id)
    await notifyJobLive(item.owner_id, item.job_title)
    load()
  }

  // Business posts: publish once the off-app bank transfer has landed. Renewal
  // extends from the current expiry when it is still in the future, else from
  // now — same semantics as extendSubscription() for estate agents.
  async function activate(item, isRenew, paymentRef) {
    const base = isRenew && item.expires_at && new Date(item.expires_at) > new Date()
      ? new Date(item.expires_at)
      : new Date()
    const expiresAt = new Date(base.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString()
    await supabase.from('job_postings')
      .update({
        status:           'active',
        payment_status:   'paid',
        paid_at:          new Date().toISOString(),
        payment_ref:      paymentRef || null,
        expires_at:       expiresAt,
        rejection_reason: null,
      })
      .eq('id', item.id)
    setActivateTarget(null)
    await notifyJobLive(item.owner_id, item.job_title)
    load()
  }

  async function reject(id, reason) {
    await supabase.from('job_postings')
      .update({ status: 'rejected', rejection_reason: reason || 'Does not meet our guidelines.' })
      .eq('id', id)
    setRejectTarget(null)
    load()
  }

  async function deleteJob(id) {
    Alert.alert('Delete listing?', 'This cannot be undone.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: async () => {
        await supabase.from('job_postings').delete().eq('id', id)
        load()
      }},
    ])
  }

  function statusColor(status) {
    if (status === 'active')   return colors.success
    if (status === 'rejected') return colors.danger
    if (status === 'filled')   return '#7C3AED'
    if (status === 'pending')  return '#C2410C'
    return colors.textSecondary
  }

  return (
    <View style={{ flex: 1 }}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }}>
        <View style={[s.chipRow, { marginBottom: 12 }]}>
          {['pending', 'awaiting_payment', 'active', 'rejected', 'filled', 'expired', 'all'].map(f => (
            <TouchableOpacity key={f} style={[s.chip, filter === f && s.chipActive]} onPress={() => setFilter(f)}>
              <Text style={[s.chipText, filter === f && s.chipTextActive]}>
                {f === 'awaiting_payment' ? 'Awaiting payment' : f.charAt(0).toUpperCase() + f.slice(1)}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
      </ScrollView>

      {loading
        ? <View style={s.center}><ActivityIndicator color={colors.primary} /></View>
        : (
          <FlatList
            data={jobs}
            keyExtractor={j => j.id}
            contentContainerStyle={s.listContent}
            showsVerticalScrollIndicator={false}
            ListEmptyComponent={<SectionEmpty text={`No ${filter.replace('_', ' ')} job postings.`} />}
            renderItem={({ item }) => {
              const isBusiness = item.poster_type === 'business'
              const awaitingPayment = isBusiness && item.payment_status === 'awaiting_payment'
              return (
              <View style={s.card}>
                <View style={[s.cardRow, { justifyContent: 'space-between', alignItems: 'flex-start' }]}>
                  <View style={{ flex: 1 }}>
                    <Text style={s.cardTitle} numberOfLines={1}>{item.job_title}</Text>
                    <Text style={s.cardSub}>{item.employer_name} · {item.district}</Text>
                    <Text style={s.cardSub}>{CATEGORY_LABELS[item.category] || item.category} · {(item.employment_type || '').replace('_', ' ')}</Text>
                    <Text style={s.cardSub}>{item.phone}</Text>
                    {item.expires_at && (
                      <Text style={s.cardSub}>Expires: {new Date(item.expires_at).toLocaleDateString('en-GB')}</Text>
                    )}
                  </View>
                  <View style={{ alignItems: 'flex-end', marginLeft: 8, gap: 4 }}>
                    <View style={[s.pillGrey, { backgroundColor: statusColor(item.status) + '20' }]}>
                      <Text style={[s.pillText, { color: statusColor(item.status) }]}>{item.status}</Text>
                    </View>
                    {isBusiness && (
                      <View style={[s.pillGrey, { backgroundColor: (awaitingPayment ? colors.accent : colors.success) + '20' }]}>
                        <Text style={[s.pillText, { color: awaitingPayment ? colors.accent : colors.success }]}>
                          {awaitingPayment ? 'unpaid' : 'business'}
                        </Text>
                      </View>
                    )}
                  </View>
                </View>

                {item.status === 'rejected' && item.rejection_reason && (
                  <Text style={[s.cardSub, { color: colors.danger, marginTop: 6 }]}>Reason: {item.rejection_reason}</Text>
                )}
                {isBusiness && item.payment_ref && (
                  <Text style={[s.cardSub, { marginTop: 6 }]}>Ref: {item.payment_ref}</Text>
                )}

                <View style={[s.rowActions, { marginTop: 10, marginLeft: 0 }]}>
                  {/* Business posts publish through Activate (confirms the off-app
                      transfer landed); individuals keep the free Approve path. */}
                  {isBusiness
                    ? item.status !== 'filled' && (
                      <TouchableOpacity style={s.ghostBtn} onPress={() => setActivateTarget({ item, isRenew: item.status === 'active' || item.status === 'expired' })}>
                        <Text style={s.ghostBtnText}>{item.status === 'active' || item.status === 'expired' ? 'Renew' : 'Activate'}</Text>
                      </TouchableOpacity>
                    )
                    : item.status !== 'active' && item.status !== 'filled' && (
                      <TouchableOpacity style={s.ghostBtn} onPress={() => approve(item)}>
                        <Text style={s.ghostBtnText}>Approve</Text>
                      </TouchableOpacity>
                    )}
                  {item.status !== 'rejected' && item.status !== 'filled' && (
                    <TouchableOpacity style={s.dangerGhostBtn} onPress={() => setRejectTarget(item)}>
                      <Text style={s.dangerGhostText}>Reject</Text>
                    </TouchableOpacity>
                  )}
                  <TouchableOpacity style={s.dangerGhostBtn} onPress={() => deleteJob(item.id)}>
                    <Text style={s.dangerGhostText}>Delete</Text>
                  </TouchableOpacity>
                </View>
              </View>
              )
            }}
          />
        )
      }

      <RejectModal
        visible={!!rejectTarget}
        entityName={rejectTarget?.job_title}
        onConfirm={reason => reject(rejectTarget.id, reason)}
        onCancel={() => setRejectTarget(null)}
      />

      <ActivateJobModal
        visible={!!activateTarget}
        jobTitle={activateTarget?.item?.job_title}
        isRenew={activateTarget?.isRenew}
        onConfirm={ref => activate(activateTarget.item, activateTarget.isRenew, ref)}
        onCancel={() => setActivateTarget(null)}
      />
    </View>
  )
}

// ─── Featured Tab ─────────────────────────────────────────────────────────────
// Generic across the facilities table (garage/grooming/health). "Actively
// featured" = featured_until > now (auto-expires, no cron). Pending = a request
// (featured_requested_at set) not yet featured. Activation writes featured_until
// directly — admin bypasses facilities_guard_update. NO price anywhere.
function FeaturedTab() {
  const [items,  setItems]  = useState([])
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState('pending')
  const [target, setTarget] = useState(null)   // { item, isExtend }

  const TYPE_LABELS = {
    garage: 'Garage', grooming: 'Grooming', pharmacy: 'Pharmacy',
    clinic: 'Clinic', hospital: 'Hospital', dentist: 'Dentist', vet: 'Vet',
  }
  const isActive = it => !!it.featured_until && new Date(it.featured_until) > new Date()

  const load = useCallback(async () => {
    setLoading(true)
    const nowIso = new Date().toISOString()
    let query = supabase
      .from('facilities')
      .select('id, name, type, status, provider_id, phone, featured_until, featured_requested_at')
      .order('created_at', { ascending: false })
    if (filter === 'pending') {
      // Requested, and not currently featured.
      query = query.not('featured_requested_at', 'is', null)
                   .or(`featured_until.is.null,featured_until.lte.${nowIso}`)
    } else if (filter === 'active') {
      query = query.gt('featured_until', nowIso).order('featured_until', { ascending: true })
    } else {
      query = query.or('featured_until.not.is.null,featured_requested_at.not.is.null')
    }
    const { data } = await query
    setItems(data ?? [])
    setLoading(false)
  }, [filter])

  useEffect(() => { load() }, [load])

  // No payment wording — this reaches the consumer app.
  async function notifyFeatured(providerId, name) {
    if (!providerId) return
    const { data: p } = await supabase.from('profiles')
      .select('push_token, preferred_language').eq('id', providerId).maybeSingle()
    const lang  = p?.preferred_language || 'English'
    const title = t('notifFeaturedLiveTitle', lang)
    const body  = t('notifFeaturedLiveBody', lang).replace('{name}', name || '')
    if (p?.push_token) await sendPushNotification(p.push_token, title, body)
    await supabase.rpc('insert_notification', { p_user_id: providerId, p_title: title, p_body: body })
  }

  // Extend from the current window when still featured, else from now.
  async function activate(item, isExtend, days) {
    const base = isExtend && isActive(item) ? new Date(item.featured_until) : new Date()
    const until = new Date(base.getTime() + days * 24 * 60 * 60 * 1000).toISOString()
    await supabase.from('facilities')
      .update({ featured_until: until, featured_requested_at: null, featured_reminded_at: null })
      .eq('id', item.id)
    setTarget(null)
    await notifyFeatured(item.provider_id, item.name)
    load()
  }

  function deactivate(item) {
    Alert.alert('End featured placement?', `"${item.name}" will no longer be pinned.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'End', style: 'destructive', onPress: async () => {
        // Expire now (featured_until in the past) and clear any pending request.
        await supabase.from('facilities')
          .update({ featured_until: new Date().toISOString(), featured_requested_at: null })
          .eq('id', item.id)
        load()
      } },
    ])
  }

  function dismissRequest(item) {
    Alert.alert('Dismiss request?', `Clears the featured request from "${item.name}" without featuring it.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Dismiss', style: 'destructive', onPress: async () => {
        await supabase.from('facilities').update({ featured_requested_at: null }).eq('id', item.id)
        load()
      } },
    ])
  }

  return (
    <View style={{ flex: 1 }}>
      <View style={[s.chipRow, { marginBottom: 12 }]}>
        {['pending', 'active', 'all'].map(f => (
          <TouchableOpacity key={f} style={[s.chip, filter === f && s.chipActive]} onPress={() => setFilter(f)}>
            <Text style={[s.chipText, filter === f && s.chipTextActive]}>{f.charAt(0).toUpperCase() + f.slice(1)}</Text>
          </TouchableOpacity>
        ))}
      </View>

      {loading
        ? <View style={s.center}><ActivityIndicator color={colors.primary} /></View>
        : (
          <FlatList
            data={items}
            keyExtractor={i => i.id}
            contentContainerStyle={s.listContent}
            showsVerticalScrollIndicator={false}
            ListEmptyComponent={<SectionEmpty text={`No ${filter} featured listings.`} />}
            renderItem={({ item }) => {
              const active = isActive(item)
              const expiry = active ? fmtExpiry(item.featured_until) : null
              return (
                <View style={s.card}>
                  <View style={[s.cardRow, { justifyContent: 'space-between', alignItems: 'flex-start' }]}>
                    <View style={{ flex: 1 }}>
                      <Text style={s.cardTitle} numberOfLines={1}>{item.name}</Text>
                      <Text style={s.cardSub}>{TYPE_LABELS[item.type] || item.type}{item.phone ? ` · ${item.phone}` : ''}</Text>
                      {active
                        ? <Text style={[s.cardSub, { color: expiry.color, marginTop: 2 }]}>{expiry.label}</Text>
                        : item.featured_requested_at && (
                          <Text style={[s.cardSub, { marginTop: 2 }]}>
                            Requested {new Date(item.featured_requested_at).toLocaleDateString('en-GB')}
                          </Text>
                        )}
                    </View>
                    <View style={[s.pillGrey, { backgroundColor: (active ? colors.success : colors.accent) + '20', marginLeft: 8 }]}>
                      <Text style={[s.pillText, { color: active ? colors.success : colors.accent }]}>
                        {active ? 'featured' : 'requested'}
                      </Text>
                    </View>
                  </View>

                  <View style={[s.rowActions, { marginTop: 10, marginLeft: 0 }]}>
                    <TouchableOpacity style={s.ghostBtn} onPress={() => setTarget({ item, isExtend: active })}>
                      <Text style={s.ghostBtnText}>{active ? 'Extend' : 'Feature'}</Text>
                    </TouchableOpacity>
                    {active
                      ? (
                        <TouchableOpacity style={s.dangerGhostBtn} onPress={() => deactivate(item)}>
                          <Text style={s.dangerGhostText}>End</Text>
                        </TouchableOpacity>
                      )
                      : item.featured_requested_at && (
                        <TouchableOpacity style={s.dangerGhostBtn} onPress={() => dismissRequest(item)}>
                          <Text style={s.dangerGhostText}>Dismiss</Text>
                        </TouchableOpacity>
                      )}
                  </View>
                </View>
              )
            }}
          />
        )
      }

      <FeatureFacilityModal
        visible={!!target}
        facilityName={target?.item?.name}
        isExtend={target?.isExtend}
        onConfirm={days => activate(target.item, target.isExtend, days)}
        onCancel={() => setTarget(null)}
      />
    </View>
  )
}

// ─── Main ───────────────────────────────────────────────────────────────────

// ─── Moderation ──────────────────────────────────────────────────────────────
// The workflow this screen exists for is: a user says "it won't let me post" →
// find what matched → remove it. Search is therefore the primary control, not a
// convenience: at ~510 terms across 9 scripts, scrolling is not a way to find anything.
//
// Terms are sorted by hit_count DESC by default. That ordering IS the false-positive
// detector — an ordinary word wrongly on the list fires constantly, and a genuine slur
// almost never does. A term at the top with a big number is the thing to look at.
function ModerationTab() {
  const [view, setView]           = useState('terms')
  const [terms, setTerms]         = useState([])
  const [rejections, setRejections] = useState([])
  const [query, setQuery]         = useState('')
  const [newTerm, setNewTerm]     = useState('')
  const [loading, setLoading]     = useState(true)
  const [busy, setBusy]           = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    const [tRes, rRes] = await Promise.all([
      supabase.from('blocked_terms').select('term, hit_count, last_hit_at')
        .order('hit_count', { ascending: false }).order('term'),
      supabase.from('moderation_rejections')
        .select('id, content_type, matched_term, content_text, created_at')
        .order('created_at', { ascending: false }).limit(200),
    ])
    setTerms(tRes.data ?? [])
    setRejections(rRes.data ?? [])
    setLoading(false)
  }, [])

  useEffect(() => { load() }, [load])

  async function addTerm() {
    const raw = newTerm.trim()
    if (!raw) return
    // Run the same normalization the matcher runs. A term pasted from a web page can
    // carry a zero-width joiner or Arabic tashkeel; stored as typed it would be born
    // dead, matching nothing, forever, while looking perfectly correct in this list.
    const normalized = normalizeForModeration(raw)
    if (!normalized) { Alert.alert('Not a usable term', 'That normalizes to nothing.'); return }
    const proceed = async () => {
      setBusy(true)
      const { error } = await supabase.from('blocked_terms').insert({ term: normalized })
      setBusy(false)
      if (error) { Alert.alert('Could not add', error.message); return }
      setNewTerm('')
      invalidateBlockedTerms()
      load()
    }
    if (normalized !== raw.toLowerCase()) {
      Alert.alert(
        'Cleaned up',
        `Storing "${normalized}" — the text you pasted carried invisible or non-semantic characters that would have stopped it matching anything.`,
        [{ text: 'Cancel', style: 'cancel' }, { text: 'Add', onPress: proceed }]
      )
    } else {
      proceed()
    }
  }

  function removeTerm(term) {
    Alert.alert(
      `Remove "${term}"?`,
      'It stops blocking immediately. Other devices catch up within 5 minutes. Its rejection records are deleted with it.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: async () => {
            setBusy(true)
            const { error } = await supabase.from('blocked_terms').delete().eq('term', term)
            setBusy(false)
            if (error) { Alert.alert('Could not remove', error.message); return }
            // Only clears THIS device. Every other client converges on its own 5-minute
            // TTL — there is no push channel for the term list, and inventing one for a
            // list that changes a few times a year would be the wrong trade.
            invalidateBlockedTerms()
            load()
          },
        },
      ]
    )
  }

  const q = normalizeForModeration(query)
  const shown = q ? terms.filter(t2 => normalizeForModeration(t2.term).includes(q)) : terms

  if (loading) return <View style={s.center}><ActivityIndicator color={colors.primary} /></View>

  return (
    <View style={{ flex: 1 }}>
      <View style={[s.chipRow, { marginBottom: 12 }]}>
        {[['terms', `Terms (${terms.length})`], ['log', `Rejections (${rejections.length})`]].map(([k, label]) => (
          <TouchableOpacity key={k} style={[s.chip, view === k && s.chipActive]} onPress={() => setView(k)}>
            <Text style={[s.chipText, view === k && s.chipTextActive]}>{label}</Text>
          </TouchableOpacity>
        ))}
      </View>

      {view === 'terms' ? (
        <>
          <TextInput
            style={[s.input, { marginBottom: 8 }]}
            placeholder="Search terms…"
            placeholderTextColor={colors.textSecondary}
            value={query}
            onChangeText={setQuery}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <View style={{ flexDirection: 'row', gap: 8, marginBottom: 12 }}>
            <TextInput
              style={[s.input, { flex: 1 }]}
              placeholder="Add a term…"
              placeholderTextColor={colors.textSecondary}
              value={newTerm}
              onChangeText={setNewTerm}
              autoCapitalize="none"
              autoCorrect={false}
            />
            <TouchableOpacity
              style={[s.primaryBtn, { marginBottom: 0, paddingHorizontal: 18, justifyContent: 'center' }, (busy || !newTerm.trim()) && s.primaryBtnDisabled]}
              disabled={busy || !newTerm.trim()}
              onPress={addTerm}
            >
              <Text style={s.primaryBtnText}>Add</Text>
            </TouchableOpacity>
          </View>

          <FlatList
            data={shown}
            keyExtractor={item => item.term}
            contentContainerStyle={s.listContent}
            showsVerticalScrollIndicator={false}
            ListEmptyComponent={<SectionEmpty text={query ? `No term matches "${query}".` : 'No blocked terms.'} />}
            renderItem={({ item }) => (
              <View style={s.card}>
                <View style={[s.cardRow, { justifyContent: 'space-between', alignItems: 'center' }]}>
                  <View style={{ flex: 1 }}>
                    <Text style={s.cardTitle}>{item.term}</Text>
                    <Text style={s.cardSub}>
                      {item.hit_count > 0
                        ? `${item.hit_count} rejection${item.hit_count === 1 ? '' : 's'}${item.last_hit_at ? ` · last ${new Date(item.last_hit_at).toLocaleDateString()}` : ''}`
                        : 'never triggered'}
                    </Text>
                  </View>
                  <TouchableOpacity style={s.dangerGhostBtn} onPress={() => removeTerm(item.term)}>
                    <Text style={s.dangerGhostText}>Remove</Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}
          />
        </>
      ) : (
        <FlatList
          data={rejections}
          keyExtractor={item => item.id}
          contentContainerStyle={s.listContent}
          showsVerticalScrollIndicator={false}
          ListEmptyComponent={<SectionEmpty text="No rejections recorded in the last 30 days." />}
          renderItem={({ item }) => (
            <TouchableOpacity
              style={s.card}
              onPress={() => { setQuery(item.matched_term); setView('terms') }}
            >
              <View style={[s.cardRow, { justifyContent: 'space-between', alignItems: 'center' }]}>
                <Text style={s.cardTitle}>{item.matched_term}</Text>
                <View style={s.pillGrey}><Text style={s.pillText}>{item.content_type}</Text></View>
              </View>
              {/* The full submitted text, not a window around the match. A false positive
                  is only recognisable in context — the ZWNJ "therapist" case reads as
                  obviously wrong in a sentence and as a fair block in isolation. */}
              <Text style={[s.cardSub, { marginTop: 6, color: colors.textPrimary }]}>{item.content_text}</Text>
              <Text style={[s.cardSub, { marginTop: 6 }]}>{new Date(item.created_at).toLocaleString()}</Text>
            </TouchableOpacity>
          )}
        />
      )}
    </View>
  )
}

const SHELL_TITLES = { home: 'Admin', reports: 'Reports', partners: 'Partners', users: 'Users', more: 'More' }

export default function AdminScreen({ session, lang, onShowExplore, onShowStudentHub, onShowExploreReview, onShowDovec, dovecPreviewLang, onDovecPreviewLang, openRequest, onOpenRequestHandled }) {
  const dutySwapLost = useRef(null)   // a duty swap whose answer never came: { entryId, oldName, newName, date, coordsMissing, test, checked }
  const adminLang = ADMIN_LANG
  const [tab, setTab] = useState('Dashboard')
  // The shell: 'home' | 'reports' | 'partners' | 'users' | 'more'. statsOpen shows the user counts over Home.
  const [shell, setShell] = useState('home')
  const [statsOpen, setStatsOpen] = useState(false)
  // Global search (read only). search = { query, results } lives here only so Back from an opened result lands on the same list; closing the
  // search clears it (never stored anywhere). fromSearch = the open tab was entered from a result; entry = what that tab starts on.
  const [search, setSearch] = useState(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [fromSearch, setFromSearch] = useState(false)
  const [entry, setEntry] = useState(null)
  const [homeCache, setHomeCache] = useState(null)
  // Tab-bar badge: number, null = could not be read, undefined = not read yet.
  const [reportsCount, setReportsCount] = useState(undefined)
  const applyReportsCount = useRef(null)
  if (!applyReportsCount.current) applyReportsCount.current = countApplier(setReportsCount)
  // Partners switched off: number, null = could not be read, undefined = not read yet. Same ticket rule as the reports count.
  const [partnersOff, setPartnersOff] = useState(undefined)
  const applyPartnersOff = useRef(null)
  if (!applyPartnersOff.current) applyPartnersOff.current = countApplier(setPartnersOff)
  // The photo-review push (App.js openAdminPush). The nonce keys MarketplaceTab, so every tap remounts it on the requested
  // view and reloads the queue, even when that tab is already open on Hidden / Recent. Kept locally: App clears its copy at once.
  const [mkOpen, setMkOpen] = useState(null)
  const [eventsOpenAt, setEventsOpenAt] = useState(undefined)   // the organiser alert: read the list again, never remount
  const [ordersOpen, setOrdersOpen] = useState(null)   // { at, view }: which half of Orders Home asked for
  const [pinBusy, setPinBusy] = useState(false)
  // The Reports tab's Open view closes on Back before the shell goes Home (pattern: App.js dovecBackRef).
  const reportsBackRef = useRef(null)
  const usersBackRef = useRef(null)
  const questionsBackRef = useRef(null)
  // Set only while History questions is on screen: whatever would leave it asks about unsaved text first, and waits out a write.
  const questionsLeaveRef = useRef(null)
  const leaveThen = go => { if (!questionsLeaveRef.current?.(go)) go() }
  // The floating tab bar hides with the keyboard; the body pads by its footprint only while it shows.
  const [kb, setKb] = useState(false)
  const barFootprint = useAdminTabBarFootprint()
  useEffect(() => {
    const a = Keyboard.addListener('keyboardDidShow', () => setKb(true))
    const b = Keyboard.addListener('keyboardDidHide', () => setKb(false))
    return () => { a.remove(); b.remove() }
  }, [])
  const navigateTo = t => setTab(t)
  const clearSearch = () => { setSearch(null); setSearchOpen(false); setFromSearch(false); setEntry(null) }
  const openMore = k => { clearSearch(); setOrdersOpen(null); setTab(k); setShell('more'); setStatsOpen(false) }
  const openOrders = view => { openMore('Orders'); setOrdersOpen({ at: Date.now(), view }) }
  const goShell = k => { setShell(k); setStatsOpen(false) }
  const tabBarPress = k => {
    if (k === shell) { if (search || searchOpen || fromSearch) { setSearch(null); setSearchOpen(false); setFromSearch(false) } goShell(k); return }
    leaveThen(() => {
      if (search || searchOpen || fromSearch) clearSearch()
      goShell(k)
    })
  }
  const backToSearch = () => { setFromSearch(false); setEntry(null); setShell('home'); setSearchOpen(true) }
  const openFromSearch = (k, what) => { setEntry({ ...what, at: Date.now() }); setFromSearch(true); setSearchOpen(false); setStatsOpen(false); setShell(k) }

  useEffect(() => {
    if (!openRequest) return
    // A tab switch now would lose an un-copied Restaurant PIN; left unconsumed, the request runs when the lock clears.
    if (pinBusy) return
    leaveThen(() => {
      clearSearch()
      setTab(openRequest.tab)
      setShell('more')
      setStatsOpen(false)
      if (openRequest.tab === 'Bandabuliya') setMkOpen({ at: openRequest.at, view: openRequest.view })
      if (openRequest.tab === 'Events') setEventsOpenAt(openRequest.at)
    })
    onOpenRequestHandled?.()
  }, [openRequest?.at, pinBusy])

  useEffect(() => {
    let alive = true
    const seq = nextReadSeq()
    loadPendingItems().then(r => { if (alive) applyReportsCount.current(r ? r.count : null, seq) })
    return () => { alive = false }
  }, [shell])

  useEffect(() => {
    const sub = addBackListener(() => {
      if (pinBusy) return true
      if (shell === 'more' && questionsBackRef.current?.()) return true
      if (shell === 'reports' && reportsBackRef.current?.()) return true
      if (shell === 'users' && usersBackRef.current?.()) return true
      if (shell !== 'home' && fromSearch) { backToSearch(); return true }
      if (searchOpen) { clearSearch(); return true }
      if (statsOpen) { setStatsOpen(false); return true }
      if (shell !== 'home') { setShell('home'); return true }
      return false
    })
    return () => sub.remove()
  }, [pinBusy, statsOpen, shell, searchOpen, fromSearch])

  return (
    <SafeAreaView style={s.shellSafe} edges={['top']}>
      <SplashStatusBar style="light" />
      {(shell !== 'home' || statsOpen || searchOpen) && (
      <View style={s.shellHeader}>
        {searchOpen ? (
          <TouchableOpacity style={[s.headerLeft, { minHeight: 44 }]} onPress={clearSearch} activeOpacity={0.7} accessibilityRole="button" accessibilityLabel="Back to Home">
            <Ionicons name="chevron-back" size={22} color="#FFFFFF" />
            <Text style={s.shellHeaderText}>Search</Text>
          </TouchableOpacity>
        ) : statsOpen ? (
          <TouchableOpacity style={[s.headerLeft, { minHeight: 44 }]} onPress={() => setStatsOpen(false)} activeOpacity={0.7} accessibilityRole="button" accessibilityLabel="Back to Home">
            <Ionicons name="chevron-back" size={22} color="#FFFFFF" />
            <Text style={s.shellHeaderText}>Statistics</Text>
          </TouchableOpacity>
        ) : fromSearch && shell !== 'home' ? (
          <TouchableOpacity style={[s.headerLeft, { minHeight: 44 }]} onPress={backToSearch} activeOpacity={0.7} accessibilityRole="button" accessibilityLabel="Back to Search">
            <Ionicons name="chevron-back" size={22} color="#FFFFFF" />
            <Text style={s.shellHeaderText}>Search</Text>
          </TouchableOpacity>
        ) : (
          <View style={s.headerLeft}>
            <View style={s.headerEmblemTile}><Image source={require('../assets/brand/v2/ada-emblem.webp')} style={s.headerIcon} resizeMode="contain" /></View>
            <Text style={s.shellHeaderText}>{SHELL_TITLES[shell]}</Text>
          </View>
        )}
      </View>
      )}
      <View style={[s.shellBody, !kb && { paddingBottom: barFootprint + 8 }]}>
        {shell === 'home' && (searchOpen ? (
          <View style={[s.container, s.shellTabPad]}>
            <GlobalSearch
              query={search?.query ?? ''}
              results={search?.results ?? null}
              onQueryChange={q => setSearch(p => ({ query: q, results: p?.results ?? null }))}
              onResults={res => setSearch(p => (p ? { ...p, results: res } : p))}
              onOpenUser={id => openFromSearch('users', { openId: id })}
              onOpenUsersQuery={q => openFromSearch('users', { query: q })}
              onOpenPartners={q => openFromSearch('partners', { query: q })}
              onOpenReport={key => openFromSearch('reports', { openKey: key })}
            />
          </View>
        ) : statsOpen ? (
          <View style={s.container}>
            <UserCounts
              lang={adminLang}
              onOpenTools={() => openMore('Dashboard')}
              onOpenReports={() => goShell('reports')}
              onOpenCars={() => openMore('Cars')}
              onOpenMarketplace={() => openMore('Bandabuliya')}
              onOpenDataJobs={() => openMore('DataJobs')}
            />
          </View>
        ) : (
          <AdminHome
            onOpenSearch={() => { setSearch({ query: '', results: null }); setSearchOpen(true) }}
            onOpenStats={() => setStatsOpen(true)}
            onOpenReports={() => goShell('reports')}
            onOpenMore={openMore}
            onOpenOrders={openOrders}
            onOpenPartners={() => goShell('partners')}
            onOpenUsers={() => goShell('users')}
            onReportsCount={applyReportsCount.current}
            reportsCount={reportsCount}
            onPartnersOff={applyPartnersOff.current}
            partnersOff={partnersOff}
            cached={homeCache}
            onLoaded={setHomeCache}
          />
        ))}
        {shell === 'reports' && <View style={[s.container, s.shellTabPad]}><ReportsQueue key={entry?.at} onReportsCount={applyReportsCount.current} backRef={reportsBackRef} initialOpenKey={entry?.openKey} onEntryClosed={backToSearch} /></View>}
        {shell === 'partners' && <View style={[s.container, s.shellTabPad]}><PartnersTab key={entry?.at} onOpenMore={openMore} onPartnersOff={applyPartnersOff.current} initialQuery={entry?.query} /></View>}
        {shell === 'users' && <View style={[s.container, s.shellTabPad]}><UsersPanel key={entry?.at} selfId={session?.user?.id} backRef={usersBackRef} initialQuery={entry?.query} initialOpenId={entry?.openId} onEntryClosed={backToSearch} /></View>}
        {shell === 'more' && (
      <View style={s.container}>
        <View style={s.moreTop}>
          <TouchableOpacity style={[s.signOutBtn, s.signOutTall]} onPress={() => leaveThen(() => signOutThisDevice())} accessibilityRole="button" accessibilityLabel="Sign out">
            <Text style={s.signOutText}>Sign out</Text>
          </TouchableOpacity>
        </View>

        <ToolTabs
          tools={TABS}
          active={tab}
          onSelect={k => {
            const go = () => { if (k !== 'Orders') setOrdersOpen(null); setTab(k) }
            if (k === tab) go()
            else leaveThen(go)
          }}
          style={s.tabBar}
          contentContainerStyle={s.tabBarContent}
          renderTool={(k, handlers) => (
            <TouchableOpacity key={k} style={[s.tabBtn, tab === k && s.tabBtnActive, pinBusy && tab !== k && { opacity: 0.45 }]} {...handlers} disabled={pinBusy}>
              <Text style={[s.tabBtnText, tab === k && s.tabBtnTextActive]}>{k === 'RestaurantPins' ? t('adminPinsTab', adminLang) : k === 'RestaurantHours' ? t('adminHoursTitle', adminLang) : k === 'DataJobs' ? t('adminJobsTab', adminLang) : k === 'WeeklyDraw' ? 'Weekly draw' : k === 'HistoryQuestions' ? 'History questions' : k}</Text>
            </TouchableOpacity>
          )}
        />

        <View style={{ flex: 1 }}>
          {tab === 'Dashboard'   && <DashboardTab onNavigate={navigateTo} />}
          {tab === 'Reports'     && <ReportsTab session={session} />}
          {tab === 'Changes'     && <ChangesTab />}
          {tab === 'Claims'      && <ClaimsTab session={session} />}
          {tab === 'Providers'   && <ProvidersTab />}
          {tab === 'Credentials' && <CredentialsTab />}
          {tab === 'Facilities'  && <FacilitiesTab />}
          {tab === 'Duty'        && <DutyTab lang={adminLang} swapLost={dutySwapLost} />}
          {tab === 'Users'       && <UsersTab />}
          {tab === 'Broadcast'   && <BroadcastTab lang={adminLang} />}
          {tab === 'Events'      && <EventsTab openAt={eventsOpenAt} />}
          {tab === 'Properties'    && <PropertiesTab />}
          {tab === 'Agents'        && <AgentsTab />}
          {tab === 'HomeServices'  && <HomeServicesTab />}
          {tab === 'Transport'     && <TransportTab />}
          {tab === 'Insurance'     && <InsuranceTab />}
          {tab === 'Grooming'      && <GroomingTab />}
          {tab === 'Garages'       && <GaragesTab lang={lang} session={session} />}
          {tab === 'Featured'      && <FeaturedTab />}
          {tab === 'BusRoutes'     && <BusRoutesTab />}
          {tab === 'Places'        && <PlacesTab />}
          {tab === 'PlaceClaims'   && <PlaceClaimsTab session={session} />}
          {tab === 'JobPostings'   && <JobPostingsTab />}
          {tab === 'Cars'          && <CarsTab />}
          {tab === 'Rental'        && <RentalFirmsTab />}
          {tab === 'Bandabuliya'   && <MarketplaceTab key={mkOpen?.at ?? 'tab'} initialView={mkOpen?.view} />}
          {tab === 'RestaurantPins' && <RestaurantPinsTab lang={adminLang} onBusyChange={setPinBusy} />}
          {tab === 'RestaurantHours' && <RestaurantHoursTab lang={adminLang} onBusyChange={setPinBusy} />}
          {tab === 'Orders' && <OrdersTab key={ordersOpen?.at ?? 'tab'} lang={adminLang} initialView={ordersOpen?.view} busy={pinBusy} onBusyChange={setPinBusy} />}
          {tab === 'WeeklyDraw'    && <WeeklyDraw />}
          {tab === 'HistoryQuestions' && <HistoryQuestions backRef={questionsBackRef} leaveRef={questionsLeaveRef} onBusyChange={setPinBusy} />}
          {tab === 'DataJobs'      && <DataJobsTab lang={adminLang} />}
          {tab === 'Moderation'    && <ModerationTab />}
        </View>

        <PreviewsSection key={tab} hidden={kb}>
          {/* TEMPORARY (Slice 2) — admins never reach HomeScreen / the customer module
              chain, so the Explore module is previewed from here. REMOVE at Slice 5 when
              the real customer tile ships (gated on MODULE_FLAGS.explore). */}
          {onShowExplore && (
            <TouchableOpacity style={s.explorePreviewBtn} onPress={() => leaveThen(onShowExplore)} activeOpacity={0.85} accessibilityRole="button">
              <Ionicons name="map-outline" size={16} color={colors.primaryDark} />
              <Text style={s.explorePreviewText}>Open Explore (preview)</Text>
            </TouchableOpacity>
          )}

          {/* Dev-only (utils/exploreReview.js): App.js passes this only when EXPLORE_REVIEW,
              which a release bundle folds to false. */}
          {onShowExploreReview && (
            <TouchableOpacity style={s.explorePreviewBtn} onPress={() => leaveThen(onShowExploreReview)} activeOpacity={0.85} accessibilityRole="button">
              <Ionicons name="walk-outline" size={16} color={colors.primaryDark} />
              <Text style={s.explorePreviewText}>Keşfet map (review mode)</Text>
            </TouchableOpacity>
          )}

          {/* Same reason as Explore above: admins never reach the customer module chain, so
              the dark Student Hub (MODULE_FLAGS.studentHub) is previewed from here. */}
          {onShowStudentHub && (
            <TouchableOpacity style={s.explorePreviewBtn} onPress={() => leaveThen(onShowStudentHub)} activeOpacity={0.85} accessibilityRole="button">
              <Ionicons name="school-outline" size={16} color={colors.primaryDark} />
              <Text style={s.explorePreviewText}>Open Student Hub (preview)</Text>
            </TouchableOpacity>
          )}

          {/* Döveç projects (partner, dark until Döveç approves): the customer feed -> project -> enquiry screens, for an admin only. */}
          {onShowDovec && !!onDovecPreviewLang && (
            <Text style={s.previewLangLabel}>Project preview language</Text>
          )}
          {onShowDovec && !!onDovecPreviewLang && (
            <View style={s.dovecLangRow}>
              {[{ key: null, label: 'Follow app language' }, ...LANGUAGES].map(l => {
                const on = (dovecPreviewLang ?? null) === l.key
                return (
                  <TouchableOpacity key={l.key ?? 'follow'} style={[s.dovecLangChip, on && s.dovecLangChipOn]} onPress={() => onDovecPreviewLang(l.key)}
                    activeOpacity={0.85} accessibilityRole="button" accessibilityState={{ selected: on }}>
                    <Text style={[s.dovecLangText, on && s.dovecLangTextOn]}>{l.label}</Text>
                  </TouchableOpacity>
                )
              })}
            </View>
          )}
          {onShowDovec && (
            <TouchableOpacity style={s.explorePreviewBtn} onPress={() => leaveThen(onShowDovec)} activeOpacity={0.85} accessibilityRole="button">
              <Ionicons name="business-outline" size={16} color={colors.primaryDark} />
              <Text style={s.explorePreviewText}>Open Döveç projects (preview)</Text>
            </TouchableOpacity>
          )}
        </PreviewsSection>
      </View>
        )}
      </View>
      <AdminTabBar active={shell} onTabPress={tabBarPress} reportsCount={reportsCount} disabled={pinBusy} hidden={kb} />
    </SafeAreaView>
  )
}

// ─── Styles ─────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  safe:               { flex: 1, backgroundColor: colors.bg },
  container:          { flex: 1, paddingHorizontal: 16 },
  shellTabPad:        { paddingTop: 12 },
  center:             { flex: 1, justifyContent: 'center', alignItems: 'center' },
  header:             { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingTop: 16, paddingBottom: 12 },
  headerLeft:         { flexDirection: 'row', alignItems: 'center', gap: 10 },
  headerEmblemTile:   { backgroundColor: colors.card, padding: 4, borderRadius: radii.sm },
  headerIcon:         { width: 36, height: 36, borderRadius: 8 },
  headerLabel:        { fontSize: 13, fontFamily: 'Inter_700Bold', color: colors.textSecondary, textTransform: 'uppercase', letterSpacing: 0.5 },
  signOutBtn:         { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: colors.dangerLight },
  signOutText:        { fontSize: 13, fontFamily: 'Inter_700Bold', color: colors.dangerInkOnPage },
  explorePreviewBtn:  { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
                        marginHorizontal: 16, marginTop: 10, paddingVertical: 12, borderRadius: 12,
                        borderWidth: 1.5, borderStyle: 'dashed', borderColor: colors.primary,
                        backgroundColor: colors.primaryLight },
  previewLangLabel:   { fontSize: 12, lineHeight: 16, fontFamily: 'Inter_600SemiBold', color: colors.textSecondary, marginHorizontal: 16, marginTop: 14, marginBottom: 6 },
  dovecLangRow:       { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 6, marginHorizontal: 16 },
  dovecLangChip:      { minHeight: TAP, paddingHorizontal: 12, borderRadius: TAP / 2, borderWidth: 1, borderColor: colors.fieldBorder, backgroundColor: 'transparent', alignItems: 'center', justifyContent: 'center' },
  dovecLangChipOn:    { backgroundColor: colors.primaryLight, borderColor: colors.primary },
  dovecLangText:      { fontSize: 12, fontFamily: 'Inter_600SemiBold', color: colors.textSecondary },
  dovecLangTextOn:    { color: colors.primaryDark },
  explorePreviewText: { fontSize: 13, fontFamily: 'Inter_700Bold', color: colors.primaryDark },

  tabBar:             { flexGrow: 0, marginBottom: 16 },
  tabBarContent:      { gap: 8, paddingRight: 4 },
  tabBtn:             { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 20, backgroundColor: colors.cardBg },
  tabBtnActive:       { backgroundColor: colors.primary },
  tabBtnText:         { fontSize: 13, fontFamily: 'Inter_400Regular', color: colors.textSecondary },
  tabBtnTextActive:   { fontSize: 13, fontFamily: 'Inter_700Bold', color: '#fff' },

  tabContent:         { paddingBottom: 40 },
  shellSafe:          { flex: 1, backgroundColor: colors.primaryDark },
  shellHeader:        { flexDirection: 'row', alignItems: 'center', minHeight: 56, paddingHorizontal: 16, backgroundColor: colors.primaryDark },
  shellHeaderText:    { fontSize: 17, fontFamily: 'Inter_700Bold', color: '#FFFFFF' },
  shellBody:          { flex: 1, backgroundColor: colors.pageBase },
  moreTop:            { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', paddingTop: 8, paddingBottom: 8 },
  signOutTall:        { minHeight: 44, justifyContent: 'center', paddingHorizontal: 14 },

  totalCard:          { backgroundColor: colors.cardBg, borderRadius: 16, padding: 16, marginBottom: 10, ...shadow },
  totalValue:         { fontSize: 40, fontFamily: 'Inter_700Bold', color: colors.textPrimary, marginBottom: 4 },
  newRow:             { flexDirection: 'row', gap: 10, marginBottom: 10 },
  newCard:            { flex: 1, backgroundColor: colors.cardBg, borderRadius: 16, paddingVertical: 12, paddingHorizontal: 14, ...shadow },
  newValue:           { fontSize: 22, fontFamily: 'Inter_700Bold', color: colors.textPrimary, marginBottom: 4 },
  trendCard:          { backgroundColor: colors.cardBg, borderRadius: 16, padding: 16, ...shadow },
  trendHead:          { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 10 },
  trendTitle:         { fontSize: 12, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
  trendBars:          { height: 72, flexDirection: 'row', alignItems: 'stretch', borderBottomWidth: 1, borderBottomColor: colors.border },
  trendSlot:          { flex: 1, justifyContent: 'flex-end', paddingHorizontal: 1 },
  trendBar:           { backgroundColor: colors.primary, borderTopLeftRadius: 3, borderTopRightRadius: 3 },
  trendAxis:          { flexDirection: 'row', justifyContent: 'space-between', marginTop: 6 },
  toolsLink:          { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, paddingVertical: 14, marginTop: 8 },
  toolsLinkText:      { fontSize: 13, fontFamily: 'Inter_700Bold', color: colors.primary },
  listContent:        { paddingBottom: 40 },
  sectionTitle:       { fontSize: 11, fontFamily: 'Inter_700Bold', color: colors.textSecondary, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 12 },

  statsGrid:          { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  statCard:           { backgroundColor: colors.cardBg, borderRadius: 16, padding: 16, minWidth: '45%', flex: 1, ...shadow },
  statValue:          { fontSize: 28, fontFamily: 'Inter_700Bold', color: colors.textPrimary, marginBottom: 4 },
  statLabel:          { fontSize: 12, fontFamily: 'Inter_400Regular', color: colors.textSecondary },

  card:               { backgroundColor: colors.cardBg, borderRadius: 16, padding: 14, marginBottom: 10, ...shadow },
  cardSelected:       { borderWidth: 1.5, borderColor: colors.primary },
  cardRow:            { flexDirection: 'row', alignItems: 'flex-start' },
  cardTitle:          { fontSize: 15, fontFamily: 'Inter_700Bold', color: colors.textPrimary, marginBottom: 3 },
  cardSub:            { fontSize: 12, fontFamily: 'Inter_400Regular', color: colors.textSecondary },

  reportHead:         { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 10 },
  reportBadge:        { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, backgroundColor: colors.primaryLight },
  reportBadgeText:    { fontSize: 10, fontFamily: 'Inter_700Bold', color: colors.primary, letterSpacing: 0.5 },
  reportBody:         { fontSize: 14, fontFamily: 'Inter_400Regular', color: colors.textPrimary, lineHeight: 20, marginBottom: 10 },
  reportMissing:      { fontSize: 13, fontFamily: 'Inter_400Regular', color: colors.textSecondary, fontStyle: 'italic', marginBottom: 10 },
  reportMeta:         { fontSize: 12, fontFamily: 'Inter_700Bold', color: colors.danger, marginBottom: 6 },
  reportDetail:       { fontSize: 12, fontFamily: 'Inter_400Regular', color: colors.textSecondary, lineHeight: 17, marginBottom: 3 },
  reportActions:      { flexDirection: 'row', gap: 6, marginTop: 12 },

  rowActions:         { flexDirection: 'row', gap: 6, marginLeft: 8 },
  ghostBtn:           { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 8, backgroundColor: colors.primaryLight },
  ghostBtnText:       { fontSize: 13, fontFamily: 'Inter_700Bold', color: colors.primary },
  dangerGhostBtn:     { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 8, backgroundColor: colors.dangerLight },
  dangerGhostText:    { fontSize: 13, fontFamily: 'Inter_700Bold', color: colors.danger },

  primaryBtn:         { backgroundColor: colors.primary, borderRadius: 14, padding: 15, alignItems: 'center', marginBottom: 12 },
  primaryBtnDisabled: { opacity: 0.45 },
  primaryBtnText:     { fontSize: 15, fontFamily: 'Inter_700Bold', color: '#fff' },

  chipRow:            { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip:               { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 20, borderWidth: 1.5, borderColor: colors.border, backgroundColor: colors.surface },
  chipActive:         { borderColor: colors.primary, backgroundColor: colors.primaryLight },
  chipText:           { fontSize: 13, fontFamily: 'Inter_400Regular', color: colors.textSecondary },
  chipTextActive:     { fontFamily: 'Inter_700Bold', color: colors.primary },

  fieldGroup:         { marginBottom: 16 },
  fieldLabel:         { fontSize: 11, fontFamily: 'Inter_700Bold', color: colors.textSecondary, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 7 },
  input:              { borderWidth: 1.5, borderColor: colors.border, borderRadius: 12, padding: 13, fontSize: 15, fontFamily: 'Inter_400Regular', backgroundColor: colors.surface, color: colors.textPrimary },
  switchRow:          { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 },
  errorText:          { fontFamily: 'Inter_400Regular', color: colors.danger, fontSize: 13, marginTop: 8 },
  empty:              { fontSize: 14, fontFamily: 'Inter_400Regular', color: colors.textSecondary, textAlign: 'center', marginTop: 40 },

  modalHeader:        { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: colors.border },
  modalTitle:         { fontSize: 16, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
  modalCancel:        { fontSize: 16, fontFamily: 'Inter_400Regular', color: colors.textSecondary },
  modalSave:          { fontSize: 16, fontFamily: 'Inter_700Bold', color: colors.primary },
  modalBody:          { paddingHorizontal: 16, paddingTop: 20, paddingBottom: 60 },

  broadcastResult:    { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: colors.successLight, borderRadius: 10, padding: 12, marginBottom: 16 },
  broadcastResultText:{ fontSize: 13, fontFamily: 'Inter_700Bold', color: colors.success, flex: 1 },
  broadcastNote:      { fontSize: 12, fontFamily: 'Inter_400Regular', color: colors.textSecondary, textAlign: 'center', marginTop: 12, lineHeight: 18 },
  divider:            { height: 1, backgroundColor: colors.border, marginVertical: 24 },
  swapFromBanner:     { backgroundColor: colors.accentLight, paddingHorizontal: 16, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.border },
  swapFromLabel:      { fontSize: 11, fontFamily: 'Inter_700Bold', color: colors.textPrimary, textTransform: 'uppercase', letterSpacing: 0.5 },
  swapFromName:       { fontSize: 15, fontFamily: 'Inter_700Bold', color: colors.textPrimary, marginTop: 2 },

  // restaurant PINs
  pinChoice:          { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.cardBg, borderRadius: 14, padding: 14, marginBottom: 8, ...shadow },
  pinChoiceOn:        { backgroundColor: colors.primaryLight },
  pinSecondaryBtn:    { borderRadius: 14, padding: 14, alignItems: 'center', backgroundColor: colors.primaryLight },
  pinOverlay:         { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', padding: 24 },
  pinSheet:           { width: '100%', maxWidth: 360, alignSelf: 'center', backgroundColor: colors.card, borderRadius: radii.widget, padding: 20, paddingBottom: 8 },
  pinTitle:           { ...typeScale.sheetTitle, color: colors.textPrimary, textAlign: 'center' },
  pinDigits:          { fontSize: 44, fontFamily: 'Inter_700Bold', color: colors.textPrimary, letterSpacing: 10, textAlign: 'center',
                        paddingVertical: 20, paddingLeft: 10, writingDirection: 'ltr', fontVariant: ['tabular-nums'] },
  pinOnceRow:         { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, marginBottom: 18,
                        backgroundColor: colors.dangerLight, borderRadius: radii.sm, paddingVertical: 10, paddingHorizontal: 12 },
  pinOnceText:        { fontSize: 14, fontFamily: 'Inter_700Bold', color: colors.dangerInk, flexShrink: 1 },
  pinFeedback:        { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 10, padding: 12, marginTop: 16 },
  pinFeedbackText:    { fontSize: 13, fontFamily: 'Inter_700Bold', flex: 1 },
  hoursDay:           { backgroundColor: colors.cardBg, borderRadius: 14, padding: 14, marginBottom: 8, ...shadow },
  hoursDayHead:       { flexDirection: 'row', alignItems: 'center', gap: 10 },
  hoursSwitchLabel:   { fontSize: 12, fontFamily: 'Inter_400Regular', color: colors.textSecondary },
  hoursTimes:         { flexDirection: 'row', gap: 12, marginTop: 12 },
  hoursFieldLabel:    { fontSize: 11, fontFamily: 'Inter_700Bold', color: colors.textSecondary, marginBottom: 4 },
  hoursInput:         { textAlign: 'center', fontSize: 18, fontVariant: ['tabular-nums'], paddingVertical: 10 },
  hoursDayFoot:       { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 10 },
  hoursChip:          { minHeight: TAP, justifyContent: 'center', borderRadius: 16, paddingVertical: 6, paddingHorizontal: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: 'transparent' },
  hoursChipOn:        { backgroundColor: colors.primaryLight, borderColor: colors.primary },
  hoursChipText:      { fontSize: 12, fontFamily: 'Inter_700Bold', color: colors.textSecondary },
  hoursBar:           { flexShrink: 0, backgroundColor: colors.cardBg, padding: 12, borderTopWidth: 1, borderTopColor: colors.border },

  // urgency cards
  urgencyCard:        { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.cardBg, borderRadius: 14, padding: 14, marginBottom: 8, ...shadow },
  urgencyDot:         { width: 8, height: 8, borderRadius: 4, flexShrink: 0 },
  urgencyLabel:       { flex: 1, fontSize: 14, fontFamily: 'Inter_400Regular', color: colors.textPrimary },
  urgencyBadge:       { borderRadius: 10, paddingHorizontal: 8, paddingVertical: 2, minWidth: 24, alignItems: 'center' },
  urgencyCount:       { fontSize: 12, fontFamily: 'Inter_700Bold', color: '#fff' },
  feedAlarmBox:       { flexDirection: 'row', alignItems: 'flex-start', gap: 10, backgroundColor: colors.dangerBg ?? 'rgba(220,38,38,0.08)', borderWidth: 1.5, borderColor: colors.danger, borderRadius: 14, padding: 14, marginBottom: 16 },
  feedAlarmTitle:     { fontSize: 14, fontFamily: 'Inter_700Bold', color: colors.danger, marginBottom: 3 },
  feedAlarmBody:      { fontSize: 12.5, fontFamily: 'Inter_400Regular', color: colors.textSecondary, lineHeight: 17 },
  allClearBox:        { alignItems: 'center', gap: 10, marginTop: 40 },
  allClearText:       { fontSize: 14, fontFamily: 'Inter_400Regular', color: colors.textSecondary },

  // reject modal
  rejectOverlay:      { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
  rejectSheet:        { backgroundColor: colors.bg, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20, paddingBottom: 36 },
  rejectTitle:        { fontSize: 16, fontFamily: 'Inter_700Bold', color: colors.textPrimary, marginBottom: 4 },
  rejectSub:          { fontSize: 13, fontFamily: 'Inter_400Regular', color: colors.textSecondary, marginBottom: 14 },
  rejectInput:        { borderWidth: 1.5, borderColor: colors.border, borderRadius: 12, padding: 13, fontSize: 14, fontFamily: 'Inter_400Regular', backgroundColor: colors.surface, color: colors.textPrimary, minHeight: 88, marginBottom: 16 },
  rejectBtnRow:       { flexDirection: 'row', gap: 10 },
  rejectCancelBtn:    { flex: 1, paddingVertical: 13, borderRadius: 12, borderWidth: 1.5, borderColor: colors.border, alignItems: 'center' },
  rejectCancelText:   { fontSize: 14, fontFamily: 'Inter_700Bold', color: colors.textSecondary },
  rejectConfirmBtn:   { flex: 1, paddingVertical: 13, borderRadius: 12, backgroundColor: colors.danger, alignItems: 'center' },
  rejectConfirmText:  { fontSize: 14, fontFamily: 'Inter_700Bold', color: '#fff' },

  // document rows
  docsSection:        { marginTop: 10, backgroundColor: colors.primaryLight, borderRadius: 10, padding: 10, gap: 6 },
  docsSectionLabel:   { fontSize: 10, fontFamily: 'Inter_700Bold', color: colors.primary, letterSpacing: 0.5, marginBottom: 2 },
  claimIdentity:      { marginTop: 8, backgroundColor: colors.surface, borderRadius: 10, borderWidth: 1, borderColor: colors.border, padding: 10, gap: 5 },
  claimIdentityLabel: { fontSize: 9, fontFamily: 'Inter_700Bold', color: colors.textSecondary, letterSpacing: 0.5, marginBottom: 3 },
  claimDetailRow:     { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  claimDetailKey:     { width: 118, fontSize: 11, fontFamily: 'Inter_400Regular', color: colors.textSecondary },
  claimDetailVal:     { flex: 1, fontSize: 12, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
  claimDetailKey_tax: { fontSize: 14, color: colors.primary },
  docRow:             { flexDirection: 'row', alignItems: 'center', gap: 6 },
  docRowText:         { flex: 1, fontSize: 13, fontFamily: 'Inter_400Regular', color: colors.primary },

  // diff rows
  diffRow:            { flexDirection: 'row', alignItems: 'flex-start', flexWrap: 'wrap', gap: 4, paddingVertical: 7, borderBottomWidth: 1, borderBottomColor: colors.border },
  diffField:          { fontSize: 11, fontFamily: 'Inter_700Bold', color: colors.textSecondary, textTransform: 'uppercase', width: 80, paddingTop: 1, flexShrink: 0 },
  diffCurrent:        { fontSize: 12, fontFamily: 'Inter_400Regular', color: colors.danger, flex: 1 },
  diffProposed:       { fontSize: 12, fontFamily: 'Inter_700Bold', color: colors.success, flex: 1 },

  // status pills
  pillText:           { fontSize: 11, fontFamily: 'Inter_700Bold', color: '#fff', textTransform: 'capitalize' },
  pillGreen:          { alignSelf: 'flex-start', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 20, backgroundColor: colors.success },
  pillOrange:         { alignSelf: 'flex-start', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 20, backgroundColor: colors.accent },
  pillRed:            { alignSelf: 'flex-start', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 20, backgroundColor: colors.danger },
  pillBlue:           { alignSelf: 'flex-start', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 20, backgroundColor: colors.primary },
  pillPurple:         { alignSelf: 'flex-start', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 20, backgroundColor: '#7C3AED' },
  pillGrey:           { alignSelf: 'flex-start', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 20, backgroundColor: colors.textSecondary },
})
