/* eslint-env jest */
import React from 'react'
import { AppState } from 'react-native'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react-native'

jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }))
jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native')
  return { SafeAreaView: View, useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }
})
jest.mock('../lib/supabase', () => ({ supabase: { rpc: jest.fn() } }))
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true, default: { getItem: jest.fn(), setItem: jest.fn() },
}))

import AsyncStorage from '@react-native-async-storage/async-storage'
import DrawMapEntry from '../components/checkins/DrawMapEntry'
import { supabase } from '../lib/supabase'
import { notifyCheckinsChanged } from '../utils/googlePlaces'
import { t, tCount } from '../constants/i18n'

const EN = 'English'
let n = 0
let uid
let week
let answer
let store
const row = (over = {}) => ({
  week_start: week, prize: 'Dinner for two', partner_name: null, award_on: null,
  tickets: 7, eligibility: 'ok_self', paused_until: null, ...over,
})
const calls = () => supabase.rpc.mock.calls.length

beforeEach(() => {
  // A new account per test: "already shown" is also remembered in memory for the whole run.
  uid = `u${++n}`
  week = '2099-01-05'
  store = {}
  AsyncStorage.getItem.mockReset().mockImplementation(async k => store[k] ?? null)
  AsyncStorage.setItem.mockReset().mockImplementation(async (k, v) => { store[k] = v })
  answer = () => ({ data: [row()] })
  supabase.rpc.mockReset()
  supabase.rpc.mockImplementation(async () => ({ data: null, error: null, status: 200, ...answer() }))
})

const onOpen = jest.fn()
const el = (over = {}) => <DrawMapEntry session={{ user: { id: uid } }} lang={EN} onOpen={onOpen} {...over} />
const settle = () => act(async () => {})
async function open(over) {
  const view = await render(el(over))
  await settle()
  return view
}
const nothing = () => {
  expect(screen.queryByRole('button')).toBeNull()
  expect(screen.queryByText(/ticket|draw|step/i)).toBeNull()
}
const seven = () => tCount('drawTickets', 7, EN)
const card = () => screen.queryByText(t('drawPrizeLabel', EN))

test.each([
  ['missing function', () => ({ error: { code: 'PGRST202', message: 'x' }, status: 404 })],
  ['error', () => ({ error: { message: 'boom' }, status: 0 })],
  ['switch off or no prize', () => ({ data: [] })],
  ['unreadable count', () => ({ data: [row({ tickets: null })] })],
  ['not open', () => ({ data: [row({ eligibility: 'not_open' })] })],
  ['won recently', () => ({ data: [row({ eligibility: 'won_recently' })] })],
  ['age check', () => ({ data: [row({ eligibility: 'age_check' })] })],
])('%s: nothing at all', async (_, a) => {
  answer = a
  await open()
  expect(calls()).toBe(1)
  nothing()
})

test('nothing shows before the seen check answers', async () => {
  let release
  AsyncStorage.getItem.mockImplementation(() => new Promise(r => { release = r }))
  await open()
  nothing()
  await act(async () => release(null))
  expect(card()).toBeTruthy()
})

test('first open of the week: card, marked seen; the next mount is the pill', async () => {
  const view = await open()
  expect(card()).toBeTruthy()
  expect(screen.getByText('Dinner for two')).toBeTruthy()
  expect(store[`@ada_draw_seen:${uid}`]).toBe(week)
  await view.unmount()
  await open()
  expect(card()).toBeNull()
  expect(screen.getByText(seven())).toBeTruthy()
  await fireEvent.press(screen.getByRole('button'))
  expect(onOpen).toHaveBeenCalled()
})

test('close turns the card into the pill', async () => {
  await open()
  await fireEvent.press(screen.getByLabelText(t('uiClose', EN)))
  expect(card()).toBeNull()
  expect(screen.getByText(seven())).toBeTruthy()
})

test('a new week brings the card back', async () => {
  store[`@ada_draw_seen:${uid}`] = '2098-12-29'
  await open()
  expect(card()).toBeTruthy()
})

test('storage refuses the write: the card still shows only once', async () => {
  AsyncStorage.setItem.mockRejectedValue(new Error('full'))
  const view = await open()
  expect(card()).toBeTruthy()
  await view.unmount()
  await open()
  expect(card()).toBeNull()
  expect(screen.getByText(seven())).toBeTruthy()
})

