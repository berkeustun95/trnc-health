// "Gidiyorum" asks for EVENT REMINDERS ONLY (EVENT_REMINDER_ASK, dark). A yes goes to the separate event address (save_event_push, 20261318),
// never to profiles.push_token, so the daily pharmacy alert and the Friday note stay off. Pure steps, no React Native imports: App.js passes
// the native pieces in (same shape as utils/matchPushPrompt.js). Nothing here logs an event id or name.
import { KEY_DUTY_OFFER, OFFER_LATER } from './onboardingState'

export const KEY_EVENT_ASK = '@ada_event_ask'                         // JSON { n, last }: asks shown on this phone, never reset
export const KEY_EVENT_SETTINGS_SHOWN = '@ada_event_settings_shown'   // 'true': the "Bildirimler kapalı" message was shown on this phone
export const KEY_EVENT_SETTINGS_PENDING = '@ada_event_settings_pending' // JSON { before }: left for Settings; the offer as it was
export const KEY_EVENT_PUSH_ON = '@ada_event_push_on'                 // 'true': this phone said yes to event reminders (account-bound: sign-out clears it)

export const EVENT_ASK_MAX = 2
export const EVENT_ASK_GAP_MS = 7 * 24 * 60 * 60 * 1000
export const EVENT_ASK_MIN_LEAD_MS = 3 * 60 * 60 * 1000

export const EVENT_ASK_EVENTS = {
  shown: 'event_ask_shown', granted: 'event_ask_granted', denied: 'event_ask_denied', later: 'event_ask_later',
  settingsShown: 'event_ask_settings_shown', settingsOpened: 'event_ask_settings_opened',
}

export function parseAskState(raw) {
  try {
    const v = JSON.parse(raw)
    const n = Number(v?.n), last = Number(v?.last)
    if (!Number.isFinite(n) || n < 0 || !Number.isFinite(last)) return { n: 0, last: 0 }
    return { n: Math.floor(n), last }
  } catch { return { n: 0, last: 0 } }
}

export function parseSettingsPending(raw) {
  try {
    const v = JSON.parse(raw)
    if (!v || typeof v !== 'object') return null
    return { before: typeof v.before === 'string' ? v.before : null }
  } catch { return null }
}

// ms of the event's start, or null when unknown. A date with no time ('2026-12-26') starts at the beginning of that day, local time:
// the earliest it can be, so the 3-hour rule never lets an ask through for an event that may already be near.
export function startMs(startDate) {
  if (startDate == null || startDate === '') return null
  if (typeof startDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
    const [y, m, d] = startDate.split('-').map(Number)
    const ms = new Date(y, m - 1, d).getTime()
    return Number.isFinite(ms) ? ms : null
  }
  const ms = new Date(startDate).getTime()
  return Number.isFinite(ms) ? ms : null
}

export function capAllows(state, now) {
  return state.n < EVENT_ASK_MAX && (state.n === 0 || now - state.last >= EVENT_ASK_GAP_MS)
}

// What a "Gidiyorum" that was just saved does here. null = nothing.
//   'resave'   this phone already said yes: save the address again, silently
//   'ask'      show ADA's question
//   'settings' the phone cannot ask any more: the "Bildirimler kapalı" message, once per phone
// perm = getPermissionsAsync(). hasGeneralToken: this account's general address is registered on this phone (true / false / null = unknown).
// Allowed and not "Şimdi değil" (offer !== 'later'): the next launch registers it for every push, so there is nothing to ask.
export function decideEventAsk({ on, perm, offer, hasGeneralToken, ask, settingsShown, start, now }) {
  if (!perm || typeof perm.status !== 'string') return null
  const granted = perm.status === 'granted'
  if (on === true) return granted ? 'resave' : null
  if (start == null || start - now < EVENT_ASK_MIN_LEAD_MS) return null
  if (granted) {
    if (offer !== OFFER_LATER || hasGeneralToken !== false) return null
    return capAllows(ask, now) ? 'ask' : null
  }
  if (perm.canAskAgain === false) return settingsShown === true ? null : 'settings'
  return capAllows(ask, now) ? 'ask' : null
}

// Puts the stored offer back to what it was before the hold. `offer` is App's live copy (get/set).
export async function restoreOffer(storage, offer, before) {
  offer.set(before)
  if (before == null) await storage.removeItem(KEY_DUTY_OFFER)
  else await storage.setItem(KEY_DUTY_OFFER, before)
}

let running = false   // one flow at a time: a second "Gidiyorum" while the question is open must not count again

// The flow behind a saved "Gidiyorum". Every native piece comes in through deps:
//   storage, now(), log(name), getPerm(), getOffer() (App's live offer), offer {get,set}, hasGeneralToken(), show(variant) -> 'continue' | 'later' | 'nohost',
//   hold() -> undo   (stores "later", sets the match-only marker; same as Canlı Skor's), clearOld() -> true when this phone's old general address is off the profile,
//   request() -> perm, save() -> true when the event address is saved, openSettings().
// Returns the decision it acted on, for tests.
export async function askEventReminders(deps, { startDate }) {
  if (running) return null
  running = true
  try { return await run(deps, startMs(startDate)) } catch { return null } finally { running = false }
}

