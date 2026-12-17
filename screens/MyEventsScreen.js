import { useState, useEffect, useCallback, useMemo } from 'react'
import { View, Text, ScrollView, TouchableOpacity, TextInput, RefreshControl, KeyboardAvoidingView, Platform, StyleSheet } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { supabase } from '../lib/supabase'
import { ScreenHeader, PageCanvas, Button, BottomSheet, CardSkeleton, EmptyState, ErrorState, RemoteImage } from '../components/ui'
import { colors, category, type, radii, font, elevation, press, TAP, listBottomPad } from '../constants/theme'
import { t, tCount } from '../constants/i18n'
import {
  buildLists, groupByMonth, repeatCandidate, missingCount, draftDeleteInfo, fixItems, fixSource, metaLine, initialsOf, firstPhoto,
  dayNumber, weekdayShort, monthTitle,
} from '../utils/myEvents'

// ─── Etkinliklerim (events organiser, slice 1) ──────────────────────────────────────────────────────
// The caller's own events and submissions through my_event_submissions() (20261290), grouped in three tabs. Read-only in this
// slice: rows do not open anything yet (the add form, the sent / fix screens and edit are later slices).

const NAME_MIN = 2
const NAME_MAX = 60
const POSTER_BUCKET = 'event-submissions'
const POSTER_SIGN_SECONDS = 3600

// The monthly allowance has no RPC for a personal (unlinked) account, so the bar gets null and draws nothing. Slice 3 wires data in.
const ALLOWANCE = { left: null, limit: null }

const cap = s => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s)

// An RPC error → the i18n key to show. Never the raw message.
function nameErrorKey(error) {
  const m = String(error?.message ?? '')
  if (m.includes('EVENTS_CLOSED')) return 'evOrgErrClosed'
  if (m.includes('ADULT_ONLY')) return 'evOrgAdultOnly'
  if (m.includes('BANNED')) return 'contentBannedUser'
  if (m.includes('BLOCKED')) return 'contentBlockedTerm'
  if (m.includes('BAD_FIELDS')) return 'evOrgNameShort'
  if (m.includes('AUTH_REQUIRED')) return 'evOrgErrGeneric'
  if (/network|fetch|timeout|timed out|offline|connection/i.test(m)) return 'evOrgErrNet'
  return 'evOrgErrGeneric'
}

// ─── Pieces (defined outside the screen so a re-render never remounts them) ────────────────────────

function OrganiserCard({ name, lang, onEdit }) {
  return (
    <View style={s.orgCard}>
      <View style={s.initials}>
        {name
          ? <Text style={s.initialsText} numberOfLines={1}>{initialsOf(name)}</Text>
          : <Ionicons name="person-outline" size={20} color={colors.primaryDark} />}
      </View>
      <View style={s.orgBody}>
        <Text style={[s.orgName, !name && s.orgNameEmpty]} numberOfLines={2}>{name || t('evOrgNameEmpty', lang)}</Text>
        <Text style={s.orgHint}>{t('evOrgNameHint', lang)}</Text>
      </View>
      <TouchableOpacity onPress={onEdit} style={s.orgEdit} activeOpacity={press.small} accessibilityRole="button"
        accessibilityLabel={`${t('uiEdit', lang)}: ${t('evOrgNameTitle', lang)}`}>
        <Text style={s.orgEditText}>{t('uiEdit', lang)}</Text>
      </TouchableOpacity>
    </View>
  )
}

function Segments({ tab, counts, lang, onChange }) {
  const items = [['upcoming', 'evOrgTabUpcoming'], ['drafts', 'evOrgTabDrafts'], ['past', 'evOrgTabPast']]
  return (
    <View style={s.segTrack} accessibilityRole="tablist">
      {items.map(([key, label]) => {
        const on = tab === key
        const n = counts[key]
        return (
          <TouchableOpacity key={key} style={[s.seg, on && s.segOn]} onPress={() => onChange(key)} activeOpacity={press.small}
            accessibilityRole="tab" accessibilityState={{ selected: on }}>
            <Text style={[s.segText, on && s.segTextOn]} numberOfLines={1}>{n ? `${t(label, lang)} · ${n}` : t(label, lang)}</Text>
          </TouchableOpacity>
        )
      })}
    </View>
  )
}

