// send-event-reminders — "Gidiyorum" reminder pushes for Etkinlikler (events social, 20261261 / 20261262; dark behind EVENTS_SOCIAL_LIVE).
//
// Called every 15 minutes by pg_cron (event-reminders, minutes 1/16/31/46). Three kinds, all PUSH ONLY (no Bildirimler row):
//   day_before   18:00-21:59 Asia/Famagusta: events whose evening date is tomorrow (a 00:00-04:59 start counts as the previous evening);
//   three_hours  start in (now+1h, now+3h];
//   off_sale     the event is cancelled or has dropped out of the Gişe Kıbrıs feed (20 h behind the newest sync); once per person,
//                and NOTHING is sent when more than 5 events, or more than 25% of the upcoming feed, qualify at once (a broken feed).
// A plan made after the reminder moment (after 18:00 for day_before, inside the last 3 h for three_hours) does not get it.
// Each push is CLAIMED first: INSERT ... ON CONFLICT DO NOTHING into event_reminder_sends, and only the rows that came back are sent
// (a retry, an overlapping run or a second account on the same phone can never send it twice). A failed send is not retried.
// Events 2C (Gişe hide, 20261310): when the server switch gise_hide_settings.live is true, off_sale means only "counts as cancelled" and says
// the CANCELLED text, a hidden Gişe event sends plan_check once per person, and admins get English feed notices. Switch missing or off = as before.
// Who and when: window.ts. What it says (9 languages): messages.ts. Run log: event_reminder_runs, counts only.
// CALLER: only the cron's service key (Vault novest_sync_key). 'role' is sound only while verify_jwt stays true (deploy-config.json).
// The gate comes before the body is read and before the event_reminder_runs insert: a refused call must leave no run row.
import { serve } from 'https://deno.land/std@0.177.0/http/server.ts'
import { serviceCaller } from '../_shared/caller-auth.mjs'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { lastSignIns, onePerToken, pushOutcome, sendGroups, sharedTokenIds } from '../send-duty-notification/push.ts'
import { reminderMessage, type MessageKind } from './messages.ts'
import { markNoticesSent, readNotices, readSwitch } from './gise.ts'
import { inNoticeWindow, noticeMessage } from './notices.ts'
import {
  dayBeforeSlot, hhmm, OFF_SALE_STALE_HOURS, plan, threeHoursStartRange,
  type EventRow, type GoingRow, type Planned,
} from './window.ts'

const MAX_ERROR_KINDS = 20
const EVENT_COLS = 'id, title, start_date, end_date, location, status, source, last_seen_at, latitude, longitude'
const EVENT_COLS_LIVE = `${EVENT_COLS}, hidden_at, hidden_reason`

interface Profile { id: string; push_token: string | null; preferred_language: string | null }

async function finishRun(supabase: any, id: number | null, fields: Record<string, unknown>) {
  if (id == null) return
  try {
    const { error } = await supabase.from('event_reminder_runs').update({ ...fields, finished_at: new Date().toISOString() }).eq('id', id)
    if (error) console.error('event_reminder_runs finish failed', error.code)
  } catch (e) { console.error('event_reminder_runs finish threw') }
}

const chunks = <T,>(a: T[], n: number): T[][] => {
  const out: T[][] = []
  for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n))
  return out
}

// One event query, compared against its exact count (verification principle 12): a short read is recorded, not hidden.
async function readEvents(q: PromiseLike<{ data: any[] | null; error: { message: string } | null; count: number | null }>) {
  const { data, error, count } = await q
  if (error) return { rows: [] as EventRow[], error: error.message, short: false }
  const rows = data ?? []
  return { rows, error: null, short: count != null && count > rows.length }
}

