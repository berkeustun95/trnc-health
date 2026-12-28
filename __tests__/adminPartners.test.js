// Admin Partners tab, the pure part: the status matrix, the undo boundary, refusal words, search, pill counts, the Doveç guard.
const mockRpc = jest.fn(async () => ({ data: [], error: null }))
jest.mock('../lib/supabase', () => ({ supabase: { rpc: (...a) => mockRpc(...a) } }))

const P = require('../utils/adminPartners')
const F = require('../constants/flags')

const NOW = Date.parse('2026-12-10T12:00:00Z')
const ON = Object.fromEntries(Object.keys(P.MODULE_LIVE).map(k => [k, true]))
const row = (kind, o = {}) => ({ kind, ref: kind === 'eatery' || kind === 'dealer' ? 'id-1' : kind, name: `${kind} name`, live: true, locked: false, off: false, off_since: null, can_undo: false, undo_until: null, ...o })
const DARK = { ...ON, dovec: false }
const st = (r, flags = ON, now = NOW) => P.partnerStatus(r, flags, now)

beforeEach(() => mockRpc.mockClear())

describe('MODULE_LIVE reads the real launch flags', () => {
  test('every kind maps to the named constant', () => {
    expect(P.MODULE_LIVE).toEqual({
      eatery: F.EATERY_LIVE, dealer: F.MODULE_FLAGS.cars, towing: F.MODULE_FLAGS.towing, driving_school: F.MODULE_FLAGS.ehliyet,
      estate_agency: F.MODULE_FLAGS.accommodation, hotel: F.HOTELS_LIVE, dovec: F.DOVEC_PARTNER_LIVE,
      north_houses: F.NORTH_HOUSES_LIVE, alasia_dorm: F.DORMS_LIVE, velesbit: F.VELES_LIVE,
    })
    Object.values(P.MODULE_LIVE).forEach(v => expect(typeof v).toBe('boolean'))
  })
})

describe('partnerStatus matrix', () => {
  test('visible partner: switch on', () => {
    expect(st(row('towing'))).toMatchObject({ status: 'Visible in app', visible: true, control: 'switch-on' })
  })
  test('locked: no switch', () => {
    expect(st(row('home_services', { locked: true, ref: null }))).toMatchObject({ status: 'Locked · live', control: 'locked' })
    expect(st(row('pets', { locked: true, ref: null, live: false }))).toMatchObject({ status: 'Locked · hidden', visible: false })
  })
  test('dovec while dark: on hold, no switch, whatever else the row says', () => {
    expect(st(row('dovec'), DARK)).toMatchObject({ status: 'On hold', control: 'onhold', visible: false })
    expect(st(row(' Dovec '), DARK)).toMatchObject({ control: 'onhold' })
    expect(st(row('dovec', { off: true, can_undo: true, undo_until: new Date(NOW + 60000).toISOString() }), DARK)).toMatchObject({ control: 'onhold' })
  })
  test('dovec once live: the same matrix as every other partner, with no next-update note', () => {
    expect(st(row('dovec'))).toEqual({ status: 'Visible in app', visible: true, control: 'switch-on', note: undefined })
    expect(st(row('dovec', { live: false }))).toMatchObject({ status: 'Hidden', control: 'none-notlaunched', visible: false })
    const off = { off: true, off_since: new Date(NOW).toISOString(), can_undo: true, undo_until: new Date(NOW + 300000).toISOString() }
    expect(st(row('dovec', off))).toMatchObject({ control: 'switch-undo', visible: false, note: undefined })
    expect(st(row('dovec', off), ON, NOW + 300000)).toMatchObject({ control: 'golive' })
  })
  test('dealer active on the server while the cars flag is dark: Hidden, Preview only', () => {
    expect(st(row('dealer'), { ...ON, dealer: false })).toMatchObject({ status: 'Hidden — Preview only', control: 'none-notlaunched', visible: false })
  })
  test('eatery not launched (live false): Preview only; other kinds plain Hidden', () => {
    expect(st(row('eatery', { live: false })).status).toBe('Hidden — Preview only')
    expect(st(row('hotel', { live: false })).status).toBe('Hidden')
    expect(st(row('towing'), { ...ON, towing: false }).status).toBe('Hidden')
    expect(st(row('hotel', { live: false })).control).toBe('none-notlaunched')
  })
  test('eatery switched OFF reads plain Hidden, never Preview only', () => {
    const off = row('eatery', { off: true, off_since: new Date(NOW - 3600e3).toISOString(), can_undo: false, undo_until: new Date(NOW - 3300e3).toISOString() })
    expect(st(off).status).not.toMatch(/Preview/)
    expect(st(off).status).toMatch(/^Hidden/)
  })
  test('code partners carry the next-update note while switches are not in the app; others do not', () => {
    expect(P.PARTNER_SWITCHES_IN_APP).toBe(false)
    for (const k of ['north_houses', 'alasia_dorm', 'velesbit']) {
      expect(st(row(k, { live: null })).note).toBe('Takes effect after the next app update')
    }
    expect(st(row('hotel')).note).toBeUndefined()
    expect(st(row('eatery')).note).toBeUndefined()
  })
  test('live null (code partner) is visible when its flag is on', () => {
    expect(st(row('velesbit', { live: null }))).toMatchObject({ visible: true, control: 'switch-on' })
  })
})

