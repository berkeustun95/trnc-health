const { runEsm, runScript } = require('./helpers/runMjs')

const send = (tickets, { tokens = ['ExponentPushToken[A]', 'ExponentPushToken[B]'], insertError = null, throws = false } = {}) => runEsm(`
  import { sendTest, testBody, report } from './scripts/novest-test-alert.mjs'
  const inserted = [], pushed = []
  const table = name => {
    let result = name === 'profiles' ? { data: ${JSON.stringify(tokens)}.map((t, i) => ({ id: 'admin-' + i, push_token: t })), error: null } : { data: [], error: null }
    const q = new Proxy({}, { get: (_, k) => k === 'then' ? (ok, no) => Promise.resolve(result).then(ok, no)
      : (...a) => { if (k === 'insert') { inserted.push(...a[0]); result = { error: ${JSON.stringify(insertError)} } } return q } })
    return q
  }
  globalThis.fetch = async (url, init) => { pushed.push(...JSON.parse(init.body)); if (${throws}) throw new TypeError('secret'); return new Response(JSON.stringify({ data: ${JSON.stringify(tickets)} }), { status: 200 }) }
  const stub = globalThis.fetch
  const result = await sendTest({ from: table }, testBody(new Date('2026-12-25T10:05:00Z')))
  console.log(JSON.stringify({ result, said: report(result), inserted, pushed, restored: globalThis.fetch === stub }))`)

const ok = { status: 'ok', id: 'x' }, bad = { status: 'error', message: 'secret', details: { error: 'DeviceNotRegistered' } }

describe('novest-test-alert', () => {
  it('sends the real alert, marked TEST, to admins only and restores fetch', () => {
    const r = send([ok, ok])
    expect(r.result).toEqual({ codes: [], push: 'accepted' })
    expect(r.said.exitCode).toBe(0)
    expect(r.inserted).toHaveLength(2)
    expect(r.pushed).toHaveLength(2)
    for (const x of [...r.inserted, ...r.pushed]) {
      expect(x.title).toBe('Novest: unknown listing status')
      expect(x.body).toMatch(/^TEST 25 Dec,? 12:05:00: nothing is wrong/)
    }
    expect(r.pushed[0].data).toEqual({ screen: 'admin', tab: 'datajobs' })
    expect(r.restored).toBe(true)
  })
  it.each([
    ['refused', [bad, bad], {}, []],
    ['refused', [], {}, []],
    ['partly_accepted', [ok, bad], {}, []],
    ['not_sent', [], { tokens: [null, null] }, []],
    ['not_sent', [ok], { insertError: { code: '42501' } }, ['unknown_status_alert_write_failed']],
    ['no_answer', [ok], { throws: true }, ['unknown_status_alert_failed']],
  ])('says %s, goes red and never prints the raw error', (push, tickets, opts, codes) => {
    const r = send(tickets, opts)
    expect(r.result).toEqual({ codes, push })
    expect(r.said.exitCode).toBe(1)
    expect(r.said.lines[0]).toBe(`push: ${push}`)
    expect(r.said.lines.join(' ')).not.toMatch(/secret|DeviceNotRegistered|ExponentPushToken/)
  })
  it('sends nothing unless APPLY is exactly true, inside GitHub Actions', () => {
    for (const APPLY of ['', 'yes', 'TRUE']) expect(runScript('scripts/novest-test-alert.mjs', [], { APPLY }).status).toBe(1)
    expect(runScript('scripts/novest-test-alert.mjs', ['--apply'], { APPLY: 'false' }).status).toBe(1)
    const local = runScript('scripts/novest-test-alert.mjs', [], { APPLY: 'true', GITHUB_ACTIONS: '' })
    expect(local.status).toBe(1)
    expect(local.stderr).toMatch(/REFUSED: this run would write/)
    const dry = runScript('scripts/novest-test-alert.mjs', [], { APPLY: 'false' })
    expect(dry.status).toBe(0)
    expect(dry.stdout).toMatch(/DRY RUN: nothing was sent/)
  })
})
