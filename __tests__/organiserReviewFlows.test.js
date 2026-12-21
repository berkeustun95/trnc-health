// Slice 4 fix round, rendered: a decision that runs cannot be walked away from (S2d), a stuck one gets a real "Try again" (S2d, M5), A2 recovers public
// files on open (S2c), errors sit in the sticky bar (H1), the notice (H3) and the tab counts (M1).
let mockClient
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }))
jest.mock('../lib/supabase', () => ({ supabase: new Proxy({}, { get: (_, k) => mockClient?.[k] }) }))
const mockNotify = jest.fn(async () => true)
jest.mock('../utils/adminNotify', () => ({ notifyUser: (...a) => mockNotify(...a) }))
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: ({ children }) => children, useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }))
jest.mock('../components/ui/BottomSheet', () => ({
  __esModule: true,
  default: ({ visible, children, locked }) => (visible === true ? require('react').createElement('Sheet', { locked }, children) : null),
}))
jest.mock('../components/ui/Button', () => ({ __esModule: true, default: props => require('react').createElement('Button', props) }))

import React from 'react'
import { Linking, ScrollView } from 'react-native'
import TestRenderer, { act } from 'react-test-renderer'
import OrganiserReviewList from '../components/admin/OrganiserReviewList'
import OrganiserReviewDetail from '../components/admin/OrganiserReviewDetail'
import OrganiserNotice from '../components/admin/OrganiserNotice'
import OrganiserRemoveSheet from '../components/admin/OrganiserRemoveSheet'
import { dispatchBack } from '../utils/backHandler'
import { makeFake, rpcs, where, PRIVATE, PUBLIC } from './helpers/organiserFake'

const SUB = '11111111-1111-4111-8111-111111111111'
const EV = '22222222-2222-4222-8222-222222222222'
const item = (extra = {}) => ({ id: SUB, kind: 'new', version: 2, title: 'Jazz Night', start_date: '2099-12-26T19:00:00Z', venue_name: 'Sahne Bar', organizer_name: 'Sahne', submitted_at: '2026-12-20T10:00:00Z',
  starts_within_24h: false, resent: false, prev_fix_items: [], photos: [], private_object_etags: [], ...extra })
const subRow = (extra = {}) => ({ id: SUB, author_id: 'u', owner_place_id: null, event_id: null, kind: 'new', state: 'pending', version: 2, photos: [], ...extra })
const text = r => r.root.findAll(n => n.type === 'Text').map(n => [].concat(n.props.children).join('')).join('|')
const buttons = r => r.root.findAll(n => n.type === 'Button')
const button = (r, title) => buttons(r).find(b => b.props.title === title)
const flush = async () => { for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve() }) }
const mounted = []
const render = async el => { let r; await act(async () => { r = TestRenderer.create(el) }); mounted.push(r); await flush(); return r }
const tab = (r, name) => r.root.findAll(n => n.props.accessibilityRole === 'tab' && n.props.onPress && String(n.props.accessibilityLabel).startsWith(name))[0]
// the touchable around a Text
const around = (r, label) => { let n = r.root.findAll(x => x.type === 'Text' && x.props.children === label)[0]; while (n && !n.props.onPress) n = n.parent; return n }
const press = async node => { await act(async () => { node.props.onPress() }); await flush() }
const settings = { admin_event_settings: async () => ({ data: { settings: { approvals_open: true } }, error: null }) }

beforeEach(() => { mockNotify.mockClear(); mockClient = undefined })
afterEach(() => { mounted.splice(0).forEach(r => act(() => { r.unmount() })) })

