// GENERATED from utils/eventVisibility.js by scripts/sync-organiser-photos-shared.mjs. Do not edit.
// When an event stops being listed: ONE rule for Etkinlikler and the Home events strip, so
// the two can never disagree about whether something is still on (Berke, 2026-11-01).
//
//   end_date set      → listed until end_date.
//   no end_date       → listed until 06:00 CYPRUS time on the morning after its Cyprus start
//                       date. Gişe Kıbrıs often sends no end; nightlife runs past midnight, and
//                       by 06:00 the night is over.
//
// The list used to keep anything that STARTED in the last 24 h and ignore end_date: a
// 19:00 Halloween party still showed at 15:30 next day, and a festival with a real end
// vanished 24 h after its first evening.
//
// Pure and offline (no react-native import), so scripts/test-event-visibility.mjs runs it
// under plain Node.

const TZ = 'Europe/Nicosia'
const H = 60 * 60 * 1000
export const NO_END_CUTOFF_HOUR = 6

// Cyprus wall clock of an instant: { y, m, d, hh, mm, offsetMs }. Fixed +03:00 if Intl is unavailable
// (as utils/towingHours.js): at worst a winter cut-off lands an hour early.
// One formatter for the module: constructing an Intl.DateTimeFormat is the slow part, and the list filter calls this per event.
let CY_FMT
try {
  CY_FMT = new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  })
} catch { CY_FMT = null }

export function cyprusParts(instant) {
  try {
    const parts = CY_FMT.formatToParts(instant)
    const get = t => Number(parts.find(p => p.type === t)?.value)
    const y = get('year'), m = get('month'), d = get('day'), hh = get('hour'), mm = get('minute')
    if ([y, m, d, hh, mm].every(Number.isFinite)) {
      const wall = Date.UTC(y, m - 1, d, hh % 24, mm)
      const offsetMs = Math.round((wall - instant.getTime()) / 60000) * 60000
      return { y, m, d, hh: hh % 24, mm, offsetMs }
    }
  } catch {}
  const t = new Date(instant.getTime() + 3 * H)
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(), hh: t.getUTCHours(), mm: t.getUTCMinutes(), offsetMs: 3 * H }
}

// The instant an event stops being listed (Date), or null if start_date is unreadable.
export function eventListedUntil(event) {
  if (event?.end_date) {
    const e = new Date(event.end_date)
    if (!Number.isNaN(e.getTime())) return e
  }
  const s = new Date(event?.start_date)
  if (Number.isNaN(s.getTime())) return null
  const { y, m, d } = cyprusParts(s)
  // 06:00 on the next Cyprus day, as if it were UTC; then shift by the Cyprus offset in force
  // at that morning (read 3 h earlier, which is still after the 03:00/04:00 DST switch).
  const wallAsUtc = Date.UTC(y, m - 1, d + 1, NO_END_CUTOFF_HOUR, 0)
  return new Date(wallAsUtc - cyprusParts(new Date(wallAsUtc - 3 * H)).offsetMs)
}

export function isEventOver(event, now = new Date()) {
  const until = eventListedUntil(event)
  return !until || until.getTime() <= now.getTime()
}

// Started and not over. Upcoming = !isEventOver && !isEventOnNow.
export function isEventOnNow(event, now = new Date()) {
  const s = new Date(event?.start_date)
  return !Number.isNaN(s.getTime()) && s.getTime() <= now.getTime() && !isEventOver(event, now)
}

// The server half, for PostgREST .or(): EXACTLY the rows the client rule lists (isEventOver stays
// as the backstop). A no-end event is listed while now < 06:00 on the day after its Cyprus start
// date, i.e. while its Cyprus start date >= the Cyprus date of (now − 6 h); so the bound is 00:00
// Cyprus on that date. Exact, not a 30 h slack: slack let already-over rows fill a small limit
// (Home strip) ahead of tonight's events (security review, 2026-11-01).
export function maybeListedFilter(now = new Date()) {
  const p = cyprusParts(now)
  const shifted = new Date(now.getTime() + p.offsetMs - NO_END_CUTOFF_HOUR * H)   // Cyprus wall clock − 6 h, read as UTC
  const midnightAsUtc = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate())
  // Offset in force at that midnight (read 3 h earlier: the DST switches are at 03:00/04:00 local).
  const since = new Date(midnightAsUtc - cyprusParts(new Date(midnightAsUtc - 3 * H)).offsetMs)
  return `end_date.gte.${now.toISOString()},and(end_date.is.null,start_date.gte.${since.toISOString()})`
}

// ─── Running events (Berke, 2026-11-01) ──────────────────────────────────────────────────
// Started on an EARLIER Cyprus day and has an end_date still ahead: the cards say
// "Devam ediyor · <end date>" instead of a start time nobody needs any more. A no-end event
// carried past midnight is not one: there is no end date to show.
function cyprusDayKey(instant) {
  const { y, m, d } = cyprusParts(instant)
  return y * 10000 + m * 100 + d
}

export function isRunningFromEarlierDay(event, now = new Date()) {
  if (!event?.end_date || !isEventOnNow(event, now)) return false
  return cyprusDayKey(new Date(event.start_date)) < cyprusDayKey(now)
}

