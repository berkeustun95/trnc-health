const fs = require('fs')
const os = require('os')
const path = require('path')
const { runEsm, runScript, ROOT } = require('./helpers/runMjs')

// Each script's --self plants every red fixture it knows and fails when one yields no valid code
// (items vs. problems), so a green --self is the "every red path names itself" proof.
const SCRIPTS = [
  ['scripts/check-duyurular-health.mjs', /named-alert items/],
  ['scripts/check-duyurular-staleness.mjs', /items: go-live/],
  ['scripts/check-feed-freshness.mjs', /items: all fresh/],
  ['scripts/check-eatery-partner-ids.mjs', /16 controls|\d+ controls/],
  ['scripts/check-hotels-staleness.mjs', /items: old list/],
  ['scripts/check-novest-photos.mjs', /items: both/],
  ['scripts/check-novest-descriptions.mjs', /items: contact data/],
  ['scripts/check-duty-push-send-once.mjs', /5 item cases/],
  ['scripts/check-notify-health.mjs', /items: no failed flow/],
  ['scripts/check-data-jobs-watchdog.mjs', /verdict: red writes watchdog_late/, '--selftest'],
]

describe.each(SCRIPTS)('%s --self', (script, marker, flag = '--self') => {
  it('passes, prints its item cases, and exits the same with and without HEALTH_VERDICT_DIR', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hvs-'))
    const without = runScript(script, [flag], { HEALTH_VERDICT_DIR: '' })
    const withDir = runScript(script, [flag], { HEALTH_VERDICT_DIR: dir })
    expect(without.status).toBe(0)
    expect(withDir.status).toBe(without.status)
    expect(without.stdout + without.stderr).toMatch(marker)
    expect(fs.readdirSync(dir)).toEqual([])
  })
})

// --self runs on into the live read (no service key here, so it exits 1 the same way with and without a dir)
describe('check-novest-staleness --self', () => {
  it('prints its item cases and exits the same with and without HEALTH_VERDICT_DIR', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hvs-'))
    const a = runScript('scripts/check-novest-staleness.mjs', ['--self'], { HEALTH_VERDICT_DIR: '' })
    const b = runScript('scripts/check-novest-staleness.mjs', ['--self'], { HEALTH_VERDICT_DIR: dir })
    expect(a.stdout).toMatch(/items: stale -> novest_sync_stale/)
    expect(a.stdout).not.toMatch(/✗/)
    expect(b.status).toBe(a.status)
    expect(fs.readdirSync(dir)).toEqual([])
  })
})

// cars-staleness and the photo-metadata --check read prod only (no --self): pin that every red path of
// the source pairs with a code from the closed list, and that each check key is written.
describe('prod-only checks: every red path names a code', () => {
  const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8')
  it('check-cars-staleness: each red.push is paired with a listed code, written under cars_health', () => {
    const s = src('scripts/check-cars-staleness.mjs')
    const pushes = s.match(/red\.push\(/g) || []
    const codes = [...s.matchAll(/items\.push\(\{ code: '([a-z_]+)'/g)].map(m => m[1])
    expect(pushes.length).toBe(3)
    expect(codes).toEqual(['cars_queue_old', 'cars_expiry_cron', 'cars_cleanup_late'])
    expect(s).toMatch(/writeVerdict\('cars_health', items\)/)
  })
  it('strip-vehicle-photo-metadata: the --check red (dirty or refused) names cars_photo_meta', () => {
    const s = src('scripts/strip-vehicle-photo-metadata.mjs')
    expect(s).toMatch(/writeVerdict\('cars_photo_meta', dirty\.length \|\| refused\.length \? \[\{ code: 'cars_photo_meta'/)
  })
})

describe('check-eatery-partners --offline', () => {
  it('still passes and writes no verdict', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hvs-'))
    const r = runScript('scripts/check-eatery-partners.mjs', ['--offline'], { HEALTH_VERDICT_DIR: dir })
    expect(r.status).toBe(0)
    expect(fs.readdirSync(dir)).toEqual([])
  })
})

const MD = "import * as m from './scripts/duyurular/lib/healthverdict.mjs'\n"
const md = body => runEsm(`${MD}const out = await (async () => { ${body} })(); console.log(JSON.stringify(out))`)
const ROWS = `const rows = (n, err = '[not a feed] x') => Array.from({length:n}, (_, i) => ({ key: 'k' + i, url: 'https://s' + i + '.example/', last_ok_at: '2026-11-0' + (i + 1) + 'T00:00:00Z', last_error: err }))
const base = { failingRows: rows(7), active: 60, fetchOk: true, changed: false, thr: { min: 5, share: 0.2 }, todayStr: '2026-11-29' }`

describe('manyDownItem', () => {
  it("today's case: 7 down, not a feed, fetch ok, no fetcher commit -> outside, n=7, since = threshold anchor", () => {
    expect(md(`${ROWS}; return m.manyDownItem(base)`)).toEqual({ code: 'duyurular_many_down', kind: 'outside', n: 7, since: '2026-11-05' })
  })
  it('each of (a), (b), (c) broken alone -> ada', () => {
    expect(md(`${ROWS}; return m.manyDownItem({ ...base, fetchOk: false }).kind`)).toBe('ada')
    expect(md(`${ROWS}; return m.manyDownItem({ ...base, failingRows: [...rows(6), { key: 'k6', url: 'https://s6.example/', last_ok_at: '2026-11-01T00:00:00Z', last_error: 'insert: 23505 x' }] }).kind`)).toBe('ada')
    expect(md(`${ROWS}; return m.manyDownItem({ ...base, changed: true }).kind`)).toBe('ada')
  })
  it('unknown fetcher state (API error / no token) -> ada', () => {
    expect(md(`${ROWS}; return m.manyDownItem({ ...base, changed: null }).kind`)).toBe('ada')
  })
  it('below the threshold -> no item', () => {
    expect(md(`${ROWS}; return m.manyDownItem({ ...base, failingRows: rows(3), active: 60 })`)).toBeNull()
  })
  it('fetcherChangedSince: API error and missing token are null, a commit is true, none is false', () => {
    expect(md(`
      const f = (...a) => { let i = 0; return async () => { const x = a[Math.min(i++, a.length - 1)]; if (x === 'throw') throw new Error('x'); return { ok: x !== 'err', json: async () => x === 'err' ? {} : x } } }
      const go = (fi, o = {}) => m.fetcherChangedSince('2026-11-05T00:00:00Z', { token: 't', repo: 'o/r', fetchImpl: fi, ...o })
      return [await go(f([])), await go(f([], [{}])), await go(f('err')), await go(f('throw')), await go(f([]), { token: '' })]`))
      .toEqual([false, true, null, null, null])
  })
})
