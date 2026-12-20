// send-event-reminders — "Gidiyorum" reminder pushes for Etkinlikler (events social, 20261261 / 20261262; dark behind EVENTS_SOCIAL_LIVE).
//
// Called every 15 minutes by pg_cron (event-reminders, minutes 1/16/31/46). Three kinds, all PUSH ONLY (no Bildirimler row):
//   day_before   18:00-21:59 Asia/Famagusta: events whose evening date is tomorrow (a 00:00-04:59 start counts as the previous evening);
//   three_hours  start in (now+1h, now+3h];
//   off_sale     the event is cancelled or has dropped out of the Gişe Kıbrıs feed (20 h behind the newest sync); once per person,
//                and NOTHING is sent when more than 5 events, or more than 25% of the upcoming feed, qualify at once (a broken feed).
// ORGANISER EVENTS (slice 4, organiser.ts): a hidden event gets no reminder (only its cancel/removal news, to the people going); a test event goes
// to event_testers only; a nightlife event is skipped for a known minor while event_admin_settings.nightlife_gate applies to them. An organiser event
// that was cancelled or removed says "Etkinlik iptal edildi" (data.screen 'plans') instead of the Gişe "off sale" text; the claim kind stays off_sale.
// CANCEL QUEUE (cancel_queue.ts): event_cancel_notices (an organiser event deleted while approved) is drained each run, one push per notice, claimed
// (sent_at) before sending; people with no push token stay queued. A failed queue read never stops the reminders. Counts-only log line per run.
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
import { famagustaToday } from '../_shared/nightlife-rules.ts'
import { buildNoticeMessages, claimNotices, readNotices, reachableNotices, type Notice } from './cancel_queue.ts'
import { buildReminderMessages, filterSends, readRules, type OrganiserEventRow, type Recipient } from './organiser.ts'
import { hiddenToEvents, markNoticesSent, readGiseState, type GiseState } from './gise.ts'
import { buildReads, readFeedStats } from './reads.ts'
import { inNoticeWindow, noticeMessage } from './notices.ts'
import {
  dayBeforeSlot, OFF_SALE_STALE_HOURS, plan, threeHoursStartRange,
  type EventRow, type GoingRow, type Planned,
} from './window.ts'

const MAX_ERROR_KINDS = 20
const EVENT_COLS = 'id, title, start_date, end_date, location, status, source, last_seen_at, latitude, longitude, hidden_at, hidden_reason, is_test, is_nightlife'

type Profile = Recipient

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

