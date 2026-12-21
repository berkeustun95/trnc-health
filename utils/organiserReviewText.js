// Events organiser slice 4 (admin review): the English admin texts and small rules the screens A1-A6 share. Pure, no react-native import.
// Organiser-facing wording is NOT here: it lives in constants/i18n.js (evOrgReason_*, evOrgRemoveReason_*, evOrgPush*).
import { t } from '../constants/i18n'

const TZ = 'Asia/Famagusta'
export const MAX_FIX_ITEMS = 8

// ─── A3: the fields and their preset reasons ─────────────────────────────────────────────────────────────
export const FIX_FIELDS = [
  { key: 'title', label: 'Title', reasons: ['title_unclear'] },
  { key: 'start', label: 'Date and time', reasons: ['time_wrong'] },
  { key: 'venue', label: 'Venue', reasons: ['venue_wrong'] },
  { key: 'hint', label: 'How to find it', reasons: ['hint_unclear'] },
  { key: 'price', label: 'Price', reasons: ['price_wrong'] },
  { key: 'poster', label: 'Poster', reasons: ['poster_unclear', 'poster_rules'] },
  { key: 'category', label: 'Category', reasons: ['category_wrong'], more: true },
  { key: 'ticket', label: 'Ticket link', reasons: ['ticket_link'], more: true },
  { key: 'organiser', label: 'Organiser name', reasons: ['organiser_name'], more: true },
  { key: 'photos', label: 'Photos', reasons: ['photos_unclear'], more: true },
  { key: 'description', label: 'Description', reasons: ['description_unclear', 'text_rules'], more: true },
  { key: 'genre', label: 'Music genre', reasons: ['genre_wrong'], more: true },
  { key: 'performers', label: 'Performers', reasons: ['performers_wrong'], more: true },
  { key: 'other', label: 'Other', reasons: [] },
]
export const fixField = key => FIX_FIELDS.find(f => f.key === key)
export const reasonLabel = key => t(`evOrgReason_${key}`, 'English')

// sel = { fields: [key, ...] in the order picked, reasons: { field: reasonKey }, other: { tr, en } }
export const emptyFixSelection = () => ({ fields: [], reasons: {}, other: { tr: '', en: '' } })

export function toggleFixField(sel, key) {
  if (sel.fields.includes(key)) {
    const { [key]: _gone, ...reasons } = sel.reasons
    return { ...sel, fields: sel.fields.filter(f => f !== key), reasons }
  }
  if (sel.fields.length >= MAX_FIX_ITEMS) return sel
  const f = fixField(key)
  const reasons = f && f.reasons.length === 1 ? { ...sel.reasons, [key]: f.reasons[0] } : sel.reasons
  return { ...sel, fields: [...sel.fields, key], reasons }
}
export const setFixReason = (sel, key, reason) => ({ ...sel, reasons: { ...sel.reasons, [key]: reason } })

// The send button works only when every picked field has a reason (Other: both texts written).
export function fixSelectionReady(sel) {
  if (!sel.fields.length || sel.fields.length > MAX_FIX_ITEMS) return false
  return sel.fields.every(k => (k === 'other'
    ? sel.other.tr.trim().length > 0 && sel.other.en.trim().length > 0 && sel.other.tr.trim().length <= 300 && sel.other.en.trim().length <= 300
    : !!sel.reasons[k]))
}
export function buildFixItems(sel) {
  return sel.fields.map(k => (k === 'other'
    ? { field: 'other', reason_key: 'other', note_tr: sel.other.tr.trim(), note_en: sel.other.en.trim() }
    : { field: k, reason_key: sel.reasons[k] }))
}
export const FIX_BLOCKED_LINE = 'Pick a reason for each field, or write both texts for Other.'

// ─── A4: removal reasons (keys match remove_event) ───────────────────────────────────────────────────────
export const REMOVE_REASONS = [
  { key: 'spam', label: 'The same event was sent again and again' },
  { key: 'not_real', label: 'Doesn’t look like a real event' },
  { key: 'not_allowed', label: 'Doesn’t follow ADA’s rules' },
  { key: 'duplicate', label: 'Already on ADA' },
  { key: 'poster_rules', label: 'Poster breaks the rules' },
  { key: 'other', label: 'Other' },
]
export function removeFormReady(f) {
  const ok = v => String(v ?? '').trim().length > 0 && String(v).trim().length <= 300
  if (!REMOVE_REASONS.some(r => r.key === f.reason)) return false
  return f.reason === 'other' ? ok(f.note_tr) && ok(f.note_en) : ok(f.note)
}

// ─── dates and amounts ───────────────────────────────────────────────────────────────────────────────────
function parts(iso, opts) {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return null
  return new Intl.DateTimeFormat('en-GB', { timeZone: TZ, ...opts }).format(new Date(ms))
}
export const dayText = iso => parts(iso, { weekday: 'short', day: 'numeric', month: 'short' })?.replace(',', '') ?? ''
export const timeText = iso => parts(iso, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) ?? ''
export const shortDate = iso => parts(iso, { day: 'numeric', month: 'short' }) ?? ''
export const whenLine = (startIso, venue) => [dayText(startIso) && timeText(startIso) ? `${dayText(startIso)} · ${timeText(startIso)}` : null, venue || null].filter(Boolean).join(' · ')

