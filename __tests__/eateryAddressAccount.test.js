// The delivery address book, one per account. Real storage half, real App.js listener, real screen effect.
const fs = require('fs')
const path = require('path')
const { useEffect, useState } = require('react')
const { renderHook, act } = require('@testing-library/react-native')
const { EMPTY_DELIVERY_ADDRESS, deliveryFromEntry } = require('../constants/eatery')

const mockStore = new Map()
const mockStorage = { getItem: jest.fn(), setItem: jest.fn(), removeItem: jest.fn() }
jest.mock('@react-native-async-storage/async-storage', () => ({ __esModule: true, default: mockStorage }))
const A = require('../utils/eateryAddress')

const BOOKS = 'ada.eateryAddressBooks.v2', V1 = 'ada.eateryAddresses.v1', V0 = 'ada.eateryAddress.v1', PHONE = 'ada.eateryPickupPhone.v1'
const user = id => ({ id, is_anonymous: id.startsWith('g') })
const entry = street => ({ kind: 'home', district: 'Karakol', street, building: '1' })
const v1 = (...streets) => JSON.stringify({ v: 1, lastUsedId: null, items: streets.map(s => ({ ...entry(s), id: s })) })
const doc = () => JSON.parse(mockStore.get(BOOKS))
const streets = async id => (await A.loadBook(id)).items.map(i => i.street)
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)) }
const as = async (id, mod = A) => { mod.setAddressUser(id ? user(id) : undefined); await settle() }
const healthy = () => {
  mockStorage.getItem.mockImplementation(async k => mockStore.get(k) ?? null)
  mockStorage.setItem.mockImplementation(async (k, v) => { mockStore.set(k, v) })
  mockStorage.removeItem.mockImplementation(async k => { mockStore.delete(k) })
}
// A new process: nothing remembered but what is stored.
const relaunch = () => { let m; jest.isolateModules(() => { m = require('../utils/eateryAddress') }); return m }

beforeEach(async () => {
  healthy()
  await as(null)
  mockStore.clear()
  jest.clearAllMocks()
  healthy()
})

// ─── App.js, as written ───
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8')
const app = read('App.js')
const blockAfter = mark => { const parts = app.split(mark); expect(parts).toHaveLength(2); return parts[1].split('\n    })\n')[0] }
const run = (body, known) => {
  const scope = new Proxy(known, { has: (_, k) => typeof k === 'string', get: (o, k) => (k in o ? o[k] : typeof k === 'string' ? () => {} : undefined) })
  new Function('scope', `with (scope) {${body}}`)(scope)
}
const listener = () => blockAfter('supabase.auth.onAuthStateChange((event, session) => {')
const emit = async (event, id = null, mod = A) => {
  run(listener(), { event, session: id ? { user: user(id) } : null, setAddressUser: mod.setAddressUser, endGuestAddresses: mod.endGuestAddresses,
    AsyncStorage: mockStorage, KEY_PENDING: 'pending', toSignUpRef: { current: false }, menuAnim: { setValue() {} } })
  await settle()
}

test.each([
  ['the session read at launch', () => blockAfter('supabase.auth.getSession().then(({ data: { session } }) => {')],
  ['the auth listener', listener],
])('App.js tells the address book who it is before setSession: %s', (_label, body) => {
  const order = []
  const session = { user: user('a') }
  run(body(), { event: 'SIGNED_IN', session, setAddressUser: u => order.push(['book', u?.id]), setSession: () => order.push(['session']), menuAnim: { setValue() {} } })
  expect(order).toEqual([['book', 'a'], ['session']])
})

test('nobody signed in: nothing is read into a book, claimed or written', async () => {
  mockStore.set(V1, v1('Old'))
  expect(await streets(undefined)).toEqual([])
  expect(await A.addAddress(undefined, entry('New'))).toEqual({ ok: false, reason: 'storage' })
  expect(await A.loadBook('a')).toEqual(A.emptyBook())
  await A.clearBook(undefined)
  expect([...mockStore.keys()]).toEqual([V1])
  expect(mockStorage.setItem).not.toHaveBeenCalled()
})

test('A signs out, B sees an empty book, A comes back and finds it', async () => {
  await emit('SIGNED_IN', 'a')
  expect((await A.addAddress('a', entry('A street'))).ok).toBe(true)
  await emit('SIGNED_OUT')
  await emit('SIGNED_IN', 'b')
  expect(await streets('b')).toEqual([])
  expect(await streets('a')).toEqual([])                                    // not yours to ask for
  expect((await A.addAddress('a', entry('Intruder'))).ok).toBe(false)
  await emit('SIGNED_IN', 'a')
  expect(await streets('a')).toEqual(['A street'])
})

