// Events organiser slice 3: what submit_event answered, as one decision for the screen. Pure and offline.
// submit_event returns { ok: true, state, used, limit } or { ok: false, code, ... }; a raised error (NOT_FOUND, NOT_EDITABLE, EVENTS_CLOSED,
// BANNED ...) arrives as an RPC error. Never a raw message: every outcome is an i18n key.
import { draftErrorKey } from './eventDraft'

// → { kind: 'sent', left, limit }            sent for review (left / limit only when the server gave a limit)
//   { kind: 'brake' }                        the daily brake: nothing sent
//   { kind: 'limit', limit }                 at the active-events limit: nothing sent
//   { kind: 'fields', missing }              the server found required fields the phone did not
//   { kind: 'unfixed', fields }              a fix request is not fully fixed yet
//   { kind: 'error', key }                   anything else, key = i18n key to show
export function sendOutcome(data, error) {
  if (error) return { kind: 'error', key: draftErrorKey(error) }
  if (!data || typeof data !== 'object') return { kind: 'error', key: 'evOrgErrGeneric' }
  if (data.ok === true) {
    const limit = Number.isFinite(Number(data.limit)) && data.limit != null ? Number(data.limit) : null
    const used = Number.isFinite(Number(data.used)) && data.used != null ? Number(data.used) : null
    return { kind: 'sent', limit, left: limit != null && used != null ? Math.max(limit - used, 0) : null }
  }
  switch (data.code) {
    case 'DAILY_BRAKE': return { kind: 'brake' }
    case 'LIMIT_REACHED': return { kind: 'limit', limit: Number.isFinite(Number(data.limit)) && data.limit != null ? Number(data.limit) : null }
    case 'FIELDS': return { kind: 'fields', missing: Array.isArray(data.missing) ? data.missing : [] }
    case 'FIX_INCOMPLETE': return { kind: 'unfixed', fields: Array.isArray(data.unfixed) ? data.unfixed : [] }
    case 'BLOCKED': return { kind: 'error', key: 'contentBlockedTerm' }
    case 'HINT_CONTACT': return { kind: 'error', key: 'evOrgVHintContact' }
    case 'PERFORMER_CONTACT': return { kind: 'error', key: 'evOrgPerfContact' }
    case 'PERFORMER_LENGTH': return { kind: 'error', key: 'evOrgPerfShort' }
    case 'GENRE_CATEGORY':
    case 'GENRE_INACTIVE': return { kind: 'error', key: 'evOrgGenreHint' }
    case 'PHOTO_MISSING':
    case 'PHOTO_UNREADABLE': return { kind: 'error', key: 'evOrgUploadFailed' }
    default: return { kind: 'error', key: 'evOrgErrGeneric' }
  }
}

// The i18n key naming a field of a fix request (the field names of private.event_field_hash, plus 'other').
const FIELD_KEY = {
  title: 'evOrgFTitle', description: 'evOrgAbout', category: 'evOrgFCategory', start: 'evOrgFStart', venue: 'evOrgFVenue', hint: 'evOrgVHint',
  price: 'evOrgFPrice', ticket: 'evOrgTicket', organiser: 'evOrgFOrganiser', poster: 'evOrgPhotosTitle', photos: 'evOrgPhotosTitle',
  performers: 'evOrgPerfRow', genre: 'evOrgGenreRow', other: 'evOrgFOther',
}
export const fixFieldKey = field => FIELD_KEY[field] ?? 'evOrgFOther'

// Where the form scrolls to for a fix field: the row key of the form ('photos' opens the photo sheet, null = nothing to scroll to).
const FIELD_ROW = { description: 'about', performers: 'performers', genre: 'genre', title: 'title', category: 'category', start: 'start', venue: 'venue', hint: 'venue', price: 'price', ticket: 'price', organiser: 'organiser' }
export const fixFieldRow = field => FIELD_ROW[field] ?? null
export const fixFieldOpensPhotos = field => field === 'poster' || field === 'photos'

// The form rows a fix request marks red: [title, start ...] keys used by the form's isMarked.
export const fixMarkedRows = (items, changed = []) => [...new Set((items ?? []).filter(i => !changed.includes(i?.field)).map(i => fixFieldRow(i?.field)).filter(Boolean))]

