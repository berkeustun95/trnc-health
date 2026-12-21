// "Gidiyorum" asks for event reminders only: the decision table and the flow (utils/eventAsk.js), driven with fake native pieces.
const {
  decideEventAsk, startMs, capAllows, parseAskState, askEventReminders, resaveEventAddress, resumeEventSettings, eventOnlyHolds,
  KEY_EVENT_ASK, KEY_EVENT_SETTINGS_SHOWN, KEY_EVENT_SETTINGS_PENDING, KEY_EVENT_ASK_PENDING, KEY_EVENT_PUSH_ON, EVENT_ASK_EVENTS,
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
function rig({ store = {}, perm = { status: 'denied', canAskAgain: true }, offerNow = 'later', general = false, choice = 'continue', requestStatus = 'granted', clearOld = true, saveOk = true, os = 'ios', osVersion = 33, deniedOnce = false, uid = 'u1', onClearOld } = {}) {
  const storage = memStorage({ [KEY_DUTY_OFFER]: offerNow ?? undefined, ...store })
  if (offerNow == null) delete storage.m[KEY_DUTY_OFFER]
  const calls = []
  let live = offerNow
  const offer = { get: () => live, set: v => { live = v } }
  const d = {
    storage, now: () => NOW, offer, uid: () => uid, os, osVersion, deniedOnce: jest.fn(async () => deniedOnce), failed: jest.fn(() => { calls.push('failed') }),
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
    clearOld: jest.fn(async () => { calls.push('clearOld'); if (onClearOld) onClearOld({ storage, offer: (v) => { live = v } }); return clearOld }),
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
    expect(storage.m[KEY_EVENT_PUSH_ON]).toBe('u1')   // bound to the account
    expect(storage.m[KEY_DUTY_OFFER]).toBe('later')
    expect(storage.m[KEY_EVENT_ASK_PENDING]).toBeUndefined()   // cleared on the yes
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
    expect(storage.m[KEY_EVENT_PUSH_ON]).toBe('u1')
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
      expect(storage.m[KEY_EVENT_ASK_PENDING]).toBeUndefined()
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
    expect(calls).toEqual(['show:eventSettings', 'log:event_ask_settings_shown'])
    expect(storage.m[KEY_EVENT_SETTINGS_SHOWN]).toBe('true')
    expect(storage.m[KEY_EVENT_SETTINGS_PENDING]).toBeUndefined()
    expect(await ask(d)).toBeNull()
  })
  test('"Ayarları aç": held BEFORE leaving, the old offer in the marker, counted, then Settings opens', async () => {
    const { d, calls, storage } = rig({ ...blocked, offerNow: 'denied' })
    await ask(d)
    expect(calls).toEqual(['show:eventSettings', 'log:event_ask_settings_shown', 'hold', 'clearOld', 'log:event_ask_settings_opened', 'openSettings'])
    expect(JSON.parse(storage.m[KEY_EVENT_SETTINGS_PENDING])).toEqual({ before: 'denied', uid: 'u1' })
    expect(storage.m[KEY_DUTY_OFFER]).toBe('later')
  })
  test('a blocked phone never gets the ask or its count', async () => {
    const { d, storage } = rig({ ...blocked, choice: 'later' })
    await ask(d)
    expect(storage.m[KEY_EVENT_ASK]).toBeUndefined()
  })
})

