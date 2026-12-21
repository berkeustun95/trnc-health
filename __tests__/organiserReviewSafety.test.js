// Events organiser slice 4, fix round: the photo safety and the pushes against the stateful fake. One named group per review finding (S1 ... S6).
const mockNotify = jest.fn(async () => true)
jest.mock('../utils/adminNotify', () => ({ notifyUser: (...a) => mockNotify(...a) }))

const A = require('../utils/organiserReviewActions')
const P = require('../utils/organiserReviewPhotos')
const { makeFake, moves, rpcs, where, PRIVATE, PUBLIC } = require('./helpers/organiserFake')

const SUB = '11111111-1111-4111-8111-111111111111'
const SUB2 = '33333333-3333-4333-8333-333333333333'
const EV = '22222222-2222-4222-8222-222222222222'
const ME = 'admin-me'
const pub = (sub, f) => `organiser/${sub}/${f}`
const url = (sub, f) => `https://p.test/storage/v1/object/public/event-images/organiser/${sub}/${f}`
const subRow = (extra = {}) => ({ id: SUB, author_id: 'u', owner_place_id: null, event_id: null, kind: 'new', state: 'pending', version: 4, photos: ['u/s/1.jpg'], ...extra })
const evRow = (extra = {}) => ({ id: EV, status: 'approved', images: [url(SUB, '1.jpg')], organizer_id: 'org1', hidden_at: null, removed_by_admin: false, ...extra })
const log = (st, row) => st.tables.event_review_log.push({ id: st.tables.event_review_log.length + 1, event_id: null, submission_id: null, actor: ME, detail: {}, ...row })
const shown = (...paths) => paths.map(path => ({ path, status: 'ok', uri: 'data:image/jpeg;base64,AA', etag: 'abc' }))
const reviewed = (photos, extra = {}) => ({ id: SUB, version: 4, kind: 'new', title: 'Jazz Night', photos, ...extra })
const net = { message: 'Network request failed' }
const noRejected = c => expect(c.st.rejected).toEqual([])

beforeEach(() => { mockNotify.mockClear(); A.resetPendingDeletes() })

describe('S1: remove a live event, the answer is lost', () => {
  const removed = (st, by = ME) => { st.tables.events[0].status = 'cancelled'; st.tables.events[0].removed_by_admin = true; log(st, { event_id: EV, action: 'remove', actor: by }) }
  const world = (rpc, extra = {}) => makeFake({ tables: { events: [evRow()], event_submissions: [subRow({ state: 'approved', event_id: EV })] }, public: [pub(SUB, '1.jpg')], rpc: { remove_event: rpc }, ...extra })
  const form = { reason: 'spam', note: 'Again.' }
  const target = { live: true, id: EV, title: 'Techno' }

  test('committed, answer lost: done, the photos stay private, the organiser gets ONE push, no events column outside the grant is read', async () => {
    const c = world(async (_a, st) => { removed(st); return { data: null, error: net } })
    const r = await A.removeEvent(c, target, form)
    expect(r).toMatchObject({ status: 'done', message: 'Removed.' })
    expect(where(c, PUBLIC, pub(SUB, '1.jpg'))).toBe(false)
    expect(where(c, PRIVATE, 'u/s/1.jpg')).toBe(true)
    expect(mockNotify).toHaveBeenCalledTimes(1)
    expect(mockNotify.mock.calls[0][0]).toBe('org1')
    noRejected(c)
  })
  test('the organiser cancelled it (no removal in the log): a done notice, the photos stay private, no push', async () => {
    const c = world(async (_a, st) => { st.tables.events[0].status = 'cancelled'; return { data: null, error: { message: 'NOT_EDITABLE' } } })
    const r = await A.removeEvent(c, target, form)
    expect(r).toEqual({ status: 'done', message: 'This event is already off ADA. Its photos are private.', pushed: true })
    expect(where(c, PUBLIC, pub(SUB, '1.jpg'))).toBe(false)
    expect(mockNotify).not.toHaveBeenCalled()
  })
  test('another admin removed it first: done, but no push from us', async () => {
    const c = world(async (_a, st) => { removed(st, 'someone-else'); return { data: null, error: { message: 'NOT_EDITABLE' } } })
    const r = await A.removeEvent(c, target, form)
    expect(r.status).toBe('done')
    expect(r.sticky).toBeUndefined()
    expect(mockNotify).not.toHaveBeenCalled()
  })
  test('still live after the error: the photos are published again and the mapped error shows', async () => {
    const c = world(async () => ({ data: null, error: { message: 'NOT_EDITABLE' } }))
    const r = await A.removeEvent(c, target, form)
    expect(r).toEqual({ status: 'error', message: 'This one can no longer be changed.' })
    expect(where(c, PUBLIC, pub(SUB, '1.jpg'))).toBe(true)
  })
  test('still live but the photos cannot go back: a truthful line, not "may still be public"', async () => {
    const c = world(async () => ({ data: null, error: { message: 'NOT_EDITABLE' } }), { move: (b, from) => (b === PRIVATE ? { error: { message: 'x' } } : {}) })
    const r = await A.removeEvent(c, target, form)
    expect(r).toMatchObject({ status: 'stuck', message: 'The event is still live but some photos are hidden. Try again.' })
    expect(typeof r.resume).toBe('function')
    expect(r.message).not.toMatch(/may still be public/)
  })
  test('the event row is gone: NOT_FOUND line, the photos stay private', async () => {
    const c = world(async (_a, st) => { st.tables.events.length = 0; return { data: null, error: { message: 'NOT_FOUND' } } })
    const r = await A.removeEvent(c, target, form)
    expect(r).toEqual({ status: 'error', message: 'This event was not found. It may be gone already.' })
    expect(where(c, PUBLIC, pub(SUB, '1.jpg'))).toBe(false)
  })
  test('unreadable: unsure, and resume finishes the job once the read works (one push)', async () => {
    let down = false
    const c = world(async (_a, st) => { removed(st); down = true; return { data: null, error: net } }, { readError: t => (down && t === 'events' ? { message: 'down' } : null) })
    const r = await A.removeEvent(c, target, form)
    expect(r.status).toBe('unsure')
    expect(typeof r.resume).toBe('function')
    expect(mockNotify).not.toHaveBeenCalled()
    down = false
    const done = await r.resume()
    expect(done.status).toBe('done')
    await r.resume()
    expect(mockNotify).toHaveBeenCalledTimes(1)
  })
})

