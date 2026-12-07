// "Kaynak: {name}" lines on an event (events round 2, Part 2): one per official source, tapping opens the original page.
// Module-level (it sits inside the detail's render-prop list).
import { View, Text, TouchableOpacity, Linking, StyleSheet } from 'react-native'
import { Feather } from '@expo/vector-icons'
import { colors, type } from '../../constants/theme'
import { t } from '../../constants/i18n'
import { sourceDisplayName, sourceUrl } from '../../utils/eventFind'

export default function EventSourceLines({ sources, lang, style }) {
  const rows = (sources || []).map(x => ({ name: sourceDisplayName(x.source, lang), url: sourceUrl(x) })).filter(x => x.name && x.url)
  if (!rows.length) return null
  return (
    <View style={[s.wrap, style]}>
      {rows.map((r, i) => (
        <TouchableOpacity key={`${r.url}-${i}`} style={s.row} onPress={() => Linking.openURL(r.url).catch(() => {})} activeOpacity={0.75}
          accessibilityRole="link" accessibilityLabel={t('evSourceLine', lang).replace('{name}', r.name)}>
          <Text style={s.text}>{t('evSourceLine', lang).replace('{name}', r.name)}</Text>
          <Feather name="external-link" size={14} color={colors.primaryDark} />
        </TouchableOpacity>
      ))}
    </View>
  )
}

const s = StyleSheet.create({
  wrap: { marginTop: 16, gap: 2 },
  row:  { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44 },
  text: { flexShrink: 1, ...type.body, fontFamily: 'Inter_600SemiBold', color: colors.primaryDark, textDecorationLine: 'underline' },
})
