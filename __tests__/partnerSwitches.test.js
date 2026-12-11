// utils/partnerSwitches.js: the customer-side read of partner_switches() and the ADA Preview-only local override.
// Every load() builds a fresh module registry with its own mocks (channel / appVariant / rpc / storage).
// Loaded once, outside isolateModules: RTL registers jest hooks, and the hook under test must share its React copy.
const REAL_REACT = require('react')
const RTL = require('@testing-library/react-native')
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }

const NONE = null   // explicit "missing": a default parameter would turn undefined into 'preview'
function load({ channel = 'preview', appVariant = 'preview', rpc, stored, gate, initialUrl = null, withRender = false } = {}) {
  const env = { writes: [], store: stored === undefined ? {} : { '@ada_partner_switches': stored } }
  jest.isolateModules(() => {
    jest.doMock('expo-updates', () => ({ channel, reloadAsync: jest.fn() }))
    jest.doMock('expo-constants', () => ({
      __esModule: true,
      default: { expoConfig: { extra: appVariant === NONE ? {} : { appVariant } } },
    }))
    jest.doMock('@react-native-async-storage/async-storage', () => ({
      getItem: jest.fn(async k => (k in env.store ? env.store[k] : null)),
      setItem: jest.fn(async (k, v) => { env.writes.push([k, v]); env.store[k] = v }),
      multiRemove: jest.fn(async () => {}),
    }))
    jest.doMock('../utils/signOut', () => ({ signOutThisDevice: jest.fn() }))
    env.rpc = jest.fn(rpc || (async () => ({ data: { north_houses: true, alasia_dorm: true, velesbit: true, dovec: true }, error: null })))
    jest.doMock('../lib/supabase', () => ({
      supabase: {
        rpc: env.rpc,
        auth: { onAuthStateChange: jest.fn(cb => { env.authCb = cb; return { data: { subscription: { unsubscribe() {} } } } }) },
      },
    }))
    // doMock registrations outlive the isolateModules block: reset them on every load
    if (gate) jest.doMock('../utils/previewTools', () => ({ get IS_PREVIEW_INSTALL() { return gate.on } }))
    else jest.dontMock('../utils/previewTools')
    if (!withRender) jest.dontMock('react')
    const rn = require('react-native')
    env.rn = rn
    env.urlCbs = []
    env.initialUrl = initialUrl
    jest.spyOn(rn.Linking, 'getInitialURL').mockImplementation(() => Promise.resolve(env.initialUrl))
    jest.spyOn(rn.Linking, 'addEventListener').mockImplementation((type, cb) => { if (type === 'url') env.urlCbs.push(cb); return { remove() {} } })
    // jest-expo's AppState mock is a plain jest.fn that spyOn/assignment cannot swap here: clear it and read the callback off its calls (fgCbs)
    rn.AppState.addEventListener.mockClear()
    Object.defineProperty(env, 'fgCbs', { get: () => rn.AppState.addEventListener.mock.calls.filter(c => c[0] === 'change').map(c => c[1]) })
    if (withRender) { jest.doMock('react', () => REAL_REACT); env.React = REAL_REACT; env.RTL = RTL }
    env.mod = require('../utils/partnerSwitches')
  })
  return env
}

const server = o => async () => ({ data: { north_houses: true, alasia_dorm: true, velesbit: true, dovec: true, ...o }, error: null })
const LINK = q => `ada://preview-partner-switch?${q}`
let now
beforeEach(() => { now = 1_000_000; jest.spyOn(Date, 'now').mockImplementation(() => now) })
afterEach(() => { jest.restoreAllMocks() })

