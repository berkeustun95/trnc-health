// Canlı Skor follow, the whole sign-out -> sign-in sequence on one in-memory database (2026-12-13, accounts only):
// sign-out clears THIS phone's match-only token and leaves the follows alone; the next signed-in launch re-registers it
// through the App.js effect's helper (registerFollowTokenForAccount + saveFollowPushToken), with no prompt and no follow write.
const mockDb = { ktff_team_follows: [], ktff_match_follows: [], ktff_follow_settings: [], profiles: [] }
const mockLog = []
const mockState = { session: null }
const mockStore = {}

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    setItem: jest.fn(async (k, v) => { mockStore[k] = v }),
    getItem: jest.fn(async k => (k in mockStore ? mockStore[k] : null)),
    removeItem: jest.fn(async k => { delete mockStore[k] }),
  },
}))
jest.mock('../lib/supabase', () => {
  // A query on one table: filters narrow the rows; the verb decides what awaiting it does.
  function query(table) {
    const filters = []
    let verb = 'select', patch = null, lim = null, single = false
    const match = r => filters.every(f => f(r))
    const q = {
      select: () => q,
      update: p => { verb = 'update'; patch = p; return q },
      upsert: p => { verb = 'upsert'; patch = p; return q },
      delete: () => { verb = 'delete'; return q },
      eq: (c, v) => { filters.push(r => r[c] === v); return q },
      not: (c, op, v) => { filters.push(r => !(op === 'is' && v === null ? r[c] === null || r[c] === undefined : false)); return q },
      limit: n => { lim = n; return q },
      maybeSingle: () => { single = true; return q },
      then: (res, rej) => {
        mockLog.push({ table, verb, patch })
        const rows = mockDb[table]
        let out
        if (verb === 'update') { rows.filter(match).forEach(r => Object.assign(r, patch)); out = { data: null, error: null } }
        else if (verb === 'upsert') {
          const hit = rows.find(r => r.user_id === patch.user_id)
          if (hit) Object.assign(hit, patch); else rows.push({ ...patch })
          out = { data: null, error: null }
        } else if (verb === 'delete') { mockDb[table] = rows.filter(r => !match(r)); out = { data: null, error: null } }
        else {
          const hit = rows.filter(match).slice(0, lim ?? rows.length)
          out = { data: single ? (hit[0] ?? null) : hit, error: null }
        }
        return Promise.resolve(out).then(res, rej)
      },
    }
    return q
  }
  return {
    isGuest: s => s?.user?.is_anonymous === true,
    supabase: {
      auth: {
        getSession: jest.fn(async () => ({ data: { session: mockState.session } })),
        signOut: jest.fn(async () => { mockState.session = null; return { error: null } }),
      },
      from: jest.fn(table => query(table)),
      rpc: jest.fn(async () => ({ error: null })),
    },
  }
})

const { supabase } = require('../lib/supabase')
const H = require('../utils/signOut')
const { registerFollowTokenForAccount } = require('../utils/ktffFollow')

const USER = 'u-acct'
const TOKEN = 'ExponentPushToken[this-phone]'
const signIn = () => { mockState.session = { user: { id: USER, is_anonymous: false } } }
const notif = (status = 'granted') => ({
  getPermissionsAsync: jest.fn(async () => ({ status })),
  requestPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
  getExpoPushTokenAsync: jest.fn(async () => ({ data: TOKEN })),
  setNotificationChannelAsync: jest.fn(async () => {}),
  AndroidImportance: { MAX: 5 },
})
// What the App.js effect passes in.
const effect = N => registerFollowTokenForAccount(supabase, USER, 'Turkish',
  { Notifications: N, Platform: { OS: 'android' }, projectId: 'p', save: H.saveFollowPushToken })

beforeEach(() => {
  mockLog.length = 0
  Object.keys(mockStore).forEach(k => delete mockStore[k])
  mockDb.ktff_team_follows = [{ user_id: USER, team_id: 5, league_id: 1 }]
  mockDb.ktff_match_follows = [{ user_id: USER, match_id: 9 }]
  mockDb.ktff_follow_settings = []
  mockDb.profiles = [{ id: USER, role: 'customer' }]
  signIn()
})

