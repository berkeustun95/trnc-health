// Gönderildi (events organiser slice 3, screen 4): what an organiser sees after "İncelemeye gönder", and when a pending row is opened. Read-only:
// the card, the three steps, the "starts soon" line, Düzenle / Etkinliği iptal et, and the sticky "Etkinliklerime dön" + "Bir etkinlik daha ekle".
// It only draws and calls back: the form screen owns the server calls. `kind` 'edit' = an edit of a live event (the grey "your change is in review" box).
import { View, Text, ScrollView, TouchableOpacity, StyleSheet } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { PageCanvas, Button, IconButton } from '../ui'
import { colors, type, radii, font, elevation, press, TAP } from '../../constants/theme'
import { t } from '../../constants/i18n'
import { dateLineOf } from '../../utils/myEvents'

const SOON_MS = 24 * 60 * 60 * 1000

function Steps({ lang }) {
  const steps = [['evOrgSentTitle', 'done'], ['evOrgStepReview', 'now'], ['evOrgSLive', 'next']]
  const label = steps.map(([key, st]) => `${t(key, lang)}${st === 'now' ? ` (${t('evOrgStepNow', lang)})` : ''}`).join(', ')
  return (
    <View style={s.steps} accessible accessibilityLabel={label}>
      {steps.map(([key, st], i) => (
        <View key={key} style={s.step}>
          <View style={s.dotRow}>
            {i > 0 ? <View style={[s.line, steps[i - 1][1] === 'done' && s.lineDone]} /> : <View style={s.lineGap} />}
            <View style={[s.dot, st === 'done' && s.dotDone, st === 'now' && s.dotNow]}>
              {st === 'done' && <Ionicons name="checkmark" size={14} color={colors.card} />}
            </View>
            {i < steps.length - 1 ? <View style={[s.line, st === 'done' && s.lineDone]} /> : <View style={s.lineGap} />}
          </View>
          <Text style={[s.stepText, st !== 'next' && s.stepTextOn]}>{t(key, lang)}</Text>
        </View>
      ))}
    </View>
  )
}

export default function OrganiserSentView({ lang, title, startIso, venue, kind, busy, errText, onEdit, onCancel, onBack, onAddAnother }) {
  const insets = useSafeAreaInsets()
  const startMs = Date.parse(startIso)
  const soon = Number.isFinite(startMs) && startMs - Date.now() < SOON_MS && startMs > Date.now()
  const meta = [dateLineOf(startIso, lang), venue].filter(Boolean).join(' · ')
  return (
    <View style={StyleSheet.absoluteFill}>
      <PageCanvas>
        <ScrollView contentContainerStyle={[s.content, { paddingTop: insets.top + 64 }]} showsVerticalScrollIndicator={false}>
          <View style={s.pill}><Text style={s.pillText}>{t('evOrgStepReview', lang)}</Text></View>
          <View style={s.card}>
            <Text style={s.eventTitle} numberOfLines={3}>{String(title ?? '').trim() || t('evOrgUntitled', lang)}</Text>
            {!!meta && <Text style={s.meta} numberOfLines={2}>{meta}</Text>}
          </View>
          <View style={s.card}>
            <View style={s.sentHead}>
              <Ionicons name="checkmark-circle" size={24} color={colors.primary} />
              <Text style={s.sentTitle} accessibilityRole="header">{t('evOrgSentTitle', lang)}</Text>
            </View>
            <Text style={s.body}>{t('evOrgSentBody', lang)}</Text>
            <Steps lang={lang} />
            {soon && <Text style={s.soon}>{t('evOrgSentSoon', lang)}</Text>}
          </View>
          {kind === 'edit' && <View style={s.grey}><Text style={s.greyText}>{t('evOrgEditInReview', lang)}</Text></View>}
          {!!errText && <Text style={s.err} accessibilityRole="alert">{errText}</Text>}
          <View style={s.links}>
            <TouchableOpacity onPress={onEdit} disabled={busy} style={s.link} activeOpacity={press.small} accessibilityRole="button">
              <Ionicons name="create-outline" size={18} color={colors.primaryDark} />
              <Text style={s.linkText}>{t('uiEdit', lang)}</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={onCancel} disabled={busy} style={s.link} activeOpacity={press.small} accessibilityRole="button">
              <Ionicons name="close-circle-outline" size={18} color={colors.dangerInk} />
              <Text style={[s.linkText, { color: colors.dangerInk }]}>{t('evOrgCancelEvent', lang)}</Text>
            </TouchableOpacity>
          </View>
        </ScrollView>
        <View style={[s.bar, { paddingBottom: Math.max(insets.bottom, 12) + 4 }]}>
          <Button title={t('evOrgBackToMine', lang)} onPress={onBack} fullWidth wrap size="lg" />
          {!!onAddAnother && <Button title={t('evOrgAddAnother', lang)} variant="secondary" onPress={onAddAnother} fullWidth wrap style={{ marginTop: 8 }} />}
        </View>
        <IconButton icon="close" variant="frosted" iconSize={22} onPress={onBack} accessibilityLabel={t('uiClose', lang)} style={[s.close, { top: insets.top + 8 }]} />
      </PageCanvas>
    </View>
  )
}

const s = StyleSheet.create({
  content:   { paddingHorizontal: 16, paddingBottom: 24, gap: 12 },
  close:     { position: 'absolute', left: 12, width: 44, height: 44, borderRadius: 22 },
  pill:      { alignSelf: 'flex-start', minHeight: 28, paddingHorizontal: 12, borderRadius: 14, backgroundColor: colors.primaryLight, justifyContent: 'center' },
  pillText:  { ...type.meta, fontFamily: font.semibold, color: colors.primaryDark },
  card:      { backgroundColor: colors.card, borderRadius: radii.card, padding: 16, ...elevation.card },
  eventTitle:{ ...type.sectionHeading, color: colors.textPrimary },
  meta:      { ...type.small, color: colors.textSecondary, marginTop: 4 },
  sentHead:  { flexDirection: 'row', alignItems: 'center', gap: 8 },
  sentTitle: { ...type.rowTitle, color: colors.textPrimary },
  body:      { ...type.body, color: colors.textPrimary, marginTop: 8 },
  steps:     { flexDirection: 'row', marginTop: 16 },
  step:      { flex: 1, alignItems: 'center', gap: 6 },
  dotRow:    { flexDirection: 'row', alignItems: 'center', alignSelf: 'stretch' },
  dot:       { width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: colors.fieldBorder, backgroundColor: 'transparent', alignItems: 'center', justifyContent: 'center' },
  dotDone:   { backgroundColor: colors.primary, borderColor: colors.primary },
  dotNow:    { borderColor: colors.primary },
  stepText:  { ...type.meta, color: colors.textSecondary, textAlign: 'center' },
  stepTextOn:{ color: colors.textPrimary, fontFamily: font.semibold },
  line:      { flex: 1, height: 2, backgroundColor: colors.border },
  lineGap:   { flex: 1, height: 2 },
  lineDone:  { backgroundColor: colors.primary },
  soon:      { ...type.small, fontFamily: font.semibold, color: colors.primaryDark, marginTop: 12 },
  grey:      { padding: 12, borderRadius: radii.md, backgroundColor: colors.soft },
  greyText:  { ...type.small, color: colors.textSecondary },
  err:       { ...type.small, color: colors.dangerInk },
  links:     { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  link:      { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: TAP, paddingHorizontal: 12 },
  linkText:  { ...type.small, fontFamily: font.semibold, color: colors.primaryDark },
  bar:       { flexShrink: 0, backgroundColor: colors.card, paddingHorizontal: 16, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
})
