import {
  missingFields, missingRows, toSavePayload, formatOrganiserPrice, parsePriceInput, hintHasContact, isHttpsTicketUrl,
  photoPath, nextPhotoNumber, photoNumbers, isOwnPhotoPath, draftErrorKey, uploadErrorKey, classifyUploadFailure, fieldsFromRow,
  visibleExtraFields, hideFor, hiddenValuePatch, applyCategorySwitch, activeGenres, genreLabel, checkPerformer,
} from '../utils/eventDraft'

const NOW = new Date('2026-12-18T10:00:00Z')
const FUTURE = '2026-12-20T18:00:00Z'
const full = (over = {}) => ({
  title: 'Jazz night', category: 'music', start_date: FUTURE, end_date: null, place_id: 'p1', venue_name: null, latitude: null, longitude: null,
  is_free: true, price_amount: null, price_currency: null, organizer_name: 'Ada Club', ...over,
})

describe('eventDraft: missingFields mirrors private.submission_problems', () => {
  test('a complete draft lacks nothing', () => { expect(missingFields(full(), NOW)).toEqual([]) })
  test('an empty draft lacks everything, in the server order', () => {
    expect(missingFields({}, NOW)).toEqual(['title', 'start', 'category', 'venue', 'price', 'organiser'])
    expect(missingFields(null, NOW)).toEqual(['title', 'start', 'category', 'venue', 'price', 'organiser'])
  })
  test('title: trimmed, 3 to 120 characters counted by code point', () => {
    expect(missingFields(full({ title: '  ab ' }), NOW)).toEqual(['title'])
    expect(missingFields(full({ title: 'abc' }), NOW)).toEqual([])
    expect(missingFields(full({ title: 'x'.repeat(120) }), NOW)).toEqual([])
    expect(missingFields(full({ title: 'x'.repeat(121) }), NOW)).toEqual(['title'])
    expect(missingFields(full({ title: '😀'.repeat(120) }), NOW)).toEqual([])
  })
  test('start: null is start, now or earlier is start_past', () => {
    expect(missingFields(full({ start_date: null }), NOW)).toEqual(['start'])
    expect(missingFields(full({ start_date: '2026-12-18T10:00:00Z' }), NOW)).toEqual(['start_past'])
    expect(missingFields(full({ start_date: '2026-12-17T10:00:00Z' }), NOW)).toEqual(['start_past'])
  })
  test('end must be after start, and is ignored while there is no start', () => {
    expect(missingFields(full({ end_date: FUTURE }), NOW)).toEqual(['end'])
    expect(missingFields(full({ end_date: '2026-12-20T17:00:00Z' }), NOW)).toEqual(['end'])
    expect(missingFields(full({ end_date: '2026-12-20T23:00:00Z' }), NOW)).toEqual([])
    expect(missingFields(full({ start_date: null, end_date: '2020-01-01T00:00:00Z' }), NOW)).toEqual(['start'])
  })
  test('category must be one of the six', () => {
    expect(missingFields(full({ category: null }), NOW)).toEqual(['category'])
    expect(missingFields(full({ category: 'party' }), NOW)).toEqual(['category'])
  })
  test('venue: a place id, or a name with a point', () => {
    expect(missingFields(full({ place_id: null }), NOW)).toEqual(['venue'])
    expect(missingFields(full({ place_id: null, venue_name: 'Bar', latitude: 35.1 }), NOW)).toEqual(['venue'])
    expect(missingFields(full({ place_id: null, venue_name: 'Bar', latitude: 35.1, longitude: 33.4 }), NOW)).toEqual([])
    expect(missingFields(full({ place_id: null, venue_name: '  ', latitude: 35.1, longitude: 33.4 }), NOW)).toEqual(['venue'])
    expect(missingFields(full({ place_id: null, venue_name: 'Bar', latitude: 0, longitude: 0 }), NOW)).toEqual([])
  })
  test('price: not chosen, or paid without an amount above 0 and a currency', () => {
    expect(missingFields(full({ is_free: null }), NOW)).toEqual(['price'])
    expect(missingFields(full({ is_free: false }), NOW)).toEqual(['price'])
    expect(missingFields(full({ is_free: false, price_amount: 0, price_currency: 'TRY' }), NOW)).toEqual(['price'])
    expect(missingFields(full({ is_free: false, price_amount: 15 }), NOW)).toEqual(['price'])
    expect(missingFields(full({ is_free: false, price_amount: '15', price_currency: 'GBP' }), NOW)).toEqual([])
  })
  test('organiser: the draft name, else the fallback, at least 2 characters', () => {
    expect(missingFields(full({ organizer_name: null }), NOW)).toEqual(['organiser'])
    expect(missingFields(full({ organizer_name: null }), NOW, 'Ada Bar')).toEqual([])
    expect(missingFields(full({ organizer_name: 'A' }), NOW, 'Ada Bar')).toEqual(['organiser'])
    expect(missingFields(full({ organizer_name: 'Zed' }), NOW, null)).toEqual([])
  })
  test('missingRows folds start_past and end into the date row', () => {
    expect(missingRows(['title', 'start_past', 'end', 'price'])).toEqual(['title', 'start', 'price'])
  })
})

