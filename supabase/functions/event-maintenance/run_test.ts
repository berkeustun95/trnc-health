// deno test supabase/functions/event-maintenance/run_test.ts
// The client is a fake (buckets, tables, the three work RPCs); the move code under test is the real shared copy.
import { run, gateAnswer, isLiveRow, DELETE_CAP, FILE_CAP, MOVE_BUDGET_MS, PRIVATE_DELETE_BRAKE, PUBLIC_DELETE_BRAKE, type Deps } from './run.ts'

const token = (role: string) => `Bearer x.${btoa(JSON.stringify({ role })).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')}.sig`
const SERVICE = token('service_role')
const APPLY = { apply: true }
const SWEEP = { apply: true, sweep: true }
const assert = (ok: boolean, msg: string) => { if (!ok) throw new Error(msg) }
const eq = (got: unknown, want: unknown, msg: string) => assert(JSON.stringify(got) === JSON.stringify(want), `${msg}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`)

const PUB = 'event-images', PRIV = 'event-submissions'
const NOW = Date.parse('2027-01-10T12:00:00Z')
const id = (kind: number, i: number) => `${String(kind).padStart(8, '0')}-0000-4000-8000-${String(i).padStart(12, '0')}`
const AUTHOR = id(1, 1)
const SUB = (i: number) => id(2, i), EV = (i: number) => id(3, i)
const pub = (s: number, f = '1.jpg') => `organiser/${SUB(s)}/${f}`
const priv = (s: number, f = '1.jpg') => `${AUTHOR}/${SUB(s)}/${f}`
const url = (s: number, f = '1.jpg') => `https://x.supabase.co/storage/v1/object/public/${PUB}/${pub(s, f)}`

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>
const liveEvent = (i: number, images: string[], over: Row = {}): Row =>
  ({ id: EV(i), source: 'organizer', status: 'approved', hidden_at: null, removed_by_admin: false, start_date: '2027-01-20T18:00:00Z', end_date: null, images, ...over })
const submission = (s: number, over: Row = {}): Row =>
  ({ id: SUB(s), author_id: AUTHOR, owner_place_id: null, event_id: EV(s), kind: 'new', state: 'approved', version: 1, photos: [priv(s)], ...over })

