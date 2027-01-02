// QA probes for Events organiser slice 4 (not part of the branch; uncommitted). Each test prints raw values beside the expectation.
const mockRpc = jest.fn()
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }))
jest.mock('../lib/supabase', () => ({
  supabase: {
    rpc: (...a) => mockRpc(...a),
    auth: { getSession: async () => ({ data: { session: { user: { id: 'me' } } } }) },
    from: () => { const q = { select: () => q, eq: () => q, in: () => q, order: () => q, limit: () => q, maybeSingle: async () => ({ data: null, error: globalThis.__offline ? { message: 'Failed to fetch' } : null }), then: r => Promise.resolve(globalThis.__offline ? { data: null, error: { message: 'Failed to fetch' } } : { data: [], error: null }).then(r) }; return q },
    storage: { from: () => ({ createSignedUrl: async () => ({ data: null, error: { message: 'x' } }), list: async () => ({ data: [], error: null }) }) },
  },
}))
jest.mock('../utils/adminNotify', () => ({ notifyUser: jest.fn() }))
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: ({ children }) => children, useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }))
jest.mock('../components/ui/BottomSheet', () => ({ __esModule: true, default: ({ visible, children }) => (visible === true ? children : null) }))
jest.mock('../components/ui/Button', () => ({ __esModule: true, default: props => require('react').createElement('Button', props) }))

import React from 'react'
import fs from 'fs'
import path from 'path'
import TestRenderer, { act } from 'react-test-renderer'
import OrganiserReviewList from '../components/admin/OrganiserReviewList'
import OrganiserRemoveSheet from '../components/admin/OrganiserRemoveSheet'
import OrganiserFixSheet from '../components/admin/OrganiserFixSheet'
import { removeReasonText } from '../utils/orgSend'
import { t, hasOwnTranslation } from '../constants/i18n'
import * as A from '../utils/organiserReviewActions'

const text = r => r.root.findAll(n => n.type === 'Text').map(n => [].concat(n.props.children).join('')).join('|')
const buttons = r => r.root.findAll(n => n.type === 'Button')
const btn = (r, title) => buttons(r).find(b => b.props.title === title)
const flush = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve() })
const base = { id: 's1', kind: 'new', version: 1, title: 'Jazz', start_date: '2099-12-26T19:00:00Z', venue_name: 'Bar', owner_place_name: null, organizer_name: 'Org', submitted_at: '2026-12-20T10:00:00Z', starts_within_24h: false, resent: false, prev_fix_items: [], photos: [], private_object_etags: [] }
const serve = (queue, hidden) => mockRpc.mockImplementation(async n => (n === 'admin_event_review_queue' ? { data: queue, error: null } : n === 'admin_hidden_events' ? { data: hidden, error: null } : { data: null, error: null }))
const mount = async () => { let r; await act(async () => { r = TestRenderer.create(<OrganiserReviewList />) }); await flush(); return r }
beforeEach(() => mockRpc.mockReset())

