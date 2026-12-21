// Slice 4, last fix round, rendered: the stuck screens (1-5), the canvas cards, tabs and tags (6-12), bar C and "Close anyway" at list level.
let mockClient
jest.mock('@expo/vector-icons', () => ({ Ionicons: props => require('react').createElement('Icon', props) }))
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
import { Keyboard, StyleSheet } from 'react-native'
import TestRenderer, { act } from 'react-test-renderer'
import OrganiserReviewList from '../components/admin/OrganiserReviewList'
import OrganiserNotice from '../components/admin/OrganiserNotice'
import OrganiserReviewDetail from '../components/admin/OrganiserReviewDetail'
import OrganiserRemoveSheet from '../components/admin/OrganiserRemoveSheet'
import OrganiserFixSheet from '../components/admin/OrganiserFixSheet'
import OrganiserDeleteSheet from '../components/admin/OrganiserDeleteSheet'
import { colors, category, radii } from '../constants/theme'
import { LIMITS } from '../utils/organiserReviewPhotos'
import { makeFake, deferred, where, PRIVATE, PUBLIC } from './helpers/organiserFake'

// the list's parent (EventsTab) shows the result line above the scrolling list
function ReviewListHost(props) {
  const [notice, setNotice] = React.useState(null)
  return <><OrganiserNotice notice={notice} onDismiss={() => setNotice(null)} /><OrganiserReviewList {...props} onNotice={setNotice} /></>
}

const SUB = '11111111-1111-4111-8111-111111111111'
const EV = '22222222-2222-4222-8222-222222222222'
const url = f => `https://p.test/storage/v1/object/public/event-images/organiser/${SUB}/${f}`
const item = (extra = {}) => ({ id: SUB, kind: 'new', version: 2, title: 'Jazz Night', category: 'music', start_date: '2099-12-26T19:00:00Z', venue_name: 'Sahne Bar', organizer_name: 'Sahne',
  submitted_at: '2026-12-20T10:00:00Z', starts_within_24h: false, resent: false, prev_fix_items: [], photos: [], private_object_etags: [], ...extra })
const subRow = (extra = {}) => ({ id: SUB, author_id: 'u', owner_place_id: null, event_id: null, kind: 'new', state: 'pending', version: 2, photos: [], ...extra })
const text = r => r.root.findAll(n => n.type === 'Text').map(n => [].concat(n.props.children).join('')).join('|')
const buttons = r => r.root.findAll(n => n.type === 'Button')
const button = (r, title) => buttons(r).find(b => b.props.title === title)
const icons = r => r.root.findAll(n => n.type === 'Icon').map(n => n.props.name)
const flat = n => StyleSheet.flatten(n.props.style)
// the View that wraps a label (a pill)
const pillOf = (r, test) => { let n = r.root.findAll(x => x.type === 'Text' && test(String(x.props.children)))[0]; while (n && n.type !== 'View') n = n.parent; return n }
const flush = async () => { for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve() }) }
const mounted = []
const render = async el => { let r; await act(async () => { r = TestRenderer.create(el) }); mounted.push(r); await flush(); return r }
const around = (r, label) => { let n = r.root.findAll(x => x.type === 'Text' && x.props.children === label)[0]; while (n && !n.props.onPress) n = n.parent; return n }
const press = async node => { await act(async () => { node.props.onPress() }); await flush() }
const tab = (r, name) => r.root.findAll(n => n.props.accessibilityRole === 'tab' && n.props.onPress && String(n.props.accessibilityLabel).startsWith(name))[0]
const settings = { admin_event_settings: async () => ({ data: { settings: { approvals_open: true } }, error: null }) }
const hiddenEvent = { id: EV, title: 'Techno', status: 'approved', source: 'organizer', images: [url('1.jpg')], organizer_id: 'org1', hidden_at: '2026-12-20T08:00:00Z', removed_by_admin: false,
  start_date: '2099-12-26T16:00:00Z', end_date: null }
