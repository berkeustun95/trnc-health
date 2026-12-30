// One organiser photo clean-up run, free of remote imports so it is testable offline (index.ts wires Supabase in).
//
// THE RULE: a file under organiser/… in the public bucket stays only while it is a picture of an organiser event that is live now
// (approved, not hidden, not removed, not over). Everything else goes back to the private bucket while its submission exists: such a file
// is only ever MOVED. The daily sweep also deletes files whose submission is gone, and parked duplicates that
// equal the kept file. A public one is deleted only if no event that is approved, not removed and not over names it while being shown
// (any source) or being a hidden organiser event: an admin can restore that one, and a deleted poster cannot come back.
//
// The moves are the admin screens' own code (_shared/organiserReviewPhotos.js, a checked copy of utils/): this file only narrows
// which files that code may see and when it may still start a move. Logs and responses carry fixed codes and counts, never an id
// or a path.
import { serviceCaller } from '../_shared/caller-auth.mjs'
import {
  PRIVATE_BUCKET, PUBLIC_BUCKET, SUB_COLS, fileName, hideSubmission, listNames, normEtag, organiserImages, privateOf, publishLive, readRow,
} from '../_shared/organiserReviewPhotos.js'
import { isEventOver } from '../_shared/eventVisibility.js'

export const QUEUE_CAP = 20
export const FILE_CAP = 200
export const DELETE_CAP = 100
export const PUBLIC_DELETE_BRAKE = 30
export const PRIVATE_DELETE_BRAKE = 50   // private orphans and parked duplicates together
export const ORPHAN_SCAN = 500
export const MOVE_BUDGET_MS = 60_000

const EVENT_COLS = 'id, source, status, hidden_at, removed_by_admin, start_date, end_date, images'
const REASONS: Record<string, string> = { public_orphan: PUBLIC_BUCKET, private_orphan: PRIVATE_BUCKET, superseded: PRIVATE_BUCKET }

export interface Deps {
  // deno-lint-ignore no-explicit-any
  client: any
  gate(): Promise<'run' | 'paused' | 'unknown'>
  now(): number
  log(code: string): void
  record?(outcome: 'ok' | 'failed' | 'warning', errorClass: string | null): Promise<unknown>
}

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>
type Counts = Record<string, number>

// This job deletes files, so its pause switch fails closed (the shared dataJobGate answers 'run' when it cannot ask).
export const gateAnswer = (r: { data: unknown; error: unknown }) =>
  !r.error && (r.data === 'run' || r.data === 'paused') ? r.data : 'unknown'

const isShowing = (ev: Row, now: Date) => ev.status === 'approved' && !ev.hidden_at && ev.removed_by_admin !== true && !isEventOver(ev, now)
export const isLiveRow = (ev: Row | null | undefined, now: Date) => !!ev && ev.source === 'organizer' && isShowing(ev, now)
// What keeps a public file from being DELETED (event_photo_orphans has the same rule); it says nothing about what may be public.
const keepsPoster = (ev: Row, now: Date) => ev.status === 'approved' && ev.removed_by_admin !== true && !isEventOver(ev, now)
  && (!ev.hidden_at || ev.source === 'organizer')

const must = async (query: PromiseLike<{ data: unknown; error: unknown }>) => {
  const { data, error } = await query
  if (error) throw new Error('query')
  return (data ?? []) as Row[]
}

