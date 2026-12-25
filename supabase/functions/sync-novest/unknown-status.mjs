// A listing status Novest uses and ADA does not know: which ones, how many listings, and the note to the admins.
// Everything here is best effort: a note that fails must never fail the sync.
import { INTENT_BY_STATUS } from '../_shared/novest-feed.mjs'

export const ALERT_TITLE = 'Novest: unknown listing status'
const REPEAT_MS = 7 * 86_400_000
const TIMEOUT_MS = 5000
const PUSH_URL = 'https://exp.host/--/api/v2/push/send'

// Partner text on its way to a public GitHub issue: slug characters only, no digit run long enough to be a phone number.
const safe = slug => slug.toLowerCase().replace(/[^a-z0-9-]/g, '').replace(/\d(?:-?\d){4,}/g, 'x').slice(0, 40) || 'unreadable'

// The mapping reads a listing's FIRST status only: unknown there = hidden, unknown beside a known first one = still shown,
// unless the listing is left out for another reason (`present` = the external ids that were mapped).
export function unknownStatuses(feed, statusTerms, present) {
  const hidden = { listings: 0, slugs: new Map() }, shown = { listings: 0, slugs: new Map() }
  for (const p of feed) {
    const slugs = (p.property_status || []).map(i => statusTerms.get(i)?.slug).filter(Boolean)
    const odd = [...new Set(slugs.filter(s => !Object.hasOwn(INTENT_BY_STATUS, s)).map(safe))]
    if (!odd.length) continue
    const group = Object.hasOwn(INTENT_BY_STATUS, slugs[0]) ? shown : hidden
    if (group === shown && !present.has(`novest-${p.id}`)) continue
    group.listings++
    for (const s of odd) group.slugs.set(s, (group.slugs.get(s) ?? 0) + 1)
  }
  return hidden.listings || shown.listings ? { hidden, shown } : null
}

const named = ({ slugs }) => {
  const list = [...slugs].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
  return list.slice(0, 5).map(([s, n]) => `"${s}" (${n})`).join(', ') + (list.length > 5 ? ` and ${list.length - 5} more` : '')
}

export function alertBody({ hidden, shown }, written) {
  const lines = []
  if (hidden.listings) lines.push(`${written ? 'Hidden in ADA' : 'Sync stopped, nothing changed. Affected'}: ${hidden.listings} listing(s) with a status ADA does not know: ${named(hidden)}.`)
  if (written && shown.listings) lines.push(`Still shown: ${shown.listings} listing(s) with an unknown status after a known one: ${named(shown)}.`)
  return lines.join('\n')
}

// One in-app row per admin plus a push. The latest text is not repeated within a week (the sync runs twice a day).
export async function alertAdmins(supabase, body, log) {
  try {
    const since = new Date(Date.now() - REPEAT_MS).toISOString()
    const { data: sent, error: readErr } = await supabase.from('notifications').select('body')
      .eq('type', 'admin_alert').eq('title', ALERT_TITLE).gte('created_at', since).order('created_at', { ascending: false }).limit(1).abortSignal(AbortSignal.timeout(TIMEOUT_MS))
    if (readErr) return log('unknown_status_alert_read_failed')
    if (sent[0]?.body === body) return
    const { data: admins, error: adminErr } = await supabase.from('profiles').select('id,push_token').eq('role', 'admin').limit(100)
      .abortSignal(AbortSignal.timeout(TIMEOUT_MS))
    if (adminErr || !admins.length) return log('unknown_status_alert_no_admin')
    const { error } = await supabase.from('notifications')
      .insert(admins.map(a => ({ user_id: a.id, title: ALERT_TITLE, body, type: 'admin_alert' })))
      .abortSignal(AbortSignal.timeout(TIMEOUT_MS))
    if (error) return log('unknown_status_alert_write_failed')
    const tokens = [...new Set(admins.map(a => a.push_token?.trim()).filter(Boolean))]
    if (!tokens.length) return
    const res = await fetch(PUSH_URL, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS),
      body: JSON.stringify(tokens.map(to => ({ to, title: ALERT_TITLE, body, sound: 'default', data: { screen: 'admin', tab: 'datajobs' } }))),
    })
    if (!res.ok) log(`unknown_status_push_${res.status}`)
  } catch { log('unknown_status_alert_failed') }
}
