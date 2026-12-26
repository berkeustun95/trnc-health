// utils/onboardingState.js: Onboarding v2 routing (Start -> Screen 2 -> Home) and the once-per-device second offer.
const S = require('../utils/onboardingState')

const ALLOWED_EVENTS = [
  'start_shown', 'offer_shown', 'offer_granted', 'offer_denied', 'offer_later',
  'reoffer_shown', 'reoffer_granted', 'reoffer_declined',
  'reoffer_existing_shown', 'reoffer_existing_granted', 'reoffer_existing_declined',
  'start_choice_signup', 'start_choice_signin', 'start_choice_guest',
  'direct_shown', 'direct_granted', 'direct_denied', 'direct_dismissed',
  'reoffer_direct_shown', 'reoffer_direct_granted', 'reoffer_direct_declined',
]

const base = {
  onboarded: null, pending: null, hasSession: true, isGuest: false, role: 'customer',
  ageIneligible: false, gateActive: false, profileLoaded: true,
}
const step = over => S.decideOnboardingStep({ ...base, ...over })
const r = (s, writeOnboarded = false, clearPending = false) => ({ step: s, writeOnboarded, clearPending })

describe('decideOnboardingStep', () => {
  test('fresh device, no session -> start', () => {
    expect(step({ hasSession: false, profileLoaded: false })).toEqual(r('start'))
  })
  test('flag set + no session (signed out) -> start', () => {
    expect(step({ onboarded: 'true', hasSession: false })).toEqual(r('start'))
  })
  test('flag set + session -> app, nothing to write', () => {
    expect(step({ onboarded: 'true' })).toEqual(r('app'))
  })
  test('session without flag and no pending -> app + heal onboarded (existing user), even before the profile loads', () => {
    expect(step({ profileLoaded: false })).toEqual(r('app', true, false))
  })
  test('unknown pending value -> app, cleared', () => {
    expect(step({ onboarded: 'true', pending: 'bogus' })).toEqual(r('app', false, true))
  })
  test('pending duty + guest session -> duty', () => {
    expect(step({ pending: 'duty', isGuest: true })).toEqual(r('duty'))
  })
  test('pending duty + guest with no role read -> duty', () => {
    expect(step({ pending: 'duty', isGuest: true, role: undefined })).toEqual(r('duty'))
  })
  test('pending duty while the profile is not loaded -> wait (no Home flash)', () => {
    expect(step({ pending: 'duty', isGuest: true, profileLoaded: false })).toEqual(r('wait'))
  })
  test('pending signup while the profile is not loaded -> wait', () => {
    expect(step({ pending: 'signup', profileLoaded: false })).toEqual(r('wait'))
  })
  test('pending signup + wizard active -> app, pending kept for the wizard hand-off, no writes', () => {
    expect(step({ pending: 'signup', gateActive: true })).toEqual(r('app', false, false))
  })
  test('pending duty + wizard active -> app, pending kept (wizard first, Screen 2 after)', () => {
    expect(step({ pending: 'duty', gateActive: true })).toEqual(r('app', false, false))
  })
  test('after the wizard: signup becomes duty and routes to Screen 2', () => {
    const pending = S.pendingAfterWizard('signup')
    expect(pending).toBe('duty')
    expect(step({ pending })).toEqual(r('duty'))
  })
  test('pendingAfterWizard leaves other values alone', () => {
    expect(S.pendingAfterWizard('duty')).toBe('duty')
    expect(S.pendingAfterWizard(null)).toBe(null)
  })
  test('pending signup + complete existing account -> app + clearPending + writeOnboarded', () => {
    expect(step({ pending: 'signup' })).toEqual(r('app', true, true))
  })
  test.each(['admin', 'provider', 'home_service_provider', 'estate_agent', 'organizer', 'insurance_provider'])(
    '%s with pending -> app + clearPending, never duty', role => {
      expect(step({ pending: 'duty', role })).toEqual(r('app', true, true))
      expect(step({ pending: 'signup', role })).toEqual(r('app', true, true))
    })
  test('ageIneligible -> never duty, writes nothing', () => {
    expect(step({ pending: 'duty', ageIneligible: true })).toEqual(r('app', false, false))
    expect(step({ pending: 'duty', isGuest: true, ageIneligible: true })).toEqual(r('app', false, false))
  })
  test('pending duty on an onboarded device (app died between the resolve writes) -> duty again', () => {
    expect(step({ onboarded: 'true', pending: 'duty' })).toEqual(r('duty'))
  })
  test('applying the returned writes converges: a second decision asks for nothing more', () => {
    const cases = [
      {}, { pending: 'signup' }, { pending: 'duty', role: 'admin' }, { pending: 'bogus' }, { onboarded: 'true' },
      { pending: 'signin', perm: { status: 'granted', canAskAgain: true } },
      { pending: 'signin', perm: { status: 'denied', canAskAgain: false } },
    ]
    for (const c of cases) {
      const first = step(c)
      const next = { ...c }
      if (first.writeOnboarded) next.onboarded = 'true'
      if (first.clearPending) next.pending = null
      expect(step(next)).toEqual(r(first.step))
    }
  })
})

