// The Novest listing feed with its terms embedded: one request per 100 listings, one at a time.
// Returns a complete feed or throws; nothing partial ever reaches the mapping.
import { BASE, UA } from '../_shared/novest-feed.mjs'

const TAXONOMIES = {
  property_type: 'T', property_status: 'S', property_state: 'ST', property_city: 'CI', property_feature: 'F',
}
const FIELDS = `id,date_gmt,link,title,content,property_meta,${Object.keys(TAXONOMIES).join(',')},_links,_embedded`
const RETRY_WAITS_MS = [10_000, 20_000, 40_000]
const WINDOW_MS = 65_000
const MAX_STARTS = 4            // per window: our own measurement of what their server takes, not an agreement
const ATTEMPT_MS = 45_000
const MIN_ATTEMPT_MS = 15_000   // the full list takes about 10 s to start arriving

const fail = (errorClass, message) => Object.assign(new Error(message), { errorClass })
const incomplete = what => fail('novest_feed_incomplete', `feed incomplete: ${what}`)

function statusClass(s) {
  if (s === 429) return 'novest_rate_limited'   // may be our own rate, so never "outside ADA"
  if ((s >= 502 && s <= 504) || (s >= 520 && s <= 529)) return 'novest_site_down_outside_ada'
  return s >= 500 ? 'novest_server_error' : 'novest_refused_request'
}

function retryAfterMs(value, now) {
  const v = (value ?? '').trim()
  if (/^\d+$/.test(v)) return Number(v) * 1000
  const at = /^[A-Za-z]{3}, /.test(v) ? Date.parse(v) : NaN
  return Number.isFinite(at) ? at - now : 0
}

export async function readFeed({
  deadline,
  fetch: fetchImpl = (u, i) => fetch(u, i),
  sleep = ms => new Promise(r => setTimeout(r, ms)),
  now = () => Date.now(),
  log = _line => {},
  starts = [],
}) {
  async function readPage(page) {
    const url = new URL(`${BASE}/properties`)
    url.search = String(new URLSearchParams({
      orderby: 'modified', order: 'desc', per_page: '100', page: String(page), _embed: 'wp:term', _fields: FIELDS,
    }))
    let retryAt = 0
    let refused = null
    for (let attempt = 0; ; attempt++) {
      const slot = starts.length < MAX_STARTS ? 0 : starts[starts.length - MAX_STARTS] + WINDOW_MS
      const at = Math.max(now(), retryAt, slot)
      const outOfTime = () => refused ?? fail('sync_out_of_time', `no time left to ask for feed page ${page}`)
      if (at + MIN_ATTEMPT_MS > deadline) throw outOfTime()
      while (now() < at) await sleep(at - now())   // a timer can fire early
      const started = now()
      if (started + MIN_ATTEMPT_MS > deadline) throw outOfTime()
      starts.push(started)

      let res, text
      try {
        res = await fetchImpl(url, {
          headers: { 'User-Agent': UA, Accept: 'application/json' },
          signal: AbortSignal.timeout(Math.min(ATTEMPT_MS, deadline - started)),
        })
        if (res.ok) text = await res.text()
      } catch (e) {
        throw fail('novest_no_answer', `feed page ${page}: no answer (${e?.name ?? 'unknown'})`)
      }

      if (res.ok) {
        let body
        try { body = JSON.parse(text) } catch { /* their browser-check page */ }
        if (!Array.isArray(body)) throw fail('novest_bad_answer', `feed page ${page}: HTTP ${res.status} without a JSON list`)
        return { body, total: res.headers.get('x-wp-total'), pages: Number(res.headers.get('x-wp-totalpages')) || 1 }
      }

      res.body?.cancel().catch(() => {})
      refused = fail(statusClass(res.status), `feed page ${page}: HTTP ${res.status} after ${attempt + 1} attempt(s)`)
      if ((res.status !== 429 && res.status < 500) || attempt >= RETRY_WAITS_MS.length) throw refused
      retryAt = now() + Math.max(RETRY_WAITS_MS[attempt], retryAfterMs(res.headers.get('retry-after'), now()))
      log(`feed page ${page}: HTTP ${res.status}, retry ${attempt + 1} in ${Math.ceil((retryAt - now()) / 1000)}s`)
    }
  }

  const first = await readPage(1)
  if (!/^\d+$/.test(first.total ?? '')) throw incomplete('no x-wp-total')
  const feed = [...first.body]
  for (let page = 2; page <= first.pages; page++) {
    const next = await readPage(page)
    if (next.total !== first.total) throw incomplete('the total changed between pages')
    feed.push(...next.body)
  }
  if (feed.length !== Number(first.total)) throw incomplete('the count differs from x-wp-total')

  return { feed, ...checkListings(feed) }
}

function checkListings(feed) {
  const maps = { T: new Map(), S: new Map(), ST: new Map(), CI: new Map(), F: new Map() }   // the values of TAXONOMIES
  const ids = new Set()
  for (const p of feed) {
    if (!Number.isInteger(p?.id) || ids.has(p.id)) throw incomplete('listing ids are not unique integers')
    ids.add(p.id)
    if (typeof p.title?.rendered !== 'string' || typeof p.content?.rendered !== 'string' ||
        typeof p.link !== 'string' || !('date_gmt' in p) ||
        typeof p.property_meta !== 'object' || p.property_meta === null || Array.isArray(p.property_meta)) {
      throw incomplete('a listing is missing a field')
    }
    // WordPress omits _embedded for a listing with no terms at all; the id comparison below allows exactly that.
    const groups = p._embedded?.['wp:term']
    const embedded = Array.isArray(groups) ? groups.flat() : []
    for (const [taxonomy, key] of Object.entries(TAXONOMIES)) {
      if (!Array.isArray(p[taxonomy])) throw incomplete(`a listing has no ${taxonomy} ids`)
      const terms = embedded.filter(t => t?.taxonomy === taxonomy)
      const got = new Set(terms.map(t => t.id))
      const want = new Set(p[taxonomy])
      if (got.size !== want.size || [...want].some(id => !got.has(id))) {
        throw incomplete(`${taxonomy} terms differ from the ids`)
      }
      for (const { id, slug, name } of terms) {
        if (typeof slug !== 'string' || !slug || typeof name !== 'string' || !name) {
          throw incomplete(`a ${taxonomy} term has no slug or name`)
        }
        const seen = maps[key].get(id)
        if (seen && (seen.slug !== slug || seen.name !== name)) throw incomplete(`a ${taxonomy} term has two spellings`)
        maps[key].set(id, { id, slug, name })
      }
    }
  }
  return maps
}