describe('undo window', () => {
  const undoUntil = NOW + 5 * 60000
  const off = o => row('towing', { off: true, off_since: new Date(NOW).toISOString(), can_undo: true, undo_until: new Date(undoUntil).toISOString(), ...o })
  test('inside the window: Hidden with the Famagusta time, switch-undo', () => {
    const r = st(off(), ON, NOW)
    expect(r.control).toBe('switch-undo')
    expect(r.status).toBe('Hidden · can switch back on until 14:05')   // 12:05 UTC = 14:05 Famagusta (EET, winter)
    expect(r.visible).toBe(false)
  })
  test('exactly at undo_until - 10 s the switch is gone; one ms before it is still there', () => {
    expect(st(off(), ON, undoUntil - 10000 - 1).control).toBe('switch-undo')
    expect(st(off(), ON, undoUntil - 10000).control).toBe('golive')
  })
  test('past the window: Hidden since D Mon, go-live label', () => {
    expect(st(off(), ON, undoUntil + 1000)).toMatchObject({ status: 'Hidden since 10 Dec · switching on is a go-live step', control: 'golive' })
  })
  test('the server saying can_undo false ends it at once', () => {
    expect(st(off({ can_undo: false }), ON, NOW).control).toBe('golive')
  })
})

describe('groups, summary, pills, search', () => {
  const rows = [
    row('eatery', { name: 'A' }), row('eatery', { name: 'B', live: false }),
    row('towing', { name: 'Tow' }), row('hotel', { name: 'H', off: true, off_since: '2026-12-01T10:00:00Z' }),
    row('dovec', { name: 'D' }), row('home_services', { name: 'HS', locked: true, ref: null, live: true }),
  ]
  test('"n of n live" counts what is visible in the app', () => {
    expect(P.groupSummary(rows.slice(0, 2), DARK, NOW)).toBe('1 of 2 live')
    expect(P.groupSummary([rows[3]], DARK, NOW)).toBe('0 of 1 live')
  })
  test('pill counts: Visible + Hidden = All; off, not launched, on hold all count as Hidden', () => {
    expect(P.pillCounts(rows, DARK, NOW)).toEqual({ all: 6, visible: 3, hidden: 3 })   // visible: A, Tow, locked-live HS
  })
  test('sections follow the fixed order and drop empty groups; pill and search narrow rows only', () => {
    const all = P.buildSections(rows, { flags: DARK, nowMs: NOW })
    expect(all.map(s => s.title)).toEqual(['Eateries', 'Towing', 'Property & stay', 'Hotels', 'Locked'])
    expect(all[0].summary).toBe('1 of 2 live')
    const hidden = P.buildSections(rows, { pill: 'hidden', flags: DARK, nowMs: NOW })
    expect(hidden[0].data.map(r => r.name)).toEqual(['B'])
    expect(hidden[0].summary).toBe('1 of 2 live')
    expect(P.GROUPS.find(g => g.key === 'eatery').tools.map(t => t.tab)).toEqual(['RestaurantPins', 'RestaurantHours', 'RestaurantAutoOrders', 'AutoOrderSummary'])
    expect(P.GROUPS.find(g => g.key === 'cars').tools.map(t => t.tab)).toEqual(['Rental', 'Cars'])
  })
  test('home count = off === true only', () => {
    expect(P.homeSwitchedOff([{ off: true }, { off: false }, { off: true }, {}])).toBe(2)
    expect(P.homeSwitchedOff(rows)).toBe(1)
  })
  test('search is case and Turkish-accent insensitive and trims', () => {
    expect(P.matchesSearch('Şişli Çiğköfte Ünal Öz', '  sisli cigkofte ')).toBe(true)
    expect(P.matchesSearch('ISPARTA Kebap', 'ısparta')).toBe(true)
    expect(P.matchesSearch('İstanbul Grill', 'istanbul')).toBe(true)
    expect(P.matchesSearch('Ünal Öz', 'UNAL oz')).toBe(true)
    expect(P.matchesSearch('Güneş', 'GUNES')).toBe(true)
    expect(P.matchesSearch('Bar', 'Foo')).toBe(false)
    expect(P.matchesSearch('Bar', '   ')).toBe(true)
  })
})

