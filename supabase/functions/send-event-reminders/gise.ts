// send-event-reminders: the ONE place that reads the Gişe-hide state from the database (migration 20261310, Events 2C).
// If the shape of the server-side read changes, only this file changes. Nothing here throws: a missing switch means "not live".
import type { GiseSwitch } from './window.ts'
import type { NoticeRow } from './notices.ts'

// Missing table / schema cache / function = 20261310 not applied yet.
const MISSING = new Set(['42P01', 'PGRST205', 'PGRST202'])

export type SwitchRead = { sw: GiseSwitch; failed: false } | { sw: GiseSwitch; failed: true }

export async function readSwitch(supabase: any): Promise<SwitchRead> {
  const off: GiseSwitch = { live: false, liveSince: null }
  try {
    const { data, error } = await supabase.from('gise_hide_settings').select('live, live_since').maybeSingle()
    if (error) return { sw: off, failed: !MISSING.has(error.code) }
    if (!data || data.live !== true || !data.live_since) return { sw: off, failed: false }
    return { sw: { live: true, liveSince: data.live_since as string }, failed: false }
  } catch { return { sw: off, failed: true } }
}

export async function readNotices(supabase: any): Promise<{ rows: NoticeRow[]; error: boolean }> {
  try {
    const { data, error } = await supabase.schema('private').from('gise_admin_notices')
      .select('id, kind, event_id, title, start_date, page_url, page_up').is('sent_at', null).order('created_at').limit(200)
    if (error) return { rows: [], error: !MISSING.has(error.code) }
    return { rows: (data ?? []) as NoticeRow[], error: false }
  } catch { return { rows: [], error: true } }
}

export async function markNoticesSent(supabase: any, ids: (number | string)[]): Promise<boolean> {
  if (!ids.length) return true
  try {
    const { error } = await supabase.schema('private').from('gise_admin_notices').update({ sent_at: new Date().toISOString() }).in('id', ids)
    return !error
  } catch { return false }
}