describe('back from Settings', () => {
  const pending = { [KEY_EVENT_SETTINGS_PENDING]: JSON.stringify({ before: 'denied', uid: 'u1' }) }
  test('allowed now: held, old address off, marker removed, yes stored (bound to the account), address saved', async () => {
    const { d, calls, storage } = rig({ perm: { status: 'granted' }, store: pending })
    expect(await resumeEventSettings(d)).toBe(true)
    expect(calls).toEqual(['hold', 'clearOld', 'save'])
    expect(storage.m[KEY_EVENT_SETTINGS_PENDING]).toBeUndefined()
    expect(storage.m[KEY_EVENT_PUSH_ON]).toBe('u1')
    expect(storage.m[KEY_DUTY_OFFER]).toBe('later')
  })
  test('still not allowed, whatever the offer was before (even a real general yes): the hold and the marker STAY', async () => {
    const { d, storage, calls } = rig({ perm: { status: 'denied', canAskAgain: false }, store: { [KEY_EVENT_SETTINGS_PENDING]: JSON.stringify({ before: 'granted', uid: 'u1' }), [KEY_DUTY_OFFER]: 'later' } })
    expect(await resumeEventSettings(d)).toBe(false)
    expect(storage.m[KEY_DUTY_OFFER]).toBe('later')
    expect(storage.m[KEY_EVENT_SETTINGS_PENDING]).toBeDefined()
    expect(calls).not.toContain('save')
  })
  test('an offer that was never set goes back to none (the phone\'s question, not allowed)', async () => {
    const { d, storage } = rig({ perm: { status: 'denied', canAskAgain: true }, store: { [KEY_EVENT_ASK_PENDING]: JSON.stringify({ before: null, uid: 'u1' }) } })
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
    expect(storage.m[KEY_DUTY_OFFER]).toBe('denied')   // restored, not held
    expect(d.save).not.toHaveBeenCalled()
  })
})

describe('the silent re-save (launch, language change)', () => {
  test('a phone that said yes and still allows: saved again, nothing asked or shown', async () => {
    const { d, calls } = rig({ perm: { status: 'granted' }, store: { [KEY_EVENT_PUSH_ON]: 'u1' } })
    expect(await resaveEventAddress(d)).toBe(true)
    expect(calls).toEqual(['save'])
  })
  test('no yes stored: nothing', async () => {
    const { d, calls } = rig({ perm: { status: 'granted' } })
    expect(await resaveEventAddress(d)).toBe(false)
    expect(calls).toEqual([])
  })
  test('notifications switched off again: nothing', async () => {
    const { d, calls } = rig({ perm: { status: 'denied', canAskAgain: false }, store: { [KEY_EVENT_PUSH_ON]: 'u1' } })
    await resaveEventAddress(d)
    expect(calls).toEqual([])
  })
  test('the offer is no longer "later" (a general yes came in): the stale yes is dropped and NOTHING is saved, or the profile address would be taken away', async () => {
    const { d, storage, calls } = rig({ perm: { status: 'granted' }, offerNow: 'granted', store: { [KEY_EVENT_PUSH_ON]: 'u1' } })
    expect(await resaveEventAddress(d)).toBe(false)
    expect(storage.m[KEY_EVENT_PUSH_ON]).toBeUndefined()
    expect(calls).not.toContain('save')
  })
  test('a later "Gidiyorum" on a yes-phone saves silently: no screen, no count', async () => {
    const { d, calls, storage } = rig({ perm: { status: 'granted' }, store: { [KEY_EVENT_PUSH_ON]: 'u1' } })
    expect(await ask(d)).toBe('resave')
    expect(calls).toEqual(['save'])
    expect(storage.m[KEY_EVENT_ASK]).toBeUndefined()
  })
  test('a failing save never throws out of the re-save', async () => {
    const { d } = rig({ perm: { status: 'granted' }, store: { [KEY_EVENT_PUSH_ON]: 'u1' } })
    d.save.mockRejectedValue(new Error('offline'))
    await expect(resaveEventAddress(d)).resolves.toBe(false)
  })
})

