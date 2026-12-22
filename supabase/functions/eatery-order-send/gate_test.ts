// deno test supabase/functions/eatery-order-send/gate_test.ts
// The template gate. Every template is PENDING in real life today, so nothing here assumes an approval except through a fake answer.
import { assertEquals } from 'https://deno.land/std@0.177.0/testing/asserts.ts'
import { template } from './fixtures.ts'
import { GRAPH_BASE, GRAPH_VERSION, judgeTemplate, readTemplate } from './gate.ts'

const ok = (n: number, o: Record<string, unknown> = {}) => judgeTemplate({ data: [template(n, o)] }, `ada_siparis_${n}`, n)
const reason = (r: ReturnType<typeof judgeTemplate>) => ('reason' in r ? r.reason : 'APPROVED')

Deno.test('APPROVED + UTILITY + tr + the right shape -> ok, button indexes read from the answer', () => {
  const r = ok(3)
  assertEquals(reason(r), 'APPROVED')
  if ('reason' in r) throw new Error('x')
  assertEquals([r.quickReplyIndex, r.urlIndex], [0, 1])
})

Deno.test('button indexes are derived, not hardcoded: URL first, quick reply second', () => {
  const t = template(2)
  t.components[3] = { type: 'BUTTONS', buttons: [{ type: 'URL', text: 'x', url: 'https://getadaapp.com/o/{{1}}' }, { type: 'QUICK_REPLY', text: 'y' }] } as never
  const r = judgeTemplate({ data: [t] }, 'ada_siparis_2', 2)
  if ('reason' in r) throw new Error(r.reason)
  assertEquals([r.quickReplyIndex, r.urlIndex], [1, 0])
})

Deno.test('every status other than APPROVED is refused (PENDING, REJECTED, PAUSED, DISABLED, IN_APPEAL, none)', () => {
  assertEquals(reason(ok(2, { status: 'PENDING' })), 'status_pending')
  assertEquals(reason(ok(2, { status: 'REJECTED' })), 'status_rejected')
  assertEquals(reason(ok(2, { status: 'PAUSED' })), 'status_paused')
  assertEquals(reason(ok(2, { status: 'DISABLED' })), 'status_disabled')
  assertEquals(reason(ok(2, { status: 'IN_APPEAL' })), 'status_in_appeal')
  assertEquals(reason(ok(2, { status: undefined })), 'status_none')
  assertEquals(reason(ok(2, { status: 'approved' })), 'status_approved')
})

Deno.test('a re-categorised template is refused (MARKETING, AUTHENTICATION, none) even when APPROVED', () => {
  assertEquals(reason(ok(2, { category: 'MARKETING' })), 'category_marketing')
  assertEquals(reason(ok(2, { category: 'AUTHENTICATION' })), 'category_authentication')
  assertEquals(reason(ok(2, { category: undefined })), 'category_none')
})

Deno.test('missing, wrong language only, wrong name only, ambiguous, empty, malformed answers are refused', () => {
  assertEquals(reason(judgeTemplate({ data: [] }, 'ada_siparis_2', 2)), 'template_missing')
  assertEquals(reason(judgeTemplate({ data: [template(2, { language: 'en' })] }, 'ada_siparis_2', 2)), 'template_missing')
  assertEquals(reason(judgeTemplate({ data: [template(3)] }, 'ada_siparis_2', 2)), 'template_missing')
  assertEquals(reason(judgeTemplate({ data: [template(2), template(2)] }, 'ada_siparis_2', 2)), 'template_ambiguous')
  assertEquals(reason(judgeTemplate({}, 'ada_siparis_2', 2)), 'read_error')
  assertEquals(reason(judgeTemplate(null, 'ada_siparis_2', 2)), 'read_error')
  assertEquals(reason(judgeTemplate('x', 'ada_siparis_2', 2)), 'read_error')
})

Deno.test('another language with the same name does not count as ambiguous (only tr is read)', () => {
  assertEquals(reason(judgeTemplate({ data: [template(2), template(2, { language: 'en', status: 'REJECTED' })] }, 'ada_siparis_2', 2)), 'APPROVED')
})

