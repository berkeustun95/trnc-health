// "Gidiyorum" asks for EVENT REMINDERS ONLY (EVENT_REMINDER_ASK, dark). A yes goes to the separate event address (save_event_push, 20261318),
// never to profiles.push_token, so the daily pharmacy alert and the Friday note stay off. Pure steps, no React Native imports: App.js passes
// the native pieces in (same shape as utils/matchPushPrompt.js). Nothing here logs an event id or name.
import { KEY_DUTY_OFFER, OFFER_LATER, OFFER_GRANTED, asksDirectly } from './onboardingState'
import { canGetMatchPush } from './ktffFollow'
import { clearOldAddress } from './matchPushPrompt'

export const KEY_EVENT_ASK = '@ada_event_ask'                         // JSON { n, last }: asks shown on this phone, never reset
export const KEY_EVENT_SETTINGS_SHOWN = '@ada_event_settings_shown'   // 'true': the "Bildirimler kapalı" message was shown on this phone
export const KEY_EVENT_SETTINGS_PENDING = '@ada_event_settings_pending' // JSON { before }: left for Settings; the offer as it was
export const KEY_EVENT_ASK_PENDING = '@ada_event_ask_pending'         // JSON { before }: the phone's question is open (or was, if the app was killed on it)
export const KEY_EVENT_PUSH_ON = '@ada_event_push_on'                 // the user id that said yes to event reminders on this phone; another account is never saved without being asked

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
    return { before: typeof v.before === 'string' ? v.before : null, uid: typeof v.uid === 'string' ? v.uid : null }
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
export function decideEventAsk({ on, perm, offer, hasGeneralToken, ask, settingsShown, start, now, os, osVersion, deniedOnce }) {
  if (!perm || typeof perm.status !== 'string') return null
  const granted = perm.status === 'granted'
  if (on === true) return granted ? 'resave' : null
  if (start == null || start - now < EVENT_ASK_MIN_LEAD_MS) return null
  if (granted) {
    if (offer !== OFFER_LATER || hasGeneralToken !== false) return null
    return capAllows(ask, now) ? 'ask' : null
  }
  // Android 13+: canAskAgain false after ONE swipe-away is not blocked (the phone asks again when requested); only a refusal seen before is.
  // Android 12 and older never show a question (canAskAgain is false whenever notifications are off): that is always the Settings message.
  const blocked = perm.canAskAgain === false && !(asksDirectly({ os, version: osVersion }) && deniedOnce !== true)
  if (blocked) return settingsShown === true ? null : 'settings'
  return capAllows(ask, now) ? 'ask' : null
}

// Puts the stored offer back to what it was before the hold. `offer` is App's live copy (get/set).
export async function restoreOffer(storage, offer, before) {
  offer.set(before)
  if (before == null) await storage.removeItem(KEY_DUTY_OFFER)
  else await storage.setItem(KEY_DUTY_OFFER, before)
}

// A general yes (duty alerts) in the stored offer or in App's live copy, which rememberDutyOffer sets first.
async function generalYes(d) {
  try { if ((await d.getOffer()) === OFFER_GRANTED) return true } catch {}
  return d.offer.get() === OFFER_GRANTED
}
// An undo never overwrites a general yes that landed while the question or clearOld was running.
async function safeUndo(d, undo) {
  if (await generalYes(d)) return
  try { await undo() } catch {}
}
async function restoreUnlessGeneral(d, before) {
  if (await generalYes(d)) return
  await restoreOffer(d.storage, d.offer, before)
}

let running = false   // one flow at a time: a second "Gidiyorum" while the question is open must not count again
export const isAskRunning = () => running

// The flow behind a saved "Gidiyorum". Every native piece comes in through deps:
//   storage, now(), log(name), uid(), os, getPerm(), getOffer() (the stored offer), offer {get,set}, deniedOnce(), hasGeneralToken(),
//   show(variant) -> 'continue' | 'later' | 'nohost', hold() -> undo (stores "later" and sets the match-only marker, as Canlı Skor's question does),
//   clearOld() -> true when this phone's old general address is off the profile, request() -> perm, save() -> true when the event address is saved,
//   openSettings(), failed() (tells the person that nothing was opened), canSave().
// Returns the decision it acted on, for tests.
export async function askEventReminders(deps, { startDate }) {
  if (running) return null
  running = true
  try { return await run(deps, startMs(startDate)) } catch { return null } finally { running = false }
}

