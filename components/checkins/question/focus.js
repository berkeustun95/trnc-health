import { AccessibilityInfo, findNodeHandle } from 'react-native'

// Moves the screen reader to a node, one frame later so that it is drawn. Returns the effect cleanup.
export function focusOn(ref) {
  const timer = setTimeout(() => {
    const handle = ref.current && findNodeHandle(ref.current)
    if (handle) AccessibilityInfo.setAccessibilityFocus(handle)
  }, 100)
  return () => clearTimeout(timer)
}
