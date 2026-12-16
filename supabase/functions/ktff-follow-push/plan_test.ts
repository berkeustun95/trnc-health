import { assertEquals } from 'https://deno.land/std@0.177.0/testing/asserts.ts'
import {
  bundle, emptyClaimOutcome, hasScore, isQuiet, isTbd, plan, realKickoff, splitByToken,
  type Candidate, type FixtureRow, type LedgerRow, type MatchFollow, type PlanInput, type TeamFollow,
} from './plan.ts'

// Winter in Famagusta is UTC+2: 15:00 local = 13:00Z.
const U1 = 'u1', U2 = 'u2', U3 = 'u3'
const fx = (o: Partial<FixtureRow> = {}): FixtureRow => ({
  match_id: 1, league_id: 1, week: 5, home_team_id: 10, away_team_id: 20,
  home_team_tr: 'Çetinkaya', home_team_en: 'Cetinkaya', away_team_tr: 'Yenicami', away_team_en: 'Yenicami',
  home_score: null, away_score: null, match_local: '2026-12-12 15:00', kickoff_at: '2026-12-12T13:00:00Z', scored_at: null, ...o,
})
const tf = (user_id: string, team_id: number, created_at = '2026-12-01T10:00:00Z', league_id = 1): TeamFollow => ({ user_id, team_id, league_id, created_at })
const mf = (user_id: string, match_id: number, created_at = '2026-12-01T10:00:00Z'): MatchFollow => ({ user_id, match_id, created_at })
const led = (o: Partial<LedgerRow>): LedgerRow => ({
  user_id: U1, match_id: 1, kind: 'reminder', announced_kickoff_at: '2026-12-12T13:00:00Z', re_reminded: false,
  sent_home_score: null, sent_away_score: null, correction_noted: false, ...o,
})
const at = (iso: string) => new Date(iso)
const input = (o: Partial<PlanInput>): PlanInput => ({
  now: at('2026-12-12T11:55:00Z'), fixtures: [fx()], teamFollows: [], singleLeagueTeams: new Set(), matchFollows: [], pushOff: new Set(), ledger: [], ...o,
})
const shape = (cs: Candidate[]) => cs.map(c => `${c.userId}:${c.matchId}:${c.type}`).sort()

Deno.test('reminder: a team follower 65 minutes before kick-off gets one', () => {
  assertEquals(shape(plan(input({ teamFollows: [tf(U1, 10)] })).candidates), ['u1:1:first'])
})

Deno.test('ONE PUSH PER MATCH PER PERSON: following both teams AND the match is a single candidate', () => {
  const p = plan(input({ teamFollows: [tf(U1, 10), tf(U1, 20)], matchFollows: [mf(U1, 1)] }))
  assertEquals(shape(p.candidates), ['u1:1:first'])
})

Deno.test('ONE PUSH PER MATCH PER PERSON: the same for the result', () => {
  const f = fx({ home_score: '2', away_score: '1', scored_at: '2026-12-12T15:30:00Z' })
  const p = plan(input({ now: at('2026-12-12T16:00:00Z'), fixtures: [f], teamFollows: [tf(U1, 10), tf(U1, 20)], matchFollows: [mf(U1, 1)] }))
  assertEquals(shape(p.candidates), ['u1:1:result'])
})

Deno.test('window: 15 to 75 minutes ahead, both ends included; 14 and 76 are outside', () => {
  const run = (isoNow: string) => plan(input({ now: at(isoNow), teamFollows: [tf(U1, 10)] })).candidates.length
  assertEquals(run('2026-12-12T11:45:00Z'), 1)   // 75 min
  assertEquals(run('2026-12-12T11:44:00Z'), 0)   // 76 min
  assertEquals(run('2026-12-12T12:45:00Z'), 1)   // 15 min
  assertEquals(run('2026-12-12T12:46:00Z'), 0)   // 14 min
})

Deno.test('a follow made after kick-off minus 60 minutes gets no reminder; exactly at it does', () => {
  const run = (created: string) => plan(input({ now: at('2026-12-12T12:10:00Z'), teamFollows: [tf(U1, 10, created)] })).candidates.length
  assertEquals(run('2026-12-12T12:00:00Z'), 1)   // 13:00Z - 60 min
  assertEquals(run('2026-12-12T12:01:00Z'), 0)
})

