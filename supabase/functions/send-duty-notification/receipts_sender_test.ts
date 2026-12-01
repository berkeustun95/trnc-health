// deno test supabase/functions/send-duty-notification/receipts_sender_test.ts   (by hand, like the rest of this folder)
// Step c: the sender keeps the ids of the ok tickets (and only those), caps them, and finishRun survives a missing column.
import { MAX_TICKET_IDS, sendBatch, sendGroups, TICKET_ID_RE } from './push.ts'
import { finishWithTicketFallback, UNKNOWN_COLUMN_CODES } from './finish-run.ts'

const eq = (a: unknown, b: unknown, m: string) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m}: got ${JSON.stringify(a)} want ${JSON.stringify(b)}`) }
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const reply = (data: unknown[]) => new Response(JSON.stringify({ data }), { status: 200 })
const msgs = (n: number) => Array.from({ length: n }, (_, i) => ({ to: `ExponentPushToken[t${i}]` }))

Deno.test('sendBatch keeps the ids of ok tickets only: error tickets and ok tickets with a bad id are dropped', async () => {
  const data = [
    { status: 'ok', id: uuid(1) },
    { status: 'error', id: uuid(2), message: '"ExponentPushToken[secret]" is not registered', details: { error: 'DeviceNotRegistered' } },
    { status: 'ok', id: 'not-a-uuid' },
    { status: 'ok', id: 'ExponentPushToken[leak]' },
    { status: 'ok' },
    { status: 'ok', id: 42 },
    { status: 'ok', id: uuid(3).toUpperCase() },
  ]
  const out = await sendBatch(msgs(7), { fetchFn: async () => reply(data), makeSignal: () => new AbortController().signal })
  eq([out.ok, out.errors, out.okTicketIds], [6, 1, [uuid(1), uuid(3).toUpperCase()]], 'ids')
})

Deno.test('mutant: if error tickets were stored, the sender test would see their id', async () => {
  const data = [{ status: 'error', id: uuid(9), details: { error: 'MessageRateExceeded' } }]
  const out = await sendBatch(msgs(1), { fetchFn: async () => reply(data), makeSignal: () => new AbortController().signal })
  eq(out.okTicketIds.includes(uuid(9)), false, 'error ticket id must not be kept')
})

Deno.test('a refused batch (503) and an unparseable 200 keep no ids', async () => {
  for (const res of [() => new Response('x', { status: 503 }), () => new Response('not json', { status: 200 })]) {
    const out = await sendBatch(msgs(3), { fetchFn: async () => res(), makeSignal: () => new AbortController().signal })
    eq(out.okTicketIds, [], 'no ids')
  }
})

Deno.test('a reply with more ok tickets than messages cannot grow the list past batch.length', async () => {
  const data = Array.from({ length: 30 }, (_, i) => ({ status: 'ok', id: uuid(i) }))
  const out = await sendBatch(msgs(10), { fetchFn: async () => reply(data), makeSignal: () => new AbortController().signal })
  eq(out.okTicketIds.length, 10, 'capped at the batch size')
})

Deno.test('sendGroups concatenates ids across groups in order and caps at MAX_TICKET_IDS (the DB CHECK number)', async () => {
  eq(MAX_TICKET_IDS, 10000, 'same number as duty_push_runs_ticket_ids_check')
  let n = 0
  const fetchFn = async (_u: string, init: RequestInit) => {
    const size = JSON.parse(String(init.body)).length
    return reply(Array.from({ length: size }, () => ({ status: 'ok', id: uuid(n++) })))
  }
  const small = await sendGroups(msgs(60), { fetchFn, sleep: async () => {}, makeSignal: () => new AbortController().signal })
  eq([small.ok, small.okTicketIds.length, small.okTicketIds[0], small.okTicketIds[59]], [60, 60, uuid(0), uuid(59)], 'small')
  n = 0
  const big = await sendGroups(msgs(10_100), { fetchFn, sleep: async () => {}, makeSignal: () => new AbortController().signal, deadlineMs: 1e12 })
  eq([big.ok, big.okTicketIds.length], [10_100, 10_000], 'cap')
})

Deno.test('TICKET_ID_RE accepts Expo UUIDs and nothing token-shaped', () => {
  eq([TICKET_ID_RE.test(uuid(1)), TICKET_ID_RE.test('ExponentPushToken[abc]'), TICKET_ID_RE.test(uuid(1) + '\n'), TICKET_ID_RE.test(' ' + uuid(1)), TICKET_ID_RE.test('')], [true, false, false, false, false], 'pattern')
})

const rig = (errors: Array<{ code?: string; message?: string } | null>) => {
  const seen: Array<Record<string, unknown>> = []
  const logs: unknown[][] = []
  let i = 0
  return {
    seen, logs,
    update: async (p: Record<string, unknown>) => { seen.push(p); return { error: errors[i++] ?? null } },
    log: (...a: unknown[]) => { logs.push(a) },
  }
}
const patch = { outcome: 'sent', push_ok: 3, ticket_ids: [uuid(1)] }

Deno.test('finish: success writes once, ticket_ids included, no log', async () => {
  const r = rig([null])
  await finishWithTicketFallback(r.update, patch, r.log)
  eq([r.seen.length, 'ticket_ids' in r.seen[0], r.logs], [1, true, []], 'once')
})

Deno.test('finish: 42703 and PGRST204 each retry ONCE without ticket_ids, log ticket_ids_dropped, keep the outcome and counts', async () => {
  eq([...UNKNOWN_COLUMN_CODES].sort(), ['42703', 'PGRST204'], 'codes')
  for (const code of ['42703', 'PGRST204']) {
    const r = rig([{ code, message: 'column "ticket_ids" does not exist' }, null])
    await finishWithTicketFallback(r.update, patch, r.log)
    eq([r.seen.length, 'ticket_ids' in r.seen[1], r.seen[1].outcome, r.seen[1].push_ok, r.logs], [2, false, 'sent', 3, [['ticket_ids_dropped']]], code)
  }
})

Deno.test('finish: any other error is NOT retried (a CHECK failure must not silently drop the ids) and is logged', async () => {
  const r = rig([{ code: '23514', message: 'violates check constraint' }, null])
  await finishWithTicketFallback(r.update, patch, r.log)
  eq([r.seen.length, r.logs], [1, [['duty_push_runs finish failed', 'violates check constraint']]], 'no retry')
})

Deno.test('finish: unknown column on a patch WITHOUT ticket_ids is not retried; a failing retry is logged, never a third try', async () => {
  const a = rig([{ code: '42703', message: 'x' }, null])
  await finishWithTicketFallback(a.update, { outcome: 'no_duties' }, a.log)
  eq(a.seen.length, 1, 'no ticket_ids, no retry')
  const b = rig([{ code: 'PGRST204', message: 'a' }, { code: '42703', message: 'b' }])
  await finishWithTicketFallback(b.update, patch, b.log)
  eq([b.seen.length, b.logs], [2, [['ticket_ids_dropped'], ['duty_push_runs finish failed', 'b']]], 'two tries at most')
})

Deno.test('finish: the log never carries a ticket id', async () => {
  const r = rig([{ code: '42703', message: 'column "ticket_ids" does not exist' }, null])
  await finishWithTicketFallback(r.update, patch, r.log)
  eq(JSON.stringify(r.logs).includes(uuid(1)), false, 'no id in the log')
})

Deno.test('source: index.ts finishes through the fallback and stores ticket_ids from sendGroups; no console call names the ids', async () => {
  const src = await Deno.readTextFile(new URL('./index.ts', import.meta.url))
  eq([src.includes('finishWithTicketFallback('), src.includes('ticket_ids: sent.okTicketIds'), /console\.\w+\([^)]*(okTicketIds|ticket_ids)/.test(src)], [true, true, false], 'index.ts')
  const fr = await Deno.readTextFile(new URL('./finish-run.ts', import.meta.url))
  eq(/^import .*from ['"]https?:/m.test(fr), false, 'finish-run.ts has no remote import')
})

const CONSOLE_METHODS = ['log', 'info', 'warn', 'error', 'debug'] as const
const captureConsole = async (run: () => Promise<void>): Promise<string[]> => {
  const seen: string[] = []
  const orig = CONSOLE_METHODS.map((m) => console[m])
  for (const m of CONSOLE_METHODS) console[m] = (...a: unknown[]) => { seen.push(a.map((x) => typeof x === 'string' ? x : JSON.stringify(x)).join(' ')) }
  try { await run() } finally { CONSOLE_METHODS.forEach((m, i) => { console[m] = orig[i] }) }
  return seen
}

Deno.test('behaviour: sendBatch and sendGroups write no ticket id and no token to any console method', async () => {
  const data = [
    { status: 'ok', id: uuid(1) },
    { status: 'ok', id: uuid(2) },
    { status: 'error', id: uuid(3), message: '"ExponentPushToken[xxx]" is not registered', details: { error: 'DeviceNotRegistered', fault: 'ExponentPushToken[xxx]' } },
  ]
  const fetchFn = async () => reply(data)
  const makeSignal = () => new AbortController().signal
  let sent: { okTicketIds: string[] } | undefined
  const seen = await captureConsole(async () => {
    sent = await sendBatch(msgs(3), { fetchFn, makeSignal })
    await sendGroups(msgs(60), { fetchFn: async (_u, init) => reply(JSON.parse(String(init.body)).map((_: unknown, i: number) => ({ status: 'ok', id: uuid(100 + i) }))), sleep: async () => {}, makeSignal })
    await sendBatch(msgs(3), { fetchFn: async () => new Response('ExponentPushToken[xxx]', { status: 503 }), makeSignal })
    await sendBatch(msgs(3), { fetchFn: async () => { throw new TypeError('ExponentPushToken[xxx]') }, makeSignal })
  })
  eq(sent?.okTicketIds, [uuid(1), uuid(2)], 'positive control: the ids were really collected')
  eq(seen.length > 0, true, 'positive control: the capture saw the failure-path logs')
  const bad = seen.filter((l) => /ExponentPushToken|xxx|[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-/i.test(l))
  eq(bad, [], 'leaked lines')
})

Deno.test('source: no console call or receipts log names ticket ids, in any file that touches them', async () => {
  const files = ['./push.ts', './finish-run.ts', './index.ts', '../duty-push-receipts/index.ts', '../duty-push-receipts/receipts.ts']
  const NAMES = /(okTicketIds|ticket_?ids|ticketIds|\bids\b|\bid\b|\btickets?\b|\btoken\b)/i
  let calls = 0
  for (const f of files) {
    const src = await Deno.readTextFile(new URL(f, import.meta.url))
    // a call's argument text up to the closing paren at depth 0, string literals blanked
    for (const m of src.matchAll(/console\.\w+\(/g)) {
      let depth = 1, i = m.index! + m[0].length
      const start = i
      for (; i < src.length && depth > 0; i++) { if (src[i] === '(') depth++; else if (src[i] === ')') depth-- }
      const args = src.slice(start, i - 1).replace(/'[^'\n]*'|"[^"\n]*"/g, "''")
      calls++
      if (NAMES.test(args)) throw new Error(`${f}: console call names an id/token: console.log(${args})`)
    }
  }
  eq(calls >= 10, true, `positive control: the scan found the console calls (${calls})`)
})