describe('decideOnboardingStep: Giriş yap (pending signin, decided by this device\'s permission)', () => {
  const undetermined = { status: 'undetermined', canAskAgain: true }
  test('undetermined -> Screen 2', () => {
    expect(step({ pending: 'signin', perm: undetermined })).toEqual(r('duty'))
    expect(step({ pending: 'signin', isGuest: true, perm: undetermined })).toEqual(r('duty'))
  })
  test('Android 13+ never asked reads denied + canAskAgain true -> Screen 2', () => {
    expect(step({ pending: 'signin', perm: { status: 'denied', canAskAgain: true } })).toEqual(r('duty'))
  })
  test('granted -> app, pending cleared, onboarded healed', () => {
    expect(step({ pending: 'signin', perm: { status: 'granted', canAskAgain: true } })).toEqual(r('app', true, true))
  })
  test('denied for good (the OS will not ask) -> app, pending cleared', () => {
    expect(step({ pending: 'signin', perm: { status: 'denied', canAskAgain: false } })).toEqual(r('app', true, true))
    expect(step({ pending: 'signin', perm: { status: 'undetermined', canAskAgain: false } })).toEqual(r('app', true, true))
  })
  test("a failed read (App's fallback object) -> app, never a stuck spinner", () => {
    expect(step({ pending: 'signin', perm: { status: 'unavailable', canAskAgain: false } })).toEqual(r('app', true, true))
  })
  test('permission not read yet -> wait', () => {
    expect(step({ pending: 'signin', perm: null })).toEqual(r('wait'))
    expect(step({ pending: 'signin' })).toEqual(r('wait'))
    expect(step({ pending: 'signin', perm: {} })).toEqual(r('wait'))
  })
  test('profile not loaded -> wait, whatever the permission', () => {
    expect(step({ pending: 'signin', profileLoaded: false, perm: undetermined })).toEqual(r('wait'))
  })
  test('the wizard runs first (pending kept, permission not needed); after it, the permission decides', () => {
    expect(step({ pending: 'signin', gateActive: true })).toEqual(r('app', false, false))
    const pending = S.pendingAfterWizard('signin')
    expect(pending).toBe('signin')
    expect(step({ pending, perm: undetermined })).toEqual(r('duty'))
    expect(step({ pending, perm: { status: 'granted', canAskAgain: true } })).toEqual(r('app', true, true))
  })
  test.each(['admin', 'provider', 'estate_agent'])('%s -> app + clearPending, without waiting on the permission', role => {
    expect(step({ pending: 'signin', role })).toEqual(r('app', true, true))
  })
  test('ageIneligible -> app, writes nothing', () => {
    expect(step({ pending: 'signin', ageIneligible: true, perm: undetermined })).toEqual(r('app', false, false))
  })
  test('no pending -> app (the permission is never read)', () => {
    expect(step({ pending: null, perm: undetermined })).toEqual(r('app', true, false))
  })
  test('pending survives no sign-out: no session -> start', () => {
    expect(step({ pending: 'signin', hasSession: false, perm: undetermined })).toEqual(r('start'))
  })
})

