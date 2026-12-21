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
  let stuck = null   // resolves the running request with the phone's own reading (recover())

  // Stores the answer (marker + the duty offer) in ONE write, then counts it; counted only when stored, so a failed
  // write is resolved and counted by the next open() instead of twice.
  async function settle(answer, at, before) {
    const offer = answer === DIRECT_GRANTED ? OFFER_GRANTED : OFFER_DENIED   // a dismissal is stored as a no
    const marker = { state: answer, at, before }
    let stored = false
    for (let i = 0; i < 2 && !stored; i++) {   // one retry, then the next open() resolves it
      try { await storage.multiSet([[KEY_DIRECT, JSON.stringify(marker)], [KEY_DUTY_OFFER, offer]]); stored = true } catch {}
    }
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
      let recovered = false
      const lost = new Promise(res => { stuck = p => { recovered = true; res(p) } })   // the callback can be lost with a recreated activity
      perm = await Promise.race([request(), lost])
      if (recovered) await noteRefusal(perm)   // the request may never have written the refusal key
    } catch {
      try { perm = await getPerm() } catch {}   // as if the app was closed on the dialog
      await noteRefusal(perm)   // the request threw before it could write the key
    }
    stuck = null
    if (!hasStatus(perm)) return 'blocked'   // marker stays 'asking': the next open() resolves it
    const answer = directAnswer(perm, before)
    console.log('[direct-check]', JSON.stringify({ status: perm.status, canAskAgain: perm.canAskAgain, before, answer }))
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
    if (marker && marker.state !== DIRECT_ASKING) return hasStatus(perm) ? refreshAnswer(marker.state, perm) : marker.state   // nothing counted or written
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

  // The app has been in front for a while with the question still open: the request's callback is lost. Reads the permission
  // once and settles from it through the normal path; a late real result from request() is ignored.
  async function recover() {
    if (!inflight || !stuck) return
    let perm
    try { perm = await getPerm() } catch { return }
    if (hasStatus(perm) && stuck) { const done = stuck; stuck = null; done(perm) }
  }

  return { open, ask, recover, read: () => getPerm() }
}
