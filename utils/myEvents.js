// Etkinliklerim (events organiser, slice 1): turns my_event_submissions() into the three lists and the row facts the screen
// shows. Pure and offline (no react-native import). Famagusta time throughout.
import { eventListedUntil } from './eventVisibility'
import { dateLocale } from '../constants/i18n'

const TZ = 'Asia/Famagusta'
const DAY = 24 * 60 * 60 * 1000
export const DRAFT_KEEP_DAYS = 30
export const DRAFT_WARN_DAYS = 7
const REPEAT_WINDOW_DAYS = 8

// Famagusta wall clock of an instant: { y, m, d, hh, mm }, or null when unreadable.
export function famagustaParts(value) {
  const ms = value instanceof Date ? value.getTime() : Date.parse(value)
  if (!Number.isFinite(ms)) return null
  try {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(ms))
    const get = k => Number(parts.find(p => p.type === k)?.value)
    const r = { y: get('year'), m: get('month'), d: get('day'), hh: get('hour') % 24, mm: get('minute') }
    if (Object.values(r).every(Number.isFinite)) return r
  } catch { /* fixed +03:00 below */ }
  const t = new Date(ms + 3 * 60 * 60 * 1000)
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(), hh: t.getUTCHours(), mm: t.getUTCMinutes() }
}

const pad = n => String(n).padStart(2, '0')

// The calendar day an event belongs to: 00:00-04:59 counts as the night before. { y, m, d } or null.
export function eventDay(iso) {
  const p = famagustaParts(iso)
  if (!p) return null
  const x = new Date(Date.UTC(p.y, p.m - 1, p.d - (p.hh < 5 ? 1 : 0)))
  return { y: x.getUTCFullYear(), m: x.getUTCMonth() + 1, d: x.getUTCDate() }
}

export const dayNumber = iso => { const d = eventDay(iso); return d ? String(d.d) : null }
export const monthKey = iso => { const d = eventDay(iso); return d ? `${d.y}-${pad(d.m)}` : null }

// "Mon" / "Pzt": short weekday of the event's own day, in the reader's language.
export function weekdayShort(iso, lang) {
  const d = eventDay(iso)
  if (!d) return ''
  try { return new Date(Date.UTC(d.y, d.m - 1, d.d, 12)).toLocaleDateString(dateLocale(lang), { weekday: 'short', timeZone: 'UTC' }) } catch { return '' }
}

// "December 2026" for a monthKey.
export function monthTitle(key, lang) {
  const [y, m] = key.split('-').map(Number)
  try { return new Date(Date.UTC(y, m - 1, 1, 12)).toLocaleDateString(dateLocale(lang), { month: 'long', year: 'numeric', timeZone: 'UTC' }) } catch { return key }
}

// "20:00" (Famagusta clock), or '' when unreadable.
export function timeLabel(iso) {
  const p = famagustaParts(iso)
  return p ? `${pad(p.hh)}:${pad(p.mm)}` : ''
}

// "Sat, 12 Dec · 20:00" (Famagusta clock), or '' when unreadable.
export function dateLineOf(iso, lang) {
  const p = famagustaParts(iso)
  if (!p) return ''
  let day = ''
  try { day = new Date(Date.parse(iso)).toLocaleDateString(dateLocale(lang), { weekday: 'short', day: 'numeric', month: 'short', timeZone: TZ }) } catch { /* time only */ }
  return [day, timeLabel(iso)].filter(Boolean).join(' · ')
}

// "12 Dec" in the reader's language (British order in English), from a plain { y, m, d }.
function shortDate({ y, m, d }, lang) {
  try { return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString(dateLocale(lang), { day: 'numeric', month: 'short', timeZone: 'UTC' }) } catch { return `${d}/${m}` }
}

// ─── Drafts ─────────────────────────────────────────────────────────────────────────────────────────

