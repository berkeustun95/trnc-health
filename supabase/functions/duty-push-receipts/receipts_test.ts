import { assert, assertEquals } from 'https://deno.land/std@0.177.0/testing/asserts.ts'
import { addReceipts, checkRow, chunk, errorKind, foldKinds, MAX_ERROR_KINDS, type Tally } from './receipts.ts'

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const fresh = (): Tally => ({ tickets: 0, ok: 0, errors: 0, missing: 0, kinds: {} })
const reply = (data: unknown, status = 200) => () => Promise.resolve(new Response(JSON.stringify({ data }), { status }))
const far = () => Date.now() + 60_000

Deno.test('ok, error, missing and an unknown status are counted per id', () => {
  const t = fresh()
  addReceipts(t, [uid(1), uid(2), uid(3), uid(4)], {
    [uid(1)]: { status: 'ok' },
    [uid(2)]: { status: 'error', message: 'x', details: { error: 'DeviceNotRegistered' } },
    [uid(4)]: { status: 'weird' },
  })
  assertEquals([t.tickets, t.ok, t.errors, t.missing], [4, 1, 2, 1])
  assertEquals(t.kinds, { DeviceNotRegistered: 1, other: 1 })
  assertEquals(t.ok + t.errors + t.missing, t.tickets)
})

Deno.test('inherited keys (constructor, __proto__) are not receipts', () => {
  const t = fresh()
  addReceipts(t, ['constructor', 'toString'], {})
  assertEquals([t.ok, t.errors, t.missing], [0, 0, 2])
})

Deno.test('an error kind outside the vocabulary becomes other', () => {
  assertEquals(errorKind('DeviceNotRegistered'), 'DeviceNotRegistered')
  assertEquals(errorKind('ExponentPushToken[abc]'), 'other')
  assertEquals(errorKind(undefined), 'other')
  assertEquals(errorKind('a'.repeat(65)), 'other')
})

Deno.test('chunks of 1000 then the rest', () => {
  const ids = Array.from({ length: 2300 }, (_, i) => uid(i))
  assertEquals(chunk(ids).map(c => c.length), [1000, 1000, 300])
})

Deno.test('checkRow sends 1000 + rest and sums them', async () => {
  const ids = Array.from({ length: 1500 }, (_, i) => uid(i))
  const sizes: number[] = []
  const f = (_u: string, init: RequestInit) => {
    const part: string[] = JSON.parse(init.body as string).ids
    sizes.push(part.length)
    return Promise.resolve(new Response(JSON.stringify({ data: Object.fromEntries(part.map(i => [i, { status: 'ok' }])) })))
  }
  const t = await checkRow(ids, f, far())
  assertEquals(sizes, [1000, 500])
  assertEquals([t!.tickets, t!.ok, t!.errors, t!.missing], [1500, 1500, 0, 0])
})

Deno.test('more than 20 kinds fold into other, total preserved, at most 20 keys', () => {
  const kinds: Record<string, number> = {}
  for (let i = 0; i < 30; i++) kinds[`K${i}`] = i + 1
  kinds.other = 2
  const out = foldKinds(kinds)
  assert(Object.keys(out).length <= MAX_ERROR_KINDS)
  assertEquals(Object.values(out).reduce((a, b) => a + b, 0), Object.values(kinds).reduce((a, b) => a + b, 0))
  assert('other' in out)
  assertEquals(foldKinds({ A: 1 }), { A: 1 })
})

Deno.test('malformed bodies, non-200 and thrown fetches write nothing (null)', async () => {
  const ids = [uid(1)]
  assertEquals(await checkRow(ids, () => Promise.resolve(new Response('not json')), far()), null)
  assertEquals(await checkRow(ids, () => Promise.resolve(new Response(JSON.stringify({ errors: [] }))), far()), null)
  assertEquals(await checkRow(ids, reply([1, 2]), far()), null)
  assertEquals(await checkRow(ids, reply({}, 500), far()), null)
  assertEquals(await checkRow(ids, () => Promise.reject(new Error('boom')), far()), null)
  assertEquals(await checkRow(ids, reply({}), Date.now() - 1), null)
})

Deno.test('a second chunk failing discards the first chunk (null, not a partial tally)', async () => {
  const ids = Array.from({ length: 1500 }, (_, i) => uid(i))
  let n = 0
  const f = (_u: string, init: RequestInit) => {
    n++
    if (n === 2) return Promise.resolve(new Response('{}', { status: 502 }))
    const part: string[] = JSON.parse(init.body as string).ids
    return Promise.resolve(new Response(JSON.stringify({ data: Object.fromEntries(part.map(i => [i, { status: 'ok' }])) })))
  }
  assertEquals(await checkRow(ids, f, far()), null)
})

Deno.test('a token in an error receipt never reaches the tally, a log or the written fields', async () => {
  const secret = 'ExponentPushToken[SECRETSECRETSECRET]'
  const ids = [uid(1)]
  const logged: string[] = []
  const orig = { log: console.log, error: console.error, warn: console.warn }
  console.log = console.error = console.warn = (...a: unknown[]) => { logged.push(a.join(' ')) }
  let t: Tally | null
  try {
    t = await checkRow(ids, reply({ [uid(1)]: { status: 'error', message: `bad ${secret}`, details: { error: secret, expoPushToken: secret } } }), far())
  } finally { Object.assign(console, orig) }
  assertEquals(t!.kinds, { other: 1 })
  assert(!JSON.stringify(t).includes('SECRET'))
  assert(!JSON.stringify(t).includes(uid(1)))
  assertEquals(logged, [])
})

Deno.test('source: no console call in the function carries an id, token, receipt or count', async () => {
  const src = await Deno.readTextFile(new URL('./index.ts', import.meta.url))
  const rec = await Deno.readTextFile(new URL('./receipts.ts', import.meta.url))
  assert(!/console\./.test(rec), 'receipts.ts must not log at all')
  const calls = src.match(/console\.\w+\([^\n]*\)/g) ?? []
  assert(calls.length > 0)
  for (const c of calls) if (c !== 'console.log(s)') assert(/^console\.\w+\('duty-push-receipts: [a-z ]+'\)$/.test(c), `log must be a fixed string: ${c}`)
  assert(!/ticket_ids[^\n]*(JSON\.stringify|console)/.test(src))
})

Deno.test('MUTANT: a logging variant is caught by the source scan', () => {
  const bad = "console.error(`duty-push-receipts: failed ${ids}`)"
  assert(!/^console\.\w+\('duty-push-receipts: [a-z ]+'\)$/.test(bad))
})
