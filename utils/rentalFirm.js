import { CURRENCY_SYMBOL, groupDigits, tryPerUnit } from '../constants/cars'

// Pure helpers behind the rental list and the firm page (Araç Kiralama). No React Native, so jest runs them.

// A firm's free text for one field: the reader's language first, then Turkish (the source). A blank is no value.
// Languages are the full English names of the LANGUAGES keys, as stored in dealers.profile_i18n.
export function firmText(dealer, field, lang) {
  const book = dealer?.profile_i18n
  if (!book || typeof book !== 'object') return null
  for (const l of [lang, 'Turkish']) {
    const v = book[l]?.[field]
    if (typeof v === 'string' && v.trim()) return v.trim()
  }
  return null
}

// Pickup points are one free text, one place per line (or separated by ; ). The request sheet offers each as a choice.
export function pickupPointList(text) {
  return String(text || '').split(/[\n;]+/).map(x => x.trim()).filter(Boolean)
}

export const deskLanguageList = dealer =>
  (Array.isArray(dealer?.desk_languages) ? dealer.desk_languages : []).filter(l => typeof l === 'string' && l.trim())

export const hasValue = v => v != null && v !== '' && !(Array.isArray(v) && v.length === 0)

// 1500 -> "£1,500" in the firm's own currency; null when the amount is empty (the row is then hidden).
export function moneyLabel(amount, currency) {
  if (amount == null || amount === '') return null
  const n = Number(amount)
  if (!Number.isFinite(n)) return null
  const sym = CURRENCY_SYMBOL[currency] || (currency ? `${currency} ` : '')
  return `${sym}${groupDigits(n)}`
}

// The car's region falls back to its firm's. contact_events and the list filter both read this one value.
export const carRegionOf = car => car?.region || car?.firm?.region || null

// The daily price in GBP at today's KKTC rate, or null when the car has no price or the rate is missing. Used for the
// price filter and for sorting by price only; the card always shows the firm's own currency.
export function gbpPerDay(car, fx) {
  if (car?.price_per_day == null) return null
  const cur = tryPerUnit(fx, car.currency)
  const gbp = tryPerUnit(fx, 'GBP')
  if (cur == null || gbp == null) return null
  return Number(car.price_per_day) * cur / gbp
}

// Filters: region, gearbox, fuel, minSeats, maxPrice (GBP per day). With no filter set every car shows, whatever it
// leaves empty; a filter on a field leaves out the cars that have that field empty (never guessed into a match).
export function filterRentalCars(cars, f, fx) {
  return cars.filter(c => {
    if (f.region && carRegionOf(c) !== f.region) return false
    if (f.gearbox && c.gearbox !== f.gearbox) return false
    if (f.fuel && c.fuel !== f.fuel) return false
    if (f.minSeats && !(c.seats != null && c.seats >= f.minSeats)) return false
    if (f.maxPrice) {
      const p = gbpPerDay(c, fx)
      if (p == null || p > f.maxPrice) return false
    }
    return true
  })
}

// Default order: founding firms first, then dealers.sort_rank, then the rest (firm name, then the car's own order).
// 'price': cheapest first by GBP per day, cars with no price last (their default order kept).
export function sortRentalCars(cars, sort, fx) {
  const key = c => [c.firm?.is_founding ? 0 : 1, c.firm?.sort_rank ?? 100, String(c.firm?.name || '')]
  const cmpDefault = (a, b) => {
    const ka = key(a), kb = key(b)
    for (let i = 0; i < 3; i++) {
      if (ka[i] < kb[i]) return -1
      if (ka[i] > kb[i]) return 1
    }
    const pa = Date.parse(a.published_at) || 0, pb = Date.parse(b.published_at) || 0
    if (pa !== pb) return pa - pb
    return String(a.id) < String(b.id) ? -1 : 1
  }
  const list = [...cars]
  if (sort !== 'price') return list.sort(cmpDefault)
  return list.sort((a, b) => {
    const pa = gbpPerDay(a, fx), pb = gbpPerDay(b, fx)
    if (pa == null && pb == null) return cmpDefault(a, b)
    if (pa == null) return 1
    if (pb == null) return -1
    return pa - pb || cmpDefault(a, b)
  })
}

// Seasonal daily prices on a car, "15.06 – 15.09" + price. [] when none.
export function seasonRatesOf(car) {
  const rows = Array.isArray(car?.season_rates) ? car.season_rates : []
  const fmt = md => (/^\d\d-\d\d$/.test(md) ? `${md.slice(3)}.${md.slice(0, 2)}` : md)
  return rows
    .filter(r => r && r.price_per_day != null)
    .map(r => ({ range: `${fmt(r.from)} – ${fmt(r.to)}`, price: moneyLabel(r.price_per_day, car.currency) }))
}

// Facts a renter needs before anything else, as { key, ... } rows; an empty field never produces a row.
export function firmFacts(dealer) {
  const rows = []
  if (hasValue(dealer?.min_age) || hasValue(dealer?.min_licence_years)) {
    rows.push({ kind: 'driver', minAge: dealer.min_age ?? null, licenceYears: dealer.min_licence_years ?? null })
  }
  if (dealer?.airport_delivery === true) rows.push({ kind: 'airport', fee: moneyLabel(dealer.airport_fee, dealer.currency), free: Number(dealer.airport_fee) === 0 && dealer.airport_fee != null })
  const deposit = moneyLabel(dealer?.deposit_amount, dealer?.currency)
  if (deposit) rows.push({ kind: 'deposit', amount: deposit })
  return rows
}