describe('eventDraft: toSavePayload', () => {
  test('keeps only what save_event_draft accepts for this slice (fixed_other stays out)', () => {
    const p = toSavePayload({ title: 'a', performers: ['x'], music_genre: 'rock', fixed_other: true, id: 'z', state: 'draft', version: 3, photos: ['u/s/1.jpg'] })
    expect(p).toEqual({ title: 'a', performers: ['x'], music_genre: 'rock', photos: ['u/s/1.jpg'] })
  })
  test('performers are trimmed and blanks dropped; genre blank or null is null', () => {
    expect(toSavePayload({ performers: [' Ada ', '', '  '], music_genre: ' ' })).toEqual({ performers: ['Ada'], music_genre: null })
    expect(toSavePayload({ performers: null })).toEqual({ performers: [] })
  })
  test('dates become ISO strings, undefined is dropped, null is kept (it clears a field)', () => {
    const p = toSavePayload({ start_date: new Date('2026-12-20T18:00:00Z'), end_date: null, venue_hint: undefined })
    expect(p).toEqual({ start_date: '2026-12-20T18:00:00.000Z', end_date: null })
  })
  test('nothing in, nothing out', () => { expect(toSavePayload(null)).toEqual({}) })
})

describe('eventDraft: formatOrganiserPrice', () => {
  test('TL, pound and euro', () => {
    expect(formatOrganiserPrice(300, 'TRY')).toBe('300 TL')
    expect(formatOrganiserPrice('15', 'GBP')).toBe('£15')
    expect(formatOrganiserPrice(20, 'EUR')).toBe('€20')
  })
  test('up to 2 decimals, no trailing .00', () => {
    expect(formatOrganiserPrice(15.5, 'GBP')).toBe('£15.50')
    expect(formatOrganiserPrice(15.999, 'GBP')).toBe('£16')
    expect(formatOrganiserPrice(15.0, 'EUR')).toBe('€15')
  })
  test('bad input is null', () => {
    expect(formatOrganiserPrice(null, 'TRY')).toBeNull()
    expect(formatOrganiserPrice('abc', 'TRY')).toBeNull()
    expect(formatOrganiserPrice(0, 'TRY')).toBeNull()
    expect(formatOrganiserPrice(-5, 'TRY')).toBeNull()
    expect(formatOrganiserPrice(10, 'USD')).toBeNull()
    expect(formatOrganiserPrice(10, null)).toBeNull()
  })
  test('parsePriceInput', () => {
    expect(parsePriceInput('15')).toBe(15)
    expect(parsePriceInput(' 15,5 ')).toBe(15.5)
    expect(parsePriceInput('15.25')).toBe(15.25)
    expect(parsePriceInput('15.255')).toBeNull()
    expect(parsePriceInput('0')).toBeNull()
    expect(parsePriceInput('')).toBeNull()
    expect(parsePriceInput('12 TL')).toBeNull()
    expect(parsePriceInput('١٥')).toBe(15)
    expect(parsePriceInput('۱۵٫۵')).toBe(15.5)
    expect(parsePriceInput('١٥٫٢٥')).toBe(15.25)
    expect(parsePriceInput('۱۵,۵')).toBe(15.5)
    expect(parsePriceInput('٠')).toBeNull()
    expect(parsePriceInput('١٥٫٢٥٥')).toBeNull()
  })
})

