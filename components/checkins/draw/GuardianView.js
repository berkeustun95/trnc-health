// The teen's side of a guardian link. Every state is what the server says; the phone only notices that a
// code it was shown has run out, because expired codes never arrive. Draft until the lawyer has read it.
import { useState, useEffect, useRef } from 'react'
import { View, Text, Share, StyleSheet } from 'react-native'
import { colors, type, space } from '../../../constants/theme'
import { t } from '../../../constants/i18n'
import { supabase } from '../../../lib/supabase'
import { loadGuardianLinks, createGuardianCode, confirmGuardian, formatGuardianCode, hasUnfitGuardian, openChildPrize } from '../../../utils/checkinDraw'
import { Card, Button, ErrorState, InlineAlert } from '../../ui'
import { CardSkeleton } from '../../ui/Skeleton'
import { Heading, NamedHeading, Body, CodeText, fill, errorKey, cyprusDay, cyprusDayTime, guardianButtonScale, endLink, removeErrorKey, removeWords, RemoveDialog } from './common'
import { useServerRead } from './useServerRead'

const CREATE_ERRORS = { PART_OFF: 'drawOffTeen', NOT_NEEDED: 'drawErrNotNeeded', TOO_MANY: 'drawErrTooManyCodes', ALREADY_LINKED: 'drawErrAlreadyLinked' }
const CONFIRM_ERRORS = {
  PART_OFF: 'drawOffTeen',
  NOTHING_WAITING: 'drawErrNothingWaiting',
  EXPIRED: 'drawErrCodeExpired',
  NOT_NEEDED: 'drawErrNotNeeded',
  ALREADY_LINKED: 'drawErrAlreadyLinked',
  GUARDIAN_NOT_ELIGIBLE: 'drawErrGuardianNotEligible',
}

const expired = (iso, now) => !!iso && Date.parse(iso) <= now

