// Slice 4 admin screens: the A3 send rule and 8-item cap (rendered), the text helpers behind A1/A2, and the organiser's removed-row reason line.
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }))
jest.mock('../lib/supabase', () => ({ supabase: {} }))
jest.mock('../utils/adminNotify', () => ({ notifyUser: jest.fn() }))
jest.mock('../components/ui/BottomSheet', () => ({ __esModule: true, default: ({ visible, children }) => (visible === true ? children : null) }))
jest.mock('../components/ui/Button', () => ({ __esModule: true, default: props => require('react').createElement('Button', props) }))

import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import OrganiserFixSheet from '../components/admin/OrganiserFixSheet'
import * as T from '../utils/organiserReviewText'
import { removeReasonText } from '../utils/orgSend'
import { t, hasOwnTranslation } from '../constants/i18n'

const render = () => { let r; act(() => { r = TestRenderer.create(<OrganiserFixSheet visible item={{ id: 'x', version: 1, title: 'T' }} onClose={() => {}} onDone={() => {}} />) }); return r }
const chip = (r, label) => r.root.find(n => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === label && typeof n.props.onPress === 'function')
const press = (r, label) => act(() => { chip(r, label).props.onPress() })
const send = r => r.root.findAll(n => n.type === 'Button')[0]
const text = r => r.root.findAll(n => n.type === 'Text').map(n => [].concat(n.props.children).join('')).join('|')

describe('A3: the send rule', () => {
  test('nothing picked: send is disabled; a field with one reason is ready at once', () => {
    const r = render()
    expect(send(r).props.disabled).toBe(true)
    press(r, 'Venue')
    expect(send(r).props.disabled).toBe(false)
    expect(send(r).props.title).toBe('Send to organiser · 1 item')
  })
  test('a field with two reasons is blocked until one is chosen, with the red line', () => {
    const r = render()
    press(r, 'Poster')
    expect(send(r).props.disabled).toBe(true)
    expect(text(r)).toContain('Pick a reason for each field, or write both texts for Other.')
    act(() => { r.root.findAll(n => n.props.accessibilityRole === 'radio' && n.props.onPress)[0].props.onPress() })
    expect(send(r).props.disabled).toBe(false)
  })
  test('Other needs both texts', () => {
    const r = render()
    press(r, 'Other')
    expect(send(r).props.disabled).toBe(true)
    const inputs = () => r.root.findAll(n => n.type === 'TextInput')
    act(() => { inputs()[0].props.onChangeText('Kapanış saatini de ekler misin?') })
    expect(send(r).props.disabled).toBe(true)
    act(() => { inputs()[1].props.onChangeText('Add the closing time too?') })
    expect(send(r).props.disabled).toBe(false)
  })
  test('the 9th chip is disabled (the server takes at most 8 items)', () => {
    const r = render()
    press(r, 'More fields…')
    for (const f of ['Title', 'Date and time', 'Venue', 'How to find it', 'Price', 'Category', 'Ticket link', 'Organiser name']) press(r, f)
    expect(send(r).props.title).toBe('Send to organiser · 8 items')
    expect(chip(r, 'Photos').props.disabled).toBe(true)
    expect(T.toggleFixField({ fields: Array(8).fill('x'), reasons: {}, other: { tr: '', en: '' } }, 'photos').fields).toHaveLength(8)
  })
  test('items sent: preset reasons by key, Other with both notes', () => {
    let sel = T.emptyFixSelection()
    sel = T.toggleFixField(sel, 'venue'); sel = T.toggleFixField(sel, 'poster'); sel = T.setFixReason(sel, 'poster', 'poster_rules')
    sel = T.toggleFixField(sel, 'other'); sel = { ...sel, other: { tr: ' Metin ', en: 'Text' } }
    expect(T.buildFixItems(sel)).toEqual([
      { field: 'venue', reason_key: 'venue_wrong' }, { field: 'poster', reason_key: 'poster_rules' },
      { field: 'other', reason_key: 'other', note_tr: 'Metin', note_en: 'Text' },
    ])
  })
})

