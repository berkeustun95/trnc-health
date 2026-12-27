// Pure helpers behind the admin Home and the admin tab bar (utils/adminHome.js). Each "never" case is written so a
// regression flips it: a failed read must never read as clear, an unlisted job key must never reach a URL.
import { homeHeadline, homeSummary, jumpTiles, waitingOrders, quietFooter, badgeText, isMissingRpc, githubWorkflowUrl, errorClassWords, nextCronRun, nextRunText } from '../utils/adminHome'

const ok = { reports: 0, cars: 0, mkPhotos: 0, jobsAttention: 0, partnersFailed: false }

describe('homeHeadline', () => {
  test('all zero is clear; a number of things is needs', () => {
    expect(homeHeadline(ok)).toEqual({ kind: 'clear', count: 0 })
    expect(homeHeadline({ ...ok, reports: 7, cars: 2, jobsAttention: 2 })).toEqual({ kind: 'needs', count: 4 })
  })
  test('never clear when any read is null', () => {
    for (const k of ['reports', 'cars', 'mkPhotos', 'jobsAttention']) {
      expect(homeHeadline({ ...ok, [k]: null }).kind).toBe('error')
    }
    expect(homeHeadline({ ...ok, partnersFailed: true }).kind).toBe('error')
    expect(homeHeadline({ ...ok, reports: 3, cars: null }).kind).toBe('error')
  })
  test('mkPhotos undefined (Bandabuliya off) is neither counted nor failed', () => {
    expect(homeHeadline({ ...ok, mkPhotos: undefined })).toEqual({ kind: 'clear', count: 0 })
    expect(homeHeadline({ ...ok, mkPhotos: 4 })).toEqual({ kind: 'needs', count: 1 })
    // organiser events: undefined = the feature is off, null = could not be read, a number = waiting for review
    expect(homeHeadline({ ...ok, events: undefined })).toEqual({ kind: 'clear', count: 0 })
    expect(homeHeadline({ ...ok, events: null }).kind).toBe('error')
    expect(homeHeadline({ ...ok, events: 3 })).toEqual({ kind: 'needs', count: 1 })
  })
})

describe('badgeText', () => {
  test('hidden at 0, number, 99+, ! when unreadable', () => {
    expect(badgeText(0)).toBeNull()
    expect(badgeText(1)).toBe('1')
    expect(badgeText(99)).toBe('99')
    expect(badgeText(100)).toBe('99+')
    expect(badgeText(null)).toBe('!')
    expect(badgeText(undefined)).toBe('!')
  })
})

describe('isMissingRpc', () => {
  test('missing function codes only', () => {
    expect(isMissingRpc({ code: 'PGRST202' })).toBe(true)
    expect(isMissingRpc({ code: '42883' })).toBe(true)
    expect(isMissingRpc({ code: '42501', message: 'NOT_ADMIN' })).toBe(false)
    expect(isMissingRpc({ message: 'boom' })).toBe(false)
    expect(isMissingRpc(null)).toBe(false)
  })
})

describe('githubWorkflowUrl', () => {
  test('allowlisted keys only', () => {
    expect(githubWorkflowUrl('daily-health')).toBe('https://github.com/berkeustun95/trnc-health/actions/workflows/daily-health.yml')
    for (const k of ['gisekibris-feed', 'duyurular-fetch', 'novest-images', 'araclar-photo-cleanup', 'duyurular-paused-recheck']) {
      expect(githubWorkflowUrl(k)).toContain(`/workflows/${k}.yml`)
    }
  })
  test('rejects anything else', () => {
    for (const k of ['daily-health/../x', 'sync-novest', 'duty-push', '', null, undefined, 42, 'daily-health ']) expect(githubWorkflowUrl(k)).toBeNull()
  })
})

describe('errorClassWords', () => {
  test('known, http_NNN, fallback, empty', () => {
    expect(errorClassWords('job_failure')).toBe('The run failed')
    expect(errorClassWords('http_500')).toBe('The server answered HTTP 500')
    expect(errorClassWords('weird_thing')).toBe('Error: weird_thing')
    expect(errorClassWords(null)).toBeNull()
    expect(errorClassWords('')).toBeNull()
  })
})