describe('Settings path: the old general address comes off BEFORE Settings opens', () => {
  const blocked = { perm: { status: 'denied', canAskAgain: false }, offerNow: 'denied' }
  test('marker, hold, clearOld, then Settings (never the other way round)', async () => {
    const { d, calls, storage } = rig(blocked)
    let markerAtHold = null
    d.hold.mockImplementationOnce(async () => { markerAtHold = storage.m[KEY_EVENT_SETTINGS_PENDING]; calls.push('hold'); return async () => {} })
    await ask(d)
    expect(JSON.parse(markerAtHold)).toEqual({ before: 'denied', uid: 'u1' })   // written BEFORE the hold
    expect(calls.indexOf('clearOld')).toBeGreaterThan(calls.indexOf('hold'))
    expect(calls.indexOf('openSettings')).toBeGreaterThan(calls.indexOf('clearOld'))
  })
  test('clearOld fails: undone, Settings NOT opened, the person is told, the marker and the once-flag are gone', async () => {
    const { d, calls, storage, live } = rig({ ...blocked, clearOld: false })
    await ask(d)
    expect(calls).not.toContain('openSettings')
    expect(calls).toContain('undo'); expect(calls).toContain('failed')
    expect(live()).toBe('denied')
    expect(storage.m[KEY_EVENT_SETTINGS_PENDING]).toBeUndefined()
    expect(storage.m[KEY_EVENT_SETTINGS_SHOWN]).toBeUndefined()
    expect(d.log).not.toHaveBeenCalledWith(EVENT_ASK_EVENTS.settingsOpened)
  })
  test('a general yes landing while clearOld runs: nothing is undone over it, Settings is not opened', async () => {
    const { d, calls, storage } = rig({ ...blocked, onClearOld: ({ storage: st, offer }) => { st.m[KEY_DUTY_OFFER] = 'granted'; offer('granted') } })
    await ask(d)
    expect(storage.m[KEY_DUTY_OFFER]).toBe('granted')
    expect(calls).not.toContain('openSettings')
    expect(storage.m[KEY_EVENT_SETTINGS_PENDING]).toBeUndefined()
  })
})

describe('a general yes ends every pending event-only step', () => {
  const pending = { [KEY_EVENT_SETTINGS_PENDING]: JSON.stringify({ before: null, uid: 'u1' }) }
  test('left-over marker + stored offer is now a general yes ("Bildirimleri aç", second offer): dropped, no hold, no save, no yes stored', async () => {
    const { d, storage, calls } = rig({ perm: { status: 'granted' }, offerNow: 'granted', store: pending })
    expect(await resumeEventSettings(d)).toBe(false)
    expect(calls).toEqual([])
    expect(storage.m[KEY_EVENT_SETTINGS_PENDING]).toBeUndefined()
    expect(storage.m[KEY_EVENT_PUSH_ON]).toBeUndefined()
    expect(storage.m[KEY_DUTY_OFFER]).toBe('granted')
  })
  test('the live copy says granted before the storage write landed: same', async () => {
    const { d, calls } = rig({ perm: { status: 'granted' }, store: pending })
    d.offer.set('granted')
    await resumeEventSettings(d)
    expect(calls).toEqual([])
  })
  test('the general yes lands while clearOld is running: no yes stored, no save, marker dropped', async () => {
    const { d, storage, calls } = rig({ perm: { status: 'granted' }, store: pending, onClearOld: ({ storage: st, offer }) => { st.m[KEY_DUTY_OFFER] = 'granted'; offer('granted'); delete st.m[KEY_EVENT_SETTINGS_PENDING] } })
    expect(await resumeEventSettings(d)).toBe(false)
    expect(calls).not.toContain('save')
    expect(storage.m[KEY_EVENT_PUSH_ON]).toBeUndefined()
    expect(storage.m[KEY_DUTY_OFFER]).toBe('granted')
  })
  test('a marker the general yes removed while clearOld ran (offer text unchanged) also stops the save', async () => {
    const { d, storage, calls } = rig({ perm: { status: 'granted' }, store: pending, onClearOld: ({ storage: st }) => { delete st.m[KEY_EVENT_SETTINGS_PENDING] } })
    await resumeEventSettings(d)
    expect(calls).not.toContain('save'); expect(storage.m[KEY_EVENT_PUSH_ON]).toBeUndefined()
  })
  test('the phone\'s question: a general yes during it wins, nothing event-only is stored or saved', async () => {
    const { d, storage, calls } = rig({})
    d.request.mockImplementation(async () => { storage.m[KEY_DUTY_OFFER] = 'granted'; d.offer.set('granted'); return { status: 'granted' } })
    await ask(d)
    expect(calls).not.toContain('save')
    expect(storage.m[KEY_EVENT_PUSH_ON]).toBeUndefined()
    expect(storage.m[KEY_DUTY_OFFER]).toBe('granted')
  })
  test('a "no" after a general yes landed during the question does not overwrite that yes with the old offer', async () => {
    const { d, storage } = rig({ requestStatus: 'denied', offerNow: 'denied' })
    d.request.mockImplementation(async () => { storage.m[KEY_DUTY_OFFER] = 'granted'; d.offer.set('granted'); return { status: 'denied' } })
    await ask(d)
    expect(storage.m[KEY_DUTY_OFFER]).toBe('granted')
  })
})

