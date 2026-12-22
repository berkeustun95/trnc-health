import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import { Animated, Easing } from 'react-native'
import useReduceMotion from '../../utils/useReduceMotion'

// A short bounce when `trigger` changes to a new truthy value: a follow, a pin, a send. Never on the
// first render, never on a change to a falsy value (unfollow, unpin), never with reduce motion on.
// Haptics stay with the caller: they are not motion, so reduce motion does not silence them.
// One native timing drives the whole bounce. A sequence (grow, then spring back) hands over on the JS
// thread, and Oli's send re-renders the chat right then: the button sat at its peak for ~0.27 s.
const MS = 380
const SHAPE = { inputRange: [0, 0.24, 0.6, 0.82, 1], outputRange: [1, 1.18, 0.97, 1.01, 1] }

// ref.bounce() starts it from the tap handler itself: Oli's send re-renders the whole chat in the same tap,
// and an effect would only start the bounce after that render (~0.27 s late on the test phone).
const Pulse = forwardRef(function Pulse({ trigger, style, children }, ref) {
  const p = useRef(new Animated.Value(1)).current
  const scale = useRef(p.interpolate(SHAPE)).current
  const reduce = useReduceMotion()
  const first = useRef(true)
  const bounce = () => {
    if (reduce) return
    p.stopAnimation()
    p.setValue(0)
    Animated.timing(p, { toValue: 1, duration: MS, easing: Easing.linear, useNativeDriver: true }).start()
  }
  useImperativeHandle(ref, () => ({ bounce }))
  useEffect(() => {
    if (first.current) { first.current = false; return }
    if (trigger) bounce()
  }, [trigger])
  useEffect(() => () => p.stopAnimation(), [p])
  return <Animated.View style={[style, { transform: [{ scale }] }]}>{children}</Animated.View>
})

export default Pulse