describe('S2a: an item another admin already refused is never published, not even briefly', () => {
  const approveOk = { admin_event_settings: async () => ({ data: { settings: { approvals_open: true } }, error: null }), approve_event_submission: async () => ({ data: { author_id: 'u', title: 'J' }, error: null }) }
  test('removed meanwhile: zero moves, the "no longer waiting" line, no approve call', async () => {
    const c = makeFake({ private: ['u/s/1.jpg'], tables: { event_submissions: [subRow({ state: 'removed' })] }, rpc: approveOk })
    const r = await A.approveSubmission(c, reviewed(shown('u/s/1.jpg')))
    expect(r).toEqual({ status: 'error', message: 'This one is no longer waiting for review.' })
    expect(moves(c)).toHaveLength(0)
    expect(rpcs(c, 'approve_event_submission')).toHaveLength(0)
  })
  test('another version: zero moves, the "changed while you looked" line', async () => {
    const c = makeFake({ private: ['u/s/1.jpg'], tables: { event_submissions: [subRow({ version: 5 })] }, rpc: approveOk })
    const r = await A.approveSubmission(c, reviewed(shown('u/s/1.jpg')))
    expect(r).toEqual({ status: 'error', message: 'It changed while you looked. Look again.' })
    expect(moves(c)).toHaveLength(0)
  })
  test('the row cannot be read: an error, zero moves', async () => {
    const c = makeFake({ private: ['u/s/1.jpg'], tables: { event_submissions: [subRow()] }, rpc: approveOk, readError: () => ({ message: 'down' }) })
    const r = await A.approveSubmission(c, reviewed(shown('u/s/1.jpg')))
    expect(r.status).toBe('error')
    expect(moves(c)).toHaveLength(0)
  })
})

