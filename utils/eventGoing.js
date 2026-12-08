// Pure helpers for "Gidiyorum" (event_going, 20261261). No React Native imports so __tests__/eventGoing.test.js runs them.

// A guest's tap is parked here before the account gate: sign-up discards the guest session, so only AsyncStorage survives.
export const PENDING_GOING_KEY = '@ada_pending_going'
export const PENDING_GOING_TTL_MS = 24 * 60 * 60 * 1000

export function pendingGoingValue(eventId, now = Date.now()) {
  return JSON.stringify({ event_id: eventId, at: now })
}

// The parked event id, or null when the value is missing, unreadable, from the future or older than 24 h.
export function parsePendingGoing(raw, now = Date.now()) {
  if (!raw) return null
  try {
    const v = JSON.parse(raw)
    if (typeof v?.event_id !== 'string' || !v.event_id || !Number.isFinite(v.at)) return null
    const age = now - v.at
    if (age < 0 || age > PENDING_GOING_TTL_MS) return null
    return v.event_id
  } catch {
    return null
  }
}

// App's parked-tap effect registers the work that writes the parked going row (and settles it in a finally), so
// a GoingToggle that mounts on the same commit waits for the row before its first read instead of racing the insert.
let parkedGoing = null
export function holdGoingReads(promise) {
  const p = Promise.resolve(promise).catch(() => {})
  parkedGoing = p
  p.then(() => { if (parkedGoing === p) parkedGoing = null })
  return p
}
export function parkedGoingSettled() { return parkedGoing ?? Promise.resolve() }

// Planlarım order: upcoming (ended=false) first by start ascending, then past (ended=true) by start descending.
export function sortPlans(rows) {
  const t = r => new Date(r.start_date).getTime()
  const up = (rows ?? []).filter(r => r.ended !== true).sort((a, b) => t(a) - t(b))
  const past = (rows ?? []).filter(r => r.ended === true).sort((a, b) => t(b) - t(a))
  return [...up, ...past]
}