interface World { events?: Row[]; subs?: Row[]; moves?: Row[]; files?: [string, string, string?][]; unwanted?: Row[]; restores?: Row[]; orphans?: Row[] }
function rig(w: World, o: { paused?: boolean; failMove?: (from: string, to: string) => boolean; msPerMove?: number; brokenRpc?: string; brokenTable?: string } = {}) {
  const tables: Record<string, Row[]> = { events: w.events ?? [], event_submissions: w.subs ?? [], event_photo_moves: w.moves ?? [] }
  const files = new Map<string, string>((w.files ?? []).map(([b, p, tag]) => [`${b}|${p}`, tag ?? `tag-of-${p}`]))
  const calls = { moves: [] as string[], removed: [] as string[], updates: [] as number[], logs: [] as string[], records: [] as unknown[], gate: 0 }
  let clock = NOW
  const query = (name: string) => {
    let rows = tables[name]
    let patch: Row | null = null
    const q = {
      select: (_c: string) => q,
      eq: (k: string, v: unknown) => { rows = rows.filter(r => r[k] === v); return q },
      in: (k: string, v: unknown[]) => { rows = rows.filter(r => v.includes(r[k])); return q },
      is: (k: string, v: unknown) => { rows = rows.filter(r => (r[k] ?? null) === v); return q },
      order: (_k: string, _o: unknown) => q,
      gt: (k: string, v: string) => { rows = rows.filter(r => r[k] > v); return q },
      limit: (n: number) => { rows = rows.slice(0, n); return q },
      update: (p: Row) => { patch = p; return q },
      maybeSingle: () => Promise.resolve({ data: rows[0] ?? null, error: null }),
      then: (ok: (v: unknown) => unknown) => {
        if (patch) for (const r of rows) { Object.assign(r, patch); calls.updates.push(r.id) }
        return Promise.resolve(name === o.brokenTable ? { data: null, error: { message: 'x' } } : { data: rows, error: null }).then(ok)
      },
    }
    return q
  }
  const client = {
    from: query,
    rpc: (name: string, args: Row) => {
      if (name === o.brokenRpc) return Promise.resolve({ data: null, error: { message: 'x' } })
      const data = name === 'event_photo_unwanted' ? (w.unwanted ?? []).filter(f => args.p_include_pending || !f.pending).slice(0, args.p_limit)
        : name === 'event_photo_restore_due' ? (w.restores ?? []).slice(0, args.p_limit)
        : name === 'event_photo_orphans' ? (w.orphans ?? []).slice(0, args.p_limit) : null
      return Promise.resolve({ data, error: data ? null : { message: `no rpc ${name}` } })
    },
    storage: {
      from: (bucket: string) => ({
        list: (dir: string) => {
          const out = new Map<string, Row>()
          for (const [k, tag] of files) {
            const [b, p] = k.split('|')
            if (b !== bucket || !p.startsWith(`${dir}/`)) continue
            const [head, ...rest] = p.slice(dir.length + 1).split('/')
            out.set(head, rest.length ? { name: head, id: null } : { name: head, id: p, metadata: { eTag: `"${tag}"` } })
          }
          return Promise.resolve({ data: [...out.values()], error: null })
        },
        move: (from: string, to: string, opts: { destinationBucket: string }) => {
          clock += o.msPerMove ?? 0
          const src = `${bucket}|${from}`, dst = `${opts.destinationBucket}|${to}`
          calls.moves.push(`${src} > ${dst}`)
          if (o.failMove?.(src, dst) || !files.has(src) || files.has(dst)) return Promise.resolve({ error: { message: 'no' } })
          files.set(dst, files.get(src)!); files.delete(src)
          return Promise.resolve({ data: {}, error: null })
        },
        remove: (paths: string[]) => {
          for (const p of paths) { calls.removed.push(`${bucket}|${p}`); files.delete(`${bucket}|${p}`) }
          return Promise.resolve({ data: paths, error: null })
        },
      }),
    },
  }
  const deps: Deps = {
    client,
    gate: () => { calls.gate++; return Promise.resolve(o.paused ? 'paused' : 'run') },
    now: () => clock,
    log: c => calls.logs.push(c),
    record: (outcome, cls) => { calls.records.push([outcome, cls]); return Promise.resolve(null) },
  }
  const has = (bucket: string, path: string) => files.has(`${bucket}|${path}`)
  const go = (input: unknown, auth: string = SERVICE) => run(auth, 'the-key', input, deps)
  return { go, calls, has, files, tables, deps }
}

// one cancelled event with a public poster and an open queue row
const cancelled = (): World => ({
  events: [liveEvent(1, [url(1)], { status: 'cancelled' })], subs: [submission(1)],
  moves: [{ id: 7, event_id: EV(1), direction: 'to_private', done_at: null, queued_at: 'a' }],
  files: [[PUB, pub(1)]], unwanted: [{ name: pub(1), submission_id: SUB(1) }],
})
const orphan = (bucket: string, name: string, s: number, reason: string): Row => ({ bucket, name, submission_id: SUB(s), reason })

Deno.test('only the service role may run it', async () => {
  for (const auth of ['', 'Bearer garbage', token('authenticated'), token('anon')]) {
    const t = rig(cancelled())
    const r = await t.go(SWEEP, auth)
    assert(r.status === 403 && !t.calls.moves.length && !t.calls.gate && !t.calls.records.length, 'a non-service caller was let in')
  }
  assert((await rig({}).go({}, 'Bearer the-key')).status === 200, 'positive control: the exact key')
})

Deno.test('a cancelled event\'s poster goes back to private and the queue row closes', async () => {
  const t = rig(cancelled())
  const r = await t.go(APPLY)
  assert(t.has(PRIV, priv(1)) && !t.has(PUB, pub(1)), 'not moved')
  eq([r.body.moved, r.body.queue_done, t.calls.removed.length, t.tables.event_photo_moves[0].done_at !== null], [1, 1, 0, true], 'counts')
  eq(t.calls.records, [['ok', null]], 'record')
})

