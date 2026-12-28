// Customer / guest / admin sign-out. Signing out must also stop THIS phone receiving the account's
// pushes, and once the session ends RLS no longer lets the client touch its own profiles row, so the
// push_token is cleared BEFORE the session ends. Provider-role screens keep their original bare
// signOut() and are not routed through here (Berke, 2026-11-12). __tests__/signOutScope.test.js pins
// the scope literals below: this file holds the only local and the only global auth.signOut.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { supabase, isGuest } from '../lib/supabase'
import { canGetMatchPush } from './ktffFollow'
import { withTimeout, TimeoutError } from './withTimeout'
import { EVENT_REMINDER_ASK } from '../constants/redesign'
import { KEY_EVENT_PUSH_ON, KEY_EVENT_SETTINGS_PENDING, KEY_EVENT_ASK_PENDING } from './eventAsk'

const TOKEN_KEY = 'ada_registered_push_token'
// The Canlı Skor follow-only token (ktff_follow_settings) is kept apart from TOKEN_KEY on purpose: TOKEN_KEY is the token the
// PROFILE holds, and saveGuestPushLang / registeredPushToken must never re-send or compare the follow-only one.
const FOLLOW_TOKEN_KEY = 'ada_registered_follow_push_token'
// The event-reminder address (event_push_tokens, 20261318): its own token, kept apart from TOKEN_KEY on purpose. The profile never holds it,
// and no profiles.push_token writer in this file may ever be given it (a profile write would delete the event row by trigger).
const EVENT_TOKEN_KEY = 'ada_registered_event_push_token'
const EVENT_FORGET_KEY = 'ada_event_push_forget'   // a sign-out whose forget_event_push did not go through: retried until it does
const LANG_KEY = '@trnc_lang'
const CLEAR_TIMEOUT_MS = 3000
const EVENT_FORGET_TIMEOUT_MS = 1500   // inside the serial step: a request that never settles must not hold up every later event save

let rememberedToken = null
let rememberedFollowToken = null
let rememberedEventToken = null
let forgetArmed = false
let signingOut = false

// The token THIS device registered, kept in AsyncStorage too so a launch where registration could
// not run (offline, permission prompt pending) can still clear it. Local sign-out only clears a row
// that still holds this exact token, so another phone's newer token on the same account survives.
// This file holds every client writer of profiles.push_token: savePushToken (signed-in, a direct update) and
// the guest functions below (the set_guest_push RPC, which is guest-only on the server). Each returns without
// writing while a sign-out is under way, and unless the live session is still the user the effect captured (an
// admin signing in on this phone while A's registration waited on the permission primer must not write onto
// A's row). Order: flag, session check, remember (only for the right user), flag again, write; nothing but the
// flag check sits right before the write.
export async function savePushToken(token, userId) {
  if (signingOut) return
  await boxed(retryEventForget)
  if (signingOut) return
  const { data: { session } } = await supabase.auth.getSession()
  if (isGuest(session) || session?.user?.id !== userId) return
  if (signingOut) return
  rememberedToken = token
  try { await AsyncStorage.setItem(TOKEN_KEY, token) } catch {}
  if (signingOut) return
  await supabase.from('profiles').update({ push_token: token }).eq('id', userId)
  if (EVENT_REMINDER_ASK) await dropEventRowFromGeneralPhone(userId)
}

// Customer and admin accounts only: the role is read fresh, so no caller can save one on a partner account. Unreadable = refused.
async function accountGetsMatchPush(userId) {
  try {
    const { data, error } = await supabase.from('profiles').select('role').eq('id', userId).maybeSingle()
    return !error && canGetMatchPush(data?.role)
  } catch { return false }
}

// Canlı Skor follow-only token (Berke, 2026-12-12: a follow is consent for match notifications only). Own ktff_follow_settings
// row, signed-in accounts (guests cannot follow); never profiles or set_guest_push. Same order as savePushToken: flag, session identity
// (the live session must be this user), remember, flag again, write. true = saved.
export async function saveFollowPushToken(token, userId, lang) {
  if (signingOut) return false
  const { data: { session } } = await supabase.auth.getSession()
  if (!session || session.user?.id !== userId) return false
  if (signingOut) return false
  if (!(await accountGetsMatchPush(userId)) || signingOut) return false
  rememberedFollowToken = token
  try { await AsyncStorage.setItem(FOLLOW_TOKEN_KEY, token) } catch {}
  if (signingOut) return false
  const row = { user_id: userId, push_token: token, push_lang: lang }
  const { error } = await supabase.from('ktff_follow_settings').upsert(row, { onConflict: 'user_id' })
  return !error
}

