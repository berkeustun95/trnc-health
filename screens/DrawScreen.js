// The weekly draw: loads what the server says about this account and shows one view of it
// (components/checkins/draw/views.js). Reached only behind CHECKIN_DRAW. Draft until the lawyer has read it.
import { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import { View, ScrollView, StyleSheet, AppState, Linking, useWindowDimensions } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { supabase } from '../lib/supabase'
import { space } from '../constants/theme'
import { t } from '../constants/i18n'
import { DRAW_RULES_VERSION } from '../constants/checkinDraw'
import {
  loadDrawStatus, loadDrawRules, loadCheckinParts, joinDraw, loadMyPrizes, loadGuardianLinks, prizeToAnnounce, guardianAge,
} from '../utils/checkinDraw'
import { PageCanvas, ScreenHeader, ErrorState, EmptyState, InfoBanner } from '../components/ui'
import { CardSkeleton } from '../components/ui/Skeleton'
import KeyboardAwareForm from '../components/KeyboardAwareForm'
import { DRAW_VIEWS, viewFor } from '../components/checkins/draw/views'
import { headingScale, Body } from '../components/checkins/draw/common'
import OffLinks from '../components/checkins/draw/OffLinks'
import PrizeView from '../components/checkins/draw/PrizeView'

const EMAIL = 'getadaapp@gmail.com'
// MISSING is the server's answer that there is no such thing; every other refusal or failure is no answer.
const answered = res => !!res && (res.ok || res.code === 'MISSING')
// The actions are pinned only where they cannot eat the screen; otherwise they scroll with the rest.
const PIN_MAX_FONT_SCALE = 1.15
const PIN_MIN_HEIGHT = 640

// Views that belong to an account; a guest is shown the main one.
const ACCOUNT_VIEWS = ['guardian', 'teen', 'prize']
const TITLES = { rules: 'drawRules', guardian: 'drawGuardianTitle', teen: 'drawTeenTitle', prize: 'drawPrizeTitle' }

const JOIN_ERRORS = {
  BANNED: 'drawNotOpen',
  NOT_OPEN: 'drawNotOpen',
  AUTH_REQUIRED: 'drawErrAuth',
  NETWORK: 'drawErrNetwork',
}

export default function DrawScreen({ session, lang, birthDate, initialView = 'main', from, ended = false, onBack, backRef,
  onCreateAccount, onAddBirthDate, onOpenMap, onOpenPrivacy }) {
  const insets = useSafeAreaInsets()
  const { height, fontScale } = useWindowDimensions()
  const uid = session?.user?.id ?? null
  // Every sub view goes back to the one that opened it; `from` restores that after the privacy page.
  const [stack, setStack] = useState(() => [...new Set(['main', from, initialView].filter(Boolean).map(viewFor))])
  const anonymous = !!session?.user?.is_anonymous
  const top = stack[stack.length - 1]
  const open = next => setStack(s => (s[s.length - 1] === next ? s : [...s, next]))
  const back = () => setStack(s => s.slice(0, -1))
  const [draft, setDraft] = useState({ uid: null, code: '', agreed: false })   // the child's code and consent tick, kept while the rules are read
  const [data, setData] = useState(null)        // { uid, status, parts, rules, prizes, links }
  const sent = useRef(false)                    // a waiting prize or question opens itself once
  const [join, setJoin] = useState(null)        // { uid, busy, error, stale }
  const [mailFailed, setMailFailed] = useState(false)
  const mine = data && data.uid === uid ? data : null
  // No row only means no prize this week: prizes and guardian links live on without one.
  const off = !!mine && (mine.status.code === 'MISSING' || mine.parts.code === 'MISSING'
    || (mine.parts.ok && !mine.parts.parts.draw)
    || (mine.rules.ok && !mine.rules.rules))
  // Switched off, a prize that is still open stays visible, and a child who won may still add a guardian.
  const openPrizes = useMemo(() => (off ? mine.prizes.filter(p => p.state === 'active') : []), [off, mine?.prizes])
  const childOpen = openPrizes.some(p => p.role === 'child')
  // An adult may type a child's code while it is off; the server takes only one from a child with an open prize.
  const age = guardianAge(birthDate)
  const codeOpen = off && !anonymous && age !== 'under' && mine.parts.ok && (top === 'teen' || (top === 'rules' && stack.includes('teen')))
  // Otherwise there is one screen while off, whichever view was asked for: one title, one way back.
  const view = off ? (codeOpen || (childOpen && top === 'guardian') ? top : 'main')
    : anonymous && ACCOUNT_VIEWS.includes(top) ? 'main' : top
  // Off, the main view has nothing for someone who came to type a code, so back leaves.
  const leaves = view === 'main' || (off && view === 'teen')
  const request = useRef(0)
  const joinLock = useRef(false)
  const uidRef = useRef(uid)
  uidRef.current = uid

  // Only the newest request lands, and only for the account that is still signed in.
  const load = useCallback(async () => {
    // A late caller from the account before must not outdate this account's read.
    if (uidRef.current !== uid) return
    const id = ++request.current
    const [status, parts, rules, prizes, links] = await Promise.all([
      loadDrawStatus(supabase, lang), loadCheckinParts(supabase), loadDrawRules(supabase),
      anonymous ? null : loadMyPrizes(supabase, lang), anonymous ? null : loadGuardianLinks(supabase),
    ])
    if (id !== request.current || uidRef.current !== uid) return
    // A failed re-read keeps what this account already has; a server answer, "no row" or "off" included, replaces it.
    setData(prev => {
      const old = prev?.uid === uid ? prev : null
      const keep = (res, name) => (answered(res) || !old?.[name].ok ? res : old[name])
      const list = (res, name) => (answered(res) ? res[name] ?? [] : old?.[name] ?? [])
      return {
        uid, status: keep(status, 'status'), parts: keep(parts, 'parts'), rules: keep(rules, 'rules'),
        prizes: list(prizes, 'prizes'), links: list(links, 'links'),
        linksRead: answered(links) ? links.ok : !!old?.linksRead,
        // A guest has no links to read.
        linksFailed: !anonymous && !answered(links) && !old?.linksRead,
      }
    })
  }, [uid, lang, anonymous])

  useEffect(() => {
    load()
    const sub = AppState.addEventListener('change', state => { if (state === 'active') load() })
    return () => { request.current += 1; sub?.remove() }
  }, [load])

  useEffect(() => {
    if (!backRef) return
    backRef.current = () => { if (!leaves) { back(); return true } return false }
    return () => { backRef.current = null }
  }, [backRef, leaves])

  const myJoin = join && join.uid === uid ? join : null
  const status = mine?.status.ok ? mine.status.status : null
  const failed = !!mine && !mine.status.ok && mine.status.code !== 'MISSING'
  // "No prize this week" is said only when every read answered and the draw is on.
  const noPrize = !!mine && mine.status.ok && !mine.status.status && mine.parts.ok && mine.parts.parts.draw
    && mine.rules.ok && !!mine.rules.rules
  const rulesVersion = mine?.rules.ok ? mine.rules.rules?.rules_version : null
  const staleRules = !!myJoin?.stale || (!!rulesVersion && rulesVersion !== DRAW_RULES_VERSION)

  // Switched off on the server, a link that exists can still be seen and ended. Nothing else is offered.
  const offLinks = off ? mine.links.filter(l => l.kind === 'guardian' || l.kind === 'teen') : []
  const hasOffLinks = offLinks.length > 0

  // Every draw push lands here, so what it was about is found and opened.
  useEffect(() => {
    if (!mine || (off && !childOpen) || sent.current) return
    sent.current = true
    if (view !== 'main' || ended) return
    const prize = prizeToAnnounce(mine.prizes)
    // Switched off, the prize is already on the main view.
    if (!off && prize && !prize.seen) open('prize')
    else if (mine.links.some(l => l.kind === 'waiting')) open('guardian')
  }, [mine, off])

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

  const goBack = () => { if (!leaves) back(); else onBack?.() }

  function body() {
    if (off && view === 'main') {
      const paused = openPrizes.length > 0
      // Unread is not the same as none.
      const linked = hasOffLinks ? <OffLinks key={`links-${uid}`} lang={lang} links={offLinks} prizes={mine.prizes} paused={paused} reload={load} />
        : mine.linksFailed ? <ErrorState lang={lang} message={t('drawLoadError', lang)} onRetry={() => { setData(null); load() }} />
        : null
      if (!paused) return linked ?? <EmptyState icon="gift-outline" title={t('drawUnavailable', lang)} />
      return (
        <>
          <Body text={t('drawPausedPrize', lang)} strong center />
          <PrizeView key={uid} {...viewProps} paused prizes={openPrizes} />
          {linked}
        </>
      )
    }
    if (view === 'main') {
      if (!mine) return <><CardSkeleton height={96} /><CardSkeleton height={180} /></>
      if (failed) return <ErrorState lang={lang} message={t(mine.status.code === 'NETWORK' ? 'drawErrNetwork' : 'drawLoadError', lang)} onRetry={() => { setData(null); load() }} />
    }
    return <Current key={uid} {...viewProps} />
  }

  const Current = DRAW_VIEWS[view]
  const viewProps = {
    session,
    lang,
    status,
    noPrize,
    guest: anonymous || (!!status && status.eligibility === null),
    ended,
    links: mine?.links ?? [],
    linksRead: !!mine?.linksRead,
    prizes: mine?.prizes ?? [],
    off,
    age,
    draft: draft.uid === uid ? draft.code : '',
    onDraft: code => setDraft(d => ({ uid, code, agreed: d.uid === uid && d.code === code && d.agreed })),
    agreed: draft.uid === uid && draft.agreed,
    onAgreed: agreed => setDraft(d => ({ uid, code: d.uid === uid ? d.code : '', agreed })),
    questions: !!(mine?.parts.ok && mine.parts.parts.questions),
    staleRules,
    joining: !!myJoin?.busy,
    joinError: myJoin?.error,
    mailFailed,
    email: EMAIL,
    reload: load,
    onJoin,
    onRetry: load,
    onRules: () => open('rules'),
    onGuardian: () => open('guardian'),
    onTeen: () => open('teen'),
    onPrize: () => open('prize'),
    onWriteUs: writeUs,
    onCreateAccount,
    onAddBirthDate,
    onOpenMap,
    onOpenPrivacy: () => onOpenPrivacy?.(stack[stack.length - 2]),
  }
  const ready = view === 'main' && !off && !!mine && !failed
  const footer = ready ? Current.footer?.(viewProps) : null
  const pinned = !!footer && fontScale <= PIN_MAX_FONT_SCALE && height >= PIN_MIN_HEIGHT

  return (
    <PageCanvas>
      <SafeAreaView style={s.safe} edges={['top']}>
        <ScreenHeader adaHeading titleMaxScale={headingScale(lang)} onBack={goBack} title={t(view === 'teen' && age === 'under' ? 'drawMyLinks' : TITLES[view] ?? 'drawTitle', lang)} lang={lang} />
        <KeyboardAwareForm>
          <ScrollView key={view} keyboardShouldPersistTaps="handled" contentContainerStyle={[s.content, { paddingBottom: pinned ? space[16] : insets.bottom + space[32] }]}>
            {ended && view === 'main' && <InfoBanner message={t('drawEnded', lang)} />}
            {body()}
            {!pinned && !!footer && <View style={s.inline}>{footer}</View>}
          </ScrollView>
          {pinned && (
            <View testID="draw-footer" style={[s.footer, { paddingBottom: insets.bottom + space[12] }]}>{footer}</View>
          )}
        </KeyboardAwareForm>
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
