import { supabase } from '../lib/supabase'
import { t } from '../constants/i18n'

// Resolves true when Expo accepted the push. Expo answers 200 with a ticket whose status can still be 'error', so the ticket is read too.
// A response without json / ok (a bare mock) counts as accepted. Never throws.
export async function sendPushNotification(token, title, body, data = {}) {
  try {
    const res = await fetch('https://exp.host/--/api/v2/push/send', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ to: token, title, body, sound: 'default', data }),
    })
    if (res?.ok === false) return false
    let json = null
    try { json = await res?.json?.() } catch { json = null }
    const ticket = Array.isArray(json?.data) ? json.data[0] : json?.data
    return ticket?.status !== 'error'
  } catch { return false }
}

// Writes via the insert_notification RPC (SECURITY DEFINER) — a direct insert is
// always rejected, because the only INSERT policy on notifications is
// WITH CHECK (false). The error is surfaced rather than swallowed: this helper
// failed silently for every call site until now, and supabase-js returns
// { error } instead of throwing, so a try/catch would not have caught it either.
export async function recordNotification(userId, title, body) {
  const { error } = await supabase.rpc('insert_notification', {
    p_user_id: userId, p_title: title, p_body: body,
  })
  if (error) console.warn('recordNotification failed:', error.message)
  return !error
}

// Push + inbox row to one user, in THEIR preferred_language (not the admin's). titleKey/bodyKey are i18n keys, or plain text
// (t() returns an unknown key as it is). Never throws: a notification failure must not undo a committed decision.
// `params` ({ event, n } ...) replaces {event} / {n} in the recipient-language text; without it nothing changes.
// One pass, so an event name that itself contains {n} is never filled again.
export function fillParams(text, params) {
  if (!params) return text
  return String(text).replace(/\{(\w+)\}/g, (all, k) => (Object.prototype.hasOwnProperty.call(params, k) ? String(params[k] ?? '') : all))
}

// Returns true when the inbox row was written or the push was accepted, else false.
export async function notifyUser(userId, titleKey, bodyKey, params) {
  try {
    if (!userId) return false
    const { data: p } = await supabase.from('profiles')
      .select('push_token, preferred_language').eq('id', userId).maybeSingle()
    const lang = p?.preferred_language || 'English'
    const title = fillParams(t(titleKey, lang), params)
    const body = fillParams(t(bodyKey, lang), params)
    const pushed = p?.push_token ? await sendPushNotification(p.push_token, title, body) : false
    const recorded = await recordNotification(userId, title, body)
    return pushed || recorded
  } catch { return false }
}
