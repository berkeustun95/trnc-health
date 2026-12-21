// utils/directPushAsk.js: Android 13+ Screen 2 asks the phone's own notification question. A fake storage and fake
// phone; `calls` records the order of everything that touches the outside world.
const { createDirectPushAsk, refreshAnswer } = require('../utils/directPushAsk')
const S = require('../utils/onboardingState')

const GRANTED = { status: 'granted', canAskAgain: true }
const REFUSED = { status: 'denied', canAskAgain: true }
const CLOSED = { status: 'denied', canAskAgain: false }
const NEVER = { status: 'denied', canAskAgain: true }   // Android 13+, never asked: also 'denied' + canAskAgain true

function fakeStorage(initial = {}, { failSet = [], failMulti = false, failGet = false } = {}, calls = []) {
  const data = { ...initial }
  return {
    data,
    getItem: async k => { if (failGet) throw new Error('read'); return k in data ? data[k] : null },
    setItem: async (k, v) => { calls.push(`set ${k}`); if (failSet.includes(k)) throw new Error('write'); data[k] = v },
    multiSet: async pairs => { calls.push(`multiSet ${pairs.map(p => p[0]).join('+')}`); if (failMulti) throw new Error('write'); for (const [k, v] of pairs) data[k] = v },
  }
}

function rig({ storage, perm = NEVER, answer = GRANTED, requestError = false, getPermError = false, at = 1000, deniedBefore = false } = {}) {
  const calls = []
  const st = storage || fakeStorage({}, {}, calls)
  if (storage) { /* caller built it with its own calls array */ }
  const logs = []
  const marks = []
  const offers = []
  let permNow = perm
  const denied = []
  const deps = {
    storage: st,
    getPerm: async () => { calls.push('getPerm'); if (getPermError) throw new Error('perm'); return permNow },
    prepare: jest.fn(async () => { calls.push('prepare') }),
    request: jest.fn(async () => { calls.push('request'); if (requestError) throw new Error('native'); permNow = answer; return answer }),
    deniedOnce: jest.fn(async () => { calls.push('deniedOnce'); return deniedBefore }),
    markDenied: jest.fn(async () => { calls.push('markDenied'); denied.push(true) }),
    register: jest.fn(async () => { calls.push('register') }),
    onMarker: m => marks.push(m),
    onOffer: o => offers.push(o),
    log: e => { calls.push(`log ${e}`); logs.push(e) },
    now: () => at,
  }
  return { asker: createDirectPushAsk(deps), deps, calls, logs, marks, offers, st, denied, setPerm: p => { permNow = p } }
}
const marker = st => JSON.parse(st.data[S.KEY_DIRECT])

describe('ask(): order', () => {
  test('channel, then the marker is written and awaited, then direct_shown, then the phone is asked', async () => {
    const r = rig()
    expect(await r.asker.open()).toBe('ask')
    r.calls.length = 0
    await r.asker.ask()
    const i = k => r.calls.indexOf(k)
    expect(r.calls.slice(0, 5)).toEqual(['prepare', 'deniedOnce', `set ${S.KEY_DIRECT}`, 'log direct_shown', 'request'])
    expect(i('prepare')).toBeLessThan(i(`set ${S.KEY_DIRECT}`))
    expect(r.marks[0]).toEqual({ state: 'asking', at: 1000, before: false })
  })
  test('a request that is slow still sees the marker on disk', async () => {
    const r = rig()
    let seen
    r.deps.request.mockImplementation(async () => { seen = marker(r.st); return GRANTED })
    await r.asker.ask()
    expect(seen).toEqual({ state: 'asking', at: 1000, before: false })
  })
  test('the answer is stored (marker + duty offer in one write) BEFORE any token work, and ask() does not wait for the token', async () => {
    const r = rig()
    let finishRegister
    r.deps.register.mockImplementation(() => { r.calls.push('register'); return new Promise(res => { finishRegister = res }) })
    const answer = await r.asker.ask()   // resolves although register() never finishes
    expect(answer).toBe('granted')
    const multi = r.calls.indexOf(`multiSet ${S.KEY_DIRECT}+${S.KEY_DUTY_OFFER}`)
    expect(multi).toBeGreaterThan(r.calls.indexOf('request'))
    expect(multi).toBeLessThan(r.calls.indexOf('log direct_granted'))
    await Promise.resolve()
    expect(r.deps.register).toHaveBeenCalledTimes(1)
    expect(r.calls.indexOf('register')).toBeGreaterThan(multi)
    expect(r.st.data[S.KEY_DUTY_OFFER]).toBe('granted')
    finishRegister()
  })
  test('a failing register never touches the answer', async () => {
    const r = rig()
    r.deps.register.mockRejectedValue(new Error('offline'))
    expect(await r.asker.ask()).toBe('granted')
    expect(marker(r.st).state).toBe('granted')
  })
})