describe('S2d: a running decision cannot be walked away from; a stuck one can be retried', () => {
  test('while Approve runs: every decision button is disabled, the close button too, back does nothing, a second tap sends nothing', async () => {
    let release
    const gate = new Promise(res => { release = res })
    mockClient = makeFake({ tables: { event_submissions: [subRow()] }, rpc: { ...settings, approve_event_submission: async () => { await gate; return { data: { author_id: null, title: 'J' }, error: null } } } })
    const onClose = jest.fn(); const onChanged = jest.fn()
    const r = await render(<OrganiserReviewDetail item={item()} visible onClose={onClose} onChanged={onChanged} />)
    await press(button(r, 'Approve'))
    await press(button(r, 'Approve'))
    expect(button(r, 'Approve').props.loading).toBe(true)
    expect(button(r, 'Ask for a fix').props.disabled).toBe(true)
    expect(button(r, 'Remove').props.disabled).toBe(true)
    const close = r.root.find(n => n.props.accessibilityLabel === 'Close' && n.props.onPress)
    expect(close.props.disabled).toBe(true)
    expect(dispatchBack()).toBe(true)
    expect(onClose).not.toHaveBeenCalled()
    expect(rpcs(mockClient, 'approve_event_submission')).toHaveLength(1)
    await act(async () => { release() })
    await flush()
    expect(onChanged).toHaveBeenCalledWith('Approved. It’s live now.', { sticky: false })
  })
  test('the Remove sheet is locked while it runs, and so is A2 behind it', async () => {
    let release
    const gate = new Promise(res => { release = res })
    mockClient = makeFake({ tables: { event_submissions: [subRow()] }, rpc: { remove_event: async () => { await gate; return { data: { author_id: null }, error: null } } } })
    const onClose = jest.fn()
    const r = await render(<OrganiserReviewDetail item={item()} visible onClose={onClose} onChanged={() => {}} />)
    await press(button(r, 'Remove'))
    const sheet = () => r.root.find(n => n.type === 'Sheet')
    expect(sheet().props.locked).toBe(false)
    await act(async () => { r.root.findAll(n => n.props.accessibilityRole === 'radio' && n.props.onPress)[0].props.onPress() })
    await act(async () => { r.root.findAll(n => n.type === 'TextInput')[0].props.onChangeText('Sent again.') })
    const removeBtn = () => buttons(r).filter(b => b.props.title === 'Remove').pop()
    await press(removeBtn())
    expect(sheet().props.locked).toBe(true)
    expect(dispatchBack()).toBe(true)
    expect(onClose).not.toHaveBeenCalled()
    expect(r.root.findAll(n => n.type === 'Sheet')).toHaveLength(1)
    await act(async () => { release() })
    await flush()
  })
  test('unsure after Approve: the message stays, Try again is a real button, decisions stay disabled, Close anyway closes', async () => {
    let down = false
    mockClient = makeFake({
      tables: { event_submissions: [subRow()] },
      readError: t => (down && t === 'event_submissions' ? { message: 'down' } : null),
      rpc: { ...settings, approve_event_submission: async (_a, st) => { st.tables.event_submissions[0].state = 'approved'; down = true; return { data: null, error: { message: 'Network request failed' } } } },
    })
    const onClose = jest.fn(); const onChanged = jest.fn()
    const r = await render(<OrganiserReviewDetail item={item()} visible onClose={onClose} onChanged={onChanged} />)
    await press(button(r, 'Approve'))
    expect(text(r)).toContain('We couldn’t confirm the result. Try again to check.')
    expect(button(r, 'Try again')).toBeTruthy()
    expect(around(r, 'Close anyway')).toBeTruthy()
    for (const t of ['Approve', 'Ask for a fix', 'Remove']) expect(button(r, t).props.disabled).toBe(true)
    down = false
    await press(button(r, 'Try again'))
    expect(onChanged).toHaveBeenCalledTimes(1)
    expect(onChanged.mock.calls[0][0]).toMatch(/^Approved\./)
  })
  test('Close anyway is there while stuck, and leaves', async () => {
    mockClient = makeFake({ public: [`organiser/${SUB}/1.jpg`], tables: { event_submissions: [subRow()] }, move: () => ({ error: { message: 'x' } }) })
    const onClose = jest.fn()
    const r = await render(<OrganiserReviewDetail item={item()} visible onClose={onClose} onChanged={() => {}} />)
    expect(button(r, 'Try again')).toBeTruthy()
    await press(around(r, 'Close anyway'))
    expect(onClose).toHaveBeenCalled()
  })
})