Deno.test('00:00 (time not fixed) and no kick-off: no reminder; a real time later: the normal rule', () => {
  const tbd = fx({ match_local: '2026-12-12 00:00', kickoff_at: '2026-12-11T22:00:00Z' })
  assertEquals(isTbd(tbd), true)
  assertEquals(plan(input({ now: at('2026-12-11T20:55:00Z'), fixtures: [tbd], teamFollows: [tf(U1, 10)] })).candidates.length, 0)
  assertEquals(plan(input({ fixtures: [fx({ kickoff_at: null, match_local: null })], teamFollows: [tf(U1, 10)] })).candidates.length, 0)
  assertEquals(realKickoff(tbd), null)
  assertEquals(plan(input({ fixtures: [fx()], teamFollows: [tf(U1, 10)] })).candidates.length, 1)
})

Deno.test('a scored match gets no reminder', () => {
  const f = fx({ home_score: '1', away_score: '0' })
  assertEquals(plan(input({ fixtures: [f], teamFollows: [tf(U1, 10)] })).candidates.length, 0)
})

Deno.test('a person with the switch off gets nothing; the other follower still does', () => {
  const p = plan(input({ teamFollows: [tf(U1, 10), tf(U2, 10)], pushOff: new Set([U1]) }))
  assertEquals(shape(p.candidates), ['u2:1:first'])
})

Deno.test('a reminder already in the ledger is not sent again', () => {
  assertEquals(plan(input({ teamFollows: [tf(U1, 10)], ledger: [led({})] })).candidates.length, 0)
})

Deno.test('MOVED KICK-OFF: 30+ minutes later and in the window -> exactly one more reminder, then never a third', () => {
  // announced 13:00Z, now moved to 14:00Z (60 min shift); now = 13:00Z-ish so 14:00Z is 60 min ahead
  const moved = fx({ kickoff_at: '2026-12-12T14:00:00Z', match_local: '2026-12-12 16:00' })
  const base = { now: at('2026-12-12T13:00:00Z'), fixtures: [moved], teamFollows: [tf(U1, 10)] }
  const first = plan(input({ ...base, ledger: [led({ announced_kickoff_at: '2026-12-12T13:00:00Z' })] }))
  assertEquals(shape(first.candidates), ['u1:1:moved'])
  assertEquals(first.candidates[0].fromKickoff, '2026-12-12T13:00:00Z')
  // after the second reminder the ledger says re_reminded = true with the NEW time: nothing more, even if it moves again
  const second = plan(input({ ...base, ledger: [led({ announced_kickoff_at: '2026-12-12T14:00:00Z', re_reminded: true })] }))
  assertEquals(second.candidates.length, 0)
  const moveAgain = plan(input({ ...base, fixtures: [fx({ kickoff_at: '2026-12-12T14:40:00Z', match_local: '2026-12-12 16:40' })],
    now: at('2026-12-12T13:40:00Z'), ledger: [led({ announced_kickoff_at: '2026-12-12T14:00:00Z', re_reminded: true })] }))
  assertEquals(moveAgain.candidates.length, 0)
})

Deno.test('moved kick-off: less than 30 minutes is not worth a second push; not yet in the window waits', () => {
  const small = fx({ kickoff_at: '2026-12-12T13:20:00Z', match_local: '2026-12-12 15:20' })
  assertEquals(plan(input({ now: at('2026-12-12T12:15:00Z'), fixtures: [small], teamFollows: [tf(U1, 10)], ledger: [led({})] })).candidates.length, 0)
  const far = fx({ kickoff_at: '2026-12-12T18:00:00Z', match_local: '2026-12-12 20:00' })
  assertEquals(plan(input({ now: at('2026-12-12T12:15:00Z'), fixtures: [far], teamFollows: [tf(U1, 10)], ledger: [led({})] })).candidates.length, 0)
  // ... and when the new time reaches the window, the one extra reminder goes
  assertEquals(plan(input({ now: at('2026-12-12T16:55:00Z'), fixtures: [far], teamFollows: [tf(U1, 10)], ledger: [led({})] })).candidates.length, 1)
})

Deno.test('moved kick-off to 00:00 / no time: nothing', () => {
  const tbd = fx({ kickoff_at: '2026-12-12T22:00:00Z', match_local: '2026-12-13 00:00' })
  assertEquals(plan(input({ now: at('2026-12-12T21:00:00Z'), fixtures: [tbd], teamFollows: [tf(U1, 10)], ledger: [led({})] })).candidates.length, 0)
})

