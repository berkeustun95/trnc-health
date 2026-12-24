// ─── sync-novest — the metadata half of the Novest import, on cron ───────────
//
// Deploy:  supabase functions deploy sync-novest
// Cron:    see schedule.sql in this directory
//
// CALLER: only the service key may call this (the cron sends it from Vault). The gateway's verify_jwt=true
// proves a token is signed by the project, not whose it is, so the handler checks it again (../_shared/caller-auth.mjs):
// byte-identical to the runtime key ('exact') or a JWT with role=service_role ('role'). The 'role' branch is sound
// ONLY while verify_jwt stays true (deploy-config.json). The response reports which branch matched.
//
// WHAT THIS DOES AND DELIBERATELY DOES NOT DO
//
// Metadata only: price, status, title, description, delisting. NOT images.
//
// Images cannot run here and that is not a limitation to work around. The mandated
// pipeline is `sharp` (MAX_WIDTH 1200, mozjpeg q80), a NATIVE NODE MODULE, and this is
// Deno. The alternative — reusing WordPress's pre-rendered `houzez-gallery` variant
// without re-encoding — was measured and rejected: it is 1170x785 against full's
// 2560x1440, aspect 1.49 vs 1.78, so it is a CROP and would silently crop every image in
// the module. Images stay a local pass (scripts/mirror-novest-images.mjs).
//
// The split is also the right one on its merits: metadata is what goes STALE and what a
// property app must not get wrong. Images are append-mostly, and a new listing renders
// the existing placeholder until the image pass runs — a path Slice 3 already handles.
//
// THE MAPPING RULES ARE NOT DUPLICATED HERE. Everything that decides what a listing
// becomes lives in ../_shared/novest-feed.mjs and is imported by this function AND by
// the local Node tooling. Two copies of the type priority list would drift, and both
// would keep working while only one stayed right.
//
// THE FEED IS ONE REQUEST per 100 listings, terms embedded (./read-feed.mjs), retried politely when refused.
// Incomplete = the whole run fails before any write. A run still going after 50 s answers 202 and carries on;
// its result is then only in data_job_runs.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { readAllResult } from '../_shared/read-all-rows.mjs'
import { serviceCaller } from '../_shared/caller-auth.mjs'
import { dataJobGate, recordDataJobRun } from '../_shared/data-jobs.mjs'
import { SOURCE, AGENCY_ID } from '../_shared/novest-feed.mjs'
import { readFeed } from './read-feed.mjs'
import { mapListings } from './map.mjs'

declare const EdgeRuntime: { waitUntil: (p: Promise<unknown>) => void } | undefined

const DELIST_FLOOR = 0.7
// The worker's 150 s wall clock runs from boot: 120 s for the feed leaves 30 s for the database.
const BOOTED = Date.now()
const FEED_BUDGET_MS = 120_000
const ANSWER_BY_MS = 50_000   // pg_net stops waiting at 60 s (20261106)

function assertHomogeneous(label: string, rows: Record<string, unknown>[]) {
  if (rows.length < 2) return
  const shape = Object.keys(rows[0]).sort().join(',')
  const odd = rows.findIndex(r => Object.keys(r).sort().join(',') !== shape)
  if (odd !== -1) {
    throw new Error(`ragged "${label}" payload — row ${odd} differs from row 0. ` +
      `PostgREST would NULL every column the shorter rows omit.`)
  }
}

// Per worker: the feed limiter counts across runs, and two runs never overlap.
const feedStarts: number[] = []
let running = false