export function agoText(iso, now = Date.now()) {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return ''
  const min = Math.max(0, Math.round((now - ms) / 60000))
  if (min < 60) return `${Math.max(min, 1)} min ago`
  if (min < 60 * 24) return `${Math.round(min / 60)} h ago`
  return `${Math.round(min / 1440)} d ago`
}
export function startsInHours(iso, now = Date.now()) {
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? Math.max(0, Math.ceil((ms - now) / 3600000)) : null
}
// "Starts in 3 h", or "Already started" when the start has passed (the queue still holds it until a decision).
export function startsLabel(iso, now = Date.now()) {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return null
  return ms <= now ? 'Already started' : `Starts in ${startsInHours(iso, now)} h`
}
// A long event name inside a sheet title: cut, with the closing quote kept by the caller.
export const clipTitle = (title, max = 40) => {
  const t = String(title ?? '')
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t
}
export function sentAgainText(iso, now = Date.now()) {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return ''
  const today = parts(now, { day: 'numeric', month: 'numeric', year: 'numeric' }) === parts(ms, { day: 'numeric', month: 'numeric', year: 'numeric' })
  return today ? `today ${timeText(ms)}` : `${shortDate(ms)} ${timeText(ms)}`
}

// ─── A1 / A2: what changed against the live version (an edit), and the previous fix list ─────────────────
const same = (a, b) => (a ?? null) === (b ?? null)
const sameTime = (a, b) => (a == null && b == null) || Date.parse(a) === Date.parse(b)
export function changedFields(item) {
  const l = item?.live
  if (!l) return []
  const out = []
  if (!same(item.title, l.title)) out.push('title')
  if (!same(item.description, l.description)) out.push('description')
  if (!same(item.category, l.category)) out.push('category')
  if (!sameTime(item.start_date, l.start_date) || !sameTime(item.end_date, l.end_date)) out.push('time')
  if (!same(item.venue_name, l.venue_name)) out.push('venue')
  if (!same(item.venue_hint, l.venue_hint)) out.push('how to find it')
  if (!!item.is_free !== !!l.is_free || !same(item.price_amount, l.price_amount) || !same(item.price_currency, l.price_currency)) out.push('price')
  if (!same(item.ticket_url, l.ticket_url)) out.push('ticket link')
  if (JSON.stringify(item.photos ?? []) !== JSON.stringify(l.images ?? [])) out.push('photos')
  if (JSON.stringify(item.performers ?? []) !== JSON.stringify(l.performers ?? [])) out.push('performers')
  if (!same(item.music_genre, l.music_genre)) out.push('genre')
  return out
}

export const FIELD_NAMES = Object.fromEntries(FIX_FIELDS.map(f => [f.key, f.label]))
// "k of n fixed": an item counts as fixed when its field changed since the fix was asked; 'other' (changed = null) counts as marked fixed.
export function fixedCount(items) {
  const list = Array.isArray(items) ? items : []
  return { k: list.filter(i => i.changed !== false).length, n: list.length }
}
// "{field}: {reason}" of a previous fix item (reason = the English preset text, Other = note_en).
export function prevFixLine(it) {
  const name = FIELD_NAMES[it?.field] ?? 'Other'
  const reason = it?.reason_key && it.reason_key !== 'other' ? reasonLabel(it.reason_key) : String(it?.note_en ?? '').trim()
  return `${name}: ${reason}`
}
export const prevFixChanged = it => (it?.field === 'other' ? 'Marked fixed' : it?.changed === true ? 'Changed' : 'Not changed')

// A2 "New poster": an edit whose first photo is not the live one, or a resend whose previous 'poster' fix item has changed.
export function posterChanged(item) {
  if (item?.kind === 'edit' && item.live && (item.photos?.[0] ?? null) !== (item.live.images?.[0] ?? null)) return true
  return item?.resent === true && Array.isArray(item.prev_fix_items) && item.prev_fix_items.some(it => it?.field === 'poster' && it.changed === true)
}

export const CARD_TAGS = { new: 'New', edit: 'Change to a live event', resent: 'Sent again after a fix' }
export function cardTags(item) {
  const tags = []
  if (item?.kind === 'edit') tags.push(CARD_TAGS.edit)
  if (item?.resent === true) tags.push(CARD_TAGS.resent)
  if (!tags.length) tags.push(CARD_TAGS.new)
  return tags
}
export function cardLines(item, now = Date.now()) {
  const lines = [item.title, whenLine(item.start_date, item.venue_name)]
  if (item.kind === 'edit') {
    const ch = changedFields(item)
    lines.push(`Changed: ${ch.length ? ch.join(', ') : 'details'} · live version stays up`)
  } else {
    const who = item.owner_place_name || item.organizer_name || ''
    const { k, n } = fixedCount(item.prev_fix_items)
    lines.push([who, item.owner_place_name ? 'linked place' : 'not linked', item.resent === true ? `${k} of ${n} fixed` : `sent ${agoText(item.submitted_at, now)}`].filter(Boolean).join(' · '))
  }
  return lines
}

// Report reasons as the admin reads them (content_reports.reason keys).
const REPORT_LABELS = { offensive: 'Not appropriate', false_info: 'Misleading or false', spam: 'Spam', harassment: 'Harassment', prohibited_item: 'Prohibited item', other: 'Other' }
export const reportReason = key => REPORT_LABELS[key] ?? String(key ?? '').replace(/_/g, ' ').replace(/^./, c => c.toUpperCase())
