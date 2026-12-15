// ktff-follow-push: WHO gets WHICH push and WHEN. Pure (no network, no remote imports), so plan_test.ts runs under `deno test`.
// Every wall-clock rule uses the named zone Asia/Famagusta (never a fixed offset). Rules (Berke, 2026-12-10):
//  * reminder: kick-off 15-75 min ahead (the cron ticks every 15 min), only when the follow existed at kick-off minus 60 min;
//    a 00:00 time ("not fixed yet", as screens/LiveScoresScreen.js) or no kick-off sends nothing.
//  * a kick-off moved after a reminder went out: ONE more reminder if the new time differs from the announced one by 30+ min
//    and is inside the window; never a third (the ledger's re_reminded).
//  * result: only for a match the person followed BEFORE scored_at; scored_at within 24 h and kick-off within 3 days; once per
//    person per match ever; a corrected score is never pushed again (counted by the caller).
//  * one push per match per person: following both teams and the match is ONE candidate (ledger key = person, match, kind).
//  * quiet hours 22:30-08:00: nothing is planned (so nothing is claimed); a held result goes at the first run from 08:00.
//  * a due person with no push token is NOT claimed (a token that appears later still gets it while it is fresh); the caller counts them
//    (ktff_follow_runs.no_token), records a marker so the database gate stops calling, and ends the run 'no_token' when nobody was reachable.
//  * 3+ pushes of the same kind for one person in one run become ONE combined push (decided on what was actually claimed).
import { localParts } from '../send-event-reminders/window.ts'

const MIN = 60_000
export const REMINDER_FROM_MIN = 15
export const REMINDER_TO_MIN = 75
export const FOLLOW_BEFORE_MIN = 60
export const MOVED_MIN_SHIFT_MIN = 30
export const RESULT_MAX_AGE_H = 24
export const RESULT_KICKOFF_MAX_DAYS = 3
export const COMBINE_AT = 3
export const QUIET_FROM = { hh: 22, mm: 30 }
export const QUIET_TO = { hh: 8, mm: 0 }

export interface FixtureRow {
  match_id: number
  league_id: number
  week: number
  home_team_id: number | null
  away_team_id: number | null
  home_team_tr: string | null
  home_team_en: string | null
  away_team_tr: string | null
  away_team_en: string | null
  home_score: string | null
  away_score: string | null
  match_local: string | null
  kickoff_at: string | null
  scored_at: string | null
}
export interface TeamFollow { user_id: string; team_id: number; league_id: number; created_at: string }
export interface MatchFollow { user_id: string; match_id: number; created_at: string }
export interface LedgerRow {
  user_id: string
  match_id: number
  kind: 'reminder' | 'result'
  announced_kickoff_at: string | null
  re_reminded: boolean
  sent_home_score: string | null
  sent_away_score: string | null
  correction_noted: boolean
}

export type CandidateType = 'first' | 'moved' | 'result'
export interface Candidate {
  userId: string
  matchId: number
  type: CandidateType
  // 'moved' only: the kick-off the person was told about, which the claim must still find in the ledger
  fromKickoff: string | null
}
export interface Plan {
  quiet: boolean
  candidates: Candidate[]
  // (person, match) ledger result rows whose sent score differs from the stored one and have not been counted yet
  corrections: { userId: string; matchId: number }[]
}
export interface PlanInput {
  now: Date
  fixtures: FixtureRow[]
  teamFollows: TeamFollow[]
  // team ids that ktff_standings holds in exactly ONE league right now: a follow on such a team matches it wherever the fixture is
  // (a team that moved league), because the id cannot mean another club. Any other id only matches inside the league it was followed in.
  singleLeagueTeams: Set<number>
  matchFollows: MatchFollow[]
  pushOff: Set<string>            // people whose switch is off (ktff_follow_settings.push_on = false)
  ledger: LedgerRow[]
}