const JOB = 'sync-novest'
const jobCfg = () => ({ url: Deno.env.get('SUPABASE_URL'), key: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'), log: (c: string) => console.error('sync-novest:', c) })

// Fixed vocabulary only: never the exception text (it can carry ids, URLs or counts).
function errorClass(msg: string): string {
  if (/^Novest agency row/.test(msg)) return 'preflight_failed'
  if (/^feed returned ZERO/.test(msg)) return 'empty_feed'
  if (/^ABORT:/.test(msg)) return 'delist_floor'
  if (/^ragged /.test(msg)) return 'ragged_payload'
  if (/^read failed/.test(msg)) return 'read_failed'
  if (/^(insert|update) upsert|^relist|^delist|^last_seen_at stamp/.test(msg)) return 'write_failed'
  return 'unknown'
}

Deno.serve(async (req) => {
  const caller = await serviceCaller(req.headers.get('Authorization'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'))
  if (!caller) {
    console.error('sync-novest: caller refused')
    return new Response(JSON.stringify({ ok: false, error: 'unauthorized' }),
      { status: 401, headers: { 'Content-Type': 'application/json' } })
  }
  const started = Date.now()
  // The scheduled path asks the pause switch; a hand run says {"manual": true} and is never gated (still recorded).
  let manual = false
  try { manual = (await req.json())?.manual === true } catch { /* cron sends {} */ }
  if (!manual && (await dataJobGate(jobCfg(), JOB)) === 'paused') {
    return new Response(JSON.stringify({ skipped: 'paused' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
  if (running) {
    return new Response(JSON.stringify({ ok: false, caller, error: 'already running' }),
      { status: 409, headers: { 'Content-Type': 'application/json' } })
  }
  running = true
  const work = run(caller, started).finally(() => { running = false })
  if (typeof EdgeRuntime !== 'undefined' && typeof EdgeRuntime.waitUntil === 'function') EdgeRuntime.waitUntil(work)
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<Response>(resolve => {
    timer = setTimeout(() => resolve(new Response(JSON.stringify({ ok: null, caller, running: true, see: 'data_job_runs' }),
      { status: 202, headers: { 'Content-Type': 'application/json' } })), ANSWER_BY_MS)
  })
  try { return await Promise.race([work, late]) } finally { clearTimeout(timer) }
})

// Never rejects: it may outlive the response.
async function run(caller: string, started: number): Promise<Response> {
  const log: string[] = []
  const say = (s: string) => { log.push(s); console.log(s) }

  try {
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
      { auth: { persistSession: false, autoRefreshToken: false } },
    )

    // ── Pre-flight ──────────────────────────────────────────────────────────
    const { data: agency } = await supabase
      .from('estate_agencies').select('id,status').eq('id', AGENCY_ID).maybeSingle()
    if (!agency || agency.status !== 'active') {
      throw new Error('Novest agency row missing or not active — apply 20260916 first')
    }

    // ── Fetch ───────────────────────────────────────────────────────────────
    const { feed, ...terms } = await readFeed({ deadline: BOOTED + FEED_BUDGET_MS, log: say, starts: feedStarts })
    say(`feed: ${feed.length} listing(s)`)

    // An empty feed would delist everything. Refuse before any write.
    if (!feed.length) throw new Error('feed returned ZERO listings — refusing to run')

    // ── Map ─────────────────────────────────────────────────────────────────
    const { rows, skipped, flagged, unknown, unplaced, goneFlags } = await mapListings(feed, terms, say)

    // ── Diff ────────────────────────────────────────────────────────────────
    const { data: existing, error: readErr } = await readAllResult((a: number, b: number) => supabase
      .from('properties').select('external_id,status,content_hash,intent,property_type,district,area,amenities,furnished,gated_community', { count: 'exact' }).eq('source', SOURCE).order('id').range(a, b))
    if (readErr) throw new Error(`read failed: ${readErr.message}`)

    type ExistingRow = {
      external_id: string; status: string; content_hash: string | null
      intent: string | null; property_type: string | null; district: string | null; area: string | null
      amenities: string[] | null; furnished: boolean | null; gated_community: boolean | null
    }
    const prev = new Map(((existing ?? []) as ExistingRow[]).map(r => [r.external_id, r] as const))
    const presentIds = rows.map(r => r.external_id)
    const presentSet = new Set(presentIds)

    const inserts = rows.filter(r => !prev.has(r.external_id))
    // A term we do not know must never delist, blank or mis-map a stored listing. A held one keeps its
    // stored row (no update, relist or delist).
    const mapped = new Map(rows.map(r => [r.external_id, r] as const))
    const held = new Set<string>()
    for (const id of unknown) {
      const old = prev.get(id), r = mapped.get(id)
      if (!old || !r || (['intent', 'property_type', 'district', 'area'] as const).some(k => r[k] !== old[k])) held.add(id)
    }
    for (const r of rows) {
      const old = prev.get(r.external_id)
      if (!old) continue
      // Cities with no ADA area are normal: hold only if one would change a stored area.
      // Karpaz villages arrive under the İskele state; only the city term moves them to karpaz.
      const sameDistrict = r.district === old.district || (old.district === 'karpaz' && r.district === 'iskele')
      if (old.area && unplaced.has(r.external_id) && r.area !== old.area && sameDistrict) held.add(r.external_id)
      // A flag slug gone from the whole feed, beside an amenity name we had not stored: renamed, not removed.
      if (goneFlags.some(c => old[c as 'furnished' | 'gated_community'] === true && r[c] === null) &&
          r.amenities?.some((a: string) => !old.amenities?.includes(a))) held.add(r.external_id)
    }
    const known = rows.filter(r => prev.has(r.external_id) && !held.has(r.external_id))
    const updates = known.filter(r => prev.get(r.external_id)!.content_hash !== r.content_hash)
    const unchanged = known.length - updates.length

    // Sync owns active <-> delisted and nothing else. rejected/archived are admin acts.
    const relist = (existing ?? []).filter(r => r.status === 'delisted' && presentSet.has(r.external_id) && !held.has(r.external_id))
    const delist = (existing ?? []).filter(r => r.status === 'active' && !presentSet.has(r.external_id) && !held.has(r.external_id))

    // ── Mass-delist guard ───────────────────────────────────────────────────
    const activeBefore = (existing ?? []).filter(r => r.status === 'active').length
    if (activeBefore > 0 && presentIds.length < activeBefore * DELIST_FLOOR) {
      throw new Error(`ABORT: ${presentIds.length} usable listing(s) against ${activeBefore} active — ` +
        `below the ${Math.round(DELIST_FLOOR * 100)}% floor. Looks like a bad fetch. Nothing written.`)
    }

    say(`insert ${inserts.length} · update ${updates.length} · unchanged ${unchanged} · ` +
        `relist ${relist.length} · delist ${delist.length} · skipped ${skipped.length}`)

    // ── Write ───────────────────────────────────────────────────────────────
    const now = new Date().toISOString()
    const insertPayload = inserts.map(r => ({
      ...r, source: SOURCE, agency_id: AGENCY_ID, status: 'active',
      location_precision: 'area',   // properties_feed_precision_check demands it
      last_seen_at: now,
    }))
    // ⚠ source / agency_id / location_precision ARE IN THE UPDATE PAYLOAD, AND MUST BE.
    //
    // They are immutable for a feed row, so including them looks redundant. It is not.
    // PostgREST's upsert is INSERT ... ON CONFLICT DO UPDATE, and Postgres validates CHECK
    // constraints against the PROPOSED INSERT ROW before it ever detects the conflict. A
    // payload without them proposes a row with source NULL and agent_id NULL, which fails
    // properties_source_agent_xor_check (both NULL satisfies neither branch), and without
    // location_precision it inherits the 'exact' DEFAULT and fails
    // properties_feed_precision_check. The existing row is never reached.
    //
    // FOUND THE HARD WAY, AND LATE: run 1 was 88 inserts and run 2 was 88 content_hash
    // matches, so the update path had not executed once. It failed on the first real content
    // change — and the cron function carries the same shape, so it would have failed there
    // on the first price edit Novest made. Third instance this slice of a branch that was
    // written, shipped and never run.
    const updatePayload = updates.map(r => ({
      ...r, source: SOURCE, agency_id: AGENCY_ID, location_precision: 'area',
    }))

    assertHomogeneous('insert', insertPayload)
    assertHomogeneous('update', updatePayload)

    for (const [label, payload] of [['insert', insertPayload], ['update', updatePayload]] as const) {
      if (!payload.length) continue
      const { error } = await supabase.from('properties').upsert(payload, { onConflict: 'external_id' })
      if (error) throw new Error(`${label} upsert: ${error.message}`)
    }

    if (relist.length) {
      const { error } = await supabase.from('properties').update({ status: 'active' })
        .eq('source', SOURCE).eq('status', 'delisted').in('external_id', relist.map(r => r.external_id))
      if (error) throw new Error(`relist: ${error.message}`)
    }
    if (delist.length) {
      const { error } = await supabase.from('properties').update({ status: 'delisted' })
        .eq('source', SOURCE).eq('status', 'active').in('external_id', delist.map(r => r.external_id))
      if (error) throw new Error(`delist: ${error.message}`)
    }

    // LAST, and on every row present in the feed. This is the ONLY health signal the
    // module has — the AdminScreen staleness banner reads max(last_seen_at), so a run
    // that changed nothing must still prove it ran. Reaching this line IS the heartbeat.
    const { error: stampErr } = await supabase.from('properties')
      .update({ last_seen_at: now }).eq('source', SOURCE).in('external_id', presentIds)
    if (stampErr) throw new Error(`last_seen_at stamp: ${stampErr.message}`)

    say(`ok in ${Date.now() - started}ms`)
    await recordDataJobRun(jobCfg(), JOB, held.size ? 'warning' : 'ok', held.size ? 'novest_unknown_term' : null, started)
    return new Response(JSON.stringify({
      ok: true, caller, feed: feed.length, imported: rows.length,
      inserts: inserts.length, updates: updates.length, unchanged,
      relist: relist.length, delist: delist.length, held: [...held], skipped, flagged, log,
    }), { headers: { 'Content-Type': 'application/json' } })

  } catch (e) {
    // 500 so the failure is visible in the Edge Function logs and to pg_cron. It is NOT
    // the primary alarm though — a cron that never fires produces no failed invocation
    // to look at. The staleness banner is what catches that, and it catches this too.
    const { message = String(e), errorClass: thrownClass } = (e ?? {}) as Error & { errorClass?: string }
    console.error('sync-novest FAILED:', message)
    await recordDataJobRun(jobCfg(), JOB, 'failed', thrownClass ?? errorClass(message), started)
    return new Response(JSON.stringify({ ok: false, caller, error: message, log }),
      { status: 500, headers: { 'Content-Type': 'application/json' } })
  }
}
