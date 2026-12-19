import { sendOutcome, fixFieldKey, fixFieldRow, fixFieldOpensPhotos, fixMarkedRows, hasMonthlyLimit, sortFixItems, fixReasonText, fixFieldValue, nextOpenItem } from '../utils/orgSend'

describe('orgSend: what submit_event answered', () => {
  test('ok with a limit gives what is left; ok without one gives none', () => {
    expect(sendOutcome({ ok: true, state: 'pending', used: 3, limit: 8 })).toEqual({ kind: 'sent', limit: 8, left: 5 })
    expect(sendOutcome({ ok: true, state: 'pending', used: 9, limit: 8 })).toEqual({ kind: 'sent', limit: 8, left: 0 })
    expect(sendOutcome({ ok: true, state: 'pending', used: null, limit: null })).toEqual({ kind: 'sent', limit: null, left: null })
    expect(sendOutcome({ ok: true, state: 'pending', already: true })).toEqual({ kind: 'sent', limit: null, left: null })
  })
  test('the brake and the limit are their own outcomes and carry no raw text', () => {
    expect(sendOutcome({ ok: false, code: 'DAILY_BRAKE' })).toEqual({ kind: 'brake' })
    expect(sendOutcome({ ok: false, code: 'LIMIT_REACHED', used: 8, limit: 8 })).toEqual({ kind: 'limit', limit: 8 })
  })
  test('field checks, a fix not done yet, and unknown codes', () => {
    expect(sendOutcome({ ok: false, code: 'FIELDS', missing: ['title'] })).toEqual({ kind: 'fields', missing: ['title'] })
    expect(sendOutcome({ ok: false, code: 'FIX_INCOMPLETE', unfixed: ['poster'] })).toEqual({ kind: 'unfixed', fields: ['poster'] })
    expect(sendOutcome({ ok: false, code: 'BLOCKED' })).toEqual({ kind: 'error', key: 'contentBlockedTerm' })
    expect(sendOutcome({ ok: false, code: 'WHATEVER' })).toEqual({ kind: 'error', key: 'evOrgErrGeneric' })
    expect(sendOutcome(null)).toEqual({ kind: 'error', key: 'evOrgErrGeneric' })
  })
  test('a raised error becomes a key, never its message', () => {
    expect(sendOutcome(null, { message: 'NOT_EDITABLE' }).key).toBe('evOrgNotEditable')
    expect(sendOutcome(null, { message: 'EVENTS_CLOSED' }).key).toBe('evOrgErrClosed')
    expect(sendOutcome(null, { message: 'Network request failed' }).key).toBe('evOrgErrNet')
    expect(sendOutcome(null, { message: 'duplicate key value violates' }).key).toBe('evOrgErrGeneric')
  })
})

describe('orgSend: fix fields and the limit line', () => {
  test('every known field has a label key; an unknown one falls back to Diğer', () => {
    expect(fixFieldKey('poster')).toBe('evOrgPhotosTitle')
    expect(fixFieldKey('nope')).toBe('evOrgFOther')
    expect(fixFieldRow('ticket')).toBe('price')
    expect(fixFieldRow('poster')).toBeNull()
    expect(['description', 'performers', 'genre'].map(fixFieldRow)).toEqual(['about', 'performers', 'genre'])
    expect(fixFieldOpensPhotos('photos')).toBe(true)
    expect(fixMarkedRows([{ field: 'hint' }, { field: 'venue' }, { field: 'poster' }])).toEqual(['venue'])
  })
  test('a place with no limit has no limit lines; an account without a place always has one', () => {
    expect(hasMonthlyLimit({ placeId: 'p', placeLimit: null })).toBe(false)
    expect(hasMonthlyLimit({ placeId: 'p', placeLimit: 8 })).toBe(true)
    expect(hasMonthlyLimit({ placeId: null, placeLimit: null })).toBe(true)
  })
})

describe('orgSend: several fix items', () => {
  const items = [{ field: 'other', note: 'x' }, { field: 'price' }, { field: 'poster' }, { field: 'title' }]
  test('items come in the order of the page; a marked row clears once its field changed', () => {
    expect(sortFixItems(items).map(i => i.field)).toEqual(['poster', 'title', 'price', 'other'])
    expect(fixMarkedRows(items, ['title'])).toEqual(['price'])
  })
  test('the next open item skips changed ones and waits for the Diğer tick', () => {
    expect(nextOpenItem(items, ['poster'], false).field).toBe('title')
    expect(nextOpenItem(items, ['poster', 'title', 'price'], false).field).toBe('other')
    expect(nextOpenItem(items, ['poster', 'title', 'price'], true)).toBeNull()
  })
  test('a preset reason wins over the note; no preset text falls back to the note, then empty', () => {
    const has = k => k === 'evOrgReason_poster_rules'
    const tr = () => 'PRESET'
    expect(fixReasonText({ reason_key: 'poster_rules', note: 'n' }, has, tr)).toBe('PRESET')
    expect(fixReasonText({ reason_key: 'unknown', note: ' n ' }, has, tr)).toBe('n')
    expect(fixReasonText({ reason_key: 'unknown' }, has, tr)).toBe('')
  })
  test('the admin text follows the reader: own language (tr/en), then English, then Turkish, then the old note', () => {
    const none = () => false
    const it = { reason_key: 'other', note_tr: 'TR', note_en: 'EN', note: 'OLD' }
    expect(fixReasonText(it, none, null, 'Turkish')).toBe('TR')
    expect(fixReasonText(it, none, null, 'English')).toBe('EN')
    expect(fixReasonText(it, none, null, 'German')).toBe('EN')
    expect(fixReasonText({ note_tr: 'TR' }, none, null, 'German')).toBe('TR')
    expect(fixReasonText({ note: 'OLD' }, none, null, 'Turkish')).toBe('OLD')
  })
  test('field values change when the field changes, and only then', () => {
    const f = { title: 'A', start_date: 'd', is_free: true }
    expect(fixFieldValue('title', f, [])).toBe('A')
    expect(fixFieldValue('title', { ...f, title: 'B' }, [])).not.toBe(fixFieldValue('title', f, []))
    expect(fixFieldValue('poster', f, ['p/1.jpg'])).not.toBe(fixFieldValue('poster', f, ['p/2.jpg']))
    expect(fixFieldValue('price', f, [])).toBe(fixFieldValue('price', { ...f, title: 'Z' }, []))
  })
})
