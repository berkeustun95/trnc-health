// Canlı Skor's notification question turns on match notifications only (Berke, 2026-12-15, option A): not the duty alert, the
// Friday note or any other push, now or at a later launch. utils/matchPushPrompt.js holds the steps, App.js the wiring.
const mockState = { session: { user: { id: 'u1', is_anonymous: false } }, role: 'customer', profileToken: null, writes: [], fail: null }
const mockStore = {}
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    setItem: jest.fn(async (k, v) => { mockStore[k] = v }),
    getItem: jest.fn(async k => (k in mockStore ? mockStore[k] : null)),
    removeItem: jest.fn(async k => { delete mockStore[k] }),
  },
}))
jest.mock('../lib/supabase', () => ({
  isGuest: s => s?.user?.is_anonymous === true,
  supabase: {
    auth: { getSession: jest.fn(async () => ({ data: { session: mockState.session } })), signOut: jest.fn(async () => ({ error: null })) },
    rpc: jest.fn(async () => ({ error: null })),
    from: jest.fn(table => {
      const q = { eq: {}, patch: null }
      const run = () => {
        if (mockState.fail === (q.patch ? 'write' : 'read')) return { data: null, error: { code: 'NET' } }
        if (!q.patch) return { data: table === 'profiles' ? { role: mockState.role } : null, error: null }
        mockState.writes.push({ table, patch: q.patch, eq: q.eq })
        if (table === 'profiles' && q.eq.id === 'u1' && q.eq.push_token === mockState.profileToken) mockState.profileToken = q.patch.push_token
        return { data: null, error: null }
      }
      const c = {
        select: () => c, not: () => c,
        update: p => { q.patch = p; return c },
        upsert: p => { q.patch = p; return c },
        eq: (k, v) => { q.eq[k] = v; return c },
        maybeSingle: async () => run(),
        then: (res, rej) => Promise.resolve(run()).then(res, rej),
      }
      return c
    }),
  },
}))

const fs = require('fs')
const path = require('path')
const AsyncStorage = require('@react-native-async-storage/async-storage').default
const H = require('../utils/signOut')
const { askMatchPushOnly, offerHold, clearOldAddress } = require('../utils/matchPushPrompt')
const { KEY_DUTY_OFFER, OFFER_GRANTED, OFFER_DENIED, OFFER_LATER, launchMayRegisterPush } = require('../utils/onboardingState')
const T = 'ExponentPushToken[this-phone]'

const setup = ({ before = 'undetermined', answer = 'granted', offer = null, cleared = true } = {}) => {
  const log = []
  const ref = { current: offer }
  if (offer) mockStore[KEY_DUTY_OFFER] = offer
  const hold = offerHold(AsyncStorage, { get: () => ref.current, set: v => { ref.current = v } })
  const deps = {
    getStatus: async () => before,
    clearOld: jest.fn(async () => { log.push('clear'); return cleared }),
    hold: async () => { log.push('hold'); return hold() },
    request: jest.fn(async () => { log.push(`ask:${ref.current}:${mockStore[KEY_DUTY_OFFER]}`); return { status: answer } }),
    register: jest.fn(async () => { log.push('register') }),
  }
  return { deps, ref, log }
}

beforeEach(() => {
  Object.keys(mockStore).forEach(k => delete mockStore[k])
  Object.assign(mockState, { session: { user: { id: 'u1', is_anonymous: false } }, role: 'customer', profileToken: null, writes: [], fail: null })
  AsyncStorage.setItem.mockClear()
})