describe('nextCronRun (UTC)', () => {
  const now = Date.UTC(2026, 11, 10, 12, 0, 0) // Thu 10 Dec 2026 12:00 UTC
  test('daily', () => expect(nextCronRun('15 4 * * *', now)).toBe('2026-12-11T04:15:00.000Z'))
  test('minute list', () => expect(nextCronRun('7,37 * * * *', now)).toBe('2026-12-10T12:07:00.000Z'))
  test('hour list', () => expect(nextCronRun('20 5,15 * * *', now)).toBe('2026-12-10T15:20:00.000Z'))
  test('weekly Monday', () => expect(nextCronRun('0 6 * * 1', now)).toBe('2026-12-14T06:00:00.000Z'))
  test('earliest of a joined schedule', () => expect(nextCronRun('15 4 * * * | 7,37 * * * *', now)).toBe('2026-12-10T12:07:00.000Z'))
  test('unsupported -> null', () => {
    expect(nextCronRun('*/5 * * * *', now)).toBeNull()
    expect(nextCronRun('0 6 1 * *', now)).toBeNull()
    expect(nextCronRun('daily', now)).toBeNull()
    expect(nextCronRun(null, now)).toBeNull()
    expect(nextCronRun('15 4 * * * | */5 * * * *', now)).toBeNull()
  })
  test('nextRunText formats in Cyprus time', () => {
    expect(nextRunText('15 4 * * *', now)).toMatch(/11 Dec.*06:15/)
    expect(nextRunText('nope', now)).toBeNull()
  })
})

describe('homeSummary', () => {
  const NOW = Date.UTC(2026, 11, 10, 11, 59)   // 13:59 in Famagusta (UTC+2 in December)
  test('error: pull down to try again, never a count', () => {
    expect(homeSummary({ ...ok, reports: null, nowMs: NOW })).toBe('Pull down to try again')
    expect(homeSummary({ ...ok, reports: 3, partnersFailed: true, nowMs: NOW })).toBe('Pull down to try again')
  })
  test('needs: non-zero queues joined, singular and plural, zeros dropped', () => {
    expect(homeSummary({ ...ok, reports: 3, cars: 1, mkPhotos: 2, jobsAttention: 1, nowMs: NOW }))
      .toBe('3 reports \u00B7 1 car listing \u00B7 2 Bandabuliya photos \u00B7 1 data job')
    expect(homeSummary({ ...ok, reports: 1, jobsAttention: 2, nowMs: NOW })).toBe('1 report \u00B7 2 data jobs')
    expect(homeSummary({ ...ok, cars: 4, mkPhotos: undefined, nowMs: NOW })).toBe('4 car listings')
  })
  test('organiser events are named in the summary', () => {
    expect(homeSummary({ ...ok, events: 1, nowMs: NOW })).toBe('1 organiser event')
    expect(homeSummary({ ...ok, reports: 1, events: 2, nowMs: NOW })).toBe('1 report \u00B7 2 organiser events')
  })
  test('clear: nothing waiting with the Famagusta time', () => {
    expect(homeSummary({ ...ok, nowMs: NOW })).toBe('Nothing waiting \u00B7 checked 13:59')
    expect(homeSummary({ ...ok, nowMs: Date.UTC(2026, 6, 1, 21, 5) })).toBe('Nothing waiting \u00B7 checked 00:05')   // summer UTC+3, midnight is 00 not 24
  })
})

