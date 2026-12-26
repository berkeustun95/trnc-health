const fs = require('fs')
const os = require('os')
const path = require('path')
const { pathToFileURL } = require('url')
const { spawnSync } = require('child_process')
const { runEsm, ROOT } = require('./helpers/runMjs')

const notice = (state, old, today) => runEsm(`
  import { notice } from './scripts/eatery-not-live-notice.mjs'
  console.log(JSON.stringify(notice(${JSON.stringify(state)}, ${JSON.stringify(old)}, ${JSON.stringify(today)})))`)
const A = { label: 'partner #1', ref: 'aaaaaaaa', error: 'HTTP 429' }
const B = { label: 'partner #2', ref: 'bbbbbbbb', error: 'HTTP 503' }
const lineOf = (r, ref) => r.body.split('\n').find(l => l.includes(ref))

describe('eatery-not-live-notice', () => {
  it('counts days through its own body: needs action on day 3, mentions on day 1, 3 and 6 only', () => {
    const seen = []
    let body = ''
    for (const d of ['24', '25', '26', '27', '28', '29']) {
      const r = notice([A], body, `2026-12-${d}`)
      body = r.body
      seen.push([/day (\d+) in a row/.exec(body)[1], body.includes('NEEDS ACTION'), r.comment.includes('@berkeustun95')])
    }
    expect(seen).toEqual([['1', false, true], ['2', false, false], ['3', true, true], ['4', true, false], ['5', true, false], ['6', true, true]])
  })
  it('says which partner, that it is not live and that the cause is outside ADA', () => {
    expect(lineOf(notice([A], '', '2026-12-24'), 'aaaaaaaa')).toBe('- partner #1 (ref aaaaaaaa): NOT live in ADA. Its own site is unreadable (HTTP 429) since 2026-12-24, day 1 in a row. The cause is outside ADA.')
  })
  it('a second run on the same day changes nothing and mentions nobody', () => {
    const first = notice([A], '', '2026-12-24')
    expect(notice([A], first.body, '2026-12-24')).toEqual({ body: first.body, comment: '' })
  })
  it('a missed run on day 3 still mentions on day 4', () => {
    const day2 = notice([A], notice([A], '', '2026-12-24').body, '2026-12-25')
    expect(notice([A], day2.body, '2026-12-27').comment).toMatch(/day 4 in a row.*NEEDS ACTION/)
  })
  it('a new partner starts at day 1 even when it takes over the number of another', () => {
    const old = notice([A], '', '2026-12-20').body
    const r = notice([{ ...B, label: 'partner #1' }, { ...A, label: 'partner #2' }], old, '2026-12-24')
    expect(lineOf(r, 'bbbbbbbb')).toMatch(/since 2026-12-24, day 1 /)
    expect(lineOf(r, 'aaaaaaaa')).toMatch(/since 2026-12-20, day 5 /)
    expect(r.comment).not.toBe('')
  })
  it('nothing unreadable = empty body (the issue closes), so the next outage starts at day 1', () => {
    expect(notice([], notice([A], '', '2026-12-20').body, '2026-12-24')).toEqual({ body: '', comment: '' })
  })
})