// Language change: the follow-only token's language follows it (only a row that holds a token).
export async function saveFollowPushLang(userId, lang) {
  if (signingOut) return
  const { data: { session } } = await supabase.auth.getSession()
  if (!session || session.user?.id !== userId) return
  if (signingOut) return
  if (!(await accountGetsMatchPush(userId)) || signingOut) return
  await supabase.from('ktff_follow_settings').update({ push_lang: lang }).eq('user_id', userId).not('push_token', 'is', null)
}

// A yes to Canlı Skor's question is for match notifications only. If this phone's address is still on the profile from before
// notifications were switched off, that yes would bring every other ADA push back, so it is taken off the profile. Only this phone's
// address (another phone on the account keeps its own), customer and admin accounts only. true = nothing of this phone is left there.
export async function keepMatchPushOnly(token, userId) {
  if (signingOut) return false
  const { data: { session } } = await supabase.auth.getSession()
  if (!session || isGuest(session) || session.user?.id !== userId) return false
  if (!token) return true
  try {
    const who = await supabase.from('profiles').select('role').eq('id', userId).maybeSingle()
    if (who.error || !who.data?.role) return false
    if (!canGetMatchPush(who.data.role)) return true
    if (signingOut) return false
    const { error } = await supabase.from('profiles').update({ push_token: null }).eq('id', userId).eq('push_token', token)
    if (error) return false
  } catch { return false }
  if (rememberedToken === token) rememberedToken = null
  try { if ((await AsyncStorage.getItem(TOKEN_KEY)) === token) await AsyncStorage.removeItem(TOKEN_KEY) } catch {}
  return true
}

// A partner account keeps no match-only token (syncFollowTokenForAccount, utils/ktffFollow.js): clears this one column on the
// account's own row, whichever phone saved it. Follows, switch, language and the profile token stay as they are.
export async function clearPartnerFollowToken(userId) {
  if (signingOut) return
  const { data: { session } } = await supabase.auth.getSession()
  if (!session || session.user?.id !== userId) return
  if (signingOut) return
  const { error } = await supabase.from('ktff_follow_settings').update({ push_token: null }).eq('user_id', userId).not('push_token', 'is', null)
  if (error) return
  const { data: { session: after } } = await supabase.auth.getSession()
  if (after?.user?.id !== userId) return   // another account signed in meanwhile: the remembered token is theirs
  rememberedFollowToken = null
  try { await AsyncStorage.removeItem(FOLLOW_TOKEN_KEY) } catch {}
}

// Event-reminder address. Signed-in accounts only (the server also refuses guests and partner roles). Same order as savePushToken: flag,
// session identity, remember, flag again, write; never profiles. A new save of the token a failed sign-out still has to forget drops that
// retry first, or the retry would delete the row just written. Calls run one at a time so a forget and a save of one token cannot cross.
// true = saved; false = refused or failed (the caller keeps the yes and tries again later).
let eventChain = Promise.resolve()
let eventSaves = 0   // saves queued or running: a general phone must not delete a row while this phone's own save is pending
function eventSerial(fn) {
  const p = eventChain.then(fn)
  eventChain = p.catch(() => {})
  return p
}

export function saveEventPushToken(token, userId, lang) {
  eventSaves++
  return eventSerial(async () => {
    if (signingOut || lateForgets.has(token)) return false
    const { data: { session } } = await supabase.auth.getSession()
    if (!session || isGuest(session) || session.user?.id !== userId) return false
    if (signingOut) return false
    rememberedEventToken = { token, uid: userId }
    try { await AsyncStorage.setItem(EVENT_TOKEN_KEY, JSON.stringify({ t: token, u: userId })) } catch {}
    try { if ((await AsyncStorage.getItem(EVENT_FORGET_KEY)) === token) await AsyncStorage.removeItem(EVENT_FORGET_KEY) } catch {}
    if (signingOut) return false
    const { error } = await supabase.rpc('save_event_push', { p_token: token, p_lang: lang })
    return !error
  }).finally(() => { eventSaves-- })
}

