// send-event-reminders: admin notices about the Gişe feed (Events 2C). English only, to admins, 10:00-19:59 local, only when the
// server switch is live. Pure (no network), so notices_test.ts runs under `deno test`.
import { readableTitle } from '../send-weekend-digest/digest.ts'
import { inPlanCheckWindow, TZ } from './window.ts'

export type NoticeKind = 'left_feed' | 'auto_hidden' | 'cap_stopped' | 'back'
export interface NoticeRow {
  id: number | string
  kind: NoticeKind
  event_id: string | null
  title: string | null
  start_date: string | null
  page_url: string | null
  page_up: boolean | null
}

export const inNoticeWindow = inPlanCheckWindow

const when = (iso: string | null) => {
  const d = iso ? new Date(iso) : null
  if (!d || !Number.isFinite(d.getTime())) return ''
  return new Intl.DateTimeFormat('en-GB', { timeZone: TZ, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d)
}

export function noticeMessage(n: NoticeRow): { title: string; body: string } {
  const head = [n.title ? readableTitle(n.title) : 'An event', when(n.start_date)].filter(Boolean).join(' · ')
  switch (n.kind) {
    case 'left_feed':
      return { title: 'Gişe: event left the feed', body: `${head} left the Gişe feed. Page: ${n.page_up === false ? 'gone' : n.page_up === true ? 'up' : 'not checked'}.${n.page_url ? ` ${n.page_url}` : ''}` }
    case 'auto_hidden':
      return { title: 'Gişe: event hidden', body: `${head} was hidden automatically.` }
    case 'back':
      return { title: 'Gişe: event is back', body: `${head} is back on the Gişe feed and is visible again.` }
    case 'cap_stopped':
      return { title: 'Gişe: automatic hiding stopped', body: 'Too many Gişe events left the feed at once. Automatic hiding stopped at the limit; check the hidden list.' }
  }
}