// The status line of a row: { text, color } and the optional box under it.
function statusOf(row, lang) {
  const raw = row.raw
  switch (row.kind) {
    case 'draft': {
      const n = missingCount(raw)
      return { text: n > 0 ? `${t('evOrgSDraft', lang)} · ${tCount('evOrgMissing', n, lang)}` : t('evOrgSDraft', lang), color: colors.textSecondary }
    }
    case 'pending': return { text: t('evOrgSReview', lang), color: category.explore.ink }
    case 'needs_fix': return { text: t('evOrgSFix', lang), color: colors.dangerInkOnPage }
    case 'live': {
      if (fixSource(row)) return { text: t('evOrgSFix', lang), color: colors.dangerInkOnPage }
      const going = Number(raw.going) || 0
      return { text: going >= 3 ? `${t('evOrgSLive', lang)} · ${t('evGoingCount', lang).replace('{n}', String(going))}` : t('evOrgSLive', lang), color: colors.primaryDark }
    }
    case 'hidden': return { text: t('evOrgSHidden', lang), color: colors.textSecondary }
    case 'cancelled': return { text: t('evOrgSCancelled', lang), color: colors.textSecondary }
    case 'removed': return { text: t('evOrgSRemoved', lang), color: colors.textSecondary }
    default: return null
  }
}

function FixBox({ row, lang }) {
  const items = fixItems(row)
  const first = String(items[0]?.note ?? '').trim() || t('evOrgFixGeneric', lang)
  const text = items.length > 1 ? t('evOrgFixMore', lang).replace('{first}', first).replace('{n}', String(items.length - 1)) : first
  return (
    <View style={s.fixBox}>
      <Text style={s.fixText}>{text}</Text>
      <Text style={s.fixCta}>{t('evOrgFixCta', lang)}</Text>
    </View>
  )
}

function GreyBox({ text }) {
  return <View style={s.greyBox}><Text style={s.greyText}>{text}</Text></View>
}

function EventRow({ row, lang, posterUri }) {
  const raw = row.raw
  const status = statusOf(row, lang)
  const dated = !!row.startIso
  const title = String(raw.title ?? '').trim() || t('evOrgUntitled', lang)
  const meta = metaLine(row)
  const del = row.kind === 'draft' ? draftDeleteInfo(raw.last_touched_at, lang) : null
  const note = String(raw.admin_note ?? '').trim()
  return (
    <View style={s.row}>
      <View style={s.rowTop}>
        <View style={s.dayBlock}>
          <Text style={s.dayNum}>{dated ? dayNumber(row.startIso) : '–'}</Text>
          {dated && <Text style={s.dayWeek} numberOfLines={1}>{weekdayShort(row.startIso, lang)}</Text>}
        </View>
        <View style={s.poster}>
          {posterUri
            ? <RemoteImage source={{ uri: posterUri }} style={StyleSheet.absoluteFill} resizeMode="cover" />
            : <Ionicons name="image-outline" size={22} color={colors.textSecondary} />}
        </View>
        <View style={s.rowBody}>
          <Text style={s.rowTitle} numberOfLines={2}>{title}</Text>
          {!!meta && <Text style={s.rowMeta} numberOfLines={1}>{meta}</Text>}
          {!!status && <Text style={[s.rowStatus, { color: status.color }]}>{status.text}</Text>}
          {!!del && <Text style={s.rowMeta}>{del.today ? t('evOrgDeleteToday', lang) : t('evOrgDeleteOn', lang).replace('{date}', del.date)}</Text>}
        </View>
      </View>
      {(row.kind === 'needs_fix' || (row.kind === 'live' && fixSource(row))) && <FixBox row={row} lang={lang} />}
      {row.kind === 'live' && !fixSource(row) && row.edit?.state === 'pending' && <GreyBox text={t('evOrgEditInReview', lang)} />}
      {row.kind === 'hidden' && <GreyBox text={t('evOrgHiddenNote', lang)} />}
      {row.kind === 'removed' && <GreyBox text={note ? `${t('evOrgRemovedNote', lang)}\n${note}` : t('evOrgRemovedNote', lang)} />}
    </View>
  )
}

