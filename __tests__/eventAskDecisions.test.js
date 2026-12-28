// Behaviour of the pieces App.js hands real state to: when the ask may open, taking the old address off BEFORE the phone is asked, and the retry for a
// guest who signed up from "Gidiyorum". (App.js itself cannot be rendered in jest, so these are the extracted functions, run for real.)
const { eventAskBlocked, makeClearOld, whenClear, askEventReminders, KEY_EVENT_ASK, KEY_EVENT_SETTINGS_PENDING } = require('../utils/eventAsk')
const { KEY_DUTY_OFFER } = require('../utils/onboardingState')

const CLEAR = {
  signedIn: true, guest: false, profileMatches: true, role: 'customer', forceUpdate: false, gateActive: false, ageIneligible: false,
  ageDeletedNotice: false, onbPending: null, splashUp: false, sheetUp: false, dialogUp: false, gateUp: false,
}

describe('eventAskBlocked', () => {
  test('a signed-in customer or admin past every gate: open', () => {
    expect(eventAskBlocked(CLEAR)).toBe(false)
    expect(eventAskBlocked({ ...CLEAR, role: 'admin' })).toBe(false)
  })
  test.each(['provider', 'home_service_provider', 'estate_agent', 'organizer', undefined, null])('role %p (never asked): blocked', role => {
    expect(eventAskBlocked({ ...CLEAR, role })).toBe(true)
  })
  test.each([
    ['signedIn', false], ['guest', true], ['profileMatches', false], ['forceUpdate', true], ['gateActive', true], ['ageIneligible', true],
    ['ageDeletedNotice', true], ['onbPending', 'duty'], ['splashUp', true], ['sheetUp', true], ['dialogUp', true], ['gateUp', true],
  ])('%s = %p alone blocks it', (k, v) => {
    expect(eventAskBlocked({ ...CLEAR, [k]: v })).toBe(true)
  })
})

describe('the old general address comes off the profile BEFORE the phone is asked or Settings opens', () => {
  const T = 'ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]'
  const START = new Date(Date.now() + 5 * 3600 * 1000).toISOString()
  function setup({ profileToken = T, clearOk = true, os = 'android', perm = { status: 'denied', canAskAgain: true } } = {}) {
    const m = { [KEY_DUTY_OFFER]: 'later' }
    const profile = { push_token: profileToken }
    const order = []
    const storage = {
      getItem: async k => (k in m ? m[k] : null), setItem: async (k, v) => { m[k] = v }, removeItem: async k => { delete m[k] },
      multiGet: async ks => ks.map(k => [k, k in m ? m[k] : null]),
    }
    let live = 'later'
    const d = {
      storage, now: Date.now, log: () => {}, uid: () => 'u1', os, osVersion: 33, canSave: () => true, deniedOnce: async () => true, hasGeneralToken: async () => false,
      offer: { get: () => live, set: v => { live = v } }, getPerm: async () => perm, getOffer: async () => m[KEY_DUTY_OFFER] ?? null,
      show: async () => 'continue',
      hold: async () => async () => {},
      clearOld: makeClearOld({
        userId: () => 'u1', isDevice: true,
        readProfile: async () => profile.push_token,
        remembered: async () => T,
        real: async () => T,
        clear: async (token) => { order.push('clear'); if (!clearOk) return false; if (profile.push_token === token) profile.push_token = null; return true },
      }),
      request: async () => { order.push(`request:profile=${profile.push_token}`); return { status: 'granted' } },
      save: async () => { order.push('save'); return true },
      openSettings: async () => { order.push(`openSettings:profile=${profile.push_token}`) },
      failed: () => order.push('failed'),
    }
    return { d, order, profile, m }
  }
  test('the phone\'s question: the address is gone from the profile when it is asked', async () => {
    const { d, order, profile } = setup()
    await askEventReminders(d, { startDate: START })
    expect(order).toEqual(['clear', 'request:profile=null', 'save'])
    expect(profile.push_token).toBeNull()
  })
  test('the Settings sheet: the address is gone from the profile when Settings opens', async () => {
    const { d, order } = setup({ os: 'ios', perm: { status: 'denied', canAskAgain: false } })
    await askEventReminders(d, { startDate: START })
    expect(order).toEqual(['clear', 'openSettings:profile=null'])
  })
  test('it cannot come off: the phone is not asked, Settings does not open', async () => {
    const q = setup({ clearOk: false })
    await askEventReminders(q.d, { startDate: START })
    expect(q.order).toEqual(['clear'])
    const s = setup({ clearOk: false, os: 'ios', perm: { status: 'denied', canAskAgain: false } })
    await askEventReminders(s.d, { startDate: START })
    expect(s.order).toEqual(['clear', 'failed'])
  })
  test('another phone\'s address on the profile stays (the remembered one differs, the real one differs)', async () => {
    const { d, order, profile } = setup({ profileToken: 'ExponentPushToken[zzzzzzzzzzzzzzzzzzzzzz]' })
    await askEventReminders(d, { startDate: START })
    expect(order[0]).toBe('request:profile=ExponentPushToken[zzzzzzzzzzzzzzzzzzzzzz]')
    expect(profile.push_token).toBe('ExponentPushToken[zzzzzzzzzzzzzzzzzzzzzz]')
  })
  test('no signed-in user: false; a simulator: nothing to take off', async () => {
    const base = { isDevice: true, readProfile: async () => null, remembered: async () => null, real: async () => null, clear: async () => true }
    expect(await makeClearOld({ ...base, userId: () => null })()).toBe(false)
    expect(await makeClearOld({ ...base, userId: () => 'u1', isDevice: false })()).toBe(true)
  })
})

describe('whenClear: the ask after a guest signs up waits for the dialog in the way', () => {
  const run = async (blockedFor, extra = {}) => {
    let n = 0, acted = 0, slept = 0
    const done = await whenClear({
      blocked: () => ++n <= blockedFor, gone: () => false, act: async () => { acted++ }, tries: 5, sleep: async () => { slept++ }, ...extra,
    })
    return { done, acted, slept }
  }
  test('clear at once: asks once, no waiting', async () => expect(await run(0)).toEqual({ done: true, acted: 1, slept: 0 }))
  test('blocked twice, then clear: asks once after waiting twice', async () => expect(await run(2)).toEqual({ done: true, acted: 1, slept: 2 }))
  test('never clear: gives up, never asks', async () => expect(await run(99)).toEqual({ done: false, acted: 0, slept: 5 }))
  test('the session ended meanwhile: never asks', async () => {
    let calls = 0
    const r = await run(0, { gone: () => ++calls > 0 })
    expect(r.acted).toBe(0)
  })
})
