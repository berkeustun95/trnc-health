// Events organiser slice 4 (admin review): every decision of the admin screens A1-A6, as plain async functions that take the supabase client as the first
// argument (a fake client drives them in tests). Server contract: supabase/migrations/20261290 + 20261312. English admin lines only; a raw DB message is never shown.
// Photos (C2): approving needs the files ALREADY public; they are moved only after the lock is read as open and every photo was checked against what was shown.
import { notifyUser } from './adminNotify'
import {
  PRIVATE_BUCKET, PUBLIC_BUCKET, COULDNT_CHECK, STUCK_TEXT, NOT_PENDING_TEXT, LIMITS, TIMEOUT_ERROR, runLimited, fileName, publicPathOf, isKeptPhoto, SUB_COLS,
  readRow, readFlags, listNames, moveOne, hideSubmission, publishLive, recoverSubmission, eventSubmissions, normEtag, isLiveNow,
} from './organiserReviewPhotos'

export const LOCKED_TEXT = 'Approvals are locked for now. Nothing was moved.'
export { STUCK_TEXT, NOT_PENDING_TEXT }
export const UNSURE_TEXT = 'We couldn’t confirm the result. Try again to check.'
export const LIVE_HIDDEN_TEXT = 'The event is still live but some photos are hidden. Try again.'
export const LIVE_PARTIAL_TEXT = 'The event is live, but some photos are not back yet. Try again.'
export const PHOTOS_BACK_TEXT = 'The photos are back.'
export const NOT_LIVE_TEXT = 'This event is no longer live. Nothing was changed.'
export const STILL_HIDDEN_TEXT = 'Some photos are still hidden. Try again.'
export const LIVE_NOTICE_TEXT = 'Nothing was removed. The event is live.'
export const CHECK_LIST_TEXT = 'We couldn’t confirm the result. Check the list.'
export const OFF_ADA_TEXT = 'This event is already off ADA. Its photos are private.'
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

// ─── one attempt under the time limit ────────────────────────────────────────────────────────────────────
// ctx is the state of ONE decision, shared by every attempt of it: { client, opts, pushed, told, ... }. An attempt works through a guarded client (see
// organiserReviewPhotos): at the limit its token dies, the caller gets 'unsure', and the resume starts a NEW attempt at the settle step (re-read the state, finish
// or put back; never the RPC again). `pushed` = a push was started; `told` = its outcome (undefined = unknown, e.g. the limit hit while it ran).
const newCtx = (client, opts) => ({ client, opts, pushed: false, told: undefined })
// `settle` = what a resume does if IT hits the limit; default = the run itself, which is only right for a run that never sends the RPC.
const again = (ctx, run, settle = run) => () => attempt(ctx, run, settle)
function attempt(ctx, body, settle) {
  return runLimited(ctx.opts.limitMs ?? LIMITS.decision, ctx.client, body, () => unsure(again(ctx, settle)))
}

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

// true = told (inbox row written or push accepted; a notify that answers nothing counts as told). Never throws. An attempt whose token died records nothing.
async function sendTo(ctx, tok, userId, kind, { itemKind, n, title } = {}) {
  let ok = false
  try {
    const keys = pushKeys(kind, { itemKind, n })
    if (keys && userId) {
      const params = kind === 'deleted' ? {} : { event: title ?? '', n }
      ok = (await (ctx.opts.notify ?? notifyUser)(userId, keys[0], keys[1], params)) !== false
    }
  } catch { ok = false }
  if (tok?.dead) return false
  ctx.told = ok
  return ok
}

