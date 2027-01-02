#!/usr/bin/env node
// KTFF live scores sync: offline checks.
//   node scripts/check-ktff-sync.mjs
// Tests supabase/functions/_shared/ktff.mjs without a network or a database: tolerant parsing, the Asia/Famagusta
// kickoff conversion, back-off math, one request's outcomes (200 / 304 / 403 / 429 / non-JSON / timeout), and whole
// runs against an in-memory store and a scripted fetch. Fixtures follow the shape documented at ktff.org/sitene-ekle/api
// (read 2026-11-23). NOT evidence of: the live API (403 until KTFF approves our Origin), real Postgres, Deno's fetch.
import {
  cleanText, cleanInt, cleanColor, ktffLogoSource, localToUtcIso, mergeLegend, parseStandingsItem, parseStandings, parseFixtures,
  parseRetryAfter, exponentialBackoffMs, planBackoff, ktffGet, sniffImage, makeLogoCopier, resolveTeamId, runKtff, handle, ktffRunRecord, KTFF_JOB,
  REQUEST_BUDGET, KTFF_ORIGIN, KTFF_BASE, LOGO_MAX_BYTES,
} from '../supabase/functions/_shared/ktff.mjs'

const problems = []
const check = (ok, msg) => { if (!ok) problems.push(msg) }
const eq = (got, want, msg) => check(JSON.stringify(got) === JSON.stringify(want), `${msg}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`)
const MIN = 60000, HOUR = 3600000

// sanitising
eq(cleanText('  Mağusa\u0000 Türk​  Gücü\n'), 'Mağusa Türk Gücü', 'control chars and zero-width stripped, spaces collapsed')
eq(cleanText('x'.repeat(500), 10), 'xxxxxxxxxx', 'length cap')
eq([cleanText(''), cleanText('   '), cleanText(5), cleanText(null)], [null, null, null, null], 'blank / non-string text is null')
eq([cleanInt(3), cleanInt(-7), cleanInt('3'), cleanInt(1.5), cleanInt(null), cleanInt(2 ** 40)], [3, -7, null, null, null, null], 'ints')
eq([cleanColor('#00FF7a'), cleanColor('00ff7a'), cleanColor('#0f0'), cleanColor('#00ff7aff'), cleanColor(null)], ['#00FF7a', null, null, null, null], 'colours')
eq(ktffLogoSource('https://ktff.org/storage/a.png'), 'https://ktff.org/storage/a.png', 'ktff.org logo kept')
eq(ktffLogoSource('https://ktff.org/' + 'é'.repeat(100)), null, 'logo refused when the normalised (percent-encoded) URL exceeds 500')
for (const bad of ['http://ktff.org/a.png', 'https://evilktff.org/a.png', 'https://ktff.org.evil.com/a.png', 'https://user:p@ktff.org/a.png',
  'https://ktff.org:8443/a.png', 'https://127.0.0.1/a.png', 'https://example.com/a.png', '/storage/a.png', '', null, 'javascript:alert(1)'])
  eq(ktffLogoSource(bad), null, `logo source refused: ${bad}`)

// time zone
eq(localToUtcIso('2026-11-29 15:00'), '2026-11-29T13:00:00.000Z', 'winter kickoff is UTC+2')
eq(localToUtcIso('2026-07-12 20:00'), '2026-07-12T17:00:00.000Z', 'summer kickoff is UTC+3')
eq([localToUtcIso(''), localToUtcIso('2026-02-30 10:00'), localToUtcIso('2026-11-29T15:00'), localToUtcIso('2026-11-29 25:00'), localToUtcIso(null)],
  [null, null, null, null, null], 'blank / impossible / malformed local time is null')

// standings parsing
const row = (rank, id, name, over = {}) => ({ rank, team_id: id, team: name, team_logo: `https://ktff.org/logos/${id}.png`, played: 10, won: 5, drawn: 3, lost: 2,
  goals_for: 20, goals_against: 12, goal_difference: 8, points: 18, position_marker: null, ...over })
const mk = { id: 1, color: '#00AA00', text_color: '#FFFFFF' }
const standingsJson = {
  available_leagues: [{ id: 1, name_tr: 'Süper Lig', name_en: 'Super League', logo: '' }],
  data: [
    { league_id: 1, name_tr: 'Süper Lig', name_en: 'Super League', logo: 'https://ktff.org/logos/l1.png',
      data_tr: [
        row(1, 11, 'Çetinkaya', { position_marker: mk }),
        row(2, 12, 'Mağusa Türk Gücü'),
        row(3, 13, 'Yenicami', { goal_difference: -14, points: -2, team_logo: 'https://evil.example.com/x.png' }),
        { rank: 'bad', team_id: 'x', team: 'broken' },
      ],
      data_en: [row(1, 11, 'Cetinkaya', { position_marker: mk }), row(2, 12, 'Magusa Turk Gucu'), row(3, 13, 'Yenicami', { team_logo: 'https://evil.example.com/x.png' })],
      position_legend_tr: [{ id: 1, color: '#00AA00', text_color: '#FFFFFF', text: 'Şampiyonlar Ligi' }, { id: 2, color: '#FF0000', text_color: '#FFFFFF', label: 'Küme düşme' }],
    },
    { league_id: 2, name_tr: '1. Lig', name_en: '1st League', logo: '', data_tr: [], data_en: [], position_legend_tr: [], position_legend_en: [] },
    { league_id: 7, name_tr: 'unknown league', data_tr: [row(1, 99, 'Z')] },
  ],
}
const parsed = parseStandings(standingsJson)
eq(parsed.map(p => p.league_id), [1, 2], 'league 7 ignored')
const l1 = parsed[0]
eq(l1.rows.map(r => r.team_id), [11, 12, 13], 'the broken row is skipped')
eq(l1.rows[0].team_tr + '|' + l1.rows[0].team_en, 'Çetinkaya|Cetinkaya', 'tr and en merged by team_id')
eq([l1.rows[2].goal_difference, l1.rows[2].points], [-14, -2], 'negative goal difference and points survive')
eq(l1.rows[2].source_logo_url, null, 'non-ktff logo host is NULL')
eq(l1.rows[0].source_logo_url, 'https://ktff.org/logos/11.png', 'ktff logo kept')
eq([l1.rows[0].marker_id, l1.rows[0].marker_color, l1.rows[0].marker_text_color], [1, '#00AA00', '#FFFFFF'], 'position marker')
eq([l1.rows[1].marker_id, l1.rows[1].marker_color], [null, null], 'no marker is NULL')
eq(l1.legend, [
  { id: 1, color: '#00AA00', text_color: '#FFFFFF', label_tr: 'Şampiyonlar Ligi', label_en: 'Şampiyonlar Ligi' },
  { id: 2, color: '#FF0000', text_color: '#FFFFFF', label_tr: 'Küme düşme', label_en: 'Küme düşme' },
], 'missing position_legend_en falls back to Turkish; label from text|label')
eq(parsed[1].rows, [], 'empty data arrays give no rows')
eq(parsed[1].legend, [], 'empty legend')
eq(parseStandings(null), [], 'null body')
eq(parseStandings({ data: 'nope' }), [], 'wrong-shaped data')
eq(mergeLegend([{ id: 1, color: 'red', name: 'N' }], [{ id: 1, title: 'T' }, { id: 2, label: 'E-only' }]),
  [{ id: 1, color: null, text_color: null, label_tr: 'N', label_en: 'T' }, { id: 2, color: null, text_color: null, label_tr: 'E-only', label_en: 'E-only' }],
  'legend merge by id, label from text|label|name|title, bad colour NULL')

