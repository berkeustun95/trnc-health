// Shared fake supabase client for the organiser review tests (slice 4).
// - STATEFUL storage: a move or remove really relocates files between the two buckets, list reads them (folders have id null, like the real API).
//   Options for "the move happened but the answer was lost" (`move` hook returns { lost: true, error }).
// - Tables are arrays of rows. A select is projected to the columns it names; a select or filter on an `events` column outside the columns the
//   authenticated role may read is REJECTED like the real API does. That list is parsed from the GRANT SELECT statements of the migrations, not typed.
// - Storage moves obey what the policies of 20261290 allow an ADMIN: out of event-submissions into event-images only under organiser/ (event_submissions_admin_move),
//   out of event-images/organiser/ into event-submissions at ANY path (event_images_admin_unpublish); USING and WITH CHECK are OR'd over the two policies, so a
//   private -> private move is fine too. Anything else is refused like the real API.
// - Any hook (rpc, move, listError, remove) may be async: a test hands in `deferred()` and resolves it later, so a request can hang and answer late.
// - Every storage and rpc call is recorded in `calls`.
const fs = require('fs')
const path = require('path')

function grantedEventColumns() {
  const dir = path.join(__dirname, '..', '..', 'supabase', 'migrations')
  const cols = new Set()
  for (const f of ['20261264_events_photos_security.sql', '20261290_events_organiser.sql']) {
    const sql = fs.readFileSync(path.join(dir, f), 'utf8')
    for (const m of sql.matchAll(/GRANT SELECT \(([^)]*)\)\s+ON public\.events TO ([^;]*);/gi)) {
      if (/authenticated/i.test(m[2])) m[1].split(',').forEach(c => c.trim() && cols.add(c.trim()))
    }
  }
  return cols
}
const GRANTED = grantedEventColumns()

const PRIVATE = 'event-submissions'
const PUBLIC = 'event-images'