// The normal path: the server answered, so it names who to tell. No account to tell (author_id null) = no warning. A dead attempt sends nothing.
async function pushNormal(c, ctx, data, kind, extra = {}) {
  if (!data?.author_id || c.tok?.dead) return { warn: false }
  ctx.pushed = true
  const ok = await sendTo(ctx, c.tok, data.author_id, kind, { itemKind: extra.itemKind, n: data.n ?? extra.n, title: data.title ?? extra.title })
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
// A push that was started and never confirmed (told !== true) is not sent again: it warns.
async function pushIfProven(c, proof, ctx, kind, extra, recipient) {
  if (ctx.pushed) return { warn: ctx.told !== true }
  if (proof.who === 'other') return { warn: false }
  if (proof.who !== 'mine') return { warn: true }
  const to = await recipient()
  if (to === undefined || c.tok?.dead) return { warn: true }
  if (to === null) return { warn: false }
  ctx.pushed = true
  return { warn: !(await sendTo(ctx, c.tok, to, kind, extra)) }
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
export function approveSubmission(client, reviewed, opts = {}) {
  const ctx = newCtx(client, opts)
  return attempt(ctx, c => approveBody(c, ctx, reviewed), c => settleApprove(c, ctx, reviewed, TIMEOUT_ERROR))
}

const shownPrivate = reviewed => (Array.isArray(reviewed?.photos) ? reviewed.photos : []).filter(p => p.status !== 'kept')

async function approveBody(client, ctx, reviewed) {
  // C2(a): the lock is read FIRST. Nothing is moved and no approve is sent unless approvals are open.
  let open = false
  try {
    const { data, error } = await client.rpc('admin_event_settings')
    if (error) return fail(error)
    open = data?.settings?.approvals_open === true
  } catch (e) { return fail(e) }
  if (!open) return { status: 'locked', message: LOCKED_TEXT }

  // C2(b): every private photo must have been checked against the recorded tag while it was shown.
  const priv = shownPrivate(reviewed)
  if (priv.some(p => p.status !== 'ok' || !normEtag(p.etag))) return { status: 'unchecked', message: COULDNT_CHECK }

  // right before the move: an item another admin already refused or changed is never published, not even for a moment
  const sub = reviewed.id
  const row = await readRow(client, 'event_submissions', sub, SUB_COLS)
  if (row === undefined) return err(GENERIC)
  if (!row || row.state !== 'pending') return err(ERROR_LINES.NOT_PENDING)
  if (row.version !== reviewed.version) return err(ERROR_LINES.CHANGED_SINCE_REVIEW)

  for (const p of priv) {
    const to = publicPathOf(sub, p.path)
    if (await moveOne(client, PRIVATE_BUCKET, PUBLIC_BUCKET, p.path, to)) continue
    // a move that errors is unknown: look where the file is
    let there = false
    try { there = (await listNames(client, PUBLIC_BUCKET, `organiser/${sub}`)).has(fileName(to)) } catch { there = false }
    if (there) continue
    return settleApprove(client, ctx, reviewed, null)
  }

  let res
  try { res = await client.rpc('approve_event_submission', { p_id: sub, p_version: reviewed.version }) } catch (e) { res = { error: e } }
  if (!res.error) {
    const p = await pushNormal(client, ctx, res.data, 'approved', { itemKind: reviewed.kind, title: reviewed.title })
    return doneResult('Approved. It’s live now.', p.warn)
  }
  return settleApprove(client, ctx, reviewed, res.error)
}

// Server state decides, never memory: approved = the commit happened (files stay); anything else = the files go back to private (verified by listing);
// and if it became approved while we moved them, the live event's files are published again.
async function settleApprove(client, ctx, reviewed, error) {
  const resume = again(ctx, c => settleApprove(c, ctx, reviewed, error))
  const committed = async row => {
    const proof = await prove(client, { submissionId: reviewed.id, actions: ['approve'] })
    const p = await pushIfProven(client, proof, ctx, 'approved', { itemKind: reviewed.kind, title: reviewed.title }, () => submissionRecipient(client, row))
    return doneResult('Approved. It’s live now.', p.warn)
  }
  const row = await readRow(client, 'event_submissions', reviewed.id, SUB_COLS)
  if (row === undefined) return unsure(resume)
  if (row?.state === 'approved') return committed(row)
  const info = { ...(row ?? {}), id: reviewed.id, photos: [...(Array.isArray(row?.photos) ? row.photos : []), ...shownPrivate(reviewed).map(p => p.path)] }
  const h = await hideSubmission(client, info)
  if (!h.ok) return stuck(STUCK_TEXT, resume)
  const next = await readRow(client, 'event_submissions', reviewed.id, SUB_COLS)
  if (next === undefined) return unsure(resume)
  if (next?.state === 'approved') {
    const p = await publishLive(client, next.event_id)
    if (!p.ok) return stuck(LIVE_PARTIAL_TEXT, resume)
    return committed(next)
  }
  return fail(error ?? TIMEOUT_ERROR)
}

// ─── ask for a fix ───────────────────────────────────────────────────────────────────────────────────────
export function requestFix(client, reviewed, items, opts = {}) {
  const ctx = newCtx(client, opts)
  return attempt(ctx, c => fixBody(c, ctx, reviewed, items), c => settleFix(c, ctx, reviewed, items, TIMEOUT_ERROR))
}

async function fixBody(client, ctx, reviewed, items) {
  // files left public by an interrupted approve go private first: after the fix request the item leaves the queue and nobody would open it again
  const rec = await recoverSubmission(client, reviewed.id)
  if (rec.status === 'stuck') return stuck(STUCK_TEXT, again(ctx, c => fixBody(c, ctx, reviewed, items), c => settleFix(c, ctx, reviewed, items, TIMEOUT_ERROR)))
  let res
  try { res = await client.rpc('request_event_fix', { p_id: reviewed.id, p_items: items, p_version: reviewed.version }) } catch (e) { res = { error: e } }
  if (!res.error) {
    const out = { ...(res.data ?? {}), n: res.data?.n ?? items.length }
    const p = await pushNormal(client, ctx, out, 'fix', { title: reviewed.title })
    return doneResult('Sent to the organiser.', p.warn)
  }
  return settleFix(client, ctx, reviewed, items, res.error)
}

async function settleFix(client, ctx, reviewed, items, error) {
  const resume = again(ctx, c => settleFix(c, ctx, reviewed, items, error))
  const row = await readRow(client, 'event_submissions', reviewed.id, SUB_COLS)
  if (row === undefined) return unsure(resume)
  if (row?.state !== 'needs_fix') return fail(error)
  const proof = await prove(client, { submissionId: reviewed.id, actions: ['fix'] })
  if (proof.who === 'unknown') return unsure(resume)
  if (proof.who === 'none') return fail(error)
  const p = await pushIfProven(client, proof, ctx, 'fix', { n: items.length, title: reviewed.title }, () => submissionRecipient(client, row))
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

export function removeEvent(client, target, form, opts = {}) {
  const ctx = newCtx(client, opts)
  if (target.live) return attempt(ctx, c => removeLive(c, ctx, target, form), c => settleRemoveLive(c, ctx, target, TIMEOUT_ERROR))
  return attempt(ctx, c => removePending(c, ctx, target, form), c => settleRemovePending(c, ctx, target, TIMEOUT_ERROR))
}

async function removeLive(client, ctx, target, form) {
  // every submission of the event (new + edits, superseded posters included) goes private BEFORE the removal; files already private are fine
  let col
  try { col = await eventSubmissions(client, target.id) } catch { return err(GENERIC) }
  if (col.noRow.length) return err('A photo of this event can’t be made private from here. Nothing was changed. Use Delete now if it must go.')
  ctx.subs = col.subs
  let all = true
  for (const sub of col.subs) if (!(await hideSubmission(client, sub)).ok) all = false
  if (!all) return stuck(STUCK_TEXT, again(ctx, c => removeLive(c, ctx, target, form), c => settleRemoveLive(c, ctx, target, TIMEOUT_ERROR)))
  let res
  try { res = await client.rpc('remove_event', removeArgs(target, form)) } catch (e) { res = { error: e } }
  if (!res.error) {
    const p = await pushNormal(client, ctx, res.data, 'removed', { title: target.title })
    return finishRemoved(client, ctx, target, 'Removed.', p.warn)
  }
  return settleRemoveLive(client, ctx, target, res.error)
}

// After a removal that is committed (whoever made it): another admin may have approved an edit between our hide and the commit, and its photos are public.
// Every submission of the event is read again, merged with the ones collected before, and hidden. A failure is 'stuck' ("may still be public") with a resume
// that ONLY finishes the hiding; it never sends remove_event again and ends with the same done result.
async function finishRemoved(client, ctx, target, message, warn) {
  const hideOnly = c => finishRemoved(c, ctx, target, message, warn)
  let all = true
  try {
    const col = await eventSubmissions(client, target.id)
    const byId = new Map((ctx.subs ?? []).map(r => [r.id, r]))
    for (const r of col.subs) byId.set(r.id, r)
    for (const r of byId.values()) if (!(await hideSubmission(client, r)).ok) all = false
  } catch { all = false }
  if (!all) return stuck(STUCK_TEXT, again(ctx, hideOnly))
  return doneResult(message, warn)
}

async function settleRemoveLive(client, ctx, target, error) {
  const resume = again(ctx, c => settleRemoveLive(c, ctx, target, error))
  const ev = await readRow(client, 'events', target.id, 'status')
  if (ev === undefined) return unsure(resume)
  if (ev === null) return err(ERROR_LINES.NOT_FOUND)   // the photos stay private
  if (ev.status === 'cancelled') {
    const proof = await prove(client, { eventId: target.id, actions: ['remove'] })
    if (proof.who === 'unknown') return unsure(resume)
    if (proof.who === 'none') {
      const done = await finishRemoved(client, ctx, target, OFF_ADA_TEXT, false)
      return done
    }
    const p = await pushIfProven(client, proof, ctx, 'removed', { title: target.title }, () => eventOrganiser(client, target.id))
    return finishRemoved(client, ctx, target, 'Removed.', p.warn)
  }
  if (ev.status === 'approved') {
    const p = await publishLive(client, target.id)
    if (!p.ok) return stuck(LIVE_HIDDEN_TEXT, resume)
  }
  return fail(error)
}

async function removePending(client, ctx, target, form) {
  const rec = await recoverSubmission(client, target.id)
  if (rec.status === 'stuck') return stuck(STUCK_TEXT, again(ctx, c => removePending(c, ctx, target, form), c => settleRemovePending(c, ctx, target, TIMEOUT_ERROR)))
  if (rec.status === 'notPending') return err(ERROR_LINES.NOT_PENDING)
  let res
  try { res = await client.rpc('remove_event', removeArgs(target, form)) } catch (e) { res = { error: e } }
  if (!res.error) {
    const p = await pushNormal(client, ctx, res.data, 'removed', { title: target.title })
    return doneResult('Removed.', p.warn)
  }
  return settleRemovePending(client, ctx, target, res.error)
}

async function settleRemovePending(client, ctx, target, error) {
  const resume = again(ctx, c => settleRemovePending(c, ctx, target, error))
  const row = await readRow(client, 'event_submissions', target.id, SUB_COLS)
  if (row === undefined) return unsure(resume)
  if (row?.state !== 'removed') return fail(error)
  const proof = await prove(client, { submissionId: target.id, actions: ['remove'] })
  if (proof.who === 'unknown') return unsure(resume)
  if (proof.who === 'none') return fail(error)
  const p = await pushIfProven(client, proof, ctx, 'removed', { title: target.title }, () => submissionRecipient(client, row))
  return doneResult('Removed.', p.warn)
}

// "Close anyway" on a stuck or unsure Remove of a LIVE event: some photos may be private while the event stays live. Best effort, in the background:
// publishLive itself refuses unless the event is approved, not hidden and not removed. Never throws.
export async function leaveLiveVisible(client, eventId) {
  try { return await publishLive(client, eventId) } catch { return { ok: false, unknown: true } }
}

// The sticky line after "Close anyway": a fresh re-read under its own limit (10 s). target = { live: true, id, noPublish? } | { live: false }. A live target gets one
// publishLive attempt first; the line says "the event is live" only when the event is approved, not hidden and not removed. Every other case, submissions
// included, says it could not be confirmed. A Delete never claims "nothing was removed" (its public photos may be gone already): noPublish.
export function closeAnywayNotice(client, target, opts = {}) {
  const unknown = { message: CHECK_LIST_TEXT }
  return runLimited(opts.limitMs ?? 10000, client, async c => {
    if (!target?.live || target.noPublish) return unknown
    await leaveLiveVisible(c, target.id)
    const live = await isLiveNow(c, target.id)
    return live === true ? { message: LIVE_NOTICE_TEXT } : unknown
  }, () => unknown)
}

// ─── bar C: live photos back ─────────────────────────────────────────────────────────────────────────────
// Never automatic: the admin taps it. Re-reads first and refuses unless the event is approved, not hidden, not removed and not over; publishLive re-reads the
// status again right before each submission's moves.
export function bringPhotosBack(client, eventId, opts = {}) {
  const ctx = newCtx(client, opts)
  const run = c => bringBody(c, ctx, eventId)
  return attempt(ctx, run, run)
}
async function bringBody(client, ctx, eventId) {
  const live = await isLiveNow(client, eventId, { notOver: true })
  if (live === undefined) return err(STILL_HIDDEN_TEXT)
  if (!live) return { status: 'notLive', message: NOT_LIVE_TEXT }
  const p = await publishLive(client, eventId)
  if (!p.ok) return err(STILL_HIDDEN_TEXT)
  if (p.skipped) return { status: 'notLive', message: NOT_LIVE_TEXT }
  return { status: 'done', message: PHOTOS_BACK_TEXT, pushed: true }
}

// ─── restore (A5) ────────────────────────────────────────────────────────────────────────────────────────
// The server first, the photos after: a restore that did not commit moves nothing.
export function restoreEvent(client, eventId, opts = {}) {
  const ctx = newCtx(client, opts)
  return attempt(ctx, c => restoreBody(c, ctx, eventId), c => settleRestore(c, ctx, eventId, TIMEOUT_ERROR))
}
async function restoreBody(client, ctx, eventId) {
  let res
  try { res = await client.rpc('restore_hidden_event', { p_event_id: eventId }) } catch (e) { res = { error: e } }
  if (res.error) return settleRestore(client, ctx, eventId, res.error)
  const p = await pushNormal(client, ctx, res.data, 'restored', { title: ctx.opts.title })
  return restoreTail(client, ctx, eventId, p.warn)
}

async function restoreTail(client, ctx, eventId, warn) {
  const p = await publishLive(client, eventId)
  if (!p.ok) return stuck(warn ? `${LIVE_PARTIAL_TEXT} ${TOLD_TEXT}` : LIVE_PARTIAL_TEXT, again(ctx, c => restoreTail(c, ctx, eventId, warn)))
  return doneResult('Restored. It’s live again.', warn)
}

async function settleRestore(client, ctx, eventId, error) {
  const resume = again(ctx, c => settleRestore(c, ctx, eventId, error))
  const flags = await readFlags(client, eventId)
  const ev = await readRow(client, 'events', eventId, 'status')
  if (flags === undefined || ev === undefined) return unsure(resume)
  if (ev?.status !== 'approved' || !flags || flags.hidden_at || flags.removed_by_admin) return fail(error)
  const proof = await prove(client, { eventId, actions: ['restore'] })
  if (proof.who === 'unknown') return unsure(resume)
  if (proof.who !== 'mine') return fail(error)
  const p = await pushIfProven(client, proof, ctx, 'restored', { title: ctx.opts.title }, () => eventOrganiser(client, eventId))
  return restoreTail(client, ctx, eventId, p.warn)
}

// ─── delete now (A6) ─────────────────────────────────────────────────────────────────────────────────────
async function erasePrivate(client, paths) {
  if (!paths.length) return true
  for (let i = 0; i < 2; i++) {
    try { const { error } = await client.storage.from(PRIVATE_BUCKET).remove(paths); if (!error) return true } catch { /* second try */ }
  }
  return false
}

// Private files of the submissions: the photos arrays, everything listed in <author_id>/<submission_id>/ and in superseded/<submission_id>/ (parked duplicates).
// Throws when a listing fails.
async function collectPrivate(client, subs) {
  const out = new Set()
  for (const r of subs) {
    for (const p of r.photos ?? []) if (!isKeptPhoto(p)) out.add(p)
    const dirs = [`superseded/${r.id}`]
    if (r.author_id) dirs.unshift(`${r.author_id}/${r.id}`)
    for (const d of dirs) for (const n of await listNames(client, PRIVATE_BUCKET, d)) out.add(`${d}/${n}`)
  }
  return [...out]
}

// eventId -> what was collected for its delete. A delete whose answer arrives after the limit may commit later; a second tap then finds the event gone and
// still erases these files and ends as done. Cleared once the private files are erased.
const PENDING_DELETES = new Map()
export const resetPendingDeletes = () => PENDING_DELETES.clear()

export async function deleteEventNow(client, target, reason, opts = {}) {
  const text = String(reason ?? '').trim()
  if (text.length < 3 || text.length > 300) return err(ERROR_LINES.REASON_REQUIRED)
  const ctx = { ...newCtx(client, opts), text, gone: null, erased: false }
  return attempt(ctx, c => deleteBody(c, ctx, target), c => settleDelete(c, ctx, target, TIMEOUT_ERROR))
}

async function deleteBody(client, ctx, target) {
  // everything that must go is collected BEFORE anything is erased; a failed read stops here
  const prev = PENDING_DELETES.get(target.id)
  const gone = { text: ctx.text, publicPaths: [], privatePaths: [], subs: [], ownerId: undefined }
  try {
    const col = await eventSubmissions(client, target.id)
    if (!col.event) {
      if (!prev) return err(ERROR_LINES.NOT_FOUND)
      ctx.gone = prev   // an earlier tap committed after its limit: only the answer was missed
      return settleDelete(client, ctx, target, TIMEOUT_ERROR)
    }
    const pub = new Set(col.images.map(i => i.publicPath))
    for (const sub of col.subs) for (const n of await listNames(client, PUBLIC_BUCKET, `organiser/${sub.id}`)) pub.add(`organiser/${sub.id}/${n}`)
    gone.publicPaths = [...pub]
    gone.subs = col.subs.map(r => ({ id: r.id, author_id: r.author_id }))
    gone.privatePaths = [...new Set([...(await collectPrivate(client, col.subs)), ...(prev?.privatePaths ?? [])])]
    const first = col.subs.find(r => r.kind === 'new')
    gone.ownerId = first ? await submissionRecipient(client, first) : prev?.ownerId
  } catch { return err(GENERIC) }
  ctx.gone = gone
  PENDING_DELETES.set(target.id, gone)
  // the public files first: if they cannot go, nothing is deleted (a public file with no row would be worse)
  if (gone.publicPaths.length) {
    ctx.erased = true
    let bad = false
    try { const { error } = await client.storage.from(PUBLIC_BUCKET).remove(gone.publicPaths); bad = !!error } catch { bad = true }
    if (bad) return err('The public photos could not be erased. Nothing was deleted.')
  }
  let res
  try { res = await client.rpc('admin_delete_event', { p_event_id: target.id, p_reason: ctx.text }) } catch (e) { res = { error: e } }
  if (res.error) return settleDelete(client, ctx, target, res.error)
  const p = await pushNormal(client, ctx, res.data, 'deleted')
  return deleteTail(client, ctx, target, p.warn)
}

// The private files go last. The folders are listed once more: a file that arrived since (an upload that was still running) goes too. Best effort; what cannot
// be erased or listed is counted in the leftovers line.
async function deleteTail(client, ctx, target, warn) {
  const gone = ctx.gone
  let listed = true
  let extra = []
  try { extra = (await collectPrivate(client, gone.subs)).filter(p => !gone.privatePaths.includes(p)) } catch { listed = false }
  const erased = await erasePrivate(client, [...gone.privatePaths, ...extra])
  if (!erased || !listed) return { status: 'done', message: `Deleted. Some private photos could not be erased.${warn ? ` ${TOLD_TEXT}` : ''}`, sticky: true, leftovers: true, pushed: !warn }
  if (!client.tok?.dead) PENDING_DELETES.delete(target.id)
  return doneResult('Deleted.', warn)
}

async function settleDelete(client, ctx, target, error) {
  const resume = again(ctx, c => settleDelete(c, ctx, target, error))
  const ev = await readRow(client, 'events', target.id, 'status')
  if (ev === undefined) return unsure(resume)
  if (ev) return fail(error, ctx.erased ? { message: `${adminErrorText(error)} The public photos were already erased.` } : {})
  const gone = ctx.gone ?? PENDING_DELETES.get(target.id)
  if (!gone) return err(ERROR_LINES.NOT_FOUND)
  ctx.gone = gone
  // the event is gone: the delete went through and only the answer was lost. A delete logs no event or submission, so it is matched on action, reason and owner.
  // Only a row that is provably ours (mine, same reason, same owner) sends the push; every other case is unproven: no push and the warning. A delete log
  // names no event, so another admin's or another reason's row proves nothing. No owner on either side = nobody to tell, no warning.
  let proof = await prove(client, { actions: ['delete'] })
  const logOwner = proof.row?.detail?.owner_id ?? null
  if (gone.ownerId === null && proof.row && logOwner === null) proof = { who: 'mine' }
  else if (!(proof.who === 'mine' && proof.row?.detail?.reason === gone.text && gone.ownerId != null && logOwner === gone.ownerId)) proof = { who: 'unknown' }
  const p = await pushIfProven(client, proof, ctx, 'deleted', {}, async () => gone.ownerId)
  return deleteTail(client, ctx, target, p.warn)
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
