// Etkinlikler feed views (events slice 1B, EVENTS_VIEWS): Popüler and Yeni eklenenler. Pure: no React Native, no network (the
// caller passes the rpc in), so scripts/test-event-views.mjs drives all of it in Node.
//
//   base set  = current events, minus ended, minus "missing from Gişe's feed", minus nightlife unless the viewer is 18+
//   Popüler   = base-set events that event_going_counts returned (it returns only 3 or more), most first
//   Yeni      = shows (same title + same place) with a date added in the last 14 days, newest first, one card per show
// Counts below 3 are never read, shown, logged or inferred: the rpc does not return them and this file ignores anything under 3.
import { foldEventText } from './eventSearch.js'
import { isEventOver } from './eventVisibility.js'

export const COUNT_CHUNK = 200            // event_going_counts reads only the first 200 ids it is given
export const MIN_POPULAR_COUNT = 3        // the rpc's own floor
export const MIN_POPULAR_EVENTS = 3       // the view appears once this many events have reached it
export const NEW_DAYS = 14
export const OFF_FEED_MS = 20 * 3600 * 1000   // private.event_off_sale: 20 h behind the newest Gişe sighting

// The one nightlife test: by category, or by venue (is_nightlife, set by 20261290's trigger; selected with the views columns).
export const isNightlifeEvent = e => e?.category === 'nightlife' || e?.is_nightlife === true

const ms = v => { const x = Date.parse(v); return Number.isFinite(x) ? x : null }

// Same rule as private.event_off_sale for a loaded list: a Gişe event whose last_seen_at is more than 20 h older than the newest
// Gişe last_seen_at among these rows. A missing last_seen_at is unknown, not off the feed. When the whole feed is stale the newest
// is stale too, so nothing is left out.
// Events 2C (EVENTS_GISE_HIDE_LIVE, passed in as `gisehide`): leaving Gişe's feed hides nothing; only a real hide does (the server drops
// hidden rows), so the set is empty. gisehide false = exactly the rule above.
export function offFeedIds(events, { gisehide = false } = {}) {
  if (gisehide) return new Set()
  let newest = null
  for (const e of events) if (e?.source === 'gisekibris') { const t = ms(e.last_seen_at); if (t != null && (newest == null || t > newest)) newest = t }
  const off = new Set()
  if (newest == null) return off
  for (const e of events) if (e?.source === 'gisekibris') { const t = ms(e.last_seen_at); if (t != null && t < newest - OFF_FEED_MS) off.add(e.id) }
  return off
}

export function baseSet(events, { now = new Date(), adult = false, gisehide = false } = {}) {
  const off = offFeedIds(events, { gisehide })
  return events.filter(e => !isEventOver(e, now) && !off.has(e.id) && (adult || !isNightlifeEvent(e)))
}

// 18+ for the views: a real signed-in account (guests are real sessions too, so is_anonymous is checked) whose birth date says adult.
// After a direct account switch the old profile is still in memory for a moment: its birth date counts only when profileUid is this account.
// `isAdult` is isAdultForOrder, passed in so this file stays free of the app's other imports.
export const viewerIsAdult = (session, profileUid, dob, isAdult) =>
  !!session?.user && session.user.is_anonymous !== true && profileUid === session.user.id && isAdult(dob) === true

// ─── Popüler ────────────────────────────────────────────────────────────────
export function chunkIds(ids, size = COUNT_CHUNK) {
  const out = []
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size))
  return out
}

// rpc(chunk) -> { data: [{ event_id, n }], error }. Any failure = null (the view is simply hidden, never an error screen).
export async function loadGoingCounts(ids, rpc) {
  const counts = new Map()
  try {
    const results = await Promise.all(chunkIds(ids).map(chunk => rpc(chunk)))
    for (const r of results) {
      if (!r || r.error) return null
      for (const row of r.data ?? []) if (row?.event_id != null && Number(row.n) >= MIN_POPULAR_COUNT) counts.set(row.event_id, Number(row.n))
    }
  } catch { return null }
  return counts
}

const byStart = (a, b) => (ms(a.start_date) ?? 0) - (ms(b.start_date) ?? 0) || String(a.id).localeCompare(String(b.id))

// The base-set events that have a count.
export const popularCandidates = (base, counts) => (counts ? base.filter(e => counts.has(e.id)) : [])
export const popularAvailable = (base, counts) => popularCandidates(base, counts).length >= MIN_POPULAR_EVENTS
// Highest first, ties by start date.
export const orderPopular = (events, counts) => events.slice().sort((a, b) => (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0) || byStart(a, b))