// Admin notices (Events 2C): English, to every admin account with a push token, daytime only, sent_at stamped after a send.
// Returns nothing that is logged: no titles, no counts.
async function sendAdminNotices(supabase: any, now: Date, runStartMs: number, note: (k: string, n?: number) => void) {
  if (!inNoticeWindow(now)) return
  const n = await readNotices(supabase)
  if (n.error) { note('notices_read_failed'); return }
  if (!n.rows.length) return
  const { data: admins, error } = await supabase.from('profiles').select('id, push_token, preferred_language').eq('role', 'admin').not('push_token', 'is', null).limit(100)
  if (error) { note('admins_read_failed'); return }
  const people = (admins ?? []) as Profile[]
  if (!people.length) return
  const signIns = await lastSignIns(sharedTokenIds(people), async (id) => (await supabase.auth.admin.getUserById(id)).data?.user?.last_sign_in_at)
  const phones = onePerToken(people, signIns)
  const messages: unknown[] = []
  for (const row of n.rows) {
    const m = noticeMessage(row)
    for (const p of phones) messages.push({ to: p.push_token, ...m, data: { type: 'gise_admin_notice', kind: row.kind }, sound: 'default', channelId: 'default' })
  }
  const sent = await sendGroups(messages, { fetchFn: fetch, runStartMs, diag: { runStartMs, job: 'events' } })
  for (const [kind, c] of Object.entries(sent.kinds)) note(kind, c)
  if (sent.groupsAccepted > 0 && !(await markNoticesSent(supabase, n.rows.map(r => r.id)))) note('notices_mark_failed')
}

// event_going rows of one event, keyset-paged on user_id (PostgREST max-rows would cut a popular event at 1000).
async function readGoing(supabase: any, eventId: string): Promise<{ rows: GoingRow[]; error: string | null }> {
  const rows: GoingRow[] = []
  let after: string | null = null
  for (let page = 0; page < 200; page++) {
    let q = supabase.from('event_going').select('user_id, event_id, created_at').eq('event_id', eventId).order('user_id').limit(1000)
    if (after) q = q.gt('user_id', after)
    const { data, error } = await q
    if (error) return { rows: [], error: error.message }
    if (!data || data.length === 0) return { rows, error: null }
    rows.push(...data)
    after = data[data.length - 1].user_id
  }
  return { rows: [], error: 'gave up after 200 pages' }
}

