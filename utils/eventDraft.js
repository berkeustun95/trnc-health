// Events organiser slice 2: the pure rules behind the add form (screens/EventFormScreen.js). No react-native import.
// Mirrors 20261290 on purpose: private.submission_problems (the missing keys), save_event_draft (the fields it accepts),
// private.hint_has_contact (Tarif) and public.event_submission_path_ok (the photo path). A change there is a change here.

export const TITLE_MIN = 3
export const TITLE_MAX = 120
export const ABOUT_MAX = 500
export const ORG_NAME_MIN = 2
export const ORG_NAME_MAX = 60
export const MAX_PHOTOS = 6
export const PHOTO_MAX_BYTES = 5 * 1024 * 1024   // the bucket's file_size_limit (5242880)
export const CURRENCIES = ['TRY', 'GBP', 'EUR']
export const CATEGORIES = ['music', 'nightlife', 'sports', 'arts', 'family', 'other']

const len = s => Array.from(String(s ?? '')).length
const clean = s => (typeof s === 'string' && s.trim() ? s.trim() : null)

// ─── What a draft still lacks ────────────────────────────────────────────────────────────────────────

// The keys private.submission_problems answers with, in its order: title, start | start_past, end, category, venue, price, organiser.
// `draft` has the columns of a my_event_submissions row. `organiserFallback`: the name the server would fall back to when the draft has
// none (the place's name from a hub, else the profile's organiser name). A Keşfet place is taken as valid here; the server checks it again.
export function missingFields(draft, now = new Date(), organiserFallback = null) {
  const d = draft ?? {}
  const out = []
  const title = clean(d.title)
  if (!title || len(title) < TITLE_MIN || len(title) > TITLE_MAX) out.push('title')
  const start = d.start_date ? Date.parse(d.start_date) : NaN
  const nowMs = now instanceof Date ? now.getTime() : Number(now)
  if (!Number.isFinite(start)) out.push('start')
  else if (start <= nowMs) out.push('start_past')
  if (d.end_date && Number.isFinite(start)) {
    const end = Date.parse(d.end_date)
    if (Number.isFinite(end) && end <= start) out.push('end')
  }
  if (!CATEGORIES.includes(d.category)) out.push('category')
  const typedVenue = clean(d.venue_name) && d.latitude != null && d.longitude != null
  if (!d.place_id && !typedVenue) out.push('venue')
  if (d.is_free == null || (d.is_free === false && !(Number(d.price_amount) > 0 && CURRENCIES.includes(d.price_currency)))) out.push('price')
  const name = clean(d.organizer_name) ?? clean(organiserFallback)
  if (!name || len(name) < ORG_NAME_MIN) out.push('organiser')
  return out
}

// The rows of the form that carry a mark: start, start_past and end all sit on the date row.
export function missingRows(missing) {
  const rows = []
  for (const k of missing ?? []) {
    const row = k === 'start_past' || k === 'end' ? 'start' : k
    if (!rows.includes(row)) rows.push(row)
  }
  return rows
}

// ─── What save_event_draft accepts ───────────────────────────────────────────────────────────────────

// Never fixed_other from this slice (performers and music_genre are in scope since run 4).
const SAVE_KEYS = ['title', 'description', 'category', 'start_date', 'end_date', 'place_id', 'venue_name', 'latitude', 'longitude',
  'venue_hint', 'is_free', 'price_amount', 'price_currency', 'ticket_url', 'organizer_name', 'poster_crop', 'photos', 'owner_place_id', 'performers', 'music_genre']

export function toSavePayload(changes) {
  const out = {}
  for (const k of SAVE_KEYS) {
    if (!changes || !Object.prototype.hasOwnProperty.call(changes, k) || changes[k] === undefined) continue
    const v = changes[k]
    if (k === 'performers') out[k] = Array.isArray(v) ? v.filter(x => typeof x === 'string').map(x => x.trim()).filter(Boolean) : []
    else if (k === 'music_genre') out[k] = clean(v)
    else out[k] = v instanceof Date ? v.toISOString() : v
  }
  return out
}

// ─── Music genre and performers: which categories show them, and the switch rule ─────────────────────