describe('jumpTiles', () => {
  const base = { reports: 0, partners: { off: 0 }, jobs: [{ attention: false }] }
  const by = (d, k) => jumpTiles(d).find(t => t.key === k)
  test('five tiles in order, each with an icon', () => {
    expect(jumpTiles(base).map(t => t.key)).toEqual(['reports', 'partners', 'users', 'jobs', 'orders'])
    expect(jumpTiles(base).every(t => typeof t.icon === 'string')).toBe(true)
  })
  test('reports: waiting is danger, none is calm, unreadable is danger', () => {
    expect(by({ ...base, reports: 5 }, 'reports')).toMatchObject({ status: '5 waiting', danger: true })
    expect(by(base, 'reports')).toMatchObject({ status: 'Nothing waiting', danger: false })
    expect(by({ ...base, reports: null }, 'reports')).toMatchObject({ status: 'Could not be checked', danger: true })
  })
  test('partners: hidden count, all shown, missing RPC is grey, failed is danger', () => {
    expect(by({ ...base, partners: { off: 2 } }, 'partners')).toMatchObject({ status: '2 switched off', danger: false })
    expect(by(base, 'partners')).toMatchObject({ status: 'All shown', danger: false })
    expect(by({ ...base, partners: { missing: true } }, 'partners')).toMatchObject({ status: 'Not available yet', danger: false })
    expect(by({ ...base, partners: { failed: true } }, 'partners')).toMatchObject({ status: 'Could not be read', danger: true })
  })
  test('orders: stuck is danger, new is calm, missing RPC is grey, failed is danger', () => {
    expect(by({ ...base, orders: [{ stuck: true }, { stuck: false }, { stuck: false }] }, 'orders')).toMatchObject({ status: '1 stuck \u00B7 2 new', danger: true })
    expect(by({ ...base, orders: [{ stuck: false }] }, 'orders')).toMatchObject({ status: '1 new', danger: false })
    expect(by({ ...base, orders: [] }, 'orders')).toMatchObject({ status: 'Nothing waiting', danger: false })
    expect(by(base, 'orders')).toMatchObject({ status: 'Not available yet', danger: false })
    expect(by({ ...base, orders: null }, 'orders')).toMatchObject({ status: 'Could not be checked', danger: true })
  })
  test('users: a fixed line, never danger', () => {
    expect(by(base, 'users')).toMatchObject({ status: 'Find, role, block', danger: false })
  })
  test('data jobs: names failed, late, paused and never-reported jobs; "All running" only when all are fresh', () => {
    expect(by({ ...base, jobs: [{ attention: true }, { attention: true }, { attention: false }, {}] }, 'jobs')).toMatchObject({ status: '2 need attention', danger: true })
    expect(by({ ...base, jobs: [{ attention: true, state: 'failed' }, { attention: true, state: 'stale' }] }, 'jobs')).toMatchObject({ status: '1 failed · 1 late', danger: true })
    expect(by({ ...base, jobs: [{ attention: false, state: 'inactive' }, { attention: false, state: 'ok' }] }, 'jobs')).toMatchObject({ status: '1 paused', danger: false })
    expect(by({ ...base, jobs: [{ attention: false, state: 'paused' }, { attention: false, state: 'no_record' }, { attention: false, state: 'no_record' }] }, 'jobs')).toMatchObject({ status: '1 paused · 2 no record', danger: false })
    expect(by({ ...base, jobs: [{ attention: true, state: 'inactive' }] }, 'jobs')).toMatchObject({ status: '1 need attention', danger: true })
    expect(by({ ...base, jobs: [{ attention: false, state: 'ok' }] }, 'jobs')).toMatchObject({ status: 'All running', danger: false })
    expect(by({ ...base, jobs: [] }, 'jobs')).toMatchObject({ status: 'All running', danger: false })
    expect(by({ ...base, jobs: null }, 'jobs')).toMatchObject({ status: 'Could not be read', danger: true })
  })
})

describe('quietFooter', () => {
  test('shown only when the partner read succeeded and nothing is hidden', () => {
    expect(quietFooter({ partners: { off: 0 } })).toBe(true)
    expect(quietFooter({ cars: 3, mkPhotos: 2, partners: { off: 0 } })).toBe(true)   // those have their own rows
  })
  test('hidden when the read failed or is missing, or partners are hidden', () => {
    expect(quietFooter({ partners: { failed: true } })).toBe(false)
    expect(quietFooter({ partners: { missing: true } })).toBe(false)
    expect(quietFooter({ partners: { off: 2 } })).toBe(false)
    expect(quietFooter({})).toBe(false)
  })
  test('hidden when the headline is an error, even with healthy partners', () => {
    expect(quietFooter({ partners: { off: 0 }, headlineKind: 'error' })).toBe(false)
  })
  test('shown for needs and clear headlines with healthy partners', () => {
    expect(quietFooter({ partners: { off: 0 }, headlineKind: 'needs' })).toBe(true)
    expect(quietFooter({ partners: { off: 0 }, headlineKind: 'clear' })).toBe(true)
  })
})

