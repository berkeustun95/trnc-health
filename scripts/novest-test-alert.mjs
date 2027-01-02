#!/usr/bin/env node
// ─── One TEST of the "unknown listing status" alert, to the admin accounts only ───
//
//   APPLY=false node scripts/novest-test-alert.mjs   # dry: prints the text; reads and sends nothing
//   APPLY=true  …                                    # GitHub Actions only: gh workflow run novest-test-alert -f apply=true
//
// Uses alertAdmins, the function sync-novest itself calls: one inbox row per admin, one push per phone.
// Actions logs are public: fixed words only, never a count, an id, a token or Expo's own message.
import { fileURLToPath } from 'node:url'
import { prodWriteGuard, serviceRoleKey } from './lib/prod-write-guard.mjs'
import { alertAdmins, ALERT_TITLE } from '../supabase/functions/sync-novest/unknown-status.mjs'

const EXPO_SEND = 'https://exp.host/--/api/v2/push/send'

// Date and seconds make each test unique: alertAdmins stays silent when the latest text of the week is the same.
export function testBody(now = new Date()) {
  const at = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Famagusta', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(now)
  return `TEST ${at}: nothing is wrong, no listing is affected. A real alert names the status and how many listings are hidden.`
}

// alertAdmins checks only the HTTP status; Expo reports a refused phone inside a 200, so its answer is read here too.
export async function sendTest(supabase, body) {
  const codes = []
  let push = 'not_sent'
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    if (String(url) === EXPO_SEND) push = 'no_answer'
    const res = await realFetch(url, init)
    if (String(url) === EXPO_SEND) {
      const tickets = [].concat((await res.clone().json().catch(() => null))?.data ?? [])
      push = !tickets.length ? 'refused' : tickets.every(t => t?.status === 'ok') ? 'accepted' : tickets.some(t => t?.status === 'ok') ? 'partly_accepted' : 'refused'
    }
    return res
  }
  try { await alertAdmins(supabase, body, code => codes.push(code)) } finally { globalThis.fetch = realFetch }
  return { codes, push }
}

const MEANING = {
  accepted: 'Expo accepted it for every phone address; only the phone shows whether it arrived.',
  partly_accepted: 'Expo accepted it for some phone addresses and refused others.',
  refused: 'Expo refused it for every phone address.',
  no_answer: 'Expo gave no usable answer; the push may or may not have gone out.',
  not_sent: 'No push was sent: no admin has a phone address, or a step before it failed (see problems).',
}

export function report({ codes, push }) {
  const ok = !codes.length && push === 'accepted'
  return { exitCode: ok ? 0 : 1, lines: [`push: ${push}`, ...(codes.length ? [`problems: ${codes.join(', ')}`] : []), `${ok ? '' : '::error::'}${MEANING[push]}`] }
}

async function main() {
  const { APPLY } = process.env
  if (process.argv.length > 2 || !['true', 'false'].includes(APPLY)) {
    console.error('Refused: APPLY must be exactly "true" or "false", with no arguments. Nothing was sent.')
    process.exit(1)
  }
  const apply = APPLY === 'true'
  prodWriteGuard({ wouldWrite: apply, workflow: 'novest-test-alert -f apply=true', dryHint: 'APPLY=false node scripts/novest-test-alert.mjs' })
  const body = testBody()
  console.log(`title: ${ALERT_TITLE}\ntext:  ${body}`)
  if (!apply) return console.log('DRY RUN: nothing was sent.')
  const { createClient } = await import('@supabase/supabase-js')
  const supabase = createClient(process.env.EXPO_PUBLIC_SUPABASE_URL, serviceRoleKey(), { auth: { persistSession: false, autoRefreshToken: false } })
  const { exitCode, lines } = report(await sendTest(supabase, body))
  console.log(lines.join('\n'))
  process.exitCode = exitCode
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main()
