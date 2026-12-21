// utils/notifPermission.js: the one place that asks the OS for notifications, and the "refused once" key it keeps on Android.
const fs = require('fs')
const path = require('path')

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'))
jest.mock('expo-notifications', () => ({ requestPermissionsAsync: jest.fn() }))

const AsyncStorage = require('@react-native-async-storage/async-storage')
const Notifications = require('expo-notifications')
const { Platform } = require('react-native')
const { requestNotifications, wasDeniedOnce, markDeniedOnce, KEY_NOTIF_DENIED_ONCE } = require('../utils/notifPermission')

const DENIED_ASKABLE = { status: 'denied', canAskAgain: true }
const DENIED_FINAL = { status: 'denied', canAskAgain: false }
const GRANTED = { status: 'granted', canAskAgain: true }

const realSet = AsyncStorage.setItem.getMockImplementation()
const realGet = AsyncStorage.getItem.getMockImplementation()
beforeEach(async () => { AsyncStorage.setItem.mockImplementation(realSet); AsyncStorage.getItem.mockImplementation(realGet); await AsyncStorage.clear(); Notifications.requestPermissionsAsync.mockReset(); Platform.OS = 'android' })
afterAll(() => { Platform.OS = 'ios' })

test('the key is @ada_notif_denied_once', () => {
  expect(KEY_NOTIF_DENIED_ONCE).toBe('@ada_notif_denied_once')
})

describe('requestNotifications', () => {
  test('Android, refused and the phone can still ask: stores the key and returns the answer unchanged', async () => {
    Notifications.requestPermissionsAsync.mockResolvedValue(DENIED_ASKABLE)
    expect(await requestNotifications()).toBe(DENIED_ASKABLE)
    expect(await AsyncStorage.getItem(KEY_NOTIF_DENIED_ONCE)).toBe('true')
  })
  test('the key is written before the call returns (awaited)', async () => {
    Notifications.requestPermissionsAsync.mockResolvedValue(DENIED_ASKABLE)
    let during
    const spy = jest.spyOn(AsyncStorage, 'setItem').mockImplementation(async (k, v) => { await new Promise(r => setTimeout(r, 5)); during = [k, v] })
    await requestNotifications()
    expect(during).toEqual([KEY_NOTIF_DENIED_ONCE, 'true'])
    spy.mockRestore()
  })
  test.each([['granted', GRANTED], ['a final no', DENIED_FINAL]])('Android, %s: nothing stored', async (_, perm) => {
    Notifications.requestPermissionsAsync.mockResolvedValue(perm)
    expect(await requestNotifications()).toBe(perm)
    expect(await AsyncStorage.getItem(KEY_NOTIF_DENIED_ONCE)).toBe(null)
  })
  test('iOS: nothing stored', async () => {
    Platform.OS = 'ios'
    Notifications.requestPermissionsAsync.mockResolvedValue(DENIED_ASKABLE)
    expect(await requestNotifications()).toBe(DENIED_ASKABLE)
    expect(await AsyncStorage.getItem(KEY_NOTIF_DENIED_ONCE)).toBe(null)
  })
  test('a failing key write is swallowed; the answer still comes back', async () => {
    Notifications.requestPermissionsAsync.mockResolvedValue(DENIED_ASKABLE)
    const spy = jest.spyOn(AsyncStorage, 'setItem').mockRejectedValue(new Error('disk'))
    expect(await requestNotifications()).toBe(DENIED_ASKABLE)
    spy.mockRestore()
  })
  test('a throwing request rethrows and stores nothing', async () => {
    Notifications.requestPermissionsAsync.mockRejectedValue(new Error('native'))
    await expect(requestNotifications()).rejects.toThrow('native')
    expect(await AsyncStorage.getItem(KEY_NOTIF_DENIED_ONCE)).toBe(null)
  })
})

describe('wasDeniedOnce / markDeniedOnce', () => {
  test('false until marked, true after', async () => {
    expect(await wasDeniedOnce()).toBe(false)
    await markDeniedOnce()
    expect(await wasDeniedOnce()).toBe(true)
  })
  test('a read failure is false, a write failure does not throw', async () => {
    const g = jest.spyOn(AsyncStorage, 'getItem').mockRejectedValue(new Error('read'))
    expect(await wasDeniedOnce()).toBe(false)
    g.mockRestore()
    const s = jest.spyOn(AsyncStorage, 'setItem').mockRejectedValue(new Error('write'))
    await expect(markDeniedOnce()).resolves.toBeUndefined()
    s.mockRestore()
  })
})

test('the key is not in RESET_ONBOARDING_KEYS (the permission survives the reset)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'utils', 'previewTools.js'), 'utf8')
  const list = src.slice(src.indexOf('export const RESET_ONBOARDING_KEYS'), src.indexOf(']', src.indexOf('export const RESET_ONBOARDING_KEYS')))
  expect(list).not.toContain('NOTIF_DENIED')
  expect(list).not.toContain(KEY_NOTIF_DENIED_ONCE)
})

// Source guard: every notification request goes through requestNotifications(), so the refusal key can never be skipped.
test('no file outside utils/notifPermission.js asks the OS for notifications directly', () => {
  const root = path.join(__dirname, '..')
  const skip = new Set(['node_modules', '.git', '__tests__', 'ios', 'android', 'dist', 'web-build', '.expo', '.claude', '.designer', 'supabase', 'docs'])
  const files = []
  const walk = dir => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) { if (!skip.has(e.name)) walk(path.join(dir, e.name)) }
      else if (/\.(js|jsx|ts|tsx|mjs|cjs)$/.test(e.name)) files.push(path.join(dir, e.name))
    }
  }
  walk(root)
  expect(files.length).toBeGreaterThan(50)
  expect(files).toContain(path.join(root, 'App.js'))
  expect(files).toContain(path.join(root, 'utils', 'permissionPrimer.js'))
  const offenders = files.filter(f => {
    if (f === path.join(root, 'utils', 'notifPermission.js')) return false
    const src = fs.readFileSync(f, 'utf8')
    return src.includes('expo-notifications') && /requestPermissionsAsync\s*\(/.test(src)
  }).map(f => path.relative(root, f))
  expect(offenders).toEqual([])
})
