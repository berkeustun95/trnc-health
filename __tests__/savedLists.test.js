// Feel pass A1: the saved duty and announcement lists paint first, and can never pass off old rows as current ones.
import React from 'react'
import renderer, { act } from 'react-test-renderer'

const mockStore = new Map()
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async k => mockStore.get(k) ?? null),
    setItem: jest.fn(async (k, v) => { mockStore.set(k, v) }),
    removeItem: jest.fn(async k => { mockStore.delete(k) }),
  },
}))
// Every query chain resolves to mockAnswer(table, day); a pending promise = a slow network.
let mockAnswer
jest.mock('../lib/supabase', () => ({
  supabase: {
    from: table => {
      const q = { day: null }
      const p = new Proxy(q, {
        get(_, k) {
          if (k === 'then') return (ok, bad) => Promise.resolve(mockAnswer(table, q.day)).then(ok, bad)
          return (...a) => { if (k === 'eq' && a[0] === 'duty_date') q.day = a[1]; return p }
        },
      })
      return p
    },
  },
}))
jest.mock('../components/ui/ModuleScreen', () => {
  const { View, Text } = require('react-native')
  return { __esModule: true, CARD_BG: '#fff', default: ({ children }) => <View>{children}</View>, OnPhotoLabel: ({ children }) => <Text>{children}</Text> }
})
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null, Feather: () => null, MaterialCommunityIcons: () => null }))
jest.mock('../components/SplashStatusBar', () => () => null)
jest.mock('../components/PageBackground', () => () => null)
jest.mock('../components/home/HeroCreditSheet', () => () => null)
jest.mock('../components/duyurular/ShareSheet', () => () => null)
jest.mock('../screens/DuyuruDetailScreen', () => {
  const { Text } = require('react-native')
  return ({ item }) => <Text>{`DETAIL ${item.title}`}</Text>
})
jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native')
  return { SafeAreaView: View, useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }
})

const NEVER = new Promise(() => {})
const NOW = new Date(2026, 11, 21, 14, 5)
const DAY = 864e5
const pharmacy = (id, name) => ({ id, name, address: 'Adres 1', phone: '0392', open_from: '08:00', open_until: '00:00', region: ['Girne', 'Lefke', 'Karpaz', 'Lefkoşa'][id % 4] })
const duty = names => ({ data: names.map((n, i) => pharmacy(i, n)), error: null })
const ann = (id, title, over = {}) => ({
  id, title, excerpt: null, official_url: 'https://x', institution: 'Kurum', category: 'exam', region: 'all', kind: 'info',
  published_at: new Date(NOW - id * DAY).toISOString(), deadline_at: null, expires_at: new Date(+NOW + 30 * DAY).toISOString(), ...over,
})
const saved = (key, data, { scope = null, at = +NOW - 3600e3 } = {}) => mockStore.set(`@ada_list_${key}`, JSON.stringify({ v: 1, at, scope, data }))
const words = n => (n == null ? '' : typeof n === 'string' ? n : Array.isArray(n) ? n.map(words).join('\n') : words(n.children))
const text = tree => words(tree.toJSON())
const flush = async () => { for (let i = 0; i < 12; i++) await act(async () => { await Promise.resolve() }) }

let tree, Duty, Duyurular
beforeEach(() => {
  jest.useFakeTimers({ now: NOW })
  mockStore.clear()
  Duty = require('../screens/DutyListScreen').default
  Duyurular = require('../screens/DuyurularScreen').default
})
afterEach(() => { act(() => tree?.unmount()); tree = null; jest.useRealTimers() })
const open = async el => { await act(async () => { tree = renderer.create(el) }); await flush() }

// The in-memory copy outlives a test on purpose (it is what makes a second open instant), so each test starts clean.
beforeEach(() => { require('../utils/listCache').forgetMemory() })

const dutyAnswer = today => (table, day) => (table === 'duty_list' ? (day ? today(day) : { data: [{ duty_date: '2027-01-01' }], error: null }) : { data: [], count: 0, error: null })