describe('a kill mid-question', () => {
  test('the marker is on disk BEFORE the hold and the phone\'s question', async () => {
    const { d, storage } = rig({ offerNow: 'denied' })
    const seen = {}
    d.hold.mockImplementationOnce(async () => { seen.hold = storage.m[KEY_EVENT_ASK_PENDING]; return async () => {} })
    d.request.mockImplementationOnce(async () => { seen.request = storage.m[KEY_EVENT_ASK_PENDING]; return { status: 'granted' } })
    await ask(d)
    expect(JSON.parse(seen.hold)).toEqual({ before: 'denied', uid: 'u1' }); expect(seen.request).toBeDefined()
  })
  test('left over, no yes stored, phone not allowed: the old offer is restored', async () => {
    const { d, storage } = rig({ perm: { status: 'denied', canAskAgain: true }, offerNow: 'later', store: { [KEY_EVENT_ASK_PENDING]: JSON.stringify({ before: 'denied', uid: 'u1' }) } })
    await resumeEventSettings(d)
    expect(storage.m[KEY_DUTY_OFFER]).toBe('denied'); expect(storage.m[KEY_EVENT_ASK_PENDING]).toBeUndefined()
  })
  test('left over and the phone was granted during the kill: the event-only yes it was (never a general one)', async () => {
    const { d, storage, calls } = rig({ perm: { status: 'granted' }, offerNow: 'later', store: { [KEY_EVENT_ASK_PENDING]: JSON.stringify({ before: 'denied', uid: 'u1' }) } })
    await resumeEventSettings(d)
    expect(calls).toEqual(['hold', 'clearOld', 'save'])
    expect(storage.m[KEY_EVENT_PUSH_ON]).toBe('u1'); expect(storage.m[KEY_DUTY_OFFER]).toBe('later'); expect(storage.m[KEY_EVENT_ASK_PENDING]).toBeUndefined()
  })
  test('a question that is running right now is not mistaken for a left-over marker (the app went to the background)', async () => {
    const { d, storage } = rig({})
    let release
    d.request.mockImplementation(() => new Promise(r => { release = r }))
    const p = ask(d)
    await new Promise(r => setTimeout(r, 5))
    expect(storage.m[KEY_EVENT_ASK_PENDING]).toBeDefined()
    expect(await resumeEventSettings(d)).toBe(false)
    expect(storage.m[KEY_EVENT_ASK_PENDING]).toBeDefined()
    release({ status: 'denied' }); await p
  })
  test('left over although the yes is already stored: only the marker goes', async () => {
    const { d, storage, calls } = rig({ perm: { status: 'granted' }, store: { [KEY_EVENT_ASK_PENDING]: JSON.stringify({ before: null, uid: 'u1' }), [KEY_EVENT_PUSH_ON]: 'u1' } })
    await resumeEventSettings(d)
    expect(calls).toEqual([]); expect(storage.m[KEY_EVENT_ASK_PENDING]).toBeUndefined()
  })
})

