// The Preview-only Events 2C sample (utils/sampleGiseHide.js, Berke 20 Dec 2026), the #827 pattern: never in the store app "ADA", never
// written to or read from the database, gone when the app closes, ONE local notification with the approved TR plan_check text.
import { readFileSync } from 'fs'
import { join } from 'path'

const read = f => readFileSync(join(__dirname, '..', f), 'utf8')
const mockN = { schedule: jest.fn(async () => 'id'), perm: jest.fn(async () => ({ status: 'granted' })), req: jest.fn(async () => ({ status: 'granted' })) }
const load = (variant, dev = false) => {
  let mod
  const prev = global.__DEV__
  global.__DEV__ = dev
  mockN.schedule.mockClear(); mockN.perm.mockClear(); mockN.req.mockClear()
  jest.isolateModules(() => {
    jest.doMock('expo-constants', () => ({ __esModule: true, default: { expoConfig: { extra: variant ? { appVariant: variant } : {} } } }))
    jest.doMock('expo-notifications', () => ({ scheduleNotificationAsync: mockN.schedule, getPermissionsAsync: mockN.perm, requestPermissionsAsync: mockN.req }))
    mod = require('../utils/sampleGiseHide')
  })
  global.__DEV__ = prev
  return mod
}
const flush = () => new Promise(r => setImmediate(r))

describe('store app "ADA" (no appVariant, production or none)', () => {
  for (const [label, variant, dev] of [['no appVariant', undefined, false], ['production', 'production', false], ['no appVariant, even in a dev bundle', undefined, true]]) {
    test(`${label}: off, the switch does nothing, no sample rows, no notification`, async () => {
      const m = load(variant, dev)
      expect(m.SAMPLE_GISE_ENABLED).toBe(false)
      m.setSampleGiseHide(true)
      await flush()
      expect(m.sampleGiseHideOn()).toBe(false)
      const rows = [{ event_id: 'a' }]
      expect(m.withSamplePlans(rows, true)).toBe(rows)
      expect(await m.fireSamplePlanCheck()).toBe(false)
      expect(mockN.schedule).not.toHaveBeenCalled()
    })
  }
})

describe('ADA Preview', () => {
  test('on: a hidden plan and a cancelled plan (v2 shape), one auto hide for Gizlenen, ONE local notification with the approved TR text', async () => {
    const m = load('preview')
    expect(m.SAMPLE_GISE_ENABLED).toBe(true)
    expect(m.sampleGiseHideOn()).toBe(false)
    const rows = [{ event_id: 'a' }]
    expect(m.withSamplePlans(rows, false)).toBe(rows)
    m.setSampleGiseHide(true)
    m.setSampleGiseHide(true)   // already on: no second notification
    await flush()
    expect(m.sampleGiseHideOn()).toBe(true)
    const out = m.withSamplePlans(rows, true)
    expect(out).toHaveLength(3)
    const [hidden, cancelled] = out
    expect(hidden).toMatchObject({ hidden: true, cancelled: false, ticket_url: null, sample: true })
    expect(cancelled).toMatchObject({ hidden: true, cancelled: true, ticket_url: null, sample: true })
    for (const r of [hidden, cancelled]) expect(r.event_id).not.toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-/)   // never a uuid: no query or write could match a real row
    const row = m.sampleHiddenRow()
    expect(row.hide_reason).toMatch(/^ADA-GIZLE\|sayfa_yok\|[\d\-T:.Z]+\|auto$/)
    expect(row.sample).toBe(true)
    expect(mockN.schedule).toHaveBeenCalledTimes(1)
    const { content, trigger } = mockN.schedule.mock.calls[0][0]
    expect(trigger).toBeNull()
    expect(content.title).toBe('Planındaki etkinliği kontrol et')
    expect(content.body).toBe(`${m.SAMPLE_HIDDEN_TITLE} artık Gişe Kıbrıs'ta görünmüyor. Gitmeden önce kontrol et.`)
    m.setSampleGiseHide(false)
    expect(m.sampleGiseHideOn()).toBe(false)
    expect(m.withSamplePlans(rows, false)).toBe(rows)
    m.setSampleGiseHide(true)
    await flush()
    expect(mockN.schedule).toHaveBeenCalledTimes(2)   // switching it on again is a new test run
  })
  test('permission denied: no notification, nothing thrown', async () => {
    const m = load('preview')
    mockN.perm.mockResolvedValueOnce({ status: 'denied' }); mockN.req.mockResolvedValueOnce({ status: 'denied' })
    expect(await m.fireSamplePlanCheck()).toBe(false)
    expect(mockN.schedule).not.toHaveBeenCalled()
  })
})

describe('in memory only, never the database', () => {
  const src = read('utils/sampleGiseHide.js').replace(/\/\/.*$/gm, '')
  test('imports nothing but React and the Preview flag; no Supabase, storage, fetch or push token; expo-notifications only inside the function', () => {
    expect(src.match(/^import .*$/gm)).toEqual(["import { useSyncExternalStore } from 'react'", "import { IS_PREVIEW_BUILD } from '../constants/redesign'"])
    expect(src).not.toMatch(/supabase|AsyncStorage|SecureStore|fetch\(|getExpoPushTokenAsync|getDevicePushTokenAsync/)
    expect(src.match(/require\('expo-notifications'\)/g)).toHaveLength(1)
  })
  test('the Hakkında switch renders only when SAMPLE_GISE_ENABLED; the admin row and plans go through the guarded helpers', () => {
    const sheets = read('components/shell/Sheets.js')
    expect(sheets).toMatch(/\{SAMPLE_GISE_ENABLED \? <SampleGiseSwitch \/> : null\}/)
    expect(sheets.match(/<SampleGiseSwitch/g)).toHaveLength(1)
    expect(read('components/MyPlans.js')).toMatch(/withSamplePlans\(sortPlans\(rows\), sampleGise\)/)
    expect(read('screens/AdminScreen.js')).toMatch(/filter === 'hidden' && sampleGise && !term/)
  })
})
