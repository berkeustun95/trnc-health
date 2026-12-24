// Retry and rate-limit policy for the Novest image mirror (scripts/mirror-novest-images.mjs only). Node built-ins only.
// The repo and the Actions logs are public: nothing here logs or throws a query string, relay URL, key or CA.

const RETRY_AFTER_SECONDS = /^\d{1,6}$/
const RETRY_AFTER_DATE = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/
// Waits before retry 1, 2, 3 of one refused request. A shorter Retry-After never shortens them (measured 24 Dec 2026:
// a retry 6-10 s after a 503 was refused 10 times out of 10).
const LADDER_MS = [40_000, 120_000, 240_000]
const RETRY_AFTER_MAX_MS = 600_000
const MAX_RUN_MS = 30 * 60_000
const DOWNLOAD_PATH = '/wp-content/uploads/'

export function sanitizeRetryAfter(v) {
  return typeof v === 'string' && v.length <= 40 && (RETRY_AFTER_SECONDS.test(v) || RETRY_AFTER_DATE.test(v)) ? v : null
}

const intSetting = (env, name, min, max, def) => {
  const raw = env[name]
  if (raw === undefined || raw === '') return { v: def, env: false }
  if (!/^[1-9]\d{0,3}$/.test(raw) || Number(raw) < min || Number(raw) > max) throw new Error(`${name} must be an integer from ${min} to ${max}`)
  return { v: Number(raw), env: true }
}

// Novest answers 429 once 5 calls reach it within a rolling 60 s (measured from Hermes, 2026-11-21). Relay route only:
// call starts are spaced evenly, `windowMs / calls` apart, counting every attempt (retries too) and, unless switched off,
// photo downloads. Bursts followed by a long pause drew 503s.
export function resolveRateLimit(env, route) {
  if (route !== 'relay') return null
  const calls = intSetting(env, 'NOVEST_RATE_CALLS', 1, 10, 4)
  const win = intSetting(env, 'NOVEST_RATE_WINDOW_S', 10, 600, 65)
  const cd = env.NOVEST_RATE_COUNT_DOWNLOADS
  if (cd !== undefined && cd !== '' && cd !== 'true' && cd !== 'false') throw new Error('NOVEST_RATE_COUNT_DOWNLOADS must be true or false')
  return { calls: calls.v, windowMs: win.v * 1000, countDownloads: cd !== 'false', source: calls.env || win.env || (cd ?? '') !== '' ? 'env' : 'default' }
}