describe('list states', () => {
  test('0 items: both tabs say so, counts 0, no card', async () => {
    serve([], [])
    const r = await mount()
    const q = text(r)
    console.log('QA 0 items queue:', q)
    expect(q).toContain('Nothing is waiting for review.'); expect(q).toContain('Waiting for review · 0')
    act(() => { r.root.findAll(n => n.props.accessibilityRole === 'tab' && typeof n.props.onPress === 'function' && /^Hidden by reports/.test(n.props.accessibilityLabel))[0].props.onPress() })
    expect(text(r)).toContain('Nothing is hidden by reports.')
  })
  test('1 item, very long Turkish title, missing venue, no photos, null fields', async () => {
    const long = 'Çağdaş Türk Sanat Müziği Konseri: Gönül Yarası Şarkıları ve Anadolu Ezgileri Gecesi — Lefkoşa Belediye Tiyatrosu Büyük Salon Özel Gösterim'.repeat(2)
    serve([{ ...base, title: long, venue_name: null, photos: [] }, { ...base, id: 's2', title: null, venue_name: null, start_date: null, submitted_at: null, organizer_name: null, photos: null, prev_fix_items: null }], [])
    const r = await mount()
    const titleNodes = r.root.findAll(n => n.type === 'Text' && n.props.numberOfLines === 2)
    console.log('QA long title numberOfLines:', titleNodes.map(n => n.props.numberOfLines), 'text:', text(r).slice(0, 400))
    expect(text(r)).toContain(long)
    expect(titleNodes.length).toBeGreaterThan(0)
    expect(text(r)).toContain('Waiting for review · 2')
    expect(text(r)).not.toMatch(/undefined|NaN|\[object/)
  })
  test('a load error is an error state with Try again, never "Nothing is waiting"; Try again recovers', async () => {
    mockRpc.mockImplementation(async () => ({ data: null, error: { message: 'JWT expired relation "event_submissions" does not exist' } }))
    const r = await mount()
    const tx = text(r)
    console.log('QA load error text:', tx)
    expect(tx).toContain('Couldn’t load the list. Try again.')
    expect(tx).not.toContain('Nothing is waiting')
    expect(tx).not.toMatch(/JWT|relation|does not exist/)
    expect(tx).not.toContain('Waiting for review ·')
    serve([base], [])
    await act(async () => { btn(r, 'Try again').props.onPress() }); await flush()
    expect(text(r)).toContain('Waiting for review · 1')
  })
  test('a thrown (offline) load shows the same error state', async () => {
    mockRpc.mockImplementation(async () => { throw new TypeError('Network request failed') })
    const r = await mount()
    expect(text(r)).toContain('Couldn’t load the list. Try again.')
    expect(text(r)).not.toContain('Network request failed')
  })
})

describe('decisions: no connection / timeout', () => {
  afterEach(() => { globalThis.__offline = false })
  const target = { live: true, id: 'e1', title: 'Jazz' }
  const form = async r => {
    act(() => { r.root.findAll(n => n.props.accessibilityRole === 'radio')[0].props.onPress() })
    act(() => { r.root.findAll(n => n.type === 'TextInput')[0].props.onChangeText('note') })
  }
  test('Remove with an empty note sends nothing; the button is disabled', async () => {
    const r = TestRenderer.create(<OrganiserRemoveSheet visible target={target} onClose={() => {}} onDone={() => {}} />)
    await flush()
    act(() => { r.root.findAll(n => n.props.accessibilityRole === 'radio')[0].props.onPress() })
    console.log('QA remove empty note disabled =', btn(r, 'Remove').props.disabled)
    expect(btn(r, 'Remove').props.disabled).toBe(true)
    await act(async () => { btn(r, 'Remove').props.onPress() })
    expect(mockRpc.mock.calls.filter(c => c[0] === 'remove_event')).toHaveLength(0)
    act(() => { r.root.findAll(n => n.type === 'TextInput')[0].props.onChangeText('   ') })
    expect(btn(r, 'Remove').props.disabled).toBe(true)
  })
  test('no connection (rejects and error): plain English line, nothing raw, the admin can tap again or Keep it', async () => {
    for (const impl of [async () => { throw new TypeError('Network request failed') }, async () => ({ data: null, error: { message: 'FetchError: Failed to fetch https://x.supabase.co/rest/v1/rpc/remove_event' } })]) {
      globalThis.__offline = true; mockRpc.mockReset(); mockRpc.mockImplementation(async n => { if (n === 'remove_event') return impl(); throw new TypeError('Network request failed') })
      const onClose = jest.fn()
      const r = TestRenderer.create(<OrganiserRemoveSheet visible target={target} onClose={onClose} onDone={() => {}} />)
      await flush(); await form(r)
      await act(async () => { btn(r, 'Remove').props.onPress() }); await flush()
      const tx = text(r)
      console.log('QA offline remove text:', tx.slice(-160), '| Remove disabled', btn(r, 'Remove').props.disabled, '| Keep disabled', btn(r, 'Keep it').props.disabled)
      expect(tx).toMatch(/No connection\. Try again\.|Something went wrong\. Try again\.|We couldn’t confirm/)
      expect(tx).not.toMatch(/Network request failed|FetchError|supabase|rest\/v1/)
      expect(btn(r, 'Keep it').props.disabled).toBeFalsy()
    }
  })
  test('timeout at 45 s: unsure line, a real Try again and Close anyway', async () => {
    jest.useFakeTimers()
    try {
      mockRpc.mockImplementation(async n => (n === 'remove_event' ? new Promise(() => {}) : { data: null, error: null }))
      const onClosed = jest.fn()
      const r = TestRenderer.create(<OrganiserRemoveSheet visible target={target} onClose={() => {}} onDone={() => {}} onClosedAnyway={onClosed} />)
      await act(async () => { await Promise.resolve() }); await form(r)
      await act(async () => { btn(r, 'Remove').props.onPress(); await Promise.resolve() })
      expect(btn(r, 'Remove').props.loading).toBe(true)
      await act(async () => { jest.advanceTimersByTime(45001); for (let i = 0; i < 8; i++) await Promise.resolve() })
      const tx = text(r)
      console.log('QA timeout text:', tx.slice(-120), '| loading', btn(r, 'Remove').props.loading, '| has Try again', !!btn(r, 'Try again'))
      expect(tx).toContain(A.UNSURE_TEXT)
      expect(btn(r, 'Try again')).toBeTruthy()
      expect(r.root.findAll(n => n.props.accessibilityRole === 'button' && n.type !== 'Button' && [].concat(n.props.children ?? []).length).length).toBeGreaterThan(0)
      expect(tx).toContain('Close anyway')
    } finally { jest.useRealTimers() }
  })
})

describe('ask for a fix', () => {
  const press = (r, label) => act(() => { r.root.findAll(n => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === label && typeof n.props.onPress === 'function')[0].props.onPress() })
  test('8 items are sent as 8; Other with one language missing sends nothing', async () => {
    mockRpc.mockImplementation(async () => ({ data: { author_id: null, n: 8 }, error: null }))
    let r; act(() => { r = TestRenderer.create(<OrganiserFixSheet visible item={{ id: 'x', version: 3, title: 'T' }} onClose={() => {}} onDone={() => {}} />) })
    press(r, 'More fields…')
    for (const f of ['Title', 'Date and time', 'Venue', 'How to find it', 'Price', 'Category', 'Ticket link', 'Organiser name']) press(r, f)
    const send = () => buttons(r)[0]
    console.log('QA fix 8:', send().props.title, 'disabled', send().props.disabled)
    expect(send().props.title).toBe('Send to organiser · 8 items')
    await act(async () => { send().props.onPress() }); await flush()
    const call = mockRpc.mock.calls.find(c => c[0] === 'request_event_fix')
    console.log('QA fix rpc args items =', call?.[1]?.p_items?.length)
    expect(call[1].p_items).toHaveLength(8)

    let r2; act(() => { r2 = TestRenderer.create(<OrganiserFixSheet visible item={{ id: 'y', version: 1, title: 'T' }} onClose={() => {}} onDone={() => {}} />) })
    mockRpc.mockClear()
    act(() => { r2.root.findAll(n => n.props.accessibilityLabel === 'Other' && typeof n.props.onPress === 'function')[0].props.onPress() })
    for (const [i, v] of [[0, 'sadece Türkçe'], [1, '']]) act(() => { r2.root.findAll(n => n.type === 'TextInput')[i].props.onChangeText(v) })
    expect(buttons(r2)[0].props.disabled).toBe(true)
    await act(async () => { buttons(r2)[0].props.onPress() })
    expect(mockRpc.mock.calls.filter(c => c[0] === 'request_event_fix')).toHaveLength(0)
    for (const [i, v] of [[0, ''], [1, 'only English']]) act(() => { r2.root.findAll(n => n.type === 'TextInput')[i].props.onChangeText(v) })
    expect(buttons(r2)[0].props.disabled).toBe(true)
  })
})

describe('organiser removed row: reason in Turkish, Arabic, Persian (and every other language)', () => {
  const langs = ['Turkish', 'Arabic', 'Persian', 'English', 'German', 'Russian', 'French', 'Spanish', 'Greek']
  const presets = ['spam', 'not_real', 'not_allowed', 'duplicate', 'poster_rules']
  test('each preset has its OWN translation (not an English fallback) in all 9 languages', () => {
    const rows = []
    for (const l of langs) for (const p of presets) {
      const k = `evOrgRemoveReason_${p}`
      const own = hasOwnTranslation(k, l)
      const txt = removeReasonText({ admin_reason: p }, kk => hasOwnTranslation(kk, l), kk => t(kk, l), l)
      rows.push([l, p, own, txt.slice(0, 40)])
      expect(own).toBe(true)
      expect(txt.length).toBeGreaterThan(5)
      expect(txt).not.toMatch(/^evOrg/)
      if (l !== 'English') expect(txt).not.toBe(t(k, 'English'))
    }
    console.log('QA tr/ar/fa presets:\n' + rows.filter(r => ['Turkish', 'Arabic', 'Persian'].includes(r[0])).map(r => r.join(' | ')).join('\n'))
  })
  test('Other: Turkish note for tr, English note for ar/fa; one missing note falls back; neither = nothing', () => {
    const raw = { admin_reason: 'other', admin_note_tr: 'Türkçe not', admin_note_en: 'English note' }
    const f = l => removeReasonText(raw, k => hasOwnTranslation(k, l), k => t(k, l), l)
    console.log('QA other tr/ar/fa:', f('Turkish'), '|', f('Arabic'), '|', f('Persian'))
    expect(f('Turkish')).toBe('Türkçe not'); expect(f('Arabic')).toBe('English note'); expect(f('Persian')).toBe('English note')
    expect(removeReasonText({ admin_reason: 'other' }, () => true, k => k, 'Arabic')).toBe('')
    expect(removeReasonText({ admin_reason: 'other', admin_note_tr: 'Sadece' }, () => true, k => k, 'Persian')).toBe('Sadece')
    expect(removeReasonText({ admin_reason: 'weird_key' }, k => hasOwnTranslation(k, 'Persian'), k => t(k, 'Persian'), 'Persian')).toBe('')
  })
})

describe('production gating and Events-tab buttons', () => {
  test('EVENTS_ORGANISER is false in a production bundle (__DEV__ false, appVariant production), true on Preview', () => {
    const run = (dev, variant) => {
      let out
      const prev = global.__DEV__
      global.__DEV__ = dev
      jest.isolateModules(() => {
        jest.doMock('expo-constants', () => ({ __esModule: true, default: { expoConfig: { extra: { appVariant: variant } } } }))
        const m = require('../constants/redesign'); const h = require('../utils/hiddenLivePreview')
        out = { org: m.EVENTS_ORGANISER, preview: m.IS_PREVIEW_BUILD, sample: h.HIDDEN_LIVE_PREVIEW_ENABLED, sampleFn: h.sampleHiddenLive() }
      })
      global.__DEV__ = prev
      return out
    }
    const prod = run(false, 'production'), prev = run(false, 'preview')
    console.log('QA gate production', JSON.stringify(prod), 'preview', JSON.stringify(prev))
    expect(prod).toEqual({ org: false, preview: false, sample: false, sampleFn: null })
    expect(prev.org).toBe(true)
  })
  test('AdminScreen mounts OrganiserReviewList only under EVENTS_ORGANISER; the Switch row only under HIDDEN_LIVE_PREVIEW_ENABLED', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'screens', 'AdminScreen.js'), 'utf8')
    const uses = [...src.matchAll(/.*<OrganiserReviewList.*/g)].map(m => m[0].trim())
    console.log('QA mounts:', uses)
    expect(uses).toHaveLength(1); expect(uses[0]).toMatch(/EVENTS_ORGANISER &&/)
    const list = fs.readFileSync(path.join(__dirname, '..', 'components', 'admin', 'OrganiserReviewList.js'), 'utf8')
    expect([...list.matchAll(/<Switch/g)]).toHaveLength(1)
    expect(list).toMatch(/HIDDEN_LIVE_PREVIEW_ENABLED && \(\s*<View style=\{s\.testRow\}/)
  })
  test('Gişe and admin-added events keep Approve / Reject / Delete exactly as before; only source organizer changes', () => {
    for (const source of ['gisekibris', 'admin', 'manual', null, undefined, '']) for (const status of ['pending', 'approved', 'rejected']) {
      const a = A.eventRowActions({ source, status }, { hideable: true, showable: false, hidden: false })
      const want = { organiser: false, hide: true, show: false, approve: status !== 'approved', reject: status !== 'rejected', directDelete: true, remove: false, deleteNow: false }
      expect(a).toEqual(want)
    }
    const o = A.eventRowActions({ source: 'organizer', status: 'pending' }, { hideable: true })
    console.log('QA organiser row actions pending:', JSON.stringify(o))
    expect(o).toMatchObject({ organiser: true, hide: false, approve: false, reject: false, directDelete: false, remove: false, deleteNow: true })
  })
})

