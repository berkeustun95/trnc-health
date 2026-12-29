// Etkinliklerim → Geçmiş: an organiser event that is no longer live shows its poster from the private copy (<uid>/<submission>/<file>) once it has left
// the public folder, and the public one until it has moved. Live events keep the public poster.
jest.mock('@expo/vector-icons', () => ({ Ionicons: ({ name }) => require('react').createElement(require('react-native').Text, null, `icon:${name}`) }))
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default)

const UID = 'aaaaaaaa-0000-4000-8000-000000000001'
const OTHER = 'bbbbbbbb-0000-4000-8000-000000000002'
const sub = i => `cccccccc-0000-4000-8000-00000000000${i}`
const pubUrl = (i, f = '1.jpg') => `https://x.supabase.co/storage/v1/object/public/event-images/organiser/${sub(i)}/${f}`

const mockPrivate = new Set()
const mockSigned = []
jest.mock('../lib/supabase', () => ({
  supabase: {
    storage: {
      from: bucket => ({
        createSignedUrls: async paths => {
          mockSigned.push({ bucket, paths })
          return { data: paths.map(p => (bucket === 'event-submissions' && mockPrivate.has(p) ? { path: p, signedUrl: `https://signed/${p}`, error: null } : { path: p, signedUrl: null, error: 'Either the object does not exist or you do not have access to it' })), error: null }
        },
      }),
    },
  },
}))

import { render, screen, fireEvent, waitFor } from '@testing-library/react-native'
import OrganiserEventList from '../components/events/OrganiserEventList'
import { eventPrivatePoster } from '../utils/myEvents'
import { t } from '../constants/i18n'
jest.setTimeout(30000)

const NOW = new Date('2026-12-27T10:00:00Z')
const DAY = 864e5
const ev = (i, title, status, days) => ({
  type: 'event', id: `dddddddd-0000-4000-8000-00000000000${i}`, status, title, start_date: new Date(NOW.getTime() + days * DAY).toISOString(),
  end_date: null, venue_name: 'Sahne', images: [pubUrl(i)], going: 0,
})

const uris = () => {
  const out = []
  const walk = n => { if (!n || typeof n !== 'object') return; if (Array.isArray(n)) return n.forEach(walk); const src = Array.isArray(n.props?.source) ? n.props.source[0] : n.props?.source; if (typeof src?.uri === 'string') out.push(src.uri); walk(n.children) }
  walk(screen.toJSON())
  return out
}

beforeEach(() => { mockPrivate.clear(); mockSigned.length = 0 })

describe('eventPrivatePoster', () => {
  test('public organiser URL → the account\'s private path; anything else → null', () => {
    expect(eventPrivatePoster({ images: [pubUrl(1)] }, UID)).toBe(`${UID}/${sub(1)}/1.jpg`)
    expect(eventPrivatePoster({ images: [`${pubUrl(1)}?t=1`] }, UID)).toBe(`${UID}/${sub(1)}/1.jpg`)
    expect(eventPrivatePoster({ images: [pubUrl(1)] }, null)).toBeNull()
    expect(eventPrivatePoster({ images: ['https://x.supabase.co/storage/v1/object/public/event-images/gise/abc.jpg'] }, UID)).toBeNull()
    expect(eventPrivatePoster({ images: [] }, UID)).toBeNull()
    expect(eventPrivatePoster({}, UID)).toBeNull()
  })
})

describe('Geçmiş rows show the poster', () => {
  test('removed / cancelled / past rows: private copy when it exists, else the public one; live rows untouched', async () => {
    mockPrivate.add(`${UID}/${sub(1)}/1.jpg`)   // removed: moved at once by the admin
    mockPrivate.add(`${UID}/${sub(2)}/1.jpg`)   // cancelled: moved by event-maintenance
    // sub(3) past: not moved yet, still public
    const rows = [ev(1, 'KALDIRILAN', 'removed', -3), ev(2, 'IPTAL', 'cancelled', -2), ev(3, 'BITEN', 'past', -1), ev(4, 'YAYINDA', 'live', 2)]
    await render(<OrganiserEventList rows={rows} now={NOW} lang="Turkish" uid={UID} />)
    expect(uris()).toEqual([pubUrl(4)])
    await fireEvent.press(screen.getByText(t('evOrgTabPast', 'Turkish')))
    await waitFor(() => expect(uris()).toContain(`https://signed/${UID}/${sub(1)}/1.jpg`))
    expect(uris().sort()).toEqual([`https://signed/${UID}/${sub(1)}/1.jpg`, `https://signed/${UID}/${sub(2)}/1.jpg`, pubUrl(3)].sort())
    expect(mockSigned).toHaveLength(1)
    expect(mockSigned[0].bucket).toBe('event-submissions')
    expect(mockSigned[0].paths.sort()).toEqual([1, 2, 3].map(i => `${UID}/${sub(i)}/1.jpg`).sort())   // never the live row
  })

  test('another account\'s private copy is never guessed: the public link (or the placeholder) stays', async () => {
    mockPrivate.add(`${OTHER}/${sub(1)}/1.jpg`)
    await render(<OrganiserEventList rows={[ev(1, 'KALDIRILAN', 'removed', -3)]} now={NOW} lang="Turkish" uid={UID} />)
    await fireEvent.press(screen.getByText(t('evOrgTabPast', 'Turkish')))
    await waitFor(() => expect(mockSigned).toHaveLength(1))
    expect(uris()).toEqual([pubUrl(1)])
  })

  test('a link that fails to load (public photo already moved, no private copy readable) shows the picture icon, not an empty box', async () => {
    await render(<OrganiserEventList rows={[ev(1, 'KALDIRILAN', 'removed', -3)]} now={NOW} lang="Turkish" uid={UID} />)
    await fireEvent.press(screen.getByText(t('evOrgTabPast', 'Turkish')))
    await waitFor(() => expect(mockSigned).toHaveLength(1))
    expect(uris()).toEqual([pubUrl(1)])
    expect(screen.queryByText('icon:image-outline')).toBeNull()
    await fireEvent(screen.getByTestId('org-row-poster'), 'error', { nativeEvent: { error: 'not found' } })
    expect(uris()).toEqual([])
    expect(screen.getByText('icon:image-outline')).toBeTruthy()
  })
})