// The pending value each Start / Auth action leaves behind on a device not yet onboarded (the overwrite
// itself is pinned in onboardingAppWiring.test.js), and the decision it leads to.
describe('Start choices in sequence', () => {
  test('Kayıt ol -> back -> Misafir olarak devam et: duty replaces signup -> Screen 2', () => {
    expect(step({ pending: S.PENDING_DUTY, isGuest: true, role: undefined })).toEqual(r('duty'))
  })
  test('Kayıt ol -> back -> Giriş yap: signin replaces signup -> the permission decides', () => {
    expect(step({ pending: S.PENDING_SIGNIN, perm: { status: 'undetermined', canAskAgain: true } })).toEqual(r('duty'))
    expect(step({ pending: S.PENDING_SIGNIN, perm: { status: 'granted', canAskAgain: true } })).toEqual(r('app', true, true))
  })
})

describe('shouldArmPending', () => {
  test('fresh device arms pending', () => {
    expect(S.shouldArmPending({ onboarded: null })).toBe(true)
  })
  test('already-onboarded device does not arm pending', () => {
    expect(S.shouldArmPending({ onboarded: 'true' })).toBe(false)
  })
})

describe('decideReoffer', () => {
  const denied = { status: 'denied', canAskAgain: true }
  const rbase = { offer: null, reoffer: null, onboarded: 'true', fromPush: false, canRender: true, perm: denied }
  const re = over => S.decideReoffer({ ...rbase, ...over })

  test("'later' at Screen 2 -> re-offer once; with reoffer 'shown' -> null", () => {
    expect(re({ offer: 'later', perm: { status: 'undetermined', canAskAgain: true } })).toBe('later')
    expect(re({ offer: 'later', reoffer: 'shown', perm: { status: 'undetermined', canAskAgain: true } })).toBe(null)
  })
  test("'later' but the OS will not ask again -> null", () => {
    expect(re({ offer: 'later', perm: { status: 'denied', canAskAgain: false } })).toBe(null)
  })
  test('existing user, permission denied but can ask again -> existing', () => {
    expect(re({})).toBe('existing')
    expect(re({ offer: undefined })).toBe('existing')
  })
  test('existing user permanently denied -> null', () => {
    expect(re({ perm: { status: 'denied', canAskAgain: false } })).toBe(null)
  })
  test('existing user, once only', () => {
    expect(re({ reoffer: 'shown' })).toBe(null)
  })
  test('not onboarded and no offer -> null', () => {
    expect(re({ onboarded: null })).toBe(null)
  })
  test('opened from a push -> null', () => {
    expect(re({ fromPush: true })).toBe(null)
    expect(re({ offer: 'later', fromPush: true })).toBe(null)
  })
  test('cannot render now -> null', () => {
    expect(re({ canRender: false })).toBe(null)
  })
  test('existing user, permission granted -> null', () => {
    expect(re({ perm: { status: 'granted', canAskAgain: true } })).toBe(null)
  })
  test("'later' while the OS reports granted (Android <= 12 default) -> 'later', even with canAskAgain false", () => {
    expect(re({ offer: 'later', perm: { status: 'granted', canAskAgain: true } })).toBe('later')
    expect(re({ offer: 'later', perm: { status: 'granted', canAskAgain: false } })).toBe('later')
    expect(re({ offer: 'later', reoffer: 'shown', perm: { status: 'granted', canAskAgain: true } })).toBe(null)
    expect(re({ offer: 'later', fromPush: true, perm: { status: 'granted', canAskAgain: true } })).toBe(null)
  })
  test("'denied' or 'granted' at Screen 2 -> null", () => {
    expect(re({ offer: 'denied' })).toBe(null)
    expect(re({ offer: 'granted' })).toBe(null)
  })
  test('permission not read yet -> null, never throws', () => {
    expect(re({ perm: undefined })).toBe(null)
    expect(re({ offer: 'later', perm: null })).toBe(null)
    expect(re({ perm: {} })).toBe(null)
  })
})