const listRpc = (queue = [item()]) => ({
  ...settings,
  admin_event_review_queue: async () => ({ data: queue, error: null }),
  admin_hidden_events: async (_a, st) => ({ data: st.tables.events.filter(e => e.hidden_at).map(e => ({ event_id: e.id, title: e.title, start_date: e.start_date, location: 'Beach', organizer_name: 'DJ', going: 1,
    report_count: 3, reasons: { spam: 3 }, hide_count: 1, restore_count: 0, hidden_at: e.hidden_at })), error: null }),
})
const rpcCount = (c, name) => c.calls.filter(x => x[0] === 'rpc' && x[1] === name).length

beforeEach(() => { mockNotify.mockClear(); mockClient = undefined })
afterEach(() => { mounted.splice(0).forEach(r => act(() => { r.unmount() })); LIMITS.background = 60000; jest.restoreAllMocks() })

describe('stuck screens', () => {
  test('1 A2 stuck: Approve, Ask for a fix and Remove are hidden; only the bar with Try again and Close anyway stays', async () => {
    mockClient = makeFake({ public: [`organiser/${SUB}/1.jpg`], tables: { event_submissions: [subRow({ photos: ['u/s/1.jpg'] })] }, move: () => ({ error: { message: 'x' } }) })
    const r = await render(<OrganiserReviewDetail item={item()} visible onClose={() => {}} onChanged={() => {}} />)
    for (const t of ['Approve', 'Ask for a fix', 'Remove']) expect(button(r, t)).toBeUndefined()
    expect(button(r, 'Try again')).toBeTruthy()
    expect(around(r, 'Close anyway')).toBeTruthy()
  })
  test('1 the keyboard is dismissed when a decision starts in A3, A4 and A6', async () => {
    const dismiss = jest.spyOn(Keyboard, 'dismiss')
    mockClient = makeFake({ tables: { event_submissions: [subRow()] }, rpc: { request_event_fix: async () => ({ data: { author_id: null }, error: null }), remove_event: async () => ({ data: { author_id: null }, error: null }),
      admin_delete_event: async () => ({ data: null, error: { message: 'REASON_REQUIRED' } }) } })
    let r = await render(<OrganiserFixSheet visible item={{ id: SUB, version: 2, title: 'T' }} onClose={() => {}} onDone={() => {}} onBusy={() => {}} />)
    await press(r.root.find(n => n.props.accessibilityLabel === 'Venue' && n.props.onPress))
    await press(buttons(r).find(b => /^Send to organiser/.test(b.props.title)))
    expect(dismiss).toHaveBeenCalledTimes(1)
    r = await render(<OrganiserRemoveSheet visible target={{ live: false, id: SUB, version: 2, title: 'T' }} onClose={() => {}} onDone={() => {}} onBusy={() => {}} />)
    await act(async () => { r.root.findAll(n => n.props.accessibilityRole === 'radio' && n.props.onPress)[0].props.onPress() })
    await act(async () => { r.root.findAll(n => n.type === 'TextInput')[0].props.onChangeText('Again.') })
    await press(buttons(r).filter(b => b.props.title === 'Remove').pop())
    expect(dismiss).toHaveBeenCalledTimes(2)
    r = await render(<OrganiserDeleteSheet visible target={{ id: EV, title: 'T' }} onClose={() => {}} onDone={() => {}} onBusy={() => {}} />)
    await act(async () => { r.root.findAll(n => n.type === 'TextInput')[0].props.onChangeText('A reason that is long enough.') })
    await press(button(r, 'Delete now'))
    expect(dismiss).toHaveBeenCalledTimes(3)
  })
  test('2 Close anyway on a stuck A2 closes at once, reloads the list, and leaves a sticky notice from a fresh read', async () => {
    mockClient = makeFake({ public: [`organiser/${SUB}/1.jpg`], tables: { events: [], event_submissions: [subRow({ photos: ['u/s/1.jpg'] })] }, rpc: listRpc(),
      move: () => ({ error: { message: 'x' } }) })
    const r = await render(<ReviewListHost />)
    await press(r.root.find(n => n.props.accessibilityRole === 'button' && /Jazz Night/.test(String(n.props.accessibilityLabel))))
    expect(button(r, 'Try again')).toBeTruthy()
    const before = rpcCount(mockClient, 'admin_event_review_queue')
    await press(around(r, 'Close anyway'))
    expect(rpcCount(mockClient, 'admin_event_review_queue')).toBe(before + 1)
    expect(text(r)).toContain('We couldn’t confirm the result. Check the list.')
    expect(r.root.findAll(n => n.type === 'Modal' && n.props.visible === true)).toHaveLength(0)
  })
  test('2 a stuck Remove of a hidden event, Close anyway from A1: the sheet shuts, the lists reload, the notice says it could not be confirmed (the event is still hidden)', async () => {
    mockClient = makeFake({ tables: { events: [hiddenEvent], event_submissions: [subRow({ state: 'approved', event_id: EV, photos: ['u/s/1.jpg'] })] }, private: ['u/s/1.jpg'], public: [`organiser/${SUB}/1.jpg`],
      rpc: listRpc(), move: () => ({ error: { message: 'x' } }) })
    const r = await render(<ReviewListHost />)
    await press(tab(r, 'Hidden by reports'))
    await press(buttons(r).filter(b => b.props.title === 'Remove')[0])
    await act(async () => { r.root.findAll(n => n.props.accessibilityRole === 'radio' && n.props.onPress)[0].props.onPress() })
    await act(async () => { r.root.findAll(n => n.type === 'TextInput')[0].props.onChangeText('Again.') })
    await press(buttons(r).filter(b => b.props.title === 'Remove').pop())
    expect(button(r, 'Try again')).toBeTruthy()
    await press(around(r, 'Close anyway'))
    expect(text(r)).toContain('We couldn’t confirm the result. Check the list.')
    expect(r.root.findAll(n => n.type === 'Sheet')).toHaveLength(0)
  })
  test('2 the Events tab bumps reloadKey: the organiser list reads again (so bar C can appear)', async () => {
    mockClient = makeFake({ tables: { events: [], event_submissions: [] }, rpc: listRpc() })
    const r = await render(<ReviewListHost reloadKey={0} />)
    const n = rpcCount(mockClient, 'admin_event_review_queue')
    await act(async () => { r.update(<ReviewListHost reloadKey={1} />) })
    await flush()
    expect(rpcCount(mockClient, 'admin_event_review_queue')).toBe(n + 1)
  })
  test('3 "already off ADA" is a normal done notice from a Remove sheet: no error colour, not sticky', async () => {
    mockClient = makeFake({ tables: { events: [{ ...hiddenEvent, hidden_at: null }], event_submissions: [subRow({ state: 'approved', event_id: EV })] },
      rpc: { remove_event: async (_a, st) => { st.tables.events[0].status = 'cancelled'; return { data: null, error: { message: 'NOT_EDITABLE' } } } } })
    const onDone = jest.fn()
    const r = await render(<OrganiserRemoveSheet visible target={{ live: true, id: EV, title: 'T' }} onClose={() => {}} onDone={onDone} onBusy={() => {}} />)
    await act(async () => { r.root.findAll(n => n.props.accessibilityRole === 'radio' && n.props.onPress)[0].props.onPress() })
    await act(async () => { r.root.findAll(n => n.type === 'TextInput')[0].props.onChangeText('Again.') })
    await press(buttons(r).filter(b => b.props.title === 'Remove').pop())
    expect(onDone).toHaveBeenCalledWith('This event is already off ADA. Its photos are private.', { sticky: false })
    expect(mockNotify).not.toHaveBeenCalled()
  })
  test('5 a locked sheet passes locked to the sheet; the A2 menu closes with a tap outside; Ask for a fix and Remove may wrap', async () => {
    mockClient = makeFake({ tables: { event_submissions: [subRow({ kind: 'edit', event_id: EV })] } })
    const r = await render(<OrganiserReviewDetail item={item({ kind: 'edit', event_id: EV })} visible onClose={() => {}} onChanged={() => {}} />)
    expect(button(r, 'Ask for a fix').props.wrap).toBe(true)
    expect(button(r, 'Remove').props.wrap).toBe(true)
    await press(r.root.find(n => n.props.accessibilityLabel === 'More' && n.props.onPress))
    expect(text(r)).toContain('Delete now')
    await press(r.root.find(n => n.props.testID === 'menu-backdrop'))
    expect(text(r)).not.toContain('Delete now')
  })
  test('5 the sheets pass locked to the sheet while a decision is stuck', async () => {
    mockClient = makeFake({ public: [`organiser/${SUB}/1.jpg`], tables: { event_submissions: [subRow({ photos: ['u/s/1.jpg'] })] }, move: () => ({ error: { message: 'x' } }) })
    const r = await render(<OrganiserFixSheet visible item={{ id: SUB, version: 2, title: 'T' }} onClose={() => {}} onDone={() => {}} onBusy={() => {}} />)
    expect(r.root.find(n => n.type === 'Sheet').props.locked).toBe(false)
    await press(r.root.find(n => n.props.accessibilityLabel === 'Venue' && n.props.onPress))
    await press(buttons(r).find(b => /^Send to organiser/.test(b.props.title)))
    expect(r.root.find(n => n.type === 'Sheet').props.locked).toBe(true)
  })
})

