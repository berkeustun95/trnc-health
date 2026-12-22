import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import { Animated, Easing } from 'react-native'
import useReduceMotion from '../../utils/useReduceMotion'

// A short bounce when `trigger` changes to a new truthy value: a follow, a pin, a send. Never on the
// first render, never on a change to a falsy value (unfollow, unpin), never with reduce motion on.
// Haptics stay with the caller: they are not motion, so reduce motion does not silence them.
const UP_MS = 90
const PEAK = 1.18
const BACK = { bounciness: 10, speed: 16 }

// ref.bounce() starts it from the tap handler itself: Oli's send re-renders the whole chat in the same tap,
// and an effect would only start the bounce after that render (~0.27 s late on the test phone).
const Pulse = forwardRef(function Pulse({ trigger, style, children }, ref) {
  const scale = useRef(new Animated.Value(1)).current
  const reduce = useReduceMotion()
  const first = useRef(true)
  const bounce = () => {
    if (reduce) return
    scale.stopAnimation()
    scale.setValue(1)
    Animated.sequence([
      Animated.timing(scale, { toValue: PEAK, duration: UP_MS, easing: Easing.out(Easing.quad), useNativeDriver: true }),
      Animated.spring(scale, { toValue: 1, ...BACK, useNativeDriver: true }),
    ]).start()
  }
  useImperativeHandle(ref, () => ({ bounce }))
  useEffect(() => {
    if (first.current) { first.current = false; return }
    if (trigger) bounce()
  }, [trigger])
  useEffect(() => () => scale.stopAnimation(), [scale])
  return <Animated.View style={[style, { transform: [{ scale }] }]}>{children}</Animated.View>
})

export default Pulse
