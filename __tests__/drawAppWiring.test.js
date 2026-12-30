/* eslint-env jest */
// How App.js wires the weekly draw, in the source-reading style of pushRouteSource.test.js; the handlers'
// own bodies are run against recorded setters. The back chain is scripts/check-back-chain.cjs.
import fs from 'fs'
import path from 'path'
import { pushRoute } from '../utils/pushRoute'
import { notificationRoute } from '../utils/notificationRoute'
import { drawTarget } from '../utils/checkinDraw'

const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8')
const app = read(process.env.DRAW_APP_SRC || 'App.js')
const map = read('screens/ExploreMapScreen.js')

// The { } block that opens at the end of `anchor`.
function block(anchor) {
  const at = app.indexOf(anchor)
  expect(at).toBeGreaterThan(-1)
  let i = at + anchor.length - 1, depth = 0, j = i
  for (; j < app.length; j++) {
    if (app[j] === '{') depth++
    else if (app[j] === '}' && !--depth) break
  }
  return app.slice(i + 1, j)
}

// Runs a body with every set*/open*/close* name recorded and everything else taken from `scope`.
function run(body, scope = {}, args = {}) {
  const calls = []
  const ctx = new Proxy({}, {
    has: (_, k) => typeof k === 'string' && !(k in args) && k !== 'args' && !(k in globalThis && !(k in scope)),
    get: (_, k) => {
      if (k === Symbol.unscopables) return undefined
      if (k in scope) return scope[k]
      if (/^(set|open|close)[A-Z]/.test(k)) return (...a) => { calls.push([k, ...a]) }
      return undefined
    },
  })
  new Function('ctx', 'args', `with (ctx) { const { ${Object.keys(args).join(', ')} } = args; ${body} }`)(ctx, args)
  return calls
}
const names = calls => calls.map(c => c[0])

test('openDraw clears what sits above the draw, then opens it; off it does nothing', () => {
  const body = block('function openDraw(target) {')
  const calls = run(body, { CHECKIN_DRAW: true, NO_DRAW_ROLES: [] }, { target: { view: 'prize' } })
  expect(names(calls)).toEqual(['setShowDutyList', 'setShowNotifs', 'setShowLegal', 'setShowDraw'])
  expect(calls[3][1]).toEqual({ view: 'prize', at: expect.any(Number) })
  expect(run(body, { CHECKIN_DRAW: false, NO_DRAW_ROLES: [] }, { target: { view: 'main' } })).toEqual([])
  expect(run(body, { CHECKIN_DRAW: true, NO_DRAW_ROLES: [] }, { target: null })).toEqual([])
})

