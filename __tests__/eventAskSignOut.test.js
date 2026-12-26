// The event-reminder address in utils/signOut.js: save, forget at sign-out, the retry that survives a failed sign-out, and the
// general phone that removes a stale event row. forget_event_push is anon-callable, so the retry needs no session.
const T = 'ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]'
const T2 = 'ExponentPushToken[bbbbbbbbbbbbbbbbbbbbbb]'

let store, ops, state
let flagOn = false
function load(flag = false) {
  jest.resetModules()
  flagOn = flag
  jest.doMock('../constants/redesign', () => ({ EVENT_REMINDER_ASK: flagOn }))
  store = {}
  ops = []
  state = { session: { user: { id: 'u1', is_anonymous: false } }, role: 'customer', forgetFails: false, forgetThrows: false, saveFails: false, signOutError: null, deleteThrows: false }
  jest.doMock('@react-native-async-storage/async-storage', () => ({
    __esModule: true,
    default: {
      setItem: jest.fn(async (k, v) => { store[k] = v }),
      getItem: jest.fn(async k => (k in store ? store[k] : null)),
      removeItem: jest.fn(async k => { delete store[k] }),
      multiGet: jest.fn(async ks => ks.map(k => [k, k in store ? store[k] : null])),
    },
  }))
  jest.doMock('../lib/supabase', () => ({
    isGuest: s => s?.user?.is_anonymous === true,
    supabase: {
      auth: {
        getSession: jest.fn(async () => ({ data: { session: state.session } })),
        signOut: jest.fn(async () => { ops.push('auth.signOut'); if (!state.signOutError) state.session = null; return { error: state.signOutError } }),
      },
      rpc: jest.fn(async (name, args) => {
        ops.push(`rpc:${name}:${args?.p_token ?? ''}`)
        if (name === 'forget_event_push') { if (state.forgetThrows) throw new Error('offline'); return { error: state.forgetFails ? { code: 'NET' } : null } }
        if (name === 'save_event_push') return { error: state.saveFails ? { code: 'NET' } : null }
        return { error: null }
      }),
      from: jest.fn(table => {
        const q = { table, kind: 'select', eq: {} }
        const run = () => {
          if (q.kind === 'select') return { data: table === 'profiles' ? { role: state.role } : null, error: null }
          if (table === 'event_push_tokens' && q.kind === 'delete' && state.deleteThrows) throw new Error('42P01')
          ops.push(`${q.kind}:${table}:${Object.entries(q.eq).map(([k, v]) => `${k}=${v}`).join(',')}`)
          return { data: null, error: null }
        }
        const c = {
          select: () => c, not: () => c,
          update: () => { q.kind = 'update'; return c }, upsert: () => { q.kind = 'upsert'; return c }, delete: () => { q.kind = 'delete'; return c },
          eq: (k, v) => { q.eq[k] = v; return c },
          maybeSingle: async () => run(),
          then: (res, rej) => { try { return Promise.resolve(run()).then(res, rej) } catch (e) { return Promise.reject(e).then(res, rej) } },
        }
        return c
      }),
    },
  }))
  return require('../utils/signOut')
}
const KEYS = { token: 'ada_registered_event_push_token', forget: 'ada_event_push_forget', on: '@ada_event_push_on' }
const owned = (t, u = 'u1') => JSON.stringify({ t, u })
const rpcs = name => ops.filter(o => o.startsWith('rpc:' + name))