describe('refusals and confirm text', () => {
  test('codes are parsed out of a Postgres message', () => {
    expect(P.refusalCode({ message: 'ALREADY_OFF' })).toBe('ALREADY_OFF')
    expect(P.refusalCode({ message: 'error: UNDO_EXPIRED (P0001)' })).toBe('UNDO_EXPIRED')
    expect(P.refusalCode({ message: 'NOT_OFFSET' })).toBeNull()
    expect(P.refusalCode(new Error('Network request failed'))).toBeNull()
  })
  test('the words', () => {
    expect(P.refusalMessage('ALREADY_OFF')).toBe('Already hidden by another admin')
    expect(P.refusalMessage('UNDO_EXPIRED')).toBe('The 5 minutes are over. Switching it back on is now a go-live step.')
    expect(P.refusalMessage('NOT_OFF')).toBe('It is already back on')
    expect(P.refusalMessage('NOT_FOUND')).toBe('This partner no longer exists')
    expect(P.refusalMessage('NOT_ADMIN')).toBe('Admin access removed')
    expect(P.refusalMessage('LOCKED_KIND')).toBe('This partner is locked')
    expect(P.refusalMessage(null)).toBe('Could not be saved. Showing what the server has now.')
    expect(P.refusalMessage('BAD_KIND')).toBe('Could not be saved. Showing what the server has now.')
  })
  test('confirm body names the size and ends with the undo line', () => {
    expect(P.confirmBody(row('eatery'))).toMatch(/^Its menu and ordering disappear/)
    expect(P.confirmBody(row('dealer'))).toMatch(/^All its cars disappear/)
    expect(P.confirmBody(row('estate_agency'))).toMatch(/^All its listings disappear/)
    expect(P.confirmBody(row('driving_school'))).toMatch(/^All its branches disappear/)
    expect(P.confirmBody(row('hotel'))).toMatch(/^This hotel disappears/)
    expect(P.confirmBody(row('dovec'))).toBe('All its projects disappear from the app for everyone now. You can switch it back on here for 5 minutes.')
    for (const k of ['eatery', 'dealer', 'towing', 'hotel', 'velesbit', 'alasia_dorm', 'north_houses']) {
      expect(P.confirmBody(row(k))).toMatch(/You can switch it back on here for 5 minutes\.$/)
    }
    expect(P.confirmBody(row('north_houses'))).toMatch(/Booking requests are refused at once/)
    for (const k of ['velesbit', 'alasia_dorm', 'north_houses']) expect(P.confirmBody(row(k))).toMatch(/after the next app update/)
  })
})

