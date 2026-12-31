// The draw's main view: one layout per eligibility the server answers. Nothing here decides who may
// take part or counts a ticket.
import { useState, useEffect, useLayoutEffect } from 'react'
import { View, Text, StyleSheet } from 'react-native'
import { colors, type, space } from '../../../constants/theme'
import { t, tCount, localDigits } from '../../../constants/i18n'
import { timeLeftInWeek, prizeToAnnounce } from '../../../utils/checkinDraw'
import { DRAW_TICKETS_PER_CHECKIN, DRAW_BONUS_TICKETS } from '../../../constants/checkinDraw'
import { Card, Button, EmptyState, InlineAlert } from '../../ui'
import { Heading, Body, Mascot, PrizeCard, InfoRow, RulesLink, Settle, formatDay, drawHourText, timeLeftText, guardianButtonScale } from './common'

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
      <Heading k="drawHeadline" lang={lang} center />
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

// The count last shown, by account and week: it lands only when it has gone up. Memory only.
const lastCounts = new Map()

function Count({ tickets, countKey, lang, onRetry }) {
  const [beat, setBeat] = useState(0)
  useLayoutEffect(() => {
    if (tickets == null) return
    const before = lastCounts.get(countKey)
    lastCounts.set(countKey, tickets)
    if (before != null && tickets > before) setBeat(b => b + 1)
  }, [countKey, tickets])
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
      <Settle beat={beat} grow={0.25}>
        <View accessible accessibilityLabel={`${localDigits(tickets, lang)} ${label}`} style={s.center}>
          <Text style={s.count} maxFontSizeMultiplier={1.4}>{localDigits(tickets, lang)}</Text>
          <Text style={s.cardText}>{label}</Text>
        </View>
      </Settle>
    </Card>
  )
}

// A prize to collect or a question to answer. These sit above everything, with or without a prize this week.
const urgentOf = (links, prizes) => ({ prize: !!prizeToAnnounce(prizes), question: links.some(l => l.kind === 'waiting') })

function Urgent({ lang, links, prizes, onPrize, onGuardian }) {
  const { prize, question } = urgentOf(links, prizes)
  return (
    <>
      {prize && <Button icon="gift-outline" title={t('drawSeePrize', lang)} onPress={onPrize} fullWidth wrap />}
      {question && <Button maxScale={guardianButtonScale(lang)} variant={prize ? 'outline' : 'primary'} icon="person-add-outline" title={t('drawRowGuardianAsk', lang)} onPress={onGuardian} fullWidth wrap />}
    </>
  )
}

// The way back to a guardian link.
function LinkPointers({ lang, links, onGuardian, onTeen }) {
  const has = (...kinds) => links.some(l => kinds.includes(l.kind))
  return (
    <>
      {has('guardian', 'code') && !has('waiting') && <Button maxScale={guardianButtonScale(lang)} variant="outline" icon="people-outline" title={t('drawGuardianTitle', lang)} onPress={onGuardian} fullWidth wrap />}
      {has('teen', 'claimed') && <Button variant="outline" icon="people-outline" title={t('drawMyLinks', lang)} onPress={onTeen} fullWidth wrap />}
    </>
  )
}

