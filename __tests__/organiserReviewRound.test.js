// Events organiser slice 4, last fix round (admin review), against the stateful fake: A hide again after a committed Remove, B never delete a duplicate,
// C live events whose photos are hidden, D the time limit, E delete collects everything.
const mockNotify = jest.fn(async () => true)
jest.mock('../utils/adminNotify', () => ({ notifyUser: (...a) => mockNotify(...a) }))

const A = require('../utils/organiserReviewActions')
const P = require('../utils/organiserReviewPhotos')
const { makeFake, deferred, moves, rpcs, where, PRIVATE, PUBLIC } = require('./helpers/organiserFake')

const SUB = '11111111-1111-4111-8111-111111111111'
const SUB2 = '33333333-3333-4333-8333-333333333333'
const EV = '22222222-2222-4222-8222-222222222222'
const EV2 = '44444444-4444-4444-8444-444444444444'
const ME = 'admin-me'
const pub = (sub, f) => `organiser/${sub}/${f}`
const url = (sub, f) => `https://p.test/storage/v1/object/public/event-images/organiser/${sub}/${f}`
const subRow = (extra = {}) => ({ id: SUB, author_id: 'u', owner_place_id: null, event_id: null, kind: 'new', state: 'pending', version: 4, photos: ['u/s/1.jpg'], ...extra })
const evRow = (extra = {}) => ({ id: EV, title: 'Jazz', status: 'approved', source: 'organizer', images: [url(SUB, '1.jpg')], organizer_id: 'org1', hidden_at: null, removed_by_admin: false,
  start_date: new Date(Date.now() + 5 * 864e5).toISOString(), end_date: null, ...extra })
const log = (st, row) => st.tables.event_review_log.push({ id: st.tables.event_review_log.length + 1, event_id: null, submission_id: null, actor: ME, detail: {}, ...row })
const shown = (...paths) => paths.map(path => ({ path, status: 'ok', uri: 'data:image/jpeg;base64,AA', etag: 'abc' }))
const reviewed = (photos, extra = {}) => ({ id: SUB, version: 4, kind: 'new', title: 'Jazz Night', photos, ...extra })
const net = { message: 'Network request failed' }
const privateFiles = c => [...c.st.buckets[PRIVATE]]
const publicFiles = c => [...c.st.buckets[PUBLIC]]
const tick = (ms = 80) => new Promise(r => setTimeout(r, ms))
const LIMIT = { limitMs: 30 }

beforeEach(() => { mockNotify.mockReset(); mockNotify.mockImplementation(async () => true); A.resetPendingDeletes() })