async function run(d, start) {
  const { storage, now, log } = d
  const t = now()
  const uid = d.uid()
  if (!uid) return null
  const [[, on], [, askRaw], [, shown]] = await storage.multiGet([KEY_EVENT_PUSH_ON, KEY_EVENT_ASK, KEY_EVENT_SETTINGS_SHOWN])
  const perm = await d.getPerm()
  const offer = await d.getOffer()
  const granted = perm?.status === 'granted'
  const mine = on === uid
  const hasGeneralToken = !granted || mine ? null : await d.hasGeneralToken()
  const deniedOnce = perm?.canAskAgain === false && !granted ? await d.deniedOnce() : false
  const decision = decideEventAsk({
    on: mine, perm, offer, hasGeneralToken, ask: parseAskState(askRaw), settingsShown: shown === 'true', start, now: t, os: d.os, osVersion: d.osVersion, deniedOnce,
  })
  if (!decision) return null
  if (decision === 'resave') { await prepareAndSave(d, false); return decision }

  if (decision === 'settings') {
    await storage.setItem(KEY_EVENT_SETTINGS_SHOWN, 'true')
    const choice = await d.show('eventSettings')
    if (choice === 'nohost') { await storage.removeItem(KEY_EVENT_SETTINGS_SHOWN); return decision }   // never drawn: not shown, not counted
    log(EVENT_ASK_EVENTS.settingsShown)
    if (choice !== 'continue') return decision
    // Held BEFORE leaving, and this phone's old general address taken off BEFORE leaving: pharmacy alerts must not start while the person is in
    // Settings, and Android may restart the app when notifications are switched on (that launch must not register the phone for everything).
    await storage.setItem(KEY_EVENT_SETTINGS_PENDING, JSON.stringify({ before: offer, uid }))
    let undo
    try { undo = await d.hold() } catch { await storage.removeItem(KEY_EVENT_SETTINGS_PENDING); return decision }
    let ready = false
    try { ready = (await d.clearOld()) === true } catch {}
    if (!ready) {
      await safeUndo(d, undo)
      await storage.removeItem(KEY_EVENT_SETTINGS_PENDING)
      await storage.removeItem(KEY_EVENT_SETTINGS_SHOWN)   // nothing was opened: the message may come again
      try { d.failed() } catch {}
      return decision
    }
    if (await generalYes(d)) { await storage.removeItem(KEY_EVENT_SETTINGS_PENDING); return decision }
    log(EVENT_ASK_EVENTS.settingsOpened)
    await d.openSettings()
    return decision
  }

  // 'ask': the count is stored BEFORE the screen shows, so a kill on it can never make a third ask.
  const state = parseAskState(askRaw)
  await storage.setItem(KEY_EVENT_ASK, JSON.stringify({ n: state.n + 1, last: t }))
  const choice = await d.show('eventAsk')
  if (choice === 'nohost') {   // a screen that could not be drawn does not use up an ask
    if (askRaw == null) await storage.removeItem(KEY_EVENT_ASK)
    else await storage.setItem(KEY_EVENT_ASK, askRaw)
    return decision
  }
  log(EVENT_ASK_EVENTS.shown)
  if (choice !== 'continue') { log(EVENT_ASK_EVENTS.later); return decision }
  await storage.setItem(KEY_EVENT_ASK_PENDING, JSON.stringify({ before: offer, uid }))   // a kill on the phone's question is undone at the next launch
  let undo
  try { undo = await d.hold() } catch { await storage.removeItem(KEY_EVENT_ASK_PENDING); return decision }
  let ready = false
  try { ready = (await d.clearOld()) === true } catch {}
  let yes = false
  if (ready && !(await generalYes(d))) { try { yes = (await d.request())?.status === 'granted' } catch {} }
  if (!yes) {
    await safeUndo(d, undo)
    await storage.removeItem(KEY_EVENT_ASK_PENDING)
    if (ready) { await storage.removeItem(KEY_EVENT_SETTINGS_PENDING); log(EVENT_ASK_EVENTS.denied) }   // a refusal ends a left-over Settings hold too
    return decision
  }
  log(EVENT_ASK_EVENTS.granted)
  if (await generalYes(d)) { await storage.removeItem(KEY_EVENT_ASK_PENDING); return decision }   // a general yes landed meanwhile: it wins
  await prepareAndSave(d, true)
  await storage.removeItem(KEY_EVENT_ASK_PENDING)
  return decision
}

// The yes is stored (bound to this account) first, so a save that fails (offline, the migration not applied) is retried by the next "Gidiyorum", launch or language change.
async function prepareAndSave(d, fresh) {
  if (fresh) { try { await d.storage.setItem(KEY_EVENT_PUSH_ON, d.uid()) } catch {} }
  else if ((await d.getOffer()) !== OFFER_LATER) {   // a general yes came in meanwhile: re-saving would take that phone's profile address away
    try { await d.storage.removeItem(KEY_EVENT_PUSH_ON) } catch {}
    return false
  }
  try { return (await d.save()) === true } catch { return false }
}

// Launch and language change: a phone that said yes saves its address again (token rotation, language, an earlier failed save).
// Only for the account that said yes: another account on this phone is never saved without being asked.
export async function resaveEventAddress(deps) {
  const uid = deps.uid()
  if (!uid || (await deps.storage.getItem(KEY_EVENT_PUSH_ON)) !== uid) return false
  const perm = await deps.getPerm()
  if (perm?.status !== 'granted') return false
  return prepareAndSave(deps, false)
}