function RepeatCard({ row, lang }) {
  return (
    <View style={s.repeat}>
      <Ionicons name="repeat" size={20} color={colors.primaryDark} />
      <View style={s.repeatBody}>
        <Text style={s.repeatQ}>{t('evOrgRepeatQ', lang).replace('{event}', String(row.raw.title).trim())}</Text>
        <Text style={s.repeatCta}>{t('evOrgRepeatCta', lang)}</Text>
      </View>
    </View>
  )
}

// Sticky white bar: the monthly allowance line. `limit` null = the place has no limit (or it is unknown): no line, no bar.
export function AllowanceBar({ left, limit, lang, bottomInset = 0 }) {
  if (limit == null) return null
  const text = left > 0
    ? tCount('evOrgAllowance', left, lang).replace('{limit}', String(limit))
    : t('evOrgAllowanceZero', lang).replace('{limit}', String(limit))
  return (
    <View style={[s.bar, { paddingBottom: Math.max(bottomInset, 12) + 4 }]}>
      <Text style={s.barText}>{text}</Text>
    </View>
  )
}

function HowSheet({ visible, lang, onClose }) {
  return (
    <BottomSheet visible={visible} onClose={onClose} title={t('evOrgHow', lang)} lang={lang}>
      <View style={s.steps}>
        {['evOrgHow1', 'evOrgHow2', 'evOrgHow3'].map((k, i) => (
          <View key={k} style={s.step}>
            <View style={s.stepNum}><Text style={s.stepNumText}>{i + 1}</Text></View>
            <Text style={s.stepText}>{t(k, lang)}</Text>
          </View>
        ))}
        <Text style={s.stepNote}>{t('evOrgDraftNote', lang)}</Text>
      </View>
      <Button title={t('done', lang)} onPress={onClose} fullWidth style={{ marginTop: 8 }} />
    </BottomSheet>
  )
}

function NameSheet({ visible, initial, lang, onClose, onSaved, onBanned }) {
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)
  useEffect(() => { if (visible === true) { setValue(initial ?? ''); setErr(null); setBusy(false) } }, [visible])

  async function save() {
    const v = value.trim()
    const len = Array.from(v).length
    if (len < NAME_MIN || len > NAME_MAX) { setErr('evOrgNameShort'); return }
    setBusy(true); setErr(null)
    try {
      const { data, error } = await supabase.rpc('set_organizer_name', { p_name: v })
      if (error) {
        const key = nameErrorKey(error)
        setBusy(false)
        if (key === 'contentBannedUser') { onBanned(); return }
        setErr(key)
        return
      }
      setBusy(false)
      onSaved(typeof data === 'string' && data ? data : v)
    } catch { setBusy(false); setErr('evOrgErrNet') }
  }

  return (
    <BottomSheet visible={visible} onClose={onClose} title={t('evOrgNameTitle', lang)} lang={lang}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <Text style={s.sheetHint}>{t('evOrgNameHint', lang)}</Text>
        <TextInput
          style={s.input} value={value} onChangeText={v => { setValue(v); if (err) setErr(null) }}
          maxLength={NAME_MAX} autoCapitalize="words" autoCorrect={false} returnKeyType="done" onSubmitEditing={save}
          placeholder={t('evOrgNameEmpty', lang)} placeholderTextColor={colors.textSecondary}
          accessibilityLabel={t('evOrgNameTitle', lang)}
        />
        {!!err && <Text style={s.sheetError} accessibilityRole="alert">{t(err, lang)}</Text>}
        <Button title={t('save', lang)} onPress={save} loading={busy} fullWidth style={{ marginTop: 14 }} />
      </KeyboardAvoidingView>
    </BottomSheet>
  )
}