describe('returning from Settings without enabling', () => {
  const back = (before, perm = { status: 'denied', canAskAgain: false }) => rig({ perm, offerNow: 'later', store: { [KEY_EVENT_SETTINGS_PENDING]: JSON.stringify({ before, uid: 'u1' }) } })
  test.each([null, 'denied', 'later'])('before = %p: the hold and the marker STAY', async before => {
    const { d, storage } = back(before)
    await resumeEventSettings(d)
    expect(storage.m[KEY_DUTY_OFFER]).toBe('later'); expect(storage.m[KEY_EVENT_SETTINGS_PENDING]).toBeDefined()
  })
  test('before = a real general yes: the hold STAYS too (the person had notifications off; the duty offer / inbox button still give the general yes)', async () => {
    const { d, storage } = back('granted')
    await resumeEventSettings(d)
    expect(storage.m[KEY_DUTY_OFFER]).toBe('later'); expect(storage.m[KEY_EVENT_SETTINGS_PENDING]).toBeDefined()
  })
  test('the held phone is allowed later (a second return, or a launch): event-only is saved then', async () => {
    const first = back(null)
    await resumeEventSettings(first.d)
    first.d.getPerm.mockResolvedValue({ status: 'granted' })
    expect(await resumeEventSettings(first.d)).toBe(true)
    expect(first.storage.m[KEY_EVENT_PUSH_ON]).toBe('u1')
  })
  test('a general yes while it was held: the marker is dropped and nothing event-only happens', async () => {
    const first = back(null)
    await resumeEventSettings(first.d)
    first.storage.m[KEY_DUTY_OFFER] = 'granted'
    first.d.getPerm.mockResolvedValue({ status: 'granted' })
    expect(await resumeEventSettings(first.d)).toBe(false)
    expect(first.d.save).not.toHaveBeenCalled(); expect(first.storage.m[KEY_EVENT_SETTINGS_PENDING]).toBeUndefined()
  })
  test('what it does to the second offer (decideReoffer): "existing" becomes "later", the direct branch still wins with its 24 h wait', () => {
    const { decideReoffer, DIRECT_DENIED } = require('../utils/onboardingState')
    const perm = { status: 'denied', canAskAgain: true }
    const base = { reoffer: null, onboarded: 'true', fromPush: false, canRender: true, perm, now: NOW, deniedOnce: false }
    expect(decideReoffer({ ...base, offer: null })).toBe('existing')
    expect(decideReoffer({ ...base, offer: 'later' })).toBe('later')
    const direct = { state: DIRECT_DENIED, at: NOW - 25 * H }
    expect(decideReoffer({ ...base, offer: 'later', direct })).toBe('direct')
    expect(decideReoffer({ ...base, offer: 'later', direct: { ...direct, at: NOW - H } })).toBeNull()
  })
})

describe('the stored yes belongs to its account', () => {
  test('another account on the phone is not saved silently', async () => {
    const { d, calls } = rig({ perm: { status: 'granted' }, uid: 'u2', store: { [KEY_EVENT_PUSH_ON]: 'u1' } })
    expect(await resaveEventAddress(d)).toBe(false)
    expect(calls).toEqual([])
  })
  test('another account\'s "Gidiyorum" is asked, not re-saved', async () => {
    const { d, calls } = rig({ perm: { status: 'granted' }, uid: 'u2', store: { [KEY_EVENT_PUSH_ON]: 'u1' } })
    expect(await ask(d)).toBe('ask')
    expect(calls[0]).toBe('show:eventAsk')
  })
  test('no signed-in account: nothing', async () => {
    const { d, calls } = rig({ perm: { status: 'granted' }, uid: null, store: { [KEY_EVENT_PUSH_ON]: 'u1' } })
    expect(await resaveEventAddress(d)).toBe(false); expect(await ask(d)).toBeNull(); expect(calls).toEqual([])
  })
})

describe('Android: one swipe-away is not "blocked"', () => {
  const base = { on: false, perm: { status: 'denied', canAskAgain: false }, offer: 'later', hasGeneralToken: false, ask: { n: 0, last: 0 }, settingsShown: false, start: IN_5H, now: NOW }
  test('android, canAskAgain false, never refused: the ask; refused before: the Settings message; iOS: the Settings message', () => {
    expect(decideEventAsk({ ...base, os: 'android', osVersion: 33, deniedOnce: false })).toBe('ask')
    expect(decideEventAsk({ ...base, os: 'android', osVersion: 33, deniedOnce: true })).toBe('settings')
    expect(decideEventAsk({ ...base, os: 'ios', osVersion: 17, deniedOnce: false })).toBe('settings')
  })
  test('the flow asks wasDeniedOnce only for a phone that says it cannot ask, and shows the ASK to a swiped-away Android phone', async () => {
    const swiped = rig({ perm: { status: 'denied', canAskAgain: false }, os: 'android', deniedOnce: false, choice: 'later' })
    expect(await ask(swiped.d)).toBe('ask')
    expect(swiped.calls[0]).toBe('show:eventAsk')
    const refused = rig({ perm: { status: 'denied', canAskAgain: false }, os: 'android', deniedOnce: true, choice: 'later' })
    expect(await ask(refused.d)).toBe('settings')
    const can = rig({ os: 'android', choice: 'later' })
    await ask(can.d)
    expect(can.d.deniedOnce).not.toHaveBeenCalled()
  })
})

