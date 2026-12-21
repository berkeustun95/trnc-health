// send-weekend-digest — the Friday "Bu hafta sonu" push (Explore stage 4, 20261175).
//
// POST { "testers_only": true } sends ONLY to order_testers (20261133: Berke's two accounts, by uid
// fingerprint) — the device test before the weekly job exists. Without it, every profile with
// weekend_digest = true. The weekly call comes from pg_cron (20261177), Friday 17:00 TRNC.
//
// Content: this weekend's listed events (first two named, the rest counted) + one EEMD site a week.
// Nothing listed this weekend → nothing is sent ('no_events'): a digest that says "nothing on" is spam.
// Test events and hidden events are never listed (one digest for everyone). NIGHTLIFE (slice 4, rules.ts): while event_admin_settings.nightlife_gate
// applies to a person (on, or testers + event_testers), a known minor, an account with no date of birth and no age confirmation, and a guest get the
// digest over the non-nightlife events only (none left = no row, no push). Gate off (the default): everyone gets the full list, no guest lookups.
// Writes the in-app Bildirimler row (type 'weekend') and the push (data.screen 'weekend' → Keşfet,
// events mode, Bu hafta sonu). Run log: weekend_digest_runs, counts only.
// CALLER: only the cron's service key (Vault novest_sync_key). 'role' is sound only while verify_jwt stays true (deploy-config.json).
// The gate comes before the body is read and before the weekend_digest_runs insert: a refused call must leave no run row.
import { serve } from 'https://deno.land/std@0.177.0/http/server.ts'
import { serviceCaller } from '../_shared/caller-auth.mjs'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { readAllById } from '../send-duty-notification/page.ts'
import { lastSignIns, pushOutcome, sendGroups, sharedTokenIds } from '../send-duty-notification/push.ts'
import { famagustaToday, toGate, type Gate } from '../_shared/nightlife-rules.ts'
import { digestMessage, weekendWindow, weekPick, type DigestPlace } from './digest.ts'
import { digestEvents, planDigest, pushPlan, type Candidate, type RuleEvent } from './rules.ts'

const MAX_ERROR_KINDS = 20

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('')
}

async function finishRun(supabase: any, id: number | null, fields: Record<string, unknown>) {
  if (id == null) return
  try {
    const { error } = await supabase.from('weekend_digest_runs').update({ ...fields, finished_at: new Date().toISOString() }).eq('id', id)
    if (error) console.error('weekend_digest_runs finish failed', error.message)
  } catch (e) { console.error('weekend_digest_runs finish threw', String(e)) }
}

