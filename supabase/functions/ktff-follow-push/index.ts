// ktff-follow-push — Canlı Skor follow pushes: a reminder about 1 hour before kick-off and the KTFF result, from OUR stored KTFF data only
// (20261275; the app UI for following ships separately behind its own flag). PUSH ONLY: no notifications row, no utils/notificationRoute.js.
//
// Called every 15 minutes by pg_cron (ktff-follow-push, 11,26,41,56), ONLY when public.ktff_follow_due() says so. Every rule (windows, the
// moved-kick-off reminder, result freshness, quiet hours 22:30-08:00, combining 3+) is in plan.ts; what it says (9 languages) in messages.ts.
// Each push is CLAIMED first: INSERT ... ON CONFLICT DO NOTHING into ktff_follow_sends (PK person, match, kind), and only the rows that
// came back are sent, so a retry, an overlapping run or a person who follows both teams AND the match can never get it twice. A failed
// send is not retried. A moved kick-off is claimed by a compare-and-swap UPDATE (re_reminded false -> true, announced time unchanged).
// A corrected score is NEVER pushed again; the run only counts it (ktff_follow_runs.corrections, once per ledger row).
// CALLER: the cron's Vault key ('role'), the runtime key ('exact'), or an sb_secret_ key the database accepts as service_role ('secret', ktff-test-push workflow). 'role' is sound only while verify_jwt stays true (deploy-config.json).
// The gate comes before the body is read and before the run row: a refused call leaves nothing. Then the Data jobs switch
// ('ktff-follow-push'): a paused job returns before anything is read. POST {"testers_only": true, "dry": <bool>} (testers.ts) sends a sample
// reminder and result for the next real fixture to the accounts in order_testers ONLY (uid_sha256, as send-weekend-digest). dry defaults to TRUE.
// It runs right after the caller gate and writes NOTHING: no ktff_follow_runs row, no Data jobs record, no ledger or settings row, no id logged,
// so a test can never block, mark or mask a real push or the Data jobs watchdog. Apply is refused in quiet hours (22:30-08:00).
import { serve } from 'https://deno.land/std@0.177.0/http/server.ts'
import { serviceCaller, secretKeyCaller } from '../_shared/caller-auth.mjs'
import { holdsServiceKey as probeServiceKey } from './secret-probe.ts'
import { dataJobGate, recordDataJobDetail, recordDataJobRun } from '../_shared/data-jobs.mjs'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { lastSignIns, onePerToken, pushOutcome, sendGroups, sharedTokenIds } from '../send-duty-notification/push.ts'
import { hhmm } from '../send-event-reminders/window.ts'
import { badDryAnswer, parseTestersBody, runTesters, testersResponse, type Profile as TesterProfile } from './testers.ts'
import {
  combinedReminderMessage, combinedResultMessage, reminderMessage, resultMessage, type Message,
} from './messages.ts'
import { afterFilter } from './keyset.ts'
import { storeTicketIds } from './ticket-ids.ts'
import {
  bundle, emptyClaimOutcome, firstSendPerToken, isQuiet, MATCH_PUSH_ROLES, noTokenWarn, plan, reachOf, realKickoff, REMINDER_TO_MIN, RESULT_KICKOFF_MAX_DAYS, skipOtherRoles, splitByToken,
  type Bundle, type Candidate, type FixtureRow, type LedgerRow, type MatchFollow, type TeamFollow,
} from './plan.ts'

const JOB = 'ktff-follow-push'
const MAX_ERROR_KINDS = 20
const FIXTURE_COLS = 'match_id, league_id, week, home_team_id, away_team_id, home_team_tr, home_team_en, away_team_tr, away_team_en, home_score, away_score, match_local, kickoff_at, scored_at'

interface Profile { id: string; push_token: string | null; preferred_language: string | null }
interface SettingsToken { user_id: string; push_token: string | null; push_lang: string | null }
type Failed = 'partial' | 'fixtures_query_failed' | 'follows_query_failed' | 'profiles_query_failed' | 'claim_failed' | 'push_failed' | 'no_token'

function reply(ok: boolean, caller: string, outcome: string, status: number) {
  return new Response(JSON.stringify({ ok, caller, outcome }), { status, headers: { 'Content-Type': 'application/json' } })
}

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('')
}

