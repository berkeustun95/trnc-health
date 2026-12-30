// The draw's main view: one layout per eligibility the server answers. Nothing here decides who may
// take part or counts a ticket.
import { useState, useEffect } from 'react'
import { View, Text, StyleSheet } from 'react-native'
import { colors, type, scale, space } from '../../../constants/theme'
import { t, tCount, localDigits } from '../../../constants/i18n'
import { headingFace } from '../../../utils/headingFace'
import { timeLeftInWeek } from '../../../utils/checkinDraw'
import { DRAW_TICKETS_PER_CHECKIN, DRAW_BONUS_TICKETS } from '../../../constants/checkinDraw'
import { Card, Button, EmptyState, InlineAlert } from '../../ui'
import { Heading, Body, PrizeCard, InfoRow, RulesLink, formatDay, drawHourText, timeLeftText } from './common'

function HowRows({ lang, questions }) {
  return (
    <Card style={s.rows}>
      <InfoRow icon="location-outline" title={t('drawRowCheckin', lang)}
        sub={t('drawRowCheckinSub', lang).replace('{tickets}', tCount('drawTickets', DRAW_TICKETS_PER_CHECKIN, lang))} />
      {questions && (
        <InfoRow icon="help-circle-outline" title={t('drawRowQuestion', lang)}
          sub={t('drawRowQuestionSub', lang).replace('{tickets}', tCount('drawTickets', DRAW_BONUS_TICKETS, lang))} />
      )}
      <InfoRow icon="gift-outline" title={t('drawRowWin', lang)} sub={t('drawRowWinSub', lang)} />
    </Card>
  )
}

function Intro({ lang }) {
  return (
    <View style={s.intro}>
      <Heading text={t('drawHeadline', lang)} lang={lang} />
      <Body text={t('drawFree', lang)} />
    </View>
  )
}

function TimeLeft({ weekStart, lang }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30000)
    return () => clearInterval(id)
  }, [])
  const left = timeLeftInWeek(weekStart, now)
  if (!left) return null
  if (left.closed) return <Body text={t('drawWeekClosed', lang).replace('{hour}', drawHourText(lang))} />
  return (
    <View style={s.intro}>
      <Body strong text={t('drawTimeLeft', lang).replace('{time}', timeLeftText(left, lang))} />
      <Body text={t('drawUntilSunday', lang)} />
    </View>
  )
}

function Count({ tickets, lang, onRetry }) {
  if (tickets == null) {
    return (
      <Card style={s.center}>
        <Text style={s.cardText}>{t('drawTicketsUnreadable', lang)}</Text>
        <Button variant="secondary" icon="refresh" title={t('uiRetry', lang)} onPress={onRetry} wrap />
      </Card>
    )
  }
  if (tickets === 0) return <Card><Text style={s.cardText}>{t('drawZero', lang)}</Text></Card>
  const label = tCount('drawCountLabel', tickets, lang)
  return (
    <Card style={s.center}>
      <View accessible accessibilityLabel={`${localDigits(tickets, lang)} ${label}`} style={s.center}>
        <Text style={[s.count, headingFace(lang)]} maxFontSizeMultiplier={1.4}>{localDigits(tickets, lang)}</Text>
        <Text style={s.cardText}>{label}</Text>
      </View>
    </Card>
  )
}

