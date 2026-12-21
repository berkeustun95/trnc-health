// "Gidiyorum" asks for event reminders only: the decision table and the flow (utils/eventAsk.js), driven with fake native pieces.
const {
  decideEventAsk, startMs, capAllows, parseAskState, askEventReminders, resaveEventAddress, resumeEventSettings,
  KEY_EVENT_ASK, KEY_EVENT_SETTINGS_SHOWN, KEY_EVENT_SETTINGS_PENDING, KEY_EVENT_PUSH_ON, EVENT_ASK_EVENTS,
} = require('../utils/eventAsk')
const { KEY_DUTY_OFFER } = require('../utils/onboardingState')

const H = 3600 * 1000, D = 24 * H
const NOW = new Date(2026, 11, 22, 12, 0, 0).getTime()
const IN_5H = NOW + 5 * H

function memStorage(init = {}) {
  const m = { ...init }
  return {
    m,
    getItem: jest.fn(async k => (k in m ? m[k] : null)),
    setItem: jest.fn(async (k, v) => { m[k] = v }),
    removeItem: jest.fn(async k => { delete m[k] }),
    multiGet: jest.fn(async ks => ks.map(k => [k, k in m ? m[k] : null])),
  }
}

// perm: what the phone says; the fakes record the ORDER of everything that happens.
function rig({ store = {}, perm = { status: 'denied', canAskAgain: true }, offerNow = 'later', general = false, choice = 'continue', requestStatus = 'granted', clearOld = true, saveOk = true } = {}) {
  const storage = memStorage({ [KEY_DUTY_OFFER]: offerNow ?? undefined, ...store })
  if (offerNow == null) delete storage.m[KEY_DUTY_OFFER]
  const calls = []
  let live = offerNow
  const offer = { get: () => live, set: v => { live = v } }
  const d = {
    storage, now: () => NOW, offer,
    log: jest.fn(n => calls.push('log:' + n)),
    getPerm: jest.fn(async () => perm),
    getOffer: jest.fn(async () => storage.m[KEY_DUTY_OFFER] ?? null),
    hasGeneralToken: jest.fn(async () => general),
    show: jest.fn(async v => { calls.push('show:' + v); return choice }),
    hold: jest.fn(async () => {
      calls.push('hold')
      const before = live
      storage.m[KEY_DUTY_OFFER] = 'later'; live = 'later'
      return async () => { calls.push('undo'); live = before; if (before == null) delete storage.m[KEY_DUTY_OFFER]; else storage.m[KEY_DUTY_OFFER] = before }
    }),
    clearOld: jest.fn(async () => { calls.push('clearOld'); return clearOld }),
    request: jest.fn(async () => { calls.push('request'); return { status: requestStatus } }),
    save: jest.fn(async () => { calls.push('save'); return saveOk }),
    openSettings: jest.fn(async () => { calls.push('openSettings') }),
    canSave: () => true,
  }
  return { d, storage, calls, live: () => live }
}
const ask = (d, startDate = new Date(IN_5H).toISOString()) => askEventReminders(d, { startDate })

describe('startMs: what is known about when the event starts', () => {
  test('an ISO timestamp is itself', () => expect(startMs('2026-12-22T17:00:00.000Z')).toBe(Date.parse('2026-12-22T17:00:00.000Z')))
  test('a date with no time is the START of that day, local time (the earliest it can be)', () => expect(startMs('2026-12-26')).toBe(new Date(2026, 11, 26).getTime()))
  test('null, empty and garbage are unknown', () => { expect(startMs(null)).toBeNull(); expect(startMs('')).toBeNull(); expect(startMs('soon')).toBeNull() })
})

