import { LANGUAGES } from '../constants/i18n'

// Pure helpers behind the admin "Rental" tab (components/AdminRentalFirms.js). English only (ADMIN_LANG).

// The firm free-text fields (dealers.profile_i18n), in form order. Turkish is the source Berke types.
export const FIRM_TEXT_FIELDS = [
  ['description', 'Description'], ['pickup_points', 'Pickup points (one per line)'], ['hours', 'Opening hours'],
  ['ada_offer', 'ADA offer'], ['ada_offer_claim', 'How to claim the offer'], ['deposit_note', 'Deposit: how it is taken'],
  ['insurance_note', 'Insurance included'], ['long_term_note', 'Long-term rentals'], ['student_note', 'Student offer'],
  ['extras', 'Extras'], ['drive_area', 'Where the car may and may not be driven'],
]
export const APPROVAL_STATES = ['draft', 'shown', 'approved', 'withdrawn']
export const PAYMENT_METHODS = ['cash', 'card', 'bank_transfer', 'online']
export const CURRENCY_CODES = ['GBP', 'TRY', 'EUR', 'USD']
const OTHER_LANGS = LANGUAGES.map(l => l.key).filter(k => k !== 'Turkish')

// Stable refusal codes from the RPCs (a code appears somewhere in the message) -> plain English.
const ERROR_TEXT = {
  NOT_ADMIN: 'You are not signed in as an admin.',
  NOT_APPROVED: 'Set the approval to "approved" first: a firm only goes live once approved.',
  IS_DEMO: 'A demo firm can never go live.',
  NO_CARS: 'Add at least one active car that has a photo first. Photos come from the Mac upload script.',
  NO_CONTACT: 'Add a phone or WhatsApp number before going live.',
  UNKNOWN_FIELD: 'The server does not know one of the fields this app sent. Update the app.',
  IS_DEMO_IMMUTABLE: 'A firm cannot be turned into a demo, or out of one.',
  NOT_A_RENTAL_FIRM: 'This is not a rental firm.',
  LISTING_START_WRITE_ONCE: 'The listing start date is write-once and is already set.',
}
export function rentalErrorText(error) {
  const m = String(error?.message || error || '')
  // The longest code that appears: IS_DEMO is a prefix of IS_DEMO_IMMUTABLE.
  const code = Object.keys(ERROR_TEXT).filter(k => m.includes(k)).sort((x, y) => y.length - x.length)[0]
  return code ? ERROR_TEXT[code] : `Could not save: ${m || 'unknown error'}`
}

// Which of the 8 other languages still lack a translation of one field (given the stored book).
export function missingTranslations(book, field) {
  const has = l => typeof book?.[l]?.[field] === 'string' && book[l][field].trim() !== ''
  if (!has('Turkish')) return []
  return OTHER_LANGS.filter(l => !has(l))
}

// The new profile_i18n: the typed Turkish text replaces Turkish ONLY (a blank removes that Turkish key); every other
// language is kept exactly as stored.
export function mergeTurkish(book, texts) {
  const out = {}
  for (const [l, body] of Object.entries(book && typeof book === 'object' ? book : {})) if (l !== 'Turkish') out[l] = body
  const tr = {}
  for (const [f] of FIRM_TEXT_FIELDS) { const v = String(texts?.[f] ?? '').trim(); if (v) tr[f] = v }
  if (Object.keys(tr).length) out.Turkish = tr
  return out
}

// A typed number: '' -> null, a comma decimal is accepted; anything else not a number -> undefined (the caller reports it).
export function parseNum(raw) {
  const s = String(raw ?? '').trim().replace(',', '.')
  if (s === '') return null
  return /^\d+(\.\d+)?$/.test(s) ? Number(s) : undefined
}

// Desk languages are full English names: "Russian", "Haitian Creole" — never "ru".
export const DESK_LANGUAGE_RE = /^[A-Z][A-Za-z]+( [A-Z][A-Za-z]+)*$/
export function normaliseDeskLanguage(raw) {
  const w = String(raw ?? '').trim().replace(/\s+/g, ' ')
  if (!w) return null
  const cased = w.split(' ').map(x => x.charAt(0).toUpperCase() + x.slice(1)).join(' ')
  return DESK_LANGUAGE_RE.test(cased) && cased.length >= 3 && cased.length <= 40 ? cased : false
}

// Seasonal prices typed one per line: "06-15 09-15 60" (from MM-DD, to MM-DD, price per day). null = none; false = a bad line.
export function parseSeasons(text) {
  const lines = String(text ?? '').split('\n').map(l => l.trim()).filter(Boolean)
  if (!lines.length) return null
  if (lines.length > 6) return false
  const rows = []
  for (const l of lines) {
    const m = l.match(/^(\d\d-\d\d)\s+(\d\d-\d\d)\s+(\d+(?:[.,]\d+)?)$/)
    if (!m) return false
    rows.push({ from: m[1], to: m[2], price_per_day: Number(m[3].replace(',', '.')) })
  }
  return rows
}
export const seasonsText = rates => (Array.isArray(rates) ? rates.map(r => `${r.from} ${r.to} ${r.price_per_day}`).join('\n') : '')

// The list line for a firm.
export function firmSummary(f) {
  const cars = (f.cars || []).filter(c => c.status !== 'removed')
  const no = f.ops?.partner_no
  return {
    badge: f.is_demo ? 'DEMO' : no != null ? `Partner #${no}` : 'No number yet',
    kind: f.ops?.kind || 'c',
    approval: f.ops?.approval_state || 'draft',
    live: f.is_active === true,
    carCount: cars.length,
    photos: cars.map(c => `${c.external_id || '?'}: ${c.photo_count ?? 0}`).join(' · '),
  }
}