// The same client, with three changes: no move touching the public bucket is started after the budget (a private -> private move
// stays allowed: it is how a parked file is put back), a public folder listing can be narrowed to some names, and the admin-only
// flag RPC (refused to the service role) is answered from the events table.
function moverClient(d: Deps, late: () => boolean, only?: { dir: string; names: Set<string> }) {
  const c = d.client
  return {
    from: (t: string) => c.from(t),
    rpc: async (name: string, args: Row) => {
      if (name !== 'admin_event_flags') return c.rpc(name, args)
      // unpaged-ok: the shared copy asks for at most 100 ids
      const { data, error } = await c.from('events').select('id, hidden_at, removed_by_admin').in('id', args.p_ids)
      if (error) return { data: null, error }
      return { data: (data ?? []).map((e: Row) => ({ event_id: e.id, hidden_at: e.hidden_at, removed_by_admin: e.removed_by_admin })), error: null }
    },
    storage: {
      from: (bucket: string) => {
        const st = c.storage.from(bucket)
        return {
          list: async (dir: string, opts: Row) => {
            const r = await st.list(dir, opts)
            if (!only || bucket !== PUBLIC_BUCKET || dir !== only.dir || r.error) return r
            return { ...r, data: (r.data ?? []).filter((o: Row) => only.names.has(o.name)) }
          },
          move: (from: string, to: string, opts: { destinationBucket: string }) => {
            const touchesPublic = bucket === PUBLIC_BUCKET || opts.destinationBucket === PUBLIC_BUCKET
            if (touchesPublic && late()) return Promise.resolve({ data: null, error: { message: 'out of time' } })
            return st.move(from, to, opts)
          },
        }
      },
    },
  }
}

