const { runEsm, runScript } = require('./helpers/runMjs')

const go = body => runEsm(`import * as k from './scripts/ktff-test-push.mjs'\nconst out = await (async () => { ${body} })(); console.log(JSON.stringify(out))`)
const UUID = '3f2a7c1e-1111-4a2b-8c3d-aaaaaaaaaaaa'
const HEX = 'a'.repeat(64)
const TOKEN = 'ExponentPushToken[AAAAAAAAAAAAAAAAAAAAAA]'

describe('ktff-test-push: APPLY must be exactly true or false', () => {
  it.each(['yes', '', 'TRUE', '1', 'True', ' true', undefined])('refuses %p', v => {
    expect(go(`return k.validateApply(${v === undefined ? 'undefined' : JSON.stringify(v)})`).ok).toBe(false)
  })
  it('accepts the two exact words and refuses any argv', () => {
    expect(go(`return [k.validateApply('true'), k.validateApply('false'), k.validateApply('true', ['--apply']).ok]`)).toEqual([
      { ok: true, apply: true }, { ok: true, apply: false }, false,
    ])
  })
  it('the script exits 2 on a bad APPLY and 2 on an unset one, before any key or network', () => {
    for (const env of [{ APPLY: 'yes' }, { APPLY: '' }, { APPLY: 'TRUE' }]) {
      const r = runScript('scripts/ktff-test-push.mjs', [], { ...env, SUPABASE_SERVICE_ROLE_KEY: '', EXPO_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:9' })
      expect(r.status).toBe(2)
      expect(r.stderr).toMatch(/APPLY must be exactly/)
    }
    const r = runScript('scripts/ktff-test-push.mjs', ['--apply'], { APPLY: 'false' })
    expect(r.status).toBe(2)
  })
})

describe('ktff-test-push: quiet hours 22:30-08:00 Asia/Famagusta', () => {
  it('refuses 22:30 and 07:59, allows 08:00 and 22:29 (winter, UTC+2)', () => {
    const q = iso => go(`return k.isQuietFamagusta(new Date('${iso}'))`)
    expect(q('2026-12-11T20:30:00Z')).toBe(true)
    expect(q('2026-12-11T05:59:00Z')).toBe(true)
    expect(q('2026-12-11T06:00:00Z')).toBe(false)
    expect(q('2026-12-11T20:29:00Z')).toBe(false)
  })
})

describe('ktff-test-push: what is printed', () => {
  const answer = {
    ok: true, outcome: 'dry', quiet_now: false, testers_listed: 2, testers_matched: 2, tokens: 2,
    fixture: { home: 'Cetinkaya SK', away: 'Yenicami', kickoff_local: '2026-12-13 15:00' },
    previews: [{ label: 'tester A', language: 'Turkish', title: '[test] Maça yaklaşık 1 saat var', body: "Çetinkaya – Yenicami, 15:00'te başlıyor." }],
    user_id: UUID, push_token: TOKEN, secret_extra: 'keep-out', error_kinds: { http_503: 2 },
  }
  it('formatAnswer drops fields it does not know', () => {
    const out = go(`return k.formatAnswer(200, ${JSON.stringify(answer)})`)
    expect(out).toContain('outcome dry')
    expect(out).toContain('tester A [Turkish] [test] Maça yaklaşık 1 saat var')
    expect(out).toContain('error http_503 2')
    for (const bad of [UUID, TOKEN, 'keep-out', 'user_id', 'push_token']) expect(out).not.toContain(bad)
  })
  it('formatAnswer shape-checks outcome and counts', () => {
    const out = go(`return k.formatAnswer(200, { ok: true, outcome: 'Bad Word!', tokens: '3; drop', push_ok: 2.5 })`)
    expect(out).toContain('outcome ?')
    expect(out).toContain('tokens ?')
    expect(out).toContain('push ok ?')
  })
  it('leaks() catches uuid, e-mail, push token and 64-hex, and passes clean text', () => {
    const l = t => go(`return k.leaks(${JSON.stringify(t)})`)
    expect([l(`id ${UUID}`), l('me@example.com'), l(TOKEN), l('ExpoPushToken[x]'), l(HEX)]).toEqual([true, true, true, true, true])
    expect(l('outcome dry, tokens 2')).toBe(false)
  })
  it('an answer whose preview text holds an identifier is withheld, not printed', () => {
    for (const bad of [UUID, 'me@example.com', TOKEN, HEX]) {
      const r = go(`return k.printable(200, { ok: true, outcome: 'dry', previews: [{ label: 'tester A', language: 'English', title: 't', body: ${JSON.stringify(`x ${bad}`)} }] })`)
      expect(r).toEqual({ withheld: true, text: 'answer withheld: it looked like it held an identifier' })
    }
    expect(go(`return k.printable(200, { ok: true, outcome: 'dry' })`).withheld).toBe(false)
  })
  it('an identifier past the 300-char cut is still withheld', () => {
    for (const bad of [UUID, 'ExponentPushToken[abc]']) {
      const r = go(`return k.printable(200, { ok: true, outcome: 'dry', previews: [{ label: 'tester A', language: 'English', title: 't', body: ${JSON.stringify('x'.repeat(295) + bad)} }] })`)
      expect(r).toEqual({ withheld: true, text: 'answer withheld: it looked like it held an identifier' })
    }
  })
})

describe('ktff-test-push: the exit verdict', () => {
  const v = (apply, status, body) => go(`return k.verdict(${apply}, ${status}, ${JSON.stringify(body)})`)
  it('dry is green only for dry or nothing_due', () => {
    expect(v(false, 200, { ok: true, outcome: 'dry' }).code).toBe(0)
    expect(v(false, 200, { ok: true, outcome: 'nothing_due' }).code).toBe(0)
  })
  it('dry answered testers_sent (an old function ignoring dry) is RED and says to deploy first', () => {
    const r = v(false, 200, { ok: true, outcome: 'testers_sent' })
    expect(r.code).toBe(1)
    expect(r.note).toMatch(/does not support dry/)
    expect(r.note).toMatch(/deploy ktff-follow-push first/)
  })
  it('apply is green only for testers_sent; nothing_due, dry and failures are red', () => {
    expect(v(true, 200, { ok: true, outcome: 'testers_sent' }).code).toBe(0)
    for (const outcome of ['nothing_due', 'dry', 'whatever']) expect(v(true, 200, { ok: true, outcome }).code).toBe(1)
    expect(v(true, 502, { ok: false, outcome: 'push_failed' }).code).toBe(1)
    expect(v(false, 200, { ok: false, outcome: 'dry' }).code).toBe(1)
    expect(v(false, 200, null).code).toBe(1)
  })
})