describe('S2b: a move that errors is UNKNOWN: look where the file is', () => {
  const settings = { admin_event_settings: async () => ({ data: { settings: { approvals_open: true } }, error: null }) }
  test('a forward move that happened but answered with an error counts as moved; the approve goes on', async () => {
    const c = makeFake({
      private: ['u/s/1.jpg'], tables: { event_submissions: [subRow()] },
      move: b => (b === PRIVATE ? { error: net, lost: true } : {}),
      rpc: { ...settings, approve_event_submission: async () => ({ data: { author_id: 'u', title: 'J' }, error: null }) },
    })
    const r = await A.approveSubmission(c, reviewed(shown('u/s/1.jpg')))
    expect(r.status).toBe('done')
    expect(rpcs(c, 'approve_event_submission')).toHaveLength(1)
    expect(where(c, PUBLIC, pub(SUB, '1.jpg'))).toBe(true)
  })
  test('a move back that happened but answered with an error is verified by listing: not stuck', async () => {
    const c = makeFake({
      private: ['u/s/1.jpg'], tables: { event_submissions: [subRow()] },
      move: b => (b === PUBLIC ? { error: net, lost: true } : {}),
      rpc: { ...settings, approve_event_submission: async () => ({ data: null, error: { message: 'PHOTO_CHANGED' } }) },
    })
    const r = await A.approveSubmission(c, reviewed(shown('u/s/1.jpg')))
    expect(r.status).toBe('error')
    expect(where(c, PUBLIC, pub(SUB, '1.jpg'))).toBe(false)
    expect(where(c, PRIVATE, 'u/s/1.jpg')).toBe(true)
  })
  test('a listing that errors is unknown, so stuck, with a resume that finishes once it works', async () => {
    let down = true
    const c = makeFake({ public: [pub(SUB, '1.jpg')], listError: () => (down ? { message: 'x' } : null) })
    const r = await P.hideSubmission(c, { id: SUB, author_id: 'u', photos: ['u/s/1.jpg'] })
    expect(r.ok).toBe(false)
    down = false
    expect((await P.hideSubmission(c, { id: SUB, author_id: 'u', photos: ['u/s/1.jpg'] })).ok).toBe(true)
  })
  test('a file in BOTH buckets (destination exists): the public copy is erased, the private one stays', async () => {
    const c = makeFake({ public: [pub(SUB, '1.jpg')], private: ['u/s/1.jpg'] })
    const r = await P.hideSubmission(c, { id: SUB, author_id: 'u', photos: ['u/s/1.jpg'] })
    expect(r).toEqual({ ok: true, left: [] })
    expect(where(c, PUBLIC, pub(SUB, '1.jpg'))).toBe(false)
    expect(where(c, PRIVATE, 'u/s/1.jpg')).toBe(true)
  })
  test('a leftover no longer in photos (an older poster) is hidden too: the listing decides, not the photos array', async () => {
    const c = makeFake({ public: [pub(SUB, '1.jpg'), pub(SUB, 'old.jpg')] })
    const r = await P.hideSubmission(c, { id: SUB, author_id: 'u', photos: ['u/s/1.jpg'] })
    expect(r.ok).toBe(true)
    expect(where(c, PRIVATE, `u/${SUB}/old.jpg`)).toBe(true)
    expect(where(c, PUBLIC, pub(SUB, 'old.jpg'))).toBe(false)
  })
})