test('the ownerless book goes to a real account at its first session, basket never opened', async () => {
  mockStore.set(V1, v1('Old'))
  mockStore.set(V0, JSON.stringify({ street: 'Older' }))
  await emit('INITIAL_SESSION', 'a')
  expect(mockStore.has(V1) || mockStore.has(V0)).toBe(false)
  expect(doc()).toMatchObject({ stale: false, kept: null, guest: null })
  await emit('SIGNED_IN', 'b')
  expect(await streets('b')).toEqual([])
  await emit('SIGNED_IN', 'a')
  expect(await streets('a')).toEqual(['Old'])
})

test('taken by a guest, it waits for the first real account: never a second guest, never a second account', async () => {
  mockStore.set(V1, v1('Old'))
  await emit('INITIAL_SESSION', 'g1')
  expect(await streets('g1')).toEqual(['Old'])
  await emit('SIGNED_OUT')
  await emit('SIGNED_IN', 'g2')
  expect(await streets('g2')).toEqual([])
  await emit('SIGNED_OUT')
  await emit('SIGNED_IN', 'a')
  expect(await streets('a')).toEqual(['Old'])
  await emit('SIGNED_OUT')
  await emit('SIGNED_IN', 'b')
  expect(await streets('b')).toEqual([])
})

const guestAdds = async () => {
  await emit('SIGNED_IN', 'g1')
  expect((await A.addAddress('g1', entry('Guest street'))).ok).toBe(true)
}
const guestGone = () => {
  expect(mockStore.get(BOOKS)).not.toContain('Guest street')
}

test('a guest\'s new address goes at SIGNED_OUT', async () => {
  await guestAdds()
  await emit('SIGNED_OUT')
  guestGone()
})

test('a guest\'s new address goes at a switch without SIGNED_OUT', async () => {
  await guestAdds()
  await emit('SIGNED_IN', 'a')
  expect(await streets('a')).toEqual([])
  guestGone()
})

test('a guest\'s new address goes at the next launch after a missed event', async () => {
  await guestAdds()
  const next = relaunch()
  await as('g2', next)
  expect((await next.loadBook('g2')).items).toEqual([])
  guestGone()
})

test('a guest that stays keeps its book across launches', async () => {
  await guestAdds()
  const next = relaunch()
  await as('g1', next)
  expect((await next.loadBook('g1')).items.map(i => i.street)).toEqual(['Guest street'])
})

test('a guest\'s edit of an old entry goes with it; a deleted one stays deleted', async () => {
  mockStore.set(V1, v1('Old', 'Doomed'))
  await emit('INITIAL_SESSION', 'g1')
  await A.updateAddress('g1', 'Old', { street: 'Edited' })
  await A.deleteAddress('g1', 'Doomed')
  await emit('SIGNED_OUT')
  await emit('SIGNED_IN', 'a')
  expect(await streets('a')).toEqual(['Edited'])
})

test('old keys that cannot be removed are claimed once, and removed later', async () => {
  mockStore.set(V1, v1('Old'))
  mockStorage.removeItem.mockRejectedValue(new Error('x'))
  await as('a')
  expect(await streets('a')).toEqual(['Old'])
  expect([mockStore.has(V1), doc().stale]).toEqual([true, true])
  await as('b')
  expect(await streets('b')).toEqual([])
  healthy()
  await streets('b')
  expect([mockStore.has(V1), doc().stale]).toEqual([false, false])
})

test('a failed write changes nothing: the ownerless book stays hidden and is taken next time', async () => {
  mockStore.set(V1, v1('Old'))
  mockStorage.setItem.mockRejectedValue(new Error('disk'))
  await as('a')
  expect(await streets('a')).toEqual([])
  expect((await A.addAddress('a', entry('New'))).ok).toBe(false)
  expect([...mockStore.keys()]).toEqual([V1])
  expect(mockStorage.removeItem).not.toHaveBeenCalled()
  healthy()
  expect(await streets('a')).toEqual(['Old'])
})

test('a failed write still shows what is stored', async () => {
  await as('a')
  await A.addAddress('a', entry('Mine'))
  mockStore.set(V1, v1('Old'))
  mockStorage.setItem.mockRejectedValue(new Error('disk'))
  expect(await streets('a')).toEqual(['Mine'])
})