test('sign-out clears this phone\'s token and keeps the follows; the next sign-in re-registers it with no prompt and no follow write', async () => {
  // 1. signed in: the match-only token is registered
  const N1 = notif()
  expect(await effect(N1)).toBe(true)
  expect(mockDb.ktff_follow_settings).toEqual([{ user_id: USER, push_token: TOKEN, push_lang: 'Turkish' }])

  // 2. sign out (this device): token cleared, follows untouched
  mockLog.length = 0
  await H.signOutThisDevice()
  expect(mockState.session).toBeNull()
  expect(mockDb.ktff_follow_settings[0].push_token).toBeNull()
  expect(mockDb.ktff_team_follows).toEqual([{ user_id: USER, team_id: 5, league_id: 1 }])
  expect(mockDb.ktff_match_follows).toEqual([{ user_id: USER, match_id: 9 }])
  const followWrites = mockLog.filter(o => /^ktff_(team|match)_follows$/.test(o.table) && o.verb !== 'select')
  expect({ followWrites }).toEqual({ followWrites: [] })

  // 3. signed out: nothing re-registers (the session check refuses the write)
  expect(await effect(notif())).toBe(false)
  expect(mockDb.ktff_follow_settings[0].push_token).toBeNull()

  // 4. signed in again: the effect puts the token back, asks for nothing, writes no follow row
  signIn()
  mockLog.length = 0
  const N2 = notif()
  expect(await effect(N2)).toBe(true)
  expect(mockDb.ktff_follow_settings[0]).toMatchObject({ user_id: USER, push_token: TOKEN, push_lang: 'Turkish' })
  expect(N2.requestPermissionsAsync).not.toHaveBeenCalled()
  expect(mockDb.ktff_team_follows).toHaveLength(1)
  expect(mockDb.ktff_match_follows).toHaveLength(1)
  const writes = mockLog.filter(o => o.verb !== 'select')
  expect(writes.map(o => o.table)).toEqual(['ktff_follow_settings'])
})

test('after sign-in with permission not granted nothing registers and nothing prompts', async () => {
  const N = notif('undetermined')
  expect(await effect(N)).toBe(false)
  expect(N.requestPermissionsAsync).not.toHaveBeenCalled()
  expect(mockDb.ktff_follow_settings).toEqual([])
})

test('an account that turned pushes off (push_on false) stays unregistered after sign-in', async () => {
  mockDb.ktff_follow_settings = [{ user_id: USER, push_on: false, push_token: null }]
  expect(await effect(notif())).toBe(false)
  expect(mockDb.ktff_follow_settings[0].push_token).toBeNull()
})

