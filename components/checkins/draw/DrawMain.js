// The draw's main view: one layout per eligibility the server answers. Nothing here decides who may
// take part or counts a ticket.
import { useState, useEffect } from 'react'
import { View, Text, StyleSheet } from 'react-native'
import { colors, type, space } from '../../../constants/theme'
import { t, tCount, localDigits } from '../../../constants/i18n'
import { timeLeftInWeek, prizeToAnnounce } from '../../../utils/checkinDraw'
import { DRAW_TICKETS_PER_CHECKIN, DRAW_BONUS_TICKETS } from '../../../constants/checkinDraw'
import { Card, Button, EmptyState, InlineAlert } from '../../ui'
import { Heading, Body, Mascot, PrizeCard, InfoRow, RulesLink, formatDay, drawHourText, timeLeftText } from './common'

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
      <Heading text={t('drawHeadline', lang)} lang={lang} center />
      <Body text={t('drawFree', lang)} center />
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
        <Text style={s.count} maxFontSizeMultiplier={1.4}>{localDigits(tickets, lang)}</Text>
        <Text style={s.cardText}>{label}</Text>
      </View>
    </Card>
  )
}

// Shown over every state, with or without a prize this week: a prize to collect, a question to answer,
// and the way back to a guardian link.
function Pointers({ lang, links, prizes, onPrize, onGuardian, onTeen }) {
  const has = (...kinds) => links.some(l => kinds.includes(l.kind))
  return (
    <>
      {!!prizeToAnnounce(prizes) && <Button icon="gift-outline" title={t('drawSeePrize', lang)} onPress={onPrize} fullWidth wrap />}
      {has('waiting') && <Button icon="person-add-outline" title={t('drawRowGuardianAsk', lang)} onPress={onGuardian} fullWidth wrap />}
      {has('guardian', 'code') && !has('waiting') && <Button variant="outline" icon="people-outline" title={t('drawGuardianTitle', lang)} onPress={onGuardian} fullWidth wrap />}
      {has('teen', 'claimed') && <Button variant="outline" icon="people-outline" title={t('drawMyLinks', lang)} onPress={onTeen} fullWidth wrap />}
    </>
  )
}

export default function DrawMain({ lang, status, guest, questions, links, prizes, onRetry, onRules, onPrize, onGuardian, onTeen }) {
  const pointers = guest ? null : <Pointers lang={lang} links={links} prizes={prizes} onPrize={onPrize} onGuardian={onGuardian} onTeen={onTeen} />
  if (!status) {
    return (
      <>
        {pointers}
        <EmptyState icon="gift-outline" title={t('drawUnavailable', lang)} />
        <RulesLink lang={lang} onPress={onRules} />
      </>
    )
  }
  const eligibility = status.eligibility
  const adult = !guest && (eligibility === 'ok_self' || eligibility === 'not_joined') && !links.some(l => l.kind === 'teen' || l.kind === 'claimed')
  const rules = (
    <>
      {pointers}
      {adult && <Button variant="text" title={t('drawHaveChildCode', lang)} onPress={onTeen} wrap />}
      <RulesLink lang={lang} onPress={onRules} />
    </>
  )

  if (guest || eligibility === 'not_joined') {
    return (
      <>
        <Intro lang={lang} />
        <PrizeCard status={status} lang={lang} />
        <HowRows lang={lang} questions={questions} />
        {guest && <Body text={t('drawGuestNote', lang)} />}
        {rules}
      </>
    )
  }

  if (eligibility === 'ok_self' || eligibility === 'ok_guardian') {
    return (
      <>
        <Count tickets={status.tickets} lang={lang} onRetry={onRetry} />
        <PrizeCard status={status} lang={lang} />
        <TimeLeft weekStart={status.week_start} lang={lang} />
        {rules}
      </>
    )
  }

  if (eligibility === 'needs_guardian' || eligibility === 'needs_birthdate_or_guardian') {
    return (
      <>
        <Mascot name="turtle" />
        <Heading text={t('drawStepTitle', lang)} lang={lang} center />
        <Body text={t('drawStepSub', lang)} center />
        <PrizeCard status={status} lang={lang} />
        <Body text={t('drawStepStillOpen', lang)} center />
        {rules}
      </>
    )
  }

  if (eligibility === 'won_recently') {
    return (
      <>
        <Mascot name="donkey" />
        <Heading text={t('drawPauseTitle', lang)} lang={lang} center />
        <Body center text={status.paused_until
          ? t('drawPauseBody', lang).replace('{date}', formatDay(status.paused_until, lang))
          : t('drawPauseBodyNoDate', lang)} />
        <Body text={t('drawStepStillOpen', lang)} center />
        {rules}
      </>
    )
  }

  if (eligibility === 'age_check') {
    return (
      <>
        <Heading text={t('drawAgeTitle', lang)} lang={lang} center />
        <Body text={t('drawAgeBody', lang)} center />
        {rules}
      </>
    )
  }

  return (
    <>
      <EmptyState icon="gift-outline" title={t(eligibility === 'not_open' ? 'drawNotOpen' : 'drawUnavailable', lang)} />
      {rules}
    </>
  )
}