const scored = (o: Partial<FixtureRow> = {}) => fx({ home_score: '2', away_score: '1', scored_at: '2026-12-12T15:30:00Z', ...o })
const resultNow = at('2026-12-12T16:00:00Z')

Deno.test('result: followed before the score, scored 30 min ago, kick-off today -> one result', () => {
  assertEquals(shape(plan(input({ now: resultNow, fixtures: [scored()], teamFollows: [tf(U1, 10)] })).candidates), ['u1:1:result'])
})

Deno.test('FOLLOW AFTER THE SCORE: no result (team follow and match follow, exactly at scored_at too)', () => {
  const run = (t: TeamFollow[], m: MatchFollow[]) => plan(input({ now: resultNow, fixtures: [scored()], teamFollows: t, matchFollows: m })).candidates.length
  assertEquals(run([tf(U1, 10, '2026-12-12T15:45:00Z')], []), 0)
  assertEquals(run([], [mf(U1, 1, '2026-12-12T15:45:00Z')]), 0)
  assertEquals(run([tf(U1, 10, '2026-12-12T15:30:00Z')], []), 0)   // exactly at scored_at is not BEFORE
  assertEquals(run([tf(U1, 10, '2026-12-12T15:29:59Z')], []), 1)
  // one early route is enough: followed the match yesterday, the team after the score
  assertEquals(run([tf(U1, 10, '2026-12-12T15:45:00Z')], [mf(U1, 1)]), 1)
})

Deno.test('OLD OR RE-WRITTEN SCORE: no scored_at (undatable) or scored_at older than 24 h or kick-off older than 3 days -> no result', () => {
  const run = (f: FixtureRow, now = resultNow) => plan(input({ now, fixtures: [f], teamFollows: [tf(U1, 10)] })).candidates.length
  assertEquals(run(scored({ scored_at: null })), 0)
  assertEquals(run(scored({ scored_at: '2026-12-11T15:59:00Z' })), 0)       // 24 h 1 min ago
  assertEquals(run(scored({ scored_at: '2026-12-11T16:01:00Z' })), 1)       // 23 h 59 min ago
  assertEquals(run(scored({ scored_at: '2026-12-12T15:30:00Z', kickoff_at: '2026-12-09T15:59:00Z' })), 0)   // kick-off 3 d 1 min ago
  assertEquals(run(scored({ scored_at: '2026-12-12T15:30:00Z', kickoff_at: '2026-12-09T16:01:00Z' })), 1)
  assertEquals(run(scored({ scored_at: '2026-12-12T17:00:00Z' })), 0)       // a scored_at in the future is not trusted
  assertEquals(run(scored({ kickoff_at: null })), 0)
})

Deno.test('result: once per person per match ever; a corrected score is not pushed again but is counted once', () => {
  const sent = led({ kind: 'result', announced_kickoff_at: null, sent_home_score: '1', sent_away_score: '0' })
  const p = plan(input({ now: resultNow, fixtures: [scored()], teamFollows: [tf(U1, 10)], ledger: [sent] }))
  assertEquals(p.candidates.length, 0)
  assertEquals(p.corrections, [{ userId: U1, matchId: 1 }])
  const noted = plan(input({ now: resultNow, fixtures: [scored()], teamFollows: [tf(U1, 10)], ledger: [{ ...sent, correction_noted: true }] }))
  assertEquals(noted.corrections.length, 0)
  const same = plan(input({ now: resultNow, fixtures: [scored()], teamFollows: [tf(U1, 10)], ledger: [{ ...sent, sent_home_score: '2', sent_away_score: '1' }] }))
  assertEquals(same.corrections.length, 0)
})

Deno.test('hasScore: both sides, whitespace is empty', () => {
  assertEquals(hasScore({ home_score: '0', away_score: '0' }), true)
  assertEquals(hasScore({ home_score: '1', away_score: null }), false)
  assertEquals(hasScore({ home_score: ' ', away_score: '1' }), false)
})