describe('decideReoffer: the second offer after a direct no', () => {
  const H = 60 * 60 * 1000
  const AT = 1_000_000_000_000
  const denied = { status: 'denied', canAskAgain: true }
  const rbase = { offer: 'denied', reoffer: null, onboarded: 'true', fromPush: false, canRender: true, perm: denied,
    direct: { state: 'denied', at: AT }, now: AT + 25 * H }
  const re = over => S.decideReoffer({ ...rbase, ...over })

  test('a direct no, 24 h or more ago -> direct; 23 h 59 min -> null', () => {
    expect(re({})).toBe('direct')
    expect(re({ now: AT + 24 * H })).toBe('direct')
    expect(re({ now: AT + 24 * H - 60 * 1000 })).toBe(null)
    expect(S.REOFFER_DIRECT_WAIT_MS).toBe(24 * H)
  })
  test('a clock moved back (or no clock) waits', () => {
    expect(re({ now: AT - 5 * H })).toBe(null)
    expect(re({ now: undefined })).toBe(null)
    expect(re({ now: NaN })).toBe(null)
  })
  test('a dismissal counts although canAskAgain reads false (Android can still ask)', () => {
    expect(re({ direct: { state: 'dismissed', at: AT }, perm: { status: 'denied', canAskAgain: false } })).toBe('direct')
    expect(re({ direct: { state: 'dismissed', at: AT } })).toBe('direct')
  })
  test('a no with canAskAgain false (refused twice) -> null', () => {
    expect(re({ perm: { status: 'denied', canAskAgain: false } })).toBe(null)
  })
  test('granted in Settings meanwhile -> null, whatever the marker says', () => {
    expect(re({ perm: { status: 'granted', canAskAgain: true } })).toBe(null)
    expect(re({ direct: { state: 'dismissed', at: AT }, perm: { status: 'granted', canAskAgain: false } })).toBe(null)
  })
  test('no marker (iPhone, Android 12, "denied" from the ADA button) -> null', () => {
    expect(re({ direct: null })).toBe(null)
    expect(re({ direct: undefined })).toBe(null)
  })
  test("marker 'asking' or 'granted' -> null", () => {
    expect(re({ direct: { state: 'asking', at: AT } })).toBe(null)
    expect(re({ direct: { state: 'granted', at: AT } })).toBe(null)
  })
  test('the existing guards still hold', () => {
    expect(re({ reoffer: 'shown' })).toBe(null)
    expect(re({ fromPush: true })).toBe(null)
    expect(re({ canRender: false })).toBe(null)
    expect(re({ perm: null })).toBe(null)
    expect(re({ perm: {} })).toBe(null)
  })
  test("the marker decides BEFORE the offer: Canlı Skor's match-only yes leaves 'later' behind a direct no", () => {
    const m = { direct: { state: 'denied', at: AT } }
    expect(re({ ...m, offer: 'later', perm: { status: 'granted', canAskAgain: true }, now: AT + 99 * H })).toBe(null)
    expect(re({ ...m, offer: 'later', now: AT + 25 * H })).toBe('direct')
    expect(re({ ...m, offer: 'later', now: AT + 23 * H })).toBe(null)
    expect(re({ ...m, offer: 'later', perm: { status: 'denied', canAskAgain: false }, now: AT + 99 * H })).toBe(null)
    expect(re({ ...m, offer: null, now: AT + 99 * H })).toBe('direct')
    expect(re({ ...m, offer: 'granted', now: AT + 99 * H })).toBe(null)
  })
  test('a dismissal that reads canAskAgain false: allowed only while the phone was never refused', () => {
    const d = { direct: { state: 'dismissed', at: AT }, perm: { status: 'denied', canAskAgain: false } }
    expect(re({ ...d })).toBe('direct')
    expect(re({ ...d, deniedOnce: false })).toBe('direct')
    expect(re({ ...d, deniedOnce: true })).toBe(null)
    expect(re({ direct: { state: 'dismissed', at: AT }, deniedOnce: true })).toBe('direct')   // canAskAgain true
    expect(re({ direct: { state: 'denied', at: AT }, perm: { status: 'denied', canAskAgain: false }, deniedOnce: false })).toBe(null)
  })
  test("a marker 'asking' / 'granted' or none behaves exactly as the function did before the direct marker (full matrix)", () => {
    // origin/main's decideReoffer, verbatim (git show origin/main:utils/onboardingState.js)
    const REOFFER_SHOWN = 'shown', OFFER_LATER = 'later'
    function old({ offer, reoffer, onboarded, fromPush, canRender, perm }) {
      if (reoffer === REOFFER_SHOWN || fromPush || !canRender) return null
      if (!perm || typeof perm.status !== 'string') return null
      const granted = perm.status === 'granted'

      if (offer === OFFER_LATER) return granted || perm.canAskAgain !== false ? 'later' : null
      if (offer == null && onboarded === 'true' && !granted && perm.canAskAgain !== false) return 'existing'
      return null
    }
    const perms = [undefined, null, {}, { status: 'granted', canAskAgain: true }, { status: 'granted', canAskAgain: false },
      { status: 'denied', canAskAgain: true }, { status: 'denied', canAskAgain: false }, { status: 'undetermined', canAskAgain: true }]
    const directs = [null, undefined, { state: 'asking', at: AT, before: false }, { state: 'granted', at: AT, before: false }]
    let n = 0
    for (const offer of [null, undefined, 'granted', 'denied', 'later', 'x'])
      for (const reoffer of [null, 'shown'])
        for (const onboarded of [null, 'true'])
          for (const fromPush of [false, true])
            for (const canRender of [false, true])
              for (const perm of perms)
                for (const direct of directs)
                  for (const deniedOnce of [undefined, true])
                    for (const now of [AT + 25 * H, undefined]) {
                      const input = { offer, reoffer, onboarded, fromPush, canRender, perm, direct, now }
                      expect(S.decideReoffer({ ...input, deniedOnce })).toBe(old(input))
                      n++
                    }
    expect(n).toBe(6 * 2 * 2 * 2 * 2 * 8 * 4 * 2 * 2)
  })
  test("offer 'denied' without a marker or a clock behaves as before (null)", () => {
    expect(S.decideReoffer({ offer: 'denied', reoffer: null, onboarded: 'true', fromPush: false, canRender: true, perm: denied })).toBe(null)
  })
})