// How many of title, category, start_date, venue and price a draft still lacks.
export function missingCount(sub) {
  let n = 0
  if (!String(sub?.title ?? '').trim()) n++
  if (!sub?.category) n++
  if (!sub?.start_date) n++
  if (!sub?.place_id && !String(sub?.venue_name ?? '').trim()) n++
  const priced = sub?.is_free === true || (sub?.is_free === false && sub?.price_amount != null)
  if (!priced) n++
  return n
}

// null (nothing to say yet), 'today', or the short date the draft goes. last_touched_at + 30 days, Famagusta days.
export function draftDeleteInfo(lastTouchedAt, lang, now = new Date()) {
  const touched = famagustaParts(lastTouchedAt)
  const today = famagustaParts(now)
  if (!touched || !today) return null
  const goes = new Date(Date.UTC(touched.y, touched.m - 1, touched.d + DRAFT_KEEP_DAYS))
  const left = Math.round((goes.getTime() - Date.UTC(today.y, today.m - 1, today.d)) / DAY)
  if (left <= 0) return { today: true }
  if (left > DRAFT_WARN_DAYS) return null
  return { date: shortDate({ y: goes.getUTCFullYear(), m: goes.getUTCMonth() + 1, d: goes.getUTCDate() }, lang) }
}

// ─── The three lists ────────────────────────────────────────────────────────────────────────────────

// One row per event or submission. `kind` decides the status line:
//   draft | pending | needs_fix | live | hidden | cancelled | removed | past
// `edit` is the waiting edit submission of an event (looked up in the same list), or null.
function rowOf(raw, editsById) {
  if (raw.type === 'event') {
    const edit = raw.edit_submission_id ? editsById.get(raw.edit_submission_id) ?? null : null
    return { key: `e:${raw.id}`, type: 'event', kind: raw.status, raw, edit, startIso: raw.start_date ?? null }
  }
  return { key: `s:${raw.id}`, type: 'submission', kind: raw.state === 'removed' ? 'removed' : raw.state, raw, edit: null, startIso: raw.start_date ?? null }
}

const ms = iso => { const v = Date.parse(iso); return Number.isFinite(v) ? v : null }

// rows = my_event_submissions() as returned. Edit submissions are never rows of their own.
export function buildLists(rows, now = new Date()) {
  const list = Array.isArray(rows) ? rows : []
  const editsById = new Map(list.filter(r => r?.type === 'submission' && r.kind === 'edit').map(r => [r.id, r]))
  const upcoming = [], drafts = [], past = []
  for (const raw of list) {
    if (!raw || (raw.type !== 'event' && raw.type !== 'submission')) continue
    if (raw.type === 'submission' && raw.kind === 'edit') continue
    const row = rowOf(raw, editsById)
    if (row.type === 'submission') {
      if (row.kind === 'draft') drafts.push(row)
      else if (row.kind === 'pending' || row.kind === 'needs_fix') upcoming.push(row)
      else if (row.kind === 'removed') past.push(row)
      continue
    }
    if (row.kind === 'live') upcoming.push(row)
    else if (row.kind === 'hidden') {
      const until = eventListedUntil(raw)
      ;(until && until.getTime() > now.getTime() ? upcoming : past).push(row)
    } else if (row.kind === 'past' || row.kind === 'cancelled' || row.kind === 'removed') past.push(row)
  }
  const byDate = (a, b) => (ms(a.startIso) ?? Infinity) - (ms(b.startIso) ?? Infinity)
  upcoming.sort(byDate)
  drafts.sort((a, b) => {   // no date first, then by date
    const x = ms(a.startIso), y = ms(b.startIso)
    if (x == null || y == null) return (x == null ? 0 : 1) - (y == null ? 0 : 1)
    return x - y
  })
  past.sort((a, b) => byDate(b, a))
  return { upcoming, drafts, past }
}

// [{ key: '2026-12' | null, rows }] in the order given; a row without a date goes to the leading null group.
export function groupByMonth(rows) {
  const groups = []
  for (const r of rows) {
    const k = r.startIso ? monthKey(r.startIso) : null
    const last = groups[groups.length - 1]
    if (last && last.key === k) last.rows.push(r)
    else groups.push({ key: k, rows: [r] })
  }
  return groups
}

