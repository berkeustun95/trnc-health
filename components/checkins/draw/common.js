// Pieces the draw views share.
import { View, Text, Image, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { colors, type, scale, space, radii, TAP } from '../../../constants/theme'
import { t, tCount, localDigits, dateLocale } from '../../../constants/i18n'
import { headingFace } from '../../../utils/headingFace'
import { DRAW_HOUR } from '../../../constants/checkinDraw'
import { Card, Button } from '../../ui'

export function formatDay(iso, lang) {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString(dateLocale(lang), { day: 'numeric', month: 'long', timeZone: 'UTC' })
}

export const addDays = (iso, n) => {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
}

export const drawHourText = lang => localDigits(`${DRAW_HOUR}:00`, lang)

// The two largest units that are not zero.
export function timeLeftText(left, lang) {
  const parts = left.days > 0
    ? [['drawDays', left.days], ['drawHours', left.hours]]
    : [['drawHours', left.hours], ['drawMinutes', left.minutes]]
  const shown = parts.filter(([, n]) => n > 0)
  return (shown.length ? shown : [['drawMinutes', left.minutes]]).map(([key, n]) => tCount(key, n, lang)).join(t('drawSep', lang))
}

export function Heading({ text, lang, center = false }) {
  return <Text style={[s.heading, headingFace(lang), center && s.center]} accessibilityRole="header">{text}</Text>
}

export function Body({ text, strong = false, center = false }) {
  return <Text style={[s.body, strong && s.strong, center && s.center]}>{text}</Text>
}

export function PrizeCard({ status, lang }) {
  return (
    <Card style={s.prizeCard}>
      <View style={s.prizeIcon}><Ionicons name="gift-outline" size={22} color={colors.onPrimary} /></View>
      <View style={s.rowText}>
        <Text style={s.label}>{t('drawPrizeLabel', lang)}</Text>
        <Text style={s.prize}>{status.prize}</Text>
        {!!status.partner_name && <Text style={s.partner}>{t('drawFromPartner', lang).replace('{partner}', () => status.partner_name)}</Text>}
      </View>
    </Card>
  )
}

const MASCOTS = {
  donkey: require('../../../assets/oli-button.png'),
  turtle: require('../../../assets/maki-button.png'),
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
  mascot:   { width: 112, height: 112, alignSelf: 'center' },
  row:      { flexDirection: 'row', alignItems: 'flex-start', gap: space[12] },
  icon:     { width: TAP, height: TAP, borderRadius: TAP / 2, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center' },
  rowText:  { flex: 1 },
  rowTitle: { ...type.rowTitle, color: colors.textPrimary },
  rowSub:   { ...type.meta, color: colors.textSecondary, marginTop: 2 },
})
