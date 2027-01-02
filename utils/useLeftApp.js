import { useEffect, useRef } from 'react'
import { AppState } from 'react-native'

// Calls `onLeft` once when the app really goes to the background while `active` is true. `inactive` (an iPhone call
// banner, Notification Centre) and Android's `blur` (notification shade, call banner) are interruptions, not leaving.
export default function useLeftApp(active, onLeft) {
  const cb = useRef(onLeft)
  cb.current = onLeft
  useEffect(() => {
    if (!active) return
    let told = false
    const leave = state => { if (state === 'background' && !told) { told = true; cb.current?.() } }
    leave(AppState.currentState)
    const sub = AppState.addEventListener('change', leave)
    return () => sub.remove()
  }, [active])
}
