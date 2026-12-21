// Events organiser slice 4 (admin review): every decision of the admin screens A1-A6, as plain async functions that take the supabase client as the first
// argument (a fake client drives them in tests). Server contract: supabase/migrations/20261290 + 20261312. English admin lines only; a raw DB message is never shown.
// Photos (C2): approving needs the files ALREADY public; they are moved only after the lock is read as open and every photo was checked against what was shown.
import { notifyUser } from './adminNotify'
import {
  PRIVATE_BUCKET, PUBLIC_BUCKET, COULDNT_CHECK, fileName, publicPathOf, isKeptPhoto, SUB_COLS, readRow, readFlags, listNames, moveOne,
  hideSubmission, publishLive, recoverSubmission, eventSubmissions, normEtag,
} from './organiserReviewPhotos'

export const LOCKED_TEXT = 'Approvals are locked for now. Nothing was moved.'
export const STUCK_TEXT = 'Photos may still be public. Tap to retry.'
export const UNSURE_TEXT = 'We couldn’t confirm the result. Try again to check.'
export const LIVE_HIDDEN_TEXT = 'The event is still live but some photos are hidden. Try again.'
export const LIVE_PARTIAL_TEXT = 'The event is live, but some photos are not back yet. Try again.'
export const NOT_PENDING_TEXT = 'This one is no longer waiting for review.'
export const TOLD_TEXT = 'The organiser may not have been told.'
const GENERIC = 'Something went wrong. Try again.'
const NO_CONNECTION = 'No connection. Try again.'