describe('the cap: twice per phone, 7 days apart', () => {
  test('0 asks: allowed; 1 ask 6 days ago: not yet; 7 days ago: allowed; 2 asks: never', () => {
    expect(capAllows({ n: 0, last: 0 }, NOW)).toBe(true)
    expect(capAllows({ n: 1, last: NOW - 6 * D }, NOW)).toBe(false)
    expect(capAllows({ n: 1, last: NOW - 7 * D }, NOW)).toBe(true)
    expect(capAllows({ n: 2, last: NOW - 90 * D }, NOW)).toBe(false)
  })
  test('unreadable stored state counts as none', () => { expect(parseAskState('{')).toEqual({ n: 0, last: 0 }); expect(parseAskState('{"n":"x"}')).toEqual({ n: 0, last: 0 }) })
})

describe('decideEventAsk', () => {
  const base = { on: false, perm: { status: 'denied', canAskAgain: true }, offer: 'later', hasGeneralToken: false, ask: { n: 0, last: 0 }, settingsShown: false, start: IN_5H, now: NOW }
  const d = o => decideEventAsk({ ...base, ...o })
  test('the phone can ask: ask', () => expect(d({})).toBe('ask'))
  test('under 3 hours to the start: nothing; exactly 3 hours: ask', () => {
    expect(d({ start: NOW + 3 * H - 1 })).toBeNull()
    expect(d({ start: NOW + 3 * H })).toBe('ask')
  })
  test('unknown start: nothing', () => expect(d({ start: null })).toBeNull())
  test('cap reached: nothing, also for an allowed phone', () => {
    expect(d({ ask: { n: 2, last: 0 } })).toBeNull()
    expect(d({ perm: { status: 'granted' }, ask: { n: 1, last: NOW - D } })).toBeNull()
  })
  test('blocked phone: the Settings message once, never counted against the cap', () => {
    const blocked = { perm: { status: 'denied', canAskAgain: false } }
    expect(d(blocked)).toBe('settings')
    expect(d({ ...blocked, ask: { n: 2, last: NOW } })).toBe('settings')
    expect(d({ ...blocked, settingsShown: true })).toBeNull()
  })
  test('allowed + this account\'s general address registered on the phone: nothing to ask', () => {
    expect(d({ perm: { status: 'granted' }, hasGeneralToken: true })).toBeNull()
  })
  test('allowed but "Şimdi değil" (offer later, no general address): ask', () => {
    expect(d({ perm: { status: 'granted' }, hasGeneralToken: false })).toBe('ask')
  })
  test('allowed, offer not later, no address yet: the next launch registers it, so nothing; unknown = nothing', () => {
    expect(d({ perm: { status: 'granted' }, offer: null })).toBeNull()
    expect(d({ perm: { status: 'granted' }, offer: 'granted' })).toBeNull()
    expect(d({ perm: { status: 'granted' }, hasGeneralToken: null })).toBeNull()
  })
  test('a phone that said yes re-saves silently, even a soon-starting event, and never asks again', () => {
    expect(d({ on: true, perm: { status: 'granted' }, start: NOW + H, ask: { n: 2, last: NOW } })).toBe('resave')
    expect(d({ on: true, perm: { status: 'denied', canAskAgain: true } })).toBeNull()
    expect(d({ on: true, perm: { status: 'denied', canAskAgain: false } })).toBeNull()
  })
  test('no permission reading: nothing', () => expect(d({ perm: null })).toBeNull())
})