describe('A: hide again after a committed Remove', () => {
  const form = { reason: 'spam', note: 'Again.' }
  const target = { live: true, id: EV, title: 'Techno' }
  // admin 2 approves an edit of the event (its file goes public) BETWEEN our hide and our commit; the edit row names the event only from then on
  const adminTwoApproves = st => {
    st.buckets[PRIVATE].delete('u2/s2/2.jpg'); st.buckets[PUBLIC].add(pub(SUB2, '2.jpg'))
    Object.assign(st.tables.event_submissions[1], { state: 'approved', event_id: EV })
    st.tables.events[0].images.push(url(SUB2, '2.jpg'))
  }
  const removed = st => { st.tables.events[0].status = 'cancelled'; st.tables.events[0].removed_by_admin = true; log(st, { event_id: EV, action: 'remove' }) }
  const world = (rpc, extra = {}) => makeFake({
    tables: { events: [evRow()], event_submissions: [subRow({ state: 'approved', event_id: EV }), subRow({ id: SUB2, kind: 'edit', author_id: 'u2', photos: ['u2/s2/2.jpg'], event_id: null })] },
    public: [pub(SUB, '1.jpg')], private: ['u2/s2/2.jpg'], rpc: { remove_event: rpc }, ...extra,
  })

  test('A1 success path: an edit approved between our hide and our commit is hidden again, one remove_event, one push', async () => {
    const c = world(async (_a, st) => { adminTwoApproves(st); removed(st); return { data: { author_id: 'org1' }, error: null } })
    const r = await A.removeEvent(c, target, form)
    expect(r).toMatchObject({ status: 'done', message: 'Removed.' })
    expect(publicFiles(c)).toEqual([])
    expect(privateFiles(c).sort()).toEqual(['u/s/1.jpg', 'u2/s2/2.jpg'])
    expect(rpcs(c, 'remove_event')).toHaveLength(1)
    expect(mockNotify).toHaveBeenCalledTimes(1)
  })
  test('A2 lost-answer path: the same, found through the cancelled status and the log; still one push', async () => {
    const c = world(async (_a, st) => { adminTwoApproves(st); removed(st); return { data: null, error: net } })
    const r = await A.removeEvent(c, target, form)
    expect(r).toMatchObject({ status: 'done', message: 'Removed.' })
    expect(publicFiles(c)).toEqual([])
    expect(rpcs(c, 'remove_event')).toHaveLength(1)
    expect(mockNotify).toHaveBeenCalledTimes(1)
  })
  test('A3 cancelled by the organiser (no removal of ours in the log): hidden again as well, a done notice, no push', async () => {
    const c = world(async (_a, st) => { adminTwoApproves(st); st.tables.events[0].status = 'cancelled'; return { data: null, error: { message: 'NOT_EDITABLE' } } })
    const r = await A.removeEvent(c, target, form)
    expect(r).toEqual({ status: 'done', message: A.OFF_ADA_TEXT, pushed: true })
    expect(publicFiles(c)).toEqual([])
    expect(mockNotify).not.toHaveBeenCalled()
  })
  test('A4 hiding fails after the commit: stuck with the "may still be public" line; the resume ONLY hides, never resends, and ends with the told warning', async () => {
    let bad = false
    mockNotify.mockImplementation(async () => false)
    const c = world(async (_a, st) => { adminTwoApproves(st); removed(st); bad = true; return { data: { author_id: 'org1' }, error: null } },
      { move: (b) => (bad && b === PUBLIC ? { error: { message: 'x' } } : {}) })
    const r = await A.removeEvent(c, target, form)
    expect(r).toMatchObject({ status: 'stuck', message: 'Photos may still be public. Try again.' })
    expect(where(c, PUBLIC, pub(SUB2, '2.jpg'))).toBe(true)
    bad = false
    const r2 = await r.resume()
    expect(r2).toMatchObject({ status: 'done', sticky: true, message: `Removed. ${A.TOLD_TEXT}` })
    expect(publicFiles(c)).toEqual([])
    expect(rpcs(c, 'remove_event')).toHaveLength(1)
    expect(mockNotify).toHaveBeenCalledTimes(1)
  })
  test('A5 the sweep hides an approved edit of a cancelled event and leaves the approved edit of a live one alone', async () => {
    const c = makeFake({
      tables: { events: [evRow({ status: 'cancelled' }), evRow({ id: EV2 })],
        event_submissions: [subRow({ state: 'approved', event_id: EV }), subRow({ id: SUB2, kind: 'edit', author_id: 'u2', photos: ['u2/s2/2.jpg'], state: 'approved', event_id: EV2 })] },
      public: [pub(SUB, '1.jpg'), pub(SUB2, '2.jpg')],
    })
    expect(await P.sweepLeftovers(c)).toEqual({ status: 'clean' })
    expect(where(c, PUBLIC, pub(SUB, '1.jpg'))).toBe(false)
    expect(where(c, PRIVATE, 'u/s/1.jpg')).toBe(true)
    expect(where(c, PUBLIC, pub(SUB2, '2.jpg'))).toBe(true)
  })
  test('A6 the sweep re-reads the status right before hiding: an event that is no longer cancelled is left alone', async () => {
    let reads = 0
    const c = makeFake({
      tables: { events: [evRow({ status: 'cancelled' })], event_submissions: [subRow({ state: 'approved', event_id: EV })] }, public: [pub(SUB, '1.jpg')],
      readError: (t, q, st) => { if (t === 'events' && ++reads === 2) st.tables.events[0].status = 'approved'; return null },
    })
    expect(await P.sweepLeftovers(c)).toEqual({ status: 'clean' })
    expect(reads).toBeGreaterThanOrEqual(2)
    expect(where(c, PUBLIC, pub(SUB, '1.jpg'))).toBe(true)
  })
  test('A7 rows that cannot be read are left alone (never hide a live event), and the sweep says it is stuck', async () => {
    const c = makeFake({
      tables: { events: [evRow({ status: 'cancelled' })], event_submissions: [subRow({ state: 'approved', event_id: EV })] }, public: [pub(SUB, '1.jpg')],
      readError: t => (t === 'events' ? { message: 'down' } : null),
    })
    expect((await P.sweepLeftovers(c)).status).toBe('stuck')
    expect(where(c, PUBLIC, pub(SUB, '1.jpg'))).toBe(true)
  })
})

