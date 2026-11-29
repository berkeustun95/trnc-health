const fs = require('fs')
const os = require('os')
const path = require('path')
const { runEsm, runScript } = require('./helpers/runMjs')

// Each script's --self plants every red fixture it knows and fails when one yields no valid code
// (items vs. problems), so a green --self is the "every red path names itself" proof.
const SCRIPTS = [
  ['scripts/check-duyurular-health.mjs', /named-alert items/],
  ['scripts/check-duyurular-staleness.mjs', /items: go-live/],
  ['scripts/check-feed-freshness.mjs', /items: all fresh/],
  ['scripts/check-eatery-partner-ids.mjs', /16 controls|\d+ controls/],
]

describe.each(SCRIPTS)('%s --self', (script, marker) => {
  it('passes, prints its item cases, and exits the same with and without HEALTH_VERDICT_DIR', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hvs-'))
    const without = runScript(script, ['--self'], { HEALTH_VERDICT_DIR: '' })
    const withDir = runScript(script, ['--self'], { HEALTH_VERDICT_DIR: dir })
    expect(without.status).toBe(0)
    expect(withDir.status).toBe(without.status)
    expect(without.stdout + without.stderr).toMatch(marker)
    expect(fs.readdirSync(dir)).toEqual([])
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
const ROWS = `const rows = (n, err = '[not a feed] x') => Array.from({length:n}, (_, i) => ({ last_ok_at: '2026-11-0' + (i + 1) + 'T00:00:00Z', last_error: err }))
const base = { failingRows: rows(7), active: 60, fetchOk: true, changed: false, thr: { min: 5, share: 0.2 }, todayStr: '2026-11-29' }`

describe('manyDownItem', () => {
  it("today's case: 7 down, not a feed, fetch ok, no fetcher commit -> outside, n=7, since = threshold anchor", () => {
    expect(md(`${ROWS}; return m.manyDownItem(base)`)).toEqual({ code: 'duyurular_many_down', kind: 'outside', n: 7, since: '2026-11-05' })
  })
  it('each of (a), (b), (c) broken alone -> ada', () => {
    expect(md(`${ROWS}; return m.manyDownItem({ ...base, fetchOk: false }).kind`)).toBe('ada')
    expect(md(`${ROWS}; return m.manyDownItem({ ...base, failingRows: [...rows(6), { last_ok_at: '2026-11-01T00:00:00Z', last_error: 'insert: 23505 x' }] }).kind`)).toBe('ada')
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
