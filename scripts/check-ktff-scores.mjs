#!/usr/bin/env node
// ─── KTFF: a match that kicked off 6+ hours ago and still has no score ────────
//
//   node scripts/check-ktff-scores.mjs --self   # offline: the rule, red-first against mutants of it
//   node scripts/check-ktff-scores.mjs          # exit 1 if any such match; exit 2 if the table cannot be read
//
// The sync can run green while KTFF simply never publishes a result, or the parser drops it. Slice 1+2 judge the SYNC;
// this judges the DATA. ktff_fixtures is public read, so this uses the ANON key only (as check-eatery-partners --daily does).
// Output is public sport data (teams, match ids, kick-off times); no user data is read. The rule: scripts/lib/ktff-scores.mjs.
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { prodWriteGuard } from './lib/prod-write-guard.mjs'
import { writeVerdict } from './lib/health-verdict.mjs'
import { findUnscored, describe, fixturesReadUsable, effectiveKickoffMs, OVERDUE_H, AGE_OUT_DAYS } from './lib/ktff-scores.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const PAGE = 1000

function loadEnv() {
  const out = {}
  try {
    for (const line of readFileSync(resolve(HERE, '..', '.env'), 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
      if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '')
    }
  } catch { /* process.env only */ }
  return { ...out, ...process.env }
}

// Pages by Range; the total comes from Content-Range and must equal the rows received (CLAUDE.md principle 12).
async function readAll(base, key, table, select, order) {
  const rows = []
  let total = null
  for (;;) {
    let res
    try {
      res = await fetch(`${base}/rest/v1/${table}?select=${select}&order=${order}`, {
        headers: { apikey: key, Authorization: `Bearer ${key}`, Prefer: 'count=exact', Range: `${rows.length}-${rows.length + PAGE - 1}` },
      })
    } catch (e) { return { error: `network error: ${e.message}` } }
    if (!res.ok && res.status !== 206) return { error: `${table}: HTTP ${res.status}` }
    let body
    try { body = await res.json() } catch { return { error: `${table}: unreadable body` } }
    if (!Array.isArray(body)) return { error: `${table}: non-array body` }
    const n = Number((res.headers.get('content-range') || '').split('/')[1])
    if (Number.isNaN(n)) return { error: `${table}: content-range unreadable` }
    total = n
    rows.push(...body)
    if (rows.length >= total) break
    if (!body.length) return { error: `${table}: truncated, ${rows.length} of ${total} rows received` }
  }
  if (rows.length !== total) return { error: `${table}: truncated, ${rows.length} of ${total} rows received` }
  return { rows }
}

