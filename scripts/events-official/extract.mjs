// Dates, times and venues out of free text (Girne posts, EUL pages, CIU info blocks). Pure functions, no I/O.
// Everything works on searchFold()ed text (ASCII-ish, one space), so "12 ARALIK’TA" and "12 Aralık" read the same.
// TRNC clock = Cyprus time: Europe/Nicosia, EET +02:00 in winter and EEST +03:00 in summer (nicosia.mjs), the same zone
// the app compares days in. NOT a fixed UTC+3 (the older Duyurular comment is outdated and nothing here relies on it).

import { searchFold } from '../../utils/searchFold.js'
import { validDate } from '../duyurular/lib/text.mjs'
import { wallToInstant, ymdOf, dayKey } from './nicosia.mjs'

export const fold = searchFold

const MONTH_NAMES = ['ocak', 'subat', 'mart', 'nisan', 'mayis', 'haziran', 'temmuz', 'agustos', 'eylul', 'ekim', 'kasim', 'aralik']
const MONTH_EN = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
const MONTH_ALT = `(?:${[...MONTH_NAMES, ...MONTH_EN].join('|')})`
const PROPER_NOUN_AFTER = /^\s*(?:ilkokul|ortaokul|lise|stadyum|okul|kolej|meydan|cadde|sokak|bulvar|park|camii|mahalle)/
const monthOf = w => { const i = MONTH_NAMES.indexOf(w); return i >= 0 ? i : MONTH_EN.indexOf(w) }