serve(async (req) => {
  const caller = await serviceCaller(req.headers.get('Authorization'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'))
  if (!caller) {
    console.error('send-weekend-digest: caller refused')
    return new Response(JSON.stringify({ ok: false, error: 'unauthorized' }), { status: 401, headers: { 'Content-Type': 'application/json' } })
  }
  const runStartMs = Date.now()
  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  let testersOnly = false
  try { testersOnly = (await req.json())?.testers_only === true } catch { /* empty body = the weekly run */ }

  let runId: number | null = null
  try {
    const { data } = await supabase.from('weekend_digest_runs').insert({ mode: testersOnly ? 'testers' : 'all' }).select('id').maybeSingle()
    runId = data?.id ?? null
  } catch (e) { console.error('weekend_digest_runs start threw', String(e)) }

  const now = new Date()
  const w = weekendWindow(now)
  const { data: evRows, error: evErr } = await supabase.from('events')
    .select('title, start_date, end_date, is_test, hidden_at, is_nightlife')
    .eq('status', 'approved')
    .lt('start_date', w.to.toISOString())
    .or(`end_date.gte.${w.from.toISOString()},and(end_date.is.null,start_date.gte.${new Date(w.from.getTime() - 18 * 3600_000).toISOString()})`)
    .order('start_date', { ascending: true })
    .limit(500)   // one weekend: tens of rows
  if (evErr) {
    await finishRun(supabase, runId, { outcome: 'events_query_failed' })
    return new Response(JSON.stringify({ ok: false, caller, error: 'events read failed' }), { status: 500, headers: { 'Content-Type': 'application/json' } })
  }
  const events = digestEvents((evRows ?? []) as RuleEvent[], w)
  if (!events.length) {
    await finishRun(supabase, runId, { outcome: 'no_events' })
    return new Response(JSON.stringify({ ok: true, caller, message: 'no events this weekend', from: w.from, to: w.to }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }

  const { data: placeRows } = await supabase.from('places')
    .select('id, name, name_i18n, official_visit').eq('status', 'active').not('official_visit', 'is', null).order('id').limit(500)   // ~33 EEMD sites
  const place = weekPick(((placeRows ?? []) as (DigestPlace & { official_visit: { status?: string } })[])
    .filter(p => p.official_visit?.status !== 'closed'), now)

  let gate: Gate = 'off'
  const testerIds = new Set<string>()
  {
    const { data: st, error: stErr } = await supabase.from('event_admin_settings').select('nightlife_gate').eq('id', true).maybeSingle()
    let bad: string | null = stErr ? stErr.message : null
    if (!bad) {
      gate = toGate(st?.nightlife_gate)
      if (gate === 'testers') {
        const { data: tr, error: trErr, count } = await supabase.from('event_testers').select('user_id', { count: 'exact' }).order('user_id').limit(1000)
        if (trErr) bad = trErr.message
        else if (count != null && count > (tr ?? []).length) bad = 'event_testers read short'
        else for (const t of (tr ?? []) as { user_id: string }[]) testerIds.add(t.user_id)
      }
    }
    if (bad) {
      await finishRun(supabase, runId, { outcome: 'events_query_failed' })
      return new Response(JSON.stringify({ ok: false, caller, error: 'events read failed' }), { status: 500, headers: { 'Content-Type': 'application/json' } })
    }
  }

  const { rows: allProfiles, error: profilesError } = await readAllById<Candidate>(
    (after) => {
      let q = supabase.from('profiles').select('id, push_token, preferred_language, date_of_birth, nightlife_confirmed_at', { count: 'exact' })
        .eq('weekend_digest', true).order('id').limit(1000)
      if (after) q = q.gt('id', after)
      return q
    },
  )
  if (profilesError) {
    await finishRun(supabase, runId, { outcome: 'profiles_query_failed', events: events.length })
    return new Response(JSON.stringify({ ok: false, caller, error: 'profiles read failed' }), { status: 500, headers: { 'Content-Type': 'application/json' } })
  }
  let profiles = allProfiles ?? []
  if (testersOnly) {
    const { data: testers } = await supabase.from('order_testers').select('uid_sha256')
    const set = new Set((testers ?? []).map((t: { uid_sha256: string }) => t.uid_sha256))
    const keep: typeof profiles = []
    for (const p of profiles) if (set.has(await sha256Hex(p.id))) keep.push(p)
    profiles = keep
  }
  if (!profiles.length) {
    await finishRun(supabase, runId, { outcome: 'no_profiles', events: events.length })
    return new Response(JSON.stringify({ ok: true, caller, message: 'no recipients' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }

  const plannedDigest = await planDigest({
    events, people: profiles, place, gate, testers: testerIds, today: famagustaToday(now),
    isGuest: async (id) => {
      const r = await supabase.auth.admin.getUserById(id)
      if (r.error || !r.data?.user) throw new Error('lookup failed')
      return r.data.user.is_anonymous === true
    },
  })
  console.log(`send-weekend-digest counts: events=${events.length} nightlife_free_events=${plannedDigest.nightlifeFreeEvents} nightlife_free_recipients=${plannedDigest.nightlifeFreeRecipients} guest_lookups=${plannedDigest.guestLookups}`)
  const recipients = profiles.filter(p => plannedDigest.messages.get(p.id))
  const msgOf = (id: string) => plannedDigest.messages.get(id)!

  let notified = 0, notifBatchesFailed = 0
  const notifRows = recipients.map(p => ({ user_id: p.id, type: 'weekend', ...msgOf(p.id) }))
  for (let i = 0; i < notifRows.length; i += 500) {
    const { error } = await supabase.from('notifications').insert(notifRows.slice(i, i + 500))
    if (error) { notifBatchesFailed++; console.error('notifications insert failed', error.message) }
    else notified += Math.min(500, notifRows.length - i)
  }

  // ONE push per token (push.ts onePerToken); the in-app rows above still go to every account.
  const signIns = await lastSignIns(sharedTokenIds(profiles),
    async (id) => (await supabase.auth.admin.getUserById(id)).data?.user?.last_sign_in_at)
  const calm = events.filter(e => !e.is_nightlife)
  const messages = pushPlan(profiles, plannedDigest.free, signIns, (id) => plannedDigest.messages.get(id) ?? null,
    (lang) => (calm.length ? digestMessage(lang, calm, place) : null)).map(m => ({
    ...m, data: { screen: 'weekend' }, sound: 'default', channelId: 'default',
  }))
  let pushErrors = 0
  const errorKinds: Record<string, number> = Object.create(null)
  const sent = await sendGroups(messages, { fetchFn: fetch, runStartMs, diag: { runStartMs, job: 'weekend' } })
  const pushOk = sent.ok, batchesAccepted = sent.groupsAccepted, batchesFailed = sent.groupsFailed
  for (const [kind, n] of Object.entries(sent.kinds)) {
    pushErrors += n
    const key = kind in errorKinds || Object.keys(errorKinds).length < MAX_ERROR_KINDS ? kind : 'other'
    errorKinds[key] = (errorKinds[key] ?? 0) + n
  }

  const outcome = pushOutcome(messages.length, batchesAccepted, batchesFailed)
  await finishRun(supabase, runId, {
    outcome, events: events.length, notified, notif_batches_failed: notifBatchesFailed,
    push_attempted: messages.length, push_ok: pushOk, push_errors: pushErrors, error_kinds: errorKinds,
  })
  return new Response(JSON.stringify({ ok: outcome !== 'push_failed', caller, mode: testersOnly ? 'testers' : 'all', events: events.length }),
    { status: outcome === 'push_failed' ? 502 : 200, headers: { 'Content-Type': 'application/json' } })
})