describe('ask(): each answer', () => {
  test.each([
    [GRANTED, 'granted', 'granted', 'direct_granted', 1],
    [REFUSED, 'denied', 'denied', 'direct_denied', 0],
    [CLOSED, 'dismissed', 'denied', 'direct_dismissed', 0],   // a dismissal is stored as a no
  ])('%j -> %s', async (perm, answer, offer, event, registers) => {
    const r = rig({ answer: perm })
    expect(await r.asker.ask()).toBe(answer)
    expect(marker(r.st)).toEqual({ state: answer, at: 1000, before: false })
    expect(r.st.data[S.KEY_DUTY_OFFER]).toBe(offer)
    expect(r.logs).toEqual(['direct_shown', event])
    expect(r.offers).toEqual([offer])
    expect(r.marks.map(m => m.state)).toEqual(['asking', answer])
    await Promise.resolve()
    expect(r.deps.register).toHaveBeenCalledTimes(registers)
  })
  test('no offer_* event is ever logged', async () => {
    const r = rig()
    await r.asker.ask()
    expect(r.logs.filter(e => e.startsWith('offer_'))).toEqual([])
  })
})

describe('ask(): one question per process', () => {
  test('two callers (a remount) get the same promise and ONE request, one shown, one answer', async () => {
    const r = rig()
    const a = r.asker.ask()
    const b = r.asker.ask()
    expect(a).toBe(b)
    expect(await a).toBe('granted')
    expect(r.deps.request).toHaveBeenCalledTimes(1)
    expect(r.logs).toEqual(['direct_shown', 'direct_granted'])
  })
  test('open() while a question runs says so (the new screen joins it)', async () => {
    const r = rig()
    let release
    r.deps.request.mockImplementation(() => new Promise(res => { release = () => res(GRANTED) }))
    const p = r.asker.ask()
    await new Promise(res => setImmediate(res))
    expect(await r.asker.open()).toBe('running')
    expect(r.asker.ask()).toBe(p)
    release()
    expect(await p).toBe('granted')
  })
  test('after the answer, ask() and open() return it without asking again', async () => {
    const r = rig()
    await r.asker.ask()
    expect(await r.asker.ask()).toBe('granted')
    expect(await r.asker.open()).toBe('granted')
    expect(r.deps.request).toHaveBeenCalledTimes(1)
    expect(r.logs).toHaveLength(2)
  })
})

describe('ask(): the marker cannot be written', () => {
  test('no request, nothing counted, nothing stored, answer blocked', async () => {
    const calls = []
    const r = rig({ storage: fakeStorage({}, { failSet: [S.KEY_DIRECT] }, calls) })
    expect(await r.asker.ask()).toBe('blocked')
    expect(r.deps.request).not.toHaveBeenCalled()
    expect(r.logs).toEqual([])
    expect(r.marks).toEqual([])
    expect(r.deps.register).not.toHaveBeenCalled()
    expect(r.st.data[S.KEY_DIRECT]).toBeUndefined()
  })
})

describe('ask(): the answer cannot be stored', () => {
  test('the answer still goes on, but is not counted until the next open() resolves it, then counted once', async () => {
    const st = fakeStorage({}, { failMulti: true })
    const r = rig({ storage: st })
    expect(await r.asker.ask()).toBe('granted')
    expect(r.logs).toEqual(['direct_shown'])
    expect(marker(st).state).toBe('asking')
    // next launch
    st.multiSet = async pairs => { for (const [k, v] of pairs) st.data[k] = v }
    const again = rig({ storage: st, perm: GRANTED })
    expect(await again.asker.open()).toBe('granted')
    expect(again.logs).toEqual(['direct_granted'])
  })
})