describe('waitingOrders', () => {
  const people = (rows, total = rows.length) => ({ total, rows })
  const NOW = Date.UTC(2026, 11, 27, 12, 0)
  const S = 1000
  const row = (outcome, ageSec, more = {}) => ({ code: 'ABC123', created_at: new Date(NOW - ageSec * S).toISOString(), partner_name: 'Test Diner', outcome, is_test: false,
    display_name: 'Private Person', email_masked: 'p***@e***.com', ...more })
  const status = (outcome, ageSec) => waitingOrders(people([row(outcome, ageSec)]), NOW)[0]?.status
  test('not delivered: new until 5 minutes, then stuck', () => {
    expect(status('in_progress', 299)).toBe('New order')
    expect(status('in_progress', 300)).toBe('Stuck: not delivered')
  })
  test('delivered but not confirmed: new until 10 minutes, then stuck', () => {
    expect(status('delivered', 599)).toBe('New order')
    expect(status('delivered', 600)).toBe('Stuck: not confirmed')
  })
  test('automatic send failed: stuck at once', () => expect(status('fell_back', 1)).toBe('Stuck: automatic send failed'))
  test('leaves when confirmed, and 24 hours after the order', () => {
    expect(status('confirmed', 60)).toBeUndefined()
    for (const o of ['in_progress', 'delivered', 'fell_back']) {
      expect(status(o, 86399)).toMatch(/^Stuck/)
      expect(status(o, 86400)).toBeUndefined()
    }
  })
  test('stuck first, newest first inside each group', () => {
    const rows = [row('in_progress', 10, { code: 'N1' }), row('delivered', 20, { code: 'N2' }), row('fell_back', 30, { code: 'S1' }), row('delivered', 900, { code: 'S2' })]
    expect(waitingOrders(people(rows), NOW).map(o => o.code)).toEqual(['S1', 'S2', 'N1', 'N2'])
  })
  test('never carries who ordered', () => {
    const out = JSON.stringify(waitingOrders(people([row('fell_back', 60, { is_test: true })]), NOW))
    expect(out).toContain('"test":true')
    expect(out).not.toMatch(/Private|@/)
  })
  test('an unreadable answer is null, never an empty list', () => {
    expect(waitingOrders(undefined, NOW)).toBeNull()
    expect(waitingOrders(people([row('delivered', 5, { created_at: null })]), NOW)).toBeNull()
    expect(waitingOrders(people([]), NOW)).toEqual([])
    expect(waitingOrders({ rows: [] }, NOW)).toBeNull()
  })
  test('a list cut off inside the 24 hours is unreadable, never clear; cut off after them is fine', () => {
    const DAY = 24 * 3600
    const recent = [row('confirmed', 60), row('confirmed', 3600)]
    expect(waitingOrders(people(recent, 3), NOW)).toBeNull()
    expect(waitingOrders(people(recent), NOW)).toEqual([])
    expect(waitingOrders(people([...recent, row('fell_back', DAY)], 9), NOW)).toEqual([])
  })
  test('headline and summary count each order; unreadable is never clear', () => {
    expect(homeHeadline({ ...ok, orders: 2, reports: 4 })).toEqual({ kind: 'needs', count: 3 })
    expect(homeHeadline({ ...ok, orders: undefined })).toEqual({ kind: 'clear', count: 0 })
    expect(homeHeadline({ ...ok, orders: null }).kind).toBe('error')
    expect(homeSummary({ ...ok, orders: 1, nowMs: NOW })).toBe('1 order')
    expect(homeSummary({ ...ok, orders: 2, jobsAttention: 1, nowMs: NOW })).toBe('2 orders \u00B7 1 data job')
  })
})
