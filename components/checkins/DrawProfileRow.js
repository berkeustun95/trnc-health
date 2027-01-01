// Profile: the weekly draw's rows, shaped like MyCheckins beside it. A guest sees nothing. A read that
// fails or gets no answer says so, with a retry, so a winner never thinks the prize is gone. With the part off:
// an open prize's row, an existing link's, and a child's code, because a child who won may still need a guardian;
// with no prize this week, links and prizes stay reachable.
import { useRef, useState } from 'react'
import { View, Text, TouchableOpacity, StyleSheet, AccessibilityInfo } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { supabase, isGuest } from '../../lib/supabase'
import { colors, type, space, press, TAP } from '../../constants/theme'
import { t, tCount, localDigits } from '../../constants/i18n'
import { loadDrawStatus, loadCheckinParts, loadGuardianLinks, loadMyPrizes, drawSurface, prizeToAnnounce, hasUnfitGuardian, openChildPrize, guardianAge } from '../../utils/checkinDraw'
import { withTimeout } from '../../utils/withTimeout'
import ProfileSection from '../ProfileSection'
import Button from '../ui/Button'
import { guardianButtonScale } from './draw/common'
import { useServerRead } from './draw/useServerRead'

const STATE_TEXT = { join: 'drawJoin', step: 'drawPillStep', paused: 'drawPauseTitle', agecheck: 'drawAgeTitle' }

const READ_WAIT_MS = 10000
const answered = load => withTimeout(load, READ_WAIT_MS).catch(() => ({ ok: false }))

// `last` holds the last good links and prizes, null until one is read: a failed read neither takes a row away nor
// hides the others, and `partial` says one was never read. MISSING (no such function on the server) is an answer.
async function loadRow(lang, last) {
  const [parts, status, links, prizes] = await Promise.all([
    answered(() => loadCheckinParts(supabase)), answered(() => loadDrawStatus(supabase, lang)),
    answered(() => loadGuardianLinks(supabase)), answered(() => loadMyPrizes(supabase, lang)),
  ])
  if (links.ok || links.code === 'MISSING') last.links = links.links ?? []
  if (prizes.ok || prizes.code === 'MISSING') last.prizes = prizes.prizes ?? []
  if (parts.code === 'MISSING') return { ok: true, none: true }
  const open = (last.prizes ?? []).filter(p => p.state === 'active')
  if (!parts.ok) return { ok: false, prizes: open }
  const partial = !last.links || !last.prizes
  const mine = last.links ?? []
  const won = last.prizes ?? []
  if (!parts.parts.draw) {
    // A child who won may still be adding a guardian, so their question keeps a row.
    const kinds = openChildPrize(open) ? ['guardian', 'teen', 'waiting'] : ['guardian', 'teen']
    return { ok: true, off: true, partial, links: mine.filter(l => kinds.includes(l.kind)), prizes: open }
  }
  if (status.code === 'MISSING') return { ok: true, none: true }
  if (!status.ok) return { ok: false, prizes: open }
  return { ok: true, partial, status, links: mine, prizes: won }
}

export default function DrawProfileRow(props) {
  const uid = props.session?.user?.id
  if (!uid || isGuest(props.session)) return null
  return <Rows key={uid} uid={uid} {...props} />
}

