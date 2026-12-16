// Source guard: the push-tap routing in App.js must stay ONE path (takePushResponse), and every place that can close the
// duty list or a routed screen behind a push must leave a [push-route] breadcrumb for the logcat read on a Preview build.
const fs = require('fs')
const path = require('path')

// PUSH_ROUTE_APP_JS lets the red-first check point the guard at a deliberately broken scratch copy.
const app = fs.readFileSync(process.env.PUSH_ROUTE_APP_JS || path.join(__dirname, '..', 'App.js'), 'utf8')

function slice(from, to) {
  const s = app.indexOf(from)
  expect(s).toBeGreaterThan(-1)
  const e = app.indexOf(to, s + from.length)
  expect(e).toBeGreaterThan(s)
  return app.slice(s, e)
}

const warm = slice('addNotificationResponseReceivedListener', '}, [])')
const cold = slice('// Cold-start tap', '}, [session])')
const routing = slice('const routePush = data', "useEffect(() => {\n    const sub = Notifications.addNotificationResponseReceivedListener")

test('warm listener and cold-start path both go through takePushResponse', () => {
  expect(warm).toContain("takePushResponse(response, 'warm')")
  expect(cold).toContain("takePushResponse(parked, 'parked')")
  expect(cold).toContain("takePushResponse(r, 'cold')")
  expect(cold).toContain('getLastNotificationResponseAsync')
})

test('no screen comparison on push data in the handlers', () => {
  for (const body of [warm, cold, routing]) expect(body).not.toMatch(/screen\s*===/)
  expect(app).not.toMatch(/const screen\s*=\s*data\.screen/)
})

test.each([
  ['closeDutyList', 'function closeDutyList() {', '[push-route] reset closeDutyList'],
  ['oliNavigate', 'const oliNavigate = (target) => {', '[push-route] reset oliNavigate'],
  ['cityNavigate', 'const cityNavigate = (target) => {', '[push-route] reset cityNavigate'],
  ['ota-reload', 'await Updates.reloadAsync()', '[push-route] reset ota-reload'],
])('reset site %s logs a breadcrumb', (_n, anchor, line) => {
  const i = app.indexOf(anchor)
  expect(i).toBeGreaterThan(-1)
  const region = anchor.startsWith('await') ? app.slice(i - 200, i + anchor.length) : app.slice(i, i + 400)
  expect(region).toContain(line)
})

test('both back-chain closeDutyList calls log a breadcrumb', () => {
  const calls = app.match(/if \(showDutyList\) \{[^}]*closeDutyList\(\)[^}]*\}/g) ?? []
  expect(calls.length).toBe(2)
  for (const c of calls) expect(c).toContain('[push-route] reset backchain')
})

test('no [push-route] log interpolates an identifier, conversation, listing or code', () => {
  const lines = app.split('\n').filter(l => l.includes('[push-route]'))
  expect(lines.length).toBeGreaterThanOrEqual(7)
  for (const l of lines) expect(l).not.toMatch(/\$\{[^}]*(identifier|\bid\b|conversation|listing|code|token|user)/i)
})

test('both pushRoute calls pass the ktffFollow gate', () => {
  const calls = app.match(/pushRoute\(data, \{[^}]*\}\)/g) ?? []
  expect(calls.length).toBe(2)
  for (const c of calls) expect(c).toContain('ktffFollow: KTFF_FOLLOW')
})

test("routePush 'live_scores' only acts through openLiveScoresPush, which needs the flag and a positive league and week", () => {
  expect(routing).toContain("case 'live_scores': openLiveScoresPush(data); break")
  const fn = slice('const openLiveScoresPush = data => {', '  // The photo-review reminder')
  expect(fn).toContain('!KTFF_FOLLOW')
  expect(fn).toContain('Number(data?.league_id)')
  expect(fn).toContain('Number(data?.week)')
  expect(fn).toContain('setShowNotifs(false)')
  expect(fn).toContain('setShowLiveScores(true)')
  expect(fn).toContain('setLiveScoresOpenAt({ leagueId, week, at: Date.now() })')
})

test('the follow primer variant is wired to the Live Scores screen', () => {
  expect(app).toContain("requestWithPrimer('notifications', { variant: 'ktffFollow' })")
  expect(app).toContain('onAskPush={KTFF_FOLLOW ? askPushAfterFollow : undefined}')
  expect(app).not.toContain('claimGuestFollows')
  expect(app).toContain('onRequireAccount={requireAccount} />')
})

test('Canlı Skor following needs an account: the gate keeps its place and sign-up restores it', () => {
  expect(app).toContain("const live = messageKey === 'lsFollowGuestGate'")
  expect(app).toContain("gateKey === 'lsFollowGuestGate' ? 'lsFollowGuestCta'")
  const gate = slice('async function gateSignUp() {', '  async function selectLang')
  expect(gate).toContain('const gl = gateLiveScoresRef.current')
  expect(gate.indexOf('signOutThisDevice()')).toBeLessThan(gate.indexOf('setShowLiveScores(true)'))
  expect(gate).toContain('setLiveScoresOpenAt({ ...gl, at: Date.now() })')
  expect(app).toContain('gateMapEventsRef.current = null; gateLiveScoresRef.current = null; setGateKey(null)')
})

test('the follow-token effect runs for a signed-in account only, on a real device, and removes the old guest key', () => {
  const fx = slice('  // Following needs an account. The old guest mirror key goes', '  useEffect(() => {\n    // Guests hold a token too')
  expect(fx).toContain('!KTFF_FOLLOW || !session || isGuest(session)')
  expect(fx).toContain('AsyncStorage.removeItem(LEGACY_GUEST_KEY)')
  expect(fx).toContain('!Device.isDevice')
  expect(fx).toContain('syncFollowTokenForAccount(supabase, session.user.id')
  expect(fx).toContain('[session?.user?.id]')
})