// Two phones, one account: the event row holds ONE phone, and a wiped event-only phone would keep it (the general phone's same-value profile
// write fires no trigger). So a phone with GENERAL notifications, once per launch after it registered, deletes the account's own event row
// (RLS: own-row DELETE); an event-only phone saves its row again at its own launch. Never from an event-only phone or while its save is
// pending; customer and admin accounts only. Silent on every failure, and when the table is missing.
let eventRowDropped = false
export async function dropEventRowFromGeneralPhone(userId) {
  if (eventRowDropped || signingOut || eventSaves > 0) return
  try {
    const { data: { session } } = await supabase.auth.getSession()
    if (!session || isGuest(session) || session.user?.id !== userId) return
    if ((await AsyncStorage.getItem(KEY_EVENT_PUSH_ON)) === userId) return
    if (!(await accountGetsMatchPush(userId)) || signingOut || eventSaves > 0) return
    eventRowDropped = true
    await supabase.from('event_push_tokens').delete().eq('user_id', userId)
  } catch {}
}

// The event token this phone saved and the account that saved it (null token = none). A plain string is an unknown owner.
async function readEventToken() {
  if (rememberedEventToken) return rememberedEventToken
  let raw = null
  try { raw = await AsyncStorage.getItem(EVENT_TOKEN_KEY) } catch {}
  if (!raw) return { token: null, uid: null }
  try {
    const v = JSON.parse(raw)
    if (v && typeof v.t === 'string') return { token: v.t, uid: typeof v.u === 'string' ? v.u : null }
  } catch {}
  return { token: raw, uid: null }
}

// Forget a token: the marker first, the call, the marker removed when it went through (so a timeout or a failure leaves it for retryEventForget).
// A forget that times out may still reach the server later and delete a row saved after it for the same token. So that token is not saved again
// until that request settles (lateForgets) or the app restarts: the save returns false, the yes is kept, and the silent re-save at the next launch,
// language change or "Gidiyorum" saves it.
const lateForgets = new Set()
async function forgetEventToken(token) {
  try { await AsyncStorage.setItem(EVENT_FORGET_KEY, token) } catch {}
  const call = Promise.resolve(supabase.rpc('forget_event_push', { p_token: token }))
  let res
  try { res = await withTimeout(() => call, EVENT_FORGET_TIMEOUT_MS) } catch (e) {
    if (e instanceof TimeoutError) { lateForgets.add(token); call.then(() => lateForgets.delete(token), () => lateForgets.delete(token)) }
    throw e
  }
  if (!res.error) { try { await AsyncStorage.removeItem(EVENT_FORGET_KEY) } catch {} }
}

async function dropEventLocal() {
  rememberedEventToken = null
  for (const k of [EVENT_TOKEN_KEY, KEY_EVENT_PUSH_ON, KEY_EVENT_SETTINGS_PENDING, KEY_EVENT_ASK_PENDING]) { try { await AsyncStorage.removeItem(k) } catch {} }
}

// A session that ended or changed on its own (a global sign-out elsewhere, a dead refresh token, a recovery link): the stored yes and token belong to the
// account that gave them, so when the signed-in account is not that one (or there is none) the token is forgotten (marker armed first) and the yes is
// dropped. Account B is never saved without being asked. `uid` = the current user id, null = no session. Our own sign-outs handle themselves.
export async function reconcileEventOwner(uid, { signedOut = false } = {}) {
  if (signingOut) return
  // No session is "unknown" unless a real SIGNED_OUT said so: auth-js reports null on an offline launch whose expired token cannot refresh, though the
  // stored session is kept. A different signed-in user (a guest from "Hemen başla" included: it replaces the stored session) is always real.
  if (!uid && !signedOut) return
  try {
    const { token, uid: owner } = await readEventToken()
    let yes = null
    const markers = []
    try { yes = await AsyncStorage.getItem(KEY_EVENT_PUSH_ON) } catch {}
    for (const k of [KEY_EVENT_SETTINGS_PENDING, KEY_EVENT_ASK_PENDING]) {
      try { const raw = await AsyncStorage.getItem(k); if (raw != null) markers.push(parseMarkerOwner(raw)) } catch {}
    }
    const owners = [...(token ? [owner] : []), ...(yes != null ? [yes] : []), ...markers]
    if (!token && !yes && !markers.length) return
    if (uid && owners.every(o => o === uid)) return
    if (token) await boxed(() => eventSerial(() => forgetEventToken(token)))
    await dropEventLocal()
  } catch {}
}
function parseMarkerOwner(raw) {
  try { const v = JSON.parse(raw); return typeof v?.uid === 'string' ? v.uid : null } catch { return null }
}