const present = (s: string | null | undefined) => (s ?? '').trim() !== ''
export const hasScore = (f: Pick<FixtureRow, 'home_score' | 'away_score'>) => present(f.home_score) && present(f.away_score)
// KTFF's "kick-off not fixed yet" placeholder: the same test as the screen (time part 00:00).
export const isTbd = (f: Pick<FixtureRow, 'match_local'>) => /^\d{4}-\d{2}-\d{2} 00:00/.test(f.match_local ?? '')
export const realKickoff = (f: Pick<FixtureRow, 'kickoff_at' | 'match_local'>): number | null => {
  if (!f.kickoff_at || isTbd(f)) return null
  const t = Date.parse(f.kickoff_at)
  return Number.isFinite(t) ? t : null
}

export function isQuiet(now: Date): boolean {
  const l = localParts(now)
  const m = l.hh * 60 + l.mm
  return m >= QUIET_FROM.hh * 60 + QUIET_FROM.mm || m < QUIET_TO.hh * 60 + QUIET_TO.mm
}

// Every follow route of every person on a fixture (a team on either side, or the match itself), earliest first. A person who follows
// both teams AND the match appears several times here; `push` below keeps only the first (the earliest) so it is ONE candidate.
function followRoutes(f: FixtureRow, teamsBy: Map<number, TeamFollow[]>, matchesBy: Map<number, MatchFollow[]>, singleLeagueTeams: Set<number>): [string, number][] {
  const out: [string, number][] = []
  const add = (user: string, createdAt: string) => {
    const t = Date.parse(createdAt)
    if (Number.isFinite(t)) out.push([user, t])
  }
  for (const id of new Set([f.home_team_id, f.away_team_id])) {
    if (id == null) continue
    for (const x of teamsBy.get(id) ?? []) if (x.league_id === f.league_id || singleLeagueTeams.has(x.team_id)) add(x.user_id, x.created_at)
  }
  for (const x of matchesBy.get(f.match_id) ?? []) add(x.user_id, x.created_at)
  return out.sort((x, y) => x[1] - y[1])
}

export function plan(i: PlanInput): Plan {
  const nowMs = i.now.getTime()
  if (isQuiet(i.now)) return { quiet: true, candidates: [], corrections: [] }
  const teamsBy = new Map<number, TeamFollow[]>()
  for (const x of i.teamFollows) { const a = teamsBy.get(x.team_id); if (a) a.push(x); else teamsBy.set(x.team_id, [x]) }
  const matchesBy = new Map<number, MatchFollow[]>()
  for (const x of i.matchFollows) { const a = matchesBy.get(x.match_id); if (a) a.push(x); else matchesBy.set(x.match_id, [x]) }
  const ledger = new Map<string, LedgerRow>()
  for (const r of i.ledger) ledger.set(`${r.user_id}|${r.match_id}|${r.kind}`, r)

  const candidates: Candidate[] = []
  const corrections: { userId: string; matchId: number }[] = []
  const seen = new Set<string>()
  const push = (c: Candidate) => {
    const key = `${c.userId}|${c.matchId}|${c.type === 'result' ? 'result' : 'reminder'}`
    if (seen.has(key)) return            // one push per match per person, whatever the route
    seen.add(key)
    candidates.push(c)
  }

  for (const f of i.fixtures) {
    const followers = followRoutes(f, teamsBy, matchesBy, i.singleLeagueTeams)
    if (!followers.length) continue

    // ── reminder / moved reminder ─────────────────────────────────────────────────────────────────────────
    const kick = realKickoff(f)
    if (kick !== null && !hasScore(f)) {
      const ahead = (kick - nowMs) / MIN
      if (ahead >= REMINDER_FROM_MIN && ahead <= REMINDER_TO_MIN) {
        for (const [user, at] of followers) {
          if (i.pushOff.has(user)) continue
          const sent = ledger.get(`${user}|${f.match_id}|reminder`)
          if (!sent) {
            if (at <= kick - FOLLOW_BEFORE_MIN * MIN) push({ userId: user, matchId: f.match_id, type: 'first', fromKickoff: null })
          } else if (!sent.re_reminded && sent.announced_kickoff_at) {
            const told = Date.parse(sent.announced_kickoff_at)
            if (Number.isFinite(told) && Math.abs(kick - told) >= MOVED_MIN_SHIFT_MIN * MIN) {
              push({ userId: user, matchId: f.match_id, type: 'moved', fromKickoff: sent.announced_kickoff_at })
            }
          }
        }
      }
    }

    // ── result ────────────────────────────────────────────────────────────────────────────────────────────
    if (hasScore(f) && f.scored_at && f.kickoff_at) {
      const scoredMs = Date.parse(f.scored_at)
      const kickMs = Date.parse(f.kickoff_at)
      const fresh = Number.isFinite(scoredMs) && scoredMs <= nowMs && nowMs - scoredMs <= RESULT_MAX_AGE_H * 3600_000
      const recentMatch = Number.isFinite(kickMs) && nowMs - kickMs <= RESULT_KICKOFF_MAX_DAYS * 86400_000
      if (fresh && recentMatch) {
        for (const [user, at] of followers) {
          if (i.pushOff.has(user)) continue
          if (at >= scoredMs) continue                   // followed AFTER the score arrived
          if (ledger.has(`${user}|${f.match_id}|result`)) continue
          push({ userId: user, matchId: f.match_id, type: 'result', fromKickoff: null })
        }
      }
    }
  }

  // ── corrections: a result already sent whose score is not the stored one (counted once, never pushed) ──
  const byMatch = new Map(i.fixtures.map(f => [f.match_id, f]))
  for (const r of i.ledger) {
    if (r.kind !== 'result' || r.correction_noted) continue
    const f = byMatch.get(r.match_id)
    if (!f || !hasScore(f)) continue
    if (r.sent_home_score !== f.home_score || r.sent_away_score !== f.away_score) corrections.push({ userId: r.user_id, matchId: r.match_id })
  }
  return { quiet: false, candidates, corrections }
}