describe('askEventReminders: yes', () => {
  test('count BEFORE the screen, hold and clear BEFORE the phone\'s question, save last; the yes is stored', async () => {
    const { d, storage, calls } = rig()
    expect(await ask(d)).toBe('ask')
    expect(calls).toEqual(['show:eventAsk', 'log:event_ask_shown', 'hold', 'clearOld', 'request', 'log:event_ask_granted', 'save'])
    expect(JSON.parse(storage.m[KEY_EVENT_ASK])).toEqual({ n: 1, last: NOW })
    expect(storage.m[KEY_EVENT_PUSH_ON]).toBe('true')
    expect(storage.m[KEY_DUTY_OFFER]).toBe('later')
  })
  test('the count is on disk by the time the screen shows (a kill on it cannot cause a third ask)', async () => {
    const { d, storage } = rig()
    let seen = null
    d.show.mockImplementation(async () => { seen = storage.m[KEY_EVENT_ASK] ?? null; return 'later' })
    await ask(d)
    expect(JSON.parse(seen)).toEqual({ n: 1, last: NOW })
  })
  test('the hold is on disk before the phone is asked', async () => {
    const { d, storage } = rig({ offerNow: null })
    let seen = null
    d.request.mockImplementation(async () => { seen = storage.m[KEY_DUTY_OFFER]; return { status: 'granted' } })
    await ask(d)
    expect(seen).toBe('later')
  })
  test('a failed save keeps the yes (retried later), no crash', async () => {
    const { d, storage } = rig({ saveOk: false })
    await expect(ask(d)).resolves.toBe('ask')
    expect(storage.m[KEY_EVENT_PUSH_ON]).toBe('true')
    const { d: d2 } = rig({})
    d2.save.mockRejectedValue(new Error('rpc missing'))
    await expect(ask(d2)).resolves.toBe('ask')
  })
  test('a phone that allows already (Android 12): the question reads the state and the yes is event-only', async () => {
    const { d, calls } = rig({ perm: { status: 'granted' }, general: false })
    expect(await ask(d)).toBe('ask')
    expect(calls).toContain('save')
  })
})

describe('askEventReminders: no and later', () => {
  test('"Şimdi değil": counted, event_ask_later, nothing held, nothing saved', async () => {
    const { d, calls, storage } = rig({ choice: 'later' })
    await ask(d)
    expect(calls).toEqual(['show:eventAsk', 'log:event_ask_shown', 'log:event_ask_later'])
    expect(JSON.parse(storage.m[KEY_EVENT_ASK]).n).toBe(1)
    expect(storage.m[KEY_EVENT_PUSH_ON]).toBeUndefined()
  })
  test('the phone says no (or the question is closed): undone exactly, event_ask_denied, nothing saved', async () => {
    for (const before of ['denied', null, 'later']) {
      const { d, calls, storage, live } = rig({ offerNow: before === null ? null : before, requestStatus: 'denied' })
      // the hold only makes sense for a phone that could ask; an offer of null is the "existing user" case
      await ask(d)
      expect(calls).toEqual(['show:eventAsk', 'log:event_ask_shown', 'hold', 'clearOld', 'request', 'undo', 'log:event_ask_denied'])
      expect(live()).toBe(before)
      expect(storage.m[KEY_DUTY_OFFER]).toBe(before ?? undefined)
      expect(storage.m[KEY_EVENT_PUSH_ON]).toBeUndefined()
    }
  })
  test('a question that throws counts as no and is undone', async () => {
    const { d, calls } = rig()
    d.request.mockRejectedValue(new Error('closed'))
    await ask(d)
    expect(calls).toContain('undo')
    expect(calls).not.toContain('save')
  })
  test('the old address could not be taken off: the phone is not asked, the hold is undone', async () => {
    const { d, calls } = rig({ clearOld: false })
    await ask(d)
    expect(calls).not.toContain('request')
    expect(calls).toContain('undo')
  })
  test('no screen can draw it: nothing is held or counted as shown', async () => {
    const { d, calls } = rig({ choice: 'nohost' })
    await ask(d)
    expect(calls).toEqual(['show:eventAsk'])
  })
  test('the second ask only after 7 days, never a third', async () => {
    const { d, storage } = rig({ choice: 'later', store: { [KEY_EVENT_ASK]: JSON.stringify({ n: 1, last: NOW - 2 * D }) } })
    expect(await ask(d)).toBeNull()
    storage.m[KEY_EVENT_ASK] = JSON.stringify({ n: 1, last: NOW - 8 * D })
    expect(await ask(d)).toBe('ask')
    expect(JSON.parse(storage.m[KEY_EVENT_ASK]).n).toBe(2)
    expect(await ask(d)).toBeNull()
  })
  test('under 3 hours: nothing shown, nothing counted', async () => {
    const { d, storage } = rig()
    expect(await ask(d, new Date(NOW + 2 * H).toISOString())).toBeNull()
    expect(storage.m[KEY_EVENT_ASK]).toBeUndefined()
    expect(d.show).not.toHaveBeenCalled()
  })
  test('a second tap while the question is open does not start another', async () => {
    const { d } = rig()
    let release
    d.show.mockImplementation(() => new Promise(r => { release = r }))
    const first = ask(d)
    await new Promise(r => setTimeout(r, 0))
    expect(await ask(d)).toBeNull()
    release('later')
    await first
    expect(d.show).toHaveBeenCalledTimes(1)
  })
})

