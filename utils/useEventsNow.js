// EVENTS_FIND: the one "now" the Etkinlikler list and the Keşfet events layer read. It moves when the app comes back to the
// front and at the next 00:00 / 05:00 Cyprus time (the moments the date rule changes its answer), so a screen left open
// overnight does not keep showing last night's choices. Off (enabled false): no timer, no listener.
import { useState, useEffect } from 'react'
import { AppState } from 'react-native'
import { nextDateBoundary } from './eventVisibility'

export default function useEventsNow(enabled) {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    if (!enabled) return undefined
    let timer = null
    const arm = () => {
      clearTimeout(timer)
      const at = nextDateBoundary(new Date())
      timer = setTimeout(() => { setNow(new Date()); arm() }, Math.max(1000, at.getTime() - Date.now() + 1000))
    }
    const sub = AppState.addEventListener('change', st => { if (st === 'active') { setNow(new Date()); arm() } })
    setNow(new Date())
    arm()
    return () => { clearTimeout(timer); sub.remove() }
  }, [enabled])
  return now
}
