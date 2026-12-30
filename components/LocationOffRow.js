import { View, Text, StyleSheet, useWindowDimensions } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { Button } from './ui'
import { CARD_BG } from './ui/ModuleScreen'
import { colors, type, radii, elevation } from '../constants/theme'
import { t } from '../constants/i18n'

// Location not allowed (redesign): one quiet row on the screens that use it, no nagging.
// canAsk → "Konumumu kullan" (the explanation, then the OS pop-up); the OS will no longer ask →
// "Ayarları aç". App.js owns the action (enableLocation) and re-reads on return from Settings.
// `flat`: a row inside a panel that already has its own white ground (Nöbetçi).
// The button drops to its own line when the text would get less than MIN_TEXT: side by side, the Russian
// button (or large phone text) squeezed the text to one letter per line and pushed the pharmacies off screen.
const MIN_TEXT = 120

export default function LocationOffRow({ lang, canAsk, onEnable, style, flat = false }) {
  const { fontScale } = useWindowDimensions()
  return (
    <View style={[s.row, !flat && s.card, style]}>
      <Ionicons name="location-outline" size={18} color={colors.textSecondary} />
      <Text style={[s.text, { minWidth: MIN_TEXT * Math.min(fontScale, 2) }]}>{t('enableLocation', lang)}</Text>
      <Button variant="text" wrap title={t(canAsk ? 'permUseLocation' : 'openSettings', lang)} onPress={onEnable} style={s.btn} />
    </View>
  )
}

const s = StyleSheet.create({
  row:  { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, paddingLeft: 14, paddingRight: 4, minHeight: 48, flexShrink: 0 },
  card: { borderRadius: radii.md, backgroundColor: CARD_BG, ...elevation.card },
  text: { ...type.small, color: colors.textSecondary, flex: 1, paddingVertical: 8 },
  btn:  { marginLeft: 'auto', maxWidth: '100%' },
})
