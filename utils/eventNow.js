// Keşfet "Şimdi" (events slice 1C, MAP_NOW): which events are on RIGHT NOW, and the pins, chip and cards built from them. Pure: no React
// Native, no network, so scripts/test-event-now.mjs drives all of it in Node. ExploreMapScreen calls composeMapNow once and reads the
// chip number, the pins and the strip cards from that one result.
//
//   live = started, not ended, half-open [start, end).
//     end_date set    -> until it; longer than 12 h from the start: never live (a festival is not "on now" all week)
//     no end_date     -> nightlife until the next 05:00 Cyprus after the start, everything else 3 h
//     only a date    -> no end and starts exactly 00:00 Cyprus: never live (nobody knows when it starts)
//     missing from Gişe's feed: never live; nightlife: only for an 18+ signed-in viewer; unreadable dates: never live.
import { offFeedIds, isNightlifeEvent } from './eventViews.js'
import { cyprusParts, isEventOver, tonightEnd } from './eventVisibility.js'
import { venueGroups } from '../constants/mapEvents.js'

export const NOW_RANGE_KEY = 'now'
export const NOW_RANGE = { key: NOW_RANGE_KEY, labelKey: 'mapNow' }
export const NO_END_LIVE_MS = 3 * 3600 * 1000
export const MAX_LIVE_MS = 12 * 3600 * 1000

const ms = v => { const x = Date.parse(v); return Number.isFinite(x) ? x : null }
const hasCoords = e => Number.isFinite(e?.latitude) && Number.isFinite(e?.longitude)
// Same grid as venueGroups (constants/mapEvents.js): one venue = one key.
export const venueKeyOf = e => `${e.latitude.toFixed(4)},${e.longitude.toFixed(4)}`
const byStart = (a, b) => (ms(a.start_date) ?? 0) - (ms(b.start_date) ?? 0) || String(a.id).localeCompare(String(b.id))

// [start, end) in ms, or null when the event can never be live.
export function liveWindow(e) {
  const s = ms(e?.start_date)
  if (s == null) return null
  if (e.end_date) {
    const end = ms(e.end_date)
    if (end == null || end <= s || end - s > MAX_LIVE_MS) return null
    return { start: s, end }
  }
  const p = cyprusParts(new Date(s))
  if (s % 60000 === 0 && p.hh === 0 && p.mm === 0) return null
  // Nightlife: to the next 05:00 Cyprus, but never past start + 12 h (a nightlife row that starts at 06:00 is not "on" for a day).
  return { start: s, end: isNightlifeEvent(e) ? Math.min(tonightEnd(new Date(s)).getTime(), s + MAX_LIVE_MS) : s + NO_END_LIVE_MS }
}

// `off` = offFeedIds over ALL loaded rows. adult = viewerIsAdult(...) from App.
export function isLiveNow(e, now, { off, adult }) {
  const w = liveWindow(e)
  const t = now.getTime()
  return !!w && t >= w.start && t < w.end && !off.has(e.id) && (adult || !isNightlifeEvent(e))
}

// Every live event that can be pinned, soonest start first. `rows` is the loaded list, never a search or date result.
export function liveEvents(rows, now, { adult = false, gisehide = false } = {}) {
  const off = offFeedIds(rows, { gisehide })
  return rows.filter(e => hasCoords(e) && isLiveNow(e, now, { off, adult })).sort(byStart)
}

// The chip is there while anything is live, whatever Ücretsiz says; its number follows Ücretsiz.
export const nowChipShown = live => live.length > 0
// A selected 'now' with nothing live any more falls back to the default range.
export const effectiveRange = (range, liveCount, fallback) => (range === NOW_RANGE_KEY && liveCount === 0 ? fallback : range)

const sameVenue = (a, b) => a.key === b.key && !!a.live === !!b.live && a.events.length === b.events.length && a.events.every((e, i) => e === b.events[i])
export const sameVenues = (a, b) => a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => sameVenue(v, b[i])))

// The one calculation.
//   rangeEvents = the events of the chosen date range (eventsInRange, unchanged); ignored while the range is 'now'
//   layer       = the Etkinlikler layer is on; free/isFree = Ücretsiz
// -> { live, liveIds, chip: {show, count}, range, ranged, freeAvail, pinVenues, rangedVenues }
//   pinVenues   = what is drawn: layer off = the live venues only; layer on = the range's venues plus live venues outside it,
//                 one venue once. A venue carries live: true when something there is on now.
//   rangedVenues = the range's own venues (the camera frames these, never the live extras)
export function composeMapNow({ rows, now, adult = false, gisehide = false, range, rangeEvents, free = false, isFree = () => false, layer = false, fallback = 'week' }) {
  const live = liveEvents(rows, now, { adult, gisehide })
  const liveFree = live.filter(isFree)
  const eff = effectiveRange(range, live.length, fallback)
  const inRange = eff === NOW_RANGE_KEY ? live : rangeEvents
  const ranged = free ? inRange.filter(isFree) : inRange
  const livePool = layer && free ? liveFree : live
  const liveIds = new Set(livePool.map(e => e.id))
  const markLive = vs => vs.map(v => ({ ...v, live: v.events.some(e => liveIds.has(e.id)) }))
  let pinVenues
  if (!layer) pinVenues = markLive(venueGroups(livePool))
  else {
    const have = new Set(ranged.map(e => e.id))
    pinVenues = markLive(venueGroups([...ranged, ...livePool.filter(e => !have.has(e.id))]))
  }
  return {
    live, liveIds: new Set(live.map(e => e.id)),
    chip: { show: nowChipShown(live), count: free ? liveFree.length : live.length, all: live.length, free: liveFree.length },
    range: eff, ranged, freeAvail: inRange.some(isFree),
    pinVenues, rangedVenues: venueGroups(ranged),
  }
}