test('killed between the write and the removal: no second account takes the book', async () => {
  mockStore.set(V1, v1('Old'))
  mockStorage.removeItem.mockImplementation(() => new Promise(() => {}))   // the process dies here
  const first = relaunch()
  await as('a', first)
  expect([mockStore.has(V1), doc().stale]).toEqual([true, true])
  healthy()
  const next = relaunch()
  await as('b', next)
  expect((await next.loadBook('b')).items).toEqual([])
  expect(mockStore.has(V1)).toBe(false)
  await as('a', next)
  expect((await next.loadBook('a')).items.map(i => i.street)).toEqual(['Old'])
})

test.each([
  ['a real book', async () => { await as('a'); await A.addAddress('a', entry('Mine')) }],
  ['a guest book', async () => { await as('g1'); await A.addAddress('g1', entry('Guest')) }],
  ['an ownerless book', async () => { mockStore.set(V1, v1('Old')) }],
])('a launch with no session (failed refresh) leaves %s as it was', async (_label, arrange) => {
  await arrange()
  const before = [...mockStore]
  const next = relaunch()
  await emit('INITIAL_SESSION', null, next)
  expect([...mockStore]).toEqual(before)
})

test('a v1 book written after a rollback merges in at the next update, past ten, losing nothing', async () => {
  await as('a')
  for (let i = 0; i < 10; i++) await A.addAddress('a', entry('S' + i))
  mockStore.set(V1, v1('R1', 'R2', 'R3'))
  await as('a')
  expect((await A.loadBook('a')).items).toHaveLength(13)
  expect(await A.addAddress('a', entry('More'))).toMatchObject({ ok: false, reason: 'full' })
  expect((await A.updateAddress('a', 'R3', { street: 'R3b' })).ok).toBe(true)
  expect((await A.loadBook('a')).items).toHaveLength(13)
})

test('a malformed document does not let the old keys be claimed again', async () => {
  mockStore.set(BOOKS, '{broken')
  mockStore.set(V1, v1('Old'))
  await as('a')
  expect(await streets('a')).toEqual([])
  expect(mockStore.has(V1)).toBe(false)
  expect((await A.addAddress('a', entry('New'))).ok).toBe(true)
  expect(await streets('a')).toEqual(['New'])
})

test('odd ids are only ids', async () => {
  for (const id of ['__proto__', 'constructor']) {
    await as(id)
    expect(await streets(id)).toEqual([])
    expect((await A.addAddress(id, entry(id))).ok).toBe(true)
    expect(await streets(id)).toEqual([id])
  }
})

test('deleting an account takes its book, its pick-up phone and the unclaimed book, and nothing of anyone else', async () => {
  await as('b')
  await A.addAddress('b', entry('B street'))
  mockStore.set(V1, v1('Old'))
  await as('g1')                       // the guest takes it...
  await as(null)
  await A.endGuestAddresses()          // ...and leaves it waiting
  await as('b')
  mockStore.set(BOOKS, JSON.stringify({ ...doc(), kept: JSON.parse(v1('Waiting')), books: { ...doc().books, a: JSON.parse(v1('A street')) } }))
  mockStore.set(V0, JSON.stringify({ street: 'Rolled back' }))
  mockStore.set(PHONE, JSON.stringify({ u: 'a', p: '+905330000000' }))
  await A.clearBook('a')
  expect(Object.keys(doc().books)).toEqual(['b'])
  expect(doc()).toMatchObject({ kept: null, stale: false })
  expect([...mockStore.keys()]).toEqual([BOOKS])
  mockStore.set(PHONE, JSON.stringify({ u: 'b', p: '+905330000000' }))
  await A.clearBook('a')
  expect(mockStore.has(PHONE)).toBe(true)
  mockStore.set(PHONE, '{broken')
  await A.clearBook('a')
  expect(mockStore.has(PHONE)).toBe(false)
})

test('one failing part of a deletion does not stop the others, and it never throws', async () => {
  mockStore.set(V1, v1('Old'))
  mockStore.set(PHONE, JSON.stringify({ u: 'a', p: '+905330000000' }))
  mockStorage.getItem.mockImplementation(async k => { if (k === BOOKS) throw new Error('x'); return mockStore.get(k) ?? null })
  await expect(A.clearBook('a')).resolves.toBeUndefined()
  expect([...mockStore.keys()]).toEqual([])
})

test('two adds at once both survive', async () => {
  await as('a')
  await Promise.all([A.addAddress('a', entry('One')), A.addAddress('a', entry('Two'))])
  expect(await streets('a')).toEqual(['One', 'Two'])
})