const normTitle = s => String(s ?? '').trim().toLowerCase()

// The most recent event that ended within the last 8 days, unless an upcoming or draft row already has its title. null if none.
export function repeatCandidate(lists, now = new Date()) {
  const taken = new Set([...lists.upcoming, ...lists.drafts].map(r => normTitle(r.raw.title)).filter(Boolean))
  let best = null, bestEnd = -Infinity
  for (const r of lists.past) {
    if (r.type !== 'event' || r.kind !== 'past' || !normTitle(r.raw.title)) continue
    const until = eventListedUntil(r.raw)
    if (!until) continue
    const age = now.getTime() - until.getTime()
    if (age < 0 || age > REPEAT_WINDOW_DAYS * DAY) continue
    if (until.getTime() > bestEnd) { best = r; bestEnd = until.getTime() }
  }
  if (!best || taken.has(normTitle(best.raw.title))) return null
  return best
}

// ─── Row facts ──────────────────────────────────────────────────────────────────────────────────────

// The submission whose fix list the row shows: the new submission itself, or the waiting edit of a live event.
export function fixSource(row) {
  const sub = row.type === 'submission' ? row.raw : row.edit
  return sub && sub.state === 'needs_fix' ? sub : null
}

export function fixItems(row) {
  const src = fixSource(row)
  return Array.isArray(src?.fix_items) ? src.fix_items : []
}

// "time · venue", skipping what is missing.
export function metaLine(row) {
  const raw = row.raw
  const venue = String(raw.venue_name ?? '').trim()
  return [row.startIso ? timeLabel(row.startIso) : '', venue].filter(Boolean).join(' · ')
}

// Name initials: up to two letters.
export function initialsOf(name) {
  const words = String(name ?? '').trim().split(/\s+/).filter(Boolean)
  return words.slice(0, 2).map(w => Array.from(w)[0].toUpperCase()).join('')
}

// First private path of a submission's photos, or null.
export const firstPhoto = raw => (Array.isArray(raw?.photos) && raw.photos.length ? raw.photos[0] : null)

// An organiser event's public poster organiser/<submission>/<file> has its private copy at <author>/<submission>/<file> (privateOf in
// utils/organiserReviewPhotos.js). The row does not name the author, so the signed-in account's own path is used, as Kopyala does: a place event
// another member added falls back to the public link, and to the placeholder once that has moved.
export function eventPrivatePoster(raw, uid) {
  const url = Array.isArray(raw?.images) ? raw.images[0] : null
  if (!uid || typeof url !== 'string') return null
  const m = url.split('?')[0].match(/\/event-images\/organiser\/([0-9a-f-]{36}\/[^/]+)$/i)
  return m ? `${uid}/${m[1]}` : null
}

// What a row can do besides open: the actions its sheet offers (events organiser slice 3). A live event: edit (start_event_edit), cancel, copy; a past
// one: copy. Rows of a draft, a waiting or a fix-requested submission open their own screen instead (no sheet), and a live event with an edit
// waiting opens that edit. Hidden, removed and cancelled rows are not tappable (Berke, 19 Dec). Sample rows of the Preview switches (raw.preview) never have actions.
export function rowActions(row) {
  if (!row || row.raw?.preview) return []
  if (row.type === 'event') {
    if (row.kind === 'live') return ['edit', 'cancel', 'copy']
    if (row.kind === 'past') return ['copy']
  }
  return []
}

// 'open' = the row opens its submission (draft form / screen 4 / screen 5), 'sheet' = the actions sheet, null = nothing.
export function rowTap(row) {
  if (!row || row.raw?.preview) return null
  if (row.type === 'submission' && ['draft', 'pending', 'needs_fix'].includes(row.kind)) return 'open'
  if (row.type === 'event' && row.kind === 'live' && row.edit) return 'open'
  return rowActions(row).length ? 'sheet' : null
}