describe('S2c: killed mid-move: recovery on open, and the sweep after a withdraw', () => {
  test('a pending item with files left in public: they go back to private', async () => {
    const c = makeFake({ public: [pub(SUB, '1.jpg')], tables: { event_submissions: [subRow()] } })
    expect(await P.recoverSubmission(c, SUB)).toEqual({ status: 'clean' })
    expect(where(c, PRIVATE, 'u/s/1.jpg')).toBe(true)
    expect(where(c, PUBLIC, pub(SUB, '1.jpg'))).toBe(false)
  })
  test('an approved item is left alone (its files are meant to be public)', async () => {
    const c = makeFake({ public: [pub(SUB, '1.jpg')], tables: { event_submissions: [subRow({ state: 'approved' })] } })
    expect(await P.recoverSubmission(c, SUB)).toEqual({ status: 'notPending', state: 'approved' })
    expect(moves(c)).toHaveLength(0)
  })
  test('it became approved while we moved: the live event is published again', async () => {
    const c = makeFake({
      public: [pub(SUB, '1.jpg')], tables: { events: [evRow()], event_submissions: [subRow({ event_id: EV })] },
      move: (b, f, t, st) => { st.tables.event_submissions[0].state = 'approved'; return {} },
    })
    expect(await P.recoverSubmission(c, SUB)).toEqual({ status: 'notPending', state: 'approved' })
    expect(where(c, PUBLIC, pub(SUB, '1.jpg'))).toBe(true)
  })
  test('nothing in public: clean without reading the row', async () => {
    const c = makeFake({})
    expect(await P.recoverSubmission(c, SUB)).toEqual({ status: 'clean' })
    expect(c.st.selects).toHaveLength(0)
  })
  test('the sweep: a withdrawn item (state removed) that still has public files is made private; approved and row-less folders are left alone', async () => {
    const c = makeFake({
      public: [pub(SUB, '1.jpg'), pub(SUB2, '1.jpg'), pub('44444444-4444-4444-8444-444444444444', '1.jpg')],
      tables: { event_submissions: [subRow({ state: 'removed' }), subRow({ id: SUB2, state: 'approved', photos: ['u/t/1.jpg'] })] },
    })
    expect(await P.sweepLeftovers(c)).toEqual({ status: 'clean' })
    expect(where(c, PRIVATE, 'u/s/1.jpg')).toBe(true)
    expect(where(c, PUBLIC, pub(SUB2, '1.jpg'))).toBe(true)
    expect(where(c, PUBLIC, pub('44444444-4444-4444-8444-444444444444', '1.jpg'))).toBe(true)
  })
  test('the sweep does nothing normally (no row read when the folder is empty) and reports stuck when a listing fails', async () => {
    const c = makeFake({})
    expect(await P.sweepLeftovers(c)).toEqual({ status: 'clean' })
    expect(c.st.selects).toHaveLength(0)
    const c2 = makeFake({ listError: () => ({ message: 'x' }) })
    expect(await P.sweepLeftovers(c2)).toEqual({ status: 'stuck' })
  })
  test('a fix request or a removal of a pending item recovers first; stuck means no RPC', async () => {
    const c = makeFake({ public: [pub(SUB, '1.jpg')], tables: { event_submissions: [subRow()] }, move: () => ({ error: { message: 'x' } }), rpc: { request_event_fix: async () => ({ data: { author_id: 'u', n: 1 }, error: null }) } })
    const r = await A.requestFix(c, { id: SUB, version: 4, title: 'T' }, [{ field: 'venue', reason_key: 'venue_wrong' }])
    expect(r.status).toBe('stuck')
    expect(rpcs(c, 'request_event_fix')).toHaveLength(0)
    const c2 = makeFake({ public: [pub(SUB, '1.jpg')], tables: { event_submissions: [subRow()] }, move: () => ({ error: { message: 'x' } }), rpc: { remove_event: async () => ({ data: {}, error: null }) } })
    const r2 = await A.removeEvent(c2, { live: false, id: SUB, version: 4, title: 'T' }, { reason: 'spam', note: 'x' })
    expect(r2.status).toBe('stuck')
    expect(rpcs(c2, 'remove_event')).toHaveLength(0)
  })
})

describe('S2 second admin: approved between the move back and the re-read', () => {
  test('the files are published again and the approve counts as done (no push from us: the other admin decided)', async () => {
    const c = makeFake({
      private: ['u/s/1.jpg'], tables: { events: [evRow()], event_submissions: [subRow()] },
      move: (b, from, to, st) => {
        if (b === PUBLIC) { st.tables.event_submissions[0].state = 'approved'; st.tables.event_submissions[0].event_id = EV; log(st, { submission_id: SUB, action: 'approve', actor: 'other-admin' }) }
        return {}
      },
      rpc: {
        admin_event_settings: async () => ({ data: { settings: { approvals_open: true } }, error: null }),
        approve_event_submission: async () => ({ data: null, error: { message: 'NOT_PENDING' } }),
      },
    })
    const r = await A.approveSubmission(c, reviewed(shown('u/s/1.jpg')))
    expect(r.status).toBe('done')
    expect(where(c, PUBLIC, pub(SUB, '1.jpg'))).toBe(true)
    expect(mockNotify).not.toHaveBeenCalled()
  })
  test('publishLive never publishes a removed or hidden event, and a file removed meanwhile goes back', async () => {
    for (const ev of [evRow({ status: 'cancelled' }), evRow({ hidden_at: '2026-12-20T00:00:00Z' }), evRow({ removed_by_admin: true })]) {
      const c = makeFake({ private: ['u/s/1.jpg'], tables: { events: [ev], event_submissions: [subRow({ state: 'approved' })] } })
      expect((await P.publishLive(c, EV)).ok).toBe(true)
      expect(moves(c)).toHaveLength(0)
    }
    const c = makeFake({
      private: ['u/s/1.jpg'], tables: { events: [evRow()], event_submissions: [subRow({ state: 'approved' })] },
      move: (b, f, t, st) => { st.tables.events[0].status = 'cancelled'; return {} },
    })
    const r = await P.publishLive(c, EV)
    expect(r.ok).toBe(true)
    expect(where(c, PUBLIC, pub(SUB, '1.jpg'))).toBe(false)
    expect(where(c, PRIVATE, 'u/s/1.jpg')).toBe(true)
  })
  test('only the files named in events.images are published, never a superseded poster', async () => {
    const c = makeFake({ private: ['u/s/1.jpg', 'u/s/old.jpg'], tables: { events: [evRow()], event_submissions: [subRow({ state: 'approved', photos: ['u/s/1.jpg', 'u/s/old.jpg'] })] } })
    await P.publishLive(c, EV)
    expect(where(c, PUBLIC, pub(SUB, '1.jpg'))).toBe(true)
    expect(where(c, PRIVATE, 'u/s/old.jpg')).toBe(true)
    expect(where(c, PUBLIC, pub(SUB, 'old.jpg'))).toBe(false)
    noRejected(c)
  })
  test('a row that is null is never published', async () => {
    const c = makeFake({ private: ['u/s/1.jpg'] })
    expect((await P.publishLive(c, EV)).ok).toBe(true)
    expect(moves(c)).toHaveLength(0)
  })
})

