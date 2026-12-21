// The whole state table of the event ask, driven through the REAL functions (utils/eventAsk.js) with fake native pieces:
// stored offer before (none / denied / later / granted) x path (the phone's question / the Settings sheet) x what happens.
// For every row: the stored offer, the event yes, any pending marker, whether the event address was saved, and whether the NEXT LAUNCH would register the
// phone for every push (it must never: no row of this table may end with a general registration, and none may end with a general yes).
const { launchMayRegisterPush } = require('../utils/onboardingState')
const K = require('../utils/eventAsk')

const NOW = new Date(2026, 11, 22, 12, 0, 0).getTime()
const START = new Date(NOW + 5 * 3600 * 1000).toISOString()
const UID = 'u1'
const DENIED_ASKABLE = { status: 'denied', canAskAgain: true }
const BLOCKED = { status: 'denied', canAskAgain: false }
const GRANTED = { status: 'granted', canAskAgain: true }

// One phone: storage, permission and the order of events. Each "launch" is a fresh copy of the module (its own in-flight flag), the storage survives.
function phone(before, perm) {
  const m = {}
  if (before != null) m['@trnc_duty_offer'] = before
  let live = before ?? null
  let permNow = perm
  const calls = []
  const storage = {
    m,
    getItem: async k => (k in m ? m[k] : null),
    setItem: async (k, v) => { m[k] = v },
    removeItem: async k => { delete m[k] },
    multiGet: async ks => ks.map(k => [k, k in m ? m[k] : null]),
  }
  const mkDeps = (mod, o = {}) => ({
    storage, now: () => NOW, uid: () => UID, os: 'android', osVersion: 33, log: () => {}, canSave: () => true,
    offer: { get: () => live, set: v => { live = v } },
    getPerm: async () => permNow,
    getOffer: async () => (('@trnc_duty_offer' in m) ? m['@trnc_duty_offer'] : null),
    deniedOnce: async () => false,
    hasGeneralToken: async () => false,
    show: async () => 'continue',
    hold: async () => {
      const was = live
      m['@trnc_duty_offer'] = 'later'; live = 'later'
      return async () => { live = was; if (was == null) delete m['@trnc_duty_offer']; else m['@trnc_duty_offer'] = was }
    },
    clearOld: async () => { calls.push('clearOld'); return o.clearOld !== false },
    request: async () => { calls.push('request'); return o.request ? o.request() : { status: 'granted' } },
    save: async () => { calls.push('save'); return true },
    openSettings: async () => { calls.push('openSettings') },
    failed: () => { calls.push('failed') },
    ...o.deps,
  })
  const fresh = () => { let mod; jest.isolateModules(() => { mod = require('../utils/eventAsk') }); return mod }
  return { m, calls, setPerm: p => { permNow = p }, deps: o => mkDeps(null, o), fresh, offer: () => ('@trnc_duty_offer' in m ? m['@trnc_duty_offer'] : null), permNow: () => permNow }
}

async function launch(p) {   // the next launch: resume a marker, silent re-save, then what the registration effect would do
  const mod = p.fresh()
  const d = p.deps({})
  await mod.resumeEventSettings(d)
  await mod.resaveEventAddress(d)
  return { registersGenerally: p.permNow().status === 'granted' && launchMayRegisterPush(p.offer()) }
}

const BEFORES = [null, 'denied', 'later', 'granted']
const summary = p => ({ offer: p.offer(), yes: p.m[K.KEY_EVENT_PUSH_ON] ?? null, marker: !!(p.m[K.KEY_EVENT_SETTINGS_PENDING] || p.m[K.KEY_EVENT_ASK_PENDING]), saved: p.calls.includes('save') })