describe('ask(): the answer is stored with one retry', () => {
  test('the first multiSet fails, the second lands: stored and counted once', async () => {
    const st = fakeStorage()
    const real = st.multiSet
    let n = 0
    st.multiSet = async pairs => { n++; if (n === 1) throw new Error('write'); return real(pairs) }
    const r = rig({ storage: st })
    expect(await r.asker.ask()).toBe('granted')
    expect(n).toBe(2)
    expect(marker(st).state).toBe('granted')
    expect(st.data[S.KEY_DUTY_OFFER]).toBe('granted')
    expect(r.logs).toEqual(['direct_shown', 'direct_granted'])
  })
  test('both fail: tried twice, not counted', async () => {
    const st = fakeStorage()
    let n = 0
    st.multiSet = async () => { n++; throw new Error('write') }
    const r = rig({ storage: st })
    await r.asker.ask()
    expect(n).toBe(2)
    expect(r.logs).toEqual(['direct_shown'])
  })
})

describe('recover(): the permission callback was lost', () => {
  function stuckRig(over) {
    const r = rig(over)
    let late
    r.deps.request.mockImplementation(() => new Promise(res => { late = res }))
    return { ...r, late: p => late(p) }
  }
  test.each([[GRANTED, 'granted'], [REFUSED, 'denied'], [CLOSED, 'dismissed']])('reads the phone once and settles from it: %j -> %s', async (perm, answer) => {
    const r = stuckRig()
    const p = r.asker.ask()
    await new Promise(res => setImmediate(res))
    r.setPerm(perm)
    await r.asker.recover()
    expect(await p).toBe(answer)
    expect(marker(r.st).state).toBe(answer)
    expect(r.logs).toEqual(['direct_shown', `direct_${answer}`])
    expect(r.offers).toEqual([answer === 'granted' ? 'granted' : 'denied'])
    expect(r.deps.register).toHaveBeenCalledTimes(answer === 'granted' ? 1 : 0)
    expect(r.denied).toHaveLength(answer === 'denied' ? 1 : 0)
  })
  test('a late real result is ignored: nothing counted or written twice', async () => {
    const r = stuckRig()
    const p = r.asker.ask()
    await new Promise(res => setImmediate(res))
    r.setPerm(REFUSED)
    await r.asker.recover()
    expect(await p).toBe('denied')
    r.late(GRANTED)
    await new Promise(res => setImmediate(res))
    expect(marker(r.st).state).toBe('denied')
    expect(r.logs).toEqual(['direct_shown', 'direct_denied'])
    expect(r.deps.register).not.toHaveBeenCalled()
    expect(await r.asker.ask()).toBe('denied')
  })
  test('nothing running, an unreadable permission, or an answer already in: recover() does nothing', async () => {
    const idle = rig()
    await idle.asker.recover()
    expect(idle.logs).toEqual([])
    const bad = stuckRig({ getPermError: true })
    const p = bad.asker.ask()
    await new Promise(res => setImmediate(res))
    await bad.asker.recover()
    expect(bad.logs).toEqual(['direct_shown'])
    bad.late(GRANTED)
    expect(await p).toBe('granted')
    await bad.asker.recover()
    expect(bad.logs).toEqual(['direct_shown', 'direct_granted'])
  })
})

describe('ask(): the request throws', () => {
  test.each([[GRANTED, 'granted'], [REFUSED, 'denied'], [CLOSED, 'dismissed']])('re-reads the permission: %j -> %s', async (perm, answer) => {
    const r = rig({ requestError: true, perm })
    expect(await r.asker.ask()).toBe(answer)
    expect(marker(r.st).state).toBe(answer)
    expect(r.logs).toEqual(['direct_shown', `direct_${answer}`])
  })
  test('and when the permission cannot be read either: blocked, marker stays asking for the next open()', async () => {
    const r = rig({ requestError: true, getPermError: true })
    expect(await r.asker.ask()).toBe('blocked')
    expect(marker(r.st).state).toBe('asking')
    expect(r.logs).toEqual(['direct_shown'])
  })
})

