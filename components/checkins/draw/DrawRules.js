// The official rules. Every number comes from constants/checkinDraw.js, and every sentence describes
// something 20261342 does. Draft until the lawyer has read it.
import { View, Text, StyleSheet } from 'react-native'
import { colors, type, space } from '../../../constants/theme'
import { t, tCount, localDigits } from '../../../constants/i18n'
import { MIN_SIGNUP_AGE } from '../../../constants/profileGate'
import {
  DRAW_TICKETS_PER_CHECKIN, DRAW_BONUS_TICKETS, DRAW_TICKETS_PER_DAY, DRAW_CODE_DAYS,
  DRAW_COOLDOWN_WEEKS, DRAW_MAX_TEENS, DRAW_INVITE_HOURS, DRAW_WINNERS_PER_WEEK,
} from '../../../constants/checkinDraw'
import { Card, Button } from '../../ui'
import { formatDay, addDays, drawHourText } from './common'

function Rule({ label, lines }) {
  return (
    <View style={s.rule}>
      <Text style={s.label} accessibilityRole="header">{label}</Text>
      {lines.map(line => <Text key={line} style={s.text}>{line}</Text>)}
    </View>
  )
}

export default function DrawRules({ lang, status, questions, onOpenPrivacy }) {
  const fill = (key, values = {}) =>
    Object.entries(values).reduce((out, [name, value]) => out.replace(`{${name}}`, value), t(key, lang))
  const tickets = n => tCount('drawTickets', n, lang)
  return (
    <>
      <Card style={s.card}>
        <Rule label={t('drawRuleWinnersLabel', lang)} lines={[tCount('drawPeople', DRAW_WINNERS_PER_WEEK, lang)]} />
        <Rule label={t('drawRuleClosesLabel', lang)} lines={[status
          ? fill('drawRuleClosesDate', { date: formatDay(addDays(status.week_start, 6), lang) })
          : t('drawRuleClosesSunday', lang)]} />
        {!!status?.award_on && <Rule label={t('drawRulePrizeDateLabel', lang)} lines={[formatDay(status.award_on, lang)]} />}
        {!!status && <Rule label={t('drawPrizeLabel', lang)} lines={[status.prize,
          ...(status.partner_name ? [fill('drawFromPartner', { partner: status.partner_name })] : [])]} />}
        <Rule label={t('drawRuleTicketsLabel', lang)} lines={[
          fill('drawRuleTickets', { tickets: tickets(DRAW_TICKETS_PER_CHECKIN), max: tickets(DRAW_TICKETS_PER_DAY) }),
          ...(questions ? [fill('drawRuleQuestion', { tickets: tickets(DRAW_BONUS_TICKETS) })] : []),
          t('drawRuleDeleted', lang),
          t('drawRuleFree', lang),
        ]} />
        <Rule label={t('drawRuleWhoLabel', lang)} lines={[fill('drawRuleWho', { age: localDigits(MIN_SIGNUP_AGE, lang) })]} />
        <Rule label={t('drawRuleUnder18Label', lang)} lines={[
          t('drawRuleUnder18', lang),
          fill('drawRuleGuardian', { kids: tCount('drawChildren', DRAW_MAX_TEENS, lang), time: tCount('drawHours', DRAW_INVITE_HOURS, lang) }),
        ]} />
        <Rule label={t('drawRuleHowLabel', lang)} lines={[
          fill('drawRuleHow', { hour: drawHourText(lang), winners: tCount('drawPeople', DRAW_WINNERS_PER_WEEK, lang) }),
        ]} />
        <Rule label={t('drawRuleCodeLabel', lang)} lines={[fill('drawRuleCode', { days: tCount('drawDays', DRAW_CODE_DAYS, lang) })]} />
        <Rule label={t('drawRuleAgainLabel', lang)} lines={[fill('drawRuleAgain', { weeks: tCount('drawWeeks', DRAW_COOLDOWN_WEEKS, lang) })]} />
        <Rule label={t('drawRuleOrganiserLabel', lang)} lines={[t('drawRuleOrganiser', lang), t('drawRuleStores', lang), t('drawRuleLegal', lang)]} />
      </Card>
      <Button variant="text" icon="shield-checkmark-outline" title={t('privacyPolicy', lang)} onPress={onOpenPrivacy} wrap />
    </>
  )
}

const s = StyleSheet.create({
  card:  { gap: space[16] },
  rule:  { gap: space[4] },
  label: { ...type.rowTitle, color: colors.textPrimary },
  text:  { ...type.body, color: colors.textSecondary },
})