describe('saveEventPushToken', () => {
  test('calls save_event_push with the token and the language, remembers the token, never touches profiles', async () => {
    const m = load()
    expect(await m.saveEventPushToken(T, 'u1', 'Turkish')).toBe(true)
    expect(ops).toEqual([`rpc:save_event_push:${T}`])
    expect(store[KEYS.token]).toBe(owned(T))   // bound to the account that saved it
  })
  test('a guest, another user, no session: refused, nothing written or remembered', async () => {
    let m = load(); state.session = { user: { id: 'u1', is_anonymous: true } }
    expect(await m.saveEventPushToken(T, 'u1', 'Turkish')).toBe(false)
    m = load(); expect(await m.saveEventPushToken(T, 'someone-else', 'Turkish')).toBe(false)
    m = load(); state.session = null; expect(await m.saveEventPushToken(T, 'u1', 'Turkish')).toBe(false)
    expect(ops).toEqual([]); expect(store[KEYS.token]).toBeUndefined()
  })
  test('a failing server (offline, migration not applied) = false, the token stays remembered for the sign-out forget', async () => {
    const m = load(); state.saveFails = true
    expect(await m.saveEventPushToken(T, 'u1', 'Turkish')).toBe(false)
    expect(store[KEYS.token]).toBe(owned(T))
  })
  test('a new save of the token a failed sign-out still had to forget drops that retry', async () => {
    const m = load(); store[KEYS.forget] = T
    await m.saveEventPushToken(T, 'u1', 'Turkish')
    expect(store[KEYS.forget]).toBeUndefined()
  })
  test('a save of a different token leaves the retry for the old one', async () => {
    const m = load(); store[KEYS.forget] = T
    await m.saveEventPushToken(T2, 'u1', 'Turkish')
    expect(store[KEYS.forget]).toBe(T)
  })
})

describe('sign-out', () => {
  test('forget_event_push for THIS phone\'s token goes out BEFORE the session ends; keys cleared', async () => {
    const m = load(); await m.saveEventPushToken(T, 'u1', 'Turkish'); store[KEYS.on] = 'true'; ops.length = 0
    await m.signOutThisDevice()
    expect(ops.indexOf(`rpc:forget_event_push:${T}`)).toBeGreaterThanOrEqual(0)
    expect(ops.indexOf(`rpc:forget_event_push:${T}`)).toBeLessThan(ops.indexOf('auth.signOut'))
    expect(store[KEYS.token]).toBeUndefined(); expect(store[KEYS.on]).toBeUndefined(); expect(store[KEYS.forget]).toBeUndefined()
  })
  test('a token that survived an app restart (storage only) is forgotten too', async () => {
    const m = load(); store[KEYS.token] = T
    await m.signOutThisDevice()
    expect(rpcs('forget_event_push')).toEqual([`rpc:forget_event_push:${T}`])
  })
  test('NO stored event token: nothing is sent (flag off, or never said yes)', async () => {
    const m = load()
    await m.signOutThisDevice()
    expect(rpcs('forget_event_push')).toEqual([])
    expect(store[KEYS.forget]).toBeUndefined()
  })
  test('forget fails (offline): the retry marker is kept after the sign-out and the local keys are gone', async () => {
    const m = load(); await m.saveEventPushToken(T, 'u1', 'Turkish'); state.forgetFails = true
    await m.signOutThisDevice()
    expect(store[KEYS.forget]).toBe(T)
    expect(store[KEYS.token]).toBeUndefined()
    expect(state.session).toBeNull()
  })
  test('forget throws (no network at all): same', async () => {
    const m = load(); await m.saveEventPushToken(T, 'u1', 'Turkish'); state.forgetThrows = true
    await m.signOutThisDevice()
    expect(store[KEYS.forget]).toBe(T)
  })
  test('the sign-out itself fails and the person stays signed in: no stale retry that would delete their wanted address', async () => {
    const m = load(); await m.saveEventPushToken(T, 'u1', 'Turkish'); state.forgetFails = true; state.signOutError = { message: 'offline' }
    await m.signOutThisDevice()
    expect(store[KEYS.forget]).toBeUndefined()
    expect(store[KEYS.token]).toBe(owned(T))   // still theirs
  })
  test('global sign-out removes the account\'s own event row; account deletion (clearToken false) sends nothing, local keys go', async () => {
    let m = load(); store[KEYS.token] = T; store[KEYS.on] = 'true'
    await m.signOutEverywhere({ clearToken: true })
    expect(ops).toContain('delete:event_push_tokens:user_id=u1')
    m = load(); store[KEYS.token] = T; store[KEYS.on] = 'true'
    await m.signOutEverywhere({ clearToken: false })
    expect(ops.filter(o => o.includes('event_push'))).toEqual([])
    expect(store[KEYS.token]).toBeUndefined(); expect(store[KEYS.on]).toBeUndefined()
  })
  test('a guest sign-out never touches the event address', async () => {
    const m = load(); state.session = { user: { id: 'g1', is_anonymous: true } }; store[KEYS.token] = T
    await m.signOutThisDevice()
    expect(rpcs('forget_event_push')).toEqual([])
  })
})