export const PERFORMERS_MAX = 10
export const PERFORMER_MIN = 2
export const PERFORMER_MAX = 60

// 20261290: GENRE_CATEGORY refuses a genre outside music / nightlife; performers sit on music, nightlife and arts (the plan's F1).
export function visibleExtraFields(category) {
  return {
    genre: category === 'music' || category === 'nightlife',
    performers: category === 'music' || category === 'nightlife' || category === 'arts',
  }
}

const cleanList = v => (Array.isArray(v) ? v.filter(x => typeof x === 'string' && x.trim()).map(x => x.trim()) : [])

// `obj` with the value of every field this category hides replaced by "none" (music_genre null, performers []). Only keys that are present are
// touched, so it works on a whole form and on a patch alike. A draft loaded with a hidden value and a phone copy that still holds one are cleaned
// with this; the saved draft never stores a value for a hidden field.
export function hideFor(category, obj) {
  const vis = visibleExtraFields(category)
  const out = { ...(obj ?? {}) }
  if (!vis.genre && Object.prototype.hasOwnProperty.call(out, 'music_genre')) out.music_genre = null
  if (!vis.performers && Object.prototype.hasOwnProperty.call(out, 'performers')) out.performers = []
  return out
}

// The fields that hold a value this category hides, as the patch that would clear them ({} when there are none).
export function hiddenValuePatch(category, fields) {
  const vis = visibleExtraFields(category)
  const out = {}
  if (!vis.genre && clean(fields?.music_genre)) out.music_genre = null
  if (!vis.performers && cleanList(fields?.performers).length) out.performers = []
  return out
}

// The category changes. In memory only (the form's own state, never AsyncStorage, never the server): a value a category hides is kept in `stash`
// while the form stays open, and comes back when a category that shows it is chosen again and the field is still empty.
// Returns { patch, stash }: `patch` is what to save with the new category (the same save carries null / [] for what is now hidden), `stash` the new memory.
export function applyCategorySwitch(prev, nextCategory, stash) {
  const vis = visibleExtraFields(nextCategory)
  const st = { music_genre: stash?.music_genre ?? null, performers: cleanList(stash?.performers) }
  const patch = { category: nextCategory }
  const genre = clean(prev?.music_genre)
  const perf = cleanList(prev?.performers)
  if (vis.genre) {
    if (!genre && st.music_genre) { patch.music_genre = st.music_genre; st.music_genre = null }
  } else {
    if (genre) st.music_genre = genre
    patch.music_genre = null
  }
  if (vis.performers) {
    if (!perf.length && st.performers.length) { patch.performers = st.performers; st.performers = [] }
  } else {
    if (perf.length) st.performers = perf
    patch.performers = []
  }
  return { patch, stash: st }
}

