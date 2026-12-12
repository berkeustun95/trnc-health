// deno test supabase/functions/_shared/data-jobs_test.ts
import { dataJobGate, recordDataJobDetail, recordDataJobRun } from './data-jobs.mjs'

const assert = (ok: boolean, msg: string) => { if (!ok) throw new Error(msg) }
type Call = { url: string; body: any; auth: string | null }

function rig(reply: (n: number) => Response | Promise<Response>) {
  const calls: Call[] = []
  const logs: string[] = []
  const fetchImpl = async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)), auth: (init.headers as Record<string, string>).Authorization })
    return reply(calls.length)
  }
  return { calls, logs, cfg: { url: 'https://x.supabase.co/', key: 'KEY', fetchImpl, log: (c: string) => logs.push(c) } }
}
const jsonRes = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status })

Deno.test('gate: paused only on an explicit "paused"', async () => {
  const r = rig(() => jsonRes('paused'))
  assert(await dataJobGate(r.cfg, 'sync-novest') === 'paused', 'paused answer must pause')
  assert(r.calls[0].url === 'https://x.supabase.co/rest/v1/rpc/data_job_gate', 'rpc url')
  assert(r.calls[0].body.p_source === 'edge' && r.calls[0].body.p_run_ref === null && r.calls[0].body.p_job === 'sync-novest', 'args')
  assert(r.calls[0].auth === 'Bearer KEY', 'service key as bearer')
})

Deno.test('gate: "run" runs (positive control for the fail-open cases)', async () => {
  assert(await dataJobGate(rig(() => jsonRes('run')).cfg, 'sync-novest') === 'run', 'run')
})

Deno.test('gate fails open: 404 (RPC not applied yet), 500, garbage, odd bodies, throw, timeout, no config', async () => {
  for (const mk of [
    () => jsonRes({ code: 'PGRST202' }, 404),
    () => jsonRes({ message: 'UNKNOWN_JOB' }, 400),
    () => jsonRes('x', 500),
    () => new Response('not json', { status: 200 }),
    () => jsonRes({ paused: true }),
    () => jsonRes(null),
    () => jsonRes('PAUSED'),
  ]) assert(await dataJobGate(rig(mk).cfg, 'sync-novest') === 'run', 'must run')
  const t = rig(() => { throw new Error('net') })
  assert(await dataJobGate(t.cfg, 'sync-novest') === 'run', 'throw must run')
  const slow = rig(() => new Promise<Response>(() => {}))
  const t0 = Date.now()
  assert(await dataJobGate({ ...slow.cfg, timeoutMs: 30, fetchImpl: (_u: string, i: RequestInit) =>
    new Promise<Response>((_, rej) => (i.signal as AbortSignal).addEventListener('abort', () => rej(new Error('abort')))) }, 'sync-novest') === 'run', 'timeout must run')
  assert(Date.now() - t0 < 2000, 'timeout is short')
  assert(await dataJobGate({ url: undefined, key: undefined }, 'sync-novest') === 'run', 'unconfigured must run')
})

Deno.test('gate never logs a body, URL or key', async () => {
  const r = rig(() => jsonRes({ message: 'secret-detail KEY' }, 400))
  await dataJobGate(r.cfg, 'sync-novest')
  assert(r.logs.length === 1 && r.logs[0] === 'data_jobs_data_job_gate_status_400', `log was ${r.logs}`)
})

Deno.test('record: ok sends no error class; failed keeps a clean class; a bad class becomes unknown', async () => {
  const r = rig(() => jsonRes(1))
  await recordDataJobRun(r.cfg, 'sync-novest', 'ok', 'ignored', 1_700_000_000_000)
  await recordDataJobRun(r.cfg, 'sync-novest', 'failed', 'write_failed', 1_700_000_000_000)
  await recordDataJobRun(r.cfg, 'sync-novest', 'failed', 'upsert: 12 rows https://x', 1_700_000_000_000)
  await recordDataJobRun(r.cfg, 'sync-novest', 'failed', null, NaN)
  const [a, b, c, d] = r.calls.map(c => c.body)
  assert(a.p_outcome === 'ok' && a.p_error_class === null && a.p_started_at === '2023-11-14T22:13:20.000Z', 'ok row')
  assert(b.p_outcome === 'failed' && b.p_error_class === 'write_failed', 'failed row')
  assert(c.p_error_class === 'unknown', 'free text must not pass')
  assert(d.p_error_class === 'unknown' && d.p_started_at === null && d.p_source === 'edge' && d.p_run_ref === null, 'null class, bad start')
})

