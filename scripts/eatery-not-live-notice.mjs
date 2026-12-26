#!/usr/bin/env node
// The issue text for website partners that are NOT live and whose own site is unreadable (daily-health, a warning, never red).
//
//   node scripts/eatery-not-live-notice.mjs --state <file> --dir <dir>
//
// state = [{ label, ref, error }] from check-eatery-partner-ids.mjs --not-live-out; <dir>/old.md = the open issue's body ('' = none).
// Writes <dir>/body.md ('' = nothing to report, close the issue) and <dir>/comment.md ('' = no mention today).
// Each line carries the partner's first day, keyed by ref (a keyed code, not the database id: ids can be traced to names): the body is the memory, so one
// partner never takes over another's date, and a day on which the site was readable starts the count again.
// The output is public: number, ref, dates and an HTTP or network code only, never a name.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const NEEDS_ACTION_DAY = 3
const LINE = /^- partner #\d+ \(ref ([0-9a-f]{8})\): .* since (\d{4}-\d{2}-\d{2}), day (\d+) in a row/gm
const dayNo = (since, today) => Math.round((Date.parse(today) - Date.parse(since)) / 86_400_000) + 1

export function notice(state, oldBody, today) {
  if (!state.length) return { body: '', comment: '' }
  const old = new Map([...oldBody.matchAll(LINE)].map(m => [m[1], { since: m[2], day: Number(m[3]) }]))
  let mention = state.length !== old.size
  const lines = state.map(({ label, ref, error }) => {
    const was = old.get(ref)
    const since = was && dayNo(was.since, today) >= 1 ? was.since : today
    const day = dayNo(since, today)
    if (!was || Math.floor(day / NEEDS_ACTION_DAY) > Math.floor(was.day / NEEDS_ACTION_DAY)) mention = true
    return `- ${label} (ref ${ref}): NOT live in ADA. Its own site is unreadable (${error}) since ${since}, day ${day} in a row. The cause is outside ADA.${day >= NEEDS_ACTION_DAY ? ' **NEEDS ACTION**' : ''}`
  })
  const list = lines.join('\n')
  return {
    body: `${list}\n\nApp users see no effect: these partners are not live. daily-health stays green for them; the moment one goes live, the same failure is red.\nNo name here because this page is public. To see which partner: database table eatery_partners, rows with is_active = false and order_method = website. Action: ask the partner to fix their site before go-live.\n`,
    comment: mention ? `@berkeustun95 partner site unreadable (partner not live, cause outside ADA):\n\n${list}\n` : '',
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const arg = n => process.argv[process.argv.indexOf(n) + 1]
  const dir = arg('--dir')
  const r = notice(JSON.parse(readFileSync(arg('--state'), 'utf8')), readFileSync(join(dir, 'old.md'), 'utf8'), new Date().toISOString().slice(0, 10))
  writeFileSync(join(dir, 'body.md'), r.body)
  writeFileSync(join(dir, 'comment.md'), r.comment)
  for (const l of r.body.split('\n').filter(l => l.startsWith('- '))) console.log(`::warning title=Partner site unreadable (not live)::${l.slice(2)}`)
}