describe('open(): killed on the dialog, relaunch', () => {
  const killed = (at = 5000) => fakeStorage({ [S.KEY_DIRECT]: JSON.stringify({ state: 'asking', at }) })

  test.each([
    [GRANTED, 'granted', 'granted'],
    [REFUSED, 'denied', 'denied'],
    [CLOSED, 'dismissed', 'denied'],
  ])('permission %j -> %s, stored at once with its original time, counted once, never asked again', async (perm, answer, offer) => {
    const st = killed(5000)
    const r = rig({ storage: st, perm, at: 999999 })
    expect(await r.asker.open()).toBe(answer)
    expect(marker(st)).toEqual({ state: answer, at: 5000, before: false })
    expect(st.data[S.KEY_DUTY_OFFER]).toBe(offer)
    expect(r.logs).toEqual([`direct_${answer}`])   // shown was counted before the kill
    expect(r.deps.request).not.toHaveBeenCalled()
    expect(r.deps.prepare).not.toHaveBeenCalled()
    // the screen mounting again, or a second launch: same answer, no second count
    expect(await r.asker.open()).toBe(answer)
    const next = rig({ storage: st, perm })
    expect(await next.asker.open()).toBe(answer)
    expect(next.logs).toEqual([])
    expect(next.deps.request).not.toHaveBeenCalled()
  })
  test('two open() calls at once resolve and count once', async () => {
    const st = killed()
    const r = rig({ storage: st, perm: REFUSED })
    const [a, b] = await Promise.all([r.asker.open(), r.asker.open()])
    expect([a, b]).toEqual(['denied', 'denied'])
    expect(r.logs).toEqual(['direct_denied'])
  })
  test('an unreadable permission leaves the marker asking and says blocked', async () => {
    const st = killed()
    const r = rig({ storage: st, getPermError: true })
    expect(await r.asker.open()).toBe('blocked')
    expect(marker(st).state).toBe('asking')
    expect(r.logs).toEqual([])
  })
})

describe('open(): no marker, or a final one', () => {
  test.each(['granted', 'denied', 'dismissed'])('a stored %s is the answer; nothing is asked, written or counted', async state => {
    const st = fakeStorage({ [S.KEY_DIRECT]: JSON.stringify({ state, at: 1 }) })
    const r = rig({ storage: st, perm: state === 'granted' ? GRANTED : CLOSED })
    expect(await r.asker.open()).toBe(state)
    expect(r.logs).toEqual([])
    expect(r.deps.request).not.toHaveBeenCalled()
    expect(Object.keys(st.data)).toEqual([S.KEY_DIRECT])
  })
  test('a stored answer follows what the phone says now, nothing counted or written', async () => {
    const st = fakeStorage({ [S.KEY_DIRECT]: JSON.stringify({ state: 'denied', at: 1 }) })
    const r = rig({ storage: st, perm: GRANTED })
    expect(await r.asker.open()).toBe('granted')
    const st2 = fakeStorage({ [S.KEY_DIRECT]: JSON.stringify({ state: 'granted', at: 1 }) })
    expect(await rig({ storage: st2, perm: CLOSED }).asker.open()).toBe('denied')
    expect(r.logs).toEqual([])
    expect(JSON.parse(st.data[S.KEY_DIRECT]).state).toBe('denied')
    expect(Object.keys(st.data)).toEqual([S.KEY_DIRECT])
    expect(r.offers).toEqual([])
  })
  test('already granted (Android 12 style default) -> already, nothing counted or written', async () => {
    const r = rig({ perm: GRANTED })
    expect(await r.asker.open()).toBe('already')
    expect(r.logs).toEqual([])
    expect(r.st.data).toEqual({})
    expect(r.deps.request).not.toHaveBeenCalled()
  })
  test('cannot ask again -> blocked, nothing counted or written', async () => {
    const r = rig({ perm: CLOSED })
    expect(await r.asker.open()).toBe('blocked')
    expect(r.logs).toEqual([])
    expect(r.st.data).toEqual({})
    expect(r.deps.request).not.toHaveBeenCalled()
  })
  test('never asked (denied + canAskAgain true on Android 13+) -> ask', async () => {
    const r = rig({ perm: NEVER })
    expect(await r.asker.open()).toBe('ask')
    expect(r.deps.request).not.toHaveBeenCalled()
    expect(r.logs).toEqual([])
  })
  test('a read failure -> blocked (never asks what it could not check)', async () => {
    expect(await rig({ storage: fakeStorage({}, { failGet: true }) }).asker.open()).toBe('blocked')
    expect(await rig({ getPermError: true }).asker.open()).toBe('blocked')
    expect(await rig({ perm: {} }).asker.open()).toBe('blocked')
  })
  test('a garbage marker is no marker', async () => {
    const r = rig({ storage: fakeStorage({ [S.KEY_DIRECT]: 'nonsense' }), perm: NEVER })
    expect(await r.asker.open()).toBe('ask')
  })
})