// Back from Settings, or a launch that finds a marker (Settings, or the phone's question the app was killed on).
//   a general yes since the hold: the marker is dropped, nothing event-only happens.
//   allowed now: event-only, for every offer the person had before (this ask and its Settings sheet only ever mean event reminders).
//   Settings, not allowed yet: the hold STAYS, for every earlier offer, until permission is granted or a general yes is given.
//   the phone's question, not allowed: the old offer goes back.
export async function resumeEventSettings(d) {
  const [[, sRaw], [, aRaw]] = await d.storage.multiGet([KEY_EVENT_SETTINGS_PENDING, KEY_EVENT_ASK_PENDING])
  if (sRaw != null) return resumeOne(d, KEY_EVENT_SETTINGS_PENDING, sRaw, true)
  if (aRaw != null && !running) return resumeOne(d, KEY_EVENT_ASK_PENDING, aRaw, false)
  return false
}

async function resumeOne(d, key, raw, settings) {
  const { storage } = d
  const uid = d.uid()
  const pending = parseSettingsPending(raw)
  // A marker belongs to the account that wrote it: another account (or none) never inherits it.
  if (!pending || !uid || pending.uid !== uid) { await storage.removeItem(key); return false }
  if (await generalYes(d)) { await storage.removeItem(key); return false }
  if ((await storage.getItem(KEY_EVENT_PUSH_ON)) === uid) { await storage.removeItem(key); return false }
  const perm = await d.getPerm()
  const canSave = d.canSave()
  if (perm?.status !== 'granted' || !canSave) {
    if (settings && canSave) {
      // Settings, not enabled yet: the hold and the marker STAY, whatever the offer was before. A kill between the marker, the hold and clearOld may have left
      // the hold missing (the stored offer is still the old one) or the old general address on the profile, so both are made good again.
      // A stored 'granted' with the marker present is read as a general yes (generalYes above already dropped it): never override a real one.
      if ((await d.getOffer()) !== OFFER_LATER) { try { await d.hold() } catch { return false } }
      try { await d.clearOld() } catch {}
      return false
    }
    try { await restoreUnlessGeneral(d, pending.before) } catch { return false }
    await storage.removeItem(key)
    return false
  }
  // Allowed: a yes on this ask or its Settings sheet is event reminders only, whatever the offer was before.
  try { await d.hold() } catch { return false }
  let ready = false
  try { ready = (await d.clearOld()) === true } catch {}
  if (!ready) return false   // the marker stays: the next return or launch tries again
  if ((await generalYes(d)) || (await storage.getItem(key)) == null) return false   // a general yes landed while the old address was being taken off
  await storage.setItem(KEY_EVENT_PUSH_ON, uid)
  await storage.removeItem(key)
  try { return (await d.save()) === true } catch { return false }
}

// Right before save_event_push (after the token was fetched): false when a general yes is stored or live, so the save cannot take a profile address away.
export async function eventOnlyHolds({ storage, offer }) {
  try { if ((await storage.getItem(KEY_DUTY_OFFER)) === OFFER_GRANTED) return false } catch {}
  return offer.get() !== OFFER_GRANTED
}

// Whether the ask may open right now. One flat object so a test can flip each condition: a signed-in customer or admin (never a guest or a partner role)
// whose profile has loaded, past every gate, with the onboarding done and no launch sheet or dialog up.
export function eventAskBlocked(c) {
  const ok = c.signedIn && !c.guest && c.profileMatches && canGetMatchPush(c.role) && !c.forceUpdate && !c.gateActive && !c.ageIneligible &&
    !c.ageDeletedNotice && c.onbPending === null && !c.splashUp && !c.sheetUp && !c.dialogUp && !c.gateUp
  return !ok
}

// The "take this phone's old general address off the profile" step the phone's question and the Settings sheet wait for.
export function makeClearOld({ userId, isDevice, readProfile, remembered, real, clear }) {
  return async () => {
    const id = userId()
    if (!id) return false
    if (!isDevice) return true   // a simulator never has an address
    return clearOldAddress({ readProfile: () => readProfile(id), remembered, real, clear: token => clear(token, id) })
  }
}

// A guest who signed up from "Gidiyorum" is asked once the dialogs in the way are gone, within `tries` looks `waitMs` apart, in the same session.
export async function whenClear({ blocked, gone, act, tries = 40, waitMs = 1500, sleep = ms => new Promise(r => setTimeout(r, ms)) }) {
  for (let i = 0; i < tries; i++) {
    if (gone()) return false
    if (!blocked()) { await act(); return true }
    await sleep(waitMs)
  }
  return false
}

// The inbox's row above the list. null = no row.
//   'eventOnly' event reminders are on and nothing else is; 'off' ADA can still turn notifications on; 'settings' only the phone's settings can.
export function pushRowKind({ perm, offerLater, eventOnly }) {
  if (!perm) return null
  if (perm.status === 'granted') return offerLater ? (eventOnly === true ? 'eventOnly' : 'off') : null
  return perm.canAskAgain === false ? 'settings' : 'off'
}
export async function isEventOnly(storage, uid) {
  try { return !!uid && (await storage.getItem(KEY_EVENT_PUSH_ON)) === uid } catch { return false }
}