describe('the question', () => {
  test.each([null, OFFER_DENIED, OFFER_GRANTED, OFFER_LATER])('yes, earlier duty answer %s: match registration runs and no launch registers the rest', async offer => {
    const { deps, ref, log } = setup({ offer })
    expect(await askMatchPushOnly(deps)).toBe(true)
    expect(deps.register).toHaveBeenCalledTimes(1)
    expect(launchMayRegisterPush(ref.current)).toBe(false)
    expect(launchMayRegisterPush(mockStore[KEY_DUTY_OFFER])).toBe(false)
    expect(log).toEqual(['hold', 'clear', `ask:${OFFER_LATER}:${OFFER_LATER}`, 'register'])   // both BEFORE the phone asks: a kill in between stays match-only
  })

  test.each([null, OFFER_DENIED, OFFER_GRANTED, OFFER_LATER])('no, earlier duty answer %s: everything is put back', async offer => {
    const { deps, ref } = setup({ answer: 'denied', offer })
    expect(await askMatchPushOnly(deps)).toBe(false)
    expect(deps.register).not.toHaveBeenCalled()
    expect(ref.current).toBe(offer)
    expect(mockStore[KEY_DUTY_OFFER] ?? null).toBe(offer)
  })

  test('notifications already on: nothing is asked, held or written', async () => {
    const { deps, ref, log } = setup({ before: 'granted', offer: OFFER_GRANTED })
    expect(await askMatchPushOnly(deps)).toBe(false)
    expect(log).toEqual([])
    expect(ref.current).toBe(OFFER_GRANTED)
    expect(AsyncStorage.setItem).not.toHaveBeenCalled()
  })

  test('the old address cannot be taken off the profile: the phone is not asked, and the screen is told (null)', async () => {
    const { deps, ref } = setup({ offer: OFFER_GRANTED, cleared: false })
    expect(await askMatchPushOnly(deps)).toBeNull()
    expect(deps.request).not.toHaveBeenCalled()
    expect(ref.current).toBe(OFFER_GRANTED)
    expect(mockStore[KEY_DUTY_OFFER]).toBe(OFFER_GRANTED)
  })

  test('the answer cannot be stored: the phone is not asked', async () => {
    const { deps, ref } = setup()
    AsyncStorage.setItem.mockRejectedValueOnce(new Error('disk'))
    expect(await askMatchPushOnly(deps)).toBeNull()
    expect(deps.request).not.toHaveBeenCalled()
    expect(ref.current).toBeNull()
  })

  test('a second ask while one is open does nothing, and a no still puts the old answer back', async () => {
    const { deps, ref } = setup({ answer: 'denied' })
    const both = await Promise.all([askMatchPushOnly(deps), askMatchPushOnly(deps)])
    expect(both).toEqual([false, false])
    expect(deps.request).toHaveBeenCalledTimes(1)
    expect(ref.current).toBeNull()
    expect(KEY_DUTY_OFFER in mockStore).toBe(false)
  })

  test('the saving after a yes never answers: the ask still ends, and the next one is not blocked', async () => {
    const { deps } = setup()
    deps.register = jest.fn(() => new Promise(() => {}))
    expect(await askMatchPushOnly({ ...deps, waitMs: 20 })).toBe(true)
    const next = setup()
    expect(await askMatchPushOnly(next.deps)).toBe(true)
  })

  test('the ask throws: put back', async () => {
    const { deps, ref } = setup({ offer: OFFER_DENIED })
    deps.request.mockRejectedValueOnce(new Error('native'))
    expect(await askMatchPushOnly(deps)).toBe(false)
    expect(ref.current).toBe(OFFER_DENIED)
  })
})

describe('an address this phone saved earlier for the other notifications', () => {
  test('same phone (notifications were switched off in Settings): it is cleared, so the yes does not bring duty alerts back', async () => {
    mockState.profileToken = T
    expect(await H.keepMatchPushOnly(T, 'u1')).toBe(true)
    expect(mockState.writes).toEqual([{ table: 'profiles', patch: { push_token: null }, eq: { id: 'u1', push_token: T } }])
    expect(mockState.profileToken).toBeNull()
  })
  test('another phone on the same account keeps its notifications', async () => {
    mockState.profileToken = 'ExponentPushToken[other-phone]'
    expect(await H.keepMatchPushOnly(T, 'u1')).toBe(true)
    expect(mockState.profileToken).toBe('ExponentPushToken[other-phone]')
  })
  test.each(['provider', 'estate_agent', 'organizer', 'home_service_provider', 'insurance_provider'])('%s: nothing is written', async role => {
    mockState.role = role; mockState.profileToken = T
    expect(await H.keepMatchPushOnly(T, 'u1')).toBe(true)
    expect(mockState.writes).toEqual([])
  })
  test.each(['read', 'write'])('a failed %s answers false, so nobody is asked on a half-done clear', async fail => {
    mockState.profileToken = T; mockState.fail = fail
    expect(await H.keepMatchPushOnly(T, 'u1')).toBe(false)
  })
  test('this phone never saved an address: nothing to clear, nothing is written', async () => {
    expect(await H.keepMatchPushOnly(null, 'u1')).toBe(true)
    expect(mockState.writes).toEqual([])
  })
  test('another user or no session: nothing is written', async () => {
    await H.keepMatchPushOnly(T, 'someone-else')
    mockState.session = null
    await H.keepMatchPushOnly(T, 'u1')
    expect(mockState.writes).toEqual([])
  })
})

