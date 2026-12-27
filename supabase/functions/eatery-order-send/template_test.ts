// deno test --allow-read supabase/functions/eatery-order-send/template_test.ts
import { assert, assertEquals } from 'https://deno.land/std@0.177.0/testing/asserts.ts'
import { bodyText, DELIVERY, job } from './fixtures.ts'
import { BODY_MAX, MORE, buildParams, deliveryVariants, fitItemLines, formatCustomerPhone, MAPS_LINK_FORMAT, money, oneLine, renderBody } from './template.ts'

function built(j = job(2), n = 2) {
  const r = buildParams(j, bodyText(n))
  if ('reason' in r) throw new Error(`refused: ${r.reason}`)
  return r.value
}

Deno.test('pickup, 2 items: template ada_siparis_2, {{1}} code, items, total, "Gel-al", phone, note "—"', () => {
  const b = built()
  assertEquals(b.template, 'ada_siparis_2')
  assertEquals(b.params, ['K7QM-2XPA', '2 × Örnek Yemek 1 — 200,00 TL', '2 × Örnek Yemek 2 — 202,00 TL', '640,00 TL', 'Gel-al', '+447700900123', '—'])
  assertEquals(b.code, 'K7QM-2XPA')
  assertEquals(b.payload, 's:41')
})

Deno.test('the number of parameters is always n + 5 for n = 1..5', () => {
  for (let n = 1; n <= 5; n++) assertEquals(built(job(n), n).params.length, n + 5, String(n))
})

Deno.test('a +90 customer phone is spaced like the app, a foreign one is left as E.164', () => {
  assertEquals(formatCustomerPhone('+905330000000'), '+90 533 000 00 00')
  assertEquals(formatCustomerPhone('+447700900123'), '+447700900123')
})

Deno.test('6+ items: template 5, line 5 = "<5th> · +K ürün daha: <rest joined with · >" (ada_siparis_6 was rejected by Meta; red-first: the cases below break if the cap or K is wrong)', () => {
  const b = built(job(9), 5)
  assertEquals(b.template, 'ada_siparis_5')
  assertEquals(b.params.length, 10)
  const l5 = b.params[5]
  assert(l5.startsWith('2 × Örnek Yemek 5 — 208,00 TL · +4 ürün daha: 2 × Örnek Yemek 6 — 210,00 TL · 2 × Örnek Yemek 7'), l5)
  assert(l5.endsWith('2 × Örnek Yemek 9 — 216,00 TL'), l5)
  assertEquals(fitItemLines(['a', 'b', 'c', 'd', 'e']).length, 5)
  assertEquals(fitItemLines(['a', 'b', 'c', 'd', 'e', 'f']), ['a', 'b', 'c', 'd', 'e · +1 ürün daha: f'])
  assertEquals(fitItemLines(Array.from({ length: 12 }, (_, i) => String(i)))[4], '4 · +7 ürün daha: 5 · 6 · 7 · 8 · 9 · 10 · 11')
  assertEquals(fitItemLines(Array.from({ length: 12 }, (_, i) => String(i))).length, 5)
})

Deno.test('values never carry a line break, a tab, or two spaces in a row; never empty', () => {
  const nasty = 'a\nb\r\nc\td     e\u00a0\u00a0f\u2028g\u0007h'
  const j = job(2, { note: nasty, lines: [{ name: nasty, qty: 1, unit_price: 5, detail: nasty }, { name: 'ok', qty: 1, unit_price: 1 }], fulfilment: 'delivery', delivery: { ...DELIVERY, directions: nasty, street: nasty } })
  const b = built(j)
  for (const p of b.params) {
    assert(!/[\n\r\t\u2028\u0007]/.test(p), JSON.stringify(p))
    assert(!/\s{2,}/.test(p), JSON.stringify(p))
    assert(p !== '' && p === p.trim())
  }
  assertEquals(oneLine('a      b'), 'a b')
  assertEquals(oneLine('   '), '')
})

Deno.test('an empty or blank note is "—"; a note is kept', () => {
  assertEquals(built(job(2, { note: '   ' })).params[6], '—')
  assertEquals(built(job(2, { note: 'Kapıda ödeme' })).params[6], 'Kapıda ödeme')
})

Deno.test('delivery: address line, Tarif, Konum link, Koordinat, call phone, in the approved words', () => {
  const [full] = deliveryVariants('delivery', DELIVERY)
  assertEquals(full, 'Adrese teslim — Ev: Örnek Sokak No 4, Kat 2, Daire 5, Örnek Mahalle · Teslimatta aranacak: +905490000000 · Tarif: Mavi kapı, zile iki kez basın · Konum: https://www.google.com/maps/search/?api=1&query=35.17912,33.35744 · Koordinat: 35.17912, 33.35744')
  assertEquals(deliveryVariants('pickup', null), ['Gel-al'])
  assertEquals(deliveryVariants('delivery', { ...DELIVERY, kind: 'other', name: 'Ofis' })[0].startsWith('Adrese teslim — Ofis: '), true)
  assertEquals(deliveryVariants('delivery', { ...DELIVERY, lat: null, lng: null })[0].includes('Konum'), false)
})

