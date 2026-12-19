import { useState, useEffect, useCallback } from 'react'
import { View, Text, ScrollView, TouchableOpacity, TextInput, RefreshControl, KeyboardAvoidingView, Platform, StyleSheet } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { supabase } from '../lib/supabase'
import { ScreenHeader, PageCanvas, Button, BottomSheet, CardSkeleton, ErrorState } from '../components/ui'
import { colors, type, radii, font, elevation, press, TAP } from '../constants/theme'
import { t } from '../constants/i18n'
import { initialsOf } from '../utils/myEvents'
import OrganiserEventList, { AllowanceBar } from '../components/events/OrganiserEventList'
import OrganiserStatePreview from '../components/events/OrganiserStatePreview'
import { useOrgStatePreview, previewRows } from '../utils/orgStatePreview'
import { readPersonalAllowance } from '../utils/orgAllowance'

// ─── Etkinliklerim (events organiser, slice 1) ──────────────────────────────────────────────────────
// The caller's own events and submissions through my_event_submissions() (20261290), grouped in three tabs. Read-only in this
// slice 1: rows did not open anything. Slice 2: "Etkinlik ekle" and a draft row open the add form (EventFormScreen, through App); the sent / fix screens and edit are later slices.

const NAME_MIN = 2
const NAME_MAX = 60
// The monthly allowance has no read RPC for a personal (unlinked) account, so the bar gets null and draws no line (a place's hub reads it from my_places).
// After a send, the form shows the limit sentence only when the server refuses (no spots left). A Preview switch can show the 0-left bar.
const ALLOWANCE = { left: null, limit: null }
const ALLOWANCE_ZERO_PREVIEW = { left: 0, limit: 8 }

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

export default function MyEventsScreen({ session, lang, onBack, onAddEvent, onOpenDraft }) {
  const insets = useSafeAreaInsets()
  const uid = session?.user?.id
  const [rows, setRows] = useState(null)
  const [failed, setFailed] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [name, setName] = useState(null)
  const [banned, setBanned] = useState(false)
  const [now, setNow] = useState(() => new Date())
  const [sheet, setSheet] = useState(null)      // 'how' | 'name' | 'banned' | null
  const [personal, setPersonal] = useState(null)   // { left, limit } of an account without a place, null = unknown
  const pv = useOrgStatePreview()
  const [pvRow, setPvRow] = useState(null)
  const closePv = useCallback(() => setPvRow(null), [])

  const load = useCallback(async () => {
    try {
      const [subs, prof, ban] = await Promise.all([
        supabase.rpc('my_event_submissions'),
        supabase.from('profiles').select('organizer_display_name').eq('id', uid).maybeSingle(),
        supabase.from('profiles').select('ugc_banned_until').eq('id', uid).maybeSingle(),
      ])
      if (subs.error) throw subs.error
      // A place's events live in İşletmem (the hub); this list is the personal ones only.
      setRows(Array.isArray(subs.data) ? subs.data.filter(r => !r?.owner_place_id) : [])
      if (!prof.error) setName(prof.data?.organizer_display_name ?? null)
      // Best effort: a failed read just means the ban shows up as the server's answer when the name is saved.
      if (!ban.error) setBanned(!!ban.data?.ugc_banned_until && Date.parse(ban.data.ugc_banned_until) > Date.now())
      try { setPersonal(await readPersonalAllowance()) } catch { setPersonal(null) }
      setNow(new Date())
      setFailed(false)
    } catch { setFailed(true) }
  }, [uid])
  useEffect(() => { load() }, [load])

  async function refresh() { setRefreshing(true); await load(); setRefreshing(false) }

  const shownRows = rows && (pv && pv !== 'zero' && pv !== 'brake') ? [...previewRows(pv, now), ...rows] : rows
  const allowance = pv === 'zero' ? ALLOWANCE_ZERO_PREVIEW : personal ?? ALLOWANCE

  function editName() {
    if (banned) { setSheet('banned'); return }
    setSheet('name')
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
            contentContainerStyle={[s.content, { paddingBottom: 20 }]}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.primary} colors={[colors.primary]} />}
            showsVerticalScrollIndicator={false}
          >
            <OrganiserCard name={name} lang={lang} onEdit={editName} />
            {failed && <ErrorState lang={lang} compact onRetry={() => { setFailed(false); load() }} style={{ marginBottom: 12 }} />}
            <OrganiserEventList rows={shownRows} now={now} lang={lang} uid={uid} onOpenDraft={onOpenDraft} onChanged={load} onPreview={setPvRow} />
          </ScrollView>
        )}
        {!!rows && (
          <AllowanceBar left={allowance.left} limit={allowance.limit} lang={lang} bottomInset={insets.bottom}>
            <Button title={t('evOrgAddEvent', lang)} icon="add" size="lg" onPress={() => onAddEvent?.()} fullWidth wrap />
          </AllowanceBar>
        )}
      </SafeAreaView>

      <OrganiserStatePreview row={pvRow} lang={lang} onClose={closePv} />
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
