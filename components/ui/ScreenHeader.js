import { View, Text, StyleSheet } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { colors, type, scale } from '../../constants/theme'
import { headingFace } from '../../utils/headingFace'
import { t } from '../../constants/i18n'
import IconButton from './IconButton'
import SplashStatusBar from '../SplashStatusBar'
import { useOnPhoto } from './onPhoto'

// Back · left-aligned title · up to two labelled actions. No white slab with a hairline:
// the header sits on the page canvas, which is the Home direction. `inset` adds the top
// safe-area padding for screens that are not already inside a SafeAreaView.
// actions: [{ icon, onPress, accessibilityLabel, badge }]
// Inside a ModuleScreen (module photo, option B) the header goes white on the header scrim, with a
// round white 44pt back button. It also owns the STATUS BAR for its screen: light icons on a photo,
// dark on the canvas — the last-mounted StatusBar wins, so every screen states its own.
// `titleMaxScale`: opt-in cap on the title's text scaling, for a long word that would break in two.
// `adaHeading`: the title is one of ADA's own headings (never a name or partner text).
export default function ScreenHeader({ title, subtitle, onBack, lang, actions = [], inset = false, style, tone, adaHeading = false, titleMaxScale }) {
  const onPhoto = useOnPhoto()
  const light = tone === 'light' || onPhoto
  const insets = useSafeAreaInsets()
  return (
    <View style={[s.bar, inset && { paddingTop: insets.top }, style]}>
      <SplashStatusBar style={light ? 'light' : 'dark'} />
      {onBack
        ? <IconButton icon="chevron-back" iconSize={24} onPress={onBack} accessibilityLabel={t('back', lang)}
            variant={onPhoto ? 'frosted' : 'plain'} color={light && !onPhoto ? '#FFFFFF' : undefined} />
        : <View style={s.spacer} />}
      <View style={[s.titles, adaHeading && !actions.length && s.titlesWide]}>
        {!!title && <Text style={adaHeading ? [s.title, scale.heading, headingFace(lang), light && s.light] : [s.title, light && s.light]} numberOfLines={2} maxFontSizeMultiplier={titleMaxScale} accessibilityRole="header">{title}</Text>}
        {!!subtitle && <Text style={[s.subtitle, light && s.light]} numberOfLines={1}>{subtitle}</Text>}
      </View>
      {actions.slice(0, 2).map(a => onPhoto
        ? <IconButton key={a.icon} {...a} variant="frosted" />
        : <IconButton key={a.icon} {...a} color={light ? '#FFFFFF' : a.color} />)}
    </View>
  )
}

const s = StyleSheet.create({
  bar:      { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, minHeight: 56 },
  spacer:   { width: 8 },
  titles:   { flex: 1, paddingHorizontal: 4 },
  // The German duty title fits its box to the pixel: Android measured two lines and drew one.
  titlesWide: { paddingRight: 0 },
  title:    { ...type.sheetTitle, color: colors.textPrimary },
  subtitle: { ...type.meta, color: colors.textSecondaryOnPage },
  light:    { color: '#FFFFFF' },
})
