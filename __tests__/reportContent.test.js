// utils/reportContent.js is the ONE source of the report-content maps (old and new Reports tab). The values below are the ones
// screens/AdminScreen.js held on origin/main before the move: a drift in either direction fails here.
const C = require('../utils/reportContent')

describe('report content maps', () => {
  test('REASON_LABELS', () => {
    expect(C.REASON_LABELS).toEqual({ offensive: 'Offensive', harassment: 'Harassment', spam: 'Spam', false_info: 'False info', other: 'Other', prohibited_item: 'Prohibited item' })
  })
  test('CONTENT_TABLE', () => {
    expect(C.CONTENT_TABLE).toEqual({ review: 'reviews', question: 'questions', answer: 'answers', facility: 'facilities', place: 'places', profile: 'profiles', message: 'messages', vehicle: 'vehicles', listing: 'marketplace_listings' })
  })
  test('AUTHOR_COL (profile is its own id)', () => {
    expect(C.AUTHOR_COL).toEqual({ review: 'customer_id', question: 'customer_id', answer: 'provider_id', facility: 'provider_id', place: 'submitted_by', profile: 'id', message: 'sender_id', vehicle: 'owner_id', listing: 'owner_id' })
  })
  test('AUTHOR_VIA_RPC', () => {
    expect([...C.AUTHOR_VIA_RPC].sort()).toEqual(['review', 'vehicle'])
  })
  test('TEXT_COL', () => {
    expect(C.TEXT_COL).toEqual({ review: 'comment', question: 'body', answer: 'body', facility: 'name', place: 'name', profile: 'display_name', message: 'body', vehicle: 'description', listing: 'description' })
  })
  test('EXTRA_COLS', () => {
    expect(C.EXTRA_COLS).toEqual({ message: ['deleted_at'], vehicle: ['make', 'model', 'year', 'status'], listing: ['title', 'status', 'deleted_at'] })
  })
  test('READ_ONLY_REPORT_TYPES', () => {
    expect(C.READ_ONLY_REPORT_TYPES).toEqual(['profile'])
  })
  test('every type has a table and a text column', () => {
    expect(Object.keys(C.TEXT_COL).sort()).toEqual(Object.keys(C.CONTENT_TABLE).sort())
    expect(Object.keys(C.AUTHOR_COL).sort()).toEqual(Object.keys(C.CONTENT_TABLE).sort())
  })
})