describe('Nöbetçi Eczaneler', () => {
  const el = () => <Duty lang="Turkish" onBack={() => {}} userLocation={null} locationDenied={false} />

  test("today's saved list paints while the network is still silent", async () => {
    saved('duty', { rows: duty(['SAKLI', 'B', 'C', 'D']).data, status: 'fresh' }, { scope: '2026-12-21' })
    mockAnswer = () => NEVER
    await open(el())
    expect(text(tree)).toContain('SAKLI')
    expect(text(tree)).toContain('Son güncelleme: 13.05 · Güncelleniyor…')
  })

  test("yesterday's saved list never shows", async () => {
    saved('duty', { rows: duty(['DÜNKÜ']).data, status: 'fresh' }, { scope: '2026-12-20' })
    mockAnswer = () => NEVER
    await open(el())
    expect(text(tree)).not.toContain('DÜNKÜ')
  })

  test('a failed refresh keeps today\'s rows and says so with the saved time', async () => {
    saved('duty', { rows: duty(['SAKLI', 'B', 'C', 'D']).data, status: 'fresh' }, { scope: '2026-12-21' })
    mockAnswer = () => ({ data: null, error: { message: 'x' } })
    await open(el())
    expect(text(tree)).toContain('SAKLI')
    expect(text(tree)).toContain('Güncellenemedi. Son güncelleme: 13.05')
    expect(text(tree)).toContain('Tekrar dene')
  })

  test('a silent network ends as a failed refresh, not an endless "updating"', async () => {
    saved('duty', { rows: duty(['SAKLI', 'B', 'C', 'D']).data, status: 'fresh' }, { scope: '2026-12-21' })
    mockAnswer = () => NEVER
    await open(el())
    await act(async () => { jest.advanceTimersByTime(20001) })
    await flush()
    expect(text(tree)).toContain('Güncellenemedi')
  })

  test('fresh rows replace the saved ones and are saved for today', async () => {
    saved('duty', { rows: duty(['ESKİ', 'B', 'C', 'D']).data, status: 'fresh' }, { scope: '2026-12-21' })
    mockAnswer = dutyAnswer(() => duty(['YENİ', 'B', 'C', 'D']))
    await open(el())
    expect(text(tree)).toContain('YENİ')
    expect(text(tree)).not.toContain('ESKİ')
    expect(text(tree)).toContain('Güncellendi: 14.05')
    const stored = JSON.parse(mockStore.get('@ada_list_duty'))
    expect(stored.scope).toBe('2026-12-21')
    expect(stored.data.rows[0].name).toBe('YENİ')
  })

  test('an empty answer is not saved and shows the KTEB card when nothing is saved', async () => {
    mockAnswer = dutyAnswer(() => ({ data: [], error: null }))
    await open(el())
    expect(mockStore.has('@ada_list_duty')).toBe(false)
    expect(text(tree)).toContain('KTEB')
  })

  test('midnight with the screen open: the old day\'s rows go before the new day\'s arrive', async () => {
    mockAnswer = dutyAnswer(day => (day === '2026-12-21' ? duty(['BUGÜN', 'B', 'C', 'D']) : NEVER))
    await open(el())
    expect(text(tree)).toContain('BUGÜN')
    jest.setSystemTime(new Date(2026, 11, 22, 0, 0, 5))
    await act(async () => { jest.advanceTimersByTime(20000) })
    await flush()
    expect(text(tree)).not.toContain('BUGÜN')
  })
})

