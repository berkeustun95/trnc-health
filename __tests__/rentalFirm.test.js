// Rental list + firm page helpers (utils/rentalFirm.js): the free-text fallback, filters that leave empty fields out,
// price sort with empties last, the default order, and the facts that are hidden when empty.
import {
  firmText, pickupPointList, filterRentalCars, sortRentalCars, firmFacts, gbpPerDay, moneyLabel, seasonRatesOf, deskLanguageList,
} from '../utils/rentalFirm'

const fx = { rates: { USD: { dovizAlis: 30, dovizSatis: 30 }, GBP: { dovizAlis: 40, dovizSatis: 40 }, EUR: { dovizAlis: 35, dovizSatis: 35 } } }
const firm = (o = {}) => ({ id: 'f', name: 'F', region: 'kyrenia', is_founding: false, sort_rank: 100, ...o })
const car = (id, o = {}) => ({ id, price_per_day: 30, currency: 'GBP', gearbox: 'manual', fuel: 'petrol', seats: 5, region: null, published_at: '2026-12-01T00:00:00Z', firm: firm(), ...o })

describe('firmText', () => {
  const d = { profile_i18n: { Turkish: { hours: 'Her gün 8-20', extras: 'Çocuk koltuğu' }, English: { hours: 'Daily 8-20', extras: '  ' } } }
  test('the reader language first, then Turkish', () => {
    expect(firmText(d, 'hours', 'English')).toBe('Daily 8-20')
    expect(firmText(d, 'hours', 'German')).toBe('Her gün 8-20')
  })
  test('a blank in the reader language falls back to Turkish', () => { expect(firmText(d, 'extras', 'English')).toBe('Çocuk koltuğu') })
  test('empty everywhere, or no profile at all, is null (the row is hidden)', () => {
    expect(firmText(d, 'drive_area', 'English')).toBeNull()
    expect(firmText({}, 'hours', 'English')).toBeNull()
    expect(firmText(null, 'hours', 'English')).toBeNull()
    expect(firmText({ profile_i18n: 'oops' }, 'hours', 'English')).toBeNull()
  })
})

describe('pickupPointList / deskLanguageList', () => {
  test('one place per line or per semicolon', () => { expect(pickupPointList('Ercan\nGirne; Lefkoşa ')).toEqual(['Ercan', 'Girne', 'Lefkoşa']) })
  test('empty', () => { expect(pickupPointList(null)).toEqual([]); expect(deskLanguageList({ desk_languages: null })).toEqual([]) })
  test('desk languages kept as stored', () => { expect(deskLanguageList({ desk_languages: ['Ukrainian', 'Turkish'] })).toEqual(['Ukrainian', 'Turkish']) })
})

describe('filters', () => {
  const cars = [car('a'), car('b', { gearbox: null, seats: null, price_per_day: null }), car('c', { gearbox: 'automatic', region: 'nicosia', seats: 7, price_per_day: 80 })]
  test('no filter: every car shows, empty fields included', () => {
    expect(filterRentalCars(cars, {}, fx).map(c => c.id)).toEqual(['a', 'b', 'c'])
  })
  test('a filter on a field leaves out cars with that field empty', () => {
    expect(filterRentalCars(cars, { gearbox: 'manual' }, fx).map(c => c.id)).toEqual(['a'])
    expect(filterRentalCars(cars, { minSeats: 5 }, fx).map(c => c.id)).toEqual(['a', 'c'])
    expect(filterRentalCars(cars, { maxPrice: 40 }, fx).map(c => c.id)).toEqual(['a'])
  })
  test('region falls back to the firm region', () => {
    expect(filterRentalCars(cars, { region: 'kyrenia' }, fx).map(c => c.id)).toEqual(['a', 'b'])
    expect(filterRentalCars(cars, { region: 'nicosia' }, fx).map(c => c.id)).toEqual(['c'])
  })
  test('price converts the car currency to GBP', () => {
    expect(gbpPerDay(car('x', { currency: 'EUR', price_per_day: 40 }), fx)).toBeCloseTo(35, 5)
    expect(gbpPerDay(car('x', { price_per_day: null }), fx)).toBeNull()
    expect(gbpPerDay(car('x', { currency: 'JPY' }), fx)).toBeNull()
  })
})

describe('sort', () => {
  const founding = firm({ id: 'F1', name: 'Zed', is_founding: true, sort_rank: 500 })
  const ranked = firm({ id: 'F2', name: 'Alpha', sort_rank: 10 })
  const rest = firm({ id: 'F3', name: 'Beta' })
  const cars = [car('r', { firm: rest }), car('k', { firm: ranked }), car('f', { firm: founding })]
  test('default: founding first, then sort_rank, then the rest', () => {
    expect(sortRentalCars(cars, null, fx).map(c => c.id)).toEqual(['f', 'k', 'r'])
  })
  test('price: cheapest first, cars with no price last', () => {
    const list = [car('x', { price_per_day: null }), car('y', { price_per_day: 50 }), car('z', { price_per_day: 20 })]
    expect(sortRentalCars(list, 'price', fx).map(c => c.id)).toEqual(['z', 'y', 'x'])
  })
  test('does not mutate its input', () => {
    const copy = [...cars]; sortRentalCars(cars, 'price', fx); expect(cars).toEqual(copy)
  })
})

describe('facts and money', () => {
  test('nothing known: no rows', () => { expect(firmFacts({})).toEqual([]) })
  test('driver, airport (free vs fee vs no fee given) and deposit', () => {
    const rows = firmFacts({ min_age: 21, min_licence_years: 2, airport_delivery: true, airport_fee: 0, deposit_amount: 300, currency: 'GBP' })
    expect(rows.map(r => r.kind)).toEqual(['driver', 'airport', 'deposit'])
    expect(rows[1].free).toBe(true)
    expect(rows[2].amount).toBe('£300')
    expect(firmFacts({ airport_delivery: true, currency: 'GBP' })[0]).toMatchObject({ kind: 'airport', fee: null, free: false })
    expect(firmFacts({ airport_delivery: false })).toEqual([])
  })
  test('moneyLabel: empty is null, own currency symbol', () => {
    expect(moneyLabel(null, 'GBP')).toBeNull()
    expect(moneyLabel(1500, 'TRY')).toBe('₺1,500')
  })
  test('season rates read as day.month ranges', () => {
    expect(seasonRatesOf({ currency: 'GBP', season_rates: [{ from: '06-15', to: '09-15', price_per_day: 60 }] })).toEqual([{ range: '15.06 – 15.09', price: '£60' }])
    expect(seasonRatesOf({ season_rates: null })).toEqual([])
  })
})