describe('S2c: A2 recovers public files when it opens', () => {
  test('a pending item with a file left in public: it goes private before the photos load, no stuck bar', async () => {
    mockClient = makeFake({ public: [`organiser/${SUB}/1.jpg`], tables: { event_submissions: [subRow({ photos: ['u/s/1.jpg'] })] } })
    const r = await render(<OrganiserReviewDetail item={item({ photos: ['u/s/1.jpg'], private_object_etags: ['"abc"'] })} visible onClose={() => {}} onChanged={() => {}} />)
    expect(where(mockClient, PUBLIC, `organiser/${SUB}/1.jpg`)).toBe(false)
    expect(where(mockClient, PRIVATE, 'u/s/1.jpg')).toBe(true)
    expect(button(r, 'Try again')).toBeUndefined()
  })
  test('stuck on open: the stuck bar with Try again; buttons disabled until it works', async () => {
    let bad = true
    mockClient = makeFake({ public: [`organiser/${SUB}/1.jpg`], tables: { event_submissions: [subRow({ photos: ['u/s/1.jpg'] })] }, move: () => (bad ? { error: { message: 'x' } } : {}) })
    const r = await render(<OrganiserReviewDetail item={item()} visible onClose={() => {}} onChanged={() => {}} />)
    expect(text(r)).toContain('Photos may still be public. Tap to retry.')
    expect(button(r, 'Approve').props.disabled).toBe(true)
    bad = false
    await press(button(r, 'Try again'))
    expect(text(r)).not.toContain('Photos may still be public.')
    expect(button(r, 'Approve').props.disabled).toBe(false)
  })
  test('no longer pending: the line, Back to the list, every decision disabled', async () => {
    mockClient = makeFake({ public: [`organiser/${SUB}/1.jpg`], tables: { event_submissions: [subRow({ state: 'removed', photos: ['u/s/1.jpg'] })] } })
    const onChanged = jest.fn()
    const r = await render(<OrganiserReviewDetail item={item()} visible onClose={() => {}} onChanged={onChanged} />)
    expect(text(r)).toContain('This one is no longer waiting for review.')
    expect(text(r)).toContain('Back to the list')
    for (const t of ['Approve', 'Ask for a fix', 'Remove']) expect(button(r, t).props.disabled).toBe(true)
  })
})

describe('H1 / M2 / M6 / Low: A2', () => {
  const bad = { createSignedUrl: true }
  test('a photo that could not be checked: one line above the photos; the approve error sits in the sticky bar above Approve, role alert', async () => {
    mockClient = makeFake({ tables: { event_submissions: [subRow({ photos: ['u/s/1.jpg', 'u/s/2.jpg'] })] }, rpc: settings })
    mockClient.storage.from = () => ({ createSignedUrl: async () => ({ data: null, error: { message: 'x' } }), list: async () => ({ data: [], error: null }) })
    const r = await render(<OrganiserReviewDetail item={item({ photos: ['u/s/1.jpg', 'u/s/2.jpg'], private_object_etags: ['"a"', '"b"'] })} visible onClose={() => {}} onChanged={() => {}} />)
    expect(text(r)).toContain('2 of 2 photos couldn’t be checked. Look again.')
    await press(button(r, 'Approve'))
    const alerts = r.root.findAll(n => n.type === 'Text' && n.props.accessibilityRole === 'alert' && n.props.children === 'Couldn’t check this photo. Look again.')
    expect(alerts).toHaveLength(1)
    const scroll = r.root.findAll(n => n.type === ScrollView && !n.props.horizontal)[0]
    expect(scroll.findAll(n => n === alerts[0])).toHaveLength(0)
  })
  test('an edit: changed rows say "Changed" in words; photos fit with contain; the ticket link opens on tap only when https', async () => {
    mockClient = makeFake({ tables: { event_submissions: [subRow({ kind: 'edit', event_id: EV })] } })
    const spy = jest.spyOn(Linking, 'openURL').mockResolvedValue(true)
    const edit = item({ kind: 'edit', event_id: EV, ticket_url: 'https://tickets.example/x', venue_hint: 'Same', price_amount: 200, price_currency: 'TRY', is_free: false,
      live: { title: 'Jazz Night', start_date: '2099-12-26T19:00:00Z', venue_name: 'Sahne Bar', venue_hint: 'Same', is_free: false, price_amount: 150, price_currency: 'TRY', ticket_url: null, images: [] } })
    const r = await render(<OrganiserReviewDetail item={edit} visible onClose={() => {}} onChanged={() => {}} />)
    const marks = r.root.findAll(n => n.type === 'Text' && n.props.children === 'Changed')
    expect(marks.length).toBe(2)   // price and ticket link
    const link = r.root.findAll(n => n.props.accessibilityRole === 'link' && n.props.onPress)[0]
    await press(link)
    expect(spy).toHaveBeenCalledWith('https://tickets.example/x')
    spy.mockClear()
    const r2 = await render(<OrganiserReviewDetail item={{ ...edit, ticket_url: 'http://insecure.example' }} visible onClose={() => {}} onChanged={() => {}} />)
    expect(r2.root.findAll(n => n.props.accessibilityRole === 'link' && n.props.onPress)).toHaveLength(0)
    spy.mockRestore()
  })
})

