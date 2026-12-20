// Events organiser slice 4: the admin decisions and the photo safety (C2 a, b, c) against a fake supabase client.
const mockNotify = jest.fn(async () => {})
jest.mock('../utils/adminNotify', () => ({ notifyUser: (...a) => mockNotify(...a) }))

const A = require('../utils/organiserReviewActions')
const P = require('../utils/organiserReviewPhotos')

const SUB = '11111111-1111-4111-8111-111111111111'
const EV = '22222222-2222-4222-8222-222222222222'

// A fake client that records every storage and rpc call, in order.
function makeClient(o = {}) {
  const calls = []
  const rows = o.tables ?? {}
  const chain = table => {
    const api = {
      select: () => api, eq: () => api, in: () => api,
      maybeSingle: async () => ({ data: typeof rows[table] === 'function' ? rows[table]() : (rows[table] ?? null), error: o.readError ?? null }),
      then: res => res({ data: typeof rows[table] === 'function' ? rows[table]() : (rows[table] ?? []), error: null }),
    }
    return api
  }
  const client = {
    calls,
    rpc: async (name, args) => { calls.push(['rpc', name, args]); return o.rpc?.[name] ? o.rpc[name](args) : { data: null, error: null } },
    from: table => chain(table),
    storage: {
      from: bucket => ({
        move: async (from, to, opts) => { calls.push(['move', bucket, from, to, opts?.destinationBucket]); return o.move ? o.move(bucket, from, to) : { data: {}, error: null } },
        remove: async paths => { calls.push(['remove', bucket, paths]); return o.remove ? o.remove(bucket, paths) : { data: [], error: null } },
        list: async (dir, opts) => { calls.push(['list', bucket, dir]); return { data: o.list ? o.list(bucket, dir, opts) : [], error: null } },
        createSignedUrl: async path => ({ data: { signedUrl: `https://signed.test/${path}` }, error: null }),
      }),
    },
  }
  return client
}
const moves = c => c.calls.filter(x => x[0] === 'move')
const rpcs = (c, name) => c.calls.filter(x => x[0] === 'rpc' && x[1] === name)
const open = v => ({ admin_event_settings: async () => ({ data: { settings: { approvals_open: v } }, error: null }) })
const shown = (...paths) => paths.map(path => ({ path, status: 'ok', uri: 'data:image/jpeg;base64,AA', etag: 'abc' }))
const reviewed = (photos, extra = {}) => ({ id: SUB, version: 4, kind: 'new', title: 'Jazz Night', photos, ...extra })

beforeEach(() => mockNotify.mockClear())

describe('C2(a): the lock is read before any photo moves', () => {
  test('approvals locked: zero storage calls, no approve RPC, a plain line', async () => {
    const c = makeClient({ rpc: open(false) })
    const r = await A.approveSubmission(c, reviewed(shown('u/s/1.jpg', 'u/s/2.jpg')))
    expect(r).toEqual({ status: 'locked', message: 'Approvals are locked for now. Nothing was moved.' })
    expect(moves(c)).toHaveLength(0)
    expect(c.calls.filter(x => x[0] === 'remove' || x[0] === 'list')).toHaveLength(0)
    expect(rpcs(c, 'approve_event_submission')).toHaveLength(0)
    expect(mockNotify).not.toHaveBeenCalled()
  })
  test('settings that cannot be read are never read as open', async () => {
    const c = makeClient({ rpc: { admin_event_settings: async () => ({ data: null, error: { message: 'boom' } }) } })
    const r = await A.approveSubmission(c, reviewed(shown('u/s/1.jpg')))
    expect(r.status).toBe('error')
    expect(moves(c)).toHaveLength(0)
  })
})

