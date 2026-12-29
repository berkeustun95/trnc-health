import { TouchableOpacity, Text, View, ActivityIndicator, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { colors, type, radii, press, space, TAP } from '../../constants/theme'
import { haptic } from './haptics'

// primary · secondary · text · danger · inverse / onDark / onDarkText (on the teal Oli ground). Min 44pt tall whatever the label size, so a short
// label can never shrink the target. Primary and danger give a light haptic on press.
//
// `disabledHint` is shown under a disabled button: a greyed-out control with no reason
// is the 1.18:1 dead end the audit found on Profil and the wizard.
const VARIANTS = {
  primary:   { bg: colors.primary,  fg: colors.onPrimary, border: null },
  secondary: { bg: colors.card,     fg: colors.primaryDark, border: colors.border },
  // On the page ground, where secondary's #E8EDF2 edge vanishes (1.1:1): primary edge 4.3:1+.
  outline:   { bg: colors.card,     fg: colors.primaryDark, border: colors.primary },
  text:      { bg: 'transparent',   fg: colors.primaryDark, border: null },
  danger:    { bg: colors.dangerInk, fg: colors.onPrimary, border: null },
  // On the teal Oli ground (welcome, auth): primaryDark on white 7.58:1; white on #084B4A 9.93:1.
  inverse:   { bg: colors.card,     fg: colors.primaryDark, border: null },
  onDark:    { bg: 'transparent',   fg: colors.onPrimary,  border: 'rgba(255,255,255,0.7)' },
  onDarkText:{ bg: 'transparent',   fg: colors.onPrimary,  border: null },
}

export default function Button({
  title, onPress, variant = 'primary', icon, loading = false, loadingTitle, disabled = false,
  disabledHint, fullWidth = false, accessibilityLabel, selected, style,
  size,   // 'lg' = the 52pt pill used on the photo-led Welcome / onboarding
  wrap = false,   // opt-in: the label may take two centred lines instead of truncating
  maxScale,       // opt-in: cap on the label's text scaling, for a button that must stay in a small space
}) {
  const v = VARIANTS[variant] || VARIANTS.primary
  const off = disabled || loading
  const handlePress = () => {
    if (variant === 'primary' || variant === 'danger') haptic()
    onPress?.()
  }
  return (
    <View style={[fullWidth && s.full, style]}>
      <TouchableOpacity
        onPress={handlePress}
        disabled={off}
        activeOpacity={press.small}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel || title}
        accessibilityState={selected === undefined ? { disabled: off, busy: loading } : { disabled: off, busy: loading, selected }}
        style={[
          s.btn,
          (variant === 'text' || variant === 'onDarkText') && s.textBtn,
          size === 'lg' && s.lg,
          wrap && s.wrapBtn,
          { backgroundColor: v.bg },
          v.border && { borderWidth: 1, borderColor: v.border },
          off && s.off,
        ]}
      >
        {loading
          ? (
            <>
              <ActivityIndicator size="small" color={v.fg} />
              {!!loadingTitle && <Text style={[s.label, { color: v.fg }]} numberOfLines={1}>{loadingTitle}</Text>}
            </>
          )
          : (
            <>
              {!!icon && <Ionicons name={icon} size={18} color={v.fg} />}
              <Text style={[s.label, wrap && s.wrapLabel, { color: v.fg }]} numberOfLines={wrap ? 2 : 1} maxFontSizeMultiplier={maxScale}>{title}</Text>
            </>
          )}
      </TouchableOpacity>
      {disabled && !!disabledHint && <Text style={s.hint}>{disabledHint}</Text>}
    </View>
  )
}

const s = StyleSheet.create({
  full:    { alignSelf: 'stretch' },
  btn:     { minHeight: TAP + 4, borderRadius: radii.md, paddingHorizontal: 18,
             flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  textBtn: { minHeight: TAP, paddingHorizontal: 8 },
  lg:      { minHeight: 52, borderRadius: radii.pill, paddingHorizontal: 24 },
  // Opacity on the real colours, never a lighter text colour: the label keeps its contrast
  // ratio relative to its own fill.
  off:     { opacity: 0.45 },
  label:   { ...type.rowTitle },
  wrapBtn: { paddingVertical: space[8] },
  wrapLabel: { flexShrink: 1, textAlign: 'center' },
  hint:    { ...type.meta, color: colors.textSecondaryOnPage, marginTop: 6, textAlign: 'center' },
})
