import { useEffect, useRef } from 'react'
import { View, Text, Image, Animated, Easing, StyleSheet } from 'react-native'
import Card from './ui/Card'
import useReduceMotion from '../utils/useReduceMotion'
import { t } from '../constants/i18n'
import { colors, type, font, space } from '../constants/theme'

const OLI = require('../assets/oli-header.png')
const TURN_MS = 24000

// PLACEHOLDER wheel: Rahmi's transparent PNG/SVG replaces the circle and its label (an Image inside the same
// Animated.View). Never draw or copy Crunchy's own wheel here.
function Wheel({ size }) {
  const still = useReduceMotion()
  const turn = useRef(new Animated.Value(0)).current
  useEffect(() => {
    if (still) { turn.setValue(0); return }
    const loop = Animated.loop(Animated.timing(turn, { toValue: 1, duration: TURN_MS, easing: Easing.linear, useNativeDriver: true, isInteraction: false }))
    loop.start()
    return () => loop.stop()
  }, [still, turn])
  const rotate = turn.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] })
  return (
    <Animated.View style={[s.wheel, { width: size, height: size, borderRadius: size / 2, transform: [{ rotate }] }]}>
      <Text style={s.wheelText} allowFontScaling={false}>{'PLACEHOLDER –\nCrunchy wheel'}</Text>
    </Animated.View>
  )
}

// oli-header.png is a square with wide margins: scaled up and cropped to the figure, so the raised hand meets the wheel.
function Art({ compact }) {
  const k = compact ? 0.86 : 1
  return (
    <View style={s.art} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <View style={{ width: 60 * k, height: 84 * k, overflow: 'hidden' }}>
        <Image source={OLI} style={{ position: 'absolute', width: 96 * k, height: 96 * k, left: -25 * k, top: -6 * k }} />
      </View>
      <View style={{ marginLeft: -6 * k }}>
        <Wheel size={72} />
      </View>
    </View>
  )
}

// The gift wheel card. compact = Home (title only); the partner page adds the subtitle.
export default function CrunchyWheelCard({ lang, onPress, compact = false, style }) {
  const title = t('wheelCardTitle', lang)
  const sub = compact ? null : t('wheelCardSub', lang)
  return (
    <Card onPress={onPress} padding={space[12]} style={style} accessibilityLabel={[title, sub].filter(Boolean).join('. ')}>
      <View style={s.row}>
        <Art compact={compact} />
        <View style={s.text}>
          <Text style={s.title}>{title}</Text>
          {!!sub && <Text style={s.sub}>{sub}</Text>}
        </View>
      </View>
    </Card>
  )
}

const s = StyleSheet.create({
  row:       { flexDirection: 'row', alignItems: 'center', gap: space[12] },
  art:       { flexDirection: 'row', alignItems: 'center' },
  wheel:     { backgroundColor: colors.border, alignItems: 'center', justifyContent: 'center', padding: 4 },
  wheelText: { fontFamily: font.bold, fontSize: 7, lineHeight: 10, color: colors.textSecondary, textAlign: 'center' },
  text:      { flex: 1, gap: 4 },
  title:     { ...type.sheetTitle, color: colors.textPrimary },
  sub:       { ...type.small, color: colors.textSecondary },
})
