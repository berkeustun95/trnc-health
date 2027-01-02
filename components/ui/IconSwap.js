import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Animated, Easing, View, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { motion } from '../../constants/theme'
import useReduceMotion from '../../utils/useReduceMotion'

// Crossfade plus scale from what was shown to what is shown now, keyed by `swapKey`. No blur.
// The outgoing node shrinks and fades as the new one grows in; with reduce motion it simply changes.
// Layout effect, so the frame with the new node at full size and no old node is never painted.
// `still`: change without animating (a change the user's own tap did not make, e.g. data loading in).
const FROM = 0.6

export function Swap({ swapKey, still = false, style, children }) {
  const reduce = useReduceMotion()
  const p = useRef(new Animated.Value(1)).current
  const last = useRef({ key: swapKey, node: children })
  const [prev, setPrev] = useState(null)
  useLayoutEffect(() => {
    if (last.current.key === swapKey) { last.current.node = children; return }
    const old = last.current.node
    last.current = { key: swapKey, node: children }
    if (reduce || still) { setPrev(null); return }
    p.stopAnimation()
    p.setValue(0)
    setPrev(old)
    Animated.timing(p, { toValue: 1, duration: motion.fast, easing: Easing.out(Easing.cubic), useNativeDriver: true })
      .start(({ finished }) => { if (finished) setPrev(null) })
  })
  useEffect(() => () => p.stopAnimation(), [p])
  const inStyle = { opacity: p, transform: [{ scale: p.interpolate({ inputRange: [0, 1], outputRange: [FROM, 1] }) }] }
  const outStyle = { opacity: p.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }),
    transform: [{ scale: p.interpolate({ inputRange: [0, 1], outputRange: [1, FROM] }) }] }
  return (
    <View style={style} pointerEvents="none">
      {prev != null && <Animated.View style={[StyleSheet.absoluteFill, s.center, outStyle]}>{prev}</Animated.View>}
      {children != null && <Animated.View style={[s.center, inStyle]}>{children}</Animated.View>}
    </View>
  )
}

export default function IconSwap({ name, size, color, still }) {
  return (
    <Swap swapKey={name} still={still} style={{ width: size, height: size }}>
      <Ionicons name={name} size={size} color={color} />
    </Swap>
  )
}

const s = StyleSheet.create({
  center: { alignItems: 'center', justifyContent: 'center' },
})