test.each(['admin', 'provider', 'estate_agent', 'organizer', 'home_service_provider', 'insurance_provider'])(
  'openDraw does nothing for a %s account', role => {
    const roles = new Function(`return ${/const NO_DRAW_ROLES = (\[[^\]]*\])/.exec(app)[1]}`)()
    const scope = { CHECKIN_DRAW: true, NO_DRAW_ROLES: roles, profile: { role } }
    expect(run(block('function openDraw(target) {'), scope, { target: { view: 'prize' } })).toEqual([])
    expect(run(block('function openDraw(target) {'), { ...scope, profile: { role: 'customer' } }, { target: { view: 'prize' } })).toHaveLength(4)
    expect(app).toMatch(/useEffect\(\(\) => \{\s*if \(showDraw && NO_DRAW_ROLES\.includes\(profile\?\.role\)\) setShowDraw\(null\)/)
  })

describe('push', () => {
  const body = block('const routePush = data => {')
  const tap = (data, on, legal = false) => run(body, { CHECKIN_DRAW: on, pushRoute, drawTarget, MODULE_FLAGS: {}, KTFF_FOLLOW: false, dutyFromPushRef: { current: false }, drawLegalRef: { current: legal } }, { data })

  test('a draw push opens the main view', () => {
    expect(tap({ screen: 'draw' }, true)).toEqual([['openDraw', { view: 'main' }]])
  })

  test('switched off, a draw push does nothing', () => {
    expect(tap({ screen: 'draw' }, false)).toEqual([])
  })

  test('any other destination closes the draw first', () => {
    expect(tap({ screen: 'profile' }, true)).toEqual([['setShowDraw', null], ['setActiveTab', 'profile']])
    expect(tap({ screen: 'duty' }, true)[0]).toEqual(['setShowDraw', null])
    expect(tap({ screen: 'no-such-screen' }, true)).toEqual([])
  })

  test('a privacy page the draw opened closes with it, and only that one', () => {
    expect(names(tap({ screen: 'profile' }, true, true))).toContain('setShowLegal')
    expect(names(tap({ screen: 'profile' }, true))).not.toContain('setShowLegal')
  })

  test('both pushRoute calls pass the gate', () => {
    const calls = app.match(/pushRoute\(data, \{[^}]*\}\)/g) ?? []
    expect(calls.length).toBe(2)
    for (const c of calls) expect(c).toContain('checkinDraw: CHECKIN_DRAW')
  })
})

describe('notification row', () => {
  const body = block('onNotifPress={item => {')
  const press = (type, on = true) => run(body,
    { CHECKIN_DRAW: on, drawTarget, notificationRoute, listingTapRef: { current: { cancel() {}, run() {} } } },
    { item: { type } })

  test.each([
    ['draw_win', { view: 'prize' }],
    ['guardian_request', { view: 'guardian' }],
    ['guardian_ended', { view: 'main', ended: true }],
  ])('%s closes notifications and opens the draw', (type, target) => {
    expect(press(type)).toEqual([['closeNotifs'], ['openDraw', target]])
  })

  test('switched off, the row behaves as before', () => {
    expect(press('draw_win', false)).toEqual([['setShowDutyList', true]])
  })
})

test('the two ways out close everything above the tabs', () => {
  const closed = []
  const calls = run(block('function leaveDrawFor(tab) {'), { oliNavigateRef: { current: t => closed.push(t) } }, { tab: 'map' })
  expect(closed).toEqual([null])
  expect(calls).toEqual([['setSelectedFacility', null], ['setUnclaimedFacility', null], ['setOpenedEvent', null], ['setShowDraw', null], ['setActiveTab', 'map']])
})

test('one content branch, gated, after notifications, above the tab screens; state above the selector', () => {
  const branch = app.indexOf('} else if (showDraw && CHECKIN_DRAW) {')
  expect(branch).toBeGreaterThan(app.indexOf('} else if (showNotifs) {'))
  expect(branch).toBeLessThan(app.indexOf('} else if (showEvents) {'))
  expect(app.indexOf('const [showDraw, setShowDraw]')).toBeLessThan(app.indexOf("profile.role === 'admin' && !adminPreview"))
  expect(app.match(/<DrawScreen/g)).toHaveLength(1)
  const body = app.slice(branch, app.indexOf('} else if (showEvents) {'))
  expect(body).toContain('showLegal ? <LegalScreen')
  expect(body).toContain('onCreateAccount={gateSignUp}')
  expect(body).toContain("leaveDrawFor('profile'); setDobFocusAt(Date.now())")
  expect(body).toContain("leaveDrawFor('map'); setMapRoutesMode(false); setMapEventsMode(false); setMapEventRange(null)")
})

test('a new account, the guided chat and the city card all close it', () => {
  expect(block('if (uid !== prevUidRef.current) {')).toContain('setShowDraw(null)')
  expect(block('const oliNavigate = (target) => {')).toContain('setShowDraw(null)')
  expect(block('const cityNavigate = (target) => {')).toContain('setShowDraw(null)')
})

test('the map gets the opener only when on, and mounts the card only with it', () => {
  expect(app.match(/onOpenDraw=/g)).toHaveLength(3)
  expect(app).toContain("onOpenDraw={CHECKIN_DRAW ? () => openDraw({ view: 'main' }) : undefined}")
  expect(map.match(/<DrawMapEntry/g)).toHaveLength(1)
  expect(map).toContain('{CHECKIN_DRAW && !!onOpenDraw && <DrawMapEntry ')
  expect(map).toContain('hidden={routesMode || eventsMode || hotelsMode || !!selected || !!googlePlace || !!eventSheet || nearOpen}')
})

test('the birth date row can be asked for with either switch, and only then', () => {
  expect(app).toContain('dobFocusAt={EVENTS_ORGANISER || CHECKIN_DRAW ? dobFocusAt : null}')
})