export default function GuardianView({ session, lang, status, prizes, ended, off = false, onOpenMap, reload: reloadScreen }) {
  const uid = session?.user?.id ?? null
  // Each answer carries its turn, so one asked before a new code cannot say what became of it.
  const reads = useRef(0)
  const readLinks = async () => {
    const turn = ++reads.current
    return { ...await loadGuardianLinks(supabase), turn }
  }
  const [read, reload] = useServerRead(readLinks, uid, r => r.links.some(l => l.kind === 'code'))
  const [busy, setBusy] = useState(null)       // 'code' | 'yes' | 'no' | 'remove'
  const [error, setError] = useState(null)
  const [fresh, setFresh] = useState(null)     // the code just created, until a later read answers
  const [seenExpiry, setSeenExpiry] = useState(null)
  const [removed, setRemoved] = useState(false)
  const [asked, setAsked] = useState(null)       // the link the remove question is about
  const [goneId, setGoneId] = useState(null)     // removed, whatever a later failed read still holds
  const [removeError, setRemoveError] = useState(null)
  const [now, setNow] = useState(() => Date.now())
  const lock = useRef(false)

  const links = read?.ok ? read.links : []
  const guardian = links.find(l => l.kind === 'guardian' && !(goneId && l.link_id === goneId))
  const confirming = !!asked && !!guardian && asked.link_id === guardian.link_id
  const waiting = links.find(l => l.kind === 'waiting')
  // A failed re-read still holds the old code, which the new one killed.
  const landed = !!fresh && !!read?.ok && read.turn > fresh.turn
  const code = fresh && !landed ? fresh : links.find(l => l.kind === 'code')
  useEffect(() => { if (landed) setFresh(null) }, [landed])

  useEffect(() => {
    if (code?.expires_at) setSeenExpiry(code.expires_at)
  }, [code?.expires_at])
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30000)
    return () => clearInterval(id)
  }, [])

  // The answer to a removal can be lost while a later read shows the link is gone.
  useEffect(() => {
    if (!asked || confirming || busy || !read?.ok) return
    setAsked(null)
    if (!guardian) setRemoved(true)
  }, [asked, confirming, busy, read, guardian])

  // One action at a time, and the list is read again after every one, refused or not.
  async function act(name, run, errors) {
    if (lock.current) return
    lock.current = true
    setBusy(name); setError(null)
    const res = await run()
    if (!res.ok) setError(errorKey(res.code, errors))
    // After a yes the account's status is read first: the new link next to the old status would read as ineligible.
    // Refused because the draw is off: reading the screen again would take the sentence that says so away.
    const screen = res.code === 'PART_OFF' ? null : reloadScreen
    if (name === 'yes') await screen?.()
    await reload()
    if (name !== 'yes') screen?.()
    setBusy(null)
    lock.current = false
    return res
  }

  async function getCode() {
    await act('code', async () => {
      const res = await createGuardianCode(supabase)
      if (res.ok) {
        setRemoved(false)
        setNow(Date.now())
        setFresh({ code: res.guardianCode, expires_at: res.expiresAt, turn: reads.current })
      }
      return res
    }, CREATE_ERRORS)
  }

  async function answer(yes) {
    const res = await act(yes ? 'yes' : 'no', () => confirmGuardian(supabase, yes), CONFIRM_ERRORS)
    if (res) { setFresh(null); setSeenExpiry(null) }
  }

  async function remove() {
    if (lock.current) return
    lock.current = true
    setBusy('remove'); setRemoveError(null)
    const gone = r => r.ok || r.code === 'NOT_LINKED'
    const res = await endLink(supabase, guardian?.link_id ?? null, r => {
      // Before the re-read, or the first-time screen shows for a moment in between.
      if (gone(r)) { setRemoved(true); setGoneId(guardian?.link_id ?? null); setFresh(null); setSeenExpiry(null) }
      return reload()
    })
    reloadScreen?.()
    if (gone(res)) setAsked(null)
    else setRemoveError(t(removeErrorKey(res.code), lang))
    setBusy(null)
    lock.current = false
  }

  // The adult who gets it may not read the child's language, so it goes in two. Off, the way in is Profile.
  function share() {
    const say = l => fill(off ? 'drawShareTextOff' : 'drawShareText', l, { code: formatGuardianCode(code.code), button: t('drawHaveChildCode', l) })
      + (code.expires_at ? ` ${fill('drawCodeValidUntil', l, { time: cyprusDayTime(code.expires_at, l) })}` : '')
    Share.share({ message: `${say(lang)}\n\n${say(lang === 'English' ? 'Turkish' : 'English')}` }).catch(() => {})
  }

  if (!read) return <CardSkeleton height={180} />
  if (!read.ok) {
    return read.code === 'MISSING'
      ? <Body text={t('drawUnavailable', lang)} center />
      : <ErrorState lang={lang} message={t('drawLoadError', lang)} onRetry={reload} />
  }

  const alert = <InlineAlert message={error ? t(error, lang) : null} />
  const newCode = (title, variant = 'primary') => (
    <Button variant={variant} title={t(title, lang)} onPress={getCode} loading={busy === 'code'} disabled={!!busy} fullWidth wrap />
  )

  // A recent winner earns no tickets for a while, so they are never promised any: the prize's own line, or none.
  // Without a status row (no prize this week, or a failed read) nobody can tell who is resting.
  const childPrize = openChildPrize(prizes)
  const mayEarn = !!status && status.eligibility !== 'won_recently'
  const bodyFor = (prizeKey, ticketKey) => {
    const key = childPrize ? prizeKey : mayEarn ? ticketKey : null
    return key ? <Body text={t(key, lang)} center /> : null
  }

  if (waiting) {
    const name = waiting.other_name
    return (
      <>
        <NamedHeading lang={lang} text={name ? fill('drawAskName', lang, { name }) : t('drawAskNoName', lang)} />
        <Body text={t('drawAskSafe', lang)} center />
        <Card style={s.card}><Text style={s.sub}>{t(childPrize || status?.eligibility === 'won_recently' ? 'drawAskPrizeWon' : 'drawAskPrize', lang)}</Text></Card>
        {alert}
        <Button maxScale={guardianButtonScale(lang)} title={t('drawYes', lang)} onPress={() => answer(true)} loading={busy === 'yes'} disabled={!!busy} fullWidth wrap />
        <Button maxScale={guardianButtonScale(lang)} variant="outline" title={t('drawNo', lang)} onPress={() => answer(false)} loading={busy === 'no'} disabled={!!busy} fullWidth wrap />
      </>
    )
  }

  if (guardian) {
    const name = guardian.other_name
    // A winner's status says 'won_recently', so for them only the prize can tell.
    const unfit = hasUnfitGuardian(links, status?.eligibility) || childPrize?.guardian_ready === false
    return (
      <>
        {unfit && childPrize ? (
          <>
            <Heading k="drawGuardianTitle" lang={lang} center />
            <InlineAlert message={t('drawGuardianUnfit', lang)} />
          </>
        ) : unfit ? (
          <>
            <InlineAlert message={t('drawErrGuardianNotEligible', lang)} />
            <Body text={t('drawGuardUnfitHint', lang)} center />
          </>
        ) : (
          <>
            <Heading k="drawLinkedHead" lang={lang} center />
            {bodyFor('drawChildCode', 'drawLinkedBody')}
          </>
        )}
        <Card style={s.card}>
          <Text style={s.title}>{name || t('drawGuardianName', lang)}</Text>
          {!!guardian.since && <Text style={s.sub}>{fill('drawGuardianSince', lang, { date: cyprusDay(guardian.since, lang) })}</Text>}
          <Button maxScale={guardianButtonScale(lang)} variant={unfit ? 'primary' : 'outline'} title={t('drawRemove', lang)} accessibilityLabel={`${t('drawRemove', lang)}, ${name || t('drawGuardianName', lang)}`} onPress={() => { setError(null); setRemoveError(null); setAsked(guardian) }} fullWidth wrap />
        </Card>
        {alert}
        {!unfit && !off && <Button icon="map-outline" title={t('drawFindPlace', lang)} onPress={onOpenMap} fullWidth wrap />}
        <RemoveDialog lang={lang} words={confirming ? removeWords({ link: guardian, links, prizes, status, off, lang }) : null}
          onConfirm={remove} onCancel={() => { if (!lock.current) setAsked(null) }} busy={busy === 'remove'} error={removeError} />
      </>
    )
  }

  if (code && !expired(code.expires_at, now)) {
    return (
      <>
        <Heading k="drawCodeHead" lang={lang} center />
        <Body text={t('drawGuardNone', lang)} center />
        <Card style={s.card}>
          <CodeText code={code.code} shown={formatGuardianCode(code.code)} />
          {!!code.expires_at && <Text style={s.center}>{fill('drawCodeValidUntil', lang, { time: cyprusDayTime(code.expires_at, lang) })}</Text>}
        </Card>
        <Body text={t('drawWaitHint', lang)} center />
        <Body text={`${t('drawGuardNoSee', lang)} ${t('drawGuardCollects', lang)}`} center />
        {alert}
        <Button icon="share-outline" title={t('drawShare', lang)} onPress={share} fullWidth wrap />
        {newCode('drawNewCode', 'outline')}
        <Body text={t('drawNewCodeHint', lang)} center />
      </>
    )
  }

  if (code || expired(seenExpiry, now)) {
    return (
      <>
        <Heading k="drawCodeExpired" lang={lang} center />
        {alert}
        {newCode('drawNewCode')}
      </>
    )
  }

  if (removed || ended) {
    return (
      <>
        <Heading k="drawEndedHead" lang={lang} center />
        {bodyFor('drawChildNoGuardian', 'drawEndedBody')}
        {alert}
        {newCode('drawAddNewGuardian')}
      </>
    )
  }

  return (
    <>
      <Heading k="drawGuardianTitle" lang={lang} center />
      <Card style={s.card}>
        <Text style={s.sub}>{t('drawGuardNone', lang)}</Text>
        <Text style={s.sub}>{t('drawGuardNoSee', lang)}</Text>
        <Text style={s.sub}>{t('drawGuardCollects', lang)}</Text>
      </Card>
      {alert}
      {newCode('drawGetCode')}
    </>
  )
}

const s = StyleSheet.create({
  card:   { gap: space[8] },
  title:  { ...type.rowTitle, color: colors.textPrimary },
  sub:    { ...type.body, color: colors.textSecondary },
  center: { ...type.meta, color: colors.textSecondary, textAlign: 'center' },
})
