import fs from 'fs'
import path from 'path'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { setPickupPhoneUser, savePickupPhone, loadPickupPhone, clearPickupPhone, setAddressUser, endGuestAddresses, addAddress, loadBook } from '../utils/eateryAddress'

const store = new Map()
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true, default: { getItem: jest.fn(), setItem: jest.fn(), removeItem: jest.fn() },
}))

// App.js's own auth listener, run as written: every sign-out (button, gate, partner screens, revoked session) ends there.
const app = fs.readFileSync(path.join(__dirname, '../App.js'), 'utf8')
const body = app.split('supabase.auth.onAuthStateChange((event, session) => {')[1].split('\n    })\n')[0]
const as = id => ({ user: { id } })
const emit = (event, session = event === 'SIGNED_OUT' ? null : as('u1')) => {
  const known = { event, session, clearPickupPhone, setPickupPhoneUser, setAddressUser, endGuestAddresses, AsyncStorage, KEY_PENDING: 'pending', toSignUpRef: { current: false }, menuAnim: { setValue() {} } }
  const scope = new Proxy(known, { has: (_, k) => typeof k === 'string', get: (o, k) => (k in o ? o[k] : typeof k === 'string' ? () => {} : undefined) })
  new Function('scope', `with (scope) {${body}}`)(scope)
}
// u1's number is on the phone, but the app has just started and knows nobody yet.
const newLaunch = () => {
  setPickupPhoneUser(null)
  store.set('ada.eateryPickupPhone.v1', JSON.stringify({ u: 'u1', p: '+905330000000' }))
}
const settle = () => new Promise(r => setImmediate(r))

beforeEach(() => {
  setPickupPhoneUser('u1')
  setAddressUser(null)
  store.clear()
  AsyncStorage.getItem.mockImplementation(async k => store.get(k) ?? null)
  AsyncStorage.setItem.mockImplementation(async (k, v) => { store.set(k, v) })
  AsyncStorage.removeItem.mockImplementation(async k => { store.delete(k) })
})

test('signing out forgets the remembered pick-up phone, so the next person never sees it', async () => {
  await savePickupPhone('0533 000 00 00', 'u1')
  expect(await loadPickupPhone('u1')).toBe('+905330000000')
  emit('SIGNED_OUT')
  await settle()
  expect(store.size).toBe(0)
  expect(await loadPickupPhone('u1')).toBeNull()
})

test.each(['INITIAL_SESSION', 'SIGNED_IN', 'TOKEN_REFRESHED', 'USER_UPDATED'])('%s keeps it', async event => {
  await savePickupPhone('0533 000 00 00', 'u1')
  emit(event)
  await settle()
  expect(await loadPickupPhone('u1')).toBe('+905330000000')
})

test('a storage failure at sign-out does not throw', async () => {
  AsyncStorage.removeItem.mockRejectedValue(new Error('x'))
  expect(() => emit('SIGNED_OUT')).not.toThrow()
  await settle()
})

test('a sign-out keeps the account\'s delivery addresses, for that account only', async () => {
  emit('SIGNED_IN')
  const r = await addAddress('u1', { kind: 'home', name: 'Test', district: 'Test', street: 'Test sokak', building: '1', phone: '0533 000 00 00' })
  expect(r.ok).toBe(true)
  emit('SIGNED_OUT')
  expect((await loadBook('u1')).items).toHaveLength(0)   // nobody is signed in
  emit('SIGNED_IN', as('u2'))
  expect((await loadBook('u2')).items).toHaveLength(0)
  expect((await loadBook('u1')).items).toHaveLength(0)
  emit('SIGNED_IN')
  expect((await loadBook('u1')).items).toHaveLength(1)
})

test('another account taking over without a sign-out (an e-mail link) clears it', async () => {
  await savePickupPhone('0533 000 00 00', 'u1')
  emit('SIGNED_IN', as('u2'))
  await settle()
  expect(store.size).toBe(0)
  expect(await loadPickupPhone('u1')).toBeNull()
})

test.each([['signed out', 'SIGNED_OUT', null], ['switched account', 'SIGNED_IN', as('u2')]])('an order answered after its sender %s is not remembered', async (_label, event, session) => {
  emit(event, session)
  expect(await savePickupPhone('0533 000 00 00', 'u1')).toBe(false)
  await settle()
  expect(store.size).toBe(0)
  expect(await loadPickupPhone('u1')).toBeNull()
})

test('a session that was already revoked at launch clears it too', async () => {
  newLaunch()
  emit('SIGNED_OUT')
  await settle()
  expect(store.size).toBe(0)
  expect(await loadPickupPhone('u1')).toBeNull()
})

test('an offline start hides who was signed in: the next account does not get the number', async () => {
  newLaunch()
  emit('INITIAL_SESSION', null)
  emit('SIGNED_IN', as('u2'))
  await settle()
  expect(await loadPickupPhone('u2')).toBeNull()
  expect(store.size).toBe(0)
})

test('an offline start keeps the number for its own account', async () => {
  newLaunch()
  emit('INITIAL_SESSION', null)
  emit('SIGNED_IN')
  await settle()
  expect(await loadPickupPhone('u1')).toBe('+905330000000')
})

test('a delete that failed at sign-out still hides it from the next account', async () => {
  await savePickupPhone('0533 000 00 00', 'u1')
  AsyncStorage.removeItem.mockRejectedValue(new Error('x'))
  emit('SIGNED_OUT')
  emit('SIGNED_IN', as('u2'))
  await settle()
  expect(store.size).toBe(1)
  expect(await loadPickupPhone('u2')).toBeNull()
})

test('a switch while the number is being written leaves nothing behind', async () => {
  AsyncStorage.setItem.mockImplementation(async (k, v) => { emit('SIGNED_IN', as('u2')); await settle(); store.set(k, v) })
  expect(await savePickupPhone('0533 000 00 00', 'u1')).toBe(false)
  expect(store.size).toBe(0)
})

test('a late answer for the last account does not touch the number of the one signed in now', async () => {
  setPickupPhoneUser('u2')
  await savePickupPhone('0533 000 00 02', 'u2')
  expect(await savePickupPhone('0533 000 00 00', 'u1')).toBe(false)
  await settle()
  expect(await loadPickupPhone('u2')).toBe('+905330000002')
})

test('App.js imports what its listener calls', () => {
  const names = app.match(/import \{([^}]*)\} from '\.\/utils\/eateryAddress'/)[1].split(',').map(x => x.trim())
  expect(names).toEqual(expect.arrayContaining(['clearPickupPhone', 'setPickupPhoneUser', 'setAddressUser', 'endGuestAddresses']))
})
