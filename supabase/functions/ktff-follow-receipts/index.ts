// CALLER: only the cron's service key (Vault novest_sync_key). 'role' is sound only while verify_jwt stays true (deploy-config.json).
// Reads the Expo receipts for the Canlı Skor follow push's tickets (ktff_follow_runs.ticket_ids, 15 min or more after the run) and stores
// ok / error / missing counts and sanitized error kinds on the run row (20261289). Mirrors duty-push-receipts and reuses its checkRow.
// It never reads or writes ktff_follow_sends (the one-push-per-match ledger) and never calls the Expo send URL. The response carries no counts
// or ids (scripts/check-push-fn-auth.mjs pins that); logs are fixed codes only: never a ticket id, token, Expo message or user id.
import { serve } from 'https://deno.land/std@0.177.0/http/server.ts'
import { serviceCaller } from '../_shared/caller-auth.mjs'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { recordDataJobRun } from '../_shared/data-jobs.mjs'
import { checkRow } from '../duty-push-receipts/receipts.ts'
import { gradeRun } from './grade.ts'

const JOB = 'ktff-follow-receipts'
const DEADLINE_MS = 50_000

serve(async (req) => {
  const caller = await serviceCaller(req.headers.get('Authorization'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'))
  if (!caller) {
    console.error('ktff-follow-receipts: caller refused')
    return new Response(JSON.stringify({ ok: false, error: 'unauthorized' }), { status: 401, headers: { 'Content-Type': 'application/json' } })
  }
  const started = Date.now()
  const url = Deno.env.get('SUPABASE_URL')!
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  const supabase = createClient(url, key)
  const cfg = { url, key, log: (s: string) => console.log(s) }

  const cutoff = new Date(Date.now() - 15 * 60_000).toISOString()
  const { data: rows, error } = await supabase
    .from('ktff_follow_runs')
    .select('id, ticket_ids')
    .not('ticket_ids', 'is', null)
    .is('receipts_checked_at', null)
    .lte('finished_at', cutoff)
    .order('finished_at', { ascending: true })
    .limit(10)
  if (error) {
    console.error('ktff-follow-receipts: read failed')
    const g = gradeRun({ readFailed: true, incomplete: false, errors: 0, missing: 0 })
    await recordDataJobRun(cfg, JOB, g.outcome, g.errorClass, started)
    return new Response(JSON.stringify({ ok: false, caller, error: 'read failed' }), { status: 500, headers: { 'Content-Type': 'application/json' } })
  }

  let incomplete = false
  let errors = 0
  let missing = 0
  const deadline = started + DEADLINE_MS
  for (const row of rows ?? []) {
    const ids: string[] = Array.isArray(row.ticket_ids) ? row.ticket_ids : []
    const t = ids.length > 0 ? await checkRow(ids, fetch, deadline) : null
    if (!t) { incomplete = true; console.error('ktff-follow-receipts: receipts read failed'); continue }
    const { error: upErr } = await supabase.from('ktff_follow_runs').update({
      receipt_tickets: t.tickets, receipt_ok: t.ok, receipt_errors: t.errors, receipt_missing: t.missing,
      receipt_kinds: t.kinds, receipts_checked_at: new Date().toISOString(), ticket_ids: null,
    }).eq('id', row.id).is('receipts_checked_at', null)
    if (upErr) { incomplete = true; console.error('ktff-follow-receipts: write failed'); continue }
    errors += t.errors
    missing += t.missing
  }

  const g = gradeRun({ readFailed: false, incomplete, errors, missing })
  await recordDataJobRun(cfg, JOB, g.outcome, g.errorClass, started)
  const failed = g.outcome === 'failed'
  return new Response(JSON.stringify({ ok: !failed, caller }), { status: 200, headers: { 'Content-Type': 'application/json' } })
})