// fixtures parsing
const m = (id, h, a, hs, as, dt, over = {}) => ({ match_id: id, home_team: h, home_logo: 'https://ktff.org/l/h.png', home_score: hs, away_score: as, away_team: a, away_logo: 'https://ktff.org/l/a.png', match_datetime: dt, ...over })
const fixJson = {
  league_id: 1, name_tr: 'Süper Lig', name_en: 'Super League', logo: 'https://ktff.org/logos/l1.png', selected_week: 5, available_weeks: [3, 1, 2, 5, 4, 4, 'x'],
  data_tr: [m(101, 'Çetinkaya', 'Yenicami', '2', '1', '2026-11-22 15:00'), m(102, 'MTG', 'Doğan', '', '', ''), m(103, 'A', 'B', '', '', '2026-11-29 15:00', { home_logo: 'https://other.example/x.png' }), { match_id: 'x' }],
  data_en: [m(101, 'Cetinkaya', 'Yenicami', '2', '1', '2026-11-22 15:00'), m(102, 'MTG', 'Dogan', '', '', ''), m(103, 'A', 'B', '', '', '2026-11-29 15:00', { home_logo: 'https://other.example/x.png' })],
}
const f = parseFixtures(fixJson, 1, null)
eq(f.available_weeks, [1, 2, 3, 4, 5], 'available_weeks ints, unique, ascending')
eq(f.rows.map(r => r.match_id), [101, 102, 103], 'a match without an integer id is skipped')
eq([f.rows[0].home_score, f.rows[0].away_score, f.rows[0].kickoff_at, f.rows[0].match_local], ['2', '1', '2026-11-22T13:00:00.000Z', '2026-11-22 15:00'], 'played match')
eq([f.rows[1].home_score, f.rows[1].away_score, f.rows[1].kickoff_at, f.rows[1].match_local], [null, null, null, null], "'' scores and '' datetime are NULL")
eq(f.rows[0].home_team_tr + '|' + f.rows[0].home_team_en + '|' + f.rows[1].away_team_tr + '|' + f.rows[1].away_team_en, 'Çetinkaya|Cetinkaya|Doğan|Dogan', 'fixture names tr / en')
eq(f.rows[2].home_source_logo_url, null, 'non-ktff fixture logo is NULL')
eq(f.rows.every(r => r.week === 5 && r.league_id === 1), true, 'rows carry selected_week and league')
eq(parseFixtures({ league_id: 1, selected_week: 9, available_weeks: [9], data_tr: [], data_en: [] }, 1, 9).rows, [], 'empty week')
eq(parseFixtures(undefined, 2, 3).rows, [], 'undefined body')

// back-off math
eq([1, 2, 3, 4, 5, 6, 12].map(exponentialBackoffMs).map(x => x / MIN), [15, 30, 60, 120, 240, 360, 360], 'exponential 15 min doubling, cap 6 h')
const NOW = Date.UTC(2026, 10, 23, 9, 0, 0)
const p403 = planBackoff({ outcome: 'http', status: 403, failCount: 0, nowMs: NOW })
eq([p403.delayMs / HOUR, p403.stop, p403.failCount, p403.nextAllowedAt], [6, true, 1, '2026-11-23T15:00:00.000Z'], '403: +6 h, stop')
const p429 = planBackoff({ outcome: 'http', status: 429, retryAfterHeader: '120', failCount: 2, nowMs: NOW })
eq([p429.delayMs / MIN, p429.stop, p429.failCount], [2, true, 3], '429 Retry-After 120 honoured, stop')
eq(planBackoff({ outcome: 'http', status: 429, retryAfterHeader: '5', nowMs: NOW }).delayMs / MIN, 1, 'Retry-After floor 1 min')
eq(planBackoff({ outcome: 'http', status: 429, retryAfterHeader: '999999', nowMs: NOW }).delayMs / HOUR, 24, 'Retry-After cap 24 h')
eq(planBackoff({ outcome: 'http', status: 503, retryAfterHeader: new Date(NOW + 10 * MIN).toUTCString(), nowMs: NOW }).delayMs / MIN, 10, '503 HTTP-date Retry-After')
const p503 = planBackoff({ outcome: 'http', status: 503, failCount: 2, nowMs: NOW })
eq([p503.delayMs / MIN, p503.stop], [60, false], '503 without header: exponential, no stop')
eq(planBackoff({ outcome: 'http', status: 429, failCount: 0, nowMs: NOW }).delayMs / MIN, 15, '429 without header: 15 min')
for (const [o, s] of [['http', 500], ['http', 502], ['network', 0], ['non_json', -1], ['store', 0]])
  eq(planBackoff({ outcome: o, status: s, failCount: 1, nowMs: NOW }).delayMs / MIN, 30, `${o} ${s}: exponential`)
for (const [s, h] of [[404, 1], [422, 6]]) eq(planBackoff({ outcome: 'http', status: s, failCount: 5, nowMs: NOW }).delayMs / HOUR, h, `${s}: ${h} h, however many failures`)
eq([parseRetryAfter('30', NOW), parseRetryAfter(null, NOW), parseRetryAfter('soon', NOW), parseRetryAfter(new Date(NOW - 5000).toUTCString(), NOW)], [30000, null, null, 0], 'Retry-After parsing')

// one request
const hdrs = h => ({ get: k => h[String(k).toLowerCase()] ?? null })
const res = (status, body, headers = {}) => ({ status, ok: status >= 200 && status < 300, headers: hdrs(headers), body: { cancel: async () => {} }, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) })
let seen
const fetchOnce = r => async (url, init) => { seen = { url, init }; return r }
let r = await ktffGet(fetchOnce(res(200, { a: 1 }, { etag: '"v1"' })), '/fikstur', { league_id: '1', week: 'now' }, '"v0"')
eq([r.outcome, r.status, r.etag, r.json], ['ok', 200, '"v1"', { a: 1 }], '200 parsed with ETag')
eq([seen.url, seen.init.headers.Origin, seen.init.headers.Accept, seen.init.headers['If-None-Match']],
  [`${KTFF_BASE}/fikstur?league_id=1&week=now`, KTFF_ORIGIN, 'application/json', '"v0"'], 'request headers and URL')
await ktffGet(fetchOnce(res(200, {})), '/puan-durumu', {}, null)
eq([seen.url, 'If-None-Match' in seen.init.headers], [`${KTFF_BASE}/puan-durumu`, false], 'no ETag, no If-None-Match')
eq((await ktffGet(fetchOnce(res(304, '')), '/x', {}, '"v1"')).outcome, 'not_modified', '304')
r = await ktffGet(fetchOnce(res(403, { message: 'x' })), '/x', {}, null)
eq([r.outcome, r.status], ['http', 403], '403')
r = await ktffGet(fetchOnce(res(429, '', { 'retry-after': '90' })), '/x', {}, null)
eq([r.outcome, r.status, r.retryAfter], ['http', 429, '90'], '429 carries Retry-After')
eq((await ktffGet(fetchOnce(res(200, '<html>maintenance</html>')), '/x', {}, null)).outcome, 'non_json', 'HTML 200 is non_json')
eq((await ktffGet(async () => { throw new Error('boom') }, '/x', {}, null)).outcome, 'network', 'thrown fetch is network')
const hang = (url, init) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted'))))
r = await ktffGet(hang, '/x', {}, null, 25)
eq([r.outcome, r.status], ['network', 0], 'hung request times out')

