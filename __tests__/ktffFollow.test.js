// Canlı Skor follow, the pure half (utils/ktffFollow.js): error mapping, the guest mirror and the sign-in copy.
// The client and the storage are fakes; what is asserted is what each request carries, not a server.
const {
  GUEST_KEY, followErrorKind, mirrorGuestFollows, claimGuestFollows, addTeamFollow, addMatchFollow, saveFollowPush,
} = require('../utils/ktffFollow')

const USER = 'u-own'
function fakeStorage(initial) {
  const m = new Map(initial == null ? [] : [[GUEST_KEY, typeof initial === 'string' ? initial : JSON.stringify(initial)]])
  return { m, getItem: async k => (m.has(k) ? m.get(k) : null), setItem: async (k, v) => { m.set(k, v) }, removeItem: async k => { m.delete(k) } }
}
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
const guestSet = { teams: [{ team_id: 5, league_id: 1 }, { team_id: 9, league_id: 2 }], matches: [100, 101], pushOff: false }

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

describe('mirrorGuestFollows', () => {
  test('writes the set while the session is a guest', async () => {
    const st = fakeStorage()
    await mirrorGuestFollows(st, true, { teams: [{ team_id: 5, league_id: 1, team_name: 'x' }], matches: [100], pushOff: true })
    expect(JSON.parse(st.m.get(GUEST_KEY))).toEqual({ teams: [{ team_id: 5, league_id: 1 }], matches: [100], pushOff: true })
  })
  test('never writes for a signed-in account (or an unknown session)', async () => {
    for (const guest of [false, undefined, null]) {
      const st = fakeStorage()
      await mirrorGuestFollows(st, guest, { teams: [{ team_id: 5, league_id: 1 }], matches: [1], pushOff: false })
      expect(st.m.size).toBe(0)
    }
  })
  test('an empty set removes the key', async () => {
    const st = fakeStorage(guestSet)
    await mirrorGuestFollows(st, true, { teams: [], matches: [], pushOff: false })
    expect(st.m.has(GUEST_KEY)).toBe(false)
  })
  test('the key name is the versioned one', () => { expect(GUEST_KEY).toBe('ada.ktffGuestFollows.v1') })
})

describe('claimGuestFollows', () => {
  test('re-adds each row with the account id, ignore-duplicates, one row per request, then removes the key', async () => {
    const st = fakeStorage(guestSet), c = fakeClient()
    const r = await claimGuestFollows(c, st, USER)
    expect(r).toEqual({ done: true, added: 4 })
    expect(c.calls).toHaveLength(4)
    for (const call of c.calls) {
      expect(call.row.user_id).toBe(USER)
      expect(call.opts.ignoreDuplicates).toBe(true)
      expect(Object.keys(call.row).filter(k => k !== 'user_id')).toHaveLength(call.table === 'ktff_team_follows' ? 2 : 1)
    }
    expect(st.m.has(GUEST_KEY)).toBe(false)
  })
  test('a refused row (KF001-KF006) is skipped and the rest still land; the key is removed', async () => {
    for (const code of ['KF001', 'KF002', 'KF003', 'KF004', 'KF005', 'KF006']) {
      const st = fakeStorage(guestSet)
      const c = fakeClient((table, row) => (row.match_id === 100 || row.team_id === 5 ? { code } : undefined))
      const r = await claimGuestFollows(c, st, USER)
      expect(c.calls).toHaveLength(4)
      expect(r).toEqual({ done: true, added: 2 })
      expect(st.m.has(GUEST_KEY)).toBe(false)
    }
  })
  test('a network or unknown error keeps the key for the next session, and the others are still tried', async () => {
    const st = fakeStorage(guestSet)
    const c = fakeClient((table, row) => { if (row.match_id === 101) throw new Error('Network request failed') })
    const r = await claimGuestFollows(c, st, USER)
    expect(r.done).toBe(false)
    expect(c.calls).toHaveLength(4)
    expect(st.m.has(GUEST_KEY)).toBe(true)
    const st2 = fakeStorage(guestSet)
    await claimGuestFollows(fakeClient(() => ({ code: '42501' })), st2, USER)
    expect(st2.m.has(GUEST_KEY)).toBe(true)
  })
  test('pushOff is carried with ignore-duplicates, so an account\'s own choice is never overwritten', async () => {
    const st = fakeStorage({ ...guestSet, pushOff: true }), c = fakeClient()
    await claimGuestFollows(c, st, USER)
    const s = c.calls.filter(x => x.table === 'ktff_follow_settings')
    expect(s).toHaveLength(1)
    expect(s[0].row).toEqual({ user_id: USER, push_on: false })
    expect(s[0].opts).toEqual({ onConflict: 'user_id', ignoreDuplicates: true })
  })
  test('pushOff false writes no settings row at all', async () => {
    const c = fakeClient()
    await claimGuestFollows(c, fakeStorage(guestSet), USER)
    expect(c.calls.some(x => x.table === 'ktff_follow_settings')).toBe(false)
  })
  test('nothing stored, no user, or garbage: no request and no crash', async () => {
    const c = fakeClient()
    expect((await claimGuestFollows(c, fakeStorage(), USER)).done).toBe(false)
    expect((await claimGuestFollows(c, fakeStorage(guestSet), null)).done).toBe(false)
    expect((await claimGuestFollows(c, fakeStorage('{not json'), USER)).done).toBe(false)
    expect((await claimGuestFollows(c, fakeStorage({ teams: 'x', matches: [0, -1, 'a', 1.5] }), USER)).added).toBe(0)
    expect(c.calls).toHaveLength(0)
  })
  test('caps what it replays at 10 teams and 30 matches', async () => {
    const teams = Array.from({ length: 14 }, (_, i) => ({ team_id: i + 1, league_id: 1 }))
    const matches = Array.from({ length: 40 }, (_, i) => i + 1)
    const c = fakeClient()
    await claimGuestFollows(c, fakeStorage({ teams, matches, pushOff: false }), USER)
    expect(c.calls).toHaveLength(40)
  })
})