// ── bundling, on what was actually claimed ──────────────────────────────────────────────────────────────────────
export interface Bundle {
  userId: string
  kind: 'reminder' | 'result'
  matchIds: number[]            // sorted by kick-off, then match id; [0] is the match the tap opens
  combined: boolean
  moved: boolean                // a single moved-kick-off reminder
}
const order = (a: FixtureRow, b: FixtureRow) =>
  (Date.parse(a.kickoff_at ?? '') || 0) - (Date.parse(b.kickoff_at ?? '') || 0) || a.match_id - b.match_id

export function bundle(claimed: Candidate[], fixtures: Map<number, FixtureRow>): Bundle[] {
  const groups = new Map<string, { userId: string; kind: 'reminder' | 'result'; items: Candidate[] }>()
  for (const c of claimed) {
    if (!fixtures.has(c.matchId)) continue
    const kind = c.type === 'result' ? 'result' : 'reminder'
    const key = `${c.userId}|${kind}`
    const g = groups.get(key) ?? { userId: c.userId, kind, items: [] }
    g.items.push(c)
    groups.set(key, g)
  }
  const out: Bundle[] = []
  for (const g of groups.values()) {
    const items = [...g.items].sort((a, b) => order(fixtures.get(a.matchId)!, fixtures.get(b.matchId)!))
    if (items.length >= COMBINE_AT) {
      out.push({ userId: g.userId, kind: g.kind, matchIds: items.map(c => c.matchId), combined: true, moved: false })
    } else {
      for (const c of items) out.push({ userId: g.userId, kind: g.kind, matchIds: [c.matchId], combined: false, moved: c.type === 'moved' })
    }
  }
  return out
}

// ── who can be reached, and with which token (20261283) ─────────────────────────────────────────────────────────
// A follower is reachable with profiles.push_token OR their own ktff_follow_settings.push_token (the match-only token of a person who said
// "Şimdi değil" to notifications). The match-only token wins when both exist: it is the phone that asked for match pushes, and every signed-in launch with a follow saves it again; an empty string is no token. Language: profile first, then the
// settings language, else null (messages.ts picks its fallback). Duty, Friday, event reminders and admin push never see the settings token.
export interface ProfileReach { push_token: string | null; preferred_language: string | null }
export interface SettingsReach { push_token: string | null; push_lang: string | null }
export function reachOf(profile: ProfileReach | undefined, settings: SettingsReach | undefined): { token: string | null; lang: string | null } {
  return {
    token: settings?.push_token || profile?.push_token || null,
    lang: profile?.preferred_language || settings?.push_lang || null,
  }
}

