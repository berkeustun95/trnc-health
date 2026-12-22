// deno test supabase/functions/_shared/whatsapp-errors_test.ts
import { assertEquals } from 'https://deno.land/std@0.177.0/testing/asserts.ts'
import { classifyMetaError, META_CODES } from './whatsapp-errors.ts'

const v = (status: number | null, code: unknown) => classifyMetaError(status, code)

Deno.test('recipient-side codes fail the send AND count against the restaurant', () => {
  for (const c of [131026, 131021, 131030, 131047, 131049, 131050, 130472]) {
    assertEquals(v(400, c), { result: 'failed', recipientSide: true, errorCode: String(c) }, String(c))
  }
})

Deno.test('our side (auth, permission, rate, account, template 132xxx) fails the send and never counts against the restaurant', () => {
  for (const c of [190, 10, 100, 4, 17, 80007, 130429, 131005, 131008, 131009, 131031, 131042, 131045, 131048, 131051, 131056, 131057, 132000, 132001, 132005, 132007, 132012, 132015, 132016, 132068, 133010]) {
    assertEquals(v(400, c), { result: 'failed', recipientSide: false, errorCode: String(c) }, String(c))
  }
})

Deno.test('Meta-side transient codes and HTTP 5xx leave the outcome unknown (the database resends once)', () => {
  for (const c of [1, 2, 131000, 131016]) assertEquals(v(400, c).result, 'unknown', String(c))
  assertEquals(v(503, undefined), { result: 'unknown', recipientSide: false, errorCode: 'http_503' })
  assertEquals(v(500, 12345), { result: 'unknown', recipientSide: false, errorCode: '12345' })
})

Deno.test('a 5xx that carries a recipient code is still the recipient code (positive control for the 5xx rule)', () => {
  assertEquals(v(500, 131026).recipientSide, true)
})

Deno.test('an unknown code is ours, never the restaurant\'s; no code at all keeps the HTTP status as the code', () => {
  assertEquals(v(400, 999999), { result: 'failed', recipientSide: false, errorCode: '999999' })
  assertEquals(v(400, undefined), { result: 'failed', recipientSide: false, errorCode: 'http_400' })
  assertEquals(v(null, undefined), { result: 'failed', recipientSide: false, errorCode: 'unknown' })
  assertEquals(v(400, 'x; drop table'), { result: 'failed', recipientSide: false, errorCode: 'http_400' })
})

Deno.test('numeric strings work (the webhook gives codes as strings); every code is storable', () => {
  assertEquals(v(null, '131026'), { result: 'failed', recipientSide: true, errorCode: '131026' })
  for (const k of Object.keys(META_CODES)) assertEquals(/^[A-Za-z0-9_.:-]{1,40}$/.test(k), true, k)
})

Deno.test('the three kinds are all present in the table (a table that lost one would still pass the cases above by default)', () => {
  const kinds = new Set(Object.values(META_CODES).map(c => c.kind))
  assertEquals([...kinds].sort(), ['ours', 'recipient', 'retry'])
})
