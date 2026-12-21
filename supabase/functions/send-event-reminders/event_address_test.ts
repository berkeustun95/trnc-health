import { assert, assertEquals } from 'https://deno.land/std@0.177.0/testing/asserts.ts'
import { lastSignIns, onePerToken, sharedTokenIds } from '../send-duty-notification/push.ts'
import { buildNoticeMessages, reachableNotices } from './cancel_queue.ts'
import { ERR_READ, ERR_ROLE, ERR_SHORT, overlayEventAddresses } from './event_address.ts'
import { buildReminderMessages, type OrganiserEventRow, type Recipient } from './organiser.ts'

type Ev = { user_id: string; push_token: string; lang: string | null }
interface Opts { events?: Ev[]; roles?: Record<string, string | null>; eventErr?: { code?: string; message: string }; throwEvents?: boolean; roleErr?: boolean; count?: number | null }

// Just the calls event_address.ts makes: select(cols, opts).in(col, ids).limit(n) on event_push_tokens and profiles.
function fake(o: Opts = {}) {
  const log: { table: string; ids: string[]; limit: number }[] = []
  return {
    log,
    from: (table: string) => ({
      select: (_cols: string, _opts?: unknown) => ({
        in: (_c: string, ids: string[]) => ({
          limit: async (limit: number) => {
            log.push({ table, ids, limit })
            if (table === 'event_push_tokens') {
              if (o.throwEvents) throw new Error('network')
              if (o.eventErr) return { data: null, error: o.eventErr, count: null }
              const rows = (o.events ?? []).filter(r => ids.includes(r.user_id)).slice(0, limit)
              return { data: rows, error: null, count: 'count' in o ? o.count : rows.length }
            }
            assertEquals(table, 'profiles')
            if (o.roleErr) return { data: null, error: { code: 'XX000', message: 'boom' }, count: null }
            return { data: ids.filter(id => id in (o.roles ?? {})).map(id => ({ id, role: o.roles![id] })), error: null }
          },
        }),
      }),
    }),
  }
}

const prof = (id: string, token: string | null, lang: string | null = 'Turkish'): Recipient => ({ id, push_token: token, preferred_language: lang, date_of_birth: '1990-01-01' })
const map = (...ps: Recipient[]) => new Map(ps.map(p => [p.id, p]))
const ev: OrganiserEventRow = {
  id: 'e1', title: 'Murda Konseri', start_date: '2026-12-11T18:00:00Z', end_date: null, location: 'Escape Beach Club', status: 'approved', source: 'organizer',
  last_seen_at: null, latitude: 35.1, longitude: 33.3, hidden_at: null, is_test: false, is_nightlife: false,
}

Deno.test('an event row wins: address and language replace the general token; other fields stay', async () => {
  const profiles = map(prof('a', 'ExponentPushToken[general]', 'Turkish'))
  const r = await overlayEventAddresses(fake({ events: [{ user_id: 'a', push_token: 'ExponentPushToken[event]', lang: 'German' }], roles: { a: 'customer' } }), ['a'], profiles)
  assertEquals(r, { overlaid: 1, errors: [] })
  assertEquals(profiles.get('a'), { id: 'a', push_token: 'ExponentPushToken[event]', preferred_language: 'German', date_of_birth: '1990-01-01' })
})

Deno.test('an event-only person (no general token) becomes reachable; an admin account may hold a row too', async () => {
  const profiles = map(prof('a', null), prof('b', null))
  await overlayEventAddresses(fake({ events: [{ user_id: 'a', push_token: 'T-a', lang: 'English' }, { user_id: 'b', push_token: 'T-b', lang: 'English' }], roles: { a: 'customer', b: 'admin' } }), ['a', 'b'], profiles)
  assertEquals([profiles.get('a')!.push_token, profiles.get('b')!.push_token], ['T-a', 'T-b'])
})