Deno.test('no apply = dry: counts only, nothing changed, nothing recorded', async () => {
  for (const body of [null, {}, { apply: 'true' }, { sweep: true }]) {
    const w = cancelled()
    w.orphans = [orphan(PUB, pub(9), 9, 'public_orphan')]
    w.files!.push([PUB, pub(9)])
    const t = rig(w)
    const r = await t.go(body)
    assert(r.status === 200 && r.body.applied === false && r.body.unwanted === 1, 'not a dry count')
    assert(!t.calls.moves.length && !t.calls.removed.length && !t.calls.updates.length && !t.calls.records.length && !t.calls.gate, 'a dry run changed something')
  }
})

Deno.test('paused = dry run: nothing moves, deletes or closes, and the run does not record over the gate', async () => {
  const w = cancelled()
  w.orphans = [orphan(PUB, pub(9), 9, 'public_orphan')]
  w.files!.push([PUB, pub(9)])
  const t = rig(w, { paused: true })
  const r = await t.go(SWEEP)
  assert(r.body.paused === true && r.body.applied === false && t.calls.gate === 1, 'not paused')
  assert(!t.calls.moves.length && !t.calls.removed.length && !t.calls.updates.length && !t.calls.records.length, 'a paused run changed something')
})

Deno.test('a pause switch that cannot be read stops the run before any change', async () => {
  eq([gateAnswer({ data: 'run', error: null }), gateAnswer({ data: 'paused', error: null }), gateAnswer({ data: null, error: { message: 'x' } }),
    gateAnswer({ data: null, error: null }), gateAnswer({ data: 'run', error: {} })], ['run', 'paused', 'unknown', 'unknown', 'unknown'], 'gate answers')
  for (const gate of [() => Promise.resolve('unknown' as const), () => Promise.reject(new Error('x'))]) {
    const t = rig({ events: [liveEvent(1, [url(1)], { status: 'cancelled' })], subs: [submission(1)], files: [[PUB, pub(1)]], unwanted: [{ name: pub(1), submission_id: SUB(1) }] })
    const r = await run(SERVICE, SERVICE.slice(7), SWEEP, { ...t.deps, gate })
    eq([r.status, r.body.applied, r.body.error], [500, false, 'gate_failed'], 'answer')
    assert(!t.calls.moves.length && !t.calls.removed.length && !t.calls.updates.length, 'something changed')
    eq(t.calls.records.length, 1, 'the failure is recorded')
  }
})

Deno.test('old posters of an edited live event move; the current one stays', async () => {
  const t = rig({
    events: [liveEvent(1, [url(1, '2.jpg')])], subs: [submission(1, { photos: [priv(1, '1.jpg'), priv(1, '2.jpg')] })],
    files: [[PUB, pub(1, '1.jpg')], [PUB, pub(1, '2.jpg')]],
    // the live file is listed too: the run re-reads the event and keeps it
    unwanted: [{ name: pub(1, '1.jpg'), submission_id: SUB(1) }, { name: pub(1, '2.jpg'), submission_id: SUB(1) }],
  })
  await t.go(APPLY)
  assert(t.has(PRIV, priv(1, '1.jpg')), 'the old poster stayed public')
  assert(t.has(PUB, pub(1, '2.jpg')), 'the LIVE poster was hidden')
})

Deno.test('an ended event is not live; a pending submission is skipped by the 5-minute run only', async () => {
  const ended = liveEvent(1, [url(1)], { start_date: '2027-01-08T18:00:00Z' })
  assert(!isLiveRow(ended, new Date(NOW)) && isLiveRow(liveEvent(1, []), new Date(NOW)), 'live rule')
  // the fake work list hands the pending file over on purpose: the run must skip it from the row's own state
  const world = (): World => ({ subs: [submission(1, { state: 'pending', event_id: null })], files: [[PUB, pub(1)]], unwanted: [{ name: pub(1), submission_id: SUB(1) }] })
  const five = rig(world())
  await five.go(APPLY)
  assert(five.has(PUB, pub(1)) && !five.calls.moves.length, '5-minute run moved a pending file')
  const daily = rig(world())
  await daily.go(SWEEP)
  assert(daily.has(PRIV, priv(1)) && !daily.has(PUB, pub(1)), 'the sweep left it public')
})

