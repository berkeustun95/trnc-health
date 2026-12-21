import { supabase } from '../lib/supabase'
import { t } from '../constants/i18n'

export async function sendPushNotification(token, title, body, data = {}) {
  try {
    await fetch('https://exp.host/--/api/v2/push/send', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ to: token, title, body, sound: 'default', data }),
    })
  } catch {}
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
}

// Push + inbox row to one user, in THEIR preferred_language (not the admin's). titleKey/bodyKey are i18n keys, or plain text
// (t() returns an unknown key as it is). Never throws: a notification failure must not undo a committed decision.
// `params` ({ event, n } ...) replaces {event} / {n} in the recipient-language text; without it nothing changes.
// One pass, so an event name that itself contains {n} is never filled again.
export function fillParams(text, params) {
  if (!params) return text
  return String(text).replace(/\{(\w+)\}/g, (all, k) => (Object.prototype.hasOwnProperty.call(params, k) ? String(params[k] ?? '') : all))
}

export async function notifyUser(userId, titleKey, bodyKey, params) {
  try {
    if (!userId) return
    const { data: p } = await supabase.from('profiles')
      .select('push_token, preferred_language').eq('id', userId).maybeSingle()
    const lang = p?.preferred_language || 'English'
    const title = fillParams(t(titleKey, lang), params)
    const body = fillParams(t(bodyKey, lang), params)
    if (p?.push_token) await sendPushNotification(p.push_token, title, body)
    await recordNotification(userId, title, body)
  } catch {}
}