// The end date for that label, in the reader's locale ('en-GB-u-ca-gregory' → "4 November";
// Turkish "4 Kasım"); the year only when it is not the current one. Cyprus calendar day.
export function ongoingEndLabel(endDate, locale, now = new Date()) {
  const e = new Date(endDate)
  if (Number.isNaN(e.getTime())) return ''
  const opts = { day: 'numeric', month: 'long', timeZone: TZ }
  if (cyprusParts(e).y !== cyprusParts(now).y) opts.year = 'numeric'
  try { return e.toLocaleDateString(locale, opts) }
  catch { const { d, m, y } = cyprusParts(e); return opts.year ? `${d}.${m}.${y}` : `${d}.${m}.` }
}

// Date filters ("Bugün", "Bu hafta sonu", …): an event belongs to a range when it is listed at
// some point inside it — started by the range's end and not over before its start — so a
// festival running today is in "Bugün", not only events that START today.
export function eventOverlaps(event, from, to) {
  const s = new Date(event?.start_date)
  const until = eventListedUntil(event)
  return !Number.isNaN(s.getTime()) && !!until && s.getTime() <= to.getTime() && until.getTime() > from.getTime()
}

// Home strip: "starting soon" only for an event that has NOT started — a running one is not
// about to start (2026-11-01: the shared rule let running events onto the strip).
export function startsSoon(event, now, soonHours) {
  const delta = new Date(event?.start_date).getTime() - now.getTime()
  return delta >= 0 && delta <= soonHours * H
}

// "Bu akşam" (EVENTS_SOCIAL): from now to the next 05:00 Cyprus time, so a 01:00 show counts as tonight's.
// Named zone, DST-safe like eventListedUntil: 05:00 read as UTC, shifted by the offset in force then
// (read 3 h earlier, still after the 03:00/04:00 switch).
export const TONIGHT_END_HOUR = 5
export function tonightEnd(now = new Date()) {
  const { y, m, d, hh } = cyprusParts(now)
  const wallAsUtc = Date.UTC(y, m - 1, d + (hh >= TONIGHT_END_HOUR ? 1 : 0), TONIGHT_END_HOUR, 0)
  return new Date(wallAsUtc - cyprusParts(new Date(wallAsUtc - 3 * H)).offsetMs)
}

export const startOfDay = d => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x }
const endOfDay   = d => { const x = new Date(d); x.setHours(23, 59, 59, 999); return x }
const addDays    = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x }

// Every window is anchored at today 00:00 rather than `now`; matchesDate counts an event in a
// window while it is LISTED inside it (eventOverlaps), so a running event matches too.
// Shared by Etkinlikler and the Keşfet map's events mode (2026-11-07), so their windows cannot drift.
export function dateRange(key, pickedDate, now = new Date()) {
  const today = startOfDay(now)
  const dow = today.getDay() // 0 = Sunday, 6 = Saturday

  switch (key) {
    case 'today':
      return { from: today, to: endOfDay(today) }

    // If we are already inside the weekend, this is the REMAINDER of it — on a
    // Sunday that means Sunday alone, never spilling into Monday. Otherwise it
    // is the next Sat + Sun.
    case 'weekend':
      if (dow === 6) return { from: today, to: endOfDay(addDays(today, 1)) }
      if (dow === 0) return { from: today, to: endOfDay(today) }
      return { from: addDays(today, 6 - dow), to: endOfDay(addDays(today, 7 - dow)) }

    // Monday-start week (TR convention), so it runs to the upcoming Sunday and
    // is a strict superset of 'weekend'.
    case 'week':
      return { from: today, to: endOfDay(addDays(today, dow === 0 ? 0 : 7 - dow)) }

    case 'tonight':
      return { from: now, to: tonightEnd(now) }

    case 'month':
      return { from: today, to: endOfDay(new Date(today.getFullYear(), today.getMonth() + 1, 0)) }

    case 'picked':
      return pickedDate ? { from: startOfDay(pickedDate), to: endOfDay(pickedDate) } : null

    default:
      return null
  }
}

// ─── The 05:00 date rule (EVENTS_FIND) ───────────────────────────────────────────────────
// Every date choice runs until 05:00 CYPRUS time the next morning, so a 01:00 show is in the evening before AND on the
// day the card says. Cyprus time, never the phone's. dateRange above stays as it was: the screens call eventInDate only
// when EVENTS_FIND is on, so with it off nothing changes.
// A window is half-open [from, to): an event starting exactly at `to` belongs to the new day only. `dayEnd` is the
// window's own midnight, used for the own-day exception below.
const cyprusWall = (y, m, d, h) => {
  const wallAsUtc = Date.UTC(y, m - 1, d, h, 0)   // same DST-safe trick as tonightEnd
  return new Date(wallAsUtc - cyprusParts(new Date(wallAsUtc - 3 * H)).offsetMs)
}

