// The weekly draw: loads what the server says about this account and shows one view of it
// (components/checkins/draw/views.js). Reached only behind CHECKIN_DRAW. Draft until the lawyer has read it.
import { useState, useEffect, useRef, useCallback } from 'react'
import { View, ScrollView, StyleSheet, AppState, Linking, useWindowDimensions } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { supabase } from '../lib/supabase'
import { space } from '../constants/theme'
import { t } from '../constants/i18n'
import { DRAW_RULES_VERSION } from '../constants/checkinDraw'
import { loadDrawStatus, loadDrawRules, loadCheckinParts, joinDraw } from '../utils/checkinDraw'
import { PageCanvas, ScreenHeader, ErrorState, EmptyState, InfoBanner } from '../components/ui'
import { CardSkeleton } from '../components/ui/Skeleton'
import { DRAW_VIEWS, viewFor } from '../components/checkins/draw/views'

const EMAIL = 'getadaapp@gmail.com'
// The actions are pinned only where they cannot eat the screen; otherwise they scroll with the rest.
const PIN_MAX_FONT_SCALE = 1.15
const PIN_MIN_HEIGHT = 640

const JOIN_ERRORS = {
  BANNED: 'drawNotOpen',
  NOT_OPEN: 'drawNotOpen',
  AUTH_REQUIRED: 'drawErrAuth',
  NETWORK: 'drawErrNetwork',
}

export default function DrawScreen({ session, lang, initialView = 'main', ended = false, onBack, backRef,
  onCreateAccount, onAddBirthDate, onOpenMap, onOpenPrivacy }) {
  const insets = useSafeAreaInsets()
  const { height, fontScale } = useWindowDimensions()
  const uid = session?.user?.id ?? null
  const [view, setView] = useState(() => viewFor(initialView))
  const [data, setData] = useState(null)        // { uid, status, parts, rules }
  const [join, setJoin] = useState(null)        // { uid, busy, error, stale }
  const [mailFailed, setMailFailed] = useState(false)
  const request = useRef(0)
  const joinLock = useRef(false)
  const uidRef = useRef(uid)
  uidRef.current = uid

  // Only the newest request lands, and only for the account that is still signed in.
  const load = useCallback(async () => {
    const id = ++request.current
    const [status, parts, rules] = await Promise.all([
      loadDrawStatus(supabase, lang), loadCheckinParts(supabase), loadDrawRules(supabase),
    ])
    if (id !== request.current || uidRef.current !== uid) return
    setData({ uid, status, parts, rules })
  }, [uid, lang])

  useEffect(() => {
    load()
    const sub = AppState.addEventListener('change', state => { if (state === 'active') load() })
    return () => { request.current += 1; sub?.remove() }
  }, [load])

  useEffect(() => {
    if (!backRef) return
    backRef.current = () => { if (view !== 'main') { setView('main'); return true } return false }
    return () => { backRef.current = null }
  }, [backRef, view])

  const mine = data && data.uid === uid ? data : null
  const myJoin = join && join.uid === uid ? join : null
  const status = mine?.status.ok ? mine.status.status : null
  const failed = !!mine && !mine.status.ok && mine.status.code !== 'MISSING'
  const off = !!mine && !failed && (!status
    || (mine.parts.ok && !mine.parts.parts.draw)
    || (mine.rules.ok && !mine.rules.rules))
  const rulesVersion = mine?.rules.ok ? mine.rules.rules?.rules_version : null
  const staleRules = !!myJoin?.stale || (!!rulesVersion && rulesVersion !== DRAW_RULES_VERSION)

  async function onJoin() {
    if (joinLock.current) return
    joinLock.current = true
    const who = uid
    setJoin({ uid: who, busy: true })
    const res = await joinDraw(supabase)
    if (uidRef.current === who) {
      if (res.ok || res.code === 'NOT_OPEN' || res.code === 'PART_OFF' || res.code === 'MISSING') await load()
      if (uidRef.current === who) {
        setJoin(res.ok || res.code === 'PART_OFF' || res.code === 'MISSING' ? null
          : res.code === 'OLD_RULES' ? { uid: who, stale: true }
          : { uid: who, error: JOIN_ERRORS[res.code] ?? 'drawErrGeneric' })
      }
    }
    joinLock.current = false
  }

  function writeUs() {
    setMailFailed(false)
    Linking.openURL(`mailto:${EMAIL}?subject=${encodeURIComponent(t('drawMailSubject', lang))}`)
      .catch(() => setMailFailed(true))
  }

  const goBack = () => { if (view !== 'main') setView('main'); else onBack?.() }

  function body() {
    if (off) return <EmptyState icon="gift-outline" title={t('drawUnavailable', lang)} />
    if (view === 'main') {
      if (!mine) return <><CardSkeleton height={96} /><CardSkeleton height={180} /></>
      if (failed) return <ErrorState lang={lang} message={t('drawLoadError', lang)} onRetry={() => { setData(null); load() }} />
    }
    return <Current {...viewProps} />
  }

  const Current = DRAW_VIEWS[view]
  const viewProps = {
    session,
    lang,
    status,
    guest: !!session?.user?.is_anonymous || (!!status && status.eligibility === null),
    questions: !!(mine?.parts.ok && mine.parts.parts.questions),
    staleRules,
    joining: !!myJoin?.busy,
    joinError: myJoin?.error,
    mailFailed,
    email: EMAIL,
    reload: load,
    onJoin,
    onRetry: load,
    onRules: () => setView('rules'),
    onGuardian: DRAW_VIEWS.guardian ? () => setView('guardian') : null,
    onWriteUs: writeUs,
    onCreateAccount,
    onAddBirthDate,
    onOpenMap,
    onOpenPrivacy,
  }
  const ready = !off && !!mine && !failed
  const footer = ready ? Current.footer?.(viewProps) : null
  const pinned = !!footer && fontScale <= PIN_MAX_FONT_SCALE && height >= PIN_MIN_HEIGHT

  return (
    <PageCanvas>
      <SafeAreaView style={s.safe} edges={['top']}>
        <ScreenHeader adaHeading onBack={goBack} title={t(view === 'rules' ? 'drawRules' : 'drawTitle', lang)} lang={lang} />
        <ScrollView key={view} contentContainerStyle={[s.content, { paddingBottom: pinned ? space[16] : insets.bottom + space[32] }]}>
          {ended && view === 'main' && <InfoBanner message={t('drawEnded', lang)} />}
          {body()}
          {!pinned && !!footer && <View style={s.inline}>{footer}</View>}
        </ScrollView>
        {pinned && (
          <View testID="draw-footer" style={[s.footer, { paddingBottom: insets.bottom + space[12] }]}>{footer}</View>
        )}
      </SafeAreaView>
    </PageCanvas>
  )
}

const s = StyleSheet.create({
  safe:    { flex: 1 },
  content: { padding: space[16], gap: space[16] },
  inline:  { gap: space[8] },
  footer:  { paddingHorizontal: space[16], paddingTop: space[8], gap: space[8], flexShrink: 0 },
})
