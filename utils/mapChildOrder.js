import { Platform } from 'react-native'

// iOS map children order (2026-12-08). react-native-maps 1.20.1 Paper views sit under RN 0.81's legacy-interop
// wrapper: only an insert at the END of the map's children mounts at once, any other is queued until the map's own
// props change, and an unmount goes by INDEX (a queued wrapper is a no-op = ghost marker). Fabric reorders children
// by zIndex unless they are position:static, so markers get markerFlowProps and are only ever appended.

// static => Fabric orderIndex 0, so native order == JS order; zIndex still reaches the GMSMarker. flex-start keeps
// the shrink-to-fit width position:absolute gave. Android gets nothing.
export const markerFlowProps = (os = Platform.OS) => (os === 'ios' ? { style: { position: 'static', alignSelf: 'flex-start' } } : null)

// Survivors keep their previous relative order, removed keys drop out, new keys go LAST in render order.
export function orderAppendOnly(prevKeys, children) {
  const byKey = new Map()
  for (const c of children) byKey.set(c.key, c)
  const out = []
  for (const k of prevKeys) {
    if (byKey.has(k)) { out.push(byKey.get(k)); byKey.delete(k) }
  }
  for (const c of byKey.values()) out.push(c)
  return out
}

const flat = groups => groups.flatMap(g => (Array.isArray(g) ? g : []))

// The six marker groups of ExploreMapScreen, as the six JSX slots it renders. Android: the groups untouched,
// each in its own slot (today's output). iOS: one append-only ordered list in slot 0. Layering on iOS comes
// from zIndex, not draw order.
export function markerSlots(os, groups, prevKeys) {
  if (os !== 'ios') return groups
  return [orderAppendOnly(prevKeys, flat(groups)), ...groups.slice(1).map(() => null)]
}