export async function run(authorization: string | null, serviceKey: string, input: unknown, d: Deps): Promise<{ status: number; body: Row }> {
  if (!await serviceCaller(authorization, serviceKey)) return { status: 403, body: { error: 'forbidden' } }
  const body = (input ?? {}) as Row
  const sweep = body.sweep === true
  // Dry unless asked. Paused in Data jobs = a dry run too; the gate itself records that skip.
  let apply = body.apply === true
  let paused = false
  if (apply) {
    const gate = await d.gate().catch(() => 'unknown' as const)
    if (gate === 'paused') { apply = false; paused = true }
    else if (gate !== 'run') {
      d.log('gate_failed')
      try { await d.record?.('failed', 'gate_failed') } catch { d.log('record_failed') }
      return { status: 500, body: { applied: false, paused: false, sweep, error: 'gate_failed' } }
    }
  }

  const started = d.now()
  const late = () => d.now() - started >= MOVE_BUDGET_MS
  const n: Counts = {
    queue_open: 0, queue_done: 0, restored: 0, restore_missing: 0,
    unwanted: 0, moved: 0, move_failed: 0, deferred: 0,
    orphans_found: 0, orphans_public: 0, deleted: 0, delete_failed: 0, delete_kept: 0, brake: 0,
  }
  let failure: string | null = null
  const fail = (code: string) => { failure ??= code; d.log(code) }

  const finish = async (status = 200) => {
    const warning = n.brake ? 'delete_brake' : n.restore_missing ? 'restore_missing' : null
    if (apply && d.record) {
      try { await d.record(failure ? 'failed' : warning ? 'warning' : 'ok', failure ?? warning) } catch { d.log('record_failed') }
    }
    return { status, body: { applied: apply, paused, sweep, ...n, ...(failure ? { error: failure } : {}) } }
  }

  // ── the work lists ──
  let restores: Row[], hides: Row[], unwanted: Row[], orphans: Row[] = []
  try {
    restores = await must(d.client.rpc('event_photo_restore_due', { p_limit: QUEUE_CAP }))
    hides = QUEUE_CAP > restores.length
      ? await must(d.client.from('event_photo_moves').select('id, event_id').eq('direction', 'to_private').is('done_at', null)
          .order('queued_at', { ascending: true }).limit(QUEUE_CAP - restores.length))
      : []
  } catch { fail('queue_failed'); return finish(500) }
  n.queue_open = restores.length + hides.length

  const close = async (id: number) => {
    const { error } = await d.client.from('event_photo_moves').update({ done_at: new Date(d.now()).toISOString() }).eq('id', id).is('done_at', null)
    if (error) fail('queue_close_failed'); else n.queue_done++
  }

  // ── restores: only a queued row, only for an event that is live right now ──
  if (apply) {
    for (const q of restores) {
      try {
        if (q.live !== true) { await close(q.queue_id); continue }
        if (late()) { n.deferred++; continue }
        const ev = await readRow(d.client, 'events', q.event_id, EVENT_COLS)
        if (ev === undefined || !isLiveRow(ev, new Date(d.now()))) continue   // changed since the list: the next run decides
        const r = await publishLive(moverClient(d, late), q.event_id)
        if (!r.ok) { if (late()) n.deferred++; else fail('restore_failed'); continue }
        n.restored += r.moved ?? 0
        for (const i of organiserImages(ev.images)) {
          if (!(await listNames(d.client, PUBLIC_BUCKET, `organiser/${i.sub}`)).has(i.file)) n.restore_missing++
        }
        await close(q.queue_id)
      } catch { fail('restore_failed') }
    }
  }

  // ── the rule: public files that must not be public ──
  try {
    unwanted = await must(d.client.rpc('event_photo_unwanted', { p_include_pending: sweep, p_limit: FILE_CAP }))
  } catch { fail('work_failed'); return finish(500) }
  n.unwanted = unwanted.length

  if (apply) {
    const bySub = new Map<string, Set<string>>()
    for (const f of unwanted.slice(0, FILE_CAP)) {
      if (!bySub.has(f.submission_id)) bySub.set(f.submission_id, new Set())
      bySub.get(f.submission_id)!.add(fileName(f.name))
    }
    for (const [subId, listed] of bySub) {
      if (late()) { n.deferred += listed.size; continue }
      try {
        const sub = await readRow(d.client, 'event_submissions', subId, SUB_COLS)
        if (sub === undefined) { fail('read_failed'); continue }
        if (!sub) continue                                 // no submission: the sweep's business
        if (!sweep && sub.state === 'pending') continue    // an approval may be publishing it now
        const names = new Set(listed)
        if (sub.event_id) {
          const ev = await readRow(d.client, 'events', sub.event_id, EVENT_COLS)
          if (ev === undefined) { fail('read_failed'); continue }
          if (isLiveRow(ev, new Date(d.now()))) for (const i of organiserImages(ev!.images)) if (i.sub === subId) names.delete(i.file)
        }
        if (!names.size) continue
        const r = await hideSubmission(moverClient(d, late, { dir: `organiser/${subId}`, names }), sub)
        if (r.unknown) { n.move_failed += names.size; fail('move_unknown'); continue }
        n.moved += names.size - r.left.length
        if (r.left.length && late()) n.deferred += r.left.length
        else if (!r.ok) { n.move_failed += r.left.length || 1; fail('move_failed') }
      } catch { n.move_failed += listed.size; fail('move_failed') }
    }

    // ── a hide is done only when a listing shows nothing of the event in public (or the event is live again) ──
    // A hidden event whose submission is gone keeps its row open until it is over, restored or removed: accepted, since moves are
    // driven by event_photo_unwanted, not by this queue, and restores are read first, so these rows cannot starve them.
    for (const q of hides) {
      try {
        const ev = await readRow(d.client, 'events', q.event_id, EVENT_COLS)
        if (ev === undefined) { fail('read_failed'); continue }
        if (!isLiveRow(ev, new Date(d.now()))) {
          const folders = new Set((await must(d.client.from('event_submissions').select('id').eq('event_id', q.event_id).limit(1000))).map(s => s.id))
          for (const i of organiserImages(ev?.images)) folders.add(i.sub)
          let left = 0
          for (const id of folders) left += (await listNames(d.client, PUBLIC_BUCKET, `organiser/${id}`)).size
          if (left) continue
        }
        await close(q.id)
      } catch { fail('queue_check_failed') }
    }
  }

  // ── the daily sweep: deletes ──
  if (!sweep) return finish()
  try {
    orphans = await must(d.client.rpc('event_photo_orphans', { p_limit: ORPHAN_SCAN }))
  } catch { fail('orphans_failed'); return finish(500) }
  n.orphans_found = orphans.length
  n.orphans_public = orphans.filter(o => o.bucket === PUBLIC_BUCKET).length
  if (n.orphans_public > PUBLIC_DELETE_BRAKE || n.orphans_found - n.orphans_public > PRIVATE_DELETE_BRAKE) { n.brake = 1; d.log('delete_brake'); return finish() }
  if (!apply) return finish()

  const groups = new Map<string, { reason: string; sub: string; names: string[] }>()
  for (const o of orphans.slice(0, DELETE_CAP)) {
    // never trust a row that does not add up: the reason fixes the bucket, and the path names the submission
    const parked = String(o.name).startsWith('superseded/')   // a parked copy of a gone submission is a private orphan too
    if (REASONS[o.reason] !== o.bucket || !o.submission_id || !String(o.name).includes(`/${o.submission_id}/`)
        || (o.reason === 'superseded' && !parked) || (o.reason === 'public_orphan' && parked)) { fail('orphan_row_refused'); continue }
    const key = `${o.reason}:${o.submission_id}`
    if (!groups.has(key)) groups.set(key, { reason: o.reason, sub: o.submission_id, names: [] })
    groups.get(key)!.names.push(o.name)
  }
  for (const g of groups.values()) {
    if (late()) { n.deferred += g.names.length; continue }
    try {
      let names = g.names
      if (g.reason === 'superseded') names = await equalToKept(d, g.sub, g.names)
      // read again, right before the remove: a file whose submission exists is never an orphan
      else {
        // a public file also needs: no live or restorable event names it (the list is not trusted for this either)
        if (g.reason === 'public_orphan') {
          const kept = await keptImagePaths(d)
          names = names.filter(name => !kept.some(path => path.endsWith(`/${PUBLIC_BUCKET}/${name}`)))
        }
        if ((await must(d.client.from('event_submissions').select('id').eq('id', g.sub).limit(1))).length) names = []
      }
      n.delete_kept += g.names.length - names.length
      if (!names.length) continue
      const { error } = await d.client.storage.from(REASONS[g.reason]).remove(names)
      if (error) { n.delete_failed += names.length; fail('remove_failed') } else n.deleted += names.length
    } catch { n.delete_failed += g.names.length; fail('remove_failed') }
  }
  return finish()
}