describe('the server read', () => {
  test('an off switch hides, the others stay shown; only the three gated partners are exposed (no dovec)', async () => {
    const { mod } = load({ rpc: server({ velesbit: false, dovec: false }) })
    await mod.refreshPartnerSwitches()
    expect(mod.getPartnerSwitches()).toEqual({ north_houses: true, alasia_dorm: true, velesbit: false })
  })

  test('all on -> all shown (positive control)', async () => {
    const { mod } = load()
    await mod.refreshPartnerSwitches()
    expect(mod.getPartnerSwitches()).toEqual({ north_houses: true, alasia_dorm: true, velesbit: true })
  })

  test('calls rpc partner_switches and nothing else', async () => {
    const env = load()
    await env.mod.refreshPartnerSwitches()
    expect(env.rpc.mock.calls.map(c => c[0])).toEqual(['partner_switches'])
  })

  test('a failed read keeps the last good value', async () => {
    let fail = false
    const env = load({ rpc: async () => (fail ? { data: null, error: { message: 'x' } } : { data: { north_houses: false, alasia_dorm: true, velesbit: true }, error: null }) })
    await env.mod.refreshPartnerSwitches()
    expect(env.mod.getPartnerSwitches().north_houses).toBe(false)
    fail = true; now += 61_000
    await env.mod.refreshPartnerSwitches()
    expect(env.rpc).toHaveBeenCalledTimes(2)
    expect(env.mod.getPartnerSwitches().north_houses).toBe(false)
  })

  test('a thrown read with no last value shows everything', async () => {
    const env = load({ rpc: async () => { throw new Error('offline') } })
    await env.mod.refreshPartnerSwitches()
    expect(env.mod.getPartnerSwitches()).toEqual({ north_houses: true, alasia_dorm: true, velesbit: true })
  })

  test('before any read the value is shown', () => {
    expect(load().mod.getPartnerSwitches()).toEqual({ north_houses: true, alasia_dorm: true, velesbit: true })
  })

  test('AsyncStorage round trip: a good read is saved, a later launch with a failed read uses it', async () => {
    const first = load({ rpc: server({ alasia_dorm: false }) })
    await first.mod.refreshPartnerSwitches()
    expect(first.writes).toHaveLength(1)
    expect(first.writes[0][0]).toBe('@ada_partner_switches')
    const saved = first.writes[0][1]
    expect(JSON.parse(saved)).toEqual({ north_houses: true, alasia_dorm: false, velesbit: true })
    const second = load({ stored: saved, rpc: async () => ({ data: null, error: { message: 'offline' } }) })
    await second.mod.refreshPartnerSwitches()
    expect(second.mod.getPartnerSwitches().alasia_dorm).toBe(false)
  })

  test('garbage in storage is ignored (shown)', async () => {
    const env = load({ stored: '{not json', rpc: async () => ({ data: null, error: { message: 'x' } }) })
    await env.mod.refreshPartnerSwitches()
    expect(env.mod.getPartnerSwitches().velesbit).toBe(true)
  })
})

describe('the once-a-minute throttle', () => {
  test('two refreshes inside a minute read once; a minute later reads again', async () => {
    const env = load()
    await env.mod.refreshPartnerSwitches()
    now += 30_000
    await env.mod.refreshPartnerSwitches()
    expect(env.rpc).toHaveBeenCalledTimes(1)
    now += 31_000
    await env.mod.refreshPartnerSwitches()
    expect(env.rpc).toHaveBeenCalledTimes(2)
  })

  test('a failed attempt also counts (no retry storm)', async () => {
    const env = load({ rpc: async () => { throw new Error('x') } })
    await env.mod.refreshPartnerSwitches()
    await env.mod.refreshPartnerSwitches()
    expect(env.rpc).toHaveBeenCalledTimes(1)
  })

  test('coming back to the foreground refreshes (after the minute)', async () => {
    const env = load({ withRender: true })
    const { React, RTL } = env
    const Probe = () => { env.mod.usePartnerSwitches(); return React.createElement(require('react-native').Text, null, 'p') }
    await RTL.render(React.createElement(Probe))
    await RTL.act(async () => { await flush() })
    expect(env.rpc).toHaveBeenCalledTimes(1)
    expect(env.fgCbs).toHaveLength(1)
    now += 61_000
    env.fgCbs[0]('background'); await flush()
    expect(env.rpc).toHaveBeenCalledTimes(1)
    await RTL.act(async () => { env.fgCbs[0]('active'); await flush() })
    expect(env.rpc).toHaveBeenCalledTimes(2)
  })
})

