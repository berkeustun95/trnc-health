// Events organiser slice 4 (admin review): every decision of the admin screens A1-A6, as plain async functions that take the supabase client as the first
// argument (a fake client drives them in tests). Server contract: supabase/migrations/20261290 + 20261312. English admin lines only; a raw DB message is never shown.
// Photos (C2): approving needs the files ALREADY public; they are moved only after the lock is read as open and every photo was checked against what was shown.
import { notifyUser } from './adminNotify'
import {
  PRIVATE_BUCKET, PUBLIC_BUCKET, COULDNT_CHECK, fileName, publicPathOf, isKeptPhoto, privatePhotos,
  moveAll, moveBack, makeRetry, livePhotoPlan, normEtag,
} from './organiserReviewPhotos'

export const LOCKED_TEXT = 'Approvals are locked for now. Nothing was moved.'
export const STUCK_TEXT = 'Photos may still be public. Tap to retry.'
const GENERIC = 'Something went wrong. Try again.'
const NO_CONNECTION = 'No connection. Try again.'

const ERROR_LINES = {
  APPROVALS_LOCKED: LOCKED_TEXT,
  CHANGED_SINCE_REVIEW: 'It changed while you looked. Look again.',
  PHOTO_CHANGED: 'A photo changed after it was sent. Look again.',
  PUBLISH_PHOTOS_FIRST: 'The photos are not in place yet. Look again.',
  NOT_PENDING: 'This one is no longer waiting for review.',
  NOT_EDITABLE: 'This one can no longer be changed.',
  NOT_FOUND: 'This event was not found. It may be gone already.',
  BAD_ITEMS: 'Some answers are missing or too long. Check them and try again.',
  REASON_REQUIRED: 'Write a reason of 3 to 300 characters.',
  ADMIN_ONLY: 'Admin access is required.',
}

// An RPC error -> one English line. Order matters: the typed codes first.
export function adminErrorText(error) {
  const m = String(error?.message ?? error ?? '')
  for (const code of Object.keys(ERROR_LINES)) if (m.includes(code)) return ERROR_LINES[code]
  if (/network|fetch|timeout|timed out|offline|connection/i.test(m)) return NO_CONNECTION
  return GENERIC
}

const fail = (error, extra = {}) => ({ status: 'error', message: adminErrorText(error), ...extra })

// ─── pushes (after a committed decision; a failure never undoes it) ──────────────────────────────────────
export function pushKeys(kind, { itemKind, n } = {}) {
  switch (kind) {
    case 'approved': return itemKind === 'edit' ? ['evOrgPushEditApprovedTitle', 'evOrgPushEditApprovedBody'] : ['evOrgPushApprovedTitle', 'evOrgPushApprovedBody']
    case 'fix': return ['evOrgPushFixTitle', Number(n) === 1 ? 'evOrgPushFixBodyOne' : 'evOrgPushFixBodyMany']
    case 'removed': return ['evOrgPushRemovedTitle', 'evOrgPushRemovedBody']
    case 'deleted': return ['evOrgPushDeletedTitle', 'evOrgPushDeletedBody']
    case 'restored': return ['evOrgPushRestoredTitle', 'evOrgPushRestoredBody']
    default: return null
  }
}

export async function sendDecisionPush(notify, result, opts = {}) {
  try {
    const keys = pushKeys(opts.kind ?? result?.kind, { itemKind: opts.itemKind, n: result?.n })
    if (!keys || !result?.author_id) return false
    const params = (opts.kind ?? result.kind) === 'deleted' ? {} : { event: result.title ?? opts.title ?? '', n: result.n }
    await (notify ?? notifyUser)(result.author_id, keys[0], keys[1], params)
    return true
  } catch { return false }
}

// ─── approve ─────────────────────────────────────────────────────────────────────────────────────────────
// reviewed = { id, version, kind, photos }: exactly what the admin looked at. photos = loadReviewPhotos() result (never re-fetched here).
async function readState(client, table, id, col) {
  for (let i = 0; i < 2; i++) {
    try {
      const { data, error } = await client.from(table).select(col).eq('id', id).maybeSingle()
      if (!error) return data ?? null
    } catch { /* second try */ }
  }
  return undefined
}