describe('the forget retry: a phone that changed hands', () => {
  async function offlineSignOut(m) {
    await m.saveEventPushToken(T, 'u1', 'Turkish'); state.forgetFails = true
    await m.signOutThisDevice()
    state.forgetFails = false; ops.length = 0
  }
  test('next launch, signed out: forget goes out and the marker goes', async () => {
    const m = load(); await offlineSignOut(m)
    await m.retryEventForget()
    expect(ops).toEqual([`rpc:forget_event_push:${T}`])
    expect(store[KEYS.forget]).toBeUndefined()
  })
  test('the retry is kept until it succeeds, however often it fails', async () => {
    const m = load(); await offlineSignOut(m); state.forgetFails = true
    await m.retryEventForget(); await m.retryEventForget()
    expect(store[KEYS.forget]).toBe(T)
    state.forgetFails = false
    await m.retryEventForget()
    expect(store[KEYS.forget]).toBeUndefined()
  })
  test('a throw is kept too', async () => {
    const m = load(); await offlineSignOut(m); state.forgetThrows = true
    await m.retryEventForget()
    expect(store[KEYS.forget]).toBe(T)
  })
  test('another account signs in and registers a general address: the forget runs BEFORE that write', async () => {
    const m = load(); await offlineSignOut(m)
    state.session = { user: { id: 'u2', is_anonymous: false } }
    await m.savePushToken(T, 'u2')
    expect(ops).toEqual([`rpc:forget_event_push:${T}`, 'update:profiles:id=u2'])
  })
  test('a guest registers its address: the forget runs BEFORE set_guest_push', async () => {
    const m = load(); await offlineSignOut(m)
    state.session = { user: { id: 'g2', is_anonymous: true } }
    await m.saveGuestPushToken(T, 'g2', 'English')
    expect(ops).toEqual([`rpc:forget_event_push:${T}`, `rpc:set_guest_push:${T}`])
  })
  test('a forget that cannot go through does not hold the general write back for good (boxed)', async () => {
    const m = load(); await offlineSignOut(m); state.forgetFails = true
    state.session = { user: { id: 'u2', is_anonymous: false } }
    await m.savePushToken(T, 'u2')
    expect(ops).toContain('update:profiles:id=u2')
    expect(store[KEYS.forget]).toBe(T)
  })
  test('nothing stored = no call at all (flag off parity)', async () => {
    const m = load()
    await m.retryEventForget()
    await m.savePushToken(T, 'u1')
    expect(rpcs('forget_event_push')).toEqual([])
  })
  test('the same token saved again by the next account: the retry is dropped and cannot delete the new row', async () => {
    const m = load(); await offlineSignOut(m)
    state.session = { user: { id: 'u2', is_anonymous: false } }
    await m.saveEventPushToken(T, 'u2', 'Turkish')
    ops.length = 0
    await m.retryEventForget()
    expect(ops).toEqual([])
  })
})

