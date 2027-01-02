// The body of the question sheet, one layout per phase. The sheet's title is set by questionSheet.js.
import { useEffect, useRef } from 'react'
import { View, Text, ScrollView, TouchableOpacity, ActivityIndicator, StyleSheet, AccessibilityInfo, useWindowDimensions } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { Button } from '../../ui'
import { colors, type, radii, space, press } from '../../../constants/theme'
import { t, tCount } from '../../../constants/i18n'
import { CHECKIN_DRAW } from '../../../constants/redesign'
import { DRAW_BONUS_TICKETS } from '../../../constants/checkinDraw'
import { useAppWindow } from '../../../utils/appWindow'
import { RTL_LANGS } from '../../../utils/adminQuestions'
import { Mascot, fill } from '../draw/common'
import TimerRing from './TimerRing'
import { focusOn } from './focus'

export const wonTickets = q => CHECKIN_DRAW && q.result === 'right' && q.tickets > 0

// One line per phase, for the screen reader; literal t() calls so the i18n coverage scan sees every key.
function spoken(q, lang) {
  switch (q.phase) {
    case 'offer': return `${t('checkinQHere', lang)} ${t('checkinQHave', lang)}. ${howLine(q, lang)} ${t('checkinQLeave', lang)}`
    case 'tried': return t('checkinQTried', lang)
    case 'starting': return t('checkinQLoading', lang)
    case 'startFailed': return errorLine(q, lang)
    case 'sending': return t('checkinQChecking', lang)
    case 'sendFailed': return t('checkinQNotSent', lang)
    case 'timeUp': return `${t('checkinQTimeUp', lang)}. ${t('checkinQStoryLoading', lang)}`
    case 'result': return [resultHeading(q, lang), wonTickets(q) && `+${tCount('drawTickets', q.tickets, lang)}`,
      q.late && t('checkinQLate', lang), q.result !== 'right' && t('checkinQAgain', lang)].filter(Boolean).join('. ')
    case 'left': return `${t('checkinQLeft', lang)}. ${t('checkinQLeftBody', lang)}`
    case 'gone': case 'closed': case 'banned': case 'signedOut': return endLine(q, lang)
    default: return null
  }
}

const howLine = (q, lang) => tCount('checkinQHow', q.reader ? 40 : 20, lang)

const errorLine = (q, lang) => (q.errorKey === 'checkinQNoSignal' ? t('checkinQNoSignal', lang) : t('drawErrGeneric', lang))

const endLine = (q, lang) =>
  q.phase === 'gone' ? t('checkinQGone', lang)
    : q.phase === 'closed' ? t('checkinQClosed', lang)
    : q.phase === 'banned' ? t('checkinNotAllowed', lang)
    : t('drawSignInRetry', lang)

export function resultHeading(q, lang) {
  if (q.result === 'right') return wonTickets(q) ? t('checkinQRightDraw', lang) : t('checkinQRight', lang)
  return q.result === 'wrong' ? t('checkinQWrong', lang) : t('checkinQTimeUp', lang)
}

// Flashes the scroll bar when something is below the fold: iPhone hides it until the first scroll.
function CardScroll({ children }) {
  const ref = useRef(null)
  const height = useRef({ view: 0, content: 0 }).current
  const hint = () => { if (height.view && height.content > height.view) ref.current?.flashScrollIndicators() }
  return (
    <ScrollView ref={ref} style={s.scroll} contentContainerStyle={s.content} persistentScrollbar
      onLayout={e => { height.view = e.nativeEvent.layout.height; hint() }}
      onContentSizeChange={(_, h) => { height.content = h; hint() }}>
      {children}
    </ScrollView>
  )
}

function Body({ children, footer }) {
  return (
    <View style={s.root}>
      <CardScroll>{children}</CardScroll>
      {!!footer && <View style={s.footer}>{footer}</View>}
    </View>
  )
}

const Line = ({ text, header = false, textRef }) => (
  <Text ref={textRef} style={[s.line, header && s.header]} accessibilityRole={header ? 'header' : undefined}>{text}</Text>
)

const Waiting = ({ text }) => (
  <View style={s.waiting}>
    <ActivityIndicator color={colors.primary} />
    <Line text={text} />
  </View>
)