// Date-only events (no clock time known) and events starting exactly 00:00 Cyprus that last over 12 h belong to their own
// days: a Saturday day festival must not show under Friday evening. main has no date-only marker, so 00:00 with no
// end_date counts as date-only unless it is nightlife (a 00:00 start is real there).
export function isOwnDayEvent(event) {
  const s = new Date(event?.start_date)
  if (Number.isNaN(s.getTime()) || s.getTime() % 60000 !== 0) return false
  const p = cyprusParts(s)
  if (p.hh !== 0 || p.mm !== 0) return false
  if (event.end_date) {
    const e = new Date(event.end_date)
    return !Number.isNaN(e.getTime()) && e.getTime() - s.getTime() > 12 * H
  }
  return event.category !== 'nightlife'
}

// For window matching only: an own-day event with no end time ends at the next Cyprus midnight, so it does not show under the
// following day. How long it stays in the list at all (eventListedUntil) is unchanged.
function matchEnd(event, own) {
  const until = eventListedUntil(event)
  if (!own || event.end_date || !until) return until
  const { y, m, d } = cyprusParts(new Date(event.start_date))
  return cyprusWall(y, m, d + 1, 0)
}

// The next 00:00 or 05:00 Cyprus time after `now`: when the date rule's answers change, so a screen left open refreshes then.
export function nextDateBoundary(now = new Date()) {
  const { y, m, d } = cyprusParts(now)
  return [cyprusWall(y, m, d, 5), cyprusWall(y, m, d + 1, 0), cyprusWall(y, m, d + 1, 5)].find(b => b.getTime() > now.getTime())
}

// The way out of an empty filter result: "this week" when it has events, else everything upcoming.
export function wayOutDateFilter(events, now = new Date()) {
  const windows = dateWindows('week', null, now)
  return (events || []).some(e => eventInWindows(e, windows, now)) ? 'week' : 'all'
}

// The windows a date choice covers: a list (Bu hafta sonu on a Monday before 05:00 has two), or null for "no filter".
export function dateWindows(key, pickedDate, now = new Date()) {
  const p = cyprusParts(now)
  const at = (k, h = 0) => cyprusWall(p.y, p.m, p.d + k, h)
  const win = (from, to, dayEnd) => ({ from, to, dayEnd })
  const dow = new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay()   // 0 = Sunday
  const sunday = dow === 0 ? 0 : 7 - dow                            // days until the Sunday that ends this week
  switch (key) {
    case 'today':
      return [win(at(0), at(1, 5), at(1))]
    case 'tonight': {
      const to = tonightEnd(now)
      // Before 05:00 the midnight has passed: what runs now is on its own day, so nothing is clipped.
      return [win(now, to, p.hh >= TONIGHT_END_HOUR ? at(1) : to)]
    }
    case 'weekend': {
      const main = win(at(dow === 0 ? 0 : 6 - dow), at(sunday + 1, 5), at(sunday + 1))
      // Monday 00:00-05:00 is still Sunday night: the tail is a window of its own (it opens at Monday 00:00, so an own-day event of Monday itself stays out, but an ordinary Monday 00:00-04:59 start counts as Sunday night, as the approved table says).
      return dow === 1 && p.hh < TONIGHT_END_HOUR ? [win(at(0), at(0, 5), at(0)), main] : [main]
    }
    case 'week':
      return [win(at(0), at(sunday + 1, 5), at(sunday + 1))]
    case 'month':
      return [win(at(0), cyprusWall(p.y, p.m + 1, 1, 5), cyprusWall(p.y, p.m + 1, 1, 0))]
    case 'picked': {
      if (!pickedDate) return null
      // The picker hands over a phone-local Date; its calendar day is what the person chose.
      const y = pickedDate.getFullYear(), m = pickedDate.getMonth() + 1, d = pickedDate.getDate()
      return [win(cyprusWall(y, m, d, 0), cyprusWall(y, m, d + 1, 5), cyprusWall(y, m, d + 1, 0))]
    }
    default:
      return null
  }
}

// In the windows: starts before a window's end and is still listed after its start. Ended events are never in.
export function eventInWindows(event, windows, now = new Date()) {
  const s = new Date(event?.start_date)
  const until = eventListedUntil(event)
  if (Number.isNaN(s.getTime()) || !until || until.getTime() <= now.getTime()) return false
  const own = isOwnDayEvent(event)
  const end = matchEnd(event, own)
  return windows.some(w => s.getTime() < w.to.getTime() && end.getTime() > w.from.getTime() && (!own || s.getTime() < w.dayEnd.getTime()))
}

export function eventInDate(event, key, pickedDate, now = new Date()) {
  const windows = dateWindows(key, pickedDate, now)
  return !windows || eventInWindows(event, windows, now)
}

// The clock of a screen left open ticks once a minute (utils/useEventsNow.js). A tick must not redraw anything unless the visible
// events changed: these keep the previous array when it holds the very same events in the same order.
export const sameList = (a, b) => a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((e, i) => e === b[i]))
export const keepIfSame = (prev, next, same = sameList) => (same(prev, next) ? prev : next)

// Milliseconds to the next whole minute (+250 ms so the new minute has really begun): the tick lands on the 00:00 / 05:00 boundaries.
export const msToNextMinute = (nowMs = Date.now()) => 60000 - (nowMs % 60000) + 250