describe('Duyurular', () => {
  const el = p => <Duyurular lang="Turkish" onBack={() => {}} {...p} />

  test('the saved list paints first, without rows that expired since', async () => {
    saved('duyurular', [ann(1, 'Geçerli'), ann(2, 'Bitmiş', { expires_at: new Date(+NOW - 1000).toISOString() })])
    mockAnswer = () => NEVER
    await open(el())
    expect(text(tree)).toContain('Geçerli')
    expect(text(tree)).not.toContain('Bitmiş')
    expect(text(tree)).toContain('Son güncelleme: 13.05 · Güncelleniyor…')
  })

  test('trying again after a failed refresh keeps the time on screen', async () => {
    saved('duyurular', [ann(1, 'Geçerli')])
    mockAnswer = () => ({ data: null, error: { message: 'x' } })
    await open(el())
    mockAnswer = () => NEVER
    await act(async () => { tree.root.findAll(n => n.props.title === 'Tekrar dene' && n.props.onPress)[0].props.onPress() })
    await flush()
    expect(text(tree)).toContain('Son güncelleme: 13.05 · Güncelleniyor…')
  })

  test('a link to an announcement newer than the saved list waits for the refresh, then opens it', async () => {
    saved('duyurular', [ann(2, 'Eski')])
    let answer
    mockAnswer = () => new Promise(r => { answer = r })
    const onOpenIdConsumed = jest.fn()
    await open(el({ openId: '1', onOpenIdConsumed }))
    expect(text(tree)).toContain('Eski')
    expect(onOpenIdConsumed).not.toHaveBeenCalled()
    await act(async () => { answer({ data: [ann(1, 'Yepyeni'), ann(2, 'Eski')], count: 2, error: null }) })
    await flush()
    expect(text(tree)).toContain('DETAIL Yepyeni')
    expect(onOpenIdConsumed).toHaveBeenCalled()
  })

  test.each([['error', { data: null, error: { message: 'x' } }], ['empty', { data: [], count: 0, error: null }]])('a failed (%s) refresh keeps the saved list, dated', async (_, answer) => {
    saved('duyurular', [ann(1, 'Geçerli')], { at: +new Date(2026, 11, 18, 14, 5) })
    mockAnswer = () => answer
    await open(el())
    expect(text(tree)).toContain('Geçerli')
    expect(text(tree)).toContain('Güncellenemedi. Son güncelleme: 18 Aralık 14.05')
    expect(JSON.parse(mockStore.get('@ada_list_duyurular')).data).toHaveLength(1)
  })

  test('a link and a failed refresh: a saved card opens, a missing one keeps the link and is not called gone', async () => {
    saved('duyurular', [ann(2, 'Eski')])
    mockAnswer = () => ({ data: null, error: { message: 'x' } })
    await open(el({ openId: '2' }))
    expect(text(tree)).toContain('DETAIL Eski')
    act(() => tree.unmount())
    const onOpenIdConsumed = jest.fn()
    await open(el({ openId: '1', onOpenIdConsumed }))
    expect(onOpenIdConsumed).not.toHaveBeenCalled()
    expect(text(tree)).not.toContain(require('../constants/i18n').t('duyGone', 'Turkish'))
  })

  test('nothing saved and a failed read: the error screen, as before', async () => {
    mockAnswer = () => ({ data: null, error: { message: 'x' } })
    await open(el())
    expect(text(tree)).toContain('Tekrar dene')
    expect(text(tree)).not.toContain('Güncellenemedi')
  })
})

test('a saved copy of the wrong shape is ignored, not a crash', async () => {
  saved('duty', {}, { scope: '2026-12-21' })
  saved('duyurular', {})
  mockAnswer = () => NEVER
  await open(<Duty lang="Turkish" onBack={() => {}} userLocation={null} locationDenied={false} />)
  act(() => tree.unmount())
  await open(<Duyurular lang="Turkish" onBack={() => {}} />)
  expect(text(tree)).toContain('Güncelleniyor…')
  expect(text(tree)).not.toContain('Son güncelleme')
})

describe('listCache', () => {
  const { decodeSaved } = require('../utils/listCache')
  const raw = o => JSON.stringify({ v: 1, at: 1000, scope: 'a', data: [1], ...o })
  test('reads back only the right scope, age and version', () => {
    expect(decodeSaved(raw(), { scope: 'a', now: 2000 })).toEqual({ at: 1000, data: [1] })
    expect(decodeSaved(raw(), { scope: 'b', now: 2000 })).toBeNull()
    expect(decodeSaved(raw(), { now: 2000 })).toBeNull()
    expect(decodeSaved(raw(), { scope: 'a', now: 2000, maxAgeMs: 999 })).toBeNull()
    expect(decodeSaved(raw(), { scope: 'a', now: 500 })).toBeNull()       // the phone clock moved back
    expect(decodeSaved(raw({ v: 0 }), { scope: 'a', now: 2000 })).toBeNull()
    expect(decodeSaved('{', { scope: 'a' })).toBeNull()
  })
})

test('the four new lines exist in all 9 languages', () => {
  const { LANGUAGES, t } = require('../constants/i18n')
  expect(LANGUAGES).toHaveLength(9)
  for (const { key } of LANGUAGES) for (const k of ['listUpdated', 'listUpdating', 'listUpdatingSaved', 'listUpdateFailed']) {
    const v = t(k, key)
    if (key !== 'English') expect([key, k, v]).not.toEqual([key, k, t(k, 'English')])
    expect([key, k, v.includes('{time}')]).toEqual([key, k, k !== 'listUpdating'])
  }
})