describe.each(BEFORES)('state table, offer before = %p', before => {
  const ONLY = { offer: 'later', yes: UID, marker: false, saved: true }
  const REST = { offer: before, yes: null, marker: false, saved: false }

  describe('the phone\'s question', () => {
    const go = async (request) => {
      const p = phone(before, DENIED_ASKABLE)
      await p.fresh().askEventReminders(p.deps({ request: () => request(p) }), { startDate: START })
      return p
    }
    test('allowed: event-only, no general registration at the next launch', async () => {
      const p = await go(async q => { q.setPerm(GRANTED); return GRANTED })
      expect(summary(p)).toEqual(ONLY)
      expect((await launch(p)).registersGenerally).toBe(false)
    })
    test('refused: everything put back, nothing saved', async () => {
      const p = await go(async () => DENIED_ASKABLE)
      expect(summary(p)).toEqual(REST)
      expect((await launch(p)).registersGenerally).toBe(false)
    })
    test('swiped away (canAskAgain false, no answer): treated as no, put back', async () => {
      const p = await go(async () => BLOCKED)
      expect(summary(p)).toEqual(REST)
    })
    test('killed on the question, still not allowed at the next launch: the old offer comes back', async () => {
      const p = phone(before, DENIED_ASKABLE)
      void p.fresh().askEventReminders(p.deps({ request: () => new Promise(() => {}) }), { startDate: START })   // never answers
      await new Promise(r => setTimeout(r, 20))
      expect(p.m[K.KEY_EVENT_ASK_PENDING]).toBeDefined()
      const l = await launch(p)
      expect(summary(p)).toEqual(REST)
      expect(l.registersGenerally).toBe(false)
    })
    test('killed on the question and the phone was allowed meanwhile: the event-only yes it was, never a general one', async () => {
      const p = phone(before, DENIED_ASKABLE)
      void p.fresh().askEventReminders(p.deps({ request: () => new Promise(() => {}) }), { startDate: START })
      await new Promise(r => setTimeout(r, 20))
      p.setPerm(GRANTED)
      const l = await launch(p)
      expect(summary(p)).toEqual(ONLY)
      expect(l.registersGenerally).toBe(false)
    })
  })

  describe('the Settings sheet (blocked phone)', () => {
    const open = async (o = {}) => {
      const p = phone(before, BLOCKED)
      await p.fresh().askEventReminders(p.deps({ ...o, deps: { deniedOnce: async () => true } }), { startDate: START })
      return p
    }
    test('Settings opens only after the old address is off and the hold is on; nothing yet saved', async () => {
      const p = await open()
      expect(p.calls).toEqual(['clearOld', 'openSettings'])
      expect(summary(p)).toEqual({ offer: 'later', yes: null, marker: true, saved: false })
    })
    test('enabled on the return: event-only (also for a real general yes before), next launch does not register generally', async () => {
      const p = await open()
      p.setPerm(GRANTED)
      await p.fresh().resumeEventSettings(p.deps({}))
      expect(summary(p)).toEqual({ ...ONLY, saved: true })
      expect((await launch(p)).registersGenerally).toBe(false)
    })
    test('returned without enabling: the hold and the marker stay (whatever it was before)', async () => {
      const p = await open()
      await p.fresh().resumeEventSettings(p.deps({}))
      expect(summary(p)).toEqual({ offer: 'later', yes: null, marker: true, saved: false })
      expect((await launch(p)).registersGenerally).toBe(false)
    })
    test('first return without enabling, second trip enabling: event-only; the next launch does not register generally', async () => {
      const p = await open()
      await p.fresh().resumeEventSettings(p.deps({}))
      p.setPerm(GRANTED)
      await p.fresh().resumeEventSettings(p.deps({}))
      expect(summary(p)).toEqual({ ...ONLY, saved: true })
      expect((await launch(p)).registersGenerally).toBe(false)
    })
    test('killed while in Settings, not allowed at the next launch: the hold stays', async () => {
      const p = await open()
      const l = await launch(p)
      expect(summary(p)).toEqual({ offer: 'later', yes: null, marker: true, saved: false })
      expect(l.registersGenerally).toBe(false)
    })
    test('killed while in Settings and allowed at the next launch: event-only', async () => {
      const p = await open()
      p.setPerm(GRANTED)
      const l = await launch(p)
      expect(summary(p)).toEqual({ ...ONLY, saved: true })
      expect(l.registersGenerally).toBe(false)
    })
    test('the old address cannot be taken off: Settings never opens, everything put back, the person is told', async () => {
      const p = await open({ clearOld: false })
      expect(p.calls).toEqual(['clearOld', 'failed'])
      expect(summary(p)).toEqual(REST)
    })
  })
})

describe('allowed phone that said "Şimdi değil" (offer later, no general address): the question path reads the state', () => {
  test('yes: event-only; the next launch does not register generally', async () => {
    const p = phone('later', GRANTED)
    await p.fresh().askEventReminders(p.deps({}), { startDate: START })
    expect(summary(p)).toEqual({ offer: 'later', yes: UID, marker: false, saved: true })
    expect((await launch(p)).registersGenerally).toBe(false)
  })
})

describe('Android 12 and older never show a question: a phone with notifications off gets the Settings sheet', () => {
  test('canAskAgain false, never refused, Android 12: settings; Android 13: the ask', () => {
    const base = { on: false, perm: BLOCKED, offer: 'later', hasGeneralToken: false, ask: { n: 0, last: 0 }, settingsShown: false, start: NOW + 5 * 3600 * 1000, now: NOW, deniedOnce: false, os: 'android' }
    expect(K.decideEventAsk({ ...base, osVersion: 32 })).toBe('settings')
    expect(K.decideEventAsk({ ...base, osVersion: 33 })).toBe('ask')
  })
})