// ─── Screen 5, several items ─────────────────────────────────────────────────────────────────────────
// Fix items as request_event_fix stores them: { field, reason_key (preset, i18n key evOrgReason_<reason_key>), note (ONE free text, max 300), before_hash }.
const FIELD_ORDER = ['poster', 'photos', 'category', 'title', 'start', 'venue', 'hint', 'price', 'ticket', 'genre', 'performers', 'organiser', 'description', 'other']
const orderOf = f => { const i = FIELD_ORDER.indexOf(f); return i === -1 ? FIELD_ORDER.length : i }

// The items in the order of the page. A stable sort: two items of one field keep their order.
export const sortFixItems = items => (Array.isArray(items) ? items : []).map((it, i) => [it, i]).filter(([it]) => it && typeof it === 'object')
  .sort((a, b) => orderOf(a[0].field) - orderOf(b[0].field) || a[1] - b[1]).map(([it]) => it)

// What the person reads for an item: the preset reason (when the app has a text for its key), else the admin's own text, else '' (the caller shows
// the generic line). The admin's text (the "Diğer" item) is note_tr / note_en where the item has them: the reader's language if it is Turkish or
// English, then English, then Turkish, then the old single `note`. `has(key)` = the app has a text for that key; `tr(key)` = that text.
export function fixReasonText(item, has, tr, lang) {
  const key = item?.reason_key ? `evOrgReason_${item.reason_key}` : null
  if (key && has(key)) return tr(key)
  const pick = k => String(item?.[k] ?? '').trim()
  const own = lang === 'Turkish' ? pick('note_tr') : lang === 'English' ? pick('note_en') : ''
  return own || pick('note_en') || pick('note_tr') || pick('note')
}

// The reason on a removed row: the preset's text in the reader's language (admin_reason = a key of evOrgRemoveReason_*), or for 'other' the admin's own
// text (Turkish for a Turkish reader, else English, then the other one). '' when there is none (an older removal: the row shows only the note).
export function removeReasonText(raw, has, tr, lang) {
  const reason = String(raw?.admin_reason ?? '')
  if (!reason) return ''
  const key = `evOrgRemoveReason_${reason}`
  if (reason !== 'other' && has(key)) return tr(key)
  if (reason !== 'other') return ''
  const pick = k => String(raw?.[k] ?? '').trim()
  return lang === 'Turkish' ? pick('admin_note_tr') || pick('admin_note_en') : pick('admin_note_en') || pick('admin_note_tr')
}

// A comparable text of a form field as the server hashes it (private.event_field_hash): the same pieces, so "changed" means what the server means.
// f = the form's fields, photos = the saved photo paths. Used for dimming an item once the organiser changed its field; the server decides at send.
export function fixFieldValue(field, f, photos) {
  const x = f ?? {}
  const j = v => (v == null ? '' : String(v))
  switch (field) {
    case 'title': return j(x.title)
    case 'description': return j(x.description)
    case 'category': return j(x.category)
    case 'start': return `${j(x.start_date)}|${j(x.end_date)}`
    case 'venue': return x.place_id ? j(x.place_id) : [x.place_id, x.venue_name, x.latitude, x.longitude].map(j).join('|')
    case 'hint': return j(x.venue_hint)
    case 'price': return [x.is_free, x.price_amount, x.price_currency].map(j).join('|')
    case 'ticket': return j(x.ticket_url)
    case 'organiser': return j(x.organizer_name)
    case 'poster': return `${j((photos ?? [])[0])}|${JSON.stringify(x.poster_crop ?? null)}`
    case 'photos': return (photos ?? []).join(',')
    case 'performers': return JSON.stringify(x.performers ?? [])
    case 'genre': return j(x.music_genre)
    default: return ''
  }
}

// The first item still open (not changed; 'other' counts as done once ticked), or null.
export const nextOpenItem = (items, changed, otherFixed) =>
  sortFixItems(items).find(it => (it.field === 'other' ? !otherFixed : !(changed ?? []).includes(it.field))) ?? null
