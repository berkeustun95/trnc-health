// Runs a sync-novest index.ts offline: real handler, stubbed fetch, fake database that records writes, virtual clock.
import { registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'

registerHooks({
  resolve(spec, context, next) {
    if (!spec.startsWith('https://esm.sh/@supabase/supabase-js')) return next(spec, context)
    return { url: 'data:text/javascript,export const createClient = () => globalThis.__fakeSupabase', shortCircuit: true }
  },
})

const SUPABASE_URL = 'http://supabase.invalid'
const SERVICE_KEY = 'offline-test-key'
export const TAXONOMIES = ['property_type', 'property_status', 'property_state', 'property_city', 'property_feature']

export const termsOf = (listings, taxonomy) => [...new Map(listings
  .flatMap(p => (p._embedded?.['wp:term'] ?? []).flat())
  .filter(t => t.taxonomy === taxonomy)
  .map(t => [t.id, { id: t.id, name: t.name, slug: t.slug }])).values()]

// Serves a list of listings as WordPress would: the embedded feed, and the separate term endpoints.
export function feedServer(listings, { total } = {}) {
  return url => {
    const path = url.pathname.split('/wp/v2/')[1]
    const per = Number(url.searchParams.get('per_page')), page = Number(url.searchParams.get('page'))
    let all = TAXONOMIES.includes(path) ? termsOf(listings, path) : listings
    if (path === 'properties' && !url.searchParams.has('_embed')) all = all.map(({ _embedded, ...p }) => p)
    return new Response(JSON.stringify(all.slice((page - 1) * per, page * per)), {
      headers: { 'x-wp-total': String(total ?? all.length), 'x-wp-totalpages': String(Math.ceil(all.length / per)) },
    })
  }
}

function fakeSupabase(dbRows, writes, tables, broken, hanging, records) {
  return {
    from(table) {
      const op = { table, where: [] }
      const q = {
        select(cols) { Object.assign(op, { kind: 'select', cols: cols.split(',') }); return q },
        upsert(payload, opts) { Object.assign(op, { kind: 'upsert', payload, onConflict: opts?.onConflict }); return q },
        update(values) { Object.assign(op, { kind: 'update', values }); return q },
        eq(col, v) { op.where.push(['eq', col, v]); return q },
        in(col, v) { op.where.push(['in', col, v]); return q },
        gte(col, v) { op.where.push(['gte', col, v]); return q },
        insert(payload) { Object.assign(op, { kind: 'insert', payload }); return q },
        abortSignal(s) { op.signal = s; return q },
        limit(n) { op.limit = n; return q },
        order(col, o) { op.order = [col, o?.ascending !== false]; return q },
        range(a, b) { op.range = [a, b]; return q },
        maybeSingle: async () => ({ data: { id: op.where[0][2], status: 'active' }, error: null }),
        then(ok, bad) {
          let result = { error: null }
          const { signal, ...sent } = op
          // A database call that never answers: only its own time limit ends it (not waited for; without one the run never settles).
          if (hanging.includes(`${op.kind} ${table}`)) {
            return signal ? Promise.resolve({ data: null, error: { message: 'timed out' } }).then(ok, bad) : new Promise(() => {})
          }
          if (broken.includes(`${op.kind} ${table}`)) result = { data: null, error: { message: 'broken on purpose' } }
          else if (op.kind === 'select' && table !== 'properties') {
            const data = (tables[table] ?? []).filter(r => op.where.every(([k, c, v]) => (k === 'gte' ? r[c] >= v : r[c] === v)))
            if (op.order) data.sort((a, b) => (a[op.order[0]] < b[op.order[0]] ? -1 : 1) * (op.order[1] ? 1 : -1))
            result = { data: data.slice(0, op.limit), error: null }
          }
          else if (op.kind === 'select') {
            const data = dbRows.slice(op.range[0], op.range[1] + 1)
              .map(r => Object.fromEntries(op.cols.filter(c => c in r).map(c => [c, r[c]])))
            result = { data, count: dbRows.length, error: null }
          }
          else writes.push(JSON.parse(JSON.stringify({ ...sent, recordsBefore: table === 'notifications' ? records.length : undefined })))
          return Promise.resolve(result).then(ok, bad)
        },
      }
      return q
    },
  }
}

let loads = 0

// novest(url, callNumber, signal, send) answers each Novest request. Times in the result are ms since the worker booted;
// idleMs passes between boot and the request, as in a reused worker. send() makes another request to the same worker
// while this run is active; `again` more requests follow one by one after it has ended (results in `later`).
export async function runSync({ indexPath, novest, dbRows = [], body = {}, idleMs = 0, again = 0, tables = {}, broken = [], hanging = [], push }) {
  const real = { now: Date.now, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout,
    fetch: globalThis.fetch, log: console.log, error: console.error }
  const T0 = Date.parse('2030-01-01T00:00:00Z')
  let t = T0, seq = 0
  const timers = new Map()
  const writes = [], records = [], calls = [], pushes = [], background = []
  let handler

  Date.now = () => t
  // The handler's 50 s answer timer is the only one that can be pending while real work (no virtual wait) is running.
  globalThis.setTimeout = (fn, ms = 0) => { timers.set(++seq, { at: t + Math.max(0, ms), fn, answer: ms === 50_000 }); return seq }
  globalThis.clearTimeout = id => timers.delete(id)
  console.log = console.error = () => {}
  globalThis.__fakeSupabase = fakeSupabase(dbRows, writes, tables, broken, hanging, records)
  globalThis.EdgeRuntime = { waitUntil: p => background.push(p) }
  globalThis.Deno = {
    serve: h => { handler = h },
    // Fake: every other variable the function asks for is the made-up key. Nothing here can reach a real project.
    env: { get: k => (k === 'SUPABASE_URL' ? SUPABASE_URL : SERVICE_KEY) },
  }
  globalThis.fetch = async (input, init) => {
    const url = new URL(input)
    if (url.origin === SUPABASE_URL) {
      const fn = url.pathname.split('/rpc/')[1]
      if (fn === 'record_data_job_run') records.push({ ...JSON.parse(init.body), at: t - T0 })
      return new Response(JSON.stringify(fn === 'data_job_gate' ? 'run' : 1))
    }
    if (url.host === 'exp.host') {
      pushes.push(JSON.parse(init.body))
      return push ? push(init.signal) : new Response('{}')
    }
    calls.push({ url: String(url), at: t - T0 })
    return novest(url, calls.length, init?.signal, send)
  }
  const send = async () => {
    const res = await handler(new Request('http://fn.invalid', {
      method: 'POST', headers: { Authorization: `Bearer ${SERVICE_KEY}` }, body: JSON.stringify(body),
    }))
    return { status: res.status, body: await res.json() }
  }

  // Virtual time moves only after a real pause; a lone answer timer waits up to 5 s for real work (hashing) to finish.
  async function settle(promise) {
    let done = false, value, failure
    promise.then(v => { done = true; value = v }, e => { done = true; failure = e })
    for (let idle = 0; !done;) {
      await new Promise(r => real.setTimeout(r, 10))
      if (done) break
      const next = [...timers].sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0]
      if (!next) { if (++idle > 500) throw new Error('sync harness: the run never settled'); continue }
      if (timers.size === 1 && next[1].answer && ++idle <= 500) continue
      idle = 0
      timers.delete(next[0])
      t = Math.max(t, next[1].at)
      next[1].fn()
    }
    if (failure) throw failure
    return value
  }

  try {
    await import(`${pathToFileURL(indexPath).href}?load=${++loads}`)
    t += idleMs
    const res = await settle(send())
    const answeredAt = t - T0
    const out = { ...res, answeredAt, writesAtAnswer: writes.length, recordsAtAnswer: records.length }
    await settle(Promise.all(background))
    const later = []
    for (let i = 0; i < again; i++) {
      later.push(await settle(send()))
      await settle(Promise.all(background))
    }
    return { ...out, later, writes, records, calls, pushes, background: background.length }
  } finally {
    Date.now = real.now
    Object.assign(globalThis, { setTimeout: real.setTimeout, clearTimeout: real.clearTimeout, fetch: real.fetch })
    console.log = real.log
    console.error = real.error
  }
}

export const normaliseWrites = writes => JSON.parse(JSON.stringify(writes, (k, v) => (k === 'last_seen_at' ? 'NOW' : v)))