// Safety net: ONE message per (token, match, kind) per run, whoever the users are (a guest and the account it signed into, or two accounts on one
// phone can hold the same token). Every user's ledger row is still claimed; only the Expo message is skipped. A push is dropped only when every
// match it covers was already sent to that token as that kind; a combined push that adds a new match still goes. Returns keep-flags in input order.
export function firstSendPerToken(items: { token: string; kind: 'reminder' | 'result'; matchIds: number[] }[]): boolean[] {
  const seen = new Set<string>()
  return items.map(it => {
    const keys = it.matchIds.map(m => `${it.token}|${it.kind}|${m}`)
    const keep = keys.some(k => !seen.has(k))
    for (const k of keys) seen.add(k)
    return keep
  })
}

// ── customer and admin accounts only (Berke, 2026-12-15) ────────────────────────────────────────────────────────
// Someone who followed as a customer and later became a partner account cannot open Canlı Skor to unfollow, so the sender skips them: no push,
// no claim, no no-token marker, no correction. An unknown or missing role is skipped too. Same rule in the app: canGetMatchPush, utils/ktffFollow.js.
export const MATCH_PUSH_ROLES = ['customer', 'admin']
export const canGetMatchPush = (role: string | null | undefined): boolean => role != null && MATCH_PUSH_ROLES.includes(role)
interface FollowRows { teamFollows: TeamFollow[]; matchFollows: MatchFollow[]; ledger: LedgerRow[] }
export function skipOtherRoles(rows: FollowRows, roles: Map<string, string | null>): FollowRows {
  const ok = (r: { user_id: string }) => canGetMatchPush(roles.get(r.user_id))
  return { teamFollows: rows.teamFollows.filter(ok), matchFollows: rows.matchFollows.filter(ok), ledger: rows.ledger.filter(ok) }
}

// ── people with no push token (20261283) ────────────────────────────────────────────────────────────────────────
export interface NoTokenMark { userId: string; matchId: number; kind: 'reminder' | 'result' }
export interface TokenSplit { reachable: Candidate[]; noTokenUsers: string[]; marks: NoTokenMark[] }

export function splitByToken(candidates: Candidate[], hasToken: (userId: string) => boolean): TokenSplit {
  const reachable: Candidate[] = []
  const noTokenUsers = new Set<string>()
  const marks = new Map<string, NoTokenMark>()
  for (const c of candidates) {
    if (hasToken(c.userId)) { reachable.push(c); continue }
    noTokenUsers.add(c.userId)
    // A moved-kick-off reminder belongs to a person who HAD a token when the first reminder went out; the gate never waits on it.
    if (c.type === 'moved') continue
    const kind = c.type === 'result' ? 'result' : 'reminder'
    marks.set(`${c.userId}|${c.matchId}|${kind}`, { userId: c.userId, matchId: c.matchId, kind })
  }
  return { reachable, noTokenUsers: [...noTokenUsers], marks: [...marks.values()] }
}

// Data jobs grade (20261283): amber when this run wrote at least one NEW no-token marker and nothing really failed: a run that sent to some people
// and newly marked others ('sent'), or reached nobody ('no_token'). Partial / failed sends and every query or claim failure stay red; a repeat run with
// no new marker stays ok.
export const noTokenWarn = (outcome: string, newMarks: number): boolean => newMarks > 0 && (outcome === 'sent' || outcome === 'no_token')

// What a run with nothing claimed ends as. no_token only when someone was due, NOBODY could be reached AND this run wrote at least one NEW
// marker (the reminder gate stays true for the whole 15-75 min window, so later runs meet the same already-marked person: nothing_due, not
// another red Data jobs run; a race that lost every claim is nothing_due too); a failed claim always wins.
export type EmptyClaimOutcome = 'claim_failed' | 'no_token' | 'nothing_due'
export function emptyClaimOutcome(i: { claimFailed: number; reachable: number; noTokenUsers: number; newMarks: number }): EmptyClaimOutcome {
  if (i.claimFailed > 0) return 'claim_failed'
  return i.reachable === 0 && i.noTokenUsers > 0 && i.newMarks > 0 ? 'no_token' : 'nothing_due'
}
