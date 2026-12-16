// Match pushes go to customer and admin accounts only (Berke, 2026-12-15). A partner account that followed as a customer is skipped on
// the server too, so it holds before the app opens.
// deno test --allow-read supabase/functions/ktff-follow-push/role_scope_test.ts
import { assert, assertEquals } from 'https://deno.land/std@0.177.0/testing/asserts.ts'
import { canGetMatchPush, plan, skipOtherRoles, type FixtureRow, type LedgerRow, type MatchFollow, type TeamFollow } from './plan.ts'

const T0 = '2026-12-01T10:00:00Z'
const team = (user_id: string): TeamFollow => ({ user_id, team_id: 10, league_id: 1, created_at: T0 })
const match = (user_id: string): MatchFollow => ({ user_id, match_id: 1, created_at: T0 })
const ledger = (user_id: string): LedgerRow => ({
  user_id, match_id: 1, kind: 'result', announced_kickoff_at: null, re_reminded: false, sent_home_score: '1', sent_away_score: '0', correction_noted: false,
})
const fixture = (o: Partial<FixtureRow> = {}): FixtureRow => ({
  match_id: 1, league_id: 1, week: 5, home_team_id: 10, away_team_id: 20, home_team_tr: 'A', home_team_en: 'A', away_team_tr: 'B', away_team_en: 'B',
  home_score: null, away_score: null, match_local: '2026-12-12 15:00', kickoff_at: '2026-12-12T13:00:00Z', scored_at: null, ...o,
})
const roles = new Map<string, string | null>([['cust', 'customer'], ['adm', 'admin'], ['prov', 'provider'], ['agent', 'estate_agent'], ['nul', null]])
const everyone = ['cust', 'adm', 'prov', 'agent', 'nul', 'missing']

Deno.test('only customer and admin can get a match push', () => {
  assertEquals(['customer', 'admin'].map(canGetMatchPush), [true, true])
  for (const r of ['provider', 'estate_agent', 'organizer', 'home_service_provider', 'insurance_provider', 'future', '', null, undefined]) assert(!canGetMatchPush(r), String(r))
})

Deno.test('reminder: partner followers by team or by match are not planned; customer and admin are', () => {
  const s = skipOtherRoles({ teamFollows: everyone.map(team), matchFollows: everyone.map(match), ledger: [] }, roles)
  const p = plan({ now: new Date('2026-12-12T11:55:00Z'), fixtures: [fixture()], singleLeagueTeams: new Set(), pushOff: new Set(), ...s })
  assertEquals(p.candidates.map(c => c.userId).sort(), ['adm', 'cust'])
})

Deno.test('result: same rule, and a partner ledger row is not touched by a corrected score', () => {
  const scored = fixture({ home_score: '2', away_score: '0', scored_at: '2026-12-12T15:00:00Z' })
  const run = (l: LedgerRow[]) => plan({
    now: new Date('2026-12-12T15:10:00Z'), fixtures: [scored], singleLeagueTeams: new Set(), pushOff: new Set(),
    ...skipOtherRoles({ teamFollows: everyone.map(team), matchFollows: [], ledger: l }, roles),
  })
  assertEquals(run([]).candidates.map(c => c.userId).sort(), ['adm', 'cust'])
  assertEquals(run(['cust', 'prov'].map(ledger)).corrections.map(c => c.userId), ['cust'])
})

Deno.test('the sender applies the rule before planning, in the testers path too, and a failed role read stops the run', async () => {
  const src = await Deno.readTextFile(new URL('./index.ts', import.meta.url))
  const read = src.indexOf("from('profiles').select('id, role')"), skip = src.indexOf('skipOtherRoles({'), planned = src.indexOf('const planned = plan(')
  assert(read > 0 && skip > read && planned > skip, `order: ${read} ${skip} ${planned}`)
  assert(/plan\(\{ now, fixtures, \.\.\.allowed,/.test(src), 'plan() must take the filtered rows')
  assert(/if \(error\) \{\s+await finish\('profiles_query_failed'/.test(src.slice(read, skip)), 'a failed role read must end the run')
  const testers = src.slice(src.indexOf('readTokenProfiles'), src.indexOf('send: (messages)'))
  assert(testers.includes(".in('role', MATCH_PUSH_ROLES)"), 'testers path')
})
