// "Kaynak: {name}" lines on an event (events round 2, Part 2): one per official source, tapping opens the original page.
// Module-level (it sits inside the detail's render-prop list).
import { View, Text, TouchableOpacity, Linking, StyleSheet } from 'react-native'
import { Feather } from '@expo/vector-icons'
import { colors } from '../../constants/theme'
import { t } from '../../constants/i18n'
import { sourceDisplayName, sourceUrl } from '../../utils/eventFind'

export default function EventSourceLines({ sources, lang, style }) {
  const rows = (sources || []).map(x => ({ name: sourceDisplayName(x.source, lang), url: sourceUrl(x) })).filter(x => x.name && x.url)
  if (!rows.length) return null
  return (
    <View style={[s.wrap, style]}>
      {rows.map(r => (
        <TouchableOpacity key={r.url} style={s.row} onPress={() => Linking.openURL(r.url).catch(() => {})} activeOpacity={0.75}
          accessibilityRole="link" accessibilityLabel={t('evSourceLine', lang).replace('{name}', r.name)}>
          <Text style={s.text}>{t('evSourceLine', lang).replace('{name}', r.name)}</Text>
          <Feather name="external-link" size={14} color={colors.primary} />
        </TouchableOpacity>
      ))}
    </View>
  )
}

const s = StyleSheet.create({
  wrap: { marginTop: 16, gap: 2 },
  row:  { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44 },
  text: { flexShrink: 1, fontSize: 14, lineHeight: 20, fontFamily: 'Inter_600SemiBold', color: colors.primary, textDecorationLine: 'underline' },
})