Deno.test('a file in both buckets: the public copy is parked, never deleted', async () => {
  const w = cancelled()
  w.files!.push([PRIV, priv(1), 'kept'])
  const t = rig(w)
  await t.go(APPLY)
  const parked = [...t.files.keys()].filter(k => k.startsWith(`${PRIV}|superseded/${SUB(1)}/`))
  assert(!t.has(PUB, pub(1)) && t.files.get(`${PRIV}|${priv(1)}`) === 'kept' && parked.length === 1 && !t.calls.removed.length, 'not parked')
})

Deno.test('a failed move keeps the queue row open, keeps the file and records failed', async () => {
  const t = rig(cancelled(), { failMove: src => src.startsWith(PUB) })
  const r = await t.go(APPLY)
  assert(t.has(PUB, pub(1)) && t.tables.event_photo_moves[0].done_at === null && !t.calls.removed.length, 'closed after a failed move')
  eq([r.body.moved, r.body.queue_done, r.body.move_failed], [0, 0, 1], 'counts')
  eq(t.calls.records, [['failed', 'move_failed']], 'record')
})

Deno.test('restore only for a queued row whose event is live and not over', async () => {
  const row = (live: boolean) => [{ queue_id: 8, event_id: EV(1), live }]
  const world = (ev: Row, restores: Row[]): World => ({
    events: [ev], subs: [submission(1)], restores,
    moves: [{ id: 8, event_id: EV(1), direction: 'to_public', done_at: null }], files: [[PRIV, priv(1)]],
  })
  const good = rig(world(liveEvent(1, [url(1)]), row(true)))
  const r = await good.go(APPLY)
  assert(good.has(PUB, pub(1)) && good.tables.event_photo_moves[0].done_at !== null, 'positive control: not restored')
  eq([r.body.restored, r.body.restore_missing], [1, 0], 'counts')

  const over = liveEvent(1, [url(1)], { start_date: '2027-01-08T18:00:00Z' })
  const notLive = rig(world(over, row(false)))
  await notLive.go(APPLY)
  assert(!notLive.has(PUB, pub(1)) && notLive.tables.event_photo_moves[0].done_at !== null, 'an over event was published or its row left open')

  for (const changed of [over, liveEvent(1, [url(1)], { hidden_at: 'x' }), liveEvent(1, [url(1)], { removed_by_admin: true }), liveEvent(1, [url(1)], { status: 'cancelled' })]) {
    const t = rig(world(changed, row(true)))   // the list said live, the fresh read says not
    await t.go(APPLY)
    assert(!t.has(PUB, pub(1)) && !t.calls.moves.length, 'published an event that is no longer live')
    assert(t.tables.event_photo_moves[0].done_at === null, 'closed on a stale list')
  }

  const gone = rig({ ...world(liveEvent(1, [url(1)]), row(true)), files: [] })
  const g = await gone.go(APPLY)
  eq([g.body.restore_missing, g.body.queue_done], [1, 1], 'missing in both buckets')
  eq(gone.calls.records, [['warning', 'restore_missing']], 'record')
})

Deno.test('a file whose submission exists is never deleted, even if the work list calls it an orphan', async () => {
  const t = rig({
    subs: [submission(1)], files: [[PUB, pub(1)], [PRIV, priv(1)], [PUB, pub(2)], [PRIV, priv(2)]],
    orphans: [orphan(PUB, pub(1), 1, 'public_orphan'), orphan(PRIV, priv(1), 1, 'private_orphan'),
              orphan(PUB, pub(2), 2, 'public_orphan'), orphan(PRIV, priv(2), 2, 'private_orphan')],
  })
  const r = await t.go(SWEEP)
  assert(t.has(PUB, pub(1)) && t.has(PRIV, priv(1)), 'DELETED a file of an existing submission')
  assert(!t.has(PUB, pub(2)) && !t.has(PRIV, priv(2)), 'positive control: the orphan stayed')
  eq([r.body.deleted, r.body.delete_kept], [2, 2], 'counts')
})

