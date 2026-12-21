// Small shared pieces of the organiser review screens (slice 4): the notice after a decision, and the red bar of a decision that is stuck or unsure.
import { useEffect, useRef } from 'react'
import { View, Text, TouchableOpacity, Animated, StyleSheet } from 'react-native'
import { colors, type, font, press, TAP } from '../../constants/theme'
import Button from '../ui/Button'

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

// The red line of a failed decision, and when it is stuck or unsure a real "Try again" and a small "Close anyway" (reopening recovers).
export function StuckBar({ error, stuck, busy, onTryAgain, onCloseAnyway }) {
  if (!error) return null
  return (
    <View style={s.bar}>
      <Text style={s.error} accessibilityRole="alert">{error}</Text>
      {stuck && <Button title="Try again" variant="secondary" onPress={onTryAgain} loading={busy} />}
      {stuck && !!onCloseAnyway && (
        <TouchableOpacity style={s.close} onPress={onCloseAnyway} disabled={busy} activeOpacity={press.small} accessibilityRole="button">
          <Text style={s.closeText}>Close anyway</Text>
        </TouchableOpacity>
      )}
    </View>
  )
}

const s = StyleSheet.create({
  wrap:        { marginTop: 10 },
  text:        { ...type.small, fontFamily: font.semibold, color: colors.successInk },
  sticky:      { color: colors.dangerInk },
  dismiss:     { minHeight: TAP, justifyContent: 'center', alignSelf: 'flex-start' },
  dismissText: { ...type.small, fontFamily: font.semibold, color: colors.primaryDark },
  bar:         { gap: 8, marginBottom: 8 },
  error:       { ...type.small, color: colors.dangerInk },
  close:       { minHeight: TAP, justifyContent: 'center', alignSelf: 'center' },
  closeText:   { ...type.small, fontFamily: font.semibold, color: colors.textSecondary },
})