// logos
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
const SVGBYTES = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>')
eq(sniffImage(SVGBYTES), null, 'svg is not an accepted image')
check(!!sniffImage(PNG), 'png is sniffed')
const streamOf = bytes => ({ getReader: () => { let sent = false; return { read: async () => (sent ? { done: true } : (sent = true, { done: false, value: bytes })), cancel: async () => {} } } })
const imgRes = (bytes, type, extra = {}) => ({ status: 200, ok: true, headers: hdrs({ 'content-type': type, ...extra }), body: streamOf(bytes), arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) })
const storage = { upload: async () => ({ error: null }), publicUrl: p => `https://proj.supabase.co/storage/v1/object/public/team-logos/${p}` }
const copier = fx => makeLogoCopier({ fetchImpl: fx, storage })
const got = await copier(async () => imgRes(PNG, 'image/png'))('https://ktff.org/logos/11.png')
check(/^https:\/\/proj\.supabase\.co\/storage\/v1\/object\/public\/team-logos\/ktff\/[0-9a-f]{16}\.png$/.test(got), `logo copied under ktff/<16 hex>.png, got ${got}`)
eq(await copier(async () => imgRes(PNG, 'image/png'))('https://ktff.org/logos/11.png'), got, 'same source, same path')
eq(await copier(async () => { throw new Error('must not fetch') })('https://example.com/x.png'), null, 'non-ktff host: no fetch')
eq(await copier(async () => imgRes(SVGBYTES, 'image/svg+xml'))('https://ktff.org/l.svg'), null, 'SVG refused')
eq(await copier(async () => imgRes(SVGBYTES, 'image/png'))('https://ktff.org/l.png'), null, 'SVG bytes labelled png refused')
eq(await copier(async () => imgRes(PNG, 'image/png', { 'content-length': String(LOGO_MAX_BYTES + 1) }))('https://ktff.org/l.png'), null, 'declared oversize refused')
eq(await copier(async () => imgRes(new Uint8Array(LOGO_MAX_BYTES + 1).fill(7), 'image/png'))('https://ktff.org/l.png'), null, 'streamed oversize refused')
eq(await copier(async () => ({ status: 302, ok: false, headers: hdrs({ location: 'https://evil.example/x' }) }))('https://ktff.org/l.png'), null, 'redirect not followed')
eq(await makeLogoCopier({ fetchImpl: async () => imgRes(PNG, 'image/png'), storage: { upload: async () => ({ error: { message: 'x' } }), publicUrl: () => 'u' } })('https://ktff.org/l.png'), null, 'upload error gives null')

// whole runs: in-memory store, scripted KTFF
function memStore() {
  const s = { states: new Map(), leagues: new Map(), standings: new Map(), fixtures: new Map(), deletes: 0, failOn: null, logoFail: new Map(), saveFailOnce: false, noTeamCols: null, upserts: [], unresolvedCalls: 0 }
  const key = (l, t) => `${l}:${t}`
  return {
    s,
    async loadStates() { return new Map(s.states) },
    async saveState(ep, patch) { if (s.saveFailOnce) { s.saveFailOnce = false; throw new Error('state db down') } s.states.set(ep, { ...(s.states.get(ep) ?? { endpoint: ep, fail_count: 0 }), ...patch }) },
    async loadLeagues() { return new Map(s.leagues) },
    async loadLogoCache() { const c = new Map(); for (const x of [...s.leagues.values(), ...s.standings.values()]) if (x.source_logo_url && x.logo_url) c.set(x.source_logo_url, x.logo_url); return c },
    async upsertLeague(rw) { s.leagues.set(rw.league_id, { ...(s.leagues.get(rw.league_id) ?? { legend: [], available_weeks: [] }), ...rw }) },
    async upsertStandings(rows) { if (s.failOn === 'standings') throw new Error('db down'); for (const x of rows) s.standings.set(key(x.league_id, x.team_id), { ...(s.standings.get(key(x.league_id, x.team_id)) ?? {}), ...x }) },
    async pruneStandings(l, keep) { for (const k of [...s.standings.keys()]) { const [kl, kt] = k.split(':').map(Number); if (kl === l && !keep.includes(kt)) { s.standings.delete(k); s.deletes++ } } },
    async pruneFixtures(l, w, keep) { for (const [id, x] of [...s.fixtures]) if (x.league_id === l && x.week === w && !keep.includes(id)) { s.fixtures.delete(id); s.deletes++ } },
    async loadLogoFailures() { return new Map(s.logoFail) },
    async recordLogoFailure(src, at, n) { s.logoFail.set(src, { source_url: src, failed_at: at, fail_count: n }) },
    async clearLogoFailure(src) { s.logoFail.delete(src) },
    async upsertFixtures(rows) {
      s.upserts.push(rows.length)
      if (s.noTeamCols && rows.some(x => 'home_team_id' in x || 'away_team_id' in x)) throw Object.assign(new Error('ktff_fixtures upsert: Could not find the home_team_id column'), { code: s.noTeamCols })
      for (const x of rows) s.fixtures.set(x.match_id, { ...(s.fixtures.get(x.match_id) ?? {}), ...x })
    },
    async loadStandingsTeams() { return [...s.standings.values()] },
    async unresolvedFixtures(l, w) { s.unresolvedCalls++; if (s.noTeamCols) throw Object.assign(new Error('column does not exist'), { code: '42703' }); return [...s.fixtures.values()].filter(x => x.league_id === l && x.week === w && (x.home_team_id == null || x.away_team_id == null)) },
    async setFixtureTeams(id, ids) { Object.assign(s.fixtures.get(id), ids) },
    async fixtureWeeks(l) { return new Set([...s.fixtures.values()].filter(x => x.league_id === l).map(x => x.week)) },
    async pendingLogoSources() {
      const o = new Set()
      for (const x of [...s.standings.values(), ...s.leagues.values()]) if (x.source_logo_url && !x.logo_url) o.add(x.source_logo_url)
      for (const x of s.fixtures.values()) { if (x.home_source_logo_url && !x.home_logo_url) o.add(x.home_source_logo_url); if (x.away_source_logo_url && !x.away_logo_url) o.add(x.away_source_logo_url) }
      return o
    },
    async setLogo(src, url) {
      for (const x of [...s.standings.values(), ...s.leagues.values()]) if (x.source_logo_url === src && !x.logo_url) x.logo_url = url
      for (const x of s.fixtures.values()) { if (x.home_source_logo_url === src && !x.home_logo_url) x.home_logo_url = url; if (x.away_source_logo_url === src && !x.away_logo_url) x.away_logo_url = url }
    },
  }
}
const weekJson = (L, w) => ({ league_id: L, name_tr: `L${L}`, name_en: `L${L}en`, logo: '', selected_week: w, available_weeks: Array.from({ length: 12 }, (_, i) => i + 1),
  data_tr: [m(L * 1000 + w, 'H', 'A', '1', '0', '2026-11-22 15:00')], data_en: [m(L * 1000 + w, 'H', 'A', '1', '0', '2026-11-22 15:00')] })
function scriptedFetch(script, logoScript) {
  const calls = []
  const fx = async (url, init) => {
    if (!url.startsWith(KTFF_BASE)) { fx.logoCalls++; return logoScript ? logoScript(url) : imgRes(PNG, 'image/png') }
    const u = new URL(url)
    const k = u.pathname.endsWith('puan-durumu') ? 'standings' : `fixtures:${u.searchParams.get('league_id')}:${u.searchParams.get('week')}`
    calls.push({ k, inm: init.headers['If-None-Match'] ?? null, origin: init.headers.Origin })
    return script(k, init)
  }
  fx.calls = calls
  fx.logoCalls = 0
  return fx
}
const okScript = k => {
  if (k === 'standings') return res(200, standingsJson, { etag: '"s1"' })
  const [, L, w] = k.split(':')
  return res(200, weekJson(+L, w === 'now' ? 5 : +w), { etag: `"f-${k}"` })
}
let nowT = Date.UTC(2026, 10, 23, 9, 0, 0)
const clock = () => nowT
const cp = fx => makeLogoCopier({ fetchImpl: fx, storage })
const runWith = (st, fx) => runKtff(st, { fetchImpl: fx, copyLogo: cp(fx), nowFn: clock })

