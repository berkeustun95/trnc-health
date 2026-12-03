// The rental request message (utils/rentalRequest.js): language, the Turkish copy, unambiguous dates, the wa.me link.
import {
  formatRequestDate, buildRequestMessage, requestWaUrl, requestError, addDays, dayCount, isoOf, dateOf, carLabel,
} from '../utils/rentalRequest'

const car = { make: 'Toyota', model: 'Yaris', year: 2022 }
const base = { car, from: '2026-12-05', to: '2026-12-09', place: 'Ercan Airport' }

describe('dates', () => {
  test('written with the month in letters, never 05/12', () => {
    expect(formatRequestDate('2026-12-05')).toBe('5 December 2026')
    expect(formatRequestDate('2027-01-31', 'English')).toBe('31 January 2027')
    expect(formatRequestDate('2026-12-05', 'Turkish')).toBe('5 Aralık 2026')
    expect(formatRequestDate('2027-01-31', 'German')).toBe('31. Januar 2027')
    expect(formatRequestDate('2026-12-05', 'Russian')).toMatch(/^5 декабря 2026/)
  })
  test('short form for the date buttons; unparsable values give an empty string', () => {
    expect(formatRequestDate('2026-12-18', 'Turkish', { short: true })).toBe('18 Ara 2026')
    expect(formatRequestDate('2026-12-18', 'Spanish', { short: true }).length).toBeLessThan(16)
    for (const bad of ['', null, undefined, 'garbage', '2026-12', '2026-13-45']) expect(formatRequestDate(bad, 'Turkish')).toBe('')
  })
  test('addDays / dayCount cross month and year ends', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(dayCount('2026-12-05', '2026-12-09')).toBe(4)
    expect(isoOf(dateOf('2026-03-08'))).toBe('2026-03-08')
  })
})

describe('buildRequestMessage', () => {
  test('Turkish reader: the Turkish base text, once, even when the desk lists no Turkish', () => {
    const m = buildRequestMessage({ ...base, lang: 'Turkish', deskLanguages: ['English'] })
    expect(m).toBe('Merhaba, ADA üzerinden yazıyorum. Toyota Yaris (2022) için 5 Aralık 2026 – 9 Aralık 2026 arası, teslim yeri Ercan Airport. Müsait mi?')
  })
  test('English reader, desk speaks English: English only', () => {
    const m = buildRequestMessage({ ...base, lang: 'English', deskLanguages: ['English', 'Turkish'] })
    expect(m).toContain('Toyota Yaris (2022)')
    expect(m).not.toContain('Merhaba')
  })
  test('language not on the desk: the Turkish copy follows after a blank line', () => {
    const m = buildRequestMessage({ ...base, lang: 'German', deskLanguages: ['Turkish', 'English'] })
    const [de, tr] = m.split('\n\n')
    expect(de).toMatch(/^Hallo/)
    expect(tr).toMatch(/^Merhaba, ADA üzerinden yazıyorum\./)
    expect(tr).toContain('teslim yeri Ercan Airport')
  })
  test('no desk languages given counts as unknown: Turkish is added', () => {
    expect(buildRequestMessage({ ...base, lang: 'English', deskLanguages: null })).toContain('Merhaba')
  })
  test('desk languages are full English names: a firm listing "Russian" serves a Russian reader', () => {
    expect(buildRequestMessage({ ...base, lang: 'Russian', deskLanguages: ['Russian'] })).not.toContain('Merhaba')
  })
  test('no car chosen: the "a car" wording, not "undefined"', () => {
    const m = buildRequestMessage({ ...base, car: null, lang: 'English', deskLanguages: ['English'] })
    expect(m).toContain('a car')
    expect(m).not.toMatch(/undefined|null/)
  })
  test('a place that depends on the language is resolved per language', () => {
    const place = l => (l === 'Turkish' ? 'Havalimanı' : 'Airport')
    const m = buildRequestMessage({ ...base, place, lang: 'English', deskLanguages: ['Russian'] })
    expect(m).toContain('pickup at Airport')
    expect(m).toContain('teslim yeri Havalimanı')
  })
  test('every placeholder is filled in every language', () => {
    for (const lang of ['English', 'Turkish', 'Arabic', 'Russian', 'Greek', 'French', 'Spanish', 'German', 'Persian']) {
      expect(buildRequestMessage({ ...base, lang, deskLanguages: [lang] })).not.toMatch(/[{}]/)
    }
  })
})

describe('requestWaUrl', () => {
  test('digits only in the number, the message URL-encoded', () => {
    const u = requestWaUrl('+90 533 123 45 67', 'Merhaba & selam?')
    expect(u).toBe('https://wa.me/905331234567?text=Merhaba%20%26%20selam%3F')
  })
})

describe('requestError / carLabel', () => {
  test('missing dates, wrong order and no place are named; a good request has no error', () => {
    expect(requestError({ from: null, to: null, place: 'x' })).toBe('carsRentalReqErrDates')
    expect(requestError({ from: '2026-12-09', to: '2026-12-09', place: 'x' })).toBe('carsRentalReqErrOrder')
    expect(requestError({ from: '2026-12-05', to: '2026-12-09', place: '  ' })).toBe('carsRentalReqErrPlace')
    expect(requestError({ from: '2026-12-05', to: '2026-12-09', place: 'Girne' })).toBeNull()
  })
  test('car label with and without a year', () => {
    expect(carLabel({ make: 'Kia', model: 'Rio', year: null })).toBe('Kia Rio')
    expect(carLabel(null)).toBeNull()
  })
})

describe('typed place text', () => {
  test("$& and $' in the place are written literally", () => {
    const m = buildRequestMessage({ ...base, place: "Hotel $& $' $`", lang: 'English', deskLanguages: ['English'] })
    expect(m).toContain("Hotel $& $' $`")
  })
  test('a car name holding a placeholder is not filled again', () => {
    const m = buildRequestMessage({ ...base, car: { make: 'X{from}', model: '{place}', year: null }, lang: 'English', deskLanguages: ['English'] })
    expect(m).toContain('X{from} {place}')
  })
})