test('storage cannot be read: pill, no card', async () => {
  AsyncStorage.getItem.mockRejectedValue(new Error('broken'))
  await open()
  expect(card()).toBeNull()
  expect(screen.getByText(seven())).toBeTruthy()
})

test.each([
  ['not_joined', 'drawJoin'],
  [null, 'drawJoin'],
  ['needs_guardian', 'drawPillStep'],
  ['needs_birthdate_or_guardian', 'drawPillStep'],
])('pill for %s', async (eligibility, key) => {
  answer = () => ({ data: [row({ eligibility, tickets: null })] })
  store[`@ada_draw_seen:${uid}`] = week
  await open()
  expect(screen.getByText(t(key, EN))).toBeTruthy()
})

test('a real zero is said on the pill', async () => {
  answer = () => ({ data: [row({ tickets: 0 })] })
  store[`@ada_draw_seen:${uid}`] = week
  await open()
  expect(screen.getByText(tCount('drawTickets', 0, EN))).toBeTruthy()
})

test('covered by a mode or a sheet: gone, not marked seen; read again when uncovered', async () => {
  const view = await open({ hidden: true })
  nothing()
  expect(calls()).toBe(0)
  expect(store).toEqual({})
  await view.rerender(el({ hidden: false }))
  await settle()
  expect(card()).toBeTruthy()
  await view.rerender(el({ hidden: true }))
  nothing()
  await view.rerender(el({ hidden: false }))
  await settle()
  expect(card()).toBeTruthy()
  expect(calls()).toBe(2)
})

test('another account: the old count goes at once and a late answer never lands', async () => {
  store[`@ada_draw_seen:${uid}`] = week
  const view = await open()
  expect(screen.getByText(seven())).toBeTruthy()
  let release
  supabase.rpc.mockImplementation(() => new Promise(r => { release = r }))
  await view.rerender(<DrawMapEntry session={{ user: { id: 'other' } }} lang={EN} onOpen={onOpen} />)
  nothing()
  await act(async () => release({ data: [], error: null, status: 200 }))
  nothing()
})

test('a check-in and a return to the app read again', async () => {
  let listener
  const spy = jest.spyOn(AppState, 'addEventListener').mockImplementation((_, fn) => { listener = fn; return { remove: jest.fn() } })
  store[`@ada_draw_seen:${uid}`] = week
  await open()
  answer = () => ({ data: [row({ tickets: 8 })] })
  await act(async () => notifyCheckinsChanged())
  expect(screen.getByText(tCount('drawTickets', 8, EN))).toBeTruthy()
  answer = () => ({ data: [row({ tickets: 9 })] })
  await act(async () => listener('active'))
  expect(screen.getByText(tCount('drawTickets', 9, EN))).toBeTruthy()
  spy.mockRestore()
})

test('an older answer for the same account never overwrites a newer one', async () => {
  store[`@ada_draw_seen:${uid}`] = week
  await open()
  const waiting = []
  supabase.rpc.mockImplementation(() => new Promise(r => waiting.push(r)))
  await act(async () => { notifyCheckinsChanged(); notifyCheckinsChanged() })
  const reply = tickets => ({ data: [row({ tickets })], error: null, status: 200 })
  await act(async () => waiting[1](reply(9)))
  await act(async () => waiting[0](reply(8)))
  expect(screen.getByText(tCount('drawTickets', 9, EN))).toBeTruthy()
})

test.each([[1, 3], [1.3, 2], [2, 2]])('text size %s: every text on the card stops at 1.3, prize on %s lines', async (fontScale, lines) => {
  const spy = jest.spyOn(require('react-native'), 'useWindowDimensions')
    .mockReturnValue({ width: 360, height: 640, scale: 2, fontScale })
  answer = () => ({ data: [row({ eligibility: 'not_joined', tickets: 0, award_on: '2099-01-12' })] })
  await open()
  const texts = screen.getAllByText(/\S/)
  expect(texts.length).toBe(6)   // title, label, prize, award date, foot, button
  for (const x of texts) expect(x.props.maxFontSizeMultiplier).toBe(1.3)
  expect(screen.getByText('Dinner for two').props.numberOfLines).toBe(lines)
  spy.mockRestore()
})