// Every picture URL of every event that keeps its poster, without query or fragment. Read by id pages until an empty one, so a
// server row cap cannot hide an event.
async function keptImagePaths(d: Deps): Promise<string[]> {
  const out: string[] = []
  const now = new Date(d.now())
  for (let after = '00000000-0000-0000-0000-000000000000';;) {
    const page = await must(d.client.from('events').select(EVENT_COLS).eq('status', 'approved')
      .gt('id', after).order('id', { ascending: true }).limit(1000))
    if (!page.length) return out
    after = page[page.length - 1].id
    for (const ev of page) if (keepsPoster(ev, now)) for (const url of ev.images ?? []) out.push(String(url).split('?')[0].split('#')[0])
  }
}

// The parked copies that are byte-equal (same eTag, listed now) to the file kept at the submission's normal private path.
async function equalToKept(d: Deps, subId: string, parked: string[]): Promise<string[]> {
  const sub = await readRow(d.client, 'event_submissions', subId, SUB_COLS)
  if (!sub) return []
  const etagsIn = async (dir: string) => {
    const rows = await must(d.client.storage.from(PRIVATE_BUCKET).list(dir, { limit: 1000 }))
    return new Map<string, string>(rows.filter(o => o.id !== null).map(o => [o.name, normEtag(o.metadata?.eTag)]))
  }
  const copies = await etagsIn(`superseded/${subId}`)
  const out: string[] = []
  for (const name of parked) {
    const file = fileName(name)
    const kept = privateOf(sub, file.replace(/^\d+(-\d+)?-/, ''))
    if (!kept) continue
    const dir = await etagsIn(kept.slice(0, kept.lastIndexOf('/')))
    const tag = dir.get(fileName(kept))
    if (tag && tag === copies.get(file)) out.push(name)
  }
  return out
}