function makeFake(o = {}) {
  const st = {
    calls: [],
    selects: [],
    uid: o.uid ?? 'admin-me',
    buckets: { [PRIVATE]: new Set(o.private ?? []), [PUBLIC]: new Set(o.public ?? []) },
    tables: { events: [], event_submissions: [], event_review_log: [], place_members: [], ...(o.tables ?? {}) },
    rejected: [],
  }
  const calls = st.calls
  const rpcDefault = {
    admin_event_settings: () => ({ data: { settings: { approvals_open: true } }, error: null }),
    admin_event_flags: args => ({
      data: st.tables.events.filter(e => (args.p_ids ?? []).includes(e.id)).map(e => ({ event_id: e.id, hidden_at: e.hidden_at ?? null, removed_by_admin: e.removed_by_admin === true })), error: null,
    }),
    admin_event_organizers: args => ({
      data: st.tables.events.filter(e => (args.p_ids ?? []).includes(e.id)).map(e => ({ event_id: e.id, organizer_id: e.organizer_id ?? null })), error: null,
    }),
  }

  function builder(table) {
    const q = { cols: null, filters: [], order: null, lim: null }
    const err = message => ({ data: null, error: { message } })
    const api = {
      select: cols => { q.cols = String(cols ?? '*').split(',').map(c => c.trim()); return api },
      eq: (c, v) => { q.filters.push(r => r[c] === v); q.fcols = [...(q.fcols ?? []), c]; return api },
      in: (c, vs) => { q.filters.push(r => vs.includes(r[c])); q.fcols = [...(q.fcols ?? []), c]; return api },
      order: (c, opts) => { q.order = { c, asc: opts?.ascending !== false }; return api },
      limit: n => { q.lim = n; return api },
      or: () => api,
      maybeSingle: async () => { const r = run(); if (r.error) return r; if (r.data.length > 1) return err('multiple rows'); return { data: r.data[0] ?? null, error: null } },
      then: (res, rej) => Promise.resolve(run()).then(res, rej),
    }
    function run() {
      st.selects.push([table, q.cols])
      if (table === 'events') {
        const bad = [...(q.cols ?? []), ...(q.fcols ?? [])].filter(c => !GRANTED.has(c))
        if (bad.length) { st.rejected.push(bad); return err(`permission denied for table events (${bad.join(',')})`) }
      }
      const forced = o.readError?.(table, q, st)
      if (forced) return { data: null, error: forced }
      let rows = (st.tables[table] ?? []).filter(r => q.filters.every(f => f(r)))
      if (q.order) rows = [...rows].sort((a, b) => (a[q.order.c] > b[q.order.c] ? 1 : -1) * (q.order.asc ? 1 : -1))
      if (q.lim != null) rows = rows.slice(0, q.lim)
      const cols = q.cols && !q.cols.includes('*') ? q.cols : null
      return { data: rows.map(r => (cols ? Object.fromEntries(cols.map(c => [c, r[c]])) : { ...r })), error: null }
    }
    return api
  }

  const bucket = name => ({
    move: async (from, to, opts) => {
      const dest = opts?.destinationBucket ?? name
      calls.push(['move', name, from, to, dest])
      const hook = (await o.move?.(name, from, to, st)) ?? {}
      if (hook.error && !hook.lost) return { data: null, error: hook.error }
      const usingOk = name === PRIVATE || (name === PUBLIC && from.startsWith('organiser/'))
      const checkOk = dest === PRIVATE || (dest === PUBLIC && to.startsWith('organiser/'))
      if (!usingOk || !checkOk) return { data: null, error: { message: 'new row violates row-level security policy' } }
      if (!st.buckets[name].has(from)) return { data: null, error: { message: 'Object not found' } }
      if (st.buckets[dest].has(to)) return { data: null, error: { message: 'The resource already exists' } }
      st.buckets[name].delete(from)
      st.buckets[dest].add(to)
      return hook.error ? { data: null, error: hook.error } : { data: { message: 'Successfully moved' }, error: null }
    },
    remove: async paths => {
      calls.push(['remove', name, paths])
      const hook = await o.remove?.(name, paths, st)
      if (hook) return { data: null, error: hook }
      for (const p of paths) st.buckets[name].delete(p)
      return { data: [], error: null }
    },
    list: async (dir, opts) => {
      calls.push(['list', name, dir])
      const hook = await o.listError?.(name, dir, st)
      if (hook) return { data: null, error: hook }
      const seen = new Map()
      for (const p of st.buckets[name]) {
        if (!p.startsWith(`${dir}/`)) continue
        const rest = p.slice(dir.length + 1)
        const slash = rest.indexOf('/')
        if (slash === -1) seen.set(rest, { name: rest, id: `id-${rest}` })
        else if (!seen.has(rest.slice(0, slash))) seen.set(rest.slice(0, slash), { name: rest.slice(0, slash), id: null })
      }
      const all = [...seen.values()].sort((a, b) => (a.name > b.name ? 1 : -1))
      return { data: all.slice(opts?.offset ?? 0, (opts?.offset ?? 0) + (opts?.limit ?? 100)), error: null }
    },
    createSignedUrl: async p => ({ data: { signedUrl: `https://signed.test/${p}` }, error: null }),
  })

  const client = {
    calls, st,
    auth: { getSession: async () => (st.uid ? { data: { session: { user: { id: st.uid } } } } : { data: { session: null } }) },
    from: builder,
    rpc: async (name, args) => {
      calls.push(['rpc', name, args])
      const h = o.rpc?.[name] ?? rpcDefault[name]
      if (!h) return { data: null, error: null }
      return await h(args, st)
    },
    storage: { from: bucket },
  }
  return client
}

// a request that never answers until the test says so
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r }); return { promise, resolve } }
const moves = c => c.calls.filter(x => x[0] === 'move')
const rpcs = (c, name) => c.calls.filter(x => x[0] === 'rpc' && x[1] === name)
const where = (c, bucket, p) => c.st.buckets[bucket].has(p)

module.exports = { makeFake, deferred, moves, rpcs, where, PRIVATE, PUBLIC, GRANTED }