export function createRetryingFetch({ fetch: base, route, rate = null, maxRunMs = MAX_RUN_MS, sleep = ms => new Promise(r => setTimeout(r, ms)), now = Date.now, log = l => console.log(l) }) {
  const startedAt = now()
  const deadline = startedAt + maxRunMs
  const gapMs = rate ? Math.ceil(rate.windowMs / rate.calls) : 0
  let lastStart = -Infinity
  let tail = Promise.resolve()
  let stopped = null
  const st = { api: 0, downloads: 0, waitedMs: 0, api429: 0, download429: 0, busy: 0, server: 0, retries: 0 }

  // A timer may fire early, so both waits loop on the clock.
  const sleepUntil = async at => { while (now() < at) await sleep(at - now()) }

  const retryAfterMs = retryAfter => {
    if (retryAfter === null) return 0
    const secs = /^\d+$/.test(retryAfter) ? Number(retryAfter) : (Date.parse(retryAfter) - now()) / 1000
    return Number.isFinite(secs) && secs > 0 ? Math.ceil(secs) * 1000 : 0
  }

  async function attempt(url, init) {
    try {
      const res = await base(url, init)
      // The body is read inside this request's turn, so the next call never starts while one is still arriving.
      if (res.body) await res.clone().arrayBuffer()
      return { res }
    } catch (e) {
      if (e?.relayError === 'busy') return { busy: e }
      throw e
    }
  }

  // Retried: a 429, a relay "busy" refusal and any 5xx. Only the refused request is asked again, so a list read goes on
  // from the page it stopped at. It keeps its turn through every wait, so no other caller spends a call on the same
  // refusing window. A request that cannot be saved stops the run: every later call fails without touching the network.
  async function turn(url, init) {
    const path = new URL(String(url)).pathname
    const isDownload = path.startsWith(DOWNLOAD_PATH)
    const paced = rate !== null && (rate.countDownloads || !isDownload)
    if (stopped) throw Object.assign(new Error(`not sent: Novest calls stopped earlier in this run (${stopped.kind}) on ${path}`), { notAttempted: true })
    let retries = 0
    let refused = null
    for (;;) {
      const at = paced ? lastStart + gapMs : now()
      if (now() > deadline || at > deadline) {
        stopped = refused ? { kind: refused.kind, status: refused.status } : { kind: 'deadline', status: null }
        const why = `the run's time limit for Novest calls is reached`
        throw Object.assign(new Error(refused ? `${refused.text}; ${why}` : `not sent: ${why} on ${path}`), { notAttempted: !refused })
      }
      if (now() < at) { st.waitedMs += at - now(); await sleepUntil(at) }
      if (paced) lastStart = now()
      if (isDownload) st.downloads++; else st.api++
      const { res, busy } = await attempt(url, init)
      const server = !busy && res.status >= 500
      if (!busy && !server && res.status !== 429) return res
      if (busy) st.busy++; else if (server) st.server++; else if (isDownload) st.download429++; else st.api429++
      const retryAfter = sanitizeRetryAfter(busy ? busy.retryAfter : res.headers.get('retry-after'))
      const raText = `Retry-After: ${retryAfter ?? 'none'}`
      const what = busy ? 'relay refused: busy (429)' : `Novest answered ${res.status} ${route === 'relay' ? 'via relay' : '(direct)'}`
      // Through the relay a 5xx is Novest's own only when the relay says it passed it on.
      const kind = busy ? 'relay-busy' : !server ? 'novest-429'
        : route !== 'relay' || res.headers.get('x-relay-source') === 'upstream' ? 'novest-5xx' : 'relay-5xx'
      refused = { kind, status: busy ? 429 : res.status, text: `${what} on ${path} (${raText})` }
      const asked = retryAfterMs(retryAfter)
      const ms = Math.max(LADDER_MS[retries] ?? 0, asked)
      const giveUp = retries >= LADDER_MS.length ? `gave up after ${retries}/${LADDER_MS.length} retries`
        : asked > RETRY_AFTER_MAX_MS ? `Retry-After is over ${RETRY_AFTER_MAX_MS / 1000}s, not retried`
        : now() + ms > deadline ? `the run's time limit ends before the next retry`
        : null
      const line = `novest ${busy ? 'relay refused busy' : res.status} route=${route} path=${path} ${raText}`
      if (giveUp) {
        stopped = { kind: refused.kind, status: refused.status }
        log(`${line} stopping: ${giveUp}`)
        throw new Error(`${refused.text}; ${giveUp}`)
      }
      retries++
      st.retries++
      log(`${line} wait=${ms / 1000}s retry ${retries}/${LADDER_MS.length}`)
      await sleepUntil(now() + ms)
    }
  }

  // Strictly one call at a time, first come first served, on both routes.
  function retryingFetch(url, init) {
    const p = tail.then(() => turn(url, init))
    tail = p.then(() => {}, () => {})
    return p
  }

  retryingFetch.stopped = () => (stopped ? { ...stopped } : null)
  retryingFetch.elapsedMs = () => now() - startedAt

  // The one per-run line that answers "do photo downloads count towards Novest's limit".
  retryingFetch.summary = () => {
    const lim = rate ? `${rate.calls}/${rate.windowMs / 1000}s downloads ${rate.countDownloads ? 'counted' : 'NOT counted'}` : 'off'
    const dl = st.downloads === 0 ? 'no downloads this run (no evidence)'
      : st.download429 > 0 ? `${st.download429} of ${st.downloads} got a Novest 429 (downloads DO count)`
      : rate?.countDownloads ? `${st.downloads}, no 429 (paced by the limiter, so no evidence either way)`
      : `${st.downloads}, no 429 (unpaced: downloads do not seem to count)`
    return `novest calls: route=${route} limiter=${lim} calls=${st.api + st.downloads} (api ${st.api}, downloads ${st.downloads}) limiter-wait=${Math.round(st.waitedMs / 1000)}s ` +
      `429s: api ${st.api429}, downloads ${st.download429}, relay-busy ${st.busy} server-errors ${st.server} retries ${st.retries} | downloads: ${dl}`
  }
  return retryingFetch
}