const ERROR_LINES = {
  APPROVALS_LOCKED: LOCKED_TEXT,
  CHANGED_SINCE_REVIEW: 'It changed while you looked. Look again.',
  PHOTO_CHANGED: 'A photo changed after it was sent. Look again.',
  PUBLISH_PHOTOS_FIRST: 'The photos are not in place yet. Look again.',
  NOT_PENDING: NOT_PENDING_TEXT,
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
const err = message => ({ status: 'error', message })

// A result that needs another go: `resume` re-reads the state, finishes the job and answers in the same shape (idempotent). `retry` = resume as a boolean.
const retryOf = resume => async () => { const r = await resume(); return r.status !== 'stuck' && r.status !== 'unsure' }
const stuck = (message, resume) => ({ status: 'stuck', message, resume, retry: retryOf(resume) })
const unsure = resume => ({ status: 'unsure', message: UNSURE_TEXT, resume, retry: retryOf(resume) })
// done; when no push could be confirmed for OUR decision the line says so and stays on screen
const doneResult = (message, warn) => (warn ? { status: 'done', message: `${message} ${TOLD_TEXT}`, sticky: true, pushed: false } : { status: 'done', message, pushed: true })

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

// true = told (inbox row written or push accepted; a notify that answers nothing counts as told). Never throws.
async function sendTo(notify, userId, kind, { itemKind, n, title } = {}) {
  try {
    const keys = pushKeys(kind, { itemKind, n })
    if (!keys || !userId) return false
    const params = kind === 'deleted' ? {} : { event: title ?? '', n }
    return (await (notify ?? notifyUser)(userId, keys[0], keys[1], params)) !== false
  } catch { return false }
}

// The normal path: the server answered, so it names who to tell. No account to tell (author_id null) = no warning.
async function pushNormal(opts, ctx, data, kind, extra = {}) {
  if (!data?.author_id) return { warn: false }
  ctx.pushed = true
  const ok = await sendTo(opts.notify, data.author_id, kind, { itemKind: extra.itemKind, n: data.n ?? extra.n, title: data.title ?? extra.title })
  return { warn: !ok }
}

async function myUid(client) {
  try { return (await client.auth.getSession())?.data?.session?.user?.id ?? null } catch { return null }
}
// The newest review-log row of a decision: by submission or by event, or (a delete logs neither) by action alone. undefined = unreadable, null = none.
async function newestLog(client, { submissionId, eventId, actions }) {
  try {
    let q = client.from('event_review_log').select('id, event_id, submission_id, actor, action, detail').in('action', actions)
    if (submissionId) q = q.eq('submission_id', submissionId)
    else if (eventId) q = q.eq('event_id', eventId)
    const { data, error } = await q.order('id', { ascending: false }).limit(1).maybeSingle()
    return error ? undefined : (data ?? null)
  } catch { return undefined }
}
// who made the newest decision: 'mine' | 'other' | 'none' (no such row) | 'unknown' (a read failed)
async function prove(client, key) {
  const me = await myUid(client)
  const row = await newestLog(client, key)
  if (row === undefined) return { who: 'unknown' }
  if (!row || !key.actions.includes(row.action)) return { who: 'none' }
  if (!me) return { who: 'unknown', row }
  return { who: row.actor === me ? 'mine' : 'other', row }
}
// After a lost response: the push goes out ONLY when the log proves the commit is mine (another admin's app sent theirs). warn = the organiser may not know.
async function pushIfProven(proof, opts, ctx, kind, extra, recipient) {
  if (proof.who === 'other') return { warn: false }
  if (proof.who !== 'mine') return { warn: true }
  if (ctx.pushed) return { warn: false }
  const to = await recipient()
  if (to === undefined) return { warn: true }
  if (to === null) return { warn: false }
  ctx.pushed = true
  return { warn: !(await sendTo(opts.notify, to, kind, extra)) }
}
// notice_recipient, mirrored: a place-owned row tells the place's current member, any other row its author. null = nobody to tell, undefined = unreadable.
async function submissionRecipient(client, row) {
  if (!row?.owner_place_id) return row?.author_id ?? null
  try {
    const { data, error } = await client.from('place_members').select('user_id').eq('place_id', row.owner_place_id).limit(1)
    return error ? undefined : (data?.[0]?.user_id ?? null)
  } catch { return undefined }
}
async function eventOrganiser(client, eventId) {
  try {
    const { data, error } = await client.rpc('admin_event_organizers', { p_ids: [eventId] })
    if (error || !Array.isArray(data)) return undefined
    return data.find(r => r?.event_id === eventId)?.organizer_id ?? null
  } catch { return undefined }
}

// ─── approve ─────────────────────────────────────────────────────────────────────────────────────────────
// reviewed = { id, version, kind, photos }: exactly what the admin looked at. photos = loadReviewPhotos() result (never re-fetched here).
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

  // right before the move: an item another admin already refused or changed is never published, not even for a moment
  const sub = reviewed.id
  const row = await readRow(client, 'event_submissions', sub, SUB_COLS)
  if (row === undefined) return err(GENERIC)
  if (!row || row.state !== 'pending') return err(ERROR_LINES.NOT_PENDING)
  if (row.version !== reviewed.version) return err(ERROR_LINES.CHANGED_SINCE_REVIEW)
  const info = { ...row, id: sub, photos: [...(Array.isArray(row.photos) ? row.photos : []), ...priv.map(p => p.path)] }
  const ctx = { pushed: false }

  for (const p of priv) {
    const to = publicPathOf(sub, p.path)
    if (await moveOne(client, PRIVATE_BUCKET, PUBLIC_BUCKET, p.path, to)) continue
    // a move that errors is unknown: look where the file is
    let there = false
    try { there = (await listNames(client, PUBLIC_BUCKET, `organiser/${sub}`)).has(fileName(to)) } catch { there = false }
    if (there) continue
    return settleApprove(client, reviewed, info, opts, ctx, null)
  }

  let res
  try { res = await client.rpc('approve_event_submission', { p_id: sub, p_version: reviewed.version }) } catch (e) { res = { error: e } }
  if (!res.error) {
    const p = await pushNormal(opts, ctx, res.data, 'approved', { itemKind: reviewed.kind, title: reviewed.title })
    return doneResult('Approved. It’s live now.', p.warn)
  }
  return settleApprove(client, reviewed, info, opts, ctx, res.error)
}