describe('B: hideSubmission never deletes', () => {
  const sub = { id: SUB, author_id: 'u', photos: ['u/s/1.jpg'] }
  test('B1 the file is in BOTH buckets: nothing is removed, the public copy is parked in private, two private copies', async () => {
    const c = makeFake({ public: [pub(SUB, '1.jpg')], private: ['u/s/1.jpg'] })
    const r = await P.hideSubmission(c, sub)
    expect(r.ok).toBe(true)
    expect(c.calls.filter(x => x[0] === 'remove')).toHaveLength(0)
    expect(publicFiles(c)).toEqual([])
    expect(privateFiles(c)).toHaveLength(2)
    expect(privateFiles(c).filter(p => new RegExp(`^superseded/${SUB}/\\d+-1\\.jpg$`).test(p))).toHaveLength(1)
    expect(where(c, PRIVATE, 'u/s/1.jpg')).toBe(true)
  })
  test('B2 two parks in the same millisecond do not collide (a counter)', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1000)
    const c = makeFake({ public: [pub(SUB, '1.jpg')], private: ['u/s/1.jpg'] })
    expect((await P.hideSubmission(c, sub)).ok).toBe(true)
    c.st.buckets[PUBLIC].add(pub(SUB, '1.jpg'))
    expect((await P.hideSubmission(c, sub)).ok).toBe(true)
    now.mockRestore()
    expect(privateFiles(c).sort()).toEqual([`superseded/${SUB}/1000-1-1.jpg`, `superseded/${SUB}/1000-1.jpg`, 'u/s/1.jpg'])
  })
  test('B3 the only-copy race: another admin moved the normal private file meanwhile, so the parked copy goes back to the normal path', async () => {
    const c = makeFake({ public: [pub(SUB, '1.jpg')], private: ['u/s/1.jpg'],
      move: (b, from, to, st) => { if (b === PUBLIC && to.startsWith('superseded/')) st.buckets[PRIVATE].delete('u/s/1.jpg'); return {} } })
    const r = await P.hideSubmission(c, sub)
    expect(r.ok).toBe(true)
    expect(privateFiles(c)).toEqual(['u/s/1.jpg'])
    expect(publicFiles(c)).toEqual([])
  })
  test('B4 the only-copy race, and the move back is refused: not ok', async () => {
    const c = makeFake({ public: [pub(SUB, '1.jpg')], private: ['u/s/1.jpg'],
      move: (b, from, to, st) => {
        if (b === PUBLIC && to.startsWith('superseded/')) st.buckets[PRIVATE].delete('u/s/1.jpg')
        if (b === PRIVATE && from.startsWith('superseded/')) return { error: { message: 'x' } }
        return {}
      } })
    expect((await P.hideSubmission(c, sub)).ok).toBe(false)
  })
  test('B5 the fake refuses what the admin policies refuse: private -> public only under organiser/, public -> private any path', async () => {
    const c = makeFake({ private: ['a/b/1.jpg'], public: [pub(SUB, '2.jpg')] })
    expect(await P.moveOne(c, PRIVATE, PUBLIC, 'a/b/1.jpg', 'elsewhere/1.jpg')).toBe(false)
    expect(await P.moveOne(c, PRIVATE, PUBLIC, 'a/b/1.jpg', pub(SUB, '1.jpg'))).toBe(true)
    expect(await P.moveOne(c, PUBLIC, PRIVATE, pub(SUB, '2.jpg'), 'any/where/2.jpg')).toBe(true)
    expect(await P.moveOne(c, PRIVATE, PRIVATE, 'any/where/2.jpg', 'x/2.jpg')).toBe(true)
  })
})