// The whole check with a stubbed network: only the exit code decides whether daily-health is red.
describe('check-eatery-partner-ids: red or warning', () => {
  // The real script may list no website partner, so a temporary copy gets a fake reader as the first entry of the map.
  const slug = 'fixture-site'
  let copy, script
  beforeAll(() => {
    const src = fs.readFileSync(path.join(ROOT, 'scripts/check-eatery-partner-ids.mjs'), 'utf8')
    const anchor = 'const SITE_READERS = {'
    const found = src.split(anchor).length - 1
    if (found !== 1) throw new Error(`expected "${anchor}" exactly once in check-eatery-partner-ids.mjs, found ${found}: no fixture reader planted`)
    copy = fs.mkdtempSync(path.join(os.tmpdir(), 'enl-copy-'))
    fs.mkdirSync(path.join(copy, 'scripts'))
    for (const d of ['scripts/lib', 'constants', 'utils']) fs.symlinkSync(path.join(ROOT, d), path.join(copy, d))
    script = path.join(copy, 'scripts/check-eatery-partner-ids.mjs')
    fs.writeFileSync(script, src.replace(anchor, `${anchor} '${slug}': { kind: 'firestore', project: 'fixture-project', collection: 'fixture-items', webKey: 'fixture-web-key' }, `))
  })
  afterAll(() => { if (copy) fs.rmSync(copy, { recursive: true, force: true }) })
  const run = ({ active, status = 429, ids = ['a'], stored = ['a'], dbStatus = 200 }) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'enl-'))
    const out = path.join(dir, 'state.json')
    const partner = { id: 'abcdef12-0000-4000-8000-000000000000', slug, order_method: 'website', is_active: active }
    const rows = stored.map((p, i) => ({ id: i + 1, name: 'Secret Dish', partner_item_id: p, eatery_partners: partner }))
    const pre = path.join(dir, 'stub.mjs')
    fs.writeFileSync(pre, `
      const real = globalThis.setTimeout
      globalThis.setTimeout = (f, ms, ...a) => real(f, 0, ...a)
      const list = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'content-range': '0-0/' + b.length } })
      globalThis.fetch = async u => {
        u = String(u)
        if (u.includes('/eatery_menu_items')) return list(${JSON.stringify(rows)}, ${dbStatus})
        if (u.includes('/eatery_partners')) return list(${JSON.stringify(active ? [{ slug, name: 'Secret Name', is_active: true }] : [])})
        if (u.startsWith('https://firestore.googleapis.com/')) return new Response(JSON.stringify({ documents: ${JSON.stringify(ids.map(name => ({ name })))} }), { status: ${status} })
        throw new Error('unexpected request')
      }`)
    const r = spawnSync(process.execPath, ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', '--import', pathToFileURL(pre).href, script, '--not-live-out', out], {
      cwd: ROOT, encoding: 'utf8',
      env: { ...process.env, HEALTH_VERDICT_DIR: dir, EXPO_PUBLIC_SUPABASE_URL: 'https://db.invalid', SUPABASE_SERVICE_ROLE_KEY: 'x', EXPO_PUBLIC_SUPABASE_ANON_KEY: 'y' },
    })
    const verdict = path.join(dir, 'eatery_partner_ids.json')
    return {
      status: r.status, log: r.stdout + r.stderr,
      state: fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : null,
      codes: fs.existsSync(verdict) ? JSON.parse(fs.readFileSync(verdict, 'utf8')).items.map(i => i.code) : [],
    }
  }
  const warned = [{ label: 'partner #1', ref: expect.stringMatching(/^[0-9a-f]{8}$/), error: 'HTTP 429' }]

  it('not live + unreadable = green with a warning, and no name or database id in the output', () => {
    const r = run({ active: false })
    expect([r.status, r.state, r.codes]).toEqual([0, warned, []])
    expect(r.log).toMatch(/WARNING partner #1 \(ref [0-9a-f]{8}\): not live in ADA, site unreadable, cause outside ADA \(HTTP 429\)/)
    expect(r.log + JSON.stringify(r.state)).not.toMatch(new RegExp(`${slug}|Secret|abcdef12`))
    expect(run({ active: false }).state).toEqual(r.state)
  })
  it('the same failure is red the moment the partner is live', () => {
    const r = run({ active: true })
    expect([r.status, r.state, r.codes]).toEqual([1, [], ['eatery_site_down']])
  })
  it('not live, but the error is ours (403) = red', () => {
    const r = run({ active: false, status: 403 })
    expect([r.status, r.state, r.codes]).toEqual([1, [], ['eatery_site_read']])
  })
  it('not live with a missing dish = red', () => {
    const r = run({ active: false, status: 200, ids: ['z'] })
    expect([r.status, r.codes]).toEqual([1, ['eatery_id_gone']])
  })
  it('a warning never hides another problem of the same partner', () => {
    const r = run({ active: false, stored: ['a', null] })
    expect([r.status, r.state, r.codes]).toEqual([1, warned, ['eatery_no_id']])
  })
  it('our own database read failing = red, and no list is written (the issue keeps its dates)', () => {
    const r = run({ active: false, dbStatus: 500 })
    expect([r.status, r.state, r.codes]).toEqual([1, null, ['eatery_db_read']])
  })
  it('readable = green, empty list', () => {
    const r = run({ active: false, status: 200 })
    expect([r.status, r.state]).toEqual([0, []])
  })
})