export default function QuestionCard({ q, lang, onClose }) {
  const insets = useSafeAreaInsets()
  const win = useAppWindow()
  const dims = useWindowDimensions()   // only a trigger: the rule reads the screen itself
  const rtl = RTL_LANGS.includes(lang) ? s.rtl : null
  const question = useRef(null)
  const resultStart = useRef(null)
  const { phase } = q

  useEffect(() => { q.recheckFullScreen() }, [win, insets.top, insets.bottom, dims.width, dims.height])

  useEffect(() => {
    const say = spoken(q, lang)
    if (say) AccessibilityInfo.announceForAccessibility(say)
  }, [phase])
  useEffect(() => {
    if (q.needsFullScreen) AccessibilityInfo.announceForAccessibility(t('checkinQFullScreen', lang))
  }, [q.needsFullScreen])
  // The question, when it appears and again after "Keep going".
  useEffect(() => { if (phase === 'live' && !q.confirm) return focusOn(question) }, [phase === 'live', q.confirm])
  useEffect(() => { if (phase === 'result') return focusOn(resultStart) }, [phase])
  useEffect(() => {
    if (phase === 'live' && (q.left === 10 || q.left === 5 || (q.left === 20 && q.total >= 40))) {
      AccessibilityInfo.announceForAccessibility(tCount('checkinQSecondsLeft', q.left, lang))
    }
  }, [q.left])

  const ok = <Button title={t('checkinQOk', lang)} onPress={onClose} fullWidth wrap />
  const fullScreenLine = q.needsFullScreen && <Text style={s.warn}>{t('checkinQFullScreen', lang)}</Text>

  if (phase === 'offer') {
    return (
      <Body footer={<>
        {fullScreenLine}
        <Button title={t('checkinQStart', lang)} onPress={q.start} fullWidth wrap />
        <Button variant="text" title={t('checkinQLater', lang)} onPress={onClose} fullWidth wrap />
      </>}>
        <Line text={t('checkinQHave', lang)} header />
        <Line text={howLine(q, lang)} />
        <Text style={s.look}>{t('checkinQLeave', lang)}</Text>
      </Body>
    )
  }

  if (phase === 'starting') {
    return (
      <Body>
        <Waiting text={t('checkinQLoading', lang)} />
        <Text style={s.look}>{t('checkinQLeave', lang)}</Text>
      </Body>
    )
  }

  if (phase === 'startFailed') {
    return (
      <Body footer={<>
        {fullScreenLine}
        <Button title={t('uiRetry', lang)} onPress={q.retryStart} fullWidth wrap />
      </>}>
        <Line text={errorLine(q, lang)} />
      </Body>
    )
  }

  if (phase === 'live' || phase === 'sending' || phase === 'sendFailed') {
    const locked = phase !== 'live'
    return (
      <View style={s.root}>
        <View style={s.top}>
          <TimerRing running={phase === 'live'} deadline={q.deadline} total={q.total} left={q.left} lang={lang} />
          {q.pill && <Text style={s.pill}>{fill('checkinQPill', lang, { tickets: tCount('drawTickets', DRAW_BONUS_TICKETS, lang) })}</Text>}
        </View>
        <CardScroll>
          <Text ref={question} style={[s.question, rtl]}>{q.attempt.question}</Text>
          {q.attempt.options.map((option, i) => {
            const chosen = locked && q.choice === i
            return (
              <TouchableOpacity key={i} style={[s.option, rtl && s.optionRtl, chosen && s.chosen]} onPress={() => q.answer(i)} disabled={locked}
                activeOpacity={press.small} accessibilityRole="button" accessibilityState={{ disabled: locked, selected: chosen }}>
                <Text style={[s.optionText, chosen && s.chosenText, rtl]}>{option}</Text>
                {/* The slot is always there, so choosing never rewraps an option. */}
                <View style={s.tick}>{chosen && <Ionicons name="checkmark-circle" size={20} color={colors.primaryDark} />}</View>
              </TouchableOpacity>
            )
          })}
          {phase === 'live' && <Text style={s.look}>{t('checkinQLook', lang)}</Text>}
        </CardScroll>
        {phase === 'sending' && <View style={s.footer}><Waiting text={t('checkinQChecking', lang)} /></View>}
        {phase === 'sendFailed' && (
          <View style={s.footer}>
            <Text style={s.warn}>{t('checkinQNotSent', lang)}</Text>
            <Button title={t('uiRetry', lang)} onPress={q.retrySend} fullWidth wrap />
          </View>
        )}
      </View>
    )
  }

  if (phase === 'timeUp') return <Body><Waiting text={t('checkinQStoryLoading', lang)} /></Body>

  if (phase === 'result') {
    // The first thing a screen reader can read here (the mascot is decoration).
    const first = wonTickets(q) ? 'tickets' : q.late ? 'late' : q.result !== 'right' ? 'again' : 'story'
    const at = part => (part === first ? resultStart : undefined)
    return (
      <Body footer={<Button title={t('checkinQDone', lang)} onPress={onClose} fullWidth wrap />}>
        <Mascot name={q.result === 'right' ? 'donkey' : 'turtle'} />
        {wonTickets(q) && (
          <View ref={at('tickets')} style={s.tickets} accessible>
            <Ionicons name="ticket-outline" size={20} color={colors.primaryDark} />
            <Text style={s.ticketText}>+{tCount('drawTickets', q.tickets, lang)}</Text>
          </View>
        )}
        {q.late && <Line textRef={at('late')} text={t('checkinQLate', lang)} />}
        {q.result !== 'right' && <Line textRef={at('again')} text={t('checkinQAgain', lang)} />}
        {!!q.story && (
          <View style={s.story}>
            <Text ref={at('story')} style={[s.storyHead, rtl]} accessibilityRole="header">{t('checkinQStory', lang)}</Text>
            <Text style={[s.storyText, rtl]}>{q.story}</Text>
          </View>
        )}
      </Body>
    )
  }

  if (phase === 'tried') return <Body footer={ok}><Line text={t('checkinQTried', lang)} /></Body>

  if (phase === 'left') {
    return (
      <Body footer={ok}>
        <Mascot name="turtle" />
        <Line text={t('checkinQLeftBody', lang)} />
      </Body>
    )
  }

  return <Body footer={ok}><Line text={endLine(q, lang)} header /></Body>
}