// Server state decides, never memory: approved = the commit happened (files stay); anything else = the files go back to private (verified by listing);
// and if it became approved while we moved them, the live event's files are published again.
async function settleApprove(client, reviewed, info, opts, ctx, error) {
  const resume = () => settleApprove(client, reviewed, info, opts, ctx, error)
  const committed = async row => {
    const proof = await prove(client, { submissionId: reviewed.id, actions: ['approve'] })
    const p = await pushIfProven(proof, opts, ctx, 'approved', { itemKind: reviewed.kind, title: reviewed.title }, () => submissionRecipient(client, row))
    return doneResult('Approved. It’s live now.', p.warn)
  }
  const row = await readRow(client, 'event_submissions', reviewed.id, SUB_COLS)
  if (row === undefined) return unsure(resume)
  if (row?.state === 'approved') return committed(row)
  const h = await hideSubmission(client, info)
  if (!h.ok) return stuck(STUCK_TEXT, resume)
  const again = await readRow(client, 'event_submissions', reviewed.id, SUB_COLS)
  if (again === undefined) return unsure(resume)
  if (again?.state === 'approved') {
    const p = await publishLive(client, again.event_id)
    if (!p.ok) return stuck(LIVE_PARTIAL_TEXT, resume)
    return committed(again)
  }
  return fail(error)
}

// ─── ask for a fix ───────────────────────────────────────────────────────────────────────────────────────
export async function requestFix(client, reviewed, items, opts = {}, ctx = { pushed: false }) {
  // files left public by an interrupted approve go private first: after the fix request the item leaves the queue and nobody would open it again
  const rec = await recoverSubmission(client, reviewed.id)
  if (rec.status === 'stuck') return stuck(STUCK_TEXT, () => requestFix(client, reviewed, items, opts, ctx))
  let res
  try { res = await client.rpc('request_event_fix', { p_id: reviewed.id, p_items: items, p_version: reviewed.version }) } catch (e) { res = { error: e } }
  if (!res.error) {
    const out = { ...(res.data ?? {}), n: res.data?.n ?? items.length }
    const p = await pushNormal(opts, ctx, out, 'fix', { title: reviewed.title })
    return doneResult('Sent to the organiser.', p.warn)
  }
  return settleFix(client, reviewed, items, opts, ctx, res.error)
}

