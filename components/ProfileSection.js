// One Profil section. `drop` (customer accounts only) turns it into a drop-down, closed on opening: { titleStyle }.
// Without `drop` it is the always-open section the other roles have. The caller owns the data and stays mounted while
// closed, so a closed row can show its summary; `summary` is null while loading and after a failed read, never a guess.
import { useState } from 'react'
import { View, Text, TouchableOpacity, StyleSheet, LayoutAnimation, Platform, UIManager } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { colors, scale, press, TAP, withAlpha } from '../constants/theme'

// The longest single word (Russian "Заблокированные") must not break in two on a 320pt phone.
const TITLE_MAX_GROWTH = 1.6

export function animateSection() {
  if (Platform.OS === 'android') UIManager.setLayoutAnimationEnabledExperimental?.(true)
  LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut)
}

export function DropRow({ title, titleStyle, summary, open, onPress }) {
  const text = summary == null || summary === '' ? null : String(summary)
  return (
    <TouchableOpacity style={s.row} onPress={onPress} activeOpacity={press.small}
      accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={text ? `${title}, ${text}` : title}>
      <View style={s.words}>
        <Text style={[titleStyle, s.title]} maxFontSizeMultiplier={TITLE_MAX_GROWTH}>{title}</Text>
        {text != null && <Text style={s.summary} numberOfLines={1}>{text}</Text>}
      </View>
      <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={18} color={colors.textSecondaryOnPage} />
    </TouchableOpacity>
  )
}

export default function ProfileSection({ drop, title, summary, sectionStyle, titleStyle, children }) {
  const [open, setOpen] = useState(false)
  if (!drop) return <View style={sectionStyle}><Text style={titleStyle}>{title}</Text>{children}</View>
  return (
    <View>
      <DropRow title={title} titleStyle={drop.titleStyle} summary={summary} open={open}
        onPress={() => { animateSection(); setOpen(v => !v) }} />
      {open && <View style={s.body}>{children}</View>}
    </View>
  )
}

const s = StyleSheet.create({
  row:     { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: TAP + 8, paddingVertical: 12,
             borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: withAlpha(colors.textPrimary, 0.16) },
  // The summary sits at the right; when both do not fit (long language, large text, narrow phone) it wraps under the title.
  words:   { flex: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 12, rowGap: 2 },
  title:   { maxWidth: '100%', marginRight: 0 },
  summary: { ...scale.small, color: colors.textSecondaryOnPage, maxWidth: '100%' },
  body:    { paddingTop: 4, paddingBottom: 20 },
})