Deno.test('record never throws: 404, 500, throw, no config', async () => {
  await recordDataJobRun(rig(() => jsonRes({}, 404)).cfg, 'sync-novest', 'ok', null, Date.now())
  await recordDataJobRun(rig(() => jsonRes({}, 500)).cfg, 'sync-novest', 'ok', null, Date.now())
  await recordDataJobRun(rig(() => { throw new Error('x') }).cfg, 'sync-novest', 'ok', null, Date.now())
  await recordDataJobRun({}, 'sync-novest', 'ok', null, Date.now())
})

Deno.test('record returns the run id, null on every failure; the detail call carries it and is fail-open', async () => {
  const ok = rig(() => jsonRes(41))
  assert(await recordDataJobRun(ok.cfg, 'live-scores-ktff', 'ok', null, Date.now()) === 41, 'run id returned')
  for (const mk of [() => jsonRes(null), () => jsonRes('x'), () => jsonRes({ id: 1 }), () => jsonRes(0), () => jsonRes(1.5), () => jsonRes('e', 500), () => new Response('nope', { status: 200 }), () => { throw new Error('net') }]) {
    assert(await recordDataJobRun(rig(mk).cfg, 'live-scores-ktff', 'ok', null, Date.now()) === null, 'any other answer is null')
  }
  const d = rig(() => jsonRes(true))
  assert(await recordDataJobDetail(d.cfg, 41, { unresolved_sides: 3 }) === true, 'detail set')
  assert(d.calls[0].url === 'https://x.supabase.co/rest/v1/rpc/data_job_run_set_detail' && d.calls[0].body.p_run_id === 41 && d.calls[0].body.p_detail.unresolved_sides === 3, 'detail call shape')
  const none = rig(() => jsonRes(true))
  for (const bad of [null, 0, -1, 1.5, '41', undefined]) assert(await recordDataJobDetail(none.cfg, bad as never, { unresolved_sides: 1 }) === false, 'no run id: no call')
  for (const bad of [null, 'x', [1]]) assert(await recordDataJobDetail(none.cfg, 41, bad as never) === false, 'non-object: no call')
  assert(none.calls.length === 0, 'nothing was sent')
  for (const mk of [() => jsonRes({ code: 'PGRST202' }, 404), () => jsonRes('x', 500), () => { throw new Error('net') }, () => jsonRes(false)]) {
    assert(await recordDataJobDetail(rig(mk).cfg, 41, { unresolved_sides: 1 }) === false, 'failed detail is false, never throws')
  }
})

Deno.test('record: outcome warning is sent as warning with its class (20261283); anything else unknown still becomes ok', async () => {
  const r = rig(() => jsonRes(7))
  await recordDataJobRun(r.cfg, 'ktff-follow-push', 'warning', 'no_token', 1_700_000_000_000)
  await recordDataJobRun(r.cfg, 'ktff-follow-push', 'warning', 'bad class!', 1_700_000_000_000)
  await recordDataJobRun(r.cfg, 'ktff-follow-push', 'failed', 'push_failed', 1_700_000_000_000)
  await recordDataJobRun(r.cfg, 'ktff-follow-push', 'nonsense', 'x', 1_700_000_000_000)
  assert(r.calls[0].body.p_outcome === 'warning' && r.calls[0].body.p_error_class === 'no_token', 'warning keeps its class')
  assert(r.calls[1].body.p_outcome === 'warning' && r.calls[1].body.p_error_class === 'unknown', 'a bad class becomes unknown')
  assert(r.calls[2].body.p_outcome === 'failed' && r.calls[2].body.p_error_class === 'push_failed', 'failed is unchanged')
  assert(r.calls[3].body.p_outcome === 'ok' && r.calls[3].body.p_error_class === null, 'an unknown outcome is still ok, no class')
})