async function settleFix(client, reviewed, items, opts, ctx, error) {
  const resume = () => settleFix(client, reviewed, items, opts, ctx, error)
  const row = await readRow(client, 'event_submissions', reviewed.id, SUB_COLS)
  if (row === undefined) return unsure(resume)
  if (row?.state !== 'needs_fix') return fail(error)
  const proof = await prove(client, { submissionId: reviewed.id, actions: ['fix'] })
  if (proof.who === 'unknown') return unsure(resume)
  if (proof.who === 'none') return fail(error)
  const p = await pushIfProven(proof, opts, ctx, 'fix', { n: items.length, title: reviewed.title }, () => submissionRecipient(client, row))
  return proof.who === 'other' ? fail(error) : doneResult('Sent to the organiser.', p.warn)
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

export async function removeEvent(client, target, form, opts = {}, ctx = { pushed: false }) {
  return target.live ? removeLive(client, target, form, opts, ctx) : removePending(client, target, form, opts, ctx)
}

async function removeLive(client, target, form, opts, ctx) {
  // every submission of the event (new + edits, superseded posters included) goes private BEFORE the removal; files already private are fine
  let col
  try { col = await eventSubmissions(client, target.id) } catch { return err(GENERIC) }
  if (col.noRow.length) return err('A photo of this event can’t be made private from here. Nothing was changed. Use Delete now if it must go.')
  let all = true
  for (const sub of col.subs) if (!(await hideSubmission(client, sub)).ok) all = false
  if (!all) return stuck(STUCK_TEXT, () => removeLive(client, target, form, opts, ctx))
  let res
  try { res = await client.rpc('remove_event', removeArgs(target, form)) } catch (e) { res = { error: e } }
  if (!res.error) {
    const p = await pushNormal(opts, ctx, res.data, 'removed', { title: target.title })
    return doneResult('Removed.', p.warn)
  }
  return settleRemoveLive(client, target, opts, ctx, res.error)
}

async function settleRemoveLive(client, target, opts, ctx, error) {
  const resume = () => settleRemoveLive(client, target, opts, ctx, error)
  const ev = await readRow(client, 'events', target.id, 'status')
  if (ev === undefined) return unsure(resume)
  if (ev === null) return err(ERROR_LINES.NOT_FOUND)   // the photos stay private
  if (ev.status === 'cancelled') {
    const proof = await prove(client, { eventId: target.id, actions: ['remove'] })
    if (proof.who === 'unknown') return unsure(resume)
    if (proof.who === 'none') return err('This event is already off ADA. Its photos are private.')
    const p = await pushIfProven(proof, opts, ctx, 'removed', { title: target.title }, () => eventOrganiser(client, target.id))
    return doneResult('Removed.', p.warn)
  }
  if (ev.status === 'approved') {
    const p = await publishLive(client, target.id)
    if (!p.ok) return stuck(LIVE_HIDDEN_TEXT, resume)
  }
  return fail(error)
}

async function removePending(client, target, form, opts, ctx) {
  const rec = await recoverSubmission(client, target.id)
  if (rec.status === 'stuck') return stuck(STUCK_TEXT, () => removePending(client, target, form, opts, ctx))
  if (rec.status === 'notPending') return err(ERROR_LINES.NOT_PENDING)
  let res
  try { res = await client.rpc('remove_event', removeArgs(target, form)) } catch (e) { res = { error: e } }
  if (!res.error) {
    const p = await pushNormal(opts, ctx, res.data, 'removed', { title: target.title })
    return doneResult('Removed.', p.warn)
  }
  return settleRemovePending(client, target, opts, ctx, res.error)
}

async function settleRemovePending(client, target, opts, ctx, error) {
  const resume = () => settleRemovePending(client, target, opts, ctx, error)
  const row = await readRow(client, 'event_submissions', target.id, SUB_COLS)
  if (row === undefined) return unsure(resume)
  if (row?.state !== 'removed') return fail(error)
  const proof = await prove(client, { submissionId: target.id, actions: ['remove'] })
  if (proof.who === 'unknown') return unsure(resume)
  if (proof.who === 'none') return fail(error)
  const p = await pushIfProven(proof, opts, ctx, 'removed', { title: target.title }, () => submissionRecipient(client, row))
  return doneResult('Removed.', p.warn)
}

// "Close anyway" on a stuck or unsure Remove of a LIVE event: some photos may be private while the event stays live. Best effort, in the background:
// publishLive itself refuses unless the event is approved, not hidden and not removed. Never throws.
export async function leaveLiveVisible(client, eventId) {
  try { return await publishLive(client, eventId) } catch { return { ok: false, unknown: true } }
}

// ─── restore (A5) ────────────────────────────────────────────────────────────────────────────────────────
// The server first, the photos after: a restore that did not commit moves nothing.
export async function restoreEvent(client, eventId, opts = {}, ctx = { pushed: false }) {
  let res
  try { res = await client.rpc('restore_hidden_event', { p_event_id: eventId }) } catch (e) { res = { error: e } }
  if (res.error) return settleRestore(client, eventId, opts, ctx, res.error)
  const p = await pushNormal(opts, ctx, res.data, 'restored', { title: opts.title })
  return restoreTail(client, eventId, p.warn)
}

async function restoreTail(client, eventId, warn) {
  const p = await publishLive(client, eventId)
  if (!p.ok) return stuck(warn ? `${LIVE_PARTIAL_TEXT} ${TOLD_TEXT}` : LIVE_PARTIAL_TEXT, () => restoreTail(client, eventId, warn))
  return doneResult('Restored. It’s live again.', warn)
}

async function settleRestore(client, eventId, opts, ctx, error) {
  const resume = () => settleRestore(client, eventId, opts, ctx, error)
  const flags = await readFlags(client, eventId)
  const ev = await readRow(client, 'events', eventId, 'status')
  if (flags === undefined || ev === undefined) return unsure(resume)
  if (ev?.status !== 'approved' || !flags || flags.hidden_at || flags.removed_by_admin) return fail(error)
  const proof = await prove(client, { eventId, actions: ['restore'] })
  if (proof.who === 'unknown') return unsure(resume)
  if (proof.who !== 'mine') return fail(error)
  const p = await pushIfProven(proof, opts, ctx, 'restored', { title: opts.title }, () => eventOrganiser(client, eventId))
  return restoreTail(client, eventId, p.warn)
}

// ─── delete now (A6) ─────────────────────────────────────────────────────────────────────────────────────
async function erasePrivate(client, paths) {
  if (!paths.length) return true
  for (let i = 0; i < 2; i++) {
    try { const { error } = await client.storage.from(PRIVATE_BUCKET).remove(paths); if (!error) return true } catch { /* second try */ }
  }
  return false
}

export async function deleteEventNow(client, target, reason, opts = {}, ctx = { pushed: false }) {
  const text = String(reason ?? '').trim()
  if (text.length < 3 || text.length > 300) return err(ERROR_LINES.REASON_REQUIRED)
  // everything that must go is collected BEFORE anything is erased; a failed read stops here
  const gone = { text, publicPaths: [], privatePaths: [], ownerId: undefined }
  try {
    const col = await eventSubmissions(client, target.id)
    if (!col.event) return err(ERROR_LINES.NOT_FOUND)
    const pub = new Set(col.images.map(i => i.publicPath))
    for (const sub of col.subs) for (const n of await listNames(client, PUBLIC_BUCKET, `organiser/${sub.id}`)) pub.add(`organiser/${sub.id}/${n}`)
    gone.publicPaths = [...pub]
    gone.privatePaths = [...new Set(col.subs.flatMap(r => (r.photos ?? []).filter(p => !isKeptPhoto(p))))]
    const first = col.subs.find(r => r.kind === 'new')
    gone.ownerId = first ? await submissionRecipient(client, first) : undefined
  } catch { return err(GENERIC) }
  // the public files first: if they cannot go, nothing is deleted (a public file with no row would be worse)
  if (gone.publicPaths.length) {
    let bad = false
    try { const { error } = await client.storage.from(PUBLIC_BUCKET).remove(gone.publicPaths); bad = !!error } catch { bad = true }
    if (bad) return err('The public photos could not be erased. Nothing was deleted.')
  }
  let res
  try { res = await client.rpc('admin_delete_event', { p_event_id: target.id, p_reason: text }) } catch (e) { res = { error: e } }
  if (res.error) return settleDelete(client, target, gone, opts, ctx, res.error)
  const p = await pushNormal(opts, ctx, res.data, 'deleted')
  return deleteTail(client, gone, p.warn)
}

async function deleteTail(client, gone, warn) {
  const clean = await erasePrivate(client, gone.privatePaths)
  if (!clean) return { status: 'done', message: `Deleted. Some private photos could not be erased.${warn ? ` ${TOLD_TEXT}` : ''}`, sticky: true, leftovers: true, pushed: !warn }
  return doneResult('Deleted.', warn)
}

async function settleDelete(client, target, gone, opts, ctx, error) {
  const resume = () => settleDelete(client, target, gone, opts, ctx, error)
  const ev = await readRow(client, 'events', target.id, 'status')
  if (ev === undefined) return unsure(resume)
  if (ev) return fail(error, { message: `${adminErrorText(error)} The public photos were already erased.` })
  // the event is gone: the delete went through and only the answer was lost. A delete logs no event or submission, so it is matched on action, reason and owner.
  // Only a row that is provably ours (mine, same reason, same owner) sends the push; every other case is unproven: no push and the warning. A delete log
  // names no event, so another admin's or another reason's row proves nothing. No owner on either side = nobody to tell, no warning.
  let proof = await prove(client, { actions: ['delete'] })
  const logOwner = proof.row?.detail?.owner_id ?? null
  if (gone.ownerId === null && proof.row && logOwner === null) proof = { who: 'mine' }
  else if (!(proof.who === 'mine' && proof.row?.detail?.reason === gone.text && gone.ownerId != null && logOwner === gone.ownerId)) proof = { who: 'unknown' }
  const p = await pushIfProven(proof, opts, ctx, 'deleted', {}, async () => gone.ownerId)
  return deleteTail(client, gone, p.warn)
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