Deno.test('QUIET HOURS: 22:30-08:00 Famagusta plans nothing; 22:29 and 08:00 plan normally; summer time counts', () => {
  assertEquals(isQuiet(at('2026-12-12T20:29:00Z')), false)   // 22:29 local (UTC+2)
  assertEquals(isQuiet(at('2026-12-12T20:30:00Z')), true)    // 22:30
  assertEquals(isQuiet(at('2026-12-13T05:59:00Z')), true)    // 07:59
  assertEquals(isQuiet(at('2026-12-13T06:00:00Z')), false)   // 08:00
  assertEquals(isQuiet(at('2027-07-12T04:59:00Z')), true)    // 07:59 local in summer (UTC+3)
  assertEquals(isQuiet(at('2027-07-12T05:00:00Z')), false)   // 08:00 summer
  // a result that arrived at 22:00 is held: at 22:45 nothing; at 08:00 the next day it goes (inside 24 h)
  const f = scored({ scored_at: '2026-12-12T20:00:00Z' })
  const held = plan(input({ now: at('2026-12-12T20:45:00Z'), fixtures: [f], teamFollows: [tf(U1, 10)] }))
  assertEquals([held.quiet, held.candidates.length], [true, 0])
  assertEquals(shape(plan(input({ now: at('2026-12-13T06:00:00Z'), fixtures: [f], teamFollows: [tf(U1, 10)] })).candidates), ['u1:1:result'])
})

Deno.test('COMBINE AT 3+: three results for one person become one push opening the first match; two stay two', () => {
  const fixtures = new Map<number, FixtureRow>([
    [3, fx({ match_id: 3, kickoff_at: '2026-12-12T15:00:00Z', week: 5 })],
    [1, fx({ match_id: 1, kickoff_at: '2026-12-12T13:00:00Z', week: 5 })],
    [2, fx({ match_id: 2, kickoff_at: '2026-12-12T13:00:00Z', week: 5 })],
  ])
  const c = (matchId: number, userId = U1, type: Candidate['type'] = 'result'): Candidate => ({ userId, matchId, type, fromKickoff: null })
  const three = bundle([c(3), c(2), c(1)], fixtures)
  assertEquals(three.length, 1)
  assertEquals([three[0].combined, three[0].matchIds, three[0].kind], [true, [1, 2, 3], 'result'])
  const two = bundle([c(3), c(1)], fixtures)
  assertEquals(two.map(b => [b.combined, b.matchIds]), [[false, [1]], [false, [3]]])
  // different people are bundled separately; different kinds are never mixed
  const mixed = bundle([c(1), c(2), c(3, U2), c(1, U2, 'first'), c(2, U2, 'first'), c(3, U2, 'first')], fixtures)
  assertEquals(mixed.map(b => `${b.userId}:${b.kind}:${b.combined}:${b.matchIds.length}`).sort(), ['u1:result:false:1', 'u1:result:false:1', 'u2:reminder:true:3', 'u2:result:false:1'])
  // a moved single stays marked; a first + moved + first trio is one combined reminder
  assertEquals(bundle([c(1, U1, 'moved')], fixtures)[0].moved, true)
  assertEquals(bundle([c(1, U1, 'first'), c(2, U1, 'moved'), c(3, U1, 'first')], fixtures).map(b => [b.combined, b.moved]), [[true, false]])
})

Deno.test('combine is decided on what was CLAIMED: three planned, one lost to an overlapping run -> two single pushes', () => {
  const fixtures = new Map<number, FixtureRow>([[1, fx({ match_id: 1 })], [2, fx({ match_id: 2 })]])
  const claimed: Candidate[] = [{ userId: U1, matchId: 1, type: 'result', fromKickoff: null }, { userId: U1, matchId: 2, type: 'result', fromKickoff: null }]
  assertEquals(bundle(claimed, fixtures).map(b => b.combined), [false, false])
})

Deno.test('a fixture that is no longer there is dropped from a bundle, not crashed on', () => {
  assertEquals(bundle([{ userId: U1, matchId: 99, type: 'result', fromKickoff: null }], new Map()), [])
})

Deno.test('three followers, a team on only one side, and an unresolved (NULL) side', () => {
  const f = fx({ home_team_id: 10, away_team_id: null })
  const p = plan(input({ fixtures: [f], teamFollows: [tf(U1, 10), tf(U2, 20)], matchFollows: [mf(U3, 1)] }))
  assertEquals(shape(p.candidates), ['u1:1:first', 'u3:1:first'])   // U2 follows the away team, which is unresolved on this row
})

