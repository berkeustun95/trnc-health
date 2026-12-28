// The duyurular_many_down verdict (daily-health named alerts): is "N sources down" the world's
// (outside) or ours (ada)? Outside ONLY when all three hold, otherwise ada ("unclear = ada"):
//   (a) a fetch succeeded in the last 2 h (health question 1 passes)
//   (b) every failing source's last_error class is site-side (SITE_SIDE below)
//   (c) the fetcher code is unchanged since the red started (GitHub commits API; any error = ada)
// since = the moment the down set REACHED the red threshold: sort the down sources by last_ok_at
// ascending (null = oldest) and take the last_ok_at of the one at position threshold-1. Not the
// oldest source: a long-dead one would say "needs action" forever and make (c) always ada.
// Output is codes, kinds, dates and a SOURCE count only (public log).
import { dateOf } from '../../lib/health-verdict.mjs'

// errorClass() output (runhealth.mjs) that is the SITE's doing. insert / no parser / known-url read /
// too large / other, and a last_error with no `[class]` prefix, are ours.
export const SITE_SIDE = /^(HTTP \d{3}|not a feed|parsed 0 items|structure changed|timeout|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET)$/
export const FETCHER_PATHS = ['scripts/fetch-duyurular.mjs', 'scripts/duyurular', '.github/workflows/duyurular-fetch.yml']

export const classOf = lastError => (/^\[([^\]]+)\]/.exec(lastError || '') || [])[1] ?? null

// Failing rows sorted by when they went down (last_ok_at ascending, null oldest).
export const byWentDown = rows => [...rows].sort((a, b) => (a.last_ok_at ? Date.parse(a.last_ok_at) : -Infinity) - (b.last_ok_at ? Date.parse(b.last_ok_at) : -Infinity))

// A source's SITE (2026-12-28): lowercase host, no leading www., registrable domain = last 2 labels,
// or 3 under a known second-level suffix, or 4 under gov.ct.tr (each ministry is its own site).
// An unparseable URL is its own site (the key), never merged with another.
const SLD3 = new Set(['edu.tr', 'gov.tr', 'com.tr', 'org.tr'])
export function siteOf(url, key = url) {
  let host
  try { host = new URL(url).hostname.toLowerCase().replace(/^www\./, '') } catch { return `key:${key}` }
  if (!host) return `key:${key}`
  const l = host.split('.')
  const last2 = l.slice(-2).join('.')
  const keep = last2 === 'ct.tr' && l.length >= 3 && l[l.length - 3] === 'gov' ? 4 : SLD3.has(last2) ? 3 : 2
  return l.slice(-keep).join('.')
}
export const siteCount = rows => new Set(rows.map(r => siteOf(r.url, r.key))).size

// k = the failing SITE count that makes sourcesDown() red (the smaller of the two rules).
export function thresholdCount(active, { min, share }) {
  const byShare = active > 0 ? Math.ceil(active * share - 1e-9) : Infinity
  return Math.max(1, Math.min(min, byShare))
}
export function thresholdAnchor(failingRows, active, thr) {
  const k = thresholdCount(active, thr)
  // a site went down when its first source did: one row per site, oldest first
  const seen = new Set()
  const sites = byWentDown(failingRows).filter(r => { const s = siteOf(r.url, r.key); return seen.has(s) ? false : (seen.add(s), true) })
  return sites.length >= k ? sites[k - 1].last_ok_at ?? null : null
}

// true = a commit touched the fetcher since `anchorIso`, false = none, null = could not tell.
export async function fetcherChangedSince(anchorIso, { token, repo, fetchImpl = fetch } = {}) {
  if (!token || !repo || !anchorIso || Number.isNaN(Date.parse(anchorIso))) return null
  const since = new Date(anchorIso).toISOString()
  for (const p of FETCHER_PATHS) {
    try {
      const res = await fetchImpl(`https://api.github.com/repos/${repo}/commits?sha=main&since=${encodeURIComponent(since)}&path=${encodeURIComponent(p)}&per_page=1`,
        { headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' } })
      if (!res.ok) return null
      const body = await res.json()
      if (!Array.isArray(body)) return null
      if (body.length) return true
    } catch { return null }
  }
  return false
}

// failingRows: [{ last_ok_at, last_error }] (consecutive_failures >= FAILING_RUNS), active: active sources,
// fetchOk: question 1 passes, changed: fetcherChangedSince() result (true|false|null), thr: { min, share }.
// Returns ONE item, or null when the many-down rule is not red.
// `active` = distinct ACTIVE sites; the threshold compares distinct failing sites, `n` stays the source count.
export function manyDownItem({ failingRows, active, fetchOk, changed, thr, todayStr }) {
  const n = failingRows.length
  const sites = siteCount(failingRows)
  if (!n || !(sites >= thr.min || (active > 0 && sites / active >= thr.share))) return null
  const n999 = Math.min(n, 999)
  const anchor = thresholdAnchor(failingRows, active, thr)
  const siteSide = failingRows.every(r => SITE_SIDE.test(classOf(r.last_error) ?? ''))
  if (fetchOk && siteSide && changed === false && anchor) return { code: 'duyurular_many_down', kind: 'outside', n: n999, since: dateOf(anchor) }
  return { code: 'duyurular_many_down', kind: 'ada', n: n999 }
}