Deno.test('a file a live or restorable hidden event names is never deleted, even if the work list calls it an orphan', async () => {
  const names = [1, 2, 3, 4, 5, 6, 7, 8].map(s => pub(s))
  const hidden = { hidden_at: '2027-01-09T00:00:00Z' }, over = { start_date: '2027-01-01T18:00:00Z' }
  const t = rig({
    // 1 live (organiser row left with no submission), 2 live and not an organiser event with a query string, 3 ended, 4 hidden;
    // 5-8 are hidden and can never be shown again: removed, cancelled, ended, not an organiser event
    events: [liveEvent(1, [url(1)]), liveEvent(2, [`${url(2)}?v=1`], { source: 'admin' }), liveEvent(3, [url(3)], over),
             liveEvent(4, [url(4)], hidden), liveEvent(5, [url(5)], { ...hidden, removed_by_admin: true }),
             liveEvent(6, [url(6)], { ...hidden, status: 'cancelled' }), liveEvent(7, [url(7)], { ...hidden, ...over }),
             liveEvent(8, [url(8)], { ...hidden, source: 'admin' })],
    files: names.map(n => [PUB, n]), orphans: names.map((n, i) => orphan(PUB, n, i + 1, 'public_orphan')),
  })
  const r = await t.go(SWEEP)
  assert(t.has(PUB, pub(1)) && t.has(PUB, pub(2)), 'DELETED a file of a live event')
  assert(t.has(PUB, pub(4)), 'DELETED the poster of a hidden event that can be restored')
  eq(names.filter(n => !t.has(PUB, n)), [3, 5, 6, 7, 8].map(s => pub(s)), 'positive control: what goes')
  eq([r.body.deleted, r.body.delete_kept], [5, 3], 'counts')
})

Deno.test('a hidden event whose submission is gone: poster kept and hide row open until it is over', async () => {
  const world = (): World => ({
    events: [liveEvent(1, [url(1)], { hidden_at: '2027-01-09T00:00:00Z' })], files: [[PUB, pub(1)]],
    moves: [{ id: 7, event_id: EV(1), direction: 'to_private', done_at: null, queued_at: 'a' }],
    orphans: [orphan(PUB, pub(1), 1, 'public_orphan')],
  })
  const t = rig(world())
  const r = await t.go(SWEEP)
  assert(t.has(PUB, pub(1)) && !t.calls.moves.length, 'the restorable poster is gone')
  eq([r.body.queue_done, t.tables.event_photo_moves[0].done_at, r.body.error], [0, null, undefined], 'the row waits')
  // over: the sweep deletes (after the hides loop), so the next run finds nothing public and closes the row
  t.tables.events[0].start_date = '2027-01-08T18:00:00Z'
  await t.go(SWEEP)
  assert(!t.has(PUB, pub(1)), 'the poster of an over event stayed')
  eq(t.tables.event_photo_moves[0].done_at, null, 'closed before the file went')
  await t.go(APPLY)
  assert(t.tables.event_photo_moves[0].done_at !== null, 'the row stayed open')

  const w = world()
  w.events![0].hidden_at = null                                  // an admin restored it
  w.moves!.push({ id: 8, event_id: EV(1), direction: 'to_public', done_at: null, queued_at: 'b' })
  w.restores = [{ queue_id: 8, event_id: EV(1), live: true }]
  const restored = rig(w)
  const g = await restored.go(SWEEP)
  assert(restored.has(PUB, pub(1)) && !restored.calls.removed.length, 'the restored poster is gone')
  eq([g.body.queue_done, g.body.restore_missing, restored.tables.event_photo_moves.map(m => m.done_at !== null)], [2, 0, [true, true]], 'both rows close')
})