export async function approveSubmission(client, reviewed, opts = {}) {
  // C2(a): the lock is read FIRST. Nothing is moved and no approve is sent unless approvals are open.
  let open = false
  try {
    const { data, error } = await client.rpc('admin_event_settings')
    if (error) return fail(error)
    open = data?.settings?.approvals_open === true
  } catch (e) { return fail(e) }
  if (!open) return { status: 'locked', message: LOCKED_TEXT }

  // C2(b): every private photo must have been checked against the recorded tag while it was shown.
  const shown = Array.isArray(reviewed?.photos) ? reviewed.photos : []
  const priv = shown.filter(p => p.status !== 'kept')
  if (priv.some(p => p.status !== 'ok' || !normEtag(p.etag))) return { status: 'unchecked', message: COULDNT_CHECK }

  const sub = reviewed.id
  const pairs = priv.map(p => ({ from: p.path, to: publicPathOf(sub, p.path) }))
  const moved = await moveAll(client, PRIVATE_BUCKET, PUBLIC_BUCKET, pairs)
  if (!moved.ok) {
    return moved.stuck
      ? { status: 'stuck', message: STUCK_TEXT, retry: makeRetry(client, PRIVATE_BUCKET, PUBLIC_BUCKET, moved.moved) }
      : { status: 'error', message: GENERIC }
  }

  let res
  try { res = await client.rpc('approve_event_submission', { p_id: sub, p_version: reviewed.version }) } catch (e) { res = { error: e } }
  if (!res.error) {
    const pushed = await sendDecisionPush(opts.notify, res.data, { kind: 'approved', itemKind: reviewed.kind, title: reviewed.title })
    return { status: 'done', message: 'Approved. It’s live now.', pushed }
  }
  // C2(c): any error. Read the state first: 'approved' = the commit happened and only the answer was lost -> success, files stay.
  const row = await readState(client, 'event_submissions', sub, 'state')
  if (row === undefined) return { status: 'unsure', message: 'We couldn’t confirm the result. Check the list before you try again.' }
  if (row?.state === 'approved') return { status: 'done', message: 'Approved. It’s live now.', pushed: false }
  const stuck = await moveBack(client, PRIVATE_BUCKET, PUBLIC_BUCKET, moved.moved)
  if (stuck.length) return { status: 'stuck', message: STUCK_TEXT, retry: makeRetry(client, PRIVATE_BUCKET, PUBLIC_BUCKET, stuck) }
  return fail(res.error)
}

// ─── ask for a fix ───────────────────────────────────────────────────────────────────────────────────────
export async function requestFix(client, reviewed, items, opts = {}) {
  let res
  try { res = await client.rpc('request_event_fix', { p_id: reviewed.id, p_items: items, p_version: reviewed.version }) } catch (e) { res = { error: e } }
  if (res.error) return fail(res.error)
  const out = { ...(res.data ?? {}), n: res.data?.n ?? items.length }
  const pushed = await sendDecisionPush(opts.notify, out, { kind: 'fix', title: reviewed.title })
  return { status: 'done', message: 'Sent to the organiser.', pushed }
}

// ─── remove ──────────────────────────────────────────────────────────────────────────────────────────────
// target: { live: true, id (event id), title } for a live / hidden event, or { live: false, id (submission id), version, title } for a pending submission.
// form: { reason, note, note_tr, note_en }.
export function removeArgs(target, form) {
  const other = form.reason === 'other'
  return {
    p_id: target.id, p_reason: form.reason,
    p_note: other ? null : (form.note ?? '').trim(),
    p_version: target.live ? null : target.version,
    p_note_tr: other ? (form.note_tr ?? '').trim() : null,
    p_note_en: other ? (form.note_en ?? '').trim() : null,
  }
}

export async function removeEvent(client, target, form, opts = {}) {
  let moved = { moved: [] }
  if (target.live) {
    // the public photos go back to private BEFORE the removal; refused -> they go back to public
    let plan
    try { plan = await livePhotoPlan(client, target.id) } catch { return { status: 'error', message: GENERIC } }
    if (plan.some(p => !p.private)) return { status: 'error', message: 'A photo of this event can’t be made private from here. Nothing was changed. Use Delete now if it must go.' }
    moved = await moveAll(client, PUBLIC_BUCKET, PRIVATE_BUCKET, plan.map(p => ({ from: p.publicPath, to: p.private })))
    if (!moved.ok) {
      return moved.stuck
        ? { status: 'stuck', message: STUCK_TEXT, retry: makeRetry(client, PUBLIC_BUCKET, PRIVATE_BUCKET, moved.moved) }
        : { status: 'error', message: GENERIC }
    }
  }
  let res
  try { res = await client.rpc('remove_event', removeArgs(target, form)) } catch (e) { res = { error: e } }
  if (!res.error) {
    const pushed = await sendDecisionPush(opts.notify, res.data, { kind: 'removed', title: target.title })
    return { status: 'done', message: 'Removed.', pushed }
  }
  if (target.live) {
    const row = await readState(client, 'events', target.id, 'removed_by_admin')
    if (row === undefined) return { status: 'unsure', message: 'We couldn’t confirm the result. Check the list before you try again.' }
    if (row?.removed_by_admin === true) return { status: 'done', message: 'Removed.', pushed: false }
    const stuck = await moveBack(client, PUBLIC_BUCKET, PRIVATE_BUCKET, moved.moved)
    if (stuck.length) return { status: 'stuck', message: STUCK_TEXT, retry: makeRetry(client, PUBLIC_BUCKET, PRIVATE_BUCKET, stuck) }
  }
  return fail(res.error)
}

