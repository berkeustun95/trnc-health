import { View, Text, StyleSheet } from 'react-native'
import { colors, type, radii } from '../../constants/theme'
import { LANGUAGES } from '../../constants/i18n'

// The languages a firm's desk speaks, one small chip each. desk_languages are full English names and can be ANY
// language ('Ukrainian'): the nine app languages show in their own script (LANGUAGES), the rest exactly as stored.
// Kept to this one component so the look (names now; flags if the designer wants them) swaps in one place.
export const deskLanguageLabel = name => LANGUAGES.find(l => l.key === name)?.label || name

export default function DeskLanguages({ languages }) {
  if (!languages?.length) return null
  return (
    <View style={s.row}>
      {languages.map(l => (
        <View key={l} style={s.chip}><Text style={s.text}>{deskLanguageLabel(l)}</Text></View>
      ))}
    </View>
  )
}

const s = StyleSheet.create({
  row:  { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: radii.pill, backgroundColor: colors.soft },
  text: { ...type.small, fontFamily: 'Inter_600SemiBold', color: colors.textPrimary },
})