describe('the last look before save_event_push', () => {
  test('a general yes stored or live: the save must not run; otherwise it may', async () => {
    const st = memStorage()
    expect(await eventOnlyHolds({ storage: st, offer: { get: () => 'later' } })).toBe(true)
    st.m[KEY_DUTY_OFFER] = 'granted'
    expect(await eventOnlyHolds({ storage: st, offer: { get: () => 'later' } })).toBe(false)
    delete st.m[KEY_DUTY_OFFER]
    expect(await eventOnlyHolds({ storage: st, offer: { get: () => 'granted' } })).toBe(false)
  })
})

describe('Android 12 and older: no question exists', () => {
  const base = { on: false, perm: { status: 'denied', canAskAgain: false }, offer: 'later', hasGeneralToken: false, ask: { n: 0, last: 0 }, settingsShown: false, start: IN_5H, now: NOW, deniedOnce: false, os: 'android' }
  test('canAskAgain false is the Settings sheet below 33, the ask at 33 and above, whatever the version says on iOS', () => {
    expect(decideEventAsk({ ...base, osVersion: 31 })).toBe('settings')
    expect(decideEventAsk({ ...base, osVersion: 32 })).toBe('settings')
    expect(decideEventAsk({ ...base, osVersion: 33 })).toBe('ask')
    expect(decideEventAsk({ ...base, os: 'ios', osVersion: 33 })).toBe('settings')
  })
})

describe('pending markers carry the account', () => {
  test('a marker written by another account is dropped, not acted on', async () => {
    const { d, storage, calls } = rig({ perm: { status: 'granted' }, uid: 'u2', store: { [KEY_EVENT_SETTINGS_PENDING]: JSON.stringify({ before: null, uid: 'u1' }) } })
    expect(await resumeEventSettings(d)).toBe(false)
    expect(calls).toEqual([]); expect(storage.m[KEY_EVENT_SETTINGS_PENDING]).toBeUndefined(); expect(storage.m[KEY_EVENT_PUSH_ON]).toBeUndefined()
  })
  test('an unbound (old-style) marker is dropped too', async () => {
    const { d, storage, calls } = rig({ perm: { status: 'granted' }, store: { [KEY_EVENT_ASK_PENDING]: JSON.stringify({ before: null }) } })
    await resumeEventSettings(d)
    expect(calls).toEqual([]); expect(storage.m[KEY_EVENT_ASK_PENDING]).toBeUndefined()
  })
  test('both markers are written with the account id', async () => {
    const q = rig({}); let seen
    q.d.hold.mockImplementationOnce(async () => { seen = q.storage.m[KEY_EVENT_ASK_PENDING]; return async () => {} })
    await ask(q.d)
    expect(JSON.parse(seen).uid).toBe('u1')
    const sx = rig({ perm: { status: 'denied', canAskAgain: false }, deniedOnce: true, os: 'android' }); let seen2
    sx.d.hold.mockImplementationOnce(async () => { seen2 = sx.storage.m[KEY_EVENT_SETTINGS_PENDING]; return async () => {} })
    await ask(sx.d)
    expect(JSON.parse(seen2).uid).toBe('u1')
  })
})

