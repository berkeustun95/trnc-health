import { assertEquals } from 'https://deno.land/std@0.177.0/testing/asserts.ts'
import { inNoticeWindow, noticeMessage, type NoticeRow } from './notices.ts'

const row = (o: Partial<NoticeRow>): NoticeRow => ({ id: 1, kind: 'left_feed', event_id: 'e', title: 'Murda Konseri', start_date: '2026-12-20T19:00:00Z', page_url: 'https://example.test/p', page_up: false, ...o })

Deno.test('left_feed: title · local date, page up|gone, url', () => {
  assertEquals(noticeMessage(row({})).body, 'Murda Konseri · 20 Dec, 21:00 left the Gişe feed. Page: gone. https://example.test/p')
  assertEquals(noticeMessage(row({ page_up: true, page_url: null })).body, 'Murda Konseri · 20 Dec, 21:00 left the Gişe feed. Page: up.')
})

Deno.test('left_feed: page_up null says not checked', () => {
  assertEquals(noticeMessage(row({ page_up: null, page_url: null })).body, 'Murda Konseri · 20 Dec, 21:00 left the Gişe feed. Page: not checked.')
})

Deno.test('auto_hidden, back and cap_stopped are English and carry no counts', () => {
  assertEquals(noticeMessage(row({ kind: 'auto_hidden' })).body, 'Murda Konseri · 20 Dec, 21:00 was hidden automatically.')
  assertEquals(noticeMessage(row({ kind: 'back' })).body, 'Murda Konseri · 20 Dec, 21:00 is back on the Gişe feed and is visible again.')
  assertEquals(noticeMessage(row({ kind: 'cap_stopped', title: null, start_date: null })).body.includes('stopped'), true)
})

Deno.test('notice window is 10:00-19:59 Famagusta, both zones', () => {
  assertEquals(inNoticeWindow(new Date('2026-12-10T07:59:00Z')), false)   // 09:59 winter
  assertEquals(inNoticeWindow(new Date('2026-12-10T08:00:00Z')), true)
  assertEquals(inNoticeWindow(new Date('2026-12-10T17:59:00Z')), true)
  assertEquals(inNoticeWindow(new Date('2026-12-10T18:00:00Z')), false)
  assertEquals(inNoticeWindow(new Date('2027-07-10T06:59:00Z')), false)   // 09:59 summer
  assertEquals(inNoticeWindow(new Date('2027-07-10T07:00:00Z')), true)
  assertEquals(inNoticeWindow(new Date('2027-07-10T16:59:00Z')), true)
  assertEquals(inNoticeWindow(new Date('2027-07-10T17:00:00Z')), false)
})
