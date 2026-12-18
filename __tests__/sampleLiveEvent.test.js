// The Preview-only sample live event (utils/sampleLiveEvent.js, Berke 18 Dec 2026): never in the store app "ADA",
// never written to or read from the database, gone when the app closes.
import { readFileSync } from 'fs'
import { join } from 'path'

const read = f => readFileSync(join(__dirname, '..', f), 'utf8')
const load = (variant, dev = false) => {
  let mod
  const prev = global.__DEV__
  global.__DEV__ = dev
  jest.isolateModules(() => {
    jest.doMock('expo-constants', () => ({ __esModule: true, default: { expoConfig: { extra: variant ? { appVariant: variant } : {} } } }))
    mod = require('../utils/sampleLiveEvent')
  })
  global.__DEV__ = prev
  return mod
}
const LEFKOSA_PARTNER = { lat: 35.1901, lng: 33.3600, kind: 'eatery' }
const GIRNE_PARTNER = { lat: 35.3360, lng: 33.3190, kind: 'eatery' }

describe('store app "ADA" (no appVariant, production or none)', () => {
  for (const [label, variant, dev] of [['no appVariant', undefined, false], ['production', 'production', false], ['no appVariant, even in a dev bundle', undefined, true]]) {
    test(`${label}: off, the switch does nothing, rows pass through unchanged`, () => {
      const m = load(variant, dev)
      expect(m.SAMPLE_ENABLED).toBe(false)
      m.setSampleLive(true)
      expect(m.sampleLiveOn()).toBe(false)
      const rows = [{ id: 'a' }]
      expect(m.withSample(rows, true, [LEFKOSA_PARTNER])).toBe(rows)
    })
  }
})

describe('ADA Preview', () => {
  test('off until switched on; on adds exactly one live row, clearly fake, beside a Lefkoşa partner logo', () => {
    const m = load('preview')
    expect(m.SAMPLE_ENABLED).toBe(true)
    expect(m.sampleLiveOn()).toBe(false)
    const rows = [{ id: 'a' }]
    expect(m.withSample(rows, false, [LEFKOSA_PARTNER])).toBe(rows)
    const t0 = Date.now()
    m.setSampleLive(true)
    expect(m.sampleLiveOn()).toBe(true)
    const out = m.withSample(rows, true, [GIRNE_PARTNER, LEFKOSA_PARTNER])
    expect(out).toHaveLength(2)
    const e = out[1]
    expect(e.sample).toBe(true)
    expect(e.title).toBe('ÖRNEK ETKİNLİK – test')
    expect(e.id).not.toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-/)   // never a uuid: no query or write could ever match a real row
    expect(e.ticket_url).toBeNull()
    expect(e.is_nightlife).toBe(false)
    expect(e.longitude).toBe(LEFKOSA_PARTNER.lng)
    expect(e.latitude).toBeGreaterThan(LEFKOSA_PARTNER.lat)
    expect(e.latitude - LEFKOSA_PARTNER.lat).toBeLessThan(0.001)   // beside it, not across town
    expect(Date.parse(e.start_date)).toBeLessThan(t0)
    expect(Date.parse(e.end_date)).toBeGreaterThan(t0 + 3600 * 1000)
    m.setSampleLive(false)
    expect(m.sampleLiveOn()).toBe(false)
    expect(m.withSample(rows, true, [LEFKOSA_PARTNER])).toBe(rows)
  })
  test('no partner logo in Lefkoşa yet: still placed in Lefkoşa', () => {
    const m = load('preview')
    m.setSampleLive(true)
    const e = m.withSample([], true, [GIRNE_PARTNER])[0]
    expect(e.latitude).toBeGreaterThan(35.14); expect(e.latitude).toBeLessThan(35.23)
    expect(e.longitude).toBeGreaterThan(33.29); expect(e.longitude).toBeLessThan(33.43)
  })
})

describe('in memory only, never the database', () => {
  const src = read('utils/sampleLiveEvent.js').replace(/\/\/.*$/gm, '')
  test('the module imports neither Supabase nor any storage, and nothing but React and the Preview flag', () => {
    const imports = src.match(/^import .*$/gm)
    expect(imports).toEqual(["import { useSyncExternalStore } from 'react'", "import { IS_PREVIEW_BUILD } from '../constants/redesign'"])
    expect(src).not.toMatch(/supabase|AsyncStorage|SecureStore|fetch\(/)
  })
  test('the map sheet shows no Gidiyorum (which reads and writes event_going) and no details page for it', () => {
    const sheet = read('components/events/EventMapSheet.js')
    expect(sheet).toMatch(/\{e\.sample !== true && \(\s*<GoingToggle /)
    expect(sheet).toMatch(/\{e\.sample !== true && <Button variant="text" icon="chevron-forward"/)
  })
  test('every way to an event page on the map goes through openEventPage, which keeps the sample on its sheet', () => {
    const map = read('screens/ExploreMapScreen.js')
    expect(map.match(/onSelectEvent\?\.\(/g)).toHaveLength(1)
    expect(map).toMatch(/const openEventPage = useCallback\(e => \(e\?\.sample === true \? setEventSheet\(e\) : onSelectEvent\?\.\(e\)\)/)
    expect(map).toMatch(/SAMPLE_ENABLED \? withSample\(loadedEventRows, sampleOn, samplePartners\) : loadedEventRows/)
  })
  test('the switch in Hakkında renders only when SAMPLE_ENABLED', () => {
    const sheets = read('components/shell/Sheets.js')
    expect(sheets).toMatch(/\{SAMPLE_ENABLED \? <SampleLiveSwitch \/> : null\}/)
    expect(sheets.match(/<SampleLiveSwitch/g)).toHaveLength(1)
  })
})