describe('C2(b): what is approved is what was shown', () => {
  const fakeFetch = etag => async () => ({ ok: true, headers: { get: k => (k === 'etag' ? etag : null) }, blob: async () => 'BYTES' })
  const deps = etag => ({ fetch: fakeFetch(etag), toDataUri: async () => 'data:image/jpeg;base64,QQ' })
  const item = { photos: ['u/s/1.jpg', 'https://x.test/storage/v1/object/public/event-images/organiser/a/b.jpg'], private_object_etags: ['"abc"'] }

  test('normEtag strips W/ and quotes', () => {
    expect(P.normEtag('W/"abc"')).toBe('abc')
    expect(P.normEtag('"abc"')).toBe('abc')
    expect(P.normEtag(null)).toBe('')
  })
  test('a tag that differs from the recorded one: the photo is unchecked, no move, no RPC', async () => {
    const c = makeClient({ rpc: open(true) })
    const photos = await P.loadReviewPhotos(c, item, deps('"other"'))
    expect(photos[0].status).toBe('unchecked')
    expect(photos[1].status).toBe('kept')
    const r = await A.approveSubmission(c, reviewed(photos))
    expect(r).toEqual({ status: 'unchecked', message: 'Couldn’t check this photo. Look again.' })
    expect(moves(c)).toHaveLength(0)
    expect(rpcs(c, 'approve_event_submission')).toHaveLength(0)
  })
  test('a missing header fails closed too', async () => {
    const c = makeClient({})
    const photos = await P.loadReviewPhotos(c, item, deps(null))
    expect(photos[0].status).toBe('unchecked')
  })
  test('the same tag (weak or quoted) proceeds: moved to the public path, approve sent with the shown version', async () => {
    const c = makeClient({ rpc: { ...open(true), approve_event_submission: async () => ({ data: { author_id: 'a1', kind: 'approved', title: 'Jazz Night' }, error: null }) } })
    const photos = await P.loadReviewPhotos(c, item, deps('W/"abc"'))
    expect(photos[0].status).toBe('ok')
    const r = await A.approveSubmission(c, reviewed(photos))
    expect(r.status).toBe('done')
    expect(moves(c)).toEqual([['move', 'event-submissions', 'u/s/1.jpg', `organiser/${SUB}/1.jpg`, 'event-images']])
    expect(rpcs(c, 'approve_event_submission')[0][2]).toEqual({ p_id: SUB, p_version: 4 })
    expect(mockNotify).toHaveBeenCalledWith('a1', 'evOrgPushApprovedTitle', 'evOrgPushApprovedBody', { event: 'Jazz Night', n: undefined })
  })
  test('an edit uses the change-approved push; no recipient means no push', async () => {
    const c = makeClient({ rpc: { ...open(true), approve_event_submission: async () => ({ data: { author_id: 'a1', kind: 'approved', title: 'T' }, error: null }) } })
    await A.approveSubmission(c, reviewed([], { kind: 'edit' }))
    expect(mockNotify.mock.calls[0].slice(1, 3)).toEqual(['evOrgPushEditApprovedTitle', 'evOrgPushEditApprovedBody'])
    mockNotify.mockClear()
    const c2 = makeClient({ rpc: { ...open(true), approve_event_submission: async () => ({ data: { author_id: null, kind: 'approved', title: 'T' }, error: null }) } })
    const r = await A.approveSubmission(c2, reviewed([]))
    expect(r.status).toBe('done')
    expect(mockNotify).not.toHaveBeenCalled()
  })
})

