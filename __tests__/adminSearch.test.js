// Admin global search (slice 4c): read-only over Users, Partners and Reports. Rendered through GlobalSearch with the real helpers and a
// supabase mock that records every read. Covers the 2-character floor, the 8-row caps and their links/notes, partner folding and the
// Partners-tab count, the report match set (no reporter or author anywhere), failure texts, stale replies, the same-results Back path,
// no ids on screen, and that nothing is written or stored. Invented names only.
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }))
jest.mock('@react-native-async-storage/async-storage', () => ({ __esModule: true, default: { getItem: jest.fn(), setItem: jest.fn(), removeItem: jest.fn(), multiSet: jest.fn(), mergeItem: jest.fn() } }))

const mockRpcCalls = []
const mockReads = []   // { table, select, filters: [[op, col, val]], limit, order }
const mockWrites = []
const mockServer = { users: [], usersError: null, dir: [], dirError: null, reports: [], reportsError: null, heldUsers: null }

const mockUnLike = p => p.slice(1, -1).replace(/\\([\\%_])/g, '$1')
const mockHit = (row, [op, col, val]) => (op === 'eq' ? row[col] === val : op === 'in' ? val.includes(row[col]) : String(row[col] ?? '').toLowerCase().includes(mockUnLike(val).toLowerCase()))
const mockReportReply = rec => {
  if (mockServer.reportsError) return { data: null, error: mockServer.reportsError }
  const cols = rec.select.split(',').map(c => c.trim())
  const rows = mockServer.reports.filter(r => rec.filters.every(f => mockHit(r, f)))
    .sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, rec.limit)
    .map(r => Object.fromEntries(cols.map(c => [c, r[c]])))
  return { data: rows, error: null }
}
jest.mock('../lib/supabase', () => ({
  supabase: {
    rpc: (name, args) => {
      mockRpcCalls.push([name, args])
      if (name === 'admin_find_users') {
        if (mockServer.heldUsers) return new Promise(res => { mockServer.heldUsers.push({ q: args.p_q, release: () => res({ data: mockServer.users, error: null }) }) })
        return Promise.resolve(mockServer.usersError ? { data: null, error: mockServer.usersError } : { data: mockServer.users, error: null })
      }
      if (name === 'admin_partner_directory') return Promise.resolve(mockServer.dirError ? { data: null, error: mockServer.dirError } : { data: mockServer.dir, error: null })
      return Promise.resolve({ data: null, error: { message: 'unexpected' } })
    },
    from: table => {
      const rec = { table, select: '', filters: [], limit: null, order: null }
      const b = {
        select: c => { rec.select = c; return b },
        ilike: (col, v) => { rec.filters.push(['ilike', col, v]); return b },
        eq: (col, v) => { rec.filters.push(['eq', col, v]); return b },
        in: (col, v) => { rec.filters.push(['in', col, v]); return b },
        order: (col, o) => { rec.order = [col, o]; return b },
        limit: n => { rec.limit = n; return b },
        insert: () => { mockWrites.push('insert'); return b },
        update: () => { mockWrites.push('update'); return b },
        upsert: () => { mockWrites.push('upsert'); return b },
        delete: () => { mockWrites.push('delete'); return b },
        then: res => { mockReads.push(rec); return res(mockReportReply(rec)) },
      }
      return b
    },
  },
}))

import fs from 'fs'
import path from 'path'
import { useState } from 'react'
import { View, Text, StyleSheet } from 'react-native'
import { render, screen, fireEvent, act } from '@testing-library/react-native'
import AsyncStorage from '@react-native-async-storage/async-storage'
const GlobalSearch = require('../components/admin/GlobalSearch').default
const S = require('../utils/adminSearch')
const { buildSections, partnerStatus, MODULE_LIVE } = require('../utils/adminPartners')

jest.setTimeout(20000)

