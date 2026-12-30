// Profile: the weekly draw's rows, shaped like MyCheckins beside it. NOT MOUNTED yet. Guest or an unreadable
// status renders nothing; with the part off, only an existing link's row; with no prize this week, links and
// prizes stay reachable.
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { supabase, isGuest } from '../../lib/supabase'
import { colors, type, space, press, TAP } from '../../constants/theme'
import { t, tCount, localDigits } from '../../constants/i18n'
import { loadDrawStatus, loadCheckinParts, loadGuardianLinks, loadMyPrizes, drawSurface, prizeToAnnounce, hasUnfitGuardian, openChildPrize } from '../../utils/checkinDraw'
import { useServerRead } from './draw/useServerRead'

const STATE_TEXT = { join: 'drawJoin', step: 'drawPillStep', paused: 'drawPauseTitle', agecheck: 'drawAgeTitle' }

async function loadRow(lang) {
  const [parts, status, links, prizes] = await Promise.all([
    loadCheckinParts(supabase), loadDrawStatus(supabase, lang), loadGuardianLinks(supabase), loadMyPrizes(supabase, lang),
  ])
  if (!parts.ok) return { ok: false }
  if (!parts.parts.draw) {
    // Not ok on a failed read, so a row already shown stays.
    if (!links.ok) return { ok: false }
    return { ok: true, off: true, links: links.links.filter(l => l.kind === 'guardian' || l.kind === 'teen') }
  }
  if (!status.ok) return { ok: false }
  return { ok: true, status, links: links.ok ? links.links : [], prizes: prizes.ok ? prizes.prizes : [] }
}

export default function DrawProfileRow(props) {
  const uid = props.session?.user?.id
  if (!uid || isGuest(props.session)) return null
  return <Rows key={uid} uid={uid} {...props} />
}

function Rows({ uid, lang, onOpen, sectionStyle, titleStyle, rowStyle, labelStyle }) {
  const [read] = useServerRead(() => loadRow(lang), `${uid} ${lang}`)
  if (!read?.ok) return null

  const row = (id, label, view, value) => (
    <TouchableOpacity key={id} style={[rowStyle, s.row]} onPress={() => onOpen(view)} activeOpacity={press.small}
      accessibilityRole="button" accessibilityLabel={value ? `${label} ${value}` : label}>
      <Text style={[labelStyle, s.label]}>{label}</Text>
      {!!value && <Text style={s.value}>{value}</Text>}
      <Ionicons name="chevron-forward" size={18} color={colors.textSecondary} />
    </TouchableOpacity>
  )
  const section = children => (
    <View style={sectionStyle}>
      <Text style={titleStyle}>{t('drawTitle', lang)}</Text>
      {children}
    </View>
  )

  const { status, links, prizes } = read
  const has = kind => links.some(l => l.kind === kind)
  if (read.off) {
    if (!links.length) return null
    return section(<>
      {has('guardian') && row('guardian', t('drawRowGuardianLinked', lang), 'guardian')}
      {has('teen') && row('teen', t('drawMyLinks', lang), 'teen')}
    </>)
  }
  const surface = drawSurface(status)
  const prize = prizeToAnnounce(prizes)
  const eligibility = status.status?.eligibility
  // 'not_open' is an account the draw is not for. An unreadable count is hidden too, but keeps its section.
  if (surface === 'hidden' && (!status.status || eligibility === 'not_open') && !links.length && !prize) return null

  const tickets = surface === 'count' ? status.status.tickets : null
  const guardianKey = has('waiting') ? 'drawRowGuardianAsk'
    : hasUnfitGuardian(links, eligibility) || openChildPrize(prizes)?.guardian_ready === false ? 'drawRowGuardianNone'
    : has('guardian') ? 'drawRowGuardianLinked'
    : has('code') ? 'drawRowGuardianWait'
    : surface === 'step' ? 'drawRowGuardianNone' : null
  const childCode = has('teen') || has('claimed')
    || (!!status.status && (eligibility === 'ok_self' || surface === 'join'))

  return section(<>
    {tickets != null && row('count', tCount('drawCountLabel', tickets, lang), 'main', localDigits(tickets, lang))}
    {!!STATE_TEXT[surface] && row('state', t(STATE_TEXT[surface], lang), 'main')}
    {!!prize && row('prize', t('drawSeePrize', lang), 'prize')}
    {!!guardianKey && row('guardian', t(guardianKey, lang), 'guardian')}
    {childCode && row('child', t('drawHaveChildCode', lang), 'teen')}
    {row('rules', t('drawRules', lang), 'rules')}
  </>)
}

const s = StyleSheet.create({
  row:   { flexDirection: 'row', alignItems: 'center', gap: space[8], minHeight: TAP },
  label: { flex: 1 },
  value: { ...type.rowTitle, color: colors.textPrimary },
})
