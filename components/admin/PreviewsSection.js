import { useState } from 'react'
import { View, Text, TouchableOpacity, ScrollView, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { colors, radii, elevation, press } from '../../constants/theme'

// The one home of the preview and developer shortcuts, last in the admin More tab: closed until tapped, and closed again on
// every visit (More unmounts) and when another tool is picked (keyed by tool). Open, it takes at most half of More and scrolls inside, so the tool above stays usable.
// hidden: the keyboard is up, and a form in the tool above needs the room; the open state is kept.
export default function PreviewsSection({ hidden = false, children }) {
  const [open, setOpen] = useState(false)
  if (hidden) return null
  return (
    <View style={s.card}>
      <TouchableOpacity style={s.head} onPress={() => setOpen(o => !o)} activeOpacity={press.card} accessibilityRole="button"
        accessibilityLabel="Previews & developer" accessibilityState={{ expanded: open }}>
        <Ionicons name="construct-outline" size={18} color={colors.textSecondary} />
        <Text style={s.title}>Previews & developer</Text>
        <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={18} color={colors.textSecondary} />
      </TouchableOpacity>
      {open && <ScrollView style={s.body} contentContainerStyle={s.content}>{children}</ScrollView>}
    </View>
  )
}

const s = StyleSheet.create({
  card:    { flexShrink: 0, maxHeight: '50%', marginTop: 8, backgroundColor: colors.card, borderRadius: radii.tile, ...elevation.card },
  head:    { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, paddingHorizontal: 14, paddingVertical: 8, flexShrink: 0 },
  title:   { flex: 1, fontSize: 15, lineHeight: 20, fontFamily: 'Inter_600SemiBold', color: colors.textPrimary },
  body:    { flexGrow: 0, flexShrink: 1 },
  content: { paddingBottom: 14 },
})