describe('two phones, one account: a general phone removes the stale event row', () => {
  test('signed-in customer, not event-only, nothing pending: the account\'s own row is deleted', async () => {
    const m = load()
    await m.dropEventRowFromGeneralPhone('u1')
    expect(ops).toContain('delete:event_push_tokens:user_id=u1')
  })
  test('once per launch; a new launch (after a sign-out) may again', async () => {
    const m = load()
    await m.dropEventRowFromGeneralPhone('u1'); await m.dropEventRowFromGeneralPhone('u1')
    expect(ops.filter(o => o.startsWith('delete:event_push_tokens'))).toHaveLength(1)
    await m.signOutThisDevice(); state.session = { user: { id: 'u1', is_anonymous: false } }; ops.length = 0
    await m.dropEventRowFromGeneralPhone('u1')
    expect(ops.filter(o => o.startsWith('delete:event_push_tokens'))).toHaveLength(1)
  })
  test('never from an event-only phone', async () => {
    const m = load(); store[KEYS.on] = 'u1'
    await m.dropEventRowFromGeneralPhone('u1')
    expect(ops).toEqual([])
  })
  test('never while this phone\'s own save is pending', async () => {
    const m = load()
    const saving = m.saveEventPushToken(T, 'u1', 'Turkish')
    await m.dropEventRowFromGeneralPhone('u1')
    await saving
    expect(ops.filter(o => o.startsWith('delete:event_push_tokens'))).toEqual([])
  })
  test('a stored yes that belongs to ANOTHER account does not make this account event-only', async () => {
    const m = load(); store[KEYS.on] = 'u9'
    await m.dropEventRowFromGeneralPhone('u1')
    expect(ops).toContain('delete:event_push_tokens:user_id=u1')
  })
  test('guest, another user, provider role: no', async () => {
    let m = load(); state.session = { user: { id: 'g', is_anonymous: true } }
    await m.dropEventRowFromGeneralPhone('g')
    m = load(); await m.dropEventRowFromGeneralPhone('other')
    m = load(); state.role = 'provider'; await m.dropEventRowFromGeneralPhone('u1')
    expect(ops.filter(o => o.startsWith('delete:event_push_tokens'))).toEqual([])
  })
  test('silent when the table is missing (the call throws)', async () => {
    const m = load(); state.deleteThrows = true
    await expect(m.dropEventRowFromGeneralPhone('u1')).resolves.toBeUndefined()
  })
  test('launch order: the general phone first, then the event-only phone saves again, so the LAST phone opened gets the reminders', async () => {
    const general = load()
    await general.dropEventRowFromGeneralPhone('u1')
    expect(ops).toContain('delete:event_push_tokens:user_id=u1')
    ops.length = 0
    const eventOnly = load(); store[KEYS.on] = 'u1'
    await eventOnly.dropEventRowFromGeneralPhone('u1')
    expect(ops).toEqual([])
    await eventOnly.saveEventPushToken(T2, 'u1', 'Turkish')
    expect(ops).toEqual([`rpc:save_event_push:${T2}`])
  })
})