describe('S3: remove and delete cover every submission of the event, superseded posters included', () => {
  const second = subRow({ id: SUB2, kind: 'edit', state: 'approved', event_id: EV, photos: ['u/t/9.jpg'] })
  const base = () => ({
    tables: { events: [evRow({ images: [url(SUB2, '9.jpg')] })], event_submissions: [subRow({ state: 'approved', event_id: EV }), second] },
    public: [pub(SUB, '1.jpg'), pub(SUB, 'old.jpg'), pub(SUB2, '9.jpg')],
  })
  test('remove: the first submission\'s public leftovers go private BEFORE remove_event', async () => {
    let atRpc = null
    const c = makeFake({ ...base(), rpc: { remove_event: async (_a, st) => { atRpc = [...st.buckets[PUBLIC]]; return { data: { author_id: 'org1', title: 'T' }, error: null } } } })
    const r = await A.removeEvent(c, { live: true, id: EV, title: 'T' }, { reason: 'spam', note: 'x' })
    expect(r.status).toBe('done')
    expect(atRpc).toEqual([])
    expect(where(c, PRIVATE, `u/${SUB}/old.jpg`)).toBe(true)
    expect(where(c, PRIVATE, 'u/t/9.jpg')).toBe(true)
    noRejected(c)
  })
  test('remove: an image with no submission row to give a private path refuses before anything moves', async () => {
    const c = makeFake({ ...base(), tables: { events: [evRow({ images: [url('55555555-5555-4555-8555-555555555555', 'z.jpg')] })], event_submissions: [] } })
    const r = await A.removeEvent(c, { live: true, id: EV, title: 'T' }, { reason: 'spam', note: 'x' })
    expect(r.status).toBe('error')
    expect(r.message).toMatch(/can’t be made private/)
    expect(moves(c)).toHaveLength(0)
    expect(rpcs(c, 'remove_event')).toHaveLength(0)
  })
  test('delete: the public paths are collected from the listing too, and nothing is erased when the collection fails', async () => {
    let atRpc = null
    const c = makeFake({ ...base(), private: ['u/s/1.jpg', 'u/t/9.jpg'], rpc: { admin_delete_event: async (_a, st) => { atRpc = [...st.buckets[PUBLIC]]; return { data: { author_id: 'u', title: 'T' }, error: null } } } })
    const r = await A.deleteEventNow(c, { id: EV, title: 'T' }, 'A person is on the poster.')
    expect(r.status).toBe('done')
    expect(atRpc).toEqual([])
    expect([...c.st.buckets[PRIVATE]]).toEqual([])
    const c2 = makeFake({ ...base(), listError: () => ({ message: 'x' }) })
    const r2 = await A.deleteEventNow(c2, { id: EV, title: 'T' }, 'A person is on the poster.')
    expect(r2.status).toBe('error')
    expect(c2.calls.filter(x => x[0] === 'remove' || x[0] === 'rpc')).toHaveLength(0)
  })
})