// Runs the forget a failed sign-out left behind (forget_event_push is open to anon, so no session is needed). Nothing stored = nothing happens.
export function retryEventForget() {
  return eventSerial(async () => {
    let token
    try { token = await AsyncStorage.getItem(EVENT_FORGET_KEY) } catch { return }
    if (!token) return
    try { await forgetEventToken(token) } catch {}
  })
}

// The token this device registered for the signed-in account (null if none). Read-only; the order-status card compares it to
// the profile's push_token to know whether status pushes already reach this phone (20261194 falls back to that token).
export async function registeredPushToken() {
  if (rememberedToken) return rememberedToken
  try { return await AsyncStorage.getItem(TOKEN_KEY) } catch { return null }
}

// The match-only address this device registered (null if none).
export async function registeredFollowPushToken() {
  if (rememberedFollowToken) return rememberedFollowToken
  try { return await AsyncStorage.getItem(FOLLOW_TOKEN_KEY) } catch { return null }
}

// Guest: the RPC also sets preferred_language, which the duty push reads. RPC errors are silent; the next
// launch's silent registration (permission already granted) retries.
export async function saveGuestPushToken(token, userId, lang) {
  if (signingOut) return
  await boxed(retryEventForget)
  if (signingOut) return
  const { data: { session } } = await supabase.auth.getSession()
  if (!isGuest(session) || session?.user?.id !== userId) return
  if (signingOut) return
  rememberedToken = token
  try { await AsyncStorage.setItem(TOKEN_KEY, token) } catch {}
  if (signingOut) return
  await supabase.rpc('set_guest_push', { p_token: token, p_lang: lang })
}

// Guest language change: re-send the token this device registered with the new language. Nothing registered,
// nothing to send (the next registration carries the language).
export async function saveGuestPushLang(userId, lang) {
  if (signingOut) return
  const token = rememberedToken ?? await AsyncStorage.getItem(TOKEN_KEY).catch(() => null)
  if (!token) return
  const { data: { session } } = await supabase.auth.getSession()
  if (!isGuest(session) || session?.user?.id !== userId) return
  if (signingOut) return
  await supabase.rpc('set_guest_push', { p_token: token, p_lang: lang })
}

async function forgetPushToken() {
  rememberedToken = null
  rememberedFollowToken = null
  await dropEventLocal()
  try { await AsyncStorage.removeItem(TOKEN_KEY) } catch {}
  try { await AsyncStorage.removeItem(FOLLOW_TOKEN_KEY) } catch {}
}

// Best effort and time-boxed: a failure or a hang never blocks the sign-out. Offline, the token stays
// on the row until the next sign-in on any device overwrites it. auth-js (checked in the installed
// GoTrueClient._signOut) calls /logout for 'local' too and returns { error } on a network failure without
// removing the session, so offline the user stays signed in and can retry; the flag is re-armed then.
function boxed(work) {
  let timer
  const timeout = new Promise(resolve => { timer = setTimeout(resolve, CLEAR_TIMEOUT_MS) })
  return Promise.race([Promise.resolve().then(work).catch(() => {}), timeout]).finally(() => clearTimeout(timer))
}

// The follow-only token (accounts; a guest row can only be an old one from before following needed an account): this phone's token only on a local sign-out, every device on a global one.
// Without it a signed-out phone would keep getting the account's match pushes, and an old guest row abandoned at sign-in would
// hold the same token as the new account's (every result twice).
async function clearFollowToken(session, onlyThisDevice) {
  let query = supabase.from('ktff_follow_settings').update({ push_token: null }).eq('user_id', session.user.id)
  if (onlyThisDevice) {
    const token = rememberedFollowToken ?? await AsyncStorage.getItem(FOLLOW_TOKEN_KEY).catch(() => null)
    if (!token) return
    query = query.eq('push_token', token)
  }
  await query
}

