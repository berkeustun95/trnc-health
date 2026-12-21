// Screen 2 on Android 13+: ADA asks the phone's own notification question itself. Pure steps, no React Native
// imports; App.js passes the native pieces in (same shape as utils/matchPushPrompt.js). Nothing here depends on the
// screen staying mounted: the answer is stored and counted by this module, never by a component.
import {
  KEY_DIRECT, KEY_DUTY_OFFER, OFFER_GRANTED, OFFER_DENIED, DIRECT_ASKING, DIRECT_GRANTED, DIRECT_EVENTS, directAnswer, parseDirect,
} from './onboardingState'

const hasStatus = perm => !!perm && typeof perm.status === 'string'

// After the app comes back from Settings: what the note and "Devam" should now go by. A grant wins; a granted
// answer that is no longer granted becomes a no; every other answer stays.
export function refreshAnswer(answer, perm) {
  if (!answer || !hasStatus(perm)) return answer
  if (perm.status === 'granted') return DIRECT_GRANTED
  return answer === DIRECT_GRANTED || answer === 'already' ? 'denied' : answer
}

// One asker per process (App keeps it in a ref). open() says what Screen 2 should do, ask() runs the question.
//   open(): 'ask' | 'already' | 'blocked' | 'running' | 'granted' | 'denied' | 'dismissed'
//   ask():  'granted' | 'denied' | 'dismissed' | 'blocked'
// deniedOnce(): was the phone refused before this question (utils/notifPermission.js); markDenied(): record a refusal.
// The answer is stored with `before` (what deniedOnce said BEFORE the question), because the request itself writes
// the refusal key before the answer is stored: a kill in between must not turn a first refusal into a dismissal.
export function createDirectPushAsk({ storage, getPerm, prepare, request, register, onMarker, onOffer, log, now, deniedOnce = async () => false, markDenied = async () => {} }) {
  let inflight = null
  let opening = null
  let answered = null

  // Stores the answer (marker + the duty offer) in ONE write, then counts it; counted only when stored, so a failed
  // write is resolved and counted by the next open() instead of twice.
  async function settle(answer, at, before) {
    const offer = answer === DIRECT_GRANTED ? OFFER_GRANTED : OFFER_DENIED   // a dismissal is stored as a no
    const marker = { state: answer, at, before }
    let stored = true
    try { await storage.multiSet([[KEY_DIRECT, JSON.stringify(marker)], [KEY_DUTY_OFFER, offer]]) } catch { stored = false }
    answered = answer
    try { onMarker?.(marker); onOffer?.(offer) } catch {}
    if (stored) log(DIRECT_EVENTS[answer])
  }

  async function noteRefusal(perm) {
    if (hasStatus(perm) && perm.status !== 'granted' && perm.canAskAgain === true) { try { await markDenied() } catch {} }
  }

  async function run() {
    try { await prepare() } catch {}
    const at = now()
    let before = false
    try { before = (await deniedOnce()) === true } catch {}   // read BEFORE the request can write the key
    try {
      await storage.setItem(KEY_DIRECT, JSON.stringify({ state: DIRECT_ASKING, at, before }))
    } catch { return 'blocked' }   // never ask what could not be remembered
    try { onMarker?.({ state: DIRECT_ASKING, at, before }) } catch {}
    log(DIRECT_EVENTS.shown)
    let perm
    try {
      perm = await request()
    } catch {
      try { perm = await getPerm() } catch {}   // as if the app was closed on the dialog
      await noteRefusal(perm)   // the request threw before it could write the key
    }
    if (!hasStatus(perm)) return 'blocked'   // marker stays 'asking': the next open() resolves it
    const answer = directAnswer(perm, before)
    await settle(answer, at, before)
    if (answer === DIRECT_GRANTED) Promise.resolve().then(register).catch(() => {})
    return answer
  }

  function ask() {
    if (inflight) return inflight
    if (answered) return Promise.resolve(answered)
    inflight = run().finally(() => { inflight = null })
    return inflight
  }

  async function resolveOpen() {
    let raw, perm
    try {
      raw = await storage.getItem(KEY_DIRECT)
      perm = await getPerm()
    } catch { return 'blocked' }
    if (inflight) return 'running'
    const marker = parseDirect(raw)
    if (marker && marker.state !== DIRECT_ASKING) return marker.state
    if (!hasStatus(perm)) return 'blocked'
    if (marker) {
      // Closed on the dialog (or the request threw): the phone's own reading is the answer. `shown` was counted then.
      await noteRefusal(perm)   // a kill between the request's key write and the answer cannot lose the refusal
      const answer = directAnswer(perm, marker.before)
      await settle(answer, marker.at, marker.before)   // no token work: the launch registration runs once pending clears
      return answer
    }
    if (perm.status === 'granted') return 'already'
    if (perm.canAskAgain === false) return 'blocked'
    return 'ask'
  }

  function open() {
    if (inflight) return Promise.resolve('running')
    if (answered) return Promise.resolve(answered)
    if (!opening) opening = resolveOpen().finally(() => { opening = null })
    return opening
  }

  return { open, ask, read: () => getPerm() }
}
