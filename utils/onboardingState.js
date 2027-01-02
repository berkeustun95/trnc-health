// Onboarding v2 — the pure rules. Imports nothing, so jest exercises the routing and the
// second-offer eligibility without mocks. The AsyncStorage reads/writes live in App.js.

// --- storage keys -----------------------------------------------------------

export const KEY_ONBOARDED   = '@trnc_onboarded'    // 'true'
export const KEY_LANG        = '@trnc_lang'
export const KEY_POLICY_SEEN = '@trnc_policy_seen'  // LEGAL_VERSION
export const KEY_PENDING     = '@trnc_onb2_pending' // PENDING_SIGNUP | PENDING_DUTY | PENDING_SIGNIN
export const KEY_DUTY_OFFER  = '@trnc_duty_offer'   // OFFER_GRANTED | OFFER_DENIED | OFFER_LATER
export const KEY_REOFFER     = '@trnc_duty_reoffer' // REOFFER_SHOWN, once per device ever
export const KEY_TOUR_CHIP   = '@trnc_tour_chip'    // TOUR_CHIP_ON
export const KEY_DIRECT      = '@trnc_duty_direct'  // JSON { state: DIRECT_*, at: ms, before: bool }: Android 13+ asks the phone's own question on Screen 2

export const PENDING_SIGNUP = 'signup'
export const PENDING_DUTY   = 'duty'
export const PENDING_SIGNIN = 'signin'

export const OFFER_GRANTED = 'granted'
export const OFFER_DENIED  = 'denied'
export const OFFER_LATER   = 'later'

export const DIRECT_ASKING    = 'asking'     // written before the phone's question opens
export const DIRECT_GRANTED   = 'granted'
export const DIRECT_DENIED    = 'denied'
export const DIRECT_DISMISSED = 'dismissed'  // closed without an answer

export const REOFFER_SHOWN = 'shown'
// The second offer after a direct "no" waits this long, so it never lands in the same sitting.
export const REOFFER_DIRECT_WAIT_MS = 24 * 60 * 60 * 1000
export const TOUR_CHIP_ON  = '1'

// --- onboarding_events.event values ------------------------------------------

export const START_SHOWN_EVENT = 'start_shown'

// Start's three choices, logged on the tap before anything else runs.
export const START_CHOICE_EVENTS = {
  signup: 'start_choice_signup',
  signin: 'start_choice_signin',
  guest:  'start_choice_guest',
}

export const OFFER_EVENTS = {
  shown: 'offer_shown',
  [OFFER_GRANTED]: 'offer_granted',
  [OFFER_DENIED]: 'offer_denied',
  [OFFER_LATER]: 'offer_later',
}

// Android 13+ phones log these INSTEAD of offer_* (the screen has no ADA buttons there).
export const DIRECT_EVENTS = {
  shown:                'direct_shown',
  [DIRECT_GRANTED]:     'direct_granted',
  [DIRECT_DENIED]:      'direct_denied',
  [DIRECT_DISMISSED]:   'direct_dismissed',
}

export const REOFFER_EVENTS = {
  later:    { shown: 'reoffer_shown',          granted: 'reoffer_granted',          declined: 'reoffer_declined' },
  existing: { shown: 'reoffer_existing_shown', granted: 'reoffer_existing_granted', declined: 'reoffer_existing_declined' },
  direct:   { shown: 'reoffer_direct_shown',   granted: 'reoffer_direct_granted',   declined: 'reoffer_direct_declined' },
}

// --- the phone's own question (Android 13+) -------------------------------------

export function asksDirectly({ os, version }) {
  return os === 'android' && Number.isFinite(Number(version)) && Number(version) >= 33
}

// null for anything this build did not write.
export function parseDirect(raw) {
  try {
    const m = JSON.parse(raw)
    const states = [DIRECT_ASKING, DIRECT_GRANTED, DIRECT_DENIED, DIRECT_DISMISSED]
    if (!m || typeof m.state !== 'string' || !states.includes(m.state) || typeof m.at !== 'number' || !Number.isFinite(m.at)) return null
    return { state: m.state, at: m.at, before: m.before === true }
  } catch { return null }
}

// What the phone says after OUR question. Android's canAskAgain turns false after two refusals, but also after ONE
// closed-without-answer on a phone that never refused (it then counts no refusal). `deniedBefore` (utils/notifPermission.js,
// read before the question) tells them apart:
//   not refused before: canAskAgain false -> dismissed, else denied
//   refused before:     canAskAgain false -> denied (the second refusal), true -> dismissed (a second refusal would be false)
// Only a refusal made before that key existed is still ambiguous (it reads as a dismissal).
export function directAnswer(perm, deniedBefore) {
  if (perm?.status === 'granted') return DIRECT_GRANTED
  if (deniedBefore === true) return perm?.canAskAgain === false ? DIRECT_DENIED : DIRECT_DISMISSED
  return perm?.canAskAgain === false ? DIRECT_DISMISSED : DIRECT_DENIED
}