// A date written with a day and a month name, an optional year, an optional range ("26 Ekim–1 Kasım", "5–7 Aralık"),
// or numerically (12.12.2026, 12/12/2026, 2026-12-12). Returns [{ m, d, y|null }] in text order, no duplicates.
export function findDates(text) {
  const t = fold(text)
  const out = []
  const push = (m, d, y) => { if (!out.some(o => o.m === m && o.d === d && o.y === y)) out.push({ m, d, y }) }
  // range: "26 ekim - 1 kasim [2026]" and "5 - 7 aralik [2026]"
  const range = new RegExp(`(\\d{1,2})(?:\\s+(${MONTH_ALT}))?\\s*[–—-]\\s*(\\d{1,2})\\s+(${MONTH_ALT})(?![a-z])(?:\\s+(\\d{4}))?`, 'g')
  const spans = []
  let r
  while ((r = range.exec(t))) {
    const m2 = monthOf(r[4]), m1 = r[2] ? monthOf(r[2]) : m2, y = r[5] ? +r[5] : null
    push(m1, +r[1], y); push(m2, +r[3], y)
    spans.push([r.index, r.index + r[0].length])
  }
  const single = new RegExp(`(\\d{1,2})\\s+(${MONTH_ALT})(?![a-z])(?:\\s+(\\d{4}))?`, 'g')
  let s
  while ((s = single.exec(t))) {
    if (spans.some(([a, b]) => s.index >= a && s.index < b)) continue
    // "23 Nisan İlkokulu", "20 Temmuz Stadyumu": a national-day name inside a proper noun, not a date.
    if (!s[3] && PROPER_NOUN_AFTER.test(t.slice(s.index + s[0].length))) continue
    push(monthOf(s[2]), +s[1], s[3] ? +s[3] : null)
  }
  const num = /(?<!\d)(\d{1,2})[./](\d{1,2})[./](\d{4})(?!\d)/g
  let n
  while ((n = num.exec(t))) push(+n[2] - 1, +n[1], +n[3])
  const iso = /(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g
  let i
  while ((i = iso.exec(t))) push(+i[2] - 1, +i[3], +i[1])
  return out.filter(o => o.m >= 0)
}

// A year-less date is read against the date the post was published: an announcement is not about the past, so a
// month/day more than 14 days BEFORE the publish date means next year (and more than 150 days after it means no date).
// Returns {y,m,d} or null.
export function resolveDate({ m, d, y }, published) {
  if (y) return validDate(y, m, d)
  const ref = ymdOf(published)
  const refMs = wallToInstant(ref).getTime()
  let v = validDate(ref.y, m, d)
  if (v && wallToInstant(v).getTime() < refMs - 14 * 86400e3) v = validDate(ref.y + 1, m, d)
  // A year-less date is trusted only inside [publish - 14 d, publish + 150 d]; further out it is a guess, so no date.
  return v && wallToInstant(v).getTime() <= refMs + 150 * 86400e3 ? v : null
}

// One clock time, or null. Colon times anywhere; dot times only after "saat" (12.12.2026 is a date).
// Two different times in the text = ambiguous = null (the caller then keeps the day only).
export function findTime(text) {
  const t = fold(text)
  const found = new Set()
  for (const m of t.matchAll(/(?<![\d.:])(\d{1,2}):(\d{2})(?!\d)/g)) found.add(`${m[1].padStart(2, '0')}:${m[2]}`)
  for (const m of t.matchAll(/saat\s*:?\s*(\d{1,2})[.:](\d{2})(?!\d)/g)) found.add(`${m[1].padStart(2, '0')}:${m[2]}`)
  const ok = [...found].filter(x => +x.slice(0, 2) < 24 && +x.slice(3) < 60)
  return ok.length === 1 ? ok[0] : null
}

export const ymdKey = ({ y, m, d }) => `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`

// Instant for a Nicosia wall-clock day + optional "HH:MM". Without a time: local 00:00 Europe/Nicosia, flagged dayOnly by the
// caller (the app hides the time of an official row at local 00:00, so a date-only item shows its day and no clock).
export function trncInstant(ymd, hhmm) {
  const [h, mi] = hhmm ? hhmm.split(':').map(Number) : [0, 0]
  return wallToInstant(ymd, h, mi)
}

// The Europe/Nicosia calendar day of an instant, as 'YYYY-MM-DD'.
export const trncDay = dayKey

// "Yer: …" / "Venue: …" label lines. Cut at the next label so a one-line block ("Saat: 12:00 Yer: X Düzenleyen: Y") works.
const LABEL_STOP = /\s+(?:düzenleyen|duzenleyen|organized by|organised by|konuşmacılar|konusmacilar|speakers?|saat|time|tarih|date|bilgi|detaylı|detayli|son başvuru|son basvuru)\b\s*:?/i
export function labelVenue(text) {
  for (const line of String(text).split(/\n/)) {
    const m = line.match(/(?:^|\s)(?:yer|mekan|mekân|venue|location)\s*:\s*(.+)$/i)
    if (!m) continue
    const v = m[1].split(LABEL_STOP)[0].replace(/[\s.,;:–-]+$/, '').trim()
    if (v.length >= 3 && v.length <= 90) return v
  }
  return null
}

// Known venue names inside free text: longest name first, no overlaps, whole-word on folded text.
// `names` = [{ name, town }]. Returns the distinct matched entries (in text order).
export function findKnownVenues(text, names) {
  let t = ` ${fold(text)} `
  const hits = []
  for (const v of [...names].sort((a, b) => fold(b.name).length - fold(a.name).length)) {
    const f = fold(v.name)
    if (!f) continue
    const re = new RegExp(`(?<![a-z0-9])${f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z0-9])`)
    const m = re.exec(t)
    if (!m) continue
    hits.push({ ...v, at: m.index })
    t = t.slice(0, m.index) + ' '.repeat(f.length) + t.slice(m.index + f.length)
  }
  return hits.sort((a, b) => a.at - b.at)
}

// First sentence(s) of plain text, at most 280 characters, cut on a word boundary. No full text is ever stored.
export function summaryOf(text, max = 280) {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (!t) return null
  if (t.length <= max) return t
  const cut = t.slice(0, max - 1)
  const sp = cut.lastIndexOf(' ')
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,;:.–-]+$/, '') + '…'
}