Deno.test('the maps link format is the one the app uses (constants/eatery.js)', async () => {
  const src = await Deno.readTextFile(new URL('../../../constants/eatery.js', import.meta.url))
  assert(src.includes(`export const MAPS_LINK_FORMAT = '${MAPS_LINK_FORMAT}'`), 'MAPS_LINK_FORMAT differs from constants/eatery.js')
})

Deno.test('body over 1,024: the delivery line shrinks first (Konum link kept), items are untouched while that is enough', () => {
  const long = 'x'.repeat(140)
  const j = job(3, { fulfilment: 'delivery', delivery: { ...DELIVERY, directions: long, street: 'S'.repeat(90) } })
  const full = buildParams(j, bodyText(3) + ' '.repeat(0))
  if ('reason' in full) throw new Error(full.reason)
  // pad the template text so the full delivery line cannot fit
  const tight = bodyText(3) + 'y'.repeat(BODY_MAX - 560)
  const r = buildParams(j, tight)
  if ('reason' in r) throw new Error(r.reason)
  const rendered = renderBody(tight, r.value.params)
  assert(rendered.length <= BODY_MAX, String(rendered.length))
  assertEquals(r.value.params.slice(0, 5), full.value.params.slice(0, 5))
  assert(r.value.params[5].length < full.value.params[5].length, 'delivery line was not shortened')
  assert(r.value.params[5].includes('Konum: https://www.google.com/maps'), r.value.params[5])
  assertEquals(r.value.params[0], 'K7QM-2XPA')
  assertEquals(r.value.params[6], '+447700900123')
})

Deno.test('still too long after the delivery line: item lines shrink (longest first); code and phone never', () => {
  const j = job(2, { lines: [{ name: 'A'.repeat(300), qty: 1, unit_price: 5 }, { name: 'B'.repeat(300), qty: 1, unit_price: 5 }], fulfilment: 'delivery', delivery: DELIVERY })
  const text = bodyText(2) + 'y'.repeat(200)
  const r = buildParams(j, text)
  if ('reason' in r) throw new Error(r.reason)
  assert(renderBody(text, r.value.params).length <= BODY_MAX)
  const original = '1 × '.length + 300 + ' — 5,00 TL'.length
  assert(r.value.params[1].length < original || r.value.params[2].length < original, `${r.value.params[1].length} ${r.value.params[2].length}`)
  assert(r.value.params[1].endsWith(MORE) || r.value.params[2].endsWith(MORE))
  assertEquals(r.value.params[0], 'K7QM-2XPA')
  assertEquals(r.value.params[r.value.params.length - 2], '+447700900123')
})

Deno.test('a body that cannot be fitted is refused, never sent over 1,024', () => {
  const r = buildParams(job(2), bodyText(2) + 'y'.repeat(BODY_MAX))
  assertEquals(r, { ok: false, reason: 'too_long' })
})

Deno.test('a broken job is refused: no lines, a bad line, a bad code, no phone, delivery without an address', () => {
  assertEquals(buildParams(job(0), bodyText(1)), { ok: false, reason: 'bad_job' })
  assertEquals(buildParams(job(1, { lines: [{ name: '', qty: 1, unit_price: 1 }] }), bodyText(1)), { ok: false, reason: 'bad_job' })
  assertEquals(buildParams(job(1, { order_code: 'a b' }), bodyText(1)), { ok: false, reason: 'bad_job' })
  assertEquals(buildParams(job(1, { phone: '' }), bodyText(1)), { ok: false, reason: 'bad_job' })
  assertEquals(buildParams(job(1, { fulfilment: 'delivery', delivery: null }), bodyText(1)), { ok: false, reason: 'bad_job' })
  assertEquals(buildParams(job(1, { fulfilment: 'teleport' }), bodyText(1)), { ok: false, reason: 'bad_job' })
})

Deno.test('money: the app format, TL for TRY / none, the code for anything else', () => {
  assertEquals(money(1240), '1.240,00 TL')
  assertEquals(money('12.5', 'TRY'), '12,50 TL')
  assertEquals(money(9.99, 'EUR'), '9,99 EUR')
  assertEquals(money('abc'), '—')
})

Deno.test('a cut item line ends with " … tamamı için Siparişi aç" exactly once (Berke 2026-12-26); total kept (red-first: fails without MORE)', () => {
  assertEquals(MORE, ' … tamamı için Siparişi aç')
  const lines = Array.from({ length: 12 }, (_, i) => ({ name: `Örnek Yemek ${i + 1}`, qty: 2, unit_price: 100 + i, detail: '+ekstra peynir, soğansız' }))
  const r = buildParams(job(12, { lines, fulfilment: 'delivery', delivery: DELIVERY }), bodyText(5))
  if ('reason' in r) throw new Error(r.reason)
  assert(r.value.bodyLength <= BODY_MAX)
  const cut = r.value.params.slice(1, 6).filter(p => p.endsWith(MORE))
  assert(cut.length >= 1, 'no item line carries the Siparişi aç hint')
  for (const p of r.value.params) assert(p.split('tamamı için Siparişi aç').length <= 2, p)
  assertEquals(r.value.params[6], money(640, 'TRY'))
})
