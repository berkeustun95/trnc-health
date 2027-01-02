// The app's own window size, fed by one onLayout on App.js's root view. Dimensions alone cannot be trusted for
// split screen or pop-up windows on Android.
import { useSyncExternalStore } from 'react'

let size = null
const subs = new Set()

export function noteAppWindow(e) {
  const { width, height } = e?.nativeEvent?.layout ?? {}
  if (!width || !height || (size && size.width === width && size.height === height)) return
  size = { width, height }
  subs.forEach(f => f())
}

export const getAppWindow = () => size
export function subscribeAppWindow(f) {
  subs.add(f)
  return () => subs.delete(f)
}
export const useAppWindow = () => useSyncExternalStore(subscribeAppWindow, getAppWindow, getAppWindow)

// Measured, dp: full screen 384x853 (384x779 without the bars = 0.91 of the height), split 384x412, pop-up 326x418 of
// 384x853. Only a clearly recognised split or floating window blocks or ends a question: a wrong guess would lock a
// person out or burn their try, so a letterboxed app, an odd shape, one-handed mode (scaled evenly) and a missing or
// stale reading are all null. A half-open foldable is not: where the system puts the app in the top half at full
// width, size alone cannot tell that from a split, and it reads as 'split'.
const SPLIT_MIN_WIDTH = 0.97
const FLOAT_MAX_WIDTH = 0.95
const SMALL_MAX_HEIGHT = 0.75
const FLOAT_UNEVEN = 1.15
const STALE_OVER = 1.02
const SHRUNK_AREA = 0.8

const positive = n => Number.isFinite(n) && n > 0
const inset = n => Number.isFinite(n) && n >= 0

// 'split' (top/bottom only: left/right on a wide screen looks like a letterboxed app) | 'floating' | null
export function windowKind({ win, insets, screen, os, keyboard }) {
  if (os !== 'android' || keyboard) return null
  if (![win?.width, win?.height, screen?.width, screen?.height].every(positive)) return null
  if (!inset(insets?.top) || !inset(insets?.bottom)) return null
  // Larger than the screen: the screen reading is from before a rotation or a fold.
  if (win.width > screen.width * STALE_OVER || win.height > screen.height * STALE_OVER) return null
  const w = win.width / screen.width
  const h = (win.height + insets.top + insets.bottom) / screen.height
  if (h > SMALL_MAX_HEIGHT) return null
  if (w >= SPLIT_MIN_WIDTH) return 'split'
  if (w <= FLOAT_MAX_WIDTH && (w / h >= FLOAT_UNEVEN || w / h <= 1 / FLOAT_UNEVEN)) return 'floating'
  return null
}

// start: { win, kind } as read at the Start tap. now: a fresh reading, the argument of windowKind.
export function becameSmallWindow(start, now) {
  if (!start?.win || start.kind !== null || windowKind(now) === null) return false
  return now.win.width * now.win.height < SHRUNK_AREA * start.win.width * start.win.height
}
