// 2A (slice 4): the buttons an organiser event gets in Admin › Events, in the list row and in the detail modal. An organiser event is never approved,
// rejected, hidden, shown or deleted by a direct table write (the server refuses the status write and a direct delete skips the log, the reason, the
// photo erase and the organiser's push). Remove opens A4, "•••" reveals "Delete now" (A6). English only.
import { useState } from 'react'
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native'
import { colors, type, radii, font, press, TAP } from '../../constants/theme'

export default function OrganiserAdminRowActions({ item, remove, onRemove, onDeleteNow }) {
  const [more, setMore] = useState(false)
  return (
    <View style={s.wrap}>
      <View style={s.row}>
        {remove && (
          <TouchableOpacity style={s.danger} onPress={() => onRemove(item)} activeOpacity={press.small} accessibilityRole="button" accessibilityLabel={`Remove ${item.title}`}>
            <Text style={s.dangerText}>Remove</Text>
          </TouchableOpacity>
        )}
        <TouchableOpacity style={s.more} onPress={() => setMore(m => !m)} activeOpacity={press.small} accessibilityRole="button" accessibilityState={{ expanded: more }} accessibilityLabel="More">
          <Text style={s.moreText}>•••</Text>
        </TouchableOpacity>
      </View>
      {more && (
        <TouchableOpacity style={s.danger} onPress={() => { setMore(false); onDeleteNow(item) }} activeOpacity={press.small} accessibilityRole="button" accessibilityLabel={`Delete ${item.title} now`}>
          <Text style={s.dangerText}>Delete now</Text>
        </TouchableOpacity>
      )}
    </View>
  )
}

const s = StyleSheet.create({
  wrap:     { gap: 6, alignItems: 'flex-start' },
  row:      { flexDirection: 'row', gap: 6 },
  danger:   { minHeight: TAP - 8, paddingHorizontal: 14, justifyContent: 'center', borderRadius: radii.sm, backgroundColor: colors.dangerLight },
  dangerText:{ ...type.small, fontFamily: font.bold, color: colors.dangerInk },
  more:     { minHeight: TAP - 8, minWidth: TAP, paddingHorizontal: 12, justifyContent: 'center', alignItems: 'center', borderRadius: radii.sm, backgroundColor: colors.soft },
  moreText: { ...type.small, fontFamily: font.bold, color: colors.textSecondary },
})
