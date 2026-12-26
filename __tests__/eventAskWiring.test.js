// "Gidiyorum" event-reminder ask: wiring (source level, like eventsSocialFlagOff) and the proof that no profiles.push_token writer can run for an
// event-only phone. The flag is dark; with it off the going toggle asks exactly what it did before.
const fs = require('fs')
const path = require('path')
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8')
const app = read('App.js')
const cut = (src, a, b) => { const i = src.indexOf(a), j = src.indexOf(b, i); if (i < 0 || j < 0) throw new Error(`anchor: ${a} .. ${b}`); return src.slice(i, j) }

const LANGS = ['English', 'Turkish', 'Arabic', 'Russian', 'Greek', 'French', 'Spanish', 'German', 'Persian']

describe('the flag is dark and registered', () => {
  test('false in flags.js, baselined false in the guard, derived with Preview/dev like its siblings', () => {
    expect(read('constants/flags.js')).toMatch(/^export const EVENT_REMINDER_ASK_LIVE = false\s*$/m)
    expect(read('scripts/check-module-flags.mjs')).toMatch(/^\s*EVENT_REMINDER_ASK_LIVE:\s+false,/m)
    expect(read('constants/redesign.js')).toMatch(/export const EVENT_REMINDER_ASK = EVENTS_SOCIAL && \(EVENT_REMINDER_ASK_LIVE \|\| .*__DEV__.* \|\| IS_PREVIEW_BUILD\)/)
  })
  test('the guard refuses a flip: its own comparison reads the baseline for this key', () => {
    const g = read('scripts/check-module-flags.mjs')
    expect(g).toContain('for (const [k, want] of Object.entries(EXPECTED_SCALARS))')
    expect(g).toMatch(/EVENT_REMINDER_ASK_LIVE:\s+false/)
  })
})

// Lines that use an entry point of the ask without EVENT_REMINDER_ASK on the same line or one of the twelve before it (the guard of a block).
function ungated(src, needles) {
  const lines = src.split('\n')
  const bad = []
  lines.forEach((ln, i) => {
    if (/^\s*(import|\/\/)/.test(ln) || /^\s*(async )?function\s/.test(ln)) return
    if (!needles.some(n => ln.includes(n))) return
    if (!lines.slice(Math.max(0, i - 12), i + 1).some(l => l.includes('EVENT_REMINDER_ASK'))) bad.push(`${i + 1}: ${ln.trim()}`)
  })
  return bad
}
const NEEDLES = ['askEventAfterSignUp(', 'resaveEventAddress(', 'resumeEventSettings(', 'KEY_EVENT_PUSH_ON)']

