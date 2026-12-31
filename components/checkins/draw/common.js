// Pieces the draw views share.
import { useRef, useLayoutEffect } from 'react'
import { View, Text, Image, Animated, Easing, StyleSheet, useWindowDimensions } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { colors, type, scale, space, radii, motion, TAP } from '../../../constants/theme'
import { t, tCount, localDigits, dateLocale } from '../../../constants/i18n'
import { headingFace } from '../../../utils/headingFace'
import useReduceMotion from '../../../utils/useReduceMotion'
import { DRAW_HOUR, DRAW_CODE_END } from '../../../constants/checkinDraw'
import { cyprusWallClock, endGuardianLink, openChildPrize } from '../../../utils/checkinDraw'
import { withTimeout } from '../../../utils/withTimeout'
import { Card, Button, ConfirmDialog } from '../../ui'

export function formatDay(iso, lang) {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString(dateLocale(lang), { day: 'numeric', month: 'long', timeZone: 'UTC' })
}

export const addDays = (iso, n) => {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
}

export const drawHourText = lang => localDigits(`${DRAW_HOUR}:00`, lang)
export const codeEndText = lang => localDigits(DRAW_CODE_END, lang)

// A server instant as Cyprus reads it: the day alone, or day and time. '' when unreadable.
export function cyprusDay(iso, lang) {
  const at = cyprusWallClock(iso)
  return at ? formatDay(at.toISOString().slice(0, 10), lang) : ''
}

export function cyprusDayTime(iso, lang) {
  const at = cyprusWallClock(iso)
  return at
    ? at.toLocaleString(dateLocale(lang), { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })
    : ''
}

// Replaced through a function: a name with a $ in it is still just a name.
export const fill = (key, lang, values = {}) =>
  Object.entries(values).reduce((out, [name, value]) => out.replace(`{${name}}`, () => value), t(key, lang))

const ERROR_KEYS = {
  AUTH_REQUIRED: 'drawErrAuth',
  PART_OFF: 'drawUnavailable',
  MISSING: 'drawUnavailable',
  BANNED: 'drawNotOpen',
  NOT_OPEN: 'drawNotOpen',
  NETWORK: 'drawErrNetwork',
}
export const errorKey = (code, own = {}) => own[code] ?? ERROR_KEYS[code] ?? 'drawErrGeneric'

export const REMOVE_WAIT_MS = 10000
const REMOVE_ERRORS = { TIMEOUT: 'drawRemoveNoAnswer', AUTH_REQUIRED: 'drawSignInRetry' }
export const removeErrorKey = code => errorKey(code, REMOVE_ERRORS)

// Ending a link and reading the list again share one wait, so the question can never stay up for good.
// Never throws; a second try on a link that is already gone answers NOT_LINKED.
export async function endLink(client, linkId, reread) {
  const until = Date.now() + REMOVE_WAIT_MS
  const res = await withTimeout(() => endGuardianLink(client, linkId), REMOVE_WAIT_MS).catch(() => ({ ok: false, code: 'TIMEOUT' }))
  await withTimeout(() => reread(res), Math.max(0, until - Date.now())).catch(() => {})
  return res
}

// What ending this link costs. `name` is shown over the sentence, unless the sentence already carries it.
export function removeWords({ link, links, prizes, status, off, lang }) {
  const mine = link.kind === 'guardian'
  const name = link.other_name || t(mine ? 'drawGuardianName' : 'drawChildAccount', lang)
  const named = key => ({ name, message: t(key, lang) })
  const inside = (key, prize) => {
    const date = prize ? cyprusDay(prize.expires_at, lang) : ''
    return date ? { name: null, message: fill(key, lang, { name, date }) } : null
  }
  if (mine) {
    return inside('drawRemoveWinner', openChildPrize(prizes))
      ?? named(off ? 'drawOffTeen' : status?.eligibility === 'won_recently' ? 'drawNeedGuardian' : 'drawRemoveTeenBody')
  }
  // The server does not say which child won.
  if (links.filter(l => l.kind === 'teen').length > 1) return named('drawRemoveAnyPrize')
  return inside('drawRemoveGuardian', (prizes ?? []).find(p => p.role === 'guardian' && p.state === 'active'))
    ?? named(off ? 'drawOffGuardian' : 'drawRemoveAdultBody')
}

// The one question before a link is ended. `words` is removeWords' answer, or null when closed.
export function RemoveDialog({ lang, words, busy, error, onConfirm, onCancel }) {
  const { fontScale, width } = useWindowDimensions()
  // While the link is being ended the lists are read again; the question must not change under the reader.
  const asked = useRef(words)
  if (!busy || !words) asked.current = words
  const shown = asked.current
  return (
    <ConfirmDialog visible={!!shown} lang={lang} destructive title={t('drawRemoveTitle', lang)} name={shown?.name}
      message={shown?.message} confirmLabel={t('drawRemove', lang)} onConfirm={onConfirm} onCancel={onCancel}
      loading={busy} error={error} lockWhileLoading stacked={fontScale > 1.15 || width < 360} maxScale={guardianButtonScale(lang)} />
  )
}

// A code read out one character at a time, however it is shown.
export const spell = code => String(code ?? '').split('').join(' ')

export function CodeText({ code, shown, struck = false }) {
  return (
    <Text style={[s.code, struck && s.struck]} selectable accessibilityLabel={spell(code)} maxFontSizeMultiplier={1.4}
      adjustsFontSizeToFit numberOfLines={1}>{shown}</Text>
  )
}

