// The countdown ring: two half circles, each turned behind a half-width clip, on one native-driven timing.
import { useEffect, useMemo, useRef } from 'react'
import { View, Text, Animated, Easing, StyleSheet } from 'react-native'
import { colors, type } from '../../../constants/theme'
import { tCount, localDigits } from '../../../constants/i18n'
import useReduceMotion from '../../../utils/useReduceMotion'

const SIZE = 64
const HALF = SIZE / 2
const STROKE = 5

function Half({ side, turn, color }) {
  const right = side === 'right'
  return (
    <View style={[s.clip, { left: right ? HALF : 0 }]}>
      <Animated.View style={[s.rotor, { left: right ? -HALF : 0, transform: [{ rotate: turn }] }]}>
        <View style={[s.clip, { left: right ? 0 : HALF }]}>
          <View style={[s.ring, { left: right ? 0 : -HALF, borderColor: color }]} />
        </View>
      </Animated.View>
    </View>
  )
}

export default function TimerRing({ running, deadline, total, left, lang }) {
  const reduce = useReduceMotion()
  const part = useRef(new Animated.Value(Math.min(1, left / total))).current
  useEffect(() => {
    if (!running || reduce) return
    const ms = Math.max(0, deadline - Date.now())
    part.setValue(Math.min(1, ms / (total * 1000)))
    const run = Animated.timing(part, { toValue: 0, duration: ms, easing: Easing.linear, useNativeDriver: true })
    run.start()
    return () => run.stop()
  }, [running, reduce, deadline, total])
  useEffect(() => { if (reduce) part.setValue(Math.min(1, left / total)) }, [reduce, left, total])

  const color = left <= 5 ? colors.dangerInk : colors.primary
  const [first, second] = useMemo(() => [
    part.interpolate({ inputRange: [0, 0.5, 1], outputRange: ['0deg', '180deg', '180deg'] }),
    part.interpolate({ inputRange: [0, 0.5, 1], outputRange: ['0deg', '0deg', '180deg'] }),
  ], [part])
  return (
    <View style={s.box} accessible accessibilityLabel={tCount('checkinQSecondsLeft', left, lang)}>
      <View style={StyleSheet.absoluteFill} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <View style={[s.ring, { left: 0, borderColor: colors.border }]} />
        <Half side="right" turn={first} color={color} />
        <Half side="left" turn={second} color={color} />
        <View style={s.middle}>
          <Text style={[s.number, { color: left <= 5 ? colors.dangerInk : colors.textPrimary }]} maxFontSizeMultiplier={1.3}>
            {localDigits(left, lang)}
          </Text>
        </View>
      </View>
    </View>
  )
}

const s = StyleSheet.create({
  box:    { width: SIZE, height: SIZE },
  clip:   { position: 'absolute', top: 0, width: HALF, height: SIZE, overflow: 'hidden' },
  rotor:  { position: 'absolute', top: 0, width: SIZE, height: SIZE },
  ring:   { position: 'absolute', top: 0, width: SIZE, height: SIZE, borderRadius: HALF, borderWidth: STROKE, backgroundColor: 'transparent' },
  middle: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  number: { ...type.sheetTitle, fontVariant: ['tabular-nums'] },
})