{
  const st = memStore(); const fx = scriptedFetch(okScript)
  const out = await runWith(st, fx)
  check(fx.calls.length <= REQUEST_BUDGET, `a run spends at most ${REQUEST_BUDGET} requests, spent ${fx.calls.length}`)
  eq(fx.calls.slice(0, 7).map(c => c.k), ['standings', 'fixtures:1:now', 'fixtures:2:now', 'fixtures:1:4', 'fixtures:2:4', 'fixtures:1:6', 'fixtures:2:6'], 'order: standings, this week, previous week, next week')
  eq(new Set(fx.calls.map(c => c.k)).size, fx.calls.length, 'no week is asked for twice in one run (backfill skips the next week)')
  check(fx.calls.every(c => c.origin === KTFF_ORIGIN), 'every request sends the Origin')
  check(out.ok === true, 'first run ok')
  eq(st.s.leagues.get(1).current_week, 5, 'current_week from selected_week')
  eq(st.s.standings.get('1:11').logo_url?.includes('/team-logos/ktff/'), true, 'ktff logo copied, our URL stored')
  eq(st.s.standings.get('1:13').logo_url ?? null, null, 'non-ktff logo never gets a URL')
  eq([st.s.states.get('standings').etag, st.s.states.get('standings').fail_count, st.s.states.get('standings').next_allowed_at], ['"s1"', 0, null], 'standings state after a clean run')
  eq(st.s.deletes, 0, 'nothing deleted on a first run')
  st.s.standings.set('2:50', { league_id: 2, team_id: 50, rank: 1 })
  nowT += 10 * MIN
  const fx2 = scriptedFetch((k, init) => (init.headers['If-None-Match'] ? res(304, '') : okScript(k)))
  await runWith(st, fx2)
  eq(st.s.standings.has('2:50'), true, 'an empty league response never deletes that league standings')
  eq(fx2.calls.find(c => c.k === 'standings').inm, '"s1"', 'second run sends the stored ETag')
  eq(st.s.states.get('standings').last_success_at, new Date(nowT).toISOString(), '304 bumps last_success_at')
  eq(st.s.states.get('standings').etag, '"s1"', '304 keeps the ETag')
  const st3 = memStore(); const fx3 = scriptedFetch(okScript)
  await runWith(st3, fx3)
  st3.s.standings.set('1:77', { league_id: 1, team_id: 77 })
  nowT += HOUR
  await runWith(st3, scriptedFetch(okScript))
  eq(st3.s.standings.has('1:77'), false, 'a team missing from a NON-empty league response is pruned')
}

{
  nowT = Date.UTC(2026, 10, 23, 9, 0, 0)
  const st = memStore(); const fx = scriptedFetch(() => res(403, { message: 'x' }))
  const out = await runWith(st, fx)
  eq([fx.calls.length, out.ok], [1, false], '403: one request only')
  const s = st.s.states.get('standings')
  eq([s.last_status, s.fail_count, s.next_allowed_at], [403, 1, '2026-11-23T15:00:00.000Z'], '403 recorded')
  eq([st.s.standings.size, st.s.fixtures.size], [0, 0], '403 wrote no data')
  nowT += 2 * HOUR
  const fx2 = scriptedFetch(okScript)
  const out2 = await runWith(st, fx2)
  eq([out2.skipped, fx2.calls.length], ['backoff', 0], 'inside the back-off window: no request')
  nowT += 5 * HOUR
  const out3 = await runWith(st, scriptedFetch(okScript))
  eq([out3.ok, st.s.states.get('standings').fail_count, st.s.states.get('standings').last_status], [true, 0, 200], 'after the window the flip to 200 is picked up')
}

{
  nowT = Date.UTC(2026, 10, 23, 9, 0, 0)
  const st = memStore()
  await runWith(st, scriptedFetch(okScript))
  const before = [st.s.standings.size, st.s.fixtures.size]
  nowT += 7 * HOUR
  const f5 = scriptedFetch(k => (k === 'standings' ? res(500, '') : k.startsWith('fixtures:1') ? res(429, '', { 'retry-after': '1800' }) : okScript(k)))
  const out = await runWith(st, f5)
  eq(f5.calls.map(c => c.k), ['standings', 'fixtures:1:now'], '500 continues; 429 stops')
  eq([st.s.standings.size, st.s.fixtures.size], before, 'failures delete nothing')
  eq(st.s.states.get('standings').next_allowed_at, new Date(nowT + 30 * MIN).toISOString(), 'global gate is the longest back-off of the run')
  eq([st.s.states.get('fixtures:1').last_status, out.ok], [429, false], '429 recorded on its endpoint; run not ok')
}

{
  nowT = Date.UTC(2026, 10, 23, 9, 0, 0)
  const st = memStore(); st.s.failOn = 'standings'
  const out = await runWith(st, scriptedFetch(okScript))
  eq([st.s.states.get('standings').etag ?? null, st.s.states.get('standings').fail_count, out.ok], [null, 1, false], 'DB error: no ETag stored, failure counted')
}

{
  nowT = Date.UTC(2026, 10, 23, 9, 0, 0)
  const st = memStore()
  const out = await runWith(st, scriptedFetch(() => res(200, '<html>maintenance</html>')))
  eq([st.s.states.get('standings').last_status, st.s.states.get('standings').fail_count, out.ok], [-1, 1, false], 'non-JSON recorded as status -1')
}

// review fixes: weeks 1-999, state-save failures, fixtures prune, logo failures, deadline
eq([parseFixtures({ league_id: 1, selected_week: 1000, available_weeks: [0, 5, 999, 1000, 12345], data_tr: [m(1, 'A', 'B', '', '', '')] }, 1, null).selected_week,
  parseFixtures({ league_id: 1, selected_week: 1000, available_weeks: [0, 5, 999, 1000, 12345], data_tr: [] }, 1, null).available_weeks], [null, [5, 999]], 'weeks outside 1-999 dropped')
eq(parseFixtures({ league_id: 1, selected_week: 1000, data_tr: [m(1, 'A', 'B', '', '', '')] }, 1, 1000).rows, [], 'a 1000 week yields no rows (no week to store)')
{
  nowT = Date.UTC(2026, 10, 23, 9, 0, 0)
  const st = memStore(); st.s.saveFailOnce = true
  const fx = scriptedFetch(k => (k === 'standings' ? res(500, '') : okScript(k)))
  let out; let threw = false
  try { out = await runWith(st, fx) } catch { threw = true }
  eq([threw, st.s.states.get('standings')?.next_allowed_at], [false, new Date(nowT + 15 * MIN).toISOString()], 'a failed state save does not skip the standings gate')
}
{
  nowT = Date.UTC(2026, 10, 23, 9, 0, 0)
  const st = memStore(); await runWith(st, scriptedFetch(okScript))
  st.s.fixtures.set(9999, { match_id: 9999, league_id: 1, week: 5 }); st.s.fixtures.set(9998, { match_id: 9998, league_id: 1, week: 4 }); st.s.fixtures.set(9997, { match_id: 9997, league_id: 2, week: 11 })
  nowT += 7 * HOUR
  await runWith(st, scriptedFetch((k, init) => (init.headers['If-None-Match'] ? res(304, '') : k.startsWith('fixtures:') ? res(500, '') : okScript(k))))
  eq([st.s.fixtures.has(9999), st.s.fixtures.has(9998), st.s.fixtures.has(9997)], [true, true, true], '304 / error never prune fixtures')
  nowT += 7 * HOUR
  await runWith(st, scriptedFetch(k => (k.startsWith('fixtures:') ? res(200, { league_id: +k.split(':')[1], selected_week: 5, available_weeks: [5], data_tr: [], data_en: [] }) : okScript(k))))
  eq([st.s.fixtures.has(9999), st.s.fixtures.has(9997)], [true, true], 'an empty 200 never prunes fixtures')
  nowT += 7 * HOUR
  await runWith(st, scriptedFetch(okScript))
  eq([st.s.fixtures.has(9999), st.s.fixtures.has(9998), st.s.fixtures.has(9997), st.s.fixtures.has(1005)], [false, false, true, true],
    'a non-empty 200 for (league, week) drops that week\'s match ids it no longer lists; other weeks / leagues untouched')
}
{
  nowT = Date.UTC(2026, 10, 23, 9, 0, 0)
  const st = memStore(); const bad = () => ({ status: 404, ok: false, headers: hdrs({}), body: { cancel: async () => {} } })
  const f1 = scriptedFetch(okScript, bad)
  const o1 = await runWith(st, f1)
  const first = f1.logoCalls
  check(first > 0 && first <= 40, `first run tries logos within the cap, tried ${first}`)
  eq([st.s.logoFail.size > 0, o1.logos.copied], [true, 0], 'failures are persisted')
  nowT += 7 * HOUR
  const f2 = scriptedFetch(okScript, bad)
  await runWith(st, f2)
  eq(f2.logoCalls, 0, 'a source that failed under 24 h ago is not refetched')
  nowT += 18 * HOUR
  const f3 = scriptedFetch(okScript, bad)
  await runWith(st, f3)
  eq(f3.logoCalls, first, 'after 24 h each failed source is retried once')
  eq([...st.s.logoFail.values()].every(x => x.fail_count === 2), true, 'fail_count grows')
  const st2 = memStore(); const f4 = scriptedFetch(() => res(403, { message: 'x' }))
  st2.s.standings.set('1:1', { league_id: 1, team_id: 1, source_logo_url: 'https://ktff.org/l/1.png' })
  await runWith(st2, f4)
  eq(f4.logoCalls, 0, 'no logo fetch after a 403 stop')
  const st3 = memStore(); const f5 = scriptedFetch(() => res(500, ''))
  st3.s.standings.set('1:1', { league_id: 1, team_id: 1, source_logo_url: 'https://ktff.org/l/1.png' })
  await runWith(st3, f5)
  eq(f5.logoCalls, 0, 'no logo fetch when no KTFF request succeeded')
}
{
  nowT = Date.UTC(2026, 10, 23, 9, 0, 0)
  const t0 = nowT
  const st = memStore()
  const fx = scriptedFetch(k => { nowT += 40000; return okScript(k) })
  const out = await runWith(st, fx)
  check(fx.calls.length >= 1 && fx.calls.length <= 2, `deadline stops new requests (spent ${fx.calls.length})`)
  eq(out.deadline, true, 'summary says the deadline was hit')
  check(nowT - t0 <= 90000 + 40000, 'run ends near the deadline')
  eq(st.s.states.get('standings').last_status, 200, 'state of what ran is saved')
}

