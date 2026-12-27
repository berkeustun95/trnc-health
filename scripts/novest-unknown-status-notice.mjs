#!/usr/bin/env node
// Has the last Novest sync met a listing status ADA does not know? (daily-health, a warning with its own issue, never red)
//
//   node scripts/novest-unknown-status-notice.mjs --out <file>    writes the notice text; '' = nothing unknown, close the issue
//   node scripts/novest-unknown-status-notice.mjs --self
//
// The sync writes the note (supabase/functions/sync-novest/unknown-status.mjs) as an admin notification; not every admin has a
// phone token, so the issue is what reaches Berke. Read-only. Issues are public: the text is copied only if it has exactly the
// shape the sync writes (counts and slug characters), anything else is replaced.
import { writeFileSync, existsSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { ALERT_TITLE, alertBody } from '../supabase/functions/sync-novest/unknown-status.mjs'

const SLUGS = String.raw`"[a-z0-9-]{1,40}" \(\d{1,5}\)(?:, "[a-z0-9-]{1,40}" \(\d{1,5}\)){0,4}(?: and \d{1,4} more)?\.`
const LINE = new RegExp(String.raw`^(?:(?:Hidden in ADA|Sync stopped, nothing changed\. Affected): \d{1,5} listing\(s\) with a status ADA does not know: |Still shown: \d{1,5} listing\(s\) with an unknown status after a known one: )${SLUGS}$`)

export function notice(run, note) {
  if (run?.error_class !== 'novest_unknown_status') return ''
  const lines = (note ?? '').split('\n')
  return lines.every(l => LINE.test(l)) ? lines.join('\n') : 'Novest uses a listing status ADA does not know. The details are in the admin notifications.'
}

function selfTest() {
  const group = (listings, slugs) => ({ listings, slugs: new Map(slugs) })
  const none = group(0, [])
  const one = alertBody({ hidden: group(2, [['devren', 2]]), shown: none }, true)
  const all = alertBody({ hidden: group(9, 'abcdefg'.split('').map(s => [s, 2])), shown: group(1, [['firsat', 1]]) }, false)
  const met = { error_class: 'novest_unknown_status' }
  const cases = [
    ['a clean run closes it', notice({ error_class: null }, one), ''],
    ['no run at all', notice(null, one), ''],
    ['one status', notice(met, one), 'Hidden in ADA: 2 listing(s) with a status ADA does not know: "devren" (2).'],
    ['many statuses, stopped sync', notice(met, all), all],
    ['no note', notice(met, null).startsWith('Novest uses'), true],
    ['foreign text is never copied', notice(met, `${one}\n@someone 0500 000 00 00`).startsWith('Novest uses'), true],
  ]
  const bad = cases.filter(([, got, want]) => got !== want)
  for (const [name, got] of bad) console.error(`  ✗ ${name}: ${JSON.stringify(got)}`)
  console.log(bad.length ? `self-test FAILED (${bad.length})` : `self-test: OK (${cases.length} cases)`)
  process.exit(bad.length ? 1 : 0)
}

async function main() {
  const { createClient } = await import('@supabase/supabase-js')
  const { serviceRoleKey } = await import('./lib/prod-write-guard.mjs')
  if (existsSync('.env')) process.loadEnvFile('.env')
  const db = createClient(process.env.EXPO_PUBLIC_SUPABASE_URL, serviceRoleKey(), { auth: { persistSession: false, autoRefreshToken: false } })
  // Only runs that read the whole feed count: a run Novest refused says nothing about its statuses.
  const run = await db.from('data_job_runs').select('error_class').eq('job_key', 'sync-novest')
    .or('outcome.in.(ok,warning),error_class.eq.novest_unknown_status')
    .order('id', { ascending: false }).limit(1).maybeSingle()
  if (run.error) throw new Error('data_job_runs read failed')
  // A repeat is not written again for a week, so the note can be older than the run.
  const since = new Date(Date.now() - 8 * 86_400_000).toISOString()
  const note = await db.from('notifications').select('body').eq('type', 'admin_alert').eq('title', ALERT_TITLE)
    .gte('created_at', since).order('created_at', { ascending: false }).limit(1).maybeSingle()
  if (note.error) throw new Error('notifications read failed')
  const text = notice(run.data, note.data?.body ?? null)
  writeFileSync(process.argv[process.argv.indexOf('--out') + 1], text)
  console.log(text ? `::warning title=${ALERT_TITLE}::${text.replaceAll('\n', ' ')}` : 'Novest sync: no unknown listing status')
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  if (process.argv.includes('--self')) selfTest()
  else await main()
}