Deno.test('wrong body shape: variable count, a skipped number, no body, header with a variable or an image', () => {
  assertEquals(reason(judgeTemplate({ data: [template(3, { name: 'ada_siparis_2' })] }, 'ada_siparis_2', 2)), 'shape_body')
  const gap = template(2); (gap.components[1] as { text: string }).text = 'a {{1}} {{2}} {{3}} {{4}} {{5}} {{7}}'
  assertEquals(reason(judgeTemplate({ data: [gap] }, 'ada_siparis_2', 2)), 'shape_body')
  const nobody = template(2); nobody.components.splice(1, 1)
  assertEquals(reason(judgeTemplate({ data: [nobody] }, 'ada_siparis_2', 2)), 'shape_body')
  const hv = template(2); hv.components[0] = { type: 'HEADER', format: 'TEXT', text: 'Yeni {{1}}' } as never
  assertEquals(reason(judgeTemplate({ data: [hv] }, 'ada_siparis_2', 2)), 'shape_header')
  const img = template(2); img.components[0] = { type: 'HEADER', format: 'IMAGE' } as never
  assertEquals(reason(judgeTemplate({ data: [img] }, 'ada_siparis_2', 2)), 'shape_header')
})

Deno.test('wrong buttons: none, one, three, two quick replies, a URL without {{1}}', () => {
  const withButtons = (buttons: unknown[] | null) => {
    const t = template(2)
    if (buttons === null) t.components.splice(3, 1)
    else t.components[3] = { type: 'BUTTONS', buttons } as never
    return reason(judgeTemplate({ data: [t] }, 'ada_siparis_2', 2))
  }
  const qr = { type: 'QUICK_REPLY', text: 'a' }, url = { type: 'URL', text: 'b', url: 'https://getadaapp.com/o/{{1}}' }
  assertEquals(withButtons(null), 'shape_buttons')
  assertEquals(withButtons([qr]), 'shape_buttons')
  assertEquals(withButtons([qr, url, qr]), 'shape_buttons')
  assertEquals(withButtons([qr, qr]), 'shape_buttons')
  assertEquals(withButtons([qr, { type: 'URL', text: 'b', url: 'https://getadaapp.com/o/' }]), 'shape_buttons')
  assertEquals(withButtons([qr, url]), 'APPROVED')
})

const cfg = (fetchFn: typeof fetch, logs: string[] = []) => ({ token: 'T', phoneNumberId: '000000000000000', wabaId: '111111111111111', fetchFn, log: (m: string) => logs.push(m) })

Deno.test('readTemplate asks Meta for exactly this template, live, with the bearer token', async () => {
  const seen: { url: string; auth: string | null }[] = []
  const f = (async (url: string, init: RequestInit) => { seen.push({ url, auth: (init.headers as Record<string, string>).Authorization }); return new Response(JSON.stringify({ data: [template(4)] })) }) as unknown as typeof fetch
  const r = await readTemplate(cfg(f), 'ada_siparis_4', 4)
  assertEquals(reason(r), 'APPROVED')
  assertEquals(seen.length, 1)
  assertEquals(seen[0].url, `${GRAPH_BASE}/${GRAPH_VERSION}/111111111111111/message_templates?name=ada_siparis_4&fields=name,status,category,language,components&limit=25`)
  assertEquals(seen[0].auth, 'Bearer T')
  await readTemplate(cfg(f), 'ada_siparis_4', 4)
  assertEquals(seen.length, 2, 'no caching of an APPROVED answer between reads')
})

Deno.test('readTemplate: HTTP error, Meta error body, network failure, non-JSON -> read_error; logs carry codes only', async () => {
  const logs: string[] = []
  const mk = (f: () => Promise<Response>) => f as unknown as typeof fetch
  assertEquals(reason(await readTemplate(cfg(mk(async () => new Response(JSON.stringify({ error: { code: 190, message: 'secret text' } }), { status: 401 })), logs), 'ada_siparis_1', 1)), 'read_error')
  assertEquals(reason(await readTemplate(cfg(mk(async () => new Response('boom', { status: 500 })), logs), 'ada_siparis_1', 1)), 'read_error')
  assertEquals(reason(await readTemplate(cfg(mk(async () => { throw new Error('offline') }), logs), 'ada_siparis_1', 1)), 'read_error')
  assertEquals(reason(await readTemplate(cfg(mk(async () => new Response('<html>')), logs), 'ada_siparis_1', 1)), 'read_error')
  assertEquals(logs.join('|').includes('secret text'), false)
  assertEquals(logs.join('|').includes('offline'), false)
  assertEquals(logs[0], 'template read failed: http 401 meta 190')
})