describe('eventDraft: hintHasContact (the same cases scripts/test-events-organiser-sql.mjs runs against private.hint_has_contact)', () => {
  const POS = ['0533 123 45 67', '123 4567', '123-45-67', '(0392) 123 45 67', '0392.123.4567', 'call me: 05331234567', 'bit.ly/abc', 'see bar.com', 'x.xyz', 'me@x.y', 'instagram bar', 'wa.me/123', 'https://x', 'www.x']
  const NEG = ['Dereboyu, eczanenin karsisi 2. kat', 'Kat 2, No 15, saat 21:30', '2. kat, 14 numara', 'Giris 3 sokak 45', '123456', 'Dereboyu.eczanenin', '21:30 - 23:45', 'No 15 kat 3 daire 7']
  test.each(POS)('flags %s', h => { expect(hintHasContact(h)).toBe(true) })
  test.each(NEG)('lets %s through', h => { expect(hintHasContact(h)).toBe(false) })
  test('Turkish examples', () => {
    expect(hintHasContact('Girne Limanı, Kral Cafe karşısı, 2. kat')).toBe(false)
    expect(hintHasContact('Lefkoşa, Girne Caddesi no 12 kat 3')).toBe(false)
    expect(hintHasContact('Beni ara 0542 111 22 33')).toBe(true)
    expect(hintHasContact('Bize yaz: whatsapp')).toBe(true)
    expect(hintHasContact('Instagram: @barada')).toBe(true)
  })
  test('empty and non-strings', () => {
    expect(hintHasContact('')).toBe(false)
    expect(hintHasContact(null)).toBe(false)
  })
})

describe('eventDraft: ticket link', () => {
  test('https only, 500 characters at most, parses', () => {
    expect(isHttpsTicketUrl('https://tickets.example.com/e/1')).toBe(true)
    expect(isHttpsTicketUrl('http://tickets.example.com')).toBe(false)
    expect(isHttpsTicketUrl('tickets.example.com')).toBe(false)
    expect(isHttpsTicketUrl('https://')).toBe(false)
    expect(isHttpsTicketUrl(`https://a.co/${'x'.repeat(500)}`)).toBe(false)
    expect(isHttpsTicketUrl(null)).toBe(false)
  })
})

describe('eventDraft: photo paths match event_submission_path_ok', () => {
  const UID = '3f1c2b4a-0000-4000-8000-000000000001'
  const SUB = '9a8b7c6d-0000-4000-8000-000000000002'
  const RE = new RegExp('^[^/]+/[^/]+/[0-9]{1,4}\\.(jpg|jpeg|png|webp)$')
  test('photoPath builds <uid>/<sub>/<n>.<ext>', () => {
    expect(photoPath(UID, SUB, 1, 'image/jpeg')).toBe(`${UID}/${SUB}/1.jpg`)
    expect(photoPath(UID, SUB, 12, 'image/png')).toBe(`${UID}/${SUB}/12.png`)
    expect(photoPath(UID, SUB, 9999, 'image/webp')).toMatch(RE)
  })
  test('refuses a type, number or id the bucket would refuse', () => {
    expect(photoPath(UID, SUB, 1, 'image/heic')).toBeNull()
    expect(photoPath(UID, SUB, 0, 'image/jpeg')).toBeNull()
    expect(photoPath(UID, SUB, 10000, 'image/jpeg')).toBeNull()
    expect(photoPath(UID, SUB, 1.5, 'image/jpeg')).toBeNull()
    expect(photoPath(null, SUB, 1, 'image/jpeg')).toBeNull()
  })
  test('nextPhotoNumber counts every path used, public URLs ignored', () => {
    expect(nextPhotoNumber([])).toBe(1)
    expect(nextPhotoNumber(null)).toBe(1)
    expect(nextPhotoNumber([`${UID}/${SUB}/1.jpg`, `${UID}/${SUB}/4.png`])).toBe(5)
    expect(nextPhotoNumber(['https://x.supabase.co/storage/v1/object/public/event-images/e/7.jpg'])).toBe(8)
    expect(nextPhotoNumber([`${UID}/${SUB}/9999.jpg`, `${UID}/${SUB}/1.jpg`])).toBe(2)
    expect(nextPhotoNumber([`${UID}/${SUB}/1.jpg`], [2, 3])).toBe(4)
    expect(nextPhotoNumber([], [1])).toBe(2)
  })
  test('isOwnPhotoPath', () => {
    expect(isOwnPhotoPath(`${UID}/${SUB}/2.jpg`, UID, SUB)).toBe(true)
    expect(isOwnPhotoPath(`${UID}/other/2.jpg`, UID, SUB)).toBe(false)
    expect(isOwnPhotoPath('https://x/y.jpg', UID, SUB)).toBe(false)
  })
})