Deno.test('cross-league team id: a follow only matches the league it was made in, unless the id is in one league only', () => {
  // team 10 is followed in league 2; the fixture is league 1 (a different club that shares the id)
  const other = tf(U1, 10, '2026-12-01T10:00:00Z', 2)
  assertEquals(plan(input({ teamFollows: [other], singleLeagueTeams: new Set() })).candidates.length, 0)
  // the same follow in the fixture's own league matches
  assertEquals(plan(input({ teamFollows: [tf(U1, 10, '2026-12-01T10:00:00Z', 1)], singleLeagueTeams: new Set() })).candidates.length, 1)
  // team 10 now exists in exactly one league (it moved from league 2): the old follow still matches
  assertEquals(plan(input({ teamFollows: [other], singleLeagueTeams: new Set([10]) })).candidates.length, 1)
  // two people, same id, different leagues: only the follower of the fixture's league is told
  const p = plan(input({ teamFollows: [tf(U1, 10, '2026-12-01T10:00:00Z', 1), tf(U2, 10, '2026-12-01T10:00:00Z', 2)], singleLeagueTeams: new Set() }))
  assertEquals(shape(p.candidates), ['u1:1:first'])
})

// A bell on a match that has kicked off and has no score yet (20261282): the RESULT push only, never a reminder or a moved reminder.
// Kick-off 15:00 local = 13:00Z; the follow is made at 13:20Z, the score arrives at 15:30Z.
Deno.test('FOLLOW AFTER KICK-OFF, BEFORE THE SCORE: exactly one result, no reminder or moved, at any time before and after the score', () => {
  const late = [mf(U1, 1, '2026-12-12T13:20:00Z')]
  const unscored = fx()
  // while unscored, from 15 minutes before kick-off to long after it: nothing at all (the person was not following 60 min before kick-off)
  for (const iso of ['2026-12-12T12:45:00Z', '2026-12-12T13:25:00Z', '2026-12-12T14:30:00Z']) {
    assertEquals(plan(input({ now: at(iso), fixtures: [unscored], matchFollows: late })).candidates.length, 0, iso)
  }
  // the score arrives: one result, and it is not a reminder type
  const scoredFx = fx({ home_score: '2', away_score: '1', scored_at: '2026-12-12T15:30:00Z' })
  const p = plan(input({ now: at('2026-12-12T16:00:00Z'), fixtures: [scoredFx], matchFollows: late }))
  assertEquals(shape(p.candidates), ['u1:1:result'])
  assertEquals(p.candidates.filter(c => c.type !== 'result').length, 0)
  // the same person as a team follower made after kick-off: the same single result
  assertEquals(shape(plan(input({ now: at('2026-12-12T16:00:00Z'), fixtures: [scoredFx], teamFollows: [tf(U1, 10, '2026-12-12T13:20:00Z')] })).candidates), ['u1:1:result'])
  // the sender's bundle for it is a plain result push for that one match
  const b = bundle(p.candidates, new Map([[1, scoredFx]]))
  assertEquals(b.map(x => `${x.userId}:${x.kind}:${x.combined}:${x.moved}:${x.matchIds.join(',')}`), ['u1:result:false:false:1'])
})

Deno.test('FOLLOW AFTER KICK-OFF: a kick-off later moved is not a moved reminder (no first reminder was ever sent)', () => {
  const moved = fx({ kickoff_at: '2026-12-12T13:40:00Z', match_local: '2026-12-12 15:40' })
  assertEquals(plan(input({ now: at('2026-12-12T12:40:00Z'), fixtures: [moved], matchFollows: [mf(U1, 1, '2026-12-12T13:20:00Z')] })).candidates.length, 0)
})

Deno.test('FOLLOW AFTER THE SCORE (a started match): nothing, ever', () => {
  const scoredFx = fx({ home_score: '2', away_score: '1', scored_at: '2026-12-12T15:30:00Z' })
  for (const created of ['2026-12-12T15:30:00Z', '2026-12-12T15:45:00Z']) {
    for (const iso of ['2026-12-12T16:00:00Z', '2026-12-13T06:00:00Z']) {
      assertEquals(plan(input({ now: at(iso), fixtures: [scoredFx], matchFollows: [mf(U1, 1, created)] })).candidates.length, 0, `${created} / ${iso}`)
    }
  }
  assertEquals(plan(input({ now: at('2026-12-12T16:00:00Z'), fixtures: [scoredFx], matchFollows: [mf(U1, 1, '2026-12-12T15:45:00Z')], teamFollows: [tf(U1, 10, '2026-12-12T15:45:00Z')] })).candidates.length, 0)
})