describe('C: live events whose photos are hidden', () => {
  const NOW = new Date()
  const world = (evs, extra = {}) => makeFake({
    tables: { events: evs, event_submissions: [subRow({ state: 'approved', event_id: EV })] }, private: ['u/s/1.jpg'], ...extra,
  })
  test('C1 a live event whose named photo sits in private only is found', async () => {
    expect(await P.findHiddenLive(world([evRow()]), NOW)).toEqual([{ id: EV, title: 'Jazz' }])
  })
  test('C2 not shown for a removed, cancelled, report-hidden or past one, nor when the photo is public', async () => {
    for (const ev of [evRow({ removed_by_admin: true }), evRow({ status: 'cancelled' }), evRow({ hidden_at: '2026-12-20T08:00:00Z' }),
      evRow({ start_date: new Date(Date.now() - 5 * 864e5).toISOString(), end_date: new Date(Date.now() - 4 * 864e5).toISOString() })]) {
      expect(await P.findHiddenLive(world([ev]), NOW)).toEqual([])
    }
    const c = world([evRow()], { public: [pub(SUB, '1.jpg')] })
    c.st.buckets[PRIVATE].clear()
    expect(await P.findHiddenLive(c, NOW)).toEqual([])
  })
  test('C3 unreadable flags show nothing; a read failure on one event skips only that event', async () => {
    const down = world([evRow()], { rpc: { admin_event_flags: async () => ({ data: null, error: { message: 'x' } }) } })
    expect(await P.findHiddenLive(down, NOW)).toEqual([])
    const two = makeFake({
      tables: { events: [evRow(), evRow({ id: EV2, images: [url(SUB2, '2.jpg')] })],
        event_submissions: [subRow({ state: 'approved', event_id: EV }), subRow({ id: SUB2, author_id: 'u2', photos: ['u2/s2/2.jpg'], state: 'approved', event_id: EV2 })] },
      private: ['u/s/1.jpg', 'u2/s2/2.jpg'], listError: (b, dir) => (dir === `organiser/${SUB}` ? { message: 'x' } : null),
    })
    expect(await P.findHiddenLive(two, NOW)).toEqual([{ id: EV2, title: 'Jazz' }])
  })
  test('C4 bringPhotosBack publishes the photos of a live event', async () => {
    const c = world([evRow()])
    expect(await A.bringPhotosBack(c, EV)).toMatchObject({ status: 'done', message: 'The photos are back.' })
    expect(where(c, PUBLIC, pub(SUB, '1.jpg'))).toBe(true)
  })
  test('C5 the status changed right before the tap: refused, nothing published', async () => {
    const c = world([evRow({ status: 'cancelled' })])
    expect(await A.bringPhotosBack(c, EV)).toEqual({ status: 'notLive', message: 'This event is no longer live. Nothing was changed.' })
    expect(moves(c)).toHaveLength(0)
    const h = world([evRow({ hidden_at: '2026-12-20T08:00:00Z' })])
    expect((await A.bringPhotosBack(h, EV)).status).toBe('notLive')
    expect(moves(h)).toHaveLength(0)
  })
  test('C6 the status changes between the checks and the moves: publishLive reads it again and publishes nothing', async () => {
    let flip = false
    const c = world([evRow()], { listError: (b, dir, st) => { if (flip && b === PUBLIC) st.tables.events[0].status = 'cancelled'; return null } })
    flip = true
    const r = await A.bringPhotosBack(c, EV)
    expect(r.status).toBe('notLive')
    expect(moves(c)).toHaveLength(0)
  })
  test('C7 a photo that cannot move: "still hidden", with the line to try again', async () => {
    const c = world([evRow()], { move: () => ({ error: { message: 'x' } }) })
    expect(await A.bringPhotosBack(c, EV)).toEqual({ status: 'error', message: 'Some photos are still hidden. Try again.' })
  })
})