describe('eventDraft: errors map to i18n keys, never the raw message', () => {
  const key = m => draftErrorKey({ message: m })
  test('server codes', () => {
    expect(key('EVENTS_CLOSED')).toBe('evOrgErrClosed')
    expect(key('ADULT_ONLY')).toBe('evOrgAdultOnly')
    expect(key('BANNED')).toBe('contentBannedUser')
    expect(key('BLOCKED')).toBe('contentBlockedTerm')
    expect(key('TOO_MANY_DRAFTS')).toBe('evOrgTooManyDrafts')
    expect(key('NOT_EDITABLE')).toBe('evOrgNotEditable')
    expect(key('PHOTOS_LOCKED')).toBe('evOrgNotEditable')
    expect(key('NOT_FOUND')).toBe('evOrgDraftGone')
    expect(key('BAD_FIELDS')).toBe('evOrgErrGeneric')
  })
  test('network and unknown', () => {
    expect(key('TypeError: Network request failed')).toBe('evOrgErrNet')
    expect(key('relation "x" does not exist')).toBe('evOrgErrGeneric')
    expect(draftErrorKey(null)).toBe('evOrgErrGeneric')
  })
  test('upload kinds', () => {
    expect(uploadErrorKey('refused')).toBe('evOrgUploadRefused')
    expect(uploadErrorKey('too_big')).toBe('evOrgPhotoTooBig')
    expect(uploadErrorKey('net')).toBe('evOrgErrNet')
    expect(uploadErrorKey('other')).toBe('evOrgUploadFailed')
  })
})

describe('eventDraft: photoNumbers', () => {
  test('the numbers of saved paths, other strings ignored', () => {
    const U = '3f1c2b4a-0000-4000-8000-000000000001'
    const S = '9a8b7c6d-0000-4000-8000-000000000002'
    expect(photoNumbers([`${U}/${S}/3.jpg`, `${U}/${S}/12.png`, 'https://x/y.jpg', null])).toEqual([3, 12])
    expect(photoNumbers(null)).toEqual([])
  })
})

describe('eventDraft: classifyUploadFailure', () => {
  test('Storage answers', () => {
    expect(classifyUploadFailure(403, '{"statusCode":"403","error":"Unauthorized","message":"new row violates row-level security policy"}')).toBe('refused')
    expect(classifyUploadFailure(400, '{"message":"new row violates row-level security policy"}')).toBe('refused')
    expect(classifyUploadFailure(413, '')).toBe('too_big')
    expect(classifyUploadFailure(400, 'The object exceeded the maximum allowed size')).toBe('too_big')
    expect(classifyUploadFailure(0, '')).toBe('net')
    expect(classifyUploadFailure(409, '{"message":"The resource already exists"}')).toBe('duplicate')
    expect(classifyUploadFailure(400, '{"statusCode":"409","error":"Duplicate","message":"The resource already exists"}')).toBe('duplicate')
    expect(classifyUploadFailure(400, 'duplicate key')).toBe('duplicate')
    expect(uploadErrorKey('duplicate')).toBe('evOrgUploadFailed')
    expect(classifyUploadFailure(500, '')).toBe('other')
  })
})

