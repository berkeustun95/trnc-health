// send-event-reminders: the event reads. A service-key read bypasses the app's read rule (events_select: hidden_at IS NULL), and since
// 20261310 a hidden Gişe event is status 'approved' + hidden_at. Every read here filters hidden_at IS NULL (switch on or off), EXCEPT the cancelled
// read: it deliberately has no hidden_at filter, because a hidden organiser event that was cancelled must still send its cancel news (organiser.ts).
// Hidden rows enter a plan only through gise.ts hiddenToEvents (switch on). Deno-testable: takes the client as an argument.
import { OFF_SALE_STALE_HOURS, type EventRow } from './window.ts'

export async function readEvents(q: PromiseLike<{ data: any[] | null; error: { message: string } | null; count: number | null }>) {
  const { data, error, count } = await q
  if (error) return { rows: [] as EventRow[], error: error.message, short: false }
  const rows = data ?? []
  return { rows, error: null, short: count != null && count > rows.length }
}

export const visible = (q: any) => q.is('hidden_at', null)

export async function readFeedStats(supabase: any, now: Date) {
  const newest = await visible(supabase.from('events').select('last_seen_at') // unpaged-ok: .limit(1).maybeSingle() below
    .eq('source', 'gisekibris').not('last_seen_at', 'is', null)).order('last_seen_at', { ascending: false }).limit(1).maybeSingle()
  const upcoming = await visible(supabase.from('events').select('id', { count: 'exact', head: true })
    .eq('source', 'gisekibris').eq('status', 'approved')).gt('start_date', now.toISOString())
  return {
    error: newest.error || upcoming.error ? true : false,
    newestSeen: (newest.data?.last_seen_at ?? null) as string | null,
    upcoming: (upcoming.count ?? 0) as number,
  }
}

export interface ReadArgs {
  cols: string
  now: Date
  range: { after: Date; upTo: Date }
  slot: { startFrom: Date; startTo: Date } | null
  live: boolean
  newestSeen: string | null
}

export function buildReads(supabase: any, a: ReadArgs) {
  const { cols, now, range, slot, live, newestSeen } = a
  // unpaged-ok: every caller adds .limit(1000) and readEvents compares count: 'exact' to rows received
  const sel = () => visible(supabase.from('events').select(cols, { count: 'exact' }))
  const reads = [
    readEvents(sel().eq('status', 'approved')
      .gt('start_date', range.after.toISOString()).lte('start_date', range.upTo.toISOString()).order('start_date').limit(1000)),
    // The cancelled read is NOT filtered on hidden_at: a hidden organiser event that was cancelled still owes its going-people the news
    // (organiser.ts filterSends keeps exactly that row and drops every other hidden one). Only the approved reads and the stale rule stay visible-only.
    readEvents(supabase.from('events').select(cols, { count: 'exact' }).eq('status', 'cancelled').gt('start_date', now.toISOString()).order('start_date').limit(1000)),
    ...(newestSeen && !live
      ? [readEvents(sel().eq('status', 'approved').eq('source', 'gisekibris').gt('start_date', now.toISOString())
          .lt('last_seen_at', new Date(Date.parse(newestSeen) - OFF_SALE_STALE_HOURS * 3600_000).toISOString())
          .order('start_date').limit(1000))]
      : []),
  ]
  if (slot) {
    reads.push(readEvents(sel().eq('status', 'approved')
      .gte('start_date', slot.startFrom.toISOString()).lt('start_date', slot.startTo.toISOString()).order('start_date').limit(1000)))
  }
  return reads
}