describe('A1 / A2 texts', () => {
  const now = Date.parse('2026-12-20T12:00:00Z')
  test('a new event card: place, linked, sent ago; the red tag only for the 24 h case', () => {
    const item = { kind: 'new', resent: false, title: 'Jazz', start_date: '2026-12-26T19:00:00Z', venue_name: 'Sahne Bar, Girne', owner_place_name: 'Sahne Bar', submitted_at: '2026-12-20T10:00:00Z', prev_fix_items: [] }
    expect(T.cardTags(item)).toEqual(['New'])
    expect(T.cardLines(item, now)[2]).toBe('Sahne Bar · linked place · sent 2 h ago')
    expect(T.startsInHours('2026-12-21T08:00:00Z', now)).toBe(20)
  })
  test('a resent card: "k of n fixed"; an edit: the changed fields against the live version', () => {
    const resent = { kind: 'new', resent: true, title: 'M', organizer_name: 'Kıbrıs Etkinlik', prev_fix_items: [{ field: 'venue', changed: true }, { field: 'poster', changed: true }] }
    expect(T.cardTags(resent)).toEqual(['Sent again after a fix'])
    expect(T.cardLines(resent, now)[2]).toBe('Kıbrıs Etkinlik · not linked · 2 of 2 fixed')
    expect(T.fixedCount([{ changed: true }, { changed: false }, { field: 'other', changed: null }])).toEqual({ k: 2, n: 3 })
    const edit = { kind: 'edit', title: 'S', start_date: '2026-12-31T20:00:00Z', is_free: false, price_amount: 200, price_currency: 'TRY', photos: [],
      live: { title: 'S', start_date: '2026-12-31T19:00:00Z', is_free: false, price_amount: 150, price_currency: 'TRY', images: [] } }
    expect(T.changedFields(edit)).toEqual(['time', 'price'])
    expect(T.cardLines(edit, now)[2]).toBe('Changed: time, price · live version stays up')
    expect(T.cardTags({ ...edit, resent: true })).toEqual(['Change to a live event', 'Sent again after a fix'])
  })
  test('the previous fix list in English: preset text, Other = note_en, Other shows "Marked fixed"', () => {
    expect(T.prevFixLine({ field: 'venue', reason_key: 'venue_wrong' })).toBe('Venue: The venue doesn’t match. Choose the right place or fix the pin.')
    expect(T.prevFixLine({ field: 'other', reason_key: 'other', note_en: 'Add the closing time' })).toBe('Other: Add the closing time')
    expect(T.prevFixChanged({ field: 'other', changed: null })).toBe('Marked fixed')
    expect(T.prevFixChanged({ field: 'venue', changed: true })).toBe('Changed')
  })
  test('the remove form: a preset needs a note; Other needs both texts', () => {
    expect(T.removeFormReady({ reason: 'spam', note: '' })).toBe(false)
    expect(T.removeFormReady({ reason: 'spam', note: 'x' })).toBe(true)
    expect(T.removeFormReady({ reason: 'other', note_tr: 'a', note_en: '' })).toBe(false)
    expect(T.removeFormReady({ reason: 'other', note_tr: 'a', note_en: 'b' })).toBe(true)
    expect(T.removeFormReady({ reason: null })).toBe(false)
  })
})

describe('the organiser sees why a removed event was removed', () => {
  const has = lang => k => hasOwnTranslation(k, lang)
  const tr = lang => k => t(k, lang)
  test('a preset reason is shown in the reader\'s language', () => {
    expect(removeReasonText({ admin_reason: 'duplicate' }, has('Turkish'), tr('Turkish'), 'Turkish')).toBe(t('evOrgRemoveReason_duplicate', 'Turkish'))
    expect(removeReasonText({ admin_reason: 'duplicate' }, has('English'), tr('English'), 'English')).toBe('This event is already on ADA.')
  })
  test('Other: the Turkish text for a Turkish reader, English for everyone else, with fallbacks', () => {
    const raw = { admin_reason: 'other', admin_note_tr: 'Metin', admin_note_en: 'Text' }
    expect(removeReasonText(raw, has('Turkish'), tr('Turkish'), 'Turkish')).toBe('Metin')
    expect(removeReasonText(raw, has('German'), tr('German'), 'German')).toBe('Text')
    expect(removeReasonText({ admin_reason: 'other', admin_note_tr: 'Metin' }, has('German'), tr('German'), 'German')).toBe('Metin')
  })
  test('an older removal (no reason) adds no line', () => {
    expect(removeReasonText({ admin_note: 'x' }, has('English'), tr('English'), 'English')).toBe('')
    expect(removeReasonText({ admin_reason: 'unknown_key' }, has('English'), tr('English'), 'English')).toBe('')
  })
})

describe('Low: wording helpers', () => {
  const now = Date.parse('2026-12-20T12:00:00Z')
  test('a start that has passed says "Already started", not "Starts in 0 h"', () => {
    expect(T.startsLabel('2026-12-20T08:00:00Z', now)).toBe('Already started')
    expect(T.startsLabel('2026-12-20T12:00:00Z', now)).toBe('Already started')
    expect(T.startsLabel('2026-12-21T08:00:00Z', now)).toBe('Starts in 20 h')
    expect(T.startsLabel('not a date', now)).toBeNull()
  })
  test('a long name is cut inside a title and a short one is kept', () => {
    expect(T.clipTitle('Short')).toBe('Short')
    expect(T.clipTitle('x'.repeat(80)).length).toBe(40)
    expect(T.clipTitle('x'.repeat(80)).endsWith('…')).toBe(true)
  })
})
