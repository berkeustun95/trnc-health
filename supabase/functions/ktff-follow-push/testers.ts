// ktff-follow-push, testers_only mode: a sample reminder and result for the next real fixture, to accounts in order_testers ONLY.
// Everything it touches is injected, and it is given NO write capability at all: it cannot write ktff_follow_runs, the Data jobs record,
// ktff_follow_sends or ktff_follow_settings. A test therefore can never block, mark or mask a real push or the Data jobs watchdog.
// Dry (the default) reads and previews; it never calls send. Apply sends exactly the messages the dry previews.
// A response body holds counts, fixed words and the preview text only: never a user id, hash, e-mail or push token, and never an
// error message (a failed read answers with a fixed outcome word).
// Kept free of remote imports so `deno test` runs it offline.
import { errorKind, onePerToken, pushOutcome, type GroupsResult } from '../send-duty-notification/push.ts'
import { hhmm, localParts } from '../send-event-reminders/window.ts'
import { langOf, reminderMessage, resultMessage, teamName, type Message } from './messages.ts'
import { isQuiet, realKickoff, type FixtureRow } from './plan.ts'

export const SEND_WINDOW = '08:00-22:30 Asia/Famagusta'
const MAX_ERROR_KINDS = 20

export interface Profile { id: string; push_token: string | null; preferred_language: string | null }
export interface Read<T> { data: T; error: boolean }

export interface TestersDeps {
  now: Date
  dry: boolean
  readNextFixture: () => Promise<Read<FixtureRow[]>>
  readTesterHashes: () => Promise<Read<string[]>>
  readTokenProfiles: () => Promise<Read<Profile[]>>
  sha256Hex: (s: string) => Promise<string>
  send: (messages: unknown[]) => Promise<GroupsResult>
}
export interface TestersAnswer { status: number; body: Record<string, unknown> }

export type TestersBody = { testersOnly: false } | { testersOnly: true; dry: boolean } | { testersOnly: true; bad: 'bad_dry' }

// The request body, read once. Only testers_only and dry are ever looked at: any other key (to, user_id, push_token ...) is ignored.
// dry is TRUE unless the caller sent the boolean false; any other type is refused.
export function parseTestersBody(json: unknown): TestersBody {
  if (json === null || typeof json !== 'object' || Array.isArray(json)) return { testersOnly: false }
  const o = json as Record<string, unknown>
  if (o.testers_only !== true) return { testersOnly: false }
  if (!Object.prototype.hasOwnProperty.call(o, 'dry')) return { testersOnly: true, dry: true }
  return typeof o.dry === 'boolean' ? { testersOnly: true, dry: o.dry } : { testersOnly: true, bad: 'bad_dry' }
}

const fail = (status: number, outcome: string): TestersAnswer => ({ status, body: { ok: false, outcome } })

// The 400 for a dry that is not a boolean. Built here so index.ts builds no testers body of its own.
export const badDryAnswer = (): TestersAnswer => fail(400, 'bad_dry')
const two = (n: number) => String(n).padStart(2, '0')
const labelOf = (i: number) => (i < 26 ? `tester ${String.fromCharCode(65 + i)}` : `tester ${i + 1}`)

export async function runTesters(d: TestersDeps): Promise<TestersAnswer> {
  const quiet = isQuiet(d.now)
  if (!d.dry && quiet) return { status: 409, body: { ok: false, outcome: 'quiet_hours', send_window: SEND_WINDOW } }

  const fx = await d.readNextFixture()
  if (fx.error) return fail(500, 'fixtures_query_failed')
  const next = fx.data.find(f => realKickoff(f) !== null)
  if (!next) return fail(404, 'no_fixture')

  const th = await d.readTesterHashes()
  if (th.error) return fail(500, 'testers_query_failed')
  const set = new Set(th.data)
  const listed = set.size

  const matched: Profile[] = []
  if (listed > 0) {
    const pr = await d.readTokenProfiles()
    if (pr.error) return fail(500, 'profiles_query_failed')
    for (const p of pr.data) if (set.has(await d.sha256Hex(p.id))) matched.push(p)
  }
  const people = onePerToken(matched)
  const counts = { testers_listed: listed, testers_matched: matched.length, tokens: people.length }
  if (people.length === 0) {
    return { status: 200, body: { ok: true, outcome: 'nothing_due', ...(d.dry ? { quiet_now: quiet } : {}), ...counts } }
  }

  const kickoff = new Date(next.kickoff_at!)
  const time = hhmm(kickoff)
  const lp = localParts(kickoff)
  const data = { screen: 'live_scores', league_id: next.league_id, week: next.week, match_id: next.match_id }
  const sample = { ...next, home_score: '2', away_score: '1' }
  const messages: unknown[] = []
  const previews: { label: string; language: string; title: string; body: string }[] = []
  people.forEach((p, i) => {
    for (const m of [reminderMessage(p.preferred_language, next, time), resultMessage(p.preferred_language, sample, d.now)] as Message[]) {
      const title = `[test] ${m.title}`
      messages.push({ to: p.push_token, title, body: m.body, data, sound: 'default', channelId: 'default' })
      previews.push({ label: labelOf(i), language: langOf(p.preferred_language), title, body: m.body })
    }
  })

  if (d.dry) {
    return {
      status: 200,
      body: {
        ok: true, outcome: 'dry', quiet_now: quiet, ...counts,
        fixture: {
          home: teamName('English', next.home_team_tr, next.home_team_en),
          away: teamName('English', next.away_team_tr, next.away_team_en),
          kickoff_local: `${lp.y}-${two(lp.m)}-${two(lp.d)} ${time}`,
        },
        previews,
      },
    }
  }

  const sent = await d.send(messages)
  const errorKinds: Record<string, number> = Object.create(null)
  for (const [kind, n] of Object.entries(sent.kinds)) {
    const k = errorKind(kind)
    const key = k in errorKinds || Object.keys(errorKinds).length < MAX_ERROR_KINDS ? k : 'other'
    errorKinds[key] = (errorKinds[key] ?? 0) + n
  }
  const failed = pushOutcome(messages.length, sent.groupsAccepted, sent.groupsFailed) === 'push_failed'
  return {
    status: failed ? 502 : 200,
    body: {
      ok: !failed, outcome: failed ? 'push_failed' : 'testers_sent', ...counts,
      push_attempted: messages.length, push_ok: sent.ok, push_errors: sent.errors, error_kinds: errorKinds,
    },
  }
}

// The HTTP answer of testers mode. Lives here (not in index.ts) so the handler's own response bodies stay on the identifier
// allow-list of scripts/check-push-fn-auth.mjs; this body holds counts, fixed words and preview text only (tested in testers_test.ts).
export function testersResponse(a: TestersAnswer, caller: string): Response {
  return new Response(JSON.stringify({ ...a.body, caller }), { status: a.status, headers: { 'Content-Type': 'application/json' } })
}
