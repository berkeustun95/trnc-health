import { useEffect } from 'react'
import { requireOptionalNativeModule } from 'expo'

// The screen does not switch itself off while `active` is true; the power button still works. The native part comes
// with the expo package; a build without it keeps the phone's own timer.
export default function useKeepAwake(active, tag) {
  useEffect(() => {
    if (!active) return
    const native = requireOptionalNativeModule('ExpoKeepAwake')
    if (!native) return
    const quiet = call => Promise.resolve().then(call).catch(() => {})
    quiet(() => native.activate(tag))
    return () => { quiet(() => native.deactivate(tag)) }
  }, [active, tag])
}
