import { useEffect, useRef } from 'react'
import { Animated, Easing } from 'react-native'
import useReduceMotion from '../../utils/useReduceMotion'

// A short bounce when `trigger` changes to a new truthy value: a follow, a pin, a send. Never on the
// first render, never on a change to a falsy value (unfollow, unpin), never with reduce motion on.
// Haptics stay with the caller: they are not motion, so reduce motion does not silence them.
const UP_MS = 90
const PEAK = 1.18
const BACK = { bounciness: 10, speed: 16 }

export default function Pulse({ trigger, style, children }) {
  const scale = useRef(new Animated.Value(1)).current
  const reduce = useReduceMotion()
  const first = useRef(true)
  useEffect(() => {
    if (first.current) { first.current = false; return }
    if (!trigger || reduce) return
    scale.stopAnimation()
    scale.setValue(1)
    Animated.sequence([
      Animated.timing(scale, { toValue: PEAK, duration: UP_MS, easing: Easing.out(Easing.quad), useNativeDriver: true }),
      Animated.spring(scale, { toValue: 1, ...BACK, useNativeDriver: true }),
    ]).start()
  }, [trigger])
  useEffect(() => () => scale.stopAnimation(), [scale])
  return <Animated.View style={[style, { transform: [{ scale }] }]}>{children}</Animated.View>
}
