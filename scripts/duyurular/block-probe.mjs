#!/usr/bin/env node
// What do the Duyurular sources that fail only on GitHub runners actually send back there?
// (2026-11-29: six sites answer HTTP 200 HTML instead of their feed on some runners, fine from the Mac.)
// Each source is fetched once through the real fetcher (politeFetch: same UA, robots, delays) and once
// with Node's default UA, to tell an IP block from a UA block. The full answer (headers, title, the
// start of the body, the runner's public IP) is SEALED: Actions logs are public. The log shows only
// one word per source. Open on the Mac: node scripts/readonly-results.mjs <run-id> <vault file>
import { readFileSync } from 'node:fs'
import { politeFetch, USER_AGENT } from './lib/http.mjs'
import { PARSERS } from './lib/parsers.mjs'
import { seal } from '../lib/readonly-seal.mjs'

// parser = an HTML source: it counts as working when the real parser finds items.
const SOURCES = {
  ktezo: { url: 'https://ktezo.org/category/duyurular/feed/' },
  euburs: { url: 'https://www.euburs.eu/announcements', parser: 'euburs' },
  'gazimagusa-ihaleler': { url: 'https://www.gazimagusabelediyesi.org/kat/ihaleler/feed/' },
  'gazimagusa-duyurular': { url: 'https://www.gazimagusabelediyesi.org/kat/duyurular/feed/' },
  adakent: { url: 'https://adakent.edu.tr/category/duyurular/feed/' },
  'degirmenlik-ihaleler': { url: 'https://www.degirmenlikakincilar.org/ihaleler/', parser: 'degirmenlik' },
  'emu-duyurular': { url: 'https://www.emu.edu.tr/duyurular', parser: 'emu' },
}
const BODY_CHARS = 3000
const HEADERS = ['server', 'content-type', 'cf-ray', 'cf-mitigated', 'cf-cache-status', 'x-sucuri-id', 'x-powered-by', 'set-cookie', 'retry-after', 'location']

const title = t => (String(t).match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1]?.trim().slice(0, 200) ?? null
const isFeed = (ct, t) => /xml|rss|atom/i.test(ct) || /^\s*(<\?xml|<rss|<feed)/i.test(t)
function works(parser, res) {
  if (!parser) return isFeed(res.contentType, res.text)
  try { return PARSERS[parser](res).length > 0 } catch { return false }
}

async function plain(url, parser) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 30_000)
  try {
    const res = await fetch(url, { redirect: 'follow', signal: ctl.signal })
    const text = await res.text()
    const ct = res.headers.get('content-type') || ''
    const headers = Object.fromEntries(HEADERS.map(h => [h, res.headers.get(h)]).filter(([, v]) => v))
    return { status: res.status, final_url: res.url, headers, title: title(text), bytes: text.length, works: works(parser, { url: res.url, contentType: ct, text }) }
  } catch (e) { return { error: String(e.cause?.code || e.message).slice(0, 200) } }
  finally { clearTimeout(timer) }
}

async function ada(url, parser) {
  try {
    const r = await politeFetch(url)
    if (r.blocked) return { blocked: r.blocked }
    return { status: r.status, final_url: r.url, content_type: r.contentType, title: title(r.text), bytes: r.bytes.length,
      works: works(parser, r), body_start: r.text.slice(0, BODY_CHARS) }
  } catch (e) { return { error: String(e.cause?.code || e.message).slice(0, 200) } }
}

let ip = null
try { ip = (await (await fetch('https://api.ipify.org', { signal: AbortSignal.timeout(10_000) })).text()).trim().slice(0, 64) } catch { /* optional */ }

const results = {}
// One request at a time, a pause between, jobs staggered: a burst could itself trip the filter being probed.
const sleep = ms => new Promise(r => setTimeout(r, ms))
await sleep((Number(process.env.PROBE_JOB) || 1) * 20_000 - 20_000)
for (const [key, { url, parser }] of Object.entries(SOURCES)) {
  const a = await ada(url, parser)
  if (!a.blocked) await sleep(3_000)
  results[key] = { url, ada_ua: a, default_ua: a.blocked ? { blocked: a.blocked } : await plain(url, parser) }
}

const report = { at: new Date().toISOString(), job: process.env.PROBE_JOB ?? null, runner_ip: ip,
  runner: { name: process.env.RUNNER_NAME ?? null, image: process.env.ImageOS ?? null, image_version: process.env.ImageVersion ?? null },
  ada_user_agent: USER_AGENT, results }

for (const [key, r] of Object.entries(results)) {
  const word = x => x.error ? 'error' : x.blocked ? 'robots' : x.works ? 'works' : 'FAILS'
  console.log(`${key}: ADA UA ${word(r.ada_ua)} · default UA ${word(r.default_ua)}`)
}
console.log(seal(JSON.stringify(report, null, 2), readFileSync('scripts/lib/readonly-results.pub', 'utf8')))