// The primary actions of the same states. The screen pins them under the scroll, or puts them in it.
DrawMain.footer = ({ lang, status, guest, staleRules, joining, joinError, mailFailed, email,
  onJoin, onCreateAccount, onAddBirthDate, onGuardian, onOpenMap, onWriteUs }) => {
  if (!status) return null
  const eligibility = status.eligibility
  const findPlace = <Button icon="map-outline" title={t('drawFindPlace', lang)} onPress={onOpenMap} fullWidth wrap />

  if (guest) return <Button title={t('drawCreateAccount', lang)} onPress={onCreateAccount} fullWidth wrap />

  if (eligibility === 'not_joined') {
    return (
      <>
        <InlineAlert message={staleRules ? t('drawErrUpdate', lang) : joinError ? t(joinError, lang) : null} />
        {!staleRules && (
          <>
            <Button title={t('drawJoin', lang)} onPress={onJoin} loading={joining} loadingTitle={t('drawJoining', lang)} fullWidth wrap />
            <Body text={t('drawConsent', lang)} center />
          </>
        )}
      </>
    )
  }

  if (eligibility === 'ok_self' || eligibility === 'ok_guardian' || eligibility === 'won_recently') return findPlace

  if (eligibility === 'needs_guardian' || eligibility === 'needs_birthdate_or_guardian') {
    const noBirthDate = eligibility === 'needs_birthdate_or_guardian'
    return (
      <>
        {noBirthDate && <Button title={t('drawAddBirthDate', lang)} onPress={onAddBirthDate} fullWidth wrap />}
        <Button variant={noBirthDate ? 'outline' : 'primary'} title={t(noBirthDate ? 'drawUnder18' : 'drawAddGuardian', lang)}
          onPress={onGuardian} fullWidth wrap />
      </>
    )
  }

  if (eligibility === 'age_check') {
    return (
      <>
        <Button icon="mail-outline" title={t('drawWriteUs', lang)} onPress={onWriteUs} fullWidth wrap />
        {mailFailed && <Text style={s.mail} selectable>{t('drawEmailFallback', lang).replace('{email}', email)}</Text>}
        <Button variant="outline" title={t('drawAddGuardian', lang)} onPress={onGuardian} fullWidth wrap />
      </>
    )
  }

  return null
}

const s = StyleSheet.create({
  intro:    { gap: space[4] },
  rows:     { gap: space[16] },
  center:   { alignItems: 'center', gap: space[8] },
  count:    { fontFamily: 'Inter_700Bold', fontSize: 56, lineHeight: 68, color: colors.primaryDark },
  cardText: { ...type.body, color: colors.textPrimary, textAlign: 'center' },
  mail:     { ...type.body, color: colors.textPrimary, textAlign: 'center' },
})
