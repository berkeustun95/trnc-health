import fs from 'fs'
import path from 'path'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { savePickupPhone, loadPickupPhone, clearPickupPhone, addAddress, loadBook } from '../utils/eateryAddress'

const store = new Map()
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true, default: { getItem: jest.fn(), setItem: jest.fn(), removeItem: jest.fn() },
}))

// App.js's own auth listener, run as written: every sign-out (button, gate, partner screens, revoked session) ends there.
const app = fs.readFileSync(path.join(__dirname, '../App.js'), 'utf8')
const body = app.split('supabase.auth.onAuthStateChange((event, session) => {')[1].split('\n    })\n')[0]
const emit = event => {
  const known = { event, session: null, clearPickupPhone, AsyncStorage, KEY_PENDING: 'pending', toSignUpRef: { current: false }, menuAnim: { setValue() {} } }
  const scope = new Proxy(known, { has: (_, k) => typeof k === 'string', get: (o, k) => (k in o ? o[k] : typeof k === 'string' ? () => {} : undefined) })
  new Function('scope', `with (scope) {${body}}`)(scope)
}
const settle = () => new Promise(r => setImmediate(r))

beforeEach(() => {
  store.clear()
  AsyncStorage.getItem.mockImplementation(async k => store.get(k) ?? null)
  AsyncStorage.setItem.mockImplementation(async (k, v) => { store.set(k, v) })
  AsyncStorage.removeItem.mockImplementation(async k => { store.delete(k) })
})

test('signing out forgets the remembered pick-up phone, so the next person never sees it', async () => {
  await savePickupPhone('0533 000 00 00')
  expect(await loadPickupPhone()).toBe('+905330000000')
  emit('SIGNED_OUT')
  await settle()
  expect(await loadPickupPhone()).toBeNull()
})

test.each(['INITIAL_SESSION', 'SIGNED_IN', 'TOKEN_REFRESHED', 'USER_UPDATED'])('%s keeps it', async event => {
  await savePickupPhone('0533 000 00 00')
  emit(event)
  await settle()
  expect(await loadPickupPhone()).toBe('+905330000000')
})

test('a storage failure at sign-out does not throw', async () => {
  AsyncStorage.removeItem.mockRejectedValue(new Error('x'))
  expect(() => emit('SIGNED_OUT')).not.toThrow()
  await settle()
})

test('the saved delivery addresses are not touched by a sign-out', async () => {
  const r = await addAddress({ kind: 'home', name: 'Test', district: 'Test', street: 'Test sokak', building: '1', phone: '0533 000 00 00' })
  expect(r.ok).toBe(true)
  emit('SIGNED_OUT')
  await settle()
  expect((await loadBook()).items).toHaveLength(1)
})