describe('Settings marker left over after a kill between marker, hold and clearOld', () => {
  const mk = before => ({ [KEY_EVENT_SETTINGS_PENDING]: JSON.stringify({ before, uid: 'u1' }) })
  const blocked = { status: 'denied', canAskAgain: false }
  test.each([null, 'denied'])('hold never ran (stored offer is still %p): held again and the old address taken off again; marker stays', async before => {
    const { d, storage, calls } = rig({ perm: blocked, offerNow: before, store: mk(before) })
    await resumeEventSettings(d)
    expect(calls).toEqual(['hold', 'clearOld'])
    expect(storage.m[KEY_DUTY_OFFER]).toBe('later'); expect(storage.m[KEY_EVENT_SETTINGS_PENDING]).toBeDefined()
  })
  test('held but clearOld may not have finished (offer already later): clearOld again, no second hold', async () => {
    const { d, calls } = rig({ perm: blocked, offerNow: 'later', store: mk(null) })
    await resumeEventSettings(d)
    expect(calls).toEqual(['clearOld'])
  })
  test('before = granted and still stored as granted with the marker present is read as a general yes: dropped, never overridden', async () => {
    const { d, storage, calls } = rig({ perm: blocked, offerNow: 'granted', store: mk('granted') })
    await resumeEventSettings(d)
    expect(calls).toEqual([]); expect(storage.m[KEY_DUTY_OFFER]).toBe('granted'); expect(storage.m[KEY_EVENT_SETTINGS_PENDING]).toBeUndefined()
  })
  test('a general yes given since (marker removal failed): same, dropped', async () => {
    const { d, storage, calls } = rig({ perm: blocked, offerNow: 'granted', store: mk(null) })
    await resumeEventSettings(d)
    expect(calls).toEqual([]); expect(storage.m[KEY_EVENT_SETTINGS_PENDING]).toBeUndefined()
  })
})

describe('a refused question ends a left-over Settings marker', () => {
  test('refused: the Settings marker goes with it; a yes or an unasked question leaves nothing to drop', async () => {
    const { d, storage } = rig({ requestStatus: 'denied', store: { [KEY_EVENT_SETTINGS_PENDING]: JSON.stringify({ before: null, uid: 'u1' }) } })
    await ask(d)
    expect(storage.m[KEY_EVENT_SETTINGS_PENDING]).toBeUndefined()
  })
  test('the phone was never asked (old address could not come off): the marker stays', async () => {
    const { d, storage } = rig({ clearOld: false, store: { [KEY_EVENT_SETTINGS_PENDING]: JSON.stringify({ before: null, uid: 'u1' }) } })
    await ask(d)
    expect(storage.m[KEY_EVENT_SETTINGS_PENDING]).toBeDefined()
  })
})

describe('a screen that could not be drawn (nohost) uses nothing up', () => {
  test('the ask: the count goes back (none stored: none; one stored: that one), nothing logged as shown', async () => {
    const a = rig({ choice: 'nohost' })
    await ask(a.d)
    expect(a.storage.m[KEY_EVENT_ASK]).toBeUndefined()
    expect(a.d.log).not.toHaveBeenCalled()
    const prior = JSON.stringify({ n: 1, last: NOW - 9 * D })
    const b = rig({ choice: 'nohost', store: { [KEY_EVENT_ASK]: prior } })
    await ask(b.d)
    expect(b.storage.m[KEY_EVENT_ASK]).toBe(prior)
    expect(b.d.log).not.toHaveBeenCalled()
  })
  test('the Settings message: the once-only flag goes back and settings_shown is not logged', async () => {
    const { d, storage, calls } = rig({ perm: { status: 'denied', canAskAgain: false }, choice: 'nohost' })
    expect(await ask(d)).toBe('settings')
    expect(storage.m[KEY_EVENT_SETTINGS_SHOWN]).toBeUndefined()
    expect(d.log).not.toHaveBeenCalled()
    expect(calls).toEqual(['show:eventSettings'])
  })
  test('both are still written BEFORE the screen shows (a kill on it)', async () => {
    const q = rig({}); let seen
    q.d.show.mockImplementation(async () => { seen = q.storage.m[KEY_EVENT_ASK]; return 'later' })
    await ask(q.d); expect(seen).toBeDefined()
    const s = rig({ perm: { status: 'denied', canAskAgain: false }, choice: 'later' }); let seen2
    s.d.show.mockImplementation(async () => { seen2 = s.storage.m[KEY_EVENT_SETTINGS_SHOWN]; return 'later' })
    await ask(s.d); expect(seen2).toBe('true')
  })
})