describe('the phone\'s own question: helpers', () => {
  test('asksDirectly: Android 13+ only', () => {
    expect(S.asksDirectly({ os: 'android', version: 33 })).toBe(true)
    expect(S.asksDirectly({ os: 'android', version: 35 })).toBe(true)
    expect(S.asksDirectly({ os: 'android', version: 32 })).toBe(false)
    expect(S.asksDirectly({ os: 'ios', version: '17.2' })).toBe(false)
    expect(S.asksDirectly({ os: 'ios', version: 40 })).toBe(false)
    expect(S.asksDirectly({ os: 'android', version: undefined })).toBe(false)
    expect(S.asksDirectly({ os: 'android', version: 'x' })).toBe(false)
  })
  test('directAnswer: granted / denied (can ask again) / dismissed (cannot)', () => {
    expect(S.directAnswer({ status: 'granted', canAskAgain: true })).toBe('granted')
    expect(S.directAnswer({ status: 'granted', canAskAgain: false })).toBe('granted')
    expect(S.directAnswer({ status: 'denied', canAskAgain: true })).toBe('denied')
    expect(S.directAnswer({ status: 'denied', canAskAgain: false })).toBe('dismissed')
  })
  test('directAnswer with deniedBefore: false/undefined as above; true flips the two denied readings', () => {
    for (const before of [false, undefined]) {
      expect(S.directAnswer({ status: 'denied', canAskAgain: true }, before)).toBe('denied')
      expect(S.directAnswer({ status: 'denied', canAskAgain: false }, before)).toBe('dismissed')
    }
    expect(S.directAnswer({ status: 'granted', canAskAgain: false }, true)).toBe('granted')
    expect(S.directAnswer({ status: 'granted', canAskAgain: true }, true)).toBe('granted')
    expect(S.directAnswer({ status: 'denied', canAskAgain: false }, true)).toBe('denied')
    expect(S.directAnswer({ status: 'denied', canAskAgain: true }, true)).toBe('dismissed')
  })
  test('parseDirect: only what this build writes', () => {
    expect(S.parseDirect(JSON.stringify({ state: 'asking', at: 5 }))).toEqual({ state: 'asking', at: 5, before: false })
    expect(S.parseDirect(JSON.stringify({ state: 'dismissed', at: 0 }))).toEqual({ state: 'dismissed', at: 0, before: false })
    expect(S.parseDirect(JSON.stringify({ state: 'denied', at: 1, before: true }))).toEqual({ state: 'denied', at: 1, before: true })
    expect(S.parseDirect(JSON.stringify({ state: 'denied', at: 1, before: 'true' }))).toEqual({ state: 'denied', at: 1, before: false })
    for (const bad of [null, undefined, '', 'x', '{', '[]', 'null', '5', '{}',
      JSON.stringify({ state: 'maybe', at: 5 }), JSON.stringify({ state: 'denied' }),
      JSON.stringify({ state: 'denied', at: '5' }), JSON.stringify({ state: 'denied', at: null })]) {
      expect(S.parseDirect(bad)).toBe(null)
    }
  })
})