describe('S4: restore commits first; photos move only after', () => {
  const hiddenWorld = (rpc, extra = {}) => makeFake({ tables: { events: [evRow({ hidden_at: '2026-12-20T08:00:00Z' })], event_submissions: [subRow({ state: 'approved', event_id: EV })] }, private: ['u/s/1.jpg'], rpc: { restore_hidden_event: rpc }, ...extra })
  const restored = st => { st.tables.events[0].hidden_at = null; log(st, { event_id: EV, action: 'restore' }) }
  test('refused (still hidden): the mapped error and ZERO moves', async () => {
    const c = hiddenWorld(async () => ({ data: null, error: { message: 'NOT_EDITABLE' } }))
    const r = await A.restoreEvent(c, EV)
    expect(r).toEqual({ status: 'error', message: 'This one can no longer be changed.' })
    expect(moves(c)).toHaveLength(0)
    noRejected(c)
  })
  test('lost but committed (and mine): the photos go public, ONE push to the organiser', async () => {
    const c = hiddenWorld(async (_a, st) => { restored(st); return { data: null, error: net } }, {})
    const r = await A.restoreEvent(c, EV, { title: 'Techno' })
    expect(r).toMatchObject({ status: 'done', message: 'Restored. It’s live again.' })
    expect(where(c, PUBLIC, pub(SUB, '1.jpg'))).toBe(true)
    expect(mockNotify).toHaveBeenCalledTimes(1)
    expect(mockNotify.mock.calls[0][0]).toBe('org1')
  })
  test('restored by another admin: our error, zero moves, no push', async () => {
    const c = hiddenWorld(async (_a, st) => { restored(st); st.tables.event_review_log[0].actor = 'other'; return { data: null, error: { message: 'NOT_EDITABLE' } } })
    const r = await A.restoreEvent(c, EV)
    expect(r.status).toBe('error')
    expect(moves(c)).toHaveLength(0)
    expect(mockNotify).not.toHaveBeenCalled()
  })
  test('unreadable: unsure with a resume', async () => {
    let down = false
    const c = hiddenWorld(async (_a, st) => { restored(st); down = true; return { data: null, error: net } }, { readError: t => (down && t === 'events' ? { message: 'down' } : null) })
    const r = await A.restoreEvent(c, EV)
    expect(r.status).toBe('unsure')
    expect(moves(c)).toHaveLength(0)
    down = false
    expect((await r.resume()).status).toBe('done')
    expect(where(c, PUBLIC, pub(SUB, '1.jpg'))).toBe(true)
  })
  test('a photo move failing after the commit: stuck with a truthful line and a resume', async () => {
    let ok = false
    const c = hiddenWorld(async (_a, st) => { restored(st); return { data: { author_id: 'org1', title: 'T' }, error: null } }, { move: () => (ok ? {} : { error: { message: 'x' } }) })
    const r = await A.restoreEvent(c, EV)
    expect(r).toMatchObject({ status: 'stuck', message: 'The event is live, but some photos are not back yet. Try again.' })
    ok = true
    expect((await r.resume()).status).toBe('done')
    expect(mockNotify).toHaveBeenCalledTimes(1)
  })
})

