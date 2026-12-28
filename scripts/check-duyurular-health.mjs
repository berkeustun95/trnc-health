#!/usr/bin/env node
// ─── duyurular:health — is the announcements pipeline alive? ─────────────────
//
//   npm run duyurular:health            exit 1 when any check fails (daily-health)
//   npm run duyurular:health -- --self  offline boundary test
//
// Five questions (Berke 2026-10-11; 5 added 2026-10-17), each answered from the thing itself:
//   1. a successful fetch in the last 2 h      max(announcement_sources.last_ok_at)
//   2. no source failing 3+ runs in a row      consecutive_failures >= 3 — a WARNING for a few
//                                              sources (their site, not our pipeline), RED only when
//                                              MANY_DOWN_MIN+ or MANY_DOWN_SHARE of active sources fail
//                                              at once, counted as distinct SITES (2026-12-28: 7 mebnet.net
//                                              sources of one ministry down turned daily-health red)
//                                              (2026-11-14: three dead sites kept daily-health
//                                              red for 16 days and hid the next real failure)
//   3. a new item in the last 3 days           max(announcements.created_at)
//   4. the Home banner count is readable       the banner's own query, AS ANON (the role the
//                                              app reads with; a service-role read would pass
//                                              even if RLS had locked users out)
//   5. no red duyurular-fetch run in 24 h      the workflow's own runs (GitHub API, GITHUB_TOKEN
//                                              with actions: read). Questions 1–4 read the DB, so
//                                              a red run that wrote nothing new left them unchanged:
//                                              run 39004347106 (2026-10-17) failed, the chain went
//                                              on, and nothing here would have named it.
// Read-only. Needs the service-role key for 1–3 (announcement_sources has no client access):
// the repo secret in CI; no Mac holds one.