describe('no raw server text, no payment word on a screen', () => {
  test('every RPC error becomes one of the fixed English lines', () => {
    for (const m of ['permission denied for table events', 'duplicate key value violates unique constraint "x"', 'PGRST301 JWT expired', 'timeout', 'Network request failed', 'RAISE: boom 22P02']) {
      const out = A.adminErrorText({ message: m })
      console.log('QA err:', JSON.stringify(m), '->', out)
      expect(out).toMatch(/^(No connection|Something went wrong)\./)
    }
  })
  test('the diff adds no payment word to any component, utils or i18n line', () => {
    const files = ['components/admin', 'utils'].flatMap(d => fs.readdirSync(path.join(__dirname, '..', d)).filter(f => /Organiser|organiser|hiddenLive/.test(f)).map(f => path.join(__dirname, '..', d, f)))
    for (const f of files) expect([f, /\b(payment|paid|refund|deposit|stripe|invoice|checkout)\b/i.test(fs.readFileSync(f, 'utf8'))]).toEqual([f, false])
    const i18n = fs.readFileSync(path.join(__dirname, '..', 'constants', 'i18n.js'), 'utf8')
    const lines = i18n.split('\n').filter(l => /evOrg(Push|Reason_|RemoveReason_)/.test(l))
    console.log('QA i18n organiser lines scanned:', lines.length)
    expect(lines.length).toBeGreaterThan(100)
    expect(lines.filter(l => /payment|deposit|refund|ödeme|depozito|iade|دفع|پرداخت|оплат|paiement|pago|zahlung|πληρωμ/i.test(l))).toEqual([])
  })
})