describe('bar C and the sweep at list level', () => {
  const liveWorld = (extra = {}) => makeFake({
    tables: { events: [{ ...hiddenEvent, hidden_at: null }], event_submissions: [subRow({ state: 'approved', event_id: EV, photos: ['u/s/1.jpg'] })] }, private: ['u/s/1.jpg'], rpc: listRpc([]), ...extra,
  })
  test('C one bar for a live event whose photos are hidden; the button brings them back, never by itself', async () => {
    mockClient = liveWorld()
    const r = await render(<ReviewListHost />)
    expect(text(r)).toContain('“Techno” is live, but its photos are hidden.')
    expect(where(mockClient, PUBLIC, `organiser/${SUB}/1.jpg`)).toBe(false)
    await press(button(r, 'Bring photos back'))
    expect(where(mockClient, PUBLIC, `organiser/${SUB}/1.jpg`)).toBe(true)
    expect(text(r)).toContain('The photos are back.')
    expect(text(r)).not.toContain('is live, but its photos are hidden.')
  })
  test('C no bar for a report-hidden or removed event, nor while this device runs a decision on it', async () => {
    mockClient = liveWorld({ tables: { events: [hiddenEvent], event_submissions: [subRow({ state: 'approved', event_id: EV, photos: ['u/s/1.jpg'] })] } })
    const r = await render(<ReviewListHost />)
    expect(text(r)).not.toContain('is live, but its photos are hidden.')
    mounted.pop(); act(() => { r.unmount() })
    mockClient = liveWorld({ rpc: listRpc([item({ kind: 'edit', event_id: EV })]) })
    const r2 = await render(<ReviewListHost />)
    expect(text(r2)).toContain('is live, but its photos are hidden.')
    await press(r2.root.find(n => n.props.accessibilityRole === 'button' && /Jazz Night/.test(String(n.props.accessibilityLabel))))
    expect(text(r2)).not.toContain('is live, but its photos are hidden.')
  })
  test('C a status that changed before the tap: the notice says nothing was changed, no photo moves', async () => {
    mockClient = liveWorld()
    const r = await render(<ReviewListHost />)
    mockClient.st.tables.events[0].status = 'cancelled'
    await press(button(r, 'Bring photos back'))
    expect(text(r)).toContain('This event is no longer live. Nothing was changed.')
    expect(where(mockClient, PUBLIC, `organiser/${SUB}/1.jpg`)).toBe(false)
  })
  test('D the sweep flag is released at the limit: Try again runs the sweep again', async () => {
    LIMITS.background = 30
    const d = deferred()
    let first = true
    mockClient = liveWorld({ listError: async (b, dir) => { if (first && dir === 'organiser') { first = false; await d.promise } return null } })
    const r = await render(<ReviewListHost />)
    await act(async () => { await new Promise(res => setTimeout(res, 80)) })
    expect(text(r)).toContain('Photos may still be public. Try again.')
    await press(button(r, 'Try again'))
    expect(text(r)).not.toContain('Photos may still be public.')
    d.resolve()
  })
})