describe('flag off: the going toggle asks exactly what it did before', () => {
  test('askPushAfterGoing: the flag branch is the FIRST statement, the old body follows untouched', () => {
    const fn = cut(app, 'async function askPushAfterGoing(startDate) {', '  // "Gidiyorum" with EVENT_REMINDER_ASK')
    expect(fn.split('\n')[1].trim()).toBe('if (EVENT_REMINDER_ASK) return askEventRemindersAfterGoing(startDate)')
    expect(fn).toContain("if (status !== 'granted') { pushPrimerVariant.current = 'eventGoing'; setPushRetry(n => n + 1) }")
  })
  test('every entry point of the ask in App.js is behind EVENT_REMINDER_ASK', () => {
    expect(ungated(app, NEEDLES)).toEqual([])
  })
  test('positive control: removing the gate is seen', () => {
    expect(ungated(app.replace(/EVENT_REMINDER_ASK/g, 'true'), NEEDLES).length).toBeGreaterThan(0)
  })
  test('the Gidiyorum callers still pass askPushAfterGoing, and the parked tap still runs only on EVENTS_SOCIAL', () => {
    expect(app).toContain('onGoingAdded={EVENTS_SOCIAL ? askPushAfterGoing : undefined}')
    expect(app).toContain('onGoingAdded={askPushAfterGoing}')
    expect(app).toContain('if (!EVENTS_SOCIAL || !duyuruReady || !session || isGuest(session)) return')
  })
  test('the launch effect for the ask and the settings return stop at the flag', () => {
    const fx = cut(app, '  useEffect(() => {\n    if (!EVENT_REMINDER_ASK ||', '  }, [session?.user?.id, profileUid, profile?.role, pendingLang])')
    expect(fx).toMatch(/if \(!EVENT_REMINDER_ASK \|\| !session \|\| isGuest\(session\)/)
  })
  test('the only unconditional piece is the forget retry, which does nothing without a stored event token', () => {
    expect(app).toContain('useEffect(() => { retryEventForget().catch(() => {}) }, [])')
  })
  test('GoingToggle hands its startDate on; the other props are as before', () => {
    const g = read('components/events/GoingToggle.js')
    expect(g).toContain('if (next) onGoingAdded?.(startDate)')
    expect(g).toContain('const next = !going')
  })
  test('the ask has no place in the Keşfet sheet but the host: the sheet keeps hosting the primer, back dismisses it', () => {
    const sheet = read('components/events/EventMapSheet.js')
    expect(sheet).toContain('overlay={REDESIGN ? <PermissionPrimer lang={lang} /> : null}')
    expect(sheet).toContain('onBackFirst={REDESIGN ? dismissPrimer : undefined}')
  })
})

describe('guests, providers, other dialogs', () => {
  test('App hands the real screen state to eventAskBlocked (behaviour is tested in eventAskDecisions.test.js)', () => {
    const blk = cut(app, 'eventAskBlockedRef.current = eventAskBlocked({', '  // Seen, NOT accepted')
    for (const need of ['guest: !!session && isGuest(session)', 'profileMatches: !!session && profileUid === session.user.id', 'role: profile?.role', 'onbPending', 'gateActive', 'sheetUp: sheetUpRef.current', 'splashUp', 'signOutAsk', 'gateKey || profileGateKey']) expect(blk).toContain(need)
  })
  test('the entry point refuses a guest, a blocked screen and a backgrounded app before anything runs', () => {
    const fn = cut(app, 'async function askEventRemindersAfterGoing(startDate) {', '  // The guest who signed up')
    expect(fn).toContain('!sess || isGuest(sess) || eventAskBlockedRef.current || AppState.currentState !== \'active\'')
  })
  test('canGetMatchPush is customer and admin only', () => {
    const { canGetMatchPush } = require('../utils/ktffFollow')
    expect([canGetMatchPush('customer'), canGetMatchPush('admin')]).toEqual([true, true])
    for (const r of ['provider', 'home_service_provider', 'estate_agent', 'organizer', undefined, null]) expect(canGetMatchPush(r)).toBe(false)
  })
  test('the parked guest tap: the insert\'s error is checked, only a saved going (or 23505) asks, after the going read is released', () => {
    const fx = cut(app, '  // A "Gidiyorum" tap parked by a guest', '  // A parked ada://isletme-bagla')
    expect(fx).toContain("const ins = await supabase.from('event_going').insert(")
    expect(fx).toContain("return EVENT_REMINDER_ASK && (!ins?.error || ins.error.code === '23505') ? id : null")
    expect(fx).toContain(').then(id => { if (id) askEventAfterSignUp(id) })')
    expect(app).toContain('gone: () => sessionRef.current?.user?.id !== uid || isGuest(sessionRef.current)')   // another account never gets this account's ask
    expect(fx).toContain('!duyuruReady')   // never during Screen 2 / gates: the effect only runs once the user is in the app
  })
})

describe('no writer of profiles.push_token can run for an event-only phone', () => {
  const region = cut(app, 'async function registerEventAddress() {', '  // The Friday digest')

  test('the event ask never calls a general writer, a retry bump or a general yes', () => {
    expect(region).not.toMatch(/savePushToken\(|saveGuestPushToken\(|registerDutyPush|enableDutyPush|setPushRetry|rememberDutyOffer\(OFFER_GRANTED|OFFER_GRANTED|set_guest_push|from\('profiles'\)\.update/)
    const logic = read('utils/eventAsk.js').split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n')
    expect(logic).not.toMatch(/savePushToken|saveGuestPushToken|set_guest_push|profiles/)
    expect(logic).not.toMatch(/setItem\(KEY_DUTY_OFFER, OFFER_GRANTED|offer\.set\(OFFER_GRANTED/)   // it only READS a general yes, never writes one
  })
  test('the event address is written ONLY through save_event_push (never a table write)', () => {
    const s = read('utils/signOut.js')
    const save = cut(s, 'export function saveEventPushToken', '// Two phones, one account')
    expect(save).toContain("supabase.rpc('save_event_push'")
    expect(save).not.toMatch(/\.update\(|\.upsert\(|\.insert\(|profiles/)
  })
  test('every general writer in App.js, and what stops it for an event-only phone', () => {
    const calls = [...app.matchAll(/\b(savePushToken|saveGuestPushToken)\(token/g)].map(m => m[1])
    expect(calls).toEqual(['saveGuestPushToken', 'savePushToken', 'saveGuestPushToken', 'savePushToken'])   // registerDutyPush x2, the launch/tap effect x2
    // 1. the effect: matchOnlyAtRetry (this process) and launchMayRegisterPush("later" is stored: every later launch) both stop it before the token is read
    const fx = cut(app, '    // Guests hold a token too', '  }, [session, pushRetry, onbPending])')
    const iMatch = fx.indexOf('if (matchOnlyAtRetry.current === pushRetry) return')
    const iLaunch = fx.indexOf('if (pushRetry === 0 && !launchMayRegisterPush(dutyOfferRef.current)) return')
    expect(iMatch).toBeGreaterThan(0); expect(iLaunch).toBeGreaterThan(iMatch)
    expect(iLaunch).toBeLessThan(fx.indexOf('registerPushToken()'))
    // 2. registerDutyPush is reached only from Screen 2 / the second offer / the direct question: general yes by design (rememberDutyOffer(OFFER_GRANTED) clears the event yes)
    const users = [...app.matchAll(/\b(registerDutyPush|enableDutyPush)\b/g)].length
    expect(users).toBeGreaterThan(0)
    // 3. the hold of the event ask stores "later" and sets the marker before the phone is asked
    const hold = cut(region, '      hold: async () => {', '      clearOld:')
    expect(hold).toContain('matchOnlyAtRetry.current = pushRetryRef.current')
    expect(hold).toContain('await holdOffer()')
  })
  test('the stored "later" is what keeps the NEXT LAUNCH and the return from Settings off the profile', () => {
    const { launchMayRegisterPush } = require('../utils/onboardingState')
    expect(launchMayRegisterPush('later')).toBe(false)
    expect(launchMayRegisterPush(null)).toBe(true)   // the reason the hold must be stored BEFORE the phone's question and before leaving for Settings
  })
  test('a general yes (any path through rememberDutyOffer) ends event-only: the stored yes is removed', () => {
    const fn = cut(app, '  function rememberDutyOffer(value)', '\n  }')
    expect(fn).toContain('if (value === OFFER_GRANTED) matchOnlyAtRetry.current = null')
    expect(fn).toContain('if (value === OFFER_GRANTED && EVENT_REMINDER_ASK) {')
    expect(fn).toContain('for (const k of [KEY_EVENT_PUSH_ON, KEY_EVENT_SETTINGS_PENDING, KEY_EVENT_ASK_PENDING]) AsyncStorage.removeItem(k)')
  })
  test('every general yes goes through rememberDutyOffer: the inbox/second-offer taps, Screen 2, the direct question, the registration effect', () => {
    // each place that STORES a granted offer remembers it first
    for (const m of app.matchAll(/AsyncStorage\.setItem\(KEY_DUTY_OFFER, OFFER_GRANTED\)/g)) {
      expect(app.slice(Math.max(0, m.index - 120), m.index)).toContain('rememberDutyOffer(OFFER_GRANTED)')
    }
    expect(cut(app, '  async function acceptDutyReoffer()', '  // "Şimdi değil", backdrop')).toContain('rememberDutyOffer(OFFER_GRANTED)')
    expect(cut(app, '  async function resolveDutyOffer(', '  async function reloadFacilities')).toContain('rememberDutyOffer(outcome)')
    expect(app).toContain('onOffer: rememberDutyOffer,')
    expect(cut(app, '    // Guests hold a token too', '  }, [session, pushRetry, onbPending])')).toContain('rememberDutyOffer(OFFER_GRANTED)')
  })
  test('the Settings path tells the person when nothing could be opened (no silent dead button), and the other deps are wired', () => {
    const deps = cut(app, '  function eventAskDeps() {', '  async function askEventRemindersAfterGoing')
    expect(deps).toContain("failed: () => Alert.alert('ADA', t('checkinOffline', deviceLangRef.current))")   // neutral: the going WAS saved
    expect(deps).toContain('osVersion: Platform.Version')
    expect(deps).toContain('deniedOnce: wasDeniedOnce')
    expect(deps).toContain('os: Platform.OS')
    expect(deps).toContain('getOffer: () => AsyncStorage.getItem(KEY_DUTY_OFFER)')
  })
  test('a session that ends on its own is reconciled with the stored yes (SIGNED_OUT elsewhere, dead token, recovery link)', () => {
    // no session alone is "unknown" (offline launch): only a real SIGNED_OUT event or another signed-in user cleans up
    expect(app).toContain("if (event === 'SIGNED_OUT') reconcileEventOwner(null, { signedOut: true })")
    expect(app).toMatch(/useEffect\(\(\) => \{ if \(session\?\.user\?\.id\) reconcileEventOwner\(session\.user\.id\)/)
    expect(app).not.toContain('reconcileEventOwner(session?.user?.id ?? null)')
  })
  test('the offer is re-checked right before save_event_push, after the token was fetched', () => {
    const fn = cut(app, 'async function registerEventAddress() {', '  function eventAskDeps()')
    const iTok = fn.indexOf('getExpoPushTokenAsync'), iChk = fn.indexOf('eventOnlyHolds('), iSave = fn.indexOf('saveEventPushToken(')
    expect(iTok).toBeGreaterThan(0); expect(iChk).toBeGreaterThan(iTok); expect(iSave).toBeGreaterThan(iChk)
  })
  test('the silent re-save refuses when the offer is no longer "later"', () => {
    expect(read('utils/eventAsk.js')).toContain('(await d.getOffer()) !== OFFER_LATER')
  })
  test('the old address comes off through the same helpers as Canlı Skor, before the question', () => {
    const clear = cut(region, '      clearOld: makeClearOld({', '      request:')
    expect(clear).toMatch(/remembered: registeredPushToken[\s\S]*keepMatchPushOnly\(token, userId\)/)
  })
  test('Canlı Skor is untouched: its own question and registration still work in either order', () => {
    const follow = cut(app, 'async function askPushAfterFollow()', '  // Canlı Skor, notifications allowed but no push token')
    expect(follow).toContain('askMatchPushOnly(')
    expect(follow).not.toMatch(/event|Event/)
  })
})

describe('texts and pictures', () => {
  const { t } = require('../constants/i18n')
  test('the four texts exist in all 9 languages, every one different from its key; no placeholder', () => {
    for (const lang of LANGS) for (const k of ['eventAskTitle', 'eventAskBody', 'eventAskOffTitle', 'eventAskOffBody', 'openSettings', 'permPrimerContinue', 'permPrimerNotNow']) {
      const v = t(k, lang)
      expect(typeof v).toBe('string'); expect(v.length).toBeGreaterThan(3); expect(v).not.toBe(k)
      if (lang !== 'English' && k.startsWith('eventAsk')) expect(v).not.toBe(t(k, 'English'))
    }
  })
  test('the approved Turkish texts, word for word', () => {
    expect(t('eventAskTitle', 'Turkish')).toBe('Etkinlikten önce hatırlatalım mı?')
    expect(t('eventAskBody', 'Turkish')).toBe('Başlamadan önce sana haber verelim. İptal olursa da söyleriz.')
    expect(t('eventAskOffTitle', 'Turkish')).toBe('Bildirimler kapalı')
    expect(t('eventAskOffBody', 'Turkish')).toBe('Etkinlik hatırlatması almak için telefonunun ayarlarından açabilirsin.')
    expect(t('openSettings', 'Turkish')).toBe('Ayarları aç')
  })
  test('the primer draws the events photo and the calendar scene, and the settings sheet', () => {
    const p = read('components/PermissionPrimer.js')
    expect(p).toContain("require('../assets/backgrounds/ada-bg-events.jpg')")
    expect(p).toContain("require('../assets/oli-scenes/events.png')")
    expect(p).toContain("eventSettings: { title: 'eventAskOffTitle', body: 'eventAskOffBody', sheet: true, go: 'openSettings' }")
    expect(fs.existsSync(path.join(__dirname, '..', 'assets/backgrounds/ada-bg-events.jpg'))).toBe(true)
    expect(fs.existsSync(path.join(__dirname, '..', 'assets/oli-scenes/events.png'))).toBe(true)
  })
  test('the ask reaches the phone only through requestNotifications and ADA\'s own screen through askPrimer (no OS call of its own)', () => {
    const region = cut(app, 'async function registerEventAddress() {', '  // The Friday digest')
    expect(region).toContain('request: () => requestNotifications()')
    expect(region).toContain("show: variant => askPrimer('notifications', variant)")
    expect(region).not.toMatch(/requestPermissionsAsync/)
  })
})
