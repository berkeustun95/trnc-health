// deno test --allow-read supabase/functions/ktff-follow-push/ticket-ids_test.ts   (by hand; --allow-read is for the index.ts wiring checks)
// 20261289: the run row keeps the ok ticket ids for ktff-follow-receipts, in a SEPARATE update after the finish update.
import { MAX_TICKET_IDS as SENDER_MAX, sendGroups } from '../send-duty-notification/push.ts'
import { MAX_TICKET_IDS, storeTicketIds, type UpdateResult } from './ticket-ids.ts'

const eq = (a: unknown, b: unknown, m: string) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m}: got ${JSON.stringify(a)} want ${JSON.stringify(b)}`) }
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

function recorder(result: UpdateResult | 'throw' = { error: null }) {
  const calls: unknown[] = []
  const logs: string[] = []
  const update = (patch: Record<string, unknown>) => {
    calls.push(patch)
    if (result === 'throw') return Promise.reject(new Error(`boom ExponentPushToken[secret] ${uuid(1)}`))
    return Promise.resolve(result)
  }
  return { update, calls, logs, log: (c: string) => { logs.push(c) } }
}

Deno.test('the cap is the DB CHECK number and the sender cap', () => {
  eq([MAX_TICKET_IDS, SENDER_MAX], [10_000, 10_000], 'cap')
})

Deno.test('ids are stored in one update that carries ticket_ids and nothing else', async () => {
  const r = recorder()
  await storeTicketIds(r.update, [uuid(1), uuid(2)], r.log)
  eq(r.calls, [{ ticket_ids: [uuid(1), uuid(2)] }], 'patch')
  eq(r.logs, [], 'no log on success')
})

Deno.test('no ids: no write at all', async () => {
  const r = recorder()
  await storeTicketIds(r.update, [], r.log)
  eq(r.calls, [], 'no call')
})

Deno.test('more than 10000 ids are cut to 10000, order kept', async () => {
  const r = recorder()
  await storeTicketIds(r.update, Array.from({ length: 10_050 }, (_, i) => uuid(i)), r.log)
  const ids = (r.calls[0] as { ticket_ids: string[] }).ticket_ids
  eq([ids.length, ids[0], ids[9_999]], [10_000, uuid(0), uuid(9_999)], 'capped')
})

Deno.test('a write that returns an error logs one fixed code, never the error text, and does not throw', async () => {
  const r = recorder({ error: { code: '42703', message: 'column ticket_ids ExponentPushToken[secret]' } as never })
  await storeTicketIds(r.update, [uuid(1)], r.log)
  eq(r.logs, ['ktff_follow_ticket_ids_failed'], 'fixed code')
})

Deno.test('a write that throws logs the same fixed code and does not throw', async () => {
  const r = recorder('throw')
  await storeTicketIds(r.update, [uuid(1)], r.log)
  eq(r.logs, ['ktff_follow_ticket_ids_failed'], 'fixed code')
  eq(JSON.stringify(r.logs).includes(uuid(1)) || JSON.stringify(r.logs).includes('ExponentPushToken'), false, 'no id or token in the log')
})

Deno.test('end to end with the real sender: only ok tickets reach the run row, error tickets and bad ids do not', async () => {
  const data = [
    { status: 'ok', id: uuid(1) },
    { status: 'error', id: uuid(2), message: '"ExponentPushToken[secret]" is not registered', details: { error: 'DeviceNotRegistered' } },
    { status: 'ok', id: 'not-a-uuid' },
    { status: 'ok', id: uuid(3) },
  ]
  const fetchFn = async () => new Response(JSON.stringify({ data }), { status: 200 })
  const msgs = Array.from({ length: 4 }, (_, i) => ({ to: `ExponentPushToken[t${i}]` }))
  const sent = await sendGroups(msgs, { fetchFn, sleep: async () => {}, makeSignal: () => new AbortController().signal })
  const r = recorder()
  await storeTicketIds(r.update, sent.okTicketIds, r.log)
  eq(r.calls, [{ ticket_ids: [uuid(1), uuid(3)] }], 'only ok ids')
})

// index.ts wiring, read as text (index.ts imports remote modules, so it cannot run offline).
const INDEX = await Deno.readTextFile(new URL('./index.ts', import.meta.url))

Deno.test('index.ts: ids are written after the finish update, only with a run row, from sent.okTicketIds, and nowhere else', () => {
  const calls = [...INDEX.matchAll(/storeTicketIds\(/g)].length
  eq(calls, 1, 'exactly one call')
  const finishAt = INDEX.lastIndexOf("await finish(outcome, outcome === 'push_failed'")
  const storeAt = INDEX.indexOf('await storeTicketIds(')
  const replyAt = INDEX.indexOf("return new Response(JSON.stringify({ ok: outcome !== 'push_failed'")
  eq(finishAt > 0 && finishAt < storeAt && storeAt < replyAt, true, 'finish, then the ids, then the response')
  eq(/if \(runId != null\) \{\s*const id = runId\s*await storeTicketIds\(/.test(INDEX), true, 'guarded by runId != null')
  eq(INDEX.includes('sent.okTicketIds, (code) => console.error(code))'), true, 'ok ids only, fixed-code logger')
})

Deno.test('index.ts: the finish update does not carry ticket_ids, and the testers path writes nothing', () => {
  const fin = INDEX.slice(INDEX.indexOf('const finish = async'), INDEX.indexOf('const now = new Date()'))
  eq(fin.includes('ticket_ids'), false, 'finish patch has no ticket_ids')
  const testers = INDEX.slice(INDEX.indexOf('if (parsed.testersOnly) {'), INDEX.indexOf("if ((await dataJobGate(jobCfg, JOB)) === 'paused')"))
  eq(testers.includes('storeTicketIds') || testers.includes('ktff_follow_runs') || testers.includes('.update('), false, 'testers path writes nothing')
})