// The two largest units that are not zero.
export function timeLeftText(left, lang) {
  const parts = left.days > 0
    ? [['drawDays', left.days], ['drawHours', left.hours]]
    : [['drawHours', left.hours], ['drawMinutes', left.minutes]]
  const shown = parts.filter(([, n]) => n > 0)
  return (shown.length ? shown : [['drawMinutes', left.minutes]]).map(([key, n]) => tCount(key, n, lang)).join(t('drawSep', lang))
}

// Caps on text growth so the longest word stays whole on a 360pt phone. German's
// "Erziehungsberechtigte" is far wider than any word in the other languages. Body text has no cap.
export const headingScale = lang => (lang === 'German' ? 1.25 : 1.6)
export const guardianButtonScale = lang => (lang === 'German' ? 1.5 : undefined)

// ADA's own words only, so it takes a key. A heading that carries a person's name is NamedHeading.
export function Heading({ k, lang, center = false }) {
  return <Text style={[s.heading, headingFace(lang), center && s.center]} maxFontSizeMultiplier={headingScale(lang)} accessibilityRole="header">{t(k, lang)}</Text>
}

export function NamedHeading({ text, lang }) {
  return <Text style={[s.heading, s.center]} maxFontSizeMultiplier={headingScale(lang)} accessibilityRole="header">{text}</Text>
}

export function Body({ text, strong = false, center = false }) {
  return <Text style={[s.body, strong && s.strong, center && s.center]}>{text}</Text>
}

// Settles the child into place each time `beat` changes; 0 = never. Still under reduce motion.
export function Settle({ beat, rise = 0, grow = 0, style, children }) {
  const reduce = useReduceMotion()
  const progress = useRef(new Animated.Value(beat && !reduce ? 0 : 1)).current
  useLayoutEffect(() => {
    if (!beat || reduce) { progress.setValue(1); return }
    progress.setValue(0)
    const run = Animated.timing(progress, { toValue: 1, duration: motion.base, easing: Easing.out(Easing.cubic), useNativeDriver: true })
    run.start()
    return () => run.stop()
  }, [beat, reduce, progress])
  return (
    <Animated.View style={[style, {
      opacity: progress,
      transform: [
        { translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [rise, 0] }) },
        { scale: progress.interpolate({ inputRange: [0, 1], outputRange: [1 + grow, 1] }) },
      ],
    }]}>
      {children}
    </Animated.View>
  )
}

export const awardDateLine = (status, lang) =>
  status.award_on ? `${t('drawRulePrizeDateLabel', lang)}: ${formatDay(status.award_on, lang)}` : ''

export function PrizeCard({ status, lang }) {
  return (
    <Card style={s.prizeCard}>
      <View style={s.prizeIcon}><Ionicons name="gift-outline" size={22} color={colors.onPrimary} /></View>
      <View style={s.rowText}>
        <Text style={s.label}>{t('drawPrizeLabel', lang)}</Text>
        <Text style={s.prize}>{status.prize}</Text>
        {!!status.partner_name && <Text style={s.partner}>{t('drawFromPartner', lang).replace('{partner}', () => status.partner_name)}</Text>}
        {!!status.award_on && <Text style={s.partner}>{awardDateLine(status, lang)}</Text>}
      </View>
    </Card>
  )
}

const MASCOTS = {
  donkey: require('../../../assets/oli-button.png'),
  turtle: require('../../../assets/maki-cutout.png'),
}

// Decoration only: hidden from screen readers.
export function Mascot({ name }) {
  return (
    <Image testID={`draw-mascot-${name}`} source={MASCOTS[name]} style={s.mascot} resizeMode="contain"
      accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" />
  )
}

export function InfoRow({ icon, title, sub }) {
  return (
    <View style={s.row} accessible>
      <View style={s.icon}><Ionicons name={icon} size={20} color={colors.primaryDark} /></View>
      <View style={s.rowText}>
        <Text style={s.rowTitle}>{title}</Text>
        {!!sub && <Text style={s.rowSub}>{sub}</Text>}
      </View>
    </View>
  )
}

export function RulesLink({ lang, onPress }) {
  return <Button variant="text" icon="document-text-outline" title={t('drawRules', lang)} onPress={onPress} wrap />
}

const s = StyleSheet.create({
  heading:  { ...scale.heading, color: colors.textPrimary },
  body:     { ...type.body, color: colors.textSecondaryOnPage },
  center:   { textAlign: 'center' },
  strong:   { color: colors.textPrimary, fontFamily: 'Inter_600SemiBold' },
  prizeCard: { flexDirection: 'row', alignItems: 'center', gap: space[12], backgroundColor: colors.primaryDark, borderRadius: radii.card },
  prizeIcon: { width: TAP, height: TAP, borderRadius: TAP / 2, backgroundColor: 'rgba(255,255,255,0.16)', alignItems: 'center', justifyContent: 'center' },
  label:    { ...type.meta, color: colors.onPrimary },
  prize:    { ...type.sheetTitle, color: colors.onPrimary, marginTop: space[4] },
  partner:  { ...type.meta, color: colors.onPrimary, marginTop: space[4] },
  code:     { fontFamily: 'Inter_700Bold', fontSize: 34, lineHeight: 44, letterSpacing: 2, color: colors.textPrimary, textAlign: 'center', writingDirection: 'ltr' },
  struck:   { textDecorationLine: 'line-through', color: colors.textSecondary },
  mascot:   { width: 112, height: 112, alignSelf: 'center' },
  row:      { flexDirection: 'row', alignItems: 'flex-start', gap: space[12] },
  icon:     { width: TAP, height: TAP, borderRadius: TAP / 2, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center' },
  rowText:  { flex: 1 },
  rowTitle: { ...type.rowTitle, color: colors.textPrimary },
  rowSub:   { ...type.meta, color: colors.textSecondary, marginTop: 2 },
})