const s = StyleSheet.create({
  root:       { flexShrink: 1 },
  scroll:     { flexGrow: 0, flexShrink: 1 },
  content:    { gap: space[12], paddingBottom: 4 },
  footer:     { flexShrink: 0, gap: space[8], paddingTop: space[12] },
  line:       { ...type.body, color: colors.textPrimary, textAlign: 'center' },
  header:     { ...type.rowTitle, paddingTop: 8 },
  warn:       { ...type.small, color: colors.dangerInk, textAlign: 'center' },
  waiting:    { alignItems: 'center', gap: space[12], paddingVertical: 16 },
  top:        { flexShrink: 0, alignItems: 'center', gap: space[8], paddingBottom: 12 },
  pill:       { ...type.meta, color: colors.primaryDark, backgroundColor: colors.primaryLight, borderRadius: radii.pill,
                paddingHorizontal: 12, paddingVertical: 4, overflow: 'hidden', textAlign: 'center' },
  question:   { ...type.sheetTitle, color: colors.textPrimary },
  option:     { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: space[8], paddingHorizontal: 16, paddingVertical: 12, borderRadius: radii.md,
                borderWidth: 1.5, borderColor: colors.fieldBorder, backgroundColor: 'transparent' },
  optionRtl:  { flexDirection: 'row-reverse' },
  tick:       { width: 20 },
  chosen:     { borderColor: colors.primary, backgroundColor: colors.primaryLight },
  optionText: { ...type.body, color: colors.textPrimary, flex: 1 },
  chosenText: { color: colors.primaryDark },
  look:       { ...type.small, color: colors.textSecondary, textAlign: 'center' },
  tickets:    { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space[8] },
  ticketText: { ...type.rowTitle, color: colors.primaryDark },
  story:      { backgroundColor: colors.primaryLight, borderRadius: radii.md, padding: space[16], gap: space[4] },
  storyHead:  { ...type.rowTitle, color: colors.primaryDark },
  storyText:  { ...type.body, color: colors.primaryDark },
  rtl:        { textAlign: 'right', writingDirection: 'rtl' },
})
