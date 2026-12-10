// Pure helpers behind the admin Home and the admin tab bar (utils/adminHome.js). Each "never" case is written so a
// regression flips it: a failed read must never read as clear, an unlisted job key must never reach a URL.
import { homeHeadline, badgeText, isMissingRpc, githubWorkflowUrl, errorClassWords, nextCronRun, nextRunText } from '../utils/adminHome'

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
