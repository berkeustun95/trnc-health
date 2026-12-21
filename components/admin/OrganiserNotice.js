// Small shared pieces of the organiser review screens (slice 4): the notice after a decision, and the red bar of a decision that is stuck or unsure.
import { useEffect, useRef } from 'react'
import { View, Text, TouchableOpacity, Animated, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { colors, type, font, press, radii, category, TAP } from '../../constants/theme'
import Button from '../ui/Button'
import { CARD_TAGS } from '../../utils/organiserReviewText'

// notice = { message, sticky } | null. A normal message fades after 4 s; a sticky one (a push that may not have arrived, photos left behind) stays until dismissed.
export default function OrganiserNotice({ notice, onDismiss }) {
  const fade = useRef(new Animated.Value(1)).current
  const sticky = notice?.sticky === true
  useEffect(() => {
    if (!notice) return
    fade.setValue(1)
    if (sticky) return
    const out = setTimeout(() => Animated.timing(fade, { toValue: 0, duration: 300, useNativeDriver: true }).start(), 3700)
    const gone = setTimeout(() => onDismiss?.(), 4000)
    return () => { clearTimeout(out); clearTimeout(gone) }
  }, [notice, sticky])
  if (!notice) return null
  return (
    <Animated.View style={[s.wrap, { opacity: fade }]}>
      <Text style={[s.text, sticky && s.sticky]} accessibilityRole="alert">{notice.message}</Text>
      {sticky && (
        <TouchableOpacity style={s.dismiss} onPress={() => onDismiss?.()} activeOpacity={press.small} accessibilityRole="button" accessibilityLabel="Dismiss">
          <Text style={s.dismissText}>Dismiss</Text>
        </TouchableOpacity>
      )}
    </Animated.View>
  )
}

// Review tags (A1 cards and A2): the colours come from the theme tokens, one per kind. Warnings (banned, linked elsewhere, possible duplicate) are NOT these:
// an outlined pill with a warning icon, so they never read as a tag and never rely on colour alone.
const TAG_TONES = { [CARD_TAGS.new]: category.explore, [CARD_TAGS.edit]: { bg: colors.primaryLight, ink: colors.primaryDark }, [CARD_TAGS.resent]: category.homeLife }
export function ReviewTag({ text }) {
  const tone = TAG_TONES[text] ?? TAG_TONES[CARD_TAGS.edit]
  return <View style={[s.pill, { backgroundColor: tone.bg }]}><Text style={[s.pillText, { color: tone.ink }]}>{text}</Text></View>
}
export function WarnTag({ text }) {
  return (
    <View style={[s.pill, s.warnPill]}>
      <Ionicons name="warning-outline" size={13} color={colors.dangerInk} />
      <Text style={[s.pillText, { color: colors.dangerInk }]}>{text}</Text>
    </View>
  )
}
// "Starts in 20 h" / "Already started": the red pill, first in the row.
export function UrgentTag({ text }) {
  return <View style={[s.pill, { backgroundColor: colors.dangerLight }]}><Text style={[s.pillText, { color: colors.dangerInk }]}>{text}</Text></View>
}

// The red line of a failed decision, and when it is stuck or unsure a real "Try again" and a small "Close anyway" (reopening recovers). onPage: it sits directly
// on the page ground, so the text takes the OnPage tokens.
export function StuckBar({ error, stuck, busy, onTryAgain, onCloseAnyway, onPage = false }) {
  if (!error) return null
  return (
    <View style={s.bar}>
      <Text style={[s.error, onPage && s.errorOnPage]} accessibilityRole="alert">{error}</Text>
      {stuck && <Button title="Try again" variant="secondary" onPress={onTryAgain} loading={busy} />}
      {stuck && !!onCloseAnyway && (
        <TouchableOpacity style={s.close} onPress={onCloseAnyway} disabled={busy} activeOpacity={press.small} accessibilityRole="button">
          <Text style={[s.closeText, onPage && s.closeOnPage]}>Close anyway</Text>
        </TouchableOpacity>
      )}
    </View>
  )
}

const s = StyleSheet.create({
  wrap:        { marginTop: 10, flexDirection: 'row', alignItems: 'center', gap: 12 },
  text:        { flex: 1, ...type.small, fontFamily: font.semibold, color: colors.successInk },
  sticky:      { color: colors.dangerInkOnPage },
  dismiss:     { minHeight: TAP, justifyContent: 'center', flexShrink: 0 },
  dismissText: { ...type.small, fontFamily: font.semibold, color: colors.primaryDark },
  bar:         { gap: 8, marginBottom: 8 },
  error:       { ...type.small, color: colors.dangerInk },
  errorOnPage: { color: colors.dangerInkOnPage },
  closeOnPage: { color: colors.textSecondaryOnPage },
  pill:        { minHeight: 24, flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 9, borderRadius: radii.md },
  pillText:    { ...type.meta, fontFamily: font.bold },
  warnPill:    { borderWidth: 1.5, borderColor: colors.dangerInk, backgroundColor: 'transparent' },
  close:       { minHeight: TAP, justifyContent: 'center', alignSelf: 'center' },
  closeText:   { ...type.small, fontFamily: font.semibold, color: colors.textSecondary },
})
