import { View, Text, ScrollView, TouchableOpacity, StyleSheet } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { PageCanvas, IconButton } from '../ui'
import { colors, type, radii, font, elevation, press } from '../../constants/theme'
import { t } from '../../constants/i18n'

// Events organiser slice 2: the poster rules (plan 3.13). A one-line reminder with a "Kuralları gör" link, and the page it opens.

const RULE_KEYS = ['evOrgRule1', 'evOrgRule2', 'evOrgRule3', 'evOrgRule4', 'evOrgRule5']

// `onDark`: white text for the dark crop screen; otherwise the muted text of the photos sheet.
export function PosterRulesLine({ lang, onOpen, onDark = false }) {
  return (
    <View style={s.line}>
      <Text style={[s.lineText, onDark && s.lineTextDark]}>{t('evOrgRulesLine', lang)}</Text>
      <TouchableOpacity onPress={onOpen} style={s.link} activeOpacity={press.small} accessibilityRole="link" accessibilityLabel={t('evOrgRulesLink', lang)}>
        <Text style={[s.linkText, onDark && s.linkTextDark]}>{t('evOrgRulesLink', lang)}</Text>
      </TouchableOpacity>
    </View>
  )
}

// A full-page layer over the form: page ground, a white card, the page scrolls as one. The form's back chain closes it.
export default function PosterRulesPage({ lang, onBack }) {
  const insets = useSafeAreaInsets()
  return (
    <PageCanvas style={s.layer}>
      <View style={[s.head, { paddingTop: insets.top + 8 }]}>
        <IconButton icon="chevron-back" iconSize={24} variant="frosted" onPress={onBack} accessibilityLabel={t('back', lang)} style={s.round} />
        <Text style={s.title} numberOfLines={2} accessibilityRole="header">{t('evOrgRulesTitle', lang)}</Text>
      </View>
      <ScrollView contentContainerStyle={[s.body, { paddingBottom: Math.max(insets.bottom, 12) + 24 }]} showsVerticalScrollIndicator={false}>
        <View style={s.card}>
          {RULE_KEYS.map((k, i) => (
            <View key={k} style={[s.rule, i < RULE_KEYS.length - 1 && s.ruleDivider]}>
              <View style={s.well}><Ionicons name={i === RULE_KEYS.length - 1 ? 'information-circle-outline' : 'close-circle-outline'} size={20} color={colors.primaryDark} /></View>
              <Text style={s.ruleText}>{t(k, lang)}</Text>
            </View>
          ))}
        </View>
      </ScrollView>
    </PageCanvas>
  )
}

const s = StyleSheet.create({
  layer:       { ...StyleSheet.absoluteFillObject, zIndex: 30, elevation: 30 },
  head:        { flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12, paddingBottom: 8 },
  round:       { width: 44, height: 44, borderRadius: 22 },
  title:       { flex: 1, ...type.sectionHeading, color: colors.textPrimary },
  body:        { paddingHorizontal: 16, paddingTop: 8 },
  card:        { backgroundColor: colors.card, borderRadius: radii.card, paddingHorizontal: 14, ...elevation.card },
  rule:        { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 14 },
  ruleDivider: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  well:        { width: 40, height: 40, borderRadius: radii.md, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center' },
  ruleText:    { flex: 1, minWidth: 0, ...type.body, color: colors.textPrimary },

  line:        { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 6 },
  lineText:    { ...type.small, color: colors.textSecondary, flexShrink: 1 },
  lineTextDark: { color: 'rgba(255,255,255,0.86)' },
  link:        { minHeight: 36, justifyContent: 'center' },
  linkText:    { ...type.small, fontFamily: font.semibold, color: colors.primaryDark, textDecorationLine: 'underline' },
  linkTextDark: { color: '#FFFFFF' },
})