export default function DrawMain({ session, lang, status, noPrize, guest, questions, links, prizes, onRetry, onRules, onPrize, onGuardian, onTeen, age }) {
  const urgent = guest ? null : <Urgent lang={lang} links={links} prizes={prizes} onPrize={onPrize} onGuardian={onGuardian} />
  const linkPointers = guest ? null : <LinkPointers lang={lang} links={links} onGuardian={onGuardian} onTeen={onTeen} />
  if (!status) {
    return (
      <>
        {urgent}
        <EmptyState icon="gift-outline" title={t(noPrize ? 'drawNoPrizeWeek' : 'drawUnavailable', lang)} />
        {linkPointers}
        <RulesLink lang={lang} onPress={onRules} />
      </>
    )
  }
  const eligibility = status.eligibility
  const adult = !guest && (age === 'adult' || age === 'none') && (eligibility === 'ok_self' || eligibility === 'not_joined') && !links.some(l => l.kind === 'teen' || l.kind === 'claimed')
  const rules = (
    <>
      {linkPointers}
      {adult && <Button variant="text" title={t('drawHaveChildCode', lang)} onPress={onTeen} wrap />}
      <RulesLink lang={lang} onPress={onRules} />
    </>
  )

  if (guest || eligibility === 'not_joined') {
    return (
      <>
        {urgent}
        <Intro lang={lang} />
        <PrizeCard status={status} lang={lang} />
        <HowRows lang={lang} questions={questions} />
        {guest && <Body text={t('drawGuestNote', lang)} center />}
        {rules}
      </>
    )
  }

  if (eligibility === 'ok_self' || eligibility === 'ok_guardian') {
    return (
      <>
        {urgent}
        <Count tickets={status.tickets} countKey={`${session?.user?.id}:${status.week_start}`} lang={lang} onRetry={onRetry} />
        <PrizeCard status={status} lang={lang} />
        <TimeLeft weekStart={status.week_start} lang={lang} />
        {rules}
      </>
    )
  }

  if (eligibility === 'needs_guardian' || eligibility === 'needs_birthdate_or_guardian') {
    return (
      <>
        {urgent}
        <Mascot name="turtle" />
        <Heading k="drawStepTitle" lang={lang} center />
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
        {urgent}
        <Mascot name="donkey" />
        <Heading k="drawPauseTitle" lang={lang} center />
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
        {urgent}
        <Heading k="drawAgeTitle" lang={lang} center />
        <Body text={t('drawAgeBody', lang)} center />
        {rules}
      </>
    )
  }

  return (
    <>
      {urgent}
      <EmptyState icon="gift-outline" title={t(eligibility === 'not_open' ? 'drawNotOpen' : 'drawUnavailable', lang)} />
      {rules}
    </>
  )
}

// The primary actions of the same states. The screen pins them under the scroll, or puts them in it.
DrawMain.footer = ({ lang, status, guest, links, prizes, staleRules, joining, joinError, mailFailed, email,
  onJoin, onCreateAccount, onAddBirthDate, onGuardian, onOpenMap, onWriteUs }) => {
  if (!status) return null
  const eligibility = status.eligibility
  // While an urgent pointer shows, it is the one primary action; a waiting question already leads to the guardian view.
  const urgent = urgentOf(links, prizes)
  const main = urgent.prize || urgent.question ? 'outline' : 'primary'
  const findPlace = <Button variant={main} icon="map-outline" title={t('drawFindPlace', lang)} onPress={onOpenMap} fullWidth wrap />

  if (guest) return <Button title={t('drawCreateAccount', lang)} onPress={onCreateAccount} fullWidth wrap />

  if (eligibility === 'not_joined') {
    return (
      <>
        <InlineAlert message={staleRules ? t('drawErrUpdate', lang) : joinError ? t(joinError, lang) : null} />
        {!staleRules && (
          <>
            <Button variant={main} title={t('drawJoin', lang)} onPress={onJoin} loading={joining} loadingTitle={t('drawJoining', lang)} fullWidth wrap />
            <Body text={t('drawConsent', lang)} center />
          </>
        )}
      </>
    )
  }

  if (eligibility === 'ok_self' || eligibility === 'ok_guardian' || eligibility === 'won_recently') return findPlace

  if (eligibility === 'needs_guardian' || eligibility === 'needs_birthdate_or_guardian') {
    const noBirthDate = eligibility === 'needs_birthdate_or_guardian'
    if (!noBirthDate && urgent.question) return null
    return (
      <>
        {noBirthDate && <Button variant={main} title={t('drawAddBirthDate', lang)} onPress={onAddBirthDate} fullWidth wrap />}
        {!urgent.question && (
          <Button maxScale={guardianButtonScale(lang)} variant={noBirthDate ? 'outline' : main} title={t(noBirthDate ? 'drawUnder18' : 'drawAddGuardian', lang)}
            onPress={onGuardian} fullWidth wrap />
        )}
      </>
    )
  }

  if (eligibility === 'age_check') {
    return (
      <>
        <Button variant={main} icon="mail-outline" title={t('drawWriteUs', lang)} onPress={onWriteUs} fullWidth wrap />
        {mailFailed && <Text style={s.mail} selectable>{t('drawEmailFallback', lang).replace('{email}', email)}</Text>}
        {!urgent.question && <Button maxScale={guardianButtonScale(lang)} variant="outline" title={t('drawAddGuardian', lang)} onPress={onGuardian} fullWidth wrap />}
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