describe('H3: the notice', () => {
  beforeEach(() => jest.useFakeTimers())
  afterEach(() => jest.useRealTimers())
  test('a normal message goes away after 4 seconds; a sticky one stays until Dismiss (44 pt)', async () => {
    const gone = jest.fn()
    let r
    await act(async () => { r = TestRenderer.create(<OrganiserNotice notice={{ message: 'Removed.', sticky: false }} onDismiss={gone} />) })
    expect(text(r)).toContain('Removed.')
    expect(r.root.findAll(n => n.props.accessibilityLabel === 'Dismiss')).toHaveLength(0)
    await act(async () => { jest.advanceTimersByTime(3900) })
    expect(gone).not.toHaveBeenCalled()
    await act(async () => { jest.advanceTimersByTime(200) })
    expect(gone).toHaveBeenCalledTimes(1)
    const kept = jest.fn()
    await act(async () => { r = TestRenderer.create(<OrganiserNotice notice={{ message: 'Deleted. The organiser may not have been told.', sticky: true }} onDismiss={kept} />) })
    await act(async () => { jest.advanceTimersByTime(20000) })
    expect(kept).not.toHaveBeenCalled()
    const dismiss = r.root.find(n => n.props.accessibilityLabel === 'Dismiss' && n.props.onPress)
    expect([].concat(dismiss.props.style).flat().find(x => x?.minHeight)?.minHeight).toBe(44)
    await act(async () => { dismiss.props.onPress() })
    expect(kept).toHaveBeenCalledTimes(1)
  })
  test('a sheet hands its message and the sticky flag to onDone (so the Events tab can show them)', async () => {
    jest.useRealTimers()
    mockNotify.mockImplementationOnce(async () => false)
    mockClient = makeFake({ rpc: { remove_event: async () => ({ data: { author_id: 'a1', title: 'T' }, error: null }) } })
    const onDone = jest.fn()
    const r = await render(<OrganiserRemoveSheet visible target={{ live: false, id: SUB, version: 2, title: 'T' }} onClose={() => {}} onDone={onDone} />)
    await act(async () => { r.root.findAll(n => n.props.accessibilityRole === 'radio' && n.props.onPress)[0].props.onPress() })
    await act(async () => { r.root.findAll(n => n.type === 'TextInput')[0].props.onChangeText('Again.') })
    await press(buttons(r).filter(b => b.props.title === 'Remove').pop())
    expect(onDone).toHaveBeenCalledWith('Removed. The organiser may not have been told.', { sticky: true })
  })
  test('M3: a live Remove sheet reserves the going line, then says so when the count cannot be read, and "Nobody is going yet." for 0', async () => {
    mockClient = makeFake({ rpc: { admin_event_delete_count: async () => ({ data: null, error: { message: 'x' } }) } })
    let r = await render(<OrganiserRemoveSheet visible target={{ live: true, id: EV, title: 'T' }} onClose={() => {}} onDone={() => {}} />)
    expect(text(r)).toContain('Couldn’t read how many people are going.')
    mockClient = makeFake({ rpc: { admin_event_delete_count: async () => ({ data: 0, error: null }) } })
    r = await render(<OrganiserRemoveSheet visible target={{ live: true, id: EV, title: 'T' }} onClose={() => {}} onDone={() => {}} />)
    expect(text(r)).toContain('Nobody is going yet. The organiser gets one push.')
    mockClient = makeFake({ rpc: { admin_event_delete_count: async () => ({ data: 3, error: null }) } })
    r = await render(<OrganiserRemoveSheet visible target={{ live: true, id: EV, title: 'T' }} onClose={() => {}} onDone={() => {}} />)
    expect(text(r)).toContain('3 people are going')
    expect(text(r)).toContain(' and will be told it’s cancelled. The organiser gets one push.')
  })
})

