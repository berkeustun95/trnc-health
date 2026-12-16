// Keşfet map events mode (2026-11-07). Pure, so scripts/test-map-events.mjs can import it in Node.
import { dateRange, eventOverlaps, dateWindows, eventInWindows, isEventOver } from '../utils/eventVisibility.js'

// The Etkinlikler date windows the map offers, in chip order. Same keys and windows as the list.
export const MAP_EVENT_RANGES = [
  { key: 'today',   labelKey: 'dateToday' },
  { key: 'weekend', labelKey: 'dateThisWeekend' },
  { key: 'week',    labelKey: 'dateThisWeek' },
]
// EVENTS_SOCIAL: "Bu akşam" second (map and list). A separate export, so the constant above stays byte-for-byte.
export const MAP_EVENT_RANGES_SOCIAL = [
  { key: 'today',   labelKey: 'dateToday' },
  { key: 'tonight', labelKey: 'dateTonight' },
  { key: 'weekend', labelKey: 'dateThisWeekend' },
  { key: 'week',    labelKey: 'dateThisWeek' },
]
export const DEFAULT_EVENT_RANGE = 'week'

// One icon per category; the retired concert/festival keys still read as music.
const EVENT_ICON = {
  music: 'musical-notes', concert: 'musical-notes', festival: 'musical-notes',
  nightlife: 'wine', sports: 'football', arts: 'color-palette', family: 'happy',
}
export const eventIcon = category => EVENT_ICON[category] || 'calendar'

const hasCoords = e => Number.isFinite(e?.latitude) && Number.isFinite(e?.longitude)

// Listed, pinnable, and inside the window — soonest first. `find` (EVENTS_FIND, passed in by the screen: this file
// runs under plain Node) switches to the 05:00 rule in Cyprus time; false = exactly the old window.
export function eventsInRange(events, key, now = new Date(), find = false) {
  if (find) {
    const windows = dateWindows(key, null, now)   // once per call, not per event
    return (events || [])
      .filter(hasCoords)
      .filter(e => !isEventOver(e, now))
      .filter(e => !windows || eventInWindows(e, windows, now))
      .sort((a, b) => new Date(a.start_date) - new Date(b.start_date))
  }
  const range = dateRange(key, null, now)
  return (events || [])
    .filter(hasCoords)
    .filter(e => !isEventOver(e, now))
    .filter(e => !range || eventOverlaps(e, range.from, range.to))
    .sort((a, b) => new Date(a.start_date) - new Date(b.start_date))
}

// The number on each date chip, per range key. `pred` narrows first (Ücretsiz: the free events); the same call feeds the chips
// and the top Etkinlikler chip, so they cannot disagree.
export function eventRangeCounts(events, ranges, now, find = false, pred = null) {
  return Object.fromEntries(ranges.map(r => {
    const inRange = eventsInRange(events, r.key, now, find)
    return [r.key, (pred ? inRange.filter(pred) : inRange).length]
  }))
}
export const eventChipCount = (counts, freeCounts, freeOn, key) => (freeOn ? freeCounts : counts)[key]

// Keşfet events layer (EVENTS_FIND): does the camera re-frame? On entry, a date or Ücretsiz change, or newly loaded events; never for
// the clock's minute tick (the user may be zoomed in on one venue). `rows` is the loaded array, compared by identity.
export const shouldReframe = (prev, cur) => !prev || prev.eventRange !== cur.eventRange || prev.eventFree !== cur.eventFree || prev.rows !== cur.rows

// The selected venue while it still has events in view; null once its last event has gone (so the strip is not left empty).
export const liveVenueKey = (venueKey, venues) => (venueKey && venues.some(v => v.key === venueKey) ? venueKey : null)

// One marker per venue: the same hall often runs several shows (Kıbrıs Kids Fest = 3 on one point),
// and stacked markers hide all but one. ~11 m grid, so one building is one venue.
export function venueGroups(events) {
  const byKey = new Map()
  for (const e of events) {
    const key = `${e.latitude.toFixed(4)},${e.longitude.toFixed(4)}`
    if (!byKey.has(key)) byKey.set(key, { key, latitude: e.latitude, longitude: e.longitude, events: [] })
    byKey.get(key).events.push(e)
  }
  return [...byKey.values()]
}