describe('eventDraft: fieldsFromRow', () => {
  test('keeps the editable columns, numbers as numbers', () => {
    const f = fieldsFromRow({ title: 'a', price_amount: '15.5', latitude: '35.1', id: 'x', photos: ['p'], performers: ['q'] })
    expect(f.title).toBe('a')
    expect(f.price_amount).toBe(15.5)
    expect(f.latitude).toBe(35.1)
    expect(f.end_date).toBeNull()
    expect(f.id).toBeUndefined()
    expect(f.photos).toBeUndefined()
  })
})

describe('eventDraft: visibleExtraFields', () => {
  test('genre on music and nightlife, performers on music, nightlife and arts', () => {
    expect(visibleExtraFields('music')).toEqual({ genre: true, performers: true })
    expect(visibleExtraFields('nightlife')).toEqual({ genre: true, performers: true })
    expect(visibleExtraFields('arts')).toEqual({ genre: false, performers: true })
    for (const c of ['sports', 'family', 'other', null, undefined]) expect(visibleExtraFields(c)).toEqual({ genre: false, performers: false })
  })
})

describe('eventDraft: applyCategorySwitch', () => {
  const music = { category: 'music', music_genre: 'jazz', performers: ['Ada', 'Zed'] }
  test('music -> sports -> music restores genre and performers', () => {
    const a = applyCategorySwitch(music, 'sports', null)
    expect(a.patch).toEqual({ category: 'sports', music_genre: null, performers: [] })
    expect(a.stash).toEqual({ music_genre: 'jazz', performers: ['Ada', 'Zed'] })
    const b = applyCategorySwitch({ ...music, ...a.patch }, 'music', a.stash)
    expect(b.patch).toEqual({ category: 'music', music_genre: 'jazz', performers: ['Ada', 'Zed'] })
    expect(b.stash).toEqual({ music_genre: null, performers: [] })
  })
  test('arts keeps performers but drops the genre (and brings it back on music)', () => {
    const a = applyCategorySwitch(music, 'arts', null)
    expect(a.patch).toEqual({ category: 'arts', music_genre: null })
    expect(a.stash.music_genre).toBe('jazz')
    const b = applyCategorySwitch({ ...music, ...a.patch }, 'music', a.stash)
    expect(b.patch).toEqual({ category: 'music', music_genre: 'jazz' })
  })
  test('nightlife keeps both: nothing to send but the category', () => {
    expect(applyCategorySwitch(music, 'nightlife', null).patch).toEqual({ category: 'nightlife' })
  })
  test('the saved payload for sports carries null and []', () => {
    expect(toSavePayload(applyCategorySwitch(music, 'sports', null).patch)).toEqual({ category: 'sports', music_genre: null, performers: [] })
  })
  test('a value typed after coming back wins over the stash', () => {
    const a = applyCategorySwitch(music, 'sports', null)
    const b = applyCategorySwitch({ category: 'sports', music_genre: null, performers: [] }, 'arts', a.stash)
    expect(b.patch).toEqual({ category: 'arts', music_genre: null, performers: ['Ada', 'Zed'] })
    const c = applyCategorySwitch({ category: 'arts', music_genre: null, performers: ['New'] }, 'sports', b.stash)
    expect(c.stash.performers).toEqual(['New'])
  })
  test('with no category picked yet nothing is shown', () => {
    expect(applyCategorySwitch({ category: null, music_genre: null, performers: [] }, 'music', null).patch).toEqual({ category: 'music' })
  })
})