describe('canvas', () => {
  const hiddenRow = { event_id: EV, title: 'Techno Sunset', start_date: '2099-12-26T16:00:00Z', location: 'Beach', organizer_name: 'DJ', going: 9, report_count: 3, reasons: { spam: 3 }, hide_count: 1, restore_count: 0,
    hidden_at: '2026-12-20T08:00:00Z' }
  const world = (queue, hidden = [hiddenRow]) => makeFake({ rpc: { ...settings, admin_event_review_queue: async () => ({ data: queue, error: null }), admin_hidden_events: async () => ({ data: hidden, error: null }) } })
  test('6 cards: a 64 x 80 icon tile, never a photo; white, borderless, radius 24; no outer card', async () => {
    mockClient = world([item({ category: 'music' }), item({ id: 's2', category: undefined, title: 'Market' })])
    const r = await render(<ReviewListHost />)
    expect(icons(r)).toEqual(expect.arrayContaining(['musical-notes', 'calendar']))
    expect(r.root.findAll(n => n.type === 'Image')).toHaveLength(0)
    const tiles = r.root.findAll(n => n.type === 'View' && flat(n)?.width === 64)
    expect(tiles).toHaveLength(2)
    expect(flat(tiles[0])).toMatchObject({ width: 64, height: 80 })
    const card = r.root.find(n => n.props.accessibilityRole === 'button' && /Jazz Night/.test(String(n.props.accessibilityLabel)))
    expect(flat(card)).toMatchObject({ backgroundColor: colors.card, borderRadius: radii.widget })
    expect(flat(card).borderWidth).toBeUndefined()
    expect(flat(r.root.findAll(n => n.type === 'View')[0]).backgroundColor).toBeUndefined()
    expect(text(r)).toContain('Gişe Kıbrıs and events you add yourself are not in this list.')
    expect(icons(r)).toContain('information-circle-outline')
  })
  test('7 tabs: white container, 44 high, the active one primaryLight with primaryDark text', async () => {
    mockClient = world([item()])
    const r = await render(<ReviewListHost />)
    const on = tab(r, 'Waiting for review')
    expect(flat(on)).toMatchObject({ minHeight: 44, backgroundColor: colors.primaryLight })
    expect(flat(tab(r, 'Hidden by reports')).backgroundColor).toBe('transparent')
    expect(flat(r.root.find(n => n.props.accessibilityRole === 'tablist'))).toMatchObject({ backgroundColor: colors.card })
    const label = r.root.findAll(n => n.type === 'Text' && /^Waiting for review/.test(String(n.props.children)))[0]
    expect(flat(label).color).toBe(colors.primaryDark)
  })
  test('8 the red pill comes first in the tag row; 9 the tags take their colours from the tokens', async () => {
    mockClient = world([item({ starts_within_24h: true, start_date: new Date(Date.now() + 20 * 3600e3).toISOString() }), item({ id: 's2', kind: 'edit', title: 'E' }), item({ id: 's3', resent: true, title: 'R' })])
    const r = await render(<ReviewListHost />)
    const bg = label => flat(pillOf(r, x => x === label)).backgroundColor
    const row = r.root.findAll(n => n.type === 'View' && flat(n)?.flexWrap === 'wrap')[0]
    expect(row.findAll(n => n.type === 'Text').map(n => n.props.children)).toEqual([expect.stringMatching(/^Starts in \d+ h$/), 'New'])
    expect(flat(pillOf(r, x => /^Starts in/.test(x))).backgroundColor).toBe(colors.dangerLight)
    expect(bg('New')).toBe(category.explore.bg)
    expect(bg('Change to a live event')).toBe(colors.primaryLight)
    expect(bg('Sent again after a fix')).toBe(category.homeLife.bg)
  })
  test('9 warnings in A2 keep a warning icon and an outline, apart from the tags', async () => {
    mockClient = makeFake({ tables: { event_submissions: [subRow()] } })
    const r = await render(<OrganiserReviewDetail item={item({ banned: true, possible_duplicate: true })} visible onClose={() => {}} onChanged={() => {}} />)
    expect(icons(r).filter(n => n === 'warning-outline')).toHaveLength(2)
    expect(flat(pillOf(r, x => x === 'Banned account'))).toMatchObject({ borderWidth: 1.5, backgroundColor: 'transparent' })
    expect(flat(pillOf(r, x => x === 'New')).backgroundColor).toBe(category.explore.bg)
  })
  test('10 A3: "More fields…" comes before "Other"; Other stays last, also once expanded', async () => {
    mockClient = makeFake()
    const r = await render(<OrganiserFixSheet visible item={{ id: SUB, version: 2, title: 'T' }} onClose={() => {}} onDone={() => {}} onBusy={() => {}} />)
    const labels = () => [...new Set(r.root.findAll(n => n.props.accessibilityRole === 'button' && typeof n.props.onPress === 'function' && n.props.accessibilityState && 'selected' in n.props.accessibilityState).map(n => n.props.accessibilityLabel))]
    expect(labels().slice(-2)).toEqual(['More fields…', 'Other'])
    await press(r.root.find(n => n.props.accessibilityLabel === 'More fields…' && n.props.onPress))
    expect(labels()).not.toContain('More fields…')
    expect(labels().at(-1)).toBe('Other')
    expect(labels()).toContain('Category')
  })
  test('11 A5: "Hidden since …" is a grey pill with an eye-off icon', async () => {
    mockClient = world([item()])
    const r = await render(<ReviewListHost />)
    await press(tab(r, 'Hidden by reports'))
    expect(icons(r)).toContain('eye-off-outline')
    expect(icons(r)).toContain('calendar')
    expect(flat(pillOf(r, x => /^Hidden since/.test(x))).backgroundColor).toBe(colors.soft)
  })
  test('12 A2: check + Changed on fixed items (Marked fixed too), none on "Not changed"; "New poster" only when the poster really changed', async () => {
    mockClient = makeFake({ tables: { event_submissions: [subRow()] } })
    const realFetch = global.fetch
    global.fetch = jest.fn(async () => { throw new Error('offline') })
    const prev = [{ field: 'venue', reason_key: 'venue_wrong', changed: true }, { field: 'poster', reason_key: 'poster_unclear', changed: false }, { field: 'other', reason_key: 'other', note_en: 'x', changed: null }]
    let r = await render(<OrganiserReviewDetail item={item({ resent: true, last_fix_at: '2026-12-18T09:00:00Z', prev_fix_items: prev })} visible onClose={() => {}} onChanged={() => {}} />)
    expect(icons(r).filter(n => n === 'checkmark-circle')).toHaveLength(2)
    expect(text(r)).toContain('Not changed')
    expect(text(r)).not.toContain('New poster')
    r = await render(<OrganiserReviewDetail item={item({ resent: true, photos: ['u/s/1.jpg'], private_object_etags: ['"a"'], prev_fix_items: [{ field: 'poster', reason_key: 'poster_unclear', changed: true }] })} visible onClose={() => {}} onChanged={() => {}} />)
    expect(text(r)).toContain('New poster')
    const edit = (photos, live) => item({ kind: 'edit', event_id: EV, photos, private_object_etags: [], live: { title: 'Jazz Night', category: 'music', start_date: '2099-12-26T19:00:00Z', venue_name: 'Sahne Bar', images: live } })
    r = await render(<OrganiserReviewDetail item={edit(['u/s/9.jpg'], [url('1.jpg')])} visible onClose={() => {}} onChanged={() => {}} />)
    expect(text(r)).toContain('New poster')
    r = await render(<OrganiserReviewDetail item={edit([url('1.jpg')], [url('1.jpg')])} visible onClose={() => {}} onChanged={() => {}} />)
    expect(text(r)).not.toContain('New poster')
    global.fetch = realFetch
  })
})