describe('askEventReminders: counters carry nothing but their name', () => {
  test('only the six names, one argument each', async () => {
    const names = Object.values(EVENT_ASK_EVENTS)
    const { d } = rig()
    await ask(d)
    for (const call of d.log.mock.calls) { expect(call).toHaveLength(1); expect(names).toContain(call[0]) }
  })
})

describe('the blocked phone', () => {
  const blocked = { perm: { status: 'denied', canAskAgain: false } }
  test('the message shows once, is counted; "Şimdi değil" leaves nothing behind', async () => {
    const { d, calls, storage } = rig({ ...blocked, choice: 'later' })
    expect(await ask(d)).toBe('settings')
    expect(calls).toEqual(['log:event_ask_settings_shown', 'show:eventSettings'])
    expect(storage.m[KEY_EVENT_SETTINGS_SHOWN]).toBe('true')
    expect(storage.m[KEY_EVENT_SETTINGS_PENDING]).toBeUndefined()
    expect(await ask(d)).toBeNull()
  })
  test('"Ayarları aç": held BEFORE leaving, the old offer in the marker, counted, then Settings opens', async () => {
    const { d, calls, storage } = rig({ ...blocked, offerNow: 'denied' })
    await ask(d)
    expect(calls).toEqual(['log:event_ask_settings_shown', 'show:eventSettings', 'hold', 'log:event_ask_settings_opened', 'openSettings'])
    expect(JSON.parse(storage.m[KEY_EVENT_SETTINGS_PENDING])).toEqual({ before: 'denied' })
    expect(storage.m[KEY_DUTY_OFFER]).toBe('later')
  })
  test('a blocked phone never gets the ask or its count', async () => {
    const { d, storage } = rig({ ...blocked, choice: 'later' })
    await ask(d)
    expect(storage.m[KEY_EVENT_ASK]).toBeUndefined()
  })
})