describe('D: the time limit', () => {
  const settings = { admin_event_settings: async () => ({ data: { settings: { approvals_open: true } }, error: null }) }
  const commit = st => { st.tables.event_submissions[0].state = 'approved' }
  const w = (rpc, extra = {}) => makeFake({ private: ['u/s/1.jpg'], tables: { event_submissions: [subRow()] }, rpc: { ...settings, ...rpc }, ...extra })
  const ok = () => reviewed(shown('u/s/1.jpg'))

  test('D1 hang before the RPC: unsure at the limit, the resume re-reads, nothing was sent, the late answer changes nothing, and the error line lets the admin start over', async () => {
    const d = deferred()
    const c = w({ admin_event_settings: async () => { await d.promise; return { data: { settings: { approvals_open: true } }, error: null } } })
    const r = await A.approveSubmission(c, ok(), LIMIT)
    expect(r.status).toBe('unsure')
    const r2 = await r.resume()
    expect(r2).toEqual({ status: 'error', message: 'No connection. Try again.' })
    d.resolve()
    await tick()
    expect(rpcs(c, 'approve_event_submission')).toHaveLength(0)
    expect(moves(c)).toHaveLength(0)
    expect(mockNotify).not.toHaveBeenCalled()
  })
  test('D2 the RPC committed but its answer hangs: the resume proves it from the log, ONE push; the late answer sends nothing and changes no message', async () => {
    const d = deferred()
    const c = w({ approve_event_submission: async (_a, st) => { commit(st); log(st, { submission_id: SUB, action: 'approve' }); await d.promise; return { data: { author_id: 'u', title: 'J' }, error: null } } })
    const r = await A.approveSubmission(c, ok(), LIMIT)
    expect(r.status).toBe('unsure')
    const r2 = await r.resume()
    expect(r2).toMatchObject({ status: 'done', message: 'Approved. It’s live now.' })
    expect(mockNotify).toHaveBeenCalledTimes(1)
    d.resolve()
    await tick()
    expect(mockNotify).toHaveBeenCalledTimes(1)
    expect(r2.message).toBe('Approved. It’s live now.')
  })
  test('D3 a second tap whose server call answers NOT_PENDING because the first one landed late: done, exactly one push (log proof)', async () => {
    const d = deferred()
    let n = 0
    const c = w({ approve_event_submission: async (_a, st) => {
      if (++n === 1) { await d.promise; return { data: { author_id: 'u', title: 'J' }, error: null } }
      commit(st); log(st, { submission_id: SUB, action: 'approve' }); return { data: null, error: { message: 'NOT_PENDING' } }
    } })
    const r = await A.approveSubmission(c, ok(), LIMIT)
    expect(r.status).toBe('unsure')
    expect((await r.resume()).status).toBe('error')
    const second = await A.approveSubmission(c, ok(), LIMIT)
    expect(second).toMatchObject({ status: 'done', message: 'Approved. It’s live now.' })
    expect(mockNotify).toHaveBeenCalledTimes(1)
    d.resolve()
    await tick()
    expect(mockNotify).toHaveBeenCalledTimes(1)
  })
  test('D4 the push hangs: unsure; the resume does not send it again and says the organiser may not have been told', async () => {
    const d = deferred()
    mockNotify.mockImplementation(() => d.promise)
    const c = w({ approve_event_submission: async (_a, st) => { commit(st); log(st, { submission_id: SUB, action: 'approve' }); return { data: { author_id: 'u', title: 'J' }, error: null } } })
    const r = await A.approveSubmission(c, ok(), LIMIT)
    expect(r.status).toBe('unsure')
    const r2 = await r.resume()
    expect(r2).toMatchObject({ status: 'done', sticky: true, message: `Approved. It’s live now. ${A.TOLD_TEXT}` })
    expect(mockNotify).toHaveBeenCalledTimes(1)
    d.resolve(true)
    await tick()
    expect(mockNotify).toHaveBeenCalledTimes(1)
  })
  test('D5 a hung sweep gives up at the limit (its flag can be released) and does not block the next one', async () => {
    const d = deferred()
    let first = true
    const c = makeFake({ tables: { event_submissions: [subRow({ state: 'removed' })] }, public: [pub(SUB, '1.jpg')],
      listError: async (b, dir) => { if (first && dir === 'organiser') { first = false; await d.promise } return null } })
    expect(await P.sweepLeftovers(c, LIMIT)).toEqual({ status: 'stuck' })
    expect(await P.sweepLeftovers(c, LIMIT)).toEqual({ status: 'clean' })
    expect(where(c, PUBLIC, pub(SUB, '1.jpg'))).toBe(false)
    d.resolve()
  })
  test('D6 a hung open check and a hung finder answer at the limit', async () => {
    const d = deferred()
    const c = makeFake({ tables: { events: [evRow()], event_submissions: [subRow()] }, listError: async () => { await d.promise; return null } })
    const r = await P.openCheck(c, { id: SUB }, LIMIT)
    expect(r).toMatchObject({ status: 'stuck', message: 'Photos may still be public. Try again.' })
    expect(typeof r.resume).toBe('function')
    expect(await P.findHiddenLive(c, new Date(), LIMIT)).toEqual([])
    d.resolve()
  })
  test('D7 delete: the RPC hangs after it committed; a second tap finds the event gone, still erases the collected private files, ends done with one push', async () => {
    const d = deferred()
    const REASON = 'A person is on the poster.'
    const c = makeFake({
      tables: { events: [evRow()], event_submissions: [subRow({ state: 'approved', event_id: EV, author_id: 'owner1' })] },
      public: [pub(SUB, '1.jpg')], private: ['u/s/1.jpg'],
      rpc: { admin_delete_event: async (_a, st) => {
        st.tables.events.length = 0; st.tables.event_submissions.length = 0; log(st, { action: 'delete', detail: { reason: REASON, owner_id: 'owner1' } })
        await d.promise; return { data: { author_id: 'owner1' }, error: null }
      } },
    })
    const r = await A.deleteEventNow(c, { id: EV, title: 'T' }, REASON, LIMIT)
    expect(r.status).toBe('unsure')
    expect(where(c, PRIVATE, 'u/s/1.jpg')).toBe(true)
    const second = await A.deleteEventNow(c, { id: EV, title: 'T' }, REASON, LIMIT)
    expect(second).toMatchObject({ status: 'done', message: 'Deleted.' })
    expect(privateFiles(c)).toEqual([])
    expect(mockNotify).toHaveBeenCalledTimes(1)
    d.resolve()
    await tick()
    expect(mockNotify).toHaveBeenCalledTimes(1)
    // the entry is cleared once erased: a third tap has nothing left to finish
    expect(await A.deleteEventNow(c, { id: EV, title: 'T' }, REASON, LIMIT)).toEqual({ status: 'error', message: 'This event was not found. It may be gone already.' })
  })
  test('D8 delete: the resume keeps the collected paths; "already erased" is said only when the erase was attempted', async () => {
    const d = deferred()
    const mk = (pubFiles, rpc, images) => makeFake({
      tables: { events: [evRow(images ? { images } : {})], event_submissions: [subRow({ state: 'approved', event_id: EV, author_id: 'owner1' })] },
      public: pubFiles, private: ['u/s/1.jpg'], rpc: { admin_delete_event: rpc },
    })
    const REASON = 'A person is on the poster.'
    const hung = mk([pub(SUB, '1.jpg')], async () => { await d.promise; return { data: null, error: net } })
    const r = await A.deleteEventNow(hung, { id: EV, title: 'T' }, REASON, LIMIT)
    expect(r.status).toBe('unsure')
    const r2 = await r.resume()
    expect(r2).toEqual({ status: 'error', message: 'No connection. Try again. The public photos were already erased.' })
    expect(where(hung, PRIVATE, 'u/s/1.jpg')).toBe(true)
    const none = mk([], async () => ({ data: null, error: { message: 'REASON_REQUIRED' } }), [])   // nothing public to erase: nothing attempted
    const r3 = await A.deleteEventNow(none, { id: EV, title: 'T' }, REASON)
    expect(r3.message).not.toMatch(/already erased/)
    d.resolve()
  })
  // a resume that itself sends the RPC and then hits the limit settles from the server; it never sends the RPC a second time
  describe('D9 the resume of a stuck attempt never resends', () => {
    const ITEMS = [{ field: 'title', note: 'Fix it.' }]
    const form = { reason: 'spam', note: 'No.' }
    const run = async ({ start, rpcName, commitRpc, world }) => {
      const d = deferred()
      let bad = true
      const c = world({ rpc: { [rpcName]: async (_a, st) => { commitRpc(st); await d.promise; return { data: { author_id: 'u' }, error: null } } },
        move: () => (bad ? { error: { message: 'x' } } : {}) })
      const r = await start(c)
      expect(r).toMatchObject({ status: 'stuck' })
      expect(rpcs(c, rpcName)).toHaveLength(0)
      bad = false
      const r2 = await r.resume()
      expect(r2.status).toBe('unsure')
      const r3 = await r2.resume()
      expect(rpcs(c, rpcName)).toHaveLength(1)
      expect(r3).toMatchObject({ status: 'done' })
      expect(mockNotify).toHaveBeenCalledTimes(1)
      d.resolve()
      await tick()
      expect(rpcs(c, rpcName)).toHaveLength(1)
      expect(mockNotify).toHaveBeenCalledTimes(1)
      return r3
    }
    test('D9a fix', async () => {
      const r3 = await run({
        rpcName: 'request_event_fix',
        world: x => makeFake({ public: [pub(SUB, '1.jpg')], tables: { event_submissions: [subRow()] }, ...x }),
        start: c => A.requestFix(c, reviewed(shown('u/s/1.jpg')), ITEMS, LIMIT),
        commitRpc: st => { st.tables.event_submissions[0].state = 'needs_fix'; log(st, { submission_id: SUB, action: 'fix' }) },
      })
      expect(r3.message).toBe('Sent to the organiser.')
    })
    test('D9b remove a live event', async () => {
      const r3 = await run({
        rpcName: 'remove_event',
        world: x => makeFake({ public: [pub(SUB, '1.jpg')], tables: { events: [evRow()], event_submissions: [subRow({ state: 'approved', event_id: EV })] }, ...x }),
        start: c => A.removeEvent(c, { live: true, id: EV, title: 'Techno' }, form, LIMIT),
        commitRpc: st => { st.tables.events[0].status = 'cancelled'; st.tables.events[0].removed_by_admin = true; log(st, { event_id: EV, action: 'remove' }) },
      })
      expect(r3.message).toBe('Removed.')
    })
    test('D9c remove a pending submission', async () => {
      const r3 = await run({
        rpcName: 'remove_event',
        world: x => makeFake({ public: [pub(SUB, '1.jpg')], tables: { event_submissions: [subRow()] }, ...x }),
        start: c => A.removeEvent(c, { live: false, id: SUB, version: 4, title: 'Techno' }, form, LIMIT),
        commitRpc: st => { st.tables.event_submissions[0].state = 'removed'; log(st, { submission_id: SUB, action: 'remove' }) },
      })
      expect(r3.message).toBe('Removed.')
    })
  })
})

