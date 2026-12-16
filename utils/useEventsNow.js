// EVENTS_FIND: the one "now" the Etkinlikler list and the Keşfet events layer read. It ticks once a minute while the app is in
// front (on the minute, so the 00:00 and 05:00 Cyprus-time boundaries are caught as they pass, and an event that ended at 20:00
// leaves the list then), and again when the app comes back to the front. Stopped in the background and on unmount; off (enabled
// false): no timer, no listener. A tick moves `now` only: callers wrap what they derive in useStable so nothing is rebuilt or
// redrawn while the visible events are the same.
import { useState, useEffect, useRef } from 'react'
import { AppState } from 'react-native'
import { keepIfSame, msToNextMinute } from './eventVisibility'

export default function useEventsNow(enabled) {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    if (!enabled) return undefined
    let timer = null
    const stop = () => { clearTimeout(timer); timer = null }
    const arm = () => {
      stop()
      timer = setTimeout(() => { setNow(new Date()); arm() }, msToNextMinute())
    }
    const start = () => { setNow(new Date()); arm() }
    if (AppState.currentState === 'active') start()
    const sub = AppState.addEventListener('change', st => { if (st === 'active') start(); else stop() })
    return () => { stop(); sub.remove() }
  }, [enabled])
  return now
}

export const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// Keeps the previous value while `next` is the same thing (default: the same events, same order), so memos and children keyed on it
// do not run again on a tick that changed nothing.
export function useStable(next, same) {
  const ref = useRef(next)
  ref.current = keepIfSame(ref.current, next, same)
  return ref.current
}
