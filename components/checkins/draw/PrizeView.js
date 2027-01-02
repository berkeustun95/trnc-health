// The prizes this account may see. A child never gets a code, whatever arrives. The one name shown is the winning
// child's, to their guardian. No code is logged.
import { useEffect, useMemo, useRef } from 'react'
import { View, Text, StyleSheet } from 'react-native'
import { colors, type, space } from '../../../constants/theme'
import { t } from '../../../constants/i18n'
import { supabase } from '../../../lib/supabase'
import { loadMyPrizes, markPrizeSeen, formatPrizeCode, hasUnfitGuardian } from '../../../utils/checkinDraw'
import { Card, Button, EmptyState, ErrorState, InlineAlert } from '../../ui'
import { CardSkeleton } from '../../ui/Skeleton'
import { Heading, Body, Mascot, CodeText, fill, cyprusDay, guardianButtonScale } from './common'
import { useServerRead } from './useServerRead'

function Prize({ prize, lang, paused, onWriteUs, noGuardian, linked, onGuardian }) {
  const { role, state } = prize
  const active = state === 'active'
  const lastDay = cyprusDay(prize.expires_at, lang)
  return (
    <>
      {active && role === 'winner' && <Mascot name="donkey" />}
      {role !== 'guardian' && <Heading k="drawWon" lang={lang} center />}
      {role === 'guardian' && (
        <View style={s.collect}>
          <Heading k="drawWonChild" lang={lang} center />
          {prize.child_name != null && <Body text={prize.child_name || t('drawChildAccount', lang)} strong center />}
          <Body text={t('drawYouCollect', lang)} center />
        </View>
      )}
      <Card style={[s.card, !active && s.muted]}>
        <Text style={s.prize}>{prize.prize}</Text>
        {!!prize.partner_name && <Text style={s.sub}>{fill('drawFromPartner', lang, { partner: prize.partner_name })}</Text>}
        {role !== 'child' && <CodeText code={prize.code} shown={formatPrizeCode(prize.code)} struck={!active} />}
        {role === 'child' && active && noGuardian && linked && <InlineAlert message={t('drawGuardianUnfit', lang)} />}
        {role === 'child' && active && !noGuardian && <Text style={s.body}>{t('drawChildCode', lang)}</Text>}
        {role === 'child' && active && noGuardian && !linked && <Text style={s.body}>{paused && lastDay ? fill('drawAddGuardianBy', lang, { date: lastDay }) : t('drawChildNoGuardian', lang)}</Text>}
        {role === 'child' && active && noGuardian && <Button maxScale={guardianButtonScale(lang)} title={t(linked ? 'drawChangeGuardian' : 'drawAddGuardian', lang)} onPress={onGuardian} fullWidth wrap />}
        {!active && <Text style={s.state}>{t(state === 'used' ? 'drawCodeUsed' : 'drawCodeOver', lang)}</Text>}
        {active && role !== 'child' && <Text style={s.body}>{t('drawShowCode', lang)}</Text>}
        {active && !!lastDay && <Text style={s.sub}>{fill('drawLastDay', lang, { date: lastDay })}</Text>}
      </Card>
      {state !== 'used' && <Button variant="text" icon="mail-outline" title={t('drawProblem', lang)} onPress={onWriteUs} wrap />}
    </>
  )
}

// `paused`: the draw is off and DrawScreen, which has just read the prizes, shows the open ones.
export default function PrizeView({ session, lang, links, linksRead, status, paused = false, prizes: open, onGuardian, onWriteUs, mailFailed, email }) {
  const uid = session?.user?.id ?? null
  const [own, reload] = useServerRead(() => (paused ? Promise.resolve({ ok: true, prizes: [] }) : loadMyPrizes(supabase, lang)), `${uid} ${lang}`)
  const read = useMemo(() => (paused ? { ok: true, prizes: open } : own), [paused, open, own])
  const marked = useRef(new Set())

  useEffect(() => {
    if (!read?.ok) return
    for (const p of read.prizes) {
      if (p.seen || marked.current.has(p.week_id)) continue
      marked.current.add(p.week_id)
      // A failed mark is tried again on the next read.
      markPrizeSeen(supabase, p.week_id).then(res => { if (!res.ok) marked.current.delete(p.week_id) })
    }
  }, [read])

  if (!read) return <CardSkeleton height={240} />
  if (!read.ok && read.code !== 'MISSING') return <ErrorState lang={lang} message={t('drawLoadError', lang)} onRetry={reload} />
  const prizes = [...read.prizes].sort((a, b) => (b.state === 'active') - (a.state === 'active'))
  // The server's guardian_ready decides, prize by prize. Without it, the links: only a list that was read can
  // say there is no guardian. The server gives the code to a current valid one only.
  const noGuardian = !!linksRead && (!links.some(l => l.kind === 'guardian') || hasUnfitGuardian(links, status?.eligibility))
  // One is linked but cannot collect: adding another starts with that link.
  const linked = !!linksRead && links.some(l => l.kind === 'guardian')
  if (!prizes.length) return <EmptyState icon="gift-outline" title={t('drawNoPrize', lang)} />
  return (
    <>
      {prizes.map(p => <View key={p.week_id} style={s.group}><Prize prize={p} lang={lang} paused={paused} onWriteUs={onWriteUs} linked={linked} noGuardian={p.guardian_ready == null ? noGuardian : !p.guardian_ready} onGuardian={onGuardian} /></View>)}
      {mailFailed && <Text style={s.body} selectable>{fill('drawEmailFallback', lang, { email })}</Text>}
    </>
  )
}

const s = StyleSheet.create({
  group: { gap: space[12] },
  collect: { gap: space[4] },
  card:  { gap: space[8] },
  muted: { backgroundColor: colors.soft },
  prize: { ...type.sheetTitle, color: colors.textPrimary, textAlign: 'center' },
  sub:   { ...type.meta, color: colors.textSecondary, textAlign: 'center' },
  body:  { ...type.body, color: colors.textPrimary, textAlign: 'center' },
  state: { ...type.rowTitle, color: colors.textPrimary, textAlign: 'center' },
})