describe('E: delete collects everything private', () => {
  const REASON = 'A person is on the poster.'
  const world = (extra = {}, rpc) => makeFake({
    tables: { events: [evRow()], event_submissions: [subRow({ state: 'approved', event_id: EV, author_id: 'owner1' })] },
    public: [pub(SUB, '1.jpg')], private: ['u/s/1.jpg', `owner1/${SUB}/extra.jpg`, `superseded/${SUB}/123-1.jpg`],
    rpc: { admin_delete_event: rpc ?? (async () => ({ data: { author_id: 'owner1' }, error: null })) }, ...extra,
  })
  test('E1 files that are not in photos and the superseded copies are erased, collected before anything went', async () => {
    const c = world()
    const r = await A.deleteEventNow(c, { id: EV, title: 'T' }, REASON)
    expect(r).toMatchObject({ status: 'done', message: 'Deleted.' })
    expect(privateFiles(c)).toEqual([])
    expect(publicFiles(c)).toEqual([])
  })
  test('E2 a file that arrived while the RPC ran is found by the second listing and erased', async () => {
    const c = world({}, async (_a, st) => { st.buckets[PRIVATE].add(`owner1/${SUB}/late.jpg`); return { data: { author_id: 'owner1' }, error: null } })
    expect((await A.deleteEventNow(c, { id: EV, title: 'T' }, REASON)).status).toBe('done')
    expect(privateFiles(c)).toEqual([])
  })
  test('E3 a listing that fails after the RPC is counted in the leftovers line', async () => {
    let after = false
    const c = world({ listError: (b) => (after && b === PRIVATE ? { message: 'x' } : null) }, async () => { after = true; return { data: { author_id: 'owner1' }, error: null } })
    const r = await A.deleteEventNow(c, { id: EV, title: 'T' }, REASON)
    expect(r).toMatchObject({ status: 'done', sticky: true, leftovers: true, message: 'Deleted. Some private photos could not be erased.' })
  })
  test('E4 a failed collection erases nothing and sends nothing', async () => {
    const c = world({ listError: (b) => (b === PRIVATE ? { message: 'x' } : null) })
    expect((await A.deleteEventNow(c, { id: EV, title: 'T' }, REASON)).status).toBe('error')
    expect(c.calls.filter(x => x[0] === 'remove')).toHaveLength(0)
    expect(rpcs(c, 'admin_delete_event')).toHaveLength(0)
  })
})

