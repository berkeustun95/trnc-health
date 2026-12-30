// The admin "Pending changes" tab: a waiting request draws its fields (the label list was once deleted and the tab crashed).
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default)
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null, Feather: () => null }))
jest.mock('../screens/GaragesScreen', () => ({ __esModule: true, default: () => null }))
jest.mock('../utils/signOut', () => ({ signOutThisDevice: jest.fn() }))

const mockTables = { facility_change_requests: [], profiles: [] }
jest.mock('../lib/supabase', () => {
  const chain = table => {
    const c = new Proxy({}, {
      get: (_, k) => k === 'then' ? res => res({ data: mockTables[table] ?? [], error: null }) : () => c,
    })
    return c
  }
  return { supabase: { from: jest.fn(chain), rpc: jest.fn(async () => ({ data: [], error: null })) } }
})

import { readFileSync } from 'fs'
import { join } from 'path'
import { render, screen } from '@testing-library/react-native'
const { ChangesTab } = require('../screens/AdminScreen')

const facility = { name: 'Test Clinic', phone: '111', address: 'Old Street', opening_hours: '09-17', description: 'Old text', languages: ['Turkish'] }
const request = proposed => ({ id: 'r1', facility_id: 1, provider_id: 'p1', created_at: '2026-12-30T10:00:00Z', facilities: facility, proposed_changes: proposed })

test('no waiting request: the empty line', async () => {
  mockTables.facility_change_requests = []
  await render(<ChangesTab />)
  expect(await screen.findByText('No pending change requests.')).toBeTruthy()
})

test('a waiting request shows every changed field, old and new, and no unchanged one', async () => {
  mockTables.facility_change_requests = [request({ ...facility, name: undefined, phone: '222', address: 'New Street', opening_hours: '10-18', languages: 'Turkish, English' })]
  await render(<ChangesTab />)
  expect(await screen.findByText('Test Clinic')).toBeTruthy()
  for (const text of ['Phone', '111', '222', 'Address', 'Old Street', 'New Street', 'Opening Hours', '09-17', '10-18', 'Languages', 'Turkish, English', 'Approve & go live', 'Reject']) {
    expect(screen.getByText(text)).toBeTruthy()
  }
  expect(screen.queryByText('About')).toBeNull()
})

test('every field a provider can send has a label, so none is approved unseen', () => {
  const read = f => readFileSync(join(__dirname, '..', f), 'utf8')
  const sent = read('screens/ProviderScreen.js').match(/proposed_changes: \{([\s\S]*?)\n\s*\},?\n/)[1]
  const fields = [...sent.matchAll(/^\s*(\w+)\s*(?::|,)/gm)].map(m => m[1])
  const labels = read('screens/AdminScreen.js').match(/^const CHANGE_FIELD_LABELS = \{([\s\S]*?)^\}/m)?.[1] ?? ''
  expect(fields.length).toBeGreaterThan(0)
  expect([...labels.matchAll(/(\w+):/g)].map(m => m[1]).sort()).toEqual([...fields].sort())
})
