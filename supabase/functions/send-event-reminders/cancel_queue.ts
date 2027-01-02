// send-event-reminders: the cancel-notice queue (event_cancel_notices, 20261290). A deleted organiser event leaves one row per person who was going
// (recipient, title, start; no event id). Each run sends what is queued and unsent, claiming a row (sent_at) BEFORE its push, like reminders.
// The functions take the supabase client as a parameter and use no remote imports, so cancel_queue_test.ts runs offline with a fake.
import { onePerToken } from '../send-duty-notification/push.ts'
import { CANCEL_DATA, organiserCancelMessage, type Recipient } from './organiser.ts'

export interface Notice { id: number; recipient: string; title: string; start_date: string }

export async function readNotices(supabase: any, nowIso: string): Promise<{ rows: Notice[]; error: string | null; short: boolean }> {
  const { data, error, count } = await supabase.from('event_cancel_notices').select('id, recipient, title, start_date', { count: 'exact' })
    .is('sent_at', null).gt('start_date', nowIso).order('id').limit(1000)
  if (error) return { rows: [], error: error.message, short: false }
  const rows = (data ?? []) as Notice[]
  return { rows, error: null, short: count != null && count > rows.length }
}

// Only the rows this call stamped (sent_at was still null) come back: an overlapping run cannot claim the same row twice.
export async function claimNotices(supabase: any, ids: number[], nowIso: string, chunkSize = 200): Promise<{ claimed: Set<number>; failedChunks: number }> {
  const claimed = new Set<number>()
  let failedChunks = 0
  for (let i = 0; i < ids.length; i += chunkSize) {
    const { data, error } = await supabase.from('event_cancel_notices').update({ sent_at: nowIso })
      .in('id', ids.slice(i, i + chunkSize)).is('sent_at', null).select('id')
    if (error) { failedChunks++; continue }
    for (const r of (data ?? []) as { id: number }[]) claimed.add(r.id)
  }
  return { claimed, failedChunks }
}

// Notices whose recipient has a push token (the rest stay queued, unstamped).
export const reachableNotices = (rows: Notice[], profiles: ReadonlyMap<string, Recipient>): Notice[] =>
  rows.filter(n => profiles.get(n.recipient)?.push_token)

// One push per phone per notice group (title + start), like reminders group by event.
export function buildNoticeMessages(claimed: Notice[], profiles: ReadonlyMap<string, Recipient>, signIns: Map<string, number>): unknown[] {
  const groups = new Map<string, { title: string; people: Recipient[] }>()
  for (const n of claimed) {
    const k = `${n.title}|${n.start_date}`
    const g = groups.get(k) ?? { title: n.title, people: [] }
    g.people.push(profiles.get(n.recipient)!)
    groups.set(k, g)
  }
  const messages: unknown[] = []
  for (const g of groups.values()) {
    for (const p of onePerToken(g.people as { id: string; push_token: string | null; preferred_language: string | null }[], signIns)) {
      messages.push({ to: p.push_token, ...organiserCancelMessage(p.preferred_language, g.title), data: { ...CANCEL_DATA }, sound: 'default', channelId: 'default' })
    }
  }
  return messages
}