// team identity: a fixture side is tied to a standings team_id inside its own league, or stays NULL and is counted
let teamScriptShared = null   // the same scenario, reused by the run-record checks below (it leaves 3 sides unresolved)
{
  const SHARED = 'https://ktff.org/logos/shared.png', UNK = 'https://ktff.org/logos/unknown.png'
  const teamStandings = {
    data: [
      { league_id: 1, name_tr: 'L1', name_en: 'L1', logo: '',
        data_tr: [row(1, 11, 'Çetinkaya'), row(2, 12, 'MTG', { team_logo: SHARED }), row(3, 13, 'Yenicami', { team_logo: SHARED }), row(4, 14, 'Dup'), row(5, 15, 'Dup')],
        data_en: [row(1, 11, 'Cetinkaya'), row(2, 12, 'MTG', { team_logo: SHARED }), row(3, 13, 'Yenicami', { team_logo: SHARED }), row(4, 14, 'Dup'), row(5, 15, 'Dup')] },
      { league_id: 2, name_tr: 'L2', name_en: 'L2', logo: '', data_tr: [row(1, 21, 'Zed')], data_en: [row(1, 21, 'Zed')] },
    ],
  }
  const mt = (id, ht, hl, at, al) => m(id, ht, at, '', '', '2026-11-29 15:00', { home_logo: hl, away_logo: al })
  const fixturesFor = L => ({ league_id: L, selected_week: 5, available_weeks: [5], data_tr: L === 1
    ? [mt(1, 'Wrong', 'https://ktff.org/logos/11.png', 'MTG', SHARED), mt(2, 'Yenicami', SHARED, 'Dup', UNK), mt(3, 'Zed', UNK, 'Cetinkaya2', UNK)]
    : [mt(4, 'Zed', UNK, 'Çetinkaya', UNK)],
  data_en: L === 1
    ? [mt(1, 'Wrong', 'https://ktff.org/logos/11.png', 'MTG', SHARED), mt(2, 'Yenicami', SHARED, 'Dup', UNK), mt(3, 'Zed', UNK, 'Cetinkaya', UNK)]
    : [mt(4, 'Zed', UNK, 'Çetinkaya', UNK)] })
  const teamScript = (inm304) => k => {
    if (inm304) return res(304, '')
    if (k === 'standings') return res(200, teamStandings, { etag: '"t1"' })
    return res(200, fixturesFor(+k.split(':')[1]), { etag: `"tf-${k}"` })
  }
  teamScriptShared = teamScript
  const ids = st => [1, 2, 3, 4].map(i => [st.s.fixtures.get(i)?.home_team_id ?? null, st.s.fixtures.get(i)?.away_team_id ?? null])
  nowT = Date.UTC(2026, 10, 23, 9, 0, 0)
  const st = memStore(); const fx = scriptedFetch(teamScript(false))
  const out = await runWith(st, fx)
  const got = ids(st)
  eq(got[0][0], 11, 'team id: unique logo resolves (name is wrong on purpose)')
  eq(got[0][1], 12, 'team id: logo shared by two teams falls to the exact name')
  eq(got[1][0], 13, 'team id: shared logo + unique name resolves to that team, not the first logo owner')
  eq(got[2][1], 11, 'team id: tr name missing, unique en name resolves')
  eq(got[1][1], null, 'team id: duplicated name stays NULL (not guessed)')
  eq(got[2][0], null, 'team id: a name that exists only in the OTHER league stays NULL (league 1 side "Zed")')
  eq(got[3], [21, null], 'team id: league 2 resolves within league 2 and does not take a league 1 name')
  eq(out.teams.unresolved_sides, 3, 'unresolved sides are counted per run')
  eq(out.ok, true, 'unresolved sides never turn the run red')
  eq(fx.calls.map(c => c.k), ['standings', 'fixtures:1:now', 'fixtures:2:now'], 'request list for the team scenario')
  eq(resolveTeamId({ logo: null, tr: null, en: null }, [{ team_id: 1, team_tr: null, team_en: null, source_logo_url: null }]), null, 'a side with nothing never matches a team with nothing')
  // a 304 day: ids lost on stored rows are re-resolved from the STORED standings, with no extra request
  for (const x of st.s.fixtures.values()) { x.home_team_id = null; x.away_team_id = null }
  nowT += 10 * MIN
  const fx304 = scriptedFetch(teamScript(true))
  const out304 = await runWith(st, fx304)
  eq(ids(st), got, 'team id: a 304 day re-resolves the NULL sides from the stored standings (same result as the 200 day)')
  eq([out304.teams.unresolved_sides, fx304.calls.length], [3, 3], '304 day: same unresolved count, still only the 3 requests')
}
// request count: team resolution adds no KTFF request (counts measured on the code before this change: 10 / 10)
{
  nowT = Date.UTC(2026, 10, 23, 9, 0, 0)
  const st = memStore(); const fx = scriptedFetch(okScript)
  await runWith(st, fx)
  eq(fx.calls.length, 10, 'request count unchanged: first full run spends 10')
  nowT += 10 * MIN
  const fx2 = scriptedFetch((k, init) => (init.headers['If-None-Match'] ? res(304, '') : okScript(k)))
  await runWith(st, fx2)
  eq(fx2.calls.length, 10, 'request count unchanged: a full 304 run spends 10')
}

