import { View, Text, TouchableOpacity, StyleSheet } from 'react-native'
import { colors, radii, elevation, press } from '../../constants/theme'

// The 5-second bar after a decision. It floats over the bottom of the Reports tab; the decision itself is held in utils/adminReports.js.
export default function UndoToast({ message, onUndo }) {
  return (
    <View style={s.bar} accessibilityLiveRegion="polite">
      <Text style={s.msg} numberOfLines={2}>{message}</Text>
      <TouchableOpacity style={s.btn} onPress={onUndo} activeOpacity={press.small} accessibilityRole="button" accessibilityLabel="Undo">
        <Text style={s.btnText}>Undo</Text>
      </TouchableOpacity>
    </View>
  )
}

const s = StyleSheet.create({
  bar:     { position: 'absolute', left: 0, right: 0, bottom: 12, minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 8,
             backgroundColor: colors.primaryDark, borderRadius: radii.tile, paddingLeft: 16, paddingRight: 6, ...elevation.floating },
  msg:     { flex: 1, fontSize: 15, lineHeight: 20, fontFamily: 'Inter_600SemiBold', color: colors.card },
  btn:     { minWidth: 64, minHeight: 44, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14 },
  btnText: { fontSize: 15, lineHeight: 20, fontFamily: 'Inter_700Bold', color: colors.card, textDecorationLine: 'underline' },
})