describe('S5: pushes', () => {
  const settings = { admin_event_settings: async () => ({ data: { settings: { approvals_open: true } }, error: null }) }
  const approveRpc = (commit, by = ME) => ({ ...settings, approve_event_submission: async (_a, st) => { commit(st); log(st, { submission_id: SUB, action: 'approve', actor: by }); return { data: null, error: net } } })
  const commit = st => { st.tables.event_submissions[0].state = 'approved' }
  const w = (rpc, extra = {}) => makeFake({ private: ['u/s/1.jpg'], tables: { event_submissions: [subRow()], place_members: [{ place_id: 'pl1', user_id: 'member1' }] }, rpc, ...extra })

  test('a push that did not arrive: the line says so and stays on screen', async () => {
    mockNotify.mockImplementationOnce(async () => false)
    const c = w({ ...settings, approve_event_submission: async () => ({ data: { author_id: 'u', title: 'J' }, error: null }) })
    const r = await A.approveSubmission(c, reviewed(shown('u/s/1.jpg')))
    expect(r).toMatchObject({ status: 'done', sticky: true, message: 'Approved. It’s live now. The organiser may not have been told.' })
  })
  test('a push that throws also warns; a push that is accepted does not; no account to tell does not', async () => {
    mockNotify.mockImplementationOnce(async () => { throw new Error('x') })
    const mk = author => w({ ...settings, approve_event_submission: async () => ({ data: { author_id: author, title: 'J' }, error: null }) })
    expect((await A.approveSubmission(mk('u'), reviewed(shown('u/s/1.jpg')))).sticky).toBe(true)
    expect((await A.approveSubmission(mk('u'), reviewed(shown('u/s/1.jpg')))).sticky).toBeUndefined()
    mockNotify.mockClear()
    expect((await A.approveSubmission(mk(null), reviewed(shown('u/s/1.jpg')))).sticky).toBeUndefined()
    expect(mockNotify).not.toHaveBeenCalled()
  })
  test('a lost response that was OUR commit: exactly one push, to the author', async () => {
    const c = w(approveRpc(commit))
    const r = await A.approveSubmission(c, reviewed(shown('u/s/1.jpg')))
    expect(r).toMatchObject({ status: 'done', message: 'Approved. It’s live now.' })
    expect(mockNotify).toHaveBeenCalledTimes(1)
    expect(mockNotify.mock.calls[0][0]).toBe('u')
  })
  test('a place-owned item tells the place\'s current member, mirrored from the server', async () => {
    const c = makeFake({ private: ['u/s/1.jpg'], tables: { event_submissions: [subRow({ owner_place_id: 'pl1' })], place_members: [{ place_id: 'pl1', user_id: 'member1' }] }, rpc: approveRpc(commit) })
    await A.approveSubmission(c, reviewed(shown('u/s/1.jpg')))
    expect(mockNotify.mock.calls[0][0]).toBe('member1')
  })
  test('a lost response that was ANOTHER admin\'s commit: no push from us, no warning', async () => {
    const c = w(approveRpc(commit, 'other-admin'))
    const r = await A.approveSubmission(c, reviewed(shown('u/s/1.jpg')))
    expect(r.status).toBe('done')
    expect(r.sticky).toBeUndefined()
    expect(mockNotify).not.toHaveBeenCalled()
  })
  test('a lost response whose log cannot be read: no push, and the line warns', async () => {
    const c = w(approveRpc(commit), { readError: (t, q, st) => (t === 'event_review_log' ? { message: 'down' } : null) })
    const r = await A.approveSubmission(c, reviewed(shown('u/s/1.jpg')))
    expect(r).toMatchObject({ status: 'done', sticky: true })
    expect(mockNotify).not.toHaveBeenCalled()
  })
  test('resume never sends a second push', async () => {
    let down = false
    const c = w({ ...settings, approve_event_submission: async (_a, st) => { commit(st); log(st, { submission_id: SUB, action: 'approve' }); down = true; return { data: null, error: net } } },
      { readError: t => (down && t === 'event_submissions' ? { message: 'down' } : null) })
    const r = await A.approveSubmission(c, reviewed(shown('u/s/1.jpg')))
    expect(r.status).toBe('unsure')
    down = false
    expect((await r.resume()).status).toBe('done')
    expect((await r.resume()).status).toBe('done')
    expect(await r.retry()).toBe(true)
    expect(mockNotify).toHaveBeenCalledTimes(1)
  })
  test('fix and remove of a submission: proven by state and log, one push', async () => {
    const fix = makeFake({ tables: { event_submissions: [subRow()] }, rpc: { request_event_fix: async (_a, st) => { st.tables.event_submissions[0].state = 'needs_fix'; log(st, { submission_id: SUB, action: 'fix' }); return { data: null, error: net } } } })
    expect((await A.requestFix(fix, { id: SUB, version: 4, title: 'T' }, [{ field: 'venue', reason_key: 'venue_wrong' }])).status).toBe('done')
    expect(mockNotify).toHaveBeenCalledTimes(1)
    mockNotify.mockClear()
    const rem = makeFake({ tables: { event_submissions: [subRow()] }, rpc: { remove_event: async (_a, st) => { st.tables.event_submissions[0].state = 'removed'; log(st, { submission_id: SUB, action: 'remove' }); return { data: null, error: net } } } })
    expect((await A.removeEvent(rem, { live: false, id: SUB, version: 4, title: 'T' }, { reason: 'spam', note: 'x' })).status).toBe('done')
    expect(mockNotify).toHaveBeenCalledTimes(1)
  })
})