// --- routing ----------------------------------------------------------------
//
// Returns { step, writeOnboarded, clearPending }; step is 'start' | 'app' | 'duty' | 'wait'.
// 'app' means "the normal selector decides": the age screen and the profile wizard sit above
// Screen 2 there, so those cases leave pending untouched and the wizard can hand 'signup' on.
// `perm` is this device's notification permission (getPermissionsAsync), read only for 'signin' (unless directStarted).
export function decideOnboardingStep({ onboarded, pending, hasSession, isGuest, role, ageIneligible, gateActive, profileLoaded, perm, directStarted }) {
  const result = (step, writeOnboarded = false, clearPending = false) => ({ step, writeOnboarded, clearPending })

  if (!hasSession) return result('start')

  // No pending key with a session = an existing user (or an onboarded device): heal the flag.
  if (pending !== PENDING_DUTY && pending !== PENDING_SIGNUP && pending !== PENDING_SIGNIN) {
    return result('app', onboarded !== 'true', pending != null)
  }

  // Role and wizard state are unknown until the profile arrives; rendering Home now would flash it.
  if (!profileLoaded) return result('wait')

  if (ageIneligible) return result('app')

  // Allowlist: every provider-type role (provider, estate_agent, organizer, ...) is out of scope.
  if (!(isGuest || role === 'customer')) return result('app', onboarded !== 'true', true)

  if (gateActive) return result('app')

  if (pending === PENDING_DUTY) return result('duty')

  // "Giriş yap": Screen 2 only while the OS can still show its prompt. Android 13+ reports a never-asked
  // permission as 'denied' (notifications off) with canAskAgain true, so 'undetermined' alone would never
  // match there; iOS 'denied' always carries canAskAgain false. Granted or blocked: straight to Home.
  // directStarted: the phone's own question was already begun on this device. A kill mid-screen leaves the
  // permission granted or unaskable, which would skip the unfinished Screen 2 below.
  if (pending === PENDING_SIGNIN) {
    if (directStarted === true) return result('duty')
    if (!perm || typeof perm.status !== 'string') return result('wait')
    if (perm.status !== 'granted' && perm.canAskAgain !== false) return result('duty')
    return result('app', onboarded !== 'true', true)
  }

  // pending 'signup' on a profile that never needed the wizard: an existing complete account.
  return result('app', onboarded !== 'true', true)
}

// An already-onboarded device that signed out never gets Screen 2 again.
export function shouldArmPending({ onboarded }) {
  return onboarded !== 'true'
}

// 'signin' stays 'signin': it is decided on the permission once the wizard is done.
export function pendingAfterWizard(pending) {
  return pending === PENDING_SIGNUP ? PENDING_DUTY : pending
}

// --- push registration at launch -------------------------------------------
//
// A launch registers silently unless Screen 2 said "Şimdi değil": Android <= 12 reports notifications
// granted by default, so 'later' would otherwise still register. 'denied' is not blocked: an OS grant
// after it means the user allowed notifications in Settings. A tap (the inbox's "Bildirimleri aç",
// the second offer) is not governed by this.
export function launchMayRegisterPush(offer) {
  return offer !== OFFER_LATER
}

// --- S4 second offer ----------------------------------------------------------
//
// Returns null | 'later' | 'existing' | 'direct'. The caller writes KEY_REOFFER BEFORE showing, so anything
// unknown (no permission read yet) must answer null: a wrong yes burns the only offer.
// 'later' is offered even when the OS reports granted (Android <= 12 by default): launches do not
// register for 'later', so the sheet is that user's way back. 'existing' needs the OS to be able to ask.
// 'direct': Screen 2 asked the phone itself (`direct` = parseDirect of KEY_DIRECT) and got a no or a dismissal, 24 h ago or
// more. That marker decides BEFORE the stored offer: Canlı Skor's match-only yes overwrites the offer with 'later', and
// the marker must still win. It never falls through to 'later'/'existing'. A no needs canAskAgain; a dismissal with
// canAskAgain false is allowed only while the phone was never refused (`deniedOnce` not true: else it is a second refusal).
// `now` before `direct.at` (clock moved back) waits.
export function decideReoffer({ offer, reoffer, onboarded, fromPush, canRender, perm, direct, now, deniedOnce }) {
  if (reoffer === REOFFER_SHOWN || fromPush || !canRender) return null
  if (!perm || typeof perm.status !== 'string') return null
  const granted = perm.status === 'granted'

  if (direct && (direct.state === DIRECT_DENIED || direct.state === DIRECT_DISMISSED)) {
    if (offer === OFFER_GRANTED || granted) return null
    if (!(now - direct.at >= REOFFER_DIRECT_WAIT_MS)) return null
    if (direct.state === DIRECT_DENIED && perm.canAskAgain === false) return null
    if (direct.state === DIRECT_DISMISSED && perm.canAskAgain === false && deniedOnce === true) return null
    return 'direct'
  }

  if (offer === OFFER_LATER) return granted || perm.canAskAgain !== false ? 'later' : null
  if (offer === OFFER_DENIED) return null
  if (offer == null && onboarded === 'true' && !granted && perm.canAskAgain !== false) return 'existing'
  return null
}

// The sheet's second sentence promises the home city's pharmacies on top. With no home city
// (@trnc_city_home unset or 'visiting') and no GPS fix there is no such list, so it is left out.
export function reofferNoCity({ home, hasFix }) {
  return !hasFix && (home == null || home === 'visiting')
}