describe('decideOnboardingStep: directStarted', () => {
  test('signin + a started direct question -> duty, without looking at the permission', () => {
    expect(step({ pending: 'signin', directStarted: true })).toEqual(r('duty'))
    expect(step({ pending: 'signin', directStarted: true, perm: { status: 'granted', canAskAgain: true } })).toEqual(r('duty'))
    expect(step({ pending: 'signin', directStarted: true, perm: { status: 'denied', canAskAgain: false } })).toEqual(r('duty'))
  })
  test('signin without it is decided on the permission as before', () => {
    expect(step({ pending: 'signin', perm: { status: 'granted', canAskAgain: true } })).toEqual(r('app', true, true))
    expect(step({ pending: 'signin', directStarted: false, perm: { status: 'denied', canAskAgain: false } })).toEqual(r('app', true, true))
    expect(step({ pending: 'signin' })).toEqual(r('wait'))
  })
  test('role, age, gate and profile checks still come first', () => {
    const d = { pending: 'signin', directStarted: true }
    expect(step({ ...d, profileLoaded: false })).toEqual(r('wait'))
    expect(step({ ...d, ageIneligible: true })).toEqual(r('app'))
    expect(step({ ...d, gateActive: true })).toEqual(r('app'))
    expect(step({ ...d, role: 'provider' })).toEqual(r('app', true, true))
    expect(step({ ...d, hasSession: false })).toEqual(r('start'))
  })
  test('directStarted: dutyDirect != null is safe: pending is armed only on a device that is not onboarded', () => {
    expect(S.shouldArmPending({ onboarded: 'true' })).toBe(false)
    expect(S.shouldArmPending({ onboarded: null })).toBe(true)
    // later sign-ins on an onboarded device never arm pending, so a leftover marker cannot reopen Screen 2
    expect(step({ pending: null, directStarted: true, onboarded: 'true' })).toEqual(r('app'))
    expect(step({ pending: null, directStarted: true, onboarded: 'true', perm: { status: 'denied', canAskAgain: true } })).toEqual(r('app'))
    expect(step({ pending: null, directStarted: true })).toEqual(r('app', true))   // not onboarded yet: the normal write, never Screen 2
  })
  test('directStarted changes nothing without pending signin', () => {
    expect(step({ pending: 'duty', isGuest: true, directStarted: true })).toEqual(r('duty'))
    expect(step({ onboarded: 'true', directStarted: true })).toEqual(r('app'))
    expect(step({ pending: 'signup', directStarted: true })).toEqual(r('app', true, true))
  })
})

describe('reofferNoCity', () => {
  test('no home city (unset or visiting) and no fix -> short copy', () => {
    expect(S.reofferNoCity({ home: null, hasFix: false })).toBe(true)
    expect(S.reofferNoCity({ home: undefined, hasFix: false })).toBe(true)
    expect(S.reofferNoCity({ home: 'visiting', hasFix: false })).toBe(true)
  })
  test('a home city or a GPS fix -> full copy', () => {
    expect(S.reofferNoCity({ home: 'kyrenia', hasFix: false })).toBe(false)
    expect(S.reofferNoCity({ home: null, hasFix: true })).toBe(false)
    expect(S.reofferNoCity({ home: 'visiting', hasFix: true })).toBe(false)
  })
})