// ─── --self ─────────────────────────────────────────────────────────────────
async function self() {
  const lib = resolve(HERE, 'lib/ktff-scores.mjs')
  const src = readFileSync(lib, 'utf8')
  const dir = mkdtempSync(join(tmpdir(), 'ktff-scores-'))
  const problems = []
  let controls = 0
  const eq = (name, got, want) => { controls++; if (JSON.stringify(got) !== JSON.stringify(want)) problems.push(`${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`) }
  const row = (o = {}) => ({ match_id: 1, league_id: 1, week: 15, home_team_tr: 'A', away_team_tr: 'B', home_score: null, away_score: null, match_local: '2026-12-13 15:00', kickoff_at: '2026-12-13T13:00:00.000Z', ...o })
  const T = s => Date.parse(s)
  // Age-out: daily-health runs 07:07 Famagusta (UTC+2 in winter: 05:07Z; UTC+3 in summer: 04:07Z). Evening match 2026-12-13 20:00 local.
  const eve = row({ match_local: '2026-12-13 20:00', kickoff_at: '2026-12-13T18:00:00.000Z' })
  const ph = row({ match_local: '2026-12-20 00:00', kickoff_at: '2026-12-19T22:00:00.000Z' })
  const AGE_CASES = [
    ['evening match, no score, D+1 07:07: flagged', eve, T('2026-12-14T05:07:00Z'), 1],
    ['evening match, no score, D+2 07:07: flagged', eve, T('2026-12-15T05:07:00Z'), 1],
    ['evening match, no score, D+3 07:07: flagged', eve, T('2026-12-16T05:07:00Z'), 1],
    ['evening match, no score, D+3 23:59 local: still flagged', eve, T('2026-12-16T21:59:00Z'), 1],
    ['evening match, no score, D+4 00:00 local: aged out', eve, T('2026-12-16T22:00:00Z'), 0],
    ['evening match, no score, D+4 07:07: NOT flagged', eve, T('2026-12-17T05:07:00Z'), 0],
    ['evening match, no score, D+10: NOT flagged', eve, T('2026-12-23T05:07:00Z'), 0],
    ['normal missing score, kicked off 6 h ago today: flagged', row({ match_local: '2026-12-13 09:00', kickoff_at: '2026-12-13T07:00:00.000Z' }), T('2026-12-13T13:00:00Z'), 1],
    ['placeholder on match day 06:00: NOT flagged', ph, T('2026-12-20T04:00:00Z'), 0],
    ['placeholder on match day 07:07: NOT flagged', ph, T('2026-12-20T05:07:00Z'), 0],
    ['placeholder D+1 07:07: flagged', ph, T('2026-12-21T05:07:00Z'), 1],
    ['placeholder D+3 07:07: flagged', ph, T('2026-12-23T05:07:00Z'), 1],
    ['placeholder D+4 07:07: NOT flagged', ph, T('2026-12-24T05:07:00Z'), 0],
    // 25 Oct 2026: Famagusta falls back (UTC+3 -> UTC+2 at 04:00 local). The day boundaries must stay on local calendar dates.
    ['DST: placeholder 25 Oct, D+1 07:07 (UTC+2): flagged', row({ match_local: '2026-10-25 00:00', kickoff_at: '2026-10-24T21:00:00.000Z' }), T('2026-10-26T05:07:00Z'), 1],
    ['DST: placeholder 25 Oct, D+3 23:59 local: flagged', row({ match_local: '2026-10-25 00:00', kickoff_at: '2026-10-24T21:00:00.000Z' }), T('2026-10-28T21:59:00Z'), 1],
    ['DST: placeholder 25 Oct, D+4 00:01 local: NOT flagged', row({ match_local: '2026-10-25 00:00', kickoff_at: '2026-10-24T21:00:00.000Z' }), T('2026-10-28T22:01:00Z'), 0],
    ['DST: 24 Oct 23:30 local match (UTC+3), D+3 23:59 local (UTC+2): flagged', row({ match_local: '2026-10-24 23:30', kickoff_at: '2026-10-24T20:30:00.000Z' }), T('2026-10-27T21:59:00Z'), 1],
    ['DST: 24 Oct 23:30 local match, D+4 00:01 local: NOT flagged', row({ match_local: '2026-10-24 23:30', kickoff_at: '2026-10-24T20:30:00.000Z' }), T('2026-10-27T22:01:00Z'), 0],
  ]
  // Asia/Famagusta is UTC+2 in December: 15:00 local = 13:00Z. 6 h later = 19:00Z.
  const CASES = [
    ['kicked off 5 h 59 min ago, no score: not yet', row(), T('2026-12-13T18:59:00Z'), 0],
    ['kicked off exactly 6 h ago, no score: flagged', row(), T('2026-12-13T19:00:00Z'), 1],
    ['both scores present, long ago: fine', row({ home_score: '2', away_score: '1' }), T('2026-12-20T19:00:00Z'), 0],
    ['0-0 is a score (not missing)', row({ home_score: '0', away_score: '0' }), T('2026-12-13T19:00:00Z'), 0],
    ['only home score present: flagged', row({ home_score: '2' }), T('2026-12-13T19:00:00Z'), 1],
    ['only away score present: flagged', row({ away_score: '2' }), T('2026-12-13T19:00:00Z'), 1],
    ['no kickoff_at: skipped, not flagged', row({ kickoff_at: null, match_local: null }), T('2027-01-01T00:00:00Z'), 0],
    ['future match: fine', row(), T('2026-12-12T00:00:00Z'), 0],
    ['placeholder 00:00 at 06:00 local on match day: NOT flagged', row({ match_local: '2026-12-20 00:00', kickoff_at: '2026-12-19T22:00:00.000Z' }), T('2026-12-20T04:00:00Z'), 0],
    ['placeholder 00:00 at 23:59 local on match day: NOT flagged', row({ match_local: '2026-12-20 00:00', kickoff_at: '2026-12-19T22:00:00.000Z' }), T('2026-12-20T21:59:00Z'), 0],
    ['placeholder 00:00 at 05:59 local the day after: not yet', row({ match_local: '2026-12-20 00:00', kickoff_at: '2026-12-19T22:00:00.000Z' }), T('2026-12-21T03:59:00Z'), 0],
    ['placeholder 00:00 at 06:00 local the day after: flagged', row({ match_local: '2026-12-20 00:00', kickoff_at: '2026-12-19T22:00:00.000Z' }), T('2026-12-21T04:00:00Z'), 1],
    ['placeholder across a month end (31 Dec 00:00): flagged from 06:00 local 1 Jan', row({ match_local: '2026-12-31 00:00', kickoff_at: '2026-12-30T22:00:00.000Z' }), T('2027-01-01T04:00:00Z'), 1],
    ['a 00:30 kick-off is a real time, not a placeholder', row({ match_local: '2026-12-20 00:30', kickoff_at: '2026-12-19T22:30:00.000Z' }), T('2026-12-20T04:30:00Z'), 1],
    ...AGE_CASES,
  ]
  const verdictOf = mod => CASES.map(([, r, now]) => mod.findUnscored([r], now).flagged.length)
  const real = verdictOf({ findUnscored })
  CASES.forEach(([name, , , want], i) => eq(name, real[i], want))
  eq('no-kickoff rows are counted', findUnscored([row({ kickoff_at: null, match_local: null }), row()], T('2026-12-13T19:00:00Z')), { flagged: [row()], noKickoff: 1, agedOut: 0 })
  eq('effective kickoff of a placeholder is the next local midnight (UTC+2)', new Date(effectiveKickoffMs(row({ match_local: '2026-12-20 00:00', kickoff_at: '2026-12-19T22:00:00.000Z' }))).toISOString(), '2026-12-20T22:00:00.000Z')
  eq('describe prints league, week, id, local time and names', describe(row({ match_id: 77, home_team_tr: 'Yenicami', away_team_tr: 'Çetinkaya' }), { 1: 'Super Lig' }), 'Super Lig, week 15, match 77, 2026-12-13 15:00: Yenicami - Çetinkaya')

  eq('empty read is not usable', fixturesReadUsable([]), false)
  eq('non-array read is not usable', fixturesReadUsable(undefined), false)
  eq('one row is usable (positive control)', fixturesReadUsable([row()]), true)
  const usableOf = mod => [[], undefined, [row()]].map(r => mod.fixturesReadUsable(r))
  const realUsable = usableOf({ fixturesReadUsable })

  // Red-first: each mutant breaks the rule in one way; at least one case must change its answer, or the cases prove nothing.
  const MUTANTS = [
    ['threshold 6 h -> 0 h', 'export const OVERDUE_H = 6', 'export const OVERDUE_H = 0'],
    ['no age-out (cut-off removed)', 'export const AGE_OUT_DAYS = 3', 'export const AGE_OUT_DAYS = 99999'],
    ['age-out off by one (+4 instead of +3)', 'export const AGE_OUT_DAYS = 3', 'export const AGE_OUT_DAYS = 4'],
    ['boundary: exactly 6 h no longer counts', 'if (at > now - OVERDUE_H * 36e5) continue', 'if (at >= now - OVERDUE_H * 36e5) continue'],
    ['placeholder handling off', "row.match_local.endsWith(' 00:00')", "row.match_local.endsWith(' 00:00x')"],
    ['placeholder = start of day, not end', "`${d.toISOString().slice(0, 10)} 00:00`", "`${new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toISOString().slice(0, 10)} 00:00`"],
    ['either score missing -> both missing', 'if (!missing(r.home_score) && !missing(r.away_score)) continue', 'if (!missing(r.home_score) || !missing(r.away_score)) continue'],
    ['no-kickoff row flagged instead of skipped', 'if (at === null) { noKickoff++; continue }', 'if (at === null) { flagged.push(r); continue }'],
    ['a 0 score counted as missing', "v === null || v === undefined || String(v).trim() === ''", "v === null || v === undefined || Number(v) === 0 || String(v).trim() === ''"],
    ['empty fixtures read accepted', 'Array.isArray(rows) && rows.length > 0', 'Array.isArray(rows)'],
  ]
  const origUrl = pathToFileURL(resolve(HERE, '../supabase/functions/_shared/ktff.mjs')).href
  try {
    for (const [i, [name, from, to]] of MUTANTS.entries()) {
      if (!src.includes(from)) { problems.push(`mutant anchor missing: ${name}`); continue }
      const f = join(dir, `m${i}.mjs`)
      writeFileSync(f, src.replace(from, to).replace("'../../supabase/functions/_shared/ktff.mjs'", JSON.stringify(origUrl)))
      const mod = await import(pathToFileURL(f).href)
      const got = verdictOf(mod)
      const changed = CASES.map(([n], j) => got[j] !== real[j] ? n : null).filter(Boolean)
      if (usableOf(mod).some((u, j) => u !== realUsable[j])) changed.push('empty fixtures read is not usable')
      controls++
      console.log(`  mutant "${name}": ${changed.length ? `RED via "${changed[0]}"` : 'NOT NOTICED'}`)
      if (!changed.length) problems.push(`mutant not noticed: ${name}`)
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
  if (problems.length) { console.error(`✗ ktff scores self-test: ${problems.length} problem(s)`); for (const p of problems) console.error('  - ' + p); process.exit(1) }
  console.log(`✓ ktff scores self-test ok (${controls} controls, ${MUTANTS.length} mutants all noticed)`)
}

if (process.argv.includes('--self')) { await self(); process.exit(0) }

// ─── the real run ───────────────────────────────────────────────────────────
prodWriteGuard({ wouldWrite: false, workflow: 'daily-health' })
const E = loadEnv()
const base = E.EXPO_PUBLIC_SUPABASE_URL, key = E.EXPO_PUBLIC_SUPABASE_ANON_KEY
if (!base || !key) { console.error('EXPO_PUBLIC_SUPABASE_URL / EXPO_PUBLIC_SUPABASE_ANON_KEY missing'); process.exit(2) }

const fx = await readAll(base, key, 'ktff_fixtures',
  'match_id,league_id,week,home_team_tr,home_team_en,away_team_tr,away_team_en,home_score,away_score,match_local,kickoff_at', 'match_id')
if (fx.error) { console.error('read failed:', fx.error); process.exit(2) }
if (!fixturesReadUsable(fx.rows)) { console.error('::error::ktff_fixtures read returned 0 rows (RLS policy dropped or table emptied); the check cannot judge scores. No verdict written.'); process.exit(2) }
const lg = await readAll(base, key, 'ktff_leagues', 'league_id,name_tr', 'league_id')
const leagueNames = lg.error ? {} : Object.fromEntries(lg.rows.map(l => [l.league_id, l.name_tr]))
if (lg.error) console.log(`::warning title=KTFF scores::league names unreadable (${lg.error}); ids shown`)

const { flagged, noKickoff, agedOut } = findUnscored(fx.rows)
console.log(`\n── KTFF scores ──\n  fixtures read        : ${fx.rows.length}\n  without kick-off time: ${noKickoff} (skipped)\n  flagged              : ${flagged.length} (kicked off ${OVERDUE_H}+ h ago, no score, within ${AGE_OUT_DAYS} days of the kick-off date)\n  aged out             : ${agedOut} (no score, past the ${AGE_OUT_DAYS}-day window, no longer flagged)`)
for (const r of flagged) console.log(`  - ${describe(r, leagueNames)}`)
writeVerdict('ktff_scores', flagged.length ? [{ code: 'ktff_score_missing', kind: 'ada' }] : [])
if (flagged.length) {
  console.error(`::error::${flagged.length} KTFF match(es) kicked off ${OVERDUE_H}+ hours ago and still have no score. Listed above; check the KTFF sync and ktff.org.`)
  process.exit(1)
}