// The event address. This phone's token is forgotten with the marker armed first; a global sign-out also deletes the account's own row (RLS lets it), so every phone goes.
// The forget marker is written BEFORE the call and removed after it went through, so a timeout or a failure leaves it for retryEventForget.
// Nothing stored = nothing happens.
async function clearEventToken(session, onlyThisDevice) {
  if (isGuest(session)) return
  const { token } = await readEventToken()
  let yes = null
  try { yes = await AsyncStorage.getItem(KEY_EVENT_PUSH_ON) } catch {}
  if (!token && !yes) return   // nothing stored (the flag was never on): today's app sent no DELETE here either
  if (token) {
    forgetArmed = true
    try { await forgetEventToken(token) } catch {}   // a slow or failed forget (marker kept) must not skip the delete below
    if (!(await AsyncStorage.getItem(EVENT_FORGET_KEY).catch(() => null))) forgetArmed = false
  }
  if (!onlyThisDevice) await supabase.from('event_push_tokens').delete().eq('user_id', session.user.id)
}

async function clearPushToken({ onlyThisDevice }) {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) return
  await Promise.allSettled([clearProfileToken(session, onlyThisDevice), clearFollowToken(session, onlyThisDevice), clearEventToken(session, onlyThisDevice)])
}

async function clearProfileToken(session, onlyThisDevice) {
  // A guest row belongs to this device alone, so its token goes unconditionally. The RPC needs a language and
  // the helpers take none: the device copy, else English (an abandoned row's language matters to nobody).
  if (isGuest(session)) {
    const lang = (await AsyncStorage.getItem(LANG_KEY).catch(() => null)) || 'English'
    await supabase.rpc('set_guest_push', { p_token: null, p_lang: lang })
    return
  }
  let query = supabase.from('profiles').update({ push_token: null }).eq('id', session.user.id)
  if (onlyThisDevice) {
    const token = rememberedToken ?? await AsyncStorage.getItem(TOKEN_KEY)
    if (!token) return
    query = query.eq('push_token', token)
  }
  await query
}

async function finish(signOutCall) {
  let result
  try {
    result = await signOutCall
    if (!result?.error) await forgetPushToken()
    // The user stays signed in (offline): the forget this attempt armed must not delete their still-wanted address at the next launch.
    else if (forgetArmed) { try { await AsyncStorage.removeItem(EVENT_FORGET_KEY) } catch {} }
    return result
  } finally {
    forgetArmed = false
    eventRowDropped = false
    // The flag only covers clear -> end of the sign-out call. After it there is no session (the effect returns
    // on !session, savePushToken's session check and RLS refuse), and a recovery-link session that emits no
    // SIGNED_IN must still be able to register.
    signingOut = false
  }
}

// "Çıkış yap": this device only.
export async function signOutThisDevice() {
  signingOut = true
  await boxed(() => clearPushToken({ onlyThisDevice: true }))
  return finish(supabase.auth.signOut({ scope: 'local' }))
}

// A guest session replaced WITHOUT a sign-out (an email-confirmation or recovery link opened while a guest):
// clear the guest row's token first, under the same flag, then run the switch. Anything else runs as is.
export async function endGuestSessionThen(work) {
  const { data: { session } } = await supabase.auth.getSession()
  if (!isGuest(session)) return work()
  signingOut = true
  await boxed(() => clearPushToken({ onlyThisDevice: true }))
  return finish(Promise.resolve().then(work))
}

// Safety sign-outs: every device. clearToken true where the profiles row survives (under-13 email
// account, flagged not deleted: every device is leaving, so the token goes unconditionally); false
// after delete_own_account, where the row is already gone.
export async function signOutEverywhere({ clearToken }) {
  signingOut = true
  if (clearToken) await boxed(() => clearPushToken({ onlyThisDevice: false }))
  return finish(supabase.auth.signOut({ scope: 'global' }))
}