describe('dutyReofferBodyNoCity copy', () => {
  const { LANGUAGES, t, hasOwnTranslation } = require('../constants/i18n')
  test.each(LANGUAGES.map(l => l.key))('%s: exactly the first sentence of dutyAlertsBody', lang => {
    expect(hasOwnTranslation('dutyReofferBodyNoCity', lang)).toBe(true)
    const full = t('dutyAlertsBody', lang)
    const short = t('dutyReofferBodyNoCity', lang)
    expect(short.endsWith('.')).toBe(true)
    expect(short.length).toBeLessThan(full.length)
    expect(full.startsWith(short + ' ')).toBe(true)
    expect(short.slice(0, -1)).not.toContain('. ')
  })
})

describe('events', () => {
  test('exported event strings are exactly the 21 allowed (14 + 4 + 3), no duplicates', () => {
    const exported = [
      S.START_SHOWN_EVENT,
      ...Object.values(S.START_CHOICE_EVENTS),
      ...Object.values(S.OFFER_EVENTS),
      ...Object.values(S.DIRECT_EVENTS),
      ...Object.values(S.REOFFER_EVENTS).flatMap(v => Object.values(v)),
    ]
    expect(exported).toHaveLength(21)
    expect(new Set(exported).size).toBe(21)
    expect([...exported].sort()).toEqual([...ALLOWED_EVENTS].sort())
  })
  test('lookups by the stored offer values and decideReoffer results are defined', () => {
    for (const k of ['shown', S.OFFER_GRANTED, S.OFFER_DENIED, S.OFFER_LATER]) expect(ALLOWED_EVENTS).toContain(S.OFFER_EVENTS[k])
    for (const k of ['shown', S.DIRECT_GRANTED, S.DIRECT_DENIED, S.DIRECT_DISMISSED]) expect(ALLOWED_EVENTS).toContain(S.DIRECT_EVENTS[k])
    for (const k of ['later', 'existing', 'direct']) {
      for (const a of ['shown', 'granted', 'declined']) expect(ALLOWED_EVENTS).toContain(S.REOFFER_EVENTS[k][a])
    }
  })
})

describe('launchMayRegisterPush', () => {
  test("'later' blocks the silent launch registration", () => {
    expect(S.launchMayRegisterPush('later')).toBe(false)
  })
  test("'denied' does not: OS granted later means the user allowed it in Settings", () => {
    expect(S.launchMayRegisterPush('denied')).toBe(true)
  })
  test('granted and no stored offer (existing users) register as before', () => {
    expect(S.launchMayRegisterPush('granted')).toBe(true)
    expect(S.launchMayRegisterPush(null)).toBe(true)
    expect(S.launchMayRegisterPush(undefined)).toBe(true)
  })
})

describe('constants', () => {
  test('keys and values are exact', () => {
    expect([S.KEY_ONBOARDED, S.KEY_LANG, S.KEY_POLICY_SEEN, S.KEY_PENDING, S.KEY_DUTY_OFFER, S.KEY_REOFFER, S.KEY_TOUR_CHIP, S.KEY_DIRECT])
      .toEqual(['@trnc_onboarded', '@trnc_lang', '@trnc_policy_seen', '@trnc_onb2_pending', '@trnc_duty_offer', '@trnc_duty_reoffer', '@trnc_tour_chip', '@trnc_duty_direct'])
    expect([S.PENDING_SIGNUP, S.PENDING_DUTY, S.PENDING_SIGNIN, S.OFFER_GRANTED, S.OFFER_DENIED, S.OFFER_LATER, S.REOFFER_SHOWN, S.TOUR_CHIP_ON])
      .toEqual(['signup', 'duty', 'signin', 'granted', 'denied', 'later', 'shown', '1'])
  })
})