Deno.test('an ended event with its submission: the file is moved to private, never deleted', async () => {
  const t = rig({
    events: [liveEvent(1, [url(1)], { start_date: '2027-01-01T18:00:00Z' })], subs: [submission(1)], files: [[PUB, pub(1)]],
    unwanted: [{ name: pub(1), submission_id: SUB(1) }], orphans: [orphan(PUB, pub(1), 1, 'public_orphan')],
  })
  const r = await t.go(SWEEP)
  assert(t.has(PRIV, priv(1)) && !t.has(PUB, pub(1)), 'not moved')
  eq([t.calls.removed.length, r.body.moved, r.body.deleted], [0, 1, 0], 'counts')
})

Deno.test('the live events cannot be read: no public file is deleted', async () => {
  const t = rig({ files: [[PUB, pub(1)]], orphans: [orphan(PUB, pub(1), 1, 'public_orphan')] }, { brokenTable: 'events' })
  const r = await t.go(SWEEP)
  assert(t.has(PUB, pub(1)), 'DELETED without knowing what is live')
  eq([r.body.delete_failed, r.body.error], [1, 'remove_failed'], 'counts')
})

Deno.test('a row whose bucket, path and reason disagree deletes nothing', async () => {
  const bad = [orphan(PRIV, priv(2), 2, 'public_orphan'), orphan(PUB, pub(2), 3, 'public_orphan'),
               orphan(PRIV, priv(2), 2, 'superseded'), orphan(PRIV, priv(2), 2, 'anything')]
  const t = rig({ files: [[PUB, pub(2)], [PRIV, priv(2)]], orphans: bad })
  await t.go(SWEEP)
  assert(!t.calls.removed.length, 'removed on a row that does not add up')
})

Deno.test('a parked copy goes only when the kept file has the same eTag', async () => {
  const parked = (s: number) => `superseded/${SUB(s)}/1700000000000-1.jpg`
  const t = rig({
    subs: [submission(1), submission(2), submission(3)],
    files: [[PRIV, priv(1), 'same'], [PRIV, parked(1), 'same'], [PRIV, priv(2), 'kept'], [PRIV, parked(2), 'other'], [PRIV, parked(3), 'only']],
    orphans: [1, 2, 3].map(s => orphan(PRIV, parked(s), s, 'superseded')),
  })
  await t.go(SWEEP)
  eq(t.calls.removed, [`${PRIV}|${parked(1)}`], 'removed')
  assert(t.has(PRIV, priv(1)), 'the kept file went')
})

Deno.test('the brake: more than 30 public orphans deletes nothing at all', async () => {
  const world = (k: number): World => {
    const orphans = Array.from({ length: k }, (_, i) => orphan(PUB, pub(100 + i), 100 + i, 'public_orphan'))
    orphans.push(orphan(PRIV, priv(99), 99, 'private_orphan'))
    return { orphans, files: orphans.map(o => [o.bucket, o.name]) }
  }
  const t = rig(world(PUBLIC_DELETE_BRAKE + 1))
  const r = await t.go(SWEEP)
  assert(!t.calls.removed.length && r.body.brake === 1, 'the brake did not hold')
  eq(t.calls.records, [['warning', 'delete_brake']], 'record')
  const ok = rig(world(PUBLIC_DELETE_BRAKE))
  await ok.go(SWEEP)
  assert(ok.calls.removed.length === PUBLIC_DELETE_BRAKE + 1, 'positive control: at the limit it deletes')
})

Deno.test('the brake: more than 50 private orphans and parked copies deletes nothing at all', async () => {
  const world = (k: number): World => {
    const orphans = Array.from({ length: k - 1 }, (_, i) => orphan(PRIV, priv(100 + i), 100 + i, 'private_orphan'))
    orphans.push(orphan(PRIV, `superseded/${SUB(98)}/1-a.jpg`, 98, 'superseded'), orphan(PUB, pub(99), 99, 'public_orphan'))
    return { orphans, files: orphans.map(o => [o.bucket, o.name]) }
  }
  const t = rig(world(PRIVATE_DELETE_BRAKE + 1))
  const r = await t.go(SWEEP)
  assert(!t.calls.removed.length && r.body.brake === 1, 'the brake did not hold')
  eq(t.calls.records, [['warning', 'delete_brake']], 'record')
  const ok = rig(world(PRIVATE_DELETE_BRAKE))
  eq((await ok.go(SWEEP)).body.brake, 0, 'positive control: at the limit there is no brake')
  assert(ok.calls.removed.length >= PRIVATE_DELETE_BRAKE, 'positive control: at the limit it deletes')
})