describe('a session that ends or changes on its own (item: account B is never saved without being asked)', () => {
  test('signed out by the server (no session): the token is forgotten with the marker armed first, the yes and token dropped', async () => {
    const m = load(); await m.saveEventPushToken(T, 'u1', 'Turkish'); store[KEYS.on] = 'u1'; ops.length = 0
    await m.reconcileEventOwner(null, { signedOut: true })
    expect(ops).toEqual([`rpc:forget_event_push:${T}`])
    expect(store[KEYS.token]).toBeUndefined(); expect(store[KEYS.on]).toBeUndefined(); expect(store[KEYS.forget]).toBeUndefined()
  })
  test('offline at that moment: the marker is kept for the retry, the yes is still dropped', async () => {
    const m = load(); await m.saveEventPushToken(T, 'u1', 'Turkish'); store[KEYS.on] = 'u1'; state.forgetFails = true
    await m.reconcileEventOwner(null, { signedOut: true })
    expect(store[KEYS.forget]).toBe(T); expect(store[KEYS.on]).toBeUndefined(); expect(store[KEYS.token]).toBeUndefined()
  })
  test('another account replaced the session: forgotten and dropped, so B is not saved silently', async () => {
    const m = load(); await m.saveEventPushToken(T, 'u1', 'Turkish'); store[KEYS.on] = 'u1'; ops.length = 0
    await m.reconcileEventOwner('u2')
    expect(rpcs('forget_event_push')).toEqual([`rpc:forget_event_push:${T}`])
    expect(store[KEYS.on]).toBeUndefined()
  })
  test('the same account: nothing', async () => {
    const m = load(); await m.saveEventPushToken(T, 'u1', 'Turkish'); store[KEYS.on] = 'u1'; ops.length = 0
    await m.reconcileEventOwner('u1')
    expect(ops).toEqual([]); expect(store[KEYS.on]).toBe('u1')
  })
  test('no session WITHOUT a real SIGNED_OUT is "unknown" (offline launch, expired token): nothing is armed or wiped; the same user coming back keeps the yes', async () => {
    const m = load(); await m.saveEventPushToken(T, 'u1', 'Turkish'); store[KEYS.on] = 'u1'; ops.length = 0
    await m.reconcileEventOwner(null)
    expect(ops).toEqual([]); expect(store[KEYS.forget]).toBeUndefined(); expect(store[KEYS.on]).toBe('u1'); expect(store[KEYS.token]).toBe(owned(T))
    await m.reconcileEventOwner('u1')
    expect(ops).toEqual([]); expect(store[KEYS.on]).toBe('u1')
  })
  test('a guest session that replaces the stored one (Hemen başla, online) is a different user: cleaned', async () => {
    const m = load(); await m.saveEventPushToken(T, 'u1', 'Turkish'); store[KEYS.on] = 'u1'; ops.length = 0
    await m.reconcileEventOwner('guest-9')
    expect(rpcs('forget_event_push')).toEqual([`rpc:forget_event_push:${T}`]); expect(store[KEYS.on]).toBeUndefined()
  })
  test('pending markers are bound to their account: another account (or an unbound marker) never inherits them', async () => {
    for (const k of ['@ada_event_settings_pending', '@ada_event_ask_pending']) {
      let m = load(); store[k] = JSON.stringify({ before: null, uid: 'u1' })
      await m.reconcileEventOwner('u2')
      expect(store[k]).toBeUndefined()
      m = load(); store[k] = JSON.stringify({ before: null, uid: 'u1' })
      await m.reconcileEventOwner('u1')
      expect(store[k]).toBeDefined()
      m = load(); store[k] = JSON.stringify({ before: null })   // no owner recorded
      await m.reconcileEventOwner('u1')
      expect(store[k]).toBeUndefined()
    }
  })
  test('nothing stored: no call (flag off parity); during our own sign-out: no call', async () => {
    let m = load(); await m.reconcileEventOwner(null, { signedOut: true }); await m.reconcileEventOwner('u1'); expect(ops).toEqual([])
    m = load(); store[KEYS.token] = owned(T)
    const out = m.signOutThisDevice()
    await m.reconcileEventOwner(null, { signedOut: true })
    await out
    expect(rpcs('forget_event_push')).toHaveLength(1)   // only the sign-out's own
  })
  test('a token of unknown owner is not trusted', async () => {
    const m = load(); store[KEYS.token] = T
    await m.reconcileEventOwner('u1')
    expect(rpcs('forget_event_push')).toEqual([`rpc:forget_event_push:${T}`])
  })
})

describe('global / under-13 sign-out arms the forget too', () => {  test('this phone\'s token is forgotten with the marker, and the account\'s own row is deleted', async () => {
    const m = load(); store[KEYS.token] = owned(T)
    await m.signOutEverywhere({ clearToken: true })
    expect(rpcs('forget_event_push')).toEqual([`rpc:forget_event_push:${T}`])
    expect(ops).toContain('delete:event_push_tokens:user_id=u1')
  })
  test('a failed forget there leaves the retry marker', async () => {
    const m = load(); store[KEYS.token] = owned(T); state.forgetFails = true
    await m.signOutEverywhere({ clearToken: true })
    expect(store[KEYS.forget]).toBe(T)
  })
})

