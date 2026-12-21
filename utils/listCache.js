import AsyncStorage from '@react-native-async-storage/async-storage'

// The last good copy of a public list (duty pharmacies, announcements), so the screen paints at once and refreshes
// behind it. Device-local, best effort: any problem reads as "nothing saved" and the screen loads as before.
// `scope` is what the copy is valid FOR (the duty list: its calendar day). A different scope is never returned.
// Only public rows belong here: nothing that differs per account may be saved without its own per-user scope.
const VERSION = 1
const PREFIX = '@ada_list_'
// Android's AsyncStorage reads a row through a ~2 MB cursor window; a larger value can be written but not read back.
export const MAX_SAVED_CHARS = 700_000

const memory = new Map()

export function decodeSaved(raw, { scope = null, maxAgeMs = Infinity, now = Date.now(), valid = Array.isArray } = {}) {
  if (!raw) return null
  try {
    const v = JSON.parse(raw)
    if (v?.v !== VERSION || (v.scope ?? null) !== scope || !Number.isFinite(v.at) || !valid(v.data)) return null
    const age = now - v.at
    if (age < 0 || age > maxAgeMs) return null
    return { at: v.at, data: v.data }
  } catch {
    return null
  }
}

// Synchronous: only what this app session already read or saved. A second open paints on its first frame.
export function peekList(key, opts) {
  return decodeSaved(memory.get(key), opts)
}

export async function readList(key, opts) {
  try {
    const raw = memory.get(key) ?? await AsyncStorage.getItem(PREFIX + key)
    if (raw && !memory.has(key)) memory.set(key, raw)
    return decodeSaved(raw, opts)
  } catch {
    return null
  }
}

export async function saveList(key, data, { scope = null, at = Date.now() } = {}) {
  const raw = JSON.stringify({ v: VERSION, at, scope, data })
  memory.set(key, raw)
  try {
    // Too large to read back: drop the older copy too, or it would come back on the next launch as the newest one.
    if (raw.length > MAX_SAVED_CHARS) await AsyncStorage.removeItem(PREFIX + key)
    else await AsyncStorage.setItem(PREFIX + key, raw)
  } catch {}
}

// Tests only: a new app launch.
export function forgetMemory() { memory.clear() }