Deno.test('at most 100 deletes and 200 public files a run; the 5-minute run never deletes', async () => {
  const many = [
    ...Array.from({ length: PUBLIC_DELETE_BRAKE }, (_, i) => orphan(PUB, pub(100 + i), 100 + i, 'public_orphan')),
    ...Array.from({ length: PRIVATE_DELETE_BRAKE }, (_, i) => orphan(PRIV, priv(200 + i), 200 + i, 'private_orphan')),
  ]
  const t = rig({ orphans: many, files: many.map(o => [o.bucket, o.name]) })
  await t.go(SWEEP)
  eq(t.calls.removed.length, PUBLIC_DELETE_BRAKE + PRIVATE_DELETE_BRAKE, 'both at their limit')
  assert(t.calls.removed.length <= DELETE_CAP, 'delete cap')
  const five = rig({ orphans: many, files: many.map(o => [o.bucket, o.name]) })
  await five.go(APPLY)
  eq(five.calls.removed.length, 0, '5-minute run deleted')
  const names = Array.from({ length: FILE_CAP + 20 }, (_, i) => ({ name: pub(1, `${i}.jpg`), submission_id: SUB(1) }))
  const big = rig({ subs: [submission(1, { event_id: null, photos: [] })], files: names.map(f => [PUB, f.name]), unwanted: names })
  await big.go(APPLY)
  eq(big.calls.moves.length, FILE_CAP, 'file cap')
})

Deno.test('no new move is started after the time budget', async () => {
  const unwanted = [1, 2, 3, 4].map(i => ({ name: pub(1, `${i}.jpg`), submission_id: SUB(1) })).concat([{ name: pub(2), submission_id: SUB(2) }])
  const t = rig({ subs: [submission(1, { event_id: null, photos: [] }), submission(2, { event_id: null, photos: [] })],
    files: unwanted.map(f => [PUB, f.name]), unwanted }, { msPerMove: MOVE_BUDGET_MS / 2 })
  const r = await t.go(APPLY)
  eq([t.calls.moves.length, r.body.moved, r.body.deferred, r.body.move_failed], [2, 2, 3, 0], 'budget')
  eq(t.calls.records, [['ok', null]], 'record')
})

Deno.test('a work query that fails answers 500, records failed and changes nothing', async () => {
  const t = rig(cancelled(), { brokenRpc: 'event_photo_unwanted' })
  const r = await t.go(APPLY)
  assert(r.status === 500 && !t.calls.moves.length, 'went on')
  eq(t.calls.records, [['failed', 'work_failed']], 'record')
})

Deno.test('logs and answers carry no id and no path', async () => {
  const all: string[] = []
  for (const o of [{}, { failMove: () => true }, { brokenRpc: 'event_photo_orphans' }, { brokenRpc: 'event_photo_restore_due' }]) {
    const w = cancelled()
    w.orphans = [orphan(PUB, pub(9), 9, 'public_orphan'), orphan(PRIV, priv(8), 9, 'superseded')]
    w.files!.push([PUB, pub(9)])
    const t = rig(w, o)
    const r = await t.go(SWEEP)
    all.push(JSON.stringify(r.body), JSON.stringify(t.calls.logs), JSON.stringify(t.calls.records))
  }
  const text = all.join('\n')
  assert(text.includes('move_failed') && text.includes('orphan_row_refused'), 'positive control: the failing runs did log')
  assert(!/[0-9a-f]{8}-[0-9a-f]{4}-|organiser\/|superseded\/|\.jpg|supabase\.co/i.test(text), 'an id or a path leaked')
})