describe('C2(c): photos never stay public after a refusal', () => {
  test('refused approve (event still pending): every moved file goes back to its private path', async () => {
    const c = makeClient({
      rpc: { ...open(true), approve_event_submission: async () => ({ data: null, error: { message: 'PHOTO_CHANGED' } }) },
      tables: { event_submissions: { state: 'pending' } },
    })
    const r = await A.approveSubmission(c, reviewed(shown('u/s/1.jpg', 'u/s/2.jpg')))
    expect(r).toEqual({ status: 'error', message: 'A photo changed after it was sent. Look again.' })
    const m = moves(c)
    expect(m.slice(0, 2).map(x => x.slice(1))).toEqual([
      ['event-submissions', 'u/s/1.jpg', `organiser/${SUB}/1.jpg`, 'event-images'],
      ['event-submissions', 'u/s/2.jpg', `organiser/${SUB}/2.jpg`, 'event-images'],
    ])
    expect(m.slice(2).map(x => x.slice(1)).sort()).toEqual([
      ['event-images', `organiser/${SUB}/1.jpg`, 'u/s/1.jpg', 'event-submissions'],
      ['event-images', `organiser/${SUB}/2.jpg`, 'u/s/2.jpg', 'event-submissions'],
    ].sort())
    expect(mockNotify).not.toHaveBeenCalled()
  })
  test('a move that fails half-way: the moved ones go back, no approve RPC', async () => {
    const c = makeClient({
      rpc: open(true),
      move: (bucket, from) => (from === 'u/s/2.jpg' ? { data: null, error: { message: 'x' } } : { data: {}, error: null }),
    })
    const r = await A.approveSubmission(c, reviewed(shown('u/s/1.jpg', 'u/s/2.jpg')))
    expect(r.status).toBe('error')
    expect(rpcs(c, 'approve_event_submission')).toHaveLength(0)
    expect(moves(c).map(x => x.slice(1))).toEqual([
      ['event-submissions', 'u/s/1.jpg', `organiser/${SUB}/1.jpg`, 'event-images'],
      ['event-submissions', 'u/s/2.jpg', `organiser/${SUB}/2.jpg`, 'event-images'],
      ['event-images', `organiser/${SUB}/1.jpg`, 'u/s/1.jpg', 'event-submissions'],
    ])
  })
  test('a lost response after the commit (state approved): success, nothing is moved back', async () => {
    const c = makeClient({
      rpc: { ...open(true), approve_event_submission: async () => ({ data: null, error: { message: 'Network request failed' } }) },
      tables: { event_submissions: { state: 'approved' } },
    })
    const r = await A.approveSubmission(c, reviewed(shown('u/s/1.jpg')))
    expect(r.status).toBe('done')
    expect(moves(c)).toHaveLength(1)
  })
  test('a state that cannot be read: nothing is moved back and the admin is told to check', async () => {
    const c = makeClient({
      rpc: { ...open(true), approve_event_submission: async () => ({ data: null, error: { message: 'Network request failed' } }) },
      readError: { message: 'down' },
    })
    const r = await A.approveSubmission(c, reviewed(shown('u/s/1.jpg')))
    expect(r.status).toBe('unsure')
    expect(moves(c)).toHaveLength(1)
  })
  test('a move back that fails says so and can be retried', async () => {
    let backOk = false
    const c = makeClient({
      rpc: { ...open(true), approve_event_submission: async () => ({ data: null, error: { message: 'NOT_PENDING' } }) },
      tables: { event_submissions: { state: 'removed' } },
      move: bucket => (bucket === 'event-images' && !backOk ? { data: null, error: { message: 'x' } } : { data: {}, error: null }),
    })
    const r = await A.approveSubmission(c, reviewed(shown('u/s/1.jpg')))
    expect(r).toMatchObject({ status: 'stuck', message: 'Photos may still be public. Tap to retry.' })
    expect(await r.retry()).toBe(false)
    backOk = true
    expect(await r.retry()).toBe(true)
  })
})

