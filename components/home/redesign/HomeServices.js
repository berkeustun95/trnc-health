import { View, TouchableOpacity, StyleSheet } from 'react-native'
import Text, { HOME_TEXT_CAP, useLargeText } from '../../ui/ScaledText'
import { Ionicons } from '@expo/vector-icons'
import { colors, type, scale, radii, elevation, press, TAP } from '../../../constants/theme'
import { headingFace } from '../../../utils/headingFace'
import { t } from '../../../constants/i18n'
import { IconButton } from '../../ui'

// Home's service section, top to bottom: CustomiseCard (once) · ServicesHeader · FavouritePanel ·
// AllServicesButton. All module level: HomeScreen re-renders constantly and a component defined
// inside it would remount on every render.

// One-time nudge to the Düzenle sheet. The body opens the sheet; the × only dismisses.
export function CustomiseCard({ lang, onOpen, onDismiss }) {
  const large = useLargeText()
  return (
    <View style={[s.card, elevation.card]}>
      <TouchableOpacity style={s.cardBody} onPress={onOpen} activeOpacity={press.card}
        accessibilityRole="button" accessibilityLabel={`${t('homeCustomiseTitle', lang)}. ${t('homeCustomiseBody', lang)}`}>
        <View style={s.cardIcon}><Ionicons name="options-outline" size={20} color={colors.primaryDark} /></View>
        <View style={s.cardText}>
          <Text style={s.cardTitle} numberOfLines={large ? undefined : 2} maxFontSizeMultiplier={HOME_TEXT_CAP}>{t('homeCustomiseTitle', lang)}</Text>
          <Text style={s.cardLine} numberOfLines={large ? undefined : 3} maxFontSizeMultiplier={HOME_TEXT_CAP}>{t('homeCustomiseBody', lang)}</Text>
        </View>
      </TouchableOpacity>
      <IconButton icon="close" onPress={onDismiss} accessibilityLabel={t('homeCustomiseDismiss', lang)}
        color={colors.textSecondary} style={s.cardClose} />
    </View>
  )
}

// Not SectionHeader: that takes one action, this row has two links. Same row spacing and type.
// With large text the links drop under the title when the three do not fit side by side.
export function ServicesHeader({ lang, onEdit, onSeeAll }) {
  const large = useLargeText()
  return (
    <View style={[s.head, large && s.headLarge]}>
      <View style={large ? s.headTitleWrapLarge : s.headTitleWrap}>
        <View style={s.dot} />
        <Text style={[s.headTitle, headingFace(lang)]} numberOfLines={large ? undefined : 1} maxFontSizeMultiplier={HOME_TEXT_CAP} accessibilityRole="header">{t('homeServicesTitle', lang)}</Text>
      </View>
      <View style={s.links}>
        <TouchableOpacity onPress={onEdit} activeOpacity={press.small} style={s.link}
          hitSlop={{ top: 14, bottom: 14, left: 8, right: 8 }} accessibilityRole="button"
          accessibilityLabel={`${t('favEdit', lang)}, ${t('homeServicesTitle', lang)}`}>
          <Text style={s.linkText} numberOfLines={1} maxFontSizeMultiplier={HOME_TEXT_CAP}>{t('favEdit', lang)}</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={onSeeAll} activeOpacity={press.small} style={s.link}
          hitSlop={{ top: 14, bottom: 14, left: 8, right: 8 }} accessibilityRole="button"
          accessibilityLabel={t('hrAllServices', lang)}>
          <Text style={s.linkText} numberOfLines={1} maxFontSizeMultiplier={HOME_TEXT_CAP}>{t('homeServicesSeeAll', lang)}</Text>
          <Ionicons name="chevron-forward" size={14} color={colors.primaryDark}
            accessible={false} importantForAccessibility="no" />
        </TouchableOpacity>
      </View>
    </View>
  )
}

// Not components/ui Button: it has no outline variant.
// Outline pill. backgroundColor is explicit: Android draws borderRadius + borderWidth opaque otherwise.
export function AllServicesButton({ lang, count, onPress }) {
  const large = useLargeText()
  const label = t('homeServicesAllButton', lang).replace('{n}', String(count))
  return (
    <TouchableOpacity style={[s.pill, large && s.pillLarge]} onPress={onPress} activeOpacity={press.small}
      accessibilityRole="button" accessibilityLabel={label}>
      <Text style={s.pillText} numberOfLines={large ? undefined : 1} maxFontSizeMultiplier={HOME_TEXT_CAP}>{label}</Text>
    </TouchableOpacity>
  )
}

const s = StyleSheet.create({
  card:      { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.card, borderRadius: radii.card,
               marginTop: 16, paddingLeft: 14, paddingRight: 2, minHeight: 72 },
  cardBody:  { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, minHeight: TAP },
  cardIcon:  { width: 40, height: 40, borderRadius: 20, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center' },
  cardText:  { flex: 1, flexShrink: 1 },
  cardTitle: { ...scale.name, color: colors.textPrimary },
  cardLine:  { ...scale.meta, color: colors.textSecondary, marginTop: 2 },
  cardClose: { alignSelf: 'center' },

  head:      { flexDirection: 'row', alignItems: 'center', marginTop: 24, marginBottom: 12, gap: 16 },
  headLarge: { flexWrap: 'wrap', rowGap: 8 },
  headTitleWrap: { flex: 1, flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: 8 },
  // No `flex`: it gives the title a zero basis, so the row never wraps and the word breaks ("Hizmetl/er", 320 wide).
  headTitleWrapLarge: { flexGrow: 1, flexShrink: 1, maxWidth: '100%', flexDirection: 'row', alignItems: 'center', gap: 8 },
  dot:       { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.primary },
  headTitle: { ...scale.heading, color: colors.textPrimary, flexShrink: 1 },
  links:     { flexDirection: 'row', alignItems: 'center', flexShrink: 0, gap: 16 },
  link:      { flexDirection: 'row', alignItems: 'center', flexShrink: 0, gap: 2 },
  linkText:  { ...type.small, fontFamily: 'Inter_600SemiBold', color: colors.primaryDark },

  pill:      { height: 48, marginTop: 12, borderRadius: radii.pill, borderWidth: 1.5, borderColor: colors.primary,
               backgroundColor: 'transparent', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 20 },
  pillLarge: { height: 'auto', minHeight: 48, paddingVertical: 8 },
  pillText:  { ...scale.name, textAlign: 'center', color: colors.primaryDark, fontVariant: ['tabular-nums'] },
})
