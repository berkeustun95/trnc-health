import { assert, assertEquals, assertRejects } from 'https://deno.land/std@0.177.0/testing/asserts.ts'
import { secretKeyCaller, serviceCaller } from '../_shared/caller-auth.mjs'
import { holdsServiceKey } from './secret-probe.ts'

const ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-'
const rand = (n: number) => [...crypto.getRandomValues(new Uint8Array(n))].map(b => ALPHA[b % ALPHA.length]).join('')
const b64url = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')
const jwt = (role: string) => `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url({ role, iss: 'supabase', ref: rand(20), iat: 1, exp: 4102444800 })}.${rand(43)}`
const bearer = (k: string) => `Bearer ${k}`

const secretKey = 'sb_secret_' + rand(31)
const runtimeKey = jwt('service_role')
const cronKey = jwt('service_role')
const anonKey = jwt('anon')
const userKey = jwt('authenticated')
const publishable = 'sb_publishable_' + rand(26)

type Probe = ((k: string) => Promise<unknown>) & { calls: string[] }
const probe = (answer: () => Promise<unknown>): Probe => {
  const f = ((k: string) => { f.calls.push(k); return answer() }) as Probe
  f.calls = []
  return f
}
// The composition index.ts uses.
const gate = (h: string | null, p: Probe) => (async () => await serviceCaller(h, runtimeKey) || await secretKeyCaller(h, p as never))()
// The old gate (origin/main): serviceCaller alone.
const oldGate = (h: string | null) => serviceCaller(h, runtimeKey)

Deno.test('key shapes are pinned', () => {
  assertEquals(secretKey.length, 41)
  assert(/^sb_secret_[A-Za-z0-9_-]{31}$/.test(secretKey))
  assert(runtimeKey !== cronKey && runtimeKey.split('.').length === 3)
})
Deno.test('before the fix: the old gate refused the sb_secret_ key (the 401 of the test-push run)', async () => {
  assertEquals(await oldGate(bearer(secretKey)), null)
})
Deno.test('sb_secret_ + database says yes -> secret, probe asked once with exactly that key', async () => {
  const p = probe(async () => true)
  assertEquals(await gate(bearer(secretKey), p), 'secret')
  assertEquals(p.calls, [secretKey])
})
Deno.test('sb_secret_ + probe false / throws / non-boolean -> refused', async () => {
  for (const answer of [async () => false, async () => { throw new Error('down') }, async () => 'true', async () => 1, async () => undefined]) {
    const p = probe(answer)
    assertEquals(await gate(bearer(secretKey), p), null)
    assertEquals(p.calls.length, 1)
  }
})
Deno.test('runtime key -> exact, probe never asked', async () => {
  const p = probe(async () => true)
  assertEquals(await gate(bearer(runtimeKey), p), 'exact')
  assertEquals(p.calls, [])
})
Deno.test('cron Vault key (a different service_role JWT) -> role before and after, probe never asked', async () => {
  assertEquals(await oldGate(bearer(cronKey)), 'role')
  const p = probe(async () => true)
  assertEquals(await gate(bearer(cronKey), p), 'role')
  assertEquals(p.calls, [])
})
Deno.test('anon, user, publishable, missing, lowercase bearer, two keys -> refused, probe never asked', async () => {
  const p = probe(async () => true)
  for (const h of [bearer(anonKey), bearer(userKey), bearer(publishable), null, '', 'bearer ' + secretKey, `Bearer ${secretKey} ${secretKey}`, `${bearer(secretKey)}, ${bearer(secretKey)}`, secretKey]) {
    assertEquals(await gate(h, p), null, String(h).slice(0, 14))
  }
  assertEquals(p.calls, [])
})

Deno.test('probe: asks ktff_follow_runs with only the apikey header; 200 -> true', async () => {
  const seen: { url: string; headers: Headers; signal: unknown }[] = []
  const fakeFetch = ((u: string, init: RequestInit) => {
    seen.push({ url: u, headers: new Headers(init.headers), signal: init.signal })
    return Promise.resolve(new Response(null, { status: 200 }))
  }) as typeof fetch
  assertEquals(await holdsServiceKey('https://x.example', secretKey, fakeFetch), true)
  assertEquals(seen.length, 1)
  assertEquals(seen[0].url, 'https://x.example/rest/v1/ktff_follow_runs?select=id&limit=0')
  assertEquals(seen[0].headers.get('apikey'), secretKey)
  assertEquals(seen[0].headers.has('authorization'), false)
  assert(seen[0].signal instanceof AbortSignal)
})
Deno.test('probe: 201 / 401 / 403 / 404 / 500 -> false (not r.ok)', async () => {
  for (const status of [201, 204, 401, 403, 404, 500]) {
    const f = (() => Promise.resolve(new Response(null, { status }))) as typeof fetch
    assertEquals(await holdsServiceKey('https://x.example', secretKey, f), false, String(status))
  }
})
Deno.test('probe: a fetch throw or a missing URL rejects (secretKeyCaller then refuses)', async () => {
  await assertRejects(() => holdsServiceKey('https://x.example', secretKey, (() => Promise.reject(new Error('net'))) as typeof fetch))
  let called = false
  await assertRejects(() => holdsServiceKey(undefined, secretKey, (() => { called = true; return Promise.resolve(new Response(null)) }) as typeof fetch))
  assertEquals(called, false)
  const p = (k: string) => holdsServiceKey('https://x.example', k, (() => Promise.reject(new Error('net'))) as typeof fetch)
  assertEquals(await secretKeyCaller(bearer(secretKey), p), null)
})