describe('remove, restore, delete', () => {
  const liveImages = [`https://p.test/storage/v1/object/public/event-images/organiser/${SUB}/1.jpg`]
  const tables = { events: { images: liveImages }, event_submissions: [{ id: SUB, photos: ['u/s/1.jpg'] }] }
  const target = { live: true, id: EV, title: 'Techno' }
  const form = { reason: 'spam', note: 'Sent again and again.' }

  test('a live event: the public photos go private first, then remove_event, then the removed push', async () => {
    const c = makeClient({ tables, rpc: { remove_event: async () => ({ data: { author_id: 'a1', kind: 'removed', title: 'Techno' }, error: null }) } })
    const r = await A.removeEvent(c, target, form)
    expect(r.status).toBe('done')
    expect(c.calls.filter(x => x[0] !== 'list').map(x => x[0] + ':' + (x[1] ?? ''))).toEqual(['move:event-images', 'rpc:remove_event'])
    expect(moves(c)[0].slice(1)).toEqual(['event-images', `organiser/${SUB}/1.jpg`, 'u/s/1.jpg', 'event-submissions'])
    expect(rpcs(c, 'remove_event')[0][2]).toEqual({ p_id: EV, p_reason: 'spam', p_note: 'Sent again and again.', p_version: null, p_note_tr: null, p_note_en: null })
    expect(mockNotify).toHaveBeenCalledWith('a1', 'evOrgPushRemovedTitle', 'evOrgPushRemovedBody', { event: 'Techno', n: undefined })
  })
  test('a refused removal moves the photos back to public', async () => {
    const c = makeClient({ tables: { ...tables, events: { images: liveImages, removed_by_admin: false } }, rpc: { remove_event: async () => ({ data: null, error: { message: 'NOT_EDITABLE' } }) } })
    const r = await A.removeEvent(c, target, form)
    expect(r.status).toBe('error')
    expect(moves(c).map(x => x.slice(1))).toEqual([
      ['event-images', `organiser/${SUB}/1.jpg`, 'u/s/1.jpg', 'event-submissions'],
      ['event-submissions', 'u/s/1.jpg', `organiser/${SUB}/1.jpg`, 'event-images'],
    ])
  })
  test('a pending submission: only remove_event with the shown version; Other sends both texts', async () => {
    const c = makeClient({ rpc: { remove_event: async () => ({ data: { author_id: null, kind: 'removed', title: 'T' }, error: null }) } })
    await A.removeEvent(c, { live: false, id: SUB, version: 7, title: 'T' }, { reason: 'other', note_tr: ' Metin ', note_en: 'Text' })
    expect(c.calls.map(x => x[0])).toEqual(['rpc'])
    expect(rpcs(c, 'remove_event')[0][2]).toEqual({ p_id: SUB, p_reason: 'other', p_note: null, p_version: 7, p_note_tr: 'Metin', p_note_en: 'Text' })
    expect(mockNotify).not.toHaveBeenCalled()
  })
  test('restore moves back only the files found in private, then restore_hidden_event, then the push', async () => {
    const c = makeClient({
      tables, list: () => [{ name: '1.jpg' }],
      rpc: { restore_hidden_event: async () => ({ data: { author_id: 'a1', kind: 'restored', title: 'Techno' }, error: null }) },
    })
    const r = await A.restoreEvent(c, EV)
    expect(r.status).toBe('done')
    expect(moves(c)[0].slice(1)).toEqual(['event-submissions', 'u/s/1.jpg', `organiser/${SUB}/1.jpg`, 'event-images'])
    expect(mockNotify.mock.calls[0].slice(1, 3)).toEqual(['evOrgPushRestoredTitle', 'evOrgPushRestoredBody'])
    const c2 = makeClient({ tables, list: () => [], rpc: { restore_hidden_event: async () => ({ data: { author_id: 'a1' }, error: null }) } })
    await A.restoreEvent(c2, EV)
    expect(moves(c2)).toHaveLength(0)
  })
  test('delete now: public files first, then the RPC, then the private files; a failed erase aborts', async () => {
    const c = makeClient({ tables, rpc: { admin_delete_event: async () => ({ data: { author_id: 'a1', kind: 'deleted', title: 'Techno' }, error: null }) } })
    const r = await A.deleteEventNow(c, target, 'A private person is on the poster.')
    expect(r.status).toBe('done')
    expect(c.calls.map(x => (x[0] === 'rpc' ? x[1] : x[0] + ':' + x[1]))).toEqual(['remove:event-images', 'admin_delete_event', 'remove:event-submissions'])
    expect(mockNotify).toHaveBeenCalledWith('a1', 'evOrgPushDeletedTitle', 'evOrgPushDeletedBody', {})
    const c2 = makeClient({ tables, remove: () => ({ data: null, error: { message: 'x' } }) })
    const r2 = await A.deleteEventNow(c2, target, 'A private person is on the poster.')
    expect(r2.status).toBe('error')
    expect(rpcs(c2, 'admin_delete_event')).toHaveLength(0)
  })
  test('a reason under 3 characters never reaches the server', async () => {
    const c = makeClient({})
    expect((await A.deleteEventNow(c, target, 'x')).status).toBe('error')
    expect(c.calls).toHaveLength(0)
  })
})

