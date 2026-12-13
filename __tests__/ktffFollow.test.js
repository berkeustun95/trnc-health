// Canlı Skor follow, the pure half (utils/ktffFollow.js): error mapping, the writes and the re-registration at sign-in.
// The client and the storage are fakes; what is asserted is what each request carries, not a server.
const ktff = require('../utils/ktffFollow')
const { followErrorKind, addTeamFollow, addMatchFollow, saveFollowPush, registerFollowTokenForAccount, LEGACY_GUEST_KEY } = ktff

const USER = 'u-own'
// answer(table, row) -> { error } | undefined | throws
function fakeClient(answer = () => undefined) {
  const calls = []
  return {
    calls,
    from: table => ({
      upsert: async (row, opts) => {
        calls.push({ table, row, opts })
        return { error: (await answer(table, row)) || null }
      },
    }),
  }
}

describe('followErrorKind', () => {
  test.each([
    ['KF005', 'limitTeams'], ['KF006', 'limitMatches'],
    ['KF001', 'stale'], ['KF002', 'stale'], ['KF003', 'stale'], ['KF004', 'stale'],
    ['42501', 'other'], ['NET', 'other'], [undefined, 'other'],
  ])('%s -> %s', (code, kind) => { expect(followErrorKind({ code })).toBe(kind) })
  test('no error -> null', () => { expect(followErrorKind(null)).toBeNull() })
})

describe('adds are ignore-duplicates upserts (authenticated has no UPDATE grant)', () => {
  test('team', async () => {
    const c = fakeClient()
    expect(await addTeamFollow(c, USER, { team_id: 5, league_id: 1, team_name: 'ignored by the server' })).toBeNull()
    expect(c.calls[0].table).toBe('ktff_team_follows')
    expect(c.calls[0].row).toEqual({ user_id: USER, team_id: 5, league_id: 1 })
    expect(c.calls[0].opts).toEqual({ onConflict: 'user_id,team_id', ignoreDuplicates: true })
  })
  test('match', async () => {
    const c = fakeClient()
    await addMatchFollow(c, USER, 100)
    expect(c.calls[0].row).toEqual({ user_id: USER, match_id: 100 })
    expect(c.calls[0].opts).toEqual({ onConflict: 'user_id,match_id', ignoreDuplicates: true })
  })
  test('a refusal comes back with its code; a thrown request is a network error, not a crash', async () => {
    expect(await addMatchFollow(fakeClient(() => ({ code: 'KF006' })), USER, 1)).toEqual({ code: 'KF006' })
    const err = await addMatchFollow(fakeClient(() => { throw new Error('Network request failed') }), USER, 1)
    expect(followErrorKind(err)).toBe('other')
  })
  test('the push switch is a plain upsert on user_id', async () => {
    const c = fakeClient()
    await saveFollowPush(c, USER, false)
    expect(c.calls[0].table).toBe('ktff_follow_settings')
    expect(c.calls[0].row).toMatchObject({ user_id: USER, push_on: false })
    expect(c.calls[0].opts).toEqual({ onConflict: 'user_id' })
  })
})


describe('a guest cannot follow: the copy-at-sign-in code is gone (2026-12-13)', () => {
  test('no claim, no mirror, no guest-key reader is exported any more', () => {
    for (const name of ['claimGuestFollows', 'mirrorGuestFollows', 'readGuest', 'GUEST_KEY']) expect(ktff[name]).toBeUndefined()
  })
  test('the old device key survives only as the one name App removes', () => { expect(LEGACY_GUEST_KEY).toBe('ada.ktffGuestFollows.v1') })
})

describe('registerFollowTokenForAccount (sign-out clears the token, sign-in puts it back)', () => {
  // Fake reads: select().eq().limit() and select().eq().maybeSingle() both end in a thenable.
  function readClient({ teams = [], matches = [], settings = null, error = null } = {}) {
    const reads = []
    const answer = table => {
      if (error && error.table === table) return { data: null, error: error.err }
      if (table === 'ktff_team_follows') return { data: teams, error: null }
      if (table === 'ktff_match_follows') return { data: matches, error: null }
      return { data: settings, error: null }
    }
    return {
      reads,
      from: table => {
        reads.push(table)
        const q = { select: () => q, eq: () => q, limit: () => q, maybeSingle: () => q, then: res => res(answer(table)) }
        return q
      },
    }
  }
  function deps(status = 'granted') {
    const Notifications = {
      getPermissionsAsync: jest.fn(async () => ({ status })),
      requestPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
      getExpoPushTokenAsync: jest.fn(async () => ({ data: 'ExponentPushToken[acct]' })),
      setNotificationChannelAsync: jest.fn(async () => {}),
      AndroidImportance: { MAX: 5 },
    }
    return { Notifications, Platform: { OS: 'ios' }, projectId: 'p', save: jest.fn(async () => true) }
  }
  const T = [{ team_id: 5 }]

  test('an account with a team follow, push on (no row = on) and notifications granted registers, with its own id and language', async () => {
    const d = deps()
    expect(await registerFollowTokenForAccount(readClient({ teams: T }), USER, 'Turkish', d)).toBe(true)
    expect(d.save).toHaveBeenCalledWith('ExponentPushToken[acct]', USER, 'Turkish')
  })
  test('a match follow alone is enough, and an explicit push_on true too', async () => {
    const d = deps()
    expect(await registerFollowTokenForAccount(readClient({ matches: [{ match_id: 1 }], settings: { push_on: true } }), USER, 'English', d)).toBe(true)
    expect(d.save).toHaveBeenCalledTimes(1)
  })
  test.each([
    ['no follows', {}, 'granted'],
    ['push switched off', { teams: T, settings: { push_on: false } }, 'granted'],
    ['notifications not granted', { teams: T }, 'denied'],
    ['notifications undetermined', { teams: T }, 'undetermined'],
  ])('%s: no token is fetched or saved, and permission is never asked', async (_n, rows, status) => {
    const d = deps(status)
    expect(await registerFollowTokenForAccount(readClient(rows), USER, 'English', d)).toBe(false)
    expect(d.save).not.toHaveBeenCalled()
    expect(d.Notifications.getExpoPushTokenAsync).not.toHaveBeenCalled()
    expect(d.Notifications.requestPermissionsAsync).not.toHaveBeenCalled()
  })
  test('a failed read or a throwing client is silent and registers nothing', async () => {
    const d = deps()
    expect(await registerFollowTokenForAccount(readClient({ teams: T, error: { table: 'ktff_follow_settings', err: { code: '500' } } }), USER, 'English', d)).toBe(false)
    expect(await registerFollowTokenForAccount({ from: () => { throw new Error('offline') } }, USER, 'English', d)).toBe(false)
    expect(d.save).not.toHaveBeenCalled()
  })
})