// A selected venue's cards: what is on now there (tag 'now'), otherwise its next event (tag 'next', looking past the chosen date),
// then the venue's in-range events, none twice. The lead follows the same rules as the pins: no event missing from Gişe's feed, nightlife
// only for adults, Ücretsiz when it is on.
export function venueCards({ rows, venueKey, now, adult = false, gisehide = false, ranged = [], free = false, isFree = () => false }) {
  const off = offFeedIds(rows, { gisehide })
  const pass = e => hasCoords(e) && venueKeyOf(e) === venueKey && !off.has(e.id) && (adult || !isNightlifeEvent(e)) && (!free || isFree(e))
  const liveHere = rows.filter(e => pass(e) && isLiveNow(e, now, { off, adult })).sort(byStart)
  let lead = liveHere.map(event => ({ event, tag: 'now' }))
  if (!lead.length) {
    const next = rows.filter(e => pass(e) && !isEventOver(e, now) && (ms(e.start_date) ?? -Infinity) > now.getTime()).sort(byStart)[0]
    if (next) lead = [{ event: next, tag: 'next' }]
  }
  const taken = new Set(lead.map(c => c.event.id))
  const rest = ranged.filter(e => hasCoords(e) && venueKeyOf(e) === venueKey && !taken.has(e.id)).map(event => ({ event, tag: null }))
  return [...lead, ...rest]
}
export const sameCards = (a, b) => a === b || (!!a && !!b && a.length === b.length && a.every((c, i) => c.event === b[i].event && c.tag === b[i].tag))

// The automatic drop from a Şimdi whose last live event ended is not the person changing the date: the camera stays where it is.
// prev/cur = { eventRange, eventFree, rows } as the screen's fit effect keeps them.
export const fellBackFromNow = (prev, cur, liveCount) => !!prev && prev.eventRange === NOW_RANGE_KEY && cur.eventRange !== NOW_RANGE_KEY
  && liveCount === 0 && prev.eventFree === cur.eventFree && prev.rows === cur.rows

// What happens to the live-pin entry (the range to return to) at each way out of the layer. 'exit' = anything that is not a choice in the
// layer (the venue closed by X / back / a tap on the empty map, the layer or Routes / Hotels, the venue's last event ending): the entry is
// cleared and its saved range comes back. 'choose' = a deliberate choice in the layer (another chip, range or venue, Ücretsiz): the entry is
// cleared and the layer stays as the person left it.
export function nowEntryStep(entry, action) {
  return { entry: null, restore: action === 'exit' && entry ? entry.range : null }
}

// The fall-back from a Şimdi that ran out replaces the range only while it is still Şimdi: a range an exit just restored stays.
export const fallbackRange = (current, fallback) => (current === NOW_RANGE_KEY ? fallback : current)

// Android back while a live-pin venue is open: nothing of ours without an entry (the next handler decides); an open place card goes
// first; then the venue (= the layer, back to the map as it was).
export const backAction = (entry, cardOpen) => (!entry ? 'pass' : cardOpen ? 'closeCard' : 'leave')

// The chip row of the layer opens at x = 0 when a Şimdi chip exists and is not the selected range (so it is seen); otherwise it scrolls to
// the selected chip as before.
export const opensAtStart = (ranges, range) => range !== NOW_RANGE_KEY && ranges.some(r => r.key === NOW_RANGE_KEY)

// The "when" of a live event's card and sheet: the time alone (Cyprus clock) when it started today, else the short day + time the sheet uses.
const pad2 = x => String(x).padStart(2, '0')
export function startedToday(e, now) {
  const s = ms(e?.start_date)
  if (s == null) return false
  const a = cyprusParts(new Date(s)), b = cyprusParts(now)
  return a.y === b.y && a.m === b.m && a.d === b.d
}
export function liveWhen(e, now, shortDay) {
  if (!startedToday(e, now)) return shortDay(e.start_date)
  const p = cyprusParts(new Date(e.start_date))
  return `${pad2(p.hh)}:${pad2(p.mm)}`
}

// An open event sheet for a nightlife event closes when the viewer stops being an adult (signed out, account switched).
export const sheetAfterAdultChange = (sheetEvent, adult) => (sheetEvent && !adult && isNightlifeEvent(sheetEvent) ? null : sheetEvent)

// The minute tick must change nothing visible unless something visibly changed: the screen keeps the previous composeMapNow result while
// this says "same", so the pins, the chip and the cards are not rebuilt or redrawn.
const sameIds = (a, b) => a.size === b.size && [...a].every(x => b.has(x))
const sameEvents = (a, b) => a.length === b.length && a.every((e, i) => e === b[i])
export const sameCompose = (a, b) => a === b || (!!a && !!b && a.range === b.range && a.freeAvail === b.freeAvail
  && a.chip.show === b.chip.show && a.chip.count === b.chip.count && a.chip.all === b.chip.all && a.chip.free === b.chip.free
  && sameIds(a.liveIds, b.liveIds) && sameEvents(a.live, b.live) && sameEvents(a.ranged, b.ranged)
  && sameVenues(a.pinVenues, b.pinVenues) && sameVenues(a.rangedVenues, b.rangedVenues))

// The small "Şimdi" / "Sıradaki" tag on a strip card: a venue's cards carry their lead tag; any other strip tags the live events, except
// in the Şimdi range where every card is live and a tag on each would say nothing.
export function stripTags({ cards, liveIds, range }) {
  const tags = {}
  if (cards) { for (const c of cards) if (c.tag) tags[c.event.id] = c.tag; return tags }
  if (range !== NOW_RANGE_KEY) for (const id of liveIds) tags[id] = 'now'
  return tags
}
