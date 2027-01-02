import { useSyncExternalStore } from 'react'
import { AccessibilityInfo } from 'react-native'

// The system "reduce motion" setting. One listener for the whole app, however many placeholders are on screen.
let on = false
let started = false
const subs = new Set()
function set(v) {
  if (v === on) return
  on = v
  subs.forEach(f => f())
}
function subscribe(f) {
  subs.add(f)
  if (!started) {
    started = true
    Promise.resolve(AccessibilityInfo.isReduceMotionEnabled()).then(v => set(v === true)).catch(() => {})
    AccessibilityInfo.addEventListener('reduceMotionChanged', v => set(v === true))
  }
  return () => subs.delete(f)
}
const get = () => on
export const reduceMotionOn = get

export default function useReduceMotion() {
  return useSyncExternalStore(subscribe, get, get)
}