// NEXT WEEK ON EVERY RUN: kick-off times KTFF publishes before it switches its current week
{
  const wk = (L, w, time, o = {}) => ({ league_id: L, name_tr: `L${L}`, name_en: `L${L}`, logo: '', selected_week: w, available_weeks: o.avail ?? [4, 5, 6],
    data_tr: o.empty ? [] : [m(L * 1000 + w, 'H', 'A', '', '', time)], data_en: [] })
  // w6 = the kick-off text week 6 carries; over = per-endpoint replacement answers
  const script = (w6, over = {}, avail) => (k, init) => {
    if (over[k]) return over[k]()
    if (k === 'standings') return res(200, standingsJson, { etag: '"s"' })
    const [, L, w] = k.split(':')
    const body = wk(+L, w === 'now' ? 5 : +w, w === '6' ? w6 : '2026-11-22 15:00', { avail })
    const etag = `"${k}-${w === '6' ? w6 : 'x'}"`
    return init.headers['If-None-Match'] === etag ? res(304, '') : res(200, body, { etag })
  }
  const TBD = '2026-11-29 00:00', REAL = '2026-11-28 14:00'
  const wk6 = (st, L = 1) => st.s.fixtures.get(L * 1000 + 6)
  const start = async () => { nowT = Date.UTC(2026, 10, 23, 9, 0, 0); const st = memStore(); await runWith(st, scriptedFetch(script(TBD))); nowT += 6 * HOUR; return st }

  let st = await start()
  eq(wk6(st).match_local, TBD, 'next week: the placeholder is stored first')
  let fx = scriptedFetch(script(REAL)); let out = await runWith(st, fx)
  eq([1, 2].map(L => [wk6(st, L).match_local, wk6(st, L).kickoff_at]), [[REAL, '2026-11-28T12:00:00.000Z'], [REAL, '2026-11-28T12:00:00.000Z']], 'next week: a published kick-off replaces 00:00 while KTFF is still on the current week')
  eq([st.s.leagues.get(1).current_week, st.s.leagues.get(2).current_week, st.s.leagues.get(1).available_weeks], [5, 5, [4, 5, 6]], 'next week: the current week and the week list do not move')
  eq([fx.calls.length, out.ok], [7, true], 'next week: a steady run spends 7 requests')
  nowT += 6 * HOUR; fx = scriptedFetch(script('2026-11-28 17:00')); await runWith(st, fx)
  eq(wk6(st).match_local, '2026-11-28 17:00', 'next week: a moved kick-off is picked up too')
  nowT += 6 * HOUR; fx = scriptedFetch(script('2026-11-28 17:00')); await runWith(st, fx)
  eq(st.s.states.get('fixtures:1:6').last_status, 304, 'next week: unchanged = 304, with the stored ETag')

  // not listed by KTFF: no request
  nowT = Date.UTC(2026, 10, 23, 9, 0, 0); st = memStore(); fx = scriptedFetch(script(REAL, {}, [4, 5])); await runWith(st, fx)
  eq(fx.calls.some(c => c.k.endsWith(':6')), false, 'next week: not in the week list = not requested')
  nowT = Date.UTC(2026, 10, 23, 9, 0, 0); st = memStore(); fx = scriptedFetch(script(REAL, {}, [4, 5, 7])); await runWith(st, fx)
  eq(fx.calls.filter(c => c.k === 'fixtures:1:7').length, 1, 'next week: a gap in the week list takes the nearest later week, once')

  // failures of the next week alone never stop the scores; its own clock is kept
  for (const [name, bad, waitMin] of [['404', () => res(404, ''), 60], ['500', () => res(500, ''), 15], ['network', () => { throw new Error('down') }, 15]]) {
    st = await start(); const held = wk6(st).match_local; const n = st.s.fixtures.size
    out = await runWith(st, scriptedFetch(script(REAL, { 'fixtures:1:6': bad })))
    eq([wk6(st).match_local, st.s.fixtures.size, wk6(st, 2).match_local], [held, n, REAL], `next week ${name}: nothing deleted or changed, the other league still updated`)
    eq([out.ok, out.next_allowed_at, st.s.states.get('standings').next_allowed_at ?? null], [false, null, null], `next week ${name}: recorded as a failure, but the global gate stays open`)
    eq(st.s.states.get('fixtures:1:6').next_allowed_at, new Date(nowT + waitMin * MIN).toISOString(), `next week ${name}: its own clock`)
    nowT += (waitMin - 1) * MIN; fx = scriptedFetch(script(REAL)); const held2 = await runWith(st, fx)
    eq([fx.calls.some(c => c.k === 'fixtures:1:6'), fx.calls.some(c => c.k === 'fixtures:1:now')], [false, true], `next week ${name}: inside its clock it is skipped, this week still runs`)
    eq([held2.ok, ktffRunRecord(held2)], [false, ktffRunRecord(out)], `next week ${name}: a run that skips it is still red with the same reason (no false "recovered")`)
    nowT += 2 * MIN; const back = await runWith(st, scriptedFetch(script(REAL)))
    eq([wk6(st).match_local, st.s.states.get('fixtures:1:6').fail_count, back.ok], [REAL, 0, true], `next week ${name}: retried after its clock, then green`)
  }
  for (const s of [403, 429]) {
    st = await start(); fx = scriptedFetch(script(REAL, { 'fixtures:1:6': () => res(s, '') })); out = await runWith(st, fx)
    eq([fx.calls.at(-1).k, st.s.states.get('standings').next_allowed_at], ['fixtures:1:6', out.next_allowed_at], `next week ${s}: everything stops and the global gate closes`)
    check(out.next_allowed_at !== null, `next week ${s}: the gate has a time`)
  }
  // an answer labelled as another week or league is refused before any write (it would overwrite and prune that other week)
  for (const [name, o] of [['the current week', { selected_week: 5 }], ['the other league', { league_id: 2 }]]) {
    st = await start(); const before = st.s.fixtures.size
    const answer = { ...wk(1, 6, REAL), name_tr: 'BAD', data_tr: [m(777, 'H', 'A', '', '', REAL)], ...o }
    out = await runWith(st, scriptedFetch(script(TBD, { 'fixtures:1:6': () => res(200, answer, { etag: '"bad"' }) })))
    eq([st.s.fixtures.has(777), st.s.fixtures.has(1005), st.s.fixtures.has(2006), st.s.fixtures.size], [false, true, true, before], `next week labelled ${name}: nothing written, nothing deleted`)
    eq([...st.s.leagues.values()].some(x => x.name_tr === 'BAD'), false, `next week labelled ${name}: leagues untouched`)
    eq([ktffRunRecord(out).errorClass, st.s.states.get('fixtures:1:6').etag === '"bad"', st.s.states.get('standings').next_allowed_at ?? null], ['ktff_bad_body', false, null], `next week labelled ${name}: recorded as a bad answer, its ETag not kept, scores not held back`)
  }
  // a first run whose next-week request fails: backfill does not ask again in the same run
  nowT = Date.UTC(2026, 10, 23, 9, 0, 0); st = memStore(); fx = scriptedFetch(script(REAL, { 'fixtures:1:6': () => res(500, '') })); await runWith(st, fx)
  eq(fx.calls.filter(c => c.k === 'fixtures:1:6').length, 1, 'next week: a failed first request is not repeated by backfill')
  // our own write failing for next week only
  nowT = Date.UTC(2026, 10, 23, 9, 0, 0); st = memStore()
  { const put = st.upsertFixtures; st.upsertFixtures = async rows => { if (rows.some(x => x.league_id === 1 && x.week === 6)) throw new Error('db down'); return put(rows) } }
  out = await runWith(st, scriptedFetch(script(REAL)))
  eq([out.ok, out.next_allowed_at, st.s.states.get('fixtures:1:6').fail_count, st.s.fixtures.has(1005)], [false, null, 1, true], 'next week: a failed write is red but does not hold back this week')
  // last week of the season
  nowT = Date.UTC(2026, 10, 23, 9, 0, 0); st = memStore(); fx = scriptedFetch(script(REAL, {}, [3, 4, 5])); out = await runWith(st, fx)
  eq([out.ok, fx.calls.some(c => c.k.endsWith(':6'))], [true, false], 'last week of the season: no next week, the run is fine')
  // KTFF switches its week between runs: 6 is next, then current (played), then previous (a late correction)
  {
    nowT = Date.UTC(2026, 10, 23, 9, 0, 0); st = memStore()
    const at = (cur, sc) => (k, init) => {
      if (k === 'standings') return res(200, standingsJson, { etag: '"s"' })
      const [, L, w] = k.split(':'); const n = w === 'now' ? cur : +w
      const body = { ...wk(+L, n, REAL, { avail: [4, 5, 6, 7] }), data_tr: [m(+L * 1000 + n, 'H', 'A', n === 6 ? sc : '', n === 6 ? sc : '', REAL)] }
      const etag = `"${L}-${n}-${n === 6 ? sc : ''}"`
      return init.headers['If-None-Match'] === etag ? res(304, '') : res(200, body, { etag })
    }
    const seen = []
    for (const [cur, sc] of [[5, ''], [6, ''], [6, '2'], [7, '2'], [7, '3']]) {
      out = await runWith(st, scriptedFetch(at(cur, sc))); nowT += 6 * HOUR
      seen.push([out.ok, st.s.leagues.get(1).current_week, wk6(st)?.match_local, wk6(st)?.home_score ?? ''])
    }
    eq(seen, [[true, 5, REAL, ''], [true, 6, REAL, ''], [true, 6, REAL, '2'], [true, 7, REAL, '2'], [true, 7, REAL, '3']], 'week switch: next -> current -> previous keeps the match, its time and its latest score')
    eq(st.s.deletes, 0, 'week switch: nothing deleted')
  }
  // an empty answer keeps what we hold
  st = await start(); await runWith(st, scriptedFetch(script(REAL, { 'fixtures:1:6': () => res(200, wk(1, 6, '', { empty: true })) })))
  eq(wk6(st).match_local, TBD, 'next week: an empty answer deletes nothing')
  // team ids: a reminder for a TEAM follower needs them before the week becomes current
  st = await start(); Object.assign(wk6(st), { home_team_id: null, away_team_id: null, home_source_logo_url: 'https://ktff.org/logos/11.png' })
  const teams = await st.loadStandingsTeams(); const want = resolveTeamId({ logo: 'https://ktff.org/logos/11.png', tr: 'H', en: null }, teams.filter(t => t.league_id === 1))
  out = await runWith(st, scriptedFetch(script(TBD)))
  check(want !== null, 'positive control: the logo resolves to a team')
  eq(wk6(st).home_team_id, want, 'next week: missing team ids are resolved on a 304 day too')
  eq(out.teams.unresolved_sides, [1, 2].reduce((n, L) => n + ['home_team_id', 'away_team_id'].filter(c => st.s.fixtures.get(L * 1000 + 5)[c] == null).length, 0), 'the unresolved count stays about the current week')
}
// the whole feed answers 404 (it moved, 2026-12-15): tried again after 1 hour, not 6
{
  nowT = Date.UTC(2026, 10, 23, 9, 0, 0)
  const st = memStore(); await runWith(st, scriptedFetch(okScript)); const n = st.s.fixtures.size
  nowT += 6 * HOUR; await runWith(st, scriptedFetch(() => res(404, '')))
  eq([st.s.states.get('standings').next_allowed_at, st.s.fixtures.size], [new Date(nowT + HOUR).toISOString(), n], 'a 404 feed: the gate is 1 hour, nothing deleted')
  nowT += 59 * MIN; eq((await runWith(st, scriptedFetch(okScript))).skipped, 'backoff', 'a 404 feed: still waiting at 59 minutes')
  nowT += MIN; eq((await runWith(st, scriptedFetch(okScript))).ok, true, 'a 404 feed: back after 1 hour')
}