// 2026-12-13: a guest's follows copied at sign-in got created_at = the sign-in time, so a result scored in between never went to
// the account (the "no old results" rule). Signing in must write no follow row at all.
describe('signing in makes no follow writes', () => {
  const fs = require('fs')
  const path = require('path')
  const app = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8')

  test('App.js calls no follow writer and touches no follow table', () => {
    for (const name of ['claimGuestFollows', 'mirrorGuestFollows', 'addTeamFollow', 'addMatchFollow']) {
      expect({ name, found: app.includes(name) }).toEqual({ name, found: false })
    }
    expect(app.match(/from\(\s*['"]ktff_(team|match)_follows['"]\s*\)/g)).toBeNull()
  })

  test('the sign-in re-registration only reads the follow tables, even with an old guest key on the phone', async () => {
    const ops = []
    const client = {
      from: table => {
        const q = {}
        for (const m of ['select', 'eq', 'limit', 'maybeSingle', 'insert', 'upsert', 'update', 'delete']) {
          q[m] = () => { ops.push({ table, m }); return q }
        }
        q.then = res => res({ data: table === 'ktff_follow_settings' ? null : [{ team_id: 5 }], error: null })
        return q
      },
    }
    const d = {
      Notifications: {
        getPermissionsAsync: async () => ({ status: 'granted' }),
        getExpoPushTokenAsync: async () => ({ data: 'ExponentPushToken[acct]' }),
        setNotificationChannelAsync: async () => {}, AndroidImportance: { MAX: 5 },
      },
      Platform: { OS: 'android' }, projectId: 'p', save: jest.fn(async () => true),
    }
    expect(await registerFollowTokenForAccount(client, USER, 'Turkish', d)).toBe(true)
    const writes = ops.filter(o => ['insert', 'upsert', 'update', 'delete'].includes(o.m))
    expect(writes).toEqual([])
    expect(ops.some(o => o.m === 'select')).toBe(true)
  })
})

// Security should-fix, 2026-12-13: on a cold start the session can arrive before App has read @trnc_lang, while its language ref
// still holds 'English'. The language must be resolved when the token is saved, not when the sign-in effect fires.
describe('the sign-in re-registration saves the language read at save time', () => {
  const fs = require('fs')
  const path = require('path')
  const app = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8')
  function client() {
    return {
      from: table => {
        const q = { select: () => q, eq: () => q, limit: () => q, maybeSingle: () => q }
        q.then = res => res({ data: table === 'ktff_follow_settings' ? null : [{ team_id: 5 }], error: null })
        return q
      },
    }
  }
  function deps() {
    return {
      Notifications: {
        getPermissionsAsync: async () => ({ status: 'granted' }),
        getExpoPushTokenAsync: async () => ({ data: 'ExponentPushToken[acct]' }),
        setNotificationChannelAsync: async () => {}, AndroidImportance: { MAX: 5 },
      },
      Platform: { OS: 'android' }, projectId: 'p', save: jest.fn(async () => true),
    }
  }

  test('a Turkish account on a cold start gets its token saved with Turkish, not English', async () => {
    let stored = null
    const getLang = jest.fn(async () => stored || 'English')
    const d = deps()
    d.Notifications.getExpoPushTokenAsync = async () => { stored = 'Turkish'; return { data: 'ExponentPushToken[acct]' } }
    expect(await registerFollowTokenForAccount(client(), USER, getLang, d)).toBe(true)
    expect(d.save).toHaveBeenCalledWith('ExponentPushToken[acct]', USER, 'Turkish')
  })
  test('no saved language falls back to English', async () => {
    const d = deps()
    expect(await registerFollowTokenForAccount(client(), USER, async () => null, d)).toBe(true)
    expect(d.save).toHaveBeenCalledWith('ExponentPushToken[acct]', USER, 'English')
  })
  test('App passes a resolver that reads @trnc_lang, not the language ref as it is when the effect fires', () => {
    const end = app.indexOf('registerFollowTokenForAccount(supabase') + 300
    const call = app.slice(app.lastIndexOf('useEffect(', app.indexOf('registerFollowTokenForAccount(supabase')), end)
    expect(call).not.toMatch(/session\.user\.id,\s*deviceLangRef\.current/)
    expect(call).toMatch(/getItem\('@trnc_lang'\)/)
    expect(call).toMatch(/registerFollowTokenForAccount\(supabase, session\.user\.id, savedLang,/)
  })
})
