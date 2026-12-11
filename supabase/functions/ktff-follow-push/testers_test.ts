import { assert, assertEquals } from 'https://deno.land/std@0.177.0/testing/asserts.ts'
import { badDryAnswer, runTesters, parseTestersBody, testersResponse, type Profile, type TestersDeps } from './testers.ts'
import type { FixtureRow } from './plan.ts'
import type { GroupsResult } from '../send-duty-notification/push.ts'

// Winter time, Asia/Famagusta = UTC+2.
const at = (iso: string) => new Date(iso)
const NOON = at('2026-12-11T10:00:00Z')

const sha = async (s: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map(b => b.toString(16).padStart(2, '0')).join('')

const fixture = (over: Partial<FixtureRow> = {}): FixtureRow => ({
  match_id: 7, league_id: 1, week: 12, home_team_id: 1, away_team_id: 2,
  home_team_tr: 'Çetinkaya', home_team_en: 'Cetinkaya SK', away_team_tr: 'Yenicami', away_team_en: null,
  home_score: null, away_score: null, match_local: '2026-12-13 15:00', kickoff_at: '2026-12-13T13:00:00Z', scored_at: null, ...over,
} as FixtureRow)

const U = {
  testA: '3f2a7c1e-1111-4a2b-8c3d-aaaaaaaaaaaa', testB: '3f2a7c1e-2222-4a2b-8c3d-bbbbbbbbbbbb',
  other1: '3f2a7c1e-3333-4a2b-8c3d-cccccccccccc', other2: '3f2a7c1e-4444-4a2b-8c3d-dddddddddddd',
}
const TOK = { a: 'ExponentPushToken[AAAAAAAAAAAAAAAAAAAAAA]', b: 'ExpoPushToken[BBBBBBBBBBBBBBBBBBBBBB]', c: 'ExponentPushToken[CCCCCCCCCCCCCCCCCCCCCC]' }
const profiles: Profile[] = [
  { id: U.testA, push_token: TOK.a, preferred_language: 'Turkish' },
  { id: U.testB, push_token: TOK.b, preferred_language: 'English' },
  { id: U.other1, push_token: TOK.c, preferred_language: 'Turkish' },
  { id: U.other2, push_token: TOK.c, preferred_language: 'German' },
]

const okSend: GroupsResult = { ok: 4, errors: 0, kinds: {}, groupsAccepted: 1, groupsFailed: 0, okTicketIds: ['9b2f7a40-1111-4222-8333-444455556666'] }

// runTesters is given NO write capability: its deps are reads, a hasher and send. `deps` is a Proxy that records any property the
// code touches outside those declared names (a write dep would have to be one); `writes` stays empty on every path, `reads` proves
// the reads happened, and a positive control below proves the recorder does record.
const DECLARED = new Set(['now', 'dry', 'readNextFixture', 'readTesterHashes', 'readTokenProfiles', 'sha256Hex', 'send'])
const recording = (d: TestersDeps, writes: string[]): TestersDeps =>
  new Proxy(d, { get: (o, k) => { if (typeof k === 'string' && !DECLARED.has(k)) writes.push(k); return Reflect.get(o, k) } })
function harness(over: Partial<TestersDeps> & { testerIds?: string[] } = {}) {
  const writes: string[] = []
  const sent: unknown[][] = []
  const reads: string[] = []
  const fetchCalls: string[] = []
  const deps: TestersDeps = {
    now: NOON, dry: true,
    readNextFixture: async () => { reads.push('fixture'); return { data: [fixture()], error: false } },
    readTesterHashes: async () => { reads.push('testers'); return { data: await Promise.all((over.testerIds ?? [U.testA, U.testB]).map(sha)), error: false } },
    readTokenProfiles: async () => { reads.push('profiles'); return { data: profiles, error: false } },
    sha256Hex: sha,
    send: async (m) => { sent.push(m); return okSend },
    ...over,
  }
  return { deps: recording(deps, writes), writes, sent, reads, fetchCalls }
}

const LEAKS = [
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i, /[\w.+-]+@[\w-]+\.[\w.]+/, /[0-9a-f]{64}/i, /Expo(nent)?PushToken/,
]
function assertClean(label: string, body: unknown) {
  const s = JSON.stringify(body)
  for (const re of LEAKS) assert(!re.test(s), `${label}: body matches ${re}: ${s.slice(0, 200)}`)
}

Deno.test('dry never calls send or fetch, previews every message, counts only', async () => {
  const h = harness()
  const realFetch = globalThis.fetch
  globalThis.fetch = () => { h.fetchCalls.push('fetch'); throw new Error('fetch in dry') }
  try {
    const r = await runTesters(h.deps)
    assertEquals(r.status, 200)
    assertEquals(h.sent.length, 0)
    assertEquals(h.fetchCalls.length, 0)
    const b = r.body as Record<string, unknown> & { previews: { label: string; language: string; title: string; body: string }[] }
    assertEquals(b.outcome, 'dry')
    assertEquals(b.ok, true)
    assertEquals([b.testers_listed, b.testers_matched, b.tokens, b.quiet_now], [2, 2, 2, false])
    assertEquals(b.fixture, { home: 'Cetinkaya SK', away: 'Yenicami', kickoff_local: '2026-12-13 15:00' })
    assertEquals(b.previews.length, 4)
    assertEquals(b.previews.map(p => p.label), ['tester A', 'tester A', 'tester B', 'tester B'])
    assertEquals(b.previews.map(p => p.language), ['Turkish', 'Turkish', 'English', 'English'])
    assert(b.previews.every(p => p.title.startsWith('[test] ')))
    assertClean('dry', r.body)
  } finally { globalThis.fetch = realFetch }
})

Deno.test('apply sends exactly the previewed messages, only to order_testers tokens', async () => {
  const dry = await runTesters(harness().deps)
  const h = harness({ dry: false })
  const r = await runTesters(h.deps)
  assertEquals(r.status, 200)
  assertEquals(h.sent.length, 1)
  const msgs = h.sent[0] as { to: string; title: string; body: string }[]
  assertEquals(msgs.length, 4)
  assertEquals([...new Set(msgs.map(m => m.to))].sort(), [TOK.a, TOK.b].sort())
  assert(!msgs.some(m => m.to === TOK.c), 'a non-tester token was sent to')
  const previews = (dry.body as { previews: { title: string; body: string }[] }).previews
  assertEquals(msgs.map(m => [m.title, m.body]), previews.map(p => [p.title, p.body]))
  assertEquals(r.body, { ok: true, outcome: 'testers_sent', testers_listed: 2, testers_matched: 2, tokens: 2, push_attempted: 4, push_ok: 4, push_errors: 0, error_kinds: {} })
  assertClean('apply', r.body)
  assertEquals(h.writes, [])
})

Deno.test('a tester who shares a token with a non-tester still gets ONE push, and the non-tester none', async () => {
  const h = harness({ dry: false, testerIds: [U.other1] })
  const r = await runTesters(h.deps)
  assertEquals(r.status, 200)
  const msgs = h.sent[0] as { to: string }[]
  assertEquals(msgs.length, 2)
  assertEquals(new Set(msgs.map(m => m.to)), new Set([TOK.c]))
  assertEquals((r.body as { testers_matched: number }).testers_matched, 1)
})

Deno.test('quiet hours: apply refused at 22:30 and 07:59, before any read or send; allowed at 08:00 and 22:29', async () => {
  for (const [iso, refused] of [['2026-12-11T20:30:00Z', true], ['2026-12-11T05:59:00Z', true], ['2026-12-11T06:00:00Z', false], ['2026-12-11T20:29:00Z', false]] as const) {
    const h = harness({ dry: false, now: at(iso) })
    const r = await runTesters(h.deps)
    if (refused) {
      assertEquals(r.status, 409, iso)
      assertEquals(r.body, { ok: false, outcome: 'quiet_hours', send_window: '08:00-22:30 Asia/Famagusta' })
      assertEquals(h.reads, [], `${iso}: read before refusing`)
      assertEquals(h.sent.length, 0, iso)
    } else {
      assertEquals(r.status, 200, iso)
      assertEquals(h.sent.length, 1, iso)
    }
  }
})

Deno.test('dry in quiet hours still runs, says quiet_now, sends nothing', async () => {
  const h = harness({ now: at('2026-12-11T20:30:00Z') })
  const r = await runTesters(h.deps)
  assertEquals(r.status, 200)
  assertEquals((r.body as { quiet_now: boolean }).quiet_now, true)
  assertEquals((r.body as { outcome: string }).outcome, 'dry')
  assertEquals(h.sent.length, 0)
})

Deno.test('read errors answer a fixed word, never the error text', async () => {
  const cases: [string, Partial<TestersDeps>, number][] = [
    ['fixtures_query_failed', { readNextFixture: async () => ({ data: [], error: true }) }, 500],
    ['testers_query_failed', { readTesterHashes: async () => ({ data: [], error: true }) }, 500],
    ['profiles_query_failed', { readTokenProfiles: async () => ({ data: [], error: true }) }, 500],
  ]
  for (const [word, over, status] of cases) {
    const h = harness({ dry: false, ...over })
    const r = await runTesters(h.deps)
    assertEquals(r.status, status, word)
    assertEquals(r.body, { ok: false, outcome: word })
    assertEquals(h.sent.length, 0, word)
    assertClean(word, r.body)
  }
})

Deno.test('no fixture (none, or only a TBD kick-off) = 404 no_fixture', async () => {
  for (const data of [[], [fixture({ match_local: '2026-12-13 00:00' })]]) {
    const h = harness({ readNextFixture: async () => ({ data, error: false }) })
    const r = await runTesters(h.deps)
    assertEquals([r.status, r.body], [404, { ok: false, outcome: 'no_fixture' }])
  }
})

Deno.test('zero testers, or testers with no token: nothing_due, nothing sent, dry or apply', async () => {
  for (const dry of [true, false]) {
    for (const testerIds of [[], [U.testA, U.testB].map(id => id.replace('3f2a7c1e', 'ffffffff'))]) {
      const h = harness({ dry, testerIds })
      const r = await runTesters(h.deps)
      assertEquals(r.status, 200)
      assertEquals((r.body as { outcome: string }).outcome, 'nothing_due')
      assertEquals(h.sent.length, 0)
      assertClean('nothing_due', r.body)
    }
  }
})

Deno.test('push failure: 502, push_failed, error kinds are the errorKind vocabulary only', async () => {
  const bad: GroupsResult = { ok: 0, errors: 4, kinds: { http_503: 3, 'ExponentPushToken[ZZZZZZZZZZZZZZZZZZZZZZ]': 1 }, groupsAccepted: 0, groupsFailed: 1, okTicketIds: [] }
  const h = harness({ dry: false, send: async () => bad })
  const r = await runTesters(h.deps)
  assertEquals(r.status, 502)
  const b = r.body as { ok: boolean; outcome: string; error_kinds: Record<string, number> }
  assertEquals([b.ok, b.outcome], [false, 'push_failed'])
  assertEquals(b.error_kinds, { http_503: 3, other: 1 })
  assertClean('push_failed', r.body)
})

Deno.test('parseTestersBody: dry is the default, only booleans count, stray keys are ignored', () => {
  assertEquals(parseTestersBody({ testers_only: true }), { testersOnly: true, dry: true })
  assertEquals(parseTestersBody({ testers_only: true, dry: true }), { testersOnly: true, dry: true })
  assertEquals(parseTestersBody({ testers_only: true, dry: false }), { testersOnly: true, dry: false })
  assertEquals(parseTestersBody({ testers_only: true, dry: false, to: 'ExponentPushToken[x]', user_id: U.other1, push_token: 't', recipients: [U.other1] }), { testersOnly: true, dry: false })
  for (const dry of ['false', 1, 0, null, 'true', [], {}]) {
    assertEquals(parseTestersBody({ testers_only: true, dry }), { testersOnly: true, bad: 'bad_dry' }, JSON.stringify(dry))
  }
  for (const j of [null, undefined, 'x', 5, [], {}, { testers_only: 'true' }, { testers_only: 1 }, { testers_only: false, dry: 'x' }]) {
    assertEquals(parseTestersBody(j), { testersOnly: false }, JSON.stringify(j))
  }
})

Deno.test('testersResponse: status kept, caller label added, body still clean', async () => {
  const r = await runTesters(harness().deps)
  const res = testersResponse(r, 'service_role')
  assertEquals(res.status, 200)
  const j = await res.json()
  assertEquals(j.caller, 'service_role')
  assertEquals(j.outcome, 'dry')
  assertClean('response', j)
})

Deno.test('positive control: the deps recorder records a touch outside the declared deps', () => {
  const writes: string[] = []
  const d = recording(harness().deps, writes) as TestersDeps & { writeRun?: unknown }
  void d.now
  assertEquals(writes, [])
  void d.writeRun
  assertEquals(writes, ['writeRun'])
})

Deno.test('badDryAnswer: 400, fixed word only', () => {
  assertEquals(badDryAnswer(), { status: 400, body: { ok: false, outcome: 'bad_dry' } })
})