describe('refreshAnswer (back from Settings)', () => {
  test('a grant wins over every answer', () => {
    for (const a of ['denied', 'dismissed', 'blocked', 'granted', 'already']) expect(refreshAnswer(a, GRANTED)).toBe('granted')
  })
  test('granted/already that is no longer granted becomes denied; other answers stay', () => {
    expect(refreshAnswer('granted', REFUSED)).toBe('denied')
    expect(refreshAnswer('already', CLOSED)).toBe('denied')
    expect(refreshAnswer('denied', CLOSED)).toBe('denied')
    expect(refreshAnswer('dismissed', REFUSED)).toBe('dismissed')
    expect(refreshAnswer('blocked', REFUSED)).toBe('blocked')
  })
  test('no answer yet or an unreadable permission changes nothing', () => {
    expect(refreshAnswer(null, GRANTED)).toBe(null)
    expect(refreshAnswer('denied', null)).toBe('denied')
    expect(refreshAnswer('granted', {})).toBe('granted')
  })
})

describe('the refusal key (utils/notifPermission.js): answers that read it', () => {
  const killedWith = (before, at = 5000) => fakeStorage({ [S.KEY_DIRECT]: JSON.stringify({ state: 'asking', at, before }) })

  test('deniedOnce is read BEFORE the marker is written, and the marker keeps it', async () => {
    const r = rig({ deniedBefore: true, answer: CLOSED })
    await r.asker.ask()
    expect(r.calls.indexOf('deniedOnce')).toBeLessThan(r.calls.indexOf(`set ${S.KEY_DIRECT}`))
    expect(r.marks[0]).toEqual({ state: 'asking', at: 1000, before: true })
    expect(marker(r.st)).toEqual({ state: 'denied', at: 1000, before: true })   // refused before + canAskAgain false = the second refusal
  })
  test('refused before and the phone still can ask: a dismissal', async () => {
    const r = rig({ deniedBefore: true, answer: REFUSED })
    expect(await r.asker.ask()).toBe('dismissed')
    expect(marker(r.st).before).toBe(true)
  })
  test('a deniedOnce that throws counts as never refused', async () => {
    const r = rig({ answer: CLOSED })
    r.deps.deniedOnce.mockRejectedValue(new Error('read'))
    expect(await r.asker.ask()).toBe('dismissed')
    expect(marker(r.st).before).toBe(false)
  })
  test('the request throws and the phone can still ask: the refusal is recorded', async () => {
    const r = rig({ requestError: true, perm: REFUSED })
    expect(await r.asker.ask()).toBe('denied')
    expect(r.denied).toEqual([true])
  })
  test('a request that answers does not call markDenied itself (requestNotifications writes the key)', async () => {
    const r = rig({ answer: REFUSED })
    await r.asker.ask()
    expect(r.deps.markDenied).not.toHaveBeenCalled()
  })
  test('KILL between the key write and the answer write: relaunch reads marker.before, a first refusal stays a denial', async () => {
    // the request wrote the key (so deniedOnce would now say true) but the marker still says before: false
    const st = killedWith(false)
    const r = rig({ storage: st, perm: REFUSED, deniedBefore: true })
    expect(await r.asker.open()).toBe('denied')
    expect(marker(st)).toEqual({ state: 'denied', at: 5000, before: false })
    expect(r.deps.deniedOnce).not.toHaveBeenCalled()
    expect(r.denied).toEqual([true])   // the refusal is (re)recorded
  })
  test('killed after a refusal made before: marker.before true -> dismissed when the phone can still ask, denied when it cannot', async () => {
    const a = rig({ storage: killedWith(true), perm: REFUSED })
    expect(await a.asker.open()).toBe('dismissed')
    const b = rig({ storage: killedWith(true), perm: CLOSED })
    expect(await b.asker.open()).toBe('denied')
    expect(b.denied).toEqual([])
  })
  test('killed, a plain dismissal (canAskAgain false, never refused): dismissed, nothing recorded', async () => {
    const r = rig({ storage: killedWith(false), perm: CLOSED })
    expect(await r.asker.open()).toBe('dismissed')
    expect(r.denied).toEqual([])
  })
  test('killed, granted: nothing recorded', async () => {
    const r = rig({ storage: killedWith(false), perm: GRANTED })
    expect(await r.asker.open()).toBe('granted')
    expect(r.denied).toEqual([])
  })
  test('an old marker without `before` reads as false', async () => {
    const st = fakeStorage({ [S.KEY_DIRECT]: JSON.stringify({ state: 'asking', at: 7 }) })
    const r = rig({ storage: st, perm: CLOSED })
    expect(await r.asker.open()).toBe('dismissed')
    expect(marker(st).before).toBe(false)
  })
  test('markDenied that throws never breaks the recovery', async () => {
    const r = rig({ storage: killedWith(false), perm: REFUSED })
    r.deps.markDenied.mockRejectedValue(new Error('write'))
    expect(await r.asker.open()).toBe('denied')
  })
})