describe('clearOldAddress: what comes off the profile before the phone asks', () => {
  const go = (over = {}) => {
    const d = { readProfile: jest.fn(async () => T), remembered: jest.fn(async () => T), real: jest.fn(async () => T), clear: jest.fn(async () => true), waitMs: 20, ...over }
    return { d, run: () => clearOldAddress(d) }
  }
  test('no address on the profile: ready, nothing else happens', async () => {
    const { d, run } = go({ readProfile: async () => null })
    expect(await run()).toBe(true)
    expect(d.real).not.toHaveBeenCalled(); expect(d.clear).not.toHaveBeenCalled()
  })
  test('the remembered address: cleared without asking Expo', async () => {
    const { d, run } = go()
    expect(await run()).toBe(true)
    expect(d.clear).toHaveBeenCalledWith(T); expect(d.real).not.toHaveBeenCalled()
  })
  test('not remembered, but it IS this phone (saved before addresses were remembered, or a reinstall): cleared', async () => {
    const { d, run } = go({ remembered: async () => null })
    expect(await run()).toBe(true)
    expect(d.clear).toHaveBeenCalledWith(T)
  })
  test('another phone: left alone', async () => {
    const { d, run } = go({ remembered: async () => null, real: async () => 'ExponentPushToken[mine]' })
    expect(await run()).toBe(true)
    expect(d.clear).not.toHaveBeenCalled()
  })
  test.each([
    ['the profile read fails', { readProfile: async () => { throw new Error('net') } }],
    ['the phone address cannot be read', { remembered: async () => null, real: async () => { throw new Error('net') } }],
    ['the phone address never arrives', { remembered: async () => null, real: () => new Promise(() => {}) }],
    ['the phone address is empty', { remembered: async () => null, real: async () => null }],
    ['the clear fails', { clear: async () => false }],
    ['the profile read never answers', { readProfile: () => new Promise(() => {}) }],
    ['the remembered address never answers', { remembered: () => new Promise(() => {}) }],
    ['the clear never answers', { clear: () => new Promise(() => {}) }],
  ])('%s: not ready, so nobody is asked', async (_, over) => {
    expect(await go(over).run()).toBe(false)
  })
  test('an answer after the limit clears nothing: the phone was not asked', async () => {
    let answer
    const { d, run } = go({ readProfile: () => new Promise(r => { answer = r }) })
    expect(await run()).toBe(false)
    answer(T)
    await new Promise(r => setTimeout(r, 5))
    expect(d.clear).not.toHaveBeenCalled()
  })
})

describe('App.js wiring', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8')
  const cut = (a, b) => { const i = app.indexOf(a), j = app.indexOf(b, i); if (i < 0 || j < 0) throw new Error(`anchor: ${a}`); return app.slice(i, j) }
  test('the follow question never goes through the general registration', () => {
    const fn = cut('async function askPushAfterFollow()', '  // Canlı Skor, notifications allowed but no push token')
    expect(fn).toContain('askMatchPushOnly(')
    expect(fn).toContain("requestWithPrimer('notifications', { variant: 'ktffFollow' })")
    expect(fn).toContain('keepMatchPushOnly(')
    expect(fn).toMatch(/clearOld: [\s\S]*clearOldAddress\(\{[\s\S]*remembered: registeredPushToken[\s\S]*keepMatchPushOnly\(token/)
    expect(fn).toMatch(/hold: async[\s\S]*matchOnlyAtRetry\.current = pushRetryRef\.current[\s\S]*clearOld:/)
    expect(fn).not.toMatch(/setPushRetry|savePushToken\(|OFFER_GRANTED/)
  })
  test('while it is held the general effect does not register, and a later tap still does', () => {
    const fx = cut('    // Guests hold a token too', '  }, [session, pushRetry, onbPending])')
    expect(fx.indexOf('if (matchOnlyAtRetry.current === pushRetry) return')).toBeGreaterThan(0)
    expect(fx.indexOf('if (matchOnlyAtRetry.current === pushRetry) return')).toBeLessThan(fx.indexOf('registerPushToken()'))
  })
  test('turning on duty alerts anywhere ends the hold, so signing out and in registers them again', () => {
    const fn = cut('  function rememberDutyOffer(value)', '\n  }')
    expect(fn).toContain('if (value === OFFER_GRANTED) matchOnlyAtRetry.current = null')
  })
  test('the Gidiyorum question is unchanged', () => {
    const fn = cut('async function askPushAfterGoing(startDate)', '  // "Gidiyorum" with EVENT_REMINDER_ASK')
    expect(fn).toContain('if (EVENT_REMINDER_ASK) return askEventRemindersAfterGoing(startDate)')   // flag off falls through to the code below, as before
    expect(fn).toContain("if (status !== 'granted') { pushPrimerVariant.current = 'eventGoing'; setPushRetry(n => n + 1) }")
  })
})
