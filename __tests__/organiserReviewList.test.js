// Smoke render of A1 + A5 + A2 with a fake supabase: the tabs, a queue card, a hidden card and the detail's previous fix list.
const mockRpc = jest.fn()
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }))
jest.mock('../lib/supabase', () => ({
  supabase: {
    rpc: (...a) => mockRpc(...a),
    storage: { from: () => ({ createSignedUrl: async () => ({ data: null, error: { message: 'x' } }), list: async () => ({ data: [], error: null }) }) },
  },
}))
jest.mock('../utils/adminNotify', () => ({ notifyUser: jest.fn() }))
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: ({ children }) => children, useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }))
jest.mock('../components/ui/BottomSheet', () => ({ __esModule: true, default: ({ visible, children }) => (visible === true ? children : null) }))
jest.mock('../components/ui/Button', () => ({ __esModule: true, default: props => require('react').createElement('Button', props) }))

import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import OrganiserReviewList from '../components/admin/OrganiserReviewList'
import OrganiserReviewDetail from '../components/admin/OrganiserReviewDetail'

const queueItem = { id: 's1', kind: 'new', version: 2, title: 'Jazz Night', start_date: '2099-12-26T19:00:00Z', venue_name: 'Sahne Bar, Girne', owner_place_name: 'Sahne Bar',
  organizer_name: 'Sahne Bar', submitted_at: '2026-12-20T10:00:00Z', starts_within_24h: false, resent: false, prev_fix_items: [], photos: [], private_object_etags: [] }
const hiddenItem = { event_id: 'e1', title: 'Techno Sunset', start_date: '2099-12-26T16:00:00Z', location: 'Escape Beach', organizer_name: 'DJ Kerem', going: 9, report_count: 3,
  reasons: { offensive: 2, false_info: 1 }, hide_count: 1, restore_count: 0, hidden_at: '2026-12-20T08:15:00Z' }

const text = r => r.root.findAll(n => n.type === 'Text').map(n => [].concat(n.props.children).join('')).join('|')
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve() })

beforeEach(() => {
  mockRpc.mockReset()
  mockRpc.mockImplementation(async name => ({ data: name === 'admin_event_review_queue' ? [queueItem] : name === 'admin_hidden_events' ? [hiddenItem] : null, error: null }))
})

test('A1 then A5: tab counts, a queue card, a hidden card with reasons and no reporter', async () => {
  let r
  await act(async () => { r = TestRenderer.create(<OrganiserReviewList />) })
  await flush()
  let tx = text(r)
  expect(tx).toContain('Organiser events')
  expect(tx).toContain('Waiting for review · 1')
  expect(tx).toContain('Hidden by reports · 1')
  expect(tx).toContain('Jazz Night')
  expect(tx).toContain('Sahne Bar · linked place · sent')
  expect(tx).toContain('Gişe Kıbrıs and events you add yourself are not in this list. They stay in Events › All.')
  const tab = r.root.findAll(n => n.props.accessibilityLabel === 'Hidden by reports · 1' && n.props.onPress)[0]
  act(() => { tab.props.onPress() })
  tx = text(r)
  expect(tx).toContain('Techno Sunset')
  expect(tx).toContain('REPORTS · 3 accounts')
  expect(tx).toContain('Not appropriate')
  expect(tx).toContain('Who reported is never shown.')
  expect(tx).toContain('Hidden 1 time · restored 0 times')
  expect(tx).toContain('Open the event as people see it')
})

test('A2: the previous fix list with Changed, and no account data anywhere', async () => {
  const item = { ...queueItem, resent: true, author_id: 'secret-id', last_fix_at: '2026-12-18T09:00:00Z', last_fix_by_me: true, submitted_at: '2026-12-20T07:40:00Z',
    prev_fix_items: [{ field: 'venue', reason_key: 'venue_wrong', changed: true }, { field: 'other', reason_key: 'other', note_en: 'Add the closing time', changed: null }] }
  let r
  await act(async () => { r = TestRenderer.create(<OrganiserReviewDetail item={item} visible onClose={() => {}} onChanged={() => {}} />) })
  await flush()
  const tx = text(r)
  expect(tx).toContain('Sent again after a fix')
  expect(tx).toContain('Last time you asked for:')
  expect(tx).toContain('Venue: The venue doesn’t match.')
  expect(tx).toContain('Changed')
  expect(tx).toContain('Other: Add the closing time')
  expect(tx).toContain('Marked fixed')
  expect(tx).toContain('by you')
  expect(tx).toContain('This is the exact version you approve.')
  expect(tx).not.toContain('secret-id')
  expect(r.root.findAll(n => n.type === 'Button').map(n => n.props.title)).toEqual(expect.arrayContaining(['Approve', 'Ask for a fix', 'Remove']))
})