describe('eventDraft: hidden values are cleaned', () => {
  test('hideFor blanks only what the category hides, only for keys present', () => {
    expect(hideFor('sports', { music_genre: 'jazz', performers: ['A'], title: 't' })).toEqual({ music_genre: null, performers: [], title: 't' })
    expect(hideFor('sports', { title: 't' })).toEqual({ title: 't' })
    expect(hideFor('arts', { music_genre: 'jazz', performers: ['Ada'] })).toEqual({ music_genre: null, performers: ['Ada'] })
  })
  test('hiddenValuePatch lists what a loaded draft holds against its category', () => {
    expect(hiddenValuePatch('family', { music_genre: 'rock', performers: ['A'] })).toEqual({ music_genre: null, performers: [] })
    expect(hiddenValuePatch('music', { music_genre: 'rock', performers: ['A'] })).toEqual({})
    expect(hiddenValuePatch('family', { music_genre: null, performers: [] })).toEqual({})
  })
  test('fieldsFromRow carries genre and performers and cleans a hidden value', () => {
    expect(fieldsFromRow({ category: 'music', music_genre: 'jazz', performers: ['Ada'] })).toMatchObject({ music_genre: 'jazz', performers: ['Ada'] })
    expect(fieldsFromRow({ category: 'sports', music_genre: 'jazz', performers: ['Ada'] })).toMatchObject({ music_genre: null, performers: [] })
    expect(fieldsFromRow(null).performers).toEqual([])
  })
})

describe('eventDraft: genres', () => {
  const rows = [
    { key: 'b', sort_order: 2, is_active: true, labels: {} }, { key: 'x', sort_order: 1, is_active: false, labels: {} },
    { key: 'a', sort_order: 1, is_active: true, labels: {} }, { key: 'c', sort_order: 3, is_active: true, labels: {} },
  ]
  test('activeGenres: active only, in sort_order', () => { expect(activeGenres(rows).map(r => r.key)).toEqual(['a', 'b', 'c']) })
  test('activeGenres: no rows', () => { expect(activeGenres(null)).toEqual([]) })
  test('genreLabel: language, then Turkish, then English; blank counts as missing', () => {
    expect(genreLabel({ German: 'Jazz', Turkish: 'Caz', English: 'Jazz' }, 'German')).toBe('Jazz')
    expect(genreLabel({ German: '  ', Turkish: 'Caz', English: 'Jazz' }, 'German')).toBe('Caz')
    expect(genreLabel({ German: '', Turkish: '', English: 'Jazz' }, 'German')).toBe('Jazz')
    expect(genreLabel({ English: 'Jazz' }, 'Turkish')).toBe('Jazz')
    expect(genreLabel({}, 'Turkish')).toBeNull()
    expect(genreLabel(null, 'Turkish')).toBeNull()
  })
})

describe('eventDraft: checkPerformer', () => {
  test('accepts 2 to 60 characters, trimmed', () => {
    expect(checkPerformer('  DJ Ada ', [])).toEqual({ ok: true, name: 'DJ Ada' })
    expect(checkPerformer('Jo', [])).toEqual({ ok: true, name: 'Jo' })
    expect(checkPerformer('A', []).key).toBe('evOrgPerfShort')
    expect(checkPerformer('   ', []).key).toBe('evOrgPerfShort')
    expect(checkPerformer('x'.repeat(60), []).ok).toBe(true)
    expect(checkPerformer('x'.repeat(61), []).key).toBe('evOrgPerfShort')
  })
  test('counts characters, not UTF-16 units', () => { expect(checkPerformer('😀'.repeat(60), []).ok).toBe(true) })
  test('refuses a link or a phone number', () => {
    expect(checkPerformer('ada@club', []).key).toBe('evOrgPerfContact')
    expect(checkPerformer('instagram ada', []).key).toBe('evOrgPerfContact')
    expect(checkPerformer('0533 123 45 67', []).key).toBe('evOrgPerfContact')
    expect(checkPerformer('Studio 54', []).ok).toBe(true)
  })
  test('refuses a duplicate (any case) and more than 10', () => {
    expect(checkPerformer('ada', ['Ada']).key).toBe('evOrgPerfDup')
    expect(checkPerformer('New', Array.from({ length: 10 }, (_, i) => `Name ${i}`)).ok).toBe(false)
    expect(checkPerformer('New', Array.from({ length: 9 }, (_, i) => `Name ${i}`)).ok).toBe(true)
  })
})
