import { assertEquals } from 'jsr:@std/assert'
import { makeDb } from './whatsapp-db.ts'

const db = (status: number, body: unknown = []) =>
  makeDb({ url: 'https://x.test', key: 'k', fetchFn: (() => Promise.resolve(new Response(JSON.stringify(body), { status }))) as typeof fetch })

Deno.test('sendIdByWamid: 200 with a row returns its id (positive control)', async () => {
  assertEquals(await db(200, [{ id: 7 }]).sendIdByWamid('wamid.A1'), 7)
})
Deno.test('sendIdByWamid: 200 with no row is not found', async () => {
  assertEquals(await db(200, []).sendIdByWamid('wamid.A1'), null)
})
for (const st of [500, 503, 401, 403, 408, 429]) {
  Deno.test(`sendIdByWamid: ${st} is a retryable error`, async () => {
    assertEquals(await db(st, {}).sendIdByWamid('wamid.A1'), 'error')
  })
}
for (const st of [400, 404, 406]) {
  Deno.test(`sendIdByWamid: ${st} stays not found`, async () => {
    assertEquals(await db(st, {}).sendIdByWamid('wamid.A1'), null)
  })
}
Deno.test('sendIdByWamid: a network error is a retryable error', async () => {
  const d = makeDb({ url: 'https://x.test', key: 'k', fetchFn: (() => Promise.reject(new Error('down'))) as typeof fetch })
  assertEquals(await d.sendIdByWamid('wamid.A1'), 'error')
})