// the function deployed BEFORE migration 20261275: the team id columns are not there yet (PGRST204 from PostgREST, or 42703)
for (const code of ['PGRST204', '42703']) {
  nowT = Date.UTC(2026, 10, 23, 9, 0, 0)
  const st = memStore(); st.s.noTeamCols = code; const fx = scriptedFetch(teamScriptShared(false))
  const out = await runWith(st, fx)
  eq([out.ok, st.s.fixtures.size], [true, 4], `old schema (${code}): the run is ok and every fixture is stored`)
  eq([...st.s.fixtures.values()].some(x => 'home_team_id' in x || 'away_team_id' in x), false, `old schema (${code}): stored without team ids`)
  eq(st.s.upserts, [3, 3, 1], `old schema (${code}): league 1 refused once then retried once without ids; league 2 goes straight without`)
  eq(st.s.unresolvedCalls, 0, `old schema (${code}): step 4b skipped`)
  eq(out.teams.unresolved_sides, null, `old schema (${code}): no unresolved count claimed`)
  eq(fx.calls.length, 3, `old schema (${code}): request count unchanged`)
  eq(out.endpoints.every(e => e.status === 200), true, `old schema (${code}): no endpoint recorded as failed`)
}
{
  // not a missing-column error: still a store failure, never retried without ids
  nowT = Date.UTC(2026, 10, 23, 9, 0, 0)
  const st = memStore(); st.s.noTeamCols = 'XX000'; const fx = scriptedFetch(teamScriptShared(false))
  const out = await runWith(st, fx)
  eq(out.ok, false, 'another upsert error is still a failed run (no silent retry)')
  eq(st.s.fixtures.size, 0, 'another upsert error: nothing stored')
}

// the handler gate
const mkReq = (method, auth) => new Request('https://x.test/', { method, headers: auth ? { authorization: auth } : {} })
const jwt = role => 'h.' + Buffer.from(JSON.stringify({ role })).toString('base64url') + '.s'
const noClient = () => { throw new Error('must not reach the database') }
const env = () => 'sb_secret_test'
eq((await handle(mkReq('POST', 'Bearer ' + jwt('anon')), noClient, env)).status, 403, 'anon key refused')
eq((await handle(mkReq('POST', null), noClient, env)).status, 403, 'no token refused')
eq((await handle(mkReq('POST', 'Bearer ' + jwt('authenticated')), noClient, env)).status, 403, 'user token refused')

