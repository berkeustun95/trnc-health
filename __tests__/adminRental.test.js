import {
  rentalErrorText, missingTranslations, mergeTurkish, parseNum, normaliseDeskLanguage, parseSeasons, seasonsText, firmSummary,
} from '../utils/adminRental'

describe('rentalErrorText', () => {
  test.each(['NOT_ADMIN', 'NOT_APPROVED', 'IS_DEMO', 'NO_CARS', 'NO_CONTACT', 'UNKNOWN_FIELD', 'IS_DEMO_IMMUTABLE', 'NOT_A_RENTAL_FIRM', 'LISTING_START_WRITE_ONCE'])(
    '%s is plain English, not the code', code => {
      const text = rentalErrorText({ message: `${code}: something` })
      expect(text).not.toContain(code)
      expect(text.length).toBeGreaterThan(15)
    })
  test('IS_DEMO_IMMUTABLE is not mistaken for IS_DEMO', () => {
    expect(rentalErrorText({ message: 'IS_DEMO_IMMUTABLE' })).toContain('turned into a demo')
  })
  test('an unknown error is shown as is', () => { expect(rentalErrorText({ message: 'boom' })).toBe('Could not save: boom') })
})

describe('translations', () => {
  const book = { Turkish: { hours: 'x', extras: 'y' }, English: { hours: 'x' }, German: { hours: ' ' } }
  test('missing = the other languages without that field; none when there is no Turkish text', () => {
    expect(missingTranslations(book, 'hours')).toEqual(['Arabic', 'Russian', 'Greek', 'French', 'Spanish', 'German', 'Persian'])
    expect(missingTranslations(book, 'drive_area')).toEqual([])
  })
  test('mergeTurkish replaces Turkish only and keeps every other language', () => {
    const out = mergeTurkish(book, { hours: ' Daily ', description: 'D' })
    expect(out.English).toEqual({ hours: 'x' })
    expect(out.Turkish).toEqual({ hours: 'Daily', description: 'D' })
    expect(Object.keys(out)).toEqual(['English', 'German', 'Turkish'])
  })
  test('clearing every Turkish field drops the Turkish key; it is never stored as blanks', () => {
    expect(mergeTurkish({ Turkish: { hours: 'x' } }, { hours: '  ' })).toEqual({})
  })
})

describe('typed values', () => {
  test('parseNum', () => {
    expect(parseNum('')).toBeNull(); expect(parseNum('12,5')).toBe(12.5); expect(parseNum('abc')).toBeUndefined(); expect(parseNum('-3')).toBeUndefined()
  })
  test('desk language: full English names only', () => {
    expect(normaliseDeskLanguage('russian')).toBe('Russian')
    expect(normaliseDeskLanguage('haitian creole')).toBe('Haitian Creole')
    expect(normaliseDeskLanguage('tr')).toBe(false)
    expect(normaliseDeskLanguage('  ')).toBeNull()
    expect(normaliseDeskLanguage('Türkçe')).toBe(false)
  })
  test('seasons round trip; a bad line is false; none is null', () => {
    const rows = parseSeasons('06-15 09-15 60\n12-20 01-05 45,5')
    expect(rows).toEqual([{ from: '06-15', to: '09-15', price_per_day: 60 }, { from: '12-20', to: '01-05', price_per_day: 45.5 }])
    expect(seasonsText([{ from: '06-15', to: '09-15', price_per_day: 60 }])).toBe('06-15 09-15 60')
    expect(parseSeasons('June to Sept 60')).toBe(false)
    expect(parseSeasons('')).toBeNull()
  })
})

describe('firmSummary', () => {
  test('demo badge has no number; real firm shows partner #N; removed cars are not counted', () => {
    expect(firmSummary({ is_demo: true, cars: [] }).badge).toBe('DEMO')
    const s = firmSummary({ is_demo: false, is_active: true, ops: { partner_no: 4, kind: 'c', approval_state: 'approved' },
      cars: [{ external_id: 'c1', photo_count: 3, status: 'active' }, { external_id: 'c2', photo_count: 0, status: 'removed' }] })
    expect(s).toMatchObject({ badge: 'Partner #4', live: true, carCount: 1, photos: 'c1: 3', approval: 'approved' })
  })
})
