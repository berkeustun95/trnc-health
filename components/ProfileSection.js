// One Profil section. `drop` (customer accounts only) turns it into a drop-down, closed when the app opens: { titleStyle, who }.
// `always` keeps it open, for a section too short to hide. Without `drop` it is the always-open section the other roles have. The caller owns the data and stays mounted while
// closed, so a closed row can show its summary; `summary` is null while loading and after a failed read, never a guess.
import { useState } from 'react'
import { View, Text, TouchableOpacity, StyleSheet, LayoutAnimation, Platform, UIManager } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { colors, scale, press, TAP, withAlpha, ellipsizeSlack } from '../constants/theme'
import useReduceMotion, { reduceMotionOn } from '../utils/useReduceMotion'

// The longest single word (Russian "Заблокированные") must not break in two on a 320pt phone.
const TITLE_MAX_GROWTH = 1.6

// Which drop-downs are open, kept for one account (`who`) until the app is closed: opening a plan or a listing unmounts Profil,
// and coming back must find it as it was left. Another account starts with everything closed.
let openWho = null
const openIds = new Set()
export function useSectionOpen(who, id) {
  const [local, setLocal] = useState(false)
  const [, redraw] = useState(0)
  if (!who) return [local, setLocal]
  return [who === openWho && openIds.has(id), next => {
    if (who !== openWho) { openIds.clear(); openWho = who }
    next ? openIds.add(id) : openIds.delete(id)
    redraw(n => n + 1)
  }]
}

export function animateSection() {
  if (reduceMotionOn()) return
  if (Platform.OS === 'android') UIManager.setLayoutAnimationEnabledExperimental?.(true)
  LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut)
}

export function DropRow({ title, titleStyle, summary, open, onPress }) {
  useReduceMotion()   // starts the shared listener that animateSection reads
  const text = summary == null || summary === '' ? null : String(summary)
  return (
    <TouchableOpacity style={s.row} onPress={onPress} activeOpacity={press.small}
      accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={text ? `${title}, ${text}` : title}>
      <View style={s.words}>
        <Text style={[titleStyle, s.title]} maxFontSizeMultiplier={TITLE_MAX_GROWTH}>{title}</Text>
        {text != null && <Text style={s.summary} numberOfLines={1} maxFontSizeMultiplier={TITLE_MAX_GROWTH}>{text}</Text>}
      </View>
      <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={18} color={colors.textSecondaryOnPage} />
    </TouchableOpacity>
  )
}

export default function ProfileSection({ id, drop, always = false, title, summary, sectionStyle, titleStyle, children }) {
  const [open, setOpen] = useSectionOpen(drop?.who, id)
  if (!drop) return <View style={sectionStyle}><Text style={titleStyle}>{title}</Text>{children}</View>
  if (always) {
    return (
      <View>
        <View style={s.row}>
          <Text style={[drop.titleStyle, s.title]} accessibilityRole="header" maxFontSizeMultiplier={TITLE_MAX_GROWTH}>{title}</Text>
        </View>
        <View style={s.body}>{children}</View>
      </View>
    )
  }
  return (
    <View>
      <DropRow title={title} titleStyle={drop.titleStyle} summary={summary} open={open}
        onPress={() => { animateSection(); setOpen(!open) }} />
      {open && <View style={s.body}>{children}</View>}
    </View>
  )
}

const HAIRLINE = withAlpha(colors.textPrimary, 0.16)

// Closes the group under the last row.
export const DropEnd = () => <View style={s.end} />

const s = StyleSheet.create({
  row:     { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: TAP + 8, paddingVertical: 12,
             borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: HAIRLINE },
  // The summary sits at the right; when both do not fit (long language, large text, narrow phone) it wraps under the title.
  words:   { flex: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 12, rowGap: 2 },
  title:   { maxWidth: '100%', marginRight: 0 },
  summary: { ...ellipsizeSlack, ...scale.small, color: colors.textSecondaryOnPage, maxWidth: '100%' },
  body:    { paddingTop: 4, paddingBottom: 16 },
  end:     { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: HAIRLINE },
})
