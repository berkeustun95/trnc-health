import { readFileSync } from 'fs'
jest.mock('@react-native-async-storage/async-storage', () => ({ getItem: jest.fn(async () => null), setItem: jest.fn(async () => {}) }))
jest.mock('expo-location', () => ({}))
jest.mock('expo-notifications', () => ({}))
jest.mock('../utils/notifPermission', () => ({ requestNotifications: jest.fn() }))
import { primerStore, askPrimer, registerHost, answerPrimer } from '../utils/permissionPrimer'

test('isUp is true exactly while a question is open', async () => {
  const off = registerHost(1), seen = []
  primerStore.subscribe(() => seen.push(primerStore.isUp()))
  expect(primerStore.isUp()).toBe(false)
  const answer = askPrimer('notifications', 'eventAsk')
  await new Promise(r => setTimeout(r, 0))
  expect(primerStore.isUp()).toBe(true)
  answerPrimer('later')
  expect(await answer).toBe('later')
  expect(primerStore.isUp()).toBe(false)
  expect(seen).toEqual([true, false])
  off()
})

test('the page and the map sheet behind the question are hidden from screen readers', () => {
  const src = f => readFileSync(`${__dirname}/../${f}`, 'utf8')
  expect(src('App.js')).toContain("importantForAccessibility={oliSheetOpen || primerUp ? 'no-hide-descendants' : 'auto'}")
  expect(src('components/events/EventMapSheet.js')).toContain('covered={primerUp}')
  expect(src('components/ui/BottomSheet.js').match(/covered \? 'no-hide-descendants' : 'auto'/g)).toHaveLength(2)
})