async function run(d, start) {
  const { storage, now, log } = d
  const t = now()
  const [[, on], [, askRaw], [, shown]] = await storage.multiGet([KEY_EVENT_PUSH_ON, KEY_EVENT_ASK, KEY_EVENT_SETTINGS_SHOWN])
  const perm = await d.getPerm()
  const offer = await d.getOffer()
  const granted = perm?.status === 'granted'
  const hasGeneralToken = !granted || on === 'true' ? null : await d.hasGeneralToken()
  const decision = decideEventAsk({
    on: on === 'true', perm, offer, hasGeneralToken, ask: parseAskState(askRaw), settingsShown: shown === 'true', start, now: t,
  })
  if (!decision) return null
  if (decision === 'resave') { await prepareAndSave(d, false); return decision }

  if (decision === 'settings') {
    await storage.setItem(KEY_EVENT_SETTINGS_SHOWN, 'true')
    log(EVENT_ASK_EVENTS.settingsShown)
    const choice = await d.show('eventSettings')
    if (choice !== 'continue') return decision
    // Held BEFORE leaving: Android may restart the app when notifications are switched on, and that launch must not register the phone for everything.
    const before = d.offer.get()
    try { await d.hold() } catch { return decision }
    await storage.setItem(KEY_EVENT_SETTINGS_PENDING, JSON.stringify({ before }))
    log(EVENT_ASK_EVENTS.settingsOpened)
    await d.openSettings()
    return decision
  }

  // 'ask': the count is stored BEFORE the screen shows, so a kill on it can never make a third ask.
  const state = parseAskState(askRaw)
  await storage.setItem(KEY_EVENT_ASK, JSON.stringify({ n: state.n + 1, last: t }))
  const choice = await d.show('eventAsk')
  if (choice === 'nohost') return decision
  log(EVENT_ASK_EVENTS.shown)
  if (choice !== 'continue') { log(EVENT_ASK_EVENTS.later); return decision }
  let undo
  try { undo = await d.hold() } catch { return decision }
  let ready = false
  try { ready = (await d.clearOld()) === true } catch {}
  let yes = false
  if (ready) { try { yes = (await d.request())?.status === 'granted' } catch {} }
  if (!yes) {
    try { await undo() } catch {}
    if (ready) log(EVENT_ASK_EVENTS.denied)
    return decision
  }
  log(EVENT_ASK_EVENTS.granted)
  await prepareAndSave(d, true)
  return decision
}

// The yes is stored first, so a save that fails (offline, the migration not applied) is retried by the next "Gidiyorum", launch or language change.
async function prepareAndSave(d, fresh) {
  if (fresh) { try { await d.storage.setItem(KEY_EVENT_PUSH_ON, 'true') } catch {} }
  else if ((await d.getOffer()) !== OFFER_LATER) {   // a general yes came in meanwhile: re-saving would take that phone's profile address away
    try { await d.storage.removeItem(KEY_EVENT_PUSH_ON) } catch {}
    return false
  }
  try { return (await d.save()) === true } catch { return false }
}

// Launch and language change: a phone that said yes saves its address again (token rotation, language, an earlier failed save).
export async function resaveEventAddress(deps) {
  const { storage, getPerm } = deps
  if ((await storage.getItem(KEY_EVENT_PUSH_ON)) !== 'true') return false
  const perm = await getPerm()
  if (perm?.status !== 'granted') return false
  return prepareAndSave(deps, false)
}

// Back from Settings (or a launch that finds the marker). Allowed now: this phone is held as match-only/event-only and the address is saved.
// Not allowed: the stored offer goes back to what it was and the marker goes. Nothing is asked.
export async function resumeEventSettings(d) {
  const raw = await d.storage.getItem(KEY_EVENT_SETTINGS_PENDING)
  if (raw == null) return false
  const pending = parseSettingsPending(raw)
  const perm = await d.getPerm()
  if (!pending) { await d.storage.removeItem(KEY_EVENT_SETTINGS_PENDING); return false }
  if (perm?.status !== 'granted' || !d.canSave()) {
    try { await restoreOffer(d.storage, d.offer, pending.before) } catch { return false }
    await d.storage.removeItem(KEY_EVENT_SETTINGS_PENDING)
    return false
  }
  try { await d.hold() } catch { return false }
  let ready = false
  try { ready = (await d.clearOld()) === true } catch {}
  if (!ready) return false   // the marker stays: the next return or launch tries again
  await d.storage.removeItem(KEY_EVENT_SETTINGS_PENDING)
  await d.storage.setItem(KEY_EVENT_PUSH_ON, 'true')
  try { return (await d.save()) === true } catch { return false }
}
