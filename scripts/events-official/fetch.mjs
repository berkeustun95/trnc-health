// Fetching: one polite request per URL through the Duyurular fetcher (robots.txt, per-host crawl delay, its User-Agent,
// charset handling). Returns, per source, what the run needs to judge health:
//   { key, reachable, seen, cands, tally, error }  where `error` = { kind: 'unreachable' | 'parser_break', why }.
// A failed or broken source returns no candidates; the caller decides the exit code. Nothing here writes anything.

import { politeFetch } from '../duyurular/lib/http.mjs'
import { dayKey } from './nicosia.mjs'
import { SOURCES } from './sources.mjs'
import { Tally, screenCandidates, arucadCandidates, gazimagusaCandidates, girneCandidates, eulPrefilter, eulCandidate, ciuCandidates } from './plan.mjs'
import { ParserBreak, parseIcs, parseTribe, parseCiuList, parseEulFeed, parseEulPage, parseGirneRest } from './parse.mjs'

export class Unreachable extends Error {}

async function realGet(url, opts) {
  let res
  try { res = await politeFetch(url, opts) } catch (e) { throw new Unreachable(`request failed: ${String(e?.cause?.code || e?.name || 'error')}`) }
  if (res.blocked) throw new Unreachable(`blocked by ${res.blocked}`)
  if (res.status !== 200) throw new Unreachable(`HTTP ${res.status}`)
  return res
}

const json = (res, key) => { try { return JSON.parse(res.text) } catch { throw new ParserBreak(key, 'body is not JSON') } }

const FETCHERS = {
  async gazimagusa(src, idx, now, get) {
    const { events } = parseIcs((await get(src.url)).text)
    const tally = new Tally()
    const cands = gazimagusaCandidates(events, idx, tally, now)
    return { seen: events.length, cands, tally }
  },

  async girne(src, idx, now, get) {
    let posts
    try { posts = parseGirneRest(json(await get(src.url), 'girne')).posts }
    catch (e) {
      // REST is the primary; the RSS feed (10 newest posts, same text) is the fallback when REST is unreachable or odd.
      if (!(e instanceof Unreachable) && !(e instanceof ParserBreak)) throw e
      const { parseFeed, looksLikeFeed } = await import('../duyurular/lib/rss.mjs')
      const body = (await get(src.feedUrl)).text
      if (!looksLikeFeed(body)) throw new ParserBreak('girne', 'REST failed and the feed is not RSS')
      posts = parseFeed(body, src.feedUrl).filter(p => p.published).map(p => ({ id: (p.url.match(/\/(\d+)\/?$/) || [])[1] ?? p.url, url: p.url, title: p.title, body: p.description || p.title, published: p.published }))
      if (!posts.length) throw new ParserBreak('girne', 'REST failed and the feed has no items')
    }
    const tally = new Tally()
    return { seen: posts.length, cands: girneCandidates(posts, idx, tally, now), tally }
  },

  async arucad(src, idx, now, get) {
    const events = []
    let page = 1, pages = 1
    // Upcoming only; the API pages at per_page=50 and says how many pages there are.
    const today = dayKey(now)
    do {
      const data = json(await get(`${src.url}&start_date=${today}&page=${page}`), 'arucad')
      events.push(...parseTribe(data).events)
      pages = Math.min(Number(data.total_pages) || 1, 5)
    } while (++page <= pages)
    const tally = new Tally()
    return { seen: events.length, cands: arucadCandidates(events, idx, tally, now), tally }
  },

  async eul(src, idx, now, get) {
    const items = parseEulFeed((await get(src.url)).text, src.url)
    const tally = new Tally()
    const cands = []
    let pagesRead = 0
    for (const item of items) {
      const why = eulPrefilter(item, now)
      if (why) { tally.skip(why, item.title, item.url); continue }
      const text = parseEulPage((await get(item.url, { kind: 'page' })).text)
      pagesRead++
      const c = eulCandidate(item, text, idx, tally, now)
      if (c) cands.push(c)
    }
    return { seen: items.length, cands, tally, extra: { pagesRead } }
  },

  async ciu(src, idx, now, get) {
    const events = []
    // Newest first; keep paging while the page still holds upcoming events (the listing has ~80 pages of history).
    for (let page = 0; page < 5; page++) {
      const { events: ev } = parseCiuList((await get(`${src.url}?faculty=All&page=${page}`)).text)
      events.push(...ev)
      if (ev.every(e => e.start.getTime() < now.getTime())) break
    }
    const tally = new Tally()
    return { seen: events.length, cands: ciuCandidates(events, idx, tally, now), tally }
  },
}

// `get` is injectable so the selftest can serve fixtures; the real one is politeFetch.
export async function fetchSources(keys, idx, now = new Date(), get = realGet) {
  const out = []
  // Sources run one after another; politeFetch already serialises per host, and one run is a few dozen requests.
  for (const src of SOURCES.filter(s => keys.includes(s.key))) {
    const tally = new Tally()
    try {
      const r = await FETCHERS[src.key](src, idx, now, get)
      out.push({ key: src.key, reachable: true, ...r, cands: screenCandidates(r.cands, src.key, r.tally) })
    } catch (e) {
      const brk = e instanceof ParserBreak
      out.push({ key: src.key, reachable: !(e instanceof Unreachable), seen: 0, cands: [], tally,
        error: { kind: brk ? 'parser_break' : 'unreachable', why: brk ? e.why : (e instanceof Unreachable ? e.message : `unexpected ${e?.name || 'error'}`) } })
    }
  }
  return out
}