// Admin notices (Events 2C): English, to every admin account with a push token, daytime only, sent_at stamped after a send.
// Returns nothing that is logged: no titles, no counts.
async function sendAdminNotices(supabase: any, notices: GiseState['notices'], now: Date, runStartMs: number, note: (k: string, n?: number) => void) {
  if (!inNoticeWindow(now) || !notices.length) return
  const { data: admins, error } = await supabase.from('profiles').select('id, push_token, preferred_language').eq('role', 'admin').not('push_token', 'is', null).limit(100)
  if (error) { note('admins_read_failed'); return }
  const people = (admins ?? []) as Profile[]
  if (!people.length) return
  const signIns = await lastSignIns(sharedTokenIds(people), async (id) => (await supabase.auth.admin.getUserById(id)).data?.user?.last_sign_in_at)
  const phones = onePerToken(people, signIns)
  const messages: unknown[] = []
  for (const row of notices) {
    const m = noticeMessage(row)
    for (const p of phones) messages.push({ to: p.push_token, ...m, data: { type: 'gise_admin_notice', kind: row.kind }, sound: 'default', channelId: 'default' })
  }
  const sent = await sendGroups(messages, { fetchFn: fetch, runStartMs, diag: { runStartMs, job: 'events' } })
  for (const [kind, c] of Object.entries(sent.kinds)) note(kind, c)
  if (sent.groupsAccepted > 0 && !(await markNoticesSent(supabase, notices.map(r => r.id)))) note('notices_mark_failed')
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
  const feed = await readFeedStats(supabase, now)
  if (feed.error) {
    await finishRun(supabase, runId, { outcome: 'events_query_failed' })
    return new Response(JSON.stringify({ ok: false, caller, error: 'events read failed' }), { status: 500, headers: { 'Content-Type': 'application/json' } })
  }
  const newestSeen = feed.newestSeen
  const upcomingGk = feed.upcoming

  // Events 2C: everything new is behind the server switch; a missing switch (20261310 not applied) or live=false = today's behaviour.
  const swRead = await readGiseState(supabase)
  if (swRead.failed) {
    await finishRun(supabase, runId, { outcome: 'events_query_failed' })
    return new Response(JSON.stringify({ ok: false, caller, error: 'events read failed' }), { status: 500, headers: { 'Content-Type': 'application/json' } })
  }
  const sw = swRead.sw

  // ── the events that could be due now ──────────────────────────────────────────────────────────────────────
  const reads = buildReads(supabase, { cols: EVENT_COLS, now, range, slot, live: sw.live, newestSeen })
  const results = await Promise.all(reads)
  if (results.some(r => r.error)) {
    await finishRun(supabase, runId, { outcome: 'events_query_failed' })
    return new Response(JSON.stringify({ ok: false, caller, error: 'events read failed' }), { status: 500, headers: { 'Content-Type': 'application/json' } })
  }
  if (results.some(r => r.short)) note('events_truncated')
  const eventsById = new Map<string, OrganiserEventRow>()
  for (const r of results) for (const e of r.rows) eventsById.set(e.id, e as OrganiserEventRow)
  for (const e of hiddenToEvents(swRead.hidden)) if (!eventsById.has(e.id)) eventsById.set(e.id, e)
  const events = [...eventsById.values()]

  const { rules, error: rulesErr } = await readRules(supabase, famagustaToday(now))
  if (rulesErr || !rules) {
    await finishRun(supabase, runId, { outcome: 'events_query_failed' })
    return new Response(JSON.stringify({ ok: false, caller, error: 'events read failed' }), { status: 500, headers: { 'Content-Type': 'application/json' } })
  }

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
  if (sw.live) { try { await sendAdminNotices(supabase, swRead.notices, now, runStartMs, note) } catch { note('notices_threw') } }

  // ── the cancel-notice queue (a failed read is noted; the reminders carry on) ───────────────────────────────
  let notices: Notice[] = []
  const nr = await readNotices(supabase, now.toISOString())
  if (nr.error) { note('cancel_notices_read_failed'); console.error('event_cancel_notices read failed') }
  else { notices = nr.rows; if (nr.short) note('cancel_notices_truncated') }

  if (!planned.sends.length && !notices.length) {
    const outcome = planned.offSaleCapped ? 'off_sale_capped' : 'nothing_due'
    await finishRun(supabase, runId, { outcome, off_sale_events: planned.offSaleEvents, error_kinds: errorKinds })
    return new Response(JSON.stringify({ ok: true, caller, outcome }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }

  // ── profiles first (a failed read must not burn a claim); people with no push token are left unclaimed ─────
  const profiles = new Map<string, Profile>()
  for (const ids of chunks([...new Set([...planned.sends.map(s => s.userId), ...notices.map(n => n.recipient)])], 100)) {
    const { data, error } = await supabase.from('profiles').select('id, push_token, preferred_language, date_of_birth').in('id', ids).limit(100)
    if (error) {
      await finishRun(supabase, runId, { outcome: 'profiles_query_failed', off_sale_events: planned.offSaleEvents, error_kinds: errorKinds })
      return new Response(JSON.stringify({ ok: false, caller, error: 'profiles read failed' }), { status: 500, headers: { 'Content-Type': 'application/json' } })
    }
    for (const p of (data ?? []) as Profile[]) profiles.set(p.id, p)
  }
  rules.giseLive = sw.live
  rules.giseLiveSince = sw.liveSince
  const filtered = filterSends(planned.sends, eventsById, profiles, rules)
  const reachable: Planned[] = filtered.sends.filter(s => profiles.get(s.userId)?.push_token)
  const reachableNotes = reachableNotices(notices, profiles)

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
  const noticeClaim = reachableNotes.length ? await claimNotices(supabase, reachableNotes.map(n => n.id), now.toISOString()) : null
  if (noticeClaim?.failedChunks) { note('cancel_notices_claim_failed', noticeClaim.failedChunks); console.error('event_cancel_notices claim failed') }
  const claimedNotices = noticeClaim ? reachableNotes.filter(n => noticeClaim.claimed.has(n.id)) : []
  const c = filtered.counts
  console.log(`send-event-reminders counts: planned=${planned.sends.length} skipped_hidden=${c.skipped_hidden} skipped_test=${c.skipped_test} skipped_nightlife=${c.skipped_nightlife} claimed=${claimed.length} notices_queued=${notices.length} notices_sent=${claimedNotices.length}`)
  if (!claimed.length && !claimedNotices.length) {
    const outcome = claimChunksFailed > 0 ? 'claim_failed' : planned.offSaleCapped && !reachable.length ? 'off_sale_capped' : 'nothing_due'
    await finishRun(supabase, runId, { outcome, off_sale_events: planned.offSaleEvents, error_kinds: errorKinds })
    return new Response(JSON.stringify({ ok: outcome !== 'claim_failed', caller, outcome }), { status: outcome === 'claim_failed' ? 500 : 200, headers: { 'Content-Type': 'application/json' } })
  }

  // One push per phone: two accounts on the same token get ONE message per (event, kind) (push.ts onePerToken).
  const claimedProfiles = [...new Set([...claimed.map(c => c.userId), ...claimedNotices.map(n => n.recipient)])].map(id => profiles.get(id)!)
  const signIns = await lastSignIns(sharedTokenIds(claimedProfiles),
    async (id) => (await supabase.auth.admin.getUserById(id)).data?.user?.last_sign_in_at)
  const messages = [...buildReminderMessages(claimed, profiles, eventsById, signIns, sw.live), ...buildNoticeMessages(claimedNotices, profiles, signIns)]

  const sent = await sendGroups(messages, { fetchFn: fetch, runStartMs, diag: { runStartMs, job: 'events' } })
  let pushErrors = 0
  for (const [kind, n] of Object.entries(sent.kinds)) { pushErrors += n; note(kind, n) }
  const outcome = pushOutcome(messages.length, sent.groupsAccepted, sent.groupsFailed)
  await finishRun(supabase, runId, {
    outcome, claimed: claimed.length + claimedNotices.length, off_sale_events: planned.offSaleEvents,
    push_attempted: messages.length, push_ok: sent.ok, push_errors: pushErrors, error_kinds: errorKinds,
  })
  return new Response(JSON.stringify({ ok: outcome !== 'push_failed', caller, outcome }), { status: outcome === 'push_failed' ? 502 : 200, headers: { 'Content-Type': 'application/json' } })
})