// Partner accounts (Berke, 2026-12-15, option A): someone who followed as a customer and later became a partner account. Partner
// sign-out stays a bare signOut(), so the launch clears the saved match-only address instead, and writes nothing else.
describe('partner account on launch', () => {
  const { syncFollowTokenForAccount } = require('../utils/ktffFollow')
  const launch = N => syncFollowTokenForAccount(supabase, USER, 'Turkish',
    { Notifications: N, Platform: { OS: 'ios' }, projectId: 'p', save: H.saveFollowPushToken, clear: H.clearPartnerFollowToken })
  const writes = () => mockLog.filter(x => x.verb !== 'select')
  const PARTNER_ROLES = ['provider', 'estate_agent', 'organizer', 'home_service_provider', 'insurance_provider', 'a_future_role']
  beforeEach(() => {
    mockDb.ktff_team_follows = [{ user_id: USER, team_id: 10 }]
    mockDb.ktff_match_follows = []
    mockDb.ktff_follow_settings = [{ user_id: USER, push_token: TOKEN, push_lang: 'Turkish', push_on: true }]
    mockDb.profiles = [{ id: USER, role: 'customer', push_token: 'profile-token' }]
    mockLog.length = 0
    signIn()
  })

  test.each(PARTNER_ROLES)('%s: the saved address is cleared, nothing is saved, no other write', async role => {
    mockDb.profiles[0].role = role
    const N = notif()
    await launch(N)
    expect(writes()).toEqual([{ table: 'ktff_follow_settings', verb: 'update', patch: { push_token: null } }])
    expect(mockDb.ktff_follow_settings).toEqual([{ user_id: USER, push_token: null, push_lang: 'Turkish', push_on: true }])
    expect(mockDb.ktff_team_follows).toHaveLength(1)
    expect(mockDb.profiles).toEqual([{ id: USER, role, push_token: 'profile-token' }])
    expect(N.getPermissionsAsync).not.toHaveBeenCalled()
    expect(N.getExpoPushTokenAsync).not.toHaveBeenCalled()
  })

  test('a follow with no saved address: a partner account never registers one', async () => {
    mockDb.profiles[0].role = 'provider'
    mockDb.ktff_follow_settings = []
    const N = notif()
    await launch(N)
    expect(writes()).toEqual([])
    expect(N.getExpoPushTokenAsync).not.toHaveBeenCalled()
  })

  test('a partner account that never followed anything: no write at all', async () => {
    mockDb.profiles[0].role = 'provider'
    mockDb.ktff_team_follows = []
    mockDb.ktff_follow_settings = []
    await launch(notif())
    expect(writes()).toEqual([])
  })

  test.each(['customer', 'admin'])('control, %s: the address is registered as before', async role => {
    mockDb.profiles[0].role = role
    mockDb.ktff_follow_settings = []
    await launch(notif())
    expect(mockDb.ktff_follow_settings).toEqual([expect.objectContaining({ user_id: USER, push_token: TOKEN })])
  })

  test('role unknown (no profile row): neither saves nor clears', async () => {
    mockDb.profiles = []
    await launch(notif())
    expect(writes()).toEqual([])
  })

  // Canlı Skor saves through the same writer (App's ensureFollowPush), and a role can change while the app is open.
  test.each(PARTNER_ROLES)('%s: a save from inside Canlı Skor, or a language change, writes nothing', async role => {
    mockDb.profiles[0].role = role
    const before = JSON.stringify(mockDb.ktff_follow_settings)
    expect(await H.saveFollowPushToken('ExponentPushToken[new]', USER, 'Greek')).toBe(false)
    await H.saveFollowPushLang(USER, 'Greek')
    expect(writes()).toEqual([])
    expect(JSON.stringify(mockDb.ktff_follow_settings)).toBe(before)
    expect(mockStore.ada_registered_follow_push_token).not.toBe('ExponentPushToken[new]')
  })

  test.each(['customer', 'admin'])('control, %s: both still save', async role => {
    mockDb.profiles[0].role = role
    expect(await H.saveFollowPushToken('ExponentPushToken[new]', USER, 'Turkish')).toBe(true)
    await H.saveFollowPushLang(USER, 'Greek')
    expect(mockDb.ktff_follow_settings[0]).toMatchObject({ push_token: 'ExponentPushToken[new]', push_lang: 'Greek' })
  })

  test('a clear that lands after another account signed in keeps that account\'s remembered address', async () => {
    const real = supabase.from.getMockImplementation()
    mockStore.ada_registered_follow_push_token = 'ExponentPushToken[next-account]'
    supabase.from.mockImplementationOnce(t => { mockState.session = { user: { id: 'next', is_anonymous: false } }; return real(t) })
    await H.clearPartnerFollowToken(USER)
    expect(mockStore.ada_registered_follow_push_token).toBe('ExponentPushToken[next-account]')
  })

  test('the clear refuses another user and a signed-out phone', async () => {
    await H.clearPartnerFollowToken('someone-else')
    mockState.session = null
    await H.clearPartnerFollowToken(USER)
    expect(writes()).toEqual([])
  })
})