import { readFileSync, existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { serviceRoleKey } from './lib/prod-write-guard.mjs'
import { closingSoonRange } from '../constants/duyurular.js'
import { CERT_CLASS } from './duyurular/lib/runhealth.mjs'
import { writeVerdict, today, dateOf, addMs, isOutsideError, validateItem } from './lib/health-verdict.mjs'
import { manyDownItem, fetcherChangedSince, thresholdAnchor, siteOf, siteCount } from './duyurular/lib/healthverdict.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const MAX_FETCH_GAP_H = 2
export const FAILING_RUNS = 3
export const MAX_NO_NEW_DAYS = 3
export const RED_RUN_WINDOW_H = 24
export const CERT_GROUP_MIN = 3
export const MANY_DOWN_MIN = 5
export const MANY_DOWN_SHARE = 0.2

// Question 2 split in two. A few sources failing = those sites are down: a warning, listed in
// its own issue by daily-health. Many at once = something on OUR side (network, certificates,
// the fetcher): red.
// 2026-12-28: the rule counts distinct SITES (`sites` = { failing, active }, default = source counts).
export function sourcesDown(failing, active, sites = { failing: failing.length, active }) {
  if (!failing.length) return {}
  const many = sites.failing >= MANY_DOWN_MIN || (sites.active > 0 && sites.failing / sites.active >= MANY_DOWN_SHARE)
  const line = `${failing.length} of ${active} source(s) (${sites.failing} site(s)) failing ${FAILING_RUNS}+ runs in a row: ${failing.join(', ')}`
  return many ? { problem: `${line} — too many at once to be their sites` } : { warning: line }
}

// 2026-10-17: 13 gov.ct.tr sources failed 190 runs with UNABLE_TO_VERIFY_LEAF_SIGNATURE and this
// check said only "13 source(s) failing". When CERT_GROUP_MIN+ failing sources share one TLS
// error class (the fetcher writes `[CLASS] …` into last_error), name it as a certificate change
// on their common domain. Output carries the class and the domain only (this log is public).
const commonSuffix = hosts => {
  const parts = hosts.map(h => h.split('.').reverse())
  const out = []
  for (let i = 0; parts.every(p => p[i] !== undefined && p[i] === parts[0][i]); i++) out.push(parts[0][i])
  return out.length >= 2 ? out.reverse().join('.') : hosts.slice().sort().join(', ')
}
export function certGroupRows(failingRows) {
  const by = new Map()
  for (const r of failingRows) {
    const cls = (/^\[([A-Z0-9_]+)\]/.exec(r.last_error || '') || [])[1]
    if (!cls || !CERT_CLASS.test(cls)) continue
    let host = ''
    try { host = new URL(r.url).host } catch { continue }
    if (!by.has(cls)) by.set(cls, { hosts: [], rows: [] })
    by.get(cls).hosts.push(host)
    by.get(cls).rows.push(r)
  }
  return [...by].filter(([, g]) => g.hosts.length >= CERT_GROUP_MIN).map(([cls, g]) => ({ cls, hosts: g.hosts, rows: g.rows }))
}
export function certGroups(failingRows) {
  return certGroupRows(failingRows).map(({ cls, hosts }) => `certificate change on ${commonSuffix([...new Set(hosts)])}: ${hosts.length} sources fail with ${cls} (fix the chain in scripts/duyurular/lib/ca.mjs; never disable verification)`)
}
const H = 36e5, D = 864e5

// Question 5, red fetch runs (Berke 2026-10-19). Red when the LATEST completed run is red, or when
// 2+ runs in a row are red; one isolated red run is a warning. Run 39203331829 (27 sources timed
// out in 85 s, clean runs either side) kept the old "any red in 24 h" rule red for a whole day.
// `seq` is newest first; a run that is neither green nor red (cancelled, skipped) says nothing
// and is left out, so red · cancelled · red still counts as two in a row.
const RED_CONCLUSIONS = ['failure', 'timed_out', 'startup_failure']
export function runVerdict(seq = []) {
  const judged = seq.filter(r => r.conclusion === 'success' || RED_CONCLUSIONS.includes(r.conclusion))
  const isRed = r => RED_CONCLUSIONS.includes(r.conclusion)
  const label = r => `${r.id} (${r.conclusion})`
  const red = judged.filter(isRed)
  if (judged[0] && isRed(judged[0])) return { problem: `latest duyurular-fetch run is red: ${label(judged[0])}`, red, code: 'duyurular_fetch_red' }
  const streak = judged.findIndex((r, i) => i > 0 && isRed(r) && isRed(judged[i - 1]))
  if (streak > 0) return { problem: `2+ duyurular-fetch runs red in a row: ${label(judged[streak])}, ${label(judged[streak - 1])}`, red, code: 'duyurular_fetch_red_streak', newer: judged[streak - 1], older: judged[streak] }
  if (red.length) return { warning: `${red.length} isolated red duyurular-fetch run(s) in ${RED_RUN_WINDOW_H} h, latest green: ${red.map(label).join(', ')}`, red }
  return { red }
}

export function verdict({ lastOk, failing, active = 60, sites, newest, banner, runs = { red: [] }, certs = [] }, now = Date.now()) {
  const problems = [...certs]
  if (!lastOk || now - Date.parse(lastOk) > MAX_FETCH_GAP_H * H) problems.push(`no successful fetch in ${MAX_FETCH_GAP_H}+ h (last ${lastOk ?? 'never'})`)
  const down = sourcesDown(failing, active, sites)
  if (down.problem) problems.push(down.problem)
  if (!newest || now - Date.parse(newest) > MAX_NO_NEW_DAYS * D) problems.push(`no new item in ${MAX_NO_NEW_DAYS}+ days (newest ${newest ?? 'none'})`)
  if (banner.error) problems.push(`banner count unreadable as anon: ${banner.error}`)
  if (runs.error) problems.push(`duyurular-fetch runs unreadable: ${runs.error}`)
  else if (runs.seq) { const p = runVerdict(runs.seq).problem; if (p) problems.push(p) }
  return problems
}

// The same red states as verdict(), as named items for the daily-health issue (scripts/lib/health-verdict.mjs).
// Additive: verdict() still decides red/green. `failingRows` = the rows behind `failing`, `certRows` =
// certGroupRows(...), `changed` = fetcherChangedSince() (only asked when the outside rule could hold).
export function healthItems({ lastOk, failingRows = [], active = 60, activeSites = active, newest, banner, runs = { red: [] }, certRows = [], changed = null }, now = Date.now()) {
  const items = [], todayStr = today(now)
  const fetchOk = !!lastOk && now - Date.parse(lastOk) <= MAX_FETCH_GAP_H * H
  if (certRows.length) {
    const ok = certRows.flatMap(g => g.rows).map(r => r.last_ok_at).filter(Boolean).sort()
    items.push({ code: 'duyurular_cert', kind: 'outside', since: ok.length ? dateOf(ok[0]) : todayStr })
  }
  if (!fetchOk) items.push({ code: 'duyurular_fetch_gap', kind: 'ada' })
  const md = manyDownItem({ failingRows, active: activeSites, fetchOk, changed, thr: { min: MANY_DOWN_MIN, share: MANY_DOWN_SHARE }, todayStr })
  if (md) items.push(md)
  if (!newest || now - Date.parse(newest) > MAX_NO_NEW_DAYS * D) items.push({ code: fetchOk ? 'duyurular_no_new_fetch_ok' : 'duyurular_no_new', kind: 'ada', ...(newest ? { at: dateOf(newest) } : {}) })
  if (banner.error) items.push({ code: 'duyurular_banner', kind: 'ada' })
  if (runs.error) items.push(isOutsideError(runs.error) ? { code: 'duyurular_runs_unreadable', kind: 'outside', since: todayStr } : { code: 'duyurular_runs_unreadable', kind: 'ada' })
  else if (runs.seq) {
    const rv = runVerdict(runs.seq)
    if (rv.problem) {
      const it = { code: rv.code, kind: 'ada' }
      // the streak stops existing when the OLDER red run leaves the window
      if (rv.code === 'duyurular_fetch_red_streak' && rv.newer?.created_at && rv.older?.created_at) { it.old_from = dateOf(rv.newer.created_at); it.clears_on = dateOf(addMs(rv.older.created_at, RED_RUN_WINDOW_H * H)) }
      items.push(it)
    }
  }
  return items
}

// Info, never a problem: the fetcher completed a chain via AIA (lib/aia.mjs) and says so with a
// ::notice annotation. The fix worked; the nudge is to embed that intermediate in ca.mjs so the
// next run takes the fast path. Read from the LATEST completed fetch run only.
export const AIA_TITLE = 'chain completed via AIA'
export const aiaInfo = annotations => annotations.filter(a => a.annotation_level === 'notice' && a.title === AIA_TITLE).map(a => a.message)

// Hermes relay (slice B): the fetcher says how its relay route went with ONE annotation per run, titled `duyurular relay`
// (`::warning …::fallback ok=N fallback=M reasons=code:n,…` or `::notice …::ok ok=N`; none when the route is direct or
// relay-dry on a write run). This is a WARNING only, never part of verdict()/problems: a dead relay costs nothing (every
// request falls back to a direct fetch) but it is the early sign that the Hermes route needs a look.
// Meant for `DUYURULAR_ROUTE=relay`. Under `relay-dry` the scheduled runs are write runs and carry no annotation, so the
// newest run has none and the verdict reads `off` (by design, not a fault).
// `seq` is newest first, one entry per completed fetch run: null (no relay annotation) or { level, reasons }.
export const RELAY_TITLE = 'duyurular relay'
export const RELAY_DOWN_REASONS = ['unreachable', 'timeout', 'auth', 'refused', 'tls', 'challenge', 'config']
export const RELAY_DOWN_RUNS = 3
export const RELAY_LOOKBACK_RUNS = 8
export const relayAnnotation = annotations => {
  const a = annotations.find(x => x.title === RELAY_TITLE)
  if (!a) return null
  const m = /reasons=(\S+)/.exec(a.message || '')
  return { level: a.annotation_level, reasons: m && m[1] !== 'none' ? m[1].split(',').map(x => x.split(':')[0]).filter(x => /^[a-z]+$/.test(x)) : [] }
}
export function relayVerdict(seq = []) {
  if (!seq[0]) return { state: 'off' }
  const carrying = seq.filter(Boolean).slice(0, RELAY_DOWN_RUNS)
  const downReasons = e => e.reasons.filter(r => RELAY_DOWN_REASONS.includes(r))
  if (carrying.length === RELAY_DOWN_RUNS && carrying.every(e => e.level === 'warning' && downReasons(e).length > 0))
    return { state: 'down', reasons: [...new Set(carrying.flatMap(downReasons))].sort() }
  return { state: 'ok' }
}
export const relayLine = v => (v.state === 'down' ? `down reasons=${v.reasons.join(',')}` : v.state)

if (process.argv.includes('--self')) {
  const now = Date.parse('2026-10-11T12:00:00Z')
  const ok = { lastOk: '2026-10-11T11:40:00Z', failing: [], newest: '2026-10-10T08:00:00Z', banner: { count: 7 } }
  let bad = 0
  const t = (label, got, want) => { if (got !== want) bad++; console.log(`  ${got === want ? '✓' : '✗'} ${label} -> ${got} (want ${want})`) }
  console.log('\n── duyurular health self-test ──')
  t('all healthy                    ', verdict(ok, now).length, 0)
  t('last fetch 1h59m ago           ', verdict({ ...ok, lastOk: '2026-10-11T10:01:00Z' }, now).length, 0)
  t('last fetch 2h01m ago           ', verdict({ ...ok, lastOk: '2026-10-11T09:59:00Z' }, now).length, 1)
  t('never fetched                  ', verdict({ ...ok, lastOk: null }, now).length, 1)
  t('one source failing 3 runs → not red', verdict({ ...ok, failing: ['khk-yukselme-munhal(3)'] }, now).length, 0)
  t('…but it is a warning           ', sourcesDown(['khk-yukselme-munhal(3)'], 58).warning?.startsWith('1 of 58 source'), true)
  t('3 sources down (2026-11-14) → warning', sourcesDown(['a(635)', 'b(174)', 'c(347)'], 58).warning != null, true)
  t('4 of 58 down → still a warning ', verdict({ ...ok, failing: ['a(3)', 'b(3)', 'c(3)', 'd(3)'], active: 58 }, now).length, 0)
  t('5 of 58 down → red             ', verdict({ ...ok, failing: ['a(3)', 'b(3)', 'c(3)', 'd(3)', 'e(3)'], active: 58 }, now).length, 1)
  t('2 of 10 down (20%) → red       ', verdict({ ...ok, failing: ['a(3)', 'b(3)'], active: 10 }, now).length, 1)
  // 2026-12-28: sites, not sources, are counted
  const mebRows = ['www', 'yobis', 'iod', 'mtod', 'x1', 'x2', 'x3'].map((h, i) => ({ key: `meb-${i}`, url: `https://${h}.mebnet.net/`, last_ok_at: '2026-12-20T00:00:00Z', last_error: '[HTTP 500] x', consecutive_failures: 3 }))
  const sitesOf = rows => ({ failing: siteCount(rows), active: 58 })
  t('(a) 7 mebnet.net sources of 58 → warning, not red', JSON.stringify([verdict({ ...ok, failing: mebRows.map(r => `${r.key}(3)`), active: 58, sites: sitesOf(mebRows) }, now).length, sourcesDown(mebRows.map(r => r.key), 58, sitesOf(mebRows)).warning?.includes('(1 site(s))')]), '[0,true]')
  const five = [1, 2, 3, 4, 5].map(i => ({ key: `k${i}`, url: `https://s${i}.example/`, consecutive_failures: 3 }))
  t('(b) 5 sources on 5 sites → still red', verdict({ ...ok, failing: five.map(r => `${r.key}(3)`), active: 58, sites: sitesOf(five) }, now).length, 1)
  t('(c) 3 x.gov.ct.tr ministries → 3 sites', siteCount(['a', 'b', 'www.c'].map(h => ({ url: `https://${h}.gov.ct.tr/p` }))), 3)
  t('(d) kktc.itu.edu.tr + oim.kktc.itu.edu.tr → 1 site', siteCount([{ url: 'https://kktc.itu.edu.tr/' }, { url: 'https://oim.kktc.itu.edu.tr/x' }]), 1)
  t('unparseable url → its own site', siteCount([{ key: 'a', url: 'nope' }, { key: 'b', url: 'nope' }]), 2)
  t('(a) healthItems: 7 mebnet.net → no many_down item', healthItems({ ...ok, failingRows: mebRows, active: 58, activeSites: 50, newest: ok.newest }, now).filter(i => i.code === 'duyurular_many_down').length, 0)
  t('no source down → no warning    ', JSON.stringify(sourcesDown([], 58)), '{}')
  t('newest item 2d23h old          ', verdict({ ...ok, newest: '2026-10-08T13:00:00Z' }, now).length, 0)
  t('newest item 3d1h old           ', verdict({ ...ok, newest: '2026-10-08T11:00:00Z' }, now).length, 1)
  t('banner read error              ', verdict({ ...ok, banner: { error: '42501' } }, now).length, 1)
  t('banner count 0 is NOT an error ', verdict({ ...ok, banner: { count: 0 } }, now).length, 0)
  const g = id => ({ id, conclusion: 'success' }), x = id => ({ id, conclusion: 'failure' })
  const blip = [g(39205900740), x(39203331829), g(39201006186)]
  t('one isolated red run → not red ', verdict({ ...ok, runs: { seq: blip } }, now).length, 0)
  t('…but it is a warning           ', runVerdict(blip).warning?.startsWith('1 isolated red'), true)
  t('two red in a row → red         ', verdict({ ...ok, runs: { seq: [g(4), x(3), x(2), g(1)] } }, now).length, 1)
  t('red · cancelled · red → red    ', verdict({ ...ok, runs: { seq: [g(4), x(3), { id: 9, conclusion: 'cancelled' }, x(2)] } }, now).length, 1)
  t('latest run red → red           ', verdict({ ...ok, runs: { seq: [x(2), g(1)] } }, now).length, 1)
  t('latest red AND 2 in a row → 1 line', verdict({ ...ok, runs: { seq: [x(3), x(2), g(1)] } }, now).length, 1)
  t('two reds apart, latest green → not red', verdict({ ...ok, runs: { seq: [g(5), x(4), g(3), x(2), g(1)] } }, now).length, 0)
  t('timed_out counts as red        ', verdict({ ...ok, runs: { seq: [{ id: 2, conclusion: 'timed_out' }] } }, now).length, 1)
  t('latest cancelled, before it red → red', verdict({ ...ok, runs: { seq: [{ id: 3, conclusion: 'cancelled' }, x(2), g(1)] } }, now).length, 1)
  t('fetch runs unreadable          ', verdict({ ...ok, runs: { error: 'HTTP 403' } }, now).length, 1)
  t('no token outside CI = skipped  ', verdict({ ...ok, runs: { skipped: true } }, now).length, 0)
  t('everything broken at once      ', verdict({ lastOk: null, failing: ['a(9)', 'b(9)', 'c(9)', 'd(9)', 'e(9)'], newest: null, banner: { error: 'x' }, runs: { seq: [x(1)] } }, now).length, 5)
  const row = (host, cls) => ({ url: `https://${host}/x`, last_error: `[${cls}] fetch failed` })
  const gov = ['khk', 'saglik', 'rkmmd', 'ticaret'].map(h => row(`${h}.gov.ct.tr`, 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'))
  t('4 gov.ct.tr leaf-signature → named', certGroups(gov)[0]?.startsWith('certificate change on gov.ct.tr: 4 sources'), true)
  t('2 sharing a cert error → not grouped', certGroups(gov.slice(0, 2)).length, 0)
  t('3 timeouts → not a certificate change', certGroups(['a.gov.ct.tr', 'b.gov.ct.tr', 'c.gov.ct.tr'].map(h => row(h, 'timeout'))).length, 0)
  t('old last_error without a class → ignored', certGroups([1, 2, 3].map(i => ({ url: `https://s${i}.gov.ct.tr/`, last_error: 'fetch failed' }))).length, 0)
  t('cert group is its own verdict line', verdict({ ...ok, certs: certGroups(gov) }, now).length, 1)
  const notes = [{ annotation_level: 'notice', title: AIA_TITLE, message: 'khk.gov.ct.tr → YR2' }, { annotation_level: 'warning', title: AIA_TITLE, message: 'x' }, { annotation_level: 'notice', title: 'other', message: 'y' }]
  t('AIA notice → one info line      ', aiaInfo(notes).join('|'), 'khk.gov.ct.tr → YR2')
  t('AIA info is not a problem       ', verdict(ok, now).length, 0)

  // Named alerts: every red path yields >= 1 valid item, every green/warning path none, and the many-down rule.
  console.log('\n── named-alert items ──')
  const rowsOf = (n, lastError = '[not a feed] x', first = 1) => Array.from({ length: n }, (_, i) => ({ key: `s${i}`, url: `https://s${i}.example/`, last_ok_at: `2026-11-${String(first + i).padStart(2, '0')}T00:00:00Z`, last_error: lastError, consecutive_failures: 3 }))
  const full = (o = {}) => { const failingRows = o.failingRows || []; const certRows = o.certRows || []
    return { ...ok, ...o, failing: failingRows.map(r => `${r.key}(3)`), failingRows, certs: certRows.map(g => `cert ${g.cls}`), certRows } }
  const now2 = Date.parse('2026-11-29T12:00:00Z')
  const okNow = { lastOk: '2026-11-29T11:40:00Z', newest: '2026-11-28T08:00:00Z' }
  const agree = (label, o) => {
    const i = full({ ...okNow, ...o }); const items = healthItems({ ...i, changed: o.changed ?? false }, now2)
    const bad1 = items.flatMap(validateItem)
    t(`${label} → ${items.map(x => x.code).join(',') || 'no items'}`, `${verdict(i, now2).length > 0}/${items.length > 0}/${bad1.length}`, `${verdict(i, now2).length > 0}/${verdict(i, now2).length > 0}/0`)
    return items
  }
  agree('healthy                    ', {})
  agree('one source down (warning)  ', { failingRows: rowsOf(1) })
  agree('4 of 58 down (warning)     ', { failingRows: rowsOf(4), active: 58 })
  agree('fetch gap                  ', { lastOk: '2026-11-29T09:00:00Z' })
  agree('never fetched              ', { lastOk: null })
  agree('no new item (fetch ok)     ', { newest: '2026-11-20T08:00:00Z' })
  agree('no item ever               ', { newest: null })
  agree('banner unreadable          ', { banner: { error: '42501' } })
  agree('runs unreadable 403        ', { runs: { error: 'HTTP 403' } })
  agree('runs unreadable 502        ', { runs: { error: 'HTTP 502' } })
  agree('latest run red             ', { runs: { seq: [x(2), g(1)] } })
  agree('isolated red → no item     ', { runs: { seq: blip } })
  agree('cert group                 ', { certRows: certGroupRows(gov) })
  agree('everything broken          ', { lastOk: null, newest: null, banner: { error: 'x' }, runs: { seq: [x(1)] }, failingRows: rowsOf(5) })
  const it1 = (o, extra = {}) => healthItems({ ...full({ ...okNow, ...o }), ...extra }, now2)
  const md = (o, extra) => it1(o, extra).find(i => i.code === 'duyurular_many_down')
  const seven = rowsOf(7, '[not a feed] x'); seven[0].last_ok_at = null
  t('7 down, not a feed, fetch ok, no fetcher commit → outside', JSON.stringify(md({ failingRows: seven, active: 60 }, { changed: false })), JSON.stringify({ code: 'duyurular_many_down', kind: 'outside', n: 7, since: '2026-11-05' }))
  t('…since is the threshold moment, not the oldest source', md({ failingRows: seven, active: 60 }, { changed: false }).since === dateOf(seven[0].last_ok_at ?? '2026-10-01T00:00:00Z'), false)
  t('share rule: 2 of 10 → threshold anchor is the 2nd', thresholdAnchor(rowsOf(2), 10, { min: MANY_DOWN_MIN, share: MANY_DOWN_SHARE }), '2026-11-02T00:00:00Z')
  t('(a) broken: no fetch in 2 h → ada', md({ failingRows: seven, lastOk: '2026-11-29T08:00:00Z' }, { changed: false }).kind, 'ada')
  t('(b) broken: one insert error → ada', md({ failingRows: [...rowsOf(6), { ...rowsOf(1)[0], last_error: 'insert: 23505 dup' }] }, { changed: false }).kind, 'ada')
  t('(b) broken: class "other" → ada', md({ failingRows: [...rowsOf(6), { ...rowsOf(1)[0], last_error: '[other] x' }] }, { changed: false }).kind, 'ada')
  t('(b) broken: no class prefix → ada', md({ failingRows: [...rowsOf(6), { ...rowsOf(1)[0], last_error: 'fetch failed' }] }, { changed: false }).kind, 'ada')
  t('(c) broken: fetcher changed → ada', md({ failingRows: seven }, { changed: true }).kind, 'ada')
  t('(c) unknown (API error / no token) → ada', md({ failingRows: seven }, { changed: null }).kind, 'ada')
  t('HTTP 404 / timeout / ENOTFOUND are site-side', md({ failingRows: ['[HTTP 404] x', '[timeout] x', '[ENOTFOUND] x', '[ECONNRESET] x', '[parsed 0 items] x'].map((e, i) => ({ ...rowsOf(1)[0], key: 'k' + i, url: `https://k${i}.example/`, last_error: e })) }, { changed: false }).kind, 'outside')
  t('cert error class is NOT site-side → ada', md({ failingRows: rowsOf(5, '[UNABLE_TO_VERIFY_LEAF_SIGNATURE] x') }, { changed: false }).kind, 'ada')
  t('never-ok anchor → ada (unclear)', md({ failingRows: rowsOf(5).map(r => ({ ...r, last_ok_at: null })) }, { changed: false }).kind, 'ada')
  t('n is a source count, capped for the schema', md({ failingRows: rowsOf(7) }, { changed: false }).n, 7)
  t('cert since = oldest last_ok_at of the group', it1({ certRows: certGroupRows(rowsOf(3, '[UNABLE_TO_VERIFY_LEAF_SIGNATURE] x').map(r => ({ ...r, url: `https://${r.key}.gov.ct.tr/` }))) }).find(i => i.code === 'duyurular_cert').since, '2026-11-01')
  const streak = it1({ runs: { seq: [{ id: 4, conclusion: 'success', created_at: '2026-11-29T10:00:00Z' }, { id: 3, conclusion: 'failure', created_at: '2026-11-29T05:00:00Z' }, { id: 2, conclusion: 'failure', created_at: '2026-11-28T23:00:00Z' }] } }).find(i => i.code.startsWith('duyurular_fetch_red'))
  t('2 red runs, latest green → streak, old', JSON.stringify(streak), JSON.stringify({ code: 'duyurular_fetch_red_streak', kind: 'ada', old_from: '2026-11-29', clears_on: '2026-11-29' }))
  t('no-new + fetch ok is its own code', it1({ newest: '2026-11-20T08:00:00Z' }).some(i => i.code === 'duyurular_no_new_fetch_ok' && i.at === '2026-11-20'), true)
  t('runs 502 is outside, 403 is ada', `${it1({ runs: { error: 'HTTP 502' } }).find(i => i.code === 'duyurular_runs_unreadable').kind}/${it1({ runs: { error: 'HTTP 403' } }).find(i => i.code === 'duyurular_runs_unreadable').kind}`, 'outside/ada')
  const mock = (...answers) => { let i = 0; return async () => { const a = answers[Math.min(i++, answers.length - 1)]; if (a instanceof Error) throw a; return { ok: a !== 'err', json: async () => a === 'err' ? {} : a } } }
  const cfg = f => ({ token: 't', repo: 'o/r', fetchImpl: f })
  t('commits API: none on all 3 paths → false', await fetcherChangedSince('2026-11-05T00:00:00Z', cfg(mock([]))), false)
  t('commits API: a commit on one path → true', await fetcherChangedSince('2026-11-05T00:00:00Z', cfg(mock([], [{ sha: 'a' }]))), true)
  t('commits API: HTTP error → null', await fetcherChangedSince('2026-11-05T00:00:00Z', cfg(mock('err'))), null)
  t('commits API: network error → null', await fetcherChangedSince('2026-11-05T00:00:00Z', cfg(mock(new Error('x')))), null)
  t('commits API: no token → null', await fetcherChangedSince('2026-11-05T00:00:00Z', { repo: 'o/r', fetchImpl: mock([]) }), null)
  const W = (...reasons) => ({ level: 'warning', reasons }), N = { level: 'notice', reasons: [] }
  console.log('\n── relay verdict ──')
  t('latest run has no relay annotation → off', relayVerdict([null, W('unreachable'), W('unreachable'), W('unreachable')]).state, 'off')
  t('no runs at all → off', relayVerdict([]).state, 'off')
  t('3 warnings with transport reasons → down, reasons named', relayLine(relayVerdict([W('unreachable'), W('timeout'), W('unreachable')])), 'down reasons=timeout,unreachable')
  t('3 warnings: challenge / tls / config also count', relayVerdict([W('challenge'), W('tls'), W('config')]).state, 'down')
  t('status-only or redirect-only warnings do not count', relayVerdict([W('status'), W('status'), W('redirect')]).state, 'ok')
  t('a mix of one down and two status-only → ok', relayVerdict([W('unreachable'), W('status'), W('unreachable')]).state, 'ok')
  t('a warning that also has a down reason counts (status + auth)', relayVerdict([W('status', 'auth'), W('auth'), W('status', 'auth')]).state, 'down')
  t('fewer than 3 relay runs → ok', [relayVerdict([W('unreachable'), W('unreachable')]).state, relayVerdict([W('unreachable')]).state].join(), 'ok,ok')
  t('a notice among the last 3 → ok', relayVerdict([W('unreachable'), N, W('unreachable'), W('unreachable')]).state, 'ok')
  t('runs without an annotation in between are skipped (not counted, not breaking)', relayVerdict([W('refused'), null, W('refused'), null, W('refused')]).state, 'down')
  t('only the 3 most recent relay runs decide (an older notice does not rescue)', relayVerdict([W('auth'), W('auth'), W('auth'), N]).state, 'down')
  t('all notices → ok', relayVerdict([N, N, N]).state, 'ok')
  t('annotation parse: warning with reasons', JSON.stringify(relayAnnotation([{ annotation_level: 'warning', title: RELAY_TITLE, message: 'fallback ok=3 fallback=2 reasons=unreachable:1,status:1' }])), JSON.stringify({ level: 'warning', reasons: ['unreachable', 'status'] }))
  t('annotation parse: notice, other titles ignored', JSON.stringify([relayAnnotation([{ annotation_level: 'notice', title: RELAY_TITLE, message: 'ok ok=12' }]), relayAnnotation([{ annotation_level: 'notice', title: AIA_TITLE, message: 'x' }])]), JSON.stringify([{ level: 'notice', reasons: [] }, null]))
  t('the relay is never part of the red verdict', verdict(ok, now).length, 0)
  t('verdict file is not written by --self', writeVerdict('duyurular_health', [], { env: {} }).written, false)
  console.log(bad ? `\nSELF-TEST FAILED (${bad})\n` : '\nself-test clean\n')
  process.exit(bad ? 1 : 0)
}

if (existsSync(resolve(ROOT, '.env'))) {
  for (const line of readFileSync(resolve(ROOT, '.env'), 'utf8').split('\n')) {
    const m = line.match(/^\s*([\w.-]+)\s*=\s*(.*)$/)
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '')
  }
}
const { createClient } = await import('@supabase/supabase-js')
const url = process.env.EXPO_PUBLIC_SUPABASE_URL
const opts = { auth: { persistSession: false, autoRefreshToken: false } }
const svc = createClient(url, serviceRoleKey(), opts)
const anon = createClient(url, process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY, opts)

const { data: srcs, error: e1 } = await svc.from('announcement_sources').select('key, url, last_ok_at, consecutive_failures, last_error').eq('active', true)
if (e1) { console.error('read announcement_sources failed:', e1.code, e1.message); process.exit(2) }
const { data: top, error: e2 } = await svc.from('announcements').select('created_at').order('created_at', { ascending: false }).limit(1)
if (e2) { console.error('read announcements failed:', e2.code, e2.message); process.exit(2) }
const { from, to } = closingSoonRange()
const { count: bannerCount, error: e3 } = await anon.from('announcements').select('id', { count: 'exact', head: true })
  .eq('kind', 'open').gte('deadline_at', from).lte('deadline_at', to)

// Question 5. Completed runs created in the window; a run still waiting out its chain sleep is
// judged tomorrow. total_count is compared to rows received (a truncated page must not pass).
// "Completed" is picked here, not with GitHub's `status=` filter, which left out a finished run for hours (2026-12-02).
async function fetchRuns() {
  const token = process.env.GITHUB_TOKEN, repo = process.env.GITHUB_REPOSITORY
  if (!token || !repo) return process.env.CI ? { error: 'GITHUB_TOKEN/GITHUB_REPOSITORY not set' } : { skipped: true }
  const since = new Date(Date.now() - RED_RUN_WINDOW_H * H).toISOString().slice(0, 19) + 'Z'
  const res = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/duyurular-fetch.yml/runs?per_page=100&created=%3E%3D${since}`,
    { headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' } })
  if (!res.ok) return { error: `HTTP ${res.status}` }
  const body = await res.json()
  const list = body.workflow_runs || []
  if (body.total_count !== list.length) return { error: `TRUNCATED: ${list.length} of ${body.total_count} runs` }
  const seq = list.filter(r => r.status === 'completed').map(r => ({ id: r.id, conclusion: r.conclusion, created_at: r.created_at }))
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
  return { seq, total: seq.length }
}
const runs = await fetchRuns()

async function fetchAiaNotes(runId) {
  const gh = path => fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}${path}`,
    { headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' } })
  const jr = await gh(`/actions/runs/${runId}/jobs`)
  if (!jr.ok) return { error: `jobs HTTP ${jr.status}` }
  const lines = []
  for (const job of (await jr.json()).jobs || []) {
    const ar = await gh(`/check-runs/${job.id}/annotations?per_page=100`)
    if (!ar.ok) return { error: `annotations HTTP ${ar.status}` }
    lines.push(...aiaInfo(await ar.json()))
  }
  return { lines, runId }
}
const latestRun = runs.seq?.find(r => r.conclusion === 'success' || r.conclusion === 'failure')
const aia = latestRun ? await fetchAiaNotes(latestRun.id).catch(e => ({ error: e.message })) : null

// --relay-out <file>: `off` | `ok` | `down reasons=<codes>` for daily-health's "Duyurular relay down" issue. Reads the relay
// annotation of the most recent completed fetch runs (the `fetch` job only: 2 calls per run, at most RELAY_LOOKBACK_RUNS runs
// = 16 calls), newest first, and stops at the first run without one (off) or after RELAY_DOWN_RUNS that carry one.
// Warning only: an unreadable API writes nothing and prints one info line.
async function relayState() {
  const gh = path => fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}${path}`,
    { headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' } })
  const done = (runs.seq || []).filter(r => r.conclusion === 'success' || r.conclusion === 'failure').slice(0, RELAY_LOOKBACK_RUNS)
  const seq = []
  for (const run of done) {
    const jr = await gh(`/actions/runs/${run.id}/jobs`)
    if (!jr.ok) return { error: `jobs HTTP ${jr.status}` }
    let note = null
    for (const job of ((await jr.json()).jobs || []).filter(j => j.name === 'fetch')) {
      const ar = await gh(`/check-runs/${job.id}/annotations?per_page=100`)
      if (!ar.ok) return { error: `annotations HTTP ${ar.status}` }
      note = relayAnnotation(await ar.json()) || note
    }
    seq.push(note)
    if (!seq[0] || seq.filter(Boolean).length >= RELAY_DOWN_RUNS) break
  }
  return { verdict: relayVerdict(seq), runs: seq.length }
}
const relayOut = process.argv.indexOf('--relay-out')
if (relayOut !== -1) {
  const rs = !runs.seq ? { error: 'fetch runs not readable' } : await relayState().catch(() => ({ error: 'request failed' }))
  if (rs.error) console.log(`  ℹ relay state unreadable (${rs.error}); info only, nothing written`)
  else {
    const { writeFileSync } = await import('node:fs')
    writeFileSync(process.argv[relayOut + 1], relayLine(rs.verdict) + '\n')
    console.log(`  relay route (latest fetch runs): ${relayLine(rs.verdict)} (${rs.runs} run(s) read)`)
  }
}

const lastOk = srcs.map(s => s.last_ok_at).filter(Boolean).sort().at(-1) ?? null
const failing = srcs.filter(s => s.consecutive_failures >= FAILING_RUNS).map(s => `${s.key}(${s.consecutive_failures})`)
const newest = top?.[0]?.created_at ?? null
const banner = e3 || bannerCount == null ? { error: e3 ? `${e3.code} ${e3.message}` : 'no count returned' } : { count: bannerCount }
const certs = certGroups(srcs.filter(s => s.consecutive_failures >= FAILING_RUNS))
const certRows = certGroupRows(srcs.filter(s => s.consecutive_failures >= FAILING_RUNS))
const failingRows = srcs.filter(s => s.consecutive_failures >= FAILING_RUNS)
const activeSites = siteCount(srcs)
const sites = { failing: siteCount(failingRows), active: activeSites }
const problems = verdict({ lastOk, failing, active: srcs.length, sites, newest, banner, runs, certs })
const down = sourcesDown(failing, srcs.length, sites)
// --down-out <file>: one "key(failures)" per line for daily-health's "sources down" issue, written
// whenever any source is failing (warning OR red), so the issue never closes while they are down.
// Empty file = none down. Keys and counts only: this log and that issue are public.
const downOut = process.argv.indexOf('--down-out')
if (downOut !== -1) {
  const { writeFileSync } = await import('node:fs')
  writeFileSync(process.argv[downOut + 1], failing.length ? failing.join('\n') + '\n' : '')
}

const ago = ts => ts ? `${Math.round((Date.now() - Date.parse(ts)) / 6e4)} min ago` : '—'
console.log('\n── Duyurular pipeline health ──')
console.log(`  active sources      : ${srcs.length}`)
console.log(`  last successful fetch: ${lastOk ?? 'never'} (${ago(lastOk)}; limit ${MAX_FETCH_GAP_H} h)`)
console.log(`  failing ${FAILING_RUNS}+ in a row  : ${failing.length ? failing.join(', ') : 'none'}`)
if (down.warning) {
  console.log(`  ⚠ warning: ${down.warning} (their sites; pause with active:false in sources.mjs)`)
  console.log(`::warning title=Duyurular source down::${down.warning}`)
}
if (certs.length) console.log(`  ⚠ ${certs.join('\n  ⚠ ')}`)
console.log(`  newest item         : ${newest ?? 'none'} (limit ${MAX_NO_NEW_DAYS} days)`)
console.log(`  banner count (anon) : ${banner.error ? 'UNREADABLE — ' + banner.error : banner.count}`)
const rv = runs.seq ? runVerdict(runs.seq) : null
console.log(`  red fetch runs ${RED_RUN_WINDOW_H} h  : ${runs.skipped ? 'not checked (no GITHUB_TOKEN)' : runs.error ? 'UNREADABLE — ' + runs.error : `${rv.red.length} of ${runs.total}${rv.red.length ? ' — ' + rv.red.map(r => `${r.id} (${r.conclusion})`).join(', ') : ''}; latest ${runs.seq[0] ? `${runs.seq[0].id} (${runs.seq[0].conclusion})` : 'none'}`}`)
if (rv?.warning) console.log(`  ⚠ warning: ${rv.warning}`)
if (aia?.error) console.log(`  ℹ AIA notes unreadable (${aia.error}); info only`)
if (aia?.lines && !aia.lines.length) console.log(`  AIA notes (run ${aia.runId}): none`)
for (const l of aia?.lines || []) console.log(`  ℹ chain completed via AIA: ${l} (run ${aia.runId}); embed that intermediate in scripts/duyurular/lib/ca.mjs for the fast path`)
console.log(`  verdict             : ${problems.length ? 'FAIL\n    - ' + problems.join('\n    - ') : 'ok'}\n`)
if (process.env.HEALTH_VERDICT_DIR) {
  try {
    const thr = { min: MANY_DOWN_MIN, share: MANY_DOWN_SHARE }
    const inp = { lastOk, failingRows, active: srcs.length, activeSites, newest, banner, runs, certRows }
    let changed = false
    if (manyDownItem({ failingRows, active: activeSites, fetchOk: !!lastOk && Date.now() - Date.parse(lastOk) <= MAX_FETCH_GAP_H * H, changed, thr })?.kind === 'outside')
      changed = await fetcherChangedSince(thresholdAnchor(failingRows, activeSites, thr), { token: process.env.GITHUB_TOKEN, repo: process.env.GITHUB_REPOSITORY })
    writeVerdict('duyurular_health', healthItems({ ...inp, changed }))
  } catch { console.log('::warning title=health verdict::duyurular_health verdict not written') }
}
process.exit(problems.length ? 1 : 0)