export default function DrawMain({ lang, status, guest, questions, staleRules, joining, joinError, mailFailed,
  onJoin, onRetry, onRules, onCreateAccount, onAddBirthDate, onGuardian, onOpenMap, onWriteUs, email }) {
  const eligibility = status.eligibility

  if (guest) {
    return (
      <>
        <Intro lang={lang} />
        <PrizeCard status={status} lang={lang} />
        <HowRows lang={lang} questions={questions} />
        <Body text={t('drawGuestNote', lang)} />
        <RulesLink lang={lang} onPress={onRules} />
        <Button title={t('drawCreateAccount', lang)} onPress={onCreateAccount} fullWidth wrap />
      </>
    )
  }

  if (eligibility === 'not_joined') {
    return (
      <>
        <Intro lang={lang} />
        <PrizeCard status={status} lang={lang} />
        <HowRows lang={lang} questions={questions} />
        <InlineAlert message={staleRules ? t('drawErrUpdate', lang) : joinError ? t(joinError, lang) : null} />
        {!staleRules && (
          <>
            <Button title={t('drawJoin', lang)} onPress={onJoin} loading={joining} loadingTitle={t('drawJoining', lang)} fullWidth wrap />
            <Body text={t('drawConsent', lang)} />
          </>
        )}
        <RulesLink lang={lang} onPress={onRules} />
      </>
    )
  }

  if (eligibility === 'ok_self' || eligibility === 'ok_guardian') {
    return (
      <>
        <Count tickets={status.tickets} lang={lang} onRetry={onRetry} />
        <PrizeCard status={status} lang={lang} />
        <TimeLeft weekStart={status.week_start} lang={lang} />
        <Button icon="map-outline" title={t('drawFindPlace', lang)} onPress={onOpenMap} fullWidth wrap />
        <RulesLink lang={lang} onPress={onRules} />
      </>
    )
  }

  if (eligibility === 'needs_guardian' || eligibility === 'needs_birthdate_or_guardian') {
    const noBirthDate = eligibility === 'needs_birthdate_or_guardian'
    return (
      <>
        <Heading text={t('drawStepTitle', lang)} lang={lang} />
        <Body text={t('drawStepSub', lang)} />
        <PrizeCard status={status} lang={lang} />
        <Body text={t('drawStepStillOpen', lang)} />
        {noBirthDate && <Button title={t('drawAddBirthDate', lang)} onPress={onAddBirthDate} fullWidth wrap />}
        {!!onGuardian && (
          <Button variant={noBirthDate ? 'outline' : 'primary'} title={t(noBirthDate ? 'drawUnder18' : 'drawAddGuardian', lang)}
            onPress={onGuardian} fullWidth wrap />
        )}
        <RulesLink lang={lang} onPress={onRules} />
      </>
    )
  }

  if (eligibility === 'won_recently') {
    return (
      <>
        <Heading text={t('drawPauseTitle', lang)} lang={lang} />
        <Body text={status.paused_until
          ? t('drawPauseBody', lang).replace('{date}', formatDay(status.paused_until, lang))
          : t('drawPauseBodyNoDate', lang)} />
        <Body text={t('drawStepStillOpen', lang)} />
        <Button icon="map-outline" title={t('drawFindPlace', lang)} onPress={onOpenMap} fullWidth wrap />
        <RulesLink lang={lang} onPress={onRules} />
      </>
    )
  }

  if (eligibility === 'age_check') {
    return (
      <>
        <Heading text={t('drawAgeTitle', lang)} lang={lang} />
        <Body text={t('drawAgeBody', lang)} />
        <Button icon="mail-outline" title={t('drawWriteUs', lang)} onPress={onWriteUs} fullWidth wrap />
        {mailFailed && <Text style={s.mail} selectable>{t('drawEmailFallback', lang).replace('{email}', email)}</Text>}
        {!!onGuardian && <Button variant="outline" title={t('drawAddGuardian', lang)} onPress={onGuardian} fullWidth wrap />}
        <RulesLink lang={lang} onPress={onRules} />
      </>
    )
  }

  return (
    <>
      <EmptyState icon="gift-outline" title={t(eligibility === 'not_open' ? 'drawNotOpen' : 'drawUnavailable', lang)} />
      <RulesLink lang={lang} onPress={onRules} />
    </>
  )
}

const s = StyleSheet.create({
  intro:    { gap: space[4] },
  rows:     { gap: space[16] },
  center:   { alignItems: 'center', gap: space[8] },
  count:    { ...scale.heading, fontSize: 56, lineHeight: 68, color: colors.primaryDark },
  cardText: { ...type.body, color: colors.textPrimary, textAlign: 'center' },
  mail:     { ...type.body, color: colors.textPrimary, textAlign: 'center' },
})
