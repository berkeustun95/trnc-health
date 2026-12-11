#!/usr/bin/env node
// ─── The KTFF follow-push test: a sample reminder + result to the order_testers accounts ONLY ─────────────
//
//   APPLY=false node scripts/ktff-test-push.mjs   # dry: asks ktff-follow-push what it WOULD send; sends and writes nothing
//   APPLY=true  node scripts/ktff-test-push.mjs   # sends the sample pushes (refused 22:30-08:00 Asia/Famagusta)
//
// Runs only from .github/workflows/ktff-test-push.yml (GitHub production environment): this Mac has no service key. All logic is in the
// function (supabase/functions/ktff-follow-push, testers.ts); this is a thin caller. The function writes no row anywhere in this mode.
// Actions logs are public: only allowlisted fields of the answer are printed, and an answer that looks like it holds an identifier is withheld.
import { prodWriteGuard, serviceRoleKey } from './lib/prod-write-guard.mjs'
import { fileURLToPath } from 'node:url'

export const SEND_WINDOW = '08:00-22:30 Asia/Famagusta'
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/
const HEX64 = /[0-9a-f]{64}/i
const PUSH_TOKEN = /Expo(nent)?PushToken/i
const WORD = /^[a-z_]{1,40}$/
const KIND = /^[A-Za-z0-9_]{1,64}$/

export function leaks(text) {
  return [UUID, EMAIL, HEX64, PUSH_TOKEN].some(re => re.test(String(text)))
}

// APPLY must be exactly 'true' or 'false': anything else is a mistake, never a quiet dry run.
export function validateApply(value, argv = []) {
  if (argv.length > 0) return { ok: false, why: `unknown argument(s): ${argv.length} given; none are accepted (use APPLY=true|false)` }
  if (value === 'true') return { ok: true, apply: true }
  if (value === 'false') return { ok: true, apply: false }
  return { ok: false, why: 'APPLY must be exactly "true" or "false" (got something else); nothing was run' }
}

// Quiet hours 22:30-08:00 Asia/Famagusta (the same window as plan.ts isQuiet).
export function isQuietFamagusta(now = new Date()) {
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Famagusta', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now)
  const get = t => Number(p.find(x => x.type === t)?.value)
  const m = get('hour') * 60 + get('minute')
  return m >= 22 * 60 + 30 || m < 8 * 60
}

const int = n => (Number.isInteger(n) && n >= 0 && n <= 1e9 ? String(n) : '?')
const word = s => (typeof s === 'string' && WORD.test(s) ? s : '?')
const text = (s, max = 300) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').slice(0, max) : '?')

// Only allowlisted fields, each shape-checked. Never JSON.stringify the raw answer.
export function formatAnswer(status, body) {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {}
  const lines = [`http ${int(status)}`, `ok ${b.ok === true ? 'true' : 'false'}`, `outcome ${word(b.outcome)}`]
  if (typeof b.send_window === 'string' && b.send_window === SEND_WINDOW) lines.push(`send window ${SEND_WINDOW}`)
  if (typeof b.quiet_now === 'boolean') lines.push(`quiet now ${b.quiet_now}`)
  for (const k of ['testers_listed', 'testers_matched', 'tokens', 'push_attempted', 'push_ok', 'push_errors']) {
    if (k in b) lines.push(`${k.replace(/_/g, ' ')} ${int(b[k])}`)
  }
  if (b.fixture && typeof b.fixture === 'object') {
    lines.push(`fixture ${text(b.fixture.home, 80)} - ${text(b.fixture.away, 80)}, kick-off ${text(b.fixture.kickoff_local, 20)}`)
  }
  if (Array.isArray(b.previews)) {
    lines.push(`previews ${Math.min(b.previews.length, 200)}`)
    for (const p of b.previews.slice(0, 200)) {
      lines.push(`  ${text(p?.label, 20)} [${text(p?.language, 20)}] ${text(p?.title)} | ${text(p?.body)}`)
    }
  }
  if (b.error_kinds && typeof b.error_kinds === 'object') {
    for (const [k, v] of Object.entries(b.error_kinds).slice(0, 20)) lines.push(`  error ${KIND.test(k) ? k : 'other'} ${int(v)}`)
  }
  return lines.join('\n')
}

// What gets printed: the formatted answer, or the withheld notice when it looked like it held an identifier.
export function printable(status, body) {
  const out = formatAnswer(status, body)
  // text() cuts at 300 chars before leaks() sees it, so scan the untruncated answer too (scanned only, never printed).
  let raw = ''
  try { raw = JSON.stringify(body) ?? '' } catch { raw = '' }
  return leaks(out) || leaks(raw) ? { withheld: true, text: 'answer withheld: it looked like it held an identifier' } : { withheld: false, text: out }
}

// The exit code. Dry is green only for `dry` (or `nothing_due`: no tester has a token); an old deployed function that ignores `dry`
// answers `testers_sent` after really sending, so that is red. Apply is green only when it sent: `testers_sent`.
export function verdict(apply, status, body) {
  if (status !== 200 || body === null || typeof body !== 'object' || body.ok !== true) return { code: 1 }
  if (apply) return body.outcome === 'testers_sent' ? { code: 0 } : { code: 1, note: `apply did not send (outcome ${word(body.outcome)}); this run is not green` }
  if (body.outcome === 'dry' || body.outcome === 'nothing_due') return { code: 0 }
  if (body.outcome === 'testers_sent') {
    return { code: 1, note: 'the deployed ktff-follow-push does not support dry (it answered testers_sent: it may have SENT the pushes). Berke must deploy ktff-follow-push first.' }
  }
  return { code: 1, note: `unexpected outcome ${word(body.outcome)} for a dry run` }
}

async function main() {
  const v = validateApply(process.env.APPLY, process.argv.slice(2))
  if (!v.ok) { console.error(`REFUSED: ${v.why}`); process.exit(2) }
  const apply = v.apply
  prodWriteGuard({ wouldWrite: apply, workflow: 'ktff-test-push', dryHint: 'APPLY=false node scripts/ktff-test-push.mjs   (dry; still needs the CI service key)' })

  if (apply && isQuietFamagusta()) {
    console.error(`REFUSED: quiet hours. The test push may run from 08:00 to 22:30 Asia/Famagusta (it is quiet there now). Nothing was sent.`)
    process.exit(1)
  }
  const url = process.env.EXPO_PUBLIC_SUPABASE_URL
  if (!url) { console.error('EXPO_PUBLIC_SUPABASE_URL missing'); process.exit(2) }
  const res = await fetch(`${url}/functions/v1/ktff-follow-push`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${serviceRoleKey()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ testers_only: true, dry: !apply }),
    signal: AbortSignal.timeout(120000),
  })
  let body = null
  try { body = await res.json() } catch { /* printed below as an unreadable answer */ }
  const out = body === null ? { withheld: false, text: `http ${int(res.status)}\nunreadable answer` } : printable(res.status, body)
  console.log(`\n── ktff test push (${apply ? 'APPLY' : 'dry'}) ──\n  ${out.text.replace(/\n/g, '\n  ')}\n`)
  if (out.withheld) process.exit(1)
  const v2 = verdict(apply, res.status, body)
  if (v2.note) console.error(`RED: ${v2.note}`)
  process.exit(v2.code)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main()
