// Admin hours editor helpers (S3) and the TEST-partner guard: the hidden kitchen ada-test-mutfak carries NO phone and NO whatsapp
// on purpose; on ADA Preview every contact and the order send are redirected to EXPO_PUBLIC_ADA_TEST_WHATSAPP.
const fs = require('fs')
const path = require('path')
const { hoursToForm, formToHours, hoursFormValid, hoursFormChanged, formatTimeInput, hoursDayHint, eateryContactNumbers, eateryListMode } = require('../constants/eatery')

const KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']

describe('hours form', () => {
  test('null hours: every day off, payload has all 7 keys as null', () => {
    const form = hoursToForm(null)
    expect(Object.keys(form)).toEqual(KEYS)
    expect(KEYS.every(k => form[k].on === false)).toBe(true)
    const out = formToHours(form)
    expect(Object.keys(out)).toEqual(KEYS)
    expect(KEYS.every(k => out[k] === null)).toBe(true)
  })
  test('round trip keeps open days and nulls closed days', () => {
    const hours = { mon: { open: '09:00', close: '22:00' }, tue: null, wed: { open: '00:00', close: '00:00' }, thu: null, fri: null, sat: { open: '18:00', close: '02:00' }, sun: null }
    expect(formToHours(hoursToForm(hours))).toEqual(hours)
  })
  test('a day missing from the stored object reads as closed', () => {
    expect(formToHours(hoursToForm({ mon: { open: '09:00', close: '10:00' } })).tue).toBeNull()
  })
  test('valid needs HH:MM on every open day; closed days are ignored', () => {
    const f = hoursToForm({ mon: { open: '09:00', close: '22:00' } })
    expect(hoursFormValid(f)).toBe(true)
    f.tue = { on: true, open: '9:00', close: '22:00' }
    expect(hoursFormValid(f)).toBe(false)
    f.tue = { on: true, open: '09:00', close: '24:00' }
    expect(hoursFormValid(f)).toBe(false)
    f.tue = { on: false, open: 'xx', close: '' }
    expect(hoursFormValid(f)).toBe(true)
  })
  test('changed compares the payload, not the closed-day leftovers', () => {
    const loaded = hoursToForm({ mon: { open: '09:00', close: '22:00' } })
    const same = { ...loaded, tue: { on: false, open: '11:00', close: '12:00' } }
    expect(hoursFormChanged(same, loaded)).toBe(false)
    expect(hoursFormChanged({ ...loaded, mon: { on: true, open: '10:00', close: '22:00' } }, loaded)).toBe(true)
  })
  test('hint: 24 hours, next day, none', () => {
    expect(hoursDayHint({ on: true, open: '00:00', close: '00:00' })).toBe('allDay')
    expect(hoursDayHint({ on: true, open: '18:00', close: '02:00' })).toBe('nextDay')
    expect(hoursDayHint({ on: true, open: '09:00', close: '22:00' })).toBeNull()
    expect(hoursDayHint({ on: false, open: '18:00', close: '02:00' })).toBeNull()
    expect(hoursDayHint({ on: true, open: '1', close: '02:00' })).toBeNull()
  })
})

describe('formatTimeInput', () => {
  test.each([['', ''], ['0', '0'], ['09', '09'], ['093', '09:3'], ['0930', '09:30'], ['09:30', '09:30'], ['09301', '09:30'], ['ab9c3', '93'], ['09:', '09'], [null, '']])('%p -> %p', (i, o) => {
    expect(formatTimeInput(i)).toBe(o)
  })
})

describe('TEST partner ada-test-mutfak', () => {
  const row = { order_method: 'whatsapp', phone: null, whatsapp: null }
  test('(a) Preview: contact and order send go to the test number', () => {
    const nums = eateryContactNumbers(row, { isPreview: true, testNumber: '+90 533 000 0000' })
    expect(nums.whatsapp).toBe('+90 533 000 0000')
    expect(nums.phone).toBe('+90 533 000 0000')
    expect(eateryListMode(row, nums)).toBe('whatsapp')
  })
  test('(b) production: no numbers, no basket, no send', () => {
    const nums = eateryContactNumbers(row, { isPreview: false, testNumber: '+90 533 000 0000' })
    expect(nums).toEqual({ phone: null, whatsapp: null })
    expect(eateryListMode(row, nums)).toBeNull()
  })
  test('(c) the 20261248 INSERT sets phone and whatsapp NULL and is_active false', () => {
    const sql = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'migrations', '20261248_eatery_test_partner_data.sql'), 'utf8')
    const slug = "c_slug  constant text := 'ada-test-mutfak';"
    const values = "VALUES (c_id, c_slug, 'ADA Test Mutfak', 'restaurant', NULL, NULL, NULL, NULL, NULL,"
    const active = "999, false, 'whatsapp', false, false);"
    const msg = `anchors expected in 20261248:\n  ${slug}\n  ${values}   (phone, whatsapp = the two NULLs after 'restaurant')\n  ${active}   (sort_order, is_active)`
    expect({ slug: sql.includes(slug), values: sql.includes(values), active: sql.includes(active), msg }).toEqual({ slug: true, values: true, active: true, msg })
  })
})