describe('S6: delete now, the answer is lost', () => {
  const REASON = 'A person is on the poster.'
  const world = (rpc, extra = {}) => makeFake({
    tables: { events: [evRow()], event_submissions: [subRow({ state: 'approved', event_id: EV, author_id: 'owner1' })] },
    public: [pub(SUB, '1.jpg')], private: ['u/s/1.jpg'], rpc: { admin_delete_event: rpc }, ...extra,
  })
  const deleted = (st, detail = { reason: REASON, owner_id: 'owner1' }, by = ME) => { st.tables.events.length = 0; st.tables.event_submissions.length = 0; log(st, { action: 'delete', detail, actor: by }) }
  const target = { id: EV, title: 'T' }

  test('gone after a lost answer: done, the private files are erased, ONE push to the owner', async () => {
    const c = world(async (_a, st) => { deleted(st); return { data: null, error: net } })
    const r = await A.deleteEventNow(c, target, REASON)
    expect(r.status).toBe('done')
    expect([...c.st.buckets[PRIVATE]]).toEqual([])
    expect(mockNotify).toHaveBeenCalledTimes(1)
    expect(mockNotify.mock.calls[0][0]).toBe('owner1')
  })
  test('gone, but the newest delete in the log is not proven ours (other reason, other admin, other owner): no push, and the warning says so', async () => {
    for (const [detail, by] of [[{ reason: 'Other reason entirely', owner_id: 'owner1' }, ME], [{ reason: REASON, owner_id: 'owner1' }, 'other'], [{ reason: REASON, owner_id: 'someone-else' }, ME]]) {
      mockNotify.mockClear()
      const c = world(async (_a, st) => { deleted(st, detail, by); return { data: null, error: net } })
      const r = await A.deleteEventNow(c, target, REASON)
      expect(r).toMatchObject({ status: 'done', sticky: true, pushed: false })
      expect(r.message).toBe(`Deleted. ${A.TOLD_TEXT}`)
      expect(mockNotify).not.toHaveBeenCalled()
    }
  })
  test('no owner to tell on either side: done, no push and no warning', async () => {
    const c = makeFake({
      tables: { events: [evRow()], event_submissions: [subRow({ state: 'approved', event_id: EV, author_id: null })] },
      public: [pub(SUB, '1.jpg')], private: ['u/s/1.jpg'],
      rpc: { admin_delete_event: async (_a, st) => { deleted(st, { reason: REASON, owner_id: null }); return { data: null, error: net } } },
    })
    const r = await A.deleteEventNow(c, target, REASON)
    expect(r).toMatchObject({ status: 'done', message: 'Deleted.' })
    expect(r.sticky).toBeUndefined()
    expect(mockNotify).not.toHaveBeenCalled()
  })
  test('still there: the error line, the private files are untouched', async () => {
    const c = world(async () => ({ data: null, error: { message: 'REASON_REQUIRED' } }))
    const r = await A.deleteEventNow(c, target, REASON)
    expect(r.status).toBe('error')
    expect(r.message).toMatch(/The public photos were already erased\.$/)
    expect(where(c, PRIVATE, 'u/s/1.jpg')).toBe(true)
  })
  test('unreadable: unsure, and the resume keeps the collected paths', async () => {
    let down = false
    const c = world(async (_a, st) => { deleted(st); down = true; return { data: null, error: net } }, { readError: t => (down && t === 'events' ? { message: 'down' } : null) })
    const r = await A.deleteEventNow(c, target, REASON)
    expect(r.status).toBe('unsure')
    expect(where(c, PRIVATE, 'u/s/1.jpg')).toBe(true)
    down = false
    expect((await r.resume()).status).toBe('done')
    expect([...c.st.buckets[PRIVATE]]).toEqual([])
    expect(mockNotify).toHaveBeenCalledTimes(1)
  })
  test('the private erase failing gets one more try, then done with a lasting line', async () => {
    let n = 0
    const c = world(async () => ({ data: { author_id: 'owner1', title: 'T' }, error: null }), { remove: b => (b === PRIVATE && ++n < 2 ? { message: 'x' } : null) })
    const r = await A.deleteEventNow(c, target, REASON)
    expect(r).toMatchObject({ status: 'done', message: 'Deleted.' })
    expect(n).toBe(2)
    const c2 = world(async () => ({ data: { author_id: 'owner1', title: 'T' }, error: null }), { remove: b => (b === PRIVATE ? { message: 'x' } : null) })
    const r2 = await A.deleteEventNow(c2, target, REASON)
    expect(r2).toMatchObject({ status: 'done', sticky: true, leftovers: true, message: 'Deleted. Some private photos could not be erased.' })
  })
})

describe('S1b: "Close anyway" on a stuck Remove of a live event puts the photos back', () => {
  const live = () => makeFake({ tables: { events: [evRow()], event_submissions: [subRow({ state: 'approved', event_id: EV })] }, private: ['u/s/1.jpg'] })
  test('an approved, visible event: its photos are public again', async () => {
    const c = live()
    await A.leaveLiveVisible(c, EV)
    expect(where(c, PUBLIC, pub(SUB, '1.jpg'))).toBe(true)
  })
  test('a removed event: nothing is moved', async () => {
    const c = live()
    c.st.tables.events[0].status = 'cancelled'
    await A.leaveLiveVisible(c, EV)
    expect(where(c, PUBLIC, pub(SUB, '1.jpg'))).toBe(false)
    expect(moves(c)).toHaveLength(0)
  })
})