// ─── Screen ──────────────────────────────────────────────────────────────────────────────────────────

export default function MyEventsScreen({ session, lang, onBack }) {
  const insets = useSafeAreaInsets()
  const uid = session?.user?.id
  const [rows, setRows] = useState(null)
  const [failed, setFailed] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [name, setName] = useState(null)
  const [banned, setBanned] = useState(false)
  const [tab, setTab] = useState('upcoming')
  const [posters, setPosters] = useState({})   // private path → signed url
  const [now, setNow] = useState(() => new Date())
  const [sheet, setSheet] = useState(null)      // 'how' | 'name' | 'banned' | null

  const load = useCallback(async () => {
    try {
      const [subs, prof, ban] = await Promise.all([
        supabase.rpc('my_event_submissions'),
        supabase.from('profiles').select('organizer_display_name').eq('id', uid).maybeSingle(),
        supabase.from('profiles').select('ugc_banned_until').eq('id', uid).maybeSingle(),
      ])
      if (subs.error) throw subs.error
      setRows(Array.isArray(subs.data) ? subs.data : [])
      if (!prof.error) setName(prof.data?.organizer_display_name ?? null)
      // Best effort: a failed read just means the ban shows up as the server's answer when the name is saved.
      if (!ban.error) setBanned(!!ban.data?.ugc_banned_until && Date.parse(ban.data.ugc_banned_until) > Date.now())
      setNow(new Date())
      setFailed(false)
    } catch { setFailed(true) }
  }, [uid])
  useEffect(() => { load() }, [load])

  async function refresh() { setRefreshing(true); await load(); setRefreshing(false) }

  const lists = useMemo(() => (rows ? buildLists(rows, now) : null), [rows, now])

  // Submission photos are private paths: one batch of signed links. A failure just leaves the neutral placeholder.
  useEffect(() => {
    if (!rows) return
    const paths = rows.filter(r => r?.type === 'submission' && r.kind !== 'edit').map(firstPhoto).filter(p => typeof p === 'string' && p && !/^https?:/i.test(p))
    if (!paths.length) return
    let gone = false
    ;(async () => {
      try {
        const { data, error } = await supabase.storage.from(POSTER_BUCKET).createSignedUrls(paths, POSTER_SIGN_SECONDS)
        if (gone || error || !Array.isArray(data)) return
        const map = {}
        data.forEach(d => { if (d?.signedUrl && !d.error) map[d.path] = d.signedUrl })
        setPosters(map)
      } catch { /* placeholders stay */ }
    })()
    return () => { gone = true }
  }, [rows])

  function posterOf(row) {
    if (row.type === 'event') {
      // Public photos leave the public folder once an event ends, is cancelled, hidden or removed: only a live event has one to show.
      return row.kind === 'live' && Array.isArray(row.raw.images) && /^https?:/i.test(row.raw.images[0] ?? '') ? row.raw.images[0] : null
    }
    const p = firstPhoto(row.raw)
    if (typeof p !== 'string' || !p) return null
    return /^https?:/i.test(p) ? p : posters[p] ?? null
  }

  function editName() {
    if (banned) { setSheet('banned'); return }
    setSheet('name')
  }

  const counts = lists ? { upcoming: lists.upcoming.length, drafts: lists.drafts.length, past: 0 } : { upcoming: 0, drafts: 0, past: 0 }
  const allEmpty = !!lists && !lists.upcoming.length && !lists.drafts.length && !lists.past.length
  const repeat = lists && tab === 'upcoming' ? repeatCandidate(lists, now) : null
  const barShown = ALLOWANCE.limit != null

  function renderGroups(list) {
    return groupByMonth(list).map(g => (
      <View key={g.key ?? 'undated'}>
        {!!g.key && <Text style={s.month}>{cap(monthTitle(g.key, lang))}</Text>}
        {g.rows.map(r => <EventRow key={r.key} row={r} lang={lang} posterUri={posterOf(r)} />)}
      </View>
    ))
  }

  let body = null
  if (lists) {
    const list = lists[tab]
    body = (
      <>
        {allEmpty ? (
          <EmptyState icon="calendar-outline" category="explore" style={{ marginTop: 8 }}
            title={t('evOrgEmpty1', lang)} message={t('evOrgEmpty2', lang)} />
        ) : (
          <>
            <Segments tab={tab} counts={counts} lang={lang} onChange={setTab} />
            {tab === 'drafts' && list.length > 0 && <Text style={s.draftNote}>{t('evOrgDraftNote', lang)}</Text>}
            {list.length === 0 ? <Text style={s.emptyTab}>{t('evOrgEmptyTab', lang)}</Text> : renderGroups(list)}
            {!!repeat && <RepeatCard row={repeat} lang={lang} />}
          </>
        )}
      </>
    )
  }

  return (
    <PageCanvas>
      <SafeAreaView style={s.safe} edges={['top']}>
        <View style={s.headerWrap}>
          <ScreenHeader title={t('evOrgRow', lang)} onBack={onBack} lang={lang}
            actions={[{ icon: 'help-circle-outline', onPress: () => setSheet('how'), accessibilityLabel: t('evOrgHow', lang) }]} />
        </View>
        {failed && !rows ? (
          <ErrorState lang={lang} onRetry={() => { setFailed(false); load() }} style={{ marginTop: 40 }} />
        ) : !rows ? (
          <View style={s.content}>{[0, 1, 2].map(i => <CardSkeleton key={i} height={96} style={{ marginBottom: 12 }} />)}</View>
        ) : (
          <ScrollView
            style={s.scroll}
            contentContainerStyle={[s.content, { paddingBottom: barShown ? 20 : listBottomPad(insets) }]}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.primary} colors={[colors.primary]} />}
            showsVerticalScrollIndicator={false}
          >
            <OrganiserCard name={name} lang={lang} onEdit={editName} />
            {failed && <ErrorState lang={lang} compact onRetry={() => { setFailed(false); load() }} style={{ marginBottom: 12 }} />}
            {body}
          </ScrollView>
        )}
        <AllowanceBar left={ALLOWANCE.left} limit={ALLOWANCE.limit} lang={lang} bottomInset={insets.bottom} />
      </SafeAreaView>

      <HowSheet visible={sheet === 'how'} lang={lang} onClose={() => setSheet(null)} />
      <NameSheet visible={sheet === 'name'} initial={name} lang={lang} onClose={() => setSheet(null)}
        onSaved={n => { setName(n); setSheet(null) }} onBanned={() => { setBanned(true); setSheet('banned') }} />
      <BottomSheet visible={sheet === 'banned'} onClose={() => setSheet(null)} title={t('evOrgNameTitle', lang)} lang={lang}>
        <Text style={s.sheetBody}>{t('contentBannedUser', lang)}</Text>
        <Button title={t('done', lang)} onPress={() => setSheet(null)} fullWidth style={{ marginTop: 16 }} />
      </BottomSheet>
    </PageCanvas>
  )
}