Deno.test('no event row: the profile is the same object, nothing else changes (today\'s behaviour)', async () => {
  const p = prof('a', 'T-general')
  const profiles = map(p)
  const r = await overlayEventAddresses(fake({ events: [], roles: { a: 'customer' } }), ['a'], profiles)
  assertEquals(r, { overlaid: 0, errors: [] })
  assert(profiles.get('a') === p)
})

Deno.test('role filter: a leftover row on a provider/other account is ignored, a customer beside it still overlays (positive control)', async () => {
  const profiles = map(prof('prov', 'T-general-prov'), prof('hs', 'T-general-hs'), prof('nul', 'T-general-nul'), prof('cust', 'T-general-cust'))
  const events = ['prov', 'hs', 'nul', 'cust'].map(id => ({ user_id: id, push_token: `T-event-${id}`, lang: 'English' }))
  const r = await overlayEventAddresses(fake({ events, roles: { prov: 'provider', hs: 'home_service_provider', nul: null, cust: 'customer' } }), [...profiles.keys()], profiles)
  assertEquals(r.overlaid, 1)
  assertEquals([...profiles.values()].map(p => p.push_token), ['T-general-prov', 'T-general-hs', 'T-general-nul', 'T-event-cust'])
})

Deno.test('table missing (PGRST205 or 42P01): no rows, no error, no role read, general tokens kept', async () => {
  for (const code of ['PGRST205', '42P01']) {
    const f = fake({ eventErr: { code, message: 'relation "public.event_push_tokens" does not exist' } })
    const profiles = map(prof('a', 'T-general'))
    assertEquals(await overlayEventAddresses(f, ['a'], profiles), { overlaid: 0, errors: [] })
    assertEquals(profiles.get('a')!.push_token, 'T-general')
    assertEquals(f.log.map(l => l.table), ['event_push_tokens'])
  }
})

Deno.test('any other read error: named kind (no token, no id), general tokens kept, later chunks still read', async () => {
  const lines: unknown[][] = []
  const orig = console.error
  console.error = (...a: unknown[]) => { lines.push(a) }
  try {
    const profiles = map(prof('a', 'T-general'))
    for (const eventErr of [{ code: '57014', message: 'canceled; token T-general user a' }, { message: 'no code at all' }]) {
      assertEquals(await overlayEventAddresses(fake({ eventErr }), ['a'], profiles), { overlaid: 0, errors: [ERR_READ] })
    }
    assertEquals(await overlayEventAddresses(fake({ throwEvents: true }), ['a'], profiles), { overlaid: 0, errors: [ERR_READ] })
    assertEquals(profiles.get('a')!.push_token, 'T-general')
    const text = JSON.stringify(lines)
    assert(!text.includes('T-general') && !text.includes('"a"') && lines.length === 3, text)
    assert(text.includes('57014'))   // only the code is logged
  } finally { console.error = orig }
})

Deno.test('a failed role read ignores that chunk\'s rows and names the error; a short read is refused and named', async () => {
  const profiles = map(prof('a', 'T-general'))
  const events = [{ user_id: 'a', push_token: 'T-event', lang: 'English' }]
  assertEquals(await overlayEventAddresses(fake({ events, roles: { a: 'customer' }, roleErr: true }), ['a'], profiles), { overlaid: 0, errors: [ERR_ROLE] })
  assertEquals(await overlayEventAddresses(fake({ events, roles: { a: 'customer' }, count: 5 }), ['a'], profiles), { overlaid: 0, errors: [ERR_SHORT] })
  assertEquals(await overlayEventAddresses(fake({ events, roles: { a: 'customer' }, count: null }), ['a'], profiles), { overlaid: 0, errors: [ERR_SHORT] })
  assertEquals(profiles.get('a')!.push_token, 'T-general')
})

