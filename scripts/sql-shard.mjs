#!/usr/bin/env node
// Splits scripts/test-*-sql.mjs across CI shards by measured run time (scripts/sql-test-timings.json, seconds per file),
// not by name: the name split put the three slowest files in one shard, which hit GitHub's 30-minute limit (#830, #833).
// Greedy: slowest file first, each to the least-loaded shard; a file with no timing counts as the median.
//   node scripts/sql-shard.mjs <shard> <total>   files for that shard, one per line
//   node scripts/sql-shard.mjs --plan <total>     every shard's expected seconds and files
//   node scripts/sql-shard.mjs --check <total>    exit 1 unless every test file is in exactly one shard
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
export function listFiles() {
  return readdirSync(here).filter(f => /^test-.+-sql\.mjs$/.test(f)).sort()
}
export function split(files, timings, total) {
  const known = files.map(f => timings[f]).filter(v => Number.isFinite(v)).sort((a, b) => a - b)
  const median = known.length ? known[Math.floor(known.length / 2)] : 1
  const cost = f => (Number.isFinite(timings[f]) ? timings[f] : median)
  const order = [...files].sort((a, b) => cost(b) - cost(a) || a.localeCompare(b))
  const shards = Array.from({ length: total }, () => ({ secs: 0, files: [] }))
  for (const f of order) {
    let best = 0
    for (let i = 1; i < total; i++) if (shards[i].secs < shards[best].secs) best = i
    shards[best].files.push(f)
    shards[best].secs += cost(f)
  }
  return shards
}
export function check(files, shards) {
  const seen = new Map()
  shards.forEach((s, i) => s.files.forEach(f => seen.set(f, (seen.get(f) || []).concat(i + 1))))
  const problems = []
  for (const f of files) if (!seen.has(f)) problems.push(`${f}: in no shard`)
  for (const [f, at] of seen) {
    if (!files.includes(f)) problems.push(`${f}: in a shard but not a test file`)
    if (at.length > 1) problems.push(`${f}: in shards ${at.join(', ')}`)
  }
  return problems
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const mode = args[0]?.startsWith('--') ? args.shift() : null
  const usage = () => { console.error('usage: sql-shard.mjs <shard> <total> | --plan <total> | --check <total>'); process.exit(2) }
  const total = Number(mode ? args[0] : args[1])
  if (!Number.isInteger(total) || total < 1) usage()
  const timings = JSON.parse(readFileSync(join(here, 'sql-test-timings.json'), 'utf8'))
  const files = listFiles()
  const shards = split(files, timings, total)
  const problems = check(files, shards)
  if (problems.length) { console.error(`sql-shard: ${problems.length} problem(s):\n  ${problems.join('\n  ')}`); process.exit(1) }
  if (mode === '--check') { console.log(`sql-shard: ${files.length} test files, each in exactly one of ${total} shards`) }
  else if (mode === '--plan') {
    const untimed = files.filter(f => !Number.isFinite(timings[f]))
    shards.forEach((s, i) => console.log(`shard ${i + 1}: ~${Math.round(s.secs / 60 * 10) / 10} min, ${s.files.length} files`))
    if (untimed.length) console.log(`no timing yet (counted as the median): ${untimed.join(', ')}`)
  } else if (mode) usage()
  else {
    const n = Number(args[0])
    if (!Number.isInteger(n) || n < 1 || n > total) usage()
    for (const f of shards[n - 1].files) console.log(`scripts/${f}`)
  }
}