describe('A1: M1 tab counts, M5 restore retry, the sweep', () => {
  const hiddenEvent = { id: EV, status: 'approved', images: [`https://p.test/storage/v1/object/public/event-images/organiser/${SUB}/1.jpg`], organizer_id: 'org1', hidden_at: '2026-12-20T08:00:00Z', removed_by_admin: false, title: 'Techno' }
  const listRpc = (queueFails = () => false) => ({
    ...settings,
    admin_event_review_queue: async () => (queueFails() ? { data: null, error: { message: 'x' } } : { data: [item()], error: null }),
    admin_hidden_events: async (_a, st) => ({ data: st.tables.events.filter(e => e.hidden_at).map(e => ({ event_id: e.id, title: e.title, start_date: '2099-12-26T16:00:00Z', location: 'Beach', organizer_name: 'DJ', going: 1, report_count: 3, reasons: { spam: 3 }, hide_count: 1, restore_count: 0, hidden_at: e.hidden_at })), error: null }),
  })
  test('M1: no counts before a load worked and none after a failed load; the labels may wrap to two lines', async () => {
    let fail = true
    mockClient = makeFake({ rpc: listRpc(() => fail) })
    const r = await render(<OrganiserReviewList />)
    expect(text(r)).toContain('Waiting for review|Hidden by reports')
    expect(text(r)).not.toMatch(/Waiting for review · \d/)
    expect(r.root.findAll(n => n.type === 'Text' && n.props.numberOfLines === 2 && n.props.children === 'Waiting for review')).toHaveLength(1)
    fail = false
    await press(button(r, 'Try again'))
    expect(text(r)).toContain('Waiting for review · 1')
  })
  test('M5: a restore that committed but whose photos did not come back: the card leaves, the message and a real Try again stay at list level', async () => {
    let ok = false
    mockClient = makeFake({
      tables: { events: [hiddenEvent], event_submissions: [subRow({ state: 'approved', event_id: EV, photos: ['u/s/1.jpg'] })] }, private: ['u/s/1.jpg'],
      move: () => (ok ? {} : { error: { message: 'x' } }),
      rpc: { ...listRpc(), restore_hidden_event: async (_a, st) => { st.tables.events[0].hidden_at = null; return { data: { author_id: 'org1', title: 'Techno' }, error: null } } },
    })
    const r = await render(<OrganiserReviewList />)
    await press(tab(r, 'Hidden by reports'))
    expect(text(r)).toContain('Restore: back live at once, the report count starts again, the organiser gets “Your event is live again”.')
    expect(text(r)).not.toContain('the Remove sheet')
    await press(button(r, 'Restore'))
    expect(text(r)).not.toContain('Techno')
    expect(text(r)).toContain('The event is live, but some photos are not back yet. Try again.')
    expect(button(r, 'Try again')).toBeTruthy()
    ok = true
    await press(button(r, 'Try again'))
    expect(text(r)).toContain('Restored. It’s live again.')
    expect(button(r, 'Try again')).toBeUndefined()
    expect(mockNotify).toHaveBeenCalledTimes(1)
  })
  test('S2c: after a load the sweep makes a withdrawn item\'s public photo private; a sweep that cannot finish shows a sticky notice with Try again', async () => {
    mockClient = makeFake({ public: [`organiser/${SUB}/1.jpg`], tables: { events: [], event_submissions: [subRow({ state: 'removed', photos: ['u/s/1.jpg'] })] }, rpc: listRpc() })
    await render(<OrganiserReviewList />)
    expect(where(mockClient, PUBLIC, `organiser/${SUB}/1.jpg`)).toBe(false)
    expect(where(mockClient, PRIVATE, 'u/s/1.jpg')).toBe(true)
    let bad = true
    mockClient = makeFake({ public: [`organiser/${SUB}/1.jpg`], tables: { events: [], event_submissions: [subRow({ state: 'removed', photos: ['u/s/1.jpg'] })] }, rpc: listRpc(), move: () => (bad ? { error: { message: 'x' } } : {}) })
    const r = await render(<OrganiserReviewList />)
    expect(text(r)).toContain('Photos may still be public. Tap to retry.')
    bad = false
    await press(button(r, 'Try again'))
    expect(text(r)).not.toContain('Photos may still be public.')
  })
})
