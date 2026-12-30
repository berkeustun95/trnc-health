import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { View, Image, StyleSheet, Animated, PanResponder, Platform, useWindowDimensions } from 'react-native'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { colors, elevation, press } from '../../../constants/theme'
import { t } from '../../../constants/i18n'
import useReduceMotion from '../../../utils/useReduceMotion'
import { ROW_H as TOP_ROW_H } from './HomeTopRow'
import { TAB_BAR_H, OLI_BUBBLE_SIZE as SIZE, OLI_BUBBLE_EDGE as EDGE, OLI_BUBBLE_GAP as GAP, tabBarBottom } from '../../ui/FloatingTabBar'

// Not OliGuide's '@trnc_oli_pos': that position was saved against the old docked bar.
export const OLI_BUBBLE_POS_KEY = '@ada_oli_bubble_pos'
const TAP_SLOP = 10
const DOCK_SNAP = 24   // dropped this close to the resting place, it settles into it

const clamp = (v, min, max) => Math.min(Math.max(v, min), Math.max(min, max))

// Home's floating Oli, beside the narrowed tab bar. Right edge: anywhere from under the top row (bell, menu) down
// to its resting place (level with the bar). Left edge: stops above the bar.
// coach: null outside the tutorial; 'show' on the step that points at Oli; 'hide' on every other step.
export default function OliBubble({ lang, onPress, bubbleRef, coach = null, hidden = false }) {
  const insets = useSafeAreaInsets()
  const win = useWindowDimensions()
  const reduceMotion = useReduceMotion()
  const [size, setSize] = useState(null)
  const width = size?.width ?? win.width
  const height = size?.height ?? win.height

  const bar = tabBarBottom(insets.bottom)
  const boundsRef = useRef(null)
  boundsRef.current = {
    width,
    minX: EDGE,
    maxX: width - SIZE - EDGE,
    minY: insets.top + TOP_ROW_H + GAP,
    rightMaxY: height - bar - TAB_BAR_H / 2 - SIZE / 2,
    leftMaxY: height - bar - TAB_BAR_H - GAP - SIZE,
  }

  // The user's chosen spot; y null = the resting place. Clamped on every placement, never rewritten by one,
  // so a smaller window does not lose the choice.
  const restRef = useRef({ edge: 'right', y: null })
  const place = () => {
    const b = boundsRef.current
    const { edge, y } = restRef.current
    const max = edge === 'left' ? b.leftMaxY : b.rightMaxY
    return { x: edge === 'left' ? b.minX : b.maxX, y: clamp(y ?? max, b.minY, max) }
  }

  const pos = useRef(null)
  if (!pos.current) pos.current = new Animated.ValueXY(place())
  const scale = useRef(new Animated.Value(1)).current
  const dragFrom = useRef({ x: 0, y: 0 })
  const reduceRef = useRef(reduceMotion)
  reduceRef.current = reduceMotion
  const pressRef = useRef(onPress)
  pressRef.current = onPress
  // With reduce motion there is no grow: a static dim says the press landed.
  const [dimmed, setDimmed] = useState(false)

  const settle = () => {
    const to = place()
    if (reduceRef.current) pos.current.setValue(to)
    else Animated.spring(pos.current, { toValue: to, useNativeDriver: true, friction: 7, tension: 70 }).start()
  }
  const grow = to => {
    setDimmed(reduceRef.current && to !== 1)
    if (reduceRef.current) scale.setValue(1)
    else Animated.spring(scale, { toValue: to, useNativeDriver: true, friction: 6, tension: 140 }).start()
  }

  // Layout effect: the bubble turns visible in the same commit that brings the real size.
  useLayoutEffect(() => { pos.current.setValue(place()) }, [width, height, insets.top, insets.bottom])

  // Hidden until the saved spot is read and the layer is measured (the window's height can differ from
  // the layer's), so the bubble doesn't flash in somewhere else first.
  const [hydrated, setHydrated] = useState(false)
  useEffect(() => {
    let alive = true
    AsyncStorage.getItem(OLI_BUBBLE_POS_KEY)
      .then(raw => {
        if (!alive || !raw) return
        const saved = JSON.parse(raw)
        if (saved?.edge !== 'left' && saved?.edge !== 'right') return
        if (saved.y !== null && !Number.isFinite(saved.y)) return
        restRef.current = { edge: saved.edge, y: saved.y }
        pos.current.setValue(place())
      })
      .catch(() => {})
      .finally(() => { if (alive) setHydrated(true) })
    return () => { alive = false }
  }, [])

  const drag = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        dragFrom.current = place()
        grow(0.92)
      },
      onPanResponderMove: (_, g) => {
        const b = boundsRef.current
        const x = clamp(dragFrom.current.x + g.dx, 0, b.width - SIZE)
        const max = x + SIZE / 2 < b.width / 2 ? b.leftMaxY : b.rightMaxY
        pos.current.setValue({ x, y: clamp(dragFrom.current.y + g.dy, b.minY, max) })
      },
      onPanResponderRelease: (_, g) => {
        grow(1)
        if (Math.abs(g.dx) <= TAP_SLOP && Math.abs(g.dy) <= TAP_SLOP) {
          settle()
          pressRef.current?.()
          return
        }
        const b = boundsRef.current
        const x = clamp(dragFrom.current.x + g.dx, 0, b.width - SIZE)
        const edge = x + SIZE / 2 < b.width / 2 ? 'left' : 'right'
        const max = edge === 'left' ? b.leftMaxY : b.rightMaxY
        const dropped = clamp(dragFrom.current.y + g.dy, b.minY, max)
        const y = dropped > max - DOCK_SNAP ? null : dropped   // null follows the bar when the phone's navigation bar changes
        restRef.current = { edge, y }
        settle()
        AsyncStorage.setItem(OLI_BUBBLE_POS_KEY, JSON.stringify({ edge, y })).catch(() => {})
      },
      onPanResponderTerminate: () => {
        grow(1)
        settle()
      },
    })
  ).current

  const off = hidden || coach !== null
  return (
    // No zIndex or elevation here: the bubble's own elevation stays inside this layer, so
    // the sheets drawn after it in App still cover it.
    <View style={StyleSheet.absoluteFill} pointerEvents={coach !== null ? 'none' : 'box-none'} collapsable={false}
      onLayout={e => setSize(e.nativeEvent.layout)}
      accessibilityElementsHidden={off} importantForAccessibility={off ? 'no-hide-descendants' : 'auto'}>
      <Animated.View
        {...drag.panHandlers}
        accessible
        accessibilityRole="button"
        accessibilityLabel={t('homeOliTitle', lang)}
        onAccessibilityTap={onPress}
        {...(Platform.OS === 'android' && { accessibilityActions: [{ name: 'activate' }], onAccessibilityAction: onPress })}
        style={[s.bubble, elevation.tabBar, s.raised,
          { opacity: hydrated && size && coach !== 'hide' ? (dimmed ? press.small : 1) : 0, transform: [...pos.current.getTranslateTransform(), { scale }] }]}
      >
        <View ref={bubbleRef} collapsable={false} style={s.face}>
          <Image source={require('../../../assets/oli-button.png')} style={s.img} resizeMode="cover" fadeDuration={0} />
        </View>
      </Animated.View>
    </View>
  )
}

const s = StyleSheet.create({
  bubble: { position: 'absolute', left: 0, top: 0, width: SIZE, height: SIZE, borderRadius: SIZE / 2, backgroundColor: colors.card },
  raised: { elevation: elevation.tabBar.elevation + 1 },
  face:   { flex: 1, borderRadius: SIZE / 2, borderWidth: 2, borderColor: colors.primary, overflow: 'hidden', backgroundColor: 'transparent' },
  img:    { width: '100%', height: '100%', transform: [{ scale: 1.35 }] },
})
