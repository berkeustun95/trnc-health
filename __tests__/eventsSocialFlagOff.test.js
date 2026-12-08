// Events social gating: every social entry point sits behind EVENTS_SOCIAL, so EVENTS_SOCIAL_LIVE is the one switch.
// Source-level (no RN render). The flag is ON since the 2026-12-08 go-live flip (Berke); turning it back off must again
// render and route nothing new, which the gating checks below keep true.
const fs = require('fs')
const path = require('path')
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8')

// Lines that use a social entry point without EVENTS_SOCIAL on the same line or the line before.
function ungated(src, needles) {
  const lines = src.split('\n')
  const bad = []
  lines.forEach((ln, i) => {
    if (/^\s*(import|\/\/)/.test(ln) || /^\s*(export\s+)?(default\s+)?function\s/.test(ln)) return
    if (!needles.some(n => ln.includes(n))) return
    if (!/EVENTS_SOCIAL/.test(ln) && !/EVENTS_SOCIAL/.test(lines[i - 1] || '')) bad.push(`${i + 1}: ${ln.trim()}`)
  })
  return bad
}

const SITES = [
  ['screens/EventsScreen.js', ['<GoingToggle', '<ShareSheet', "icon: 'share-outline'", 'icon="share-outline"', 'DATE_FILTERS_SOCIAL :']],
  ['screens/ProfileScreen.js', ['<MyPlans']],
  ['screens/ExploreMapScreen.js', ['<EventMapSheet']],
]

describe('Events social flag-off parity', () => {
  test('flag is true (go-live 2026-12-08) and the preview/dev switch derives from it', () => {
    expect(read('constants/flags.js')).toMatch(/^export const EVENTS_SOCIAL_LIVE = true\s*$/m)
    expect(read('scripts/check-module-flags.mjs')).toMatch(/^\s*EVENTS_SOCIAL_LIVE:\s+true,/m)
    expect(read('constants/redesign.js')).toMatch(/export const EVENTS_SOCIAL = EVENTS_SOCIAL_LIVE \|\| .*__DEV__.* \|\| IS_PREVIEW_BUILD/)
    expect(read('scripts/check-module-flags.mjs')).toMatch(/EVENTS_SOCIAL_LIVE/)
  })

  test.each(SITES)('%s: every social entry point is behind EVENTS_SOCIAL', (file, needles) => {
    const src = read(file)
    expect(needles.some(n => src.includes(n))).toBe(true)
    expect(ungated(src, needles)).toEqual([])
  })

  test('positive control: removing the gate is seen', () => {
    for (const [file, needles] of SITES) {
      const broken = read(file).replace(/EVENTS_SOCIAL/g, 'true')
      expect(ungated(broken, needles).length).toBeGreaterThan(0)
    }
  })

  test('map chip list is the untouched constant when the flag is off', () => {
    const src = read('screens/ExploreMapScreen.js')
    expect(src).toMatch(/const EVENT_RANGES = EVENTS_SOCIAL \? MAP_EVENT_RANGES_SOCIAL : MAP_EVENT_RANGES/)
    expect(src).toMatch(/const eventsAsMode = !EVENTS_SOCIAL && eventsMode/)
    expect(read('constants/mapEvents.js')).not.toMatch(/tonight[\s\S]{0,40}MAP_EVENT_RANGES = /)
  })

  test('App.js: deep links, push routes and the parked-going effect are gated', () => {
    const app = read('App.js')
    expect(app).toContain('const evId = EVENTS_SOCIAL ? parseEventDeepLink(url) : null')
    expect(app).toContain('if (EVENTS_SOCIAL && (evId || isEventsListDeepLink(url)))')
    expect(app).toContain("case 'event': if (EVENTS_SOCIAL && data.event_id)")
    expect(app).toMatch(/case 'event_directions': \{\n\s*if \(!EVENTS_SOCIAL\) break/)
    expect(app).toContain('if (!EVENTS_SOCIAL || !duyuruReady || !session || isGuest(session)) return')
    expect(app).toContain('onOpenEvent={EVENTS_SOCIAL ? openEventFromHome : null}')
    expect(app).toContain('onGoingAdded={EVENTS_SOCIAL ? askPushAfterGoing : undefined}')
  })
})