// ─── restore (A5) ────────────────────────────────────────────────────────────────────────────────────────
async function inPrivate(client, privatePath) {
  const dir = privatePath.slice(0, privatePath.lastIndexOf('/'))
  const { data, error } = await client.storage.from(PRIVATE_BUCKET).list(dir, { search: fileName(privatePath) })
  if (error) throw new Error('list')
  return (data ?? []).some(o => o.name === fileName(privatePath))
}

export async function restoreEvent(client, eventId, opts = {}) {
  let pairs = []
  try {
    const plan = await livePhotoPlan(client, eventId)
    for (const p of plan) if (p.private && await inPrivate(client, p.private)) pairs.push({ from: p.private, to: p.publicPath })
  } catch { return { status: 'error', message: GENERIC } }
  const moved = await moveAll(client, PRIVATE_BUCKET, PUBLIC_BUCKET, pairs)
  if (!moved.ok) {
    return moved.stuck
      ? { status: 'stuck', message: STUCK_TEXT, retry: makeRetry(client, PRIVATE_BUCKET, PUBLIC_BUCKET, moved.moved) }
      : { status: 'error', message: GENERIC }
  }
  let res
  try { res = await client.rpc('restore_hidden_event', { p_event_id: eventId }) } catch (e) { res = { error: e } }
  if (res.error) {
    const stuck = await moveBack(client, PRIVATE_BUCKET, PUBLIC_BUCKET, moved.moved)
    if (stuck.length) return { status: 'stuck', message: STUCK_TEXT, retry: makeRetry(client, PRIVATE_BUCKET, PUBLIC_BUCKET, stuck) }
    return fail(res.error)
  }
  const pushed = await sendDecisionPush(opts.notify, res.data, { kind: 'restored' })
  return { status: 'done', message: 'Restored. It’s live again.', pushed }
}

// ─── delete now (A6) ─────────────────────────────────────────────────────────────────────────────────────
export async function deleteEventNow(client, target, reason, opts = {}) {
  const text = String(reason ?? '').trim()
  if (text.length < 3 || text.length > 300) return { status: 'error', message: ERROR_LINES.REASON_REQUIRED }
  let publicPaths = []
  let privatePaths = []
  try {
    publicPaths = (await livePhotoPlan(client, target.id)).map(p => p.publicPath)
    const { data: subs, error } = await client.from('event_submissions').select('id, photos').eq('event_id', target.id)
    if (error) throw error
    privatePaths = (subs ?? []).flatMap(r => (r.photos ?? []).filter(p => !isKeptPhoto(p)))
  } catch { return { status: 'error', message: GENERIC } }
  // the public files first: if they cannot go, nothing is deleted (a public file with no row would be worse)
  if (publicPaths.length) {
    const { error } = await client.storage.from(PUBLIC_BUCKET).remove(publicPaths)
    if (error) return { status: 'error', message: 'The public photos could not be erased. Nothing was deleted.' }
  }
  let res
  try { res = await client.rpc('admin_delete_event', { p_event_id: target.id, p_reason: text }) } catch (e) { res = { error: e } }
  if (res.error) return fail(res.error, { message: `${adminErrorText(res.error)} The public photos were already erased.` })
  const pushed = await sendDecisionPush(opts.notify, res.data, { kind: 'deleted' })
  if (privatePaths.length) {
    const { error } = await client.storage.from(PRIVATE_BUCKET).remove(privatePaths)
    if (error) return { status: 'done', message: 'Deleted. Some private photos could not be erased.', pushed, leftovers: true }
  }
  return { status: 'done', message: 'Deleted.', pushed }
}

// the number the Remove / Delete sheets show: people going, the organiser not counted
export async function goingCount(client, eventId) {
  try {
    const { data, error } = await client.rpc('admin_event_delete_count', { p_event_id: eventId })
    return error || typeof data !== 'number' ? null : data
  } catch { return null }
}

// ─── 2A: which buttons an Events-tab row shows ───────────────────────────────────────────────────────────
// An organiser event (source 'organizer') is changed ONLY through the review RPCs: no direct status write, no direct delete.
export function eventRowActions(item, { hideable = false, showable = false, hidden = false } = {}) {
  if (item?.source === 'organizer') {
    return { organiser: true, hide: false, show: false, approve: false, reject: false, directDelete: false,
             remove: item.status === 'approved', deleteNow: true }
  }
  return { organiser: false, hide: hideable, show: showable, approve: item?.status !== 'approved' && !hidden, reject: item?.status !== 'rejected',
           directDelete: true, remove: false, deleteNow: false }
}