const DOVEC_RPCS = kind => [
  ['admin_set_partner_off', { p_kind: kind, p_ref: 'dovec' }],
  ['admin_undo_partner_off', { p_kind: kind, p_ref: 'dovec' }],
  ['admin_partner_listings', { p_kind: kind, p_ref: 'dovec' }],
]

describe('Doveç is live: the same rpc path as every other partner', () => {
  test.each([['dovec'], ['Dovec'], [' DOVEC ']])('set / undo / listings send %p through', async kind => {
    expect(P.MODULE_LIVE.dovec).toBe(true)
    for (const fn of [P.setPartnerOff, P.undoPartnerOff, P.loadListings]) {
      const res = await fn(kind, 'dovec')
      expect(res.error).toBeNull()
    }
    expect(mockRpc.mock.calls).toEqual(DOVEC_RPCS(kind))
  })
  test('another kind calls the rpc with the server parameter names', async () => {
    await P.setPartnerOff('towing', 'x')
    await P.undoPartnerOff('towing', 'x')
    await P.loadListings('dealer', 'x')
    expect(mockRpc.mock.calls).toEqual([
      ['admin_set_partner_off', { p_kind: 'towing', p_ref: 'x' }],
      ['admin_undo_partner_off', { p_kind: 'towing', p_ref: 'x' }],
      ['admin_partner_listings', { p_kind: 'dealer', p_ref: 'x' }],
    ])
  })
})

describe('Doveç if DOVEC_PARTNER_LIVE is set back to false', () => {
  afterEach(() => jest.dontMock('../constants/flags'))
  test('set / undo / listings are refused before any rpc', async () => {
    let Dark
    jest.isolateModules(() => {
      jest.doMock('../constants/flags', () => ({ ...jest.requireActual('../constants/flags'), DOVEC_PARTNER_LIVE: false }))
      Dark = require('../utils/adminPartners')
    })
    expect(Dark.MODULE_LIVE.dovec).toBe(false)
    for (const kind of ['dovec', 'Dovec', ' DOVEC ']) {
      for (const fn of [Dark.setPartnerOff, Dark.undoPartnerOff, Dark.loadListings]) {
        const res = await fn(kind, 'dovec')
        expect(res.error.message).toBe('LOCKED_KIND')
      }
    }
    expect(mockRpc).not.toHaveBeenCalled()
  })
})

describe('loadDirectory', () => {
  test('rows, missing rpc, failure; a failed read is never an empty list', async () => {
    mockRpc.mockResolvedValueOnce({ data: [{ kind: 'towing' }, null, { nokind: 1 }], error: null })
    expect((await P.loadDirectory()).rows).toEqual([{ kind: 'towing' }])
    mockRpc.mockResolvedValueOnce({ data: null, error: { code: 'PGRST202' } })
    expect(await P.loadDirectory()).toEqual({ missing: true })
    mockRpc.mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'NOT_ADMIN' } })
    expect(await P.loadDirectory()).toEqual({ failed: true })
    mockRpc.mockRejectedValueOnce(new Error('offline'))
    expect(await P.loadDirectory()).toEqual({ failed: true })
    mockRpc.mockResolvedValueOnce({ data: {}, error: null })
    expect(await P.loadDirectory()).toEqual({ failed: true })
  })
})

describe('listingLine status words', () => {
  test('known vehicle and property statuses read in plain words; unknown ones are hidden', () => {
    const w = { active: 'Live', pending: 'Waiting for review', rejected: 'Rejected', archived: 'Archived', delisted: 'Removed from feed', expired: 'Expired', removed: 'Removed' }
    for (const [k, v] of Object.entries(w)) {
      expect(P.listingLine('dealer', { make: 'Kia', status: k }).state).toBe(v)
      expect(P.listingLine('estate_agency', { title: 'Flat', status: k }).state).toBe(v)
    }
    for (const bad of ['weird', '', null, undefined, 'constructor', '__proto__']) expect(P.listingLine('dealer', { make: 'Kia', status: bad }).state).toBeNull()
  })
})
