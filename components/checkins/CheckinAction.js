// "Buradayım" on a place page (CHECKINS gate). Who may check in and from how far is decided
// by check_in() in 20261092; this file asks for location, pre-checks the fix and explains
// each refusal. The first check-in goes through CheckinNoticeSheet: a username and the
// "others will see this" notice, or nothing is saved (approved 2026-10-02).
import { useEffect, useRef, useState } from 'react'
import { View, Text, TextInput, ScrollView, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import * as Location from 'expo-location'
import { supabase } from '../../lib/supabase'
import { askedFix } from '../../utils/locationServices'
import { requestWithPrimer } from '../../utils/permissionPrimer'
import { metresBetween } from '../../constants/walkingRoutes'
import { loadCheckinPrefs, acceptNotice, checkIn, precheck, CHECKIN_ACCURACY_M } from '../../utils/checkins'
import { useDisplayNameCheck, displayNameSaveError, NameFeedback } from '../DisplayNameCheck'
import { Button, BottomSheet } from '../ui'
import useCheckinQuestion from './question/useCheckinQuestion'
import { questionSheetProps } from './question/questionSheet'
import { colors, type, radii } from '../../constants/theme'
import { t } from '../../constants/i18n'

// A first fix is often coarse; one more try at the best accuracy before giving up.
export async function bestFix() {
  let best = null
  for (let i = 0; i < 2; i++) {
    const loc = await askedFix(Location.Accuracy.Highest)
    if (!loc) break
    const fix = { latitude: loc.coords.latitude, longitude: loc.coords.longitude, accuracy: loc.coords.accuracy }
    if (!best || fix.accuracy < best.accuracy) best = fix
    if (best.accuracy <= CHECKIN_ACCURACY_M) break
  }
  return best
}

// One line per outcome. Literal t() calls, so the i18n coverage scan sees every key.
export function Outcome({ code, already, metres, lang }) {
  if (already) return <Text style={s.ok}>{t('checkinAlready', lang)}</Text>
  if (code === 'DONE') return <Text style={s.ok}>{t('checkinDone', lang)}</Text>
  let msg
  if (code === 'TOO_FAR') {
    msg = t('checkinTooFar', lang)
    if (metres) msg += ' ' + t('checkinDistance', lang).replace('{n}', String(metres))
  }
  else if (code === 'LOW_ACCURACY' || code === 'BAD_FIX') msg = t('checkinLowAccuracy', lang)
  else if (code === 'NO_LOCATION') msg = t('checkinNoLocation', lang)
  else if (code === 'TOO_FAST') msg = t('checkinTooFast', lang)
  else if (code === 'DAILY_LIMIT') msg = t('checkinDailyLimit', lang)
  else if (code === 'BANNED' || code === 'NOT_ELIGIBLE') msg = t('checkinNotAllowed', lang)
  else if (code === 'PLACE_NOT_FOUND') msg = t('checkinPlaceGone', lang)
  else if (code === 'NETWORK') msg = t('checkinOffline', lang)
  else msg = t('checkinFailed', lang)
  return <Text style={s.err}>{msg}</Text>
}

// Title and button keep to this scale; the notice, the field and its feedback grow with the phone's text size and scroll.
const FIXED_TEXT_SCALE = 1.3

export function CheckinNoticeSheet({ visible, uid, currentName, lang, onClose, onAccepted }) {
  const [name, setName] = useState('')
  const [nameState, setNameState] = useDisplayNameCheck(currentName ? '' : name)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const needsName = !currentName
  const scrollRef = useRef(null)
  const typing = useRef(false)
  const at = useRef({ block: 0, input: 0, feedback: 0, error: 0, view: 0, content: 0, flashed: false, refusedAtSave: false }).current
  const refused = !!nameState && !['checking', 'available', 'short', 'long'].includes(nameState.status)
  // The notice is long. When the keyboard shrinks the sheet, or a message appears, bring what matters into view: an error,
  // else while typing, or when the save itself refused the name, the field, or the reason when the two do not fit together.
  function reveal(shrank) {
    let y
    if (error && !(shrank && typing.current)) y = at.error
    else if (typing.current || (refused && at.refusedAtSave)) {
      const field = at.block + at.input
      y = refused && at.content - field > at.view ? at.block + at.feedback : field
    } else return
    scrollRef.current?.scrollTo({ y: Math.max(0, Math.min(y, at.content - at.view)), animated: true })
  }
  // iPhone hides its scroll bar until the first scroll: show it once, so the field below the notice is not missed.
  function hintScroll() {
    if (at.flashed || !at.view || at.content <= at.view) return
    at.flashed = true
    scrollRef.current?.flashScrollIndicators()
  }
  function onViewLayout(e) {
    const { height } = e.nativeEvent.layout
    const shrank = height < at.view
    at.view = height
    hintScroll()
    if (shrank) reveal(true)
  }
  useEffect(() => {
    typing.current = false; at.view = 0; at.content = 0; at.flashed = false; at.refusedAtSave = false
    setError(null)
  }, [visible])
  useEffect(() => { if (at.refusedAtSave) reveal() }, [nameState])
  function changeName(v) { at.refusedAtSave = false; setName(v); setError(null) }
  const canGo = !busy && (!needsName || nameState?.status === 'available')

  async function confirm() {
    setBusy(true); setError(null)
    if (needsName) {
      const { error: err, status } = await supabase.from('profiles').update({ display_name: name.trim() }).eq('id', uid)
      if (err) {
        const nameErr = await displayNameSaveError(err, name.trim())
        if (nameErr) { at.refusedAtSave = true; setNameState(nameErr) } else setError(status === 0 ? t('checkinOffline', lang) : t('checkinFailed', lang))
        setBusy(false); return
      }
    }
    const res = await acceptNotice(supabase)
    setBusy(false)
    if (!res.ok) { setError(res.code === 'NETWORK' ? t('checkinOffline', lang) : t('checkinFailed', lang)); return }
    onAccepted(res.isPublic)
  }

  return (
    <BottomSheet visible={visible === true} onClose={onClose} title={t('checkinNoticeTitle', lang)} lang={lang}
      liftForKeyboard="all" titleMaxScale={FIXED_TEXT_SCALE}>
      <ScrollView ref={scrollRef} style={s.scroll} contentContainerStyle={s.scrollBody} keyboardShouldPersistTaps="handled"
        persistentScrollbar onLayout={onViewLayout} onContentSizeChange={(_, h) => { at.content = h; hintScroll(); reveal() }}>
        <View style={s.noticeRow}>
          <Ionicons name="eye-outline" size={20} color={colors.primaryDark} />
          <Text style={[s.body, s.noticeText]}>{t('checkinNoticeBody', lang)}</Text>
        </View>
        {needsName ? (
          <View onLayout={e => { at.block = e.nativeEvent.layout.y }}>
            <Text style={s.label}>{t('checkinNameLabel', lang)}</Text>
            <TextInput style={s.input} onLayout={e => { at.input = e.nativeEvent.layout.y }}
              onFocus={() => { typing.current = true }} onBlur={() => { typing.current = false }} value={name} onChangeText={changeName} autoCapitalize="none" autoCorrect={false}
              placeholder={t('checkinNamePlaceholder', lang)} placeholderTextColor={colors.textSecondary}
              accessibilityLabel={t('checkinNameLabel', lang)} />
            <View onLayout={e => { at.feedback = e.nativeEvent.layout.y; reveal() }}>
              <NameFeedback state={nameState} lang={lang} onPick={changeName} />
            </View>
          </View>
        ) : (
          <Text style={s.body}>{t('checkinShownAs', lang).replace('{name}', currentName)}</Text>
        )}
        {!!error && (
          <Text style={[s.err, s.sheetErr]} accessibilityLiveRegion="polite"
            onLayout={e => { at.error = e.nativeEvent.layout.y; reveal() }}>{error}</Text>
        )}
      </ScrollView>
      <View style={s.footer}>
        <Button title={t('checkinNoticeConfirm', lang)} onPress={confirm} loading={busy} disabled={!canGo} fullWidth wrap maxScale={FIXED_TEXT_SCALE} />
      </View>
    </BottomSheet>
  )
}

// `questionBlocked`: the host has a Modal of its own open, so the history question must not open over it.
export default function CheckinAction({ place, session, lang, onRequireAccount, onCheckedIn, questionBlocked = false, style }) {
  const uid = session?.user?.id
  const [phase, setPhase] = useState('idle')        // idle | working | done
  const [outcome, setOutcome] = useState(null)      // { code, already, metres }
  const [notice, setNotice] = useState(null)        // prefs while the sheet is open
  const question = useCheckinQuestion({ session, lang, blocked: !!notice || questionBlocked === true })
  const placeId = useRef(place.id)
  placeId.current = place.id
  useEffect(() => () => question.cancel(), [place.id])

  async function run() {
    setPhase('working'); setOutcome(null)
    const perm = await requestWithPrimer('location')
    if (perm.status !== 'granted') { setPhase('idle'); setOutcome({ code: 'NO_LOCATION' }); return }
    let fix = null
    try { fix = await bestFix() } catch { fix = null }
    if (!fix) { setPhase('idle'); setOutcome({ code: 'NO_LOCATION' }); return }
    const pre = precheck(place, fix)
    if (pre) {
      setPhase('idle')
      setOutcome({ code: pre, metres: pre === 'TOO_FAR' ? Math.round(metresBetween(fix, place)) : null })
      return
    }
    const res = await checkIn(supabase, place.id, fix)
    if (!res.ok) { setPhase('idle'); setOutcome({ code: res.code }); return }
    setPhase('done'); setOutcome({ code: 'DONE', already: res.already })
    onCheckedIn?.()
    if (placeId.current === place.id) question.ask(res.id)
  }

  async function press() {
    if (onRequireAccount?.('checkinGuestGate')) return
    question.cancel()
    setPhase('working'); setOutcome(null)
    const { prefs, code } = await loadCheckinPrefs(supabase, uid)
    if (!prefs) { setPhase('idle'); setOutcome({ code }); return }
    if (!prefs.display_name || !prefs.checkins_notice_at) { setPhase('idle'); setNotice(prefs); return }
    run()
  }

  return (
    <View style={style}>
      <Button variant={phase === 'done' ? 'secondary' : 'primary'} icon={phase === 'done' ? 'checkmark-circle' : 'location'}
        title={t('checkinCta', lang)} onPress={press} loading={phase === 'working'} disabled={phase === 'done'} fullWidth />
      {!!outcome && <Outcome {...outcome} lang={lang} />}
      <CheckinNoticeSheet visible={!!notice} uid={uid} currentName={notice?.display_name} lang={lang}
        onClose={() => setNotice(null)}
        onAccepted={() => { setNotice(null); run() }} />
      {question.phase !== 'hidden' && (
        <BottomSheet visible={question.open === true} {...questionSheetProps(question, lang, question.cancel)} />
      )}
    </View>
  )
}

const s = StyleSheet.create({
  scroll:    { flexGrow: 0, flexShrink: 1 },
  scrollBody:{ gap: 14 },
  footer:    { flexShrink: 0, paddingTop: 14, paddingBottom: 8 },
  sheetErr:  { marginTop: 0 },
  noticeRow: { flexDirection: 'row', gap: 10, alignItems: 'flex-start', backgroundColor: colors.primaryLight,
               borderRadius: radii.md, padding: 12 },
  body:      { ...type.body, color: colors.textPrimary },
  noticeText:{ flex: 1 },
  label:     { ...type.meta, color: colors.textSecondary, marginBottom: 6 },
  input:     { ...type.body, color: colors.textPrimary, borderWidth: 1.5, borderColor: colors.border,
               borderRadius: radii.md, paddingHorizontal: 14, paddingVertical: 12, backgroundColor: colors.card },
  ok:        { ...type.small, color: colors.primaryDark, marginTop: 8, textAlign: 'center' },
  err:       { ...type.small, color: colors.dangerInk, marginTop: 8, textAlign: 'center' },
})