// run records (Data jobs): one ok/failed row per run that ran; nothing for a refused caller, wrong method or back-off skip
const svcReq = (method = 'POST') => mkReq(method, 'Bearer ' + env())
const envFull = k => (k.endsWith('_URL') ? 'https://proj.supabase.co' : 'sb_secret_test') // handle() asks for the URL and the service key by name
const withRpc = (ktff, rpc = async () => ({ ok: true, status: 200, json: async () => null })) => {
  const rpcCalls = []
  const fx = async (url, init) => {
    if (String(url).includes('/rest/v1/rpc/')) { rpcCalls.push({ url: String(url), body: JSON.parse(init.body), auth: init.headers.Authorization }); return rpc(url, init) }
    return ktff(url, init)
  }
  fx.rpcCalls = rpcCalls
  return fx
}
const recOf = fx => fx.rpcCalls.map(c => [c.url.split('/rpc/')[1], c.body.p_job, c.body.p_outcome, c.body.p_error_class, c.body.p_source])
const runHandle = (st, ktffFx, rpc) => { const fx = withRpc(ktffFx, rpc); return handle(svcReq(), stubClient, envFull, fx, st ? { store: st } : {}).then(r => ({ r, fx })) }
const RPC = 'record_data_job_run'
const stubClient = () => ({ from() { throw new Error('db down') }, storage: { from: () => ({ upload: async () => ({ error: null }), getPublicUrl: p => ({ data: { publicUrl: 'https://proj.supabase.co/' + p } }) }) } })
{
  eq(KTFF_JOB, 'live-scores-ktff', 'job key')
  nowT = Date.now()
  const st = memStore()
  let { r, fx } = await runHandle(st, scriptedFetch(okScript))
  eq([r.status, (await r.json()).ok], [200, true], 'handler still answers 200 ok')
  eq(recOf(fx), [[RPC, 'live-scores-ktff', 'ok', null, 'edge']], 'a 200 run records exactly one ok row')
  check(Math.abs(Date.parse(fx.rpcCalls[0].body.p_started_at) - Date.now()) < 60000, 'p_started_at is the run start')
  ;({ r, fx } = await runHandle(st, scriptedFetch((k, init) => (init.headers['If-None-Match'] ? res(304, '') : okScript(k)))))
  eq(recOf(fx), [[RPC, 'live-scores-ktff', 'ok', null, 'edge']], 'an all-304 run records ok')
  for (const [name, script, cls] of [
    ['403 on standings', () => res(403, { message: 'x' }), 'ktff_forbidden'],
    ['429', () => res(429, '', { 'retry-after': '60' }), 'ktff_rate_limited'],
    ['500', () => res(500, ''), 'ktff_server_error'],
    ['404', () => res(404, ''), 'ktff_http_error'],
    ['non-JSON 200', () => res(200, '<html>x</html>'), 'ktff_bad_body'],
    ['network error', () => { throw new Error('boom') }, 'ktff_network'],
    ['one fixtures endpoint failing, standings ok', k => (k === 'fixtures:2:now' ? res(500, '') : okScript(k)), 'ktff_server_error'],
    ['429 on a fixtures endpoint while standings ok', k => (k === 'fixtures:1:now' ? res(429, '', { 'retry-after': '60' }) : okScript(k)), 'ktff_rate_limited'],
    ['a back-week fixtures endpoint failing', k => (k === 'fixtures:1:4' ? res(404, '') : okScript(k)), 'ktff_http_error'],
  ]) {
    ;({ r, fx } = await runHandle(memStore(), scriptedFetch(script)))
    eq([r.status, recOf(fx)], [200, [[RPC, 'live-scores-ktff', 'failed', cls, 'edge']]], `${name}: failed ${cls}, response unchanged`)
  }
  const sf = memStore(); sf.s.failOn = 'standings'
  ;({ fx } = await runHandle(sf, scriptedFetch(okScript)))
  eq(recOf(fx), [[RPC, 'live-scores-ktff', 'failed', 'store_failed', 'edge']], 'a store write failing records store_failed')
  // precedence: 500 first in run order, then 429 on a later endpoint: rate_limited wins; 403 beats both
  eq(ktffRunRecord({ skipped: null, endpoints: [{ endpoint: 'standings', status: 500, outcome: 'http' }, { endpoint: 'f', status: 429, outcome: 'http' }] }), { outcome: 'failed', errorClass: 'ktff_rate_limited' }, 'rate_limited beats server_error')
  eq(ktffRunRecord({ skipped: null, endpoints: [{ endpoint: 'a', status: 429, outcome: 'http' }, { endpoint: 'b', status: 403, outcome: 'http' }, { endpoint: 'c', status: 0, outcome: 'network' }] }).errorClass, 'ktff_forbidden', 'forbidden beats all')
  eq(ktffRunRecord({ skipped: null, endpoints: [{ endpoint: 'a', status: 0, outcome: 'network' }, { endpoint: 'b', status: 500, outcome: 'http' }] }).errorClass, 'ktff_network', 'otherwise first in run order')
  eq([ktffRunRecord({ skipped: 'backoff', endpoints: [] }), ktffRunRecord(null)], [null, null], 'a skipped run has no record')
  eq(ktffRunRecord({ skipped: null, endpoints: [] }), { outcome: 'failed', errorClass: 'run_error' }, 'a run that attempted nothing is not a success')
  // back-off skip: zero RPC calls
  nowT = Date.now()
  const sb = memStore(); sb.s.states.set('standings', { endpoint: 'standings', next_allowed_at: new Date(Date.now() + HOUR).toISOString(), fail_count: 1 })
  ;({ r, fx } = await runHandle(sb, scriptedFetch(okScript)))
  eq([(await r.json()).skipped, fx.rpcCalls.length], ['backoff', 0], 'back-off skip writes nothing')
  // refused caller / wrong method: nothing
  const fx403 = withRpc(scriptedFetch(okScript))
  eq((await handle(mkReq('POST', 'Bearer ' + jwt('anon')), noClient, envFull, fx403)).status, 403, 'refused caller still 403')
  eq((await handle(svcReq('GET'), noClient, envFull, fx403, { store: memStore() })).status, 405, 'GET still 405')
  eq(fx403.rpcCalls.length, 0, '403 / 405 write nothing')
  // a thrown error in the run: failed run_error, response still 500
  ;({ r, fx } = await runHandle(null, scriptedFetch(okScript)))
  eq([r.status, recOf(fx)], [500, [[RPC, 'live-scores-ktff', 'failed', 'run_error', 'edge']]], 'a thrown run records run_error and answers 500 as before')
  // fail-open: the record failing, throwing or hanging changes nothing in the response
  const base = await (await runHandle(memStore(), scriptedFetch(okScript))).r.json()
  const strip = o => JSON.stringify({ ...o, ms: 0, log: 0 })
  for (const [name, rpc] of [['500', async () => ({ ok: false, status: 500, json: async () => null })], ['throws', async () => { throw new Error('down') }]]) {
    ;({ r, fx } = await runHandle(memStore(), scriptedFetch(okScript), rpc))
    const body = await r.json()
    eq([r.status, strip(body), body.log], [200, strip(base), base.log], `record RPC ${name}: same status, body and log lines`)
    eq(fx.rpcCalls.length, 1, `record RPC ${name}: one attempt, no retry`)
  }
  // run detail: the unresolved-side count reaches data_job_run_set_detail with the id the record call returned
  const withId = id => async (url) => ({ ok: true, status: 200, json: async () => (String(url).endsWith('/record_data_job_run') ? id : true) })
  const detailCalls = fx => fx.rpcCalls.filter(c => c.url.endsWith('/data_job_run_set_detail')).map(c => c.body)
  {
    // unresolved sides present: a league-1 fixture whose two sides match no standings team
    const unresolvedScript = teamScriptShared(false)
    const baseRun = await runHandle(memStore(), scriptedFetch(unresolvedScript), withId(77))
    const bd = await baseRun.r.json()
    eq(bd.teams.unresolved_sides, 3, 'the response carries the unresolved count (3 sides in the team scenario)')
    eq(detailCalls(baseRun.fx), [{ p_run_id: 77, p_detail: { unresolved_sides: bd.teams.unresolved_sides } }], 'the count reaches the detail call with the run id the record returned')
    eq(recOf(baseRun.fx).filter(x => x[0] === RPC), [[RPC, 'live-scores-ktff', 'ok', null, 'edge']], 'a run with unresolved sides is still recorded ok')
    eq(baseRun.fx.rpcCalls.map(c => c.url.split('/rpc/')[1]), [RPC, 'data_job_run_set_detail'], 'record first, then the detail')
    // a failing / throwing / hanging detail call changes nothing in the response
    const strip2 = o => JSON.stringify({ ...o, ms: 0, log: 0 })
    for (const [name, rpc] of [['500', async (u) => (String(u).endsWith('/record_data_job_run') ? { ok: true, status: 200, json: async () => 77 } : { ok: false, status: 500, json: async () => null })],
                               ['throws', async (u) => { if (String(u).endsWith('/record_data_job_run')) return { ok: true, status: 200, json: async () => 77 }; throw new Error('down') }]]) {
      const x = await runHandle(memStore(), scriptedFetch(unresolvedScript), rpc)
      const body = await x.r.json()
      eq([x.r.status, strip2(body)], [200, strip2(bd)], `detail RPC ${name}: same status and body`)
      eq(detailCalls(x.fx).length, 1, `detail RPC ${name}: one attempt, no retry`)
    }
    // no run id (record failed, or answered nothing): no detail call
    const noId = await runHandle(memStore(), scriptedFetch(unresolvedScript))
    eq(detailCalls(noId.fx).length, 0, 'no run id from the record: no detail call')
    // a failed run still records failed and sets no detail from a missing count
    const failed = await runHandle(memStore(), scriptedFetch(() => res(500, '')), withId(78))
    eq(recOf(failed.fx).filter(x => x[0] === RPC)[0].slice(2, 4), ['failed', 'ktff_server_error'], 'a failed run records failed')
  }
  const t0 = Date.now()
  const keepAlive = setTimeout(() => {}, 9000) // AbortSignal.timeout is unref'd in Node
  ;({ r, fx } = await runHandle(memStore(), scriptedFetch(okScript), (u, init) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted'))))))
  eq([r.status, strip(await r.json())], [200, strip(base)], 'record RPC hanging: same response')
  clearTimeout(keepAlive)
  check(Date.now() - t0 < 9000, 'a hanging record is cut off by the 5 s timeout')
}

if (problems.length) {
  console.error('ktff sync check FAILED:')
  for (const p of problems) console.error('  - ' + p)
  process.exit(1)
}
console.log('ktff sync check: OK (parsing, Famagusta time, back-off, 200/304/403/429, runs, logo guard, caller gate, run records)')