const USER_ID = '10000000-0000-4000-8000-0000000000a1'
const REPORT_ID = '20000000-0000-4000-8000-0000000000b1'
const CONTENT_ID = '30000000-0000-4000-8000-0000000000c1'
const user = (n, o = {}) => ({ id: `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`, display_name: `Test Person ${n}`, email: `person${n}@example.test`, role: 'customer', is_guest: false, ugc_banned_until: null, blocked: false, created_at: '2026-12-11T09:00:00Z', ...o })
const partner = (name, o = {}) => ({ kind: 'eatery', ref: `ref-${name}`, name, live: false, locked: false, off: false, off_since: null, can_undo: false, undo_until: null, ...o })
const report = (n, o = {}) => ({
  id: `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`, content_type: 'review', content_id: `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  reason: 'spam', status: 'pending', created_at: `2026-12-${String(10 - (n % 9)).padStart(2, '0')}T0${n % 9}:00:00Z`, details: null, reporter_id: 'secret-reporter', ...o,
})

function Harness({ initialQuery = '', initialResults = null, handlers = {} }) {
  const [open, setOpen] = useState(true)
  const [query, setQuery] = useState(initialQuery)
  const [results, setResults] = useState(initialResults)
  return (
    <View>
      <Text onPress={() => setOpen(o => !o)}>toggle-view</Text>
      {open && (
        <GlobalSearch query={query} results={results} onQueryChange={setQuery} onResults={setResults}
          onOpenUser={handlers.onOpenUser ?? (() => {})} onOpenUsersQuery={handlers.onOpenUsersQuery ?? (() => {})}
          onOpenPartners={handlers.onOpenPartners ?? (() => {})} onOpenReport={handlers.onOpenReport ?? (() => {})} />
      )}
    </View>
  )
}
const type = async q => { await fireEvent.changeText(screen.getByLabelText('Search users, partners, reports'), q) }
const search = async q => { await type(q); await screen.findByText('Users', {}, { timeout: 3000 }) }
const readable = () => {
  const out = []
  const walk = n => {
    if (n == null) return
    if (typeof n === 'string') { out.push(n); return }
    if (Array.isArray(n)) { n.forEach(walk); return }
    for (const p of ['accessibilityLabel', 'accessibilityHint', 'placeholder', 'value']) if (typeof n.props?.[p] === 'string') out.push(n.props[p])
    walk(n.children)
  }
  walk(screen.toJSON())
  return out
}
const seen = () => readable().join('\n')
const sleep = ms => new Promise(r => setTimeout(r, ms))

beforeEach(() => {
  mockRpcCalls.length = 0; mockReads.length = 0; mockWrites.length = 0
  Object.assign(mockServer, { users: [], usersError: null, dir: [], dirError: null, reports: [], reportsError: null, heldUsers: null })
  jest.clearAllMocks()
})

describe('4. minimum 2 characters', () => {
  test('under 2 (trimmed): a hint and no request at all', async () => {
    await render(<Harness />)
    expect(screen.getByText('Type at least 2 characters')).toBeTruthy()
    await type('a')
    await type(' b ')
    await act(async () => { await sleep(450) })
    expect(screen.getByText('Type at least 2 characters')).toBeTruthy()
    expect(mockRpcCalls).toEqual([])
    expect(mockReads).toEqual([])
    expect(S.searchQuery(' a ')).toBeNull()
    expect(S.searchQuery(' ab ')).toBe('ab')
  })
})

describe('2. Users rows', () => {
  test('name, full email, role, Blocked badge; no name falls back to "No name set"; null email shows "No email"', async () => {
    mockServer.users = [user(1, { blocked: true, role: 'admin' }), user(2, { display_name: null, full_name: 'Full Name Test' }), user(3, { display_name: null, email: null })]
    await render(<Harness />)
    await search('person')
    expect(screen.getByText('Test Person 1')).toBeTruthy()
    expect(screen.getByText('person1@example.test')).toBeTruthy()
    expect(screen.getByText('Admin')).toBeTruthy()
    expect(screen.getAllByText('Blocked').length).toBe(1)
    expect(screen.getByText('Full Name Test')).toBeTruthy()
    expect(screen.getByText('No name set')).toBeTruthy()
    expect(screen.getAllByText('No email').length).toBe(1)
    expect(S.userRow(user(3, { display_name: null, email: null })).email).toBeNull()
  })
})

describe('5. Users: first 8 and "See more in Users"', () => {
  test('9 back: 8 rows and the link, which opens the Users tab with the same query', async () => {
    mockServer.users = Array.from({ length: 9 }, (_, i) => user(i + 1))
    const onOpenUsersQuery = jest.fn()
    await render(<Harness handlers={{ onOpenUsersQuery }} />)
    await search('person')
    expect(screen.getAllByLabelText(/^Test Person \d/).length).toBe(8)
    expect(screen.queryByText('Test Person 9')).toBeNull()
    await fireEvent.press(screen.getByText('See more in Users'))
    expect(onOpenUsersQuery).toHaveBeenCalledWith('person')
  })
  test('exactly 8 back: no link (never a link to the same 8)', async () => {
    mockServer.users = Array.from({ length: 8 }, (_, i) => user(i + 1))
    await render(<Harness />)
    await search('person')
    expect(screen.getAllByLabelText(/^Test Person \d/).length).toBe(8)
    expect(screen.queryByText('See more in Users')).toBeNull()
  })
  test('tapping a user opens it by id (the id is never shown)', async () => {
    mockServer.users = [user(1)]
    const onOpenUser = jest.fn()
    await render(<Harness handlers={{ onOpenUser }} />)
    await search('person')
    await fireEvent.press(screen.getByLabelText(/^Test Person 1/))
    expect(onOpenUser).toHaveBeenCalledWith(user(1).id)
  })
})

describe('5. Partners: folded in the app, N = the Partners tab count', () => {
  const dir = () => [
    ...Array.from({ length: 12 }, (_, i) => partner(`Test Köfte Evi ${i + 1}`)),
    partner('İstanbul Test Bistro', { kind: 'hotel' }),
    partner('Other Place'),
  ]
  test('"kofte" finds Köfte, "ISTANBUL" finds İstanbul', () => {
    const rows = dir()
    expect(S.partnerHits(rows, 'kofte').total).toBe(12)
    expect(S.partnerHits(rows, 'ISTANBUL').rows.map(r => r.name)).toEqual(['İstanbul Test Bistro'])
    expect(S.partnerHits(rows, 'istanbul').total).toBe(1)
  })
  test('12 match: 8 rows, "See all 12 in Partners" = what the Partners tab lists; the link and a row open Partners with text', async () => {
    mockServer.dir = dir()
    const onOpenPartners = jest.fn()
    await render(<Harness handlers={{ onOpenPartners }} />)
    await search('kofte')
    const tabCount = buildSections(mockServer.dir, { pill: 'all', query: 'kofte', flags: MODULE_LIVE, nowMs: Date.now() }).reduce((n, sec) => n + sec.data.length, 0)
    expect(tabCount).toBe(12)
    expect(screen.getAllByLabelText(/^Test Köfte Evi/).length).toBe(8)
    await fireEvent.press(screen.getByText(`See all ${tabCount} in Partners`))
    expect(onOpenPartners).toHaveBeenLastCalledWith('kofte')
    await fireEvent.press(screen.getAllByLabelText(/^Test Köfte Evi/)[0])
    expect(onOpenPartners).toHaveBeenLastCalledWith('Test Köfte Evi 1')
  })
  test('exactly 8 match: no "See all" link', async () => {
    mockServer.dir = Array.from({ length: 8 }, (_, i) => partner(`Test Köfte Evi ${i + 1}`))
    await render(<Harness />)
    await search('kofte')
    expect(screen.queryByText(/^See all/)).toBeNull()
  })
  test('type label and Visible in app / Hidden follow partnerStatus', async () => {
    const hidden = partner('Test Köfte Evi', { live: false })
    const row = S.partnerHits([hidden], 'kofte').rows[0]
    expect(row).toMatchObject({ name: 'Test Köfte Evi', type: 'Eatery', visible: partnerStatus(hidden, MODULE_LIVE, Date.now()).visible })
    mockServer.dir = [hidden, partner('Test Köfte Hotel', { kind: 'hotel', live: false, off: true, off_since: '2026-12-01T00:00:00Z', undo_until: '2026-12-01T00:05:00Z' })]
    await render(<Harness />)
    await search('kofte')
    expect(screen.getAllByText('Hidden').length).toBe(2)
    expect(screen.getByText('Eatery')).toBeTruthy()
    expect(screen.getByText('Hotel')).toBeTruthy()
    expect(S.partnerVisibleText(true)).toBe('Visible in app')
  })
})

describe('5. Reports: newest 8, the server match set, never reporter or author', () => {
  test('filters: reason + details ilike (escaped, * stripped), type word, UUID only for id/content_id', () => {
    expect(S.reportFilters('50%_off')).toEqual([['reason', 'ilike', '%50\\%\\_off%'], ['details', 'ilike', '%50\\%\\_off%']])
    expect(S.reportFilters('a*b')).toEqual([['reason', 'ilike', '%ab%'], ['details', 'ilike', '%ab%']])
    expect(S.reportFilters('a*')).toEqual([])
    expect(S.reportFilters('Review')).toEqual([['reason', 'ilike', '%Review%'], ['details', 'ilike', '%Review%'], ['content_type', 'in', ['review']]])
    expect(S.reportFilters('toString')).toEqual([['reason', 'ilike', '%toString%'], ['details', 'ilike', '%toString%']])
    expect(S.reportFilters(REPORT_ID)).toEqual([['reason', 'ilike', `%${REPORT_ID}%`], ['details', 'ilike', `%${REPORT_ID}%`], ['id', 'eq', REPORT_ID], ['content_id', 'eq', REPORT_ID]])
  })
  test('the labels the rows show are searchable: "false info" finds a false_info report, "rev" the review reports; no reporter anywhere', async () => {
    expect(S.reportFilters('false info')).toEqual([['reason', 'ilike', '%false info%'], ['details', 'ilike', '%false info%'], ['reason', 'in', ['false_info']]])
    expect(S.reportFilters('rev')).toContainEqual(['content_type', 'in', ['review']])
    expect(S.reportFilters('r')).toEqual([])
    mockServer.reports = [report(1, { reason: 'false_info', content_type: 'listing' }), report(2, { reason: 'spam', content_type: 'review' }), report(3, { reason: 'spam', content_type: 'message' })]
    await render(<Harness />)
    await search('false info')
    expect(screen.getByText(/^False info · /)).toBeTruthy()
    await search('rev')
    expect(screen.getAllByText('Review').length).toBe(1)
    expect(JSON.stringify(mockReads)).not.toMatch(/reporter/)
  })
  test('every read selects only the allowed columns, orders newest first, limits to 9, and no filter touches a reporter or author column', async () => {
    mockServer.reports = [report(1, { details: 'spam here' })]
    await render(<Harness />)
    await search(REPORT_ID.replace('20000000', '30000000'))
    await search('review')
    const all = mockReads.filter(r => r.table === 'content_reports')
    expect(all.length).toBeGreaterThan(0)
    for (const r of all) {
      expect(r.select).toBe('id, content_type, content_id, reason, status, created_at, details')
      expect(r.order).toEqual(['created_at', { ascending: false }])
      expect(r.limit).toBe(9)
      for (const [, col] of r.filters) expect(['reason', 'details', 'content_type', 'id', 'content_id']).toContain(col)
    }
    expect(JSON.stringify(mockReads)).not.toMatch(/reporter|author|customer_id|user_id/)
  })
  test('row: type, reason, status, Famagusta date, first line of details; no id', async () => {
    mockServer.reports = [report(1, { reason: 'spam', details: 'first line\nsecond line', created_at: '2026-12-10T22:30:00Z' })]
    await render(<Harness />)
    await search('spam')
    expect(screen.getByText('Review')).toBeTruthy()
    expect(screen.getByText('Pending')).toBeTruthy()
    expect(screen.getByText('Spam · 11 Dec 2026')).toBeTruthy()
    expect(screen.getByText('first line')).toBeTruthy()
    expect(screen.queryByText(/second line/)).toBeNull()
    expect(S.reportRow(report(2, { details: '' })).details).toBe('')
    expect(S.reportRow(report(2, { status: 'dismissed' })).status).toBe('Kept')
    expect(S.reportRow(report(2, { status: 'actioned' })).status).toBe('Removed')
  })
  test('pending opens the Reports tab item; decided rows are plain (no button role), pending is a button', async () => {
    mockServer.reports = [report(1), report(2, { status: 'dismissed', reason: 'spam' }), report(3, { status: 'actioned', reason: 'spam' })]
    const onOpenReport = jest.fn()
    await render(<Harness handlers={{ onOpenReport }} />)
    await search('spam')
    expect(screen.getAllByRole('button', { name: /Pending/ }).length).toBe(1)
    expect(screen.queryByRole('button', { name: /Kept/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Removed/ })).toBeNull()
    expect(screen.getByLabelText(/Kept/)).toBeTruthy()
    expect(screen.getByLabelText(/Removed/)).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: /Pending/ }))
    expect(onOpenReport).toHaveBeenCalledWith(`review:${report(1).content_id}`)
  })
  test('9 distinct matches (found by two queries each): the 8 newest and the note', async () => {
    mockServer.reports = Array.from({ length: 9 }, (_, i) => report(i + 1, { reason: 'spam', details: 'spam too', created_at: `2026-12-0${i + 1}T10:00:00Z` }))
    await render(<Harness />)
    await search('spam')
    expect(screen.getByText('Showing the 8 newest matches')).toBeTruthy()
    expect(screen.queryByText('Spam · 1 Dec 2026')).toBeNull()
    expect(screen.getByText('Spam · 9 Dec 2026')).toBeTruthy()
    expect(screen.getAllByText(/^Spam · /).length).toBe(8)
  })
  test('exactly 8 distinct matches: all 8 and no note', async () => {
    mockServer.reports = Array.from({ length: 8 }, (_, i) => report(i + 1, { reason: 'spam', details: 'spam too', created_at: `2026-12-0${i + 1}T10:00:00Z` }))
    await render(<Harness />)
    await search('spam')
    expect(screen.queryByText('Showing the 8 newest matches')).toBeNull()
    expect(screen.getAllByText(/^Spam · /).length).toBe(8)
  })
  test('merge: newest first, then id, deduped', () => {
    const a = { id: 'b', created_at: '2026-12-02T00:00:00Z' }
    const b = { id: 'a', created_at: '2026-12-02T00:00:00Z' }
    const c = { id: 'c', created_at: '2026-12-03T00:00:00Z' }
    expect(S.mergeReports([[a, b], [c, a]]).rows.map(r => r.id)).toEqual(['c', 'a', 'b'])
  })
})

describe('5. a failed read is never "no match"; groups are independent', () => {
  test('each group says it could not be checked, in danger ink, and the others still show', async () => {
    mockServer.usersError = { message: 'boom' }
    mockServer.dir = [partner('Test Köfte Evi')]
    mockServer.reportsError = { message: 'boom' }
    await render(<Harness />)
    await search('kofte')
    expect(screen.getByText("Users couldn't be checked")).toBeTruthy()
    expect(screen.getByText("Reports couldn't be checked")).toBeTruthy()
    expect(screen.getByText('Test Köfte Evi')).toBeTruthy()
    expect(screen.queryByText("Partners couldn't be checked")).toBeNull()
    expect(screen.queryByText('No users match')).toBeNull()
    expect(screen.queryByText('No reports match')).toBeNull()
    expect(StyleSheet.flatten(screen.getByText("Users couldn't be checked").props.style).color).toBe('#B33445')
  })
  test('partners: an error, a missing RPC and a non-array are all "could not be checked"', async () => {
    for (const dirError of [{ message: 'x' }, { code: 'PGRST202', message: 'missing' }]) {
      mockServer.dirError = dirError
      const { unmount } = await render(<Harness />)
      await search('kofte')
      expect(screen.getByText("Partners couldn't be checked")).toBeTruthy()
      expect(screen.queryByText('No partners match')).toBeNull()
      await unmount()
    }
    mockServer.dirError = null; mockServer.dir = { not: 'an array' }
    await render(<Harness />)
    await search('kofte')
    expect(screen.getByText("Partners couldn't be checked")).toBeTruthy()
  })
  test('empty but successful says "No users match" etc.', async () => {
    await render(<Harness />)
    await search('zzz')
    expect(screen.getByText('No users match')).toBeTruthy()
    expect(screen.getByText('No partners match')).toBeTruthy()
    expect(screen.getByText('No reports match')).toBeTruthy()
  })
})

describe('5. race safety and 3. Back keeps the same results', () => {
  test('an older, slower reply never replaces a newer one', async () => {
    mockServer.heldUsers = []
    mockServer.users = [user(1)]
    await render(<Harness />)
    await type('ab')
    await act(async () => { await sleep(450) })
    expect(mockServer.heldUsers.length).toBe(1)
    await type('abc')
    await act(async () => { await sleep(450) })
    expect(mockServer.heldUsers.length).toBe(2)
    mockServer.users = [user(2, { display_name: 'Newer Person' })]
    await act(async () => { mockServer.heldUsers[1].release() })
    await screen.findByText('Newer Person')
    mockServer.users = [user(1, { display_name: 'Older Person' })]
    await act(async () => { mockServer.heldUsers[0].release(); await sleep(50) })
    expect(screen.queryByText('Older Person')).toBeNull()
    expect(screen.getByText('Newer Person')).toBeTruthy()
  })
  test('closing and reopening the view with the same state: same query, same results, no new request', async () => {
    mockServer.users = [user(1)]
    await render(<Harness />)
    await search('person')
    const calls = mockRpcCalls.length
    const reads = mockReads.length
    await fireEvent.press(screen.getByText('toggle-view'))
    expect(screen.queryByLabelText('Search users, partners, reports')).toBeNull()
    await fireEvent.press(screen.getByText('toggle-view'))
    expect(screen.getByLabelText('Search users, partners, reports').props.value).toBe('person')
    expect(screen.getByText('Test Person 1')).toBeTruthy()
    await act(async () => { await sleep(450) })
    expect(mockRpcCalls.length).toBe(calls)
    expect(mockReads.length).toBe(reads)
  })
})

describe('2. no counts and no ids on screen', () => {
  test('no id in any text or label; group headers are the plain titles', async () => {
    mockServer.users = [user(1, { id: USER_ID })]
    mockServer.dir = [partner('Test Köfte Evi', { ref: 'partner-ref-xyz' })]
    mockServer.reports = [report(1, { id: REPORT_ID, content_id: CONTENT_ID, reason: 'spam', details: 'test köfte' })]
    await render(<Harness />)
    await search('kofte')
    await type('te')
    await screen.findByText('Test Köfte Evi')
    const text = seen()
    for (const id of [USER_ID, REPORT_ID, CONTENT_ID, 'partner-ref-xyz', 'secret-reporter']) expect(text).not.toContain(id)
    for (const h of ['Users', 'Partners', 'Reports']) expect(screen.getByText(h)).toBeTruthy()
    expect(text).not.toMatch(/\(\d+\)|\b\d+ (results|matches|users|partners|reports)\b/i)
  })
})

describe('9 and read-only: nothing is stored and nothing is written', () => {
  test('no AsyncStorage call, no write verb, only the two read RPCs', async () => {
    mockServer.users = [user(1)]
    mockServer.dir = [partner('Test Köfte Evi')]
    mockServer.reports = [report(1, { details: 'te' })]
    await render(<Harness />)
    await search('te')
    expect(mockWrites).toEqual([])
    expect([...new Set(mockRpcCalls.map(c => c[0]))].sort()).toEqual(['admin_find_users', 'admin_partner_directory'])
    for (const fn of Object.values(AsyncStorage)) expect(fn).not.toHaveBeenCalled()
  })
  test('the new files never mention a storage API', () => {
    for (const f of ['utils/adminSearch.js', 'components/admin/GlobalSearch.js']) {
      const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8')
      expect(src).not.toMatch(/AsyncStorage|SecureStore|localStorage|MMKV/)
      expect(src).not.toMatch(/\.(insert|update|upsert|delete)\(|\.rpc\('admin_(set|undo|moderate)/)
    }
  })
})
