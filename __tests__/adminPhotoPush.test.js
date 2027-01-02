// The admin photo-review reminder push (20261196, data { screen: 'admin', tab: 'marketplace', view: 'photos' }) opens
// AdminScreen → Bandabuliya → Photos, from the warm tap listener AND the cold-start handler; a dark bundle ignores it;
// Bandabuliya's own pushes (screen 'marketplace' / 'marketplace_conversation') route exactly as before.
const fs = require('fs')
const path = require('path')

const PUSH = { screen: 'admin', tab: 'marketplace', view: 'photos' }

// The flag is always forced (never the repo value), so flipping Bandabuliya on or off needs no test edit.
const load = ({ dev = false, variant, flag = true } = {}) => {
  jest.resetModules()
  global.__DEV__ = dev
  jest.doMock('expo-constants', () => ({ __esModule: true, default: { expoConfig: { extra: variant ? { appVariant: variant } : {} } } }))
  jest.doMock('../constants/flags', () => {
    const real = jest.requireActual('../constants/flags')
    return { ...real, MODULE_FLAGS: { ...real.MODULE_FLAGS, marketplace: flag } }
  })
  return require('../utils/notificationRoute').adminPushRequest
}
const devBefore = global.__DEV__
afterAll(() => { global.__DEV__ = devBefore })

describe('adminPushRequest', () => {
  test('flag on: the reminder asks for the Bandabuliya tab, Photos view', () => {
    expect(load()(PUSH)).toEqual({ tab: 'Bandabuliya', view: 'Photos' })
  })
  test('flag off on a production bundle: ignored', () => {
    expect(load({ flag: false })(PUSH)).toBeNull()
  })
  test('flag off on ADA Preview: ignored too (MARKETPLACE_PREVIEW false); control: a dev bundle still opens it', () => {
    expect(load({ variant: 'preview', flag: false })(PUSH)).toBeNull()
    expect(load({ dev: true, flag: false })(PUSH)).toEqual({ tab: 'Bandabuliya', view: 'Photos' })
  })
  test("Bandabuliya's own pushes and other admin data are not this route", () => {
    const req = load()
    expect(req({ screen: 'marketplace', listing_id: 'l1' })).toBeNull()
    expect(req({ screen: 'marketplace_conversation', conversation_id: 'c1' })).toBeNull()
    expect(req({ screen: 'admin', tab: 'cars' })).toBeNull()
    expect(req({})).toBeNull()
    expect(req(undefined)).toBeNull()
  })
})