describe('QA 860: a forget that never settles', () => {
  const hang = m => {
    const sb = require('../lib/supabase').supabase
    sb.rpc.mockImplementation(async (name, args) => {
      ops.push(`rpc:${name}:${args?.p_token ?? ''}`)
      if (name === 'forget_event_push') return new Promise(() => {})
      return { error: null }
    })
    return sb
  }
  test('the launch retry hangs: a save of ANOTHER token still goes out, the retry marker stays', async () => {
    const m = load(); store[KEYS.forget] = T2; hang(m)
    m.retryEventForget()
    const winner = await Promise.race([m.saveEventPushToken(T, 'u1', 'Turkish').then(() => 'saved'), new Promise(r => setTimeout(() => r('STALLED'), 2500))])
    expect(winner).toBe('saved')
    expect(rpcs('save_event_push')).toEqual([`rpc:save_event_push:${T}`])
    expect(store[KEYS.forget]).toBe(T2)
  }, 8000)
  test('a late forget for a token must not delete a row saved after it: that token is not saved until the forget settles', async () => {
    const m = load(); store[KEYS.forget] = T; let finish
    const sb = require('../lib/supabase').supabase
    sb.rpc.mockImplementation(async (name, args) => {
      ops.push(`rpc:${name}:${args?.p_token ?? ''}`)
      if (name === 'forget_event_push') return new Promise(r => { finish = () => r({ error: null }) })
      return { error: null }
    })
    await m.retryEventForget()                                  // times out inside the serial step
    expect(store[KEYS.forget]).toBe(T)
    expect(await m.saveEventPushToken(T, 'u1', 'Turkish')).toBe(false)   // same token: skipped (the yes is kept by the caller, saved again at the next launch)
    expect(rpcs('save_event_push')).toEqual([])
    expect(store[KEYS.forget]).toBe(T)                          // the marker is not dropped by a save that did not happen
    finish(); await new Promise(r => setTimeout(r, 0))
    expect(await m.saveEventPushToken(T, 'u1', 'Turkish')).toBe(true)    // settled: safe again
  }, 8000)
  test('a sign-out forget that hangs does not block later saves either', async () => {
    const m = load(); await m.saveEventPushToken(T, 'u1', 'Turkish'); hang(m)
    await m.signOutThisDevice()
    expect(store[KEYS.forget]).toBe(T)
    state.session = { user: { id: 'u2', is_anonymous: false } }
    const winner = await Promise.race([m.saveEventPushToken(T2, 'u2', 'Turkish').then(() => 'saved'), new Promise(r => setTimeout(() => r('STALLED'), 2500))])
    expect(winner).toBe('saved')
  }, 12000)
})

describe('flag off, nothing stored: today\'s app', () => {
  test('a global sign-out sends no DELETE to event_push_tokens', async () => {
    const m = load()
    await m.signOutEverywhere({ clearToken: true })
    expect(ops.filter(o => o.includes('event_push_tokens'))).toEqual([])
    expect(rpcs('forget_event_push')).toEqual([])
  })
  test('a stored yes with no token still deletes the account\'s own row (a global sign-out must reach every phone)', async () => {
    const m = load(); store[KEYS.on] = 'u1'
    await m.signOutEverywhere({ clearToken: true })
    expect(ops).toContain('delete:event_push_tokens:user_id=u1')
  })
})

describe('a hung forget does not stop a global sign-out from reaching the other phones', () => {
  test('forget never answers: the account row is still deleted before the session ends, and the forget is kept for the retry', async () => {
    const m = load(); store[KEYS.token] = owned(T)
    require('../lib/supabase').supabase.rpc.mockImplementation(async name => { ops.push(`rpc:${name}`); return name === 'forget_event_push' ? new Promise(() => {}) : { error: null } })
    await m.signOutEverywhere({ clearToken: true })
    expect(ops).toContain('delete:event_push_tokens:user_id=u1')
    expect(ops.indexOf('delete:event_push_tokens:user_id=u1')).toBeLessThan(ops.indexOf('auth.signOut'))
    expect(store[KEYS.forget]).toBe(T)
  }, 15000)
})

describe('a general phone removes the stale event row right after it registers (flag on), and not with the flag off', () => {
  test('flag on: savePushToken writes the profile, then deletes the account\'s own event row', async () => {
    const m = load(true)
    await m.savePushToken(T, 'u1')
    expect(ops).toEqual(['update:profiles:id=u1', 'delete:event_push_tokens:user_id=u1'])
  })
  test('flag off: exactly today\'s single write', async () => {
    const m = load(false)
    await m.savePushToken(T, 'u1')
    expect(ops).toEqual(['update:profiles:id=u1'])
  })
  test('flag on, but this phone is event-only: no delete', async () => {
    const m = load(true); store[KEYS.on] = 'u1'
    await m.savePushToken(T, 'u1')
    expect(ops).toEqual(['update:profiles:id=u1'])
  })
})
