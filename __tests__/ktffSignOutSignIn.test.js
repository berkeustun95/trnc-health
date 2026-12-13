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