const chunks = <T,>(a: T[], n: number): T[][] => {
  const out: T[][] = []
  for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n))
  return out
}

// Keyset-paged read (PostgREST max-rows would cut a long list at 1000). Ends on the first empty page.
async function readKeyset<T extends Record<string, unknown>>(
  build: (after: string | null) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>, keys: string[],
): Promise<{ rows: T[]; error: string | null }> {
  const rows: T[] = []
  let after: string | null = null
  for (let page = 0; page < 200; page++) {
    const { data, error } = await build(after)
    if (error) return { rows: [], error: error.message }
    if (!data || data.length === 0) return { rows, error: null }
    rows.push(...data)
    after = afterFilter(data[data.length - 1], keys)
  }
  return { rows: [], error: 'gave up after 200 pages' }
}

const holdsServiceKey = (k: string) => probeServiceKey(Deno.env.get('SUPABASE_URL'), k)

serve(async (req) => {
  const authz = req.headers.get('Authorization')
  const caller = await serviceCaller(authz, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')) || await secretKeyCaller(authz, holdsServiceKey)
  if (!caller) {
    console.error('ktff-follow-push: caller refused')
    return new Response(JSON.stringify({ ok: false, error: 'unauthorized' }), { status: 401, headers: { 'Content-Type': 'application/json' } })
  }
  const runStartMs = Date.now()
  const url = Deno.env.get('SUPABASE_URL')!
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  const supabase = createClient(url, key)
  const jobCfg = { url, key, log: (code: string) => console.error(code) }
  let parsed: ReturnType<typeof parseTestersBody> = { testersOnly: false }
  try { parsed = parseTestersBody(await req.json()) } catch { /* empty body = the cron run */ }

  // testers_only: right after the caller gate, before the pause gate and the run row, and with no write capability (testers.ts).
  if (parsed.testersOnly) {
    const flat = (e: { message: string } | null) => e != null
    const out = 'bad' in parsed ? badDryAnswer() : await runTesters({
      now: new Date(), dry: parsed.dry, sha256Hex,
      readNextFixture: async () => {
        const { data, error } = await supabase.from('ktff_fixtures').select(FIXTURE_COLS).gt('kickoff_at', new Date().toISOString()).order('kickoff_at').limit(50)
        return { data: (data ?? []) as FixtureRow[], error: flat(error) }
      },
      readTesterHashes: async () => {
        const { data, error } = await supabase.from('order_testers').select('uid_sha256')
        return { data: ((data ?? []) as { uid_sha256: string }[]).map(t => t.uid_sha256), error: flat(error) }
      },
      readTokenProfiles: async () => {
        const read = await readKeyset<TesterProfile & Record<string, unknown>>((after) => {
          let q = supabase.from('profiles').select('id, push_token, preferred_language').in('role', MATCH_PUSH_ROLES).not('push_token', 'is', null).order('id').limit(1000)
          if (after) q = q.or(after)
          return q
        }, ['id'])
        return { data: read.rows, error: read.error != null }
      },
      send: (messages) => sendGroups(messages, { fetchFn: fetch, runStartMs, diag: { runStartMs, job: 'ktff-follow' } }),
    })
    return testersResponse(out, caller)
  }

  if ((await dataJobGate(jobCfg, JOB)) === 'paused') return reply(true, caller, 'paused', 200)

  let runId: number | null = null
  try {
    const { data } = await supabase.from('ktff_follow_runs').insert({}).select('id').maybeSingle()
    runId = data?.id ?? null
  } catch (_e) { console.error('ktff_follow_runs start threw') }

  const errorKinds: Record<string, number> = Object.create(null)
  const note = (kind: string, n = 1) => {
    const k = kind in errorKinds || Object.keys(errorKinds).length < MAX_ERROR_KINDS ? kind : 'other'
    errorKinds[k] = (errorKinds[k] ?? 0) + n
  }
  let newMarks = 0
  const counts = { reminders: 0, re_reminders: 0, results: 0, combined_pushes: 0, corrections: 0, no_token: 0, push_attempted: 0, push_ok: 0, push_errors: 0 }
  // One exit: the run row, then the Data jobs record. A failed query or claim is a failed run; "nothing due" is a good one; 'no_token'
  // (someone was due, nobody could be reached) and a run that wrote a NEW no-token marker without failing ('sent' + marks) are WARNING runs (amber,
  // with the count, no admin push; 20261283). Partial / failed sends stay red; a repeat run with no new marker stays ok.
  const finish = async (outcome: string, failedClass: Failed | null = null) => {
    if (runId != null) {
      try {
        const { error } = await supabase.from('ktff_follow_runs').update({ ...counts, outcome, error_kinds: errorKinds, finished_at: new Date().toISOString() }).eq('id', runId)
        if (error) console.error('ktff_follow_runs finish failed', error.code)
      } catch (_e) { console.error('ktff_follow_runs finish threw') }
    }
    if (failedClass === 'no_token' || (!failedClass && noTokenWarn(outcome, newMarks))) {
      const runRef = await recordDataJobRun(jobCfg, JOB, 'warning', 'no_token', runStartMs)
      await recordDataJobDetail(jobCfg, runRef, { no_token: counts.no_token })
      return
    }
    await recordDataJobRun(jobCfg, JOB, failedClass ? 'failed' : 'ok', failedClass, runStartMs)
  }

  const now = new Date()
  const nowMs = now.getTime()

  // ── fixtures that can matter now: kick-off from 3 days ago to 75 minutes ahead ─────────────────────────────
  const fixtureRange = (a: Date, b: Date) => supabase.from('ktff_fixtures').select(FIXTURE_COLS, { count: 'exact' })
    .gte('kickoff_at', a.toISOString()).lte('kickoff_at', b.toISOString()).order('kickoff_at').order('match_id').limit(1000)

  if (isQuiet(now)) {
    await finish('quiet_hours')
    return reply(true, caller, 'quiet_hours', 200)
  }

  const fx = await fixtureRange(new Date(nowMs - RESULT_KICKOFF_MAX_DAYS * 86400_000), new Date(nowMs + REMINDER_TO_MIN * 60_000))
  if (fx.error) {
    await finish('fixtures_query_failed', 'fixtures_query_failed')
    return reply(false, caller, 'fixtures_query_failed', 500)
  }
  const fixtures = (fx.data ?? []) as FixtureRow[]
  if (fx.count != null && fx.count > fixtures.length) note('fixtures_truncated')
  if (!fixtures.length) {
    await finish('nothing_due')
    return reply(true, caller, 'nothing_due', 200)
  }

  // ── who follows them ──────────────────────────────────────────────────────────────────────────────────────
  const teamIds = [...new Set(fixtures.flatMap(f => [f.home_team_id, f.away_team_id]).filter((x): x is number => x != null))]
  const matchIds = fixtures.map(f => f.match_id)
  const teamRead = teamIds.length
    ? await readKeyset<TeamFollow & Record<string, unknown>>((after) => {
        let q = supabase.from('ktff_team_follows').select('user_id, team_id, league_id, created_at').in('team_id', teamIds).order('user_id').order('team_id').limit(1000)
        if (after) q = q.or(after)
        return q
      }, ['user_id', 'team_id'])
    : { rows: [] as (TeamFollow & Record<string, unknown>)[], error: null }
  // Which followed team ids KTFF holds in exactly one league right now (the id of a team that moved league still means that team).
  const leagueRead = teamRead.rows.length
    ? await readKeyset<{ team_id: number; league_id: number } & Record<string, unknown>>((after) => {
        let q = supabase.from('ktff_standings').select('team_id, league_id').in('team_id', [...new Set(teamRead.rows.map(r => r.team_id))]).order('team_id').order('league_id').limit(1000)
        if (after) q = q.or(after)
        return q
      }, ['team_id', 'league_id'])
    : { rows: [] as { team_id: number; league_id: number }[], error: null }
  const matchRead = await readKeyset<MatchFollow & Record<string, unknown>>((after) => {
    let q = supabase.from('ktff_match_follows').select('user_id, match_id, created_at').in('match_id', matchIds).order('user_id').order('match_id').limit(1000)
    if (after) q = q.or(after)
    return q
  }, ['user_id', 'match_id'])
  if (teamRead.error || leagueRead.error || matchRead.error) {
    await finish('follows_query_failed', 'follows_query_failed')
    return reply(false, caller, 'follows_query_failed', 500)
  }
  if (!teamRead.rows.length && !matchRead.rows.length) {
    await finish('nothing_due')
    return reply(true, caller, 'nothing_due', 200)
  }
  const leaguesOf = new Map<number, Set<number>>()
  for (const r of leagueRead.rows) { const s = leaguesOf.get(r.team_id); if (s) s.add(r.league_id); else leaguesOf.set(r.team_id, new Set([r.league_id])) }
  const singleLeagueTeams = new Set([...leaguesOf].filter(([, s]) => s.size === 1).map(([id]) => id))
  const followers = [...new Set([...teamRead.rows.map(r => r.user_id), ...matchRead.rows.map(r => r.user_id)])]

  const pushOff = new Set<string>()
  for (const ids of chunks(followers, 100)) {
    const { data, error } = await supabase.from('ktff_follow_settings').select('user_id').eq('push_on', false).in('user_id', ids).limit(100)
    if (error) {
      await finish('follows_query_failed', 'follows_query_failed')
      return reply(false, caller, 'follows_query_failed', 500)
    }
    for (const r of (data ?? []) as { user_id: string }[]) pushOff.add(r.user_id)
  }
  const ledgerRead = await readKeyset<LedgerRow & Record<string, unknown>>((after) => {
    let q = supabase.from('ktff_follow_sends')
      .select('user_id, match_id, kind, announced_kickoff_at, re_reminded, sent_home_score, sent_away_score, correction_noted')
      .in('match_id', matchIds).order('user_id').order('match_id').order('kind').limit(1000)
    if (after) q = q.or(after)
    return q
  }, ['user_id', 'match_id', 'kind'])
  if (ledgerRead.error) {
    await finish('follows_query_failed', 'follows_query_failed')
    return reply(false, caller, 'follows_query_failed', 500)
  }

  // Customer and admin accounts only: everyone else's rows are dropped before anything is planned (plan.ts, skipOtherRoles).
  const roles = new Map<string, string | null>()
  for (const ids of chunks([...new Set([...followers, ...ledgerRead.rows.map(r => r.user_id)])], 100)) {
    const { data, error } = await supabase.from('profiles').select('id, role').in('id', ids).limit(100)
    if (error) {
      await finish('profiles_query_failed', 'profiles_query_failed')
      return reply(false, caller, 'profiles_query_failed', 500)
    }
    for (const p of (data ?? []) as { id: string; role: string | null }[]) roles.set(p.id, p.role)
  }
  const allowed = skipOtherRoles({ teamFollows: teamRead.rows, matchFollows: matchRead.rows, ledger: ledgerRead.rows }, roles)

  const planned = plan({ now, fixtures, ...allowed, singleLeagueTeams, pushOff })

  // ── corrections: counted once per ledger row, never pushed ────────────────────────────────────────────────
  for (const c of planned.corrections) {
    const { data, error } = await supabase.from('ktff_follow_sends').update({ correction_noted: true })
      .eq('user_id', c.userId).eq('match_id', c.matchId).eq('kind', 'result').eq('correction_noted', false).select('match_id')
    if (error) { note('correction_note_failed'); continue }
    counts.corrections += (data ?? []).length
  }

  if (!planned.candidates.length) {
    await finish('nothing_due')
    return reply(true, caller, 'nothing_due', 200)
  }

  // ── profiles first (a failed read must not burn a claim); people with no push token are left unclaimed ─────
  const profiles = new Map<string, Profile>()
  for (const ids of chunks([...new Set(planned.candidates.map(c => c.userId))], 100)) {
    const { data, error } = await supabase.from('profiles').select('id, push_token, preferred_language').in('id', ids).limit(100)
    if (error) {
      await finish('profiles_query_failed', 'profiles_query_failed')
      return reply(false, caller, 'profiles_query_failed', 500)
    }
    for (const p of (data ?? []) as Profile[]) profiles.set(p.id, p)
  }
  // The match-only token (ktff_follow_settings, 20261283): read only for people whose profile has no token. A failed read is a failed run, like the
  // profile read, so nobody is wrongly counted as unreachable.
  const settingsTok = new Map<string, SettingsToken>()
  for (const ids of chunks([...profiles.values()].filter(p => !p.push_token).map(p => p.id).concat(
    [...new Set(planned.candidates.map(c => c.userId))].filter(id => !profiles.has(id))), 100)) {
    const { data, error } = await supabase.from('ktff_follow_settings').select('user_id, push_token, push_lang').in('user_id', ids).not('push_token', 'is', null).limit(100)
    if (error) {
      await finish('profiles_query_failed', 'profiles_query_failed')
      return reply(false, caller, 'profiles_query_failed', 500)
    }
    for (const r of (data ?? []) as SettingsToken[]) settingsTok.set(r.user_id, r)
  }
  // From here a person is a Profile whose token / language are the effective ones (profile first, then the match-only token).
  const people = new Map<string, Profile>()
  for (const id of new Set(planned.candidates.map(c => c.userId))) {
    const r = reachOf(profiles.get(id), settingsTok.get(id))
    people.set(id, { id, push_token: r.token, preferred_language: r.lang })
  }
  const { reachable, noTokenUsers, marks } = splitByToken(planned.candidates, id => !!people.get(id)?.push_token)
  counts.no_token = noTokenUsers.length
  // One marker per skipped (person, match, kind): the database gate ignores a marked follower while the profile still has no token, so the cron stops
  // calling for a result nobody can receive, and starts again the moment a token appears (20261283). Nothing is claimed for them.
  // Only rows actually inserted count as new (ignoreDuplicates returns just those); a failed write counts as new so the problem still shows.
  for (const chunk of chunks(marks.map(m => ({ user_id: m.userId, match_id: m.matchId, kind: m.kind })), 500)) {
    const { data, error } = await supabase.from('ktff_follow_no_token').upsert(chunk, { onConflict: 'user_id,match_id,kind', ignoreDuplicates: true }).select('user_id')
    if (error) { newMarks += chunk.length; note('no_token_mark_failed'); console.error('ktff_follow_no_token mark failed', error.code); continue }
    newMarks += (data ?? []).length
  }
  const byId = new Map(fixtures.map(f => [f.match_id, f]))

  // ── claim, then send only what was claimed ────────────────────────────────────────────────────────────────
  const claimed: Candidate[] = []
  let claimFailed = 0
  const claimInserts = async (rows: Record<string, unknown>[], type: Candidate['type']) => {
    for (const chunk of chunks(rows, 500)) {
      const { data, error } = await supabase.from('ktff_follow_sends')
        .upsert(chunk, { onConflict: 'user_id,match_id,kind', ignoreDuplicates: true }).select('user_id, match_id')
      if (error) { claimFailed++; note('claim_failed'); console.error('ktff_follow_sends claim failed', error.code); continue }
      for (const r of (data ?? []) as { user_id: string; match_id: number }[]) claimed.push({ userId: r.user_id, matchId: r.match_id, type, fromKickoff: null })
    }
  }
  await claimInserts(reachable.filter(c => c.type === 'first').map(c => ({
    user_id: c.userId, match_id: c.matchId, kind: 'reminder', announced_kickoff_at: byId.get(c.matchId)!.kickoff_at,
  })), 'first')
  await claimInserts(reachable.filter(c => c.type === 'result').map(c => ({
    user_id: c.userId, match_id: c.matchId, kind: 'result', sent_home_score: byId.get(c.matchId)!.home_score, sent_away_score: byId.get(c.matchId)!.away_score,
  })), 'result')
  for (const c of reachable.filter(c => c.type === 'moved')) {
    const { data, error } = await supabase.from('ktff_follow_sends')
      .update({ re_reminded: true, announced_kickoff_at: byId.get(c.matchId)!.kickoff_at })
      .eq('user_id', c.userId).eq('match_id', c.matchId).eq('kind', 'reminder').eq('re_reminded', false).eq('announced_kickoff_at', c.fromKickoff!)
      .select('match_id')
    if (error) { claimFailed++; note('claim_failed'); console.error('ktff_follow_sends moved claim failed', error.code); continue }
    if ((data ?? []).length) claimed.push(c)
  }
  counts.reminders = claimed.filter(c => c.type === 'first').length
  counts.re_reminders = claimed.filter(c => c.type === 'moved').length
  counts.results = claimed.filter(c => c.type === 'result').length
  if (!claimed.length) {
    const outcome = emptyClaimOutcome({ claimFailed, reachable: reachable.length, noTokenUsers: noTokenUsers.length, newMarks })
    await finish(outcome, outcome === 'claim_failed' ? 'claim_failed' : outcome === 'no_token' ? 'no_token' : null)
    return reply(outcome !== 'claim_failed', caller, outcome, outcome === 'claim_failed' ? 500 : 200)
  }

  // ── messages: ONE push per phone per message (two accounts on one token get one) ───────────────────────────
  const bundles = bundle(claimed, byId)
  counts.combined_pushes = bundles.filter(b => b.combined).length
  const claimedProfiles = [...new Set(bundles.map(b => b.userId))].map(id => people.get(id)!)
  const signIns = await lastSignIns(sharedTokenIds(claimedProfiles),
    async (id) => (await supabase.auth.admin.getUserById(id)).data?.user?.last_sign_in_at)
  const groups = new Map<string, { b: Bundle; people: Profile[] }>()
  for (const b of bundles) {
    const k = `${b.kind}|${b.combined}|${b.moved}|${b.matchIds.join(',')}`
    const g = groups.get(k) ?? { b, people: [] }
    g.people.push(people.get(b.userId)!)
    groups.set(k, g)
  }
  const messages: unknown[] = []
  const plannedSends: { token: string; kind: 'reminder' | 'result'; matchIds: number[]; message: unknown }[] = []
  for (const g of groups.values()) {
    const first = byId.get(g.b.matchIds[0])
    if (!first) continue
    const time = first.kickoff_at ? hhmm(new Date(first.kickoff_at)) : ''
    const data = { screen: 'live_scores', league_id: first.league_id, week: first.week, match_id: first.match_id }
    for (const p of onePerToken(g.people, signIns)) {
      const m: Message = g.b.kind === 'result'
        ? (g.b.combined ? combinedResultMessage(p.preferred_language, g.b.matchIds.length, first, now) : resultMessage(p.preferred_language, first, now))
        : (g.b.combined ? combinedReminderMessage(p.preferred_language, g.b.matchIds.length, first, time) : reminderMessage(p.preferred_language, first, time, g.b.moved))
      plannedSends.push({ token: p.push_token!, kind: g.b.kind, matchIds: g.b.matchIds, message: { to: p.push_token, title: m.title, body: m.body, data, sound: 'default', channelId: 'default' } })
    }
  }
  // Safety net (20261283): one message per (token, match, kind) in this run, across groups and users. Every user's ledger row stays claimed.
  const keepSend = firstSendPerToken(plannedSends)
  plannedSends.forEach((x, i) => { if (keepSend[i]) messages.push(x.message) })

  const sent = await sendGroups(messages, { fetchFn: fetch, runStartMs, diag: { runStartMs, job: 'ktff-follow' } })
  for (const [kind, n] of Object.entries(sent.kinds)) { counts.push_errors += n; note(kind, n) }
  counts.push_attempted = messages.length
  counts.push_ok = sent.ok
  const outcome = pushOutcome(messages.length, sent.groupsAccepted, sent.groupsFailed)
  await finish(outcome, outcome === 'push_failed' ? 'push_failed' : outcome === 'partial' ? 'partial' : null)
  // 20261289: the ok ticket ids go on the run row in their own update, after the finish (the lookup key of ktff-follow-receipts; a failure only logs a fixed code).
  if (runId != null) {
    const id = runId
    await storeTicketIds((patch) => supabase.from('ktff_follow_runs').update(patch).eq('id', id), sent.okTicketIds, (code) => console.error(code))
  }
  return new Response(JSON.stringify({ ok: outcome !== 'push_failed', caller, outcome }), { status: outcome === 'push_failed' ? 502 : 200, headers: { 'Content-Type': 'application/json' } })
})
