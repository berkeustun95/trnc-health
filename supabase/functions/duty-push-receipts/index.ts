// CALLER: only the cron's service key (Vault novest_sync_key). 'role' is sound only while verify_jwt stays true (deploy-config.json).
// Reads the Expo receipts for the duty push's tickets (duty_push_runs.ticket_ids, 15 min or more after the run) and stores
// ok / error / missing counts and sanitized error kinds on the run row. The response carries no counts or ids
// (scripts/check-push-fn-auth.mjs pins that); logs are fixed codes only: never a ticket id, token, Expo message or user id.
import { serve } from 'https://deno.land/std@0.177.0/http/server.ts'
import { serviceCaller } from '../_shared/caller-auth.mjs'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { recordDataJobRun } from '../_shared/data-jobs.mjs'
import { checkRow } from './receipts.ts'

const JOB = 'duty-push-receipts'
const ROW_LIMIT = 10
const DEADLINE_MS = 50_000

serve(async (req) => {
  const caller = await serviceCaller(req.headers.get('Authorization'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'))
  if (!caller) {
    console.error('duty-push-receipts: caller refused')
    return new Response(JSON.stringify({ ok: false, error: 'unauthorized' }), { status: 401, headers: { 'Content-Type': 'application/json' } })
  }
  const started = Date.now()
  const url = Deno.env.get('SUPABASE_URL')!
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  const supabase = createClient(url, key)
  const cfg = { url, key, log: (s: string) => console.log(s) }

  const cutoff = new Date(Date.now() - 15 * 60_000).toISOString()
  const { data: rows, error } = await supabase
    .from('duty_push_runs')
    .select('id, ticket_ids')
    .not('ticket_ids', 'is', null)
    .is('receipts_checked_at', null)
    .lte('finished_at', cutoff)
    .order('finished_at', { ascending: true })
    .limit(ROW_LIMIT)
  if (error) {
    console.error('duty-push-receipts: read failed')
    await recordDataJobRun(cfg, JOB, 'failed', 'read_failed', started)
    return new Response(JSON.stringify({ ok: false, caller, error: 'read failed' }), { status: 500, headers: { 'Content-Type': 'application/json' } })
  }

  let failed = false
  const deadline = started + DEADLINE_MS
  for (const row of rows ?? []) {
    const ids: string[] = Array.isArray(row.ticket_ids) ? row.ticket_ids : []
    const t = ids.length > 0 ? await checkRow(ids, fetch, deadline) : null
    if (!t) { failed = true; console.error('duty-push-receipts: receipts read failed'); continue }
    const { error: upErr } = await supabase.from('duty_push_runs').update({
      receipt_tickets: t.tickets, receipt_ok: t.ok, receipt_errors: t.errors, receipt_missing: t.missing,
      receipt_kinds: t.kinds, receipts_checked_at: new Date().toISOString(), ticket_ids: null,
    }).eq('id', row.id).is('receipts_checked_at', null)
    if (upErr) { failed = true; console.error('duty-push-receipts: write failed') }
  }

  await recordDataJobRun(cfg, JOB, failed ? 'failed' : 'ok', failed ? 'receipts_incomplete' : null, started)
  return new Response(JSON.stringify({ ok: !failed, caller }), { status: 200, headers: { 'Content-Type': 'application/json' } })
})