test('a rejected turn does not block the next one', async () => {
  await as('a')
  mockStorage.setItem.mockRejectedValueOnce(new Error('disk'))
  expect((await A.addAddress('a', entry('Lost'))).ok).toBe(false)
  expect((await A.addAddress('a', entry('Kept'))).ok).toBe(true)
})

test('a write in flight when the person changes lands in its own book; one still queued does nothing', async () => {
  await as('a')
  let release
  mockStorage.setItem.mockImplementationOnce((k, v) => new Promise(done => { release = () => { mockStore.set(k, v); done() } }))
  const inFlight = A.addAddress('a', entry('In flight'))
  const queued = A.addAddress('a', entry('Queued'))
  await settle()
  A.setAddressUser(user('b'))
  const theirs = A.addAddress('b', entry('B street'))
  release()
  expect((await inFlight).ok).toBe(true)
  expect((await queued).ok).toBe(false)
  expect((await theirs).ok).toBe(true)
  expect(await streets('b')).toEqual(['B street'])
  await as('a')
  expect(await streets('a')).toEqual(['In flight'])
})

// ─── the partner screen's own effect ───
const screen = read('screens/EateryPartnerScreen.js')
test('a change of person empties the address and shuts the editor; a late load is ignored', async () => {
  const from = screen.indexOf('  const userId = session?.user?.id\n  useEffect(() => {')
  const endMark = '}, [userId])'
  const to = screen.indexOf(endMark, from)
  expect(from).toBeGreaterThan(-1)
  expect(to).toBeGreaterThan(from)
  const effect = screen.slice(from, to + endMark.length)
  expect(effect.match(/useEffect\(/g)).toHaveLength(1)
  const loads = {}
  const loadBook = id => new Promise(done => { loads[id] = street => done({ lastUsedId: street, items: [{ ...entry(street), id: street }] }) })
  const h = await renderHook(({ id }) => {
    const [delivery, setDelivery] = useState({ mode: null, ...EMPTY_DELIVERY_ADDRESS })
    const [editor, setEditor] = useState({ shown: false, open: false, seed: null, step: 1, picker: false, key: 0 })
    const env = { useEffect, setDelivery, setEditor, loadBook, deliveryFromEntry, EMPTY_DELIVERY_ADDRESS, session: { user: { id } } }
    new Function(...Object.keys(env), effect)(...Object.values(env))
    return { delivery, setDelivery, editor, setEditor }
  }, { initialProps: { id: 'a' } })
  await act(async () => { loads.a('A street') })
  expect(h.result.current.delivery.street).toBe('A street')
  await act(async () => {
    h.result.current.setDelivery(d => ({ ...d, mode: 'delivery' }))
    h.result.current.setEditor({ shown: true, open: true, seed: { street: 'A street' }, step: 3, picker: true, key: 4 })
  })
  await h.rerender({ id: 'b' })
  expect(h.result.current.delivery).toEqual({ mode: 'delivery', ...EMPTY_DELIVERY_ADDRESS })
  expect(h.result.current.editor).toEqual({ shown: false, open: false, seed: null, step: 1, picker: false, key: 4 })
  const lateForB = loads.b
  await h.rerender({ id: 'c' })
  await act(async () => { lateForB('B street') })
  expect(h.result.current.delivery.street).toBe('')
})

test('every caller names the account, and what is open for one person dies with them', () => {
  const files = ['screens/EateryPartnerScreen.js', 'components/EateryOrder.js', 'components/AddressEditor.js', 'screens/ProfileScreen.js',
    'screens/ProfileSetupScreen.js', 'screens/ProviderScreen.js', 'screens/InsuranceDashboardScreen.js', 'screens/HomeServiceDashboardScreen.js']
  const calls = files.flatMap(f => [...read(f).matchAll(/\b(loadBook|addAddress|updateAddress|deleteAddress|setLastUsed|clearBook)\(([^,)]*)/g)].map(m => [f, m[1], m[2]]))
  expect(calls.length).toBeGreaterThanOrEqual(15)
  expect(calls.filter(c => c[2] !== 'userId')).toEqual([])
  for (const f of files.slice(3)) expect(read(f)).toMatch(/const userId = session\?\.user\?\.id\n[^\n]*rpc\('delete_own_account'\)/)
  expect(screen).toContain('<AddressEditor key={`${userId}:${editor.key}`} userId={userId}')
  expect(screen).toMatch(/<BasketPage [^\n]*userId=\{userId\}/)
  expect(read('components/EateryOrder.js')).toContain("<DeliveryCard key={userId || ''} userId={userId}")
})