describe('App.js / AdminScreen.js wiring', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8')
  const admin = fs.readFileSync(path.join(__dirname, '..', 'screens', 'AdminScreen.js'), 'utf8')
  const between = (src, from, to) => { const a = src.indexOf(from); const b = src.indexOf(to, a); expect(a).toBeGreaterThan(-1); expect(b).toBeGreaterThan(a); return src.slice(a, b) }

  test('the one tap router sends admin to openAdminPush and Bandabuliya to openMarketplacePush (every path goes through it)', () => {
    const routing = between(app, 'const routePush = data', 'const takePushResponse')
    expect(routing).toContain("case 'admin': openAdminPush(data); break")
    expect(routing).toContain("case 'marketplace': openMarketplacePush(data); break")
    const handlers = between(app, 'addNotificationResponseReceivedListener(', '}, [session])')
    expect(handlers).toContain("takePushResponse(response, 'warm')")
    expect(handlers).toContain("takePushResponse(r, 'cold')")
  })

  test("openMarketplacePush is unchanged: 'marketplace' still opens the listing, the chat its thread", () => {
    const mk = between(app, 'const openMarketplacePush = data => {', 'const openAdminPush')
    expect(mk).toContain("if (data.screen === 'marketplace_conversation') { setShowMarketplace({ view: 'inbox', conversationId: data.conversation_id ?? null }); return true }")
    expect(mk).toContain("if (data.screen === 'marketplace') { setShowMarketplace({ view: 'listing', listingId: data.listing_id ?? null }); return true }")
    expect(mk).not.toContain('admin')
  })

  test('openAdminPush closes any preview and sets a nonced request; AdminScreen gets it; the state sits above the selector', () => {
    const fn = between(app, 'const openAdminPush = data => {', '\n  }\n')
    expect(fn).toContain('adminPushRequest(data)')
    expect(fn).toContain('setAdminPreview(null)')
    expect(fn).toContain('setAdminOpen({ ...req, at: Date.now() })')
    const selector = app.indexOf("profile.role === 'admin' && !adminPreview")
    expect(app.indexOf('const [adminOpen, setAdminOpen] = useState(null)')).toBeGreaterThan(-1)
    expect(app.indexOf('const [adminOpen, setAdminOpen] = useState(null)')).toBeLessThan(selector)
    expect(between(app, "profile.role === 'admin' && !adminPreview", "profile.role === 'provider'"))
      .toContain('openRequest={adminOpen} onOpenRequestHandled={() => setAdminOpen(null)}')
  })

  test('AdminScreen opens the tab on each new request and remounts MarketplaceTab on the requested view by its nonce', () => {
    const eff = between(admin, 'if (!openRequest) return', '}, [openRequest?.at, pinBusy])')
    expect(eff).toContain('setTab(openRequest.tab)')
    expect(eff).toContain("setShell('more')")
    expect(eff).toContain('setMkOpen({ at: openRequest.at, view: openRequest.view })')
    expect(admin).toContain("<MarketplaceTab key={mkOpen?.at ?? 'tab'} initialView={mkOpen?.view} />")
    expect(admin).toMatch(/function MarketplaceTab\(\{ initialView = 'Photos' \}\) \{\n {2}const \[view, setView\] += useState\(initialView\)/)
  })

  test('the Bandabuliya urgency rows keep the sibling label; the wait sits on its own line beneath', () => {
    const home = between(admin, 'const mkRow = MARKETPLACE', '</TouchableOpacity>')
    expect(home).toContain("'Bandabuliya photo queue could not be checked' : 'Bandabuliya photos to review'")
    expect(home).toContain('<View style={{ flex: 1 }}>')
    expect(home).toContain('<Text style={s.cardSub}>Oldest waiting {photoWait(mkOldestAt)}</Text>')
    const dash = between(admin, "stats.pendingMkPhotos !== 0 && stats.pendingMkPhotos !== undefined", '\n')
    expect(dash).toContain("'Bandabuliya photos to review', sub: stats.pendingMkPhotos !== null && stats.mkOldestAt ? `Oldest waiting ${photoWait(stats.mkOldestAt)}` : null")
    const render = between(admin, '{urgencies.map(u => (', '))}')
    expect(render).toContain('{u.sub ? <Text style={s.cardSub}>{u.sub}</Text> : null}')
    expect(admin).not.toContain('mkPhotosLabel')
  })

  test('a request during a Restaurant PIN issue waits, unconsumed, and runs once the tab lock clears', () => {
    const eff = between(admin, 'if (!openRequest) return', '}, [openRequest?.at, pinBusy])')
    const bail = eff.indexOf('if (pinBusy) return')
    expect(bail).toBeGreaterThan(-1)
    expect(bail).toBeLessThan(eff.indexOf('setTab(openRequest.tab)'))
    expect(bail).toBeLessThan(eff.indexOf('onOpenRequestHandled?.()'))
  })
})

describe('adminPushRequest: Data jobs', () => {
  test('opens the Data jobs tab, with or without the Bandabuliya flag', () => {
    expect(load()({ screen: 'admin', tab: 'datajobs' })).toEqual({ tab: 'DataJobs' })
    expect(load({ flag: false })({ screen: 'admin', tab: 'datajobs' })).toEqual({ tab: 'DataJobs' })
  })
  test('other tabs and screens are not this route', () => {
    const req = load()
    expect(req({ screen: 'marketplace', tab: 'datajobs' })).toBeNull()
    expect(req({ screen: 'admin', tab: 'datajob' })).toBeNull()
  })
})

describe('adminPushRequest: Rental monthly close', () => {
  test('opens the Rental tab, with or without the Bandabuliya flag', () => {
    expect(load()({ screen: 'admin', tab: 'Rental' })).toEqual({ tab: 'Rental' })
    expect(load({ flag: false })({ screen: 'admin', tab: 'Rental' })).toEqual({ tab: 'Rental' })
    expect(load()({ screen: 'marketplace', tab: 'Rental' })).toBeNull()
  })
})

describe('adminPushRequest: organiser review alert', () => {
  test("the server's {screen:'admin', tab:'events'} (20261290) opens the Events tab, with or without the Bandabuliya flag", () => {
    const sql = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'migrations', '20261290_events_organiser.sql'), 'utf8')
    expect(sql).toContain("jsonb_build_object('screen', 'admin', 'tab', 'events')")
    expect(load()({ screen: 'admin', tab: 'events' })).toEqual({ tab: 'Events' })
    expect(load({ flag: false })({ screen: 'admin', tab: 'events' })).toEqual({ tab: 'Events' })
    expect(load()({ screen: 'marketplace', tab: 'events' })).toBeNull()
    expect(fs.readFileSync(path.join(__dirname, '..', 'screens', 'AdminScreen.js'), 'utf8')).toMatch(/const TABS = \[[^\]]*'Events'/)
  })
})