// ─── Yeni eklenenler ────────────────────────────────────────────────────────
export const showKey = e => `${foldEventText(e.title)}|${foldEventText(e.location)}`

// Over the whole base set: which shows have a date added in the last 14 days, and each show's newest created_at.
export function newShows(base, now = new Date()) {
  const keyOf = new Map(), newest = new Map()
  for (const e of base) {
    const k = showKey(e); keyOf.set(e.id, k)
    const c = ms(e.created_at)
    if (c != null && (!newest.has(k) || c > newest.get(k))) newest.set(k, c)
  }
  const cutoff = now.getTime() - NEW_DAYS * 24 * 3600 * 1000
  const keys = new Set([...newest].filter(([, c]) => c >= cutoff).map(([k]) => k))
  return { keyOf, newest, keys }
}
export const newAvailable = (base, now) => newShows(base, now).keys.size > 0
// The ids a Yeni view works on: every date of every new show (the old dates come back with the new one).
export const newCandidates = (base, idx) => base.filter(e => idx.keys.has(idx.keyOf.get(e.id)))

// `matching` = the candidates after search and filters. One card per show: the soonest matching date, with how many more
// matching dates it has; shows ordered by their newest created_at, ties by that card's start.
export function groupNew(matching, idx) {
  const groups = new Map()
  for (const e of matching) {
    const k = idx.keyOf.get(e.id) ?? showKey(e)
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k).push(e)
  }
  return [...groups].map(([k, list]) => {
    const dates = list.slice().sort(byStart)
    return { event: dates[0], more: dates.length - 1, dates, created: idx.newest.get(k) ?? 0 }
  }).sort((a, b) => b.created - a.created || byStart(a.event, b.event))
}

// İlçe numbers = cards in the list. `regionOf(e)` null = not counted. idx given (Yeni) = one per show and district, else one per event.
export function countByDistrict(events, regionOf, idx = null) {
  const counts = {}, seen = new Set()
  for (const e of events) {
    const r = regionOf(e)
    if (!r) continue
    if (idx) { const k = `${r}|${idx.keyOf.get(e.id) ?? showKey(e)}`; if (seen.has(k)) continue; seen.add(k) }
    counts[r] = (counts[r] ?? 0) + 1
  }
  return counts
}

// What the screen shows: the open view narrows the searched list, then the filters, then Ücretsiz, and only then the view's own order
// (Popüler) or grouping (Yeni), so a card never shows a date outside the filters. 'all' = the searched list, filtered, in its own order.
// The open "+N dates" list, found by any date it was opened with, so it stays when its first date ends.
export const openDateIds = (datesById, opened) =>
  (opened && Object.values(datesById ?? {}).find(ids => ids.some(id => opened.includes(id)))) || []

export function composeView({ searched, view = 'all', base = [], counts = null, idx = null, categoryOk, dateOk, regionOf, district = null, freeOnly = false, isFree }) {
  const ids = view === 'all' ? null : new Set((view === 'popular' ? popularCandidates(base, counts) : newCandidates(base, idx)).map(e => e.id))
  const pool = (ids ? searched.filter(e => ids.has(e.id)) : searched).filter(e => categoryOk(e) && dateOk(e))
  const unfree = pool.filter(e => !district || regionOf(e) === district)
  let filtered = freeOnly ? unfree.filter(isFree) : unfree
  let datesById = null   // Yeni: card id -> all its matching dates, soonest first, when there is more than one
  if (view === 'popular') filtered = orderPopular(filtered, counts)
  if (view === 'new') {
    const groups = groupNew(filtered, idx)
    filtered = groups.map(g => g.event)
    datesById = Object.fromEntries(groups.filter(g => g.more > 0).map(g => [g.event.id, g.dates.map(e => e.id)]))
  }
  // İlçe is counted under the OTHER active filters, so no choice leads to an empty list.
  const districtCounts = countByDistrict(freeOnly ? pool.filter(isFree) : pool, regionOf, view === 'new' ? idx : null)
  return { filtered, datesById, freeAvailable: unfree.some(isFree), districtCounts }
}

// ─── The row ────────────────────────────────────────────────────────────────
// List-driven: a later slice adds a view by adding an entry here. Tümü is always first. Fewer than two = no row.
export function availableViews({ popular, fresh }) {
  const views = ['all']
  if (popular) views.push('popular')
  if (fresh) views.push('new')
  return views
}
export const effectiveView = (active, views) => (views.includes(active) ? active : 'all')
