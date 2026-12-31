// The adult's side: the child's code and the consent go in one call, because the server gives the child's
// initial only after consent. Draft until the lawyer has read it.
import { useState, useRef } from 'react'
import { View, Text, TextInput, TouchableOpacity, Keyboard, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { colors, type, space, radii, press, TAP } from '../../../constants/theme'
import { t, tCount } from '../../../constants/i18n'
import { supabase } from '../../../lib/supabase'
import { loadGuardianLinks, claimGuardianCode, asciiDigits } from '../../../utils/checkinDraw'
import { DRAW_MAX_TEENS } from '../../../constants/checkinDraw'
import { Card, Button, InlineAlert, ErrorState, CardSkeleton } from '../../ui'
import { Heading, NamedHeading, Body, RulesLink, fill, errorKey, cyprusDay, cyprusDayTime, guardianButtonScale, endLink, removeErrorKey, removeWords, RemoveDialog } from './common'
import { useServerRead } from './useServerRead'

// guardian_claim keeps counting a removed link this long.
const ENDED_LINK_DAYS = 30
const CLAIM_ERRORS = {
  BAD_INPUT: 'drawErrBadCode',
  INVALID: 'drawErrInvalid',
  TOO_MANY: 'drawErrTooManyTries',   // three server limits, one answer: no time is promised
  BIRTHDATE_NEEDED: 'drawErrBirthDate',
  ADULT_ONLY: 'drawErrAdultOnly',
  AGE_CHECK: 'drawErrAgeCheck',
  CHILD_LIMIT: 'drawErrChildLimit',
  CONSENT_NEEDED: 'drawErrUpdateApp',
  PART_OFF: 'drawOffGuardian',
}

// Only these leave it open whether the server took the claim; any other code is its own clear no.
const LOST_ANSWER = ['NETWORK', 'UNKNOWN', 'UNREADABLE']

const linkKey = l => l.link_id ?? `${l.other_name} ${l.expires_at}`
const claimedIn = read => (read?.ok ? read.links.filter(l => l.kind === 'claimed') : [])

export default function TeenView({ session, lang, prizes, draft, onDraft, agreed, onAgreed, onRules, onAddBirthDate, onWriteUs, mailFailed, email, age, off = false }) {
  const uid = session?.user?.id ?? null
  const reads = useRef(0)
  const latest = useRef(null)
  // Each answer carries its turn, so one asked before a claim cannot say that the claim is over.
  const readLinks = async () => {
    const turn = ++reads.current
    latest.current = { ...await loadGuardianLinks(supabase), turn }
    return latest.current
  }
  const [read, reload] = useServerRead(readLinks, uid, r => r.links.some(l => l.kind === 'claimed'))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)        // the refusal code
  const [sent, setSent] = useState(null)          // { initial, turn } after an accepted claim
  const [removing, setRemoving] = useState(null)  // the link being removed
  const [removeError, setRemoveError] = useState(null)
  const lock = useRef(false)

  const digits = draft ?? ''
  const ready = digits.length === 6 && agreed

  function type6(value) {
    const next = asciiDigits(value).replace(/\D/g, '').slice(0, 6)
    onDraft(next)
    setError(null)
    // The number pad has no done key, and the consent sits under it.
    if (next.length === 6) Keyboard.dismiss()
  }

  async function approve() {
    if (lock.current || !ready) return
    lock.current = true
    setBusy(true); setError(null)
    // null = the links were never read, so nothing can be called new.
    const before = read?.ok ? new Set(claimedIn(read).map(linkKey)) : null
    const res = await claimGuardianCode(supabase, digits)
    if (res.ok) {
      setSent({ initial: res.childInitial, turn: reads.current })
      onDraft('')
      await reload()
    } else {
      // A lost answer can follow an accepted claim: a waiting link that was not there before says so.
      const turn = reads.current
      await reload()
      const claimed = before && LOST_ANSWER.includes(res.code)
        ? claimedIn(latest.current).find(l => !before.has(linkKey(l))) : null
      if (claimed) {
        setSent({ initial: claimed.other_name, turn })
        onDraft('')
      } else setError(res.code)
    }
    setBusy(false)
    lock.current = false
  }

  async function remove() {
    if (lock.current || !removing?.link_id) return
    lock.current = true
    setBusy(true); setRemoveError(null)
    const res = await endLink(supabase, removing.link_id, () => reload())
    if (res.ok || res.code === 'NOT_LINKED') setRemoving(null)
    else setRemoveError(t(removeErrorKey(res.code), lang))
    setBusy(false)
    lock.current = false
  }

  const links = read?.ok ? read.links.filter(l => l.kind === 'teen' || l.kind === 'claimed') : []
  const answered = !!sent && !!read?.ok && read.turn > sent.turn && !read.links.some(l => l.kind === 'claimed')
  const errorText = error && fill(errorKey(error, CLAIM_ERRORS), lang, {
    kids: tCount('drawChildren', DRAW_MAX_TEENS, lang), days: tCount('drawDays', ENDED_LINK_DAYS, lang),
  })

  return (
    <>
      {sent && !answered ? (
        <View style={s.group} accessibilityLiveRegion="polite">
          <NamedHeading lang={lang} text={sent.initial ? fill('drawTeenWaiting', lang, { name: `${sent.initial}…` }) : t('drawTeenWaitingNoName', lang)} />
          <Body text={t('drawTeenWaitingHint', lang)} center />
        </View>
      ) : age === 'under' ? (
        !read ? <CardSkeleton height={96} />
          : !links.length && (read.ok || read.code === 'MISSING') && <Body text={t(read.ok ? 'drawErrAdultOnly' : 'drawUnavailable', lang)} center />
      ) : age === 'none' ? (
        <>
          <Heading k="drawHaveChildCode" lang={lang} center />
          <Body text={t('drawErrBirthDate', lang)} center />
          <Button title={t('drawAddBirthDate', lang)} onPress={onAddBirthDate} fullWidth wrap />
        </>
      ) : (
        <>
          <Heading k="drawHaveChildCode" lang={lang} center />
          <Body text={t('drawTeenSub', lang)} center />
          <Card style={s.group}>
            <Text style={s.title} accessibilityRole="header">{t('drawAgreeHead', lang)}</Text>
            {['drawAgreeWin', 'drawAgreeSee', 'drawAgreeEnd'].map(key => <Text key={key} style={s.sub}>{t(key, lang)}</Text>)}
            <RulesLink lang={lang} onPress={onRules} />
          </Card>
          <View style={s.field}>
            <Text style={s.label}>{t('drawCodeLabel', lang)}</Text>
            <TextInput style={s.input} value={digits} onChangeText={type6} keyboardType="number-pad" autoComplete="off"
              textContentType="none" accessibilityLabel={t('drawCodeLabel', lang)} />
          </View>
          <TouchableOpacity style={s.check} onPress={() => { onAgreed(!agreed); setError(null) }} activeOpacity={press.small}
            accessibilityRole="checkbox" accessibilityState={{ checked: agreed }} accessibilityLabel={t('drawGuardConsent', lang)}>
            <Ionicons name={agreed ? 'checkbox' : 'square-outline'} size={24} color={agreed ? colors.primaryDark : colors.fieldBorder} />
            <Text style={s.consent}>{t('drawGuardConsent', lang)}</Text>
          </TouchableOpacity>
          <InlineAlert message={errorText} />
          {error === 'BIRTHDATE_NEEDED' && <Button variant="outline" title={t('drawAddBirthDate', lang)} onPress={onAddBirthDate} fullWidth wrap />}
          {error === 'AGE_CHECK' && <Button variant="outline" icon="mail-outline" title={t('drawWriteUs', lang)} onPress={onWriteUs} fullWidth wrap />}
          {error === 'AGE_CHECK' && mailFailed && <Text style={s.sub} selectable>{fill('drawEmailFallback', lang, { email })}</Text>}
          <Button title={t('drawApprove', lang)} onPress={approve} loading={busy && !removing} disabled={!ready}
            disabledHint={ready ? undefined : t('drawApproveHint', lang)} fullWidth wrap />
        </>
      )}

      {!!read && !read.ok && read.code !== 'MISSING' && <ErrorState lang={lang} message={t('drawLoadError', lang)} onRetry={reload} />}
      {links.length > 0 && (
        <Card style={s.group}>
          {age !== 'under' && <Text style={s.title} accessibilityRole="header">{t('drawMyLinks', lang)}</Text>}
          <View style={s.links}>{links.map((l, i) => (
            <View key={l.link_id ?? `${l.kind}${i}`} style={s.link}>
              <Text style={s.label}>{l.other_name ? (l.kind === 'claimed' ? `${l.other_name}…` : l.other_name) : t('drawChildAccount', lang)}</Text>
              {l.kind === 'claimed' ? (
                <>
                  <Text style={s.sub}>{t('drawTeenWaitingNoName', lang)}</Text>
                  {!!l.expires_at && <Text style={s.sub}>{fill('drawClaimExpires', lang, { time: cyprusDayTime(l.expires_at, lang) })}</Text>}
                </>
              ) : (
                <>
                  {!!l.since && <Text style={s.sub}>{fill('drawSince', lang, { date: cyprusDay(l.since, lang) })}</Text>}
                  {!!l.link_id && <Button maxScale={guardianButtonScale(lang)} variant="outline" title={t('drawRemove', lang)} accessibilityLabel={`${t('drawRemove', lang)}, ${l.other_name || t('drawChildAccount', lang)}`} onPress={() => { setRemoveError(null); setRemoving(l) }} fullWidth wrap />}
                </>
              )}
            </View>
          ))}</View>
        </Card>
      )}
      <RemoveDialog lang={lang} words={removing && removeWords({ link: removing, links, prizes, off, lang })}
        onConfirm={remove} onCancel={() => { if (!lock.current) setRemoving(null) }} busy={busy} error={removeError} />
    </>
  )
}

const s = StyleSheet.create({
  group:   { gap: space[8] },
  title:   { ...type.rowTitle, color: colors.textPrimary },
  sub:     { ...type.body, color: colors.textSecondary },
  field:   { gap: space[4] },
  label:   { ...type.rowTitle, color: colors.textPrimary },
  input:   { minHeight: TAP + 8, borderWidth: 1, borderColor: colors.fieldBorder, borderRadius: radii.md, backgroundColor: colors.card,
             paddingHorizontal: space[12], fontFamily: 'Inter_700Bold', fontSize: 24, letterSpacing: 4, color: colors.textPrimary,
             textAlign: 'center', writingDirection: 'ltr' },
  check:   { flexDirection: 'row', alignItems: 'flex-start', gap: space[12], minHeight: TAP },
  consent: { ...type.body, color: colors.textPrimary, flex: 1 },
  links:   { gap: space[24] },
  link:    { gap: space[4] },
})