// ── people with no push token (20261283) ──────────────────────────────────────────────────────────────────────────
const nt = (o: Partial<FixtureRow> = {}) => fx({ home_score: '2', away_score: '1', scored_at: '2026-12-12T15:30:00Z', ...o })
const NOW_RESULT = '2026-12-12T16:00:00Z'

Deno.test('NO TOKEN: a follower with no token is counted (no_token) and the outcome is no_token, not nothing_due', () => {
  const p = plan(input({ now: at(NOW_RESULT), fixtures: [nt()], teamFollows: [tf(U1, 10)] }))
  assertEquals(shape(p.candidates), ['u1:1:result'])
  const s = splitByToken(p.candidates, () => false)
  assertEquals(s.reachable.length, 0)
  assertEquals(s.noTokenUsers, [U1])
  assertEquals(s.marks, [{ userId: U1, matchId: 1, kind: 'result' }])
  assertEquals(emptyClaimOutcome({ claimFailed: 0, reachable: s.reachable.length, noTokenUsers: s.noTokenUsers.length, newMarks: s.marks.length }), 'no_token')
})

Deno.test('NO TOKEN: a person counts once however many matches are skipped; a moved reminder is counted but gets no marker', () => {
  const f2 = nt({ match_id: 2, home_team_id: 10, away_team_id: 30 })
  const p = plan(input({ now: at(NOW_RESULT), fixtures: [nt(), f2], teamFollows: [tf(U1, 10)] }))
  const s = splitByToken(p.candidates, () => false)
  assertEquals(s.noTokenUsers, [U1])
  assertEquals(s.marks.map(m => `${m.matchId}:${m.kind}`).sort(), ['1:result', '2:result'])
  const moved: Candidate[] = [{ userId: U2, matchId: 1, type: 'moved', fromKickoff: '2026-12-12T13:00:00Z' }]
  const sm = splitByToken(moved, () => false)
  assertEquals([sm.noTokenUsers, sm.marks], [[U2], []])
})

Deno.test('NO TOKEN: some reachable, some not: the reachable go out, the others are counted, and an empty claim is NOT no_token', () => {
  const p = plan(input({ now: at(NOW_RESULT), fixtures: [nt()], teamFollows: [tf(U1, 10), tf(U2, 10)] }))
  const s = splitByToken(p.candidates, u => u === U2)
  assertEquals(shape(s.reachable), ['u2:1:result'])
  assertEquals(s.noTokenUsers, [U1])
  // everyone reachable already claimed elsewhere (a race): nothing_due, not no_token
  assertEquals(emptyClaimOutcome({ claimFailed: 0, reachable: 1, noTokenUsers: 1, newMarks: 1 }), 'nothing_due')
  assertEquals(emptyClaimOutcome({ claimFailed: 1, reachable: 0, noTokenUsers: 1, newMarks: 1 }), 'claim_failed')
  assertEquals(emptyClaimOutcome({ claimFailed: 0, reachable: 0, noTokenUsers: 0, newMarks: 0 }), 'nothing_due')
})

Deno.test('NO TOKEN: a token that appears later still gets a result that is still due (and is no longer counted)', () => {
  const fixture = nt()
  const follows = { teamFollows: [tf(U1, 10)] }
  // run 1: no token. Nothing was claimed, so the ledger is unchanged for run 2.
  const first = splitByToken(plan(input({ now: at(NOW_RESULT), fixtures: [fixture], ...follows })).candidates, () => false)
  assertEquals(first.noTokenUsers, [U1])
  // run 2, 20 hours after the score: the token is there; the same result is still planned and reachable.
  const second = plan(input({ now: at('2026-12-13T11:30:00Z'), fixtures: [fixture], ...follows }))
  const s2 = splitByToken(second.candidates, () => true)
  assertEquals(shape(s2.reachable), ['u1:1:result'])
  assertEquals([s2.noTokenUsers, s2.marks], [[], []])
  // run 3, 25 hours after the score: too old, nothing planned (24 h freshness still holds)
  assertEquals(plan(input({ now: at('2026-12-13T16:30:00Z'), fixtures: [fixture], ...follows })).candidates.length, 0)
})

