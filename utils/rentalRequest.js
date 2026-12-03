import { t } from '../constants/i18n'
import { waUrl, telUrl } from '../constants/cars'
import { monthNames, intlTrusted } from '../constants/months.js'
import { dateLocale } from '../constants/i18n.js'

// The rental request: a WhatsApp message written for the user, in the app language, plus the Turkish copy when the
// firm's desk does not list that language. Pure (no React Native); the sheet only collects the choices.

const pad = n => String(n).padStart(2, '0')

// Dates are 'YYYY-MM-DD' strings (local calendar days), the way NorthHouses keeps them.
export const isoOf = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
export const dateOf = iso => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d, 12) }
export const addDays = (iso, n) => { const d = dateOf(iso); d.setDate(d.getDate() + n); return isoOf(d) }
export const dayCount = (from, to) => Math.round((dateOf(to) - dateOf(from)) / 86400000)

// "5 Aralık 2026": day, month in letters in the reader's language, year. Never 05/12 (which a renter from the US
// reads as May 12). monthNames is always Gregorian and falls back to English only when the engine's Intl is untrusted.
// Intl first (it puts the month in the right case: Russian "декабря", Greek "Δεκεμβρίου"), as formatPetDate does.
// short: the month abbreviated ("18 Ara 2026"), for the half-width date buttons, where "18 de diciembre de 2026" would be
// cut off. The message always gets the full month. An unparsable value gives '' rather than "undefined NaN".
export function formatRequestDate(iso, lang = 'English', { short = false } = {}) {
  const m3 = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso ?? ''))
  if (!m3) return ''
  const [y, m, d] = m3.slice(1).map(Number)
  if (m < 1 || m > 12 || d < 1 || d > 31) return ''
  if (intlTrusted) {
    try {
      return new Intl.DateTimeFormat(dateLocale(lang), { day: 'numeric', month: short ? 'short' : 'long', year: 'numeric', timeZone: 'UTC' })
        .format(new Date(Date.UTC(y, m - 1, d, 12)))
    } catch { /* composed form below */ }
  }
  const name = monthNames(lang)[m - 1]
  return `${d} ${short ? name.slice(0, 3) : name} ${y}`
}

export const carLabel = car => (car ? `${car.make} ${car.model}${car.year != null ? ` (${car.year})` : ''}` : null)

// One pass with a function replacer: typed text (car, place) is never re-filled or expanded ($& etc.).
const fill = (tpl, v) => tpl.replace(/\{(car|from|to|place)\}/g, (_, k) => v[k])

// The text in the user's language; plus, after a blank line, the Turkish copy when the firm's desk languages do not
// include the user's language (an empty list counts as unknown, so Turkish is added too). A Turkish reader gets it once.
export function buildRequestMessage({ car, from, to, place, lang, deskLanguages }) {
  // place: the typed / chosen text, or a function of the language (a firm's pickup point is written per language).
  const placeIn = l => String(typeof place === 'function' ? place(l) : place).trim()
  const v = {
    car: carLabel(car) || t('carsRentalReqAnyCar', lang),
    from: formatRequestDate(from, lang), to: formatRequestDate(to, lang), place: placeIn(lang),
  }
  const main = fill(t('carsRentalReqMsg', lang), v)
  const desk = Array.isArray(deskLanguages) ? deskLanguages : []
  if (lang === 'Turkish' || desk.includes(lang)) return main
  const tr = fill(t('carsRentalReqMsg', 'Turkish'), {
    car: carLabel(car) || t('carsRentalReqAnyCar', 'Turkish'),
    from: formatRequestDate(from, 'Turkish'), to: formatRequestDate(to, 'Turkish'), place: placeIn('Turkish'),
  })
  return `${main}\n\n${tr}`
}

export const requestWaUrl = (whatsapp, message) => `${waUrl(whatsapp)}?text=${encodeURIComponent(message)}`
export { telUrl }

// The first thing wrong with the request, as an i18n key, or null. The minimum days of a firm is a hint, never a block:
// firms make exceptions, and the desk answers.
export function requestError({ from, to, place }) {
  if (!from || !to) return 'carsRentalReqErrDates'
  if (dayCount(from, to) < 1) return 'carsRentalReqErrOrder'
  if (!String(place || '').trim()) return 'carsRentalReqErrPlace'
  return null
}