// The genre rows the picker offers: active ones only, in sort_order (ties by key).
export function activeGenres(rows) {
  return (Array.isArray(rows) ? rows : []).filter(r => r && r.is_active === true && typeof r.key === 'string')
    .sort((a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
}

// labels[lang] -> labels.Turkish -> labels.English; a blank string counts as missing. null when none reads.
export function genreLabel(labels, lang) {
  const pick = k => (labels && typeof labels[k] === 'string' && labels[k].trim() ? labels[k].trim() : null)
  return pick(lang) ?? pick('Turkish') ?? pick('English')
}

// A performer name typed in the form → { ok: true, name } or { ok: false, key } with the i18n key of the draft message. 2-60 characters (Array.from),
// no link or phone number (the same check as Tarif), no duplicate (case-insensitive), at most 10 in all.
export function checkPerformer(text, existing) {
  const name = String(text ?? '').trim().replace(/\s+/g, ' ')
  const n = len(name)
  if (n < PERFORMER_MIN || n > PERFORMER_MAX) return { ok: false, key: 'evOrgPerfShort' }
  if (hintHasContact(name)) return { ok: false, key: 'evOrgPerfContact' }
  const list = cleanList(existing)
  if (list.some(x => x.toLowerCase() === name.toLowerCase())) return { ok: false, key: 'evOrgPerfDup' }
  if (list.length >= PERFORMERS_MAX) return { ok: false, key: 'evOrgPerfShort' }
  return { ok: true, name }
}

// ─── Price ───────────────────────────────────────────────────────────────────────────────────────────

// "300 TL", "£15", "€20"; up to 2 decimals, no trailing ".00". null for anything that is not a price.
export function formatOrganiserPrice(amount, currency) {
  if (amount === null || amount === undefined || amount === '') return null
  const n = Number(amount)
  if (!Number.isFinite(n) || n <= 0 || n >= 10000000) return null
  const r = Math.round(n * 100) / 100
  const num = Number.isInteger(r) ? String(r) : r.toFixed(2)
  if (currency === 'TRY') return `${num} TL`
  if (currency === 'GBP') return `£${num}`
  if (currency === 'EUR') return `€${num}`
  return null
}

// What a person typed in the price box ("15", "15.5", "15,50") → a number, or null when it is not a usable price.
export function parsePriceInput(text) {
  const AR = '٠١٢٣٤٥٦٧٨٩', FA = '۰۱۲۳۴۵۶۷۸۹'
  const s = String(text ?? '').trim()
    .replace(/[٠-٩۰-۹]/g, ch => String(AR.includes(ch) ? AR.indexOf(ch) : FA.indexOf(ch)))
    .replace(/[,٫]/g, '.')
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(s)) return null
  const n = Number(s)
  return n > 0 ? n : null
}

export function isHttpsTicketUrl(s) {
  if (typeof s !== 'string' || s.length > 500 || !/^https:\/\//i.test(s)) return false
  try { return !!new URL(s).hostname } catch { return false }
}

// ─── Tarif (venue hint) ──────────────────────────────────────────────────────────────────────────────

// private.hint_has_contact: a web address, a handle, an e-mail, a messaging name, or 7 or more digits in ONE run (spaces, dashes, dots and
// brackets between the digits ignored). "2. kat", "No 15", "saat 21:30" pass.
const WEB = /(https?:|www\.|@|wa\.me|t\.me|bit\.ly|instagram|facebook|whatsapp|telegram|tiktok|snapchat|[a-z0-9]\.(com|net|org|edu|gov|info|biz|me|io|co|cy|tr|uk|eu|de|ru|gr|tv|ly|app|dev|xyz|shop|store|online|site|link|club)\b)/i
export function hintHasContact(text) {
  if (typeof text !== 'string' || !text) return false
  if (WEB.test(text)) return true
  const runs = text.match(/[0-9][\]0-9 ().[-]*/g) ?? []
  return runs.some(r => r.replace(/[^0-9]/g, '').length >= 7)
}

// ─── Photos ──────────────────────────────────────────────────────────────────────────────────────────

const EXT = { 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }
const PATH_NUM = /\/(\d{1,4})\.(jpg|jpeg|png|webp)$/

// <uid>/<submission>/<n>.<jpg|png|webp>, the shape event_submission_path_ok accepts. null when the type or the number cannot be stored.
export function photoPath(uid, submissionId, n, mime) {
  const ext = EXT[String(mime ?? '').toLowerCase()]
  if (!ext || !uid || !submissionId || !Number.isInteger(n) || n < 1 || n > 9999) return null
  return `${uid}/${submissionId}/${n}.${ext}`
}

// The next free file number in a submission's folder, counting every path already used (saved or still uploading / failed) and every number this form already tried (an aborted upload may have landed). null when 9999 are taken.
export function nextPhotoNumber(paths, triedNumbers = []) {
  const used = new Set(triedNumbers)
  for (const p of paths ?? []) {
    const m = typeof p === 'string' ? PATH_NUM.exec(p) : null
    if (m) used.add(Number(m[1]))
  }
  const max = used.size ? Math.max(...used) : 0
  if (max < 9999) return max + 1
  for (let n = 1; n <= 9999; n++) if (!used.has(n)) return n
  return null
}

// A path of THIS submission in the caller's own folder (a public URL of an edited event is not).
export function isOwnPhotoPath(p, uid, submissionId) {
  return typeof p === 'string' && p.startsWith(`${uid}/${submissionId}/`) && PATH_NUM.test(p)
}

// ─── Errors, never the raw message ───────────────────────────────────────────────────────────────────

// An RPC error → the i18n key to show. Reuses slice 1's keys where the sentence fits.
export function draftErrorKey(error) {
  const m = String(error?.message ?? '')
  if (m.includes('EVENTS_CLOSED')) return 'evOrgErrClosed'
  if (m.includes('ADULT_ONLY')) return 'evOrgAdultOnly'
  if (m.includes('BANNED')) return 'contentBannedUser'
  if (m.includes('BLOCKED')) return 'contentBlockedTerm'
  if (m.includes('TOO_MANY_DRAFTS')) return 'evOrgTooManyDrafts'
  if (m.includes('NOT_EDITABLE') || m.includes('PHOTOS_LOCKED')) return 'evOrgNotEditable'
  if (m.includes('NOT_FOUND') || m.includes('NOT_YOURS')) return 'evOrgDraftGone'
  if (/network|fetch|timeout|timed out|offline|connection/i.test(m)) return 'evOrgErrNet'
  return 'evOrgErrGeneric'   // BAD_FIELDS, AUTH_REQUIRED, anything unknown
}

// What Storage answered to an upload → 'duplicate' (409, or "Duplicate" / "already exists" in a 400 body: that file number is taken), 'refused' (403, or a row-level-security refusal in a 400 body: the draft is not the caller's, the switch is
// closed, the account is banned or under 18, or a folder cap is reached), 'too_big' (413), 'net' (no answer), 'other'.
export function classifyUploadFailure(status, bodyText = '') {
  const body = String(bodyText ?? '')
  if (!status) return 'net'
  if (status === 409 || /duplicate|already exists/i.test(body)) return 'duplicate'
  if (status === 413 || /exceeded the maximum allowed size/i.test(body)) return 'too_big'
  if (status === 403 || /row-level security/i.test(body)) return 'refused'
  return 'other'
}

// An upload failure kind ('refused' | 'too_big' | 'net' | 'duplicate' | 'other') → the i18n key to show.
export function uploadErrorKey(kind) {
  if (kind === 'refused') return 'evOrgUploadRefused'
  if (kind === 'too_big') return 'evOrgPhotoTooBig'
  if (kind === 'net') return 'evOrgErrNet'
  return 'evOrgUploadFailed'
}

// ─── A saved row → the form's fields ─────────────────────────────────────────────────────────────────

export const FORM_KEYS = ['title', 'description', 'category', 'start_date', 'end_date', 'place_id', 'venue_name', 'latitude', 'longitude',
  'venue_hint', 'is_free', 'price_amount', 'price_currency', 'ticket_url', 'organizer_name', 'poster_crop', 'music_genre']

// The numbers a draft's saved photo paths already use (seed for the form's tried-numbers set).
export function photoNumbers(paths) {
  const out = []
  for (const p of paths ?? []) {
    const m = typeof p === 'string' ? PATH_NUM.exec(p) : null
    if (m) out.push(Number(m[1]))
  }
  return out
}

// Local copies of drafts (@ada_event_draft_local:<uid>:<id>) are removed at sign-out and account deletion. The uid is then blocked from writing a copy
// again (a form that is still flushing at that moment must not bring it back) until a form opens for that uid again (allowLocalDrafts).
const clearedUids = new Set()
export const localDraftsAllowed = uid => !clearedUids.has(uid)
export const allowLocalDrafts = uid => { clearedUids.delete(uid) }
export async function clearLocalEventDrafts(uid) {
  if (!uid) return
  clearedUids.add(uid)
  try {
    const AsyncStorage = require('@react-native-async-storage/async-storage').default
    const prefix = `@ada_event_draft_local:${uid}:`
    const keys = (await AsyncStorage.getAllKeys()).filter(k => k.startsWith(prefix))
    if (keys.length) await AsyncStorage.multiRemove(keys)
  } catch { /* best effort */ }
}

export function fieldsFromRow(row) {
  const f = {}
  for (const k of FORM_KEYS) f[k] = row?.[k] ?? null
  if (f.price_amount != null) f.price_amount = Number(f.price_amount)
  if (f.latitude != null) f.latitude = Number(f.latitude)
  if (f.longitude != null) f.longitude = Number(f.longitude)
  f.performers = cleanList(row?.performers)
  return hideFor(f.category, f)
}