Deno.test('NO TOKEN: a later run with the same (already marked or unmarked-moved) no-token follower ends nothing_due, not no_token', () => {
  // run 1: the marker is NEW -> no_token (the one warning)
  const p = plan(input({ now: at(NOW_RESULT), fixtures: [nt()], teamFollows: [tf(U1, 10)] }))
  const s = splitByToken(p.candidates, () => false)
  assertEquals(emptyClaimOutcome({ claimFailed: 0, reachable: 0, noTokenUsers: s.noTokenUsers.length, newMarks: 1 }), 'no_token')
  // run 2, 15 min later (the reminder gate stays true for the whole window): the same person, the marker already exists -> nothing new
  assertEquals(emptyClaimOutcome({ claimFailed: 0, reachable: 0, noTokenUsers: s.noTokenUsers.length, newMarks: 0 }), 'nothing_due')
  // a moved-kick-off reminder for someone who lost their token gets no marker at all -> never a warning
  const sm = splitByToken([{ userId: U2, matchId: 1, type: 'moved', fromKickoff: '2026-12-12T13:00:00Z' }], () => false)
  assertEquals(emptyClaimOutcome({ claimFailed: 0, reachable: 0, noTokenUsers: sm.noTokenUsers.length, newMarks: sm.marks.length }), 'nothing_due')
  // a failed claim still wins
  assertEquals(emptyClaimOutcome({ claimFailed: 1, reachable: 0, noTokenUsers: 1, newMarks: 0 }), 'claim_failed')
})

// ── the match-only token (20261283): who is reachable, which token and language ────────────────────────────────
import { firstSendPerToken, reachOf } from './plan.ts'

Deno.test('reach: a follower whose ONLY token is the follow-settings token is reachable', () => {
  const r = reachOf(undefined, { push_token: 'ExponentPushToken[settings-only]', push_lang: 'Turkish' })
  assertEquals(r, { token: 'ExponentPushToken[settings-only]', lang: 'Turkish' })
  assertEquals(reachOf({ push_token: null, preferred_language: null }, { push_token: 'ExponentPushToken[settings-only]', push_lang: null }).token, 'ExponentPushToken[settings-only]')
})

Deno.test('reach: the match-only token wins when both exist (the phone that asked for match pushes), language is profile first, then settings, then none', () => {
  const both = reachOf({ push_token: 'ExponentPushToken[profile-tok]', preferred_language: 'German' }, { push_token: 'ExponentPushToken[settings-tok]', push_lang: 'Turkish' })
  assertEquals(both, { token: 'ExponentPushToken[settings-tok]', lang: 'German' })
  assertEquals(reachOf({ push_token: 'ExponentPushToken[profile-tok]', preferred_language: null }, { push_token: '', push_lang: null }).token, 'ExponentPushToken[profile-tok]')
  assertEquals(reachOf({ push_token: 'ExponentPushToken[profile-tok]', preferred_language: null }, { push_token: null, push_lang: 'Greek' }).lang, 'Greek')
  assertEquals(reachOf({ push_token: '', preferred_language: '' }, { push_token: '', push_lang: null }), { token: null, lang: null })
  assertEquals(reachOf(undefined, undefined), { token: null, lang: null })
})

Deno.test('reach: equal tokens in both places are ONE token', () => {
  assertEquals(reachOf({ push_token: 'ExponentPushToken[same-token]', preferred_language: null }, { push_token: 'ExponentPushToken[same-token]', push_lang: null }).token, 'ExponentPushToken[same-token]')
})

Deno.test('a settings-token-only follower is a reachable candidate, a person with no token anywhere is not', () => {
  const p = plan(input({ teamFollows: [tf(U1, 10), tf(U2, 10)] }))
  const s = splitByToken(p.candidates, id => reachOf(undefined, id === U1 ? { push_token: 'ExponentPushToken[settings-only]', push_lang: null } : undefined).token !== null)
  assertEquals(shape(s.reachable), ['u1:1:first'])
  assertEquals(s.noTokenUsers, [U2])
})

Deno.test('unfollowing everything stops match pushes even with a settings token; push_on = false too', () => {
  assertEquals(plan(input({ teamFollows: [], matchFollows: [] })).candidates, [])
  assertEquals(plan(input({ teamFollows: [tf(U1, 10)], pushOff: new Set([U1]) })).candidates, [])
})

// ── safety net: one message per (token, match, kind) per run, whoever the users are ─────────────────────────────
Deno.test('two followers sharing ONE token get ONE message (same match, same kind)', () => {
  const keep = firstSendPerToken([
    { token: 'ExponentPushToken[shared-tok]', kind: 'reminder', matchIds: [1] },
    { token: 'ExponentPushToken[shared-tok]', kind: 'reminder', matchIds: [1] },
  ])
  assertEquals(keep, [true, false])
})

