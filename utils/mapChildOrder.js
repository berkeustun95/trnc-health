// iOS map children order (2026-12-08). react-native-maps 1.20.1 Paper views under RN 0.81's legacy-interop
// wrapper: a MIDDLE insert is queued until the map's own props change, and a remove goes by index, so a queued
// insert + remove hits the wrong child and leaves a ghost marker. Appending at the END is the only safe insert.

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
