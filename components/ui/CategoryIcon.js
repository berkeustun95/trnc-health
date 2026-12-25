import { View, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import ModuleIcon from './ModuleIcon'
import { category as CATEGORY, colors, radii } from '../../constants/theme'

// A tinted icon well in a module's category colour — the app-wide identity for health,
// explore, homeLife and city. `brand` ({ bg, ink }) overrides the category: a partner's
// own colours always win (partner rule, redesign plan §5). `mod` draws that module's own icon instead of a named Ionicon.
export default function CategoryIcon({ icon, mod, category, brand, size = 52, iconSize, style }) {
  const tone = brand || CATEGORY[category] || { bg: colors.soft, ink: colors.textPrimary }
  const px = iconSize ?? Math.round(size * 0.46)
  return (
    <View
      style={[s.well, { width: size, height: size, borderRadius: size >= 48 ? radii.tile : radii.sm,
        backgroundColor: tone.bg }, style]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {mod ? <ModuleIcon mod={mod} size={px} color={tone.ink} /> : <Ionicons name={icon} size={px} color={tone.ink} />}
    </View>
  )
}

const s = StyleSheet.create({
  well: { justifyContent: 'center', alignItems: 'center' },
})
