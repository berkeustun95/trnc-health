// event-maintenance — keeps organiser photos public only while their event is live (20261330's two pg_cron jobs).
//
//   POST {}                                → dry: counts only, nothing changed
//   POST { "apply": true }                 → the 5-minute run: queued restores and hides, then the rule
//   POST { "apply": true, "sweep": true }  → the daily sweep: the same plus deleting files whose submission is gone
//   headers: Authorization: Bearer <service_role key>
//
// Paused in Data jobs = a dry run; a switch that cannot be read = nothing runs. service_role callers only. verify_jwt = true. Logs and answers carry codes and counts only.
// supabase-js is pinned: the move between buckets needs storage-js's destinationBucket (proved by supabase_js_test.ts).
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.106.2'
import { gateAnswer, run } from './run.ts'
import { recordDataJobRun } from '../_shared/data-jobs.mjs'

const JOB = 'event-maintenance'
const URL_ = Deno.env.get('SUPABASE_URL')!
const KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const admin = createClient(URL_, KEY, { auth: { persistSession: false, autoRefreshToken: false } })
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

Deno.serve(async req => {
  if (req.method !== 'POST') return json(405, { error: 'METHOD' })
  let body: unknown = null
  try { body = await req.json() } catch { /* empty body = a dry run */ }
  const started = Date.now()
  const log = (code: string) => console.error(`${JOB}:`, code)
  const cfg = { url: URL_, key: KEY, log }
  const r = await run(req.headers.get('Authorization'), KEY, body, {
    client: admin,
    gate: async () => gateAnswer(await admin.rpc('data_job_gate', { p_job: JOB, p_source: 'edge', p_run_ref: null })
      .abortSignal(AbortSignal.timeout(5000))),
    now: () => Date.now(),
    log,
    record: (outcome, cls) => recordDataJobRun(cfg, JOB, outcome, cls, started),
  })
  return json(r.status, r.body)
})