describe('the ADA Preview override', () => {
  test('preview install: off hides over a server "on", on shows over a server "off", reset returns to the server value', async () => {
    const env = load({ rpc: server({ north_houses: false }) })
    await env.mod.refreshPartnerSwitches()
    expect(env.mod.getPartnerSwitches().velesbit).toBe(true)
    expect(env.mod.applyOverrideLink(LINK('velesbit=off&north_houses=on'))).toBe(true)
    expect(env.mod.getPartnerSwitches()).toEqual({ north_houses: true, alasia_dorm: true, velesbit: false })
    expect(env.mod.applyOverrideLink(LINK('alasia_dorm=off'))).toBe(true)
    expect(env.mod.getPartnerSwitches()).toEqual({ north_houses: true, alasia_dorm: false, velesbit: false })
    expect(env.mod.applyOverrideLink(LINK('reset'))).toBe(true)
    expect(env.mod.getPartnerSwitches()).toEqual({ north_houses: false, alasia_dorm: true, velesbit: true })
  })

  test('registers the listeners on a preview install and applies a later URL', () => {
    const env = load()
    expect(env.urlCbs).toHaveLength(1)
    expect(env.authCb).toEqual(expect.any(Function))
    env.urlCbs[0]({ url: LINK('velesbit=off') })
    expect(env.mod.getPartnerSwitches().velesbit).toBe(false)
  })

  test('the URL the app was launched with is applied', async () => {
    const env = load({ initialUrl: LINK('alasia_dorm=off') })
    await flush()
    expect(env.mod.getPartnerSwitches().alasia_dorm).toBe(false)
  })

  test.each([
    ['production channel', { channel: 'production', appVariant: 'preview' }],
    ['production channel, no appVariant', { channel: 'production', appVariant: NONE }],
    ['preview channel, appVariant missing', { channel: 'preview', appVariant: NONE }],
    ['dev bundle (no channel)', { channel: null, appVariant: 'preview' }],
  ])('%s: the link changes nothing, nothing is registered, the hook value is the server value', async (_n, cfg) => {
    const env = load({ ...cfg, rpc: server({ velesbit: false }) })
    expect(env.urlCbs).toHaveLength(0)
    expect(env.authCb).toBeUndefined()
    expect(env.rn.Linking.getInitialURL).not.toHaveBeenCalled()
    await env.mod.refreshPartnerSwitches()
    expect(env.mod.applyOverrideLink(LINK('velesbit=on'))).toBe(false)
    expect(env.mod.getPartnerSwitches().velesbit).toBe(false)
    expect(env.mod.applyOverrideLink(LINK('north_houses=off'))).toBe(false)
    expect(env.mod.getPartnerSwitches().north_houses).toBe(true)
  })

  test('the gate is checked in the apply AND the read path (the override is ignored once the gate drops)', async () => {
    const gate = { on: true }
    const env = load({ gate, rpc: server({ velesbit: true }) })
    await env.mod.refreshPartnerSwitches()
    expect(env.mod.applyOverrideLink(LINK('velesbit=off'))).toBe(true)
    expect(env.mod.getPartnerSwitches().velesbit).toBe(false)
    gate.on = false
    expect(env.mod.applyOverrideLink(LINK('alasia_dorm=off'))).toBe(false)   // the apply path refuses
    now += 61_000
    await env.mod.refreshPartnerSwitches()   // a fresh snapshot is published under the closed gate: the read path ignores the stored override
    expect(env.mod.getPartnerSwitches()).toEqual({ north_houses: true, alasia_dorm: true, velesbit: true })
  })

  test('cleared on sign-out (SIGNED_IN does not clear it)', () => {
    const env = load()
    env.urlCbs[0]({ url: LINK('velesbit=off') })
    env.authCb('SIGNED_IN')
    expect(env.mod.getPartnerSwitches().velesbit).toBe(false)
    env.authCb('SIGNED_OUT')
    expect(env.mod.getPartnerSwitches().velesbit).toBe(true)
  })

  test('memory only: never written to storage, never sent to the server', async () => {
    const env = load({ rpc: server({ velesbit: true }) })
    env.urlCbs[0]({ url: LINK('velesbit=off&alasia_dorm=off') })
    await env.mod.refreshPartnerSwitches()
    expect(env.mod.getPartnerSwitches().velesbit).toBe(false)
    expect(env.writes).toHaveLength(1)
    expect(JSON.parse(env.writes[0][1])).toEqual({ north_houses: true, alasia_dorm: true, velesbit: true })   // the server value
    expect(env.rpc.mock.calls.every(c => c[0] === 'partner_switches')).toBe(true)
    expect(env.rpc.mock.calls.every(c => c.length === 1)).toBe(true)
    // a restart (a fresh registry) starts with no override
    expect(load({ rpc: server({ velesbit: true }) }).mod.getPartnerSwitches().velesbit).toBe(true)
  })
})

describe('parsePreviewSwitchLink is strict', () => {
  const { parsePreviewSwitchLink: parse } = load().mod
  test('valid forms', () => {
    expect(parse(LINK('velesbit=off'))).toEqual({ set: { velesbit: false } })
    expect(parse(LINK('north_houses=on&alasia_dorm=off'))).toEqual({ set: { north_houses: true, alasia_dorm: false } })
    expect(parse(LINK('reset'))).toEqual({ reset: true })
  })
  test('unknown keys and values are ignored, anything else is refused', () => {
    expect(parse(LINK('velesbit=off&bogus=on'))).toEqual({ set: { velesbit: false } })
    expect(parse(LINK('velesbit=maybe'))).toBeNull()
    expect(parse(LINK('dovec=off'))).toBeNull()
    expect(parse(LINK('reset&velesbit=off'))).toBeNull()
    expect(parse('ada://preview-partner-switch')).toBeNull()
    expect(parse('ada://preview-partner-switch/?velesbit=off')).toBeNull()
    expect(parse(LINK('velesbit=off#x'))).toBeNull()
    expect(parse('https://preview-partner-switch?velesbit=off')).toBeNull()
    expect(parse(null)).toBeNull()
  })
})