function Rows({ uid, lang, birthDate, onOpen, drop, sectionStyle, titleStyle, rowStyle, labelStyle }) {
  const last = useRef({ links: null, prizes: null })
  const [read, reload] = useServerRead(
    () => loadRow(lang, last.current), `${uid} ${lang}`)
  const [retrying, setRetrying] = useState(false)
  if (!read || read.none) return null

  const retry = async () => {
    setRetrying(true)
    const res = await reload()
    setRetrying(false)
    // The line on screen did not change, so a screen reader would say nothing.
    if (res && (!res.ok || res.partial)) AccessibilityInfo.announceForAccessibility?.(t('drawLoadError', lang))
  }

  const row = (id, label, view, value) => (
    <TouchableOpacity key={id} style={[rowStyle, s.row]} onPress={() => onOpen(view)} activeOpacity={press.small}
      accessibilityRole="button" accessibilityLabel={value ? `${label} ${value}` : label}>
      <Text style={[labelStyle, s.label]} maxFontSizeMultiplier={guardianButtonScale(lang)}>{label}</Text>
      {!!value && <Text style={s.value}>{value}</Text>}
      <Ionicons name="chevron-forward" size={18} color={colors.textSecondary} />
    </TouchableOpacity>
  )
  const section = children => (
    <ProfileSection id="draw" drop={drop} always title={t('drawTitle', lang)} sectionStyle={sectionStyle} titleStyle={titleStyle}>
      {children}
    </ProfileSection>
  )

  const failed = (!read.ok || read.partial) && (
    <View key="failed" style={s.failed}>
      <Text style={s.failedText} accessibilityRole="alert" accessibilityLiveRegion="polite">{t('drawLoadError', lang)}</Text>
      <Button variant="text" icon="refresh" title={t('uiRetry', lang)} onPress={retry} loading={retrying} loadingTitle={t('uiRetry', lang)} style={s.retry} wrap />
    </View>
  )
  if (!read.ok) return section(<>
    {failed}
    {!!read.prizes.length && row('prize', t('drawSeePrize', lang), 'prize')}
  </>)

  const { status, links, prizes } = read
  const age = guardianAge(birthDate)
  const has = kind => links.some(l => l.kind === kind)
  const unfit = openChildPrize(prizes)?.guardian_ready === false
  if (read.off) {
    const offKey = has('waiting') ? 'drawRowGuardianAsk' : !has('guardian') ? null : unfit ? 'drawRowGuardianChange' : 'drawRowGuardianLinked'
    const childCode = age === 'adult' || age === 'none'
    if (!childCode && !prizes.length && !offKey && !has('teen') && !failed) return null
    return section(<>
      {failed}
      {!!prizes.length && row('prize', t('drawSeePrize', lang), 'prize')}
      {!!offKey && row('guardian', t(offKey, lang), 'guardian')}
      {has('teen') && row('teen', t('drawMyLinks', lang), 'main')}
      {childCode && row('child', t('drawHaveChildCode', lang), 'teen')}
    </>)
  }
  const surface = drawSurface(status)
  const prize = prizeToAnnounce(prizes)
  const eligibility = status.status?.eligibility
  // 'not_open' is an account the draw is not for. An unreadable count is hidden too, but keeps its section.
  if (surface === 'hidden' && (!status.status || eligibility === 'not_open') && !links.length && !prize) return failed ? section(failed) : null

  const tickets = surface === 'count' ? status.status.tickets : null
  const guardianKey = has('waiting') ? 'drawRowGuardianAsk'
    : has('guardian') && (unfit || hasUnfitGuardian(links, eligibility)) ? 'drawRowGuardianChange'
    : unfit ? 'drawRowGuardianNone'
    : has('guardian') ? 'drawRowGuardianLinked'
    : has('code') ? 'drawRowGuardianWait'
    : surface === 'step' ? 'drawRowGuardianNone' : null
  const mine = has('teen') || has('claimed')
  const childCode = (age === 'adult' || age === 'none') && (mine
    || (!!status.status && (eligibility === 'ok_self' || surface === 'join' || (surface === 'step' && age === 'none'))))

  return section(<>
    {failed}
    {tickets != null && row('count', tCount('drawCountLabel', tickets, lang), 'main', localDigits(tickets, lang))}
    {!!STATE_TEXT[surface] && row('state', t(STATE_TEXT[surface], lang), 'main')}
    {!!prize && row('prize', t('drawSeePrize', lang), 'prize')}
    {!!guardianKey && row('guardian', t(guardianKey, lang), 'guardian')}
    {childCode && row('child', t('drawHaveChildCode', lang), 'teen')}
    {!childCode && mine && row('child', t('drawMyLinks', lang), 'teen')}
    {row('rules', t('drawRules', lang), 'rules')}
  </>)
}

const s = StyleSheet.create({
  row:   { flexDirection: 'row', alignItems: 'center', gap: space[8], minHeight: TAP, paddingVertical: space[8] },
  label: { flex: 1 },
  failed: { alignItems: 'flex-start', paddingTop: space[8] },
  failedText: { ...type.small, color: colors.textSecondaryOnPage },
  retry: { marginStart: -space[8] },
  value: { ...type.rowTitle, color: colors.textPrimary },
})