Deno.test('one token, a single and a combined push covering the same match: the second adds nothing new only if fully covered', () => {
  const t = 'ExponentPushToken[shared-tok]'
  assertEquals(firstSendPerToken([{ token: t, kind: 'result', matchIds: [1, 2, 3] }, { token: t, kind: 'result', matchIds: [2] }]), [true, false])
  assertEquals(firstSendPerToken([{ token: t, kind: 'result', matchIds: [2] }, { token: t, kind: 'result', matchIds: [1, 2, 3] }]), [true, true])
})

Deno.test('different tokens, different kinds, different matches are all kept (positive controls)', () => {
  const a = 'ExponentPushToken[token-aaaaa]', b = 'ExponentPushToken[token-bbbbb]'
  assertEquals(firstSendPerToken([
    { token: a, kind: 'reminder', matchIds: [1] }, { token: b, kind: 'reminder', matchIds: [1] },
    { token: a, kind: 'result', matchIds: [1] }, { token: a, kind: 'reminder', matchIds: [2] },
  ]), [true, true, true, true])
})

// ── Data jobs grade: amber whenever this run wrote a NEW no-token marker and nothing really failed (20261283) ─────
import { noTokenWarn } from './plan.ts'

Deno.test('Data jobs: a run that SENT to some people and newly marked others is a warning', () => {
  assertEquals(noTokenWarn('sent', 2), true)
  assertEquals(noTokenWarn('no_token', 1), true)
})

Deno.test('Data jobs: partial and failed sends stay red, never amber', () => {
  for (const o of ['partial', 'push_failed', 'claim_failed', 'profiles_query_failed', 'follows_query_failed', 'fixtures_query_failed']) assertEquals(noTokenWarn(o, 3), false)
})

Deno.test('Data jobs: a repeat run with no new marker stays ok (sent / nothing_due)', () => {
  assertEquals(noTokenWarn('sent', 0), false)
  assertEquals(noTokenWarn('nothing_due', 0), false)
  assertEquals(noTokenWarn('nothing_due', 5), false)
  assertEquals(noTokenWarn('quiet_hours', 5), false)
})

Deno.test('the sender reads the match-only token for everyone due, not only for people whose profile has none', async () => {
  const src = await Deno.readTextFile(new URL('./index.ts', import.meta.url))
  const i = src.indexOf('const settingsTok = new Map'), j = src.indexOf('// From here a person is a Profile', i)
  if (i < 0 || j < 0) throw new Error('anchors moved')
  const block = src.slice(i, j)
  assertEquals(/for \(const ids of chunks\(\[\.\.\.new Set\(planned\.candidates\.map\(c => c\.userId\)\)\], 100\)\)/.test(block), true)
  assertEquals(block.includes('!p.push_token'), false)
})

// Kick-off times can now arrive at any moment before (or after) the match: 00:00 becomes a real time on a later sync (live-scores-ktff next week).
Deno.test('LATE TIME: a real time that replaces 00:00 sends one reminder only 15-75 min before kick-off, never for a started match', () => {
  const late = fx()   // 13:00Z, the row as it is after the sync wrote the real time
  const n = (iso: string) => plan(input({ now: at(iso), fixtures: [late], teamFollows: [tf(U1, 10)], matchFollows: [mf(U1, 1)] })).candidates.length
  assertEquals(['2026-12-12T11:55:00Z', '2026-12-12T12:45:00Z'].map(n), [1, 1])                                                  // control: in time
  assertEquals(['2026-12-12T12:46:00Z', '2026-12-12T13:00:00Z', '2026-12-12T13:01:00Z', '2026-12-12T14:30:00Z'].map(n), [0, 0, 0, 0])   // too late / started
})

Deno.test('LATE TIME: a reminded match that moved to a time already past sends no moved reminder', () => {
  const moved = fx({ match_local: '2026-12-12 14:00', kickoff_at: '2026-12-12T12:00:00Z' })
  const told = [led({ announced_kickoff_at: '2026-12-12T13:00:00Z' })]
  assertEquals(plan(input({ now: at('2026-12-12T12:10:00Z'), fixtures: [moved], teamFollows: [tf(U1, 10)], ledger: told })).candidates.length, 0)
  assertEquals(plan(input({ now: at('2026-12-12T11:30:00Z'), fixtures: [moved], teamFollows: [tf(U1, 10)], ledger: told })).candidates.map(c => c.type), ['moved'])   // control
})