serve(async (req) => {
  const caller = await serviceCaller(req.headers.get('Authorization'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'))
  if (!caller) {
    console.error('send-event-reminders: caller refused')
    return new Response(JSON.stringify({ ok: false, error: 'unauthorized' }), { status: 401, headers: { 'Content-Type': 'application/json' } })
  }
  const runStartMs = Date.now()
  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)

  let runId: number | null = null
  try {
    const { data } = await supabase.from('event_reminder_runs').insert({}).select('id').maybeSingle()
    runId = data?.id ?? null
  } catch (e) { console.error('event_reminder_runs start threw') }

  const errorKinds: Record<string, number> = Object.create(null)
  const note = (kind: string, n = 1) => {
    const key = kind in errorKinds || Object.keys(errorKinds).length < MAX_ERROR_KINDS ? kind : 'other'
    errorKinds[key] = (errorKinds[key] ?? 0) + n
  }

  const now = new Date()
  const slot = dayBeforeSlot(now)
  const range = threeHoursStartRange(now)

  // ── what the feed says about itself ───────────────────────────────────────────────────────────────────────
  const { data: newestRow, error: newestErr } = await supabase.from('events').select('last_seen_at')
    .eq('source', 'gisekibris').not('last_seen_at', 'is', null).order('last_seen_at', { ascending: false }).limit(1).maybeSingle()
  const { count: upcomingGk, error: gkErr } = await supabase.from('events').select('id', { count: 'exact', head: true })
    .eq('source', 'gisekibris').eq('status', 'approved').gt('start_date', now.toISOString())
  if (newestErr || gkErr) {
    await finishRun(supabase, runId, { outcome: 'events_query_failed' })
    return new Response(JSON.stringify({ ok: false, caller, error: 'events read failed' }), { status: 500, headers: { 'Content-Type': 'application/json' } })
  }
  const newestSeen: string | null = newestRow?.last_seen_at ?? null

  // Events 2C: everything new is behind the server switch; a missing switch (20261310 not applied) or live=false = today's behaviour.
  const swRead = await readSwitch(supabase)
  if (swRead.failed) {
    await finishRun(supabase, runId, { outcome: 'events_query_failed' })
    return new Response(JSON.stringify({ ok: false, caller, error: 'events read failed' }), { status: 500, headers: { 'Content-Type': 'application/json' } })
  }
  const sw = swRead.sw
  const cols: string = sw.live ? EVENT_COLS_LIVE : EVENT_COLS

  // ── the events that could be due now ──────────────────────────────────────────────────────────────────────
  const reads = [
    readEvents(supabase.from('events').select(cols, { count: 'exact' }).eq('status', 'approved')
      .gt('start_date', range.after.toISOString()).lte('start_date', range.upTo.toISOString()).order('start_date').limit(1000)),
    newestSeen && !sw.live
      ? readEvents(supabase.from('events').select(cols, { count: 'exact' }).in('status', ['approved', 'cancelled']).gt('start_date', now.toISOString())
          .or(`status.eq.cancelled,and(source.eq.gisekibris,last_seen_at.lt.${new Date(Date.parse(newestSeen) - OFF_SALE_STALE_HOURS * 3600_000).toISOString()})`)
          .order('start_date').limit(1000))
      : readEvents(supabase.from('events').select(cols, { count: 'exact' }).eq('status', 'cancelled').gt('start_date', now.toISOString())
          .order('start_date').limit(1000)),
  ]
  if (slot) {
    reads.push(readEvents(supabase.from('events').select(cols, { count: 'exact' }).eq('status', 'approved')
      .gte('start_date', slot.startFrom.toISOString()).lt('start_date', slot.startTo.toISOString()).order('start_date').limit(1000)))
  }
  if (sw.live) {
    reads.push(readEvents(supabase.from('events').select(cols, { count: 'exact' }).eq('source', 'gisekibris').eq('status', 'approved')
      .not('hidden_at', 'is', null).gte('hidden_at', sw.liveSince!).gt('start_date', now.toISOString()).order('start_date').limit(1000)))
  }
  const results = await Promise.all(reads)
  if (results.some(r => r.error)) {
    await finishRun(supabase, runId, { outcome: 'events_query_failed' })
    return new Response(JSON.stringify({ ok: false, caller, error: 'events read failed' }), { status: 500, headers: { 'Content-Type': 'application/json' } })
  }
  if (results.some(r => r.short)) note('events_truncated')
  const eventsById = new Map<string, EventRow>()
  for (const r of results) for (const e of r.rows) eventsById.set(e.id, e)
  const events = [...eventsById.values()]

  // ── who is going to them ──────────────────────────────────────────────────────────────────────────────────
  const going: GoingRow[] = []
  for (const e of events) {
    const g = await readGoing(supabase, e.id)
    if (g.error) {
      await finishRun(supabase, runId, { outcome: 'going_query_failed', error_kinds: errorKinds })
      return new Response(JSON.stringify({ ok: false, caller, error: 'going read failed' }), { status: 500, headers: { 'Content-Type': 'application/json' } })
    }
    going.push(...g.rows)
  }

  const planned = plan({ now, events, going, newestGisekibrisSeen: newestSeen, upcomingGisekibris: upcomingGk ?? 0, gise: sw })
  if (planned.offSaleCapped) note('off_sale_capped')
  if (sw.live) { try { await sendAdminNotices(supabase, now, runStartMs, note) } catch { note('notices_threw') } }
  if (!planned.sends.length) {
    const outcome = planned.offSaleCapped ? 'off_sale_capped' : 'nothing_due'
    await finishRun(supabase, runId, { outcome, off_sale_events: planned.offSaleEvents, error_kinds: errorKinds })
    return new Response(JSON.stringify({ ok: true, caller, outcome }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }

  // ── profiles first (a failed read must not burn a claim); people with no push token are left unclaimed ─────
  const profiles = new Map<string, Profile>()
  for (const ids of chunks([...new Set(planned.sends.map(s => s.userId))], 100)) {
    const { data, error } = await supabase.from('profiles').select('id, push_token, preferred_language').in('id', ids).limit(100)
    if (error) {
      await finishRun(supabase, runId, { outcome: 'profiles_query_failed', off_sale_events: planned.offSaleEvents, error_kinds: errorKinds })
      return new Response(JSON.stringify({ ok: false, caller, error: 'profiles read failed' }), { status: 500, headers: { 'Content-Type': 'application/json' } })
    }
    for (const p of (data ?? []) as Profile[]) profiles.set(p.id, p)
  }
  const reachable: Planned[] = planned.sends.filter(s => profiles.get(s.userId)?.push_token)

  // ── claim, then send only what was claimed ────────────────────────────────────────────────────────────────
  const claimed: Planned[] = []
  let claimChunksFailed = 0
  for (const chunk of chunks(reachable, 500)) {
    const { data, error } = await supabase.from('event_reminder_sends')
      .upsert(chunk.map(s => ({ user_id: s.userId, event_id: s.eventId, kind: s.kind })), { onConflict: 'user_id,event_id,kind', ignoreDuplicates: true })
      .select('user_id, event_id, kind')
    if (error) { claimChunksFailed++; note('claim_failed'); console.error('event_reminder_sends claim failed', error.code); continue }
    for (const r of (data ?? []) as { user_id: string; event_id: string; kind: Planned['kind'] }[]) claimed.push({ userId: r.user_id, eventId: r.event_id, kind: r.kind })
  }
  if (!claimed.length) {
    const outcome = claimChunksFailed > 0 ? 'claim_failed' : planned.offSaleCapped && !reachable.length ? 'off_sale_capped' : 'nothing_due'
    await finishRun(supabase, runId, { outcome, off_sale_events: planned.offSaleEvents, error_kinds: errorKinds })
    return new Response(JSON.stringify({ ok: outcome !== 'claim_failed', caller, outcome }), { status: outcome === 'claim_failed' ? 500 : 200, headers: { 'Content-Type': 'application/json' } })
  }

  // One push per phone: two accounts on the same token get ONE message per (event, kind) (push.ts onePerToken).
  const claimedProfiles = [...new Set(claimed.map(c => c.userId))].map(id => profiles.get(id)!)
  const signIns = await lastSignIns(sharedTokenIds(claimedProfiles),
    async (id) => (await supabase.auth.admin.getUserById(id)).data?.user?.last_sign_in_at)
  const groups = new Map<string, { kind: Planned['kind']; eventId: string; people: Profile[] }>()
  for (const c of claimed) {
    const k = `${c.kind}|${c.eventId}`
    const g = groups.get(k) ?? { kind: c.kind, eventId: c.eventId, people: [] }
    g.people.push(profiles.get(c.userId)!)
    groups.set(k, g)
  }
  const messages: unknown[] = []
  for (const g of groups.values()) {
    const e = eventsById.get(g.eventId)
    if (!e) continue
    const time = hhmm(new Date(e.start_date))
    const messageKind: MessageKind = sw.live && g.kind === 'off_sale' ? 'cancelled' : g.kind
    const lat = e.latitude == null ? NaN : Number(e.latitude), lng = e.longitude == null ? NaN : Number(e.longitude)
    const data: Record<string, unknown> = g.kind === 'three_hours'
      ? { screen: 'event_directions', event_id: e.id, ...(Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : {}) }
      : { screen: 'event', event_id: e.id }
    for (const p of onePerToken(g.people, signIns)) {
      messages.push({ to: p.push_token, ...reminderMessage(messageKind, p.preferred_language, e, time), data, sound: 'default', channelId: 'default' })
    }
  }

  const sent = await sendGroups(messages, { fetchFn: fetch, runStartMs, diag: { runStartMs, job: 'events' } })
  let pushErrors = 0
  for (const [kind, n] of Object.entries(sent.kinds)) { pushErrors += n; note(kind, n) }
  const outcome = pushOutcome(messages.length, sent.groupsAccepted, sent.groupsFailed)
  await finishRun(supabase, runId, {
    outcome, claimed: claimed.length, off_sale_events: planned.offSaleEvents,
    push_attempted: messages.length, push_ok: sent.ok, push_errors: pushErrors, error_kinds: errorKinds,
  })
  return new Response(JSON.stringify({ ok: outcome !== 'push_failed', caller, outcome }), { status: outcome === 'push_failed' ? 502 : 200, headers: { 'Content-Type': 'application/json' } })
})