describe('close anyway: the notice comes from a fresh read', () => {
  const live = (extra = {}) => makeFake({ tables: { events: [evRow(extra)], event_submissions: [subRow({ state: 'approved', event_id: EV })] }, private: ['u/s/1.jpg'] })
  test('a live event that is approved and not hidden: photos put back, "Nothing was removed. The event is live."', async () => {
    const c = live()
    expect(await A.closeAnywayNotice(c, { live: true, id: EV })).toEqual({ message: 'Nothing was removed. The event is live.' })
    expect(where(c, PUBLIC, pub(SUB, '1.jpg'))).toBe(true)
  })
  test('removed, hidden, a submission or a Delete: "We couldn’t confirm the result. Check the list."', async () => {
    for (const [c, t] of [[live({ status: 'cancelled' }), { live: true, id: EV }], [live({ hidden_at: '2026-12-20T08:00:00Z' }), { live: true, id: EV }], [live(), { live: false }], [live(), { live: true, id: EV, noPublish: true }]]) {
      expect(await A.closeAnywayNotice(c, t)).toEqual({ message: 'We couldn’t confirm the result. Check the list.' })
    }
  })
  test('its own limit: a hung read gives the same "couldn’t confirm" line', async () => {
    const d = deferred()
    const c = makeFake({ tables: { events: [evRow()], event_submissions: [subRow()] }, listError: async () => { await d.promise; return null } })
    expect(await A.closeAnywayNotice(c, { live: true, id: EV }, LIMIT)).toEqual({ message: 'We couldn’t confirm the result. Check the list.' })
    d.resolve()
  })
})