const s = StyleSheet.create({
  safe:        { flex: 1 },
  headerWrap:  { flexShrink: 0 },
  scroll:      { flex: 1 },
  content:     { paddingHorizontal: 16, paddingTop: 4 },

  orgCard:     { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.card, borderRadius: radii.card, padding: 14, marginBottom: 16, ...elevation.card },
  initials:    { width: 44, height: 44, borderRadius: 22, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center' },
  initialsText:{ ...type.rowTitle, color: colors.primaryDark },
  orgBody:     { flex: 1, minWidth: 0 },
  orgName:     { ...type.rowTitle, color: colors.textPrimary },
  orgNameEmpty:{ color: colors.textSecondary },
  orgHint:     { ...type.meta, color: colors.textSecondary, marginTop: 2 },
  orgEdit:     { minHeight: TAP, minWidth: TAP, paddingHorizontal: 6, alignItems: 'center', justifyContent: 'center' },
  orgEditText: { ...type.small, fontFamily: font.semibold, color: colors.primaryDark },

  segTrack:    { flexDirection: 'row', backgroundColor: colors.soft, borderRadius: radii.md, padding: 3, marginBottom: 12 },
  seg:         { flex: 1, minHeight: 38, borderRadius: radii.sm, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 },
  segOn:       { backgroundColor: colors.card, ...elevation.card },
  segText:     { ...type.small, fontFamily: font.medium, color: colors.textSecondary },
  segTextOn:   { fontFamily: font.semibold, color: colors.primaryDark },

  draftNote:   { ...type.small, color: colors.textSecondaryOnPage, marginBottom: 10 },
  emptyTab:    { ...type.body, color: colors.textSecondaryOnPage, textAlign: 'center', marginTop: 32 },
  month:       { ...type.meta, fontFamily: font.semibold, color: colors.textSecondaryOnPage, marginTop: 8, marginBottom: 8 },

  row:         { backgroundColor: colors.card, borderRadius: radii.card, padding: 12, marginBottom: 10, ...elevation.card },
  rowTop:      { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  dayBlock:    { width: 36, alignItems: 'center', paddingTop: 2 },
  dayNum:      { ...type.sheetTitle, color: colors.textPrimary },
  dayWeek:     { ...type.caption, color: colors.textSecondary },
  poster:      { width: 56, height: 70, borderRadius: radii.md, overflow: 'hidden', backgroundColor: colors.soft, alignItems: 'center', justifyContent: 'center' },
  rowBody:     { flex: 1, minWidth: 0, gap: 2 },
  rowTitle:    { ...type.rowTitle, color: colors.textPrimary },
  rowMeta:     { ...type.small, color: colors.textSecondary },
  rowStatus:   { ...type.small, fontFamily: font.semibold, marginTop: 2 },

  fixBox:      { marginTop: 10, padding: 10, borderRadius: radii.md, backgroundColor: colors.dangerLight },
  fixText:     { ...type.small, color: colors.textPrimary },
  fixCta:      { ...type.small, fontFamily: font.semibold, color: colors.dangerInkOnPage, marginTop: 6 },
  greyBox:     { marginTop: 10, padding: 10, borderRadius: radii.md, backgroundColor: colors.soft },
  greyText:    { ...type.small, color: colors.textSecondary },

  repeat:      { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 6, padding: 14, borderRadius: radii.card,
                 borderWidth: 1.5, borderStyle: 'dashed', borderColor: colors.fieldBorder, backgroundColor: 'transparent' },
  repeatBody:  { flex: 1, minWidth: 0 },
  repeatQ:     { ...type.rowTitle, color: colors.textPrimary },
  repeatCta:   { ...type.small, color: colors.textSecondary, marginTop: 2 },

  bar:         { flexShrink: 0, backgroundColor: colors.card, paddingHorizontal: 20, paddingTop: 14, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  barText:     { ...type.small, color: colors.textSecondary, textAlign: 'center' },

  steps:       { gap: 14, paddingVertical: 8 },
  step:        { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  stepNum:     { width: 28, height: 28, borderRadius: 14, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center' },
  stepNumText: { ...type.small, fontFamily: font.bold, color: colors.primaryDark },
  stepText:    { flex: 1, ...type.body, color: colors.textPrimary, paddingTop: 3 },
  stepNote:    { ...type.small, color: colors.textSecondary, marginTop: 2 },

  sheetHint:   { ...type.small, color: colors.textSecondary, marginBottom: 10 },
  sheetBody:   { ...type.body, color: colors.textPrimary, marginTop: 4 },
  sheetError:  { ...type.small, color: colors.dangerInk, marginTop: 8 },
  input:       { minHeight: 48, borderWidth: 1, borderColor: colors.fieldBorder, borderRadius: radii.md, paddingHorizontal: 14,
                 ...type.body, color: colors.textPrimary, backgroundColor: colors.card },
})