Deno.test('chunks of 100 ids, each read limited to its chunk; one failed chunk does not stop the next', async () => {
  const people = Array.from({ length: 250 }, (_, i) => prof(`u${i}`, `T-g${i}`))
  const profiles = map(...people)
  const events = [{ user_id: 'u5', push_token: 'T-e5', lang: 'English' }, { user_id: 'u205', push_token: 'T-e205', lang: 'English' }]
  const roles = { u5: 'customer', u205: 'customer' }
  const f = fake({ events, roles })
  const r = await overlayEventAddresses(f, people.map(p => p.id), profiles)
  assertEquals(r, { overlaid: 2, errors: [] })
  assertEquals(f.log.filter(l => l.table === 'event_push_tokens').map(l => [l.ids.length, l.limit]), [[100, 100], [100, 100], [50, 100]])
  // Chunk 1 read fails (fake fails every event read here), so nobody is overlaid and nobody loses a token.
  const p2 = map(...people.slice(0, 150))
  const r2 = await overlayEventAddresses(fake({ eventErr: { code: 'XX000', message: 'x' } }), [...p2.keys()], p2)
  assertEquals([r2.overlaid, r2.errors], [0, [ERR_READ, ERR_READ]])
})

Deno.test('ids with no profile in the map are never read or created', async () => {
  const f = fake({ events: [{ user_id: 'ghost', push_token: 'T-x', lang: 'English' }], roles: { ghost: 'customer' } })
  const profiles = map(prof('a', 'T-general'))
  assertEquals((await overlayEventAddresses(f, ['ghost', 'a'], profiles)).overlaid, 0)
  assertEquals([...profiles.keys()], ['a'])
  assertEquals(f.log[0].ids, ['a'])
  assertEquals((await overlayEventAddresses(fake(), [], profiles)).overlaid, 0)
})

Deno.test('two accounts on one address get ONE reminder and one cancel notice (event token on A, same token as general on B)', async () => {
  const profiles = map(prof('a', null, 'Turkish'), prof('b', 'T-shared', 'English'))
  await overlayEventAddresses(fake({ events: [{ user_id: 'a', push_token: 'T-shared', lang: 'Turkish' }], roles: { a: 'customer' } }), ['a', 'b'], profiles)
  const claimedProfiles = ['a', 'b'].map(id => profiles.get(id)!)
  assertEquals(sharedTokenIds(claimedProfiles).sort(), ['a', 'b'])   // the sign-in tie-break sees the overlaid tokens
  const signIns = await lastSignIns(['a', 'b'], async id => (id === 'a' ? '2026-12-20T10:00:00Z' : '2026-12-01T10:00:00Z'))
  const claimed = [{ userId: 'a', eventId: 'e1', kind: 'day_before' as const }, { userId: 'b', eventId: 'e1', kind: 'day_before' as const }]
  const msgs = buildReminderMessages(claimed, profiles, new Map([['e1', ev]]), signIns) as { to: string; title: string }[]
  assertEquals(msgs.map(m => m.to), ['T-shared'])
  assertEquals(msgs[0].title, 'Yarınki planın')   // the account that signed in last wins, in its (event row) language
  const n = (id: number, recipient: string) => ({ id, recipient, title: 'Murda Konseri', start_date: '2026-12-20T18:00:00Z' })
  assertEquals(buildNoticeMessages([n(1, 'a'), n(2, 'b')], profiles, signIns).length, 1)
  assertEquals(onePerToken([profiles.get('a')!, profiles.get('b')!], signIns).map(p => p.id), ['a'])
})

Deno.test('cancel notices: an event-only recipient is reachable only after the overlay (positive control for the no-token case)', async () => {
  const profiles = map(prof('a', null))
  const notice = { id: 1, recipient: 'a', title: 'Murda Konseri', start_date: '2026-12-20T18:00:00Z' }
  assertEquals(reachableNotices([notice], profiles).length, 0)
  await overlayEventAddresses(fake({ events: [{ user_id: 'a', push_token: 'T-e', lang: 'Greek' }], roles: { a: 'customer' } }), ['a'], profiles)
  assertEquals(reachableNotices([notice], profiles).length, 1)
  const [m] = buildNoticeMessages([notice], profiles, new Map()) as { to: string; title: string }[]
  assertEquals([m.to, m.title], ['T-e', 'Η εκδήλωση ακυρώθηκε'])
})