describe('back from Settings', () => {
  const pending = { [KEY_EVENT_SETTINGS_PENDING]: JSON.stringify({ before: 'denied' }) }
  test('allowed now: held, old address off, marker removed, yes stored, address saved', async () => {
    const { d, calls, storage } = rig({ perm: { status: 'granted' }, store: pending })
    expect(await resumeEventSettings(d)).toBe(true)
    expect(calls).toEqual(['hold', 'clearOld', 'save'])
    expect(storage.m[KEY_EVENT_SETTINGS_PENDING]).toBeUndefined()
    expect(storage.m[KEY_EVENT_PUSH_ON]).toBe('true')
    expect(storage.m[KEY_DUTY_OFFER]).toBe('later')
  })
  test('still not allowed: the offer goes back to what it was and the marker is cleared', async () => {
    const { d, storage, calls } = rig({ perm: { status: 'denied', canAskAgain: false }, store: { ...pending, [KEY_DUTY_OFFER]: 'later' } })
    expect(await resumeEventSettings(d)).toBe(false)
    expect(storage.m[KEY_DUTY_OFFER]).toBe('denied')
    expect(storage.m[KEY_EVENT_SETTINGS_PENDING]).toBeUndefined()
    expect(calls).not.toContain('save')
  })
  test('an offer that was never set goes back to none', async () => {
    const { d, storage } = rig({ perm: { status: 'denied', canAskAgain: false }, store: { [KEY_EVENT_SETTINGS_PENDING]: JSON.stringify({ before: null }) } })
    await resumeEventSettings(d)
    expect(storage.m[KEY_DUTY_OFFER]).toBeUndefined()
  })
  test('no marker: nothing happens; a marker that cannot be read is dropped', async () => {
    const { d, calls } = rig({ perm: { status: 'granted' } })
    expect(await resumeEventSettings(d)).toBe(false)
    expect(calls).toEqual([])
    const r = rig({ perm: { status: 'granted' }, store: { [KEY_EVENT_SETTINGS_PENDING]: '{' } })
    await resumeEventSettings(r.d)
    expect(r.storage.m[KEY_EVENT_SETTINGS_PENDING]).toBeUndefined()
  })
  test('old address could not be taken off: the marker stays for the next return', async () => {
    const { d, storage } = rig({ perm: { status: 'granted' }, store: pending, clearOld: false })
    expect(await resumeEventSettings(d)).toBe(false)
    expect(storage.m[KEY_EVENT_SETTINGS_PENDING]).toBeDefined()
  })
  test('a signed-in account that may not have the address (cannot save): restored, nothing saved', async () => {
    const { d, storage } = rig({ perm: { status: 'granted' }, store: pending })
    d.canSave = () => false
    await resumeEventSettings(d)
    expect(storage.m[KEY_DUTY_OFFER]).toBe('denied')
    expect(d.save).not.toHaveBeenCalled()
  })
})

describe('the silent re-save (launch, language change)', () => {
  test('a phone that said yes and still allows: saved again, nothing asked or shown', async () => {
    const { d, calls } = rig({ perm: { status: 'granted' }, store: { [KEY_EVENT_PUSH_ON]: 'true' } })
    expect(await resaveEventAddress(d)).toBe(true)
    expect(calls).toEqual(['save'])
  })
  test('no yes stored: nothing', async () => {
    const { d, calls } = rig({ perm: { status: 'granted' } })
    expect(await resaveEventAddress(d)).toBe(false)
    expect(calls).toEqual([])
  })
  test('notifications switched off again: nothing', async () => {
    const { d, calls } = rig({ perm: { status: 'denied', canAskAgain: false }, store: { [KEY_EVENT_PUSH_ON]: 'true' } })
    await resaveEventAddress(d)
    expect(calls).toEqual([])
  })
  test('the offer is no longer "later" (a general yes came in): the stale yes is dropped and NOTHING is saved, or the profile address would be taken away', async () => {
    const { d, storage, calls } = rig({ perm: { status: 'granted' }, offerNow: 'granted', store: { [KEY_EVENT_PUSH_ON]: 'true' } })
    expect(await resaveEventAddress(d)).toBe(false)
    expect(storage.m[KEY_EVENT_PUSH_ON]).toBeUndefined()
    expect(calls).not.toContain('save')
  })
  test('a later "Gidiyorum" on a yes-phone saves silently: no screen, no count', async () => {
    const { d, calls, storage } = rig({ perm: { status: 'granted' }, store: { [KEY_EVENT_PUSH_ON]: 'true' } })
    expect(await ask(d)).toBe('resave')
    expect(calls).toEqual(['save'])
    expect(storage.m[KEY_EVENT_ASK]).toBeUndefined()
  })
  test('a failing save never throws out of the re-save', async () => {
    const { d } = rig({ perm: { status: 'granted' }, store: { [KEY_EVENT_PUSH_ON]: 'true' } })
    d.save.mockRejectedValue(new Error('offline'))
    await expect(resaveEventAddress(d)).resolves.toBe(false)
  })
})
