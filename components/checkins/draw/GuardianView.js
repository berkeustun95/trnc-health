// The teen's side of a guardian link. Every state is what the server says; the phone only notices that a
// code it was shown has run out, because expired codes never arrive. Draft until the lawyer has read it.
import { useState, useEffect, useRef } from 'react'
import { View, Text, Share, StyleSheet } from 'react-native'
import { colors, type, space } from '../../../constants/theme'
import { t } from '../../../constants/i18n'
import { supabase } from '../../../lib/supabase'
import { loadGuardianLinks, createGuardianCode, confirmGuardian, endGuardianLink, formatGuardianCode } from '../../../utils/checkinDraw'
import { Card, Button, ErrorState, InlineAlert, ConfirmDialog } from '../../ui'
import { CardSkeleton } from '../../ui/Skeleton'
import { Heading, NamedHeading, Body, CodeText, fill, errorKey, cyprusDay, cyprusDayTime } from './common'
import { useServerRead } from './useServerRead'

const CREATE_ERRORS = { NOT_NEEDED: 'drawErrNotNeeded', TOO_MANY: 'drawErrTooManyCodes', ALREADY_LINKED: 'drawErrAlreadyLinked' }
const CONFIRM_ERRORS = {
  NOTHING_WAITING: 'drawErrNothingWaiting',
  EXPIRED: 'drawErrCodeExpired',
  NOT_NEEDED: 'drawErrNotNeeded',
  ALREADY_LINKED: 'drawErrAlreadyLinked',
  GUARDIAN_NOT_ELIGIBLE: 'drawErrGuardianNotEligible',
}

const expired = (iso, now) => !!iso && Date.parse(iso) <= now

// A link stays listed after its guardian stops qualifying; only the account's status says so.
const NEEDS_GUARDIAN = ['needs_guardian', 'needs_birthdate_or_guardian']

export default function GuardianView({ session, lang, status, ended, onOpenMap, reload: reloadScreen }) {
  const uid = session?.user?.id ?? null
  const [read, reload] = useServerRead(() => loadGuardianLinks(supabase), uid, r => r.links.some(l => l.kind === 'code'))
  const [busy, setBusy] = useState(null)       // 'code' | 'yes' | 'no' | 'remove'
  const [error, setError] = useState(null)
  const [fresh, setFresh] = useState(null)     // the code just created, until the read carries it
  const [seenExpiry, setSeenExpiry] = useState(null)
  const [removed, setRemoved] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const lock = useRef(false)

  const links = read?.ok ? read.links : []
  const guardian = links.find(l => l.kind === 'guardian')
  const waiting = links.find(l => l.kind === 'waiting')
  const code = links.find(l => l.kind === 'code') ?? fresh

  useEffect(() => {
    if (code?.expires_at) setSeenExpiry(code.expires_at)
  }, [code?.expires_at])
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30000)
    return () => clearInterval(id)
  }, [])

  // One action at a time, and the list is read again after every one, refused or not.
  async function act(name, run, errors) {
    if (lock.current) return
    lock.current = true
    setBusy(name); setError(null)
    const res = await run()
    if (!res.ok) setError(errorKey(res.code, errors))
    // After a yes the account's status is read first: the new link next to the old status would read as ineligible.
    if (name === 'yes') await reloadScreen?.()
    await reload()
    if (name !== 'yes') reloadScreen?.()
    setBusy(null)
    lock.current = false
    return res
  }

  async function getCode() {
    const res = await act('code', () => createGuardianCode(supabase), CREATE_ERRORS)
    if (!res?.ok) return
    setRemoved(false)
    setNow(Date.now())
    setFresh({ code: res.guardianCode, expires_at: res.expiresAt })
  }

  async function answer(yes) {
    const res = await act(yes ? 'yes' : 'no', () => confirmGuardian(supabase, yes), CONFIRM_ERRORS)
    if (res) { setFresh(null); setSeenExpiry(null) }
  }

  async function remove() {
    const res = await act('remove', () => endGuardianLink(supabase), { NOT_LINKED: 'drawErrGeneric' })
    if (!res) return
    setConfirming(false)
    if (res.ok || res.code === 'NOT_LINKED') { setRemoved(true); setFresh(null); setSeenExpiry(null); setError(null) }
  }

  function share() {
    const message = fill('drawShareText', lang, { code: formatGuardianCode(code.code), button: t('drawHaveChildCode', lang) })
      + (code.expires_at ? ` ${fill('drawCodeValidUntil', lang, { time: cyprusDayTime(code.expires_at, lang) })}` : '')
    Share.share({ message }).catch(() => {})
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

  if (waiting) {
    const name = waiting.other_name
    return (
      <>
        <NamedHeading text={name ? fill('drawAskName', lang, { name }) : t('drawAskNoName', lang)} />
        <Body text={t('drawAskSafe', lang)} center />
        <Card style={s.card}><Text style={s.sub}>{t('drawAskPrize', lang)}</Text></Card>
        {alert}
        <Button title={t('drawYes', lang)} onPress={() => answer(true)} loading={busy === 'yes'} disabled={!!busy} fullWidth wrap />
        <Button variant="outline" title={t('drawNo', lang)} onPress={() => answer(false)} loading={busy === 'no'} disabled={!!busy} fullWidth wrap />
      </>
    )
  }

  if (guardian) {
    const name = guardian.other_name
    const unfit = NEEDS_GUARDIAN.includes(status?.eligibility)
    return (
      <>
        {unfit ? <Body text={t('drawErrGuardianNotEligible', lang)} center /> : (
          <>
            <Heading k="drawLinkedHead" lang={lang} center />
            <Body text={t('drawLinkedBody', lang)} center />
          </>
        )}
        <Card style={s.card}>
          <Text style={s.title}>{name || t('drawGuardianName', lang)}</Text>
          {!!guardian.since && <Text style={s.sub}>{fill('drawGuardianSince', lang, { date: cyprusDay(guardian.since, lang) })}</Text>}
          <Button variant="outline" title={t('drawRemove', lang)} onPress={() => { setError(null); setConfirming(true) }} fullWidth wrap />
        </Card>
        {alert}
        {!unfit && <Button icon="map-outline" title={t('drawFindPlace', lang)} onPress={onOpenMap} fullWidth wrap />}
        <ConfirmDialog visible={confirming === true} lang={lang} destructive title={t('drawRemoveTitle', lang)}
          message={t('drawRemoveTeenBody', lang)} confirmLabel={t('drawRemove', lang)}
          onConfirm={remove} onCancel={() => setConfirming(false)} loading={busy === 'remove'} />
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
        <Body text={t('drawEndedBody', lang)} center />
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