describe('fix, errors, 2A', () => {
  test('request_event_fix: n = 1 uses the one-thing body, more uses the many body', async () => {
    const c = makeClient({ rpc: { request_event_fix: async () => ({ data: { author_id: 'a1', kind: 'fix', n: 1, title: 'T' }, error: null }) } })
    await A.requestFix(c, { id: SUB, version: 2, title: 'T' }, [{ field: 'venue', reason_key: 'venue_wrong' }])
    expect(rpcs(c, 'request_event_fix')[0][2]).toEqual({ p_id: SUB, p_items: [{ field: 'venue', reason_key: 'venue_wrong' }], p_version: 2 })
    expect(mockNotify).toHaveBeenLastCalledWith('a1', 'evOrgPushFixTitle', 'evOrgPushFixBodyOne', { event: 'T', n: 1 })
    const c2 = makeClient({ rpc: { request_event_fix: async () => ({ data: { author_id: 'a1', kind: 'fix', n: 3, title: 'T' }, error: null }) } })
    await A.requestFix(c2, { id: SUB, version: 2, title: 'T' }, [{}, {}, {}])
    expect(mockNotify).toHaveBeenLastCalledWith('a1', 'evOrgPushFixTitle', 'evOrgPushFixBodyMany', { event: 'T', n: 3 })
  })
  test('a push that throws never undoes the decision', async () => {
    mockNotify.mockImplementationOnce(async () => { throw new Error('push down') })
    const c = makeClient({ rpc: { request_event_fix: async () => ({ data: { author_id: 'a1', n: 1, title: 'T' }, error: null }) } })
    expect((await A.requestFix(c, { id: SUB, version: 2, title: 'T' }, [{}])).status).toBe('done')
  })
  test('server errors map to admin English, never the raw message', () => {
    expect(A.adminErrorText({ message: 'CHANGED_SINCE_REVIEW' })).toBe('It changed while you looked. Look again.')
    expect(A.adminErrorText({ message: 'APPROVALS_LOCKED' })).toBe('Approvals are locked for now. Nothing was moved.')
    for (const code of ['PHOTO_CHANGED', 'PUBLISH_PHOTOS_FIRST', 'NOT_PENDING', 'NOT_EDITABLE', 'NOT_FOUND', 'BAD_ITEMS', 'REASON_REQUIRED']) {
      expect(A.adminErrorText({ message: `ERROR: ${code} detail` })).not.toMatch(code)
    }
    expect(A.adminErrorText({ message: 'relation "x" does not exist' })).toBe('Something went wrong. Try again.')
  })
  test('2A: an organiser row has no Approve / Reject / Hide / Show / direct Delete, only Remove and Delete now', () => {
    const org = A.eventRowActions({ source: 'organizer', status: 'approved' }, { hideable: true, showable: true })
    expect(org).toMatchObject({ approve: false, reject: false, hide: false, show: false, directDelete: false, remove: true, deleteNow: true })
    const gise = A.eventRowActions({ source: 'gisekibris', status: 'pending' }, { hideable: false })
    expect(gise).toMatchObject({ approve: true, reject: true, directDelete: true, remove: false, deleteNow: false })
    expect(A.eventRowActions({ source: 'admin', status: 'approved' }, { hideable: true })).toMatchObject({ hide: true, approve: false })
  })
})
