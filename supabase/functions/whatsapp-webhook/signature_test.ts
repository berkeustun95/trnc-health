// deno test supabase/functions/whatsapp-webhook/signature_test.ts
import { assertEquals } from 'https://deno.land/std@0.177.0/testing/asserts.ts'
import { sameSecret, signatureHeader, verifySignature } from './signature.ts'

const enc = new TextEncoder()
const SECRET = 'fake-app-secret-0123456789'
const body = enc.encode(JSON.stringify({ entry: [{ id: '1' }], note: 'Örnek' }))

Deno.test('a correct signature over the raw bytes is accepted (positive control)', async () => {
  assertEquals(await verifySignature(body, await signatureHeader(body, SECRET), SECRET), true)
})

Deno.test('RED-FIRST: missing header, empty header, wrong prefix, wrong secret, wrong length, non-hex, altered body are all refused', async () => {
  const good = await signatureHeader(body, SECRET)
  const hex = good.slice('sha256='.length)
  const altered = enc.encode(JSON.stringify({ entry: [{ id: '1' }], note: 'Örnek ' }))
  const cases: [string, Uint8Array, string | null, string][] = [
    ['missing header', body, null, SECRET],
    ['empty header', body, '', SECRET],
    ['no prefix', body, hex, SECRET],
    ['sha1 prefix', body, 'sha1=' + hex, SECRET],
    ['upper-case prefix', body, 'SHA256=' + hex, SECRET],
    ['wrong secret', body, await signatureHeader(body, 'other-secret'), SECRET],
    ['63 hex digits', body, good.slice(0, -1), SECRET],
    ['65 hex digits', body, good + '0', SECRET],
    ['non-hex digit', body, 'sha256=' + 'g' + hex.slice(1), SECRET],
    ['trailing newline', body, good + '\n', SECRET],
    ['altered body', altered, good, SECRET],
    ['empty body with a real signature of another body', new Uint8Array(), good, SECRET],
    ['empty secret', body, good, ''],
  ]
  for (const [name, raw, header, secret] of cases) assertEquals(await verifySignature(raw, header, secret), false, name)
})

Deno.test('a re-serialised body (same JSON, different bytes) does not verify: the check is on the raw bytes', async () => {
  const sig = await signatureHeader(enc.encode('{"a":1,"b":2}'), SECRET)
  assertEquals(await verifySignature(enc.encode('{"a": 1, "b": 2}'), sig, SECRET), false)
  assertEquals(await verifySignature(enc.encode('{"a":1,"b":2}'), sig, SECRET), true)
})

Deno.test('upper-case hex digits in the header are accepted (same bytes)', async () => {
  const good = await signatureHeader(body, SECRET)
  assertEquals(await verifySignature(body, 'sha256=' + good.slice(7).toUpperCase(), SECRET), true)
})

Deno.test('sameSecret: equal / different / different length / empty', async () => {
  assertEquals(await sameSecret('abc', 'abc'), true)
  assertEquals(await sameSecret('abc', 'abd'), false)
  assertEquals(await sameSecret('abc', 'abcd'), false)
  assertEquals(await sameSecret('', 'abc'), false)
})
