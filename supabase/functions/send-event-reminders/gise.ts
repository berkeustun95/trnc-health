// send-event-reminders: the ONE place that reads the Gişe-hide state from the database (migration 20261310, Events 2C).
// It talks to two service_role functions only: public.event_reminder_gise_state() and public.event_reminder_gise_mark_sent(uuid[]).
// gise_hide_settings has no client privilege at all, so nothing here selects from it. Nothing here throws: a missing function means "not live".
import type { EventRow, GiseSwitch } from './window.ts'
import type { NoticeRow } from './notices.ts'
import type { OrganiserEventRow } from './organiser.ts'

// 42883 = undefined function (Postgres), PGRST202 = function not in the schema cache (PostgREST): 20261310 is not applied yet.
const MISSING = new Set(['42883', 'PGRST202'])

export interface HiddenRow {
  event_id: string
  title: string
  start_date: string
  ends_at: string | null
  hidden_at: string
  kind: string | null
  auto: boolean
  cancelled: boolean
  is_test: boolean | null
  is_nightlife: boolean | null
}
export interface GiseState { sw: GiseSwitch; notices: NoticeRow[]; hidden: HiddenRow[] }
export type StateRead = ({ failed: false } | { failed: true }) & GiseState

const OFF: GiseState = { sw: { live: false, liveSince: null }, notices: [], hidden: [] }

export async function readGiseState(supabase: any): Promise<StateRead> {
  try {
    const { data, error } = await supabase.rpc('event_reminder_gise_state')
    if (error) return { ...OFF, failed: !MISSING.has(error.code) }
    if (!data || data.live !== true || !data.live_since) return { ...OFF, failed: false }
    return {
      failed: false,
      sw: { live: true, liveSince: data.live_since as string },
      notices: Array.isArray(data.notices) ? data.notices as NoticeRow[] : [],
      hidden: Array.isArray(data.hidden) ? data.hidden as HiddenRow[] : [],
    }
  } catch { return { ...OFF, failed: true } }
}

// The hidden Gişe events the state function returns, shaped as event rows for plan(): approved + hidden_at (+ the reason's kind).
// The service key bypasses the app's read rule, so this is the only way a hidden row ever enters a plan.
export function hiddenToEvents(hidden: HiddenRow[]): OrganiserEventRow[] {
  return hidden.map(h => ({
    id: h.event_id, title: h.title, start_date: h.start_date, end_date: h.ends_at ?? null, location: null,
    status: 'approved', source: 'gisekibris', last_seen_at: null, latitude: null, longitude: null,
    hidden_at: h.hidden_at, is_test: h.is_test ?? null, is_nightlife: h.is_nightlife ?? null,
    hidden_reason: h.kind ? `ADA-GIZLE|${h.kind}|${h.hidden_at}|${h.auto ? 'auto' : 'hand'}` : null,
  }))
}

export async function markNoticesSent(supabase: any, ids: (number | string)[]): Promise<boolean> {
  if (!ids.length) return true
  try {
    const { error } = await supabase.rpc('event_reminder_gise_mark_sent', { p_ids: ids })
    return !error
  } catch { return false }
}
