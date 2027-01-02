import { assert, assertEquals } from 'https://deno.land/std@0.177.0/testing/asserts.ts'
import { buildNoticeMessages, claimNotices, reachableNotices, readNotices, type Notice } from './cancel_queue.ts'
import type { Recipient } from './organiser.ts'

const n = (id: number, recipient: string, title = 'Murda Konseri', start = '2026-12-20T18:00:00Z'): Notice => ({ id, recipient, title, start_date: start })
const p = (id: string, token: string | null, lang: string | null = 'English'): Recipient => ({ id, push_token: token, preferred_language: lang })

// A table of notices with just the calls cancel_queue.ts makes.
function fakeTable(rows: { id: number; recipient: string; title: string; start_date: string; sent_at: string | null }[], o: { failUpdate?: boolean; failRead?: boolean; count?: number } = {}) {
  const log: any[] = []
  return {
    log,
    from: (t: string) => {
      assertEquals(t, 'event_cancel_notices')
      return {
        select: (cols: string, opts: any) => {
          log.push(['select', cols, opts])
          const q: any = {
            is: (c: string, v: null) => { log.push(['is', c, v]); return q }, gt: (c: string, v: string) => { log.push(['gt', c, v]); return q },
            order: () => q,
            limit: async () => o.failRead ? { data: null, error: { message: 'boom' }, count: null }
              : { data: rows.filter(r => r.sent_at === null), error: null, count: o.count ?? rows.filter(r => r.sent_at === null).length },
          }
          return q
        },
        update: (v: { sent_at: string }) => {
          let ids: number[] = []
          let unsentOnly = false
          const q: any = {
            in: (_c: string, a: number[]) => { ids = a; return q },
            is: (c: string, v: null) => { if (c === 'sent_at' && v === null) unsentOnly = true; return q },
            select: async () => {
              if (o.failUpdate) return { data: null, error: { code: 'x' } }
              const got = rows.filter(r => ids.includes(r.id) && (!unsentOnly || r.sent_at === null))
              for (const r of got) r.sent_at = v.sent_at
              return { data: got.map(r => ({ id: r.id })), error: null }
            },
          }
          return q
        },
      }
    },
  }
}
const row = (id: number, recipient: string, sent_at: string | null = null) => ({ id, recipient, title: 'T', start_date: '2026-12-20T18:00:00Z', sent_at })

Deno.test('readNotices: unsent and upcoming only, exact count compared, errors reported', async () => {
  const t = fakeTable([row(1, 'a'), row(2, 'b', '2026-12-01T00:00:00Z')])
  const r = await readNotices(t, '2026-12-10T00:00:00Z')
  assertEquals([r.rows.map(x => x.id), r.error, r.short], [[1], null, false])
  assertEquals(t.log.find(l => l[0] === 'select')[2], { count: 'exact' })
  assert(t.log.some(l => l[0] === 'is' && l[1] === 'sent_at' && l[2] === null))
  assert(t.log.some(l => l[0] === 'gt' && l[1] === 'start_date'))
  assertEquals((await readNotices(fakeTable([row(1, 'a')], { count: 5 }), 'x')).short, true)
  assertEquals((await readNotices(fakeTable([], { failRead: true }), 'x')).error, 'boom')
})

Deno.test('claimNotices: only the rows this call stamped come back (a row another run already stamped does not)', async () => {
  const rows = [row(1, 'a'), row(2, 'b', '2026-12-10T00:00:00Z'), row(3, 'c')]
  const r = await claimNotices(fakeTable(rows), [1, 2, 3], '2026-12-10T10:00:00Z')
  assertEquals([...r.claimed], [1, 3])
  assertEquals(rows.map(x => x.sent_at), ['2026-12-10T10:00:00Z', '2026-12-10T00:00:00Z', '2026-12-10T10:00:00Z'])
  const again = await claimNotices(fakeTable(rows), [1, 3], '2026-12-10T11:00:00Z')
  assertEquals([again.claimed.size, rows[0].sent_at], [0, '2026-12-10T10:00:00Z'])
})

Deno.test('claimNotices: chunks; a failed claim marks nothing and reports the chunk', async () => {
  const rows = [row(1, 'a'), row(2, 'b'), row(3, 'c')]
  const bad = await claimNotices(fakeTable(rows, { failUpdate: true }), [1, 2, 3], 'now', 2)
  assertEquals([bad.claimed.size, bad.failedChunks], [0, 2])
  assertEquals(rows.every(r => r.sent_at === null), true)
  assertEquals((await claimNotices(fakeTable(rows), [1, 2, 3], 'now', 2)).claimed.size, 3)
})

Deno.test('a recipient with no push token is not reachable, so it is never claimed (positive control: one with a token is)', () => {
  const profiles = new Map([p('a', 'tok-a'), p('b', null), p('c', '')].map(x => [x.id, x]))
  assertEquals(reachableNotices([n(1, 'a'), n(2, 'b'), n(3, 'c'), n(4, 'gone')], profiles).map(x => x.id), [1])
})

Deno.test('notice messages: cancel text in the person language, plans screen, no event id, one push per phone per notice', () => {
  const profiles = new Map([p('a', 'tok-a', 'Turkish'), p('b', 'tok-s', 'Spanish'), p('c', 'tok-s', 'German'), p('d', 'tok-d', null)].map(x => [x.id, x]))
  const out = buildNoticeMessages([n(1, 'a'), n(2, 'b'), n(3, 'c'), n(4, 'd'), n(5, 'a', 'Other Show')], profiles, new Map([['b', 1], ['c', 2]])) as any[]
  assertEquals(out.length, 4)
  assertEquals(out[0], { to: 'tok-a', title: 'Etkinlik iptal edildi', body: 'Murda Konseri iptal edildi. Gitmeyi planladığın için haber vermek istedik.',
    data: { screen: 'plans' }, sound: 'default', channelId: 'default' })
  assertEquals(out[1].title, 'Veranstaltung abgesagt')   // c signed in last
  assertEquals(out[2].title, 'Event cancelled')
  assert(out[3].body.startsWith('Other Show'))
  assert(out.every(m => !('event_id' in m.data)))
})

Deno.test('the same title on a different day is a different notice group', () => {
  const profiles = new Map([p('a', 'tok-a')].map(x => [x.id, x]))
  assertEquals(buildNoticeMessages([n(1, 'a', 'S', '2026-12-20T18:00:00Z'), n(2, 'a', 'S', '2026-12-27T18:00:00Z')], profiles, new Map()).length, 2)
})
